// Shared clock, isolated cars. Only this process runs the physics or awards a result.
import { CAR, brakePedalAt, steeringAt } from "../../worker/public/js/car-data.js";
import { FLAG, STATUS, DT_MS, TICK_RATE } from "../../worker/public/js/sim.js";

const MAX_TICKS = 180 * TICK_RATE;
const BRAKE = [0, 0, 1, 0];
const NEUTRAL = [0, 0, 0, 0];
const READY = 1, RETIRE = 2;
const seats = [0, 1];

function settle(car) {
  car.sim.reset();
  car.ready = false;
  car.reason = "";
  car.input = NEUTRAL;
  car.nextShift = 0;
  car.steer = 0;
  car.gas = 0;
  car.brake = 0;
}

function drive(car, tick, stale) {
  const { sim } = car;
  // Raw axes, not a requested gear, engine state or tyre force. Identical
  // keyboard steering ramp and pedal assist for both drivers at 400 Hz.
  const [steer, gas, brake, boost] = stale ? BRAKE : car.input;
  const { speed, wheels } = sim.state();
  car.steer += Math.max(-.013, Math.min(.013, steer - car.steer));
  const lock = car.steer * steeringAt(speed);
  const spin = Math.max(wheels[2].slipRatio, wheels[3].slipRatio);
  const locking = Math.min(wheels[0].slipRatio, wheels[1].slipRatio) < -.13;
  car.gas += ((brake ? 0 : Math.min(gas, spin > .11 ? .38 : 1)) - car.gas) * .055;
  car.brake += (brake * brakePedalAt(speed) * (locking ? .45 : .96) - car.brake) * .065;
  let flags = !brake && gas > .8 && Math.abs(lock) * speed < 4 ? FLAG.DRS : 0;
  if (boost && !brake && gas && spin < .12) flags |= FLAG.BOOST;
  if (tick >= car.nextShift) {
    if (sim.gear() < CAR.gears.length && sim.rpm() >= CAR.shiftUpRpm && spin < .16) flags |= FLAG.SHIFT_UP;
    if (sim.gear() > 1 && sim.rpm() <= CAR.shiftDownRpm) flags |= FLAG.SHIFT_DOWN;
    if (flags & (FLAG.SHIFT_UP | FLAG.SHIFT_DOWN)) car.nextShift = tick + 150;
  }
  return sim.step(Math.round(lock * 32767), Math.round(car.gas * 65535), Math.round(car.brake * 65535), flags);
}

export class Duel {
  constructor(sims) {
    this.cars = sims.map(sim => ({ sim, seq: 0, seen: -Infinity }));
    this.cars.forEach(settle);
    this.round = 1;
    this.phase = "grid";
    this.tick = 0;
    this.winners = [];
  }

  // The wire format has no client time, car state, pose, setup, checkpoints
  // or result. A missed packet cannot be replayed into a later round.
  input(seat, packet, now) {
    if (!Array.isArray(packet) || packet.length !== 7) return 400;
    const [round, seq, action, steer, gas, brake, boost] = packet;
    if (!Number.isSafeInteger(round) || !Number.isSafeInteger(seq) || ![0, READY, RETIRE].includes(action)
        || ![-1, 0, 1].includes(steer) || ![gas, brake, boost].every(x => x === 0 || x === 1)) return 400;
    // Advance BEFORE applying the input. A late packet can't steer the past.
    this.advance(now);
    const car = this.cars[seat];
    if (round !== this.round || seq !== car.seq + 1) return 409;
    car.seq = seq;
    car.seen = now;
    car.input = [steer, gas, brake, boost];
    if (action === READY && (this.phase === "grid" || this.phase === "done")) {
      car.ready = true;
      if (this.cars.every(c => c.ready)) {
        this.cars.forEach(settle);
        this.round++;
        this.winners = [];
        this.tick = 0;
        this.start = now + 3000;
        this.phase = "lights";
      }
    }
    if (action === RETIRE && this.phase === "live" && !car.reason) {
      car.reason = "Retired";
      if (this.cars.every(c => c.reason)) this.phase = "done";
    }
    return 200;
  }

  advance(now) {
    for (const c of this.cars) if (now - c.seen > 1500) c.ready = false;
    if (this.phase === "lights") {
      if (this.cars.some(c => now - c.seen > 1500)) {
        this.phase = "grid";
        return;
      }
      if (now < this.start) return;
      this.phase = "live";
    }
    if (this.phase !== "live") return;
    const due = Math.floor((now - this.start) / DT_MS);
    if (due - this.tick > TICK_RATE) {
      // Never spin through unbounded catch-up or declare a false winner
      // after the host sleeps. Require both drivers to start a new race.
      this.cars.forEach(c => { c.reason = "Host paused"; });
      this.phase = "done";
      return;
    }
    while (this.tick < due && this.phase === "live") {
      const time = this.start + ++this.tick * DT_MS;
      // Complete BOTH steps before resolving a finish, including a dead heat.
      for (const i of seats) {
        const car = this.cars[i];
        if (car.reason) continue;
        if (time - car.seen > 5000) {
          car.reason = "Disconnected";
          continue;
        }
        const bits = drive(car, this.tick, time - car.seen > 250);
        if (bits & STATUS.ERROR) car.reason = "Sim error";
        else if (bits & (STATUS.LAP_INVALID | STATUS.LIMITS)) car.reason = "Track limits";
        else if (bits & STATUS.LAP_COMPLETE) {
          if (car.sim.lapTimeTicks() === this.tick) this.winners.push(i);
          else car.reason = "Invalid time";
        } else if (this.tick === MAX_TICKS) car.reason = "Time limit";
      }
      if (this.winners.length || this.cars.every(c => c.reason)) this.phase = "done";
    }
  }

  frame(seat, now) {
    return {
      seat, round: this.round, next: this.cars[seat].seq + 1, phase: this.phase, winners: this.winners,
      ms: this.phase === "lights" ? now - this.start : this.tick * DT_MS,
      cars: this.cars.map(({ sim, reason, ready, seen }) => {
        const { pos, quat: [x, y, z, w], speed, lapProgress } = sim.state();
        return {
          online: now - seen < 1500, ready, reason, x: pos[0], z: pos[2], progress: lapProgress,
          yaw: Math.atan2(2 * (x*z + w*y), 1 - 2 * (x*x + y*y)),
          kmh: Math.round(speed * 3.6), gear: sim.gear(), charge: Math.round(sim.energy() * 100),
        };
      }),
    };
  }
}
