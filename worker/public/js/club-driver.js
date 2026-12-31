// Revision one recordings replay the original driver in online-bots.js.
// The Ready stamp and new four-car tapes both bind the active revision.
import { OnlineBot } from "./online-bots.js";
import { autoDeploy, FEATURE_CAR2 } from "./guide-lap.js";
import { CAR, brakePedalAt } from "./car-data.js";
import { FLAG } from "./sim.js";
import { circuitGuide } from "./track.js";

export const CLUB_REVISION = 2;
const guides = new WeakMap();
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

// Interpolate along the centreline, including across the timing line.
// TRK1 stations are not necessarily equally spaced.
function distanceAt(route, progress) {
  const n = route.length - 1;
  const x = clamp(progress, 0, 1) * n, i = Math.min(n - 1, Math.floor(x));
  return route[i] + (x - i) * (route[i+1] - route[i]);
}

function sideAt(track, state, station) {
  const p = track.center[station], t = track.tangent[station];
  return (state.pos[0] - p[0]) * t[2] - (state.pos[2] - p[2]) * t[0];
}

export class ClubDriver extends OnlineBot {
  constructor(track, seat) {
    super(track, seat);
    if (!guides.has(track)) {
      const guide = circuitGuide(track);
      // Keep integer centimetres between decisions. Both cars use a shared,
      // immutable plan, even though their speed envelopes differ.
      guides.set(track, {
        line: Int16Array.from(guide.lineOff, metres => Math.round(32 * metres)),
        road: Uint32Array.from(guide.distance, metres => Math.round(100 * metres)),
      });
    }
    this.route = guides.get(track);
    this.deploy = {};
    this.traffic = Array.from({ length: 3 }, () => ({}));
  }

  decide(world) {
    const { seat, track } = this, { road, line } = this.route;
    const s = world.states[seat], sim = world.sims[seat], n = track.S;
    if (s.tick < (seat === 2 ? 80 : 210)) return;
    const at = Math.round(s.lapProgress * n) % n;
    const ahead = (at + Math.max(4, Math.round(2 + .18 * s.speed))) % n;
    const margin = Math.min(track.width[at], track.width[ahead]) / 2 - 1.45;
    const here = distanceAt(road, s.lapProgress);
    const mySide = sideAt(track, s, at);
    let left = -margin, right = margin, free = true;
    let targetSpeed = this.plan[(at + 3) % n];

    // Reserve space for overlapping cars before planning how to pass a
    // slower one up the road. Ties follow seat order on both computers.
    let count = 0;
    const traffic = this.traffic;
    for (let j = 0; j < world.states.length; ++j) {
      if (j === seat || world.out[j]) continue;
      const other = world.states[j];
      let gap = distanceAt(road, other.lapProgress) - here;
      if (gap > road[n] / 2) gap -= road[n];
      if (gap < -road[n] / 2) gap += road[n];
      gap *= .01;
      const closing = Math.max(0, s.speed - other.speed);
      if (gap < -9 || gap > 14 + closing * 1.6 + closing * closing / 24) continue;
      let k = count++;
      const entry = traffic[k];
      while (k && Math.abs(traffic[k - 1].gap) > Math.abs(gap)) {
        traffic[k] = traffic[k - 1];
        --k;
      }
      entry.gap = gap;
      entry.seat = j;
      traffic[k] = entry;
    }

    // The base plan leaves extra braking and lateral reserve for two
    // cars abreast. Use a little of that grip when the whole road is free.
    if (!count) targetSpeed = Math.min(CAR.topSpeed - 2, targetSpeed * 1.04);
    for (let k = 0; k < count; ++k) {
      const { gap, seat: j } = traffic[k], other = world.states[j];
      const i = Math.round(other.lapProgress * n) % n, t = track.tangent[i];
      const side = sideAt(track, other, i);
      const drift = clamp(.24 * (other.linVel[0] * t[2] - other.linVel[2] * t[0]), -.8, .8);
      // A stationary car needs less room than a moving car turning
      // across our nose. Never cross behind a car which is still alongside.
      // While launching abreast, the faster car must not reserve both lanes.
      const rolling = clamp((Math.min(other.speed, s.speed) - 8) / 4, 0, 1);
      const room = 2.26 + 1.95 * rolling;
      const low = side - room + Math.min(0, drift), high = side + room + Math.max(0, drift);
      const preferLeft = mySide < side || (mySide === side && seat < j);
      const overlap = gap < 6;
      const allowLeft = low >= left && (preferLeft || !overlap);
      const allowRight = high <= right && (!preferLeft || !overlap);
      let blocked = false;
      if (allowLeft && (preferLeft || !allowRight)) right = Math.min(right, low);
      else if (allowRight) left = Math.max(left, high);
      else {
        // Give the maximum space available without abandoning a nearer
        // car's lane. Drop back if we cannot get safely alongside.
        const available = preferLeft ? side - left : right - side;
        blocked = available < 2.22 + .98 * rolling;
        if (available >= 2.22) {
          if (preferLeft) right = left;
          else left = right;
        }
      }
      if (gap <= 0) continue;
      if (blocked || Math.abs(mySide - side) < 2.15 + .9 * rolling) {
        free = false;
        const space = gap - (other.speed < 2 && s.speed > 5 ? 9 : 7);
        const allowance = Math.min(space * .78, Math.sqrt(14 * Math.max(0, space)));
        targetSpeed = Math.min(targetSpeed, Math.max(0, other.speed + allowance));
      }
    }

    // Aim between stationary opponents once the nearest row clears.
    const wanted = s.speed < 14 && count ? 0 : line[ahead];
    const target = Math.round(clamp(wanted, left * 100, right * 100));
    this.lane += clamp(target - this.lane, -12, 12);
    const p = track.center[ahead], t = track.tangent[ahead], [x, y, z, w] = s.quat;
    const dx = p[0] + t[2] * this.lane / 100 - s.pos[0], dz = p[2] - t[0] * this.lane / 100 - s.pos[2];
    const side = dx * (1 - 2 * (y*y + z*z)) + dz * 2 * (x*z - y*w);
    const forward = dx * 2 * (x*z + y*w) + dz * (1 - 2 * (x*x + y*y));
    const slope = clamp(side / Math.max(1, forward), -.58, .58);
    const aim = clamp(slope / (1 + .28 * slope * slope) / (Math.PI / 6), -1, 1);
    this.steer += clamp(Math.round(aim * 32767) - this.steer, -2294, 2294);

    const spin = Math.max(s.wheels[2].slipRatio, s.wheels[3].slipRatio);
    const front = Math.min(s.wheels[0].slipRatio, s.wheels[1].slipRatio);
    const error = targetSpeed - s.speed;
    const gas = clamp(.13 + error * .27, 0, .88);
    let pressure = clamp(-.22 * error, 0, Math.min(.56, brakePedalAt(s.speed)) * .88);
    // The inside wheel may leave the road over a kerb. Slip then reads as
    // zero, but adding brake before it lands can lock it on contact.
    if (pressure && s.speed > 5) {
      const a = sim.tireLoad(0), b = sim.tireLoad(1);
      if (a != null && b != null) pressure *= clamp(3 * Math.min(a, b) / Math.max(1, a + b), .12, 1);
    }
    this.throttle += Math.round((gas * 65535 - this.throttle) * .34);
    if (front < -.13 && s.speed > 5) this.brake = Math.round(this.brake * .25);
    else this.brake += Math.round((pressure * 65535 - this.brake) * .43);
    if (spin > .11 && s.speed > 3) this.throttle = Math.min(this.throttle, Math.round(.38 * 65535));
    if (this.brake === 1) this.brake = 0;
    this.flags = 0;
    if (this.cooldown > 0) --this.cooldown;
    if (!this.cooldown) {
      if (sim.rpm() > CAR.shiftUpRpm && sim.gear() < CAR.gears.length) this.flags = FLAG.SHIFT_UP;
      else if (sim.rpm() < CAR.shiftDownRpm && sim.gear() > 1) this.flags = FLAG.SHIFT_DOWN;
      if (this.flags) this.cooldown = 15;
    }
    if (!free || this.brake || this.throttle < 52428) return;
    const d = this.deploy;
    d.speed = s.speed; d.throttle = this.throttle / 65535; d.brake = 0;
    d.steer = this.steer / 32767; d.energy = sim.energy(); d.slip = spin;
    d.car2 = ((sim.features?.() ?? 0) & FEATURE_CAR2) !== 0;
    this.flags |= autoDeploy(d);
  }
}
