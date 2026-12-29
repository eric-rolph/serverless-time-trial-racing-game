// A rare spectator incident in a protected concourse. No cars, racing
// decisions, leaderboards or normal crowd draws participate in the lottery.
import { armFrom, BODY, CH, shoulderAt, wristFrame } from "./crew-space.js";
import { COLLIDER_KIND as K } from "./world-colliders.js";

const clamp = x => Math.min(1, Math.max(0, x));
const ease = x => { const t = clamp(x); return t * t * (3 - 2 * t); };

// One chance per race, independent of frame rate, stand count and how often
// the director happens to find a vacancy. A blocked route can veto the scene.
export function securityWindow(seed) {
  let n = seed >>> 0;
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  n = (n ^ (n >>> 16)) >>> 0;
  return n % 200 === 0 ? 26 + (n >>> 10) % 58 : Infinity;
}

// Swept horizontal segment against an oriented solid. A ray towards the
// track must also meet a barrier from each end of the proposed walk.
function crosses(c, x, z, dx, dz, pad) {
  const p = c.pos, h = c.half, ax = x - p[0], az = z - p[2];
  const co = Math.cos(c.yaw), si = Math.sin(c.yaw);
  const u = ax * co - az * si, v = ax * si + az * co;
  const a = dx * co - dz * si, b = dx * si + dz * co;
  const w = h[0] + pad, d = h[2] + pad;
  let lo = 0, hi = 1;
  if (Math.abs(a) < 1e-6) { if (Math.abs(u) > w) return false; }
  else {
    const t0 = (-w - u) / a, t1 = (w - u) / a;
    lo = Math.max(lo, Math.min(t0, t1));
    hi = Math.min(hi, Math.max(t0, t1));
  }
  if (Math.abs(b) < 1e-6) return lo <= hi && Math.abs(v) <= d;
  const t0 = (-d - v) / b, t1 = (d - v) / b;
  return Math.max(lo, Math.min(t0, t1)) <= Math.min(hi, Math.max(t0, t1));
}

const HALF = 7.4, MARGIN = 1.41;

function guarded(solids, x, z, rx, rz, fx, fz) {
  let covered = 0;
  for (let i = 0; i < solids.length; i++) {
    const c = solids[i];
    if (!c?.pos || !c.half) continue;
    const radius = 38 + c.half[0] + c.half[2];
    if (Math.abs(c.pos[0] - x) > radius || Math.abs(c.pos[2] - z) > radius) continue;
    if (crosses(c, x - rx, z - rz, 2 * rx, 2 * rz, MARGIN)) return false;
    if (covered === 7 || (c.kind !== K.ARMCO_RAIL && c.kind !== K.CONCRETE_WALL)) continue;
    for (let j = -1; j <= 1; j++) {
      if (crosses(c, x + j * rx, z + j * rz, fx, fz, 0)) covered |= 1 << (j + 1);
    }
  }
  return covered === 7;
}

function vacant(life, x, z, dx, dz, skip) {
  for (const a of life._actors) {
    if (!a.active || a.vig === skip) continue;
    const along = (a.x - x) * dx + (a.z - z) * dz;
    const out = (a.x - x) * dz - (a.z - z) * dx;
    if (Math.abs(along) < HALF + 0.85 && Math.abs(out) < MARGIN) return false;
    if (a.moving) {
      // Include another visitor's approach, not only their current feet.
      const end = (a.tx - x) * dx + (a.tz - z) * dz, flank = (a.tx - x) * dz - (a.tz - z) * dx;
      if (Math.min(along, end) < HALF + 0.85 && Math.max(along, end) > -HALF - 0.85 &&
          Math.min(out, flank) < MARGIN && Math.max(out, flank) > -MARGIN) return false;
    }
  }
  return true;
}

export function freeConcourse(life, anchor, v) {
  const { fx, fz, rx, rz } = anchor;
  const solids = life._layout?.worldColliders;
  if (!life._tn || !solids?.length) return false;
  // Walk along the spectator side, behind the last occupied row. Keep both
  // flanks clear of solids, parked cars, the pit lane, stairs and steep banks.
  for (const setback of [3, 5.5]) {
    const x = anchor.x - fx * setback, z = anchor.z - fz * setback;
    if (!vacant(life, x, z, rx, rz, -2)) continue;
    const verge = life._verge(x, z);
    if (!Number.isFinite(verge) || verge < 9 || !guarded(solids, x, z, rx * HALF, rz * HALF,
        fx * Math.min(28, verge - 1), fz * Math.min(28, verge - 1))) continue;
    let prev = NaN, ok = true;
    for (let i = -15; i <= 15; i++) {
      const px = x + rx * i * 0.5, pz = z + rz * i * 0.5;
      if (!life._openSpot(px, pz, MARGIN) || life._verge(px, pz) < 8 ||
          life._inPitLane(px + fx * MARGIN, pz + fz * MARGIN) ||
          life._inPitLane(px - fx * MARGIN, pz - fz * MARGIN)) { ok = false; break; }
      const h = life._ground(px, pz, NaN);
      if (!Number.isFinite(h) || Math.abs(h - prev) > 0.069 ||
          Math.abs(life._ground(px + fx, pz + fz, Infinity) - h) > 0.11 ||
          Math.abs(life._ground(px - fx, pz - fz, Infinity) - h) > 0.11) { ok = false; break; }
      prev = h;
    }
    if (ok) {
      v.x = x; v.y = life._ground(x, z, anchor.y); v.z = z;
      return true;
    }
  }
  return false;
}

// Integral of the speed ramp. Distance, not elapsed animation time, clocks
// the existing ground-contact gait. No overshoot if a frame spans the stop.
function travelled(t, duration, rise, brake) {
  if (t <= 0) return 0;
  if (t >= duration) return 1;
  const scale = duration - 0.5 * (rise + brake), left = duration - t;
  if (t < rise) return t * t / (2 * rise * scale);
  if (left < brake) return 1 - left * left / (2 * brake * scale);
  return (t - 0.5 * rise) / scale;
}

export function followRun(life, v, dt) {
  const walking = v.phase === 2;
  const t = v.t;
  for (let i = 0; i < 3; i++) {
    const a = life._A(v, i);
    if (!a.moving) continue;
    const progress = walking
      ? travelled(t - (i === 2 ? 0.28 : 0), 5.6, 0.55, 0.72)
      : travelled(t - (i === 2 ? 0.21 : i === 1 ? 0.09 : 0),
        i === 2 ? 2.72 : i === 1 ? 2.23 : 2.32, 0.54, i === 2 ? 0.72 : 0.59);
    a.speed = Math.max(0, (a.moveLen * progress - a.moveD) / dt);
    if (progress >= 1) a.speed += 1e-5;
  }
}

export function obstructed(life, v) {
  return !vacant(life, v.x, v.z, Math.sin(v.yaw), Math.cos(v.yaw), v.i);
}

// The runner drops to one knee. The first steward steadies them in
// a wider split stance with both feet still bearing weight. The existing
// stride and ground solver places the feet during the change of support.
export function arrestStep(a, guard, low) {
  const p = a.ownPose;
  p.fill(0);
  a.ownRate = guard ? 7.2 : 8.6;
  p[CH.HL] = 0.03; p[CH.KL] = 0.06; p[CH.HR] = 0.03; p[CH.KR] = 0.06;
  if (guard) {
    p[CH.SB] = low ? 0.50 : 0.12; p[CH.SY] = -0.28; p[CH.SR] = 0.08;
    p[CH.LR] = low ? -0.12 : 0.06; p[CH.LA] = low ? 0.39 : 0.17; p[CH.LE] = 0.47;
    if (low) {
      p[CH.HL] = 1.14; p[CH.KL] = 1.53; p[CH.HR] = 0.64; p[CH.KR] = 1.62; p[CH.HA] = 0.12;
    }
  } else {
    p[CH.SB] = low ? 0.44 : 0.10; p[CH.HP] = low ? 0.27 : 0.17;
    p[CH.LR] = low ? 0.78 : 0.23; p[CH.LA] = 0.08; p[CH.LE] = 0.73;
    p[CH.RR] = low ? 1.05 : 0.59; p[CH.RA] = low ? 0.47 : 0.32; p[CH.RE] = low ? 0.35 : 1.14;
    p[CH.RT] = 0.21;
    if (low) {
      p[CH.HL] = 1.54; p[CH.KL] = 1.55; p[CH.HR] = 0.10; p[CH.KR] = 1.67;
    }
  }
}

// Final arm solve after the stance and planted feet move both shoulders.
// The pursuer's right palm sits on the back of the runner's left sleeve.
const thickness = { man: 0.070, woman: 0.046, heavy: 0.097, elder: 0.061 };
const shoulder = new Float64Array(3), origin = new Float64Array(3), wrist = new Float64Array(12), flat = [0, 0];
export function holdSleeve(a, torso, sleeve, offset, blend, palm, shirt, hand) {
  if (blend <= 0) return;
  const p = a.fin, f = a.fr;
  shoulderAt(p, -1, 0, 0, 0, a.yaw, a.scale, origin);
  const scale = Math.hypot(sleeve[offset], sleeve[offset + 1], sleeve[offset + 2]);
  if (!(scale > 0)) return;
  // Fit the distance from the cuff to the palm and the thickness of
  // the rendered sleeve. A t-shirt overlaps a different part of the
  // upper arm on each close body. The far rig uses its own short cuff.
  const alongHand = shirt ? (hand === "heavy" ? 0.079 : 0.097) : 0.055;
  const fold = shirt ? Math.min(1, Math.max(0, p[CH.SB] * 2.5)) : 0;
  const cuff = shirt ? (hand === "heavy" ? 0.006 : 0.013) : 0.020;
  const radius = (thickness[shirt] ?? 0.054) + 0.009 * fold + cuff * a.scale / scale;
  for (let j = 0; j < 3; j++) {
    shoulder[j] = f[torso + 9 + j] - BODY.SH_X * f[torso + j] + BODY.SH_Y * f[torso + 3 + j];
    origin[j] = shoulder[j] - origin[j];
  }
  let x = sleeve[offset + 12] + alongHand * sleeve[offset] - 0.090 * sleeve[offset + 4] - radius * sleeve[offset + 8];
  let y = sleeve[offset + 13] + alongHand * sleeve[offset + 1] - 0.090 * sleeve[offset + 5] - radius * sleeve[offset + 9];
  let z = sleeve[offset + 14] + alongHand * sleeve[offset + 2] - 0.090 * sleeve[offset + 6] - radius * sleeve[offset + 10];
  const k = ease(blend), pole = shirt ? 0.22 : 0.70;
  let bx = sleeve[offset] - pole * sleeve[offset + 4];
  let by = sleeve[offset + 1] - pole * sleeve[offset + 5];
  let bz = sleeve[offset + 2] - pole * sleeve[offset + 6];
  if (k < 1) {
    // A straight blend of joint angles cuts through the arm on release.
    // Arc the wrist around the back of the sleeve in world space. The
    // elbow follows its free swing until the hand comes into contact.
    wristFrame(a, p, -1, flat, wrist);
    // wristFrame uses a 235 mm cuff. The crowd rig uses 236 mm.
    const hx = wrist[9] + origin[0] - a.x - 0.001 * wrist[3];
    const hy = wrist[10] + origin[1] - a.y - 0.001 * wrist[4];
    const hz = wrist[11] + origin[2] - a.z - 0.001 * wrist[5];
    const ox = hx - shoulder[0], oy = hy - shoulder[1], oz = hz - shoulder[2];
    const q = (wrist[3] * ox + wrist[4] * oy + wrist[5] * oz) / (ox * ox + oy * oy + oz * oz);
    const px = wrist[3] - ox * q, py = wrist[4] - oy * q, pz = wrist[5] - oz * q;
    const arc = k * (1 - k), swing = (1 - k) / Math.max(0.052, Math.hypot(px, py, pz));
    bx = k * bx + swing * px;
    by = k * by + swing * py - arc;
    bz = k * bz + swing * pz;
    const co = Math.cos(a.yaw), si = Math.sin(a.yaw);
    // Offset the midpoint of the straight reach 14 cm back, 3.5 cm
    // sideways and 6.5 cm down to clear the guide's own waist.
    x += (1 - k) * (hx - x) + arc * (0.14 * co - 0.56 * si);
    y += (1 - k) * (hy - y) - arc * 0.26;
    z += (1 - k) * (hz - z) - arc * (0.14 * si + 0.56 * co);
  }
  // Put the cuff on the outside of the sleeve, with the elbow trailing.
  // Project an elbow pole into the plane normal to the reach so the elbow
  // stays on the same side as either shoulder rises or falls.
  const sx = shoulder[0], sy = shoulder[1], sz = shoulder[2];
  let dx = x - sx, dy = y - sy, dz = z - sz;
  const dist = Math.hypot(dx, dy, dz) || 1;
  dx /= dist; dy /= dist; dz /= dist;
  const upper = BODY.UARM * a.scale, fore = 0.236 * a.scale;
  const d = Math.max(0.14, Math.min(dist, upper + fore - 0.002));
  const along = (d * d + upper * upper - fore * fore) / (2 * d);
  const dot = bx * dx + by * dy + bz * dz;
  bx -= dot * dx; by -= dot * dy; bz -= dot * dz;
  const r = Math.sqrt(Math.max(0, upper * upper - along * along)) / (Math.hypot(bx, by, bz) || 1);
  const ex = sx + along * dx + r * bx, ey = sy + along * dy + r * by, ez = sz + along * dz + r * bz;
  armFrom(p, -1, origin[0], origin[1], origin[2], a.yaw, a.scale, ex, ey, ez, x, y, z);
  wristFrame(a, p, -1, flat, wrist);
  const side = shirt ? 0.59 : 0, back = shirt ? 0.8074 : 1;
  const nx = (side * sleeve[offset] - back * sleeve[offset + 8]) / scale;
  const ny = (side * sleeve[offset + 1] - back * sleeve[offset + 9]) / scale;
  const nz = (side * sleeve[offset + 2] - back * sleeve[offset + 10]) / scale;
  const ax = nx * wrist[0] + ny * wrist[1] + nz * wrist[2];
  const ay = nx * wrist[3] + ny * wrist[4] + nz * wrist[5];
  const az = nx * wrist[6] + ny * wrist[7] + nz * wrist[8];
  // Align to the surface only on the final approach. Following the
  // moving sleeve sooner makes the hand flip over during a running stride.
  const fit = ease((blend - 0.71) / 0.29), h = a.mi * 8 + 4;
  const turn = 1.15 + fit * (Math.atan2(az, -ax) - 1.15);
  palm[h] += k * (turn - palm[h]);
  const limit = shirt ? 0.93 : 0.75;
  const bend = 0.65 + fit * (Math.asin(Math.max(-limit, Math.min(limit, ay / a.scale))) - 0.65);
  palm[h + 1] += k * (bend - palm[h + 1]);
  palm[h + 2] += k * (0.48 - palm[h + 2]);
  palm[h + 3] += k * (-0.77 - palm[h + 3]);
  // people-near uses the right-hand row of the shared wrist transform.
  // Its pitch is signed in the forearm frame, without a handedness flag.
  a.cupWrist[2] = k * turn; a.cupWrist[3] = -k * bend; a.cupWrist[4] |= 2;
  a.rightHand[2] += k * (0.16 - a.rightHand[2]);
}

// A caution or a sidestep can take the guard away mid-grip. Start the
// free arm's springs at the last visible pose, not its hidden running swing.
export function releaseSleeve(a) {
  if (!a.posed || !(a.cupWrist[4] & 2)) return;
  for (const i of [CH.RR, CH.RA, CH.RE, CH.RT]) {
    a.pose[i] = a.was[i] = a.aim[i] = a.fin[i];
    a.speeds[i] = 0;
  }
  a.rightHand[0] = a.cupWrist[2];
  a.rightHand[1] = -a.cupWrist[3];
}
