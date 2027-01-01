// A lap as MoTeC i2 reads it. The lap is driven again with its own inputs, because the page keeps 20 samples a second
// and the movement of a damper needs far more. Layout of the file: fixed header, event, venue and vehicle, then a chain of
// channel headers, then the samples of each channel as 32-bit floats.
import { TICK_RATE } from "./sim.js";
import { REV_SCALE } from "./rev-display.js";

const GRAVITY = 9.80665, DEG = 180 / Math.PI;
export const FAST = 200, SLOW = 20; // samples per second
const WHEELS = [["FL", 1], ["FR", 0], ["RL", 3], ["RR", 2]]; // the physics counts the right wheel of each axle first (docs/CONTRACTS.md)
const EVENT = 1762, VENUE = EVENT + 1154, VEHICLE = VENUE + 1100, CHANNELS = 13384, CHANNEL = 124;

/** { name, short, unit, hz, data }[] as the bytes of an .ld file. */
export function ldFile({ channels, driver = "", vehicle = "", venue = "", session = "", comment = "", date = new Date() }) {
  const room = CHANNELS + CHANNEL * channels.length;
  const bytes = new Uint8Array(channels.reduce((n, c) => n + 4 * c.data.length, room)), v = new DataView(bytes.buffer);
  const u16 = (at, x) => v.setUint16(at, x, true), u32 = (at, x) => v.setUint32(at, x, true);
  // Plain letters, and always a zero behind them
  const text = (at, size, s) => { const t = String(s).normalize("NFKD").replace(/[^\x20-\x7e]/g, ""); for (let i = 0; i < Math.min(t.length, size - 1); i++) bytes[at + i] = t.charCodeAt(i); };
  const two = (n) => String(n).padStart(2, "0");
  u32(0, 0x40); u32(8, CHANNELS); u32(12, room); u32(36, EVENT);
  u16(64, 1); u16(66, 0x4240); u16(68, 0xf);
  u32(70, 0x1f44); text(74, 8, "ADL"); u16(82, 420); u16(84, 0xadb0); u32(86, channels.length); // the logger it says it comes from
  text(94, 16, `${two(date.getDate())}/${two(date.getMonth() + 1)}/${date.getFullYear()}`);
  text(126, 16, `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`);
  text(158, 64, driver); text(222, 64, vehicle); text(350, 64, venue);
  u32(1502, 0xc81a4); text(1572, 64, comment);
  text(EVENT, 64, venue); text(EVENT + 64, 64, session); text(EVENT + 128, 1024, comment); u16(EVENT + 1152, VENUE);
  text(VENUE, 64, venue); u16(VENUE + 1098, VEHICLE);
  text(VEHICLE, 64, vehicle);
  let data = room;
  channels.forEach((c, i) => {
    const at = CHANNELS + CHANNEL * i;
    u32(at, i ? at - CHANNEL : 0); u32(at + 4, i < channels.length - 1 ? at + CHANNEL : 0); u32(at + 8, data); u32(at + 12, c.data.length);
    u16(at + 16, 0x2ee1 + i); u16(at + 18, 7); u16(at + 20, 4); u16(at + 22, c.hz); // floats of four bytes
    u16(at + 24, 0); u16(at + 26, 1); u16(at + 28, 1); u16(at + 30, 0); // shift, factor, scale, decimals
    text(at + 32, 32, c.name); text(at + 64, 8, c.short ?? ""); text(at + 72, 12, c.unit);
    for (const x of c.data) { v.setFloat32(data, Number.isFinite(x) ? x : 0, true); data += 4; }
  });
  return bytes;
}

/** Collects the channels while the lap is driven again: call take(sim, state, inputs, tick) after every tick, tick from 1. */
export class LapChannels {
  constructor(ticks, lengthM) {
    this.list = []; this.lengthM = lengthM;
    this.last = null; this.stroke = [0, 0, 0, 0];
    const add = (hz) => (name, short, unit, read) => this.list.push({ name, short, unit, hz, read, data: new Float32Array(Math.floor(ticks * hz / TICK_RATE)) });
    const fast = add(FAST), slow = add(SLOW), each = (to, name, short, unit, read) => WHEELS.forEach(([w, i]) => to(`${name} ${w}`, short + w, unit, (f) => read(f, i)));
    fast("Ground Speed", "Speed", "km/h", ({ state }) => state.speed * 3.6);
    fast("Lap Distance", "Dist", "m", ({ far }) => far);
    fast("Throttle Pos", "Thr", "%", ({ throttle }) => throttle * 100);
    fast("Brake Pos", "Brk", "%", ({ brake }) => brake * 100);
    fast("Steering Input", "Steer", "%", ({ steer }) => steer * 100);
    fast("Steering Torque", "FFB", "Nm", ({ sim }) => sim.ffbTorque());
    fast("Engine RPM", "RPM", "rpm", ({ sim }) => sim.rpm() * REV_SCALE); // as the display shows it
    fast("Gear", "Gear", "", ({ sim }) => sim.gear());
    fast("G Force Lat", "G Lat", "G", ({ g }) => g[0]);
    fast("G Force Long", "G Long", "G", ({ g }) => g[2]);
    fast("G Force Vert", "G Vert", "G", ({ g }) => g[1]);
    fast("Yaw Rate", "Yaw", "deg/s", ({ state }) => (state.angVel?.[1] ?? 0) * DEG);
    each(fast, "Susp Travel", "Sus", "mm", ({ state }, i) => state.wheels[i].compression * 1000);
    each(fast, "Damper Velocity", "Dmp", "mm/s", ({ stroke }, i) => stroke[i] * 1000);
    each(fast, "Wheel Load", "Load", "N", ({ sim }, i) => sim.tireLoad(i));
    each(fast, "Tyre Force Long", "Fx", "N", ({ sim }, i) => sim.tireFx(i));
    each(fast, "Tyre Force Lat", "Fy", "N", ({ sim }, i) => sim.tireFy(i));
    each(fast, "Slip Angle", "SA", "deg", ({ state }, i) => state.wheels[i].slipAngle * DEG);
    each(fast, "Slip Ratio", "SR", "%", ({ state }, i) => state.wheels[i].slipRatio * 100);
    each(fast, "Wheel Rotation", "Rot", "rad/s", ({ sim }, i) => sim.wheelOmega(i));
    each(slow, "Tyre Temp Surface", "TTs", "C", ({ sim }, i) => sim.tireTemp(i));
    each(slow, "Tyre Temp Core", "TTc", "C", ({ sim }, i) => sim.tireCore(i));
    each(slow, "Tyre Pressure", "TPr", "bar", ({ sim }, i) => sim.tirePressure(i));
    each(slow, "Brake Temp", "BTm", "C", ({ sim }, i) => sim.brakeTemp(i));
    slow("Battery Charge", "ERS", "%", ({ sim }) => sim.energy() * 100);
    slow("Wing Open", "DRS", "%", ({ sim }) => sim.drsOpen() * 100);
    fast("Position X", "X", "m", ({ state }) => state.pos[0]);
    fast("Position Y", "Y", "m", ({ state }) => state.pos[1]);
    fast("Position Z", "Z", "m", ({ state }) => state.pos[2]);
  }
  take(sim, state, { steer, throttle, brake }, tick) {
    const step = TICK_RATE / FAST;
    if (tick % step) return;
    const frame = { sim, state, steer, throttle, brake, g: [0, 1, 0], stroke: [0, 0, 0, 0], far: Math.max(this.last?.far ?? 0, state.lapProgress * this.lengthM) };
    if (this.last) {
      frame.g = bodyG(this.last.v, state.linVel, state.quat, 1 / FAST);
      frame.stroke = this.last.sus.map((s, i) => (state.wheels[i].compression - s) * FAST);
    }
    this.last = { v: [...state.linVel], sus: state.wheels.map((w) => w.compression), far: frame.far };
    for (const c of this.list) {
      const every = TICK_RATE / c.hz;
      if (tick % every === 0) c.data[tick / every - 1] = c.read(frame);
    }
  }
}

/** What an accelerometer in the car shows, in g: change of speed plus gravity, turned into the car's own directions. */
function bodyG(a, b, [x, y, z, w], dt) {
  const ax = (b[0] - a[0]) / dt, ay = (b[1] - a[1]) / dt + GRAVITY, az = (b[2] - a[2]) / dt;
  const tx = 2 * (z * ay - y * az), ty = 2 * (x * az - z * ax), tz = 2 * (y * ax - x * ay); // by the conjugate of the car's turn
  return [(ax + w * tx - (y * tz - z * ty)) / GRAVITY, (ay + w * ty - (z * tx - x * tz)) / GRAVITY, (az + w * tz - (x * ty - y * tx)) / GRAVITY];
}
