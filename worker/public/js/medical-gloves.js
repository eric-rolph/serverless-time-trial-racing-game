// Finger motion for hands whose wrist path is authored in the medical scene.
// Angles follow crew-figures.js. Keep one output per glove so the near model
// and the simple crowd shader read the same pose, even after a cut.
import { AT } from "./driver-figure.js";
import { HANDS, wheelGrip } from "./crew-figures.js";
import { armFrom, armTo, bodyCapsules, gloveContacts, inForearm, shoulderAt, BODY } from "./crew-space.js";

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
export function settleGrip(a, torso, i, point, t, handle = null) {
  const f = handle ? t : smooth(2 * t - 1);
  if (!f) return;
  const P = a.fin, side = i ? -1 : 1, j = 5 + i * 3;
  const pitch = P[j], swing = P[j + 1], flex = P[j + 2], twist = P[18 + i];
  if (handle) {
    const hand = i ? a.rightHand : a.leftHand;
    hand[0] += f * (handle.roll - hand[0]);
    hand[1] += f * (0.22 - hand[1]);
    grasp(a, torso, i, point, handle.turn ?? twist);
  } else {
    shoulderRoot(a, torso, side);
    armTo(P, side, aim[0], aim[1], aim[2], a.yaw, a.scale, point[0], point[1], point[2], twist);
  }
  if (t < 1) blendArm(P, i, pitch, swing, flex, twist, f);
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
  out[4] = 0.17 + 0.14 * contact;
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
// The clearance solver may swing an elbow partway round the wrist.
// Measure the glove on that final arm and keep the normal wrist rate
// limit on the correction, including while the head crosses the halo.
function followShell(scene, p, side, out) {
  // The forearm can turn faster than the wrist. Probe the roll that
  // the glove can actually reach this frame rather than its future roll.
  const h = p.hands[side > 0 ? 0 : 1], roll = out[0], rate = 7.2 * p.dt;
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
    const limit = (j < 2 ? (center ? 7.2 : 5.5) : 9.5) * p.dt;
    out[j] = h.posed ? out[j] + clip(next - out[j], -limit, limit) : next;
  }
  h.posed = true;
  return out;
}
