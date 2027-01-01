// A body that stands, kneels, steps and works with its hands. Whoever moves it says where the feet, the hips and the
// hands belong; the body finds the rest: it bends as far as the arms need, it lifts one foot after the other, and a foot
// on the ground stays where it is. The result is 31 frames for pit-figures.js. No memory is used up while it moves.
import { kit as K } from "./driver-figure.js";
import { BODY, BONE } from "./pit-figures.js";

const { HIP_H, HIP_X, THIGH, SHIN, WAIST, NECK, SH_X, SH_Y, UPPER, FORE, SOLE, ARM_OUT, LEG_OUT, KNUCKLE, FINGER } = BODY;
const ARM = (UPPER + FORE) * 0.985, LEG = (THIGH + SHIN) * 0.992, KNEE = 0.075;
const FOOT = 7.5;                                // a foot on its way, m/s
const PALM = 0.078, SKIN = 0.030;               // from the wrist to the middle of the palm, and from the bones to the skin of the palm
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
const near = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function turn(f, o, a, p, q) { // the column p turns towards q
  const c = Math.cos(a), s = Math.sin(a);
  for (let k = 0; k < 3; k++) { const u = f[o + p + k], v = f[o + q + k]; f[o + p + k] = c * u + s * v; f[o + q + k] = c * v - s * u; }
}
const rx = (f, o, a) => turn(f, o, a, 3, 6), ry = (f, o, a) => turn(f, o, a, 6, 0), rz = (f, o, a) => turn(f, o, a, 0, 3);
const copy = (f, d, s) => { for (let k = 0; k < 12; k++) f[d + k] = f[s + k]; };
function move(f, o, x, y, z) {
  f[o + 9] += f[o] * x + f[o + 3] * y + f[o + 6] * z; f[o + 10] += f[o + 1] * x + f[o + 4] * y + f[o + 7] * z; f[o + 11] += f[o + 2] * x + f[o + 5] * y + f[o + 8] * z;
}
/** Half way between two frames, at the place of the second. */
function between(f, d, a, b) {
  let x0 = f[a + 3] + f[b + 3], x1 = f[a + 4] + f[b + 4], x2 = f[a + 5] + f[b + 5], l = 1 / (Math.hypot(x0, x1, x2) || 1);
  const y0 = x0 * l, y1 = x1 * l, y2 = x2 * l;
  x0 = f[a] + f[b]; x1 = f[a + 1] + f[b + 1]; x2 = f[a + 2] + f[b + 2]; const t = x0 * y0 + x1 * y1 + x2 * y2; x0 -= t * y0; x1 -= t * y1; x2 -= t * y2; l = 1 / (Math.hypot(x0, x1, x2) || 1); x0 *= l; x1 *= l; x2 *= l;
  f[d] = x0; f[d + 1] = x1; f[d + 2] = x2; f[d + 3] = y0; f[d + 4] = y1; f[d + 5] = y2; f[d + 6] = x1 * y2 - x2 * y1; f[d + 7] = x2 * y0 - x0 * y2; f[d + 8] = x0 * y1 - x1 * y0;
  f[d + 9] = f[b + 9]; f[d + 10] = f[b + 10]; f[d + 11] = f[b + 11];
}

/** Knuckles, finger ends and thumb of a hand. */
export const GRIP = Object.freeze({ LOOSE: [0.25, 0.35, 0.05], TUBE: [1.05, 1.20, 0.55], WHEEL: [0.30, 0.35, -0.10], FLAT: [0.02, 0.05, -0.10], OPEN: [-0.05, -0.05, -0.2], POINT: [0.5, 0.9, 0.4] });

/** How a foot stands: heel 0 flat on the ground, 0.5 on the ball, 2.3 kneeling with the instep down. Fills out with [height of the ankle, how far it lies behind the point that touches]. */
const TOUCH = [[-0.09, -0.07], [-0.09, 0.11], [-0.072, 0.172]];
function sole(heel, out) {
  const c = Math.cos(heel), s = Math.sin(heel); let low = 0;
  for (const [y, z] of TOUCH) low = Math.min(low, y * c - z * s);
  const k = smooth(heel / 0.5), y = TOUCH[1][0] + (TOUCH[2][0] - TOUCH[1][0]) * k, z = TOUCH[1][1] + (TOUCH[2][1] - TOUCH[1][1]) * k;
  out[0] = -low; out[1] = s * y + c * z;
}

const _s = new Float64Array(2), _e = new Float64Array(3), _w = [new Float64Array(3), new Float64Array(3)];

// Rotate palm and fingers as one frame. Blending the axes separately can
// collapse a wrist when the palm turns over to take a tool.
const _palm = K.V(), _tips = K.V(), _across = K.V(), _x = K.V(1, 0, 0), _y = K.V(0, 1, 0), _start = K.Q(), _end = K.Q();
function palmFrame(p) {
  K.set(_palm, p[3], p[4], p[5]);
  if (!K.dot(_palm, _palm)) K.copy(_palm, _x);
  K.unit(_palm, _palm);
  K.set(_tips, p[6], p[7], p[8]);
  K.square(_tips, _tips, _palm, Math.abs(_palm[0]) < 0.8 ? _x : _y);
  K.cross(_across, _palm, _tips);
}

export class Body {
  constructor(seed = 0, thick = false) {
    this.thick = thick;
    this.f = new Float64Array(31 * 12);
    this.seed = seed; this.clock = seed * 7.3;
    this.hip = new Float64Array(3); this.hipV = new Float64Array(3); this.hipTo = new Float64Array([0, 0.885, 0]); this.hipWas = new Float64Array(3); this.hipGo = new Float64Array(3); this.give = new Float64Array(5); this.at = new Float64Array(3);
    this.yaw = 0; this.yawV = 0; this.yawTo = 0; this.lean = 0; this.leanV = 0; this.leanTo = 0; this.side = 0; this.sideTo = 0; this.twist = 0; this.twistTo = 0;
    this.quick = 4.2;                            // and how fast it can move at all, m/s
    this.haste = 9;                              // how quickly the body follows, 1/s
    this.feet = [0, 1].map(() => ({ x: 0, z: 0, yaw: 0, heel: 0, y: 0, tx: 0, tz: 0, tyaw: 0, theel: 0, fx: 0, fz: 0, vx: 0, vz: 0, fyaw: 0, t: 1, walking: false, width: 0, dur: 0.3, high: 0.08 }));
    this.hands = [0, 1].map(() => ({ key: "", t: 1, dur: 0.2, now: new Float64Array(9), from: new Float64Array(9), to: new Float64Array(9), roll: 0, curl: new Float64Array(3), curlFrom: new Float64Array(3), curlTo: GRIP.LOOSE, miss: 0, free: true }));
    this.look = new Float64Array([0, 1.4, 4]); this.hy = 0; this.hp = 0;
    this.brace = this.braceX = this.braceZ = this.braceYaw = 0;
    this.openSide = 0; this.freeSide = 0; this.freeRate = 0; this.padLoad = 0; this.frontPlant = false;
    this.seatBack = 0; this.seatDepth = 0; this.seatBend = 0;
    this.kneeOut = 0; this.stepWidth = 0; this.seatHeight = 0; this.lastSeat = 0; this.floor = 0; this.stride = 0.75; this.slid = 0; this.fresh = true; this.swing = 0;
  }

  /** Where the body belongs: a point on the ground, the way it faces, and a stance in its own frame (+z ahead, +x left). */
  place(x, z, yaw, stance) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    this.hipTo[0] = x + c * (stance.sx || 0) + s * stance.back; this.hipTo[1] = stance.hip; this.hipTo[2] = z - s * (stance.sx || 0) + c * stance.back;
    this.stepWidth = 0; this.seatHeight = 0; this.openSide = 0; this.brace = 0;
    this.yawTo = yaw + (stance.turn || 0); this.leanTo = stance.lean; this.sideTo = stance.tilt || 0; this.twistTo = stance.twist || 0;
    for (let k = 0; k < 2; k++) {
      const p = k ? stance.right : stance.left, f = this.feet[k];
      f.tx = x + c * p[0] + s * p[1]; f.tz = z - s * p[0] + c * p[1]; f.tyaw = yaw + p[2]; f.theel = p[3];
    }
  }

  /** A hand holds something: the middle of the grip, the way the palm looks and the way the fingers point. */
  hold(k, key, px, py, pz, nx, ny, nz, dx, dy, dz, curl, dur = 0.16) {
    const h = this.hands[k];
    if (h.key !== key) { h.key = key; h.from.set(h.now); h.curlFrom.set(h.curl); h.t = this.fresh ? 1 : 0; h.dur = Math.max(dur, 1.5 * Math.hypot(px - h.now[0], py - h.now[1], pz - h.now[2]) / this.quick); }
    let l = 1 / (Math.hypot(nx, ny, nz) || 1); nx *= l; ny *= l; nz *= l;
    const a = dx * nx + dy * ny + dz * nz; dx -= a * nx; dy -= a * ny; dz -= a * nz; l = 1 / (Math.hypot(dx, dy, dz) || 1);
    const t = h.to; t[0] = px; t[1] = py; t[2] = pz; t[3] = nx; t[4] = ny; t[5] = nz; t[6] = dx * l; t[7] = dy * l; t[8] = dz * l;
    h.curlTo = curl; h.free = false;
  }

  /** A hand has nothing to do: it hangs beside the body or rests on a knee. */
  rest(k, on = "side") {
    const h = this.hands[k], key = `rest ${on}`, g = k ? -1 : 1, f = this.f, begins = h.key !== key;
    if (begins) { h.key = key; h.from.set(h.now); h.curlFrom.set(h.curl); h.t = this.fresh ? 1 : 0; }
    const t = h.to; let o, x, y, z, nx, ny, nz, dx, dy, dz;
    if (on === "knee") { // on the thigh, just behind the knee
      o = (BONE.LEG + k * BONE.SIDE + 1) * 12; x = 0; y = -THIGH * 0.80; z = 0.085; nx = 0; ny = 0; nz = -1; dx = -g * 0.35; dy = -1; dz = 0;
    } else {
      const swing = g * this.swing;
      o = 0; x = g * 0.265; y = -0.06 + 0.10 * Math.sin(this.lean) + 0.05 * swing * swing; z = 0.05 + 0.32 * this.lean + 0.17 * swing;
      nx = -g; ny = 0; nz = 0.15; dx = 0; dy = -1; dz = 0.18 - this.lean * 0.5 + 0.28 * swing;
    }
    for (let c = 0; c < 3; c++) {
      t[c] = f[o + 9 + c] + f[o + c] * x + f[o + 3 + c] * y + f[o + 6 + c] * z;
      t[3 + c] = f[o + c] * nx + f[o + 3 + c] * ny + f[o + 6 + c] * nz; t[6 + c] = f[o + c] * dx + f[o + 3 + c] * dy + f[o + 6 + c] * dz;
    }
    if (begins) h.dur = Math.max(0.32, 2.3 * Math.hypot(t[0] - h.now[0], t[1] - h.now[1], t[2] - h.now[2]) / this.quick);
    h.curlTo = on === "knee" ? (this.seatHeight ? GRIP.FLAT : GRIP.WHEEL) : GRIP.LOOSE; h.free = true;
  }

  /** At once where it belongs, without a step. */
  settle() {
    this.fresh = true; this.swing = 0;
    for (const f of this.feet) { f.x = f.tx; f.z = f.tz; f.yaw = f.tyaw; f.heel = f.theel; f.y = this.floor; f.t = 1; }
    this.hip.set(this.hipTo); this.hipWas.set(this.hipTo); this.hipV.fill(0); this.hipGo.fill(0); this.give.fill(0); this.yaw = this.yawTo; this.yawV = 0; this.lean = this.leanTo; this.leanV = 0; this.side = this.sideTo; this.twist = this.twistTo;
    for (const h of this.hands) h.t = 1;
  }

  _plant(x, z, yaw) {
    const f = this.feet[0], tx = f.x - x, tz = f.z - z;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const ahead = tx * s + tz * c, side = tx * c - tz * s;
    return ahead >= .20 && ahead <= .49 && side >= .13 && side <= .47 && Math.abs(near(f.yaw - yaw - .12)) < .35;
  }

  braced() {
    const [a,b] = this.feet;
    return this.brace && a.t >= .91 && b.t >= .91 && this._plant(this.braceX, this.braceZ, this.braceYaw);
  }

  _feet(dt) {
    const [a, b] = this.feet, G = this.hipGo, speed = Math.hypot(G[0], G[2]), run = smooth((speed - 1.3) / 1.2);
    // Each shoe travels a full stride between plants and lands ahead of the hips.
    // When braced against a tool, shorten steps so the hands can stay on the grips.
    const braced = (!this.hands[0].free && this.hands[0].key !== "run") || (!this.hands[1].free && this.hands[1].key !== "run");
    const reaching = this.hands[1].key === "gun" && this.hands[1].t < 1;
    const lead = this.seatHeight ? 0 : braced ? 0.13 * run : (0.25 - 0.13 * run) * smooth(speed / 0.8);
    const far0 = this.stride + 0.75 * (braced ? run : smooth(speed / 1.9)); this.slid = 0;
    for (const f of this.feet) {
      f.tx += G[0] * lead; f.tz += G[2] * lead;
      if (this.brace) {
        const c = Math.cos(this.braceYaw), s = Math.sin(this.braceYaw);
        const ahead = f === a ? .34 : -.13, side = f === a ? .22 : -.14;
        f.tx += (this.braceX + s * ahead + c * side - f.tx) * this.brace;
        f.tz += (this.braceZ + c * ahead - s * side - f.tz) * this.brace;
        f.tyaw += near(this.braceYaw + (f === a ? .12 : -.05) - f.tyaw) * this.brace;
      }
      const heelTo = reaching && f.walking ? f.theel * smooth((this.hands[1].t - .20) / .15) : f.theel;
      if (f.t >= 1) {
        // Let the supporting boot finish its last walking plant. Tipping
        // it up here can put its heel through the other knee on arrival.
        const close = reaching && f.walking && f.theel > 1 && Math.hypot(f.tx - f.x, f.tz - f.z) > 0.12;
        let tilt = heelTo;
        if (close) {
          // A long stride can still put the heel directly below
          // the other knee. Make room across the stance first.
          const dx = a.x - b.x, dz = a.z - b.z, c = Math.cos(this.yaw), s = Math.sin(this.yaw);
          const gap = Math.hypot(dx * c - dz * s, (dx * s + dz * c) * .25);
          tilt *= smooth((gap - .24) / .12);
        }
        f.y = this.floor;
        f.heel += clamp((tilt - f.heel) * (1 - Math.exp(-14 * dt)), -9 * dt, 9 * dt);
        continue;
      }
      // Filter free swing velocity. A late route correction gets the next
      // step, instead of snapping this shoe sideways on touchdown.
      // If a glove takes the gun during a stride, finish the walking
      // step before moving the foot into the kneeling stance.
      const start = f.t, tool = braced && !(f.walking && this.hands[1].key === "gun");
      // Shorten the last step as the hips stop, even when it began in a run.
      const finish = f.dur - this.brace * Math.max(0, f.dur - .24);
      f.t = Math.min(1, f.t + dt / finish);
      let tx = f.tx, tz = f.tz; const d = Math.hypot(tx - f.fx, tz - f.fz);
      if (d > far0) { tx = f.fx + (tx - f.fx) * far0 / d; tz = f.fz + (tz - f.fz) * far0 / d; }
      const s = smooth(f.t), far = 1 - Math.exp(-40 * dt * (1 + 4 * f.t));
      let x = f.fx + (tx - f.fx) * s, z = f.fz + (tz - f.fz) * s;
      // In a tight turn a step aimed straight at the mark can put the left
      // shoe on the right of the supporting foot. Allow for the turn over
      // the next 40 ms, including the overhang of a heel when the toes part.
      // Keep the original width for any walking step already in flight.
      // A shorter stance is enough for the last shuffle under the gun.
      const width = f.width || this.stepWidth || (reaching ? 0.11 : 0);
      if (width) {
        const other = f === a ? b : a, g = f === a ? 1 : -1;
        const yaw = this.yaw + this.yawV * 0.04, u = g * Math.cos(yaw), v = -g * Math.sin(yaw);
        const side = (x - other.x) * u + (z - other.z) * v;
        const toe = f.yaw + clamp(near(f.tyaw - f.yaw), -0.40, 0.40);
        const heel = 0.145 * g * (Math.sin(toe - yaw) - Math.sin(other.yaw - yaw));
        const turnRoom = Math.min(0.05, Math.abs(this.yawV) * 0.01);
        // At a fast crossover the swing filter needs some stopping
        // distance before the inside edge of the shoe reaches the pad.
        // Reserve v²/2a for a sideways stop with part of the available
        // acceleration still following the forward arc.
        const inward = tool ? 0 : Math.min(0, f.vx * u + f.vz * v);
        const braking = Math.min(0.14, inward * inward / 160) * smooth((-inward - 3.2) / 0.8);
        // Cap the sideways reach on a walk. A larger stance can
        // collapse the hips when two consecutive steps turn away.
        const span = clamp(side, width + turnRoom + Math.max(0, heel) + braking, tool ? Infinity : .51 + .17 * this.brace);
        const push = (span - side) * smooth(f.t / 0.2);
        x += u * push; z += v * push;
        // A long stride across a bend can leave the feet farther apart
        // than the knees can span upright. Shorten the step before landing.
        if (!tool && this.stepWidth) {
          const forward = (x - other.x) * v - (z - other.z) * u;
          const trim = forward - clamp(forward, -0.88, 0.88);
          x -= v * trim; z += u * trim;
        }
      }
      let gx = (x - f.x) * (f.t >= 1 ? 1 : far), gz = (z - f.z) * (f.t >= 1 ? 1 : far); const g = Math.hypot(gx, gz), most = FOOT * dt * (tool ? 1 : smooth(Math.min(f.t, 1 - start) / 0.19)); if (g > most) { gx *= most / g; gz *= most / g; } // what is missing then is another step
      if (!tool && dt > 0) {
        const dvx = gx / dt - f.vx, dvz = gz / dt - f.vz, delta = Math.hypot(dvx, dvz), amount = delta > 0 ? Math.min(1, 95 * dt / delta) : 1;
        f.vx += amount * dvx; f.vz += amount * dvz;
        // Take the remaining speed out of a walking step as the
        // operator reaches for the tool and loads the front shoe.
        const land = smooth((1 - start) / (reaching ? .27 : .19));
        gx = f.vx * dt * land; gz = f.vz * dt * land;
      }
      f.x += gx; f.z += gz;
      // A recall can turn the route by 180 degrees. Choose the same
      // arc as the hips even if the foot alone would turn the other way.
      const arc = width ? near(this.yaw - f.fyaw) + clamp(near(f.tyaw - this.yaw), -0.9, 0.9) : near(f.tyaw - f.fyaw);
      const turn = near(f.fyaw + arc * s - f.yaw) * (f.t >= 1 ? 1 : far);
      f.yaw += clamp(turn, -10 * dt, 10 * dt);
      f.y = this.floor + f.high * Math.sin(Math.PI * f.t) * (1 - 0.35 * f.t);
      const toe = heelTo + 0.55 * Math.sin(Math.PI * Math.min(1, f.t * 1.25)) * (f.theel < 1 ? 1 : 0);
      f.heel += clamp((toe - f.heel) * (1 - Math.exp(-22 * dt)), -9 * dt, 9 * dt);
    }
    this.frontPlant = false;
    const need = (f) => {
      const x = f.tx - f.x, z = f.tz - f.z, yaw = Math.abs(near(f.tyaw - f.yaw)), angle = (this.brace ? .145 : .10) * yaw;
      // A walking step can already put the lead boot in a sound brace.
      // If it faces the job and lies forward and outside the hip, let it
      // take the weight while the other knee comes down. Re-step on a
      // turn, an overreach or a change of job.
      if (f === a && f.walking) {
        if (this.brace && this._plant(this.braceX, this.braceZ, this.braceYaw)) return 0;
        if (this.hands[1].key === "gun" && this._plant(this.hipTo[0], this.hipTo[2], this.yawTo)) { this.frontPlant = true; return 0; }
      }
      if (!this.seatHeight) return Math.hypot(x, z) + angle;
      // Near the stool, score only the part of the step the hips can
      // make. Otherwise a blocked foot lifts repeatedly in place.
      const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
      const width = (a.x - b.x) * c - (a.z - b.z) * s;
      const side = (f === a ? 1 : -1) * (x * c - z * s);
      return Math.hypot(s * x + c * z, clamp(width + side, this.stepWidth, 0.51) - width) + angle;
    };
    const air = (a.t < 1) + (b.t < 1), na = a.t < 1 ? 0 : need(a), nb = b.t < 1 ? 0 : need(b);
    const other = a.t < 1 ? a : b;
    // Let the hips pass the supporting shoe before stepping again. A turn or walking
    // step needs support until the other shoe lands. Only a run has flight.
    const travel = braced || this.seatHeight || this.brace > .8 ? 0.045 : clamp(speed * (0.55 - 0.37 * run), 0.045, 0.60 - 0.12 * run);
    // When both shoes trail their targets during acceleration, start before
    // the second leg is forced to reach past its limit.
    if ((air === 0 || (air === 1 && run > 0.5 && other.t > 0.62 - 0.14 * run)) && (Math.max(na, nb) > travel || Math.min(na, nb) > 0.30)) {
      // Release the planted shoe that limits rotation. Two steps with
      // the other foot would leave the hips twisted into the crouch.
      const stuck = f => {
        if (!f.width || f.t < 1 || !(reaching || this.stepWidth)) return false;
        const turn = near(this.yaw - f.yaw);
        return Math.abs(turn) > 0.83 && turn * near(this.yawTo - this.yaw) > 0.2;
      };
      const f = stuck(a) ? a : stuck(b) ? b : na >= nb ? a : b;
      if (f === b && !stuck(b) && ((reaching && this.hands[1].t < .20) || (this.brace > .8 && !na && nb < .15))) return;
      const d = Math.min(far0, f === a ? na : nb);
      f.width = this.stepWidth; f.walking = !braced; f.vx = f.vz = 0; f.t = 0; f.fx = f.x; f.fz = f.z; f.fyaw = f.yaw; f.dur = clamp(0.17 + 0.22 * d, 0.18, 0.36) * (this.haste > 11 ? 0.85 : 1.1); f.high = 0.035 + 0.10 * d;
      // Leave room between the heel and the thigh on the short tuck
      // under a crouch while the right hand first reaches for the gun.
      if (f.theel > 1 && reaching) f.high = Math.min(f.high, 0.05);
      if (run <= 0.5) f.dur = Math.min(f.dur, braced ? 0.15 : this.brace ? .20 : .30);
    }
  }

  /** Everything for this frame, dt seconds after the last one. */
  solve(dt) {
    if (!this.fresh && dt === 0) return this.f;
    const f = this.f, w = this.haste, step = Math.min(dt, 0.05); this.clock += dt;
    if (this.fresh) this.settle();
    this._feet(step);
    // Transfer weight over the planted boot as the opposite pad takes
    // the floor. Sit back again as the gun comes up off the concrete.
    const grip = this.hands[1];
    if (this.frontPlant && grip.t < 1) {
      const shift = .11 * smooth((grip.t - .1) / .4) * smooth((1 - grip.t) / .25);
      this.hipTo[0] += Math.sin(this.yawTo) * shift;
      this.hipTo[2] += Math.cos(this.yawTo) * shift;
    }
    // Free walking has to follow changes of direction from the garage avoidance paths.
    const response = this.hands[0].free && this.hands[1].free ? 60 : 30;
    const spring = (x, v, to, k, go = 0) => k * k * (to - x) + 2 * k * (go - v);
    for (let k = 0; k < 3; k++) { // he keeps up with what he holds and does not trail behind it
      const go = step > 0 ? clamp((this.hipTo[k] - this.hipWas[k]) / step, -3.5, 3.5) : 0; this.hipGo[k] += (go - this.hipGo[k]) * (1 - Math.exp(-response * step)); this.hipWas[k] = this.hipTo[k];
    }
    const stepping = this.stepWidth || (this.feet[0].width && this.feet[0].t < 1) ||
      (this.feet[1].width && this.feet[1].t < 1);
    for (let n = 0, m = 2, h = step / m; n < m && !this.fresh; n++) {
      for (let k = 0; k < 3; k++) { this.hipV[k] += spring(this.hip[k], this.hipV[k], this.hipTo[k], w, this.hipGo[k] * (this.seatHeight ? 0.64 : 1)) * h; this.hip[k] += this.hipV[k] * h; }
      this.yawV += spring(0, this.yawV, near(this.yawTo - this.yaw), w) * h;
      if (stepping) {
        // Do not turn the hips through the supporting ankle on a recall.
        // A shoe in flight may lead the turn, a plant waits for the next step.
        for (const foot of this.feet) {
          const gap = Math.sign(this.yawV) * near(this.yaw - foot.yaw);
          const remaining = (foot.t === 1 ? 0.98 : 1.24) - gap;
          const speed = 9 * smooth(remaining / 0.48);
          this.yawV = clamp(this.yawV, -speed, speed);
        }
      }
      this.yaw += this.yawV * h;
      this.leanV += spring(this.lean, this.leanV, this.leanTo, w) * h; this.lean += this.leanV * h;
    }
    const soft = 1 - Math.exp(-w * 0.8 * step); this.side += (this.sideTo - this.side) * soft; this.twist += (this.twistTo - this.twist) * soft;
    // The forward shoe leads the opposite shoulder and arm, even on a curve.
    const [left, right] = this.feet, action = this.hands[0].key;
    const walking = (action === "rest side" || action === "run") && this.hands[1].key === action;
    const lead = (right.x - left.x) * Math.sin(this.yaw) + (right.z - left.z) * Math.cos(this.yaw);
    const swing = walking ? clamp(lead / 0.55, -1, 1) * smooth((Math.hypot(this.hipGo[0], this.hipGo[2]) - 0.18) / 0.75) : 0;
    this.swing += (swing - this.swing) * (1 - Math.exp(-16 * step));
    this._hands(step, false);
    const give = this.give, side = this.side, back = Math.exp(-5 * step); // how far the body has gone along with the hands
    let hx = this.hip[0] + give[0] * back, hy = this.hip[1] + give[1] * back, hz = this.hip[2] + give[2] * back, lean = this.lean + give[3] * back, twist = this.twist + give[4] * back;
    const striding = walking && this.hipTo[1] > 0.79;
    const breath = Math.sin(this.clock * 1.7) * 0.012, sway = Math.sin(this.clock * 0.63) * 0.010, cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    for (let turnNo = 0; turnNo < 9; turnNo++) {
      // legs decide how high the hips can be
      for (let k = 0; k < 2; k++) {
        const g = k ? -1 : 1, t = this.feet[k]; sole(t.heel, _s); const ax = t.x - Math.sin(t.yaw) * _s[1], ay = t.y + _s[0], az = t.z - Math.cos(t.yaw) * _s[1];
        const jx = hx + cy * g * HIP_X, jz = hz - sy * g * HIP_X, flat = Math.hypot(jx - ax, jz - az), most = ay + Math.sqrt(Math.max(0.01, LEG * LEG - flat * flat)) + HIP_H;
        if (striding) {
          // Shift the hips over the supporting boot before dropping the pelvis.
          // During recovery the swing leg has more horizontal reach.
          const cap = 0.42 + 0.18 * Math.sin(Math.PI * t.t);
          const over = Math.max(0, flat - cap), adjusted = flat - over * 0.85;
          if (flat > cap) { hx -= (jx - ax) * (flat - adjusted) / flat; hz -= (jz - az) * (flat - adjusted) / flat; }
          const y = ay + Math.sqrt(Math.max(0.01, LEG * LEG - adjusted * adjusted)) + HIP_H;
          if (hy > y) hy += (y - hy) * 0.95;
        } else {
          if (hy > most) hy += (most - hy) * 0.9;
          if (flat > 0.62) { const p = (flat - 0.62) / flat; hx -= (jx - ax) * p * 0.6; hz -= (jz - az) * p * 0.6; }
        }
      }
      this._trunk(hx, hy, hz, lean, twist, side, breath, sway);
      // and the arms how far the body bends
      let ex = 0, ey = 0, ez = 0, tw = 0, worst = 0;
      for (let k = 0; k < 2; k++) {
        // rest() uses the last bone frames. On the first tick those are still at world zero.
        if ((this.fresh || this.seatHeight) && this.hands[k].free) continue;
        const o = (BONE.ARM + k * BONE.SIDE) * 12, vx = _w[k][0] - f[o + 9], vy = _w[k][1] - f[o + 10], vz = _w[k][2] - f[o + 11], d = Math.hypot(vx, vy, vz), over = d - ARM;
        if (over > 0) { const p = over / d; ex += vx * p; ey += vy * p; ez += vz * p; tw += (k ? 1 : -1) * (vx * sy + vz * cy) * p; worst = Math.max(worst, over); }
      }
      if (worst < 0.004 || turnNo === 8) break;
      const ahead = ex * sy + ez * cy, across = ex * cy - ez * sy, cl = Math.cos(lean), sl = Math.sin(lean), by = clamp((ahead * cl - ey * sl) / 0.42 * 0.75, -0.25, 0.25), was = lean;
      lean = clamp(lean + by, -0.2, 1.55); const done = (lean - was) * 0.42; twist = clamp(twist + tw * 1.4, -0.8, 0.8);
      const left = (ahead - done * cl) * 0.55; hx += sy * left + cy * across * 0.6; hz += cy * left - sy * across * 0.6; hy += clamp((ey + done * sl) * 0.55, -0.08, 0.05); if (hy < 0.30) hy = 0.30;
    }
    if (this.fresh) { give[0] = hx - this.hip[0]; give[1] = hy - this.hip[1]; give[2] = hz - this.hip[2]; give[3] = lean - this.lean; give[4] = twist - this.twist; } else {
      const m = 3 * step, r = 7 * step; give[0] += clamp(hx - this.hip[0] - give[0], -m, m); give[1] += clamp(hy - this.hip[1] - give[1], -m, m); give[2] += clamp(hz - this.hip[2] - give[2], -m, m);
      give[3] += clamp(lean - this.lean - give[3], -r, r); give[4] += clamp(twist - this.twist - give[4], -r, r);
      const f0 = this.at, gx = this.hip[0] + give[0] - f0[0], gy = this.hip[1] + give[1] - f0[1], gz = this.hip[2] + give[2] - f0[2], g = Math.hypot(gx, gy, gz), most = this.quick * step;
      if (g > most) { const q = 1 - most / g; give[0] -= gx * q; give[1] -= gy * q; give[2] -= gz * q; }
      this._trunk(this.hip[0] + give[0], this.hip[1] + give[1], this.hip[2] + give[2], this.lean + give[3], this.twist + give[4], side, breath, sway);
    }
    // The spring, lean and speed limit can still leave the final ankle out of
    // reach. Use the tilted pelvis axes and lower by the greater shortfall.
    if (striding || (this.hands[1].key === "gun" && this.hands[1].t < 1)) {
      // Keep the knees soft while braking. Start yielding before a
      // swinging leg hits full extension so the opposite pad cannot snap up.
      const margin = .06 * this.brace;
      let lower = -margin;
      for (let k = 0; k < 2; k++) {
        const g = k ? -1 : 1, t = this.feet[k]; sole(t.heel, _s);
        const dx = f[9] + f[0] * g * HIP_X - f[3] * HIP_H - t.x + Math.sin(t.yaw) * _s[1];
        const dz = f[11] + f[2] * g * HIP_X - f[5] * HIP_H - t.z + Math.cos(t.yaw) * _s[1];
        const y = f[10] + f[1] * g * HIP_X - f[4] * HIP_H - t.y - _s[0];
        const over = y - Math.sqrt(Math.max(0.01, LEG * LEG - dx * dx - dz * dz));
        lower = Math.max(lower, over);
      }
      if (margin && lower < margin) lower = (lower + margin) ** 2 / (4 * margin);
      if (lower > 0) {
        give[1] -= lower;
        this._trunk(this.hip[0] + give[0], this.hip[1] + give[1], this.hip[2] + give[2], this.lean + give[3], this.twist + give[4], side, breath, sway);
      }
    }
    // An immediate call can still pull the hips down for several ticks
    // after the first step begins. Carry support until the hips rise.
    if (this.fresh || this.seatHeight) this.lastSeat = this.seatHeight;
    const cushion = this.lastSeat;
    if (cushion && this.hip[1] + give[1] < cushion) {
      give[1] = cushion - this.hip[1];
      this._trunk(this.hip[0] + give[0], cushion, this.hip[2] + give[2], this.lean + give[3], this.twist + give[4], side, breath, sway);
    }
    for (let k = 0; k < 3; k++) this.at[k] = this.hip[k] + give[k];
    this._legs(step);
    // Only now do resting hands have a real torso or knee to follow on the first frame.
    if (this.fresh) {
      this._hands(step, true);
      // The first seated pose needs the same reach as the next tick.
      if (this.lastSeat) this._shoulders(false);
    }
    // A runner can turn through a free glove as it blends from its last
    // position in the lane. Steer the wrist in the solved chest frame.
    // Leave the original target and reach timing alone. Fade before grip.
    const trigger = this.hands[1];
    const reach = walking && this.stepWidth ? smooth((this.hip[1] - 0.70) / 0.12) : trigger.key === "gun" ? smooth((0.87 - trigger.t) / 0.46) : 0;
    // When the free hand braces against the knee, the chest can still
    // fold onto it after the trigger hand has reached the gun.
    const brace = this.hands[0].key === "rest knee" && (trigger.key === "gun" || trigger.key === "rest side")
      ? smooth((this.lean - 0.42) / 0.42) : 0;
    if (reach || brace) for (let k = 0; k < 2; k++) {
      const g = k ? -1 : 1, n = this.hands[k].now, w = _w[k];
      const x = n[0] - f[33], y = n[1] - f[34], z = n[2] - f[35];
      const across = g * (x * f[24] + y * f[25] + z * f[26]);
      const high = x * f[27] + y * f[28] + z * f[29];
      const along = x * f[30] + y * f[31] + z * f[32];
      // Open the arms on rising. A low hand can trail behind the hip,
      // a high one stays in front so the elbow does not flip through it.
      const shift = g * Math.max(0, 0.30 - across);
      const ahead = Math.max(0, Math.min(0.035, high - 0.15) - along);
      const clear = k ? reach : Math.max(reach, brace);
      for (let c = 0; c < 3; c++) w[c] += clear * (shift * f[24 + c] + ahead * f[30 + c]);
    }
    if (this.openSide || trigger.key === "gun" || this.freeSide > 0.000001 || this.padLoad > 0) this._freeGlove(step, cy, sy);
    // A rising thigh can overtake a palm left at the seated mark.
    // Follow the upper face of the thigh, then open over the knee.
    if (this.lastSeat && this.seatDepth) for (let k = 0; k < 2; k++) {
      const h = this.hands[k], w = _w[k];
      if (h.key !== "rest knee" && h.key !== "rest side") continue;
      const t = (BONE.LEG + k * BONE.SIDE + 1) * 12, n = h.now;
      let gap = 0;
      for (let j = 0; j < 3; j++) gap += (w[j] + PALM * n[6 + j] + SKIN * n[3 + j] - f[t + 9 + j]) * f[t + 6 + j];
      const travel = h.key === "rest knee" ? 1 - h.t : h.t;
      const fade = smooth((this.lastSeat + 0.12 - Math.max(this.at[1], this.hip[1])) / 0.064);
      // Radius at the open palm for each suit, then a short lifting arc.
      const target = (this.thick ? 0.122 : 0.1015) + 0.052 * Math.sin(Math.PI * travel) + 0.04 * smooth(travel);
      const lift = fade * Math.max(0, target - gap);
      for (let j = 0; j < 3; j++) w[j] += lift * f[t + 6 + j];
    }
    this._arms(step); this._head(step);
    this.fresh = false;
    return f;
  }

  _trunk(x, y, z, lean, twist, side, breath, sway) {
    const f = this.f, c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    f[0] = c; f[1] = 0; f[2] = -s; f[3] = 0; f[4] = 1; f[5] = 0; f[6] = s; f[7] = 0; f[8] = c; f[9] = x; f[10] = y; f[11] = z;
    ry(f, 0, twist * 0.35); rx(f, 0, lean * 0.42); rz(f, 0, side * 0.3 + sway * 0.5);
    copy(f, 24, 0); move(f, 24, 0, WAIST, 0); ry(f, 24, twist * 0.65 - 0.055 * this.swing); rx(f, 24, lean * 0.58 + breath); rz(f, 24, side * 0.7 - sway);
    between(f, 12, 0, 24);
    this._shoulders(this.fresh);
  }

  _shoulders(fresh) {
    const f = this.f;
    for (let k = 0; k < 2; k++) { // the shoulders go along with what the hands reach for
      const o = (BONE.ARM + k * BONE.SIDE) * 12, g = k ? -1 : 1; copy(f, o, 24); move(f, o, g * SH_X, SH_Y, 0);
      let vx = _w[k][0] - f[o + 9], vy = _w[k][1] - f[o + 10], vz = _w[k][2] - f[o + 11]; const d = Math.hypot(vx, vy, vz) || 1, far = fresh && this.hands[k].free ? 0 : 0.045 * smooth((d - 0.36) / 0.16) / d;
      f[o + 9] += vx * far; f[o + 10] += vy * far; f[o + 11] += vz * far;
    }
  }

  _hands(step, posed) {
    // hands on their way from one thing to the next
    for (let k = 0; k < 2; k++) {
      const h = this.hands[k];
      if (this.fresh && h.free) {
        if (!posed) continue;
        this.rest(k, h.key === "rest knee" ? "knee" : "side");
      } else if (posed) continue;
      const prev = smooth(h.t), n = h.now;
      h.t += step / h.dur;
      if (h.t > 1 - 1e-10) h.t = 1;
      const s = smooth(h.t);
      for (let j = 0; j < 3; j++) n[j] = h.from[j] + (h.to[j] - h.from[j]) * s;
      if (h.t < 1) {
        // Lift clear when letting go. Reaches for moving tools take the direct path.
        if (h.free || h.curlTo === GRIP.OPEN) {
          const span = Math.hypot(h.to[0] - h.from[0], h.to[2] - h.from[2]);
          n[1] += Math.min(0.03, span * 0.08) * 4 * s * (1 - s);
        }
        palmFrame(n);
        K.fromAxes(_start, _palm, _tips, _across);
      }
      palmFrame(h.to);
      if (h.t < 1) {
        K.fromAxes(_end, _palm, _tips, _across);
        // Take the remaining angle from the current pose so moving tools can cross 180 degrees.
        K.slerp(_start, _start, _end, (s - prev) / Math.max(1e-10, 1 - prev));
        K.turn(_palm, _start, _x); K.turn(_tips, _start, _y);
        // Release early. Wrap the knuckles, fingertips and then thumb as contact approaches.
        for (let j = 0; j < 3; j++) {
          const open = Math.min(0.08, h.curlTo[j]), close = 0.52 + j * 0.05;
          h.curl[j] = h.curlFrom[j] + (open - h.curlFrom[j]) * smooth(h.t / 0.38) + (h.curlTo[j] - open) * smooth((h.t - close) / (1 - close));
        }
      } else h.curl.set(h.curlTo);
      n.set(_palm, 3); n.set(_tips, 6);
      for (let c = 0; c < 3; c++) _w[k][c] = n[c] - n[6 + c] * PALM - n[3 + c] * SKIN;
    }
  }

  // Steer only the unoccupied hand after the legs and trunk have settled.
  // Keep the grip solver intact and let the offset out before a new grasp.
  _freeGlove(step, cy, sy) {
    const f = this.f, idle = this.hands[0], wrist = _w[0], trigger = this.hands[1];
    const carrying = trigger.key === "gun";
    const sideArm = carrying && idle.key === "rest side" ? 1 : this.openSide;
    const onKnee = carrying && idle.key === "rest knee" && this.frontPlant;
    const fade = idle.free ? 1 : smooth(1 - 1.5 * idle.t);
    if (sideArm || this.freeSide > 0.000001) {
      const knee = (BONE.LEG + 3) * 12 + 9;
      const across = (f[knee] - wrist[0]) * cy - (f[knee + 2] - wrist[2]) * sy;
      // Take the fingertips around the outside of the pad. Draw the arm
      // back to the body once the operator has the gun and sits upright.
      const settle = smooth((0.85 - this.lean) / 0.50) * smooth((trigger.t - 0.65) / 0.35);
      const target = sideArm * clamp(across + .245 - .060 * settle, 0, .32);
      if (this.fresh) { this.freeSide = target; this.freeRate = 0; }
      else {
        // Critically damp the opening as the leading knee comes forward.
        const rate = 22, decay = Math.exp(-rate * step), d = this.freeSide - target;
        const v = (this.freeRate + rate * d) * step;
        this.freeSide = target + (d + v) * decay;
        this.freeRate = (this.freeRate - rate * v) * decay;
      }
      const open = this.freeSide * fade, back = 0.08 * open * smooth((this.lean - 0.20) / 0.55);
      wrist[0] += open * cy - back * sy; wrist[2] -= open * sy + back * cy;
    }
    if (onKnee || this.padLoad > 0) {
      // The thicker knee pad needs more room.
      // Lift over the changing angle of the thigh before settling on it.
      this.padLoad = this.fresh ? Number(onKnee) : clamp(this.padLoad + (onKnee ? 12 : -6) * step, 0, 1);
      const weight = smooth(this.padLoad) * fade;
      const folded = smooth((this.lean - 0.32) / 0.19);
      const across = (this.thick ? 0.055 : 0.045) * folded * weight;
      wrist[0] += cy * across; wrist[2] -= sy * across;
      wrist[1] += weight * ((this.thick ? 0.070 : 0.024) + 0.05 * folded * (1 - smooth((this.lean - 0.60) / 0.32)));
    }
  }

  _arms(step) {
    const f = this.f;
    for (let k = 0; k < 2; k++) {
      const g = k ? -1 : 1, b = (BONE.ARM + k * BONE.SIDE) * 12, h = this.hands[k], n = h.now, W = _w[k];
      const sx = f[b + 9], sy = f[b + 10], sz = f[b + 11]; let ux = W[0] - sx, uy = W[1] - sy, uz = W[2] - sz; const far = Math.hypot(ux, uy, uz) || 1e-6, d = clamp(far, 0.09, ARM);
      ux /= far; uy /= far; uz /= far; h.miss = h.free ? 0 : Math.max(0, far - ARM);
      // Open the elbow away from the ribs mid-reach.
      const out = g * (0.55 + 0.64 * h.t * (1 - h.t));
      let px = out * f[24] - 0.75 * f[27] - 0.45 * f[30], py = out * f[25] - 0.75 * f[28] - 0.45 * f[31] - 0.35, pz = out * f[26] - 0.75 * f[29] - 0.45 * f[32];
      px -= n[6] * 0.35; py -= n[7] * 0.35; pz -= n[8] * 0.35;
      const t = px * ux + py * uy + pz * uz; px -= t * ux; py -= t * uy; pz -= t * uz; let l = 1 / (Math.hypot(px, py, pz) || 1); px *= l; py *= l; pz *= l;
      const a = clamp((UPPER * UPPER + d * d - FORE * FORE) / (2 * UPPER * d), -1, 1), q = Math.sqrt(1 - a * a);
      const ax = ux * a + px * q, ay = uy * a + py * q, az = uz * a + pz * q, ex = sx + ax * UPPER, ey = sy + ay * UPPER, ez = sz + az * UPPER; // upper arm and elbow
      let bx = sx + ux * d - ex, by = sy + uy * d - ey, bz = sz + uz * d - ez; l = 1 / (Math.hypot(bx, by, bz) || 1); bx *= l; by *= l; bz *= l;
      const r = ax * -px + ay * -py + az * -pz; let zx = -px - r * ax, zy = -py - r * ay, zz = -pz - r * az; l = 1 / (Math.hypot(zx, zy, zz) || 1); zx *= l; zy *= l; zz *= l;
      const u = b + 12, m = b + 36, w = b + 48; // x = y cross z, with y up the arm
      const hx = -ay * zz + az * zy, hy = -az * zx + ax * zz, hz = -ax * zy + ay * zx;
      f[u] = hx; f[u + 1] = hy; f[u + 2] = hz; f[u + 3] = -ax; f[u + 4] = -ay; f[u + 5] = -az; f[u + 6] = zx; f[u + 7] = zy; f[u + 8] = zz; f[u + 9] = sx; f[u + 10] = sy; f[u + 11] = sz;
      f[m] = hx; f[m + 1] = hy; f[m + 2] = hz; f[m + 3] = -bx; f[m + 4] = -by; f[m + 5] = -bz; f[m + 6] = hy * -bz - hz * -by; f[m + 7] = hz * -bx - hx * -bz; f[m + 8] = hx * -by - hy * -bx; f[m + 9] = ex; f[m + 10] = ey; f[m + 11] = ez;
      // the shoulder turns half as far as the arm
      copy(f, w, u); rz(f, w, -g * ARM_OUT); f[w + 9] = sx; f[w + 10] = sy; f[w + 11] = sz; between(f, b, 24, w);
      // hand: fingers along -y, palm towards the other hand
      const wx = ex + bx * FORE, wy = ey + by * FORE, wz = ez + bz * FORE;
      f[w] = -g * n[3]; f[w + 1] = -g * n[4]; f[w + 2] = -g * n[5]; f[w + 3] = -n[6]; f[w + 4] = -n[7]; f[w + 5] = -n[8];
      f[w + 6] = f[w + 1] * f[w + 5] - f[w + 2] * f[w + 4]; f[w + 7] = f[w + 2] * f[w + 3] - f[w] * f[w + 5]; f[w + 8] = f[w] * f[w + 4] - f[w + 1] * f[w + 3]; f[w + 9] = wx; f[w + 10] = wy; f[w + 11] = wz;
      // the forearm takes part in the turn of the hand
      const cs = f[w] * f[m] + f[w + 1] * f[m + 1] + f[w + 2] * f[m + 2], sn = f[w] * f[m + 6] + f[w + 1] * f[m + 7] + f[w + 2] * f[m + 8];
      const roll = clamp(Math.atan2(-sn, cs), -2.4, 2.4) * 0.5;
      h.roll = this.fresh ? roll : h.roll + clamp(roll - h.roll, -9 * step, 9 * step);
      ry(f, m, h.roll);
      between(f, b + 24, u, m);
      copy(f, w + 12, w); move(f, w + 12, 0, -KNUCKLE, 0); rz(f, w + 12, -g * h.curl[0]);
      copy(f, w + 24, w + 12); move(f, w + 24, 0, -FINGER, 0); rz(f, w + 24, -g * h.curl[1]);
      copy(f, w + 36, w); move(f, w + 36, -g * 0.014, -0.030, 0.018); rz(f, w + 36, -g * h.curl[2]); rx(f, w + 36, h.curl[2] * 0.25);
    }
  }

  _legs(step) {
    // Keep the fold on the first walking tick of an immediate call. Release
    // it as the hips rise, and clear it before the next kneel.
    const seated = this.lastSeat ? smooth((this.lastSeat + 0.12 - this.at[1]) / 0.12) : 0;
    if (!seated) this.lastSeat = 0;
    const f = this.f, trigger = this.hands[1];
    // Let the pads pass each other when walking. At pickup a close
    // stance needs a little more room until the rear foot tucks under.
    // Ease the pole back on a recall, even if the hand changes target.
    let spread = 0;
    if (this.stepWidth) {
      // During a sidestep the hips can pass outside both boots.
      // Open the knees so the passing shin clears the loaded pad.
      const [a, b] = this.feet, x = (a.x + b.x) * .5 - this.at[0], z = (a.z + b.z) * .5 - this.at[2];
      const shift = Math.abs(x * Math.cos(this.yaw) - z * Math.sin(this.yaw));
      spread = (.25 + .08 * smooth((shift - .09) / .12)) * smooth((this.hip[1] - .70) / .09);
    } else if (trigger.key === "gun" && trigger.t < 0.5) {
      const a = this.feet[0], b = this.feet[1];
      const width = (a.x - b.x) * Math.cos(this.yaw) - (a.z - b.z) * Math.sin(this.yaw);
      spread = 0.42 * smooth((0.38 - width) / 0.12) * smooth((0.5 - trigger.t) / 0.25);
    }
    this.kneeOut += clamp(spread - this.kneeOut, -3.5 * step, 3.5 * step);
    for (let k = 0; k < 2; k++) {
      const g = k ? -1 : 1, b = (BONE.LEG + k * BONE.SIDE) * 12, t = this.feet[k]; copy(f, b, 0); move(f, b, g * HIP_X, -HIP_H, 0);
      const jx = f[b + 9], jy = f[b + 10], jz = f[b + 11]; sole(t.heel, _s); const ax = t.x - Math.sin(t.yaw) * _s[1], ay = t.y + _s[0], az = t.z - Math.cos(t.yaw) * _s[1];
      let ux = ax - jx, uy = ay - jy, uz = az - jz; const far = Math.hypot(ux, uy, uz) || 1e-6, d = clamp(far, 0.12, THIGH + SHIN - 1e-4); ux /= far; uy /= far; uz /= far;
      const yaw = this.yaw + near(t.yaw - this.yaw) * 0.6 + g * (0.10 + this.kneeOut); let px = Math.sin(yaw), py = 0.12, pz = Math.cos(yaw);
      const s = px * ux + py * uy + pz * uz; px -= s * ux; py -= s * uy; pz -= s * uz; let l = 1 / (Math.hypot(px, py, pz) || 1); px *= l; py *= l; pz *= l;
      const a = clamp((THIGH * THIGH + d * d - SHIN * SHIN) / (2 * THIGH * d), -1, 1); let q = Math.sqrt(1 - a * a), cx = ux * a + px * q, cyy = uy * a + py * q, cz = uz * a + pz * q;
      // Rotate the pole on the intersection circle. The previous knee
      // projected onto this circle picks the continuous branch as we kneel.
      const flat = Math.hypot(ux, uz), radius = q * THIGH;
      if (flat > 1e-5 && radius > 1e-5) {
        const sine = px * uz - pz * ux;
        let theta = Math.atan2(sine, -py), was = theta;
        const small = 0.01; // soften the last centimetre as the pad takes weight
        // While stepping round a corner, the last knee can lie behind
        // the new hip-to-ankle axis. Follow the steered shoe in that case.
        if (!(this.stepWidth && this.hipTo[1] > 0.79) && !this.fresh && step > 0 && radius > 0.05) {
          const knee = b + 3 * 12 + 9;
          const rx = f[knee] - jx, ry = f[knee + 1] - jy, rz = f[knee + 2] - jz;
          was = Math.atan2(rx * uz - rz * ux, (rx * ux + rz * uz) * uy - flat * flat * ry);
          const limit = 4.6 * step / radius;
          theta = was + clamp(near(theta - was), -limit, limit);
        }
        const centre = jy + THIGH * uy * a - this.floor - KNEE, depth = radius * flat;
        const h = centre - depth * Math.cos(theta);
        if (h < small) {
          const y = h < -small ? 0 : (h + small) ** 2 / (4 * small);
          theta = (was < 0 ? -1 : 1) * Math.acos(clamp((centre - y) / depth, -1, 1));
        }
        const out = Math.sin(theta), down = Math.cos(theta);
        px = (down * ux * uy + out * uz) / flat;
        py = -down * flat;
        pz = (down * uz * uy - out * ux) / flat;
        cx = ux * a + px * q; cyy = uy * a + py * q; cz = uz * a + pz * q;
      }
      const kx = jx + cx * THIGH, ky = jy + cyy * THIGH, kz = jz + cz * THIGH; let bx = jx + ux * d - kx, by = jy + uy * d - ky, bz = jz + uz * d - kz; l = 1 / (Math.hypot(bx, by, bz) || 1); bx *= l; by *= l; bz *= l;
      const r = cx * px + cyy * py + cz * pz; let zx = px - r * cx, zy = py - r * cyy, zz = pz - r * cz; l = 1 / (Math.hypot(zx, zy, zz) || 1); zx *= l; zy *= l; zz *= l;
      const u = b + 12, m = b + 36, w = b + 48, hx = -cyy * zz + cz * zy, hy = -cz * zx + cx * zz, hz = -cx * zy + cyy * zx;
      f[u] = hx; f[u + 1] = hy; f[u + 2] = hz; f[u + 3] = -cx; f[u + 4] = -cyy; f[u + 5] = -cz; f[u + 6] = zx; f[u + 7] = zy; f[u + 8] = zz; f[u + 9] = jx; f[u + 10] = jy; f[u + 11] = jz;
      f[m] = hx; f[m + 1] = hy; f[m + 2] = hz; f[m + 3] = -bx; f[m + 4] = -by; f[m + 5] = -bz; f[m + 6] = hy * -bz - hz * -by; f[m + 7] = hz * -bx - hx * -bz; f[m + 8] = hx * -by - hy * -bx; f[m + 9] = kx; f[m + 10] = ky; f[m + 11] = kz;
      copy(f, w, u); rz(f, w, -g * LEG_OUT); f[w + 9] = jx; f[w + 10] = jy; f[w + 11] = jz; between(f, b, 0, w);
      // Preserve the rounded contact patch that linear skinning loses when
      // seated. Change only the fabric guide between pelvis and thigh.
      if (seated) {
        rx(f, b, -this.seatBend * seated);
        f[b + 10] -= this.seatDepth * seated;
        f[b + 9] -= Math.sin(this.yaw) * this.seatBack * seated;
        f[b + 11] -= Math.cos(this.yaw) * this.seatBack * seated;
      }
      between(f, b + 24, u, m);
      const c = Math.cos(t.yaw), e = Math.sin(t.yaw);
      f[w] = c; f[w + 1] = 0; f[w + 2] = -e; f[w + 3] = 0; f[w + 4] = 1; f[w + 5] = 0; f[w + 6] = e; f[w + 7] = 0; f[w + 8] = c; f[w + 9] = kx + bx * SHIN; f[w + 10] = ky + by * SHIN; f[w + 11] = kz + bz * SHIN;
      rx(f, w, t.heel); rz(f, w, g * LEG_OUT);
    }
  }

  _head(dt) {
    const f = this.f, o = BONE.HEAD * 12, n = BONE.NECK * 12; copy(f, n, 24); move(f, n, 0, NECK, 0); copy(f, o, n);
    const vx = this.look[0] - f[n + 9], vy = this.look[1] - (f[n + 10] + 0.12), vz = this.look[2] - f[n + 11];
    const x = vx * f[24] + vy * f[25] + vz * f[26], y = vx * f[27] + vy * f[28] + vz * f[29], z = vx * f[30] + vy * f[31] + vz * f[32];
    const yaw = clamp(Math.atan2(x, Math.max(z, 0.05 * Math.abs(x))), -1.15, 1.15), pitch = clamp(-Math.atan2(y, Math.hypot(x, z)), -0.95, 0.75), k = this.fresh ? 1 : 1 - Math.exp(-9 * dt);
    this.hy += (yaw + 0.05 * Math.sin(this.clock * 0.9) - this.hy) * k; this.hp += (pitch - this.hp) * k;
    ry(f, n, this.hy * 0.5); rx(f, n, this.hp * 0.5); ry(f, o, this.hy); rx(f, o, this.hp);
  }
}
