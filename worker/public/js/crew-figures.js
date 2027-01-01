// The rescue crews as people: eight bodies on the skeleton that crowd-life.js moves.
//
//   const crew = new CrewFigures({ THREE, applyWorldAtmosphere });   scene.add(crew.mesh)
//   crew.load()                    fetch the bodies once the start has its own files, and again until it works; until then nothing is drawn
//   crew.wear(a, look) -> row      somebody gets a body, -1 while there is none
//   crew.pose(row, a, hands)       once a frame, from the same root, angles and lengths as the simple figure
//   crew.drop(row, keep)           not drawn now (keep) or not needed any more
//   crew.thing(THING.BAG, m, o)    what they carry, every frame anew: matrix of 16 numbers from o on; false when there is no room
//   crew.radio(row)                a radio in the left hand of somebody who has been posed
//   crew.finish()                  after the last pose of the frame
//
// One draw for everybody and everything. Each vertex fetches its bones from a texture with one row per person; which step of detail
// is drawn follows from the size on the screen, for every camera and shadow map on its own.
import { fetchPacked } from "./packed.js";
import { get, sized, startFirst } from "./loader.js";
import { settle } from "./gait.js";
import { headBalance } from "./crew-space.js";
import { BEATS, BEATS_GLSL } from "./rescue-lights.js";

const CAP = 72, HELD = 20, ROWS = CAP + HELD;           // rows for people, then for what they hold
const WIDE = 128, NB = 31, LOOK = 96;                   // texels per row, bones, first texel of the looks
const FILES = "/models/crew";
const STEPS = 3, BODIES = 8, LAYERS = 11;               // one picture for each body, two for the smaller steps of all, one for the things
const FACES = LAYERS;                                   // one more picture without relief: sixteen faces, two for each head
const PATIENT = { pauses: [1000, 3000] }, AGAIN = 20000; // a missing file is asked for three times, then everything that is missing every 20 s
const THINGS = 5, FINE = 2;                             // extinguisher, bag, cutter, stretcher, radio; their steps of detail
export const THING = Object.freeze({ EXTINGUISHER: 0, BAG: 1, CUTTER: 2, STRETCHER: 3, RADIO: 4 });
const MAN = 0, WOMAN = 1, MEDIC = 2, FIRE = 3, RECOVERY = 4, OLDER = 5, DOCTOR = 6, FIRE_B = 7;
const NEAR = 118, MID = 34;                             // pixels per metre from which the finest and the middle step are drawn
const NEAR_FEW = 76, FEW = 3;                           // the few that are closest get the finest step earlier
const HELD_NEAR = 90;                                   // the same for things
const BLEND = 0.9;                                      // so much smaller again before the coarser step returns
// lengths of the skeleton, as in crowd-life.js
const HIP_H = 0.05, HIP_X = 0.09, THIGH = 0.40, WAIST = 0.06, NECK = 0.48, SH_X = 0.19, SH_Y = 0.42, UARM = 0.28, WRIST = 0.235, ANKLE = 0.36, SOLE = 0.09;
const SB = 0, SR = 1, SY = 2, HP = 3, HY = 4, LR = 5, LA = 6, LE = 7, RR = 8, RA = 9, RE = 10, HL = 11, KL = 12, HR = 13, KR = 14, HA = 17, LT = 18, RT = 19;
const B_ARM = 5, B_LEG = 13, SIDE = 13;                 // first bone of the left arm and leg; the right side follows after 13
const ARM_OUT = 0.55, LEG_OUT = 0.09;                   // how the bodies stand in the file

/** Turn, bend and fingers of a hand: [palm down, bent back, knuckles, finger ends, thumb]. */
export const HANDS = Object.freeze({
  LOOSE: [0.15, 0.05, 0.16, 0.22, 0], GRIP: [0, 0, 1.05, 1.25, 0.55], FLAT: [1.4, 1.15, -0.12, -0.2, -0.1], PRESS: [1.35, 0.55, 0.12, 0.2, 0.1], PALM: [1.4, 0.15, 0.04, 0.08, 0.05],
  RADIO: [-0.57, 0.39, 0.80, 1.05, 0.5], OPEN: [0, 0.1, -0.1, -0.15, -0.15], WORK: [0.8, 0.25, 0.45, 0.6, 0.35], FIST: [0, 0, 1.35, 1.5, 0.75], THUMB: [0, 0, 1.4, 1.5, -0.35], TUCK: [0.35, 0, 0.3, 0.35, 0.1],
  UPRIGHT: [0.12, 0.20, 0.96, 1.21, 0.94],
});
const HAND_LIST = Object.values(HANDS);

// The three marshal gloves have different distances from the base of
// the thumb to the knuckles. Wrap the fingers behind the narrow wheel
// handles while the opposing thumb stays on the button side.
export function wheelGrip(body, lift, out) {
  const broad = body === OLDER, slim = body === WOMAN;
  out[0] = -0.22 - (broad ? 0.18 : 0.42) * lift;
  out[1] = (slim ? 0.14 : broad ? -0.02 : 0.06) - (broad ? 0.15 : 0.08) * lift;
  out[2] = broad ? 0.58 - 0.14 * lift : 0.50 + 0.58 * lift;
  out[3] = slim ? 0.74 - 0.24 * lift : broad ? 1 + 0.60 * lift : 1;
  out[4] = broad ? 1.20 - 0.65 * lift : 1.40 - 0.30 * lift;
}

// middle of the eyes (x, y), half width and half height of the opening, in the standing body; how light and wide the face may vary
const EYES = [[0.0317, 1.5950, 0.0140, 0.0058], [0.0295, 1.5985, 0.0145, 0.0068], [0.0328, 1.5867, 0.0145, 0.0062], [0.0303, 1.5922, 0.0140, 0.0062], [0.0320, 1.5813, 0.0140, 0.0058],
  [0.0320, 1.5887, 0.0140, 0.0058], [0.0310, 1.5877, 0.0145, 0.0060], [0.0315, 1.5873, 0.0140, 0.0060]];
const EYE_MID = [-0.0017, -0.0002, -0.0012, -0.0003, -0.0020, 0, 0, -0.0012], MOUTH = 0.0655; // the mouth so far below the eyes
// faces: body * 2 + 0 or 1. Where one lies in front of the head (scale x, scale y, start y), and the skin of neck and ears that goes with it
const FACE_AT = [[5.8076, 5.7875, -8.4984], [5.87, 5.8444, -8.6329], [5.9637, 5.8936, -8.7238], [5.8368, 5.7762, -8.4789], [5.8778, 5.782, -8.5056], [5.911, 5.8341, -8.5844], [5.9195, 5.8674, -8.6341], [5.8333, 5.7977, -8.488]];
const FACE_SKIN = [[1.18, 1.03, 0.98], [1.17, 0.96, 0.93], [1.25, 1.16, 1.16], [0.80, 0.60, 0.52], [1.38, 1.25, 1.18], [1.72, 1.74, 1.80], [1.10, 1.00, 1.03], [0.50, 0.33, 0.24],
  [1.25, 1.24, 1.18], [1.22, 1.10, 0.86], [1.30, 1.15, 1.08], [1.60, 1.56, 1.62], [0.91, 0.97, 1.00], [0.85, 0.83, 0.80], [1.42, 1.09, 1.02], [1.53, 1.12, 1.20]];
const HAIR = { 5: [0.19, 0.18, 0.17, 26], 13: [0.21, 0.145, 0.095, 24] }; // bare heads whose second face has other hair

/** The words on the backs: row in the picture, height above the ground, width in metres, colour. */
const WORDS = ["MARSHAL", "MEDICAL", "FIRE", "RECOVERY", "DOCTOR"];
const WORD_AT = [[1.300, 0.275], [1.315, 0.27], [1.290, 0.25], [1.305, 0.28], [1.315, 0.27]], TALL = 0.27; // no wider: beside the shoulder blades the cloth gives way to the arms

const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------- frames: columns x, y, z, then the place (12 numbers)
function copy(f, d, s) { for (let k = 0; k < 12; k++) f[d + k] = f[s + k]; }
function move(f, o, x, y, z) {
  f[o + 9] += f[o] * x + f[o + 3] * y + f[o + 6] * z; f[o + 10] += f[o + 1] * x + f[o + 4] * y + f[o + 7] * z; f[o + 11] += f[o + 2] * x + f[o + 5] * y + f[o + 8] * z;
}
function turn(f, o, a, p, q) { // the column p turns towards q
  if (a === 0) return;
  const c = Math.cos(a), s = Math.sin(a);
  for (let k = 0; k < 3; k++) { const u = f[o + p + k], v = f[o + q + k]; f[o + p + k] = c * u + s * v; f[o + q + k] = c * v - s * u; }
}
const rx = (f, o, a) => turn(f, o, a, 3, 6), ry = (f, o, a) => turn(f, o, a, 6, 0), rz = (f, o, a) => turn(f, o, a, 0, 3);
function widen(f, o, x, y, z) { for (let k = 0; k < 3; k++) { f[o + k] *= x; f[o + 3 + k] *= y; f[o + 6 + k] *= z; } }

const _d = new Float64Array(3), _m = new Float64Array(3), _A = new Float64Array(9), _B = new Float64Array(9), _S = new Float64Array(9);
/** The shortest turn from the direction a to b, as three columns. */
function arc(out, ax, ay, az, bx, by, bz) {
  const c = ax * bx + ay * by + az * bz, x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx, k = 1 / Math.max(1e-6, 1 + c);
  out[0] = c + x * x * k; out[1] = z + x * y * k; out[2] = -y + x * z * k; out[3] = -z + x * y * k; out[4] = c + y * y * k; out[5] = x + y * z * k; out[6] = y + x * z * k; out[7] = -x + y * z * k; out[8] = c + z * z * k;
}
/** A frame that hangs on the chest at `c` with the turn L (three columns); the place stays. */
function hang(f, o, c, L) { for (let j = 0; j < 3; j++) for (let r = 0; r < 3; r++) f[o + j * 3 + r] = f[c + r] * L[j * 3] + f[c + 3 + r] * L[j * 3 + 1] + f[c + 6 + r] * L[j * 3 + 2]; }
/**
 * The shoulder (at b) and the upper arm (at b + 12) between the chest at `c` and the arm at `e`, which is where it has to be. The shoulder follows
 * the front and side as the arm lifts, the sleeve takes half of the turn of the arm about itself. Both only
 * depend on where the arm is, not on the angles that led there: those go round in circles, and half of a full circle is the wrong side out.
 */
function shoulder(f, b, c, e, g) {
  const s = f[c] * f[c] + f[c + 1] * f[c + 1] + f[c + 2] * f[c + 2] || 1, sx = g * Math.sin(ARM_OUT), sy = -Math.cos(ARM_OUT);
  for (let r = 0; r < 3; r++) _d[r] = -(f[c + r * 3] * f[e + 3] + f[c + r * 3 + 1] * f[e + 4] + f[c + r * 3 + 2] * f[e + 5]) / s;
  const l = Math.hypot(_d[0], _d[1], _d[2]) || 1, dx = _d[0] / l, dy = _d[1] / l, dz = _d[2] / l, far = (1 - sx * dx - sy * dy) / 2, k = 0.6 * far * far;
  _m[0] = sx + dx + g * 0.6 * k; _m[1] = sy + dy; _m[2] = dz + 0.8 * k; const n = Math.hypot(_m[0], _m[1], _m[2]) || 1, mx = _m[0] / n, my = _m[1] / n, mz = _m[2] / n;
  arc(_A, sx, sy, 0, mx, my, mz); arc(_B, mx, my, mz, dx, dy, dz);
  for (let j = 0; j < 3; j++) for (let r = 0; r < 3; r++) _S[j * 3 + r] = _B[r] * _A[j * 3] + _B[3 + r] * _A[j * 3 + 1] + _B[6 + r] * _A[j * 3 + 2];
  // The sleeve follows the upper arm. The collar lifts and turns less,
  // with most of its rise at the shoulder and little at the armpit.
  // This skin joint never moves the elbow, wrist or grip targets.
  const lift = smooth(-0.5, 0.9, dy);
  if (lift) {
    const w = 0.62 * lift;
    const ax = w * sx + (1 - w) * mx, ay = w * sy + (1 - w) * my, az = (1 - w) * mz;
    const inv = 1 / (Math.hypot(ax, ay, az) || 1);
    arc(_A, sx, sy, 0, ax * inv, ay * inv, az * inv);
  }
  hang(f, b, c, _A); hang(f, b + 12, c, _S); rz(f, b + 12, g * ARM_OUT);
  if (lift) for (let r = 0; r < 3; r++) {
    f[b + 9 + r] += (f[c + 3 + r] * 0.097 - f[c + r] * g * 0.019) * lift;
    f[b + 3 + r] += 0.335 * lift * f[c + 3 + r];
    f[b + 21 + r] += (0.024 * f[c + 3 + r] - 0.021 * g * f[c + r]) * lift;
  }
  // the turn about the arm: from the sleeve as it came along to the arm as it is
  let x = 0, z = 0; for (let r = 0; r < 3; r++) { x += f[b + 12 + r] * f[e + 6 + r]; z += f[b + 18 + r] * f[e + 6 + r]; }
  const a = Math.atan2(x, z), q = Math.abs(a); ry(f, b + 12, Math.sign(a) * (q < 2 ? q * 0.5 : (Math.PI - q) / (Math.PI - 2)));
}

/**
 * All 31 bones from the angles P. The frame at 0 is the pelvis as crowd-life.js has it; every other one hangs on it with the same
 * lengths and turns. Between two parts lies a joint that turns half as far, so that a bent knee stays a knee.
 * `legs`: the legs from gait.js in place of the ones in P; `base`: what the back stands on, when the pelvis tilts by itself (12 numbers at `from`).
 */
export function bones(f, P, left, right, ground, up, face, legs = null, base = null, from = 0, balance = false) {
  const at = (b) => b * 12;
  if (base) for (let k = 0; k < 12; k++) f[12 + k] = base[from + k]; else copy(f, at(1), 0); move(f, at(1), 0, WAIST, 0); copy(f, at(2), at(1));
  ry(f, at(1), P[SY] * 0.5); rx(f, at(1), P[SB] * 0.5); rz(f, at(1), P[SR] * 0.5);
  ry(f, at(2), P[SY]); rx(f, at(2), P[SB]); rz(f, at(2), P[SR]);
  copy(f, at(3), at(2)); move(f, at(3), 0, NECK, 0); copy(f, at(4), at(3));
  ry(f, at(3), P[HY] * 0.5); rx(f, at(3), P[HP] * 0.5); ry(f, at(4), P[HY]); rx(f, at(4), P[HP]);
  if (balance) {
    const roll = headBalance(f, at(4));
    rz(f, at(3), roll * 0.5);
    rz(f, at(4), roll);
  }
  if (face) widen(f, at(4), face[0], face[1], face[2]);
  for (let side = 0; side < 2; side++) {
    const g = side ? -1 : 1, b = at(B_ARM + side * SIDE), raise = P[side ? RR : LR], out = P[side ? RA : LA], elbow = P[side ? RE : LE], twist = P[side ? RT : LT], h = side ? right : left;
    copy(f, b, at(2)); move(f, b, g * SH_X, SH_Y, 0); copy(f, b + 12, b);
    copy(f, b + 36, b); rx(f, b + 36, -raise); rz(f, b + 36, g * out); ry(f, b + 36, -g * twist); // the forearm follows from here
    shoulder(f, b, at(2), b + 36, g);
    move(f, b + 36, 0, -UARM, 0); copy(f, b + 24, b + 36); rx(f, b + 24, -elbow * 0.5); rx(f, b + 36, -elbow);
    // Preserve fabric on the outer elbow as the two sleeve sections
    // fold together. Only the intermediate skin joint changes. The
    // forearm, wrist and fingers keep their rigid transforms.
    const e = Math.sin(elbow * 0.5) ** 2;
    let dot = 0, skew = 0, scale = 0;
    for (let j = 0; j < 3; ++j) {
      const x = f[b + 12 + j];
      dot += x * f[b + 24 + j];
      skew += x * f[b + 30 + j];
      scale += x * x;
    }
    const roll = 1 - clamp(dot / (scale || 1), -1, 1);
    // Treat torsion and bend separately. A tightly wound sleeve
    // gives more across the arm and less along the outer seam.
    const relief = Math.max(0, 1 - (roll - 0.89) ** 2);
    const cloth = e * (0.27 + 0.89 * relief) * (0.58 + 0.72 * e);
    ry(f, b + 24, -0.16 * e * skew / (scale || 1));
    move(f, b + 24, 0, 0, -0.013 * cloth);
    widen(f, b + 24, 1 + 0.26 * e * roll * (1.2 - 0.32 * roll), 1, 1 + 0.28 * cloth);
    const w = b + 48;
    copy(f, w, b + 36); ry(f, b + 36, -g * h[0] * 0.45);
    move(f, w, 0, -WRIST, 0); ry(f, w, -g * h[0]); rz(f, w, g * h[1]);
    copy(f, w + 12, w); move(f, w + 12, 0, -0.088, 0); rz(f, w + 12, -g * h[2]);
    copy(f, w + 24, w + 12); move(f, w + 24, 0, -0.038, 0); rz(f, w + 24, -g * h[3]);
    copy(f, w + 36, w); move(f, w + 36, -g * 0.014, -0.030, 0.018); rz(f, w + 36, -g * h[4]); rx(f, w + 36, h[4] * 0.25);
  }
  for (let side = 0; side < 2; side++) {
    const g = side ? -1 : 1, b = at(B_LEG + side * SIDE), q = side * 6, hip = legs ? legs[q + 2] : P[side ? HR : HL], knee = legs ? legs[q + 3] : P[side ? KR : KL], out = legs ? legs[q + 1] : P[HA], turned = legs ? legs[q] : 0;
    copy(f, b, 0); move(f, b, g * HIP_X, -HIP_H, 0); copy(f, b + 12, b);
    ry(f, b, turned * 0.5); rz(f, b, g * (out - LEG_OUT) * 0.5); rx(f, b, -hip * 0.5);
    ry(f, b + 12, turned); rz(f, b + 12, g * out); rx(f, b + 12, -hip); copy(f, b + 24, b + 12); move(f, b + 24, 0, -THIGH, 0); copy(f, b + 36, b + 24);
    rx(f, b + 24, knee * 0.5); rx(f, b + 36, knee);
    const fold = Math.sin(knee * 0.5) ** 2;
    const pad = fold * (1.54 - 0.85 * fold);
    move(f, b + 24, 0, 0, 0.009 * pad);
    widen(f, b + 24, 1, 1 + 0.20 * fold * (1 - 0.81 * fold), 1 + 0.29 * pad);
    copy(f, b + 48, b + 36); move(f, b + 48, 0, -ANKLE, 0);
    if (legs && (legs[12] > 0 || legs[31 + side] > 0)) { const k = Math.max(legs[12], legs[31 + side]); rx(f, b + 48, legs[q + 4] * k + (up && k < 1 ? ankle(f, b + 48, ground, up) * (1 - k) : 0)); rz(f, b + 48, legs[q + 5]); settle(f, b + 48, legs, side); rz(f, b + 48, g * LEG_OUT * legs[31 + side]); }
    else if (up) rx(f, b + 48, ankle(f, b + 48, ground, up));
  }
}

/** How far the foot bends against the shin, so that the sole lies on the ground, the heel lifts before the toes and no toe goes below. */
function ankle(f, o, ground, up) {
  const s = Math.hypot(f[o], f[o + 1], f[o + 2]) || 1, dot = (k) => (f[o + k] * up[0] + f[o + k + 1] * up[1] + f[o + k + 2] * up[2]) / s;
  const lean = Math.atan2(-dot(6), dot(3)); // how far the shin has tipped forwards
  const high = ((f[o + 9] - ground[0]) * up[0] + (f[o + 10] - ground[1]) * up[1] + (f[o + 11] - ground[2]) * up[2]) / s;
  const roll = Math.asin(clamp((high - SOLE) / 0.20, 0, 0.95)), air = smooth(0.16, 0.34, high);
  let want = roll * (1 - air) + lean * 0.55 * air;
  want += (lean + 0.95 - want) * smooth(0.95, 1.35, lean); // kneeling: the instep on the ground
  return clamp(want - lean, -0.5, 1.0);
}

const STAND = new Float64Array(20); STAND[LA] = STAND[RA] = ARM_OUT; STAND[HA] = LEG_OUT;
const NONE = [0, 0, 0, 0, 0], NO_HAIR = [1, 1, 1, 0];
/** The bones of the standing body in the file, turned round: from the body to each bone. */
export function standing() {
  const f = new Float64Array(NB * 12), out = new Float64Array(NB * 12);
  f[0] = f[4] = f[8] = 1; f[10] = 0.90;
  bones(f, STAND, NONE, NONE, null, null, null);
  for (let b = 0; b < NB; b++) {
    const o = b * 12;
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) out[o + c * 3 + r] = f[o + r * 3 + c];
    for (let r = 0; r < 3; r++) out[o + 9 + r] = -(f[o + r * 3] * f[o + 9] + f[o + r * 3 + 1] * f[o + 10] + f[o + r * 3 + 2] * f[o + 11]);
  }
  return out;
}

/** Where a radio lies in the left hand of the standing body: x, y, z and place. Its back lies in the palm, its aerial points up past the thumb. */
function mike() {
  const f = new Float64Array(NB * 12), o = (B_ARM + 4) * 12, m = new Float64Array(12), a = 1.0;
  f[0] = f[4] = f[8] = 1; f[10] = 0.90;
  bones(f, STAND, NONE, NONE, null, null, null);
  const at = (k, x, y, z) => { for (let n = 0; n < 3; n++) m[k * 3 + n] = f[o + n] * x + f[o + 3 + n] * y + f[o + 6 + n] * z; };
  const c = Math.cos(a), s = Math.sin(a);
  at(1, 0, -s, c); at(2, -1, 0, 0); at(0, 0, -c, -s); at(3, -0.040, -0.072, 0.012);
  for (let n = 0; n < 3; n++) m[9 + n] += f[o + 9 + n];
  return m;
}

// ---------------------------------------------------------------- the file
/** Unfold crew.bin: numbers kept as differences, low bytes and high bytes apart, so that they pack well. */
export function unfold(buffer) {
  const b = new Uint8Array(buffer), v = new DataView(buffer);
  if (b[0] !== 67 || b[1] !== 82 || v.getUint32(4, true) !== 1) throw new Error("not a crew file");
  const nv = v.getUint32(8, true), ni = v.getUint32(12, true), parts = [];
  const position = new Int16Array(nv * 4), normal = new Int8Array(nv * 4), uv = new Uint16Array(nv * 2), skin = new Uint8Array(nv * 4), weight = new Uint8Array(nv * 4), info = new Uint8Array(nv * 4);
  const index = new Uint32Array(ni);
  const count = BODIES * STEPS + THINGS * FINE;
  let at = 16 + count * 16, v0 = 0, i0 = 0;
  const undo = (n, two, f) => { let x = 0; for (let i = 0; i < n; i++) { const z = b[at + i] | (two ? b[at + n + i] << 8 : 0); x += (z >>> 1) ^ -(z & 1); f(i, x); } at += two ? n * 2 : n; };
  for (let p = 0; p < count; p++) {
    const t = 16 + p * 16, n = v.getUint32(t, true), m = v.getUint32(t + 4, true), layer = v.getUint32(t + 8, true);
    for (let k = 0; k < 3; k++) undo(n, true, (i, x) => { position[(v0 + i) * 4 + k] = x; });
    const ox = new Int8Array(n), oy = new Int8Array(n);
    undo(n, false, (i, x) => { ox[i] = x; }); undo(n, false, (i, x) => { oy[i] = x; });
    for (let i = 0; i < n; i++) {
      let x = ox[i] / 127, y = oy[i] / 127; const z = 1 - Math.abs(x) - Math.abs(y);
      if (z < 0) { const u = x; x = (1 - Math.abs(y)) * (u >= 0 ? 1 : -1); y = (1 - Math.abs(u)) * (y >= 0 ? 1 : -1); }
      const l = 127 / Math.hypot(x, y, z), o = (v0 + i) * 4;
      normal[o] = Math.round(x * l); normal[o + 1] = Math.round(y * l); normal[o + 2] = Math.round(z * l);
    }
    // Both bag meshes were packed lengthwise on Z. Align them with
    // the simple shape on X once. The grip, UVs and instance row stay
    // the same for the simple shape, both meshes and clearance checks.
    if (p >= BODIES * STEPS && Math.floor((p - BODIES * STEPS) / FINE) === THING.BAG) {
      for (let k = v0 * 4; k < (v0 + n) * 4; k += 4) {
        const x = position[k], nx = normal[k];
        position[k] = position[k + 2]; position[k + 2] = -x;
        normal[k] = normal[k + 2]; normal[k + 2] = -nx;
      }
    }
    for (let k = 0; k < 2; k++) undo(n, true, (i, x) => { uv[(v0 + i) * 2 + k] = x * 16; });
    for (let k = 0; k < 4; k++) { for (let i = 0; i < n; i++) skin[(v0 + i) * 4 + k] = b[at + i]; at += n; }
    for (let i = 0; i < n; i++) weight[(v0 + i) * 4 + 3] = 255;
    for (let k = 0; k < 3; k++) { for (let i = 0; i < n; i++) { const o = (v0 + i) * 4; weight[o + k] = b[at + i]; weight[o + 3] -= b[at + i]; } at += n; }
    for (let i = 0; i < n; i++) {
      const o = (v0 + i) * 4; let head = 0, hand = 0;
      for (let k = 0; k < 4; k++) { const j = skin[o + k], w = weight[o + k]; if (j === 3 || j === 4) head += w; else if ((j >= 9 && j <= 12) || (j >= 22 && j <= 25)) hand += w; }
      info[o] = b[at + i]; info[o + 1] = layer * 25; info[o + 2] = head; info[o + 3] = hand;
    }
    at += n;
    let high = 0;
    for (let i = 0; i < m; i++) { const c = b[at + i] | b[at + m + i] << 8; index[i0 + i] = v0 + high - c; if (c === 0) high++; }
    at += m * 2;
    parts.push({ start: i0, count: m });
    v0 += n; i0 += m;
  }
  shoes(position, skin, weight);
  gloves(position, skin, weight, info);
  return { position, normal, uv, skin, weight, info, index, parts };
}

/** A shoe follows the foot as a whole: the file lets its heel hang on the shin, and it would slide when the foot rolls. */
function shoes(position, skin, weight) {
  for (let v = 0; v < skin.length; v += 4) {
    const y = position[v + 1] / 4096, share = 1 - smooth(0.085, 0.125, y);
    if (!(share > 0)) continue;
    for (const [shin, foot] of [[B_LEG + 3, B_LEG + 4], [B_LEG + SIDE + 3, B_LEG + SIDE + 4]]) {
      let a = -1, b = -1; for (let k = 0; k < 4; k++) { if (weight[v + k] && skin[v + k] === shin) a = k; if (skin[v + k] === foot && (weight[v + k] || b < 0)) b = k; }
      if (a < 0) continue;
      if (b < 0) { if (share < 0.5) continue; skin[v + a] = foot; continue; }
      const n = Math.round(weight[v + a] * share); weight[v + a] -= n; weight[v + b] += n;
    }
  }
}

// A closed grip used to pull whole panels of the glove straight across
// two bent joints. Blend along the back of each finger and feather the
// web of the thumb. Keep the palm pads and the sleeve cuff independent.
function gloves(position, skin, weight, info) {
  const rest = standing(), w = new Float64Array(4);
  const share = (lo, hi, d) => {
    const t = clamp((d - lo) / (hi - lo), 0, 1);
    return t * (0.35 + 0.65 * t * (3 - 2 * t));
  };
  for (let q = 0; q < skin.length; q += 4) {
    // Ignore one-byte rounding remnants from unrelated joints on the
    // back of the glove. Never remap a wrist that blends into a sleeve.
    const total = info[q + 3];
    if (total < 242) continue;
    const left = skin[q] < B_ARM + SIDE;
    const wrist = B_ARM + 4 + (left ? 0 : SIDE), b = 12 * wrist;
    const u = position[q] / 4096, v = position[q + 1] / 4096, z = position[q + 2] / 4096;
    const d = -(rest[b + 10] + rest[b + 1] * u + rest[b + 4] * v + rest[b + 7] * z);
    if (d <= 0.027) continue;
    const x = (left ? 1 : -1) * (rest[b + 9] + rest[b] * u + rest[b + 3] * v + rest[b + 6] * z);
    const side = rest[b + 11] + rest[b + 2] * u + rest[b + 5] * v + rest[b + 8] * z;
    w.fill(0);
    for (let j = q; j < q + 4; j++) if (skin[j] >= wrist && skin[j] < wrist + 4) w[skin[j] - wrist] += weight[j];
    const back = smooth(-0.014, 0.017, x) * smooth(0.027, 0.060, d);
    // Ease off over the pad at the base of the thumb. It must stay
    // planted as the thumb comes round the rim of a wheel.
    const pad = (1 - smooth(0.080, 0.130, d)) * smooth(0.15, 0.55, w[0] / 255);
    const web = 0.90 * Math.max(smooth(0.003, 0.050, side), 0.90 * w[3] / 255) *
      smooth(0.045, 0.084, d) * (1 - 0.80 * pad);
    if (!(back || web)) continue;
    const old = total - w[3], blend = back + web - back * web;
    const thumb = 255 * smooth(-0.024, 0.030, side) * (1 - smooth(0.065, 0.15, d)) * (1 - smooth(-0.046, 0.047, x));
    w[3] += web * (thumb - w[3]);
    const base = share(0.022, 0.188, d), end = share(0.068, 0.226, d);
    const keep = old ? (1 - blend) * (255 - w[3]) / old : 0, add = (old ? blend : 1) * (255 - w[3]);
    w[0] = w[0] * keep + add * (1 - base);
    w[1] = w[1] * keep + add * (base - end);
    w[2] = w[2] * keep + add * end;
    // Preserve the packed format, with the dominant bone first.
    info[q + 3] = 255;
    let leftOver = 255;
    for (let j = q; j < q + 4; j++) {
      let i = 0;
      for (let k = 1; k < 4; k++) if (w[k] > w[i]) i = k;
      skin[j] = wrist + i;
      weight[j] = j < q + 3 ? Math.min(leftOver, Math.round(w[i])) : leftOver;
      leftOver -= weight[j]; w[i] = -1;
    }
  }
}

// ---------------------------------------------------------------- shaders
const VERTEX_PARS = `#include <common>
precision highp sampler2D;
uniform sampler2D uFigBones;
attribute vec4 aSkin; attribute vec4 aWeight; attribute vec4 aInfo;
mat4 figBone(int row, float b) {
  int x = int(b + 0.5) * 3;
  vec4 r0 = texelFetch(uFigBones, ivec2(x, row), 0), r1 = texelFetch(uFigBones, ivec2(x + 1, row), 0), r2 = texelFetch(uFigBones, ivec2(x + 2, row), 0);
  return transpose(mat4(r0, r1, r2, vec4(0.0, 0.0, 0.0, 1.0)));
}
mat4 figSkin(int row) {
  return figBone(row, aSkin.x) * aWeight.x + figBone(row, aSkin.y) * aWeight.y + figBone(row, aSkin.z) * aWeight.z + figBone(row, aSkin.w) * aWeight.w;
}
`;
const VARY = `varying vec3 vFigP; varying vec3 vFigUv; varying vec4 vFigI;
flat varying vec4 vFigSuit; flat varying vec4 vFigFace; flat varying vec4 vFigHat; flat varying vec4 vFigEye; flat varying vec4 vFigKind;
`;
const AT = "7.99975586 * position"; // 32767 / 4096

const FRAGMENT_PARS = `#include <common>
${VARY}precision highp sampler2DArray;
uniform sampler2DArray uFigColor; uniform sampler2DArray uFigShape; uniform sampler2D uFigWords; uniform vec4 uFigEyes[${BODIES}]; uniform vec2 uFigWordAt[${WORDS.length}]; uniform vec4 uFigFaceAt[${BODIES}];
uniform vec3 uHeadlightPos; uniform vec3 uHeadlightDir; uniform float uHeadlightInt;
${BEATS_GLSL}float figRough, figBand; vec3 figN; vec3 figEye;
float figHash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float figNoise(vec3 p) { // -1..1, smooth
  vec3 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f);
  return 2.0 * mix(mix(mix(figHash(i), figHash(i + vec3(1, 0, 0)), f.x), mix(figHash(i + vec3(0, 1, 0)), figHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(figHash(i + vec3(0, 0, 1)), figHash(i + vec3(1, 0, 1)), f.x), mix(figHash(i + vec3(0, 1, 1)), figHash(i + vec3(1, 1, 1)), f.x), f.y), f.z) - 1.0;
}
`;
const FRAGMENT_COLOR = `
int figBody = int(vFigKind.x + 0.5);
bool figNear = vFigI.y < ${BODIES}.0 - 0.5, figFire = figBody == ${FIRE} || figBody == ${FIRE_B}, figBare = figBody == ${MEDIC} || figBody == ${DOCTOR};
vec2 figUv = vFigUv.xy, figDx = dFdx(vFigUv.xy), figDy = dFdy(vFigUv.xy), figPx = dFdx(vFigP.xy), figPy = dFdy(vFigP.xy), figTo = vec2(0.0);
float figTalk = vFigKind.w, figGap = 0.0; figEye = vec3(0.0);
bool figFace = vFigUv.z > 0.0 && vFigFace.w >= 0.0;
if (figFace) {
  // The eyes are part of the picture: looking aside moves the iris, a blink draws the lid down over it
  vec4 e = uFigEyes[figBody]; vec2 q = vec2(abs(vFigP.x - uFigFaceAt[figBody].w) - e.x, vFigP.y - e.y);
  float r = length(q / vec2(e.z, e.w * 1.25));
  if (r < 1.6) {
    float in1 = 1.0 - smoothstep(0.55, 1.05, r);
    figTo = -vFigEye.xy * vec2(0.0050, 0.0028) * in1;
    float line = e.w * (1.25 - 2.3 * vFigEye.z), lid = smoothstep(line - 0.0012, line + 0.0004, q.y) * (1.0 - smoothstep(1.0, 1.3, r)) * step(0.02, vFigEye.z);
    figTo.y = mix(figTo.y, e.w * 1.9 + 0.25 * (e.w - q.y), lid);
    figEye = vec3(q.x * sign(vFigP.x - uFigFaceAt[figBody].w) / e.z, q.y / e.w, (1.0 - smoothstep(0.80, 1.02, length(q / vec2(e.z, e.w)))) * (1.0 - lid)); // a wet ball between the lids
  }
  if (figTalk > 0.0) { // the lower lip and the chin go down a little, a dark gap stays between the lips
    vec2 m = vec2((vFigP.x - uFigFaceAt[figBody].w) / 0.021, vFigP.y - e.y + ${MOUTH});
    float open = 0.0085 * figTalk * max(0.0, 1.0 - m.x * m.x), low = -m.y;
    figGap = open > 0.0005 ? smoothstep(-0.0008, 0.0010, low) * (1.0 - smoothstep(open - 0.0010, open + 0.0008, low)) : 0.0;
    figTo.y += open * smoothstep(0.0, open + 0.0001, low) * (1.0 - smoothstep(0.018, 0.042, low));
  }
}
vec3 figC = textureGrad(uFigColor, vec3(figUv, vFigI.y), figDx, figDy).rgb;
vec3 figS = textureGrad(uFigShape, vec3(figUv, vFigI.y), figDx, figDy).rgb;
figN = vec3(figS.xy * 2.0 - 1.0, 0.0); figN.z = sqrt(max(0.02, 1.0 - dot(figN.xy, figN.xy)));
figRough = figS.z;
if (figBare && vFigI.w > 0.5) { figN = vec3(0.0, 0.0, 1.0); figRough = 0.42; } // thin gloves have one colour and their creases in the shape
vec3 figT = sqrt(max(figC, 0.0)); // about as the eye sees it
float figHi = max(figT.r, max(figT.g, figT.b)), figLo = min(figT.r, min(figT.g, figT.b)), figSat = (figHi - figLo) / max(figHi, 0.02), figLum = dot(figC, vec3(0.2126, 0.7152, 0.0722));
float figBodyPart = (1.0 - smoothstep(0.25, 0.6, vFigI.z)) * (1.0 - smoothstep(0.3, 0.6, vFigI.w));
// cloth of the suit: strong colour, for the firefighter the dark one
float figCloth = figBodyPart * (figFire ? (1.0 - smoothstep(0.20, 0.42, figHi)) * step(0.16, vFigP.y) : smoothstep(0.58, 0.70, figSat));
if (!figFire && !figBare && vFigI.z < 0.95) figCloth = max(figCloth, smoothstep(0.76, 0.84, figSat) * (1.0 - smoothstep(1.50, 1.53, vFigP.y))); // the collar
figBand = figBodyPart * (1.0 - figCloth) * smoothstep(figFire ? 0.52 : 0.36, figFire ? 0.68 : 0.72, figHi) * (1.0 - smoothstep(0.35, 0.6, figSat) * (figFire ? 0.0 : 1.0));
if (figBody >= ${BODIES} && figBody != ${BODIES + THING.BAG}) figBand = 0.0; // of the things only the bag has a band
vec3 figNew = vFigSuit.w > 0.0 ? vFigSuit.rgb * (figLum * vFigSuit.w) : figC * vFigSuit.rgb;
figC = mix(figC, figNew, figCloth);
float figBase = smoothstep(0.35, 0.7, vFigI.z), figSkin = figBase * smoothstep(0.02, 0.10, figT.r - figT.b) * (1.0 - smoothstep(0.62, 0.74, figSat)) * smoothstep(0.16, 0.34, figHi);
if (figFire) figSkin *= smoothstep(0.05, 0.13, figT.r - figT.b);
figC = mix(figC, figC * vFigFace.rgb, figSkin);
float figTop = smoothstep(1.555, 1.585, vFigP.y);
if (figBody == ${MAN} || figBody == ${WOMAN} || figBody == ${OLDER}) figTop = max(figTop, 1.0 - smoothstep(0.02, 0.05, vFigP.z)); // their helmets reach down to the neck, a beard stays in front
float figHat = smoothstep(0.5, 0.8, vFigI.z) * (1.0 - smoothstep(0.20, 0.34, figSat)) * (figFire ? 1.0 - smoothstep(0.35, 0.5, figHi) : figBare ? 0.0 : smoothstep(0.42, 0.62, figHi)) * figTop;
if (figBody == ${MAN}) { // his visor stands off the round shell: it keeps its own smoky grey
  vec3 u = (vFigP * vec3(1.0744, 1.0707, 1.0744) + vec3(0.0, -1.7322, -0.0138)) / vec3(0.105, 0.115, 0.129); float off = (length(u) - 1.0) * 0.116;
  float visor = smoothstep(0.0055, 0.0085, off) * step(1.612, vFigP.y) * figHat;
  figHat *= 1.0 - visor; figC = mix(figC, vec3(0.10, 0.115, 0.125) * (0.35 + figLum), visor); figRough = mix(figRough, 0.10, visor);
}
figC = mix(figC, vFigHat.w > 0.0 ? vFigHat.rgb * (figLum * vFigHat.w) : figC * vFigHat.rgb, figHat);
if (figBare && vFigHat.w > 0.0) { // other hair
  float h = figBase * (1.0 - figSkin) * (1.0 - smoothstep(0.30, 0.48, figHi)) * smoothstep(1.50, 1.54, vFigP.y);
  figC = mix(figC, vFigHat.rgb * min(figLum * vFigHat.w, 2.0) + vFigHat.rgb * 0.25, h);
}
if (vFigFace.w >= 11.0 && vFigFace.w < 12.0) figC *= mix(vec3(1.0), vec3(0.17, 0.11, 0.075), figBase * (1.0 - figHat) * (1.0 - smoothstep(0.26, 0.42, figSat)) * smoothstep(0.30, 0.42, figHi) * smoothstep(0.02, 0.04, vFigP.z) * (1.0 - smoothstep(1.555, 1.575, vFigP.y))); // his beard is brown, also round the jaw
if (figFace) { // the face, painted straight from the front
  vec4 at = uFigFaceAt[figBody]; float id = floor(vFigFace.w); vec2 k = vec2(at.x, -at.y) * 0.25, p = vFigP.xy + figTo, t = vec2(p.x * at.x + 0.5, 1.0 - p.y * at.y - at.z);
  vec4 f = textureGrad(uFigColor, vec3((vec2(mod(id, 4.0), floor(id * 0.25)) + clamp(t, 0.004, 0.996)) * 0.25, ${FACES}.0), figPx * k, figPy * k);
  float a = clamp(f.a * 1.36 - 0.36, 0.0, 1.0) * smoothstep(0.0, 0.6, vFigUv.z);
  vec3 c = f.rgb * (0.5 + fract(vFigFace.w)); // some have been out in the sun longer
  c = mix(c, vec3(0.022, 0.007, 0.006), figGap);
  c *= 1.0 - 0.38 * figEye.z * smoothstep(-0.3, 1.0, figEye.y); // the shadow of the upper lid
  figC = mix(figC, c, a); figSkin = mix(figSkin, 1.0, a * 0.8); figHat *= 1.0 - a; figEye.z *= a;
  figN.xy *= 1.0 - 0.45 * a;
}
// what is too fine for the picture: weave and wear of the cloth, pores of the skin, scratches of a helmet; gone before it could flicker
float figPix = max(length(dFdx(vFigP)), length(dFdy(vFigP)));
if (figPix < 0.012) {
  float fine = 1.0 - smoothstep(0.0009, 0.0022, figPix), wide = 1.0 - smoothstep(0.005, 0.012, figPix), cloth = max(figCloth, figBand);
  float big = figNoise(vFigP * vec3(34.0, 21.0, 34.0) + vFigKind.z * 50.0) * wide, small = fine > 0.0 ? figNoise(vFigP * 210.0) * fine : 0.0;
  float twill = fine > 0.0 ? sin((vFigP.x + vFigP.y + vFigP.z) * 1400.0) * (1.0 - smoothstep(0.0009, 0.0016, figPix)) : 0.0;
  figC *= 1.0 + cloth * (0.085 * big + 0.07 * small + 0.05 * twill) + figSkin * (0.04 * big + 0.015 * small);
  figC.gb *= 1.0 - figSkin * 0.04 * big;
  figRough += cloth * 0.05 * small - figSkin * (0.08 + 0.07 * small) - figBand * 0.18 + figHat * 0.08 * big;
  figN.xy += (cloth * 0.09 + figSkin * 0.05) * vec2(small, twill * 0.6 - small);
}
if (figFire) figC += figCloth * vec3(0.0035, 0.0040, 0.0062); // dark cloth is never black in the open
// a day's work: earth on the knees, the shins and the sleeves
{
  float n = sin(vFigP.x * 61.0 + vFigKind.z * 40.0) * sin(vFigP.y * 47.0 + vFigKind.z * 91.0) + 0.6 * sin(vFigP.x * 143.0 - vFigP.y * 119.0 + vFigKind.z * 17.0) * sin(vFigP.z * 131.0);
  float where = (1.0 - smoothstep(0.10, 0.62, vFigP.y)) * 0.8 + smoothstep(0.30, 0.55, abs(vFigP.x)) * 0.35;
  float d = clamp(vFigEye.w * where * (0.75 + 0.5 * n), 0.0, 0.75) * (1.0 - smoothstep(0.4, 0.8, vFigI.z));
  figC = mix(figC, vec3(0.105, 0.075, 0.048) * (0.6 + 1.2 * figLum), d); figRough = mix(figRough, 0.95, d); figBand *= 1.0 - d;
}
figC *= mix(0.62, 1.0, smoothstep(-0.01, 0.075, vFigP.y + step(${BODIES}.0 - 0.5, vFigKind.x))); // soles in their own shade
figRough = mix(clamp(figRough, 0.08, 1.0), figBare ? 0.10 : 0.24, figEye.z); // the brim of a helmet keeps the sky out of the eyes
// the word on the back lies on the cloth like print
if (vFigP.z < 0.03 && vFigKind.y > -0.5 && vFigI.z < 0.5) {
  int w = int(vFigKind.y + 0.5); vec2 box = uFigWordAt[w]; vec2 g = vec2(0.5 - (vFigP.x) / box.y, 0.5 + (vFigP.y - box.x) / (box.y * ${TALL}));
  if (g.x > 0.0 && g.x < 1.0 && g.y > 0.0 && g.y < 1.0) {
    vec2 size = vec2(1.0, 1.0 / ${WORDS.length}.0); float a = textureGrad(uFigWords, vec2(g.x, (float(w) + 1.0 - g.y) * size.y), vec2(-figPx.x, -figPx.y / ${TALL} * size.y) / box.y, vec2(-figPy.x, -figPy.y / ${TALL} * size.y) / box.y).a;
    float px = length(vec2(length(figPx), length(figPy))) * 0.7071 / (box.y * 0.20); // of the height of a letter
    a = mix(smoothstep(0.30, 0.62, a), 0.62 * smoothstep(0.0, 0.12, g.x) * smoothstep(0.0, 0.12, 1.0 - g.x) * smoothstep(0.05, 0.25, g.y) * smoothstep(0.05, 0.25, 1.0 - g.y), smoothstep(0.13, 0.22, px)); // too small to read: an even patch
    vec3 ink = w == 0 || w == 3 ? vec3(0.018, 0.018, 0.022) : vec3(0.72, 0.73, 0.74);
    figC = mix(figC, ink, a * 0.93); figBand = mix(figBand, w == 0 || w == 3 ? 0.0 : 1.0, a); figRough = mix(figRough, 0.55, a);
  }
}
diffuseColor.rgb = figC;
`;
const FRAGMENT_NORMAL = `
{ // the frame of the picture on the surface, from how both change across the screen
  vec3 q0 = dFdx(-vViewPosition), q1 = dFdy(-vViewPosition), n1 = cross(q1, normal), n0 = cross(normal, q0);
  vec3 t = n1 * figDx.x + n0 * figDy.x, b = n1 * figDx.y + n0 * figDy.y; float l = max(dot(t, t), dot(b, b)), k = l == 0.0 ? 0.0 : inversesqrt(l);
  vec3 smoothN = normal;
  normal = normalize(t * k * figN.x + b * k * figN.y + normal * figN.z);
  float det = figPx.x * figPy.y - figPx.y * figPy.x;
  if (figEye.z > 0.0 && abs(det) > 1e-12) { // the ball of the eye catches the sun and the sky
    vec3 ex = normalize((q0 * figPy.y - q1 * figPx.y) / det), ey = normalize((q1 * figPx.x - q0 * figPy.x) / det);
    normal = normalize(mix(normal, normalize(smoothN + ex * figEye.x * 0.45 + ey * figEye.y * 0.30), figEye.z));
  }
}
`;
const FRAGMENT_GLOW = `#include <emissivemap_fragment>
{ // reflecting bands throw a lamp's light back to where it came from
  vec3 to = uHeadlightPos - vAtmoWorldPos; float d = max(length(to), 1.0); to /= d;
  float beam = smoothstep(0.55, 0.92, dot(-to, normalize(uHeadlightDir))) * uHeadlightInt * min(1.0, 420.0 / (d * d));
  float back = smoothstep(0.90, 0.998, dot(to, normalize(cameraPosition - vAtmoWorldPos)));
  vec3 lamp = atmoLamps(vAtmoWorldPos);
  totalEmissiveRadiance += figC * figBand * (vec3(1.0, 0.98, 0.94) * beam * (0.25 + 1.9 * back) + lamp * 0.09);
  totalEmissiveRadiance += beatLight(vAtmoWorldPos, inverseTransformDirection(normal, viewMatrix), figC, figBand) * vFigI.x;
}
`;

export class CrewFigures {
  #T;
  constructor({ THREE, applyWorldAtmosphere = null, doc = globalThis.document, files = FILES }) {
    this.#T = THREE; this.files = files;
    this.ready = false; this.failed = false; this._coming = null; this._layers = null;
    this._rest = standing();
    this._f = new Float64Array(NB * 12); this._up = [0, 1, 0]; this._ground = [0, 0, 0]; this._face = [1, 1, 1];
    this._hand = [new Float64Array(5), new Float64Array(5)];
    this.rows = Array.from({ length: CAP }, () => ({ used: false, on: false, body: 0, step: 2, x: 0, y: 0, z: 0, seed: 0, blink: 2, look: 0, gx: 0, gy: 0, hl: new Float64Array(5), hr: new Float64Array(5), fresh: true, face: [1, 1, 1], back: [0, 0, 0, 0] }));
    this.held = Array.from({ length: HELD }, () => ({ on: false, follow: null, body: -1, step: 1, x: 0, y: 0, z: 0 }));
    this.data = new Float32Array(WIDE * ROWS * 4); this._things = 0; this._shown = 0; this._m = new Float64Array(16); this._mike = mike(); this._close = new Float64Array(FEW);
    const T = this.boneTex = new THREE.DataTexture(this.data, WIDE, ROWS, THREE.RGBAFormat, THREE.FloatType);
    T.needsUpdate = true;
    this._blank = [this._array(1, 1, true), this._array(1, 1, false)];
    this.uniforms = {
      uFigBones: { value: T }, uFigColor: { value: this._blank[0] }, uFigShape: { value: this._blank[1] }, uFigWords: { value: this._words(doc) },
      uFigEyes: { value: EYES.map((e) => new THREE.Vector4(...e)) }, uFigFaceAt: { value: FACE_AT.map((f, i) => new THREE.Vector4(...f, EYE_MID[i])) }, uFigWordAt: { value: WORD_AT.map((w) => new THREE.Vector2(...w)) }, ...BEATS,
    };
    this.material = this._material(applyWorldAtmosphere);
    this.mesh = this._mesh();
    this.top = 0; this._dirty = false;
    this._canvas = null; this._again = () => this.restore();
    this.stats = { rows: 0, draws: 0, triangles: 0 };
  }

  _array(size, depth, color) {
    const T = this.#T, t = new T.DataArrayTexture(size === 1 ? new Uint8Array(4 * depth).fill(128) : null, size, size, depth);
    t.format = T.RGBAFormat; t.type = T.UnsignedByteType;
    if (color) t.colorSpace = T.SRGBColorSpace;
    if (size > 1) { t.minFilter = T.LinearMipmapLinearFilter; t.magFilter = T.LinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.source.dataReady = false; }
    t.needsUpdate = true;
    return t;
  }

  _words(doc) {
    const T = this.#T, W = 1024, H = Math.round(1024 * TALL), c = doc?.createElement?.("canvas"), g = c?.getContext?.("2d");
    if (!g) { const t = new T.DataTexture(new Uint8Array(4), 1, 1); t.needsUpdate = true; return t; }
    c.width = W; c.height = H * WORDS.length;
    g.textAlign = "center"; g.textBaseline = "middle"; g.fillStyle = g.strokeStyle = "#fff"; g.lineWidth = 17; g.lineJoin = "round";
    WORDS.forEach((w, i) => {
      g.letterSpacing = "24px"; // the letters stay apart from far away
      g.font = "700 232px 'Arial Narrow', 'Roboto Condensed', 'Liberation Sans Narrow', Arial, sans-serif";
      const wide = g.measureText(w).width, k = Math.min(1.5, (W - 90) / wide);
      g.save(); g.translate(W / 2 + 12, H * (i + 0.53)); g.scale(k, 1); g.fillText(w, 0, 0); g.strokeText?.(w, 0, 0); g.restore();
    });
    const t = new T.CanvasTexture(c);
    t.flipY = false; t.anisotropy = 4; t.minFilter = T.LinearMipmapLinearFilter; t.generateMipmaps = true;
    return t;
  }

  _material(atmosphere) {
    const T = this.#T, U = this.uniforms, m = new T.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
    m.name = "ApexCrewFigure";
    m.onBeforeCompile = (s) => {
      atmosphere?.(s, { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.6, wetSurface: true, wetDarken: 0.42, wetRoughMin: 0.42, wetSplashH: 0.9 });
      Object.assign(s.uniforms, U);
      s.vertexShader = s.vertexShader.replace("#include <common>", VERTEX_PARS + VARY)
        .replace("#include <beginnormal_vertex>", `int figRow = int(gl_DrawID);
mat4 figM = figSkin(figRow);
vec3 objectNormal = normalize(mat3(figM) * normal);`)
        .replace("#include <begin_vertex>", `vec3 transformed = (figM * vec4(${AT}, 1.0)).xyz;
vFigP = ${AT}; vFigUv = vec3(uv, aInfo.z > 0.9 ? clamp((normal.z - 0.05) * 2.2, 0.0, 1.0) : 0.0); vFigI = vec4(aInfo.x, aInfo.y * 10.2, aInfo.z, aInfo.w);
vFigSuit = texelFetch(uFigBones, ivec2(${LOOK}, figRow), 0); vFigFace = texelFetch(uFigBones, ivec2(${LOOK + 1}, figRow), 0); vFigHat = texelFetch(uFigBones, ivec2(${LOOK + 2}, figRow), 0);
vFigEye = texelFetch(uFigBones, ivec2(${LOOK + 3}, figRow), 0); vFigKind = texelFetch(uFigBones, ivec2(${LOOK + 4}, figRow), 0);`)
        .replace("#include <shadowmap_vertex>", `#ifdef USE_SHADOWMAP
vec4 figHere = worldPosition; // a little off the skin, or fine folds shade themselves
worldPosition.xyz += inverseTransformDirection(transformedNormal, viewMatrix) * 0.007;
#endif
#include <shadowmap_vertex>
#ifdef USE_SHADOWMAP
worldPosition = figHere;
#endif`);
      let f = s.fragmentShader;
      const has = (u) => f.includes(`uniform ${u};`);
      let pars = FRAGMENT_PARS;
      for (const u of ["vec3 uHeadlightPos", "vec3 uHeadlightDir", "float uHeadlightInt"]) if (has(u)) pars = pars.replace(`uniform ${u};`, "");
      f = f.replace("#include <common>", pars).replace("#include <map_fragment>", FRAGMENT_COLOR)
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = figRough;")
        .replace("#include <normal_fragment_maps>", FRAGMENT_NORMAL)
        .replace("#include <aomap_fragment>", "reflectedLight.indirectDiffuse *= vFigI.x; reflectedLight.indirectSpecular *= vFigI.x * vFigI.x; reflectedLight.directDiffuse *= 0.45 + 0.55 * vFigI.x; reflectedLight.directSpecular *= vFigI.x;");
      if (atmosphere) f = f.replace("#include <emissivemap_fragment>", FRAGMENT_GLOW);
      s.fragmentShader = f;
    };
    m.customProgramCacheKey = () => "crew-figure-6";
    return m;
  }

  _mesh() {
    const T = this.#T, g = new T.BufferGeometry(), U = this.uniforms;
    const add = (name, array, n, norm) => g.setAttribute(name, new T.BufferAttribute(array, n, norm));
    add("position", new Int16Array(12), 4, true); add("normal", new Int8Array(12).fill(127), 4, true); add("uv", new Uint16Array(6), 2, true);
    add("aSkin", new Uint8Array(12), 4, false); add("aWeight", new Uint8Array(12), 4, true); add("aInfo", new Uint8Array(12), 4, true);
    g.setIndex(new T.BufferAttribute(new Uint16Array([0, 1, 2]), 1));
    g.boundingSphere = new T.Sphere(new T.Vector3(), 2);
    const mesh = new T.BatchedMesh(ROWS, 3, 3, this.material);
    mesh.geometry.dispose(); mesh.geometry = g;
    const M = mesh._matricesTexture.image.data; // everybody's place is in the bones
    for (let i = 0; i < ROWS; i++) M[i * 16] = M[i * 16 + 5] = M[i * 16 + 10] = M[i * 16 + 15] = 1;
    mesh._matricesTexture.needsUpdate = true;
    if (mesh._indirectTexture) { const I = mesh._indirectTexture.image.data; for (let i = 0; i < I.length; i++) I[i] = i < ROWS ? i : 0; mesh._indirectTexture.needsUpdate = true; }
    mesh.name = "crew-figures"; mesh.frustumCulled = false; mesh.visible = false; mesh.castShadow = mesh.receiveShadow = true;
    const depth = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking });
    depth.onBeforeCompile = (s) => {
      s.uniforms.uFigBones = U.uFigBones;
      s.vertexShader = s.vertexShader.replace("#include <common>", VERTEX_PARS).replace("#include <begin_vertex>", `vec3 transformed = (figSkin(int(gl_DrawID)) * vec4(${AT}, 1.0)).xyz;`);
    };
    depth.customProgramCacheKey = () => "crew-figure-shadow-1";
    mesh.customDepthMaterial = depth;
    this._planes = new T.Frustum(); this._pv = new T.Matrix4(); this._ball = new T.Sphere(new T.Vector3(), 1.15); this._size = new T.Vector2();
    mesh.onBeforeRender = (renderer, scene, camera) => { this._upload(renderer); this._choose(renderer, camera, null); };
    mesh.onBeforeShadow = (renderer, object, camera, shadowCamera) => this._choose(renderer, camera, shadowCamera);
    return mesh;
  }

  /** Which step of whom is drawn in this pass: by the size on the screen; a shadow is content with less. */
  _choose(renderer, camera, light) {
    const mesh = this.mesh, starts = mesh._multiDrawStarts, counts = mesh._multiDrawCounts, view = light || camera;
    const end = this._shown ? CAP + this._shown : this.top;
    // A missing multi-draw extension turns every slot into a separate
    // draw. Keep draw IDs stable for both shaders, but skip empty tails.
    mesh._multiDrawCount = 0;
    if (!end) {
      if (!light) this.stats.triangles = this.stats.draws = 0;
      return;
    }
    this._planes.setFromProjectionMatrix(this._pv.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse));
    const e = camera.matrixWorld.elements, target = renderer.getRenderTarget(), high = target ? target.height : renderer.getDrawingBufferSize(this._size).y;
    const scale = high * 0.5 * camera.projectionMatrix.elements[5];
    let triangles = 0, draws = 0, close = NEAR;
    if (!light) { // how large the last of the few closest is
      const c = this._close; c.fill(0);
      for (let i = 0; i < this.top; i++) {
        const r = this.rows[i];
        if (!r.on) continue;
        let px = scale / Math.max(Math.hypot(r.x - e[12], r.y - e[13], r.z - e[14]), 0.3);
        for (let k = 0; k < FEW; k++) if (px > c[k]) { const was = c[k]; c[k] = px; px = was; }
      }
      close = Math.max(NEAR_FEW, Math.min(NEAR, c[FEW - 1]));
    }
    for (let i = 0; i < end; i++) {
      const held = i >= CAP, r = held ? this.held[i - CAP] : this.rows[i]; counts[i] = 0;
      if (!r.on || !this.parts) continue;
      this._ball.center.set(r.x, r.y, r.z); this._ball.radius = held ? 1.4 : 1.15;
      if (!this._planes.intersectsSphere(this._ball)) continue;
      const px = scale / Math.max(Math.hypot(r.x - e[12], r.y - e[13], r.z - e[14]), 0.3);
      let step;
      if (held) step = light || px < (r.step === 0 ? HELD_NEAR * BLEND : HELD_NEAR) ? 1 : 0;
      else if (light) { if (px < 9) continue; step = px > 60 ? 1 : 2; }
      else { step = px >= close ? 0 : px > MID ? 1 : 2; if (step > r.step && px > (r.step === 0 ? Math.min(NEAR, close) : MID) * BLEND) step = r.step; }
      if (!light) r.step = step;
      const p = this.parts[held ? BODIES * STEPS + r.body * FINE + step : r.body * STEPS + step];
      starts[i] = p.start * 4; counts[i] = p.count; triangles += p.count / 3; draws++;
      mesh._multiDrawCount = i + 1;
    }
    if (!light) { this.stats.triangles = triangles; this.stats.draws = draws; }
  }

  // ---------------------------------------------------------------- loading
  /** Starts fetching, or hands out what is under way: true once everything is here, false after a failure, which is tried again later. */
  load() {
    return this._coming ??= (typeof createImageBitmap === "function" ? startFirst().then(() => this._load()) : Promise.reject(new Error("no pictures here"))).then((done) => { this.failed = false; return done; }, (error) => {
      if (!this.failed) console.warn("[crew-figures]", error);
      this.failed = true;
      if (typeof createImageBitmap === "function" && !this._gone) this._later = setTimeout(() => { this._coming = null; this.load(); }, AGAIN);
      return false;
    });
  }

  async _load() {
    const T = this.#T, kit = this._kit ? null : unfold(await fetchPacked(`${this.files}.bin`, PATIENT)), have = this._have ??= new Map();
    if (kit) await new Promise((r) => setTimeout(r, 0));
    const pictures = [], open = async (at, layer, relief) => { // what has arrived stays, whatever happens to the rest
      const url = `${this.files}_${layer}${relief ? "_s" : ""}.webp`;
      if (!have.has(url)) {
        const answer = await get(url, PATIENT);
        if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
        have.set(url, await sized(await createImageBitmap(await answer.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" }), false, 640));
      }
      pictures[at] = { image: have.get(url), layer, relief };
    };
    try {
      // four at a time: on a telephone each answer takes a while, and until the last one is here the crews are jointed dolls
      const all = LAYERS * 2 + 1; let next = 0;
      const lane = async () => { while (next < all) { const i = next++; await open(i, i === all - 1 ? FACES : i >> 1, i < all - 1 && (i & 1) === 1); } };
      await Promise.all([lane(), lane(), lane(), lane()]);
    } catch (error) { if (kit) this._keep(kit); throw error; }
    if (this._gone) return false;
    if (kit) this._keep(kit);
    this._have = null;
    this._layers = { pictures, at: 0, color: this._array(pictures[0].image.width, LAYERS + 1, true), shape: this._array(pictures[1].image.width, LAYERS, false) };
    this.mesh.visible = true; // the pictures go up from its draw, one a frame
    return true;
  }

  /** The shapes stay in memory, also when a picture is missing or lost. */
  _keep(kit) {
    const T = this.#T, g = new T.BufferGeometry(), add = (name, array, n, norm) => g.setAttribute(name, new T.BufferAttribute(array, n, norm));
    add("position", kit.position, 4, true); add("normal", kit.normal, 4, true); add("uv", kit.uv, 2, true); add("aSkin", kit.skin, 4, false); add("aWeight", kit.weight, 4, true); add("aInfo", kit.info, 4, true);
    g.setIndex(new T.BufferAttribute(kit.index, 1)); g.boundingSphere = new T.Sphere(new T.Vector3(), 2);
    this._kit = { g, parts: kit.parts };
  }

  /** One picture a frame goes to the graphics card; with the last one the bodies are ready. */
  _upload(renderer) {
    const L = this._layers;
    if (!L) return;
    if (!this._canvas) { this._canvas = renderer.domElement; this._canvas?.addEventListener?.("webglcontextrestored", this._again); }
    if (!L.at) for (const t of [L.color, L.shape]) renderer.initTexture(t); // room for the smaller copies too, before they are switched off below
    const T = this.#T, i = L.at++, { image, layer, relief } = L.pictures[i], to = relief ? L.shape : L.color, from = new T.Texture(image);
    to.generateMipmaps = i >= L.pictures.length - 2; // the last of each kind
    this._at ??= new T.Vector3(); this._at.z = layer;
    renderer.copyTextureToTexture(from, to, null, this._at, 0);
    from.dispose();
    if (L.at < L.pictures.length) return;
    for (const p of L.pictures) p.image.close?.();
    const U = this.uniforms;
    if (U.uFigColor.value !== this._blank[0]) { U.uFigColor.value.dispose(); U.uFigShape.value.dispose(); }
    U.uFigColor.value = L.color; U.uFigShape.value = L.shape;
    if (this._kit.g !== this.mesh.geometry) { this.mesh.geometry.dispose(); this.mesh.geometry = this._kit.g; }
    this.parts = this._kit.parts;
    this._layers = null; this.ready = true;
  }

  /** The graphics card has forgotten everything: fetch the pictures again, from the cache of the browser. */
  restore() {
    if (!this.ready && !this._layers) return;
    this.ready = false; this._coming = null; this._layers = null;
    const U = this.uniforms; // let go without dispose(): their textures went with the old context
    U.uFigColor.value = this._blank[0]; U.uFigShape.value = this._blank[1];
    this.load();
  }

  // ---------------------------------------------------------------- people
  /** A body for somebody: { body 0..7, face 0 or 1, word, seed, suit [r, g, b, w], hat [r, g, b, w], dirt }. */
  wear(look) {
    if (!this.ready) return -1;
    const i = this.rows.findIndex((r) => !r.used);
    if (i < 0) return -1;
    const r = this.rows[i], s = look.seed, o = (i * WIDE + LOOK) * 4, d = this.data, part = (k) => { const x = Math.sin((s + 1) * (k * 127.1 + 311.7)) * 43758.5453; return x - Math.floor(x); };
    r.used = true; r.on = false; r.fresh = true; r.body = look.body; r.head = look.body * 2 + (look.face || 0); r.seed = s; r.step = 2; r.word = look.word; r.hat = look.hat[1]; r.fade = look.suit[0]; r.blink = 1 + part(1) * 4; r.talk = 0; r.time = part(8) * 60; r.wide = 0.955 + 0.10 * part(9); r.look = 0; r.gx = r.gy = 0; r.squint = 0.10 + 0.12 * part(7);
    // faces of the same person differ in width, length and how brown they are
    r.face[0] = 0.965 + 0.07 * part(2); r.face[1] = 0.975 + 0.05 * part(3); r.face[2] = 0.97 + 0.06 * part(4);
    const tan = 0.93 + 0.13 * part(5), skin = FACE_SKIN[r.head], hair = HAIR[r.head];
    d.set(look.suit, o);
    for (let k = 0; k < 3; k++) d[o + 4 + k] = skin[k] * tan;
    d[o + 7] = r.head + tan - 0.5;
    d.set(hair || (look.body === MEDIC || look.body === DOCTOR ? NO_HAIR : look.hat), o + 8);
    d[o + 12] = 0; d[o + 13] = 0; d[o + 14] = 0; d[o + 15] = look.dirt;
    d[o + 16] = look.body; d[o + 17] = look.word; d[o + 18] = s % 1; d[o + 19] = 0;
    this._count();
    return i;
  }

  /** @param pelvis frame of the pelvis (12 numbers at o), @param P the 20 angles, @param root frame at the feet (12 numbers at q), @param legs and base: see bones() */
  pose(i, frames, o, q, P, handL, handR, gazeX, gazeY, dt, legs = null, base = -1, handsReady = false, target = null, balance = !!target) {
    const r = this.rows[i], f = this._f, d = this.data, B = this._rest, k = handsReady || r.fresh ? 1 : 1 - Math.exp(-9 * dt);
    for (let n = 0; n < 12; n++) f[n] = frames[o + n];
    const s = Math.hypot(frames[q + 3], frames[q + 4], frames[q + 5]) || 1;
    for (let n = 0; n < 3; n++) { this._up[n] = frames[q + 3 + n] / s; this._ground[n] = frames[q + 9 + n]; }
    for (let n = 0; n < 5; n++) { r.hl[n] += (handL[n] - r.hl[n]) * k; r.hr[n] += (handR[n] - r.hr[n]) * k; }
    bones(f, P, r.hl, r.hr, this._ground, this._up, r.face, legs, base >= 0 ? frames : null, base, balance);
    for (let b = 0; b < 36; b += 12) widen(f, b, r.wide, 1, r.wide * 2 - 1); // slim ones and stout ones
    let w = i * WIDE * 4;
    for (let b = 0; b < NB; b++) {
      const a = b * 12;
      for (let c = 0; c < 3; c++) {
        const x = f[a + c], y = f[a + 3 + c], z = f[a + 6 + c];
        d[w++] = x * B[a] + y * B[a + 1] + z * B[a + 2]; d[w++] = x * B[a + 3] + y * B[a + 4] + z * B[a + 5]; d[w++] = x * B[a + 6] + y * B[a + 7] + z * B[a + 8];
        d[w++] = x * B[a + 9] + y * B[a + 10] + z * B[a + 11] + f[a + 9 + c];
      }
    }
    r.x = f[9] + f[3] * 0.05; r.y = f[10] + f[4] * 0.05; r.z = f[11] + f[5] * 0.05;
    // eyes: they go ahead of the head, jump now and then, and blink
    r.look -= dt; r.blink -= dt;
    if (r.look <= 0) { r.look = 0.5 + 2.4 * Math.random(); r.jx = (Math.random() - 0.5) * 0.7; r.jy = (Math.random() - 0.5) * 0.4; }
    if (r.blink < -0.17) r.blink = 2.8 + 3.2 * Math.random();
    // With a prescribed head pose the angle error goes to zero. Work
    // from the bridge of the nose on the *finished* head instead. Convert
    // the bearing to iris travel, with one elliptical limit for both axes.
    let drift = 1;
    if (target) {
      const b = 4 * 12, h = EYES[r.body][1] - (0.90 + WAIST + NECK);
      const dx = target[0] - f[b+9] - h * f[b+3] - 0.087 * f[b+6];
      const dy = target[1] - f[b+10] - h * f[b+4] - 0.087 * f[b+7];
      const dz = target[2] - f[b+11] - h * f[b+5] - 0.087 * f[b+8];
      const len = Math.hypot(dx, dy, dz);
      const z = (dx * f[b+6] + dy * f[b+7] + dz * f[b+8]) / (s * r.face[2]);
      // Let the head catch up before following a point behind the face.
      if (len > 0.10 * s && z > 0) {
        const x = (dx * f[b] + dy * f[b+1] + dz * f[b+2]) / (s * r.face[0]);
        const y = (dx * f[b+3] + dy * f[b+4] + dz * f[b+5]) / (s * r.face[1]);
        const u = 0.012 * x / (len * 0.005), v = 0.012 * y / (len * 0.0028);
        const weight = Math.min(1, 2.8 * z / len, (len / s - 0.10) * 9);
        const extent = Math.max(1, Math.hypot(u, v) / 0.95);
        gazeX += (u / extent - gazeX) * weight;
        gazeY += (v / extent - gazeY) * weight;
        drift -= 0.84 * weight;
      }
    }
    const j = r.fresh ? 1 : 1 - Math.exp(-28 * dt), l = (i * WIDE + LOOK + 3) * 4;
    r.gx += (clamp(gazeX + drift * (r.jx || 0), -1, 1) - r.gx) * j; r.gy += (clamp(gazeY + drift * (r.jy || 0), -1, 1) - r.gy) * j;
    d[l] = r.gx; d[l + 1] = r.gy; d[l + 2] = Math.max(r.squint, r.blink < 0 ? 1 - Math.abs(r.blink + 0.085) / 0.085 : 0);
    r.time += dt; r.talk = Math.max(0, r.talk - dt * 5); d[l + 8 - 1] = r.talk;
    r.on = true; r.fresh = false; this._dirty = true;
  }

  /** The mouth of somebody who has been posed moves as in speech. */
  talk(i) {
    const r = this.rows[i];
    if (!r?.on) return;
    const t = r.time, a = Math.abs(Math.sin(t * 9.1) * 0.7 + Math.sin(t * 14.3 + 1) * 0.5) * smooth(-0.25, 0.2, Math.sin(t * 1.7) + 0.5 * Math.sin(t * 0.63)); // words, and pauses to listen
    r.talk += (Math.min(1, a) - r.talk) * 0.5; this.data[(i * WIDE + LOOK + 4) * 4 + 3] = r.talk;
  }

  /** What they carry: true when it is drawn here and the simple one should not be. */
  thing(kind, m, o, follow = null) {
    if (!this.ready || this._things >= HELD) return false;
    const i = this._things++, h = this.held[i], d = this.data;
    h.follow = follow;
    if (h.body !== kind) {
      const l = ((CAP + i) * WIDE + LOOK) * 4;
      h.body = kind; h.step = 1; d.fill(1, l, l + 12); d[l + 3] = d[l + 7] = d[l + 11] = 0;
      d[l + 7] = -1; d[l + 12] = d[l + 13] = d[l + 14] = 0; d[l + 15] = 0.25; d[l + 16] = BODIES + kind; d[l + 17] = -1; d[l + 18] = 0.37 * kind; d[l + 19] = 0;
    }
    this._placeThing(i, m, o);
    this._dirty = true;
    return true;
  }

  /** Reposition an existing row after finish() and before its scheduled upload. */
  moveThing(follow, m, o) {
    for (let i = 0; i < this._shown; i++) if (this.held[i].follow === follow) {
      this._placeThing(i, m, o);
      return;
    }
  }

  _placeThing(i, m, o) {
    const h = this.held[i], d = this.data;
    let w = (CAP + i) * WIDE * 4;
    for (let c = 0; c < 3; c++) for (let k = 0; k < 4; k++) d[w++] = m[o + k * 4 + c];
    const z = h.body === THING.STRETCHER ? -0.92 : 0; // it hangs far to one side of its place
    h.x = m[o + 12] + m[o + 8] * z; h.y = m[o + 13] + m[o + 9] * z; h.z = m[o + 14] + m[o + 10] * z; h.on = true;
  }

  /** It goes where the bones of the hand have taken it since the last pose. */
  radio(i) {
    const m = this._m, L = this._mike, d = this.data, o = (i * WIDE + (B_ARM + 4) * 3) * 4;
    if (!this.rows[i]?.on) return false;
    this.talk(i);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) m[c * 4 + r] = d[o + r * 4] * L[c * 3] + d[o + r * 4 + 1] * L[c * 3 + 1] + d[o + r * 4 + 2] * L[c * 3 + 2] + (c === 3 ? d[o + r * 4 + 3] : 0);
    return this.thing(THING.RADIO, m, 0);
  }

  drop(i, keep) {
    const r = this.rows[i];
    if (!r) return;
    r.on = false; r.fresh = true;
    if (!keep) r.used = false;
    this._count();
  }

  _count() { let n = 0, top = 0; for (let i = 0; i < CAP; i++) if (this.rows[i].used) { n++; top = i + 1; } this.stats.rows = n; this.top = top; }

  finish() {
    this._shown = this._things; this._things = 0;
    if (this._dirty) { this.boneTex.needsUpdate = true; this._dirty = false; }
    this.mesh.visible = this.top > 0 || this._shown > 0 || !!this._layers || this.prewarm;
  }

  setPrewarm(on) { this.prewarm = !!on; this.finish(); }

  dispose() {
    this._gone = true; clearTimeout(this._later);
    this._canvas?.removeEventListener?.("webglcontextrestored", this._again);
    this.mesh.removeFromParent(); this.mesh.geometry.dispose(); this.mesh.dispose?.(); this.material.dispose(); this.mesh.customDepthMaterial.dispose(); this.boneTex.dispose();
    for (const u of ["uFigColor", "uFigShape", "uFigWords"]) this.uniforms[u].value?.dispose?.();
  }
}

const YELLOW = [0.80, 0.42, 0.018, 4.6]; // the suit of the recovery crew on the body of a marshal
/** Who works for whom: body and face. The first ones are meant for the job, the others help out in its colours. */
const PEOPLE = {
  MARSHAL: [[MAN, 0], [WOMAN, 0], [OLDER, 0], [MAN, 1], [WOMAN, 1], [OLDER, 1]], MEDIC: [[MEDIC, 0], [DOCTOR, 0], [MEDIC, 1], [DOCTOR, 1]],
  FIRE: [[FIRE, 0], [FIRE_B, 0], [FIRE, 1], [FIRE_B, 1]], RECOVERY: [[RECOVERY, 0], [RECOVERY, 1], [OLDER, 1], [MAN, 1], [OLDER, 0], [MAN, 0]],
};

/** The look of somebody new. No face appears twice while another one is free; after that everybody differs as much as possible from those who are there. */
export function crewLook(role, seed, variant = -1, rows = []) {
  let best = null, least = 1e9;
  if (role === "MEDIC" && variant < 0 && rows.some((r) => r.used && r.word === 4)) variant = 0; // one doctor is enough
  for (let k = 0; k < PEOPLE[role in PEOPLE ? role : "RECOVERY"].length * 2; k++) {
    const L = lookOf(role, seed, variant, k), head = L.body * 2 + L.face; let same = role === "RECOVERY" && L.body !== RECOVERY ? 0.5 : 0;
    for (const r of rows) if (r.used) {
      if ((r.head ?? r.body * 2) === head) same += 100;
      if (r.body === L.body) same += r.word === L.word ? 3 : 1;
      if (r.word === L.word && Math.abs(r.hat - L.hat[1]) < 0.05) same += 1;
    }
    if (same < least - 0.05) { least = same; best = L; }
  }
  return best;
}

/** Look by the role: which body and face, the word on the back, colours; another one for every `turn`. */
export function lookOf(role, seed, variant = -1, turn = 0) {
  const list = PEOPLE[role in PEOPLE ? role : "RECOVERY"], part = (k) => { const x = Math.sin((seed + Math.floor(turn / list.length) * 1.618 + 0.37) * (k * 269.5 + 183.3)) * 24634.6345; return x - Math.floor(x); };
  const at = list[(Math.floor(part(4) * (role === "RECOVERY" ? 3 : list.length)) + turn) % list.length], fade = 0.86 + 0.24 * part(1), h = part(5 + turn % 3);
  const L = { body: at[0], face: at[1], word: 0, seed: seed * 997, suit: [fade, fade * (0.94 + 0.12 * part(2)), fade, 0], hat: [1, 1, 1, 0], dirt: 0.15 + 0.85 * part(3) ** 2 };
  if (role === "MARSHAL") {
    if (h > 0.62) L.hat = h > 0.86 ? [0.86, 0.50, 0.01, 1.15] : [0.86, 0.13, 0.003, 0.80]; // most helmets are white, some orange, a few yellow
  } else if (role === "MEDIC") {
    L.word = 1; L.dirt *= 0.6;
    if (variant === 1 || (variant < 0 && part(6) > 0.7)) { L.word = 4; L.suit = [0.012, 0.045, 0.135, 11.5]; }
  } else if (role === "FIRE") {
    L.word = 2;
    if (variant === 1) L.suit = [0.34, 0.014, 0.012, 38];
    if (h > 0.45) L.hat = h > 0.75 ? [0.80, 0.52, 0.02, 22] : [0.42, 0.015, 0.012, 26];
  } else {
    L.word = 3;
    if (L.body !== RECOVERY) L.suit = [YELLOW[0] * fade, YELLOW[1] * fade, YELLOW[2], YELLOW[3]];
    if (h > 0.4) L.hat = h > 0.7 ? [0.9, 0.38, 0.01, 1.1] : [0.86, 0.13, 0.003, 0.80];
  }
  return L;
}
