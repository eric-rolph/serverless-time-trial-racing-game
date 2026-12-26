// Braking help for a first lap: an instructor with a second brake pedal. It knows the
// circuit, leaves the driver alone as long as the car can still make the next corner,
// and steps on the brake at the last moment. Like every help it shapes the inputs
// before they are recorded, so a replay needs to know nothing about it.
import { CAR, brakingAt, lateralAt } from "./car-data.js";
import { speedPlan } from "./guide-lap.js";

// Share of the car's speed at the limit. LAST: the help steps in here. SAFE: down to
// here it brakes for a driver who did not brake at all, so holding the gas key and
// steering gets round the circuit, but braking for oneself is always quicker.
const LAST_DRY = 0.96, LAST_WET = 0.89, SAFE = 0.6;
const FAST = 0.09;        // less than that in corners above 200 km/h, where a slip costs most
const BACK = 0.05 / 400;  // per tick: how fast it trusts the driver with the speed again
const EARN = 0.34;        // of its faith in the driver, for a corner they braked for alone
const SLOWEST = 11;       // m/s: below this nobody needs help to stop
const SOFT = 0.35;        // full pedal at about 3 m/s too much
const clamp = (v, lo, hi) => (v > lo ? (v < hi ? v : hi) : lo);

export class BrakeHelp {
  constructor() {
    this.speeds = null;
    this.reset();
  }

  reset() {
    this.brake = 0;       // what it asked for in the last step, 0..1
    this.gas = 1;         // most gas it lets through, 0..1
    this.active = false;  // it presses harder than the driver: the page tells them
    this.took = false;    // it brakes for this corner alone
    this.share = 1;       // of the speed at the limit, less after a corner it braked for
    this.faith = 0;       // 0..1: a driver who brakes in time gets the fast corners back
    this.alone = false;   // they are braking for this corner themselves
  }

  /** The circuit and the road that the next laps are driven on. Not for the hot path. */
  load(track, wet = false) {
    this.reset();
    this.speeds = null;
    if (!(track?.S > 8)) return;
    // The closed-wing engine-only maximum caps the guide driver. Using it
    // here makes Easy brake on an empty straight when hybrid power arrives.
    const planningCeiling = (360 / 3.6) / (LAST_DRY - FAST);
    this.speeds = Float32Array.from(speedPlan(track, lateralAt(0, wet), brakingAt(0, wet), wet, planningCeiling));
    this.tangent = track.tangent;
    this.S = track.S;
    this.wet = wet;
  }

  /** One tick. `state` = the car, `foot` = the driver's own brake pedal (0..1).
   *  Afterwards `brake` is the least pressure and `gas` the most throttle. */
  step(state, foot) {
    const speeds = this.speeds;
    this.brake = 0;
    this.gas = 1;
    this.active = false;
    if (!speeds || !state || !(state.speed > SLOWEST)) {
      this.took = false;
      return;
    }
    const v = state.speed, i = Math.max(0, Math.floor(state.lapProgress * this.S)) % this.S;
    const t = this.tangent[i], vel = state.linVel;
    // Not for a car that goes the wrong way or slides across the road.
    if (!t || !vel || vel[0] * t[0] + vel[2] * t[2] < 0.7 * v) return;
    // The pedal needs a moment to bite: look that far ahead.
    const at = i + 2 + Math.round(0.036 * v), ahead = speeds[at % this.S];
    // The driver's own foot takes over again, and so does the way out of the corner.
    if (foot > 0.15) {
      if (!this.took) this.alone = true;
      this.share = 1;
    } else if (this.alone && speeds[(at + 6) % this.S] > ahead + 0.2) {
      this.alone = false;
      this.faith = Math.min(1, this.faith + EARN);
    }
    if (foot > 0.15 || speeds[(at + 6) % this.S] > ahead + 0.2) this.took = false;
    const quick = clamp((ahead - 30) / 25, 0, 1);
    this.share = this.took ? SAFE + (this.wet ? 0 : 0.1 * quick) : Math.min(1, this.share + BACK);
    // A driver who has shown that they brake in time is left alone up to the limit,
    // except in the fast corners of a wet road.
    const last = this.wet ? LAST_WET + this.faith * (LAST_DRY - LAST_WET) * (1 - quick) - FAST * quick
      : LAST_DRY - FAST * (1 - this.faith) * quick;
    const over = v - ahead * Math.min(this.share, last);
    if (over <= 0) {
      // Up to the speed of the corner there is gas, the closer the less.
      if (ahead < CAR.topSpeed * 0.9) this.gas = clamp(0.25 - over * 0.3, 0, 1);
      return;
    }
    this.gas = 0;
    if (over < 0.6) return; // lifting is enough
    this.brake = clamp((over - 0.4) * SOFT, 0, 1);
    this.active = this.brake > foot + 0.05;
    if (over > 1.2 && foot <= 0.15) {
      this.took = true;
      this.alone = false;
      this.faith = 0;
    }
  }
}
