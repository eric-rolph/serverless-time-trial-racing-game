// One spectator's order. The food follows the same wrist as the container
// up to separation. Each loose part then has its own spin, bounce and tread.
import { aisleFloor } from "./concessions.js";

export const BUN = 1, POPCORN = 2, SODA = 3;
const FRANK = 4, KERNELS = 5, LID = 6, ICE = 7, COLA = 8;
export const orders = [null, [FRANK], [KERNELS, KERNELS, KERNELS, KERNELS], [LID, ICE, ICE, COLA, COLA]];

export function snackGeometry(T, finish, merge) {
  const list = [];
  const part = (id, mesh, r, g, b) => list.push(finish(T, mesh, r, g, b, id, 6));
  const paper = (hi, lo, h, y, n = 12) => new T.CylinderGeometry(hi, lo, h, n).translate(0, y, 0);
  const oval = (x, y, z, rx, ry, rz) => new T.SphereGeometry(1, 8, 5).scale(rx, ry, rz).translate(x, y, z);
  // Hold the folded paper around the lower end of the roll, with the
  // split facing out. The frank is a separate rigid object inside it.
  part(BUN, paper(.041, .030, .113, .0565, 9), .97, .83, .6);
  for (let k = 0; k < 3; ++k) part(BUN, paper(.036 + k * .003, .035 + k * .003,
    .011, .047 + k * .031, 9), .72, .10, .025);
  for (const side of [-1, 1]) {
    part(BUN, oval(side * .019, .14, -.003, .021, .089, .029), .78, .292, .063);
    part(BUN, oval(side * .014, .147, .006, .017, .081, .023), .97, .592, .202);
    part(BUN, new T.BoxGeometry(.004, .035, .039).rotateZ(-side * .16)
      .translate(side * .039, .106, -.009), .9, .72, .44);
  }
  part(FRANK, new T.CylinderGeometry(.015, .015, .164, 10).rotateX(Math.PI / 2), .52, .072, .028);
  for (const end of [-1, 1]) part(FRANK, oval(0, 0, end * .082, .015, .015, .015), .48, .062, .022);
  for (let i = 0; i < 8; i++) {
    const strip = new T.CylinderGeometry(.0024, .0024, .023, 5).rotateX(Math.PI / 2);
    part(FRANK, strip.rotateY((i % 2 ? 1 : -1) * .65).translate(0, -.014, (i - 3.5) * .018), 1, .58, .018);
  }
  // Fluted paper tub. Some popcorn stays down inside after the top spills.
  part(POPCORN, paper(.042, .033, .13, .065), .95, .84, .62);
  part(POPCORN, paper(.058, .042, .027, .1435), .95, .84, .62);
  for (let i = 0; i < 10; i++) {
    const band = new T.CylinderGeometry(.043, .034, .13, 2, 1, true, i * Math.PI / 5, .31);
    part(POPCORN, band.translate(0, .065, 0), .82, .029, .011);
  }
  part(POPCORN, paper(.061, .06, .007, .155), 1, .87, .73);
  part(POPCORN, paper(.055, .055, .006, .158), .82, .49, .093);
  for (let i = 0; i < 4; i++) {
    const a = 2.4 * i;
    const tuft = new T.DodecahedronGeometry(.012).scale(1.12, .87, 1).translate(Math.cos(a) * .012, (i % 2) * .01, Math.sin(a) * .012);
    part(KERNELS, tuft, 1, .84 - .065 * i, .4 - .06 * i);
  }
  // Fountain cup. The push-fit lid and straw stay together when they pop off.
  part(SODA, paper(.042, .033, .13, .065), .018, .19, .37);
  part(SODA, paper(.047, .042, .02, .14), .018, .19, .37);
  for (const y of [.029, .109, .12]) part(SODA, paper(.034 + y * .07, .033 + y * .07, .01, y), .95, .92, .8);
  part(SODA, paper(.047, .046, .004, .148), .115, .034, .01);
  part(LID, paper(.049, .05, .01, 0), 1, .94, .85);
  part(LID, paper(.004, .004, .075, .039, 7), 1, .28, .04);
  part(ICE, new T.BoxGeometry(.02, .019, .022), .65, .83, .88);
  for (let i = 0; i < 7; i++) {
    const drop = new T.OctahedronGeometry(.007 - i * .00055).scale(1, 2.4, 1);
    part(COLA, drop.translate(.018 * Math.sin(4 * i), -.019 * i, .013 * Math.cos(i * 2)), .5, .14, .021);
  }
  return merge(T, list);
}

// Transform from the container's frame. Positive pitch tips away from the
// wrist. A frank slides forward lengthwise before it loses support.
export function rideSnack(p, holder, index, tip) {
  const angle = index * Math.PI / 2;
  const corn = p.sub === KERNELS, ice = p.sub === ICE;
  const r = corn ? .028 : ice ? .018 : 0;
  const dx = Math.sin(angle) * r;
  const slide = tip * tip;
  const dy = corn ? .17 : p.sub === LID ? .155 : p.sub === FRANK ? .145 + slide * .035
    : p.sub === COLA ? .129 + slide * .051 : .134;
  const dz = Math.cos(angle) * r + (p.sub === FRANK ? .022 + slide * .035 : 0);
  const sy = Math.sin(holder.ry), cy = Math.cos(holder.ry);
  const t = Math.sin(holder.rx), u = Math.cos(holder.rx), along = dy * t + dz * u;
  p.x = holder.x + sy * along + cy * dx;
  p.y = holder.y + dy * u - dz * t;
  p.z = holder.z + cy * along - sy * dx;
  p.ry = holder.ry; p.rx = holder.rx - (p.sub === FRANK ? Math.PI / 2 + .27 * slide : 0); p.placed = true;
}

export function scatterSnack(p, index, seed, speed) {
  const phase = index * 2.4 + seed * 6.28;
  const tumble = p.sub === FRANK, lid = p.sub === LID, drink = p.sub === COLA;
  const sy = Math.sin(p.ry), cy = Math.cos(p.ry);
  const f = speed * .65 + (tumble ? .66 : lid ? .37 : .68 + .35 * Math.sin(phase));
  const side = tumble ? .14 : Math.cos(phase) * .53;
  p.vx = sy * f + cy * side;
  p.vz = cy * f - sy * side;
  p.vy = tumble ? -.23 : lid ? .95 : (drink ? 1.41 : .8) + .65 * Math.cos(phase);
  p.wx = tumble ? 4.1 + seed * 3 : 7.2 * Math.sin(phase);
  p.wy = 3.7 * Math.cos(phase);
  p.placed = true;
}

// Height of the lowest part relative to the pivot. Include the ends of
// the sausage, lid and straw, so a turned object cannot sink into a tread.
export function snackLow(sub, angle) {
  const c = Math.cos(angle), s = Math.abs(Math.sin(angle));
  if (sub === FRANK) return -.015 - .082 * s;
  if (sub === LID) return Math.min(-.005 * Math.abs(c) - .05 * s, .077 * c - .004 * s);
  if (sub === KERNELS) return -.018 + Math.min(0, c * .01);
  if (sub === ICE) return -.01 * Math.abs(c) - .011 * s;
  if (sub === COLA) return -.12;
  if (sub === BUN) return Math.min(-.03 * s, .113 * c - .041 * s, .14 * c - Math.hypot(.089 * c, .029 * s));
  const height = sub === SODA ? .15 : .16;
  return Math.min(-.033 * s, height * c - (sub === SODA ? .047 : .061) * s);
}

export function fallSnack(p, dt, stand) {
  const pieces = p.sub > SODA;
  // Rotate the cup around its middle rather than around the base.
  const h = pieces ? 0 : .076;
  const n = Math.max(1, Math.ceil(dt * 120)), step = dt / n;
  for (let j = 0; j < n; ++j) {
    const dx = h * Math.sin(p.rx) * Math.sin(p.ry), dz = h * Math.sin(p.rx) * Math.cos(p.ry), up = h * Math.cos(p.rx);
    p.ry += p.wy * step;
    if (p.still > 0) {
      const offset = pieces ? 0 : Math.PI / 2;
      const rest = p.sub === LID ? 0 : Math.round((p.rx - offset) / Math.PI) * Math.PI + offset;
      p.rx += (rest - p.rx) * (1 - Math.exp(-14 * step));
    } else p.rx += p.wx * step;
    const x = p.x + p.vx * step + dx, z = p.z + p.vz * step + dz;
    p.x = x - h * Math.sin(p.rx) * Math.sin(p.ry);
    p.z = z - h * Math.sin(p.rx) * Math.cos(p.ry);
    p.y += step * (p.vy - 4.905 * step) + up - h * Math.cos(p.rx);
    p.vy -= step * 9.81;
    if (stand) p.floorY = aisleFloor(stand, x, z);
    const low = snackLow(p.sub, p.rx);
    if (p.y + low > p.floorY) continue;
    if (p.sub === COLA) return false;
    p.y = p.floorY - low;
    p.vy = p.vy < -1.2 ? -p.vy * (p.sub === ICE ? .31 : .13) : 0;
    p.vx *= .42; p.vz *= .42; p.wy *= .39;
    p.still += step;
    if (p.still >= .42) { p.sim = 3; break; }
  }
  return true;
}
