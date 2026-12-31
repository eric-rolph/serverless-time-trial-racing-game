// One crew at one box: fifteen people, four guns, two jacks and four wheels that change places with those of the car.
// Things move first and the hands follow them: every path here is the path of a wheel, a gun or a jack, and whoever
// holds it is placed so that he can reach it. All in the frame of the box: +z the way the cars drive, +x to their left.
import { Body, GRIP, smooth } from "./pit-body.js";
import { CREW_A, CREW_B, GUN, JACK } from "./pit-figures.js";
import { PitRoom } from "./pit-room.js";
import { HUB_R } from "./car-size.js";
import { LOOSEN, BACK_OFF, REMOVE, FIT, TIGHTEN, RELEASE, DETACH, SEAT, noseProgress } from "./pit-work-timing.js";

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const mix = (a, b, t) => a + (b - a) * t, near = (a) => Math.atan2(Math.sin(a), Math.cos(a));
export const HUB_X = 0.84, HUB_Z = 1.30, TYRE = 0.33, NUT = 0.118;
const REST = 0.337;                            // height of a wheel that stands on the ground
const GUN_OUT = 0.47;                          // how far the gun draws back to let the wheels pass
const WALK = 1.6;                               // how fast they follow the car while it rolls in, m/s
const LIFT = 0.095, NOSE = 2.29, TAIL = HUB_R - 0.65; // height of the car on its jacks, and where they take hold of it
const TALL = 2.92, SOLE = 0.03;                 // the tail stands higher than the nose: so much taller is the arm of the rear jack, above its foot

// where the jacks are parked between two stops, [towards the garages, ahead, turned from the way the cars drive towards the lane]
const PARK = [[1.92, 5.22, 1.57], [1.92, -4.35, 0.12]];
const RETURN_PICKUP = 0.39;                      // on a repeat repair, leave room for a step around the stand
const BLANKET = 38;                             // so far away the car is when the blankets come off, m

// feet: [to the left, ahead, turned, heel]
const STAND = { hip: 0.885, back: 0, lean: 0.03, left: [0.12, 0.13, 0.16, 0], right: [-0.12, 0.09, -0.16, 0] };
const EASY = { hip: 0.878, back: -0.02, lean: 0.02, sx: 0.03, tilt: 0.03, left: [0.13, 0.10, 0.30, 0], right: [-0.14, 0.16, -0.22, 0] };
const KNEEL = { hip: 0.515, back: 0, lean: 0.30, left: [0.17, 0.44, 0.12, 0], right: [-0.12, -0.23, -0.05, 1.3] };
const KNEEL_L = { hip: 0.515, back: 0, lean: 0.36, left: [0.13, -0.23, 0.05, 1.3], right: [-0.18, 0.42, -0.12, 0] };
const BENT = { hip: 0.75, back: -0.16, lean: 0.78, left: [0.23, 0.20, 0.28, 0], right: [-0.22, 0.04, -0.28, 0] };
const PUSH = { hip: 0.845, back: -0.04, lean: 0.20, left: [0.11, 0.26, 0.05, 0], right: [-0.12, -0.10, -0.15, 0.25] };
const PRESS = { hip: 0.77, back: -0.02, lean: 0.52, left: [0.13, 0.24, 0.05, 0], right: [-0.14, -0.12, -0.15, 0.3] };

const SOFT = 1.95;                              // nothing and nobody moves faster until the work begins, m/s
const LEVER = 0.18, PAD = 0.47;                // how far a jack turns under the hands, and its arm under the car
const REAR = [1.28, -2.5, 0.25];               // where the rear jack waits: out of the way of the tyres, behind, turned in
const READY = { hip: 0.70, back: -0.06, lean: 0.62, left: [0.20, 0.16, 0.25, 0], right: [-0.20, -0.10, -0.25, 0.1] }; // on the jump: knees bent, weight ahead
const HELMETS = [0, 3, 0, 4, 0, 1, 0, 3, 0, 0, 4, 1, 0]; // their designs, as PitFigures counts them
const GUNNER = 0, OFF = 1, ON = 2;
export const CREW = 15;                        // 3 at each wheel, 2 at the jacks and the one who lets the car go; the player has 4 more for the nose
const SIDE = 0.80;                             // where the jack takes hold when the nose has to come off: at the side of the floor
const AROUND = [[1.48, 3.13, -2.52], [0.66, 2.75, -2.75], [0.42, 1.25, -2.65], [0.74, 0.08, -1.75], [1 + SIDE, 0, -Math.PI / 2]]; // and the way there, before the car comes
export const STAND_YAW = 0.8;                  // how far the stand is turned towards the lane
export const SPARE_Y = 0.80;                   // height of the spare front wing on its stand

const _g = new Float64Array(3), _n = new Float64Array(3), _d = new Float64Array(3);

function frame(f, px, py, pz, zx, zy, zz) { // z as given, y as near to upright as that allows
  let l = 1 / (Math.hypot(zx, zy, zz) || 1); zx *= l; zy *= l; zz *= l;
  let xx = zz, xz = -zx; l = 1 / (Math.hypot(xx, xz) || 1); xx *= l; xz *= l;
  f[0] = xx; f[1] = 0; f[2] = xz; f[6] = zx; f[7] = zy; f[8] = zz; f[3] = zy * xz; f[4] = zz * xx - zx * xz; f[5] = -zy * xx; f[9] = px; f[10] = py; f[11] = pz;
}
const spin = (f, a) => { const c = Math.cos(a), s = Math.sin(a); for (let k = 0; k < 3; k++) { const u = f[k], v = f[3 + k]; f[k] = c * u + s * v; f[3 + k] = c * v - s * u; } };
const put = (f, x, y, z, o) => { for (let k = 0; k < 3; k++) o[k] = f[k] * x + f[3 + k] * y + f[6 + k] * z + f[9 + k]; };
const dir = (f, x, y, z, o) => { for (let k = 0; k < 3; k++) o[k] = f[k] * x + f[3 + k] * y + f[6 + k] * z; };

/** How far a new thing has come after `since` seconds that take `long`. */
const after = (t, start, long) => smooth((t - start) / long);
const brisk = (t) => { t = clamp(t, 0, 1); return t < 0.2 ? t * t / 0.32 : t > 0.8 ? 1 - (1 - t) * (1 - t) / 0.32 : (t - 0.1) / 0.8; }; // starts and ends softly, runs evenly
const bend = (a, b, c, d, t) => { const u = 1 - t; return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d; };

export class PitCrew {
  /** sideX: +1 when the garages are on the left of the cars. reel: heights and places the hoses hang from. */
  constructor(seed, sideX, spare = false) {
    this.side = sideX; this.spare = spare; this.turn = Math.round(seed * 3);
    this.kinds = Array.from({ length: spare ? CREW + 4 : CREW }, (_, i) => ((i * 7 + seed * 3) % 5 < 2 ? CREW_B : CREW_A));
    this.people = this.kinds.map((kind, i) => new Body(seed + i * 1.37, kind === CREW_B));
    this.signal = { turn: 0, rate: 0, face: 0, rollRate: 0, curl: new Float64Array(3), recalled: false, offset: 0 };
    this.rows = null; this.guns = null; this.jacks = null;
    // corners as the pit lane counts them: front left, front right, rear left, rear right
    this.corners = [0, 1, 2, 3].map((k) => ({ g: k % 2 ? -1 : 1, e: k < 2 ? 1 : -1, x: 0, y: REST, z: 0, p: 0, sx: 0, sz: 0, keep: 1,
      gun: new Float64Array(12), old: { x: 0, y: 0, z: 0, yaw: 0, shift: 0 }, fresh: { x: 0, y: 0, z: 0, yaw: 0, flat: 0 }, fire: 0, warm: 1, taken: 1, carry: 1, letGo: 0, cover: { x: 0, y: 0, z: 0, yaw: 0, flat: 0 } }));
    this.jack = [new Float64Array(12), new Float64Array(12)]; this.pads = [new Float64Array(12), new Float64Array(12)]; this.pull = [0, 0]; // how far down the handles are
    this.mode = "wait"; this.t = 0; this.ax = this.gx = 0; this.az = this.gz = 0; this.ayaw = this.gyaw = 0; this.v = 0; this.near = false;
    this.brakes = 8.5; this.serve = -1; this.gone = -1; this.dur = 2.4; this.prog = 0; this.lift = 0; this.under = 0; this.behind = 0; this.fresh = true; this.holdingClear = false; this.reentry = null; this.hoses = new Float64Array(4 * 6);
    this.driver = new Float64Array([0, 0.9, 0]);
    // the nose with its front wing: `on` it is changed in this stop, `w` how far that has come, `side` the jack stands at the side for it
    this.wing = { on: false, w: 0, dur: 5, side: false, way: 0, pivot: [0.6, -0.12, 2.1], torn: [false, false, false], half: [0.97, 0.97], old: { x: 0, y: 0, z: 0, yaw: 0 }, neu: { x: 0, y: 0, z: 0, yaw: 0 } };
    this.room = new PitRoom(sideX, this.kinds); this.home = false; this.hot = false; this.parked = [0, 0]; // the garage they sit in between two stops, and how far the jacks are parked there
    this.stand = [3.55, 4.3];                     // where the new one waits: in the garage, and ahead
  }

  /** Bodies and tools from the common draw. False while there are not enough. */
  dress(figures, look, lead = look) {
    if (this.rows) { // everybody has his number, and suit and helmet are not equally old
      this.rows.forEach((r, i) => { const n = this.people.length, chief = i >= 12 && i < CREW; figures.dress(r, i < n ? { ...(chief ? lead : look), number: i + 1, design: chief ? 0 : HELMETS[(i + this.turn) % HELMETS.length], wear: (i * 0.618 + this.turn * 0.37) % 1 } : look); }); return true;
    }
    const rows = [], drop = () => { for (const i of rows) figures.drop(i); return false; };
    for (const kind of [...this.kinds, GUN, GUN, GUN, GUN, JACK, JACK]) { const i = figures.take(kind, look); if (i < 0) return drop(); rows.push(i); }
    this.rows = rows; return this.dress(figures, look, lead);
  }
  undress(figures) { if (this.rows) for (const i of this.rows) figures.drop(i); this.rows = null; }

  /** Everybody at once where he belongs. */
  settle() { this.fresh = true; }

  /**
   * What the car does: near, its place, yaw and speed in this frame, how high it is lifted; `corner` the progress at
   * each wheel, `serving`, `prog` of the whole stop and `released`.
   */
  update(dt, car) {
    this.t += dt; const was = this.mode;
    if (this.fresh) { for (const b of this.people) b.fresh = true; for (const q of this.corners) q.tx = q.ty = q.tz = q.zy = undefined; this.fx = this.fz = this.bx = this.bz = undefined; }
    if (car.near && dt > 0 && !this.fresh) this.brakes += (clamp((this.v - car.v) / dt, 4, 14) - this.brakes) * (1 - Math.exp(-7 * dt)); else if (!car.near) this.brakes = 8.5;
    const slowing = dt > 0 ? (this.v - car.v) / dt : 0;
    this.v = car.v;
    if (car.released && was !== "wait") this.mode = "go"; else if (car.serving) this.mode = "serve"; else if (was === "go" && !car.unseen) this.mode = "go"; // nothing is put back while somebody looks
    else if (car.coming) this.mode = "ready"; else this.mode = "wait";
    // Traffic can take the release back after all four wheels are secure.
    // The car stays down. The jack operators finish clearing the lane
    // while the signaller raises the stop hand again.
    this.holdingClear = !this.fresh && !car.unseen && this.mode === "serve" && (was === "go" || this.holdingClear)
      && car.prog >= 0.95 && (1 - car.prog) * (car.serviceDuration || this.dur) < 0.13 && car.corner.every(p => p === 1);
    const revoked = was === "go" && this.holdingClear;
    // A camera can stay at the box for the whole lap. On a fresh approach
    // let the jack operators walk back before the car reaches the marks.
    // A slow car can enter the lane without ever raising the hurry flag.
    if (this.fresh || car.unseen || car.released || this.mode === "wait") this.reentry = null;
    else if (this.mode === "go" && ((car.hurry && car.z < -30) || (car.coming && car.z < -8))) {
      this.reentry ??= { back: this.wing.side ? 0 : 1, fromWing: this.wing.side, age: 0, cue: 0, called: false, clear: 0, trail: 0, rush: false };
    }
    const ordered = this.spare && (car.wingSwap ?? !!car.hurt);
    // During the approach a well-defined braking arc gives a
    // better stop estimate than the nominal point under the sign.
    const predicted = this.reentry && slowing > 2 ? car.z + .5 * car.v * (car.v / slowing + dt) : Infinity;
    let prep = this.reentry;
    const returned = prep && was === "go" && this.mode === "serve";
    // Visual anticipation only. The service controller owns the
    // actual 4.2 m stop window and 1.35 m/s threshold.
    const brakingInBox = Math.abs(predicted) <= 4.25;
    if (prep) {
      // A car can cross the marks without ever serving or releasing.
      // Allow one sidestep before the axle reaches the pad. A side
      // lift stands further upstream than a jack under the nose.
      const sideJack = this.wing.way > 0 || ordered;
      const close = car.z - this.az > -Math.max(sideJack ? 3.3 : 0, car.v * .89 - (sideJack ? 0 : 1.3));
      const missed = close && (car.z > 4.2 || (predicted > 4.2 && car.v >= 1.35));
      prep.called ||= car.coming;
      const pacing = car.v < 5 && car.z < 3 && car.z - this.az < .25;
      const standBy = this.mode === "go" && ((missed && !pacing) || (!car.coming && (prep.called || !car.hurry)));
      prep.clear = clamp(prep.clear + (standBy ? dt / .84 : -dt / (car.v < 2.5 ? .69 : .83)), 0, 1);
      prep.back = Math.max(0, prep.back - dt / 1.1);
      if (standBy && !car.coming && !car.hurry && prep.clear === 1 && !this.wing.way) prep = this.reentry = null;
    }
    if (was === "go" && this.mode !== "go" && !revoked && !returned) {
      // A driver can be stopped again while the signaller is still visible.
      // Keep that arm in motion while the box resets for the next service.
      const visible = !this.fresh && !car.unseen;
      this.fresh = true;
      for (const b of this.people) if (!visible || b !== this.people[14]) b.fresh = true;
      for (const q of this.corners) q.tx = q.ty = q.tz = q.zy = undefined;
      this.fx = this.fz = this.bx = this.bz = undefined;
    }
    if (this.mode === "serve" && was !== "serve") { this.serve = 0; this.gone = -1; this.dur = 2.4; this.prog = 0; this.startY = car.y; }
    if (this.mode === "go" && was !== "go") { this.gone = 0; if (was !== "serve") this.serve = 9; }
    if (this.mode === "serve" && car.serviceDuration > 0) {
      this.dur = car.serviceDuration;
      this.serve = this.dur * car.prog;
      this.prog = car.prog;
    } else if (this.mode === "serve") { this.serve += dt; const d = car.prog - this.prog; if (d > 1e-5 && dt > 0 && car.prog > 0.02) this.dur += (dt / d - this.dur) * 0.3; this.prog = car.prog; }
    if (this.mode === "go") this.gone += dt;
    this.home = this.mode === "wait" && !!car.home && this.room.open; this.hot = this.mode === "ready" || !!car.hurry; if (this.fresh) { this.room.settle(this.home); this.parked[0] = this.parked[1] = this.home ? 1 : 0; for (const q of this.corners) q.warm = 1; }
    for (let k = 0; k < 2; k++) this.parked[k] = clamp(this.parked[k] + (this.home ? dt / 3.4 : -dt / (this.hot ? 1.5 : 2.8)), 0, 1);
    const cool = this.mode !== "wait" && (!car.coming || car.z > -BLANKET); for (const q of this.corners) q.warm = this.mode !== "wait" ? clamp(q.warm - (cool ? dt / 0.7 : 0), 0, 1) : this.home && !this.room.ways[2].there ? 1 : q.warm;
    const W = this.wing, staging = prep && this.mode === "go" && car.coming;
    // The repaired car already has a full nose on the GO frame. Keep the
    // outgoing pair's assignment until they have cleared the box.
    if (this.mode !== "go") W.missing = !!car.missingNose;
    if (this.spare && car.wingSwap != null && this.mode !== "go") W.side = car.wingSwap;
    else if (this.mode === "wait" || this.mode === "ready") { if (car.hurt && this.spare && car.z < -30) W.side = true; else if (!car.hurt) W.side = false; }
    if (prep && this.mode === "go") {
      // A second wing change needs both carriers waiting for a new part.
      // The service request ends at z = 6. At a missed mark the rear
      // axle can still be beside the far carrier. Keep both people on
      // their own side until the whole car clears their crossing.
      const across = prep.cue > 0 && W.side && !car.coming && car.near && car.z > -8 && car.z < this.az + 5.5;
      W.side = across || (!!(car.coming || car.hurry) && ordered);
      if (!staging && !across) prep.cue = 0;
      W.on = false; W.w = 0; W.missing = !!car.missingNose;
      // The formal order can arrive as late as the pit mouth.
      // While the car approaches, wait partway around the nose
      // so either lifting position is still within walking distance.
      const unknown = !prep.called && car.hurry && car.z < -17;
      const mark = prep.back ? 0 : W.side ? 1 : unknown ? .40 : 0;
      W.way = mark > W.way ? Math.min(mark, W.way + dt / 2.45) : Math.max(mark, W.way - dt / 2.85);
    } else W.way = clamp(W.way + (W.side ? dt / 1.9 : -dt / 2.4), 0, 1);
    if (this.fresh) W.way = W.side ? 1 : 0;
    if (prep) {
      // Wait for the signaller and spare carriers to leave the crossing.
      prep.age += dt;
      // A late call alone is not time to send a carrier across
      // a fast car. Require braking or room to finish the crossing.
      if (staging && prep.age >= .95 && (prep.cue > 0 || brakingInBox || car.z < -2.12 * car.v)) prep.cue += dt;
    }
    if (this.mode === "wait" || this.mode === "ready") {
      W.on = false; W.w = 0;
    } else if (this.mode === "serve") {
      if (this.spare && !W.on && this.serve > .2 && (car.wingSwap ?? this.dur > 3.6)) {
        W.on = true; W.dur = this.dur;
      }
      if (W.on) W.w = Math.max(W.w, noseProgress(this.serve, W.dur));
    } else if (W.on) W.w = 1;
    if (this.mode === "wait" || this.mode === "ready") { this.serve = this.gone = -1; this.prog = 0; }
    this.lift = this.mode === "serve" || (this.mode === "go" && this.gone < 0.4) ? clamp((car.lift ?? 0) / LIFT, 0, 1.1) : 0;
    // where the car will stand: where it is, and the way it still needs to stop
    // An unannounced car can still pass the box. Follow its line
    // without sending the wheel and wing carriers across the lane.
    const passing = prep && this.mode === "go" && !prep.called && car.hurry && car.z > -36 && Math.abs(car.x) < 2.35;
    if (this.mode !== "go" || staging || passing) {
      // They wait at the marks. Only when he will miss them by more than an arm's length do they walk to where he is going to stop.
      const serve = this.mode === "serve"; let ga = 0;
      // Reserve the last few metres for small adjustments to the
      // braking point, keeping the work marks inside the stop pocket.
      if (staging) {
        // A crawling driver can trigger service at the very first mark.
        // Walk there before the car, then pace it inside the box.
        if (car.v < 5 && !brakingInBox) {
          const edge = -4.2 + clamp(1.10 * (car.v - 1.35), 0, 2.6);
          this.gz = clamp(car.z + car.v * car.v / 16, edge, 4.2);
        } else if (brakingInBox && car.z > -36) {
          const mark = Math.max(-4.2, predicted - .11);
          if (Math.abs(mark - this.gz) > .1) this.gz = mark;
        } else if (car.z < -9) this.gz = this.gyaw = 0;
        else if (car.v < 9 && car.z < 4.2) this.gz = Math.min(4.2, Math.max(this.gz, car.z + car.v * car.v / 26));
        // The garage side of a passing car can already be in the
        // operator's path before the driver starts to brake.
        const x = car.z > -36 && Math.abs(car.x) < 2.35 ? car.x : 0;
        if (Math.abs(x - this.gx) > .05) this.gx = x;
        if (car.near) ga = this.gyaw = clamp(car.yaw, -.13, .13);
      } else if (passing) {
        this.gx = car.x;
        this.gz = 0;
      } else if (serve) { this.gx = car.x; this.gz = car.z; ga = this.gyaw = car.yaw; } else if (this.mode === "ready" && car.near && car.v < 9) {
        // nobody knows yet how hard he will brake: they only move when he is past the marks, or short of them, either way
        const first = car.z + car.v * car.v / (2 * Math.max(this.brakes, 9.5)), last = car.z + car.v * car.v / (2 * Math.min(this.brakes, 8)), stop = first > 0.35 ? first : last < -0.35 ? last : 0;
        if (Math.abs(stop) < 4.6 && Math.abs(stop - this.gz) > 0.3) this.gz = stop;
        if (car.v < 7 && Math.abs(car.x - this.gx) > 0.25) this.gx = car.x;
      } else if (this.mode === "wait") this.gx = this.gz = 0;
      const k = this.fresh ? 1 : 1 - Math.exp(-(prep ? 17 : serve ? 14 : 9) * dt);
      // When the jack turns across the box, let the operator finish
      // the long stride around the bar before following a moving mark.
      let pace = prep ? 3.45 : WALK;
      if (this.mode === "wait") pace = 1.1;
      else if (staging && car.z < -5 && W.way > .28 && W.way < .76) pace = .45;
      else if (passing || (staging && car.z < -9)) pace = 1.25;
      else if (staging && car.v < 5 && !brakingInBox && car.z < -1.25) pace = 3.04;
      const step = pace * dt;
      const lateral = staging ? Math.min(WALK * dt, step) : step;
      this.ax += this.fresh ? this.gx - this.ax : clamp((this.gx - this.ax) * k, -lateral, lateral);
      this.az += this.fresh ? this.gz - this.az : clamp((this.gz - this.az) * k, -step, step); this.ayaw += (ga - this.ayaw) * (this.fresh ? 1 : 1 - Math.exp(-7 * dt));
    }
    // the jacks go under the car as soon as it is nearly there
    const there = car.near && Math.abs(car.z - this.az) < 1.2, close = this.mode === "serve" || (this.mode === "ready" && there && car.v < 3.6);
    const fall = this.mode === "go" || (this.mode === "serve" && this.serve > this.dur * 0.5 && (1 - this.prog) * this.dur < 0.13);
    this.fall = fall ? (this.fall ?? 0) + dt : 0;
    this.under = clamp(this.under + (close && !fall ? dt / 0.26 : fall ? -dt / 0.26 : this.mode === "serve" ? 0 : -dt / 0.3), 0, 1);
    // and the one at the rear walks in behind the tyre once it has passed him
    const past = car.near && car.z - 1.72 > this.az + mix(REAR[1], TAIL, brisk(this.behind)) - (this.behind < 0.15 ? 0.13 : 0), swing = this.mode === "serve" || (this.mode === "ready" && past && car.v < 9);
    this.behind = clamp(this.behind + (swing && !fall ? dt / 0.62 : fall && this.gone > 0.5 ? -dt / 1.3 : fall || this.mode === "serve" || (this.mode === "ready" && car.near && car.z > -9) ? 0 : -dt / 1.3), 0, 1);
    if (this.fresh || revoked || returned) this.under = this.behind = 0;
    // While the previous release is still visible, walk the pad
    // around the approaching rear tyre independently of the lift.
    if (prep) {
      const pacing = staging && car.v >= 1.35 && car.v < 5 && !brakingInBox;
      prep.crawl = staging && car.v < 5 && W.way > .95 && car.z < -.3;
      // The operator can normally pivot in place. Take a longer step
      // if the car rolls through the marks or the stop has moved more
      // than half a metre from the rear jack's waiting position.
      const runningLong = pacing && car.z > -.45 && car.v >= 3;
      const shifted = brakingInBox && car.v < 8 && Math.abs(predicted - (this.bz - REAR[1])) > .5;
      // A first partial braking tick can predict an overshoot.
      // Confirm it on the next sample before abandoning a short step.
      if (staging && (runningLong || (shifted && prep.shifted))) prep.rush = true;
      prep.shifted = shifted;
      const tail = staging && car.near && (brakingInBox || car.v < 1.35) && car.v < 4.2 &&
        car.z - this.bz > (car.v < 1.35 ? 2.02 : 1.58);
      // Walk half a second ahead of a crawling car. Once the driver
      // brakes, turn toward the predicted mark instead.
      if (pacing) prep.apron = Math.max(this.az, Math.min(0, car.z + car.v * .57));
      else prep.apron = brakingInBox ? mix(this.az, this.gz, .65) : this.az;
      prep.trail = clamp(prep.trail + (tail || (swing && !fall) ? dt / .42 : this.mode === "go" ? -dt / .8 : 0), 0, 1);
    }
    const c = Math.cos(this.ayaw), s = Math.sin(this.ayaw);
    for (let k = 0; k < 4; k++) {
      const q = this.corners[k], w = car.wheels?.[k];
      q.ox = c * q.g; q.oz = -s * q.g; q.lx = s * q.e; q.lz = c * q.e;
      if (this.mode === "serve" && was !== "serve" && w) { const far = this.fresh ? 0 : 1; q.sx = (q.x - w[0]) * far; q.sz = (q.z - w[2]) * far; q.keep = Math.min(1, 0.2 / (Math.hypot(q.sx, q.sz) || 1)); } else if (this.mode !== "serve") q.sx = q.sz = 0;
      if (w && (this.mode === "serve" || (this.mode === "go" && this.gone < 0.02))) { q.x = w[0]; q.y = w[1]; q.z = w[2]; }
      else if (this.mode !== "go" || staging) { q.x = this.ax + q.ox * HUB_X + q.lx * HUB_Z; q.y = REST; q.z = this.az + q.oz * HUB_X + q.lz * HUB_Z; }
      q.p = this.mode === "serve" ? car.corner[k] : this.mode === "go" ? 1 : 0;
    }
    this.driverY = car.near && car.y !== undefined ? car.y : 0.30;
    if (car.near) { this.driver[0] = car.x; this.driver[1] = 0.85; this.driver[2] = car.z + 0.3; } else { this.driver[0] = 0; this.driver[1] = 1.0; this.driver[2] = -26; }
    if (this.spare) this._nose();
    const quick = this.mode === "wait" || this.mode === "ready" ? SOFT : this.mode === "serve" ? mix(SOFT, 4.2, after(this.serve, 0.53, 0.42)) : 4.2; for (const b of this.people) b.quick = quick;
    for (let k = 0; k < 4; k++) this._corner(dt, k, staging);
    this._front(dt); this._rear(dt); this._release(dt, car); if (this.spare) { this._bring(dt, 0); this._bring(dt, 1); this._take(dt, 0); this._take(dt, 1); }
    this.fresh = false;
  }

  _aim(b, x, y, z) { b.look[0] = x; b.look[1] = y; b.look[2] = z; }

  _corner(dt, k, staging) {
    const q = this.corners[k], { g, e, ox, oz, lx, lz } = q, p = staging ? 0 : q.p, serve = this.mode === "serve", go = this.mode === "go" && !staging, wait = this.mode === "wait";
    // The previous job determines where the loose wheel is still held.
    const underWing = go && this.reentry ? this.reentry.fromWing : this.wing.side;
    const X = (o, l) => q.x + ox * o + lx * l, Z = (o, l) => q.z + oz * o + lz * l, inward = Math.atan2(-ox, -oz), haste = serve ? 15 : go ? 11 : 9;
    // the car never stands exactly where they waited: guns, hands and wheels make up for it on their way, the men only where an arm is too short
    const mg = serve ? 1 - after(this.serve, 0, 0.42) : 0, mb = serve ? 1 - after(this.serve, 0.08, 0.72) : 0, ms = q.keep + (1 - q.keep) * mg, gX = q.sx * mg, gZ = q.sz * mg, sX = q.sx * ms, sZ = q.sz * ms;
    const early = serve ? after(this.serve, 0.0, 0.42) : 0;

    // ---- the wheels
    // Until service starts, the spent wheel still stands on the apron.
    // Aim at the arriving hub without moving that tyre or gripping an empty spot.
    if (this.mode !== "go") q.approach = null;
    else if (this.reentry) q.approach ??= {};
    const u = clamp((p - REMOVE) / 0.22, 0, 1), w = clamp((p - 0.46) / (FIT - 0.46), 0, 1), old = staging ? q.approach : q.old, neu = q.fresh;
    let o = 0.34 * smooth(u / 0.45) + 0.40 * smooth((u - 0.42) / 0.58), l = (underWing && g === this.side ? -0.57 : -0.68) * smooth((u - 0.30) / 0.70);
    // A drive-through may have moved every work mark. Do not put
    // the old tyre at that new mark when the call is withdrawn.
    if (!go || !q.approach) {
      old.x = X(o, l); old.z = Z(o, l); old.y = mix(q.y, REST, smooth(u)) + 0.05 * Math.sin(Math.PI * u); old.yaw = -g * e * 0.30 * smooth(u); old.out = o; old.on = u <= 0; old.away = u;
    }
    o = mix(0.66, 0.36, smooth(w / 0.5)) * (1 - smooth((w - 0.52) / 0.48)); l = 0.72 * (1 - smooth(w / 0.60));
    neu.x = X(o, l) + q.sx * mb; neu.z = Z(o, l) + q.sz * mb; neu.y = mix(REST, q.y, smooth(w / 0.45)) + 0.03 * Math.sin(Math.PI * w); neu.yaw = g * e * 0.30 * (1 - smooth(w / 0.8)); neu.on = w >= 1; neu.way = w;

    // ---- the gun: on the nut, loosen, back, on the nut again, tighten, back
    const inn = Math.max(early, after(p, 0.06, 0.08)), out = after(p, BACK_OFF, 0.10) * (1 - after(p, 0.655, 0.08)) + after(p, 0.90, 0.10), far = clamp(1 - inn + out, 0, 1);
    const fire = q.met && q.carry === 1 && ((p >= LOOSEN && p < BACK_OFF) || (p >= TIGHTEN && p < RELEASE)) ? 1 : 0; q.fire = fire; q.pull = far;
    const sh = fire * 0.0025, a = this.t * 190 + k * 2, dn = 0.05 + (wait ? 0.55 : 0) * far;
    const G = this.people[k * 3 + GUNNER], up = go ? after(this.gone, 0.1, 0.5) : p > 0.97 ? after(p, 0.97, 0.03) * 0.4 : 0;
    let gx, gy, gz, zx = -ox, zy, zz = -oz;
    // The gun stays on the floor until the right glove closes on the handle.
    // Reverse the same lift on recall and let the hand clear before walking.
    const gi = k * 3 + GUNNER, there = this.room.ways[gi].there, hand = G.hands[1];
    if (this.fresh) { q.carry = this.home ? 0 : 1; q.letGo = 0; }
    const lowering = there && this.home && (q.carry > 0 || q.letGo > 0);
    if (lowering) {
      if (q.carry > 0) { q.carry = Math.max(0, q.carry - dt / 0.56); q.letGo = 0.46; }
      else q.letGo -= dt;
    } else if (there && !this.home && (q.carry > 0 || (hand.key === "gun" && hand.t === 1 && hand.miss < 0.004))) {
      q.carry = Math.min(1, q.carry + dt / (this.hot ? 0.36 : 0.56));
    }
    const close = smooth(q.carry);
    q.taken = q.carry > 0 ? 1 : 0;
    if (wait) { gx = X(NUT + GUN_OUT, 0.02); gy = q.y - 0.02; gz = Z(NUT + GUN_OUT, 0.02); zy = -0.42; } else {
      gx = X(NUT + GUN_OUT * far + sh * Math.sin(a), 0.02 * far) + gX; gy = q.y + 0.06 * far + sh * Math.cos(a * 1.3) + up * 0.12; gz = Z(NUT + GUN_OUT * far, 0.02 * far) + gZ; zy = -0.16 * far + up * 0.35;
    }
    if (close < 1) {
      // Inside reach of the kneeling operator, trigger facing the right hand.
      // A late car can miss the marks. An unattended gun belongs to the box.
      gx = mix(g * (HUB_X + 0.66), gx, close);
      gz = mix(e * HUB_Z - 0.08 * g, gz, close);
      zx = mix(-g, zx, close); zz *= close;
      gy = mix(0.065, gy, close) + 0.105 * Math.sin(Math.PI * close);
      zy *= close;
    }
    const f = q.gun, m = this.fresh || close < 1 ? 1 : 1 - Math.exp(-(serve ? 60 : wait ? 12 : 26) * dt);
    let vx = (gx - (q.tx ?? gx)) * m, vy = (gy - (q.ty ?? gy)) * m, vz = (gz - (q.tz ?? gz)) * m; const go1 = Math.hypot(vx, vy, vz);
    if (!serve || q.carry < 1) q.met = false; else if (Math.hypot(gx - (q.tx ?? gx), gy - (q.ty ?? gy), gz - (q.tz ?? gz)) < 0.05) q.met = true; // from here on the gun follows the nut
    const most = ((q.met && this.serve > 0.55) || go ? 9 : SOFT) * dt; if (go1 > most && !this.fresh) { vx *= most / go1; vy *= most / go1; vz *= most / go1; }
    q.tx = (q.tx ?? gx) + vx; q.ty = (q.ty ?? gy) + vy; q.tz = (q.tz ?? gz) + vz; const tip = most > 0.1 || this.fresh ? 9 : 0.8 * dt; q.zy = (q.zy ?? zy) + clamp((zy - (q.zy ?? zy)) * m, -tip, tip);
    q.roll = 1 - close;
    frame(f, q.tx, q.ty, q.tz, zx, q.zy, zz); if (q.roll > 0) spin(f, -1.48 * q.roll); if (fire) spin(f, 0.045 * Math.sin(a * 0.7));
    G.haste = haste;
    if (!lowering && this.room.guide(gi, G, dt, this.home, this.hot, X(1.25, 0.02), Z(1.25, 0.02), this.people)) G.solve(dt); else {
    if (wait) { G.place(X(1.25, 0.02), Z(1.25, 0.02), inward + 0.10 * e, KNEEL); this._aim(G, this.driver[0], 1.0, this.driver[2]); }
    else { G.place(X(1.25, 0.02) + sX, Z(1.25, 0.02) + sZ, inward, KNEEL); this._aim(G, serve ? q.x : mix(q.x, this.driver[0], this.v > 5 ? 0.7 : 0), serve ? q.y : 0.6, serve ? q.z : mix(q.z, this.driver[2], this.v > 5 ? 0.7 : 0)); if (go) this._aim(G, this.driver[0], 0.8, this.driver[2]); }
    if (close < 1) {
      const reach = (1 - close) * (lowering && q.carry === 0 ? smooth(q.letGo / 0.40) : 1);
      G.leanTo += reach * 1.04;
      this._aim(G, q.tx, q.ty, q.tz);
    }
    if (lowering && q.carry === 0 && q.letGo < 0.4) G.rest(1);
    else this._tool(G, 1, f, "gun", -0.022, -0.115, -0.205, 0.85, 0, 0.5, 0, -0.25, 1);
    if (wait) G.rest(0, k % 3 ? "knee" : "side");
    else if (!go && p <= 0.985) this._tool(G, 0, f, "gun", 0, 0.146, -0.166, 0, -1, 0, -1, 0, 0.25);
    else if (!wait && (go ? this.gone < 1.3 : true)) G.hold(0, "up", G.hip[0] - ox * 0.12 + lx * 0.05 + (-oz) * 0.30, 1.42, G.hip[2] - oz * 0.12 + lz * 0.05 + ox * 0.30, -ox, 0, -oz, 0, 1, 0, GRIP.OPEN, 0.36);
    else G.rest(0);
    G.solve(dt); }

    // ---- the wheel comes off ...
    const A = this.people[k * 3 + OFF], B = this.people[k * 3 + ON], v = smooth(u);
    A.haste = haste;
    if (this.room.guide(k * 3 + OFF, A, dt, this.home, this.hot, X(1.08, -0.70), Z(1.08, -0.70), this.people)) { /* on his way */ }
    else if (wait) { const low = (k + this.turn) % 3 !== 0; A.place(X(1.08, -0.70), Z(1.08, -0.70), inward - 0.35 * e * g, low ? READY : EASY); this._aim(A, this.driver[0], 1.1, this.driver[2]); A.rest(0, low ? "knee" : "side"); A.rest(1, low ? "knee" : "side"); } // hands on the knees
    else if (go && this.gone > 0.25) { A.place(old.x + ox * 0.52 - lx * 0.24, old.z + oz * 0.52 - lz * 0.24, inward, BENT); this._aim(A, this.driver[0], 0.8, this.driver[2]); this._grip(A, old, q, -1, 0); }
    else {
      const mo = mix(0.64, 0.52, v), ml = mix(-0.70, -0.24, v), mx = old.x + ox * mo + lx * ml + sX * (1 - v), mz = old.z + oz * mo + lz * ml + sZ * (1 - v); A.place(mx, mz, Math.atan2(old.x + sX * (1 - v) - mx, old.z + sZ * (1 - v) - mz), BENT);
      this._aim(A, serve ? old.x : this.driver[0], serve ? old.y : 0.8, serve ? old.z : this.driver[2]);
      if (serve) this._grip(A, old, q, -1, u, 0, 0.5); else this._offer(A, old, q, -1);
    }
    A.solve(dt);

    // ---- ... and the new one goes on
    B.haste = haste;
    // Keep up with the passing wheel when returning from the apron.
    if (this.reentry && p > 0.3 && p < 0.7) B.quick = 4.4;
    const free = go || p > 0.80;
    if (this.room.guide(k * 3 + ON, B, dt, this.home, this.hot, neu.x + ox * 0.70 + lx * 0.38, neu.z + oz * 0.70 + lz * 0.38, this.people)) this.room.carry(k, B, neu, dt);
    else {
      const r = smooth(w / 0.7), mo = mix(0.70, 0.66, r) + (free ? (underWing && e > 0 && g === this.side ? 0.50 : 0.82) : 0), ml = mix(0.38, 0.70, r) + (free ? 0.05 : 0), mx = neu.x + ox * mo + lx * ml, mz = neu.z + oz * mo + lz * ml;
      B.place(mx, mz, Math.atan2(neu.x - mx, neu.z - mz), free && (go ? this.gone > 1.2 : false) ? STAND : free ? (g * e > 0 ? KNEEL : KNEEL_L) : p > 0.30 ? BENT : g * e > 0 ? KNEEL : KNEEL_L);
      if (this.room.ways[k * 3 + ON].down < 1) this.room.carry(k, B, neu, dt); else neu.flat = 0;
      if (!free) { this._aim(B, serve ? mix(neu.x, q.x, 0.5) : this.driver[0], serve ? 0.45 : 0.8, serve ? mix(neu.z, q.z, 0.5) : this.driver[2]); if (staging) { B.rest(0); B.rest(1); } else this._grip(B, neu, q, 1, 1 - w); }
      else { this._aim(B, go ? this.driver[0] : q.x, go ? 0.8 : q.y, go ? this.driver[2] : q.z); const h = g * e > 0 ? 1 : 0, a = h ? -1 : 1; // out of the way and low; the hand away from the car says that it sits
        if (go && this.gone > 1.2) { B.rest(0); B.rest(1); } else { B.rest(1 - h, "knee"); if (p > 0.86) B.hold(h, "up", B.hip[0] - ox * 0.33 - oz * a * 0.31, 1.25, B.hip[2] - oz * 0.33 + ox * a * 0.31, -ox, 0, -oz, 0, 1, 0, GRIP.OPEN, 0.45); else B.rest(h, "knee"); } }
    }
    B.solve(dt); this._cover(q, X, Z);
  }

  /** The blanket: around the wheel until the car is in the lane, then pulled off and dropped behind the one who holds the wheel. */
  _cover(q, X, Z) {
    const c = q.cover, n = q.fresh, a = 1 - q.warm, d = smooth(a);
    if (a <= 0) { c.x = n.x; c.y = n.y; c.z = n.z; c.yaw = n.yaw; c.flat = n.flat; c.gone = 0; return; }
    if (a >= 1 && c.gone >= 1) return; // it lies there until everything is put back
    const o = 1.62, l = 1.18; c.x = mix(n.x, X(o, l), d); c.z = mix(n.z, Z(o, l), d); c.y = mix(n.y, 0.055, smooth(a * a)) + 0.25 * Math.sin(Math.PI * a); c.yaw = n.yaw + 0.8 * d; c.flat = smooth(a * 1.3); c.gone = a;
  }

  /**
   * Where the old nose and the new one are. Four people carry two wings through four metres of lane: the old one goes
   * straight ahead and then round to the garages, past the camera; the new one follows from its stand once that way is free.
   */
  _nose() {
    let ez = this.stand[1]; const W = this.wing, P = W.pivot, G = this.side, yaw = this.gyaw, c = Math.cos(yaw), s = Math.sin(yaw), o = W.old, n = W.neu, z = this.gz, sx = this.gx + s * P[2], sy = this.driverY + P[1], sz = z + c * P[2], ex = this.stand[0], w = W.w, rest = -G * STAND_YAW;
    if (!W.on || !W.side) { n.x = G * ex; n.y = SPARE_Y; n.z = ez; n.yaw = rest; n.held = n.a = 0; o.x = sx; o.y = sy; o.z = sz; o.yaw = yaw; o.tilt = 0; return; }
    let a = brisk((w - DETACH) / 0.56); // hands on first, then off and away
    o.x = bend(sx, sx + s * 3.6 + G * 0.15, G * 1.1, G * 2.8, a); o.z = bend(sz, sz + c * 3.6, 6.9 + z, 7.1 + z, a); o.y = mix(sy, 0.72, smooth(a / 0.2)) + 0.12 * smooth((a - 0.5) / 0.5); o.yaw = mix(yaw, G * 0.9, smooth((a - 0.35) / 0.65)); o.tilt = 0;
    const late = clamp(z - 0.5, 0, 3.6), first = late > 0 ? 0.10 : 0.30; n.held = after(w, first, 0.08);
    const depart = this.reentry ? RETURN_PICKUP : 0.43;
    n.a = a = brisk((w - depart) / (SEAT - depart));
    ez += 1.05 * late * after(w, first + 0.09, 0.22); // he stands too far ahead: they go along with it first
    n.x = bend(G * ex, G * 2.5, sx + s * 1.9, sx, a); n.z = bend(ez, 4.2 + z * 0.8, sz + c * 1.9, sz, a); n.y = mix(SPARE_Y + 0.14 * n.held, sy, smooth((a - 0.45) / 0.45)); n.yaw = mix(rest, yaw, smooth((a - 0.05) / 0.70));
    // Bring the outer boot around the trolley before turning towards the car.
    if (this.reentry) n.z += 1.03 * brisk((w - depart) / 0.16) * brisk((SEAT - w) / 0.30);
  }

  /** One at each end of a nose, both hands under the end plate; `far` how far from it he stands, `turn` towards where they walk. */
  _bear(b, U, g, half, far, turn, pose, dur = 0.3, ox = 0, oz = 0) {
    const c = Math.cos(U.yaw), s = Math.sin(U.yaw), hx = U.x + c * g * half, hz = U.z - s * g * half, yaw = U.yaw - g * 1.42 + turn, fx = Math.sin(yaw), fz = Math.cos(yaw);
    b.haste = 13; b.place(hx - fx * far + ox, hz - fz * far + oz, yaw, pose);
    if (dur <= 0) { b.rest(0); b.rest(1); return; }
    const ct = Math.cos(U.tilt || 0), st = Math.sin(U.tilt || 0); // under it, also when it is on edge
    for (let k = 0; k < 2; k++) { const e = (k ? 1 : -1) * g * 0.19; b.hold(k, "wing", hx + s * e * ct + s * st * 0.03, U.y - 0.03 * ct + e * st, hz + c * e * ct + c * st * 0.03, -fx * 0.25 - s * st, ct, -fz * 0.25 - c * st, fx, 0.1, fz, GRIP.WHEEL, dur); }
  }

  /** Arms folded: nothing to do but watch. */
  _fold(b) {
    const s = Math.sin(b.yaw), c = Math.cos(b.yaw), y = b.at[1] + 0.335 + 0.006 * Math.sin(b.clock * 1.7);
    for (let k = 0; k < 2; k++) { const g = k ? -1 : 1; b.hold(k, "fold", b.at[0] - c * g * 0.115 + s * (0.235 + 0.03 * k), y - 0.045 * k, b.at[2] + s * g * 0.115 + c * (0.235 + 0.03 * k), -s, 0.1, -c, -g * c, 0.15, g * s, GRIP.WHEEL, 0.5); }
  }

  /** Hands ready in front of the body. */
  _poise(b) {
    const s = Math.sin(b.yaw), c = Math.cos(b.yaw); for (let k = 0; k < 2; k++) { const g = k ? -1 : 1; b.hold(k, "ready", b.at[0] + s * 0.38 + c * g * 0.17, 0.62, b.at[2] + c * 0.38 - s * g * 0.17, s * 0.2 - c * g * 0.6, -0.7, c * 0.2 + s * g * 0.6, s, -0.25, c, GRIP.WHEEL, 0.3); }
  }

  // On a repeat call the far-side carriers may have to cross the full
  // width of the box. Walk to their start marks before taking the load.
  _wingStep(b, dt, path = 0) {
    if (this.reentry && this.mode === "go" && !this.wing.on) {
      let x = b.hipTo[0], z = b.hipTo[2];
      if (path > 0) {
        // The spare is back on its trolley. Pass the lane end of the wing
        // before rounding the stand to take the outer endplate.
        const [sx, sz] = this.stand, turn = smooth((b.hipWas[2] - sz + 0.3) / 1.1);
        x = mix(this.side * (sx - 1.55), x, turn);
        z = mix(sz + 1.50, z, smooth((this.side * b.hipWas[0] - sx + 0.05) / 0.76));
      } else if (path < 0 && this.wing.side) {
        const [sx, sz] = this.stand;
        z = mix(z, sz - 1.52, smooth((this.side * b.hipWas[0] - sx + 0.90) / 0.48));
      }
      const dx = x - b.hipWas[0], dz = z - b.hipWas[2];
      const d = Math.hypot(dx, dz), step = dt * 2.65;
      if (d > step) {
        const yaw = b.yawTo + near(Math.atan2(dx, dz) - b.yawTo) * smooth((d - 0.2) / 0.7);
        b.place(b.hipWas[0] + dx * step / d, b.hipWas[2] + dz * step / d, yaw, STAND);
        b.haste = 11;
      }
    }
    b.solve(dt);
  }

  /** Two take the old nose off and carry it away. They wait on both sides of where it will stop. */
  _take(dt, side) {
    const W = this.wing, G = this.side, g = side ? -1 : 1, b = this.people[17 + side], U = W.old, ready = this.mode === "ready" || this.mode === "serve", x = this.ax, z = this.az;
    // When the outer carrier must cross behind the inner one, let the
    // nearer pair get clear of the stand before starting the long stride.
    const wait = this.reentry && this.mode === "go" && this.reentry.cue <= (g !== G && side === 1 ? 0.27 : 0);
    if (!W.side || W.missing || wait) {
      b.haste = 6; b.place(G * (2.72 + 0.80 * side), (this.reentry?.fromWing ? 6.58 : 6.20) + 0.10 * side, -G * (1.5 - 2.6 * side * (this.home ? 1 : 0) - 0.3 * side), side ? STAND : EASY); if (this.home && (b.clock / 11 | 0) % 3) this._aim(b, G * (side ? 2.7 : 3.6), 1.5, 6.3); else this._aim(b, this.driver[0], 1.1, this.driver[2]); if (side) { b.rest(0); b.rest(1); } else this._fold(b); this._wingStep(b, dt); return;
    }
    // Keep the same starting mark when the walking team bends to reach.
    // A detour through the usual waiting spot would leave both boots trailing.
    const sx = x + g * (this.reentry ? 1.50 : ready ? 1.95 : 2.2);
    const sz = z + (this.reentry ? 2.85 : 3.75);
    if (!W.on) {
      b.haste = 9;
      b.place(sx, sz, Math.PI + g * 0.55, ready ? READY : EASY);
      this._aim(b, this.driver[0], 0.6, this.driver[2]);
      if (ready) this._poise(b); else { b.rest(0); b.rest(1); }
      this._wingStep(b, dt); return;
    }
    const go = this.reentry ? brisk(W.w / 0.20) : after(W.w, 0.050, 0.145);
    const move = after(W.w, 0.24, 0.08), end = this.mode === "go" && this.gone > 0.2, half = W.half[side];
    // As the old wing rises, keep the carrier under the load instead of
    // asking the arms alone to take up the vertical speed at the turn.
    if (this.reentry && W.w > DETACH) b.quick = 4.55;
    if (go < 1) { // to the end of the wing
      const c = Math.cos(U.yaw), s = Math.sin(U.yaw), yaw = U.yaw - g * 1.42, hx = U.x + c * g * half - Math.sin(yaw) * 0.42, hz = U.z - s * g * half - Math.cos(yaw) * 0.42;
      if (go < 0.72) this._poise(b); else this._bear(b, U, g, half, 0.42, 0, BENT, 0.30);
      b.place(mix(sx, hx, go), mix(sz, hz, go), Math.PI + g * 0.55 + near(yaw - Math.PI - g * 0.55) * smooth((go - 0.4) / 0.6), go > 0.10 ? BENT : READY);
      if (go < 0.9) b.haste = 7;
    } else this._bear(b, U, g, half, mix(0.42, 0.32, move), 0, move > 0.5 ? PUSH : BENT, 0.34);
    if (end || W.w > 0.9) this._aim(b, this.driver[0], 0.8, this.driver[2]); else this._aim(b, move > 0.5 ? mix(U.x, G * 2.7, 0.5) : U.x, move > 0.5 ? 0.9 : U.y, move > 0.5 ? U.z + 1.2 : U.z);
    this._wingStep(b, dt);
  }

  /** Those who wait beside the spare nose bring it, push it home and get out of the way. */
  _bring(dt, side) {
    const W = this.wing, G = this.side, g = side ? -1 : 1, b = this.people[15 + side], n = W.neu, lane = g === G;
    if (!W.side) { // beside the stand, out of the way of the others
      b.haste = 6; b.place(G * (this.stand[0] + (lane ? 0.25 : 0.55)), n.z + (lane ? 1.35 : -1.30), -G * (lane ? 2.2 : 1.9), lane ? EASY : STAND); this._aim(b, this.driver[0], 1.1, this.driver[2]); if (lane) { b.rest(0); b.rest(1); } else this._fold(b); this._wingStep(b, dt, lane ? 1 : -1); return;
    }
    if (this.reentry && W.w > RETURN_PICKUP) b.quick = 4.55;
    const done = smooth((W.w - 0.91) / 0.09), home = n.a > 0.97;
    const c = Math.cos(this.ayaw), s = Math.sin(this.ayaw), u = g * 0.55, v = 0.75; // ahead of those who did the wheels
    this._bear(b, n, g, W.pivot[0] + 0.40, mix(0.30, 0.42, smooth((n.a - 0.8) / 0.2)), 0, done > 0 || !W.on ? STAND : home ? BENT : PUSH, done > 0 || !W.on || n.held <= 0 ? 0 : 0.42, (c * u + s * v) * done, (c * v - s * u) * done);
    if (done > 0 || !W.on) this._aim(b, this.driver[0], 0.8, this.driver[2]); else this._aim(b, n.x, n.y, n.z);
    this._wingStep(b, dt, lane ? 1 : -1);
  }

  /** A hand on a tool: the place on its handle, the way the palm looks and the fingers point, in the frame of the tool. */
  _tool(body, hand, f, key, x, y, z, nx, ny, nz, dx, dy, dz, curl = GRIP.TUBE) {
    put(f, x, y, z, _g); dir(f, nx, ny, nz, _n); dir(f, dx, dy, dz, _d);
    body.hold(hand, key, _g[0], _g[1], _g[2], _n[0], _n[1], _n[2], _d[0], _d[1], _d[2], curl, 0.18);
  }

  /** Both hands on the tread of a wheel: one on top, one low on the side where the man stands. */
  _grip(body, wheel, q, side, park, gap = 0, dur = 0.14) {
    const c = Math.cos(wheel.yaw), s = Math.sin(wheel.yaw), ax = q.ox * c + q.oz * s, az = q.oz * c - q.ox * s; // the axle, outwards
    let tx = q.lx * side, tz = q.lz * side; const t = tx * ax + tz * az; tx -= t * ax; tz -= t * az; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    const low = side * q.e * q.g > 0 ? 0 : 1; // the hand on that side
    for (let i = 0; i < 2; i++) {
      const hand = i ? 1 - low : low, a = i ? 1.55 - 0.25 * park : -0.12, ca = Math.cos(a), sa = Math.sin(a), rx = tx * ca, ry = sa, rz = tz * ca, r = TYRE + 0.004 + gap, o = 0.035;
      body.hold(hand, "wheel", wheel.x + rx * r + ax * o, wheel.y + ry * r, wheel.z + rz * r + az * o, -rx, -ry, -rz, -ax + (i ? tx * -0.5 : 0), i ? 0 : -0.35, -az + (i ? tz * -0.5 : 0), GRIP.WHEEL, dur);
    }
  }

  /** The hands wait in front of where the wheel will be. */
  _offer(body, wheel, q, side) {
    const hx = body.hip[0], hz = body.hip[2]; let dx = wheel.x - hx, dz = wheel.z - hz; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    for (let k = 0; k < 2; k++) { const g = k ? -1 : 1; body.hold(k, "offer", hx + dx * 0.50 + dz * g * 0.17, 0.66 + 0.012 * Math.sin(body.clock * 2.1 + k), hz + dz * 0.50 - dx * g * 0.17, dx * 0.2 - dz * g * 0.6, -0.7, dz * 0.2 + dx * g * 0.6, dx, -0.25, dz, GRIP.WHEEL, 0.2); }
  }

  /**
   * The jack with its pad at px, pz, pointing along d. Its frame turns about the wheels: with the handle up the pad lies
   * low; pulled down the frame lies on the ground and the pad, on an arm of its own, holds the car.
   */
  _lever(i, px, pz, dx, dz, want, dt) {
    const L = this.pull, lift = L[i] = this.fresh ? want : L[i] + clamp(want - L[i], -dt / 0.12, dt / 0.34);
    const ax = px - dx * 0.175, az = pz - dz * 0.175, h = 0.062;
    for (let n = 0; n < 2; n++) {
      const f = n ? this.pads[i] : this.jack[i], a = n ? PAD * lift : -LEVER * (1 - Math.min(1, lift)), cy = Math.cos(a), sy = Math.sin(a), k = n && i ? TALL : 1, o = SOLE * (1 - k) - h;
      f[0] = dz; f[1] = 0; f[2] = -dx; f[6] = dx * cy; f[7] = sy; f[8] = dz * cy; f[9] = ax - dx * sy * o; f[10] = h + cy * o; f[11] = az - dz * sy * o; f[3] = -dx * sy * k; f[4] = cy * k; f[5] = -dz * sy * k;
    }
  }

  /** Behind the handle, with it in front of the thighs. */
  _man(b, f, dx, dz, press, haste, far = 0.37, aside = 0) {
    // Leave enough space between glove and shoulder to bend the
    // elbow as the handle drops. Ease back in once it is down.
    if (this.reentry && this.mode === "serve") {
      far += .075 * smooth(this.serve / .16) * (1 - smooth((this.serve - .33) / .21));
    }
    put(f, 0, 0.985, -0.686, _g); b.haste = haste; b.place(_g[0] - dx * far + dz * aside, _g[2] - dz * far - dx * aside, Math.atan2(dx, dz) - aside * 1.25, press > 0.7 ? PRESS : PUSH);
    this._tool(b, 0, f, "jack", 0.155, 0.985 + 0.022, -0.686, 0, -1, 0.1, 0, -0.1, 1); this._tool(b, 1, f, "jack", -0.155, 0.985 + 0.022, -0.686, 0, -1, 0.1, 0, -0.1, 1);
  }

  /** The nose has to come off: the front jack goes to the side of the car, between those who take the wheels. */
  _aside(dt, b) {
    const W = this.wing, G = this.side, way = W.way, t = brisk(way) * 4, i = Math.min(3, t | 0), u = t - i, A = AROUND, at = (k) => { const a = A[Math.max(0, i - 1)][k], p = A[i][k], q = A[i + 1][k], d = A[Math.min(4, i + 2)][k]; return p + 0.5 * u * (q - a + u * (2 * a - 5 * p + 4 * q - d + u * (3 * (p - q) + d - a))); };
    // On a missed stop, keep the pad outside the tyre path while
    // reversing the turn. Match the yaw and grip spacing in _front.
    const clear = this.reentry ? smooth(this.reentry.clear) : 0;
    const line = this.reentry && !W.side && this.mode === "serve" ? smooth(this.serve / .22) : 0;
    const bend = Math.max(line, 1 - smooth(way / .3));
    const near = smooth((way - 0.6) / 0.4), c = Math.cos(this.ayaw * near), s = Math.sin(this.ayaw * near), yaw = mix(G * at(2) + this.ayaw * (near - bend), G * (1.15 - Math.PI) - this.ayaw, bend * clear), dx = Math.sin(yaw), dz = Math.cos(yaw), mx = G * at(0), mz = at(1), back = (1 - smooth(this.under)) * 0.20 * near;
    const along = this.reentry ? 1 : near;
    const px = this.ax * along + c * mx + s * mz + dx * (1 - back), pz = this.az * along - s * mx + c * mz + dz * (1 - back), lift = clamp(this.lift, 0, 1.05);
    // The normal route begins at the stand. On a return the wheels of the
    // jack start at the nose instead. Join the same curve without a jump.
    this.fx = px; this.fz = pz;
    if (this.reentry) {
      const toe = (1 - smooth(this.under)) * .35;
      const x = this.ax + NOSE * Math.sin(this.ayaw) - dx * toe + 1.10 * G * clear;
      const z = this.az + NOSE * Math.cos(this.ayaw) - dz * toe + .35 * clear;
      // Keep the outside edge of the pad clear until the front
      // wheel passes. Then move inward with the lift stroke.
      const taking = this.mode === "go" ? 1 : 1 - smooth(this.serve / .30);
      const around = smooth((way - .24) / .34) * taking * smooth(this.reentry.age / .48);
      const outside = mix(px, this.ax + G * 1.16, around);
      this.fx = mix(mix(outside, this.ax + G * 1.42, clear), x, bend);
      this.fz = mix(pz, z, bend);
      b.quick = this.reentry.crawl ? 3.2 : 4.2;
    }
    this._roll(0, this.fx, this.fz, dx, dz, lift, dt);
    this._man(b, this.jack[0], dx, dz, lift, 14, .37 + .09 * clear * bend);
    this._aim(b, this.mode === "serve" ? this.ax : this.driver[0], 0.6, this.mode === "serve" ? this.az + 0.4 : this.driver[2]); b.solve(dt);
  }

  /** A jack at the door of the garage, or on its way from there to where it waits; its man behind it. */
  _parked(i, b, x, z, dx, dz, dt) {
    const P = PARK[i], G = this.side, t = smooth(this.parked[i]), to = Math.atan2(dx, dz), yaw = to + near(-G * P[2] - to) * t, ex = Math.sin(yaw), ez = Math.cos(yaw);
    this._lever(i, mix(x, G * P[0], t), mix(z, P[1], t), ex, ez, 0, dt); this._man(b, this.jack[i], ex, ez, 0, 10, 0.40); b.quick = 4.2;
    const talk = (b.clock / 9 + i * 0.4) % 2 < 1; this._aim(b, talk ? 0 : this.driver[0], 1.25, talk ? (i ? -4 : 3) : this.driver[2]); b.solve(dt);
  }

  // The operator can steer while rolling toward a moving mark. Limit
  // the combined travel at the grip and move the entire rigid jack.
  // Leave room for the vertical motion of the rear bar under load.
  _roll(i, px, pz, dx, dz, lift, dt) {
    if (!this.reentry || (!i && this.mode !== "go")) {
      this._lever(i, px, pz, dx, dz, lift, dt);
      return;
    }
    const f = this.jack[i];
    const x = f[9] + .985 * f[3] - .686 * f[6];
    const z = f[11] + .985 * f[5] - .686 * f[8];
    this._lever(i, px, pz, dx, dz, lift, dt);
    const vx = x - (f[9] + .985 * f[3] - .686 * f[6]);
    const vz = z - (f[11] + .985 * f[5] - .686 * f[8]);
    const front = this.reentry.crawl ? 3.2 : 4.06;
    const rear = this.reentry.rush ? 4.06 : 2.065;
    const distance = Math.hypot(vx, vz), limit = (i ? rear : front) * dt;
    if (distance <= limit) return;
    const extra = 1 - limit / distance, u = extra * vx, v = extra * vz;
    f[9] += u; f[11] += v;
    this.pads[i][9] += u; this.pads[i][11] += v;
    if (i) { this.bx += u; this.bz += v; }
    else { this.fx += u; this.fz += v; }
  }

  _front(dt) {
    if (this.wing.way > 0) { this._aside(dt, this.people[12]); return; }
    const b = this.people[12], G = this.side, c = Math.cos(this.ayaw), s = Math.sin(this.ayaw), go = this.mode === "go" || this.holdingClear, wait = this.mode === "wait";
    // out of the way of the car as soon as it is down again
    const flee = this.reentry ? smooth(Math.max(this.reentry.back, this.reentry.clear)) : go ? after(this.fall, 0.10, 0.45) : 0, beta = mix(0.62, 1.15, flee), back = (1 - smooth(this.under)) * 0.35, dx = -G * Math.sin(beta - this.ayaw * G), dz = -Math.cos(beta - this.ayaw * G);
    const px = this.ax + s * NOSE - dx * back + G * (wait ? 0.9 : 0) + G * 1.10 * flee, pz = this.az + c * NOSE - dz * back + 0.35 * flee + (wait ? 0.3 : 0);
    const most = this.fresh || this.fx === undefined ? 1e9 : (go || this.reentry ? 4.5 : SOFT * 0.62) * dt; this.fx = (this.fx ?? px) + clamp(px - (this.fx ?? px), -most, most); this.fz = (this.fz ?? pz) + clamp(pz - (this.fz ?? pz), -most, most);
    const lift = clamp(this.lift, 0, 1.05) * (go ? 1 : 1 - smooth((Math.hypot(px - this.fx, pz - this.fz) - 0.03) / 0.10));
    if (this.parked[0] > 0) { this._parked(0, b, this.fx, this.fz, dx, dz, dt); return; }
    this._roll(0, this.fx, this.fz, dx, dz, lift, dt);
    if (this.reentry) b.quick = 4.2;
    // Step in behind the bar as it swings around. Leaving a full
    // arm's length throughout the turn breaks the outside grip.
    this._man(b, this.jack[0], dx, dz, lift, this.reentry ? 19 : go || this.serve > 0.6 ? 14 : 8,
      this.reentry ? .37 + .09 * flee - .31 * flee * (1 - flee) : .37 + .09 * smooth(flee * 4));
    if (wait) this._aim(b, this.driver[0], 1.2, this.driver[2]); else this._aim(b, this.driver[0], 0.7, this.driver[2]);
    b.solve(dt);
  }

  _rear(dt) {
    const b = this.people[13], G = this.side, c = Math.cos(this.ayaw), s = Math.sin(this.ayaw), prep = this.reentry;
    const r = brisk(Math.max(this.behind, prep?.trail || 0));
    const turn = prep ? smooth(prep.age / .62) * (this.mode === "go" ? 1 - smooth(prep.clear) : 1 - smooth((this.serve - .3) / .65)) : 0;
    const beta = mix(REAR[2], -.055 + .86 * r, turn) - this.ayaw * G, dx = -G * Math.sin(beta), dz = Math.cos(beta);
    // Stand outside the passing slick with the bar nearly straight.
    // Swing the pad inward around the operator, then square up again
    // once the weight of the car is on the jack.
    const back = (this.mode === "go" && !this.reentry) || this.holdingClear ? (1 - smooth(this.under)) * 0.35 : 0;
    const px = mix(this.ax + G * REAR[0] + (prep ? s * TAIL - G * .05 * turn : 0), this.ax + s * TAIL, r) - dx * back;
    const pz = mix((prep?.apron ?? this.az) + REAR[1], this.az + c * TAIL, r) - dz * back;
    const free = this.fresh || this.bx === undefined;
    let mx = px - (this.bx ?? px), mz = pz - (this.bz ?? pz);
    // Reserve travel for the end of the handle as a returning car turns.
    const turning = this.reentry && Math.abs(this.gyaw - this.ayaw) > 0.02;
    const m = Math.hypot(mx, mz), most = free ? 1e9 : (turning ? WALK : this.reentry ? 4.0 : SOFT) * dt;
    if (m > most) { mx *= most / m; mz *= most / m; }
    this.bx = (this.bx ?? px) + mx; this.bz = (this.bz ?? pz) + mz;
    const lift = clamp(this.lift, 0, 1.05) * (1 - smooth((m - 0.03) / 0.10)); if (this.parked[1] > 0) { this._parked(1, b, this.bx, this.bz, dx, dz, dt); return; }
    this._roll(1, this.bx, this.bz, dx, dz, lift, dt);
    if (this.reentry) b.quick = 4.2;
    this._man(b, this.jack[1], dx, dz, lift, this.reentry ? 18 : this.serve < 0.6 ? 9 : 13, .37, .21 * G * turn * (1 - r));
    this._aim(b, this.mode === "serve" ? this.ax : this.driver[0], this.mode === "wait" ? 1.2 : 0.5, this.mode === "serve" ? this.az - 1 : this.driver[2]);
    b.solve(dt);
  }

  /** The one ahead of the car: a flat hand holds it, an arm down the lane lets it go. */
  _release(dt, car) {
    // on the side of the garages: across the lane he would stand before the camera that shows the stop
    const b = this.people[14], G = this.side, go = this.mode === "go", wait = this.mode === "wait";
    // Stay at the edge of the lane until the car clears the stop hand.
    const s = this.signal;
    if (this.fresh || car.unseen) s.offset = 0;
    else if (this.reentry || !go || !car.near) {
      const target = this.reentry ? Math.max(0, G * this.ax) : 0;
      s.offset += clamp(target - s.offset, -1.9 * dt, 1.9 * dt);
    }
    const x = G * (1.55 + s.offset), aim = this.az + (this.wing.side ? 9.6 : 4.4), z = this.rz = this.fresh || this.rz === undefined ? aim : this.rz + clamp(aim - this.rz, -1.9 * dt, 1.9 * dt);
    if (this.room.guide(14, b, dt, this.home, this.hot, x, z, this.people)) { b.solve(dt); return; }
    // The box can remain in its previous GO pose until it is out of view.
    // A new request to stop takes priority, even over a visible old release.
    if (!go || car.released || car.unseen || b.fresh) s.recalled = false;
    if (go && (car.coming || car.home) && !car.released) s.recalled = true;
    const stop = (!wait && !go) || (s.recalled && car.coming);
    const direct = go && !s.recalled && (this.gone < 1.12 || (car.near && !car.unseen && car.z < z + 0.5));
    b.haste = 9; b.place(x, z, Math.PI + G * 0.45, wait ? EASY : STAND);
    const follow = go && !s.recalled ? smooth(car.z / 4) : 0;
    this._aim(b, this.driver[0] - G * 1.6 * Math.sin(Math.PI * follow), go ? 1.0 : 0.9,
      mix(this.driver[2], z + 2.5, follow));

    // Facing the arriving driver reverses left and right. Use the shoulder
    // nearest the lane. Wait for a slow car to pass before lowering the arm.
    const arm = G > 0 ? 0 : 1, hand = b.hands[arm];
    b.rest(1 - arm);
    const active = hand.key === "wave" || hand.key === "halt" || hand.key === "lower";
    if (!stop && !direct && !active) {
      b.rest(arm); b.solve(dt); return;
    }

    // The arc runs from -1 (down in front) to 0 (halt), 1 (release) and
    // 2 (down behind). A cancelled halt returns in front. Brake before
    // reversing a sweep interrupted by a new order.
    const target = stop ? 0 : direct ? 1 : s.turn < 0.5 ? -1 : 2;
    const key = stop ? "halt" : direct ? "wave" : "lower";
    if (!active || b.fresh) {
      s.turn = b.fresh ? target : stop ? -1 : 2;
      s.rate = 0; s.face = smooth(s.turn); s.rollRate = 0;
    } else {
      hand.key = key; // continue this reach, without starting a second blend in hold()
      const step = Math.min(dt, 0.05), remaining = target - s.turn;
      // A restrained release can still be recalled quickly from full reach.
      const speed = (s.turn < 0 || target < 0 ? 1.54 : stop ? 2.18 : 1.8) * Math.sign(remaining);
      // A new stop brakes the outward sweep in about 33 milliseconds.
      // Ease back along the same arc with the normal acceleration.
      if (stop && s.turn > 0 && s.rate > 0) s.rate = Math.max(0, s.rate - 55 * step);
      else s.rate += clamp(speed - s.rate, -25 * step, 25 * step);
      const delta = s.rate * step;
      s.turn = remaining * (remaining - delta) <= 0 ? target : s.turn + delta;
      if (s.turn === target) s.rate = 0;
      // Turn the palm toward the driver while the forearm brakes. Keep
      // the wrist within a short arc of the arm on a second change of mind.
      const bend = smooth(s.turn), aim = stop ? 0 : bend;
      const pace = 2.75 * step;
      const angle = clamp(aim - s.face, -pace, pace);
      // Retain a fraction of the wrist momentum on short frames.
      const change = 226 * step;
      const d = stop ? Math.max(angle, (s.rollRate - change) * step)
        : Math.min(angle, Math.max(0, s.rollRate + change) * step);
      const face = clamp(s.face + d, bend - 0.13, bend + 0.13);
      s.rollRate = step ? (face - s.face) / step : 0;
      s.face = face;
    }

    // The open glove clears the front jack operator on approach. Fold the
    // elbow slightly through the sweep and let the torso follow it.
    const a = smooth(s.turn), rest = smooth(Math.max(-s.turn, s.turn - 1));
    const phase = a * Math.PI * 0.5 + rest * (s.turn < 0 ? -Math.PI : Math.PI * 0.5);
    const face = s.face, point = phase + (face - a) * Math.PI * 0.5;
    const roll = mix(mix(-0.21, Math.PI * 0.5, face), 2.13, rest), up = Math.cos(point), out = Math.sin(point), c = Math.cos(roll);
    // The planted knee can lower the pelvis on a short stop. Let the
    // raised hand travel with the solved hips instead of pulling it up.
    const hip = b.fresh ? b.hipTo : b.at;
    const raised = (1 - a) * (1 - rest), reach = phase - 0.33 * raised;
    const arc = Math.sin(a * Math.PI);
    // Clear the thigh while the glove turns from the lane back to the hip.
    const side = 0.075 + 0.15 * Math.sin(reach) ** 2 + 0.038 * rest;
    const radius = Math.sqrt((0.54 - 0.018 * arc ** 2) ** 2 - side ** 2);
    b.sideTo = G * 0.085 * raised;
    b.twistTo = G * 0.38 * a * (1 - rest);
    b.leanTo += 0.03 * arc;
    for (let k = 0; k < 3; k++) {
      const curl = mix(GRIP.OPEN[k], GRIP.FLAT[k], smooth((a - 0.10 * k) / 0.8));
      s.curl[k] = mix(curl, GRIP.LOOSE[k], rest);
    }
    // Convert the wrist arc to the centre of the palm, as in Body._hands.
    const palm = 0.078, skin = 0.030;
    const nx = G * Math.sin(roll), ny = c * out, nz = -c * up;
    b.hold(arm, key, hip[0] - G * (0.18 + side) + skin * nx,
      hip[1] + 0.48 + 0.019 * raised + radius * Math.cos(reach) + palm * up + skin * ny,
      hip[2] + 0.08 + radius * Math.sin(reach) + palm * out + skin * nz,
      nx, ny, nz, 0, up, out, s.curl, 0.21);
    if (key === "lower" && s.turn === target) b.rest(arm);
    b.solve(dt);
  }

  /** Hand everything over to the common draw. */
  draw(figures, x = 0, z = 0, y = 0) {
    const r = this.rows; if (!r) return;
    const n = this.people.length;
    for (let i = 0; i < n; i++) {
      const b = this.people[i], gunner = i < 12 && i % 3 === 0;
      let height = this.room.floor(b.at[0]);
      if (gunner) {
        // Use the same height as the gun before reaching for it. Its owner
        // can be straddling the threshold even when both hands are at work.
        const w = this.room.ways[i];
        if (w.there) height = 0;
        else if (w.len > 0) height *= smooth((w.len - w.s) / 0.45);
      }
      figures.body(r[i], b.f, x, y + height, z, gunner ? b : null, this.room, y);
    }
    for (let k = 0; k < 4; k++) figures.tool(r[n + k], this.corners[k].gun, x, y, z);
    for (let k = 0; k < 2; k++) figures.tool(r[n + 4 + k], this.jack[k], x, y, z, this.pads[k]);
  }
  hide(figures) { if (this.rows) for (const i of this.rows) figures.hide(i); }
}
