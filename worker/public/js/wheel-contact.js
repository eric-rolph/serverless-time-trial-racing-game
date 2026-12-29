// Read-only observer of the 400 Hz contact model. The kernel damage begins
// at spin = 0, and its radius change follows the positive half of cos^6.
// It doesn't track a separate angle for each lockup. Keep the scuff there,
// until the tire is changed. Wheel slots are FR, FL, RR, RL.
const TAU = 2 * Math.PI;
const HZ = 400;

// Negative travel slip while braking. Only the final level means the
// tread has almost stopped. Caller checks load, speed and brake demand.
export function brakingSlipLevel(slip, wet, load) {
  // A barely loaded inside wheel gets the pressure warning. Older
  // recordings without forces fall back to their measured contact.
  if (slip <= -.99 && (!Number.isFinite(load) || load > 250)) return 3;
  if (slip <= (wet ? -.35 : -.45)) return 2;
  return slip <= (wet ? -.11 : -.16) ? 1 : 0;
}
const HISTORY = 8;
const FLATS = ["flatFL", "flatFR", "flatRL", "flatRR"];
const STRIKES = ["strikeFL", "strikeFR", "strikeRL", "strikeRR"];

// The kernel exports (tread speed - road speed) / |road speed|. For
// feedback a negative value means braking even while rolling backwards.
// Approximate the patch below each hub with the nominal .33 m radius.
// Include angular velocity and steering: in a spin the two sides can
// travel in opposite directions, regardless of the selected gear.
export function rollingBackwards(state, wheel) {
  const q = state?.quat, v = state?.linVel;
  if (!q || !v) return false;
  const x = q[0], y = q[1], z = q[2], w = q[3];
  let vx = v[0], vy = v[1], vz = v[2];
  const a = state.angVel, p = state.pos, hub = wheel?.pos;
  if (a && p && hub) {
    const rx = hub[0] - p[0] - .33 * 2 * (x*y - w*z);
    const ry = hub[1] - p[1] - .33 * (1 - 2*(x*x + z*z));
    const rz = hub[2] - p[2] - .33 * 2 * (y*z + w*x);
    vx += a[1]*rz - a[2]*ry;
    vy += a[2]*rx - a[0]*rz;
    vz += a[0]*ry - a[1]*rx;
  }
  const along = vx * 2*(x*z + w*y) + vy * 2*(y*z - w*x) + vz * (1 - 2*(x*x + y*y));
  const steer = wheel?.steer;
  if (!steer) return along < 0;
  const across = vx * (1 - 2*(y*y + z*z)) + vy * 2*(x*y + w*z) + vz * 2*(x*z - w*y);
  return along * Math.cos(steer) + across * Math.sin(steer) < 0;
}

export function travelSlip(state, wheel) {
  const raw = wheel?.slipRatio;
  if (!Number.isFinite(raw) || !raw) return 0;
  return (wheel.backwards ?? rollingBackwards(state, wheel)) ? -raw : raw;
}

// A measured zero beats residual spring compression. Older recordings
// with no load measurement can still use the suspension for brake cues.
export function roadContact(wheel, i, load, flags = 0) {
  if ((flags & (1 << (10 + i))) || wheel?.detached || wheel?.contact === false) return false;
  return Number.isFinite(load) ? load > 0 : wheel?.load !== 0;
}

export function brakeContact(wheel, i, load, flags) {
  return roadContact(wheel, i, load, flags) &&
    (Number.isFinite(load) || Number.isFinite(wheel?.load) || wheel?.compression > .008);
}

// Unit peak at contact, no DC steering bias over a complete revolution.
// 5/32 is the full-revolution mean of max(0, cos(angle))^6.
export function contactPulse(angle) {
  const c = Math.max(0, Math.cos(angle)), c2 = c * c;
  return (c2 * c2 * c2 - 5 / 32) * (32 / 27);
}

export class WheelContact {
  constructor() {
    this.flat = new Float32Array(4); // material wear persists even at rest
    this.spin = new Float32Array(4);
    this.roll = new Float32Array(4);
    this.activeFlat = new Float32Array(4);
    this.turns = new Uint32Array(4);
    this.strikes = new Float64Array(4 * HISTORY);
    this.reset();
  }

  reset() {
    this.tick = -1;
    this.flat.fill(0);
    this.spin.fill(0);
    this.roll.fill(0);
    this.activeFlat.fill(0);
    this.turns.fill(0);
  }

  sample(state, sim, damage) {
    const tick = state.tick;
    const continuous = this.tick >= 0 && tick === this.tick + 1;
    if (!continuous) this.turns.fill(0);
    this.tick = tick;
    let flags;
    for (let i = 0; i < 4; i++) {
      const f = sim.tireFlat?.(i);
      const flat = this.flat[i] = f > 0 && Number.isFinite(f) ? Math.min(1, f) : 0;
      const old = this.spin[i];
      const angle = this.spin[i] = state.wheels[i]?.spin;
      const last = this.roll[i];
      this.roll[i] = this.activeFlat[i] = 0;
      if (!continuous || !(state.speed > 1.5) || !(flat > .01 || damage?.[i] > .01)
          || !Number.isFinite(old) || !Number.isFinite(angle)) continue;
      flags ??= sim.partFlags?.() ?? 0;
      if (flags & (1 << (10 + i))) continue;
      const load = sim.tireLoad?.(i);
      if (!(load > 0) || !Number.isFinite(load)) continue;
      let delta = angle - old;
      if (delta > Math.PI) delta -= TAU;
      if (delta < -Math.PI) delta += TAU;
      const speed = Math.abs(delta) * HZ;
      if (!(speed > 1.5 && speed < 500)) continue;
      // Don't introduce a second impact when a stationary patch leaves
      // the ground or when a wheel lands. Drop contact immediately.
      const rolling = Math.min(last + .1, Math.min(1, (speed - 1.5) / 10) * Math.min(1, load / 400));
      this.roll[i] = rolling;
      this.activeFlat[i] = flat * rolling;
      // Crossing the actual patch in either direction, never the +/- pi seam.
      if (last > 0 && flat > .01 && ((delta > 0 && old < 0 && angle >= 0) ||
                         (delta < 0 && old > 0 && angle <= 0))) {
        const n = this.turns[i]++;
        this.strikes[i * HISTORY + n % HISTORY] = tick - angle / delta;
      }
    }
  }
}

// Web Audio can consume several revolutions between display frames. Transmit
// actual crossings instead of sampling a sine at frame rate. A bounded lead
// preserves their spacing, and stopped physics cannot generate new hits.
export class ContactAudio {
  constructor() {
    this.sent = new Uint32Array(4);
    this.level = new Float32Array(4).fill(-1);
    this.index = new Int8Array(4).fill(-1);
    this.tick = -1;
    this.source = null;
  }

  update(params, source, order, now) {
    const tick = source?.tick ?? -1;
    const reset = source !== this.source || params !== this.params || tick < this.tick || tick - this.tick > HZ / 10;
    this.params = params;
    this.source = source;
    this.tick = tick;
    for (let c = 0; c < 4; c++) {
      const i = order?.[c] ?? c;
      const strength = source?.activeFlat[i] ?? 0;
      const end = source?.turns[i] ?? 0;
      const clear = reset || this.index[c] !== i || this.sent[c] > end;
      if (!clear && strength === this.level[c] && end === this.sent[c]) continue;
      const level = params.get(FLATS[c]), strike = params.get(STRIKES[c]);
      if (!level || !strike) continue;
      const first = Math.max(this.sent[c], end - HISTORY);
      this.index[c] = i;
      this.sent[c] = end;
      this.level[c] = strength;
      if (clear || !(strength > .01)) {
        strike.cancelScheduledValues?.(now);
        // Zero means rebase without playing a hit (seek, remap or service).
        strike.setValueAtTime(0, now);
      }
      level.setValueAtTime(strength, now);
      if (clear || !(strength > .01)) continue;
      for (let n = first; n < end; n++) {
        const age = (tick - source.strikes[i * HISTORY + n % HISTORY]) / HZ;
        if (age < 0 || age > .075) continue;
        strike.setValueAtTime(1 + n % 65535, now + Math.max(0, .025 - age));
      }
    }
  }
}
