/**
 * crowd-life.js — "Living Crowd": a small pool of hero spectators, staff and pit crew with
 * CPU pose rigs, hand-held props and a seeded vignette director that layers believable
 * race-day life (and reactions to the race) on top of the GPU-only stadium crowd.
 *
 * Presentation only: no physics colliders, no kernel access, zero heap allocation in
 * update()/notify() (all actors, props, vignettes, scratch frames are preallocated).
 *
 * Rendering: 8 body-part InstancedMeshes (pelvis, torso, head, hair, upper arms x2,
 * forearms x2, thighs x2, shins x2) + 14 prop InstancedMeshes = 22 draw calls max; meshes
 * with no live instances are hidden (0 draw calls). Hidden instances are zero-scale.
 *
 * API (consumed by app.js):
 *   new CrowdLife({ scene, ambience, THREE, seed, effects, applyWorldAtmosphere, layout?, track? })
 *   update(dtSec, ctx) · notify(kind, data) · reset() · root · stats
 *   hush · applause · carThreat(x, z, r) · clearSlots
 * Optional extras: triggerVignette(name, nearPos) · materials · setEffects(fx) · dispose()
 *
 * People for other modules (rescue.js, camp-life.js), see "cast" below:
 *   castClaim(role, x, y, z, yaw, opts) -> handle | -1 · castRelease(h, now) · castReleaseGroup(group, now)
 *   castWalk · castStop · castPlace · castFace · castYaw · castAct · castPose · castLook · castWatch · castProp · castPut · castTake · castClear · castBagYaw · castStowBag · castRideBags · castHelmet
 *   castHand · castHead · castNozzle · castPos · castBusy · castScared · castWatching · castDraw · castCount
 *
 * Safety: people jump clear of any car, borrowed or not; clearSlots opens the crowds drawn by crowd-mesh.js.
 * externalRescue / externalCamps: set once somebody else looks after accidents / the RV camps.
 */

import { sway } from "./crew-motion.js";
import { feel, feelTime } from "./crowd-feel.js";
import { Casualties } from "./casualties.js";
import { CrewFigures, HANDS, THING, crewLook } from "./crew-figures.js";
import { securityWindow, freeConcourse, obstructed, followRun, arrestStep, holdSleeve, releaseSleeve } from "./security-run.js";
import { armTo, headBalance, SCREEN, shoulderAt, wristFrame } from "./crew-space.js";
import { filledWrap } from "./concession-food.js";
import { offPickupPath, pickupRow } from "./concession-windows.js";
import { BUN, POPCORN, SODA, orders, snackGeometry, rideSnack, scatterSnack, fallSnack } from "./aisle-snacks.js";
import { Sale, carryItem, carrySnack, counterBuyer, counterReady, sipMotion, spilledItem, trayPose } from "./concessions.js";
import { pairFrame, NAPKIN, paperInHand, shirtDepth, splashHit, passPose, grasped, dabPose, reactionPose, guardContact } from "./spill-contacts.js";
import { beside, clearCast, stagePair } from "./spectator-ground.js";
import { nearStage } from "./people-near.js";
import { followStairs, stairWalk } from "./aisle-walk.js";
import { Gait, settle, within } from "./gait.js";
import { carry, GAIT_N } from "./human-gait.js";
import { MAX_FIRES, safeGround } from "./crowd-hazards.js";

const MAX_CROWD = 36;    // stands, banks, fan zones and pits
const MAX_RESCUE = 38;   // borrowed by rescue.js: two full crews
const MAX_CAMP = 20;     // borrowed by camp-life.js
const MAX_CARE = 28;     // only while somebody is hurt: helpers, medics and bearers of casualties.js
const CARE0 = MAX_CROWD + MAX_RESCUE + MAX_CAMP;
const MAX_ACTORS = CARE0 + MAX_CARE;
const MAX_VIG = 15;
const MAX_AMBIENT_VIG = 8;
const NPOSE = 20;
const GLAD_R = 170; // so far away they still see that he waves [m]
// A body is a chain, not a hinge: the trunk goes first, the head finds its place early, the upper arms swing after it and the forearms last,
// and what is heavy and hangs goes a little too far before it settles. For each kind of joint: how fast it follows, and how much it is damped (1: no overshoot).
const JOINTS = [2, 2, 2, 3, 3, 4, 4, 5, 4, 4, 5, 1, 1, 1, 1, 1, 1, 1, 5, 5]; // of the 20 channels: 1 legs and hips, 2 trunk, 3 head, 4 upper arms, 5 forearms
const CHAIN = [null, null, [1.10, 0.82], [1.25, 0.76], [1.00, 0.62], [0.82, 0.56]], CHAIN_CREW = [null, null, [1.05, 0.90], [1.20, 0.82], [0.98, 0.76], [0.86, 0.72]]; // gloves full of tools swing less
const CHAIN_SPECTATOR = [null, null, CHAIN[2], CHAIN[3], [1, .79], [.9, .76]];
const EASY = 0.82; // how much more calmly than their own rate says
const CHAIN_WORK = [null, null, [1.05, 0.97], [1.20, 0.85], [1.00, 0.99], [1.00, 0.99]]; // and at a wreck an arm goes where it has to and no farther, also when it lets go
const QUICK = [7, 5, 7, 8, 8, 14, 14, 16, 14, 14, 16, 12, 15, 12, 15, 2.5, 6, 8, 12, 12]; // how fast people turn each joint at most [rad/s], in the order of the pose
// Turning through a crouch moves the wrist with the knees, back
// and elbows together. Allow time to tuck the arms in on the rail.
const RAIL_RATE = [4, 4, 5, 8, 8, 6, 7, 8, 6, 7, 8, 8, 10, 8, 10, 2.5, 6, 8, 8, 8];
const MAX_PATH = 8;      // queued waypoints per walker
const WALK_RAMP = .38, VERGE_PIVOT = .5; // seconds
const WAVE_WIDTH = 4.0;  // Mexican-wave crest half-width [m]; keep equal to uCrowdWave.w in ambience.js

// Pose channels (radians unless noted)
const SB = 0, SR = 1, SY = 2, HP = 3, HY = 4, LR = 5, LA = 6, LE = 7, RR = 8, RA = 9, RE = 10;
const HL = 11, KL = 12, HR = 13, KR = 14, BOB = 15, RP = 16, HA = 17, LT = 18, RT = 19;
const ARMS = [LR, LA, LE, LT, RR, RA, RE, RT]; // in the order of human-gait.js

// Skeleton (metres, adult scale 1.0 ≈ 1.72 m)
const HIP_H = 0.05, HIP_X = 0.09, THIGH = 0.40, SHIN = 0.45;
const WAIST = 0.06, NECK = 0.48, SH_X = 0.19, SH_Y = 0.42, UARM = 0.28, FARM = 0.29;

// Frame slots inside actor.fr (12 floats each: col0, col1, col2, translation)
const F_ROOT = 0, F_PELV = 12, F_TORSO = 24, F_HEAD = 36, F_HANDL = 48, F_HANDR = 60, F_FOOTL = 72, F_FOOTR = 84, F_BASE = 96;

// Body meshes
const M_PELVIS = 0, M_TORSO = 1, M_HEAD = 2, M_HAIR = 3, M_UARM = 4, M_FARM = 5, M_THIGH = 6, M_SHIN = 7;
const NBODY = 8;

// Props
const P_BALLOON = 0, P_CAMERA = 1, P_PHONE = 2, P_CUP = 3, P_BALL = 4, P_CAP = 5, P_TRAY = 6, P_EXT = 7, P_TYRE = 8, P_LAPTOP = 9,
  P_HELMET = 10, P_FLAG = 11, P_KIT = 12, P_GROUND = 13, P_SNACK = 14;
const NPROP = 15;
const PROP_CAP = [4, 6, 16, 14, 2, 22, 3, 8, 8, 3, 18, 6, 34, 28, 12];
const PROP_NAMES = ["balloons", "long-lens cameras", "smartphones", "cups", "beach balls", "caps", "vendor trays", "fire extinguishers", "tyres", "laptops",
  "helmets", "marshal flags", "hand tools", "picnic things", "aisle snacks"];
// Several shapes share one mesh; Prop.sub picks which one an instance shows (see KIT_VERTEX)
const H_OPEN = 0, H_FULL = 1, H_FIRE = 2;
const T_BROOM = 0, T_BAG = 1, T_SCREEN = 2, T_CUTTER = 3, T_MAP = 4, T_FRISBEE = 5, T_BOOK = 6, T_SACK = 7, T_LEASH = 8,
  T_STRETCHER = 9, T_SHEET = 10, T_COVER = 11, T_COLLAR = 12, T_CLOTH = 13, T_BELTS = 14, T_PEN = 15;
const ROADSIDE = 10; // A case on the road belongs to this rescue until recovered.
// Detached kit, retained on its door until the vehicle finishes its trip.
// The handle rests on the stop below the arm rest in fleet-build.js.
const CAB_BAG = 8, HOOK_X = .729, HOOK_Y = .968, HOOK_Z = .462;
const G_BLANKET = 0, G_COOLBOX = 1, G_RADIO = 2, G_DOG = 3, G_DOG_SIT = 4, G_SUNHAT = 5, G_BACKPACK = 6;
// Attachment
const AT_NONE = 0, AT_HAND_R = 1, AT_HAND_L = 2, AT_HEAD = 3, AT_ROOT = 4, AT_TORSO = 5, AT_FREE = 6, AT_BOTH = 7, AT_HEEL = 8;

// Roles
const R_FAN = 0, R_KID = 1, R_PARENT = 2, R_SECURITY = 3, R_MARSHAL = 4, R_VENDOR = 5, R_PHOTOG = 6, R_MECH = 7, R_ENGINEER = 8,
  R_FIRE = 9, R_MEDIC = 10, R_RECOVERY = 11, R_DRIVER = 12, R_COOK = 13, R_HELPER = 14, R_SERVER = 15, R_HOST = 16, R_GUEST = 17;

// Actions
const A_IDLE = 0, A_SIT = 1, A_WALK = 2, A_CHEER = 3, A_CLAP = 4, A_PHONE = 5, A_SELFIE = 6, A_PHOTO = 7,
  A_PHOTO_KNEEL = 8, A_POINT = 9, A_ARGUE = 10, A_CRY = 14,
  A_COMFORT = 15, A_LOOK_UP = 16, A_HANDS_HEAD = 17, A_GASP = 18, A_DUCK = 19, A_FALL = 20, A_GETUP = 21,
  A_DANCE = 22, A_HUG = 23, A_HIGHFIVE = 24, A_WAVE = 25, A_TRAY = 26, A_HANDOVER = 27, A_SPILL = 28,
  A_WIPE = 29, A_BALL = 30, A_PICKUP = 31, A_SQUEEZE = 32, A_NAP = 33, A_STARTLE = 34, A_CARRY_KID = 35,
  A_RIDE = 36, A_EXTINGUISH = 37, A_ESCORT = 38, A_PUSH = 39, A_LAPTOP = 40, A_LEAN_WALL = 41, A_FIST = 42,
  A_JUMP = 43, A_SEPARATE = 44, A_REACH = 45, A_APOLOGY = 46, A_ARMS_CROSSED = 47, A_HOLD_UP = 48,
  A_REACH_UP = 49, A_PHONE_LOW = 50, A_DRINK = 51, A_CAM_LOW = 52, A_GROUND_SIT = 53, A_RUN = 54,
  A_COVER_MOUTH = 55, A_TURN_AWAY = 56, A_SHIELD_KID = 57, A_HUDDLE = 58, A_KNEEL_WORK = 59, A_FLAG = 60, A_SWEEP = 61,
  A_SCREEN = 62, A_CUTTER = 63, A_STEADY = 64, A_SIGNAL = 65, A_HELPED = 66, A_RADIO = 67, A_CARRY = 68, A_THUMBS_UP = 69,
  A_SIT_CHEER = 70, A_LIE = 71, A_LEAP = 72, A_TALK = 73, A_MAP = 74, A_THROW = 75, A_CATCH = 76, A_SIGN = 77, A_LOUNGE = 78,
  A_WAVE_BACK = 79, A_SPREAD = 80, A_POSE = 81,
  A_KNEES = 82, A_SOB = 83, A_JOY = 84, A_LETDOWN = 85, A_NERVES = 86, A_RELIEF = 87, A_AWE = 88, A_GUARD = 89;
const FEEL = []; // whole movements of crowd-feel.js
FEEL[A_KNEES] = "knees"; FEEL[A_SOB] = "sob"; FEEL[A_JOY] = "joy"; FEEL[A_LETDOWN] = "letdown"; FEEL[A_NERVES] = "nerves"; FEEL[A_RELIEF] = "relief"; FEEL[A_AWE] = "awe";

// Look modes
const L_NONE = 0, L_POINT = 1, L_CAR = 2, L_ACTOR = 3, L_CAM = 4, L_HELI = 5, L_PROP = 6;
// Facing modes
const FM_MOVE = 0, FM_YAW = 1, FM_LOOK = 2;

// Anchor kinds (bit flags)
const K_AISLE = 1, K_FRONT = 2, K_TOP = 4, K_PHOTO = 8, K_FAN = 16, K_BOOTH = 32, K_RV = 64, K_MED = 128, K_BANK = 256, K_RAIL = 512;

// Vignettes
const V_BALLOON = 0, V_SCUFFLE = 1, V_PHOTOG = 2, V_PHONES = 3, V_VENDOR = 4, V_SPILL = 5, V_BEACHBALL = 6,
  V_WAVE = 7, V_CELEBRATE = 8, V_HAT = 9, V_LATE = 10, V_HELI = 11, V_SHOULDERS = 12, V_NAPPER = 13,
  V_PICNIC = 14, V_FRISBEE = 15, V_RADIO = 16, V_DOG = 17, V_SLEEPER = 18, V_MAP = 19, V_AUTOGRAPH = 20,
  V_PIT = 21, V_EVAC = 22, V_MARSHAL = 23, V_PIT_CHEER = 24, V_PIT_HIGHFIVE = 25, V_SECURITY_RUN = 26;
const NV = 27;
const N_AMBIENT = 21;
const V_NAMES = ["balloon", "scuffle", "photographer", "phones", "vendor", "spill", "beachball", "wave",
  "celebrate", "hat", "late", "heli", "shoulders", "napper",
  "picnic", "frisbee", "radio", "dog", "sleeper", "map", "autograph", "pit_life", "evacuate", "fire_marshals",
  "pit_cheer", "pit_highfive", "security_run"];
const V_WEIGHT = [1.0, 0.35, 0.9, 1.1, 0.9, 0.16, 0.55, 0.45, 0.9, 0.5, 0.7, 0.55, 0.7, 0.4,
  1.5, 0.8, 0.9, 0.03, 0.8, 0.6, 0.7];
const V_COOLDOWN = [40, 90, 25, 14, 28, 210, 60, 110, 18, 50, 30, 35, 35, 60,
  14, 45, 30, 420, 40, 60, 45];
const V_MAXCONC = [1, 1, 2, 2, 1, 1, 1, 1, 2, 1, 1, 1, 1, 1, 3, 1, 1, 1, 1, 1, 1];
const V_MASK = [
  K_AISLE | K_FAN | K_TOP | K_RAIL,  // balloon
  K_AISLE | K_FAN,                   // scuffle
  K_PHOTO | K_FRONT,                 // photographer
  K_FRONT | K_AISLE | K_RV | K_FAN | K_RAIL, // phones
  K_AISLE | K_BOOTH,                 // vendor
  K_AISLE | K_FAN,                   // spill
  K_AISLE,                           // beachball (stand)
  0,                                 // wave (main stand, no anchor)
  K_FAN | K_FRONT | K_RV | K_AISLE | K_TOP | K_BANK, // celebrate
  K_AISLE,                           // hat
  K_AISLE,                           // late arrivals
  K_FRONT | K_FAN | K_RV | K_BANK,   // heli
  K_FRONT | K_FAN | K_RV | K_BANK | K_RAIL, // shoulders
  K_AISLE,                           // napper
  K_BANK | K_RV,                     // picnic
  K_BANK,                            // frisbee
  K_BANK | K_RAIL | K_RV,            // radio
  K_BANK | K_RV | K_RAIL,            // only on the protected outside of spectator lawns
  K_BANK | K_RV,                     // asleep under a hat
  K_FAN | K_RAIL | K_BANK,           // which way? a couple and a map
  K_FAN | K_RAIL,                    // autograph hunter
];
const V_DROPS_ON_CAUTION = [false, true, false, false, false, true, true, true, true, false, false, true, false, false,
  false, false, false, false, false, false, false];

// Fixed stations upstream of the finish group on the raised walkway.
const PIT_WALL = [-4.78, -3.58, -2.90];
// When there is room the finish party stands nearer the box. Keep
// the physical order in both directions through a retreat and return.
const railOrder = (pit, slot) => pit.flagsFirst && slot >= 3 && slot < 9 ? slot - 9 : slot;

// Bring both right palms to one point. Their shoulders start at different
// heights, and each torso is still settling from its own step along the rail.
const highFiveShoulder = new Float64Array(3), highFiveFrame = new Float64Array(12);
const flatWrist = [0, 0];
function meetPalms(a, b, t, interrupt, pair = false, lead = false) {
  if (t <= .09 || t >= 1.06 || interrupt >= 1 || !b || b.act !== A_HIGHFIVE || b.panicStage || b.dodge || b.taken) return;
  const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz);
  if (d < .35 || d > .94) return;
  const active = 1 - smooth01(interrupt);
  const release = active * smooth01((1.06 - t) / .36);
  const amount = release * smooth01((t - .14) / .32);
  // Bring the open fingers and palm pads onto the same plane.
  const ny = .001, k = Math.sqrt(1 - ny * ny) / d;
  const nx = dx * k, nz = dz * k;
  const pad = (pair ? .035 : .0345) + .01342 * (a.skinGirth || 0);
  const reach = smooth01((t - .31) / .22) * smooth01(((pair ? .81 : .83) - t) / .25);
  // A spectator is still turning on the tread. Meet within the lower
  // shoulder's reach arc and shorten the backswing beside the stairs.
  const aisle = pair && d < .78;
  // Keep travelling into the receiver's raised hand as their knee gives.
  const give = pair ? (lead ? .018 : -.018) * smooth01((t - .46) / .20) * smooth01((.91 - t) / .25) : 0;
  const gap = (aisle ? .65 : pair ? .84 : 1) * (.092 + .059 * (1 - smooth01((t - .34) / .18))) * (1 - reach) - give;
  const px = (a.x + b.x) * .5 - nx * gap, pz = (a.z + b.z) * .5 - nz * gap;
  const height = aisle ? 1.668 : pair ? 1.625 : 1.68;
  const py = (a.y + b.y) * .5 + Math.min(a.scale, b.scale) * (height + .02 * reach - .045 * smooth01((t - .61) / .31));
  const P = a.fin, s = a.scale, f = a.fr, root = highFiveShoulder, F = highFiveFrame;
  const lift = P[RR], out = P[RA], elbow = P[RE], twist = P[RT];
  shoulderAt(P, -1, 0, 0, 0, a.yaw, s, root);
  for (let k = 0; k < 3; k++)
    root[k] = f[F_TORSO + 9 + k] - SH_X * f[F_TORSO + k] + SH_Y * f[F_TORSO + 3 + k] - root[k];

  // The forearm ends at the palm centre for a straight wrist. Bending
  // at the cuff moves that centre, so feed the offset back to the elbow.
  let x = px, y = py, z = pz, roll = 0, bend = 0;
  for (let i = 0; i < 4; i++) {
    armTo(P, -1, root[0], root[1], root[2], a.yaw, s, x, y, z, pair ? .67 : .24, true);
    wristFrame(a, P, -1, flatWrist, F);
    roll = Math.atan2(-nx * F[6] - ny * F[7] - nz * F[8], nx * F[0] + ny * F[1] + nz * F[2]);
    bend = Math.asin(clamp((nx * F[3] + ny * F[4] + nz * F[5]) / s, -1, 1));
    const r = Math.tan(bend * .5);
    x = px - pad * nx * s - .05 * (s * nx + F[0] * Math.cos(roll) - F[6] * Math.sin(roll)) * r;
    y = py - pad * ny * s - .05 * (s * ny + F[1] * Math.cos(roll) - F[7] * Math.sin(roll)) * r;
    z = pz - pad * nz * s - .05 * (s * nz + F[2] * Math.cos(roll) - F[8] * Math.sin(roll)) * r;
  }
  P[RR] = lift + amount * wrapPi(P[RR] - lift);
  P[RA] = mix(out, P[RA], amount);
  P[RE] = mix(elbow, P[RE], amount);
  P[RT] = twist + amount * wrapPi(P[RT] - twist);
  // Keep the forearm folded until the hand has come up past the chest.
  const overhead = pair && (a.raised & 2);
  const fold = overhead ? 0 : (aisle ? .62 : pair ? .78 : 1) * active * smooth01((t - .09) / .183) * smooth01((.425 - t) / .18);
  P[RE] = mix(P[RE], 2.53, fold);
  if (pair) {
    // Let the elbow pass outside the ribs, then rotate the forearm
    // in as the palm passes eye level. Both shoulders are still turning.
    P[RT] -= .21 * fold;
    if (!overhead) P[RA] = mix(P[RA] + .12 * fold, .31, smooth01((t - .09) / .12) * smooth01((.435 - t) / .12));
  } else {
    P[RR] -= .33 * fold;
    P[RT] += .42 * fold;
    P[RA] -= .17 * fold;
  }

  // Open the palm during the lift. The elbow still has a little
  // way to travel when the fingers come up past the chin.
  const turn = release * smooth01((t - .09) / .255);
  a.cupWrist[2] = roll * turn;
  a.cupWrist[3] = (bend - .62 * fold) * turn;
  a.cupWrist[4] |= 2;
  // Relax the leading fingers first, independently of wrist rotation.
  a.cupWrist[5] = pair ? turn * (1 - .55 * smooth01((t - (lead ? .62 : .70)) / .22)) : turn;

  // The partner can leave the scene on any tick. Cache the solved
  // pose so an interrupted reach can follow its own shoulder to cover.
  const arm = a.releasePalm;
  arm[8] = .23 * Math.max(fold, turn);
  arm[0] = a.time + arm[8];
  arm[1] = P[RR]; arm[2] = P[RA]; arm[3] = P[RE]; arm[4] = P[RT];
  arm[5] = a.cupWrist[2]; arm[6] = a.cupWrist[3]; arm[7] = a.cupWrist[5];
}

function withdrawPalm(a) {
  const arm = a.releasePalm, P = a.fin;
  const keep = smooth01((arm[0] - a.time) / arm[8]);
  P[RR] += keep * wrapPi(arm[1] - P[RR]);
  P[RA] = mix(P[RA], arm[2], keep);
  P[RE] = mix(P[RE], arm[3], keep);
  P[RT] += keep * wrapPi(arm[4] - P[RT]);
  a.cupWrist[2] = keep * arm[5]; a.cupWrist[3] = keep * arm[6];
  a.cupWrist[4] |= 2; a.cupWrist[5] = keep * arm[7];
}

const TAU = Math.PI * 2;
// Blankets, cool boxes and hats; coats of dogs
const PICNIC = [0xc23b3b, 0x2f6fb0, 0x2f7d4f, 0xe0a53a, 0xece6d6, 0x8a4f9e, 0x3aa3a0];
const DOGS = [0xc89a5e, 0x3a2c22, 0xe8dcc6, 0x8a5a34, 0x23211f];

// ---------------------------------------------------------------- people borrowed by other modules
/** Role names of castClaim(). The first five draw on the rescue pool, the rest on the camp pool. */
const CAST_ROLE = Object.freeze({
  MARSHAL: R_MARSHAL, FIRE: R_FIRE, MEDIC: R_MEDIC, RECOVERY: R_RECOVERY, DRIVER: R_DRIVER,
  COOK: R_COOK, HELPER: R_HELPER, SERVER: R_SERVER, HOST: R_HOST, GUEST: R_GUEST, KID: R_KID,
});
const isRescueRole = (r) => r === R_MARSHAL || r === R_FIRE || r === R_MEDIC || r === R_RECOVERY || r === R_DRIVER;
/** Who gets a body from crew-figures.js, how long the show runs before they are fetched (s), and how near nobody changes his body in plain view (m). */
const isCrew = (r) => r === R_MARSHAL || r === R_FIRE || r === R_MEDIC || r === R_RECOVERY;
const ROLE_OF = { [R_MARSHAL]: "MARSHAL", [R_FIRE]: "FIRE", [R_MEDIC]: "MEDIC", [R_RECOVERY]: "RECOVERY" };
const FIGURES_AFTER = 0.5, FIGURES_SEEN = 60;
/** Act names of castAct(). */
const CAST_ACT = Object.freeze({
  IDLE: A_IDLE, CLAP: A_CLAP, CHEER: A_CHEER, POINT: A_POINT, PHONE: A_PHONE, WAVE: A_WAVE, FIST: A_FIST,
  ARMS_CROSSED: A_ARMS_CROSSED, HANDS_HEAD: A_HANDS_HEAD, COVER_MOUTH: A_COVER_MOUTH, TURN_AWAY: A_TURN_AWAY,
  SHIELD_KID: A_SHIELD_KID, KNEEL_WORK: A_KNEEL_WORK, FLAG: A_FLAG, SWEEP: A_SWEEP, SCREEN: A_SCREEN, CUTTER: A_CUTTER,
  STEADY: A_STEADY, SIGNAL: A_SIGNAL, SPRAY: A_EXTINGUISH, ESCORT: A_ESCORT, HELPED: A_HELPED, RADIO: A_RADIO, CARRY: A_CARRY,
  THUMBS_UP: A_THUMBS_UP, SIT: A_SIT, SIT_CHEER: A_SIT_CHEER, NAP: A_NAP,
  // beyond the contract, free to use
  HUDDLE: A_HUDDLE, WAVE_BACK: A_WAVE_BACK, SPREAD: A_SPREAD, TALK: A_TALK, LIE: A_LIE, GROUND_SIT: A_GROUND_SIT, LOUNGE: A_LOUNGE,
  KNEEL: A_COMFORT, GASP: A_GASP, DUCK: A_DUCK, JUMP: A_JUMP, DANCE: A_DANCE, HUG: A_HUG, HIGHFIVE: A_HIGHFIVE, LOOK_UP: A_LOOK_UP,
  PICKUP: A_PICKUP, REACH: A_REACH, HANDOVER: A_HANDOVER, TRAY: A_TRAY, DRINK: A_DRINK, PHONE_LOW: A_PHONE_LOW, PUSH: A_PUSH,
  APOLOGY: A_APOLOGY, THROW: A_THROW, CATCH: A_CATCH, LEAN: A_LEAN_WALL, MAP: A_MAP, SIGN: A_SIGN,
});
/** Things castProp() can put in somebody's hands: [prop mesh, shape, attachment]. */
const CAST_PROP = Object.freeze({
  EXTINGUISHER: [P_EXT, 0, AT_HAND_R], FLAG: [P_FLAG, 0, AT_HAND_R], BROOM: [P_KIT, T_BROOM, AT_BOTH], BAG: [P_KIT, T_BAG, AT_HAND_R],
  SCREEN: [P_KIT, T_SCREEN, AT_ROOT], CLOTH: [P_KIT, T_CLOTH, AT_ROOT], CUTTER: [P_KIT, T_CUTTER, AT_BOTH], SACK: [P_KIT, T_SACK, AT_BOTH], MAP: [P_KIT, T_MAP, AT_BOTH],
  PHONE: [P_PHONE, 0, AT_HAND_R], CUP: [P_CUP, 0, AT_HAND_R], LAPTOP: [P_LAPTOP, 0, AT_ROOT],
});
/** What an act needs in hand; supplied by itself and put away again when the act ends. */
const actProp = (act) => {
  switch (act) {
    case A_FLAG: return CAST_PROP.FLAG;
    case A_SWEEP: return CAST_PROP.BROOM;
    case A_SCREEN: return CAST_PROP.SCREEN;
    case A_CUTTER: return CAST_PROP.CUTTER;
    case A_SPREAD: return CAST_PROP.SACK;
    case A_MAP: return CAST_PROP.MAP;
    case A_EXTINGUISH: return CAST_PROP.EXTINGUISHER;
    case A_PHONE: case A_PHONE_LOW: return CAST_PROP.PHONE;
    default: return null;
  }
};
// Share of the passes each role looks up for (the rest are busy talking, eating or looking for the children)
const WATCH = new Float32Array(R_GUEST + 1).fill(0.92);
WATCH[R_KID] = 0.7; WATCH[R_VENDOR] = 0.4; WATCH[R_SECURITY] = 0.3; WATCH[R_MECH] = WATCH[R_ENGINEER] = 0.6; WATCH[R_MARSHAL] = 0.95;
const FRIGHT_R0 = 6, FRIGHT_V = 12;   // the fright starts this wide and spreads this fast (m, m/s)
const SOLEMN_R = 140;                 // whoever is this close to a bad crash stays quiet
const MAX_CARS = 5;       // the player and the four rivals app.js offers
const CAR_HALF_W = 1.15, CAR_HALF_L = 2.6;
const DECK_H = 0.35; // claimed this far above the ground = standing on a roof deck or lorry bed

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
function hash2(a, b) {
  const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return v - Math.floor(v);
}
// People watching together tend to notice the same thing. A section shares a little of
// that timing, friends more, and each person still has an independent response.
function neighbours(a, seed) {
  const section = hash2(Math.floor(a.x / 9) + seed, Math.floor(a.z / 9));
  const friends = a.vig >= 0 ? hash2(a.vig, seed) : hash2(Math.floor(a.x / 3) + seed, Math.floor(a.z / 3));
  return 0.38 * section + 0.62 * friends;
}
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
function mix(a, b, t) {
  return a + (b - a) * t;
}
// Distance covered while the fraction of missing speed falls from
// weight to zero with a smoothstep. Both endpoint accelerations vanish.
function easeStep(d, ramp, weight) {
  const t = d / ramp;
  return d * (1 - weight + weight * t * t * (1 - .5 * t));
}

function smooth01(t) {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

// Orders can end at any point, including while both people hold the cup.
// Remember the solved arms on the actors. A new scene may reuse the sale.
const RETURN_TRAY = .72;
function stopServing(a, sale) {
  if (!a.posed || a.zeroed) return;
  const exit = a.saleExit;
  exit.start = a.time;
  for (let i = 0; i < ARMS.length; i++) exit.arms[i] = a.fin[ARMS[i]];
  for (let i = 0; i < 5; i++) exit.arms[ARMS.length + i] = a.cupWrist[i];
  if (a !== sale.staff) {
    // Keep an arm that was still down by the buyer's side below the lip.
    exit.reach = smooth01((a.fin[RE] - .52) / .78);
  } else {
    exit.lean = a.fin[SB];
    exit.reach = clamp(sale.staffUp * (sale.tray ? 1.18 : 1), 0, 1);
    exit.take = sale.pull * (1 - sale.release);
    exit.away = smooth01((sale.lift - .24) / .76) * (1 - smooth01((sale.take - .24) / .76));
  }
}

function leaveSale(a, exit, keep) {
  // Preserve the left hand's support if the server still has the tray or counter.
  const supported = a.cupWrist[4] & 1;
  if (supported && a.propL >= 0 && !exit.take) return; // both hands already follow the tray
  for (let i = supported ? 4 : 0; i < ARMS.length; i++) {
    const k = ARMS[i], delta = exit.arms[i] - a.fin[k];
    a.fin[k] += keep * (k === LR || k === RR || k === LT || k === RT ? wrapPi(delta) : delta);
  }
  for (let i = supported ? 2 : 0; i < 4; i++) {
    const delta = exit.arms[ARMS.length + i] - a.cupWrist[i];
    a.cupWrist[i] += keep * (i % 2 ? delta : wrapPi(delta));
  }
  if (supported && a.propL >= 0) {
    // Lift the empty fingers past the rim before the descending shoulder
    // can carry them through the board.
    const lean = Math.max(0, a.fin[SB] - exit.lean);
    a.fin[RR] += (lean + exit.take * (1 - exit.away) * .34 * smooth01((a.time - exit.start) / .08)) * keep;
  }
  a.cupWrist[4] |= exit.arms[ARMS.length + 4];
}

// ---------------------------------------------------------------- pooled records
function resetSpectator(a) {
  a.gestureMemory.fill(0);
  a.gestureWrist = a.lastGesture = a.previousAct = -1;
  a.raised = a.fistRelease = a.armLower = 0;
  a.armGoal = A_IDLE;
  a.applause = a.clapRelease = a.armTravel = 0;
  a.ramp = 1;
  a.takeoff = a.jumpSupport = a.pump = a.rebound = 0;
  a.hop = -1; a.landBy = 0; a.cancelHop = false;
  a.spring = a.clearance = a.point = 0;
}

// Rest the left forearm above the right one.
function stackArms(tg) {
  tg[LR] = .818; tg[LA] = -.139; tg[LE] = 1.725; tg[LT] = 1.337;
  tg[RR] = .48; tg[RA] = -.023; tg[RE] = 1.337; tg[RT] = 1.394;
}

// A stationary celebration. The pose chooses the effort, while the
// two planted boots keep their world contacts through compression and
// push-off. Express time in units of sqrt(scale), so gravity is the
// same for a child and an adult. One complete landing per takeoff.
function celebrate(a, dt, requested) {
  const g = a.tread;
  a.spring = a.clearance = a.point = a.jumpSupport = 0;
  if (a.own || a.cast || a.taken || a.set || a.exact || a.brace || a.zeroed ||
      a.attachTo >= 0 || a.lift > .01 || dt > .25) {
    a.hop = -1;
    a.landBy = 0;
    return 0;
  }
  const s = a.seed, scale = Math.sqrt(a.scale);
  if (a.hop < 0) {
    if (!requested || g.U[0] >= 0 || g.U[1] >= 0) return 0;
    a.hop = 0;
    a.rebound = 0;
    // Let a raised hand come down before the next upswing.
    a.pump = smooth01((Math.max(a.was[LR], a.was[RR]) - .9) / 1.5);
    a.cancelHop = false;
  } else a.hop += dt / scale;
  // Keep one effort through landing. A second push can be smaller
  // without retiming the previous jump or using the wall clock.
  const relax = a.rebound;
  const dip = .19 + .036 * s + .083 * a.pump - .03 * relax, up = .17;
  const air = (.255 + .06 * s) * (1 - .18 * relax), absorb = .18 - .016 * relax;
  const leave = dip + up, land = leave + air, rise = land + absorb;
  const end = rise + .25, cycle = end + .24 * (1 - s), t = a.hop;
  if (t >= end) {
    if (!requested) a.hop = -1;
    else if (t >= cycle) {
      a.hop -= cycle;
      a.pump = 0;
      a.rebound = .51 + .45 * Math.sin(relax * 6.17 + s * 17);
    }
    return 0;
  }
  const depth = (.09 + .023 * s) * (1 - .24 * relax), extension = .031, v = 4.905 * air;
  if (t < dip && !requested) a.cancelHop = true;
  if (a.cancelHop && t >= dip) {
    const u = (t - dip) / .24;
    a.spring = -depth * (1 - smooth01(u));
    if (u >= 1) a.hop = -1;
    return 0;
  }
  if (!a.cancelHop && t >= dip && t < land) {
    a.landBy = a.time + (land - t + .105) * scale;
  }
  if (!a.moving || t < land) g.calm = .08;
  a.jumpSupport = smooth01((t - dip) / up) * (1 - smooth01((t - land) / .105));
  if (t < dip) a.spring = -depth * smooth01(t / dip);
  else if (t < leave || t >= land && t < rise) {
    // Start and end at the velocity of the free flight. Load the
    // hips first, then leave the floor over the balls of the feet.
    const push = t < leave, d = push ? up : absorb;
    const u = push ? (t - dip) / d : (rise - t) / d;
    a.spring = mix(-depth, extension, smooth01(u)) - v * d * u * u * (1 - u);
    a.point = .39 * smooth01((u - .54) / .46);
  } else if (t < land) {
    const f = t - leave, tuck = Math.sin(Math.PI * f / air);
    const y = 4.905 * f * (air - f);
    a.spring = extension + y;
    a.clearance = y + .026 * tuck * tuck;
    a.point = .39 - (.08 + .10 * relax) * tuck * tuck;
  } else a.spring = -depth * (1 - smooth01((t - rise) / (end - rise)));
  // The arms begin the upswing before the knees straighten.
  return smooth01((t - dip + .115) / .265) * (1 - smooth01((t - land) / .425));
}

// Bring both palms to the centre of the chest. Use the actual upper
// arm and elbow pose so the timing of a wave ending cannot carry
// the hands through each other on the first clap.
function prepareClap(a, p, weight) {
  const t = a.applause, seed = a.seed, vary = seed * 13;
  const f = (t - .49) * (7.2 + 2.1 * seed) + .14 * Math.sin(t * 3.4 + vary);
  const release = Math.abs(Math.sin(f)), amp = .092 + .034 * Math.sin(t * 3.7 + vary);
  const gap = Math.max(0, (release - .17) / .83);
  const sep = .0368 + amp * gap * gap * (2 - gap);
  // The palms close on one plane. Free the leading shoulder again
  // as the arms spring apart.
  const meet = weight * (1 - smooth01((release - .17) / .48));
  const level = (p[RR] - p[LR]) * .5 * meet;
  const flex = (p[RE] - p[LE]) * .5 * meet;
  const spread = (p[RR + 1] - p[LR + 1]) * .5 * meet;
  p[RR + 1] -= spread; p[LR + 1] += spread;
  p[RE] -= flex; p[LE] += flex;
  p[RR] -= level; p[LR] += level;
  return sep;
}

// A front-row elbow may have tucked in to clear the pane. Use the
// solved lengths and preserve those elbow and shoulder adjustments.
function closeClap(p, sep, weight) {
  for (let i = 0; i < 2; i++) {
    const k = i ? RR : LR, j = i ? RT : LT;
    const abd = p[k + 1], e = p[k + 2];
    const span = SH_X + (UARM + .236 * Math.cos(e)) * Math.sin(abd);
    const reach = .236 * Math.cos(abd) * Math.sin(e);
    if (reach <= .06) continue;
    // While a raised arm is still folding, the target can lie beyond
    // its reach. Approach the outer limit without hitting a hard stop.
    const u = (span - sep) / reach;
    const x = u > .68 ? .85 - .0289 / (u - .51) : Math.max(u, -.22);
    p[j] = mix(p[j], Math.asin(x), weight * smooth01((reach - .06) / .12));
  }
}

class Actor {
  constructor(i, THREE) {
    this.i = i;
    this.mi = -1; // slot in the body meshes (kept dense so that few people mean few instances)
    this.active = false;
    this.role = R_FAN;
    this.scale = 1;
    this.vig = -1;
    this.x = 0; this.y = 0; this.z = 0;
    this.yaw = 0; this.faceYaw = 0; this.faceMode = FM_MOVE;
    this.lookMode = L_NONE; this.lookX = 0; this.lookY = 0; this.lookZ = 0; this.lookRef = -1;
    this.act = A_IDLE; this.actT = 0; this.fast = false;
    this.react = 0; this.reactT = 0; this.passCd = 0; this.feelAct = 0; this.feelT = 0; this.rise = 0;
    this.reply = 0; this.replyWait = 0; this.replyDur = 0; this.replyLook = L_NONE; this.raceReply = false;
    this.coverAt = Infinity;
    this.startle = 0;
    this.busy = false;
    this.panicStage = 0; this.panicT = 0; this.panicX = 0; this.panicZ = 0;
    this.fleeAge = 0; this.fleeSpeed = 0; this.fleePush = 0; this.fleeCheck = 0; this.fleeLook = 0;
    this.moving = false; this.speed = 1.3;
    this.routeD = this.turnAhead = this.strideSpeed = 0;
    this.depart = this.arrive = 1;
    this.previousBend = this.bend = 0;
    this.exitX = this.exitZ = this.entryX = this.entryZ = 0;
    this.entryR = this.exitR = this.vergeTurn = 0;
    this.sx = 0; this.sy = 0; this.sz = 0; this.tx = 0; this.ty = 0; this.tz = 0; this.moveLen = 0; this.moveD = 0;
    this.path = new Float32Array(MAX_PATH * 3); this.pathN = 0; this.pathI = 0;
    this.gait = 0;
    this.leaving = false; this.leaveT = 0; this.leaveWait = 0; this.exiting = false;
    this.attachTo = -1; this.ride = null; this.setDown = null;
    // A slot can carry a rider or be lowered, never both. The child keeps
    // its own landing record even if the parent's slot has been reassigned.
    this.ridePose = i < MAX_CROWD ? { x: 0, y: 0, z: 0, pitch: 0, roll: 0, lift: 0, bx: 0, bz: 0,
      back: 0, raise: 0, spread: 0, twist: 0, bend: 0, release: -1 } : null;
    this.stand = -1;
    this.anchor = null;
    this.lift = 0; // height above the ground while dropping off someone's shoulders
    this.onScreen = false;
    this.inPit = false; this.railSlot = -1; this.releasePalm = null;
    this.pairPalm = i < MAX_CROWD ? new Float64Array(9) : null;
    this.railWait = 0; // positive while sheltered, -1 on the way back
    // Per-scene scratch flags
    this.f_delay = 0; this.f_fall = 0; this.f_ground = 0; this.f_hf = 0; this.f_evacStop = NaN;
    this.seed = 0; this.time = 0;
    this.propR = -1; this.propL = -1; this.capProp = -1;
    this.dropSpeed = 0;
    this.saleExit = i < MAX_CROWD ? { start: -1, arms: new Float32Array(ARMS.length + 5), take: 0, away: 0, reach: 0, lean: 0 } : null;
    this.sale = null; this.sip = this.toss = this.spillStart = this.sipDelay = 0;
    this.leftHand = new Float32Array(5); this.rightHand = new Float32Array(5);
    this.lipY = 0.112; this.lipZ = 0.108;
    // Two wrist angles per hand. The last flag turns the left palm up.
    this.cupWrist = new Float32Array(6);
    this.signFit = 0;
    this.breath = this.effort = 0; this.speaking = false;
    this.fig = -1; this.look = -1; this.hands = null; this.simple = false; this.figT = 0; // the body from crew-figures.js
    this.pose = new Float32Array(NPOSE); this.speeds = new Float32Array(NPOSE); this.aim = new Float32Array(NPOSE); this.eased = false; this.wasV = this.wasYaw = this.wasSpun = 0; this.wasDt = 0; this.worked = -9;
    this.tgt = new Float32Array(NPOSE);
    this.fin = new Float32Array(NPOSE); this.was = new Float32Array(NPOSE);
    // Joint rates, both wrists and the six arm angles before a pane correction.
    this.gestureMemory = new Float32Array(NPOSE + 4 + 6);
    resetSpectator(this);
    this.fr = new Float64Array(108);
    this.tread = new Gait();  // where the feet stand and how the hips move over them
    this.kitGrip = null;
    this.brace = false;       // the hands are on something: the body stays where the pose has it
    this.nx = 0; this.ny = 0; this.nz = 0; // neck (shoulder-ride seat) world position
    this.dist = 0; this.inView = false; this.lodAcc = 0; this.posed = false; this.zeroed = true;
    this.nozzle = new THREE.Vector3();
    this.sprayDir = new THREE.Vector3();
    this.waveLift = 0;
    // Borrowed people (cast API)
    this.cast = false; this.gen = 1; this.group = 0;
    this.shown = true;        // castDraw
    this.balance = false;      // stabilize head roll only when free of the load
    this.fixation = null;      // exact gaze specified by the medical rig
    this.sight = new Float64Array(3); this.tracking = false; // world point resolved with the animated head
    this.taken = 0;           // 1 hurt, 2 helping: casualties.js moves them, nobody else gives them orders
    this.spin = 0;            // turned about their own length while lying: 0 on the back, pi on the face
    this.slow = false;        // rooted to the spot: notices a car too late
    this.own = false;         // the caller drives the pose channels itself
    this.calm = 0; this.elbows = 1; this.ownPose = new Float32Array(NPOSE); this.ownRate = 0; this.exact = false; // exact: somebody has worked out where each limb has room, nothing here may move it
    this.set = false; this.roll = 0; // held in place by castPlace()
    this.deck = NaN; this.yOff = 0; // fixed floor height, or a small offset from the ground
    this.autoProp = -1; this.helmProp = -1; this.team = -1;
    this.camera = null;
    this.watch = 0;           // share of passing cars they look up for
    this.feetWant = 0; this.feetLow = 0; // feet this far below the seat (sitting on a bank)
    this.slope = 0;           // how fast the ground falls away in front of them
    // Out of the way of a car
    this.dodge = 0; this.dodgeT = 0; this.ghost = false;
    // After a crash: 1 has taken in what happened; where they were before they ran; the child in their arms
    this.gazeT = 0; this.gazeWait = 0; this.gazeX = 0; this.gazeY = 0; this.gazeZ = 0; this.gazeCar = null; // a look that interrupts nothing
    // Watching the race: a pass is one car, or several close together
    this.trackS = NaN; this.trackX = 0; this.trackZ = 0;
    this.passOn = false; this.passN = 0; this.passT = 0; this.passGap = 0; this.passLook = false; this.passCheer = false; this.passRow = 0;
    this.aside = 0; this.asideYaw = 0; // direction along the pane before ducking, or zero away from it
    this.leadR = false;       // the child they lead away walks on their right
    this.grief = 0;
    this.solemn = 0; this.homeX = NaN; this.homeZ = 0; this.pair = -1; this.returned = false;
  }
}

// Palm centres and the direction of each hand's local X axis in camera
// space. The left fingers curl up under the barrel, the right around the
// shutter grip. Only the pad depth depends on the person's size.
const barrelGrip = { x: .012, y: -.044, z: .125, normal: [.17279, -.33948, .92461], twist: 1.12, curl: .89 };
const shutterGrip = { x: -.112, y: .019, z: -.0205, normal: [.97539, -.03, .21842], twist: .2132, curl: .8252 };
const lensShoulder = new Float64Array(3), lensWrist = new Float64Array(12);

function frameCamera(a, palms) {
  const p = a.camera, f = a.fr, P = a.fin, s = a.scale;
  const c = p.lens.frame, u = smooth01(p.lens.lift), aim = smooth01((u - .1) / .9);
  // Carry the lens above the glass at the front of a stand. Elsewhere
  // let it point down, clearing the chest before rotating up to the eye.
  const rail = a.stand >= 0;
  fCopy(c, 0, f, F_TORSO);
  fTrans(c, 0, -.038, rail ? .32 : .235, .22 + .11 * u);
  fRotY(c, 0, aim * P[HY]);
  fRotX(c, 0, mix(rail ? .025 : .37, P[HP], aim));
  // The finder sits 30 mm left and 65 mm above the camera centre.
  // Keep it in line with the right eye and leave room for the nose.
  const arc = .054 * Math.sin(Math.PI * u);
  for (let j = 0; j < 3; j++) {
    const eye = f[F_HEAD + 9 + j] - (.034 + .03 / s) * f[F_HEAD + j]
      + (p.lens.eye - .065 / s) * f[F_HEAD + 3 + j] + (p.lens.depth + .04 / s) * f[F_HEAD + 6 + j];
    c[9 + j] = mix(c[9 + j], eye, u) + arc * f[F_TORSO + 6 + j];
  }
  for (let j = 0; j < 9; j++) c[j] /= s; // same size camera on every body
  p.x = c[9]; p.y = c[10]; p.z = c[11];
  if (a.dodge || a.panicStage || a.taken || a.own || a.cast) return;
  cameraHand(a, palms, c, 1, barrelGrip, -.0595 * s - .006 * u + .005 * u * P[HY]);
  if (!a.react || a.busy) cameraHand(a, palms, c, -1, shutterGrip, 0);
  a.was.set(P); // start a release from the arms as they were actually drawn
}

function cameraHand(a, palms, c, side, grip, pad) {
  const P = a.fin, s = a.scale, f = a.fr, root = lensShoulder, w = lensWrist;
  // The hand grows with its wearer. The shutter housing does not.
  const x = grip.x + (side < 0 ? a.camera.lens.grip - .047 * (s - 1) : 0);
  const y = grip.y + pad, z = grip.z, n = grip.normal;
  const tx = c[9] + c[0] * x + c[3] * y + c[6] * z;
  const ty = c[10] + c[1] * x + c[4] * y + c[7] * z;
  const tz = c[11] + c[2] * x + c[5] * y + c[8] * z;
  const nx = c[0] * n[0] + c[3] * n[1] + c[6] * n[2];
  const ny = c[1] * n[0] + c[4] * n[1] + c[7] * n[2];
  const nz = c[2] * n[0] + c[5] * n[1] + c[8] * n[2];
  shoulderAt(P, side, 0, 0, 0, a.yaw, s, root);
  for (let j = 0; j < 3; j++)
    root[j] = f[F_TORSO + 9 + j] + side * SH_X * f[F_TORSO + j] + SH_Y * f[F_TORSO + 3 + j] - root[j];

  // Bending at the cuff moves the palm centre 49 mm beyond it.
  // Feed that displacement back into the elbow solve as in meetPalms.
  let px = tx, py = ty, pz = tz, roll = 0, bend = 0;
  for (let i = 0; i < 3; i++) {
    armTo(P, side, root[0], root[1], root[2], a.yaw, s, px, py, pz, grip.twist, true);
    wristFrame(a, P, side, flatWrist, w);
    roll = Math.atan2(-nx * w[6] - ny * w[7] - nz * w[8], nx * w[0] + ny * w[1] + nz * w[2]);
    bend = Math.asin(clamp((nx * w[3] + ny * w[4] + nz * w[5]) / s, -.72, .72));
    const r = .049 * Math.tan(.5 * bend), co = Math.cos(roll), sn = Math.sin(roll);
    px = tx - r * (s * nx + w[0] * co - w[6] * sn);
    py = ty - r * (s * ny + w[1] * co - w[7] * sn);
    pz = tz - r * (s * nz + w[2] * co - w[8] * sn);
  }
  const k = side > 0 ? 0 : 1, hand = k ? a.rightHand : a.leftHand;
  a.cupWrist[k * 2] = roll;
  a.cupWrist[k * 2 + 1] = bend;
  a.cupWrist[4] |= 1 << k;
  hand[2] = grip.curl;
  palms[(a.mi * 2 + k) * 4 + 2] = k ? .71 : grip.curl;
}

// From the eye line to a portrait grip. The forearm turns the palm,
// then the cuff bends across it. The thumb seats against the case and
// the pads of the fingers brace the back. Keep the phone rigid in that
// frame when the head turns further than the wrist can follow.
// For each bind hand: finger curl, palm angle, thumb-side slope, and
// the distance from the cuff to the centre in phone axes (mm).
// people-near body order, followed by the simple hand.
const PHONE_HAND = [
  [.421, .691, -.125, 77.3, 117.0, 33.9],
  [.517, .785, -.206, 86.3, 127.8, 31.3],
  [.302, .684, -.152, 87.0, 132.6, 40.4],
  [.567, .772, -.184, 96.4, 130.4, 65.1],
  [.440, .823, -.112, 78.3, 132.3, 42.6],
  [.397, .659, -.146, 74.8, 116.9, 30.8],
  [.541, .785, -.208, 86.2, 141.4, 46.4],
  [.803, .720, -.070, 53.5, 138.8, 28.3],
];
function framePhone(a, palm, tmp) {
  const f = a.fr, inv = 1 / a.scale, i = a.mi * 8 + 4;
  const simple = a.skinBody < 0, hand = PHONE_HAND[simple ? 7 : a.skinBody];
  const slope = hand[2], across = Math.sqrt(1 - slope * slope);
  const dx = f[F_HEAD + 6] * inv * inv, dy = f[F_HEAD + 7] * inv * inv, dz = f[F_HEAD + 8] * inv * inv;
  const x = dx * f[F_HANDR] + dy * f[F_HANDR + 1] + dz * f[F_HANDR + 2];
  const y = dx * f[F_HANDR + 3] + dy * f[F_HANDR + 4] + dz * f[F_HANDR + 5];
  const z = dx * f[F_HANDR + 6] + dy * f[F_HANDR + 7] + dz * f[F_HANDR + 8];
  // Keep a single branch of the turn, including the first lift when
  // the eye line goes through the long axis of the forearm.
  const tilt = within(Math.asin(clamp(-y / across, -.97, .97)) - hand[1], .39, .55);
  const turn = -Math.PI / 2 + Math.atan2(-x, Math.max(.36, -z)) -
    Math.atan2(slope, across * Math.cos(tilt + hand[1]));
  const roll = within(turn + 1.1, .42, .55) - 1.1;
  a.cupWrist[2] = roll; a.cupWrist[3] = tilt; a.cupWrist[4] |= 2;
  const girth = simple ? 0 : a.skinGirth;
  const size = inv - 1;
  a.rightHand[2] = hand[0] - .13 * girth - .04 * size;
  palm[i] = roll; palm[i + 1] = -tilt;
  palm[i + 2] = PHONE_HAND[7][0] - .04 * size; palm[i + 3] = -1.349;
  fCopy(tmp, 0, f, F_HANDR);
  fTrans(tmp, 0, 0, simple ? .054 : .049, 0);
  fRotY(tmp, 0, roll);
  fRotZ(tmp, 0, tilt + hand[1]);
  fRotY(tmp, 0, Math.asin(slope));
  // The long side of the portrait screen runs from heel to index.
  fRotZ(tmp, 0, -Math.PI / 2);
  fRotX(tmp, 0, Math.PI / 2);
  fRotZ(tmp, 0, -.96);
  // Keep the same full-size lower corner against large and small palms.
  fTrans(tmp, 0, .001 * hand[3] + .036 * size, .001 * hand[4] + .004 * girth + .0725 * size, .001 * hand[5]);
  for (let k = 0; k < 9; k++) tmp[k] *= inv;
}

// The ball is light and wide. Bring both palms down on either side
// and take it up with the chest, keeping the stance solver's shoulders.
const BALL_REACH = .73, BALL_RADIUS = .21, LOOSE_BALL = 5;
const beachShoulder = new Float64Array(3), beachWrist = new Float64Array(12);
function cradleBall(life, a, b, hold) {
  if (hold <= 0) return;
  const f = a.fr, P = a.fin, h = a.scale, root = beachShoulder, palm = life._palm.array;
  const t = a.vergeTurn ? a.routeD / a.speed : 0;
  const direction = a.yaw + P[SY] * smooth01(t / .4);
  const s = Math.sin(direction), c = Math.cos(direction);
  if (a.vergeTurn) {
    const rise = smooth01((t - .035) / .53), load = smooth01(t / .19);
    const reach = mix(.33, .405, rise) * h;
    const down = mix(.44, .26, rise) * h;
    b.x = mix(a.x + BALL_REACH * h * s, f[33] + SH_Y * f[27] + reach * s, load);
    b.y = mix(b.floorY, f[34] + SH_Y * f[28] - down, load);
    b.z = mix(a.z + BALL_REACH * h * c, f[35] + SH_Y * f[29] + reach * c, load);
    // The first few centimetres of lift may still be over rising grass.
    if (t < .34) b.y = Math.max(b.y, life._ground(b.x, b.z, a.y) + BALL_RADIUS);
  }
  // Leave room for the knees on the way down. The hands touch
  // opposite sides of the 42 cm ball, with the cuffs farther out.
  const span = BALL_RADIUS + (.0535 + (.11 + .18 * hold) * (1 - hold)) * h;
  for (let side = 1; side >= -1; side -= 2) {
    const i = side > 0 ? LR : RR, j = side > 0 ? LT : RT;
    const raise = P[i], spread = P[i + 1], bend = P[i + 2], twist = P[j];
    shoulderAt(P, side, 0, 0, 0, a.yaw, h, root);
    for (let k = 0; k < 3; k++)
      root[k] = f[F_TORSO + 9 + k] + side * SH_X * f[F_TORSO + k] + SH_Y * f[F_TORSO + 3 + k] - root[k];
    const tx = b.x + side * c * span, tz = b.z - side * s * span;
    let x = tx, y = b.y, z = tz, roll = 0, tilt = 0;
    // Recompute the reach after turning the palm at the cuff.
    const w = beachWrist;
    for (let k = 0; k < 2; k++) {
      armTo(P, side, root[0], root[1], root[2], a.yaw, h, x, y, z, .46);
      wristFrame(a, P, side, flatWrist, w);
      roll = Math.atan2(s * w[8] - c * w[6], c * w[0] - s * w[2]);
      tilt = Math.asin(clamp((c * w[3] - s * w[5]) / h, -.72, .72));
      if (k) break;
      const r = .05 * Math.tan(.5 * tilt), co = Math.cos(roll), sn = Math.sin(roll);
      x = tx - r * (h * c + w[0] * co - w[6] * sn);
      y = b.y - r * (w[1] * co - w[7] * sn);
      z = tz - r * (-h * s + w[2] * co - w[8] * sn);
    }
    const at = side > 0 ? 0 : 2, hand = side > 0 ? a.leftHand : a.rightHand;
    a.cupWrist[at] = roll * hold;
    a.cupWrist[at + 1] = tilt * hold;
    a.cupWrist[4] |= 1 << (at / 2);
    const iPalm = a.mi * 8 + at * 2;
    palm[iPalm + 2] = mix(palm[iPalm + 2], .31, hold);
    hand[2] = mix(hand[2], .19, hold);
    P[i] = mix(raise, P[i], hold); P[i + 1] = mix(spread, P[i + 1], hold);
    P[i + 2] = mix(bend, P[i + 2], hold); P[j] = mix(twist, P[j], hold);
  }
}

// One page in world space for both hands. +x faces the driver, +z
// runs along the binding toward the driver's supporting hand.
function signingBeat(v, d, kid) {
  const a = v.signing, t = v.t, phase = v.phase;
  const give = phase === 0 ? smooth01((t - .1) / .78) : 1;
  const read = phase === 1 ? smooth01((t - .19) / .88) : phase === 2 ? 1 - smooth01(t / .67) : 0;
  const tuck = phase === 3 ? smooth01((t - .18) / .55) : phase > 3 ? 1 : 0;
  const raise = give * (1 - tuck);
  // Wait until the new grip bears weight before the old one lets go.
  a.take = phase === 0 ? smooth01((t - .24) / .8) : phase === 3 ? 1 - smooth01((t - .06) / .55) : phase > 3 ? 0 : 1;
  a.offer = phase === 1 ? 1 - smooth01((t - .18) / .55) : phase === 2 ? smooth01((t - .04) / .54) : 1;
  // Withdraw along the cover before lowering the hand. On the return,
  // lift the spread thumb clear of the edge before sliding back in.
  a.slide = phase === 1 ? smooth01((t - .016) / .16) : phase === 2 ? 1 - smooth01((t - .575) / .17) : 0;
  // Bend ahead of returning the page, giving both heels time to settle.
  const returnBend = phase === 1 ? smooth01((t - 3.68) / .89) : phase === 2 ? smooth01((t + .32) / .89) : 0;
  a.lean = (phase === 0 ? smooth01(t / .8) : phase === 3 ? 1 - smooth01(t / .65) : phase > 3 ? 0 : 1)
    * (1 - .84 * read * (1 - returnBend));
  a.lower = a.lean * clamp(1.02 - (kid.y + 1.32 * kid.scale + .042 - d.y) / d.scale, .07, .14);
  a.write = phase === 1 ? smooth01((t - .3) / .79) * (1 - smooth01((t - 3.49) / .51)) : 0;
  a.tuck = tuck; a.read = read;
  a.wave = phase === 3 ? smooth01((t - .34) / .61) * (1 - smooth01((t - 1.86) / .61)) : 0;
  a.answer = phase === 3 && kid.act === A_JUMP ? smooth01((t - .74) / .36) * (1 - smooth01((t - 1.58) / .59)) : 0;
  const c = Math.cos(v.yaw), s = Math.sin(v.yaw);
  // Hold the book beside the ribs to leave room for the tucked elbow.
  const h = kid.scale, x = mix(.34 * h, .385, raise), z = mix(.19 * h, .138, raise) + .052;
  const y = kid.y + (1.12 + .20 * raise) * h + .073 * raise;
  const f = a.page;
  fInit(f, 0, 1, mix(kid.x + c * x + s * z, d.x - c * .37 + s * .036, read),
    mix(y, d.y + 1.105 * d.scale, read), mix(kid.z - s * x + c * z, d.z + s * .37 + c * .036, read));
  fRotY(f, 0, v.yaw);
  // Once the driver lets go, the book rocks on the child's palm.
  // Follow the previous leg compression so the wrist trails the push.
  const rock = tuck * kid.spring;
  fRotZ(f, 0, mix(mix(.16 + .08 * tuck, -.04, raise), -.21, read) + .88 * rock);
  fRotX(f, 0, -.29 * rock - .43 * (1 - raise));
  a.ink = phase === 0 ? 0 : phase === 1 ? smooth01((t - 1.30) / 1.95) : 1;
  signature(a, a.ink);
  a.py = .011 + .069 * (1 - smooth01((t - 1.07) / .23) + smooth01((t - 3.25) / .28));
}

// One large loop, smaller joined marks, then a trailing stroke. Use the
// same curve at mesh construction and for the tip of the marker.
function signature(a, u) {
  const loop = u * 7.6 * Math.PI, lead = 1 - smooth01((u - .13) / .28);
  a.px = -.005 + (.009 + .018 * lead) * Math.sin(loop);
  a.pz = .049 - .106 * u - (.006 + .011 * lead) * Math.sin(loop + .61);
}

function signingPose(a, v, P, thrust) {
  const e = v.signing, t = v.t, after = v.phase >= 3;
  const settle = after ? smooth01((t - 2.34) / .84) : 0;
  const chat = settle * smooth01(.5 + .55 * Math.sin(t * 1.81 + a.seed * 7));
  if (a.i === v.a[0]) {
    // Meet the child at their height. The pen stays by the chest
    // until the other hand has lifted the page into writing position.
    P[HL] = .245; P[KL] = .30; P[HR] = .21; P[KR] = .255; P[HA] = .065;
    P[BOB] = -e.lower;
    P[SB] = .04 + .19 * e.take + .31 * e.lean + .045 * chat;
    P[SR] = .035 * e.lean - .024 * chat;
    P[LR] = .05 + .13 * e.take + .07 * chat; P[LE] = .26 + .53 * e.take + .21 * chat;
    P[LA] = .14 + .06 * e.take; P[LT] = .18;
    // Lead with the elbow. Give two small waves from the forearm and
    // let the fingers come down last, before resuming the conversation.
    const wave = e.wave * Math.sin((t - .79) * 9.2);
    P[RR] = .15 + .54 * e.lean + (.22 + .14 * e.ink) * e.take + 1.25 * e.wave + .13 * chat;
    P[RA] = .16 + .15 * e.take + .17 * e.wave + .07 * wave;
    P[RE] = .59 + 1.55 * e.take + .47 * e.wave + .54 * chat;
    P[RT] = .27 + .13 * e.take - .12 * e.wave - .22 * wave + .24 * chat;
  } else {
    // Only the empty hand pumps. Load the knees, push and absorb the
    // landing once, with the book already tucked against the other arm.
    const dip = Math.max(0, -a.spring * 9);
    P[HL] = P[HR] = .115; P[KL] = P[KR] = .24;
    P[SB] = .05 + .096 * e.offer + .085 * dip - .075 * thrust;
    P[SR] = -.037 * e.offer + .041 * thrust;
    P[LR] = .12 - .10 * dip + 1.39 * e.answer + .10 * chat;
    P[LA] = .18 + .29 * e.answer; P[LE] = .45 + 1.18 * e.answer + .22 * chat;
    P[LT] = .16 - .13 * e.answer + .19 * e.answer * Math.sin((t - 1.15) * 8.7);
    P[RR] = .19; P[RA] = .16; P[RE] = .49; P[RT] = .24;
  }
}

// The eyes reach the page before the fingers. Return to eye contact
// as the child draws the book back in.
function signingLook(a, v, other, out) {
  if (!other) return false;
  const e = v.signing, f = e.page, driver = a.i === v.a[0];
  const w = v.phase === 0 ? smooth01((v.t - (driver ? .05 : .24)) / .56) :
    v.phase === 3 ? 1 - smooth01((v.t - (driver ? 0 : .22)) / .49) : v.phase > 3 ? 0 : 1;
  if (other.posed && !other.zeroed)
    out.set(other.fr[F_HEAD + 9], other.fr[F_HEAD + 10] + .12 * other.scale, other.fr[F_HEAD + 11]);
  else out.set(other.x, other.y + 1.56 * other.scale, other.z);
  out.x = mix(out.x, f[9] + e.write * e.pz * f[6], w);
  out.y = mix(out.y, f[10], w);
  out.z = mix(out.z, f[11] + e.write * e.pz * f[8], w);
  return true;
}

// The driver pinches lower on the barrel. Turn the hand out to leave
// room for the little finger above the page and raise the elbow on exit.
const PEN_GRIP = [.34, -.37, 1.17, 1.12, 1.11];
const BOOK_PAD = .0255, BOOK_COARSE = .12;
// Match the stance solver's actual shoulder. The grip is placed in
// world coordinates so the case stays still as the knees bend.
const kitShoulder = new Float64Array(3);
function reachKit(a, grip) {
  const P = a.fin, s = a.scale, f = a.fr;
  const root = kitShoulder, w = grip.weight;
  shoulderAt(P, -1, 0, 0, 0, a.yaw, s, root);
  for (let i = 0; i < 3; i++)
    root[i] = f[F_TORSO + 9 + i] - SH_X * f[F_TORSO + i] + SH_Y * f[F_TORSO + 3 + i] - root[i];
  const raise = P[RR], apart = P[RA], elbow = P[RE], twist = P[RT];
  armTo(P, -1, root[0], root[1], root[2], a.yaw, s, grip.x, grip.y + grip.lift, grip.z, 0.17, true);
  P[RR] = raise + w * wrapPi(P[RR] - raise);
  P[RA] = mix(apart, P[RA], w);
  P[RE] = mix(elbow, P[RE], w);
  P[RT] = twist + w * wrapPi(P[RT] - twist);
}

const signShoulder = new Float64Array(3), signWrist = new Float64Array(12);

// From the forearm to a marker pinched between the thumb and index
// finger. The marker keeps its own length on every size of hand.
function penFrame(a, f) {
  fTrans(f, 0, 0, .049, 0);
  fRotY(f, 0, a.cupWrist[2]);
  fRotZ(f, 0, a.cupWrist[3]);
  // All three skinned tiers meet at the same barrel location. Finish
  // adjusting for the shorter simple fingers before the first tier.
  const fit = Math.min(1, 2 * a.signFit);
  fTrans(f, 0, .068, -.074 - .0475 * fit, .025 - .014 * fit);
  for (let i = 0; i < 9; i++) f[i] /= a.scale;
  fRotX(f, 0, 1.095); fRotZ(f, 0, .34);
  fTrans(f, 0, 0, -.072, 0);
}

function reachPage(a, page, side, x, y, z, w, twist, pen = false, rise = 0) {
  if (w <= 0) return;
  const P = a.fin, s = a.scale, f = a.fr, o = side > 0 ? LR : RR, q = side > 0 ? LT : RT;
  const root = signShoulder, hand = signWrist;
  shoulderAt(P, side, 0, 0, 0, a.yaw, s, root);
  for (let i = 0; i < 3; i++)
    root[i] = f[F_TORSO + 9 + i] + side * SH_X * f[F_TORSO + i] + SH_Y * f[F_TORSO + 3 + i] - root[i];
  const tx = page[9] + x * page[0] + y * page[3] + z * page[6];
  const ty = page[10] + x * page[1] + y * page[4] + z * page[7] + rise;
  const tz = page[11] + x * page[2] + y * page[5] + z * page[8];
  const edge = side < 0 && !pen ? a.signFit : 0;
  const start = edge * .034;
  let px = tx - start * page[0], py = ty - start * page[1], pz = tz - start * page[2], roll = 0, bend = 0;
  // Follow the final shoulder after the stance solver. Turning the
  // wrist moves the tip of the pen, or the pads supporting the book.
  for (let i = 0; i < (pen ? 7 : edge ? 5 : 3); i++) {
    armTo(P, side, root[0], root[1], root[2], a.yaw, s, px, py, pz, twist, true);
    wristFrame(a, P, side, flatWrist, hand);
    if (pen) {
      hand[9] = hand[10] = hand[11] = 0;
      penFrame(a, hand);
      px = mix(px, tx - hand[9], .78); py = mix(py, ty - hand[10], .78); pz = mix(pz, tz - hand[11], .78);
    } else {
      const nx = (hand[0] * page[3] + hand[1] * page[4] + hand[2] * page[5]) / s;
      const ny = (hand[3] * page[3] + hand[4] * page[4] + hand[5] * page[5]) / s;
      const nz = (hand[6] * page[3] + hand[7] * page[4] + hand[8] * page[5]) / s;
      roll = side * Math.min(1.73, Math.atan2(Math.max(0, nz), -side * nx));
      bend = -side * Math.asin(clamp(ny, side < 0 ? -.85 : -.73, .80));
      const drop = .049 * s * ny;
      let inwards = 0;
      if (edge) {
        // Bring the web of the thumb up to the short edge. Project its
        // offset along the book as the elbow and palm change direction.
        hand[9] = hand[10] = hand[11] = 0;
        fTrans(hand, 0, 0, .049, 0);
        fRotY(hand, 0, roll);
        fRotZ(hand, 0, bend);
        fTrans(hand, 0, BOOK_PAD, -.104, .024);
        inwards = edge * (hand[9] * page[0] + hand[10] * page[1] + hand[11] * page[2]);
      }
      px = tx - drop * page[3] - inwards * page[0];
      py = ty - drop * page[4] - inwards * page[1];
      pz = tz - drop * page[5] - inwards * page[2];
    }
  }
  if (!pen) {
    const k = side > 0 ? 0 : 2;
    a.cupWrist[k] = w * roll; a.cupWrist[k + 1] = w * bend;
    a.cupWrist[4] |= 1 << (k / 2);
  }
  const base = a.was;
  P[o] = base[o] + wrapPi(P[o] - base[o]) * w;
  P[o + 1] = mix(base[o + 1], P[o + 1], w);
  P[o + 2] = mix(base[o + 2], P[o + 2], w);
  P[q] = base[q] + wrapPi(P[q] - base[q]) * w;
}

function bookLift(a, e) {
  return e.tuck * (a.spring + a.fin[BOB]) * a.scale;
}

// The simplest hand is a mitten. The coarsest skinned hand
// ends between it and the full fingers. Approach
// this measured depth gradually even when a detail tier changes.
function gripProgramme(a, step, coarse) {
  const target = a.skinBody < 0 ? 0 : a.coarseHand ? coarse : 1;
  a.signFit += clamp(target - a.signFit, -step, step);
}

function holdProgramme(a, v) {
  const e = v.signing, f = e.page;
  if (a.i === v.a[0]) {
    const angle = e.ink * 7.6 * Math.PI;
    a.cupWrist[2] = PEN_GRIP[0] + .09 * Math.sin(angle) * e.write + 1.18 * e.wave;
    a.cupWrist[3] = -PEN_GRIP[1] + .08 * Math.cos(angle) * e.write - 1.09 * e.wave;
    a.cupWrist[4] |= 2 | 4; // Right palm and the marker pinch.
    const pad = mix(.027, .057 + .019 * a.skinGirth, a.signFit);
    // Take the far corner so the two sets of fingertips pass each
    // other underneath. Centre the page only after the child lets go.
    reachPage(a, f, 1, .057, -.006 - pad * a.scale, mix(-.048, .047, e.read), e.take, mix(.42, .52, e.read));
    reachPage(a, f, -1, e.px, e.py, e.pz, e.write, .85, true);
  } else if (a.i === v.a[1]) {
    if (e.answer) {
      a.cupWrist[0] = -.88 * e.answer;
      a.cupWrist[1] = .15 * e.answer;
      a.cupWrist[4] |= 1;
    }
    if (e.offer > 0) {
      a.cupWrist[4] |= 8;
      a.cupWrist[5] = smooth01(e.offer / .75);
    }
    // The coarse palm ends in a single fan. The detailed fingers lie
    // flatter so the thumb can press against the other side.
    const pad = a.signFit <= BOOK_COARSE ? mix(.027, .031, a.signFit / BOOK_COARSE) :
      mix(.031, BOOK_PAD, (a.signFit - BOOK_COARSE) / (1 - BOOK_COARSE));
    const edge = mix(-.062, -.075 - .026 * e.slide, a.signFit);
    const clear = a.signFit * .043 * smooth01((1 - e.offer) / .11);
    reachPage(a, f, -1, edge, -.006 - pad * a.scale - clear, .022, e.offer, -.29 - .09 * a.signFit, false, bookLift(a, e));
  }
}

// A warning or an early exit can interrupt a reach. Start the next
// action from the arms as drawn, including the wrist corrections.
function leaveProgramme(a) {
  if (!a.posed || a.zeroed) return;
  for (let i = 0; i < ARMS.length; i++) {
    const c = ARMS[i];
    a.pose[c] = a.aim[c] = a.was[c] = a.fin[c];
    a.speeds[c] = 0;
  }
}

// A short backhand. The actors stay on their patch of grass. _tFrisbee
// still owns the clock, route, handoffs and interruptions.
const DISC_SIDE = .097, DISC_BACK = .103, DISC_PAD = .068;
const discWrist = new Float64Array(12);
const discSide = s => DISC_SIDE + .018 * s;
const discBack = s => DISC_BACK + .013 * s;
const discPad = s => .011 + DISC_PAD * s;
// The near hands start partly curled. Keep the finger pads at the same
// height under the rim across the seven binds, in people-near body order.
const DISC_BEND = [.011, .011, 0, .039, 0, 0, .020];
const DISC_GRIP = [.25, .12, .16, .19, .15, .28, .23].map(curl => [.05, .02, curl, .58, .38]);

function discPlay(life, a) {
  const v = life._vigs[a.vig];
  if (v?.type !== V_FRISBEE || !v.active || !a.busy || a.panicStage || a.dodge ||
      a.taken || a.own || a.cast || a.react || !life._A(v, a.i === v.a[0] ? 1 : 0)) return null;
  return v;
}

function discGrip(a, v, palms) {
  const send = v.a[v.k] === a.i, t = v.t;
  const meet = send ? !v.phase && a.act === A_CATCH ? 1 - smooth01(t / .24) : 0 :
    v.phase === 2 ? smooth01((t - .8) / .24) : 0;
  const pad = mix(DISC_BEND[a.skinBody] || 0, -.008, meet) + .125 * a.skinGirth;
  for (let side = 0; side < 2; side++) {
    let w = 0;
    if (send) {
      if (side) w = v.phase === 2 ? 1 - smooth01(t / .28) : 1;
      else if (!v.phase && a.act === A_CATCH) w = 1 - smooth01((t - .11) / .25);
    } else if (v.phase === 2) w = smooth01((t - .55) / .46);
    if (!w) continue;
    const k = side * 2, sign = side ? -1 : 1, f = a.fr, j = side ? F_HANDR : F_HANDL;
    // Face the pads upward in the actual forearm frame. The simple hand
    // mirrors its bend and has straight fingers in the bind pose.
    const roll = clamp(Math.atan2(sign * f[j + 7], -sign * f[j + 1]), -1.70, 1.70);
    const across = f[j + 1] * Math.cos(roll) - f[j + 7] * Math.sin(roll);
    const bend = clamp(Math.atan2(-sign * f[j + 4], -sign * across) + sign * pad, -.80, .80);
    a.cupWrist[k] = roll * w;
    a.cupWrist[k + 1] = bend * w;
    a.cupWrist[4] |= 1 << side;
    const p = a.mi * 8 + k * 2;
    palms[p] = mix(palms[p], -sign * roll, w);
    palms[p + 1] = mix(palms[p + 1], sign * bend, w);
    palms[p + 2] = mix(palms[p + 2], .99, w);
  }
}

function discPose(a, v, other, disc, P) {
  const send = v.a[v.k] === a.i, air = v.phase === 2, t = v.t;
  const throwTime = v.phase === 1 ? t : air ? .42 + t : 0;
  const load = send ? smooth01(throwTime / .18) : 0;
  const turn = smooth01((throwTime - .17) / .28);
  const settle = air ? smooth01((t - .14) / .61) : 0;
  const backhand = load * (1 - settle);
  const receive = send ? v.phase === 0 && a.act === A_CATCH ? 1 - smooth01(t / .4) : 0 :
    air ? smooth01((t - .43) / .37) : 0;
  // Plant the right foot before release, then step back. The receiver
  // gets the other foot down before closing both hands on the rim.
  const step = send && v.phase && (!air || t < .29);
  P[HL] = .12 + (!send && air && t > .33 || receive > .35 ? .135 : 0);
  P[KL] = .31; P[HR] = .15 + (step ? .20 : 0); P[KR] = .32; P[HA] = .065;
  P[BOB] = -.016 - .032 * receive - .016 * backhand;
  P[SB] = .075 + .185 * receive + .065 * backhand;
  P[SY] = (.50 - .77 * turn) * backhand;
  P[SR] = .065 * backhand * (1 - 2 * turn);
  P[LR] = .26 + .08 * backhand; P[LA] = .18 + .26 * backhand; P[LE] = .68 - .20 * backhand;
  P[RR] = .24; P[RA] = .18; P[RE] = .62; P[RT] = .22;
  // Keep the head on the incoming disc as the shoulders turn.
  const target = !send && air ? disc : other;
  const dx = target.x - a.x, dz = target.z - a.z;
  const dy = target.y + (target === disc ? 0 : 1.22 * other.scale) - a.y - 1.53 * a.scale;
  P[HY] = clamp(wrapPi(Math.atan2(dx, dz) - a.yaw) - P[SY], -.93, .93);
  P[HP] = clamp(-Math.atan2(dy, Math.hypot(dx, dz)) - P[SB], -.56, .75);
}

// Full-size rim against each palm. Vary arm extension, not the disc,
// for the shorter partner. Keep the existing angle and rate limits.
function discReach(a, v, P) {
  const s = a.scale, send = v.a[v.k] === a.i, t = v.t, air = v.phase === 2;
  const held = send && !v.phase && a.act === A_CATCH;
  const incoming = !send && air;
  if (!send && !air || send && air && t >= .76) return;
  const clock = v.phase === 1 ? t : air && send ? .42 + t : 0;
  const wind = smooth01(clock / .205);
  const swing = smooth01((clock - .198) / .167);
  const follow = smooth01((clock - .415) / .232);
  const push = smooth01((clock - .325) / .157);
  const give = held ? 1 - smooth01(t / .31) : 0;
  const close = incoming ? smooth01((t - .58) / .51) : give;
  const ready = incoming ? smooth01((t - .24) / .55) : 0;
  const release = send && air ? smooth01((t - .13) / .60) : 0;
  const left = incoming ? ready : held ? 1 - smooth01((t - .12) / .35) : 0;
  const right = incoming ? ready : 1 - release;
  // Hold below the chest. Draw across the left side and extend toward
  // the partner. The free hand opens as the disc approaches.
  const x = send ? (-.135 + .224 * wind - .106 * swing - .175 * follow) * (1 - give) * s : 0;
  const y = (1.09 + .085 * wind + .075 * push - .04 * close + .09 * ready * (1 - close)) * s;
  const z = mix((.363 - .023 * wind + .205 * push) * s + DISC_BACK, .42, close);
  const gap = .095 * s * (1 - close);
  const d = a.tread, ca = Math.cos(P[HA]);
  const l = THIGH * Math.cos(P[HL]) + SHIN * Math.cos(P[HL] - P[KL]);
  const r = THIGH * Math.cos(P[HR]) + SHIN * Math.cos(P[HR] - P[KR]);
  const over = d.dx * s, high = d.up > 0 ? (d.up - HIP_H - Math.max(l, r) * ca - P[BOB]) * s : 0;
  for (let side = -1; side <= 1; side += 2) {
    const w = side < 0 ? right : left;
    if (!w) continue;
    const o = side < 0 ? RR : LR, k = side < 0 ? RT : LT;
    const lift = P[o], spread = P[o + 1], elbow = P[o + 2], twist = P[k];
    const rim = discSide(s) + (!send || side > 0 ? gap : 0);
    const palm = y - discPad(s);
    // Rotating about the cuff moves the hand centre 49 mm beyond it.
    // Feed that change back into the elbow so the catch stays level.
    let py = palm;
    for (let i = 0; i < 3; ++i) {
      armTo(P, side, over, high, 0, 0, s, x + side * rim, py, z - discBack(s), .67, true);
      if (i < 2) {
        wristFrame(a, P, side, flatWrist, discWrist);
        py = palm - .049 * discWrist[4];
      }
    }
    P[o] = mix(lift, P[o], w); P[o + 1] = mix(spread, P[o + 1], w);
    P[o + 2] = mix(elbow, P[o + 2], w); P[k] = mix(twist, P[k], w);
  }
}

class Prop {
  constructor(kind, idx) {
    this.kind = kind;
    this.lens = kind === P_CAMERA ? { frame: new Float64Array(12), lift: 0, speed: 0, eye: .2, depth: .133, grip: 0 } : null;
    // Programme transform and wrist roll, or the bag's grip during
    // the carry followed by its last position relative to the door.
    this.grasp = kind === P_KIT ? new Float64Array(18) : null;
    this.sub = 0;    // which shape of a shared mesh
    this.bite = 0; this.restOn = null; this.cab = null;
    this.idx = idx;  // slot inside its InstancedMesh
    this.gi = -1;    // index inside CrowdLife._props
    this.active = false;
    this.owner = -1;
    this.attach = AT_NONE;
    this.x = 0; this.y = 0; this.z = 0;
    this.vx = 0; this.vy = 0; this.vz = 0;
    this.rx = 0; this.ry = 0; this.rz = 0;
    this.wx = 0; this.wy = 0; this.wz = 0; // spin rates
    this.y0 = 0; this.floorY = 0; this.stand = -1;
    this.scale = 1;
    this.t = 0;
    this.sim = 0; // 0 scripted, 1 balloon, 2 ballistic, 3 left lying out of sight, 4 spray, 5 beach ball, 8 cab baggage, 9 casualty equipment
    this.gait = 0; this.still = 0; this.link = -1; // dogs: legs, how long they have stood; leash: which dog
    this.r = 1; this.g = 1; this.b = 1;
    this.zeroed = true;
    this.placed = false;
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
    this.response = null;
    this.x = 0; this.y = 0; this.z = 0;
    this.yaw = 0;
    this.signing = { page: new Float64Array(12) };
    this.sale = new Sale();
    this.f = new Float64Array(24);
    this.k = 0;
    this.fire = -1;
    this.farT = 0;
    this.ambient = false;
  }
}

/** One car as the crowd sees it: smoothed velocity, how hard it is turning and where it is on the lap. */
class Car {
  constructor() {
    this.on = false; this.player = false; this.seen = false;
    this.x = 0; this.y = 0; this.z = 0;
    this.vx = 0; this.vz = 0; this.speed = 0; this.yaw = NaN;
    this.turn = 0;            // rad/s
    this.fresh = 0;           // frames since it appeared; the velocity means nothing before the second
    this.ti = -1; this.s = 0; // nearest track sample and distance into the lap
    this.off = false;         // on neither the road nor the pit lane
    this.dir = 1;             // +1 with the lap, -1 against it
    this.findT = 0;
  }
}

/**
 * What the crowd has just seen. Grades: 0 a knock (heads turn), 1 a hard hit (gasps), 2 a bad one (they stand
 * with hands over their mouths until they know the driver is all right), 3 among or beside them (they run).
 */
class Incident {
  constructor() {
    this.on = false;
    this.grade = 0;
    this.x = 0; this.y = 0; this.z = 0;
    this.t = 0;
    this.front = 0; this.reach = 0; // the fright spreads outward from the wreck
    this.byPlayer = false; this.carX = 0; this.carZ = 0;
    this.hurtT = 0;
    this.hurt = 0;            // 1 somebody else is hurt, 2 somebody has died (lasts until the restart)
    this.awayT = 0;           // the car has been driving again for this long
    this.wreck = false;       // rescue crews are dealing with it: wait for their word
    this.heldBarrier = false;
    this.ok = false;          // the driver is all right
    this.clap = 0;            // applause owed, given once nothing burns any more
    this.okT = 0;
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
    this.source = null;
    this.clear = 0; this.gap = 0; this.peak = 0; this.rate = 0; this.age = 0;
  }
}

// ---------------------------------------------------------------- geometry helpers (construction only)
// `aux` is one vec4 per vertex for the shaders below. Bodies: x = 1 takes the second colour, 2 is an extra
// that only some people wear. Props: shape number, motion class, two motion parameters.
function finishGeo(THREE, geo, r, g, b, a0 = 0, a1 = 0, a2 = 0, a3 = 0) {
  const src = geo.index ? geo.toNonIndexed() : geo;
  const n = src.attributes.position.count;
  const col = new Float32Array(n * 3), aux = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    col[i * 3] = r; col[i * 3 + 1] = g; col[i * 3 + 2] = b;
    aux[i * 4] = a0; aux[i * 4 + 1] = a1; aux[i * 4 + 2] = a2; aux[i * 4 + 3] = a3;
  }
  src.setAttribute("color", new THREE.BufferAttribute(col, 3));
  src.setAttribute("aAux", new THREE.BufferAttribute(aux, 4));
  return src;
}
function mergeGeos(THREE, list) {
  let total = 0;
  for (const g of list) total += g.attributes.position.count;
  const pos = new Float32Array(total * 3), nrm = new Float32Array(total * 3), col = new Float32Array(total * 3), aux = new Float32Array(total * 4);
  let off = 0;
  for (const g of list) {
    const n = g.attributes.position.count;
    pos.set(g.attributes.position.array.subarray(0, n * 3), off * 3);
    nrm.set(g.attributes.normal.array.subarray(0, n * 3), off * 3);
    col.set(g.attributes.color.array.subarray(0, n * 3), off * 3);
    if (g.attributes.aAux) aux.set(g.attributes.aAux.array.subarray(0, n * 4), off * 4);
    off += n;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  out.setAttribute("color", new THREE.BufferAttribute(col, 3));
  out.setAttribute("aAux", new THREE.BufferAttribute(aux, 4));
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

function cyl(THREE, rTop, rBot, len, seg, x, y, z, sx = 1, sz = 1, open = false) {
  const g = new THREE.CylinderGeometry(rTop, rBot, len, seg, 1, open);
  g.scale(sx, 1, sz);
  g.translate(x, y, z);
  return g;
}

// Second colour (cuffs, gloves, shoes, reflective bands) and extras such as aprons and sunglasses
const BODY_VERTEX_PARS = `attribute vec4 aAux;
attribute vec4 iTrim;
attribute vec4 iPalm;
// The hand is part of the forearm draw. Bend only the skin beyond the cuff.
// iPalm.w encodes handedness and thumb flex. Rotate normals at the same joints.
mat2 palmTurn(float angle) {
  float c = cos(angle), s = sin(angle);
  return mat2(c, s, -s, c);
}
void posePalm(inout vec3 p, inout vec3 n) {
  if (aAux.y > 2.5) {
    vec3 offset = p + vec3(0.0, 0.36, 0.0);
    p += 2.0 * cross(iPalm.xyz, cross(iPalm.xyz, offset) + iPalm.w * offset);
    n += 2.0 * cross(iPalm.xyz, cross(iPalm.xyz, n) + iPalm.w * n);
    return;
  }
  float side = sign(iPalm.w);
  // A high five uses the spare curl range below -2. Carry the
  // thin palm forward to the glove pad, tapering into the cuff.
  float slap = max(0.0, -2.0 - iPalm.z);
  if (slap > 0.0) p.x += (aAux.y > 1.5 ? 0.005 : 0.0155) * slap * smoothstep(0.231, 0.266, -p.y);
  mat2 turn;
  if (aAux.y > 1.5) {
    p.x -= side * 0.014;
    turn = palmTurn(-side * (abs(iPalm.w) - 1.0));
    p.xy = turn * (p.xy - vec2(-side * 0.014, -0.266)) + vec2(-side * 0.014, -0.266);
    n.xy = turn * n.xy;
  } else if (aAux.z > 0.0) {
    // The index finger stays a little straighter than the little finger.
    float curl = -side * (slap > 0.0 ? -0.15 : iPalm.z) * aAux.z;
    if (p.y < -0.35) {
      turn = palmTurn(curl * 0.67);
      p.xy = turn * (p.xy + vec2(0.0, 0.35)) - vec2(0.0, 0.35);
      n.xy = turn * n.xy;
    }
    turn = palmTurn(curl * 0.78);
    p.xy = turn * (p.xy + vec2(0.0, 0.314)) - vec2(0.0, 0.314);
    n.xy = turn * n.xy;
  }
  if (iPalm.y > 2.5) {
    turn = palmTurn(iPalm.y - 4.0);
    p.yz = turn * (p.yz + vec2(0.241, 0.0)) - vec2(0.241, 0.0);
    n.yz = turn * n.yz;
  } else {
    turn = palmTurn(side * iPalm.y);
    p.xy = turn * (p.xy + vec2(0.0, 0.236)) - vec2(0.0, 0.236);
    n.xy = turn * n.xy;
  }
  turn = palmTurn(side * iPalm.x);
  p.xz = turn * p.xz;
  n.xz = turn * n.xz;
}
`;
const BODY_COLOR = `if (aAux.x > 0.5) vColor.xyz = color * iTrim.xyz;
`;
const BODY_VERTEX = `if (aAux.y > 0.5) transformed = palmPosition;
if (iTrim.w < -0.5 || (aAux.x > 1.5 && iTrim.w < 0.5)) transformed = vec3(0.0);
`;
// Prop meshes with several shapes: iKit = (shape, phase, swing, aux). Motion classes: 1 cloth, 2 and 3 legs in
// opposite step (about the x axis at height z, depth w), 4 tail, 5 head turned by aux,
// 6 fixed colour, 7 filling eaten along the bitten edge, 8 ink revealed by the pen.
const KIT_VERTEX_PARS = `attribute vec4 aAux;
attribute vec4 iKit;
`;
const KIT_COLOR = `if (aAux.y > 5.5) vColor.xyz = color;
`;
const KIT_VERTEX = `if (abs(aAux.x - iKit.x) > 0.5) transformed = vec3(0.0);
else if (aAux.y > 7.5) transformed.y -= iKit.y < aAux.z ? .003 : 0.0;
else if (aAux.y > 6.5) transformed.y -= aAux.z * iKit.y;
else if (aAux.y > 0.5 && aAux.y < 5.5) {
  if (aAux.y < 1.5) {
    transformed.z += (sin(aAux.z * 6.0 - iKit.y) * 0.11 + sin(aAux.z * 11.0 - iKit.y * 1.7 + transformed.y * 3.0) * 0.035) * aAux.z * iKit.z;
    transformed.y -= aAux.z * aAux.z * (1.0 - iKit.z) * 0.45;
    transformed.x *= 1.0 - 0.45 * aAux.z * (1.0 - iKit.z);
  } else {
    float kitA = aAux.y < 2.5 ? iKit.z * sin(iKit.y) : aAux.y < 3.5 ? -iKit.z * sin(iKit.y) : aAux.y < 4.5 ? 0.55 * sin(iKit.y * 2.3) : iKit.w;
    float kitC = cos(kitA), kitS = sin(kitA);
    vec3 kitQ = transformed - vec3(0.0, aAux.z, aAux.w);
    if (aAux.y < 3.5) kitQ = vec3(kitQ.x, kitQ.y * kitC - kitQ.z * kitS, kitQ.y * kitS + kitQ.z * kitC);
    else kitQ = vec3(kitQ.x * kitC + kitQ.z * kitS, kitQ.y, kitQ.z * kitC - kitQ.x * kitS);
    transformed = kitQ + vec3(0.0, aAux.z, aAux.w);
  }
}
`;

/** Smooth skin over elliptical rings [y, half width, half depth, z offset], top first; the ends are closed. */
function loft(THREE, rings, seg = 12) {
  const pos = [], idx = [];
  for (const [y, rx, rz, z = 0] of rings) {
    for (let i = 0; i < seg; i++) {
      const t = i / seg * TAU;
      pos.push(Math.sin(t) * rx, y, Math.cos(t) * rz + z);
    }
  }
  for (let r = 0; r + 1 < rings.length; r++) for (let i = 0; i < seg; i++) {
    const a = r * seg + i, b = r * seg + (i + 1) % seg, c = a + seg, d = b + seg;
    idx.push(a, c, b, b, c, d);
  }
  const top = pos.length / 3, n = rings.length - 1;
  pos.push(0, rings[0][0], rings[0][3] || 0, 0, rings[n][0], rings[n][3] || 0);
  for (let i = 0; i < seg; i++) {
    const j = (i + 1) % seg;
    idx.push(top, i, j, top + 1, n * seg + j, n * seg + i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Cloth over the front of an ellipse, seen from both sides (aprons). */
function wrap(THREE, rTop, rBot, len, y, z, arc, depth) {
  const list = [];
  for (const side of [THREE.FrontSide, THREE.BackSide]) {
    const back = side === THREE.BackSide, g = new THREE.CylinderGeometry(rTop - (back ? 0.004 : 0), rBot - (back ? 0.004 : 0), len, 9, 1, true, -arc * 0.5, arc);
    if (back) { // turn the winding, keep it lit like the outside
      const ix = g.index.array;
      for (let i = 0; i < ix.length; i += 3) { const t = ix[i]; ix[i] = ix[i + 1]; ix[i + 1] = t; }
    }
    g.scale(1, 1, depth);
    g.translate(0, y, z);
    list.push(finishGeo(THREE, g, 1, 1, 1, 2));
  }
  return mergeGeos(THREE, list);
}

// The shoe stays in the shin draw. Encode its rotation about the ankle
// relative to the shin, using the same four floats as the wrist draw.
function anklePose(shins, index, foot, out, basis, rotation) {
  const o = index * 16, r = basis.elements;
  const inv = 1 / (shins[o] ** 2 + shins[o + 1] ** 2 + shins[o + 2] ** 2);
  for (let col = 0; col < 3; col++) {
    const x = foot[col * 3], y = foot[col * 3 + 1], z = foot[col * 3 + 2];
    for (let row = 0; row < 3; row++) {
      const q = o + row * 4;
      r[col * 4 + row] = (shins[q] * x + shins[q + 1] * y + shins[q + 2] * z) * inv;
    }
  }
  rotation.setFromRotationMatrix(basis).normalize().toArray(out, index * 4);
}

function shoePiece(T, rings) {
  const geo = loft(T, rings, 12), p = geo.attributes.position;
  // Rising last, from the ball to the cap. The lowest edge matches
  // the pivots of rolled() in gait.js, including the heel.
  for (let j = 0; j < p.count; j++) {
    if (p.getZ(j) > .115) p.setY(j, p.getY(j) + (p.getZ(j) - .115) * (.0145 / .075));
  }
  geo.computeVertexNormals();
  return geo;
}

function buildBodyGeos(THREE) {
  const W = 1;
  const part = (g, r = W, gg = W, b = W, extra = 0, joint = 0, curl = 0) => finishGeo(THREE, g, r, gg, b, extra, joint, curl);
  const at = (g, x, y, z) => { g.translate(x, y, z); return g; };
  const pelvis = mergeGeos(THREE, [
    part(loft(THREE, [[0.115, 0.13, 0.094], [0.07, 0.138, 0.1], [0.01, 0.15, 0.108, -0.004], [-0.05, 0.155, 0.108, -0.01], [-0.09, 0.12, 0.084, -0.008], [-0.118, 0.055, 0.05, -0.004]])),
    wrap(THREE, 0.169, 0.186, 0.38, -0.13, -0.002, 2.1, 0.78), // apron skirt
    part(at(new THREE.BoxGeometry(0.13, 0.085, 0.008).rotateX(-0.03), 0, -0.1, 0.1425), 0.84, 0.84, 0.84, 2), // its pocket
  ]);
  const torso = mergeGeos(THREE, [
    part(loft(THREE, [
      [0.487, 0.058, 0.056, -0.004], [0.47, 0.088, 0.066, -0.004], [0.45, 0.148, 0.074, -0.004], [0.425, 0.181, 0.084, -0.003], [0.385, 0.189, 0.099, 0],
      [0.32, 0.178, 0.115, 0.005], [0.24, 0.166, 0.117, 0.006], [0.15, 0.153, 0.11, 0.003], [0.05, 0.149, 0.109], [-0.03, 0.161, 0.119, -0.001], [-0.088, 0.174, 0.129, -0.004], [-0.089, 0.13, 0.09],
    ], 14)),
    part(at(new THREE.TorusGeometry(0.058, 0.0115, 5, 12).rotateX(Math.PI * 0.5 + 0.12), 0, 0.482, -0.002), 0.84, 0.84, 0.84), // collar
    part(cyl(THREE, 0.1705, 0.165, 0.045, 14, 0, 0.242, 0.006, 1, 0.708, true), W, W, W, 1), // chest band
    part(cyl(THREE, 0.1545, 0.1525, 0.04, 14, 0, 0.09, 0.002, 1, 0.73, true), W, W, W, 1), // waist band
    wrap(THREE, 0.155, 0.17, 0.36, 0.17, 0.004, 1.25, 0.74), // apron bib
    part(at(new THREE.BoxGeometry(0.016, 0.115, 0.006).rotateX(-0.36), 0.066, 0.4, 0.107), W, W, W, 2),
    part(at(new THREE.BoxGeometry(0.016, 0.115, 0.006).rotateX(-0.36), -0.066, 0.4, 0.107), W, W, W, 2),
  ]);
  const head = mergeGeos(THREE, [
    part(loft(THREE, [[0.105, 0.046, 0.05, 0.004], [0.05, 0.048, 0.052], [0.0, 0.054, 0.056, -0.004], [-0.03, 0.06, 0.056, -0.006]], 9)),
    // Skull, cheeks and jaw in one skin, chin forward
    part(loft(THREE, [
      [0.292, 0.03, 0.036, -0.006], [0.281, 0.058, 0.068, -0.006], [0.256, 0.08, 0.094, -0.004], [0.222, 0.089, 0.104, 0], [0.185, 0.0885, 0.102, 0.003],
      [0.15, 0.08, 0.092, 0.01], [0.115, 0.066, 0.074, 0.021], [0.09, 0.048, 0.05, 0.034], [0.08, 0.026, 0.028, 0.042],
    ], 14)),
    part(at(new THREE.ConeGeometry(0.0165, 0.05, 6).rotateX(-0.32), 0, 0.182, 0.107), 0.95, 0.9, 0.87), // nose
    part(ball(THREE, 0.021, 0.09, 0.182, -0.002, 0.5, 1.15, 0.8, 6, 5), 0.94, 0.88, 0.85),
    part(ball(THREE, 0.021, -0.09, 0.182, -0.002, 0.5, 1.15, 0.8, 6, 5), 0.94, 0.88, 0.85),
    part(ball(THREE, 0.0095, 0.034, 0.2, 0.0945, 1.25, 0.8, 0.6, 6, 4), 0.07, 0.06, 0.06),
    part(ball(THREE, 0.0095, -0.034, 0.2, 0.0945, 1.25, 0.8, 0.6, 6, 4), 0.07, 0.06, 0.06),
    part(at(new THREE.BoxGeometry(0.034, 0.006, 0.008).rotateY(0.36), 0.035, 0.221, 0.0925), 0.36, 0.28, 0.24), // brows
    part(at(new THREE.BoxGeometry(0.034, 0.006, 0.008).rotateY(-0.36), -0.035, 0.221, 0.0925), 0.36, 0.28, 0.24),
    part(box(THREE, 0.04, 0.008, 0.01, 0, 0.134, 0.0985), 0.62, 0.36, 0.33),
    part(ball(THREE, 0.03, 0.035, 0.2, 0.098, 1, 0.72, 0.42, 8, 5), W, W, W, 2), // sunglasses
    part(ball(THREE, 0.03, -0.035, 0.2, 0.098, 1, 0.72, 0.42, 8, 5), W, W, W, 2),
    part(box(THREE, 0.188, 0.009, 0.1, 0, 0.207, 0.048), W, W, W, 2),
  ]);
  const hair = mergeGeos(THREE, [
    part(loft(THREE, [
      [0.308, 0.03, 0.036, -0.012], [0.299, 0.062, 0.074, -0.012], [0.27, 0.087, 0.102, -0.011], [0.238, 0.0965, 0.106, -0.012], [0.222, 0.0965, 0.09, -0.028],
      [0.185, 0.094, 0.074, -0.042], [0.145, 0.083, 0.058, -0.045], [0.125, 0.06, 0.04, -0.044],
    ], 14)),
  ]);
  const uarm = mergeGeos(THREE, [
    part(loft(THREE, [[0.05, 0.016, 0.02, 0], [0.043, 0.034, 0.04], [0.026, 0.049, 0.054], [-0.002, 0.057, 0.061], [-0.05, 0.055, 0.058], [-0.13, 0.047, 0.049], [-UARM, 0.041, 0.042], [-UARM - 0.03, 0.022, 0.024]], 9)),
    part(cyl(THREE, 0.0495, 0.0475, 0.035, 9, 0, -0.155, 0, 1, 1.03, true), W, W, W, 1), // arm band
  ]);
  const farm = mergeGeos(THREE, [
    part(loft(THREE, [[0.034, 0.024, 0.026], [0.014, 0.039, 0.04], [-0.06, 0.042, 0.041], [-0.15, 0.036, 0.035], [-0.235, 0.028, 0.027], [-0.245, 0.018, 0.018]], 9)),
    part(cyl(THREE, 0.0345, 0.0325, 0.055, 9, 0, -0.218, 0), W, W, W, 1), // wrist or gauntlet
    // aAux.y = 1 palm and fingers, 2 thumb. Both palms face inward at rest.
    part(loft(THREE, [[-0.232, 0.020, 0.027], [-0.27, 0.021, 0.038], [-0.31, 0.018, 0.038], [-0.32, 0.011, 0.035]], 8), W, W, W, 1, 1),
    ...[0.384, 0.391, 0.386, 0.372].map((end, j) => {
      const z = (1.5 - j) * 0.018;
      return part(loft(THREE, [[-0.308, 0.011, 0.009, z], [-0.348, 0.009, 0.008, z * 1.05],
        [-end + 0.008, 0.008, 0.007, z * 1.10], [-end, 0.004, 0.004, z * 1.10]], 5), W, W, W, 1, 1, 0.86 + j * 0.09);
    }),
    part(at(loft(THREE, [[0.022, 0.011, 0.012], [-0.02, 0.0125, 0.0125], [-0.042, 0.008, 0.009]], 6).rotateX(-0.35), 0, -0.278, 0.029), W, W, W, 1, 2),
  ]);
  const thigh = mergeGeos(THREE, [
    part(loft(THREE, [[0.066, 0.03, 0.04], [0.046, 0.062, 0.076], [0, 0.075, 0.092, -0.005], [-0.1, 0.075, 0.086, -0.001], [-0.25, 0.065, 0.069, 0.002], [-THIGH, 0.055, 0.058], [-THIGH - 0.04, 0.034, 0.036]], 10)),
  ]);
  const shin = mergeGeos(THREE, [
    part(loft(THREE, [[0.046, 0.03, 0.032], [0.02, 0.052, 0.054], [-0.08, 0.055, 0.061, -0.008], [-0.2, 0.051, 0.054, -0.007], [-0.33, 0.044, 0.046], [-SHIN + 0.045, 0.046, 0.05, 0.004]], 10)),
    // Shoe and sole rotate together about the ankle, 36 cm below the knee.
    part(shoePiece(THREE, [[-.339, .035, .041, -.003], [-.37, .046, .061, .009],
      [-.403, .048, .104, .05], [-.439, .051, .119, .067]]), W, W, W, 1, 3),
    part(shoePiece(THREE, [[-.438, .053, .1225, .0675], [-.457, .052, .1225, .0675]]), .55, .55, .55, 1, 3),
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
  // Keep the lens axis and support surface common to each body. The
  // textured rings sit on the same barrel, outside the cupped fingers.
  const ring = (front, back, length, z, x = 0, y = -.005, open = false) => {
    const g = new THREE.CylinderGeometry(front, back, length, 12, 1, open);
    g.rotateX(Math.PI * .5);
    g.translate(x, y, z);
    return g;
  };
  const rubber = g => finishGeo(THREE, g, .026, .029, .033);
  const camera = mergeGeos(THREE, [
    finishGeo(THREE, box(THREE, .14, .10, .08, 0, 0, 0), .055, .058, .063),
    finishGeo(THREE, box(THREE, .05, .03, .04, .03, .065, -.01), .06, .06, .065),
    // Short rubber eyecup. Leave room around the nose and glasses.
    rubber(ring(.014, .016, .028, -.044, .03, .065)),
    rubber(box(THREE, .03, .076, .028, -.054, .01, .047)),
    finishGeo(THREE, box(THREE, .018, .005, .013, -.054, .048, .047), .18, .19, .21),
    rubber(ring(.041, .040, .031, .055)),
    finishGeo(THREE, ring(.046, .0406, .229, .185), .79, .78, .73),
    rubber(ring(.045, .044, .036, .210, 0, -.005, true)),
    rubber(ring(.047, .047, .010, .273, 0, -.005, true)),
    finishGeo(THREE, ring(.053, .046, .028, .311), .73, .73, .69),
    rubber(ring(.053, .053, .030, .34, 0, -.005, true)),
    finishGeo(THREE, ring(.048, .048, .004, .329), .016, .034, .046),
  ]);
  const phone = mergeGeos(THREE, [
    finishGeo(THREE, box(THREE, 0.072, 0.145, 0.009, 0, 0, 0), 0.08, 0.08, 0.09),
    finishGeo(THREE, box(THREE, 0.064, 0.132, 0.002, 0, 0, -0.0055), 0.35, 0.55, 0.85),
  ]);
  // A cold drink or a filled tortilla in a paper sleeve. Tinted parts
  // share the kiosk colour. The item keeps its own shape for the whole sale.
  const cup = mergeGeos(THREE, [
    finishGeo(THREE, cyl(THREE, 0.042, 0.033, 0.13, 14, 0, 0.065, 0), W, W, W),
    finishGeo(THREE, cyl(THREE, 0.044, 0.044, 0.012, 14, 0, 0.134, 0), 0.96, 0.93, 0.90, 0, 6),
    finishGeo(THREE, cyl(THREE, 0.037, 0.036, 0.018, 14, 0, 0.035, 0), 0.95, 0.81, 0.57, 0, 6),
    finishGeo(THREE, cyl(THREE, 0.0038, 0.0038, 0.068, 6, 0, 0.171, 0), 0.96, 0.65, 0.14, 0, 6),
    finishGeo(THREE, cyl(THREE, 0.041, 0.030, 0.102, 14, 0, 0.051, 0), 0.92, 0.84, 0.65, 1, 6),
    finishGeo(THREE, cyl(THREE, 0.041, 0.037, 0.029, 14, 0, 0.079, 0), W, W, W, 1),
    filledWrap(THREE),
    // Flecks thrown off at the straw when somebody is jostled.
    ...Array.from({ length: 9 }, (_, j) => {
      const r = 0.004 + j % 3 * 0.0018;
      const g = new THREE.OctahedronGeometry(r).scale(1, 1.55, 1);
      g.translate(0.047 * Math.sin(j * 2.4), 0.019 * (j - 4), 0.041 * Math.cos(j * 3.9));
      return finishGeo(THREE, g, 1, 0.43 + 0.16 * (j % 3), 0.082, 2, 6);
    }),
    // A folded napkin, held by its top edge. Same instances and material.
    finishGeo(THREE, box(THREE, 0.008, 0.094, 0.153, 0, -0.043, 0), 0.94, 0.91, 0.83, NAPKIN, 6),
    finishGeo(THREE, box(THREE, 0.006, 0.093, 0.104, 0.006, -0.048, 0.022).rotateZ(0.09), 1, 0.98, 0.92, NAPKIN, 6),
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
  // A free spot at the server's right holds the separate sale item.
  const trayParts = [
    finishGeo(THREE, box(THREE, 0.424, 0.024, 0.266, 0, 0, 0), 0.76, 0.72, 0.63),
    finishGeo(THREE, box(THREE, 0.424, 0.041, 0.015, 0, 0.022, 0.127), 0.71, 0.046, 0.024),
    finishGeo(THREE, box(THREE, 0.424, 0.041, 0.015, 0, 0.022, -0.127), 0.71, 0.046, 0.024),
    finishGeo(THREE, box(THREE, 0.036, 0.052, 0.25, 0.188, 0.025, 0), 0.76, 0.68, 0.56),
    finishGeo(THREE, box(THREE, 0.036, 0.052, 0.25, -0.188, 0.025, 0), 0.76, 0.68, 0.56),
  ];
  for (let k = 0; k < 3; ++k) {
    const x = k === 0 ? 0.008 : 0.108, z = k === 0 ? 0.026 : k === 1 ? -0.06 : 0.061;
    trayParts.push(finishGeo(THREE, cyl(THREE, 0.04, 0.033, 0.116, 10, x, 0.07, z), k === 1 ? 0.06 : 0.78, k === 1 ? 0.26 : 0.10, k === 1 ? 0.43 : 0.035));
    trayParts.push(finishGeo(THREE, cyl(THREE, 0.042, 0.042, 0.01, 10, x, 0.133, z), 0.96, 0.93, 0.90));
  }
  const tray = mergeGeos(THREE, trayParts);
  const ext = mergeGeos(THREE, [
    finishGeo(THREE, (() => { const g = new THREE.CylinderGeometry(0.068, 0.068, 0.42, 10, 1); g.translate(0, -0.29, 0); return g; })(), 0.78, 0.06, 0.04),
    finishGeo(THREE, (() => { const g = new THREE.CylinderGeometry(0.03, 0.04, 0.07, 8, 1); g.translate(0, -0.05, 0); return g; })(), 0.12, 0.12, 0.12),
    finishGeo(THREE, box(THREE, 0.12, 0.02, 0.03, 0.03, -0.015, 0), 0.12, 0.12, 0.12),
    finishGeo(THREE, (() => { const g = new THREE.CylinderGeometry(0.012, 0.016, 0.26, 6, 1); g.rotateX(Math.PI * 0.5); g.translate(0.0, -0.06, 0.13); return g; })(), 0.08, 0.08, 0.08),
  ]);
  const tyre = mergeGeos(THREE, [
    finishGeo(THREE, new THREE.LatheGeometry([[0.205, -0.075], [0.218, -0.105], [0.300, -0.108], [0.330, -0.075], [0.330, 0.075], [0.300, 0.108], [0.218, 0.105], [0.205, 0.075]].map(([r, y]) => new THREE.Vector2(r, y)), 16), 0.055, 0.055, 0.06),
    finishGeo(THREE, new THREE.RingGeometry(0.248, 0.272, 16).rotateX(-Math.PI / 2).translate(0, 0.1085, 0), 0.92, 0.70, 0.08), // the colour of the compound
    finishGeo(THREE, new THREE.CylinderGeometry(0.206, 0.206, 0.13, 14, 1), 0.16, 0.17, 0.19),
    finishGeo(THREE, new THREE.CylinderGeometry(0.045, 0.05, 0.16, 8, 1), 0.62, 0.62, 0.64),
  ]);
  const laptop = mergeGeos(THREE, [
    finishGeo(THREE, box(THREE, 0.34, 0.02, 0.24, 0, 0, 0), 0.22, 0.23, 0.25),
    finishGeo(THREE, (() => { const g = new THREE.BoxGeometry(0.34, 0.23, 0.012); g.translate(0, 0.115, 0); g.rotateX(-0.32); g.translate(0, 0.01, -0.12); return g; })(), 0.2, 0.21, 0.23),
    finishGeo(THREE, (() => { const g = new THREE.BoxGeometry(0.31, 0.2, 0.002); g.translate(0, 0.115, 0.007); g.rotateX(-0.32); g.translate(0, 0.01, -0.12); return g; })(), 0.35, 0.6, 0.9),
  ]);
  return [balloon, camera, phone, cup, beach, cap, tray, ext, tyre, laptop,
    buildHelmetGeo(THREE), buildFlagGeo(THREE), buildHandToolGeo(THREE), buildPicnicGeo(THREE), snackGeometry(THREE, finishGeo, mergeGeos)];
}

/** Head space: chin about y 0.09, crown about y 0.29. */
function buildHelmetGeo(THREE) {
  const W = 1, D = 0.05;
  const shell = (kind, from, len, r, sx, sy, sz) => {
    const g = new THREE.SphereGeometry(r, 14, 9, 0, TAU, from, len);
    g.scale(sx, sy, sz);
    g.translate(0, 0.197, -0.004);
    return finishGeo(THREE, g, W, W, W, kind);
  };
  const back = (kind, r) => { // lower half behind the ears, open at the face
    const g = new THREE.SphereGeometry(r, 12, 5, Math.PI * 0.93, Math.PI * 1.14, Math.PI * 0.5, Math.PI * 0.27);
    g.scale(0.93, 1.05, 1.06);
    g.translate(0, 0.197, -0.004);
    return finishGeo(THREE, g, W, W, W, kind);
  };
  const visor = (kind, r, a, b, t0, t1, c) => {
    const g = new THREE.SphereGeometry(r, 10, 3, Math.PI * a, Math.PI * b, Math.PI * t0, Math.PI * t1);
    g.scale(0.93, 1.05, 1.06);
    g.translate(0, 0.197, 0.004);
    return finishGeo(THREE, g, c[0], c[1], c[2], kind, 6);
  };
  return mergeGeos(THREE, [
    // Open face, clear visor pushed up: marshals and recovery crew
    shell(H_OPEN, 0, Math.PI * 0.5, 0.134, 0.93, 1.05, 1.06),
    back(H_OPEN, 0.134),
    visor(H_OPEN, 0.142, 0.14, 0.72, 0.24, 0.17, [0.10, 0.12, 0.15]),
    finishGeo(THREE, box(THREE, 0.268, 0.022, 0.05, 0, 0.2, -0.02), D, D, D, H_OPEN),
    finishGeo(THREE, box(THREE, 0.012, 0.13, 0.016, 0.098, 0.13, 0.03), D, D, D, H_OPEN), // chin strap
    finishGeo(THREE, box(THREE, 0.012, 0.13, 0.016, -0.098, 0.13, 0.03), D, D, D, H_OPEN),
    // Fire helmet: neck guard, long tinted face shield, bright band, comb and lamp
    shell(H_FIRE, 0, Math.PI * 0.5, 0.14, 0.95, 1.03, 1.08),
    (() => { const g = new THREE.SphereGeometry(0.146, 12, 4, Math.PI * 0.93, Math.PI * 1.14, Math.PI * 0.5, Math.PI * 0.26); g.scale(0.95, 1.12, 1.08); g.translate(0, 0.197, -0.006); return finishGeo(THREE, g, W, W, W, H_FIRE); })(),
    visor(H_FIRE, 0.147, 0.1, 0.8, 0.4, 0.27, [0.16, 0.13, 0.075]),
    (() => { const g = new THREE.CylinderGeometry(0.142, 0.1425, 0.02, 16, 1, true); g.scale(0.95, 1, 1.08); g.translate(0, 0.226, -0.004); return finishGeo(THREE, g, 0.62, 0.56, 0.06, H_FIRE, 6); })(),
    finishGeo(THREE, ball(THREE, 0.03, 0, 0.33, -0.012, 0.5, 0.8, 4.0, 8, 6), W, W, W, H_FIRE),
    finishGeo(THREE, cyl(THREE, 0.013, 0.013, 0.05, 7, 0.137, 0.2, 0.05).rotateX(0), 0.05, 0.05, 0.055, H_FIRE, 6),
    // Full face with a dark visor: drivers
    shell(H_FULL, 0, Math.PI * 0.44, 0.142, 0.93, 1.05, 1.08),
    (() => { const g = new THREE.SphereGeometry(0.142, 14, 5, Math.PI * 0.9, Math.PI * 1.2, Math.PI * 0.44, Math.PI * 0.34); g.scale(0.93, 1.05, 1.08); g.translate(0, 0.197, -0.004); return finishGeo(THREE, g, W, W, W, H_FULL); })(),
    (() => { const g = new THREE.SphereGeometry(0.142, 12, 3, Math.PI * 0.08, Math.PI * 0.84, Math.PI * 0.62, Math.PI * 0.16); g.scale(0.93, 1.05, 1.16); g.translate(0, 0.197, -0.004); return finishGeo(THREE, g, W, W, W, H_FULL); })(), // chin bar
    visor(H_FULL, 0.14, 0.06, 0.88, 0.43, 0.2, [0.035, 0.04, 0.05]),
    finishGeo(THREE, cyl(THREE, 0.108, 0.1, 0.03, 12, 0, 0.088, 0.0, 1, 1.08), D, D, D, H_FULL),
  ]);
}

/** Held in the right fist: the pole runs along the forearm, the cloth to one side of it. */
function buildFlagGeo(THREE) {
  const parts = [finishGeo(THREE, cyl(THREE, 0.012, 0.012, 1.16, 6, 0, -0.42, 0), 0.82, 0.78, 0.68)];
  for (const side of [1, -1]) {
    const g = new THREE.PlaneGeometry(0.72, 0.62, 9, 3);
    if (side < 0) g.rotateY(Math.PI);
    g.translate(0.372, -0.68, 0);
    const n = finishGeo(THREE, g, 1, 1, 1, 0, 1);
    const p = n.attributes.position, a = n.attributes.aAux, m = n.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      a.setZ(i, clamp((p.getX(i) - 0.012) / 0.72, 0, 1));
      m.setXYZ(i, 0, -0.85, side * 0.53); // thin cloth glows in the light of the sky on both sides (the pole points down here)
    }
    parts.push(n);
  }
  return mergeGeos(THREE, parts);
}

// A thin ribbon just above the paper. Hide the untraced part
// inside the cover using the existing hand-tool instance attribute.
function signatureInk(THREE) {
  const n = 72, plane = new THREE.PlaneGeometry(1, 1, n, 1);
  plane.rotateX(-Math.PI / 2);
  const g = finishGeo(THREE, plane, .018, .037, .13, T_BOOK, 8);
  const { position, uv, aAux } = g.attributes, point = {};
  for (let i = 0; i < position.count; i++) {
    const u = uv.getX(i);
    signature(point, u - .001);
    let x = point.px, z = point.pz;
    signature(point, u + .001);
    x -= point.px; z -= point.pz;
    const r = (uv.getY(i) - .5) * .0032 / Math.hypot(x, z);
    signature(point, u);
    position.setXYZ(i, point.px - z * r, .0109, point.pz + x * r);
    aAux.setZ(i, u);
  }
  plane.dispose();
  return g;
}

function buildHandToolGeo(THREE) {
  const W = 1, part = (g, r, gg, b, kind) => finishGeo(THREE, g, r, gg, b, kind);
  const tiltX = (g, a) => { g.rotateX(a); return g; };
  return mergeGeos(THREE, [
    // Broom: handle along +y from the lower hand, head about 0.95 m below it
    part(cyl(THREE, 0.013, 0.013, 1.42, 6, 0, -0.2, 0), 0.72, 0.52, 0.28, T_BROOM),
    part(box(THREE, 0.46, 0.05, 0.075, 0, -0.93, 0), 0.72, 0.1, 0.07, T_BROOM),
    part(box(THREE, 0.44, 0.085, 0.09, 0, -0.985, 0), 0.16, 0.13, 0.1, T_BROOM),
    // Medical bag, hanging from the hand
    part(box(THREE, 0.44, 0.27, 0.21, 0, -0.27, 0), 0.05, 0.36, 0.2, T_BAG),
    part(box(THREE, 0.445, 0.035, 0.215, 0, -0.2, 0), 0.85, 0.87, 0.85, T_BAG),
    part(box(THREE, 0.445, 0.035, 0.215, 0, -0.345, 0), 0.85, 0.87, 0.85, T_BAG),
    part(box(THREE, 0.11, 0.035, 0.222, 0, -0.272, 0), 0.95, 0.96, 0.95, T_BAG), // white cross on green
    part(box(THREE, 0.035, 0.11, 0.222, 0, -0.272, 0), 0.95, 0.96, 0.95, T_BAG),
    part(box(THREE, 0.2, 0.02, 0.03, 0, -0.045, 0), 0.05, 0.05, 0.06, T_BAG),
    part(box(THREE, 0.02, 0.1, 0.03, 0.095, -0.09, 0), 0.05, 0.05, 0.06, T_BAG),
    part(box(THREE, 0.02, 0.1, 0.03, -0.095, -0.09, 0), 0.05, 0.05, 0.06, T_BAG),
    // Privacy screen: four poles on feet and cloth between them, stood on the ground in front of its bearer
    ...screenGeos(THREE, part),
    // Hydraulic cutter: body between the hands, two blades ahead
    part(tiltX(cyl(THREE, 0.062, 0.062, 0.3, 10, 0, 0, 0), Math.PI * 0.5), 0.74, 0.08, 0.05, T_CUTTER),
    part(box(THREE, 0.09, 0.12, 0.12, 0, 0, 0.2), 0.62, 0.64, 0.66, T_CUTTER),
    // Same bite, hoop and raised control handle as the detailed cutter.
    ...[-1, 1].map(s => {
      const g = new THREE.BoxGeometry(0.043, 0.041, 0.207);
      g.rotateX(-s * 0.25); g.translate(0, s * 0.048 - 0.012, 0.344);
      return part(g, 0.5, 0.52, 0.55, T_CUTTER);
    }),
    (() => { const g = new THREE.TorusGeometry(0.134, 0.016, 5, 14); g.translate(0, -0.006, 0.155); return part(g, 0.08, 0.08, 0.09, T_CUTTER); })(),
    part(box(THREE, 0.047, 0.042, 0.20, 0, 0.137, -0.088), 0.08, 0.08, 0.09, T_CUTTER),
    part(box(THREE, 0.047, 0.102, 0.036, 0, 0.090, -0.006), 0.08, 0.08, 0.09, T_CUTTER),
    part(box(THREE, 0.050, 0.160, 0.040, 0, 0.064, -0.168), 0.08, 0.08, 0.09, T_CUTTER),
    part(tiltX(cyl(THREE, 0.013, 0.013, 0.4, 6, 0, -0.33, 0.0), Math.PI * 0.42), 0.05, 0.05, 0.06, T_CUTTER), // hose
    // Folded map, opened between two hands
    (() => { const g = new THREE.BoxGeometry(0.21, 0.3, 0.004); g.rotateY(0.16); g.translate(0.103, 0, 0); return part(g, 0.92, 0.9, 0.8, T_MAP); })(),
    (() => { const g = new THREE.BoxGeometry(0.21, 0.3, 0.004); g.rotateY(-0.16); g.translate(-0.103, 0, 0); return part(g, 0.86, 0.85, 0.74, T_MAP); })(),
    (() => { const g = new THREE.TorusGeometry(0.075, 0.012, 4, 14); g.scale(1.5, 1, 0.3); g.translate(0.02, 0.01, 0.004); return part(g, 0.75, 0.12, 0.1, T_MAP); })(), // the circuit on it
    part(cyl(THREE, 0.128, 0.135, 0.022, 16, 0, 0, 0), W, W, W, T_FRISBEE),
    part(cyl(THREE, 0.06, 0.06, 0.026, 12, 0, 0.001, 0), 0.95, 0.95, 0.95, T_FRISBEE),
    part(cyl(THREE, 0.006, 0.006, 1, 5, 0, 0.5, 0), 0.75, 0.12, 0.1, T_LEASH), // one metre, stretched from hand to collar
    // Marker axis +y, origin at the tip.
    part(cyl(THREE, .008, .002, .014, 7, 0, .007, 0), .018, .022, .032, T_PEN),
    part(cyl(THREE, .008, .008, .132, 7, 0, .080, 0), .95, .53, .052, T_PEN),
    part(cyl(THREE, .009, .009, .026, 7, 0, .159, 0), .028, .069, .22, T_PEN),
    part(box(THREE, 0.15, 0.012, 0.21, 0, 0, 0), 0.12, 0.2, 0.45, T_BOOK),
    part(box(THREE, 0.14, 0.004, 0.2, 0, 0.008, 0), 0.94, 0.93, 0.9, T_BOOK),
    signatureInk(THREE),
    // Sack of absorbent for oil
    part(box(THREE, 0.34, 0.5, 0.17, 0, 0, 0), 0.78, 0.74, 0.62, T_SACK),
    part(box(THREE, 0.344, 0.14, 0.174, 0, 0.04, 0), 0.85, 0.42, 0.1, T_SACK),
    // Stretcher: the feet at 0, the head toward -z, the top of the canvas at 0
    part(box(THREE, 0.5, 0.03, 1.9, 0, -0.015, -0.92), 0.72, 0.36, 0.12, T_STRETCHER),
    part(tiltX(cyl(THREE, 0.018, 0.018, 2.62, 6, 0, 0, 0), Math.PI * 0.5).translate(0.27, -0.02, -0.92), 0.72, 0.74, 0.76, T_STRETCHER),
    part(tiltX(cyl(THREE, 0.018, 0.018, 2.62, 6, 0, 0, 0), Math.PI * 0.5).translate(-0.27, -0.02, -0.92), 0.72, 0.74, 0.76, T_STRETCHER),
    ...[-0.35, -1.55].flatMap((z) => [part(box(THREE, 0.62, 0.03, 0.05, 0, -0.05, z), 0.2, 0.21, 0.23, T_STRETCHER), part(box(THREE, 0.05, 0.05, 0.05, 0.27, -0.085, z), 0.2, 0.21, 0.23, T_STRETCHER), part(box(THREE, 0.05, 0.05, 0.05, -0.27, -0.085, z), 0.2, 0.21, 0.23, T_STRETCHER)]),
    ...[-0.5, -1.15].map((z) => part(box(THREE, 0.52, 0.012, 0.05, 0, 0.004, z), 0.1, 0.1, 0.12, T_STRETCHER)),
    part(drape(THREE, 0.375, 0.1, -1.93, 34), 0.80, 0.81, 0.80, T_SHEET),
    part(drape(THREE, 0.37, 0.095, -1.24, 24), 0.55, 0.58, 0.62, T_COVER),
    part(drape(THREE, 0.372, -1.13, -1.25, 3, 0.007), 0.86, 0.88, 0.90, T_COVER), // turned down at the top
    ...[-0.42, -0.92].map((z) => part(drape(THREE, 0.34, z + 0.026, z - 0.026, 1, 0.009), 0.05, 0.052, 0.06, T_BELTS)), part(drape(THREE, 0.34, -1.33, -1.382, 1, -0.012), 0.05, 0.052, 0.06, T_BELTS),
    ...[-0.42, -0.92].map((z) => part(box(THREE, 0.055, 0.016, 0.046, 0.10, overHim(0.10, z) + 0.016, z), 0.62, 0.12, 0.08, T_BELTS)), part(box(THREE, 0.055, 0.016, 0.046, 0.05, overHim(0.05, -1.356) - 0.004, -1.356), 0.62, 0.12, 0.08, T_BELTS),
    part(cyl(THREE, 0.068, 0.082, 0.085, 12, 0, 0, 0, 1, 1.05), 0.86, 0.85, 0.80, T_COLLAR),
    part(box(THREE, 0.05, 0.05, 0.03, 0, -0.01, 0.082), 0.25, 0.45, 0.7, T_COLLAR),
    // A blanket held up between two hands
    (() => { const g = new THREE.PlaneGeometry(1.36, 1.3, 10, 5); const p = g.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i) / 1.3 + 0.5; p.setZ(i, 0.035 * Math.sin(x * 9) * (1.15 - y)); p.setY(i, p.getY(i) - 0.65 - 0.07 * y * (1 - (x / 0.68) ** 2)); } g.computeVertexNormals(); return part(both(THREE, g), W, W, W, T_CLOTH); })(),
  ]);
}

/** Three panels of cloth on a folding frame. The cloth hangs from the rail in folds, sags between the poles and has a pale hem. */
function screenGeos(THREE, part) {
  const P = [[-0.88, -0.13], [-0.30, 0], [0.30, 0], [0.88, -0.13]], TOP = 1.775, out = [], NU = 12, NV = 6;
  for (let k = 0; k < 3; k++) {
    const [x0, z0] = P[k], [x1, z1] = P[k + 1], L = Math.hypot(x1 - x0, z1 - z0), nx = -(z1 - z0) / L, nz = (x1 - x0) / L, g = new THREE.PlaneGeometry(1, 1, NU, NV), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const u = p.getX(i) + 0.5, v = 0.5 - p.getY(i), held = Math.sin(Math.PI * u) ** 0.5;
      const f = held * ((0.010 + 0.020 * v) * Math.sin(u * 17.5 + k * 2.1 + 0.9 * Math.sin(v * 2.6 + k)) + 0.010 * v * Math.sin(u * 7 + v * 4 + k * 1.7)), y = TOP - 0.028 * Math.sin(Math.PI * u) * (1 - v * 0.6) - (1.60 + 0.02 * Math.sin(u * 9 + k * 3)) * v;
      p.setXYZ(i, x0 + (x1 - x0) * u + nx * f, y, z0 + (z1 - z0) * u + nz * f);
    }
    g.computeVertexNormals();
    const c = part(both(THREE, g), 0.20, 0.33, 0.38, T_SCREEN), q = c.attributes.position, n = c.attributes.normal, a = c.attributes.color;
    for (let i = 0; i < q.count; i++) {
      // the sky shines through it a little: both sides are lit from above, the valleys of the folds stay darker
      const X = n.getX(i), Y = n.getY(i), Z = n.getZ(i), y = Y * 0.8 + 0.42, l = Math.hypot(X, y, Z); n.setXYZ(i, X / l, y / l, Z / l);
      const h = q.getY(i), d = (q.getX(i) - x0) * nx + (q.getZ(i) - z0) * nz, w = 1 + 7 * d * Math.sign(Z || 1); if (h < 0.24) a.setXYZ(i, 0.62, 0.66, 0.66); else a.setXYZ(i, 0.20 * w, 0.33 * w, 0.38 * w);
    }
    out.push(c);
    const r = new THREE.CylinderGeometry(0.013, 0.013, L, 6); r.rotateZ(Math.PI / 2); r.rotateY(Math.atan2(-(z1 - z0), x1 - x0)); r.translate((x0 + x1) / 2, TOP + 0.012, (z0 + z1) / 2); out.push(part(r, 0.72, 0.74, 0.76, T_SCREEN));
  }
  // A separate grip on the bearer side keeps the knuckles out of the cloth.
  const { span, low, high, inset, radius } = SCREEN;
  for (const sign of [-1, 1]) {
    const x = sign * span;
    out.push(part(cyl(THREE, radius, radius, high - low, 8, x, (low + high) / 2, -inset), 0.09, 0.11, 0.12, T_SCREEN));
    for (const y of [low, high]) {
      out.push(part(box(THREE, 0.044, 0.024, inset + 0.018, x, y, -inset / 2), 0.43, 0.47, 0.5, T_SCREEN));
    }
  }
  for (const [x, z] of P) {
    out.push(part(cyl(THREE, 0.015, 0.015, 1.80, 7, x, 0.90, z), 0.72, 0.74, 0.76, T_SCREEN), part(box(THREE, 0.034, 0.024, 0.40, x, 0.013, z), 0.30, 0.31, 0.33, T_SCREEN));
    for (const h of [0.55, 1.15]) out.push(part(box(THREE, 0.036, 0.022, 0.040, x, h, z), 0.85, 0.86, 0.86, T_SCREEN)); // the ties
  }
  return out;
}

/** The same sheet seen from either side. */
function both(THREE, g) {
  const a = g.index ? g.toNonIndexed() : g, p = a.attributes.position.array, q = a.attributes.normal.array, n = p.length, P = new Float32Array(n * 2), N = new Float32Array(n * 2);
  P.set(p); N.set(q);
  for (let i = 0; i < n; i += 9) for (let v = 0; v < 3; v++) for (let k = 0; k < 3; k++) { P[n + i + v * 3 + k] = p[i + (2 - v) * 3 + k]; N[n + i + v * 3 + k] = -q[i + (2 - v) * 3 + k]; }
  const o = new THREE.BufferGeometry();
  o.setAttribute("position", new THREE.BufferAttribute(P, 3)); o.setAttribute("normal", new THREE.BufferAttribute(N, 3));
  return o;
}
// Along somebody who lies on his back, from the toes to the crown: height of a cloth over him, how far from the middle its ridge
// runs (the legs), where it comes down, how deep it hangs between the ridges
const OVER_HIM = [[0.10, 0.02, 0.10, 0.16, 0], [0.07, 0.30, 0.108, 0.18, 0.05], [0.02, 0.36, 0.110, 0.19, 0.09], [-0.05, 0.35, 0.108, 0.185, 0.09], [-0.09, 0.275, 0.102, 0.17, 0.06], [-0.15, 0.265, 0.102, 0.175, 0.052], [-0.30, 0.262, 0.102, 0.18, 0.056],
  [-0.48, 0.265, 0.101, 0.21, 0.058], [-0.62, 0.265, 0.10, 0.285, 0.05], [-0.76, 0.28, 0.10, 0.335, 0.03], [-0.86, 0.29, 0.09, 0.335, 0.006], [-0.96, 0.302, 0.09, 0.335, 0], [-1.10, 0.295, 0.09, 0.34, 0], [-1.26, 0.292, 0.10, 0.34, 0], [-1.42, 0.27, 0.07, 0.31, 0],
  [-1.50, 0.24, 0.03, 0.24, 0], [-1.58, 0.25, 0, 0.165, 0], [-1.66, 0.285, 0, 0.135, 0], [-1.75, 0.285, 0, 0.128, 0], [-1.84, 0.20, 0, 0.11, 0], [-1.93, 0.02, 0, 0.09, 0]];
function overHim(x, z) {
  let i = 0; while (i < OVER_HIM.length - 2 && z < OVER_HIM[i + 1][0]) i++;
  const A = OVER_HIM[i], B = OVER_HIM[i + 1], q = Math.min(1, Math.max(0, (A[0] - z) / (A[0] - B[0]))), u = q * q * (3 - 2 * q), at = (k) => A[k] + (B[k] - A[k]) * u;
  const H = at(1), c = at(2), w = at(3), a = Math.abs(x), out = Math.min(1, Math.max(0, (a - 0.30) / 0.07));
  const y = a < c ? H - at(4) * (1 - (a / c) ** 2) ** 1.4 : a < w ? H * Math.sqrt(1 - ((a - c) / (w - c)) ** 2.4) : 0, flat = 0.014 - 0.085 * out * out * (3 - 2 * out); // tucked in at the edge
  const fold = Math.sin(z * 27 + x * 11) * Math.sin(z * 9 - x * 23) + 0.6 * Math.sin(x * 58 + z * 19) + 0.5 * Math.sin(z * 47 - x * 17);
  return Math.max(y, flat + 0.022 * Math.exp(-(((a - w) / 0.035) ** 2)) * Math.min(1, H / 0.2)) + 0.0055 * fold;
}
/** A cloth that lies on him: a blanket up to the chest, a sheet over all of him, a belt. */
function drape(THREE, half, z0, z1, nz, up = 0) {
  const g = new THREE.PlaneGeometry(half * 2, z0 - z1, 18, nz);
  g.rotateX(-Math.PI / 2); g.translate(0, 0, (z0 + z1) / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, overHim(p.getX(i), p.getZ(i)) + up);
  g.computeVertexNormals();
  return g;
}

function buildPicnicGeo(THREE) {
  const W = 1, part = (g, r, gg, b, kind, m = 0, p = 0, q = 0) => finishGeo(THREE, g, r, gg, b, kind, m, p, q);
  const list = [];
  // Checked blanket in 24 flat tiles; the caller lays it along the slope
  for (let i = 0; i < 6; i++) for (let k = 0; k < 4; k++) {
    const c = (i + k) & 1;
    list.push(part(box(THREE, 0.318, 0.012, 0.348, -0.795 + i * 0.318, 0.006, -0.522 + k * 0.348), c ? 0.93 : W, c ? 0.92 : W, c ? 0.88 : W, G_BLANKET));
  }
  list.push(
    part(box(THREE, 0.52, 0.3, 0.34, 0, 0.17, 0), W, W, W, G_COOLBOX),
    part(box(THREE, 0.54, 0.07, 0.36, 0, 0.355, 0), 0.93, 0.94, 0.95, G_COOLBOX),
    part(box(THREE, 0.3, 0.02, 0.03, 0, 0.43, 0), 0.85, 0.86, 0.88, G_COOLBOX),
    part(box(THREE, 0.44, 0.22, 0.13, 0, 0.11, 0), 0.09, 0.1, 0.12, G_RADIO),
    part(box(THREE, 0.36, 0.02, 0.03, 0, 0.27, 0), 0.6, 0.62, 0.65, G_RADIO),
    part(box(THREE, 0.02, 0.06, 0.03, 0.17, 0.24, 0), 0.6, 0.62, 0.65, G_RADIO),
    part(box(THREE, 0.02, 0.06, 0.03, -0.17, 0.24, 0), 0.6, 0.62, 0.65, G_RADIO),
    part(box(THREE, 0.14, 0.05, 0.004, 0, 0.17, 0.067), 0.75, 0.8, 0.6, G_RADIO),
    part(box(THREE, 0.005, 0.42, 0.005, 0.19, 0.42, -0.04), 0.7, 0.72, 0.75, G_RADIO),
    (() => { const g = new THREE.CylinderGeometry(0.072, 0.072, 0.008, 12); g.rotateX(Math.PI * 0.5); g.translate(0.13, 0.09, 0.067); return part(g, 0.32, 0.33, 0.35, G_RADIO); })(),
    (() => { const g = new THREE.CylinderGeometry(0.072, 0.072, 0.008, 12); g.rotateX(Math.PI * 0.5); g.translate(-0.13, 0.09, 0.067); return part(g, 0.32, 0.33, 0.35, G_RADIO); })(),
    // Straw sun hat
    part(cyl(THREE, 0.19, 0.2, 0.012, 16, 0, 0, 0), 0.82, 0.7, 0.42, G_SUNHAT),
    (() => { const g = new THREE.SphereGeometry(0.105, 12, 5, 0, TAU, 0, Math.PI * 0.5); g.scale(1, 0.95, 1.05); return part(g, 0.86, 0.74, 0.46, G_SUNHAT); })(),
    part(cyl(THREE, 0.107, 0.109, 0.03, 12, 0, 0.018, 0), W, W, W, G_SUNHAT),
    // Backpack left on the grass
    part(box(THREE, 0.32, 0.42, 0.18, 0, 0.21, 0), W, W, W, G_BACKPACK),
    part(box(THREE, 0.24, 0.18, 0.07, 0, 0.14, 0.12), 0.7, 0.7, 0.72, G_BACKPACK),
    part(box(THREE, 0.1, 0.05, 0.03, 0, 0.44, -0.04), 0.1, 0.1, 0.1, G_BACKPACK),
  );
  // A medium dog, about 0.55 m at the shoulder, nose toward +z. The coat colour is the instance colour.
  const leg = (x, z, m, y = 0.33, len = 0.33) => {
    list.push(part(cyl(THREE, 0.034, 0.022, len, 6, x, y - len * 0.5, z), W, W, W, G_DOG, m, y, z));
    list.push(part(box(THREE, 0.05, 0.035, 0.085, x, 0.018, z + 0.018), 0.92, 0.9, 0.86, G_DOG, m, y, z));
  };
  const head = (kind, y, z) => {
    const P = [5, y - 0.1, z - 0.05];
    list.push(
      part(ball(THREE, 0.088, 0, y, z, 0.86, 0.9, 1.05, 9, 7), W, W, W, kind, ...P),
      part(ball(THREE, 0.052, 0, y - 0.028, z + 0.105, 0.82, 0.72, 1.35, 8, 6), 0.86, 0.82, 0.76, kind, ...P),
      part(ball(THREE, 0.018, 0, y - 0.012, z + 0.172, 1.2, 0.9, 0.9, 6, 4), 0.03, 0.03, 0.03, kind, ...P),
      part(ball(THREE, 0.011, 0.036, y + 0.02, z + 0.076, 1, 1, 0.7, 5, 4), 0.02, 0.02, 0.02, kind, ...P),
      part(ball(THREE, 0.011, -0.036, y + 0.02, z + 0.076, 1, 1, 0.7, 5, 4), 0.02, 0.02, 0.02, kind, ...P),
      part(ball(THREE, 0.045, 0.076, y + 0.012, z - 0.012, 0.36, 1.15, 0.8, 6, 5), 0.5, 0.45, 0.42, kind, ...P),
      part(ball(THREE, 0.045, -0.076, y + 0.012, z - 0.012, 0.36, 1.15, 0.8, 6, 5), 0.5, 0.45, 0.42, kind, ...P),
    );
  };
  const tail = (kind, y, z, up) => {
    const g = new THREE.CylinderGeometry(0.012, 0.026, 0.27, 6);
    g.translate(0, 0.135, 0); g.rotateX(-up); g.translate(0, y, z);
    list.push(part(g, W, W, W, kind, 4, y, z));
  };
  const barrel = (r1, r2, len, tilt, y, z, kind, c = 1) => {
    const g = new THREE.CapsuleGeometry(r1, len, 4, 9);
    g.scale(0.88, 1, r2); g.rotateX(Math.PI * 0.5 - tilt); g.translate(0, y, z);
    list.push(part(g, c, c, c, kind));
  };
  barrel(0.118, 1.12, 0.34, 0.03, 0.41, -0.02, G_DOG);
  { const g = new THREE.CylinderGeometry(0.058, 0.085, 0.2, 8); g.rotateX(0.6); g.translate(0, 0.545, 0.245); list.push(part(g, W, W, W, G_DOG)); }
  { const g = new THREE.TorusGeometry(0.07, 0.012, 5, 12); g.rotateX(Math.PI * 0.5 + 0.6); g.translate(0, 0.565, 0.258); list.push(part(g, 0.75, 0.12, 0.1, G_DOG)); }
  head(G_DOG, 0.665, 0.33);
  tail(G_DOG, 0.46, -0.29, 0.85);
  leg(0.068, 0.19, 2); leg(-0.068, 0.19, 3); leg(0.068, -0.22, 3); leg(-0.068, -0.22, 2);
  // The same dog sitting
  barrel(0.115, 1.1, 0.3, 0.95, 0.3, -0.05, G_DOG_SIT);
  for (const x of [0.085, -0.085]) {
    list.push(part(ball(THREE, 0.095, x, 0.115, -0.13, 0.62, 1.05, 1.15, 8, 6), W, W, W, G_DOG_SIT));
    list.push(part(box(THREE, 0.052, 0.04, 0.17, x, 0.02, -0.03), 0.92, 0.9, 0.86, G_DOG_SIT));
    list.push(part(cyl(THREE, 0.034, 0.023, 0.34, 6, x * 0.75, 0.17, 0.1), W, W, W, G_DOG_SIT));
    list.push(part(box(THREE, 0.05, 0.035, 0.08, x * 0.75, 0.018, 0.12), 0.92, 0.9, 0.86, G_DOG_SIT));
  }
  { const g = new THREE.CylinderGeometry(0.056, 0.085, 0.18, 8); g.rotateX(0.35); g.translate(0, 0.5, 0.115); list.push(part(g, W, W, W, G_DOG_SIT)); }
  { const g = new THREE.TorusGeometry(0.068, 0.012, 5, 12); g.rotateX(Math.PI * 0.5 + 0.35); g.translate(0, 0.53, 0.125); list.push(part(g, 0.12, 0.2, 0.7, G_DOG_SIT)); }
  head(G_DOG_SIT, 0.645, 0.18);
  tail(G_DOG_SIT, 0.06, -0.24, 1.9);
  return mergeGeos(THREE, list);
}

// Palettes (sRGB hex; converted to linear once)
const SHIRTS = [0xa03a34, 0x6d3440, 0xb8764a, 0x1e3046, 0x24528a, 0x5e7d94, 0x1f4739, 0x255b5a, 0xc9962c, 0xdedad0, 0xb4bcc4, 0x2c3038, 0x1e222a, 0x8d8578];
const KID_SHIRTS = [0xe84a3c, 0x2a8bd8, 0xf2c230, 0x3fae5a, 0xe86cb0, 0xff8a2a, 0x6a5ad0];
const PANTS = [0x273549, 0x42566d, 0x242830, 0x252d3a, 0x8c7d65, 0x43493a, 0x1c1f24];
const SKIN = [0xe8c3a3, 0xd9ad88, 0xc7956f, 0xb07855, 0x8f5b3d, 0x6f422b, 0x553220];
const HAIR = [0x1b1817, 0x2e221b, 0x4a3324, 0x6d4b32, 0x9c7a4d, 0x7a3d24, 0x9b9994];
const CAPS = [0xb82420, 0x1e3046, 0xd96424, 0x1f4739, 0x262a32, 0xdad6cc, 0x24528a, 0xc9962c];
const TEAMS = [0xb82420, 0x1d5cb8, 0xe86c1e, 0x1e8a52, 0xebb424, 0x26292f, 0xe6e8ea, 0x6d2fa0];
const BALLOONS = [0xe3261f, 0xf5c518, 0x1f6fe0, 0xd8dde2, 0xe7559a, 0x2fb35a];
const HIVIS = 0xd2ee12, MARSHAL_ORANGE = 0xff5f0f, VENDOR_WHITE = 0xf1eee6, PHOTOG_VEST = 0x4b4a3c;
const SHOES = [0x23252a, 0xe4e1da, 0x5a4030, 0x8a2420, 0x2f4a78, 0x3a3d42];
const COATS = [0xb98a4e, 0x3a2c22, 0xe0cfae, 0x1e1d1f, 0x8c5a34]; // dogs
// Working clothes: suit, second colour (bands), gloves, boots, helmet colour, helmet shape (-1 none)
const KIT_COLORS = [0xff5f0f, 0xc9ced2, 0xeadfbe, 0x1a1b1e, 0xf4f4f1, // marshal: orange, cream gauntlets, white helmet
  0x1b2436, 0xd9d24a, 0x17181b, 0x141518, 0x30343b,  // fire crew: dark navy, dark helmet
  0xa81a16, 0xdcd9d2, 0x17181b, 0x141518, 0x30343b,  // the other fire suit: red
  0x14783e, 0xdfe5e2, 0x4d7fc4, 0x1a1b1e, 0xf4f4f1,  // medic: green, blue gloves
  0xf2b40e, 0xc9ced2, 0xb99a66, 0x3a2b1e, 0xf4f4f1,  // recovery: yellow
  0xb82420, 0xf0f0ee, 0x17181b, 0xe9e9e6, 0xb82420]; // driver: suit and helmet take the team colour
const KIT_MARSHAL = 0, KIT_FIRE = 1, KIT_FIRE_RED = 2, KIT_MEDIC = 3, KIT_RECOVERY = 4, KIT_DRIVER = 5;

export class CrowdLife {
  constructor({ scene = null, ambience = null, THREE = null, seed = 0x5EEDC0DE, effects = null, applyWorldAtmosphere = null, layout = null, track = null } = {}) {
    this._T = THREE;
    this._reach = 185; // metres up to which its own actors are drawn
    this._scene = scene;
    this._amb = ambience;
    this._layout = layout || ambience?.userData?.layout || null;
    this._track = track || null;
    /** Set by rescue.js: its own crews answer fires and wrecks, so no marshals are sent from here. */
    this.externalRescue = false;
    /** Somebody with the same notify(kind, data) who hears everything told to the crowd: the camps, set by app.js. */
    this.relay = null;
    this._effects = effects;
    this._seed0 = (seed >>> 0) || 0x5EEDC0DE;
    this._rs = this._seed0;
    this._runAt = securityWindow(this._rs);
    this._epoch = 0;
    this._enabled = !!THREE;
    this._time = 0;
    this._frame = 0;
    this._stats = {
      activeActors: 0, activeVignettes: 0, lastVignette: "", vignettesStarted: 0, vignettesCompleted: 0,
      securityDispatches: 0, fightsResolved: 0, marshalDispatches: 0, sprayCalls: 0, suppressCalls: 0,
      balloonsAirborne: 0, shock: 0, panic: 0, wavePhase: 0, waveActive: 0, subdued: false, fires: 0,
      drawCalls: 0, anchors: 0, poseUpdates: 0, castActors: 0, jumpedClear: 0,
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
    this._v1 = new T.Vector3(); this._v2 = new T.Vector3(); this._v3 = new T.Vector3(); this._v4 = new T.Vector3();
    this._carPos = new T.Vector3(); this._carPrev = new T.Vector3(); this._carVel = new T.Vector3();
    this._camPos = new T.Vector3(); this._camFwd = new T.Vector3(0, 0, -1);
    this._heliPos = new T.Vector3(0, 60, 0);
    this._color = new T.Color();
    this._m4 = new T.Matrix4();
    this._grip = new T.Matrix4();
    this._euler = new T.Euler();
    this._tmp = new Float64Array(24);
    this._treadOf = null; this._tread = { under: (x, z) => this._underFoot(this._treadOf, x, z) };
    this._osc = new Float32Array(NPOSE); this._own = new Float64Array(GAIT_N); this._asked = new Float64Array(GAIT_N);
    this._hasCar = false;
    this._carSpeed = 0; this._carYaw = NaN;
    this._cockpit = false;
    this._cw = new Float64Array(6); this._ce = new Float64Array(6); this._cc = new Float64Array(6); this._cs = new Float64Array(6); // the chain of joints, worked out for one person after the other
    this._reaction = { shock: 0, panicPos: new T.Vector3(0, -9999, 0), panicRadius: 0.01, panicIntensity: 0, wavePhase: 0, waveActive: 0, mournPos: null, mournRadius: 0, mourn: 0 };
    // The place everyone watches can be across the track, far outside the patch that has to clear.
    this._cue = this._reaction.cue = { x: 0, y: 0, z: 0, radius: 0, age: 0, duration: 0, strength: 0, seed: 0, racing: false };
    this._reaction.watch = { x: 0, y: 0, z: 0, w: 0 };
    this._reaction.flights = Array.from({ length: 2 }, () => ({ lead: 0, age: 0, at: 0, x: 0, y: 0, z: 0, r: 0, ux: 0, uz: 0 }));
    this._shock = 0;
    this._panic = 0; this._panicHold = 0; this._panicR = 0.01; this._panicPos = new T.Vector3(0, -9999, 0);
    this._alarmed = false;
    this._fightPanic = 0; this._fightPos = new T.Vector3();
    this._wavePhase = 0; this._waveActive = 0;
    this._subdued = false; this._cautionCtx = false; this._cautionNotify = false;
    this._celebrateT = 0;
    this._dirTimer = 0.4;
    this._initialBurst = 8;
    this._pitCd = 0;
    this._seatTmp = [{ row: 0, x: 0 }, { row: 0, x: 0 }];
    this._rivals = null;
    this._cars = [];
    for (let i = 0; i < MAX_CARS; i++) this._cars.push(new Car());
    this._buildTrackLine();
    this._inc = new Incident(); this._mourn = this._mournR = 0;
    this._quiet = { on: false, x: 0, z: 0, t: 0 }; this._mournAt = this._inc;
    this._clapT = 0; this._clapX = 0; this._clapZ = 0; this._clapR = 0; this._clapAmt = 0;
    this._changed = -9; // when somebody last got his real body before our eyes
    this.joy = 0; this.joyAt = { x: 0, y: 0, z: 0 }; this._gladN = 0; this._gladT = 0; this._gladDur = 0; this._gladAmt = 0; // how loud they cheer because the driver is well, 0..1
    this._buildObstacles();
    this._buildZones();
    this._clearCar = [null, null];
    /** People who are hurt, and whoever helps them. */
    this.casualties = null;
    /** Set by itself once camp-life.js borrows its first camper: the families there are its business. */
    this.externalCamps = false;
    this._castSeed = 0; this._variant = -1; this._noHelmet = false; this._trackD = Infinity;
    this._hurtNews = { pos: null, dead: false };
    this._hitT = 0; this._hitCar = null; // results of _threatTo()
    /** 0..1: how strongly every crowd should be silent now. 0..1: applause owed to a driver who is all right. */
    this.hush = 0; this.applause = 0;
    /** Holes the GPU crowds must open in front of a car; app.js forwards them to setCrowdClear. */
    this.clearSlots = [{ x: 0, y: 0, z: 0, r: 0.01, amt: 0, held: false }, { x: 0, y: 0, z: 0, r: 0.01, amt: 0, held: false }];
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
    this._palMisc = toLin([HIVIS, MARSHAL_ORANGE, VENDOR_WHITE, PHOTOG_VEST, 0x1b1e24, 0x3a3f47, 0xffffff, 0xc8201a, 0xf2c81a, 0x1a7a4a]);
    this._palPicnic = toLin(PICNIC); this._palCoatDog = toLin(DOGS);
    this._palKit = toLin(KIT_COLORS); this._palShoe = toLin(SHOES); this._palCoat = toLin(COATS);

    // ---------------------------------------------------------- materials (unique cache keys; atmosphere wired)
    const atmoOpts = { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0 };
    const mkMat = (key, params, pars = "", color = "", vertex = "") => {
      const m = new T.MeshStandardMaterial(params);
      m.customProgramCacheKey = () => key;
      m.onBeforeCompile = (shader) => {
        if (typeof applyWorldAtmosphere === "function") applyWorldAtmosphere(shader, atmoOpts);
        if (!pars || typeof shader.vertexShader !== "string") return;
        // Right behind the chunks, so the world position used for shadows and haze already includes it
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\n" + pars)
          .replace("#include <beginnormal_vertex>", "#include <beginnormal_vertex>" + (pars === BODY_VERTEX_PARS
            ? "\nvec3 palmPosition = position;\nif (aAux.y > 0.5) posePalm(palmPosition, objectNormal);\n" : ""))
          .replace("#include <color_vertex>", "#include <color_vertex>\n" + color)
          .replace("#include <begin_vertex>", "#include <begin_vertex>\n" + vertex);
      };
      return m;
    };
    this._bodyMat = mkMat("ApexCrowdLifeBody2026_v5", { color: 0xffffff, roughness: 0.84, metalness: 0.02, vertexColors: true }, BODY_VERTEX_PARS, BODY_COLOR, BODY_VERTEX);
    this._propMat = mkMat("ApexCrowdLifeProp2026_v4", { color: 0xffffff, roughness: 0.46, metalness: 0.18, vertexColors: true }, KIT_VERTEX_PARS, KIT_COLOR, KIT_VERTEX);
    this._balloonMat = mkMat("ApexCrowdLifeBalloon2026_v1", { color: 0xffffff, roughness: 0.24, metalness: 0.06, vertexColors: true });
    // These are filled at draw time, after the grid has chosen its visible meshes.
    this._bodyMat.userData.atOnce = this._propMat.userData.atOnce = true;
    this._materials = [this._bodyMat, this._propMat, this._balloonMat];

    // ---------------------------------------------------------- meshes
    const bodyGeos = buildBodyGeos(T);
    const bodyNames = ["pelvis", "torsos", "heads", "hair", "upper arms", "forearms", "thighs", "shins"];
    const bodyMult = [1, 1, 1, 1, 2, 2, 2, 2];
    this._bodyMult = bodyMult;
    this._body = [];
    this._bodyArr = [];
    this._trim = [];
    this._slotUsed = new Uint8Array(MAX_ACTORS);
    for (let m = 0; m < NBODY; m++) {
      const cap = MAX_ACTORS * bodyMult[m];
      const mesh = new T.InstancedMesh(bodyGeos[m], this._bodyMat, cap);
      mesh.name = "Crowd life " + bodyNames[m];
      this._setupMesh(mesh, cap);
      this._trim.push(this._instAttr(mesh, "iTrim", cap));
      // Only shins and forearms use a live articulation buffer.
      if (m === M_FARM) this._palm = this._instAttr(mesh, "iPalm", cap);
      else if (m === M_SHIN) {
        this._ankle = this._instAttr(mesh, "iPalm", cap);
        this._ankleBasis = new T.Matrix4();
        this._ankleTurn = new T.Quaternion();
      } else mesh.geometry.setAttribute("iPalm", this._trim[m]);
      this._body.push(mesh);
      this._bodyArr.push(mesh.instanceMatrix.array);
      this._root.add(mesh);
    }
    const propGeos = buildPropGeos(T);
    this._propMesh = [];
    this._propArr = [];
    this._propKit = [];
    this._props = [];
    this._propSlots = [];
    for (let k = 0; k < NPROP; k++) {
      const cap = PROP_CAP[k];
      const mesh = new T.InstancedMesh(propGeos[k], k === P_BALLOON || k === P_BALL ? this._balloonMat : this._propMat, cap);
      mesh.name = "Crowd life " + PROP_NAMES[k];
      this._setupMesh(mesh, cap);
      this._propKit.push(this._instAttr(mesh, "iKit", cap));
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
    // Used only while writing one rider's two legs into the instance buffers.
    this._seatedLeg = new Float64Array(this._actors[0].tread.leg.length);
    this._vigs = [];
    for (let i = 0; i < MAX_VIG; i++) this._vigs.push(new Vignette(i));
    this._fires = [];
    for (let i = 0; i < MAX_FIRES; i++) this._fires.push(new Fire());
    // Two approaching cars can already own both clearSlots. Keep the stationary
    // hazards separate and let their gaps close gradually after the all-clear.
    this._engine = new Fire(); this._wreck = new Fire();
    this._hazards = this._reaction.hazards = [...this._fires, this._engine, this._wreck];
    this._exitPath = new Float64Array(16);
    this._vCooldown = new Float32Array(NV);
    this._vCount = new Int8Array(NV);
    this._scoreTmp = new Float32Array(N_AMBIENT);

    // ---------------------------------------------------------- world anchors
    this._stands = [];
    this._anchors = [];
    this._pit = null;
    this._mainStand = -1;
    /** How fast people turn at most, standing and walking [rad/s]. */
    this.turnRate = Object.freeze([3, 5]);
    this._buildAnchors();
    this._stats.anchors = this._anchors.length;

    // The rescuers get real bodies as soon as those have been fetched
    this.figures = null; this._figWait = 0;
    try {
      if (T.BatchedMesh) { this.figures = new CrewFigures({ THREE: T, applyWorldAtmosphere }); scene?.add?.(this.figures.mesh); }
    } catch (error) { console.warn("[crowd-life] rescuers keep their simple bodies:", error); }

    if (scene && typeof scene.add === "function") scene.add(this._root);
    this.casualties = new Casualties(this, { acts: { ...CAST_ACT, WALK: A_WALK, RUN: A_RUN }, props: CAST_PROP, kits: { STRETCHER: T_STRETCHER, SHEET: T_SHEET, COVER: T_COVER, COLLAR: T_COLLAR, BELTS: T_BELTS }, kitKind: P_KIT, care: MAX_CARE });
    this._unbindMarshals = ambience?.userData?.bindMarshalSolids?.(this.casualties.solids);
  }

  // ================================================================ public API
  get root() { return this._root; }
  get stats() { return this._stats; }
  get materials() { return this._materials ? this._materials.slice() : []; }
  setEffects(effects) { this._effects = effects || null; }

  /** Force-start a named vignette near a position (debug/tests). Returns true if started. */
  triggerVignette(name, nearPos = null) {
    if (!this._enabled) return false;
    const order = name === "hotdog" ? BUN : name === "popcorn" ? POPCORN : name === "soda" ? SODA : 0;
    let type = order ? V_SPILL : -1;
    for (let i = 0; i < NV; i++) if (V_NAMES[i] === name) { type = i; break; }
    if (type < 0) return false;
    if (type < N_AMBIENT && this._subdued && V_DROPS_ON_CAUTION[type]) return false;
    if (nearPos) {
      // Temporarily bias anchor scoring toward nearPos
      this._biasX = nearPos.x; this._biasY = nearPos.y; this._biasZ = nearPos.z; this._bias = true;
    }
    let ok = false;
    if (type === V_PIT) ok = this._startPit() >= 0;
    else if (type === V_SECURITY_RUN) ok = this._startSecurity(true) >= 0;
    else if (type === V_PIT_CHEER) ok = this._startPitCheer(true) >= 0;
    else if (type === V_PIT_HIGHFIVE) ok = this._startPitHighFive(1) >= 0;
    else if (type === V_EVAC) ok = nearPos ? this._startEvac(nearPos.x, nearPos.y, nearPos.z, true) >= 0 : false;
    else if (type === V_MARSHAL) ok = nearPos ? this._startMarshals(nearPos.x, nearPos.y, nearPos.z, -1) >= 0 : false;
    else ok = this._startAmbient(type, true, order) >= 0;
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
    this.figures?.setPrewarm(on);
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
      for (let i = 0; i < this._props.length; i++) this._props[i].zeroed = !this._props[i].active;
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
    if (this.figures && this._figWait < FIGURES_AFTER) { this._figWait += dt; if (this._figWait >= FIGURES_AFTER) this.figures.load(); }

    // Global reaction decay (frame-rate independent)
    if (this._cue.radius && (this._cue.age += dt) > this._cue.duration + 2) this._cue.radius = 0;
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
    this._stepIncident(dt);
    this._stepClear(dt);
    this.casualties.step(dt, ctx);
    this.medical?.step(dt);
    if (this._stats.fires || this._wreck.active) this._keepBack();
    this._stepActors(dt);
    this.casualties.after(dt);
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
    const sad = this._enabled && (this._inc.hurt > 0 || this._quiet.on);
    // Somebody lies there hurt: no applause for whatever else happens, here or at the camps
    if (sad && (kind === "driver_ok" || kind === "scene_clear")) return;
    this.relay?.notify(kind, data);
    if (!this._enabled || typeof kind !== "string") return;
    if (sad && (kind === "checkered" || kind === "overtake" || kind === "lead_change" || kind === "position_lost" || kind === "lights_out" || kind === "pit_stop_complete")) return;
    const d = data || null;
    switch (kind) {
      case "lights_out":
        this._reactAll(A_PHONE, 6.5, 0, 0, 0, L_CAR);
        break;
      case "checkered": {
        this._celebrateT = 14;
        const won = !!d?.win;
        this._reactAll(won ? A_JUMP : A_CHEER, won ? 7 : 9, 0, 0, 0, L_NONE);
        this._startPitCheer(won);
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
        if (this._inc.on) break; // they have something worse to look at
        const p = d && d.pos;
        const at = p && Number.isFinite(p.x + p.z) ? p : this._carPos;
        if (!this._signal(at.x, at.y, at.z, 78, 1.8, -0.35)) break;
        this._shock = Math.max(this._shock, 0.35);
        this._reactAll(A_GASP, 1.6, 70, at.x, at.z, L_POINT);
        break;
      }
      case "crash":
        if (d && d.byPlayer && d.level > 0) this.casualties?.bumped();
        this._onCrash(d);
        break;
      case "fire":
        this._onFire(d);
        break;
      case "wreck":
        this._onWreck(d);
        break;
      case "vehicle_run_over":
        this._onCrash({ pos: d && d.pos, severity: 0.9, level: d && d.level >= 0 ? d.level : 2 });
        break;
      case "rescue_arrived":
        if (d && d.pos) this._turnHeads(d.pos.x, Number.isFinite(d.pos.y) ? d.pos.y : 0, d.pos.z, 70, 3.2);
        break;
      case "driver_ok": // `unhurt`: he climbed out by himself and nothing is wrong with him, 0..1; without it they clap
        this._driverOk(d, 1, d && Number.isFinite(d.unhurt) ? clamp(d.unhurt, 0, 1) : 0);
        break;
      case "scene_clear":
        if (this._inc.on) { this._inc.wreck = false; this._driverOk(d, this._inc.ok ? this._inc.clap : 0.6); }
        else if (d && d.pos) this._applaud(d.pos.x, d.pos.z, 90, 0.35, 3); // for the crew walking off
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
    this.casualties.reset();
    for (let i = 0; i < MAX_VIG; i++) this._vigs[i].active = false;
    for (let i = 0; i < MAX_ACTORS; i++) this._freeActor(this._actors[i]);
    for (let i = 0; i < this._props.length; i++) this._freeProp(this._props[i]);
    for (const f of this._hazards) { f.active = false; f.id = f.source = null; f.vig = -1; f.gap = f.rate = 0; }
    this._vCooldown.fill(0);
    this._vCount.fill(0);
    this._cue.radius = this._cue.seed = this._cue.age = 0;
    this._reaction.watch.w = 0;
    for (const f of this._reaction.flights) f.lead = 0;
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
    this._runAt = securityWindow(this._rs);
    this._dirTimer = 0.4; this._initialBurst = 8; this._pitCd = 0;
    this._time = 0;
    this._castSeed = 0;
    for (let k = 0; k < MAX_CARS; k++) this._cars[k].on = false;
    this.hush = 0; this.applause = 0;
    this.joy = this._gladAmt = 0; this._inc.glad = 0; this._inc.on = false; this._inc.grade = 0; this._inc.wreck = false; this._inc.hurt = 0; this._inc.hurtT = 0; this._mourn = this._mournR = 0; this._clapT = 0; this._quiet.on = false;
    for (let k = 0; k < 2; k++) { this.clearSlots[k].amt = 0; this.clearSlots[k].r = 0.01; this.clearSlots[k].held = false; this._clearCar[k] = null; }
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
    this._unbindMarshals?.();
    if (this._root.parent) this._root.parent.remove(this._root);
    this.figures?.dispose();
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

  _instAttr(mesh, name, cap) {
    const at = new this._T.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    at.setUsage(this._T.DynamicDrawUsage);
    mesh.geometry.setAttribute(name, at);
    return at;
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
        push(K_AISLE, p.x, p.y, p.z, st.trackYaw, sIdx, ax, { pickup: pickupRow(st.tiers, k) });
      }
      for (const seat of st.emptySeats || []) {
        if (!Number.isFinite(seat.frontX)) continue;
        this._frontPt(sIdx, seat.frontX, p);
        push(K_FRONT, p.x, p.y, p.z, st.trackYaw, sIdx, seat.frontX, { frontHalf: seat.frontHalf });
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
    // Grass banks and the people along the rail: beside, above and between the rows drawn by the GPU
    const lay = this._layout || {};
    for (const b of ud.banks || lay.banks || []) {
      const q = this._bankFrame(b);
      if (!q) continue;
      const yaw = Math.atan2(-q.fx, -q.fz), depth = b.depth || 8;
      const at = (lx, lz) => {
        const x = b.base[0] + q.rx * lx + q.fx * lz, z = b.base[2] + q.rz * lx + q.fz * lz;
        if (this._openSpot(x, z, 1.7)) push(K_BANK, x, this._ground(x, z, b.base[1]), z, yaw, -1, 0);
      };
      for (const e of [-1, 1]) { at(e * (b.L * 0.5 + 2.3), depth * 0.35); at(e * (b.L * 0.5 + 2.6), depth * 0.85); }
      for (let lx = -b.L * 0.5 + 3; lx <= b.L * 0.5 - 3; lx += 8.5) at(lx, depth + 1.8);
    }
    for (const r of ud.railCrowds || lay.railCrowds || []) {
      const q = this._bankFrame(r);
      if (!q) continue;
      const yaw = Math.atan2(-q.fx, -q.fz), back = (r.rows || 1) * 0.75 + 1.5;
      const at = (lx, lz) => {
        const x = r.base[0] + q.rx * lx + q.fx * lz, z = r.base[2] + q.rz * lx + q.fz * lz, y = this._ground(x, z, r.base[1]);
        if (Math.abs(y - r.base[1]) < 1.6 && this._openSpot(x, z, 1)) push(K_RAIL, x, y, z, yaw, -1, 0);
      };
      for (const e of [-1, 1]) at(e * (r.L * 0.5 + 1.6), 0.9);
      for (let lx = -r.L * 0.5 + 2; lx <= r.L * 0.5 - 2; lx += 10) at(lx, back);
    }
    const sites = ud.raceDaySites || null;
    if (sites) {
      const windows = ud.raceDayWorld?.concessions || [];
      for (const fz of sites.fanZones || []) {
        if (!fz || !fz.pos || !fz.right || !fz.fwdOut) continue;
        const toTrackYaw = Math.atan2(-fz.fwdOut[0], -fz.fwdOut[2]);
        for (const ox of [-5, 0, 5]) {
          const x = fz.pos[0] + fz.right[0] * ox + fz.fwdOut[0] * -1.6;
          const z = fz.pos[2] + fz.right[2] * ox + fz.fwdOut[2] * -1.6;
          // Between the tables, wherever there is room for a few people
          for (let k = 0; k < 16; k++) {
            const a = k * 2.4, d = k * 0.55, qx = x + Math.cos(a) * d, qz = z + Math.sin(a) * d;
            if (!this._openSpot(qx, qz, 0.9) || !windows.every(w => offPickupPath(w, qx, qz))) continue;
            if (anchors.some(b => b.kind === K_FAN && (b.x - qx) ** 2 + (b.z - qz) ** 2 < 3.4 ** 2)) continue;
            push(K_FAN, qx, this._ground(qx, qz, fz.pos[1]), qz, toTrackYaw + (ox === 0 ? 0 : ox * 0.12), -1, 0);
            break;
          }
        }
      }
      // Only windows with a physical counter and an unoccupied approach.
      for (const booth of windows) {
        const p = booth.customer;
        push(K_BOOTH, p[0], p[1], p[2], wrapPi(booth.yaw + Math.PI), -1, 0, { booth });
      }
      for (const camp of sites.rvCamps || []) {
        if (!camp || !camp.pos || !camp.toTrack) continue;
        const r = camp.right || [camp.toTrack[2], 0, -camp.toTrack[0]];
        const yaw = Math.atan2(camp.toTrack[0], camp.toTrack[2]);
        for (const ox of [-5, 5]) {
          const x = camp.pos[0] + r[0] * ox + camp.toTrack[0] * 7.5;
          const z = camp.pos[2] + r[2] * ox + camp.toTrack[2] * 7.5;
          if (this._openSpot(x, z, 1.4)) push(K_RV, x, this._ground(x, z, camp.pos[1]), z, yaw, -1, 0);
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
      // The command stands face the road from the raised walkway.
      // Leave room for the case on the right of the first stand
      // and the end posts beside the other (ambience.paddock).
      const width = pl.pitL || 62, along = pl.th0[0] * pl.fwdOut[2] > pl.th0[2] * pl.fwdOut[0];
      const board = this._amb.getObjectByName?.("Pit staff")?.userData.people?.find(p => p.board != null);
      const first = width * .185 - 3.55;
      const last = Math.min(width * .31 - 3, board?.x > 0 ? board.x - 1.22 : Infinity);
      const minRail = along ? -first : -last, maxRail = along ? last : first;
      // The driver is already rolling when the hands meet. Leave the
      // camera on the car and put the gesture downstream of the box.
      const box = pl.boxes[playerIdx].along;
      const flagsFirst = maxRail - minRail > 13 && maxRail > box + 11;
      const end = PIT_WALL[2] + (flagsFirst ? 1 : 7) * .72;
      const station = Math.max(minRail - PIT_WALL[0], Math.min(box + 16.75, maxRail - end));
      const photo = Math.min(maxRail, Math.max(box + 5.7, station + end));
      // Keep each finish place fixed across a podium, a win and an
      // interrupted cheer. A shorter group uses the same first spots.
      const lower = flagsFirst ? minRail : station + PIT_WALL[2];
      const upper = flagsFirst ? station + PIT_WALL[0] : photo;
      const flagCount = clamp(Math.floor((upper - lower) / .72 + .0001) - 1, 0, 6);
      const flagStart = clamp(box - .5, lower + .72, upper - flagCount * .72);
      this._pit = {
        minRail, maxRail, station, photo, flagsFirst, flagCount, flagStart,
        // Reserve both interrupted reaches before the first stop.
        palms: [new Float64Array(9), new Float64Array(9)],
        bx: pl.base[0], by: pl.base[1], bz: pl.base[2], walkwayY: ud.pitWalkwayY, wallShift: pl.wallShift ?? 0,
        tx: pl.th0[0], tz: pl.th0[2], fx: pl.fwdOut[0], fz: pl.fwdOut[2],
        boxes: pl.boxes.map((b) => b.along),
        playerIdx,
        trackYaw: Math.atan2(-pl.fwdOut[0], -pl.fwdOut[2]),
        garageYaw: Math.atan2(pl.fwdOut[0], pl.fwdOut[2]),
        alongYaw: Math.atan2(pl.th0[0], pl.th0[2]),
        minAlong: Math.min(...pl.boxes.map((b) => b.along)), maxAlong: Math.max(...pl.boxes.map((b) => b.along)),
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
    // The pan lip is 72 cm behind the front wall. Leave equal room for
    // toes facing either the track or a helicopter behind the stand.
    return this._standPt(si, clamp(lx, -st.L * 0.5 + 0.8, st.L * 0.5 - 0.8), st.stepH, 0.36, out);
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
      if (Number.isFinite(avoidLx)) {
        if (Math.abs(xs[q] - avoidLx) < 3) d += 12;
        if ((xs[q] - avoidLx) * (lx - avoidLx) < 0) d += 50;
      }
      if (d < bd) { bd = d; best = xs[q]; }
    }
    return Number.isFinite(best) ? best : lx;
  }
  /** Does somebody already stand there, or is on the way to it? */
  _taken(a, x, y, z, includePassing = false) {
    for (let i = 0; i < MAX_ACTORS; i++) {
      const b = this._actors[i];
      if (!b.active || b === a || b.attachTo >= 0) continue;
      let bx = b.x, by = b.y, bz = b.z;
      if (b.moving) {
        if (includePassing && Math.abs(by - y) < .4 && (bx - x) ** 2 + (bz - z) ** 2 < .2) return true;
        bx = b.tx; by = b.ty; bz = b.tz;
        if (b.pathN > b.pathI) { const o = (b.pathN - 1) * 3; bx = b.path[o]; by = b.path[o + 1]; bz = b.path[o + 2]; }
      }
      if (Math.abs(by - y) < 0.4 && (bx - x) * (bx - x) + (bz - z) * (bz - z) < 0.2) return true;
    }
    return false;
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
    for (let k = 0; k < 24; k++) {
      const end = clamp(ax + dir * 7, -st.L * 0.5 + 0.8, st.L * 0.5 - 0.8) - dir * (0.55 * (k >> 1) + 0.2 * a.seed);
      if (k & 1) this._rowPt(si, end, st.tiers - 2, p); else this._topPt(si, end, p);
      if (!this._taken(a, p.x, p.y, p.z)) break;
    }
    this._queue(a, p.x, p.y, p.z);
    a.speed = speed;
    a.faceMode = FM_MOVE;
  }

  _pitPt(along, zOff, out) {
    const p = this._pit;
    // Staff on the raised walkway follow the rail. The garage and the
    // working lane stay put even on circuits with a wider fast lane.
    const onWalkway = zOff < -4.60 && zOff > -5.92;
    if (onWalkway) zOff += p.wallShift;
    out.x = p.bx + p.tx * along + p.fx * zOff;
    out.z = p.bz + p.tz * along + p.fz * zOff;
    out.y = onWalkway && Number.isFinite(p.walkwayY)
      ? p.walkwayY : this._ground(out.x, out.z, p.by);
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
    this._carYaw = c && Number.isFinite(c.carYaw) ? c.carYaw : NaN;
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
    if (dt > 0 && !(c && c.paused)) this._trackCars(dt);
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
    if (this._cue.strength >= 0) this._cue.radius = 0;
    // People settle: end celebratory vignettes and calm reactions
    for (let i = 0; i < MAX_VIG; i++) {
      const v = this._vigs[i];
      if (v.active && (v.type === V_SECURITY_RUN || v.type < N_AMBIENT && V_DROPS_ON_CAUTION[v.type])) this._calmDown(v);
    }
    this._settleCheers(false);
  }

  // ================================================================ cars: where they are and whom they threaten
  _buildTrackLine() {
    const tr = this._track, c = tr && tr.center;
    const n = c ? c.length : 0;
    this._tn = n;
    this._tx = new Float32Array(n); this._tz = new Float32Array(n); this._th = new Float32Array(n); this._ts = new Float32Array(n + 1);
    for (let i = 0; i < n; i++) {
      this._tx[i] = c[i][0]; this._tz[i] = c[i][2];
      this._th[i] = (tr.width?.[i] ?? 10) * 0.5;
      if (i) this._ts[i] = this._ts[i - 1] + Math.hypot(c[i][0] - c[i - 1][0], c[i][2] - c[i - 1][2]);
    }
    if (n) this._ts[n] = this._ts[n - 1] + Math.hypot(c[0][0] - c[n - 1][0], c[0][2] - c[n - 1][2]);
    this._lap = n ? this._ts[n] : 0;
  }
  /** Nearest track sample; `from` limits the search to its neighbourhood. */
  _trackIdx(x, z, from = -1) {
    const n = this._tn;
    if (!n) return -1;
    let best = -1, bd = Infinity;
    const lo = from >= 0 ? -8 : 0, hi = from >= 0 ? 8 : n - 1;
    for (let k = lo; k <= hi; k++) {
      const i = from >= 0 ? (from + k + n) % n : k;
      const dx = this._tx[i] - x, dz = this._tz[i] - z, d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = i; }
    }
    this._trackD = Math.sqrt(bd);
    return best;
  }
  /** Metres from the edge of the road at a point (negative on it); Infinity without track data. */
  _verge(x, z, from = -1) {
    const i = this._trackIdx(x, z, from);
    return i < 0 ? Infinity : this._trackD - this._th[i];
  }
  _inPitLane(x, z) {
    const p = this._pit;
    if (!p) return false;
    const along = (x - p.bx) * p.tx + (z - p.bz) * p.tz, out = (x - p.bx) * p.fx + (z - p.bz) * p.fz;
    return out > -8 && out < 0.6 && along > p.minAlong - 45 && along < p.maxAlong + 45;
  }

  _trackCars(dt) {
    const cars = this._cars;
    const me = cars[0];
    me.player = true;
    if (this._hasCar) this._followCar(me, this._carPos, this._carSpeed, dt, this._carYaw); else me.on = false;
    for (let k = 1; k < MAX_CARS; k++) cars[k].seen = false;
    const rv = this._rivals, nr = rv ? Math.min(rv.length, MAX_CARS - 1) : 0;
    for (let q = 0; q < nr; q++) {
      const r = rv[q];
      if (!r || !r.pos || !Number.isFinite(r.pos.x) || !Number.isFinite(r.pos.z)) continue;
      // The four slots are re-sorted by distance every frame, so match by position
      let best = null, bd = 3 + (r.speed || 0) * dt * 2.5, free = null;
      bd *= bd;
      for (let k = 1; k < MAX_CARS; k++) {
        const c = cars[k];
        if (c.seen) continue;
        if (!c.on) { free = free || c; continue; }
        const dx = c.x - r.pos.x, dz = c.z - r.pos.z, d = dx * dx + dz * dz;
        if (d < bd) { bd = d; best = c; }
      }
      if (!best) {
        best = free;
        for (let k = 1; k < MAX_CARS && !best; k++) if (!cars[k].seen) best = cars[k];
        if (!best) continue;
        best.on = false;
      }
      best.seen = true;
      this._followCar(best, r.pos, r.speed || 0, dt, r.yaw);
    }
    for (let k = 1; k < MAX_CARS; k++) if (!cars[k].seen) cars[k].on = false;
  }

  _followCar(c, p, speed, dt, yaw) {
    c.yaw = Number.isFinite(yaw) ? yaw : NaN; // which way it points, if the game says so
    const ivx = (p.x - c.x) / dt, ivz = (p.z - c.z) / dt;
    if (!c.on || ivx * ivx + ivz * ivz > 160 * 160) {
      c.on = true; c.fresh = 0; c.vx = c.vz = 0; c.turn = 0; c.ti = -1; c.findT = 0;
    } else {
      const k = c.fresh < 1 ? 1 : 1 - Math.exp(-18 * dt);
      const a0 = Math.atan2(c.vx, c.vz), s0 = c.vx * c.vx + c.vz * c.vz;
      c.vx += (ivx - c.vx) * k; c.vz += (ivz - c.vz) * k;
      const turn = s0 > 9 && c.fresh > 1 ? clamp(wrapPi(Math.atan2(c.vx, c.vz) - a0) / dt, -1.6, 1.6) : 0;
      c.turn += (turn - c.turn) * (1 - Math.exp(-7 * dt));
      c.fresh++;
    }
    c.x = p.x; c.y = Number.isFinite(p.y) ? p.y : 0; c.z = p.z;
    const v = Math.sqrt(c.vx * c.vx + c.vz * c.vz);
    c.speed = c.fresh > 0 ? v : 0;
    if (this._tn) {
      c.findT -= dt;
      if (c.ti >= 0) { c.ti = this._trackIdx(c.x, c.z, c.ti); if (this._trackD > 30 && c.findT <= 0) c.ti = -1; }
      if (c.ti < 0) { c.ti = this._trackIdx(c.x, c.z); c.findT = 0.3; }
      c.dir = c.vx * (this._tx[(c.ti + 1) % this._tn] - this._tx[c.ti]) + c.vz * (this._tz[(c.ti + 1) % this._tn] - this._tz[c.ti]) < 0 ? -1 : 1;
      c.off = this._trackD > this._th[c.ti] + 0.8 && !this._inPitLane(c.x, c.z);
      // distance into the lap, between samples
      const i = c.ti, j = (i + 1) % this._tn;
      const ex = this._tx[j] - this._tx[i], ez = this._tz[j] - this._tz[i], l = Math.sqrt(ex * ex + ez * ez) || 1;
      c.s = this._ts[i] + clamp(((c.x - this._tx[i]) * ex + (c.z - this._tz[i]) * ez) / l, -l, l);
    } else c.off = false;
  }

  /**
   * Seconds until car `c` reaches the circle, or Infinity. A car that can still brake or steer clear is no
   * threat: otherwise everybody on the outside of a corner would run away on every lap.
   */
  _threatFrom(c, x, z, r) {
    if (!c.on || c.fresh < 1 || c.speed < 1.2) return Infinity;
    const v = c.speed, ux = c.vx / v, uz = c.vz / v;
    const dx = x - c.x, dz = z - c.z;
    const along = dx * ux + dz * uz;
    if (along < -CAR_HALF_L - r) return Infinity;
    const gap = Math.max(0, along - r - CAR_HALF_L), t = gap / v;
    if (t > 1.7) return Infinity;
    const te = Math.max(0, along) / v;
    // side = up x forward = (uz, -ux); a positive turn (yaw rate) bends the path toward it
    const lat = dx * uz - dz * ux - 0.5 * c.turn * v * te * te;
    const need = r + CAR_HALF_W - Math.abs(lat);
    if (need <= 0) return Infinity;
    const grip = c.off ? 5 : 20, brake = c.off ? 6 : 24;
    if (gap > 0.5 && (v * v < 2 * brake * gap || need < 0.5 * grip * t * t)) return Infinity;
    return t;
  }

  /** Seconds until any car reaches a circle; which car it was stays in _hitCar. */
  _threatTo(x, z, r) {
    let best = Infinity;
    this._hitCar = null;
    for (let k = 0; k < MAX_CARS; k++) {
      const c = this._cars[k];
      if (!c.on) continue;
      const t = this._threatFrom(c, x, z, r);
      if (t < best && !this._shielded(c, x, z)) { best = t; this._hitCar = c; }
    }
    this._hitT = best;
    return best;
  }

  /** A predicted centre line alone is no reason to jump through a fence.
   * The same low section of the body tests cover for an actual strike. */
  _shielded(c, x, z) {
    return this.casualties.solids.blocksFlight(c.x, c.y + 0.1, c.z, x, c.y + 0.1, z);
  }

  /** Is somebody standing there about to be, or being, driven over at this very moment? */
  _underCar(x, y, z) {
    for (let k = 0; k < MAX_CARS; k++) {
      const c = this._cars[k];
      if (!c.on || c.speed < 1.5 || Math.abs(c.y - y) > 3) continue;
      const v = c.speed, ux = c.vx / v, uz = c.vz / v, dx = x - c.x, dz = z - c.z;
      const along = dx * ux + dz * uz;
      if (along > -CAR_HALF_L && along < CAR_HALF_L + v * 0.035 && Math.abs(dx * uz - dz * ux) < CAR_HALF_W + 0.1 && !this._shielded(c, x, z)) return c;
    }
    return null;
  }

  // ---------------------------------------------------------------- the hurt and their helpers
  /** From here on casualties.js moves this person (1 hurt, 2 helping); whoever borrowed them has lost them. */
  _take(a, how) {
    for (let k = 0; k < MAX_ACTORS; k++) { // a child on their shoulders is set down first
      const o = this._actors[k];
      if (o.active && o.attachTo === a.i) this._dismount(o);
    }
    if (a.attachTo >= 0) this._dismount(a);
    if (a.vig >= 0) { const v = this._vigs[a.vig]; if (v.active) this._detachFromVig(a, v); else a.vig = -1; }
    if (a.pair >= 0) { this._actors[a.pair].pair = -1; a.pair = -1; }
    if (a.cast) { a.cast = false; a.gen = (a.gen % 0x3fffff) + 1; a.group = 0; }
    if (a.propR >= 0) this._dropLoose(a);
    if (a.propR >= 0 && this._props[a.propR].kind !== P_KIT) this._freeProp(this._props[a.propR]);
    if (a.propL >= 0) this._freeProp(this._props[a.propL]);
    for (let k = 0; k < this._props.length; k++) { const p = this._props[k]; if (p.active && p.owner === a.i && (p.kind === P_CAMERA || p.kind === P_PHONE || p.kind === P_LAPTOP)) this._freeProp(p); }
    this._handProp(a, null, true);
    this._leaveAnchor(a);
    a.fixation = null;
    a.taken = how; a.busy = true; a.shown = true; a.own = false; a.slow = false;
    a.dodge = 0; a.panicStage = 0; a.reply = 0; a.react = 0; a.reactT = 0; a.solemn = 0; a.lift = 0;
    a.f_fall = a.f_ground = a.f_delay = 0; a.gazeT = 0; a.passOn = false; a.aside = 0;
    a.leaving = a.exiting = a.moving = false; a.pathN = a.pathI = 0; a.waveLift = 0;
    a.lookMode = L_NONE; a.faceMode = FM_YAW; a.faceYaw = a.yaw;
  }
  /** They are their own master again: they stand about for a while and go home. */
  _giveBack(a, now = false) {
    if (!a.active || !a.taken) return;
    a.fixation = null;
    a.taken = 0; a.own = false; a.spin = 0; a.moving = false;
    this._handProp(a, null, true); this._handProp(a, null, false);
    if (now) { this._freeActor(a); return; }
    this._setAct(a, A_IDLE);
    this._dismiss(a);
    a.leaveWait = 20 + a.seed * 30;
  }
  /** Back to whoever had borrowed them with castClaim(): the new handle, or -1. */
  _recast(a) {
    if (!a || !a.active) return -1;
    this._handProp(a, null, true); this._handProp(a, null, false);
    a.fixation = null;
    a.taken = 0; a.own = false; a.spin = 0; a.lift = 0; a.moving = false; a.vig = -1; a.leaving = false;
    a.cast = true; a.busy = true; a.shown = true; a.gen = (a.gen % 0x3fffff) + 1;
    this._setAct(a, A_IDLE);
    return a.gen * 256 + a.i;
  }
  /** Somebody new for casualties.js: a bystander or one of the services. */
  _care(role, x, y, z, yaw, seed, variant = -1) {
    const a = this._idle(CARE0, MAX_ACTORS), r = CAST_ROLE[role] ?? R_FAN;
    if (!a) return null;
    const rs = this._rs; // the rest of the show does not change because of them
    this._rs = (this._seed0 ^ Math.imul(seed | 0, 0x9E3779B1)) >>> 0;
    this._variant = variant; this._noHelmet = r === R_MEDIC;
    this._enter(a, r, x, y, z, yaw, null);
    this._rs = rs; this._variant = -1; this._noHelmet = false;
    return a;
  }
  /** The number of the overalls nearest to a colour; numbers below 8 are taken as they are. */
  teamLike(hex) {
    if (!(hex > 7)) return hex | 0;
    let best = 0, d = 1e9;
    for (let k = 0; k < TEAMS.length; k++) { const c = TEAMS[k], r = (hex >> 16 & 255) - (c >> 16 & 255), g = (hex >> 8 & 255) - (c >> 8 & 255), b = (hex & 255) - (c & 255), q = r * r * 0.7 + g * g + b * b * 0.8; if (q < d) { d = q; best = k; } }
    return best;
  }
  /** What casualties.js asks for by name, to keep the numbers in here. */
  isChild(a) { return a.role === R_KID; }
  isCrew(a) { return isRescueRole(a.role); }
  /** Who is with somebody at this place: 0 nobody, 1 a marshal, 2 a medic. Only those who have arrived count. */
  careNear(x, z, r = 2.9) {
    let best = 0;
    for (const o of this._actors) {
      if (!o.active || o.moving || !isRescueRole(o.role) || o.role === R_DRIVER) continue;
      const dx = o.x - x, dz = o.z - z; if (dx * dx + dz * dz > r * r) continue;
      if (o.role === R_MEDIC) return 2;
      best = 1;
    }
    return best;
  }
  isStaff(a) { return a.role === R_VENDOR || a.role === R_SECURITY; }
  /** A bad accident with people in it: silence all round, nobody films, and everybody within reach has seen it. */
  _somebodyHurt(x, y, z, dead) {
    const inc = this._inc, far = (inc.x - x) * (inc.x - x) + (inc.z - z) * (inc.z - z) > 60 * 60, was = inc.hurt;
    if (!inc.on || far && !was) this._openIncident(3, x, y, z, false);
    inc.hurt = Math.max(was, dead ? 2 : 1); inc.grade = 3; inc.ok = false;
    this._clapT = 0;
    this._shock = Math.max(this._shock, 1.1);
    if (!was) {
      this._signal(x, y, z, 260, 12, -1.15);
      this._stopFun(x, z, 160);
    }
    this._settleCheers(true);
    if (was < inc.hurt) { this._hurtNews.pos = inc; this._hurtNews.dead = dead; this.relay?.notify("somebody_hurt", this._hurtNews); }
  }
  _settleCheers(quiet) {
    for (let i = 0; i < MAX_ACTORS; i++) {
      const a = this._actors[i];
      if (!a.active || a.taken || a.cast) continue;
      if (quiet || a.replyLook !== L_POINT) a.reply = 0;
      if (a.react === A_PHONE || quiet && a.react === A_POINT || a.react === A_CLAP || a.react === A_CHEER || a.react === A_SIT_CHEER || a.react === A_THUMBS_UP || a.react === A_JOY || a.react === A_JUMP || a.react === A_FIST || a.react === A_DANCE || a.react === A_WAVE || a.react === A_RELIEF) {
        a.react = 0; a.reactT = 0; a.solemn = 0; this._handProp(a, null, true);
      }
    }
  }
  /** A driver is badly hurt: the same silence as for somebody in the crowd, from the wreck outward. May be called every frame. */
  keepQuiet(on, x, z) {
    const q = this._quiet, inc = this._inc;
    if (!on || q.on) { q.on = on && q.on; return; }
    if (!inc.on && !Number.isFinite(x + z)) return;
    q.on = true; q.t = 0; q.x = inc.on ? inc.x : x; q.z = inc.on ? inc.z : z;
    this._clapT = 0;
    if (this._cue.strength >= 0) this._cue.radius = 0;
    this._settleCheers(true);
    this._stopFun(q.x, q.z, 160);
  }
  /** Everybody has been looked after and has left: the evening goes on, quietly. Not after a death. */
  _hurtOver() {
    const inc = this._inc;
    if (inc.hurt !== 1) return;
    inc.hurt = 0; inc.hurtT = 0;
    if (inc.on) { inc.ok = true; inc.okT = 0; inc.clap = 0; }
    this.relay?.notify("hurt_over", null);
  }
  /** Children near a bad sight are led away by the nearest grown-up. */
  _leadChildrenAway(x, y, z, r) {
    let any = false;
    for (let i = 0; i < MAX_ACTORS; i++) {
      const k = this._actors[i];
      if (!k.active || k.role !== R_KID || k.taken || k.panicStage || k.dodge) continue;
      const dx = k.x - x, dz = k.z - z, d = Math.sqrt(dx * dx + dz * dz);
      if (d > r) continue;
      any = true;
      this._scare(k, x, y, z, 6);
      let best = null, bd = 36;
      for (let j = 0; j < MAX_ACTORS; j++) {
        const a = this._actors[j];
        if (!a.active || a.taken || a.role === R_KID || a.dodge || a.cast !== k.cast || isRescueRole(a.role) || a.stand !== k.stand) continue;
        const e = (a.x - k.x) * (a.x - k.x) + (a.z - k.z) * (a.z - k.z);
        if (e < bd) { bd = e; best = a; }
      }
      if (best && !best.panicStage) this._scare(best, x, y, z, 6);
    }
    if (any) this._pairUp();
  }
  /** Lay one of the shared things on the ground or carry it: position, heading, pitch, roll, and how far it is drawn out along its length. */
  _placeKit(gi, x, y, z, yaw, pitch, roll, long = 1, wide = 1) {
    const p = this._props[gi];
    if (!p || !p.active) return;
    p.x = x; p.y = y; p.z = z; p.sim = 9;
    this._euler.set(pitch, yaw, roll, "YXZ");
    this._m4.makeRotationFromEuler(this._euler); this._euler.order = "XYZ";
    const e = this._m4.elements, arr = this._propArr[p.kind], o = p.idx * 16;
    arr[o] = e[0] * wide; arr[o + 1] = e[1] * wide; arr[o + 2] = e[2] * wide; arr[o + 3] = 0;
    arr[o + 4] = e[4]; arr[o + 5] = e[5]; arr[o + 6] = e[6]; arr[o + 7] = 0;
    arr[o + 8] = e[8] * long; arr[o + 9] = e[9] * long; arr[o + 10] = e[10] * long; arr[o + 11] = 0;
    arr[o + 12] = x; arr[o + 13] = y; arr[o + 14] = z; arr[o + 15] = 1;
    p.zeroed = false;
    this._propMesh[p.kind].instanceMatrix.needsUpdate = true;
  }

  // ---------------------------------------------------------------- jumping clear
  /** 1 leap, 2 run on, 3 stand and stare. Runs for everybody, borrowed or not, whatever they were doing. */
  _dodgeStep(a, dt) {
    if (a.dodge) a.dodgeT += dt;
    const t = this._threatTo(a.x, a.z, 0.45);
    if (t < (this._rooted(a) ? 0.2 : a.role === R_KID ? 1.6 : this._late(a) ? 0.5 + a.seed * 0.3 : 0.95 + a.seed * 0.4) && (!a.dodge || a.dodge === 3 || (a.dodgeT > 0.3 && !a.moving)) && Math.abs(this._hitCar.y - a.y) < 7) {
      this._jumpClear(a, this._hitCar, t);
      return;
    }
    if (a.dodge === 1 && a.dodgeT > 0.34) a.dodge = 2;
    else if (a.dodge === 2 && !a.moving) {
      a.dodge = 3; a.dodgeT = 0;
      this._look(a, L_CAR);
      a.faceMode = FM_LOOK;
    } else if (a.dodge === 3 && a.dodgeT > (a.cast ? 0.9 + a.seed * 0.8 : 1.6 + a.seed * 1.4)) {
      a.dodge = 0;
      if (a.cast || a.railWait) { a.lookMode = L_NONE; a.faceMode = FM_YAW; a.faceYaw = a.yaw; }
      else { this._setAct(a, a.seed < 0.5 ? A_HANDS_HEAD : A_IDLE); this._dismiss(a); a.leaveWait = 6 + a.seed * 8; }
    }
  }

  /** One in twelve sees it too late or cannot move. Never a child, and never if injuries are not shown. */
  _rooted(a) { return a.slow || a.seed * 53.7 % 1 < 0.08 && a.role !== R_KID && a.stand < 0 && this._hitCar !== null && this._hitCar.speed > 14 && this.casualties.shown && !this.casualties.replaying; }
  /** Every second one sees it too late to run: they throw themselves aside. */
  _late(a) { return a.seed * 29.3 % 1 < 0.5 && a.stand < 0 && !a.cast && !a.inPit && !a.taken && a.pair < 0 && a.attachTo < 0 && a.role !== R_KID && this.casualties.canDive; }
  _jumpClear(a, c, t) {
    const v = c.speed || 1, ux = c.vx / v, uz = c.vz / v;
    const te = Math.max(0, (a.x - c.x) * ux + (a.z - c.z) * uz) / v;
    const lat = (a.x - c.x) * uz - (a.z - c.z) * ux - 0.5 * c.turn * v * te * te;
    let side = Math.abs(lat) < 0.2 ? (a.seed < 0.5 ? -1 : 1) : Math.sign(lat);
    const far = CAR_HALF_W + 0.45 - Math.abs(lat) + 1.9 + a.seed * 1.8;
    if (!a.dodge) this._stats.jumpedClear++;
    a.dodge = 1; a.dodgeT = 0;
    a.lift = 0;
    a.panicStage = 0; a.reply = 0;
    a.startle = 0; a.f_evacStop = NaN;
    if (!a.cast) {
      if (a.vig >= 0) { const o = this._vigs[a.vig]; if (o.active && !this._holdRail(a, o)) this._detachFromVig(a, o); }
      a.busy = true; a.react = 0; a.reactT = 0; a.leaving = false;
    }
    a.f_ground = 0; a.f_delay = 0;
    // The trackside lens is carried in both hands. A photographer
    // at the pit rail has a separate strap and no fitted lens here.
    const camera = a.camera;
    if (camera?.active && camera.owner === a.i) {
      if (camera.zeroed) this._freeProp(camera);
      else {
        this._releaseProp(camera.gi, 2, 0, .6, 0);
        camera.floorY = a.y + .05;
      }
    }
    if (a.propR >= 0 && !this._releaseReturnBall(a)) this._dropLoose(a);
    const p = this._v3;
    if (a.stand >= 0) {
      // Along the row: there is nowhere else to go between the seats
      const st = this._stands[a.stand];
      const along = this._standAlong(a.stand, a.x, a.z);
      const d = uz * st.rx - ux * st.rz; // row direction across the car's path
      let dir = Math.abs(d) < 0.15 ? (a.seed < 0.5 ? -1 : 1) : Math.sign(d) * side;
      const run = far / Math.max(0.45, Math.abs(d));
      if (Math.abs(along + dir * run) > st.L * 0.5 - 0.6 && Math.abs(along - dir * run) < Math.abs(along + dir * run)) dir = -dir;
      const to = clamp(along + dir * run, -st.L * 0.5 + 0.6, st.L * 0.5 - 0.6) - along;
      this._moveTo(a, a.x + st.rx * to, a.y, a.z + st.rz * to, clamp(Math.abs(to) / Math.max(0.15, t - 0.05), 4.6, 8.5));
    } else if (a.inPit && this._pit) {
      const along = (a.x - this._pit.bx) * this._pit.tx + (a.z - this._pit.bz) * this._pit.tz;
      if (a.railSlot >= 0) {
        // No passing on the narrow deck. Take one step away from
        // the lane and get low, keeping the next person's place free.
        this._pitPt(along, -5.54, p);
        this._moveTo(a, p.x, p.y, p.z, 1.65);
        a.faceMode = FM_YAW; a.faceYaw = a.yaw;
        a.lookMode = L_NONE;
        return;
      }
      this._pitPt(along + side * 0.8, 2.4, p);
      this._moveTo(a, p.x, p.y, p.z, 6.2);
    } else {
      // Square to the car's path, but not onto the road if the other side will do
      const away = this._verge(a.x + uz * side * far, a.z - ux * side * far);
      if (away < 0.5 && Math.abs(lat) < 0.8 && this._verge(a.x - uz * side * far, a.z + ux * side * far) > 1.5) side = -side;
      const run = side === Math.sign(lat) || Math.abs(lat) < 0.2 ? far : far + 2 * Math.abs(lat);
      if (t < 0.85 && !this._rooted(a) && this._late(a) && this.casualties.dive(a, uz * side, -ux * side, clamp((run - 0.9 - a.seed * 1.8) / Math.max(0.3, t), 3.4, 5.4))) return;
      const x = a.x + uz * side * run, z = a.z - ux * side * run;
      this._moveTo(a, x, this._floor(a, x, z), z, this._rooted(a) ? 3.2 : clamp(run / Math.max(0.15, t - 0.05), 4.6, 8.5));
    }
    a.faceMode = FM_MOVE;
    a.lookMode = L_NONE;
  }

  /** Cups, trays and laptops fly; tools stay in the fist. */
  _releaseReturnBall(a) {
    const ball = a.role === R_SECURITY && a.vergeTurn && a.propR >= 0 ? this._props[a.propR] : null;
    if (ball?.kind === P_BALL && ball.active && ball.owner === a.i) {
      if (ball.zeroed) this._freeProp(ball);
      else {
        // Leave the ball behind when startled. The last drawn frame owns
        // the stripe orientation. Bound the throw after a skipped pose.
        const k = Math.min(1, 2.4 / (Math.hypot(ball.vx, ball.vz) || 1));
        this._releaseProp(ball.gi, LOOSE_BALL, k * ball.vx, clamp(ball.vy, -.7, 2), k * ball.vz);
        this._m4.fromArray(this._propArr[P_BALL], ball.idx * 16);
        this._euler.setFromRotationMatrix(this._m4, "XYZ");
        ball.rx = this._euler.x; ball.ry = this._euler.y; ball.rz = this._euler.z;
        ball.floorY = a.y;
      }
      return true;
    }
    return false;
  }

  _dropLoose(a) {
    const q = this._props[a.propR];
    if (q.kind !== P_CUP && q.kind !== P_SNACK && q.kind !== P_TRAY && q.kind !== P_LAPTOP && !(q.kind === P_KIT && (q.sub === T_MAP || q.sub === T_BOOK || q.sub === T_FRISBEE))) return;
    this._releaseProp(a.propR, 2, Math.sin(a.yaw) * 0.8, 1.1, Math.cos(a.yaw) * 0.8);
    q.floorY = a.y + 0.02;
  }

  /** Height of the ground under a foot of theirs. On stairs it rises along their way; whoever is held above the ground keeps that height. */
  _underFoot(a, x, z) {
    if (a.stand >= 0 || Number.isFinite(a.deck)) return a.moving && a.moveLen > 0.03 ? a.y + clamp((a.ty - a.sy) / a.moveLen, -1, 1) * ((x - a.x) * (a.tx - a.sx) + (z - a.z) * (a.tz - a.sz)) / a.moveLen : a.y;
    const here = this._ground(a.x, a.z, a.y), there = this._ground(x, z, here), off = a.y - here;
    return Math.abs(there - here) < 0.6 ? there + off : a.y; // a wall or a ditch beside them is nothing to stand on
  }

  /** Height of whatever this person walks on. */
  _floor(a, x, z) {
    return Number.isFinite(a.deck) ? a.deck : this._ground(x, z, a.y - a.yOff) + a.yOff;
  }

  // ================================================================ people for other modules
  // Handles are small integers with a generation counter: after a release, a reset or a recycled slot the old
  // handle finds nobody and every call with it does nothing. Nobody borrowed is ever given orders from here,
  // except that they jump clear of a car (castScared) and people of the camp pool run from a disaster beside them.
  _castOf(h) {
    if (!(h > 255)) return null;
    const a = this._actors[h & 255];
    return a && a.active && a.cast && a.gen === h >>> 8 ? a : null;
  }

  /**
   * Borrow somebody. `y` is the floor they stand on: near the ground they follow the terrain when they walk,
   * well above it (a roof deck, a lorry bed) they stay at that height; NaN means the ground.
   * opts: seed, scale, group, helmet (false for none), variant (FIRE 1 = red suit, DRIVER = team colour 0..7).
   */
  castClaim(role, x, y, z, yaw = 0, opts = null) {
    if (!this._enabled) return -1;
    const r = CAST_ROLE[role];
    if (r === undefined || !Number.isFinite(x) || !Number.isFinite(z)) return -1;
    const lo = isRescueRole(r) ? MAX_CROWD : MAX_CROWD + MAX_RESCUE, hi = isRescueRole(r) ? MAX_CROWD + MAX_RESCUE : CARE0;
    const a = this._idle(lo, hi);
    if (!a) return -1;
    const g = this._ground(x, z, y), fy = Number.isFinite(y) ? y : g;
    if (!Number.isFinite(fy)) return -1;
    // Their looks come from their own seed, so the rest of the show does not change when somebody is borrowed
    const rs = this._rs, sd = opts && Number.isFinite(opts.seed) ? opts.seed : ++this._castSeed * 7919;
    this._rs = (this._seed0 ^ Math.imul(sd | 0, 0x9E3779B1)) >>> 0;
    this._variant = opts && Number.isFinite(opts.variant) ? opts.variant | 0 : -1;
    this._noHelmet = !!opts && opts.helmet === false;
    this._enter(a, r, x, fy, z, Number.isFinite(yaw) ? yaw : 0, null);
    this._rs = rs;
    this._variant = -1; this._noHelmet = false;
    if (fy - g > DECK_H) a.deck = fy; else a.yOff = Number.isFinite(g) ? fy - g : 0;
    if (opts && opts.scale > 0.3 && opts.scale < 1.4) a.scale = opts.scale;
    a.group = opts && Number.isFinite(opts.group) ? opts.group | 0 : 0;
    a.cast = true;
    a.busy = true;
    if (lo > MAX_CROWD) this.externalCamps = true;
    return a.gen * 256 + a.i;
  }

  /** Hand somebody back: `now` removes them at once, otherwise they stay until nobody is looking. */
  castRelease(h, now = false) {
    const a = this._castOf(h);
    if (!a) return false;
    if (now) { this._freeActor(a); return true; }
    a.cast = a.set = false; a.roll = 0;
    a.gen = (a.gen % 0x3fffff) + 1;
    a.own = false; a.exact = false; a.shown = true;
    this._dismiss(a);
    return true;
  }
  castReleaseGroup(group, now = false) {
    if (!this._enabled) return;
    for (let i = MAX_CROWD; i < MAX_ACTORS; i++) {
      const a = this._actors[i];
      if (a.active && a.cast && a.group === group) this.castRelease(a.gen * 256 + a.i, now);
    }
  }
  castCount(group) {
    let n = 0;
    if (this._enabled) for (let i = MAX_CROWD; i < MAX_ACTORS; i++) if (this._actors[i].active && this._actors[i].cast && this._actors[i].group === group) n++;
    return n;
  }

  /** Walk to (x, z); further calls queue up to 8 more points. They turn the way they walk unless told otherwise. */
  castWalk(h, x, z, speed = 1.3) {
    const a = this._castOf(h);
    if (!a || !Number.isFinite(x) || !Number.isFinite(z)) return false;
    if (a.dodge || a.panicStage || a.taken) return false;
    a.speed = clamp(Number.isFinite(speed) ? speed : 1.3, 0.2, 7);
    a.faceMode = FM_MOVE;
    this._queue(a, x, this._floor(a, x, z), z);
    return true;
  }
  /**
   * Somebody on a seat or a step: exactly here, feet at height y, facing yaw, tipped to the side by roll, until castPlace(h, null) lets them go again.
   * Meanwhile they neither walk nor turn nor jump away by themselves.
   */
  castPlace(h, x, y, z, yaw, roll = 0, contacts = null) {
    const a = this._castOf(h);
    if (!a || a.dodge || a.panicStage || a.taken) return false;
    a.moving = false; a.pathN = 0; a.pathI = 0; a.deck = NaN; a.yOff = 0; a.set = x !== null; a.roll = a.set ? roll : 0;
    if (a.set && contacts) a.tread.contacts.set(contacts);
    else a.tread.contacts.fill(0);
    if (!a.set) { a.y = this._floor(a, a.x, a.z); return true; }
    a.x = x; a.y = y; a.z = z; a.yaw = a.faceYaw = yaw; a.faceMode = FM_YAW; a.lift = 0;
    return true;
  }
  castStop(h) {
    const a = this._castOf(h);
    if (!a || a.dodge || a.panicStage || a.taken) return;
    a.moving = false; a.pathN = 0; a.pathI = 0;
  }
  castFace(h, x, z) {
    const a = this._castOf(h);
    if (!a || a.dodge || a.panicStage || a.taken || !Number.isFinite(x) || !Number.isFinite(z)) return;
    a.faceMode = FM_YAW; a.faceYaw = Math.atan2(x - a.x, z - a.z);
  }
  castYaw(h, yaw) {
    const a = this._castOf(h);
    if (!a || a.dodge || a.panicStage || a.taken || !Number.isFinite(yaw)) return;
    a.faceMode = FM_YAW; a.faceYaw = yaw;
  }
  /** Start one of CAST_ACT; whatever it needs in hand (flag, broom, screen, cutter, extinguisher, phone) comes with it. */
  castAct(h, act) {
    const a = this._castOf(h), id = typeof act === "string" ? CAST_ACT[act] : undefined;
    if (!a || id === undefined || a.taken) return false;
    a.own = false; a.kitGrip = null;
    this._setAct(a, id);
    this._handProp(a, actProp(id), true);
    return true;
  }
  /**
   * Drive the 20 pose channels directly (order: SB SR SY HP HY LR LA LE RR RA RE HL KL HR KR BOB RP HA LT RT).
   * Each eases to its new value within about blendSec; 0 sets it at once. While they walk, the legs belong to
   * the walk. null returns to the last castAct.
   */
  castPose(h, channels, blendSec = 0.25, kitGrip = null) {
    const a = this._castOf(h);
    if (!a || a.taken) return false;
    a.kitGrip = kitGrip;
    if (!channels) { a.own = false; return true; }
    for (let k = 0; k < NPOSE; k++) { const v = channels[k]; a.ownPose[k] = Number.isFinite(v) ? v : 0; }
    a.ownRate = blendSec > 0.01 ? 3 / blendSec : 1e4;
    a.own = true;
    return true;
  }
  /** 0 nothing, 1 the point (x, y, z), 2 the nearest car. */
  castLook(h, mode, x = 0, y = 0, z = 0) {
    const a = this._castOf(h);
    if (!a || a.dodge || a.panicStage || a.taken) return false;
    if (mode === 1 && !(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) return false;
    this._look(a, mode === 1 ? L_POINT : mode === 2 ? L_CAR : L_NONE, x, y, z);
    return true;
  }
  /** A nearby voice can come from an actual marshal, including the
   * medical scene cast. Poses behind the camera can be several steps old. */
  nearestMarshal(x, z, radius, out) {
    if (!(radius > 0) || !this._enabled) return false;
    let best = radius * radius, found = null;
    for (const a of this._actors) {
      if (!a.active || a.role !== R_MARSHAL || !a.shown || a.ghost || a.taken === 1 || a.panicStage || a.dodge || a.set) continue;
      const d = (a.x - x) ** 2 + (a.z - z) ** 2;
      if (d <= best) { found = a; best = d; }
    }
    if (!found) return false;
    const a = found;
    const here = a.posed && !a.zeroed && (a.nx - a.x) ** 2 + (a.nz - a.z) ** 2 < 0.8;
    out.x = here ? a.nx : a.x;
    out.y = here ? a.ny + 0.12 * a.scale : a.y + 1.52 * a.scale;
    out.z = here ? a.nz : a.z;
    return true;
  }
  /** Let the watch-the-race rule turn this person's head: `share` of the passing cars, 0 to stop. */
  castWatch(h, share) {
    const a = this._castOf(h);
    if (a) a.watch = clamp(Number.isFinite(share) ? share : 0, 0, 1);
  }
  /** Put one of CAST_PROP in their hands for good, or take it away with null. */
  castProp(h, name) {
    const a = this._castOf(h);
    if (!a || a.taken) return false;
    return this._handProp(a, name ? CAST_PROP[name] || null : null, false);
  }

  /** Leave a case at the medic's feet. Its row in the instance
   * buffer stays live when the hand and then the actor move away. */
  castPut(h, x, y, z, yaw) {
    const a = this._castOf(h), p = a && this._props[a.propR];
    if (!a || a.taken || !p?.active || p.owner !== a.i || p.kind !== P_KIT || p.sub !== T_BAG ||
        !Number.isFinite(x + y + z + yaw)) return -1;
    this._releaseProp(p.gi, ROADSIDE, 0, 0, 0);
    p.x = x; p.y = y + .405; p.z = z;
    p.ry = yaw - Math.PI / 2; p.rx = 0; p.carrier = h;
    p.placed = true;
    this._writePlaced(p, this._propArr[p.kind], p.idx * 16);
    return p.gi;
  }

  /** Only the actual item on the ground can be picked up. */
  castTake(h, gi) {
    const a = this._castOf(h), p = this._props[gi];
    if (!a || a.taken || a.propR >= 0 || !p?.active || p.sim !== ROADSIDE || p.carrier !== h) return false;
    p.placed = false;
    p.pickedUp = this._time;
    this._attachProp(gi, a.i, AT_HAND_R);
    return true;
  }

  castClear(gi, h) {
    const p = this._props[gi];
    if (p?.active && p.sim === ROADSIDE && p.carrier === h) this._freeProp(p);
  }

  /** Rotate the handle lengthwise on a narrow approach, then line it
   * up with the open door. The grip buffer is free until handoff. */
  castBagYaw(h, offset, target = 0, aim = 0) {
    const a = this._castOf(h), p = a && this._props[a.propR];
    if (p?.kind !== P_KIT || p.sub !== T_BAG) return;
    p.pickedUp = -Infinity;
    p.grasp[0] = offset; p.grasp[1] = target; p.grasp[2] = aim;
  }

  /** Keep this instance. Save the glove's last transform relative to
   * the open door before releasing ownership to the vehicle. */
  castStowBag(h, vehicle, door) {
    const a = this._castOf(h);
    if (!a || a.propR < 0) return false;
    const p = this._props[a.propR];
    if (!p.active || p.owner !== a.i || p.kind !== P_KIT || p.sub !== T_BAG) return false;
    const pose = p.grasp, side = door & 1 ? -1 : 1;
    if (p.zeroed) {
      this._m4.makeRotationY(side * Math.PI / 2).setPosition(side * HOOK_X, HOOK_Y, HOOK_Z);
    } else {
      this._grip.fromArray(this._propArr[P_KIT], p.idx * 16);
      this._m4.copy(vehicle.bones[5 + door].matrixWorld).invert().multiply(this._grip);
    }
    this._m4.toArray(pose);
    pose[16] = side; pose[17] = vehicle.trip;
    p.cab = vehicle;
    this._releaseProp(p.gi, CAB_BAG, 0, 0, 0);
    return true;
  }

  /** Vehicles move after the crowd. Apply the new door transform to both
   * representations before drawing, including the detailed crew mesh. */
  castRideBags(vehicle) {
    const arr = this._propArr[P_KIT];
    for (const p of this._propSlots[P_KIT]) if (p.cab === vehicle) {
      this._cabBag(p, arr, p.idx * 16);
      if (p.active) this.figures?.moveThing?.(p, arr, p.idx * 16);
    }
  }

  _cabBag(p, arr, o) {
    const v = p.cab, pose = p.grasp;
    if (v.trip !== pose[17]) { this._freeProp(p); return; }
    // The handle settles onto the stop, then follows the door as it shuts.
    const side = pose[16], u = smooth01(p.t / .34), start = Math.atan2(pose[8], pose[10]);
    const yaw = start + wrapPi(side * Math.PI / 2 - start) * u;
    this._grip.makeRotationY(yaw).setPosition(mix(pose[12], side * HOOK_X, u), mix(pose[13], HOOK_Y, u), mix(pose[14], HOOK_Z, u));
    this._m4.multiplyMatrices(v.bones[side > 0 ? 5 : 6].matrixWorld, this._grip).toArray(arr, o);
    p.x = arr[o + 12]; p.y = arr[o + 13]; p.z = arr[o + 14]; p.zeroed = false;
  }

  /** Take a helmet off (false) or put it back on. */
  castHelmet(h, on) {
    const a = this._castOf(h);
    if (!a) return;
    if (!on) { if (a.helmProp >= 0) this._freeProp(this._props[a.helmProp]); } else if (a.helmProp < 0) this._giveHelmet(a);
  }
  /** How they hold their hands while castPose() moves them: two names of HANDS in crew-figures.js, or null. */
  castHands(h, left = null, right = left) {
    const a = this._castOf(h);
    if (a) a.hands = left || right ? [left, right] : null;
  }
  /** Vehicle side plane for the last step and turn before climbing aboard. */
  castSill(h, vehicle, door) {
    const g = this._castOf(h)?.tread;
    if (!g) return;
    if (!vehicle) { g.sill = null; return; }
    const side = door & 1 ? -1 : 1;
    g.sillX = side * Math.cos(vehicle.yaw);
    g.sillZ = -side * Math.sin(vehicle.yaw);
    g.sill = vehicle.x * g.sillX + vehicle.z * g.sillZ + vehicle.spec.W / 2;
  }
  /** Their hands rest on something (a car, somebody hurt): nothing below them may sway. `load`: 0 to 1, how heavy what they carry is. */
  castBrace(h, on, load = 0, plant = true) {
    const a = this._castOf(h);
    if (a) { a.brace = !!on; a.plant = plant; a.tread.load = load; }
  }
  /** Somebody or something stands within arm's reach: the closer, the less they move about while they stand there. 0: free, 1: right beside them. */
  castCalm(h, much) { const a = this._castOf(h); if (a) a.calm += (clamp(much, 0, 1) - a.calm) * 0.12; }
  /** How many people who only watch are near this place, and whether a stand is. */
  castFolk(x, z, r) {
    let n = 0;
    for (let i = 0; i < MAX_CROWD; i++) { const a = this._actors[i]; if (a.active && (a.x - x) ** 2 + (a.z - z) ** 2 < r * r) n++; }
    for (const s of this._stands) if (Math.hypot((x - s.ox) * s.rx + (z - s.oz) * s.rz) < s.L / 2 + r && Math.abs((x - s.ox) * s.fx + (z - s.oz) * s.fz) < r) n += 9;
    return n;
  }
  /** Still on the way up from their knees: 1 all the way down, 0 upright. */
  castLow(h) { const a = this._castOf(h); return a && a.posed ? a.tread.low : 0; }
  /** Where they are in their stride, for arms that somebody else moves: the sine is the way the left leg swings, forwards above 0. */
  castStride(h) { const a = this._castOf(h); return a ? a.gait : 0; }
  /** A picture begins with somebody on his way already, `vx`, `vz` metres a second: his feet have walked up to here before anybody sees them.
   *  Four seconds: after a start out of nothing it takes the stride nearly three to become even. */
  _runIn(a, vx, vz) {
    const G = a.tread, P = this._upright ??= new Float32Array(NPOSE), dt = 1 / 30; G.reset(); this._treadOf = a;
    P[HL] = P[HR] = 0.03; P[KL] = P[KR] = 0.06; const hips = HIP_H + THIGH * Math.cos(0.03) + SHIN * Math.cos(-0.03); // the hips go by a standing man, as in _pose()
    for (let k = 119; k >= 0; k--) { G.clock(a.x - vx * k * dt, a.z - vz * k * dt, a.yaw, a.scale, dt); G.home(P, HL, KL, HR, KR, HA, BOB); G.solve(a.y, hips, this._tread); }
  }
  /** How this person's arms swing at this moment (human-gait.js), or null; good until somebody else asks. */
  castSwing(h) {
    const a = this._castOf(h); if (!a) return null;
    const O = carry(this._asked, a.seed, a.tread.ph, a.tread.run, a.tread.v / Math.sqrt(a.scale));
    if (isCrew(a.role)) for (let c = 5; c < 13; c++) O[c] *= a.elbows;
    return O;
  }
  /** How well they walk: 0 like everybody, up to 1 with one leg dragged (right: that one). */
  castLimp(h, much, right = false) { const a = this._castOf(h); if (a) { a.tread.limp = clamp(much, 0, 1); a.tread.bad = right ? 1 : 0; } }
  /** World frame of a hand: unit x, y, z axes (the forearm runs along -y, thumb side +z), then the position. */
  castHand(h, side, out) { return this._castFrame(h, side === "L" ? F_HANDL : F_HANDR, out); }
  castHead(h, out) { return this._castFrame(h, F_HEAD, out); }
  _castFrame(h, o, out) {
    const a = this._castOf(h);
    if (!a || !a.posed || a.zeroed) return false;
    const inv = 1 / a.scale;
    for (let k = 0; k < 9; k++) out[k] = a.fr[o + k] * inv;
    out[9] = a.fr[o + 9]; out[10] = a.fr[o + 10]; out[11] = a.fr[o + 11];
    return true;
  }
  /** Where an extinguisher held for SPRAY lets go of its powder, and which way (toward the look point). */
  castNozzle(h, pos, dir) {
    const a = this._castOf(h);
    if (!a || !a.posed || a.zeroed) return false;
    this._aimNozzle(a, a.lookMode === L_POINT ? a.lookX : a.x + Math.sin(a.yaw) * 3, a.lookMode === L_POINT ? a.lookY : a.y + 0.3, a.lookMode === L_POINT ? a.lookZ : a.z + Math.cos(a.yaw) * 3, a.time, a.i);
    pos.copy(a.nozzle); dir.copy(a.sprayDir);
    return true;
  }
  castPos(h, out) {
    const a = this._castOf(h);
    if (!a) return false;
    out.set(a.x, a.y, a.z);
    return true;
  }
  /** Still walking. */
  castBusy(h) { const a = this._castOf(h); return !!a && (a.moving || a.pathI < a.pathN); }
  /** Jumping clear of a car or running from a disaster; they obey again, wherever they ended up, once this is false. */
  castScared(h) { const a = this._castOf(h); return !!a && (a.dodge > 0 || a.panicStage > 0 || a.taken > 0); }
  /** Is a passing car holding their eyes at this moment (castWatch)? */
  castWatching(h) { const a = this._castOf(h); return !!a && a.gazeT > 0 && a.gazeWait <= 0 && !!a.gazeCar; }
  castDraw(h, visible) { const a = this._castOf(h); if (a) a.shown = !!visible; }

  // ---------------------------------------------------------------- making way in the GPU crowds
  /** Everywhere people stand or sit, as flat oriented boxes: frame, half length, near and far edge. */
  _buildZones() {
    const ud = this._amb?.userData || {}, lay = this._layout || {}, list = this._zones = [];
    const add = (b, rx, rz, fx, fz, half, d0, d1, rows = 0, first = 0, pitch = 0, rise = 0) =>
      list.push({ x: b[0], y: b[1], z: b[2], rx, rz, fx, fz, half, d0, d1, r: Math.hypot(half, Math.max(-d0, d1)) + 4, rows, first, pitch, rise });
    // Row anchors used by peopleStand, peopleBank and peopleRail in crowd-mesh.
    for (const s of ud.crowdStands || []) if (s?.base && s.right) {
      const pitch = s.stepD || 1.06;
      add(s.base, s.right[0], s.right[2], s.fwdOut[0], s.fwdOut[2], s.L * 0.5, 0, s.depth || (s.tiers || 4) * pitch,
        s.tiers, .56 * pitch, pitch, s.stepH || .49);
    }
    const open = (b, rail) => {
      const q = this._bankFrame(b);
      if (!q) return;
      const rows = rail ? clamp(b.rows || 2, 1, 3) : b.rows || Math.max(2, Math.floor(b.depth / 1.3));
      const pitch = rail ? .72 : b.depth / rows;
      add(b.base, q.rx, q.rz, q.fx, q.fz, b.L * 0.5, 0, b.depth || Math.max(1.5, (b.rows || 1) * 0.8),
        rows, rail ? .42 : .55 * pitch, pitch);
    };
    for (const b of ud.banks || lay.banks || []) open(b, false);
    for (const b of ud.railCrowds || lay.railCrowds || []) open(b, true);
    const sites = ud.raceDaySites || lay.raceDaySites || {};
    for (const f of sites.fanZones || []) if (f?.pos && f.right) add(f.pos, f.right[0], f.right[2], f.fwdOut[0], f.fwdOut[2], 11, -5, 6);
    for (const c of sites.rvCamps || []) if (c?.pos && c.toTrack) add(c.pos, c.toTrack[2], -c.toTrack[0], c.toTrack[0], c.toTrack[2], 15, -5, 11.5);
  }
  _bankFrame(b) {
    if (!b || !b.base || !b.sh || !(b.L > 0)) return null;
    const fx = b.sh[0] * b.out, fz = b.sh[2] * b.out, l = Math.hypot(fx, fz) || 1;
    return { fx: fx / l, fz: fz / l, rx: fz / l, rz: -fx / l };
  }

  /**
   * Where a car on its way into a crowd will arrive, the people part before it gets there; the gap goes with the
   * car while it is among them and closes slowly once it has gone.
   */
  _stepClear(dt) {
    for (let k = 0; k < 2; k++) {
      const s = this.clearSlots[k], c = this._clearCar[k];
      const t = c && c.on ? this._intoCrowd(c, this._v4) : Infinity;
      if (t < Infinity) {
        s.r = Math.max(s.r, clamp(3.2 + 0.07 * c.speed, 3.5, 7));
        s.x = this._v4.x; s.y = this._v4.y; s.z = this._v4.z;
        // As fast as it takes for the last of them to be gone just before it comes, and no faster
        s.amt += (1 - s.amt) * Math.min(1, dt / Math.max(dt, t - 0.12));
        this.casualties.crowdAhead(k, c, t, s);
      } else if (s.held) s.amt = Math.min(1, s.amt + 1.5 * dt); // somebody is being looked after there
      else s.amt = Math.max(0, s.amt - 0.25 * dt);
      if (s.amt <= 0) { this._clearCar[k] = null; s.r = 0.01; }
    }
    for (let k = 0; k < MAX_CARS; k++) {
      const c = this._cars[k];
      if (!c.on || c.speed < 3 || c === this._clearCar[0] || c === this._clearCar[1]) continue;
      const t = this._intoCrowd(c, this._v4);
      if (t === Infinity) continue;
      // A free gap, or the one that has closed the most
      let j = !this._clearCar[0] ? 0 : !this._clearCar[1] ? 1 : -1;
      if (j < 0) { j = this.clearSlots[0].amt < this.clearSlots[1].amt ? 0 : 1; if (this.clearSlots[j].amt > 0.5) continue; }
      if (this.clearSlots[j].held) continue;
      this._clearCar[j] = c;
      const s = this.clearSlots[j];
      s.r = 0.01; s.amt = 0; s.x = this._v4.x; s.y = this._v4.y; s.z = this._v4.z;
    }
  }

  /** Seconds until this car is among spectators (0: it is), or Infinity; `out` = where it meets them. */
  _intoCrowd(c, out) {
    const Z = this._zones;
    for (let q = 0; q <= 8; q++) {
      const t = q * 0.17;
      if (q && c.speed < 1.5) break;
      const a = 0.5 * c.turn * t * t; // the path bends with the car's turn: side = (vz, -vx)
      const x = c.x + c.vx * t + c.vz * a, z = c.z + c.vz * t - c.vx * a;
      for (let k = 0; k < Z.length; k++) {
        const b = Z[k], dx = x - b.x, dz = z - b.z;
        if (Math.abs(dx) > b.r || Math.abs(dz) > b.r) continue;
        const along = dx * b.rx + dz * b.rz, deep = dx * b.fx + dz * b.fz;
        if (Math.abs(along) > b.half + 1.5 || deep < b.d0 - 1.5 || deep > b.d1 + 1.5) continue;
        if (q && this._threatFrom(c, x, z, 1) === Infinity) continue; // it can still turn or stop
        if (!q && c.speed < 0.5 && !this._clearCar.includes(c)) continue;
        // The approach test includes a nose-width margin outside the rows.
        // Check through to the actual spectators, even inside that margin.
        const u = clamp(along, -b.half, b.half), v = clamp(deep, b.d0, b.d1);
        if (this._shielded(c, b.x + b.rx * u + b.fx * v, b.z + b.rz * u + b.fz * v)) continue;
        // Among them already: the gap runs a little ahead of the nose
        out.set(q ? x : x + c.vx * 0.05, Math.max(c.y - 0.4, b.y), q ? z : z + c.vz * 0.05);
        return t;
      }
    }
    return Infinity;
  }

  /** Seconds until a car reaches a circle on the ground; Infinity when none will. */
  carThreat(x, z, r = 1) { return this._enabled ? this._threatTo(x, z, r) : Infinity; }

  _handProp(a, def, auto) {
    const cur = a.propR >= 0 ? this._props[a.propR] : null;
    if (def && cur && cur.kind === def[0] && cur.sub === def[1]) { if (!auto) a.autoProp = -1; return true; }
    if (auto) {
      if (a.autoProp >= 0) this._freeProp(this._props[a.autoProp]);
      if (!def) return true;
      if (a.propR >= 0) return false; // hands already full with something they were given
    } else {
      if (cur) this._freeProp(cur);
      if (!def) return true;
    }
    const gi = this._allocProp(def[0], a.i, def[2], def[1]);
    if (gi < 0) return false;
    if (def[2] === AT_ROOT) a.propR = gi;
    if (auto) a.autoProp = gi;
    if (def[0] === P_FLAG) this._tintProp(gi, this._palMisc, 8);
    return true;
  }

  _giveHelmet(a) {
    const k = a.role === R_MARSHAL ? KIT_MARSHAL : a.role === R_FIRE ? KIT_FIRE : a.role === R_RECOVERY ? KIT_RECOVERY : a.role === R_DRIVER ? KIT_DRIVER : -1;
    if (k < 0) return;
    const gi = this._allocProp(P_HELMET, a.i, AT_HEAD, k === KIT_FIRE ? H_FIRE : k === KIT_DRIVER ? H_FULL : H_OPEN);
    if (gi < 0) return;
    a.helmProp = gi;
    if (a.capProp >= 0) this._freeProp(this._props[a.capProp]);
    if (k === KIT_DRIVER && a.team >= 0) this._tintProp(gi, this._palTeam, a.team);
    else this._tintProp(gi, this._palKit, k * 5 + 4);
  }

  /** Extinguisher nozzle ahead of the right hand, sweeping across the base of the flames. */
  _aimNozzle(a, x, y, z, t, k) {
    const hx = a.fr[F_HANDR + 9], hy = a.fr[F_HANDR + 10], hz = a.fr[F_HANDR + 11];
    const sy = Math.sin(a.yaw), cy = Math.cos(a.yaw);
    a.nozzle.set(hx + sy * 0.32, hy - 0.05, hz + cy * 0.32);
    const sweep = Math.sin(t * 2.1 + k * 1.7) * 0.55;
    a.sprayDir.set(x + cy * sweep - a.nozzle.x, y - a.nozzle.y, z - sy * sweep - a.nozzle.z);
    const l = a.sprayDir.length();
    if (l > 1e-4) a.sprayDir.multiplyScalar(1 / l);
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
    for (let i = 0; i < MAX_CROWD; i++) if (!this._actors[i].active) freeActors++;
    if (freeActors < 4) { this._dirTimer = 1.5; return; }
    if (this._time >= this._runAt) {
      if (this._securityQuiet() || this._celebrateT > 0 || this._time > 105) this._runAt = Infinity;
      else {
        this._runAt = this._time + 5;
        if (this._hasCar && this._carSpeed > 5 && this._startSecurity(false) >= 0) {
          this._dirTimer = 1.25;
          return;
        }
      }
    }
    // Weighted pick among eligible ambient types
    let total = 0;
    const sc = this._scoreTmp;
    for (let t = 0; t < N_AMBIENT; t++) {
      let w = V_WEIGHT[t];
      if (this._vCooldown[t] > 0 || this._vCount[t] >= V_MAXCONC[t]) w = 0;
      if (this._subdued) w *= V_DROPS_ON_CAUTION[t] ? 0 : 0.55;
      if ((this._alarmed || this.hush > 0.2) && t !== V_PHONES && t !== V_PHOTOG) w = 0; // nobody starts a beach ball beside a fire
      if (t === V_WAVE) {
        if (this._mainStand < 0) w = 0;
        else {
          this._standPt(this._mainStand, 0, 3, 4, this._v1);
          if (this._focusDist(this._v1.x, this._v1.z) > 220) w = 0;
          if (this._celebrateT > 0) w *= 2.5;
        }
      }
      if (t === V_SCUFFLE && (this._celebrateT > 0 || this._securityBusy())) w = 0;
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

  _pickAnchor(mask, needStand, maxDist, service = false) {
    let best = null;
    let bestScore = -1e9;
    const n = this._anchors.length;
    const escort = this._vCount[V_SECURITY_RUN] && this._vigs.find(v => v.active && v.type === V_SECURITY_RUN);
    // At speed, stage scenes where the car will be in ~3 s, so they are under way before it arrives
    const moving = !this._bias && this._hasCar && this._carSpeed > 12;
    const ax = this._carPos.x + this._carVel.x * 3.2, az = this._carPos.z + this._carVel.z * 3.2;
    for (let k = 0; k < n; k++) {
      const a = this._anchors[k];
      if (!(a.kind & mask) || a.busy > 0 || a.occupied > 0) continue;
      if (escort && Math.abs(a.x - escort.x) < 11 && Math.abs(a.z - escort.z) < 11) continue;
      if (a.booth && !a.booth.available()) continue;
      if (service && a.kind === K_AISLE && a.pickup < 0) continue;
      if (this._stats.fires && this.heatNear(a.x, a.z, 8)) continue;
      if (a.kind === K_RV && this.externalCamps) continue;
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
      v.response = null;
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

  _cancelSale(v) {
    const sale = v.sale, a = sale.staff, b = sale.buyer, item = sale.item;
    if (b?.sale === sale) { stopServing(b, sale); b.sale = null; }
    if (a?.sale !== sale) return;
    stopServing(a, sale);
    a.sale = null;
    if (!item.active) return;
    if (item.owner === b.i) {
      // If the server recoils just as the customer takes the item,
      // drop it where both hands were instead of snapping to carry height.
      this._releaseProp(item.gi, 2, Math.sin(b.yaw) * 0.46, 0.27, Math.cos(b.yaw) * 0.46);
      item.floorY = b.y;
      return;
    }
    if (item.owner !== a.i) return;
    // Stock not yet picked up stays on an intact counter. Anything held
    // when a car interrupts the sale falls from its last drawn position.
    const rest = !sale.tray && item.attach === AT_ROOT && sale.counter.available();
    this._releaseProp(item.gi, rest ? 3 : 2, Math.sin(a.yaw) * 0.6, 0.42, Math.cos(a.yaw) * 0.6);
    if (rest) item.restOn = sale.counter;
    item.floorY = sale.counter ? this._ground(item.x, item.z, a.y) : a.y;
    item.stand = a.stand;
  }

  // The raised galley is a real floor. While the window is intact the
  // server ducks behind the counter. Once the truck moves, even a server
  // who already finished the sale must come back down to the terrain.
  _offCounter(a) {
    if (!Number.isFinite(a.deck)) return;
    const y = this._ground(a.x, a.z, a.y);
    a.deck = NaN;
    a.lift = Math.max(0, a.y - y);
    a.dropSpeed = 0;
    a.y = y;
  }

  _clearCounter(a, booth) {
    this._leaveAnchor(a);
    this._offCounter(a);
    if (a.taken || a.panicStage || a.dodge) return;
    if (a.role !== R_VENDOR && (a.x - booth.customer[0]) ** 2 + (a.z - booth.customer[2]) ** 2 > 9) return;
    // Startle away from the old bay, also when the truck is displaced
    // by a slow push without generating a large crash event.
    const x = booth.staff[0] - Math.sin(booth.yaw), z = booth.staff[2] - Math.cos(booth.yaw);
    this._scare(a, x, a.y, z, Math.hypot(a.x - x, a.z - z));
    a.leaving = false;
  }

  _endVignette(v, completed = true) {
    if (!v.active) return;
    if (v.response) {
      // A caution can end the interaction between any two footsteps.
      for (let k = 0; k < v.n; k++) {
        const a = this._A(v, k);
        if (a && !a.dodge && !a.panicStage && !a.taken) {
          a.moving = false; a.pathI = a.pathN = 0;
          if (a.act === A_RUN || a.act === A_WALK) this._setAct(a, A_IDLE);
        }
      }
    }
    if (v.type === V_PIT_HIGHFIVE && v.f[4] === this._pit?.vig) {
      const home = this._vigs[this._pit.vig];
      for (let k = 0; k < v.n; k++) {
        const a = this._A(v, k), i = v.f[1 + k];
        if (!a || a.taken || a.dodge || a.panicStage || home.a[i] >= 0) continue;
        a.vig = home.i;
        home.a[i] = a.i;
        a.faceMode = FM_YAW; a.faceYaw = this._pit.garageYaw;
        // They are still on duty. A race cue may turn their heads,
        // but another scene cannot borrow them from the rail.
        a.busy = true;
        this._setAct(a, A_IDLE);
        // A distant camera can retire a scene during the step in.
        if (!completed) {
          this._pitPt(this._pit.station + PIT_WALL[k], -5.20, this._v2);
          this._moveTo(a, this._v2.x, this._v2.y, this._v2.z, .85);
        }
      }
    }
    if (v.type === V_VENDOR) this._cancelSale(v);
    for (let k = 0; k < v.n; k++) {
      const ai = v.a[k];
      if (ai < 0) continue;
      const a = this._actors[ai];
      if (a.active && a.vig === v.i) {
        // Stop the chase, never an emergency route or a rescuer's new task.
        if (!completed && v.type === V_SECURITY_RUN && !a.taken && !a.dodge && !a.panicStage) {
          if (k === 1) releaseSleeve(a);
          a.moving = false;
        }
        if (v.type === V_AUTOGRAPH && k < 2) leaveProgramme(a);
        this._dismiss(a);
        // Wait out of view at the top of the service run. A sideways
        // exit along the last row would carry the tray through the seats.
        if (v.stand >= 0 && (v.type === V_SCUFFLE || completed && (v.type === V_VENDOR || v.type === V_SPILL))) a.leaveWait = Infinity;
      }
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
        } else if (p.kind === P_KIT && p.sub === T_FRISBEE) {
          // A warning can dismiss both throwers before the flight
          // controller gets another turn. The disc is still airborne.
          this._releaseProp(p.gi, 2, 0, 0, 0);
          p.floorY = this._ground(p.x, p.z, v.y) + .02;
        } else if (p.kind === P_GROUND || p.kind === P_KIT) p.sim = 3;
        else this._freeProp(p);
      }
    }
    if (v.anchor) v.anchor.busy = Math.max(0, v.anchor.busy - 1);
    if (v.type === V_PIT && this._pit) this._pit.vig = -1;
    if (v.fire >= 0 && this._fires[v.fire].vig === v.i) this._fires[v.fire].vig = -1;
    if (v.type === V_WAVE) this._waveActive = 0;
    v.response = null;
    v.active = false;
    this._vCount[v.type]--;
    if (completed) this._stats.vignettesCompleted++;
    if (v.type < N_AMBIENT) this._vCooldown[v.type] = V_COOLDOWN[v.type] * (0.75 + 0.5 * this._rand());
  }

  // ================================================================ actors
  /** A free person from slots lo..hi-1; if all are out, whoever has finished and is farthest from the camera. */
  _idle(lo, hi) {
    for (let i = lo; i < hi; i++) if (!this._actors[i].active) return this._actors[i];
    let a = null, far = -1;
    for (let i = lo; i < hi; i++) {
      const o = this._actors[i];
      if (o.leaving && !o.cast && o.attachTo < 0 && !o.panicStage && !o.dodge && o.dist > far) { far = o.dist; a = o; }
    }
    if (a) this._freeActor(a);
    return a;
  }

  _spawn(role, x, y, z, yaw, v) {
    // A released group may still be visible at its exit after
    // the original spot has opened up for another scene. Reserve
    // those feet too, without separating actors in the same scene.
    if (v?.anchor && v.stand < 0) {
      for (const b of this._actors) {
        if (!b.active || !b.leaving || b.attachTo >= 0 || b.vig === v.i) continue;
        if (Math.abs(b.y - y) < .5 && (b.x - x) ** 2 + (b.z - z) ** 2 < .20) return -1;
      }
    }
    const a = this._idle(0, MAX_CROWD);
    return a ? this._enter(a, role, x, y, z, yaw, v) : -1;
  }

  /** Put somebody on the set. */
  _enter(a, role, x, y, z, yaw, v) {
    a.active = true;
    a.fixation = null;
    if (a.saleExit) a.saleExit.start = -1;
    a.sale = null; a.sip = a.toss = a.spillStart = a.sipDelay = 0;
    a.lipY = 0.112; a.lipZ = 0.108; a.skinBody = -1; a.skinGirth = 0; a.coarseHand = false;
    a.fig = -1; a.hands = null; a.simple = false; a.look = this._variant ?? -1;
    for (let s = 0; s < MAX_ACTORS; s++) if (!this._slotUsed[s]) { a.mi = s; this._slotUsed[s] = 1; break; }
    a.role = role; a.camera = null;
    a.scale = role === R_KID ? 0.6 + this._rand() * 0.06 : 0.94 + this._rand() * 0.12;
    a.cast = false; a.shown = true; a.own = false; a.exact = false; a.set = false; a.roll = 0; a.deck = NaN; a.yOff = 0; a.group = 0;
    a.autoProp = -1; a.helmProp = -1; a.watch = 0; a.slope = 0;
    a.dodge = 0; a.dodgeT = 0; a.ghost = false; a.taken = 0; a.spin = 0; a.slow = false;
    a.gazeT = 0; a.gazeWait = 0; a.gazeCar = null;
    a.trackS = NaN; a.passOn = false; a.passN = 0; a.passGap = 0; a.passLook = false; a.passRow = 0;
    a.solemn = 0; a.grief = 0; a.homeX = NaN; a.pair = -1; a.returned = false;
    a.x = x; a.y = y; a.z = z;
    a.yaw = yaw; a.faceYaw = yaw; a.faceMode = FM_YAW;
    a.lookMode = L_NONE; a.lookRef = -1;
    a.act = A_IDLE; a.actT = 0; a.fast = false;
    a.reply = 0; a.react = 0; a.reactT = 0; a.passCd = this._rand() * 3; a.feelAct = 0; a.feelT = 0; a.rise = 0;
    a.coverAt = Infinity;
    a.startle = 0;
    a.busy = false;
    a.panicStage = 0; a.panicT = 0;
    a.hazard = null;
    a.moving = false; a.pathN = 0; a.pathI = 0; a.speed = 1.3;
    a.routeD = a.turnAhead = a.vergeTurn = 0;
    a.leaving = false; a.leaveT = 0; a.leaveWait = 0; a.exiting = false;
    a.attachTo = -1; a.ride = null; a.setDown = null;
    if (a.ridePose) { a.ridePose.release = -1; a.ridePose.lift = 0; }
    a.stand = v ? v.stand : -1; // anyone cast into a stand scene stands on its tiers
    a.railSlot = -1; a.railWait = 0;
    a.inPit = !!v && (v.type === V_PIT || v.type === V_PIT_CHEER || v.type === V_PIT_HIGHFIVE);
    a.f_delay = 0; a.f_fall = 0; a.f_ground = 0; a.f_hf = 0; a.f_evacStop = NaN;
    a.anchor = null; a.lift = 0; a.onScreen = false;
    a.seed = this._rand();
    a.tread.is(a.seed); a.tread.heavy = role === R_FIRE ? 1 : 0; a.brace = false; a.kitGrip = null; a.plant = true; a.gait = 0;
    a.releasePalm = null;
    a.time = a.seed * 40; a.breath = a.seed * TAU; a.effort = a.calm = 0;
    a.leftHand.set(HANDS.LOOSE); a.rightHand.set(HANDS.LOOSE);
    a.propR = -1; a.propL = -1; a.capProp = -1;
    a.pose.fill(0); a.speeds.fill(0); a.tgt.fill(0); a.fin.fill(0);
    a.pose[LA] = 0.1; a.pose[RA] = 0.1; a.pose[LE] = 0.15; a.pose[RE] = 0.15;
    a.lodAcc = 0; a.posed = false; a.zeroed = false; a.waveLift = 0;
    resetSpectator(a);
    a.feetLow = 0; a.feetWant = 0; a.own = false;
    a.vig = v ? v.i : -1;
    if (v) this._vigAdd(v, a.i);
    const look = this._variant ?? -1;
    a.team = role === R_DRIVER ? (look >= 0 ? look % TEAMS.length : 0) : -1;
    this._dressActor(a, look);
    if (isRescueRole(role) && !this._noHelmet) this._giveHelmet(a);
    // Fans sometimes wear a cap (a real prop so it can blow away)
    if ((role === R_FAN || role === R_KID || role === R_PARENT || role === R_GUEST) && this._rand() < 0.3) {
      const cp = this._allocProp(P_CAP, a.i, AT_HEAD);
      if (cp >= 0) { a.capProp = cp; this._tintProp(cp, this._palCap, Math.floor(this._rand() * CAPS.length)); }
    }
    return a.i;
  }

  _pick(pal) { return Math.floor(this._rand() * (pal.length / 3)); }

  _dressActor(a, variant = -1) {
    const kit = this._palKit, misc = this._palMisc;
    let shirtPal = this._palShirt, shirtIdx = this._pick(this._palShirt);
    let pantsPal = this._palPants, pantsIdx = this._pick(this._palPants);
    const skinIdx = this._pick(this._palSkin);
    const hairIdx = this._pick(this._palHair);
    // Second colours: bands (torso, sleeves), hands or gloves, shoes. Extras: apron, sunglasses
    let bandPal = null, bandIdx = 0, handPal = this._palSkin, handIdx = skinIdx, shoePal = this._palShoe, shoeIdx = this._pick(this._palShoe);
    let sleevePal = this._palSkin, sleeveIdx = skinIdx, shinPal = null, shinIdx = 0, apron = 0, shades = 0;
    let k = -1;
    switch (a.role) {
      case R_KID: shirtPal = this._palKid; shirtIdx = this._pick(this._palKid); break;
      case R_SECURITY: shirtPal = misc; shirtIdx = 0; pantsPal = misc; pantsIdx = 4; bandPal = misc; bandIdx = 6; sleevePal = misc; sleeveIdx = 4; shoePal = misc; shoeIdx = 4; break;
      case R_VENDOR: shirtPal = misc; shirtIdx = 2; pantsPal = misc; pantsIdx = 4; bandPal = misc; bandIdx = 7; apron = 1; break;
      case R_PHOTOG: shirtPal = misc; shirtIdx = 3; pantsPal = misc; pantsIdx = 5; sleevePal = misc; sleeveIdx = 5; break;
      case R_MECH: case R_ENGINEER:
        shirtPal = this._palTeam; shirtIdx = this._teamIdx | 0; pantsPal = misc; pantsIdx = 5; sleevePal = shirtPal; sleeveIdx = shirtIdx; bandPal = misc; bandIdx = 6; break;
      case R_COOK: bandPal = misc; bandIdx = a.seed < 0.5 ? 7 : 4; apron = 1; break;
      case R_SERVER: bandPal = misc; bandIdx = 2; apron = 1; break;
      case R_HELPER: bandPal = misc; bandIdx = 9; apron = a.seed < 0.6 ? 1 : 0; break;
      case R_MARSHAL: k = KIT_MARSHAL; break;
      case R_FIRE: k = variant === 1 ? KIT_FIRE_RED : KIT_FIRE; break;
      case R_MEDIC: k = KIT_MEDIC; break;
      case R_RECOVERY: k = KIT_RECOVERY; break;
      case R_DRIVER: k = KIT_DRIVER; break;
      default: break;
    }
    if (k >= 0) { // one-piece working clothes
      k *= 5;
      const team = a.team;
      shirtPal = pantsPal = sleevePal = team >= 0 ? this._palTeam : kit;
      shirtIdx = pantsIdx = sleeveIdx = team >= 0 ? team : k;
      bandPal = kit; bandIdx = k + 1;
      if (!this._noHelmet || a.role !== R_DRIVER || a.cast) { handPal = kit; handIdx = k + 2; } // gloves come off with the helmet, off duty
      shoePal = kit; shoeIdx = k + 3;
    } else if (a.role === R_FAN || a.role === R_KID || a.role === R_PARENT || a.role === R_GUEST || a.role === R_HOST) {
      const s = this._rand();
      if (s < 0.4) { sleevePal = shirtPal; sleeveIdx = shirtIdx; }          // long sleeves
      else if (s < 0.72) { shinPal = this._palSkin; shinIdx = skinIdx; }    // shorts
      if (this._rand() < 0.22) { bandPal = misc; bandIdx = 6; }             // team shirt with a white band
      if (a.role !== R_KID && this._rand() < 0.3) shades = 1;
    }
    if (a.role === R_FAN && a.vig >= 0 && this._vigs[a.vig].type === V_SECURITY_RUN) {
      // A conspicuous adult in striped race colours and running shorts.
      shirtPal = misc; shirtIdx = 8; bandPal = this._palTeam; bandIdx = 7;
      pantsPal = this._palBalloon; pantsIdx = 4;
      shinPal = sleevePal = this._palSkin; shinIdx = sleeveIdx = skinIdx;
      shoeIdx = 1; shades = 1;
    }
    if (!bandPal) { bandPal = shirtPal; bandIdx = shirtIdx; }
    if (!shinPal) { shinPal = pantsPal; shinIdx = pantsIdx; }
    const i = a.mi;
    this._setColor(this._body[M_TORSO], i, shirtPal, shirtIdx);
    this._setColor(this._body[M_PELVIS], i, pantsPal, pantsIdx);
    this._setColor(this._body[M_HEAD], i, this._palSkin, skinIdx);
    this._setColor(this._body[M_HAIR], i, this._palHair, hairIdx);
    this._setTrim(M_TORSO, i, bandPal, bandIdx, apron);
    this._setTrim(M_PELVIS, i, bandPal, bandIdx, apron);
    this._setTrim(M_HEAD, i, misc, 4, shades);
    for (let s = 0; s < 2; s++) {
      const j = i * 2 + s;
      this._setColor(this._body[M_UARM], j, shirtPal, shirtIdx);
      this._setColor(this._body[M_FARM], j, sleevePal, sleeveIdx);
      this._setColor(this._body[M_THIGH], j, pantsPal, pantsIdx);
      this._setColor(this._body[M_SHIN], j, shinPal, shinIdx);
      this._setTrim(M_UARM, j, bandPal, bandIdx, 0);
      this._setTrim(M_FARM, j, handPal, handIdx, 0);
      this._setTrim(M_SHIN, j, shoePal, shoeIdx, 0);
    }
  }

  _setTrim(m, idx, pal, pi, extra) {
    const at = this._trim[m], o = idx * 4, arr = at.array;
    arr[o] = pal[pi * 3]; arr[o + 1] = pal[pi * 3 + 1]; arr[o + 2] = pal[pi * 3 + 2]; arr[o + 3] = extra;
    at.needsUpdate = true;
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
    a.propR = -1; a.propL = -1; a.capProp = -1; a.helmProp = -1; a.autoProp = -1;
    // Riders fall back to free (despawn with host)
    for (let k = 0; k < MAX_ACTORS; k++) {
      const o = this._actors[k];
      if (o.active && o.attachTo === a.i) this._freeActor(o);
    }
    if (!a.zeroed) this._zeroActor(a);
    if (a.fig >= 0) { this.figures.drop(a.fig, false); this._simple(a, true); a.fig = -1; }
    if (a.mi >= 0) { this._slotUsed[a.mi] = 0; a.mi = -1; }
    if (a.cast) { a.cast = false; a.gen = (a.gen % 0x3fffff) + 1; } // the caller's handle goes stale
    this._leaveAnchor(a);
    a.active = false; a.skinBody = -1;
    a.dodge = 0;
    a.panicStage = 0;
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
    if (!Number.isFinite(ex)) return;
    for (let k = 0; k < 5 && this._taken(a, ex, ey, ez); k++) { ex += 0.7 * Math.cos(a.yaw); ez -= 0.7 * Math.sin(a.yaw); }
    this._moveTo(a, ex, ey, ez, a.speed > 1.6 ? a.speed : 1.35);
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
    a.routeD = a.turnAhead = a.vergeTurn = 0;
  }
  _queue(a, x, y, z) {
    if (!a.moving) { this._startSeg(a, x, y, z); return; }
    if (a.pathN >= MAX_PATH) return;
    const o = a.pathN * 3;
    a.path[o] = x; a.path[o + 1] = y; a.path[o + 2] = z;
    a.pathN++;
  }
  _startSeg(a, x, y, z, carry = false) {
    a.depart = carry ? a.arrive : 1;
    a.previousBend = carry ? a.bend : 0;
    a.entryR = carry ? a.exitR : 0;
    a.entryX = a.exitX; a.entryZ = a.exitZ;
    a.routeD = a.turnAhead = a.vergeTurn = 0;
    if (a.tread) a.tread.flight = null;
    a.sx = a.x; a.sy = a.y; a.sz = a.z;
    a.tx = x; a.ty = y; a.tz = z;
    const dx = x - a.x, dz = z - a.z;
    a.moveLen = Math.sqrt(dx * dx + dz * dz);
    a.moveD = 0;
    a.moving = a.moveLen > 0.03;
    if (!a.moving) { a.x = x; a.y = y; a.z = z; }
  }

  _allocProp(kind, owner, attach, sub = 0) {
    const slots = this._propSlots[kind];
    for (let i = 0; i < slots.length; i++) {
      const p = slots[i];
      if (p.active) continue;
      p.active = true;
      p.placed = false;
      p.owner = owner;
      p.attach = attach;
      p.sub = sub; p.bite = 0; p.restOn = null;
      // The phone stays in hand after the group stops posing.
      // Clear the grip on reuse, including by a different vignette.
      if (kind === P_PHONE) p.portrait = false;
      // Default to a long edge parallel to the thigh. The actor can
      // turn it across the chest or aim it at a particular door.
      if (kind === P_KIT && sub === T_BAG) {
        p.pickedUp = -Infinity; p.carrier = -1;
        p.grasp[0] = -Math.PI / 2; p.grasp[1] = p.grasp[2] = 0;
      }
      if (kind === P_KIT && (sub === T_BOOK || sub === T_PEN)) p.grasp[15] = 0;
      this._setKit(p, 0, kind === P_FLAG ? 1 : 0, 0);
      p.sim = 0;
      p.scale = 1;
      p.t = 0;
      p.vx = 0; p.vy = 0; p.vz = 0;
      p.floorY = owner >= 0 ? this._actors[owner].y : 0; p.stand = -1;
      p.gait = 0; p.still = 0; p.link = -1;
      p.rx = 0; p.ry = 0; p.rz = 0;
      p.wx = 0; p.wy = 0; p.wz = 0;
      p.zeroed = false;
      const gi = p.gi;
      if (owner >= 0) {
        const a = this._actors[owner];
        if (attach === AT_HAND_R || attach === AT_BOTH) a.propR = gi;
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

  /** Shape, motion phase, swing and aux of an instance of a shared mesh. */
  _setKit(p, phase, swing, aux) {
    const at = this._propKit[p.kind], o = p.idx * 4, arr = at.array;
    arr[o] = p.sub; arr[o + 1] = phase; arr[o + 2] = swing; arr[o + 3] = aux;
    at.needsUpdate = true;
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
      if (a.helmProp === gi) a.helmProp = -1;
      if (a.autoProp === gi) a.autoProp = -1;
      if (a.camera === p) a.camera = null;
    }
    if (!p.zeroed) {
      zeroWrite(this._propArr[p.kind], p.idx * 16);
      this._propMesh[p.kind].instanceMatrix.needsUpdate = true;
      p.zeroed = true;
    }
    p.active = false;
    p.owner = -1;
    p.attach = AT_NONE;
    p.sim = 0; p.cab = null;
  }

  /** Detach a held prop into free flight (world space). */
  _releaseProp(gi, sim, vx, vy, vz) {
    const p = this._props[gi];
    if (!p || !p.active) return;
    if (p.owner >= 0) {
      const a = this._actors[p.owner];
      if (p.kind === P_CAP) p.scale = a.scale;
      if (p.kind === P_SNACK) {
        p.stand = a.stand;
        if (p.link < 0) {
          p.wx = 4.8;
          for (const part of this._propSlots[P_SNACK]) {
            if (part.active && part.owner === a.i && part.link === gi) {
              this._releaseProp(part.gi, 2, vx, vy, vz);
              part.wx = 3 + part.gait;
            }
          }
        }
      }
      if ((a.camera === p || p.kind === P_PHONE && p.portrait || p.kind === P_KIT && (p.sub === T_BOOK || p.sub === T_PEN)) &&
          a.posed && !a.zeroed) {
        // Start a dropped prop in the exact orientation last carried.
        this._m4.fromArray(this._propArr[p.kind], p.idx * 16);
        this._euler.setFromRotationMatrix(this._m4, "XYZ");
        p.rx = this._euler.x; p.ry = this._euler.y; p.rz = this._euler.z;
      } else if (!p.placed) p.ry = a.yaw;
      if (a.propR === gi) a.propR = -1;
      if (a.propL === gi) a.propL = -1;
      if (a.capProp === gi) a.capProp = -1;
      if (a.helmProp === gi) a.helmProp = -1;
      if (a.autoProp === gi) a.autoProp = -1;
      if (a.camera === p) a.camera = null;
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
  _canReact(a) {
    return !a.busy || a.act === A_LEAN_WALL || this._atRail(a);
  }

  _atRail(a) {
    return a.railSlot >= 0 && !a.railWait && a.role === R_MECH && a.act === A_IDLE &&
      a.vig >= 0 && a.vig === this._pit?.vig && !a.panicStage && !a.dodge;
  }

  /** Nearby flying pieces may prompt a flinch, never a guessed strike.
   * Leave the timing of a jump, family escape or actual care untouched. */
  _seePart(a, p, r) {
    if (a.cast || a.slow || a.moving || a.dodge || a.panicStage || a.exiting || a.react === A_DUCK || a.reply === A_DUCK ||
        !this._canReact(a) || a.act === A_CARRY_KID || a.act === A_SIT || isRescueRole(a.role)) return;
    const x = a.x - p.x, z = a.z - p.z, d2 = x * x + z * z;
    const t = (x * p.vx + z * p.vz) / (p.vx * p.vx + p.vz * p.vz);
    if (t < 0.14 || t > 0.76 || d2 > 14 * 14 || (x - p.vx * t) ** 2 + (z - p.vz * t) ** 2 > (r + 0.9) ** 2) return;
    const y = p.y + (p.vy - 4.905 * t) * t;
    if (y < a.y || y > a.y + 2.45 * a.scale || this.casualties.solids.blocksFlight(p.x, p.y, p.z, a.x, y, a.z)) return;
    const front = -(x * Math.sin(a.yaw) + z * Math.cos(a.yaw)) / Math.sqrt(d2);
    if (front < -0.22) return;
    const busy = a.act === A_PHONE || a.act === A_SELFIE || a.act === A_TALK;
    const wait = 0.11 + 0.14 * hash2(a.seed, 82) + 0.10 * (1 - front) + (busy ? 0.17 : 0);
    if (t < wait + 0.05) return;
    this._respond(a, A_DUCK, wait, t - wait + 0.31 + 0.41 * hash2(a.seed, 83), L_POINT);
  }

  // A measured approaching piece can make its first exposed row flinch.
  // This prediction never causes an injury or orders a stand to evacuate.
  _warnRow(p, radius) {
    if (!this._amb?.userData?.setCrowdReaction) return false;
    const slots = this._reaction.flights, out = slots[0].lead ? slots[1] : slots[0];
    if (out.lead) return false;
    const speed = Math.sqrt(p.vx * p.vx + p.vz * p.vz), reach = Math.min(14, speed * .76);
    const solids = this.casualties.solids, r = Math.min(1.9, radius + .98);
    let first = reach / speed;
    for (const b of this._zones) {
      if (!b.rows) continue;
      const dx = p.x - b.x, dz = p.z - b.z;
      if (dx * dx + dz * dz > (b.r + reach) ** 2) continue;
      const into = p.vx * b.fx + p.vz * b.fz, depth = dx * b.fx + dz * b.fz;
      if (into < .12 * speed || depth + first * into < b.first) continue;
      for (let j = 0; j < b.rows; j++) {
        const t = (b.first + j * b.pitch - depth) / into;
        if (t > first) break;
        if (t < .16) continue;
        const x = p.x + p.vx * t, z = p.z + p.vz * t;
        if (Math.abs((x - b.x) * b.rx + (z - b.z) * b.rz) > b.half) continue;
        const floor = b.rise ? b.y + (j + 1) * b.rise : this._ground(x, z, b.y);
        const y = p.y + (p.vy - 4.905 * t) * t;
        if (y < floor + .3) break;
        if (y > floor + 2.2) continue;
        if (solids.blocksFlight(p.x, p.y, p.z, x, y, z) ||
            solids.blocksFlight(p.x, p.y, p.z, x - b.rx * r, y, z - b.rz * r) ||
            solids.blocksFlight(p.x, p.y, p.z, x + b.rx * r, y, z + b.rz * r)) break;
        first = t;
        out.x = x; out.y = floor; out.z = z; out.r = r;
        out.ux = p.vx / speed; out.uz = p.vz / speed;
        out.lead = t; out.at = this._time;
        break;
      }
    }
    return out.lead > 0;
  }

  // Do not depend on camera LOD or raw pose samples for a replayable hit.
  _underCover(a) {
    return !a.dodge && this._time >= a.coverAt &&
      (a.panicStage === 1 || (!a.panicStage && a.react === A_DUCK && this._canReact(a)));
  }

  // One shared cue for the people in the stands and the foreground. Positive is good
  // news, zero is a lost position, negative means look at the incident. The seed
  // advances per event, independently of the director and the number of camera cuts.
  _signal(x, y, z, radius, duration, strength, racing = false) {
    const e = this._cue;
    if (!Number.isFinite(x + z)) return false;
    if (e.radius && e.strength < 0) {
      if (strength > e.strength && e.age < Math.min(3, e.duration)) return false;
      // One spinning car may hit the same rail several times in quick
      // succession. Don't keep resetting the delay for distant witnesses.
      if (strength === e.strength && e.age < 1.4 && (x - e.x) ** 2 + (z - e.z) ** 2 < 144) return false;
    }
    if (strength >= 0 && (this._inc.hurt || this._quiet.on || this.heatNear(x, z, 70) || this._inc.on && !this._inc.ok)) return false;
    // A pass for the lead can reach the same stand twice. Extend the
    // cheer instead of making everyone sit down and start again.
    if (racing && e.racing && strength > 0 && e.strength > 0 && e.radius >= radius &&
        e.age < Math.min(3, e.duration * .5) && (x - e.x) ** 2 + (z - e.z) ** 2 < 60 * 60) {
      e.duration = Math.max(e.duration, e.age + duration);
      e.strength = Math.max(e.strength, strength);
      return true;
    }
    e.x = x; e.y = (Number.isFinite(y) ? y : this._ground(x, z, 0)) + 0.6; e.z = z;
    e.radius = radius; e.duration = duration; e.age = 0; e.strength = strength; e.racing = racing;
    e.seed = (e.seed + 0.618034) % 1;
    if (strength < 0) this._turnHeads(x, e.y - 0.5, z, radius, duration);
    return true;
  }

  _respond(a, act, wait, dur, look = L_NONE, racing = false) {
    a.reply = act; a.replyWait = wait; a.replyDur = dur; a.replyLook = look; a.raceReply = racing;
  }

  // Check again when the delayed gesture starts. Hands, a seat or a
  // conversation may have become occupied in the meantime.
  _raceGesture(a, act) {
    if (a.moving || a.attachTo >= 0 || a.act === A_TALK || a.act === A_CARRY_KID || a.act === A_SELFIE) return 0;
    if (a.role === R_PHOTOG || isRescueRole(a.role)) return 0;
    if (a.inPit && a.act !== A_LEAN_WALL && !this._atRail(a)) return 0;
    const disappointed = act === A_HANDS_HEAD || act === A_LETDOWN;
    if (a.act === A_SIT) return a.propR < 0 && a.propL < 0 && !disappointed && act !== A_PHONE ? A_SIT_CHEER : 0;
    if (a.propR >= 0) return this._props[a.propR].kind === P_PHONE ? A_PHONE : 0;
    if (act === A_PHONE || act === A_SIT_CHEER) return 0;
    if (a.propL >= 0) return disappointed ? 0 : A_FIST;
    return act;
  }

  _join(a) {
    if (!a.panicStage && !a.dodge && !a.taken && this._canReact(a) && !a.exiting &&
        (a.replyLook === L_POINT || !this._solemnAt(a.x, a.z))) {
      const gesture = a.raceReply ? this._raceGesture(a, a.reply) : a.reply;
      if (!gesture) { a.reply = 0; return; }
      a.react = gesture; a.reactT = a.replyDur + Math.min(0, a.replyWait);
      if (gesture === A_DUCK) a.coverAt = this._time + 0.18;
      if (a.replyLook === L_CAR) a.lookMode = L_CAR;
    }
    a.reply = 0;
  }

  // A passing car brings the nearest rows to life in turn. A few
  // enthusiasts always clap. Wins draw more people to their feet.
  finishPass(p, level) {
    if (!this._enabled || this._inc.hurt || this._quiet.on) return;
    const act = level > 2 ? A_JUMP : level > 0 ? A_CHEER : A_CLAP;
    this._celebrateT = Math.max(this._celebrateT, 2 + level);
    this._reactAll(act, 2.2 + .7 * level, 89, p.x, p.z, L_CAR, level);
  }

  _reactAll(act, dur, maxDist, px, pz, lookMode, finish = -1, caught = false) {
    const alarm = act === A_GASP, e = this._cue;
    if (!alarm) {
      const p = this._hasCar ? this._carPos : this._camPos;
      if (!maxDist) { px = p.x; pz = p.z; }
      const strength = act === A_HANDS_HEAD ? 0 : act === A_CLAP ? 0.56 : act === A_JUMP ? 1.1 : 0.84;
      if (!this._signal(px, p.y, pz, maxDist || 230, dur, strength, true)) return;
    }
    let first = null;
    for (let i = 0; i < MAX_CROWD; i++) {
      const a = this._actors[i];
      if (!a.active || a.taken || a.cast || a.panicStage || a.dodge || (a.attachTo >= 0 && act !== A_CHEER)) continue;
      if (a.role === R_MARSHAL || a.role === R_SECURITY || a.role === R_VENDOR) continue;
      if (!this._canReact(a) || a.exiting) continue;
      const d = Math.hypot(a.x - px, a.z - pz);
      if (maxDist > 0 && d > maxDist) continue;
      let ra = act;
      const group = neighbours(a, e.seed), away = Math.min(1, d / e.radius);
      const s = hash2(a.seed, 10 + e.seed), own = hash2(a.seed, 20 + e.seed);
      const share = alarm ? 0.99 - 0.52 * away : act === A_HANDS_HEAD ? 0.86 - 0.08 * away : 0.68 + 0.22 * e.strength - 0.18 * away;
      if (hash2(a.seed, 30 + e.seed) > share + (0.5 - group) * 0.32) continue;
      if (!alarm && this._solemnAt(a.x, a.z)) continue;
      if (act === A_CHEER || act === A_JUMP) {
        if (this._subdued) { ra = A_CLAP; }
        else if (s < 0.22) ra = A_FIST;
        else if (s < 0.38) ra = A_CLAP;
        else if (s > 0.82 && act === A_JUMP) ra = A_CHEER;
        else if (s > 0.56 && act === A_JUMP && this._handsFree(a)) ra = A_JOY;
      }
      if (finish >= 0) {
        if (a.reactT > .5 || (s * 7.59) % 1 > .24 + .19 * finish) continue;
        if (!this._subdued && this._handsFree(a) && a.stand < 0 && !a.moving) {
          const pick = (s * 13.7) % 1;
          if (pick < .14) ra = A_THUMBS_UP;
          else if (finish >= 2 && pick < .32) ra = A_WAVE;
          else if (finish >= 3 && pick < .47) ra = A_DANCE;
        }
      }
      if (act === A_PHONE && a.propR < 0) ra = s < .29 ? A_CHEER : s < .62 ? A_CLAP : s < .82 ? A_WAVE : A_FIST;
      if (alarm) {
        if (caught && d < 9 && own < (9 - d) * 0.095 && !a.moving && a.act !== A_SIT && this._handsFree(a)) ra = A_DUCK;
        else if (s > 0.76) ra = A_HANDS_HEAD;
        else if (s < 0.25 && d < 120 && dur > 2 && !this._inc.hurt) ra = A_POINT;
        else if (s > 0.68 && dur > 2 && this._handsFree(a)) ra = A_AWE;
      }
      if (act === A_HANDS_HEAD && s < 0.42 && this._handsFree(a)) ra = A_LETDOWN;
      if (!alarm) {
        if ((a.reply || a.reactT > .4) && e.age > 0 && e.strength > 0) continue;
        ra = this._raceGesture(a, ra);
        if (!ra) continue;
      }
      const wait = alarm ? a.gazeWait + (d < 1 ? 0 : 0.12 * own) : 0.07 + 0.42 * group + 0.36 * own + 0.30 * away + .65 * own * own;
      const hold = ra === A_DUCK ? 0.32 + 0.55 * s : dur * (0.53 + 0.54 * hash2(a.seed, 40 + e.seed) + 0.17 * group - 0.14 * away);
      this._respond(a, ra, wait, ra === A_LETDOWN ? feelTime("letdown") : hold + (ra === A_AWE ? 1.4 : 0), lookMode, !alarm);
      if (!first || wait < first.replyWait) first = a;
    }
    // A pass is already confirmed by the time it reaches us. Let the first fan
    // signal it straight away. The rest of the row picks it up a beat later.
    if (first && !alarm && finish < 0) this._join(first);
  }

  _onCrash(d) {
    if (!d) return;
    const p = d.pos;
    const sev = clamp(Number.isFinite(d.severity) ? d.severity : 0.6, 0, 1.5);
    const px = p && Number.isFinite(p.x) ? p.x : this._carPos.x;
    const py = p && Number.isFinite(p.y) ? p.y : this._carPos.y;
    const pz = p && Number.isFinite(p.z) ? p.z : this._carPos.z;
    let g = Number.isFinite(d.level) ? clamp(d.level | 0, 0, 3) : sev < 0.5 ? 0 : sev < 0.8 ? 1 : 2;
    if (d.heldBarrier) g = Math.min(2, g);
    else if (d.devastating || (d.nearStand && sev >= 0.5)) g = 3;
    const shock = g === 0 ? 0.25 : g === 1 ? 0.7 : 1.1;
    this._shock = Math.max(this._shock, shock);
    const notice = this._signal(px, py, pz, g === 0 ? (d.nearStand ? 60 : 40) : g === 1 ? 185 : 265, g === 0 ? 1.6 : g === 1 ? 4.8 : 10, -shock);
    if (g === 0) return;
    if (notice) this._reactAll(A_GASP, g === 1 ? 2.2 : 2.6, g === 1 ? 110 : 190, px, pz, L_POINT, -1, d.heldBarrier);
    if (g === 1) return;
    // The worst thing they see is the one they care about
    const inc = this._inc;
    const far = (inc.x - px) * (inc.x - px) + (inc.z - pz) * (inc.z - pz) > 60 * 60;
    if (!inc.on || g > inc.grade || far || inc.ok || (inc.heldBarrier && !d.heldBarrier)) {
      this._openIncident(g, px, py, pz, !!d.byPlayer, !!d.heldBarrier);
    }
    this._stopFun(px, pz, g === 3 ? 90 : 120);
    if (g < 3) return;
    const radius = clamp(12 + 10 * sev + (d.devastating ? 6 : 0), 18, 34);
    inc.reach = Math.max(inc.reach, radius);
    this._raisePanic(px, py, pz, Math.min(1.3, 0.62 + 0.55 * sev + (d.devastating ? 0.3 : 0)), d.devastating ? 4.0 : 2.4, FRIGHT_R0);
    // Hero actors inside the radius: duck/shield -> (stumble, fall, get up) -> flee, the nearest first
    for (let i = 0; i < MAX_ACTORS; i++) {
      const a = this._actors[i];
      if (!a.active || a.taken || isRescueRole(a.role) || a.panicStage || a.dodge || (Number.isFinite(a.deck) && a.railSlot < 0)) continue;
      if (a.set && a.y > this._ground(a.x, a.z, a.y) + DECK_H) continue;
      const dx = a.x - px, dz = a.z - pz;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist > radius) continue;
      this._scare(a, px, py, pz, dist, this._startleDelay(a, px, pz, dist));
      // Closest people may stumble and fall (then get back up)
      a.f_fall = dist < radius * 0.45 && a.seed < 0.55 && a.role !== R_KID ? 1 : 0;
    }
    this._pairUp();
    this._startEvac(px, py, pz, !!d.devastating);
    if (d.devastating && !this.externalRescue) {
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

  // The alarm reaches a group together. Someone already facing the crash
  // usually gets down before a neighbour looking at their phone.
  _startleDelay(a, px, pz, dist) {
    const facing = ((px - a.x) * Math.sin(a.yaw) + (pz - a.z) * Math.cos(a.yaw)) / Math.max(.1, dist);
    const busy = a.act === A_PHONE || a.act === A_SELFIE || a.act === A_TALK;
    return .09 + .12 * neighbours(a, this._cue.seed) + .14 * hash2(a.seed, 84 + this._cue.seed) +
      .05 * (1 - facing) + (busy ? .14 : 0);
  }

  _holdRail(a, v) {
    if (a.railSlot < 0) return false;
    // A danger overrides a gesture immediately. Return the duty
    // assignment first, so a clear track can recall the same person.
    if (v.type === V_PIT_HIGHFIVE && v.f[4] === this._pit?.vig) {
      const duty = this._vigs[this._pit.vig], k = a.railSlot;
      if (k >= 0 && k < v.n && v.a[k] === a.i && duty.a[v.f[1 + k]] < 0) {
        duty.a[v.f[1 + k]] = a.i; v.a[k] = -1;
        a.vig = duty.i; v = duty;
      }
    }
    if (v.type !== V_PIT) return false;
    a.railWait = 1.1 + .35 * a.seed;
    return true;
  }

  _scare(a, px, py, pz, dist, delay = 0) {
    if (a.role === R_SECURITY && a.propR >= 0) this._releaseReturnBall(a);
    if (a.role === R_VENDOR) this._offCounter(a);
    // A scripted spectator may have been sitting at an exact point. Release the
    // constraint before handing over to locomotion, just as castPlace(h, null) does.
    if (a.set && !isRescueRole(a.role)) { a.set = false; a.roll = 0; a.tread.contacts.fill(0); }
    if (a.vig >= 0) {
      const v = this._vigs[a.vig];
      if (v.active && v.type !== V_MARSHAL && !this._holdRail(a, v)) this._detachFromVig(a, v);
    }
    if (a.attachTo >= 0) this._dismount(a);
    const wait = Math.max(0, dist - FRIGHT_R0) / FRIGHT_V;
    a.panicStage = wait > 0.05 ? 5 : 1;
    a.panicT = wait > 0.05 ? wait : delay + 0.31 + hash2(a.seed, 42) * 0.70;
    a.f_delay = 0; // interrupt a queued entrance too
    a.f_evacStop = NaN;
    a.panicX = px; a.panicZ = pz;
    if (a.railSlot >= 0) a.leaving = false;
    a.hazard = null;
    a.homeX = a.x; a.homeZ = a.z;
    a.reply = 0; a.react = 0; a.reactT = 0;
    a.busy = true;
    a.moving = false; a.pathN = 0; a.pathI = 0;
    this._look(a, L_POINT, px, py, pz);
    this._turnAside(a, px, pz);
    // Fire and other immediate hazards take priority over watching the row.
    a.startle = delay ? delay + (a.panicStage === 5 ? wait : 0) : 0;
    a.coverAt = Infinity;
    if (!a.startle) this._takeCover(a);
  }

  _takeCover(a) {
    a.startle = 0;
    if (a.tread) a.tread.flight = null;
    a.coverAt = this._time + .18;
    const px = a.panicX, pz = a.panicZ, dist = Math.hypot(a.x - px, a.z - pz);
    if (a.propL >= 0 && this._props[a.propL].kind === P_BALLOON) this._releaseProp(a.propL, 1, 0, 0.6, 0);
    for (let k = 0; k < this._props.length; k++) {
      const q = this._props[k];
      if (!q.active || q.owner !== a.i) continue;
      // The pit photographer wears the camera on its strap.
      if (a.railWait && q.kind === P_CAMERA) { this._attachProp(q.gi, a.i, AT_TORSO); continue; }
      if (q.kind !== P_CUP && q.kind !== P_SNACK && q.kind !== P_TRAY && q.kind !== P_LAPTOP && q.kind !== P_TYRE && q.kind !== P_CAMERA) continue;
      const inv = 0.6 / (dist || 1);
      this._releaseProp(k, 2, (a.x - px) * inv, q.kind === P_CUP ? 1.2 : 0.6, (a.z - pz) * inv);
      q.floorY = a.y + (q.kind === P_TYRE ? 0.1 : q.kind === P_CAMERA ? 0.05 : 0.02);
    }
  }

  /** At the front rail there is glass where they would double up: they turn along it first, away from the danger. */
  _turnAside(a, px, pz) {
    a.aside = 0;
    if (a.stand < 0) return;
    const st = this._stands[a.stand];
    if ((a.x - st.ox) * st.fx + (a.z - st.oz) * st.fz >= 0.6) return;
    const e = this._standAlong(a.stand, a.x, a.z) >= this._standAlong(a.stand, px, pz) ? 1 : -1;
    // Leave a shoulder's width for the outside hand when pushing back up.
    a.aside = e; a.asideYaw = Math.atan2(st.rx * e + st.fx * 0.75, st.rz * e + st.fz * 0.75);
  }

  /** Children cling to the nearest grown-up, who shields them and walks them away. */
  _pairUp(fire = false) {
    for (let i = 0; i < MAX_ACTORS; i++) {
      const k = this._actors[i];
      if (!k.active || k.role !== R_KID || !k.panicStage || k.pair >= 0 || k.stand >= 0 && k.vig >= 0) continue;
      if (fire && (!k.hazard || k.panicStage !== 1)) continue;
      let best = null, bd = 4.5 * 4.5;
      for (let j = 0; j < MAX_ACTORS; j++) {
        const a = this._actors[j];
        if (!a.active || a.role === R_KID || !a.panicStage || a.pair >= 0 || a.inPit || a.stand !== k.stand || a.cast !== k.cast || Math.abs(a.y - k.y) > 0.6) continue;
        const dx = a.x - k.x, dz = a.z - k.z, d = dx * dx + dz * dz;
        if (fire && (a.hazard !== k.hazard || a.panicStage !== 1 || d > 1.6 ** 2 ||
          this.casualties.solids.between(a.x, a.z, k.x, k.z, a.y + 0.5))) continue;
        if (d < bd) { bd = d; best = a; }
      }
      if (!best) continue;
      best.pair = i; k.pair = best.i;
      best.f_fall = 0; k.f_fall = 0;
    }
  }

  _openIncident(grade, x, y, z, byPlayer, heldBarrier = false) {
    const inc = this._inc;
    inc.on = true;
    inc.grade = grade;
    inc.heldBarrier = heldBarrier;
    inc.x = x; inc.y = y; inc.z = z;
    inc.t = 0;
    inc.front = FRIGHT_R0; inc.reach = 0;
    inc.byPlayer = byPlayer;
    inc.carX = this._carPos.x; inc.carZ = this._carPos.z;
    inc.awayT = 0; inc.wreck = false; inc.ok = false; inc.clap = 0; inc.glad = 0; inc.okT = 0;
    // hurt is not touched: a second accident does not undo the first
    this._clapT = 0;
    for (let i = 0; i < MAX_ACTORS; i++) if (this._actors[i].solemn) this._actors[i].solemn = 0;
  }

  /** The car is not going to drive on (2) or it is worse than that (3). */
  _onWreck(d) {
    if (!d || !d.pos || !(d.level >= 2)) return;
    const inc = this._inc;
    const far = (inc.x - d.pos.x) * (inc.x - d.pos.x) + (inc.z - d.pos.z) * (inc.z - d.pos.z) > 60 * 60;
    if (!inc.on || far || inc.ok) {
      const y = Number.isFinite(d.pos.y) ? d.pos.y : this._ground(d.pos.x, d.pos.z, 0);
      this._signal(d.pos.x, y, d.pos.z, 265, 10, -1);
      this._openIncident(2, d.pos.x, y, d.pos.z, !!d.byPlayer, !!d.heldBarrier);
      this._stopFun(d.pos.x, d.pos.z, 120);
      this._shock = Math.max(this._shock, 0.7);
    }
    inc.grade = Math.max(inc.grade, 2);
    if (inc.grade === 2 && d.heldBarrier !== undefined) inc.heldBarrier = !!d.heldBarrier;
    inc.wreck = true;
  }

  _driverOk(d, clap, glad = 0) {
    const inc = this._inc;
    if (inc.hurt) return;
    if (!inc.on) { if (d && d.pos) { if (glad > 0) this._rejoice(d.pos.x, d.pos.z, 0.75 * glad, 5); else this._applaud(d.pos.x, d.pos.z, 110, 0.7 * clap, 4.5); } return; }
    if (!inc.ok) { inc.ok = true; inc.okT = 0; inc.clap = clap; inc.glad = glad; }
    else { inc.clap = Math.max(inc.clap, clap); inc.glad = Math.max(inc.glad, glad); }
  }

  /**
   * He is out and nothing has happened to him: those around cheer. It does not start with everybody at once. Those who stand nearest see it
   * first, some take a moment longer to believe it; then arms go up, they jump, punch the air or hug the air out of their lungs, and clap in the end.
   */
  _rejoice(x, z, amt, dur) {
    if (!(amt > 0) || this._inc.hurt || this._quiet.on) return;
    if (!this._signal(x, this._inc.y, z, GLAD_R, dur, amt)) return;
    this._clapX = x; this._clapZ = z; this._clapR = GLAD_R; this._clapAmt = amt; this._clapT = dur + 4;
    this.joyAt.x = x; this.joyAt.y = this._inc.y + 1; this.joyAt.z = z;
    this._gladN = this._gladN % 1000 + 1; this._gladT = 0; this._gladDur = dur; this._gladAmt = amt;
  }

  _stepJoy(dt) {
    const on = this._gladT < this._gladDur && this._gladAmt > 0 && !this._inc.hurt && !this._quiet.on && !this._inc.on;
    this.joy += clamp((on ? this._gladAmt : 0) - this.joy, -0.3 * dt, 1.4 * dt);
    if (!(this._gladAmt > 0)) return;
    this._gladT += dt;
    if (!on && this._gladT < this._gladDur || this._gladT > this._gladDur + 6) { this._gladAmt = 0; return; } // something else has happened, or it is over
    for (let i = 0; i < MAX_CROWD; i++) {
      const a = this._actors[i];
      if (!a.active || a.panicStage || a.dodge || a.attachTo >= 0 || a.exiting || a.taken || a.cast || isRescueRole(a.role) || a.role === R_MARSHAL || a.role === R_SECURITY || !this._canReact(a)) continue;
      const own = a.seed * 9.17 % 1;
      if (a.gladN === this._gladN) { // and when the arms get tired they clap
        if (a.glad === 1 && a.reactT < 0.12 && a.react) { a.glad = 2; a.react = A_CLAP; a.reactT = 2.2 + 2.6 * own; }
        continue;
      }
      const dx = a.x - this._clapX, dz = a.z - this._clapZ, d = Math.sqrt(dx * dx + dz * dz);
      if (d > GLAD_R || this._gladT < 0.15 + d / 90 + 1.3 * own * own) continue;
      a.gladN = this._gladN; a.glad = 1;
      const pick = a.seed * 5.31 % 1, feet = a.stand < 0 && !a.moving, much = this._gladAmt;
      let ra = pick < 0.30 * much ? A_JUMP : pick < 0.56 ? A_CHEER : pick < 0.72 ? A_FIST : pick < 0.80 ? A_THUMBS_UP : A_CLAP;
      if (pick > 0.88 && feet && this._handsFree(a)) ra = A_RELIEF; else if (ra === A_JUMP && pick > 0.12 && feet && this._handsFree(a)) ra = A_JOY;
      if (a.role === R_PHOTOG) ra = A_THUMBS_UP;
      a.react = ra; a.reactT = ra === A_RELIEF ? feelTime("relief") * 1.1 : ra === A_JOY ? Math.max(feelTime("joy"), 3) : 2.6 + 3.2 * own * much;
      a.solemn = 2;
      this._look(a, L_POINT, this._clapX, this._inc.y, this._clapZ);
      a.faceMode = FM_LOOK;
    }
  }

  /** Relief: everybody near who saw it claps for a while. */
  _applaud(x, z, r, amt, dur) {
    if (!(amt > 0) || this._inc.hurt || this._quiet.on) return;
    if (!this._signal(x, this._inc.y, z, r, dur, amt * 0.6)) return;
    this._clapX = x; this._clapZ = z; this._clapR = r; this._clapAmt = amt; this._clapT = dur;
    for (let i = 0; i < MAX_CROWD; i++) {
      const a = this._actors[i];
      if (!a.active || a.panicStage || a.dodge || a.attachTo >= 0 || a.exiting || !this._canReact(a) || isRescueRole(a.role)) continue;
      const dx = a.x - x, dz = a.z - z;
      if (dx * dx + dz * dz > r * r || a.seed > 0.92) continue;
      const act = a.seed > 0.78 && amt > 0.6 ? A_THUMBS_UP : a.seed < 0.16 && a.solemn === 2 && a.stand < 0 && !a.moving && this._handsFree(a) ? A_RELIEF : A_CLAP;
      const wait = 0.12 + Math.hypot(dx, dz) / 105 + 0.64 * neighbours(a, this._cue.seed) + 0.56 * hash2(a.seed, this._cue.seed);
      this._respond(a, act, wait, act === A_RELIEF ? feelTime("relief") * 1.1 : dur * (0.52 + 0.54 * a.seed));
      a.solemn = 2;
      this._look(a, L_POINT, x, this._inc.y, z);
      a.faceMode = FM_LOOK;
    }
  }

  _stepIncident(dt) {
    const inc = this._inc;
    let want = 0;
    if (inc.on) {
      inc.t += dt;
      if (inc.front < inc.reach) {
        inc.front = Math.min(inc.reach, FRIGHT_R0 + FRIGHT_V * inc.t);
        if (this._panicPos.x === inc.x && this._panicPos.z === inc.z) this._panicR = inc.front;
      }
      const burning = this.heatNear(inc.x, inc.z, 60);
      const me = this._cars[0];
      if (inc.hurt) { inc.ok = false; inc.okT = 0; } // quiet until everybody has been looked after; with a death until the restart
      else if (!inc.ok) {
        // A car that drives away says it all; otherwise they wait for the crews, or in the end for nothing
        if (inc.byPlayer && inc.t > 2 && me.on && me.speed > 7) inc.awayT += dt; else inc.awayT = 0;
        if (inc.awayT > (inc.wreck ? 3 : 1.6)) { inc.ok = true; inc.okT = 0; inc.clap = 0.55; }
        else if (inc.t > (inc.wreck ? 150 : inc.byPlayer ? 45 : 18)) { inc.ok = true; inc.okT = 0; inc.clap = 0; }
      } else inc.okT += dt;
      if (inc.ok && !burning && inc.t > 3 && inc.okT > 0.4) {
        const glad = inc.glad;
        if (!(glad > 0)) this._applaud(inc.x, inc.z, 150, inc.clap, 4.5 + this._rand() * 2.5);
        this._closeIncident();
        if (glad > 0) { this._rejoice(inc.x, inc.z, glad, 5.5 + this._rand() * 2); this._shock *= 0.3; }
      } else if (inc.t > 1.8 || inc.hurt) want = inc.hurt ? clamp(inc.hurtT / 8 - 0.4, 0.2, 1) : !inc.ok ? (inc.t > 25 ? 0.75 : 1) : 0.4;
    }
    // Keep the scene distinct from a new impact or a passing car. Its
    // location survives the brief alarm, until there is news of the driver.
    const watch = this._reaction.watch;
    if (inc.on && !inc.ok && inc.t > 4) {
      watch.x = inc.x; watch.y = inc.y + .6; watch.z = inc.z;
      watch.w = Math.min(1, (inc.t - 4) * .5);
    } else watch.w = Math.max(0, watch.w - dt * .65);
    this._stepJoy(dt);
    this.hush += clamp(want - this.hush, (this.joy > 0 ? -2 : -0.9) * dt, 0.8 * dt);
    // Silence runs through the stands from the place itself; after half a minute people begin to sit down
    const quiet = this._quiet;
    if (inc.hurt) inc.hurtT += dt;
    if (quiet.on) quiet.t += dt;
    const since = Math.max(inc.hurt ? inc.hurtT : 0, quiet.on ? quiet.t : 0);
    if (since > 0) { this._mournAt = quiet.on && quiet.t === since ? quiet : inc; this._mournR = Math.min(1500, since * 32); }
    const mourn = since > 0 ? Math.min(1, since) + clamp((since - 30) / 40, 0, 1) : 0;
    this._mourn += clamp(mourn - this._mourn, -0.35 * dt, dt);
    if (this._clapT > 0) {
      this._clapT -= dt;
      this.applause += clamp(this._clapAmt - this.applause, -0.7 * dt, 2.2 * dt);
    } else this.applause = Math.max(0, this.applause - 0.6 * dt);
    if (this.hush > 0.02) this._shock = Math.max(this._shock, 0.32 * this.hush);
  }

  /** Over: some of those who ran drift back, the rest have had enough for today. */
  _closeIncident() {
    this._inc.on = false;
    for (let i = 0; i < MAX_CROWD; i++) {
      const a = this._actors[i];
      if (!a.active || a.panicStage || a.dodge) continue;
      if (a.solemn === 1) { a.solemn = 2; a.reactT = Math.min(a.reactT, 0.3 + a.seed * 1.4); }
      if (!Number.isFinite(a.homeX) || !a.leaving || a.exiting || a.moving || a.returned) continue;
      if (a.seed * 7.7 % 1 > 0.55) continue;
      a.returned = true;
      a.leaveT = 0; a.leaveWait = 25 + a.seed * 20;
      const p = this._v3;
      this._setAct(a, A_IDLE);
      a.lookMode = L_NONE;
      if (a.stand >= 0) {
        // They spread out along the top while waiting. After the all-clear
        // take the stairs beside them, then walk along their original row.
        const st = this._stands[a.stand], ax = this._aisleNear(a.stand, this._standAlong(a.stand, a.x, a.z));
        const lz = (a.homeX - st.ox) * st.fx + (a.homeZ - st.oz) * st.fz, row = clamp(Math.floor(lz / st.stepD), 0, st.tiers - 1), lane = a.seed < 0.5 ? -0.24 : 0.24;
        this._topPt(a.stand, ax + lane, p); this._queue(a, p.x, p.y, p.z);
        this._aislePt(a.stand, ax, row, lane, p); this._queue(a, p.x, p.y, p.z);
        const lx = this._standAlong(a.stand, a.homeX, a.homeZ);
        this._rowPt(a.stand, lx, row, p); this._queue(a, p.x, p.y, p.z);
      } else {
        const u = 0.5 + 0.35 * a.seed, x = a.x + (a.homeX - a.x) * u, z = a.z + (a.homeZ - a.z) * u;
        this._queue(a, x, this._floor(a, x, z), z);
      }
      a.speed = 0.95 + a.seed * 0.3;
      a.faceMode = FM_MOVE;
    }
  }

  /** Is this a place where people have just seen something terrible, or are standing beside a fire? */
  _solemnAt(x, z) {
    const inc = this._inc;
    if (inc.hurt > 1 || this._quiet.on) return true; // somebody has died, or a driver is badly hurt: nobody cheers anywhere
    if (inc.on && inc.grade >= 2 && (inc.x - x) * (inc.x - x) + (inc.z - z) * (inc.z - z) < SOLEMN_R * SOLEMN_R) return true;
    return !!this.heatNear(x, z, 70);
  }

  /** Look over there for a moment without stopping what they are doing. */
  _turnHeads(x, y, z, r, dur) {
    for (let i = 0; i < MAX_ACTORS; i++) {
      const a = this._actors[i];
      if (!a.active || a.taken || a.panicStage || a.dodge || isRescueRole(a.role) || a.f_ground && a.act === A_NAP || a.act === A_LIE) continue;
      const dx = a.x - x, dz = a.z - z;
      if (dx * dx + dz * dz > r * r) continue;
      const d = Math.sqrt(dx * dx + dz * dz), seed = this._cue.seed;
      a.reply = 0;
      if (a.react && !a.solemn) {
        a.react = 0; a.reactT = 0;
        if (a.autoProp >= 0 && !a.cast) this._handProp(a, null, true);
      }
      a.gazeX = x; a.gazeY = y + 0.5; a.gazeZ = z;
      a.gazeCar = null;
      a.gazeWait = d < 1 ? 0 : 0.045 + 0.23 * neighbours(a, seed) + 0.22 * hash2(a.seed, seed + 1) + d / 315;
      a.gazeT = dur * (0.66 + 0.43 * hash2(a.seed, seed + 2));
    }
  }

  /** What somebody who saw it does until they know: hands to the mouth or the head, pointing, filming, turning away. */
  _grieve(a) {
    const inc = this._inc;
    if (a.solemn === 1 && !a.react && inc.t > 8) { a.solemn = 0; a.grief++; } // one feeling gives way to the next
    if (a.solemn === 1 || a.react || inc.t < 2.1 + a.seed * 1.6 || !this._canReact(a) || a.exiting || isRescueRole(a.role) || a.role === R_VENDOR || a.role === R_SECURITY) return;
    const dx = a.x - inc.x, dz = a.z - inc.z;
    if (dx * dx + dz * dz > 125 * 125) return;
    a.solemn = 1;
    const r = (a.seed * 31.7 + a.grief * 0.37) % 1;
    this._look(a, L_POINT, inc.x, inc.y + 0.4, inc.z);
    if (!a.moving) a.faceMode = FM_LOOK;
    const near = dx * dx + dz * dz < 60 * 60, free = this._handsFree(a);
    a.reactT = 14 + 16 * hash2(a.seed, a.grief);
    if (inc.hurt && near && free) { // somebody lies there: this goes deeper
      if (r < (inc.hurt > 1 ? 0.2 : 0.12) && a.stand < 0 && !a.moving && a.role !== R_KID && a.pair < 0 && this._roomToKneel(a)) { a.react = A_KNEES; a.reactT += 14; return; }
      if (r < 0.38) { a.react = A_SOB; return; }
      if (r < 0.54) { a.react = A_NERVES; return; }
    }
    if (r < 0.2) a.react = A_COVER_MOUTH;
    else if (r < 0.34) a.react = A_HANDS_HEAD;
    else if (r < 0.47) a.react = free ? A_NERVES : A_HANDS_HEAD;
    else if (r < 0.6 && !inc.hurt) { a.react = A_POINT; a.reactT = 4 + a.seed * 3; a.solemn = 0; a.grief++; }
    else if (r < 0.74 && !inc.hurt && this._handProp(a, CAST_PROP.PHONE, true)) a.react = A_PHONE;
    else if (r < 0.85 && !a.moving) { a.react = A_TURN_AWAY; a.faceMode = FM_YAW; a.faceYaw = Math.atan2(-dx, -dz) + (a.seed < 0.5 ? -1.9 : 1.9); }
    else a.react = A_ARMS_CROSSED;
  }

  /** Nothing in the hands and nobody on the shoulders. */
  _handsFree(a) { return a.propR < 0 && a.propL < 0 && a.attachTo < 0 && a.role !== R_KID && a.act !== A_SIT; }
  /** Room to go down on both knees: nobody and nothing within an arm's length. */
  _roomToKneel(a) {
    for (let i = 0; i < MAX_ACTORS; i++) { const o = this._actors[i]; if (o !== a && o.active && (o.x - a.x) * (o.x - a.x) + (o.z - a.z) * (o.z - a.z) < 1) return false; }
    return !this.casualties.solids.hit(a.x, a.z, 0.75);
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
      if (!v.active || (v.type !== V_SECURITY_RUN && !V_DROPS_ON_CAUTION[v.type])) continue;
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
    if (h.ride && a.lift > 0 && a.posed && !a.zeroed) {
      const f = a.fr;
      const down = a.setDown = a.ridePose;
      down.x = f[F_PELV + 9]; down.y = f[F_PELV + 10]; down.z = f[F_PELV + 11];
      down.pitch = h.fin[SB]; down.roll = h.fin[SR]; down.lift = a.lift;
      down.bx = Math.sin(h.yaw); down.bz = Math.cos(h.yaw);
      // Carry the same clock through the release, even when these slots
      // are drawn in reverse order or one skips a distant frame.
      down.release = a.time;
      h.ride.release = h.time;
      h.ride.lift = down.lift;
    }
    a.x = h.x + Math.cos(h.yaw) * 0.45;
    a.z = h.z - Math.sin(h.yaw) * 0.45;
    a.y = h.y;
    a.stand = h.stand;
    h.ride = null;
    if (h.act === A_CARRY_KID) this._setAct(h, A_IDLE);
  }

  _detachFromVig(a, v) {
    if (v.type === V_AUTOGRAPH && (v.a[0] === a.i || v.a[1] === a.i)) leaveProgramme(a);
    if (v.type === V_SECURITY_RUN && v.a[1] === a.i) releaseSleeve(a);
    if (v.type === V_VENDOR) {
      this._cancelSale(v);
      this._offCounter(a);
      if (a.propL >= 0 && this._props[a.propL].kind === P_TRAY) {
        const tray = this._props[a.propL];
        this._releaseProp(tray.gi, 2, Math.sin(a.yaw) * 0.65, 0.14, Math.cos(a.yaw) * 0.65);
        tray.floorY = a.y + 0.014;
      }
    }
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
    const fresh = !f.active || f.id !== d.id;
    f.active = true;
    f.id = d.id ?? null;
    f.x = p.x; f.y = Number.isFinite(p.y) ? p.y : this._ground(p.x, p.z, 0); f.z = p.z;
    f.radius = clamp(Number.isFinite(d.radius) ? d.radius : 2.5, 0.5, 12);
    f.dur = clamp(Number.isFinite(d.durationSec) ? d.durationSec : 24, 3, 180);
    if (fresh) {
      f.t = 0; f.waitT = 0; f.level = 1; f.vig = -1; f.gap = 0; f.source = null;
      const fires = this._effects?.getWorldFires?.();
      if (fires && f.id != null) for (const source of fires) if (source.active && source.id === f.id) f.source = source;
      const engine = this._engine;
      if (engine.active && Math.hypot(engine.x - f.x, engine.z - f.z) < 3) {
        // The engine ignited a patch of ground below it. Keep the gap open
        // without making the same people startle and run a second time.
        f.gap = engine.gap; f.age = engine.age; engine.gap = 0; engine.active = false;
      } else this._seeFire(f);
    }
    if (this.externalRescue) return;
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

  /** Nearest live fire. Camp scripts borrow the position for one frame. */
  heatNear(x, z, range) {
    let near = null, best = range * range;
    for (let i = 0; i <= MAX_FIRES; i++) {
      const f = this._hazards[i];
      if (!f.active) continue;
      const d = (f.x - x) ** 2 + (f.z - z) ** 2;
      if (d < best) { best = d; near = f; }
    }
    return near;
  }

  _seeFire(f) {
    this._clapT = this._gladAmt = 0;
    this._stopFun(f.x, f.z, 120);
    if (this._signal(f.x, f.y, f.z, 240, 10, -1.1) && !this._inc.hurt && !this._quiet.on) this._reactAll(A_GASP, 3, 165, f.x, f.z, L_POINT);
  }

  _stepFires(dt) {
    let n = 0;
    for (let i = 0; i < MAX_FIRES; i++) {
      const f = this._fires[i];
      if (!f.active) continue;
      f.t += dt;
      // Suppression by a rescue crew can end a real blaze well before its
      // nominal expiry. Pooled effects may reuse the same slot for another id.
      if (f.source && (!f.source.active || f.source.id !== f.id)) f.level = 0;
      if (f.t > f.dur || f.level <= 0) { f.active = false; f.id = f.source = null; continue; }
      n++;
      if (!this.externalRescue && f.vig < 0 && f.level > 0.1) {
        f.waitT += dt;
        if (f.waitT > 2) { f.waitT = 0; this._startMarshals(f.x, f.y, f.z, i); }
      }
      const heat = 0.55 * f.level;
      if (this._panicHold <= 0 && this._panic < heat) this._raisePanic(f.x, f.y + 0.8, f.z, heat, 0.4, 7 + f.radius * 1.6);
    }
    // A parked engine may flare up long after the car stopped. There need
    // not be a ground fire, a new impact or even a stand beside it.
    const engine = this._engine;
    const p = this._hasCar && this._carSpeed < 3 && this._effects?.getEngineFirePos?.(this._v4);
    let lit = p && Number.isFinite(p.x + p.y + p.z);
    if (lit) for (let i = 0; i < MAX_FIRES; i++) {
      const f = this._fires[i];
      if (f.active && (f.x - p.x) ** 2 + (f.z - p.z) ** 2 < 9) { lit = false; break; }
    }
    if (lit) {
      const fresh = !engine.active;
      if (fresh && Math.hypot(engine.x - p.x, engine.z - p.z) > 4) engine.gap = 0;
      engine.x = p.x; engine.y = p.y; engine.z = p.z; engine.active = true;
      if (fresh) this._seeFire(engine);
      n++;
    } else engine.active = false;
    const inc = this._inc, wreck = this._wreck;
    // A catch calls for attention without an evacuation on the spectator
    // side. Real fires, loose pieces and moving cars still get checked.
    wreck.active = inc.on && !inc.ok && !inc.heldBarrier && (inc.wreck || inc.t < 3);
    if (wreck.active) {
      if (Math.hypot(wreck.x - inc.x, wreck.z - inc.z) > 4) wreck.gap = 0;
      wreck.x = inc.x; wreck.y = inc.y; wreck.z = inc.z;
    }
    for (let i = 0; i < this._hazards.length; i++) {
      const f = this._hazards[i], was = f.gap;
      if (!f.active && was === 0) continue;
      f.clear = f.radius + (f === wreck ? 1.2 : 1.9);
      f.age = was > 0 ? f.age + dt : 0;
      f.gap = f.active ? Math.min(1, was + dt / (0.72 + 0.36 * f.clear)) : Math.max(0, was - dt / (2 + 0.8 * f.clear));
      if (f.active) f.peak = f.gap;
      f.rate = (f.gap - was) / dt;
    }
    this._stats.fires = n;
    this._alarmed = n > 0 || this._panic > 0.15;
  }

  /** Check after the director and casualty system have chosen their actors.
   * This catches somebody walking in later, not just witnesses at ignition. */
  _keepBack() {
    let pair = false;
    for (let k = 0; k < CARE0; k++) {
      const a = this._actors[k];
      if (!a.active || a.taken || a.dodge || isRescueRole(a.role)) continue;
      const galley = a.role === R_VENDOR && a.anchor?.booth?.truck && Number.isFinite(a.deck);
      if (Number.isFinite(a.deck) && !galley && a.railSlot < 0) continue;
      const leaving = a.panicStage && a.hazard?.active && a.hazard !== this._wreck;
      if (leaving && this._stats.fires === 1) continue;
      let danger = null, gap = Infinity, dist = 0;
      for (let i = 0; i < this._hazards.length; i++) {
        const f = this._hazards[i];
        if (!f.active || (f === this._wreck && a.panicStage) || Math.abs(a.y - f.y) > 2.8) continue;
        const d2 = (a.x - f.x) ** 2 + (a.z - f.z) ** 2;
        if (d2 > (f.clear + .75) ** 2) {
          if (a.railSlot < 0) continue;
          // The people farther along the same walkway have to make
          // room too. Test the stretch occupied by the whole team.
          const p = this._pit;
          const along = (f.x - p.bx) * p.tx + (f.z - p.bz) * p.tz;
          const x = clamp(along, p.flagsFirst ? p.flagStart : p.station + PIT_WALL[0], p.photo);
          const z = (f.x - p.bx) * p.fx + (f.z - p.bz) * p.fz - p.wallShift;
          if ((along - x) ** 2 + (z + 5.2) ** 2 > (f.clear + .75) ** 2) continue;
        }
        const d = Math.sqrt(d2);
        if (d - f.clear < gap) { gap = d - f.clear; dist = d; danger = f; }
      }
      if (!danger) continue;
      // A short walkway can end inside the warning margin. Watching
      // from cover is safer than starting the same run over and over.
      if (a.railSlot >= 0 && (a.leaving || a.railWait > 0) && !a.panicStage && !a.moving && Math.hypot(danger.x - a.panicX, danger.z - a.panicZ) < .4) {
        // There may be no clear standing place between the two
        // command stands. Stay low until the warning passes.
        if (gap < 0 && a.railWait) this._setAct(a, A_DUCK);
        else if (gap < 0) { a.react = A_DUCK; a.reactT = .42; a.reply = 0; }
        continue;
      }
      if (galley && a.anchor.booth.available()) {
        if (a.vig >= 0) this._endVignette(this._vigs[a.vig], false);
        a.react = A_DUCK; a.reactT = 1.2;
        this._look(a, L_POINT, danger.x, danger.y, danger.z);
        continue;
      }
      // A second fire may cut across the escape route. Keep going until
      // it is clearly closer, to avoid oscillating between two directions.
      if (leaving && (a.hazard === danger || gap > Math.hypot(a.hazard.x - a.x, a.hazard.z - a.z) - a.hazard.clear - 0.6)) continue;
      if (a.set && a.y > this._ground(a.x, a.z, a.y) + DECK_H) continue;
      // New flames can arrive halfway through a fall or an evacuation.
      // Retarget the existing action without standing up in one frame,
      // dropping a child's hand or taking another startled step in place.
      if (a.panicStage >= 2 && a.panicStage !== 5) {
        const other = a.pair >= 0 ? this._actors[a.pair] : null;
        a.hazard = danger; a.panicX = danger.x; a.panicZ = danger.z;
        if (other) {
          other.hazard = danger; other.panicX = danger.x; other.panicZ = danger.z;
          if (a.panicStage === 7) a.panicT = other.panicT = Math.min(0.3, a.panicT);
        }
        const lead = a.panicStage === 8 ? other : a;
        if (lead?.panicStage === 4) {
          lead.moving = false; lead.pathN = lead.pathI = 0;
          this._startFlee(lead);
          if (other) lead.speed = 2.3 + 0.4 * lead.seed;
        }
        continue;
      }
      this._scare(a, danger.x, danger.y, danger.z, dist);
      a.hazard = danger; a.f_fall = 0;
      a.panicStage = 1; a.panicT = 0.11 + 0.22 * hash2(a.seed, 51) + 0.045 * dist;
      if (a.role === R_KID && a.pair < 0) pair = true;
    }
    if (pair) this._pairUp(true);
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
        this._pitPt(this._pit.photo, -5.12, this._v1); // beside the camera of the stop, not in its picture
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
  _startAmbient(type, forced, order = 0) {
    if (type === V_WAVE) return this._startWave();
    if (type === V_SCUFFLE && (this._celebrateT > 0 || this._securityBusy())) return -1;
    if (type === V_SPILL) {
      if (this._subdued || this._inc.on || this._inc.hurt || this._quiet.on || this._stats.fires) return -1;
      if (!forced && this._rand() < .78) order = 1 + Math.floor(3 * this._rand());
    }
    const mask = order ? K_AISLE : V_MASK[type];
    const anc = this._pickAnchor(mask, type === V_BEACHBALL || type === V_HAT || type === V_LATE, forced ? 1e9 : 95, type === V_VENDOR || type === V_SPILL);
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
      case V_SCUFFLE: ok = this._sScuffle(v, forced); break;
      case V_PHOTOG: ok = this._sPhotog(v); break;
      case V_PHONES: ok = this._sPhones(v); break;
      case V_VENDOR: ok = this._sVendor(v); break;
      case V_SPILL: ok = order ? this._sSnack(v, order) : this._sSpill(v, forced); break;
      case V_BEACHBALL: ok = this._sBeachBall(v); break;
      case V_CELEBRATE: ok = this._sCelebrate(v); break;
      case V_HAT: ok = this._sHat(v); break;
      case V_LATE: ok = this._sLate(v); break;
      case V_HELI: ok = this._sHeli(v); break;
      case V_SHOULDERS: ok = this._sShoulders(v); break;
      case V_NAPPER: ok = this._sNapper(v); break;
      case V_PICNIC: ok = this._sPicnic(v); break;
      case V_FRISBEE: ok = this._sFrisbee(v); break;
      case V_RADIO: ok = this._sRadio(v); break;
      case V_DOG: ok = this._sDog(v); break;
      case V_SLEEPER: ok = this._sSleeper(v); break;
      case V_MAP: ok = this._sMap(v); break;
      case V_AUTOGRAPH: ok = this._sAutograph(v); break;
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
    if (anc.kind === K_FRONT) return this._frontPt(v.stand, v.lx + clamp(offX, -anc.frontHalf, anc.frontHalf), out);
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

  _securityQuiet() {
    return this._subdued || this._alarmed || this._inc.on || this._inc.hurt ||
      this._quiet.on || this._wreck.active || this._stats.fires || this._fires.some(f => f.active) ||
      this.hush > 0.1 || this._mourn > 0.02;
  }

  // A spill can reserve a steward before it turns into a dispute.
  _securityBusy(except = null) {
    return this._securityQuiet() || this._vigs.some(v => v.active && v !== except &&
      (v.type === V_SECURITY_RUN || v.type === V_SCUFFLE || v.response?.guard));
  }

  _startSecurity(forced) {
    if (this._securityBusy()) return -1;
    let slots = 0;
    for (let i = 0; i < MAX_CROWD && slots < 3; i++) if (!this._actors[i].active) slots++;
    if (slots < 3) return -1;
    const anc = this._pickAnchor(K_FAN | K_BANK | K_RAIL, false, forced ? 1e9 : 85);
    if (!anc || (this._bias && Math.hypot(anc.x - this._biasX, anc.z - this._biasZ) > 20)) return -1;
    const v = this._allocVig(V_SECURITY_RUN, true);
    if (!v) return -1;
    if (!freeConcourse(this, anc, v) || (!forced && this._inView(v.x, v.y + 1, v.z, 50))) return this._abortVig(v);
    v.anchor = anc;
    v.yaw = anc.yaw + (this._rand() < 0.5 ? -1 : 1) * Math.PI * 0.5;
    v.k = this._rand() < 0.28 ? 1 : 0;
    // Solve the runner first. The grip uses the current shoulder position.
    const dx = Math.sin(v.yaw), dz = Math.cos(v.yaw);
    for (let i = 0; i < 3; i++) {
      const start = i === 0 ? -4.7 : i === 1 ? -6.6 : -7.25;
      const side = i === 0 ? 0 : i === 1 ? 0.69 : -0.82;
      const x = v.x + dx * start + dz * side, z = v.z + dz * start - dx * side;
      const id = this._spawn(i ? R_SECURITY : R_FAN, x, this._ground(x, z, v.y), z, v.yaw, v);
      if (id < 0) return this._abortVig(v);
      const a = this._actors[id];
      a.busy = true;
      this._setAct(a, A_RUN, true);
      if (i) { a.lookMode = L_ACTOR; a.lookRef = v.a[0]; }
      this._securityLeg(v, a, i, false);
    }
    this._beginVig(v);
    this._stats.securityDispatches++;
    this._runAt = Infinity;
    return v.i;
  }

  _securityLeg(v, a, i, walk) {
    const dx = Math.sin(v.yaw), dz = Math.cos(v.yaw);
    const side = i === 0 ? 0 : i === 1 ? 0.69 : -0.82;
    const along = (walk ? 6.9 : 1.15) - (i === 0 ? 0 : i === 1 ? 0.22 : 0.89);
    const x = v.x + dx * along + dz * side, z = v.z + dz * along - dx * side;
    this._moveTo(a, x, this._ground(x, z, a.y), z, 0);
  }

  _tSecurity(v, dt) {
    const runner = this._A(v, 0), guard = this._A(v, 1), second = this._A(v, 2);
    let stop = this._securityQuiet();
    for (let i = 0; i < 3; i++) {
      const a = this._A(v, i);
      if (!a || a.taken || a.dodge || a.panicStage) stop = true;
    }
    if (v.total >= v.f[1]) {
      v.f[1] = v.total + 0.14;
      if (obstructed(this, v)) stop = true;
    }
    if (stop) {
      this._endVignette(v, false);
      return false;
    }
    if (v.phase === 0) {
      runner.lookRef = guard.i;
      runner.lookMode = v.t > 0.51 && v.t < 1.17 ? L_ACTOR : L_NONE;
      followRun(this, v, dt);
      v.f[0] = clamp((v.t - 1.66) / 0.57, 0, 1);
      if (v.t > 2.32) {
        v.phase = 1;
        arrestStep(runner, false, v.k);
        arrestStep(guard, true, v.k);
        this._setAct(runner, A_POSE);
        this._setAct(guard, A_POSE);
      }
    } else if (v.phase === 1) {
      followRun(this, v, dt);
      if (v.t > 3.05) {
        this._setAct(second, A_WALK);
        second.faceMode = FM_YAW; second.faceYaw = v.yaw + 0.56;
      }
      if (v.k) {
        // A shorter guide starts up sooner. A taller guide stays low long
        // enough for the runner to get a foot under their weight.
        const rise = 3.84 + clamp(1.5 * (guard.scale - runner.scale) + guard.y - runner.y, -0.16, 0.15);
        if (v.t > rise) this._setAct(guard, A_WALK);
        if (v.t > 3.64) this._setAct(runner, A_WALK);
      }
      if (v.t > (v.k ? 4.56 : 3.69)) {
        v.phase = 2; v.t = 0;
        for (let i = 0; i < 3; i++) {
          const a = this._A(v, i);
          this._setAct(a, A_WALK);
          a.faceYaw = v.yaw;
          this._securityLeg(v, a, i, true);
        }
      }
    } else {
      followRun(this, v, dt);
      v.f[0] = clamp((6.10 - v.t) / 0.47, 0, 1);
      guard.lookMode = v.t < 0.64 || v.t > 4.2 && v.t < 5.76 ? L_ACTOR : L_NONE;
      second.lookMode = v.t < 1.56 || v.t > 3.23 && v.t < 4.34 ? L_ACTOR : L_NONE;
      if (v.t > 6.15) return true;
    }
    return false;
  }

  _sScuffle(v, forced) {
    const p = this._v1, st = this._stands[v.stand];
    const stage = st ? null : stagePair(this, v, true, forced);
    if (!st && !stage) return false;
    if (st) {
      // Keep all three people in the same aisle. The upper spectator
      // can follow the steward without crossing the other spectator.
      if (st.tiers < 8) return false;
      this._pickRow(v, st.tiers === 8 ? 0 : 1, 7);
      for (let i = v.row; i < st.tiers; ++i) {
        this._vendorStep(v, i, p);
        if (!clearCast(this, v, p.x, p.z, 0.89, p.y) ||
            (!forced && (i <= v.row + 1 || i === st.tiers - 1) && this._inView(p.x, p.y + 1, p.z, 50))) return false;
      }
      this._vendorStep(v, v.row + 1, p);
    } else p.copy(stage.a);
    const A = this._spawn(R_FAN, p.x, p.y, p.z, v.yaw, v);
    if (st) this._vendorStep(v, v.row, p);
    else p.copy(stage.b);
    const B = this._spawn(R_FAN, p.x, p.y, p.z, v.yaw, v);
    if (A < 0 || B < 0) return false;
    const a = this._actors[A], b = this._actors[B];
    const r = v.response = pairFrame(a, b);
    if (st) {
      const step = row => this._vendorStep(v, row, p).clone();
      const top = st.tiers - 1, start = step(top);
      const S = this._spawn(R_SECURITY, start.x, start.y, start.z, v.yaw, v);
      if (S < 0) return false;
      this._actors[S].busy = true;
      r.guard = { start, stop: step(v.row + 2), hold: step(top - 1) };
    } else if (!this._reserveGuard(v, a, b, stage.route)) return false;
    a.busy = b.busy = true;
    this._faceEachOther(a, b);
    this._setAct(a, A_ARGUE); this._setAct(b, A_TALK);
    a.lookMode = b.lookMode = L_ACTOR;
    a.lookRef = B; b.lookRef = A;
    a.faceMode = b.faceMode = FM_LOOK;
    // The director shortens this to the approaching driver's arrival.
    // A short cap can dispatch the steward while the stand is still distant.
    v.f[0] = 4.2 + this._rand() * 1.2;
    return true;
  }

  _sPhotog(v) {
    const p = this._v1;
    // A stepping photographer needs an extra half stride at each end.
    const reach = v.anchor.kind === K_FRONT ? v.anchor.frontHalf - .4 : 1;
    this._spot(v, (this._rand() - 0.5) * 2 * reach, 0, 0, p);
    const ph = this._spawn(R_PHOTOG, p.x, p.y, p.z, v.yaw, v);
    if (ph < 0) return false;
    const a = this._actors[ph];
    const cam = this._vigProp(v, this._allocProp(P_CAMERA, ph, AT_TORSO));
    if (cam < 0) return false;
    a.camera = this._props[cam];
    a.camera.lens.lift = a.camera.lens.speed = 0;
    a.camera.lens.eye = .2; a.camera.lens.depth = .133; a.camera.lens.grip = 0;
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
    const spacing = v.anchor.kind === K_FRONT ? Math.min(.75, 2 * v.anchor.frontHalf / (n - 1)) : .75;
    this._pickRow(v, 0, 1);
    for (let k = 0; k < n; k++) {
      const aisle = v.anchor.kind === K_AISLE;
      this._spot(v, aisle ? (k % 2 ? 0.28 : -0.28) : (k - (n - 1) * 0.5) * spacing, 0, aisle ? Math.floor(k / 2) : 0, p);
      const ai = this._spawn(this._rand() < 0.15 ? R_KID : R_FAN, p.x, p.y, p.z, v.yaw + (this._rand() - 0.5) * 0.4, v);
      if (ai < 0) return k > 0;
      const ph = this._allocProp(P_PHONE, ai, AT_HAND_R);
      if (ph >= 0) {
        this._props[ph].portrait = true;
        this._vigProp(v, ph);
      }
      this._setAct(this._actors[ai], ph >= 0 ? A_PHONE_LOW : A_IDLE);
    }
    v.f[0] = 22 + this._rand() * 8;
    v.f[1] = this._rand() < 0.55 ? n - 1 : -1; // selfie taker
    return true;
  }

  // Walk along the open centre of the steps. The adjacent handrails
  // are only 1.10 m apart and the last row still has seats either side.
  _vendorStep(v, row, out, side = 0) {
    const st = this._stands[v.stand];
    return this._standPt(v.stand, v.lx + side, (row + 1) * st.stepH, row * st.stepD + (row === v.row ? 0.34 : 0.22), out);
  }

  _sVendor(v) {
    const booth = v.anchor.booth;
    let staff, buyer;
    if (booth) {
      if (!booth.available()) return false;
      const p = booth.approach, s = booth.staff;
      staff = this._spawn(R_VENDOR, s[0], s[1], s[2], booth.yaw, v);
      buyer = this._spawn(R_FAN, p[0], p[1], p[2], v.yaw, v);
      v.k = 1;
    } else {
      const p = this._v1;
      v.row = v.anchor.pickup;
      this._vendorStep(v, this._stands[v.stand].tiers - 1, p);
      staff = this._spawn(R_VENDOR, p.x, p.y, p.z, v.yaw, v);
      this._vendorStep(v, v.row, p);
      buyer = this._spawn(R_FAN, p.x, p.y, p.z, v.yaw, v);
    }
    if (staff < 0 || buyer < 0) return false;
    const a = this._actors[staff], b = this._actors[buyer];
    let tray = null;
    if (!booth || booth.truck) {
      const gi = this._vigProp(v, this._allocProp(P_TRAY, staff, AT_HAND_L));
      if (gi < 0) return false;
      tray = this._props[gi];
      this._setAct(a, A_TRAY);
    }
    // Reserve the item on the tray or counter before either person moves.
    // Keep it in the same instance slot through pickup, transfer and the walk.
    const wrap = booth && !booth.truck
      ? booth.variant % 5 !== 2 && (booth.variant % 5 === 3 || b.seed < 0.52)
      : b.seed < 0.32;
    const gi = this._vigProp(v, this._allocProp(P_CUP, staff, AT_ROOT, wrap ? 1 : 0));
    if (gi < 0) return false;
    this._tintProp(gi, this._palMisc, a.seed < 0.35 ? 9 : a.seed < 0.78 ? 7 : 2);
    v.sale.start(a, b, this._props[gi], tray, booth);
    if (booth) {
      if (!tray) this._setAct(a, A_TALK);
      if (booth.truck) a.scale = 0.91 + 0.035 * a.seed;
      if (booth.truck) a.deck = a.y;
      this._moveTo(b, v.x, v.y, v.z, 1.12 + 0.21 * b.seed);
      b.faceMode = FM_MOVE;
      a.lookMode = L_ACTOR; a.lookRef = b.i;
      b.lookMode = L_ACTOR; b.lookRef = a.i;
    } else {
      const p = this._v1;
      a.faceMode = FM_MOVE;
      this._vendorStep(v, v.row + 1, p); this._queue(a, p.x, p.y, p.z);
      a.speed = 0.92 + 0.12 * a.seed;
      b.lookMode = L_CAR;
    }
    return true;
  }

  // One trip down the service stairs, timed from the walk rather than
  // from a passing car. Keep the established two-person spill on the flat.
  _sSnack(v, order) {
    const st = this._stands[v.stand], p = this._v1;
    if (!st || v.anchor.pickup < 0) return false;
    v.k = order; v.row = v.anchor.pickup;
    // Only step across to a genuinely empty aisle seat. Never cut through
    // another person to stage this. A sold-out row ends in the aisle.
    for (const seat of st.emptySeats ?? []) {
      if (seat.row >= v.row && seat.row <= st.tiers - 3 && Math.abs(seat.x - v.lx) < 1.42) {
        v.f[2] = seat.x; v.f[3] = 1; v.row = seat.row;
        break;
      }
    }
    this._vendorStep(v, st.tiers - 1, p);
    const who = this._spawn(R_FAN, p.x, p.y, p.z, st.trackYaw, v);
    if (who < 0) return false;
    const a = this._actors[who];
    const tray = this._vigProp(v, this._allocProp(P_SNACK, who, AT_HAND_R, order));
    if (tray < 0) return false;
    for (const part of orders[order]) {
      const gi = this._vigProp(v, this._allocProp(P_SNACK, who, AT_ROOT, part));
      if (gi < 0) return false;
      const piece = this._props[gi];
      piece.link = tray; piece.gait = v.np - 2;
    }
    this._vendorStep(v, v.row, p);
    a.speed = .82 + .16 * a.seed;
    this._moveTo(a, p.x, p.y, p.z, a.speed);
    a.faceMode = FM_MOVE; a.busy = true;
    this._look(a, L_POINT, p.x, p.y + .45, p.z);
    this._setAct(a, A_WALK);
    v.f[1] = .55 + .36 * this._rand();
    return true;
  }

  _hasNapkin(id) {
    return id >= 0 && this._props[id].kind === P_CUP && this._props[id].sub === NAPKIN;
  }

  _sSpill(v, forced) {
    const p = this._v1, steps = v.stand >= 0;
    const draw = steps ? 0 : this._rand();
    const escalate = draw > 0.96 && !this._securityBusy(v) && this._celebrateT <= 0;
    let stage = null;
    if (!steps) {
      if (escalate) stage = stagePair(this, v, true, forced);
      // If no safe intervention is possible it stays an ordinary spill.
      stage ??= stagePair(this, v, false, forced);
      if (!stage) return false;
    }
    const yaw = stage?.route ? v.yaw + Math.atan2(0.31, 0.38) : v.yaw;
    if (steps) {
      v.row = v.anchor.pickup;
      this._vendorStep(v, v.row + 1, p, -0.095);
    } else p.copy(stage.a);
    const A = this._spawn(R_FAN, p.x, p.y, p.z, yaw + 0.15, v);
    if (steps) this._vendorStep(v, v.row, p, 0.095);
    else p.copy(stage.b);
    const B = this._spawn(R_FAN, p.x, p.y, p.z, yaw + (steps ? 2.74 : -1.65), v);
    if (A < 0 || B < 0) return false;
    const cup = this._vigProp(v, this._allocProp(P_CUP, A, AT_HAND_R));
    if (cup < 0) return false;
    this._tintProp(cup, this._palMisc, 7);
    this._setAct(this._actors[A], A_DRINK);
    this._actors[B].lookMode = L_ACTOR;
    this._actors[B].lookRef = A;
    v.f[0] = 2.78 + this._actors[A].seed * 1.32 + this._rand() * 0.94;
    const a = this._actors[A], b = this._actors[B];
    a.busy = b.busy = true;
    const r = v.response = pairFrame(a, b);
    r.pause = 0.85 + 0.54 * a.seed;
    if (!steps) {
      if (draw < 0.40) {
        const gi = this._vigProp(v, this._allocProp(P_CUP, A, AT_HAND_L, NAPKIN));
        if (gi >= 0) r.paper = this._props[gi];
      } else if (draw < 0.67) r.step = beside(this, v, r, -1);
      else if (stage.route) this._reserveGuard(v, a, b, stage.route);
    }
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
    // There isn't room to stagger opposing feet in a hug between the
    // parapet and the seats. Keep the friends side by side here.
    let variant = Math.floor(this._rand() * 3);
    if (variant === 1 && v.anchor.kind === K_FRONT) variant = 0;
    const n = variant === 0 ? 3 : 2;
    this._pickRow(v, 0, 1);
    for (let k = 0; k < n; k++) {
      const aisle = v.anchor.kind === K_AISLE;
      const spacing = !aisle ? .8 : variant === 2 ? .74 : .4;
      const ox = variant === 1 ? (k ? 0.17 : -0.17) : (k - (n - 1) * 0.5) * spacing;
      this._spot(v, ox, 0, 0, p);
      if (variant === 2 && aisle) {
        // Stand on the landing, forward of the half-tread behind the pair.
        const st = this._stands[v.stand];
        p.x -= .22 * st.fx; p.z -= .22 * st.fz;
      }
      const yaw = variant === 1 ? v.yaw + (k ? -Math.PI * 0.5 : Math.PI * 0.5) : v.yaw + (this._rand() - 0.5) * 0.5;
      const ai = this._spawn(R_FAN, p.x, p.y, p.z, yaw, v);
      if (ai < 0) return k >= 2;
      const a = this._actors[ai];
      if (variant === 0) this._setAct(a, k === 0 ? A_DANCE : A_CLAP);
      else if (variant === 1) { this._setAct(a, A_HUG); a.busy = true; }
      else {
        this._setAct(a, A_IDLE);
        a.releasePalm = a.pairPalm;
        a.releasePalm[0] = 0;
      }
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

  // A rider is already seated on the first visible frame. Scale the two
  // holds together in the parent's shoulder frame. Smaller children need
  // the elbows closer and both wrists bent farther around their shins.
  _seatRider(parent, kid) {
    const ratio = kid.scale / parent.scale;
    const size = clamp((ratio - .566) / .136, 0, 1); // .60/1.06 to .66/.94
    const seat = parent.ride = parent.ridePose;
    seat.y = SH_Y - .002 + .139 * ratio; seat.back = mix(.145, .176, size);
    seat.raise = mix(-.256, -.348, size); seat.spread = mix(.374, .426, size);
    seat.twist = mix(-.542, -.817, size); seat.roll = mix(.965, 1.038, size);
    seat.bend = mix(-.277, .084, size);
    const p = parent.pose, k = kid.pose;
    p[LR] = p[RR] = seat.raise; p[LA] = p[RA] = seat.spread;
    p[LE] = p[RE] = 2.56; p[LT] = p[RT] = seat.twist; p[SB] = .08; p[HP] = .13;
    k[HL] = k[HR] = 1.79; k[KL] = k[KR] = 1.35; k[HA] = .55; k[SB] = -.23;
    k[LR] = k[RR] = .39; k[LA] = k[RA] = .36; k[LE] = k[RE] = .66; k[LT] = k[RT] = .07;
  }

  _guideRider(a, tg, u) {
    // Set targets before the joint springs and speed limits. Release
    // the far shin first and keep the other arm under the rider.
    const settle = smooth01((u - .77) / .31);
    if (a.role === R_PARENT) {
      const fold = smooth01((u + .10) / .36);
      tg[HL] *= fold; tg[HR] *= fold; tg[KL] *= fold; tg[KR] *= fold;
      tg[SY] = mix(.24, tg[SY], settle);
      tg[SB] = mix(.23, tg[SB], settle);
      tg[SR] = mix(.04, tg[SR], settle);
      tg[HY] = mix(.52, tg[HY], settle);
      tg[HP] = mix(.44, tg[HP], settle);
      // Slip the forearm under the knee, roll the palm toward the ribs
      // and open the elbow as the child descends. A small rider reaches
      // the crook of the elbow earlier than a tall one.
      const knee = smooth01((u - .11) / .21), ribs = smooth01((u - .22) / .44);
      const lower = smooth01((u - .465 - 1.25 * (a.ridePose.spread - .398)) / .33);
      const release = smooth01((u - .78) / .32);
      const reach = mix(mix(-.57, 1.87, knee), -.35, ribs);
      const spread = mix(mix(.31, .12, knee), .50, ribs);
      const twist = mix(mix(-1.36, -.88, knee), -.75, ribs);
      const curl = mix(mix(2.49, 2.28, knee), 2.44, ribs);
      tg[LR] = mix(mix(reach, .04, lower), tg[LR], release);
      tg[LA] = mix(mix(spread, -.12, lower), tg[LA], release);
      tg[LT] = mix(mix(twist, -.50, lower), tg[LT], release);
      tg[LE] = mix(mix(curl, .70, lower), tg[LE], release);
      const free = smooth01((u - .08) / .23);
      tg[RR] = mix(-.9, tg[RR], free);
      tg[RA] = mix(-.02, tg[RA], free);
      tg[RT] = mix(-1.33, tg[RT], free);
      tg[RE] = mix(1.54, tg[RE], free);
    } else {
      // Stop the cheer. Draw the elbows in after the shoulders clear,
      // guard the temples and bring the knees under the hips to land.
      const land = smooth01((u - .47) / .35), turn = smooth01((u - .25) / .25);
      tg[HL] = tg[HR] = mix(.53, tg[HL], land);
      tg[KL] = tg[KR] = mix(.98, tg[KL], land);
      tg[SY] = mix(.28 + .12 * turn, tg[SY], settle);
      tg[SB] = mix(.36 + .10 * turn, tg[SB], settle);
      tg[HY] = mix(-.47, tg[HY], settle);
      tg[HP] = mix(.41, tg[HP], settle);
      tg[RR] = mix(1.79, tg[RR], settle);
      tg[RA] = mix(.67, .24, smooth01((u - .12) / .18)) + (tg[RA] - .24) * settle;
      tg[RE] = mix(1.83, tg[RE], settle);
      tg[RT] = mix(.11, tg[RT], settle);
      tg[LA] = mix(.40, tg[LA], settle);
      tg[LT] = mix(.25, tg[LT], settle);
    }
  }

  _riderLegs(gait, down, stage) {
    // A seated rider spreads the thighs across the shoulders. Rolling
    // the whole leg out as in a wide stance would kick both shins away.
    const leg = this._seatedLeg;
    leg.set(gait);
    if (!down) {
      leg[0] += leg[1]; leg[6] -= leg[7];
      leg[1] = leg[7] = 0;
      return leg;
    }
    // Take the inside knee behind the carrier before turning it down.
    // The outside leg has less distance to travel. Let the planted gait
    // take both ankles back independently before touchdown.
    const fold = smooth01((stage - .18) / .22);
    const spread = .42 * smooth01((stage - .05) / .135) * (1 - smooth01((stage - .16) / .375));
    for (let q = 0; q <= 6; q += 6) {
      const air = 1 - smooth01((stage - (q ? .44 : .365)) / (q ? .32 : .26));
      leg[q] = mix(leg[q], q ? -.55 - spread - .95 * fold : .55 + 1.09 * spread - .03 * fold, air);
      leg[q + 1] *= 1 - air;
      leg[q + 2] = mix(leg[q + 2], 1.79 + (q ? .48 : .30) * spread - (q ? 1.28 : .32) * fold, air);
      leg[q + 3] = mix(leg[q + 3], 1.35 - (q ? .42 : .52) * spread + (q ? -.25 : .32) * fold, air);
    }
    return leg;
  }

  _lowerRider(a, stage, over, pelvisH) {
    // Clear the shoulders, then settle beside the parent over the existing
    // descent. Start from the rendered seat. Adding standing hip height on
    // release would lift the child a second time.
    const f = a.fr, down = a.setDown, end = this._tmp;
    fCopy(end, 0, f, F_ROOT);
    fTrans(end, 0, over, pelvisH, 0);
    const out = smooth01((stage - .19) / .46), land = smooth01((stage - .05) / .95);
    const back = .125 * smooth01((stage - .09) / .21) * (1 - smooth01((stage - .34) / .38));
    f[F_ROOT + 9] += (1 - out) * (down.x - end[9]) - down.bx * back;
    f[F_ROOT + 10] += (1 - land) * (down.y - end[10]) - land * a.lift;
    f[F_ROOT + 11] += (1 - out) * (down.z - end[11]) - down.bz * back;
    if (!a.lift) a.setDown = null;
  }

  _sShoulders(v) {
    const p = this._v1;
    this._spot(v, (this._rand() - 0.5) * 2, 0, 0, p);
    const par = this._spawn(R_PARENT, p.x, p.y, p.z, v.yaw, v);
    const kid = this._spawn(R_KID, p.x, p.y + 1.5, p.z, v.yaw, v);
    if (par < 0 || kid < 0) return false;
    const P = this._actors[par], K = this._actors[kid];
    this._setAct(P, A_CARRY_KID);
    this._seatRider(P, K);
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
    if (!pit || pit.vig >= 0 || this._alarmed) return -1;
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
    this._pitPt(alongN - 2.6, -0.45, p); // close to the door: further out a car that leaves its box would hit them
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
    // Pit photographer on the wall side near box 27, beside the camera of the stop and not in its picture
    this._pitPt(pit.photo, -5.12, p);
    const ph = this._spawn(R_PHOTOG, p.x, p.y, p.z, pit.garageYaw - 0.6, v);
    if (ph >= 0) {
      const c = this._allocProp(P_CAMERA, ph, AT_HEAD);
      if (c >= 0) this._vigProp(v, c);
      this._actors[ph].busy = true;
      this._actors[ph].faceMode = FM_LOOK;
      this._actors[ph].deck = p.y;
      this._actors[ph].railSlot = 9;
    }
    // Watch the garage over the low rail. On sloped tracks the
    // concrete wall behind them can be higher than their heads.
    this._teamIdx = 0;
    for (let k = 0; k < PIT_WALL.length; k++) {
      this._pitPt(pit.station + PIT_WALL[k], -5.20, p);
      const c = this._spawn(R_MECH, p.x, p.y, p.z, pit.garageYaw, v);
      if (c < 0) break;
      this._actors[c].deck = p.y;
      this._actors[c].railSlot = k;
      this._actors[c].busy = true;
      this._setAct(this._actors[c], A_IDLE);
    }
    this._beginVig(v);
    return v.i;
  }
  _abortPit(v) {
    if (this._pit) this._pit.vig = -1;
    return this._abortVig(v);
  }

  _pitAlert(x, z) {
    const cue = this._cue;
    return this._subdued || this._alarmed || this._solemnAt(x, z) ||
      (cue.radius > 0 && cue.strength < 0 && cue.age < cue.duration &&
        (x - cue.x) ** 2 + (z - cue.z) ** 2 < cue.radius ** 2);
  }

  _startPitHighFive(grade) {
    const pit = this._pit;
    if (!pit || this._vCount[V_PIT_HIGHFIVE]) return -1;
    const centre = this._v1;
    this._pitPt(pit.station - 4.18, -5.20, centre);
    if (this._pitAlert(centre.x, centre.z)) return -1;
    if (pit.vig < 0 && this._pitCd <= 0) this._startPit();
    const home = this._vigs[pit.vig];
    if (!home?.active) return -1;
    const v = this._allocVig(V_PIT_HIGHFIVE, false);
    if (!v) return -1;
    // Find both partners before transferring either. Keep the standing
    // order on the walkway and leave anyone dealing with an incident alone.
    const along = pit.station, p = this._v1;
    const n = grade >= 2 ? 3 : 2;
    let found = 0;
    for (let i = 2; i < home.n && found < n; i++) {
      const a = this._A(home, i);
      if (!a || a.role !== R_MECH || a.railWait || a.taken || a.dodge || a.panicStage || a.moving) continue;
      this._pitPt(along + PIT_WALL[found], -5.20, p);
      if (Math.hypot(a.x - p.x, a.z - p.z) < .05) v.f[1 + found++] = i;
    }
    if (found < 2) return this._abortVig(v);
    v.f[0] = grade;
    v.f[4] = pit.vig;
    for (let k = 0; k < found; k++) {
      const i = v.f[1 + k], ai = this._vigAdd(v, home.a[i]), a = this._actors[ai];
      home.a[i] = -1;
      a.busy = true;
      a.lookMode = L_NONE;
      a.react = a.reactT = 0;
      this._setAct(a, A_IDLE);
      if (k < 2) {
        a.releasePalm = pit.palms[k];
        a.releasePalm[0] = 0;
        this._pitPt(along + (k ? -3.84 : -4.52), -5.20, p);
        this._moveTo(a, p.x, p.y, p.z, .92);
        a.faceMode = FM_MOVE;
      }
    }
    v.x = p.x; v.y = p.y; v.z = p.z;
    this._beginVig(v);
    return v.i;
  }

  _startPitCheer(win) {
    const pit = this._pit;
    if (!pit || this._alarmed) return -1;
    for (const a of this._actors) if (a.active && a.railSlot >= 0 &&
        (a.railWait || a.panicStage || a.dodge || a.moving && a.vig === pit.vig)) return -1;
    for (let i = 0; i < MAX_VIG; i++) if (this._vigs[i].active && this._vigs[i].type === V_PIT_CHEER) return -1;
    const v = this._allocVig(V_PIT_CHEER, false);
    if (!v) return -1;
    const p = this._v1;
    this._teamIdx = 0;
    const n = Math.min(win ? 6 : 3, pit.flagCount);
    const first = pit.flagStart;
    for (let k = 0; k < n; k++) {
      this._pitPt(first + k * .72, -5.16, p); // clear of the mechanics at the rail
      // A crew member who saw the previous finish can still be
      // in view after the cheer. Keep one person per place.
      let a = null, blocked = false;
      for (const o of this._actors) {
        if (!o.active || o.railSlot < 0) continue;
        if (o.railSlot === 3 + k) a = o;
        else if (Math.hypot(p.x - o.x, p.z - o.z) < .56) blocked = true;
      }
      if (a) {
        if (!a.leaving || a.moving || a.taken || a.vig >= 0) break;
        a.leaving = false; a.react = a.reply = 0;
        this._vigAdd(v, a.i);
        this._setAct(a, A_IDLE);
      } else {
        if (blocked) break;
        const ai = this._spawn(R_MECH, p.x, p.y, p.z, pit.trackYaw, v);
        if (ai < 0) break;
        a = this._actors[ai];
        a.railSlot = 3 + k; a.deck = p.y;
      }
      // One notices the flag first. The others finish watching the line
      // before joining in, and the quickest celebrations give way to claps.
      const pick = hash2(a.seed, 53);
      v.f[1 + k] = k === 0 ? .06 + .13 * a.seed : .25 + 1.18 * a.seed;
      const gesture = pick < .22 ? A_JUMP : pick < .57 ? A_FIST : pick < .82 ? A_CLAP : A_CHEER;
      v.f[7 + k] = !win || k === 1 ? A_CLAP : k === 0 ? A_CHEER : gesture;
      v.f[13 + k] = 2.2 + 2.3 * hash2(a.seed, 54);
      a.busy = true;
      a.lookMode = L_CAR;
    }
    if (v.n === 0) return this._abortVig(v);
    this._pitPt(first + .36 * (v.n - 1), -5.16, p);
    v.x = p.x; v.y = p.y; v.z = p.z;
    v.f[0] = win ? 22 : 10;
    this._beginVig(v);
    return v.i;
  }

  _tPitCheer(v) {
    if (v.total > v.f[0]) return true;
    // A safety interruption stops the celebration, not the crew's
    // shift. Keep the same people at the wall through the incident.
    if (this._subdued || this._alarmed || this._solemnAt(v.x, v.z) ||
        (this._cue.radius && this._cue.strength < 0)) v.phase = 1;
    for (let k = 0; k < v.n; k++) {
      const a = this._A(v, k);
      if (!a || a.panicStage || a.dodge || a.taken) continue;
      const age = v.total - v.f[1 + k], hold = v.f[13 + k];
      const act = v.phase || age < 0 ? A_IDLE : age < hold ? v.f[7 + k] : age < hold + 4 * a.seed ? A_CLAP : A_IDLE;
      if (a.act !== act) this._setAct(a, act);
    }
    return false;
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
    if (si < 0 || !this._stands[si].aisleXs.length) return -1;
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
    // Two files, one per staircase where possible. Near the end of the
    // building both sides of the incident can pick the very same stairs.
    let left = this._aisleNear(si, along - 7), right = this._aisleNear(si, along + 7);
    if (left === right && st.aisleXs.length > 1) {
      let second = Infinity;
      for (const x of st.aisleXs) if (x !== left && Math.abs(x - along) < Math.abs(second - along)) second = x;
      left = Math.min(left, second); right = Math.max(right, second);
    }
    for (let k = 0; k < n; k++) {
      const ax = k % 2 ? right : left, lane = k % 2 ? .26 : -.26, rank = k >> 1;
      // The first person up walks farthest along the landing. Reserve the
      // space before anybody starts or a faster follower walks through them.
      let dir = Math.sign(lane), room = st.L * .5 - .8 - dir * ax;
      if (room < 3.1 && left !== right) {
        dir = -dir;
        room = Math.min((right - left) * .5 - .4, st.L * .5 - .8 - dir * ax);
      }
      const stop = ax + dir * (Math.min(6.8, room) - .78 * rank);
      if ((stop - ax) * dir < .85) continue;
      this._rowPt(si, stop, st.tiers - 1, p);
      if (this._taken(null, p.x, p.y, p.z)) continue;
      // Reserve the steps from the high end down. Do not add anyone on
      // top of a bystander or in the footprint of the crash itself.
      const band = Math.ceil(n / 2), rows = st.tiers - 1;
      const low = rows - Math.floor((rank + 1) * rows / band), high = rows - Math.floor(rank * rows / band);
      if (high <= low) continue;
      const first = Math.floor(this._rand() * (high - low));
      let found = false;
      for (let i = 0; i < high - low; i++) {
        this._aislePt(si, ax, low + (first + i) % (high - low), lane, p);
        if ((p.x - px) ** 2 + (p.z - pz) ** 2 < 1.65 ** 2 || this._taken(null, p.x, p.y, p.z, true)) continue;
        found = true; break;
      }
      if (!found) continue;
      const ai = this._spawn(this._rand() < .15 ? R_KID : R_FAN, p.x, p.y, p.z, st.trackYaw, v);
      if (ai < 0) break;
      const a = this._actors[ai];
      a.panicStage = 1;
      const dist = Math.hypot(px - a.x, pz - a.z);
      a.startle = Math.max(0, dist - FRIGHT_R0) / FRIGHT_V + this._startleDelay(a, px, pz, dist);
      a.panicT = a.startle + 0.25 + this._rand() * 0.6;
      a.panicX = px; a.panicZ = pz;
      this._turnAside(a, px, pz);
      a.busy = true;
      a.f_fall = 0;
      a.f_evacStop = stop;
      this._look(a, L_POINT, px, py, pz);
    }
    if (v.n === 0) return this._abortVig(v);
    v.f[0] = devastating ? 14 : 9;
    this._beginVig(v);
    return v.i;
  }

  _startMarshals(fx, fy, fz, fireSlot) {
    if (this.externalRescue) return -1;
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
      for (let q = 0; q < 6; q++) { // where the road bends towards the stand they start nearer, or from the other end
        const from = along + (q & 1 ? -dir : dir) * (26 - (q >> 1) * 6);
        this._standPt(v.k, (from + along) * 0.5, 0, -1.9, p);
        const half = this._verge(p.x, p.z);
        this._standPt(v.k, from, 0, -1.9, p);
        if (half > 1.5 && this._verge(p.x, p.z) > 1.5) break;
      }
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
  // ---------------------------------------------------------------- life on the grass
  /** Something put down on the grass, `sub` of P_GROUND, at an offset from the scene's anchor. */
  _putDown(v, sub, ox, oz, turn, tint = -1) {
    const gi = this._vigProp(v, this._allocProp(P_GROUND, -1, AT_FREE, sub));
    if (gi < 0) return null;
    const p = this._props[gi];
    this._spot(v, ox, oz, 0, this._v2);
    p.x = this._v2.x; p.y = this._v2.y; p.z = this._v2.z;
    p.wy = 0;
    this._lay(p, v.yaw + turn);
    if (tint >= 0) this._tintProp(gi, this._palPicnic, tint % (PICNIC.length));
    return p;
  }

  /** Someone taking part in the scene on the ground, turned `turn` from the way the anchor faces. */
  _sitDown(v, role, ox, oz, turn, act) {
    this._spot(v, ox, oz, 0, this._v2);
    const p = this._v2, yaw = v.yaw + turn;
    const ai = this._spawn(role, p.x, p.y, p.z, yaw, v);
    if (ai < 0) return null;
    const a = this._actors[ai];
    a.slope = clamp((p.y - this._ground(p.x + Math.sin(yaw) * 0.7, p.z + Math.cos(yaw) * 0.7, p.y)) / 0.7, -0.3, 0.7);
    if (act === A_LIE || act === A_GROUND_SIT) a.busy = true;
    this._setAct(a, act);
    return a;
  }

  /** Time is up, but nobody packs up or walks away in front of the camera. */
  _watched(v) {
    return v.total > v.f[0] && (!this._inView(v.x, v.y + 1, v.z, 130) || v.total > v.f[0] + 90) || !this._anyLeft(v);
  }
  _anyLeft(v) {
    for (let k = 0; k < v.n; k++) if (this._A(v, k)) return true;
    return false;
  }

  /** A family on a blanket: grown-ups sit and watch, a child cannot. */
  _sPicnic(v) {
    const r = this._rand(), c = Math.floor(r * 97);
    if (!this._putDown(v, G_BLANKET, 0, 0, (this._rand() - 0.5) * 0.3, c)) return false;
    if (!this._sitDown(v, R_FAN, -0.56, -0.26, 0.1, A_GROUND_SIT)) return false;
    this._sitDown(v, R_PARENT, 0.52, -0.3, -0.12, A_GROUND_SIT);
    const kid = this._sitDown(v, R_KID, 0.02, 0.24, (this._rand() - 0.5) * 0.8, this._rand() < 0.6 ? A_GROUND_SIT : A_IDLE);
    if (kid) kid.busy = true;
    if (r > 0.45 && this._openSpot(v.x + v.anchor.rx * 1.7, v.z + v.anchor.rz * 1.7, 0.3)) this._sitDown(v, R_KID, 1.6, 0.5, -0.3, A_IDLE);
    this._putDown(v, G_COOLBOX, 1.28, -0.5, 0.35, c + 1);
    if (r < 0.7) this._putDown(v, G_BACKPACK, -1.25, -0.5, -0.5, c + 3);
    const a = this._A(v, 0);
    if (a && a.capProp < 0) this._sunHat(a, c + 2);
    v.f[0] = 45 + this._rand() * 25;
    return true;
  }
  _sunHat(a, tint) {
    if (a.capProp >= 0) this._freeProp(this._props[a.capProp]);
    const h = this._allocProp(P_GROUND, a.i, AT_HEAD, G_SUNHAT);
    if (h >= 0) this._tintProp(h, this._palPicnic, tint % PICNIC.length);
    return h >= 0;
  }
  _tPicnic(v) {
    const kid = this._A(v, 2);
    if (kid && !kid.panicStage && !kid.dodge) {
      // Up on their feet when a car comes, down again when the road has been quiet
      const near = this._hasCar && this._carDist2(kid.x, kid.z) < 65 * 65 && this._ncSpeed > 14;
      const quiet = this._subdued || this._solemnAt(kid.x, kid.z);
      if (near) v.k = v.total;
      const want = near ? (quiet ? A_IDLE : kid.seed < 0.5 ? A_JUMP : A_POINT) : v.total - v.k < 4 ? A_IDLE : A_GROUND_SIT;
      if (kid.act !== want && kid.actT > 0.8) { this._setAct(kid, want); kid.lookMode = near ? L_CAR : L_NONE; }
    }
    return this._watched(v);
  }

  /** Two of them and a frisbee, sometimes with a dog that never gets it. */
  _sFrisbee(v) {
    const anc = v.anchor, gap = 4.5 + this._rand() * 1.5;
    for (const e of [-gap, 0, gap]) {
      const x = anc.x + anc.rx * e, z = anc.z + anc.rz * e;
      if (!this._openSpot(x, z, 0.8) || Math.abs(this._ground(x, z, anc.y) - anc.y) > 1.4) return false;
    }
    const a = this._sitDown(v, R_FAN, -gap, 0, Math.PI * 0.5, A_IDLE), b = this._sitDown(v, this._rand() < 0.6 ? R_KID : R_FAN, gap, 0, -Math.PI * 0.5, A_CATCH);
    if (!a || !b) return false;
    a.busy = b.busy = true;
    const gi = this._vigProp(v, this._allocProp(P_KIT, a.i, AT_HAND_R, T_FRISBEE));
    if (gi < 0) return false;
    this._tintProp(gi, this._palPicnic, Math.floor(this._rand() * PICNIC.length));
    v.f[1] = gi; v.k = 0;
    v.f[2] = -1;
    if (this._rand() < 0.04 && !this._vCount[V_DOG] && this._vCooldown[V_DOG] <= 0 &&
      this._dogPath(anc.x - gap * anc.rx, anc.z - gap * anc.rz, anc.x + gap * anc.rx, anc.z + gap * anc.rz, anc.y)) {
      const dog = this._putDown(v, G_DOG, 0.3, 0.9, 1, 0);
      if (dog) {
        v.f[2] = dog.gi; this._coat(dog);
        this._vCooldown[V_DOG] = V_COOLDOWN[V_DOG];
      }
    }
    v.f[0] = 40 + this._rand() * 25;
    return true;
  }
  _coat(p) { this._tintProp(p.gi, this._palCoatDog, Math.floor(this._rand() * DOGS.length)); p.wy = p.ry; }
  _tFrisbee(v, dt) {
    const a = this._A(v, 0), b = this._A(v, 1), disc = this._props[v.f[1]], dog = v.f[2] >= 0 ? this._props[v.f[2]] : null;
    const play = a && b && !a.panicStage && !b.panicStage && !a.dodge && !b.dodge && disc.active;
    if (!play || this._watched(v) || this._solemnAt(v.x, v.z)) {
      const keep = a || b;
      if (dog && dog.active && dog.owner < 0 && keep) this._attachProp(dog.gi, keep.i, AT_HEEL);
      if (disc.active && disc.owner < 0) { this._releaseProp(disc.gi, 2, 0, 0, 0); disc.floorY = this._ground(disc.x, disc.z, v.y) + 0.02; }
      if (a) a.busy = false;
      if (b) b.busy = false;
      return true;
    }
    const from = v.k ? b : a, to = v.k ? a : b;
    const face = Math.atan2(to.x - from.x, to.z - from.z);
    from.faceMode = to.faceMode = FM_YAW; from.faceYaw = face; to.faceYaw = wrapPi(face + Math.PI);
    if (dog && dog.active && dog.owner < 0) {
      // Hopeful, always a step behind the disc
      const u = v.phase === 2 ? clamp(v.t / 1.1, 0, 1) : v.phase === 0 ? 0.25 : 0.12;
      this._dogTo(dog, from.x + (to.x - from.x) * u * 0.8 + Math.cos(face) * 0.9, from.z + (to.z - from.z) * u * 0.8 - Math.sin(face) * 0.9, 6, face + (v.phase === 2 ? 0 : Math.PI), dt);
    }
    switch (v.phase) {
      case 0: // holding it; under a yellow the game waits
        if (v.t > 1 + from.seed * 1.4 && !this._subdued) { this._setAct(from, A_THROW); this._setAct(to, A_CATCH); v.phase = 1; v.t = 0; }
        else if (v.t > 0.5 && from.act !== A_IDLE) this._setAct(from, A_IDLE);
        break;
      case 1:
        if (v.t > 0.42) {
          this._releaseProp(disc.gi, 0, 0, 0, 0);
          disc.vx = disc.x; disc.vy = disc.y; disc.vz = disc.z; // where it left the hand
          v.phase = 2; v.t = 0;
        }
        break;
      case 2: {
        const u = clamp(v.t / 1.1, 0, 1), hy = to.y + 1.05 * to.scale, bow = Math.sin(u * Math.PI);
        const tx = to.x + Math.sin(to.yaw) * 0.42, tz = to.z + Math.cos(to.yaw) * 0.42;
        disc.x = disc.vx + (tx - disc.vx) * u + Math.cos(face) * bow * 0.7;
        disc.y = disc.vy + (hy - disc.vy) * u + bow * 0.85;
        disc.z = disc.vz + (tz - disc.vz) * u - Math.sin(face) * bow * 0.7;
        disc.rx = 0.18 * bow * Math.cos(face); disc.rz = -0.18 * bow * Math.sin(face); disc.ry += dt * 22;
        if (u >= 1) { this._attachProp(disc.gi, to.i, AT_HAND_R); this._setAct(from, A_IDLE); v.k ^= 1; v.phase = 0; v.t = 0; }
        break;
      }
      default: break;
    }
    return false;
  }

  /** The race on the radio, or music between the cars. */
  _sRadio(v) {
    const n = this._rand() < 0.5 ? 2 : 3;
    if (!this._putDown(v, G_RADIO, -0.475 * (n - 1) - 0.65, 0.2, Math.PI * 0.75)) return false;
    for (let k = 0; k < n; k++) {
      const sit = v.anchor.kind !== K_RAIL && k === 1;
      const a = this._sitDown(v, R_FAN, (k - (n - 1) * 0.5) * 0.95, -0.2 - (k & 1) * 0.25, (k - (n - 1) * 0.5) * -0.35, sit ? A_GROUND_SIT : k === 0 ? A_DANCE : A_IDLE);
      if (!a) return k > 0;
      if (k === 2) { const c = this._allocProp(P_CUP, a.i, AT_HAND_R); if (c >= 0) { this._vigProp(v, c); this._setAct(a, A_DRINK); } }
    }
    v.f[0] = 35 + this._rand() * 20;
    return true;
  }
  _tRadio(v) {
    const a = this._A(v, 0);
    if (a && !a.panicStage && !a.dodge && !a.react) {
      // News of trouble: the dancing stops, they listen
      const hush = this._subdued || this._solemnAt(a.x, a.z);
      const want = hush ? A_ARMS_CROSSED : v.total % 19 < 13 ? A_DANCE : A_TALK;
      if (a.act !== want && a.actT > 1) this._setAct(a, want);
    }
    return this._watched(v);
  }

  // Only the outside of a protected spectator lawn is a dog walking route.
  // Check the length of the walk and the space either side of the lead.
  // An open patch of runoff, even a broad one, is not a public footpath.
  _dogPath(x0, z0, x1, z1, y) {
    const steps = Math.ceil(Math.hypot(x1 - x0, z1 - z0));
    for (let q = 0; q <= steps; q++) {
      const t = steps ? q / steps : 0, x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
      if (!this._openSpot(x, z, 1.16) || Math.abs(this._ground(x, z, y) - y) > 1.5) return false;
      if (!this._tn) continue; // isolated spectator banks have no racing surface
      const k = this._trackIdx(x, z);
      if (this._trackD < this._th[k] + 12) return false;
      let inside = false;
      for (let j = 0, i = this._tn - 1; j < this._tn; i = j++) {
        if ((this._tz[i] > z) !== (this._tz[j] > z) &&
          x < this._tx[i] + (this._tx[j] - this._tx[i]) * (z - this._tz[i]) / (this._tz[j] - this._tz[i])) inside = !inside;
      }
      if (inside) return false;
      const nx = (z - this._tz[k]) / this._trackD, nz = (this._tx[k] - x) / this._trackD;
      const h = this._track.center[k][1] + 0.55;
      for (let side = -1; side <= 1; side++) {
        if (!this.casualties.solids.blocksFlight(this._tx[k] + side * nx, h, this._tz[k] + side * nz,
          x + side * nx, h, z + side * nz)) return false;
      }
    }
    return true;
  }

  /** Out with the dog. */
  _sDog(v) {
    if (!this._dogPath(v.x, v.z, v.x, v.z, v.y)) return false;
    const a = this._sitDown(v, this._rand() < 0.3 ? R_PARENT : R_FAN, 0, 0, (this._rand() - 0.5) * 0.6, A_IDLE);
    if (!a) return false;
    const gi = this._allocProp(P_GROUND, a.i, AT_HEEL, G_DOG_SIT);
    if (gi < 0) return false;
    const d = this._props[gi], side = a.seed < 0.5 ? 0.58 : -0.58;
    d.x = a.x + Math.cos(a.yaw) * side; d.z = a.z - Math.sin(a.yaw) * side; d.still = 3; d.floorY = 0;
    d.y = this._ground(d.x, d.z, a.y);
    this._coat(d); d.wy = a.yaw;
    const l = this._allocProp(P_KIT, a.i, a.seed < 0.5 ? AT_HAND_L : AT_HAND_R, T_LEASH);
    if (l >= 0) this._props[l].link = gi;
    if (this._rand() < 0.4) { const k = this._sitDown(v, R_KID, side > 0 ? -0.7 : 0.7, 0.1, 0, A_IDLE); if (k) k.f_hf = 0; }
    v.f[0] = 45 + this._rand() * 30;
    v.f[1] = 6 + this._rand() * 6;
    return true;
  }
  _tDog(v) {
    const a = this._A(v, 0), kid = this._A(v, 1);
    if (!a) return true;
    if (v.t > v.f[1] && !a.moving && !a.panicStage && !a.dodge && !a.react && a.gazeT <= 0) {
      // A few steps along and back, never through anybody
      const anc = v.anchor, e = (this._rand() < 0.5 ? -1 : 1) * (2 + this._rand() * 5);
      if (this._dogPath(a.x, a.z, anc.x + anc.rx * e, anc.z + anc.rz * e, anc.y)) {
        this._groundSpot(anc, e, 0, this._v2);
        this._moveTo(a, this._v2.x, this._v2.y, this._v2.z, 1.05);
        a.faceMode = FM_MOVE;
        if (kid && !kid.panicStage) { this._groundSpot(anc, e - 0.8, 0.25, this._v2); this._moveTo(kid, this._v2.x, this._v2.y, this._v2.z, 1.1); kid.faceMode = FM_MOVE; }
      }
      v.t = 0; v.f[1] = 8 + this._rand() * 9; v.phase = 1;
    } else if (v.phase === 1 && !a.moving) {
      a.faceMode = FM_YAW; a.faceYaw = v.yaw;
      if (kid) { kid.faceMode = FM_YAW; kid.faceYaw = v.yaw; }
      v.phase = 0;
    }
    return this._watched(v);
  }

  /** Sleeps through the whole race under a straw hat; whoever came along has given up on them. */
  _sSleeper(v) {
    const a = this._sitDown(v, R_FAN, 0, -0.2, (this._rand() - 0.5) * 0.3, A_LIE);
    if (!a || !this._sunHat(a, Math.floor(this._rand() * 9))) return false;
    if (this._rand() < 0.6) this._sitDown(v, R_PARENT, 0.85, -0.15, -0.1, A_GROUND_SIT);
    this._putDown(v, G_BACKPACK, -0.75, 0.1, 0.4, Math.floor(this._rand() * 9));
    v.f[0] = 70 + this._rand() * 40;
    return true;
  }

  /** The gate is this way. No, that way. */
  _sMap(v) {
    const a = this._sitDown(v, R_FAN, -0.36, 0, 0.45, A_MAP), b = this._sitDown(v, R_FAN, 0.42, 0.12, -0.75, A_POINT);
    if (!a || !b) return false;
    if (a.propR >= 0) this._freeProp(this._props[a.propR]);
    if (this._vigProp(v, this._allocProp(P_KIT, a.i, AT_BOTH, T_MAP)) < 0) return false;
    a.busy = b.busy = true;
    v.f[0] = 26 + this._rand() * 14;
    v.f[1] = 3; v.f[2] = v.yaw + 1.2;
    return true;
  }
  _tMap(v) {
    const a = this._A(v, 0), b = this._A(v, 1);
    if (!a || !b) { if (a) a.busy = false; if (b) b.busy = false; return true; }
    if (!a.panicStage && !b.panicStage && !a.dodge && !b.dodge) {
      if (v.t > v.f[1]) {
        v.t = 0; v.f[1] = 2.2 + this._rand() * 2.4;
        v.phase = (v.phase + 1) % 4;
        const to = v.phase & 1 ? A_TALK : A_POINT;
        this._setAct(b, v.phase === 2 ? A_ARGUE : to);
        v.f[2] = v.yaw + (v.phase === 0 ? 1.7 : -1.6) + this._rand() * 0.5;
      }
      const talk = b.act !== A_POINT;
      b.faceMode = FM_YAW; b.faceYaw = talk ? Math.atan2(a.x - b.x, a.z - b.z) : v.f[2];
      b.lookMode = talk ? L_ACTOR : L_NONE; b.lookRef = a.i;
      a.lookMode = v.phase === 3 || v.phase === 2 ? L_ACTOR : L_NONE; a.lookRef = b.i;
    }
    return this._watched(v);
  }

  /** A driver with a day off signs a programme; one very happy child. */
  _sAutograph(v) {
    this._noHelmet = true; this._variant = Math.floor(this._rand() * TEAMS.length);
    const d = this._sitDown(v, R_DRIVER, 0.45, 0, -Math.PI * 0.5, A_IDLE);
    this._noHelmet = false; this._variant = -1;
    const kid = this._sitDown(v, R_KID, -0.4, 0.05, Math.PI * 0.5, A_REACH), par = this._sitDown(v, R_PARENT, -1.0, -0.35, 1.25, A_PHONE);
    if (!d || !kid) return false;
    const book = this._vigProp(v, this._allocProp(P_KIT, kid.i, AT_HAND_R, T_BOOK));
    if (book < 0 || this._vigProp(v, this._allocProp(P_KIT, d.i, AT_HAND_R, T_PEN)) < 0) return false;
    if (par) {
      const ph = this._vigProp(v, this._allocProp(P_PHONE, par.i, AT_HAND_R));
      if (ph >= 0) this._props[ph].portrait = true;
      else this._setAct(par, A_IDLE);
      par.busy = true; par.lookMode = L_ACTOR; par.lookRef = kid.i;
    }
    d.busy = kid.busy = true;
    d.lookMode = L_ACTOR; d.lookRef = kid.i; kid.lookMode = L_ACTOR; kid.lookRef = d.i;
    v.f[0] = 20 + this._rand() * 8; v.f[1] = book;
    d.signFit = kid.signFit = 0;
    signingBeat(v, d, kid);
    return true;
  }
  _tAutograph(v, dt) {
    const d = this._A(v, 0), kid = this._A(v, 1), book = this._props[v.f[1]];
    if (!d || !kid || d.panicStage || kid.panicStage || d.dodge || kid.dodge || d.taken || kid.taken) {
      for (let k = 0; k < v.n; k++) { const q = this._A(v, k); if (q) q.busy = false; }
      return true;
    }
    switch (v.phase) {
      case 0:
        if (v.t > 1.3 && book.active && book.owner === kid.i) {
          book.owner = -1; kid.propR = -1;
          this._attachProp(book.gi, d.i, AT_HAND_L);
          this._setAct(d, A_SIGN); this._setAct(kid, A_IDLE);
          d.lookMode = L_NONE;
          v.phase = 1; v.t = 0;
        }
        break;
      case 1:
        if (v.t > 4) { this._setAct(d, A_HANDOVER); this._setAct(kid, A_REACH); d.lookMode = L_ACTOR; v.phase = 2; v.t = 0; }
        break;
      case 2:
        if (v.t > 0.9) {
          if (book.active && book.owner === d.i) { book.owner = -1; d.propL = -1; this._attachProp(book.gi, kid.i, AT_HAND_R); }
          this._setAct(d, A_WAVE); this._setAct(kid, this._solemnAt(kid.x, kid.z) ? A_IDLE : A_JUMP);
          v.phase = 3; v.t = 0;
        }
        break;
      case 3:
        if (v.t > 2.6) { this._setAct(d, A_TALK); this._setAct(kid, A_IDLE); v.phase = 4; }
        break;
      default: break;
    }
    const amount = v.total <= dt ? 1 : 11 * dt;
    // On the coarse models the pads reach 18 mm (driver) and 4 mm
    // (child) farther than the basic hand, before body scaling.
    gripProgramme(d, amount, .557);
    gripProgramme(kid, amount, BOOK_COARSE);
    signingBeat(v, d, kid);
    return this._watched(v);
  }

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
      // A guard reserved for a possible spill is part of the scene even
      // before dispatch. Release the assignment as soon as it is unsafe.
      if (v.response?.guard && !this._disputeClear(v)) {
        this._endVignette(v, false);
        continue;
      }
      let done = false;
      switch (v.type) {
        case V_BALLOON: done = this._tBalloon(v, dt); break;
        case V_SCUFFLE: done = this._tScuffle(v); break;
        case V_SECURITY_RUN: done = this._tSecurity(v, dt); break;
        case V_PHOTOG: done = this._tPhotog(v, dt); break;
        case V_PHONES: done = this._tPhones(v, dt); break;
        case V_VENDOR: done = this._tVendor(v); break;
        case V_SPILL: done = this._tSpill(v, dt); break;
        case V_BEACHBALL: done = this._tBeachBall(v, dt); break;
        case V_WAVE: done = this._tWave(v, dt); break;
        case V_CELEBRATE: done = this._tCelebrate(v, dt); break;
        case V_HAT: done = this._tHat(v, dt); break;
        case V_LATE: done = this._tLate(v, dt); break;
        case V_HELI: done = v.total > v.f[0]; break;
        case V_SHOULDERS: done = this._tShoulders(v, dt); break;
        case V_NAPPER: done = this._tNapper(v, dt); break;
        case V_PICNIC: done = this._tPicnic(v); break;
        case V_FRISBEE: done = this._tFrisbee(v, dt); break;
        case V_RADIO: done = this._tRadio(v); break;
        case V_DOG: done = this._tDog(v); break;
        case V_SLEEPER: done = this._watched(v); break;
        case V_MAP: done = this._tMap(v); break;
        case V_AUTOGRAPH: done = this._tAutograph(v, dt); break;
        case V_PIT: done = this._tPit(v, dt); break;
        case V_EVAC: done = v.total > v.f[0]; break;
        case V_MARSHAL: done = this._tMarshal(v, dt); break;
        case V_PIT_CHEER: done = this._tPitCheer(v); break;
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
    // Borrowed wall staff go back to their own scene in _endVignette.
    if (v.type === V_PIT_HIGHFIVE) return this._endVignette(v, false);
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

  _tScuffle(v) {
    const a = this._A(v, 0), b = this._A(v, 1);
    if (!a || !b) return true;
    return this._settleDispute(v, a, b);
  }

  // Steps leave no room to stand between two people. Speak to them
  // from above and lead the nearest one away in single file.
  _aisleDispute(v, a, b, s) {
    const r = v.response, { start, stop, hold } = r.guard;
    if (!r.called) {
      r.called = true;
      this._stats.securityDispatches++;
      this._moveTo(s, stop.x, stop.y, stop.z, 1.24);
      s.faceMode = FM_MOVE; s.lookMode = L_ACTOR; s.lookRef = a.i;
      v.phase = 3; v.t = 0;
    } else if (v.phase === 3 && !s.moving) {
      if (Math.hypot(s.x - stop.x, s.z - stop.z) > 0.15) return true;
      this._setAct(s, A_TALK);
      this._setAct(a, A_IDLE); this._setAct(b, A_IDLE);
      s.faceMode = FM_LOOK;
      a.lookRef = b.lookRef = s.i;
      v.phase = 4; v.t = 0;
    } else if (v.phase === 4 && v.t > 2.35) {
      this._setAct(s, A_IDLE);
      this._moveTo(s, start.x, start.y, start.z, 1.09);
      s.faceMode = FM_MOVE; s.lookMode = L_NONE;
      v.phase = 5; v.t = 0;
    } else if (v.phase === 5) {
      if (!r.follow && Math.hypot(s.x - a.x, s.z - a.z) > 1.6) {
        r.follow = true;
        this._moveTo(a, hold.x, hold.y, hold.z, 1.02);
        a.faceMode = FM_MOVE;
      }
      if (!a.moving && !s.moving) {
        if (r.follow && Math.hypot(a.x - hold.x, a.z - hold.z) < 0.15 &&
            Math.hypot(s.x - start.x, s.z - start.z) < 0.15) this._stats.fightsResolved++;
        return true;
      }
    }
    return false;
  }

  _tPhotog(v, dt) {
    const a = this._A(v, 0);
    if (!a || !a.camera) return true;
    // Finish the pan before lowering. Bring the rear leg under the body
    // before taking the first step to a new position.
    const live = this._hasCar && this._carDist2(a.x, a.z) < 150 * 150 && this._ncSpeed > 3;
    v.f[3] = live ? .34 : Math.max(0, v.f[3] - dt);
    const remaining = Math.min(v.f[0] - v.t, v.f[1] + 30 - v.total);
    const shooting = v.f[3] > 0 && remaining > 1;
    if (!a.moving) {
      if (shooting) {
        const planted = Math.abs(wrapPi(a.yaw - v.yaw)) < .12 && !a.tread.going;
        const down = (v.k & 1) && planted && v.f[3] > .18 && remaining > 1.2
          && (a.act === A_PHOTO_KNEEL || a.act === A_PHOTO && a.actT > .32);
        this._setAct(a, down ? A_PHOTO_KNEEL : A_PHOTO);
        a.lookMode = L_CAR;
        a.faceMode = FM_LOOK;
      } else {
        this._setAct(a, A_CAM_LOW);
        a.lookMode = L_NONE;
      }
    }
    if (v.t > v.f[0] && !a.moving) {
      // Change spot along the fence / rail
      const step = (this._rand() < 0.5 ? -1 : 1) * (3 + this._rand() * 3);
      const reach = v.anchor.kind === K_FRONT ? v.anchor.frontHalf - .4 : 3.6;
      v.f[2] = clamp(v.f[2] + step, -reach, reach);
      const p = this._v2;
      this._spot(v, v.f[2], 0, 0, p);
      this._moveTo(a, p.x, p.y, p.z, 1.3);
      this._setAct(a, A_CAM_LOW);
      a.faceMode = FM_MOVE;
      v.k = v.anchor.kind !== K_FRONT && this._rand() < 0.45 ? 1 : 0; // kneeling at the rail would hide them
      v.t = 0;
      v.f[0] = 18 + this._rand() * 18;
    }
    return (v.total > v.f[1] && !a.moving && !shooting && a.actT > 1) || v.total > v.f[1] + 30;
  }

  _tPhones(v, dt) {
    let alive = 0;
    const near = this._hasCar && this._carDist2(v.x, v.z) < 75 * 75 && this._ncSpeed > 3;
    // This group came to film. One leads, others may keep their phones
    // down. Give each shot a start and a stop, even during a long train.
    const arriving = near && !v.phase, leaving = !near && v.phase;
    if (arriving) v.k++;
    v.phase = near ? 1 : 0;
    for (let k = 0; k < v.n; k++) {
      const a = this._A(v, k);
      if (!a) continue;
      alive++;
      const start = 2 + k, stop = 10 + k;
      if (arriving) {
        const first = k === (v.i + v.k - 1) % v.n, roll = hash2(a.seed, v.k);
        v.f[start] = v.total + (first ? .08 + .18 * roll : .35 + .72 * roll);
        v.f[stop] = !first && roll > .79 ? 0 : v.f[start] + 2.1 + 3.9 * hash2(a.seed, v.k + .4);
      } else if (leaving) {
        v.f[stop] = v.total < v.f[start] ? 0 : Math.min(v.f[stop], v.total + .15 + .72 * a.seed);
      }
      if (a.react || a.panicStage || a.dodge || a.taken) continue;
      const filming = v.total >= v.f[start] && v.total < v.f[stop] && !this._solemnAt(a.x, a.z);
      if (k === v.f[1] && filming && a.propR >= 0 && !this._subdued && !this._alarmed) {
        this._setAct(a, A_SELFIE);
        a.faceMode = FM_YAW;
        a.faceYaw = v.yaw + Math.PI;
        a.lookMode = L_NONE;
      } else if (filming) {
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

  _tVendor(v) {
    const a = this._A(v, 0), b = this._A(v, 1), sale = v.sale, booth = sale.counter;
    if (!a || !b || (booth && !booth.available())) return true;
    const item = sale.item;
    if (!item.active || (item.owner !== a.i && item.owner !== b.i)) return true;
    if (v.phase === 0) {
      if (a.moving || b.moving) return v.t > 40;
      a.faceMode = b.faceMode = FM_YAW;
      a.faceYaw = Math.atan2(b.x - a.x, b.z - a.z);
      b.faceYaw = wrapPi(a.faceYaw + Math.PI);
      a.lookMode = b.lookMode = L_ACTOR;
      a.lookRef = b.i; b.lookRef = a.i;
      a.busy = b.busy = true;
      if (!sale.tray) this._setAct(a, A_TALK);
      this._setAct(b, A_TALK);
      sale.setHandoff();
      v.phase = 1; v.t = 0;
      return false;
    }
    if (v.phase === 1) {
      const t = (v.t - sale.wait) * sale.pace;
      sale.update(t);
      if (t > -0.21 && t < 2.66) { a.lookMode = L_PROP; a.lookRef = item.gi; }
      if (t > 0.24) { b.lookMode = L_PROP; b.lookRef = item.gi; }
      if (t > 0) this._setAct(a, !sale.tray && t > 2.24 ? A_TALK : A_HANDOVER);
      if (t > 0.73 && item.attach === AT_ROOT) this._attachProp(item.gi, a.i, AT_HAND_R);
      if (t > 0.94) this._setAct(b, A_REACH);
      if (t > 2.24 && item.owner === a.i) {
        a.propR = -1;
        this._attachProp(item.gi, b.i, AT_HAND_R);
      }
      if (t > 2.66) { a.lookMode = L_ACTOR; a.lookRef = b.i; }
      if (t < 3.58) return false;
      a.sale = b.sale = null;
      a.busy = b.busy = false;
      this._setAct(a, sale.tray ? A_TRAY : A_WALK);
      this._setAct(b, A_DRINK);
      b.sipDelay = 1.22;
      b.lookMode = L_ACTOR; b.lookRef = a.i;
      v.phase = 2; v.t = 0;
      return false;
    }
    if (v.phase === 2) {
      if (v.t < 0.42) return false;
      if (booth) {
        const p = booth.approach;
        // Turn away with the food on the outside, even when the path
        // back is at a small angle to the window.
        b.faceYaw = v.t < 0.84 ? booth.yaw + 0.65 : Math.atan2(p[0] - b.x, p[2] - b.z);
        b.lookMode = L_NONE;
      } else {
        b.lookMode = L_CAR; b.faceYaw = v.yaw;
        a.lookMode = L_NONE; a.faceYaw = wrapPi(v.yaw + Math.PI);
      }
      if (v.t < 1.06) return false;
      if (booth) {
        const p = booth.approach;
        this._moveTo(b, p[0], p[1], p[2], 1.05 + b.seed * 0.22);
        b.faceMode = FM_MOVE;
      } else {
        const p = this._v2;
        this._vendorStep(v, this._stands[v.stand].tiers - 1, p); this._queue(a, p.x, p.y, p.z);
        a.faceMode = FM_MOVE;
      }
      v.phase = 3; v.t = 0;
    }
    // At a short counter or stair landing, leave time to taste the item.
    return (!a.moving && !b.moving && v.t > 4.1) || v.t > 30;
  }

  _splash(v, cup, target) {
    if (!cup.placed || target.zeroed || !target.posed) return;
    const gi = this._vigProp(v, this._allocProp(P_CUP, -1, AT_FREE, 2));
    if (gi < 0) return;
    // From the moving straw to the front of the other fan's shirt.
    const p = this._props[gi], f = target.fr, z = 0.205 * Math.sin(cup.rx);
    p.x = cup.x + Math.sin(cup.ry) * z;
    p.y = cup.y + 0.205 * Math.cos(cup.rx);
    p.z = cup.z + Math.cos(cup.ry) * z;
    p.sim = 4;
    const fly = 0.24, depth = shirtDepth(target);
    p.vx = (f[F_TORSO + 9] + 0.26 * f[F_TORSO + 3] + depth * f[F_TORSO + 6] - p.x) / fly;
    p.vy = (f[F_TORSO + 10] + 0.26 * f[F_TORSO + 4] + depth * f[F_TORSO + 7] - p.y) / fly + 4.905 * fly;
    p.vz = (f[F_TORSO + 11] + 0.26 * f[F_TORSO + 5] + depth * f[F_TORSO + 8] - p.z) / fly;
    return p;
  }

  _tSnack(v) {
    const a = this._A(v, 0);
    if (!a || a.panicStage || a.dodge || a.taken || v.total > 24) return true;
    if (v.phase === 0) {
      if (!a.moving || a.propR !== v.p[0]) return true;
      if (a.moveLen - a.moveD > v.f[1] || !a.posed) return false;
      // Catch a toe, lift the free arm, look down after the food.
      this._setAct(a, A_SPILL, true);
      v.phase = 1; v.t = 0;
    } else if (v.phase === 1 && v.t >= .20) {
      const holder = this._props[v.p[0]];
      if (a.propR !== v.p[0] || !holder.placed || a.zeroed) return true;
      for (let i = 1; i < v.np; i++) {
        const p = this._props[v.p[i]];
        if (p.owner !== a.i || !p.placed) continue;
        this._releaseProp(p.gi, 2, 0, 0, 0);
        scatterSnack(p, i - 1, a.seed, a.speed);
        p.stand = v.stand; p.floorY = a.y;
      }
      a.lookMode = L_PROP; a.lookRef = v.p[1];
      a.speed *= .64;
      this._setAct(a, A_IDLE);
      v.phase = 2; v.t = 0;
    } else if (v.phase === 2) {
      if (a.moving || v.t < 1.34 + .96 * a.seed) return false;
      // Look at the remaining food, then finish the trip instead of
      // repeating a canned apology to a spectator who wasn't involved.
      a.lookMode = L_PROP; a.lookRef = a.propR;
      v.phase = 3; v.t = 0;
    } else if (v.phase === 3 && v.t > .66 + a.seed * .65) {
      if (v.f[3]) {
        const p = this._v1;
        this._rowPt(v.stand, v.f[2], v.row, p);
        this._moveTo(a, p.x, p.y, p.z, .68);
        this._setAct(a, A_SQUEEZE);
      }
      a.faceMode = FM_YAW; a.faceYaw = v.yaw; a.lookMode = L_CAR;
      v.phase = 4; v.t = 0;
    } else if (v.phase === 4 && !a.moving) {
      this._setAct(a, A_IDLE);
      return v.t > 3.5;
    }
    return false;
  }

  _tSpill(v, dt) {
    if (v.k) {
      if (this._subdued || this._inc.on || this._inc.hurt || this._quiet.on || this._stats.fires) return true;
      return this._tSnack(v);
    }
    const a = this._A(v, 0), b = this._A(v, 1);
    if (!a || !b) return true;
    const r = v.response;
    if (this._securityQuiet() || a.dodge || b.dodge || a.panicStage || b.panicStage || a.taken || b.taken) return true;
    if (v.phase >= 2) return this._afterSpill(v, a, b);
    switch (v.phase) {
      case 0:
        if (v.t > v.f[0]) {
          a.spillStart = a.sip;
          this._setAct(a, A_SPILL, true);
          a.faceMode = FM_YAW;
          a.faceYaw = a.yaw + wrapPi(Math.atan2(b.x - a.x, b.z - a.z) - a.yaw) * 0.34;
          a.lookMode = b.lookMode = L_PROP;
          a.lookRef = b.lookRef = a.propR;
          v.phase = 1; v.t = 0;
        }
        break;
      case 1:
        if (v.t > 0.18 && a.propR >= 0) {
          const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
          const gi = a.propR;
          this._releaseProp(gi, 2, dx / l * 0.37, 0.54, dz / l * 0.37);
          const p = this._props[gi];
          p.floorY = b.y; p.stand = v.stand; p.wx = -6.3;
          r.spray = this._splash(v, p, b);
        }
        if (r.spray && r.spray.t + dt >= 0.24) {
          r.hit = splashHit(r.spray, b, dt);
          r.spray = null; // never reconsider a miss, even if the prop slot is reused
        }
        if (!r.hit) {
          if (v.t < 0.57) break;
          // No hit, no wipe or escalation. Only the spiller apologises.
          this._setAct(a, A_APOLOGY);
          a.lookMode = L_ACTOR; a.lookRef = b.i;
          v.phase = 6; v.t = 0;
          break;
        }
        this._setAct(b, A_WIPE, true);
        this._look(b, L_POINT, b.x + 0.22 * Math.sin(b.yaw), b.y + 1.18 * b.scale, b.z + 0.22 * Math.cos(b.yaw));
        v.phase = 2; v.t = 0;
        break;
    }
    return false;
  }

  _afterSpill(v, a, b) {
    const r = v.response;
    if (r.called) return this._settleDispute(v, a, b);
    if (v.phase === 2) {
      if (v.t < r.pause) return false;
      a.faceMode = b.faceMode = FM_YAW;
      a.faceYaw = Math.atan2(r.dx, r.dz); b.faceYaw = Math.atan2(-r.dx, -r.dz);
      a.lookMode = b.lookMode = L_ACTOR;
      a.lookRef = b.i; b.lookRef = a.i;
      this._setAct(a, A_APOLOGY);
      this._setAct(b, A_IDLE);
      if (r.guard) return this._settleDispute(v, a, b);
      if (r.step && clearCast(this, v, r.step.x, r.step.z, 0.74)) {
        this._moveTo(a, r.step.x, r.step.y, r.step.z, 0.74);
      }
      v.phase = 3; v.t = 0;
    } else if (v.phase === 3) {
      if (r.paper && a.propL === r.paper.gi && b.propR < 0) {
        if (v.t < 0.57) return false; // turn toward one another before offering
        passPose(r, v.t - 0.57);
        if (r.take === 1 && grasped(r.paper, b)) {
          a.propL = -1;
          this._attachProp(r.paper.gi, b.i, AT_HAND_R);
          v.phase = 7; v.t = 0;
        } else if (v.t > 1.97) {
          // Out of reach or the receiving hand never actually arrived.
          r.take = r.offer = 1 - smooth01((v.t - 1.97) / 0.53);
          if (r.offer === 0) { v.phase = 6; v.t = 0; }
        }
        return false;
      }
      if (v.t > 0.82 + b.seed * 0.52) {
        this._setAct(b, r.step ? A_WAVE_BACK : b.seed < 0.42 ? A_ARMS_CROSSED : A_TALK);
        this._setAct(a, A_IDLE);
        v.phase = 6; v.t = 0;
      }
    } else if (v.phase === 7) {
      dabPose(r, v.t);
      if (v.t > 0.21 && b.lookMode === L_ACTOR) {
        this._look(b, L_POINT, b.x + 0.24 * Math.sin(b.yaw), b.y + 1.19 * b.scale, b.z + 0.24 * Math.cos(b.yaw));
        this._setAct(a, A_IDLE);
      }
      if (v.t > 2.84) {
        b.lookMode = L_ACTOR; b.lookRef = a.i;
        this._setAct(b, A_IDLE);
        v.phase = 6; v.t = 0;
      }
    } else if (v.t > 1.37 + a.seed * 0.83) {
      this._setAct(a, A_IDLE); this._setAct(b, A_IDLE);
      a.lookMode = b.lookMode = L_CAR;
      return true;
    }
    return false;
  }

  // Put a real guard at a checked origin before either fan objects.
  // Never add a third person after the scene has entered the camera.
  _reserveGuard(v, a, b, route) {
    if (v.stand >= 0 || v.anchor.kind !== K_FAN || this.isChild(a) || this.isChild(b) ||
        this._securityBusy(v) || this._celebrateT > 0 || Math.abs(a.y - b.y) > 0.11) return false;
    const p = route.start;
    const guard = this._spawn(R_SECURITY, p.x, p.y, p.z, Math.atan2(v.x - p.x, v.z - p.z), v);
    if (guard < 0) return false;
    this._actors[guard].busy = true;
    v.response.guard = route;
    return true;
  }

  _disputeClear(v) {
    if (this._securityQuiet() || this._celebrateT > 0) return false;
    for (let i = 0; i < 3; ++i) {
      const actor = this._A(v, i);
      if (!actor || actor.dodge || actor.panicStage || actor.taken ||
          !clearCast(this, v, actor.x, actor.z, 0.72, actor.y)) return false;
    }
    return true;
  }

  _settleDispute(v, a, b) {
    const r = v.response, route = r.guard, s = this._A(v, 2);
    if (v.phase === 0 && v.t < v.f[0]) return false;
    if (v.stand >= 0) return this._aisleDispute(v, a, b, s);
    if (!r.called) {
      r.called = true;
      this._stats.securityDispatches++;
      this._moveTo(s, route.knee.x, route.knee.y, route.knee.z, 2.95);
      this._queue(s, route.stop.x, route.stop.y, route.stop.z);
      this._setAct(s, A_RUN);
      s.faceMode = FM_MOVE; s.lookMode = L_ACTOR; s.lookRef = b.i;
      this._setAct(a, A_APOLOGY); this._setAct(b, A_TALK);
      v.phase = 3; v.t = 0;
    }
    if (v.phase === 3) {
      const distance = Math.hypot(s.x - v.x, s.z - v.z);
      this._fightPos.set(v.x, v.y + 1, v.z);
      this._fightPanic = Math.max(this._fightPanic, r.touch ? 0.26 : 0.11);
      if (!s.moving) {
        // They give ground first. Only then can security step between.
        if (distance > 0.84) return true;
        r.block = 0;
        this._setAct(a, A_IDLE); this._setAct(b, A_IDLE); this._setAct(s, A_SEPARATE);
        this._moveTo(a, route.a.x, route.a.y, route.a.z, 0.73);
        this._moveTo(b, route.b.x, route.b.y, route.b.z, 0.82);
        s.faceMode = FM_YAW; s.faceYaw = Math.atan2(v.x - s.x, v.z - s.z);
        a.lookRef = b.lookRef = s.i;
        a.faceMode = b.faceMode = FM_LOOK;
        v.phase = 4; v.t = 0;
      } else if (distance < 5.91) {
        if (!r.raised) {
          r.raised = true;
          this._setAct(a, A_GUARD); this._setAct(b, A_GUARD);
          v.t = 0;
        }
        // One brief checked swing. Recoil starts only on actual contact.
        r.block = smooth01(v.t / 0.38) * smooth01((distance - 1.42) / 0.96);
        r.extend = smooth01((v.t - 0.35) / 0.24);
        if (r.touch) r.extend *= 1 - smooth01((v.t - r.touch) / 0.27);
        else if (v.t <= 0.69 && r.extend > 0.94 && guardContact(a, b)) r.touch = v.t;
        else r.extend *= 1 - smooth01((v.t - 0.69) / 0.35);
      }
    } else if (v.phase === 4) {
      if (!a.moving && !b.moving && !r.between && v.t > 1.18) {
        if (Math.hypot(a.x - b.x, a.z - b.z) < 1.62) return true;
        // Stay just off their centreline, facing both people with room to turn.
        this._moveTo(s, mix(v.x, s.x, 0.2), mix(v.y, s.y, 0.2), mix(v.z, s.z, 0.2), 0.96);
        r.between = true;
      } else if (r.between && !s.moving && v.t > 2.26) {
        this._setAct(a, A_IDLE); this._setAct(s, A_IDLE);
        this._moveTo(b, route.knee.x, route.knee.y, route.knee.z, 1.31);
        this._queue(b, route.start.x, route.start.y, route.start.z);
        b.faceMode = FM_MOVE; b.lookMode = L_NONE;
        v.phase = 5; v.t = 0;
      }
    } else {
      if (!r.follow && Math.hypot(b.x - v.x, b.z - v.z) > 1.56) {
        r.follow = true;
        this._moveTo(s, route.knee.x, route.knee.y, route.knee.z, 1.31);
        this._queue(s, route.hold.x, route.hold.y, route.hold.z);
        s.faceMode = FM_MOVE;
      }
      if (!s.moving && !b.moving) {
        if (r.follow && Math.hypot(b.x - route.start.x, b.z - route.start.z) < 0.15 &&
            Math.hypot(s.x - route.hold.x, s.z - route.hold.z) < 0.15) this._stats.fightsResolved++;
        return true;
      }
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
        // Start along the verge, including when the stand faces away from world +Z.
        const x = ball.x - .35, yaw = Math.atan2(x - p.x, ball.z - p.z);
        const s = this._spawn(R_SECURITY, p.x, p.y, p.z, yaw, v);
        if (s >= 0) {
          const st = this._actors[s];
          st.stand = -1; // on the grass, not on the tiers
          this._moveTo(st, x, p.y, ball.z, 1.6);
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
    // Leave the reserved foot mark in place. After bouncing, the ball
    // rolls to a stop in front of the approaching steward on either verge.
    if (v.phase === 2 && v.t - dt < 1 && s.moveLen > 3 && !s.dodge && !s.panicStage && !s.taken) {
      const w = 1 - Math.max(0, 1 - v.t) ** 2, step = BALL_REACH * s.scale / s.moveLen;
      const x = mix(v.f[3], s.tx + step * (s.tx - s.sx), w);
      const z = mix(v.f[5], s.tz + step * (s.tz - s.sz), w);
      ball.rx += (z - ball.z) / BALL_RADIUS; ball.rz -= (x - ball.x) / BALL_RADIUS;
      ball.x = x; ball.z = z; ball.y = this._ground(x, z, s.y) + BALL_RADIUS;
    }
    // Let the pickup lead the gaze as he bends over the ball.
    if (v.phase === 2 && s.lookMode === L_PROP && !s.dodge && !s.panicStage &&
        !s.taken && s.moveLen - s.moveD < .85) s.lookMode = L_NONE;
    if (v.phase === 2 && !s.moving) { this._setAct(s, A_PICKUP); v.phase = 3; v.t = 0; }
    if (v.phase === 3 && v.t > 0.8) {
      ball.floorY = ball.y;
      this._attachProp(bi, s.i, AT_HAND_R);
      this._setAct(s, A_IDLE);
      s.lookMode = L_NONE;
      this._dismiss(s, v.f[9], v.f[10], v.f[11]);
      if (s.speed === 1.35 && s.moveLen > 3 && !s.dodge && !s.panicStage && !s.taken) {
        // Turn back on the spot and use the normal walk on the return.
        // Include the pivot and both ramps in the original arrival time.
        s.faceMode = FM_MOVE;
        s.vergeTurn = wrapPi(Math.atan2(s.tx - s.sx, s.tz - s.sz) - s.yaw);
        s.speed = s.moveLen / (s.moveLen / s.speed - WALK_RAMP - VERGE_PIVOT);
      }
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
        // Remember the interruption until the next shared cue. Otherwise
        // a brief reaction can snap a withdrawing hand back onto the palm.
        if (!other || a.react || a.dodge || a.panicStage || a.taken) v.f[1] = v.total;
        if (other && (close || (v.total % 7) > 6.1) && a.act !== A_HIGHFIVE && !a.react) {
          this._setAct(a, A_HIGHFIVE, true);
          a.faceMode = FM_YAW; a.faceYaw = Math.atan2(other.x - a.x, other.z - a.z);
          a.f_hf = v.total;
        } else if (a.act === A_HIGHFIVE && v.total - (a.f_hf || 0) > 1.4) {
          this._setAct(a, A_CHEER);
          a.faceMode = FM_YAW; a.faceYaw = v.yaw;
        } else if (a.act === A_CHEER && v.total - (a.f_hf || 0) > 4) this._setAct(a, A_IDLE);
        if (a.act === A_HIGHFIVE && !a.react && !a.dodge && !a.panicStage && !a.taken && !a.moving) {
          // The receiver turns back on the rebound. Keep the event clock
          // shared so neither friend misses the strike or starts a repeat.
          const turn = v.f[1] >= a.f_hf ? 1 : k ? smooth01((v.total - a.f_hf - 1.16 - .04 * a.seed) / .14) : 0;
          if (turn) a.faceYaw = wrapPi(a.yaw + wrapPi(v.yaw - a.yaw) * turn);
        }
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
    if (near && !this._subdued && !this._solemnAt(par.x, par.z)) { if (kid.act !== A_CHEER) this._setAct(kid, A_CHEER); }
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
      if (!a || a.taken || a.dodge || a.panicStage) continue;
      if (a.railWait) {
        const pit = this._pit;
        if (a.railWait > 0) {
          if (this._pitAlert(a.x, a.z)) continue;
          if (a.railWait > dt) { a.railWait -= dt; continue; }
          const photo = a.role === R_PHOTOG;
          this._pitPt(photo ? pit.photo : pit.station + PIT_WALL[a.railSlot], photo ? -5.12 : -5.20, p);
          // Walk back in file. The person behind takes their first
          // step after the neighbour has started to make room.
          const dir = Math.sign((p.x - a.x) * pit.tx + (p.z - a.z) * pit.tz);
          let blocked = false;
          for (let j = 2; j < v.n; j++) {
            const o = this._A(v, j);
            if (!o || o.railSlot < 0 || (railOrder(pit, o.railSlot) - railOrder(pit, a.railSlot)) * dir <= 0) continue;
            if (o.railWait > 0 && ((o.x - p.x) * pit.tx + (o.z - p.z) * pit.tz) * dir < .65) blocked = true;
          }
          if (blocked) continue;
          a.faceMode = FM_MOVE; a.lookMode = L_NONE; a.react = a.reply = 0;
          this._setAct(a, A_IDLE);
          this._moveTo(a, p.x, p.y, p.z, 1.55);
          a.railWait = -1;
        }
        if (a.moving) continue;
        a.railWait = 0;
        a.faceMode = FM_YAW; a.faceYaw = pit.garageYaw;
      }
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
      } else if (a.role === R_MECH) {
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
      if (!a || a.panicStage || a.dodge || a.taken) continue;
      alive++;
      if (a.moving) moving++;
    }
    if (alive === 0) return true;
    // Keep the crew at work through a caution. Ease a raised hand
    // down instead of dropping the wrist correction on one tick.
    if (v.f[5] || this._pitAlert(v.x, v.z) ||
        !this._A(v, 0) || !this._A(v, 1)) {
      v.f[5] = Math.min(1, v.f[5] + dt / .22);
      if (v.phase < 3 && v.f[5] < 1) return false;
    }
    if (v.phase === 0 && !v.f[5] && moving === 0) {
      for (let k = 0; k < v.n; k++) {
        const a = this._A(v, k);
        if (!a || a.panicStage || a.dodge || a.taken) continue;
        const o = this._A(v, k === 0 ? 1 : 0);
        this._setAct(a, k < 2 && o ? A_HIGHFIVE : A_FIST, true);
        a.faceMode = FM_YAW;
        a.faceYaw = k < 2 && o ? Math.atan2(o.x - a.x, o.z - a.z) : this._pit.garageYaw;
      }
      v.phase = 1; v.t = 0;
    } else if (v.phase === 1 && !v.f[5] && v.t > 1.1) {
      for (let k = 0; k < v.n; k++) {
        const a = this._A(v, k);
        if (!a || a.panicStage || a.dodge || a.taken) continue;
        this._setAct(a, k === 2 ? A_POINT : A_FIST);
        a.faceMode = FM_YAW;
        if (k !== 1) a.faceYaw = this._pit.garageYaw;
      }
      v.phase = 2; v.t = 0;
    } else if (v.phase < 3 && (v.f[5] || (v.phase === 2 && v.t > 2.14))) {
      v.phase = 3; v.t = 0;
    }
    if (v.phase === 2 && !v.f[5]) {
      // The observer follows the car first. One partner still has
      // the other's eye before looking back down the lane.
      for (let k = 0; k < v.n; k++) {
        const a = this._A(v, k);
        if (!a || a.panicStage || a.dodge || a.taken) continue;
        if (k === 1 && v.t > .19) a.faceYaw = this._pit.garageYaw;
        if (this._hasCar && v.t > (k === 2 ? .22 : k ? 1.88 : 1.15) &&
            this._carDist2(a.x, a.z) < 90 * 90) a.lookMode = L_CAR;
      }
    }
    if (v.phase === 3) {
      // The first to finish turns back to work. The partner follows
      // a quarter step later. The observer never left the station.
      let waiting = false;
      for (let k = 0; k < v.n; k++) {
        const a = this._A(v, k);
        if (!a || a.panicStage || a.dodge || a.taken || (v.f[6] & (1 << k))) continue;
        if (k === 1 && !v.f[5] && v.t < .28) { waiting = true; continue; }
        v.f[6] |= 1 << k;
        a.faceMode = FM_YAW; a.faceYaw = this._pit.garageYaw;
        this._setAct(a, A_IDLE);
        if (k < 2) {
          this._pitPt(this._pit.station + PIT_WALL[k], -5.20, this._v2);
          this._moveTo(a, this._v2.x, this._v2.y, this._v2.z, k ? .76 : .84);
          moving++;
        }
      }
      if (!moving && !waiting) return true;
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
            this._aimNozzle(a, v.x, v.y + 0.25, v.z, v.total, k);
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
        if (a.anchor?.booth && !a.anchor.booth.available()) this._clearCounter(a, a.anchor.booth);
        a.time += dt;
        a.actT += dt;
        if (a.passCd > 0) a.passCd -= dt;
        if (a.reactT > 0) {
          a.reactT -= dt;
          if (a.reactT <= 0) {
            a.react = 0;
            if (a.lookMode === L_POINT && !a.busy) a.lookMode = L_NONE;
            if (a.autoProp >= 0 && !a.cast) this._handProp(a, null, true);
          }
        }
        if (a.reply && (a.replyWait -= dt) <= 0) this._join(a);
        if (this._inc.on && this._inc.grade >= 2 && !a.taken && !a.cast && !a.panicStage && !a.dodge && !attached) this._grieve(a);
        if (a.gazeWait > 0) a.gazeWait -= dt; else if (a.gazeT > 0) a.gazeT -= dt;
        if (attached) {
          const h = this._actors[a.attachTo];
          if (!h.active) { this._freeActor(a); continue; }
          a.x = h.nx; a.y = h.ny; a.z = h.nz; a.yaw = h.ride ? wrapPi(h.yaw + h.fin[SY]) : h.yaw;
        } else if (!a.taken && !a.set) {
          if (a.lift > 0) {
            const speed = a.role === R_VENDOR ? (a.dropSpeed += 9.81 * dt) : 4.5;
            a.lift = Math.max(0, a.lift - speed * dt);
          }
          this._dodgeStep(a, dt);
          if (a.dodge && a.pair >= 0) { this._actors[a.pair].pair = -1; a.pair = -1; }
          if (!a.dodge) this._panicStep(a, dt);
          this._move(a, dt);
          this._face(a, dt);
          if (a.panicStage === 8 && a.pair >= 0) this._ledAlong(a, this._actors[a.pair], dt);
        }
        // Distance / view culling
        const dx = a.x - this._camPos.x, dy = a.y - this._camPos.y, dz = a.z - this._camPos.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        a.dist = Math.sqrt(d2);
        a.inView = a.dist < 8 || (dx * this._camFwd.x + dy * this._camFwd.y + dz * this._camFwd.z) > -0.2 * a.dist;
        a.onScreen = a.dist < (a.cast || a.taken ? 185 : this._reach) && (a.dist < 8 || dx * this._camFwd.x + dy * this._camFwd.y + dz * this._camFwd.z > 0.15 * a.dist);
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
        const security = this._vCount[V_SECURITY_RUN] && a.vig >= 0 && this._vigs[a.vig].type === V_SECURITY_RUN;
        if (!security && ((this._frame + i) & 3) === 0 && !a.taken) this._watchRace(a, dt * 4);
        // Nobody is ever drawn where a car is passing at that moment
        a.ghost = attached ? this._actors[a.attachTo].ghost : !a.taken && this._underCar(a.x, a.y, a.z) !== null;
        if (a.dist > 185 || !a.shown || a.ghost) {
          if (!a.zeroed) this._zeroActor(a);
          a.lodAcc = 0;
          continue;
        }
        a.lodAcc += dt;
        if (!a.inView && a.posed && !attached && !security && a.dist > 12) {
          // A responder can walk in and out of the picture while
          // carrying something. Keep the stride on its way, including
          // the final settling step. A parked responder needs no work.
          if (!a.cast) continue;
          const g = a.tread;
          if (!g.going && g.U[0] < 0 && g.U[1] < 0 && g.x === a.x && g.z === a.z && g.yaw === a.yaw) {
            a.lodAcc = 0;
            continue;
          }
        }
        if (a.dist > 70 && a.posed && !security && ((i & 1) !== lodFrame)) continue;
        this._evalPose(a, a.lodAcc);
        a.lodAcc = 0;
        this._rig(a);
        if (this.figures && isCrew(a.role)) this._figure(a);
        a.posed = true;
        a.zeroed = false;
        posed++;
      }
    }
    if (posed > 0) {
      this._palm.needsUpdate = true;
      this._ankle.needsUpdate = true;
      for (let m = 0; m < NBODY; m++) this._body[m].instanceMatrix.needsUpdate = true;
    }
    this._stats.activeActors = active;
    this._stats.poseUpdates = posed;
  }

  /** The real body of a rescuer, on the frames of _rig(). While the bodies are on their way he has the simple one; then one after the other changes, also in plain view: rather that than a jointed doll for a whole rescue. */
  _figure(a) {
    const F = this.figures, near = a.inView && a.dist < FIGURES_SEEN;
    if (a.fig >= 0 && !F.ready) { F.drop(a.fig, false); this._simple(a, true); a.fig = -1; } // the graphics card has lost the bodies
    if (a.fig < 0) {
      if (!F.ready) { if (this._figWait < FIGURES_AFTER) this._figWait = FIGURES_AFTER - 0.01; a.simple ||= near; return; }
      if (a.simple && near) { if (this._time - this._changed < 0.1) return; this._changed = this._time; }
      a.fig = F.wear(crewLook(ROLE_OF[a.role], a.seed, a.look, F.rows));
      if (a.fig < 0) return;
      a.simple = false; a.figT = this._time;
      this._simple(a, false);
    }
    F.pose(a.fig, a.fr, F_PELV, F_ROOT, a.fin, a.leftHand, a.rightHand, (a.tgt[HY] - a.fin[HY]) * 1.6, (a.fin[HP] - a.tgt[HP]) * 1.6, clamp(this._time - a.figT, 0, 0.5), a.tread.leg, F_BASE, true, a.fixation ?? (a.tracking ? a.sight : null), a.tracking || !!(a.fixation && a.balance));
    if (a.speaking) F.talk(a.fig);
    a.figT = this._time;
  }

  /** The things of the crews in the shape crew-figures.js has for them. @returns whether the simple extinguishers are still needed */
  _things(all) {
    const F = this.figures, ext = this._propSlots[P_EXT], kit = this._propSlots[P_KIT], at = this._propKit[P_KIT];
    let plain = !F.ready;
    for (let i = 0; i < ext.length; i++) if (this._held(ext[i], all) && !F.thing(THING.EXTINGUISHER, this._propArr[P_EXT], i * 16)) plain = true;
    for (let i = 0; i < kit.length; i++) {
      const p = kit[i];
      if (!p.active) continue;
      const thing = p.sub === T_STRETCHER ? THING.STRETCHER : p.sub === T_CUTTER ? THING.CUTTER : p.sub === T_BAG ? THING.BAG : -1;
      if (thing < 0) continue;
      const show = this._held(p, all) && !F.thing(thing, this._propArr[P_KIT], i * 16, p.cab ? p : null) || !F.ready ? p.sub : -9; // no simple shape has this number
      if (at.array[i * 4] !== show) { at.array[i * 4] = show; at.needsUpdate = true; }
    }
    for (let i = 0; i < MAX_ACTORS; i++) { const a = this._actors[i]; if (a.active && a.fig >= 0 && a.act === A_RADIO && !a.own && a.propL < 0) F.radio(a.fig); }
    return plain;
  }

  _held(p, all) { return p.active && !p.zeroed && (all || p.owner < 0 || this._actors[p.owner].onScreen); }

  /** Show or hide the simple body; its frames go on being written, other modules read them. */
  _simple(a, on) {
    const w = on ? 0 : -1;
    for (let m = 0; m < NBODY; m++) {
      const at = this._trim[m], k = this._bodyMult[m];
      for (let s = 0; s < k; s++) at.array[(a.mi * k + s) * 4 + 3] = w;
      at.needsUpdate = true;
    }
  }

  _zeroActor(a) {
    const i = a.mi;
    for (let m = 0; m < NBODY; m++) {
      const arr = this._bodyArr[m];
      if (this._bodyMult[m] === 2) { zeroWrite(arr, i * 32); zeroWrite(arr, i * 32 + 16); }
      else zeroWrite(arr, i * 16);
      this._body[m].instanceMatrix.needsUpdate = true;
    }
    if (a.fig >= 0) this.figures.drop(a.fig, true);
    a.zeroed = true;
    a.posed = false;
  }

  _panicStep(a, dt) {
    if (!a.panicStage) return;
    if (a.startle > 0 && (a.startle -= dt) <= 0) this._takeCover(a);
    a.panicT -= dt;
    if (a.panicT > 0) return;
    switch (a.panicStage) {
      case 5: // the fright has reached them
        a.panicStage = 1; a.panicT = a.startle + 0.31 + hash2(a.seed, 42) * 0.70;
        break;
      case 1:
        // ducked; now stumble/fall or flee, or first to the child
        if (a.pair >= 0) this._toChild(a);
        else if (a.f_fall) { a.panicStage = 2; a.panicT = 0.85 + hash2(a.seed, 43) * 0.88; }
        else this._startFlee(a);
        break;
      case 2: a.panicStage = 3; a.panicT = 0.90 + hash2(a.seed, 44) * 0.59; break;
      case 3: this._startFlee(a); break;
      case 6: { // a grown-up on the way to the child; the child just waits
        const o = a.pair >= 0 ? this._actors[a.pair] : null;
        if (!o || !o.active || o.dodge || !o.panicStage) { a.pair = -1; this._startFlee(a); break; }
        if (a.role === R_KID) { a.panicT = 0.1; break; }
        if (a.moving) { a.panicT = 0.05; break; }
        a.panicStage = 7; o.panicStage = 7;
        a.panicT = o.panicT = a.hazard ? 0.22 + 0.18 * a.seed : 1.1 + a.seed * 1.2;
        break;
      }
      case 7: { // held; now away together, walking
        if (a.role === R_KID) { if (a.pair < 0 || !this._actors[a.pair].panicStage) { a.pair = -1; this._startFlee(a); } else a.panicT = 0.1; break; }
        const o = a.pair >= 0 ? this._actors[a.pair] : null;
        this._startFlee(a);
        a.speed = a.hazard ? 2.3 + 0.4 * a.seed : 1.56 + hash2(a.seed, 45) * 0.38;
        if (o && o.active) { o.panicStage = 8; o.panicT = 0; }
        break;
      }
      case 8: { // the child, led by the hand
        const o = a.pair >= 0 ? this._actors[a.pair] : null;
        if (o && o.active && o.panicStage === 4 && !o.dodge) break;
        a.pair = -1; a.panicStage = 4; a.moving = false; a.panicT = 0;
        break;
      }
      case 4:
        if (!a.moving) {
          a.panicStage = 0;
          a.f_evacStop = NaN;
          a.hazard = null;
          a.pair = -1;
          if (a.cast) { a.faceMode = FM_YAW; a.faceYaw = a.yaw; break; } // the caller takes over again
          a.busy = false;
          this._setAct(a, A_HANDS_HEAD);
          a.react = 0;
          this._look(a, L_POINT, a.panicX, a.y, a.panicZ);
          a.faceMode = FM_LOOK;
          if (a.railWait && a.vig === this._pit?.vig) { a.busy = true; break; }
          this._dismiss(a);
          a.solemn = 0;
          a.leaveWait = 9 + a.seed * 6 + (this._inc.on ? 40 : 0); // stand back and watch before leaving
        } else a.panicT = 0;
        break;
      default: a.panicStage = 0;
    }
  }

  _toChild(a) {
    const o = this._actors[a.pair];
    if (!o.active || !o.panicStage || o.dodge || a.dodge) { a.pair = -1; this._startFlee(a); return; }
    a.panicStage = 6; a.panicT = 0.05;
    if (a.role === R_KID) return;
    // Between the child and the danger, the child held to the chest
    let dx = o.x - a.panicX, dz = o.z - a.panicZ;
    const l = Math.hypot(dx, dz) || 1, gap = 0.36;
    dx /= l; dz /= l;
    if (a.stand >= 0) { // along the row
      const st = this._stands[a.stand], e = Math.sign((a.x - o.x) * st.rx + (a.z - o.z) * st.rz) || 1;
      dx = -st.rx * e; dz = -st.rz * e;
    }
    this._moveTo(a, o.x - dx * gap, a.stand >= 0 ? o.y : this._floor(a, o.x - dx * gap, o.z - dz * gap), o.z - dz * gap, 3.1);
    a.faceMode = a.moving ? FM_MOVE : FM_LOOK;
    this._look(a, L_ACTOR); a.lookRef = o.i;
    o.panicStage = 6; o.panicT = 0.05;
    o.moving = false;
    o.faceMode = FM_YAW; o.faceYaw = Math.atan2(-dx, -dz);
    o.lookMode = L_NONE;
  }

  _alongRail(a, along, crash, p) {
    const pit = this._pit;
    // Keep the same order in the file even if the person in front
    // is still taking cover. The end slots stay clear of the cabinets.
    let before = 0, after = 0;
    for (const o of this._actors) {
      if (!o.active || o === a || o.railSlot < 0) continue;
      if (railOrder(pit, o.railSlot) < railOrder(pit, a.railSlot)) before++; else after++;
    }
    const tight = pit.maxRail - pit.minRail < 13;
    const pitch = tight ? .55 : .69;
    const lo = pit.minRail + pitch * before, hi = pit.maxRail - pitch * after;
    const reach = (a.hazard?.clear ?? 4) + 1;
    const left = crash - lo, right = hi - crash;
    const back = left >= reach && right >= reach ? along < crash : left > right;
    // A second fire can close the route. Where the two warning
    // areas meet, split the remaining width between the people
    // already there. Never aim for the other side of a fire.
    let lower = -Infinity, upper = Infinity;
    for (const f of this._hazards) {
      if (!f.active || Math.abs(f.y - a.y) > 2.8) continue;
      const x = (f.x - pit.bx) * pit.tx + (f.z - pit.bz) * pit.tz;
      const z = (f.x - pit.bx) * pit.fx + (f.z - pit.bz) * pit.fz - pit.wallShift + 5.2;
      const square = (f.clear + .75) ** 2 - z * z;
      if (square <= 0) continue;
      if (x <= along) lower = Math.max(lower, x + Math.sqrt(square));
      else upper = Math.min(upper, x - Math.sqrt(square));
    }
    if (lower > pit.minRail && upper < pit.maxRail) {
      const middle = .5 * (lower + upper + pitch * (before - after));
      this._pitPt(clamp(middle, lo, hi), -5.54, p);
      return;
    }
    const target = back ? Math.min(along - 4, crash - reach - 1.5) - pitch * after
      : Math.max(along + 4, crash + reach + 1.5) + pitch * before;
    this._pitPt(clamp(target, lo, hi), tight ? -5.54 : -5.20, p);
  }

  _startFlee(a) {
    a.panicStage = 4;
    a.panicT = 0;
    // Independent draws, so the first person up need not be the fastest
    // and the fastest need not always have the longest journey.
    const pace = hash2(a.seed, 46);
    a.fleeAge = a.fleeSpeed = a.fleeLook = 0;
    a.fleePush = 4.3 + 3.9 * hash2(a.seed, 47);
    a.fleeCheck = hash2(a.seed, 48) < 0.54 ? 1.15 + 1.75 * hash2(a.seed, 49) : Infinity;
    a.lookMode = L_NONE;
    a.faceMode = FM_MOVE;
    const p = this._v3;
    if (a.stand >= 0) {
      const crash = this._standAlong(a.stand, a.panicX, a.panicZ);
      const lx = this._standAlong(a.stand, a.x, a.z);
      const speed = (a.role === R_KID ? 2.35 : 2.65) + 1.57 * pace;
      if (Number.isFinite(a.f_evacStop) && !a.hazard) {
        const row = this._stands[a.stand].tiers - 1;
        this._rowPt(a.stand, lx, row, p); this._queue(a, p.x, p.y, p.z);
        this._rowPt(a.stand, a.f_evacStop, row, p); this._queue(a, p.x, p.y, p.z);
        a.speed = speed;
      } else {
        const ax = this._aisleNear(a.stand, lx, crash);
        this._climbOut(a, ax, ax > crash ? 1 : -1, speed);
      }
      return;
    }
    if (a.inPit && this._pit) {
      // Crew run into the garages, never out onto the lane or the track
      const along = (a.x - this._pit.bx) * this._pit.tx + (a.z - this._pit.bz) * this._pit.tz;
      const crash = (a.panicX - this._pit.bx) * this._pit.tx + (a.panicZ - this._pit.bz) * this._pit.tz;
      if (a.railSlot >= 0) {
        // Stay on the raised walkway. Running to the garage would mean
        // going through the rail and straight across the fast lane.
        this._alongRail(a, along, crash, p);
      } else this._pitPt(along + (along > crash ? 5 : -5), 2.4, p);
      this._moveTo(a, p.x, p.y, p.z, 2.95 + 1.98 * pace);
      return;
    }
    const speed = a.role === R_KID ? 2.40 + 1.07 * pace : 2.78 + 2.25 * pace;
    const safe = a.hazard ? a.hazard.clear + 1.5 + 1.8 * a.seed : 9 + 2 * a.seed;
    const path = this._exitPath;
    const n = a.cast && this.relay?.escapeRoute?.(a.group, a.x, a.z, a.panicX, a.panicZ, safe, path);
    if (n) {
      a.speed = speed;
      for (let k = 0; k < n * 2; k += 2) this._queue(a, path[k], this._floor(a, path[k], path[k + 1]), path[k + 1]);
      return;
    }
    const l = Math.hypot(a.x - a.panicX, a.z - a.panicZ);
    // Out of the frightening circle and some more, but not across the road or through a stall
    const run = a.hazard ? Math.max(3, safe - l + 1.8) : clamp(this._panicR + 9 - l, 15, 30) * (0.8 + 0.4 * a.seed);
    safeGround(this, a, run, p);
    this._moveTo(a, p.x, p.y, p.z, speed);
  }

  /** The child keeps to the left of whoever leads it, on the side away from the danger. */
  _ledAlong(a, o, dt) {
    // By the hand, and in a stand on the side away from the drop
    const st = a.stand >= 0 ? this._stands[a.stand] : null, side = st && Math.cos(o.yaw) * st.fx - Math.sin(o.yaw) * st.fz < 0 ? -0.34 : 0.34;
    o.leadR = side < 0;
    const ox = Math.cos(o.yaw) * side + Math.sin(o.yaw) * 0.08, oz = -Math.sin(o.yaw) * side + Math.cos(o.yaw) * 0.08;
    const k = 1 - Math.exp(-6 * dt);
    a.x += (o.x + ox - a.x) * k; a.z += (o.z + oz - a.z) * k;
    a.y = a.stand >= 0 ? o.y : this._floor(a, a.x, a.z);
    a.yaw = wrapPi(a.yaw + wrapPi(o.yaw - a.yaw) * k);
    a.faceMode = FM_YAW; a.faceYaw = a.yaw;
    a.speed = o.speed;
    a.moving = false;
  }

  /** Things on the ground nobody can walk through: [x, z, radius]. */
  _buildObstacles() {
    const list = [];
    for (const it of this._layout?.items || []) {
      const h = it && it.half, q = it && it.pos;
      if (!q) continue;
      const hx = Array.isArray(h) ? h[0] : h?.x ?? 0.5, hy = Array.isArray(h) ? h[1] : h?.y ?? 0.5, hz = Array.isArray(h) ? h[2] : h?.z ?? 0.5;
      if (hy < 0.2) continue;
      const x = Array.isArray(q) ? q[0] : q.x, z = Array.isArray(q) ? q[2] : q.z, r = Math.min(hx, hz), L = Math.max(hx, hz);
      // Long ones (coaches, lorries) as a row of circles
      const n = Math.max(1, Math.round(L / Math.max(0.4, r))), yaw = it.yaw || 0;
      const ux = hx > hz ? Math.cos(yaw) : Math.sin(yaw), uz = hx > hz ? -Math.sin(yaw) : Math.cos(yaw);
      for (let k = 0; k < n; k++) {
        const o = n > 1 ? (k / (n - 1) * 2 - 1) * (L - r) : 0;
        list.push(x + ux * o, z + uz * o, r + 0.35);
      }
    }
    this._obst = new Float32Array(list);
  }
  /** Room for somebody to sit down: clear of things, stands and rows of people, and well off the road. */
  _openSpot(x, z, r) {
    const ob = this._obst;
    for (let k = 0; k < ob.length; k += 3) {
      const dx = x - ob[k], dz = z - ob[k + 1], q = ob[k + 2] + r;
      if (dx * dx + dz * dz < q * q) return false;
    }
    const ud = this._amb?.userData || {}, lay = this._layout || {};
    for (const s of ud.crowdStands || []) if (s?.base && this._inBox(s.base, s.right[0], s.right[2], s.fwdOut[0], s.fwdOut[2], s.L * 0.5 + r, -0.5 - r, (s.depth || 8) + r, x, z)) return false;
    for (const b of [...(ud.banks || lay.banks || []), ...(ud.railCrowds || lay.railCrowds || [])]) {
      const q = this._bankFrame(b);
      if (q && this._inBox(b.base, q.rx, q.rz, q.fx, q.fz, b.L * 0.5 + r * 0.6, -0.4, (b.depth || (b.rows || 1) * 0.75) + r * 0.5, x, z)) return false;
    }
    return !(this._verge(x, z) < 5) && !this._inPitLane(x, z);
  }
  _inBox(b, rx, rz, fx, fz, half, d0, d1, x, z) {
    const dx = x - b[0], dz = z - b[2], deep = dx * fx + dz * fz;
    return Math.abs(dx * rx + dz * rz) < half && deep > d0 && deep < d1;
  }

  /** How many of them a straight walk would bump into. */
  _blocked(x0, z0, x1, z1) {
    const ob = this._obst, dx = x1 - x0, dz = z1 - z0, l2 = dx * dx + dz * dz || 1;
    let n = 0;
    for (let k = 0; k < ob.length; k += 3) {
      const ex = ob[k] - x0, ez = ob[k + 1] - z0;
      if (Math.abs(ex) > 45 || Math.abs(ez) > 45) continue;
      const r = ob[k + 2];
      if (ex * ex + ez * ez < r * r) continue; // starts there: standing in a doorway or at a counter
      const u = clamp((ex * dx + ez * dz) / l2, 0, 1), qx = ex - dx * u, qz = ez - dz * u;
      if (qx * qx + qz * qz < r * r) n++;
    }
    return n;
  }
  /** Follow the chosen route. Starting, braking for a turn and taking the steps
   * change actual distance travelled, which in turn drives the planted feet.
   * An imminent car has its own jump and sprint and never waits in this queue. */
  _escapeStep(a, dt) {
    const dx = (a.tx - a.sx) / a.moveLen, dz = (a.tz - a.sz) / a.moveLen;
    const left = a.moveLen - a.moveD, slope = Math.abs(a.ty - a.sy) / a.moveLen;
    const stairs = a.stand >= 0 && slope > 0.12;
    let pace = a.speed * (stairs ? 0.72 : 1);
    a.fleeAge += dt;
    // A few steal a look back mid-run, others concentrate on their footing.
    const since = a.fleeAge - a.fleeCheck;
    a.fleeLook = !stairs && a.pair < 0 ? smooth01(since / 0.28) * smooth01((0.95 - since) / 0.37) * smooth01((left - 1) / 2) : 0;
    pace *= 1 - a.fleeLook * 0.21;
    const brake = 5.2, v = a.fleeSpeed;
    let exit = 0;
    if (a.pathI < a.pathN) {
      const i = 3 * a.pathI, x = a.path[i] - a.tx, z = a.path[i + 2] - a.tz;
      const turn = (dx * x + dz * z) / Math.max(0.01, Math.hypot(x, z));
      exit = pace * (0.56 + 0.44 * turn);
    }
    // Limit the velocity at the end of this frame. The stopping distance
    // must include the trapezoid travelled inside the frame itself.
    const dv = brake * dt;
    pace = Math.min(pace, Math.sqrt(Math.max(0, exit * exit + 2 * brake * left - dv * (v - 0.25 * dv))) - 0.5 * dv);
    let room = Infinity;
    // In single file, take shorter steps behind a slower neighbour. A person
    // crossing the lane or walking the other way must not lock up both paths.
    if (a.stand >= 0 || a.inPit) for (const o of this._actors) {
      if (!o.active || o === a || o.stand !== a.stand || o.inPit !== a.inPit || Math.abs(o.y - a.y) > 0.75) continue;
      const file = Number.isFinite(a.f_evacStop) && Number.isFinite(o.f_evacStop) && !a.hazard && !o.hazard;
      const onRail = a.railSlot >= 0 && o.railSlot >= 0;
      // The deck has no passing lane. Respect a neighbour even
      // during the first flinch, at rest or heading the other way.
      if (onRail) {
        const pit = this._pit;
        const dir = Math.sign((a.tx - a.sx) * pit.tx + (a.tz - a.sz) * pit.tz);
        const ahead = dir * ((o.x - a.x) * pit.tx + (o.z - a.z) * pit.tz);
        if (ahead > 0 && ahead < 3) {
          const gap = Math.max(0, ahead - .51);
          room = Math.min(room, gap);
          const forward = o.panicStage === 4 && o.moving &&
            ((o.tx - o.sx) * pit.tx + (o.tz - o.sz) * pit.tz) * dir > 0;
          pace = Math.min(pace, (forward ? o.fleeSpeed : 0) + gap * 4);
        }
        continue;
      }
      const waiting = file && stairs && (o.panicStage === 1 || o.panicStage === 5);
      if (!waiting && (o.panicStage !== 4 || !o.moving)) continue;
      const x = o.x - a.x, z = o.z - a.z, ahead = x * dx + z * dz;
      if (ahead <= 0 || ahead > 3 || Math.abs(x * dz - z * dx) >= (file && stairs ? .48 : .39)) continue;
      const alignment = waiting ? 0 : ((o.tx - o.sx) * dx + (o.tz - o.sz) * dz) / o.moveLen;
      if (!waiting && alignment < .85 && !(file && stairs)) continue;
      const gap = Math.max(0, ahead - (file ? .55 : .49));
      room = Math.min(room, gap);
      pace = Math.min(pace, (waiting ? 0 : o.fleeSpeed * alignment) + (gap - 0.25) * 2);
    }
    // At a dead end between two warnings stop under cover. Once
    // clear, the same people need to be able to turn back to work.
    if (a.railSlot >= 0 && a.fleeAge > 1.4 && room < .02 && v < .08 && pace < .05) {
      a.moving = false;
      return 0;
    }
    a.fleeSpeed = Math.max(0, v + clamp(pace - v, -brake * dt, a.fleePush * dt));
    const step = (v + a.fleeSpeed) * 0.5 * dt;
    if (room < step) a.fleeSpeed = room / dt;
    return Math.min(step + 1e-7 >= left ? Math.max(step, left) : step, room);
  }

  _walkCorner(a) {
    const len = a.moveLen;
    a.strideSpeed = a.speed;
    a.exitR = 0;
    let bend = 0, arrive = 1;
    for (let k = a.pathI; k < a.pathN; k++) {
      const dx = a.path[k * 3] - a.tx, dz = a.path[k * 3 + 2] - a.tz;
      const d = Math.hypot(dx, dz);
      if (d < .001) continue;
      const x = a.tx - a.sx, z = a.tz - a.sz;
      const dot = x * dx + z * dz;
      bend = Math.atan2(z * dx - x * dz, dot);
      const cos = clamp(dot / (d * len), 0, 1);
      arrive = 1 - cos * cos;
      if (cos > 0 && cos < 1) {
        // Join shallow changes of heading with a tangent arc. Even
        // in a narrow aisle its midpoint stays within 3 cm of the mark.
        a.exitX = dx / d - x / len; a.exitZ = dz / d - z / len;
        a.exitR = Math.min(.49 * len, .49 * d, .26 * cos, .12 / Math.sqrt(2 - 2 * cos));
      }
      break;
    }
    a.arrive = arrive;
    a.bend = bend;
  }

  // Integrate an ease in velocity, not a blend of two poses. Work
  // in metres at cruising speed. The two ramps add their lost time
  // to the journey, so there is no compensating sprint in the middle.
  _walkSegment(a, travel) {
    const len = a.moveLen;
    if (len < .001) return len + travel;
    if (!a.routeD) this._walkCorner(a);
    const { strideSpeed: speed, bend, arrive } = a;
    const ramp = Math.min(len * .49, speed * WALK_RAMP);
    const duration = len + .5 * ramp * (a.depart + arrive);
    const distance = a.routeD += travel;
    const elapsed = a.vergeTurn ? Math.max(0, distance - VERGE_PIVOT * speed) : distance;
    const left = duration - elapsed;
    // One continuous heading across the waypoint. The hips are
    // already turning on the approach and finish over the next step.
    const lead = Math.min(.54 * speed, .64 * duration);
    const follow = Math.min(.28 * speed, .36 * duration);
    a.turnAhead = bend * smooth01(.66 * (1 - left / lead))
      - a.previousBend * smooth01(.34 * (1 - elapsed / follow));
    if (a.vergeTurn) a.turnAhead = -a.vergeTurn * (1 - smooth01(distance / (.76 * speed)));
    if (left <= 0) return len - left;
    if (elapsed < ramp) return easeStep(elapsed, ramp, a.depart);
    if (left < ramp) return len - easeStep(left, ramp, arrive);
    return elapsed - .5 * ramp * a.depart;
  }

  _move(a, dt) {
    if (!a.moving) return;
    if (a.f_delay > 0) return;
    const scene = a.vig >= 0 ? this._vigs[a.vig] : null;
    const sale = scene?.type === V_VENDOR || (scene?.type === V_SPILL && scene.k);
    // Waypoint-only movers have no skeleton. Interrupt a planted step
    // immediately when the evacuation controller takes over.
    if (a.tread) {
      if (a.dodge || a.panicStage || a.stand < 0) a.tread.flight = null;
      else if (!a.moveD) a.tread.flight = stairWalk(a, this._stands[a.stand]);
    }
    const flight = a.tread?.flight;
    if (flight) dt *= flight.n / (flight.n + 1) * Math.min(1, 1.03 * Math.sqrt(a.scale) / a.speed);
    // Keep timed rescues, dodges, stairs and counter service on
    // their respective clocks. An ordinary walker owns the stride.
    const walk = a.tread && !a.cast && !a.own && !a.dodge && !a.panicStage &&
      !sale && !scene?.response && !isRescueRole(a.role) && scene?.type !== V_SECURITY_RUN &&
      a.stand < 0 && a.faceMode === FM_MOVE && a.speed > 0 && a.routeD >= 0;
    // A standing fan finishes a committed jump before taking the first ordinary step.
    if (walk && a.landBy > a.time && a.inView && !a.zeroed) return;
    if (walk) a.moveD = this._walkSegment(a, a.speed * dt);
    else if (sale && !a.dodge && !a.panicStage) {
      // Come to rest before reaching across the counter or turning with a
      // full tray. Keep speed through a waypoint on the stairs.
      const start = Math.min(1, 0.13 + scene.t / 0.37);
      const stop = a.pathI < a.pathN ? 1 : Math.min(1, 0.08 + (a.moveLen - a.moveD) / 0.32);
      a.moveD += a.speed * dt * start * stop;
    } else a.moveD += a.panicStage === 4 && !a.dodge ? this._escapeStep(a, dt) : a.speed * dt;
    if (!walk) { a.routeD = -1; a.turnAhead = 0; }
    // A frame may span several waypoints. Spend the remaining distance on
    // the next segment so the gait never sees a false stop at a corner.
    while (a.moveD >= a.moveLen) {
      const remaining = a.moveD - a.moveLen;
      a.x = a.tx; a.z = a.tz;
      a.y = a.stand >= 0 || Number.isFinite(a.deck) || a.pathI < a.pathN ? a.ty : this._floor(a, a.x, a.z);
      if (a.pathI < a.pathN) {
        const o = a.pathI * 3;
        a.pathI++;
        this._startSeg(a, a.path[o], a.path[o + 1], a.path[o + 2], walk);
        if (!walk) a.routeD = -1;
        a.moveD = walk ? this._walkSegment(a, remaining) : remaining;
        a.moving = true;
      } else {
        a.moving = false;
        if (a.tread?.flight) a.tread.flight.step = a.tread.flight.n + 1;
        a.pathN = 0; a.pathI = 0;
        return;
      }
    }
    const u = a.moveD / a.moveLen;
    if (a.tread?.flight) return followStairs(a, a.tread.flight, u);
    a.x = a.sx + (a.tx - a.sx) * u;
    a.z = a.sz + (a.tz - a.sz) * u;
    if (walk) {
      const left = a.moveLen - a.moveD;
      if (a.moveD < a.entryR) {
        const k = .25 * (a.entryR - a.moveD) ** 2 / a.entryR;
        a.x += k * a.entryX; a.z += k * a.entryZ;
      } else if (left < a.exitR) {
        const k = .25 * (a.exitR - left) ** 2 / a.exitR;
        a.x += k * a.exitX; a.z += k * a.exitZ;
      }
    }
    a.y = a.sy + (a.ty - a.sy) * u;
    // On open ground they follow the terrain, not the straight line between two points
    if (a.stand < 0) a.y = this._floor(a, a.x, a.z);
  }

  // A racing car is the background of a selfie. Give the spectator
  // time to lower the phone and check the result before looking up.
  // Explicit incident targets and reactions always take precedence.
  _checkingPhone(a) {
    return a.gazeCar && !a.react && a.propR >= 0 &&
      (a.act === A_SELFIE || a.act === A_PHONE_LOW && a.actT < 1.2) && this._vigs[a.vig]?.type === V_PHONES;
  }

  _face(a, dt) {
    if (a.aside && a.panicStage && a.panicStage <= 5 && a.startle < .14 && !a.moving) {
      a.yaw = wrapPi(a.yaw + wrapPi(a.asideYaw - a.yaw) * (1 - Math.exp(-16 * dt)));
      return;
    }
    let want = a.yaw;
    const shooting = a.camera && !a.moving && !a.panicStage && !a.dodge && !a.taken && a.vig >= 0;
    const watching = a.gazeT > 0 && a.gazeWait <= 0 && !a.moving && !a.dodge && !a.panicStage && !this._checkingPhone(a);
    if (shooting) want = this._vigs[a.vig].yaw;
    else if (watching && !a.gazeCar && !a.own && a.act !== A_SIT && a.react !== A_TURN_AWAY && !isRescueRole(a.role)) {
      const rel = wrapPi(Math.atan2(a.gazeX - a.x, a.gazeZ - a.z) - a.yaw);
      want = a.yaw + Math.sign(rel) * Math.max(0, Math.abs(rel) - 0.55);
    } else if (watching && !a.busy && !a.cast && a.faceMode !== FM_LOOK && this._gazeAt(a, this._v3)) {
      // Only as far as the neck cannot reach, and back again once it has gone (faceYaw keeps the old heading)
      if (a.faceMode === FM_MOVE) { a.faceMode = FM_YAW; a.faceYaw = a.yaw; }
      const rel = wrapPi(Math.atan2(this._v3.x - a.x, this._v3.z - a.z) - a.faceYaw);
      a.yaw = wrapPi(a.yaw + wrapPi(a.faceYaw + Math.sign(rel) * Math.max(0, Math.abs(rel) - 1.35) - a.yaw) * (1 - Math.exp(-3.5 * dt)));
      return;
    } else if (a.moving && a.faceMode === FM_MOVE) {
      const dx = a.tx - a.sx, dz = a.tz - a.sz;
      if (dx * dx + dz * dz > 1e-6) want = Math.atan2(dx, dz) + (a.turnAhead || 0);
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
    const rate = a.panicStage ? 13 : a.moving ? 7 : 4.5;
    const turn = a.railSlot >= 0 ? 5.6 : 9;
    const most = (a.panicStage ? turn : this.turnRate[a.moving ? 1 : 0]) * dt; // it takes steps to turn round
    let turnBy = clamp(diff * (1 - Math.exp(-rate * dt)), -most, most);
    // A phone can switch from tracking to checking the screen in one
    // tick. Let the standing turn build from the last planted step.
    if ((a.act === A_PHONE_LOW || a.act === A_SELFIE || a.act === A_PHONE) &&
        !a.moving && !a.react && !a.dodge && !a.taken && !a.panicStage && (!watching || a.gazeCar) &&
        a.propR >= 0 && this._vigs[a.vig]?.type === V_PHONES && a.posed && !a.zeroed && !a.lodAcc && a.wasDt > 0) {
      const last = clamp(a.wasSpun * dt / a.wasDt, -most, most), change = 24 * dt * dt;
      turnBy = clamp(turnBy, last - change, last + change);
    }
    a.yaw = wrapPi(a.yaw + turnBy);
  }

  /**
   * People look up for a car, not always and not all at once: up the road before it arrives, after it as it goes.
   * Looking interrupts nothing (the head turns, hands go on working); some of those with free hands cheer as well.
   */
  _watchRace(a, dt) {
    // A scheduled glance at a crash has priority both while turning and while watching.
    if (a.gazeT > 0 && !a.gazeCar) { a.passOn = false; return; }
    const share = a.cast ? a.watch : WATCH[a.role];
    if (!(share > 0) || a.panicStage || a.dodge || a.act === A_LIE || a.act === A_NAP || !a.cast && a.solemn === 1) { a.passOn = false; return; }
    const n = this._tn;
    if (n && (!Number.isFinite(a.trackS) || (a.x - a.trackX) * (a.x - a.trackX) + (a.z - a.trackZ) * (a.z - a.trackZ) > 64)) {
      const i = this._trackIdx(a.x, a.z);
      a.trackS = this._ts[i]; a.trackX = a.x; a.trackZ = a.z;
    }
    let best = null, score = Infinity, when = 0;
    for (let k = 0; k < MAX_CARS; k++) {
      const c = this._cars[k];
      if (!c.on || c.fresh < 2 || c.speed < 16) continue;
      const dx = a.x - c.x, dz = a.z - c.z, d2 = dx * dx + dz * dz;
      if (d2 > 170 * 170) continue;
      const reach = clamp(c.speed * 2.5, 40, 140);
      let ahead; // metres until it is level with them
      if (n && c.ti >= 0) {
        ahead = a.trackS - c.s;
        const lap = this._lap;
        if (ahead > lap * 0.5) ahead -= lap; else if (ahead < -lap * 0.5) ahead += lap;
        ahead *= c.dir;
      } else ahead = (dx * c.vx + dz * c.vz) / c.speed;
      const t = ahead / c.speed;
      if (ahead > reach || t < -1.5) continue;
      const s = t > -0.35 ? Math.max(0, t) : 3 - t; // the next one in preference to one that has gone
      if (s < score) { score = s; best = c; when = t; }
    }
    if (!best) {
      if (a.passOn && (a.passGap += dt) > 1.2) {
        a.passOn = false;
        a.passRow = a.passLook ? a.passRow + 1 : Math.max(0, a.passRow - 1);
      } else if (!a.passOn && a.passGap < 60 && (a.passGap += dt) >= 40) a.passRow = 0; // quiet for a while: excited again
      return;
    }
    a.passGap = 0;
    if (!a.passOn || a.passT > 9) {
      const first = !a.passOn;
      a.passOn = true; a.passT = 0; a.passN++;
      a.passLook = hash2(a.seed, a.passN) < share * (a.busy && !a.cast ? 0.85 : 1);
      a.passCheer = hash2(a.seed + 0.31, a.passN) < (a.passRow >= 4 ? 0.15 : 0.34);
      if (first || a.gazeT <= 0) a.gazeWait = 0.6 * hash2(a.seed + 0.77, a.passN);
    }
    a.passT += dt;
    if (!a.passLook) return;
    a.gazeCar = best;
    a.gazeT = 0.35;
    if (a.passCheer && when < 0.75 && when > -0.6) { a.passCheer = false; this._cheerPass(a); }
  }

  /** Hands join in: only from people who have them free, never under a yellow or beside an accident. */
  _cheerPass(a) {
    if (a.cast || a.busy || a.react || a.reply || a.attachTo >= 0 || a.exiting || this._subdued || this._solemnAt(a.x, a.z)) return;
    if (a.role === R_MARSHAL || a.role === R_SECURITY || a.role === R_VENDOR || a.role === R_PHOTOG || a.role === R_MECH || a.role === R_ENGINEER || a.act === A_SELFIE) return;
    const s = hash2(a.seed + 0.13, a.passN);
    if (a.propR >= 0 && this._props[a.propR].kind === P_PHONE) a.react = A_PHONE;
    else if (a.role === R_KID) a.react = s < 0.5 ? A_POINT : A_JUMP;
    else a.react = s < 0.28 ? A_CLAP : s < 0.55 ? A_CHEER : s < 0.72 ? A_POINT : s < 0.86 || !this._handsFree(a) ? A_FIST : A_NERVES;
    a.react = this._raceGesture(a, a.react);
    if (!a.react) return;
    a.reactT = (a.react === A_NERVES ? 3.6 : 1.7) + a.seed;
    a.lookMode = L_CAR;
  }

  _gazeAt(a, out) {
    if (a.gazeCar) {
      if (!a.gazeCar.on) { a.gazeT = 0; return false; }
      // Watch the landing through the last step and the lift. A look at
      // a passing car can otherwise turn the hips away from both palms.
      if (a.role === R_SECURITY && !a.dodge && !a.panicStage && !a.taken &&
          (a.vergeTurn ? a.routeD < .9 * a.speed :
            a.moveLen - a.moveD < 1.4 && this._vigs[a.vig]?.type === V_BEACHBALL)) return false;
      const lead = a.camera ? .18 : .12;
      out.set(a.gazeCar.x + a.gazeCar.vx * lead, a.gazeCar.y + 0.5, a.gazeCar.z + a.gazeCar.vz * lead);
    } else out.set(a.gazeX, a.gazeY, a.gazeZ);
    return true;
  }

  _lookTarget(a, out) {
    switch (a.lookMode) {
      case L_POINT: out.set(a.lookX, a.lookY, a.lookZ); return true;
      case L_CAR: {
        const lead = a.camera ? .18 : .22;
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
        if (a.role === R_SECURITY && o.posed && a.vig >= 0 && this._vigs[a.vig].type === V_SECURITY_RUN) {
          out.set(o.fr[F_HEAD + 9], o.fr[F_HEAD + 10], o.fr[F_HEAD + 11]);
        } else if (a.role === R_PARENT && a.busy && this._vigs[a.vig]?.type === V_AUTOGRAPH) {
          const scene = this._vigs[a.vig], e = scene.signing, page = e.page;
          const frame = smooth01((scene.total - .66) / .5) * e.take;
          out.set(mix(o.x, page[9], frame), mix(o.y + 1.45 * o.scale, page[10] - .11, frame),
            mix(o.z, page[11], frame));
        } else out.set(o.x, o.y + 1.45 * o.scale, o.z);
        return true;
      }
      case L_CAM: out.copy(this._camPos); return true;
      case L_HELI: out.copy(this._heliPos); return true;
      case L_PROP: {
        if (a.lookRef < 0) return false;
        const p = this._props[a.lookRef];
        if (!p.active) return false;
        out.set(p.x, p.y + (p.kind === P_BALLOON ? 1 : p.kind === P_CUP ? 0.1 : 0), p.z);
        return true;
      }
      default: return false;
    }
  }

  _evalPose(a, dt) {
    const tg = a.tgt, osc = this._osc;
    for (let k = 0; k < NPOSE; k++) { tg[k] = 0; osc[k] = 0; }
    let act = a.own ? A_POSE : a.act;
    if (a.dodge && a.railSlot >= 0) act = a.moving ? A_WALK : A_DUCK;
    else if (a.dodge) act = a.dodge === 1 ? A_LEAP : a.dodge === 2 ? A_RUN : A_HANDS_HEAD;
    else if (a.panicStage) {
      switch (a.panicStage) {
        case 1:
          if (!a.startle) act = A_DUCK;
          else if (a.startle < .12 && a.seed < .4 && a.act === A_IDLE) act = A_GASP;
          break;
        case 2: act = A_FALL; break;
        case 3: act = A_GETUP; break;
        case 5: if (!a.startle) act = A_GASP; break;
        case 6: act = a.role === R_KID ? A_HUDDLE : A_RUN; break;
        case 7: act = a.role === R_KID ? A_HUDDLE : A_SHIELD_KID; break;
        case 8: act = A_WALK; break;
        default: act = a.pair >= 0 ? A_ESCORT : A_RUN;
      }
    }
    else if (a.react && this._canReact(a)) act = a.react;
    // The rider feels the carrier move before the usual startle delay
    // has expired. Keep the alarm and escape clocks in charge of travel.
    let lowering = 2, guardingRider = false;
    if ((a.panicStage === 1 || a.panicStage === 5) && !a.taken && !a.own && !a.dodge && !a.moving &&
        a.ridePose?.lift > 0) {
      if (a.ridePose.release >= 0) {
        lowering = (a.time - a.ridePose.release - .5 * dt) * 4.5 / a.ridePose.lift;
        if (lowering >= 1) a.ridePose.release = -1;
      }
      // The feet may land before the startle delay expires. Hold the
      // crouch across that gap without advancing the escape clock.
      guardingRider = a.role === R_PARENT && a.pair >= 0;
      if (lowering < 1 || guardingRider) act = A_DUCK;
    }
    if (a.f_ground && act === A_NAP) act = A_GROUND_SIT;
    a.speaking = act === A_TALK;
    a.sip = a.toss = 0;
    const t = a.time;
    const s = a.seed;
    const G = a.tread;
    const rail = a.railSlot >= 0 && this._vigs[a.vig]?.type === V_PIT_HIGHFIVE ? this._vigs[a.vig] : null;
    G.sideStep = rail?.phase === 3 && !a.panicStage && !a.dodge;
    // Keep ordinary turns separate from timed or supported steps.
    G.walkRoute = a.routeD > 0 && !a.cast && !a.own && !a.set && !a.taken && !a.dodge &&
      !a.panicStage && a.railSlot < 0 && a.stand < 0 && !isRescueRole(a.role);
    G.clock(a.x, a.z, a.yaw, a.scale, dt);
    // Only standing spectators with their hands free. Seated, working,
    // scripted and emergency poses keep their own timing and contacts.
    const play = a.busy && discPlay(this, a);
    const scene = a.busy && this._vigs[a.vig];
    const programme = scene?.type === V_AUTOGRAPH && !a.dodge && !a.panicStage && !a.taken && !a.own && !a.cast &&
      (a.i === scene.a[0] || a.i === scene.a[1]) ? scene : null;
    // Only the right hand is needed to greet a neighbour. The left
    // can still carry a drink through the turn and back to rest.
    const friends = this._vigs[a.vig]?.type === V_CELEBRATE && this._vigs[a.vig].k === 2 &&
      !a.panicStage && !a.dodge && !a.taken && !a.moving && (!a.react || act === A_CHEER);
    const paired = friends && a.f_hf > 0 && !a.react;
    const greeting = paired && act === A_HIGHFIVE;
    const ordinaryFan = !play && !programme && a.role <= R_PARENT && a.act !== A_CARRY_KID && !a.cast && !a.own && !a.taken && !a.set &&
      !a.hands && !a.dodge && !a.panicStage && !a.sale && !a.exact && !a.brace &&
      a.propL < 0 && a.propR < 0 && a.attachTo < 0 && a.railSlot < 0;
    const standing = ordinaryFan && !a.moving && !G.flight && !G.sits && G.walk < .1;
    const stand = (standing || friends) && a.stand >= 0 ? this._stands[a.stand] : null;
    const close = stand && (a.x - stand.ox) * stand.fx + (a.z - stand.oz) * stand.fz < .5;
    const jump = act === A_JUMP && (standing || programme && programme.phase === 3 && programme.t >= .74 && programme.t < 1.14);
    const thrust = jump || a.hop >= 0 ? celebrate(a, dt, jump) : 0;
    if (jump && a.hop < 0) act = A_CHEER;
    const phone = (act === A_PHONE || act === A_SELFIE || act === A_PHONE_LOW) && a.propR >= 0 &&
      !a.panicStage && !a.dodge && !a.taken && this._props[a.propR].portrait;
    const folded = !friends && standing && act === A_IDLE && s < .25 && !this._vigs[a.vig]?.response;
    if (folded) act = A_ARMS_CROSSED;
    const gesture = greeting || friends && (act === A_CHEER || act === A_IDLE) ||
      standing && (act === A_IDLE || act === A_CLAP || act === A_WAVE ||
      act === A_POINT || act === A_CHEER || act === A_JUMP || act === A_FIST || act === A_JOY || act === A_ARMS_CROSSED);
    a.applause = gesture && act === A_CLAP ? a.applause + dt : 0;
    if (G.flight) G.ph = G.flight.phase + (G.flight.step + G.flight.first) * .5;
    let freeArms = false, legsSet = false, rate = a.fast ? 14 : 7, idleLean = 0;
    // A friend cheering alone can take longer to unwind, even with a drink.
    if (friends && !paired && (a.react || this._vigs[a.vig].f[1])) rate = 4.2;
    a.feetWant = 0;
    // relaxed default
    tg[LA] = 0.09; tg[RA] = 0.09; tg[LE] = 0.16; tg[RE] = 0.16; tg[HL] = 0.03; tg[HR] = 0.03; tg[KL] = 0.06; tg[KR] = 0.06;
    if (programme) {
      signingPose(a, programme, tg, thrust);
      legsSet = true;
      rate = 11;
    } else if (play) {
      discPose(a, play, this._actors[play.a[a.i === play.a[0] ? 1 : 0]], this._props[play.f[1]], tg);
      legsSet = !a.moving;
      rate = 11;
    } else switch (act) {
      case A_IDLE: case A_WALK: case A_RUN:
        freeArms = true;
        if (act === A_IDLE && !(a.moving && a.f_delay <= 0) && !this._vigs[a.vig]?.response &&
            !this._hasNapkin(a.propR) && !this._hasNapkin(a.propL)) {
          // Keep a clear route up from the hip even for a fan carrying a cup.
          if (friends) {
            tg[RR] = -.30; tg[LR] = -.08; tg[RT] = .19;
            tg[RA] = .30 + .02 * s; tg[LA] = .23 - .03 * s;
            tg[RE] = .38 + .13 * s; tg[LE] = .39 - .17 * s;
          } else if (s < 0.25 && a.railSlot < 0) { tg[RR] = 0.46; tg[RA] = -0.13; tg[RE] = 1.66; tg[RT] = 1.42; tg[LR] = 0.51; tg[LA] = -0.08; tg[LE] = 1.54; tg[LT] = 1.42; freeArms = false; } // arms crossed
          else if (s < 0.45 && a.railSlot < 0) { tg[LR] = -0.12; tg[RR] = -0.12; tg[LA] = 0.2; tg[RA] = 0.2; tg[LE] = 0.5; tg[RE] = 0.5; } // hands in pockets
          osc[SR] = idleLean = 0.03 * Math.sin(t * 0.55 + s * 9);
          osc[HL] = 0.04 * Math.sin(t * 0.55 + s * 9);
          osc[HR] = -osc[HL];
        }
        break;
      case A_SIT:
        tg[HL] = 1.45; tg[HR] = 1.45; tg[KL] = 1.5; tg[KR] = 1.5; tg[SB] = 0.12; tg[HA] = 0.1;
        tg[LR] = 0.55; tg[RR] = 0.55; tg[LE] = 0.8; tg[RE] = 0.8; legsSet = true;
        break;
      case A_GROUND_SIT:
        // One leg out, one knee up, leaning back on the hands; hugging the knees for some
        this._groundLegs(a, tg, s > 0.6);
        legsSet = true;
        if (s > 0.6) { tg[SB] = 0.42; tg[HP] = -0.25; tg[LR] = 1.12; tg[RR] = 1.12; tg[LE] = 0.55; tg[RE] = 0.55; tg[LT] = 0.62; tg[RT] = 0.62; }
        else { tg[SB] = -0.3; tg[HP] = 0.22; tg[LR] = -0.42; tg[RR] = -0.42; tg[LE] = 0.08; tg[RE] = 0.08; tg[LA] = 0.3; tg[RA] = 0.3; }
        osc[SB] = 0.02 * Math.sin(t * 1.2);
        break;
      case A_CHEER:
        tg[LR] = 2.75; tg[RR] = 2.75; tg[LA] = 0.38; tg[RA] = 0.38; tg[LE] = 0.3; tg[RE] = 0.3; tg[SB] = -0.08; tg[HP] = -0.2;
        { // the knees push, the back follows, then the shoulders, and the hands come last; nobody keeps it up evenly
          const f = t * (6.1 + 1.8 * s) + s * 5, g = 0.62 + 0.38 * Math.sin(t * 0.83 + s * 17), up = Math.sin(f), slow = Math.sin(f * 0.5 + s * 9);
          osc[LR] = 0.26 * g * Math.sin(f - 0.7); osc[RR] = 0.26 * g * Math.sin(f - 0.2 + s); osc[LE] = 0.24 * g * (1 + Math.sin(f - 1.8)); osc[RE] = 0.24 * g * (1 + Math.sin(f - 1.3 + s));
          osc[LA] = 0.12 * slow; osc[RA] = -0.12 * slow; osc[SY] = 0.11 * g * slow; osc[SR] = 0.05 * Math.sin(f * 0.5 + 0.9); osc[SB] = 0.05 * g * Math.sin(f - 0.5); osc[HP] = 0.05 * g * Math.sin(f - 1.2);
          if (gesture) {
            tg[LR] -= .06 + .12 * s; tg[LE] += .09;
            tg[RR] -= .04; tg[RA] += .08 * s;
          }
          if (paired) {
            const u = this._vigs[a.vig].total - a.f_hf;
            // Keep some knee bend for the downhill step and let the
            // shoulders catch up with the head as the feet come round.
            tg[BOB] = -.012;
            tg[HY] -= .125 * G.w * (1 - smooth01((u - 1.54) / .46));
            // Stagger the release so the inside hands miss on the way down.
            const rest = smooth01((u - (close ? 2.96 : 3.18) - .24 * s) / (close ? .79 : .57));
            // The receiver draws the elbows down for a shorter second cheer.
            const echo = this._vigs[a.vig].a[0] !== a.i ?
              smooth01((u - 1.68) / .47) * smooth01((3.48 - u) / .48) : 0;
            tg[RR] -= .79 * echo; tg[RE] += .41 * echo;
            tg[LR] -= 1.16 * echo; tg[LE] += .76 * echo;
            tg[RA] = .095; tg[LA] = .085; osc[RA] *= .2; osc[LA] *= .2;
            tg[RR] -= 1.93 * rest; tg[LR] -= 1.74 * rest; tg[RA] += .22 * rest;
            tg[RE] += .75 * rest; tg[LE] += .52 * rest;
            if (close) {
              // Lower a bent elbow over the glass before relaxing the wrist.
              tg[RE] += .52 * rest; tg[RR] -= .76 * rest;
            } else if (this._vigs[a.vig].anchor.kind === K_AISLE) {
              // Draw back beside the ribs before passing the stair handholds.
              tg[RT] -= .14 * rest; tg[RE] += .30 * rest; tg[RR] -= 1.34 * rest; tg[RA] += .08 * rest;
              tg[LT] -= .14 * rest; tg[LE] += .44 * rest; tg[LR] -= 1.46 * rest; tg[LA] += .29 * rest;
            }
          }
          osc[BOB] = (paired ? .016 : .035) * g * Math.max(0, up);
          if (!legsSet && !a.moving) { osc[KL] = osc[KR] = 0.2 * g * Math.max(0, -up); osc[HL] = osc[HR] = 0.1 * g * Math.max(0, -up); }
        }
        break;
      case A_CLAP: {
        if (gesture) {
          const f = t * 1.2 + s * 17;
          tg[LR] = .678 + .12 * s; tg[RR] = tg[LR] + .042 * (s < .5 ? 1 : -1);
          tg[LA] = tg[RA] = -.12;
          tg[LE] = tg[RE] = 1.33 + .16 * s; tg[LT] = tg[RT] = .19;
          if (close) {
            // Pass the top of the pane before settling into a
            // shorter, chest-high clap. Keep the face clear.
            tg[LR] = tg[RR] = .32 + .04 * s + .585 * (1 - smooth01((a.applause - .155) / .245));
            tg[LA] = tg[RA] = -.23;
            tg[LE] = tg[RE] = 1.92 + .06 * s;
          }
          osc[LR] = osc[RR] = .048 * Math.sin(f);
          osc[HP] = .027 * Math.sin(f * 1.6); osc[SY] = .05 * Math.sin(f * .9);
          rate = 9;
          break;
        }
        tg[LR] = 1.0; tg[RR] = 1.0; tg[LE] = 1.55; tg[RE] = 1.55; tg[LT] = 0.85; tg[RT] = 0.85;
        const f = t * (8.6 + 1.9 * s) + s * 7, c = 0.5 + 0.5 * Math.sin(f), g = 0.75 + 0.25 * Math.sin(t * 0.7 + s * 23);
        osc[LT] = 0.28 * g * c; osc[RT] = (0.22 + 0.1 * s) * g * c;
        osc[LR] = 0.05 * g * Math.sin(f - 0.8); osc[RR] = 0.07 * g * Math.sin(f - 0.6); osc[LE] = -0.07 * g * c; osc[RE] = -0.10 * g * c;
        osc[SB] = 0.018 * Math.sin(f - 1.2); osc[HP] = 0.022 * Math.sin(f * 0.5 + s); osc[SY] = 0.05 * Math.sin(t * 1.1 + s * 5);
        break;
      }
      case A_PHONE:
        tg[RR] = 1.5; tg[RE] = 1.05; tg[RT] = 0.35; tg[LR] = 0.2; tg[LE] = 0.5; tg[SB] = -0.02;
        if (phone && scene?.type === V_AUTOGRAPH) {
          // Bring the phone up from the pocket. Bend the elbow first
          // and extend the forearm again when the page is in frame.
          const age = scene.total;
          const lift = smooth01((age - .04) / .56);
          tg[RR] = mix(.06, 1.27, lift);
          tg[RE] = .18 + 1.09 * smooth01(age / .49) - .30 * smooth01((age - .43) / .26);
          tg[RT] *= lift;
          // Take in the page once both hands support it, settle down
          // for the stroke and lift the framing again for the wave.
          const e = scene.signing, frame = smooth01((age - .68) / .59) * e.take;
          tg[RR] += -.067 * frame - .064 * e.read + .045 * e.answer;
          tg[RE] += .084 * e.read - .04 * frame;
          tg[RT] += .09 * frame + .085 * e.ink * e.read;
          tg[SY] += .042 * frame;
        }
        osc[RR] = 0.02 * Math.sin(t * 1.7);
        break;
      case A_PHONE_LOW:
        tg[RR] = 0.55; tg[RE] = 1.45; tg[RT] = 0.4; tg[HP] = 0.55; tg[LR] = 0.3; tg[LE] = 1.2; tg[LT] = 0.4;
        if (phone) { tg[HY] = a.skinBody < 0 ? -.22 : -.13; tg[HP] = .79; }
        osc[RT] = 0.04 * Math.sin(t * 6);
        break;
      case A_SELFIE:
        // Reach above eye height with a soft elbow. The camera is on
        // the actor's right (-X), so the head must turn to the right too.
        tg[RR] = 2.11; tg[RA] = .04; tg[RE] = .32; tg[RT] = .48;
        tg[HP] = -.265; tg[HY] = -.34;
        if (phone) {
          // Lower the shoulder slightly for the longer reach to the top of the grip.
          tg[RR] -= a.skinBody < 0 ? .12 : .075; tg[RA] += .03;
          tg[HY] += a.skinBody < 0 ? .02 : .112;
          rate *= .92;
        }
        tg[LR] = .4; tg[LA] = .4; tg[LE] = .9;
        osc[SR] = 0.05 * Math.sin(t * 1.3);
        break;
      case A_PHOTO:
        tg[LR] = 1.25; tg[RR] = 1.25; tg[LE] = 1.95; tg[RE] = 1.95; tg[LT] = 0.75; tg[RT] = 0.65; tg[SB] = 0.08;
        break;
      case A_PHOTO_KNEEL:
        tg[LR] = 1.25; tg[RR] = 1.25; tg[LE] = 1.95; tg[RE] = 1.95; tg[LT] = 0.75; tg[RT] = 0.65; tg[SB] = 0.06;
        // Bring the rear knee pad down to the ground with the instep.
        tg[HL] = a.camera ? 1.53 : 1.5; tg[KL] = a.camera ? 1.58 : 1.55;
        tg[HR] = .12; tg[KR] = a.camera ? 1.66 : 1.62; legsSet = true;
        break;
      case A_CAM_LOW:
        tg[RR] = 0.55; tg[RE] = 1.55; tg[RT] = 0.45; tg[LR] = 0.45; tg[LE] = 1.5; tg[LT] = 0.5; tg[HP] = 0.25;
        osc[HY] = 0.2 * Math.sin(t * 0.3 + s * 4);
        break;
      case A_POINT:
        if (rail && !a.react && !a.panicStage) {
          // Open the hand towards the departing driver.
          const wave = smooth01(a.actT / .42) * smooth01((1.87 - a.actT) / .65);
          tg[RR] = .24 + 1.19 * wave; tg[RA] = .12 + .27 * wave;
          tg[RT] = .1 * wave; tg[RE] = .4 + (.74 + .18 * Math.sin(a.actT * 8)) * wave;
          tg[LE] = .35; tg[SB] = -.04 * wave;
          break;
        }
        if (gesture) {
          // The shoulder comes forward, then the forearm opens out.
          tg[RR] = 1.55 + .11 * s; tg[RA] = .075 + .07 * s;
          tg[RE] = .12; tg[SY] = .09; tg[SB] = .04; tg[LE] = .39;
          osc[RR] = .035 * Math.sin(3 * t + 7 * s);
          break;
        }
        tg[RR] = 1.75; tg[RA] = 0.1; tg[RE] = 0.08; tg[SB] = -0.03;
        osc[RR] = 0.05 * Math.sin(t * 3);
        break;
      case A_GUARD:
        tg[LR] = 0.30; tg[RR] = 0.29; tg[LE] = 2.19; tg[RE] = 2.26;
        tg[LA] = 0.22; tg[RA] = 0.17; tg[LT] = 0.34; tg[RT] = 0.38; tg[SB] = 0.075;
        rate = 14;
        break;
      case A_ARGUE:
        tg[RR] = 1.3; tg[RE] = 0.45; tg[LR] = 0.4; tg[LA] = 0.55; tg[LE] = 1.15; tg[SB] = 0.18;
        osc[RR] = 0.22 * Math.sin(t * 5.2 + s * 3); osc[HY] = 0.16 * Math.sin(t * 3.1); osc[SB] = 0.05 * Math.sin(t * 2.4);
        osc[LA] = 0.2 * Math.sin(t * 4.1 + 1);
        rate = 10;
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
        tg[LR] = 2.71; tg[RR] = 2.71; tg[LA] = 0.63; tg[RA] = 0.63; tg[LE] = 1.97; tg[RE] = 1.97; tg[LT] = 1.16; tg[RT] = 1.16;
        tg[SB] = -0.08; tg[HP] = -0.12;
        osc[HY] = 0.12 * Math.sin(t * 2.3);
        rate = 11;
        break;
      case A_GASP:
        tg[RR] = 0.94; tg[RA] = 0.11; tg[RE] = 2.39; tg[RT] = 0.55; tg[LR] = 0.86; tg[LA] = 0.15; tg[LE] = 2.39; tg[LT] = 0.57; tg[SB] = -0.16; tg[HP] = -0.08;
        rate = 16;
        break;
      case A_DUCK: {
        tg[HL] = 1.65; tg[HR] = 1.65; tg[KL] = 2.25; tg[KR] = 2.25; legsSet = true;
        tg[SB] = 0.6; tg[LR] = 2.2; tg[RR] = 2.2; tg[LA] = 0.3; tg[RA] = 0.3; tg[LE] = 1.85; tg[RE] = 1.85; tg[LT] = 0.6; tg[RT] = 0.6; tg[HP] = 0.55;
        const flank = (s * 33 % 1) - 0.5;
        tg[SB] += 0.24 * (s * 13 % 1);
        tg[SR] = 0.34 * flank;
        tg[LR] += 0.42 * flank; tg[RR] -= 0.42 * flank;
        tg[LA] += 0.35 * Math.max(0, flank); tg[RA] += 0.35 * Math.max(0, -flank);
        // Keep the elbow in front as the rider lands on this side.
        // The normal sideways flinch can sweep it through the child.
        if (guardingRider) {
          tg[SB] = .32; tg[SR] = .12;
          tg[LR] = 1.33; tg[LA] = .03; tg[LT] = .50; tg[LE] = 1.47;
        }
        rate = 14 + 8 * (s * 23 % 1);
        break;
      }
      case A_FALL:
        tg[HL] = 1.52; tg[HR] = 2.3; tg[KL] = 0.1; tg[KR] = 1.9; legsSet = true;
        tg[SB] = -0.5; tg[LR] = -0.75; tg[RR] = -0.75; tg[LE] = 0.2; tg[RE] = 0.25; tg[LA] = 0.3; tg[RA] = 0.3; tg[HP] = 0.25;
        if (a.aside) {
          // Catch the fall with the free arm. Keep the pane-side elbow close
          // so the hand can come forward without sweeping through the glass.
          const arm = a.aside > 0 ? LR : RR;
          tg[arm] = -.06; tg[arm + 1] = .035; tg[arm + 2] = .55;
        }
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
        if (greeting) {
          // Raise the inviting elbow first. Both friends need the full
          // step to plant before impact, so delay the response above the hips.
          const scene = this._vigs[a.vig], lead = scene.a[0] === a.i;
          const other = scene.f[1] < a.f_hf && this._A(scene, lead ? 1 : 0);
          const aisle = scene.anchor.kind === K_AISLE;
          const u = a.actT, lift = lead ? smooth01((u - .005) / .185) : smooth01((u - .10) / .26);
          const hit = smooth01((u - .41) / .29), recoil = smooth01((u - .77) / .30);
          const up = smooth01((u - (lead ? 1.10 : .95)) / .42);
          const leave = lead ? 1.27 : 1.07 + .04 * s;
          tg[RR] = -.29 - .14 * lift + 2.11 * hit - (lead ? .50 : .19) * recoil + 1.30 * up;
          tg[RE] = .72 + 1.43 * lift - .52 * hit + .34 * recoil - 1.44 * up;
          tg[RA] = .21 + .065 * lift - .07 * hit - .14 * recoil + .04 * up;
          tg[RT] = (.14 - .25 * smooth01((u - .14) / .18)) * (1 - hit) + .24 * recoil * (1 - up);
          const cheer = smooth01((u - leave) / .39);
          tg[LR] = -.13 * lift + 2.46 * cheer;
          tg[LE] = .43 + .43 * recoil - .42 * up;
          tg[LA] = .12;
          // Another car can arrive during the cheer. An arm already in
          // the air comes down to the strike without sweeping past the cup.
          const raised = a.previousAct === act ? a.raised : (a.was[LR] > 1.45 ? 1 : 0) | (a.was[RR] > 1.45 ? 2 : 0);
          if (raised & 2) {
            tg[RR] = mix(2.35, tg[RR], hit);
            tg[RE] = mix(.73, tg[RE], hit);
            tg[RA] = mix(.21, tg[RA], hit);
            tg[RT] = mix(.05, tg[RT], hit);
          }
          if (raised & 1) {
            tg[LR] += 2.7 * (1 - cheer);
            tg[LE] -= (.16 + .35 * recoil) * (1 - up);
          }
          tg[SB] = aisle ? -.07 * lift + .03 * recoil : .045 * lift + .015 * hit - .12 * recoil;
          // The planted pair gives under the strike before springing up.
          const yieldLeg = lead ? 0 : smooth01((u - .63) / .14) * smooth01((1.06 - u) / .23);
          tg[SB] -= .045 * yieldLeg;
          tg[BOB] = -.026 * lift * (1 - hit) - .018 * recoil * (1 - up) - .032 * yieldLeg;
          // The receiver keeps watching the track a little longer.
          // Look back towards it before the return step starts.
          const notice = lead ? smooth01((u + .03) / .13) : smooth01((u - .075 - .04 * s) / .16);
          const focus = notice * (1 - smooth01((u - leave) / .21));
          const aim = other ? Math.atan2(other.x - a.x, other.z - a.z) : scene.yaw;
          const look = wrapPi(scene.yaw + wrapPi(aim - scene.yaw) * focus - a.yaw);
          tg[SY] = clamp(.42 * look - .19 * G.w * (1 - notice), -.44, .44) + .08 * hit - .12 * recoil;
          tg[HY] = clamp(look - tg[SY] - .105 * G.w * notice, -.93, .93);
          if (other) tg[HP] = -Math.atan2(other.y - a.y + 1.62 * (other.scale - a.scale), aisle ? .74 : .8) * focus - tg[SB];
          rate = other && other.f_hf === a.f_hf ? 8 : 4.2;
          break;
        }
        if (this._vigs[a.vig]?.type === V_PIT_HIGHFIVE) {
          // Lead with the elbow. Wind the wrist up once, draw the
          // forearm back into the next gesture after the palms part.
          const lift = smooth01((a.actT - .025 * s) / .135);
          const recoil = smooth01((a.actT - .56) / .32);
          const lead = a.railSlot === 0;
          tg[RR] = -.78 * lift + 2.54 * smooth01((a.actT - .30) / .25) - (lead ? .73 : .36) * recoil;
          tg[RE] = .36 + 2.10 * lift - .78 * smooth01((a.actT - .30) / .25) + (lead ? .37 : .165) * recoil;
          tg[RA] = .12 + .10 * lift - .38 * recoil;
          tg[RT] = .29 * recoil;
          tg[LR] = -.12 * lift; tg[LE] = .42 + .22 * recoil;
          tg[SB] = -.076 * lift - .026 * recoil;
          tg[SY] = .04 * lift - .10 * recoil;
          rate = 10;
          break;
        }
        const u = clamp(a.actT / 0.5, 0, 1);
        tg[RR] = 2.2 + 0.5 * u; tg[RA] = 0.3; tg[RE] = 0.25; tg[SB] = -0.05;
        osc[BOB] = 0.04 * Math.max(0, Math.sin(a.actT * 6));
        rate = 14;
        break;
      }
      case A_WAVE:
        tg[RR] = 2.8; tg[RA] = 0.5; tg[RE] = 0.4; tg[SB] = -0.06;
        if (gesture) {
          tg[RR] = 2.61 + .15 * s;
          tg[RE] = .51 - .08 * s;
        }
        { // Sweep from the shoulder. The elbow changes direction a little later.
          const beat = t * 8 + s * 3, reach = 0.72 + 0.28 * Math.sin(t * 2.1 + s * 13);
          osc[RA] = 0.4 * reach * Math.sin(beat); osc[RE] = 0.26 * reach * Math.sin(beat - 0.45);
          osc[SR] = 0.065 * reach * Math.sin(beat + 0.65); osc[SY] = 0.10 * reach * Math.sin(beat * 0.5);
          if (s > 0.5) { tg[LR] = 2.7; tg[LA] = 0.5; osc[LA] = 0.4 * reach * Math.sin(beat + 1.2); osc[LE] = 0.12 * Math.sin(beat + 0.75); }
        }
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
        const item = this._props[a.propR], food = item?.kind === P_CUP && item.sub === 1 ? item : null;
        const depth = food?.bite;
        a.sip = sipMotion(a.actT - a.sipDelay, s, food);
        if (food && depth !== food.bite) this._setKit(food, food.bite, 0, 0);
        tg[RR] = 0.35; tg[RE] = 1.35; tg[RT] = 0.25;
        if (a.propL >= 0 && !this._hasNapkin(a.propL)) { tg[LR] = 0.35; tg[LE] = 1.35; }
        break;
      }
      case A_SPILL:
        a.toss = smooth01(a.actT / 0.19);
        a.sip = (a.spillStart || 0) * (1 - a.toss);
        tg[RR] = 1.2; tg[RE] = 0.35; tg[RA] = 0.35; tg[SB] = 0.18; tg[SY] = -0.3;
        // Only the solo walker throws out a balancing arm on a stumble.
        if (this._vigs[a.vig]?.response) { tg[LR] = 0.15; tg[LA] = 0.23; rate = 11; }
        else { tg[LR] = 0.5; tg[LA] = 0.6; rate = 20; }
        break;
      case A_WIPE:
        tg[LR] = 0.24; tg[LE] = 0.7; tg[LA] = 0.21; tg[RR] = 0.04; tg[RA] = 0.3; tg[RE] = 0.28; tg[SB] = 0.18; tg[HP] = 0.7;
        osc[BOB] = a.actT < 0.4 ? 0.035 * Math.sin(a.actT * 7.8) : 0;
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
        tg[SB] = 0.32; tg[HP] = 0.85; tg[RR] = -0.06; tg[RA] = 0.2; tg[RE] = 1.61; tg[RT] = 0.9; tg[LR] = 0; tg[LA] = 0.24; tg[LE] = 1.84; tg[LT] = 0.92;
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
        if (a.ride) {
          const seat = a.ride;
          tg[LR] = tg[RR] = seat.raise; tg[LA] = tg[RA] = seat.spread;
          tg[LE] = tg[RE] = 2.56; tg[LT] = tg[RT] = seat.twist;
          tg[SB] = .08 + .012 * Math.sin(a.breath);
        } else {
          tg[LR] = 2.55; tg[RR] = 2.55; tg[LA] = 0.42; tg[RA] = 0.42; tg[LE] = 1.25; tg[RE] = 1.25; tg[SB] = -0.03;
        }
        break;
      case A_RIDE:
        tg[HA] = 0.55; tg[HL] = 1.35; tg[HR] = 1.35; tg[KL] = 1.35; tg[KR] = 1.35; legsSet = true;
        tg[LR] = tg[RR] = .39; tg[LA] = tg[RA] = .36; tg[LE] = tg[RE] = .66; tg[LT] = tg[RT] = .07;
        osc[SR] = 0.04 * Math.sin(t * 1.6);
        break;
      case A_EXTINGUISH:
        tg[RR] = 0.95; tg[RE] = 0.5; tg[LR] = 0.65; tg[LE] = 1.25; tg[LT] = 0.5; tg[SB] = 0.22;
        tg[HL] = 0.32; tg[KL] = 0.4; tg[HR] = -0.12; tg[KR] = 0.22; legsSet = true;
        osc[SY] = 0.25 * Math.sin(t * 2.1 + s * 3);
        break;
      case A_ESCORT:
        if (a.pair >= 0) { // a hand on the child's shoulder
          const h = a.leadR ? RR : LR, o = a.leadR ? LR : RR;
          tg[h] = 0.12; tg[h + 1] = 0.42; tg[h + 2] = 0.5; tg[a.leadR ? RT : LT] = 0.3; tg[SR] = a.leadR ? 0.06 : -0.06; tg[SB] = 0.08; tg[o] = 0.1; tg[o + 2] = 0.5;
          break;
        }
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
        if (rail && !a.react && !a.panicStage) {
          // Keep the elbow bent, then lift and retract the forearm.
          // Wait for the shoulder to turn clear of the partner.
          const partner = a.railSlot === 1;
          // Carry the bent elbow from the high five into the cheer.
          // Keep the hand near the chest as the shoulders turn out.
          const held = a.railSlot < 2 ? 1 - smooth01(a.actT / (partner ? .67 : .53)) : 0;
          // The partner tucks the fist in, drawing the elbow back.
          // A short nod answers the punch towards the lane.
          const u = a.actT - (a.railSlot === 2 ? .13 : partner ? .49 : .27);
          const up = smooth01(u / .38) * smooth01((1.62 - u) / .62);
          const punch = smooth01((u - .18) / .29) * smooth01((.87 - u) / .38);
          if (partner) {
            const pull = smooth01(u / .31) * smooth01((1.25 - u) / .52);
            tg[RR] = .17 + .67 * pull - .35 * punch + .97 * held;
            tg[RE] = .36 + 1.23 * pull + .32 * punch + 1.26 * held;
            tg[RA] = .16 + .16 * pull; tg[RT] = .26 * pull;
            tg[LE] = .36 + .32 * pull; tg[LR] = .10 * pull;
            tg[SY] = .15 * punch; tg[SB] = .05 * pull + .09 * punch;
            tg[HP] = .14 * punch; tg[KL] += .12 * punch;
            break;
          }
          tg[RR] = .12 + 1.13 * up + .59 * punch + 1.10 * held;
          tg[RA] = .16 + .28 * up; tg[RE] = .42 + 1.03 * up - .41 * punch + 1.08 * held;
          tg[RT] = -.17 * up; tg[LE] = .33 + .22 * up;
          tg[SY] = -.09 * up; tg[SB] = .025 * up - .07 * punch;
          tg[HL] += .08 * (up - punch); tg[KL] += .14 * (up - punch);
          tg[HP] = -.09 * punch;
          break;
        }
        tg[RR] = 2.4; tg[RE] = 1.45; tg[RA] = 0.15; tg[SB] = -0.05;
        { // the punch starts in the hips; the elbow opens as the fist goes up
          const f = t * (7.4 + 1.8 * s) + s * 4, g = 0.65 + 0.35 * Math.sin(t * 0.9 + s * 13);
          osc[RR] = 0.38 * g * Math.sin(f - 0.4); osc[RE] = -0.5 * g * Math.sin(f - 1.0); osc[SY] = 0.12 * g * Math.sin(f); osc[SB] = 0.06 * g * Math.sin(f - 0.2); osc[HP] = 0.05 * g * Math.sin(f - 0.9); osc[LR] = 0.10 * g * Math.sin(f + 2.4); osc[LE] = 0.25 * g;
        }
        break;
      case A_JUMP: {
        if (gesture) {
          const tuck = Math.max(0, -a.spring * 9);
          tg[LR] = .65 - .67 * tuck + (2.04 - .35 * a.rebound) * thrust;
          tg[RR] = .76 - .63 * tuck + (1.94 - .14 * a.rebound) * thrust;
          tg[LA] = tg[RA] = .22 + .21 * thrust;
          tg[LE] = .73 - .49 * thrust; tg[RE] = .88 - .57 * thrust;
          if (close) {
            tg[LR] = .02 + (2.62 - .30 * a.rebound) * thrust - .19 * tuck;
            tg[RR] = .05 + (2.59 - .19 * a.rebound) * thrust - .16 * tuck;
            tg[LE] = 1.62 - 1.19 * thrust; tg[RE] = 1.72 - 1.20 * thrust;
          }
          tg[SB] = .29 * tuck - .085 * thrust;
          tg[HP] = -.19 * thrust - .11 * tuck;
          tg[SY] = (s - .5 + a.rebound * .65) * .17 * thrust;
          rate = 9.8;
          break;
        }
        tg[LR] = 2.75; tg[RR] = 2.75; tg[LA] = 0.4; tg[RA] = 0.4; tg[LE] = 0.25; tg[RE] = 0.25; tg[HP] = -0.25;
        const f = t * (5.7 + 1.0 * s) + s * 5, j = Math.sin(f), late = Math.max(0, -Math.sin(f - 0.55)), low = Math.max(0, -j);
        osc[BOB] = 0.16 * Math.max(0, j);
        osc[KL] = 0.45 * low + 0.14 * Math.max(0, j); osc[KR] = 0.45 * low + 0.22 * Math.max(0, j); osc[HL] = 0.3 * low; osc[HR] = 0.3 * low + 0.06 * Math.max(0, j);
        // down with the arms to jump, up with them in the air
        osc[LR] = -0.85 * late; osc[RR] = -0.7 * late; osc[LE] = 0.55 * late; osc[RE] = 0.7 * late; osc[SB] = 0.20 * low - 0.05; osc[HP] = 0.12 * late; osc[SY] = 0.08 * Math.sin(f * 0.5 + s * 3);
        break;
      }
      case A_SEPARATE:
        tg[LR] = 0.46; tg[RR] = 0.55; tg[LA] = 1.15; tg[RA] = 1.04; tg[LE] = 0.32; tg[RE] = 0.49;
        osc[LA] = 0.06 * Math.sin(t * 3); osc[RA] = -osc[LA];
        rate = 12;
        break;
      case A_APOLOGY:
        tg[LR] = 0.8; tg[RR] = 0.8; tg[LA] = 0.45; tg[RA] = 0.45; tg[LE] = 1.25; tg[RE] = 1.25; tg[LT] = -0.35; tg[RT] = -0.35;
        if (this._hasNapkin(a.propL)) { tg[LR] = 0.17; tg[LA] = 0.18; tg[LE] = 0.36; tg[LT] = 0; }
        osc[HY] = 0.2 * Math.sin(t * 3);
        break;
      case A_ARMS_CROSSED:
        if (gesture) {
          // Stack the forearms vertically. One sleeve has to pass under
          // the other before the two hands can rest on opposite biceps.
          stackArms(tg); tg[SB] = -.05;
          if (close) {
            // Crossing both arms here forces the elbows into the glass
            // guard. Rest one arm lower and leave room to raise the other.
            tg[LR] = .06; tg[LA] = .16; tg[LE] = .8; tg[LT] = .2;
            tg[RR] = .44; tg[RA] = .23; tg[RE] = 1.67; tg[RT] = .4;
          }
          // A resting fan crossing their arms already has the idle gaze.
          // A second turn here would vanish on the first walking tick.
          if (!folded) osc[HY] = 0.12 * Math.sin(t * 0.9 + s * 5);
          break;
        }
        tg[RR] = 0.46; tg[RA] = -0.13; tg[RE] = 1.66; tg[RT] = 1.42; tg[LR] = 0.51; tg[LA] = -0.08; tg[LE] = 1.54; tg[LT] = 1.42; tg[SB] = -0.05;
        osc[HY] = 0.12 * Math.sin(t * 0.9 + s * 5);
        break;
      case A_COVER_MOUTH:
        // One hand or both over the mouth, eyes still on it
        tg[RR] = 1.15; tg[RA] = -0.25; tg[RE] = 2.2; tg[RT] = 0.66; tg[SB] = -0.05; tg[HP] = 0.08;
        if (s < 0.55) { tg[LR] = 1.15; tg[LA] = -0.22; tg[LE] = 2.17; tg[LT] = 0.64; }
        else { tg[LR] = 0.3; tg[LA] = -0.11; tg[LE] = 1.52; tg[LT] = 1.23; }
        osc[SB] = 0.018 * Math.sin(t * 2.1 + s * 6); osc[HY] = 0.05 * Math.sin(t * 0.9 + s * 9);
        rate = 9;
        break;
      case A_TURN_AWAY:
        tg[RR] = 1.12; tg[RA] = -0.2; tg[RE] = 2.24; tg[RT] = 0.66; tg[HP] = 0.42; tg[SB] = 0.12;
        tg[LR] = 0.3; tg[LA] = -0.11; tg[LE] = 1.52; tg[LT] = 1.23;
        osc[SB] = 0.02 * Math.sin(t * 1.7 + s * 5);
        rate = 6;
        break;
      case A_SHIELD_KID:
        // Bent over the child held against them
        tg[SB] = 0.42; tg[HP] = 0.3; tg[LR] = 0.72; tg[RR] = 0.76; tg[LA] = 0.02; tg[RA] = 0.12; tg[LE] = 0.7; tg[RE] = 1.15; tg[LT] = 1.28; tg[RT] = 1.15;
        tg[HL] = 0.42; tg[HR] = 0.36; tg[KL] = 0.62; tg[KR] = 0.56; legsSet = !a.moving;
        rate = 13;
        break;
      case A_HUDDLE:
        // A child clinging on, face hidden
        tg[LR] = 1.35; tg[RR] = 1.35; tg[LA] = 0.12; tg[RA] = 0.12; tg[LE] = 0.9; tg[RE] = 0.9; tg[LT] = 0.7; tg[RT] = 0.7; tg[SB] = 0.16; tg[HP] = 0.42; tg[HY] = s < 0.5 ? 0.5 : -0.5;
        rate = 12;
        break;
      case A_KNEEL_WORK:
        tg[HL] = 1.5; tg[KL] = 1.5; tg[HR] = 0.1; tg[KR] = 1.65; legsSet = true;
        tg[SB] = 0.42; tg[LR] = 1.02; tg[RR] = 1.1; tg[LE] = 0.55; tg[RE] = 0.6; tg[LT] = 0.3; tg[RT] = 0.35; tg[HP] = 0.3;
        osc[RE] = 0.13 * Math.sin(t * 2.6 + s * 4); osc[LE] = 0.1 * Math.sin(t * 1.9 + s * 8); osc[RR] = 0.07 * Math.sin(t * 1.3 + s * 2); osc[SY] = 0.06 * Math.sin(t * 0.8);
        break;
      case A_FLAG: {
        // Big sideways figure from the shoulder, about once a second
        const w = Math.sin(t * 6.0 + s * 3);
        tg[RR] = 2.5; tg[RA] = 0.35; tg[RE] = 0.22; tg[SB] = -0.05; tg[HP] = -0.02;
        osc[RA] = 0.62 * w; osc[RR] = 0.1 * Math.cos(t * 6.0 + s * 3); osc[SR] = -0.07 * w; osc[SY] = 0.08 * w;
        tg[LR] = 0.1; tg[LA] = 0.16; tg[LE] = 0.4;
        rate = 10;
        break;
      }
      case A_SWEEP: {
        const w = Math.sin(t * 3.4 + s * 4);
        tg[SB] = 0.3; tg[LR] = 0.98; tg[LA] = -0.05; tg[LE] = 1.28; tg[LT] = 0.75; tg[RR] = 0.62; tg[RA] = 0.12; tg[RE] = 0.42; tg[RT] = 0.4; tg[HP] = 0.42;
        osc[SY] = 0.34 * w; osc[RR] = 0.16 * w; osc[LR] = -0.1 * w;
        if (!a.moving) { tg[HL] = 0.2; tg[KL] = 0.26; tg[HR] = -0.12; tg[KR] = 0.1; }
        break;
      }
      case A_SCREEN:
        osc[SR] = 0.02 * Math.sin(t * 0.7 + s * 6); osc[HY] = 0.25 * Math.sin(t * 0.35 + s * 5);
        break;
      case A_CUTTER:
        tg[SB] = 0.36; tg[LR] = 0.98; tg[RR] = 0.72; tg[LE] = 0.66; tg[RE] = 1.05; tg[LT] = 0.45; tg[RT] = 0.4; tg[LA] = 0.04; tg[RA] = 0.12; tg[HP] = 0.28;
        tg[HL] = 0.4; tg[KL] = 0.45; tg[HR] = -0.12; tg[KR] = 0.25; legsSet = true;
        osc[LR] = 0.02 * Math.sin(t * 21); osc[RR] = 0.02 * Math.sin(t * 23 + 1); osc[SY] = 0.05 * Math.sin(t * 0.9);
        break;
      case A_STEADY:
        // Guiding a load that hangs at shoulder height
        tg[SB] = 0.12; tg[LR] = 1.62; tg[RR] = 1.86; tg[LE] = 0.4; tg[RE] = 0.32; tg[LT] = 0.15; tg[RT] = 0.15; tg[HP] = -0.25;
        osc[LR] = 0.05 * Math.sin(t * 1.4 + s * 5); osc[RR] = 0.05 * Math.sin(t * 1.2 + s * 3);
        break;
      case A_SIGNAL: {
        // Hoisting: one arm up, hand drawing a slow circle
        const w = t * 4.2 + s * 5;
        tg[RR] = 2.85; tg[RA] = 0.2; tg[RE] = 0.55; tg[HP] = -0.28; tg[LR] = 0.05; tg[LA] = 0.2; tg[LE] = 0.3;
        osc[RA] = 0.2 * Math.sin(w); osc[RR] = 0.17 * Math.cos(w); osc[RE] = 0.18 * Math.cos(w);
        break;
      }
      case A_HELPED:
        // Winded, one arm over a helper's shoulders
        tg[SB] = 0.2; tg[HP] = 0.3; tg[SR] = 0.07; tg[LR] = 0.35; tg[LA] = 1.42; tg[LE] = 0.55; tg[LT] = 0.7; tg[RR] = 0.4; tg[RE] = 1.55; tg[RT] = 0.95;
        osc[SB] = 0.03 * Math.sin(t * 1.9); osc[SR] = 0.03 * Math.sin(t * 2.4);
        rate = 5;
        break;
      case A_RADIO:
        // The radio upright beside the mouth, a hand away from it, looking about
        tg[LR] = 0.765; tg[LA] = -0.134; tg[LE] = 2.286; tg[LT] = 0.524; tg[HP] = 0.10; tg[HY] = 0.10; tg[RR] = 0.04; tg[RA] = 0.12; tg[RE] = 0.25;
        osc[HY] = 0.25 * Math.sin(t * 0.7 + s * 5); osc[SR] = 0.03 * Math.sin(t * 0.55);
        break;
      case A_CARRY:
        if (a.propR >= 0 && this._props[a.propR].attach === AT_HAND_R) { // one-handed load at the side
          tg[RR] = 0.02; tg[RA] = 0.2; tg[RE] = 0.06; tg[SR] = -0.07; tg[LA] = 0.24; tg[LR] = 0.05; tg[LE] = 0.3;
        } else { tg[LR] = 0.5; tg[RR] = 0.5; tg[LE] = 1.12; tg[RE] = 1.12; tg[LT] = 0.12; tg[RT] = 0.12; tg[LA] = 0.06; tg[RA] = 0.06; tg[SB] = -0.05; }
        break;
      case A_THUMBS_UP:
        tg[RR] = 1.5; tg[RA] = 0.12; tg[RE] = 0.75; tg[RT] = -0.15; tg[SB] = -0.02; tg[LR] = 0.06; tg[LA] = 0.12; tg[LE] = 0.25;
        osc[RR] = 0.05 * Math.sin(t * 4.5);
        rate = 10;
        break;
      case A_SIT_CHEER:
        tg[HL] = 1.45; tg[HR] = 1.45; tg[KL] = 1.5; tg[KR] = 1.5; tg[HA] = 0.1; legsSet = true;
        tg[SB] = -0.05; tg[LR] = 2.6; tg[RR] = 2.6; tg[LA] = 0.4; tg[RA] = 0.4; tg[LE] = 0.4; tg[RE] = 0.4; tg[HP] = -0.15;
        osc[LR] = 0.22 * Math.sin(t * 6.6 + s * 5); osc[RR] = 0.22 * Math.sin(t * 6.6 + s * 5 + 0.7);
        rate = 10;
        break;
      case A_LIE:
        // Flat on the back, ankles crossed, hands on the stomach (the rig lays the body down the slope)
        tg[HL] = 0.06; tg[HR] = 0.02; tg[KL] = 0.16; tg[KR] = 0.1; tg[HA] = -0.02; legsSet = true;
        tg[RR] = -0.04; tg[RA] = 0.26; tg[RE] = 1.74; tg[RT] = 0.98; tg[LR] = 0; tg[LA] = 0.24; tg[LE] = 1.84; tg[LT] = 0.92; tg[HP] = 0.12;
        tg[RP] = -1.5 + Math.atan(a.slope);
        osc[SB] = 0.02 * Math.sin(t * 1.15 + s * 4);
        rate = 5;
        break;
      case A_LEAP:
        // Diving out of the way
        tg[SB] = 0.72; tg[HP] = -0.2; tg[LR] = 2.1; tg[RR] = 2.0; tg[LA] = 0.25; tg[RA] = 0.3; tg[LE] = 0.35; tg[RE] = 0.4;
        tg[HL] = 0.95; tg[KL] = 0.7; tg[HR] = -0.55; tg[KR] = 0.55; legsSet = true;
        rate = 26;
        break;
      case A_TALK: {
        if (a.sale) {
          // Give an order or acknowledge one. The seller stays behind the
          // stock and the customer's free arm settles out of the walk.
          freeArms = G.walk > 0.05;
          const answer = a === a.sale.staff;
          const pulse = smooth01(a.actT / 0.33) * (1 - smooth01((a.actT - 0.53) / 0.4));
          tg[RR] = 0.15 + (answer ? 0.14 : 0.39) * pulse;
          tg[RE] = 0.48 + (answer ? 0.46 : 0.66) * pulse;
          tg[RT] = 0.20 + 0.22 * pulse;
          tg[LR] = 0.14; tg[LE] = 0.45;
          osc[HP] = 0.09 * pulse * Math.sin((a.actT - 0.22) * 8.5);
          break;
        }
        // Explaining something with one hand, weight shifting
        const g1 = Math.sin(t * 1.9 + s * 7), g2 = Math.sin(t * 3.3 + s * 3);
        tg[RR] = 0.75; tg[RA] = 0.2; tg[RE] = 1.25; tg[LR] = s < 0.5 ? 0.1 : 0.42; tg[LE] = s < 0.5 ? 0.3 : 1.6; tg[LT] = s < 0.5 ? 0.1 : 0.9;
        osc[RR] = 0.18 * Math.max(0, g1); osc[RE] = 0.22 * g2 * Math.max(0, g1); osc[RA] = 0.12 * g1; osc[HY] = 0.12 * g1; osc[HP] = 0.06 * g2; osc[SR] = 0.03 * Math.sin(t * 0.6 + s * 9);
        // Bring the gesturing shoulder forward and nod on the stressed beat.
        osc[SY] = 0.105 * Math.max(0, g1); osc[SB] = 0.045 * g1;
        osc[HP] += 0.075 * Math.max(0, g2) * Math.max(0, g1);
        osc[LT] += 0.12 * g1;
        break;
      }
      case A_MAP:
        tg[LR] = 0.72; tg[RR] = 0.72; tg[LE] = 1.32; tg[RE] = 1.32; tg[LT] = 0.08; tg[RT] = 0.08; tg[LA] = 0.06; tg[RA] = 0.06; tg[HP] = 0.48; tg[SB] = 0.06;
        osc[HY] = 0.12 * Math.sin(t * 0.9 + s * 5); osc[LR] = 0.03 * Math.sin(t * 1.4);
        break;
      case A_THROW: {
        // Backhand: wound up across the body, then released
        const u = smooth01((a.actT - 0.28) / 0.2);
        tg[SY] = 0.62 - 0.95 * u; tg[SB] = 0.14; tg[RR] = 1.0 + 0.35 * u; tg[RA] = -0.55 + 1.3 * u; tg[RE] = 1.25 - 1.1 * u; tg[RT] = 0.6 - 0.5 * u;
        tg[LR] = 0.2; tg[LA] = 0.35; tg[LE] = 0.5; tg[HL] = 0.2; tg[KL] = 0.3; tg[HR] = -0.1; tg[KR] = 0.12; legsSet = true;
        rate = 16;
        break;
      }
      case A_CATCH:
        tg[SB] = 0.05; tg[HP] = -0.05; tg[LR] = 0.9; tg[RR] = 0.9; tg[LE] = 1.05; tg[RE] = 1.05; tg[LT] = 0.22; tg[RT] = 0.22; tg[LA] = 0.08; tg[RA] = 0.08;
        tg[HL] = 0.2; tg[KL] = 0.32; tg[HR] = 0.12; tg[KR] = 0.24; legsSet = !a.moving;
        rate = 12;
        break;
      case A_SIGN:
        // Writing on something held in the left hand
        tg[LR] = 0.55; tg[LE] = 1.42; tg[LT] = 0.55; tg[RR] = 0.6; tg[RE] = 1.52; tg[RT] = 0.72; tg[HP] = 0.45; tg[SB] = 0.05;
        osc[RT] = 0.07 * Math.sin(t * 8); osc[RE] = 0.04 * Math.sin(t * 11);
        break;
      case A_LOUNGE:
        tg[HL] = 1.3; tg[HR] = 1.3; tg[KL] = 1.15; tg[KR] = 1.05; tg[HA] = 0.12; legsSet = true;
        tg[SB] = -0.22; tg[HP] = 0.14; tg[LR] = -0.21; tg[LA] = 0.73; tg[LE] = 1.33; tg[LT] = 0.62; tg[RR] = -0.29; tg[RA] = 0.11; tg[RE] = 1.36; tg[RT] = -0.26;
        break;
      case A_WAVE_BACK: {
        // Both palms out, pushing people back
        const w = Math.sin(t * 3.6 + s * 4);
        tg[LR] = 1.25; tg[RR] = 1.25; tg[LA] = 0.3; tg[RA] = 0.3; tg[LE] = 0.55; tg[RE] = 0.55; tg[SB] = 0.05;
        osc[LR] = 0.22 * w; osc[RR] = 0.22 * w; osc[LE] = -0.3 * w; osc[RE] = -0.3 * w; osc[HY] = 0.25 * Math.sin(t * 0.8 + s * 5);
        rate = 10;
        break;
      }
      case A_SPREAD:
        // Shaking absorbent out of a sack
        tg[SB] = 0.34; tg[LR] = 0.75; tg[RR] = 0.75; tg[LE] = 0.7; tg[RE] = 0.7; tg[LT] = 0.05; tg[RT] = 0.05; tg[HP] = 0.35;
        osc[LR] = 0.07 * Math.sin(t * 7); osc[RR] = 0.07 * Math.sin(t * 7); osc[SY] = 0.3 * Math.sin(t * 0.9);
        break;
      case A_KNEES: case A_SOB: case A_JOY: case A_LETDOWN: case A_NERVES: case A_RELIEF: case A_AWE:
        if (a.feelAct !== act) { a.feelAct = act; a.feelT = 0; } else a.feelT += dt;
        feel(tg, FEEL[act], a.feelT, s);
        legsSet = !a.moving; rate = 9;
        if (act === A_KNEES) a.rise = 1.7;
        break;
      case A_POSE:
        for (let k = 0; k < NPOSE; k++) tg[k] = a.ownPose[k];
        legsSet = !a.moving;
        rate = a.ownRate;
        break;
      default:
        freeArms = true;
        break;
    }

    if (FEEL[act] === undefined) {
      a.feelAct = 0;
      if (a.rise > 0) { a.rise -= dt; if (!a.dodge && !a.panicStage) rate = Math.min(rate, 2.6); } // up from the knees takes its time
    }

    // The crews move as real ones were filmed; whose hands rest on something, or whose limbs somebody else has laid out, holds still
    if (a.cast && !a.exact && !a.brace && !a.taken && isCrew(a.role) && G.walk < 0.99) {
      const low = Math.max(tg[KL], tg[KR]) > 1.35, plain = act === A_IDLE || act === A_POSE || act === A_KNEEL_WORK || act === A_RADIO;
      if (act === A_KNEEL_WORK) { osc[RE] *= 0.4; osc[LE] *= 0.4; osc[RR] *= 0.4; osc[SY] = 0; } else if (act === A_IDLE) osc[SR] = 0;
      // Where there is little room the arms keep still, but nobody stops breathing, shifting his weight and holding his head up
      const kind = low ? "kneel" : tg[SB] > 0.55 ? "lift" : tg[SB] > 0.28 ? "lean" : "wait", quiet = 1 - G.walk;
      sway(osc, kind, t, s % 1, (low ? 0.8 : kind === "wait" ? 1.25 : 1) * quiet * (1 - 0.45 * a.calm), (plain ? a.propR >= 0 ? 0.25 : 0.7 : 0) * (1 - a.calm));
    }

    else if (programme) sway(osc, "wait", t, s % 1, .23, .12);
    else if (!a.cast && !a.own && !a.taken && !a.set && !a.dodge && !a.panicStage && a.attachTo < 0 && G.walk < 0.99 && FEEL[act] === undefined && act !== A_LIE && act !== A_LEAP && act !== A_FALL && act !== A_GETUP && act !== A_NAP) {
      // Those who watch stand and sit as filmed people do, not like posts that breathe
      const idle = act === A_IDLE || folded;
      sway(osc, tg[SB] > 0.28 ? "lean" : "wait", t, s % 1, (legsSet ? 0.45 : idle ? 0.85 : 0.6) * (1 - G.walk), freeArms ? 0.8 : idle ? 0.25 : 0.12);
    }

    // Locomotion legs (and arm swing when the arms are free)
    if (a.attachTo >= 0) {
      const host = this._actors[a.attachTo];
      if (host.ride) {
        tg[SB] -= .23;
        tg[SR] -= .75 * host.fin[SR];
        // Feed the upper body's rhythm through the pose springs. A car
        // crossing the cheer radius can interrupt either half of a wave.
        const effort = act === A_CHEER ? smooth01(a.actT / .28) : 1;
        for (let c = SB; c <= RE; c++) {
          tg[c] += effort * osc[c];
          osc[c] = 0;
        }
      }
      // On someone's shoulders: any arm pose, always straddling legs
      tg[HA] = 0.55; tg[HL] = tg[HR] = host.ride ? 1.79 : 1.35; tg[KL] = tg[KR] = 1.35;
      osc[HL] = osc[HR] = osc[KL] = osc[KR] = 0; osc[BOB] = 0;
      legsSet = true;
    }
    if ((a.moving && a.f_delay <= 0 || a.panicStage === 8) && !legsSet && a.attachTo < 0) {
      // The legs come from gait.js, here only what the body does along with them
      tg[HL] = tg[HR] = 0.03; tg[KL] = tg[KR] = 0.06; tg[HA] = 0;
      osc[HL] = osc[HR] = osc[KL] = osc[KR] = 0;
      if (freeArms) { const O = carry(this._own, a.seed, G.ph, G.run, G.v / Math.sqrt(a.scale)); for (let c = 0; c < 8; c++) tg[ARMS[c]] = O[13 + c]; }
      rate = Math.max(rate, 10);
    }
    if (G.sideStep && !rail.f[5] && a.moving && freeArms) {
      // Counterbalance the sideways step with the outside arm.
      const lead = a.railSlot ? -1 : 1, shift = Math.sin(Math.PI * a.moveD / a.moveLen);
      tg[LA] = .12 + (lead > 0 ? .23 : .08) * shift;
      tg[RA] = .15 + (lead < 0 ? .32 : .11) * shift;
      tg[LR] = -.08 * lead * shift; tg[RR] = .23 * lead * shift;
      tg[RE] = .39 + .43 * shift; tg[LE] = .28 + .16 * shift;
      tg[SR] = .09 * lead * shift; tg[SY] = -.15 * lead * shift;
      freeArms = false;
    }
    const cradling = a.role === R_SECURITY && !a.dodge && !a.panicStage && !a.taken &&
      (a.vergeTurn || act === A_PICKUP && this._vigs[a.vig]?.type === V_BEACHBALL);
    if (cradling) {
      // Crouch over planted heels, then rise as the return turn starts.
      const down = a.vergeTurn ? 1 - smooth01(a.routeD / (.38 * a.speed)) : smooth01(a.actT / .32);
      if (down > 0) {
        tg[HL] = tg[HR] = mix(.03, 1.01, down); tg[KL] = tg[KR] = mix(.06, 2.1, down);
        tg[SB] = 1.31 * down; tg[HP] = .26 * down;
        legsSet = true;
      }
      tg[LR] = tg[RR] = .98 * down; tg[LE] = tg[RE] = .36;
      tg[LA] = tg[RA] = .25;
      freeArms = false;
    }
    a.gait = TAU * G.ph + Math.PI / 2;
    if (G.walk > 0.01 && a.attachTo < 0 && !a.set) {
      // as real people do it, each in his own way (human-gait.js)
      const r = G.run, w = G.walk * (1 - 0.45 * G.back), u = Math.min(G.v / 1.4, 1.5), O = carry(this._own, a.seed, G.ph, r, G.v / Math.sqrt(a.scale));
      const crew = isCrew(a.role), swing = crew ? w * this._elbowRoom(a, dt) : w;
      if (freeArms) {
        for (let c = 0; c < 8; c++) osc[ARMS[c]] += swing * O[5 + c] * (crew && (c & 3) === 1 ? 0.5 : 1);
        // Retarget the captured stride to the suit. With a deeply folded elbow,
        // rotating the shoulder alone barely moves the hand. Let the elbow open
        // on the backswing, keeping the measured phase and the clearance limit.
        if (!a.own && !a.exact && !a.taken && !a.brace && a.propR < 0 && a.propL < 0) {
          const drive = smooth01((G.v - 2.6) / 1.7);
          for (let c = 0; c < 8; c += 4) {
            const reach = clamp(O[5 + c], -0.4, 0.4);
            osc[ARMS[c]] += swing * reach * (0.32 + r * (0.50 + 0.45 * drive));
            const elbow = ARMS[c + 2], open = 0.19 - Math.min(0, reach) * (1.1 + 0.6 * drive);
            osc[elbow] -= swing * r * Math.min(open, Math.max(0, tg[elbow] + osc[elbow] - 1.36));
          }
        }
      } else if (act === A_DRINK && a.propL < 0 && !a.own && !a.taken) {
        for (let c = 0; c < 4; c++) osc[ARMS[c]] += 0.76 * swing * O[5 + c];
      } else if (!a.brace && !a.exact && !a.taken && !a.own && (act === A_RADIO || act === A_CARRY && a.propR >= 0 && this._props[a.propR].attach === AT_HAND_R)) {
        // Counterbalance a one-sided load with the free arm. The hand on the radio or bag keeps its authored pose.
        const from = act === A_RADIO ? 4 : 0;
        for (let c = from; c < from + 4; c++) osc[ARMS[c]] += swing * (c === from + 1 ? 0.2 : 0.65) * O[5 + c];
      }
      if (act !== A_POSE || !a.brace) {
        osc[SB] += G.walk * mix(0.028 * u, 0.13 + 0.012 * G.v, r) * (1 - 1.6 * G.back) + w * O[0]; osc[SR] += w * O[1]; osc[SY] += w * O[2];
        osc[HP] += w * O[3] - G.walk * mix(0.010, 0.09, r); osc[HY] += w * O[4];
        // Strip the captured shoulder sway out of the line of sight
        // when a walker has to watch where the next step lands.
        if (a.routeD > 0 && freeArms) {
          const steady = .78 * smooth01(Math.abs(G.w) * .42 + Math.abs(a.turnAhead));
          osc[HY] -= steady * w * (O[2] + O[4]);
        }
      }
    }
    if (!a.cast && !a.own && !a.set && !a.taken && !a.dodge && !a.panicStage &&
        a.routeD > 0 && (act === A_WALK || act === A_RUN || act === A_IDLE)) {
      // Transfer weight to the first step and check it on the last.
      // The pose springs let the shoulders settle after the stop.
      const check = clamp(G.acc * .012, -.058, .062);
      tg[SB] += check;
      tg[HP] -= check * .7;
      tg[SR] -= clamp(G.w * G.v * .014, -.075, .075);
    }
    if (freeArms && a.role === R_FAN && a.vig >= 0 && !a.dodge && !a.panicStage) {
      const v = this._vigs[a.vig];
      if (v.type === V_SECURITY_RUN) {
        // The held arm stops pumping. The free arm still follows the gait.
        const w = smooth01(v.f[0]);
        tg[LR] += w * (0.19 - tg[LR]); tg[LA] += w * (0.08 - tg[LA]);
        tg[LE] += w * (0.45 - tg[LE]); tg[LT] += w * (0.21 - tg[LT]);
        osc[LR] *= 1 - w; osc[LA] *= 1 - w; osc[LE] *= 1 - w; osc[LT] *= 1 - w;
      }
    }
    G.close = a.exact && a.own && !(G.v > 0.4); // small steps only for whoever shifts about, not for whoever walks
    if (a.taken && G.walk > 0) { // who walks in a scene brings legs that already step: the hips go by a standing man, not by a bent knee in the air
      const w = G.walk, l = tg[HL], kl = tg[KL], r = tg[HR], kr = tg[KR]; tg[HL] = mix(l, 0.03, w); tg[KL] = mix(kl, 0.06, w); tg[HR] = mix(r, 0.03, w); tg[KR] = mix(kr, 0.06, w); G.home(tg, HL, KL, HR, KR, HA, BOB); tg[HL] = l; tg[KL] = kl; tg[HR] = r; tg[KR] = kr;
    } else G.home(tg, HL, KL, HR, KR, HA, BOB);
    G.held = a.set;
    G.free = a.attachTo >= 0 || a.set || act === A_LIE || act === A_LEAP || act === A_FALL || act === A_GETUP || act === A_GROUND_SIT || act === A_NAP || tg[RP] < -0.1 || tg[RP] > 0.25 || a.spin !== 0 || a.lift > 0.02;
    G.loose = !(a.exact && a.own) && (!legsSet || (act !== A_POSE || isCrew(a.role) && !a.brace) && Math.abs(tg[HL]) + Math.abs(tg[HR]) < 0.2); // no particular place for the feet
    if (G.walk < 0.99 && !G.held) osc[SR] -= 0.055 * G.side * (1 - G.walk) * (G.brace ? 0 : 1); // the shoulder sinks on the side that carries
    const camera = a.camera && !a.dodge && !a.panicStage && !a.taken && !a.own && !a.cast;
    if (G.low > 0) {
      // Let the back spring take the weight as the photographer rises.
      // An instant incline here would pitch the lens at the ground.
      if (camera) tg[SB] += .19 * G.low;
      else osc[SB] += 0.42 * Math.min(1, G.low * 1.6);
    }
    // Finish a step already in flight, but keep both supporting boots
    // under the medic while setting the case down or lifting it.
    if (a.kitGrip && a.own && !a.dodge && !a.taken && !a.panicStage && !G.going && !a.moving)
      G.calm = Math.max(G.calm, dt + .04);
    G.brace = a.own && !a.dodge && !a.panicStage && !(a.moving || G.going) && (a.brace && a.plant || !isCrew(a.role) || a.taken > 0);

    // Head / torso look-at
    const own = act === A_POSE;
    if (camera) {
      // Exact critical damping keeps velocity on a mid-lift reversal.
      const lens = a.camera.lens;
      const raised = act === A_PHOTO || act === A_PHOTO_KNEEL ? 1 : 0;
      const w = (raised ? 8.0 : 6.3) * (1 + .09 * (s - .5));
      const d = lens.lift - raised, q = (lens.speed + w * d) * dt, e = Math.exp(-w * dt);
      lens.lift = raised + (d + q) * e;
      lens.speed = (lens.speed - w * q) * e;
      // The detailed faces put the eyes 66-69 mm above the lips.
      // Follow the fitted head across a change of detail without a pop.
      const near = a.skinBody >= 0, fit = 1 - Math.exp(-21 * dt);
      lens.eye = mix(lens.eye, near ? a.lipY + (a.skinBody === 4 ? .069 : .066) : .2, fit);
      // Eye relief follows the lens axis too. The broad face has a
      // flatter profile between the eyelid and the lip landmark.
      const standoff = a.skinBody === 3 ? .022 : .028;
      lens.depth = mix(lens.depth, near ? a.lipZ + standoff : .133, fit);
      lens.grip = mix(lens.grip, a.skinBody === 3 ? .005 : 0, fit);
      const breath = (.012 - .009 * lens.lift) * Math.sin(a.breath);
      tg[SB] += .045 * lens.lift;
      osc[SB] -= breath; osc[HP] += breath;
    }
    const crew = isCrew(a.role);
    const assigned = crew && a.cast && a.lookMode === L_POINT && !a.dodge && !a.panicStage;
    const gaze = a.gazeT > 0 && !(a.gazeWait > 0) && !a.panicStage && !a.dodge && !assigned && !a.sale?.ready &&
      !((play || programme) && a.gazeCar) && !this._checkingPhone(a);
    const hasLook = !greeting && act !== A_TURN_AWAY && act !== A_HUDDLE && act !== A_LIE && act !== A_LEAP
      && ((gaze && this._gazeAt(a, this._v3)) ||
        (programme && signingLook(a, programme, this._A(programme, a.i === programme.a[0] ? 1 : 0), this._v3)) ||
        this._lookTarget(a, this._v3) || (a.lookMode === L_NONE && (act === A_IDLE || folded) && !a.cast && !play && this._idleCarLook(a)));
    // The angular lead below vanishes when the head settles. Give the eye
    // shader the same world point, including the height of a crouching driver.
    a.tracking = (crew || !!programme) && hasLook && !a.taken && !a.exact && !a.panicStage && !a.dodge;
    if (a.tracking) this._v3.toArray(a.sight);
    if (hasLook) {
      // from the eyes as they are now: somebody on his knees looks from down there
      const fr = a.fr, seen = a.posed && !a.zeroed, dx = this._v3.x - (seen ? fr[F_HEAD + 9] : a.x), dz = this._v3.z - (seen ? fr[F_HEAD + 11] : a.z);
      const dy = this._v3.y - (seen ? fr[F_HEAD + 10] + (crew ? 0.15 : 0.10) * a.scale : a.y + (crew ? 1.59 : 1.55) * a.scale);
      let rel = wrapPi(Math.atan2(dx, dz) - a.yaw);
      if (Math.abs(rel) > 2.2 && rel * a.pose[HY] < 0) rel = Math.sign(a.pose[HY]) * Math.abs(rel); // behind them: over the shoulder they look over already
      if (cradling && a.vergeTurn && gaze && a.gazeCar) {
        // Once upright, glance along the verge without whipping back
        // to follow a car that has already gone by.
        rel = clamp(rel, -.75, .75) * smooth01((a.routeD / a.speed - .9) / .4);
      }
      const sy = own ? 0 : camera ? clamp(rel * .72, -.79, .79) : clamp(rel * 0.35, -0.6, 0.6); // hands at work stay at work: only the head turns
      tg[SY] += sy;
      // A hand on the radio or an arm extended towards the car can
      // already have rotated the chest. Do not turn twice at the neck.
      tg[HY] = clamp(rel - (a.tracking ? tg[SY] : sy), -1.15, 1.15) + tg[HY] * (a.tracking ? 0.08 : 0.2);
      // Account for the pitch of the back, leaving the last few degrees
      // to the eyes. The director schedules a responder's glances already.
      const range = Math.sqrt(dx * dx + dz * dz);
      if (camera) {
        // Pan from the waist. Both hands still have to reach the viewfinder.
        tg[HY] = clamp(rel - sy, -.46, .46);
        tg[HP] = clamp(-Math.atan2(dy - .1 * a.scale, range) - tg[SB] * Math.cos(tg[HY]), -.55, .65);
      } else if (programme) {
        tg[HP] = clamp(-Math.atan2(dy, range + .01) - tg[SB] * Math.cos(tg[HY]), -.61, .74);
      } else if (a.tracking) {
        const pitch = -Math.atan2(dy, range + 0.08);
        tg[HP] = clamp(0.90 * pitch - tg[SB] * Math.cos(tg[HY]) + 0.08 * tg[HP], -0.68, 0.70);
      } else {
        tg[HP] = clamp(-Math.atan2(dy, range + 0.3) * 0.85 - (tg[SB] - 0.05) * 0.8 * Math.cos(tg[HY]), -0.72, 0.72) + tg[HP] * 0.2;
      }
      // Whoever waits lets his eyes wander: to a sound, to a mate, along the road, and back to where they were
      if (a.cast && !crew && !a.exact && !a.brace && !a.taken && !(a.own && a.ownRate > 1e3) && a.lookMode !== L_CAR && G.walk < 0.5 && !gaze) {
        const span = 2.3 + 2.1 * (s * 3.7 % 1), q = Math.sin(Math.floor(t / span + s * 7) * 127.1 + s * 311.7) * 43758.5453, h = q - Math.floor(q);
        if (h > 0.45) { tg[HY] = clamp(tg[HY] + (h - 0.725) * 2.2, -1.15, 1.15); tg[HP] += ((h * 57 % 1) - 0.6) * 0.22; if (!own) tg[SY] += (h - 0.725) * 0.35; }
      }
    } else if (!own && act !== A_LIE && !phone && !play && !greeting) {
      osc[HY] += 0.18 * Math.sin(t * 0.23 + s * 11) + 0.08 * Math.sin(t * 0.61 + s * 3);
      osc[HP] += 0.05 * Math.sin(t * 0.47 + s * 5);
    }

    if (a.role === R_SECURITY && !a.dodge && !a.panicStage && !a.taken &&
        (a.vergeTurn || this._vigs[a.vig]?.type === V_BEACHBALL)) {
      // The guard changes from leaning to standing during the turn.
      // Carry the last shoulder and head sway through the pose springs.
      for (let c = SY; c <= HY; c++) { tg[c] += osc[c]; osc[c] = 0; }
    }
    if (phone) {
      // Keep a little head movement while lining up the selfie.
      if (act === A_SELFIE && !hasLook) { osc[HY] *= .34; osc[HP] *= .46; }
      // Ease the sway and the small adjustments of the wrist with the
      // arm so neither appears or disappears in the first frame.
      for (let c = SB; c <= RE; c++) {
        tg[c] += osc[c];
        osc[c] = 0;
      }
      tg[RT] += osc[RT];
      osc[RT] = 0;
    }
    if (camera) {
      // Scanning resumes as the lens comes down. An oscillator added
      // after easing would turn the camera the instant the pass ends.
      tg[HY] += osc[HY]; tg[HP] += osc[HP];
      osc[HY] = osc[HP] = 0;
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
        if (gesture) {
          // Open the folded or clapping arms before the wave lifts them.
          const open = smooth01((lift - .02) / .32);
          tg[LA] = mix(tg[LA], .34, open); tg[RA] = mix(tg[RA], .34, open);
          tg[LT] *= 1 - open; tg[RT] *= 1 - open;
        }
        tg[LR] += (2.8 - tg[LR]) * lift; tg[RR] += (2.8 - tg[RR]) * lift;
        tg[LE] *= 1 - lift; tg[RE] *= 1 - lift;
        osc[BOB] += 0.08 * lift;
        rate = Math.max(rate, 12);
      }
    }

    if (act === A_CARRY_KID && a.ride) {
      tg[HP] += .13;
      for (const joint of ARMS) osc[joint] = 0;
    }

    // The rib cage opens on the in-breath. The head stays level as the chest
    // lifts. After a run the pace and depth ease off over several breaths.
    const effort = G.walk * G.run;
    a.effort += (effort - a.effort) * (1 - Math.exp(-(effort > a.effort ? 1.25 : 0.31) * dt));
    a.breath = (a.breath + dt * (1.37 + 0.46 * s + 1.72 * a.effort)) % TAU;
    if (!a.exact && !a.own && !a.brace && !a.taken && !a.set && a.attachTo < 0 &&
        (programme || freeArms || folded || act === A_IDLE || act === A_TALK || act === A_WAVE || act === A_RADIO)) {
      const inhale = Math.sin(a.breath), rise = (0.019 + 0.034 * a.effort) * (1 - 0.60 * G.walk) * (1 - 0.65 * a.calm);
      osc[SB] -= rise * inhale; osc[HP] += 0.8 * rise * Math.sin(a.breath - 0.18);
      if (freeArms) {
        // Relax the unloaded arm as weight settles over the other hip.
        const settle = (1 - G.walk) * (1 - a.calm) * G.side, hang = rise * Math.sin(a.breath - 0.35);
        osc[LR] += hang - 0.060 * settle; osc[RR] += hang + 0.060 * settle;
        osc[LE] += 0.09 * Math.max(0, -settle); osc[RE] += 0.09 * Math.max(0, settle);
        osc[LT] += 0.08 * settle; osc[RT] -= 0.08 * settle;
        // A walker looks round a corner before reaching the waypoint. Explicit
        // gaze targets win. Never move the feet or change a collision path here.
        if (!hasLook && a.moving && a.faceMode === FM_MOVE && a.pathI < a.pathN && a.speed > 0) {
          const ahead = smooth01(1 - (a.moveLen - a.moveD) / ((a.routeD > 0 ? .70 : .46) * a.speed));
          let o = a.pathI * 3, dx = a.path[o] - a.tx, dz = a.path[o + 2] - a.tz;
          // A repeated waypoint is a single turn for both eyes and feet.
          while (ahead && dx * dx + dz * dz < 1e-6 && o + 3 < a.pathN * 3) {
            o += 3;
            dx = a.path[o] - a.tx; dz = a.path[o + 2] - a.tz;
          }
          if (ahead && dx * dx + dz * dz > 0.01) {
            const angle = clamp(wrapPi(Math.atan2(dx, dz) - a.yaw), -1.25, 1.25);
            tg[HY] += angle * ahead * 0.52;
            tg[SY] += angle * ahead * ahead * (a.routeD > 0 ? .12 : .19);
          }
        }
      }
    }

    if (act === A_RUN && a.panicStage === 4 && !a.dodge && !a.own && a.moving) {
      const push = 1 - smooth01(a.fleeAge / 0.72), check = a.fleeLook;
      tg[SB] += 0.21 * push + (s * 19 % 1 - 0.45) * 0.10 * G.run;
      tg[HP] -= 0.09 * push;
      if (check > 0 && !hasLook) {
        const angle = wrapPi(Math.atan2(a.panicX - a.x, a.panicZ - a.z) - a.yaw);
        const side = Math.abs(angle) > 2.9 ? (s < 0.5 ? 1 : -1) : clamp(angle, -1, 1);
        tg[HY] += 0.94 * check * side;
        tg[SY] += 0.29 * check * check * side;
      }
    }

    // Who turns begins with the eyes, then come the shoulders, and the hips and feet follow: never all in one piece like a door
    if (!a.exact && !a.brace && !a.taken && !a.set && act !== A_LIE && !(a.own && a.ownRate > 1e3)) {
      const lead = greeting ? 0 : clamp(G.w, -3, 3) * (a.routeD > 0 && a.moving && !hasLook ? .30 : 1);
      tg[SY] += 0.11 * lead;
      // Stabilise the head as the shoulders turn under it.
      if (phone && hasLook && act === A_PHONE) tg[HY] -= .11 * lead;
      else if (!phone || hasLook) tg[HY] += (a.tracking ? -0.11 : hasLook ? 0.05 : 0.17) * lead;
    }

    if (phone && act === A_PHONE && hasLook && a.lookMode === L_CAR) {
      // Bring the screen across with the pan. The right elbow opens
      // out to the right and folds in across the chest to the left.
      // These angles fit the 28 and 29 cm links with a bent elbow.
      // Lead the slower elbow by a fraction of the current head turn.
      const pan = clamp(tg[HY] + .038 * clamp(a.speeds[HY], -1.9, 1.9), -.65, .47);
      const size = 1 / a.scale - 1;
      tg[RA] = (a.skinBody < 0 ? 0 : .07) - .645 * pan + .136 * size;
      tg[RT] = .65 + pan * (.75 - .46 * pan);
      tg[RR] += (a.skinBody < 0 ? -.114 : -.078) + .29 * pan - .156 * size + clamp(.1 - tg[HP], -.15, .15);
    }

    if (a.sale?.ready) {
      // Lean into the pass from the hips. Watch the food without bending
      // an extra half-turn at the waist as the other hand closes over it.
      const sale = a.sale, seller = sale.staff === a;
      const shift = seller ? sale.pull * (1 - sale.release) : sale.meet * (1 - sale.take);
      tg[SB] = (seller ? sale.counter?.truck ? 0.33 : 0.19 : 0.15) * shift;
      tg[SY] *= 0.35;
      if (a.lookMode === L_PROP && sale.item.placed) {
        const at = sale.item, f = a.fr;
        const dx = at.x - f[F_HEAD + 9], dz = at.z - f[F_HEAD + 11];
        const down = f[F_HEAD + 10] + 0.115 * a.scale - (at.y + 0.083);
        tg[HP] = clamp(Math.atan2(down, Math.hypot(dx, dz) + 0.08) - tg[SB], -0.51, 0.72);
      } else tg[HP] -= tg[SB] * 0.6;
    }
    if (a.sip > 0) {
      const focus = smooth01(a.sip * 1.7);
      tg[HY] *= 1 - focus; tg[SY] *= 1 - focus;
      tg[HP] = mix(tg[HP], 0.15, focus);
    }

    if (cradling) {
      // Breathing comes back on the way up. Filter its first movement,
      // too, so it cannot jerk the elbows of the almost straight arms.
      for (let c = SB; c <= HP; c++) { tg[c] += osc[c]; osc[c] = 0; }
    }

    // A crash behind the pair can turn both chests inward. Leave the
    // child's head a clear path and follow the wreck with the eyes.
    if (guardingRider) {
      tg[SY] = Math.min(-.04, tg[SY]);
      // Push up from the crouch before turning to cross in front of
      // the child. The first step still waits for the escape signal.
      if (a.panicStage === 1 && lowering >= 1 && a.panicT < .15) {
        const bend = 1 - .60 * smooth01((.15 - a.panicT) / .10);
        tg[HL] *= bend; tg[HR] *= bend; tg[KL] *= bend; tg[KR] *= bend;
      }
    }
    if (lowering < 1 && act === A_DUCK) {
      rate = 20;
      this._guideRider(a, tg, lowering);
    }
    // Ease base pose toward targets, then add oscillators
    // (springs without overshoot: a movement begins as softly as it ends)
    const k = 1 - Math.exp(-rate * dt), w = 2 * rate, e = Math.exp(-w * dt);
    const ps = a.pose, fin = a.fin, sp = a.speeds, aim = a.aim;
    a.feetLow += (a.feetWant - a.feetLow) * k;
    // Hands that rest on something, and limbs somebody else has laid out, come to it straight
    const loose = !a.exact && !a.brace && !a.taken && !a.set && rate < 100 && dt < 0.12;
    const chain = gesture || phone ? CHAIN_SPECTATOR : !isCrew(a.role) ? CHAIN : a.own || a.time - a.worked < 1.5 ? CHAIN_WORK : CHAIN_CREW;
    // The new gesture can begin anywhere on its cycle. Inherit the
    // outgoing motion, then bring in the pulse of the new gesture.
    // A prop grip, a rescue cue or a hazard owns its original timing.
    const free = gesture && loose && a.posed && !a.zeroed && dt > .001;
    const transfer = free && a.previousAct >= 0 && a.previousAct !== act;
    if (transfer) {
      a.lastGesture = a.previousAct;
      a.clapRelease = Math.max(0, a.gestureWrist);
      a.raised = (a.was[LR] > 1.45 ? 1 : 0) | (a.was[RR] > 1.45 ? 2 : 0);
      const distance = Math.max(Math.abs(tg[LR] - a.was[LR]), Math.abs(tg[RR] - a.was[RR]),
        Math.abs(tg[LE] - a.was[LE]), Math.abs(tg[RE] - a.was[RE]));
      a.armTravel = smooth01((distance - .55) / 1.8);
    }
    // Carry a fan's raised arm into the first step, even mid-pump.
    // A new task, a prop or an assigned partner takes over immediately.
    const fist = a.previousAct === A_FIST;
    const departing = (fist && a.moving && freeArms || a.armLower > 0) && ordinaryFan && loose &&
      a.f_delay <= 0 && (act === A_IDLE || act === A_WALK || folded || act === A_WAVE) &&
      a.role <= R_KID && a.vig < 0 && a.stand < 0 && a.pair < 0 && !a.camera && !a.zeroed && !G.flight && !G.sits;
    // A short trip may end during the first swing. Take the new pulse
    // from the last visible pose on a stop or a wave partway through.
    const foldStep = !a.moving && (folded || act === A_IDLE && s < .25);
    const goal = foldStep ? A_ARMS_CROSSED : act === A_WAVE ? A_WAVE : a.moving ? A_WALK : A_IDLE;
    const change = fist || goal !== a.armGoal;
    const lower = departing ? Math.min(1, (change ? 0 : a.armLower) + dt / (foldStep || goal === A_WALK ? .72 : .38)) : 0;
    if (departing && change) a.armGoal = goal;
    if (departing && foldStep) {
      // The walking pose may be fading while the arms are already at
      // rest. Give the wrists time to clear each other before turning in.
      stackArms(tg);
      osc[SR] -= idleLean;
      const cross = smooth01((lower - .52) / .44);
      tg[LA] = mix(.13, tg[LA], cross);
      tg[RA] = mix(.13, tg[RA], cross);
      tg[LT] = mix(.22, tg[LT], cross);
      tg[RT] = mix(.24, tg[RT], cross);
    }
    a.armLower = lower < 1 ? lower : 0;
    a.previousAct = free ? act : -1;
    a.ramp = !free ? 1 : Math.min(1, (transfer ? 0 : a.ramp) + dt / (a.fast ? .25 : .38));
    if (free && close && a.ramp < .95 && act !== A_JUMP) {
      // Raise a hand past the pane with the elbow bent. The elbow
      // can open out once the forearm has cleared the top edge.
      const lift = smooth01((a.ramp - .24) / .52);
      for (let q = LR; q <= RR; q += RR - LR) {
        if (tg[q] > 2.2 && a.was[q] < 1.42) {
          tg[q] = mix(-.09, tg[q], lift);
          tg[q + 2] = mix(2.22, tg[q + 2], lift);
        } else if (tg[q] < .4 && (a.raised & (q === LR ? 1 : 2))) {
          tg[q + 2] = mix(1.98, tg[q + 2], smooth01((a.ramp - .39) / .56));
        }
      }
    }
    if (free && act === A_ARMS_CROSSED && a.ramp < 1) {
      // When only one arm was raised, bring that elbow below its
      // partner before either hand sweeps across the chest.
      const fold = smooth01((a.ramp - .52) / .48);
      tg[LT] = mix(.22, tg[LT], fold);
      tg[RT] = mix(.24, tg[RT], fold);
    }
    const amount = smooth01(a.ramp);
    const large = a.armTravel * (1 - smooth01((a.ramp - .5) * 2));
    const arms = free ? mix(w, Math.min(w, act === A_JUMP ? 14.4 : a.fast ? 13.2 : 11.4), large) : w;
    if (a.own) a.worked = a.time; else if (a.worked > a.time) a.worked = -9;
    if (loose) {
      for (let j = 2; j < 6; j++) { const W = (j > 3 ? arms : w) * (a.fast ? 1 : EASY) * chain[j][0], z = chain[j][1], D = W * Math.sqrt(1 - z * z); this._cw[j] = W; this._ce[j] = Math.exp(-z * W * dt); this._cc[j] = Math.cos(D * dt); this._cs[j] = Math.sin(D * dt) / D; }
      // What stops or turns under the shoulders does not stop them: arms and back swing on
      const v = G.v, y = a.yaw;
      if (a.posed && !a.zeroed && dt > 0.002) {
        const crew = isCrew(a.role), swings = (chain === CHAIN_WORK ? 0.25 : crew ? 0.6 : 1) * (1 - a.calm), push = swings * clamp(a.wasV - v, -0.35, 0.35), spun = clamp(wrapPi(y - a.wasYaw), -0.25, 0.25), more = spun - a.wasSpun * Math.min(2, dt / (a.wasDt || dt));
        sp[LR] += 1.5 * push; sp[RR] += 1.5 * push; sp[LE] += 0.9 * push; sp[RE] += 0.9 * push; sp[SB] += 0.55 * push; sp[HP] += 0.5 * push;
        if (Math.abs(more) < 0.2) { const m = swings * more; sp[LR] -= 4 * m; sp[RR] += 4 * m; if (!crew) { sp[LA] += 2.5 * Math.abs(m); sp[RA] += 2.5 * Math.abs(m); } } // among cars and doors no arm swings out to the side
        a.wasSpun = spun; a.wasDt = dt;
      }
      a.wasV = v; a.wasYaw = y;
    } else { a.wasV = G.v; a.wasYaw = a.yaw; a.wasSpun = 0; }
    for (let c = 0; c < NPOSE; c++) {
      const j = loose ? JOINTS[c] : 1;
      if (amount < 1 && (j > 1 || c >= HL && c <= BOB)) {
        if (transfer) {
          // Undo the raised shoulder's soft stop before applying it again.
          // Without this, a hand at full extension drops on the first tick.
          const raw = close && c >= LR && c <= RE;
          const old = raw ? a.gestureMemory[NPOSE + 4 + c - LR] : a.was[c];
          const high = !raw && (c === LR || c === RR) && old > 2.8;
          const slope = high ? Math.max(.35, (3.1 - old) / .30) : 1;
          ps[c] = aim[c] = high ? 2.8 - .30 * Math.log(slope) : old;
          sp[c] = a.gestureMemory[c] / slope;
        }
        osc[c] *= amount;
      }
      if (departing && (c <= SY || c >= LR && c <= RE || c === LT || c === RT)) {
        if (change) {
          ps[c] = aim[c] = a.was[c];
          sp[c] = a.gestureMemory[c];
        }
        // The shoulder turns with the chest. Let the last beat die out
        // there first, then lower the elbow into the live walking swing.
        if (c <= SY) osc[c] *= smooth01(lower * 3);
        else {
          const W = c === RR || c === RA || c === LR || c === LA ? 10.4 : 8.7, decay = Math.exp(-W * dt);
          aim[c] += (tg[c] - aim[c]) * (1 - decay);
          const d = ps[c] - aim[c], step = (sp[c] + W * d) * dt;
          ps[c] = aim[c] + (d + step) * decay;
          sp[c] = (sp[c] - W * step) * decay;
          fin[c] = ps[c] + osc[c] * smooth01(lower);
          continue;
        }
      }
      // Muscles build up their force: the goal itself comes on softly, so that no movement begins with a kick
      if (j > 1 && a.eased) aim[c] += (tg[c] - aim[c]) * (1 - Math.exp(-1.15 * this._cw[j] * dt)); else aim[c] = tg[c];
      const d = ps[c] - aim[c];
      if (j > 1) {
        const W = this._cw[j], z = chain[j][1], E = this._ce[j], C = this._cc[j], S = this._cs[j], v = sp[c];
        ps[c] = aim[c] + E * (d * C + (v + z * W * d) * S); sp[c] = E * (v * C - (z * W * v + W * W * d) * S);
      } else { const q = (sp[c] + w * d) * dt; ps[c] = tg[c] + (d + q) * e; sp[c] = (sp[c] - w * q) * e; }
      fin[c] = ps[c] + osc[c];
    }
    a.eased = loose && a.posed && !a.zeroed;
    if (loose) { if (fin[LE] < 0.04) fin[LE] = 0.04; if (fin[RE] < 0.04) fin[RE] = 0.04; } // an elbow stops when it is straight
    if (free && a.ramp < 1) {
      // Clear the lower forearm before lifting the upper one.
      const last = a.lastGesture, u = a.ramp;
      if (last === A_ARMS_CROSSED || act === A_ARMS_CROSSED) {
        const open = Math.sin(u * Math.PI), k = open * open;
        fin[LE] += k * .13; fin[RE] -= k * .25;
        if (last === A_POINT) fin[LT] -= .16 * k;
      }
      if (last === A_ARMS_CROSSED || act === A_CLAP) {
        const out = .155 * smooth01(u * 3.5) * smooth01((1 - u) * 3.2);
        fin[LA] += out; fin[RA] += out;
      }
      if (last === A_CLAP) {
        const unwind = (act === A_ARMS_CROSSED ? .14 : .21) * smooth01(u * 4) * (1 - smooth01(u));
        fin[LT] -= unwind; fin[RT] -= unwind;
      }
    }
    const waveFree = gesture ? 1 - smooth01((a.waveLift - .04) / .30) : 0;
    const meeting = a.applause > .15 ? waveFree * smooth01((a.applause - .15) / .26) : 0;
    const gap = meeting > 0 ? prepareClap(a, fin, meeting) : 0;
    if (free && close) {
      // Seed the next gesture with the uncorrected pose. Passing an
      // already folded arm through the pane guard twice causes a jump.
      for (let c = LR; c <= RE; c++) a.gestureMemory[NPOSE + 4 + c - LR] = fin[c];
    }
    if (play) discReach(a, play, fin);
    if (!a.set) this._limits(fin, act !== A_LIE && Math.abs(fin[RP]) < 0.3, !a.own || isCrew(a.role) && !a.brace && !a.exact);
    if (a.stand >= 0 && a.attachTo < 0) {
      const st = this._stands[a.stand], back = (a.x - st.ox) * st.fx + (a.z - st.oz) * st.fz;
      // A forward stumble can put a wrist on the glass even from
      // the back of the first tread. Allow for it during an escape.
      if (back < (a.panicStage ? .85 : .5)) {
        const sn = Math.sin(a.yaw), cs = Math.cos(a.yaw);
        // Reserve the full fingers of the detailed rig under the pane.
        // The clapping arms already have a compact contact pose.
        const hand = free && close ? .105 * (1 - Math.max(meeting, a.gestureWrist)) : 0;
        this._foldIn(a, fin, (back + .1) / a.scale - hand, -sn * st.fx - cs * st.fz, sn * st.fz - cs * st.fx, dt, free && close && a.hop >= 0 && a.spring > 0, phone);
      }
    }
    // Keep low arms clear of the widest shirt, including on the first
    // frame and when the pane constraint draws the near elbow inward.
    if (friends && (paired || act === A_IDLE || act === A_CHEER)) {
      const brace = smooth01((.92 - Math.abs(fin[RR])) / .47);
      fin[RA] = mix(fin[RA], Math.max(fin[RA], .325), brace);
      if (a.propL < 0) fin[LA] = mix(fin[LA], Math.max(fin[LA], .20), smooth01((.72 - Math.abs(fin[LR])) / .5));
    }
    if (gap > 0) closeClap(fin, gap, meeting);
    // A roadside bearer holds the same grips as the scripted rescue crew.
    // Solve in the actor frame after the torso settles, before limiting joint speed.
    if (act === A_SCREEN && !a.exact && !a.set) {
      const levels = SCREEN.levels[Math.floor(a.seed * SCREEN.levels.length) % SCREEN.levels.length];
      const x = SCREEN.span + SCREEN.wristOut, z = SCREEN.stride * a.scale - SCREEN.inset - SCREEN.wristBack;
      // Feet set apart on uneven ground can shift the pelvis along the
      // rail. Follow the settled stance. Height can slide along the grip.
      const gait = a.tread, over = gait.dx * smooth01(gait.blend) * a.scale;
      armTo(fin, 1, over, 0, 0, 0, a.scale, x, levels[0] * a.scale, z, SCREEN.twist);
      armTo(fin, -1, over, 0, 0, 0, a.scale, -x, levels[1] * a.scale, z, SCREEN.twist);
    }
    // No limb is somewhere else from one picture to the next, whoever changed his mind about the pose
    const was = a.was;
    const tucked = a.railSlot >= 0 && (a.panicStage || a.railWait || a.leaving || rail?.f[5]);
    if (a.posed && !a.zeroed && !a.taken && dt > 0 && dt < 0.25 && (isCrew(a.role) || !(a.own && a.ownRate > 1e3))) for (let c = 0; c < NPOSE; c++) {
      const most = (tucked ? RAIL_RATE[c] : QUICK[c]) * dt, d = c === LR || c === RR || c === LT || c === RT ? wrapPi(fin[c] - was[c]) : fin[c] - was[c];
      if (d > most) fin[c] = was[c] + most; else if (d < -most) fin[c] = was[c] - most;
    }
    a.gestureWrist = free ? Math.max(smooth01((a.applause - .13) / .23),
      a.clapRelease * (1 - smooth01((a.ramp - .08) / .30))) * waveFree : -1;
    this._hands(a, act, dt);
    // The knuckles stay curled as a fan takes the first step. Let the
    // detailed fingers open without changing either wrist or the stride.
    if (free && act === A_FIST) a.fistRelease = 1;
    else if (a.fistRelease) a.fistRelease = ordinaryFan && loose && !G.sits && a.rightHand[2] > .50 &&
      (act === A_IDLE || act === A_WALK || act === A_FIST) ? Math.max(0, a.fistRelease - 5 * dt) : 0;
    if (free || departing && dt > .001) for (let c = 0; c < NPOSE; c++) if (JOINTS[c] > 1 || c >= HL && c <= BOB) {
      a.gestureMemory[c] = clamp((fin[c] - was[c]) / dt, -8, 8);
    }
    was.set(fin);
  }

  /** Resolve the action actually being played, including reactions and emergency overrides.
   * Tool contact and authored shapes have priority. A one-handed load leaves the other arm free. */
  _hands(a, act, dt) {
    let l = null, r = null;
    switch (act) {
      case A_PUSH: case A_STEADY: case A_LEAN_WALL: l = r = HANDS.FLAT; break;
      case A_KNEEL_WORK: case A_COMFORT: l = r = HANDS.WORK; break;
      case A_CARRY: if (a.propR < 0 && a.propL < 0) l = r = HANDS.GRIP; break;
      case A_SCREEN: l = r = HANDS.UPRIGHT; break;
      case A_CUTTER: case A_SPREAD: case A_SWEEP: l = r = HANDS.GRIP; break;
      case A_CARRY_KID: if (a.ride) l = r = HANDS.GRIP; break;
      case A_GUARD: l = r = HANDS.FIST; break;
      case A_SEPARATE: l = r = HANDS.PALM; break;
      case A_WIPE: l = HANDS.PALM; break;
      case A_ARMS_CROSSED: l = r = HANDS.TUCK; break;
      case A_WAVE: if (a.seed > 0.5) l = HANDS.OPEN; r = HANDS.OPEN; break;
      case A_WAVE_BACK: case A_CATCH: l = r = HANDS.PALM; break;
      case A_DUCK: case A_CLAP: case A_HANDS_HEAD: case A_COVER_MOUTH: l = r = HANDS.OPEN; break;
      case A_POINT: case A_HIGHFIVE: case A_SIGNAL: r = HANDS.OPEN; break;
      case A_THUMBS_UP: r = HANDS.THUMB; break;
      case A_RADIO: l = HANDS.RADIO; break;
      case A_FLAG: r = HANDS.GRIP; break;
      case A_FIST: r = HANDS.FIST; break;
      case A_LIE: case A_FALL: case A_NAP: l = r = HANDS.LOOSE; break;
    }
    if (a.waveLift > 0.35) l = r = HANDS.OPEN;
    if (a.hands) {
      // Close medical scenes supply the five live angles of each glove.
      const [left, right] = a.hands;
      l = left instanceof Float32Array ? left : HANDS[left] || l;
      r = right instanceof Float32Array ? right : HANDS[right] || r;
    }
    if (a.propR >= 0) {
      const handle = this._props[a.propR];
      // A screen uses the right slot for ownership. Its frame stands on
      // the ground and both gloves already have their own solved poses.
      if (handle.kind !== P_KIT || handle.sub !== T_SCREEN) r = HANDS.GRIP;
      if (handle.attach === AT_BOTH) l = r;
    }
    if (a.kitGrip && a.own && !a.dodge && !a.taken && !a.panicStage) {
      const g = a.kitGrip, hold = g.curl * g.weight;
      r = g.hand ??= new Float32Array(5);
      for (let i = 0; i < 5; ++i) r[i] = mix(HANDS.LOOSE[i], HANDS.GRIP[i], g.curl);
      r[3] += .10 * hold;
      r[4] += .42 * hold;
    }
    if (a.propL >= 0) l = this._props[a.propL].kind === P_TRAY ? HANDS.PALM : HANDS.GRIP;
    if (a.role === R_SECURITY && !a.dodge && !a.panicStage && !a.taken &&
        (a.vergeTurn || act === A_PICKUP && this._vigs[a.vig]?.type === V_BEACHBALL)) l = r = HANDS.TUCK;
    const exchange = this._vigs[a.vig];
    if (exchange?.type === V_FRISBEE && discPlay(this, a)) {
      // Begin closing before impact, then keep the throwing hand on
      // the rim while the other lets go. The fingers open on release.
      const send = exchange.a[exchange.k] === a.i, t = exchange.t;
      const grasp = send ? !exchange.phase && a.act === A_CATCH && t < .13 : exchange.phase === 2 && t > .86;
      const grip = DISC_GRIP[a.skinBody] || DISC_GRIP[3];
      l = grasp ? grip : HANDS.LOOSE;
      r = grasp || send && exchange.phase !== 2 ? grip : HANDS.LOOSE;
    }
    if (exchange?.type === V_AUTOGRAPH && !a.dodge && !a.panicStage && !a.taken) {
      const e = exchange.signing;
      if (a.i === exchange.a[0]) {
        l = e.take > .05 ? HANDS.PALM : HANDS.LOOSE;
        r = PEN_GRIP;
      } else if (a.i === exchange.a[1]) {
        r = e.offer > .06 ? HANDS.PALM : HANDS.LOOSE;
        if (e.answer > .05) l = HANDS.OPEN;
      }
    } else if (!a.taken && !a.dodge && (a.role === R_KID || a.role === R_DRIVER)) {
      const left = this._props[a.propL], right = this._props[a.propR];
      if (left?.kind === P_KIT && left.sub === T_BOOK) l = HANDS.PALM;
      if (right?.kind === P_KIT && right.sub === T_BOOK) r = HANDS.PALM;
      if (right?.kind === P_KIT && right.sub === T_PEN) r = PEN_GRIP;
    }
    if (exchange?.response?.take && a.i === exchange.a[1]) r = HANDS.GRIP;
    if (a.sale && !a.panicStage && !a.dodge) r = a.sale.grip(a);
    else if (a.role === R_VENDOR && a.propL >= 0 && this._props[a.propL].kind === P_TRAY && !a.panicStage && !a.dodge) r = HANDS.PALM;
    if (a.role === R_VENDOR && a.anchor?.booth && !a.anchor.booth.truck && !a.react && !a.panicStage && !a.dodge) l = HANDS.PALM;
    const reset = a.zeroed || dt > 0.25 || (!a.posed && !a.taken);
    const wrist = reset ? 1 : 1 - Math.exp(-15 * dt), fingers = reset ? 1 : 1 - Math.exp(-11 * dt);
    this._palmPose(a, act, 0, l, dt, wrist, fingers);
    this._palmPose(a, act, 1, r, dt, wrist, fingers);
  }

  _palmPose(a, act, side, shape, dt, wrist, fingers) {
    const h = side ? a.rightHand : a.leftHand, arm = side ? RR : LR, sign = side ? -1 : 1;
    const fixed = a.set || a.exact || a.brace || a.taken || a.hands?.[side];
    const base = shape || HANDS.LOOSE;
    let turn = base[0], bend = base[1], curl = base[2], tip = base[3], thumb = base[4];
    if (a.gestureWrist >= 0 && !fixed) {
      const ease = smooth01(a.ramp * 2.9);
      wrist = (1 - Math.exp(-12 * dt)) * ease; fingers *= ease;
    }
    if (!fixed && a.gestureWrist >= 0 && act === A_POINT && side && shape === HANDS.OPEN) {
      turn = .51; bend = -.085; thumb = -.10;
    } else if (!fixed && a.gestureWrist >= 0 && act === A_ARMS_CROSSED && shape === HANDS.TUCK) {
      turn = side ? -.51 : -.617; bend = side ? -.225 : -.294;
    } else if (!fixed && !shape) {
      const G = a.tread, t = a.time, seed = a.seed;
      // The wrist trails the swing of this forearm. When the elbow stops, there is
      // no independent ticking clock to keep the hand swinging.
      const reach = a.fin[arm] + 0.55 * a.fin[arm + 2];
      const was = a.was[arm] + 0.55 * a.was[arm + 2];
      const speed = wrist < 1 && dt > 0 ? clamp((reach - was) / dt, -5, 5) : 0;
      const run = G.walk * G.run, forward = clamp(reach - 0.2, -0.6, 0.6);
      const rest = (1 - G.walk) * (1 - a.calm) * (0.5 + 0.5 * sign * G.side);
      const relax = rest * (0.5 + 0.5 * Math.cos(a.breath + sign * 0.8));
      const close = 0.09 + 0.12 * ((seed * 13 + side * 0.37) % 1) + 0.36 * run + 0.13 * relax + 0.17 * G.walk * forward;
      turn += 0.22 * forward - 0.021 * speed + 0.08 * relax;
      bend += 0.022 * speed - 0.09 * forward - 0.085 * relax;
      curl += close; tip += 1.18 * close; thumb += 0.55 * close;
      if (act === A_TALK && side) {
        const open = smooth01(0.5 + 0.55 * Math.sin(t * 1.9 + seed * 7 + 0.42));
        turn -= 0.88 * open; bend += 0.21 * open;
        curl *= 1 - 0.9 * open; tip *= 1 - 0.85 * open; thumb -= 0.18 * open;
      }
    } else if (!fixed && shape === HANDS.OPEN && act === A_WAVE) {
      const beat = a.time * 8 + a.seed * 3 + (side ? 0 : 1.2);
      if (a.gestureWrist >= 0) {
        turn += .86 + .13 * Math.sin(beat - .4);
        bend += .17 * Math.sin(beat - .8);
        curl += .055 * (1 - Math.cos(beat)); tip += .06 * (1 - Math.cos(beat - .4));
      } else {
        turn += 1.06 + 0.17 * Math.sin(beat - 0.4);
        bend += 0.35 * Math.sin(beat - 0.8);
        curl += 0.13 * (1 - Math.cos(beat)); tip += 0.14 * (1 - Math.cos(beat - 0.4));
      }
    } else if (!fixed && shape === HANDS.PALM && act === A_WAVE_BACK) {
      bend += 0.54 + 0.19 * Math.sin(a.time * 3.6 + a.seed * 4 - 0.4);
    }
    if (!fixed && a.gestureWrist > 0) {
      // Point the palm normal across the chest. The hinge of this
      // hand mesh is 236 mm from the elbow, just below the cuff.
      const abd = a.fin[arm + 1], flex = a.fin[arm + 2], twist = a.fin[side ? RT : LT];
      const sa = Math.sin(abd), ca = Math.cos(abd), sf = Math.sin(flex), cf = Math.cos(flex);
      const lateral = ca * Math.sin(twist);
      const meet = a.gestureWrist;
      turn = mix(turn, Math.atan2(-sa * sf - lateral * cf, ca * Math.cos(twist)), meet);
      bend = mix(bend, Math.asin(clamp(lateral * sf - sa * cf, -.8, .8)) - .245, meet);
      if (a.applause > 0) wrist = mix(wrist, 1, meet);
      curl = mix(curl, -.176, meet); tip = mix(tip, -.16, meet); thumb = mix(thumb, -.27, meet);
    }
    // Curl from the knuckles out. Do not let a grip trail the tool on contact.
    const lock = shape === HANDS.GRIP || (shape && shape === a.kitGrip?.hand) || shape === HANDS.UPRIGHT || shape === HANDS.RADIO || fixed && shape || side && a.sale;
    const w = lock ? 1 : wrist, k = lock ? 1 : fingers;
    const roll = h[0], pitch = h[1];
    h[0] += (turn - roll) * w; h[1] += (bend - pitch) * w;
    if (a.gestureWrist >= 0 && !lock) {
      const i = NPOSE + side * 2, m = a.gestureMemory;
      if (a.ramp < .35) {
        const carry = dt * Math.exp(-15 * dt) * (1 - smooth01(a.ramp * 2.9));
        h[0] += carry * m[i]; h[1] += carry * m[i + 1];
      }
      m[i] = clamp((h[0] - roll) / dt, -10, 10);
      m[i + 1] = clamp((h[1] - pitch) / dt, -10, 10);
    }
    h[2] += (curl - h[2]) * k; h[3] += (tip - h[3]) * k * (0.75 + 0.25 * k); h[4] += (thumb - h[4]) * w;
    const p = this._palm.array, i = (a.mi * 2 + side) * 4;
    p[i] = h[0]; p[i + 1] = h[1]; p[i + 2] = h[2] + 0.32 * h[3]; p[i + 3] = sign * (1 + h[4]);
  }

  /** How far the arms of a crew swing: hardly at all with somebody right beside them or close to a vehicle. */
  _elbowRoom(a, dt) {
    let d = 9;
    for (let i = MAX_CROWD; i < MAX_ACTORS; i++) { const b = this._actors[i]; if (b !== a && b.active && b.shown) { const q = (a.x - b.x) ** 2 + (a.z - b.z) ** 2; if (q < d) d = q; } }
    const x = clamp((Math.sqrt(d) - 0.75) / 0.6, 0, 1), to = (0.2 + 0.8 * x * x * (3 - 2 * x)) * (1 - 0.7 * a.calm);
    a.elbows += (to - a.elbows) * (1 - Math.exp(-(to < a.elbows ? 9 : 3) * dt));
    return a.elbows;
  }

  /** Nobody bends farther than a body does, whoever wrote the pose: soft up to the first number, never beyond the second. */
  _limits(f, up, arms) {
    f[HY] = within(f[HY], 0.95, 1.30); f[HP] = f[HP] < 0 ? within(f[HP], 0.55, 0.85) : within(f[HP], 0.60, 0.82);
    const both = Math.sqrt(f[HY] * f[HY] / 1.82 + f[HP] * f[HP] / 0.78); // turned and tipped at once: less of each
    if (both > 0.8) { const q = within(both, 0.8, 1) / both; f[HY] *= q; f[HP] *= q; }
    f[SR] = within(f[SR], 0.35, 0.52); f[SY] = within(f[SY], 0.70, 0.92);
    if (up && f[SB] < -0.25) f[SB] = within(f[SB], 0.25, 0.40);
    if (!arms) return; // worked out so that the hands lie on something: that stays exact
    for (let q = LR; q <= RR; q += RR - LR) {
      if (f[q] < -0.70) f[q] = within(f[q], 0.70, 0.92); else if (f[q] > 2.8) f[q] = within(f[q], 2.8, 3.1);
      if (f[q + 1] < -0.60) f[q + 1] = within(f[q + 1], 0.60, 0.82); else if (f[q + 1] > 1.8) f[q + 1] = within(f[q + 1], 1.8, 2.35);
      if (f[q + 2] < 0) f[q + 2] = 0; else if (f[q + 2] > 2.35) f[q + 2] = within(f[q + 2], 2.35, 2.58);
    }
  }

  /** Right behind the glass of the front rail: elbows back and no deep bow, so nothing reaches through the pane. */
  _foldIn(a, fin, room, square, side, dt, lifted = false, phone = false) {
    const near = smooth01((.68 - room) / .18), tuck = smooth01((Math.abs(side) - .48) * 2.4) * near;
    if (tuck) {
      // In a turn the outside shoulder can still lead into the rail
      // after the hips point away. Keep that elbow beside the ribs.
      const arm = side > 0 ? LR : RR;
      if (fin[SY] * side > 0) fin[SY] *= 1 - tuck;
      if (fin[SR] * side < 0) fin[SR] *= 1 - tuck;
      if (fin[arm + 1] > .025) fin[arm + 1] += (.025 - fin[arm + 1]) * tuck;
    }
    if (square < .06) return;
    const lean = Math.asin(clamp(((room - .02) / square - .11) / NECK, 0, 1));
    if (fin[SB] > lean) fin[SB] = lean;
    // A selfie makes a full half-turn beside the pane. Ease the
    // shoulder constraint in from zero at its side-on cutoff.
    const start = phone ? .06 : 0;
    fin[SY] *= 1 - .65 * smooth01((square - start) * 4);
    const out = SH_Y * Math.sin(fin[SB]) * square, hand = FARM + .055;
    // With an open waving hand the fingers lead the wrist across the
    // top edge. Start folding sooner while the elbow is still rising.
    const reserve = .045 + (a.act === A_WAVE ? .085 : 0);
    for (let q = LR; q <= RR; q += RR - LR) {
      const flank = q === LR ? side : -side;
      // Reserve cuff width and allow for sway as weight crosses the supporting
      // foot. A spread elbow uses up room only if it points toward the pane.
      const spread = Math.max(0, fin[q + 1] * flank) * .36;
      const margin = (room - reserve - out - (SH_X + .025) * flank - spread) / square;
      const raise = fin[q] - fin[SB], forearm = raise + fin[q + 2];
      if (margin >= UARM + hand || raise <= -.9 || forearm >= Math.PI || raise >= 2.15) continue;
      // Flex on the inside, then open up over the rail. Solve the horizontal
      // reach of both links directly so a lowering hand retraces the arc.
      const arc = smooth01((raise + .08) / 1.6) * near * smooth01((UARM + hand - margin) / (phone ? .36 : .18));
      const bend = mix(forearm, Math.PI, arc);
      const limit = Math.asin(clamp((margin - hand * Math.sin(bend)) / UARM, -.65, 1));
      let upper = Math.min(raise, limit);
      // Round the corner where the pane begins limiting the shoulder.
      // The eased angle stays below both limits.
      if (phone) upper -= Math.max(0, .16 - Math.abs(limit - raise)) ** 2 / .64;
      const elbow = Math.min(2.35, bend - upper);
      if (a.posed && dt > 0 && dt < .25) {
        // If the elbow is still unfolding at its angular limit, leave
        // enough space for the actual forearm on this frame.
        const trailing = a.was[q + 2] - QUICK[q + 2] * dt;
        if (trailing > elbow) {
          // On takeoff both the current and the trailing forearm can
          // already be above the horizontal. Use the reach on that arc.
          const high = lifted && a.was[q] + trailing - fin[SB] > Math.PI / 2;
          const reach = hand * Math.sin(Math.min(high ? Math.PI : Math.PI / 2, upper + trailing));
          upper = Math.min(upper, Math.asin(clamp((margin - reach) / UARM, -.65, 1)));
        }
      }
      let clear = Math.max(smooth01((raise - 1.55) / .6),
        smooth01((raise - 1.05) / .45) * smooth01((forearm - 1.8) / .73));
      // Ease the last correction out before the pane stops constraining
      // a raised forearm. Otherwise the upper arm snaps past vertical.
      if (phone) clear = mix(1, clear, smooth01((UARM + hand - margin) / .24));
      fin[q] = mix(Math.max(-.88, upper + fin[SB]), fin[q], clear);
      fin[q + 2] = mix(elbow, fin[q + 2], clear);
    }
  }

  /** Legs for somebody sitting on the ground: feet down on the slope in front of them. */
  _groundLegs(a, tg, bothUp) {
    const drop = clamp(a.slope * 0.6, -0.12, 0.26);
    const th = 2.25 - 0.9 * drop;
    const knee = th - Math.acos(clamp((0.078 + drop - THIGH * Math.cos(th)) / SHIN, -1, 0.985));
    tg[HR] = th; tg[KR] = knee;
    if (bothUp) { tg[HL] = th + 0.04; tg[KL] = knee + 0.03; } else { tg[HL] = 1.48 - Math.atan(a.slope); tg[KL] = 0.05; }
    tg[HA] = 0.08;
    a.feetWant = drop;
  }

  /** A car crawling past or standing by the road is worth a look too. */
  _idleCarLook(a) {
    if (!this._hasCar) return false;
    const d2 = this._carDist2(a.x, a.z);
    if (d2 > 45 * 45 || this._ncSpeed > 16 || a.seed > 0.8) return false;
    this._v3.set(this._ncPos.x, this._ncPos.y + 0.6, this._ncPos.z);
    return true;
  }

  _rig(a) {
    const P = a.fin, fr = a.fr, tmp = this._tmp, i = a.mi;
    const s = a.scale;
    // Tipped over backwards (lying): the back rests on the ground instead of the heels carrying it
    // (more of it on the side, where the shoulder and the hip carry it)
    const turned = a.spin ? Math.sin(a.spin) : 0;
    const lie = P[RP] < -0.25 ? Math.min(1, -P[RP] / 1.35) * (0.115 + 0.075 * turned * turned) * s : 0;
    fInit(fr, F_ROOT, s, a.x, a.y + a.lift + lie, a.z);
    fRotY(fr, F_ROOT, a.yaw);
    fRotX(fr, F_ROOT, P[RP]);
    if (a.spin) fRotY(fr, F_ROOT, a.spin);
    if (a.roll) fRotZ(fr, F_ROOT, a.roll);
    const host = a.attachTo >= 0 ? this._actors[a.attachTo] : null;
    const down = a.setDown;
    const stage = down ? 1 - clamp(a.lift / down.lift, 0, 1) : 1;
    if (host?.ride) {
      // Keep the simulation seat on the neck. Follow the actual shoulder
      // frame for the rendered pelvis, including pitch and weight shift.
      fCopy(fr, F_ROOT, host.fr, F_TORSO);
      fTrans(fr, F_ROOT, 0, host.ride.y, -host.ride.back);
      for (let j = 0; j < 9; j++) fr[F_ROOT + j] *= s / host.scale;
    } else if (down) {
      const hold = 1 - smooth01(stage / .45);
      fRotX(fr, F_ROOT, hold * down.pitch);
      fRotZ(fr, F_ROOT, hold * down.roll);
    }
    let pelvisH = 0;
    const G = a.tread;
    let over = 0, roll = 0, turn = 0;
    if (a.attachTo < 0) {
      const ca = Math.cos(P[HA]);
      const dL = (THIGH * Math.cos(P[HL]) + SHIN * Math.cos(P[HL] - P[KL])) * ca;
      const dR = (THIGH * Math.cos(P[HR]) + SHIN * Math.cos(P[HR] - P[KR])) * ca;
      pelvisH = HIP_H + Math.max(dL, dR, 0.06) + P[BOB] - a.feetLow;
      this._treadOf = a;
      G.solve(a.y, pelvisH, this._tread);
      const k = G.blend * G.blend * (3 - 2 * G.blend);
      pelvisH += (G.up - pelvisH) * k; over = G.dx * k; roll = G.roll * k; turn = G.turn * k;
      if (down) this._lowerRider(a, stage, over, pelvisH);
    } else {
      // The parent supports this rider. There is no floor under either foot.
      G.blend = 0; G.on = false;
    }
    // The back hangs on the hips as they stand, not on how they tilt and swing under it
    fCopy(fr, F_BASE, fr, F_ROOT);
    // On a slope the stance solver can lower the pelvis to fit a
    // planted ankle. Keep the same launch height during free flight.
    if (a.jumpSupport > 0) {
      if (!a.takeoff) a.takeoff = pelvisH;
      pelvisH = mix(pelvisH, a.takeoff, a.jumpSupport);
    } else a.takeoff = 0;
    fTrans(fr, F_BASE, over, pelvisH + a.spring, 0);
    if (G.held) G.doorSupport(fr, F_BASE);
    fCopy(fr, F_PELV, fr, F_BASE);
    fRotY(fr, F_PELV, turn);
    fRotZ(fr, F_PELV, roll);
    fWrite(fr, F_PELV, this._bodyArr[M_PELVIS], i * 16);
    G.legs(fr, F_PELV, P, HL, KL, HR, KR, HA, a.clearance, a.point);
    const exit = a.saleExit, retreat = exit ? a.time - exit.start : Infinity;
    // An interrupted customer bends away from the ledge while taking
    // cover. Leave the foot placements, turn and escape route untouched.
    const counter = a.panicStage && a.role === R_FAN && exit?.start >= 0 && !a.taken && !a.dodge && !a.own && !a.cast
      ? a.anchor?.booth : null;
    let recoil = 0, sideOn = 0, swing = 0;
    if (counter?.available()) {
      const dx = a.x - counter.customer[0], dz = a.z - counter.customer[2];
      const s = Math.sin(counter.yaw), c = Math.cos(counter.yaw);
      // Hold the outside shoulder back when escaping along the window.
      const d = Math.max(Math.abs(s * dx + c * dz), Math.abs(c * dx - s * dz) - (counter.truck ? 2.05 : 3.15));
      const angle = a.yaw - counter.yaw;
      recoil = (1 - smooth01((d - .16) / .58)) * smooth01(retreat / .095);
      P[SB] = mix(P[SB], .29 * Math.cos(angle), recoil);
      sideOn = Math.sin(angle);
      P[SR] = mix(P[SR], .28 * sideOn, recoil);
      P[SY] *= 1 - recoil;
      swing = smooth01((Math.hypot(dx, dz) - .30) / .55);
    }
    // torso
    fCopy(fr, F_TORSO, fr, F_BASE);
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
    if (a.tracking || (a.fixation && a.balance)) fRotZ(fr, F_HEAD, headBalance(fr, F_HEAD));
    fWrite(fr, F_HEAD, this._bodyArr[M_HEAD], i * 16);
    if (a.helmProp >= 0) zeroWrite(this._bodyArr[M_HAIR], i * 16);
    else if (a.capProp >= 0) {
      // Tuck the hair inside the cap
      fCopy(tmp, 0, fr, F_HEAD);
      fTrans(tmp, 0, 0, 0.02, 0);
      for (let k = 0; k < 9; k++) tmp[k] *= 0.86;
      fWrite(tmp, 0, this._bodyArr[M_HAIR], i * 16);
    } else fWrite(fr, F_HEAD, this._bodyArr[M_HAIR], i * 16);
    // The planted foot can shift the spine after the medical pose was solved.
    // A walking escort keeps both the simple rig and the detailed glove on the sleeve.
    if (a.taken === 2) {
      this.medical?.shot?.support?.(a, F_TORSO);
      this.medical?.supportHelmet?.(a, F_TORSO);
    }
    a.cupWrist.fill(0);
    if (a.kitGrip && a.own && !a.taken && !a.dodge) reachKit(a, a.kitGrip);
    // The arm can recoil on a warning. Keep only the wrist of a prop
    // still in hand. A released book or marker no longer drives a grip.
    if ((a.role === R_DRIVER || a.role === R_KID) && !a.taken && !a.dodge && !a.own && !a.cast &&
        (a.panicStage || this._vigs[a.vig]?.type !== V_AUTOGRAPH)) {
      const left = this._props[a.propL], right = this._props[a.propR], w = a.cupWrist;
      if (left?.kind === P_KIT && left.sub === T_BOOK && left.grasp[15]) {
        w[0] = left.grasp[16]; w[1] = left.grasp[17]; w[4] = 1;
      }
      if (right?.kind === P_KIT && (right.sub === T_BOOK || right.sub === T_PEN) && right.grasp[15]) {
        w[2] = right.grasp[16]; w[3] = right.grasp[17];
        w[4] |= 2 | (right.sub === T_BOOK ? 8 : 4);
        if (right.sub === T_BOOK) w[5] = 1;
      }
    }
    // The cup and palms follow the last frame of the torso and head.
    // Injury and evasion always take priority over carrying or reaching.
    if (!a.taken && !a.dodge && !a.panicStage && !a.own && !a.cast) {
      const booth = a.anchor?.booth;
      if (a.role === R_FAN && booth && !a.react) counterBuyer(a, F_TORSO, booth);
      if (a.sale) {
        if (a === a.sale.staff) a.sale.serve(a, F_TORSO);
        else a.sale.receive(a, F_TORSO, F_HEAD);
      } else {
        const left = this._props[a.propL], right = this._props[a.propR];
        if (left?.kind === P_TRAY) {
          if (retreat < RETURN_TRAY) {
            // The customer can recoil first. Let the empty hand clear the edge,
            // bring the tray back and then slide the palm underneath.
            trayPose(a, F_TORSO, left, exit.take * (1 - smooth01(retreat / .30)),
              exit.away * (1 - smooth01((retreat - .12) / .43)), this._stands[a.stand],
              exit.reach * (1 - smooth01((retreat - .30) / (RETURN_TRAY - .30))));
          } else trayPose(a, F_TORSO, left, 0, 0, this._stands[a.stand]);
        } else if (a.role === R_VENDOR && booth && !booth.truck && !a.react) {
          // Retrace the lift over the worktop before straightening the elbow.
          const up = retreat < RETURN_TRAY ? exit.reach - Math.max(0, retreat - .17) / (RETURN_TRAY - .17) : 0;
          counterReady(a, F_TORSO, booth, up);
        }
        if (left?.kind === P_CUP && left.sub !== NAPKIN) carryItem(a, F_TORSO, F_HEAD, left, 1, 0, 0);
        if (right?.kind === P_CUP && right.sub !== NAPKIN) carryItem(a, F_TORSO, F_HEAD, right, -1, a.sip, a.toss);
        else if (right?.kind === P_SNACK) {
          const v = this._vigs[a.vig];
          if (v?.type === V_SPILL && v.phase === 2) a.toss = 1 - smooth01(v.t / .43);
          carrySnack(a, F_TORSO, F_HEAD, right);
        }
        const scene = this._vigs[a.vig];
        if (a.role === R_SECURITY) {
          if (a.vergeTurn && right?.kind === P_BALL) cradleBall(this, a, right, 1);
          else if (scene?.type === V_BEACHBALL && scene.phase === 3 && a.act === A_PICKUP)
            cradleBall(this, a, this._props[scene.p[0]], smooth01((scene.t - .08) / .52));
        }
        if (scene?.type === V_AUTOGRAPH) holdProgramme(a, scene);
        if (scene?.response && scene.phase >= 2 && a.role === R_FAN) reactionPose(scene, a);
        if (scene?.type === V_PIT_HIGHFIVE && scene.phase === 1 && a.act === A_HIGHFIVE && !a.react)
          meetPalms(a, this._A(scene, scene.a[0] === a.i ? 1 : 0), scene.t, scene.f[5]);
        else if (scene?.type === V_CELEBRATE && scene.k === 2 && a.act === A_HIGHFIVE && !a.react) {
          // A passing car may have interrupted only one of them.
          const other = this._A(scene, scene.a[0] === a.i ? 1 : 0);
          if (other && !other.react && a.f_hf === other.f_hf && scene.f[1] < a.f_hf)
            meetPalms(a, other, scene.total - a.f_hf - .22, 0, true, scene.a[0] === a.i);
        }
      }
    }
    if (a.camera) frameCamera(a, this._palm.array);
    if (retreat < .28 && !a.taken && !a.own && !a.cast && !a.sale) leaveSale(a, exit, 1 - smooth01(retreat / .28));
    if (recoil) {
      // When leaving sideways only the arm next to the shelf stays tucked.
      const left = recoil * (1 - swing * smooth01(-sideOn)), right = recoil * (1 - swing * smooth01(sideOn));
      P[LR] = mix(P[LR], -.55, left); P[LA] = mix(P[LA], .07 - .16 * Math.max(0, sideOn), left);
      P[LE] = mix(P[LE], .72, left); P[LT] = mix(P[LT], .15, left);
      // Fold the reaching hand beside the cheek before the body drops.
      const high = exit.reach;
      // Keep a raised elbow above the steel lip until it has moved back.
      const lift = counter.truck ? smooth01((exit.arms[4] - 1.05) / .35) *
        smooth01(retreat / .056) * (1 - smooth01((retreat - .045) / .12)) : 0;
      P[RR] = mix(P[RR], mix(-.55, .42, high), right) + .54 * lift; P[RA] = mix(P[RA], .12 + .23 * Math.min(0, sideOn), right);
      P[RE] = mix(P[RE], mix(.72, 2.48, high), right) - .08 * lift; P[RT] = mix(P[RT], .35, right);
    }
    if (a.releasePalm && a.releasePalm[0] > a.time && !(a.cupWrist[4] & 2) &&
        !a.taken && !a.own && !a.cast) withdrawPalm(a);
    // arms (L = +X side, R = -X side)
    for (let side = 0; side < 2; side++) {
      const sg = side === 0 ? 1 : -1;
      if (a.cupWrist[2 * side] || a.cupWrist[2 * side + 1]) {
        // A bend in the plane of a cup uses a different axis from a wave.
        const palm = (a.mi * 2 + side) * 4;
        this._palm.array[palm] = -sg * a.cupWrist[2 * side];
        // The simple hand mirrors its bend and has a thinner shutter pad.
        const bend = !side ? a.cupWrist[1] : a.camera ? -a.cupWrist[3] - .12 :
          (a.cupWrist[4] & 12) ? -a.cupWrist[3] : a.cupWrist[3];
        this._palm.array[palm + 1] = (a.cupWrist[4] & (1 << side) ? 0 : 4) + bend;
        if (side && a.cupWrist[5] && a.releasePalm && a.releasePalm === a.pairPalm) {
          this._palm.array[palm + 1] = -bend;
          this._palm.array[palm + 2] = -2 - a.cupWrist[5];
        }
      }
      if (side && a.role === R_SECURITY && a.vig >= 0 && !a.taken && !a.dodge && !a.panicStage) {
        const v = this._vigs[a.vig];
        if (v.type === V_SECURITY_RUN && v.a[1] === a.i) {
          const fan = this._A(v, 0);
          if (fan && !fan.zeroed && !fan.dodge && !fan.panicStage && !fan.taken) {
            holdSleeve(a, F_TORSO, this._bodyArr[M_UARM], fan.mi * 32, v.f[0], this._palm.array,
                nearStage.current?.closeBody?.(fan.mi), nearStage.current?.closeBody?.(a.mi));
          }
        }
      }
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
    const exchange = a.busy && discPlay(this, a);
    if (exchange) discGrip(a, exchange, this._palm.array);
    if (a.role === R_SECURITY && a.cupWrist[4] === 3 && (a.vergeTurn || a.act === A_PICKUP)) {
      const palm = this._palm.array, j = a.mi * 8;
      const w = a.vergeTurn ? 1 : smooth01((a.actT - .08) / .52);
      // The simple hands mirror the bend. The detailed fingertips have
      // different lengths and need a few degrees of extra wrist pitch.
      palm[j] = mix(a.leftHand[0], palm[j], w); palm[j + 4] = mix(a.rightHand[0], palm[j + 4], w);
      palm[j + 1] = mix(a.leftHand[1], a.cupWrist[1] - .281, w);
      palm[j + 5] = mix(a.rightHand[1], -a.cupWrist[3] - .281, w);
      const b = a.skinBody;
      const pad = (b === 3 ? -.114 : b === 4 ? -.05 : b === 5 ? -.02 : b === 6 ? -.06 : -.03) + .15 * a.skinGirth;
      a.cupWrist[1] += pad * w; a.cupWrist[3] -= pad * w;
    }
    // Let go with both hands before swinging into cover. The rendered
    // cuffs have more roll than the generic grip feeding the hand springs.
    const release = a.role === R_PARENT && a.ridePose?.release >= 0 && !a.own && !a.moving &&
      !a.dodge && !a.taken && !a.cupWrist[4] ? 1 - smooth01((a.time - a.ridePose.release) / .14) : 0;
    if (release || a.ride && a.act === A_CARRY_KID && !a.panicStage && !a.dodge && !a.taken) {
      // Detailed wrists use signed angles. The simple palms mirror them
      // in the shader, including their bend in the plane of the fingers.
      const w = a.cupWrist, p = this._palm.array, j = a.mi * 8, b = a.skinBody;
      const { roll, bend } = a.ridePose, grip = release || 1;
      for (let k = j; k <= j + 4; k += 4) {
        p[k] = mix(p[k], -roll, grip);
        p[k + 1] = mix(p[k + 1], bend, grip);
      }
      // The heavy build has longer palms. Fit the other cuffs with a
      // few degrees of forearm roll, keeping the grip centre in place.
      w[0] = (roll + (b === 3 ? -.22 : b === 1 ? .11 : b === 0 ? -.055 : b === 5 ? .05 : 0)) * grip;
      w[1] = (bend + (b === 3 ? -.11 : b === 0 || b === 1 ? .05 : 0)) * grip;
      w[2] = -w[0]; w[3] = -w[1]; w[4] = 3;
    }
    // legs
    const leg = host?.ride || down ? this._riderLegs(G.leg, down, stage) : G.leg;
    for (let side = 0; side < 2; side++) {
      const sg = side === 0 ? 1 : -1, q = side * 6, foot = side ? F_FOOTR : F_FOOTL;
      fCopy(tmp, 0, fr, F_PELV);
      fTrans(tmp, 0, sg * HIP_X, -HIP_H, 0);
      fRotY(tmp, 0, leg[q]);
      fRotZ(tmp, 0, sg * leg[q + 1]);
      fRotX(tmp, 0, -leg[q + 2]);
      fWrite(tmp, 0, this._bodyArr[M_THIGH], (i * 2 + side) * 16);
      fTrans(tmp, 0, 0, -THIGH, 0);
      fRotX(tmp, 0, leg[q + 3]);
      fWrite(tmp, 0, this._bodyArr[M_SHIN], (i * 2 + side) * 16);
      fTrans(tmp, 0, 0, -0.36, 0);
      fRotX(tmp, 0, leg[q + 4] * leg[12]);
      fRotZ(tmp, 0, leg[q + 5]);
      settle(tmp, 0, leg, side);
      fCopy(fr, foot, tmp, 0);
      anklePose(this._bodyArr[M_SHIN], i * 2 + side, tmp, this._ankle.array, this._ankleBasis, this._ankleTurn);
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
          if (a.zeroed || (a.fig >= 0 && p.gi === a.helmProp)) { if (!p.zeroed) { zeroWrite(arr, i * 16); p.zeroed = true; } continue; }
          if (p.kind === P_CUP && p.sub === NAPKIN) {
            paperInHand(p, a, p.attach === AT_HAND_L ? 1 : -1, this._vigs[a.vig]?.response, this._tmp);
            fWrite(this._tmp, 0, arr, i * 16);
            p.zeroed = false;
            continue;
          }
          if (p.kind === P_SNACK && p.link >= 0) {
            const holder = this._props[p.link];
            if (holder.owner !== p.owner || !holder.active) { this._freeProp(p); continue; }
            rideSnack(p, holder, p.gait, a.toss);
          }
          if (p.kind === P_BALL && a.vergeTurn && !p.zeroed && dt > 0) {
            // Take the release velocity from the last two visible grips.
            const o = i * 16;
            p.vx = (p.x - arr[o + 12]) / dt;
            p.vy = (p.y - arr[o + 13]) / dt;
            p.vz = (p.z - arr[o + 14]) / dt;
          }
          if (p.attach === AT_HEEL) this._heel(p, a, dt, arr, i * 16);
          else this._writeAttached(p, a, arr, i * 16);
          p.zeroed = false;
          continue;
        }
        // free props
        p.t += dt;
        if (p.restOn && !p.restOn.available()) {
          p.restOn = null;
          p.sim = 2; p.t = 0;
          p.vx = p.vy = p.vz = 0;
        }
        if (p.sim === CAB_BAG) { this._cabBag(p, arr, i * 16); continue; }
        if (p.sim === ROADSIDE) {
          this._writePlaced(p, arr, i * 16);
          p.zeroed = false;
          continue;
        }
        if (p.sim === 9) continue; // casualties.js lays it where it belongs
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
        } else if (p.sim === 4) {
          if (p.t >= 0.26) { this._freeProp(p); continue; }
          p.scale = smooth01(p.t / 0.14) * (1 - smooth01((p.t - 0.21) / 0.05));
          p.x += p.vx * dt; p.y += (p.vy - g * dt * 0.5) * dt; p.z += p.vz * dt;
          p.vy -= g * dt;
        } else if (p.sim === LOOSE_BALL && p.kind === P_BALL) {
          // A cosmetic bounce on the grass. Never put the ball in the
          // collision or response systems, or keep a link to its carrier.
          if (p.t >= 4.5) { this._freeProp(p); continue; }
          p.scale = smooth01((4.5 - p.t) / .75);
          const drag = 2.5, decay = Math.exp(-drag * dt);
          const dx = p.vx * (1 - decay) / drag, dz = p.vz * (1 - decay) / drag;
          p.x += dx; p.z += dz; p.vx *= decay; p.vz *= decay;
          p.gait += Math.hypot(dx, dz) / BALL_RADIUS;
          p.floorY = this._ground(p.x, p.z, p.floorY);
          const floor = p.floorY + BALL_RADIUS * p.scale;
          if (p.still) p.y = floor;
          else {
            p.y += (p.vy - .5 * g * dt) * dt;
            p.vy -= g * dt;
            if (p.y <= floor) {
              p.y = floor;
              p.vy = p.vy < -.7 ? -.44 * p.vy : 0;
              if (!p.vy) p.still = 1;
            }
          }
          // Roll about the axis across its path. Adding the two Euler
          // rates would spin the stripes faster on diagonal releases.
          const tmp = this._tmp, yaw = Math.atan2(p.vx, p.vz);
          fInit(tmp, 0, p.scale, p.x, p.y, p.z);
          fRotY(tmp, 0, yaw); fRotX(tmp, 0, p.gait); fRotY(tmp, 0, -yaw);
          fRotX(tmp, 0, p.rx); fRotY(tmp, 0, p.ry); fRotZ(tmp, 0, p.rz);
          fWrite(tmp, 0, arr, i * 16);
          p.zeroed = false;
          continue;
        } else if (p.sim === 2 && p.kind === P_SNACK) {
          if (!fallSnack(p, dt, this._stands[p.stand])) { this._freeProp(p); continue; }
        } else if (p.sim === 2 && p.placed && p.kind === P_CUP && p.sub !== NAPKIN) {
          spilledItem(p, dt, this._stands[p.stand]);
        } else if (p.sim === 2) {
          // Other loose objects bounce once and come to rest.
          if (p.y > p.floorY + 0.005 || p.vy > 0) {
            p.vy -= g * dt;
            p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
            p.rx += p.wx * dt; p.rz += p.wz * dt;
            if (p.y < p.floorY) { p.y = p.floorY; p.vy = Math.abs(p.vy) > 1.2 ? -p.vy * 0.25 : 0; p.vx *= 0.4; p.vz *= 0.4; p.wx *= 0.3; p.wz *= 0.3; p.rx = p.kind === P_CUP ? Math.PI * 0.5 : 0; p.rz = 0; }
          } else if (p.t > 4.5) { this._freeProp(p); continue; }
        } else if (p.kind === P_GROUND && p.sub !== G_BLANKET && p.sub !== G_DOG && p.sub !== G_DOG_SIT && this._struck(p)) {
          // Knocked away by a car
        } else if (p.sim === 3) {
          if (p.t > 2 && !this._inView(p.x, p.y, p.z, 130)) { this._freeProp(p); continue; }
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

  /** A cool box or a radio in the path of a car flies. */
  _struck(p) {
    for (let k = 0; k < MAX_CARS; k++) {
      const c = this._cars[k];
      if (!c.on || c.speed < 3) continue;
      const dx = p.x - c.x, dz = p.z - c.z;
      if (dx * dx + dz * dz > 6.5 || Math.abs(p.y - c.y) > 1.6) continue;
      this._releaseProp(p.gi, 2, c.vx * 0.55 + dx * 1.5, 2 + c.speed * 0.09, c.vz * 0.55 + dz * 1.5);
      p.floorY = this._ground(p.x + c.vx * 0.3, p.z + c.vz * 0.3, p.y) + 0.1;
      p.wx = 5; p.wz = 7;
      return true;
    }
    return false;
  }

  /** Lay something on the ground: heading, then the tilt of the slope along and across it. */
  _lay(p, yaw) {
    const s = Math.sin(yaw), c = Math.cos(yaw), d = 0.55, y = this._ground(p.x, p.z, p.y);
    const front = this._ground(p.x + s * d, p.z + c * d, y), back = this._ground(p.x - s * d, p.z - c * d, y);
    const right = this._ground(p.x + c * d, p.z - s * d, y), left = this._ground(p.x - c * d, p.z + s * d, y);
    this._euler.set(-Math.atan2(front - back, 2 * d), yaw, Math.atan2(right - left, 2 * d), "YXZ");
    this._m4.makeRotationFromEuler(this._euler);
    this._euler.setFromRotationMatrix(this._m4, "XYZ");
    p.rx = this._euler.x; p.ry = this._euler.y; p.rz = this._euler.z;
    p.y = Math.max(y, (front + back) * 0.5, (left + right) * 0.5); // over a hump, not through it
  }

  /** A dog follows beside its owner, trots to catch up and sits down when they have stood for a while. */
  _heel(p, a, dt, arr, o) {
    const s = Math.sin(a.yaw), c = Math.cos(a.yaw), side = a.seed < 0.5 ? 0.58 : -0.58;
    this._dogTo(p, a.x + c * side + s * 0.12, a.z - s * side + c * 0.12, a.moving || a.panicStage || a.dodge ? 9 : 2.2, a.yaw + side * 0.4, dt);
    this._writeFree(p, arr, o);
  }

  _dogTo(p, x, z, vmax, yaw, dt) {
    let dx = x - p.x, dz = z - p.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > 9) { p.x = x; p.z = z; p.wy = yaw; dx = dz = 0; }
    const v = d > 9 ? 0 : Math.min(vmax, d > 0.07 ? d * 3.2 : 0), run = v > 2.8;
    if (v > 0.12) {
      p.x += dx / d * v * dt; p.z += dz / d * v * dt;
      p.still = 0;
      yaw = Math.atan2(dx, dz);
    } else p.still += dt;
    p.gait += dt * (v > 0.12 ? 3 + v * (run ? 3.4 : 5.5) : 5);
    p.wy = wrapPi(p.wy + wrapPi(yaw - p.wy) * (1 - Math.exp(-7 * dt)));
    p.sub = p.still > 1.6 ? G_DOG_SIT : G_DOG;
    p.y = this._ground(p.x, p.z, p.y);
    this._lay(p, p.wy);
    // legs, tail and head: phase, swing, where it looks
    const look = this._hasCar && this._carDist2(p.x, p.z) < 60 * 60 ? clamp(wrapPi(Math.atan2(this._ncPos.x - p.x, this._ncPos.z - p.z) - p.wy), -1, 1) : 0.35 * Math.sin(p.gait * 0.13);
    p.floorY += (look - p.floorY) * (1 - Math.exp(-5 * dt)); // the head's own angle, smoothed
    this._setKit(p, p.gait, v > 0.12 ? (run ? 0.75 : 0.45) : 0, p.floorY);
  }

  _writeFree(p, arr, o) {
    if (p.placed) { this._writePlaced(p, arr, o); return; }
    // Spin about the tilted disc normal to keep the rim level at handoff.
    if (p.kind === P_KIT && p.sub === T_FRISBEE) {
      const f = this._tmp;
      fInit(f, 0, p.scale, p.x, p.y, p.z);
      fRotX(f, 0, p.rx); fRotZ(f, 0, p.rz); fRotY(f, 0, p.ry);
      fWrite(f, 0, arr, o);
      return;
    }
    this._euler.set(p.rx, p.ry, p.rz);
    this._m4.makeRotationFromEuler(this._euler);
    const e = this._m4.elements, s = p.scale;
    arr[o] = e[0] * s; arr[o + 1] = e[1] * s; arr[o + 2] = e[2] * s; arr[o + 3] = 0;
    arr[o + 4] = e[4] * s; arr[o + 5] = e[5] * s; arr[o + 6] = e[6] * s; arr[o + 7] = 0;
    arr[o + 8] = e[8] * s; arr[o + 9] = e[9] * s; arr[o + 10] = e[10] * s; arr[o + 11] = 0;
    arr[o + 12] = p.x; arr[o + 13] = p.y; arr[o + 14] = p.z; arr[o + 15] = 1;
  }

  _writePlaced(p, arr, o) {
    const tmp = this._tmp;
    fInit(tmp, 0, 1, p.x, p.y, p.z);
    fRotY(tmp, 0, p.ry);
    fRotX(tmp, 0, p.rx);
    fWrite(tmp, 0, arr, o);
  }

  _writeAttached(p, a, arr, o) {
    if (p.placed) { this._writePlaced(p, arr, o); return; }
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
      case P_PHONE:
        if (src === F_HANDR && !a.taken && p.portrait) {
          framePhone(a, this._palm.array, tmp);
          p.x = tmp[9]; p.y = tmp[10]; p.z = tmp[11];
          fWrite(tmp, 0, arr, o);
          return;
        }
        rotSrc = F_HEAD; oy = -0.03; oz = 0.03; break;
      case P_EXT: upright = true; oy = -0.02; break;
      case P_CAP: oy = 0.206; oz = -0.004; break;
      case P_CAMERA:
        if (a.camera === p) { fWrite(p.lens.frame, 0, arr, o); return; }
        if (p.attach === AT_HEAD) { oy = 0.19; oz = 0.155; }
        else { oy = 0.3; oz = 0.2; rotSrc = F_ROOT; }
        break;
      case P_TRAY: oy = 1.08; oz = 0.36; break;
      case P_LAPTOP: oy = 1.02; oz = 0.3; break;
      case P_TYRE: oy = p.y0 || 0.14; oz = 0.85; break;
      case P_BALL:
        if (a.vergeTurn && !a.dodge && !a.panicStage && !a.taken) {
          // Keep the last stripe orientation and turn it with the hands.
          fInit(tmp, 0, 1, p.x, p.y, p.z);
          const start = Math.atan2(a.tx - a.sx, a.tz - a.sz) - a.vergeTurn;
          fRotY(tmp, 0, a.yaw - start + a.fin[SY] * smooth01(a.routeD / (.4 * a.speed)));
          fRotX(tmp, 0, p.rx); fRotY(tmp, 0, p.ry); fRotZ(tmp, 0, p.rz);
          fWrite(tmp, 0, arr, o);
          return;
        }
        oy = -0.06; oz = 0.12; upright = true; break;
      case P_FLAG: oy = -0.03; this._setKit(p, a.time * 5.5, a.act === A_FLAG ? 1 : 0.12, 0); break;
      case P_KIT:
        if (p.attach === AT_BOTH) { this._writeBoth(p, a, arr, o); return; }
        if (p.sub === T_SCREEN) oz = SCREEN.stride;
        else if (p.sub === T_CLOTH) { oy = 1.60; oz = 0.40; }
        else if (p.sub === T_BAG) { upright = true; oy = -0.03; }
        else if (p.sub === T_PEN) {
          fCopy(tmp, 0, fr, F_HANDR);
          if (a.cupWrist[4] & 4) {
            p.grasp[15] = 1; p.grasp[16] = a.cupWrist[2]; p.grasp[17] = a.cupWrist[3];
          }
          penFrame(a, tmp);
          fWrite(tmp, 0, arr, o);
          p.x = tmp[9]; p.y = tmp[10]; p.z = tmp[11];
          return;
        }
        else if (p.sub === T_BOOK) {
          const v = this._vigs[a.vig];
          fWrite(fr, src, this._m4.elements, 0);
          if (v?.type === V_AUTOGRAPH && v.active && !a.dodge && !a.panicStage && !a.taken) {
            const e = v.signing;
            fWrite(e.page, 0, arr, o);
            if (a.i === v.a[1]) arr[o + 13] += bookLift(a, e);
            this._setKit(p, e.ink, 0, 0);
            // Keep the book in this hand if a warning interrupts the pass.
            this._m4.invert().multiply(this._grip.fromArray(arr, o)).toArray(p.grasp);
            const k = a.i === v.a[1] ? 2 : 0;
            p.grasp[16] = a.cupWrist[k]; p.grasp[17] = a.cupWrist[k + 1];
          } else if (p.grasp[15]) this._m4.multiply(this._grip.fromArray(p.grasp)).toArray(arr, o);
          else { oy = -.05; oz = .03; break; }
          p.x = arr[o + 12]; p.y = arr[o + 13]; p.z = arr[o + 14];
          return;
        }
        else if (p.sub === T_FRISBEE) {
          // The hand holds the near-right rim of a full-size disc.
          // Its diameter is independent of the holder's height.
          const sn = Math.sin(a.yaw), cs = Math.cos(a.yaw);
          const x = discSide(a.scale), z = discBack(a.scale);
          p.x = fr[F_HANDR + 9] + cs * x + sn * z;
          p.y = fr[F_HANDR + 10] + .049 * fr[F_HANDR + 4] + discPad(a.scale);
          p.z = fr[F_HANDR + 11] - sn * x + cs * z;
          p.rx = p.rz = 0;
          this._writeFree(p, arr, o);
          return;
        }
        else if (p.sub === T_LEASH) { this._writeLeash(p, a, arr, o); return; }
        break;
      case P_GROUND:
        if (p.sub !== G_SUNHAT) break;
        if (a.act === A_LIE && a.actT > 0.8) { // over the face
          fCopy(tmp, 12, fr, F_HEAD); fTrans(tmp, 12, 0, 0.115, 0.125); fRotX(tmp, 12, Math.PI * 0.5 - 0.12);
          fWrite(tmp, 12, arr, o);
          return;
        }
        oy = 0.225; oz = -0.004;
        break;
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
      let yaw = a.yaw;
      if (p.kind === P_KIT && p.sub === T_BAG) {
        yaw += .16 * a.fin[SY];
        yaw += p.grasp[0] + p.grasp[2] * wrapPi(p.grasp[1] - yaw);
        // Keep the same face out while the knees straighten. Only
        // then settle the weight beside the thigh as the medic turns.
        const since = this._time - p.pickedUp;
        if (since < 1.24) yaw = p.ry + smooth01((since - .18) / 1.06) * wrapPi(yaw - p.ry);
        else if (a.kitGrip && a.own) yaw += a.kitGrip.weight * wrapPi(a.kitGrip.yaw - yaw);
      }
      fRotY(tmp, 12, yaw);
      fRotX(tmp, 12, sz);
      fRotZ(tmp, 12, sx);
      fWrite(tmp, 12, arr, o);
      return;
    }
    const rs = rotSrc >= 0 ? rotSrc : src;
    const ps = p.kind === P_CAP || p.kind === P_HELMET || p.sub === G_SUNHAT && p.kind === P_GROUND ? 1 : inv; // hats come in the wearer's size, everything else is life-size
    for (let k = 0; k < 9; k++) tmp[12 + k] = fr[rs + k] * ps;
    tmp[21] = px; tmp[22] = py; tmp[23] = pz;
    fWrite(tmp, 12, arr, o);
  }

  /** From the hand to the dog's collar. */
  _writeLeash(p, a, arr, o) {
    const d = this._props[p.link];
    if (!d || !d.active || d.owner !== a.i) { this._freeProp(p); return; }
    const src = p.attach === AT_HAND_L ? F_HANDL : F_HANDR;
    const x = a.fr[src + 9], y = a.fr[src + 10], z = a.fr[src + 11], sit = d.sub === G_DOG_SIT, r = sit ? 0.12 : 0.25;
    const ux = d.x + Math.sin(d.wy) * r - x, uy = d.y + 0.54 - y, uz = d.z + Math.cos(d.wy) * r - z;
    const sl = Math.sqrt(ux * ux + uz * uz) || 1;
    arr[o] = -uz / sl; arr[o + 1] = 0; arr[o + 2] = ux / sl; arr[o + 3] = 0;
    arr[o + 4] = ux; arr[o + 5] = uy; arr[o + 6] = uz; arr[o + 7] = 0;
    const l = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
    arr[o + 8] = -(uy * ux) / (sl * l); arr[o + 9] = sl / l; arr[o + 10] = -(uy * uz) / (sl * l); arr[o + 11] = 0;
    arr[o + 12] = x; arr[o + 13] = y; arr[o + 14] = z; arr[o + 15] = 1;
  }

  /** Tools held in both hands: a broom lies along the line through them, the rest sit between them. */
  _writeBoth(p, a, arr, o) {
    const fr = a.fr, tmp = this._tmp;
    const rx = fr[F_HANDR + 9], ry = fr[F_HANDR + 10], rz = fr[F_HANDR + 11];
    const lx = fr[F_HANDL + 9], ly = fr[F_HANDL + 10], lz = fr[F_HANDL + 11];
    if (p.sub === T_BROOM) {
      let ux = lx - rx, uy = ly - ry, uz = lz - rz;
      const l = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
      ux /= l; uy /= l; uz /= l;
      // x axis level, so the head lies flat whichever way the handle leans
      let sx = -uz, sz = ux;
      const sl = Math.sqrt(sx * sx + sz * sz) || 1;
      sx /= sl; sz /= sl;
      tmp[12] = sx; tmp[13] = 0; tmp[14] = sz;
      tmp[15] = ux; tmp[16] = uy; tmp[17] = uz;
      tmp[18] = -sz * uy; tmp[19] = sz * ux - sx * uz; tmp[20] = sx * uy;
      // Slide the handle through the hands until the bristles meet the floor
      const down = uy > 0.2 ? clamp((ry - a.y) / uy - 1.03, -0.45, 0.6) : 0;
      tmp[21] = rx - ux * down; tmp[22] = ry - uy * down; tmp[23] = rz - uz * down;
    } else {
      const src = p.sub === T_SACK ? F_ROOT : F_TORSO, inv = 1 / a.scale;
      for (let k = 0; k < 9; k++) tmp[12 + k] = fr[src + k] * inv;
      tmp[21] = (lx + rx) * 0.5; tmp[22] = (ly + ry) * 0.5; tmp[23] = (lz + rz) * 0.5;
      if (p.sub === T_MAP) { fTrans(tmp, 12, 0, 0.06, 0.03); fRotX(tmp, 12, -0.75); }
      else if (p.sub === T_CUTTER) {
        if (!(a.taken === 2 && this.medical?.shot?.cutter?.(a, tmp, 12))) fTrans(tmp, 12, 0, 0, 0.08);
      }
      else fTrans(tmp, 12, 0, 0, 0.1);
    }
    p.x = tmp[21]; p.y = tmp[22]; p.z = tmp[23];
    fWrite(tmp, 12, arr, o);
  }

  // ================================================================ output
  /** 'low' | 'medium' | 'high': how far away the actors are still drawn. Whoever another module borrowed is always drawn. */
  setDetail(level) { this._reach = level === "low" ? 110 : level === "medium" ? 150 : 185; }

  /** Tight instance counts; meshes with nobody on screen cost no draw call. `all` ignores the camera (paused photo mode). */
  _finalizeMeshes(all = false) {
    const close = nearStage.current?.adopt(this); // whoever people-near.js draws
    let maxA = -1;
    for (let i = 0; i < MAX_ACTORS; i++) {
      const a = this._actors[i];
      if (!close?.[a.mi]) a.skinBody = -1;
      if (a.active && a.fig < 0 && a.mi > maxA && (all || a.onScreen) && !close?.[a.mi]) maxA = a.mi;
    }
    const plain = this.figures ? this._things(all) : true;
    this.figures?.finish();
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
      if (k === P_EXT && !plain) maxP = -1;
      const mesh = this._propMesh[k];
      mesh.count = maxP + 1;
      mesh.visible = maxP >= 0;
      if (maxP >= 0) draws++;
    }
    this._stats.drawCalls = draws;
  }

  _pushReaction() {
    const r = this._reaction;
    for (const f of r.flights) if (f.lead && (f.age = this._time - f.at) > f.lead + .82) f.lead = 0;
    r.shock = this._shock;
    let intensity = this._panic, radius = this._panicR;
    if (this._fightPanic > intensity && this._fightPanic > 0.02) {
      intensity = this._fightPanic;
      radius = 3.6;
      r.panicPos.copy(this._fightPos);
    } else r.panicPos.copy(this._panicPos);
    r.panicRadius = radius;
    r.panicIntensity = intensity;
    r.glad = this.joy; r.gladRadius = GLAD_R; r.gladX = this._clapX; r.gladZ = this._clapZ;
    r.mourn = this._mourn; r.mournRadius = this._mournR; r.mournPos = this._mournAt;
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
    let nc = 0;
    for (let i = MAX_CROWD; i < CARE0; i++) if (this._actors[i].active && this._actors[i].cast) nc++;
    st.castActors = nc;
    st.shock = this._shock;
    st.panic = Math.max(this._panic, this._fightPanic);
    st.wavePhase = this._wavePhase;
    st.waveActive = this._waveActive;
    st.subdued = this._subdued;
  }
}

export const CROWD_LIFE_LIMITS = Object.freeze({
  maxActors: CARE0,
  careActors: MAX_CARE, // on top of them, while somebody is hurt
  maxVignettes: MAX_VIG,
  maxAmbientVignettes: MAX_AMBIENT_VIG,
  crowdActors: MAX_CROWD,
  rescueActors: MAX_RESCUE,
  campActors: MAX_CAMP,
  bodyMeshes: NBODY,
  propMeshes: NPROP,
  vignettes: V_NAMES.slice(),
  castRoles: Object.keys(CAST_ROLE),
  acts: CAST_ACT,
  castActs: Object.keys(CAST_ACT),
  castProps: Object.keys(CAST_PROP),
  poseChannels: Object.freeze(["SB", "SR", "SY", "HP", "HY", "LR", "LA", "LE", "RR", "RA", "RE", "HL", "KL", "HR", "KR", "BOB", "RP", "HA", "LT", "RT"]),
});
