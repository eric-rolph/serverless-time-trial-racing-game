// Finger motion for hands whose wrist path is authored in the medical scene.
// Angles follow crew-figures.js. Keep one output per glove so the near model
// and the simple crowd shader read the same pose, even after a cut.
import { HANDS } from "./crew-figures.js";
import { armTo, bodyCapsules, inForearm, shoulderAt, BODY } from "./crew-space.js";

const clip = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
const smooth = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
const aim = new Float64Array(3);
const goal = new Float64Array(5);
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

// Keep the centre of the bent palm on its contact when the planted
// foot shifts the shoulders. Both renderers use these final angles.
const caps = new Float64Array(16 * 7);
export function supportPalm(a, torso, i, point) {
  const P = a.fin, side = i ? -1 : 1, s = a.scale, yaw = a.yaw, f = a.fr;
  // armTo works from a standing root. Offset that root to put its
  // shoulder exactly on the shoulder in the final walking frame.
  shoulderAt(P, side, 0, 0, 0, yaw, s, aim);
  for (let j = 0; j < 3; j++) aim[j] = f[torso + 9 + j] + side * BODY.SH_X * f[torso + j] + BODY.SH_Y * f[torso + 3 + j] - aim[j];
  const x = aim[0], y = aim[1], z = aim[2], o = (5 + i * 3) * 7;
  const twist = P[18 + i], bend = (i ? a.rightHand : a.leftHand)[1];
  let tx = point[0], ty = point[1], tz = point[2];
  // armTo aims 55 mm beyond the wrist along the forearm. Subtract
  // the displacement from flexing that last 55 mm, then refine once.
  for (let k = 0; k < 3; ++k) {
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
  out[2] = (0.08 + 0.21 * contact) * (1 - open);
  out[3] = (0.07 + 0.17 * contact) * (1 - open);
  out[4] = 0.17 + 0.14 * contact;
}

export function glovePose(p, i, shape, center) {
  const h = p.hands[i], out = h.glove, t = h.t;
  const side = i ? -1 : 1;
  if (center) cup(p, side, center, goal);
  else if (shape === "RAIL") rail(p, side, h, goal);
  else if (shape === "CRADLE") cradle(p, side, h, goal);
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
  const hold = h.on && (shape === "GRIP" || shape === "WORK" || shape === "RAIL");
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
