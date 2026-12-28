/**
 * camp-life.js — the cookouts: the roadside camp nearest the camera runs as a working kitchen.
 *
 * Nothing here is a film loop. Raw food waits on a tray, browns on the grate, is turned and moved to a
 * platter; the platter is carried to the serving table; plates are put together step by step; a queue forms
 * while there is food and people are hungry, and shrinks as they are served; guests find a free seat, eat in
 * bites, throw the plate away and go to the rope to watch. Stock runs down and is fetched from the coach.
 * Every one of those is state that something else depends on, so what people do follows from what is there.
 *
 * Presentation only: no colliders, no kernel access, no heap allocation in update(). The people are borrowed
 * from CrowdLife (its "cast" interface moves and draws them, and pulls them clear of cars); this module
 * decides what they do, poses them, and draws what they hold: lid, food, plates, tools, ball and dog, all in
 * one mesh and one draw call.
 *
 * The furniture belongs to race-day-world.js. While a camp is live that file folds away what is drawn here
 * instead, on campPeople.setHidden(camp, true): the grill's lid and food, the first three things on the
 * serving table, and the plates and mugs on the picnic tables.
 *
 * API (consumed by app.js):
 *   new CampLife({ THREE, scene, ambience, layout, track, effects, crowdLife, applyWorldAtmosphere, seed })
 *   update(dtSec, ctx)  right after CrowdLife.update, same ctx · notify(kind, data) · objectMoved(colliderId, pos)
 *   reset() · setPrewarm(on, pos) · emitters · stats · liveCamp · root · dispose()
 *
 * Coordinates: everything inside a camp is camp-local. +z points at the road, +x is the left hand of a person
 * facing the road, y is metres above the camp's origin. A yaw of 0 faces the road.
 */

import { CAMP_MAPS, CAMP_NORMAL, THING_COLOR, THING_FRAG, THING_VERT, thingSkin, thingTint } from "./camp-look.js";
import { DOG, DOG_JOINTS } from "./camp-dog.js";
import { fineThings } from "./camp-refine.js";
import { CAMP_LAMPS, LAMPS_GLSL } from "./camp-lamps.js";
import { WORLD_ATMO } from "./lighting.js";

const TAU = Math.PI * 2;
const hyp = (x, y) => Math.sqrt(x * x + y * y); // Math.hypot is slow and leaves garbage
const START_R = 170, RETIRE_R = 230, RETIRE_SEC = 4;
const CAMP_GROUP = 40;          // group numbers handed to CrowdLife start here, one per camp
const MAX_PEOPLE = 16;

// ---------------------------------------------------------------- pose channels (same order as crowd-life.js)
const NPOSE = 20;
const SB = 0, SR = 1, SY = 2, HP = 3, HY = 4, LR = 5, LA = 6, LE = 7, RR = 8, RA = 9, RE = 10;
const HL = 11, KL = 12, HR = 13, KR = 14, BOB = 15, HA = 17, LT = 18, RT = 19;
const CH = { SB, SR, SY, HP, HY, LR, LA, LE, RR, RA, RE, HL, KL, HR, KR, BOB, HA, LT, RT };
// Skeleton of the borrowed people (metres, adult scale 1.0), needed to put a hand exactly on a thing
const HIP_H = 0.05, THIGH = 0.40, SHIN = 0.45, WAIST = 0.06, NECK = 0.48, SH_X = 0.19, SH_Y = 0.42, UARM = 0.28, FARM = 0.29;
const TOOL = 0.36;              // grip to tip of tongs, spatula and serving spoon

function pose(o) {
  const p = new Float32Array(NPOSE);
  p[LA] = p[RA] = 0.09; p[LE] = p[RE] = 0.16; p[HL] = p[HR] = 0.03; p[KL] = p[KR] = 0.06;
  for (const k in o) p[CH[k]] = o[k];
  return p;
}
const SIT_LEGS = { HL: 1.45, HR: 1.45, KL: 1.5, KR: 1.5, HA: 0.1 };
const P_STAND = pose({});
const P_HIP = pose({ SB: 0.02, LR: -0.45, LA: 0.42, LE: 1.55, LT: 0.2 });                        // left hand on the hip
const P_HIPS = pose({ SB: -0.03, LR: -0.42, LA: 0.44, LE: 1.55, LT: 0.2, RR: -0.42, RA: 0.44, RE: 1.55, RT: 0.2 });
const P_POCKETS = pose({ LR: -0.12, RR: -0.12, LA: 0.2, RA: 0.2, LE: 0.5, RE: 0.5 });
const P_CROSSED = pose({ SB: -0.04, LR: 0.42, LA: 0.04, LE: 1.69, LT: 1.28, RR: 0.34, RA: 0.04, RE: 1.50, RT: 1.32 });
const P_TEND = pose({ SB: 0.10, HP: 0.42, RR: 0.52, RA: -0.14, RE: 0.77, RT: 0.12, LR: -0.59, LA: 0.27, LE: 1.67, LT: 0.14 });
const P_LEAN = pose({ SB: 0.24, HP: 0.42, LR: 0.3, LE: 0.9, RR: 0.5, RE: 0.8, HL: 0.08, KL: 0.12 });
const P_WORK = pose({ SB: 0.13, HP: 0.52, RR: 0.52, RA: 0.05, RE: 0.95, RT: 0.4, LR: 0.36, LA: 0.02, LE: 0.95, LT: 0.33 });
const P_CARRY = pose({ SB: -0.02, HP: 0.1, LR: 0.6, RR: 0.6, LE: 1.35, RE: 1.35, LT: 0.22, RT: 0.22 });
const P_COOLER = pose({ SB: 0.92, HL: 0.75, HR: 0.70, KL: 0.95, KR: 0.90, HP: 0.30, RR: 1.20, RE: 0.10, RT: 0.23, LR: 1.0, LE: 0.4, LT: 0.6 });
const P_CROUCH = pose({ SB: 0.42, HL: 1.45, HR: 0.2, KL: 1.5, KR: 1.62, HP: 0.2, RR: 1.0, RE: 0.5, RT: 0.3, LR: 0.4, LE: 1.2, LT: 0.4 });
const P_SIT = pose({ ...SIT_LEGS, SB: 0.14, LR: 0.5, RR: 0.5, LE: 1.05, RE: 1.05, LT: 0.35, RT: 0.35 });
const P_SIT_EAT = pose({ ...SIT_LEGS, SB: 0.22, HP: 0.3, LR: 0.35, LA: 0.18, LE: 1.91, LT: 0.24, RR: 0.48, RA: 0.12, RE: 1.85, RT: 0.35 });
const P_CHAIR = pose({ HL: 1.30, HR: 1.30, KL: 1.15, KR: 1.05, SB: -0.20, HA: 0.12, HP: 0.14, LR: -0.21, LA: 0.73, LE: 1.33, LT: 0.62, RR: -0.29, RA: 0.11, RE: 1.36, RT: -0.26 });
const P_CHEER = pose({ LR: 2.75, RR: 2.75, LA: 0.38, RA: 0.38, LE: 0.3, RE: 0.3, SB: -0.08 });
const P_CLAP = pose({ LR: 1.0, RR: 1.0, LE: 1.55, RE: 1.55, LT: 0.85, RT: 0.85 });
const P_FIST = pose({ RR: 2.4, RE: 1.6, RA: 0.15, SB: -0.05 });
const P_POINT = pose({ RR: 1.62, RA: 0.1, RE: 0.08, SB: -0.03 });
const P_PHONE = pose({ RR: 1.5, RE: 1.05, RT: 0.35, LR: 0.2, LE: 0.5, SB: -0.02 });
const P_HANDS_HEAD = pose({ LR: 2.3, RR: 2.3, LA: 0.95, RA: 0.95, LE: 2.15, RE: 2.15, LT: 0.35, RT: 0.35, SB: -0.08 });
const P_COVER = pose({ RR: 1.35, RE: 2.35, RT: 0.65, SB: -0.06, LR: 0.38, LE: 1.75, LT: 0.95 });
const P_BECKON = pose({ RR: 1.75, RA: 0.35, RE: 0.9, SB: 0.1, LR: 0.35, LA: 0.3, LE: 0.5 });
const P_SHIELD = pose({ LR: 0.8, RR: 0.8, LA: 0.22, RA: 0.22, LE: 0.9, RE: 0.9, LT: 0.4, RT: 0.4, SB: 0.18, HP: 0.2 });
const P_SPEAK = pose({ RR: 0.62, RA: 0.18, RE: 1.35, RT: -0.1, LR: 0.1, LA: 0.12, LE: 0.5 });
const P_WAVE = pose({ RR: 2.75, RA: 0.45, RE: 0.45, SB: -0.05 });
const P_WIPE = pose({ SB: 0.06, HP: 0.4, LR: 0.18, RR: 0.18, LE: 1.5, RE: 1.5, LT: 0.62, RT: 0.62 });
const P_FAN_SMOKE = pose({ SB: -0.14, HP: -0.1, HY: 0.5, LR: 1.35, LA: 0.12, LE: 1.25, LT: 0.3, RR: 0.35, RA: 0.3, RE: 0.8 });
const P_THROW_WIND = pose({ SY: 0.45, SB: -0.08, RR: 3.0, RA: 0.44, RE: 1.67, LR: 1.09, LE: 0.67, LT: 0.86 });
const P_THROW = pose({ SY: -0.35, SB: 0.18, RR: 1.8, RA: -0.15, RE: 0.4, RT: 0.67, LR: 0.2 });
const P_CATCH = pose({ SB: 0.05, HP: -0.05, RR: 0.85, LR: 0.85, RE: 1.2, LE: 1.2, RT: 0.26, LT: 0.23, HL: 0.12, HR: 0.12, KL: 0.22, KR: 0.22 });
const P_LAUGH = pose({ SB: -0.12, HP: -0.22, LR: 0.42, LA: 0.12, LE: 1.62, LT: 0.8, RR: 1.45, RA: 0.05, RE: 0.25 });
const P_SHRUG = pose({ LR: 0.55, RR: 0.55, LA: 0.5, RA: 0.5, LE: 1.35, RE: 1.35, LT: -0.45, RT: -0.45, SB: -0.04 });
const P_BACK = pose({ SB: -0.16, HP: -0.1, LR: -0.62, LA: 0.3, LE: 1.5, LT: 0.5, RR: -0.62, RA: 0.3, RE: 1.5, RT: 0.5 }); // stretch, hands on the small of the back

// ---------------------------------------------------------------- what is drawn: [name, how many]
const T_PLATE = 0, T_BUNB = 1, T_BUNT = 2, T_SAUSAGE = 3, T_SKEWER = 4, T_PATTY = 5, T_CORN = 6, T_EGG = 7, T_SIDE = 8, T_SAUCE = 9,
  T_CAN = 10, T_PLATTER = 11, T_RAWTRAY = 12, T_BUNTRAY = 13, T_CRATE = 14, T_TONGS = 15, T_SPATULA = 16, T_KNIFE = 17, T_SPOON = 18,
  T_BOTTLE = 19, T_LID_BARREL = 20, T_LID_KETTLE = 21, T_LID_GAS = 22, T_BALL = 23, T_STACK = 24, T_BOWL = 25, T_CHOPPED = 26, T_VEG = 27,
  T_SHELF = 28, T_PHONE = 29, T_DOG_BODY = 30, T_DOG_HEAD = 31, T_DOG_TAIL = 32, T_DOG_UPPER = 33, T_DOG_LOWER = 34, T_GRIDDLE = 35, T_DOG_PAW = 36, T_SHADE = 37;
const THING_COUNT = [14, 22, 22, 26, 18, 26, 14, 14, 14, 14, 16, 2, 1, 1, 1, 2, 1, 1, 1, 2, 1, 1, 1, 1, 1, 1, 2, 3, 2, 4, 1, 1, 1, 4, 4, 1, 4, 3];
const N_KINDS = THING_COUNT.length;
const DOG_KINDS = new Map([[T_DOG_BODY, 0], [T_DOG_HEAD, 1], [T_DOG_TAIL, 2], [T_DOG_UPPER, 3], [T_DOG_LOWER, 7], [T_DOG_PAW, 11]]); // and the first of their joints

// What the dog is up to
const DOG_LIE = 0, DOG_SIT = 1, DOG_WANDER = 2, DOG_BEG = 3, DOG_FRIEND = 4, DOG_FETCH = 5, DOG_STEAL = 6, DOG_RUN = 7, DOG_EAT = 8, DOG_FLEE = 9;

// How a thing is held
const H_NONE = 0, H_FIXED = 1, H_RIGHT = 2, H_LEFT = 3, H_BOTH = 4, H_TIP = 5, H_THING = 6, H_FREE = 7, H_DOG = 8;

// Raw, done and burnt colours of each food (sRGB)
const FOOD_COLOR = [];
FOOD_COLOR[T_SAUSAGE] = [0xd98f7c, 0x8a3b1c, 0x1f1512];
FOOD_COLOR[T_SKEWER] = [0xe6b9a4, 0xb5702c, 0x241a14];
FOOD_COLOR[T_PATTY] = [0xc2524a, 0x5a2f1b, 0x181210];
FOOD_COLOR[T_CORN] = [0xe8d27a, 0xd99a2a, 0x3a2a18];
FOOD_COLOR[T_EGG] = [0xf3efe2, 0xf7f4ea, 0x5b4630];
const HAS_BUN = []; HAS_BUN[T_SAUSAGE] = HAS_BUN[T_PATTY] = HAS_BUN[T_EGG] = true;

/**
 * The three kitchens. `grate` is the cooking surface above the ground at the grill, `slots` the places on it
 * (camp-local offsets from the grill), `hook` where the cook hangs his tool, `side` the seconds one side needs, `menu` the foods with their share.
 */
const STYLES = [
  {
    name: "barrel", lidKind: T_LID_BARREL, grate: 0.935, lidY: 0.92, hingeZ: 0.30, handleZ: -0.345, handleY: 0.165, lidMax: 1.62, restOpen: false,
    slots: [[-0.40, -0.11], [-0.20, -0.11], [0, -0.11], [0.20, -0.11], [0.40, -0.11], [-0.40, 0.1], [-0.20, 0.1], [0, 0.1], [0.20, 0.1], [0.40, 0.1]],
    menu: [T_SAUSAGE, T_SKEWER], share: 0.66, side: 27, tool: T_TONGS, pace: 1.0, smoke: 1.0, vent: [-0.5, 1.7, 0.18], hook: [-0.36, 0.80, -0.34],
  },
  {
    name: "kettle", lidKind: T_LID_KETTLE, grate: 0.815, lidY: 0.80, hingeZ: 0, handleZ: 0, handleY: 0.27, lidMax: 1, restOpen: false,
    slots: [[0, 0], [0.16, 0.02], [-0.16, 0.02], [0.085, -0.135], [-0.085, -0.135], [0.085, 0.15], [-0.085, 0.15]],
    menu: [T_PATTY, T_CORN], share: 0.72, side: 21, tool: T_SPATULA, pace: 0.9, smoke: 0.75, vent: [0, 1.08, 0.05], hook: [0.10, 0.76, -0.34],
  },
  {
    name: "griddle", lidKind: T_LID_GAS, grate: 0.955, lidY: 0.91, hingeZ: 0.26, handleZ: -0.225, handleY: 0.205, lidMax: 1.4, restOpen: true,
    slots: [[-0.29, -0.11], [-0.175, -0.11], [-0.06, -0.11], [0.06, -0.11], [0.175, -0.11], [0.29, -0.11], [-0.29, 0.05], [-0.175, 0.05], [-0.06, 0.05], [0.06, 0.05], [0.175, 0.05], [0.29, 0.05]],
    menu: [T_PATTY, T_EGG], share: 0.75, side: 13, tool: T_SPATULA, pace: 0.72, smoke: 0.35, vent: [0, 1.05, 0.1], hook: [-0.34, 0.80, -0.30],
  },
];
const CAN_L = 0.19, CAN_F = -0.04; // where a can stands beside a plate
const MAX_SLOTS = 12, RAW_N = 8, PLATTER_N = 8, BUN_N = 8, STACK_N = 16;

// People
const R_COOK = 0, R_HELPER = 1, R_SERVER = 2, R_HOST = 3, R_GUEST = 4, R_KID = 5;
const ROLE_NAME = ["COOK", "HELPER", "SERVER", "HOST", "GUEST", "KID"];

// What they are doing. Each is a little state machine over a.step and a.t.
const D_IDLE = 0, D_ROPE = 1, D_CHAIR = 2, D_QUEUE = 3, D_EAT = 4, D_BIN = 5, D_DRINK = 6, D_VISIT = 7, D_BALL = 8, D_CHASE = 9, D_PET = 10,
  D_FLIP = 20, D_LOAD = 21, D_UNLOAD = 22, D_DELIVER = 23, D_LID = 24, D_TASTE = 25, D_WIPE = 26, D_SMOKE = 27, D_SIP = 28, D_CHECK = 29, D_CHAT = 30,
  D_STRETCH = 31, D_CARRY = 32, D_SHOO = 33,
  D_CHOP = 40, D_PLATTER = 41, D_RAW = 42, D_BUNS = 43,
  D_SERVE = 50, D_ARRANGE = 51,
  D_POUR = 60, D_ROUND = 61, D_CANS = 62;
const DO_NAME = [];
for (const [k, v] of Object.entries({ D_IDLE, D_ROPE, D_CHAIR, D_QUEUE, D_EAT, D_BIN, D_DRINK, D_VISIT, D_BALL, D_CHASE, D_PET, D_FLIP, D_LOAD, D_UNLOAD, D_DELIVER,
  D_LID, D_TASTE, D_WIPE, D_SMOKE, D_SIP, D_CHECK, D_CHAT, D_STRETCH, D_CARRY, D_SHOO, D_CHOP, D_PLATTER, D_RAW, D_BUNS, D_SERVE, D_ARRANGE, D_POUR, D_ROUND, D_CANS })) DO_NAME[v] = k.slice(2).toLowerCase();

// What overrides it when something happens on the track
const O_NONE = 0, O_ALERT = 1, O_BACK = 2, O_HELP = 3, O_FLEE = 4, O_STANDBACK = 5, O_CALLED = 6;

// How likely each of them is to look up when a car goes by (r2.txt recommendation 9)
const LOOK_ROPE = 0.95, LOOK_QUEUE = 0.9, LOOK_EAT = 0.8, LOOK_COOK = 0.85, LOOK_HELPER = 0.6, LOOK_SERVER = 0.5, LOOK_HOST = 0.7, LOOK_PLAY = 0.65, LOOK_OTHER = 0.8;
const LOOK_MIN = 0.67, LOOK_MAX = 0.88;

// ---------------------------------------------------------------- small maths
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function wrapPi(a) {
  while (a > Math.PI) a -= TAU;
  while (a < -Math.PI) a += TAU;
  return a;
}
function smooth01(t) {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}
/** 0..1 hash of two integers: the same person and pass always give the same answer. */
function hash01(a, b) {
  let t = (Math.imul(a | 0, 0x9E3779B1) ^ Math.imul(b | 0, 0x85EBCA77)) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ---------------------------------------------------------------- geometry of the things (construction only)
/** One merged, vertex-coloured, non-indexed geometry for everything; every copy carries its own slot number. */
function buildThingGeometry(T) {
  const W = 0xffffff, STEEL = 0xb9c0c8, BLACK = 0x17191d, WOOD = 0x9a6b42;
  const color = new T.Color();
  const kinds = Array.from({ length: N_KINDS }, () => []);
  const add = (kind, geo, hex) => {
    const g = geo.index ? geo.toNonIndexed() : geo;
    color.setHex(hex);
    kinds[kind].push({ pos: g.attributes.position.array, nrm: g.attributes.normal.array, n: g.attributes.position.count, r: color.r, g: color.g, b: color.b });
  };
  const box = (w, h, d, x = 0, y = 0, z = 0) => { const g = new T.BoxGeometry(w, h, d); g.translate(x, y, z); return g; };
  const cyl = (a, b, h, n, x = 0, y = 0, z = 0) => { const g = new T.CylinderGeometry(a, b, h, n, 1); g.translate(x, y, z); return g; };
  const ball = (r, w, h, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1) => { const g = new T.SphereGeometry(r, w, h); g.scale(sx, sy, sz); g.translate(x, y, z); return g; };
  const rod = (r, len, n, z) => { const g = new T.CylinderGeometry(r, r, len, n, 1); g.rotateX(Math.PI / 2); g.translate(0, 0, z); return g; };
  const dome = (r, w, h, sy) => { const g = new T.SphereGeometry(r, w, h, 0, TAU, 0, Math.PI / 2); g.scale(1, sy, 1); return g; };

  // plate, buns, food
  add(T_PLATE, cyl(0.122, 0.084, 0.016, 14, 0, 0.008, 0), 0xf5f3ec);
  add(T_PLATE, cyl(0.082, 0.082, 0.004, 12, 0, 0.015, 0), 0xe4e1d8);
  add(T_BUNB, cyl(0.056, 0.052, 0.018, 10, 0, 0.009, 0), 0xd8a35c);
  { const g = dome(0.057, 10, 4, 0.62); add(T_BUNT, g, 0xc98a45); add(T_BUNT, cyl(0.056, 0.056, 0.004, 10, 0, 0, 0), 0xe9cf9b); }
  { const g = new T.CapsuleGeometry(0.0195, 0.118, 3, 7); g.rotateX(Math.PI / 2); add(T_SAUSAGE, g, W); }
  add(T_SKEWER, rod(0.0035, 0.25, 4, 0), 0xcaa36c);
  for (let k = 0; k < 4; k++) add(T_SKEWER, box(0.034, 0.03, 0.032, 0, 0, -0.066 + k * 0.038), k === 1 ? 0xa8d48a : k === 2 ? W : 0xf0e6dc);
  add(T_PATTY, cyl(0.053, 0.055, 0.021, 11, 0, 0, 0), W);
  { const g = new T.CapsuleGeometry(0.0235, 0.1, 3, 8); g.rotateX(Math.PI / 2); add(T_CORN, g, W); }
  add(T_CORN, rod(0.007, 0.04, 5, -0.09), 0xa9b56a);
  add(T_EGG, cyl(0.05, 0.053, 0.009, 11, 0, 0, 0), W);
  add(T_EGG, ball(0.019, 8, 5, 0.006, 0.006, 0.004, 1, 0.7, 1), 0xf2a81e);
  add(T_SIDE, ball(0.024, 6, 4, 0, 0.016, 0), 0x5f9a3c);
  add(T_SIDE, ball(0.021, 6, 4, 0.026, 0.014, 0.012), 0x7cb04a);
  add(T_SIDE, ball(0.017, 6, 4, -0.018, 0.014, 0.02), 0xc7392c);
  add(T_SAUCE, cyl(0.032, 0.036, 0.007, 8, 0, 0, 0), W);
  // drinks
  add(T_CAN, cyl(0.033, 0.033, 0.112, 9, 0, 0.056, 0), W);
  add(T_CAN, cyl(0.028, 0.033, 0.008, 9, 0, 0.116, 0), 0xd6dbe0);
  // trays
  add(T_PLATTER, box(0.44, 0.012, 0.31, 0, 0.006, 0), 0xc6ccd2);
  for (const s of [-1, 1]) { add(T_PLATTER, box(0.44, 0.022, 0.012, 0, 0.012, s * 0.152), STEEL); add(T_PLATTER, box(0.012, 0.022, 0.31, s * 0.216, 0.012, 0), STEEL); }
  add(T_RAWTRAY, box(0.4, 0.012, 0.28, 0, 0.006, 0), 0xf0efe9);
  for (const s of [-1, 1]) { add(T_RAWTRAY, box(0.4, 0.026, 0.012, 0, 0.014, s * 0.136), 0xe3e2da); add(T_RAWTRAY, box(0.012, 0.026, 0.28, s * 0.196, 0.014, 0), 0xe3e2da); }
  add(T_BUNTRAY, box(0.44, 0.014, 0.3, 0, 0.007, 0), 0xa87a48);
  for (const s of [-1, 1]) { add(T_BUNTRAY, box(0.44, 0.05, 0.014, 0, 0.026, s * 0.146), 0xb88a55); add(T_BUNTRAY, box(0.014, 0.05, 0.3, s * 0.214, 0.026, 0), 0xb88a55); }
  add(T_CRATE, box(0.46, 0.24, 0.3, 0, 0.12, 0), 0x2f6da8);
  add(T_CRATE, box(0.48, 0.045, 0.32, 0, 0.262, 0), 0xeff1ee);
  add(T_CRATE, box(0.2, 0.02, 0.03, 0, 0.294, 0), 0x3a3f46);
  // tools: grip at the origin, tip at +z
  for (const s of [-1, 1]) {
    { const g = box(0.008, 0.016, 0.38, 0, 0, 0); g.rotateY(s * 0.045); g.translate(s * 0.018, 0, 0.155); add(T_TONGS, g, STEEL); }
    add(T_TONGS, box(0.012, 0.026, 0.03, s * 0.008, 0, 0.345), STEEL);
    { const g = box(0.012, 0.02, 0.12, 0, 0, 0); g.rotateY(s * 0.045); g.translate(s * 0.024, 0, 0.03); add(T_TONGS, g, 0xb1271d); }
  }
  add(T_SPATULA, rod(0.013, 0.17, 6, 0.02), BLACK);
  add(T_SPATULA, box(0.016, 0.006, 0.17, 0, 0, 0.18), STEEL);
  add(T_SPATULA, box(0.085, 0.005, 0.105, 0, -0.004, 0.31), 0xcfd5db);
  add(T_KNIFE, box(0.022, 0.028, 0.11, 0, 0, 0), BLACK);
  { const g = box(0.004, 0.036, 0.18, 0, -0.004, 0.145); add(T_KNIFE, g, 0xdfe4e8); }
  add(T_SPOON, box(0.014, 0.01, 0.3, 0, 0, 0.13), WOOD);
  add(T_SPOON, ball(0.034, 8, 5, 0, -0.004, 0.31, 1, 0.45, 1.25), WOOD);
  add(T_BOTTLE, cyl(0.029, 0.031, 0.13, 9, 0, 0, 0), W);
  add(T_BOTTLE, cyl(0.007, 0.022, 0.05, 7, 0, 0.09, 0), 0xf2efe6);
  // lids: the origin is the hinge (kettle: the rim centre)
  const halfLid = (kind, len, r, zc, barY, barZ, hex, handleHex) => {
    const shell = new T.CylinderGeometry(r, r, len, 14, 1, true, 0, Math.PI);
    shell.rotateZ(Math.PI / 2); shell.translate(0, 0, zc);
    add(kind, shell, hex);
    for (const s of [-1, 1]) {
      const cap = new T.CircleGeometry(r, 14, 0, Math.PI);
      cap.rotateY(s * Math.PI / 2); cap.translate(s * len / 2, 0, zc);
      add(kind, cap, hex);
      add(kind, box(0.018, 0.02, 0.07, s * len * 0.28, barY, barZ + 0.035), handleHex);
    }
    const bar = new T.CylinderGeometry(0.014, 0.014, len * 0.68, 7, 1); bar.rotateZ(Math.PI / 2); bar.translate(0, barY, barZ);
    add(kind, bar, handleHex);
    add(kind, box(len * 0.98, 0.02, 0.016, 0, 0.01, zc - r + 0.004), handleHex);
  };
  halfLid(T_LID_BARREL, 1.15, 0.304, -0.30, 0.16, -0.645, 0x1c1f22, 0x9aa1a8);
  // a rim that reaches down over the edge of the trough, so that no fire shows when it is shut
  add(T_LID_BARREL, box(1.175, 0.062, 0.012, 0, -0.022, -0.608), 0x1c1f22);
  add(T_LID_BARREL, box(1.175, 0.05, 0.01, 0, -0.022, 0.006), 0x1c1f22);
  for (const s of [-1, 1]) add(T_LID_BARREL, box(0.012, 0.062, 0.60, s * 0.582, -0.022, -0.305), 0x1c1f22);
  // thermometer: dark ring, white face, needle
  const dial = (r, h, off, hex) => { const g = new T.CylinderGeometry(r, r, h, 12); g.translate(0, off, 0); g.rotateX(-0.75); g.translate(0.2, 0.212, -0.518); add(T_LID_BARREL, g, hex); };
  dial(0.048, 0.02, 0, 0x3a3f45); dial(0.039, 0.02, 0.003, 0xe6e7e4);
  { const g = new T.BoxGeometry(0.006, 0.004, 0.034); g.translate(0, 0.0135, -0.012); g.rotateY(0.7); g.rotateX(-0.75); g.translate(0.2, 0.212, -0.518); add(T_LID_BARREL, g, 0xb8241c); }
  halfLid(T_LID_GAS, 0.79, 0.264, -0.26, 0.2, -0.485, 0x9aa1a7, 0x15181b);
  add(T_LID_KETTLE, dome(0.304, 18, 6, 0.72), 0x23272b); // black goes with a bowl of any colour
  add(T_LID_KETTLE, cyl(0.306, 0.306, 0.018, 18, 0, 0, 0), 0x15171a);
  add(T_LID_KETTLE, box(0.13, 0.02, 0.03, 0, 0.25, 0), 0x7a4f2c);
  for (const s of [-1, 1]) add(T_LID_KETTLE, box(0.014, 0.05, 0.02, s * 0.052, 0.226, 0), STEEL);
  // a griddle plate on the gas grill's grate
  add(T_GRIDDLE, box(0.70, 0.014, 0.42, 0, 0, -0.03), 0x24272b);
  for (const s of [-1, 1]) add(T_GRIDDLE, box(0.70, 0.026, 0.012, 0, 0.006, -0.03 + s * 0.206), 0x31353a);
  // table things
  add(T_BALL, ball(0.1, 10, 8), W);
  { const g = new T.TorusGeometry(0.099, 0.012, 5, 14); g.rotateX(0.5); add(T_BALL, g, 0x26292f); }
  add(T_STACK, cyl(0.12, 0.1, 0.1, 14, 0, 0.05, 0), 0xf3f1ea);
  add(T_BOWL, cyl(0.14, 0.085, 0.085, 14, 0, 0.0425, 0), 0x8a5a34);
  for (let k = 0; k < 7; k++) {
    const a = k * 0.9, r = k ? 0.074 : 0;
    add(T_BOWL, ball(0.042, 6, 4, Math.cos(a) * r, 0.085, Math.sin(a) * r, 1, 0.7, 1), k % 3 === 1 ? 0xc7392c : k % 3 ? 0x4f8a34 : 0x7cb04a);
  }
  for (let k = 0; k < 9; k++) add(T_CHOPPED, box(0.02, 0.014, 0.018, Math.cos(k * 2.4) * 0.012 * k ** 0.6, 0.007 + (k % 3) * 0.006, Math.sin(k * 2.4) * 0.012 * k ** 0.6), k % 2 ? 0xf0ece0 : k % 3 ? 0xc7392c : 0x5f9a3c);
  add(T_VEG, ball(0.036, 9, 6, 0, 0.032, 0, 1, 0.9, 1), W);
  add(T_VEG, cyl(0.004, 0.008, 0.014, 5, 0, 0.068, 0), 0x4a6b2a);
  // folding side table beside the grill (origin at its top surface)
  add(T_SHELF, box(0.46, 0.022, 0.34, 0, -0.011, 0), WOOD);
  for (const x of [-0.2, 0.2]) for (const z of [-0.14, 0.14]) add(T_SHELF, box(0.022, 1.2, 0.022, x, -0.61, z), 0x4a4e55);
  add(T_PHONE, box(0.072, 0.145, 0.009), 0x15161a);
  // the dog, nose along +z: body, head, tail and four two-part legs
  add(T_DOG_BODY, ball(0.125, 12, 8, 0, 0.012, 0.15, 0.86, 1.06, 1.2), W);
  add(T_DOG_BODY, ball(0.108, 12, 8, 0, 0.02, -0.06, 0.84, 0.92, 1.75), W);
  add(T_DOG_BODY, ball(0.11, 10, 7, 0, 0.012, -0.21, 0.84, 1.02, 0.95), W);
  { const g = new T.CylinderGeometry(0.062, 0.095, 0.2, 9, 1); g.rotateX(0.62); g.translate(0, 0.115, 0.27); add(T_DOG_BODY, g, W); }
  { const g = new T.TorusGeometry(0.068, 0.012, 5, 12); g.rotateX(Math.PI / 2 + 0.62); g.translate(0, 0.165, 0.305); add(T_DOG_BODY, g, 0xc2281f); }
  add(T_DOG_HEAD, ball(0.085, 11, 8, 0, 0.02, 0.02, 0.95, 0.95, 1.1), W);
  { const g = new T.CylinderGeometry(0.031, 0.05, 0.13, 8, 1); g.rotateX(Math.PI / 2); g.scale(1, 0.92, 1); g.translate(0, -0.006, 0.13); add(T_DOG_HEAD, g, 0xefe3d2); }
  add(T_DOG_HEAD, ball(0.017, 7, 5, 0, 0.014, 0.198), 0x15120f);
  for (const s of [-1, 1]) {
    { const g = ball(0.045, 7, 5, 0, -0.04, 0, 0.32, 1.25, 0.8); g.rotateZ(s * 0.32); g.translate(s * 0.078, 0.052, 0.0); add(T_DOG_HEAD, g, 0x8a6a4c); }
    add(T_DOG_HEAD, ball(0.0115, 6, 4, s * 0.037, 0.042, 0.094), 0x15120f);
  }
  { const g = new T.CylinderGeometry(0.009, 0.021, 0.3, 7, 1); g.rotateX(-Math.PI / 2); g.translate(0, 0, -0.15); add(T_DOG_TAIL, g, W); }
  add(T_DOG_UPPER, ball(0.046, 7, 5, 0, -0.03, 0, 0.75, 1.5, 1.1), W);
  add(T_DOG_UPPER, cyl(0.034, 0.024, 0.16, 7, 0, -0.1, 0), W);
  add(T_DOG_LOWER, cyl(0.024, 0.018, 0.19, 7, 0, -0.095, 0), W);
  add(T_DOG_PAW, box(0.044, 0.030, 0.07, 0, -0.014, 0.014), 0xefe3d2);

  // the big umbrella that comes out in the rain (origin on the ground)
  add(T_SHADE, cyl(0.022, 0.022, 2.6, 6, 0, 1.3, 0), 0x8a8f94);
  add(T_SHADE, cyl(0.05, 1.55, 0.46, 8, 0, 2.44, 0), W);

  let slots = 0, verts = 0;
  const first = new Int32Array(N_KINDS);
  for (let k = 0; k < N_KINDS; k++) {
    let n = 0;
    for (const p of kinds[k]) n += p.n;
    first[k] = slots;
    slots += THING_COUNT[k];
    verts += n * THING_COUNT[k];
  }
  const pos = new Float32Array(verts * 3), nrm = new Float32Array(verts * 3), slot = new Float32Array(verts);
  const col = new Float32Array(verts * 4).fill(1); // four values like the detailed shapes: with three, their arrival would build another shader
  let o = 0;
  for (let k = 0; k < N_KINDS; k++) for (let c = 0; c < THING_COUNT[k]; c++) for (const p of kinds[k]) {
    pos.set(p.pos.subarray(0, p.n * 3), o * 3);
    nrm.set(p.nrm.subarray(0, p.n * 3), o * 3);
    for (let i = 0; i < p.n; i++) {
      col[(o + i) * 4] = p.r; col[(o + i) * 4 + 1] = p.g; col[(o + i) * 4 + 2] = p.b;
      slot[o + i] = first[k] + c;
    }
    const J = DOG_KINDS.get(k); // parts of the dog are drawn where they belong on the standing dog, like its skin
    if (J !== undefined) for (let i = 0, r = DOG_JOINTS[J + c]; i < p.n; i++) for (let q = 0; q < 3; q++) pos[(o + i) * 3 + q] += r[q];
    o += p.n;
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.BufferAttribute(pos, 3));
  geo.setAttribute("normal", new T.BufferAttribute(nrm, 3));
  geo.setAttribute("color", new T.BufferAttribute(col, 4));
  geo.setAttribute("aSlot", new T.BufferAttribute(slot, 1));
  geo.boundingSphere = new T.Sphere(new T.Vector3(), 60);
  return { geo, first, slots };
}

/** The mesh is a rigid skin: each vertex looks up the matrix and tint of its thing in a small float texture. */
function patchThingShader(shader, texUniform) {
  shader.uniforms.uThingTex = texUniform;
  shader.uniforms.uCampMap = CAMP_MAPS.uCampMap; shader.uniforms.uCampRelief = CAMP_MAPS.uCampRelief;
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", `#include <common>
attribute float aSlot;
uniform highp sampler2D uThingTex;${THING_VERT}`)
    .replace("#include <beginnormal_vertex>", `
  int thingRow = int(aSlot + 0.5);
  vec4 thingX = texelFetch(uThingTex, ivec2(0, thingRow), 0);
  vec4 thingY = texelFetch(uThingTex, ivec2(1, thingRow), 0);
  vec4 thingZ = texelFetch(uThingTex, ivec2(2, thingRow), 0);${thingSkin("thingX", "thingY", "thingZ", "uThingTex")}
  vec3 thingS2 = max(vec3(1e-8), thingX.xyz * thingX.xyz + thingY.xyz * thingY.xyz + thingZ.xyz * thingZ.xyz);
  vec3 thingN = normal / thingS2;
  vec3 objectNormal = normalize(vec3(dot(thingX.xyz, thingN), dot(thingY.xyz, thingN), dot(thingZ.xyz, thingN)) + vec3(0.0, 1e-6, 0.0));`)
    .replace("#include <begin_vertex>", `
  vec4 thingP = vec4(position, 1.0);
  vec3 transformed = vec3(dot(thingX, thingP), dot(thingY, thingP), dot(thingZ, thingP));`)
    .replace("#include <color_vertex>", `#include <color_vertex>
${thingTint("texelFetch(uThingTex, ivec2(3, int(aSlot + 0.5)), 0)")}`);
  if (shader.fragmentShader) shader.fragmentShader = shader.fragmentShader
    .replace("#include <common>", `#include <common>${THING_FRAG}`)
    .replace("#include <map_fragment>", THING_COLOR)
    .replace("#include <roughnessmap_fragment>", "float roughnessFactor = cpCode >= 16 ? clamp(vThLook.x * cpRough, 0.05, 1.0) : roughness;")
    .replace("#include <metalnessmap_fragment>", "float metalnessFactor = cpCode >= 16 ? vThLook.y : metalness;")
    .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>${CAMP_NORMAL}`);
}

/**
 * After dark a camp is lit by its lanterns and light strings. They are no light sources, race-day-world.js adds
 * their glow to what it draws, so the borrowed people and the things in their hands need the same.
 * lamp: x, y, z of the live camp in the world, w = reach in metres (0 = nobody is lit).
 */
function lanternLight(shader, lamp) {
  const f = shader.fragmentShader;
  if (!f || f.includes("uCampLamps") || !f.includes("varying vec3 vAtmoWorldPos;") || !f.includes("uniform float uNightLampStrength;")) return;
  shader.uniforms.uCampLamp = lamp; Object.assign(shader.uniforms, CAMP_LAMPS);
  shader.fragmentShader = f
    .replace("void main() {", `uniform vec4 uCampLamp;${LAMPS_GLSL}\nvoid main() {`)
    .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
  if (uNightLampStrength > 0.004) totalEmissiveRadiance += diffuseColor.rgb * uNightLampStrength * (vec3(0.085, 0.056, 0.030) * (0.62 + 0.38 * dot(normal, viewMatrix[1].xyz))
    * (1.0 - smoothstep(uCampLamp.w - 5.0, uCampLamp.w, distance(vAtmoWorldPos.xz, uCampLamp.xz))) + campLampLight(vAtmoWorldPos, inverseTransformDirection(normal, viewMatrix), 0.45));`);
}

// ---------------------------------------------------------------- walking routes: A* on a small camp-local grid
const CELL = 0.25, GX0 = -18.5, GZ0 = -7.5, GW = 148, GH = 78, GN = GW * GH;
const HEAP = GN * 2;
const cellX = (c) => GX0 + ((c % GW) + 0.5) * CELL;
const cellZ = (c) => GZ0 + (((c / GW) | 0) + 0.5) * CELL;
function cellAt(x, z) {
  const i = Math.floor((x - GX0) / CELL), j = Math.floor((z - GZ0) / CELL);
  return i < 0 || j < 0 || i >= GW || j >= GH ? -1 : j * GW + i;
}

class Nav {
  constructor() {
    this.g = new Float32Array(GN);
    this.from = new Int32Array(GN);
    this.mark = new Int32Array(GN);  // run number, so nothing has to be cleared between runs
    this.gen = 0;
    this.hc = new Int32Array(HEAP);
    this.hf = new Float32Array(HEAP);
    this.hn = 0;
    this.crowd = new Uint8Array(GN); // extra cost where somebody stands, stamped for one run
    this.cells = new Int32Array(GN);
    this.out = new Float32Array(16);
  }

  _push(c, f) {
    if (this.hn >= HEAP) return;
    const hc = this.hc, hf = this.hf;
    let i = this.hn++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hf[p] <= f) break;
      hc[i] = hc[p]; hf[i] = hf[p]; i = p;
    }
    hc[i] = c; hf[i] = f;
  }

  _pop() {
    const hc = this.hc, hf = this.hf, top = hc[0];
    const n = --this.hn;
    if (n > 0) {
      const c = hc[n], f = hf[n];
      let i = 0;
      for (;;) {
        let k = i * 2 + 1;
        if (k >= n) break;
        if (k + 1 < n && hf[k + 1] < hf[k]) k++;
        if (hf[k] >= f) break;
        hc[i] = hc[k]; hf[i] = hf[k]; i = k;
      }
      hc[i] = c; hf[i] = f;
    }
    return top;
  }

  /** Nearest open cell within `r` metres, -1 when there is none. */
  snap(open, x, z, r = 1.6) {
    const c = cellAt(x, z);
    if (c >= 0 && open[c]) return c;
    let best = -1, bd = r * r;
    const n = Math.ceil(r / CELL);
    const ci = Math.floor((x - GX0) / CELL), cj = Math.floor((z - GZ0) / CELL);
    for (let j = Math.max(0, cj - n); j <= Math.min(GH - 1, cj + n); j++) for (let i = Math.max(0, ci - n); i <= Math.min(GW - 1, ci + n); i++) {
      const k = j * GW + i;
      if (!open[k]) continue;
      const dx = cellX(k) - x, dz = cellZ(k) - z, d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  }

  /** Can somebody walk the straight line? */
  clear(open, ax, az, bx, bz, crowd = null) {
    const d = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(d / 0.1));
    for (let i = 0; i <= n; i++) {
      const c = cellAt(ax + (bx - ax) * i / n, az + (bz - az) * i / n);
      if (c < 0 || !open[c] || (crowd && crowd[c] > 5)) return false;
    }
    return true;
  }

  /** Shortest walk from a to b round everything solid. Fills out[] with x,z corners, returns their number (0 = no way). */
  solve(open, ax, az, bx, bz, away = 0) {
    const s = this.snap(open, ax, az);
    let t = away ? s : this.snap(open, bx, bz);
    if (s < 0 || t < 0) return 0;
    const g = this.g, from = this.from, mark = this.mark, gen = ++this.gen, crowd = this.crowd;
    const ti = t % GW, tj = (t / GW) | 0;
    this.hn = 0;
    g[s] = 0; from[s] = -1; mark[s] = gen;
    this._push(s, 0);
    let found = false, far = away ? hyp(ax - bx, az - bz) : 0;
    while (this.hn > 0) {
      const c = this._pop();
      if (away) {
        // When the target is a fire, any refuge outside its perimeter will
        // do. Especially in a narrow kitchen the shortest way may turn twice.
        const d = hyp(cellX(c) - bx, cellZ(c) - bz);
        if (d > far) { far = d; found = true; t = c; }
        if (d >= away) break;
      } else if (c === t) { found = true; break; }
      if (mark[c] === -gen) continue;
      mark[c] = -gen; // settled
      const ci = c % GW, cj = (c / GW) | 0;
      for (let k = 0; k < 8; k++) {
        const di = k === 0 || k === 4 || k === 5 ? 1 : k === 1 || k === 6 || k === 7 ? -1 : 0;
        const dj = k === 2 || k === 4 || k === 6 ? 1 : k === 3 || k === 5 || k === 7 ? -1 : 0;
        const ni = ci + di, nj = cj + dj;
        if (ni < 0 || nj < 0 || ni >= GW || nj >= GH) continue;
        const nc = nj * GW + ni;
        if (!open[nc] || mark[nc] === -gen) continue;
        if (k > 3 && (!open[cj * GW + ni] || !open[nj * GW + ci])) continue;
        const left = away ? Math.max(0, away - hyp(cellX(nc) - bx, cellZ(nc) - bz)) / CELL : 0;
        const ng = g[c] + (k > 3 ? 1.4142 : 1) + crowd[nc] + left * 0.08;
        if (mark[nc] === gen && ng >= g[nc]) continue;
        g[nc] = ng; from[nc] = c; mark[nc] = gen;
        const hx = Math.abs(ni - ti), hz = Math.abs(nj - tj);
        this._push(nc, ng + (away ? left : Math.max(hx, hz) + 0.4142 * Math.min(hx, hz)));
      }
    }
    if (!found) return 0;
    let n = 0;
    for (let c = t; c >= 0; c = from[c]) this.cells[n++] = c;
    return this._corners(open, crowd, ax, az, n);
  }

  _corners(open, crowd, ax, az, n) {
    const out = this.out;
    let count = 0, i = n - 1, x = cellX(this.cells[i]), z = cellZ(this.cells[i]);
    if (n === 1 || Math.hypot(x - ax, z - az) > CELL) { out[count++] = x; out[count++] = z; }
    while (i > 0) {
      if (count >= 14) break; // the rest of the way is worked out when he gets there
      let j = i - 1;
      while (j > 0 && this.clear(open, x, z, cellX(this.cells[j - 1]), cellZ(this.cells[j - 1]), crowd)) j--;
      i = j; x = cellX(this.cells[j]); z = cellZ(this.cells[j]);
      out[count++] = x; out[count++] = z;
    }
    return count >> 1;
  }
}

// ---------------------------------------------------------------- one camp: places, solids and the walking grid
// Stations in camp metres [along the coaches (camp.right), towards the road]; used where the layout gives none.
const DEFAULT_AT = {
  cook: [-1.2, 7.58], grill: [-1.2, 8.25], helper: [0.45, 7.45], prep: [0.75, 8.1], server: [2.75, 7.45], serving: [3.0, 8.1], host: [5.0, 7.45], cooler: [5.0, 8.0],
  queue: [[2.7, 9.0], [3.4, 9.05], [4.2, 9.1], [5.0, 9.2]], tables: [[-4.4, 8.5], [-7.4, 8.2]], chairs: [[7.2, 9.6], [8.1, 9.6], [9.0, 9.6]],
  kids: [[10.6, 8.4], [13.2, 8.6]], dog: [9.6, 8.3], bin: [-2.9, 9.6], rope: 10.7,
};
// Tops of the furniture above the ground where it stands, and what counts as solid for somebody on foot
const PREP_TOP = 0.885, SERVE_TOP = 0.808, TABLE_TOP = 0.755, COOLER_TOP = 0.62, BIN_TOP = 0.87, SHELF_TOP = 0.88;
const NOT_SOLID = { awning: 1, gazebo: 1, rope_post: 1 };
const BODY_R = 0.24;

/** Furniture records out of the colliders that carry them, for a layout that keeps its own to itself. */
function itemsFrom(colliders, count = 0) {
  const out = [];
  let any = false;
  for (const c of colliders) {
    if (!Number.isInteger(c.item) || typeof c.owner !== "string" || out[c.item]) continue;
    out[c.item] = { index: c.item, tag: c.tag, owner: c.owner, colliderId: c.id, pos: [c.pos[0], c.pos[1] - c.half[1], c.pos[2]], yaw: c.yaw || 0, half: c.half, seed: 0,
      variant: c.tag === "grill" ? ((parseInt(c.owner.slice(c.owner.indexOf(":") + 1), 10) || 0) + count) % 3 : 0 }; // the grill kinds go round as in the world layout
    any = true;
  }
  return any ? out : null;
}

class Site {
  constructor(index, camp, world) {
    this.index = index;
    this.camp = camp;
    this.seed = (camp.seed >>> 0) || (index + 1) * 7919;
    this.px = camp.pos[0]; this.py = camp.pos[1]; this.pz = camp.pos[2];
    const t = camp.toTrack;
    this.yaw = Math.atan2(t[0], t[2]);
    this.c = Math.cos(this.yaw); this.s = Math.sin(this.yaw);
    this.world = world;
    this.live = false;
    this.wrecked = false; this.stale = false; this.wx = 0; this.wz = 0;
    this.lost = {};                // layout item index -> true once it has been knocked out of place
    this._stations();
    this._solids();
    this._grid();
    this._spots();
    this.style = this._style();
  }

  // world <-> camp
  X(wx, wz) { return (wx - this.px) * this.c - (wz - this.pz) * this.s; }
  Z(wx, wz) { return (wx - this.px) * this.s + (wz - this.pz) * this.c; }
  WX(x, z) { return this.px + x * this.c + z * this.s; }
  WZ(x, z) { return this.pz - x * this.s + z * this.c; }
  /** Ground height above the camp origin. */
  ground(x, z) {
    const y = this.world.ground(this.WX(x, z), this.WZ(x, z));
    return Number.isFinite(y) ? y - this.py : 0;
  }

  _spot(p, yaw = 0) { return { x: p.x, z: p.z, y: this.ground(p.x, p.z), yaw, by: -1, ok: true }; }

  _stations() {
    const st = this.camp.stations || null, items = this.world.items, D = DEFAULT_AT;
    const own = "camp:" + this.index;
    this.items = items ? items.filter((it) => it.owner === own) : [];
    const at = (p, d, yaw = 0) => {
      if (p && p.pos) return this._spot({ x: this.X(p.pos[0], p.pos[2]), z: this.Z(p.pos[0], p.pos[2]) }, wrapPi((Number.isFinite(p.yaw) ? p.yaw : this.yaw + yaw) - this.yaw));
      return this._spot({ x: -d[0], z: d[1] }, yaw);
    };
    const point = (p, d) => (p ? this._spot({ x: this.X(p[0], p[2]), z: this.Z(p[0], p[2]) }) : this._spot({ x: -d[0], z: d[1] }));
    const piece = (tag, d, near = null) => {
      let best = null, bd = 9;
      for (const it of this.items) {
        if (it.tag !== tag) continue;
        const x = this.X(it.pos[0], it.pos[2]), z = this.Z(it.pos[0], it.pos[2]);
        const dist = near ? hyp(x - near.x, z - near.z) : 0;
        if (dist < bd) { bd = dist; best = it; }
      }
      return best ? this._piece(best) : { x: -d[0], z: d[1], y: this.ground(-d[0], d[1]), yaw: 0, hx: 0.9, hz: 0.37, h: 0.9, item: null };
    };
    this.cook = at(st?.cook, D.cook); this.helper = at(st?.helper, D.helper); this.server = at(st?.server, D.server); this.host = at(st?.host, D.host);
    this.grill = Number.isInteger(st?.grill) && items?.[st.grill] ? this._piece(items[st.grill]) : piece("grill", D.grill, this.cook);
    this.prep = piece("prep_table", D.prep, this.helper);
    this.serving = piece("serving_table", D.serving, this.server);
    this.cooler = piece("cooler", D.cooler, this.host);
    this.queue = [0, 1, 2, 3].map((k) => at(st?.queue?.[k], D.queue[k], Math.PI));
    // the head of the queue is the place nearest the server
    const head = (q) => hyp(q.x - this.server.x, q.z - this.server.z);
    if (head(this.queue[3]) < head(this.queue[0])) this.queue.reverse();
    this.kids = [0, 1].map((k) => point(st?.kids?.[k], D.kids[k]));
    this.dog = point(st?.dog?.pos, D.dog);
    this.dogR = st?.dog?.r ?? 1.5;
    // two folding tables of the cook's own: the platter on his left, raw food on his right
    this.shelfL = this._spot({ x: this.cook.x + 0.64, z: this.cook.z + 0.14 });
    this.shelfR = this._spot({ x: this.cook.x - 0.80, z: this.cook.z + 0.24 }, Math.PI / 2);
    this.bin = point(st?.bin, D.bin);
    this.binItem = this.items.find((it) => it.tag === "bin") || null;
    const rope = st?.rope;
    this.ropeA = rope ? { x: this.X(rope.a[0], rope.a[2]), z: this.Z(rope.a[0], rope.a[2]) } : { x: 13, z: D.rope };
    this.ropeB = rope ? { x: this.X(rope.b[0], rope.b[2]), z: this.Z(rope.b[0], rope.b[2]) } : { x: -13, z: D.rope };
    this.ropeZ = Math.min(this.ropeA.z, this.ropeB.z);
    // seats
    this.tables = []; this.seats = [];
    const addSeat = (x, z, yaw, kind, table, item) => {
      const f = kind === "chair" ? 0.56 : -0.52; // where one stands before sitting down
      this.seats.push({ x, z, yaw, kind, table, item, y: this.ground(x, z), ax: x + Math.sin(yaw) * f, az: z + Math.cos(yaw) * f, by: -1, ok: true, px: 0, pz: 0, py: 0 });
    };
    if (st?.tables?.length) {
      st.tables.forEach((tb, k) => {
        const it = items?.[tb.item];
        const mid = (g) => tb.seats.reduce((q, s) => q + g(s), 0) / (tb.seats.length || 1);
        const x = mid((s) => this.X(s.pos[0], s.pos[2])), z = mid((s) => this.Z(s.pos[0], s.pos[2]));
        this.tables.push(it ? this._piece(it) : { x, z, y: this.ground(x, z), yaw: 0, hx: 0.93, hz: 0.75, h: 0.78, item: null });
        for (const s of tb.seats) addSeat(this.X(s.pos[0], s.pos[2]), this.Z(s.pos[0], s.pos[2]), wrapPi(s.yaw - this.yaw), "bench", k, tb.item);
      });
    } else D.tables.forEach((p, k) => {
      const tb = { x: -p[0], z: p[1], y: this.ground(-p[0], p[1]), yaw: 0, hx: 0.93, hz: 0.82, h: 0.78, item: null };
      this.tables.push(tb);
      for (const [dx, dz] of [[0.5, -0.68], [-0.5, -0.68], [0.5, 0.68], [-0.5, 0.68]]) addSeat(tb.x + dx, tb.z + dz, dz < 0 ? 0 : Math.PI, "bench", k, null);
    });
    (st?.chairs?.length ? st.chairs.map((c) => at(c, null)) : D.chairs.map((c) => at(null, c))).forEach((c) => addSeat(c.x, c.z, c.yaw, "chair", -1, null));
    for (const s of this.seats) {
      // The plate goes on the table in front of the seat, never past the middle of it
      const reach = 0.41, tb = s.table >= 0 ? this.tables[s.table] : null;
      s.px = s.x + Math.sin(s.yaw) * reach; s.pz = s.z + Math.cos(s.yaw) * reach;
      s.py = tb ? tb.y + TABLE_TOP : s.y + 0.78;
    }
  }

  _piece(it) {
    return { x: this.X(it.pos[0], it.pos[2]), z: this.Z(it.pos[0], it.pos[2]), y: it.pos[1] - this.py, yaw: wrapPi((it.yaw || 0) - this.yaw), hx: it.half[0], hz: it.half[2], h: it.half[1] * 2, item: it, variant: it.variant | 0 };
  }

  _style() {
    const v = this.grill.item && Number.isInteger(this.grill.item.variant) ? this.grill.item.variant : this.seed % 3;
    return STYLES[((v % 3) + 3) % 3];
  }

  /** Everything somebody on foot has to walk round, as camp-local boxes. */
  _solids() {
    this.solids = [];
    const add = (x, z, yaw, hx, hz, tag, item) => this.solids.push({ x, z, c: Math.cos(yaw), s: Math.sin(yaw), hx, hz, tag, item, gone: false });
    const seen = {};
    for (const it of this.items) {
      if (it.colliderId) seen[it.colliderId] = true;
      if (NOT_SOLID[it.tag]) {
        if (it.tag === "gazebo") {
          const p = this._piece(it), c = Math.cos(p.yaw), s = Math.sin(p.yaw);
          for (const a of [-1, 1]) for (const b of [-1, 1]) add(p.x + a * p.hx * c + b * p.hz * s, p.z - a * p.hx * s + b * p.hz * c, p.yaw, 0.04, 0.04, "pole", it.index);
        }
        continue;
      }
      const p = this._piece(it);
      if (it.tag === "camp_flagpole") add(p.x, p.z, p.yaw, Math.min(p.hx, 0.06), Math.min(p.hz, 0.06), it.tag, it.index);
      else add(p.x, p.z, p.yaw, p.hx, p.hz, it.tag, it.index);
    }
    for (const c of this.world.colliders || []) {
      if (seen[c.id]) continue;
      const dx = c.pos[0] - this.px, dz = c.pos[2] - this.pz;
      if (dx * dx + dz * dz > 34 * 34) continue;
      const x = this.X(c.pos[0], c.pos[2]), z = this.Z(c.pos[0], c.pos[2]);
      if (c.pos[1] - c.half[1] - this.py - this.ground(x, z) > 1.9) continue; // passes overhead
      if (c.half[1] < 0.06) continue;
      add(x, z, (c.yaw || 0) - this.yaw, c.half[0], c.half[2], c.tag || "collider", -1);
    }
    add(this.shelfL.x, this.shelfL.z, 0, 0.23, 0.23, "shelf", -2); add(this.shelfR.x, this.shelfR.z, this.shelfR.yaw, 0.23, 0.17, "shelf", -2);
    if (!this.items.length) {
      // A layout without furniture records: the pieces the camp is known to have
      const box = (p, hx, hz, tag) => add(p.x, p.z, p.yaw || 0, hx, hz, tag, -1);
      box(this.grill, 0.6, 0.3, "grill"); box(this.prep, 0.9, 0.37, "prep_table"); box(this.serving, 0.9, 0.37, "serving_table"); box(this.cooler, 0.37, 0.21, "cooler");
      for (const tb of this.tables) box(tb, 0.93, 0.82, "table");
      for (const s of this.seats) if (s.kind === "chair") add(s.x, s.z, s.yaw, 0.28, 0.26, "camp_chair", -1);
      box(this.bin, 0.24, 0.24, "bin");
    }
  }

  _grid() {
    const open = this.open || (this.open = new Uint8Array(GN));
    open.fill(1);
    const top = this.ropeZ - 0.3;
    for (let j = 0; j < GH; j++) {
      const z = GZ0 + (j + 0.5) * CELL;
      if (z > top) open.fill(0, j * GW, (j + 1) * GW);
    }
    for (const b of this.solids) {
      if (b.gone) continue;
      const r = hyp(b.hx, b.hz) + BODY_R + CELL;
      const i0 = Math.max(0, Math.floor((b.x - r - GX0) / CELL)), i1 = Math.min(GW - 1, Math.ceil((b.x + r - GX0) / CELL));
      const j0 = Math.max(0, Math.floor((b.z - r - GZ0) / CELL)), j1 = Math.min(GH - 1, Math.ceil((b.z + r - GZ0) / CELL));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const dx = GX0 + (i + 0.5) * CELL - b.x, dz = GZ0 + (j + 0.5) * CELL - b.z;
        if (Math.abs(dx * b.c - dz * b.s) < b.hx + BODY_R && Math.abs(dx * b.s + dz * b.c) < b.hz + BODY_R) open[j * GW + i] = 0;
      }
    }
    // Only ground that can be reached from the kitchen counts
    const start = this.world.nav.snap(open, this.server.x, Math.min(this.queue[0].z, top - 0.3), 4);
    if (start < 0) return;
    const stack = this.world.nav.cells;
    let n = 0;
    stack[n++] = start; open[start] = 2;
    while (n > 0) {
      const c = stack[--n], i = c % GW, j = (c / GW) | 0;
      if (i > 0 && open[c - 1] === 1) { open[c - 1] = 2; stack[n++] = c - 1; }
      if (i < GW - 1 && open[c + 1] === 1) { open[c + 1] = 2; stack[n++] = c + 1; }
      if (j > 0 && open[c - GW] === 1) { open[c - GW] = 2; stack[n++] = c - GW; }
      if (j < GH - 1 && open[c + GW] === 1) { open[c + GW] = 2; stack[n++] = c + GW; }
    }
    for (let c = 0; c < GN; c++) open[c] = open[c] === 2 ? 1 : 0;
  }

  reachable(x, z, r = 0.45) { return this.world.nav.snap(this.open, x, z, r) >= 0; }

  /** Would somebody standing here be in something solid? */
  hit(x, z, r = 0.06) {
    for (const b of this.solids) {
      if (b.gone) continue;
      const dx = x - b.x, dz = z - b.z;
      if (Math.abs(dx * b.c - dz * b.s) < b.hx + r && Math.abs(dx * b.s + dz * b.c) < b.hz + r) return true;
    }
    return false;
  }

  _free(x, z, yaw, r = 1.4) {
    if (!this.hit(x, z, 0.2) && this.reachable(x, z, 0.3)) return this._spot({ x, z }, yaw);
    const c = this.world.nav.snap(this.open, x, z, r);
    return c < 0 ? null : this._spot({ x: cellX(c), z: cellZ(c) }, yaw);
  }

  _spots() {
    const G = this.grill;
    // along the rope, facing the road
    this.rope = [];
    const x0 = Math.min(this.ropeA.x, this.ropeB.x), x1 = Math.max(this.ropeA.x, this.ropeB.x);
    for (let x = Math.max(x0, -12) + 0.6; x <= Math.min(x1, 12) - 0.6; x += 1.15) {
      const z = this.ropeZ - 0.52;
      if (this.reachable(x, z, 0.2)) this.rope.push(this._spot({ x, z }, 0));
    }
    // a place to stand and talk to the cook, off the left end of the grill, clear of his side table
    this.visit = [this._free(G.x + 1.75, this.cook.z + 0.15, -Math.PI / 2 - 0.2), this._free(G.x + 1.6, G.z + 1.15, Math.PI * 0.8)].filter(Boolean);
    // drinks are handed over the cooler
    this.drink = this._free(this.cooler.x, this.cooler.z + this.cooler.hz + 0.27, Math.PI);
    this.drinkWait = this._free(this.cooler.x - 0.95, this.cooler.z + 0.95, Math.PI);
    // where the helper meets the cook, puts the platter down, and fetches stock from the nearest coach
    this.meet = this._free(this.cook.x - 0.92, this.cook.z - 0.22, Math.PI / 2, 0.6) || this.helper;
    this.drop = this._free(this.serving.x + 0.80, this.server.z, -0.35, 0.6) || this.helper;
    this.chop = this._free(this.prep.x - 0.28, this.helper.z, 0, 0.5) || this.helper; // in front of the board
    this.left = this._free(this.shelfL.x, this.cook.z - 0.36, 0, 0.6) || this.meet;
    this.coachDoor = null;
    let bd = 1e9;
    for (const k of this.camp.coaches || []) {
      const cx = this.X(k.pos[0], k.pos[2]), cz = this.Z(k.pos[0], k.pos[2]);
      const p = this._free(cx + 1.1, cz + 1.75, Math.PI, 1.6);
      if (!p) continue;
      const d = hyp(p.x - this.helper.x, p.z - this.helper.z);
      if (d < bd) { bd = d; this.coachDoor = p; p.yaw = Math.PI; }
    }
    if (!this.coachDoor) this.coachDoor = this._free(this.helper.x, this.helper.z - 2.4, Math.PI, 2.5) || this.helper;
    this.binSpot = this._free(this.bin.x + 0.1, this.bin.z - 0.62, 0, 0.9) || this._free(this.bin.x, this.bin.z, 0);
    for (const s of this.seats) {
      s.ok = this.reachable(s.ax, s.az, 0.3);
      if (!s.ok && s.kind === "bench") {
        // blocked from behind (another table, a mast): climb in from the end of the bench
        for (const d of [0.75, -0.75, 1.1, -1.1]) {
          const x = s.x + Math.cos(s.yaw) * d, z = s.z - Math.sin(s.yaw) * d;
          if (this.reachable(x, z, 0.12)) { s.ax = x; s.az = z; s.ok = true; break; }
        }
      }
    }
    // clear ground for children and the dog
    this.play = this.kids.map((k) => this._free(k.x, k.z, 0, 2.2)).filter(Boolean);
    this.dogHome = this._free(this.dog.x, this.dog.z, 0, 2.5) || this.play[0] || null;
    this.beg = this._free(G.x + 1.2, this.cook.z - 0.35, -Math.PI / 2, 1.2);
    // the end of the serving table where the platter stands, within reach of a dog on its hind legs
    this.steal = this._free(this.serving.x + 1.32, this.serving.z + 0.1, -Math.PI / 2, 0.7);
    // where people stand when they have to keep away: behind the kitchen and at both ends
    this.back = [];
    for (const [x, z] of [[-6.5, 6.6], [-4.6, 6.4], [-2.6, 6.2], [2.8, 6.3], [4.4, 6.3], [6.2, 6.4], [-11.5, 7.6], [-12.4, 9.2], [9.6, 7.0], [11.0, 8.4], [-9.6, 6.6], [8.4, 5.9], [12.2, 6.9], [-13.4, 7.0], [1.0, 6.0], [-0.6, 6.1]]) {
      const p = this._free(x, z, 0, 1.5);
      if (p) this.back.push(p);
    }
  }

  free() {
    for (const v of Object.values(this)) for (const s of Array.isArray(v) ? v : [v]) if (s && typeof s === "object" && "by" in s) s.by = -1;
  }

  /** Something was knocked out of place: people walk round where it was no longer, and never sit on it again. */
  lose(itemIndex) {
    if (this.lost[itemIndex]) return false;
    this.lost[itemIndex] = true;
    for (const b of this.solids) if (b.item === itemIndex || (b.item === -2 && itemIndex === this.grill.item?.index)) b.gone = true;
    for (const s of this.seats) if (s.item === itemIndex) s.ok = false;
    return true;
  }
}

// ---------------------------------------------------------------- pooled records
class Person {
  constructor(i) {
    this.i = i;
    this.active = false;
    this.h = -1;                       // cast handle
    this.role = R_GUEST;
    this.seed = 0;
    this.scale = 1;
    this.x = 0; this.y = 0; this.z = 0; this.yaw = 0; this.yawTo = 0;
    this.speed = 0; this.gait = 0; this.time = 0;
    this.job = D_IDLE; this.step = 0; this.t = 0; this.jobT = 0; this.k = 0; this.n = 0;
    this.after = D_IDLE;
    this.over = O_NONE; this.overT = 0; this.overStep = 0; this.overAct = 0; this.overDelay = 0; this.wantOver = O_NONE;
    // walking
    this.nav = 0; this.gx = 0; this.gz = 0; this.gs = 1.1; this.navT = 0; this.tries = 0; this.arrived = false; this.pathN = 0; this.yieldT = 0; this.lx = 0; this.lz = 0;
    this.path = new Float32Array(16);
    // places and things held for this person
    this.seat = -1; this.spot = null; this.q = -1; this.plate = -1; this.can = -1; this.tool = -1; this.food = -1;
    this.sitting = 0; this.sit = 0;    // wanted, and how far down (0..1)
    this.hunger = 0; this.thirst = 0; this.sips = 0; this.bites = 0; this.chew = 0; this.helpings = 0;
    this.parent = -1;
    this.talk = -1; this.talkT = 0; this.speaks = false; this.speakT = 0;
    // eyes
    this.gaze = false; this.zx = 0; this.zy = 0; this.zz = 0;
    this.passLook = false; this.passDelay = 0; this.passCheer = 0; this.onCar = false; this.rank = 0; this.u = 0;
    this.busy = false; this.mid = false; this.free = false; this.chatty = false; this.handsFull = false; this.lowTool = false; this.phone = false;
    this.turnSide = 0; this.laugh = 0; this.cheering = false; this.shrug = 0; this.sat = false; this.again = false; this.back = 0; this.held = false; this.reach = 0; this.fetch = 0;
    this.canDown = false; this.sipT = 0; this.offer = -1; this.bit = false; this.tried = 0; this.pl = null; this.parked = false; this.hang = 0; this.dashT = 0; this.dashing = false; this.tx = 0; this.ty = 0; this.tz = 0; this.slot = -1; this.from = -1;
    this.toolYaw = 0; this.toolPitch = 0.6; this.toolNew = true; this.phoneT = -1;
    // body
    this.cur = new Float32Array(NPOSE); this.tgt = new Float32Array(NPOSE); this.out = new Float32Array(NPOSE);
    this.rate = 7;
    // hands: spring-driven targets in body space, solved into arm angles
    this.hr = new Float32Array(9); this.hl = new Float32Array(9); // x,y,z, vx,vy,vz, target x,y,z
    this.useR = 0; this.useL = 0; this.wR = 0; this.wL = 0; this.fR = 12; this.fL = 12;
    this.tip = new Float32Array(9); this.useTip = 0; this.useTipOld = 0;
    this.handR = new Float32Array(3); this.handL = new Float32Array(3); // camp-local hand positions of this frame
    this.fk = new Float32Array(12);    // torso rotation (row major 3x3) and origin
  }
}

/** What a person starts with: everything that is a plain value, so nothing of the last camp is left in a borrowed one. */
const BLANK = Object.fromEntries(Object.entries(new Person(0)).filter(([k, v]) => k !== "i" && !ArrayBuffer.isView(v)));

class Thing {
  constructor(kind, slot) {
    this.kind = kind; this.slot = slot; this.joint = -1; // of the dog
    this.on = false;
    this.hold = H_NONE; this.ref = -1;
    this.ox = 0; this.oy = 0; this.oz = 0; this.oyaw = 0; this.opitch = 0; this.oroll = 0;
    this.x = 0; this.y = 0; this.z = 0; this.yaw = 0; this.pitch = 0; this.roll = 0;
    this.fx = 0; this.fy = 0; this.fz = 0; this.u = 1; this.du = 5; this.arc = 0;
    this.vx = 0; this.vy = 0; this.vz = 0; this.wx = 0; this.wz = 0; this.rest = 0; this.life = 0; this.floor = 0;
    this.sx = 1; this.sy = 1; this.sz = 1;
    this.r = 1; this.g = 1; this.b = 1;
    // food: how far each side is cooked, which one is down, the bun and side that go with a plate
    this.a = 0; this.c = 0; this.down = 0; this.k = 0;
    this.bunB = -1; this.bunT = -1; this.item = -1; this.dish = -1; this.sauce = -1; this.left = 1;
    this.fresh = false;
  }
}

export class CampLife {
  constructor({ THREE, scene = null, ambience = null, layout = null, track = null, effects = null, crowdLife = null, applyWorldAtmosphere = null, seed = 0xC00C } = {}) {
    this._T = THREE;
    this._wake = 1; // share of the distances above that the detail step uses
    this._amb = ambience;
    this._effects = effects;
    this._crowd = crowdLife;
    this._wet = WORLD_ATMO?.uWetness || { value: 0 }; this._shaded = false;
    this._track = track;
    this._seed0 = (seed >>> 0) || 0xC00C;
    this._rs = this._seed0;
    this._epoch = 0;
    this._stats = {
      live: -1, style: "", people: 0, queue: 0, eating: 0, served: 0, cooked: 0, burnt: 0, flips: 0, trips: 0, thefts: 0, seconds: 0, passes: 0,
      alarm: 0, wrecked: 0, lidOpen: 0, unattended: 0, stuck: 0, drawCalls: 0, starts: 0,
    };
    this.emitters = [{ active: false, kind: "grill", x: 0, y: 0, z: 0, level: 0 }];
    this._sites = [];
    this._live = null;
    this._enabled = !!THREE;
    this._root = null;
    if (!this._enabled) return;
    const T = THREE;

    // ---------------------------------------------------------- the one mesh
    const { geo, first, slots } = buildThingGeometry(T);
    this._data = new Float32Array(slots * 16);
    this._tex = new T.DataTexture(this._data, 4, slots, T.RGBAFormat, T.FloatType);
    this._tex.minFilter = this._tex.magFilter = T.NearestFilter;
    this._tex.generateMipmaps = false;
    this._tex.needsUpdate = true;
    const texUniform = { value: this._tex };
    const lamp = this._lamp = { value: new T.Vector4(0, 0, 0, 0) };
    this._mat = new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.62, metalness: 0.08, vertexColors: true, side: T.DoubleSide });
    this._mat.customProgramCacheKey = () => "ApexCampThings2026_v2";
    this._mat.onBeforeCompile = (shader) => {
      patchThingShader(shader, texUniform);
      if (typeof applyWorldAtmosphere === "function") {
        applyWorldAtmosphere(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0 });
      }
      lanternLight(shader, lamp);
    };
    this._lightPeople(crowdLife, lamp);
    this._mesh = new T.Mesh(geo, this._mat);
    this._mesh.name = "Camp life things";
    // The vertex shader puts every piece in its place, so the bounds are the running camp, set in _open()
    geo.boundingSphere = new T.Sphere(new T.Vector3(), 40);
    this._mesh.castShadow = false;
    this._mesh.userData.skipShadowCast = true;
    this._mesh.receiveShadow = true;
    this._mesh.userData.dynamicTransform = true;
    this._mesh.visible = false;
    fineThings.want(THING_COUNT, this._takeFine = (a) => { // better shapes of the same things, once they are built
      const g = new T.BufferGeometry(), old = this._mesh.geometry;
      for (const [name, array, size, unit] of [["position", a.P, 3], ["normal", a.N, 4, true], ["color", a.C, 4, true], ["aPic", a.Q, 4, true], ["aLook", a.L, 4, true], ["aSlot", a.S, 1]]) g.setAttribute(name, new T.BufferAttribute(array, size, !!unit));
      g.setIndex(new T.BufferAttribute(a.I, 1)); g.boundingSphere = old.boundingSphere;
      this._mesh.geometry = g; old.dispose();
    });
    this._root = new T.Group();
    this._root.name = "Camp life";
    this._root.userData.dynamicTransform = true;
    this._root.add(this._mesh);

    // ---------------------------------------------------------- pools and scratch
    this._people = Array.from({ length: MAX_PEOPLE }, (_, i) => new Person(i));
    this._things = [];
    this._pool = [];
    for (let k = 0; k < N_KINDS; k++) {
      const list = [];
      for (let c = 0; c < THING_COUNT[k]; c++) { const th = new Thing(k, first[k] + c); th.i = this._things.length; th.joint = DOG_KINDS.has(k) ? DOG_KINDS.get(k) + c : -1; this._things.push(th); list.push(th); }
      this._pool.push(list);
    }
    const lin = (hex) => { const c = new T.Color(hex); return [c.r, c.g, c.b]; };
    this._foodRgb = FOOD_COLOR.map((c) => (c ? new Float32Array(c.flatMap(lin)) : null));
    this._paint = {
      white: lin(0xffffff), red: lin(0xb8241c), mustard: lin(0xd8a01c), ketchup: lin(0xa81c14), tomato: lin(0xc2321f), onion: lin(0xe6d6b8), pepper: lin(0x3f8a34),
      cans: [lin(0xb8241c), lin(0x2a6db0), lin(0x2f8a4a), lin(0xd8dde2), lin(0xe08a1c)], fur: [lin(0xa8733f), lin(0x2e2520), lin(0xd9c39a), lin(0x7a5230)],
      ball: [lin(0xe8542a), lin(0xf2c230), lin(0x2a8bd8)],
    };
    this._p3 = new T.Vector3();
    this._hand = new Float32Array(12);
    this._v = new Float32Array(3);
    this._pt = new Float32Array(6);
    this._nav = new Nav();
    this._pairT = 0;
    this._camX = 1e9; this._camZ = 1e9; this._camVx = 0; this._camVz = 0;
    this._points = 0;

    // ---------------------------------------------------------- the camps of this circuit
    const ud = ambience?.userData || {};
    const sites = layout?.raceDaySites || ud.raceDaySites;
    const world = {
      ground: ud.sampleGroundHeight || layout?.sampleGroundHeight || (() => 0),
      items: null,
      colliders: layout?.worldColliders || ud.worldColliders || [],
      nav: this._nav,
    };
    this._world = world;
    world.items = layout?.items || ud.items || ud.layout?.items || itemsFrom(world.colliders, track?.S | 0);
    for (let i = 0; i < (sites?.rvCamps?.length || 0); i++) {
      try { this._sites.push(new Site(i, sites.rvCamps[i], world)); } catch (err) { console.warn("[camp-life] camp", i, "skipped:", err); }
    }
    this._road();

    // ---------------------------------------------------------- state of the one live camp
    this.K = this._newKitchen();
    this._dog = {
      on: false, x: 0, z: 0, y: 0, yaw: 0, speed: 0, gait: 0, mode: 0, t: 0, dur: 5, sit: 0, lie: 0, wag: 0, wagA: 0.2, head: 0, nod: 0, up: 0, chew: 0, food: -1, thefts: 0,
      cd: 60, path: new Float32Array(16), n: 0, k: 0, walk: false, pace: 1, pick: -1, bark: 0, color: 0, who: -1, scale: 1, body: -1, headT: -1, tail: -1, legs: new Int16Array(12), lookX: 0, lookZ: 0, look: false,
    };
    this._ballS = { th: -1, st: 0, from: -1, to: -1, t: 0, T: 1, miss: false };
    this._pass = { on: false, no: 0, t: 0, idle: 99, row: 0, x: 0, y: 0, z: 0, gap: 0 };
    this._alarm = { level: 0, x: 0, z: 0, y: 0, t: 0, until: 0, dist: 0, sober: 0, held: false };
    this._heat = null;
    this._joyAge = 0; this._joyNo = 0;
    this._hurt = 0; // 1 somebody nearby is badly hurt, 2 somebody has died: no music and no joy until it is over
    this._threat = { on: false, t: 9, x: 0, z: 0, dx: 0, dz: 1, v: 0, safe: 9 };
    this._cars = Array.from({ length: 6 }, () => ({ on: false, x: 0, z: 0, ox: NaN, oz: NaN, vx: 0, vz: 0, wx: 0, wz: 0, y: 0, speed: 0, ds: 0 }));
    this._time = 0; this._frame = 0; this._farT = 0; this._joy = 0; this._navNext = 0; this._caution = false; this._ax = 0; this._ay = 0; this._az = 0; this._smokeT = 0;
    this._latPrev = NaN; this._latRate = 0; this._latS = 0;

    if (scene && typeof scene.add === "function") scene.add(this._root);
  }

  // ================================================================ public API
  get root() { return this._root; }
  get stats() { return this._stats; }
  get liveCamp() { return this._live ? this._live.index : -1; }
  setEffects(effects) { this._effects = effects || null; }

  /** Show the mesh for a moment behind the splash so its program and buffers reach the graphics card early. */
  setPrewarm(on, pos = null) {
    if (!this._enabled) return;
    if (on) {
      this._warmUp();
      const d = this._data, s = 0.02;
      d.fill(0);
      d[0] = d[5] = d[10] = s; d[12] = d[13] = d[14] = d[15] = 1;
      if (pos && Number.isFinite(pos.x)) this._root.position.copy(pos);
      this._root.updateMatrix(); this._root.updateMatrixWorld(true);
      this._tex.needsUpdate = true;
      this._mesh.visible = true;
    } else {
      this._data.fill(0);
      this._tex.needsUpdate = true;
      this._mesh.visible = !!this._live;
      if (this._live) this._place(this._live);
    }
  }

  update(dtSec, ctx) {
    if (!this._enabled || !this._sites.length) return;
    let dt = Number.isFinite(dtSec) ? dtSec : 0;
    if (dt < 0) dt = 0; else if (dt > 0.1) dt = 0.1;
    if ((ctx && ctx.paused) || dt <= 0) return;
    this._time += dt;
    this._frame++;
    this._choose(ctx, dt);
    const S = this._live;
    if (!S) return;
    this._stats.seconds += dt;
    this._readCars(ctx, dt);
    this._watchCars(dt);
    this._watchDanger(dt);
    this._stepAlarm(dt);
    this._shade(S);
    this._stepFood(dt);
    this._stepTalk(dt);
    this._routes();
    const P = this._people;
    for (let i = 0; i < MAX_PEOPLE; i++) if (P[i].active) this._stepPerson(P[i], dt);
    this._stepBall(dt);
    this._stepDog(dt);
    this._stepThings(dt);
    this._stepSmoke(dt);
    this._count();
  }

  notify(kind, data = null) {
    if (!this._enabled || typeof kind !== "string") return;
    const p = data && data.pos;
    const S = this._live;
    switch (kind) {
      case "crash": {
        if (!p) break;
        const sev = Number.isFinite(data.severity) ? data.severity : 0.5;
        this._raise(p, data.devastating || data.level === 3 ? 3 : data.level === 2 || sev >= 0.72 ? 2 : sev >= 0.28 ? 1 : 0, 0);
        break;
      }
      case "wreck": if (p) this._raise(p, (data.level | 0) >= 3 || data.fire || data.overturned ? 3 : (data.level | 0) >= 2 ? 2 : 1, 12); break;
      case "fire": if (p) this._raise(p, 3, Math.min(30, data.durationSec || 20), true); break;
      case "vehicle_run_over": if (p) this._raise(p, 2, 6); break;
      case "somebody_hurt":
        if (p) this._raise(p, 3, 60);
        this._hurt = data && data.dead ? 2 : 1; this._joy = 0; this._alarm.held = this._alarm.level > 0; this._alarm.sober = Math.max(this._alarm.sober, 240);
        break;
      case "hurt_over":
        if (this._hurt === 1) { this._hurt = 0; this._alarm.held = false; this._alarm.until = Math.min(this._alarm.until, this._alarm.t + 12); }
        break;
      case "driver_ok":
        if (this._hurt || this._heat) break;
        // The driver is out and waving: relief, applause, and life comes back
        if (S && this._alarm.level) { this._joy = 6; this._joyAge = 0; this._joyNo++; this._alarm.until = Math.min(this._alarm.until, this._alarm.t + 5); this._alarm.level = Math.min(this._alarm.level, 2); this._alarm.held = false; }
        break;
      case "scene_clear": if (this._hurt) break; this._alarm.held = false; this._alarm.until = Math.min(this._alarm.until, this._alarm.t + 3); break;
      case "checkered": case "overtake": case "lead_change":
        if (!this._alarm.level && !this._caution && !this._hurt && (kind === "checkered" || this._joy < 2)) {
          this._joy = kind === "checkered" ? 9 : 2.6; this._joyAge = 0; this._joyNo++;
        }
        break;
      case "caution": this._caution = !!(data && data.on); break;
      case "object_moved": if (data) this.objectMoved(data.id, p); break;
      default: break;
    }
  }

  /** A collider of the world has been knocked out of place. Furniture of a camp stays lost until reset. */
  objectMoved(id, pos = null) {
    if (!id) return;
    for (const S of this._sites) for (let it_ = 0, it; (it = S.items[it_]); it_++) {
      if (it.colliderId !== id || !S.lose(it.index)) continue;
      if (it.tag === "camp_flagpole" || it.tag === "rope_post") continue;
      this._wreckSite(S, S.X(it.pos[0], it.pos[2]), S.Z(it.pos[0], it.pos[2]), it);
    }
  }

  reset() {
    if (!this._enabled) return;
    if (this._live) this._retire(true);
    for (let S_ = 0, S; (S = this._sites[S_]); S_++) {
      if (S.wrecked) { S.wrecked = false; for (const b of S.solids) b.gone = false; S.lost = {}; S._grid(); S._spots(); }
    }
    this._epoch++;
    this._alarm.level = 0; this._alarm.sober = 0; this._alarm.held = false; this._threat.on = false; this._pass.on = false; this._pass.row = 0; this._pass.idle = 99;
    this._joy = 0; this._hurt = 0; this._caution = false; this._latPrev = NaN; this._farT = 0;
    this._heat = null; this._joyAge = this._joyNo = 0;
    this._stats.alarm = 0; this._stats.wrecked = 0;
  }

  dispose() {
    if (!this._enabled) return;
    if (this._live) this._retire(true);
    if (this._root.parent) this._root.parent.remove(this._root);
    fineThings.forget(this._takeFine);
    this._mesh.geometry.dispose();
    this._mat.dispose();
    this._tex.dispose();
  }

  _rand() {
    let t = (this._rs = (this._rs + 0x6D2B79F5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** 'low' | 'medium' | 'high': how near the camera must be before a camp comes to life. Until then its people stand there. */
  setDetail(level) { this._wake = level === "low" ? 0.55 : level === "medium" ? 0.8 : 1; }

  // ================================================================ which camp is live
  _choose(ctx, dt) {
    const cam = ctx && ctx.camPos;
    if (!cam || !Number.isFinite(cam.x)) return;
    // where the camera is going, whichever way it looks: a camp that has been passed makes room for the next one early
    const mx = cam.x - this._camX, mz = cam.z - this._camZ, cut = !(mx * mx + mz * mz < 100), e = Math.min(1, dt * 4);
    if (cut) { this._camVx = this._camVz = 0; } else if (dt > 0) { this._camVx += (mx / dt - this._camVx) * e; this._camVz += (mz / dt - this._camVz) * e; }
    this._camX = cam.x; this._camZ = cam.z;
    let best = null, bd = 1e9, far = 0, L = this._live, ld = 0;
    for (let i = 0; i < this._sites.length; i++) {
      // A high aerial camera may sit directly above the camp. Only borrow
      // people and turn on the lantern when the camera is close in 3D.
      const S = this._sites[i], x = S.px - cam.x, z = S.pz - cam.z;
      const y = Number.isFinite(cam.y) ? S.py - cam.y : 0;
      const d = Math.sqrt(x * x + y * y + z * z);
      const passed = d > 25 && x * this._camVx + z * this._camVz < -6 * d;
      const score = passed ? d + 80 : d;
      if (S === L) { ld = d; far = score; }
      if (score < bd) { bd = score; best = S; }
    }
    if (L) {
      this._farT = ld > RETIRE_R * this._wake ? this._farT + dt : 0;
      const other = best !== L && bd < START_R * this._wake && far > 90 && bd < far * 0.75;
      if (this._farT > RETIRE_SEC || ld > RETIRE_R * 2 * this._wake || other) this._retire(true);
      else return;
    }
    if (best && bd < START_R * this._wake) this._open(best);
  }

  /**
   * A few seconds of cookout with nobody there, behind the loading screen: the first real camp would otherwise pay
   * for compiling all of this while the car is on its way to it.
   */
  _warmUp() {
    if (this._warm || this._live || !this._sites.length) return;
    this._warm = true;
    const crowd = this._crowd, effects = this._effects, amb = this._amb, S = this._sites[0], at = new Map(), T = this._T;
    let n = 0;
    const put = (h, x, z) => { const p = at.get(h); if (p) { p[0] = x; p[1] = z; } return !!p; };
    this._crowd = {
      castClaim: (role, x, y, z) => { at.set(++n, [x, z]); return n; }, castWalk: put, castStop() {}, castYaw() {}, castPose() {}, castRelease() {},
      castBusy: () => false, castScared: () => false, castHand: () => false,
      castPos: (h, out) => { const p = at.get(h); if (p) out.set(p[0], S.py, p[1]); return !!p; },
    };
    this._effects = null; this._amb = null;
    const ctx = { timeSec: 0, carPos: new T.Vector3(0, -900, 0), carSpeed: 0, camPos: new T.Vector3(S.px, S.py + 3, S.pz) };
    try { for (let i = 0; i < 300; i++) this.update(0.1, ctx); } catch (err) { console.warn("[camp-life] warm-up:", err); }
    this.reset();
    this._crowd = crowd; this._effects = effects; this._amb = amb;
    this._epoch = 0; this._time = 0; this._frame = 0; this._camX = 1e9;
    for (const k in this._stats) if (typeof this._stats[k] === "number") this._stats[k] = k === "live" ? -1 : 0;
  }

  /** The people are drawn by CrowdLife: the ones in the live camp stand in its lantern light too. Before the first compile. */
  _lightPeople(crowd, lamp) {
    for (const m of (crowd && crowd.materials) || []) {
      const compile = m.onBeforeCompile, key = m.customProgramCacheKey;
      m.onBeforeCompile = function (shader, renderer) { compile?.call(this, shader, renderer); lanternLight(shader, lamp); };
      m.customProgramCacheKey = function () { return key.call(this) + "|camp"; };
    }
  }

  _place(S) {
    this._lamp.value.set(S.WX(0, 4), S.py, S.WZ(0, 4), 20);
    this._root.position.set(S.px, S.py, S.pz);
    this._root.rotation.y = S.yaw;
    this._root.updateMatrix();
    this._root.updateMatrixWorld(true);
  }

  _hideStaticPeople(S, hidden) {
    this._amb?.userData?.campPeople?.setHidden?.(S.index, hidden);
  }

  /** The kitchen opens in full swing: half the food is on the fire, some people eat and some wait. */
  _open(S) {
    const cl = this._crowd;
    if (!cl || typeof cl.castClaim !== "function") return;
    this._rs = (S.seed ^ Math.imul(this._epoch + 1, 0x9E3779B1) ^ this._seed0) >>> 0;
    this._live = S; S.live = true; S.free();
    this._farT = 0; this._navNext = 0; this._frame = 0; this._smokeT = 0; this._pairT = 0; this._threat.safe = 9;
    this._place(S);
    for (let th_ = 0, th; (th = this._things[th_]); th_++) this._clearThing(th);
    this._pass.on = false; this._pass.idle = 99; this._threat.on = false; this._latPrev = NaN; this._joy = 0;
    this._heat = null;
    this._alarm.level = 0; this._alarm.sober = 0; this._alarm.held = false;
    this._layKitchen(S);
    this._castPeople(S);
    if (!this._people[R_COOK].active) { this._retire(true); return; } // CrowdLife had nobody to lend
    this._setDog(S);
    this._hideStaticPeople(S, true);
    this._mesh.visible = true;
    this._stats.live = S.index; this._stats.style = S.style.name; this._stats.starts++;
    if (S.wrecked) this._standAround();
    this._stepThings(0);
  }

  _retire(now) {
    const S = this._live;
    if (!S) return;
    for (let a_ = 0, a; (a = this._people[a_]); a_++) { if (a.active) { this._crowd.castRelease?.(a.h, now); a.active = false; a.h = -1; } }
    this._crowd.castReleaseGroup?.(CAMP_GROUP + S.index, now);
    this._hideStaticPeople(S, false);
    for (let th_ = 0, th; (th = this._things[th_]); th_++) this._clearThing(th);
    this._dog.on = false; this._ballS.th = -1;
    S.live = false; S.free();
    this._live = null;
    this._lamp.value.w = 0;
    this._mesh.visible = false; this._shaded = false;
    this.emitters[0].active = false; this.emitters[0].level = 0;
    this._stats.live = -1; this._stats.people = 0; this._stats.queue = 0; this._stats.eating = 0; this._stats.drawCalls = 0;
  }

  _count() {
    const st = this._stats, K = this.K;
    let n = 0, q = 0, e = 0;
    for (let a_ = 0, a; (a = this._people[a_]); a_++) if (a.active) { n++; if (a.q >= 0) q++; if (a.job === D_EAT) e++; }
    st.people = n; st.queue = q; st.eating = e; st.alarm = this._alarm.level; st.wrecked = this._live.wrecked ? 1 : 0;
    st.lidOpen = K.lid; st.unattended = K.away; st.drawCalls = 1; st.passes = this._pass.no;
  }

  // ================================================================ cars on this stretch of road
  _road() {
    const t = this._track;
    const C = t?.center;
    if (!C || C.length < 8) return;
    let len = 0;
    for (let i = 0; i < C.length; i++) { const a = C[i], b = C[(i + 1) % C.length]; len += hyp(b[0] - a[0], b[2] - a[2]); }
    this._ds = len / C.length;
    for (let S_ = 0, S; (S = this._sites[S_]); S_++) {
      let idx = Number.isInteger(S.camp.idx) ? S.camp.idx : -1;
      if (idx < 0) {
        let bd = 1e18;
        for (let i = 0; i < C.length; i++) { const dx = C[i][0] - S.px, dz = C[i][2] - S.pz, d = dx * dx + dz * dz; if (d < bd) { bd = d; idx = i; } }
      }
      S.idx = idx;
      const a = C[idx], b = C[(idx + 1) % C.length];
      const tx = b[0] - a[0], tz = b[2] - a[2];
      S.side = tz * (S.px - a[0]) - tx * (S.pz - a[2]) >= 0 ? 1 : -1; // same sign convention as the track's side vector
      S.half = (t.width?.[idx] ?? 10) * 0.5;
    }
  }

  /** Nearest road sample to a world point within reach of the camp; -1 when the car is nowhere near. */
  _sample(S, wx, wz) {
    const C = this._track?.center;
    if (!C) return -1;
    const n = C.length, span = Math.min(n >> 1, Math.ceil(190 / this._ds));
    let best = -1, bd = 45 * 45;
    for (let k = -span; k <= span; k += 2) {
      const i = (((S.idx + k) % n) + n) % n, dx = C[i][0] - wx, dz = C[i][2] - wz, d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = k; }
    }
    return best === -1 && bd === 45 * 45 ? NaN : best;
  }

  _readCars(ctx, dt) {
    const S = this._live, cars = this._cars;
    for (let c_ = 0, c; (c = cars[c_]); c_++) { c.on = false; c.ox = c.x; c.oz = c.z; }
    let n = 0;
    if (ctx?.carPos && Number.isFinite(ctx.carPos.x)) n = this._addCar(S, cars[0], ctx.carPos, ctx.carSpeed || 0) ? 1 : 0;
    // the player's position across the road, and how fast it changes, tell early when the car is leaving it
    const me = cars[0];
    if (n && me.on && dt > 0) {
      const C = this._track.center, N = C.length, i = (((S.idx + me.k) % N) + N) % N, a = C[i], b = C[(i + 1) % N];
      const tx = b[0] - a[0], tz = b[2] - a[2], l = hyp(tx, tz) || 1;
      const lat = ((tz * (me.wx - a[0]) - tx * (me.wz - a[2])) / l) * S.side;
      const rate = (lat - this._latPrev) / dt;
      if (Number.isFinite(rate) && Math.abs(rate) < 90) this._latRate += (rate - this._latRate) * (1 - Math.exp(-9 * dt)); else this._latRate = 0;
      this._latPrev = lat; this._latS = me.k * this._ds;
    } else { this._latPrev = NaN; this._latRate = 0; }
    const R = ctx && Array.isArray(ctx.rivals) ? ctx.rivals : null;
    if (R) for (let i = 0; i < R.length && n + 1 < cars.length; i++) if (R[i]?.pos && this._addCar(S, cars[n + 1], R[i].pos, R[i].speed || 0)) n++;
    this._carWays(dt);
  }

  /** Which way each car is really going, in the camp's own frame. */
  _carWays(dt) {
    if (!(dt > 0)) return;
    const f = 1 - Math.exp(-20 * dt);
    for (let c_ = 0, c; (c = this._cars[c_]); c_++) {
      const vx = (c.x - c.ox) / dt, vz = (c.z - c.oz) / dt;
      if (!c.on || !(vx * vx + vz * vz < 110 * 110)) { c.vx = c.vz = 0; if (!c.on) c.x = c.z = NaN; continue; }
      const k = c.vx || c.vz ? f : 1;
      c.vx += (vx - c.vx) * k; c.vz += (vz - c.vz) * k;
    }
  }

  _addCar(S, c, pos, speed) {
    const dx = pos.x - S.px, dz = pos.z - S.pz;
    if (dx * dx + dz * dz > 210 * 210) return false;
    const k = this._sample(S, pos.x, pos.z);
    if (!Number.isFinite(k)) return false;
    c.on = true; c.k = k; c.wx = pos.x; c.wz = pos.z; c.y = (pos.y || 0) - S.py;
    c.x = S.X(pos.x, pos.z); c.z = S.Z(pos.x, pos.z);
    c.speed = Math.abs(speed); c.ds = -k * this._ds; // metres still to go before it is level with the camp
    return true;
  }

  _seen(S, k) {
    const sight = S.camp.sight;
    if (!sight || !sight.length) return true;
    const j = Math.round((k + 48) / 4);
    return j < 0 || j >= sight.length ? Math.abs(k * this._ds) < 170 && (j < 0 ? sight[0] : sight[sight.length - 1]) > 0 : sight[j] > 0;
  }

  /** The watch-the-race rule: usually, not always. One roll of the dice per person and passing car. */
  _watchCars(dt) {
    const S = this._live, W = this._pass;
    let near = null, bd = 1e9;
    for (let c_ = 0, c; (c = this._cars[c_]); c_++) {
      if (!c.on || c.speed < 16) continue;
      const reach = clamp(2.5 * c.speed, 40, 140);
      if (c.ds > reach || c.ds < -1.5 * c.speed) continue;
      if (!this._seen(S, c.k) && Math.abs(c.ds) > 25) continue;
      const w = c.ds > 0 ? c.ds : -c.ds * 1.6;
      if (w < bd) { bd = w; near = c; }
    }
    if (near) {
      if (!W.on) {
        W.on = true; W.t = 0;
        W.row = W.idle < 8 ? W.row + 1 : 0;
        if (W.idle > 1.2) this._rollPass(S);
      }
      W.t += dt; W.idle = 0; W.gap = near.ds;
      W.x = near.x; W.y = near.y + 0.6; W.z = near.z;
      if (W.t > 9) { W.t = 0.7; this._rollPass(S); } // a long train of cars: somebody else looks up
    } else {
      W.on = false;
      W.idle += dt;
    }
  }

  _share(a) {
    if (a.over) return 1;
    switch (a.role) {
      case R_COOK: return LOOK_COOK;
      case R_HELPER: return LOOK_HELPER;
      case R_SERVER: return LOOK_SERVER;
      case R_HOST: return LOOK_HOST;
      default: break;
    }
    if (a.job === D_ROPE || a.job === D_CHAIR) return LOOK_ROPE;
    if (a.job === D_QUEUE) return LOOK_QUEUE;
    if (a.job === D_EAT) return LOOK_EAT;
    if (a.job === D_BALL || a.job === D_CHASE || a.job === D_PET) return LOOK_PLAY;
    return LOOK_OTHER;
  }

  _rollPass(S) {
    const W = this._pass, P = this._people;
    W.no++;
    let n = 0, look = 0;
    for (let a_ = 0, a; (a = P[a_]); a_++) {
      if (!a.active) continue;
      n++;
      a.u = hash01(a.seed, W.no);
      a.rank = a.u / this._share(a);
      a.passLook = a.rank < 1;
      a.passDelay = 0.6 * hash01(a.seed + 17, W.no);
      const c = hash01(a.seed + 31, W.no);
      const quiet = this._caution || this._hurt > 0 || this._alarm.sober > 0;
      a.passCheer = quiet ? 0 : c < (W.row >= 4 ? 0.15 : 0.3) ? 1 + ((hash01(a.seed + 47, W.no) * 5) | 0) : 0;
      if (a.passLook) look++;
    }
    // Keep the crowd honest in small numbers too: never nobody, never everybody
    const lo = Math.ceil(LOOK_MIN * n), hi = Math.max(lo, Math.floor(LOOK_MAX * n));
    while (look < lo || look > hi) {
      const want = look < lo;
      let pick = null;
      for (let a_ = 0, a; (a = P[a_]); a_++) {
        if (!a.active || a.passLook === want) continue;
        if (!pick || (want ? a.rank < pick.rank : a.rank > pick.rank)) pick = a;
      }
      if (!pick) break;
      pick.passLook = want;
      look += want ? 1 : -1;
    }
  }

  // ================================================================ kitchen state
  _newKitchen() {
    return {
      style: STYLES[0],
      lid: 0, lidTo: 0, lidBy: 0, lidT: 0, lidThing: -1, away: 0, puff: 0,
      grate: new Int16Array(MAX_SLOTS).fill(-1),
      raw: new Int16Array(RAW_N).fill(-1), rawTray: -1, rawHome: true, rawBy: -1,
      plat: [
        { th: -1, at: 0, items: new Int16Array(PLATTER_N).fill(-1), n: 0 },
        { th: -1, at: 0, items: new Int16Array(PLATTER_N).fill(-1), n: 0 },
      ],
      call: false, callT: 0,           // the cook has a full platter and wants the helper
      buns: new Int16Array(BUN_N).fill(-1), bunN: 0, bunTray: -1, bunHome: true,
      plates: STACK_N, stack: -1, salad: 1, bowl: -1, cans: 18,
      handing: -1, handTo: -1,         // plate held out by the server, and to whom
      canFor: -1,                      // person the host is serving
      crate: -1, crateX: 0, crateZ: 0, puffT: 0, flare: 0, flareT: 4,
      sx: 0, sy: 0, sz: 0, rx: 0, ry: 0, rz: 0, px: 0, py: 0, pz: 0, bx: 0, by: 0, bz: 0, ux: 0, uy: 0, uz: 0, tx: 0, ty: 0, tz: 0, cx: 0, cy: 0, cz: 0, q0: 0, w0: 0, q1: 0, w1: 0, qy: 0,
      nOn: 0, nFlip: 0, nDone: 0, nFree: 0, nRaw: 0, eta: 99, want: 0,
      bottles: [-1, -1], knife: -1, chopped: -1, veg: [-1, -1, -1], chop: 0,
      tease: 0,
    };
  }

  _takeThing(kind) {
    const list = this._pool[kind];
    let th = null;
    for (let i = 0; i < list.length && !th; i++) if (!list[i].on) th = list[i];
    for (let i = 0; i < list.length && !th; i++) if (list[i].hold === H_FREE && list[i].rest) th = list[i]; // something left lying about
    if (!th) return -1;
    this._clearThing(th); th.on = true; th.fresh = true;
    return th.i;
  }

  _clearThing(th) {
    th.on = false; th.hold = H_NONE; th.ref = -1; th.u = 1; th.arc = 0; th.life = 0; th.rest = 0;
    th.ox = th.oy = th.oz = th.oyaw = th.opitch = th.oroll = 0;
    th.pitch = th.roll = 0;
    th.sx = th.sy = th.sz = 1; th.r = th.g = th.b = 1;
    th.a = th.c = th.k = 0; th.down = 0; th.left = 1;
    th.bunB = th.bunT = th.item = th.dish = th.sauce = -1;
  }

  _drop(i) { if (i >= 0) this._clearThing(this._things[i]); }

  _tint(i, c) { if (i < 0) return; const th = this._things[i]; th.r = c[0]; th.g = c[1]; th.b = c[2]; }

  /** Hand a thing over to a new holder; it travels there instead of jumping. */
  _give(i, hold, ref, ox = 0, oy = 0, oz = 0, oyaw = 0, sec = 0.2, arc = 0) {
    if (i < 0) return;
    const th = this._things[i];
    th.hold = hold; th.ref = ref;
    th.ox = ox; th.oy = oy; th.oz = oz; th.oyaw = oyaw; th.opitch = 0; th.oroll = 0;
    th.fx = th.x; th.fy = th.y; th.fz = th.z;
    if (th.fresh || sec <= 0) { th.u = 1; th.fresh = false; } else { th.u = 0; th.du = 1 / sec; }
    th.arc = arc;
  }

  /** Offsets of the eight places on a platter, tray or basket. */
  _cell(k, out) { out[0] = ((k % 4) - 1.5) * 0.098; out[2] = ((k >> 2) - 0.5) * 0.135; out[1] = 0.028; return out; }

  /** Rain: a big umbrella over the grill, and one through the middle of each picnic table. They fold away when it dries. */
  _shade(S) {
    const wet = !S.wrecked && this._wet.value > 0.3;
    if (wet === this._shaded) return;
    this._shaded = wet;
    if (!wet) { for (const th of this._pool[T_SHADE]) if (th.on) this._clearThing(th); return; }
    for (let k = 0; k < 1 + Math.min(2, S.tables.length); k++) {
      const p = k ? S.tables[k - 1] : S.grill, i = this._takeThing(T_SHADE), x = k ? p.x : p.x + 0.12, z = k ? p.z : p.z + (p.z > S.cook.z ? 1 : -1) * (p.hz + 0.16); // behind the fire
      this._tint(i, this._paint.cans[(S.index + (k ? 2 : 0)) % 5]);
      this._give(i, H_FIXED, -1, x, S.ground(x, z), z, S.index + k, 0);
    }
  }

  _layKitchen(S) {
    this._shaded = false;
    const K = this.K, G = S.grill, st = S.style;
    K.style = st;
    K.lid = st.restOpen ? 1 : 0; K.lidTo = K.lid; K.lidBy = -1; K.lidT = 0; K.away = 0; K.puff = 0;
    K.grate.fill(-1); K.raw.fill(-1); K.buns.fill(-1);
    for (let p_ = 0, p; (p = K.plat[p_]); p_++) { p.items.fill(-1); p.n = 0; p.th = -1; }
    K.call = false; K.callT = 0; K.rawHome = true; K.rawBy = -1; K.bunHome = true; K.handing = -1; K.handTo = -1; K.canFor = -1; K.crate = -1;
    K.plates = 9 + ((S.seed >>> 4) % 6); K.salad = 1; K.cans = 10 + ((S.seed >>> 7) % 8); K.chop = 0; K.tease = 25 + this._rand() * 50;
    if (S.wrecked) return; // nobody cooks in a wreck
    const L = S.shelfL, R = S.shelfR;
    K.sx = L.x; K.sz = L.z + 0.065; K.sy = L.y + SHELF_TOP;
    K.rx = R.x; K.rz = R.z; K.ry = R.y + SHELF_TOP;
    const left = this._takeThing(T_SHELF);
    this._things[left].sz = 1.35; // room for a can in front of the platter
    this._give(left, H_FIXED, -1, L.x, K.sy, L.z, L.yaw, 0);
    this._give(this._takeThing(T_SHELF), H_FIXED, -1, K.rx, K.ry, K.rz, R.yaw, 0);
    if (st.lidKind === T_LID_GAS) this._give(this._takeThing(T_GRIDDLE), H_FIXED, -1, G.x, G.y + st.grate - 0.008, G.z, G.yaw, 0);
    K.rawTray = this._takeThing(T_RAWTRAY);
    this._give(K.rawTray, H_FIXED, -1, K.rx, K.ry, K.rz, R.yaw, 0);
    this._fillRaw(6);
    K.lidThing = this._takeThing(st.lidKind);
    this._moveLid();
    // food on the fire, at different stages
    const on = Math.min(st.slots.length - 2, 4 + ((S.seed >>> 3) % 3));
    for (let k = 0; k < on; k++) {
      const i = this._newFood(k);
      if (i < 0) break;
      const th = this._things[i];
      const done = 0.15 + 0.3 * k + this._rand() * 0.25;
      if (done > 1) { th.a = 1; th.c = done - 1; th.down = 1; } else th.a = done;
      this._ontoGrate(i, k, 0);
    }
    // platters: one beside the cook, one on the serving table with a few portions left
    for (let p = 0; p < 2; p++) {
      const pl = K.plat[p];
      pl.th = this._takeThing(T_PLATTER);
      if (p === 0) { pl.at = 0; this._give(pl.th, H_FIXED, -1, K.sx, K.sy, K.sz, 0, 0); } else {
        pl.at = 3;
        this._platterSpot(S);
        this._give(pl.th, H_FIXED, -1, K.px, K.py, K.pz, S.serving.yaw, 0);
        const n = 2 + ((this._rand() * 3) | 0);
        for (let k = 0; k < n; k++) {
          const i = this._newFood(k + 3);
          if (i < 0) break;
          this._things[i].a = this._things[i].c = 1; this._colorFood(this._things[i]);
          this._ontoPlatter(i, pl, 0);
        }
      }
    }
    // serving table: sauces, meat, buns, salad, plates, between the cups and napkins that always stand there
    const V = S.serving, top = V.y + SERVE_TOP;
    this._on(V, -0.10, -0.02, this._v); K.bx = this._v[0]; K.bz = this._v[2]; K.by = top;
    K.bunTray = this._takeThing(T_BUNTRAY);
    this._give(K.bunTray, H_FIXED, -1, K.bx, K.by, K.bz, V.yaw, 0);
    K.bunN = 0; this._fillBuns(5 + ((this._rand() * 3) | 0));
    this._on(V, -0.44, 0.17, this._v); K.ux = this._v[0]; K.uz = this._v[2]; K.uy = top;
    K.bowl = this._takeThing(T_BOWL); this._give(K.bowl, H_FIXED, -1, K.ux, K.uy, K.uz, 0.4, 0);
    this._on(V, -0.60, -0.14, this._v); K.tx = this._v[0]; K.tz = this._v[2]; K.ty = top;
    K.stack = this._takeThing(T_STACK); this._give(K.stack, H_FIXED, -1, K.tx, K.ty, K.tz, 0, 0);
    for (let k = 0; k < 2; k++) {
      this._on(V, 0.28 + k * 0.075, -0.27, this._v);
      K.bottles[k] = this._takeThing(T_BOTTLE);
      this._tint(K.bottles[k], k ? this._paint.mustard : this._paint.ketchup);
      K["q" + k] = this._v[0]; K["w" + k] = this._v[2]; K.qy = top + 0.066;
      this._give(K.bottles[k], H_FIXED, -1, this._v[0], K.qy, this._v[2], 0, 0);
    }
    // prep table: what the helper is cutting, on the board that belongs to the table
    const Pz = S.prep, pt = Pz.y + PREP_TOP;
    this._on(Pz, -0.31, -0.08, this._v); K.cx = this._v[0]; K.cz = this._v[2]; K.cy = pt + 0.022;
    this._on(Pz, -0.15, 0.045, this._v);
    K.chopped = this._takeThing(T_CHOPPED);
    this._give(K.chopped, H_FIXED, -1, this._v[0], K.cy, this._v[2], 0.4, 0);
    this._heap(0);
    for (let k = 0; k < 3; k++) {
      this._on(Pz, -0.62 + (k % 2) * 0.07, -0.22 + k * 0.075, this._v);
      K.veg[k] = this._takeThing(T_VEG);
      this._tint(K.veg[k], k === 0 ? this._paint.tomato : k === 1 ? this._paint.onion : this._paint.pepper);
      this._give(K.veg[k], H_FIXED, -1, this._v[0], pt, this._v[2], k, 0);
    }
  }

  /** The heap on the board grows as he cuts. */
  _heap(g) { const th = this._things[this.K.chopped]; if (th) { th.sx = th.sz = 0.5 + 0.8 * g; th.sy = 0.6 + 0.8 * g; } }

  _platterSpot(S) {
    const K = this.K;
    this._on(S.serving, 0.35, -0.03, this._v);
    K.px = this._v[0]; K.pz = this._v[2]; K.py = S.serving.y + SERVE_TOP;
  }

  /** A point on a piece of furniture given in its own frame (x to the left of somebody facing the road). */
  _on(p, lx, lz, out) {
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
    out[0] = p.x + lx * c + lz * s; out[2] = p.z - lx * s + lz * c;
    return out;
  }

  // ---------------------------------------------------------------- food
  _newFood(k) {
    const st = this.K.style;
    const kind = hash01(this._live.seed + 5, k + this._stats.cooked) < st.share ? st.menu[0] : st.menu[1];
    let i = this._takeThing(kind);
    if (i < 0) i = this._takeThing(kind === st.menu[0] ? st.menu[1] : st.menu[0]);
    if (i >= 0) this._colorFood(this._things[i]);
    return i;
  }

  _colorFood(th) {
    const c = this._foodRgb[th.kind];
    if (!c) return;
    const v = th.down ? th.a : th.c; // the side one can see is the one that is up
    const k = v < 1 ? v : 1 + clamp((v - 1.25) / 0.7, 0, 1);
    const lo = k < 1 ? 0 : 3, f = k < 1 ? k : k - 1;
    th.k = k;
    th.r = c[lo] + (c[lo + 3] - c[lo]) * f; th.g = c[lo + 1] + (c[lo + 4] - c[lo + 1]) * f; th.b = c[lo + 2] + (c[lo + 5] - c[lo + 2]) * f;
  }

  _slotAt(s, out) {
    const G = this._live.grill, p = this.K.style.slots[s];
    this._on(G, p[0], p[1], out);
    out[1] = G.y + this.K.style.grate + 0.014;
    return out;
  }

  _ontoGrate(i, s, sec) {
    this.K.grate[s] = i;
    this._slotAt(s, this._v);
    const long = this._things[i].kind === T_SAUSAGE || this._things[i].kind === T_SKEWER || this._things[i].kind === T_CORN;
    this._give(i, H_FIXED, -1, this._v[0], this._v[1], this._v[2], this._live.grill.yaw + (long ? 0.12 * (hash01(i, s) - 0.5) : 0), sec);
  }

  _ontoPlatter(i, pl, sec) {
    for (let k = 0; k < PLATTER_N; k++) if (pl.items[k] < 0) {
      pl.items[k] = i; pl.n++;
      this._cell(k, this._v);
      this._give(i, H_THING, pl.th, this._v[0], this._v[1], this._v[2], 0, sec, sec > 0 ? 0.05 : 0);
      return true;
    }
    return false;
  }

  /** Take one piece off the serving platter; false when it is not there any more. */
  _offPlatter(i) {
    const pl = this._servePlatter();
    if (pl) for (let k = 0; k < PLATTER_N; k++) if (pl.items[k] === i) { pl.items[k] = -1; pl.n--; return true; }
    return false;
  }

  /** Camp-local position of the next free place on a platter, wherever the platter is. */
  _nextCell(pl, out) {
    const b = this._things[pl.th], c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    let k = 0;
    while (k < PLATTER_N - 1 && pl.items[k] >= 0) k++;
    this._cell(k, out);
    const x = out[0], z = out[2];
    out[0] = b.x + x * c + z * s; out[1] = b.y + out[1]; out[2] = b.z - x * s + z * c;
    return out;
  }

  _fillRaw(n) {
    const K = this.K;
    for (let k = 0; k < RAW_N && n > 0; k++) if (K.raw[k] < 0) {
      const i = this._newFood(k * 3 + this._stats.trips * 7);
      if (i < 0) return;
      K.raw[k] = i; n--;
      this._cell(k, this._v);
      this._give(i, H_THING, K.rawTray, this._v[0] * 0.92, this._v[1], this._v[2] * 0.92, 0, 0);
    }
  }

  _fillBuns(n) {
    const K = this.K;
    for (let k = 0; k < BUN_N && n > 0; k++) if (K.buns[k] < 0) {
      const b = this._takeThing(T_BUNB), t = this._takeThing(T_BUNT);
      if (b < 0 || t < 0) { this._drop(b); this._drop(t); return; }
      this._cell(k, this._v);
      this._give(b, H_THING, K.bunTray, this._v[0], 0.02, this._v[2], 0, 0);
      this._give(t, H_THING, K.bunTray, this._v[0], 0.04, this._v[2], 0, 0);
      this._things[b].bunT = t;
      K.buns[k] = b; K.bunN++; n--;
    }
  }

  _cookPlatter() { const p = this.K.plat; return p[0].at === 0 ? p[0] : p[1].at === 0 ? p[1] : null; }
  _servePlatter() { const p = this.K.plat; return p[0].at === 3 ? p[0] : p[1].at === 3 ? p[1] : null; }

  _portions() { const p = this._servePlatter(); return p ? p.n : 0; }

  /** Everything on the fire cooks from below; heat is higher with the lid down. Left alone it burns. */
  _stepFood(dt) {
    const K = this.K, st = K.style, S = this._live;
    let on = 0, flip = 0, done = 0, eta = 99;
    const slow = this._alarm.level >= 2 || S.wrecked ? 0.25 : 1; // embers damped while nobody is cooking
    const rate = (dt / st.side) * (1.12 - 0.2 * K.lid) * slow;
    for (let s = 0; s < st.slots.length; s++) {
      const i = K.grate[s];
      if (i < 0) continue;
      const th = this._things[i];
      on++;
      // past done it dries out slowly before it burns
      if (th.down) th.c += th.c > 1 ? rate * 0.27 : rate; else th.a += th.a > 1 ? rate * 0.27 : rate;
      if (th.a > 1.9) th.a = 1.9;
      if (th.c > 1.9) th.c = 1.9;
      const now = th.down ? th.c : th.a, other = th.down ? th.a : th.c;
      if (other < 0.75) { if (now >= 0.86) flip++; else eta = Math.min(eta, (0.86 - now) / rate * dt); } else if (now >= 0.86) done++; else eta = Math.min(eta, (0.86 - now) / rate * dt);
      this._colorFood(th);
    }
    K.nOn = on; K.nFlip = flip; K.nDone = done; K.nFree = st.slots.length - on; K.eta = eta;
    K.nRaw = 0;
    if (K.rawHome) for (let k = 0; k < RAW_N; k++) if (K.raw[k] >= 0) K.nRaw++;
    // how many more portions the camp will want soon
    let hungry = 0;
    for (let a_ = 0, a; (a = this._people[a_]); a_++) {
      if (!a.active || (a.role !== R_GUEST && a.role !== R_KID)) continue;
      a.hunger += dt / (215 + 110 * (a.seed % 97) / 97);
      a.thirst += dt / (95 + 60 * (a.seed % 53) / 53);
      if (a.hunger > 0.42 && a.job !== D_EAT) hungry++;
    }
    const mine = this._cookPlatter();
    K.want = hungry + 1 - on - this._portions() - (mine ? mine.n : 0);
    // the lid
    if (K.lidBy < 0 && K.lid !== K.lidTo) K.lid = K.lid < K.lidTo ? Math.min(K.lidTo, K.lid + dt / 0.7) : Math.max(K.lidTo, K.lid - dt / 0.45);
    this._moveLid();
    // Nobody at an open grill: whoever let go of the lid lets it fall shut
    const cook = this._people[R_COOK];
    const near = cook.active && !(cook.over === O_FLEE) && hyp(cook.x - S.cook.x, cook.z - S.cook.z) < 1.25;
    K.away = K.lid > 0.05 && !near ? K.away + dt : 0;
    if (K.away > 3.5 && K.lidBy < 0) K.lidTo = 0;
    if (K.tease > 0) K.tease -= dt;
    this._tidyStock();
  }

  /** The heights of the plate stack and of the salad follow what is left. */
  _tidyStock() {
    const K = this.K;
    if (K.stack >= 0) { const th = this._things[K.stack]; th.sy = Math.max(0.02, K.plates * 0.075); if (K.plates <= 0) th.sy = 0.001; }
  }

  _handleAt(out) {
    const K = this.K, st = K.style, G = this._live.grill;
    let lx = 0, ly = 0, lz = 0;
    if (st.lidKind === T_LID_KETTLE) {
      this._kettleAt(K.lid, out);
      return out;
    }
    const a = K.lid * st.lidMax, dz = st.handleZ - st.hingeZ, dy = st.handleY;
    ly = dy * Math.cos(a) - dz * Math.sin(a);
    lz = st.hingeZ + dz * Math.cos(a) + dy * Math.sin(a);
    this._on(G, lx, lz, out);
    out[1] = G.y + st.lidY + ly;
    return out;
  }

  /** The kettle's lid is lifted off, carried to the left and hung on the rim of the bowl. */
  _kettleAt(f, out) {
    const G = this._live.grill, st = this.K.style;
    const up = smooth01(f / 0.35) * 0.26 * (1 - smooth01((f - 0.62) / 0.38)), side = smooth01((f - 0.2) / 0.6), down = smooth01((f - 0.62) / 0.38);
    const roll = 1.35 * down;
    const cx = side * -0.43, cy = 0.012 + up - down * 0.1;
    this._on(G, cx - Math.sin(roll) * st.handleY, -0.02 * side, out);
    out[1] = G.y + st.lidY + cy + Math.cos(roll) * st.handleY;
    return out;
  }

  _moveLid() {
    const K = this.K, st = K.style, S = this._live;
    if (K.lidThing < 0) return;
    const th = this._things[K.lidThing], G = S.grill;
    th.hold = H_FIXED; th.u = 1; th.fresh = false;
    if (st.lidKind === T_LID_KETTLE) {
      const f = K.lid, down = smooth01((f - 0.62) / 0.38);
      const up = smooth01(f / 0.35) * 0.26 * (1 - down), side = smooth01((f - 0.2) / 0.6);
      this._on(G, side * -0.43, -0.02 * side, this._v); // hung on the bowl's right handle
      th.ox = this._v[0]; th.oz = this._v[2]; th.oy = G.y + st.lidY + 0.012 + up - down * 0.1;
      th.oyaw = G.yaw; th.opitch = 0; th.oroll = 1.35 * down;
    } else {
      this._on(G, 0, st.hingeZ, this._v);
      th.ox = this._v[0]; th.oz = this._v[2]; th.oy = G.y + st.lidY;
      th.oyaw = G.yaw; th.opitch = K.lid * st.lidMax; th.oroll = 0;
    }
  }

  // ================================================================ people
  _castPeople(S) {
    const P = this._people, K = this.K;
    for (let a_ = 0, a; (a = P[a_]); a_++) { a.active = false; a.h = -1; }
    const nKids = 2 + ((S.seed >>> 9) & 1), nGuests = 8 + ((S.seed >>> 11) % 3 === 0 ? 1 : 0);
    this._add(R_COOK, R_COOK, S.cook, 0);
    this._add(R_HELPER, R_HELPER, S.chop, 0);
    this._add(R_SERVER, R_SERVER, S.server, 0);
    this._add(R_HOST, R_HOST, S.host, 0);
    // guests: some at the tables with food, a couple in line, the rest at the rope and in the chairs
    let i = R_GUEST;
    const calm = !S.wrecked;
    for (let g = 0; g < nGuests && i < MAX_PEOPLE; g++) {
      const a = P[i];
      if (calm && g < 4) {
        const s = this._freeSeat(null, true, g);
        if (s >= 0) { if (this._add(i, R_GUEST, S.seats[s], S.seats[s].yaw)) this._seatWithFood(a, s, g); i++; continue; }
      }
      if (calm && g >= 4 && g < 6) {
        const q = g - 4;
        if (this._add(i, R_GUEST, S.queue[q], S.queue[q].yaw)) { a.q = q; S.queue[q].by = a.i; a.hunger = 0.9; this._start(a, D_QUEUE); a.step = 2; }
        i++; continue;
      }
      if (calm && g === 6) {
        const s = this._freeSeat(null, false, 0, true);
        if (s >= 0) { if (this._add(i, R_GUEST, S.seats[s], S.seats[s].yaw)) { this._claimSeat(a, s); this._start(a, D_CHAIR); a.step = 2; a.sitting = 1; a.sit = 1; a.k = 14 + this._rand() * 20; this._giveCan(a); } i++; continue; }
      }
      const r = this._freeRope(g * 5 + 2);
      if (r) { if (this._add(i, R_GUEST, r, 0)) { r.by = a.i; a.spot = r; this._start(a, D_ROPE); a.step = 1; a.k = 6 + this._rand() * 25; a.hunger = 0.3 + this._rand() * 0.4; if (g & 1) this._giveCan(a); } i++; }
    }
    for (let k = 0; k < nKids && i < MAX_PEOPLE; k++) {
      const p = S.play[k] || S.play[0] || S.rope[k];
      if (!p) break;
      const a = P[i];
      if (this._add(i, R_KID, k < 2 ? p : S.dogHome || p, k ? Math.PI / 2 : -Math.PI / 2)) {
        a.parent = R_GUEST + ((S.seed >>> (3 + k)) % 4);
        a.hunger = 0.2 + 0.25 * k;
        if (k < 2 && S.play.length > 1) { this._start(a, D_BALL); a.step = 1; } else this._start(a, D_IDLE);
      }
      i++;
    }
    if (calm) this._giveTool(P[R_COOK], K.style.tool);
    if (calm) {
      K.knife = this._takeThing(T_KNIFE);
      this._knifeDown();
      this._things[K.knife].u = 1;
    }
  }

  _add(i, role, at, yaw) {
    const S = this._live, a = this._people[i];
    const seed = (S.seed ^ Math.imul(i + 1, 0x5bd1e995)) >>> 0;
    const scale = role === R_KID ? 0.62 + 0.09 * hash01(seed, 3) : 0.95 + 0.1 * hash01(seed, 3);
    a.i = i; a.role = role; a.seed = seed; a.scale = scale;
    const wx = S.WX(at.x, at.z), wz = S.WZ(at.x, at.z);
    const h = this._crowd.castClaim(ROLE_NAME[role], wx, S.py + at.y, wz, wrapPi(S.yaw + yaw), { seed, scale, group: CAMP_GROUP + S.index });
    if (!(h >= 0)) return false;
    Object.assign(a, BLANK);
    a.role = role; a.seed = seed; a.scale = scale;
    a.h = h; a.active = true;
    a.x = at.x; a.z = at.z; a.y = at.y; a.yaw = a.yawTo = yaw; a.lx = at.x; a.lz = at.z;
    a.time = hash01(seed, 9) * 40; a.arrived = true;
    a.hunger = 0.25 + 0.5 * hash01(seed, 5); a.thirst = 0.2 + 0.6 * hash01(seed, 6); a.sipT = hash01(seed, 21) * 6;
    a.handR.fill(0); a.handL.fill(0);
    a.hr.fill(0); a.hl.fill(0); a.tip.fill(0);
    a.cur.set(P_STAND); a.tgt.set(P_STAND); a.out.set(P_STAND);
    this._crowd.castPose?.(a.h, a.out, 0);
    return true;
  }

  _start(a, job) {
    a.job = job; a.step = 0; a.t = 0; a.jobT = 0; a.k = 0; a.n = 0; a.mid = false; a.busy = false;
  }
  _next(a) { a.step++; a.t = 0; }

  _giveCan(a) {
    if (a.can >= 0) return;
    const i = this._takeThing(T_CAN);
    if (i < 0) return;
    this._tint(i, this._paint.cans[a.seed % 5]);
    a.can = i; a.sips = 5; a.thirst = 0;
    this._give(i, H_RIGHT, a.i, 0, 0, 0, 0, 0);
  }

  /** Somebody already halfway through a plate when the scene opens. */
  _seatWithFood(a, s, g) {
    this._claimSeat(a, s);
    const seat = this._live.seats[s];
    a.sitting = 1; a.sit = 1; a.x = seat.x; a.z = seat.z;
    const plate = this._takeThing(T_PLATE), food = this._newFood(g * 11 + 1);
    if (plate < 0 || food < 0) { this._drop(plate); this._drop(food); this._start(a, D_IDLE); return; }
    this._things[food].a = this._things[food].c = 1;
    this._colorFood(this._things[food]);
    this._give(plate, H_FIXED, -1, seat.px, seat.py, seat.pz, seat.yaw, 0);
    this._dress(plate, food, true, 0);
    a.plate = plate;
    this._start(a, D_EAT); a.step = 4;
    a.bites = (g * 2) % 5; a.hunger = 0;
    this._shrink(a);
    if (g & 1) {
      const c = this._takeThing(T_CAN);
      if (c >= 0) { this._tint(c, this._paint.cans[a.seed % 5]); a.can = c; a.sips = 4; this._canDown(a, 0); }
    }
  }

  /** Put a whole portion on a plate at once: bun, food, bun, salad. */
  _dress(plate, food, side, sec) {
    const p = this._things[plate], f = this._things[food];
    p.item = food;
    if (HAS_BUN[f.kind]) {
      const b = this._takeThing(T_BUNB), t = this._takeThing(T_BUNT);
      if (b >= 0 && t >= 0) { p.bunB = b; p.bunT = t; this._shapeBun(b, t, f.kind); } else { this._drop(b); this._drop(t); }
    }
    if (side) { p.dish = this._takeThing(T_SIDE); }
    this._restack(plate, sec);
  }

  /** A long roll for a sausage, a round bun for everything else. */
  _shapeBun(b, t, kind) {
    const long = kind === T_SAUSAGE;
    for (const i of [b, t]) { const th = this._things[i]; th.sx = long ? 0.72 : 1; th.sz = long ? 1.42 : 1; }
  }

  /** Stack what is on a plate in the right order. */
  _restack(plate, sec) {
    const p = this._things[plate];
    let y = 0.018;
    const x = p.dish >= 0 ? -0.026 : 0;
    if (p.bunB >= 0) { this._give(p.bunB, H_THING, plate, x, y, 0, 0.5, sec); y += 0.018; }
    if (p.item >= 0) {
      const k = this._things[p.item].kind;
      this._give(p.item, H_THING, plate, x, y + (k === T_SAUSAGE ? 0.012 : k === T_CORN ? 0.022 : 0.011), 0, 0.5, sec); y += k === T_SAUSAGE ? 0.022 : 0.022;
    }
    if (p.sauce >= 0) this._give(p.sauce, H_THING, plate, x, y + 0.002, 0, 0, sec);
    if (p.bunT >= 0) this._give(p.bunT, H_THING, plate, x, y + 0.003, 0, 0.5, sec);
    if (p.dish >= 0) this._give(p.dish, H_THING, plate, 0.062, 0.016, 0.01, 0, sec);
  }

  _dropPlate(i) {
    if (i < 0) return;
    const p = this._things[i];
    this._drop(p.bunB); this._drop(p.bunT); this._drop(p.item); this._drop(p.dish); this._drop(p.sauce);
    this._drop(i);
  }

  // ---------------------------------------------------------------- places
  _freeSeat(a, bench, skip = 0, chair = false) {
    const S = this._live;
    let best = -1, bs = 1e9;
    for (let k = 0; k < S.seats.length; k++) {
      const s = S.seats[k];
      if (!s.ok || s.by >= 0 || (bench && s.kind !== "bench") || (chair && s.kind !== "chair")) continue;
      if (!a) { if (skip-- <= 0) return k; best = k; continue; }
      let score = hyp(s.x - a.x, s.z - a.z);
      if (s.kind === "chair") score += 4;
      if (Math.abs(s.yaw) > 1.6) score += 2.2; // people like to face the road
      if (a.parent >= 0) { const p = this._people[a.parent]; if (p.active && p.seat >= 0 && S.seats[p.seat].table === s.table) score -= 6; }
      score += hash01(a.seed, k + a.helpings) * 2.5;
      if (score < bs) { bs = score; best = k; }
    }
    return best;
  }
  _claimSeat(a, k) {
    const s = this._live.seats[k], reach = a.role === R_KID ? 0.36 : 0.41; // short arms want the plate nearer
    this._leaveSeat(a);
    a.seat = k; s.by = a.i;
    s.px = s.x + Math.sin(s.yaw) * reach; s.pz = s.z + Math.cos(s.yaw) * reach;
  }
  _leaveSeat(a) { if (a.seat >= 0) { const s = this._live.seats[a.seat]; if (s.by === a.i) s.by = -1; a.seat = -1; } }
  _freeRope(k0) {
    const R = this._live.rope;
    for (let n = 0; n < R.length; n++) { const s = R[(k0 + n * 3) % R.length]; if (s.by < 0) return s; }
    for (let n = 0; n < R.length; n++) if (R[n].by < 0) return R[n];
    return null;
  }
  _claimSpot(a, s) { this._leaveSpot(a); if (s) { a.spot = s; s.by = a.i; } }
  _leaveSpot(a) { if (a.spot) { if (a.spot.by === a.i) a.spot.by = -1; a.spot = null; } }
  /** Kept for nobody, and nobody still standing there either. */
  _vacant(s, a, passing = false) {
    if (!s || (s.by >= 0 && s.by !== a.i)) return false;
    for (let b_ = 0, b; (b = this._people[b_]); b_++) if (b.active && b !== a && (passing || b.nav < 2) && hyp(b.x - s.x, b.z - s.z) < 0.5) return false;
    return true;
  }
  _leaveQueue(a) {
    if (a.q < 0) return;
    const Q = this._live.queue;
    if (Q[a.q].by === a.i) Q[a.q].by = -1;
    a.q = -1;
  }
  _leaveAll(a) { this._leaveSeat(a); this._leaveSpot(a); this._leaveQueue(a); a.sitting = 0; }

  // ================================================================ walking
  /** Walk somewhere round everything solid; ask _there() for the outcome. */
  _go(a, x, z, speed = 1.15) {
    a.gx = x; a.gz = z; a.gs = speed * (a.role === R_KID ? 1.1 : 1);
    a.nav = 1; a.tries = 0; a.arrived = false;
  }
  /** The last step, straight into a seat or up to a table: no route, the way is known to be free. */
  _slide(a, x, z, speed = 0.6) {
    const S = this._live;
    a.gx = x; a.gz = z; a.gs = speed; a.arrived = false; a.tries = 3;
    if (hyp(x - a.x, z - a.z) < 0.04) { a.nav = 0; a.arrived = true; return; }
    this._crowd.castStop(a.h);
    this._crowd.castWalk(a.h, S.WX(x, z), S.WZ(x, z), speed);
    a.nav = 4; a.navT = hyp(x - a.x, z - a.z) / speed * 1.6 + 1;
  }
  _halt(a) { if (a.nav > 1) this._crowd.castStop(a.h); a.nav = 0; a.arrived = false; }
  /** 1 there, -1 no way there, 0 still walking. */
  _there(a) { return a.nav ? 0 : a.arrived ? 1 : -1; }

  _routes() {
    const P = this._people, S = this._live;
    let done = 0;
    for (let n = 0; n < MAX_PEOPLE && done < 2; n++) {
      const a = P[(this._navNext + n) % MAX_PEOPLE];
      if (!a.active || a.nav !== 1) continue;
      this._navNext = (a.i + 1) % MAX_PEOPLE;
      this._route(a, S);
      done++;
    }
  }

  _route(a, S) {
    this._fresh(S);
    const N = this._nav, crowd = N.crowd;
    // people who stand still are walked round, not through
    for (let b_ = 0, b; (b = this._people[b_]); b_++) if (b.active && b !== a && (b.nav < 2 || b.nav === 3)) this._stamp(crowd, b.x, b.z, false);
    const n = N.solve(S.open, a.x, a.z, a.gx, a.gz);
    if (!n) { this._unstamp(a, crowd); if (!this._backIn(a, S)) { a.nav = 0; a.arrived = false; } return; }
    this._crowd.castStop(a.h);
    this._points = n + 1;
    const o = N.out;
    let px = a.x, pz = a.z, len = 0, exact = false;
    const open = !S.hit(a.gx, a.gz); // never the last step into a table
    for (let k = 0; k < n; k++) {
      const x = o[k * 2], z = o[k * 2 + 1], d = hyp(x - px, z - pz);
      if (d < 0.06) continue;
      // the exact goal replaces the last cell when it is right beside it
      if (open && k === n - 1 && hyp(x - a.gx, z - a.gz) < 0.3) { exact = true; break; }
      this._leg(a, S, px, pz, x, z, d);
      len += d; px = x; pz = z;
    }
    const last = hyp(a.gx - px, a.gz - pz);
    if (open && (exact || last < 1.2) && last > 0.03) { this._leg(a, S, px, pz, a.gx, a.gz, last); len += last; }
    else if (!open && last < 1.2) { a.gx = px; a.gz = pz; }
    this._unstamp(a, crowd);
    if (len > 0.5) a.tries = Math.min(a.tries, 1); // getting somewhere, if only in stages
    a.nav = 2; a.navT = len / a.gs * 1.7 + 3;
  }

  /** One straight piece of the way. On a long one people keep to the right, so that two who meet pass each other. */
  _leg(a, S, x0, z0, x1, z1, d) {
    if (d > 1.7 && this._points < 8) {
      const ux = (x1 - x0) / d, uz = (z1 - z0) / d, sx = -uz * 0.23, sz = ux * 0.23;
      const ax = x0 + ux * 0.6 + sx, az = z0 + uz * 0.6 + sz, bx = x1 - ux * 0.6 + sx, bz = z1 - uz * 0.6 + sz;
      if (this._nav.clear(S.open, ax, az, bx, bz, this._nav.crowd)) {
        this._points += 2; // CrowdLife remembers nine
        this._crowd.castWalk(a.h, S.WX(ax, az), S.WZ(ax, az), a.gs);
        this._crowd.castWalk(a.h, S.WX(bx, bz), S.WZ(bx, bz), a.gs);
      }
    }
    this._crowd.castWalk(a.h, S.WX(x1, z1), S.WZ(x1, z1), a.gs);
  }

  /** Whoever leapt in among things, or under the rope, first goes the shortest way back to open ground. */
  _backIn(a, S) {
    const N = this._nav;
    if (a.tries > 2 || N.snap(S.open, a.x, a.z, 0.45) >= 0) return false;
    const c = N.snap(S.open, a.x, a.z, 9);
    if (c < 0) return false;
    this._crowd.castStop(a.h);
    if (!this._crowd.castWalk(a.h, S.WX(cellX(c), cellZ(c)), S.WZ(cellX(c), cellZ(c)), 1.5)) return false;
    a.tries++;
    a.nav = 5; a.navT = 9;
    return true;
  }

  /** After furniture was knocked over the ground is mapped again, once, when somebody next wants to walk. */
  _fresh(S) { if (S.stale) { S.stale = false; S._grid(); } }

  /** CrowdLife drives the sprint, but the cookout knows where tables, seats
   * and the rope are. Return up to eight world-space corners in its buffer. */
  escapeRoute(group, x, z, fx, fz, safe, out) {
    const S = this._live, N = this._nav;
    if (!S || group !== CAMP_GROUP + S.index) return 0;
    this._fresh(S);
    const radius = Math.max(safe, hyp(x - fx, z - fz) + 2);
    const n = N.solve(S.open, S.X(x, z), S.Z(x, z), S.X(fx, fz), S.Z(fx, fz), radius);
    for (let i = 0; i < 2 * n; i += 2) {
      out[i] = S.WX(N.out[i], N.out[i + 1]);
      out[i + 1] = S.WZ(N.out[i], N.out[i + 1]);
    }
    return n;
  }

  _unstamp(a, crowd) { for (let b_ = 0, b; (b = this._people[b_]); b_++) if (b.active && b !== a) this._stamp(crowd, b.x, b.z, true); }
  /** Somebody stands here: closed to the next route, and a little room round them if there is any. */
  _stamp(crowd, x, z, clear) {
    const c = cellAt(x, z);
    if (c < 0) return;
    const ci = c % GW, cj = (c / GW) | 0;
    for (let j = Math.max(0, cj - 2); j <= Math.min(GH - 1, cj + 2); j++) for (let i = Math.max(0, ci - 2); i <= Math.min(GW - 1, ci + 2); i++) {
      const k = j * GW + i, near = Math.abs(i - ci) < 2 && Math.abs(j - cj) < 2;
      crowd[k] = clear ? 0 : Math.max(crowd[k], near ? 12 : 3);
    }
  }

  _stepWalk(a, dt) {
    if (a.yieldT > 0) a.yieldT -= dt;
    if (a.nav === 3) { if (a.yieldT <= 0) { a.nav = 1; a.yieldT = 0.9; } return; }
    if (a.nav !== 2 && a.nav < 4) return;
    a.navT -= dt;
    if (a.nav === 5) { if (a.navT < 0 || !this._crowd.castBusy(a.h)) a.nav = 1; return; }
    const busy = this._crowd.castBusy(a.h);
    if (!busy) {
      if (hyp(a.x - a.gx, a.z - a.gz) < (a.nav === 4 ? 0.3 : 0.5)) { a.nav = 0; a.arrived = true; return; }
      if (++a.tries > 3) { a.nav = 0; a.arrived = hyp(a.x - a.gx, a.z - a.gz) < 0.9; return; }
      if (a.nav === 4) { this._slide(a, a.gx, a.gz, a.gs); a.tries = 4; } else a.nav = 1;
      return;
    }
    if (a.navT < 0) {
      this._crowd.castStop(a.h);
      if (++a.tries > 3) { a.nav = 0; a.arrived = false; this._stats.stuck++; } else a.nav = 1;
      return;
    }
    // Two people on one line: the one behind, or the one with the higher number, lets the other go first
    if (a.nav !== 2 || a.yieldT > 0 || a.speed < 0.2 || (this._frame + a.i) % 5) return;
    const toGoal = hyp(a.gx - a.x, a.gz - a.z);
    if (toGoal < 0.95) return;
    const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
    for (let b_ = 0, b; (b = this._people[b_]); b_++) {
      if (!b.active || b === a) continue;
      const dx = b.x - a.x, dz = b.z - a.z, d = hyp(dx, dz);
      if (d > 1.15) continue;
      const ahead = d < 1e-3 ? 0 : (dx * fx + dz * fz) / d;
      // side by side on one line is one person too many as well
      if (ahead < 0.45 && !(d < 0.48 && ahead > -0.6 && b.nav === 2 && b.i < a.i)) continue;
      const headOn = b.nav === 2 && Math.sin(b.yaw) * fx + Math.cos(b.yaw) * fz < 0.2;
      if (d > 0.75 && !(headOn && Math.abs(dx * fz - dz * fx) < 0.45)) continue;
      if (headOn && b.i > a.i) continue;
      this._crowd.castStop(a.h);
      a.nav = 3; a.yieldT = b.nav === 2 ? 0.5 : 0.05;
      return;
    }
  }

  // ================================================================ one person, one frame
  /** Nobody turns faster than CrowdLife lets them. */
  _turned(by, walking, dt) { const q = this._crowd.turnRate, most = q ? q[walking] * dt : 9; return clamp(by, -most, most); }
  _stepPerson(a, dt) {
    const S = this._live, cl = this._crowd, p = this._p3;
    if (!cl.castPos(a.h, p)) { this._lost(a); return; }
    const x = S.X(p.x, p.z), z = S.Z(p.x, p.z);
    const moved = hyp(x - a.x, z - a.z);
    if (dt > 0) a.speed += ((moved < 1.5 ? moved / dt : 0) - a.speed) * (1 - Math.exp(-14 * dt));
    if (moved > 0.0015 && moved < 1.5 && a.nav !== 4) {
      const want = Math.atan2(x - a.x, z - a.z);
      a.yaw = wrapPi(a.yaw + this._turned(wrapPi(want - a.yaw) * (1 - Math.exp(-7 * dt)), 1, dt));
    } else a.yaw = wrapPi(a.yaw + this._turned(wrapPi(a.yawTo - a.yaw) * (1 - Math.exp(-4.5 * dt)), 0, dt));
    a.gait += moved < 1.5 ? moved * (a.speed > 2.4 ? 2.55 : 4.5) / a.scale : 0;
    a.x = x; a.z = z; a.y = p.y - S.py;
    a.time += dt; a.t += dt; a.jobT += dt;
    a.useR = a.useL = a.useTip = 0; a.gaze = false; a.busy = false; a.chatty = false; a.free = false; a.handsFull = false; a.lowTool = false; a.phone = false; a.rate = 7;
    a.tgt.set(P_STAND);

    const scared = cl.castScared ? cl.castScared(a.h) : false;
    if (scared && a.over !== O_FLEE) this._flee(a, true);
    this._stepWalk(a, dt);
    if (a.over || a.wantOver) this._stepOver(a, dt, scared);
    if (!a.over) {
      switch (a.role) {
        case R_COOK: this._cook(a, dt); break;
        case R_HELPER: this._helper(a, dt); break;
        case R_SERVER: this._server(a, dt); break;
        case R_HOST: this._host(a, dt); break;
        default: this._guest(a, dt); break;
      }
      if (a.jobT > 150 && a.job !== D_IDLE) { this._stats.stuck++; this._unstick(a); }
    }
    this._cheer(a);
    this._speak(a, dt);
    this._eyes(a);
    this._stride(a);
    this._finish(a, dt);
    if (!a.nav || a.nav === 4) cl.castYaw(a.h, wrapPi(S.yaw + a.yawTo));
    cl.castPose(a.h, a.out, 0);
  }

  /** CrowdLife took the person back (its own reset): free whatever was kept for them. */
  _lost(a) {
    this._leaveAll(a);
    if (a.plate >= 0) { this._dropPlate(a.plate); a.plate = -1; }
    if (a.can >= 0) { this._drop(a.can); a.can = -1; }
    a.active = false; a.h = -1;
    if (a.role === R_COOK) this._farT = 1e9; // without a cook there is no cookout: start again
  }

  _unstick(a) {
    const K = this.K;
    this._halt(a);
    this._letGo(a, false);
    if (a.role >= R_GUEST) this._leaveAll(a);
    if (K.canFor === a.i) K.canFor = -1;
    this._start(a, D_IDLE);
  }

  // ---------------------------------------------------------------- pose helpers
  _use(a, P) { a.tgt.set(P); }
  _arms(a, P) { const t = a.tgt; t[LR] = P[LR]; t[LA] = P[LA]; t[LE] = P[LE]; t[LT] = P[LT]; t[RR] = P[RR]; t[RA] = P[RA]; t[RE] = P[RE]; t[RT] = P[RT]; }
  _armR(a, P) { const t = a.tgt; t[RR] = P[RR]; t[RA] = P[RA]; t[RE] = P[RE]; t[RT] = P[RT]; }
  _armL(a, P) { const t = a.tgt; t[LR] = P[LR]; t[LA] = P[LA]; t[LE] = P[LE]; t[LT] = P[LT]; }

  _look(a, x, y, z) { a.gaze = true; a.zx = x; a.zy = y; a.zz = z; }

  /** Hand target at a camp-local point; `f` is how briskly it goes there. */
  _handAt(a, right, x, y, z, f = 11) {
    const c = Math.cos(a.yaw), s = Math.sin(a.yaw), dx = x - a.x, dz = z - a.z, k = 1 / a.scale;
    this._handTo(a, right, (dx * c - dz * s) * k, (y - a.y) * k, (dx * s + dz * c) * k, f);
  }
  /** Hand target in body space: x to the left, y up, z forward, for an adult-sized body. */
  _handTo(a, right, x, y, z, f = 11) {
    const h = right ? a.hr : a.hl;
    h[6] = x; h[7] = y; h[8] = z;
    if (right) { a.useR = 1; a.fR = f; } else { a.useL = 1; a.fL = f; }
  }
  /** Bring the tip of the tool in the right hand to a point; the hand follows from there. */
  _tipAt(a, x, y, z, f = 11) {
    const c = Math.cos(a.yaw), s = Math.sin(a.yaw), dx = x - a.x, dz = z - a.z, k = 1 / a.scale, t = a.tip;
    t[6] = (dx * c - dz * s) * k; t[7] = (y - a.y) * k; t[8] = (dx * s + dz * c) * k;
    if (!a.useTipOld) { t[0] = t[6]; t[1] = t[7] + 0.1; t[2] = t[8]; t[3] = t[4] = t[5] = 0; }
    a.useTip = 1;
    // the tool slopes down towards the food, in line with the right shoulder
    const hx = t[6] + SH_X, l = hyp(hx, t[8]) || 1, L = TOOL * k;
    this._handTo(a, true, t[6] - hx / l * L * 0.86, t[7] + L * 0.5, t[8] - t[8] / l * L * 0.86, f);
  }
  /** Has the tip come to rest where it was sent? */
  _tipThere(a, eps = 0.045) { const t = a.tip; return Math.abs(t[0] - t[6]) + Math.abs(t[1] - t[7]) + Math.abs(t[2] - t[8]) < eps * 1.7; }

  _toCamp(a, x, y, z, out) {
    const c = Math.cos(a.yaw), s = Math.sin(a.yaw), k = a.scale;
    out[0] = a.x + (x * c + z * s) * k; out[1] = a.y + y * k; out[2] = a.z + (z * c - x * s) * k;
    return out;
  }

  // ---------------------------------------------------------------- eyes, voice, cheering
  _eyes(a) {
    const W = this._pass, t = a.tgt;
    let x = 0, y = 0, z = 0, on = false;
    a.onCar = false;
    const A = this._alarm;
    if (a.over && a.over !== O_FLEE) { x = this._ax; y = this._ay; z = this._az; on = a.overAct !== 9; }
    else if (!a.over && A.level && !a.nap && A.t > A.dist / 315 + 0.08 + 0.43 * hash01(a.seed, 74)) {
      x = A.x; y = A.y; z = A.z; on = true;
    } else if (!a.over && W.on && a.passLook && W.t > a.passDelay && !a.nap) {
      a.onCar = true; on = true; x = W.x; y = W.y; z = W.z;
      // the cook never quite takes his mind off the food: a glance back every second or so
      if (a.role === R_COOK && a.gaze && this.K.nOn > 0 && (W.t - a.passDelay) % 1.75 > 1.32) { x = a.zx; y = a.zy; z = a.zz; }
    } else if (a.gaze) { x = a.zx; y = a.zy; z = a.zz; on = true; } else if (a.talk >= 0) {
      const b = this._people[a.talk];
      x = b.x; y = b.y + 1.52 * b.scale - (b.sitting ? 0.35 : 0); z = b.z; on = true;
    }
    if (!on) {
      t[HY] += 0.24 * Math.sin(a.time * 0.23 + a.seed % 11) + 0.1 * Math.sin(a.time * 0.61 + a.seed % 7);
      t[HP] += 0.05 * Math.sin(a.time * 0.47 + a.seed % 5);
      return;
    }
    const dx = x - a.x, dz = z - a.z, dy = y - (a.y + (a.sitting ? 1.18 : 1.55) * a.scale);
    const dir = Math.atan2(dx, dz);
    let rel = wrapPi(dir - a.yaw);
    if (a.free && !a.nav && Math.abs(wrapPi(dir - a.yawTo)) > 1.0) a.yawTo = wrapPi(dir - Math.sign(wrapPi(dir - a.yawTo)) * 0.6);
    const seated = a.sitting && !a.nav;
    // Somebody whose back is to the road keeps looking over the same shoulder as the car goes by
    if (seated && Math.abs(rel) > 2.4 && a.turnSide) rel = Math.abs(rel) * a.turnSide;
    if (Math.abs(rel) > 0.3) a.turnSide = Math.sign(rel);
    const most = a.useR || a.useL ? 0.32 : 0.6;
    const sy = clamp(rel * (seated ? 0.45 : 0.35), -most, most);
    t[SY] = sy;
    t[HY] = clamp(rel - sy, -1.15, 1.15);
    t[HP] = clamp(-Math.atan2(dy, hyp(dx, dz) + 0.01) - t[SB] * 0.8, -0.9, 0.85);
    a.rate = Math.max(a.rate, a.onCar ? 9 : 7);
  }

  /** Two people who stand or sit near each other fall into talk. */
  _stepTalk(dt) {
    const P = this._people;
    for (let a_ = 0, a; (a = P[a_]); a_++) {
      if (!a.active || a.talk < 0) continue;
      const b = P[a.talk];
      if (!b.active || b.talk !== a.i || !a.chatty || !b.chatty || (a.i < b.i && (a.talkT -= dt) < 0)) { if (b.talk === a.i) b.talk = -1; a.talk = -1; continue; }
      if (a.i < b.i && (a.speakT -= dt) < 0) { a.speaks = !a.speaks; b.speaks = !a.speaks; a.speakT = 1.6 + this._rand() * 2.8; a.laugh = b.laugh = this._rand() < 0.2 ? 1.1 : 0; }
    }
    this._pairT -= dt;
    if (this._pairT > 0) return;
    this._pairT = 0.6;
    const a = P[(this._rand() * MAX_PEOPLE) | 0];
    if (!a.active || !a.chatty || a.talk >= 0 || this._alarm.level) return;
    let best = null, bd = 2.3;
    for (let b_ = 0, b; (b = P[b_]); b_++) {
      if (!b.active || b === a || !b.chatty || b.talk >= 0) continue;
      const d = hyp(b.x - a.x, b.z - a.z);
      if (d < bd) { bd = d; best = b; }
    }
    if (!best) return;
    a.talk = best.i; best.talk = a.i;
    const lead = a.i < best.i ? a : best;
    lead.talkT = 6 + this._rand() * 10; lead.speakT = 2; a.speaks = true; best.speaks = false; a.laugh = best.laugh = 0;
  }

  _speak(a, dt) {
    if (a.laugh > 0) a.laugh -= dt;
    if (a.talk < 0 || a.onCar || a.over) return;
    const t = a.tgt, s = a.time;
    if (a.laugh > 0) { t[SB] -= 0.1; t[BOB] += 0.006 * Math.sin(s * 22); t[HP] -= 0.12; return; }
    if (a.speaks) {
      if (!a.useR && !a.handsFull && (a.can < 0 || a.job === D_EAT)) {
        this._armR(a, P_SPEAK);
        t[RE] += 0.32 * Math.sin(s * 3.9); t[RR] += 0.2 * Math.sin(s * 2.6 + 1); t[RT] += 0.3 * Math.sin(s * 3.1);
      }
      t[HP] += 0.05 * Math.sin(s * 5.2);
    } else t[HP] += 0.09 * Math.max(0, Math.sin(s * 2.7)); // nodding along
  }

  /** Arms for a passing car, an overtake or the flag, for whoever has their hands free. */
  _cheer(a) {
    a.cheering = false;
    if (a.over || a.busy || a.useR || a.useL || a.handsFull || a.nav || this._hurt || this._alarm.level || this._caution) return;
    const W = this._pass;
    let kind = 0;
    if (W.on && a.passLook && a.passCheer && W.t > a.passDelay + 0.25 && Math.abs(W.gap) < 58) kind = a.passCheer;
    else if (this._joy > 0 && a.free && this._joined(a)) kind = 1 + Math.floor(3 * hash01(a.seed + 39, this._joyNo));
    if (!kind) return;
    if (a.can >= 0 && !a.canDown) kind = 3;
    if (kind === 5 && a.role === R_KID) kind = 1;
    const t = a.tgt, s = a.time, ph = a.seed % 6;
    a.cheering = true;
    a.rate = 11;
    if (kind === 1) { this._arms(a, P_CHEER); t[LR] += 0.22 * Math.sin(s * 7 + ph); t[RR] += 0.22 * Math.sin(s * 7 + ph + 0.6); if (!a.sitting) t[BOB] += 0.035 * Math.max(0, Math.sin(s * 7 + ph)); } else if (kind === 2) { this._arms(a, P_CLAP); const c = 0.28 * (0.5 + 0.5 * Math.sin(s * 9.5 + ph)); t[LT] += c; t[RT] += c; } else if (kind === 3) { this._armR(a, P_FIST); t[RR] += 0.35 * Math.sin(s * 9 + ph); } else if (kind === 4) { this._armR(a, P_POINT); t[RR] += 0.05 * Math.sin(s * 3); } else { this._arms(a, P_PHONE); a.phone = true; }
  }

  _stride(a) {
    const t = a.tgt;
    const moving = a.speed > 0.12 && a.nav > 0;
    if (!moving) return;
    const run = a.speed > 2.4, g = this._crowd.castStride ? this._crowd.castStride(a.h) : a.gait, sg = Math.sin(g); // the legs are gait.js
    a.rate = Math.max(a.rate, 16);
    t[HL] = t[HR] = 0.05; t[KL] = t[KR] = 0.1; t[HA] = 0;
    if (run) t[SB] += 0.14;
    t[SY] += 0.06 * sg;
    const O = this._crowd.castSwing ? this._crowd.castSwing(a.h) : null; // each in his own way, as real people do
    if (O) {
      t[SY] += O[2] - 0.06 * sg; t[HY] += O[4];
      if (!a.useL && !a.handsFull) { t[LR] = O[13] + O[5]; t[LA] = O[14] + O[6]; t[LE] = O[15] + O[7]; t[LT] = O[16] + O[8]; }
      if (!a.useR && !a.handsFull && a.can < 0) { t[RR] = O[17] + O[9]; t[RA] = O[18] + O[10]; t[RE] = O[19] + O[11]; t[RT] = O[20] + O[12]; }
      return;
    }
    if (!a.useR && !a.handsFull && a.can < 0) { t[RR] = (run ? 0.2 : 0) + (run ? 0.75 : 0.34) * sg; t[RE] = run ? 1.45 : 0.3; t[RA] = 0.09; t[RT] = 0; }
    if (!a.useL && !a.handsFull) { t[LR] = (run ? 0.2 : 0) - (run ? 0.75 : 0.34) * sg; t[LE] = run ? 1.45 : 0.3; t[LA] = 0.09; t[LT] = 0; }
  }

  // ---------------------------------------------------------------- from targets to the twenty channels
  _finish(a, dt) {
    const t = a.tgt, cur = a.cur, out = a.out;
    if (a.sitting && a.role === R_KID) t[BOB] += 0.545 * (1 / a.scale - 1); // up on an adult's bench, feet off the ground
    const k = 1 - Math.exp(-a.rate * dt);
    for (let c = 0; c < NPOSE; c++) { cur[c] += (t[c] - cur[c]) * k; out[c] = cur[c]; }
    const s = a.time, ph = a.seed % 13;
    out[SB] += 0.012 * Math.sin(s * 1.5 + ph);
    if (!a.nav && !a.sitting) { const w = 0.022 * Math.sin(s * 0.5 + ph); out[SR] += w; out[HL] += w; out[HR] -= w; }
    this._torso(a);
    a.wR = this._arm(a, true, a.useR, a.wR, dt);
    a.wL = this._arm(a, false, a.useL, a.wL, dt);
    if (a.useTip) {
      const p = a.tip;
      for (let c = 0; c < 3; c++) this._spring(p, c, a.fR, dt);
    }
    a.useTipOld = a.useTip;
    this._reach(a, true, a.handR);
    this._reach(a, false, a.handL);
  }

  _spring(h, c, w, dt) {
    const e = Math.exp(-w * dt), d = h[c] - h[c + 6], q = (h[c + 3] + w * d) * dt;
    h[c] = h[c + 6] + (d + q) * e;
    h[c + 3] = (h[c + 3] - w * q) * e;
  }

  /** Torso rotation (row major) and origin in body space, from the channels about to be sent. */
  _torso(a) {
    const P = a.out, f = a.fk;
    const ca = Math.cos(P[HA]);
    const dL = (THIGH * Math.cos(P[HL]) + SHIN * Math.cos(P[HL] - P[KL])) * ca, dR = (THIGH * Math.cos(P[HR]) + SHIN * Math.cos(P[HR] - P[KR])) * ca;
    const cy = Math.cos(P[SY]), sy = Math.sin(P[SY]), cb = Math.cos(P[SB]), sb = Math.sin(P[SB]), cr = Math.cos(P[SR]), sr = Math.sin(P[SR]);
    f[0] = cy * cr + sy * sb * sr; f[1] = -cy * sr + sy * sb * cr; f[2] = sy * cb;
    f[3] = cb * sr; f[4] = cb * cr; f[5] = -sb;
    f[6] = -sy * cr + cy * sb * sr; f[7] = sy * sr + cy * sb * cr; f[8] = cy * cb;
    f[9] = HIP_H + Math.max(dL, dR, 0.1) + P[BOB] + WAIST;
  }

  /** Where the mouth is, in body space. */
  _mouth(a, out) {
    const P = a.out, f = a.fk;
    const cy = Math.cos(P[HY]), sy = Math.sin(P[HY]), cp = Math.cos(P[HP]), sp = Math.sin(P[HP]);
    // head-local (0, 0.135, 0.115) turned by the neck, then carried by the torso
    const hy = 0.135 * cp - 0.115 * sp, hz0 = 0.135 * sp + 0.115 * cp;
    const hx = hz0 * sy, hz = hz0 * cy, ty = NECK + hy;
    out[0] = f[0] * hx + f[1] * ty + f[2] * hz;
    out[1] = f[9] + f[3] * hx + f[4] * ty + f[5] * hz;
    out[2] = f[6] * hx + f[7] * ty + f[8] * hz;
    return out;
  }

  /**
   * Two-bone arm: bends the elbow for the distance, keeps it a little away from the body, and turns the
   * forearm so that the hand lands on the target. Returns the new blend weight.
   */
  _arm(a, right, use, w, dt) {
    const h = right ? a.hr : a.hl, out = a.out, f = a.fk, sg = right ? -1 : 1;
    if (use && w <= 0) {
      // start from where the hand is now
      const p = right ? a.handR : a.handL, c = Math.cos(a.yaw), s = Math.sin(a.yaw), dx = p[0] - a.x, dz = p[2] - a.z, k = 1 / a.scale;
      if (p[1] !== 0) { h[0] = (dx * c - dz * s) * k; h[1] = (p[1] - a.y) * k; h[2] = (dx * s + dz * c) * k; } else { h[0] = h[6]; h[1] = h[7]; h[2] = h[8]; }
      h[3] = h[4] = h[5] = 0;
    }
    if (use) for (let c = 0; c < 3; c++) this._spring(h, c, right ? a.fR : a.fL, dt);
    const nw = use ? Math.min(1, w + dt * 6) : Math.max(0, w - dt * 5);
    if (nw <= 0) return 0;
    const px = h[0], py = h[1] - f[9], pz = h[2];
    let x = f[0] * px + f[3] * py + f[6] * pz - sg * SH_X, y = f[1] * px + f[4] * py + f[7] * pz - SH_Y, z = f[2] * px + f[5] * py + f[8] * pz;
    let d = Math.sqrt(x * x + y * y + z * z);
    const far = UARM + FARM - 0.006;
    if (d > far) { const k = far / d; x *= k; y *= k; z *= k; d = far; } else if (d < 0.1) { z += 0.1; d = Math.sqrt(x * x + y * y + z * z); }
    const e = Math.acos(clamp((d * d - UARM * UARM - FARM * FARM) / (2 * UARM * FARM), -1, 1));
    const y0 = -UARM - FARM * Math.cos(e), z0 = FARM * Math.sin(e);
    let psi = sg * 0.14, sphi = 0;
    if (z0 > 0.02) sphi = clamp((x + y0 * Math.sin(psi)) / (z0 * Math.cos(psi)), -0.94, 0.94);
    const cphi = Math.sqrt(1 - sphi * sphi), x1 = z0 * sphi, z1 = z0 * cphi;
    const A = hyp(x1, y0) || 1e-6;
    psi = Math.atan2(-y0, x1) - Math.acos(clamp(x / A, -1, 1));
    const y2 = x1 * Math.sin(psi) + y0 * Math.cos(psi);
    let raise = Math.atan2(z, -y) - Math.atan2(z1, -y2);
    if (raise < -1.3) raise += TAU;
    const twist = -sg * Math.asin(sphi), abd = sg * psi;
    const s = smooth01(nw);
    if (right) { out[RR] += (raise - out[RR]) * s; out[RA] += (abd - out[RA]) * s; out[RE] += (e - out[RE]) * s; out[RT] += (twist - out[RT]) * s; } else { out[LR] += (raise - out[LR]) * s; out[LA] += (abd - out[LA]) * s; out[LE] += (e - out[LE]) * s; out[LT] += (twist - out[LT]) * s; }
    return nw;
  }

  /** Where a hand ends up, in the camp: the same chain CrowdLife draws. */
  _reach(a, right, res) {
    const P = a.out, f = a.fk, sg = right ? -1 : 1;
    const raise = right ? P[RR] : P[LR], abd = right ? P[RA] : P[LA], e = right ? P[RE] : P[LE], tw = right ? P[RT] : P[LT];
    const phi = -sg * tw, psi = sg * abd;
    const y0 = -UARM - FARM * Math.cos(e), z0 = FARM * Math.sin(e);
    const x1 = z0 * Math.sin(phi), z1 = z0 * Math.cos(phi);
    const x2 = x1 * Math.cos(psi) - y0 * Math.sin(psi), y2 = x1 * Math.sin(psi) + y0 * Math.cos(psi);
    const y3 = y2 * Math.cos(raise) + z1 * Math.sin(raise), z3 = -y2 * Math.sin(raise) + z1 * Math.cos(raise);
    const x = x2 + sg * SH_X, y = y3 + SH_Y, z = z3;
    this._toCamp(a, f[0] * x + f[1] * y + f[2] * z, f[9] + f[3] * x + f[4] * y + f[5] * z, f[6] * x + f[7] * y + f[8] * z, res);
  }

  // ================================================================ the cook
  _giveTool(a, kind) {
    if (a.tool >= 0) this._drop(a.tool);
    a.toolNew = true;
    a.tool = this._takeThing(kind);
    a.parked = false;
    this._give(a.tool, H_RIGHT, a.i, 0, 0, 0, 0, 0);
  }
  /** Hang the tool on the front of the grill. True once it is there. */
  _park(a) {
    if (a.tool < 0 || a.parked) return true;
    const G = this._live.grill, k = this.K.style.hook, v = this._v;
    this._on(G, k[0], k[2], v); v[1] = G.y + k[1];
    this._handAt(a, true, v[0], v[1] + 0.02, v[2], 14);
    this._bend(a, 0.3);
    a.hang += 0.016;
    if (a.hang < 0.34) return false;
    a.hang = 0; a.parked = true; a.tx = v[0]; a.ty = v[1]; a.tz = v[2];
    this._give(a.tool, H_FIXED, -1, v[0], v[1], v[2], G.yaw, 0.18);
    this._things[a.tool].opitch = 1.52; // tip down
    return true;
  }
  _bend(a, sb) { if (a.tgt[SB] < sb) a.tgt[SB] = sb; }
  /** True once the tool is in the hand. */
  _armed(a) {
    if (a.tool < 0 || !a.parked) return true;
    this._handAt(a, true, a.tx, a.ty + 0.02, a.tz, 13);
    this._bend(a, 0.3);
    if (a.t < 0.34) return false;
    a.parked = false; a.t = 0;
    this._give(a.tool, H_RIGHT, a.i, 0, 0, 0, 0, 0.12);
    return true;
  }

  _cook(a, dt) {
    const K = this.K, S = this._live, G = S.grill, st = K.style, W = this._pass, v = this._v;
    const watching = W.on && a.passLook && W.t > a.passDelay;
    if (watching && !a.mid) { a.t -= dt; a.jobT -= dt; } // he never starts a flip while a car goes by
    a.yawTo = S.cook.yaw;
    this._use(a, P_TEND);
    if (a.job !== D_CARRY && a.job !== D_DELIVER && !a.nav && hyp(a.x - S.cook.x, a.z - S.cook.z) > 0.25) { this._go(a, S.cook.x, S.cook.z, 1.2); }
    if (a.nav && a.job !== D_CARRY) { a.jobT = 0; a.t = 0; return; }
    if (K.call) K.callT += dt;
    switch (a.job) {
      case D_IDLE: {
        const open = K.lid > 0.6;
        if (open && K.nOn > 0 && !a.parked) {
          // tongs over the fire, pushing something about now and then
          const s = ((a.time * 0.31) | 0) % st.slots.length;
          this._slotAt(s, v);
          this._tipAt(a, v[0], v[1] + 0.05 + 0.03 * Math.sin(a.time * 2.2), v[2], 5);
          this._look(a, v[0], v[1], v[2]);
        } else {
          if (!a.parked) { this._handTo(a, true, -0.25, 0.98, 0.24, 7); a.lowTool = true; }
          this._use(a, a.seed % 3 ? P_HIP : P_CROSSED);
          if (!a.parked) this._armL(a, P_HIP);
          a.tgt[HP] = 0.05;
          if (a.time % 11 < 3) this._look(a, G.x, G.y + 1, G.z);
        }
        if (a.shrug > 0) { a.shrug -= dt; this._armL(a, P_SHRUG); a.tgt[HP] = -0.05; }
        a.chatty = true;
        if (a.t > a.k && !watching) this._cookNext(a);
        break;
      }
      case D_LID: {
        const opening = a.n === 1, kettle = st.lidKind === T_LID_KETTLE; // a loose lid, carried in the right hand; the others are hinged
        this._handleAt(v);
        this._look(a, v[0], v[1], v[2]);
        this._use(a, P_LEAN);
        a.mid = true;
        if (a.step === 0) {
          if (kettle && !this._park(a)) { a.t = 0; a.mid = false; break; }
          this._handleAt(v);
          this._handAt(a, kettle, v[0] + (kettle ? 0 : 0.1), v[1], v[2] - 0.01, 14);
          if (a.t > 0.4) { K.lidBy = a.i; this._next(a); }
        } else if (a.step === 1) {
          const was = K.lid;
          K.lid = opening ? Math.min(1, K.lid + dt / 0.85) : Math.max(0, K.lid - dt / 0.62);
          K.lidTo = opening ? 1 : 0;
          if (opening && was < 0.18 && K.lid >= 0.18) this._puff(1);
          // he lets go once the lid is past his reach, and catches it again on the way down
          if (K.lid < 0.72 || kettle) this._handAt(a, kettle, v[0] + (kettle ? 0 : 0.1), v[1], v[2] - 0.01, 18);
          if (K.lid === K.lidTo) { K.lidBy = -1; this._next(a); }
        } else {
          a.mid = false;
          if (opening && a.k === 0) a.k = this._rand() < 0.45 * st.smoke ? 1.3 : 0.05;
          if (opening && a.k > 1) this._fan(a);
          if (a.t > a.k) { const next = a.after; a.after = D_IDLE; this._start(a, next); a.k = 0; }
        }
        break;
      }
      case D_FLIP: {
        a.busy = true;
        if (a.step === 0) {
          if (!this._armed(a)) break;
          a.n = this._slotDue(false);
          if (a.n < 0) { this._idle(a, 0.3); break; }
          this._next(a);
        }
        const i = K.grate[a.n];
        if (i < 0) { this._start(a, D_FLIP); break; }
        const th = this._things[i];
        this._slotAt(a.n, v);
        this._look(a, v[0], v[1], v[2]);
        if (a.step === 1) {
          this._tipAt(a, v[0], v[1] - 0.004, v[2], 13);
          if (a.t > 0.3 && this._tipThere(a) || a.t > 0.8) { a.mid = true; this._give(i, H_TIP, a.i, 0, 0.012, 0, th.yaw, 0.08); this._next(a); }
        } else if (a.step === 2) {
          const u = clamp(a.t / 0.44, 0, 1);
          this._tipAt(a, v[0], v[1] + 0.2 * smooth01(u * 1.5), v[2] - 0.02, 16);
          th.oroll = Math.PI * smooth01((u - 0.25) / 0.7) * (th.kind === T_SAUSAGE || th.kind === T_CORN || th.kind === T_SKEWER ? 1 : -1);
          if (u >= 0.6 && !a.k) { a.k = 1; th.down = th.down ? 0 : 1; this._colorFood(th); }
          if (u >= 1) this._next(a);
        } else if (a.step === 3) {
          this._tipAt(a, v[0], v[1], v[2], 15);
          if (a.t > 0.3) { this._ontoGrate(i, a.n, 0.06); a.mid = false; a.k = 0; this._stats.flips++; this._puff(0.25); this._next(a); }
        } else {
          this._tipAt(a, v[0], v[1] + 0.09, v[2] - 0.03, 12);
          if (a.t > 0.12) { a.step = 0; a.t = 0; }
        }
        break;
      }
      case D_LOAD: {
        a.busy = true;
        if (a.step === 0) {
          if (!this._armed(a)) break;
          let r = -1, s = -1;
          for (let k = 0; k < RAW_N; k++) if (K.raw[k] >= 0) { r = k; break; }
          for (let k = 0; k < st.slots.length; k++) if (K.grate[k] < 0) { s = k; break; }
          if (!K.rawHome || r < 0 || s < 0 || a.n >= 6 || K.want <= 0) { this._idle(a, 0.4); break; }
          a.food = K.raw[r]; a.slot = s; a.from = r;
          this._next(a);
        }
        const th = this._things[a.food];
        if (a.step === 1) {
          if (!K.rawHome) { this._idle(a, 0.2); break; }
          this._look(a, th.x, th.y, th.z);
          this._tipAt(a, th.x, th.y, th.z, 13);
          if (a.t > 0.32 && this._tipThere(a) || a.t > 0.9) { a.mid = true; K.raw[a.from] = -1; this._give(a.food, H_TIP, a.i, 0, 0.01, 0, G.yaw, 0.08); this._next(a); }
        } else if (a.step === 2) {
          this._slotAt(a.slot, v);
          this._look(a, v[0], v[1], v[2]);
          this._tipAt(a, v[0], v[1] + 0.14, v[2], 9);
          if (a.t > 0.42) this._next(a);
        } else {
          this._slotAt(a.slot, v);
          this._look(a, v[0], v[1], v[2]);
          this._tipAt(a, v[0], v[1], v[2], 14);
          if (a.t > 0.24) { this._ontoGrate(a.food, a.slot, 0.06); a.food = -1; a.mid = false; a.n++; this._puff(0.35); a.step = 0; a.t = 0; }
        }
        break;
      }
      case D_UNLOAD: this._unload(a); break;
      case D_DELIVER: this._deliver(a); break;
      case D_CARRY: this._selfCarry(a); break;
      case D_TASTE: {
        a.busy = true;
        if (!this._armed(a)) break;
        this._mouth(a, v);
        const near = a.step === 0;
        if (near) {
          this._slotAt(2, v);
          this._look(a, v[0], v[1], v[2]);
          this._tipAt(a, v[0], v[1] + 0.02, v[2], 10);
          if (a.t > 0.6) this._next(a);
        } else if (a.step === 1) {
          this._toCamp(a, v[0] - 0.01, v[1] - 0.005, v[2] + 0.03, v);
          this._tipAt(a, v[0], v[1], v[2], 8);
          a.tgt[HP] = 0.1;
          if (a.t > 1.1) this._next(a);
        } else {
          this._handTo(a, true, -0.25, 0.98, 0.24, 7); a.lowTool = true;
          a.tgt[HP] += 0.13 * Math.sin(a.t * 8) * (a.t < 1.1 ? 1 : 0); // chewing, then a nod
          if (a.t > 1.1 && a.seed % 2) { this._armL(a, P_POINT); a.tgt[LR] = 1.1; a.tgt[LE] = 1.2; }
          if (a.t > 2.1) this._idle(a, 1);
        }
        break;
      }
      case D_WIPE: {
        if (!this._park(a)) { a.t = 0; break; }
        this._use(a, P_WIPE);
        a.tgt[LE] += 0.22 * Math.sin(a.t * 10); a.tgt[RE] -= 0.22 * Math.sin(a.t * 10);
        this._look(a, a.x + Math.sin(a.yaw) * 0.3, a.y + 1.05, a.z + Math.cos(a.yaw) * 0.3);
        if (a.t > 2.1) this._idle(a, 0.8);
        break;
      }
      case D_SMOKE: this._fan(a); if (a.t > 1.7) this._idle(a, 0.6); break;
      case D_SIP: this._sipLeft(a); break;
      case D_CHECK: {
        a.busy = true;
        if (!this._armed(a)) break;
        this._use(a, P_LEAN);
        const s = (a.n * 3 + 1) % st.slots.length, i = K.grate[s];
        this._slotAt(s, v);
        this._look(a, v[0], v[1], v[2]);
        this._tipAt(a, v[0] + 0.02 * Math.sin(a.t * 6), v[1] + 0.012, v[2], 11);
        if (i >= 0 && a.t > 0.5 && a.t < 1) { const th = this._things[i]; if (th.kind === T_SAUSAGE || th.kind === T_CORN) th.oroll = 1.1 * smooth01((a.t - 0.5) / 0.4); }
        if (a.t > 1.2) { a.t = 0; if (++a.n >= 3) this._idle(a, 0.5); }
        break;
      }
      case D_STRETCH: if (!this._park(a)) { a.t = 0; break; } this._use(a, P_BACK); if (a.t > 2.6) this._idle(a, 1.5); break;
      case D_SHOO: {
        // the dog has a sausage: tongs in the air
        if (!this._armed(a)) break;
        this._use(a, P_STAND); this._armR(a, P_FIST); this._armL(a, P_HIP);
        a.tgt[RR] += 0.4 * Math.sin(a.t * 10); a.tgt[SB] = 0.12;
        a.free = true;
        this._look(a, this._dog.x, this._dog.y + 0.4, this._dog.z);
        if (a.t > 2.6) this._idle(a, 0.5);
        break;
      }
      default: this._idle(a, 0.5); break;
    }
  }

  _idle(a, wait = 1) { this._start(a, D_IDLE); a.k = wait * (0.7 + 0.6 * this._rand()); a.food = -1; }

  _fan(a) {
    this._use(a, P_FAN_SMOKE);
    a.tgt[LE] += 0.55 * Math.sin(a.t * 12); a.tgt[LT] += 0.3 * Math.sin(a.t * 12 + 0.5);
    if (!a.parked) { this._handTo(a, true, -0.28, 0.98, 0.18, 8); a.lowTool = true; }
  }

  /** Slot whose food wants turning (done = false) or is ready to come off (done = true). */
  _slotDue(done) {
    const K = this.K;
    let best = -1, bv = -1;
    for (let s = 0; s < K.style.slots.length; s++) {
      const i = K.grate[s];
      if (i < 0) continue;
      const th = this._things[i], now = th.down ? th.c : th.a, other = th.down ? th.a : th.c;
      if (now < 0.8 || (other >= 0.75) !== done) continue;
      if (now > bv) { bv = now; best = s; }
    }
    return best;
  }

  _grillJob(a, job) {
    if (this.K.lid < 0.95) { this._start(a, D_LID); a.n = 1; a.after = job; } else this._start(a, job);
  }

  _cookNext(a) {
    const K = this.K, S = this._live, st = K.style, P = this._people;
    if (S.wrecked) { a.k = 2; return; }
    const mine = this._cookPlatter(), helper = P[R_HELPER];
    if (K.nFlip > 0) { this._grillJob(a, D_FLIP); return; }
    if (mine && mine.n < PLATTER_N && K.nDone > 0 && (K.nDone >= 3 || K.eta > 7 || K.nOn === K.nDone)) { this._grillJob(a, D_UNLOAD); return; }
    if (mine && mine.n > 0 && !K.call && this._portions() < 5 && (mine.n >= 3 || K.nDone === 0)) { K.call = true; K.callT = 0; }
    if (K.call) {
      if (!mine || !mine.n) K.call = false;
      else if (helper.active && !helper.over && helper.job === D_PLATTER && helper.step === 2) {
        if (!st.restOpen && K.lid > 0.05) { this._start(a, D_LID); a.n = 0; a.after = D_DELIVER; } else this._start(a, D_DELIVER);
        return;
      } else if (K.callT > 16) {
        // nobody comes: he takes it over himself, lid shut first
        if (K.lid > 0.05) { this._start(a, D_LID); a.n = 0; a.after = D_CARRY; } else this._start(a, D_CARRY);
        return;
      }
    }
    if (K.nRaw > 0 && K.want > 0 && K.nFree > 0 && (K.nFree >= 3 || K.nOn < 3)) { this._grillJob(a, D_LOAD); return; }
    if (!st.restOpen && K.lid > 0.5 && (K.eta > 4 || !K.nOn)) { this._start(a, D_LID); a.n = 0; a.after = D_IDLE; return; }
    const r = this._rand();
    if (r < 0.16) this._start(a, D_SIP);
    else if (r < 0.3) this._start(a, D_WIPE);
    else if (r < 0.42 && K.lid > 0.5 && K.nOn > 1) this._start(a, D_TASTE);
    else if (r < 0.52 && K.lid > 0.5 && st.smoke > 0.6) this._start(a, D_SMOKE);
    else if (r < 0.66 && K.nOn > 1 && K.eta > 5) this._grillJob(a, D_CHECK);
    else if (r < 0.72) this._start(a, D_STRETCH);
    else a.k = a.t + 1.5 + this._rand() * 3;
  }

  _unload(a) {
    const K = this.K, v = this._v;
    const pl = a.pl != null && a.pl.at === 1 ? a.pl : this._cookPlatter();
    a.busy = true;
    if (!pl) { this._idle(a, 0.3); return; }
    const tray = this._things[pl.th];
    if (a.step === 0) {
      if (!this._armed(a)) return;
      this._look(a, tray.x, tray.y, tray.z);
      this._handAt(a, false, tray.x - 0.13, tray.y + 0.01, tray.z - 0.08, 12);
      if (a.t > 0.42) { pl.at = 1; a.pl = pl; this._give(pl.th, H_LEFT, a.i, 0, 0, 0, 0, 0.3); this._next(a); }
      return;
    }
    // the platter waits in the left hand, just clear of the grate
    if (a.step < 5) this._handTo(a, false, 0.3, 1.0, 0.27, 10);
    if (a.step === 1) {
      a.n = pl.n < PLATTER_N ? this._slotDue(true) : -1;
      if (a.n < 0) { a.step = 5; a.t = 0; return; }
      this._next(a);
    }
    if (a.step === 5) {
      this._look(a, K.sx, K.sy, K.sz);
      this._handAt(a, false, K.sx - 0.13, K.sy + 0.02, K.sz - 0.08, 11);
      a.mid = false;
      if (a.t > 0.5) { pl.at = 0; a.pl = null; this._give(pl.th, H_FIXED, -1, K.sx, K.sy, K.sz, 0, 0.18); this._idle(a, 0.4); }
      return;
    }
    const i = a.step === 2 ? K.grate[a.n] : a.food;
    if (i < 0) { a.step = 1; a.t = 0; a.mid = false; return; }
    const th = this._things[i];
    if (a.step === 2) {
      this._slotAt(a.n, v);
      this._look(a, v[0], v[1], v[2]);
      this._tipAt(a, v[0], v[1], v[2], 13);
      if (a.t > 0.3 && this._tipThere(a) || a.t > 0.8) {
        a.mid = true; a.food = i; K.grate[a.n] = -1;
        this._give(i, H_TIP, a.i, 0, 0.012, 0, th.yaw, 0.08);
        this._stats.cooked++;
        this._next(a);
      }
    } else if (a.step === 3) {
      this._slotAt(a.n, v);
      this._tipAt(a, v[0] + 0.05, v[1] + 0.17, v[2] - 0.08, 11);
      this._look(a, v[0], v[1], v[2]);
      if (a.t > 0.24) {
        this._next(a);
        if (th.a > 1.55 || th.c > 1.55) {
          // cremated: it goes to the dog, and everybody has something to say about it
          this._stats.burnt++;
          this._toss(i); a.food = -1; a.mid = false; K.tease = 0; a.step = 1; a.t = 0;
        }
      }
    } else {
      this._nextCell(pl, v);
      this._tipAt(a, v[0], v[1] + 0.02, v[2], 12);
      this._look(a, tray.x, tray.y, tray.z);
      if (a.t > 0.36) { if (!this._ontoPlatter(i, pl, 0.12)) this._drop(i); a.food = -1; a.mid = false; a.step = 1; a.t = 0; }
    }
  }

  /** Turn to the platter on the side table and take it by its ends. */
  _grip(a, tray) {
    const dx = tray.x - a.x, dz = tray.z - a.z, l = hyp(dx, dz) || 1, ux = dx / l, uz = dz / l;
    a.yawTo = Math.atan2(dx, dz);
    this._look(a, tray.x, tray.y, tray.z);
    this._bend(a, 0.22);
    if (a.t < 0.3) return false;
    this._handAt(a, true, tray.x - ux * 0.1 - uz * 0.16, tray.y + 0.01, tray.z - uz * 0.1 + ux * 0.16, 12);
    this._handAt(a, false, tray.x - ux * 0.1 + uz * 0.16, tray.y + 0.01, tray.z - uz * 0.1 - ux * 0.16, 12);
    return a.t > 0.85;
  }

  /** Platter to the helper: both hands, a turn to the right, and held out until it is taken. */
  _deliver(a) {
    const K = this.K;
    const pl = a.step > 0 ? a.pl : this._cookPlatter();
    if (!pl || (a.step > 0 && pl.at !== 1)) {
      // taken
      a.pl = null;
      if (a.step < 4) { a.step = 4; a.t = 0; }
      this._use(a, P_CARRY); this._armR(a, P_STAND); this._armL(a, P_STAND);
      if (a.t > 0.5) this._idle(a, 0.3);
      return;
    }
    const tray = this._things[pl.th];
    a.mid = a.step > 0;
    if (a.step === 0) {
      if (!this._park(a)) { a.t = 0; return; }
      if (!this._grip(a, tray)) return;
      pl.at = 1; a.pl = pl;
      this._give(pl.th, H_BOTH, a.i, 0, 0, 0, 0, 0.35);
      this._next(a);
      return;
    }
    this._use(a, P_CARRY);
    this._handTo(a, true, -0.2, 1.0, a.step === 3 ? 0.5 : 0.36, 9);
    this._handTo(a, false, 0.2, 1.0, a.step === 3 ? 0.5 : 0.36, 9);
    const h = this._people[R_HELPER];
    this._look(a, h.x, h.y + 1.5, h.z);
    if (a.step === 1) { if (a.t > 0.4) this._next(a); return; }
    a.yawTo = Math.atan2(h.x - a.x, h.z - a.z);
    if (a.step === 2) { if (a.t > 0.75) this._next(a); return; }
    if (a.t > 7 || !h.active || h.over || h.job !== D_PLATTER) { a.job = D_CARRY; a.step = 1; a.t = 0; a.jobT = 0; }
  }

  _selfCarry(a) {
    const K = this.K, S = this._live;
    if (a.step === 0) {
      const pl = this._cookPlatter();
      if (!pl || !pl.n) { K.call = false; this._idle(a, 0.3); return; }
      const tray = this._things[pl.th];
      if (!this._park(a)) { a.t = 0; return; }
      if (!this._grip(a, tray)) return;
      pl.at = 1; a.pl = pl;
      this._give(pl.th, H_BOTH, a.i, 0, 0, 0, 0, 0.35);
      this._next(a);
      return;
    }
    if (K.lid > 0.05 && a.step === 1) { K.lidTo = 0; if (a.t < 0.6) { this._use(a, P_CARRY); return; } }
    if (a.step === 1) { this._go(a, S.drop.x, S.drop.z, 1.25); this._next(a); K.call = false; }
    if (a.pl && a.pl.at === 1) this._carryPose(a);
    if (a.step === 2) { const r = this._there(a); if (r) { if (r < 0) a.arrived = true; this._next(a); } } else if (a.step === 3) {
      a.yawTo = S.drop.yaw;
      if (!a.pl) { this._next(a); return; }
      this._platterSpot(S);
      if (a.t > 0.35) { this._bend(a, 0.26); this._handAt(a, true, K.px - 0.2, K.py + 0.01, K.pz - 0.09, 10); this._handAt(a, false, K.px + 0.2, K.py + 0.01, K.pz - 0.09, 10); this._look(a, K.px, K.py, K.pz); }
      if (a.t > 0.85) { this._swapPlatters(a.pl, a); this._next(a); }
    } else if (a.step === 4) {
      // the empty one comes back with him
      if (a.pl) this._carryPose(a);
      if (a.t > 0.3) { this._go(a, S.cook.x, S.cook.z, 1.25); this._next(a); }
    } else if (a.step === 5) {
      if (a.pl) this._carryPose(a);
      if (this._there(a)) this._next(a);
    } else {
      if (a.pl) {
        this._handAt(a, false, K.sx - 0.1, K.sy + 0.0, K.sz - 0.06, 11);
        if (a.t > 0.5) { a.pl.at = 0; this._give(a.pl.th, H_FIXED, -1, K.sx, K.sy, K.sz, 0, 0.3); a.pl = null; }
      } else this._idle(a, 0.3);
    }
  }

  _carryPose(a) {
    this._use(a, P_CARRY);
    a.handsFull = true;
    this._handTo(a, true, -0.2, 1.0, 0.36, 10);
    this._handTo(a, false, 0.2, 1.0, 0.36, 10);
  }

  /** Full platter down on the serving table; what was left on the old one goes on top and the old one is taken away. */
  _swapPlatters(pl, a) {
    const K = this.K, old = this._servePlatter();
    this._platterSpot(this._live);
    pl.at = 3;
    this._give(pl.th, H_FIXED, -1, K.px, K.py, K.pz, this._live.serving.yaw, 0.2);
    if (old && old !== pl) {
      for (let k = 0; k < PLATTER_N; k++) {
        const i = old.items[k];
        if (i < 0) continue;
        old.items[k] = -1; old.n--;
        if (!this._ontoPlatter(i, pl, 0.3)) this._drop(i);
      }
      old.at = 2;
      this._give(old.th, H_BOTH, a.i, 0, 0, 0, 0, 0.3);
      a.pl = old;
    } else a.pl = null;
  }

  /** A sip from a can that stands beside the grill, left hand, tongs stay in the right. */
  _sipLeft(a) {
    const K = this.K, v = this._v;
    if (a.can < 0) {
      a.can = this._takeThing(T_CAN);
      if (a.can < 0) { this._idle(a, 1); return; }
      this._tint(a.can, this._paint.cans[a.seed % 5]);
      this._give(a.can, H_FIXED, -1, K.sx - 0.14, K.sy, K.sz - 0.225, 0, 0);
      a.canDown = true;
    }
    if (!a.parked) { this._handTo(a, true, -0.25, 0.98, 0.24, 7); a.lowTool = true; }
    const cx = K.sx - 0.14, cz = K.sz - 0.225;
    if (a.step === 0) {
      this._look(a, cx, K.sy + 0.06, cz);
      this._handAt(a, false, cx - 0.02, K.sy + 0.07, cz, 11);
      if (a.t > 0.5) { this._give(a.can, H_LEFT, a.i, 0, 0, 0, 0, 0.12); this._next(a); }
    } else if (a.step === 1) {
      this._mouth(a, v);
      this._handTo(a, false, v[0] + 0.02, v[1] - 0.05, v[2] + 0.055, 9);
      a.tgt[HP] = -0.28;
      if (a.t > 1.7) this._next(a);
    } else {
      this._handAt(a, false, cx - 0.02, K.sy + 0.075, cz, 10);
      if (a.t > 0.55) { this._give(a.can, H_FIXED, -1, cx, K.sy, cz, 0, 0.12); a.canDown = true; this._idle(a, 0.8); }
    }
  }

  // ================================================================ the helper
  _helper(a, dt) {
    const K = this.K, S = this._live;
    a.yawTo = S.helper.yaw;
    this._use(a, P_STAND);
    const pause = this._pass.on && a.passLook && this._pass.t > a.passDelay && !a.mid && !a.nav;
    if (pause) { a.t -= dt; a.jobT -= dt; }
    switch (a.job) {
      case D_IDLE: {
        a.chatty = true;
        if (hyp(a.x - S.chop.x, a.z - S.chop.z) > 0.3) { if (!a.nav) this._go(a, S.chop.x, S.chop.z, 1.15); a.t = 0; break; }
        if (a.nav) break;
        this._use(a, a.seed & 2 ? P_HIPS : P_CROSSED);
        a.free = true;
        if (a.t < a.k || pause) break;
        if (S.wrecked) break;
        if (K.call) this._start(a, D_PLATTER);
        else if (K.nRaw === 0 && K.rawHome) this._start(a, D_RAW);
        else if (this._rand() < 0.14) this._start(a, D_WIPE);
        else { this._start(a, D_CHOP); a.k = 9 + this._rand() * 10; }
        break;
      }
      case D_WIPE: this._use(a, P_WIPE); a.tgt[LE] += 0.22 * Math.sin(a.t * 10); a.tgt[RE] -= 0.22 * Math.sin(a.t * 10); if (a.t > 1.8) this._idle(a, 0.6); break;
      case D_CHOP: this._chop(a, dt, pause); break;
      case D_PLATTER: {
        const cook = this._people[R_COOK];
        if (a.step === 0) { this._go(a, S.meet.x, S.meet.z, 1.35); this._next(a); break; }
        if (a.step === 1) { const r = this._there(a); if (r > 0) this._next(a); else if (r < 0) { K.call = false; this._idle(a, 1); } break; }
        if (a.step === 2) {
          a.yawTo = Math.atan2(cook.x - a.x, cook.z - a.z);
          this._use(a, P_CARRY); a.tgt[LR] = a.tgt[RR] = 0.3;
          this._look(a, cook.x, cook.y + 1.4, cook.z);
          const pl = cook.pl;
          if (cook.job === D_DELIVER && cook.step === 3 && pl && pl.at === 1) {
            const th = this._things[pl.th];
            this._handAt(a, true, th.x, th.y + 0.01, th.z + 0.2, 12); this._handAt(a, false, th.x, th.y + 0.01, th.z - 0.2, 12);
            a.n += dt;
            if (a.n > 0.5) { pl.at = 2; a.pl = pl; this._give(pl.th, H_BOTH, a.i, 0, 0, 0, 0, 0.35); K.call = false; a.mid = true; this._next(a); }
          } else if (a.t > 22 || cook.over || !K.call) this._idle(a, 0.5);
          break;
        }
        if (a.pl) this._carryPose(a);
        if (a.step === 3) { if (a.t > 0.35) { this._go(a, S.drop.x, S.drop.z, 1.2); this._next(a); } } else if (a.step === 4) { if (this._there(a)) this._next(a); } else if (a.step === 5) {
          a.yawTo = S.drop.yaw;
          this._platterSpot(S);
          if (a.t > 0.35) { this._bend(a, 0.26); this._handAt(a, true, K.px - 0.2, K.py + 0.01, K.pz - 0.09, 10); this._handAt(a, false, K.px + 0.2, K.py + 0.01, K.pz - 0.09, 10); this._look(a, K.px, K.py, K.pz); }
          if (a.t > 0.9) { if (a.pl) this._swapPlatters(a.pl, a); this._next(a); }
        } else if (a.step === 6) {
          if (a.t > 0.4) { if (!a.pl) { this._idle(a, 0.5); break; } this._go(a, S.left.x, S.left.z, 1.15); this._next(a); }
        } else if (a.step === 7) { if (this._there(a)) this._next(a); } else {
          a.yawTo = 0;
          this._bend(a, 0.34); this._handAt(a, true, K.sx - 0.2, K.sy + 0.01, K.sz - 0.09, 10); this._handAt(a, false, K.sx + 0.2, K.sy + 0.01, K.sz - 0.09, 10);
          if (a.t > 0.6) { if (a.pl) { a.pl.at = 0; this._give(a.pl.th, H_FIXED, -1, K.sx, K.sy, K.sz, 0, 0.2); a.pl = null; } this._idle(a, 0.3); }
        }
        break;
      }
      case D_RAW: {
        // the empty tray goes to the coach and comes back full
        if (a.step === 0) { this._go(a, S.meet.x, S.meet.z, 1.2); this._next(a); break; }
        if (a.step === 1) { const r = this._there(a); if (r > 0) this._next(a); else if (r < 0) this._idle(a, 4); break; }
        if (a.step === 2 || a.step === 6) {
          a.yawTo = 0;
          this._bend(a, 0.3); this._handAt(a, true, K.rx - 0.16, K.ry + 0.01, K.rz - 0.09, 11); this._handAt(a, false, K.rx + 0.16, K.ry + 0.01, K.rz - 0.09, 11);
          this._look(a, K.rx, K.ry, K.rz);
          if (a.t < 0.75) break;
          if (a.step === 2) {
            if (K.nRaw > 0) { this._idle(a, 0.5); break; }
            K.rawHome = false; K.rawBy = a.i; this._give(K.rawTray, H_BOTH, a.i, 0, 0, 0, 0, 0.3); this._next(a);
          } else { K.rawHome = true; K.rawBy = -1; this._give(K.rawTray, H_FIXED, -1, K.rx, K.ry, K.rz, Math.PI / 2, 0.25); this._stats.trips++; this._idle(a, 0.4); }
          break;
        }
        this._carryPose(a);
        if (a.step === 3) { if (a.t > 0.3) { this._go(a, S.coachDoor.x, S.coachDoor.z, 1.25); a.n = 0; this._next(a); } } else if (a.step === 4) {
          if (!this._there(a)) { a.t = 0; break; }
          a.yawTo = S.coachDoor.yaw;
          this._use(a, P_LEAN);
          this._handTo(a, true, -0.2, 0.98, 0.42, 8); this._handTo(a, false, 0.2, 0.98, 0.42, 8);
          if (a.t > 1.8 && !a.n) { a.n = 1; this._fillRaw(RAW_N); }
          if (a.t > 3) { this._go(a, S.meet.x, S.meet.z, 1.15); this._next(a); }
        } else if (a.step === 5) { const r = this._there(a); if (r > 0) this._next(a); else if (r < 0) { this._go(a, S.meet.x, S.meet.z, 1.15); } }
        break;
      }
      default: this._idle(a, 0.5); break;
    }
  }

  _knifeDown() {
    const K = this.K;
    this._give(K.knife, H_FIXED, -1, K.cx - 0.15, K.cy + 0.008, K.cz, 0.5, 0.2);
  }

  _chop(a, dt, pause) {
    const K = this.K, S = this._live;
    if (hyp(a.x - S.chop.x, a.z - S.chop.z) > 0.3) { if (!a.nav) this._go(a, S.chop.x, S.chop.z, 1.15); a.t = 0; return; }
    if (a.nav) return;
    this._use(a, P_WORK);
    a.busy = true; a.chatty = a.step === 0;
    // step across to the board
    if (K.knife >= 0 && this._things[K.knife].hold !== H_RIGHT) {
      this._handAt(a, true, K.cx - 0.14, K.cy + 0.03, K.cz - 0.03, 12);
      if (a.t > 0.4) this._give(K.knife, H_RIGHT, a.i, 0, 0, 0, 0, 0.12);
      return;
    }
    if (a.step === 1) {
      // knife down first, then the next job
      this._handAt(a, true, K.cx - 0.15, K.cy + 0.03, K.cz - 0.02, 13);
      if (a.t > 0.32) { this._knifeDown(); this._idle(a, 0.2); }
      return;
    }
    const slide = 0.05 * Math.sin(a.time * 0.6), beat = pause ? 0.4 : Math.abs(Math.sin(a.time * 9));
    this._handAt(a, true, K.cx - 0.03 + slide, K.cy + 0.055 + 0.05 * beat, K.cz - 0.13, 24);
    this._handAt(a, false, K.cx + 0.075 + slide, K.cy + 0.045, K.cz - 0.03, 12);
    this._look(a, K.cx, K.cy, K.cz);
    if (!pause) K.chop += dt;
    this._heap(Math.min(1, K.chop / 14));
    if (K.chop > 16) { K.chop = 0; K.salad = 1; }
    if (a.t > a.k || (a.t > 1.5 && (K.call || (K.nRaw === 0 && K.rawHome)))) this._next(a);
  }

  // ================================================================ the serving table
  /** Server's own place along the table, `lx` metres left of its middle. */
  _along(a, lx) {
    const S = this._live, V = S.serving;
    this._on(V, lx, 0, this._v);
    const x = this._v[0];
    a.yawTo = S.server.yaw;
    if (Math.abs(a.x - x) < 0.07 && !a.nav) return true;
    if (!a.nav) this._slide(a, x, S.server.z, 0.7);
    return false;
  }

  _headOfQueue() {
    const by = this._live.queue[0].by;
    if (by < 0) return null;
    const g = this._people[by];
    return g.active && g.job === D_QUEUE && g.step === 2 && g.q === 0 && !g.over ? g : null;
  }

  _server(a, dt) {
    const K = this.K, S = this._live;
    this._use(a, P_STAND);
    a.yawTo = S.server.yaw;
    const watching = this._pass.on && a.passLook && this._pass.t > a.passDelay;
    if (watching && !a.mid && !a.nav) { a.t -= dt; a.jobT -= dt; }
    if (a.job === D_IDLE) {
      a.chatty = true; a.free = !this._headOfQueue();
      const g = this._headOfQueue();
      this._use(a, g ? P_HIPS : a.seed & 1 ? P_CROSSED : P_HIPS);
      if (S.wrecked) return;
      if (a.nav) return;
      if (Math.abs(a.z - S.server.z) > 0.25 || Math.abs(a.x - S.server.x) > 0.9) { this._go(a, S.server.x, S.server.z, 1.1); return; }
      const h = this._people[R_HELPER];
      if (h.active && h.job === D_PLATTER && h.step > 2 && h.step < 7) this._along(a, -0.12); // room for the platter
      if (watching || a.t < a.k) return;
      const stock = this._portions() > 0 && K.bunN > 0 && K.plates > 0 && K.bunHome;
      if (g && stock) { this._start(a, D_SERVE); a.k = g.i; K.handTo = -1; return; }
      if ((K.bunN <= 0 || K.plates <= 0) && K.bunHome) { this._start(a, D_BUNS); return; }
      if (g && a.t > 2) {
        // people waiting and nothing to give them: open hands, and a look at the cook
        const c = this._people[R_COOK];
        this._arms(a, (a.time % 9) < 2.2 ? P_SHRUG : P_HIPS);
        this._look(a, c.x, c.y + 1.4, c.z);
        a.chatty = false;
      } else if (a.t > a.k + 4 && this._rand() < dt * 0.25) this._start(a, D_ARRANGE);
      return;
    }
    if (a.job === D_ARRANGE) {
      a.busy = true;
      this._use(a, P_WORK);
      const s = a.t * 1.7;
      this._handAt(a, true, K.bx - 0.1 + 0.05 * Math.sin(s), K.by + 0.07, K.bz - 0.12, 7); this._handAt(a, false, K.bx + 0.14 + 0.04 * Math.sin(s * 1.3), K.by + 0.07, K.bz - 0.12, 7);
      this._look(a, K.bx, K.by, K.bz);
      if (a.t > 2.6 || this._headOfQueue()) this._idle(a, 1);
      return;
    }
    if (a.job === D_BUNS) { this._bunTrip(a); return; }
    if (a.job !== D_SERVE) { this._idle(a, 0.5); return; }

    // one plate, step by step
    const g = this._people[a.k], pace = K.style.pace;
    const gone = !g.active || g.q !== 0 || g.over || g.job !== D_QUEUE;
    if (gone && a.step < 10) {
      // the guest has left the line: the plate waits for the next one
      if (a.plate < 0) { this._idle(a, 0.3); return; }
      const h = this._headOfQueue();
      if (h) a.k = h.i;
      else {
        this._handTo(a, false, 0.14, 1.02, 0.34, 9);
        if (a.t > 25) { this._dropPlate(a.plate); a.plate = -1; this._serverTool(a, false); this._idle(a, 0.3); }
        a.jobT = Math.min(a.jobT, 60);
        return;
      }
    }
    a.busy = true; a.mid = a.step > 0 && a.step !== 10;
    this._use(a, P_WORK);
    if (a.plate >= 0 && a.step < 10) this._handTo(a, false, 0.13, 1.03, 0.33, 10);
    const plate = a.plate >= 0 ? this._things[a.plate] : null;
    const px = plate ? plate.x : 0, py = plate ? plate.y + 0.03 : 0, pz = plate ? plate.z : 0;
    switch (a.step) {
      case 0: if (this._along(a, -0.34)) this._next(a); break;
      case 1:
        this._look(a, K.tx, K.ty, K.tz);
        if (a.plate >= 0) {
          // over to the left hand
          this._handTo(a, false, 0.10, 1.03, 0.30, 12); this._handTo(a, true, 0.02, 1.05, 0.30, 12);
          if (a.t > 0.38) { this._give(a.plate, H_LEFT, a.i, 0, 0, 0, 0, 0.16); this._next(a); }
          break;
        }
        this._handAt(a, true, K.tx + 0.06, K.ty + K.plates * 0.0075 + 0.01, K.tz - 0.09, 13);
        if (a.t > 0.42 * pace) {
          a.plate = this._takeThing(T_PLATE);
          if (a.plate < 0) { this._idle(a, 1); break; }
          const th = this._things[a.plate];
          th.x = K.tx; th.y = K.ty + K.plates * 0.0075; th.z = K.tz; th.fresh = false;
          K.plates--;
          this._give(a.plate, H_RIGHT, a.i, 0, 0, 0, 0, 0.12);
          a.t = 0;
        }
        break;
      case 2: if (this._along(a, 0.24)) this._next(a); break;
      case 3: {
        // a bun, if the food goes in one
        const pl = this._servePlatter();
        a.n = -1;
        if (pl) for (let k = 0; k < PLATTER_N; k++) if (pl.items[k] >= 0) { a.n = k; break; }
        if (a.n < 0) { if (a.t > 30) { this._dropPlate(a.plate); a.plate = -1; this._idle(a, 0.5); } const c = this._people[R_COOK]; this._look(a, c.x, c.y + 1.4, c.z); a.jobT = Math.min(a.jobT, 60); break; }
        a.food = pl.items[a.n];
        if (plate.bunB >= 0) { a.step = 5; a.t = 0; break; } // the bun is there already
        if (!HAS_BUN[this._things[a.food].kind] || K.bunN <= 0) { a.step = 5; a.t = 0; break; }
        let b = -1;
        for (let k = 0; k < BUN_N; k++) if (K.buns[k] >= 0) { b = k; break; }
        const th = this._things[K.buns[b]];
        this._look(a, th.x, th.y, th.z);
        this._handAt(a, true, th.x, th.y + 0.05, th.z, 13);
        if (a.t > 0.4 * pace) {
          plate.bunB = K.buns[b]; plate.bunT = th.bunT; K.buns[b] = -1; K.bunN--;
          this._give(plate.bunB, H_RIGHT, a.i, 0, -0.06, 0.01, 0, 0.1); this._give(plate.bunT, H_RIGHT, a.i, 0, -0.04, 0.01, 0, 0.1);
          this._next(a);
        }
        break;
      }
      case 4:
        this._look(a, px, py, pz);
        this._handAt(a, true, px - 0.02, py + 0.08, pz + 0.01, 13);
        if (a.t > 0.38 * pace) {
          this._shapeBun(plate.bunB, plate.bunT, this._things[a.food].kind);
          this._give(plate.bunB, H_THING, a.plate, -0.026, 0.018, 0, 0.5, 0.12);
          this._give(plate.bunT, H_THING, a.plate, 0.05, 0.02, 0.03, 0.9, 0.12);
          this._next(a);
        }
        break;
      case 5: {
        const th = this._things[a.food];
        this._serverTool(a, true, T_TONGS);
        this._look(a, th.x, th.y, th.z);
        this._tipAt(a, th.x, th.y, th.z, 13);
        if (a.t > 0.42 * pace && this._tipThere(a) || a.t > 1) {
          // gone since (another platter, or the dog): look again
          if (!this._offPlatter(a.food)) { a.food = -1; a.step = 3; a.t = 0; break; }
          this._give(a.food, H_TIP, a.i, 0, 0.008, 0, th.yaw, 0.1);
          this._next(a);
        }
        break;
      }
      case 6:
        this._look(a, px, py, pz);
        this._tipAt(a, px - 0.03, py + 0.05, pz, 12);
        if (a.t > 0.42 * pace) {
          plate.item = a.food; a.food = -1;
          this._give(plate.item, H_THING, a.plate, plate.bunB >= 0 ? -0.026 : 0, (plate.bunB >= 0 ? 0.036 : 0.018) + 0.012, 0, 0.5, 0.12);
          this._next(a);
        }
        break;
      case 7: {
        // red or yellow, straight onto the food
        this._serverTool(a, false);
        const b = K.bottles[a.seed + this._stats.served & 1], th = this._things[b], q = a.seed + this._stats.served & 1;
        if (a.t < 0.36) { this._look(a, th.x, th.y, th.z); this._handAt(a, true, K["q" + q], K.qy + 0.03, K["w" + q], 13); if (a.t > 0.28 && th.hold !== H_RIGHT) this._give(b, H_RIGHT, a.i, 0, -0.03, 0.02, 0, 0.1); } else if (a.t < 1.15) {
          this._look(a, px, py, pz);
          this._handAt(a, true, px - 0.03 + 0.02 * Math.sin(a.t * 14), py + 0.17, pz - 0.03, 13);
          if (th.hold === H_RIGHT) th.opitch = 2.5 * smooth01((a.t - 0.36) / 0.25);
          if (a.t > 0.8 && plate.sauce < 0 && plate.bunB >= 0) {
            plate.sauce = this._takeThing(T_SAUCE);
            if (plate.sauce >= 0) { this._tint(plate.sauce, q ? this._paint.mustard : this._paint.ketchup); this._give(plate.sauce, H_THING, a.plate, -0.026, 0.066, 0, 0, 0); }
          }
        } else {
          th.opitch = 2.5 * (1 - smooth01((a.t - 1.15) / 0.2));
          this._handAt(a, true, K["q" + q], K.qy + 0.03, K["w" + q], 13);
          if (a.t > 1.5) { this._give(b, H_FIXED, -1, K["q" + q], K.qy, K["w" + q], 0, 0.1); this._next(a); }
        }
        break;
      }
      case 8:
        this._serverTool(a, true, T_SPOON);
        if (a.t < 0.45) { this._look(a, K.ux, K.uy, K.uz); this._tipAt(a, K.ux, K.uy + 0.1, K.uz, 13); } else {
          if (plate.dish < 0) { plate.dish = this._takeThing(T_SIDE); if (plate.dish >= 0) this._give(plate.dish, H_TIP, a.i, 0, 0.01, 0, 0, 0); else { this._next(a); break; } }
          this._look(a, px, py, pz);
          this._tipAt(a, px + 0.05, py + 0.05, pz + 0.01, 12);
          if (a.t > 0.95) { this._give(plate.dish, H_THING, a.plate, 0.062, 0.016, 0.01, 0, 0.12); this._next(a); }
        }
        break;
      case 9:
        this._serverTool(a, false);
        if (plate.bunT < 0) { this._next(a); break; }
        this._look(a, px, py, pz);
        this._handAt(a, true, px, py + 0.09, pz, 13);
        if (a.t > 0.34 && a.n !== -2) { a.n = -2; this._restack(a.plate, 0.2); }
        if (a.t > 0.6) this._next(a);
        break;
      case 10: {
        // hand it across the table
        const lx = clamp((g.x - S.serving.x) * Math.cos(S.serving.yaw), -0.5, 0.45);
        this._look(a, g.x, g.y + 1.5 * g.scale, g.z);
        if (a.t < 0.05 || a.nav) { this._handTo(a, false, 0.13, 1.03, 0.33, 10); if (!this._along(a, lx)) break; }
        const mz = (a.z + g.z) / 2 - 0.1;
        this._bend(a, 0.4);
        this._handAt(a, false, clamp(g.x, a.x - 0.35, a.x + 0.35), a.y + 1.08, mz, 9);
        this._armR(a, P_STAND);
        if (a.t > 0.4) { K.handing = a.plate; K.handTo = g.i; }
        if (a.plate < 0) { this._stats.served++; this._next(a); } else if (a.t > 9 || gone) { K.handing = -1; K.handTo = -1; a.step = 3; a.t = 0; if (gone) a.k = -1; if (a.k < 0) { this._dropPlate(a.plate); a.plate = -1; this._idle(a, 0.3); } }
        break;
      }
      default:
        a.busy = false; a.mid = false;
        this._use(a, P_STAND);
        this._look(a, g.x, g.y + 1.5 * g.scale, g.z);
        if (a.t > 0.9 * pace) this._idle(a, 0.2);
        break;
    }
  }

  /** Tongs or the salad spoon come to hand from the table when they are needed. */
  _serverTool(a, on, kind = T_TONGS) {
    if (a.tool >= 0 && (!on || this._things[a.tool].kind !== kind)) { this._drop(a.tool); a.tool = -1; }
    if (on && a.tool < 0) { a.tool = this._takeThing(kind); a.parked = false; a.toolNew = true; this._give(a.tool, H_RIGHT, a.i, 0, 0, 0, 0, 0); }
  }

  /** Out of buns or plates: the basket goes to the coach and comes back full. */
  _bunTrip(a) {
    const K = this.K, S = this._live;
    if (a.step === 0) { if (this._along(a, 0.12)) this._next(a); return; }
    if (a.step === 1 || a.step === 5) {
      this._use(a, P_WORK);
      this._bend(a, 0.24); this._handAt(a, true, K.bx - 0.21, K.by + 0.02, K.bz - 0.09, 11); this._handAt(a, false, K.bx + 0.21, K.by + 0.02, K.bz - 0.09, 11);
      this._look(a, K.bx, K.by, K.bz);
      if (a.t < 0.7) return;
      if (a.step === 1) { K.bunHome = false; this._give(K.bunTray, H_BOTH, a.i, 0, 0, 0, 0, 0.3); this._next(a); } else { K.bunHome = true; this._give(K.bunTray, H_FIXED, -1, K.bx, K.by, K.bz, S.serving.yaw, 0.25); this._stats.trips++; this._idle(a, 0.3); }
      return;
    }
    this._carryPose(a);
    const D = S.coachDoor2 || S.coachDoor;
    if (a.step === 2) { if (a.t > 0.3) { this._go(a, D.x, D.z, 1.3); a.n = 0; this._next(a); } } else if (a.step === 3) {
      if (!this._there(a)) { a.t = 0; return; }
      a.yawTo = D.yaw;
      this._use(a, P_LEAN);
      this._handTo(a, true, -0.2, 0.98, 0.42, 8); this._handTo(a, false, 0.2, 0.98, 0.42, 8);
      if (a.t > 1.6 && !a.n) { a.n = 1; this._fillBuns(BUN_N); K.plates = STACK_N; K.salad = 1; }
      if (a.t > 2.6) { this._on(S.serving, 0.12, 0, this._v); this._go(a, this._v[0], S.server.z, 1.2); this._next(a); }
    } else if (a.step === 4) { const r = this._there(a); if (r) { if (r < 0) { this._go(a, S.server.x, S.server.z, 1.1); return; } a.yawTo = S.server.yaw; if (this._along(a, 0.12)) this._next(a); } }
  }

  // ================================================================ drinks
  _host(a, dt) {
    const K = this.K, S = this._live;
    this._use(a, P_STAND);
    a.yawTo = S.host.yaw;
    const watching = this._pass.on && a.passLook && this._pass.t > a.passDelay;
    if (watching && !a.mid && !a.nav) { a.t -= dt; a.jobT -= dt; }
    const cz = S.cooler.z, cy = S.cooler.y + Math.min(S.cooler.h, COOLER_TOP);
    if (a.job === D_IDLE) {
      a.chatty = true; a.free = true;
      if (hyp(a.x - S.host.x, a.z - S.host.z) > 0.3) { if (!a.nav) this._go(a, S.host.x, S.host.z, 1.1); a.t = 0; return; }
      if (a.nav) return;
      this._use(a, a.time % 40 < 20 ? P_HIPS : P_CROSSED);
      if (S.wrecked || watching || a.t < a.k) return;
      const w = S.drink && S.drink.by >= 0 ? this._people[S.drink.by] : null;
      if (K.cans <= 0) { this._start(a, D_CANS); return; }
      if (w && w.active && w.job === D_DRINK && w.step === 1 && !w.over && this._there(w) > 0) { this._start(a, D_POUR); a.k = w.i; K.canFor = w.i; return; }
      if (a.t > 9) {
        // nobody at the cooler: take one round to somebody without
        let best = null;
        for (let b_ = 0, b; (b = this._people[b_]); b_++) if (b.active && b.role === R_GUEST && !b.over && b.can < 0 && b.thirst > 0.45 && b.offer < 0 && ((b.job === D_ROPE && b.step === 1) || (b.job === D_CHAIR && b.step === 2)) && b.k - b.t > 9 && (!best || b.thirst > best.thirst)) best = b;
        if (best) { this._start(a, D_ROUND); a.k = best.i; best.offer = a.i; }
        else a.t = 4;
      }
      return;
    }
    if (a.job === D_POUR || a.job === D_ROUND) {
      const g = this._people[a.k];
      const gone = !g.active || g.over || (a.job === D_POUR ? g.job !== D_DRINK : g.offer !== a.i);
      if (gone && a.step < 6) { K.canFor = -1; if (g.offer === a.i) g.offer = -1; if (a.can >= 0) { this._drop(a.can); a.can = -1; K.cans++; } this._idle(a, 0.5); return; }
      a.busy = true; a.mid = a.step < 3;
      if (a.step === 0) {
        // down to the cooler
        this._use(a, P_COOLER);
        this._look(a, S.cooler.x, cy, cz);
        this._handAt(a, true, S.cooler.x - 0.12, cy - 0.02, cz - 0.02, 9);
        if (a.t > 0.95) {
          a.can = this._takeThing(T_CAN);
          if (a.can < 0) { K.canFor = -1; g.offer = -1; this._idle(a, 2); return; }
          this._tint(a.can, this._paint.cans[(a.seed + K.cans) % 5]);
          K.cans--;
          this._give(a.can, H_RIGHT, a.i, 0, 0, 0, 0, 0);
          a.canDown = false;
          this._next(a);
        }
        return;
      }
      if (a.step === 1) { this._handTo(a, true, -0.14, 1.0, 0.36, 9); if (a.t > 0.5) { if (a.job === D_ROUND) { this._approach(a, g); a.step = 2; } else a.step = 3; a.t = 0; } return; }
      if (a.step === 2) { this._handTo(a, true, -0.16, 1.0, 0.34, 9); const r = this._there(a); if (r > 0) { a.step = 3; a.t = 0; } else if (r < 0) { g.offer = -1; this._idle(a, 0.5); this._drop(a.can); a.can = -1; K.cans++; } return; }
      a.yawTo = Math.atan2(g.x - a.x, g.z - a.z);
      this._look(a, g.x, g.y + (g.sitting ? 1.15 : 1.5) * g.scale, g.z);
      if (a.step === 3) {
        this._bend(a, 0.26);
        this._handAt(a, true, (a.x + g.x) / 2, a.y + (g.sitting ? 0.92 : 1.06), (a.z + g.z) / 2, 9);
        a.held = a.t > 0.45;
        if (a.can < 0) { a.held = false; K.canFor = -1; g.offer = -1; this._next(a); } else if (a.t > 6) { a.held = false; g.offer = -1; K.canFor = -1; this._drop(a.can); a.can = -1; K.cans++; this._idle(a, 0.5); }
        return;
      }
      a.busy = false; a.mid = false;
      if (a.t > 0.9) this._idle(a, 1.5);
      return;
    }
    if (a.job === D_CANS) {
      // the cooler is empty: fetch a full box
      const own = K.crate >= 0 && this._things[K.crate].hold === H_BOTH;
      if (own) { this._use(a, P_CARRY); a.handsFull = true; this._handTo(a, true, -0.24, 0.94, 0.3, 9); this._handTo(a, false, 0.24, 0.94, 0.3, 9); }
      const D = S.coachDoor2 || S.coachDoor;
      if (a.step === 0) {
        if (K.crate >= 0 && !own) { this._use(a, P_COOLER); a.yawTo = Math.atan2(K.crateX - a.x, K.crateZ - a.z); if (a.t > 0.8) this._give(K.crate, H_BOTH, a.i, 0, 0, 0, 0, 0.4); return; }
        this._go(a, D.x, D.z, 1.25); this._next(a);
      } else if (a.step === 1) {
        if (!this._there(a)) { a.t = 0; return; }
        a.yawTo = D.yaw;
        if (!own) this._use(a, P_LEAN);
        if (a.t > 1.6 && !own) { K.crate = this._takeThing(T_CRATE); if (K.crate >= 0) this._give(K.crate, H_BOTH, a.i, 0, 0, 0, 0, 0); }
        if (a.t > 2.3) { this._go(a, S.host.x, S.host.z, 1.0); this._next(a); }
      } else if (a.step === 2) { const r = this._there(a); if (r > 0) this._next(a); else if (r < 0) this._go(a, S.host.x, S.host.z, 1.0); } else {
        if (own) {
          K.crateX = S.host.x - 0.62; K.crateZ = S.host.z - 0.05;
          a.yawTo = Math.atan2(K.crateX - a.x, K.crateZ - a.z);
          if (a.t > 0.3) { this._use(a, P_COOLER); const low = 0.94 - 0.55 * smooth01((a.t - 0.3) / 0.6); this._handTo(a, true, -0.22, low, 0.46, 12); this._handTo(a, false, 0.22, low, 0.46, 12); }
          if (a.t < 1.05) return;
          this._give(K.crate, H_FIXED, -1, K.crateX, S.ground(K.crateX, K.crateZ), K.crateZ, a.yaw, 0.25);
          K.cans = 14; this._stats.trips++; a.t = 0; a.step = 4;
          return;
        }
        if (a.t < 0.8) { this._use(a, P_COOLER); return; }
        this._idle(a, 1);
      }
      return;
    }
    this._idle(a, 1);
  }

  /** Walk up to somebody: from behind at the rope, from the side at a chair. */
  _approach(a, g) {
    const s = g.sitting ? this._live.seats[g.seat] : null;
    if (s) this._go(a, s.ax + 0.35, s.az, 1.1);
    else this._go(a, g.x - Math.sin(g.yaw) * 0.64, g.z - Math.cos(g.yaw) * 0.64, 1.1);
  }

  // ================================================================ guests and children
  _guest(a, dt) {
    const S = this._live;
    a.yawTo = a.nav ? a.yaw : a.yawTo;
    switch (a.job) {
      case D_IDLE: a.free = true; a.chatty = true; this._use(a, a.seed & 1 ? P_POCKETS : P_CROSSED); if (a.can >= 0 || a.plate >= 0) this._armR(a, P_STAND); if (a.t > a.k && !a.nav) this._guestNext(a); break;
      case D_ROPE: this._atRope(a); break;
      case D_CHAIR: this._inChair(a); break;
      case D_QUEUE: this._inQueue(a); break;
      case D_EAT: this._eat(a, dt); break;
      case D_BIN: this._toBin(a); break;
      case D_DRINK: this._getDrink(a); break;
      case D_VISIT: this._visit(a); break;
      case D_PET: this._pet(a); break;
      case D_BALL: this._playBall(a); break;
      case D_CHASE: this._chase(a); break;
      default: this._idle(a, 1); break;
    }
    if (S) this._holding(a, dt);
  }

  _guestNext(a) {
    const S = this._live, K = this.K;
    if (S.wrecked) { a.k = 3; a.t = 0; return; }
    this._leaveSpot(a); this._leaveSeat(a); this._leaveQueue(a); a.sitting = 0;
    if (a.plate >= 0) { this._start(a, this._things[a.plate].item >= 0 ? D_EAT : D_BIN); return; }
    if (a.hunger > 0.6 && (this._portions() > 0 || K.nOn > 0 || K.nRaw > 0)) {
      const q = this._queueEnd();
      if (q >= 0 && (this._portions() + K.nDone > q || a.hunger > 0.8)) { a.q = q; S.queue[q].by = a.i; this._start(a, D_QUEUE); return; }
    }
    if (a.can >= 0 && a.sips <= 0) { this._start(a, D_BIN); return; }
    if (a.thirst > 0.75 && a.can < 0 && this._vacant(S.drink, a)) { S.drink.by = a.i; this._start(a, D_DRINK); return; }
    const r = this._rand();
    if (a.role === R_KID) {
      if (r < 0.55 && S.play.length > 1 && a.i !== this._thirdKid()) { this._start(a, D_BALL); return; }
      if (r < 0.75) { this._start(a, D_CHASE); return; }
      if (r < 0.87 && this._dog.on && !this._dog.walk) { this._start(a, D_PET); return; }
    } else {
      if (r < 0.17 && a.can < 0) for (const s of S.visit) if (s.by < 0) { this._claimSpot(a, s); this._start(a, D_VISIT); return; }
      if (r < 0.24 && a.can < 0 && this._dog.on && !this._dog.walk) { this._start(a, D_PET); return; }
      if (r < 0.46) { const s = this._freeSeat(a, false, 0, true); if (s >= 0) { this._claimSeat(a, s); this._start(a, D_CHAIR); a.k = 25 + this._rand() * 35; return; } }
    }
    let s = this._freeRope((this._rand() * 97) | 0);
    if (!s) for (const b of S.back) if (b.by < 0) { s = b; break; } // no room at the rope: watch from behind
    if (s) { this._claimSpot(a, s); this._start(a, D_ROPE); a.k = 12 + this._rand() * 26; } else { this._start(a, D_IDLE); a.k = 4; }
  }

  _thirdKid() { let n = 0; for (let a_ = 0, a; (a = this._people[a_]); a_++) if (a.active && a.role === R_KID && ++n === 3) return a.i; return -1; }

  /** First free place behind everybody already in line, -1 when the line is full. */
  _queueEnd() {
    const Q = this._live.queue;
    let q = 0;
    for (let k = 0; k < Q.length; k++) if (Q[k].by >= 0) q = k + 1;
    return q < Q.length ? q : -1;
  }

  _atRope(a) {
    const s = a.spot;
    if (!s) { this._idle(a, 0.3); return; }
    if (a.step === 0) { if (!a.n) { a.n = 1; this._go(a, s.x, s.z, 1.0 + 0.25 * (a.seed % 7) / 7); } const r = this._there(a); if (r > 0) this._next(a); else if (r < 0) { this._leaveSpot(a); this._idle(a, 1); } return; }
    a.yawTo = 0; a.free = true; a.chatty = true;
    const look = ((a.seed >>> 3) + ((a.time / 17) | 0)) % 4;
    this._use(a, look === 0 ? P_CROSSED : look === 1 ? P_POCKETS : look === 2 ? P_HIPS : P_STAND);
    if (a.can >= 0) { this._armR(a, P_STAND); if (look === 0) this._armL(a, P_POCKETS); }
    if (this._takeOffer(a)) return;
    if (a.role === R_KID && this._pass.on && a.passLook && !a.passCheer) { a.tgt[BOB] += 0.05 * Math.max(0, Math.sin(a.time * 9)); }
    if (a.t > a.k || (a.hunger > 0.7 && a.t > 5 && this._portions() > 0 && this._queueEnd() >= 0)) this._idle(a, 0.2);
  }

  /** The host has brought a can: turn to them and take it. */
  _takeOffer(a) {
    if (a.offer < 0) return false;
    const h = this._people[a.offer];
    if (!h.active || h.over || h.job !== D_ROUND || h.k !== a.i) { a.offer = -1; return false; }
    if (h.step !== 3) { a.t = Math.min(a.t, a.k - 6); return false; }
    a.free = false; a.busy = true;
    if (!a.sitting) a.yawTo = Math.atan2(h.x - a.x, h.z - a.z);
    this._look(a, h.x, h.y + 1.5, h.z);
    this._takeCan(a, h);
    return true;
  }
  _takeCan(a, h) {
    if (!h.held || h.can < 0) return;
    const th = this._things[h.can];
    this._handAt(a, true, th.x, th.y + 0.06, th.z, 11);
    if (!a.sitting) this._bend(a, 0.24);
    a.reach += 0.016;
    if (a.wR > 0.95 && hyp(a.handR[0] - th.x, a.handR[2] - th.z) < 0.12 || a.reach > 1.3) {
      a.can = h.can; h.can = -1; a.canDown = false; a.sips = 5; a.thirst = 0; a.offer = -1; a.reach = 0;
      this._give(a.can, H_RIGHT, a.i, 0, 0, 0, 0, 0.2);
    }
  }

  _inChair(a) {
    const s = a.seat >= 0 ? this._live.seats[a.seat] : null;
    if (!s || !s.ok) { a.sitting = 0; this._leaveSeat(a); this._idle(a, 0.3); return; }
    if (a.step < 2) { if (this._sitDown(a, s)) { a.t = 0; a.step = 2; } return; }
    if (a.step === 2) {
      this._use(a, P_CHAIR); a.chatty = true; a.yawTo = s.yaw;
      if (this._takeOffer(a)) return;
      if (a.t > a.k || (a.hunger > 0.8 && a.t > 8 && this._portions() > 1 && this._queueEnd() >= 0)) this._next(a);
      return;
    }
    if (this._standUp(a, s)) { this._leaveSeat(a); this._idle(a, 0.2); }
  }

  /** Walk to the seat, step in, and settle. True once seated. */
  _sitDown(a, s) {
    if (a.step === 0) {
      if (!a.n) { a.n = 1; this._go(a, s.ax, s.az, 1.05); }
      const r = this._there(a);
      if (r > 0) { this._next(a); this._slide(a, s.x, s.z, 0.52); a.yawTo = s.yaw; } else if (r < 0) { this._leaveSeat(a); this._start(a, a.job === D_EAT ? D_EAT : D_IDLE); a.tried++; a.k = 0.5; }
      return false;
    }
    a.yawTo = s.yaw;
    const left = hyp(a.gx - a.x, a.gz - a.z);
    if (s.kind === "bench" && left > 0.12) {
      // over the bench, one leg at a time
      const first = left > 0.3;
      a.tgt[first ? HL : HR] = 1.15; a.tgt[first ? KL : KR] = 1.35;
    }
    if (left < 0.14 || this._there(a)) { a.sitting = 1; this._use(a, s.kind === "chair" ? P_CHAIR : P_SIT); }
    return this._there(a) !== 0 && a.t > 1.1;
  }

  /** Up and clear of the seat. True once standing free. */
  _standUp(a, s) {
    if (a.sitting) { a.sitting = 0; a.t = 0; this._slide(a, s.ax, s.az, 0.5); a.yawTo = s.yaw; }
    a.yawTo = s.yaw;
    if (s.kind === "bench" && a.nav) { const first = a.t < 0.5; a.tgt[first ? HR : HL] = 1.15; a.tgt[first ? KR : KL] = 1.35; }
    if (a.t < 0.45) a.tgt[SB] += 0.35;
    return this._there(a) !== 0 && a.t > 0.7;
  }

  _inQueue(a) {
    const S = this._live, Q = S.queue, K = this.K;
    if (a.q < 0) { this._idle(a, 0.5); return; }
    const s = Q[a.q];
    if (a.step === 0) { this._go(a, s.x, s.z, 1.15); this._next(a); return; }
    if (a.step === 1) { const r = this._there(a); if (r > 0) this._next(a); else if (r < 0) { this._leaveQueue(a); this._idle(a, 3); } return; }
    a.yawTo = s.yaw; a.chatty = true;
    a.free = this._pass.on && a.passLook; // turn round for the car, then back to the food
    this._use(a, a.seed & 1 ? P_POCKETS : a.seed & 2 ? P_CROSSED : P_STAND);
    if (a.step === 2) {
      if (a.q > 0 && !a.onCar && (this._frame + a.i) % 6 === 0 && this._vacant(Q[a.q - 1], a, true)) {
        s.by = -1; a.q--; Q[a.q].by = a.i;
        this._slide(a, Q[a.q].x, Q[a.q].z, 0.8);
        return;
      }
      if (a.nav) return;
      if (a.q === 0 && K.handTo === a.i && K.handing >= 0) { this._next(a); return; }
      if (a.talk < 0 && !a.onCar) this._look(a, this._live.serving.x, this._live.serving.y + 0.8, this._live.serving.z);
      if (a.jobT > 110) { this._leaveQueue(a); a.hunger = 0.5; this._idle(a, 0.5); }
      return;
    }
    // take the plate
    if (K.handTo !== a.i || K.handing < 0) { a.step = 2; a.t = 0; return; }
    const th = this._things[K.handing];
    a.busy = true; a.free = false; a.mid = true;
    this._use(a, P_WORK); this._armR(a, P_STAND);
    this._look(a, th.x, th.y, th.z);
    // half a step up to the table, and reach
    if (!a.n) { a.n = 1; this._slide(a, a.x, Math.min(a.z, S.serving.z + S.serving.hz + 0.27), 0.7); }
    this._bend(a, 0.32);
    this._handAt(a, false, th.x, th.y - 0.02, th.z + 0.08, 11);
    if (a.t > 0.6 && (hyp(a.handL[0] - th.x, a.handL[2] - th.z) < 0.2 || a.t > 1.4)) {
      a.plate = K.handing; this._people[R_SERVER].plate = -1; K.handing = -1; K.handTo = -1;
      this._give(a.plate, H_LEFT, a.i, 0, 0, 0, 0, 0.3);
      a.mid = false; a.tried = 0;
      this._leaveQueue(a);
      this._start(a, D_EAT);
    }
  }

  _eat(a, dt) {
    const S = this._live;
    const plate = a.plate >= 0 ? this._things[a.plate] : null;
    if (!plate) { a.sitting = 0; this._leaveSeat(a); this._leaveSpot(a); this._idle(a, 0.3); return; }
    if (a.step === 0 && a.seat < 0 && !a.spot) {
      const k = a.tried < 3 ? this._freeSeat(a, false) : -1;
      if (k >= 0) this._claimSeat(a, k);
      else { const r = this._freeRope((this._rand() * 97) | 0); if (r) this._claimSpot(a, r); else { a.step = 4; a.t = 0; } }
    }
    const s = a.seat >= 0 ? S.seats[a.seat] : null;
    if (s && !s.ok && a.step < 6) { a.sitting = 0; this._leaveSeat(a); this._start(a, D_EAT); return; }
    const table = s && s.kind === "bench";
    if (a.step < 2) {
      if (a.n || a.step || a.t > 0.5) { // a word of thanks before walking off
        if (s) { if (this._sitDown(a, s)) { a.step = 3; a.t = 0; } } else if (a.spot) {
          if (!a.n) { a.n = 1; this._go(a, a.spot.x, a.spot.z, 1.05); }
          const r = this._there(a);
          if (r) { a.step = 4; a.t = 0; a.chew = 0; }
        }
      }
      return;
    }
    a.chatty = true;
    this._use(a, s ? (table ? P_SIT_EAT : P_CHAIR) : P_STAND);
    if (s) a.yawTo = s.yaw; else { a.yawTo = 0; a.free = true; }
    if (a.step === 3) {
      a.busy = true;
      if (table) {
        this._look(a, s.px, s.py, s.pz);
        this._plateHand(a, s, 10);
        if (a.t > 0.45 && plate.hold !== H_FIXED) this._give(a.plate, H_FIXED, -1, s.px, s.py, s.pz, s.yaw, 0.2);
        if (a.can >= 0 && !a.canDown) { this._canHand(a, s, 10); if (a.t > 0.6) this._canDown(a, 0.18); }
      }
      if (a.t > 0.9) { this._next(a); a.chew = 0; a.bites = 0; }
      return;
    }
    if (a.step === 4) {
      if (a.onCar && a.chew < 0.4) return; // food on the plate, eyes on the road
      if (!a.onCar || a.chew > 1.5) a.chew += dt;
      this._bite(a, plate, table);
      return;
    }
    if (a.step === 5) {
      // finished: sit back, talk, drink
      if (table) { this._use(a, P_SIT); }
      if (a.t > a.k) { this._next(a); }
      return;
    }
    if (a.step === 6) {
      a.busy = true;
      if (table && plate.hold === H_FIXED) {
        this._look(a, plate.x, plate.y, plate.z);
        this._plateHand(a, s, 11);
        if (a.can >= 0 && a.canDown) this._canHand(a, s, 11);
        if (a.t > 0.45) { this._give(a.plate, H_LEFT, a.i, 0, 0, 0, 0, 0.25); if (a.can >= 0 && a.canDown) { this._give(a.can, H_RIGHT, a.i, 0, 0, 0, 0, 0.3); a.canDown = false; } }
        return;
      }
      if (a.t < 0.3 && table) return;
      if (!s || this._standUp(a, s)) { this._leaveSeat(a); this._leaveSpot(a); this._start(a, D_BIN); }
    }
  }

  /** The left hand under the near edge of the plate, the right one round the can beside it. */
  _plateHand(a, s, f) {
    const c = Math.cos(s.yaw), k = Math.sin(s.yaw);
    this._bend(a, 0.24);
    this._handAt(a, false, s.px - 0.03 * c - 0.085 * k, s.py + 0.005, s.pz + 0.03 * k - 0.085 * c, f);
  }
  _canHand(a, s, f) {
    const c = Math.cos(s.yaw), k = Math.sin(s.yaw);
    this._handAt(a, true, s.px - (CAN_L + 0.046) * c + (CAN_F - 0.012) * k, s.py + 0.06, s.pz + (CAN_L + 0.046) * k + (CAN_F - 0.012) * c, f);
  }

  /** One bite every few seconds: down to the plate, up to the mouth, down again, chew. */
  _bite(a, plate, table) {
    const v = this._v, c = a.chew, cyc = 3.2 + (a.seed % 5) * 0.35;
    const food = plate.item >= 0 ? this._things[plate.item] : null;
    if (!food) { a.k = 8 + this._rand() * 16; a.step = 5; a.t = 0; return; }
    const hy = 0.055;
    if (c < 0.42) {
      a.busy = true;
      if (food.hold !== H_RIGHT) this._handAt(a, true, plate.x, plate.y + hy, plate.z, 11); else this._handTo(a, true, -0.08, (table ? 0.86 : 1.02) , 0.36, 10);
      this._look(a, plate.x, plate.y, plate.z);
      if (c > 0.34 && food.hold !== H_RIGHT) this._pick(a, plate);
    } else if (c < 1.35) {
      a.busy = true;
      this._mouth(a, v);
      this._handTo(a, true, v[0] - 0.012, v[1] - 0.03, v[2] + 0.05, 9);
      a.tgt[HP] = 0.18;
      if (c > 1.08 && !a.bit) { a.bit = true; a.bites++; this._shrink(a); }
    } else {
      a.bit = false;
      if (food.hold === H_RIGHT) this._handTo(a, true, -0.09, table ? 0.87 : 1.02, 0.36, 7);
      a.tgt[HP] += 0.045 * Math.sin(c * 11) * (c < 3 ? 1 : 0);
      if (c > cyc) {
        a.chew = 0;
        if (a.bites >= 6) {
          this._drop(plate.item); this._drop(plate.bunB); this._drop(plate.bunT); this._drop(plate.sauce);
          plate.item = plate.bunB = plate.bunT = plate.sauce = -1;
        }
      }
    }
  }

  /** The whole thing up in the right hand: bun, food, bun. */
  _pick(a, plate) {
    this._give(plate.item, H_RIGHT, a.i, 0, -0.012, 0.045, 1.5, 0.1);
    if (plate.bunB >= 0) this._give(plate.bunB, H_RIGHT, a.i, 0, -0.04, 0.045, 1.5, 0.1);
    if (plate.sauce >= 0) this._give(plate.sauce, H_RIGHT, a.i, 0, 0.0, 0.045, 0, 0.1);
    if (plate.bunT >= 0) this._give(plate.bunT, H_RIGHT, a.i, 0, 0.002, 0.045, 1.5, 0.1);
  }

  _shrink(a) {
    const p = this._things[a.plate], left = 1 - a.bites / 6.5;
    const scale = (i, k) => {
      if (i < 0) return;
      const th = this._things[i], long = th.kind === T_SAUSAGE || th.kind === T_SKEWER || th.kind === T_CORN;
      th.sz = (long ? left : 0.35 + 0.65 * left) * k;
      if (!long) th.sx = Math.min(th.sx, 0.55 + 0.45 * left);
    };
    const long = p.item >= 0 && this._things[p.item].kind === T_SAUSAGE;
    scale(p.item, 1); scale(p.bunB, long ? 1.42 : 1); scale(p.bunT, long ? 1.42 : 1);
    if (p.sauce >= 0) { const th = this._things[p.sauce]; th.sx = th.sz = 0.4 + 0.6 * left; }
    if (p.dish >= 0) {
      const th = this._things[p.dish];
      if (a.bites >= 5) { this._drop(p.dish); p.dish = -1; } else th.sx = th.sy = th.sz = 1 - 0.14 * a.bites;
    }
  }

  _canDown(a, sec) {
    const s = this._live.seats[a.seat];
    if (!s) return;
    const c = Math.cos(s.yaw), k = Math.sin(s.yaw);
    this._give(a.can, H_FIXED, -1, s.px - CAN_L * c + CAN_F * k, s.py, s.pz + CAN_L * k + CAN_F * c, 0, sec);
    a.canDown = true;
  }

  _toBin(a) {
    const S = this._live, B = S.bin;
    if (!S.binSpot) { this._dropPlate(a.plate); a.plate = -1; if (a.can >= 0 && a.sips <= 0) { this._drop(a.can); a.can = -1; } this._idle(a, 0.5); return; }
    if (a.step === 0) {
      if (a.spot !== S.binSpot) {
        // one at a time; whoever comes second waits where he is
        a.free = true; a.chatty = true;
        if ((this._frame + a.i) % 8 === 0 && this._vacant(S.binSpot, a)) { this._claimSpot(a, S.binSpot); this._go(a, S.binSpot.x, S.binSpot.z, 1.1); }
        return;
      }
      if (this._there(a)) this._next(a);
      return;
    }
    a.yawTo = Math.atan2(B.x - a.x, B.z - a.z);
    const top = B.y + BIN_TOP;
    this._look(a, B.x, top, B.z);
    a.busy = true;
    if (a.step === 1) {
      if (a.t < 0.35) return;
      const left = a.plate >= 0;
      const i = left ? a.plate : a.can;
      if (i < 0 || (!left && a.sips > 0)) { a.step = 2; a.t = 0; return; }
      this._handAt(a, !left, B.x, top + 0.2, B.z - 0.05, 9);
      if (a.t > 0.95) {
        const th = this._things[i];
        if (left) { this._drop(th.item); this._drop(th.bunB); this._drop(th.bunT); this._drop(th.dish); this._drop(th.sauce); a.plate = -1; } else a.can = -1;
        th.hold = H_FREE; th.vx = th.vz = 0; th.vy = -0.4; th.wx = left ? 5 : 2; th.wz = 0; th.life = 0.24; th.floor = B.y;
        a.t = 0.2;
      }
      return;
    }
    this._use(a, P_WIPE);
    a.tgt[LE] += 0.2 * Math.sin(a.t * 11); a.tgt[RE] -= 0.2 * Math.sin(a.t * 11);
    if (a.t > 0.9) {
      if (a.hunger < 0.5) {
        // now and then somebody goes back for more
        if (a.helpings < 1 && this._rand() < 0.3) { a.helpings++; a.hunger = 0.72; } else { a.helpings = 0; a.hunger = Math.min(a.hunger, 0.1); }
      }
      this._idle(a, 0.3);
    }
  }

  _getDrink(a) {
    const S = this._live, d = S.drink, h = this._people[R_HOST];
    if (a.can >= 0) { if (d.by === a.i) d.by = -1; this._idle(a, 0.2); return; }
    if (a.step === 0) { this._go(a, d.x, d.z, 1.1); this._next(a); return; }
    const r = this._there(a);
    if (r === 0) { a.t = 0; return; }
    if (r < 0 || a.t > 40 || !h.active) { if (d.by === a.i) d.by = -1; a.thirst = 0.3; this._idle(a, 0.5); return; }
    a.yawTo = Math.atan2(h.x - a.x, h.z - a.z); a.chatty = true;
    this._use(a, P_POCKETS);
    if (h.job === D_POUR && h.k === a.i && h.step >= 1) { a.busy = true; this._look(a, h.x, h.y + 1.3, h.z); this._takeCan(a, h); }
  }

  _visit(a) {
    const S = this._live, s = a.spot, K = this.K, cook = this._people[R_COOK];
    if (!s) { this._idle(a, 0.3); return; }
    if (a.step === 0) { if (!a.n) { a.n = 1; a.k = 11 + this._rand() * 14; this._go(a, s.x, s.z, 1.05); } const r = this._there(a); if (r > 0) this._next(a); else if (r < 0) { this._leaveSpot(a); this._idle(a, 0.5); } return; }
    a.yawTo = Math.atan2(cook.x - a.x, cook.z - a.z); a.chatty = true;
    this._use(a, a.seed & 1 ? P_CROSSED : P_POCKETS);
    if (K.tease <= 0 && a.step === 1 && a.t > 1 && !this._alarm.level) { a.step = 2; a.t = 0; }
    if (a.step === 2) {
      // a comment on the cooking; the cook answers with the tongs
      this._use(a, P_LAUGH); a.busy = true;
      a.tgt[SB] += 0.05 * Math.sin(a.t * 17); a.tgt[BOB] += 0.006 * Math.sin(a.t * 17);
      this._look(a, S.grill.x, S.grill.y + 1, S.grill.z);
      if (cook.job === D_IDLE && a.t > 0.8 && !cook.over) { cook.shrug = 0.3; }
      if (a.t > 2.6) { K.tease = 70 + this._rand() * 120; a.step = 1; a.t = 1.1; }
      return;
    }
    if (a.jobT > a.k) { this._leaveSpot(a); this._idle(a, 0.2); }
  }

  _pet(a) {
    const D = this._dog;
    if (!D.on || D.mode === DOG_STEAL || D.mode === DOG_RUN || a.jobT > 18) { this._idle(a, 0.3); return; }
    if (a.step === 0) {
      const dx = a.x - D.x, dz = a.z - D.z, l = hyp(dx, dz) || 1;
      this._go(a, D.x + dx / l * 0.62, D.z + dz / l * 0.62, a.role === R_KID ? 1.7 : 1.1);
      D.who = a.i; this._next(a);
      return;
    }
    if (a.step === 1) { const r = this._there(a); if (r > 0) this._next(a); else if (r < 0) { this._idle(a, 0.5); D.who = -1; } return; }
    if (hyp(D.x - a.x, D.z - a.z) > 1.3) { D.who = -1; this._idle(a, 0.3); return; }
    a.yawTo = Math.atan2(D.x - a.x, D.z - a.z);
    this._use(a, a.role === R_KID ? P_LEAN : P_CROUCH);
    this._look(a, D.x, D.y + 0.4, D.z);
    a.busy = true;
    const s = Math.sin(a.t * 4.2);
    this._handAt(a, true, D.x + Math.sin(D.yaw) * (0.1 + 0.12 * s), D.y + 0.56 - 0.2 * D.lie, D.z + Math.cos(D.yaw) * (0.1 + 0.12 * s), 10);
    if (a.t > 4 + (a.seed % 4)) { D.who = -1; this._idle(a, 0.3); }
  }

  _chase(a) {
    const S = this._live, D = this._dog;
    if (a.step === 0) {
      // three or four dashes between open places away from the road
      const list = S.back.length > 3 && a.n % 2 ? S.back : S.play;
      const s = list[(this._rand() * list.length) | 0] || S.dogHome;
      if (!s || a.n > 3) { this._idle(a, 0.4); return; }
      if (D.mode === DOG_RUN) this._go(a, D.x, D.z, 2.8); else this._go(a, s.x + this._rand() - 0.5, s.z + this._rand() - 0.5, 2.7);
      a.n++; this._next(a);
      return;
    }
    if (this._there(a)) { if (a.step === 1) this._next(a); else if (a.t > 0.6) { a.step = 0; a.t = 0; } }
  }

  /** What is in the hands apart from the job: a plate kept level, a can, a sip now and then. */
  _holding(a, dt) {
    if (a.plate >= 0 && this._things[a.plate].hold === H_LEFT) {
      a.handsFull = true;
      if (!a.useL) { if (a.sitting) this._handTo(a, false, 0.1, 0.78, 0.34, 9); else this._handTo(a, false, 0.12, 1.04, 0.32, 10); }
    }
    if (a.can < 0) return;
    if (a.canDown) {
      // on the table within reach
      const eating = a.job === D_EAT && a.step === 5;
      if (!eating || a.sips <= 0) return;
      a.sipT += dt;
      if (a.sipT < 5 + (a.seed % 5)) return;
      this._canHand(a, this._live.seats[a.seat], 11); a.busy = true;
      if (a.sipT > 5.5 + (a.seed % 5)) { a.canDown = false; this._give(a.can, H_RIGHT, a.i, 0, 0, 0, 0, 0.12); a.sipT = 100; }
      return;
    }
    a.sipT += dt;
    if (a.sipT > 100) {
      this._sip(a, a.sipT - 100);
      const table = a.job === D_EAT && a.step === 5 && a.seat >= 0 && this._live.seats[a.seat].kind === "bench";
      if (table && a.sipT > 101.4) this._canHand(a, this._live.seats[a.seat], 11);
      if (a.sipT > 101.95) { a.sipT = 0; a.sips--; if (table) this._canDown(a, 0.16); }
      return;
    }
    if (a.useR || (a.handsFull && a.job === D_EAT)) return;
    if (a.sipT > 7 + (a.seed % 8) && a.sips > 0 && !a.onCar && !a.nav && !a.cheering) { a.sipT = 100; return; }
    if (!(this._pass.on && a.passLook && a.passCheer)) this._handTo(a, true, a.sitting ? -0.27 : -0.2, a.sitting ? 0.74 : 0.98, a.sitting ? 0.2 : 0.27, 7);
  }

  _sip(a, t) {
    const v = this._v;
    a.busy = true;
    if (t < 1.4) { this._mouth(a, v); this._handTo(a, true, v[0] - 0.02, v[1] - 0.05, v[2] + 0.055, 9); a.tgt[HP] -= 0.25; } else this._handTo(a, true, -0.2, a.sitting ? 0.76 : 0.98, 0.27, 9);
  }

  // ================================================================ when something goes wrong on the track
  /** level 1: heads turn · 2: cooking stops, people stand and look · 3: they back away or go to help. */
  _raise(p, level, hold, burning = false) {
    const S = this._live, A = this._alarm;
    if (!S || level < 1) return;
    const x = S.X(p.x, p.z), z = S.Z(p.x, p.z), d = hyp(x, z - 7);
    if (d > (level === 1 ? 120 : 185)) return;
    if (level === 3 && d > 120) level = 2;
    if (level < A.level) return;
    const fresh = level > A.level || hyp(x - A.x, z - A.z) > 25;
    A.level = level; A.x = x; A.z = z; A.y = (Number.isFinite(p.y) ? p.y : S.py) - S.py + 0.7; A.dist = d;
    A.t = 0; A.until = (level === 1 ? 3.2 : level === 2 ? 13 : 26) + hold;
    A.sober = level === 1 ? 4 : level === 2 ? 40 : 90;
    this._joy = 0;
    if (level < 2 || !fresh) return;
    // two grown-ups go to see whether they can help, the rest keep away or stand and look
    let help = !burning && level === 3 && d > 14 ? 2 : 0;
    const back = level === 3 && d < 45;
    for (let a_ = 0, a; (a = this._people[a_]); a_++) {
      if (!a.active || a.over === O_FLEE || a.over === O_STANDBACK) continue;
      let kind = O_ALERT;
      if (a.role === R_KID) kind = O_CALLED;
      else if (help > 0 && a.role === R_GUEST && !a.sitting && a.plate < 0 && !this._isParent(a)) { kind = O_HELP; help--; } else if (back) kind = O_BACK;
      a.wantOver = kind;
      a.overDelay = 0.08 + 0.7 * hash01(a.seed + 71, this._pass.no) + (a.role === R_KID ? 0.6 : 0);
      const r = hash01(a.seed + 5, this._pass.no + 3);
      a.overAct = this._isParent(a) ? 8 : r < 0.24 ? 1 : r < 0.46 ? 0 : r < 0.6 ? 2 : r < 0.73 ? 3 : r < 0.82 && level === 3 ? 9 : r < 0.92 ? 4 : 5;
      if (a.role === R_COOK) a.overAct = level === 3 ? 0 : 5;
    }
  }

  _isParent(a) { for (let k_ = 0, k; (k = this._people[k_]); k_++) if (k.active && k.role === R_KID && k.parent === a.i) return true; return false; }

  _joined(a) {
    const h = hash01(a.seed, this._joyNo);
    return h < (this._joyAge + this._joy > 4 ? 0.89 : 0.62) && this._joyAge > 0.08 + 0.86 * h && this._joy > 1.2 * hash01(a.seed + 21, this._joyNo);
  }

  _stepAlarm(dt) {
    const A = this._alarm;
    if (this._joy > 0) { this._joy -= dt; this._joyAge += dt; }
    if (A.sober > 0 && !A.level) A.sober -= dt;
    if (!A.level) return;
    A.t += dt;
    this._ax = A.x; this._ay = A.y; this._az = A.z;
    if (this._heat || A.t < A.until || (A.held && A.t < 75)) return;
    A.level = 0; A.held = false;
  }

  /** Is a car on its way into the camp? Better one false start than one late one. */
  _watchDanger(dt) {
    const S = this._live, T = this._threat, me = this._cars[0];
    const fire = this._crowd.heatNear?.(S.WX(0, 7), S.WZ(0, 7), 23);
    if (fire && this._heat !== fire) this._raise(fire, 3, 0, true);
    this._heat = fire;
    let hit = null, dx = 0, dz = -1;
    if (S.latRope === undefined) {
      const C = this._track?.center;
      if (C) {
        const a = C[S.idx], b = C[(S.idx + 1) % C.length], tx = b[0] - a[0], tz = b[2] - a[2], l = hyp(tx, tz) || 1;
        const wx = S.WX(0, S.ropeZ), wz = S.WZ(0, S.ropeZ);
        S.latRope = ((tz * (wx - a[0]) - tx * (wz - a[2])) / l) * S.side;
      } else S.latRope = 20;
    }
    for (let c_ = 0, c; (c = this._cars[c_]); c_++) {
      if (!c.on) continue;
      if (Math.abs(c.x) < 15 && c.z < S.ropeZ + 5 && c.z > -8 && c.speed > 1.8) { hit = c; break; }
      if (c === me && this._latRate > 3.5) {
        // over the edge and still sliding out, or shot across the last metres of the road
        const over = this._latPrev - S.half, t = (S.latRope - this._latPrev) / this._latRate;
        if ((over > 0.5 || (over > -3 && this._latRate > 8)) && t < 2.3 && Math.abs(this._latS + c.speed * 0.8 * Math.max(0, t)) < 21) { hit = c; break; }
      }
    }
    // CrowdLife knows which cars can no longer stop or steer clear, the rivals' too
    if (!hit && this._crowd.carThreat && this._crowd.carThreat(S.WX(0, 7), S.WZ(0, 7), 5.5) < 1.7) {
      let bd = 1e9;
      for (let c_ = 0, c; (c = this._cars[c_]); c_++) { const d = c.on && c.speed > 1.8 ? hyp(c.x, c.z - 7) : 1e9; if (d < bd) { bd = d; hit = c; } }
    }
    if (hit) {
      const v = hyp(hit.vx, hit.vz);
      if (v > 2) { dx = hit.vx / v; dz = hit.vz / v; } else if (T.on) { dx = T.dx; dz = T.dz; } else { const m = hyp(hit.x, hit.z - 7) || 1; dx = -hit.x / m; dz = (7 - hit.z) / m; }
      T.dx = dx; T.dz = dz; T.v = Math.max(v, hit.speed); T.x = hit.x; T.z = hit.z; T.safe = 0;
      if (!T.on) {
        T.on = true;
        for (let a_ = 0, a; (a = this._people[a_]); a_++) if (a.active && a.over !== O_FLEE) this._flee(a, false);
      }
    } else { T.on = false; T.safe = fire ? 0 : T.safe + dt; }
    this._pollFurniture();
  }

  /** Furniture that the world says has been knocked over (the lead may also call objectMoved directly). */
  _pollFurniture() {
    if (this._frame % 11) return;
    const S = this._live, map = this._amb?.userData?.movables;
    if (!map || typeof map.get !== "function") return;
    for (let k = 0; k < S.items.length; k++) {
      const it = S.items[k];
      if (!it.colliderId || S.lost[it.index]) continue;
      const m = map.get(it.colliderId);
      if (m && (m.moved || m.broken)) this.objectMoved(it.colliderId, null);
    }
  }

  _wreckSite(S, x, z, item) {
    if (!S.wrecked) { S.wrecked = true; S.wx = x; S.wz = z; } else { S.wx = (S.wx + x) / 2; S.wz = (S.wz + z) / 2; }
    S.stale = true; // the walking grid is rebuilt once, when the next route is asked for
    if (S !== this._live) return;
    if (item) {
      // everything that stood on it goes flying
      const p = S._piece(item), r = Math.max(p.hx, p.hz) + 0.25;
      const T = this._threat, grill = item.tag === "grill";
      for (let th_ = 0, th; (th = this._things[th_]); th_++) {
        if (!th.on || th.hold !== H_FIXED || th.kind >= T_DOG_BODY || th.y < p.y + 0.3) continue;
        if (hyp(th.x - p.x, th.z - p.z) < r) this._fling(th, T.dx * 3.2, 2.2, T.dz * 3.2);
      }
      if (grill) for (let s = 0; s < MAX_SLOTS; s++) if (this.K.grate[s] >= 0) this._fling(this._things[this.K.grate[s]], T.dx * 3.2, 2.2, T.dz * 3.2); // also what was in mid-air
      if (grill) for (const l of this._pool[this.K.style.lidKind]) if (l.on) { this.K.lidThing = -1; this._fling(l, T.dx * 4, 3, T.dz * 4); }
    }
    for (let a_ = 0, a; (a = this._people[a_]); a_++) if (a.active && a.over !== O_FLEE) this._flee(a, false);
  }

  /** Loose and in the air, together with whatever lies on it. */
  _fling(th, vx, vy, vz) {
    if (th.kind === T_PLATTER || th.kind === T_RAWTRAY || th.kind === T_BUNTRAY || th.kind === T_PLATE) {
      for (let c_ = 0, c; (c = this._things[c_]); c_++) if (c.on && c.hold === H_THING && c.ref === th.i) this._loose(c, vx, vy + 0.6, vz);
      const K = this.K;
      if (th.i === K.rawTray) { K.raw.fill(-1); K.rawHome = false; }
      if (th.i === K.bunTray) { K.buns.fill(-1); K.bunN = 0; K.bunHome = false; }
      for (const p of K.plat) if (p.th === th.i) { p.items.fill(-1); p.n = 0; p.at = -1; }
    }
    for (let s = 0; s < MAX_SLOTS; s++) if (this.K.grate[s] === th.i) this.K.grate[s] = -1;
    this._loose(th, vx, vy, vz);
  }
  _loose(th, vx, vy, vz) {
    th.hold = H_FREE; th.ref = -1; th.u = 1; th.life = 0; th.rest = 0; th.floor = NaN;
    th.vx = vx + (this._rand() - 0.5) * 2.2; th.vz = vz + (this._rand() - 0.5) * 2.2; th.vy = vy * (0.6 + 0.8 * this._rand());
    th.wx = (this._rand() - 0.5) * 16; th.wz = (this._rand() - 0.5) * 16;
  }

  /** Whatever is in the hands is dropped where it is. */
  _letGo(a, hard) {
    const K = this.K;
    a.sitting = 0;
    if (a.food >= 0 && this._things[a.food].hold !== H_TIP) a.food = -1; // not picked up yet
    if (a.food >= 0) {
      // something on the tool: back where it came from, or on the ground
      const th = this._things[a.food];
      if (hard || this._live?.wrecked) this._fling(th, 0, 0.5, 0);
      else if (a.role === R_COOK) { let s = 0; while (s < K.style.slots.length && K.grate[s] >= 0) s++; if (s < K.style.slots.length) this._ontoGrate(a.food, s, 0.2); else this._drop(a.food); } else { const pl = this._servePlatter(); if (!pl || !this._ontoPlatter(a.food, pl, 0.2)) this._drop(a.food); }
      a.food = -1;
    }
    if (a.role === R_COOK && a.job === D_FLIP && a.mid && a.n >= 0 && K.grate[a.n] >= 0) this._ontoGrate(K.grate[a.n], a.n, 0.15);
    if (K.lidBy === a.i) { K.lidBy = -1; K.lidTo = 0; }
    if (K.handTo === a.i || a.role === R_SERVER) { K.handing = -1; K.handTo = -1; }
    if (a.role === R_HOST) {
      if (a.can >= 0) { if (hard) this._loose(this._things[a.can], 0, 1, 0); else { this._drop(a.can); K.cans++; } a.can = -1; }
      K.canFor = -1; a.held = false;
      for (let b_ = 0, b; (b = this._people[b_]); b_++) if (b.offer === a.i) b.offer = -1;
    }
    if (a.role === R_HELPER && K.knife >= 0 && this._things[K.knife].hold === H_RIGHT) this._knifeDown();
    for (const b of K.bottles) if (a.role === R_SERVER && b >= 0 && this._things[b].hold === H_RIGHT) { const q = b === K.bottles[0] ? 0 : 1; this._give(b, H_FIXED, -1, K["q" + q], K.qy, K["w" + q], 0, 0.2); }
    if (this._dog.who === a.i) this._dog.who = -1;
    if (!hard) return;
    if (a.plate >= 0) { this._fling(this._things[a.plate], 0, 1, 0); a.plate = -1; }
    if (a.can >= 0 && !a.canDown) { this._loose(this._things[a.can], 0, 1, 0); a.can = -1; }
    if (a.canDown) { a.can = -1; a.canDown = false; }
    if (a.pl) { this._fling(this._things[a.pl.th], 0, 1, 0); a.pl = null; }
    if (a.role === R_HELPER && K.rawBy === a.i && !K.rawHome) { this._fling(this._things[K.rawTray], 0, 1, 0); K.rawBy = -1; }
    if (a.role === R_SERVER && !K.bunHome && K.bunTray >= 0 && this._things[K.bunTray].hold === H_BOTH) this._fling(this._things[K.bunTray], 0, 1, 0);
    if (a.role === R_HOST && K.crate >= 0 && this._things[K.crate].hold === H_BOTH) { this._loose(this._things[K.crate], 0, 0.5, 0); K.crate = -1; }
    if (a.tool >= 0 && a.role === R_COOK && !a.parked) { this._loose(this._things[a.tool], 0, 1, 0); a.tool = -1; }
    if (a.role === R_SERVER) this._serverTool(a, false);
  }

  _flee(a, scared) {
    this._letGo(a, true);
    this._leaveAll(a);
    if (this._ballS.from === a.i || this._ballS.to === a.i) this._ballS.st = 0;
    a.over = O_FLEE; a.dashT = 0.1; a.dashing = false; a.wantOver = O_NONE; a.overT = 0; a.overStep = 0; a.mid = false;
    a.nav = 0;
    const S = this._live, T = this._threat;
    if (a.role === R_COOK && !S.wrecked && this.K.lid > 0) this.K.lidTo = 0; // the lid drops as he turns
    if (scared) { a.overStep = 1; return; } // CrowdLife is already moving them
    if (this._dash(a, S, T)) return;
    // Beside its line with no way further out and no time to walk round anything: stay put, ready to jump
    const beside = Math.abs((a.x - T.x) * -T.dz + (a.z - T.z) * T.dx), ahead = (a.x - T.x) * T.dx + (a.z - T.z) * T.dz;
    if (T.on && ahead > 0 && ahead < T.v * 1.1 && beside > 3 && beside < 8) { this._crowd.castStop(a.h); a.gx = a.x; a.gz = a.z; a.nav = 0; a.arrived = true; return; }
    // The best way out is across the line the car is on, towards open ground, and not far
    let bx = a.x, bz = a.z, bs = -1e9;
    const nx = -T.dz, nz = T.dx;
    for (let n = 0; n < S.back.length + S.rope.length; n++) {
      const s = n < S.back.length ? S.back[n] : S.rope[n - S.back.length];
      const off = Math.abs((s.x - T.x) * nx + (s.z - T.z) * nz), mine = (a.x - T.x) * nx + (a.z - T.z) * nz, far = hyp(s.x - a.x, s.z - a.z);
      const same = Math.sign((s.x - T.x) * nx + (s.z - T.z) * nz) === Math.sign(mine) ? 12 : 0;
      const score = Math.min(off, 11) * 1.6 + same - far * 0.7 - (n >= S.back.length ? 5 : 0) + hash01(a.seed, n) * 2.5;
      if (score > bs) { bs = score; bx = s.x; bz = s.z; }
    }
    this._go(a, bx + (this._rand() - 0.5) * 0.9, bz + (this._rand() - 0.5) * 0.9, (a.role === R_KID ? 3.25 : 3.85) + 1.53 * hash01(a.seed, 77));
  }

  /** Straight out of the path of the car, now: no route, only a look whether the ground is free. */
  _dash(a, S, T) {
    const nx = -T.dz, nz = T.dx, dx = a.x - T.x, dz = a.z - T.z, off = dx * nx + dz * nz, along = dx * T.dx + dz * T.dz;
    if (along < -2.5 || Math.abs(off) > 4.6 || along > Math.max(6, T.v * 2.4)) return false;
    const v = 6 + (a.seed % 7) * 0.1, stuck = S.hit(a.x, a.z, 0.2) ? 0.9 : 0.25, late = a.nav === 2 ? 0 : 0.12;
    let best = -1e9, bu = 0, bw = 0, bd = 0;
    // all round, first at right angles to its path: how near would the car come on the way there?
    for (let n = 0; n < 16; n++) {
      const t = ((n + 1) >> 1) * 0.3927 * (n & 1 ? 1 : -1), c = Math.cos(t), s = Math.sin(t), side = off < 0 || (off < 0.25 && a.seed & 1) ? -1 : 1;
      const ux = nx * side * c + T.dx * s, uz = nz * side * c + T.dz * s;
      for (let d = 0.2; d < 7; d += 0.2) {
        const x = a.x + ux * d, z = a.z + uz * d;
        if (z > S.ropeZ + 2.2 || (d >= stuck && S.hit(x, z, 0.18))) break;
        const end = Math.abs(off + (ux * nx + uz * nz) * d);
        if (d < 0.9 || (z > S.ropeZ - 0.25 && z < S.ropeZ + 0.45)) continue;
        let near = 99;
        for (let q = 0; q < 2.4; q += 0.08) {
          const w = Math.min(d, v * 0.93 * Math.max(0, q - late)), ex = dx + ux * w - T.dx * T.v * q, ez = dz + uz * w - T.dz * T.v * q;
          near = Math.min(near, ex * ex + ez * ez);
        }
        let score = 2 * Math.min(3.4, Math.sqrt(near)) + 0.7 * Math.min(4.6, end) - 0.04 * d - (z > S.ropeZ ? 0.8 : 0) + 0.02 * (a.seed % 5) * d;
        if (a.dashing) score += 0.5 * (ux * Math.sin(a.yaw) + uz * Math.cos(a.yaw)); // no dithering
        if (score > best) { best = score; bu = ux; bw = uz; bd = d; }
      }
    }
    if (!bd) return false;
    const x = a.x + bu * bd, z = a.z + bw * bd;
    if (a.dashing && a.nav === 2 && hyp(a.gx - x, a.gz - z) < 0.7) return true;
    this._crowd.castStop(a.h);
    if (!this._crowd.castWalk(a.h, S.WX(x, z), S.WZ(x, z), v)) return true;
    a.gx = x; a.gz = z; a.gs = v; a.nav = 2; a.navT = bd / v * 1.7 + 1; a.tries = 0; a.arrived = false; a.yieldT = 2; a.dashing = true;
    return true;
  }

  _beginOver(a) {
    const kind = a.wantOver;
    a.wantOver = O_NONE;
    const sat = a.sitting > 0 && a.seat >= 0;
    this._letGo(a, false);
    this._halt(a);
    a.over = kind; a.overT = 0; a.overStep = 0; a.sat = sat; a.mid = false;
    if (sat && (kind !== O_ALERT || a.seed % 5 < 3)) {
      // up from the table, food left where it is
      const s = this._live.seats[a.seat];
      this._slide(a, s.ax, s.az, 0.7);
    } else if (sat) a.sitting = 1;
  }

  _stepOver(a, dt, scared) {
    const S = this._live, A = this._alarm, K = this.K, T = this._threat;
    if (!a.over) {
      a.overDelay -= dt;
      if (a.overDelay > 0 || (a.mid && a.overDelay > -1.2)) return;
      this._beginOver(a);
    }
    a.overT += dt;
    a.free = !a.sitting;
    this._use(a, P_STAND);
    if (a.over === O_FLEE) {
      if (scared) { a.overStep = 1; return; }
      if (this._heat && !T.on && !a.nav) {
        // Already at a safe destination. Never route back across the fire
        // just to reach a conventional place to watch from.
        a.over = O_STANDBACK; a.overStep = 1; a.overT = 0; a.overAct = (a.seed >>> 2) % 6;
        return;
      }
      if (a.overStep === 1) { a.overStep = 2; a.overT = 0; if (S.wrecked) { a.over = O_STANDBACK; a.overStep = 0; return; } }
      this._use(a, a.nav ? P_STAND : a.seed & 1 ? P_HANDS_HEAD : P_COVER);
      this._ax = T.x; this._ay = 0.8; this._az = T.z;
      this._look(a, T.x, 0.8, T.z);
      // it does not always come the way it looked at first
      a.dashT -= dt;
      if (T.on && a.dashT <= 0) {
        a.dashT = 0.15;
        const gx = a.nav ? a.gx : a.x, gz = a.nav ? a.gz : a.z;
        const to = (gz - T.z) * T.dx - (gx - T.x) * T.dz, off = (a.z - T.z) * T.dx - (a.x - T.x) * T.dz, along = (a.x - T.x) * T.dx + (a.z - T.z) * T.dz;
        const late = to * off < 0 && along / Math.max(T.v, 2) < (Math.abs(off) + 2.6) / 6 + 0.5; // no crossing in front of it
        const caught = !a.dashing && along > 0 && Math.abs(off) < 2; // on its line, on a way that leads round something
        if ((Math.abs(to) < 2.6 || late || caught) && this._dash(a, S, T)) return;
      }
      if (T.safe < 1.6 || a.nav) return;
      const me = this._cars[0], inCamp = me.on && Math.abs(me.x) < 14 && me.z < S.ropeZ + 3 && me.z > -7;
      if (S.wrecked || inCamp) { a.over = O_STANDBACK; a.overStep = 0; a.overT = 0; return; }
      if (a.overT > 5 + 5 * hash01(a.seed, 77)) this._endOver(a);
      return;
    }
    if (a.over === O_STANDBACK) {
      const me = this._cars[0], car = me.on && Math.abs(me.x) < 15 && me.z < S.ropeZ + 4 && me.z > -8;
      const wx = this._heat ? A.x : S.wrecked ? S.wx : car ? me.x : T.x, wz = this._heat ? A.z : S.wrecked ? S.wz : car ? me.z : T.z;
      if (a.overStep === 0) {
        a.overStep = 1;
        const d = hyp(a.x - wx, a.z - wz);
        if (d < 6 || a.spot === null) { const s = this._standSpot(a, wx, wz); if (s) { this._claimSpot(a, s); this._go(a, s.x, s.z, 1.13 + 0.79 * hash01(a.seed, 78)); } }
        a.overAct = (a.seed >>> 2) % 6;
      }
      if (a.nav) return;
      if (a.overT > 9 + (a.seed % 9)) { a.overT = 0; a.overAct = (a.overAct + 1 + (a.seed % 3)) % 6; }
      this._gesture(a, a.overAct);
      this._ax = wx; this._ay = 0.6; this._az = wz;
      this._look(a, wx, 0.6, wz);
      if (!this._heat && !S.wrecked && !car && T.safe > 6 + (a.seed % 7)) { this._leaveSpot(a); this._endOver(a); }
      return;
    }
    this._ax = A.x; this._ay = A.y; this._az = A.z;
    // first things first: the cook shuts the lid
    if (a.role === R_COOK && a.overStep === 0 && K.lid > 0.03 && hyp(a.x - S.cook.x, a.z - S.cook.z) < 0.7) {
      this._handleAt(this._v);
      this._use(a, P_LEAN);
      const kettle = K.style.lidKind === T_LID_KETTLE;
      this._handAt(a, kettle, this._v[0] + (kettle ? 0 : 0.1), this._v[1], this._v[2], 18);
      if (a.overT > 0.3) { K.lidBy = a.i; K.lid = Math.max(0, K.lid - dt / 0.5); }
      if (K.lid <= 0) { K.lidBy = -1; K.lidTo = 0; } else if (a.overT > 2.5) { K.lidBy = -1; K.lidTo = 0; a.overStep = 1; }
      this._look(a, A.x, A.y, A.z);
      return;
    }
    if (a.sitting && a.seat >= 0) { this._use(a, S.seats[a.seat].kind === "chair" ? P_CHAIR : P_SIT); a.yawTo = S.seats[a.seat].yaw; }
    if (a.overStep === 0 && a.nav !== 4) {
      a.overStep = 1;
      if (a.over === O_BACK) {
        const s = this._standSpot(a, A.x, A.z);
        if (s && hyp(a.x - A.x, a.z - A.z) < 40) this._go(a, s.x, s.z, 1.7 + 0.4 * hash01(a.seed, 8));
      } else if (a.over === O_HELP) {
        let best = null, bd = 1e9;
        for (let r_ = 0, r; (r = S.rope[r_]); r_++) { const d = hyp(r.x - A.x, r.z - A.z) + (r.by >= 0 && r.by !== a.i ? 3 : 0); if (d < bd) { bd = d; best = r; } }
        if (best) { this._leaveSpot(a); if (best.by < 0) this._claimSpot(a, best); this._go(a, best.x + (a.i & 1 ? 0.35 : -0.35), best.z, 2.6); }
      } else if (a.over === O_CALLED) {
        const p = a.parent >= 0 ? this._people[a.parent] : null;
        if (p && p.active) this._go(a, p.x - Math.sin(p.yaw) * 0.1 + 0.42, p.z - 0.3, 2.5);
      }
    }
    if (a.nav) { if (a.over === O_CALLED && a.overT > 9) this._halt(a); return; }
    if (a.over === O_CALLED) {
      const p = a.parent >= 0 ? this._people[a.parent] : null;
      if (p && p.active && a.overT < 14 && hyp(p.x - a.x, p.z - a.z) > 1.7 && !p.nav && a.t > 1.5) { a.t = 0; this._go(a, p.x + 0.42, p.z - 0.3, 2.3); }
      this._gesture(a, a.seed & 1 ? 1 : 4);
    } else if (a.over === O_HELP) {
      if (a.overT % 6 < 2.6 && a.overT < 25) { this._armR(a, P_WAVE); a.tgt[RA] += 0.45 * Math.sin(a.time * 7); a.tgt[RE] += 0.2 * Math.sin(a.time * 7); } else this._gesture(a, a.seed & 1 ? 0 : 5);
    } else if (!a.sitting || a.overAct < 2 || a.overAct === 3) this._gesture(a, a.overAct);
    this._look(a, A.x, A.y, A.z);
    // The driver is out: applause. Then people drift back one by one, the cook last.
    if (this._joy > 0 && !a.handsFull && this._joined(a)) { this._arms(a, P_CLAP); const c = 0.28 * (0.5 + 0.5 * Math.sin(a.time * 9.5)); a.tgt[LT] += c; a.tgt[RT] += c; }
    if (A.level) { a.back = 1 + (A.level === 3 ? 13 : 6) * hash01(a.seed, 41) + (a.role === R_COOK ? 3 : 0); return; }
    a.back -= dt;
    if (a.back < 0) this._endOver(a);
  }

  _standSpot(a, wx, wz) {
    const S = this._live;
    let best = null, bs = -1e9;
    for (let k = 0; k < S.back.length + S.rope.length; k++) {
      const s = k < S.back.length ? S.back[k] : S.rope[k - S.back.length];
      if (s.by >= 0 && s.by !== a.i) continue;
      const d = hyp(s.x - wx, s.z - wz);
      if (this._heat && d < this._heat.clear + 1) continue;
      const score = (d < 5.5 ? -20 : 0) - (k < S.back.length ? 0 : 5) + Math.min(d, 13) - 0.55 * hyp(s.x - a.x, s.z - a.z);
      if (score > bs) { bs = score; best = s; }
    }
    return best;
  }

  _gesture(a, k) {
    const s = a.time;
    if (a.handsFull) return;
    if (k === 0) { this._arms(a, P_HANDS_HEAD); a.tgt[SB] = P_HANDS_HEAD[SB]; } else if (k === 1) this._arms(a, P_COVER); else if (k === 2) { this._armR(a, P_POINT); a.tgt[RR] += 0.05 * Math.sin(s * 3); } else if (k === 3) { this._arms(a, P_PHONE); a.phone = true; } else if (k === 4) this._arms(a, P_CROSSED); else if (k === 5) this._arms(a, P_HIPS); else if (k === 8) {
      if (a.overT < 2.6) { this._armR(a, P_BECKON); a.tgt[RE] += 0.55 * Math.sin(s * 8); } else this._arms(a, P_SHIELD);
    } else if (k === 9) { this._arms(a, P_COVER); a.tgt[HP] = 0.35; a.yawTo = wrapPi(Math.atan2(this._ax - a.x, this._az - a.z) + (a.seed & 1 ? 1.9 : -1.9)); a.free = false; }
  }

  /** Back to what they were doing, as far as it still exists. */
  _endOver(a) {
    const K = this.K, S = this._live;
    a.over = O_NONE; a.overAct = 0;
    if (S.wrecked) { a.over = O_STANDBACK; a.overStep = 0; return; }
    this._halt(a);
    a.t = 0; a.jobT = 0; a.n = 0;
    if (a.role === R_COOK) {
      if (a.tool < 0) this._giveTool(a, K.style.tool);
      if (a.pl) { a.job = D_CARRY; a.step = a.pl.n ? 1 : 4; } else this._idle(a, 0.6);
      return;
    }
    if (a.role === R_HELPER) {
      if (a.pl) { a.job = D_PLATTER; a.step = a.pl.n ? 3 : 6; } else if (K.rawBy === a.i && !K.rawHome) { a.job = D_RAW; let any = false; for (let k = 0; k < RAW_N; k++) if (K.raw[k] >= 0) any = true; if (any) { this._go(a, S.meet.x, S.meet.z, 1.15); a.step = 5; } else a.step = 3; } else this._idle(a, 0.6);
      return;
    }
    if (a.role === R_SERVER) {
      if (K.bunTray >= 0 && this._things[K.bunTray].hold === H_BOTH) { a.job = D_BUNS; if (K.bunN) { this._go(a, S.server.x, S.server.z, 1.1); a.step = 4; } else a.step = 2; } else if (a.plate >= 0) { const p = this._things[a.plate]; a.job = D_SERVE; a.k = 0; a.step = p.item < 0 ? 2 : p.dish < 0 ? 8 : 9; a.k = R_GUEST; } else this._idle(a, 0.6);
      return;
    }
    if (a.role === R_HOST) { if (K.crate >= 0 && this._things[K.crate].hold === H_BOTH) { a.job = D_CANS; this._go(a, S.host.x, S.host.z, 1); a.step = 2; } else this._idle(a, 0.6); return; }
    if (a.sat && a.seat >= 0) {
      // the plate is still on the table
      const s = S.seats[a.seat];
      a.sat = false;
      if (!a.sitting) { this._go(a, s.ax, s.az, 1.1); a.step = 0; a.n = 1; if (a.job === D_EAT && a.plate >= 0 && this._things[a.plate].hold === H_FIXED) a.again = true; }
      return;
    }
    if (a.job === D_QUEUE && a.q >= 0) { a.step = 0; return; }
    if ((a.job === D_ROPE && a.spot) || a.job === D_BIN || (a.job === D_EAT && a.plate >= 0) || (a.job === D_CHAIR && a.seat >= 0)) { a.step = 0; a.k = Math.max(a.k, 8); return; }
    this._leaveAll(a);
    this._idle(a, 0.5);
  }

  /** The scene opens on a camp that was wrecked earlier: nobody cooks, people stand well back. */
  _standAround() {
    for (let a_ = 0, a; (a = this._people[a_]); a_++) {
      if (!a.active) continue;
      const s = this._standSpot(a, this._live.wx, this._live.wz);
      if (s) this._claimSpot(a, s);
      a.over = O_STANDBACK; a.overStep = 0; a.overT = 0; a.overAct = a.seed % 6;
    }
  }

  // ================================================================ children's ball
  _playBall(a) {
    const S = this._live, B = this._ballS;
    if (a.step === 0) {
      let s = null;
      if (S.play.length > 1) for (let k = 0; k < 2; k++) if (S.play[k].by < 0 || S.play[k].by === a.i) { s = S.play[k]; break; }
      if (!s) { this._idle(a, 0.5); return; }
      this._claimSpot(a, s); this._go(a, s.x, s.z, 1.7); a.k = 30 + this._rand() * 40; this._next(a);
      return;
    }
    if (a.step === 1) { if (!a.spot) { this._start(a, D_BALL); return; } if (a.nav === 0 && hyp(a.x - a.spot.x, a.z - a.spot.z) < 0.6) { this._next(a); return; } const r = this._there(a); if (r > 0) this._next(a); else if (r < 0) { this._leaveSpot(a); this._idle(a, 1); } return; }
    let o = null;
    for (let b_ = 0, b; (b = this._people[b_]); b_++) if (b.active && b !== a && b.job === D_BALL && b.step >= 2 && !b.over) { o = b; break; }
    const th = B.th >= 0 ? this._things[B.th] : null;
    if (a.step === 3) {
      // run after the ball and pick it up
      if (!th || B.st !== 0) { a.step = 1; this._go(a, a.spot.x, a.spot.z, 1.6); return; }
      this._look(a, th.x, th.y, th.z);
      if (this._there(a) === 0) return;
      if (hyp(th.x - a.x, th.z - a.z) > 0.75 && a.fetch < 0.01) {
        // it rolled on
        if (++a.n > 5) { this._drop(B.th); B.th = -1; a.n = 0; a.step = 1; this._go(a, a.spot.x, a.spot.z, 1.6); return; }
        if (th.rest || a.n < 3) { a.step = 2; a.t = 0; }
        return;
      }
      this._use(a, P_COOLER); a.busy = true;
      this._handAt(a, true, th.x, th.y, th.z, 12);
      if (a.t > 8) { B.st = 0; }
      a.fetch += 0.016;
      if (a.fetch > 0.45) { a.fetch = 0; B.st = 1; B.from = a.i; B.t = 0; this._give(B.th, H_RIGHT, a.i, 0, 0, 0, 0, 0.15); a.step = 1; this._go(a, a.spot.x, a.spot.z, 1.6); }
      return;
    }
    a.chatty = !o;
    if (o) { a.yawTo = Math.atan2(o.x - a.x, o.z - a.z); if (th) this._look(a, th.x, th.y, th.z); } else a.free = true;
    this._use(a, P_STAND);
    if (B.st === 0 && th && (!o || hyp(th.x - a.x, th.z - a.z) <= hyp(th.x - o.x, th.z - o.z)) && !a.onCar) { a.step = 3; a.fetch = 0; this._go(a, th.x + (a.x > th.x ? 0.28 : -0.28), th.z - 0.12, 2.3); return; }
    if (B.from === a.i && B.st === 2) { this._use(a, P_THROW_WIND); a.rate = 13; a.busy = true; } else if (B.from === a.i && B.st === 3 && B.t < 0.4) { this._use(a, P_THROW); a.rate = 20; a.busy = true; } else if (B.to === a.i && B.st === 3 && th) {
      this._use(a, P_CATCH); a.rate = 14; a.busy = true;
      if (!B.miss && B.t > B.T * 0.55) { this._handAt(a, true, th.x - 0.09, th.y, th.z, 16); this._handAt(a, false, th.x + 0.09, th.y, th.z, 16); }
    } else if (B.from === a.i && B.st === 1) this._handTo(a, true, -0.15, 1.05, 0.32, 8);
    if (a.t > a.k && !(B.st > 1 && (B.from === a.i || B.to === a.i)) || (a.hunger > 0.75 && this._portions() > 2 && a.t > 6 && B.st < 2)) {
      if (B.from === a.i && B.st === 1) { B.st = 0; if (th) this._loose(th, 0, 0.5, 0); }
      this._leaveSpot(a); this._idle(a, 0.1);
      if (a.hunger < 0.6) a.k = 0.2;
    }
  }

  _stepBall(dt) {
    const S = this._live, B = this._ballS;
    if (S.play.length < 2) return;
    if (B.th < 0) {
      B.th = this._takeThing(T_BALL);
      if (B.th < 0) return;
      this._tint(B.th, this._paint.ball[S.seed % 3]);
      const s = S.play[0], x = s.x + 0.3, z = s.z - 0.3;
      this._give(B.th, H_FIXED, -1, x, S.ground(x, z) + 0.1, z, 0, 0);
      B.st = 0; B.from = -1; B.to = -1;
    }
    const th = this._things[B.th];
    if (B.st === 0) return;
    B.t += dt;
    const f = B.from >= 0 ? this._people[B.from] : null;
    if (B.st < 3) {
      if (!f || !f.active || f.over || f.job !== D_BALL) { B.st = 0; this._loose(th, 0, 0.4, 0); return; }
      let o = null;
      for (let b_ = 0, b; (b = this._people[b_]); b_++) if (b.active && b !== f && b.job === D_BALL && b.step === 2 && !b.over && !b.nav) { o = b; break; }
      if (B.st === 1) { if (o && f.step === 2 && !f.nav && B.t > 0.7 && !f.onCar && !o.onCar && hyp(o.x - f.x, o.z - f.z) > 1.5) { B.st = 2; B.t = 0; B.to = o.i; } return; }
      if (!o) { B.st = 1; B.t = 0; return; }
      if (B.t < 0.42) return;
      // away it goes, onto the other one's hands, or past them
      B.to = o.i; B.miss = this._rand() < 0.13; B.st = 3; B.t = 0; B.T = 0.62 + hyp(o.x - f.x, o.z - f.z) * 0.07;
      const off = B.miss ? 0.9 : 0, c = Math.cos(o.yaw), s = Math.sin(o.yaw);
      const tx = o.x + s * 0.34 * (B.miss ? -2 : 1) + c * off, tz = o.z + c * 0.34 * (B.miss ? -2 : 1) - s * off, ty = o.y + 1.05 * o.scale;
      th.hold = H_FREE; th.u = 1; th.life = 0; th.rest = 0; th.floor = NaN;
      th.vx = (tx - th.x) / B.T; th.vz = (tz - th.z) / B.T; th.vy = (ty - th.y) / B.T + 0.5 * 9.81 * B.T; th.wx = -7; th.wz = 2;
      return;
    }
    const o = this._people[B.to];
    if (!o.active || o.over || o.job !== D_BALL) { B.st = 0; return; }
    if (B.t >= B.T) {
      if (B.miss) { B.st = 0; return; }
      B.st = 1; B.t = 0; B.from = B.to; B.to = -1;
      this._give(B.th, H_RIGHT, B.from, 0, 0, 0, 0, 0.14);
    }
  }

  // ================================================================ the dog
  _setDog(S) {
    const D = this._dog;
    D.on = false; D.food = -1; D.who = -1; D.walk = false; D.speed = 0; D.pick = -1;
    if (!S.dogHome) return;
    D.on = true;
    D.x = S.dogHome.x; D.z = S.dogHome.z; D.yaw = (S.seed % 5) * 0.5 - 1; D.scale = 0.88 + 0.24 * ((S.seed >>> 6) % 8) / 8;
    D.mode = S.wrecked ? DOG_SIT : DOG_LIE; D.t = 0; D.dur = 8 + this._rand() * 10; D.cd = 70 + this._rand() * 160; D.lie = D.mode === DOG_LIE ? 1 : 0; D.sit = 0; D.up = 0; D.head = 0; D.nod = 0; D.bark = 0; D.gait = 0; D.wag = 0; D.wagA = 0; D.chew = 0;
    const fur = this._paint.fur[(S.seed >>> 5) % this._paint.fur.length];
    D.body = this._takeThing(T_DOG_BODY); D.headT = this._takeThing(T_DOG_HEAD); D.tail = this._takeThing(T_DOG_TAIL);
    for (let k = 0; k < 4; k++) { D.legs[k * 3] = this._takeThing(T_DOG_UPPER); D.legs[k * 3 + 1] = this._takeThing(T_DOG_LOWER); D.legs[k * 3 + 2] = this._takeThing(T_DOG_PAW); }
    for (const i of [D.body, D.headT, D.tail, ...D.legs]) { const th = this._things[i]; th.hold = H_DOG; th.sx = th.sy = th.sz = D.scale; this._tint(i, fur); }
  }

  _dogGo(x, z, speed, then) {
    const D = this._dog, S = this._live;
    this._fresh(S);
    D.n = this._nav.solve(S.open, D.x, D.z, x, z); D.k = 0;
    if (!D.n) { D.mode = DOG_SIT; D.t = 0; D.dur = 6; return false; }
    for (let i = 0; i < D.n * 2; i++) D.path[i] = this._nav.out[i];
    D.walk = true; D.pace = speed; D.mode = then; D.t = 0;
    return true;
  }

  _stepDog(dt) {
    const D = this._dog, S = this._live;
    if (!D.on) return;
    D.t += dt; D.cd -= dt;
    let turn = D.yaw;
    if (D.walk) {
      const gx = D.path[D.k * 2], gz = D.path[D.k * 2 + 1], d = hyp(gx - D.x, gz - D.z), step = D.speed * dt;
      D.speed += (D.pace - D.speed) * (1 - Math.exp(-6 * dt));
      if (d <= step + 0.05) { if (++D.k >= D.n) { D.walk = false; D.t = 0; } } else {
        turn = Math.atan2(gx - D.x, gz - D.z);
        D.x += (gx - D.x) / d * step; D.z += (gz - D.z) / d * step;
      }
      D.gait += step * (D.speed > 2.2 ? 5.2 : 8.5) / D.scale;
    } else D.speed = 0;

    const danger = this._threat.on, loud = this._alarm.level >= 2;
    const cook = this._people[R_COOK], eater = this._dogFriend();
    let look = null, lx = 0, ly = 0.5, lz = 0, wag = 0.25, sit = 0, lie = 0, up = 0, nose = 0;
    if (danger && D.mode !== DOG_FLEE) {
      this._dogDrop();
      let best = null, bs = -1e9;
      for (let b_ = 0, b; (b = S.back[b_]); b_++) { const sc = hyp(b.x - this._threat.x, b.z - this._threat.z) - 0.5 * hyp(b.x - D.x, b.z - D.z); if (sc > bs) { bs = sc; best = b; } }
      if (best) this._dogGo(best.x + 0.8, best.z, 5.4, DOG_FLEE);
    }
    switch (D.mode) {
      case DOG_LIE: lie = 1; wag = 0.05; if (this._pass.on && this._pass.t < 3) { look = true; lx = this._pass.x; ly = 0.6; lz = this._pass.z; } if (D.t > D.dur || loud) this._dogNext(S); break;
      case DOG_SIT: if (!D.walk) { sit = 1; if (loud) { look = true; lx = this._alarm.x; lz = this._alarm.z; ly = 0.8; } } if (D.t > D.dur && !loud) this._dogNext(S); break;
      case DOG_WANDER: if (!D.walk) { nose = 1; if (D.t > D.dur) this._dogNext(S); } wag = 0.5; break;
      case DOG_BEG:
        if (!D.walk) {
          // sits bolt upright beside the cook, eyes on the food
          sit = 1; wag = 1; look = true;
          turn = Math.atan2(S.grill.x - D.x, S.grill.z - D.z);
          if (cook.active && cook.food >= 0) { const f = this._things[cook.food]; lx = f.x; ly = f.y; lz = f.z; } else { lx = cook.x; ly = 1.4; lz = cook.z; }
          if (D.t > D.dur) this._dogNext(S);
        }
        break;
      case DOG_FRIEND:
        if (!D.walk) {
          if (!eater) { this._dogNext(S); break; }
          sit = 1; wag = 0.9; look = true;
          turn = Math.atan2(eater.x - D.x, eater.z - D.z);
          lx = eater.handR[0]; ly = eater.handR[1]; lz = eater.handR[2];
          if (D.t > D.dur) this._dogNext(S);
        }
        break;
      case DOG_FETCH: {
        // something edible on the ground
        const f = D.pick >= 0 ? this._things[D.pick] : null;
        if (!f || !f.on || f.hold !== H_FREE) { D.pick = -1; this._dogNext(S); break; }
        look = true; lx = f.x; ly = f.y; lz = f.z; wag = 1;
        if (!D.walk) { nose = 1; if (D.t > 0.7) { this._dogTake(D.pick); D.pick = -1; D.mode = DOG_EAT; D.t = 0; } }
        break;
      }
      case DOG_STEAL: {
        const pl = this._servePlatter();
        if (!pl || pl.n < 2) { this._dogNext(S); break; }
        const th = this._things[pl.th];
        look = true; lx = th.x; ly = th.y + 0.05; lz = th.z; wag = 0.6;
        if (!D.walk) {
          turn = Math.atan2(th.x - D.x, th.z - D.z);
          up = 1;
          if (D.t > 0.75) {
            // got one, and away
            for (let k = 0; k < PLATTER_N; k++) if (pl.items[k] >= 0) { const i = pl.items[k]; pl.items[k] = -1; pl.n--; this._dogTake(i); break; }
            D.thefts++; this._stats.thefts++;
            D.cd = 240 + this._rand() * 300;
            const b = S.back[(this._rand() * S.back.length) | 0] || S.dogHome;
            if (!this._dogGo(b.x + 0.6, b.z, 4.6, DOG_RUN)) D.mode = DOG_EAT;
            if (cook.active && !cook.over && cook.job === D_IDLE) this._start(cook, D_SHOO);
          }
        }
        break;
      }
      case DOG_RUN: wag = 0.2; if (!D.walk) { D.mode = DOG_EAT; D.t = 0; } break;
      case DOG_EAT: lie = 1; nose = 1; D.chew += dt; if (D.t > 5) { this._dogDrop(true); this._dogNext(S); } break;
      default: // DOG_FLEE
        if (!D.walk && !danger) { look = true; lx = this._threat.x; lz = this._threat.z; if (D.t < 5) D.bark = Math.max(D.bark, 0.1); else if (!S.wrecked) this._dogNext(S); else { D.mode = DOG_SIT; D.t = 0; D.dur = 1e9; } }
        break;
    }
    // a car close by is worth a bark
    if (this._pass.on && !D.walk && !loud && Math.abs(this._pass.gap) < 30 && hash01(this._live.seed + 9, this._pass.no) < 0.22) D.bark = 0.5;
    if (D.bark > 0) { D.bark -= dt; look = true; lx = this._pass.x; ly = 0.7; lz = this._pass.z; }
    if (D.who >= 0 && !D.walk) { const w = this._people[D.who]; look = true; lx = w.x; ly = 1.2; lz = w.z; wag = 1; if (!w.active || w.job !== D_PET) D.who = -1; }

    const e = 1 - Math.exp(-5 * dt);
    D.yaw = wrapPi(D.yaw + wrapPi(turn - D.yaw) * (1 - Math.exp(-8 * dt)));
    D.sit += (sit - D.sit) * e; D.lie += (lie - D.lie) * e; D.up += (up - D.up) * (1 - Math.exp(-7 * dt)); D.wag += (wag - D.wag) * e;
    D.wagA += dt * (6 + 14 * D.wag);
    let hy = 0, hp = 0;
    if (look) {
      hy = clamp(wrapPi(Math.atan2(lx - D.x, lz - D.z) - D.yaw), -1.3, 1.3);
      hp = clamp(-Math.atan2(ly - (D.y + 0.6 * D.scale), hyp(lx - D.x, lz - D.z) + 0.05), -0.9, 0.7);
    } else hy = 0.3 * Math.sin(this._time * 0.7);
    if (nose && !D.walk) hp = 0.9 + 0.15 * Math.sin(this._time * 7);
    if (D.bark > 0) hp -= 0.35 * Math.max(0, Math.sin(this._time * 17));
    D.head += (hy - D.head) * (1 - Math.exp(-8 * dt)); D.nod += (hp - D.nod) * (1 - Math.exp(-(nose || D.bark > 0 ? 20 : 8) * dt));
    this._drawDog(S, D);
  }

  /** Somebody with a plate worth sitting next to. */
  _dogFriend() {
    let best = null, bd = 9;
    const D = this._dog;
    for (let a_ = 0, a; (a = this._people[a_]); a_++) {
      if (!a.active || a.job !== D_EAT || a.step !== 4 || a.plate < 0) continue;
      const d = hyp(a.x - D.x, a.z - D.z);
      if (d < bd) { bd = d; best = a; }
    }
    return best;
  }

  _dogNext(S) {
    const D = this._dog;
    D.t = 0; D.dur = 7 + this._rand() * 14;
    if (S.wrecked) { D.mode = DOG_SIT; D.dur = 1e9; return; }
    if (this._alarm.level >= 2) { D.mode = DOG_SIT; return; }
    for (let th_ = 0, th; (th = this._things[th_]); th_++) if (th.on && th.hold === H_FREE && th.rest && FOOD_COLOR[th.kind] && this._dogGo(th.x, th.z, 1.9, DOG_FETCH)) { D.pick = th.i; return; }
    const pl = this._servePlatter(), server = this._people[R_SERVER];
    if (D.cd < 0 && pl && pl.n >= 3 && server.job !== D_SERVE && S.steal && !this._pass.on && this._dogGo(S.steal.x, S.steal.z, 1.5, DOG_STEAL)) return;
    const r = this._rand();
    if (r < 0.36 && S.beg && !this._people[R_COOK].over && this._dogGo(S.beg.x, S.beg.z, 1.5, DOG_BEG)) { D.dur = 14 + this._rand() * 20; return; }
    const f = this._dogFriend();
    if (r < 0.6 && f) { const s = f.seat >= 0 ? S.seats[f.seat] : null; const x = s ? s.ax - Math.sin(s.yaw) * 0.12 : f.x + 0.6, z = s ? s.az - Math.cos(s.yaw) * 0.12 : f.z - 0.4; if (this._dogGo(x, z, 1.4, DOG_FRIEND)) { D.dur = 12 + this._rand() * 16; return; } }
    if (r < 0.82) { const b = S.back[(this._rand() * S.back.length) | 0] || S.dogHome; if (this._dogGo(b.x + this._rand() - 0.5, b.z + this._rand() - 0.5, 1.3, DOG_WANDER)) { D.dur = 2 + this._rand() * 4; return; } }
    if (this._dogGo(S.dogHome.x, S.dogHome.z, 1.3, DOG_WANDER)) { D.dur = 0.6; if (hyp(D.x - S.dogHome.x, D.z - S.dogHome.z) < 1) { D.walk = false; D.mode = DOG_LIE; D.dur = 14 + this._rand() * 25; } }
  }

  _dogTake(i) { this._dog.food = i; this._give(i, H_DOG, -1, 0, 0, 0, 0, 0); }
  _dogDrop(eaten = false) {
    const D = this._dog;
    if (D.food >= 0) { if (eaten) this._drop(D.food); else this._loose(this._things[D.food], 0, 0.5, 0); }
    D.food = -1;
  }

  /** Body from the mode, feet on the ground, legs bent to fit between the two. */
  _drawDog(S, D) {
    const k = D.scale, gy = S.ground(D.x, D.z);
    D.y = gy;
    const run = D.speed > 2.4 ? 1 : 0, go = clamp(D.speed / 0.8, 0, 1);
    const stand = Math.max(0, 1 - D.sit - D.lie);
    const hop = go * (run ? 0.045 * Math.sin(D.gait) : 0.012 * Math.abs(Math.sin(D.gait * 2)));
    let by = 0.420 * stand + 0.252 * D.sit + 0.118 * D.lie + hop, pitch = -0.85 * D.sit + (run ? 0.07 * Math.sin(D.gait + 1) : 0);
    // up on the hind legs with the front paws on the table's edge
    by += 0.17 * D.up; pitch -= 0.95 * D.up;
    const y = gy + by * k;
    const c = Math.cos(D.yaw), s = Math.sin(D.yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const put = (i, lx, ly, lz, dyaw, pit, roll) => {
      // body-local point, pitched with the body, then turned
      const th = this._things[i], yy = (ly * cp - lz * sp) * k, zz = (ly * sp + lz * cp) * k, xx = lx * k;
      th.x = D.x + xx * c + zz * s; th.z = D.z - xx * s + zz * c; th.y = y + yy;
      th.yaw = D.yaw + dyaw; th.pitch = pit; th.roll = roll;
    };
    put(D.body, 0, 0, 0, 0, pitch, 0);
    put(D.headT, 0, DOG_JOINTS[1][1], DOG_JOINTS[1][2], D.head, D.nod - 0.1 * D.lie, 0.22 * Math.sin(this._time * 0.9) * (D.sit > 0.5 ? 1 : 0.2));
    put(D.tail, 0, DOG_JOINTS[2][1], DOG_JOINTS[2][2], Math.sin(D.wagA) * (0.2 + 0.45 * D.wag), 0.42 * stand - 0.28 * D.sit - 0.72 * D.lie + 0.3 * run, 0);
    if (D.food >= 0) {
      const h = this._things[D.headT], f = this._things[D.food], ch = Math.cos(h.pitch), a = h.yaw;
      f.x = h.x + Math.sin(a) * 0.17 * k * ch; f.z = h.z + Math.cos(a) * 0.17 * k * ch; f.y = Math.max(gy + 0.03, h.y - 0.05 * k - Math.sin(h.pitch) * 0.17 * k); f.yaw = a + Math.PI / 2; f.pitch = 0; f.roll = 0;
    }
    // lying, the upper legs are folded away into the body: shorter in the picture
    const fold = D.lie, sole = DOG.sole;
    for (let n = 0; n < 4; n++) {
      const front = n < 2, side = n & 1 ? 1 : -1, sx = side * (DOG.hip[0] + (front ? 0.004 : 0.034) * fold + (front ? 0 : 0.014) * D.sit), ly = DOG.hip[1], lz = front ? DOG.hip[2] : DOG.hip[3];
      const u1 = 1 - (front ? 0.46 : 0.24) * fold, u2 = 1 - (front ? 0 : 0.30) * fold, L1 = DOG.upper * u1, L2 = DOG.lower * u2;
      // hip in the dog's upright frame, metres at scale 1
      const hyy = by + ly * cp - lz * sp, hz = ly * sp + lz * cp;
      const ph = D.gait + (run ? (front ? 0 : 2.4) + (n & 1 ? 0.35 : 0) : ((n === 0 || n === 3) ? 0 : Math.PI));
      const swing = Math.sin(ph), lift = Math.max(0, Math.cos(ph));
      let fz = hz + go * (run ? 0.17 : 0.085) * swing + (front ? 0.02 : -0.02) * stand, fy = sole + go * (run ? 0.1 : 0.05) * lift;
      if (front) { fz += 0.03 * D.sit + 0.115 * D.lie; } else { fz += 0.17 * D.sit + 0.10 * D.lie; }
      if (D.up > 0.02 && front) { fz += (0.16 - 0.02) * D.up; fy += (0.80 - sole) * D.up; }
      const dz = fz - hz, dy = fy - hyy, d = clamp(hyp(dz, dy), Math.abs(L1 - L2) + 0.012, L1 + L2 - 0.003);
      const aim = Math.atan2(dz, -dy);           // 0 = straight down, + = forward
      const bend = Math.acos(clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1));
      const a1 = aim + (front ? -bend : bend);    // elbows point back, knees forward
      const kz = hz + Math.sin(a1) * L1, ky = hyy - Math.cos(a1) * L1;
      const a2 = Math.atan2(hz + Math.sin(aim) * d - kz, ky - (hyy - Math.cos(aim) * d));
      const up = this._things[D.legs[n * 3]], lo = this._things[D.legs[n * 3 + 1]], paw = this._things[D.legs[n * 3 + 2]], pz = kz + Math.sin(a2) * L2, py = ky - Math.cos(a2) * L2;
      up.x = D.x + (sx * c + hz * s) * k; up.z = D.z + (-sx * s + hz * c) * k; up.y = gy + hyy * k; up.yaw = D.yaw; up.pitch = -a1; up.roll = 0;
      lo.x = D.x + (sx * c + kz * s) * k; lo.z = D.z + (-sx * s + kz * c) * k; lo.y = gy + ky * k; lo.yaw = D.yaw; lo.pitch = -a2; lo.roll = 0;
      paw.x = D.x + (sx * c + pz * s) * k; paw.z = D.z + (-sx * s + pz * c) * k; paw.y = gy + py * k; paw.yaw = D.yaw; paw.pitch = go * lift * (run ? 0.9 : 0.6); paw.roll = 0;
      up.sy = k * u1; lo.sy = k * u2;
    }
  }

  // ================================================================ things: where they are, frame by frame
  /** Something thrown away for the dog to find. */
  _toss(i) {
    const S = this._live, to = S.beg || S.meet, th = this._things[i], T = 0.62;
    this._loose(th, 0, 0, 0);
    th.vx = (to.x - th.x) / T; th.vz = (to.z + 0.3 - th.z) / T; th.vy = (S.ground(to.x, to.z) - th.y) / T + 0.5 * 9.81 * T;
  }

  _holdAt(th, a, right) {
    // seat of each kind of thing in a hand: metres to the left, up and forward of the palm
    const sg = right ? 1 : -1;
    let x = 0, y = 0, z = 0;
    switch (th.kind) {
      case T_CAN: x = 0.046 * sg; y = -0.055; z = 0.012; break;
      case T_PLATE: x = -0.03 * sg; y = 0.034; z = 0.085; break;
      case T_PLATTER: x = -0.1 * sg; y = 0.036; z = 0.06; break;
      case T_BALL: x = 0.07 * sg; y = 0.0; z = 0.07; break;
      case T_BOTTLE: x = 0.05 * sg; z = 0.01; break;
      case T_PHONE: x = 0.02 * sg; y = 0.085; z = 0.03; break;
      case T_BUNB: case T_BUNT: case T_SAUCE: y = 0; break;
      default: break;
    }
    x += th.ox; y += th.oy; z += th.oz;
    const h = this._hand, S = this._live, c = Math.cos(a.yaw), s = Math.sin(a.yaw);
    let hx, hy, hz;
    if (this._crowd.castHand(a.h, right ? "R" : "L", h)) { hx = S.X(h[9], h[11]); hy = h[10] - S.py; hz = S.Z(h[9], h[11]); } else { const r = right ? a.handR : a.handL; hx = r[0]; hy = r[1]; hz = r[2]; }
    const p = this._pt;
    p[0] = hx + x * c + z * s; p[1] = hy + y; p[2] = hz - x * s + z * c;
    p[3] = hx; p[4] = hy; p[5] = hz;
    return p;
  }

  /** Direction of the tool in the right hand: at the tip while it works, lazily down otherwise. */
  _toolAim(a, hx, hy, hz, dt) {
    const v = this._v;
    let yaw = a.yaw, pitch = 0.62, k = 1 - Math.exp(-9 * dt);
    if (a.useTip) {
      const t = a.tip;
      this._toCamp(a, t[0], t[1], t[2], v);
      const dx = v[0] - hx, dy = v[1] - hy, dz = v[2] - hz, l = hyp(dx, dz);
      if (l > 0.05) { yaw = Math.atan2(dx, dz); pitch = -Math.atan2(dy, l); }
      k = 1 - Math.exp(-26 * dt);
    } else if (hy - a.y > 1.35 * a.scale) pitch = -1.15; // waved in the air
    if (a.toolNew) { a.toolNew = false; k = 1; }
    a.toolYaw = wrapPi(a.toolYaw + wrapPi(yaw - a.toolYaw) * k);
    a.toolPitch += (pitch - a.toolPitch) * k;
  }

  _stepThings(dt) {
    const L = this._things, P = this._people, S = this._live;
    for (let a_ = 0, a; (a = P[a_]); a_++) {
      if (!a.active) continue;
      // a phone comes out of the pocket for pictures
      if (a.phone && a.phoneT < 0 && a.can < 0 && a.plate < 0) { a.phoneT = this._takeThing(T_PHONE); this._give(a.phoneT, H_RIGHT, a.i, 0, 0, 0, 0, 0); } else if (!a.phone && a.phoneT >= 0) { this._drop(a.phoneT); a.phoneT = -1; }
      if (a.tool < 0 && !(a.role === R_HELPER)) continue;
      const p = this._handOf(a, true);
      this._toolAim(a, p[0], p[1], p[2], dt);
    }
    for (let n = 0; n < L.length; n++) { const th = L[n]; if (th.on && th.hold !== H_THING) this._moveThing(th, dt, S, P); }
    for (let n = 0; n < L.length; n++) { const th = L[n]; if (th.on && th.hold === H_THING) this._moveThing(th, dt, S, P); }
    this._writeThings();
  }

  _handOf(a, right) {
    const p = this._pt, h = this._hand, S = this._live;
    if (this._crowd.castHand(a.h, right ? "R" : "L", h)) { p[0] = S.X(h[9], h[11]); p[1] = h[10] - S.py; p[2] = S.Z(h[9], h[11]); } else { const r = right ? a.handR : a.handL; p[0] = r[0]; p[1] = r[1]; p[2] = r[2]; }
    return p;
  }

  _moveThing(th, dt, S, P) {
    let x = th.ox, y = th.oy, z = th.oz, yaw = th.oyaw, pitch = th.opitch, roll = th.oroll;
    switch (th.hold) {
      case H_DOG: return;
      case H_FIXED: break;
      case H_THING: {
        const b = this._things[th.ref];
        if (!b.on) { this._clearThing(th); return; }
        const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
        x = b.x + th.ox * c + th.oz * s; y = b.y + th.oy; z = b.z - th.ox * s + th.oz * c; yaw = b.yaw + th.oyaw;
        break;
      }
      case H_FREE: this._fly(th, dt, S); return;
      default: {
        const a = P[th.ref];
        if (!a || !a.active) { this._clearThing(th); return; }
        if (th.hold === H_BOTH) {
          const r = this._handOf(a, true), rx = r[0], ry = r[1], rz = r[2], l = this._handOf(a, false);
          const c = Math.cos(a.yaw), s = Math.sin(a.yaw), oy = th.kind === T_CRATE ? -0.17 : 0.004, oz = th.kind === T_CRATE ? 0.02 : 0.09;
          x = (rx + l[0]) / 2 + oz * s; y = (ry + l[1]) / 2 + oy; z = (rz + l[2]) / 2 + oz * c;
          yaw = a.yaw; pitch = 0; roll = 0;
          if (th.kind === T_RAWTRAY) yaw = a.yaw;
        } else if (th.hold === H_TIP) {
          const h = this._handOf(a, true), cp = Math.cos(a.toolPitch), len = TOOL * 0.97;
          x = h[0] + Math.sin(a.toolYaw) * cp * len; z = h[2] + Math.cos(a.toolYaw) * cp * len; y = h[1] - Math.sin(a.toolPitch) * len + th.oy;
        } else {
          const p = this._holdAt(th, a, th.hold === H_RIGHT);
          x = p[0]; y = p[1]; z = p[2]; yaw = a.yaw + th.oyaw;
          if (th.kind === T_TONGS || th.kind === T_SPATULA || th.kind === T_SPOON) { yaw = a.toolYaw; pitch = a.toolPitch; roll = 0; } else if (th.kind === T_KNIFE) { yaw = a.yaw + 0.12; pitch = 0.2; } else if (th.kind === T_CAN) {
            // tipped towards the mouth when it is up there
            const lift = smooth01((p[4] - a.y - (a.sitting ? 0.92 : 1.2) * a.scale) / 0.16);
            pitch = -0.95 * lift; y += 0.035 * lift; z -= 0.02 * lift * Math.cos(a.yaw); x -= 0.02 * lift * Math.sin(a.yaw);
          } else if (th.kind === T_PHONE) pitch = -0.12;
        }
        break;
      }
    }
    if (th.u < 1) {
      th.u = Math.min(1, th.u + dt * th.du);
      const f = smooth01(th.u);
      x = th.fx + (x - th.fx) * f; y = th.fy + (y - th.fy) * f + th.arc * Math.sin(Math.PI * th.u); z = th.fz + (z - th.fz) * f;
      const k = 1 - Math.exp(-16 * dt);
      yaw = th.yaw + wrapPi(yaw - th.yaw) * k; pitch = th.pitch + (pitch - th.pitch) * k; roll = th.roll + (roll - th.roll) * k;
    }
    th.x = x; th.y = y; th.z = z; th.yaw = yaw; th.pitch = pitch; th.roll = roll;
  }

  /** Thrown, dropped or knocked over. */
  _fly(th, dt, S) {
    if (th.rest) return;
    if (th.life > 0 && (th.life -= dt) <= 0) { this._clearThing(th); return; }
    const isBall = th.kind === T_BALL, r = isBall ? 0.1 : th.kind === T_CAN ? 0.033 : 0.014;
    th.vy -= 9.81 * dt;
    th.x += th.vx * dt; th.y += th.vy * dt; th.z += th.vz * dt;
    th.pitch += th.wx * dt; th.roll += th.wz * dt;
    if (th.life > 0) return; // on its way into the bin
    const floor = S.ground(th.x, th.z) + r;
    if (isBall && th.z > S.ropeZ - 0.35) { th.z = S.ropeZ - 0.35; th.vz = -0.4 * Math.abs(th.vz); } // never onto the road
    if (th.y > floor) return;
    th.y = floor;
    if (th.vy < 0) th.vy *= isBall ? -0.55 : -0.28;
    const k = isBall ? 0.86 : 0.5;
    if (Math.abs(th.vy) < 0.5) th.vy = 0;
    th.vx *= Math.exp(-dt * (isBall ? 1.4 : 9)); th.vz *= Math.exp(-dt * (isBall ? 1.4 : 9));
    if (th.vy > 0) { th.vx *= k; th.vz *= k; th.wx *= 0.5; th.wz *= 0.5; }
    if (isBall) th.wx = hyp(th.vx, th.vz) / 0.1; else {
      // it settles flat
      const flat = Math.round(th.pitch / Math.PI) * Math.PI, e = 1 - Math.exp(-10 * dt);
      th.pitch += (flat - th.pitch) * e; th.roll += (Math.round(th.roll / Math.PI) * Math.PI - th.roll) * e;
      if (th.kind === T_CAN) th.pitch += (Math.PI / 2 - flat) * e;
      th.wx *= Math.exp(-8 * dt); th.wz *= Math.exp(-8 * dt);
    }
    if (th.vy === 0 && hyp(th.vx, th.vz) < 0.05 && Math.abs(th.wx) + Math.abs(th.wz) < 0.6) { th.rest = 1; th.vx = th.vz = 0; }
  }

  _writeThings() {
    const d = this._data, L = this._things;
    for (let n = 0; n < L.length; n++) {
      const th = L[n], o = th.slot * 16;
      if (!th.on) { if (d[o + 12] !== 0) for (let k = 0; k < 16; k++) d[o + k] = 0; continue; }
      const cy = Math.cos(th.yaw), sy = Math.sin(th.yaw), cp = Math.cos(th.pitch), sp = Math.sin(th.pitch), cr = Math.cos(th.roll), sr = Math.sin(th.roll);
      const ax = th.sx, ay = th.sy, az = th.sz;
      d[o] = (cy * cr + sy * sp * sr) * ax; d[o + 1] = (sy * sp * cr - cy * sr) * ay; d[o + 2] = sy * cp * az; d[o + 3] = th.x;
      d[o + 4] = cp * sr * ax; d[o + 5] = cp * cr * ay; d[o + 6] = -sp * az; d[o + 7] = th.y;
      d[o + 8] = (cy * sp * sr - sy * cr) * ax; d[o + 9] = (sy * sr + cy * sp * cr) * ay; d[o + 10] = cy * cp * az; d[o + 11] = th.z;
      if (th.joint >= 0) { const r = DOG_JOINTS[th.joint]; for (let q = o; q < o + 12; q += 4) d[q + 3] -= d[q] * r[0] + d[q + 1] * r[1] + d[q + 2] * r[2]; }
      d[o + 12] = Math.max(1e-4, th.r); d[o + 13] = th.g; d[o + 14] = th.b; d[o + 15] = 1 + th.k;
    }
    this._tex.needsUpdate = true;
  }

  // ================================================================ smoke
  /** A burst when fat drips or the lid opens. */
  _puff(k) { const K = this.K; K.puff = Math.max(K.puff, k); K.puffT = 0; }

  _stepSmoke(dt) {
    const K = this.K, S = this._live, G = S.grill, st = K.style, em = this.emitters[0];
    const cooking = K.nOn > 0 && !S.wrecked;
    const v = this._v, shut = 1 - K.lid;
    // through the chimney with the lid down, off the whole grate with it open
    if (shut > 0.5) { this._on(G, st.vent[0], st.vent[2], v); v[1] = G.y + st.vent[1]; } else { this._on(G, 0.18 * Math.sin(this._time * 3.1), 0, v); v[1] = G.y + st.grate + 0.12; }
    const strength = cooking ? st.smoke * (0.35 + 0.065 * K.nOn) * (shut > 0.5 ? 0.75 : 1) : S.wrecked ? 0 : 0.12 * st.smoke;
    const p = this._p3;
    p.set(S.WX(v[0], v[2]), S.py + v[1], S.WZ(v[0], v[2]));
    em.active = cooking; em.x = p.x; em.y = p.y; em.z = p.z;
    em.level = cooking ? clamp((0.25 + 0.06 * K.nOn) * (0.45 + 0.55 * K.lid) + 0.4 * K.puff, 0, 1) : 0;
    const emit = this._effects && this._effects.emitGrillSmoke;
    if (typeof emit === "function") {
      if (K.puff > 0.1 && K.puffT <= 0) { emit.call(this._effects, p, Math.min(1.4, st.smoke * (0.5 + 0.7 * K.puff)), 0.25 + 0.6 * K.puff * st.smoke); K.puffT = 9; }
      this._smokeT -= dt * strength;
      if (this._smokeT <= 0 && strength > 0.02) { this._smokeT = 0.085 + 0.06 * this._rand(); emit.call(this._effects, p, strength, 0); }
    }
    if (K.puff > 0) K.puff = Math.max(0, K.puff - dt * 1.4);
    // now and then fat drips into the coals and a flame licks up between the bars
    K.flareT -= dt; K.flare = Math.max(0, K.flare - dt * 0.75);
    if (K.flareT <= 0) { const u = Math.abs(Math.sin(this._time * 91.7)); K.flareT = 4 + 9 * u; if (cooking && K.lid > 0.6) K.flare = 0.75 + 0.6 * u; }
    CAMP_MAPS.uCampFlare.value = cooking && K.lid > 0.6 ? Math.min(1.2, K.flare + 0.5 * K.puff) : 0;
  }
}

/** For tests and tools: the numbers other code may rely on. */
export const CAMP_LIFE_LIMITS = Object.freeze({
  startRadius: START_R, retireRadius: RETIRE_R, maxPeople: MAX_PEOPLE, maxDrawCalls: 1, group: CAMP_GROUP,
  bodyRadius: BODY_R, lookMin: LOOK_MIN, lookMax: LOOK_MAX, roles: ROLE_NAME, jobs: DO_NAME, styles: STYLES.map((s) => s.name),
  things: THING_COUNT, plainTriangles: 24000, // what the plain shapes of all things add up to, about
});
