// What a racing driver does after a crash, and when: from the seat to the medical car.
//
//   const drivers = new DriverScene({ THREE, scene, ambience, layout, track, crowdLife, applyWorldAtmosphere, seed });
//   drivers.prepare();                       // while loading, after the first car has been built
//   drivers.begin(slot, info);               // the car has come to rest
//   drivers.update(dt, ctx, space);          // every frame
//   drivers.state(slot).wants                // "nothing" "marshal" "medic" "extrication" "ride"
//
// The driver leads and the crew follows. Every movement is written as a small script (a generator) that hands out
// orders to a Mover and waits; the same crash with the same seed plays the same scene. Without THREE nothing is drawn.
//
// Anchors, from the published rules and from watching: out of the car within about 7 s in an emergency, wheel back within
// about 5 more; the car is left in neutral, switched off, with the wheel in place; nobody touches car and ground at once.
import { ANKLE, AT, BALL, BONES, DriverFigure, FigureKit, Mover, kit } from "./driver-figure.js";
import { TEAM_LIVERIES, resolveTeamLivery } from "./liveries.js";
import { wayAt } from "./rescue-boarding.js";
import { RADIO, answerFor, replyTo } from "./driver-words.js";
export { RADIO };

const { V, Q, set, copy, sub, addS, turn, qmul, qinv, axisQ, clamp, mix, wrap } = kit;
export const DRIVER_SLOTS = 2;
const G = 9.81, BODY_ID = 900, STRIP_ID = 60;

// ---------------------------------------------------------------- the car, in its own axes: +x left, +y up, +z ahead, metres
/** Middle of the halo's bar on the left side, from the back to the front: z, x, y. */
const HALO = [[-0.386, 0.264, 0.478], [-0.340, 0.268, 0.545], [-0.248, 0.279, 0.632], [-0.092, 0.300, 0.712], [0.085, 0.316, 0.733], [0.345, 0.268, 0.729], [0.562, 0.148, 0.721], [0.650, 0.0, 0.716]];
const BAR = 0.019; // half its height
const POD = [[-0.70, 0.215], [-0.40, 0.278], [-0.20, 0.307], [0, 0.332], [0.20, 0.347], [0.40, 0.350], [0.60, 0.345], [0.75, 0.345]]; // top of the side box, half a metre out
const BARE = [[-0.36, 0.145], [0, 0.235], [0.08, 0.252], [0.50, 0.252]]; // the cooler and the crash bar that stand there once the side box is gone
const NOSE = [[0.60, 0.40], [0.80, 0.385], [1.00, 0.340], [1.30, 0.277], [1.60, 0.189], [2.00, 0.066]];
const SEAT_Y = 0.236, HELMET = V(0, 0.526, -0.144), COLUMN = V(0, 0.341, 0.517), RIDE = 0.30;
/**
* The way out, for leaving to the left; the other side is its mirror. Hips: x, y, z, lean of the hips, bend of the back.
* over: across the halo, the front leg first. Found by a search that keeps the body off the halo, the cockpit and itself.
*/
export const EXIT = {
  grab: [0.144, 0.03], rise: [0, 0.56, -0.02, 0.267, 0.383], feet: [0.08, 0.13], up: [0, 0.88, -0.05, 0.34, 0.23], top: [0.127, 0.387, -0.09], footF: [-0.096, 0.298], footR: [-0.08, 0], turn: [-0.221, 1.035, 0.17, 0.30, 0.69],
  over: { a: [-0.14, 1.108, 0.19, 0.35, 0.645], lead: [0.586, 0.72, 1.275, 0.05, 0.063], b: [0.082, 1.130, 0.166, 0.08, 0.26], tail: [0.61, 0.78, 1.32, 0.03, 0.092], c: [0.478, 1.087, 0.169, 0.24, 0.20], wait: [0.32, 0.70], foot: [0.397, 0.113] },
  wheel: [0.790, 0.42, 0.42, 0.62, 0.70], stand: [0.645, 0.500, 0.172], hold: [0.101], done: [0.62, 0.91, 0.40], bare: { foot: [0.15, -0.05], lead: [0.62, 0.30, 1.43, 0.05, 0.063], b: [0.117, 1.094, 0.136, 0.09, 0.30], c: [0.50, 1.045, 0.044, 0.22, 0.21] },
};
const line = (T, z, k = 1) => {
  let i = 0;
  while (i < T.length - 2 && T[i + 1][0] < z) i++;
  const t = clamp((z - T[i][0]) / (T[i + 1][0] - T[i][0]), 0, 1);
  return mix(T[i][k], T[i + 1][k], t);
};
/** The line out from under a car on its roof: outward, forward, and below the car's own ground plane (the last three: above the road). */
export const CRAWL = [[0, 1.05, 0.26], [0, 0.70, 0.30], [0, 0.40, 0.36], [0.06, 0.20, 0.44], [0.30, 0.06, 0.585], [0.62, 0.02, 0.18], [1.0, 0, 0.135], [3.4, 0, 0.135]];
/** Out of a car on its side: places in the car's axes (x toward the ground), then outward and up in the world. */
export const SIDEWAYS = { a: [0, 0.46, 0.06, 0.15, 0.10], b: [0.10, 0.66, 0.05], bl: [0.05, 1.0], c: [0.155, 0.76, 0.06], cl: [0.10, 0.50], d: [0.155, 0.77, 0.08], dl: [0.15, 0.20], e: [0.150, 0.785, 0.10], el: [0.30], f1: [0.02, 0.62, 0.36, 0, 0], k1: [0.1, 1, 0.6], f2: [0.10, 0.95, 0.30, 0.02, 0], k2: [0.2, 0.8, 1], f3: [0.10, 1.05, 0.14, 0, -0.62] };
export const haloAt = (z) => [line(HALO, z, 1), line(HALO, z, 2)];

// ---------------------------------------------------------------- chance that comes out the same every time
const hash = (...n) => {
  let h = 2166136261;
  for (const v of n) {
    h ^= Math.round(v) | 0;
      h = Math.imul(h, 16777619);
    h ^= h >>> 13;
  }
  return h >>> 0;
};
const chance = (a) => () => {
    a = (a + 0x6D2B79F5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Room to walk in when nobody else keeps the book: the circuit's own solids and the car. */
class OwnSpace {
  constructor(hit) {
    this.hit = hit;
    this.cars = [];
    this.men = [V(NaN), V(NaN), V(NaN), V(NaN)];
  }
  body(id, x, z, r = 0.3) {
    const m = this.men[id - BODY_ID];
    if (m) {
      m[0] = x;
      m[1] = r;
      m[2] = z;
    }
  }
  drop(id) {
    const m = this.men[id - BODY_ID];
    if (m) m[0] = NaN;
  }
  clear(x, z, r = 0.3, me = 0) {
    if (this.hit(x, z, r)) return false;
    if (me) for (let i = 0; i < this.men.length; i++) if (i !== me - BODY_ID && Math.hypot(this.men[i][0] - x, this.men[i][2] - z) < r + this.men[i][1]) return false;
    for (const c of this.cars) {
      if (!c) continue;
      const dx = x - c.x, dz = z - c.z, a = dx * c.c - dz * c.s, b = dx * c.s + dz * c.c;
      if (Math.abs(a) < c.w + r && Math.abs(b) < c.l + r) return false;
    }
    return true;
  }
  _free(x0, z0, x1, z1, r) {
    const n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 0.2);
    for (let k = 1; k <= n; k++) if (!this.clear(mix(x0, x1, k / n), mix(z0, z1, k / n), r)) return false;
    return true;
  }
  path(x0, z0, x1, z1, r, ignore, out) {
    const put = (i, x, z) => {
      out[i * 2] = x;
      out[i * 2 + 1] = z;
    };
    if (this._free(x0, z0, x1, z1, r)) {
      put(0, x1, z1);
      return 1;
    }
    let best = Infinity, n = 0; // past one corner or two
    for (const c of this.cars) {
      if (!c) continue;
      const P = [];
      for (const [a, b] of [[1, 1], [1, 0], [1, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1], [0, -1]]) {
        const u = a * (c.w + r + 0.12), v = b * (c.l + r + 0.12);
        P.push([c.x + u * c.c + v * c.s, c.z - u * c.s + v * c.c]);
      }
      for (const p of P) {
        if (!this._free(x0, z0, p[0], p[1], r)) continue;
        const d = Math.hypot(p[0] - x0, p[1] - z0);
        if (this._free(p[0], p[1], x1, z1, r)) {
          const e = d + Math.hypot(p[0] - x1, p[1] - z1);
          if (e < best) {
            best = e;
            n = 2;
            put(0, p[0], p[1]);
            put(1, x1, z1);
          }
        }
        for (const q of P) if (q !== p && this._free(p[0], p[1], q[0], q[1], r) && this._free(q[0], q[1], x1, z1, r)) {
          const e = d + Math.hypot(p[0] - q[0], p[1] - q[1]) + Math.hypot(q[0] - x1, q[1] - z1);
          if (e < best) {
            best = e;
            n = 3;
            put(0, p[0], p[1]);
            put(1, q[0], q[1]);
            put(2, x1, z1);
          }
        }
      }
    }
    return n;
  }
  /** The two drivers pass each other on the right. */
  steer(id, vx, vz, dt, out) {
    out[0] = vx;
    out[1] = vz;
    const me = this.men[id - BODY_ID];
    if (!me) return out;
    for (const m of this.men) {
      if (m === me) continue;
      const dx = m[0] - me[0], dz = m[2] - me[2], d = Math.hypot(dx, dz);
      if (!(d < 1.7) || d < 0.01) continue;
      const ux = dx / d, uz = dz / d, v = out[0] * ux + out[1] * uz;
      if (v <= 0) continue;
      const k = clamp((1.7 - d) / 0.7, 0, 1);
      out[0] -= ux * v * k + uz * v * k;
      out[1] -= uz * v * k - ux * v * k;
    }
    return out;
  }
}

const _v = V(), _w = V(), _u = V(), _q = Q(), _q2 = Q();
const UP = 0, SIDE = 1, ROOF = 2;
const FAR_ENOUGH = 10.5; // metres from the wreck to a place in the open where somebody may wait
/** What he does when only the level of his injuries is known. */
/** How glad people are who see him climb out by himself: nothing at all, or only the breath knocked out of him. For everything else they clap. */
export const UNHURT = Object.freeze({ ok: 1, winded: 0.85 });
const BY_LEVEL = { unhurt: "ok", bruised: "winded", hurt: "dizzy", serious: "hurt", critical: "unconscious", dead: "dead" };
const HEAT = 5.4;        // metres from a car that has burned
/**
 * People do not finish one movement and then begin the next: while a hand still settles, the hips are on their way. The scripts below say how long
 * each movement takes; the next one begins when the last sixth of it is left, where next to nothing of the way is (2 % of it).
 */
const flowing = (w) => (w > 0.15 ? w - Math.min(0.18, 0.16 * w) : w);
/** Lets a second script run beside the first, on its own clock. */
const beside = (T, dt) => {
  T.wait -= dt;
  for (let g = 0; g < 20 && T.it && T.wait <= 1e-9; g++) {
    const n = T.it.next();
    if (n.done) T.it = null; else if (n.value > 0) T.wait += n.value; else {
      T.wait = 0;
      break;
    }
  }
};

// As the palm rolls over, the lower finger already holds the seam
// below the rest of the grip. Follow the pads as the hand turns.
function palmDrop(index, middle, thumb) {
  const curl = index[1] - middle[1], tilt = index[1] - thumb[1];
  return kit.reach((tilt + 0.015) / 0.02) * kit.reach((curl + 0.033) / 0.06);
}

// A walker can ask for less than the rig's 20 mm/s rest threshold
// on the first update of a high-refresh display. Seed only the
// missing part of that first push. Stopping still uses the normal
// deceleration, including a zero request from the path planner.
function stepDriver(m, dt, v, yaw) {
  const vx = v[0], vz = v[1];
  if (!m.speed && dt * 2.8 <= 0.0201) {
    const speed = Math.hypot(vx, vz);
    if (speed > 0.02) {
      const start = (0.0201 - dt * Math.min(2.8, 4.5 * speed)) / speed;
      m.vx = vx * start;
      m.vz = vz * start;
    }
  }
  m.walk(dt, vx, vz, yaw);
}

function settleBoot(b, g, i, ground, weight, rise = g.pitch) {
  // Match the uphill and downhill grade with the ankle. Leave
  // the gait target and the knee solve alone.
  const u = g.u;
  const early = 1 - kit.reach(u / 0.25), late = kit.reach((u - 0.72) / 0.28);
  if (early + late === 0) return;
  const foot = i ? BONES.footR : BONES.footL, toe = i ? BONES.toeR : BONES.toeL;
  const sx = Math.sin(g.yaw), sz = Math.cos(g.yaw);
  // A planted boot keeps its slope until the foot moves.
  if (g.x !== g.soleX || g.z !== g.soleZ || g.yaw !== g.soleYaw) {
    g.soleX = g.x;
    g.soleZ = g.z;
    g.soleYaw = g.yaw;
    const rise = ground(g.x + 0.18 * sx, g.z + 0.18 * sz) - ground(g.x - 0.06 * sx, g.z - 0.06 * sz);
    g.grade = clamp(Math.atan(rise / 0.24), -0.24, 0.24);
    const side = ground(g.x + 0.05 * sz, g.z - 0.05 * sx) - ground(g.x - 0.05 * sz, g.z + 0.05 * sx);
    g.bank = clamp(Math.atan(side / 0.10), -0.19, 0.19);
  }
  const { bank } = g;
  // As the heel rises uphill the ankle moves towards the ball.
  // A smaller lever needs more flex to keep the toe on the slope.
  const grade = Math.min(0.32, g.grade + Math.max(g.grade, 0) * clamp(rise * 1.9, 0, 1.1));
  const angle = Math.hypot(grade, bank);
  if (angle > 0.001) {
    axisQ(_q, (sx * bank - sz * grade) / angle, 0, (sz * bank + sx * grade) / angle, angle * (early + late) * weight);
    const ankle = b.pos[foot], joint = b.pos[toe];
    sub(_v, joint, ankle);
    turn(_v, _q, _v);
    addS(joint, ankle, _v, 1);
    qmul(b.rot[foot], _q, b.rot[foot]);
    qmul(b.rot[toe], _q, b.rot[toe]);
  }
  // Uncurl over the first quarter-stride. At the start of the
  // swing the ball still bears weight and the toe cannot drop.
  if (early > 0 && g.pitch > 0) {
    axisQ(_q, 1, 0, 0, -0.6 * g.pitch * early * weight);
    qmul(b.rot[toe], b.rot[toe], _q);
  }
}

/** One driver from the moment the car stands still. */
class Actor {
  constructor(owner, slot) {
    this.o = owner;
    this.slot = slot;
    this.m = new Mover();
    this.fig = null;
    this.on = false;
    this.pos = V();
    this.quat = Q();
    this.points = new Float64Array(128);
    this.vel = [0, 0];
    this.goal = { x: 0, z: 0 };
    this.st = { phase: "none", out: false, clearOfCar: false, done: false, condition: "ok", x: 0, z: 0, yaw: 0, wants: "nothing", side: 1, seated: true };
    this.touch = { car: false, ground: false };
    this.log = [];
    this.radioT = { it: null, wait: 0 };
    this.idleT = { it: null, wait: 0 };
    this.thumbT = { it: null, wait: 0 };
    this.hands = "wheel"; // where his hands are, for the arms he drives with: see lend()
    this.thumb0 = this.lent = false;
  }

  // ---- beginning and end
  begin(info) {
    const o = this.o, m = this.m, p = info.pos ?? { x: 0, y: RIDE, z: 0 }, q = info.quat ?? { x: 0, y: 0, z: 0, w: 1 };
    this.info = { ...info };
    this.alone = !!info.alone;
    this.on = true;
    this.time = 0;
    this.dt = 1 / 60;
    set(this.pos, p.x, p.y, p.z);
    this.quat[0] = q.x;
    this.quat[1] = q.y;
    this.quat[2] = q.z;
    this.quat[3] = q.w;
    this.seed = hash(o.seed, info.carIndex ?? 0, (info.severity ?? 0.5) * 100, p.x * 4, p.z * 4, info.seed ?? 0);
    const r = this.r = chance(this.seed), on = this.knocked && !info.knock;
    this.knocked = !!info.knock; // on: already in the picture since the blow
    this.model = info.model ?? (on ? this.model : o.findCar(this.pos));
    this.team = resolveTeamLivery(info.team ?? this.model?.userData?.teamLivery ?? "") ?? TEAM_LIVERIES[0];
    if (!on) m.reset(this.seed % 997);
    m.ground = o.ground;
    for (const g of m.gait) g.soleX = NaN;
    this._car();
    turn(_v, this.quat, set(_v, 0, 1, 0));
    this.upY = _v[1];
    this.lie = _v[1] > 0.45 ? UP : _v[1] < -0.35 ? ROOF : SIDE;
    m.body.stiff = this.lie !== UP;
    if (!on) this.known = false;
    this._state(info);
    const cond = this.cond;
    this.hard = 0;
    this.pace = (cond === "ok" ? 0.86 : 1.3) + 0.32 * r();
    this.fire = !!info.fire || (on && this.fire);
    if (this.fire) this.pace = Math.min(this.pace, 1); // nobody takes his time now
    else if (this.alone && cond === "ok") this.pace = Math.min(this.pace, 0.72); // nobody comes for him yet: out, and away from the cars
    this.idleT.it = this.thumbT.it = null;
    this.thumb0 = false;
    if (!on) {
      this.talked = this.lastIdle = 0;
      this.warned = this.woken = this.hurry = false;
      this.rt = chance(this.seed ^ 0x2f6b1d);
      this.radioT.it = info.knock ? null : this._talk(0.25);
      this.radioT.wait = 0;
    } else if (!this.radioT.it && !this.talked) this.radioT.it = this._talk(0.1); // a conversation goes on through the change from one script to the next
    this.ownWheel = null;
    this.freed = false;
    this.ride = null;
    this.gesture = 0;
    this.helpers = 0;
    this.other = null;
    Object.assign(this.st, { phase: "seat", out: false, clearOfCar: false, done: false, condition: cond, wants: "nothing", seated: true, safe: false, off: false, noWay: 0 });
    this.log.length = 0;
    this._sides();
    this.st.side = this.side;
    this.spot = null;
    this.crossing = false;
    this.yielding = -1;
    this.scuff = null;
    for (const g of m.gait) g.bankBlend = undefined;
    this.passing = 0;
    this.loosening = this.tucking = false;
    this.stance = this.exchange = 0;
    this.asked = this.crawling = this.way = false;
    this.asks = this.waitsFor = null;
    this.lastHabit = -1;
    this.roomAt = 0;
    this.told = this.quiet = false;
    this.limpNow = false;
    this.sat = this.unhelmed = this.behind = this.sitting = this.leaning = this.wheelLoose = this.wheelBack = this.waved = false;
    this.wall = this.heads = null;
    this.seen = 0;
    this.onGround = false;
    if (!on) this._seat();
    this.it = info.knock ? this._knocked() : this._script();
    this.wait = 0;
    if (o.kit && !on) {
      this.fig ??= o.figures[this.slot];
      this.fig.dress(this.team, info.portrait == null ? this.seed % 1013 : 27);
      if (info.portrait != null) this.fig.setPortrait(info.portrait);
      this._swap(true);
      this.draw(o._inside(this));
    }
  }
  /** What the crash did to him. What was known before stays, unless somebody knows better. */
  _state(info) {
    const c = info.condition;
    if (info.severity !== undefined || !this.known) this.sev = clamp(info.severity ?? 0.5, 0, 1);
    if (this.known && !c) return;
    let cond = typeof c === "string" ? c : c?.name;
    cond ||= BY_LEVEL[c?.level] ?? "ok"; // how he is says the injury model alone; without a word from it he is well
    this.cond = cond;
    const X = typeof c === "object" && c ? c : NOTHING;
    this.awake = X.awake ?? !(cond === "unconscious" || cond === "dead");
    this.canWalk = X.walk ?? !["hurt", "unconscious", "dead", "leg"].includes(cond);
    this.trapped = !!(X.trapped ?? (cond === "trapped" || info.blocked));
    this.badArm = X.arm ?? 0;
    this.badLeg = X.leg ?? (cond === "limp" ? 1 : 0);
    this.known = !info.knock;
    this.st.condition = cond;
  }
  /** News of his own crash while he still sits there and waits. */
  learn(info) {
    this._state(info);
    if (info.fire) this.fire = true;
    if (info.hitBy !== undefined) this.info.hitBy = info.hitBy;
    this.wreck = true;
  }
  /** The same driver, counted at another place. */
  move(slot) {
    const S = this.o.lastSpace;
    S?.drop?.(BODY_ID + this.slot);
    S?.unkeep?.(STRIP_ID + this.slot);
    this.gone();
    this.way = false;
    this.slot = slot;
  }
  /** Nobody steps in front of a moving vehicle: he stops, looks at it and lets it go by. */
  _traffic(v) {
    const m = this.m, c = this.o.traffic(m.x, m.z, v[0], v[1]);
    if (c && !this.waitsFor) m.lookAt(AT.WORLD, c.x, m.y + 1.3, c.z, 6);
    this.waitsFor = c;
    return c !== null;
  }
  /** The way to the car door is free for others again. */
  gone() { this.o.lastSpace?.unkeep?.(STRIP_ID + DRIVER_SLOTS + this.slot); }
  /** `back`: the car has a driver again. Otherwise a seat that he has left stays empty, whoever plays in this place next. */
  end(back = false) {
    if (!this.on) return;
    if (this.st.out && !back) {
      if (this.model) this.o.left.set(this.model, this.ownWheel);
      this.ownWheel = null;
      this.swapped = false;
    } else this._swap(false);
    if (this.fig) {
      this.fig.seat(null);
      if (this.fig.portrait != null) this.fig.setPortrait(null);
      this.fig.mesh.visible = false;
    }
    this.on = this.knocked = false;
    this.it = this.ride = this.radioT.it = this.idleT.it = this.thumbT.it = null;
    this.wreck = this.thumb0 = false;
    this.st.phase = "none";
    this.o.lastSpace?.drop?.(BODY_ID + this.slot);
    this.o.lastSpace?.unkeep?.(STRIP_ID + this.slot);
    this.gone();
    this.way = false;
  }

  /**
   * Through his own eyes one sees the arms and gloves he drives with, not those of the figure, as long as he only sits
   * there after a blow: the car keeps them and is told where the hands are. Returns whether it is so.
   */
  lend(eyes) {
    const U = this.model?.userData, on = !!(eyes && this.knocked && this.swapped && U?.driverRig?.arms);
    if (on !== !!this.lent) {
      this.lent = on;
      U?.setEmptySeatShowcase?.(!on);
      for (const a of U?.driverRig?.arms ?? []) if (a.handPivot) a.handPivot.visible = on;
      if (!on && U) U.seatHands = null;
    }
    if (!on) return false;
    U.seatHands = this.hands;
    U.seatThumb = this.thumb0;
    this.fig.mesh.visible = false;
    const W = this.ownWheel;
    if (W) {
      W.w.visible = true; this.model.userData.wheelTaken = false;
      W.w.position.copy(W.p);
      W.w.quaternion.copy(W.q);
    }
    return true;
  }
  /** Empty the car's seat, or put the driver back into it. */
  _swap(out) {
    const M = this.model, U = M?.userData;
    if (!M || this.swapped === out) return;
    if (this.lent) {
      this.lent = false;
      U.seatHands = null;
      U.seatThumb = false;
    }
    this.swapped = out;
    U?.setEmptySeatShowcase?.(out);
    for (const a of U?.driverRig?.arms ?? []) if (a.handPivot) a.handPivot.visible = !out;
    if (out) {
      const w = M.getObjectByName?.("AR-01 / virtual wheel");
      this.ownWheel = w && w.visible ? { w, p: w.position.clone(), q: w.quaternion.clone() } : null;
    }
    else if (this.ownWheel) {
      this.ownWheel.w.visible = true; M.userData.wheelTaken = false;
      this.ownWheel.w.position.copy(this.ownWheel.p);
      this.ownWheel.w.quaternion.copy(this.ownWheel.q);
      this.ownWheel = null;
    }
  }
  _car() {
    const F = this.m.frames[AT.CAR], M = this.model, w = this.o.pose?.[this.slot], held = this.info.fixed ? null : this.o.held?.(this.slot);
    if (held) { // the crews have turned it over or lifted it: the car is drawn there, but the game moves it only after this
      set(F.p, held.P.x, held.P.y, held.P.z);
      set(F.q, held.Q.x, held.Q.y, held.Q.z); F.q[3] = held.Q.w;
    }
    else if (M?.matrixWorld && !this.info.fixed) {
      const e = M.matrixWorld.elements, x = 1 / Math.hypot(e[0], e[1], e[2]);
      set(F.p, e[12], e[13], e[14]);
      kit.fromAxes(F.q, set(_v, e[0] * x, e[1] * x, e[2] * x), set(_w, e[4] * x, e[5] * x, e[6] * x), set(_u, e[8] * x, e[9] * x, e[10] * x));
    }
    else if (w) {
      copy(F.p, w.p);
      copy(F.q, w.q);
    } else {
      copy(F.p, this.pos);
      copy(F.q, this.quat);
    }
    turn(_v, F.q, set(_v, 0, 0, 1));
    this.carYaw = Math.atan2(_v[0], _v[2]);
  }
  at(x, y, z) {
    this.m.frames[AT.CAR].out(_u, set(_u, x, y, z));
    return _u;
  }

  /** Which side is free to jump off, and is there room at all? */
  _sides() {
    const r = this.r,
      sp = this.o.space(),
      room = (s) => {
      let n = 0;
      for (const [x, z] of [[1.55, 0.14], [1.95, 0.14], [1.6, 0.6], [1.6, -0.35], [2.4, 0.1]]) {
        this.at(s * x, 0, z);
        if (sp.clear(_u[0], _u[2], 0.32, BODY_ID + this.slot)) n += x < 1.6 ? 3 : 1;
      }
      return n;
    };
    const a = room(1), b = room(-1);
    let s = a === b ? (r() < 0.5 ? 1 : -1) : a > b ? 1 : -1;
    if (a > 5 && b > 5) {
      const T = this.o.where(this.pos[0], this.pos[2]);
      this.at(1, 0, 0);
      const left = (_u[0] - this.pos[0]) * T.ox + (_u[2] - this.pos[2]) * T.oz;
      if (Math.abs(left) > 0.35) s = left > 0 ? 1 : -1;
    } // away from the traffic
    if (this._torn(s) && !this._torn(-s) && (s > 0 ? b : a) > 5) s = -s; // he steps out where there is something to stand on
    if (this.lie === ROOF && this._lane(-s).reach > this._lane(s).reach + 0.25) s = -s; // on his belly he needs more room than on his feet
    this.side = s;
    this.shut = Math.max(a, b) < 4;
    this.bare = this.lie === UP && this._torn(s);
  }
  /** Out from under the car on this side: how far there is room to crawl and to get up, and which way he has to bend for it. */
  _lane(s) {
    const sp = this.o.space(), best = { reach: -1, turn: 0, cos: 1, sin: 0 };
    for (const turn of [0, 0.45, -0.45, 0.85, -0.85, 1.2, -1.2]) {
      const c = Math.cos(turn), n = Math.sin(turn);
      let reach = 0;
      for (let d = 0.4; d < 2.01; d += 0.2) {
        this.at(s * (1.0 + d * c), 0, d * n);
        if (!sp.clear(_u[0], _u[2], 0.30, BODY_ID + this.slot)) break;
        reach = d;
      }
      if (reach > best.reach + 0.15) Object.assign(best, { reach, turn, cos: c, sin: n });
    }
    return best;
  }
  /** Has the crash torn the side box off on this side? */
  _torn(s) {
    let f = this.info.partFlags | 0;
    for (const w of this.o.space().wrecks ?? []) if (w.on && Math.hypot(w.x - this.pos[0], w.z - this.pos[2]) < 1) f |= w.flags;
    return (f & (s > 0 ? 16 : 32)) !== 0;
  }

  // ---- the script
  *_script() {
    const o = this;
    if (!o.awake) {
      yield* o.asleep();
      return;
    }
    if (o.fire && !o.trapped && o.lie === UP && o.canWalk) {
      yield* o.wakeFast();
      yield* o.leave(true);
      yield* o.flee();
      yield* o.after();
      return;
    }
    yield* o.wakeUp();
    yield* o.radio();
    if (o.lie === ROOF) {
      yield* o.hang();
      yield* o.crawl();
      yield* o.after();
      return;
    }
    if (o.trapped || !o.canWalk) {
      yield* o.stay();
      while (!o.canWalk) { // whoever has come for him takes over from here; until then he is a man who waits, not a figure
        yield* o._idle();
        yield 0.6 + 1.2 * o.r();
      }
    }
    if (o.lie === SIDE) {
      yield* o.sideways();
      yield* o.after();
      return;
    }
    yield* o.mood();
    yield* o.leave(false);
    yield* o.after();
  }
  mark(step) {
    if (this.quiet) return;
    this.st.phase = step;
    this.log.push({ t: +this.time.toFixed(2), step });
  }
  s(t) { return t * this.pace * (this.hurry ? 0.5 : 1) * (0.9 + 0.2 * this.r()); }
  pick(...a) { return a[Math.floor(this.r() * a.length)]; }
  *until(fn, max = 30) {
    let t = 0;
    while (!fn() && t < max) {
      yield 0;
      t += this.dt;
    }
    return t < max;
  }

  update(dt) {
    if (!this.on) return;
    this.dt = dt;
    this.time += dt;
    this._car();
    if (this.ride && this._ride()) return;
    if (this.radioT.it) beside(this.radioT, dt);
    if (this.thumbT.it) beside(this.thumbT, dt); // the thumb on a button, beside whatever else he does
    if (!this.fire && !this.st.out && this.o.burning(this)) this._alight();
    const m = this.m;
    this.wait -= dt;
    let guard = 0;
    while (this.it && this.wait <= 1e-9 && guard++ < 60) {
      const n = this.it.next();
      if (n.done) {
        this.it = null;
        break;
      }
      if (!(n.value > 0)) {
        this.wait = 0;
        break;
      }
      this.wait += this.known ? flowing(n.value) : n.value; // (while the car still slides the blows come when they come)
    }
    if (!this.on) return; // he has just gone back to being the usual driver
    if (m.hipsAuto) {
      const sp = this.o.space(), v = this.vel, go = this.st.out && !this.behind ? this.o.aside(m.x, m.z) : null;
      if (go) { // it comes straight at him, whatever he is doing
        m.lookAt(AT.WORLD, go.v.x, m.y + 1.3, go.v.z, 8);
        sp.steer(BODY_ID + this.slot, go.x, go.z, dt, this.o.out2);
        stepDriver(m, dt, this.o.out2, this.face ?? m.yaw);
      } else if ((v[0] || v[1]) && !this._traffic(v)) {
        sp.steer(BODY_ID + this.slot, v[0], v[1], dt, this.o.out2);
        if (this.crossing && !m.limp) this.brakeForFeet(this.o.out2);
        stepDriver(m, dt, this.o.out2, this.face ?? Math.atan2(v[0], v[1]));
      } else m.walk(dt, 0, 0, this.face ?? m.yaw);
    }
    if (this.crossing && m.hipsAuto && !m.limp) this.giveRoom(dt);
    if (this.loosening) this.drawBack();
    m.update(dt);
    if (m.props.gloveR.hang || m.props.gloveL.hang) this.glovePose();
    if (this.st.clearOfCar) {
      for (let i = 0; i < 2; ++i) {
        const g = m.gait[i], foot = m.feet[i], automatic = m.hipsAuto && foot.auto;
        // The leg solver hands a flat ankle to manual poses. A boot
        // still on its mark keeps the bank through that handoff.
        // Ease out as it lifts and back in on returning to a stride.
        if (g.bankBlend === undefined) {
          if (!automatic) continue;
          g.bankBlend = 1;
        }
        const scuff = i === 1 && this.scuff && this.scuff === this.it && !foot.auto && foot.f === AT.WORLD;
        const planted = automatic || scuff || foot.f === AT.WORLD &&
          Math.hypot(foot.wp[0] - g.x, foot.wp[1] - g.y, foot.wp[2] - g.z) < 0.035;
        g.bankBlend = clamp(g.bankBlend + (planted ? dt : -dt) / 0.16, 0, 1);
        // The hand-placed boot normally stays rigid. Here it rolls
        // about the ball just as it does in a walking stride.
        let rise = g.pitch;
        if (scuff) {
          const r = foot.wq;
          const pitch = Math.asin(clamp(2 * (r[0] * r[3] - r[1] * r[2]), 0, 1));
          // A planted toe shortens the lever less than the rigid
          // boot used on a slope. Only part of the grade boost applies.
          rise = pitch * 0.68;
          axisQ(_q, 1, 0, 0, -pitch);
          const toe = m.body.rot[BONES.toeR];
          qmul(toe, toe, _q);
        }
        if (g.bankBlend > 0) settleBoot(m.body, g, i, m.ground, kit.reach(g.bankBlend), rise);
      }
    }
    this._touch();
    const st = this.st, b = m.body;
    st.x = b.pelvis[0];
    st.z = b.pelvis[2];
    st.yaw = m.hipsAuto ? m.yaw : this.carYaw;
    const sp = this.o.space(), id = BODY_ID + this.slot;
    if (st.out) {
      sp.body?.(id, this.spot ? this.spot[0] : st.x, this.spot ? this.spot[1] : st.z, this.spot ? this.spot[2] : 0.3, this.sitting ? "sit" : "stand", st.yaw);
      sp.rank?.(id, 9);
      if (this.way && st.clearOfCar) {
        sp.unkeep?.(STRIP_ID + this.slot);
        this.way = false;
      }
    }
    else if (this.crawling) {
      const c = b.pos[BONES.chest];
      sp.body?.(id, c[0], c[2], 0.4, "lie", Math.atan2(c[0] - st.x, c[2] - st.z));
      sp.rank?.(id, 9);
    }
  }
  // Roll the shoulder away and turn past them. Allow a little
  // longer to unwind after passing than to get out of the way.
  turnShoulders(side) {
    this.passing = side;
    this.m.side.to(-side * 0.22, side ? 0.28 : 0.42);
    this.m.twist.to(-side * 0.37, side ? 0.31 : 0.46);
  }
  // Follow the fingers as the cuff clears, then carry the loose glove.
  glovePose() {
    const m = this.m, b = m.body;
    for (let i = 0; i < 2; ++i) {
      const glove = i ? m.props.gloveR : m.props.gloveL;
      if (!glove.hang || !glove.on) continue;
      const hand = glove.f === AT.HAND_R ? 1 : 0;
      if (glove.f !== AT.HAND_L && glove.f !== AT.HAND_R) continue;
      // The loose shell still overlaps the worn cuff for the first
      // few centimetres. Reveal the freed wrist during that overlap.
      if (this.loosening) m.bare[i] = glove.held < 0.13 ? 0 : 1;
      const index = b.pos[hand ? BONES.index2R : BONES.index2L];
      const thumb = b.pos[hand ? BONES.thumb2R : BONES.thumb2L];
      const middle = b.pos[hand ? BONES.finger2R : BONES.finger2L];
      if (glove.held < 0.24) {
        // The fingertips catch the top. Once the cuff comes loose it
        // swings under the grip while the bare hand slips out.
        const fall = kit.reach((glove.held - 0.015) / 0.178);
        const prev = kit.reach((glove.held - b.dt - 0.015) / 0.178);
        turn(_v, glove.wq, set(_v, 1, 0, 0));
        const lever = Math.hypot(_v[0], _v[2]);
        if (lever > 0.001 && fall > prev) {
          axisQ(_q, -_v[2] / lever, 0, _v[0] / lever, 1.02 * (fall - prev));
          qmul(glove.wq, _q, glove.wq);
        }
      }
      // Pin the tip to the actual hand. The palm requested by the
      // script can differ from the wrist after the arm solve.
      const grip = kit.reach((glove.held - 0.037) / 0.13);
      // Roll the first glove between the two pinches while the
      // newly freed hand closes over it. Its tip changes hands.
      const slide = i && hand ? kit.reach((glove.held - this.exchange) / 0.18) : 1;
      // Hold the seam just below the finger pads. The position of the
      // hand bone is inside the glove and would bury the fabric.
      const lifted = 1 - kit.reach((glove.held - 0.28) / 0.22);
      const opening = palmDrop(index, middle, thumb);
      const folded = slide === 1 ? opening : mix(palmDrop(
        b.pos[BONES.index2L], b.pos[BONES.finger2L], b.pos[BONES.thumb2L]
      ), opening, slide);
      // The first glove sits deeper when the second joins it.
      const slack = 1 - (1 - lifted) * (i ? 0.78 : 0.57) * folded;
      const pinch = 0.33 + 0.06 * lifted - 0.16 * (1 - slack);
      const support = slack * (1 - 2.2 * slide * (1 - slide));
      turn(_v, glove.wq, set(_v, 0.012 + 0.003 * lifted, 0, 0));
      for (let j = 0; j < 3; ++j) {
        const finger = mix(index[j], middle[j], i && hand ? 0.56 : 0.12);
        const at = mix(finger, thumb[j], pinch);
        const from = slide === 1 ? at : mix(
          mix(b.pos[BONES.index2L][j], b.pos[BONES.finger2L][j], 0.12), b.pos[BONES.thumb2L][j], pinch
        );
        const p = mix(from, at, slide) - support * ((j === 1 ? 0.014 + 0.001 * lifted : 0) + _v[j]);
        glove.wp[j] += (p - glove.wp[j]) * grip;
      }
    }
  }
  // A passer may come close enough for an outstretched hand to
  // brush a sleeve. Both hands follow the chest during this task.
  drawBack() {
    const m = this.m, other = this.o.close(this, this.tucking ? 1.37 : 1.11);
    const near = !!(other && other.st.clearOfCar && other.m.speed > 0.25 &&
      Math.cos(m.yaw) * (other.m.z - m.z) + Math.sin(m.yaw) * (other.m.x - m.x) > 0.18);
    if (near !== this.tucking) {
      this.tucking = near;
      m.lean.to(near ? -0.17 : this.stance, near ? 0.25 : 0.48);
    }
  }
  // The route allows for two stationary bodies. A walking driver
  // also needs the distance to shed his speed before the last step.
  brakeForFeet(v) {
    const m = this.m, speed = Math.hypot(v[0], v[1]);
    if (speed < 0.02) return;
    const hx = v[0] / speed, hz = v[1] / speed;
    // In addition to the two body radii leave a boot's width.
    const room = 0.70, deceleration = 2.5;
    const sx = Math.sin(m.yaw), sz = Math.cos(m.yaw);
    let cap = speed;
    for (const b of this.o.people()) {
      if (!b?.on || !b.still || b.id === BODY_ID + this.slot) continue;
      const dx = b.x - m.x, dz = b.z - m.z;
      const ahead = dx * hx + dz * hz, side = Math.abs(dx * hz - dz * hx);
      if (ahead <= 0 || ahead > 1.4 || side > 0.30) continue;
      // A broad working pose already has a larger exclusion area.
      // Leave the route planner free to move sideways past it.
      if (b.f > 0.35 || b.w > 0.35) continue;
      // Brake for a closing stride, then stay back while the same
      // person is in front. Starting from rest needs no extra margin.
      if (m.speed < 0.95 && this.yielding !== b.id) continue;
      if (dx * sx + dz * sz < 0.75 * ahead) continue;
      const left = Math.max(0, ahead - Math.sqrt(room * room - side * side));
      // Limit the final fraction of a step as well as the braking distance.
      const limit = Math.min(Math.sqrt(2 * deceleration * left), 3.2 * left);
      if (limit < cap) {
        cap = limit;
        this.yielding = b.id;
      }
    }
    if (cap < speed) {
      v[0] = hx * cap;
      v[1] = hz * cap;
    }
  }
  giveRoom(dt) {
    const m = this.m, hx = Math.sin(m.yaw), hz = Math.cos(m.yaw);
    let pass = 0, nearest = 1.3, stop = null, space = 0.85;
    let waiting = false;
    for (const b of this.o.people()) {
      if (!b?.on || !b.still || b.id === BODY_ID + this.slot) continue;
      const dx = b.x - m.x, dz = b.z - m.z, d = Math.hypot(dx, dz);
      const x = dx * hz - dz * hx, z = dx * hx + dz * hz;
      if (b.id === this.yielding && z > 0 && d < 1.5 && Math.abs(x) < 0.5) waiting = true;
      if (d > 1.3) continue;
      if (d < nearest && m.speed > 0.7 && z > -0.3 && Math.abs(x) > 0.30 && Math.abs(x) < 0.82) {
        pass = Math.sign(x);
        nearest = d;
      }
      if (z > 0 && d < space && m.speed < 1) {
        stop = b;
        space = d;
      }
    }
    if (!waiting) this.yielding = -1;
    if (stop) {
      // The planted sole stays put. Only draw back the next landing,
      // easing the change out before the heel meets the ground.
      for (const g of m.gait) {
        if (g.u <= 0 || g.u >= 0.88) continue;
        const ahead = (g.tx - m.x) * hx + (g.tz - m.z) * hz;
        const over = Math.min(ahead, 0.49 - Math.hypot(g.tx - stop.x, g.tz - stop.z));
        if (over <= 0) continue;
        const pull = Math.min(1.12 * dt, over * (1 - Math.exp(-dt * 32))) * Math.min(1, (0.88 - g.u) / 0.12);
        g.tx -= pull * hx;
        g.tz -= pull * hz;
      }
    }
    if (pass !== this.passing) this.turnShoulders(pass);
  }
  /** What the body rests on: it must never be the car and the ground at once. */
  _touch() {
    const t = this.touch, m = this.m;
    t.car = this.st.seated;
    t.ground = false;
    for (let i = 0; i < 2; i++) {
      const e = m.feet[i];
      if (e.auto) {
        if (m.gait[i].u >= 1) t.ground = true;
      } else if (e.f === AT.CAR && e.done) t.car = true; else if (e.f === AT.WORLD && e.done && this.onGround) t.ground = true;
    }
  }
  draw(hide = false) {
    if (!this.fig || !this.on) return;
    this.fig.pose(this.m, hide, !!this.ownWheel);
    this.fig.seat(!this.st.out && this.model?.matrixWorld ? this.model : null);
    const held = this.fig.car && !this.info.fixed ? this.o.held?.(this.slot) : null;
    if (held) this.fig.back.compose(held.P, held.Q, this.model.scale).invert(); // he was posed in the car as the crews hold it, and it is drawn there
    this.fig.mesh.visible = true;
    const W = this.ownWheel, w = this.m.props.wheel;
    // This mesh replaces the figure's wheel. It also leaves the shot
    // when a marshal walks it away from the car.
    if (W) { W.w.visible = w.on; if (this.model) this.model.userData.wheelTaken = !w.on; } // the car itself shows its wheel in every frame
    if (W && w.on) {
      const F = this.m.frames[AT.CAR];
      F.into(_v, w.wp);
      qmul(_q, qinv(_q2, F.q), w.wq);
      W.w.position.set(_v[0], _v[1], _v[2]);
      W.w.quaternion.set(_q[0], _q[1], _q[2], _q[3]);
    }
  }
  say(kind, who = "driver") { this.o.say(this, who, kind); }

  // ---- in the seat
  grips(d, only = 2) {
    const m = this.m, g = this.ownWheel ? 0.137 : 0.152;
    this.hands = only === 0 ? "radio" : "wheel";
    for (let i = 0; i < 2; i++) if (only === 2 || only === i) {
      const s = i ? -1 : 1;
      m.hand(i, AT.WHEEL, [s * g, -0.004, -0.008], [-s * 0.15, 0.25, 1], [-s, 0, 0.05], d, { grip: "bar", pole: [s * 0.15, -1, -0.15] });
    }
  }
  lap(d, i = 2) {
    const m = this.m;
    if (i !== 1) this.hands = "lap";
    for (let k = 0; k < 2; k++) if (i === 2 || i === k) {
      const s = k ? -1 : 1;
      m.hand(k, AT.CAR, [s * 0.10, 0.330, 0.270], [-s * 0.25, -0.12, 1], [0, -1, 0], d, { grip: "soft", pole: [s * 0.10, -1, -0.1], arc: [0, 0.05, 0] });
    }
  }
  ahead(fast = 5) { this.m.lookAt(AT.CAR, 0, 0.72, 20, fast); }
  _seat() {
    const m = this.m;
    m.tuck.to(1, 0);
    m.anchor.to(1, 0);
    m.belts.to(1, 0);
    m.air.to(0.5, 0);
    m.show("wheel", AT.CAR, COLUMN, axisQ(_q, 1, 0, 0, 0.32));
    m.show("headrest", AT.CAR, [0, 0.452, -0.180], axisQ(_q, 1, 0, 0, 0));
    m.pelvis(AT.CAR, [0, 0.25, 0.13], 0, -0.95, 0, 0);
    m.bend(0.25, 0, 0, 0);
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      m.foot(i, AT.CAR, [s * 0.085, 0.172, 0.828], 0, 0, { pitch: -0.55, knee: [s * 1.4, 1, 0.4] });
    }
    this.ahead();
    copy(m.frames[AT.CAR].p, m.frames[AT.CAR].p);
    this.grips(0);
    set(m.neckAt, 0, 0.40, -0.13);
    set(m.neckOff, 0, 0, 0);
    for (let k = 0; k < 50; k++) m.update(1 / 60);
    m.frames[AT.CAR].into(_v, m.props.helmet.wp);
    addS(m.neckAt, m.neckAt, sub(_v, HELMET, _v), 1);
    for (let k = 0; k < 8; k++) m.update(1 / 60);
    this.onGround = false;
  }
  *wakeUp() {
    const m = this.m, r = this.r, bad = this.cond !== "ok";
    if (this.woken) { // he has been sitting there for a while: one more look round and he goes
      this.lap(0.5);
      m.eyes.to(1, 0.2);
      m.lookAt(AT.CAR, this.side * 5, 0.5, 3, 5);
      yield this.s(0.7);
      this.ahead(4);
      yield this.s(0.3);
      return;
    }
    m.air.to(0.2, 0.2);
    m.eyes.to(0.2, 0.2);
    m.lookAt(AT.CAR, 0, -0.1, 1.2, 3);
    if (this.handsIn) {
      this.handsIn = false;
      this.lap(1.2);
    }
    yield (bad ? 1.6 : 0.7) + 0.7 * r();
    m.eyes.to(1, 0.3);
    m.air.to(bad ? 1 : 0.75, 1.2);
    m.sLean.v += 0.3;
    yield this.s(0.35);
    this.ahead(4);
    yield this.s(0.55);
    const a = r() < 0.5 ? 1 : -1;
    m.lookAt(AT.CAR, a * 5, 0.5, 3, 4);
    yield this.s(0.8);
    m.lookAt(AT.CAR, -a * 5, 0.5, 3, 4);
    yield this.s(0.75);
    this.ahead(4);
  }
  *wakeFast() {
    const m = this.m;
    this.handsIn = false;
    m.eyes.to(1, 0.15);
    m.air.to(1, 0.4);
    m.lookAt(AT.CAR, this.side * 4, 0.6, -3, 9);
    yield this.woken || this.wreck ? 0.12 : 0.45;
  }
  /** Flames while he is still in the car, or half out of it. */
  _alight() {
    this.fire = true;
    this.pace = Math.min(this.pace, 1);
    if (this.knocked || !this.awake || !this.canWalk || this.trapped || this.lie !== UP) return;
    const L = this.log, last = L.length ? L[L.length - 1].step : "";
    if (L.length && last !== "switch off" && last !== "mood" && last !== "thumb up" && last !== "the blow") this.hurry = true; // on his way already
    else {
      this.it = this._script();
      this.wait = 0;
    }
  }
  /** The pit wall asks, he answers, and what they say next fits the answer. Runs beside the body. `first`: seconds until the question. */
  *_talk(first) {
    const r = this.rt, a = this;
    const quiet = function* (t) { // a pause that ends when it starts to burn
      for (; t > 0; t -= a.dt) {
        if (a.fire && !a.warned) return true;
        yield 0;
      }
      return a.fire && !a.warned;
    };
    let hot = yield* quiet(first);
    if (!hot) {
      this.talked = 1;
      this.say("ask", "pit");
      hot = yield* quiet(0.9);
      for (let t = 0; t < 1.6 && !hot && this.knocked && !this.known; t += this.dt) hot = yield* quiet(this.dt);
      if (!this.awake) {
        for (let k = 0; k < 4 && !hot; k++) {
          hot = yield* quiet(k ? 7 : 4.5);
          if (!hot) this.say("silent", "pit");
        }
      } else if (!hot) hot = yield* quiet(this.cond === "ok" || this.cond === "trapped" ? 0.2 + 1.3 * r() : 3.2 + 1.4 * r());
      if (!hot && this.awake) {
        this.talked = 2; // his hand goes to the button
        hot = yield* quiet(0.35);
        const hit = this.info.hitBy !== undefined && this.info.hitBy !== null && this.info.hitBy >= 0;
        const kind = this.answer = answerFor({ cond: this.cond, walk: this.canWalk, roof: this.lie === ROOF, fire: false, trapped: this.trapped, hit, own: r() < 0.5 });
        if (!hot) {
          this.say(kind);
          this.talked = 3;
          hot = yield* quiet(1.3 + 0.6 * r());
          if (!hot) this.say(replyTo(kind), "pit");
        }
        this.talked = 4;
      }
    }
    while (!hot && !this.st.out) {
      yield 0.2;
      hot = this.fire && !this.warned;
    }
    if (this.st.out || !hot) return;
    this.warned = true;
    this.say("ask_fire", "pit");
    if (!this.awake) {
      this.talked = 4;
      return;
    }
    const goes = this.canWalk && !this.trapped && this.lie !== ROOF;
    yield 0.9 + 0.5 * r();
    this.say(goes ? "fire" : "stuck_fire");
    this.talked = 3;
    yield 1.2;
    this.say(goes ? "reply_fire" : "reply_burning", "pit");
    this.talked = 4;
  }
  /** A small thing somebody does who sits in a wrecked car and waits. */
  *_idle() {
    const m = this.m, r = this.r, weak = this.cond !== "ok" && this.cond !== "trapped", i = this.badArm === 2 ? 0 : 1, s = i ? -1 : 1;
    let k = Math.floor(r() * 6);
    if (k === this.lastIdle) k = (k + 1) % 6;
    this.lastIdle = k;
    const upright = this.lie === UP, a = r() < 0.5 ? 1 : -1;
    if (k === 0 || (!upright && k > 2)) { // to both sides: what is there, who comes
      m.lookAt(AT.CAR, a * 5, 0.4, 3, weak ? 2 : 3.5);
      yield 0.9 + 0.5 * r();
      m.lookAt(AT.CAR, -a * 5, 0.5, 2, weak ? 2 : 3.5);
      yield 0.9 + 0.5 * r();
    }
    else if (k === 1) { // a breath one can see, the head goes down
      m.air.to(1.2, 0.5);
      m.sLean.v -= 0.35;
      m.lookAt(AT.CAR, 0, 0.9, 3, 2.5);
      yield 1.0;
      m.air.to(0.4, 1.4);
      m.sLean.v += 0.4;
      m.lookAt(AT.CAR, 0, -0.1, 1.1, 2.2);
      yield 1.3 + 0.6 * r();
    }
    else if (k === 2) { // the back of the glove over the visor
      m.hand(i, AT.HEAD, [s * 0.075, 0.075, 0.170], [-s * 0.90, 0.30, 0.10], [0, 0.05, 1], 0.6, { grip: "soft", pole: [s * 0.5, -0.8, 0.5], arc: [0, 0, 0.08] });
      yield 0.65;
      m.hand(i, AT.HEAD, [-s * 0.045, 0.085, 0.172], [-s * 0.90, 0.30, 0.10], [0, 0.05, 1], 0.38, { grip: "soft", pole: [s * 0.5, -0.8, 0.5] });
      yield 0.42;
      this.lap(0.7, i);
      yield 0.8;
    }
    else if (k === 3) { // both hands: open, shut, they are all there
      for (let h = 0; h < 2; h++) {
        const e = h ? -1 : 1;
        if (this.badArm !== h + 1) m.hand(h, AT.CAR, [e * 0.115, 0.400, 0.300], [-e * 0.35, 0.25, 0.9], [0, 1, -0.3], 0.5, { grip: "open", pole: [e * 0.4, -1, -0.1] });
      }
      m.lookAt(AT.CAR, 0, 0.36, 0.32, 3.5);
      yield 0.65;
      for (let n = 0; n < 2; n++) {
        for (let h = 0; h < 2; h++) m.grip(h, "fist", 0.22);
        yield 0.32;
        for (let h = 0; h < 2; h++) m.grip(h, "open", 0.22);
        yield 0.34;
      }
      this.lap(0.6);
      yield 0.6;
    }
    else if (k === 4) { // the fist on the wheel, not hard, and he shakes his head
      m.hand(i, AT.WHEEL, [s * 0.12, 0.125, -0.070], [-s * 0.4, 0.3, 0.9], [0, -0.8, 0.6], 0.42, { grip: "fist" });
      yield 0.5;
      m.hand(i, AT.WHEEL, [s * 0.105, 0.070, -0.030], [-s * 0.4, 0.1, 0.9], [0, -0.8, 0.6], 0.12, { grip: "fist" });
      yield 0.14;
      m.sNod.v += 0.4;
      m.shake(1.5, 0.16, 1.2);
      yield 0.9;
      this.lap(0.6, i);
      yield 0.6;
    }
    else { // over the shoulder: does it burn, does anybody come
      m.lookAt(AT.CAR, a * 3, 0.6, -2.2, weak ? 2 : 3.5);
      m.bend(0.20, 0, a * 0.10, 0.7);
      yield 1.3 + 0.5 * r();
      m.bend(0.25, 0, 0, 0.7);
      this.ahead(3);
      yield 0.6;
    }
  }
  *radio() {
    const m = this.m;
    if (this.talked < 3) {
      yield* this.until(() => this.talked >= 2, 8);
      this._press(0);
      yield* this.until(() => this.talked >= 3, 1);
      m.nod(1, 0.07, 0.7);
      yield this.s(0.8);
    }
    yield* this.until(() => this.talked >= 4, 2.5);
    yield this.s(0.25);
    this.mark("switch off");
    m.lookAt(AT.WHEEL, 0, 0, 0, 5);
    this._press(1);
    yield this.s(0.55);
    this.st.off = true;
    if (this.r() < 0.5) this.lap(0.5, 0);
    yield this.s(0.25);
  }
  /** A button of the wheel: the hand takes its grip again and the thumb alone presses, as when he drives. Left (0): the radio. */
  _press(i) {
    this.thumbT.it = this._button(i);
    this.thumbT.wait = 0;
  }
  *_button(i) {
    this.grips(0.32, i);
    yield 0.35;
    this.m.grip(i, "press", 0.13);
    this.thumb0 = i === 0;
    yield 0.26;
    this.thumb0 = false;
    if (this.m.hands[i].f === AT.WHEEL) this.m.grip(i, "bar", 0.2);
  }
  /** Most of them let it out once. */
  *mood() {
    const m = this.m, k = this.r();
    this.mark("mood");
    if (k < 0.24) {
      m.lookAt(AT.CAR, 0, 9, 3, 2.6);
      this.lap(0.6);
      m.neckOff[2] = -0.012;
      yield this.s(1.5);
      m.neckOff[2] = 0;
      this.ahead();
      this.trait = "head back";
    }
    else if (k < 0.48) {
      this.trait = "slaps the wheel";
      const i = this.r() < 0.5 ? 0 : 1, s = i ? -1 : 1, up = [s * 0.12, 0.135, -0.075], down = [s * 0.105, 0.070, -0.030];
      for (let n = 2 + Math.floor(this.r() * 2); n--;) {
        m.hand(i, AT.WHEEL, up, [-s * 0.4, 0.3, 0.9], [0, -0.8, 0.6], 0.16, { grip: "flat" });
        yield 0.17;
        m.hand(i, AT.WHEEL, down, [-s * 0.4, 0.1, 0.9], [0, -0.8, 0.6], 0.075, { grip: "flat" });
        yield 0.08;
        m.sNod.v += 0.55;
        m.sLean.v += 0.25;
        yield 0.08;
      }
      m.shake(1.5, 0.24, 1.1);
      yield this.s(0.9);
    }
    else if (k < 0.70) {
      this.trait = "hands to the helmet";
      for (let i = 0; i < 2; i++) {
        const s = i ? -1 : 1;
        m.hand(i, AT.HEAD, [s * 0.150, 0.100, 0.030], [-s * 0.15, 0.85, 0.35], [-s, 0, -0.1], 0.55 + 0.06 * i, { grip: "open", pole: [s * 0.12, -0.35, 1], arc: [0, 0, 0.05] });
      }
      m.lookAt(AT.CAR, 0, 0.0, 1.0, 3);
      yield this.s(1.5);
      m.shake(1.5, 0.12, 1.2);
      yield this.s(0.7);
      this.lap(0.6);
    }
    else if (k < 0.88) {
      this.trait = "long look";
      this.lap(0.6);
      const a = this.side * (this.r() < 0.5 ? 1 : -1);
      m.lookAt(AT.CAR, a * 1.0, 0.2, 1.7, 2.5);
      yield this.s(1.5);
      m.shake(1.5, 0.16, 1.2);
      yield this.s(1.0);
      this.ahead(3);
    }
    else {
      this.trait = "calm";
      this.lap(0.7);
      yield this.s(0.8);
    }
    if (this.helpers || this.r() < 0.4) { yield* this.thumb(this.side > 0 ? 0 : 1, true); }
  }
  /** Thumb up; from the seat the arm comes out through the halo. */
  *thumb(i, seated = false, hold = 1) {
    const m = this.m, s = i ? -1 : 1;
    this.mark("thumb up");
    if (seated) {
      m.hand(i, AT.CAR, [s * 0.16, 0.87, 0.10], [-s * 0.9, 0.15, 0.35], [s * 0.1, -0.1, -1], 0.55, { grip: "thumb", pole: [0, -1, 0.1] });
      m.lookAt(AT.CAR, s * 6, 0.6, 3, 5);
      yield this.s(1.1);
      this.lap(0.55, i);
      yield 0.45;
    }
    else {
      m.hand(i, AT.CHEST, [s * 0.30, 0.30, 0.40], [-s * 0.95, 0.1, 0.3], [0, -0.1, -1], 0.42, { grip: "thumb", pole: [s, -0.7, -0.1] });
      yield this.s(0.95) * hold;
      m.rest(i, 0.6);
      yield 0.35;
    }
  }

  // ---- getting out
  /** A hand on the bar of the halo: from inside over the top, from outside over the top (`from: "out"`), on top with the fingers ahead (`from: "top"`), or from below (`from: "under"`). Each has the bar across the palm and a wrist that a person has. */
  halo(i, side, z, d, o = {}) {
    const [x, y] = haloAt(z),
      k = o.from ?? "in",
      n = k === "under" ? [0, 1, 0] : k === "top" ? [0, -1, 0] : k === "out" ? [side * 0.51, -0.86, 0.05] : [-side * 0.48, -0.87, 0.08],
      f = k === "under" ? [side, 0, o.turn ?? 0.18] : k === "top" ? [side * 0.52, 0, 0.86] : k === "out" ? [-side * 0.85, -0.5, o.turn ?? 0.05] : [side * 0.87, -0.48, o.turn ?? 0.05];
    this.m.hand(i, AT.CAR, [side * x - n[0] * BAR, y - n[1] * BAR, z], f, n, d, { grip: "bar", pole: [side * 0.7, 0.15, -0.8], ...o });
  }
  *belts(fast) {
    const m = this.m, k = fast ? 0.50 : 1;
    this.mark("belts");
    m.lookAt(AT.CAR, 0, 0.1, 0.35, 6);
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      m.hand(i, AT.CHEST, [s * 0.035, 0.115, 0.205], [-s * 0.68, 0.72, 0], [0, 0, -1], this.s(0.42) * k, { grip: "tips", pole: [s * 0.20, -1, 0.3], arc: [0, 0, 0.05] });
    }
    yield this.s(0.62) * k;
    m.belts.to(0, 0.35);
    m.sLean.v += 0.25;
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      m.hand(i, AT.CHEST, [s * 0.130, 0.079, 0.235], [s * 0.2, 0.9, 0.2], [0, 0, -1], 0.3 * k + 0.05, { grip: "open", pole: [s * 0.20, -1, 0.3], arc: [0, 0, 0.03] });
    }
    yield this.s(0.34) * k;
  }
  *wheelOff(fast, ahead = false) {
    const m = this.m, s = this.side, out = s > 0 ? 0 : 1, inn = 1 - out, k = fast ? 0.6 : 1;
    this.mark("wheel off");
    m.lookAt(AT.WHEEL, 0, 0, 0, 7);
    this.grips(this.s(0.36) * k);
    yield this.s(0.42) * k;
    m.sLean.v -= 0.35;
    m.attach("wheel", out ? AT.HAND_R : AT.HAND_L);
    // Keep the carrying elbow below the hand, inside the tub. Turn the
    // near grip toward the driver so the wrist can fold back to the headrest.
    const tucked = fast ? {} : { pole: [0, -1, 0.1] };
    m.carry("wheel", out, AT.CAR, [0, 0.400, 0.400], axisQ(_q, 1, 0, 0, 0.45), this.s(0.30) * k, tucked);
    yield this.s(0.36) * k;
    if (fast) {
      this.lap(0.3, inn);
      m.carry("wheel", out, AT.CAR, [s * 0.30, 0.860, 0.30], axisQ(_q, 1, 0, 0, -0.6), 0.34);
      yield 0.27;
      m.toss("wheel", ahead ? this.dir(0, 0.5, 2.6) : this.dir(s * 1.5, 0.9, 0.2), 5);
      m.grip(out, "open", 0.1);
      this.wheelLoose = true;
      yield 0.08;
      return;
    }
    this.lap(0.5, inn);
    const a = kit.euler(Q(), s, 1.15, 0);
    this.ledge = { p: V(s * 0.228, 0.455, 0.630), q: a };
    m.carry("wheel", out, AT.CAR, [s * 0.13, 0.545, 0.480], kit.euler(_q, s * 0.2, 0.8, 0), this.s(0.42), tucked);
    yield this.s(0.40);
    m.carry("wheel", out, AT.CAR, this.ledge.p, a, this.s(0.42), tucked);
    yield this.s(0.46);
    m.attach("wheel", AT.CAR);
    m.grip(out, "open", 0.15);
    this.mark("wheel on the nose");
    yield 0.12;
    this.lap(0.4, out);
  }
  /** A direction or speed given in the car's axes, in the world. */
  dir(x, y, z) { return turn(_w, this.m.frames[AT.CAR].q, set(_w, x, y, z)); }
  *surround(fast) {
    const m = this.m, s = -this.side, i = s > 0 ? 0 : 1, j = 1 - i, k = fast ? 0.6 : 1;
    this.mark("head surround");
    this.ahead(6);
    for (let n = 0; n < 2; n++) {
      const d = n ? -1 : 1;
      if (fast && n === j) { // in a hurry one hand throws it out while the other takes hold already
        this.halo(j, d, 0.44, this.s(0.8) * k, { from: "top", arc: [-d * 0.09, 0.03, 0], pole: [d * 0.3, -1, -0.2] });
        continue;
      }
      m.hand(n, AT.REST, [d * 0.215, 0.070, 0.125], [d * 0.32, 0.40, -0.86], [-d * 0.6, -0.6, -0.5], this.s(0.45) * k, { grip: "hold", pole: [d * 0.1, -0.55, 0.7], arc: [-d * 0.05, 0.02, 0.12] });
    }
    yield this.s(0.5) * k;
    m.attach("headrest", i ? AT.HAND_R : AT.HAND_L);
    m.sLean.v += 0.3;
    m.carry("headrest", i, AT.CAR, [-s * 0.05, 0.760, -0.120], kit.euler(_q, 0, -0.35, 0), this.s(0.42) * k, { pole: [-s * 0.1, 0.2, 1] });
    yield this.s(0.36) * k;
    if (!fast) this.lap(0.45, j);
    m.carry("headrest", i, AT.CAR, [-s * 0.04, 0.825, 0.030], kit.euler(_q, s * 0.2, -0.4, 0), this.s(0.36) * k, { pole: [-s * 0.2, -0.6, 1] });
    yield this.s(0.27) * k;
    m.toss("headrest", this.dir(s * 3.1, 1.5, -0.5), 2.2); // over the side box, not into it
    m.grip(i, "open", 0.1);
    yield 0.12;
  }
  podY(x, z) { return line(this.bare ? BARE : POD, z); }
  /** Nobody else may stand where he will come out: a strip from the car in a direction given in its axes. */
  keepFree(x, y, from, to, half) {
    this.at(0, 0, 0.15);
    const cx = _u[0], cz = _u[2];
    this.dir(x, y, 0);
    const l = Math.hypot(_w[0], _w[2]) || 1;
    this.o.space().keep?.(STRIP_ID + this.slot, cx + _w[0] / l * from, cz + _w[2] / l * from, cx + _w[0] / l * to, cz + _w[2] / l * to, half);
    this.way = true;
  }
  /** From the belts to the ground, clear of the car. */
  *leave(fast, celebrate = false) {
    const m = this.m,
      s = this.side,
      F = s > 0 ? 1 : 0,
      R = 1 - F,
      k = fast ? 0.52 : 1,
      q = Math.PI / 2 * s,
      sg = (i) => (i ? -1 : 1),
      T = (t) => this.s(t) * k,
      E = EXIT,
      hips = (e, yaw, d, side = 0) => {
      m.pelvis(AT.CAR, [s * e[0], e[1], e[2]], yaw, e[3], side, d);
      m.bend(e[4], 0, 0, d);
    };
    yield* this.belts(fast);
    yield* this.wheelOff(fast);
    yield* this.surround(fast);
    const slope = !celebrate && !this.level(0.99);
    this.mark("hands on the halo");
    m.body.close = true;
    this.keepFree(s, 0, 1.0, 2.0, 0.42);
    this.ahead(6);
    for (let i = 0; i < 2; i++) this.halo(i, sg(i), 0.44, T(0.46 + 0.04 * i), { from: "top", arc: [-sg(i) * 0.09, 0.03, 0], pole: [sg(i) * -0.20, -1, -0.35] });
    yield T(0.44);
    // up out of the tunnel: the feet come back to the seat one after the other, toes down under the edge of the nose
    m.anchor.to(0, T(0.5));
    m.tuck.to(0, T(0.95));
    m.air.to(1, 1);
    hips(E.rise, 0, T(0.80));
    yield T(0.13);
    m.foot(R, AT.CAR, [sg(R) * 0.095, SEAT_Y, E.feet[0]], 0, T(0.62), { arc: [0, 0, -0.06], bow: 0.6, knee: [sg(R) * -0.2, 1, 0.35] });
    yield T(0.26);
    m.foot(F, AT.CAR, [sg(F) * 0.095, SEAT_Y, E.feet[1]], 0, T(0.60), { arc: [0, 0, -0.06], bow: 0.6, knee: [sg(F) * -0.2, 1, 0.35] });
    yield T(0.60);
    while (!m.feet[F].done) yield 0;
    this.mark("stands on the seat");
    hips(E.up, s * 0.12, T(0.62));
    m.lookAt(AT.CAR, s * 3, 0, 1.2, 5);
    for (let i = 0; i < 2; i++) this.halo(i, sg(i), 0.14, T(0.40), { arc: [-sg(i) * 0.026, 0.035, 0], turn: 0.3, pole: [sg(i) * -0.5, -0.4, -0.7] });
    yield T(0.50);
    m.body.close = false;
    m.foot(F, AT.CAR, [s * E.footF[0], SEAT_Y, E.footF[1]], q * 0.86, T(0.34), { arc: [0, 0.05, 0] });
    // Clear the bar without folding the elbow as the hips turn.
    const overBar = [0, 0.08, 0];
    this.halo(F, s, slope ? 0.490 : E.top[1], T(0.45), { turn: slope ? 0.09 : 0.05, arc: overBar, pole: [sg(F) * 0.7, 0, -0.7] });
    yield T(0.36);
    // The animation clock overlaps successive gestures. Do not overlap
    // the two supports when changing feet.
    while (!m.feet[F].done) yield 0;
    hips(E.turn, q * 0.95, T(0.60));
    m.foot(R, AT.CAR, [s * E.footR[0], SEAT_Y, E.footR[1]], q, T(0.34), { arc: [0, 0.05, 0], knee: [sg(R) * 1.55, 0.35, 1] });
    this.halo(R, s, E.top[2], T(0.45), { turn: -0.2, arc: overBar, pole: [sg(R) * 0.7, 0, -0.7] });
    yield T(0.50);
    if (!fast && this.r() < 0.45) {
      m.lookAt(AT.CAR, this.pick(s * 1.2, -s * 1.5), 0, this.pick(2.2, 1.6, -2.2), 3);
      yield T(0.7);
    }
    // over the halo, one leg after the other; without the side box the front foot goes on down to the crash bar once the hips are across
    this.mark("over the halo");
    const lead = F,
      tail = R,
      G = this.bare,
      O = G ? { ...E.over, ...E.bare } : E.over,
      own = 0.94 + 0.16 * this.r(),
      U = (t) => T(t) * own,
      tilt = (lead ? 1 : -1),
      x1 = G ? 0.46 : 0.525;
    m.lookAt(AT.CAR, s * 0.75, 0.2, 0.2, 5);
    const [z0, zT] = O.foot, zL = slope ? (G ? 0.245 : 0.335) : z0;
    hips(slope ? [-0.14, 1.055, 0.18, 0.34, 0.68] : O.a, q, U(0.5), tilt * 0.10);
    yield U(0.16);
    // Level cars allow a free arm for balance. On a slope the forward
    // glove holds the front of the hoop until both boots are outside.
    // The other arm clears the trailing knee before it crosses the tube.
    const steady = (i, front) => {
      const sign = sg(i);
      m.hand(i, AT.CHEST, [sign * (front ? 0.365 : 0.31), front ? -0.19 : -0.27, front ? 0.34 : 0.19],
        [sign * 0.24, -0.68, 0.65], [-sign * 0.45, -0.84, -0.25], U(front ? 0.54 : slope ? 0.47 : 0.62),
        { grip: "soft", pole: [sign * 0.56, -0.93, -0.45], arc: slope ? [0, 0.13, 0] : undefined });
    };
    if (!slope) steady(lead, true);
    m.foot(lead, AT.CAR, [s * x1, this.podY(x1, zL), zL], q, U(1.13), { bow: -0.455, arc: [s * O.lead[4], O.lead[0], 0.062], knee: [sg(lead) * O.lead[1], O.lead[2], 1], late: O.lead[3] });
    yield U(0.42);
    if (!slope) steady(tail, false);
    yield U(0.23);
    // Straddle the rim. The forward foot takes the load before the
    // other boot leaves the seat, including on the lower exposed bar.
    hips(slope ? [0.095, 0.97, 0.208, 0.18, 0.435] : O.b, q, U(0.58));
    yield U(slope ? 0.23 : O.wait[0]);
    if (slope) steady(tail, false);
    while (!m.feet[lead].done) yield 0;
    m.foot(tail, AT.CAR, [s * (x1 - 0.02), this.podY(x1, zT), zT], q * (tail === F ? 0.92 : 1.05), U(1.12), { bow: -0.48, arc: [s * O.tail[4], O.tail[0], -0.192], knee: [sg(tail) * O.tail[1], O.tail[2], 1], late: O.tail[3] });
    yield U(O.wait[1]);
    hips(slope ? [0.42, 0.856, 0.225, 0.02, 0.05] : O.c, q, U(0.78), -tilt * 0.07);
    if (slope) m.bend(0.01, -tilt * 0.25, tilt * 0.34, U(0.61));
    yield U(0.60);
    if (slope) {
      while (!m.feet[tail].done) yield 0;
      // Keep the shoes planted on the sidepod or exposed crash bar. Shift
      // uphill and use the reachable side of the hoop to brace the crouch.
      const up = turn(_v, qinv(_q, m.frames[AT.CAR].q), set(_v, 0, 1, 0));
      const dz = clamp(up[2], -0.52, 0.52), dx = clamp(s * up[0], -0.4, 0.4);
      const hand = dz < 0 ? lead : tail;
      const z = (zL + zT) * 0.5 + 0.60 * dz;
      const reach = U(0.50);
      if (hand !== lead || fast) steady(lead, true);
      m.pelvis(AT.CAR, [s * clamp(0.51 + 0.24 * dx, 0.47, 0.58), G ? 0.814 : 0.822, z], q, 0.015 + dx * 0.5, -s * dz * 0.55, reach);
      m.bend(0.005 + dx * 0.44, -s * dz * 0.49, fast ? 0 : sg(hand) * 0.36, U(0.5));
      if (!fast) this.halo(hand, s, clamp(z - dz * 0.18 + (hand === lead ? 0.15 : -0.15), -0.12, 0.30), reach * 1.1,
        { from: "out", pole: [sg(hand) * 0.85, -0.50, 0.38], arc: [0, 0.12, 0] });
    } else {
      m.pelvis(AT.CAR, [s * 0.505, this.podY(0.5, 0.2) + 0.945, G ? 0.03 : 0.165], q, 0.04, 0, U(0.5));
      m.bend(0.06, 0, 0, U(0.5));
    }
    this.mark("on the side of the car");
    this.st.seated = false;
    yield T(slope && !fast ? 0.82 : 0.40);
    if (!fast) {
      if (!slope) { m.rest(0, 0.6); m.rest(1, 0.65); }
      const look = this.r();
      if (look < 0.6 && !slope) {
        m.lookAt(AT.CAR, -s * this.pick(0.6, 1.4), 0.0, this.pick(2.1, 1.5, -2.4), 3);
        yield T(0.9);
        if (look < 0.25) {
          m.shake(1.5, 0.2, 1);
          yield T(0.8);
        }
      }
      if (!G && !slope && this.level() && !this.fire && this.cond === "ok") yield* this.wheelOn(); // the rule asks for it; nobody does it in smoke, on a slope of a car or with sore ribs
    }
    if (celebrate) {
      // Both feet are planted on the sidepod. Leave both hands free for
      // the wheel and halo until now, then lift the lid with both gloves.
      while (!m.feet[0].done || !m.feet[1].done) yield 0;
      yield* this.helmetOff();
      yield* this.hoodOff();
      m.lookAt(AT.CAR, s * 2.35, 1.85, 1.22, 4);
      yield 1.65;
    }
    yield* this.jump(fast || this.fire, slope);
    if (!this.fire && this.sev > 0.8 && !this.shut) yield* this.steady();
  }
  *finish(level) {
    const m = this.m, s = this.side;
    this.ahead();
    yield .55;
    yield* this.leave(false, true);
    this.face = this.carYaw + s * .36;
    m.lookAt(AT.CAR, s * 1.9, 1.54, 2.5, 5);
    yield .85;
    m.body.right.greeting = true;
    if (level >= 3) {
      this.mark("punches the air");
      for (let i = 0; i < level - 1; i++) {
        m.hand(1, AT.CHEST, [-.32, .425, .31], [.17, .94, .25], [.8, .05, -.62], .36,
          { grip: "fist", pole: [-.62, -.9, -.25] });
        yield .39;
        m.hand(1, AT.CHEST, [-.39, .81, .22], [-.18, 1, .26], [.8, .05, -.62], .29,
          { grip: "fist", pole: [-.79, -.38, -.34] });
        yield .45;
      }
    }
    if (level > 0) yield* this.wave(2 + level);
    else { m.sNod.v += .6; yield .48; yield* this.thumb(1, false, 1.7); }
    this.mark("home");
    yield 1.35;
  }
  /** Does the car stand on the ground more or less as it was built to? */
  level(minUp = 0.966) {
    turn(_v, this.m.frames[AT.CAR].q, set(_v, 0, 1, 0));
    return _v[1] > minUp;
  }
  /** After a very hard hit nobody walks off as if nothing had been: both hands on the car, a long breath, a look back at it. */
  *steady() {
    const m = this.m, s = this.side, sp = this.o.space(), x = 1.36, z = 0.16;
    if (!this.level() || this.bare || !this.free(0) || !this.free(1)) return;
    this.at(s * x, 0, z);
    if (!sp.clear(_u[0], _u[2], 0.24, BODY_ID + this.slot) || !(yield* this.walkTo(_u[0], _u[2], 0.8, 0.10))) return;
    this.at(0, 0, z);
    yield* this.turnTo(_u[0], _u[2]);
    this.mark("holds on to the car");
    this.plant(0, 0, 0.3);
    // Put weight on both hands. Allow for the ground beside the car
    // being higher or lower than the ground beneath it, and for the
    // half-step at which the driver came to rest.
    const pod = this.at(s * 0.60, this.podY(0.60, z), z);
    const reach = Math.hypot(pod[0] - m.x, pod[2] - m.z);
    const height = clamp(pod[1] - m.y + 0.16, 0.69, 0.93);
    this.hips(0.16, clamp(0.68 - reach, -0.16, 0), height, 0.63, 0.75);
    m.bend(0.42, 0, 0, 0.8);
    m.lookAt(AT.PELVIS, 0, -0.5, 0.8, 3);
    for (let i = 0; i < 2; i++) {
      // The hand target is in car coordinates. The elbow pole follows
      // the chest. Facing in from the car's left, the left hand is forward.
      const side = i ? -1 : 1, end = side * s, at = z + end * 0.24;
      m.hand(i, AT.CAR, [s * 0.60, this.podY(0.60, at) + 0.012, at], [-s, -0.018, end * 0.10], [0, -1, 0], 0.65 + 0.08 * i, { grip: "brace", pole: [side, -1, 0.45], arc: [0, 0.10, 0] });
    }
    m.air.to(1.25, 0.5);
    yield 0.9;
    for (let n = 0; n < 2; n++) {
      m.bend(0.50, 0, 0, 0.8);
      yield 0.8 + 0.3 * this.r();
      m.bend(0.38, 0, 0, 0.7);
      yield 0.7;
    }
    m.shake(1.5, 0.14, 1.2);
    yield 0.7;
    m.air.to(0.6, 2);
    m.onFeet(0.9);
    m.bend(0.05, 0, 0, 0.9);
    this.arms(0.7);
    yield 0.8;
    m.lookAt(AT.CAR, 0, 0.2, this.pick(1.6, -1.6), 3);
    yield this.s(1.1);
    m.lookFree(3);
    this.face = null;
  }
  /** An arm held out for balance. */
  balance(i, d) {
    const s = i ? -1 : 1;
    this.m.hand(i, AT.CHEST, [s * 0.46, -0.10, 0.24], [s * 0.35, -0.55, 0.75], [-s * 0.5, -0.8, -0.2], d, { grip: "soft", pole: [s, -0.5, -0.6] });
  }
  *wheelOn() {
    const m = this.m,
      s = this.side,
      q = -Math.PI / 2 * s,
      A = s > 0 ? 0 : 1,
      Bk = 1 - A,
      T = (t) => this.s(t),
      sg = (i) => (i ? -1 : 1),
      y = (z) => this.podY(0.58, z);
    this.mark("turns round");
    // small steps on the spot until the cockpit is in front
    m.lookAt(AT.CAR, 0, 0.35, 0.5, 5);
    const F = s > 0 ? 1 : 0, R = 1 - F;
    m.pelvis(AT.CAR, [s * 0.555, y(0.3) + 0.935, 0.28], q * -0.02, 0.08, 0, T(0.55));
    m.foot(F, AT.CAR, [s * 0.600, y(0.34), 0.34], q * -0.1, T(0.40), { arc: [0, 0.07, 0] });
    yield T(0.40);
    m.pelvis(AT.CAR, [s * 0.590, y(0.4) + 0.915, 0.34], q * 0.55, 0.12, 0, T(0.6));
    const [fx, zR, zF] = EXIT.stand, W = EXIT.wheel, E = EXIT.done;
    m.foot(R, AT.CAR, [s * fx, y(zR), zR], q * 0.90, T(0.46), { arc: [0, 0.08, 0] });
    yield T(0.44);
    m.foot(F, AT.CAR, [s * fx, y(zF), zF], q, T(0.42), { arc: [0, 0.07, 0] });
    yield T(0.34);
    this.mark("leans in");
    m.pelvis(AT.CAR, [s * W[0], y(0.35) + W[1], W[2]], q, W[3], 0, T(0.75));
    m.bend(W[4], 0, 0, T(0.75));
    this.halo(Bk, s, 0.03, T(0.6), { from: "out", turn: 0.16, pole: [sg(Bk) * 0.7, 0, -0.7] });
    m.hand(A, AT.WHEEL, [0, 0.088, -0.014], [-s * 0.80, 0.46, 0.32], [0, -0.41, 0.91], T(0.72), { grip: "hold", pole: [sg(A), -0.2, -0.4], arc: turn(_u, qinv(_q, m.frames[AT.WHEEL].q), turn(_u, m.frames[AT.CAR].q, set(_u, -s * 0.02, 0.05, 0.24))) });
    yield T(0.80); // in front of the knee, not through it
    m.grip(A, "bar", 0.12);
    yield 0.14;
    m.attach("wheel", A ? AT.HAND_R : AT.HAND_L);
    m.carry("wheel", A, AT.CAR, [s * 0.10, 0.500, 0.470], kit.euler(_q, 0, 0.05, 0), T(0.45));
    yield T(0.42);
    m.carry("wheel", A, AT.CAR, [0, 0.352, 0.485], axisQ(_q, 1, 0, 0, 0.32), T(0.36));
    yield T(0.36);
    m.carry("wheel", A, AT.CAR, COLUMN, axisQ(_q, 1, 0, 0, 0.32), 0.12);
    yield 0.14;
    m.sLean.v += 0.2;
    m.attach("wheel", AT.CAR);
    copy(m.props.wheel.p, COLUMN);
    this.mark("wheel on");
    this.wheelBack = true;
    m.grip(A, "open", 0.15);
    yield 0.14;
    m.pelvis(AT.CAR, [s * E[0], y(0.4) + E[1], E[2]], q, 0.06, 0, T(0.75));
    m.bend(0.05, 0, 0, T(0.7));
    this.balance(A, T(0.5));
    yield T(0.22);
    m.rest(Bk, T(0.6));
    yield T(0.40);
    m.lookAt(AT.CAR, s * 5, 0, 1, 5);
    m.foot(F, AT.CAR, [s * 0.610, y(0.22), 0.22], q * 0.10, T(0.42), { arc: [0, 0.07, 0] });
    m.pelvis(AT.CAR, [s * 0.590, y(0.3) + 0.93, 0.28], q * 0.2, 0.05, 0, T(0.5));
    yield T(0.42);
    m.pelvis(AT.CAR, [s * 0.570, y(0.2) + 0.93, 0.20], -q, 0.05, 0, T(0.6));
    m.foot(R, AT.CAR, [s * 0.575, y(0.02), 0.03], -q, T(0.46), { arc: [0, 0.08, 0] });
    yield T(0.46);
    m.rest(A, 0.6);
    m.foot(F, AT.CAR, [s * 0.575, y(0.27), 0.27], -q * 0.95, T(0.34), { arc: [0, 0.05, 0] });
    yield T(0.36);
  }
  /** Off the car with both feet, and only then onto the ground. */
  *jump(fast, slope) {
    const m = this.m, s = this.side, k = fast ? 0.7 : 1, sg = (i) => (i ? -1 : 1);
    this.mark("ready to jump");
    if (!fast) {
      const T = this.o.where(this.pos[0], this.pos[2]);
      m.lookAt(AT.WORLD, this.pos[0] + T.fx * -40, this.pos[1] + 1, this.pos[2] + T.fz * -40, 5);
      yield this.s(0.55);
    }
    let x = 1.62, z = 0.15;
    const sp = this.o.space();
    for (const [a, b] of [[1.62, 0.15], [1.5, 0.15], [1.45, -0.2], [1.45, 0.5], [1.38, 0.15]]) {
      this.at(s * a, 0, b);
      if (sp.clear(_u[0], _u[2], 0.3, BODY_ID + this.slot)) {
        x = a;
        z = b;
        break;
      }
    }
    if (this.shut) {
      // Step past the hoop with both arms free. The normal jump releases
      // its supporting hand later, at the start of the push-off.
      if (slope) {
        for (let i = 0; i < 2; i++) if (m.hands[i].f === AT.CAR) this.balance(i, 0.39);
        m.bend(0.12, 0, 0, 0.46);
      }
      yield* this.overNose();
      x = 0;
      z = 3.05;
    }
    this.at(s * x, 0, z);
    const lx = _u[0], lz = _u[2], gy = this.o.ground(lx, lz);
    m.lookAt(AT.WORLD, lx, gy, lz, 7);
    copy(_v, m.hips.wp);
    const yaw = Math.atan2(lx - _v[0], lz - _v[2]);
    // The arm on the leading foot side trails slightly. Start low
    // before pushing off. Open the gloves and reach to check pitch
    // through landing, then let the elbows fold back in.
    const swing = (out, down, ahead, offset, curl, time) => {
      for (let i = 0; i < 2; i++) {
        const sign = sg(i), lead = sign * s;
        if (!this.free(i)) continue; // the helmet stays in the carrying hand
        m.hand(i, AT.CHEST, [sign * (out - 0.018 * lead), down + 0.018 * lead, ahead + offset * lead],
          [sign * 0.14, -0.82, 0.56], [-sign * 0.84, -0.42, -0.32], time * (1 - 0.04 * lead),
          { grip: curl, pole: [sign * 0.52, -1, -0.93] });
      }
    };
    // Quiet the idle sway as the driver braces. Bring it back across
    // the recovery so it cannot switch on at full amplitude at touchdown.
    m.alert.to(0, 0.34 * k);
    swing(0.332, -0.332, 0.19, 0.026, "tips", 0.285 * k);
    // Up in the car's frame. Keep the crouch over the planted soles
    // during extension instead of standing along the car's tilted normal.
    const up = turn(_v, qinv(_q, m.frames[AT.CAR].q), set(_v, 0, 1, 0));
    const dz = slope && !this.shut ? clamp(up[2], -0.54, 0.54) : 0;
    const dx = slope && !this.shut ? clamp(s * up[0], -0.50, 0.50) : 0;
    const base = this.bare ? 0.03 : 0.155;
    if (!this.shut) {
      m.pelvis(AT.CAR, [s * (0.665 + 0.20 * dx), this.podY(0.6, 0.15) + 0.74 - 0.20 * (dx * dx + dz * dz), base + 0.48 * dz],
        Math.PI / 2 * s, 0.28 + dx * 0.5, -s * dz * 0.55, 0.36 * k);
    } else m.pelvis(AT.CAR, [0, line(NOSE, 1.9) + 0.74, 1.98], 0, 0.28, 0, 0.36 * k);
    m.bend(0.40 + dx * 0.44, -s * dz * 0.49, 0, 0.34 * k);
    yield 0.36 * k;
    // Transfer the weight off the seat side before the ballistic arc.
    // Keep each shoe anchored during this short extension.
    const push = fast ? 0.106 : 0.135;
    if (this.shut) m.pelvis(AT.CAR, [0, line(NOSE, 1.9) + 0.806, 2.04], 0, 0.22, 0, push);
    else m.pelvis(AT.CAR, [s * (0.726 + 0.22 * dx), this.podY(0.6, 0.15) + 0.806 - 0.28 * (dx * dx + dz * dz), base + 0.47 * dz],
      Math.PI / 2 * s, 0.22 + dx * 0.5, -s * dz * 0.55, push);
    m.bend(0.34 + dx * 0.44, -s * dz * 0.49, 0, push);
    swing(0.344, 0.055, 0.489, -0.038, "open", 0.35);
    yield push;
    this.mark("jump");
    const tf = m.leap(lx, gy, lz, yaw, 0.80);
    for (let i = 0; i < 2; i++) {
      const lead = s * sg(i);
      m.foot(i, AT.PELVIS, [sg(i) * 0.12, -0.697 - 0.037 * lead, 0.093 + 0.046 * lead], sg(i) * 0.1, tf * 0.42, { pitch: 0.24 - 0.064 * lead });
    }
    m.bend(0.30, 0, 0, tf);
    yield tf * 0.54;
    swing(0.384, -0.284, 0.266, 0.033, "soft", tf * 0.56);
    yield* this.land(lx, gy, lz, yaw, tf * 0.5, swing);
  }
  /** Feet first, knees give, then up. */
  *land(lx, gy, lz, yaw, d, swing = null) {
    const m = this.m, sg = (i) => (i ? -1 : 1);
    for (let i = 0; i < 2; i++) {
      const lead = swing ? this.side * sg(i) : 0;
      m.foot(i, AT.PELVIS, [sg(i) * 0.125, -0.80, 0.03 + lead * 0.045], sg(i) * 0.1, d, { pitch: 0.05 });
    }
    yield* this.until(() => m.landed, 1.5);
    if (swing) m.alert.to(1, 0.58);
    this.mark("on the ground");
    this.onGround = true;
    this.st.out = true;
    this.st.clearOfCar = true;
    for (let i = 0; i < 2; i++) {
      copy(_v, m.feet[i].wp);
      _v[1] = this.o.ground(_v[0], _v[2]);
      m.foot(i, AT.WORLD, Array.from(_v), yaw + sg(i) * 0.12, 0.05);
    }
    const low = this.cond === "ok" ? 0.60 : 0.50;
    m.pelvis(AT.WORLD, [mix(m.hips.wp[0], lx, 0.7), gy + low, mix(m.hips.wp[2], lz, 0.7)], yaw, 0.34, 0, 0.24);
    m.bend(0.45, 0, 0, 0.22);
    swing?.(0.370, 0.065, 0.508, 0.023, "open", 0.262);
    yield 0.24;
    m.onFeet(0.62);
    m.bend(0.06, 0, 0, 0.6);
    this.face = yaw;
    if (this.free(0)) m.rest(0, 0.7);
    if (this.free(1)) m.rest(1, 0.75);
    yield 0.42;
  }
  *overNose() {
    const m = this.m,
      s = this.side,
      sg = (i) => (i ? -1 : 1),
      step = [[0.74, 0.20], [0.95, 0.10], [1.20, 0.09], [1.45, 0.08], [1.70, 0.07], [1.92, 0.07], [1.92, 0.07]];
    this.mark("over the nose");
    let i = s > 0 ? 1 : 0;
    m.lookAt(AT.CAR, 0, 0, 3, 5);
    for (const [z, x] of step) {
      m.foot(i, AT.CAR, [sg(i) * x, line(NOSE, z), z], 0, this.s(0.46), { arc: [0, 0.10, 0] });
      m.pelvis(AT.CAR, [sg(i) * 0.03, line(NOSE, z) + 0.90, z - 0.10], 0, 0.12, 0, this.s(0.6));
      yield this.s(0.46);
      i = 1 - i;
    }
  }

  // ---- on foot
  /** The corner points of the way there from here, in `points`; 0 if there is none. */
  route(x, z, squeeze = true) {
    const m = this.m, sp = this.o.space(), me = BODY_ID + this.slot;
    let sx = m.x, sz = m.z, first = 0;
    if (!sp.clear(sx, sz, 0.30, me)) for (let d = 0.2; d < 2.2 && !first; d += 0.2) for (let k = 0; k < 16 && !first; k++) {
      const a = m.yaw + (k & 1 ? 1 : -1) * Math.ceil(k / 2) * Math.PI / 8,
        px = m.x + Math.sin(a) * d,
        pz = m.z + Math.cos(a) * d;
      if (sp.clear(px, pz, 0.32, me)) {
        first = 1;
        sx = px;
        sz = pz;
      }
    } // too close to something: a step away from it before anything else
    const n0 = sp.path(sx, sz, x, z, 0.50, me, this.points) || sp.path(sx, sz, x, z, squeeze ? 0.37 : 0.42, me, this.points) || (squeeze && sp.path(sx, sz, x, z, 0.30, me, this.points));
    if (!n0) return 0;
    if (first) {
      for (let i = n0 * 2 - 1; i >= 0; i--) this.points[i + 2] = this.points[i];
      this.points[0] = sx;
      this.points[1] = sz;
    }
    return n0 + first;
  }
  /** Walk there round whatever is in the way. False if there is no way. */
  *walkTo(x, z, v = 1.35, near = 0.12, squeeze = true) {
    const m = this.m, sp = this.o.space(), me = BODY_ID + this.slot;
    this.face = null;
    if (this.fire && !this.wide && this.fromCar(m.x, m.z) > HEAT) { // round a car that burns or has burned
      const e = this.wideOf(x, z);
      if (e) {
        this.wide = true;
        yield* this.walkTo(e[0], e[1], v, 0.5, squeeze);
        this.wide = false;
      }
    }
    let n = this.route(x, z, squeeze);
    if (!n) return false;
    const held = m.props.helmet.f === AT.HAND_L;
    let slim = false, look = 0;
    const hold = (front) => {
        slim = front;
      m.carry("helmet", 0, AT.CHEST, front ? [0.10, -0.235, 0.215] : [0.300, -0.225, 0.075], kit.euler(_q, front ? 0.9 : 0.5, 0.15, 0), front ? 0.6 : 0.8);
    };
    if (this.badLeg) v *= 0.62;
    if (this.cond !== "ok") v *= 0.8;
    let P = this.points.slice(0, n * 2), stuck = 0, tries = 0, t = 0;
    const left = this.length(n);
    const most = left / v * 2.2 + 5;
    for (let i = 0; i < n;) {
      const dx = P[i * 2] - m.x, dz = P[i * 2 + 1] - m.z, d = Math.hypot(dx, dz), last = i === n - 1;
      if (d < (last ? near : 0.35)) {
        i++;
        continue;
      }
      if ((t += this.dt) > most) break;
      if (held && (look -= this.dt) < 0) {
        look = 0.2;
        const f = Math.min(d, 0.9) / d,
          tight = !sp.clear(m.x, m.z, 0.62, me) || !sp.clear(m.x + dx * f, m.z + dz * f, 0.62, me);
        if (tight !== slim) {
          hold(tight);
          look = tight ? 1.2 : 0.2;
        }
      } // through a gap the helmet goes in front of the body
      const w = last ? Math.min(v, 0.22 + d * 1.7) : v,
        turnBy = Math.abs(wrap(Math.atan2(dx, dz) - m.yaw)),
        k = w * (turnBy > 1.2 ? 0.25 : turnBy > 0.6 ? 0.6 : 1);
      this.vel[0] = dx / d * k;
      this.vel[1] = dz / d * k;
      this.face = Math.atan2(dx, dz);
      stuck = k > 0.25 && m.speed < 0.12 ? stuck + this.dt : 0;
      if (stuck > 1.1) {
        stuck = 0;
        if (++tries > 4) break; // somebody stands there and stays: he does not push against him for half a minute
        if (tries === 2) this.look(P[i * 2], m.y + 1.4, P[i * 2 + 1], 5);
        const again = this.route(x, z, false);
        if (again) {
          n = again;
          P = this.points.slice(0, n * 2);
          i = 0;
        }
      }
      yield 0; // somebody has stepped into the way: another way round
    }
    this.vel[0] = this.vel[1] = 0;
    if (slim && !this.ride && sp.clear(m.x, m.z, 0.62, me)) hold(false);
    yield* this.until(() => m.speed < 0.05 && !m.stepping, 1.2);
    return Math.hypot(x - m.x, z - m.z) < near + 0.25; // not if somebody kept him from it
  }
  /** The way from here to there passes too near the wreck: a point beside it, on the better side, or null. */
  wideOf(x, z) {
    const m = this.m, cx = this.pos[0], cz = this.pos[2], dx = x - m.x, dz = z - m.z, l = Math.hypot(dx, dz);
    if (l < 1 || this.fromCar(x, z) < HEAT) return null;
    const t = clamp(((cx - m.x) * dx + (cz - m.z) * dz) / (l * l), 0, 1), ex = m.x + dx * t - cx, ez = m.z + dz * t - cz, d = Math.hypot(ex, ez);
    if (d > HEAT - 0.3) return null;
    const nx = dz / l, nz = -dx / l, s0 = ex * nx + ez * nz >= 0 ? 1 : -1, sp = this.o.space();
    for (const s of [s0, -s0]) for (const r of [6.4, 7.6]) {
      const px = cx + nx * s * r, pz = cz + nz * s * r, w = this.o.where(px, pz);
      if (w.lat > w.hw - 0.5 && sp.clear(px, pz, 0.4, BODY_ID + this.slot) && this.route(px, pz)) return [px, pz];
    }
    return null;
  }
  *turnTo(x, z) {
    const m = this.m;
    this.face = Math.atan2(x - m.x, z - m.z);
    yield* this.until(() => Math.abs(wrap(this.face - m.yaw)) < 0.12 && !m.stepping, 2);
  }
  look(x, y, z, fast = 4) { this.m.lookAt(AT.WORLD, x, y, z, fast); }
  /** Keep the feet where they are and hand the hips over to the script. */
  plant(pitch0 = 0, pitch1 = 0, d = 0.5) {
    const m = this.m;
    for (let i = 0; i < 2; i++) {
      const g = m.gait[i], p = i ? pitch1 : pitch0;
      g.pitch = 0;
      m.sole(i, p, _v);
      const a = Array.from(_v);
      m.foot(i, AT.WORLD, a, g.yaw, d, { pitch: p });
    }
  }
  hips(k, back, low, lean, d) {
    const m = this.m, y = m.yaw;
    m.pelvis(AT.WORLD, [m.x - Math.sin(y) * back, m.y + low, m.z - Math.cos(y) * back], y, lean, 0, d);
  }
  /** The nearest helper within r, or null. */
  helper(r = 12) {
    let best = r, b = null;
    for (const h of this.o.people()) {
      if (!h || h.on === false || h.id >= BODY_ID && h.id < BODY_ID + DRIVER_SLOTS) continue;
      const d = Math.hypot(h.x - this.st.x, h.z - this.st.z);
      if (d < best) {
        best = d;
        b = h;
      }
    }
    return b;
  }

  onHips(d = 0.95) {
    const m = this.m;
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      if (!this.free(i)) continue;
      m.hand(i, AT.PELVIS, [s * 0.182, 0.085, 0.040], [-s * 0.66, -0.42, 0.62], [-s * 0.76, 0.05, -0.65], d + i * 0.05, { grip: "soft", pole: [s, 0, -0.7], arc: [s * 0.05, 0, 0] });
    }
  }
  folded(d = 1.0) {
    const m = this.m;
    if (!this.free(0) || !this.free(1)) {
      this.onHips(d);
      return;
    }
    m.hand(1, AT.CHEST, [0.134, 0.023, 0.170], [0.89, 0.41, 0.19], [0.91, -0.07, -0.41], d, { grip: "soft", pole: [-0.58, 0.06, 0.81], arc: [0, 0, 0.08] });
    m.hand(0, AT.CHEST, [-0.136, -0.029, 0.273], [-0.98, 0.09, 0.16], [0.05, 0.09, -0.99], d + 0.18, { grip: "soft", pole: [0.45, -0.42, 0.79], arc: [0, 0, 0.12] });
  }
  arms(d = 0.8) { for (let i = 0; i < 2; i++) if (this.free(i)) this.m.rest(i, d + i * 0.06); }
  /** Is this hand empty? */
  free(i) {
    const f = i ? AT.HAND_R : AT.HAND_L;
    return !(this.m.props.helmet.f === f || (this.badArm && this.badArm === i + 1));
  }
  *kick() {
    const m = this.m, g = m.gait[1], y = m.yaw, fx = Math.sin(y), fz = Math.cos(y);
    // The line to a rail says nothing about the wreck or the people
    // tending it. Check the backswing as well as the extended toe.
    const id = BODY_ID + this.slot;
    const room = f => {
      const x = g.x + fx * f, z = g.z + fz * f;
      if (!this.o.space().clear(x, z, 0.16, id)) return false;
      // Route planning may pass a moving helper. A boot must not.
      for (const b of this.o.people()) {
        if (b?.on && b.id !== id && Math.hypot(b.x - x, b.z - z) < 0.47) return false;
      }
      return true;
    };
    if (!room(-0.30) || !room(-0.15) || !room(0)) return;
    const forward = () => room(0.14) && room(0.28) && room(0.42) && room(0.56) && room(0.66);
    const clear = forward();
    this.scuff = this.it;
    // The cue clock overlaps long gestures. Apply that same tempo
    // to the two short contacts to keep the whole action in time.
    const tempo = this.known ? flowing(1) : 1;
    const at = (f, u) => {
      const x = g.x + fx * f, z = g.z + fz * f;
      return [x, this.o.ground(x, z) + u, z];
    };
    this.mark(clear ? "kicks the gravel" : "scuffs the gravel");
    this.plant(0, clear ? 0.42 : 0.19, 0.22);
    // Load the left leg before the right one moves.
    m.pelvis(AT.WORLD, [m.x - fx * 0.035 + fz * 0.056, m.y + 0.909, m.z - fz * 0.035 - fx * 0.056], y, 0.065, -0.028, 0.26);
    if (clear) {
      if (this.free(0)) this.balance(0, 0.3);
      if (this.free(1)) this.balance(1, 0.3);
      yield 0.26;
      m.foot(1, AT.WORLD, at(-0.20, 0.111), g.yaw, 0.18, { pitch: 0.62 });
      yield 0.18;
      // Bring the boot through the grit before it swings up. Someone
      // may have stepped between the driver and the car since wind-up.
      m.foot(1, AT.WORLD, at(0.005, BALL * Math.sin(0.16) + 0.0015), g.yaw, 0.126 * tempo, { pitch: 0.16 });
      yield 0.12 * tempo;
      if (forward()) {
        m.foot(1, AT.WORLD, at(0.32, 0.123), g.yaw, 0.18, { pitch: -0.22 });
        m.sLean.v -= 0.42;
        this.o.onDust?.(...at(0.13, 0.012));
      }
      // Even on an aborted swing the ankle must come to rest before
      // retargeting it or its incoming speed drives it below the road.
      yield 0.16;
    } else {
      // With a wheel in front, draw the gravel back under the ball
      // of the boot. Lift free before returning to the same footprint.
      this.look(g.x, g.y, g.z);
      yield 0.26;
      const drag = at(-0.192, BALL * Math.sin(0.39));
      m.foot(1, AT.WORLD, drag, g.yaw, 0.205, { pitch: 0.39 });
      yield 0.205;
      this.o.onDust?.(...at(-0.045, 0.013));
      // The toe catches. The chest follows it, then the heel comes free.
      m.sLean.v += 0.44;
      yield 0.083 * tempo;
      m.foot(1, AT.WORLD, at(-0.245, 0.126), g.yaw, 0.195, { pitch: 0.51 });
      yield 0.162;
      m.lookFree(3);
    }
    m.foot(1, AT.WORLD, at(0, 0), g.yaw, 0.32, { arc: [0, 0.025, 0] });
    yield 0.28;
    // Take the weight before relaxing the shoulders and hands.
    m.pelvis(AT.WORLD, [m.x - fx * 0.061 + fz * 0.016, m.y + 0.892, m.z - fz * 0.061 - fx * 0.016], y, 0.091, -0.01, 0.14);
    // Retain the 1.5 s beat before the next action.
    yield clear ? 0.20 : 0.21;
    this.scuff = null;
    m.onFeet(0.3);
    this.arms();
    yield 0.3;
  }
  *squat(x, y, z, hold) {
    const m = this.m;
    this.mark("crouches");
    this.plant(0.10, 0.55, 0.6);
    this.hips(0, 0.07, 0.46, 0.42, 0.85);
    m.bend(0.44, 0, 0, 0.8);
    this.look(x, y, z);
    const yaw = m.yaw, i = this.free(1) ? 1 : 0, s = i ? -1 : 1, d = Math.hypot(x - m.x, z - m.z);
    if (this.free(1 - i)) m.hand(1 - i, i ? AT.KNEE_L : AT.KNEE_R, [-s * 0.01, 0.065, 0.12], [s * 0.2, -0.45, 0.88], [0, -0.88, -0.45], 0.8, { grip: "soft", pole: [-s, 0, -0.4] });
    yield 0.75;
    if (d < 1.0) m.hand(i, AT.WORLD, [x, y, z], [Math.sin(yaw), -0.1, Math.cos(yaw)], [-s * Math.cos(yaw), -0.4, s * Math.sin(yaw)], 0.6, { grip: "open", arc: [s * Math.cos(yaw) * 0.14, 0.05, -s * Math.sin(yaw) * 0.14] }); else m.hand(i, AT.CHEST, [s * 0.16, -0.08, 0.52], [0, 0.1, 1], [0, -1, 0], 0.6, { grip: "one" });
    yield hold;
    if (this.r() < 0.6) {
      m.shake(1.5, 0.22, 1.1);
      yield 0.9;
    }
    // Retract the wrist toward the body as the driver rises past the tyre.
    if (d < 1.0) {
      m.rest(i, 0.62, { arc: [0, 0.08, -0.19] });
      if (this.free(1 - i)) m.rest(1 - i, 0.7);
    } else this.arms(0.7);
    m.bend(0.05, 0, 0, 0.7);
    m.onFeet(0.85);
    yield 0.85;
  }
  /** A look at what is left of the car. */
  *inspect() {
    const s = this.side,
      h = this.info.hitLocal,
      end = h ? (h.z >= 0 ? 1 : -1) : this.r() < 0.75 ? 1 : -1,
      cz = end > 0 ? 1.32 : -1.75;
    this.at(s * 1.78, 0, cz + end * 0.15);
    const x = _u[0], z = _u[2];
    if (!this.o.space().clear(x, z, 0.3, BODY_ID + this.slot)) return;
    this.mark("looks round the car");
    this.at(s * 1.045, 0.10, cz);
    const lx = _u[0], ly = _u[1], lz = _u[2];
    this.look(lx, ly, lz, 3);
    if (!(yield* this.walkTo(x, z, 1.15))) return;
    yield* this.turnTo(lx, lz);
    this.look(lx, ly, lz);
    this.onHips();
    yield this.s(1.5);
    this.m.shake(1.5, 0.2, 1.2);
    yield this.s(1.1);
    const k = this.r(), open = this.o.open(this.m.x, this.m.z, lx, lz);
    if (k < 0.45 && open) yield* this.squat(lx, ly, lz, this.s(1.2)); else if (k < 0.68 && open) {
      this.arms(0.4);
      yield 0.3;
      yield* this.kick();
    } else if (k < 0.85) {
      this.arms(0.4);
      yield* this.helmetHold();
    }
    this.arms();
  }
  *helmetHold() {
    const m = this.m;
    if (!this.free(0) || !this.free(1)) return;
    this.mark("hands on the helmet");
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      m.hand(i, AT.HEAD, [s * 0.105, 0.215, 0.000], [-s * 0.85, 0.25, -0.35], [-s * 0.3, -1, 0], 0.7, { grip: "open", pole: [s, 0.2, 0.1], arc: [s * 0.16, 0, 0.22] });
    }
    m.bend(-0.10, 0, 0, 0.7);
    yield this.s(1.8);
    this.arms();
    m.bend(0.05);
    yield 0.5;
  }
  *wave(n = 4) {
    const m = this.m, i = this.free(1) ? 1 : 0, s = i ? -1 : 1;
    const arm = m.body.limbs[i];
    // A wave from rest passes in front of the shoulder. A fist already
    // raised above the shoulder can open straight into the wave.
    const lift = arm.greeting && arm.palm[1] < arm.shoulder[1] ? [s * 0.10, 0, 0.20] : null;
    this.mark("waves");
    for (let k = 0; k < n; k++) {
      m.hand(i, AT.CHEST, [s * (k % 2 ? 0.42 : 0.24), 0.66, 0.10], [s * (k % 2 ? 0.35 : -0.25), 1, 0.05], [0, 0, 1], k ? 0.30 : 0.55, { grip: "open", pole: [s, -0.3, -0.1], arc: k ? null : lift });
      yield k ? 0.31 : 0.56;
    }
    m.rest(i, 0.7);
    yield 0.4;
  }
  *clap(n = 7) {
    const m = this.m;
    if (!this.free(0) || !this.free(1)) {
      yield* this.wave();
      return;
    }
    this.mark("claps");
    m.bend(0.02);
    for (let k = 0; k < n; k++) {
      for (const open of [1, 0]) {
        for (let i = 0; i < 2; i++) {
          const s = i ? -1 : 1;
          m.hand(i, AT.CHEST, [s * (open ? 0.12 : 0.012), 0.24, 0.36], [s * 0.1, 0.75, 0.65], [-s, 0, 0], k || !open ? 0.14 : 0.5, { grip: "flat", pole: [s, -0.8, 0] });
        }
        yield k || !open ? 0.15 : 0.5;
      }
    }
    this.arms();
    yield 0.4;
  }
  /** Clear, but clean: both arms out, "what was that?", and a wag of the finger. */
  *protest(x, z) {
    const m = this.m;
    this.mark("gesture");
    this.look(x, this.st.y ?? m.y + 0.8, z, 8);
    this.face = Math.atan2(x - m.x, z - m.z);
    this.gesture = 1;
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      if (this.free(i)) m.hand(i, AT.CHEST, [s * 0.52, 0.12, 0.30], [s * 0.45, 0.25, 0.8], [0, 1, 0.1], 0.32, { grip: "open", pole: [s * 0.4, -1, -0.3] });
    }
    m.sLean.v -= 0.4;
    yield 1.0;
    m.shake(2, 0.25, 1.1);
    yield 0.6;
    const i = this.free(1) ? 1 : 0, s = i ? -1 : 1;
    for (let k = 0; k < 5; k++) {
      m.hand(i, AT.CHEST, [s * (k % 2 ? 0.27 : 0.17), 0.44, 0.38], [s * (k % 2 ? 0.35 : -0.3), 1, 0.1], [0, 0, 1], k ? 0.17 : 0.34, { grip: "one", pole: [s, -0.6, 0] });
      yield k ? 0.18 : 0.35;
    }
    this.arms();
    this.face = null;
    yield 0.5;
  }

  // ---- off with it: gloves, helmet, balaclava
  *gloves() {
    const m = this.m;
    if (!this.free(0) || !this.free(1)) return;
    this.mark("gloves off");
    this.loosening = true;
    this.stance = m.lean.b;
    m.lookAt(AT.CHEST, 0, 0.0, 0.5, 4);
    for (const i of [1, 0]) {
      const s = i ? -1 : 1, j = 1 - i, pinch = (x, y, z, d, grip = "tips") => m.hand(j, AT.CHEST, [-s * x, y, z], [s * 0.85, -0.10, 0.25], [0, -1, -0.2], d, { grip });
      m.hand(i, AT.CHEST, [s * 0.075, 0.015, 0.310], [-s * 0.86, 0.20, 0.47], [0, -0.3, -1], 0.46, { grip: "flat" });
      pinch(0.057, 0.089, 0.349, 0.50);
      yield 0.52;
      if (m.holdsGlove(i)) {
        this.exchange = m.props.gloveR.held;
        m.takeGlove(j, j);
      }
      for (let k = 0; k < 2; k++) { // loosens it at the tips before it comes
        pinch(0.076, 0.094, 0.359, 0.13);
        yield 0.13;
        pinch(0.058, 0.091, 0.351, 0.12);
        yield 0.12;
      }
      m.pullGlove(i);
      // Let the fingers close before the arm draws back.
      pinch(0.300, 0.075, 0.396, 0.40, "hold");
      m.hands[j].late = 0.22;
      yield 0.40;
    }
    this.loosening = false;
    if (this.tucking) {
      m.lean.to(this.stance, 0.48);
      this.tucking = false;
    }
    this.arms();
    yield 0.35;
  }
  /** What the right hand holds goes into the helmet in the left. */
  *intoHelmet() {
    const m = this.m, P = m.props;
    m.lookAt(AT.CHEST, 0.05, -0.05, 0.40, 4);
    m.carry("helmet", 0, AT.CHEST, [0.135, -0.150, 0.320], kit.euler(_q, 0.55, 1.15, 0), 0.6);
    m.hand(1, AT.CHEST, [-0.075, -0.080, 0.300], [0.90, -0.25, 0.30], [0.1, -0.6, -0.8], 0.62, { grip: "fist", pole: [-1, -0.8, -0.2] });
    yield 0.62;
    m.hand(1, AT.CHEST, [0.045, -0.140, 0.280], [0.85, -0.25, 0.45], [0.1, -0.6, -0.8], 0.28, { grip: "fist", pole: [-1, -0.8, -0.2] });
    yield 0.30;
    P.cloth.on = P.gloveL.on = P.gloveR.on = false;
    m.rest(1, 0.7, { arc: [-0.06, 0, 0.10] });
    m.carry("helmet", 0, AT.CHEST, [0.300, -0.225, 0.075], kit.euler(_q, 0.5, 0.15, 0), 0.7);
    m.lookFree(4);
    yield 0.65;
  }
  *helmetOff() {
    const m = this.m;
    if (!this.free(0) || !this.free(1)) return;
    this.mark("helmet off");
    m.lookAt(AT.CHEST, 0, 0.62, 1.0, 4);
    m.hand(1, AT.CHEST, [-0.052, 0.238, 0.160], [0.55, 0.78, -0.30], [0.30, -0.05, -0.95], 0.62, { grip: "tips", pole: [-1, -0.9, 0], arc: [-0.05, 0, 0.12] });
    m.hand(0, AT.CHEST, [0.064, 0.222, 0.172], [-0.55, 0.78, -0.30], [-0.30, -0.05, -0.95], 0.68, { grip: "tips", pole: [1, -0.9, 0], arc: [0.05, 0, 0.12] });
    yield 0.8;
    m.hand(0, AT.CHEST, [0.074, 0.216, 0.182], [-0.55, 0.78, -0.30], [-0.30, -0.05, -0.95], 0.18, { grip: "tips", pole: [1, -0.9, 0] });
    yield 0.3;
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      m.hand(i, AT.HELMET, [s * 0.140, -0.045, 0.025], [-s * .15, .78, -.6], [-s, -.13, .05], .42, { grip: "open", pole: [s * .21, -.92, .9] });
    }
    yield 0.48;
    m.sNod.v += 0.6;
    m.lookFree(4);
    m.attach("helmet", AT.HAND_L);
    this.unhelmed = true;
    m.carry("helmet", 0, AT.CHEST, [0, 0.700, 0.050], kit.euler(_q, 0, -0.30, 0), 0.62, { pole: [.24, -.86, .88] });
    yield 0.60;
    m.carry("helmet", 0, AT.CHEST, [0.02, 0.300, 0.420], kit.euler(_q, 0, 0.35, 0), 0.55, { pole: [.54, -.92, .21] });
    yield 0.52;
    m.shake(2, 0.10, 0.6);
    if (m.holdsGlove(1)) {
      yield* this.intoHelmet();
      return;
    }
    m.rest(1, 0.6);
    m.carry("helmet", 0, AT.CHEST, [0.300, -0.225, 0.075], kit.euler(_q, 0.5, 0.15, 0), 0.65);
    yield 0.55;
  }
  *hoodOff() {
    const m = this.m;
    this.mark("balaclava off");
    m.hand(1, AT.HEAD, [-0.012, 0.010, 0.108], [0.55, 0.65, -0.25], [0.1, 0.2, -1], 0.66, { grip: "tips", pole: [-1, -0.8, 0.1], arc: [-0.07, 0, 0.26] });
    yield 0.66;
    m.sNod.v -= 0.4;
    m.hood.to(0, 0.66);
    m.hand(1, AT.HEAD, [-0.020, 0.260, 0.060], [0.6, 0.5, -0.5], [0.1, -0.5, -0.9], 0.62, { grip: "fist", pole: [-1, -0.4, 0.2] });
    yield 0.52;
    m.show("cloth", AT.HAND_R, m.inHand(1, 0.095, 0.02), axisQ(_q, 1, 0, 0, 0));
    yield 0.16;
    m.shake(2, 0.14, 0.6);
    m.rest(1, 0.8, { grip: "fist", arc: [-0.08, 0, 0.24] });
    yield 0.8;
    if (m.props.helmet.f === AT.HAND_L) yield* this.intoHelmet();
    if (!m.props.cloth.on && this.r() < 0.7) {
      m.hand(1, AT.HEAD, [-0.030, 0.225, 0.050], [0.5, 0.2, -0.8], [0.1, -1, -0.1], 0.66, { grip: "open", pole: [-1, 0, 0.3], arc: [-0.10, 0, 0.24] });
      yield 0.66;
      for (let k = 0; k < 3; k++) {
        m.hand(1, AT.HEAD, [k % 2 ? -0.030 : -0.050, 0.220, k % 2 ? 0.060 : -0.030], [0.5, 0.2, -0.8], [0.1, -1, -0.1], 0.22, { grip: "open", pole: [-1, 0, 0.3] });
        yield 0.22;
      }
      m.rest(1, 0.7);
      yield 0.4;
    }
  }

  // ---- what comes after
  *after() {
    const m = this.m, st = this.st, r = this.r;
    st.phase = "clear";
    m.limp = this.badLeg;
    st.wants = "marshal";
    this.looks = null;
    if (this.cond === "winded" || this.cond === "dizzy") {
      yield* this.sitDown();
    }
    else {
      if (this.helper(25) || r() < 0.35) {
        const h = this.helper(25);
        if (h) {
          this.look(h.x, m.y + 1.6, h.z, 5);
          this.face = Math.atan2(h.x - m.x, h.z - m.z);
        }
        yield this.s(0.5);
        yield* this.thumb(this.free(1) ? 1 : 0);
        this.face = null;
      }
      if (!this.fire) {
        if (this.o.other(this)) yield* this.askOther();
        if (r() < 0.78 && !this.badLeg) yield* this.inspect();
      }
    }
    yield* this.toSafety();
    st.wants = "ride";
    yield* this.wait4ride();
    yield* this.getIn();
  }
  /** Down beside the front wheel until somebody has had a look. */
  /** The forearm over the raised knee, the hand hanging. */
  knee(k, d) {
    const e = k ? -1 : 1;
    if (this.free(k)) this.m.hand(k, k ? AT.KNEE_R : AT.KNEE_L, [-e * 0.02, 0.047, 0.175], [-e * 0.2, -0.45, 0.88], [0, -0.88, -0.45], d, { grip: "soft", pole: [e, -0.7, -0.3] });
  }
  /** Nobody sits still: head down for a moment, a look at the car, a hand to the visor, a leg stretched out. */
  /** The hand across the visor, or over the face once the helmet is off. */
  *wipe(k) {
    const m = this.m, e = k ? -1 : 1, on = m.props.helmet.f === AT.HEAD, z = on ? 0.200 : 0.120, y = on ? 0.070 : 0.085;
    const at = (x, d, back = 0) => m.hand(k, AT.HEAD, [e * x, y, z - back], [-e * 0.88, 0.42, 0.10], [-e * 0.25, -0.05, -1], d, { grip: "flat", pole: [e, -0.7, 0.2] });
    m.bend(0.26, 0, 0, 0.6);
    at(0.090, 0.62, 0.035);
    yield 0.64;
    at(-0.030, 0.36);
    yield 0.38;
    at(0.080, 0.30, 0.030);
    yield 0.32;
    if (this.sitting) this.knee(k, 0.7); else m.rest(k, 0.7);
    m.bend(0.16, 0, 0, 0.8);
    yield 0.7;
  }
  *settle(g) {
    const m = this.m,
      r = this.r,
      k = this.cond === "winded" && this.free(1) ? 0 : r() < 0.5 ? 0 : 1,
      e = k ? -1 : 1,
      a = [0, 5, 1, 3, 0, 2, 4][this.idles++ % 7]; // breath first, then the visor: never the same twice running
    if (a === 5 && this.free(k)) yield* this.wipe(k);
    else if (a === 0) {
      m.bend(0.40, 0, 0, 0.9);
      m.lookAt(AT.PELVIS, 0, 0, 0.7, 2.5);
      yield 1.5 + r();
      m.bend(0.16, 0, 0, 1.0);
      m.lookAt(AT.PELVIS, 0.4 * e, 0.6, 2, 2.2);
      yield 1.1;
    }
    else if (a === 1) {
      m.lookAt(AT.CAR, 0, 0.4, 1.0, 2.4);
      m.bend(0.12, 0, -e * 0.10, 0.8);
      yield 1.5;
      m.shake(2, 0.16, 1.3);
      yield 1.6;
      m.bend(0.18, 0, 0, 0.8);
      m.lookAt(AT.PELVIS, 0, 0.2, 1.6, 2.2);
      yield 0.6;
    }
    else if (a === 2 && this.free(k)) {
      m.hand(k, AT.HEAD, [e * 0.045, 0.045, 0.185], [-e * 0.8, 0.5, -0.1], [0, 0, -1], 0.6, { grip: "soft", pole: [e, -0.7, 0.2] });
      m.bend(0.26, 0, 0, 0.6);
      yield 0.75;
      m.nod(1, 0.08, 0.5);
      yield 0.5;
      this.knee(k, 0.7);
      m.bend(0.16, 0, 0, 0.8);
      yield 0.8;
    }
    else if (a === 3) {
      const y = g[k].yaw, far = m.feet[k].wp;
      const d = Math.hypot(far[0] - g[k].x, far[2] - g[k].z) > 0.12 ? 0 : 0.17;
      m.foot(k, AT.WORLD, [g[k].x + Math.sin(y) * d, g[k].y, g[k].z + Math.cos(y) * d], y, 0.7, { pitch: d ? -0.22 : 0, arc: [0, 0.05, 0] });
      m.bend(d ? 0.08 : 0.18, 0, 0, 0.8);
      yield 1.5;
    }
    else {
      m.sDrop.v -= 0.10;
      m.bend(0.24, e * 0.06, 0, 1.0);
      m.lookAt(AT.PELVIS, e * (0.8 + r()), 0.5, 2, 2.2);
      yield 1.4;
      m.bend(0.14, 0, 0, 1.0);
      yield 0.9;
    }
  }
  *sitDown() {
    const m = this.m, s = this.side, st = this.st;
    st.wants = "medic";
    m.air.to(1, 1);
    if (this.cond === "winded") this.ribs(0.6); else m.tilt.to(0.12, 0.8);
    this.at(s * 1.99, 0, 1.30);
    const x = _u[0], z = _u[2], here = this.fire || this.fromCar(m.x, m.z) > 5; // he does not walk back to the fire to sit down
    const there = !here && this.o.space().clear(x, z, 0.3, BODY_ID + this.slot) && (yield* this.walkTo(x, z, 0.85));
    if (here) {
      const T = this.o.where(m.x, m.z);
      yield* this.turnTo(m.x - T.ox * 5, m.z - T.oz * 5);
    } else {
      this.at(s * 6, 0, 1.30);
      yield* this.turnTo(_u[0], _u[2]);
    }
    this.mark("sits down");
    const b = there ? 0.62 : 0.40, i = this.free(1) ? 1 : 0, sg = i ? -1 : 1;
    this.plant(0, 0, 0.3);
    m.bend(0.35, 0, 0, 0.6);
    this.hips(0, 0.24, 0.52, 0.45, 0.75);
    yield 0.60;
    {
      const y = m.yaw, cx = Math.cos(y) * sg, cz = -Math.sin(y) * sg, bk = b + 0.10;
      if (this.free(i)) m.hand(i, AT.WORLD, [m.x - Math.sin(y) * bk + cx * 0.32, m.y + 0.030, m.z - Math.cos(y) * bk + cz * 0.32], [Math.sin(y) * -0.4 + cx, 0, Math.cos(y) * -0.4 + cz], [0, -1, 0], 0.92, { grip: "flat", arc: [cx * 0.24, 0.07, cz * 0.24], pole: [sg * 0.6, 0.3, -1] });
    }
    yield 0.12;
    this.knee(1 - i, 0.75);
    yield 0.10;
    this.hips(0, b, 0.135, -0.10, 0.75);
    m.bend(0.16, 0, 0, 0.8);
    yield 0.8;
    const g = m.gait;
    for (let k = 0; k < 2; k++) {
      const y = g[k].yaw;
      m.foot(k, AT.WORLD, [g[k].x + Math.sin(y) * (k ? 0.10 : -0.04), g[k].y, g[k].z + Math.cos(y) * (k ? 0.10 : -0.04)], y, 0.6, { pitch: k ? -0.10 : 0, arc: [0, 0.04, 0] });
    }
    for (let k = 0; k < 2; k++) {
      const e = k ? -1 : 1;
      if (this.cond === "winded" && k === i) m.hand(k, AT.CHEST, [-e * 0.02, -0.045, 0.150], [-e * 0.9, -0.25, 0.1], [0, 0, -1], 0.8, { grip: "soft", pole: [e, -0.6, -0.3], arc: [e * 0.26, 0, 0.08] }); else this.knee(k, 0.8);
    }
    this.sitting = true;
    this.idles = 0;
    m.lookAt(AT.PELVIS, 0, 0.05, 0.9, 2.5);
    yield 0.8;
    let t = 0;
    const most = 9 + 6 * this.r();
    while (t < most) {
      const h = this.helper(3.5);
      if (h) {
        this.look(h.x, m.y + 1.2, h.z, 3);
        yield 1.2;
        m.nod(2, 0.10, 0.9);
        yield 1.6;
        this.seen = (this.seen ?? 0) + 2.8;
        if (this.seen > 5.5) break;
        t += 0;
      } else {
        const was = this.time;
        yield* this.settle(g);
        t += this.time - was;
      }
    }
    this.mark("gets up");
    st.wants = "marshal";
    m.air.to(0.5, 3);
    m.tilt.to(0, 1);
    this.sitting = false;
    m.bend(0.55, 0, 0, 0.6);
    for (let k = 0; k < 2; k++) {
      const e = k ? -1 : 1;
      if (this.free(k)) m.hand(k, k ? AT.KNEE_R : AT.KNEE_L, [e * 0.01, 0.085, -0.03], [-e * 0.25, -0.2, 1], [0, -1, -0.1], 0.5, { grip: "flat", pole: [e, 0.1, -0.5] });
      m.foot(k, AT.WORLD, [g[k].x - Math.sin(g[k].yaw) * 0.10, g[k].y, g[k].z - Math.cos(g[k].yaw) * 0.10], g[k].yaw, 0.5, { arc: [0, 0.04, 0] });
    }
    yield 0.5;
    this.hips(0, 0.22, 0.50, 0.55, 0.8);
    yield 0.75;
    m.onFeet(1.0);
    m.bend(0.08, 0, 0, 1.0);
    this.arms(0.9);
    if (this.cond === "winded") this.ribs(0.9);
    yield 1.1;
    this.face = null;
  }
  ribs(d) {
    const m = this.m, i = this.free(1) ? 1 : 0, s = i ? -1 : 1;
    m.hand(i, AT.CHEST, [s * 0.105, -0.055, 0.120], [-s * 0.75, -0.3, 0.35], [-s * 0.4, 0, -1], d, { grip: "soft", pole: [s, -0.6, -0.4] });
    m.bend(0.16, -s * 0.05, 0, d);
  }
  /** Two cars came together: go over and ask, or show that all is well. */
  *askOther() {
    const other = this.o.other(this), m = this.m;
    if (!other) return;
    const o = other.st;
    this.look(o.x, m.y + 1.5, o.z);
    yield this.s(0.8);
    if (this.asked || other.asked || Math.hypot(o.x - m.x, o.z - m.z) > 30) { return; }
    const dx = m.x - o.x, dz = m.z - o.z, d = Math.hypot(dx, dz) || 1;
    let x = o.x + dx / d * 1.7, z = o.z + dz / d * 1.7;
    if (o.seated) {
      // A radial approach from behind can end at the rear tyre. Leave
      // room for the last stride beside the cockpit, on the nearer free side.
      const nx = Math.cos(other.carYaw), nz = -Math.sin(other.carYaw);
      const side = dx * nx + dz * nz >= 0 ? 1 : -1, sp = this.o.space();
      for (const s of [side, -side]) {
        x = o.x + nx * s * 1.8;
        z = o.z + nz * s * 1.8;
        if (sp.clear(x, z, 0.5, BODY_ID + this.slot)) break;
        if (s !== side) return;
      }
    }
    this.asked = true;
    this.mark("goes to ask");
    const way = this.walkTo(x, z, 1.6, 0.25);
    let step = way.next();
    for (; !step.done; step = way.next()) {
      if (Math.hypot(o.x - m.x, o.z - m.z) < 1.6) break; // the other one is walking too: near enough
      yield step.value;
    }
    this.vel[0] = this.vel[1] = 0;
    if (!step.done || step.value) {
      yield* this.turnTo(o.x, o.z);
      this.look(o.x, m.y + 1.5, o.z);
      const i = this.free(1) ? 1 : 0, s = i ? -1 : 1;
      m.hand(i, AT.CHEST, [s * 0.26, 0.06, 0.46], [-s * 0.15, 0.25, 1], [0, 1, -0.2], 0.5, { grip: "open" });
      yield 0.9;
      other.asks = this;
      m.nod(2, 0.12, 0.9);
      yield 1.6;
      m.rest(i);
      yield 0.4;
    }
  }
  /** Behind the barrier, quickly, and never across the road. */
  *toSafety() {
    const m = this.m, T = this.o.where(m.x, m.z), st = this.st;
    this.mark("looks for traffic");
    this.look(m.x - T.fx * 40, m.y + 1, m.z - T.fz * 40, 6);
    yield 0.7;
    this.look(m.x + T.fx * 40, m.y + 1, m.z + T.fz * 40, 6);
    yield 0.5;
    this.wall = null;
    m.lookFree(4);
    st.phase = "walks off";
    for (let k = 0; k < 3 && !this.wall; k++) {
      const b = this.heads = this.o.barrier(m.x, m.z, this.slot, this.fire ? this.pos : null);
      if (!b || !b.behind && this.fromCar(b.fx, b.fz) < FAR_ENOUGH) break;
      this.mark("walks to the barrier");
      if (yield* this.walkTo(b.fx, b.fz, this.sev > 0.6 ? 1.5 : 1.75, 0.10)) {
        this.wall = b;
        if (b.behind) yield* this.overBarrier(b);
      } else yield 1;
    }
    if (!this.behind) {
      this.wall = this.heads = this.fromCar(m.x, m.z) < FAR_ENOUGH ? null : this.wall;
      for (let k = 0; k < 3 && !this.safeHere(); k++) {
        this.mark("walks off the road");
        const L = this.o.safe(m.x, m.z, this.slot, this.pos);
        let S = null, far = 1e9;
        for (let i = 0; i < L.length && i < 72 && far; i++) { // a few at a time: looking for a way takes a moment
          const [, px, pz] = L[(i + k * 7) % L.length], long = this.length(this.route(px, pz)), more = Math.max(0, long - Math.hypot(px - m.x, pz - m.z) * 1.25 - 2);
          if (long && more < far) { // not one that he only gets to by a long way round
            far = more;
            S = { x: px, z: pz };
          }
          if (i % 3 === 2) yield 0;
        }
        if (!S) break;
        this.wall = null;
        // Anticipate contact in open traffic, away from the deliberate
        // close reaches at a door, a wall or a helper.
        this.crossing = true;
        const reached = yield* this.walkTo(S.x, S.z, 1.6, 0.2);
        this.crossing = false;
        this.yielding = -1;
        if (this.passing) this.turnShoulders(0);
        if (!reached) yield 1;
      }
    }
    st.safe = this.safeHere();
    this.mark(st.safe ? "safe" : "keeps his helmet on");
    const t = this.o.where(m.x, m.z);
    yield* this.turnTo(m.x - t.ox * 5, m.z - t.oz * 5);
  }
  /** How long the way of `n` points is that has just been found. */
  length(n) {
    let l = 0, x = this.m.x, z = this.m.z;
    for (let i = 0; i < n; i++) {
      l += Math.hypot(this.points[i * 2] - x, this.points[i * 2 + 1] - z);
      x = this.points[i * 2];
      z = this.points[i * 2 + 1];
    }
    return l;
  }
  fromCar(x, z) { return Math.hypot(x - this.pos[0], z - this.pos[2]); }
  /** Behind a barrier, or well away from the wreck and from the road: only there does anybody take the helmet off. */
  safeHere() {
    const m = this.m, w = this.o.where(m.x, m.z);
    return this.behind || this.fromCar(m.x, m.z) > FAR_ENOUGH - 0.8 && (w.lat > w.hw + 1.5);
  }
  /** Its top above the ground he stands on: the two sides are seldom level. */
  high(b) { return b.top - this.m.y; }
  /** Over the barrier again to the road side, further along if a wreck or a vehicle stands there now. */
  *back(gx = NaN, gz = NaN) {
    const b0 = this.wall, m = this.m, T = { ...this.o.where(m.x, m.z) }, sp = this.o.space();
    for (let k = 0; k < 3; k++) {
      for (const e of [0, 2.5, -2.5, 5, -5, 8, -8]) {
        const b = e ? this.o.barrier(b0.x + b0.nx * 1.6 + T.fx * e, b0.z + b0.nz * 1.6 + T.fz * e, this.slot) : b0;
        if (!b?.behind) continue;
        const f = b.depth / 2 + 0.40, g = b.depth / 2 + 0.36;
        if (!sp.clear(b.x + b.nx * f, b.z + b.nz * f, 0.32, BODY_ID + this.slot)) continue;
        if ((yield* this.walkTo(b.x - b.nx * g, b.z - b.nz * g, 1.2, 0.12)) && (yield* this.overBarrier({ ...b, nx: -b.nx, nz: -b.nz }, { behind: false }))) {
          this.behind = false;
          return true;
        }
      }
      if (Number.isFinite(gx) && Number.isFinite(gz)) {
        const cross = this.o.crossing(m.x, m.z, gx, gz, this.slot, this.fire ? this.pos : null);
        if (cross && (yield* this.walkTo(cross.fx, cross.fz, 1.25, 0.12, true)) && (yield* this.overBarrier(cross, { behind: false, careful: true }))) {
          this.behind = false;
          this.wall = null;
          return true;
        }
      }
      yield 1.5;
    }
    return false;
  }
  /** Back to it, look over, mount the crest with hands braced, swing legs cleanly over (tucked tighter in tire-stack gaps), and step down. False if there is no room. */
  *overBarrier(b, opts = {}) {
    // nobody jumps onto somebody else: a step along the barrier if the far side is taken, or a moment's patience
    const sp = this.o.space(), me = BODY_ID + this.slot;
    const tight = !!b.tight;
    const edgeMargin = tight ? 0.36 : 0.45;
    const minSwing = tight ? 0.38 : 0.80;
    const farClear = tight ? 0.30 : 0.36;
    let found = null;
    for (let k = 0; k < 8 && !found; k++) {
      for (const d of [0, 0.8, -0.8, 1.6, -1.6]) {
        if (found || Math.abs(b.a + d) > b.half - edgeMargin) continue;
        const x = b.x + b.ax * d, z = b.z + b.az * d, f = b.depth / 2 + 0.40;
        if (this.o.swing(x, z, b.top, k > 3 ? (tight ? 0.38 : 0.45) : minSwing) && sp.clear(x - b.nx * f, z - b.nz * f, farClear, me) && (!d || sp.clear(x + b.nx * f, z + b.nz * f, 0.30, me))) found = { ...b, x, z, a: b.a + d };
      }
      if (!found) yield 0.5;
    }
    if (!found) return false; // no room on the far side: he stays on this one
    if (found.a !== b.a) {
      const f = b.depth / 2 + 0.40;
      if (yield* this.walkTo(found.x + b.nx * f, found.z + b.nz * f, 1.0, 0.10)) {
        if (this.wall === b) this.wall = found;
        b = found;
      }
    }
    const m = this.m, h = this.high(b), sg = (i) => (i ? -1 : 1), T = (t) => this.s(t) * (opts.careful ? 1.08 : 1);
    const y0 = Math.atan2(b.nx, b.nz), mx = b.x, mz = b.z, top = m.y + h;
    const X = (f, l) => [mx + b.nx * f + Math.cos(y0) * l, mz + b.nz * f - Math.sin(y0) * l], at = X(0, 0);
    const F = X(-b.depth / 2 - 0.34, 0), gy = this.o.ground(F[0], F[1]);
    this.look(mx, top + 0.05, mz, 5);
    yield* this.turnTo(m.x + b.nx, m.z + b.nz);
    this.mark("over the barrier");
    this.spot = [at[0], at[1], 0.75]; /* both sides of it are his until he is down */
    this.plant(0.35, 0.35, 0.3);
    const handSpan = tight ? 0.21 : 0.27;
    for (let i = 0; i < 2; i++) {
      const p = X(b.depth * 0.2, sg(i) * handSpan);
      if (this.free(i)) m.hand(i, AT.WORLD, [p[0], top + 0.004, p[1]], [-b.nx * 0.4 + Math.cos(y0) * sg(i) * 0.6, 0, -b.nz * 0.4 - Math.sin(y0) * sg(i) * 0.6], [0, -1, 0], T(0.5), { grip: "flat", pole: [sg(i) * 0.6, 0.1, -1] });
    }
    this.hips(0, -0.05, 0.80, 0.18, T(0.45));
    yield T(0.46);
    const seat = (yaw, d, f = 0, up = 0.05) => {
      const p = X(f, 0);
      m.pelvis(AT.WORLD, [p[0], top + 0.115, p[1]], yaw, -0.08, 0, d, { arc: [0, up, 0] });
    };
    seat(y0, T(0.55), 0, 0.05 + clamp(h - 0.75, 0, 0.4) * 0.8);
    m.bend(0.16, 0, 0, T(0.5));
    for (let i = 0; i < 2; i++) m.foot(i, AT.PELVIS, [sg(i) * 0.10, -0.42, 0.42], 0, T(0.5), { pitch: 0.2 });
    yield T(0.60);
    // Once the hand goes into the lap it moves with the pelvis. Let the
    // weight settle on the rail first, especially when climbing uphill.
    while (!m.hips.done) yield 0;
    const way = this.r() < 0.5 ? 1 : -1;
    const tuckZ = tight ? 0.36 : 0.50, tuckStep = tight ? 0.03 : 0.04;
    m.bend(-0.10, 0, 0, T(0.4));
    for (let i = 0; i < 2; i++) m.foot(i, AT.PELVIS, [sg(i) * 0.09, -0.02, tuckZ + tuckStep * i], 0, T(0.42) + 0.10 * i, { pitch: 0.15, knee: [sg(i) * 0.12, 1, 0.25] });
    const lean = way > 0 ? 1 : 0,
      lap = (i) => this.free(i) && m.hand(i, AT.PELVIS, [sg(i) * 0.20, 0.25, 0.30], [-sg(i) * 0.2, 0.75, 0.6], [-sg(i), 0, 0], T(0.42), { grip: "soft", pole: [sg(i) * 0.9, -0.2, -0.6] });
    lap(1 - lean);
    yield T(0.36);
    this.look(F[0], gy, F[1], 5);
    seat(y0 + way * Math.PI * 0.5, T(0.45));
    lap(lean);
    yield T(0.40);
    seat(y0 + way * Math.PI, T(0.45));
    yield T(0.42);
    const yb = y0 + way * Math.PI;
    for (let i = 0; i < 2; i++) {
      const p = X(-b.depth / 2 - 0.36, -sg(i) * 0.10);
      m.foot(i, AT.WORLD, [p[0], this.o.ground(p[0], p[1]), p[1]], yb, T(0.48), { arc: [-b.nx * 0.12, 0.10, -b.nz * 0.12] });
    }
    const dn = clamp(top - gy - 0.745, 0, 0.6);
    m.pelvis(AT.WORLD, [F[0] + b.nx * 0.05, gy + 0.86, F[1] + b.nz * 0.05], yb, 0.15, 0, T(0.55), { arc: [-b.nx * 0.3 * dn, 0.5 * dn, -b.nz * 0.3 * dn] });
    m.bend(0.12, 0, 0, T(0.5));
    yield T(0.56);
    m.onFeet(0.5);
    this.face = null;
    this.arms();
    m.bend(0.03);
    yield 0.5;
    this.behind = opts.behind ?? true;
    this.spot = null;
    return true;
  }
  /** Out of the helmet, and then the wait: everybody has their own way. */
  *wait4ride() {
    const m = this.m, r = this.r, st = this.st;
    st.phase = "waits";
    const bare = r() < 0.82;
    if (this.ride && !this.ride.patient) return;
    if (st.safe && r() < 0.8) yield* this.gloves();
    if (st.safe && bare && !this.ride) {
      // The same face when the player has walked clear unaided. Never put
      // a celebratory expression on a patient or another team's driver.
      if (this.info.byPlayer && this.cond === "ok" && this.fig && this.o.playerPortrait) {
        this.fig.dress(this.team, 27);
        this.fig.setPortrait(this.o.playerPortrait());
      }
      yield* this.helmetOff();
      if (r() < 0.88) yield* this.hoodOff();
      if (this.behind && this.wall) yield* this.setDown();
    }
    if (this.o.crowdNear(m.x, m.z) && r() < 0.8) {
      const c = this.o.crowdNear(m.x, m.z);
      this.look(c.x, c.y, c.z);
      yield* this.turnTo(c.x, c.z);
      if (r() < 0.5) yield* this.clap(); else yield* this.wave();
      this.o.crowdLife?.notify?.("driver_ok", { pos: { x: m.x, y: m.y, z: m.z }, unhurt: UNHURT[this.cond] ?? 0 });
      this.face = null;
    }
    let k = Math.floor(r() * 4), last = -1;
    while (!this.ride || this.ride.patient > this.time) {
      const T = this.o.where(m.x, m.z);
      this.face = Math.atan2(-T.ox, -T.oz);
      st.phase = "watches";
      let act = k++ % 4;
      if ((act === 2 && !(this.wall && this.behind)) || (act === 3 && this.wall)) act = last === 1 ? 0 : 1;
      last = act;
      this.mark(["arms folded", "hands on hips", "leans on the barrier", "paces"][act]);
      if (act === 2) yield* this.leanOn(this.wall); else if (act < 2) this._pose(act); 
      this.front = this.face;
      const start = this.time, long = 7 + 7 * r(), fx = T.fx, fz = T.fz;
      let next = start + 1.2 + 1.8 * r(), way = r() < 0.5 ? 1 : -1;
      while (this.time - start < long && (!this.ride || this.ride.patient > this.time)) {
        const c = this.o.passing(m.x, m.z);
        if (c) {
          this.look(c.x, c.y + 0.4, c.z, 7);
          if (c.player && !this.gesture && this.o.pushedBy(this) && c.d < 45) {
            yield* this.protest(c.x, c.z);
            break;
          }
        } else if (r() < 0.02) m.lookFree(3);
        if (this.asks) {
          this.asks = null;
          yield* this.thumb(this.free(1) ? 1 : 0);
          break;
        }
        if (this.time >= this.roomAt) {
          this.roomAt = this.time + 1;
          const o = this.o.close(this, 1.3);
          if (o) {
            yield* this.makeRoom();
            way = (m.x - o.m.x) * fx + (m.z - o.m.z) * fz > 0 ? 1 : -1;
            if (!this.leaning) {
              this.face = this.front;
              this._pose(act);
            }
          }
        }
        if (act === 3) {
          this.arms();
          m.lookFree(4);
          const px = m.x + fx * 1.7 * way, pz = m.z + fz * 1.7 * way;
          if (!this.o.space().clear(px, pz, 0.65, BODY_ID + this.slot) || !(yield* this.walkTo(px, pz, 0.85, 0.2))) next = Math.min(next, this.time);
          way = -way;
          if (r() < 0.6) {
            this.look(this.pos[0], this.pos[1] + 0.4, this.pos[2], 3.5);
            yield 0.5 + r();
          }
        }
        if (this.time >= next && !c) {
          yield* this.habit(act);
          next = this.time + (act === 2 ? 0.5 + 1.4 * r() : 1.0 + 2.2 * r());
        }
        yield 0.1;
      }
      if (this.leaning) {
        this.leaning = false;
        m.onFeet(0.7);
        m.bend(0.03);
        this.arms();
        yield 0.7;
      } else this.arms();
      yield 0.3;
    }
  }
  _pose(act) {
    const m = this.m;
    if (act === 0 && this.free(0) && this.free(1)) this.folded(); else if (act === 1) this.onHips(); else if (act === 2 && this.leaning) this._rail(this.wall); else {
      this.arms();
      if (act === 0) m.weightTo = m.weightTo > 0 ? -1 : 1;
    }
  }
  /** The other driver needs this place: a few steps back, still facing him. */
  *makeRoom() {
    const m = this.m, o = this.o.close(this, 1.3).m, a0 = Math.atan2(m.x - o.x, m.z - o.z), sp = this.o.space();
    for (const d of [2.1, 1.7]) for (const da of [0, 0.5, -0.5, 1, -1, 1.5, -1.5]) {
      const x = o.x + Math.sin(a0 + da) * d, z = o.z + Math.cos(a0 + da) * d;
      if (!sp.clear(x, z, 0.45, BODY_ID + this.slot)) continue;
      if (this.leaning) {
        this.leaning = false;
        m.onFeet(0.5);
        m.bend(0.03);
      }
      this.arms();
      this.look(o.x, m.y + 1.4, o.z, 5);
      if (yield* this.walkTo(x, z, 1.1, 0.2)) {
        yield* this.turnTo(o.x, o.z);
        return;
      }
    }
  }
  /** Nobody is a statue while he waits: something small every few seconds, and the hands go back to where they were. */
  *habit(act) {
    const m = this.m,
      r = this.r,
      both = this.free(0) && this.free(1),
      i = this.free(1) ? 1 : 0,
      s = i ? -1 : 1,
      lean = act === 2,
      b = lean ? 0.20 : 0.03,
      c = this.pos,
      h = this.helper(4);
    let k = Math.floor(r() * 8);
    if (k === this.lastHabit) k = (k + 3) % 8;
    this.lastHabit = k;
    this.quiet = true;
    if (k === 5 && (!both || lean || this.told || this.o._solid(m.x, m.z, 0.7, m.y + 1.15))) k = 1;
    if (k === 7 && (!both || lean || this.unhelmed)) k = 4;
    if (k === 2 && (lean || this.badLeg || this.o._solid(m.x + Math.sin(m.yaw) * 0.6, m.z + Math.cos(m.yaw) * 0.6, 0.35))) k = 0;
    if (k === 3 && !(this.unhelmed && m.hood.v < 0.2 && this.free(1) && !m.props.cloth.on)) k = 6;
    if (lean && this.free(1) && (k === 1 || k === 4) && r() < 0.6) k = 8;
    if (k === 0) {
      this.look(c[0], c[1] + 0.3, c[2], 3.5);
      yield 0.8;
      m.shake(2, 0.20, 1.5);
      m.bend(b + 0.09, 0, 0, 0.7);
      yield 1.5;
      m.bend(b, 0, 0, 0.8);
      yield 0.3;
    } // that could have gone better
    else if (k === 1) {
      m.lookAt(AT.PELVIS, 0.3 * (r() - 0.5), -0.5, 0.75, 3);
      m.air.to(1.25, 0.5);
      m.sLean.v -= 0.35;
      yield 0.9;
      m.air.to(0.5, 2);
      m.bend(b + 0.11, 0, 0, 0.9);
      yield 1.3 + r();
      m.lookFree(3);
      m.bend(b, 0, 0, 0.8);
      yield 0.5;
    } // a deep breath, and the eyes on the ground
    else if (k === 2) {
      this.arms(0.45);
      yield 0.35;
      yield* this.kick();
      this._pose(act);
      yield 0.5;
    }
    else if (k === 3) {
      m.hand(1, AT.HEAD, [-0.030, 0.225, 0.050], [0.5, 0.2, -0.8], [0.1, -1, -0.1], 0.7, { grip: "open", pole: [-1, 0, 0.3], arc: [-0.10, 0, 0.24] });
      m.lookAt(AT.PELVIS, 0, 0.1, 1.2, 3);
      yield 0.72;
      for (let n = 0; n < 3; n++) {
        m.hand(1, AT.HEAD, [n % 2 ? -0.030 : -0.050, 0.220, n % 2 ? 0.060 : -0.040], [0.5, 0.2, -0.8], [0.1, -1, -0.1], 0.26, { grip: "open", pole: [-1, 0, 0.3] });
        yield 0.27;
      }
      m.rest(1, 0.6, { arc: [-0.10, 0, 0.24] });
      m.lookFree(4);
      yield 0.62;
      this._pose(act);
      yield 0.6;
    }
    else if (k === 5) { // two cars, shown with two flat hands
      this.told = true;
      if (h) {
        this.look(h.x, m.y + 1.6, h.z, 5);
        this.face = Math.atan2(h.x - m.x, h.z - m.z);
        yield 0.5;
      }
      const car = (n, x, z, turn, d, up = 0) => m.hand(n, AT.CHEST, [x, -0.03 + up, z], [turn, 0, 1], [0, -1, 0], d, { grip: "flat", pole: [n ? -1 : 1, -0.9, -0.2] });
      m.lookAt(AT.CHEST, 0, 0, 0.45, 4);
      car(1, -0.20, 0.30, 0.1, 0.6);
      car(0, 0.13, 0.36, 0, 0.65);
      yield 0.9;
      car(1, 0.005, 0.42, 0.35, 0.55);
      car(0, 0.13, 0.40, 0, 0.55);
      yield 0.5;
      car(0, 0.27, 0.42, 0.6, 0.4);
      m.sLean.v += 0.2;
      yield 0.7;
      if (h) this.look(h.x, m.y + 1.6, h.z, 5); else this.look(c[0], c[1] + 0.3, c[2], 4);
      for (let n = 0; n < 2; n++) {
        const e = n ? -1 : 1;
        m.hand(n, AT.CHEST, [e * 0.36, -0.02, 0.30], [e * 0.45, 0.15, 0.85], [0, 1, 0.1], 0.45, { grip: "open", pole: [e * 0.5, -1, -0.3], shrug: 0.5 });
      }
      m.nod(1, 0.08, 0.6);
      yield 1.2;
      this._pose(act);
      this.face = null;
      yield 0.8;
    } else if (k === 7) {
      yield* this.helmetHold();
      this._pose(act);
      yield 0.6;
    }
    else if (k === 8) { // half up from the barrier, an open hand toward the wreck, and down again
      this.look(c[0], c[1] + 0.3, c[2], 4);
      m.bend(0.06, 0, -0.10, 0.6);
      m.hand(1, AT.CHEST, [-0.24, 0.10, 0.46], [0.10, 0.25, 1], [0.1, 1, -0.2], 0.5, { grip: "open", pole: [-0.8, -1, -0.1], arc: [0, 0.06, 0] });
      yield 0.75;
      m.shake(1.5, 0.16, 1.0);
      m.hand(1, AT.CHEST, [-0.30, 0.02, 0.42], [-0.05, 0.05, 1], [0.1, 1, -0.1], 0.35, { grip: "open", pole: [-0.8, -1, -0.1] });
      yield 0.9;
      m.bend(b, 0, 0, 0.8);
      this._pose(act);
      yield 0.8;
    }
    else if (k === 4) {
      const T = this.o.where(m.x, m.z), e = r() < 0.5 ? 1 : -1;
      this.look(m.x + T.fx * 30 * e, m.y + 1.2, m.z + T.fz * 30 * e, 4);
      if (!lean) this.face = m.yaw + clamp(wrap(Math.atan2(T.fx * e, T.fz * e) - m.yaw), -0.6, 0.6);
      m.bend(b, 0, 0.12 * e, 0.8);
      yield 1.6 + r();
      m.lookFree(3);
      m.bend(b, 0, 0, 0.8);
      yield 0.4;
    } // something is coming down the road
    else {
      const e = r() < 0.5 ? 1 : -1;
      m.weightTo = e;
      m.weightT = 0;
      if (!lean) this.face = m.yaw + 0.38 * (Math.abs(wrap(m.yaw + 0.38 * e - this.front)) > 0.7 ? -e : e);
      m.bend(lean ? b - 0.09 : b, (lean ? -0.10 : -0.07) * e, (lean ? 0.16 : 0.05) * e, 0.9);
      if (h) {
        this.look(h.x, m.y + 1.6, h.z, 4);
        yield 0.9;
        m.nod(2, 0.10, 0.9);
      } else m.lookAt(AT.PELVIS, 0.8 * e, 0.5, 1.5, 2.5);
      yield 1.3;
      m.bend(b, 0, 0, 1.0);
      yield 0.4;
    }
    this.quiet = false;
  }
  /** The helmet finds a place on the barrier. */
  *setDown() {
    const m = this.m, b = this.wall, p = m.props.helmet;
    if (p.f !== AT.HAND_L) return;
    yield* this.turnTo(m.x + b.nx, m.z + b.nz);
    this.mark("puts the helmet down");
    const l = 0.22,
      top = m.y + this.high(b) + 0.135,
      y = Math.atan2(b.nx, b.nz),
      x = b.x + Math.cos(y) * l,
      z = b.z - Math.sin(y) * l;
    m.carry("helmet", 0, AT.WORLD, [x, top, z], kit.euler(_q, y + 0.3, 0, 0), 0.85);
    m.bend(clamp(0.71 + (0.8 - this.high(b)) * 1.8, 0.35, 0.95), 0.07, 0, 0.6);
    yield 0.95;
    m.attach("helmet", AT.WORLD);
    for (let k = 0; k < 8; k++) {
      p.p[1] += (top - p.p[1]) * 0.35;
      yield 0;
    }
    m.bend(0.03);
    m.rest(0, 0.7);
    this.face = null;
    yield 0.5;
  }
  /** Out of reach it stays where it is. */
  *fetchHelmet() {
    const m = this.m, b = this.wall, p = m.props.helmet;
    if (p.f !== AT.WORLD || !p.on || !this.unhelmed) return;
    const far = () => Math.hypot(p.wp[0] - m.x, p.wp[2] - m.z);
    this.mark("picks up the helmet");
    if (far() > 0.75) yield* this.walkTo(p.wp[0] - b.nx * (b.depth / 2 + 0.40), p.wp[2] - b.nz * (b.depth / 2 + 0.40), 1.0, 0.10);
    if (far() > 1.1) return;
    yield* this.turnTo(p.wp[0], p.wp[2]);
    this.look(p.wp[0], p.wp[1], p.wp[2]);
    m.bend(clamp(0.68 + (0.8 - this.high(b)) * 1.9, 0.30, 0.95), 0, -0.25, 0.6);
    m.hand(0, AT.HELMET, [0.140, -0.050, 0.020], [-0.12, 0.6, 0.8], [-1, 0, 0], 0.65, { grip: "open", pole: [1, -0.5, 0.1] });
    yield 0.75;
    m.attach("helmet", AT.HAND_L);
    m.grip(0, "hold", 0.1);
    m.bend(0.03, 0, 0, 0.6);
    m.carry("helmet", 0, AT.CHEST, [0.300, -0.225, 0.075], kit.euler(_q, 0.5, 0.15, 0), 0.7);
    m.lookFree(4);
    this.face = null;
    yield 0.6;
  }
  *leanOn(b) {
    const m = this.m;
    yield* this.turnTo(m.x + b.nx, m.z + b.nz);
    if (!this.free(0) || !this.free(1)) {
      this.folded();
      return;
    }
    this.plant(0, 0, 0.3);
    this.hips(0, 0.10, 0.93, 0.22, 0.8);
    m.bend(0.20, 0, 0, 0.8);
    this._rail(b);
    this.leaning = true;
    yield 0.8;
  }
  /** Both hands on the barrier, or one on the helmet that lies there. */
  _rail(b) {
    const m = this.m, y = Math.atan2(b.nx, b.nz), top = m.y + this.high(b), h = m.props.helmet;
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      if (!i && h.f === AT.WORLD && h.on) {
        m.hand(0, AT.WORLD, [h.wp[0] - b.nx * 0.03, h.wp[1] + 0.140, h.wp[2] - b.nz * 0.03], [b.nx, -0.12, b.nz], [0, -1, 0], 0.75, { grip: "soft", pole: [0.7, 0.2, -1], arc: [0, 0.12, 0] });
        continue;
      }
      m.hand(i, AT.WORLD, [b.x - b.nx * b.depth * 0.25 + Math.cos(y) * s * 0.26, top + 0.004, b.z - b.nz * b.depth * 0.25 - Math.sin(y) * s * 0.26], [b.nx * 0.8 + Math.cos(y) * s * 0.4, 0, b.nz * 0.8 - Math.sin(y) * s * 0.4], [0, -1, 0], 0.7, { grip: "flat", pole: [s * 0.6, 0.1, -1] });
    }
  }
  /** Into the medical car. If there is no way to its door he waits like anybody who waits, says so in `st.noWay`, and tries again: he is not left behind and he does not stand still. */
  *getIn() {
    const m = this.m, st = this.st;
    for (let k = 0; !this.sat; k++) {
      const R = this.ride;
      if (R) {
        st.phase = "to the car";
        this.mark("goes to the medical car");
        this.arms();
        m.lookFree(4);
        const F = this.m.frames[AT.OTHER], d = R.side ?? 1;
        let gx = m.x, gz = m.z;
        if (!this._ride() && this.ride === R) {
          F.out(_v, set(_v, R.door[0] + d * 1.35, 0, R.door[1] - 0.35));
          gx = _v[0];
          gz = _v[2];
        }
        if (this.behind && this.wall) {
          yield* this.fetchHelmet();
          if (yield* this.back(gx, gz)) this.mark("goes to the medical car");
          else if (yield* this.round(R)) this.mark("goes to the medical car");
        }
        // Even if we didn't climb out behind a wall earlier, look for a clear gap over any barrier separating us from the safety vehicle.
        if (this.ride === R && !this._ride() && !this.route(gx, gz, true)) {
          const cross = this.o.crossing(m.x, m.z, gx, gz, this.slot, this.fire ? this.pos : null);
          if (cross) {
            if (this.wall && m.props.helmet.f === AT.WORLD && m.props.helmet.on) yield* this.fetchHelmet();
            this.mark("finds a clear spot at the barrier");
            if ((yield* this.walkTo(cross.fx, cross.fz, 1.25, 0.12, true)) && (yield* this.overBarrier(cross, { behind: false, careful: true }))) {
              this.behind = false;
              this.wall = null;
              this.mark("goes to the medical car");
            }
          }
        }
        if (this.ride === R && (yield* this._aboard(R))) return;
        this.gone();
        if (this.ride === R) this.ride = null;
        st.noWay++;
        this.mark("no way to the car");
      }
      const until = this.time + (R ? 2.5 : 6), T = this.o.where(m.x, m.z);
      st.phase = "watches";
      this.face = this.front = Math.atan2(-T.ox, -T.oz);
      const act = k & 1;
      this._pose(act);
      yield 0.5;
      while (this.time < until && !(this.ride && this.time > until - 1.5)) yield* this.habit(act);
      this.face = null;
    }
  }
  /** Along the fence to where it ends, if there is a way on foot to the door from here. */
  *round(R) {
    const F = this.m.frames[AT.OTHER], d = R.side ?? 1;
    F.out(_v, set(_v, R.door[0] + d * 1.35, 0, R.door[1] - 0.35));
    if (!this.route(_v[0], _v[2], true)) return false;
    this.behind = false;
    this.wall = null;
    return true;
  }
  /** By its door: back to the seat, sit, legs in. Places are given in the vehicle's axes. False if he does not get that far. */
  *_aboard(R) {
    const m = this.m, F = m.frames[AT.OTHER], st = this.st;
    if (this._ride() || this.ride !== R) return false;
    const out = (x, y, z) => {
      F.out(_v, set(_v, x, y, z));
      return _v;
    };
    const d = R.side ?? 1, D = R.door;
    {
      out(D[0] + d * 0.50, 0, D[1] - 1.0);
      const x = _v[0], z = _v[2];
      out(D[0] + d * 0.50, 0, D[1] + 1.2);
      this.o.space().keep?.(STRIP_ID + DRIVER_SLOTS + this.slot, x, z, _v[0], _v[2], 0.95);
    } // nobody waits where this door swings and he gets in
    out(D[0] + d * 1.35, 0, D[1] - 0.35);
    yield* this.walkTo(_v[0], _v[2], 1.4, 0.3);
    if (m.props.helmet.f === AT.HAND_L) m.carry("helmet", 0, AT.CHEST, [0.10, -0.235, 0.215], kit.euler(_q, 0.9, 0.15, 0), 0.7);
    const at = () => out(D[0] + d * 0.72, 0, D[1] - 0.74); // beside the swing of the door, until it stands open and nobody is in front of it
    for (let k = 0; k < 16 && this.ride === R; k++) {
      at();
      if (this.o.space().clear(_v[0], _v[2], 0.28, BODY_ID + this.slot)) break;
      yield 0.5;
    }
    at();
    if (!(yield* this.walkTo(_v[0], _v[2], 1.1, 0.12, false)) && (at(), Math.hypot(_v[0] - m.x, _v[2] - m.z) > 3)) return false;
    out(D[0], 0, D[1]);
    yield* this.turnTo(_v[0], _v[2]);
    if (!(yield* this.until(() => {
      out(D[0] + d * 0.08, 0, D[1] - 0.08);
      return this.ride !== R || this.open(R, d, D) && this.o.space().clear(_v[0], _v[2], 0.24, BODY_ID + this.slot);
    }, 14)) && !this.open(R, d, D)) return false;
    let there = false;
    for (let k = 0, last = 9; k < 14 && !there && this.ride === R; k++) {
      out(D[0] + d * 0.08, 0, D[1] - 0.08);
      there = yield* this.walkTo(_v[0], _v[2], 0.9, 0.08, k > 5);
      if (there) break;
      out(D[0] + d * 0.08, 0, D[1] - 0.08);
      const far = Math.hypot(_v[0] - m.x, _v[2] - m.z);
      if (k > 6 && far > last - 0.1) return false; // he does not get any nearer
      last = far;
      yield 0.5;
    }
    if (!there || this.ride !== R) return false;
    out(D[0] + d * 3, 0, D[1]);
    yield* this.turnTo(_v[0], _v[2]);
    this.mark("gets in");
    const S = R.seat;
    if (R.way) yield* this._seatIn(R, d);
    else {
    this.plant(0, 0, 0.3);
    m.bend(0.55, 0, 0, 0.6);
    m.pelvis(AT.OTHER, [S[0] + d * 0.16, S[1] + 0.22, S[2]], d * Math.PI / 2, 0.35, 0, 0.8);
    yield 0.7;
    m.pelvis(AT.OTHER, [S[0] + d * 0.06, S[1] + 0.10, S[2]], d * Math.PI / 2, 0.05, 0, 0.5);
    m.bend(0.35, 0, 0, 0.5);
    yield 0.5;
    m.pelvis(AT.OTHER, [S[0], S[1] + 0.10, S[2]], 0, -0.10, 0, 1.0);
    m.bend(0.12, 0, 0, 0.9);
    const fy = R.floor ?? S[1] - 0.32, lead = d > 0 ? 1 : 0;
    for (const [i, w] of [[lead, 0], [1 - lead, 0.35]]) {
      if (w) yield w;
      const s = i ? -1 : 1;
      m.foot(i, AT.OTHER, [S[0] + s * 0.10, fy, S[2] + 0.44], 0, 0.7, { arc: [d * 0.10, 0.16, 0], knee: [s * 0.1, 0.8, 0.6] });
    }
    yield 0.7;
    }
    if (m.props.helmet.f === AT.HAND_L) m.carry("helmet", 0, AT.PELVIS, [0.02, 0.20, 0.30], kit.euler(_q, 0, 0.1, 0), 0.8);
    for (let i = 0; i < 2; i++) if (this.free(i)) {
      const s = i ? -1 : 1;
      m.hand(i, AT.PELVIS, [s * 0.12, 0.10, 0.36], [-s * 0.1, -0.1, 1], [0, -1, 0], 0.7, { grip: "soft" });
    }
    m.lookFree(3);
    yield 0.5;
    this.gone();
    this.sat = true;
    this.mark("sits in the medical car");
    st.phase = "in the car";
    st.wants = "nothing";
    st.done = true;
    return true;
  }

  /** A hand on the edge of the roof, down onto the seat sideways, the head in, then the legs: the way the crews use, backwards. */
  *_seatIn(R, d) {
    const m = this.m, F = m.frames[AT.OTHER], w = R.way, hips = [0, 0, 0], foot = [[0, 0, 0], [0, 0, 0]], knee = [0, 0.5, 1], K = { knee };
    const e = R.vehicle.body?.elements; // it leans with the road, and he with it until he stands
    const set3 = (o, x, y, z) => {
      if (e) F.into(o, set(_v, e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14])); else set(o, x, y, z);
      F.out(_v, o);
      const g = m.ground(_v[0], _v[2]); // what is on the ground beside the car stands on the real ground
      if (g === g) o[1] += (g + y - _v[1]) * (1 - clamp(y / 0.4, 0, 1));
    };
    const up = e ? F.into([0, 0, 0], set(_v, F.p[0] + e[4], F.p[1] + e[5], F.p[2] + e[6])) : [0, 1, 0], tip = (yaw, k) => [Math.atan2(up[0] * Math.sin(yaw) + up[2] * Math.cos(yaw), up[1]) * k, -Math.asin(clamp(up[0] * Math.cos(yaw) - up[2] * Math.sin(yaw), -1, 1)) * k];
    this.plant(0, 0, 0.3);
    const back = d > 0 ? 0 : 1, i = this.free(back) ? back : 1 - back; // the hand toward the back of the car
    if (this.free(i)) {
      // Reach up outside the door frame before laying the palm on the roof.
      // The contact belongs to the tilted car, just like the seat and sill.
      // With the back hand occupied, brace the free hand above the
      // doorway and keep that elbow outside the front pillar.
      const roof = [0, 0, 0];
      set3(roof, d * R.roof[0], R.roof[1], w.z + (i === back ? -0.24 : -0.06));
      m.hand(i, AT.OTHER, roof, [-d, 0, 0], [0, -1, 0], 0.7, { grip: "flat", arc: [d * 0.16, 0.23, 0], pole: i === back ? [0, -0.6, -1] : [d, 0.1, 0.6] });
    }
    if (this.free(1 - i)) m.rest(1 - i, 0.5);
    const thigh = (k) => {
      if (!this.free(k)) return;
      const s = k ? -1 : 1;
      m.hand(k, AT.PELVIS, [s * 0.105, 0.16, 0.27], [-s * 0.1, -0.1, 1], [0, -1, 0], 0.8,
        { grip: "soft", arc: k === i ? [0, 0.06, 0.27] : null, pole: [s * 0.14, -1, -0.2] });
    };
    if (m.props.helmet.f === AT.HAND_L) m.carry("helmet", 0, AT.CHEST, [0, -0.18, 0.28], kit.euler(_q, 0.9, 0.15, 0), 0.6);
    const end = Array.from(wayAt(w, w.time)), a0 = d * end[3]; // two steps back to the sill first; a copy: whoever gets in elsewhere in the meantime uses the same list
    set3(hips, d * end[0], end[1], end[2]);
    m.bend(0.12, 0, 0, 0.6);
    m.pelvis(AT.OTHER, [hips[0], hips[1] - 0.02, hips[2]], a0, 0.06, 0, 1.0);
    for (let k = 0; k < 2; k++) {
      const o = k ? 8 : 11, leg = k === 1 === d > 0 ? 0 : 1; // the inner foot first
      set3(foot[leg], d * end[o], end[o + 1], end[o + 2]);
      m.foot(leg, AT.OTHER, foot[leg], a0, 0.48, { arc: [0, 0.07, 0], knee: [Math.sin(a0), 0.2, Math.cos(a0)] });
      yield 0.5;
    }
    thigh(1 - i);
    let held = true;
    for (let t = w.time, u = 0; ; u += this.dt) {
      const q = wayAt(w, t), dt = Math.max(1e-3, this.dt), in0 = clamp(u / 0.4, 0, 1);
      const across = clamp((q[0] - w.V[0]) / (w.x - w.V[0]), 0, 1);
      set3(hips, d * q[0], q[1], q[2]);
      const [tp, tr] = tip(d * q[3], 1 - across ** 2);
      m.pelvis(AT.OTHER, hips, d * q[3], q[4] * 0.45 + tp, -d * q[5] * 0.5 + tr, dt + (1 - in0) * 0.25);
      m.bend(q[4] * 0.55, -d * q[5] * 0.5, 0, dt + (1 - in0) * 0.25);
      for (let k = 0; k < 2; k++) { // the outer leg is the left one on the left side
        const o = 8 + k * 3, leg = k === 0 === d > 0 ? 0 : 1, f = foot[leg];
        set3(f, d * q[o], q[o + 1], q[o + 2]);
        // Lead the inside knee toward the doorway while the pelvis turns.
        // A nearly vertical pole here lets the knee flip into the front seat.
        const out = k && R.vehicle.kind === "medicalCar" ? Math.sin(Math.PI * across) ** 4 : 0;
        knee[0] = Math.sin(d * q[3]) * 0.4 * (1 - out);
        knee[1] = 1.2; knee[2] = Math.cos(d * q[3]) * 0.4 + out;
        m.foot(leg, AT.OTHER, f, d * q[3], dt + (1 - in0) * 0.25, K);
      }
      // Bring the elbow inside before the shoulder crosses the rear pillar.
      if (held && t < w.time * 0.59) { held = false; thigh(i); }
      if (t <= 0) break;
      t = Math.max(0, t - this.dt * 0.9 * in0);
      yield 0;
    }
  }

  /** Does the door he was offered stand open? A vehicle that says nothing about its doors has none. */
  open(R, d, D) {
    const v = R.vehicle;
    if (!v.doors || !v.pivots) return true;
    for (let k = 0; k < v.doors.length; k++) {
      const q = v.pivots[5 + k];
      if (q && (k & 1 ? -1 : 1) === d && Math.abs(q[2] - 0.80 - D[1]) < 0.3) return v.doors[k] > 0.9;
    }
    return true;
  }
  _ride() {
    const v = this.ride?.vehicle, F = this.m.frames[AT.OTHER];
    if (!v) return false;
    const far = this.sat && Math.hypot(v.x - F.p[0], v.z - F.p[2]) > 4; // its place is taken by another one, or it has been cleared
    if (v.state === 0 || v.state === 3 && v.fade > 0.05 || far) {
      if (this.sat) {
        this.o.end(this.slot, true);
        return true;
      }
      this.ride = null; // gone without him
      return false;
    }
    set(F.p, v.x, v.y, v.z);
    axisQ(F.q, 0, 1, 0, v.yaw);
    return false;
  }

  // ---- the blow itself
  /** Still in the moving car: hands off the wheel, arms in, chin down, and the belts and the neck restraint do the rest. */
  // The crews let him out about 11 s after his car has stopped (the player might still drive on): until then he stays this figure.
  // After a hard hit the car may slide for seconds, but nobody drives it.
  *_knocked() {
    const m = this.m, S = this.o.seen(this);
    this.mark(this.info.brace ? "sees it coming" : "the blow");
    this.handsIn = true;
    this.hands = "chest";
    for (let i = 0; i < 2; i++) { // as filmed: one hand a tenth of a second after the other, both there in 0.2 to 0.3 s
      const s = i ? -1 : 1;
      m.hand(i, AT.CHEST, [s * 0.050, 0.030 + 0.035 * i, 0.165], [-s * 0.75, 0.62, 0.05], [0, 0.05, -1], 0.20 + 0.09 * (1 - i), { grip: "fist", pole: [s * 0.35, -1, 0.15] });
    }
    m.lookAt(AT.CAR, 0, -0.1, 0.9, 7);
    m.eyes.to(0.1, 0.12);
    let still = 0, calm = 0, down = false, pressed = false, rest = 0.6;
    this.blowAt = this.info.brace ? -9 : this.time;
    while (true) {
      const v = S.speed;
      calm = this.time - Math.max(this.blowAt, 0);
      still = v < 1.2 ? still + this.dt : 0;
      if (calm > 0.5) m.eyes.to(1, 0.4);
      if (still > 0.5 && !down) {
        down = true;
        this.lap(1.3);
        this.handsIn = false;
        m.lookAt(AT.CAR, 0, -0.05, 1.2, 1.8);
        m.air.to(0.9, 0.5);
        if (!this.talked) this.radioT.it = this._talk(1.0 + 1.2 * this.rt());
      }
      if ((v > 6 && calm > (this.blowAt < 0 ? 0.7 : this.hard > 15 ? 6 : 1.6)) || (down && (still > (this.wreck ? 60 : 14) || v > 1.6))) {
        this.idleT.it = null;
        this.ahead(6);
        this.grips(0.32);
        if (this.talked && still < 1) this.say("onward", "pit");
        yield 0.36;
        this.o.end(this.slot, true);
        return;
      } // it goes on: hands back on the wheel
      if (down && !this.awake) this._slump();
      else if (down && this.talked === 2 && !pressed) {
        pressed = true;
        this.idleT.it = null;
        this._press(0);
        m.nod(1, 0.07, 0.7);
        rest = 1.3;
      }
      else if (this.idleT.it) beside(this.idleT, this.dt);
      else if (down && (rest -= this.dt) < 0) {
        this.woken = true;
        if (pressed) this.lap(0.5, 0);
        this.idleT.it = this._idle();
        this.idleT.wait = 0;
        rest = (this.cond === "ok" ? 0.3 : 0.9) + 1.1 * this.r();
      }
      yield 0;
    }
  }
  /** The body follows the car a little late; ax, ay, az: what the car does, in its own axes (m/s2). */
  jolt(ax, ay, az, dt) {
    const m = this.m, J = (this._j ??= new Float64Array(6)), c = (v, a) => clamp(v, -a, a);
    const T = [c(-ax * 0.0011, 0.044), c(-ay * 0.0006, 0.018), clamp(-az * 0.0012, -0.010, 0.090)];
    for (let i = 0; i < 3; i++) {
      J[i + 3] += ((T[i] - J[i]) * 520 - 20 * J[i + 3]) * dt;
      J[i] += J[i + 3] * dt;
      m.neckOff[i] = J[i];
    }
    m.sLean.x = J[2] * 3.1;
    m.sSide.x = J[0] * 1.9; // the lap belt holds the hips, the shoulders go
    m.sNod.v += c(-az, 220) * 0.24 * dt;
    m.sRoll.v += c(ax, 220) * 0.10 * dt;
    m.sTurn.v += c(ax, 220) * 0.03 * dt;
    m.sNod.x = clamp(m.sNod.x, -0.20, 0.42);
    m.sRoll.x = c(m.sRoll.x, 0.34);
    m.sTurn.x = c(m.sTurn.x, 0.3);
  }

  // ---- the unusual
  *flee() {
    const m = this.m, T = { ...this.o.where(m.x, m.z) }, W = this.o.wind, c = this.pos;
    this.mark("runs clear");
    let best = -1e9, bx = m.x + T.ox * 8, bz = m.z + T.oz * 8;
    const sp = this.o.space();
    for (let k = 0; k < 16; k++) {
      const a = k * Math.PI / 8,
        ax = Math.sin(a),
        az = Math.cos(a),
        tx = c[0] + ax * 10,
        tz = c[2] + az * 10,
        d = Math.hypot(tx - m.x, tz - m.z),
        go = this.o.runUp(m.x, m.z, (tx - m.x) / d, (tz - m.z) / d, d),
        x = m.x + (tx - m.x) * go / d,
        z = m.z + (tz - m.z) * go / d;
      if (!sp.clear(x, z, 0.4, BODY_ID + this.slot)) continue;
      const l = this.o.where(x, z);
      const f = (go - d) * 0.8 + (ax * T.ox + az * T.oz) * 3 - (ax * W.x + az * W.z) * 1.5 + ((x - m.x) * ax + (z - m.z) * az) * 0.2 + (l.lat > l.hw + 1.5 ? 3 : 0);
      if (f > best) {
        best = f;
        bx = x;
        bz = z;
      }
    }
    // The last running stride can overshoot the chosen spot. Leave room
    // for that stride and for both elbows when turning back to signal.
    if (this.o._solid(bx, bz, 1.05)) {
      const dx = m.x - bx, dz = m.z - bz, d = Math.hypot(dx, dz);
      for (let step = 0.25; step <= 1 && step < d; step += 0.25) {
        const x = bx + dx * step / d, z = bz + dz * step / d;
        if (this.fromCar(x, z) < HEAT + 1 || this.o._solid(x, z, 1.05) || !sp.clear(x, z, 0.4, BODY_ID + this.slot)) continue;
        bx = x; bz = z; break;
      }
    }
    yield* this.walkTo(bx, bz, this.badLeg ? 2.4 : 3.3, 0.6);
    this.face = Math.atan2(c[0] - m.x, c[2] - m.z);
    this.look(c[0], c[1] + 0.5, c[2], 5);
    yield 0.5;
    this.mark("waves the marshals in");
    this.st.wants = "marshal";
    // Turn to face the marshals before swinging the arms past a nearby barrier.
    const tight = !sp.clear(m.x, m.z, 0.70, BODY_ID + this.slot);
    for (let k = 0; k < 7; k++) {
      if (tight && Math.abs(wrap(this.face - m.yaw)) > 0.8) { yield k ? 0.37 : 0.5; continue; }
      for (let i = 0; i < 2; i++) {
        const s = i ? -1 : 1;
        m.hand(i, AT.CHEST, [s * (k % 2 ? 0.44 : 0.10), 0.66, 0.08], [s * (k % 2 ? 0.5 : -0.4), 1, 0], [0, 0, 1], k ? 0.36 : 0.5, { grip: "open", pole: [s, -0.2, -0.1], arc: k ? null : [s * 0.10, 0, 0.32] });
      }
      yield k ? 0.37 : 0.5;
    }
    this.arms();
    this.mark("out of breath");
    this.plant(0, 0, 0.3);
    this.hips(0, 0.12, 0.84, 0.55, 0.7);
    m.bend(0.35, 0, 0, 0.7);
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      m.hand(i, AT.PELVIS, [s * 0.16, -0.16, 0.36], [-s * 0.2, -0.9, 0.3], [0, -0.3, -1], 0.7, { grip: "soft", pole: [s, 0, -0.3] });
    }
    yield this.s(2.6);
    m.onFeet(0.8);
    m.bend(0.04);
    this.arms();
    yield 0.8;
    this.face = null;
  }
  /** Head down in the belts: one hand finds the ground, the other holds on. */
  *hang() {
    const m = this.m, s = this.side, st = this.st, i = s > 0 ? 0 : 1;
    st.phase = "hangs in the belts";
    st.wants = "extrication";
    this.mark("hangs in the belts");
    m.body.tight = true;
    m.neckOff[1] = 0.022;
    const gy = this.o.ground(this.pos[0], this.pos[2]), hy = Math.min(0.86, Math.abs(this.at(0, 0, 0)[1] - gy));
    m.hand(i, AT.CAR, [s * 0.10, hy - 0.004, 0.18], [s * 0.3, 0, 1], [0, 1, 0], 0.9, { grip: "flat", pole: [-s * 0.71, 0, -0.71] });
    m.hand(1 - i, AT.CHEST, [s * 0.051, 0.050, 0.225], [s * 0.92, 0.38, 0.05], [0, 0, -1], 0.8, { grip: "soft", pole: [-s * 0.5, -0.79, 0.36], arc: [s * 0.08, 0, 0.06] });
    yield 1;
    let t = 0;
    const most = 13 + 9 * this.r();
    const room = hy > 0.60;
    while (!this.freed && (t < most || !room) && t < 90) {
      const h = this.helper(8);
      m.lookAt(AT.CAR, h ? Math.sign(this.side) * 3 : 2 * Math.sin(t), 0.5, 1.5, 2.5);
      yield 1.2;
      t += 1.2;
      m.body.stiff = false;
      if (this.r() < 0.2) yield* this.thumbOut(i, hy);
    }
    m.body.tight = false;
    yield* this.belts(false);
  }
  *thumbOut(i, hy) {
    const m = this.m, s = i ? -1 : 1;
    m.hand(i, AT.CAR, [s * 0.44, Math.min(hy - 0.12, 0.58), 0.20], [s * 0.71, 0, 0.71], [0, 1, 0], 0.6, { grip: "thumb", pole: [-s * 0.62, 0.5, 0.62] });
    yield 1.5;
    m.hand(i, AT.CAR, [s * 0.10, hy - 0.004, 0.18], [s * 0.3, 0, 1], [0, 1, 0], 0.6, { grip: "flat", pole: [-s * 0.71, 0, -0.71] });
    yield 0.6;
  }
  /** Out low, between the cockpit's edge and the ground. */
  /** Out of a car on its roof: on the belly along a line through the gap between the halo and the side of the cockpit, the legs behind. */
  *crawl() {
    const m = this.m, o = this.o, s = this.side, sg = (i) => (i ? -1 : 1), T = (t) => this.s(t), top = this.at(0, 0, 0)[1];
    this.at(0, 0.45, 0);
    const cx = _u[0], cz = _u[2], hy = clamp(top - o.ground(cx, cz), 0.76, 0.95);
    this.dir(s, 0, 0);
    let l = Math.hypot(_w[0], _w[2]) || 1;
    const ox = _w[0] / l, oz = _w[2] / l;
    this.dir(0, 0, 1);
    l = Math.hypot(_w[0], _w[2]) || 1;
    const fx = _w[0] / l, fz = _w[2] / l;
    const lane = this._lane(s), last = CRAWL.length - 1, dx = ox * lane.cos + fx * lane.sin, dz = oz * lane.cos + fz * lane.sin;
    const P = CRAWL.map((p, i) => {
      if (i === last) return [CRAWL[i - 1][0] + 2.4 * lane.cos, 2.4 * lane.sin, p[2]];
      if (i >= last - 2) return p;
      const h = hy - p[2];
      this.at(s * p[0], p[2], p[1]);
      return [p[0], p[1], clamp(_u[1] - o.ground(_u[0], _u[2]), h - 0.08, h + 0.08)];
    }),
      L = [0];
    for (let i = 1; i < P.length; i++) L.push(L[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1], P[i][2] - P[i - 1][2]));
    const way = (u, side = 0, up = 0) => {
      let i = 0;
      while (i < P.length - 2 && L[i + 1] < u) i++;
      const k = Math.max(0, (u - L[i]) / (L[i + 1] - L[i])),
        a = P[i],
        b = P[i + 1],
        q = mix(a[0], b[0], k),
        z = mix(a[1], b[1], k),
        dq = b[0] - a[0],
        dz = b[1] - a[1],
        n = Math.hypot(dq, dz) || 1,
        X = ox * dq / n + fx * dz / n,
        Z = oz * dq / n + fz * dz / n,
        x = cx + ox * q + fx * z + Z * side,
        w = cz + oz * q + fz * z - X * side;
      return [x, o.ground(x, w) + mix(a[2], b[2], k) + up, w];
    };
    const pose = (u, d) => {
      const p = way(u),
        q = way(u + 0.42),
        flat = Math.hypot(q[0] - p[0], q[2] - p[2]),
        yaw = Math.atan2(q[0] - p[0], q[2] - p[2]);
      m.pelvis(AT.WORLD, p, yaw, Math.PI / 2 + Math.atan2(p[1] - q[1], flat), 0, d);
      const bx = Math.cos(yaw), bz = -Math.sin(yaw), corner = -(fx * bx + fz * bz) * clamp((L[4] + 0.60 - u) / 0.4, 0, 1);
      for (let i = 0; i < 2; i++) {
        const back = 0.80 - (this.pull === i ? 0.18 : 0),
          a = way(u - back, sg(i) * 0.09),
          b = way(u - back + 0.2, sg(i) * 0.09),
          y = Math.atan2(b[0] - a[0], b[2] - a[2]),
          pitch = u - back > L[4] ? 2.35 : 1.7,
          r = ANKLE;
        a[1] = Math.max(a[1], o.ground(a[0], a[2]) + 0.03 + 0.17 * Math.sin(pitch));
        m.foot(i, AT.WORLD, [a[0] - Math.sin(y) * Math.sin(pitch) * r, a[1] - Math.cos(pitch) * r, a[2] - Math.cos(y) * Math.sin(pitch) * r], y, d, { pitch, knee: Math.abs(corner) > 0.45 ? [corner, 0, 0.2] : [sg(i), 0, -0.15] });
      }
    };
    this.keepFree(s, 0, 0.3, 3.5, 0.60);
    this.crawling = true;
    this.mark("crawls out");
    m.body.stiff = m.body.tight = true;
    m.props.wheel.on && !this.ownWheel && m.toss("wheel", this.dir(0, 0, 0.2), 1);
    m.props.headrest.on = false;
    m.anchor.to(0, 0.8);
    m.tuck.to(0.35, 0.9);
    m.air.to(1, 1);
    const a0 = way(9);
    m.lookAt(AT.WORLD, a0[0], a0[1] + 0.3, a0[2], 4);
    const palm = (i, u, d, wide = 0) => {
      const p = way(u, sg(i) * 0.2), q = way(u + 0.3, sg(i) * 0.2);
      p[1] = o.ground(p[0], p[2]) + 0.012;
      const X = q[0] - p[0], Z = q[2] - p[2], k = 1.7 * sg(i), w = sg(i) * wide / (Math.hypot(X, Z) || 1);
      m.hand(i, AT.WORLD, p, [X - Z * k, 0, Z + X * k], [0, -1, 0], d, { grip: "flat", arc: [Z * w, 0.05, -X * w], pole: [sg(i), 0.1, -0.1] });
    };
    // the head and one arm go first, the hips come down after them
    this.pull = -1;
    const lead = s > 0 ? 0 : 1;
    let u = L[3];
    palm(lead, L[4] + 0.42, T(0.75), 0.05);
    // Fold the trailing palm toward the waist so it can open onto the
    // ground without winding the wrist backwards through a half-turn.
    m.hand(1 - lead, AT.CHEST, [sg(1 - lead) * -0.09, 0.12, 0.235], [sg(1 - lead) * -0.92, 0.38, 0.05], [0, -0.65, -1], T(0.30), { grip: "soft", pole: [sg(1 - lead) * -0.52, -0.5, 0.75], arc: [sg(1 - lead) * -0.05, 0, 0.05] });
    m.pelvis(AT.WORLD, way(L[3] - 0.03, 0, 0.047), Math.atan2(ox + fx * 0.8, oz + fz * 0.8), 2.24, 0, T(0.75));
    m.bend(-0.15, 0, 0, T(0.7));
    yield T(0.66);
    this.st.seated = false;
    m.tuck.to(0, T(1));
    pose(u, T(0.72));
    yield T(0.36);
    m.body.stiff = false;
    yield T(0.16);
    palm(1 - lead, L[4] + 0.40, T(0.5), 0.14);
    yield T(0.24);
    const end = L[4] + clamp(lane.reach - 0.2, 1.1, 1.62);
    for (let k = 0; u < end; k++) {
      if (k > 1) m.body.tight = false;
      u = Math.min(end, u + 0.27);
      const i = (lead + k) % 2;
      this.pull = 1 - i;
      pose(u, T(0.48));
      palm(i, u + 0.68, T(0.40));
      m.bend(u > L[5] ? -0.10 : -0.02, 0, sg(i) * 0.06, T(0.45));
      yield T(0.46);
    }
    this.pull = -1;
    this.mark("on hands and knees");
    const yaw = Math.atan2(dx, dz),
      e = way(u + 0.12),
      lx = Math.cos(yaw),
      lz = -Math.sin(yaw),
      G = (f, w, h) => {
      const x = e[0] + dx * f + lx * w, z = e[2] + dz * f + lz * w;
      return [x, o.ground(x, z) + h, z];
    };
    yield* this.kneelUp(G, yaw);
  }
  /** From the belly to hands and knees, one foot forward, and up. */
  *kneelUp(G, yaw) {
    const m = this.m, sg = (i) => (i ? -1 : 1), T = (t) => this.s(t);
    m.pelvis(AT.WORLD, G(0, 0, 0.50), yaw, 1.25, 0, T(0.75));
    m.bend(0.12, 0, 0, T(0.7));
    for (let i = 0; i < 2; i++) {
      m.hand(i, AT.WORLD, G(0.62, sg(i) * 0.20, 0.012), [Math.sin(yaw), 0, Math.cos(yaw)], [0, -1, 0], T(0.5), { grip: "flat", arc: [0, 0.04, 0], pole: [sg(i), 0.2, -0.4] });
      m.foot(i, AT.WORLD, G(-0.50 - ANKLE * 0.7, sg(i) * 0.14, 0.20), yaw, T(0.45), { pitch: 2.35, knee: [sg(i), 0, 0.05] });
    }
    yield T(0.42);
    for (let i = 0; i < 2; i++) m.foot(i, AT.WORLD, G(-0.44 - ANKLE * 0.7, sg(i) * 0.11, 0.18), yaw, T(0.40), { pitch: 2.35, knee: [sg(i) * 0.12, 0, 1] });
    yield T(0.45);
    m.pelvis(AT.WORLD, G(0.02, -0.02, 0.56), yaw, 0.75, 0, T(0.6));
    m.foot(0, AT.WORLD, G(0.34, 0.12, 0), yaw, T(0.55), { arc: [sg(0) * 0.10 * Math.cos(yaw), 0.10, -sg(0) * 0.10 * Math.sin(yaw)], knee: [0.35, 0.5, 1] });
    yield T(0.30);
    m.hand(0, AT.PELVIS, [0.13, 0.02, 0.42], [0, -0.2, 1], [0, -1, 0], T(0.4), { grip: "soft" });
    yield T(0.25);
    this.onGround = true;
    m.pelvis(AT.WORLD, G(0.20, 0, 0.80), yaw, 0.35, 0, T(0.6));
    m.rest(1, T(0.7));
    yield T(0.12);
    m.foot(1, AT.WORLD, G(0.26, -0.12, 0), yaw, T(0.55), { arc: [0, 0.10, 0] });
    yield T(0.58);
    m.onFeet(0.6);
    m.bend(0.05);
    m.rest(0, 0.7);
    m.rest(1, 0.7);
    this.mark("on the ground");
    this.crawling = false;
    this.st.out = true;
    this.st.clearOfCar = true;
    yield 0.6;
    this.face = null;
  }
  /** The car lies on its side: through the ring as through a window. Sits on the lower bar, legs out one by one, hops down. */
  *sideways() {
    const m = this.m, o = this.o, sg = (i) => (i ? -1 : 1), T = (t) => this.s(t);
    this.mark("out to the open side");
    this.keepFree(0, 1, 0.9, 2.2, 0.50);
    yield* this.belts(true);
    yield* this.wheelOff(true, true);
    m.props.headrest.on = false;
    const dn = this.at(1, 0, 0)[1] < this.at(-1, 0, 0)[1] ? 1 : -1, lo = dn > 0 ? 0 : 1, up = 1 - lo;
    this.dir(0, 1, 0);
    let l = Math.hypot(_w[0], _w[2]) || 1;
    const ox = _w[0] / l, oz = _w[2] / l;
    this.dir(0, 0, 1);
    l = Math.hypot(_w[0], _w[2]) || 1;
    const fx = _w[0] / l,
      fz = _w[2] / l,
      yf = Math.atan2(fx, fz),
      yo = Math.atan2(ox, oz),
      turnTo = wrap(yo - yf),
      lf = Math.sign(Math.cos(yo) * fx - Math.sin(yo) * fz);
    const W = (x, y, z, q = 0, h = 0) => {
      this.at(dn * x, y, z);
      return [_u[0] + ox * q, _u[1] + h, _u[2] + oz * q];
    },
      bar = haloAt(0.10),
      S = SIDEWAYS;
    // hands on both bars, head and shoulders out
    this.mark("crawls out");
    m.body.stiff = false;
    m.body.tight = true;
    m.air.to(1, 1);
    this.halo(lo, dn, 0.16, T(0.5), { from: "under", pole: [-dn * 0.5, -0.8, -0.3] });
    this.halo(up, -dn, 0.30, T(0.55), { from: "under", turn: 0.3, pole: [dn, 0.5, 0] });
    m.lookAt(AT.WORLD, ...W(0, 4, 0.5), 5);
    yield T(0.45);
    m.anchor.to(0, T(0.6));
    m.tuck.to(0, T(0.9));
    m.pelvis(AT.CAR, [dn * S.a[0], S.a[1], S.a[2]], 0, S.a[3], -dn * S.a[4], T(0.85));
    for (let i = 0; i < 2; i++) m.foot(i, AT.CAR, [sg(i) * 0.09, 0.27, i === up ? 0.76 : 0.66], 0, T(0.8), { pitch: -0.2, knee: [sg(i) * 0.1, 1, 0.4] });
    yield T(0.72);
    this.st.seated = false;
    m.pelvis(AT.WORLD, W(...S.b), yf + turnTo * 0.10, S.bl[0], dn * S.bl[1], T(0.75));
    this.halo(lo, dn, -0.20, T(0.45), { pole: [-dn * 0.3, -0.2, -0.9] });
    yield T(0.62); // the hand below goes back along the bar: there he sits down
    // sits on the lower bar
    m.pelvis(AT.WORLD, W(...S.c), yf + turnTo * 0.45, S.cl[0], dn * S.cl[1], T(0.75));
    m.bend(0.12, 0, 0, T(0.6));
    m.foot(up, AT.CAR, [sg(up) * 0.05, 0.36, 0.66], 0, T(0.6), { knee: [Math.sign(turnTo) * 0.45, 0.32, 0.65] });
    this.halo(up, -dn, 0.30, T(0.4), { from: "under", pole: [dn * 0.75, -0.5, 0.4] });
    const leg = function* (i, z) {
      const at = (p, d = 0) => W(p[0], p[1], p[2] + z + d, p[3], p[4]), side = sg(i) * lf * 0.12 - z;
      m.foot(i, AT.WORLD, at(S.f1), yf + turnTo * 0.5, T(0.5), { pitch: 0.3, knee: S.k1.map((v, n) => (n ? v : sg(i) * v)) });
      yield T(0.46);
      m.foot(i, AT.WORLD, at(S.f2), yo, T(0.42), { pitch: 0.1, knee: S.k2.map((v, n) => (n ? v : sg(i) * v)) });
      yield T(0.38);
      m.foot(i, AT.WORLD, at(S.f3, side), yo, T(0.45), { pitch: 0.25 });
    };
    yield* leg(lo, 0.06);
    const second = leg(up, -0.10);
    yield second.next().value;
    m.pelvis(AT.WORLD, W(...S.d), yf + turnTo * 0.85, S.dl[0], dn * S.dl[1], T(0.6));
    yield* second;
    m.pelvis(AT.WORLD, W(...S.e), yo, S.el[0], 0, T(0.5));
    m.bend(0.20, 0, 0, T(0.5));
    for (let i = 0; i < 2; i++) {
      const k = sg(i) * lf;
      this.halo(i, dn, 0.08 + 0.22 * k, T(0.45), { from: "under", turn: k < 0 ? -0.3 : 0.4, pole: [0.25 * sg(i), -0.8, -0.3], arc: [0, 0, k * 0.16] });
    }
    yield T(0.55);
    if (this.r() < 0.7) {
      m.lookAt(AT.WORLD, ...W(0, 5, this.pick(-6, 6)), 5);
      yield T(0.7);
    }
    // hops down, well clear
    this.mark("ready to jump");
    const sp = o.space();
    let q = 1.05;
    for (const c of [1.05, 0.9, 0.78]) {
      const p = W(0, 0.73, 0.1, c);
      if (sp.clear(p[0], p[2], 0.28, BODY_ID + this.slot)) {
        q = c;
        break;
      }
    }
    const to = W(0, 0.73, 0.1, q), gy = o.ground(to[0], to[2]);
    m.lookAt(AT.WORLD, to[0], gy, to[2], 6);
    m.bend(0.42, 0, 0, T(0.35));
    yield T(0.35);
    this.mark("jump");
    const tf = m.leap(to[0], gy, to[2], yo, 0.78, 1.5);
    this.balance(0, 0.3);
    this.balance(1, 0.3);
    for (let i = 0; i < 2; i++) m.foot(i, AT.PELVIS, [sg(i) * 0.12, -0.60, 0.20], 0, tf * 0.4, { pitch: 0.2 });
    yield tf * 0.5;
    yield* this.land(to[0], gy, to[2], yo, tf * 0.45);
  }
  /** Shut in with flames behind him: an arm before the visor, the other hand at the belts, a look back. No signs that all is well. */
  *heat() {
    const m = this.m, i = this.badArm === 2 ? 0 : 1, s = i ? -1 : 1, j = 1 - i, r = this.r;
    this.mark("shields himself");
    m.bend(0.42, 0, 0, 0.5);
    m.hand(i, AT.HEAD, [-s * 0.030, 0.075, 0.178], [-s * 0.90, 0.30, 0.10], [0, 0.05, 1], 0.40, { grip: "soft", pole: [s * 0.5, -0.8, 0.5], arc: [0, 0, 0.08] });
    if (this.free(j)) m.hand(j, AT.CHEST, [-s * 0.035, 0.115, 0.205], [s * 0.68, 0.72, 0], [0, 0, -1], 0.5, { grip: "tips", pole: [-s * 0.20, -1, 0.3], arc: [0, 0, 0.05] });
    yield 0.9 + 0.7 * r();
    for (let k = 0; k < 2; k++) {
      m.lookAt(AT.CAR, (k ? -1 : 1) * s * 3, 0.6, -2.2, 4.5);
      m.sLean.v += 0.3;
      yield 0.55 + 0.4 * r();
      m.lookAt(AT.CAR, 0, 0.15, 0.9, 5);
      m.shake(2, 0.10, 0.6);
      yield 0.6 + 0.5 * r();
    }
  }
  /** The way out is shut, or the legs do not work: a sign, and patience. */
  *stay() {
    const m = this.m, i = this.side > 0 ? 0 : 1, st = this.st;
    st.phase = "waits in the car";
    st.wants = this.canWalk ? "extrication" : "medic";
    this.mark("waits in the car");
    const hot = () => this.fire && this.o.burning(this);
    if (hot()) yield* this.heat(); else yield* this.thumb(i, true);
    const since = this.time;
    while (!this.freed && this.time - since < 600) {
      if (hot()) { yield* this.heat(); continue; }
      const h = this.helper(9);
      if (h && this.r() < 0.6) {
        this.m.frames[AT.CAR].into(_v, set(_v, h.x, this.pos[1] + 1.2, h.z));
        m.lookAt(AT.CAR, _v[0], _v[1], _v[2], 3);
        yield 0.9 + this.r();
        if (this.r() < 0.4) m.nod(1, 0.08, 0.8);
      } else yield* this._idle();
      yield 0.3 + 0.9 * this.r();
      if (h && !this.waved) {
        this.waved = true;
        yield* this.thumb(i, true);
      }
    }
    st.wants = "marshal";
  }
  /** Not awake: quite still, and nothing else. */
  *asleep() {
    const m = this.m, st = this.st;
    st.phase = "not awake";
    st.wants = "extrication";
    m.alert.to(0, 0);
    this._slump();
    while (true) yield 5;
  }
  _slump() {
    const m = this.m;
    if (this.limpNow) return;
    this.limpNow = true;
    this.idleT.it = null;
    m.eyes.to(0, 0);
    m.air.to(0.05, 0);
    this.lap(0.9);
    m.lookAt(AT.CAR, this.side * 0.55, -0.35, 1.0, 1.6);
    m.tilt.to(this.side * -0.16, 1.4);
  }
}

// ---------------------------------------------------------------- all of them
const NOBODY = [];
const NOTHING = Object.freeze({});
/** Is this the see-through car of a recorded lap? Nobody sits in that. */
const seeThrough = (car) => {
  if (car.userData.ghost !== undefined) return !!car.userData.ghost;
  let n = 0, clear = 0;
  car.traverse?.((o) => {
    const m = o.isMesh && (Array.isArray(o.material) ? o.material[0] : o.material);
    if (!m) return;
    n++;
    if (m.transparent && m.opacity < 0.6) clear++;
  });
  return n > 0 && clear > n * 0.5;
};
export class DriverScene {
  constructor({ THREE = null, scene = null, ambience = null, layout = null, track = null, crowdLife = null, applyWorldAtmosphere = null, seed = 1, doc = undefined } = {}) {
    this.THREE = THREE;
    this.scene = scene;
    this.ambience = ambience;
    this.layout = layout;
    this.track = track;
    this.crowdLife = crowdLife;
    this.atmosphere = applyWorldAtmosphere;
    this.seed = seed | 0;
    this.doc = doc;
    const h = ambience?.userData?.sampleGroundHeight;
    this.ground = typeof h === "function" ? (x, z) => {
      const y = h(x, z);
      return Number.isFinite(y) ? y : 0;
    } : () => this.floor ?? 0;
    this.solids = null;
    this.own = new OwnSpace((x, z, r) => this._solid(x, z, r));
    this.lastSpace = null;
    this.out2 = [0, 0];
    /** What drives about: [{ x, z, yaw, spec: { W, L } }], for whoever goes on foot. */
    this.vehicles = null;
    this._seen = new Float64Array(48).fill(NaN);
    this.events = [];
    this.onRadio = null;
    this.onDust = null;
    this.wind = { x: 0, z: 0 };
    this.ctx = null;
    this.kit = null;
    this.figures = [];
    this._t = { ox: 1, oz: 0, fx: 0, fz: 1, lat: 0, hw: 5 };
    this.said = {};
    /** Cars whose driver has climbed out: the seat stays empty until reset() or bringBack(). Model -> its own steering wheel. */
    this.left = new Map();
    this.waiting = [];
    this.actors = Array.from({ length: DRIVER_SLOTS }, (_, i) => new Actor(this, i));
    this.none = { phase: "none", out: false, clearOfCar: false, done: false, condition: "ok", x: 0, z: 0, yaw: 0, wants: "nothing" };
  }
  /** Shapes, charts and materials. While loading, once a car with its helmet is in the scene. */
  prepare() {
    if (this.THREE && this.scene && !this.kit) {
      this.kit = new FigureKit({ THREE: this.THREE, scene: this.scene, teams: TEAM_LIVERIES, applyWorldAtmosphere: this.atmosphere, doc: this.doc });
      for (let i = 0; i < DRIVER_SLOTS; i++) this.figures.push(new DriverFigure(this.kit, this.scene));
    }
    this._boxes();
    return this;
  }
  dispose() {
    this.reset();
    for (const f of this.figures) f.dispose();
    this.figures.length = 0;
    this.kit?.dispose();
    this.kit = null;
  }
  /** Have the figures in the picture, too small to see, while the shaders are built. */
  setPrewarm(on, at = null) {
    this.figures.forEach((f, i) => {
      if (this.actors[i].on) return;
      f.mesh.visible = !!on;
      if (on) f.speck(at?.x ?? 0, at?.y ?? 0, at?.z ?? 0);
    });
  }

  begin(slot, info = {}) {
    if (!this.actors[slot] || !info.pos) return false;
    if (info.model && this.left.has(info.model)) return false; // nobody sits in it any more
    const A = this.actors;
    if (!info.knock) {
      const k = this._playing(info), n = this._knockedIn(info);
      if (k >= 0 && A[k].alone) {
        this._trade(k, slot);
        A[slot].alone = !!info.alone;
        return true;
      }
      if (n >= 0) this._trade(n, slot);
    }
    if (A[slot].on && !A[slot].knocked) { // somebody the crews have not met yet plays here: he goes on in another place if there is one
      const f = A[slot].alone ? A.findIndex((b) => !b.on) : -1;
      if (f >= 0) this._trade(slot, f); else A[slot].end();
    }
    const a = A[slot];
    if (this.ground(info.pos.x, info.pos.z) === 0 && !this.track) this.floor = info.pos.y - RIDE;
    this.own.cars[slot] = this._outline(info);
    a.begin(info);
    return true;
  }
  /** Two actors change places. */
  _trade(i, j) {
    if (i === j) return;
    const A = this.actors, C = this.own.cars, a = A[i], c = C[i];
    A[i] = A[j];
    A[j] = a;
    C[i] = C[j];
    C[j] = c;
    A[i].move(i);
    A[j].move(j);
  }
  /** Which place holds the driver who has sat in this car since the blow? */
  _knockedIn(info) {
    return this.actors.findIndex((b) => b.knocked && (b.model && b.model === info.model || !!b.info.byPlayer === !!info.byPlayer && Math.hypot(b.m.frames[AT.CAR].p[0] - info.pos.x, b.m.frames[AT.CAR].p[2] - info.pos.z) < 3.5));
  }
  /** Which place already plays the driver of this car? */
  _playing(info) {
    return this.actors.findIndex((b) => b.on && !b.knocked && !!b.info.byPlayer === !!info.byPlayer && (info.byPlayer || (b.info.carIndex ?? -1) === (info.carIndex ?? -1) && Math.hypot(b.pos[0] - info.pos.x, b.pos[2] - info.pos.z) < 6));
  }
  /** News of a crash as the crews get it: the man in the car learns what he has, and does not wait for crews that are busy elsewhere. */
  heard(info) {
    if (!info?.pos || info.hasCar === false) return;
    const k = this._knockedIn(info);
    if (k >= 0) this.actors[k].learn(info);
    this.second(info);
  }
  /** One more car has crashed. If the crews are busy elsewhere its driver does not sit and wait for them. `info` as for begin(); `pos` is the road under the car (the player's: the car itself). */
  second(info) {
    if (!info?.pos || (info.level ?? 2) < 2) return;
    const L = this.waiting, mine = !!info.byPlayer, same = (w) => w.on && !!w.info.byPlayer === mine && (mine || w.info.carIndex === (info.carIndex ?? -1));
    let w = L.find(same) ?? L.find((q) => !q.on);
    if (!w) L.push(w = { on: false, t: 0, info: { pos: { x: 0, y: 0, z: 0 }, quat: { x: 0, y: 0, z: 0, w: 1 } } });
    const { pos, quat } = w.info;
    Object.assign(w.info, info, { pos, quat, alone: true, carIndex: info.carIndex ?? -1 });
    pos.x = info.pos.x;
    pos.y = info.pos.y + (mine ? 0 : RIDE);
    pos.z = info.pos.z;
    if (info.quat) {
      quat.x = info.quat.x;
      quat.y = info.quat.y;
      quat.z = info.quat.z;
      quat.w = info.quat.w;
    }
    if (!w.on) w.t = 0;
    w.on = true;
  }
  _alone(dt) {
    const c = this.ctx;
    for (const w of this.waiting) {
      if (!w.on) continue;
      const i = w.info;
      w.t += dt;
      if (i.byPlayer) {
        if (c?.carPos && Math.hypot(c.carPos.x - i.pos.x, c.carPos.z - i.pos.z) > 4) w.on = false; // he drives on
        if (!c?.runOver) w.t = 0; // he still may
      }
      if (!w.on || w.t < (i.fire ? 0.1 : 1.5)) continue;
      if (w.t > 240 || this._playing(i) >= 0 || i.model && this.left.has(i.model)) {
        w.on = false;
        continue;
      }
      let k = this._knockedIn(i);
      if (k < 0) k = this.actors.findIndex((b) => !b.on);
      if (k < 0) continue; // he keeps asking until there is a place for him
      w.on = false;
      this.begin(k, i);
    }
    for (const a of this.actors) if (a.on && a.alone && !a.st.out && a.model?.position && Math.hypot(a.model.position.x - a.pos[0], a.model.position.z - a.pos[2]) > 4) this.end(a.slot, true); // the car has been put back on the road
  }
  /** Does it burn at this man's car? */
  burning(a) {
    const c = this.ctx;
    if (!c) return false;
    if (a.info.byPlayer && c.burning) return true;
    const L = c.fires;
    if (L) for (let i = 0; i < L.length; i++) {
      const f = L[i];
      if (f.active && !f.smoldering && f.pos && Math.hypot(f.pos.x - a.pos[0], f.pos.z - a.pos[2]) < 2.6) return true;
    }
    return false;
  }
  update(dt, ctx = null, space = null) {
    this.ctx = ctx;
    if (space) this.lastSpace = space;
    const h = Math.min(dt, 0.1), n = h > 0.034 ? Math.ceil(h / 0.034) : 1;
    if (ctx?.wind) this.wind = ctx.wind;
    if (ctx && h > 0) this._watch(h, ctx);
    if (h > 0) {
      this._alone(h);
      if (this.vehicles) this._drives(h);
    }
    for (const a of this.actors) {
      if (!a.on || !(h > 0)) continue;
      for (let k = 0; k < n; k++) a.update(h / n);
      if (a.radioT.it && Object.hasOwn(a, "update")) { // the medics move him now; what is being said on the radio goes on
        a.dt = h;
        beside(a.radioT, h);
      }
      if (a.fig) {
        const eyes = this._inside(a);
        if (!a.lend(eyes)) {
          a.draw(eyes);
          if (!eyes && this._through(a)) a.fig.mesh.visible = false;
        }
      }
    }
  }
  /** Borrow one idle rig for the parked car. No rescue event, injuries,
   *  radio messages or updates to any other actor during a finish film. */
  finishDriver({ model, side, portrait, level }) {
    this.prepare();
    const a = this.actors.find(actor => !actor.on);
    if (!a) return null;
    a.begin({ pos: model.position, quat: model.quaternion, model, condition: "ok", severity: 0, portrait });
    a.side = a.st.side = side; // the landing strip between the two lines of mechanics
    a.bare = a.shut = false;
    a.radioT.it = null;
    a.pace = .87;
    a.it = a.finish(level);
    return {
      get phase() { return a.st.phase; },
      get head() { return a.m.body.pos[BONES.head]; },
      get feet() { return a.m.body.limbs; },
      get landed() { return a.onGround; },
      get done() { return !a.it; },
      update(dt) {
        const steps = Math.max(1, Math.ceil(dt * 60));
        for (let i = 0; i < steps; i++) a.update(dt / steps);
        a.draw();
      },
      close() { a.end(true); },
    };
  }

  /** How fast each vehicle moves, from where it was: x, z, vx, vz. */
  _drives(h) {
    const S = this._seen, V = this.vehicles;
    for (let i = 0; i < V.length && i < 12; i++) {
      const v = V[i], k = i * 4, vx = (v.x - S[k]) / h, vz = (v.z - S[k + 1]) / h, ok = vx * vx + vz * vz < 900;
      S[k] = v.x;
      S[k + 1] = v.z;
      S[k + 2] = ok ? vx : 0;
      S[k + 3] = ok ? vz : 0;
    }
  }
  /** The vehicle that would hit somebody who walks on from here and would miss him if he waited; null if there is none. */
  traffic(x, z, vx, vz) {
    const S = this._seen, V = this.vehicles;
    if (!V) return null;
    for (let i = 0; i < V.length && i < 12; i++) {
      const v = V[i], wx = S[i * 4 + 2], wz = S[i * 4 + 3], dx = x - v.x, dz = z - v.z;
      if (!(wx * wx + wz * wz > 0.20) || dx * dx + dz * dz > 1600) continue;
      const s = Math.sin(v.yaw), c = Math.cos(v.yaw), hw = v.spec.W / 2 + 0.45, hl = v.spec.L / 2 + 0.5;
      let go = false, stay = false;
      for (let t = 0; t <= 4.2; t += 0.2) {
        const e = dx - wx * t, f = dz - wz * t, a = e + vx * t, b = f + vz * t;
        if (Math.abs(a * c - b * s) < hw + 0.15 * t && Math.abs(a * s + b * c) < hl + 0.3 * t) go = true;
        if (Math.abs(e * c - f * s) < hw && Math.abs(e * s + f * c) < hl) stay = true;
      }
      if (go && !stay) return v;
    }
    return null;
  }
  /** A vehicle whose way leads over this place within the next three seconds: the quick step out of its path, or null. */
  aside(x, z) {
    const S = this._seen, V = this.vehicles, o = this._aside ??= { x: 0, z: 0, v: null };
    if (!V) return null;
    for (let i = 0; i < V.length && i < 12; i++) {
      const v = V[i], s = Math.sin(v.yaw), c = Math.cos(v.yaw), dx = x - v.x, dz = z - v.z, along = S[i * 4 + 2] * s + S[i * 4 + 3] * c, pace = Math.abs(along);
      if (!(pace > 0.5) || dx * dx + dz * dz > 900) continue;
      const a = dx * c - dz * s, gap = (dx * s + dz * c) * Math.sign(along) - v.spec.L / 2;
      if (Math.abs(a) > v.spec.W / 2 + 0.55 || gap < -0.4 || gap > pace * 3 + 0.4) continue;
      const e = (a < 0 ? -1 : 1) * 1.9;
      o.x = c * e;
      o.z = -s * e;
      o.v = v;
      return o;
    }
    return null;
  }
  state(slot) {
    const a = this.actors[slot];
    return a?.on ? a.st : this.none;
  }
  /** The body as sixteen capsules for a check of what touches what: two ends and a radius each, in the world. Returns how many. */
  capsules(slot, out) {
    const a = this.actors[slot];
    if (!a?.on || a.absent) return 0; // absent: somewhere else already, nobody has to walk round him
    const m = a.m, b = m.body, h = m.props.helmet, hd = h.f === AT.HEAD ? h.wp : b.pos[BONES.head];
    let n = 0;
    const put = (p, q, r) => {
      const o = n++ * 7;
      out[o] = p[0];
      out[o + 1] = p[1];
      out[o + 2] = p[2];
      out[o + 3] = q[0];
      out[o + 4] = q[1];
      out[o + 5] = q[2];
      out[o + 6] = r;
    };
    put(b.pos[BONES.pelvis], b.pos[BONES.pelvis], 0.115);
    put(b.pos[BONES.spine], b.pos[BONES.chest], 0.105);
    put(b.pos[BONES.chest], b.pos[BONES.neck], 0.105);
    put(hd, hd, h.f === AT.HEAD ? 0.13 : 0.10);
    for (let i = 0; i < 2; i++) {
      const l = b.limbs[i];
      put(l.shoulder, l.elbow, 0.045);
      put(l.elbow, l.wrist, 0.037);
      put(l.wrist, l.palm, 0.022);
      put(l.hip, l.kneeAt, 0.066);
      put(l.kneeAt, l.ankle, 0.05);
      put(l.ankle, b.pos[i ? BONES.toeR : BONES.toeL], 0.03);
    }
    return n;
  }
  /** Where a helper may stand without being in the way: beside the free side, a step back. */
  door(slot) {
    const a = this.actors[slot];
    if (!a?.on) return null;
    const o = this._door ??= { x: 0, z: 0, yaw: 0, side: 1 };
    a.at(a.side * 2.55, 0, 0.75);
    o.x = _u[0];
    o.z = _u[2];
    o.side = a.side;
    o.yaw = Math.atan2(a.pos[0] - o.x, a.pos[2] - o.z);
    return o;
  }
  /** This driver's scene is over. Without `own` it is the crews who say so, and they mean only a driver of theirs. */
  end(slot, own = false) {
    const a = this.actors[slot];
    if (!a || a.alone && !own) return;
    a.end();
    this.own.cars[slot] = null;
  }
  reset() {
    for (const a of this.actors) {
      a.end(true);
      this.own.cars[a.slot] = null;
    }
    for (const m of this.left.keys()) this.bringBack(m);
    this.events.length = 0;
    for (const w of this.waiting) w.on = false;
  }
  /** The car starts again with its driver in it. */
  bringBack(model) {
    if (!model) return;
    for (const a of this.actors) if (a.on && a.model === model) {
      a.end(true);
      this.own.cars[a.slot] = null;
    }
    if (!this.left.has(model)) return;
    const W = this.left.get(model), U = model.userData;
    this.left.delete(model);
    U?.setEmptySeatShowcase?.(false);
    for (const a of U?.driverRig?.arms ?? []) if (a.handPivot) a.handPivot.visible = true;
    if (W) {
      W.w.visible = true; U.wheelTaken = false;
      W.w.position.copy(W.p);
      W.w.quaternion.copy(W.q);
    }
  }
  /** The way out is open: whoever waited may come. */
  free(slot) {
    const a = this.actors[slot];
    if (a) a.freed = true;
  }
  /** The medical car stands with its door open. Places in its own axes: door [x, z], seat [x, y, z], side of the door. */
  offerRide(slot, ride) {
    const a = this.actors[slot];
    if (!a?.on || a.st.done) return false;
    if (a.ride?.vehicle !== ride?.vehicle || a.ride?.side !== ride?.side) a.ride = ride; // the same offer again changes nothing
    return true;
  }
  /** The wreck is moved with somebody in it. */
  setPose(slot, p, q) {
    this.pose ??= [];
    this.pose[slot] = { p: V(p.x, p.y, p.z), q: Float64Array.of(q.x, q.y, q.z, q.w) };
  }

  // ---- who has just hit something
  /** Every car with a driver in it: how fast it goes, and whether it has just been stopped by something solid. */
  _watch(dt, c) {
    const L = (this.seenCars ??= []);
    if ((this._scan = (this._scan ?? 0) - dt) <= 0) {
      this._scan = 1.5;
      for (const m of this.scene?.children ?? []) if (typeof m.userData?.setEmptySeatShowcase === "function" && !L.some((s) => s.m === m)) L.push({ ghost: seeThrough(m), warm: 0, m, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, sx: 0, sy: 0, sz: 0, speed: 0, n: 0, mine: false });
      if (!this.scene && !L.length) L.push({ m: null, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, sx: 0, sy: 0, sz: 0, speed: 0, n: 0, mine: true });
    }
    let me = c.car ?? null, near = 0.6; // the player's car, or the nearest that stands where he is
    if (!me && c.carPos) for (const s of L) if (s.m && !s.ghost && s.m.visible) {
      const d = Math.abs(s.m.position.x - c.carPos.x) + Math.abs(s.m.position.z - c.carPos.z);
      if (d < near) {
        near = d;
        me = s.m;
      }
    }
    for (const s of L) {
      const p = s.m ? s.m.position : c.carPos;
      if (!p) continue;
      if (s.m && (s.ghost || !s.m.visible || this.left.has(s.m))) { // nobody sits in it
        s.n = 0;
        continue;
      }
      const dx = p.x - s.x, dy = p.y - s.y, dz = p.z - s.z, far = dx * dx + dy * dy + dz * dz;
      s.x = p.x;
      s.y = p.y;
      s.z = p.z;
      const mine = !s.m || s.m === me, v = mine && c.carVel ? Math.hypot(c.carVel.x, c.carVel.y, c.carVel.z) : s.speed;
      if (mine !== s.mine) s.n = 0;
      s.mine = mine;
      if (far > 36 || s.n === 0 || far > (1.2 + 2 * Math.max(v, s.speed) * dt) ** 2) {
        s.n = 1;
        s.vx = s.vy = s.vz = s.sx = s.sy = s.sz = s.speed = 0;
        s.warm = 0;
        continue;
      } // put somewhere else
      const real = s.mine && c.carVel, k = 1 - Math.exp(-dt / 0.02), ox = s.vx, oy = s.vy, oz = s.vz;
      if (real) {
        s.vx = c.carVel.x;
        s.vy = c.carVel.y;
        s.vz = c.carVel.z;
      } else {
        s.vx += (dx / dt - s.vx) * k;
        s.vy += (dy / dt - s.vy) * k;
        s.vz += (dz / dt - s.vz) * k;
      }
      const g = 1 - Math.exp(-dt / 0.07);
      s.sx += (s.vx - s.sx) * g;
      s.sy += (s.vy - s.sy) * g;
      s.sz += (s.vz - s.sz) * g;
      s.speed = Math.hypot(s.vx, s.vz);
      s.warm = Math.min(1, (s.warm ?? 0) + dt);
      if (s.warm < 0.4) continue;
      const jump = Math.hypot(s.vx - s.sx, s.vy - s.sy, s.vz - s.sz),
        before = Math.hypot(s.sx, s.sz),
        blow = jump > (real ? 6 : Math.max(8, before * 0.3));
      let a = null;
      for (const b of this.actors) if (b.knocked && (s.m ? b.model === s.m : true)) a = b;
      if (a) {
        if (s.mine && c.condition && !a.known) a._state(c);
        if (blow) a.hard = Math.max(a.hard, jump);
        if (!s.m) {
          set(a.pos, p.x, p.y, p.z);
          if (c.carQuat) {
            a.quat[0] = c.carQuat.x;
            a.quat[1] = c.carQuat.y;
            a.quat[2] = c.carQuat.z;
            a.quat[3] = c.carQuat.w;
          }
        }
        if (blow && a.time - a.blowAt > 0.25) a.blowAt = a.time;
        const Q0 = a.m.frames[AT.CAR].q, i = 1 / dt;
        turn(_v, qinv(_q, Q0), set(_v, clamp((s.vx - ox) * i, -400, 400), clamp((s.vy - oy) * i, -400, 400), clamp((s.vz - oz) * i, -400, 400)));
        a.jolt(_v[0], _v[1], _v[2], Math.min(dt, 0.034));
        continue;
      }
      if (c.racing === false && !c.runOver) continue;
      const soon = !blow && s.mine && s.speed > 15 && this._coming(s, c);
      if (!blow && !soon) continue;
      if (!s.mine && c.camPos && Math.hypot(c.camPos.x - s.x, c.camPos.z - s.z) > 140) continue;
      const slot = this.actors.findIndex((b) => !b.on);
      if (slot < 0 || this.actors.some((b) => b.on && b.model === s.m)) continue;
      this.begin(slot, { knock: true, brace: soon, pos: s.m ? s.m.position : c.carPos, quat: s.m ? s.m.quaternion : c.carQuat, model: s.m, byPlayer: s.mine, carIndex: s.mine ? -1 : 0 });
      if (blow) this.actors[slot].hard = jump;
    }
  }
  /** Out of control and about to hit something hard: is there a solid thing a third of a second ahead? */
  _coming(s, c) {
    if (!this.solids?.length || !c.carQuat) return false;
    let hit = false;
    for (let t = 0.08; t < 0.33 && !hit; t += 0.08) hit = this._solid(s.x + s.vx * t, s.z + s.vz * t, 0.4);
    if (!hit) return false;
    const q = c.carQuat,
      fx = 2 * (q.x * q.z + q.w * q.y),
      fz = 1 - 2 * (q.x * q.x + q.y * q.y),
      along = Math.abs(s.vx * fx + s.vz * fz) / s.speed;
    if (along < 0.78) return true;
    const w = this.where(s.x, s.z);
    return w.lat > w.hw + 2.5;
  }
  seen(a) {
    for (const s of this.seenCars ?? []) if (!s.m || s.m === a.model) return s;
    return (this._stood ??= { speed: 0 });
  }

  // ---- what the actors ask for
  say(a, who, kind) {
    const L = RADIO[kind];
    if (!L) return;
    let i = Math.floor(a.r() * L.length);
    if (L.length > 1 && this.said[kind] === i) i = (i + 1) % L.length;
    this.said[kind] = i;
    const e = { who, text: L[i], kind, t: a.time, slot: a.slot, carIndex: a.info.carIndex ?? 0, byPlayer: !!a.info.byPlayer };
    this.events.push(e);
    if (this.events.length > 32) this.events.shift();
    this.onRadio?.(e);
  }
  space() { return this.lastSpace ?? this.own; }
  people() { return this.lastSpace?.bodies ?? this.ctx?.helpers ?? NOBODY; }
  /** The other driver, when he is on his feet within r of this one. */
  close(a, r) {
    for (const b of this.actors) if (b !== a && b.on && !b.st.done && !b.st.seated && Math.hypot(b.st.x - a.m.x, b.st.z - a.m.z) < r) return b;
    return null;
  }
  other(a) {
    for (const b of this.actors) if (b !== a && b.on && Math.hypot(b.pos[0] - a.pos[0], b.pos[2] - a.pos[2]) < 30 && (b.st.out || b.st.seated)) return b;
    return null;
  }
  pushedBy(a) { return !a.info.byPlayer && (a.info.hitBy === 0 || a.info.hitBy === "player"); }
  passing(x, z) { // the nearest car on the move
    const c = this.ctx, o = this._pass ??= { x: 0, y: 0, z: 0, d: 0, player: false };
    let best = 90;
    const see = (p, v, player) => {
      if (!p) return;
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < best && (v === undefined || v > 8)) {
          best = d;
        o.x = p.x;
        o.y = p.y;
        o.z = p.z;
        o.d = d;
        o.player = player;
      }
    };
    if (!c) return null;
    if (c.carPos && c.carVel) see(c.carPos, Math.hypot(c.carVel.x, c.carVel.z), true);
    for (const r of c.rivals ?? []) see(r.mesh?.position ?? r.pos ?? r.position, r.speed ?? undefined, false);
    return best < 90 ? o : null;
  }
  /** The nearest grandstand, if it is near enough to be waved at. */
  crowdNear(x, z) {
    const L = this.crowdLife && this.ambience?.userData?.crowdStands;
    let best = 70, o = null;
    for (const s of Array.isArray(L) ? L : []) {
      if (!s?.base) continue;
      const f = s.fwdOut ?? [0, 0, 0], px = s.base[0] + f[0] * 4, pz = s.base[2] + f[2] * 4, d = Math.hypot(px - x, pz - z);
      if (d < best) {
        best = d;
        o = { x: px, y: s.base[1] + 3, z: pz };
      }
    }
    return o;
  }
  /** Along and away from the road at a place: tangent f, outward o, distance from the middle, half width. */
  where(x, z) {
    const T = this.track, o = this._t;
    if (!T?.center?.length) {
      o.fx = 0;
      o.fz = 1;
      o.ox = 1;
      o.oz = 0;
      o.lat = 99;
      o.hw = 5;
      return o;
    }
    const n = T.S ?? T.center.length;
    let best = Infinity, b = 0;
    for (let i = 0; i < n; i++) {
      const c = T.center[i], d = (c[0] - x) ** 2 + (c[2] - z) ** 2;
      if (d < best) {
        best = d;
        b = i;
      }
    }
    const t = T.tangent[b], l = Math.hypot(t[0], t[2]) || 1;
    o.fx = t[0] / l;
    o.fz = t[2] / l;
    const c = T.center[b], s = (x - c[0]) * o.fz - (z - c[2]) * o.fx >= 0 ? 1 : -1;
    o.ox = o.fz * s;
    o.oz = -o.fx * s;
    o.lat = Math.abs((x - c[0]) * o.fz - (z - c[2]) * o.fx);
    o.hw = T.width[b] / 2;
    return o;
  }
  _boxes() {
    if (this.solids) return;
    const L = this.solids = [];
    for (const c of this.layout?.worldColliders ?? []) L.push([c.pos[0], c.pos[1], c.pos[2], c.yaw || 0, c.half[0], c.half[1], c.half[2], !c.tag || c.tag === "road_block" ? 0 : 1]);
    for (const p of this.track?.props ?? []) L.push([p.pos[0], p.pos[1], p.pos[2], p.yaw || 0, p.half[0], p.half[1], p.half[2]]);
  }
  _near(x, z) {
    const L = (this._nl ??= []);
    if (this._nx !== undefined && Math.abs(x - this._nx) + Math.abs(z - this._nz) < 12) return L;
    this._boxes();
    this._nx = x;
    this._nz = z;
    let n = 0;
    for (const b of this.solids) {
      const R = 42 + b[4] + b[6], dx = b[0] - x, dz = b[2] - z;
      if (dx * dx + dz * dz < R * R) L[n++] = b;
    }
    L.length = n;
    return L;
  }
  _solid(x, z, r, over = -1e9) {
    for (const b of this._near(x, z, 28)) {
      if (b[1] + b[5] < over) continue;
      const c = Math.cos(b[3]), s = Math.sin(b[3]), dx = x - b[0], dz = z - b[2];
      if (Math.abs(dx * c - dz * s) < b[4] + r && Math.abs(dx * s + dz * c) < b[6] + r && b[1] - b[5] < this.ground(x, z) + 1.8) return true;
    }
    return false;
  }
  _outline(info) {
    const q = info.quat ?? { x: 0, y: 0, z: 0, w: 1 },
      y = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
    return { x: info.pos.x, z: info.pos.z, c: Math.cos(y), s: Math.sin(y), w: 1.03, l: 2.75 };
  }
  /** Nothing solid between two places an arm's length apart. */
  open(x0, z0, x1, z1) {
    for (let k = 0; k <= 6; k++) if (this._solid(x0 + (x1 - x0) * k / 6, z0 + (z1 - z0) * k / 6, 0.15)) return false;
    return true;
  }
  /** Room for swinging legs: nothing taller stands beside this place on a barrier. */
  swing(x, z, top, r = 0.80) { return !this._solid(x, z, r, top + 0.08); }
  /** How far a runner gets on a straight line before something solid is in the way, with room to slow down. */
  runUp(x, z, ax, az, most) {
    let d = 0;
    while (d < most && !this._solid(x + ax * (d + 0.4), z + az * (d + 0.4), 0.45)) d += 0.4;
    return d < most ? Math.max(0, d - 0.5) : most;
  }
  /** Find the clearest climbable spot along a wall or rail separating (x, z) from (gx, gz). Works even through narrow gaps between tire stacks. */
  crossing(x, z, gx, gz, slot, hot = null) {
    const sp = this.space(), me = BODY_ID + slot;
    const scratch = this._crossPts ??= new Float64Array(128);
    const seen = new Set();
    const candidates = [];
    for (const [cx, cz] of [[(x + gx) * 0.5, (z + gz) * 0.5], [x, z], [gx, gz]]) {
      for (const b of this._near(cx, cz)) {
        if (!seen.has(b)) { seen.add(b); candidates.push(b); }
      }
    }
    const segDx = gx - x, segDz = gz - z, segLen2 = segDx * segDx + segDz * segDz || 1;
    let best = Infinity, chosen = null;
    for (const b of candidates) {
      if (b[7]) continue;
      const half = Math.max(b[4], b[6]), thin = Math.min(b[4], b[6]);
      if (half < 0.70 || thin > 0.45) continue;
      const c = Math.cos(b[3]), s = Math.sin(b[3]), alongX = b[4] > b[6];
      const ax = alongX ? c : s, az = alongX ? -s : c;
      let nx = alongX ? s : c, nz = alongX ? c : -s;
      if ((x - b[0]) * nx + (z - b[2]) * nz < 0) { nx = -nx; nz = -nz; }
      const dDriver = (x - b[0]) * nx + (z - b[2]) * nz;
      const dGoal = (gx - b[0]) * nx + (gz - b[2]) * nz;
      // Driver must be on the +n side and the goal on the opposite (-n) side.
      if (dDriver <= thin * 0.5 || dGoal >= 0.4) continue;
      const limit = Math.max(0, half - 0.36);
      const aClosest = clamp((x - b[0]) * ax + (z - b[2]) * az, -limit, limit);
      const samples = [aClosest];
      const denom = segDx * nx + segDz * nz;
      if (Math.abs(denom) > 1e-4) {
        const t = ((b[0] - x) * nx + (b[2] - z) * nz) / denom;
        if (t >= 0 && t <= 1) {
          const ix = x + segDx * t, iz = z + segDz * t;
          samples.push(clamp((ix - b[0]) * ax + (iz - b[2]) * az, -limit, limit));
        }
      }
      for (let a = -limit; a <= limit + 1e-4; a += 0.45) samples.push(clamp(a, -limit, limit));
      const top = b[1] + b[5];
      for (let i = 0; i < samples.length; i++) {
        const a = samples[i];
        const px = b[0] + ax * a, pz = b[2] + az * a;
        if (hot && Math.hypot(px - hot[0], pz - hot[2]) < HEAT) continue;
        // Reject catch-fences or tall structures directly over the crest, and tight gaps blocked by tire stacks.
        if (this._solid(px, pz, 0.32, top + 0.12) || this._solid(px, pz, 0.40, top + 0.08)) continue;
        const fx = px + nx * (thin + 0.46), fz = pz + nz * (thin + 0.46);
        const bx = px - nx * (thin + 0.48), bz = pz - nz * (thin + 0.48);
        const gNear = this.ground(fx, fz), gFar = this.ground(bx, bz);
        if (top - gNear < 0.40 || top - gNear > 1.28 || top - gFar < 0.35 || top - gFar > 1.32) continue;
        if (b[1] - b[5] > Math.min(gNear, gFar) + 0.50) continue;
        if (!sp.clear(fx, fz, 0.30, me) || !sp.clear(bx, bz, 0.30, me)) continue;
        const wide = !this._solid(px, pz, 0.72, top + 0.08);
        const rough = Math.hypot(fx - x, fz - z) + Math.hypot(gx - bx, gz - bz) + (wide ? 0 : 1.5) + Math.max(0, top - gNear - 0.95) * 2.0;
        if (rough >= best) continue;
        // Verify both halves are reachable using the active space's pathfinder.
        if (!sp.path(x, z, fx, fz, 0.30, me, scratch)) continue;
        if (!sp.path(bx, bz, gx, gz, 0.30, me, scratch)) continue;
        best = rough;
        chosen = { x: px, z: pz, fx, fz, bx, bz, nx, nz, ax, az, a, half, top, depth: thin * 2, behind: true, tight: !wide };
      }
    }
    return chosen;
  }
  /** A barrier low enough to climb or lean on, on the way off the road. */
  barrier(x, z, slot, hot = null) {
    const T = { ...this.where(x, z) }, sp = this.space();
    let best = 24, o = null; // metres; one that he cannot get over counts as nine further away
    if (T.lat > 90) return null;
    for (const b of this._near(x, z, 28)) {
      if (b[7]) continue; // a table, a hammock or a foam board carries nobody
      const g = this.ground(b[0], b[2]), h = b[1] + b[5] - g;
      if (h < 0.5 || h > 1.25 || b[1] - b[5] > g + 0.45) continue;
      const c = Math.cos(b[3]),
        s = Math.sin(b[3]),
        alongX = b[4] > b[6],
        half = Math.max(b[4], b[6]),
        thin = Math.min(b[4], b[6]);
      if (half < 0.9 || thin > 0.8) continue; // axes of the box: (c, -s) and (s, c)
      const ax = alongX ? c : s, az = alongX ? -s : c;
      let nx = alongX ? s : c, nz = alongX ? c : -s;
      if (nx * T.ox + nz * T.oz > 0) {
        nx = -nx;
        nz = -nz;
      }
      if (nx * T.ox + nz * T.oz > -0.5) continue;
      let a = clamp((x - b[0]) * ax + (z - b[2]) * az, -(half - 0.5), half - 0.5);
      const w1 = this.actors[1 - slot],
        his = w1?.on && !w1.st.done ? w1.heads : null,
        room = (e, apart, rad = 0.80) => this.swing(b[0] + ax * (a + e), b[2] + az * (a + e), b[1] + b[5], rad) && !(his && Math.hypot(b[0] + ax * (a + e) - his.x, b[2] + az * (a + e) - his.z) < apart); // leg room, and not where the other driver is going
      let legs = false, tight = false; // a wall with a fence on top has none anywhere: he stays in front of it
      seek: for (const rad of [0.80, 0.44]) for (const apart of [1.5, 0]) for (const e of [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.8, -1.8, 2.4, -2.4, 3.2, -3.2, 4.2, -4.2]) if ((!e || Math.abs(a + e) <= half - 0.44) && room(e, apart, rad)) {
        a += e;
        legs = true;
        tight = rad < 0.6;
        break seek;
      }
      const px = b[0] + ax * a, pz = b[2] + az * a, w = this.where(px, pz);
      if (w.lat < w.hw + 0.8 || (x - px) * nx + (z - pz) * nz < 0.1) continue;
      const fx = px + nx * (thin + 0.44), fz = pz + nz * (thin + 0.44), d = Math.hypot(fx - x, fz - z);
      if (d >= 15 || d >= best + 9 || !sp.clear(fx, fz, 0.27, BODY_ID + slot)) continue;
      if (hot && Math.hypot(px - hot[0], pz - hot[2]) < HEAT) continue; // not beside the fire
      const bx = px - nx * (thin + 0.45), bz = pz - nz * (thin + 0.45), top = b[1] + b[5], far = top - this.ground(bx, bz);
      const behind = legs && sp.clear(bx, bz, 0.25, BODY_ID + slot) && far > 0.42 && far < 1.25 && top - this.ground(fx, fz) < 1.25 && thin < 0.45, cost = d + (behind ? (tight ? 1.5 : 0) : 9);
      if (cost >= best) continue;
      best = cost;
      o = { x: px, z: pz, fx, fz, nx, nz, ax, az, a, half, top, depth: thin * 2, behind, tight };
    }
    return o;
  }
  /** Places well off the road and away from the wreck, if there is no barrier to stand behind: [how good, x, z], the best first. */
  safe(x, z, slot, car) {
    const T = { ...this.where(x, z) }, sp = this.space(), y0 = this.ground(x, z), L = [], cam = this.ctx?.camPos, far = cam ? Math.hypot(cam.x - car[0], cam.z - car[2]) : 0;
    for (const d of [10.8, 12.5, 15, 8, 6]) for (let k = 0; k < 24; k++) {
      const a = k * Math.PI / 12, ax = Math.sin(a), az = Math.cos(a), px = car[0] + ax * d, pz = car[2] + az * d;
      if (!sp.clear(px, pz, 0.40, BODY_ID + slot) || Math.abs(this.ground(px, pz) - y0) > 0.18 * Math.hypot(px - x, pz - z) + 0.3) continue;
      const w = this.where(px, pz), off = w.lat - w.hw, out = (px - x) * T.ox + (pz - z) * T.oz;
      if (off < 1.5 || (w.ox * T.ox + w.oz * T.oz) < 0) continue; // never across the road
      // away from the road before anything else, then not far to walk, and rather on the side the cars come from: what hits a wreck pushes it on
      let seen = 0;
      if (far > 5) { // who watches from outside wants to see him, and not from within
        const cx = px - cam.x, cz = pz - cam.z, q = Math.hypot(cx, cz) || 1;
        seen = (q < 4.5 ? -14 : 0) + 3 * Math.min(0, ((car[0] - cam.x) * cx + (car[2] - cam.z) * cz) / (far * q) - 0.9);
      }
      L.push([seen + Math.min(off, 7) * 1.2 + Math.min(0, d - FAR_ENOUGH) * 4 - Math.hypot(px - x, pz - z) * 0.35 - (ax * T.fx + az * T.fz) * 1.2 + (out > 0 ? 1 : 0), px, pz]);
    }
    return L.sort((p, q) => q[0] - p[0]);
  }
  findCar(p) {
    let best = 3, m = null;
    for (const c of this.scene?.children ?? []) if (typeof c.userData?.setEmptySeatShowcase === "function") {
      const d = Math.hypot(c.position.x - p[0], c.position.y - p[1], c.position.z - p[2]);
      if (d < best) {
        best = d;
        m = c;
      }
    }
    return m;
  }
  /** The cockpit camera stays in the seat when he gets up: nobody wants to see him from within. */
  _through(a) {
    const c = this.ctx?.camPos, h = a.m.body.pelvis, C = this._caps ??= new Float64Array(16 * 7), was = a.veiled;
    a.veiled = false;
    if (!c || Math.hypot(c.x - h[0], c.y - h[1], c.z - h[2]) > 1.3) return false;
    for (let i = this.capsules(a.slot, C) - 1; i >= 0; i--) {
      const o = i * 7,
        x = C[o + 3] - C[o],
        y = C[o + 4] - C[o + 1],
        z = C[o + 5] - C[o + 2],
        u = c.x - C[o],
        v = c.y - C[o + 1],
        w = c.z - C[o + 2],
        t = clamp((u * x + v * y + w * z) / (x * x + y * y + z * z || 1), 0, 1);
      if (Math.hypot(u - x * t, v - y * t, w - z * t) - C[o + 6] < (was ? 0.22 : 0.12)) a.veiled = true;
    }
    return a.veiled;
  }
  /** How high a camera has to be at (x, z) so that it does not hang in somebody's head. */
  headroom(x, z) {
    let y = -Infinity;
    for (const a of this.actors) {
      if (!a.on || a.st.seated) continue;
      const h = a.m.body.pos[BONES.head], d = Math.hypot(h[0] - x, h[2] - z);
      if (d < 3.2) y = Math.max(y, h[1] - 0.3 + 1.4 * kit.reach((3.2 - d) / 1.7));
    }
    return y;
  }
  _inside(a) {
    const c = this.ctx?.camPos;
    if (!c || a.st.clearOfCar) return false;
    const h = a.m.body.pos[BONES.head];
    return Math.hypot(c.x - h[0], c.y - h[1] - 0.06, c.z - h[2]) < 0.24;
  }
}
export const _test = { OwnSpace, HALO, POD, haloAt, BODY_ID, Actor };
