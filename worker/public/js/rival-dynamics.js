// A planar two-axle car per rival. Rates in SI, +lateral and +yaw to the driver's
// left. The reference line is a steering / pedal target only. The tyre forces
// and collisions change momentum even when the driver wants the exact opposite.
import { CAR as SPEC, DRS, HYBRID, lateralAt, onCar } from "./car-data.js";
import { CAR, boostAccel, brakeAccel, engineAccel } from "./rival-pace.js";

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const AXLE = 1.30; // half wheelbase in vehicle.c
const YAW_R2 = 1.55; // yaw inertia / mass, as for the other race vehicles
const SLIP = 0.075; // rad to peak lateral force
const LOCK = SPEC.steeringLockDeg * Math.PI / 180;
// Pressure makes brake force, whatever the speed: the whole pedal is what the tyres hold at 290 km/h, where the wings
// press most. Slower, a driver has to ease off or he locks up, so the pedal comes up long before he turns in.
let PEDAL;
onCar(() => { PEDAL = brakeAccel(80, false) - CAR.drag * 6400; });
export const CAR_HALF_L = 2.20, CAR_HALF_W = 0.95;

export function driveRival(c, dt, wet, road, targetAx, laneAx, grip, launch, motor) {
  const v = c.v, u = Math.max(6, v), w = c.yawRate;
  // The track frame turns underneath the car. Its angular speed determines
  // how much centripetal acceleration is needed just to stay in this lane.
  const roadRate = -road.kappa * v / Math.max(0.5, 1 + road.kappa * c.lat);
  const gripScale = grip * (1 - 0.09 * c.dirtyAirLevel) * (c.offRoad ? 0.6 : 1);
  c.wingOpen = clamp(c.wingOpen + (c.drs ? 1 : -1) * dt / 0.12, 0, 1);
  const wingLoss = c.wingOpen * (1 - ((DRS.frontDownforce ?? 1) + DRS.rearDownforce) * 0.5);
  const corner = lateralAt(v, wet);
  const side = (corner - (corner - lateralAt(0, wet)) * wingLoss) * gripScale;
  const want = clamp(v * roadRate + laneAx, -side, side);
  // Closed-loop steering. Aim the nose along the required path plus rear
  // tyre slip. Countersteer when a slide or impact has rotated the car.
  const aim = Math.atan2(clamp(c.vLat + 0.15 * laneAx, -6, 6), u) + SLIP * want / side - AXLE * want / (u * u);
  const steer = 2 * AXLE * want / (u * u) + 0.075 * (want / u - w) + 0.35 * (aim - c.crab);
  c.steerRad += clamp(clamp(steer, -LOCK, LOCK) - c.steerRad, -2.8 * dt, 2.8 * dt);

  // Slip angles at each contact patch, including the velocity due to yaw.
  // Small-angle bicycle equations, with a regularised standstill transition.
  const slip = (c.crab * v - c.vLat) / u;
  const drag = CAR.drag * v * v;
  const resistance = drag * (1 - CAR.towDrag * c.draftLevel) * (1 - c.wingOpen * (1 - CAR.drsDrag));
  const stop = Math.max(0, brakeAccel(v, wet) - drag) * gripScale * (c.lockupTimer > 0 ? 0.86 : 1);
  const demand = targetAx + resistance;
  // Trail braking: if both tyres saturate, share the available grip instead of
  // losing all braking while the car is understeering.
  const trail = clamp(-demand / Math.max(1, stop), 0, 0.63);
  const limit = Math.sqrt(1 - trail * trail);
  const af = slip + (v * c.steerRad - AXLE * w) / u, ar = slip + AXLE * w / u;
  // At high slip, progressively reduce cornering stiffness on both axles.
  // Yaw damping survives even when both are sliding in the same direction.
  const inv = 1 / Math.max(SLIP, Math.abs(af) / limit, Math.abs(ar) / limit);
  const front = af * inv, rear = ar * inv;
  const fyF = 0.5 * side * front, fyR = 0.5 * side * rear;
  const ay = fyF + fyR;
  const ice = Math.max(0, engineAccel(v, wet) + drag) * launch * (1 - 0.24 * c.damage);
  const assist = Math.min(motor * boostAccel(v), c.energy * HYBRID.capacityJ * 0.93 / (dt * u * CAR.mass));
  // Combined slip. Braking uses both axles. Only the rear is driven. Air
  // resistance acts on the body and never consumes tyre grip.
  const backLeft = Math.sqrt(Math.max(0, 1 - rear * rear));
  const decel = 0.5 * stop * (backLeft + Math.sqrt(Math.max(0, 1 - front * front)));
  const drive = Math.min(ice + assist, 0.85 * side * backLeft);
  const fx = clamp(demand, -decel, drive);
  const ax = fx - resistance;
  const throttle = clamp(fx / Math.max(0.6, ice + assist), 0, 1);
  c.throttle += (throttle - c.throttle) * Math.min(1, 14 * dt);
  // How much of what the tyres hold just now: his own decisions and those of the others go by this
  c.braking += (clamp(-fx / Math.max(1, stop * 0.72), 0, 1) - c.braking) * Math.min(1, 30 * dt);
  c.brake += (clamp(-fx / PEDAL, 0, 1) - c.brake) * Math.min(1, 12 * dt); // a quarter of a second to nine tenths, as measured

  // Count every deployment, including the share used on a normal lap.
  // Regen takes a share of brake work, never more than the motor can absorb.
  const power = fx > 0 ? throttle * assist * CAR.mass * v / 0.93
    : -Math.min(HYBRID.powerW, -fx * CAR.mass * v * 0.35);
  const recovered = Math.min((1 - c.energy) * HYBRID.capacityJ, Math.max(0, -power * dt), 8.5e6 - c.recovered);
  c.recovered += recovered;
  c.energy = clamp(c.energy + (recovered - Math.max(0, power * dt)) / HYBRID.capacityJ, 0, 1);
  c.yawRate += (fyF - fyR) * (AXLE / YAW_R2) * dt;
  c.crab += (c.yawRate - roadRate) * dt;
  c.ax = ax + c.vLat * roadRate;
  c.ay = ay;
  c.v = Math.max(0, v + c.ax * dt);
  c.vLat += (ay - v * roadRate) * dt;
  c.lat += c.vLat * dt;
}

// Automatic changes follow the same ratios and thresholds as the sampled
// acceleration table. Its measurements already include the torque cuts.
export function rivalGear(c) {
  const rpm = c.v / SPEC.wheelRadius * 30 / Math.PI;
  const ratios = SPEC.gears;
  let g = c.gear - 1;
  while (g + 1 < ratios.length && rpm * ratios[g] >= SPEC.shiftUpRpm) ++g;
  while (g > 0 && rpm * ratios[g] < SPEC.shiftDownRpm && rpm * ratios[g - 1] < SPEC.shiftUpRpm) --g;
  c.gear = g + 1;
  c.rpm = clamp(rpm * ratios[g], 1150, SPEC.redlineRpm);
}

function reach(fx, fz, x, z, halfL = CAR_HALF_L, halfW = CAR_HALF_W) {
  return halfL * Math.abs(fx * x + fz * z) + halfW * Math.abs(fz * x - fx * z);
}

// Project each rectangle on both cars' axes. The shallowest overlap gives the
// contact normal. Include both yaw velocities and lever arms at the contact
// point. Returns the impulse on A, in world coordinates, in reusable storage.
// A paired WASM race supplies unit axes from its quaternions directly. This
// avoids engine-dependent trigonometry in the shared simulation.
export function carContact(a, b, out, axes = null) {
  const dx = a.pos[0] - b.pos[0], dz = a.pos[2] - b.pos[2];
  if (!b.half && (dx * dx + dz * dz > 24 || Math.abs(a.pos[1] - b.pos[1]) > 1.1)) return false;
  if (b.half && Math.abs(a.pos[1] + 0.45 - b.pos[1]) > 0.55 + b.half[1]) return false;
  const len = b.half?.[2] ?? CAR_HALF_L, width = b.half?.[0] ?? CAR_HALF_W;
  const ax = axes ? axes[0] : Math.sin(a.yaw), az = axes ? axes[1] : Math.cos(a.yaw);
  const bx = axes ? axes[2] : Math.sin(b.yaw), bz = axes ? axes[3] : Math.cos(b.yaw);
  let overlap = Infinity, nx = 0, nz = 0;
  for (let k = 0; k < 4; ++k) {
    const x = k === 0 ? ax : k === 1 ? az : k === 2 ? bx : bz;
    const z = k === 0 ? az : k === 1 ? -ax : k === 2 ? bz : -bx;
    const d = dx * x + dz * z;
    const depth = reach(ax, az, x, z) + reach(bx, bz, x, z, len, width) - Math.abs(d);
    if (depth <= 0) return false;
    if (depth < overlap) {
      overlap = depth;
      nx = d >= 0 ? x : -x;
      nz = d >= 0 ? z : -z;
    }
  }

  // Midpoint of the shared face, with the tangent pointing left of normal.
  // Coordinates relative to A so the moments remain accurate on large circuits.
  const t = -(dx * nz - dz * nx);
  const at = reach(ax, az, nz, -nx), bt = reach(bx, bz, nz, -nx, len, width);
  const armA = -(Math.max(-at, t - bt) + Math.min(at, t + bt)) * 0.5;
  const armB = armA + t;
  const alongA = 0.5 * overlap - reach(ax, az, nx, nz);
  const alongB = alongA + dx * nx + dz * nz;
  const vx = a.vel[0] - b.vel[0], vz = a.vel[2] - b.vel[2];
  const closing = -(vx * nx + vz * nz + armA * a.yawRate - armB * b.yawRate);
  const push = Math.min(2.5, Math.max(0, overlap - 0.008) * 14);
  const response = closing + Math.max(0, closing) * 0.12 + push;
  if (response <= 0.01) return false;
  const invA = a.fixed ? 0 : 1 / CAR.mass, invB = b.fixed ? 0 : 1 / CAR.mass;
  if (!invA && !invB) return false;
  const jn = response / (invA + invB + (armA * armA * invA + armB * armB * invB) / YAW_R2);
  const sliding = vx * nz - vz * nx + alongA * a.yawRate - alongB * b.yawRate
    + jn * (armA * alongA * invA + armB * alongB * invB) / YAW_R2;
  const jt = clamp(-sliding / (invA + invB + (alongA * alongA * invA + alongB * alongB * invB) / YAW_R2), -0.25 * jn, 0.25 * jn);
  // Same ceiling as sim_apply_car_contact.
  const impulse = axes ? Math.sqrt(jn * jn + jt * jt) : Math.hypot(jn, jt);
  const scale = Math.min(1, (closing < 4.6 ? 16000 : 45000) / impulse);
  out.impulse = impulse * scale;
  out.x = a.pos[0] + nx * alongA - nz * armA;
  out.z = a.pos[2] + nz * alongA + nx * armA;
  out.nx = nx;
  out.nz = nz;
  out.jx = (nx * jn + nz * jt) * scale;
  out.jz = (nz * jn - nx * jt) * scale;
  out.dwA = (armA * jn + alongA * jt) * scale * invA / YAW_R2;
  out.dwB = -(armB * jn + alongB * jt) * scale * invB / YAW_R2;
  out.approach = Math.max(0, closing);
  return true;
}

/** Apply an impulse at the contact patch. Update the world velocity as well
 * as the components along / across the road for the next pair in a pileup. */
export function strikeRival(c, road, jx, jz, dw) {
  if (c.fixed) return;
  const vx = jx / CAR.mass, vz = jz / CAR.mass;
  c.vel[0] += vx;
  c.vel[2] += vz;
  c.v += road.tx * vx + road.tz * vz;
  c.vLat += road.sx * vx + road.sz * vz;
  c.yawRate += dw;
}

// Only rigid barriers. Pre-expand their grid cells by the car's corner radius
// so each rival queries one bucket and never tests the same barrier twice.
const CELL = 16;
const key = (i, j) => i * 65536 + j;
export function barrierIndex(colliders) {
  const cells = new Map();
  for (const w of colliders) {
    if (w.kind !== 0 && w.kind !== 1 && w.kind !== 2) continue; // tyres, rail, concrete
    const wall = { pos: w.pos, yaw: w.yaw, half: w.half, vel: [0, 0, 0], fixed: true, yawRate: 0 };
    const sx = Math.abs(Math.sin(w.yaw)), cz = Math.abs(Math.cos(w.yaw));
    const rx = 2.5 + sx * w.half[2] + cz * w.half[0], rz = 2.5 + sx * w.half[0] + cz * w.half[2];
    for (let i = Math.floor((w.pos[0] - rx) / CELL); i <= (w.pos[0] + rx) / CELL; ++i) {
      for (let j = Math.floor((w.pos[2] - rz) / CELL); j <= (w.pos[2] + rz) / CELL; ++j) {
        const id = key(i, j);
        if (!cells.has(id)) cells.set(id, []);
        cells.get(id).push(wall);
      }
    }
  }
  return (pos) => cells.get(key(Math.floor(pos[0] / CELL), Math.floor(pos[2] / CELL)));
}
