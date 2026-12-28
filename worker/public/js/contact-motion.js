// Audio-only contact observations. Collisions supply the impulse once.
// A rail can keep rubbing for several seconds without another impact event.
import { CAR_HALF_L, CAR_HALF_W } from "./rival-dynamics.js";

const cell = x => Math.floor(x / 24);
const key = (x, z) => x * 65536 + z;
const n = x => Number.isFinite(x) ? x : 0;

// The solver compares float32 normal speeds to 4.6f. Exactly that value
// comes back just below the JS literal 4.6, including in the world log.
export const PANEL_DAMAGE_SPEED = Math.fround(4.6);
export function isPanelRub(hit) {
  return hit.colliderKind === 9 && hit.approachSpeed < PANEL_DAMAGE_SPEED;
}

// Velocity of the material passing the contact point, including yaw. Never
// use road speed as the slip between two cars travelling nose to tail.
export function contactSpeed(hit, car, other) {
  const v = car?.linVel, p = car?.pos, at = hit.worldPos, normal = hit.worldNormal;
  if (!v || !p || !at || !normal) return 0;
  const wx = n(car.angVel?.[0]), wy = n(car.angVel?.[1]), wz = n(car.angVel?.[2]);
  const x = at[0] - p[0], y = at[1] - p[1], z = at[2] - p[2];
  let vx = v[0] + wy*z - wz*y, vy = v[1] + wz*x - wx*z, vz = v[2] + wx*y - wy*x;
  if (hit.colliderKind === 9) {
    if (!other) return 0;
    const speed = other.linVel || other.vel, yaw = n(other.yawRate ?? other.angVel?.[1]);
    // The race replay can store a quaternion and speed instead of a velocity.
    vx -= speed?.[0] ?? 2 * (other.qx*other.qz + other.qw*other.qy) * other.speed;
    vz -= speed?.[2] ?? (1 - 2 * (other.qx*other.qx + other.qy*other.qy)) * other.speed;
    if (yaw) {
      vx -= yaw * (at[2] - (other.pos?.[2] ?? other.z));
      vz += yaw * (at[0] - (other.pos?.[0] ?? other.x));
    }
    vy -= n(speed?.[1]);
  }
  const [nx, ny, nz] = normal, len2 = nx*nx + ny*ny + nz*nz;
  if (!(len2 > .5)) return 0;
  const normalSpeed = (nx*vx + ny*vy + nz*vz) / len2;
  return n(Math.hypot(vx - nx*normalSpeed, vy - ny*normalSpeed, vz - nz*normalSpeed));
}

// Only fixed steel and concrete can carry a scrape across segment boundaries.
// Indexing a cell with the hull's reach keeps the per-frame query local.
export class ContactWalls {
  constructor(colliders, props) {
    this.cells = new Map();
    this.touch = {};
    // TRK1 stores its fixed props separately from the world geometry.
    // The physics loader maps their type to the corresponding collider kind.
    if (props) this.index(props);
    if (colliders) this.index(colliders);
  }

  index(colliders) {
    for (const w of colliders) {
      const kind = w?.kind ?? w?.type;
      if ((kind !== 1 && kind !== 2) || !w.pos || !w.half) continue;
      const [x,y,z] = w.pos, [hx,height,hz] = w.half;
      if (!Number.isFinite(x+y+z+hx+height+hz+w.yaw) || Math.min(hx,height,hz) <= 0 ||
          Math.max(hx,hz) > 4096 || Math.max(Math.abs(x),Math.abs(z)) > 1e6) continue;
      // Long X in the Armco builder, long Z for the pit wall. Keep the
      // lateral axis normal to the rail for either collider convention.
      const width = Math.min(hx,hz), length = Math.max(hx,hz);
      const yaw = w.yaw + (hx > hz ? Math.PI/2 : 0);
      const c = Math.cos(yaw), s = Math.sin(yaw);
      const wall = { x, y, z, c, s, width, height, length, kind };
      const rx = 2.6 + Math.abs(c)*width + Math.abs(s)*length;
      const rz = 2.6 + Math.abs(s)*width + Math.abs(c)*length;
      for (let i = cell(x-rx); i <= cell(x+rx); ++i) for (let j = cell(z-rz); j <= cell(z+rz); ++j) {
        const k = key(i,j);
        if (!this.cells.has(k)) this.cells.set(k, []);
        this.cells.get(k).push(wall);
      }
    }
  }

  // Find the nearest face on the side of this car. Test both rectangles'
  // axes so a passing nose beyond the end of a wall cannot sustain a rub.
  slide(car, previous) {
    const p = car?.pos, q = car?.quat, v = car?.linVel;
    if (!p || !q || !v || !(v[0]*v[0] + v[2]*v[2] > 4)) return null;
    const nearby = this.cells.get(key(cell(p[0]), cell(p[2])));
    if (!nearby || q[0]*q[0] + q[2]*q[2] > .065) return null;
    const fx = 2*(q[0]*q[2] + q[1]*q[3]), fz = 1 - 2*(q[0]*q[0] + q[1]*q[1]);
    let best = -Infinity;
    for (const b of nearby) {
      const x = p[0] - b.x, z = p[2] - b.z;
      if (Math.abs(p[1] - b.y) > .55 + b.height) continue;
      const cs = Math.abs(fx*b.s + fz*b.c), sn = Math.abs(fx*b.c - fz*b.s);
      const u = b.c*x - b.s*z, w = b.s*x + b.c*z;
      const depth = b.width + CAR_HALF_W*cs + CAR_HALF_L*sn - Math.abs(u);
      // A small separation is tolerated only while following the same
      // material around a joint. Start from actual overlap or a logged hit.
      const margin = previous === b.kind ? .032 : 0;
      if (depth <= best || depth < (margin ? -margin : .003)) continue;
      if (Math.abs(w) >= b.length + CAR_HALF_L*cs + CAR_HALF_W*sn ||
          Math.abs(fx*x + fz*z) >= CAR_HALF_L + b.length*cs + (b.width+margin)*sn ||
          Math.abs(fz*x - fx*z) >= CAR_HALF_W + b.length*sn + (b.width+margin)*cs) continue;
      const dir = u < 0 ? -1 : 1;
      const normal = (v[0]*b.c - v[2]*b.s)*dir;
      if (normal > 1.25) continue; // a rebound, even if still in a deformed wall
      const reach = Math.abs(u) - b.width;
      const speed = Math.abs(v[0]*b.s + v[2]*b.c + n(car.angVel?.[1])*dir*reach);
      if (!(speed > 2)) continue;
      const out = this.touch;
      out.x = p[0] - dir*b.c*reach;
      out.y = p[1];
      out.z = p[2] + dir*b.s*reach;
      out.pan = dir * (b.c*fz + b.s*fx) * .85;
      out.kind = b.kind;
      out.speed = speed;
      best = depth;
    }
    return best > -Infinity ? this.touch : null;
  }
}
