// The ambulance rear doors swing through a wide arc. Start against the
// leading edge, then slide the glove onto the outside of the panel.
import { armFrom, shoulderAt, BODY } from "./crew-space.js";
import { clamp, ease } from "./medical-people.js";

const { UARM, FARM, SH_X, SH_Y } = BODY;
const root = new Float64Array(3), old = new Float64Array(4);

export function pressDoor(actor, torso, i, v, height, weight) {
  if (!weight) return;
  const side = i ? -1 : 1, P = actor.fin, scale = actor.scale, yaw = actor.yaw, f = actor.fr;
  const arm = 5 + 3 * i;
  old[0] = P[arm]; old[1] = P[arm + 1]; old[2] = P[arm + 2]; old[3] = P[18 + i];
  // The planted boot can raise the shoulder after the walking pose.
  const ax = f[torso + 9] + side * SH_X * f[torso] + SH_Y * f[torso + 3];
  const ay = f[torso + 10] + side * SH_X * f[torso + 1] + SH_Y * f[torso + 4];
  const az = f[torso + 11] + side * SH_X * f[torso + 2] + SH_Y * f[torso + 5];
  const m = v.bones[7 + i].matrixWorld.elements, d = v.doors[2 + i];
  const wrap = ease((0.965 - d) / 0.26), slide = ease((0.867 - d) / 0.472);
  const x = side * (0.008 + 0.265 * slide + 0.018 * wrap * (1 - slide)), y = clamp(height + 1.265, 1.15, 1.335);
  const z = v.pivots[7 + i][2] + 0.020 - 0.024 * wrap - 0.005 * slide;
  const tx = m[0] * x + m[4] * y + m[8] * z + m[12] - ax;
  const ty = m[1] * x + m[5] * y + m[9] * z + m[13] - ay;
  const tz = m[2] * x + m[6] * y + m[10] * z + m[14] - az;

  // Turn the direction of pressure around the corner. The other axis
  // runs along the panel, keeping the fingers centred on the narrow rim.
  const c = Math.cos(wrap * Math.PI / 2), s = Math.sin(wrap * Math.PI / 2);
  const nx = side * m[0] * c + m[8] * s, ny = side * m[1] * c + m[9] * s, nz = side * m[2] * c + m[10] * s;
  const qx = m[8] * c - side * m[0] * s, qy = m[9] * c - side * m[1] * s, qz = m[10] * c - side * m[2] * s;

  // Hang the elbow below and slightly outside the shoulder-to-hand line.
  // This keeps it on the same side as the walking body turns past the door.
  const gx = side * 0.35 * Math.cos(yaw) - 0.28 * Math.sin(yaw);
  const gz = -side * 0.35 * Math.sin(yaw) - 0.28 * Math.cos(yaw);
  let pad = 0.09 * scale, along = 0;
  for (let pass = 0; pass < 4; pass++) {
    const hx = tx - nx * pad - qx * along, hy = ty - ny * pad - qy * along, hz = tz - nz * pad - qz * along;
    const dist = Math.hypot(hx, hy, hz) || 1e-6, dx = hx / dist, dy = hy / dist, dz = hz / dist;
    const length = clamp(dist / scale, 0.188, UARM + FARM - 0.004);
    const dot = dx * gx - dy + dz * gz, a = gx - dx * dot, b = -1 - dy * dot, h = gz - dz * dot;
    const norm = Math.hypot(a, b, h) || 1;
    const ex = a / norm, ey = b / norm, ez = h / norm;
    const run = 0.5 * (length + (UARM * UARM - FARM * FARM) / length);
    const out = Math.sqrt(Math.max(0, UARM * UARM - run * run));
    if (pass === 3) {
      shoulderAt(P, side, 0, 0, 0, yaw, scale, root);
      armFrom(P, side, ax - root[0], ay - root[1], az - root[2], yaw, scale,
        ax + scale * (run * dx + out * ex), ay + scale * (run * dy + out * ey), az + scale * (run * dz + out * ez),
        ax + scale * length * dx, ay + scale * length * dy, az + scale * length * dz);
      break;
    }
    // Project the normal into the forearm frame. Account for the width
    // of the fingers, thumb and heel of the open glove, measured from
    // the arm target 55 mm beyond the wrist joint.
    const forward = (length - run) / FARM, down = out / FARM;
    const nd = nx * dx + ny * dy + nz * dz, ne = nx * ex + ny * ey + nz * ez;
    const cross = side * (nx * (dy * ez - dz * ey) + ny * (dz * ex - dx * ez) + nz * (dx * ey - dy * ex));
    const across = Math.abs(cross), ahead = forward * nd - down * ne, up = -down * nd - forward * ne;
    const reach = Math.max(
      0.125 * ahead + 0.017 * up + 0.030 * across + 0.014,
      0.080 * ahead + 0.013 * up + 0.043 * across + 0.018,
      0.064 * ahead + 0.007 * up - 0.052 * cross + 0.019,
      -0.013 * ahead + 0.018 * up + 0.039 * across + 0.021);
    // The thick fire glove and the marshal's glove meet the edge at
    // different angles. Ease the pressure as they roll over the corner.
    const edge = (i ? 0.011 : 0.015) - 0.010 * wrap;
    pad = scale * (reach - edge * (1 - slide) - 0.018 * slide);
    const qd = qx * dx + qy * dy + qz * dz, qe = qx * ex + qy * ey + qz * ez;
    along = scale * (0.125 * (forward * qd - down * qe) - 0.017 * (down * qd + forward * qe)) * (1 - slide);
  }
  if (weight < 1) for (let j = 0; j < 4; j++) {
    const k = j === 3 ? 18 + i : arm + j, delta = P[k] - old[j];
    P[k] = old[j] + weight * Math.atan2(Math.sin(delta), Math.cos(delta));
  }
}
