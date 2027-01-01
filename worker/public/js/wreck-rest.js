/**
 * wreck-rest.js: does the car that a crew works on stand still, and where may people be until it does? Pure arithmetic, nothing
 * allocated after construction, one of these for every scene of rescue.js.
 *
 *   const r = new WreckRest()     r.reset()
 *   r.update(dt, x, z, vx, vz, yaw, slope, driven, held)   once a frame. slope: how much the ground rises a metre ahead of the nose,
 *                                 driven: somebody sits at the pedals, held: wedges or hands have it
 *   r.rolls       it moves, or has not stood long enough: nobody goes to it
 *   r.stands      it has stood for `need` seconds (2, longer for a car that has started again)
 *   r.loose       it stands on a slope and nothing holds it: wedges first, and nobody below it
 *   r.slow        it rolls so slowly, with nobody driving, that a wedge stops it, also by the time somebody has got there (r.reach seconds)
 *   r.gap(x, z)   metres from the car and from the way it is going to take, less than nothing inside it
 *   r.away(x, z)  is this place far enough from it? MIN metres, or well to the side of its way with the road between
 */
export const MIN = 10, SIDE = 3.4;       // metres from a car that is not at rest; to the side of its way
export const MOVES = 0.5, STILL = 0.12;  // m/s: from here on it rolls; below this it stands
export const STEEP = 0.025;              // a free wheel starts to roll on 2.5 %
const CREEP = 0.8, NEED = [2, 3.5, 6, 9], FORGET = 45, DRAG = 0.7, FAR = 45, CATCH = 1.3;
const HALF_L = 2.6, HALF_W = 1.0;

export class WreckRest {
  constructor() { this.reset(); }
  reset() {
    this.x = this.z = this.vx = this.vz = this.v = this.acc = 0; this.reach = 3; this.yaw = 0; this.slope = 0; this.driven = false; this.held = false;
    this.t = this.stillT = this.moveT = 0; this.fresh = true; this.moving = false; this.starts = 0; this.lastStart = -1e9; this.run = 0; this.dx = 0; this.dz = 1;
  }
  get need() { return NEED[Math.min(this.starts, NEED.length - 1)]; }
  get stands() { return !this.moving && (this.held || this.stillT >= this.need); }
  get rolls() { return !this.stands; }
  get loose() { return !this.held && Math.abs(this.slope) > STEEP; }
  get slow() { return this.moving && !this.driven && this.v + Math.max(0, this.acc) * this.reach < CATCH; }
  /** The ground draws it on the way it goes, and nothing holds it: it does not roll out, it gets faster. */
  get runs() { return this.moving && !this.held && !this.driven && this.slope * (this.dx * Math.sin(this.yaw) + this.dz * Math.cos(this.yaw)) < -STEEP; }
  /** Started again and again: somebody plays with the pedals. The crew stays where it is with a hand up. */
  get toys() { return this.starts > 1; }

  update(dt, x, z, vx, vz, yaw = 0, slope = 0, driven = false, held = false) {
    if (!(dt > 0)) return this;
    this.t += dt; this.x = x; this.z = z; this.yaw = yaw; this.slope = slope; this.driven = driven; this.held = held;
    const v = Math.hypot(vx, vz), got = (v - this.v) / dt; this.acc += (Math.max(-3, Math.min(3, got)) - this.acc) * (1 - Math.exp(-dt / 0.5)); this.v = v; this.vx = vx; this.vz = vz;
    if (this.fresh) { this.fresh = false; this.stillT = v < STILL ? 2 : 0; } // help is called for cars that have stopped already (WreckWatch, ai_stopped)
    if (v > 0.05) { const l = 1 - Math.exp(-dt / 0.15), a = this.dx + (vx / v - this.dx) * l, b = this.dz + (vz / v - this.dz) * l, n = Math.hypot(a, b) || 1; this.dx = a / n; this.dz = b / n; }
    this.moveT = v > STILL ? this.moveT + dt : Math.max(0, this.moveT - 3 * dt);
    if (!this.moving && (v > MOVES || this.moveT > CREEP)) { // a push that is over at once does not send everybody running, a car that goes on moving does
      this.moving = true;
      if (this.t > 1) { this.starts = this.t - this.lastStart > FORGET ? 1 : this.starts + 1; this.lastStart = this.t; }
    } else if (this.moving && v < STILL) { this.moving = false; this.moveT = 0; }
    this.stillT = this.moving || v > STILL ? 0 : this.stillT + dt;
    if (this.t - this.lastStart > FORGET && this.stands) this.starts = 0;
    this.run = this.moving ? this.runs ? FAR : Math.min(FAR, v * 1.2 + v * v / (2 * DRAG)) : 0; // brakes gone, it rolls out by itself; with an engine it may do more, and is looked at again in the next frame
    return this;
  }
  /** The end of the way it is going to take. */
  endX() { return this.x + this.dx * this.run; }
  endZ() { return this.z + this.dz * this.run; }

  gap(x, z) {
    const ex = x - this.x, ez = z - this.z, along = ex * this.dx + ez * this.dz, t = Math.min(this.run, Math.max(0, along));
    const px = ex - this.dx * t, pz = ez - this.dz * t, s = Math.sin(this.yaw), c = Math.cos(this.yaw), a = Math.abs(px * s + pz * c) - HALF_L, b = Math.abs(px * c - pz * s) - HALF_W;
    return a > 0 && b > 0 ? Math.hypot(a, b) : Math.max(a, b);
  }
  /** How far to the side of its way (or of the way it would take if it started now), and is that far enough? */
  beside(x, z) { return Math.abs((x - this.x) * this.dz - (z - this.z) * this.dx) - HALF_W; }
  away(x, z, more = 0) { return this.gap(x, z) >= MIN - HALF_W + more || this.moving && this.beside(x, z) >= SIDE + more; }
}
