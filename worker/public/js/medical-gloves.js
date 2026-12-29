// Finger motion for hands whose wrist path is authored in the medical scene.
// Angles follow crew-figures.js. Keep one output per glove so the near model
// and the simple crowd shader read the same pose, even after a cut.
import { AT } from "./driver-figure.js";
import { HANDS, wheelGrip } from "./crew-figures.js";
import { ease } from "./medical-people.js";
import { armFrom, armTo, wristFrame, bodyCapsules, gloveContacts, inForearm, shoulderAt, BODY, CLOSE_PIECES } from "./crew-space.js";

const clip = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
const smooth = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
const aim = new Float64Array(3);
const goal = new Float64Array(5);
// Settle against the round of a padded shoulder from below the hoop.
const SHOULDER = [1.4, 0.95, -0.12, -0.2, -0.1];
// Rest the fingers against the leg, leaving the thumb open beside it.
const SUPPORT = [HANDS.FLAT[0], HANDS.FLAT[1], 0.03, -0.06, -0.47];

// Cup a sleeve from below. The arm points up on the way in and the
// fingers lie along the underside of the sleeve. Roll the palm toward
// world up, then take the slope out of the wrist.
const up = new Float64Array(3);
function cradle(p, side, h, out) {
  up.set(h.at);
  up[1] += p.scale;
  const v = inForearm(p.P, side, p.x, p.y, p.z, p.yaw, p.scale, up, aim);
  out[0] = clip(Math.atan2(-v[2], -side * v[0]), -1.48, 1.48);
  out[1] = clip(Math.atan2(-v[1] - BODY.FARM, Math.hypot(v[0], v[2])), -0.48, 0.94);
  out[2] = 0.18;
  out[3] = 0.27;
  out[4] = -0.47;
}

// armTo works from a standing root. Offset that root to put its
// shoulder exactly on the shoulder in the final walking frame.
function shoulderRoot(a, torso, side) {
  const f = a.fr;
  shoulderAt(a.fin, side, 0, 0, 0, a.yaw, a.scale, aim);
  for (let j = 0; j < 3; j++) aim[j] = f[torso + 9 + j] + side * BODY.SH_X * f[torso + j] + BODY.SH_Y * f[torso + 3 + j] - aim[j];
}

// The trigger and board handles both run between the curled fingers
// and the pad of the thumb. Iterate after the arm has turned because
// the offset from the wrist turns with it.
const gripRoot = {};
export function grasp(a, torso, i, target, twist) {
  const side = i ? -1 : 1, P = a.fin, hand = i ? a.rightHand : a.leftHand;
  shoulderRoot(a, torso, side);
  const x = aim[0], y = aim[1], z = aim[2];
  gripRoot.x = x; gripRoot.y = y; gripRoot.z = z;
  gripRoot.scale = a.scale; gripRoot.yaw = a.yaw;
  aim.set(target);
  for (let pass = 0; pass < 3; pass++) {
    armTo(P, side, x, y, z, a.yaw, a.scale, aim[0], aim[1], aim[2], twist);
    if (pass === 2) break;
    gloveContacts(gripRoot, P, side, hand, contact);
    for (let j = 0; j < 3; j++) aim[j] += target[j] - (contact[j] + contact[j + 6]) * 0.5;
  }
}

// Flatten the palms over the tyre. The thumb stays clear of the raised
// shoulder of the tread instead of taking the whole load.
const TREAD = [0.94, 0.13, 0.12, 0.10, -0.69];

// Blend onto a grip only after the hand is clear of the cockpit rim.
export function settleGrip(a, torso, i, point, t, handle = null, time) {
  const f = handle ? t : smooth(2 * t - 1);
  if (!f) return;
  const P = a.fin, side = i ? -1 : 1, j = 5 + i * 3;
  const pitch = P[j], swing = P[j + 1], flex = P[j + 2], twist = P[18 + i];
  if (handle) {
    const hand = i ? a.rightHand : a.leftHand;
    hand[0] += f * (handle.roll - hand[0]);
    hand[1] += f * (0.22 - hand[1]);
    // On a cross-body reach armTo can force a tucked elbow outward.
    // Ease it back through the available arc as the load comes up.
    // Limit the pole before solving so the fingers keep their hold.
    let turn = handle.turn ?? twist;
    // A separate, guided swing carries the low handle round the hip.
    const tucked = handle.turn < 0 && !handle.passAhead;
    if (tucked && t < 1) turn = Math.max(turn, twist * (1 - t));
    if (tucked && time >= handle.reachTime)
      turn = Math.max(turn, handle.reachTurn - 3.2 * (time - handle.reachTime));
    grasp(a, torso, i, point, turn);
    if (tucked) {
      handle.reachTime = time;
      handle.reachTurn = P[18 + i];
    }
  } else {
    shoulderRoot(a, torso, side);
    armTo(P, side, aim[0], aim[1], aim[2], a.yaw, a.scale, point[0], point[1], point[2], twist);
  }
  if (t < 1) blendArm(P, i, pitch, swing, flex, twist, f);
  if (handle?.arcBack && t < 1) guideHoop(a, torso, i, handle, 4 * .095 * f * (1 - f), 4 * .125 * f * (1 - f));
}

export function easeCarry(P, i, grip, time) {
  const j = 5 + 3 * i, dt = time - grip.lastHold;
  if (dt > 0 && dt < 0.1) {
    const step = Math.abs(P[j + 2] - grip.lastBend);
    if (step > 6.5 * dt)
      blendArm(P, i, grip.lastPitch, grip.lastSwing, grip.lastBend, grip.lastTurn, 6.5 * dt / step);
  }
  grip.lastHold = time;
  grip.lastPitch = P[j];
  grip.lastSwing = P[j + 1];
  grip.lastBend = P[j + 2];
  grip.lastTurn = P[18 + i];
}
export function guideHoop(a, torso, i, handle, sideLift, upLift, arc = null, lead = 0, forward = 0) {
  // Ease above the hoop. Resolve the elbow around the shoulder and
  // hand axis, keeping its original pole and both segment lengths.
  const side = i ? -1 : 1, P = a.fin, yaw = a.yaw, s = a.scale;
  shoulderRoot(a, torso, side);
  const x = aim[0], y = aim[1], z = aim[2];
  const C = handle.caps ??= new Float64Array(16 * 7);
  bodyCapsules(P, x, y, z, yaw, s, C);
  const j = 7 * (5 + i * 3);
  const ex = C[j], ey = C[j + 1], ez = C[j + 2];

  if (arc !== null) {
    // Elbows already outside the hoop withdraw under it before lifting.
    if (handle.outer === undefined) {
      const tmp = new Float64Array(3);
      handle.frame.into(tmp, [ex, ey, ez]);
      handle.outer = Math.abs(tmp[0]) > .294;
    }
    if (!arc && (!lead || handle.outer)) return;
    if (!handle.outer) {
      const pt = C.subarray(0, 3);
      pt[0] = C[j + 3];
      pt[1] = C[j + 4];
      pt[2] = C[j + 5];
      handle.frame.into(aim, pt);
      arc *= smooth((aim[1] - 0.27) / 0.2);
      if (!arc && (!lead || handle.outer)) return;
    }
    sideLift = arc * (handle.outer ? 0.117 : -0.078 * smooth((Math.abs(aim[0]) - .105) / .082));
    upLift = arc * (handle.outer ? -0.059 : 0.023);
    forward = arc * (handle.outer ? 0.077 : 0.11);
  }
  const A = handle.arcBack ?? handle.passAhead, sideway = A.side * sideLift;
  const hx = A.s * forward + A.c * sideway + ex + (C[j + 3] - ex) * BODY.FARM / .23;
  const hy = ey + (C[j + 4] - ey) * BODY.FARM / .23 + upLift;
  const hz = A.c * forward - A.s * sideway + ez + (C[j + 5] - ez) * BODY.FARM / .23;
  const X = C[j - 7], Y = C[j - 6], Z = C[j - 5];
  const dx = hx - X, dy = hy - Y, dz = hz - Z, d = Math.hypot(dx, dy, dz);
  const u = BODY.UARM * s, v = BODY.FARM * s;
  if (d > .02) {
    const k = ((ex - X) * dx + (ey - Y) * dy + (ez - Z) * dz) / (d * d);
    let px = ex - X - dx * k, py = ey - Y - dy * k, pz = ez - Z - dz * k;
    if (lead && !handle.outer) {
      // Rotate on a real elbow circle, never choose a new pole across its centre.
      const turn = side * 1.026 * lead, a = Math.cos(turn), b = Math.sin(turn) / d;
      const ax = px, ay = py, az = pz;
      px = a * ax + b * (dy * az - dz * ay);
      py = a * ay + b * (dz * ax - dx * az);
      pz = a * az + b * (dx * ay - dy * ax);
    }
    const h = (u * u - v * v + d * d) / (2 * d);
    const r = Math.sqrt(Math.max(0, u * u - h * h)) / Math.max(Math.hypot(px, py, pz), 1e-6);
    armFrom(P, side, x, y, z, yaw, s,
      X + dx * h / d + px * r, Y + dy * h / d + py * r, Z + dz * h / d + pz * r, hx, hy, hz);
  }
}

function blendArm(P, i, pitch, swing, flex, twist, f) {
  const j = 5 + i * 3;
  // Blend in as he takes the last step. Follow the shorter arc through
  // the wrap in either upper arm angle.
  const dx = P[j] - pitch, dy = P[18 + i] - twist;
  P[j] = pitch + f * Math.atan2(Math.sin(dx), Math.cos(dx));
  P[j + 1] = swing + f * (P[j + 1] - swing);
  P[j + 2] = flex + f * (P[j + 2] - flex);
  P[18 + i] = twist + f * Math.atan2(Math.sin(dy), Math.cos(dy));
}

// Keep the centre of the bent palm on its contact when the planted
// foot shifts the shoulders. Both renderers use these final angles.
const caps = new Float64Array(16 * 7);
export function supportPalm(a, torso, i, point, t = 1, sleeve = null) {
  if (t <= 0.52) return;
  const P = a.fin, side = i ? -1 : 1, s = a.scale, yaw = a.yaw, j = 5 + i * 3;
  const pitch0 = P[j], swing = P[j + 1], flex = P[j + 2];
  shoulderRoot(a, torso, side);
  const x = aim[0], y = aim[1], z = aim[2], o = (5 + i * 3) * 7;
  const twist = P[18 + i], grip = i ? a.rightHand : a.leftHand;
  gripRoot.x = x; gripRoot.y = y; gripRoot.z = z;
  gripRoot.yaw = yaw; gripRoot.scale = s;
  if (sleeve) {
    bodyCapsules(P, x, y, z, yaw, s, caps);
    // Keep the plane picked by the collision solver. A fixed twist
    // can put the elbow on the other side as the arm reaches sideways.
    const ax = caps[o] - caps[o - 7], ay = caps[o + 1] - caps[o - 6], az = caps[o + 2] - caps[o - 5];
    const bx = caps[o + 3] - caps[o], by = caps[o + 4] - caps[o + 1], bz = caps[o + 5] - caps[o + 2];
    pole[0] = ay*bz - az*by; pole[1] = az*bx - ax*bz; pole[2] = ax*by - ay*bx;
    for (let i = 0; i < 3; ++i) pole[3 + i] = caps[o - 7 + i];
  }
  solvePalm(P, side, twist, grip[1], o, point, sleeve);
  if (sleeve) {
    aim.set(point);
    gloveContacts(gripRoot, P, side, grip, contact);
    if (followSleeve(point, sleeve)) {
      solvePalm(P, side, twist, grip[1], o, aim, sleeve);
      gloveContacts(gripRoot, P, side, grip, contact);
    }
    if (touchSleeve(sleeve))
      solvePalm(P, side, twist, grip[1], o, aim, sleeve);
  }
  if (t < 1) blendArm(P, i, pitch0, swing, flex, twist, smooth((t - 0.52) / 0.48));
}

const pole = new Float64Array(6);
// Place the elbow in the saved arm plane, then reconstruct both
// rotations. At full extension fall back to the authored twist.
function foldArm(P, side, tx, ty, tz) {
  const { x, y, z, yaw, scale: s } = gripRoot;
  const dx = tx - pole[3], dy = ty - pole[4], dz = tz - pole[5];
  const ex = dy*pole[2] - dz*pole[1], ey = dz*pole[0] - dx*pole[2], ez = dx*pole[1] - dy*pole[0];
  const size = Math.hypot(ex, ey, ez);
  if (size <= 1e-7) return false;
  const d = Math.hypot(dx, dy, dz);
  const l = clip(d, 0.16 * s, (BODY.UARM + BODY.FARM - 0.004) * s);
  const mid = (l*l + s*s * (BODY.UARM**2 - BODY.FARM**2)) / (2 * l);
  const r = Math.sqrt(Math.max(0, (BODY.UARM*s)**2 - mid*mid)) / size;
  armFrom(P, side, x, y, z, yaw, s,
    pole[3] + mid*dx/d + r*ex, pole[4] + mid*dy/d + r*ey, pole[5] + mid*dz/d + r*ez,
    pole[3] + l*dx/d, pole[4] + l*dy/d, pole[5] + l*dz/d);
  return true;
}

// On a steep crossfall one hand holds the shoulder pad while the other
// supports the front of the vest or the driver's folded arms. The room
// solves the reach first. Finish the hold in the moving chest frame.
export function shoulderHold(scene, rear, far) {
  const side = far ? -scene.at.side : scene.at.side;
  const x = side * (rear ? .194 : far ? .153 : .164);
  const y = rear ? .270 : far ? .150 : .139;
  const z = rear ? .046 : far ? .142 : .148;
  const normal = rear ? [x - side * .10, y - 1, z] : far ? [x + side * .085, y, z - 1] : null;
  const guide = rear ? [side * .36, .34, .16] : far ? [side * .345, .025, .316] : [side * .331, .066, .278];
  return {
    frame: scene.m.frames[AT.CHEST], car: scene.m.frames[AT.CAR], passAhead: scene.at,
    rear, far, side, point: [x, y, z], normal, guide, last: new Float64Array(9), pressed: false,
  };
}

const strap = new Float64Array(3), inward = new Float64Array(3), elbow = new Float64Array(3);
const unrolled = new Float64Array(5);

function pressShoulder(a, torso, i, hold, hand) {
  const { frame, point, normal, guide, rear } = hold;
  const side = i ? -1 : 1, P = a.fin, o = (5 + 3*i) * 7;
  frame.out(strap, point);
  if (normal) frame.out(inward, normal);
  shoulderRoot(a, torso, side);
  gripRoot.x = aim[0]; gripRoot.y = aim[1]; gripRoot.z = aim[2];
  gripRoot.yaw = a.yaw; gripRoot.scale = a.scale;
  bodyCapsules(P, aim[0], aim[1], aim[2], a.yaw, a.scale, caps);
  // Keep the near elbow under the bar in the cleared plane. The other
  // elbows follow the rising shoulders instead of dropping into the rim.
  for (let j = 0; j < 3; j++) pole[j + 3] = caps[o - 7 + j];
  frame.out(elbow, guide);
  const ax = elbow[0] - pole[3], ay = elbow[1] - pole[4], az = elbow[2] - pole[5];
  const bx = strap[0] - pole[3], by = strap[1] - pole[4], bz = strap[2] - pole[5];
  pole[0] = ay*bz - az*by; pole[1] = az*bx - ax*bz; pole[2] = ax*by - ay*bx;
  let tx = strap[0], ty = strap[1], tz = strap[2];
  hand[2] = rear ? .02 : normal ? -.11 : -.115;
  hand[3] = rear ? .07 : normal ? -.10 : -.11;
  hand[4] = .08;
  if (hold.high) {
    hand[2] += .20 * hold.high;
    hand[3] += .25 * hold.high;
    hand[4] -= .02 * hold.high;
  }
  // The point on the palm moves as the wrist turns. Correct the error
  // against that point, not the centre of a closed fist inside the suit.
  for (let pass = 0; pass < 4; ++pass) {
    if (!foldArm(P, side, tx, ty, tz))
      armTo(P, side, gripRoot.x, gripRoot.y, gripRoot.z, a.yaw, a.scale, tx, ty, tz, P[18+i]);
    if (normal) {
      wristFrame(gripRoot, P, side, unrolled, glove);
      const x = inward[0] - strap[0], y = inward[1] - strap[1], z = inward[2] - strap[2];
      const u = x*glove[0] + y*glove[1] + z*glove[2];
      const v = x*glove[3] + y*glove[4] + z*glove[5];
      const w = x*glove[6] + y*glove[7] + z*glove[8];
      hand[0] = clip(Math.atan2(-w, -side*u), -1.52, 1.52);
      hand[1] = clip(Math.atan2(-v, Math.hypot(u,w)) - .57 * (hold.high ?? 0), -.53, 1.22);
    } else {
      hand[0] = -.8; hand[1] = 1.1;
    }
    if (pass < 3) {
      gloveContacts(gripRoot, P, side, hand, contact);
      tx += strap[0] - contact[0]; ty += strap[1] - contact[1]; tz += strap[2] - contact[2];
    }
  }
}

// Keep the fingers on the cockpit lip as the driver rises. Lift them
// off the lip before releasing the wrist for the reach over the hoop.
export function braceLip(a, torso, i, hold, time, travel) {
  const P = a.fin, j = 5 + 3*i, hand = i ? a.rightHand : a.leftHand, saved = hold.last;
  const reach = hold.far ? 0 : smooth((a.scale - .95) / .06);
  const end = hold.far ? .395 : .65 + .10 * reach;
  if (travel >= end) return;
  const slide = .056 * ease((time - 2.20) / 1.80);
  const off = ease(travel / (hold.far ? .205 : .28));
  const sign = hold.sign;
  // A longer forearm comes down past the lip. Raise the palm and
  // curve the fingers to meet its rounded edge.
  const extra = hold.far ? smooth((a.scale - 1.01) / .025) : 0;
  hold.point[0] = sign * (.321 + (hold.far ? 0 : .14) * off);
  hold.normal[0] = hold.point[0] + sign * (hold.far ? .68 + .32 * extra : 1.05);
  hold.normal[2] = hold.point[2] = .286 + slide;
  hold.point[1] = .468 + .017 * extra - .115 * slide + (hold.far ? .055 : .20) * off;
  hold.normal[1] = hold.point[1] - 1;
  saved[0] = P[j]; saved[1] = P[j+1]; saved[2] = P[j+2]; saved[3] = P[18+i];
  saved.set(hand, 4);
  pressShoulder(a, torso, i, hold, hand);
  hand[2] = .10 + .18 * extra; hand[3] = .7 * hand[2]; hand[4] = .14;
  if (travel > 0) {
    const u = ease(travel / end);
    blendArm(P, i, saved[0], saved[1], saved[2], saved[3], 1 - u);
    for (let h = 0; h < 5; h++) hand[h] += (saved[4+h] - hand[h]) * u;
    if (!hold.far) {
      // Move forward as well as out to leave the adjacent bearer's elbow clear.
      const lift = reach * ease((travel - .24) / .22) * (1 - ease((travel - .52) / .23));
      if (lift) guideHoop(a, torso, i, hold, 0.05 * lift, .015 * lift, null, 0, 0.2 * lift);
    }
  }
}

// Move each hand independently from the driver's shoulder, through the
// narrow space below the hoop, onto the tub and up to the board. These
// are the centres of the palm pad and guides for the folded elbow,
// in the unmirrored car frame. Both grips point down on the tub.
const rearHand = {
  // The firefighter slides farther back along the rising cockpit
  // edge so the fingertips stay down as his elbow tucks in.
  rest: [.432, .504, -.140], farRest: [.405, .511, -.063], restPole: [.644, .503, -.106],
  approach: [.431, .553, -.313], raisedPole: [.648, .435, -.259],
  clear: [0, .059, .006], duration: .40, up: .71, rise: .56,
  take: 1.326, turn: .32, begin: 1.23, peak: 1.462, end: 1.774, over: [.045, .077, -.044],
};
const forwardHand = {
  rest: [.416, .480, .107], restPole: [.651, .494, .062],
  approach: [.487, .617, .050], raisedPole: [.653, .520, -.119],
  clear: [.031, -.032, .039], duration: .55, up: 2.046, rise: .51,
  take: 2.315, turn: .52, begin: 2.07, peak: 2.53, end: 2.95, over: [.066, .123, -.058],
};
const shoulderPoint = new Float64Array(3), anchor = new Float64Array(3);
const handoff = {
  point: new Float64Array(3), normal: new Float64Array(3), guide: new Float64Array(3),
  frame: null, rear: false,
};

function place(out, hold, local, first, next, s, rise, dip, clear, down) {
  hold.frame.out(shoulderPoint, local);
  handoff.frame.into(anchor, shoulderPoint);
  for (let k = 0; k < 3; k++) {
    const v = s * (first[k] - (k === 1 ? down : 0)) + rise * (next[k] - first[k]) + dip * clear[k];
    out[k] = (1 - s) * anchor[k] + (k ? v : hold.side * v);
  }
}

function moveToRim(a, torso, i, hold, age, path, hand) {
  const P = a.fin, j = 5 + 3*i, saved = hold.last;
  const t = smooth((age - path.take) / path.turn);
  if (t >= 1) return;
  if (t > 0) {
    saved[0] = P[j]; saved[1] = P[j+1]; saved[2] = P[j+2]; saved[3] = P[18+i];
    saved.set(hand, 4);
  }
  const s = smooth((age - .03) / path.duration), dip = Math.sin(Math.PI * s);
  const rise = smooth((age - path.up) / path.rise);
  handoff.frame = hold.car;
  handoff.rear = hold.rear;
  const rest = hold.rear && hold.far ? path.farRest : path.rest;
  place(handoff.point, hold, hold.point, rest, path.approach, s, rise, dip, path.clear, 0);
  place(handoff.normal, hold, hold.normal, rest, path.approach, s, rise, dip, path.clear, 1);
  place(handoff.guide, hold, hold.guide, path.restPole, path.raisedPole, s, rise, 0, path.clear, 0);
  pressShoulder(a, torso, i, handoff, hand);
  if (t > 0) {
    blendArm(P, i, saved[0], saved[1], saved[2], saved[3], 1 - t);
    for (let k = 0; k < 5; k++) hand[k] += t * (saved[4 + k] - hand[k]);
  }
}

// Settle the palm against the driver. The rear hands and the
// far helper's other hand pass over the lip. The near helper's other
// glove goes to the handle underneath the adjacent forearm.
export function seatShoulder(a, torso, i, hold, time, t, handle) {
  const P = a.fin, j = 5 + 3*i, hand = i ? a.rightHand : a.leftHand, saved = hold.last;
  if (hold.start === undefined) {
    // Bring the uphill forearm over the lip before loading the shoulder.
    // Slide down the pad as the chest rises, tucking the elbow under the hoop.
    if (hold.far && !hold.rear) {
      const high = 1 - smooth((time - 2.15) / .49);
      hold.high = high;
      hold.point[0] = hold.side * (.153 - .008 * high);
      hold.point[2] = .142 + .002 * high;
      hold.normal[0] = hold.point[0] + hold.side * .085;
      hold.normal[2] = hold.point[2] - 1;
      hold.point[1] = hold.normal[1] = .150 + .085 * high;
      hold.guide[0] = hold.side * (.345 - .185 * high);
      hold.guide[1] = .025 + .070 * high;
    }
    pressShoulder(a, torso, i, hold, hand);
    saved[0] = P[j]; saved[1] = P[j+1]; saved[2] = P[j+2]; saved[3] = P[18+i];
    saved.set(hand, 4);
    hold.pressed = true;
  } else if (hold.rear || hold.far) {
    const path = hold.rear ? rearHand : forwardHand, age = time - hold.start;
    if (age < 0 || age >= path.end) return;
    moveToRim(a, torso, i, hold, age, path, hand);
    if (handle && age > path.begin) {
      const w = ease((age - path.begin) / (path.peak - path.begin)) *
        (1 - ease((age - path.peak) / (path.end - path.peak)));
      const d = path.over;
      guideHoop(a, torso, i, hold, (hold.far ? -1 : 1) * d[0] * w, d[1] * w, null, 0, d[2] * w);
    }
  } else if (hold.pressed && t < .33) {
    const u = ease(t / .33);
    blendArm(P, i, saved[0], saved[1], saved[2], saved[3], u);
    for (let h = 0; h < 5; h++) hand[h] = saved[4+h] + u * (hand[h] - saved[4+h]);
  }
}

function solvePalm(P, side, twist, bend, o, point, sleeve) {
  const { x, y, z, yaw, scale: s } = gripRoot;
  let tx = point[0], ty = point[1], tz = point[2];
  // armTo aims 55 mm beyond the wrist along the forearm. Subtract
  // the displacement from flexing that last 55 mm, then refine once.
  for (let k = 0; k < 3; ++k) {
    if (!sleeve || !foldArm(P, side, tx, ty, tz))
      armTo(P, side, x, y, z, yaw, s, tx, ty, tz, twist);
    if (k === 2) break;
    bodyCapsules(P, x, y, z, yaw, s, caps);
    const dx = caps[o + 3] - caps[o], dy = caps[o + 4] - caps[o + 1], dz = caps[o + 5] - caps[o + 2];
    const run = Math.hypot(dx, dz) || 1e-6, pitch = Math.atan2(dy, run), palm = 0.055 * s;
    const offset = palm * (Math.cos(pitch) - Math.cos(pitch - bend)) / run;
    tx = point[0] + offset * dx;
    ty = point[1] + palm * (Math.sin(pitch) - Math.sin(pitch - bend));
    tz = point[2] + offset * dz;
  }
}

// Test the pad, first joint and tip against the outside of the moving
// sleeve. The fingers wrap below it, so a small amount of the radial
// distance still counts where the contact turns away from the palm.
function followSleeve(point, sleeve) {
  const a = sleeve.arm.elbow, b = sleeve.arm.wrist;
  const u = b[0] - a[0], v = b[1] - a[1], w = b[2] - a[2], length2 = u*u + v*v + w*w;
  if (length2 < 1e-6) return false;
  const x = point[0] - a[0], y = point[1] - a[1], z = point[2] - a[2];
  const t = (x*u + y*v + z*w) / length2;
  const d = Math.max(0.03, Math.hypot(x - t*u, y - t*v, z - t*w));
  const nx = (x - t*u) / d, ny = (y - t*v) / d, nz = (z - t*w) / d;
  let clearance = Infinity;
  for (let j = 0; j < 9; j += 3) {
    const dx = contact[j] - a[0], dy = contact[j + 1] - a[1], dz = contact[j + 2] - a[2];
    const along = (dx*u + dy*v + dz*w) / length2;
    const radius = Math.hypot(dx - along*u, dy - along*v, dz - along*w);
    clearance = Math.min(clearance, 0.67 * (dx*nx + dy*ny + dz*nz) + 0.33 * radius);
  }
  // The near hand cups the cuff, the other supports the elbow from below.
  const error = (sleeve.cuff ? 0.073 : 0.046) - clearance;
  if (Math.abs(error) < 0.003) return false;
  const move = clip(0.78 * error, -0.044, 0.052);
  aim[0] = point[0] + nx * move;
  aim[1] = point[1] + ny * move;
  aim[2] = point[2] + nz * move;
  return true;
}

// The fingers can land beside the rounded end of a sleeve, particularly
// as the elbow straightens. Close the remaining distance to the nearest
// pad, limiting both the pull in and the correction for an embedded tip.
function touchSleeve(sleeve) {
  const a = sleeve.arm.elbow, b = sleeve.arm.wrist;
  const x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2], length2 = x*x + y*y + z*z;
  if (length2 < 1e-6) return false;
  let d = Infinity, u, v, w;
  for (let j = 0; j < 9; j += 3) {
    const dx = contact[j] - a[0], dy = contact[j + 1] - a[1], dz = contact[j + 2] - a[2];
    const t = clip((x*dx + y*dy + z*dz) / length2, 0, 1);
    const r = Math.hypot(dx - t*x, dy - t*y, dz - t*z);
    if (r < d) {
      d = r; u = dx - t*x; v = dy - t*y; w = dz - t*z;
    }
  }
  const error = (sleeve.cuff ? 0.074 : 0.054) - d;
  if (Math.abs(error) < 0.004 || d < 0.003) return false;
  const shift = clip(error * 0.86, -0.04, 0.03) / d;
  aim[0] += shift * u; aim[1] += shift * v; aim[2] += shift * w;
  return true;
}

// Brace from above, curling the fingertips under the far edge of the halo.
function rail(p, side, h, out) {
  up.set(h.at);
  up[1] -= p.scale;
  const v = inForearm(p.P, side, p.x, p.y, p.z, p.yaw, p.scale, up, aim);
  out[0] = clip(Math.atan2(-v[2], -side * v[0]), 0.32, 1.55);
  out[1] = -0.27;
  out[2] = 0.93;
  out[3] = 1.07;
  out[4] = 0.38;
}

function cup(p, side, center, out) {
  const v = inForearm(p.P, side, p.x, p.y, p.z, p.yaw, p.scale, center, aim);
  // The contact point is 55 mm along the palm from the model's wrist.
  // Roll the forearm to face the shell, then bend the hand so the point
  // nearest the centre falls on the palm. Bound both angles. When reaching
  // straight into the helmet, avoid a flip across the forearm axis.
  const x = -side * v[0], y = -v[1] - 0.235, z = -v[2];
  const turn = clip(Math.atan2(z, Math.max(0.029, x)), -1.40, 1.49);
  const run = Math.max(0.018, Math.cos(turn) * x + Math.sin(turn) * z);
  const bend = Math.atan2(y, run) - Math.asin(Math.min(0.90, 0.055 / Math.hypot(run, y)));
  const contact = 1 - smooth((Math.hypot(x, y, z) - 0.155) / 0.09);
  out[0] = turn;
  // Allow wrist extension over the crown. Open the fingers first
  // when a straight reach would fold the tips into the visor.
  out[1] = clip(bend, -0.38, 1.24);
  const open = smooth((bend - 0.66) / 0.34);
  const reach = smooth((bend - 0.83) / 0.34);
  out[2] = (0.08 + 0.21 * contact) * (1 - open) - 0.12 * reach;
  out[3] = (0.07 + 0.17 * contact) * (1 - open) - 0.14 * reach;
  out[4] = -0.12 + 0.12 * contact;
}

// Helmet shell measured from its interior centre. The rear spoiler
// projects past the dome. Blend into that ridge without a hard step.
function shellRadius(x, y, z) {
  const dome = 1 / Math.hypot(x / 0.136, y / 0.158, z / 0.173);
  if (z >= 0) return dome;
  const ridge = smooth((y - 0.27) / 0.31) * smooth((0.83 - y) / 0.24);
  return dome - 0.011 * z + 0.042 * ridge * smooth((-z - 0.21) / 0.60);
}

const contact = new Float64Array(9), point = new Float64Array(3);
const SHELL_RATE = 7.2;
// The clearance solver may swing an elbow partway round the wrist.
// Measure the glove on that final arm and keep the normal wrist rate
// limit on the correction, including while the head crosses the halo.
function followShell(scene, p, side, out) {
  // The forearm can turn faster than the wrist. Probe the roll that
  // the glove can actually reach this frame rather than its future roll.
  const h = p.hands[side > 0 ? 0 : 1], roll = out[0], rate = SHELL_RATE * p.dt;
  if (h.posed) out[0] = h.glove[0] + clip(roll - h.glove[0], -rate, rate);
  gloveContacts(p, p.P, side, out, contact);
  out[0] = roll;
  let gap = Infinity;
  for (let j = 0; j < 9; j += 3) {
    scene.world(contact[j], contact[j + 1], contact[j + 2], point);
    scene.m.frames[AT.HELMET].into(point, point);
    const x = point[0], y = point[1] - 0.045, z = point[2] - 0.005;
    const r = Math.hypot(x, y, z) || 1e-6;
    gap = Math.min(gap, r - shellRadius(x / r, y / r, z / r));
  }
  // Glove padding gives slightly. Open the knuckles at higher pressure
  // and extend the wrist just enough to clear the rear edge.
  const easeOff = smooth((-gap - 0.005) / 0.033);
  const room = 0.226 + 0.224 * smooth((0.14 - out[1]) / 0.52);
  // If the moving helmet draws the hand away, let the fingers reach
  // by straightening the wrist. Use the closest of all three contacts,
  // so a planted fingertip never gets driven through the shell.
  const reach = smooth((gap - 0.036) / 0.024);
  out[1] = clip(out[1] + room * easeOff - 0.40 * reach, -0.50, 1.38);
  out[2] -= 0.075 * easeOff;
  out[3] -= 0.034 * easeOff;
}

// Heights run from 40 degrees below the ear to the crown, in 10-degree
// steps. Each row samples the outer shell from back to front every 30
// degrees. Use the outside of the visor and rear lip, never the liner.
const SHELL = [
  171, 170, 158, 151, 162, 195, 225,
  179, 168, 155, 145, 153, 184, 213,
  178, 166, 162, 141, 148, 175, 196,
  180, 166, 149, 138, 144, 164, 183,
  184, 168, 147, 136, 142, 160, 176,
  186, 170, 146, 138, 144, 161, 174,
  189, 181, 148, 140, 141, 154, 164,
  213, 189, 153, 141, 145, 155, 164,
  202, 194, 157, 144, 148, 156, 166,
  179, 173, 163, 148, 154, 156, 165,
  167, 163, 160, 153, 153, 159, 165,
  162, 161, 157, 155, 155, 157, 161,
  159, 159, 158, 157, 157, 156, 157,
  158, 158, 158, 158, 158, 158, 158,
];
function skinGap(x, y, z) {
  y -= 0.045;
  z -= 0.005;
  const r = Math.hypot(x, y, z);
  const e = clip(4 + 18 / Math.PI * Math.asin(y / (r || 1)), 0, 12.999);
  const a = Math.min(5.999, 6 / Math.PI * Math.atan2(Math.abs(x), -z));
  const i = Math.floor(e), j = Math.floor(a), k = 7 * i + j;
  const v = e - i, u = a - j;
  const lower = (1 - u) * SHELL[k] + u * SHELL[k + 1];
  const upper = (1 - u) * SHELL[k + 7] + u * SHELL[k + 8];
  return r - .001 * ((1 - v) * lower + v * upper);
}

// The edge of the wrist and the thumb can lead the palm by several cm.
// Sample the supporting edges of the medic gloves in the moving hand
// frame in millimetres, including the knuckle and fingertip rotations.
const palm = [
  -26,8,-6, -23,8,-16, -22,4,13, -20,-18,24, -24,-47,-24,
  -17,-66,-32, -23,-58,0, -17,-76,27, -15,-87,-23, -7,-110,-41,
];
const tips = [
  -16,-23,-46, -9,-5,-48, -18,-60,12, -11,-24,-50, -16,-66,8,
  -16,-51,-23, -12,-3,35, -10,-29,29, -12,-52,-8,
];
const thumbs = [
  -62,-84,64, -63,-81,74, -47,-57,60, -50,-72,55, -42,-46,47,
];
const shellPads = new Float64Array(palm.length + tips.length + thumbs.length);
function gloveOutline(side, hand) {
  shellPads.set(palm);
  const c = Math.cos(hand[2]), s = Math.sin(hand[2]);
  const C = Math.cos(hand[2] + hand[3]), S = Math.sin(hand[2] + hand[3]);
  let k = palm.length;
  for (let j = 0; j < tips.length; j += 3) {
    shellPads[k++] = C * tips[j] + S * tips[j + 1] - 38 * s;
    shellPads[k++] = -S * tips[j] + C * tips[j + 1] - 38 * c - 88;
    shellPads[k++] = tips[j + 2];
  }
  const bend = hand[4] - .25;
  const u = Math.cos(bend), v = Math.sin(bend);
  for (let j = 0; j < thumbs.length; j += 3) {
    const x = thumbs[j] + 14, y = thumbs[j + 1] + 30;
    shellPads[k++] = u * x + v * y - 14;
    shellPads[k++] = u * y - v * x - 30;
    shellPads[k++] = thumbs[j + 2] + y * .25 * bend;
  }
  if (side < 0)
    for (let j = 0; j < shellPads.length; j += 3) shellPads[j] *= -1;
}
function distanceToShell(H, k) {
  return padToShell(H, shellPads[k], shellPads[k + 1], shellPads[k + 2]);
}
function padToShell(H, x, y, z) {
  for (let d = 0; d < 3; d++) point[d] = glove[9 + d] + (glove[d] * x + glove[d + 3] * y + glove[d + 6] * z) * .001;
  H.into(aim, point);
  return skinGap(aim[0], aim[1], aim[2]);
}

// After the helmet rises the forearm can hold the heel of the palm
// against it while the fingers point into space. Curl only to close the
// measured gap. The lower hand also draws its thumb around the shell.
function cupFingers(H, P, side, hand, grip, dt) {
  // Near full extension the elbow can turn inside-out over the
  // head. Keep the elbow on the outside as the hand comes down and
  // let the wrist take up the change in turn gradually.
  if (grip.crown) {
    const i = side > 0 ? 0 : 1;
    const reach = smooth((grip.time - 4.30) / .21) * smooth((.55 - P[7 + 3 * i]) / .25);
    const turn = reach * Math.max(0, .25 - P[18 + i]);
    P[18 + i] += turn;
    hand[0] -= .28 * turn;
    // While rolling from crown to ear, line up the two sides of the
    // hand with the helmet at the middle joints of the fingers.
    const moving = smooth((grip.time - 3.69) / .27) * (1 - smooth((grip.time - 5.05) / .27));
    if (moving) {
      wristFrame(gripRoot, P, side, hand, glove);
      const tilt = padToShell(H, -16 * side, -135, 38) - padToShell(H, -16 * side, -135, -38);
      hand[0] = clip(hand[0] + moving * clip(tilt / .076, -.45, .45), -1.48, 1.48);
    }
    const prior = grip.roll ?? hand[0];
    hand[0] = grip.roll = clip(hand[0], prior - SHELL_RATE * dt, prior + SHELL_RATE * dt);
  }
  gloveOutline(side, hand);
  wristFrame(gripRoot, P, side, hand, glove);
  let tipsGap = Infinity, support = Infinity;
  for (let k = 0; k < shellPads.length; k += 3) {
    const d = distanceToShell(H, k);
    if (k >= palm.length && k < palm.length + tips.length) tipsGap = Math.min(tipsGap, d);
    else support = Math.min(support, d);
  }
  const target = clip((tipsGap - support - .004) / (grip.crown ? .047 : .037), 0, grip.crown ? 2.28 : 1.75);
  const last = grip.bend ?? target;
  grip.bend = last + clip(target - last, -5 * dt, 5 * dt);
  const bend = smooth((grip.time - 2.90) / .15) * grip.bend;
  // As the wrist reaches its limit the knuckles take over.
  const wrist = hand[1] - (grip.crown ? .26 : .17) * bend;
  const excess = Math.max(0, -.50 - wrist);
  hand[1] = Math.max(-.50, wrist);
  hand[2] = Math.min(1.15, hand[2] + (grip.crown ? .255 : .20) * bend + .86 * excess);
  hand[3] = Math.min(1.08, hand[3] + (grip.crown ? .055 : .16) * bend + .28 * excess);
  hand[4] += (grip.crown ? .05 : -.24) * bend;
  if (!grip.crown) {
    // Keep the lower fingers curved while extending the wrist to
    // preserve their reach as the driver comes level with the elbow.
    const curve = smooth((grip.time - 3.15) / .36) * Math.max(0, .215 - hand[2]);
    hand[1] += 1.65 * curve;
    hand[2] += curve;
    hand[3] += .75 * curve;
  }
}

const gradient = new Float64Array(4), base = new Float64Array(4);
const glove = new Float64Array(12);
const intake = CLOSE_PIECES.find(piece => piece.name === "airbox top");
const aCorner = new Float64Array(3), bCorner = new Float64Array(3), barrier = new Float64Array(4);
function armGap(scene, side, hand) {
  // Undo flex. Wrist roll leaves the y axis of the forearm unchanged.
  const angle = side * hand[1], si = Math.sin(angle), co = Math.cos(angle);
  const x = si * glove[0] + co * glove[3], y = si * glove[1] + co * glove[4], z = si * glove[2] + co * glove[5];
  const space = scene.rescue.space, id = scene.sc.index;
  space.toCar(id, glove[9] + .235 * x, glove[10] + .235 * y, glove[11] + .235 * z, aCorner);
  space.toCar(id, glove[9] + .005 * x, glove[10] + .005 * y, glove[11] + .005 * z, bCorner);
  const {c, h} = intake;
  let best = 1;
  for (let n = 0; n <= 18; n++) {
    const u = n / 18;
    const ax = Math.abs(aCorner[0] + u * (bCorner[0] - aCorner[0]) - c[0]) - h[0];
    const ay = Math.abs(aCorner[1] + u * (bCorner[1] - aCorner[1]) - c[1]) - h[1];
    const az = Math.abs(aCorner[2] + u * (bCorner[2] - aCorner[2]) - c[2]) - h[2];
    const d = Math.min(0, Math.max(ax, ay, az)) +
        Math.sqrt(Math.max(0, ax) ** 2 + Math.max(0, ay) ** 2 + Math.max(0, az) ** 2);
    best = Math.min(best, d);
  }
  return best - .038 * gripRoot.scale;
}

// Correct the contact in the planted torso frame. Move the upper arm,
// elbow and wrist together without changing the length of either bone.
export function seatHelmet(a, torso, i, H, state, dt) {
  const env = state.fn?.intakeStage,
    check = env?.sc && env.rescue.space.wrecks[env.sc.index]?.on &&
      !(env.rescue.space.wrecks[env.sc.index].flags & (1 << intake.bit));
  const side = i ? -1 : 1, P = a.fin, j = 5 + 3 * i, hand = i ? a.rightHand : a.leftHand;
  shoulderRoot(a, torso, side);
  gripRoot.x = aim[0];
  gripRoot.y = aim[1];
  gripRoot.z = aim[2];
  gripRoot.scale = a.scale;
  gripRoot.yaw = a.yaw;

  // With a board under the shoulders, the far palm rolls over the
  // crown while the wrist clears the intake. Begin to extend the wrist
  // a palm length below the edge. A late turn can leave the fingers on
  // the far side of the dome and pull the thumb through it in one frame.
  const height = check && state.fn.wasBraced ? state.at[1] - state.fn.intakeLip()[1] : -1;
  let clearing = 0;
  if (check && env.collar) {
    // Check whether the palm turns inward just before the reach. It
    // can briefly roll out as the elbow shifts. A palm already facing
    // out throughout this approach needs no second turn.
    if (height < -.07) {
      const turn = smooth(-hand[0] / .35);
      state.fn.crossing = height < -.09 ? turn : Math.max(state.fn.crossing ?? 0, turn);
    }
    // Start one palm ahead. Let the correction fade a little more
    // slowly than the roll so the fingertips keep their purchase.
    const crossing = state.fn.crossing ?? 0;
    clearing = crossing * smooth((height + .07) / .07) * (1 - smooth((height - .09) / .10));
    const lead = crossing * smooth((height + .07) / .13) * (1 - smooth((height - .08) / .084));
    let roll = hand[0] + lead * Math.max(0, 1.28 - hand[0]);
    if (state.fn.highReach && state.fn.wasBraced) {
      const grip = state.fn;
      // The arm turns first on the steep side. Remember its initial
      // bend so the hand does not alternate paths as the elbow opens.
      const twist = P[18 + i];
      if (height < -.105) grip.edgeOn = smooth(-hand[0] / .35) * smooth(1 + 2 * Math.cos(twist));
      grip.braceAge = (grip.braceAge ?? 0) + dt;
      const room = grip.elbowRoom ??= smooth((1.43 - P[j + 2]) / .10);
      const load = smooth((grip.braceAge - .5) / .8) * (1 - smooth((height - .065) / .12));
      const pole = -1 + .48 * smooth((height + .109) / .098);
      const delta = room * load * Math.max(0, twist - pole);
      if (delta > 0) {
        const across = smooth(delta / .4);
        const below = load * smooth((height + .145) / .023) * (1 - smooth((height + .109) / .071));
        P[18 + i] -= delta;
        P[j] += .5 * delta;
        P[j + 1] -= .33 * delta;
        P[j + 2] -= below * .13 * delta;
        hand[0] = Math.max(-1.15, hand[0] - 2.4 * delta * smooth(load));
        hand[1] += below * across * (1.33 - hand[1]);
        if (height < -.105) grip.edgeOn = Math.max(grip.edgeOn ?? 0, across);
        roll = hand[0] + lead * Math.max(0, 1.28 - hand[0]);
      }
      // Raise the elbow to pass the lower glove. Roll in less with an
      // open elbow, then bring the thumb around once clear of the glove.
      const edge = grip.edgeOn ?? 0;
      const pass = edge * smooth((height + .128) / .031) * (1 - smooth((height + .08) / .05));
      const reach = edge * smooth((height + .117) / .07) * (1 - smooth((height - .09) / .105));
      const open = smooth((twist + .48) / .105) * (1 - smooth((height - .082) / .065));
      roll += reach * (1.1 - .16 * open - roll);
      hand[1] += reach * (1.33 - hand[1]);
      hand[2] += .085 * reach;
      hand[4] += .65 * reach * smooth((height - .005) / .075);
      P[18 + i] += .18 * reach;
      P[j] += .11 * pass - reach * (.05 + .23 * smooth(height / .06));
      P[j + 1] -= .20 * reach;
      P[j + 2] = Math.max(.055, P[j + 2] - .13 * reach);
    }
    const last = state.fn.crownRoll ?? hand[0];
    state.fn.crownRoll = hand[0] = last + clip(roll - last, -SHELL_RATE * dt, SHELL_RATE * dt);
    hand[1] -= Math.min(Math.max(0, hand[1] - .12), .25 * lead * (1 - smooth((height - .01) / .08)));
  }
  if (state.fn?.cup) cupFingers(H, P, side, hand, state.fn.cup, dt);
  gloveOutline(side, hand);
  base[0] = P[j];
  base[1] = P[j + 1];
  base[2] = P[j + 2];
  base[3] = hand[1];
  // Retain the last correction as the wrist moves. Starting afresh
  // lets a tangent hand jump to the other side of the shell.
  const previous = state.shell ??= new Float64Array(4);
  const carry = Math.exp(-(46 - 40 * clearing) * dt);
  // Once a sleeve clears the lip, let the elbow open to follow the helmet.
  const room = smooth((height - .032) / .026);
  for (let n = 0; n < 3; n++) P[j + n] += carry * previous[n];
  hand[1] = clip(hand[1] + carry * previous[3], -.5, 1.38);
  for (let pass = 0; pass < 6; pass++) {
    wristFrame(gripRoot, P, side, hand, glove);
    let gap = Infinity, pad = 0;
    for (let k = 0; k < shellPads.length; k += 3) {
      const d = distanceToShell(H, k);
      if (d < gap) {
        gap = d;
        pad = k;
      }
    }
    const error = gap + .003;  // allow for the glove padding
    const space = check ? armGap(env, side, hand) : 1;
    if (Math.abs(error) < .00075 && space >= -.0005) break;
    let cross = 0, norm = .002;
    // Probe a milliradian along each joint axis. Prefer the wrist
    // and damp the step when the contact is tangent to the shell.
    let sum = .017;
    for (let n = 0; n < 4; n++) {
      const q = n === 3 ? hand : P, v = n === 3 ? 1 : j + n;
      const current = q[v];
      q[v] = current + .001;
      wristFrame(gripRoot, P, side, hand, glove);
      q[v] = current;
      const slope = (distanceToShell(H, pad) - gap) * 1000;
      gradient[n] = n === 3 ? 2 * slope : slope;
      sum += slope * gradient[n];
      if (check) {
        const slopeArm = n === 3 ? 0 : 1000 * (armGap(env, side, hand) - space);
        barrier[n] = slopeArm;
        cross += slopeArm * gradient[n];
        norm += slopeArm * slopeArm;
      }
    }
    // Retain the shell objective, restricting the step only if it
    // would move the sleeve through the intake at the final pose.
    const wall = check ? Math.min(0, (space - cross * error / sum) / (norm - cross * cross / sum)) : 0;
    const drive = (error - cross * wall) / sum;
    for (let n = 0; n < 4; n++) {
      const q = n === 3 ? hand : P, v = n === 3 ? 1 : j + n;
      const limit = n < 2 ? .16 : .30;
      const step = clip(wall ? drive * gradient[n] + wall * barrier[n] : error * gradient[n] / sum, -.10, .10);
      q[v] = clip(q[v] - step, base[n] - limit, base[n] + limit);
      // Keeping the upper arm quiet when braced leaves the wrist
      // and elbow free to retain the grip as the chest shifts.
      if (n < 3 && check && dt > 0 && state.fn.crownAngles && (state.fn.overLip || state.fn.wasBraced)) {
        const slack = state.fn.overLip ? (n === 2 ? .6 : 1.5 * dt + (1 - state.fn.overLip) * .25) :
                                         (n === 2 ? 9 + 6 * room : 6) * dt;
        const old = state.fn.crownAngles[n];
        const bound = clip(clip(q[v], old - slack, old + slack), base[n] - limit, base[n] + limit);
        // Yield the release preference in the direction away from the intake.
        if (state.fn.overLip || space >= -.0005 || (q[v] - bound) * barrier[n] <= 0) q[v] = bound;
      }
    }
    P[j + 2] = clip(P[j + 2], .055, 2.71);
    hand[1] = clip(hand[1], -.50, 1.38);
  }
  for (let n = 0; n < 3; n++) previous[n] = P[j + n] - base[n];
  previous[3] = hand[1] - base[3];
  if (check) {
    if (state.fn.overLip > .95) state.fn.wasBraced = true;
    const old = state.fn.crownAngles ??= new Float64Array(3);
    old[0] = P[j];
    old[1] = P[j + 1];
    old[2] = P[j + 2];
  }
}

function rim(p, side, h, body, out) {
  // The forearm rotates upwards as the wheel comes into the chest.
  // Measure that rotation after IK, including while backing away.
  up.set(h.at);
  up[1] += p.scale;
  const v = inForearm(p.P, side, p.x, p.y, p.z, p.yaw, p.scale, up, aim);
  wheelGrip(body, clip(-v[1] - BODY.FARM, -0.16, 0.48), out);
}

export function glovePose(p, i, shape, center, body, scene) {
  const h = p.hands[i], out = h.glove, t = h.t;
  const side = i ? -1 : 1;
  if (center) {
    cup(p, side, center, goal);
    if (scene) followShell(scene, p, side, goal);
  }
  else if (shape === "RIM") rim(p, side, h, body, goal);
  else if (shape === "TREAD") goal.set(TREAD);
  else if (shape === "RAIL") rail(p, side, h, goal);
  else if (shape === "CRADLE" || shape === "ELBOW") {
    cradle(p, side, h, goal);
    // With one free hand under a bent elbow, wrap the fingertips around
    // the sleeve and leave the thumb alongside the forearm.
    if (shape === "ELBOW") {
      goal[0] = clip(goal[0], -1.35, 1.35);
      goal[2] = 0.56;
      goal[3] = 0.68;
      goal[4] = -0.32;
    }
  }
  else if (shape === "SHOULDER") goal.set(SHOULDER);
  else if (shape === "SUPPORT") goal.set(SUPPORT);
  else goal.set(HANDS[shape] ?? HANDS.LOOSE);

  if (!h.on && shape === "LOOSE") {
    const reach = p.P[i ? 8 : 5] + 0.55 * p.P[i ? 10 : 7];
    const flex = clip(reach, -0.6, 0.9);
    const carry = Math.min(1, p.v / 1.9);
    goal[0] += 0.18 * flex + 0.06 * side * (p.seed - 0.5);
    goal[1] += 0.06 * flex;
    goal[2] += 0.12 * carry + 0.05 * p.seed;
    goal[3] += 0.14 * carry - 0.04 * flex;
    goal[4] += 0.06 * carry;
  }
  if (p.signal && i === 0 && !h.on && shape === "LOOSE") {
    const relax = smooth((p.P[8] - 0.6) / 1.72);
    goal[2] += (0.07 - goal[2]) * relax;
    goal[3] += (0.15 - goal[3]) * relax;
  }
  if (p.signal && i === 1 && !h.on && shape === "LOOSE" && p.P[8] > 0.38) {
    // Start opening while the elbow is still bent. Roll the palm toward
    // the arriving crew only once it clears the shoulder. Keep that roll
    // on the way down even as the head turns back to the driver.
    const open = smooth((p.P[8] - 0.38) / 2.12);
    if (p.signal > 0 && p.looking && p.P[8] > 2.15) {
      const v = inForearm(p.P, side, p.x, p.y, p.z, p.yaw, p.scale, p.sight, aim);
      const target = clip(Math.atan2(-v[2], Math.max(0.15, v[0])), 0.46, 1.31);
      p.signalRoll += (target - p.signalRoll) * (1 - Math.exp(-6 * p.dt));
    }
    goal[0] += (p.signalRoll - goal[0]) * open;
    goal[1] += (0.055 - goal[1]) * open;
    for (let j = 2; j < 5; j++) goal[j] += (HANDS.OPEN[j] - goal[j]) * open;
  }
  // Release a handle before moving the arm away. The fingers lead off
  // the old contact and wrap round the new one only as the reach finishes.
  const hold = h.on && (shape === "GRIP" || shape === "WORK" || shape === "RAIL" || shape === "TREAD" || shape === "RIM");
  for (let j = 0; j < 5; ++j) {
    let next = goal[j];
    if (h.posed && t < 1) {
      const start = h.opening[j];
      if (j < 2) next = start + (next - start) * smooth(t / 0.92);
      else if (hold) {
        const open = start + (HANDS.LOOSE[j] - start) * smooth(t / 0.36);
        next = open + (next - open) * smooth((t - (j === 3 ? 0.61 : 0.52)) / (j === 3 ? 0.39 : 0.48));
      } else next = start + (next - start) * smooth(t / (h.on ? 0.82 : 0.46));
    }
    const limit = (j < 2 ? (center ? SHELL_RATE : 5.5) : 9.5) * p.dt;
    out[j] = h.posed ? out[j] + clip(next - out[j], -limit, limit) : next;
  }
  h.posed = true;
  return out;
}
