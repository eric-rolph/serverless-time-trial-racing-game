// Shared by local driving and the 400 Hz private race and replay interpreters.
// Only the driver supplies the demand. The car supplies the grip and slip.
import { lateralAt, steeringAt } from "./car-data.js";
import { rearRoom } from "./pedal-guard.js";

const bounded = (x, limit) => Math.max(-limit, Math.min(limit, x));
const finite = v => Number.isFinite(v) ? v : 0;
const unit = v => (v > 0 ? (v < 1 ? v : 1) : 0);
const moveToward = (current, target, delta) =>
  current + Math.max(-delta, Math.min(delta, target - current));

/** Keeps the car behind its front wheels: countersteers a sliding tail and takes
 *  back steering that the front tyres cannot use. One instance per device. */
export class Stability {
  constructor() { this.reset(); }

  reset() { this.counter = this.front = this.yaw = this.lastYaw = this.yawAcc = 0; }

  /** `gain`: 1 = full help, less = softer. Returns the steering to send. */
  apply(steer, tel, dt, wet, gain) {
    const frontGrip = finite(tel.frontGrip) || 1;
    const minGrip = Math.min(frontGrip, finite(tel.rearGrip) || 1);
    const { speed, rearSlip, yawRate } = tel, v2 = speed * speed;
    const rawAcc = dt > 1e-4 ? bounded((yawRate - this.lastYaw) / dt, 8) : 0;
    this.lastYaw = yawRate;
    this.yawAcc += (rawAcc - this.yawAcc) * Math.min(1, 24 * dt);
    // The kernel exports signed radians. Positive rear slip corresponds to
    // the tail moving right, requiring right (negative) countersteer.
    const rearTrig = ((wet ? 0.052 : 0.063) + rearRoom(speed)) * (0.65 + 0.35 * minGrip);
    const frontTrig = (wet ? 0.102 : 0.123) * (0.65 + 0.35 * frontGrip);
    const maxLatA = lateralAt(speed, wet) * (0.65 + 0.35 * minGrip);
    const maxSteadyYaw = maxLatA / Math.max(speed, 6);
    const slide = Math.abs(rearSlip);
    const slipCounter = -Math.sign(rearSlip) * Math.min(0.65, Math.max(0, slide - rearTrig) * 2.55);
    // Yaw-rate and smoothed yaw-acceleration damping arrests snap oversteer
    // without interfering with steady cornering.
    const excessYaw = Math.sign(yawRate) * Math.max(0, Math.abs(yawRate) - maxSteadyYaw * 0.92);
    const slideGate = unit((slide - rearTrig * 0.65) / 0.06);
    const yawVelDamp = (yawRate * rearSlip > 0 ? -yawRate * slideGate * 0.14 : 0) - excessYaw * 0.22;
    const yawAccGate = Math.max(slideGate, Math.min(1, Math.abs(excessYaw) / 0.25));
    const yawAccDamp = -bounded(this.yawAcc * 0.028 * yawAccGate, 0.16);
    const counter = bounded((slipCounter + yawVelDamp + yawAccDamp) * gain, 0.65);
    this.counter += (counter - this.counter) * Math.min(1, 38 * dt);
    const trim = Math.max(0, Math.abs(tel.frontSlip) - frontTrig) * 2.8 * gain;
    this.front += (trim - this.front) * Math.min(1, 25 * dt);
    if (steer * tel.frontSlip > 0) steer -= Math.sign(steer) * Math.min(Math.abs(steer) * 0.65, this.front);

    // In the bicycle model, delta - alphaFront + alphaRear = wheelbase / radius.
    // Unwind early when rotation rises too quickly for the grip at this speed.
    const bend = tel.steerAngle - tel.frontSlip + rearSlip;
    const yawTrim = Math.sign(bend) * Math.max(0, Math.abs(bend) - 2.6 * maxLatA / v2) * 5 * gain;
    this.yaw += (yawTrim - this.yaw) * Math.min(1, 55 * dt);
    if (steer * this.yaw > 0) steer -= bounded(this.yaw, Math.abs(steer));
    return bounded(steer + this.counter, 1);
  }
}

// Preserve the driver's sensitivity even when the speed limit on steering
// changes between collecting a control and applying it. No raw device ID or
// personal settings are needed in the shared race.
export const MAX_STICK_GAIN = 2.6;
export const stickCurve = mag => 0.62 * mag + 0.38 * mag * mag;
export const stickLimit = (speed, wet, soft) => Math.min(1, steeringAt(speed, wet) * (soft ? 1.15 : 1.02));

export function advanceStick(state, target, lock, capped, speed, rearSlip, dt, steps = 1) {
  const slip = Math.abs(rearSlip);
  const counter = target * rearSlip < 0 && slip > 0.055;
  if (counter) {
    // A catch needs more authority as the rear tyres slide.
    const floor = 0.38 + (0.62 - 0.38) * unit((slip - 0.055) / 0.12)
      + (0.86 - 0.62) * unit((slip - 0.185) / 0.175);
    if (floor > lock) target = bounded(target / lock * floor, 1);
  }
  if (speed <= 6 || !state.padSteerActive) {
    state.padSteer = target;
    return target;
  }
  const speedNorm = unit((speed - 12) / 58);
  let turn = 6.4 - 2.4 * speedNorm;
  if (capped && !counter) turn = Math.min(turn, 10 * lock);
  const recover = 12 - 2 * speedNorm;
  const catchRate = 12.5 + 5.5 * unit((slip - 0.185) / 0.14);
  const step = dt / steps;
  let u = state.padSteer, sum = 0;
  for (let i = 0; i < steps; i++) {
    const reversing = target * u < 0;
    const turningIn = !reversing && Math.abs(target) > Math.abs(u);
    const rate = counter ? (reversing ? 18 : catchRate) : (turningIn ? turn : recover);
    u = moveToward(u, target, rate * step);
    if (target === 0 && Math.abs(u) < 0.002) u = 0;
    sum += u;
  }
  state.padSteer = u;
  return sum / steps;
}

export class OnlineSteering {
  stability = new Stability();
  padSteer = 0;
  padSteerActive = false;

  reset() {
    this.stability.reset();
    this.padSteer = 0;
    this.padSteerActive = false;
  }

  apply(intent, tel, dt, wet, soft) {
    const lock = stickLimit(tel.speed, wet, soft);
    const target = bounded(intent / 32767 * MAX_STICK_GAIN * lock, 1);
    let steer = advanceStick(this, target, lock, true, tel.speed, tel.rearSlip, dt);
    this.padSteerActive = true;
    if (tel.speed > 6) steer = this.stability.apply(steer, tel, dt, wet, soft ? 0.55 : 1);
    else this.stability.reset();
    return Math.round(32767 * steer);
  }
}
