// What the people of a rescue do while nothing is asked of them: small jobs, and between them the things everybody does who has to wait.
//
//   const idle = new CrewIdle(director)            one for all crews of rescue.js, nothing is allocated after that
//   task = idle.choose(c, sc, task, ERRAND)        five times a second: a small job for somebody who would only wait, or home
//   idle.place(c, sc, j)                           candidate j of the places for it, as RescueDirector._candidate() wants it
//   idle.perform(c, sc, dt)                        every frame once they are there
//   idle.rest(c)                                   a way to stand that nobody beside them has: hands behind the back, in the belt, clasped, one on the hip
//   idle.gesture(c, dt)                            a hand to the neck, a glove pulled tight: something small while they wait
//
// A small job takes 6 to 15 s. Whoever has had none for half a minute, and is not needed later, goes back to the vehicle.

export const JOB = Object.freeze({ NONE: 0, PICK: 1, GROUND: 2, CROWD: 3, WARN: 4, CAR: 5, NOTES: 6, LINE: 7, TRIAGE: 8 });
export const GESTURES = 5;
const M1 = 0, M2 = 1, F1 = 2, F2 = 3, D1 = 4, D2 = 5, A1 = 9, A2 = 10, R1 = 11, M3 = 13, T4 = 15, RC = 18; // jobs of rescue.js
const isMedic = (j) => j === D1 || j === D2 || j === A1 || j === A2 || j === T4;
const T_NONE = -1, T_WAIT = 0, T_HOME = 1, T_LOOK = 3, T_FLAG = 10;
const AT_ONCE = [0, 3, 1, 2, 1, 1, 1, 2, 1];             // how many do the same at a time
const SPARE = 30;                                       // seconds without anything to do before somebody goes home
/** Arms of somebody at rest: raised, spread, elbow, twist, left and right. The weight on one leg comes from gait.js. */
const REST = [
  [0.02, 0.10, 0.22, 0.10, 0.07, 0.13, 0.32, 0.20],     // hang, never the same on both sides
  [-0.52, 0.14, 1.00, 1.40, -0.48, 0.12, 1.08, 1.40],   // behind the back
  [-0.10, 0.28, 1.05, 0.88, 0.03, 0.12, 0.26, 0.15],    // one thumb in the belt
  [-0.08, 0.30, 1.02, 0.90, -0.12, 0.28, 1.06, 0.92],   // both
  [0.30, 0.00, 0.62, 0.78, 0.24, 0.02, 0.70, 0.70],     // clasped in front
  [0.16, 0.30, 1.42, 0.80, 0.05, 0.12, 0.30, 0.15],     // one hand on the radio at the chest
];
const CAR_AT = [0.62, 2.5, -0.62, -2.5, 1.2, -1.2, 1.9, -1.9];

const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;

class Errand {
  constructor() { this.h = -1; this.P = new Float64Array(20); this.start(-1); }
  start(h) {
    this.h = h; this.kind = 0; this.last = 0; this.n = 0; this.arg = 0; this.over = false; this.rest = 1; this.spare = 0; this.fails = 0;
    this.got = 0; this.want = 1; this.s = 0; this.dir = 1; this.time = 8; this.item = -1; this.free = 0;
    this.gest = -1; this.gestT = 0; this.held = 0; this.was = -1; this.rests = -1; this.q = null; this.key = 0;
  }
}

export class CrewIdle {
  constructor(director) { this.R = director; this.book = director.crew.map(() => new Errand()); this.count = new Uint8Array(AT_ONCE.length); this.other = { pos: null, yaw: 0 }; }
  _of(c) { const b = this.book[c.id]; if (b.h !== c.h) { b.start(c.h); b.rest = 0.4 + 2.2 * this.R._rand(); } return b; }
  /** The small job somebody has at the moment (one of JOB). */
  now(c) { const b = this.book[c.id]; return b.h === c.h && c.there ? b.kind : 0; }

  choose(c, sc, task, ERRAND) {
    const R = this.R, b = this._of(c);
    if (task !== T_WAIT && task !== T_NONE || sc.standDown || sc.pack || sc.righting > 0 && !sc.righted) { if (task !== T_LOOK) b.spare = 0; b.kind = 0; return task; }
    if (b.kind && b.n > 0) {
      if (c.task !== ERRAND) { b.kind = 0; b.rest = 0.8 + R._rand(); b.fails++; return task; } // no room or no way
      if (!b.over && !(sc.burning && b.kind !== JOB.CROWD)) { R._arg = b.arg; R._sp = b.kind === JOB.LINE ? 1.15 : 1.45; return ERRAND; }
      b.last = b.kind; b.kind = 0; b.rest = 1.6 + 2.8 * R._rand();
    }
    b.spare += 0.2;
    if (b.spare > SPARE && this._spared(c, sc)) return T_HOME;
    if ((b.rest -= 0.2) > 0) return task;
    if ((c.prop === "BAG" || c.prop === "EXTINGUISHER") && R.space.thing(c.px, c.pz, 0.9) < 0.85) return task; // hemmed in with it
    const k = this._pick(c, sc, b);
    if (!k) { b.rest = 1.5; return task; }
    b.kind = k; b.held = 0; b.n++; b.arg = (b.arg | 0) + 1; b.over = false; b.got = 0; b.item = -1; b.s = k === JOB.PICK ? sc.s + 12 * R._rand() - 4 : c.s; b.dir = R._rand() < 0.5 ? -1 : 1;
    b.want = k === JOB.PICK ? 2 + (R._rand() * 2 | 0) : k === JOB.LINE ? 3 : 1; b.time = 7 + 5 * R._rand(); b.spare = Math.max(0, b.spare - 8);
    R._arg = b.arg; R._sp = 1.45;
    return ERRAND;
  }

  /** Is he not needed again? */
  _spared(c, sc) {
    const D = sc.drv;
    if (c.job === M1 || c.job === M2 || c.job === F1 || c.job === D1 || c.job >= R1 && c.job <= M3 || c.job === RC) return false;
    return !sc.burning && sc.driver >= 3 && (c.job === F2 ? sc.lift > 0 || !sc.canLift : sc.driverDone && !(D && D.wants === "medic" && !D.done));
  }

  _pick(c, sc, b) {
    const R = this.R, n = this.count, full = c.prop === "BAG" || c.prop === "EXTINGUISHER", medic = isMedic(c.job);
    n.fill(0); let flag = false, doctor = medic;
    for (const o of R.crew) if (o !== c && o.scene === sc) { const e = this.book[o.id]; if (e.h === o.h && o.phase === 3) n[e.kind]++; if (o.task === T_FLAG) flag = true; if (isMedic(o.job) && o.phase === 3 && o.task === T_WAIT && e.fails < 3) doctor = true; }
    if (!sc.burning && c.prop !== "EXTINGUISHER" && !n[JOB.TRIAGE] && b.fails < 3) { // another car has crashed close by: how is the driver? A doctor goes if one has nothing to do
      const q = R.unseenWreck(sc);
      if (q && (medic || !doctor)) { b.q = q; b.key = q.carIndex * 2 + (q.byPlayer ? 1 : 0) + 3; return JOB.TRIAGE; }
    }
    if (medic && sc.hasCar && sc.level > 1 && sc.driver < 2 && !sc.driverDone) return 0; // a doctor has eyes for the driver only, as long as he sits in there
    const D = sc.drv, beside = !!D && D.out && !D.done && (D.x - sc.pos.x) ** 2 + (D.z - sc.pos.z) ** 2 < 16;
    let sum = 0, best = 0;
    for (let k = 1; k < JOB.TRIAGE; k++) {
      if (k === b.last || n[k] >= AT_ONCE[k] || c.job === RC && (k === JOB.PICK || k === JOB.CAR || k === JOB.CROWD)) continue; // the chief sees to the road and the notes, not to the litter
      let w = 0;
      switch (k) {
        case JOB.PICK: w = full || sc.burning ? 0 : medic ? 1 : 3; break;
        case JOB.GROUND: w = full || sc.burning ? 0 : 1.2; break;
        case JOB.CROWD: w = full ? 0 : R.cast.castFolk?.(c.px, c.pz, 22) ? sc.burning ? 6 : 2 : 0; break;
        case JOB.WARN: w = sc.burning || medic ? 0 : flag ? 0.8 : 2; break;
        case JOB.CAR: w = beside || sc.burning || !sc.hasCar || sc.lift > 0 || sc.loaded || medic ? 0 : 2; break;
        case JOB.NOTES: w = full || sc.burning ? 0 : medic ? 2.5 : 1.2; break;
        case JOB.LINE: w = sc.burning ? 0 : 1.2; break;
      }
      if (!w) continue;
      sum += w; if (R._rand() * sum < w) best = k;
    }
    return best;
  }

  place(c, sc, j) {
    const R = this.R, P = R.plan, b = this.book[c.id], S = R.space, g = sc.side > 0 ? 1 : 0;
    R._ck = "stand"; R._ct = 0.4; R._cg = -1; R._keep = false; R._near = false;
    if (j > 15) return 0;
    if (b.kind === JOB.TRIAGE) { // beside the cockpit, on the side where there is room
      const q = b.q, o = this.other;
      if (!q?.on || j > 9) return 0;
      const { x, y, z, w } = q.quat; o.pos = q.pos; o.yaw = q.hasQuat ? Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)) : 0;
      return R._beside(o, 0, [0.25, 0, 0.55, -0.35, 0.9][j >> 1], (j & 1 ? -1 : 1) * Math.PI / 2, q.overturned ? 0.8 : 0.5, "hips");
    }
    if (b.kind === JOB.CAR) return j < 8 ? R._beside(sc, 0, 0, CAR_AT[(j + b.n) & 7], 0.72, "kneel") : 0;
    let s = sc.s, lat = 0, yaw = NaN;
    switch (b.kind) {
      case JOB.PICK: s = b.s + 5 * (R._rand() - 0.5) * (1 + j / 6); R._ck = "reach"; break;
      case JOB.GROUND: s = sc.s + (b.dir > 0 ? 1 : -1) * (3 + 6 * R._rand()); R._ck = "kneel"; break;
      case JOB.CROWD: s = sc.s + (j & 1 ? -1 : 1) * b.dir * (3 + 10 * R._rand()); R._ck = "reach"; break;
      case JOB.WARN: s = sc.s - 9 - 9 * R._rand(); R._ck = "flag"; break;
      case JOB.NOTES: s = sc.s + 9 * (R._rand() - 0.5); R._ck = "talk"; break;
      default: s = b.s + b.dir * (2.2 + 2.6 * R._rand());
    }
    const hw = P.read(P.half, s), room = P.read(P.room[g], s), lo = hw - 0.4, hi = Math.min(room - 0.6, hw + 4.5);
    switch (b.kind) {
      case JOB.CROWD: lat = room - 1.3; if (lat < hw + 0.2 || room > hw + 14) return 0; break;
      case JOB.WARN: lat = Math.min(hw + 0.9, room - 0.75); if (lat < hw) return 2; break;
      case JOB.GROUND: lat = hw + 0.8 * R._rand() - 0.3; break;
      default: lat = hi > lo + 0.3 ? mix(lo, hi, R._rand()) : hw - 0.4 - 1.4 * R._rand();
    }
    P.at(s, sc.side * lat);
    const x = P.x, z = P.z, k = sc.side;
    if ((x - sc.pos.x) ** 2 + (z - sc.pos.z) ** 2 < 5.3) return 2;
    if (b.kind === JOB.CROWD) yaw = Math.atan2(P.sx * k, P.sz * k) + 0.6 * (R._rand() - 0.5);
    else if (b.kind === JOB.WARN) yaw = Math.atan2(-P.fx * 10 - P.sx * k * 3, -P.fz * 10 - P.sz * k * 3);
    else if (b.kind === JOB.NOTES) yaw = Math.atan2(sc.pos.x - x, sc.pos.z - z) + 1.0 * (R._rand() - 0.5);
    else yaw = Math.atan2(x - c.px, z - c.pz) + 0.5 * (R._rand() - 0.5);
    if (b.kind !== JOB.CROWD && b.kind !== JOB.WARN && S.thing(x, z, 1.2) < (b.kind === JOB.PICK ? 0.8 : 1.15)) return 2;
    R._cx = x; R._cz = z; R._cw = yaw;
    b.free = s;
    return 1;
  }

  /** On the way: whoever looks for something looks at the ground. */
  walk(c) {
    const b = this.book[c.id];
    if (b.kind === JOB.PICK || b.kind === JOB.LINE || b.kind === JOB.GROUND) { const l = 2.4; this.R._look(c, 1, Math.round((c.px + Math.sin(c.yaw) * l) * 2) / 2, c.py + 0.1, Math.round((c.pz + Math.cos(c.yaw) * l) * 2) / 2); }
  }

  /** Stand easy, in a way that nobody near them does. */
  rest(c) {
    const b = this._of(c), R = this.R, P = c.P, full = c.prop === "BAG" || c.prop === "EXTINGUISHER", from = R._rand() * REST.length | 0; let k = -1;
    for (let q = 0; q < REST.length && k < 0; q++) {
      const n = (from + q) % REST.length; let same = n === b.rests || full && (n === 1 || n === 3 || n === 4);
      for (const o of R.crew) if (o !== c && o.phase === 3 && o.act === "REST" && this.book[o.id].rests === n && (o.px - c.px) ** 2 + (o.pz - c.pz) ** 2 < 36) same = true;
      if (!same) k = n;
    }
    if (k < 0) k = 0;
    b.rests = k; const A = REST[k], other = !full && c.id & 1 ? 4 : 0; // left-handed ones the other way round
    P.fill(0); P[0] = 0.01 + 0.04 * R._rand(); P[2] = 0.10 * (R._rand() - 0.5);
    P[5] = A[other]; P[6] = A[other + 1]; P[7] = A[other + 2]; P[18] = A[other + 3];
    if (full) { P[8] = 0.02; P[9] = 0.10; P[10] = 0.12; } else { P[8] = A[4 - other]; P[9] = A[5 - other]; P[10] = A[6 - other]; P[19] = A[7 - other]; }
    this._pose(c, "REST", 0.45);
  }

  _next(c, b) { b.got++; if (b.got >= b.want) { b.over = true; } else { b.arg++; b.s = b.free; } c.think = 0; this.R.cast.castHands?.(c.h); }
  _pose(c, name, blend) { this.R.cast.castPose?.(c.h, c.P, blend); c.act = name; c.hold = -1; }

  perform(c, sc, dt) {
    const R = this.R, b = this.book[c.id], t = c.t, P = c.P, full = c.prop === "BAG" || c.prop === "EXTINGUISHER", sx = Math.sin(c.yaw), cz = Math.cos(c.yaw);
    switch (b.kind) {
      case JOB.PICK: { // down on the haunches, a hand to the ground, up again and on
        const last = b.got === b.want - 1, k = smooth(0.15, 0.85, t) * (1 - smooth(1.25, 1.95, t)), f = c.id & 1 ? 0 : 2;
        // Look down at the object while reaching, then along the ground
        // again as the knees straighten. A fixed point at the toes would
        // require an impossible neck angle once upright.
        const reach = mix(1.95, 0.7, k);
        R._look(c, 1, c.px + sx * reach, c.py + 0.08, c.pz + cz * reach);
        if (t < 0.16 && !R.space.free(c.id, c.px, c.pz, c.yaw, "reach", 0, true)) { R._act(c, "IDLE"); if ((b.held += dt) > 2.5) { b.held = 0; this._next(c, b); } else c.t = 0; return; } // somebody walks by where the head would go
        P.fill(0); P[0] = 1.18 * k + 0.05; P[3] = 0.12 * k; P[11 + f] = 1.32 * k; P[12 + f] = 1.98 * k + 0.06; P[13 - f] = 0.92 * k; P[14 - f] = 1.92 * k + 0.06;
        P[8] = 1.30 * k; P[9] = 0.10; P[10] = mix(0.9, 0.1, k); P[5] = 0.95 * k; P[6] = 0.20; P[7] = 0.25 + 0.55 * k;
        if (t > 0.95 && b.item < 0) { b.item = 1; R.cast.castHands?.(c.h, null, last ? "OPEN" : "GRIP"); }
        this._pose(c, "PICK", 0.12);
        if (t > 2.1) { b.item = -1; this._next(c, b); }
        return;
      }
      case JOB.GROUND: { // on one knee: is there oil?
        // Walking drivers are absent from the static clearance check. The head
        // moves into their arm swing well ahead of the boots during the lean.
        if (t < 0.1) {
          for (const scene of R.scenes ?? [sc]) {
            const d = scene.drv;
            if (!scene.on || !d?.out || d.done || Math.hypot(d.x - c.px, d.z - c.pz) > 2.2) continue;
            R._look(c, 1, d.x, R._faceOf(scene), d.z);
            R._act(c, "IDLE");
            c.t = 0;
            if ((b.held += dt) > 2.5) { b.held = 0; this._next(c, b); }
            return;
          }
          b.held = 0;
        }
        const k = smooth(0.1, 0.9, t) * (1 - smooth(4.6, 5.5, t)), low = smooth(0.8, 1.4, t) * (1 - smooth(2.2, 2.8, t)), rub = smooth(2.3, 2.9, t) * (1 - smooth(4.2, 4.7, t));
        R._look(c, 1, c.px + sx * 0.75, c.py + 0.75 * rub, c.pz + cz * 0.75);
        // Step out first, then lower the other knee. On the way up,
        // bring the shoulders over that planted boot before pushing off.
        const front = smooth(.02, .78, t) * (1 - smooth(4.74, 5.58, t));
        const rear = smooth(.19, .85, t) * (1 - smooth(4.60, 5.44, t));
        const push = smooth(4.35, 4.7, t) * (1 - smooth(5, 5.6, t));
        P.fill(0); P[0] = 0.35 * k + 0.80 * low + .35 * push;
        P[11] = P[12] = 1.5 * front; P[12] += 0.05; P[13] = 0.1 * rear; P[14] = 1.62 * rear + 0.05;
        P[8] = 0.75 * k + 0.55 * low; P[10] = 1.25 * k - 1.1 * low + 0.2 * rub; P[9] = 0.1; P[19] = 0.35 * rub + 0.08 * rub * Math.sin(t * 9); P[5] = 0.95 * k; P[6] = 0.1; P[7] = 0.75 * k + 0.2;
        this._pose(c, "GROUND", 0.15);
        if (t > 5.9) this._next(c, b);
        return;
      }
      case JOB.CROWD:
        R._look(c, 1, c.px + sx * 5, c.py + 1.6, c.pz + cz * 5);
        R._act(c, t % 4.6 < 3 ? "WAVE_BACK" : "IDLE");
        if (t > b.time) this._next(c, b);
        return;
      case JOB.WARN: { // slow down: the arm on the side of the road, palm down
        const w = Math.sin(t * 2.6), left = full || (R.plan.locate(c.px, c.pz, c.hint), cz * R.plan.fx - sx * R.plan.fz, sc.side * (cz * R.plan.sx - sx * R.plan.sz) < 0), on = smooth(0.2, 0.9, t) * (1 - smooth(b.time - 0.8, b.time, t));
        R._look(c, 2);
        P.fill(0); P[0] = 0.04; P[5] = 0.05; P[8] = 0.05; P[6] = P[9] = 0.10; P[7] = P[10] = 0.2;
        const q = left ? 5 : 8; P[q] = 0.35 * on; P[q + 1] = 0.10 + (1.05 + 0.30 * w) * on; P[q + 2] = 0.2 + 0.12 * on - 0.1 * w * on;
        this._pose(c, "SLOW", 0.15);
        if (t > b.time) this._next(c, b);
        return;
      }
      case JOB.CAR: { // bent down to a wheel, to the floor of the car, and along it
        const k = smooth(0.1, 0.8, t) * (1 - smooth(b.time * 0.62, b.time * 0.62 + 0.8, t)), a = Math.sin(t * 0.9 + c.id);
        R._look(c, 1, sc.pos.x, sc.gy + mix(0.8, 0.15, k), sc.pos.z);
        P.fill(0); P[0] = 0.5 * k; P[2] = 0.18 * a * k; P[4] = 0.25 * a; P[11] = 0.95 * k; P[12] = 1.55 * k + 0.06; P[13] = 0.75 * k; P[14] = 1.5 * k + 0.06;
        P[5] = 0.85 * k; P[7] = 0.2 + 0.5 * k; P[6] = 0.12; P[8] = full ? 0.1 : 0.85 * k; P[9] = 0.14; P[10] = full ? 0.12 : 0.2 + 0.5 * k;
        this._pose(c, "CHECK", 0.18);
        if (t > b.time * 0.62 + 1.6) this._next(c, b);
        return;
      }
      case JOB.TRIAGE: { // bent down to the driver, a few words, and then the sign: he can wait, or he cannot
        const q = b.q, k = smooth(0.1, 0.8, t) * (1 - smooth(5.6, 6.5, t)), bad = !!q && R.rank(q) < 3;
        if (!q?.on) { this._next(c, b); return; }
        if (t < 6.6) {
          R._look(c, 1, q.pos.x, c.py + 0.75, q.pos.z);
          P.fill(0); P[0] = 0.52 * k; P[3] = 0.10 * k + 0.05 * k * Math.sin(t * 3.1); P[4] = 0.08 * Math.sin(t * 1.3); P[11] = 0.30 * k; P[12] = 0.42 * k + 0.05; P[13] = 0.18 * k; P[14] = 0.34 * k + 0.05;
          P[5] = 0.42 * k; P[6] = 0.12; P[7] = 0.2 + 1.0 * k; P[18] = 0.5 * k; P[8] = full ? 0.04 : 0.35 * k + 0.12 * k * Math.sin(t * 2.3); P[9] = 0.12; P[10] = full ? 0.12 : 0.2 + 0.9 * k; P[19] = 0.4 * k;
          this._pose(c, "TRIAGE", 0.18);
          return;
        }
        q.looked = b.key;
        R._look(c, 1, sc.pos.x, sc.gy + 1.4, sc.pos.z);
        R._act(c, bad ? "RADIO" : "THUMBS_UP");
        if (t > (bad ? 10.5 : 8.8)) this._next(c, b);
        return;
      }
      case JOB.NOTES: { // writes down what has happened
        const up = (t * 0.31 + c.id * 0.37) % 1 > 0.62;
        if (up) R._look(c, 1, sc.pos.x, sc.gy + 0.9, sc.pos.z); else R._look(c, 1, c.px + sx * 0.4, c.py + 1.0, c.pz + cz * 0.4);
        R._act(c, "MAP");
        if (t > b.time) this._next(c, b);
        return;
      }
      default: { // along the edge of the road: is anything lying about?
        const k = smooth(0.2, 0.6, t) * (1 - smooth(1.2, 1.7, t));
        R._look(c, 1, c.px + sx * 1.3, c.py, c.pz + cz * 1.3);
        P.fill(0); P[0] = 0.10 + 0.22 * k; P[5] = b.got === 1 ? 0.75 * k : 0.05; P[7] = 0.25; P[6] = 0.08; P[8] = 0.03; P[9] = 0.10; P[10] = full ? 0.12 : 0.25; P[11] = P[13] = 0.12 * k; P[12] = P[14] = 0.25 * k + 0.05;
        if (t > 1.8 && b.got === b.want - 1 && !full && t < 4.2) { // there is one
          const d = c.goal + (c.id & 1 ? 0.5 : -0.5);
          if (R.space.free(c.id, c.px, c.pz, c.yaw, "point", 0, true)) { R._look(c, 1, c.px + Math.sin(d) * 4, c.py + 0.3, c.pz + Math.cos(d) * 4); c.kind = "point"; R._act(c, "POINT"); return; }
        }
        this._pose(c, "LINE", 0.2); c.kind = "stand";
        if (t > 1.8) this._next(c, b);
      }
    }
  }

  /** Begin something small that nobody beside them is doing; false if they had one a moment ago. */
  begin(c) {
    const b = this._of(c), R = this.R; let g = R._rand() * GESTURES | 0;
    if (g === b.was) g = (g + 1) % GESTURES;
    b.gest = b.was = g; b.gestT = 0; c.idle = 2.6 + R._rand();
    return g;
  }
  gesture(c, dt) {
    const b = this.book[c.id], P = c.P, full = c.prop === "BAG" || c.prop === "EXTINGUISHER", t = b.gestT += dt, on = smooth(0, 0.6, t) * (1 - smooth(1.9, 2.6, t));
    P.fill(0); P[5] = 0.04; P[8] = 0.04; P[6] = P[9] = 0.10; P[7] = 0.25; P[10] = full ? 0.12 : 0.25; P[0] = 0.02;
    switch (b.gest) {
      case 0: P[5] = 1.75 * on; P[6] = 0.35 * on + 0.1; P[7] = 0.25 + 1.95 * on; P[18] = 0.25 * on; P[3] = 0.16 * on; P[4] = -0.15 * on + 0.04 * on * Math.sin(t * 13); break; // the neck
      case 1: P[1] = 0.10 * Math.sin(t * 2.2) * on; P[0] = 0.02 - 0.12 * on; P[3] = -0.10 * on; P[6] += 0.16 * on; if (!full) P[9] += 0.16 * on; break; // the back
      case 2: if (full) { P[5] = 0.7 * on; P[7] = 0.25 + 1.3 * on; P[3] = 0.25 * on; } else { P[5] = P[8] = 0.62 * on + 0.03; P[7] = P[10] = 0.25 + 1.10 * on; P[18] = 0.62 * on; P[19] = 0.68 * on + 0.10 * on * Math.sin(t * 7); P[6] = P[9] = 0.05; P[3] = 0.38 * on; } break; // the gloves
      case 3: P[5] = 1.25 * on; P[6] = 0.12; P[7] = 0.25 + 1.75 * on; P[18] = 0.55 * on; P[3] = 0.08 * on; break; // the chin
      default: P[2] = 0.38 * on * Math.sin(t * 1.7); P[4] = 0.30 * on * Math.sin(t * 1.7); P[6] = 0.18; // looks behind
    }
    this._pose(c, "SMALL", 0.12);
  }
}
