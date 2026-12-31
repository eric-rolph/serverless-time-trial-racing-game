// Straight-line pedal reference for the yellow marker and the digital brake.
// The axle load comes from the last physics tick (or a replay snapshot). No
// wheel speeds, slip feedback or steering correction enter this estimate.
import { CAR, brakePedalAt, brakingAt } from "./car-data.js";
import { TICK_RATE } from "./sim.js";

// vehicle_update in physics/src/vehicle.c moves one percent of the total
// hydraulic torque per setup detent. Both values are per wheel, in N·m.
// On a circuit with the car bit the split is the kernel's brake migration
// map instead, which moves with speed, wing, balance and wetness: there the
// kernel says what a front brake gives at full pressure (Sim.brakeFront),
// and every pedal below is worked out for that torque.
const FRONT = 2250, REAR = 1630;
const mapped = front => Number.isFinite(front) && front > 0;
// vehicle.c uses a progressive hydraulic curve. Compliance below half
// travel leaves the value and slope at the join unchanged.
const COMPLIANCE = .086;
export function brakeTarget(b) {
  const light = Math.max(0, 1 - 2 * b);
  return b * (.68 + .32 * b - COMPLIANCE * light * light);
}

export function brakePedalForTorque(ratio) {
  const r = Math.max(0, Math.min(1, ratio));
  if (r === 0 || r === 1) return r;
  let b = (-.68 + Math.sqrt(.68 * .68 + 4 * .32 * r)) / (2 * .32);
  if (b >= .5) return b;
  // The original quadratic is a close lower bound. Three Newton steps
  // invert the light-pedal cubic well below one quantised input step.
  for (let k = 0; k < 3; k++) {
    const slope = .68 + .64 * b - COMPLIANCE * (1 - 2 * b) * (1 - 6 * b);
    b -= (brakeTarget(b) - r) / slope;
  }
  return b;
}

export function brakeReference(speed, wet, bias = 0, source = null, front = source?.brakeFront?.()) {
  const right = source?.tireLoad?.(0), left = source?.tireLoad?.(1);
  // The kernel's figure already holds the balance.
  const torque = mapped(front) ? front : FRONT + .01 * (FRONT + REAR) * bias;
  if (!Number.isFinite(right) || !Number.isFinite(left) || right < 0 || left < 0 || right + left <= 10) {
    // Older recordings and the queued online controls have no current axle
    // measurement. Keep the stock speed table exact for the stock setup.
    const stock = brakePedalAt(speed, wet);
    if (!bias && !mapped(front)) return stock;
    const stockTorque = brakeTarget(stock);
    return brakePedalForTorque(stockTorque * FRONT / torque);
  }

  // Average across the axle. Deliberately leave the inside tyre to the driver
  // in a turn. Load sensitivity and wet speed loss follow vehicle.c and road.c.
  // 1.30 and .73 are calibrated margins for the stock medium on the test oval.
  // On a circuit with the tyre of track version 3 (feature bit 3,
  // physics/src/tyre2.c) the tyre holds 1.33 times as much on a dry road and
  // as before on a soaked one, with the steeper load law of vehicle.c
  // (TYRE2_K_LOAD, TYRE2_LOAD_LO). Between dry and soaked the level fades in
  // a straight line with the wetness of the session, as in tyre2.c, and the
  // water takes its share of the grip in proportion (road.c): a damp road
  // is not a soaked one. `source.wetness` is that share (Sim keeps it).
  const load = .5 * (right + left);
  const tyre3 = ((source?.features?.() ?? 0) & 8) !== 0;
  const sensitivity = tyre3 ? Math.max(.60, 1 - .183 * (load / 3500 - 1)) : Math.max(.70, 1 - .138 * (load / 3500 - 1));
  const soaked = .73 - .12 * Math.min(1, speed * speed / (55 * 55));
  const share = Number.isFinite(source?.wetness) ? Math.max(0, Math.min(1, source.wetness)) : wet ? 1 : 0;
  const surface = tyre3 ? (1 + .33 * (1 - share)) * (1 - share * (1 - soaked)) : wet ? soaked : 1;
  return brakePedalForTorque(CAR.wheelRadius * 1.30 * sensitivity * surface * load / torque);
}

// One command holds its pressure for all ten ticks. Count the local command
// deadlines, including coast and gas, so a late frame collecting several at
// once sees the right lead for each. No peer timing or tyre feedback.
const GROUP = TICK_RATE / 40;
export class QueuedKeyBrake {
  held = 0;

  // `front`: Sim.brakeFront() on a circuit with the car bit. The fits below
  // are pressures for a front brake of 2,250 N·m; the same torque at the
  // tyre needs more or less pedal there.
  limit(dt, state, pressed, front = 0) {
    const scale = mapped(front) ? FRONT / front : 1;
    const pedal = p => scale === 1 ? p : brakePedalForTorque(brakeTarget(p) * scale);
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

    if (!this.held) {
      this.medium = lead < 8 * GROUP;
      this.entrySpeed = state.speed;
      this.waiting = this.medium;
      this.armed = lead >= 6 * GROUP && state.speed >= (this.medium ? 200 / 3.6 : 50);
    }
    this.held += GROUP;
    if (!this.armed) return 1;

    // With six or seven commands queued, older throttle commands can
    // still be accelerating the car. Cancel for this press if that happens
    // or the queue drains before the first projected command.
    if (this.waiting) {
      if (lead < 6 * GROUP || state.speed > this.entrySpeed) {
        this.armed = false;
        return 1;
      }
      // Keep the initial half second at regular pressure. The dry coast-in
      // tests put the start of the taper at or below 52 m/s.
      if (this.held <= TICK_RATE / 2 || state.speed > 52) return 1;
      this.waiting = false;
    }
    if (this.held < 4 * GROUP) return 1;

    // A later drain returns to the table at the predicted command start.
    // With no lead this equals the regular pedal.
    if (this.medium && lead < 6 * GROUP) {
      const start = Math.max(0, state.speed - lead / TICK_RATE * brakingAt(state.speed));
      return .98 * pedal(brakePedalAt(start));
    }

    // Project to the end of this hold. At the start of braking, some older
    // queued commands are still gas or coast. Never count them as braking.
    const seconds = Math.min(this.held, lead + GROUP) / TICK_RATE;
    const mid = state.speed - .5 * seconds * brakingAt(state.speed);
    const speed = Math.max(0, state.speed - seconds * brakingAt(mid));
    // Dry medium pressure fit, with the same 2% margin as the digital brake.
    // Downforce falls with speed squared. Ease the last 11 percentage points
    // below 15 m/s to leave room for an unloaded tyre on uneven asphalt.
    const base = .34 + .11 * Math.min(1, speed / 15);
    return .98 * brakePedalForTorque((base + .000225 * speed * speed) * scale);
  }
}
