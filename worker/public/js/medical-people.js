/**
 * medical-people.js — the people and the things of a rescue seen from close by: how somebody walks, kneels, lifts and holds,
 * and the stretcher, the collar and the blankets. rescue-medical.js says who does what.
 *
 *   const p = new Person(); p.join(actor, { up, hat })      somebody from the care pool of crowd-life.js
 *   p.at(x, z, yaw)  p.pose(STAND, sec)  p.walk(speed, [[x, z], ...], yaw)  p.hand(0 left | 1 right, () => out, sec, "GRIP")
 *   p.step(dt, room)                                        once a frame, room: { ground(x, z), out(p) }
 *
 * Everything is told for a car whose driver leaves it to the left (+x). For the other side the whole scene is mirrored
 * when it is written out, so one choreography does for both. A foot stands where it was put until it is lifted again.
 */
import { CH, BODY, armTo, armFrom, bodyCapsules, neckAim, shoulderAt } from "./crew-space.js";
import { down, knees, sway } from "./crew-motion.js";

const { SB, SR, SY, HP, HY, LR, LA, LE, RR, RA, RE, HL, KL, HR, KR, BOB, RP, HA, LT, RT } = CH;
const N = 20, TAU = Math.PI * 2, LEGS = [HL, KL, HR, KR, HA], ARMS = [[LR, LA, LE, LT], [RR, RA, RE, RT]];
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const mix = (a, b, t) => a + (b - a) * t;
export const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (t * (6 * t - 15) + 10));
export const wrap = (a) => { a %= TAU; return a > Math.PI ? a - TAU : a < -Math.PI ? a + TAU : a; };
const table = (o) => { const P = new Float32Array(N); for (const k in o) P[CH[k]] = o[k]; return P; };

// ---------------------------------------------------------------- how somebody holds himself
export const STAND = table({ SB: 0.03, HP: 0.06, LR: 0.03, LA: 0.10, LE: 0.24, RR: 0.05, RA: 0.11, RE: 0.28, HL: 0.06, KL: 0.09, HR: -0.02, KR: 0.03, HA: 0.05, LT: 0.1, RT: 0.1 });
export const POSES = {
  STAND,
  EASY: table({ SB: 0.02, SR: 0.03, HP: 0.10, LR: 0.30, LA: 0.10, LE: 1.05, LT: 0.75, RR: 0.02, RA: 0.12, RE: 0.22, HL: 0.10, KL: 0.18, HR: -0.02, KR: 0.02, HA: 0.05 }),
  HIPS: table({ SB: 0.02, HP: 0.12, LR: -0.34, LA: 0.62, LE: 1.66, LT: 0.90, RR: -0.34, RA: 0.62, RE: 1.66, RT: 0.90, HL: 0.07, KL: 0.12, HR: -0.02, KR: 0.03, HA: 0.08 }),
  // over the side of the cockpit: the thighs lean against the car, the feet stay behind, the back is long
  // (both legs as long as they are: a leg with something to spare pushes its knee into the car)
  LEAN: table({ SB: 0.62, HP: 0.02, LR: 0.9, LA: 0.08, LE: 0.4, RR: 0.9, RA: 0.08, RE: 0.4, HL: -0.14, KL: 0.04, HR: -0.12, KR: 0.04, HA: 0.09 }),
  LEAN_FAR: table({ SB: 0.98, HP: -0.22, LR: 1.2, LA: 0.08, LE: 0.3, RR: 1.2, RA: 0.08, RE: 0.3, HL: -0.24, KL: 0.03, HR: -0.22, KR: 0.03, HA: 0.10 }),
  KNEE: table({ SB: 0.26, HP: 0.16, LR: 0.7, LA: 0.08, LE: 0.7, RR: 0.7, RA: 0.08, RE: 0.7, HL: 1.42, KL: 1.42, HR: -0.04, KR: 1.55, HA: 0.07 }),
  KNEES: table({ SB: 0.20, HP: 0.30, LR: 0.6, LA: 0.08, LE: 0.7, RR: 0.6, RA: 0.08, RE: 0.7, HL: 0.20, KL: 1.74, HR: 0.16, KR: 1.70, HA: 0.07 }),
  HEELS: table({ SB: 0.34, HP: 0.34, LR: 0.7, LA: 0.08, LE: 0.7, RR: 0.7, RA: 0.08, RE: 0.7, HL: 0.92, KL: 2.42, HR: 0.88, KR: 2.38, HA: 0.09 }),
  SQUAT: table({ SB: 0.42, HP: 0.02, LR: 0.6, LA: 0.05, LE: 0.15, RR: 0.6, RA: 0.05, RE: 0.15, HL: 1.62, KL: 2.05, HR: 1.40, KR: 2.02, HA: 0.14 }),
  BEND: table({ SB: 0.86, HP: -0.05, LR: 0.9, LA: 0.05, LE: 0.15, RR: 0.9, RA: 0.05, RE: 0.15, HL: 0.55, KL: 0.72, HR: 0.40, KR: 0.66, HA: 0.09 }),
  CARRY: table({ SB: 0.05, SR: 0, HP: 0.05, LR: 0.02, LA: 0.14, LE: 0.10, RR: 0.02, RA: 0.14, RE: 0.10, HL: 0.05, KL: 0.08, HR: -0.02, KR: 0.04, HA: 0.05 }),
  BOWED: table({ SB: 0.07, HP: 0.62, LR: 0.34, LA: 0.02, LE: 0.70, LT: 0.80, RR: 0.36, RA: 0.02, RE: 0.68, RT: 0.82, HL: 0.02, KL: 0.03, HR: 0.02, KR: 0.03, HA: 0.05 }),
  CALL: table({ SB: -0.03, SR: -0.037, SY: -0.05, HP: -0.12, LR: 0.05, LA: 0.12, LE: 0.3, RR: 2.55, RA: 0.20, RE: 0.49, RT: 0.16, HL: 0.10, KL: 0.12, HR: -0.05, KR: 0.03, HA: 0.09 }),
  // a screen by its upper edge, at arm's length; and the cutter in both hands
  SCREEN: table({ SB: 0.03, HP: 0.12, LR: 2.02, RR: 2.02, LA: 0.40, RA: 0.40, LE: 0.28, RE: 0.28, HL: 0.06, KL: 0.09, HR: -0.03, KR: 0.03, HA: 0.08 }),
  CUT: table({ SB: 0.36, HP: 0.28, LR: 0.98, LA: 0.04, LE: 0.66, LT: 0.45, RR: 0.72, RA: 0.12, RE: 1.05, RT: 0.40, HL: 0.40, KL: 0.45, HR: -0.12, KR: 0.25, HA: 0.09 }),
  // on his knees and one hand, his face where the window is when the car lies on its side or on its back
  LOW: table({ SB: 1.12, HP: -0.42, LR: 1.35, LA: 0.12, LE: 0.35, RR: 1.10, RA: 0.10, RE: 0.70, HL: 0.62, KL: 1.80, HR: 0.52, KR: 1.72, HA: 0.09 }),
  PUSH: table({ SB: 0.52, HP: -0.10, LR: 1.25, LA: 0.06, LE: 0.55, RR: 1.25, RA: 0.06, RE: 0.55, HL: 0.72, KL: 0.78, HR: -0.28, KR: 0.34, HA: 0.07 }),
  CLAP: table({ SB: 0.03, HP: 0.05, LR: 0.72, LA: 0.02, LE: 1.25, LT: 0.42, RR: 0.72, RA: 0.02, RE: 1.25, RT: 0.42, HL: 0.05, KL: 0.08, HR: -0.02, KR: 0.03, HA: 0.05 }),
};

/** Which of the captured movements goes with a pose (crew-motion.js), and how much of it: somebody who lies or crawls holds still. */
const LIFE = { LEAN: "lean", LEAN_FAR: "lean", CUT: "lean", BEND: "lift", SQUAT: "lift", PUSH: "push", KNEE: "kneel", KNEES: "kneel", HEELS: "kneel", LOW: null };
/** The height of an arm as one goes round with it: from behind the back over the front to overhead, never the other way. */
const before = (a) => { a = wrap(a); return a < -1.5 ? a + TAU : a; };
const Q0 = [0, 0, 0], _s = new Float64Array(3), LONG = 0.545, MOST = [[-0.25, 1.35], [-0.6, 0.6], [0, 0.85]];

/** One hand: where it goes, and from which angles of the arm it set out. */
class Hand {
  constructor() { this.at = new Float64Array(3); this.from = new Float32Array(4); this.now = new Float32Array(4); this.drawn = new Float32Array(4); this.glove = new Float32Array(5); this.opening = new Float32Array(5); this.clear(); }
  clear() { this.shell?.fill(0); this.posed = this.on = false; this.fresh = false; this.fn = null; this.t = 1; this.d = 1; this.shape = "LOOSE"; this.twist = 0.35; this.miss = 0; }
}

const LATE = new Float32Array(N); LATE[LR] = LATE[RR] = 0.07; LATE[LA] = LATE[RA] = 0.10; LATE[LE] = LATE[RE] = 0.16; LATE[LT] = LATE[RT] = 0.14; LATE[HP] = 0.05;

export class Person {
  constructor(id) {
    this.id = id;
    this.P = new Float32Array(N); this.a0 = new Float32Array(N); this.a1 = new Float32Array(N); this.out = new Float32Array(N); this.ik = new Float32Array(N);
    this.sight = new Float64Array(3); this.bearing = new Float64Array(3);
    this.v0 = new Float32Array(N); this.vel = new Float32Array(N); this.base = new Float32Array(N);
    this.hands = [new Hand(), new Hand()]; this.shapes = ["LOOSE", "LOOSE"]; this.way = new Float64Array(32);
    this.clear();
  }
  clear() {
    this.supportsShoulder = this.besideSill = false;
    this.openKnee = 0;
    this.reachStep = 0.46;
    this.actor = null; this.used = false; this.shown = true; this.seed = 0; this.scale = 1;
    this.x = this.z = this.y = this.yaw = 0; this.sx = this.sz = 0; this.up = 0; this.t = 0; this.offX = this.offZ = 0; // off: how far others have pushed him from his place
    this.wayN = this.wayI = 0; this.v = 0; this.vmax = 1.3; this.want = 0; this.turned = true; this.back = false; this.onEnd = null;
    this.gait = 0; this.legs = 0; this.turn = 0;
    this.anew = true; this.dt = 0; this.poseT = this.poseD = 1; this.free = true; this.still = 0; this.kneel = 0; this.life = "wait";
    this.signal = 0; this._signalAt = 0; this.signalRoll = 0.82;
    this.balance = this.looking = false; this.lookFn = null; this.ly = this.lp = 0; this.lookW = 0;
    this.help = [0, 0, 0]; this.aid = [0, 0, 0]; // bend, turn and crouch that bring the hands to where they are wanted
    this.wayNew = false; this.jam = 0; this.left = 1e9; this.turnI = 0; this.close = true; this.foot = NaN;
    for (const h of this.hands) h.clear();
  }
  join(a, seed) { this.actor = a; this.seed = seed; this.scale = a ? a.scale : 1; this.t = seed * 7.3 % 11; return this; }

  // ---- orders. Seconds are how long the change takes; 0: at once
  at(x, z, yaw = this.yaw) { this.reachStep = 0.46; this.x = x; this.z = z; this.offX = this.offZ = 0; this.yaw = this.want = yaw; this.wayN = 0; this.v = 0; this.legs = 0; this.up = 0; this.onCar = false; this.shut = false; this.back = false; this.onEnd = null; this.shown = true; return this; }
  pose(name, d = 0.6, more = null) {
    const T = typeof name === "string" ? POSES[name] : name;
    if (d <= 0) { this.a0.set(T); this.a1.set(T); } else { this.a0.set(this.P); this.a1.set(T); const u = this.help, A = this.a0; A[SB] -= u[0]; A[SY] -= u[1]; A[HL] -= u[2]; A[HR] -= u[2]; A[KL] -= u[2] * 2; A[KR] -= u[2] * 2; }
    if (more) for (const k in more) { this.a1[CH[k]] = more[k]; if (d <= 0) this.a0[CH[k]] = more[k]; }
    for (let k = 0; k < N; k++) this.v0[k] = d > 0 && this.poseT < this.poseD && k < HL ? clamp(this.vel[k], -2.5, 2.5) : 0;
    this.signal = name === "CALL" ? 1 : d > 0 && this.name === "CALL" ? -1 : 0;
    this.poseT = 0; this.poseD = Math.max(d, 1e-3); this.name = name; this.kneel = d > 0.25 ? knees(this.a0, this.a1) : 0; this.life = name in LIFE ? LIFE[name] : "wait";
    if (d <= 0) this.P.set(this.a1);
    this.free = name === "STAND" || name === "EASY";
    if (name === "CALL") { this._signalAt = this.t; this.signalRoll = 0.82; }
    return this;
  }
  /** Along these places; yaw: how he stands there (NaN: as he came). back: he keeps his heading and steps backwards or to where he does not look. */
  walk(v, pts, yaw = NaN, back = false) {
    this.wayN = pts.length; this.wayI = 0; this.vmax = v; this.back = back;
    for (let k = 0; k < pts.length; k++) { this.way[k * 2] = pts[k][0]; this.way[k * 2 + 1] = pts[k][1]; }
    this.endYaw = yaw; this.wayNew = true; this.jam = 0; this.left = 1e9;
    return this;
  }
  /** Already on his way when the picture begins. */
  going() { this.v = this.vmax; this.legs = 1; const dx = this.way[0] - this.x, dz = this.way[1] - this.z; if (!this.back) this.yaw = this.want = Math.atan2(dx, dz); this.gait = this.seed * 0.37 % 1; return this; }
  face(yaw) { this.want = yaw; return this; }
  toward(x, z) { return this.face(Math.atan2(x - this.x, z - this.z)); }
  /** fn returns a place [x, y, z] of the scene for the hand; null lets the arm go back to what the pose says. */
  hand(i, fn, d = 0.6, shape = fn ? "GRIP" : "LOOSE", twist = 0.35) {
    const h = this.hands[i];
    h.opening.set(h.glove);
    h.from.set(h.now); h.fn = fn; h.t = d > 0 ? 0 : 1; h.d = Math.max(d, 1e-3); h.shape = shape; h.twist = twist; h.fresh = !!fn;
    return this;
  }
  both(f0, f1, d, shape) { return this.hand(0, f0, d, shape).hand(1, f1, d, shape); }
  letGo(d = 0.6) { return this.hand(0, null, d).hand(1, null, d); }
  /** fn returns the place he looks at, null: ahead. */
  look(fn) { this.lookFn = fn; return this; }

  get arrived() { return this.wayN === 0; }

  // ---- one frame
  _advance(dt) {
    if (!this.wayN) { this.v = Math.max(0, this.v - 2.6 * dt); return; }
    let left = 0, x = this.x, z = this.z;
    for (let k = this.wayI; k < this.wayN; k++) { left += Math.hypot(this.way[k * 2] - x, this.way[k * 2 + 1] - z); x = this.way[k * 2]; z = this.way[k * 2 + 1]; }
    const v = Math.min(this.vmax, Math.sqrt(2 * 1.5 * left) + 0.08);
    this.v += clamp(v - this.v, -3.2 * dt, (this.vmax > 2 ? 3.4 : 1.7) * dt);
    this.jam = this.pushed > 0.012 && left > this.left - 0.002 && left < 0.35 ? this.jam + dt : 0; this.left = left;
    if (this.jam > 0.3) { this.wayI = this.wayN; this.v = 0; } // there is no more room than this
    let ds = this.v * dt;
    while (ds > 0 && this.wayI < this.wayN) {
      const k = this.wayI * 2, dx = this.way[k] - this.x, dz = this.way[k + 1] - this.z, d = Math.hypot(dx, dz);
      if (d <= ds + 0.004) { this.x = this.way[k]; this.z = this.way[k + 1]; ds -= d; this.wayI++; } else { this.x += dx / d * ds; this.z += dz / d * ds; ds = 0; }
    }
    if (this.wayI >= this.wayN) { this.wayN = 0; this.v = Math.min(this.v, 0.25); if (this.endYaw === this.endYaw) this.want = this.endYaw; const f = this.onEnd; this.onEnd = null; f?.(); return; }
    if (this.back) return;
    // he turns towards a point a little further on, so a corner becomes a bend
    let ahead = 0.45 + 0.25 * this.v, k = this.wayI, px = this.x, pz = this.z;
    for (; k < this.wayN; k++) { const qx = this.way[k * 2], qz = this.way[k * 2 + 1], d = Math.hypot(qx - px, qz - pz); if (d >= ahead) { px += (qx - px) / d * ahead; pz += (qz - pz) / d * ahead; break; } ahead -= d; px = qx; pz = qz; }
    if (Math.hypot(px - this.x, pz - this.z) > 0.12) this.want = Math.atan2(px - this.x, pz - this.z);
  }
  /** Who leans over or straightens up moves his hips; the feet stay where they are. */
  _planted(k) {
    const P = this.P, T = BODY.THIGH, C = BODY.SHIN, stands = P[KL] < 1.0 && P[KR] < 1.0;
    const f = stands ? (1 - k) * 0.5 * this.scale * (T * (Math.sin(P[HL]) + Math.sin(P[HR])) + C * (Math.sin(P[HL] - P[KL]) + Math.sin(P[HR] - P[KR]))) : NaN, d = f - this.foot;
    if (Math.abs(d) < 0.03) {
      // Keep a little weight over the heels as the bed rises. The
      // planted boot solve takes up the rest of the knee extension.
      const step = this.liftingBed ? 0.75 * d : d;
      this.x -= Math.sin(this.yaw) * step;
      this.z -= Math.cos(this.yaw) * step;
    }
    this.foot = f;
  }
  /** Legs from where the feet are: a foot on the ground goes back exactly as fast as he goes forward. */
  _step(dt, way, cutSpeed) {
    // A cut may start mid-stride. Sample a free arm swing at that speed.
    // Keep the planted solve for people holding a load. The foot solver
    // already starts them in stride after their grips settle.
    const P = this.P, v = cutSpeed ?? Math.abs(way) / Math.max(dt, 1e-4), run = clamp((v - 1.9) / 0.8, 0, 1), turning = Math.abs(this.turn) > 0.25;
    const w = v < 0.9 && this.a1[HL] < -0.1 && this.a1[HR] < -0.1 ? 0 : v > 0.06 || turning && this.legs + v > -1 ? 1 : 0; // who leans over something shuffles, his feet stay behind him
    this.legs += clamp(w - this.legs, -dt / 0.28, dt / 0.16);
    if (this.legs <= 0) return;
    const S = v < 1 ? 0.16 + 0.46 * v : Math.min(1.05, 0.62 + 0.20 * (v - 1)), duty = mix(0.60, 0.36, run);
    this.gait = (this.gait + (way + (turning && v < 0.3 ? Math.min(Math.abs(this.turn), 3) * 0.13 * dt : 0)) / (2 * S)) % 1;
    if (this.gait < 0) this.gait += 1;
    const T = BODY.THIGH, C = BODY.SHIN, low = 0.796 - 0.035 * run + 0.010 * Math.cos(this.gait * TAU * 2), R = duty * 2 * S, k = ease(this.legs);
    for (let i = 0; i < 2; i++) {
      let p = (this.gait + i * 0.5) % 1, x, y;
      const f0 = mix(0.44, 0.40, run) * R, f1 = f0 - R;
      if (p < duty) { const u = p / duty; x = f0 - R * u; y = 0.085 * Math.max(0, (u - 0.62) / 0.38) ** 1.6; }
      else { const u = (p - duty) / (1 - duty), q = u * u * (3 - 2 * u); x = mix(f1, f0, q); y = 0.085 * (1 - q) + (0.05 + 0.05 * Math.min(v, 1.6) + 0.20 * run) * Math.sin(Math.PI * Math.min(1, u * 1.04)) ** 1.2; }
      const h = low - y, d = clamp(Math.hypot(x, h), 0.2, T + C - 0.004), a = Math.atan2(x, h);
      const knee = Math.PI - Math.acos(clamp((T * T + C * C - d * d) / (2 * T * C), -1, 1)), b = Math.acos(clamp((T * T + d * d - C * C) / (2 * T * d), -1, 1));
      const q0 = i ? HR : HL, q1 = i ? KR : KL;
      P[q0] = mix(P[q0], a + b, k); P[q1] = mix(P[q1], knee, k);
    }
    P[HA] = mix(P[HA], 0.02, k);
    P[SB] += k * (0.03 * Math.min(v, 1.4) + 0.14 * run);
    const s = Math.sin(this.gait * TAU);
    P[SY] += k * -0.05 * s * Math.min(1, v); P[SR] += k * 0.018 * Math.cos(this.gait * TAU) * Math.min(1, v);
    if (this.free) { const m = k * Math.min(1.2, v) * mix(0.30, 0.55, run); P[LR] += -m * s; P[RR] += m * s; P[LE] = mix(P[LE], mix(0.28, 1.45, run), k); P[RE] = mix(P[RE], mix(0.28, 1.45, run), k); }
  }

  step(dt, room, snap = false) {
    this.t += dt; this.dt = dt;
    if (this.wayNew) { this.wayNew = false; if (this.wayN) room.way?.(this); }
    const x0 = this.x, z0 = this.z;
    this._advance(dt);
    const dy = wrap(this.want - this.yaw), most = 3.4 * dt, by = clamp(dy * Math.min(1, 7 * dt), -most, most);
    this.yaw = wrap(this.yaw + by); this.turn = by / Math.max(dt, 1e-4);
    const mx = this.x - x0, mz = this.z - z0, along = mx * Math.sin(this.yaw) + mz * Math.cos(this.yaw), way = Math.hypot(mx, mz) * (along < 0 ? -1 : 1);
    this.y = room.ground(this.x, this.z) + this.up;
    // the pose, and what nobody can help: breathing, and the weight that goes from one leg to the other
    const P = this.P, come = this.poseT < this.poseD ? Math.min(1, (this.poseT += dt) / this.poseD) : 1, u = ease(come), t = this.t, s = this.seed * 6.28;
    const on = come < 1 ? come * (1 - come) ** 3 * this.poseD : 0;
    for (let k = 0; k < N; k++) {
      const l = LATE[k], was = this.base[k]; // the back goes first, the arms come after it
      P[k] = mix(this.a0[k], this.a1[k], l && come < 1 ? ease((come - l) / (1 - l)) : u) + (on ? this.v0[k] * on : 0); // what still moves goes on moving
      if (dt > 1e-4) this.vel[k] = (P[k] - was) / dt; this.base[k] = P[k];
    }
    if (come < 1 && this.kneel) { if (this.kneel > 0) down(P, this.a0, this.a1, come); else down(P, this.a1, this.a0, 1 - come); } // down on his knees and up again as people do it: the back first
    // Signal with a bent elbow leading the hand. The arm opens above
    // the head, settles once, then folds on the way back down.
    if (!this.hands[1].fn && (this.signal === 1 || this.signal === -1 && come < 1)) {
      const bend = Math.sin(Math.PI * u);
      P[RA] += 0.12 * bend;
      P[RE] += 0.54 * bend;
      P[RR] -= 0.12 * bend;
      P[SR] -= 0.033 * bend;
      if (this.signal === 1) {
        const at = Math.max(0, t - this._signalAt - this.poseD);
        // The elbow gives as the hand comes to rest. The other arm falls
        // behind the turn, then hangs loosely, with no cyclic salute.
        const settle = 1 - Math.exp(-3.3 * at);
        P[RA] += 0.043 * Math.sin(6.7 * at) * Math.exp(-2.4 * at);
        P[RR] -= 0.085 * settle;
        P[RE] += (0.13 + 0.017 * Math.sin(3.6 * at + s)) * settle;
        P[SR] += 0.018 * settle;
        if (!this.hands[0].fn) {
          P[LR] -= 0.14 * bend + 0.055 * Math.sin(6.1 * at) * Math.exp(-2.1 * at);
          P[LE] += 0.15 * bend - 0.085 * settle;
          P[LA] += 0.044 * bend;
        }
      }
    }
    P[SB] += 0.010 * Math.sin(t * 1.55 + s); // breath
    if (this.life) sway(P, this.life, t, this.seed % 1, (this.hands[0].on || this.hands[1].on ? 0.4 : this.life === "wait" ? 0.8 : 0.6) * (1 - this.legs), this.free ? 0.6 : 0); // with a hand on somebody he stays with him
    if (!snap) this._planted(ease(this.legs)); else this.foot = NaN;
    this._step(dt, way, snap && this.free && this.legs > 0 ? this.v : undefined);
    // Resolve moving targets before the hand solver reuses its scratch space.
    const at = this.lookFn?.();
    this.looking = !!at;
    if (at) { this.sight[0] = at[0]; this.sight[1] = at[1]; this.sight[2] = at[2]; }
    // The rescuer kneeling on the sidepod already has the helmet
    // in both hands. Others can still bend freely to remove the wheel.
    const carrying = room.steadyHands || this.onCar;
    this.balance = this.looking && !carrying;
    if (carrying) this._look(P, dt, snap, true);
    // hands
    for (const h of this.hands) { const g = h.fn?.(); h.on = !!g; if (g) { h.at[0] = g[0]; h.at[1] = g[1]; h.at[2] = g[2]; } }
    const inward = this.hands[0].fn?.handle?.turnIn;
    if (inward && this.hands[0].on) P[SY] -= inward();
    this._reach(dt, room, snap);
    // Free of the load, the head can compensate for the final bend
    // over the halo. In either case the eyes finish on the moving target.
    if (!carrying) this._look(P, dt, snap, false);
    const Q = this.ik; Q.set(P);
    for (let i = 0; i < 2; i++) {
      const h = this.hands[i], A = ARMS[i];
      if (h.fresh && h.on) { h.fresh = false; if (room.inside && !snap) this._elbow(Q, i, room); }
      h.miss = h.on ? armTo(Q, i ? -1 : 1, this.x, this.y, this.z, this.yaw, this.scale, h.at[0], h.at[1], h.at[2], h.twist) : 0;
      if (h.t < 1) h.t = Math.min(1, h.t + dt / h.d);
      const k = ease(h.t), fold = h.t < 1 ? Math.sin(Math.PI * k) * clamp(Math.abs(before(Q[A[0]]) - before(h.from[0])) - 0.35, 0, 0.8) * clamp(1.6 - h.from[2] - Math.max(0, Q[A[2]]) * 0.5, 0, 1) : 0; // up along the body and then out, not in one stiff arc
      // When the open hand clears the hoop, shoulder roll and swing
      // turn together. Leave some speed in reserve for the moving torso.
      const rate = h.fn?.turnRate ?? 10;
      for (let c = 0; c < 4; c++) {
        const e = A[c], f = c ? h.from[c] : before(h.from[c]), q = c ? Q[e] : before(Q[e]);
        P[e] = h.t < 1 ? f + (q - f) * k + (c === 2 ? fold : c === 0 ? -0.45 * fold : 0) : q;
        if (c === 0) P[e] = Math.max(P[e], -1.05);
        else if (c === 2) P[e] = Math.min(P[e], 2.55);
        if (!snap) {
          const most = (c === 2 ? 13 : rate) * dt, delta = P[e] - h.now[c];
          const step = c === 1 || c === 2 ? delta : wrap(delta);
          if (Math.abs(step) > most) P[e] = h.now[c] + Math.sign(step) * most;
        }
        h.now[c] = P[e];
      }
    }
    room.out(this);
  }
  _look(P, dt, snap, carrying) {
    const at = this.sight;
    let yaw = 0, pitch = 0;
    if (this.looking && carrying) {
      // Both hands transmit the driver's weight. Reserve room for the
      // head before reaching and let the neck follow the shoulder roll.
      const dx = at[0] - this.x, dz = at[2] - this.z;
      const h = this.y + 1.5 * this.scale - (1 - Math.cos(P[SB])) * 0.45 - (P[KL] > 1.2 && P[KR] > 1.2 ? 0.42 : 0);
      yaw = clamp(wrap(Math.atan2(dx, dz) - this.yaw - P[SY]), -1.2, 1.2);
      pitch = clamp(Math.atan2(h - at[1], Math.hypot(dx, dz) + 0.05) - P[SB], -0.95, 0.95);
    } else if (this.looking) {
      neckAim(P, this.x, this.y, this.z, this.yaw, this.scale, at, this.bearing);
      yaw = this.bearing[0]; pitch = this.bearing[1];
      // Keep the same shoulder as a target crosses directly behind.
      if (Math.abs(this.bearing[2]) > 2.65 && yaw * this.ly < 0 && Math.abs(this.ly) > 0.6) yaw = -yaw;
    }
    const q = snap ? 1 : 1 - Math.exp(-(carrying ? 6 : 8) * dt);
    this.ly += (yaw - this.ly) * q;
    this.lp += (pitch - this.lp) * q;
    this.lookW += ((this.looking ? 1 : 0) - this.lookW) * q;
    P[HY] = mix(P[HY], this.ly, this.lookW); P[HP] = mix(P[HP], this.lp, this.lookW);
  }
  /** The bend of an elbow that keeps the arm out of the bodywork. */
  _elbow(Q, i, room) {
    const h = this.hands[i], own = h.twist; let best = Infinity, pick = own;
    for (const w of [own, own + 0.4, own + 0.8, own - 0.35]) {
      armTo(Q, i ? -1 : 1, this.x, this.y, this.z, this.yaw, this.scale, h.at[0], h.at[1], h.at[2], w);
      const c = room.inside(this, Q, this.x, this.z, i) + 0.02 * Math.abs(w - own); if (c < best - 1e-4) { best = c; pick = w; }
    }
    h.twist = pick;
  }
  /** What it costs him to hold himself like this, and how far his hands still are from where they belong. */
  _cost(q, dx = 0, dz = 0, room = null, top = Infinity) {
    const P = this.P, b = P[SB], y = P[SY], l = P[HL], k = P[KL], r = P[HR], n = P[KR];
    P[SB] = b + q[0]; P[SY] = y + q[1]; P[HL] = l + q[2]; P[KL] = k + q[2] * 2; P[HR] = r + q[2]; P[KR] = n + q[2] * 2;
    let c = 0.25 * q[0] * q[0] + 0.18 * q[1] * q[1] + 1.1 * q[2] * q[2] + 3 * ((this.sx + dx) ** 2 + (this.sz + dz) ** 2); // everybody has a place of his own: the farther from it, the dearer
    for (let i = 0; i < 2; i++) {
      const h = this.hands[i]; if (!h.on) continue;
      shoulderAt(P, i ? -1 : 1, this.x + dx, this.y, this.z + dz, this.yaw, this.scale, _s);
      const d = Math.hypot(h.at[0] - _s[0], h.at[1] - _s[1], h.at[2] - _s[2]) - (h.fn?.handle?.reach ?? LONG) * this.scale;
      if (d > 0) c += 60 * d * d + 0.8 * d;
    }
    if (room && c < top) { const d = room.inside(this, P, this.x + dx, this.z + dz); c += 5 * d + 45 * d * d; }
    P[SB] = b; P[SY] = y; P[HL] = l; P[KL] = k; P[HR] = r; P[KR] = n;
    return c;
  }
  /** Nobody stretches an arm that is too short: he bends, turns or goes into his knees, and at a cut he stands where he can reach. */
  _reach(dt, room, snap) {
    const P = this.P, q = this.aid, u = this.help, any = this.hands[0].on || this.hands[1].on, knees = P[KL] < 1.0 && P[KR] < 1.0;
    const S = room.inside ? room : null, tight = S && (any || snap) && (snap || this.close);
    if (!any && !snap) { q[0] = q[1] = q[2] = 0; } else {
      if (!knees || !any) q[2] = 0;
      if (!any) q[0] = q[1] = 0;
      const deep = knees && room.knee?.(this) ? 0 : MOST[2][1]; if (q[2] > deep) q[2] = Math.max(deep, q[2] - 0.8 * dt); // right in front of the car there is no room for a bent knee
      const step = !snap, turn = this.turnI = (this.turnI + 1) % 6; // on the move one thing at a time, that is enough
      if (!(step && tight && turn & 1)) {
        let best = this._cost(q, 0, 0, tight ? S : null);
        if (snap && S && any) { // a rough look round first: nearer or farther, more or less bent
          const s = Math.sin(this.yaw), c = Math.cos(this.yaw), b0 = P[SB]; let pick = null;
          for (const f of this.up ? [0] : [0, 0.08, 0.16, 0.24, -0.10, -0.2]) for (const b of [0.2, 0.5, 0.8, 1.05, 1.25]) {
            const dx = s * f, dz = c * f; if (f && (Math.hypot(this.sx + dx, this.sz + dz) > this.reachStep || room.keeps && !room.keeps(this.x + dx, this.z + dz))) continue;
            Q0[0] = b - b0; Q0[1] = q[1]; Q0[2] = 0; const v = this._cost(Q0, dx, dz, S, best); if (v < best - 1e-5) { best = v; pick = [Q0[0], dx, dz]; }
          }
          if (pick) { q[0] = pick[0]; q[2] = 0; this.x += pick[1]; this.z += pick[2]; this.sx += pick[1]; this.sz += pick[2]; }
        }
        for (let n = 0, s = snap ? 0.32 : 0.06; n < (snap ? 12 : tight ? 1 : 2); n++, s *= snap ? 0.72 : 0.4) {
          if (any) for (let k = step && tight ? turn >> 1 : 0, to = step && tight ? k + 1 : 3; k < to; k++) { if (k === 2 && (!knees || snap && n < 4)) continue; for (let e = 1; e >= -1; e -= 2) {
            const was = q[k], base = k ? 0 : P[SB]; q[k] = clamp(was + e * s, MOST[k][0] - base, (k === 2 ? Math.max(deep, was) : MOST[k][1]) - base);
            const c = this._cost(q, 0, 0, tight ? S : null, best); if (c < best - 1e-6) { best = c; break; } q[k] = was;
          } }
          if (snap && S) for (let a = 0; a < 6; a++) { // a better place to stand
            const dx = Math.sin(a * 1.0472) * s * 0.5, dz = Math.cos(a * 1.0472) * s * 0.5, far = Math.hypot(this.sx + dx, this.sz + dz); if (far > (this.up ? 0.09 : this.reachStep) || room.keeps && !room.keeps(this.x + dx, this.z + dz)) continue;
            const c = this._cost(q, dx, dz, S, best); if (c < best - 1e-5) { best = c; this.x += dx; this.z += dz; this.sx += dx; this.sz += dz; }
          }
        }
        if (snap && S) this.close = room.near?.(this) !== false;
      }
    }
    const f = snap ? 1 : 1 - Math.exp(-7 * dt);
    for (let k = 0; k < 3; k++) u[k] += (q[k] - u[k]) * f;
    P[SB] += u[0]; P[SY] += u[1]; P[HL] += u[2]; P[HR] += u[2]; P[KL] += u[2] * 2; P[KR] += u[2] * 2;
  }
  /** At once where the orders lead, without a way there. */
  settle(room) {
    if (this.wayNew) { this.wayNew = false; if (this.wayN) room.way?.(this); }
    const w = this.wayN, v = this.v; this.wayN = 0; this.poseT = this.poseD; this.sx = this.sz = 0;
    for (const h of this.hands) h.t = 1;
    for (const h of this.hands) h.fresh = false;
    if (this.actor?.tread) this.actor.tread.cut = true;
    this.anew = true;
    this.step(1e-4, room, true); this.step(1e-4, room, true);
    if (room.inside && (!this.up || this.onCar)) for (let i = 0; i < 2; i++) if (this.hands[i].on) { this.ik.set(this.P); this._elbow(this.ik, i, room); }
    this.wayN = w; this.v = v; this.legs = v > 0.05 ? 1 : 0;
    return this;
  }
  shoulder(i, out) { shoulderAt(this.P, i ? -1 : 1, this.x, this.y, this.z, this.yaw, this.scale, out); return out; }

  /** How far the arm can turn about its own axis in this frame. */
  twist(i, dt) {
    const A = ARMS[i], P = this.P, was = this.hands[i].drawn;
    const r = (P[A[0]] - was[0]) * 0.5, out = P[A[1]];
    // As the arm reaches sideways, raising it and turning it can be
    // the very same rotation. Take the twist of the relative frame
    // about local Y, so a change of angles alone never spins the glove.
    const spin = 2 * Math.atan2(Math.sin(r) * Math.sin((out + was[1]) * 0.5),
      Math.cos(r) * Math.cos((out - was[1]) * 0.5));
    const angle = wrap(P[A[3]] - was[3] - spin), limit = 10 * dt;
    return Math.abs(angle) > limit ? wrap(P[A[3]] - angle + Math.sign(angle) * limit) : P[A[3]];
  }

  /** For the actor of crowd-life.js: the angles, mirrored if the scene is. */
  write(O, mirrored, body) {
    let P = this.P;
    for (let i = 0; i < 2; i++) { // at the end of a straight arm a hand turns over, it does not flip
      const A = ARMS[i], h = this.hands[i];
      if (!this.anew && P[A[2]] < 0.35) P[A[3]] = this.twist(i, this.dt);
      for (let k = 0; k < 4; k++) h.drawn[k] = P[A[k]];
    }
    this.anew = false;
    const near = this.hands[0], far = this.hands[1];
    const S = far.fn?.intakeStage;
    if (near.on && far.on && far.fn?.intakeLip && S?.sc && !(S.rescue.space.wrecks[S.sc.index]?.flags & (1 << 8))) {
      // At the final contact solve the palm cups the round shell. Turn
      // around the planted shoulder so the lower glove keeps its hold.
      const lip = far.fn.intakeLip(), s = this.scale;
      this.shoulder(1, _s);
      const high = ease((lip[1] - far.at[1]) / .113);
      const need = (lip[2] - _s[2]) / s - BODY.UARM - .014;
      const turn = .40 * ease(need / .050) * (far.fn.advance?.() ?? ease(far.t)) * high;
      far.fn.overLip = ease(turn / .22);
      if (turn > 0) {
        const C = this.crownCaps ??= new Float64Array(16 * 7);
        bodyCapsules(P, this.x, this.y, this.z, this.yaw, s, C, this.balance);
        const posed = this.crownPose ??= new Float64Array(P.length);
        posed.set(P);
        const r = P[SR], b = P[SB], x = BODY.SH_X, y = BODY.SH_Y;
        const across = x * Math.cos(r) - y * Math.sin(r), up = x * Math.sin(r) + y * Math.cos(r);
        const rise = up * Math.cos(b), forward = up * Math.sin(b);
        const u = Math.cos(turn) * across - Math.sin(turn) * forward;
        const v = Math.sin(turn) * across + Math.cos(turn) * forward;
        posed[SY] += turn;
        posed[SB] = Math.atan2(v, rise);
        posed[SR] = Math.atan2(Math.hypot(v, rise), u) - Math.atan2(y, x);
        // Let the torso settle before reaching again, damping the
        // authored change of support while the hands remain planted.
        const chest = far.fn.chest ??= new Float64Array(3);
        const lag = far.fn.still && this.dt > 0 ? Math.exp(-43 * this.dt) * ease(turn / .18) : 0;
        for (let j = 0; j < 3; j++) {
          posed[j] += (chest[j] - posed[j]) * lag;
          chest[j] = posed[j];
        }
        far.fn.still = true;
        // Recover the original hand point on both arms.
        // For the far arm keep the hand, then choose the closest point
        // on the new elbow circle. Both segment lengths remain exact.
        for (let i = 0; i < 2; i++) {
          const side = i ? -1 : 1, o = (5 + 3 * i) * 7;
          let ex = C[o], ey = C[o + 1], ez = C[o + 2];
          const hx = ex + (C[o + 3] - ex) * BODY.FARM / .23;
          const hy = ey + (C[o + 4] - ey) * BODY.FARM / .23;
          const hz = ez + (C[o + 5] - ez) * BODY.FARM / .23;
          {
            shoulderAt(posed, side, this.x, this.y, this.z, this.yaw, s, _s);
            const dx = hx - _s[0], dy = hy - _s[1], dz = hz - _s[2], d = Math.hypot(dx, dy, dz);
            const U = BODY.UARM * s, F = BODY.FARM * s;
            if (d < .16 * s || d >= U + F) break;
            const fraction = ((ex - _s[0]) * dx + (ey - _s[1]) * dy + (ez - _s[2]) * dz) / (d * d);
            let ax = ex - _s[0] - dx * fraction, ay = ey - _s[1] - dy * fraction, az = ez - _s[2] - dz * fraction;
            // Stay on the same elbow circle while taking the shorter way
            // around the planted hand. Fade the preference as it lifts.
            const pole = far.fn.elbow ??= new Float64Array(3);
            if (i && far.fn.turning && this.dt > 0) {
              const along = (pole[0] * dx + pole[1] * dy + pole[2] * dz) / (d * d);
              const px = pole[0] - dx * along, py = pole[1] - dy * along, pz = pole[2] - dz * along;
              const l = Math.hypot(ax, ay, az), prev = Math.hypot(px, py, pz);
              if (l > 1e-6 && prev > 1e-6) {
                const angle = Math.acos(clamp((ax * px + ay * py + az * pz) / (l * prev), -1, 1));
                if (angle > 2.7 * this.dt) {
                  const lag = (1 - 2.7 * this.dt / angle) * ease(turn / .16);
                  ax += (px * l / prev - ax) * lag;
                  ay += (py * l / prev - ay) * lag;
                  az += (pz * l / prev - az) * lag;
                }
              }
            }
            if (i) {
              far.fn.turning = true;
              pole[0] = ax;
              pole[1] = ay;
              pole[2] = az;
            }
            const offset = (U * U - F * F + d * d) / (2 * d);
            const height = Math.sqrt(Math.max(0, U * U - offset * offset)) / Math.max(Math.hypot(ax, ay, az), 1e-7);
            ex = _s[0] + dx * offset / d + ax * height;
            ey = _s[1] + dy * offset / d + ay * height;
            ez = _s[2] + dz * offset / d + az * height;
          }
          armFrom(posed, side, this.x, this.y, this.z, this.yaw, s, ex, ey, ez, hx, hy, hz);
          if (i) P = posed;
        }
      }
    }
    // Reserve the new head, shoulder and elbow positions for the other
    // bearers on their next reach. BodyRoom uses the unmirrored scene.
    if (P !== this.P && body) bodyCapsules(P, this.x, this.y, this.z, this.yaw, this.scale, body, this.balance);
    O.set(P);
    if (!mirrored) return;
    O[SR] = -P[SR]; O[SY] = -P[SY]; O[HY] = -P[HY];
    for (let c = 0; c < 4; c++) { O[ARMS[0][c]] = P[ARMS[1][c]]; O[ARMS[1][c]] = P[ARMS[0][c]]; }
    O[HL] = P[HR]; O[KL] = P[KR]; O[HR] = P[HL]; O[KR] = P[KL];
  }
}
export { shoulderAt, BODY, CH };
