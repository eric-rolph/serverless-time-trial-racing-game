// Drawing only. Live rivals and incident review use the same four corners
// in the kernel's FR, FL, RR, RL order. Angles are radians.
import { CAR } from "./car-data.js";
import { heldRim } from "./onboard-motion.js";
import { TICK_RATE } from "./sim.js";

const TAU = Math.PI * 2, STATIC_LOAD = CAR.weightN / 4;
const mix = (a, b, t) => a + (b - a) * t;
const turns = d => d < -Math.PI ? 1 : d > Math.PI ? -1 : 0;

export function carMotion() {
  return {
    wheels: Array.from({ length: 4 }, () => ({ pos: [0,0,0] })),
    wheelSteer: new Float32Array(4), cameraMode: "chase", wetness: 0,
  };
}

// Match the dry telemetry lamp. A slowly rolling or airborne wheel
// must not trigger a lockup sound just because its slip ratio is large.
export function brakingLock(state, brake) {
  if (!(brake > 0 && state.speed * 3.6 >= 10)) return 0;
  let level = 0;
  for (const w of state.wheels) {
    if (w.compression > .008 && w.slipRatio <= -.45) level = Math.max(level, -w.slipRatio);
  }
  return Math.min(level, 1);
}

function controls(m, steer, throttle, brake, drs, speed, rpm, gear, seconds) {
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

function load(sim, tick, i) {
  return tick ? (sim.tireLoad?.(i) ?? STATIC_LOAD) / STATIC_LOAD : 1;
}

// Neighbouring live poses are one 400 Hz step apart. Never infer the
// rotation of a locked wheel from road speed or another wheel.
export function liveMotion(m, prev, state, sim, input, t) {
  for (let i = 0; i < 4; ++i) {
    const b = state.wheels[i], a = prev.wheels[i] ?? b, w = m.wheels[i];
    if (!b?.pos) continue;
    for (let k = 0; k < 3; ++k) w.pos[k] = mix(a.pos[k], b.pos[k], t);
    m.wheelSteer[i] = w.steer = mix(a.steer, b.steer, t);
    w.spin = mix(a.spin, b.spin + turns(b.spin - a.spin) * TAU, t);
    w.compression = mix(a.compression, b.compression, t);
    w.slipAngle = b.slipAngle;
    w.slipRatio = b.slipRatio;
    w.load = load(sim, state.tick, i);
    w.temp = sim.tireTemp?.(i) ?? 80;
  }
  controls(m, input?.steer ?? 0, input?.throttle ?? 0, input?.brake ?? 0,
    sim.drsOpen(), state.speed, sim.rpm(), sim.gear(), mix(prev.tick, state.tick, t) / TICK_RATE);
  m.ersSoc = sim.energy?.() ?? 0;
  return m;
}

export function drawRival(mesh, m, details = true) {
  mesh.userData.setWheelPose?.(m.steerAngle, 0, 0, 0, m.speed, 1, m.wheels);
  if (details) mesh.userData.updateTelemetry?.(m);
}

// Only the local viewer allocates this cache. Rebuild it from verified
// controls alongside the body frames. The exported file stays unchanged.
// Per car: wing, charge, then each corner's centre, steer, phase, turns, compression,
// slips, load and temperature. Including controls, below 2.86 MiB for four cars.
const CORNER = 11, STRIDE = 2 + 4 * CORNER;
export class ReviewMotion {
  constructor(cars, capacity, ticks, group) {
    this.ticks = ticks;
    this.group = group;
    this.commands = new Int32Array((1 + Math.ceil(ticks / group)) * cars * 3);
    this.cars = Array.from({ length: cars }, carMotion);
    this.frames = new Float32Array(cars * capacity * STRIDE);
    this.last = new Float32Array(cars * 4);
    this.revs = new Int32Array(cars * 4);
  }
  // A fast wheel can complete several turns between body samples. Count
  // crossings at 400 Hz so a seek preserves direction and complete turns.
  step(states) {
    for (let i = 0; i < states.length; ++i) {
      const wheels = states[i].wheels;
      for (let j = 0; j < 4; ++j) {
        const k = 4 * i + j, spin = wheels[j].spin;
        this.revs[k] += turns(spin - this.last[k]);
        this.last[k] = spin;
      }
    }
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
    const data = this.frames;
    let o = slot * this.cars.length * STRIDE;
    for (let i = 0; i < this.cars.length; ++i) {
      const state = world.states[i], sim = world.sims[i];
      data[o++] = sim.drsOpen();
      data[o++] = sim.energy?.() ?? 0;
      for (let j = 0; j < 4; ++j) {
        const w = state.wheels[j];
        data[o++] = w.pos[0];
        data[o++] = w.pos[1];
        data[o++] = w.pos[2];
        data[o++] = w.steer;
        data[o++] = w.spin;
        data[o++] = this.revs[i * 4 + j];
        data[o++] = w.compression;
        data[o++] = w.slipAngle;
        data[o++] = w.slipRatio;
        data[o++] = load(sim, state.tick, j);
        data[o++] = sim.tireTemp?.(j) ?? 80;
      }
    }
  }
  sample({ from, to, alpha: t }, poses, count, seconds, applied, steering) {
    const data = this.frames, n = this.cars.length;
    const tick = Math.min(this.ticks, Math.max(0, Math.round(seconds * TICK_RATE))) || 0;
    const group = Math.ceil(tick / this.group), commands = this.commands;
    for (let i = 0; i < count; ++i) {
      const m = this.cars[i], p = poses[i];
      const a = (from * n + i) * STRIDE, b = (to * n + i) * STRIDE;
      for (let j = 0; j < 4; ++j) {
        const w = m.wheels[j], u = a + 2 + j * CORNER, v = b + 2 + j * CORNER;
        for (let k = 0; k < 3; ++k) w.pos[k] = mix(data[u+k], data[v+k], t);
        m.wheelSteer[j] = w.steer = mix(data[u+3], data[v+3], t);
        const extra = data[v+5] - data[u+5];
        w.spin = mix(data[u+4], data[v+4] + TAU * extra, t);
        w.compression = mix(data[u+6], data[v+6], t);
        w.slipAngle = mix(data[u+7], data[v+7], t);
        w.slipRatio = mix(data[u+8], data[v+8], t);
        w.load = mix(data[u+9], data[v+9], t);
        w.temp = mix(data[u+10], data[v+10], t);
      }
      m.ersSoc = mix(data[a+1], data[b+1], t);
      const q = (group * n + i) * 3, pedal = (tick - 1) * 4 + 2 * i;
      const assisted = applied && i < 2 && tick > 0;
      const steer = assisted && steering ? steering[(tick - 1) * 2 + i] : commands[q];
      controls(m, steer, assisted ? applied[pedal] : commands[q+1],
        assisted ? applied[pedal+1] : commands[q+2], mix(data[a], data[b], t),
        p.speed, p.rpm, p.gear, Math.min(seconds, this.ticks / TICK_RATE));
    }
  }
}
