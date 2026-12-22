/**
 * crowd-life.js — "Living Crowd": a small pool of hero spectators, staff and pit crew with
 * CPU pose rigs, hand-held props and a seeded vignette director that layers believable
 * race-day life (and reactions to the race) on top of the GPU-only stadium crowd.
 *
 * Presentation only: no physics colliders, no kernel access, zero heap allocation in
 * update()/notify() (all actors, props, vignettes, scratch frames are preallocated).
 *
 * Rendering: 8 body-part InstancedMeshes (pelvis, torso, head, hair, upper arms x2,
 * forearms x2, thighs x2, shins x2) + 10 prop InstancedMeshes = 18 draw calls max; meshes
 * with no live instances are hidden (0 draw calls). Hidden instances are zero-scale.
 *
 * API (consumed by app.js):
 *   new CrowdLife({ scene, ambience, THREE, seed, effects, applyWorldAtmosphere })
 *   update(dtSec, ctx) · notify(kind, data) · reset() · root · stats
 * Optional extras: triggerVignette(name, nearPos) · materials · setEffects(fx) · dispose()
 */

const MAX_ACTORS = 36;
const MAX_VIG = 12;
const MAX_AMBIENT_VIG = 6;
const MAX_FIRES = 4;
const NPOSE = 20;
const MAX_PATH = 8;      // queued waypoints per walker
const WAVE_WIDTH = 4.0;  // Mexican-wave crest half-width [m]; keep equal to uCrowdWave.w in ambience.js

// Pose channels (radians unless noted)
const SB = 0, SR = 1, SY = 2, HP = 3, HY = 4, LR = 5, LA = 6, LE = 7, RR = 8, RA = 9, RE = 10;
const HL = 11, KL = 12, HR = 13, KR = 14, BOB = 15, RP = 16, HA = 17, LT = 18, RT = 19;

// Skeleton (metres, adult scale 1.0 ≈ 1.72 m)
const HIP_H = 0.05, HIP_X = 0.09, THIGH = 0.40, SHIN = 0.45;
const WAIST = 0.06, NECK = 0.48, SH_X = 0.19, SH_Y = 0.42, UARM = 0.28, FARM = 0.29;

// Frame slots inside actor.fr (12 floats each: col0, col1, col2, translation)
const F_ROOT = 0, F_PELV = 12, F_TORSO = 24, F_HEAD = 36, F_HANDL = 48, F_HANDR = 60;

// Body meshes
const M_PELVIS = 0, M_TORSO = 1, M_HEAD = 2, M_HAIR = 3, M_UARM = 4, M_FARM = 5, M_THIGH = 6, M_SHIN = 7;
const NBODY = 8;

// Props
const P_BALLOON = 0, P_CAMERA = 1, P_PHONE = 2, P_CUP = 3, P_BALL = 4, P_CAP = 5, P_TRAY = 6, P_EXT = 7, P_TYRE = 8, P_LAPTOP = 9;
const NPROP = 10;
const PROP_CAP = [4, 6, 12, 12, 2, 14, 3, 4, 8, 3];
const PROP_NAMES = ["balloons", "long-lens cameras", "smartphones", "cups", "beach balls", "caps", "vendor trays", "fire extinguishers", "tyres", "laptops"];
// Attachment
const AT_NONE = 0, AT_HAND_R = 1, AT_HAND_L = 2, AT_HEAD = 3, AT_ROOT = 4, AT_TORSO = 5, AT_FREE = 6;

// Roles
const R_FAN = 0, R_KID = 1, R_PARENT = 2, R_SECURITY = 3, R_MARSHAL = 4, R_VENDOR = 5, R_PHOTOG = 6, R_MECH = 7, R_ENGINEER = 8;

// Actions
const A_IDLE = 0, A_SIT = 1, A_WALK = 2, A_CHEER = 3, A_CLAP = 4, A_PHONE = 5, A_SELFIE = 6, A_PHOTO = 7,
  A_PHOTO_KNEEL = 8, A_POINT = 9, A_ARGUE = 10, A_SHOVE = 11, A_SWING = 12, A_STAGGER = 13, A_CRY = 14,
  A_COMFORT = 15, A_LOOK_UP = 16, A_HANDS_HEAD = 17, A_GASP = 18, A_DUCK = 19, A_FALL = 20, A_GETUP = 21,
  A_DANCE = 22, A_HUG = 23, A_HIGHFIVE = 24, A_WAVE = 25, A_TRAY = 26, A_HANDOVER = 27, A_SPILL = 28,
  A_WIPE = 29, A_BALL = 30, A_PICKUP = 31, A_SQUEEZE = 32, A_NAP = 33, A_STARTLE = 34, A_CARRY_KID = 35,
  A_RIDE = 36, A_EXTINGUISH = 37, A_ESCORT = 38, A_PUSH = 39, A_LAPTOP = 40, A_LEAN_WALL = 41, A_FIST = 42,
  A_JUMP = 43, A_SEPARATE = 44, A_REACH = 45, A_APOLOGY = 46, A_ARMS_CROSSED = 47, A_HOLD_UP = 48,
  A_REACH_UP = 49, A_PHONE_LOW = 50, A_DRINK = 51, A_CAM_LOW = 52, A_GROUND_SIT = 53, A_RUN = 54;

// Look modes
const L_NONE = 0, L_POINT = 1, L_CAR = 2, L_ACTOR = 3, L_CAM = 4, L_HELI = 5, L_PROP = 6;
// Facing modes
const FM_MOVE = 0, FM_YAW = 1, FM_LOOK = 2;

// Anchor kinds (bit flags)
const K_AISLE = 1, K_FRONT = 2, K_TOP = 4, K_PHOTO = 8, K_FAN = 16, K_BOOTH = 32, K_RV = 64, K_MED = 128;

// Vignettes
const V_BALLOON = 0, V_SCUFFLE = 1, V_PHOTOG = 2, V_PHONES = 3, V_VENDOR = 4, V_SPILL = 5, V_BEACHBALL = 6,
  V_WAVE = 7, V_CELEBRATE = 8, V_HAT = 9, V_LATE = 10, V_HELI = 11, V_SHOULDERS = 12, V_NAPPER = 13,
  V_PIT = 14, V_EVAC = 15, V_MARSHAL = 16, V_PIT_CHEER = 17, V_PIT_HIGHFIVE = 18;
const NV = 19;
const N_AMBIENT = 14;
const V_NAMES = ["balloon", "scuffle", "photographer", "phones", "vendor", "spill", "beachball", "wave",
  "celebrate", "hat", "late", "heli", "shoulders", "napper", "pit_life", "evacuate", "fire_marshals",
  "pit_cheer", "pit_highfive"];
const V_WEIGHT = [1.0, 0.35, 0.9, 1.1, 0.9, 0.6, 0.55, 0.45, 0.9, 0.5, 0.7, 0.55, 0.7, 0.4];
const V_COOLDOWN = [40, 90, 25, 14, 28, 45, 60, 110, 18, 50, 30, 35, 35, 60];
const V_MAXCONC = [1, 1, 2, 2, 1, 1, 1, 1, 2, 1, 1, 1, 1, 1];
const V_MASK = [
  K_AISLE | K_FAN | K_TOP,           // balloon
  K_AISLE | K_FAN,                   // scuffle
  K_PHOTO | K_FRONT,                 // photographer
  K_FRONT | K_AISLE | K_RV | K_FAN,  // phones
  K_AISLE | K_BOOTH,                 // vendor
  K_AISLE | K_FAN,                   // spill
  K_AISLE,                           // beachball (stand)
  0,                                 // wave (main stand, no anchor)
  K_FAN | K_FRONT | K_RV | K_AISLE | K_TOP, // celebrate
  K_AISLE,                           // hat
  K_AISLE,                           // late arrivals
  K_FRONT | K_FAN | K_RV,            // heli
  K_FRONT | K_FAN | K_RV,            // shoulders
  K_AISLE | K_RV,                    // napper
];
const V_DROPS_ON_CAUTION = [false, false, false, false, false, false, true, true, true, false, false, true, false, false];

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- tiny affine frame math (zero alloc)
// A frame is 12 floats at offset o: col0 (x axis), col1 (y axis), col2 (z axis), translation.
function fInit(f, o, s, x, y, z) {
  f[o] = s; f[o + 1] = 0; f[o + 2] = 0;
  f[o + 3] = 0; f[o + 4] = s; f[o + 5] = 0;
  f[o + 6] = 0; f[o + 7] = 0; f[o + 8] = s;
  f[o + 9] = x; f[o + 10] = y; f[o + 11] = z;
}
function fCopy(d, od, s, os) {
  for (let k = 0; k < 12; k++) d[od + k] = s[os + k];
}
function fTrans(f, o, x, y, z) {
  f[o + 9] += f[o] * x + f[o + 3] * y + f[o + 6] * z;
  f[o + 10] += f[o + 1] * x + f[o + 4] * y + f[o + 7] * z;
  f[o + 11] += f[o + 2] * x + f[o + 5] * y + f[o + 8] * z;
}
function fRotX(f, o, a) {
  if (a === 0) return;
  const c = Math.cos(a), s = Math.sin(a);
  for (let k = 0; k < 3; k++) {
    const y = f[o + 3 + k], z = f[o + 6 + k];
    f[o + 3 + k] = c * y + s * z;
    f[o + 6 + k] = -s * y + c * z;
  }
}
function fRotY(f, o, a) {
  if (a === 0) return;
  const c = Math.cos(a), s = Math.sin(a);
  for (let k = 0; k < 3; k++) {
    const x = f[o + k], z = f[o + 6 + k];
    f[o + k] = c * x - s * z;
    f[o + 6 + k] = s * x + c * z;
  }
}
function fRotZ(f, o, a) {
  if (a === 0) return;
  const c = Math.cos(a), s = Math.sin(a);
  for (let k = 0; k < 3; k++) {
    const x = f[o + k], y = f[o + 3 + k];
    f[o + k] = c * x + s * y;
    f[o + 3 + k] = -s * x + c * y;
  }
}
function fWrite(f, o, arr, ao) {
  arr[ao] = f[o]; arr[ao + 1] = f[o + 1]; arr[ao + 2] = f[o + 2]; arr[ao + 3] = 0;
  arr[ao + 4] = f[o + 3]; arr[ao + 5] = f[o + 4]; arr[ao + 6] = f[o + 5]; arr[ao + 7] = 0;
  arr[ao + 8] = f[o + 6]; arr[ao + 9] = f[o + 7]; arr[ao + 10] = f[o + 8]; arr[ao + 11] = 0;
  arr[ao + 12] = f[o + 9]; arr[ao + 13] = f[o + 10]; arr[ao + 14] = f[o + 11]; arr[ao + 15] = 1;
}
function zeroWrite(arr, ao) {
  for (let k = 0; k < 16; k++) arr[ao + k] = 0;
}
function wrapPi(a) {
  while (a > Math.PI) a -= TAU;
  while (a < -Math.PI) a += TAU;
  return a;
}
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
function smooth01(t) {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

// ---------------------------------------------------------------- pooled records
class Actor {
  constructor(i, THREE) {
    this.i = i;
    this.active = false;
    this.role = R_FAN;
    this.scale = 1;
    this.vig = -1;
    this.x = 0; this.y = 0; this.z = 0;
    this.yaw = 0; this.faceYaw = 0; this.faceMode = FM_MOVE;
    this.lookMode = L_NONE; this.lookX = 0; this.lookY = 0; this.lookZ = 0; this.lookRef = -1;
    this.act = A_IDLE; this.actT = 0; this.fast = false;
    this.react = 0; this.reactT = 0; this.passCd = 0;
    this.busy = false;
    this.panicStage = 0; this.panicT = 0; this.panicX = 0; this.panicZ = 0;
    this.moving = false; this.speed = 1.3;
    this.sx = 0; this.sy = 0; this.sz = 0; this.tx = 0; this.ty = 0; this.tz = 0; this.moveLen = 0; this.moveD = 0;
    this.path = new Float32Array(MAX_PATH * 3); this.pathN = 0; this.pathI = 0;
    this.gait = 0;
    this.leaving = false; this.leaveT = 0; this.leaveWait = 0; this.exiting = false;
    this.attachTo = -1;
    this.stand = -1;
    this.anchor = null;
    this.lift = 0; // height above the ground while dropping off someone's shoulders
    this.onScreen = false;
    this.inPit = false;
    // Per-scene scratch flags
    this.f_delay = 0; this.f_fall = 0; this.f_ground = 0; this.f_hf = 0; this.f_evacAisle = NaN;
    this.seed = 0; this.time = 0;
    this.propR = -1; this.propL = -1; this.capProp = -1;
    this.pose = new Float32Array(NPOSE);
    this.tgt = new Float32Array(NPOSE);
    this.fin = new Float32Array(NPOSE);
    this.fr = new Float64Array(72);
    this.nx = 0; this.ny = 0; this.nz = 0; // neck (shoulder-ride seat) world position
    this.dist = 0; this.inView = false; this.lodAcc = 0; this.posed = false; this.zeroed = true;
    this.nozzle = new THREE.Vector3();
    this.sprayDir = new THREE.Vector3();
    this.waveLift = 0;
  }
}

class Prop {
  constructor(kind, idx) {
    this.kind = kind;
    this.idx = idx;  // slot inside its InstancedMesh
    this.gi = -1;    // index inside CrowdLife._props
    this.active = false;
    this.owner = -1;
    this.attach = AT_NONE;
    this.x = 0; this.y = 0; this.z = 0;
    this.vx = 0; this.vy = 0; this.vz = 0;
    this.rx = 0; this.ry = 0; this.rz = 0;
    this.wx = 0; this.wy = 0; this.wz = 0; // spin rates
    this.y0 = 0; this.floorY = 0;
    this.scale = 1;
    this.t = 0;
    this.sim = 0; // 0 scripted, 1 balloon, 2 ballistic
    this.r = 1; this.g = 1; this.b = 1;
    this.zeroed = true;
  }
}

class Vignette {
  constructor(i) {
    this.i = i;
    this.active = false;
    this.type = 0;
    this.phase = 0;
    this.t = 0;
    this.total = 0;
    this.anchor = null;
    this.stand = -1;
    this.row = 0;
    this.lx = 0;
    this.a = new Int16Array(8);
    this.n = 0;
    this.p = new Int16Array(6);
    this.np = 0;
    this.x = 0; this.y = 0; this.z = 0;
    this.yaw = 0;
    this.f = new Float64Array(24);
    this.k = 0;
    this.fire = -1;
    this.farT = 0;
    this.ambient = false;
  }
}

class Fire {
  constructor() {
    this.active = false;
    this.id = null;
    this.x = 0; this.y = 0; this.z = 0;
    this.radius = 2;
    this.dur = 20;
    this.t = 0;
    this.level = 1;
    this.waitT = 0;
    this.vig = -1;
  }
}

// ---------------------------------------------------------------- geometry helpers (construction only)
function finishGeo(THREE, geo, r, g, b) {
  const src = geo.index ? geo.toNonIndexed() : geo;
  const n = src.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    col[i * 3] = r; col[i * 3 + 1] = g; col[i * 3 + 2] = b;
  }
  src.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return src;
}
function mergeGeos(THREE, list) {
  let total = 0;
  for (const g of list) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3), nrm = new Float32Array(total * 3), col = new Float32Array(total * 3);
  let off = 0;
  for (const g of list) {
    const n = g.attributes.position.count;
    pos.set(g.attributes.position.array.subarray(0, n * 3), off * 3);
    nrm.set(g.attributes.normal.array.subarray(0, n * 3), off * 3);
    col.set(g.attributes.color.array.subarray(0, n * 3), off * 3);
    off += n;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  out.setAttribute("color", new THREE.BufferAttribute(col, 3));
  out.computeBoundingSphere();
  out.computeBoundingBox();
  return out;
}
function limb(THREE, rTop, rBot, len, seg = 8) {
  const g = new THREE.CylinderGeometry(rTop, rBot, len, seg, 1);
  g.translate(0, -len * 0.5, 0);
  return g;
}
function ball(THREE, r, x, y, z, sx = 1, sy = 1, sz = 1, w = 9, h = 7) {
  const g = new THREE.SphereGeometry(r, w, h);
  g.scale(sx, sy, sz);
  g.translate(x, y, z);
  return g;
}
function box(THREE, w, h, d, x, y, z) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g;
}

function buildBodyGeos(THREE) {
  const W = 1, SH = 0.2;
  const pelvis = mergeGeos(THREE, [
    finishGeo(THREE, (() => { const g = new THREE.CylinderGeometry(0.152, 0.146, 0.20, 10, 1); g.scale(1, 1, 0.72); g.translate(0, 0.0, 0); return g; })(), W, W, W),
    finishGeo(THREE, ball(THREE, 0.078, HIP_X, -HIP_H, 0), W, W, W),
    finishGeo(THREE, ball(THREE, 0.078, -HIP_X, -HIP_H, 0), W, W, W),
    finishGeo(THREE, box(THREE, 0.30, 0.03, 0.21, 0, 0.09, 0), 0.30, 0.28, 0.26), // belt
  ]);
  const torso = mergeGeos(THREE, [
    finishGeo(THREE, (() => { const g = new THREE.CylinderGeometry(0.172, 0.150, 0.42, 12, 2); g.scale(1, 1, 0.64); g.translate(0, 0.21, 0); return g; })(), W, W, W),
    finishGeo(THREE, ball(THREE, 0.098, SH_X - 0.03, 0.405, 0, 1, 0.78, 0.92), W, W, W),
    finishGeo(THREE, ball(THREE, 0.098, -SH_X + 0.03, 0.405, 0, 1, 0.78, 0.92), W, W, W),
    finishGeo(THREE, ball(THREE, 0.13, 0, 0.43, 0, 1.2, 0.42, 0.72), W, W, W),
    finishGeo(THREE, box(THREE, 0.13, 0.035, 0.03, 0, 0.47, 0.09), 0.86, 0.86, 0.86), // collar
  ]);
  const head = mergeGeos(THREE, [
    finishGeo(THREE, (() => { const g = new THREE.CylinderGeometry(0.05, 0.056, 0.10, 8, 1); g.translate(0, 0.045, 0); return g; })(), W, W, W),
    finishGeo(THREE, ball(THREE, 0.102, 0, 0.185, 0.005, 0.9, 1.06, 1.0, 12, 9), W, W, W),
    finishGeo(THREE, box(THREE, 0.026, 0.04, 0.03, 0, 0.17, 0.103), 0.96, 0.92, 0.9),
    finishGeo(THREE, ball(THREE, 0.022, 0.093, 0.18, 0, 0.6, 1, 1, 6, 4), W, W, W),
    finishGeo(THREE, ball(THREE, 0.022, -0.093, 0.18, 0, 0.6, 1, 1, 6, 4), W, W, W),
    finishGeo(THREE, box(THREE, 0.024, 0.013, 0.01, 0.035, 0.2, 0.096), 0.08, 0.07, 0.07),
    finishGeo(THREE, box(THREE, 0.024, 0.013, 0.01, -0.035, 0.2, 0.096), 0.08, 0.07, 0.07),
    finishGeo(THREE, box(THREE, 0.04, 0.008, 0.008, 0, 0.135, 0.097), 0.55, 0.32, 0.3),
  ]);
  const hair = mergeGeos(THREE, [
    finishGeo(THREE, (() => { const g = new THREE.SphereGeometry(0.109, 12, 6, 0, TAU, 0, Math.PI * 0.5); g.scale(0.95, 1.0, 1.04); g.translate(0, 0.198, -0.006); return g; })(), W, W, W),
    finishGeo(THREE, (() => { const g = new THREE.SphereGeometry(0.108, 10, 4, Math.PI, Math.PI, Math.PI * 0.5, Math.PI * 0.32); g.scale(0.95, 1.0, 1.04); g.translate(0, 0.198, -0.008); return g; })(), W, W, W),
  ]);
  const uarm = mergeGeos(THREE, [
    finishGeo(THREE, ball(THREE, 0.058, 0, 0, 0, 1, 1, 1, 8, 6), W, W, W),
    finishGeo(THREE, limb(THREE, 0.05, 0.042, UARM - 0.02), W, W, W),
  ]);
  const farm = mergeGeos(THREE, [
    finishGeo(THREE, ball(THREE, 0.043, 0, 0, 0, 1, 1, 1, 7, 5), W, W, W),
    finishGeo(THREE, limb(THREE, 0.041, 0.032, 0.25), W, W, W),
    finishGeo(THREE, box(THREE, 0.07, 0.095, 0.034, 0, -FARM + 0.0, 0.004), W, W, W),
    finishGeo(THREE, box(THREE, 0.022, 0.05, 0.026, 0.035, -FARM + 0.025, 0.02), W, W, W), // thumb
  ]);
  const thigh = mergeGeos(THREE, [
    finishGeo(THREE, ball(THREE, 0.074, 0, 0, 0, 1, 1, 1, 8, 6), W, W, W),
    finishGeo(THREE, limb(THREE, 0.074, 0.058, THIGH), W, W, W),
  ]);
  const shin = mergeGeos(THREE, [
    finishGeo(THREE, ball(THREE, 0.058, 0, 0, 0, 1, 1, 1, 8, 6), W, W, W),
    finishGeo(THREE, limb(THREE, 0.056, 0.043, SHIN - 0.05), W, W, W),
    finishGeo(THREE, box(THREE, 0.10, 0.075, 0.25, 0, -SHIN + 0.035, 0.05), SH, SH, SH), // shoe
    finishGeo(THREE, box(THREE, 0.102, 0.02, 0.252, 0, -SHIN + 0.008, 0.05), 0.85, 0.85, 0.85), // sole
  ]);
  return [pelvis, torso, head, hair, uarm, farm, thigh, shin];
}

function buildPropGeos(THREE) {
  const W = 1;
  const balloon = mergeGeos(THREE, [
    finishGeo(THREE, ball(THREE, 0.17, 0, 1.04, 0, 1, 1.16, 1, 14, 10), W, W, W),
    finishGeo(THREE, (() => { const g = new THREE.ConeGeometry(0.025, 0.04, 6); g.rotateX(Math.PI); g.translate(0, 0.84, 0); return g; })(), W, W, W),
    finishGeo(THREE, box(THREE, 0.006, 0.84, 0.006, 0, 0.42, 0), 0.92, 0.92, 0.92),
  ]);
  const camera = mergeGeos(THREE, [
    finishGeo(THREE, box(THREE, 0.14, 0.10, 0.08, 0, 0, 0), 0.06, 0.06, 0.065),
    finishGeo(THREE, (() => { const g = new THREE.CylinderGeometry(0.046, 0.04, 0.30, 10, 1); g.rotateX(Math.PI * 0.5); g.translate(0, -0.005, 0.19); return g; })(), 0.88, 0.87, 0.82),
    finishGeo(THREE, (() => { const g = new THREE.CylinderGeometry(0.048, 0.048, 0.03, 10, 1); g.rotateX(Math.PI * 0.5); g.translate(0, -0.005, 0.34); return g; })(), 0.05, 0.05, 0.05),
    finishGeo(THREE, box(THREE, 0.05, 0.03, 0.04, 0.03, 0.065, -0.01), 0.06, 0.06, 0.065),
  ]);
  const phone = mergeGeos(THREE, [
    finishGeo(THREE, box(THREE, 0.072, 0.145, 0.009, 0, 0, 0), 0.08, 0.08, 0.09),
    finishGeo(THREE, box(THREE, 0.064, 0.132, 0.002, 0, 0, -0.0055), 0.35, 0.55, 0.85),
  ]);
  const cup = mergeGeos(THREE, [
    finishGeo(THREE, (() => { const g = new THREE.CylinderGeometry(0.042, 0.033, 0.13, 10, 1); g.translate(0, 0.065, 0); return g; })(), W, W, W),
    finishGeo(THREE, (() => { const g = new THREE.CylinderGeometry(0.044, 0.044, 0.012, 10, 1); g.translate(0, 0.134, 0); return g; })(), 0.95, 0.95, 0.95),
    finishGeo(THREE, box(THREE, 0.006, 0.07, 0.006, 0.012, 0.17, 0), 0.9, 0.2, 0.2),
  ]);
  const beach = (() => {
    const g = new THREE.SphereGeometry(0.21, 16, 10).toNonIndexed();
    const pos = g.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const pal = [[0.85, 0.08, 0.06], [0.95, 0.95, 0.93], [0.08, 0.3, 0.85], [0.95, 0.75, 0.05], [0.95, 0.95, 0.93], [0.1, 0.65, 0.25]];
    for (let i = 0; i < pos.count; i += 3) {
      const cx = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
      const cz = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
      const cy = (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3;
      const seg = Math.floor(((Math.atan2(cz, cx) + Math.PI) / TAU) * 6) % 6;
      const c = Math.abs(cy) > 0.19 ? pal[1] : pal[seg];
      for (let k = 0; k < 3; k++) {
        col[(i + k) * 3] = c[0]; col[(i + k) * 3 + 1] = c[1]; col[(i + k) * 3 + 2] = c[2];
      }
    }
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    return mergeGeos(THREE, [g]);
  })();
  const cap = mergeGeos(THREE, [
    finishGeo(THREE, (() => { const g = new THREE.SphereGeometry(0.112, 12, 5, 0, TAU, 0, Math.PI * 0.5); g.scale(0.97, 0.95, 1.05); return g; })(), W, W, W),
    finishGeo(THREE, box(THREE, 0.17, 0.012, 0.11, 0, 0.004, 0.135), W, W, W),
    finishGeo(THREE, ball(THREE, 0.014, 0, 0.087, 0, 1, 0.6, 1, 6, 4), 0.9, 0.9, 0.9),
  ]);
  const trayParts = [finishGeo(THREE, box(THREE, 0.44, 0.02, 0.30, 0, 0, 0), 0.75, 0.72, 0.66)];
  for (let k = 0; k < 4; k++) {
    const cg = new THREE.CylinderGeometry(0.036, 0.029, 0.11, 8, 1);
    cg.translate(-0.15 + k * 0.1, 0.065, (k % 2) * 0.09 - 0.04);
    trayParts.push(finishGeo(THREE, cg, k % 2 ? 0.92 : 0.85, k % 2 ? 0.92 : 0.18, k % 2 ? 0.9 : 0.12));
  }
  const tray = mergeGeos(THREE, trayParts);
  const ext = mergeGeos(THREE, [
    finishGeo(THREE, (() => { const g = new THREE.CylinderGeometry(0.068, 0.068, 0.42, 10, 1); g.translate(0, -0.29, 0); return g; })(), 0.78, 0.06, 0.04),
    finishGeo(THREE, (() => { const g = new THREE.CylinderGeometry(0.03, 0.04, 0.07, 8, 1); g.translate(0, -0.05, 0); return g; })(), 0.12, 0.12, 0.12),
    finishGeo(THREE, box(THREE, 0.12, 0.02, 0.03, 0.03, -0.015, 0), 0.12, 0.12, 0.12),
    finishGeo(THREE, (() => { const g = new THREE.CylinderGeometry(0.012, 0.016, 0.26, 6, 1); g.rotateX(Math.PI * 0.5); g.translate(0.0, -0.06, 0.13); return g; })(), 0.08, 0.08, 0.08),
  ]);
  const tyre = mergeGeos(THREE, [
    finishGeo(THREE, (() => { const g = new THREE.TorusGeometry(0.25, 0.1, 6, 16); g.rotateX(Math.PI * 0.5); return g; })(), 0.07, 0.07, 0.075),
    finishGeo(THREE, (() => { const g = new THREE.CylinderGeometry(0.17, 0.17, 0.12, 12, 1); return g; })(), 0.55, 0.55, 0.58),
  ]);
  const laptop = mergeGeos(THREE, [
    finishGeo(THREE, box(THREE, 0.34, 0.02, 0.24, 0, 0, 0), 0.22, 0.23, 0.25),
    finishGeo(THREE, (() => { const g = new THREE.BoxGeometry(0.34, 0.23, 0.012); g.translate(0, 0.115, 0); g.rotateX(-0.32); g.translate(0, 0.01, -0.12); return g; })(), 0.2, 0.21, 0.23),
    finishGeo(THREE, (() => { const g = new THREE.BoxGeometry(0.31, 0.2, 0.002); g.translate(0, 0.115, 0.007); g.rotateX(-0.32); g.translate(0, 0.01, -0.12); return g; })(), 0.35, 0.6, 0.9),
  ]);
  return [balloon, camera, phone, cup, beach, cap, tray, ext, tyre, laptop];
}

// Palettes (sRGB hex; converted to linear once)
const SHIRTS = [0xb82420, 0x8c211e, 0xd96424, 0x1e3046, 0x24528a, 0x5e7d94, 0x1f4739, 0x255b5a, 0xc9962c, 0xdedad0, 0xb4bcc4, 0x2c3038, 0x1e222a, 0x8d8578];
const KID_SHIRTS = [0xe84a3c, 0x2a8bd8, 0xf2c230, 0x3fae5a, 0xe86cb0, 0xff8a2a, 0x6a5ad0];
const PANTS = [0x273549, 0x42566d, 0x242830, 0x252d3a, 0x8c7d65, 0x43493a, 0x1c1f24];
const SKIN = [0xe8c3a3, 0xd9ad88, 0xc7956f, 0xb07855, 0x8f5b3d, 0x6f422b, 0x553220];
const HAIR = [0x1b1817, 0x2e221b, 0x4a3324, 0x6d4b32, 0x9c7a4d, 0x7a3d24, 0x9b9994];
const CAPS = [0xb82420, 0x1e3046, 0xd96424, 0x1f4739, 0x262a32, 0xdad6cc, 0x24528a, 0xc9962c];
const TEAMS = [0xb82420, 0x1d5cb8, 0xe86c1e, 0x1e8a52, 0xebb424, 0x26292f, 0xe6e8ea, 0x6d2fa0];
const BALLOONS = [0xe3261f, 0xf5c518, 0x1f6fe0, 0xd8dde2, 0xe7559a, 0x2fb35a];
const HIVIS = 0xd2ee12, MARSHAL_ORANGE = 0xff5f0f, VENDOR_WHITE = 0xf1eee6, PHOTOG_VEST = 0x4b4a3c;

export class CrowdLife {
  constructor({ scene = null, ambience = null, THREE = null, seed = 0x5EEDC0DE, effects = null, applyWorldAtmosphere = null } = {}) {
    this._T = THREE;
    this._scene = scene;
    this._amb = ambience;
    this._effects = effects;
    this._seed0 = (seed >>> 0) || 0x5EEDC0DE;
    this._rs = this._seed0;
    this._epoch = 0;
    this._enabled = !!THREE;
    this._time = 0;
    this._frame = 0;
    this._stats = {
      activeActors: 0, activeVignettes: 0, lastVignette: "", vignettesStarted: 0, vignettesCompleted: 0,
      securityDispatches: 0, fightsResolved: 0, marshalDispatches: 0, sprayCalls: 0, suppressCalls: 0,
      balloonsAirborne: 0, shock: 0, panic: 0, wavePhase: 0, waveActive: 0, subdued: false, fires: 0,
      drawCalls: 0, anchors: 0, poseUpdates: 0,
    };
    if (!this._enabled) {
      this._root = null;
      return;
    }
    const T = THREE;
    this._root = new T.Group();
    this._root.name = "Crowd life";
    this._root.userData.dynamicTransform = true;

    // ---------------------------------------------------------- scratch
    this._v1 = new T.Vector3(); this._v2 = new T.Vector3(); this._v3 = new T.Vector3();
    this._carPos = new T.Vector3(); this._carPrev = new T.Vector3(); this._carVel = new T.Vector3();
    this._camPos = new T.Vector3(); this._camFwd = new T.Vector3(0, 0, -1);
    this._heliPos = new T.Vector3(0, 60, 0);
    this._color = new T.Color();
    this._m4 = new T.Matrix4();
    this._euler = new T.Euler();
    this._tmp = new Float64Array(24);
    this._osc = new Float32Array(NPOSE);
    this._hasCar = false;
    this._carSpeed = 0;
    this._cockpit = false;
    this._reaction = { shock: 0, panicPos: new T.Vector3(0, -9999, 0), panicRadius: 0.01, panicIntensity: 0, wavePhase: 0, waveActive: 0 };
    this._shock = 0;
    this._panic = 0; this._panicHold = 0; this._panicR = 0.01; this._panicPos = new T.Vector3(0, -9999, 0);
    this._alarmed = false;
    this._fightPanic = 0; this._fightPos = new T.Vector3();
    this._wavePhase = 0; this._waveActive = 0;
    this._subdued = false; this._cautionCtx = false; this._cautionNotify = false;
    this._celebrateT = 0;
    this._dirTimer = 0.4;
    this._initialBurst = 5;
    this._pitCd = 0;
    this._seatTmp = [{ row: 0, x: 0 }, { row: 0, x: 0 }];
    this._rivals = null;
    this._ncPos = this._carPos; this._ncSpeed = 0; this._ncIsPlayer = true;

    // ---------------------------------------------------------- palettes -> linear rgb
    const toLin = (arr) => {
      const out = new Float32Array(arr.length * 3);
      for (let i = 0; i < arr.length; i++) {
        this._color.setHex(arr[i]);
        out[i * 3] = this._color.r; out[i * 3 + 1] = this._color.g; out[i * 3 + 2] = this._color.b;
      }
      return out;
    };
    this._palShirt = toLin(SHIRTS); this._palKid = toLin(KID_SHIRTS); this._palPants = toLin(PANTS);
    this._palSkin = toLin(SKIN); this._palHair = toLin(HAIR); this._palCap = toLin(CAPS);
    this._palTeam = toLin(TEAMS); this._palBalloon = toLin(BALLOONS);
    this._palMisc = toLin([HIVIS, MARSHAL_ORANGE, VENDOR_WHITE, PHOTOG_VEST, 0x1b1e24, 0x3a3f47, 0xffffff, 0xc8201a]);

    // ---------------------------------------------------------- materials (unique cache keys; atmosphere wired)
    const atmoOpts = { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0 };
    const mkMat = (key, params) => {
      const m = new T.MeshStandardMaterial(params);
      m.customProgramCacheKey = () => key;
      if (typeof applyWorldAtmosphere === "function") {
        m.onBeforeCompile = (shader) => { applyWorldAtmosphere(shader, atmoOpts); };
      }
      return m;
    };
    this._bodyMat = mkMat("ApexCrowdLifeBody2026_v1", { color: 0xffffff, roughness: 0.84, metalness: 0.02, vertexColors: true });
    this._propMat = mkMat("ApexCrowdLifeProp2026_v1", { color: 0xffffff, roughness: 0.46, metalness: 0.18, vertexColors: true });
    this._balloonMat = mkMat("ApexCrowdLifeBalloon2026_v1", { color: 0xffffff, roughness: 0.24, metalness: 0.06, vertexColors: true });
    this._materials = [this._bodyMat, this._propMat, this._balloonMat];

    // ---------------------------------------------------------- meshes
    const bodyGeos = buildBodyGeos(T);
    const bodyNames = ["pelvis", "torsos", "heads", "hair", "upper arms", "forearms", "thighs", "shins"];
    const bodyMult = [1, 1, 1, 1, 2, 2, 2, 2];
    this._bodyMult = bodyMult;
    this._body = [];
    this._bodyArr = [];
    for (let m = 0; m < NBODY; m++) {
      const cap = MAX_ACTORS * bodyMult[m];
      const mesh = new T.InstancedMesh(bodyGeos[m], this._bodyMat, cap);
      mesh.name = "Crowd life " + bodyNames[m];
      this._setupMesh(mesh, cap);
      this._body.push(mesh);
      this._bodyArr.push(mesh.instanceMatrix.array);
      this._root.add(mesh);
    }
    const propGeos = buildPropGeos(T);
    this._propMesh = [];
    this._propArr = [];
    this._props = [];
    this._propSlots = [];
    for (let k = 0; k < NPROP; k++) {
      const cap = PROP_CAP[k];
      const mesh = new T.InstancedMesh(propGeos[k], k === P_BALLOON || k === P_BALL ? this._balloonMat : this._propMat, cap);
      mesh.name = "Crowd life " + PROP_NAMES[k];
      this._setupMesh(mesh, cap);
      this._propMesh.push(mesh);
      this._propArr.push(mesh.instanceMatrix.array);
      this._root.add(mesh);
      const slots = [];
      for (let i = 0; i < cap; i++) {
        const p = new Prop(k, i);
        p.gi = this._props.length;
        slots.push(p);
        this._props.push(p);
      }
      this._propSlots.push(slots);
    }

    // ---------------------------------------------------------- pools
    this._actors = [];
    for (let i = 0; i < MAX_ACTORS; i++) {
      const a = new Actor(i, T);
      this._actors.push(a);
    }
    this._vigs = [];
    for (let i = 0; i < MAX_VIG; i++) this._vigs.push(new Vignette(i));
    this._fires = [];
    for (let i = 0; i < MAX_FIRES; i++) this._fires.push(new Fire());
    this._vCooldown = new Float32Array(NV);
    this._vCount = new Int8Array(NV);
    this._scoreTmp = new Float32Array(N_AMBIENT);

    // ---------------------------------------------------------- world anchors
    this._stands = [];
    this._anchors = [];
    this._pit = null;
    this._mainStand = -1;
    this._buildAnchors();
    this._stats.anchors = this._anchors.length;

    if (scene && typeof scene.add === "function") scene.add(this._root);
  }

  // ================================================================ public API
  get root() { return this._root; }
  get stats() { return this._stats; }
  get materials() { return this._materials ? this._materials.slice() : []; }
  setEffects(effects) { this._effects = effects || null; }

  /** Force-start a named vignette near a position (debug/tests). Returns true if started. */
  triggerVignette(name, nearPos = null) {
    if (!this._enabled) return false;
    let type = -1;
    for (let i = 0; i < NV; i++) if (V_NAMES[i] === name) { type = i; break; }
    if (type < 0) return false;
    if (type < N_AMBIENT && this._subdued && V_DROPS_ON_CAUTION[type]) return false;
    if (nearPos) {
      // Temporarily bias anchor scoring toward nearPos
      this._biasX = nearPos.x; this._biasY = nearPos.y; this._biasZ = nearPos.z; this._bias = true;
    }
    let ok = false;
    if (type === V_PIT) ok = this._startPit() >= 0;
    else if (type === V_PIT_CHEER) ok = this._startPitCheer(true) >= 0;
    else if (type === V_PIT_HIGHFIVE) ok = this._startPitHighFive(1) >= 0;
    else if (type === V_EVAC) ok = nearPos ? this._startEvac(nearPos.x, nearPos.y, nearPos.z, true) >= 0 : false;
    else if (type === V_MARSHAL) ok = nearPos ? this._startMarshals(nearPos.x, nearPos.y, nearPos.z, -1) >= 0 : false;
    else ok = this._startAmbient(type, true) >= 0;
    this._bias = false;
    return ok;
  }

  /**
   * Boot / context-restore prewarm: expose one tiny instance of every mesh so its program, geometry and
   * instance buffers reach the GPU behind the splash instead of when the first scene starts.
   */
  setPrewarm(on, pos = null) {
    if (!this._enabled) return;
    const meshes = this._root.children;
    for (let m = 0; m < meshes.length; m++) {
      const mesh = meshes[m];
      const arr = mesh.instanceMatrix.array;
      zeroWrite(arr, 0);
      if (on) {
        arr[0] = arr[5] = arr[10] = 0.02;
        arr[12] = pos && Number.isFinite(pos.x) ? pos.x : 0;
        arr[13] = pos && Number.isFinite(pos.y) ? pos.y : 0;
        arr[14] = pos && Number.isFinite(pos.z) ? pos.z : 0;
        arr[15] = 1;
        mesh.count = Math.max(1, mesh.count);
        mesh.visible = true;
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
    if (!on) {
      // Slot 0 was borrowed: anything alive re-poses on the next update
      for (let i = 0; i < MAX_ACTORS; i++) this._actors[i].posed = false;
      this._finalizeMeshes();
    }
  }

  update(dtSec, ctx) {
    if (!this._enabled) return;
    let dt = Number.isFinite(dtSec) ? dtSec : 0;
    if (dt < 0) dt = 0; else if (dt > 0.1) dt = 0.1;
    this._readCtx(ctx, dt);
    if ((ctx && ctx.paused) || dt <= 0) {
      this._finalizeMeshes(true); // the photo camera may turn while nothing updates
      this._pushReaction();
      return;
    }
    this._time += dt;
    this._frame++;

    // Global reaction decay (frame-rate independent)
    this._shock *= Math.exp(-1.1 * dt);
    if (this._shock < 0.002) this._shock = 0;
    if (this._panicHold > 0) this._panicHold -= dt;
    else { this._panic *= Math.exp(-0.32 * dt); if (this._panic < 0.004) this._panic = 0; }
    this._fightPanic *= Math.exp(-0.9 * dt);
    if (this._celebrateT > 0) this._celebrateT -= dt;
    for (let i = 0; i < NV; i++) if (this._vCooldown[i] > 0) this._vCooldown[i] -= dt;
    if (this._pitCd > 0) this._pitCd -= dt;

    this._director(dt);
    this._stepVignettes(dt);
    this._stepFires(dt);
    this._stepActors(dt);
    this._stepProps(dt);
    this._finalizeMeshes();
    this._pushReaction();
    this._updateStats();
  }

  /** Run the crowd forward without waiting, e.g. after a replay jump, so the stands are never empty. */
  settle(ctx, steps = 40) {
    if (!this._enabled || !ctx) return;
    const paused = ctx.paused;
    ctx.paused = false;
    for (let i = 0; i < steps; i++) this.update(0.05, ctx);
    ctx.paused = paused;
  }

  notify(kind, data = null) {
    if (!this._enabled || typeof kind !== "string") return;
    const d = data || null;
    switch (kind) {
      case "lights_out":
        this._reactAll(A_PHONE, 6.5, 0, 0, 0, L_CAR);
        break;
      case "checkered": {
        this._celebrateT = 14;
        this._reactAll(A_CHEER, 9, 0, 0, 0, L_NONE);
        if (d && d.win) this._startPitCheer(true);
        else this._startPitCheer(false);
        break;
      }
      case "overtake": {
        if (this._subdued) break;
        const big = d && (d.toP1 || (d.gained | 0) >= 2);
        this._reactAll(big ? A_JUMP : A_CHEER, big ? 4.5 : 3.0, 0, 0, 0, L_NONE);
        break;
      }
      case "lead_change":
        if (d && d.playerLeads) { this._reactAll(A_JUMP, 4.5, 0, 0, 0, L_NONE); this._celebrateT = 6; }
        else if (d && d.playerLost) this._reactAll(A_HANDS_HEAD, 2.8, 0, 0, 0, L_NONE);
        else this._reactAll(A_CLAP, 1.8, 0, 0, 0, L_NONE);
        break;
      case "position_lost":
        this._reactAll(A_HANDS_HEAD, 2.6, 0, 0, 0, L_NONE);
        break;
      case "near_miss": {
        this._shock = Math.max(this._shock, 0.35);
        const p = d && d.pos;
        if (p) this._reactAll(A_GASP, 1.6, 70, p.x, p.z, L_POINT, p.y);
        else this._reactAll(A_GASP, 1.4, 0, 0, 0, L_NONE);
        break;
      }
      case "crash":
        this._onCrash(d);
        break;
      case "fire":
        this._onFire(d);
        break;
      case "caution":
        this._cautionNotify = !!(d && d.on);
        this._applySubdued();
        break;
      case "pit_stop_start":
        this._onPitStopStart();
        break;
      case "pit_stop_complete": {
        const g = d ? d.grade : null;
        if (g === "slow") break; // nothing to celebrate
        this._startPitHighFive(g === "perfect" ? 2 : 1);
        break;
      }
      default:
        break;
    }
  }

  reset() {
    if (!this._enabled) return;
    for (let i = 0; i < MAX_VIG; i++) this._vigs[i].active = false;
    for (let i = 0; i < MAX_ACTORS; i++) this._freeActor(this._actors[i]);
    for (let i = 0; i < this._props.length; i++) this._freeProp(this._props[i]);
    for (let i = 0; i < MAX_FIRES; i++) { this._fires[i].active = false; this._fires[i].id = null; this._fires[i].vig = -1; }
    this._vCooldown.fill(0);
    this._vCount.fill(0);
    this._shock = 0; this._panic = 0; this._panicHold = 0; this._fightPanic = 0;
    this._wavePhase = 0; this._waveActive = 0;
    this._panicPos.set(0, -9999, 0); this._panicR = 0.01; this._alarmed = false;
    if (this._pit) this._pit.vig = -1;
    this._hasCar = false; this._carVel.set(0, 0, 0);
    this._cautionNotify = false; this._cautionCtx = false; this._subdued = false;
    this._celebrateT = 0;
    // A different show after every restart (still deterministic for a given seed and call sequence)
    this._epoch++;
    this._rs = (this._seed0 + Math.imul(this._epoch, 0x9E3779B9)) >>> 0;
    this._dirTimer = 0.4; this._initialBurst = 5; this._pitCd = 0;
    this._time = 0;
    for (let k = 0; k < this._anchors.length; k++) { this._anchors[k].busy = 0; this._anchors[k].occupied = 0; }
    for (let m = 0; m < NBODY; m++) { this._body[m].instanceMatrix.needsUpdate = true; }
    for (let k = 0; k < NPROP; k++) { this._propMesh[k].instanceMatrix.needsUpdate = true; }
    this._stats.lastVignette = "";
    this._stats.activeActors = 0; this._stats.fires = 0; this._stats.balloonsAirborne = 0; this._stats.poseUpdates = 0;
    this._pushReaction();
    this._updateStats();
  }

  dispose() {
    if (!this._enabled) return;
    if (this._root.parent) this._root.parent.remove(this._root);
    for (const m of this._body) m.geometry.dispose();
    for (const m of this._propMesh) m.geometry.dispose();
    for (const m of this._materials) m.dispose();
  }

  // ================================================================ construction helpers
  _setupMesh(mesh, cap) {
    const T = this._T;
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    mesh.frustumCulled = false; // tiny pools; never pop when actors stride out of a stale bounding sphere
    mesh.castShadow = false;
    mesh.userData.skipShadowCast = true; // Lighting would otherwise re-enable casting and double the draw calls
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.userData.dynamicTransform = true;
    mesh.userData.crowdLife = true;
    const arr = mesh.instanceMatrix.array;
    for (let i = 0; i < cap; i++) zeroWrite(arr, i * 16);
    this._color.setRGB(1, 1, 1);
    for (let i = 0; i < cap; i++) mesh.setColorAt(i, this._color);
    mesh.instanceColor.setUsage(T.DynamicDrawUsage);
    mesh.count = cap; // full count until the first update so boot-time prewarm compiles the program
    mesh.boundingSphere = new T.Sphere(new T.Vector3(), 1e5);
  }

  _rand() {
    let t = (this._rs = (this._rs + 0x6D2B79F5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  _ground(x, z, fallback) {
    const f = this._amb?.userData?.sampleGroundHeight;
    if (typeof f === "function") {
      const y = f(x, z);
      if (Number.isFinite(y)) return y;
    }
    return fallback;
  }

  _buildAnchors() {
    const ud = this._amb?.userData || {};
    const stands = Array.isArray(ud.crowdStands) ? ud.crowdStands : [];
    const anchors = this._anchors;
    let id = 0;
    const push = (kind, x, y, z, yaw, stand, lx, extra = null) => {
      const a = { id: id++, kind, x, y, z, yaw, stand, lx, busy: 0, occupied: 0, fx: Math.sin(yaw), fz: Math.cos(yaw), rx: Math.cos(yaw), rz: -Math.sin(yaw), booth: null };
      if (extra) Object.assign(a, extra);
      anchors.push(a);
      return a;
    };
    for (let si = 0; si < stands.length; si++) {
      const sd = stands[si];
      if (!sd || !sd.base || !sd.right || !sd.fwdOut) continue;
      const st = {
        ox: sd.base[0], oy: sd.base[1], oz: sd.base[2],
        rx: sd.right[0], rz: sd.right[2], fx: sd.fwdOut[0], fz: sd.fwdOut[2],
        L: sd.L || 20, tiers: sd.tiers || 4, isMain: !!sd.isMain,
        stepH: sd.stepH || 0.49, stepD: sd.stepD || 1.06,
        depth: sd.depth || (sd.tiers || 4) * (sd.stepD || 1.06),
        aisleXs: Array.isArray(sd.aisleXs) ? sd.aisleXs.slice() : [],
        emptySeats: Array.isArray(sd.emptySeats) ? sd.emptySeats : null,
        trackYaw: Math.atan2(-(sd.fwdOut[0]), -(sd.fwdOut[2])),
      };
      const sIdx = this._stands.length;
      this._stands.push(st);
      if (st.isMain && this._mainStand < 0) this._mainStand = sIdx;
      const p = this._v1;
      for (let k = 0; k < st.aisleXs.length; k++) {
        const ax = st.aisleXs[k];
        this._standPt(sIdx, ax, (Math.floor(st.tiers * 0.5) + 1) * st.stepH, Math.floor(st.tiers * 0.5) * st.stepD + 0.6, p);
        push(K_AISLE, p.x, p.y, p.z, st.trackYaw, sIdx, ax);
      }
      for (let lx = -st.L * 0.5 + 2.5; lx <= st.L * 0.5 - 2.5; lx += 9) {
        this._frontPt(sIdx, lx, p);
        push(K_FRONT, p.x, p.y, p.z, st.trackYaw, sIdx, lx);
      }
      for (let lx = -st.L * 0.5 + 4; lx <= st.L * 0.5 - 4; lx += 12) {
        this._topPt(sIdx, lx, p);
        push(K_TOP, p.x, p.y, p.z, st.trackYaw, sIdx, lx);
      }
    }
    // Photographer holes behind catch fences (thinned to >= 22 m apart)
    const photo = Array.isArray(ud.photoSites) ? ud.photoSites : [];
    let nPhoto = 0;
    for (let i = 0; i < photo.length && nPhoto < 40; i++) {
      const s = photo[i];
      if (!s || !s.pos || !s.face) continue;
      let clash = false;
      for (let k = 0; k < anchors.length; k++) {
        const a = anchors[k];
        if (a.kind !== K_PHOTO) continue;
        const dx = a.x - s.pos[0], dz = a.z - s.pos[2];
        if (dx * dx + dz * dz < 22 * 22) { clash = true; break; }
      }
      if (clash) continue;
      push(K_PHOTO, s.pos[0], s.pos[1], s.pos[2], Math.atan2(s.face[0], s.face[1]), -1, 0);
      nPhoto++;
    }
    const sites = ud.raceDaySites || null;
    if (sites) {
      const VDX = [-7.2, -2.4, 2.4, 7.2], VDZ = [3.4, 3.8, 3.8, 3.4];
      for (const fz of sites.fanZones || []) {
        if (!fz || !fz.pos || !fz.right || !fz.fwdOut) continue;
        const toTrackYaw = Math.atan2(-fz.fwdOut[0], -fz.fwdOut[2]);
        for (const ox of [-5, 0, 5]) {
          const x = fz.pos[0] + fz.right[0] * ox + fz.fwdOut[0] * -1.6;
          const z = fz.pos[2] + fz.right[2] * ox + fz.fwdOut[2] * -1.6;
          push(K_FAN, x, this._ground(x, z, fz.pos[1]), z, toTrackYaw + (ox === 0 ? 0 : ox * 0.12), -1, 0);
        }
        const primary = fz.kind === "primary";
        const nb = primary ? 4 : 2;
        for (let vi = 0; vi < nb; vi++) {
          const vx = primary ? VDX[vi] : (vi === 0 ? -3.4 : 3.4);
          const vz = primary ? VDZ[vi] : VDZ[vi === 0 ? 0 : 2];
          // Customer stands ~0.9 m in front of the serving window (window faces -fwdOut)
          const cx = fz.pos[0] + fz.right[0] * vx + fz.fwdOut[0] * (vz - 2.15);
          const cz = fz.pos[2] + fz.right[2] * vx + fz.fwdOut[2] * (vz - 2.15);
          const sx = fz.pos[0] + fz.right[0] * vx + fz.fwdOut[0] * (vz - 0.75);
          const sz = fz.pos[2] + fz.right[2] * vx + fz.fwdOut[2] * (vz - 0.75);
          const faceBooth = Math.atan2(fz.fwdOut[0], fz.fwdOut[2]);
          push(K_BOOTH, cx, this._ground(cx, cz, fz.pos[1]), cz, faceBooth, -1, 0, {
            booth: { sx, sy: this._ground(sx, sz, fz.pos[1]), sz, staffYaw: toTrackYaw },
          });
        }
      }
      for (const camp of sites.rvCamps || []) {
        if (!camp || !camp.pos || !camp.toTrack) continue;
        const r = camp.right || [camp.toTrack[2], 0, -camp.toTrack[0]];
        const yaw = Math.atan2(camp.toTrack[0], camp.toTrack[2]);
        for (const ox of [-5, 5]) {
          const x = camp.pos[0] + r[0] * ox + camp.toTrack[0] * 7.5;
          const z = camp.pos[2] + r[2] * ox + camp.toTrack[2] * 7.5;
          push(K_RV, x, this._ground(x, z, camp.pos[1]), z, yaw, -1, 0);
        }
      }
      const mb = sites.medicalBay;
      if (mb && mb.pos) {
        const yaw = mb.fwdOut ? Math.atan2(-mb.fwdOut[0], -mb.fwdOut[2]) : 0;
        push(K_MED, mb.pos[0], this._ground(mb.pos[0], mb.pos[2], mb.pos[1]), mb.pos[2], yaw, -1, 0);
      }
    }
    const pl = ud.pitLane;
    if (pl && pl.base && pl.th0 && pl.fwdOut && Array.isArray(pl.boxes) && pl.boxes.length) {
      let playerIdx = 0;
      for (let i = 0; i < pl.boxes.length; i++) if (pl.boxes[i].isPlayer) playerIdx = i;
      this._pit = {
        bx: pl.base[0], by: pl.base[1], bz: pl.base[2],
        tx: pl.th0[0], tz: pl.th0[2], fx: pl.fwdOut[0], fz: pl.fwdOut[2],
        boxes: pl.boxes.map((b) => b.along),
        playerIdx,
        trackYaw: Math.atan2(-pl.fwdOut[0], -pl.fwdOut[2]),
        garageYaw: Math.atan2(pl.fwdOut[0], pl.fwdOut[2]),
        alongYaw: Math.atan2(pl.th0[0], pl.th0[2]),
        vig: -1,
      };
    }
  }

  _standPt(si, lx, ly, lz, out) {
    const st = this._stands[si];
    out.x = st.ox + st.rx * lx + st.fx * lz;
    out.y = st.oy + ly;
    out.z = st.oz + st.rz * lx + st.fz * lz;
    return out;
  }
  _aislePt(si, ax, row, offX, out) {
    const st = this._stands[si];
    const r = clamp(row, 0, st.tiers - 1);
    return this._standPt(si, ax + offX, (r + 1) * st.stepH, r * st.stepD + 0.62, out);
  }
  _rowPt(si, lx, row, out) {
    const st = this._stands[si];
    const r = clamp(row, 0, st.tiers - 1);
    return this._standPt(si, lx, (r + 1) * st.stepH, r * st.stepD + 0.26, out);
  }
  /** Front rail: standing in the first-row footwell right behind the terrace glass. */
  _frontPt(si, lx, out) {
    const st = this._stands[si];
    return this._standPt(si, clamp(lx, -st.L * 0.5 + 0.8, st.L * 0.5 - 0.8), st.stepH, 0.16, out);
  }
  /** Grass verge on the track side of the terrace wall (stewards and marshals only). */
  _vergePt(si, lx, out) {
    const st = this._stands[si];
    this._standPt(si, clamp(lx, -st.L * 0.5 - 6, st.L * 0.5 + 6), 0, -1.7, out);
    out.y = this._ground(out.x, out.z, st.oy);
    return out;
  }
  _topPt(si, lx, out) {
    const st = this._stands[si];
    return this._standPt(si, clamp(lx, -st.L * 0.5 + 0.8, st.L * 0.5 - 0.8), st.tiers * st.stepH, st.depth - 0.36, out);
  }
  _standAlong(si, x, z) {
    const st = this._stands[si];
    return (x - st.ox) * st.rx + (z - st.oz) * st.rz;
  }
  /** Height of the stairs at a world position inside a stand. */
  _slopeY(si, x, z) {
    const st = this._stands[si];
    const lz = (x - st.ox) * st.fx + (z - st.oz) * st.fz;
    return st.oy + clamp((lz - 0.62) / st.stepD + 1, 1, st.tiers) * st.stepH;
  }
  /** Nearest stairs to `lx`, preferring ones that are not right next to `avoidLx`. */
  _aisleNear(si, lx, avoidLx = NaN) {
    const xs = this._stands[si].aisleXs;
    let best = NaN, bd = 1e9;
    for (let q = 0; q < xs.length; q++) {
      let d = Math.abs(xs[q] - lx);
      if (Number.isFinite(avoidLx) && Math.abs(xs[q] - avoidLx) < 3) d += 12;
      if (d < bd) { bd = d; best = xs[q]; }
    }
    return Number.isFinite(best) ? best : lx;
  }
  /** Walk out of a stand: along the row to the stairs at `ax`, up them, then along the back wall. */
  _climbOut(a, ax, dir, speed) {
    const si = a.stand, st = this._stands[si], p = this._v3;
    const lx = this._standAlong(si, a.x, a.z);
    const lz = (a.x - st.ox) * st.fx + (a.z - st.oz) * st.fz;
    const row = clamp(Math.floor(lz / st.stepD), 0, st.tiers - 1);
    const lane = 0.24 * (a.seed < 0.5 ? -1 : 1);
    a.moving = false; a.pathN = 0; a.pathI = 0;
    if (lz < st.depth - 0.7) {
      if (Math.abs(lx - ax) > 0.6) { this._rowPt(si, ax + lane, row, p); this._queue(a, p.x, p.y, p.z); }
      this._aislePt(si, ax, st.tiers - 1, lane, p); this._queue(a, p.x, p.y, p.z);
      this._topPt(si, ax + lane, p); this._queue(a, p.x, p.y, p.z);
    } else ax = lx;
    // Everybody gets a place of their own along the top two rows
    const k = a.i % 18, end = clamp(ax + dir * 7, -st.L * 0.5 + 0.8, st.L * 0.5 - 0.8) - dir * 0.5 * (k % 9);
    if (k < 9) this._topPt(si, end, p); else this._rowPt(si, end, st.tiers - 2, p);
    this._queue(a, p.x, p.y, p.z);
    a.speed = speed;
    a.faceMode = FM_MOVE;
  }

  _pitPt(along, zOff, out) {
    const p = this._pit;
    out.x = p.bx + p.tx * along + p.fx * zOff;
    out.z = p.bz + p.tz * along + p.fz * zOff;
    out.y = this._ground(out.x, out.z, p.by);
    return out;
  }
  _groundSpot(anc, offX, offZ, out) {
    out.x = anc.x + anc.rx * offX + anc.fx * offZ;
    out.z = anc.z + anc.rz * offX + anc.fz * offZ;
    out.y = this._ground(out.x, out.z, anc.y);
    return out;
  }

  // ================================================================ context
  _readCtx(ctx, dt) {
    const c = ctx || null;
    const cp = c && c.carPos;
    if (cp && Number.isFinite(cp.x) && Number.isFinite(cp.z)) {
      if (this._hasCar && dt > 0) {
        const ivx = (cp.x - this._carPrev.x) / dt, ivy = (cp.y - this._carPrev.y) / dt, ivz = (cp.z - this._carPrev.z) / dt;
        const jump = ivx * ivx + ivz * ivz > 160 * 160;
        if (!jump) {
          const k = 1 - Math.exp(-8 * dt);
          this._carVel.x += (ivx - this._carVel.x) * k;
          this._carVel.y += (ivy - this._carVel.y) * k;
          this._carVel.z += (ivz - this._carVel.z) * k;
        }
      }
      this._carPos.set(cp.x, Number.isFinite(cp.y) ? cp.y : 0, cp.z);
      this._carPrev.copy(this._carPos);
      this._hasCar = true;
    }
    this._carSpeed = c && Number.isFinite(c.carSpeed) ? Math.abs(c.carSpeed) : Math.hypot(this._carVel.x, this._carVel.z);
    const cam = c && c.camPos;
    if (cam && Number.isFinite(cam.x)) this._camPos.set(cam.x, cam.y, cam.z);
    else if (this._hasCar) this._camPos.copy(this._carPos);
    const cf = c && c.camFwd;
    if (cf && Number.isFinite(cf.x)) {
      this._camFwd.set(cf.x, cf.y, cf.z);
      const l = this._camFwd.length();
      if (l > 1e-4) this._camFwd.multiplyScalar(1 / l); else this._camFwd.set(0, 0, -1);
    }
    this._cockpit = !!(c && c.cockpit);
    this._rivals = c && Array.isArray(c.rivals) && c.rivals.length ? c.rivals : null;
    const caution = !!(c && c.caution); // debounced race caution; flagMode 2 also means 'you ran wide'
    if (caution !== this._cautionCtx) { this._cautionCtx = caution; this._applySubdued(); }
    const heli = this._amb?.userData?.tvHelicopter;
    if (heli && heli.position) this._heliPos.copy(heli.position);
  }

  _applySubdued() {
    const sub = this._cautionCtx || this._cautionNotify;
    if (sub === this._subdued) return;
    this._subdued = sub;
    if (!sub) return;
    // People settle: end celebratory vignettes and calm reactions
    for (let i = 0; i < MAX_VIG; i++) {
      const v = this._vigs[i];
      if (v.active && v.type < N_AMBIENT && V_DROPS_ON_CAUTION[v.type]) this._calmDown(v);
    }
    for (let i = 0; i < MAX_ACTORS; i++) {
      const a = this._actors[i];
      if (!a.active) continue;
      if (a.react === A_CHEER || a.react === A_JUMP || a.react === A_FIST || a.react === A_DANCE) { a.react = 0; a.reactT = 0; }
    }
  }

  // ================================================================ director
  _focusDist(x, z) {
    let dx = x - this._camPos.x, dz = z - this._camPos.z;
    let d = Math.sqrt(dx * dx + dz * dz);
    if (this._hasCar) {
      dx = x - this._carPos.x; dz = z - this._carPos.z;
      const dc = Math.sqrt(dx * dx + dz * dz);
      if (dc < d) d = dc;
    }
    return d;
  }

  _inView(x, y, z, maxD) {
    const dx = x - this._camPos.x, dy = y - this._camPos.y, dz = z - this._camPos.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > maxD * maxD) return false;
    if (d2 < 36) return true;
    const d = Math.sqrt(d2);
    return (dx * this._camFwd.x + dy * this._camFwd.y + dz * this._camFwd.z) > 0.35 * d;
  }

  _director(dt) {
    // Pit-lane life: always some activity when the pit is near the camera or car
    if (this._pit && this._pit.vig < 0 && this._pitCd <= 0) {
      this._pitPt(this._pit.boxes[this._pit.playerIdx], 0, this._v1);
      if (this._focusDist(this._v1.x, this._v1.z) < 170) this._startPit();
      this._pitCd = 4;
    }
    this._dirTimer -= dt;
    if (this._dirTimer > 0) return;
    let ambient = 0;
    for (let i = 0; i < MAX_VIG; i++) if (this._vigs[i].active && this._vigs[i].ambient) ambient++;
    if (ambient >= MAX_AMBIENT_VIG) { this._dirTimer = 1.0; return; }
    let freeActors = 0;
    for (let i = 0; i < MAX_ACTORS; i++) if (!this._actors[i].active) freeActors++;
    if (freeActors < 4) { this._dirTimer = 1.5; return; }
    // Weighted pick among eligible ambient types
    let total = 0;
    const sc = this._scoreTmp;
    for (let t = 0; t < N_AMBIENT; t++) {
      let w = V_WEIGHT[t];
      if (this._vCooldown[t] > 0 || this._vCount[t] >= V_MAXCONC[t]) w = 0;
      if (this._subdued) w *= V_DROPS_ON_CAUTION[t] ? 0 : 0.55;
      if (this._alarmed && t !== V_PHONES && t !== V_PHOTOG) w = 0; // nobody starts a beach ball beside a fire
      if (t === V_WAVE) {
        if (this._mainStand < 0) w = 0;
        else {
          this._standPt(this._mainStand, 0, 3, 4, this._v1);
          if (this._focusDist(this._v1.x, this._v1.z) > 220) w = 0;
          if (this._celebrateT > 0) w *= 2.5;
        }
      }
      if (t === V_SCUFFLE && this._celebrateT > 0) w = 0;
      sc[t] = w;
      total += w;
    }
    if (total <= 0) { this._dirTimer = 1.2; return; }
    let r = this._rand() * total;
    let pick = -1;
    for (let t = 0; t < N_AMBIENT; t++) {
      r -= sc[t];
      if (sc[t] > 0 && r <= 0) { pick = t; break; }
    }
    if (pick < 0) pick = 0;
    const started = this._startAmbient(pick, false) >= 0;
    if (this._initialBurst > 0 && started) { this._initialBurst--; this._dirTimer = 0.35; }
    else this._dirTimer = started ? 1.6 + this._rand() * 2.6 : 0.7;
    if (this._carSpeed > 12) this._dirTimer = Math.min(this._dirTimer, started ? 0.35 : 0.3); // 2 s is 100 m at speed
  }

  _pickAnchor(mask, needStand, maxDist) {
    let best = null;
    let bestScore = -1e9;
    const n = this._anchors.length;
    // At speed, stage scenes where the car will be in ~3 s, so they are under way before it arrives
    const moving = !this._bias && this._hasCar && this._carSpeed > 12;
    const ax = this._carPos.x + this._carVel.x * 3.2, az = this._carPos.z + this._carVel.z * 3.2;
    for (let k = 0; k < n; k++) {
      const a = this._anchors[k];
      if (!(a.kind & mask) || a.busy > 0 || a.occupied > 0) continue;
      if (needStand && a.stand < 0) continue;
      let d;
      if (this._bias) {
        const dx = a.x - this._biasX, dz = a.z - this._biasZ;
        d = Math.sqrt(dx * dx + dz * dz);
        const s = -d + this._rand() * 2;
        if (s > bestScore) { bestScore = s; best = a; }
        continue;
      }
      const cx = a.x - this._camPos.x, cz = a.z - this._camPos.z;
      const camD2 = cx * cx + cz * cz;
      let s;
      if (moving) {
        const dx = a.x - ax, dz = a.z - az;
        d = Math.sqrt(dx * dx + dz * dz);
        if (d > maxDist) continue;
        if ((a.x - this._carPos.x) * this._carVel.x + (a.z - this._carPos.z) * this._carVel.z < 0) continue;
        s = 1.2 - Math.abs(d - 30) / 60;
        if (camD2 > 90 * 90) s += 0.6;
        else if (camD2 < 65 * 65 && this._initialBurst <= 0 && this._inView(a.x, a.y + 1, a.z, 65)) s -= 2;
      } else {
        d = this._focusDist(a.x, a.z);
        if (d > maxDist) continue;
        s = 1.2 - Math.abs(d - 42) / 60;
        // Dressing the set after a reset may happen in view; later nobody appears under the player's nose
        if (this._inView(a.x, a.y + 1, a.z, maxDist)) s += this._initialBurst > 0 || camD2 > 40 * 40 ? 0.9 : -1.5;
        if (d < 9) s -= 0.6;
      }
      s += this._rand() * 0.7;
      if (s > bestScore) { bestScore = s; best = a; }
    }
    return best;
  }

  _allocVig(type, ambient) {
    for (let i = 0; i < MAX_VIG; i++) {
      const v = this._vigs[i];
      if (v.active) continue;
      v.active = true;
      v.type = type;
      v.phase = 0;
      v.t = 0;
      v.total = 0;
      v.anchor = null;
      v.stand = -1;
      v.row = 0;
      v.lx = 0;
      v.n = 0;
      v.np = 0;
      v.a.fill(-1);
      v.p.fill(-1);
      v.f.fill(0);
      v.k = 0;
      v.fire = -1;
      v.farT = 0;
      v.ambient = ambient;
      this._vCount[type]++;
      return v;
    }
    return null;
  }

  _vigAdd(v, ai) {
    if (ai < 0) return -1;
    if (v.n < v.a.length) v.a[v.n++] = ai;
    this._actors[ai].vig = v.i;
    return ai;
  }
  _vigProp(v, pi) {
    if (pi < 0) return -1;
    if (v.np < v.p.length) v.p[v.np++] = pi;
    return pi;
  }

  _beginVig(v) {
    this._stats.vignettesStarted++;
    this._stats.lastVignette = V_NAMES[v.type];
    if (v.anchor) {
      v.anchor.busy++;
      for (let k = 0; k < v.n; k++) {
        if (v.a[k] < 0) continue;
        this._actors[v.a[k]].anchor = v.anchor;
        v.anchor.occupied++;
      }
    }
  }

  _abortVig(v) {
    // Failed to staff: release everything immediately
    for (let k = 0; k < v.n; k++) if (v.a[k] >= 0) this._freeActor(this._actors[v.a[k]]);
    for (let k = 0; k < v.np; k++) if (v.p[k] >= 0) this._freeProp(this._props[v.p[k]]);
    v.active = false;
    this._vCount[v.type]--;
    return -1;
  }

  _endVignette(v, completed = true) {
    if (!v.active) return;
    for (let k = 0; k < v.n; k++) {
      const ai = v.a[k];
      if (ai < 0) continue;
      const a = this._actors[ai];
      if (a.active && a.vig === v.i) this._dismiss(a);
    }
    for (let k = 0; k < v.np; k++) {
      const pi = v.p[k];
      if (pi < 0) continue;
      const p = this._props[pi];
      // Props held by dismissed actors and flying balloons live on; a ball or hat left in play drops and settles
      if (p.active && p.owner < 0 && p.sim === 0) {
        if (v.stand >= 0 && (p.kind === P_BALL || p.kind === P_CAP)) {
          this._releaseProp(p.gi, 2, 0, 0, 0);
          p.floorY = this._slopeY(v.stand, p.x, p.z) + (p.kind === P_BALL ? 0.21 : 0.03);
        } else this._freeProp(p);
      }
    }
    if (v.anchor) v.anchor.busy = Math.max(0, v.anchor.busy - 1);
    if (v.type === V_PIT && this._pit) this._pit.vig = -1;
    if (v.fire >= 0 && this._fires[v.fire].vig === v.i) this._fires[v.fire].vig = -1;
    if (v.type === V_WAVE) this._waveActive = 0;
    v.active = false;
    this._vCount[v.type]--;
    if (completed) this._stats.vignettesCompleted++;
    if (v.type < N_AMBIENT) this._vCooldown[v.type] = V_COOLDOWN[v.type] * (0.75 + 0.5 * this._rand());
  }

  // ================================================================ actors
  _spawn(role, x, y, z, yaw, v) {
    let a = null;
    for (let i = 0; i < MAX_ACTORS; i++) {
      if (!this._actors[i].active) { a = this._actors[i]; break; }
    }
    if (!a) {
      // Pool full: recycle whoever has already finished their scene and is farthest from the camera
      let far = -1;
      for (let i = 0; i < MAX_ACTORS; i++) {
        const o = this._actors[i];
        if (o.leaving && o.attachTo < 0 && !o.panicStage && o.dist > far) { far = o.dist; a = o; }
      }
      if (!a) return -1;
      this._freeActor(a);
    }
    a.active = true;
    a.role = role;
    a.scale = role === R_KID ? 0.6 + this._rand() * 0.06 : 0.94 + this._rand() * 0.12;
    a.x = x; a.y = y; a.z = z;
    a.yaw = yaw; a.faceYaw = yaw; a.faceMode = FM_YAW;
    a.lookMode = L_NONE; a.lookRef = -1;
    a.act = A_IDLE; a.actT = 0; a.fast = false;
    a.react = 0; a.reactT = 0; a.passCd = this._rand() * 3;
    a.busy = false;
    a.panicStage = 0; a.panicT = 0;
    a.moving = false; a.pathN = 0; a.pathI = 0; a.speed = 1.3;
    a.leaving = false; a.leaveT = 0; a.leaveWait = 0; a.exiting = false;
    a.attachTo = -1;
    a.stand = v ? v.stand : -1; // anyone cast into a stand scene stands on its tiers
    a.inPit = !!v && (v.type === V_PIT || v.type === V_PIT_CHEER || v.type === V_PIT_HIGHFIVE);
    a.f_delay = 0; a.f_fall = 0; a.f_ground = 0; a.f_hf = 0; a.f_evacAisle = NaN;
    a.anchor = null; a.lift = 0; a.onScreen = false;
    a.seed = this._rand();
    a.time = a.seed * 40;
    a.propR = -1; a.propL = -1; a.capProp = -1;
    a.pose.fill(0); a.tgt.fill(0); a.fin.fill(0);
    a.pose[LA] = 0.1; a.pose[RA] = 0.1; a.pose[LE] = 0.15; a.pose[RE] = 0.15;
    a.lodAcc = 0; a.posed = false; a.zeroed = false; a.waveLift = 0;
    a.vig = v ? v.i : -1;
    if (v) this._vigAdd(v, a.i);
    this._dressActor(a);
    // Fans sometimes wear a cap (a real prop so it can blow away)
    if ((role === R_FAN || role === R_KID || role === R_PARENT) && this._rand() < 0.3) {
      const cp = this._allocProp(P_CAP, a.i, AT_HEAD);
      if (cp >= 0) { a.capProp = cp; this._tintProp(cp, this._palCap, Math.floor(this._rand() * CAPS.length)); }
    }
    return a.i;
  }

  _pick(pal) { return Math.floor(this._rand() * (pal.length / 3)); }

  _dressActor(a) {
    let shirtPal = this._palShirt, shirtIdx = this._pick(this._palShirt);
    let pantsPal = this._palPants, pantsIdx = this._pick(this._palPants);
    const skinIdx = this._pick(this._palSkin);
    const hairIdx = this._pick(this._palHair);
    switch (a.role) {
      case R_KID: shirtPal = this._palKid; shirtIdx = this._pick(this._palKid); break;
      case R_SECURITY: shirtPal = this._palMisc; shirtIdx = 0; pantsPal = this._palMisc; pantsIdx = 4; break;
      case R_MARSHAL: shirtPal = this._palMisc; shirtIdx = 1; pantsPal = this._palMisc; pantsIdx = 1; break;
      case R_VENDOR: shirtPal = this._palMisc; shirtIdx = 2; pantsPal = this._palMisc; pantsIdx = 4; break;
      case R_PHOTOG: shirtPal = this._palMisc; shirtIdx = 3; pantsPal = this._palMisc; pantsIdx = 5; break;
      case R_MECH: case R_ENGINEER: {
        shirtPal = this._palTeam; shirtIdx = this._teamIdx | 0; pantsPal = this._palMisc; pantsIdx = 5; break;
      }
      default: break;
    }
    const i = a.i;
    this._setColor(this._body[M_TORSO], i, shirtPal, shirtIdx);
    this._setColor(this._body[M_UARM], i * 2, shirtPal, shirtIdx);
    this._setColor(this._body[M_UARM], i * 2 + 1, shirtPal, shirtIdx);
    this._setColor(this._body[M_PELVIS], i, pantsPal, pantsIdx);
    this._setColor(this._body[M_THIGH], i * 2, pantsPal, pantsIdx);
    this._setColor(this._body[M_THIGH], i * 2 + 1, pantsPal, pantsIdx);
    this._setColor(this._body[M_SHIN], i * 2, pantsPal, pantsIdx);
    this._setColor(this._body[M_SHIN], i * 2 + 1, pantsPal, pantsIdx);
    this._setColor(this._body[M_HEAD], i, this._palSkin, skinIdx);
    this._setColor(this._body[M_FARM], i * 2, this._palSkin, skinIdx);
    this._setColor(this._body[M_FARM], i * 2 + 1, this._palSkin, skinIdx);
    this._setColor(this._body[M_HAIR], i, this._palHair, hairIdx);
  }

  _setColor(mesh, idx, pal, pi) {
    this._color.setRGB(pal[pi * 3], pal[pi * 3 + 1], pal[pi * 3 + 2]);
    mesh.setColorAt(idx, this._color);
    mesh.instanceColor.needsUpdate = true;
  }

  _freeActor(a) {
    if (!a) return;
    if (a.propR >= 0) this._freeProp(this._props[a.propR]);
    if (a.propL >= 0) this._freeProp(this._props[a.propL]);
    if (a.capProp >= 0) this._freeProp(this._props[a.capProp]);
    // Props owned by this actor in other slots (e.g. trolley tyres)
    for (let k = 0; k < this._props.length; k++) {
      const p = this._props[k];
      if (p.active && p.owner === a.i) this._freeProp(p);
    }
    a.propR = -1; a.propL = -1; a.capProp = -1;
    // Riders fall back to free (despawn with host)
    for (let k = 0; k < MAX_ACTORS; k++) {
      const o = this._actors[k];
      if (o.active && o.attachTo === a.i) this._freeActor(o);
    }
    if (!a.zeroed) {
      const i = a.i;
      for (let m = 0; m < NBODY; m++) {
        const arr = this._bodyArr[m];
        if (this._bodyMult[m] === 2) { zeroWrite(arr, i * 32); zeroWrite(arr, i * 32 + 16); }
        else zeroWrite(arr, i * 16);
        this._body[m].instanceMatrix.needsUpdate = true;
      }
      a.zeroed = true;
    }
    this._leaveAnchor(a);
    a.active = false;
    a.vig = -1;
    a.attachTo = -1;
    a.moving = false;
    a.leaving = false;
    a.busy = false;
  }

  _leaveAnchor(a) {
    if (!a.anchor) return;
    a.anchor.occupied = Math.max(0, a.anchor.occupied - 1);
    a.anchor = null;
  }

  _dismiss(a, ex = NaN, ey = 0, ez = 0) {
    a.vig = -1;
    a.busy = false;
    a.leaving = true;
    a.leaveT = 0;
    a.leaveWait = 1.5 + a.seed * 6; // linger a moment, then climb out (stand actors)
    a.exiting = false;
    if (a.panicStage === 0 && a.act !== A_RIDE) {
      switch (a.act) {
        case A_IDLE: case A_WALK: case A_RUN: case A_TRAY: case A_DRINK: case A_PHONE_LOW:
        case A_CAM_LOW: case A_CARRY_KID: case A_HANDS_HEAD: break;
        default:
          if (a.act === A_NAP) this._stepOffTread(a);
          this._setAct(a, A_IDLE, false);
      }
      a.f_ground = 0;
      a.f_delay = 0;
      if (a.lookMode === L_ACTOR) a.lookMode = L_NONE;
      if (!a.moving) { a.faceMode = FM_YAW; a.faceYaw = a.yaw; }
    }
    if (Number.isFinite(ex)) this._moveTo(a, ex, ey, ez, a.speed > 1.6 ? a.speed : 1.35);
  }

  /** Finished stand actors take the nearest stairs and disappear behind the back row. */
  _exitStand(a) {
    a.exiting = true;
    if (a.act !== A_DRINK && a.act !== A_PHONE_LOW && a.act !== A_TRAY && a.act !== A_CAM_LOW && a.act !== A_CARRY_KID) this._setAct(a, A_IDLE);
    a.lookMode = L_NONE;
    const lx = this._standAlong(a.stand, a.x, a.z);
    this._climbOut(a, this._aisleNear(a.stand, lx), a.seed < 0.5 ? -1 : 1, 1.0 + a.seed * 0.3);
  }

  _setAct(a, act, fast = false) {
    if (a.act !== act) a.actT = 0;
    a.act = act;
    a.fast = fast;
  }

  _look(a, mode, x = 0, y = 0, z = 0) {
    a.lookMode = mode;
    a.lookX = x; a.lookY = y; a.lookZ = z;
  }

  _moveTo(a, x, y, z, speed) {
    a.pathN = 0;
    a.pathI = 0;
    this._startSeg(a, x, y, z);
    a.speed = speed;
  }
  /** Skip the walk: stand at the last queued waypoint now. */
  _arrive(a) {
    if (a.pathI < a.pathN) {
      const o = (a.pathN - 1) * 3;
      a.x = a.path[o]; a.y = a.path[o + 1]; a.z = a.path[o + 2];
    } else if (a.moving) { a.x = a.tx; a.y = a.ty; a.z = a.tz; }
    a.moving = false; a.pathN = 0; a.pathI = 0;
  }
  _queue(a, x, y, z) {
    if (!a.moving) { this._startSeg(a, x, y, z); return; }
    if (a.pathN >= MAX_PATH) return;
    const o = a.pathN * 3;
    a.path[o] = x; a.path[o + 1] = y; a.path[o + 2] = z;
    a.pathN++;
  }
  _startSeg(a, x, y, z) {
    a.sx = a.x; a.sy = a.y; a.sz = a.z;
    a.tx = x; a.ty = y; a.tz = z;
    const dx = x - a.x, dz = z - a.z;
    a.moveLen = Math.sqrt(dx * dx + dz * dz);
    a.moveD = 0;
    a.moving = a.moveLen > 0.03;
    if (!a.moving) { a.x = x; a.y = y; a.z = z; }
  }

  _allocProp(kind, owner, attach) {
    const slots = this._propSlots[kind];
    for (let i = 0; i < slots.length; i++) {
      const p = slots[i];
      if (p.active) continue;
      p.active = true;
      p.owner = owner;
      p.attach = attach;
      p.sim = 0;
      p.scale = 1;
      p.t = 0;
      p.vx = 0; p.vy = 0; p.vz = 0;
      p.floorY = owner >= 0 ? this._actors[owner].y : 0;
      p.rx = 0; p.ry = 0; p.rz = 0;
      p.wx = 0; p.wy = 0; p.wz = 0;
      p.zeroed = false;
      const gi = p.gi;
      if (owner >= 0) {
        const a = this._actors[owner];
        if (attach === AT_HAND_R) a.propR = gi;
        else if (attach === AT_HAND_L) a.propL = gi;
        p.x = a.x; p.y = a.y + 1; p.z = a.z;
      }
      this._color.setRGB(1, 1, 1);
      this._propMesh[kind].setColorAt(i, this._color);
      this._propMesh[kind].instanceColor.needsUpdate = true;
      return gi;
    }
    return -1;
  }

  _tintProp(gi, pal, idx) {
    const p = this._props[gi];
    this._color.setRGB(pal[idx * 3], pal[idx * 3 + 1], pal[idx * 3 + 2]);
    this._propMesh[p.kind].setColorAt(p.idx, this._color);
    this._propMesh[p.kind].instanceColor.needsUpdate = true;
  }

  _freeProp(p) {
    if (!p) return;
    if (p.owner >= 0) {
      const a = this._actors[p.owner];
      const gi = p.gi;
      if (a.propR === gi) a.propR = -1;
      if (a.propL === gi) a.propL = -1;
      if (a.capProp === gi) a.capProp = -1;
    }
    if (!p.zeroed) {
      zeroWrite(this._propArr[p.kind], p.idx * 16);
      this._propMesh[p.kind].instanceMatrix.needsUpdate = true;
      p.zeroed = true;
    }
    p.active = false;
    p.owner = -1;
    p.attach = AT_NONE;
    p.sim = 0;
  }

  /** Detach a held prop into free flight (world space). */
  _releaseProp(gi, sim, vx, vy, vz) {
    const p = this._props[gi];
    if (!p || !p.active) return;
    if (p.owner >= 0) {
      const a = this._actors[p.owner];
      if (p.kind === P_CAP) p.scale = a.scale;
      p.ry = a.yaw;
      if (a.propR === gi) a.propR = -1;
      if (a.propL === gi) a.propL = -1;
      if (a.capProp === gi) a.capProp = -1;
    }
    p.owner = -1;
    p.attach = AT_FREE;
    p.sim = sim;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.y0 = p.y;
    p.t = 0;
  }

  _attachProp(gi, ai, attach) {
    const p = this._props[gi];
    const a = this._actors[ai];
    p.owner = ai;
    p.attach = attach;
    p.sim = 0;
    p.scale = 1;
    if (attach === AT_HAND_R) a.propR = gi;
    else if (attach === AT_HAND_L) a.propL = gi;
    else if (attach === AT_HEAD && p.kind === P_CAP) a.capProp = gi;
  }

  // ================================================================ reactions
  /** Free people react; so do the crew leaning on the pit wall. */
  _canReact(a) { return !a.busy || a.act === A_LEAN_WALL; }

  _reactAll(act, dur, maxDist, px, pz, lookMode, py = 0) {
    for (let i = 0; i < MAX_ACTORS; i++) {
      const a = this._actors[i];
      if (!a.active || a.panicStage || (a.attachTo >= 0 && act !== A_CHEER)) continue;
      if (a.role === R_MARSHAL || a.role === R_SECURITY || a.role === R_VENDOR) continue;
      if (!this._canReact(a) || a.exiting) continue;
      if (maxDist > 0) {
        const dx = a.x - px, dz = a.z - pz;
        if (dx * dx + dz * dz > maxDist * maxDist) continue;
      }
      let ra = act;
      const s = a.seed;
      if (act === A_CHEER || act === A_JUMP) {
        if (this._subdued) { ra = A_CLAP; }
        else if (s < 0.22) ra = A_FIST;
        else if (s < 0.38) ra = A_CLAP;
        else if (s > 0.82 && act === A_JUMP) ra = A_CHEER;
      }
      if (act === A_PHONE && a.propR < 0) ra = s < 0.5 ? A_CHEER : A_CLAP;
      if (act === A_GASP && s > 0.7) ra = A_HANDS_HEAD;
      if (a.role === R_PHOTOG && (act === A_CHEER || act === A_JUMP || act === A_PHONE)) continue;
      a.react = ra;
      a.reactT = dur * (0.8 + 0.4 * s);
      if (lookMode === L_POINT) { a.lookMode = L_POINT; a.lookX = px; a.lookY = py; a.lookZ = pz; }
      else if (lookMode === L_CAR) a.lookMode = L_CAR;
    }
  }

  _onCrash(d) {
    if (!d) return;
    const p = d.pos;
    const sev = clamp(Number.isFinite(d.severity) ? d.severity : 0.6, 0, 1.5);
    this._shock = Math.max(this._shock, Math.min(1.2, 0.45 + sev * 0.55));
    const px = p && Number.isFinite(p.x) ? p.x : this._carPos.x;
    const py = p && Number.isFinite(p.y) ? p.y : this._carPos.y;
    const pz = p && Number.isFinite(p.z) ? p.z : this._carPos.z;
    // Gasp everywhere; those who can see it point
    this._reactAll(A_GASP, 2.6, 0, px, pz, L_POINT, py);
    for (let i = 0; i < MAX_ACTORS; i++) {
      const a = this._actors[i];
      if (!a.active || a.react !== A_GASP) continue;
      const dx = a.x - px, dz = a.z - pz;
      if (dx * dx + dz * dz < 120 * 120 && a.seed < 0.35) a.react = A_POINT;
    }
    if (!d.nearStand && !d.devastating) return;
    const radius = clamp(12 + 10 * sev + (d.devastating ? 6 : 0), 8, 34);
    this._raisePanic(px, py, pz, Math.min(1.3, 0.62 + 0.55 * sev + (d.devastating ? 0.3 : 0)), d.devastating ? 4.0 : 2.4, radius);
    this._stopFun(px, pz, 70);
    // Hero actors inside the radius: duck/shield -> (stumble, fall, get up) -> flee
    for (let i = 0; i < MAX_ACTORS; i++) {
      const a = this._actors[i];
      if (!a.active || a.role === R_MARSHAL || a.panicStage) continue;
      const dx = a.x - px, dz = a.z - pz;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist > radius) continue;
      if (a.vig >= 0) {
        const v = this._vigs[a.vig];
        if (v.active && v.type !== V_MARSHAL) this._detachFromVig(a, v);
      }
      if (a.attachTo >= 0) this._dismount(a);
      if (a.propL >= 0 && this._props[a.propL].kind === P_BALLOON) this._releaseProp(a.propL, 1, 0, 0.6, 0);
      for (let k = 0; k < this._props.length; k++) {
        const q = this._props[k];
        if (!q.active || q.owner !== a.i) continue;
        if (q.kind !== P_CUP && q.kind !== P_TRAY && q.kind !== P_LAPTOP && q.kind !== P_TYRE && q.kind !== P_CAMERA) continue;
        const inv = 0.6 / (dist || 1);
        this._releaseProp(k, 2, dx * inv, q.kind === P_CUP ? 1.2 : 0.6, dz * inv);
        q.floorY = a.y + (q.kind === P_TYRE ? 0.1 : q.kind === P_CAMERA ? 0.05 : 0.02);
      }
      a.panicStage = 1;
      a.panicT = 0.35 + a.seed * 0.5;
      a.panicX = px; a.panicZ = pz;
      a.react = 0; a.reactT = 0;
      a.busy = true;
      a.moving = false;
      this._look(a, L_POINT, px, py, pz);
      // Closest people may stumble and fall (then get back up)
      a.f_fall = dist < radius * 0.45 && a.seed < 0.55 ? 1 : 0;
    }
    if (d.nearStand || d.devastating) this._startEvac(px, py, pz, !!d.devastating);
    if (d.devastating) {
      // Fire marshals dispatched immediately; they bind to the fire when notify("fire") arrives
      let bound = false;
      for (let i = 0; i < MAX_FIRES; i++) {
        const f = this._fires[i];
        if (!f.active || f.vig >= 0) continue;
        const dx = f.x - px, dz = f.z - pz;
        if (dx * dx + dz * dz < 30 * 30) { this._startMarshals(f.x, f.y, f.z, i); bound = true; break; }
      }
      if (!bound) this._startMarshals(px, py, pz, -1);
    }
  }

  /** Raise the crash panic zone. A bigger scare moves it; a lesser one only keeps the current one alive. */
  _raisePanic(x, y, z, amount, hold, radius) {
    if (amount >= this._panic * 0.8) {
      this._panicPos.set(x, y, z);
      this._panicR = radius;
    }
    this._panic = Math.max(this._panic, amount);
    this._panicHold = Math.max(this._panicHold, hold);
  }

  /** Celebrations and games near an accident stop at once (a ball in the air just drops). */
  _stopFun(x, z, r) {
    for (let i = 0; i < MAX_VIG; i++) {
      const v = this._vigs[i];
      if (!v.active || v.type >= N_AMBIENT || !V_DROPS_ON_CAUTION[v.type] ) continue;
      const dx = v.x - x, dz = v.z - z;
      if (dx * dx + dz * dz < r * r) this._calmDown(v);
    }
  }

  _calmDown(v) {
    if (v.type === V_WAVE) return; // fades by itself
    if (v.type === V_BEACHBALL) { v.f[7] = Math.min(v.f[7], 1); return; } // finish this hop, then over the wall
    this._endVignette(v, false);
  }

  /** A stand napper sits on a tread edge; standing up means stepping forward onto the tread below. */
  _stepOffTread(a) {
    if (a.stand < 0 || a.f_ground) return;
    const st = this._stands[a.stand];
    this._moveTo(a, a.x - st.fx * 0.37, a.y + 0.3, a.z - st.fz * 0.37, 0.9); // the half-step in the aisle
    a.faceMode = FM_YAW;
  }

  _dismount(a) {
    const h = this._actors[a.attachTo];
    a.attachTo = -1;
    a.lift = Math.max(0, a.y - h.y);
    a.x = h.x + Math.cos(h.yaw) * 0.45;
    a.z = h.z - Math.sin(h.yaw) * 0.45;
    a.y = h.y;
    a.stand = h.stand;
    if (h.act === A_CARRY_KID) this._setAct(h, A_IDLE);
  }

  _detachFromVig(a, v) {
    for (let k = 0; k < v.n; k++) if (v.a[k] === a.i) v.a[k] = -1;
    a.vig = -1;
    let left = 0;
    for (let k = 0; k < v.n; k++) if (v.a[k] >= 0) left++;
    if (v.type === V_PIT) this._pitCd = 30; // the crew that ran is not replaced straight away
    if (left === 0 && v.type !== V_BALLOON) this._endVignette(v, false);
  }

  _onFire(d) {
    if (!d) return;
    const p = d.pos;
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return;
    let slot = -1;
    for (let i = 0; i < MAX_FIRES; i++) {
      const f = this._fires[i];
      if (f.active && f.id === d.id && d.id != null) { slot = i; break; }
    }
    if (slot < 0) {
      for (let i = 0; i < MAX_FIRES; i++) if (!this._fires[i].active) { slot = i; break; }
    }
    if (slot < 0) {
      // Replace the most-suppressed fire
      let low = 2;
      for (let i = 0; i < MAX_FIRES; i++) if (this._fires[i].level < low) { low = this._fires[i].level; slot = i; }
      const old = this._fires[slot];
      if (old.vig >= 0) { const ov = this._vigs[old.vig]; if (ov.active) ov.fire = -1; }
    }
    const f = this._fires[slot];
    const fresh = !f.active;
    f.active = true;
    f.id = d.id ?? null;
    f.x = p.x; f.y = Number.isFinite(p.y) ? p.y : this._ground(p.x, p.z, 0); f.z = p.z;
    f.radius = clamp(Number.isFinite(d.radius) ? d.radius : 2.5, 0.5, 12);
    f.dur = clamp(Number.isFinite(d.durationSec) ? d.durationSec : 24, 3, 180);
    if (fresh) { f.t = 0; f.waitT = 0; f.level = 1; f.vig = -1; }
    if (f.vig >= 0 && this._vigs[f.vig].active) return;
    // Bind to marshals already running toward an unbound crash site
    for (let i = 0; i < MAX_VIG; i++) {
      const v = this._vigs[i];
      if (!v.active || v.type !== V_MARSHAL || v.fire >= 0) continue;
      const dx = v.x - f.x, dz = v.z - f.z;
      if (dx * dx + dz * dz < 35 * 35) {
        v.fire = slot; f.vig = i; v.x = f.x; v.y = f.y; v.z = f.z;
        this._marshalTargets(v);
        return;
      }
    }
    this._startMarshals(f.x, f.y, f.z, slot);
  }

  _stepFires(dt) {
    let n = 0;
    for (let i = 0; i < MAX_FIRES; i++) {
      const f = this._fires[i];
      if (!f.active) continue;
      f.t += dt;
      if (f.t > f.dur || f.level <= 0) { f.active = false; f.id = null; continue; }
      n++;
      if (f.vig < 0 && f.level > 0.1) {
        f.waitT += dt;
        if (f.waitT > 2) { f.waitT = 0; this._startMarshals(f.x, f.y, f.z, i); }
      }
      const heat = 0.55 * f.level;
      if (this._panicHold <= 0 && this._panic < heat) this._raisePanic(f.x, f.y + 0.8, f.z, heat, 0.4, 7 + f.radius * 1.6);
    }
    this._stats.fires = n;
    this._alarmed = n > 0 || this._panic > 0.15;
  }

  _onPitStopStart() {
    if (!this._pit) return;
    const v = this._pit.vig >= 0 ? this._vigs[this._pit.vig] : null;
    if (!v || !v.active) { this._startPit(); return; }
    const along = this._pit.boxes[this._pit.playerIdx];
    for (let k = 0; k < v.n; k++) {
      const ai = v.a[k];
      if (ai < 0) continue;
      const a = this._actors[ai];
      if (a.role === R_PHOTOG) {
        this._pitPt(along + 3.2, -4.55, this._v1);
        this._moveTo(a, this._v1.x, this._v1.y, this._v1.z, 1.8);
        a.lookMode = L_CAR;
      } else {
        this._pitPt(along, -2.15, this._v1);
        this._look(a, L_POINT, this._v1.x, this._v1.y + 0.6, this._v1.z);
        a.react = 0;
      }
    }
  }

  // ================================================================ vignette starts
  _startAmbient(type, forced) {
    if (type === V_WAVE) return this._startWave();
    const mask = V_MASK[type];
    const anc = this._pickAnchor(mask, type === V_BEACHBALL || type === V_HAT || type === V_LATE, forced ? 1e9 : 95);
    if (!anc) return -1;
    const v = this._allocVig(type, true);
    if (!v) return -1;
    v.anchor = anc;
    v.stand = anc.stand;
    v.lx = anc.lx;
    v.x = anc.x; v.y = anc.y; v.z = anc.z;
    v.yaw = anc.yaw;
    let ok = false;
    switch (type) {
      case V_BALLOON: ok = this._sBalloon(v); break;
      case V_SCUFFLE: ok = this._sScuffle(v); break;
      case V_PHOTOG: ok = this._sPhotog(v); break;
      case V_PHONES: ok = this._sPhones(v); break;
      case V_VENDOR: ok = this._sVendor(v); break;
      case V_SPILL: ok = this._sSpill(v); break;
      case V_BEACHBALL: ok = this._sBeachBall(v); break;
      case V_CELEBRATE: ok = this._sCelebrate(v); break;
      case V_HAT: ok = this._sHat(v); break;
      case V_LATE: ok = this._sLate(v); break;
      case V_HELI: ok = this._sHeli(v); break;
      case V_SHOULDERS: ok = this._sShoulders(v); break;
      case V_NAPPER: ok = this._sNapper(v); break;
      default: ok = false;
    }
    if (!ok) return this._abortVig(v);
    if (!forced && this._hasCar && this._carSpeed > 12 && (type === V_BALLOON || type === V_SCUFFLE || type === V_SPILL || type === V_HAT)) {
      const ahead = ((v.x - this._carPos.x) * this._carVel.x + (v.z - this._carPos.z) * this._carVel.z) / this._carSpeed;
      if (ahead > 0) v.f[0] = clamp(ahead / this._carSpeed - 1.2, 0.2, v.f[0]);
    }
    if (!forced && this._carSpeed > 12 && type === V_VENDOR) this._arrive(this._actors[v.a[v.k ? 1 : 0]]);
    this._beginVig(v);
    return v.i;
  }

  /** Position for slot k of a vignette: aisle rows for stand anchors, lateral offsets for ground anchors. */
  _spot(v, offX, offZ, rowOff, out) {
    const anc = v.anchor;
    if (anc.kind === K_AISLE) return this._aislePt(v.stand, v.lx, v.row + rowOff, clamp(offX, -0.42, 0.42), out);
    if (anc.kind === K_TOP) return this._topPt(v.stand, v.lx + offX, out);
    if (anc.kind === K_FRONT) return this._frontPt(v.stand, v.lx + offX, out);
    return this._groundSpot(anc, offX, offZ, out);
  }

  _pickRow(v, lo, hiFromTop) {
    const st = v.stand >= 0 ? this._stands[v.stand] : null;
    if (!st) { v.row = 0; return; }
    const hi = Math.max(lo, st.tiers - 1 - hiFromTop);
    v.row = lo + Math.floor(this._rand() * (hi - lo + 1));
  }

  _sBalloon(v) {
    this._pickRow(v, 1, 1);
    const p = this._v1;
    this._spot(v, -0.22, 0, 0, p);
    const kid = this._spawn(R_KID, p.x, p.y, p.z, v.yaw, v);
    this._spot(v, 0.3, 0.05, 0, p);
    const par = this._spawn(R_PARENT, p.x, p.y, p.z, v.yaw + 0.25, v);
    if (kid < 0 || par < 0) return false;
    const bp = this._vigProp(v, this._allocProp(P_BALLOON, kid, AT_HAND_L));
    if (bp < 0) return false;
    this._tintProp(bp, this._palBalloon, Math.floor(this._rand() * BALLOONS.length));
    this._setAct(this._actors[kid], A_HOLD_UP);
    v.f[0] = 3 + this._rand() * 3.5;
    return true;
  }

  _faceEachOther(a, b) {
    a.yaw = a.faceYaw = Math.atan2(b.x - a.x, b.z - a.z);
    b.yaw = b.faceYaw = Math.atan2(a.x - b.x, a.z - b.z);
  }

  _sScuffle(v) {
    const p = this._v1;
    const aisle = v.anchor.kind === K_AISLE;
    let ya, yb;
    if (aisle) {
      this._pickRow(v, 1, 2);
      this._spot(v, -0.05, 0, 1, p); // one step up, so security can reach and walk them out over the top
      ya = v.yaw;
    } else {
      this._spot(v, -0.55, 0, 0, p);
      ya = v.yaw - Math.PI * 0.5;
    }
    const A = this._spawn(R_FAN, p.x, p.y, p.z, ya, v);
    if (aisle) { this._spot(v, 0.05, 0, 0, p); yb = v.yaw + Math.PI; }
    else { this._spot(v, 0.55, 0, 0, p); yb = v.yaw + Math.PI * 0.5; }
    const B = this._spawn(R_FAN, p.x, p.y, p.z, yb, v);
    if (A < 0 || B < 0) return false;
    // Security waits off to the side until called in
    if (aisle) this._topPt(v.stand, v.lx + (this._rand() < 0.5 ? -1 : 1) * 11, p);
    else this._groundSpot(v.anchor, 12, 1.5, p);
    const S = this._spawn(R_SECURITY, p.x, p.y, p.z, v.yaw, v);
    if (S < 0) return false;
    const a = this._actors[A], b = this._actors[B], s = this._actors[S];
    a.busy = true; b.busy = true; s.busy = true;
    this._faceEachOther(a, b);
    this._setAct(a, A_ARGUE); this._setAct(b, A_ARGUE);
    a.lookMode = L_ACTOR; a.lookRef = B; a.faceMode = FM_LOOK;
    b.lookMode = L_ACTOR; b.lookRef = A; b.faceMode = FM_LOOK;
    this._setAct(s, A_IDLE);
    v.f[0] = 4.2 + this._rand() * 1.2; // argue duration
    v.f[1] = p.x; v.f[2] = p.y; v.f[3] = p.z; // security origin (exit)
    return true;
  }

  _sPhotog(v) {
    const p = this._v1;
    this._spot(v, (this._rand() - 0.5) * 2, 0, 0, p);
    const ph = this._spawn(R_PHOTOG, p.x, p.y, p.z, v.yaw, v);
    if (ph < 0) return false;
    const a = this._actors[ph];
    const cam = this._vigProp(v, this._allocProp(P_CAMERA, ph, AT_HEAD));
    if (cam < 0) return false;
    a.busy = true;
    a.faceMode = FM_LOOK;
    v.f[0] = 22 + this._rand() * 16; // next reposition
    v.f[1] = 60 + this._rand() * 30; // lifetime
    v.f[2] = 0; // lateral offset
    return true;
  }

  _sPhones(v) {
    const n = 2 + Math.floor(this._rand() * 2.2);
    const p = this._v1;
    this._pickRow(v, 0, 1);
    for (let k = 0; k < n; k++) {
      const aisle = v.anchor.kind === K_AISLE;
      this._spot(v, aisle ? (k % 2 ? 0.28 : -0.28) : (k - (n - 1) * 0.5) * 0.75, 0, aisle ? Math.floor(k / 2) : 0, p);
      const ai = this._spawn(this._rand() < 0.15 ? R_KID : R_FAN, p.x, p.y, p.z, v.yaw + (this._rand() - 0.5) * 0.4, v);
      if (ai < 0) return k > 0;
      const ph = this._allocProp(P_PHONE, ai, AT_HAND_R);
      if (ph >= 0) this._vigProp(v, ph);
      this._setAct(this._actors[ai], A_PHONE_LOW);
    }
    v.f[0] = 22 + this._rand() * 8;
    v.f[1] = this._rand() < 0.55 ? n - 1 : -1; // selfie taker
    return true;
  }

  _sVendor(v) {
    const p = this._v1;
    if (v.anchor.kind === K_BOOTH) {
      const b = v.anchor.booth;
      const staff = this._spawn(R_VENDOR, b.sx, b.sy, b.sz, b.staffYaw, v);
      this._groundSpot(v.anchor, (this._rand() - 0.5) * 4, -6, p);
      const cust = this._spawn(R_FAN, p.x, p.y, p.z, v.yaw, v);
      if (staff < 0 || cust < 0) return false;
      this._moveTo(this._actors[cust], v.anchor.x, v.anchor.y, v.anchor.z, 1.2);
      this._actors[cust].faceMode = FM_MOVE;
      this._look(this._actors[staff], L_ACTOR); this._actors[staff].lookRef = cust;
      v.k = 1; // booth mode
      return true;
    }
    // Stair vendor comes down from the back of the stand with a tray
    this._pickRow(v, 1, 1);
    const side = this._rand() < 0.5 ? -1 : 1;
    this._topPt(v.stand, v.lx + side * 6, p);
    const ven = this._spawn(R_VENDOR, p.x, p.y, p.z, v.yaw, v);
    this._aislePt(v.stand, v.lx, v.row, 0.38, p);
    const fan = this._spawn(R_FAN, p.x, p.y, p.z, v.yaw, v);
    if (ven < 0 || fan < 0) return false;
    const tray = this._vigProp(v, this._allocProp(P_TRAY, ven, AT_ROOT));
    if (tray < 0) return false;
    const a = this._actors[ven];
    this._setAct(a, A_TRAY);
    a.faceMode = FM_MOVE;
    this._topPt(v.stand, v.lx, p); this._queue(a, p.x, p.y, p.z);
    this._aislePt(v.stand, v.lx, v.row, -0.12, p); this._queue(a, p.x, p.y, p.z);
    a.speed = 0.9;
    this._actors[fan].lookMode = L_CAR;
    v.k = 0;
    return true;
  }

  _sSpill(v) {
    const p = this._v1;
    this._pickRow(v, 1, 1);
    this._spot(v, -0.3, -0.3, 0, p);
    const A = this._spawn(R_FAN, p.x, p.y, p.z, v.yaw + 0.15, v);
    this._spot(v, 0.32, 0.3, 0, p);
    const B = this._spawn(R_FAN, p.x, p.y, p.z, v.yaw - 0.1, v);
    if (A < 0 || B < 0) return false;
    const cup = this._vigProp(v, this._allocProp(P_CUP, A, AT_HAND_R));
    if (cup < 0) return false;
    this._tintProp(cup, this._palMisc, 7);
    this._setAct(this._actors[A], A_DRINK);
    this._actors[B].lookMode = L_CAR;
    v.f[0] = 2.2 + this._rand() * 2;
    return true;
  }

  _sBeachBall(v) {
    const st = this._stands[v.stand];
    const p = this._v1;
    this._pickRow(v, 1, 2);
    this._aislePt(v.stand, v.lx, v.row, -0.3, p);
    const A = this._spawn(R_FAN, p.x, p.y, p.z, v.yaw, v);
    this._aislePt(v.stand, v.lx, Math.min(st.tiers - 1, v.row + 2), 0.3, p);
    const B = this._spawn(R_FAN, p.x, p.y, p.z, v.yaw, v);
    if (A < 0 || B < 0) return false;
    const bi = this._vigProp(v, this._allocProp(P_BALL, -1, AT_FREE));
    if (bi < 0) return false;
    const ball = this._props[bi];
    // First hop starts over a random seat
    this._randStandHop(v, p);
    ball.x = p.x; ball.y = p.y; ball.z = p.z;
    ball.wx = 2.1; ball.wy = 1.3;
    v.f[0] = p.x; v.f[1] = p.y; v.f[2] = p.z;
    this._randStandHop(v, p);
    v.f[3] = p.x; v.f[4] = p.y; v.f[5] = p.z;
    v.f[6] = 1.2 + this._rand() * 0.4;
    v.f[7] = 6 + Math.floor(this._rand() * 4); // hops remaining
    v.f[8] = -1; // hero target for current hop
    this._actors[A].lookMode = L_PROP; this._actors[A].lookRef = bi;
    this._actors[B].lookMode = L_PROP; this._actors[B].lookRef = bi;
    return true;
  }

  _randStandHop(v, out) {
    const st = this._stands[v.stand];
    const lx = clamp(v.lx + (this._rand() - 0.5) * 16, -st.L * 0.5 + 1.5, st.L * 0.5 - 1.5);
    const row = Math.floor(this._rand() * st.tiers);
    this._standPt(v.stand, lx, (row + 1) * st.stepH + 1.95, row * st.stepD + 0.5, out);
  }

  _sCelebrate(v) {
    const p = this._v1;
    const variant = Math.floor(this._rand() * 3);
    const n = variant === 0 ? 3 : 2;
    this._pickRow(v, 0, 1);
    for (let k = 0; k < n; k++) {
      const aisle = v.anchor.kind === K_AISLE;
      const ox = variant === 1 ? (k ? 0.17 : -0.17) : (k - (n - 1) * 0.5) * (aisle ? 0.4 : 0.8);
      this._spot(v, ox, 0, 0, p);
      const yaw = variant === 1 ? v.yaw + (k ? -Math.PI * 0.5 : Math.PI * 0.5) : v.yaw + (this._rand() - 0.5) * 0.5;
      const ai = this._spawn(R_FAN, p.x, p.y, p.z, yaw, v);
      if (ai < 0) return k >= 2;
      const a = this._actors[ai];
      if (variant === 0) this._setAct(a, k === 0 ? A_DANCE : A_CLAP);
      else if (variant === 1) { this._setAct(a, A_HUG); a.busy = true; }
      else this._setAct(a, A_IDLE);
      if (variant !== 1 && this._rand() < 0.4) {
        const c = this._allocProp(P_CUP, ai, AT_HAND_L);
        if (c >= 0) this._vigProp(v, c);
      }
    }
    if (variant === 1) this._faceEachOther(this._actors[v.a[0]], this._actors[v.a[1]]);
    v.k = variant;
    v.f[0] = 14 + this._rand() * 6;
    return true;
  }

  _sHat(v) {
    const st = this._stands[v.stand];
    if (st.tiers < 4) return false;
    this._pickRow(v, 3, 0);
    const p = this._v1;
    this._aislePt(v.stand, v.lx, v.row, 0, p);
    const ai = this._spawn(R_FAN, p.x, p.y, p.z, v.yaw, v);
    if (ai < 0) return false;
    const a = this._actors[ai];
    if (a.capProp < 0) {
      const cp = this._allocProp(P_CAP, ai, AT_HEAD);
      if (cp < 0) return false;
      a.capProp = cp;
      this._tintProp(cp, this._palCap, Math.floor(this._rand() * CAPS.length));
    }
    this._vigProp(v, a.capProp);
    a.lookMode = L_CAR;
    v.f[0] = 2 + this._rand() * 2;
    v.f[1] = Math.max(0, v.row - 2 - Math.floor(this._rand() * 3)); // landing row
    return true;
  }

  _sLate(v) {
    const st = this._stands[v.stand];
    this._pickRow(v, 1, 1);
    const side = this._rand() < 0.5 ? -1 : 1;
    const p = this._v1;
    const seats = this._seatTmp;
    if (!this._emptySeat(st, v.lx, null, seats[0]) || !this._emptySeat(st, v.lx, seats[0], seats[1])) return false;
    for (let k = 0; k < 2; k++) {
      const seat = seats[k];
      this._topPt(v.stand, v.lx - side * (5 + k * 0.9), p);
      const ai = this._spawn(R_FAN, p.x, p.y, p.z, v.yaw, v);
      if (ai < 0) return false;
      const a = this._actors[ai];
      const c = this._allocProp(P_CUP, ai, AT_HAND_R);
      if (c >= 0) { this._vigProp(v, c); this._tintProp(c, this._palMisc, k ? 2 : 7); }
      this._setAct(a, A_SQUEEZE);
      a.faceMode = FM_MOVE;
      this._topPt(v.stand, v.lx + side * 0.2, p); this._queue(a, p.x, p.y, p.z);
      this._aislePt(v.stand, v.lx, seat.row, side * 0.25, p); this._queue(a, p.x, p.y, p.z);
      this._rowPt(v.stand, seat.x, seat.row, p);
      this._queue(a, p.x, p.y, p.z);
      a.speed = 1.05 - k * 0.05;
      a.f_delay = k * 1.3;
    }
    v.f[0] = 0;
    return true;
  }

  /** Nearest unused empty seat to the stairs at `lx`; false when this stand has none close by. */
  _emptySeat(st, lx, skip, out) {
    const es = st.emptySeats;
    let best = 2.6, row = -1, x = 0;
    if (es) {
      for (let i = 0; i < es.length; i++) {
        const e = es[i];
        const d = Math.abs(e.x - lx);
        if (e.row < 1 || e.row > st.tiers - 2 || d >= best || (skip && skip.row === e.row && skip.x === e.x)) continue;
        best = d; row = e.row; x = e.x;
      }
    }
    if (row < 0) return false;
    out.row = row; out.x = x;
    return true;
  }

  _sHeli(v) {
    const p = this._v1;
    const n = 2 + Math.floor(this._rand() * 2);
    for (let k = 0; k < n; k++) {
      this._spot(v, (k - (n - 1) * 0.5) * 0.8, (this._rand() - 0.5) * 0.4, 0, p);
      const ai = this._spawn(k === n - 1 && this._rand() < 0.5 ? R_KID : R_FAN, p.x, p.y, p.z, v.yaw, v);
      if (ai < 0) return k > 0;
      const a = this._actors[ai];
      this._setAct(a, a.role === R_KID ? A_JUMP : A_WAVE);
      a.lookMode = L_HELI;
      a.faceMode = FM_LOOK;
    }
    v.f[0] = 10 + this._rand() * 5;
    return true;
  }

  _sShoulders(v) {
    const p = this._v1;
    this._spot(v, (this._rand() - 0.5) * 2, 0, 0, p);
    const par = this._spawn(R_PARENT, p.x, p.y, p.z, v.yaw, v);
    const kid = this._spawn(R_KID, p.x, p.y + 1.5, p.z, v.yaw, v);
    if (par < 0 || kid < 0) return false;
    const P = this._actors[par], K = this._actors[kid];
    this._setAct(P, A_CARRY_KID);
    P.busy = true;
    this._setAct(K, A_RIDE);
    K.attachTo = par;
    K.busy = false;
    K.lookMode = L_CAR;
    P.lookMode = L_CAR;
    v.f[0] = 22 + this._rand() * 8;
    return true;
  }

  _sNapper(v) {
    const p = this._v1;
    let ai;
    if (v.anchor.kind === K_AISLE) {
      const st = this._stands[v.stand];
      this._pickRow(v, 1, 0);
      // Pelvis over the tread edge of row r, feet on the step below
      this._standPt(v.stand, v.lx + 0.25, v.row * st.stepH, v.row * st.stepD + 0.12, p);
      ai = this._spawn(R_FAN, p.x, p.y, p.z, v.yaw, v);
      if (ai < 0) return false;
      this._setAct(this._actors[ai], A_NAP);
    } else {
      this._spot(v, (this._rand() - 0.5) * 3, -0.5, 0, p);
      ai = this._spawn(R_FAN, p.x, p.y, p.z, v.yaw, v);
      if (ai < 0) return false;
      this._setAct(this._actors[ai], A_NAP);
      this._actors[ai].f_ground = 1;
    }
    this._actors[ai].busy = true;
    v.f[0] = 28 + this._rand() * 10;
    return true;
  }

  _startWave() {
    if (this._mainStand < 0 || this._subdued || this._alarmed) return -1;
    const v = this._allocVig(V_WAVE, true);
    if (!v) return -1;
    v.stand = this._mainStand;
    this._standPt(v.stand, 0, 3, 4, this._v1);
    v.x = this._v1.x; v.y = this._v1.y; v.z = this._v1.z;
    v.f[0] = 2 + Math.floor(this._rand() * 2); // passes
    this._wavePhase = 0;
    this._beginVig(v);
    return v.i;
  }

  _startPit() {
    const pit = this._pit;
    if (!pit || pit.vig >= 0) return -1;
    const v = this._allocVig(V_PIT, false);
    if (!v) return -1;
    pit.vig = v.i;
    const nBox = pit.boxes.length;
    const nb = pit.playerIdx + 1 < nBox ? pit.playerIdx + 1 : pit.playerIdx - 1;
    const nb2 = pit.playerIdx - 1 >= 0 ? pit.playerIdx - 1 : Math.min(nBox - 1, pit.playerIdx + 1);
    const alongP = pit.boxes[pit.playerIdx];
    const alongN = pit.boxes[Math.max(0, nb)];
    const alongN2 = pit.boxes[Math.max(0, nb2)];
    const p = this._v1;
    v.x = 0; v.y = 0; v.z = 0;
    this._pitPt(alongP, 0, p);
    v.x = p.x; v.y = p.y; v.z = p.z;
    // Tyre-trolley mechanics at the neighbour garage
    this._teamIdx = 1 + (Math.abs(nb) % (TEAMS.length - 1));
    this._pitPt(alongN - 2.6, -0.45, p);
    const m1 = this._spawn(R_MECH, p.x, p.y, p.z, pit.alongYaw, v);
    this._pitPt(alongN - 2.6, 0.25, p);
    const m2 = this._spawn(R_MECH, p.x, p.y, p.z, pit.alongYaw, v);
    if (m1 < 0 || m2 < 0) return this._abortPit(v);
    const t1 = this._allocProp(P_TYRE, m1, AT_ROOT);
    const t2 = this._allocProp(P_TYRE, m1, AT_ROOT);
    if (t1 >= 0) { this._vigProp(v, t1); this._props[t1].y0 = 0.14; }
    if (t2 >= 0) { this._vigProp(v, t2); this._props[t2].y0 = 0.36; }
    this._setAct(this._actors[m1], A_PUSH);
    this._actors[m1].busy = true;
    v.f[0] = alongN - 2.6; v.f[1] = alongN + 2.6; v.f[2] = 0; // trolley shuttle ends + direction flag
    v.f[3] = 0; // pause timer
    // Engineer with laptop at the other neighbour's garage front
    this._teamIdx = 1 + (Math.abs(nb2 + 3) % (TEAMS.length - 1));
    this._pitPt(alongN2 + 0.8, 0.95, p);
    const eng = this._spawn(R_ENGINEER, p.x, p.y, p.z, pit.trackYaw, v);
    if (eng >= 0) {
      const lp = this._allocProp(P_LAPTOP, eng, AT_ROOT);
      if (lp >= 0) this._vigProp(v, lp);
      this._setAct(this._actors[eng], A_LAPTOP);
      this._actors[eng].busy = true;
    }
    // Pit photographer on the wall side near box 27
    this._pitPt(alongP + 4.2, -4.85, p);
    const ph = this._spawn(R_PHOTOG, p.x, p.y, p.z, pit.garageYaw - 0.6, v);
    if (ph >= 0) {
      const c = this._allocProp(P_CAMERA, ph, AT_HEAD);
      if (c >= 0) this._vigProp(v, c);
      this._actors[ph].busy = true;
      this._actors[ph].faceMode = FM_LOOK;
    }
    // Two of our crew leaning on the pit wall
    this._teamIdx = 0;
    for (let k = 0; k < 2; k++) {
      this._pitPt(alongP - 2.2 + k * 0.85, -4.72, p);
      const c = this._spawn(R_MECH, p.x, p.y, p.z, pit.trackYaw, v);
      if (c < 0) break;
      this._setAct(this._actors[c], A_LEAN_WALL);
      this._actors[c].busy = true;
    }
    this._beginVig(v);
    return v.i;
  }
  _abortPit(v) {
    if (this._pit) this._pit.vig = -1;
    return this._abortVig(v);
  }

  _startPitHighFive(grade) {
    const pit = this._pit;
    if (!pit) return -1;
    const v = this._allocVig(V_PIT_HIGHFIVE, false);
    if (!v) return -1;
    const along = pit.boxes[pit.playerIdx];
    const p = this._v1;
    this._teamIdx = 0;
    const n = grade >= 2 ? 3 : 2;
    for (let k = 0; k < n; k++) {
      this._pitPt(along + (k - (n - 1) * 0.5) * 1.6, 1.8, p);
      const ai = this._spawn(R_MECH, p.x, p.y, p.z, pit.trackYaw, v);
      if (ai < 0) break;
      const a = this._actors[ai];
      this._pitPt(along + (k - (n - 1) * 0.5) * 0.55, 0.35, p);
      this._moveTo(a, p.x, p.y, p.z, 1.6);
      a.busy = true;
    }
    if (v.n < 2) return this._abortVig(v);
    v.x = p.x; v.y = p.y; v.z = p.z;
    v.f[0] = grade;
    this._beginVig(v);
    return v.i;
  }

  _startPitCheer(win) {
    const pit = this._pit;
    if (!pit) return -1;
    for (let i = 0; i < MAX_VIG; i++) if (this._vigs[i].active && this._vigs[i].type === V_PIT_CHEER) return -1;
    const v = this._allocVig(V_PIT_CHEER, false);
    if (!v) return -1;
    const along = pit.boxes[pit.playerIdx];
    const p = this._v1;
    this._teamIdx = 0;
    const n = win ? 6 : 3;
    for (let k = 0; k < n; k++) {
      this._pitPt(along - 0.5 + k * 0.72, -4.7, p); // clear of the two already leaning at the wall
      const ai = this._spawn(R_MECH, p.x, p.y, p.z, pit.trackYaw, v);
      if (ai < 0) break;
      const a = this._actors[ai];
      this._setAct(a, win ? (k % 3 === 1 ? A_JUMP : k % 3 === 2 ? A_FIST : A_CHEER) : A_CLAP);
      a.busy = true;
      a.lookMode = L_CAR;
    }
    if (v.n === 0) return this._abortVig(v);
    this._pitPt(along, -4.7, p);
    v.x = p.x; v.y = p.y; v.z = p.z;
    v.f[0] = win ? 22 : 10;
    v.k = win ? 1 : 0;
    this._beginVig(v);
    return v.i;
  }

  _nearestStand(x, z, maxD) {
    let best = -1, bd = maxD;
    for (let s = 0; s < this._stands.length; s++) {
      const st = this._stands[s];
      const rx = x - st.ox, rz = z - st.oz;
      const along = rx * st.rx + rz * st.rz;
      const lat = rx * st.fx + rz * st.fz;
      const ca = clamp(along, -st.L * 0.5, st.L * 0.5);
      const cl = clamp(lat, -2, st.depth);
      const d = Math.hypot(along - ca, lat - cl);
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  _startEvac(px, py, pz, devastating) {
    const si = this._nearestStand(px, pz, 45);
    if (si < 0) return -1;
    for (let i = 0; i < MAX_VIG; i++) {
      const o = this._vigs[i];
      if (o.active && o.type === V_EVAC && o.stand === si) { o.f[0] = Math.max(o.f[0], o.total + 6); return o.i; }
    }
    const v = this._allocVig(V_EVAC, false);
    if (!v) return -1;
    const st = this._stands[si];
    v.stand = si;
    v.x = px; v.y = py; v.z = pz;
    const along = clamp((px - st.ox) * st.rx + (pz - st.oz) * st.rz, -st.L * 0.5, st.L * 0.5);
    const n = devastating ? 6 : 3;
    const p = this._v1;
    for (let k = 0; k < n; k++) {
      // Stairs on either side of the impact section
      const ax = this._aisleNear(si, along + (k % 2 ? 7 : -7), NaN);
      const useFront = st.aisleXs.length === 0 || k >= 4;
      let ai;
      if (useFront) {
        this._frontPt(si, along + (k - n * 0.5) * 1.4, p);
        ai = this._spawn(R_FAN, p.x, p.y, p.z, st.trackYaw, v);
      } else {
        const row = Math.floor(this._rand() * st.tiers);
        this._aislePt(si, ax, row, (k % 2 ? 0.25 : -0.25), p);
        ai = this._spawn(this._rand() < 0.15 ? R_KID : R_FAN, p.x, p.y, p.z, st.trackYaw, v);
      }
      if (ai < 0) break;
      const a = this._actors[ai];
      a.panicStage = 1;
      a.panicT = 0.25 + this._rand() * 0.6;
      a.panicX = px; a.panicZ = pz;
      a.busy = true;
      a.f_fall = 0;
      a.f_evacAisle = ax;
      this._look(a, L_POINT, px, py, pz);
    }
    if (v.n === 0) return this._abortVig(v);
    v.f[0] = devastating ? 14 : 9;
    this._beginVig(v);
    return v.i;
  }

  _startMarshals(fx, fy, fz, fireSlot) {
    for (let i = 0; i < MAX_VIG; i++) {
      const o = this._vigs[i];
      if (o.active && o.type === V_MARSHAL) {
        const dx = o.x - fx, dz = o.z - fz;
        if (dx * dx + dz * dz < 25 * 25) {
          if (fireSlot >= 0 && o.fire < 0) { o.fire = fireSlot; this._fires[fireSlot].vig = i; o.x = fx; o.y = fy; o.z = fz; this._marshalTargets(o); }
          return i;
        }
      }
    }
    if (this._vCount[V_MARSHAL] >= 2) return -1; // four extinguishers: two teams
    const v = this._allocVig(V_MARSHAL, false);
    if (!v) return -1;
    v.x = fx; v.y = fy; v.z = fz;
    v.fire = fireSlot;
    if (fireSlot >= 0) this._fires[fireSlot].vig = v.i;
    // They run in from the medical bay if it is close, along the verge at a stand, or from beyond the fire
    const p = this._v1;
    v.k = this._nearestStand(fx, fz, 12);
    let found = false;
    for (let k = 0; k < this._anchors.length && !found; k++) {
      const a = this._anchors[k];
      if (a.kind !== K_MED) continue;
      const d = Math.hypot(a.x - fx, a.z - fz);
      if (d > 14 && d < 45 && v.k < 0) { p.set(a.x, a.y, a.z); found = true; }
    }
    if (!found && v.k >= 0) {
      // Whichever end of the stand is farther from the camera
      const st = this._stands[v.k];
      const along = this._standAlong(v.k, fx, fz), cam = this._standAlong(v.k, this._camPos.x, this._camPos.z);
      const dir = cam > along ? -1 : 1;
      this._standPt(v.k, along + dir * 26, 0, -1.9, p);
      p.y = this._ground(p.x, p.z, st.oy);
      found = true;
    }
    if (!found) {
      let dx = fx - this._camPos.x, dz = fz - this._camPos.z;
      let l = Math.hypot(dx, dz);
      if (l < 4) { dx = this._camFwd.x; dz = this._camFwd.z; l = Math.hypot(dx, dz) || 1; }
      // offset sideways a little so they cross the frame
      const ux = dx / l, uz = dz / l;
      p.x = fx + ux * 24 - uz * 9;
      p.z = fz + uz * 24 + ux * 9;
      p.y = this._ground(p.x, p.z, fy);
    }
    v.f[0] = p.x; v.f[1] = p.y; v.f[2] = p.z;
    for (let k = 0; k < 2; k++) {
      const ox = k ? 1.4 : 0;
      const ai = this._spawn(R_MARSHAL, p.x + ox, this._ground(p.x + ox, p.z, p.y), p.z, Math.atan2(fx - p.x, fz - p.z), v);
      if (ai < 0) break;
      const a = this._actors[ai];
      a.busy = true;
      const ext = this._allocProp(P_EXT, ai, AT_HAND_R);
      if (ext >= 0) this._vigProp(v, ext);
      this._look(a, L_POINT, fx, fy + 0.5, fz);
      a.faceMode = FM_MOVE;
    }
    if (v.n === 0) { if (fireSlot >= 0) this._fires[fireSlot].vig = -1; return this._abortVig(v); }
    this._marshalTargets(v);
    this._stats.marshalDispatches++;
    this._beginVig(v);
    return v.i;
  }

  _marshalTargets(v) {
    const fr = v.fire >= 0 ? this._fires[v.fire].radius : 2.5;
    const sx = v.f[0], sz = v.f[2];
    let ux = sx - v.x, uz = sz - v.z;
    const l = Math.hypot(ux, uz) || 1;
    ux /= l; uz /= l;
    const d = fr + 1.7;
    for (let k = 0; k < v.n; k++) {
      const ai = v.a[k];
      if (ai < 0) continue;
      const a = this._actors[ai];
      let tx, tz;
      if (v.k >= 0) {
        // At a stand: spread along it on the side they came from, on the grass in front of its wall, or behind
        // the armco when that is what is burning
        const st = this._stands[v.k];
        const along = this._standAlong(v.k, v.x, v.z);
        const fl = (v.x - st.ox) * st.fx + (v.z - st.oz) * st.fz;
        const e = this._standAlong(v.k, sx, sz) >= along ? 1 : -1;
        const p = this._v3;
        this._standPt(v.k, along + e * (fr + (k ? 0.4 : 1.7)), 0, fl > -4 ? (k ? -3.4 : -2.2) : fl + (k ? 2.7 : 1.5), p);
        tx = p.x; tz = p.z;
      } else {
        const ang = k ? -0.55 : 0.55;
        const c = Math.cos(ang), s = Math.sin(ang);
        tx = v.x + (ux * c - uz * s) * d;
        tz = v.z + (ux * s + uz * c) * d;
      }
      this._moveTo(a, tx, this._ground(tx, tz, v.y), tz, 4.1 - k * 0.25);
      this._setAct(a, A_RUN);
      this._look(a, L_POINT, v.x, v.y + 0.3, v.z);
      a.faceMode = FM_MOVE;
    }
    v.phase = 0;
    v.t = 0;
  }

  // ================================================================ vignette steps
  _stepVignettes(dt) {
    for (let i = 0; i < MAX_VIG; i++) {
      const v = this._vigs[i];
      if (!v.active) continue;
      v.t += dt;
      v.total += dt;
      // Far cull: anything nobody can see for a while is retired instantly
      const fd = this._focusDist(v.x, v.z);
      if (v.type !== V_MARSHAL && v.type !== V_WAVE && fd > (v.type === V_PIT ? 240 : this._carAhead(v.x, v.z) ? 330 : 190)) {
        v.farT += dt;
        if (v.farT > 3) { this._retireFar(v); continue; }
      } else v.farT = 0;
      let done = false;
      switch (v.type) {
        case V_BALLOON: done = this._tBalloon(v, dt); break;
        case V_SCUFFLE: done = this._tScuffle(v, dt); break;
        case V_PHOTOG: done = this._tPhotog(v, dt); break;
        case V_PHONES: done = this._tPhones(v, dt); break;
        case V_VENDOR: done = this._tVendor(v, dt); break;
        case V_SPILL: done = this._tSpill(v, dt); break;
        case V_BEACHBALL: done = this._tBeachBall(v, dt); break;
        case V_WAVE: done = this._tWave(v, dt); break;
        case V_CELEBRATE: done = this._tCelebrate(v, dt); break;
        case V_HAT: done = this._tHat(v, dt); break;
        case V_LATE: done = this._tLate(v, dt); break;
        case V_HELI: done = v.total > v.f[0]; break;
        case V_SHOULDERS: done = this._tShoulders(v, dt); break;
        case V_NAPPER: done = this._tNapper(v, dt); break;
        case V_PIT: done = this._tPit(v, dt); break;
        case V_EVAC: done = v.total > v.f[0]; break;
        case V_MARSHAL: done = this._tMarshal(v, dt); break;
        case V_PIT_CHEER: done = v.total > v.f[0]; break;
        case V_PIT_HIGHFIVE: done = this._tPitHighFive(v, dt); break;
        default: done = true;
      }
      if (done && v.active) this._endVignette(v, true);
    }
  }

  _carAhead(x, z) {
    return this._hasCar && (x - this._carPos.x) * this._carVel.x + (z - this._carPos.z) * this._carVel.z > 0;
  }

  _retireFar(v) {
    for (let k = 0; k < v.n; k++) {
      const ai = v.a[k];
      if (ai >= 0 && this._actors[ai].vig === v.i) this._freeActor(this._actors[ai]);
    }
    for (let k = 0; k < v.np; k++) if (v.p[k] >= 0 && this._props[v.p[k]].active && this._props[v.p[k]].owner < 0) this._freeProp(this._props[v.p[k]]);
    this._endVignette(v, false);
    this._vCooldown[v.type] = Math.min(this._vCooldown[v.type], 6); // nobody saw it: do not use up its turn
  }

  _A(v, k) {
    const ai = v.a[k];
    if (ai < 0) return null;
    const a = this._actors[ai];
    return a.active && a.vig === v.i ? a : null;
  }

  _tBalloon(v, dt) {
    const kid = this._A(v, 0), par = this._A(v, 1);
    const bp = v.p[0] >= 0 ? this._props[v.p[0]] : null;
    const balloonAlive = !!(bp && bp.active);
    if (v.phase === 0) {
      if (!kid) return !balloonAlive;
      if (v.t > v.f[0]) {
        if (bp && bp.active && bp.owner === kid.i) this._releaseProp(v.p[0], 1, 0.15 + this._rand() * 0.2, 0.35, 0.05);
        this._setAct(kid, A_REACH_UP, true);
        kid.busy = true;
        kid.lookMode = L_PROP; kid.lookRef = v.p[0];
        v.phase = 1; v.t = 0; v.k = 0;
      }
      return false;
    }
    if (v.phase === 1) {
      if (kid) {
        if (v.t > 0.9 && kid.act === A_REACH_UP) this._setAct(kid, A_LOOK_UP);
        if (v.t > 2.7 && !(v.k & 4)) { this._setAct(kid, A_CRY); kid.lookMode = L_NONE; v.k |= 4; }
      }
      if (par && kid) {
        if (v.t > 1.0 && !(v.k & 1)) {
          // parent steps in front of the kid, slightly to the side
          const fx = Math.sin(kid.yaw), fz = Math.cos(kid.yaw);
          this._moveTo(par, kid.x + fx * 0.42 + fz * 0.12, kid.y, kid.z + fz * 0.42 - fx * 0.12, 1.1);
          par.faceMode = FM_MOVE;
          par.lookMode = L_ACTOR; par.lookRef = kid.i;
          v.k |= 1;
        }
        if ((v.k & 1) && !(v.k & 2) && !par.moving) {
          this._setAct(par, A_COMFORT);
          par.busy = true;
          par.faceMode = FM_LOOK;
          v.k |= 2;
          v.f[1] = v.t;
        }
      }
      const comforted = (v.k & 2) ? v.t - v.f[1] : 0;
      if ((!balloonAlive && comforted > 4.5) || v.t > 45 || (!kid && !balloonAlive)) {
        if (kid) { this._setAct(kid, A_IDLE); kid.busy = false; kid.lookMode = L_ACTOR; kid.lookRef = par ? par.i : -1; }
        if (par) { this._setAct(par, A_IDLE); par.busy = false; }
        v.phase = 2; v.t = 0;
      }
      return false;
    }
    return v.t > 3 && !balloonAlive;
  }

  _tScuffle(v, dt) {
    const a = this._A(v, 0), b = this._A(v, 1), s = this._A(v, 2);
    if (!a || !b) {
      if (s && v.phase < 5 && s.stand < 0) this._dismiss(s, v.f[1], v.f[2], v.f[3]);
      return true;
    }
    const mx = (a.x + b.x) * 0.5, my = (a.y + b.y) * 0.5, mz = (a.z + b.z) * 0.5;
    if (v.phase <= 3) {
      this._fightPos.set(mx, my + 1, mz);
      this._fightPanic = Math.max(this._fightPanic, v.phase === 0 ? 0.14 : 0.34);
    }
    // Security is radioed in once things escalate
    if (s && !(v.k & 1) && v.total > 2.4) {
      v.k |= 1;
      this._stats.securityDispatches++;
      s.speed = 3.4;
      const aisle = v.anchor && v.anchor.kind === K_AISLE;
      const p = this._v2;
      if (aisle) {
        this._topPt(v.stand, v.lx, p);
        this._moveTo(s, p.x, p.y, p.z, 3.4);
        this._aislePt(v.stand, v.lx, v.row + 2, 0.2, p);
        this._queue(s, p.x, p.y, p.z);
      } else {
        const fx = Math.sin(a.yaw + Math.PI * 0.5), fz = Math.cos(a.yaw + Math.PI * 0.5);
        this._moveTo(s, mx + fx * 0.6, my, mz + fz * 0.6, 3.4);
      }
      this._setAct(s, A_RUN);
      s.faceMode = FM_MOVE;
      s.lookMode = L_ACTOR; s.lookRef = a.i;
    }
    switch (v.phase) {
      case 0:
        if (v.t > v.f[0]) { this._setAct(a, A_SHOVE, true); v.phase = 1; v.t = 0; }
        break;
      case 1:
        if (v.t > 0.25 && b.act !== A_STAGGER) {
          this._setAct(b, A_STAGGER, true);
          const bx = b.x - Math.sin(b.yaw) * 0.35, bz = b.z - Math.cos(b.yaw) * 0.35;
          this._moveTo(b, bx, b.stand >= 0 ? this._slopeY(b.stand, bx, bz) : b.y, bz, 1.2);
          b.faceMode = FM_LOOK;
        }
        if (v.t > 1.3) { this._setAct(b, A_SWING, true); this._setAct(a, A_ARGUE); v.phase = 2; v.t = 0; }
        break;
      case 2:
        if (v.t > 0.35 && a.act !== A_STAGGER) this._setAct(a, A_STAGGER, true);
        if (v.t > 1.2) { this._setAct(a, A_ARGUE); this._setAct(b, A_ARGUE); v.phase = 3; v.t = 0; }
        break;
      case 3:
        if (!s) {
          // Nobody came: they cool off by themselves
          if (v.t > 6) {
            this._setAct(a, A_APOLOGY); this._setAct(b, A_ARMS_CROSSED);
            a.busy = false;
            v.phase = 5; v.t = 0;
          }
          break;
        }
        if ((v.k & 1) && !s.moving) {
          this._setAct(s, A_SEPARATE, true);
          s.faceMode = FM_YAW;
          s.faceYaw = Math.atan2(mx - s.x, mz - s.z);
          s.lookMode = L_ACTOR; s.lookRef = a.i;
          this._setAct(a, A_APOLOGY); this._setAct(b, A_ARMS_CROSSED);
          v.phase = 4; v.t = 0;
        }
        break;
      case 4:
        if (v.t > 2.6 && s) {
          // Escort fan A out: up the stairs and away behind the back row
          const p = this._v2;
          const aisle = v.anchor && v.anchor.kind === K_AISLE;
          a.busy = true;
          this._setAct(a, A_IDLE);
          a.lookMode = L_NONE;
          if (aisle) {
            this._aislePt(v.stand, v.lx, this._stands[v.stand].tiers - 1, -0.25, p);
            this._moveTo(a, p.x, p.y, p.z, 1.25);
            this._topPt(v.stand, v.lx, p); this._queue(a, p.x, p.y, p.z);
          } else {
            this._groundSpot(v.anchor, -3, -2, p); this._moveTo(a, p.x, p.y, p.z, 1.25);
          }
          this._queue(a, v.f[1], v.f[2], v.f[3]);
          a.faceMode = FM_MOVE;
          this._setAct(s, A_ESCORT);
          s.lookMode = L_ACTOR; s.lookRef = a.i;
          s.faceMode = FM_MOVE;
          b.lookMode = L_ACTOR; b.lookRef = a.i;
          v.phase = 5; v.t = 0;
        }
        break;
      case 5: {
        // Security follows half a pace behind
        if (s) {
          const bx = a.x - Math.sin(a.yaw) * 0.55 + Math.cos(a.yaw) * 0.32;
          const bz = a.z - Math.cos(a.yaw) * 0.55 - Math.sin(a.yaw) * 0.32;
          const dx = bx - s.x, dz = bz - s.z;
          if (dx * dx + dz * dz > 0.04) this._moveTo(s, bx, s.stand >= 0 ? this._slopeY(s.stand, bx, bz) : a.y, bz, Math.min(2.2, 1.0 + Math.sqrt(dx * dx + dz * dz)));
        }
        if (v.t > 2.5 && b.act === A_ARMS_CROSSED) { this._setAct(b, A_IDLE); b.busy = false; b.lookMode = L_CAR; }
        if ((!a.moving && v.t > 1) || v.t > 30) {
          if (s && (v.k & 1)) this._stats.fightsResolved++;
          return true;
        }
        break;
      }
      default: return true;
    }
    return false;
  }

  _tPhotog(v, dt) {
    const a = this._A(v, 0);
    if (!a) return true;
    const cam = v.p[0] >= 0 ? this._props[v.p[0]] : null;
    const shooting = this._hasCar && this._carDist2(a.x, a.z) < 150 * 150 && this._ncSpeed > 3;
    if (!a.moving) {
      if (shooting) {
        this._setAct(a, v.k & 1 ? A_PHOTO_KNEEL : A_PHOTO);
        a.lookMode = L_CAR;
        a.faceMode = FM_LOOK;
        if (cam && cam.attach !== AT_HEAD) this._attachProp(v.p[0], a.i, AT_HEAD);
      } else {
        this._setAct(a, A_CAM_LOW);
        a.lookMode = L_NONE;
        if (cam && cam.attach !== AT_TORSO) this._attachProp(v.p[0], a.i, AT_TORSO);
      }
    }
    if (v.t > v.f[0] && !a.moving) {
      // Change spot along the fence / rail
      const step = (this._rand() < 0.5 ? -1 : 1) * (3 + this._rand() * 3);
      v.f[2] = clamp(v.f[2] + step, -3.6, 3.6); // anchors sit 9 m apart along the rail
      const p = this._v2;
      this._spot(v, v.f[2], 0, 0, p);
      this._moveTo(a, p.x, p.y, p.z, 1.3);
      this._setAct(a, A_CAM_LOW);
      if (cam) this._attachProp(v.p[0], a.i, AT_TORSO);
      a.faceMode = FM_MOVE;
      v.k = v.anchor.kind !== K_FRONT && this._rand() < 0.45 ? 1 : 0; // kneeling at the rail would hide them
      v.t = 0;
      v.f[0] = 18 + this._rand() * 18;
    }
    return (v.total > v.f[1] && !a.moving && !shooting) || v.total > v.f[1] + 30;
  }

  _tPhones(v, dt) {
    let alive = 0;
    const near = this._hasCar && this._carDist2(v.x, v.z) < 75 * 75 && this._ncSpeed > 3;
    for (let k = 0; k < v.n; k++) {
      const a = this._A(v, k);
      if (!a) continue;
      alive++;
      if (a.react) continue;
      if (k === v.f[1] && near && !this._subdued && !this._alarmed) {
        this._setAct(a, A_SELFIE);
        a.faceMode = FM_YAW;
        a.faceYaw = v.yaw + Math.PI;
        a.lookMode = L_NONE;
      } else if (near) {
        this._setAct(a, a.propR >= 0 ? A_PHONE : A_POINT);
        a.lookMode = L_CAR;
        a.faceMode = FM_LOOK;
      } else {
        this._setAct(a, a.propR >= 0 ? A_PHONE_LOW : A_IDLE);
        a.lookMode = L_NONE;
        a.faceMode = FM_YAW;
        a.faceYaw = v.yaw;
      }
    }
    return alive === 0 || (v.total > v.f[0] && !near) || v.total > v.f[0] + 20;
  }

  /** Squared distance to the nearest car (player or AI rival); remembers which one in _ncPos/_ncSpeed. */
  _carDist2(x, z) {
    let best = Infinity;
    if (this._hasCar) {
      const dx = this._carPos.x - x, dz = this._carPos.z - z;
      best = (dx * dx + dz * dz) * (this._rivals && this._carSpeed < 6 ? 4 : 1); // a parked car is dull while others race
    }
    this._ncPos = this._carPos; this._ncSpeed = this._carSpeed; this._ncIsPlayer = true;
    const rv = this._rivals;
    if (rv) {
      for (let k = 0; k < rv.length; k++) {
        const r = rv[k];
        if (r.speed < 10) continue;
        const dx = r.pos.x - x, dz = r.pos.z - z;
        const d2 = dx * dx + dz * dz;
        if (d2 < best) { best = d2; this._ncPos = r.pos; this._ncSpeed = r.speed; this._ncIsPlayer = false; }
      }
    }
    return best;
  }

  _tVendor(v, dt) {
    const p = this._v2;
    if (v.k === 1) {
      // Booth sale
      const staff = this._A(v, 0), cust = this._A(v, 1);
      if (!staff || !cust) return true;
      switch (v.phase) {
        case 0:
          if (!cust.moving) { cust.faceMode = FM_YAW; cust.faceYaw = v.yaw; cust.lookMode = L_ACTOR; cust.lookRef = staff.i; v.phase = 1; v.t = 0; }
          if (v.t > 15) return true;
          break;
        case 1:
          if (v.t > 1.4) {
            this._setAct(staff, A_HANDOVER);
            const c = this._allocProp(P_CUP, staff.i, AT_HAND_R);
            if (c >= 0) { this._vigProp(v, c); this._tintProp(c, this._palMisc, (this._rand() * 2) | 0 ? 2 : 7); }
            this._setAct(cust, A_REACH);
            v.phase = 2; v.t = 0;
          }
          break;
        case 2:
          if (v.t > 0.9) {
            const c = staff.propR;
            if (c >= 0) { this._props[c].owner = -1; staff.propR = -1; this._attachProp(c, cust.i, AT_HAND_R); }
            this._setAct(staff, A_IDLE);
            this._setAct(cust, A_DRINK);
            this._groundSpot(v.anchor, (this._rand() - 0.5) * 10, -7, p);
            this._moveTo(cust, p.x, p.y, p.z, 1.15);
            cust.faceMode = FM_MOVE;
            cust.lookMode = L_NONE;
            v.phase = 3; v.t = 0;
          }
          break;
        default:
          return !cust.moving || v.t > 12;
      }
      return false;
    }
    const ven = this._A(v, 0), fan = this._A(v, 1);
    if (!ven) return true;
    switch (v.phase) {
      case 0:
        if (!ven.moving) {
          ven.faceMode = FM_YAW;
          ven.faceYaw = v.yaw + Math.PI * 0.5;
          if (fan) {
            ven.faceYaw = Math.atan2(fan.x - ven.x, fan.z - ven.z);
            fan.lookMode = L_ACTOR; fan.lookRef = ven.i; fan.faceMode = FM_LOOK;
            this._setAct(fan, A_REACH);
          }
          this._setAct(ven, A_HANDOVER);
          v.phase = 1; v.t = 0;
        }
        if (v.t > 40) return true;
        break;
      case 1:
        if (v.t > 1.1) {
          if (fan && fan.propR < 0) {
            const c = this._allocProp(P_CUP, fan.i, AT_HAND_R);
            if (c >= 0) { this._vigProp(v, c); this._tintProp(c, this._palMisc, 7); }
            this._setAct(fan, A_DRINK);
            fan.lookMode = L_CAR; fan.faceMode = FM_YAW; fan.faceYaw = v.yaw;
          }
          this._setAct(ven, A_TRAY);
          this._topPt(v.stand, v.lx, p); this._queue(ven, p.x, p.y, p.z);
          this._topPt(v.stand, v.lx + 6, p); this._queue(ven, p.x, p.y, p.z);
          ven.faceMode = FM_MOVE;
          v.phase = 2; v.t = 0;
        }
        break;
      default:
        if (!ven.moving || v.t > 30) {
          this._dismiss(ven);
          return v.t > 6;
        }
    }
    return false;
  }

  _tSpill(v, dt) {
    const a = this._A(v, 0), b = this._A(v, 1);
    if (!a || !b) return true;
    switch (v.phase) {
      case 0:
        if (v.t > v.f[0]) {
          this._setAct(a, A_SPILL, true);
          a.faceMode = FM_YAW;
          a.faceYaw = Math.atan2(b.x - a.x, b.z - a.z) * 0.5 + a.yaw * 0.5;
          v.phase = 1; v.t = 0;
        }
        break;
      case 1:
        if (v.t > 0.18 && a.propR >= 0) {
          const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
          const gi = a.propR;
          this._releaseProp(gi, 2, dx / l * 1.4, 1.1, dz / l * 1.4);
          const p = this._props[gi];
          p.floorY = b.y; p.wx = 7; p.wz = 4;
        }
        if (v.t > 0.42) {
          this._setAct(b, A_WIPE, true);
          b.busy = true;
          b.lookMode = L_NONE;
          v.phase = 2; v.t = 0;
        }
        break;
      case 2:
        if (v.t > 1.0 && a.act !== A_APOLOGY) { this._setAct(a, A_APOLOGY); a.lookMode = L_ACTOR; a.lookRef = b.i; a.faceMode = FM_LOOK; }
        if (v.t > 3.4) { this._setAct(b, A_ARMS_CROSSED); b.lookMode = L_ACTOR; b.lookRef = a.i; b.faceMode = FM_LOOK; v.phase = 3; v.t = 0; }
        break;
      default:
        if (v.t > 3.5) { this._setAct(a, A_IDLE); a.lookMode = L_CAR; this._setAct(b, A_IDLE); b.busy = false; }
        return v.t > 5;
    }
    return false;
  }

  _tBeachBall(v, dt) {
    const bi = v.p[0];
    const ball = bi >= 0 ? this._props[bi] : null;
    if (!ball || !ball.active) return true;
    if (v.phase === 0) {
      const u = clamp(v.t / v.f[6], 0, 1);
      ball.x = v.f[0] + (v.f[3] - v.f[0]) * u;
      ball.z = v.f[2] + (v.f[5] - v.f[2]) * u;
      ball.y = v.f[1] + (v.f[4] - v.f[1]) * u + Math.sin(u * Math.PI) * 2.3;
      // heroes jump up to tap the ball when it comes their way
      if (v.f[8] >= 0 && u > 0.6) {
        const h = this._A(v, v.f[8] | 0);
        if (h && h.act !== A_BALL) this._setAct(h, A_BALL, true);
      }
      if (u >= 1) {
        if (v.f[8] >= 0) { const h = this._A(v, v.f[8] | 0); if (h) this._setAct(h, A_IDLE); }
        v.f[7] -= 1;
        v.f[0] = v.f[3]; v.f[1] = v.f[4]; v.f[2] = v.f[5];
        v.t = 0;
        const p = this._v2;
        if (v.f[7] <= 0) {
          // Over the front wall to the walkway, then a steward collects it
          this._vergePt(v.stand, v.lx + (this._rand() - 0.5) * 6, p);
          p.y += 0.21;
          v.f[3] = p.x; v.f[4] = p.y; v.f[5] = p.z;
          v.f[6] = 1.5;
          v.f[8] = -1;
          v.phase = 1;
        } else {
          v.f[8] = -1;
          if (v.f[7] % 3 === 1) {
            const k = this._rand() < 0.5 ? 0 : 1;
            const h = this._A(v, k);
            if (h) { p.set(h.x, h.y + 2.05 * h.scale, h.z); v.f[8] = k; }
            else this._randStandHop(v, p);
          } else this._randStandHop(v, p);
          v.f[3] = p.x; v.f[4] = p.y; v.f[5] = p.z;
          v.f[6] = 1.15 + this._rand() * 0.45;
        }
      }
      return false;
    }
    if (v.phase === 1) {
      const u = clamp(v.t / v.f[6], 0, 1);
      ball.x = v.f[0] + (v.f[3] - v.f[0]) * u;
      ball.z = v.f[2] + (v.f[5] - v.f[2]) * u;
      ball.y = v.f[1] + (v.f[4] - v.f[1]) * u + Math.sin(u * Math.PI) * 1.4;
      if (u >= 1) {
        ball.wx = 0; ball.wy = 0;
        const p = this._v2;
        this._vergePt(v.stand, v.lx + (this._rand() < 0.5 ? -12 : 12), p);
        const s = this._spawn(R_SECURITY, p.x, p.y, p.z, 0, v);
        if (s >= 0) {
          const st = this._actors[s];
          st.stand = -1; // on the grass, not on the tiers
          this._moveTo(st, ball.x - 0.35, p.y, ball.z, 1.6);
          st.faceMode = FM_MOVE;
          st.lookMode = L_PROP; st.lookRef = bi;
          v.f[9] = p.x; v.f[10] = p.y; v.f[11] = p.z;
          v.f[12] = s;
        }
        v.phase = 2; v.t = 0;
      }
      return false;
    }
    const s = v.f[12] >= 0 ? this._actors[v.f[12] | 0] : null;
    if (!s || !s.active || s.vig !== v.i) return v.t > 4;
    if (v.phase === 2 && !s.moving) { this._setAct(s, A_PICKUP); v.phase = 3; v.t = 0; }
    if (v.phase === 3 && v.t > 0.8) {
      this._attachProp(bi, s.i, AT_HAND_R);
      this._setAct(s, A_IDLE);
      s.lookMode = L_NONE;
      this._dismiss(s, v.f[9], v.f[10], v.f[11]);
      return true;
    }
    return false;
  }

  _tWave(v, dt) {
    const st = this._stands[v.stand];
    if (this._subdued || this._alarmed) v.f[0] = 0;
    if (v.f[0] > 0) {
      this._waveActive = Math.min(1, this._waveActive + dt * 0.8);
      this._wavePhase += dt * 11.5 / (st.L + 6);
      if (this._wavePhase >= 1) {
        v.f[0] -= 1;
        this._wavePhase = v.f[0] > 0 ? this._wavePhase - 1 : 1;
      }
      return false;
    }
    this._waveActive = Math.max(0, this._waveActive - dt * 1.2);
    return this._waveActive <= 0;
  }

  _tCelebrate(v, dt) {
    let alive = 0;
    const close = this._hasCar && this._carDist2(v.x, v.z) < 40 * 40;
    for (let k = 0; k < v.n; k++) {
      const a = this._A(v, k);
      if (!a) continue;
      alive++;
      if (v.k === 1 && v.total > 5.5 && a.act === A_HUG) {
        this._setAct(a, A_CHEER);
        a.busy = false;
        a.faceMode = FM_YAW; a.faceYaw = v.yaw;
      }
      if (v.k === 2) {
        const other = this._A(v, k ? 0 : 1);
        if (other && (close || (v.total % 7) > 6.1) && a.act !== A_HIGHFIVE && !a.react) {
          this._setAct(a, A_HIGHFIVE, true);
          a.faceMode = FM_YAW; a.faceYaw = Math.atan2(other.x - a.x, other.z - a.z);
          a.f_hf = v.total;
        } else if (a.act === A_HIGHFIVE && v.total - (a.f_hf || 0) > 1.4) {
          this._setAct(a, A_CHEER);
          a.faceMode = FM_YAW; a.faceYaw = v.yaw;
        } else if (a.act === A_CHEER && v.total - (a.f_hf || 0) > 4) this._setAct(a, A_IDLE);
      }
    }
    return alive === 0 || v.total > v.f[0];
  }

  _tHat(v, dt) {
    const a = this._A(v, 0);
    const ci = v.p[0];
    const cap = ci >= 0 ? this._props[ci] : null;
    if (!a || !cap || !cap.active) return true;
    const p = this._v2;
    switch (v.phase) {
      case 0:
        if (v.t > v.f[0]) {
          this._releaseProp(ci, 0, 0, 0, 0);
          cap.wx = 9; cap.wz = 5;
          v.f[2] = cap.x; v.f[3] = cap.y; v.f[4] = cap.z; // hop start
          v.f[5] = v.row; // current row
          this._setAct(a, A_HANDS_HEAD, true);
          a.busy = true;
          a.lookMode = L_PROP; a.lookRef = ci;
          v.phase = 1; v.t = 0;
        }
        break;
      case 1: {
        // Cap tumbles down the aisle one step per hop
        const u = clamp(v.t / 0.36, 0, 1);
        const nextRow = v.f[5] - 1;
        this._aislePt(v.stand, v.lx, nextRow, 0.1 * Math.sin(v.f[5] * 1.7), p);
        p.y += 0.03;
        cap.x = v.f[2] + (p.x - v.f[2]) * u;
        cap.z = v.f[4] + (p.z - v.f[4]) * u;
        cap.y = v.f[3] + (p.y - v.f[3]) * u + Math.sin(u * Math.PI) * 0.38;
        if (u >= 1) {
          v.f[5] = nextRow;
          v.f[2] = cap.x; v.f[3] = cap.y; v.f[4] = cap.z;
          v.t = 0;
          if (nextRow <= v.f[1]) {
            cap.wx = 0; cap.wz = 0; cap.rx = 0; cap.rz = 0.25;
            this._setAct(a, A_WALK);
            this._aislePt(v.stand, v.lx, v.f[1] + 1, -0.15, p);
            this._moveTo(a, p.x, p.y, p.z, 2.4);
            a.faceMode = FM_MOVE;
            v.phase = 2;
          }
        }
        if (v.t > 0.8 && a.act === A_HANDS_HEAD && v.phase === 1) this._setAct(a, A_POINT);
        break;
      }
      case 2:
        if (!a.moving) { this._setAct(a, A_PICKUP); a.faceMode = FM_LOOK; v.phase = 3; v.t = 0; }
        break;
      case 3:
        if (v.t > 0.85) {
          this._attachProp(ci, a.i, AT_HEAD);
          cap.rx = 0; cap.ry = 0; cap.rz = 0;
          this._setAct(a, A_IDLE);
          a.lookMode = L_CAR;
          this._aislePt(v.stand, v.lx, v.row, 0, p);
          this._moveTo(a, p.x, p.y, p.z, 1.0);
          a.faceMode = FM_MOVE;
          v.phase = 4; v.t = 0;
        }
        break;
      default:
        if (!a.moving) { a.faceMode = FM_YAW; a.faceYaw = v.yaw; a.busy = false; }
        return !a.moving && v.t > 3;
    }
    return false;
  }

  _tLate(v, dt) {
    let moving = 0, alive = 0;
    for (let k = 0; k < v.n; k++) {
      const a = this._A(v, k);
      if (!a) continue;
      alive++;
      if (a.f_delay > 0) { a.f_delay -= dt; if (a.moving) { a.moveD -= a.speed * dt; if (a.moveD < 0) a.moveD = 0; } }
      if (a.moving) {
        moving++;
        // side-step along the row facing the pitch
        if (a.pathI >= a.pathN && a.pathN > 0) { a.faceMode = FM_YAW; a.faceYaw = v.yaw; }
      } else if (a.act === A_SQUEEZE) {
        this._setAct(a, A_DRINK);
        a.faceMode = FM_YAW; a.faceYaw = v.yaw;
        a.lookMode = L_CAR;
      }
    }
    if (moving === 0) v.f[0] += dt;
    return alive === 0 || v.f[0] > 9 || v.total > 60;
  }

  _tShoulders(v, dt) {
    const par = this._A(v, 0), kid = this._A(v, 1);
    if (!par || !kid) return true;
    const near = this._hasCar && this._carDist2(par.x, par.z) < 60 * 60;
    if (near && !this._subdued) { if (kid.act !== A_CHEER) this._setAct(kid, A_CHEER); }
    else if (kid.act === A_CHEER) this._setAct(kid, A_RIDE);
    return v.total > v.f[0];
  }

  _tNapper(v, dt) {
    const a = this._A(v, 0);
    if (!a) return true;
    switch (v.phase) {
      case 0: {
        const d2 = this._carDist2(a.x, a.z);
        if ((this._hasCar && d2 < 38 * 38 && this._ncSpeed > 22) || v.total > v.f[0]) {
          this._setAct(a, A_STARTLE, true);
          a.lookMode = L_CAR;
          this._stepOffTread(a);
          v.phase = 1; v.t = 0;
        }
        break;
      }
      case 1:
        if (v.t > 0.9) {
          if (a.f_ground) a.f_ground = 0;
          this._setAct(a, this._subdued ? A_IDLE : A_CHEER);
          v.phase = 2; v.t = 0;
        }
        break;
      default:
        if (v.t > 2.8 && a.act === A_CHEER) this._setAct(a, A_IDLE);
        if (v.t > 6) { a.busy = false; return true; }
    }
    return false;
  }

  _tPit(v, dt) {
    // Retire when the pit is out of play
    const fd = this._focusDist(v.x, v.z);
    if (fd > 230) { v.f[20] += dt; if (v.f[20] > 4) return true; } else v.f[20] = 0;
    const m1 = this._A(v, 0), m2 = this._A(v, 1);
    const p = this._v2;
    if (m1 && m2) {
      if (!m1.moving) {
        v.f[3] += dt;
        if (m1.act === A_PUSH && v.f[3] > 0.2) { this._setAct(m1, A_IDLE); this._setAct(m2, A_PICKUP); }
        if (v.f[3] > 4.5 + (v.k & 3)) {
          v.f[2] = v.f[2] ? 0 : 1;
          const along = v.f[2] ? v.f[1] : v.f[0];
          this._pitPt(along, -0.45, p);
          this._moveTo(m1, p.x, p.y, p.z, 1.15);
          this._pitPt(along, 0.25, p);
          this._moveTo(m2, p.x, p.y, p.z, 1.15);
          this._setAct(m1, A_PUSH); this._setAct(m2, A_WALK);
          m1.faceMode = FM_MOVE; m2.faceMode = FM_MOVE;
          v.f[3] = 0; v.k++;
        }
      } else {
        m2.lookMode = L_NONE;
      }
    }
    // Engineer glances up at the cars every so often
    for (let k = 2; k < v.n; k++) {
      const a = this._A(v, k);
      if (!a) continue;
      if (a.role === R_ENGINEER) {
        const ph = (v.total + a.seed * 9) % 9;
        a.lookMode = ph > 7 ? L_CAR : L_NONE;
      } else if (a.role === R_PHOTOG) {
        const near = this._hasCar && this._carDist2(a.x, a.z) < 70 * 70;
        if (!a.moving) this._setAct(a, near ? A_PHOTO : A_CAM_LOW);
        a.lookMode = near ? L_CAR : L_NONE;
        const cam = a.vig === v.i ? this._findOwned(a.i, P_CAMERA) : -1;
        if (cam >= 0) {
          const want = near ? AT_HEAD : AT_TORSO;
          if (this._props[cam].attach !== want) this._attachProp(cam, a.i, want);
        }
      } else if (a.act === A_LEAN_WALL) {
        const near = this._hasCar && this._carDist2(a.x, a.z) < 90 * 90;
        a.lookMode = near ? L_CAR : L_NONE;
      }
    }
    return false;
  }

  _findOwned(ai, kind) {
    const slots = this._propSlots[kind];
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].active && slots[i].owner === ai) return slots[i].gi;
    }
    return -1;
  }

  _tPitHighFive(v, dt) {
    let alive = 0, moving = 0;
    for (let k = 0; k < v.n; k++) {
      const a = this._A(v, k);
      if (!a) continue;
      alive++;
      if (a.moving) moving++;
    }
    if (alive === 0) return true;
    if (v.phase === 0 && moving === 0) {
      for (let k = 0; k < v.n; k++) {
        const a = this._A(v, k);
        if (!a) continue;
        const o = this._A(v, k === 0 ? 1 : 0);
        this._setAct(a, A_HIGHFIVE, true);
        if (o) { a.faceMode = FM_YAW; a.faceYaw = Math.atan2(o.x - a.x, o.z - a.z); }
      }
      v.phase = 1; v.t = 0;
    } else if (v.phase === 1 && v.t > 1.1) {
      for (let k = 0; k < v.n; k++) {
        const a = this._A(v, k);
        if (a) { this._setAct(a, v.f[0] >= 2 ? A_JUMP : A_FIST); a.faceMode = FM_YAW; a.faceYaw = this._pit.trackYaw; }
      }
      v.phase = 2; v.t = 0;
    } else if (v.phase === 2 && v.t > 2.6) {
      const along = this._pit.boxes[this._pit.playerIdx];
      for (let k = 0; k < v.n; k++) {
        const a = this._A(v, k);
        if (!a) continue;
        this._setAct(a, A_IDLE);
        this._pitPt(along + (k - 1) * 1.4, 2.6, this._v2);
        this._dismiss(a, this._v2.x, this._v2.y, this._v2.z);
      }
      return true;
    }
    return v.total > 20;
  }

  /** An active fire nobody is fighting, within `r` metres. */
  _unattendedFire(x, z, r) {
    for (let i = 0; i < MAX_FIRES; i++) {
      const f = this._fires[i];
      if (!f.active || f.vig >= 0 || f.level <= 0.1) continue;
      const dx = f.x - x, dz = f.z - z;
      if (dx * dx + dz * dz < r * r) return i;
    }
    return -1;
  }

  _tMarshal(v, dt) {
    const f = v.fire >= 0 ? this._fires[v.fire] : null;
    if (f && f.active) { v.x = f.x; v.y = f.y; v.z = f.z; }
    let alive = 0, arrived = 0;
    for (let k = 0; k < v.n; k++) {
      const a = this._A(v, k);
      if (!a) continue;
      alive++;
      if (!a.moving) arrived++;
    }
    if (alive === 0) return true;
    switch (v.phase) {
      case 0:
        if (arrived === alive || v.t > 40) {
          for (let k = 0; k < v.n; k++) {
            const a = this._A(v, k);
            if (!a) continue;
            a.moving = false;
            this._setAct(a, A_EXTINGUISH);
            a.faceMode = FM_LOOK;
            this._look(a, L_POINT, v.x, v.y + 0.2, v.z);
          }
          v.phase = 1; v.t = 0; v.f[5] = 0;
        }
        break;
      case 1: {
        v.f[5] += dt;
        const fireLive = !!(f && f.active);
        const emit = v.f[5] >= 0.1;
        if (emit) {
          const step = v.f[5];
          v.f[5] = 0;
          const fx = this._effects;
          for (let k = 0; k < v.n; k++) {
            const a = this._A(v, k);
            if (!a || a.moving) continue;
            // Nozzle sits ahead of the right hand; sweep across the base of the flames
            const hx = a.fr[F_HANDR + 9], hy = a.fr[F_HANDR + 10], hz = a.fr[F_HANDR + 11];
            const sy = Math.sin(a.yaw), cy = Math.cos(a.yaw);
            a.nozzle.set(hx + sy * 0.32, hy - 0.05, hz + cy * 0.32);
            const sweep = Math.sin(v.total * 2.1 + k * 1.7) * 0.55;
            a.sprayDir.set(v.x + cy * sweep - a.nozzle.x, v.y + 0.25 - a.nozzle.y, v.z - sy * sweep - a.nozzle.z);
            const l = a.sprayDir.length();
            if (l > 1e-4) a.sprayDir.multiplyScalar(1 / l);
            const strength = 0.85 + 0.15 * Math.sin(v.total * 5.3 + k);
            if (fx && typeof fx.emitExtinguisherSpray === "function") {
              fx.emitExtinguisherSpray(a.nozzle, a.sprayDir, strength, a.y);
              this._stats.sprayCalls++;
            }
            if (fireLive) {
              const amount = 0.042 * step * strength;
              f.level -= amount;
              if (fx && typeof fx.suppressWorldFire === "function" && f.id != null) {
                fx.suppressWorldFire(f.id, amount);
                this._stats.suppressCalls++;
              }
            }
          }
        }
        const out = fireLive ? f.level <= 0 : (v.fire >= 0 || v.t > 7);
        if (out || v.t > 28) {
          if (f && f.level <= 0) f.active = false;
          const next = this._unattendedFire(v.x, v.z, 40);
          if (next >= 0) {
            // Straight on to the next one
            const nf = this._fires[next];
            if (f && f.vig === v.i) f.vig = -1;
            v.fire = next; nf.vig = v.i;
            v.x = nf.x; v.y = nf.y; v.z = nf.z;
            v.k = this._nearestStand(nf.x, nf.z, 12);
            this._marshalTargets(v);
            return false;
          }
          for (let k = 0; k < v.n; k++) { const a = this._A(v, k); if (a) this._setAct(a, A_IDLE); }
          v.phase = 2; v.t = 0;
        }
        break;
      }
      case 2:
        if (v.t > 3.2) {
          for (let k = 0; k < v.n; k++) {
            const a = this._A(v, k);
            if (!a) continue;
            a.lookMode = L_NONE;
            this._dismiss(a, v.f[0] + k * 1.2, v.f[1], v.f[2]);
          }
          return true;
        }
        break;
      default:
        return true;
    }
    return false;
  }

  // ================================================================ actor simulation + rig
  _stepActors(dt) {
    let active = 0, posed = 0;
    const lodFrame = this._frame & 1;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < MAX_ACTORS; i++) {
        const a = this._actors[i];
        if (!a.active) continue;
        const attached = a.attachTo >= 0;
        if ((pass === 0) === attached) continue;
        if (pass === 0) active++;
        a.time += dt;
        a.actT += dt;
        if (a.passCd > 0) a.passCd -= dt;
        if (a.reactT > 0) { a.reactT -= dt; if (a.reactT <= 0) { a.react = 0; if (a.lookMode === L_POINT && !a.busy) a.lookMode = L_NONE; } }
        if (attached) {
          const h = this._actors[a.attachTo];
          if (!h.active) { this._freeActor(a); continue; }
          a.x = h.nx; a.y = h.ny; a.z = h.nz; a.yaw = h.yaw;
        } else {
          if (a.lift > 0) a.lift = Math.max(0, a.lift - 4.5 * dt);
          this._panicStep(a, dt);
          this._move(a, dt);
          this._face(a, dt);
        }
        // Distance / view culling
        const dx = a.x - this._camPos.x, dy = a.y - this._camPos.y, dz = a.z - this._camPos.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        a.dist = Math.sqrt(d2);
        a.inView = a.dist < 8 || (dx * this._camFwd.x + dy * this._camFwd.y + dz * this._camFwd.z) > -0.2 * a.dist;
        a.onScreen = a.dist < 185 && (a.dist < 8 || dx * this._camFwd.x + dy * this._camFwd.y + dz * this._camFwd.z > 0.15 * a.dist);
        if (a.leaving && !attached) {
          a.leaveT += dt;
          if (a.stand >= 0 && !a.exiting && !a.moving && !a.panicStage && a.leaveT > a.leaveWait) this._exitStand(a);
          // Ground spectators simply stay until nobody is looking; stand actors vanish behind the back row
          const seen = a.inView && a.dist < 130;
          if (!a.moving && (!seen || a.exiting)) { this._freeActor(a); continue; }
          if (a.leaveT > 90) { this._freeActor(a); continue; }
          if (a.anchor) {
            const ox = a.x - a.anchor.x, oz = a.z - a.anchor.z;
            if (ox * ox + oz * oz > 81) this._leaveAnchor(a);
          }
        }
        this._carPass(a);
        if (a.dist > 185) {
          if (!a.zeroed) this._zeroActor(a);
          continue;
        }
        a.lodAcc += dt;
        if (!a.inView && a.posed && !attached && a.dist > 12) continue;
        if (a.dist > 70 && a.posed && ((i & 1) !== lodFrame)) continue;
        this._evalPose(a, a.lodAcc);
        a.lodAcc = 0;
        this._rig(a);
        a.posed = true;
        a.zeroed = false;
        posed++;
      }
    }
    if (posed > 0) for (let m = 0; m < NBODY; m++) this._body[m].instanceMatrix.needsUpdate = true;
    this._stats.activeActors = active;
    this._stats.poseUpdates = posed;
  }

  _zeroActor(a) {
    const i = a.i;
    for (let m = 0; m < NBODY; m++) {
      const arr = this._bodyArr[m];
      if (this._bodyMult[m] === 2) { zeroWrite(arr, i * 32); zeroWrite(arr, i * 32 + 16); }
      else zeroWrite(arr, i * 16);
      this._body[m].instanceMatrix.needsUpdate = true;
    }
    a.zeroed = true;
    a.posed = false;
  }

  _panicStep(a, dt) {
    if (!a.panicStage) return;
    a.panicT -= dt;
    if (a.panicT > 0) return;
    switch (a.panicStage) {
      case 1:
        // ducked; now stumble/fall or flee
        if (a.f_fall) { a.panicStage = 2; a.panicT = 1.1 + a.seed * 0.5; }
        else this._startFlee(a);
        break;
      case 2: a.panicStage = 3; a.panicT = 1.2; break;
      case 3: this._startFlee(a); break;
      case 4:
        if (!a.moving) {
          a.panicStage = 0;
          a.busy = false;
          this._setAct(a, A_HANDS_HEAD);
          a.react = 0;
          this._look(a, L_POINT, a.panicX, a.y, a.panicZ);
          a.faceMode = FM_LOOK;
          this._dismiss(a);
          a.leaveWait = 9 + a.seed * 6; // stand back and watch before leaving
        } else a.panicT = 0.5;
        break;
      default: a.panicStage = 0;
    }
  }

  _startFlee(a) {
    a.panicStage = 4;
    a.panicT = 0.5;
    a.lookMode = L_NONE;
    a.faceMode = FM_MOVE;
    const p = this._v3;
    if (a.stand >= 0) {
      const crash = this._standAlong(a.stand, a.panicX, a.panicZ);
      const lx = this._standAlong(a.stand, a.x, a.z);
      const ax = Number.isFinite(a.f_evacAisle) ? a.f_evacAisle : this._aisleNear(a.stand, lx, crash);
      this._climbOut(a, ax, ax > crash ? 1 : -1, 3.0 + a.seed * 0.8);
      return;
    }
    if (a.inPit && this._pit) {
      // Crew run into the garages, never out onto the lane or the track
      const along = (a.x - this._pit.bx) * this._pit.tx + (a.z - this._pit.bz) * this._pit.tz;
      const crash = (a.panicX - this._pit.bx) * this._pit.tx + (a.panicZ - this._pit.bz) * this._pit.tz;
      this._pitPt(along + (along > crash ? 5 : -5), 2.4, p);
      this._moveTo(a, p.x, p.y, p.z, 3.4);
      return;
    }
    let dx = a.x - a.panicX, dz = a.z - a.panicZ;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    const run = 11 + a.seed * 6;
    const tx = a.x + dx * run, tz = a.z + dz * run;
    this._moveTo(a, tx, this._ground(tx, tz, a.y), tz, 3.2 + a.seed * 0.7);
  }

  _move(a, dt) {
    if (!a.moving) return;
    if (a.f_delay > 0) return;
    a.moveD += a.speed * dt;
    if (a.moveD >= a.moveLen) {
      a.x = a.tx; a.y = a.ty; a.z = a.tz;
      if (a.pathI < a.pathN) {
        const o = a.pathI * 3;
        a.pathI++;
        this._startSeg(a, a.path[o], a.path[o + 1], a.path[o + 2]);
        if (!a.moving && a.pathI < a.pathN) a.moving = true;
      } else {
        a.moving = false;
        a.pathN = 0; a.pathI = 0;
      }
      return;
    }
    const u = a.moveD / a.moveLen;
    a.x = a.sx + (a.tx - a.sx) * u;
    a.y = a.sy + (a.ty - a.sy) * u;
    a.z = a.sz + (a.tz - a.sz) * u;
  }

  _face(a, dt) {
    let want = a.yaw;
    if (a.moving && a.faceMode === FM_MOVE) {
      const dx = a.tx - a.sx, dz = a.tz - a.sz;
      if (dx * dx + dz * dz > 1e-6) want = Math.atan2(dx, dz);
    } else if (a.faceMode === FM_YAW) want = a.faceYaw;
    else if (a.faceMode === FM_LOOK && a.lookMode !== L_NONE) {
      this._lookTarget(a, this._v3);
      const dx = this._v3.x - a.x, dz = this._v3.z - a.z;
      if (dx * dx + dz * dz > 0.04) {
        const rel = wrapPi(Math.atan2(dx, dz) - a.yaw);
        if (Math.abs(rel) > 0.55) want = a.yaw + rel - Math.sign(rel) * 0.45;
      }
    } else if (a.faceMode === FM_MOVE && !a.moving) want = a.yaw;
    const diff = wrapPi(want - a.yaw);
    const rate = a.moving ? 7 : 4.5;
    a.yaw = wrapPi(a.yaw + diff * (1 - Math.exp(-rate * dt)));
  }

  _carPass(a) {
    if (!this._hasCar || a.passCd > 0 || a.busy || a.react || a.panicStage) return;
    if (a.role === R_MARSHAL || a.role === R_SECURITY || a.role === R_VENDOR || a.role === R_PHOTOG) return;
    if (a.act === A_SELFIE || this._carDist2(a.x, a.z) > 38 * 38 || this._ncSpeed < 16) return;
    a.passCd = 9 + a.seed * 4;
    let r = A_CHEER;
    if (a.propR >= 0 && this._props[a.propR].kind === P_PHONE) r = A_PHONE;
    else if (a.role === R_KID) r = A_POINT;
    else if (a.role === R_MECH || a.role === R_ENGINEER) { a.lookMode = L_CAR; return; }
    else if (this._subdued) r = A_IDLE;
    else if (a.seed < 0.3) r = A_CLAP;
    else if (a.seed > 0.8) r = A_FIST;
    if (r === A_IDLE) { a.lookMode = L_CAR; return; }
    a.react = r;
    a.reactT = 2.4 + a.seed;
    a.lookMode = L_CAR;
  }

  _lookTarget(a, out) {
    switch (a.lookMode) {
      case L_POINT: out.set(a.lookX, a.lookY, a.lookZ); return true;
      case L_CAR: {
        const lead = 0.22;
        this._carDist2(a.x, a.z);
        out.copy(this._ncPos);
        out.y += 0.6;
        if (this._ncIsPlayer) out.addScaledVector(this._carVel, lead);
        return this._hasCar;
      }
      case L_ACTOR: {
        if (a.lookRef < 0) return false;
        const o = this._actors[a.lookRef];
        if (!o.active) return false;
        out.set(o.x, o.y + 1.45 * o.scale, o.z);
        return true;
      }
      case L_CAM: out.copy(this._camPos); return true;
      case L_HELI: out.copy(this._heliPos); return true;
      case L_PROP: {
        if (a.lookRef < 0) return false;
        const p = this._props[a.lookRef];
        if (!p.active) return false;
        out.set(p.x, p.y + (p.kind === P_BALLOON ? 1.0 : 0), p.z);
        return true;
      }
      default: return false;
    }
  }

  _evalPose(a, dt) {
    const tg = a.tgt, osc = this._osc;
    for (let k = 0; k < NPOSE; k++) { tg[k] = 0; osc[k] = 0; }
    let act = a.act;
    if (a.panicStage) act = a.panicStage === 1 ? A_DUCK : a.panicStage === 2 ? A_FALL : a.panicStage === 3 ? A_GETUP : A_RUN;
    else if (a.react && this._canReact(a)) act = a.react;
    if (a.f_ground && act === A_NAP) act = A_GROUND_SIT;
    const t = a.time;
    const s = a.seed;
    let freeArms = false, legsSet = false, rate = a.fast ? 14 : 7;
    // relaxed default
    tg[LA] = 0.09; tg[RA] = 0.09; tg[LE] = 0.16; tg[RE] = 0.16; tg[HL] = 0.03; tg[HR] = 0.03; tg[KL] = 0.06; tg[KR] = 0.06;
    switch (act) {
      case A_IDLE: case A_WALK: case A_RUN:
        freeArms = true;
        if (act === A_IDLE) {
          if (s < 0.25) { tg[LE] = 1.85; tg[RE] = 1.85; tg[LR] = 0.38; tg[RR] = 0.38; tg[LT] = 1.05; tg[RT] = 1.05; freeArms = false; } // arms crossed
          else if (s < 0.45) { tg[LR] = -0.12; tg[RR] = -0.12; tg[LA] = 0.2; tg[RA] = 0.2; tg[LE] = 0.5; tg[RE] = 0.5; } // hands in pockets
          osc[SR] = 0.03 * Math.sin(t * 0.55 + s * 9);
          osc[HL] = 0.04 * Math.sin(t * 0.55 + s * 9);
          osc[HR] = -osc[HL];
        }
        break;
      case A_SIT:
        tg[HL] = 1.45; tg[HR] = 1.45; tg[KL] = 1.5; tg[KR] = 1.5; tg[SB] = 0.12; tg[HA] = 0.1;
        tg[LR] = 0.55; tg[RR] = 0.55; tg[LE] = 0.8; tg[RE] = 0.8; legsSet = true;
        break;
      case A_GROUND_SIT:
        tg[HL] = 1.5; tg[HR] = 1.45; tg[KL] = 0.35; tg[KR] = 0.9; tg[SB] = -0.15; tg[HP] = 0.5;
        tg[LR] = -0.45; tg[RR] = -0.45; tg[LE] = 0.15; tg[RE] = 0.15; tg[LA] = 0.25; tg[RA] = 0.25; legsSet = true;
        osc[SB] = 0.02 * Math.sin(t * 1.2);
        break;
      case A_CHEER:
        tg[LR] = 2.75; tg[RR] = 2.75; tg[LA] = 0.38; tg[RA] = 0.38; tg[LE] = 0.3; tg[RE] = 0.3; tg[SB] = -0.08; tg[HP] = -0.2;
        osc[LR] = 0.22 * Math.sin(t * 7 + s * 5); osc[RR] = 0.22 * Math.sin(t * 7 + s * 5 + 0.6);
        osc[BOB] = 0.03 * Math.max(0, Math.sin(t * 7 + s * 5));
        break;
      case A_CLAP: {
        tg[LR] = 1.0; tg[RR] = 1.0; tg[LE] = 1.55; tg[RE] = 1.55; tg[LT] = 0.85; tg[RT] = 0.85;
        const c = 0.5 + 0.5 * Math.sin(t * 9.5 + s * 7);
        osc[LT] = 0.28 * c; osc[RT] = 0.28 * c;
        break;
      }
      case A_PHONE:
        tg[RR] = 1.5; tg[RE] = 1.05; tg[RT] = 0.35; tg[LR] = 0.2; tg[LE] = 0.5; tg[SB] = -0.02;
        osc[RR] = 0.02 * Math.sin(t * 1.7);
        break;
      case A_PHONE_LOW:
        tg[RR] = 0.55; tg[RE] = 1.45; tg[RT] = 0.4; tg[HP] = 0.55; tg[LR] = 0.3; tg[LE] = 1.2; tg[LT] = 0.4;
        osc[RT] = 0.04 * Math.sin(t * 6);
        break;
      case A_SELFIE:
        tg[RR] = 2.25; tg[RA] = 0.35; tg[RE] = 0.25; tg[HP] = -0.28; tg[HY] = 0.25; tg[LR] = 0.4; tg[LA] = 0.4; tg[LE] = 0.9;
        osc[SR] = 0.05 * Math.sin(t * 1.3);
        break;
      case A_PHOTO:
        tg[LR] = 1.25; tg[RR] = 1.25; tg[LE] = 1.95; tg[RE] = 1.95; tg[LT] = 0.75; tg[RT] = 0.65; tg[SB] = 0.08;
        break;
      case A_PHOTO_KNEEL:
        tg[LR] = 1.25; tg[RR] = 1.25; tg[LE] = 1.95; tg[RE] = 1.95; tg[LT] = 0.75; tg[RT] = 0.65; tg[SB] = 0.06;
        tg[HL] = 1.5; tg[KL] = 1.55; tg[HR] = 0.12; tg[KR] = 1.62; legsSet = true;
        break;
      case A_CAM_LOW:
        tg[RR] = 0.55; tg[RE] = 1.55; tg[RT] = 0.45; tg[LR] = 0.45; tg[LE] = 1.5; tg[LT] = 0.5; tg[HP] = 0.25;
        osc[HY] = 0.2 * Math.sin(t * 0.3 + s * 4);
        break;
      case A_POINT:
        tg[RR] = 1.75; tg[RA] = 0.1; tg[RE] = 0.08; tg[SB] = -0.03;
        osc[RR] = 0.05 * Math.sin(t * 3);
        break;
      case A_ARGUE:
        tg[RR] = 1.3; tg[RE] = 0.45; tg[LR] = 0.4; tg[LA] = 0.55; tg[LE] = 1.15; tg[SB] = 0.18;
        osc[RR] = 0.22 * Math.sin(t * 5.2 + s * 3); osc[HY] = 0.16 * Math.sin(t * 3.1); osc[SB] = 0.05 * Math.sin(t * 2.4);
        osc[LA] = 0.2 * Math.sin(t * 4.1 + 1);
        rate = 10;
        break;
      case A_SHOVE:
        tg[LR] = 1.5; tg[RR] = 1.5; tg[LE] = 0.06; tg[RE] = 0.06; tg[LT] = 0.2; tg[RT] = 0.2; tg[SB] = 0.3; tg[HL] = 0.35; tg[KL] = 0.2; legsSet = true;
        rate = 18;
        break;
      case A_SWING: {
        const u = clamp(a.actT / 0.42, 0, 1);
        tg[RR] = 1.45; tg[RA] = 1.3 - 1.05 * u; tg[RE] = 0.45; tg[SY] = 0.5 - 1.1 * u; tg[SB] = 0.12;
        tg[LR] = 0.7; tg[LE] = 1.6;
        rate = 20;
        break;
      }
      case A_STAGGER:
        tg[SB] = -0.3; tg[RP] = -0.05; tg[LR] = 0.65; tg[LA] = 0.65; tg[RR] = 0.55; tg[RA] = 0.7; tg[LE] = 0.4; tg[RE] = 0.4;
        tg[HL] = 0.35; tg[KL] = 0.3; tg[HR] = -0.1; legsSet = true;
        rate = 15;
        break;
      case A_CRY:
        tg[LR] = 1.22; tg[RR] = 1.22; tg[LA] = -0.12; tg[RA] = -0.12; tg[LE] = 2.35; tg[RE] = 2.35; tg[LT] = 0.55; tg[RT] = 0.55;
        tg[SB] = 0.22; tg[HP] = 0.42;
        osc[SB] = 0.035 * Math.sin(t * 13); osc[LR] = 0.06 * Math.sin(t * 13); osc[RR] = 0.06 * Math.sin(t * 13 + 0.4);
        osc[BOB] = 0.008 * Math.sin(t * 13); osc[HY] = 0.08 * Math.sin(t * 1.3);
        break;
      case A_COMFORT:
        tg[HL] = 1.5; tg[KL] = 1.5; tg[HR] = 0.1; tg[KR] = 1.65; legsSet = true;
        tg[SB] = 0.22; tg[LR] = 1.05; tg[LE] = 0.95; tg[LT] = 0.45; tg[RR] = 0.7; tg[RE] = 0.8; tg[RT] = 0.35;
        osc[LT] = 0.08 * Math.sin(t * 2.2);
        break;
      case A_LOOK_UP:
        tg[HP] = -0.9; tg[RR] = 1.9; tg[RE] = 0.3; tg[SB] = -0.1;
        break;
      case A_REACH_UP:
        tg[RR] = 2.85; tg[RE] = 0.1; tg[LR] = 2.4; tg[LE] = 0.25; tg[HP] = -0.8; tg[SB] = -0.12;
        osc[BOB] = 0.035 * Math.max(0, Math.sin(t * 9));
        rate = 16;
        break;
      case A_HOLD_UP:
        tg[LR] = 0.75; tg[LA] = 0.2; tg[LE] = 1.2; freeArms = false;
        osc[HY] = 0.25 * Math.sin(t * 0.4 + s * 5);
        break;
      case A_HANDS_HEAD:
        tg[LR] = 2.3; tg[RR] = 2.3; tg[LA] = 0.95; tg[RA] = 0.95; tg[LE] = 2.15; tg[RE] = 2.15; tg[LT] = 0.35; tg[RT] = 0.35;
        tg[SB] = -0.08; tg[HP] = -0.12;
        osc[HY] = 0.12 * Math.sin(t * 2.3);
        rate = 11;
        break;
      case A_GASP:
        tg[LR] = 1.45; tg[RR] = 1.4; tg[LE] = 2.2; tg[RE] = 2.25; tg[LT] = 0.5; tg[RT] = 0.5; tg[SB] = -0.16; tg[HP] = -0.08;
        rate = 16;
        break;
      case A_DUCK:
        tg[HL] = 1.65; tg[HR] = 1.65; tg[KL] = 2.25; tg[KR] = 2.25; legsSet = true;
        tg[SB] = 0.6; tg[LR] = 2.2; tg[RR] = 2.2; tg[LA] = 0.3; tg[RA] = 0.3; tg[LE] = 1.85; tg[RE] = 1.85; tg[LT] = 0.6; tg[RT] = 0.6; tg[HP] = 0.55;
        rate = 18;
        break;
      case A_FALL:
        tg[HL] = 1.52; tg[HR] = 2.3; tg[KL] = 0.1; tg[KR] = 1.9; legsSet = true;
        tg[SB] = -0.5; tg[LR] = -0.75; tg[RR] = -0.75; tg[LE] = 0.2; tg[RE] = 0.25; tg[LA] = 0.3; tg[RA] = 0.3; tg[HP] = 0.25;
        rate = 12;
        break;
      case A_GETUP:
        tg[HL] = 1.55; tg[HR] = 1.55; tg[KL] = 2.0; tg[KR] = 2.0; legsSet = true;
        tg[SB] = 0.5; tg[LR] = 0.8; tg[RR] = 0.8; tg[LE] = 0.4; tg[RE] = 0.4;
        rate = 6;
        break;
      case A_DANCE:
        osc[SR] = 0.14 * Math.sin(t * 4.2); osc[SY] = 0.3 * Math.sin(t * 2.1);
        tg[LR] = 1.3; tg[RR] = 1.3; tg[LE] = 1.25; tg[RE] = 1.25;
        osc[LR] = 0.8 * Math.sin(t * 4.2); osc[RR] = 0.8 * Math.sin(t * 4.2 + Math.PI);
        osc[BOB] = 0.045 * Math.abs(Math.sin(t * 4.2));
        osc[KL] = 0.25 * Math.max(0, Math.sin(t * 4.2)); osc[KR] = 0.25 * Math.max(0, -Math.sin(t * 4.2));
        osc[HY] = 0.2 * Math.sin(t * 2.1 + 1);
        break;
      case A_HUG:
        tg[LR] = 1.45; tg[RR] = 1.45; tg[LA] = 0.18; tg[RA] = 0.18; tg[LE] = 1.25; tg[RE] = 1.25; tg[LT] = 0.95; tg[RT] = 0.95;
        tg[SB] = 0.1; tg[HY] = 0.4;
        osc[SR] = 0.05 * Math.sin(t * 2.0); osc[SY] = 0.06 * Math.sin(t * 2.0);
        break;
      case A_HIGHFIVE: {
        const u = clamp(a.actT / 0.5, 0, 1);
        tg[RR] = 2.2 + 0.5 * u; tg[RA] = 0.3; tg[RE] = 0.25; tg[SB] = -0.05;
        osc[BOB] = 0.04 * Math.max(0, Math.sin(a.actT * 6));
        rate = 14;
        break;
      }
      case A_WAVE:
        tg[RR] = 2.8; tg[RA] = 0.5; tg[RE] = 0.4; tg[SB] = -0.06;
        osc[RA] = 0.45 * Math.sin(t * 8 + s * 3); osc[RE] = 0.25 * Math.sin(t * 8 + s * 3);
        if (s > 0.5) { tg[LR] = 2.7; tg[LA] = 0.5; osc[LA] = 0.4 * Math.sin(t * 8 + s * 3 + 1.2); }
        break;
      case A_TRAY:
        tg[LR] = 0.72; tg[RR] = 0.72; tg[LE] = 1.5; tg[RE] = 1.5; tg[LT] = 0.25; tg[RT] = 0.25;
        break;
      case A_HANDOVER:
        tg[LR] = 0.72; tg[LE] = 1.5; tg[LT] = 0.25; tg[RR] = 1.35; tg[RA] = 0.2; tg[RE] = 0.25; tg[SB] = 0.12;
        rate = 9;
        break;
      case A_REACH:
        tg[RR] = 1.35; tg[RA] = 0.15; tg[RE] = 0.25; tg[SB] = 0.12;
        break;
      case A_DRINK: {
        const sip = Math.max(0, Math.sin(t * 0.5 + s * 6)) > 0.93 ? 1 : 0;
        tg[RR] = sip ? 1.2 : 0.35; tg[RE] = sip ? 2.25 : 1.35; tg[RT] = sip ? 0.6 : 0.25; tg[HP] = sip ? -0.25 : 0;
        if (a.propL >= 0) { tg[LR] = 0.35; tg[LE] = 1.35; }
        break;
      }
      case A_SPILL:
        tg[RR] = 1.2; tg[RE] = 0.35; tg[RA] = 0.35; tg[SB] = 0.18; tg[SY] = -0.3; tg[LR] = 0.5; tg[LA] = 0.6;
        rate = 20;
        break;
      case A_WIPE:
        tg[LR] = 0.95; tg[LE] = 2.05; tg[LT] = 1.15; tg[RR] = 0.35; tg[RA] = 0.6; tg[RE] = 0.4; tg[SB] = 0.32; tg[HP] = 0.7;
        osc[LT] = 0.25 * Math.sin(t * 10); osc[BOB] = a.actT < 0.4 ? 0.09 * Math.sin(a.actT * 7.8) : 0;
        rate = 15;
        break;
      case A_BALL:
        tg[LR] = 2.95; tg[RR] = 2.95; tg[LA] = 0.18; tg[RA] = 0.18; tg[LE] = 0.15; tg[RE] = 0.15; tg[HP] = -0.7;
        osc[BOB] = 0.05 * Math.max(0, Math.sin(a.actT * 7));
        rate = 16;
        break;
      case A_PICKUP:
        tg[SB] = 1.15; tg[HL] = 0.55; tg[KL] = 0.7; tg[HR] = 0.5; tg[KR] = 0.65; legsSet = true;
        tg[RR] = 1.25; tg[RE] = 0.1; tg[HP] = 0.45; tg[LR] = 0.3; tg[LE] = 0.4;
        rate = 8;
        break;
      case A_SQUEEZE:
        tg[LR] = 1.15; tg[RR] = 1.15; tg[LE] = 1.45; tg[RE] = 1.45; tg[LT] = 0.15; tg[RT] = 0.15;
        break;
      case A_NAP:
        tg[HL] = 1.45; tg[HR] = 1.45; tg[KL] = 1.5; tg[KR] = 1.5; tg[HA] = 0.12; legsSet = true;
        tg[SB] = 0.32; tg[HP] = 0.85; tg[LR] = 0.45; tg[RR] = 0.45; tg[LE] = 1.6; tg[RE] = 1.6; tg[LT] = 1.0; tg[RT] = 1.0;
        osc[SB] = 0.02 * Math.sin(t * 1.25); osc[HP] = 0.04 * Math.sin(t * 0.3);
        rate = 4;
        break;
      case A_STARTLE:
        tg[HL] = 0.6; tg[HR] = 0.6; tg[KL] = 0.7; tg[KR] = 0.7; legsSet = true;
        tg[SB] = -0.25; tg[LR] = 0.95; tg[RR] = 0.95; tg[LA] = 0.9; tg[RA] = 0.9; tg[LE] = 0.3; tg[RE] = 0.3; tg[HP] = -0.25;
        osc[HY] = 0.35 * Math.sin(a.actT * 5);
        rate = 20;
        break;
      case A_CARRY_KID:
        tg[LR] = 2.55; tg[RR] = 2.55; tg[LA] = 0.42; tg[RA] = 0.42; tg[LE] = 1.25; tg[RE] = 1.25; tg[SB] = -0.03;
        break;
      case A_RIDE:
        tg[HA] = 0.55; tg[HL] = 1.35; tg[HR] = 1.35; tg[KL] = 1.35; tg[KR] = 1.35; legsSet = true;
        tg[LR] = 0.9; tg[RR] = 0.9; tg[LE] = 1.1; tg[RE] = 1.1; tg[LT] = 0.5; tg[RT] = 0.5;
        osc[SR] = 0.04 * Math.sin(t * 1.6);
        break;
      case A_EXTINGUISH:
        tg[RR] = 0.95; tg[RE] = 0.5; tg[LR] = 0.65; tg[LE] = 1.25; tg[LT] = 0.5; tg[SB] = 0.22;
        tg[HL] = 0.32; tg[KL] = 0.4; tg[HR] = -0.12; tg[KR] = 0.22; legsSet = true;
        osc[SY] = 0.25 * Math.sin(t * 2.1 + s * 3);
        break;
      case A_ESCORT:
        tg[LR] = 0.95; tg[LE] = 0.75; tg[LT] = 0.3; tg[RR] = 0.6; tg[RE] = 0.9; tg[RT] = 0.3;
        break;
      case A_PUSH:
        tg[SB] = 0.35; tg[LR] = 1.3; tg[RR] = 1.3; tg[LE] = 0.5; tg[RE] = 0.5; tg[LT] = 0.15; tg[RT] = 0.15;
        break;
      case A_LAPTOP:
        tg[LR] = 0.45; tg[RR] = 0.45; tg[LE] = 1.5; tg[RE] = 1.5; tg[LT] = 0.5; tg[RT] = 0.5; tg[HP] = 0.55; tg[SB] = 0.06;
        osc[RE] = 0.05 * Math.sin(t * 11); osc[LE] = 0.04 * Math.sin(t * 9 + 1);
        break;
      case A_LEAN_WALL:
        tg[SB] = 0.45; tg[LR] = 1.1; tg[RR] = 1.1; tg[LE] = 1.6; tg[RE] = 1.6; tg[LT] = 0.9; tg[RT] = 0.9; tg[HP] = -0.3;
        tg[HL] = 0.12; tg[KL] = 0.12; tg[HR] = -0.05; legsSet = true;
        break;
      case A_FIST:
        tg[RR] = 2.4; tg[RE] = 1.6; tg[RA] = 0.15; tg[SB] = -0.05;
        osc[RR] = 0.35 * Math.sin(t * 9 + s * 4);
        break;
      case A_JUMP: {
        tg[LR] = 2.75; tg[RR] = 2.75; tg[LA] = 0.4; tg[RA] = 0.4; tg[LE] = 0.25; tg[RE] = 0.25; tg[HP] = -0.25;
        const j = Math.sin(t * 6.2 + s * 5);
        osc[BOB] = 0.16 * Math.max(0, j);
        osc[KL] = 0.45 * Math.max(0, -j); osc[KR] = osc[KL]; osc[HL] = 0.3 * Math.max(0, -j); osc[HR] = osc[HL];
        break;
      }
      case A_SEPARATE:
        tg[LR] = 0.5; tg[RR] = 0.5; tg[LA] = 1.35; tg[RA] = 1.35; tg[LE] = 0.15; tg[RE] = 0.15;
        osc[LA] = 0.06 * Math.sin(t * 3); osc[RA] = -osc[LA];
        rate = 12;
        break;
      case A_APOLOGY:
        tg[LR] = 0.8; tg[RR] = 0.8; tg[LA] = 0.45; tg[RA] = 0.45; tg[LE] = 1.25; tg[RE] = 1.25; tg[LT] = -0.35; tg[RT] = -0.35;
        osc[HY] = 0.2 * Math.sin(t * 3);
        break;
      case A_ARMS_CROSSED:
        tg[LE] = 1.85; tg[RE] = 1.85; tg[LR] = 0.38; tg[RR] = 0.38; tg[LT] = 1.05; tg[RT] = 1.05; tg[SB] = -0.05;
        osc[HY] = 0.15 * Math.sin(t * 2.6);
        break;
      default:
        freeArms = true;
        break;
    }

    // Locomotion legs (and arm swing when the arms are free)
    if (a.attachTo >= 0) {
      // On someone's shoulders: any arm pose, always straddling legs
      tg[HA] = 0.55; tg[HL] = tg[HR] = 1.35; tg[KL] = tg[KR] = 1.35;
      osc[HL] = osc[HR] = osc[KL] = osc[KR] = 0; osc[BOB] = 0;
      legsSet = true;
    }
    if (a.moving && a.f_delay <= 0 && !legsSet && a.attachTo < 0) {
      const run = a.speed > 2.4;
      a.gait += dt * a.speed * (run ? 2.55 : 4.5);
      const g = a.gait;
      const sg = Math.sin(g), cg = Math.cos(g);
      const amp = run ? 0.72 : 0.4;
      tg[HL] = (run ? 0.25 : 0.05); tg[HR] = tg[HL]; tg[KL] = run ? 0.4 : 0.12; tg[KR] = tg[KL];
      osc[HL] = amp * sg; osc[HR] = -amp * sg;
      osc[KL] = (run ? 1.15 : 0.55) * Math.max(0, Math.sin(g + 1.3));
      osc[KR] = (run ? 1.15 : 0.55) * Math.max(0, Math.sin(g + 1.3 + Math.PI));
      osc[BOB] += (run ? 0.05 : 0.02) * Math.abs(cg);
      if (freeArms) {
        tg[LR] = run ? 0.2 : 0; tg[RR] = tg[LR];
        tg[LE] = run ? 1.45 : 0.3; tg[RE] = tg[LE];
        osc[LR] = -(run ? 0.75 : 0.32) * sg; osc[RR] = (run ? 0.75 : 0.32) * sg;
      }
      if (run) tg[SB] += 0.2;
      osc[SY] += 0.06 * sg;
      rate = Math.max(rate, 10);
    }

    // Head / torso look-at
    const hasLook = this._lookTarget(a, this._v3) || (a.lookMode === L_NONE && act === A_IDLE && this._idleCarLook(a));
    if (hasLook) {
      const dx = this._v3.x - a.x, dz = this._v3.z - a.z;
      const dy = this._v3.y - (a.y + 1.55 * a.scale);
      const rel = wrapPi(Math.atan2(dx, dz) - a.yaw);
      const sy = clamp(rel * 0.35, -0.6, 0.6);
      tg[SY] += sy;
      tg[HY] = clamp(rel - sy, -1.15, 1.15) + tg[HY] * 0.2;
      tg[HP] = clamp(-Math.atan2(dy, Math.sqrt(dx * dx + dz * dz) + 0.01), -1.0, 0.8) + tg[HP] * 0.3;
    } else {
      osc[HY] += 0.18 * Math.sin(t * 0.23 + s * 11) + 0.08 * Math.sin(t * 0.61 + s * 3);
      osc[HP] += 0.05 * Math.sin(t * 0.47 + s * 5);
    }

    // Mexican wave crest passing a hero in the main stand
    a.waveLift = 0;
    if (this._waveActive > 0.01 && a.stand === this._mainStand && a.stand >= 0 && !a.busy && !a.moving && !a.panicStage) {
      const st = this._stands[a.stand];
      const along = (a.x - st.ox) * st.rx + (a.z - st.oz) * st.rz;
      const crest = -st.L * 0.5 - 3 + this._wavePhase * (st.L + 6);
      const d = (along - crest) / WAVE_WIDTH;
      const lift = this._waveActive * Math.exp(-d * d);
      if (lift > 0.02) {
        a.waveLift = lift;
        tg[LR] += (2.8 - tg[LR]) * lift; tg[RR] += (2.8 - tg[RR]) * lift;
        tg[LE] *= 1 - lift; tg[RE] *= 1 - lift;
        osc[BOB] += 0.08 * lift;
        rate = Math.max(rate, 12);
      }
    }

    // Ease base pose toward targets, then add oscillators
    const k = 1 - Math.exp(-rate * dt);
    const ps = a.pose, fin = a.fin;
    for (let c = 0; c < NPOSE; c++) {
      ps[c] += (tg[c] - ps[c]) * k;
      fin[c] = ps[c] + osc[c];
    }
  }

  _idleCarLook(a) {
    if (!this._hasCar) return false;
    const d2 = this._carDist2(a.x, a.z);
    if (d2 > 70 * 70) return false;
    this._v3.set(this._ncPos.x, this._ncPos.y + 0.6, this._ncPos.z);
    return true;
  }

  _rig(a) {
    const P = a.fin, fr = a.fr, tmp = this._tmp, i = a.i;
    const s = a.scale;
    fInit(fr, F_ROOT, s, a.x, a.y + a.lift, a.z);
    fRotY(fr, F_ROOT, a.yaw);
    fRotX(fr, F_ROOT, P[RP]);
    let pelvisH = 0;
    if (a.attachTo < 0) {
      const ca = Math.cos(P[HA]);
      const dL = (THIGH * Math.cos(P[HL]) + SHIN * Math.cos(P[HL] - P[KL])) * ca;
      const dR = (THIGH * Math.cos(P[HR]) + SHIN * Math.cos(P[HR] - P[KR])) * ca;
      pelvisH = HIP_H + Math.max(dL, dR, 0.1) + P[BOB];
    }
    fCopy(fr, F_PELV, fr, F_ROOT);
    fTrans(fr, F_PELV, 0, pelvisH, 0);
    fWrite(fr, F_PELV, this._bodyArr[M_PELVIS], i * 16);
    // torso
    fCopy(fr, F_TORSO, fr, F_PELV);
    fTrans(fr, F_TORSO, 0, WAIST, 0);
    fRotY(fr, F_TORSO, P[SY]);
    fRotX(fr, F_TORSO, P[SB]);
    fRotZ(fr, F_TORSO, P[SR]);
    fWrite(fr, F_TORSO, this._bodyArr[M_TORSO], i * 16);
    // shoulder-ride seat for a kid
    a.nx = fr[F_TORSO + 9] + fr[F_TORSO + 3] * (NECK - 0.02) - fr[F_TORSO + 6] * 0.05;
    a.ny = fr[F_TORSO + 10] + fr[F_TORSO + 4] * (NECK - 0.02) - fr[F_TORSO + 7] * 0.05;
    a.nz = fr[F_TORSO + 11] + fr[F_TORSO + 5] * (NECK - 0.02) - fr[F_TORSO + 8] * 0.05;
    // head
    fCopy(fr, F_HEAD, fr, F_TORSO);
    fTrans(fr, F_HEAD, 0, NECK, 0);
    fRotY(fr, F_HEAD, P[HY]);
    fRotX(fr, F_HEAD, P[HP]);
    fWrite(fr, F_HEAD, this._bodyArr[M_HEAD], i * 16);
    if (a.capProp >= 0) {
      // Tuck the hair inside the cap
      fCopy(tmp, 0, fr, F_HEAD);
      fTrans(tmp, 0, 0, 0.02, 0);
      for (let k = 0; k < 9; k++) tmp[k] *= 0.86;
      fWrite(tmp, 0, this._bodyArr[M_HAIR], i * 16);
    } else fWrite(fr, F_HEAD, this._bodyArr[M_HAIR], i * 16);
    // arms (L = +X side, R = -X side)
    for (let side = 0; side < 2; side++) {
      const sg = side === 0 ? 1 : -1;
      const raise = side === 0 ? P[LR] : P[RR];
      const abd = side === 0 ? P[LA] : P[RA];
      const elbow = side === 0 ? P[LE] : P[RE];
      const twist = side === 0 ? P[LT] : P[RT];
      fCopy(tmp, 0, fr, F_TORSO);
      fTrans(tmp, 0, sg * SH_X, SH_Y, 0);
      fRotX(tmp, 0, -raise);
      fRotZ(tmp, 0, sg * abd);
      fRotY(tmp, 0, -sg * twist);
      fWrite(tmp, 0, this._bodyArr[M_UARM], (i * 2 + side) * 16);
      fTrans(tmp, 0, 0, -UARM, 0);
      fRotX(tmp, 0, -elbow);
      fWrite(tmp, 0, this._bodyArr[M_FARM], (i * 2 + side) * 16);
      fTrans(tmp, 0, 0, -FARM, 0);
      fCopy(fr, side === 0 ? F_HANDL : F_HANDR, tmp, 0);
    }
    // legs
    for (let side = 0; side < 2; side++) {
      const sg = side === 0 ? 1 : -1;
      const hip = side === 0 ? P[HL] : P[HR];
      const knee = side === 0 ? P[KL] : P[KR];
      fCopy(tmp, 0, fr, F_PELV);
      fTrans(tmp, 0, sg * HIP_X, -HIP_H, 0);
      fRotZ(tmp, 0, sg * P[HA]);
      fRotX(tmp, 0, -hip);
      fWrite(tmp, 0, this._bodyArr[M_THIGH], (i * 2 + side) * 16);
      fTrans(tmp, 0, 0, -THIGH, 0);
      fRotX(tmp, 0, knee);
      fWrite(tmp, 0, this._bodyArr[M_SHIN], (i * 2 + side) * 16);
    }
  }

  // ================================================================ props
  _stepProps(dt) {
    let airborne = 0;
    const g = 9.81;
    for (let k = 0; k < NPROP; k++) {
      const slots = this._propSlots[k];
      const arr = this._propArr[k];
      let dirty = false;
      for (let i = 0; i < slots.length; i++) {
        const p = slots[i];
        if (!p.active) continue;
        dirty = true;
        if (p.owner >= 0) {
          const a = this._actors[p.owner];
          if (!a.active) { this._freeProp(p); continue; }
          if (a.zeroed) { if (!p.zeroed) { zeroWrite(arr, i * 16); p.zeroed = true; } continue; }
          this._writeAttached(p, a, arr, i * 16);
          p.zeroed = false;
          continue;
        }
        // free props
        p.t += dt;
        if (p.sim === 1) {
          // helium balloon: buoyancy to ~2.4 m/s, wind drift + sway, then shrink away high above
          airborne++;
          p.vy += (2.35 - p.vy * 0.95) * dt;
          p.vx += (0.75 - p.vx) * 0.4 * dt;
          p.vz += (0.25 - p.vz) * 0.4 * dt;
          p.x += (p.vx + Math.sin(p.t * 1.3) * 0.35) * dt;
          p.y += p.vy * dt;
          p.z += (p.vz + Math.cos(p.t * 1.1) * 0.25) * dt;
          p.rx = Math.sin(p.t * 1.7) * 0.18;
          p.rz = Math.cos(p.t * 1.3) * 0.22;
          if (p.y - p.y0 > 60) {
            p.scale -= dt / 3;
            if (p.scale <= 0) { this._freeProp(p); continue; }
          }
        } else if (p.sim === 2) {
          // ballistic (spilled cup): bounce once, then rest and disappear
          if (p.y > p.floorY + 0.005 || p.vy > 0) {
            p.vy -= g * dt;
            p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
            p.rx += p.wx * dt; p.rz += p.wz * dt;
            if (p.y < p.floorY) { p.y = p.floorY; p.vy = Math.abs(p.vy) > 1.2 ? -p.vy * 0.25 : 0; p.vx *= 0.4; p.vz *= 0.4; p.wx *= 0.3; p.wz *= 0.3; p.rx = p.kind === P_CUP ? Math.PI * 0.5 : 0; p.rz = 0; }
          } else if (p.t > 4.5) { this._freeProp(p); continue; }
        } else {
          p.rx += p.wx * dt; p.ry += p.wy * dt; p.rz += p.wz * dt;
        }
        this._writeFree(p, arr, i * 16);
        p.zeroed = false;
      }
      if (dirty) this._propMesh[k].instanceMatrix.needsUpdate = true;
    }
    this._stats.balloonsAirborne = airborne;
  }

  _writeFree(p, arr, o) {
    this._euler.set(p.rx, p.ry, p.rz);
    this._m4.makeRotationFromEuler(this._euler);
    const e = this._m4.elements, s = p.scale;
    arr[o] = e[0] * s; arr[o + 1] = e[1] * s; arr[o + 2] = e[2] * s; arr[o + 3] = 0;
    arr[o + 4] = e[4] * s; arr[o + 5] = e[5] * s; arr[o + 6] = e[6] * s; arr[o + 7] = 0;
    arr[o + 8] = e[8] * s; arr[o + 9] = e[9] * s; arr[o + 10] = e[10] * s; arr[o + 11] = 0;
    arr[o + 12] = p.x; arr[o + 13] = p.y; arr[o + 14] = p.z; arr[o + 15] = 1;
  }

  _writeAttached(p, a, arr, o) {
    const fr = a.fr, tmp = this._tmp;
    const inv = 1 / a.scale;
    let src = F_HANDR;
    let ox = 0, oy = 0, oz = 0;
    let upright = false;
    let rotSrc = -1;
    switch (p.attach) {
      case AT_HAND_R: src = F_HANDR; break;
      case AT_HAND_L: src = F_HANDL; break;
      case AT_HEAD: src = F_HEAD; break;
      case AT_TORSO: src = F_TORSO; break;
      case AT_ROOT: src = F_ROOT; break;
      default: src = F_ROOT;
    }
    switch (p.kind) {
      case P_BALLOON: upright = true; oy = -0.03; break;
      case P_CUP: upright = true; oy = -0.07; oz = 0.03; break;
      case P_PHONE: rotSrc = F_HEAD; oy = -0.03; oz = 0.03; break;
      case P_EXT: upright = true; oy = -0.02; break;
      case P_CAP: oy = 0.206; oz = -0.004; break;
      case P_CAMERA:
        if (p.attach === AT_HEAD) { oy = 0.19; oz = 0.155; }
        else { oy = 0.3; oz = 0.2; rotSrc = F_ROOT; }
        break;
      case P_TRAY: oy = 1.08; oz = 0.36; break;
      case P_LAPTOP: oy = 1.02; oz = 0.3; break;
      case P_TYRE: oy = p.y0 || 0.14; oz = 0.85; break;
      case P_BALL: oy = -0.06; oz = 0.12; upright = true; break;
      default: break;
    }
    // position: frame origin + frame axes * offset (axes carry actor scale)
    fCopy(tmp, 0, fr, src);
    fTrans(tmp, 0, ox, oy, oz);
    const px = tmp[9], py = tmp[10], pz = tmp[11];
    p.x = px; p.y = py; p.z = pz;
    if (upright) {
      let sx = 0, sz = 0;
      if (p.kind === P_BALLOON) {
        sx = Math.sin(a.time * 1.4 + a.seed * 5) * 0.12;
        sz = Math.cos(a.time * 1.1 + a.seed * 3) * 0.1;
      }
      fInit(tmp, 12, 1, px, py, pz);
      fRotY(tmp, 12, a.yaw);
      fRotX(tmp, 12, sz);
      fRotZ(tmp, 12, sx);
      fWrite(tmp, 12, arr, o);
      return;
    }
    const rs = rotSrc >= 0 ? rotSrc : src;
    const ps = p.kind === P_CAP ? 1 : inv; // caps come in the wearer's size, everything else is life-size
    for (let k = 0; k < 9; k++) tmp[12 + k] = fr[rs + k] * ps;
    tmp[21] = px; tmp[22] = py; tmp[23] = pz;
    fWrite(tmp, 12, arr, o);
  }

  // ================================================================ output
  /** Tight instance counts; meshes with nobody on screen cost no draw call. `all` ignores the camera (paused photo mode). */
  _finalizeMeshes(all = false) {
    let maxA = -1;
    for (let i = MAX_ACTORS - 1; i >= 0; i--) {
      const a = this._actors[i];
      if (a.active && (all || a.onScreen)) { maxA = i; break; }
    }
    let draws = 0;
    for (let m = 0; m < NBODY; m++) {
      const mesh = this._body[m];
      const c = (maxA + 1) * this._bodyMult[m];
      mesh.count = c;
      mesh.visible = c > 0;
      if (c > 0) draws++;
    }
    for (let k = 0; k < NPROP; k++) {
      const slots = this._propSlots[k];
      let maxP = -1;
      for (let i = slots.length - 1; i >= 0; i--) {
        const p = slots[i];
        if (p.active && (all || p.owner < 0 || this._actors[p.owner].onScreen)) { maxP = i; break; }
      }
      const mesh = this._propMesh[k];
      mesh.count = maxP + 1;
      mesh.visible = maxP >= 0;
      if (maxP >= 0) draws++;
    }
    this._stats.drawCalls = draws;
  }

  _pushReaction() {
    const r = this._reaction;
    r.shock = this._shock;
    let intensity = this._panic, radius = this._panicR;
    if (this._fightPanic > intensity && this._fightPanic > 0.02) {
      intensity = this._fightPanic;
      radius = 3.6;
      r.panicPos.copy(this._fightPos);
    } else r.panicPos.copy(this._panicPos);
    r.panicRadius = radius;
    r.panicIntensity = intensity;
    r.wavePhase = this._wavePhase;
    r.waveActive = this._waveActive;
    const set = this._amb?.userData?.setCrowdReaction;
    if (typeof set === "function") set(r);
  }

  _updateStats() {
    const st = this._stats;
    let nv = 0;
    for (let i = 0; i < MAX_VIG; i++) if (this._vigs[i].active) nv++;
    st.activeVignettes = nv;
    st.shock = this._shock;
    st.panic = Math.max(this._panic, this._fightPanic);
    st.wavePhase = this._wavePhase;
    st.waveActive = this._waveActive;
    st.subdued = this._subdued;
  }
}

export const CROWD_LIFE_LIMITS = Object.freeze({
  maxActors: MAX_ACTORS,
  maxVignettes: MAX_VIG,
  maxAmbientVignettes: MAX_AMBIENT_VIG,
  bodyMeshes: NBODY,
  propMeshes: NPROP,
  vignettes: V_NAMES.slice(),
});
