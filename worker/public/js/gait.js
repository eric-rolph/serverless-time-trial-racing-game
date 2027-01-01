// How people put their feet down: walking, running, going backwards, limping, turning on the spot and standing.
//
//   const g = new Gait(seed)                       one for each person, nothing is allocated after that
//   g.clock(x, z, yaw, scale, dt)                  before the pose: speed, turn and place in the stride, measured from where the body really is
//   g.home(pose)                                   where the pose wants the feet
//   g.solve(x, y, z, yaw, hips, ground)            the feet and the hips: g.dx, g.high, g.roll, g.turn
//   g.legs(fr, o, pose)                            both legs from the drawn pelvis to the feet: g.leg, six angles a side
//
// A foot that carries stays where it is, whatever the body does above it. The body goes where others send it (paths, crews, medics); the feet
// follow with steps of their own: a short one to begin, a short one to end, small ones to turn. Lengths in metres for somebody of scale 1.
//
// Numbers of real people that are used here (walking ratio after Sekiya and Zatsiorsky, runs after Cavanagh, angles after Perry and Winter):
// step length and rate grow together (0.39 m2/s times the speed gives the square of the step), 110 to 120 steps a minute at 1.4 m/s; a foot
// carries 62 % of the stride at a walk and 30 to 40 % at a run; it lands with the heel 20 degrees down, is flat after 15 %, the heel leaves the
// ground at 55 %, the toes at 45 degrees; hips 4 cm up and down and 4 cm from side to side, 5 degrees of turn and 4 of drop; feet 8 to 12 cm
// apart; arms opposite to the legs, 15 to 20 degrees at a walk, bent to a right angle at a run.

import { fitStairs } from "./aisle-walk.js";

const HIP_H = 0.05, HIP_X = 0.09, THIGH = 0.40, SHIN = 0.45, SHANK = 0.36; // as in crowd-life.js; the ankle sits 0.36 below the knee
const ANKLE = 0.097;                                    // height of the ankle over a flat sole
const ANKLE_MIN = -0.62;                                // boot flex against the shin, radians
const HEEL = -0.055, BALL = 0.115, TOE = 0.190, TIP = 0.0145; // along the sole from below the ankle; how far the toe cap stands off the ground
const TIGHT_STEP = 1, FINAL_STEP = 2; // Low clearance beside equipment or on coming to rest
const SPRING = Math.atan2(TIP, TOE - BALL);             // from here on a rolling foot stands on its toes
const LONGEST = Math.sqrt(THIGH * THIGH + SHANK * SHANK + 2 * THIGH * SHANK * Math.cos(0.12)); // no knee is ever quite straight
const FREE_HIP = 1.1;                                   // both thighs higher than this: they sit, and the pose keeps the legs

const SWIFT = [14, 12, 20, 30, 30];                       // the fastest a leg turns, spreads, swings, bends and rolls over the foot [rad/s]

const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const wrap = (a) => { a %= 2 * Math.PI; return a > Math.PI ? a - 2 * Math.PI : a < -Math.PI ? a + 2 * Math.PI : a; };
const ease = (rate, dt) => 1 - Math.exp(-rate * dt);
const pair = () => new Float64Array(2);
const some = (seed, k) => { const v = Math.sin(seed * 127.1 + k * 311.7 + 1.3) * 43758.5453; return v - Math.floor(v); };

/** How far along a step the foot is: off with a jerk, at one speed through the air, and put down without sliding. */
const ramp = (t) => t * t * t * (1 - 0.5 * t), along = (u, a, b) => { const all = 1 - 0.5 * (a + b); return (u < a ? a * ramp(u / a) : u > 1 - b ? all - b * ramp((1 - u) / b) : u - 0.5 * a) / all; };

const at = [0, 0];
/** The ankle ahead of and above the place of the foot, with the heel raised by `a` (below 0: the toes). */
function rolled(a) {
  const c = Math.cos(a), s = Math.sin(a);
  if (a < 0) { at[0] = HEEL - HEEL * c + ANKLE * s; at[1] = HEEL * s + ANKLE * c; return; }
  if (a <= SPRING) { at[0] = BALL - BALL * c + ANKLE * s; at[1] = BALL * s + ANKLE * c; return; }
  // over the ball first, then over the toe cap: the place that touches never moves
  const e = a - SPRING, tc = Math.cos(SPRING), ts = Math.sin(SPRING), x = TOE - BALL;
  const px = BALL + x * tc + TIP * ts, py = -x * ts + TIP * tc; // where the toe cap has come down
  const ax = BALL - BALL * tc + ANKLE * ts - px, ay = BALL * ts + ANKLE * tc - py, ec = Math.cos(e), es = Math.sin(e);
  // The padded toes on the crew boots extend about 12 mm beyond the
  // sole. They take the weight progressively as the heel comes up.
  at[0] = px + ax * ec + ay * es;
  at[1] = py - ax * es + ay * ec + .012 * es;
}

export class Gait {
  constructor(seed = 0.5) {
    this.X = pair(); this.Y = pair(); this.Z = pair(); this.W = pair();       // where each foot stands: place on the ground and direction
    this.P = pair(); this.TILT = pair(); this.SIDE = pair();                  // heel raised; slope of the ground along and across the foot
    this.U = new Float64Array([-1, -1]);                                      // how far a step has come, -1: the foot stands
    this.shuffle = [0, 0];
    this.X0 = pair(); this.Y0 = pair(); this.Z0 = pair(); this.W0 = pair(); this.P0 = pair(); this.LIE0 = pair();
    this.XT = pair(); this.YT = pair(); this.ZT = pair(); this.WT = pair();
    this.DUR = pair(); this.LONG = pair(); this.AGE = pair(); this.DUE = pair(); this.SET = pair(); this.C = pair(); this.NEED = pair(); this.NEW = pair();
    this.HX = pair(); this.HZ = pair(); this.HY = pair(); this.HF = new Float64Array([1, 1]);
    this.FLAT = new Float64Array([1, 1]); this.LOW = pair(); this.LIE = pair(); this.TT = pair(); this.ST = pair(); this.GX = pair(); this.GZ = pair(); // a shin that lies on the ground: height of the ankle, how far the foot has turned over
    this.OX = pair(); this.OZ = pair(); this.OW = pair();                     // how they like to stand
    this.DUTY = pair(); this.leg = new Float64Array(33); this.was = new Float64Array(14); this.cut = true;                      // see legs(); 12: how far the legs are the ones worked out here, from 13 on how the feet lie
    // Left and right boarding contacts: world x, y, z, yaw, weight.
    this.contacts = new Float64Array(10); this.entry = new Float64Array(10);
    this.on = false;
    this.is(seed);
  }

  /** Everybody has a way of walking. */
  is(seed) {
    this.seed = seed;
    this.pace = 0.945 + 0.11 * some(seed, 1); this.wide = 0.012 * (some(seed, 2) - 0.4); this.toes = 0.07 + 0.15 * some(seed, 3);
    this.arms = 0.72 + 0.55 * some(seed, 4); this.bounce = 0.8 + 0.45 * some(seed, 5); this.swing = 0.75 + 0.5 * some(seed, 6);
    this.load = 0; this.limp = 0; this.bad = 0; this.heavy = 0; this.brace = false; this.free = false; this.held = false; this.loose = true; this.close = false; // close: right in front of something, no knee may come forward
    this.reset();
  }

  reset() {
    this.walkRoute = false;
    this.cut = true;
    this.fixedLift = false;
    this.leaningIn = false;
    this.liftingBed = false;
    this.flight = null; this.sideStep = false;
    this.openKnee = 0;
    this.doorDrop = 0;
    this.sill = null;
    this.shuffle.fill(0);
    this.NEED.fill(0);
    this.contacts.fill(0); this.entry.fill(0); this.entryTime = 0;
    this.on = false; this.n = 0; this.v = this.vx = this.vz = this.w = this.acc = 0; this.ph = some(this.seed, 7); this.advance = this.stairs = 0; this.going = false;
    this.walk = this.run = this.back = this.across = 0; this.cad = 2; this.side = 0; this.sideV = 0; this.low = 0; this.high = this.up = NaN; this.base = this.soft = this.softV = this.short = 0; this.front = 0; this.drop = 0; this.reach = 0; this.lower = 0; this.dx = 0; this.roll = this.turn = 0; this.dz = 0;
    this.blend = 1; this.lean = 0; this.leans = false; this.more = 0; this.rest = 1 + 6 * some(this.seed, 8); this.settle = 0; this.calm = 0; this.k = 0; this.dt = 0; this.miss = 0; this.relax = 0; this.sat = false;
    this._stance(0); this._stance(1);
  }

  _rand() { this.k = (this.k + 1) % 997; return some(this.seed + this.k * 0.0137, 11); }
  _stance(i) {
    this.OX[i] = 0.022 + 0.055 * this._rand(); this.OZ[i] = (this._rand() - 0.5) * 0.13; this.OW[i] = 0.12 + 0.28 * this._rand();
  }

  /** Where they are now. Speed and turn come from the way they really went, never from what somebody ordered. */
  clock(x, z, yaw, s, dt) {
    const far = this.on ? Math.hypot(x - this.x, z - this.z) : 9;
    this.dt = dt; this.s = s;
    if (!(dt > 0)) { this.dt = 0; return; }
    if (!this.on || dt > 0.6 || far > 0.6 + 7 * dt) { this.cut = true; this.NEED.fill(0); this.on = false; this.n = 0; this.v = this.vx = this.vz = this.w = this.acc = 0; this.going = false; this.walk = 0; }
    else {
      const k = this.n === 1 ? 1 : ease(13, dt);
      this.vx += ((x - this.x) / dt - this.vx) * k; this.vz += ((z - this.z) / dt - this.vz) * k;
      this.w += (clamp(wrap(yaw - this.yaw) / dt, -5, 5) - this.w) * ease(11, dt);
      const v = Math.hypot(this.vx, this.vz); this.acc += (clamp((v - this.v) / dt, -12, 6) - this.acc) * ease(14, dt); this.v = v;
    }
    this.n++;
    this.x = x; this.z = z; this.yaw = yaw;
    const root = Math.sqrt(s), v = this.v / root, f = Math.sin(yaw) * this.vx + Math.cos(yaw) * this.vz, was = this.going;
    // A medic on a sidepod and the four people lifting the stretcher
    // shift their hips over planted boots. A false stride here would
    // drop the shoulders as the solver tries to reach a trailing foot.
    // The hips can start moving into a lean before home() sees both
    // feet behind them. Finish the last step without starting a stride.
    this.going = this.fixedLift || (this.leaningIn || this.leans) && v < 0.9 ? false : this.going ? v > 0.10 : v > 0.19;
    const away = this.v > 0.05 && f < -0.35 * this.v ? 1 : 0;
    this.back += (away - this.back) * ease(9, dt);
    const l = this.v > 0.05 ? Math.abs(Math.cos(yaw) * this.vx - Math.sin(yaw) * this.vz) / this.v : 0; this.across += (smooth(0.45, 1, l) - this.across) * ease(9, dt);
    this.run += (smooth(1.95, 2.6, v + (this.pace - 1) * 2) * (1 - away) - this.run) * (this.n < 3 ? 1 : ease(7, dt));
    // Test the previous frame. At 60 Hz a single update from rest
    // already brings the blend above .1. A quiet arm must follow the
    // first stepping leg immediately, without inheriting an idle phase.
    const stillWalking = this.walk > .1;
    this.walk += ((this.going ? 1 : 0) - this.walk) * ease(this.going ? 8 : 6, dt);
    if (this.n < 3 && this.going) this.walk = 1;
    // steps a second
    const long = 0.95 * Math.sqrt(0.39 * Math.max(v, 0.05)) * (1 - 0.28 * this.back) * (1 - 0.50 * this.across) * (1 - 0.07 * this.load) * (1 - 0.22 * this.limp) * (1 + 0.03 * this.heavy) / this.pace;
    const slow = Math.max(v / long, 1.3), fast = (2.66 + 0.07 * (v - 2.4)) * this.pace;
    // Shorten the stride on bleacher steps. Use the grades already
    // sampled under the two boots, along the travel direction.
    const grade = this.v > 0.2 && this.on ? Math.max(
      Math.abs(this.GX[0] * this.vx + this.GZ[0] * this.vz),
      Math.abs(this.GX[1] * this.vx + this.GZ[1] * this.vz)) / this.v : 0;
    this.stairs += (smooth(0.15, 0.36, grade) - this.stairs) * ease(16, dt);
    const steps = Math.min(2.58, v / 0.37) * this.stairs;
    this.cad = Math.max(mix(slow, fast, this.run), steps, Math.min(2.8, Math.abs(this.w) * 1.1)) / root;
    const duty = mix(mix(0.66, 0.615, clamp(v / 1.6, 0, 1)), clamp(0.40 - 0.052 * (v - 2.5), 0.27, 0.42), this.run);
    this.DUTY[0] = duty + (this.limp > 0 ? this.bad ? 0.07 : -0.09 : 0) * this.limp; this.DUTY[1] = duty + (this.limp > 0 ? this.bad ? -0.09 : 0.07 : 0) * this.limp;
    if (this.going) {
      if (!was) {
        const last = this.ph;
        this._begin();
        // At a hairpin the route can stop for a few frames and restart
        // with the other foot leading. Give the feet their new beat now
        // and spread the change over the rest of the visible stride.
        if (this.walkRoute && stillWalking) {
          const diff = this.ph - last;
          this.advance = diff - Math.round(diff);
          this.ph -= this.advance;
        }
      }
      // A shortened step can move toe-off forward in the cycle. Let
      // the hips and arms catch up over the next stride, at a finite rate.
      const limit = 0.32 * this.cad * dt;
      const take = clamp(this.advance * ease(10, dt), -limit, limit);
      this.ph += dt * this.cad * 0.5 + take;
      this.advance -= take;
      if (this.ph > 1e4) this.ph -= 1e4;
    } else if (was) { this.settle = 1.6; this.calm = this.walkRoute && Math.abs(this.w) > 2 ? 0 : 0.10 * some(this.seed, 9); }
  }

  /** Place of a side in its stride: 0 where its foot lands, DUTY where it leaves the ground. */
  _phase(i) { const p = this.ph + this.advance + (i ? 0.5 + (this.limp ? (this.bad ? -0.05 : 0.05) * this.limp : 0) : 0); return p - Math.floor(p); }

  /** The first step: with the foot that is farther behind, or with the inner one of a turn. */
  _begin() {
    this.advance = 0;
    if (!this.on) return;
    if (this.U[0] >= 0 || this.U[1] >= 0) { const i = this.U[0] >= 0 ? 0 : 1; this.ph = this.DUTY[i] - (i ? 0.5 : 0) + this.U[i] * (1 - this.DUTY[i]) + 2; return; }
    // A lateral step opens with the outside shoe. The ordinary
    // trailing-foot start would make the heels gather first.
    const across = this.sideStep ? Math.cos(this.yaw) * this.vx - Math.sin(this.yaw) * this.vz : 0;
    const d = (this.X[0] - this.X[1]) * this.vx + (this.Z[0] - this.Z[1]) * this.vz;
    const i = Math.abs(across) > .75 * this.v ? (across > 0 ? 0 : 1) : Math.abs(d) > 0.05 * this.v ? d < 0 ? 0 : 1 : this.w > 0.3 ? 0 : this.w < -0.3 ? 1 : some(this.seed, 12) < 0.5 ? 0 : 1;
    this.ph = this.DUTY[i] - (i ? 0.5 : 0) + 2; this.DUE[i] = 1;
  }

  /** Where the feet belong in the pose `P` (the one it is on its way to), seen from the body. */
  home(P, HL, KL, HR, KR, HA, BOB) {
    const cl = THIGH * Math.cos(P[HL]) + SHIN * Math.cos(P[HL] - P[KL]), cr = THIGH * Math.cos(P[HR]) + SHIN * Math.cos(P[HR] - P[KR]), ca = Math.cos(P[HA]);
    const top = Math.max(cl * ca, cr * ca, 0.06) + P[BOB];
    // The stretcher bearers squat below seat height with weight on both boots.
    this.sits = !this.liftingBed && P[HL] > FREE_HIP && P[HR] > FREE_HIP;
    for (let i = 0; i < 2; i++) {
      const g = i ? -1 : 1, h = P[i ? HR : HL], e = h - P[i ? KR : KL], c = THIGH * Math.cos(h) + SHANK * Math.cos(e);
      this.HX[i] = g * (HIP_X + Math.sin(P[HA]) * c); this.HZ[i] = THIGH * Math.sin(h) + SHANK * Math.sin(e);
      const y = top - c * ca; // height of the ankle
      const flat = Math.cos(e) > 0.45 && y < ANKLE + 0.13;
      this.HF[i] = flat ? 1 : 0; this.HY[i] = flat ? 0 : Math.max(0.03, y);
    }
    this.leans = !this.loose && !this.free && !this.sits && this.HZ[0] < -0.12 && this.HZ[1] < -0.12 && this.HF[0] > 0 && this.HF[1] > 0;
  }

  /** Who leans over something with his feet behind him has both legs straight, whatever the ground does: a knee with something to spare would go into what he leans over. */
  _behind(i, y, under) {
    const z = this.HZ[i]; if (!this.close && !this.leans || !(z < -0.04) || !this.HF[i]) return z;
    const h = this.hips - HIP_H - ANKLE - (under - y) / this.s, w = Math.abs(this.HX[i]) - HIP_X, r = (LONGEST - 0.002) * (LONGEST - 0.002) - h * h - w * w;
    return clamp(r > 0 ? -Math.sqrt(r) : 0, z - 0.20, z + 0.10);
  }
  /** Over something with his feet behind him (`leans`, see home()): how much higher his hips have to be so that the straighter one of the legs he stands on is straight. */
  _rise(hips, y) {
    const s = this.s, c = Math.cos(this.yaw), n = Math.sin(this.yaw); let most = 0;
    for (let i = 0; i < 2; i++) {
      if (this.U[i] >= 0 || !this.FLAT[i]) continue;
      const g = i ? -1 : 1, kx = (this.X[i] - this.x) / s, kz = (this.Z[i] - this.z) / s, lx = c * kx - n * kz - g * HIP_X, lz = n * kx + c * kz;
      most = Math.max(most, (this.Y[i] - y) / s + ANKLE + Math.sqrt(Math.max(0.09, LONGEST * LONGEST - lx * lx - lz * lz)) + HIP_H - 0.001 - hips);
    }
    return Math.min(most, 0.04);
  }

  /** Put both feet where the pose has them, without a step: somebody has just come into view, sits or lies. */
  _plant(y, ground) {
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    for (let i = 0; i < 2; i++) {
      const g = i ? -1 : 1, own = this.loose && !this.held, x = (this.HX[i] + (own ? g * this.OX[i] : 0)) * this.s; let z = (this.HZ[i] + (own ? this.OZ[i] : 0)) * this.s;
      if (this.close || this.leans) z = this._behind(i, y, ground.under(this.x + c * x + s * z, this.z - s * x + c * z)) * this.s;
      this.X[i] = this.x + c * x + s * z; this.Z[i] = this.z - s * x + c * z; this.W[i] = this.yaw + g * (own ? this.OW[i] : 0.05); this.U[i] = -1; this.P[i] = 0; this.AGE[i] = 9; this.DUE[i] = 1; this.LONG[i] = 0; this.C[i] = 0;
      this.FLAT[i] = this.HF[i]; this.LOW[i] = this.HY[i]; this.LIE[i] = this.HF[i] ? 0 : 1; this.Y[i] = ground.under(this.X[i], this.Z[i]); this._slope(i, ground); this.TILT[i] = this.TT[i]; this.SIDE[i] = this.ST[i];
    }
  }

  /** How the ground lies where the foot is, or where it is about to come down. */
  _slope(i, ground) {
    const air = this.U[i] >= 0, w = air ? this.WT[i] : this.W[i], s = Math.sin(w), c = Math.cos(w), k = this.s, x = air ? this.XT[i] : this.X[i], z = air ? this.ZT[i] : this.Z[i], Y = air ? this.YT : this.Y;
    const b = ground.under(x + s * 0.13 * k, z + c * 0.13 * k), h = ground.under(x - s * 0.05 * k, z - c * 0.05 * k), l = ground.under(x + c * 0.05 * k, z - s * 0.05 * k), r = ground.under(x - c * 0.05 * k, z + s * 0.05 * k);
    let up = (b - h) / (0.18 * k), over = (l - r) / (0.10 * k);
    if (Math.abs(up) > 0.75) up = 0; if (Math.abs(over) > 0.5) over = 0; // more than that is an edge, not a slope
    if (!air) this.SET[i] = 0;
    // Boarding supplies the road contact in world space. The surrounding
    // samples inherit the pelvis height over the step, so use their tilt only.
    if (up && !this.held) {
      const climb = (b - h) * 0.05 / 0.18;
      Y[i] = (Y[i] + h + climb) * 0.5;
      // On a rounded lip the heel-to-ball plane can pass under
      // the toe at push-off. Probe once at the final footprint.
      // Skip planes and sharp steps using the midsole samples.
      const bend = Math.abs(h + climb - (l + r) * .5);
      const curved = bend > 1e-6 && bend < .5 * TIP * k;
      // A bystander can be given a route after both boots are down.
      // Defer the toe check until departure (-1). In flight the
      // two passes are the approach (1) and the landing (2).
      if (curved && !air && !this.walkRoute) this.SET[i] = -1;
      if (curved && this.walkRoute && (!air || this.SET[i] === 2)) {
        const toe = ground.under(x + s * TOE * k, z + c * TOE * k);
        const span = (TOE + .05) * k, rise = toe - (h + up * span);
        // Keep the heel anchored and share support between ball
        // and toe. Limit the adjustment to the toe spring.
        if (rise > 0 && rise < 2 * TIP * k) {
          up += .75 * Math.min(rise, TIP * k) / span;
          Y[i] = h + .05 * k * up;
        }
      }
    }
    this.GX[i] = up * s + over * c; this.GZ[i] = up * c - over * s; this._lies(i, w);
  }
  /** The tilt of that ground along and across a foot that points to `w`. */
  _lies(i, w) { const s = Math.sin(w), c = Math.cos(w); this.TT[i] = Math.atan(this.GX[i] * s + this.GZ[i] * c); this.ST[i] = Math.atan(this.GX[i] * c - this.GZ[i] * s); }

  _lift(i, dur) {
    // A speed change can switch the next step between a walk and a
    // shuffle. Keep this boot on its chosen arc until it lands.
    this.shuffle[i] = (this.close || this.leans) && (!this.going || this.run < 0.5) ? TIGHT_STEP : 0;
    this.U[i] = 0; this.DUR[i] = dur; this.X0[i] = this.X[i]; this.Y0[i] = this.Y[i]; this.Z0[i] = this.Z[i]; this.W0[i] = this.W[i]; this.P0[i] = this.P[i]; this.LIE0[i] = this.LIE[i]; this.SET[i] = 0; this.DUE[i] = 0;
    this.XT[i] = this.X[i]; this.ZT[i] = this.Z[i]; this.YT[i] = this.Y[i]; this.WT[i] = this.W[i]; this.NEW[i] = 1;
  }

  /** Where the foot in the air will come down: ahead of where the body will be by then. */
  _aim(i, y, ground) {
    const g = i ? -1 : 1, left = (1 - this.U[i]) * this.DUR[i], turn = clamp(this.w * left, -1.1, 1.1), yaw = this.yaw + turn, s = this.s, slow = this.going ? 1 : clamp(this.v / 0.5, 0, 1) * 0.5;
    // braking: the body will stand sooner than its speed says, so the step gets shorter
    // Turning across the incoming stride predicts braking before the
    // filtered speed catches up. Opening out of the turn has opposite sign.
    const into = this.walkRoute ? this.w * (Math.sin(this.yaw) * this.vz - Math.cos(this.yaw) * this.vx) / Math.max(.5, this.v) : 0;
    const pivot = smooth(.2, 1.2, into), brake = Math.min(this.acc, -9 * pivot);
    let on = left, end = this.v;
    if (brake < -1 && this.v > 0.01) {
      const t = Math.min(left, this.v / -brake);
      end = this.v + brake * t;
      on = t * 0.5 * (this.v + end) / this.v;
    } else if (this.acc > 0.5 && this.v > 0.1) on = left * (1 + Math.min(0.5, this.acc * 0.25 * left / this.v));
    const hx = this.vx * on * slow, hz = this.vz * on * slow, th = turn * 0.5, c = Math.cos(yaw), n = Math.sin(yaw);
    const bx = this.x + hx * Math.cos(th) + hz * Math.sin(th), bz = this.z + hz * Math.cos(th) - hx * Math.sin(th);
    let ox, oz, wd;
    const v = this.v / Math.sqrt(s), spin = this.walkRoute ? Math.abs(this.w) : 0;
    if (this.going) {
      // When braking into a tight pivot, put the incoming boot under
      // the hips. A reach along the old heading leaves the outside leg
      // fully extended before the other foot can take the new direction.
      const turnIn = smooth(.22, 1.25, spin) * smooth(.04, .39, into);
      const m = clamp(v / .8, 0, 1), travel = Math.min(1.1 * s, end * this.DUTY[i] * 2 / this.cad);
      const ahead = travel * (1 - .8 * turnIn) * mix(mix(.335, .29, this.run), .50, this.back) * (1 - .15 * smooth(1.3, 3, spin));
      const wide = mix(HIP_X + 0.012, mix(0.056 + this.wide, 0.044, this.run) + 0.028 * this.back + 0.012 * this.load + 0.014 * this.heavy, m);
      const dir = Math.atan2(this.vx, this.vz) + turn, rel = wrap(dir - yaw);
      ox = g * wide * s; oz = this.loose ? this.OZ[i] * s * (1 - m) : 0;
      if (this.close) { ox = mix(this.HX[i] * s, ox, m); oz = this.HZ[i] * s * (1 - m); } // who leans over something keeps his feet back
      const dx = Math.sin(rel) * ahead, dz = Math.cos(rel) * ahead;
      ox += dx; oz += dz;
      // Give the outside foot extra width under braking. Steer the
      // free boot into the turn before the next weight transfer.
      if (spin > .04) {
        const width = g * this.w > 0 ? .126 : .116 + .023 * smooth(.5, 2.1, -this.acc);
        ox = g * mix(g * ox, Math.max(g * ox, width * s), smooth(.04, 1.15, spin));
      }
      const steer = Math.abs(rel) < 1.9 ? clamp(rel, -.5, .5) * .8 : 0;
      wd = yaw + g * mix(.16, this.toes * (1 - .6 * this.run), m)
        + mix(steer, clamp(this.w * .09, -.46, .46), smooth(.32, 1.6, spin));
    } else {
      ox = (this.HX[i] + (this.loose ? g * this.OX[i] : 0)) * s; oz = (this.HZ[i] + (this.loose ? this.OZ[i] : 0)) * s;
      if (this.close || this.leans) oz = this._behind(i, y, ground.under(bx + c * ox + n * oz, bz - n * ox + c * oz)) * s;
      wd = yaw + g * (this.loose ? this.OW[i] : 0.05) + clamp(this.w * 0.22, -0.45, 0.45);
    }
    if (spin > .65) {
      // As the route slows to a pivot, widen the base. The inside
      // foot draws back a little while the outside one steps ahead.
      const bend = smooth(.65, 3.45, spin), stop = (1 - smooth(.38, 1.35, this.v / s)) * bend;
      const side = g * this.w, tilt = clamp(side * .125, -.95, .95);
      ox = g * Math.max(g * ox, .24 * s * bend);
      oz -= stop * (side > 0 ? .10 : .31) * s * Math.sin(tilt);
    }
    const j = 1 - i;
    if (this.U[j] < 0 && (this.run < .5 || spin > 1)) {
      // Put the support in the frame of the landing hip. Allow a
      // narrower passing distance when the other boot is behind us.
      const px = this.X[j] - bx, pz = this.Z[j] - bz;
      const side = g * (c * px - n * pz), fore = n * px + c * pz;
      const gap = (.112 + .065 * smooth(.45, 1.9, spin) * (1 - smooth(.2, .4, Math.abs(fore - oz) / s))) * s;
      if (g * ox < side + gap) {
        if (this.run > .5 && spin > 2 && side > .13 * s) oz = Math.max(oz, fore + .23 * s);
        else ox = g * (spin > .6 ? Math.max(g * ox, Math.min(.24 * s, side + gap)) : side + gap);
      }
      if (spin > .65) {
        // The ankle can clear while the toes still point across the
        // landing. Project both soles, including their heels. If the
        // supporting toe blocks the whole width, step past its end.
        const old = this.W[j] - yaw, angle = wd - yaw;
        const reach = g * Math.sin(old), toe = g * Math.sin(angle);
        const alongOld = Math.cos(old), alongNew = Math.cos(angle);
        const z = Math.abs(fore - oz + .07 * s * (alongOld - alongNew));
        const extra = Math.max(HEEL * reach, TOE * reach) - Math.min(HEEL * toe, TOE * toe);
        const overlap = smooth(.65, 2.7, spin) * (1 - smooth(.12, .32, z / s));
        const clear = side + (.128 + extra) * s;
        ox += g * overlap * Math.max(0, Math.min(clear, .38 * s) - g * ox);
        if (clear > .38 * s && reach > .48) {
          const toeZ = fore + TOE * s * alongOld;
          const across = smooth(1.2, 2.8, spin) * (1 - smooth(.2, .4, Math.abs(oz - toeZ) / s));
          const blocked = across * smooth(.48, .95, reach) * smooth(0, .12, clear / s - .38);
          oz += blocked * Math.max(0, Math.min(.40 * s, toeZ + (.12 - HEEL * alongNew) * s) - oz);
        }
        // At a slow reversal the outside boot can go around the
        // supporting heel. Reaching both out and ahead would leave a
        // straight leg far beyond the hips as they turn to leave.
        if (pivot && this.going && g * this.w < -1.3 && fore > 0 && this.acc < 0) {
          const braking = pivot * smooth(0, 1.65, -this.acc) * (1 - smooth(.75, 1.55, end / s));
          const tuck = braking * smooth(.13, .4, this.U[i]) * smooth(1.3, 3.35, spin) * smooth(0, .06, fore / s);
          const behind = tuck * smooth(.63, .83, reach) * smooth(-.10, -.03, side / s);
          const room = tuck * (1 - smooth(.17, .235, clear / s));
          const heel = fore + s * Math.min(HEEL * alongOld, TOE * alongOld);
          const back = heel - s * (.12 + Math.max(HEEL * alongNew, TOE * alongNew));
          ox = mix(ox, g * clamp(.23 * s + side, .23 * s, .27 * s), behind);
          oz = mix(oz, clamp(back, (HEEL - TOE) * s, -.135 * s), behind);
          // If the old sole leaves room, step close under the hip.
          ox = mix(ox, g * Math.max(clear, .13 * s), room);
          oz = mix(oz, .015 * s, room);
        }
        // On the way out, narrow the inside step when its partner
        // is planted well to the side or trailing far behind.
        if (g * this.w > 1.3 && this.acc > 0) {
          const wide = Math.max(-side, -fore * .45) / s;
          const recover = smooth(1.3, 3.35, spin) * smooth(.18, .27, wide) * smooth(0, 2.5, this.acc);
          ox -= g * Math.max(0, g * ox - .13 * s) * recover;
        }
      }
    }
    if (spin > 1) {
      // Preserve lateral clearance, shorten a reach that would make
      // the landing heel scrub back towards the hips under load.
      const radius = Math.hypot(ox, oz);
      if (radius > .435 * s) oz *= 1 - smooth(1, 2.6, spin) * (1 - .435 * s / radius);
    }
    let tx = bx + c * ox + n * oz, tz = bz - n * ox + c * oz;
    if (!this.NEW[i]) { // under way already: another place is reached by a bend, not by a jump
      const ex = tx - this.XT[i], ez = tz - this.ZT[i], e = Math.hypot(ex, ez), can = ((spin > .8 ? 3.1 : 2.2) * s + 1.4 * this.v) * this.dt; if (e > can) { tx = this.XT[i] + ex / e * can; tz = this.ZT[i] + ez / e * can; }
      wd = this.WT[i] + clamp(wrap(wd - this.WT[i]), -7 * this.dt, 7 * this.dt);
    } else if (this.walkRoute) {
      // Choose the arc through the torso once. Later target adjustments
      // are continuous even as they cross half a turn from lift.
      wd = this.W0[i] + wrap(this.yaw - this.W0[i]) + wrap(wd - this.yaw);
    }
    this.NEW[i] = 0; this.XT[i] = tx; this.ZT[i] = tz; this.WT[i] = wd;
    this.YT[i] = ground.under(this.XT[i], this.ZT[i]);
  }

  _land(i) {
    this.LONG[i] = Math.hypot(this.XT[i] - this.X0[i], this.ZT[i] - this.Z0[i]) / this.s;
    this.X[i] = this.XT[i]; this.Y[i] = this.YT[i]; this.Z[i] = this.ZT[i]; this.W[i] = wrap(this.WT[i]); this.U[i] = -1; this.AGE[i] = 0; this.C[i] = 0;
    this.FLAT[i] = this.going ? 1 : this.HF[i]; this.LOW[i] = this.HY[i];
  }

  /** How far the heel is raised in the step that is `u` old (and how high the lowest point of the sole is, in C). */
  _through(i, u, span) {
    const l = clamp(span / 0.75, 0, 1.6), r = this.run * (this.going ? 1 : 0), b = this.back;
    const peak = mix(mix(0.22 + 0.78 * Math.min(1, l), 0.25, b), 0.95 + 0.35 * smooth(2.4, 4.6, this.v), r), land = this._strike(i, l);
    // Let the heel pass lower through the shorter arc of a pivot.
    // If already high at toe-off, let it unwind by up to 20 degrees
    // instead of holding it there and making the knee fold abruptly.
    const turn = this.walkRoute ? smooth(.6, 2.45, Math.abs(this.w)) : 0;
    const top = Math.max(mix(peak, Math.min(peak, .55 + .22 * r), turn), this.P0[i] - .36 * turn);
    const rise = mix(.26, .31, turn);
    const a = u < rise ? mix(this.P0[i], top, smooth(0, rise, u)) : mix(top, land, smooth(rise, mix(.82, .90, r), u));
    const up = Math.sin(Math.PI * Math.pow(u, mix(0.8, 0.72, r)));
    if (this.shuffle[i]) {
      // Clear the ground before sliding the boot forward and stay low
      // until its horizontal travel is nearly over.
      const final = this.shuffle[i] === FINAL_STEP;
      const reach = final ? smooth(.25, .50, span) : 0;
      const edge = final ? .33 : this.walkRoute ? .16 : .20;
      const low = (this.walkRoute ? .023 : .014) * smooth(0, edge, Math.min(u, 1 - u));
      this.C[i] = mix(low, .055 * up, reach);
      let pitch = mix(this.P0[i], land * .3, smooth(0, .8, u));
      // On a forward catch the trailing heel rolls up first. On a
      // backward or lateral adjustment the sole releases later, and the
      // heel clears the ground while the foot passes the other shoe.
      if (final) {
        const w = this.W0[i];
        const forward = ((this.XT[i] - this.X0[i]) * Math.sin(w)
          + (this.ZT[i] - this.Z0[i]) * Math.cos(w)) / this.s;
        const trail = smooth(.14, .22, forward) * Math.min(this.s, 1);
        const roll = smooth(0, .34, u) * (1 - smooth(.34, .83, u));
        const back = smooth(.08, .46, u) * (1 - smooth(.46, .88, u));
        const gather = smooth(.06, .20, span) * (1 - trail);
        pitch += .253 * trail * roll + .173 * gather * back;
        pitch -= .085 * trail * smooth(.5, .68, u) * (1 - smooth(.68, .96, u));
        this.C[i] += (.008 * gather * back + .004 * trail * smooth(.43, .67, u)
          * (1 - smooth(.67, .86, u)) - .002 * trail * roll) * (1 - reach);
      }
      return mix(pitch, a, reach);
    }
    this.C[i] = up * mix((this.going ? 0.030 : 0.036) + 0.026 * Math.min(1, l) + 0.02 * this.heavy * Math.min(1, l) + (this.FLAT[i] ? 0 : 0.055), 0.07 + 0.10 * smooth(2.2, 4.6, this.v), r); // from the knees it has farther to go
    return a;
  }
  /** The angle a foot lands with: heel first, at a fast run nearly flat, backwards on the toes. */
  _strike(i, l) {
    if (!this.going) return -0.05 * Math.min(1, l * 2);
    const q = clamp(this.v / Math.sqrt(this.s) / 1.4, 0, 1.15) * (1 - 0.8 * this.across);
    return mix(mix(-0.36 * q, -0.10, this.run), 0.28 * Math.min(1, q * 1.4), this.back) * (this.limp > 0 && (i === 1) === !!this.bad ? 1 - 0.7 * this.limp : 1);
  }

  /**
   * Feet and hips for this frame. `hips`: height of the hips over the ground that the pose asks for; `ground.under(x, z)`: height of the ground.
   * `brace`: hands are on something, so the hips stay exactly where the pose has them.
   */
  solve(y, hips, ground) {
    const dt = this.dt, s = this.s, free = this.free || this.sits; this.hips = hips;
    // A walk to the door rarely ends exactly on the fitted boarding marks.
    // Finish the last step, then adjust the other foot before climbing in.
    if (this.held && (!this.sat || this.cut)) {
      // On a longer approach rescue.js already steps both boots in turn.
      // Only shuffle towards a pair of fully planted marks.
      const keep = this.entry, at = this.contacts, planted = at[4] === 1 && at[9] === 1;
      for (let i = 0; i < 2; i++) {
        const o = 5 * i;
        keep[o + 4] = 0;
        if (!planted || !this.on || this.cut || this.blend < 0.95 || this.leg[31 + i] < 0.95 ||
            Math.hypot(this.X[i] - at[o], this.Z[i] - at[o + 2]) > 0.32 * s ||
            Math.abs(this.Y[i] - at[o + 1]) > 0.08 * s) continue;
        keep[o] = this.X[i]; keep[o + 1] = this.Y[i]; keep[o + 2] = this.Z[i];
        keep[o + 3] = this.W[i];
        keep[o + 4] = Math.hypot(this.X[i] - at[o], this.Z[i] - at[o + 2], 0.11 * s * wrap(this.W[i] - at[o + 3])) / s;
      }
      this.entryTime = 0;
      this.entryFirst = this.U[0] >= 0 ? 0 : this.U[1] >= 0 ? 1 : this.entry[4] > this.entry[9] ? 0 : 1;
      this.entryLift = this.C[this.entryFirst];
    } else if (this.held) this.entryTime += dt;
    if (free || !this.on) {
      this._plant(y, ground); this.on = true; this.settle = 0;
      if (this.n <= 1 || !(this.high > 0)) { this.blend = free ? 0 : 1; this.base = y; this.high = this.up = this.soft = hips; this.softV = this.short = this.side = this.sideV = this.dx = this.roll = this.turn = 0; }
    }
    this.blend = !free && this.sat ? 1 : clamp(this.blend + (free ? this.held ? -10 : -4 : 4) * dt, 0, 1); // up from a seat: the feet stay where they stood before it
    this.sat = free && (this.held || this.sits && !this.free);
    if (free) {
      this._ease(dt, hips, y);
      // Only a foot reaching the road is constrained. The other follows
      // its fitted path over the door sill or stays on the cab step.
      if (this.held) for (let i = 0; i < 2; i++) {
        const o = i * 5, at = this.contacts, keep = this.entry, weight = at[o + 4];
        if (!(weight > 0)) { keep[o + 4] = 0; continue; }
        let k = 0;
        if (keep[o + 4]) {
          // Lift before moving across the road. Let the first boot settle
          // before picking up the other one. Small adjustments stay low.
          const first = i === this.entryFirst, u = clamp(this.entryTime / 0.225 - (first ? 0 : 1), 0, 1);
          k = (1 - smooth(0.16, 0.84, u)) * weight;
          const up = Math.min(0.042, 0.014 + 0.18 * keep[o + 4]);
          this.C[i] = mix(first ? this.entryLift : 0, up, smooth(0, 0.30, u)) * (1 - smooth(0.70, 1, u)) * weight;
          if (u === 1) keep[o + 4] = 0;
        }
        this.X[i] = mix(at[o], keep[o], k); this.Y[i] = mix(at[o + 1], keep[o + 1], k);
        this.Z[i] = mix(at[o + 2], keep[o + 2], k);
        this.W[i] = at[o + 3] + wrap(keep[o + 3] - at[o + 3]) * k;
        this.LIE[i] = 0; this.FLAT[i] = 1;
        this._slope(i, ground);
        this.TILT[i] = this.TT[i]; this.SIDE[i] = this.ST[i];
      }
      return;
    }
    if (this.flight) return fitStairs(this, y);
    if (this.leans) this.brace = true;
    if (this.going || !this.loose || this.brace || Math.abs(this.w) > .25) this.relax = 0;
    this._feet(y, ground, dt);
    // --- the hips
    this.base = Math.abs(y - this.base) > 0.5 || free ? y : this.base + (y - this.base) * (this.brace ? 1 : ease(this.v > 0.1 ? 16 : 10, dt)); // uneven ground is taken up by the knees
    const L = this.U[0] >= 0, R = this.U[1] >= 0, W = this.walk, run = this.run, keep = this.brace ? 0 : 1, h = Math.min(dt, 0.05);
    const to = this.brace ? 0 : L !== R ? L ? -0.8 : 0.8 : this.relax ? (this.lean > 0 ? .8 : -.8) : this.lean;
    // Shift over the supporting leg before the free boot crosses.
    // By touchdown, return to the standing weight transfer.
    const stop = L && this.shuffle[0] === FINAL_STEP ? this.U[0]
      : R && this.shuffle[1] === FINAL_STEP ? this.U[1] : -1;
    const w = stop >= 0 ? 15 : L !== R ? 11 : this.relax ? 8 : 4.5;
    this.sideV += (w * w * (to - this.side) - 2 * w * this.sideV) * h; this.side = clamp(this.side + this.sideV * h, -1.5, 1.5); // a spring that never overshoots
    const p = this.ph - Math.floor(this.ph), over = Math.sin(2 * Math.PI * (p - 0.06)) - (this.limp ? (this.bad ? 0.5 : -0.5) * this.limp : 0), sw = this.swing;
    const lastX = this.dx, lastRoll = this.roll;
    const overFoot = stop > 0 ? .011 * smooth(0, .30, stop) * (1 - smooth(.70, 1, stop)) : 0;
    this.dx = keep * mix((.050 + overFoot) * this.side, sw * (mix(0.020, 0.008, run) + 0.008 * this.heavy + 0.012 * this.limp) * over, W);
    this.roll = keep * mix(0.055 * this.side, (0.062 - 0.028 * run) * over, W);
    const c = Math.cos(this.yaw), n = Math.sin(this.yaw);
    if (this.walkRoute && keep && this.n > 2) {
      this.dx = clamp(this.dx, lastX - .40 * dt, lastX + .40 * dt);
      this.roll = clamp(this.roll, lastRoll - 1.35 * dt, lastRoll + 1.35 * dt);
    }
    const dz = ((this.X[0] - this.X[1]) * n + (this.Z[0] - this.Z[1]) * c) / s;
    this.turn += (keep * -clamp(dz * 0.16, -0.12, 0.12) * W - this.turn) * ease(20, dt);
    this._height(hips, dt, W, run, y, p);
  }

  /** The hips rise and fall over the legs that carry them, and never higher than those reach. */
  _height(hips, dt, W, run, y, p) {
    const s = this.s, h = Math.min(dt, 0.04);
    const more = this.leans && !this.fixedLift ? this._rise(hips, y) : 0; this.more += (more - this.more) * ease(more > this.more ? 40 : 12, dt);
    // Planted lifts already track a moving grip. Filtering the height
    // twice pulls the shoulders away from the helmet or stretcher.
    if (this.brace && (this.fixedLift || Math.abs(this.soft - hips) < 0.03)) { this.soft = hips; this.high = this.up = hips + this.more; this.base = y; this.softV = this.short = this.low = 0; return; }
    const want = hips - 0.014 * Math.abs(this.side);
    if (!(this.soft > 0)) this.soft = want;
    this.softV = clamp(this.softV + (15 * 15 * (want - this.soft) - 30 * this.softV) * h, -0.95, 0.52); this.soft += this.softV * h; // nobody jumps up from his knees
    let high = this.soft;
    this.low = clamp((want - this.soft - 0.03) / 0.25, 0, 1);
    if (W > 0.001) {
      const travel = Math.min(1.1, this.v / s * this.DUTY[0] * 2 / this.cad), most = (this.walkRoute ? .882 : .893) - 0.010 * this.load - 0.022 * this.back - 0.012 * this.heavy;
      rolled(this._strike(0, 1));
      const plan = mix(0.335, 0.50, this.back) * travel; if (!(this.front > 0)) this.front = plan;
      this.reach += (this.front - this.reach) * (this.reach > 0 ? ease(9, dt) : 1); this.lower += (this.drop - this.lower) * ease(9, dt);
      const front = this.reach - at[0], low = Math.min(most - 0.006, HIP_H + this.lower + at[1] + Math.sqrt(Math.max(0.2, LONGEST * LONGEST - front * front)) - 0.004), top = Math.min(most, low + 0.062 * this.bounce);
      const walking = mix(top, low, 0.5 + 0.5 * Math.cos(4 * Math.PI * (p - 0.018))), running = 0.876 - 0.010 * smooth(2.5, 4.6, this.v) - 0.036 * this.bounce * Math.cos(4 * Math.PI * (p - this.DUTY[0] * 0.5));
      high = mix(high, Math.min(hips, mix(walking, running, run)), W); if (this.low > 0) high = Math.min(high, this.soft);
      // Leave a little bend in the supporting knee at the pivot.
      if (this.walkRoute) high -= .022 * smooth(.7, 3.1, Math.abs(this.w)) * (1 - smooth(.2, 1.35, this.v / s));
    }
    let most = 9;
    const c = Math.cos(this.yaw), n = Math.sin(this.yaw), base = this.base;
    for (let i = 0; i < 2; i++) {
      const u = this.U[i], under = this.walkRoute && u === 0 && this.run < .35 && this.U[1 - i] > 0;
      const air = u >= 0 && !under;
      // Descending a steep aisle, transfer weight before the foot lands.
      // Project to the end of the swing so the extra stride still ahead
      // of the hips does not make the supporting knee fold too early.
      const down = air && this.going ? smooth(0.012, 0.055, (base - this.YT[i]) / s) : 0;
      // On the level, prepare to take weight before heel strike.
      // Project the hips as well as the landing point of the boot.
      const next = this.walkRoute && this.going && air && !down && u >= .55;
      if (!next && (air && (down ? u < 0.23 : u < 0.6 || this.going) || !air && !this.FLAT[i])) continue;
      const left = down || next ? (1 - u) * this.DUR[i] : 0;
      const g = i ? -1 : 1, late = !air && this.going && this._phase(i) > this.DUTY[i] * 0.5;
      let lift = air ? this._strike(i, 1) : this.P[i];
      // Turning on a planted foot can leave its toes facing ahead of
      // the hip even in late stance. Do not budget a push-off over the
      // toes if the leg solver will be rolling onto the heel instead.
      if (late) {
        const trail = Math.sin(this.W[i]) * ((this.x - this.X[i]) / s + c * g * HIP_X)
          + Math.cos(this.W[i]) * ((this.z - this.Z[i]) / s - n * g * HIP_X);
        const push = smooth(0, 0.10, trail) * smooth(0.5, 0.67, this._phase(i) / this.DUTY[i]);
        lift = mix(lift, Math.max(lift, mix(0.5, 0.85, run * W)), push);
      }
      rolled(lift);
      const px = air ? this.XT[i] : this.X[i], pz = air ? this.ZT[i] : this.Z[i], py = air ? this.YT[i] : this.Y[i], w = air ? this.WT[i] : this.W[i];
      const kx = (px - this.x - left * this.vx) / s + Math.sin(w) * at[0], kz = (pz - this.z - left * this.vz) / s + Math.cos(w) * at[0];
      const lx = c * kx - n * kz - this.dx - g * HIP_X, lz = n * kx + c * kz + g * HIP_X * Math.sin(this.turn);
      const reach = (py - base) / s + at[1] + Math.sqrt(Math.max(0.09, LONGEST * LONGEST - lx * lx - lz * lz)) + HIP_H - g * this.roll * HIP_X;
      const soon = down ? left * clamp(16 * (base - y) / s, 0, 0.85) : air ? 0.20 * (1 - (u - 0.6) / 0.4) : 0;
      const target = next ? mix(high, reach - mix(.006, .014, run), smooth(.55, .965, u))
        : down ? mix(high, reach + soon, down * smooth(0.23, 0.96, u)) : reach + soon;
      if (target < most) most = target;
    }
    let less = Math.max(0, high - most);
    const deep = mix(0.20, 0.06, Math.min(1, 1.6 * run) * W);
    if (less > deep) less = deep; // farther down nobody goes for a foot that was left behind; a runner lets it go
    // Unload the trailing foot over the start of the swing. The
    // supporting leg cannot straighten instantly at toe-off.
    const swing = Math.max(this.U[0], this.U[1]);
    const release = swing >= 0 && this.going ? 1 - this.stairs * (1 - smooth(0, 0.54, swing)) : 1;
    this.short += (less - this.short) * ease(less > this.short ? 32 : 9 * release, dt);
    let lag = mix(.010, .030, Math.min(1, 1.6 * run) * W);
    // Start to absorb a long step while the heel is coming down.
    if (this.walkRoute && this.going && swing > .45) {
      lag = mix(lag, .003, smooth(.45, .84, swing) * smooth(.10, .29, run));
    }
    if (this.short < less - lag) this.short = less - lag;
    if (this.walkRoute && this.n > 2 && !this.leans && !this.brace && !this.sat && (this.going || this.walk > .1)) {
      // Exchanging the support foot should not drop the pelvis in a frame.
      const rate = mix(.68, 1.15, run) * dt;
      const next = clamp(high - Math.max(0, this.short), this.high - rate, this.high + rate);
      this.short = Math.max(0, high - next);
      high = Math.max(high, next);
    }
    this.high = high - this.short; this.up = this.high + (base - y) / s;
  }
  _ease(dt, hips, y) { this.low = 0; this.high = this.up = this.soft = hips; this.base = y; this.softV = this.short = 0; this.lean *= 1 - ease(4, dt); this.dx *= 1 - ease(6, dt); this.roll *= 1 - ease(6, dt); this.turn *= 1 - ease(6, dt); this.side = this.sideV = 0; }

  _feet(y, ground, dt) {
    const s = this.s;
    if (this.settle > 0) this.settle -= dt;
    if (this.calm > 0) this.calm -= dt;
    for (let i = 0; i < 2; i++) {
      if (this.SET[i] < 0 && this.walkRoute && !this.held) {
        this.Y[i] = ground.under(this.X[i], this.Z[i]);
        this._slope(i, ground);
      }
      this.AGE[i] += dt;
      const p = this._phase(i), duty = this.DUTY[i], j = 1 - i;
      if (this.U[i] >= 0) {
        const last = this.DUR[i];
        if (this.going) this.DUR[i] = Math.min(.62, 2 * (1 - duty) / this.cad);
        // Hasten the transfer if the supporting leg is trailing or
        // twisted. Fade out the trailing-foot cue as the gait becomes
        // a run, so that a single frame cannot halve the swing time.
        let hurry = 1;
        if (this.U[j] < 0) {
          const dx = this.X[j] - this.x, dz = this.Z[j] - this.z;
          if (this.going) {
            const lat = Math.abs(dx * this.vz - dz * this.vx) / (this.v * s);
            const trail = -(dx * this.vx + dz * this.vz) / (this.v * s);
            const far = trail - .47 * Math.min(1.1, this.v / s * duty * 2 / this.cad);
            const walking = this.walkRoute ? 1 - smooth(.28, .56, this.run) : this.run < .5 ? 1 : 0;
            hurry += 2 * smooth(.20, .42, lat) + 2 * smooth(.05, .22, far) * walking;
            // An accelerating turn can strand the trailing knee at
            // full reach. Bring the inside heel down a little sooner.
            if (this.walkRoute && this.acc > 1.3 && (i ? -this.w : this.w) > 1.3) {
              const burst = smooth(1.3, 4.4, this.acc) * smooth(1.3, 3.2, Math.abs(this.w));
              hurry += 2.25 * burst * smooth(.04, .26, trail);
            }
          }
          hurry += smooth(.6, 1.1, Math.abs(wrap(this.W[j] - this.yaw)));
        }
        // Give a crossing step time to leave the ground. The long
        // outside stride on the way out also needs time to unfold.
        const spin = this.walkRoute ? Math.abs(this.w) : 0;
        let shortest = .20;
        if (spin > .65) {
          const slow = 1 - smooth(1.4, 2.35, this.v / s);
          shortest += .035 * smooth(.65, 1.95, spin) * slow * (1 - smooth(.20, .48, this.U[i]));
          if (this.acc > .15) {
            const span = Math.hypot(this.XT[i] - this.X0[i], this.ZT[i] - this.Z0[i]) / s;
            shortest += .05 * smooth(.94, 1.32, span) * smooth(.7, 2.1, spin) * smooth(.15, 2.5, this.acc);
          }
        }
        let swing = Math.max(shortest * Math.sqrt(s), this.DUR[i] / Math.min(2.2, hurry));
        if (this.walkRoute && this.going) {
          // The other boot can touch down or lift while this one is
          // still moving. Ease the change in the predicted landing time.
          swing = clamp(swing, (last - 3 * dt) * smooth(.3, .74, this.run), last + .95 * dt);
        }
        this.U[i] += dt / swing;
        // Aim the boot and project the hips to the actual landing time.
        if (this.walkRoute && this.going) this.DUR[i] = swing;
        if (this.U[i] < 0.90) this._aim(i, y, ground);
        if (this.U[i] >= 0.74 && this.SET[i] < 2) {
          this.SET[i] = this.U[i] >= 0.90 ? 2 : 1; this._slope(i, ground);
          if (this.going) { // how low the hips have to be when it lands
            const left = (1 - this.U[i]) * this.DUR[i], l = Math.hypot(this.XT[i] - this.x - this.vx * left, this.ZT[i] - this.z - this.vz * left) / s;
            this.front = l; this.drop = clamp((this.YT[i] - ground.under(this.x + this.vx * left, this.z + this.vz * left)) / s, -0.2, 0.2);
          }
        }
        if (this.U[i] >= 1) this._land(i);
      } else if (this.going) {
        if (p < duty) this.DUE[i] = 1;
        const c = (this.X[i] - this.x) * this.vx + (this.Z[i] - this.z) * this.vz, behind = -c / (this.v * s), lat = Math.abs((this.X[i] - this.x) * this.vz - (this.Z[i] - this.z) * this.vx) / (this.v * s), away = Math.hypot(this.X[i] - this.x, this.Z[i] - this.z) / s > Math.max(0.52, 0.14 + 0.67 * Math.min(1.1, this.v / s * duty * 2 / this.cad)), stretched = away || behind > 0.80 || lat > 0.27 || Math.abs(wrap(this.W[i] - this.yaw)) > 0.8;
        // A turn can take the pelvis past its leading boot while
        // the other leg is swinging. Waiting for full extension traps
        // that step behind its support. Gather the trailing boot, then
        // lead sideways as soon as there is room for a step.
        let caught = false;
        if (this.across > .05) {
          const x = Math.cos(this.yaw), z = Math.sin(this.yaw), side = i ? -1 : 1;
          const pivot = Math.abs(this.w) > 1.1;
          caught = side * (x * this.vx - z * this.vz) > (pivot ? .26 : .65) * s &&
            side * (x * (this.x - this.X[i]) - z * (this.z - this.Z[i])) > 2 * HIP_X * s;
        }
        // Accelerating from a short step, both feet can already
        // trail the body before the next scheduled swing. Pick up
        // the rear one while the other can still carry the weight.
        const urgent = this.walkRoute && behind > .475 && this.v > .75 * s && this.AGE[i] > .18 && this.AGE[j] > .027;
        const trailing = behind > .44 && this.AGE[i] > .30 && this.v > 1.05 * s &&
          (this.x - this.X[j]) * this.vx + (this.z - this.Z[j]) * this.vz > .15 * this.v * s;
        if ((away || caught) && this.U[j] >= 0) {
          // The swing above already uses the fastest permitted
          // cadence. A second increment here skips the toe-off.
          // Keep support into heel strike when slowing to a walk.
          const release = this.walkRoute ? .5 + .40 * (1 - smooth(.15, .5, this.run)) : .5;
          if (this.U[j] > release && this.AGE[i] > .1) {
            this._lift(i, 2 * (1 - duty) / this.cad);
            this._aim(i, y, ground);
          }
        } else if (this.U[j] < 0 || this.run > 0.5 && (!this.walkRoute || this.U[j] > .5)) {
          // Foot zero runs first. Its partner has yet to advance this tick.
          const ready = this.AGE[j] > .05 ||
            this.walkRoute && Math.abs(this.w) > 2 && this.AGE[j] + (i ? 0 : dt) >= .04;
          if (p >= duty && this.DUE[i]) { this._lift(i, 2 * (1 - duty) / this.cad); this._aim(i, y, ground); }
          else if ((urgent || (stretched || caught || trailing) && ready || behind > .60 && this.short > .07 && this.v > 1.2 * s) &&
                   this.AGE[i] > 0.12 && this.U[j] < 0) {
            // When the rear leg is already at full length, release
            // it as the other foot lands. An extra double-support
            // interval would drive the new heel into the ground.
            this.advance += duty - p;
            this._lift(i, 2 * (1 - duty) / this.cad);
            this._aim(i, y, ground);
          }
        }
      }
    }
    // A bearer moves over the feet already on the ground. A new home
    // for a straight leg must not start a standing shuffle under load.
    if (!this.going && !this.liftingBed) this._stand(y, ground, dt);
    for (let i = 0; i < 2; i++) this._pitch(i, dt, ground);
  }

  /** Standing: the weight goes from one leg to the other now and then, and a foot is put anew when it is in the wrong place. */
  _stand(y, ground, dt) {
    if ((this.rest -= dt) <= 0) {
      this.rest = 4 + 7 * this._rand();
      const r = this._rand();
      this.lean = this.brace ? 0 : r < 0.2 ? 0.1 * (this._rand() - 0.5) : (this.lean > 0 ? -1 : 1) * (0.62 + 0.38 * this._rand());
      if (this.loose && !this.brace && this._rand() < 0.45) { const i = this.lean > 0 ? 1 : 0; this._stance(i); this.relax = 1; } // the leg without weight finds a better place
    }
    if (this.brace) this.lean *= 1 - ease(5, dt);
    if (this.calm > 0 || this.U[0] >= 0 || this.U[1] >= 0) return;
    const c = Math.cos(this.yaw), n = Math.sin(this.yaw), s = this.s;
    let worst = -1, most = 1;
    for (let i = 0; i < 2; i++) {
      const g = i ? -1 : 1, ox = (this.HX[i] + (this.loose ? g * this.OX[i] : 0)) * s;
      let oz = (this.HZ[i] + (this.loose ? this.OZ[i] : 0)) * s;
      // Compare against the same foothold that _plant and _aim choose.
      // On a bank, sampling the corrected footprint a second time can
      // order another step immediately after the first one lands.
      if (this.close || this.leans)
        oz = this._behind(i, y, ground.under(this.x + c * ox + n * oz, this.z - n * ox + c * oz)) * s;
      const ex = this.x + c * ox + n * oz - this.X[i], ez = this.z - n * ox + c * oz - this.Z[i], e = Math.hypot(ex, ez) / s, a = Math.abs(wrap(this.yaw + g * (this.loose ? this.OW[i] : 0.05) - this.W[i]));
      // Push off the planted boot when getting up from one knee. If
      // that boot steps first, only the folded instep carries the body.
      if (!this.FLAT[i] && this.HF[i] && this.FLAT[1 - i]) { worst = i; break; }
      const tight = this.settle > 0 || this.relax > 0 || !this.loose;
      const off = this.leans && this.FLAT[i] ? Math.max(e / 0.035, a / 0.30) : this.HF[i] !== this.FLAT[i] ? 3 : !this.FLAT[i] ? e / 0.10 : Math.max(e / (tight ? 0.055 : 0.13), a / (tight ? 0.24 : 0.44)) * (this.relax > 0 && (this.lean > 0 ? 1 : 0) !== i ? 0.3 : 1);
      if (off > most) { most = off; worst = i; }
    }
    if (worst < 0) { this.relax = 0; return; }
    // A voluntary change of stance starts at the hips. Wait for the
    // other boot to take the weight before picking this one up.
    if (this.relax && worst === (this.lean > 0 ? 1 : 0) && this.side * (worst ? 1 : -1) < .35) return;
    // If a pivot stops on the exact frame a boot lands, keep its
    // weight there until its partner can step around it.
    const i = this.walkRoute && Math.abs(this.w) > 1 && this.AGE[worst] < .10 ? 1 - worst : worst;
    this.relax = 0;
    if (this.leans && this.FLAT[i]) { this._lift(i, 0.22); this._aim(i, y, ground); this.calm = 0; return; } // short quick steps: his knees must not get in front of him
    this._lift(i, this.FLAT[i] ? clamp(0.34 + 0.05 * this._rand() - 0.04 * Math.abs(this.w), 0.24, 0.40) : 0.58);
    this._aim(i, y, ground);
    // The root has stopped. Give the closing boot just enough height
    // to pass the supporting foot. Choose once so a restart cannot
    // switch a boot already in flight back to a marching stride.
    if (this.walkRoute && this.settle > 0 && this.FLAT[i] && this.HF[i] &&
        Math.abs(this.w) < .8 && Math.hypot(this.XT[i] - this.X[i], this.ZT[i] - this.Z[i]) < .50 * s) {
      this.shuffle[i] = FINAL_STEP;
    }
    this.calm = this.DUR[i] + (Math.abs(this.w) > 0.8 ? 0.02 : 0.06 + 0.10 * this._rand());
  }

  _pitch(i, dt, ground) {
    const u = this.U[i];
    if (u >= 0) {
      const span = Math.hypot(this.XT[i] - this.X0[i], this.ZT[i] - this.Z0[i]);
      let r = this.going ? this.run : 0;
      // A stretched support can shorten the remaining swing in one
      // update. Use more of the flight for travel, as in a run, while
      // keeping the same heel strike and the same push-off.
      if (this.walkRoute && this.going && u > .4 && span > 7.6 * this.DUR[i]) {
        r = mix(r, 1, smooth(.4, .7, u) * smooth(7.6, 9.4, span / this.DUR[i]));
      }
      // Let the boot clear the ground before travelling, and finish
      // travelling while the heel is still above the ground.
      const e = this.shuffle[i] === FINAL_STEP
        ? smooth(.16, .855, u)
        : along(clamp((u - mix(0.03, 0, r)) / mix(0.90, 0.985, r), 0, 1), mix(0.26, 0.13, r), mix(0.30, 0.18, r));
      const g = i ? -1 : 1, out = g * 0.014 * Math.sin(Math.PI * u) * Math.sin(Math.PI * u) * this.s, c = Math.cos(this.yaw), n = Math.sin(this.yaw);
      // A straight swing between clear footprints can still pass
      // through the other shin. Guide the free boot around the hip,
      // fading back to its landing before the heel takes weight.
      const x = mix(this.X0[i], this.XT[i], e), z = mix(this.Z0[i], this.ZT[i], e);
      let arc = out;
      if (this.walkRoute) {
        const side = ((x - this.x) * c - (z - this.z) * n) * g / this.s;
        const turn = smooth(.04, .95, Math.abs(this.w));
        const inward = smooth(.12, .67, -g * wrap(this.W0[i] - this.yaw));
        const pass = smooth(.04, .55, u) * (1 - smooth(.50, .87, u));
        arc += .29 * smooth(-.22, .22, -side) * this.s * g * Math.max(turn, inward) * pass;
      }
      this.X[i] = x + c * arc; this.Z[i] = z - n * arc;
      const low = ground.under(this.X[i], this.Z[i]); this.Y[i] = Math.max(mix(this.Y0[i], this.YT[i], this.YT[i] > this.Y0[i] ? smooth(0, 0.6, u) : e), Math.min(low, Math.max(this.Y0[i], this.YT[i]) + 0.12)); // over what lies between
      const turn = this.WT[i] - this.W0[i];
      this.W[i] = this.W0[i] + (this.walkRoute ? turn : wrap(turn)) * smooth(0.05, 0.9, u);
      this.P[i] = this._through(i, u, span / this.s);
      if (this.walkRoute && u > .5 && this.going) {
        // Transfer the load sooner if the supporting leg is at the
        // end of its reach. Keep the sole clear during the transfer.
        const j = 1 - i;
        if (this.U[j] <= 0) {
          const stretch = Math.hypot(this.X[j] - this.x, this.Z[j] - this.z) / this.s;
          this.C[i] *= 1 - .89 * smooth(.44, .68, stretch) * smooth(.52, .78, u);
        }
        // On a descent the heel passes the upper edge before it
        // reaches its landing. Keep it clear until the last part of
        // the swing, even when one long frame spans the whole lip.
        let floor = .017 * smooth(.03, .18, 1 - u);
        const down = this.Y0[i] - this.YT[i];
        if (u < .9 && down > .01 * this.s) {
          floor += .004 * smooth(.01, .04, down / this.s) * smooth(.10, .18, 1 - u);
        }
        this.C[i] = Math.max(this.C[i], floor);
      }
      const k = ease(u < 0.7 ? 18 : 26, dt); this._lies(i, this.W[i]); this.TILT[i] += (this.TT[i] - this.TILT[i]) * k; this.SIDE[i] += (this.ST[i] - this.SIDE[i]) * k;
      // The toe can cross a rising kerb while the ankle is still on
      // the road. Lift the whole swing over it, tapering at either end.
      if (this.v < 1.4) {
        const toe = TOE * this.s, w = this.W[i];
        const edge = ground.under(this.X[i] + toe * Math.sin(w), this.Z[i] + toe * Math.cos(w));
        const gap = edge - this.Y[i] - toe * Math.sin(this.TILT[i]);
        this.C[i] += clamp(gap, 0, .05) * (1 - smooth(.8, 1.4, this.v)) * smooth(0, .18, Math.min(u, 1 - u));
      }
      // Lift the instep clear before rolling it over. A late pose change
      // during a step may redirect the landing, but cannot snap this boot.
      const lie = mix(this.LIE0[i], this.going || this.HF[i] ? 0 : 1, smooth(.1, .9, u));
      this.LIE[i] += clamp(lie - this.LIE[i], -5 * dt, 5 * dt);
      return;
    }
    let want = 0, rate = 9;
    const k = ease(26, dt); this.TILT[i] += (this.TT[i] - this.TILT[i]) * k; this.SIDE[i] += (this.ST[i] - this.SIDE[i]) * k; this.LIE[i] += ((this.FLAT[i] ? 0 : 1) - this.LIE[i]) * ease(20, dt);
    if (this.going) {
      const t = this._phase(i) / this.DUTY[i], q = clamp(this.v / Math.sqrt(this.s) / 1.4, 0, 1.2) * (1 - 0.6 * this.across), r = this.run, bad = this.limp > 0 && (i === 1) === !!this.bad ? 1 - 0.6 * this.limp : 1;
      const from = mix(0.54, 0.42, r), off = mix(mix(0.98 * Math.min(1.05, q), 0.95, r), -0.12, this.back) * bad, flat = mix(0.15, 0.20, r);
      if (t < flat && this.AGE[i] < 0.35) want = this._strike(i, 1) * (1 - t / flat);
      else if (t > from) want = off * Math.pow(Math.min(1, (t - from) / (1 - from)), mix(1.7, 1.3, r));
      if (t > 0.3 && this.back < 0.5) want = Math.max(want, this.P[i] * 0.6 + this.NEED[i]);
      // After a short landing the running leg may already be behind
      // the body. Keep pressure on the ball as the hips pass instead
      // of slapping the heel down and lifting it again.
      if (r > .5 && this.P[i] > .18) {
        const trail = (this.x - this.X[i]) * Math.sin(this.W[i]) + (this.z - this.Z[i]) * Math.cos(this.W[i]);
        want = Math.max(want, Math.min(.60, this.P[i]) * smooth(.12, .34, trail / this.s));
      }
      rate = mix(8, 15, r);
    } else if (this.P[i] > 0 && this.FLAT[i] && (Math.abs(this.w) > .4 || this.NEED[i] > .04 || this.U[1 - i] >= 0)) {
      // Settle the heel as the other foot comes through. Dropping
      // it too early makes the knee alternately lock and buckle.
      want = Math.min(this.P[i], this.P[i] * .6 + this.NEED[i]);
      rate = this.U[1 - i] >= 0 ? 1.35 : 3;
    }
    this.NEED[i] = 0;
    this.P[i] += clamp(want - this.P[i], -rate * dt, rate * dt);
  }

  // Swivel the thigh about the hip-to-ankle line beside a vehicle.
  // Keep the foot planted and prefer the smallest turn that clears the sill.
  _turnKnee(f, o, gap, yaw, x, y, z, d, previous) {
    const nx = this.sillX, nz = this.sillZ;
    const u = nx * f[o] + nz * f[o + 2], v = nx * f[o + 3] + nz * f[o + 5], w = nx * f[o + 6] + nz * f[o + 8];
    const k = Math.acos(clamp((d * d - THIGH * THIGH - SHANK * SHANK) / (2 * THIGH * SHANK), -0.92, 1));
    const bend = Math.atan2(SHANK * Math.sin(k), THIGH + SHANK * Math.cos(k));
    let best = yaw, score = Infinity;
    for (let j = 0; j <= 12; j++) {
      const trial = clamp(yaw + (j & 1 ? 1 : -1) * Math.ceil(j / 2) * 0.1, -1.05, 1.05);
      const s = Math.sin(trial), c = Math.cos(trial);
      const a = Math.atan2(c * x - s * z, Math.max(1e-4, -y));
      const h = Math.asin(clamp(s * x + c * z, -1, 1)) + bend;
      const side = Math.sin(a) * Math.cos(h), ahead = Math.sin(h);
      const room = gap + THIGH * (u * (c * side + s * ahead) - v * Math.cos(a) * Math.cos(h) + w * (c * ahead - s * side));
      const cost = Math.max(0, 0.07 * this.s - room) + 0.012 * Math.abs(trial - yaw) + 0.007 * Math.abs(trial - previous);
      if (cost < score) { score = cost; best = trial; }
      if (!j && room >= 0.07 * this.s) break;
    }
    return best;
  }

  // On a bank, the road at the door may be well below the cab.
  // Shift weight down through the loaded hip before the planted
  // knee reaches full extension. The foot on the step is still free.
  doorSupport(f, o) {
    const s = this.s;
    let lower = 0;
    for (let i = 0; i < 2; i++) {
      const w = this.contacts[i * 5 + 4];
      if (w <= 0) continue;
      const side = i ? -HIP_X : HIP_X;
      const x = f[o + 9] + side * f[o] - HIP_H * f[o + 3] - this.X[i];
      const z = f[o + 11] + side * f[o + 2] - HIP_H * f[o + 5] - this.Z[i];
      const y = f[o + 10] + side * f[o + 1] - HIP_H * f[o + 4] - this.Y[i];
      const reach = Math.sqrt(Math.max(0, (LONGEST * s) ** 2 - x * x - z * z));
      const gap = y - reach - (ANKLE + this.C[i] + .012) * s;
      lower = Math.max(lower, smooth(0, .94, w) * gap);
    }
    this.doorDrop = Math.min(.19, lower / s);
    f[o + 10] -= this.doorDrop * s;
  }

  /**
   * Both legs from the pelvis as it is drawn (columns x, y, z and the place, at `o` in `f`) to the feet. For each side: turned out, spread,
   * hip, knee, foot against the shin, foot tilted. `P` with its indices: the angles of the pose, for those who sit or lie.
   */
  // Extra clearance and toe angle apply only to a standing spectator's jump.
  legs(f, o, P, HL, KL, HR, KR, HA, air = 0, toe = 0) {
    // no leg jumps, whatever it was told; only after a cut it may be somewhere else at once
    const was = this.was, keep = !this.cut && this.dt > 0 && this.dt < 0.25 && Math.hypot(f[o + 9] - was[12], f[o + 11] - was[13]) < 0.4 + 8 * this.dt; was.set(this.leg.subarray(0, 12)); was[12] = f[o + 9]; was[13] = f[o + 11]; this.cut = false;
    const out = this.leg, blend = out[12] = this.blend * this.blend * (3 - 2 * this.blend), s = this.s;
    for (let i = 0; i < 2; i++) {
      const g = i ? -1 : 1, q = i * 6;
      let ph = P[i ? HR : HL], pk = P[i ? KR : KL], pa = P[HA];
      const b = this.held ? this.contacts[5 * i + 4] : blend;
      if (this.held && this.doorDrop > 0 && b < 1) {
        // Keep the free boot on its fitted path over the sill. The
        // floor under the cab can be lower than the road on the far
        // side. Reaching down with one leg bends the other.
        const d = this.doorDrop / s;
        const down = THIGH * Math.cos(ph) + SHANK * Math.cos(ph - pk);
        const dx = Math.sin(pa) * down + g * d * f[o + 1];
        const dy = Math.cos(pa) * down - d * f[o + 4];
        const dz = THIGH * Math.sin(ph) + SHANK * Math.sin(ph - pk) + d * f[o + 7];
        if (dy > .012) {
          const sq = dx * dx + dy * dy + dz * dz;
          const k = Math.acos(clamp((sq - THIGH * THIGH - SHANK * SHANK) / (2 * THIGH * SHANK), -.92, 1));
          // At a folded, almost horizontal hip there is no unique
          // sideways bend. Fade back to its authored value.
          const room = smooth(.012, .055, dy);
          const hip = Math.atan2(dz, Math.hypot(dx, dy)) + Math.atan2(SHANK * Math.sin(k), THIGH + SHANK * Math.cos(k));
          pa = mix(pa, clamp(Math.atan2(dx, dy), -.4, .85), room);
          pk = mix(pk, k, room);
          ph = mix(ph, clamp(hip, -.75, 2.45), room);
        }
      }
      if (b <= 0) { out[31 + i] = 0; out[q] = 0; out[q + 1] = pa; out[q + 2] = ph; out[q + 3] = pk; out[q + 4] = 0; out[q + 5] = 0; continue; }
      const jx = f[o + 9] + f[o] * g * HIP_X - f[o + 3] * HIP_H, jy = f[o + 10] + f[o + 1] * g * HIP_X - f[o + 4] * HIP_H, jz = f[o + 11] + f[o + 2] * g * HIP_X - f[o + 5] * HIP_H;
      const w = this.W[i], sw = Math.sin(w), cw = Math.cos(w), lie = this.LIE[i];
      let lift = toe > 0 ? toe : this.P[i], x = 0, y = 0, z = 0, D = 0, raise = 0;
      const up = this.TILT[i], cu = Math.cos(up), su = Math.sin(up);
      // The instep can still be turning after a late change of target.
      // Finish the roll in the air before lowering the boot into stance.
      const clear = air + Math.max(this.C[i], .032 * smooth(.001, .075, Math.min(lie, 1 - lie)));
      // Choose the support point from the foot anchor. When boarding
      // from an incline, push up over the toe of the last boot on the road.
      let rollForward = this.held && Math.hypot(up, this.SIDE[i]) > .015 || sw * (this.X[i] - jx) + cw * (this.Z[i] - jz) < 0;
      // On a tight pivot, the instep can still face across the route
      // as the hips pass it. Roll the trailing foot over the ball before
      // it rocks back onto its heel and has to reverse the pivot.
      const pivoting = this.walkRoute && Math.abs(this.w) > 2.25;
      if (!rollForward && !this.held && this.going && (pivoting || Math.abs(wrap(w - this.yaw)) > .68) &&
          (this.x - this.X[i]) * this.vx + (this.z - this.Z[i]) * this.vz > (pivoting ? .06 : .10) * this.v * s) rollForward = true;
      // A loaded boot can face farther around a turn than the hip allows.
      // Fit ankle flex using the same thigh direction as the final solve.
      const face = Math.atan2(f[o + 6], f[o + 8]);
      // A signed knee cue selects one leg. Swivel around its hip-to-ankle
      // line before solving flexion, keeping the other boot as the support.
      const pivot = this.openKnee * g > 0 ? this.openKnee : 0;
      let t = clamp(wrap(w - face) + pivot, -0.95, 0.95);
      if (this.walkRoute && g * t < 0) {
        // The support can still point along the previous heading.
        // Let the knee follow the pelvis without turning the boot.
        const inward = Math.max(smooth(.45, 2.35, Math.abs(this.w)), smooth(.08, .58, -g * t));
        t += g * Math.min(-g * t * .96, .66) * inward;
      }
      let ct = Math.cos(t), st = Math.sin(t);
      const fx = st * f[o] + ct * f[o + 6], fy = st * f[o + 1] + ct * f[o + 7], fz = st * f[o + 2] + ct * f[o + 8];
      // At toe-off, lift the heel before snapping the knee straight.
      const easing = this.walkRoute && keep && this.going && rollForward &&
        this.U[i] < 0 && lift > 0 && lift < 1 && lie < .001 && was[q + 3] > .12 + 12 * this.dt;
      const spanLimit = easing
        ? Math.max(LONGEST - .009, Math.sqrt(THIGH * THIGH + SHANK * SHANK + 2 * THIGH * SHANK * Math.cos(was[q + 3] - 12 * this.dt)))
        : LONGEST;
      // As the knee folds at a high sill, let the lower boot roll onto
      // its toe. Measure the step above the tilted road under that boot
      // and ease the heel down as the feet come level in the cab.
      let rollLimit = 1.15;
      if (this.held && !this.liftingBed) {
        const j = 1 - i;
        const road = this.Y[i] + (this.X[j] - this.X[i]) * this.GX[i] + (this.Z[j] - this.Z[i]) * this.GZ[i];
        rollLimit = .8 * smooth(.20, .50, (this.Y[j] - road) / s);
      }
      for (let turn = 0; turn < 8; turn++) {
        rolled(lift); if (lie > 0.001) { at[0] *= 1 - lie; at[1] = mix(at[1], this.LOW[i] || this.HY[i], lie); }
        at[1] += raise;
        const height = at[1];
        const ax = (at[0] * cu - at[1] * su) * s, ay = (at[0] * su + at[1] * cu + clear) * s;
        x = this.X[i] + sw * ax - jx; y = this.Y[i] + ay - jy; z = this.Z[i] + cw * ax - jz;
        D = Math.sqrt(x * x + y * y + z * z) / s;
        if (rollLimit > 0 && turn < 7 && D > 0 && (D <= LONGEST || lie > .001)) {
          // In a squat facing uphill, the shin can reach the ankle long before
          // the boot can flex enough to lie flat. Roll over the ball or toe,
          // then solve again at the new ankle position, without moving the hips.
          const angle = Math.asin(clamp((fx * x + fy * y + fz * z) / (D * s * s), -1, 1));
          const d = Math.min(D, LONGEST);
          const shin = angle - Math.acos(clamp((d * d + SHANK * SHANK - THIGH * THIGH) / (2 * d * SHANK), -1, 1));
          const need = ANKLE_MIN - (lift - up + shin);
          let adjust = false;
          // Going to or from one knee, the toe describes a much larger
          // arc than either endpoint. Fit the ankle above the lowest part
          // of the turning sole, keeping the original swing clearance.
          if (lie > .001) {
            const ankle = mix(clamp(lift - up + shin, ANKLE_MIN, 1), .95, lie);
            rolled(ankle - shin + up);
            const extra = Math.max(0, raise + at[1] - height);
            if (Math.abs(extra - raise) > .0005) { raise = mix(raise, extra, .8); adjust = true; }
          }
          if (need > .0001 && lift < rollLimit && lie < .999) {
            // Once flex requires the heel to rise, do not switch back
            // to the heel pivot on the next reach iteration.
            lift = Math.min(rollLimit, lift + 0.8 * need);
            rollForward = true; adjust = true;
          }
          if (adjust) continue;
        }
        if (turn === 7 || D <= spanLimit + 0.0005 || lie > 0.5 || this.U[i] >= 0 || lift >= 1.15) break;
        // out of reach: the heel comes up before the foot leaves its place, or the toes where the foot is ahead
        if (rollForward) lift = Math.min(1.15, Math.max(lift, 0) + (D - spanLimit) * 7 + 0.004);
        else { if (lift <= -0.5) break; lift = Math.max(-0.5, Math.min(lift, 0) - (D - LONGEST) * 9 - 0.004); }
      }
      if (!this.held && this.leans && this.U[i] >= 0 && D < LONGEST - 0.003) { // through the air the leg swings back, straight: a knee that is raised would go into what he leans over
        const a = Math.sin(this.yaw), c = Math.cos(this.yaw), h = -(x * a + z * c), e = Math.min(0.16 * s, Math.sqrt(h * h + (LONGEST * LONGEST - D * D) * s * s) - h) * smooth(0, 0.18, this.U[i]) * (1 - smooth(0.80, 1, this.U[i]));
        x -= a * e; z -= c * e; D = Math.sqrt(x * x + y * y + z * z) / s;
      }
      // An airborne leg should start folding while it is still
      // trailing behind the hip. A hard reach limit leaves the knee
      // straight until the target comes back inside the arc, then
      // bends it in one frame. Taper the reach only off the ground.
      if (this.U[i] > 0 && !this.held && !this.flight && !this.leans && this.shuffle[i] !== TIGHT_STEP && lie < .001) {
        const u = this.U[i], margin = LONGEST - D;
        let flex;
        if (this.shuffle[i] === FINAL_STEP) {
          // Near full extension a few millimetres of toe lift can
          // unlock a straight knee in a single frame.
          flex = .009 * smooth(0, .16, u) * (1 - smooth(.24, .46, u));
        } else if (this.walkRoute) {
          // As the sole comes down, release the artificial bend.
          // A runner can keep the knee folded later into the swing.
          const running = smooth(.32, .70, this.run);
          const pivot = smooth(.08, 1.25, Math.abs(this.w));
          const room = u > .5 ? mix(1, smooth(0, .046, this.C[i]), pivot * (1 - running)) : 1;
          flex = mix(.115, .142, this.run) * smooth(0, .23, u) * smooth(0, mix(.32, .23, running), 1 - u) * room;
        } else flex = (.024 + .052 * this.run) * smooth(0, .17, Math.min(u, 1 - u));
        D = LONGEST - .5 * (margin + Math.sqrt(margin * margin + flex * flex));
      }
      if (D > LONGEST) { if (this.U[i] < 0 && D > LONGEST + 0.012) this.miss++; D = LONGEST; }
      if (!(toe > 0) && this.U[i] < 0 && lift !== this.P[i]) this.P[i] = lift;
      // into the frame of the pelvis
      const dx = (f[o] * x + f[o + 1] * y + f[o + 2] * z), dy = (f[o + 3] * x + f[o + 4] * y + f[o + 5] * z), dz = (f[o + 6] * x + f[o + 7] * y + f[o + 8] * z), l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      if (this.sill !== null && !this.held && b > 0.95) {
        const gap = jx * this.sillX + jz * this.sillZ - this.sill;
        if (gap < 0.5 * s) {
          t = this._turnKnee(f, o, gap, t, dx / l, dy / l, dz / l, D, keep ? was[q] : t);
        }
      }
      // Closing a door or turning past the sill changes the preferred
      // knee direction. Limit the swivel before solving for the foot.
      // Limiting the thigh afterwards drags the planted boot sideways.
      if (keep && b > .999) t = clamp(t, was[q] - SWIFT[0] * this.dt, was[q] + SWIFT[0] * this.dt);
      ct = Math.cos(t); st = Math.sin(t);
      const x1 = (ct * dx - st * dz) / l, z1 = (st * dx + ct * dz) / l, y1 = dy / l;
      const k = Math.acos(clamp((D * D - THIGH * THIGH - SHANK * SHANK) / (2 * THIGH * SHANK), -0.92, 1));
      const be = Math.atan2(SHANK * Math.sin(k), THIGH + SHANK * Math.cos(k)), a = Math.atan2(x1, Math.max(1e-4, -y1)), h = Math.asin(clamp(z1, -1, 1)) + be;
      const down = -y1 > 0.05 ? 1 : 0; // a leg that points up is no leg to stand on
      const e = b * down;
      out[q] = t * e; out[q + 1] = mix(pa, a * g, e); out[q + 2] = mix(ph, h, e); out[q + 3] = mix(pk, k, e); out[q + 4] = mix(clamp(lift - up + h - k, ANKLE_MIN, 1.0), 0.95, lie);
      if (this.U[i] < 0) this.NEED[i] = Math.max(0, -0.42 - (lift - up + h - k)); // no ankle bends farther: the heel has to come up
      out[q + 5] = clamp(this.SIDE[i] - a, -0.4, 0.4) * e * (1 - lie);
      // At near extension the knee changes fastest. Limiting only its
      // bend leaves the thigh aiming at an ankle the shin can no longer
      // reach. Keep the leg pointing at the same footprint as it folds.
      if (keep && e > 0.999 && lie < 0.001) {
        // A stair walker has time to fold the knee before the next
        // tread. Do not spend the limit reserved for a running step.
        const swing = this.walkRoute && this.U[i] >= 0;
        const reach = (this.flight ? 13.8 : swing ? mix(13.5, 20, this.run) : SWIFT[3]) * this.dt;
        let knee = clamp(k, was[q + 3] - reach, was[q + 3] + reach);
        if (swing && k > knee) {
          // Leave enough height for the toes as the knee folds.
          const room = this.walkRoute && this.U[i] < .5 ? .020 : .015;
          const free = Math.max(0, this.C[i] - Math.max(room / s, .024 * smooth(.025, .12, this.U[i])) * smooth(0, .085, this.U[i]));
          let span = l / (s * s) + free;
          const need = Math.sqrt(THIGH * THIGH + SHANK * SHANK + 2 * THIGH * SHANK * Math.cos(knee));
          if (need > span && lift > .12 && this.C[i] > .006) {
            rolled(lift);
            const height = at[1];
            lift -= Math.min(.21, lift - .12, (need - span) * 9);
            rolled(lift);
            span += Math.max(0, height - at[1]);
          }
          knee = Math.max(knee, Math.acos(clamp((span * span - THIGH * THIGH - SHANK * SHANK) / (2 * THIGH * SHANK), -.92, 1)));
        }
        if (knee !== k) {
          const length = Math.sqrt(THIGH * THIGH + SHANK * SHANK + 2 * THIGH * SHANK * Math.cos(knee));
          const align = Math.asin(clamp(z1 * D / length, -1, 1)) - (h - be);
          const change = Math.atan2(SHANK * Math.sin(knee), THIGH + SHANK * Math.cos(knee)) - be + align;
          out[q + 2] += change;
          if (swing || this.flight) out[q + 3] = knee;
          out[q + 4] = clamp(lift - up + h + change - knee, ANKLE_MIN, 1.0);
        }
      }
      if (keep) for (let n = 0; n < 5; n++) { const most = SWIFT[n] * this.dt, d = out[q + n] - was[q + n]; if (d > most) out[q + n] = was[q + n] + most; else if (d < -most) out[q + n] = was[q + n] - most; }
      // the sole as it lies on the ground: across, up, ahead
      const tip = (e > 0.999 && lie < 0.001 ? out[q + 2] - out[q + 3] : h - k) - out[q + 4], ch = Math.cos(tip), sh = Math.sin(tip), o3 = this.SIDE[i], cs = Math.cos(o3), ss = Math.sin(o3), m = 13 + i * 9;
      out[31 + i] = e * (1 - lie);
      out[m + 6] = sw * ch; out[m + 7] = sh; out[m + 8] = cw * ch;
      const ux = -sw * sh, uy = ch, uz = -cw * sh, rx = cw, rz = -sw; // up and across before the ground tilts sideways
      out[m] = rx * cs + ux * ss; out[m + 1] = uy * ss; out[m + 2] = rz * cs + uz * ss;
      out[m + 3] = ux * cs - rx * ss; out[m + 4] = uy * cs; out[m + 5] = uz * cs - rz * ss;
    }
  }
}

/** Turn the frame of a foot (columns at `o` in `f`, ankle in place already) so that the sole lies as the gait has it. */
export function settle(f, o, legs, side) {
  const w = legs[31 + side], m = 13 + side * 9;
  if (!(w > 0)) return;
  const s = Math.hypot(f[o + 6], f[o + 7], f[o + 8]) || 1;
  for (let k = 0; k < 9; k++) f[o + k] = f[o + k] * (1 - w) + legs[m + k] * s * w;
  if (w >= 1) return;
  // half way: square again
  let l = s / (Math.hypot(f[o + 6], f[o + 7], f[o + 8]) || 1); for (let k = 6; k < 9; k++) f[o + k] *= l;
  const d = (f[o + 3] * f[o + 6] + f[o + 4] * f[o + 7] + f[o + 5] * f[o + 8]) / (s * s); for (let k = 0; k < 3; k++) f[o + 3 + k] -= d * f[o + 6 + k];
  l = s / (Math.hypot(f[o + 3], f[o + 4], f[o + 5]) || 1); for (let k = 3; k < 6; k++) f[o + k] *= l;
  f[o] = (f[o + 4] * f[o + 8] - f[o + 5] * f[o + 7]) / s; f[o + 1] = (f[o + 5] * f[o + 6] - f[o + 3] * f[o + 8]) / s; f[o + 2] = (f[o + 3] * f[o + 7] - f[o + 4] * f[o + 6]) / s;
}

/** Limits of a body, held softly: up to `soft` a joint does what it is told, beyond that ever less, and never more than `hard`. */
export function within(x, soft, hard) {
  const a = x < 0 ? -x : x;
  if (a <= soft) return x;
  const r = hard - soft, y = soft + r * (1 - Math.exp(-(a - soft) / r));
  return x < 0 ? -y : y;
}
