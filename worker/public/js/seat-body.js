// How the driver's body moves in the car: accelerations, road and speed go in, millimetres and degrees come out.
//
// A camera on a helmet records every movement of the head. The driver does not see them: his brain takes them out, and the
// world stands still. What he notices is load, belts, kerbs and speed. So here the body moves IN THE CAR, by millimetres:
// wheel and cockpit come nearer or slide aside against a road that stays put. The view itself turns only for a slow bend and
// tilts by half a degree: a view that turned and leaned from side to side in a fast left-right was what players called wobbly.
// Rules, held by seat-body.test.js: every movement goes in quickly, is held, goes out slowly and never beyond its aim; hardly
// anything is left between 0.5 and 3 swings a second, which is what makes people sick; and it is the same at 30, 60 and 144
// pictures a second. Every effect names the sensation it stands for. Read-only, no allocations.

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const num = (v) => (Number.isFinite(v) ? v : 0);

/** Whether something at `now` is pushed further out by an aim, or to the other side, rather than let back. */
const pushed = (aim, now) => aim * now < 0 || Math.abs(aim) > Math.abs(now);
/** Two equal lags in a row: starts and stops softly and cannot swing past its aim. Exact for any length of picture. */
class Lag {
  constructor() { this.reset(); }
  reset(v = 0) { this.first = this.value = this.aim = v; }
  /** into: 1/s while the aim grows away from rest, back: 1/s while it falls, over: 1/s while it lies on the other side. */
  step(aim, into, back, dt, over = into) {
    const mean = (aim + this.aim) / 2; // between two pictures the aim ran in a line: without this the lag depends on the frame rate
    this.aim = aim;
    const k = 1 - Math.exp(-(mean * this.first < 0 ? over : pushed(mean, this.first) ? into : back) * dt);
    const before = this.first;
    this.first += (mean - before) * k;
    this.value += ((before + this.first) / 2 - this.value) * (1 - Math.exp(-(this.first * this.value < 0 ? over : pushed(this.first, this.value) ? into : back) * dt));
    return this.value;
  }
}

/** A strapped-in body lies still through small changes of load: it gives way only when the load has moved on by `width`. */
class Friction {
  constructor(width) { this.width = width; this.reset(); }
  reset() { this.held = 0; }
  step(load, dt) {
    this.held = clamp(this.held, load - this.width, load + this.width);
    return this.held += (load - this.held) * (1 - Math.exp(-0.4 * dt)); // and settles over some seconds
  }
}

/** One short knock: up in `peak` seconds, gone after six times that. */
class Knock {
  constructor(peak) { this.peak = peak; this.reset(); }
  reset() { this.age = 9; this.size = 0; this.side = 0; }
  start(size, side = 0) { this.age = 0; this.size = size; this.side = side; }
  step(dt) {
    const a = this.age / this.peak;
    this.age += dt;
    return a > 12 ? 0 : this.size * a * Math.exp(1 - a);
  }
}

const smooth = (lo, hi, v) => { const x = clamp((v - lo) / (hi - lo), 0, 1); return x * x * (3 - 2 * x); };
const FAST = 85; // m/s: as fast as the car goes
/**
 * The driver's breath. Slow on a straight, held while a fast corner presses on the chest (a few seconds at most), let go
 * behind it, and heavier the longer he has been driving.
 */
class Breath {
  constructor() { this.reset(); }
  reset() { this.turn = 0; this.held = 0; this.load = 0; this.flow = 0; this.effort = 0; }
  step(g, pace, tired, dt) {
    this.load += (Math.min(1, g / 3) - this.load) * (1 - Math.exp(-0.12 * dt));
    this.effort = clamp(0.15 + 0.5 * this.load + 0.45 * clamp(num(tired), 0, 1), 0, 1);
    const pressed = g > 2 && pace > 0.5;
    this.held = pressed ? this.held + dt : 0;
    if (pressed && this.held < 4) { this.flow = 0; this.turn = 0.5; return; } // full chest: the next thing is out
    this.turn = (this.turn + dt * (0.27 + 0.4 * this.effort)) % 1; // 20 to 40 breaths a minute
    this.flow = Math.sin(2 * Math.PI * this.turn) * (0.35 + 0.65 * this.effort);
  }
}

// 1/s. A movement that comes late answers the bend before: what the load does is there within a third of a second, and it is
// kept small instead, because the seat holds the body from both sides.
const ASIDE = 9, ASIDE_OUT = 6, IN = 18, BITE = 42, OUT = 4.5;
const LEAN = 2, LEVEL_OUT = 14; // the feeling of a tilt builds up in a long bend only and is gone soon after it: none in a quick left-right
const GAZE = 4.4, LEVEL = 4.5; // 1/s: the eyes wander, and they follow the hill
const TURN = 5, TURN_LOOSE = 3; // deg/s: no quicker than eyes follow a bend, and slower while the tail swings
// On a slope the eyes stay a little nearer to the horizon than the car points, and much nearer with a quite steady horizon (calm)
const hillSeen = (steady) => 0.84 - 0.24 * smooth(0.85, 1, steady);
const DEG = 180 / Math.PI;
/** How far the world seems to tilt under a sideways load in g (+ = left turn), deg: the load is felt, the horizon stays the horizon. */
export const leanFelt = (g) => 0.55 * Math.tanh(g / 1.7);

export class SeatBody {
  constructor() {
    /**
     * For the ears, all 0 to 1 except flow: breath.flow (+ in, - out, 0 held), breath.effort; belts: how hard they work just
     * now (a creak when it rises); visorWind: air on the helmet, visor: 0 open on the grid, 1 shut (it clicks when it moves).
     */
    this.breath = new Breath(); this.belts = this.visorWind = 0; this.visor = 1;
    /** How far the driver's attention has narrowed on the road ahead, 0 to 1. */
    this.focus = 0;
    /**
     * Of the eye in the car: mm to the left, up and forward; deg up, to the left and tilted to the left. bank: the slow tilt of
     * the road, rad. rim: how far the steering wheel has trembled or been jolted upwards, mm.
     */
    this.out = { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0, bank: 0, rim: 0 };
    this.press = new Friction(0.15); this.push = new Friction(0.3); // g
    this.side = new Lag(); this.fore = new Lag(); this.bite = new Lag(); this.gaze = new Lag(); this.lean = new Lag(); this.wind = new Lag(); this.hum = new Lag(); this.loose = new Lag(); this.strap = new Lag();
    this.kerbs = new Knock(0.018); this.gears = new Knock(0.028); this.floor = new Knock(0.022); this.blow = new Knock(0.07);
    this.thrown = { x: 0, y: 0, z: 0 };
    this.wasPitch = this.wasRoll = 0;
    this.roadPitch = new Lag(); this.roadRoll = new Lag();
    this.reset();
  }

  reset() {
    for (const part of [this.press, this.push, this.side, this.fore, this.bite, this.gaze, this.lean, this.wind, this.hum, this.loose, this.kerbs, this.gears, this.floor, this.blow]) part.reset();
    this.breath.reset();
    this.time = this.focus = this.belts = this.visorWind = 0;
    this.fresh = true;
    this.lastX = this.lastZ = this.jolt = 0;
    for (const k in this.out) this.out[k] = 0;
  }

  // What the car says. Each is one short knock; a new one waits until the last is nearly gone, so that a row of them stays a
  // patter of ten a second at most and never becomes a shake.
  /** A kerb under one side (+1 left): the seat knocks from there. Getting onto it (first) also jolts wheel and hands. */
  kerb(side, size, first = true) {
    if (this.kerbs.age <= 0.095) return;
    this.kerbs.start(clamp(num(size), 0, 1), Math.sign(side));
    this.jolt = first ? 2.5 : 0.8; // mm
  }
  /** A gear goes in: up (+1) presses the driver back for a moment, down (-1) lets him come forward. */
  gear(way) { this.gears.start(-Math.sign(way)); }
  /** The floor strikes the road, size 0 to 1: a knock from below. */
  strike(size) { if (this.floor.age > 0.13) this.floor.start(clamp(num(size), 0, 1)); }
  /** The car hits something; x, y, z: which way it is thrown (left, up, forward), size 0 to 1.5. The body flies on the other way. */
  hit(x, y, z, size) {
    const long = Math.hypot(x, y, z) || 1, much = 20 * Math.min(1.5, num(size));
    this.thrown.x = -x / long; this.thrown.y = -y / long; this.thrown.z = -z / long;
    this.blow.start(much);
  }

  /**
   * One picture of `dt` seconds.
   * latG (+ = left turn), lonG (+ = gas), pitch of the car and roll of the road (rad, nose up, right side down), gaze (rad, + = left: how far
   * the view turns), strength (0 = calm, 1 = natural, up to 1.55), steady (0 to 1: how much of the car's own nodding and
   * rocking the eyes take out), idle: the picture stands. speed (m/s), carried (1: the wheels lie on the road with the car's weight
   * and the air's load, less over a crest), rough (0 to 1: how hard the road works on the wheels), tow (0 to 1: in the torn air behind another car),
   * slide (0 to 1: the rear has let go), tired (0 to 1), strapped (false: on the grid, belts loose and visor up).
   */
  step({ dt = 1 / 60, latG = 0, lonG = 0, pitch = 0, roll = 0, gaze = 0, moving = 1, strength = 1, steady = 0.8, idle = false, speed = 0, carried = 1, rough = 0, tow = 0, slide = 0, tired = 0, strapped = true }) {
    const o = this.out, s = clamp(num(strength), 0, 1.6);
    latG = clamp(num(latG), -4, 4); lonG = clamp(num(lonG), -4, 4); pitch = num(pitch); roll = num(roll);
    const moved = Math.abs(pitch - this.wasPitch) + Math.abs(roll - this.wasRoll) > 0.01;
    this.wasPitch = pitch; this.wasRoll = roll;
    if (idle) { // a pause holds the driver where he is; a jump to another place on the lap starts afresh
      this.belts = this.visorWind = 0;
      if (moved || this.fresh) { this.reset(); o.bank = roll; }
      return o;
    }
    if (this.fresh) {
      this.roadPitch.reset(pitch); this.roadRoll.reset(roll);
      this.strap.reset(strapped ? 1 : 0);
      this.fresh = false;
    }
    // Load. Braking: forward into the belts once, and held there: the wheel comes a centimetre nearer, the first millimetres of
    // it at once, because the first bite of the brakes is what a driver waits for. Gas: back into the seat.
    const fore = -this.push.step(lonG, dt), side = this.press.step(latG, dt);
    const bite = 3 * Math.tanh(Math.max(0, fore) / 1.2);
    const z = this.bite.step(bite, BITE, OUT, dt) + this.fore.step(12 * Math.tanh(fore / 3) - bite, IN, OUT, dt);
    // Corners: pressed to the outside and held. When the rear lets go, so does the seat: that is the first sign of a slide
    const x = this.side.step(-4.6 * Math.tanh(side / 2.2), ASIDE, ASIDE_OUT, dt) * (1 - 0.5 * this.loose.step(clamp(num(slide), 0, 1), 14, 6, dt));
    // Speed. The hum of the road, 11 and 14 times a second, growing with speed and with the roughness of the road: the steering
    // wheel trembles with it, not the eye, which would shake the whole picture or, kept small, show nothing. It stops while the
    // car floats over a crest, and it is quieter in a fast corner, where the air holds the car down: drivers say that it feels
    // best there.
    this.time = (this.time + dt) % 1000; // both sines start again there
    const pace = clamp(num(speed) / FAST, 0, 1.1), grip = smooth(0.45, 0.85, carried) * (1 - 0.45 * smooth(1, 3, Math.abs(side)));
    const hum = this.hum.step(pace * pace * (0.65 + 0.35 * clamp(num(rough), 0, 1)) * grip, 30, 16, dt);
    const t = 2 * Math.PI * this.time;
    // Wind on the helmet: it presses the head back and holds it there; behind another car the torn air plucks at it
    const wind = this.wind.step(-2.5 * pace * pace, 3, 3, dt);
    const pluck = clamp(num(tow), 0, 1) * pace * 0.7;
    // Before the start the belts are pulled tight, once: down and back into the seat
    const slack = 1 - this.strap.step(strapped ? 1 : 0, 6, 6, dt);
    this.visor = 1 - slack;
    this.visorWind = Math.min(1, pace * pace + 0.6 * pluck);
    this.belts = clamp((Math.abs(x - this.lastX) + Math.abs(z - this.lastZ)) / dt / 60, 0, 1);
    this.lastX = x; this.lastZ = z;
    this.breath.step(Math.abs(side), pace, tired, dt);
    const kerb = this.kerbs.step(dt), gear = this.gears.step(dt), floor = this.floor.step(dt), blow = this.blow.step(dt), way = this.thrown;
    o.x = clamp(s * (x + 3.2 * kerb * this.kerbs.side + blow * way.x + pluck * Math.sin(9 * t)), -28, 28);
    o.y = clamp(s * (5 * slack - 1.6 * kerb - 3 * floor + blow * way.y), -14, 14);
    o.z = clamp(s * (z + wind + 3 * slack + gear + blow * way.z), -32, 32);
    o.rim = s * (2.7 * hum * (0.6 * Math.sin(11 * t) + 0.4 * Math.sin(14 * t)) + this.jolt * kerb);
    this.focus = Math.min(1, s) * smooth(0.6, 1, pace);

    // The view. The gaze lies in the bend ahead, however raw the seat; the world tilts with the load that is felt, never with the hands
    const look = this.gaze.step(num(gaze) * DEG * moving * Math.min(1, s), GAZE, GAZE, dt);
    const quick = (this.loose.value > 0.05 ? TURN_LOOSE : TURN) * dt;
    o.yaw += clamp(look - o.yaw, -quick, quick);
    o.roll = this.lean.step(leanFelt(side) * moving * s, LEAN, LEVEL_OUT, dt, LEVEL_OUT);
    // The car nods and rocks under eyes that stay on the road: they follow the hill, not the bump
    const hill = this.roadPitch.step(pitch, LEVEL, LEVEL, dt);
    o.bank = this.roadRoll.step(roll, LEVEL, LEVEL, dt);
    o.pitch = clamp(steady, 0, 1) * 7 * Math.tanh((hillSeen(steady) * hill - pitch) * DEG / 7);
    return o;
  }
}
