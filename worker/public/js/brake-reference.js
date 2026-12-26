// Straight-line pedal reference for the yellow marker and the digital brake.
// The axle load comes from the last physics tick (or a replay snapshot). No
// wheel speeds, slip feedback or steering correction enter this estimate.
import { CAR, brakePedalAt } from "./car-data.js";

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
