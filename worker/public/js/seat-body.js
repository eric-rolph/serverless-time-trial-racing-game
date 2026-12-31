// How the driver's body moves in the car: accelerations, road and speed go in, millimetres and degrees come out.
//
// A camera on a helmet records every movement of the head. The driver does not see them: his brain takes them out, and the
// world stands still. What he notices is load, belts, kerbs and speed. So here the body moves IN THE CAR, by millimetres:
// wheel and cockpit come nearer or slide aside against a road that stays put. The view itself turns only for the bend ahead
// and tilts by a degree at most. Rules, held by seat-body.test.js: every movement goes in quickly, is held, goes out slowly
// and never beyond its aim; hardly anything is left between 0.5 and 3 swings a second, which is what makes people sick; and
// it is the same at 30, 60 and 144 pictures a second. Every effect names the sensation it stands for. Read-only, no allocations.

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const num = (v) => (Number.isFinite(v) ? v : 0);

/** Two equal lags in a row: starts and stops softly and cannot swing past its aim. Exact for any length of picture. */
class Lag {
  constructor() { this.reset(); }
  reset(v = 0) { this.first = this.value = this.aim = v; }
  /** into: 1/s while the aim grows away from rest, back: 1/s while it falls. */
  step(aim, into, back, dt) {
    const mean = (aim + this.aim) / 2; // between two pictures the aim ran in a line: without this the lag depends on the frame rate
    this.aim = aim;
    const k = 1 - Math.exp(-(mean * this.first >= 0 && Math.abs(mean) > Math.abs(this.first) ? into : back) * dt);
    const before = this.first;
    this.first += (mean - before) * k;
    this.value += ((before + this.first) / 2 - this.value) * (1 - Math.exp(-(Math.abs(this.first) > Math.abs(this.value) ? into : back) * dt));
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
const IN = 13, OUT = 4.5; // 1/s: the belts hold after 0.25 s, the body comes back in 0.7 s
const GAZE = 4.4, LEAN = 3.4, LEVEL = 4.5; // 1/s
const DEG = 180 / Math.PI;
/** How far the world seems to tilt under a sideways load in g (+ = left turn), deg: the load is felt, the horizon stays the horizon. */
export const leanFelt = (g) => 1.45 * Math.tanh(g / 1.7);

export class SeatBody {
  constructor() {
    /** How far the driver's attention has narrowed on the road ahead, 0 to 1. */
    this.focus = 0;
    /** Of the eye in the car: mm to the left, up and forward; deg up, to the left and tilted to the left. bank: the slow tilt of the road, rad. */
    this.out = { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0, bank: 0 };
    this.press = new Friction(0.3); this.push = new Friction(0.3); // g
    this.side = new Lag(); this.fore = new Lag(); this.gaze = new Lag(); this.lean = new Lag(); this.wind = new Lag(); this.hum = new Lag();
    this.roadPitch = new Lag(); this.roadRoll = new Lag();
    this.reset();
  }

  reset() {
    for (const part of [this.press, this.push, this.side, this.fore, this.gaze, this.lean, this.wind, this.hum]) part.reset();
    this.time = this.focus = 0;
    this.fresh = true;
    for (const k in this.out) this.out[k] = 0;
  }

  /**
   * One picture of `dt` seconds.
   * latG (+ = left turn), lonG (+ = gas), pitch and roll of the car (rad, nose up, right side down), gaze (rad, + = left: where
   * the bend ahead lies), strength (0 = calm, 1 = natural, up to 1.55), steady (0 to 1: how much of the car's own nodding and
   * rocking the eyes take out), idle: the picture stands. speed (m/s), carried (0 to 1: how much of the car's weight lies on
   * the road), rough (0 to 1: how hard the road works on the wheels), tow (0 to 1: in the torn air behind another car).
   */
  step({ dt = 1 / 60, latG = 0, lonG = 0, pitch = 0, roll = 0, gaze = 0, moving = 1, strength = 1, steady = 0.8, idle = false, speed = 0, carried = 1, rough = 0, tow = 0 }) {
    const o = this.out, s = idle ? 0 : clamp(num(strength), 0, 1.6);
    latG = clamp(num(latG), -4, 4); lonG = clamp(num(lonG), -4, 4); pitch = num(pitch); roll = num(roll);
    if (this.fresh || idle) {
      this.roadPitch.reset(pitch); this.roadRoll.reset(roll);
      this.fresh = false;
    }
    // Load. Braking: forward into the belts once, and held there: the wheel comes a centimetre nearer. Gas: back into the seat.
    const fore = -this.push.step(lonG, dt), side = this.press.step(latG, dt);
    const z = this.fore.step(12 * Math.tanh(fore / 3), IN, OUT, dt);
    // Corners: pressed to the outside and held
    const x = this.side.step(-9 * Math.tanh(side / 2.2), IN, OUT, dt);
    // Speed. The hum of the road in the seat: a fraction of a millimetre, 11 and 14 times a second, growing with speed and with
    // the roughness of the road. It stops while the car floats over a crest, and it is quieter in a fast corner, where the air
    // holds the car down: drivers say that it feels best there.
    this.time = idle ? this.time : (this.time + dt) % 1000; // both sines start again there
    const pace = clamp(num(speed) / FAST, 0, 1.1), grip = smooth(0.12, 0.5, carried) * (1 - 0.45 * smooth(1, 3, Math.abs(side)));
    const hum = this.hum.step(pace * Math.sqrt(pace) * (0.35 + 0.65 * clamp(num(rough), 0, 1)) * grip, 30, 16, dt);
    const t = 2 * Math.PI * this.time;
    // Wind on the helmet: it presses the head back and holds it there; behind another car the torn air plucks at it
    const wind = this.wind.step(-2.5 * pace * pace, 3, 3, dt);
    const pluck = clamp(num(tow), 0, 1) * pace * 0.7;
    o.x = clamp(s * (x + 0.35 * hum * Math.sin(11 * t + 1) + pluck * Math.sin(9 * t)), -28, 28);
    o.y = clamp(s * (-0.18 * Math.abs(z) + 0.8 * hum * (0.6 * Math.sin(11 * t) + 0.4 * Math.sin(14 * t))), -14, 14); // the belts pull down as well
    o.z = clamp(s * (z + wind), -32, 32);
    this.focus = Math.min(1, s) * smooth(0.6, 1, pace);

    // The view. The gaze lies in the bend ahead; the world tilts with the load that is felt, never with the hands
    o.yaw = this.gaze.step(num(gaze) * DEG * moving * Math.min(1, 0.65 * s), GAZE, GAZE, dt);
    o.roll = this.lean.step(leanFelt(side) * moving * s, LEAN, LEAN, dt);
    // The car nods and rocks under eyes that stay on the road: they follow the hill, not the bump
    const hill = this.roadPitch.step(pitch, LEVEL, LEVEL, dt);
    o.bank = this.roadRoll.step(roll, LEVEL, LEVEL, dt);
    o.pitch = clamp(steady, 0, 1) * 4 * Math.tanh((hill - pitch) * DEG / 4);
    return o;
  }
}
