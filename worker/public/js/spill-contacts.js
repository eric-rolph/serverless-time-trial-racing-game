// The same wrist target is used for the paper handoff and the two raised
// guards. Solve from the final, planted torso. The forearm joint is inside
// the hand, so matching wrist centres alone would put the fingers through it.
import { armTo, BODY, shoulderAt, wristFrame } from "./crew-space.js";

export const NAPKIN = 3; // another shape in the existing cup mesh
const EDGE = 0.068;
const TORSO = 24, LEFT = 48, RIGHT = 60;
const smooth = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
const mix = (x, y, t) => x + (y - x) * t;
const shoulder = new Float64Array(3), wrist = new Float64Array(12), neutral = [0, 0];
const root = { x: 0, y: 0, z: 0, yaw: 0, scale: 1 };
const first = [0, 0, 0], second = [0, 0, 0];

// Curled fingers on the seven people.bin shapes, measured in the palm
// frame in metres. The fallback encloses the simpler hand on the forearm.
const KNUCKLE = [
  [0.055, 0.079, -0.010], [0.044, 0.076, -0.005], [0.070, 0.082, -0.005],
  [0.060, 0.123, -0.016], [0.061, 0.076, -0.012], [0.040, 0.082, -0.010],
  [0.053, 0.100, -0.005],
];
const SIMPLE = [0.008, 0.054, 0];

// Front of each shirt near the sternum, from the people.bin torso bind
// frames. Larger builds need the same waist adjustment as people-near.
const SHIRT = [0.131, 0.139, 0.111, 0.204, 0.169, 0.15, 0.156];
// Gap between the curled-finger target and the open wiping palm.
const PALM = [0.044, 0.044, 0.044, 0.072, 0.043, 0.054, 0.036];
// As the cloth meets the shirt it unfolds under the pads of the
// fingers. Distances from the curled grip to the skin facing the shirt.
const PRESS = [0.069, 0.082, 0.071, 0.083, 0.066, 0.068, 0.060];
export function shirtDepth(a) {
  const depth = SHIRT[a.skinBody];
  if (!depth) return 0.125;
  const g = a.skinGirth || 0;
  return depth * (1 + 0.35 * g + 1.44 * Math.max(0, g));
}

function point(a, side, out) {
  const at = side > 0 ? LEFT : RIGHT, offset = KNUCKLE[a.skinBody] || SIMPLE, f = a.fr;
  for (let j = 0; j < 3; j++) {
    const i = at + j;
    out[j] = f[i + 9] - side * offset[0] * f[i] - offset[1] * f[i + 3] + offset[2] * f[i + 6];
  }
}

function reach(a, side, x, y, z, amount, spread = 0.36) {
  if (amount <= 0) return;
  const P = a.fin, f = a.fr, i = side > 0 ? 5 : 8, k = side > 0 ? 18 : 19;
  const lift = P[i], out = P[i + 1], bend = P[i + 2], twist = P[k];
  const h = a.scale, yaw = a.yaw, pad = KNUCKLE[a.skinBody] || SIMPLE;
  shoulderAt(P, side, 0, 0, 0, yaw, h, shoulder);
  for (let j = 0; j < 3; j++) {
    const l = TORSO + j;
    shoulder[j] = f[l + 9] + side * BODY.SH_X * f[l] + BODY.SH_Y * f[l + 3] - shoulder[j];
  }
  root.x = shoulder[0]; root.y = shoulder[1]; root.z = shoulder[2]; root.yaw = yaw; root.scale = h;
  let tx = x, ty = y, tz = z;
  const iterations = spread > 0.7 ? 6 : 4;
  for (let n = 0; n < iterations; n++) {
    armTo(P, side, root.x, root.y, root.z, yaw, h, tx, ty, tz, spread);
    if (n + 1 === iterations) break;
    wristFrame(root, P, side, neutral, wrist);
    // wristFrame pivots 55 mm closer to the elbow than the hand frame.
    tx = x + side * pad[0] * wrist[0] + pad[1] * wrist[3] - pad[2] * wrist[6];
    ty = y + side * pad[0] * wrist[1] + pad[1] * wrist[4] - pad[2] * wrist[7];
    tz = z + side * pad[0] * wrist[2] + pad[1] * wrist[5] - pad[2] * wrist[8];
  }
  if (amount < 1) {
    P[i] = mix(lift, P[i], amount); P[i + 1] = mix(out, P[i + 1], amount);
    P[i + 2] = mix(bend, P[i + 2], amount); P[k] = mix(twist, P[k], amount);
  }
}

export function pairFrame(a, b) {
  const d = Math.hypot(b.x - a.x, b.z - a.z);
  return {
    x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2,
    dx: (b.x - a.x) / d, dz: (b.z - a.z) / d,
    height: (a.scale + b.scale) / 2, range: d,
  };
}

// Test the short arc still to fly even when the frame straddles impact.
// A moved or hidden recipient cannot start a reaction from a timer.
export function splashHit(p, b, dt) {
  if (!p?.active || p.sim !== 4 || !b.posed || b.zeroed || p.t > 0.24 || p.t + dt < 0.24) return false;
  const f = b.fr, t = 0.24 - p.t, depth = shirtDepth(b);
  const dx = p.x + p.vx * t - (f[33] + 0.26 * f[27] + depth * f[30]);
  const dy = p.y + (p.vy - 4.905 * t) * t - (f[34] + 0.26 * f[28] + depth * f[31]);
  const dz = p.z + p.vz * t - (f[35] + 0.26 * f[29] + depth * f[32]);
  return dx * dx + dy * dy + dz * dz < (0.083 * b.scale) ** 2;
}

// Both hands hold the paper by its upper edge. Only one owns its transform.
export function paperInHand(p, a, side, scene, frame) {
  point(a, side, first);
  const turn = scene?.dab ? scene.dab * scene.take : 0;
  p.ry = a.yaw + (side > 0 ? 0 : Math.PI - turn * Math.PI / 2);
  const sn = Math.sin(p.ry), cs = Math.cos(p.ry);
  const press = turn * (PRESS[a.skinBody] ?? 0.024);
  const grip = side * EDGE + turn * (a.skinBody === 3 ? 0.014 : 0.042);
  // Turn from the edge offered to the recipient to the plane of the
  // recipient's shirt, keeping the same corner between the fingers.
  const f = a.fr, lean = turn / a.scale, flat = 1 - turn;
  for (let i = 0; i < 3; ++i) {
    frame[i] = flat * (i === 0 ? cs : i === 1 ? 0 : -sn) - lean * f[30 + i];
    frame[i + 3] = flat * (i === 1 ? 1 : 0) + lean * f[27 + i];
    frame[i + 6] = flat * (i === 0 ? sn : i === 1 ? 0 : cs) + lean * f[24 + i];
    frame[i + 9] = first[i] + frame[i + 6] * grip - press * f[30 + i];
  }
  p.x = frame[9]; p.y = frame[10]; p.z = frame[11];
  p.placed = true;
}

export function grasped(p, b) {
  if (!p.placed || !b.posed || b.zeroed) return false;
  point(b, -1, first);
  const dx = p.x + Math.sin(p.ry) * EDGE - first[0], dy = p.y - first[1];
  const dz = p.z + Math.cos(p.ry) * EDGE - first[2];
  return dx * dx + dy * dy + dz * dz < 0.014 ** 2;
}

// The recipient draws the paper to their own shirt. Keep it on the cloth
// while dabbing, then let the elbow and paper fall with the same hand.
export function reactionPose(v, a) {
  const r = v.response, giver = a.i === v.a[0], side = giver ? 1 : -1;
  if (!giver && v.phase === 2 && r.hit) {
    const amount = smooth(v.t / 0.23) * smooth((r.pause - v.t) / 0.24);
    const f = a.fr, h = 0.265 + 0.024 * Math.sin(v.t * 10), depth = shirtDepth(a) + (PALM[a.skinBody] ?? 0.024);
    reach(a, 1, f[33] - 0.053 * f[24] + h * f[27] + depth * f[30],
      f[34] - 0.053 * f[25] + h * f[28] + depth * f[31],
      f[35] - 0.053 * f[26] + h * f[29] + depth * f[32], amount, 1);
    return;
  }
  if (r.block && a.i !== v.a[2]) {
    const lead = giver ? 1 : -1;
    const off = 0.176;
    const back = (giver ? -1 : 1) * (lead < 0 ? 0.24 * (1 - r.extend) : 0);
    const h = r.y + r.height * 1.315;
    reach(a, lead, r.x + r.dz * off + r.dx * back, h - (lead < 0 ? 0.05 * (1 - r.extend) : 0),
      r.z - r.dx * off + r.dz * back, r.block);
    return;
  }
  if (giver ? r.offer : r.take) {
    let x = r.x + 0.18 * r.dz - side * EDGE * r.dx, y = r.y + 1.24 * r.height;
    let z = r.z - 0.18 * r.dx - side * EDGE * r.dz;
    if (!giver && r.dab) {
      const f = a.fr, h = 0.295 + 0.023 * Math.sin(r.wipe * 7), depth = shirtDepth(a) + 0.008 + (PRESS[a.skinBody] ?? 0.024);
      x = mix(x, f[33] + f[24] * 0.065 + f[27] * h + f[30] * depth, r.dab);
      y = mix(y, f[34] + f[25] * 0.065 + f[28] * h + f[31] * depth, r.dab);
      z = mix(z, f[35] + f[26] * 0.065 + f[29] * h + f[32] * depth, r.dab);
    }
    reach(a, side, x, y, z, giver ? r.offer : r.take, 0.36 + (giver ? 0 : r.dab || 0) * 0.64);
  }
}

export function guardContact(a, b) {
  if (!a.posed || !b.posed || a.zeroed || b.zeroed) return false;
  point(a, 1, first); point(b, -1, second);
  return (first[0] - second[0]) ** 2 + (first[1] - second[1]) ** 2 +
    (first[2] - second[2]) ** 2 < 0.018 ** 2;
}

export function passPose(r, t) {
  r.offer = smooth(t / 0.63);
  r.take = smooth((t - 0.36) / 0.59);
}

export function dabPose(r, t) {
  r.offer = 1 - smooth((t - 0.08) / 0.58);
  r.dab = smooth((t - 0.23) / 0.65);
  r.wipe = Math.max(0, t - 0.88);
  r.take = 1 - smooth((t - 2.22) / 0.58);
}
