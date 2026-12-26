// Straight-line pedal reference for the yellow marker and the digital brake.
// The axle load comes from the last physics tick (or a replay snapshot). No
// wheel speeds, slip feedback or steering correction enter this estimate.
import { CAR, brakePedalAt, brakingAt } from "./car-data.js";
import { TICK_RATE } from "./sim.js";

// vehicle_update in physics/src/vehicle.c moves one percent of the total
// hydraulic torque per setup detent. Both values are per wheel, in N·m.
const FRONT = 2250, REAR = 1630;

export function brakeReference(speed, wet, bias = 0, source = null) {
  const right = source?.tireLoad?.(0), left = source?.tireLoad?.(1);
  const torque = FRONT + .01 * (FRONT + REAR) * bias;
  if (!Number.isFinite(right) || !Number.isFinite(left) || right < 0 || left < 0 || right + left <= 10) {
    // Older recordings and the queued online controls have no current axle
    // measurement. Keep the stock speed table exact for the stock setup.
    const stock = brakePedalAt(speed, wet);
    return bias ? Math.min(1, stock * FRONT / torque) : stock;
  }

  // Average across the axle. Deliberately leave the inside tyre to the driver
  // in a turn. Load sensitivity and wet speed loss follow vehicle.c and road.c.
  // 1.30 and .73 are calibrated margins for the stock medium on the test oval.
  const load = .5 * (right + left);
  const sensitivity = Math.max(.70, 1 - .138 * (load / 3500 - 1));
  const surface = wet ? .73 - .12 * Math.min(1, speed * speed / (55 * 55)) : 1;
  return Math.min(1, CAR.wheelRadius * 1.30 * sensitivity * surface * load / torque);
}

// One command holds its pressure for all ten ticks. Count the local command
// deadlines, including coast and gas, so a late frame collecting several at
// once sees the right lead for each. No peer timing or tyre feedback.
const GROUP = TICK_RATE / 40;
export class QueuedKeyBrake {
  held = 0;

  limit(dt, state, pressed) {
    const tick = state?.tick;
    if (dt !== 1 / 40 || !Number.isSafeInteger(tick) || tick < 0) {
      this.next = undefined;
      this.held = 0;
      return 1;
    }
    this.next ??= tick;
    const lead = this.next - tick;
    this.next += GROUP;
    // Outside the local 32-command window there is no reliable estimate.
    if (lead < 0 || lead >= 32 * GROUP || !pressed || !Number.isFinite(state.speed) || state.speed <= 2.5) {
      this.held = 0;
      return 1;
    }

    // Only a sustained press starting at 180 km/h or more with at least
    // 200 ms queued. Leave taps and shorter queues on the normal speed table.
    if (!this.held) this.armed = lead >= 8 * GROUP && state.speed >= 50;
    this.held += GROUP;
    if (!this.armed || this.held < 4 * GROUP) return 1;

    // Project to the end of this hold. At the start of braking, some older
    // queued commands are still gas or coast. Never count them as braking.
    const seconds = Math.min(this.held, lead + GROUP) / TICK_RATE;
    const mid = state.speed - .5 * seconds * brakingAt(state.speed);
    const speed = Math.max(0, state.speed - seconds * brakingAt(mid));
    // Dry medium pressure fit, with the same 2% margin as the digital brake.
    // Downforce falls with speed squared. Ease the last 8 percentage points
    // below 15 m/s to leave room for an unloaded tyre on uneven asphalt.
    const base = .35 + .08 * Math.min(1, speed / 15);
    return .98 * (base + .00021 * speed * speed);
  }
}
