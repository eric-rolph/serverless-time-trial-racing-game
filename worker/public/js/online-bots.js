// The two additional drivers only send steering, pedals and gear requests to
// their own WASM cars. They never place a car on a path or transmit a packet.
import { CAR } from "./car-data.js";
import { speedPlan } from "./guide-lap.js";
import { FLAG } from "./sim.js";

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
export const BOT_LANE = 1.16; // metres either side of centre on the grid

// Project each car onto its own section of road, including through a bend.
function offset(track, state, i) {
  const p = track.center[i], t = track.tangent[i];
  return (state.pos[0] - p[0]) * t[2] - (state.pos[2] - p[2]) * t[0];
}

export class OnlineBot {
  constructor(track, seat) {
    this.track = track;
    this.seat = seat;
    // Same corner and braking model as the driving guide. Quantize the plan
    // once, so no tiny floating point residual accumulates in the driver.
    this.plan = speedPlan(track, seat === 2 ? 6.7 : 6.25, 6.5).map(v => Math.round(v * 100) / 100);
    this.lane = Math.round(BOT_LANE * 100) * (seat === 2 ? -1 : 1); // centimetres
    this.cooldown = 0;
    this.steer = this.throttle = this.flags = 0;
    this.brake = 65535;
  }

  // Called from the same previous-tick positions for both drivers at 40 Hz.
  decide(world) {
    const seat = this.seat, s = world.states[seat], sim = world.sims[seat];
    if (s.tick < (seat === 2 ? 80 : 210)) return;
    const track = this.track, n = track.S;
    const station = Math.round(s.lapProgress * n) % n;
    const ahead = (station + Math.max(4, Math.round(2 + .18 * s.speed))) % n;
    const margin = Math.min(track.width[station], track.width[ahead]) / 2 - 1.45;
    const mySide = offset(track, s, station);
    let left = -margin, right = margin, targetSpeed = this.plan[(station + 3) % n];

    // Stay alongside another driver without squeezing them. When closing on
    // a slower car, move into open space or lift if both lanes are occupied.
    for (let j = 0; j < world.states.length; ++j) {
      if (j === seat || world.out[j]) continue;
      const other = world.states[j];
      let gap = (other.lapProgress - s.lapProgress) * n;
      if (gap > n / 2) gap -= n;
      if (gap < -n / 2) gap += n;
      gap *= 2.5; // TRK1 samples are about 2.5 m apart
      const closing = s.speed - other.speed;
      if (gap < -6 || gap > clamp(7 + closing * 1.4, 8, 45)) continue;
      const side = offset(track, other, Math.round(other.lapProgress * n) % n);
      const roomLeft = side - 2.25, roomRight = side + 2.25;
      const preferLeft = mySide < side || (mySide === side && seat < j);
      if (roomLeft >= left && (preferLeft || roomRight > right)) right = Math.min(right, roomLeft);
      else if (roomRight <= right) left = Math.max(left, roomRight);
      else if (gap > 0) targetSpeed = Math.min(targetSpeed, Math.max(0, other.speed + (gap - 8) * .6));
      if (gap > 0 && Math.abs(side - mySide) < 2.1) {
        targetSpeed = Math.min(targetSpeed, other.speed + Math.sqrt(16 * Math.max(0, gap - 6)));
      }
    }

    const lane = Math.round(100 * clamp(0, left, right));
    this.lane += clamp(lane - this.lane, -7, 7);
    const p = track.center[ahead], t = track.tangent[ahead], [x, y, z, w] = s.quat;
    const dx = p[0] + t[2] * this.lane / 100 - s.pos[0], dz = p[2] - t[0] * this.lane / 100 - s.pos[2];
    const side = dx * (1 - 2 * (y*y + z*z)) + dz * 2 * (x*z - y*w);
    const forward = dx * 2 * (x*z + y*w) + dz * (1 - 2 * (x*x + y*y));
    // Rational atan approximation over steering lock. Avoid engine-dependent
    // trig in shared controls and retain only integers between decisions.
    const slope = clamp(side / Math.max(1, forward), -.58, .58);
    const aim = clamp(slope / (1 + .28 * slope * slope) / (Math.PI / 6), -1, 1);
    this.steer += clamp(Math.round(aim * 32767) - this.steer, -2294, 2294);
    const error = targetSpeed - s.speed;
    this.throttle += Math.round((clamp(.13 + error * .27, 0, .88) * 65535 - this.throttle) * .34);
    this.brake += Math.round((clamp(-.22 * error, 0, .58) * 65535 - this.brake) * .43);
    this.flags = 0;
    if (this.cooldown > 0) --this.cooldown;
    if (!this.cooldown) {
      if (sim.rpm() > CAR.shiftUpRpm && sim.gear() < CAR.gears.length) this.flags = FLAG.SHIFT_UP;
      else if (sim.rpm() < CAR.shiftDownRpm && sim.gear() > 1) this.flags = FLAG.SHIFT_DOWN;
      if (this.flags) this.cooldown = 15;
    }
  }

  stamp() {
    return [this.lane, this.cooldown, this.steer, this.throttle, this.brake, this.flags].map(v => v.toString(36)).join(".");
  }
}
