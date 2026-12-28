// Drawing only. Live rivals and incident review use the same four corners
// in the kernel's FR, FL, RR, RL order. Angles are radians.
import { CAR } from "./car-data.js";
import { heldRim } from "./onboard-motion.js";
import { TICK_RATE } from "./sim.js";
import { brakeContact, roadContact, rollingBackwards, travelSlip } from "./wheel-contact.js";

const TAU = Math.PI * 2, STATIC_LOAD = CAR.weightN / 4;
const mix = (a, b, t) => a + (b - a) * t;
const turns = d => d < -Math.PI ? 1 : d > Math.PI ? -1 : 0;

export function carMotion() {
  return {
    wheels: Array.from({ length: 4 }, () => ({ pos: [0,0,0] })),
    wheelSteer: new Float32Array(4), cameraMode: "chase", wetness: 0,
  };
}

// Match the telemetry lamp. A slowly rolling or airborne wheel
// must not trigger a lockup sound just because its slip ratio is large.
export function brakingLock(state, brake, sim) {
  if (!(brake > 0 && state.speed * 3.6 >= 10)) return 0;
  let level = 0;
  const limit = sim?.wet || state.wet || state.wetness > .35 ? -.35 : -.45;
  const flags = sim?.partFlags?.() ?? 0;
  for (let i = 0; i < state.wheels.length; ++i) {
    const w = state.wheels[i];
    if (!brakeContact(w, i, sim?.tireLoad?.(i), flags)) continue;
    const sr = travelSlip(state, w);
    if (sr <= limit) level = Math.max(level, -sr);
  }
  return Math.min(level, 1);
}

export function driverPose(m, steer, throttle, brake, drs, speed, rpm, gear, seconds) {
  m.steer = steer / 32767;
  m.rimAngle = heldRim(m.steer) * Math.PI / 180;
  m.steerAngle = (m.wheelSteer[0] + m.wheelSteer[1]) / 2;
  m.throttle = throttle / 65535;
  m.brake = brake / 65535;
  m.wingPosition = drs;
  m.drs = drs > .5;
  m.speed = speed;
  m.speedKmh = speed * 3.6;
  m.lockup = brakingLock(m, m.brake);
  m.rpm = rpm;
  m.gear = gear;
  m.timeSec = seconds;
}

function load(sim, state, i, flags) {
  const measured = state.tick ? sim.tireLoad?.(i) : undefined;
  if (!roadContact(state.wheels[i], i, measured, flags)) return 0;
  if (state.tick && !Number.isFinite(measured) && state.wheels[i].compression <= .008) return 0;
  return (measured ?? STATIC_LOAD) / STATIC_LOAD;
}

// Neighbouring live poses are one 400 Hz step apart. Never infer the
// rotation of a locked wheel from road speed or another wheel.
export function liveMotion(m, prev, state, sim, input, t) {
  const flags = sim.partFlags?.() ?? 0;
  m.wet = !!sim.wet;
  for (let i = 0; i < 4; ++i) {
    const b = state.wheels[i], a = prev.wheels[i] ?? b, w = m.wheels[i];
    if (!b?.pos) continue;
    for (let k = 0; k < 3; ++k) w.pos[k] = mix(a.pos[k], b.pos[k], t);
    m.wheelSteer[i] = w.steer = mix(a.steer, b.steer, t);
    w.spin = mix(a.spin, b.spin + turns(b.spin - a.spin) * TAU, t);
    w.compression = mix(a.compression, b.compression, t);
    w.slipAngle = b.slipAngle;
    w.slipRatio = b.slipRatio;
    w.backwards = rollingBackwards(state, b);
    w.load = load(sim, state, i, flags);
    w.temp = sim.tireTemp?.(i) ?? 80;
  }
  driverPose(m, input?.steer ?? 0, input?.throttle ?? 0, input?.brake ?? 0,
    sim.drsOpen(), state.speed, sim.rpm(), sim.gear(), mix(prev.tick, state.tick, t) / TICK_RATE);
  m.ersSoc = sim.energy?.() ?? 0;
  return m;
}

export function drawRival(mesh, m, details = true) {
  mesh.userData.setWheelPose?.(m.steerAngle, 0, 0, 0, m.speed, 1, m.wheels);
  if (details) mesh.userData.updateTelemetry?.(m);
}

// Shared by the verified online reconstruction and the in-memory local race.
// One slot per body sample. The four independent revolution counts are updated
// on physics ticks, including when no frame is drawn.
const CORNER = 11, STRIDE = 2 + 4 * CORNER;
// Preserve the raw wheel ratios. One byte per pose keeps the four travel
// directions, body direction (if known) and wetness without storing velocities.
const REVERSE = 16, FORWARD = 32, WET = 64;
export class WheelFrames {
  constructor(cars, capacity) {
    this.cars = Array.from({ length: cars }, carMotion);
    this.frames = new Float32Array(cars * capacity * STRIDE);
    this.travel = new Uint8Array(cars * capacity);
    this.last = new Float32Array(cars * 4);
    this.revs = new Int32Array(cars * 4);
  }
  resetTurns() {
    this.last.fill(0);
    this.revs.fill(0);
  }
  stepCar(i, wheels) {
    for (let j = 0; j < 4; ++j) {
      const k = 4 * i + j, spin = wheels[j].spin;
      this.revs[k] += turns(spin - this.last[k]);
      this.last[k] = spin;
    }
  }
  captureCar(slot, i, state, sim) {
    const data = this.frames;
    const pose = slot * this.cars.length + i, flags = sim.partFlags?.() ?? 0;
    let travel = sim.wet ? WET : 0;
    if (state.quat && state.linVel) travel |= rollingBackwards(state) ? REVERSE : FORWARD;
    let o = pose * STRIDE;
    data[o++] = sim.drsOpen();
    data[o++] = sim.energy?.() ?? 0;
    for (let j = 0; j < 4; ++j) {
      const w = state.wheels[j];
      if (rollingBackwards(state, w)) travel |= 1 << j;
      data[o++] = w.pos[0];
      data[o++] = w.pos[1];
      data[o++] = w.pos[2];
      data[o++] = w.steer;
      data[o++] = w.spin;
      data[o++] = this.revs[i * 4 + j];
      data[o++] = w.compression;
      data[o++] = w.slipAngle;
      data[o++] = w.slipRatio;
      data[o++] = load(sim, state, j, flags);
      data[o++] = sim.tireTemp?.(j) ?? 80;
    }
    this.travel[pose] = travel;
  }
  sampleCar(i, from, to, t) {
    const data = this.frames, n = this.cars.length, m = this.cars[i];
    const a = (from * n + i) * STRIDE, b = (to * n + i) * STRIDE;
    const travel = this.travel[(t < .5 ? from : to) * n + i];
    m.wet = !!(travel & WET);
    m.backwards = travel & (REVERSE | FORWARD) ? !!(travel & REVERSE) : undefined;
    for (let j = 0; j < 4; ++j) {
      const w = m.wheels[j], u = a + 2 + j * CORNER, v = b + 2 + j * CORNER;
      for (let k = 0; k < 3; ++k) w.pos[k] = mix(data[u+k], data[v+k], t);
      m.wheelSteer[j] = w.steer = mix(data[u+3], data[v+3], t);
      const extra = data[v+5] - data[u+5];
      w.spin = mix(data[u+4], data[v+4] + TAU * extra, t);
      w.compression = mix(data[u+6], data[v+6], t);
      w.slipAngle = mix(data[u+7], data[v+7], t);
      w.slipRatio = mix(data[u+8], data[v+8], t);
      w.backwards = !!(travel & (1 << j));
      w.contact = data[(t < .5 ? u : v) + 9] > 0;
      w.load = mix(data[u+9], data[v+9], t);
      w.temp = mix(data[u+10], data[v+10], t);
    }
    m.ersSoc = mix(data[a+1], data[b+1], t);
    m.wingPosition = mix(data[a], data[b], t);
    return m;
  }
  copyFrames(source, first, end, offset) {
    const n = this.cars.length, width = n * STRIDE;
    this.travel.set(source.travel.subarray(first * n, end * n), offset * n);
    this.frames.set(source.frames.subarray(first * width, end * width), offset * width);
  }
}

// Rebuilt from verified controls. The exported file stays unchanged.
// Including controls, below 2.9 MiB for four cars.
export class ReviewMotion extends WheelFrames {
  constructor(cars, capacity, ticks, group) {
    super(cars, capacity);
    this.ticks = ticks;
    this.group = group;
    this.commands = new Int32Array((1 + Math.ceil(ticks / group)) * cars * 3);
  }
  step(states) {
    for (let i = 0; i < states.length; ++i) this.stepCar(i, states[i].wheels);
  }
  // Each driver (including AI) chooses controls every 25 ms. Keep those
  // boundaries independent of rendering samples, even on a long recording.
  recordControls(tick, inputs) {
    let o = Math.ceil(tick / this.group) * this.cars.length * 3;
    for (const q of inputs) {
      this.commands[o++] = q.steer;
      this.commands[o++] = q.throttle;
      this.commands[o++] = q.brake;
    }
  }
  commandAt(tick, seat) {
    const group = Math.ceil(tick / this.group);
    const start = (group * this.cars.length + seat) * 3;
    return { steer: this.commands[start], throttle: this.commands[start + 1], brake: this.commands[start + 2] };
  }
  capture(slot, world) {
    for (let i = 0; i < this.cars.length; ++i) this.captureCar(slot, i, world.states[i], world.sims[i]);
  }
  sample({ from, to, alpha: t }, poses, count, seconds, applied, steering) {
    const n = this.cars.length;
    const tick = Math.min(this.ticks, Math.max(0, Math.round(seconds * TICK_RATE))) || 0;
    const group = Math.ceil(tick / this.group), commands = this.commands;
    for (let i = 0; i < count; ++i) {
      const m = this.sampleCar(i, from, to, t), p = poses[i];
      const q = (group * n + i) * 3, pedal = (tick - 1) * 4 + 2 * i;
      const assisted = applied && i < 2 && tick > 0;
      const steer = assisted && steering ? steering[(tick - 1) * 2 + i] : commands[q];
      driverPose(m, steer, assisted ? applied[pedal] : commands[q+1],
        assisted ? applied[pedal+1] : commands[q+2], m.wingPosition,
        p.speed, p.rpm, p.gear, Math.min(seconds, this.ticks / TICK_RATE));
    }
  }
}
