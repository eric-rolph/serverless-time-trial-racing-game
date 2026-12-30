// Eight design houses from one body. Every team bends the space around the shared car a little: smoothly, the same on both
// sides, and not at all where the wheels, the driver, the halo and the moving rear flap are. Whatever is joined on the
// shared car stays joined on every team's car, because both sides of a joint go through the same bend.
// Car space, metres: +X the car's left, +Y up, +Z ahead. No Three.js here.
import { FW_DROP, HUB_F, HUB_R } from "./car-size.js";

const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const N = 256, Z0 = -2.3, ZL = 4.8;

/** Monotone cubic through (station, value), sampled in even steps: no kinks, no overshoot. */
function row(stations, values, z0 = Z0, len = ZL) {
  const o = stations.map((s, i) => [s, values[i]]).sort((a, b) => a[0] - b[0]), n = o.length, d = [], m = [], out = new Float32Array(N + 1);
  for (let i = 0; i < n - 1; i++) d.push((o[i + 1][1] - o[i][1]) / (o[i + 1][0] - o[i][0]));
  for (let i = 0; i < n; i++) m.push(i === 0 || i === n - 1 || d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]));
  for (let k = 0; k <= N; k++) {
    const z = z0 + (len * k) / N;
    if (z <= o[0][0]) { out[k] = o[0][1]; continue; }
    if (z >= o[n - 1][0]) { out[k] = o[n - 1][1]; continue; }
    let i = 0;
    while (z > o[i + 1][0]) i++;
    const h = o[i + 1][0] - o[i][0], t = (z - o[i][0]) / h, t2 = t * t, t3 = t2 * t;
    out[k] = (2 * t3 - 3 * t2 + 1) * o[i][1] + (t3 - 2 * t2 + t) * h * m[i] + (3 * t2 - 2 * t3) * o[i + 1][1] + (t3 - t2) * h * m[i + 1];
  }
  return out;
}
const read = (r, v, z0 = Z0, len = ZL) => { const f = Math.min(N - 1e-3, Math.max(0, ((v - z0) / len) * N)), i = f | 0; return r[i] + (r[i + 1] - r[i]) * (f - i); };

// Stations of the team tables below.
const POD_Z = [0.585, 0.30, -0.05, -0.45, HUB_R + 0.35], COVER_Z = [-0.60, -0.80, -1.00, HUB_R + 0.10];
const FIN_Z = [-0.64, -0.80, -0.95, HUB_R + 0.22, HUB_R + 0.13, HUB_R + 0.05], SPAN = [0.17, 0.28, 0.40, 0.51, 0.60];
// The shared body (tables POD and COVER in tools/blender/ar01_hero.py): outer side, roof, underside and widest line of the pod; duct and fin.
const Z_POD = [0.585, 0.30, 0, -0.30, -0.60, -0.85, -0.95, HUB_R + 0.25, HUB_R + 0.12];
const BASE = {
  out: row(Z_POD, [0.702, 0.736, 0.738, 0.702, 0.602, 0.446, 0.366, 0.298, 0.232]), top: row(Z_POD, [0.345, 0.350, 0.331, 0.290, 0.238, 0.198, 0.180, 0.164, 0.138]),
  low: row(Z_POD, [0.112, 0.086, 0.034, -0.040, -0.110, -0.142, -0.130, -0.108, -0.074]), mid: row(Z_POD, [0.236, 0.230, 0.200, 0.156, 0.102, 0.062, 0.053, 0.044, 0.040]),
  duct: row([-0.50, -0.64, -0.825, -1.0, HUB_R + 0.15, HUB_R + 0.082, HUB_R + 0.05], [0.79, 0.68, 0.57, 0.46, 0.395, 0.350, 0.334]),
  fin: row([-0.50, -0.64, -0.825, -1.0, HUB_R + 0.15, HUB_R + 0.112, HUB_R + 0.082, HUB_R + 0.05], [0.800, 0.752, 0.664, 0.566, 0.482, 0.452, 0.398, 0.338]),
};
const FLOOR_Y = -0.140; // the floor stays where it is
const NONE = [0, 0, 0, 0, 0];

/**
 * What makes each house different. Lengths in metres added to the shared body, ratios where a 1 stands.
 * nose [width x, tip up, tip back]; wingLe, wingTe front wing's leading and trailing edge along the span; plate its endplate's upper edge [rear, front];
 * podOut, podTop, podLow, tilt outer side, roof, underside and slope of the roof; tuck body below the pod steps in; lip inlet [ahead, upper lip ahead of the lower];
 * cover its width x; fin crest, never below the shared one, which stands on the lowest line the rules allow; air intake [width x, height x, wider below than above];
 * rear [upper front corner of the endplate cut, pylons apart at the wing]; boards height x of the vanes behind the front wheels; mirror how its stays run (car-mirrors.js).
 * The differences are meant to be seen from 60 m: a nose, a pod or a fin of another house is another part, not the same one moved a little.
 */
export const SHAPES = Object.freeze({
  valenza: { house: "needle nose on the wing, long undercut, three-cornered intake", nose: [0.78, -0.012, 0], wingLe: NONE, wingTe: [0, 0.030, 0.045, 0.012, -0.016], plate: [0.016, 0.024],
    podOut: [0.010, 0.010, 0.020, 0.030, 0.010], podTop: [0.020, 0.010, -0.005, -0.022, -0.012], podLow: [0.050, 0.085, 0.100, 0.080, 0.020], tilt: NONE, tuck: [0.04, 0.10, 0.13, 0.10, 0.03], lip: [0, 0.06],
    cover: [0.90, 0.84, 0.88, 1], fin: [0, 0.005, 0.010, 0.010, 0.010], air: [0.86, 0.94, 0.28], rear: [0.020, 0], boards: 1, mirror: "wing" },
  kronos: { house: "short high nose, deck level to the rear wheels", nose: [1.10, 0.060, 0.090], wingLe: NONE, wingTe: [0, 0.004, 0.016, 0.028, 0.016], plate: [0, 0],
    podOut: [0.020, 0.010, 0.020, 0.080, 0.070], podTop: [0.020, 0.020, 0.060, 0.100, 0.090], podLow: [0.070, 0.090, 0.100, 0.090, 0.040], tilt: NONE, tuck: [0.04, 0.08, 0.10, 0.09, 0.03], lip: [0, 0.02],
    cover: [0.90, 0.86, 0.88, 1], fin: [0, 0.040, 0.080, 0.100, 0.090], air: [1.00, 1.05, 0], rear: [0.110, 0], boards: 0.75, mirror: "twin" },
  solara: { house: "wide shoulders, water slide, wide low intake", nose: [1.30, -0.008, 0.030], wingLe: NONE, wingTe: [0, -0.024, 0, 0.048, 0.022], plate: [-0.030, -0.022],
    podOut: [0.050, 0.035, 0.035, 0.045, 0.020], podTop: [0.020, 0.020, 0.010, -0.030, -0.030], podLow: [-0.030, -0.018, 0, 0, 0], tilt: [0, -0.030, -0.050, -0.050, -0.020], tuck: [-0.010, 0, 0, 0, 0], lip: [0.040, 0.020],
    cover: [1.08, 1.12, 1.10, 1.03], fin: NONE, air: [1.35, 0.90, -0.20], rear: [0, 0.050], boards: 1, mirror: "arch" },
  marlin: { house: "slim pods that draw in early, a fin as tall as the intake", nose: [1.00, 0.020, 0.020], wingLe: NONE, wingTe: [0, -0.008, -0.045, 0.030, 0.024], plate: [0.064, 0.048],
    podOut: [-0.030, -0.035, -0.060, -0.110, -0.040], podTop: [0.025, 0.025, 0.020, 0, 0], podLow: [-0.040, 0, 0.030, 0.030, 0.010], tilt: NONE, tuck: [0.08, 0.13, 0.15, 0.10, 0.03], lip: [-0.050, 0],
    cover: [0.88, 0.78, 0.82, 0.95], fin: [0.030, 0.100, 0.170, 0.220, 0.160], air: [0.82, 1.14, 0.30], rear: [0, 0], boards: 0.74, mirror: "twin" },
  thornhill: { house: "broad nose, slab sides to the floor that draw in to a tight waist, underbite", nose: [1.55, 0.000, 0.020], wingLe: NONE, wingTe: [0, 0.010, 0.010, 0.010, 0.010], plate: [0.044, 0.044],
    podOut: [0.040, 0.030, 0.015, -0.030, -0.030], podTop: [0.020, 0.020, 0.020, 0, 0], podLow: [-0.040, -0.050, -0.030, 0, 0], tilt: NONE, tuck: [-0.01, -0.02, 0, 0, 0], lip: [0, -0.050],
    cover: [1, 1, 1, 1], fin: [0, 0, 0.005, 0.005, 0.005], air: [1.30, 0.84, -0.50], rear: [0, 0.050], boards: 1, mirror: "arch" },
  kurokawa: { house: "thin high nose, tube pods over the deepest undercut", nose: [0.78, 0.040, 0], wingLe: [0, -0.006, 0.012, 0.004, 0], wingTe: [0, 0.018, 0.046, 0.034, -0.006], plate: [0, 0.032],
    podOut: [-0.030, -0.040, -0.060, -0.080, -0.020], podTop: [0.020, 0.020, 0.030, 0, -0.020], podLow: [0.080, 0.100, 0.115, 0.115, 0.050], tilt: [0, 0, -0.010, -0.010, 0], tuck: [0.09, 0.14, 0.15, 0.13, 0.05], lip: [0.030, 0.040],
    cover: [0.84, 0.74, 0.78, 0.95], fin: [0.010, 0.030, 0.055, 0.060, 0.050], air: [0.76, 1.16, 0], rear: [0.120, -0.040], boards: 0.9, mirror: "wing" },
  nocturne: { house: "cooling over the driver, pods that fall away at once", nose: [1.25, 0.012, 0], wingLe: NONE, wingTe: [0, 0.060, 0.032, -0.018, -0.025], plate: [-0.040, -0.035],
    podOut: [-0.020, -0.015, -0.040, -0.070, -0.040], podTop: [0, -0.025, -0.060, -0.070, -0.035], podLow: [0.050, 0.030, 0, 0, 0], tilt: [0, 0, -0.012, 0, 0], tuck: [0.03, 0.04, 0.03, 0.06, 0.03], lip: [0.050, -0.040],
    cover: [1.04, 1.06, 1.05, 1.02], fin: [0.005, 0.010, 0.015, 0.015, 0.010], air: [1.40, 1.18, 0.20], rear: [0.100, 0], boards: 0.85, mirror: "arch" },
  hyperion: { house: "forward wedge with an overbite, low oval intake", nose: [0.92, 0.065, 0.090], wingLe: [0, 0.016, 0.006, 0, 0], wingTe: [0, 0.060, 0.060, -0.024, -0.026], plate: [-0.040, 0.040],
    podOut: [0.035, 0.014, 0.040, 0.085, 0.055], podTop: [0.030, 0.010, -0.040, -0.060, -0.010], podLow: [0.035, 0.055, 0.045, 0.015, 0], tilt: [0, -0.030, -0.070, -0.080, -0.030], tuck: [0.04, 0.07, 0.05, 0.02, 0], lip: [0.060, 0.120],
    cover: [1, 1.02, 1.05, 1.04], fin: [0.010, 0.050, 0.100, 0.140, 0.130], air: [1.00, 0.84, -0.30], rear: [0, -0.040], boards: 0.72, mirror: "twin" },
});

/**
 * Parts that only some houses have. car.js builds them: winglets beside the air intake. Rows of louvres in pods and cover were
 * tried twice as loose meshes on the skin and read as torn blades from every distance: a slot must be cut into the body itself.
 */
export const HOUSE_PARTS = Object.freeze({
  horns: ["kronos", "hyperion"],
});

const made = new Map();
/** The bend of one team: f(x, y, z, out) writes the new place and tells whether the point moved. */
export function teamBend(id) {
  const t = SHAPES[id];
  if (!t) return null;
  if (!made.has(id)) made.set(id, makeBend(t));
  return made.get(id);
}

export function makeBend(t) {
  const [noseW, noseUp, noseBack] = t.nose, le = row(SPAN, t.wingLe, 0, 1), te = row(SPAN, t.wingTe, 0, 1), [plateR, plateF] = t.plate;
  const out = row(POD_Z, t.podOut), top = row(POD_Z, t.podTop), low = row(POD_Z, t.podLow), tilt = row(POD_Z, t.tilt), tuck = row(POD_Z, t.tuck), [lipZ, lipR] = t.lip;
  const cover = row(COVER_Z, t.cover), fin = row(FIN_Z, [...t.fin, 0]), [airW, airH, airLow] = t.air, [cut, apart] = t.rear, boards = t.boards;
  return function bend(x, y, z, o) {
    const a = x < 0 ? -x : x;
    let dx = 0, dy = 0, dz = 0;
    if (z > HUB_F + 0.20) {
      // Nose, with the cameras on its sides; the wing below it stays level.
      const near = 1 - smooth(0.19, 0.36, a);
      // The width fades out over the whole flap: beside a broad nose a short fade squeezed the flap to a fifth and turned its faces sideways.
      if (a < 0.56) dx += (noseW - 1) * Math.min(a, 0.17) * smooth(HUB_F + 0.20, HUB_F + 0.85, z) * (1 - smooth(0.19, 0.56, a));
      if (near > 0) {
        const up = smooth(-0.10 - FW_DROP, -0.03 - FW_DROP, y) * near;
        dy += noseUp * smooth(HUB_F + 0.32, HUB_F + 1.10, z) * up;
        dz -= noseBack * smooth(HUB_F + 0.45, HUB_F + 1.15, z) * up;
      }
      const wing = smooth(HUB_F + 0.38, HUB_F + 0.50, z);
      if (a > 0.12 && wing > 0) {
        const s = Math.min(a, 0.60), lead = HUB_F + 1.17 - 0.135 * (s / 0.56) ** 1.8, back = Math.min(1, Math.max(0, (lead - z) / 0.46));
        dy += (read(le, s, 0, 1) + read(te, s, 0, 1) * back ** 1.25) * smooth(0.12, 0.22, a) * (1 - smooth(0.60, 0.70, a)) * wing;
        const rear = smooth(HUB_F + 0.80, HUB_F + 0.60, z);
        dy += (plateR * rear + plateF * (1 - rear)) * smooth(-0.06 - FW_DROP, 0.10 - FW_DROP, y) * smooth(0.585, 0.625, a) * wing;
      }
    } else if (z > -1.40 && z < 0.86 && a > 0.10) {
      // Sidepods, their inside, and the dark body below them down to the floor.
      const roof = read(BASE.top, z), under = read(BASE.low, z), side = read(BASE.out, z), high = 1 - smooth(roof + 0.015, roof + 0.10, y);
      if (high > 0 && y > FLOOR_Y) {
        // Beside the vanes behind the front wheels only 2 cm of air lie between pod and vane. There the pod's side moves 34 mm at most and
        // the move ends within that air; what lifts the pod fades over its outer wall, what tucks it in ends before the wall: the vanes
        // stand as they were built.
        const vane = smooth(-0.22, 0.14, z), full = read(out, z), grow = full + (0.034 * Math.tanh(full / 0.034) - full) * smooth(-0.06, 0.16, z);
        const ends = smooth(HUB_R - 0.05, HUB_R + 0.22, z) * (1 - smooth(0.74, 0.86, z)), far = side + 0.075 + 2 * Math.abs(grow), wide = 1 - smooth(side + 0.012 - 0.009 * vane, far + (side + 0.021 - far) * vane, a);
        const edge = 1 - vane * smooth(side - 0.095, side - 0.005, a), lifted = ends * high * (1 - smooth(side + 0.012 - 0.060 * vane, far + (side + 0.018 - far) * vane, a));
        const inner = smooth(0.27, 0.42, a), v = Math.min(1, Math.max(0, (y - under) / (roof - under))), reach = Math.max(0.20, side - 0.34), k = Math.min(1, Math.max(0, (a - side + reach) / reach));
        const lift = read(low, z), all = ends * wide * high;
        const rise = lift * (1 - v) * Math.min(1, (y - FLOOR_Y) / Math.max(0.06, under - FLOOR_Y)) + (read(top, z) + read(tilt, z) * k * k) * v; // nothing at the floor
        dy += rise * inner * lifted;
        const pod = smooth(under - 0.03, under + 0.09, y);
        dx += (grow * k * pod - read(tuck, z) * smooth(0.22, 0.62, a) * (1 - pod) * smooth(FLOOR_Y, Math.max(FLOOR_Y + 0.07, under), y) * edge) * all;
        dz += (lipZ * smooth(0.05, 0.56, z) + lipR * (v - 0.5) * smooth(0.25, 0.585, z)) * inner * pod * lifted;
      }
    }
    if (boards !== 1 && a > 0.69 && z > 0.02 && z < 0.88 && y > FLOOR_Y && y < 0.34) {
      // The vanes behind the front wheels stand lower; their feet stay on the floor. Each vane goes down as a whole: the fade lies in
      // the air between the pod and the vanes (low down, where the pod is tucked in, further inboard), and behind the last vane.
      const inner = 0.69 + (Math.max(0.70, read(BASE.out, Math.min(z, 0.585))) - 0.688) * smooth(0.03, 0.10, y);
      dy += (boards - 1) * (y - FLOOR_Y) * smooth(inner, inner + 0.05, a) * smooth(0.02, 0.12, z) * (1 - smooth(0.80, 0.88, z)) * (1 - smooth(0.24, 0.34, y));
    }
    if (z < -0.26 && z > HUB_R && a < 0.52 && y > 0.05) {
      // Intake over the driver with the camera on it, engine cover, spine.
      const air = smooth(-0.26, -0.34, z) * smooth(-1.10, -0.62, z), mid = 1 - smooth(0.16, 0.24, a);
      if (air * mid > 0) {
        const up = smooth(0.46, 0.57, y) * air * mid;
        const high = Math.min(0.131, Math.max(-0.104, y - 0.672));
        dy += (airH - 1) * high * up;
        dx += (airW - 1 - airLow * high / 0.131) * Math.min(a, 0.124) * up;
      }
      const top = read(BASE.duct, z);
      dx += (read(cover, z) - 1) * Math.min(a, 0.33) * (1 - smooth(0.33, 0.52, a)) * smooth(-0.42, -0.76, z) * smooth(HUB_R + 0.04, HUB_R + 0.20, z) * smooth(0.06, 0.22, y) * (1 - 0.7 * air * smooth(0.50, 0.62, y));
      if (a < 0.16) dy += read(fin, z) * Math.min(1, Math.max(0, (y - top) / Math.max(0.02, read(BASE.fin, z) - top))) * (1 - smooth(0.03, 0.16, a));
    } else if (z < HUB_R - 0.10) {
      if (a > 0.553) dy -= cut * smooth(0.55, 0.715, y) * smooth(HUB_R - 0.30, HUB_R - 0.17, z); // endplate: its corner ahead of the partner's mark and of the moving flap
      else if (apart && a < 0.22) dx += apart * smooth(0.028, 0.065, a) * (1 - smooth(0.095, 0.22, a)) * smooth(0.335, 0.43, y) * (1 - smooth(0.56, 0.585, y)); // rear wing pylons lean apart or together above the tailpipe, which stays round
    }
    o[0] = x + (x < 0 ? -dx : dx);
    o[1] = y + dy;
    o[2] = z + dz;
    return dx !== 0 || dy !== 0 || dz !== 0;
  };
}

const E = 0.002, _o = [0, 0, 0], _a = [0, 0, 0], _b = [0, 0, 0], _c = [0, 0, 0];
/** Bends one point in car space with its normal; the normal turns with the local stretch. Results in out[0..5]. */
export function bendPoint(f, x, y, z, nx, ny, nz, out) {
  if (!f(x, y, z, _o)) { // the place may still tilt right at the edge of a bend, but there the slope is zero
    out[0] = x; out[1] = y; out[2] = z; out[3] = nx; out[4] = ny; out[5] = nz;
    return false;
  }
  f(x + E, y, z, _a); f(x, y + E, z, _b); f(x, y, z + E, _c);
  const ax = _a[0] - _o[0], ay = _a[1] - _o[1], az = _a[2] - _o[2], bx = _b[0] - _o[0], by = _b[1] - _o[1], bz = _b[2] - _o[2], cx = _c[0] - _o[0], cy = _c[1] - _o[1], cz = _c[2] - _o[2];
  const X = (by * cz - bz * cy) * nx + (cy * az - cz * ay) * ny + (ay * bz - az * by) * nz, Y = (bz * cx - bx * cz) * nx + (cz * ax - cx * az) * ny + (az * bx - ax * bz) * nz;
  const Z = (bx * cy - by * cx) * nx + (cx * ay - cy * ax) * ny + (ax * by - ay * bx) * nz, l = 1 / (Math.hypot(X, Y, Z) || 1);
  out[0] = _o[0]; out[1] = _o[1]; out[2] = _o[2]; out[3] = X * l; out[4] = Y * l; out[5] = Z * l;
  return true;
}

// Heights on the shared pod: the skin faces the road up to TURN_UNDER above its underside and the sky from TURN_OVER below its roof.
const TURN_UNDER = 0.095, TURN_OVER = 0.015, TITLE_CLEAR = 0.010, DRIVER_ROOM = 0.012;

/**
 * The line in the side view (z, y) where the paint of a pod with a raised underside ends, from the inlet to the tail; null for a
 * house whose pods reach down as on the shared car. The carbon below a pod is found by the way the skin faces (car.js, apexBelow),
 * and over a deep undercut that edge wanders with every facet. One drawn line above it gives the paint a clean end.
 */
export function podPaintLine(id) {
  const f = teamBend(id);
  if (!f || Math.max(...SHAPES[id].podLow) < 0.08) return null;
  const line = [], o = [0, 0, 0];
  for (let z = 0.56; z > HUB_R + 0.04; z -= 0.01) {
    f(read(BASE.out, z) - 0.10, read(BASE.low, z) + TURN_UNDER, z, o);
    line.push([z, o[1]]);
  }
  return line;
}
/**
 * The six cooling slots in the roof of each pod, on the left side: [x of the middle, z of the front edge, half width] for one house.
 * The paint draws them (car.js, apexGill), so they lie in the skin of every house's pod and are cut as cleanly as the panel gaps.
 */
export function gillSlots(id) {
  const f = teamBend(id), o = [0, 0, 0], out = [];
  for (let g = 0; g < 6; g++) {
    const z = -0.345 - 0.062 * g, x = read(BASE.out, z) - 0.215 + 0.010 * g;
    if (f) f(x, read(BASE.top, z), z, o); else { o[0] = x; o[2] = z; }
    out.push([o[0], o[2], 0.066 - 0.004 * g]);
  }
  return out;
}
const zonesMade = new Map();
/** Where the printed marks of a team go: moved and sized with the body below them, never bent. */
export function teamZones(id, zones) {
  const f = teamBend(id);
  if (!f) return zones;
  if (zonesMade.has(id)) return zonesMade.get(id);
  const side = {}, top = {}, o = [0, 0, 0];
  for (const [k, v] of Object.entries(zones.side)) side[k] = { ...v };
  for (const [k, v] of Object.entries(zones.top)) top[k] = { ...v };
  const T = side.title, at = [];
  for (let k = -4; k <= 4; k++) {
    const z = T.z + (k / 8) * T.len, x = read(BASE.out, z) - 0.004, m = read(BASE.mid, z), h = 0.32 * (read(BASE.top, z) - read(BASE.low, z));
    f(x, m, z, o); const dy = o[1] - m;
    f(x, m + h, z, o); const hi = o[1];
    f(x, m - h, z, o);
    at.push([z - T.z, dy, (hi - o[1]) / (2 * h)]);
  }
  const zz = at.reduce((s, q) => s + q[0] * q[0], 0), room = Math.min(1, ...at.slice(1, -1).map((q) => q[2]));
  T.y += at.reduce((s, q) => s + q[1], 0) / at.length;
  T.tilt += at.reduce((s, q) => s + q[0] * q[1], 0) / zz;
  T.cap *= room;
  T.len *= Math.max(0.75, Math.min(1, room * 1.12));
  // Where the flank turns under the pod the paint ends and the carbon begins (car.js, apexBelow). Over a raised underside that edge
  // comes up into the feet of the letters, so the name moves up until it stands clear of it, and is made smaller only if it then
  // reaches the turn of the roof.
  let foot = -1, head = 1;
  for (let k = -4; k <= 4; k++) {
    const z = T.z + (k / 8) * T.len, x = read(BASE.out, z) - 0.10, line = T.tilt * (z - T.z);
    f(x, read(BASE.low, z) + TURN_UNDER, z, o); foot = Math.max(foot, o[1] - line);
    f(x, read(BASE.top, z) - TURN_OVER, z, o); head = Math.min(head, o[1] - line);
  }
  foot += TITLE_CLEAR;
  if (T.y - T.cap / 2 < foot) {
    const cap = Math.min(T.cap, head - foot);
    T.len *= cap / T.cap;
    T.cap = cap;
    T.y = foot + cap / 2;
  }
  // The driver's name stands on the cockpit side just above the pod. A higher roof would hide it, and the roof's inner shoulder would
  // show it a second time: the name goes up with the roof as far as the cockpit's rim leaves room, and the tables keep the roof within that.
  const R = side.driver;
  let roof = 0;
  for (const z of [R.z - R.len / 2, R.z, R.z + R.len / 2]) { f(0.42, read(BASE.top, z), z, o); roof = Math.max(roof, o[1] - read(BASE.top, z)); }
  R.y += Math.min(DRIVER_ROOM, roof);
  const F = side.fin, tall = Math.min(0.125, SHAPES[id].fin[2]); // the mark grows with the fin, but stays behind the number
  F.y += tall * 0.55;
  F.cap *= 1 + 3 * tall;
  F.len *= 1 + 3 * tall;
  // A longer sponsor panel on a tall fin can wrap onto the trailing
  // fillet. Keep the aft end of its baseline forward of z = -1.185 m.
  F.z = Math.max(F.z, -1.185 + F.len * .55);
  // The front endplate rises with both the wing and its own lip.
  // Sample the two ends of the baseline on the curved wall (endplate_x
  // in ar01_hero.py). Only the change in height belongs in the side map.
  const plate = side.frontPlate;
  f(0.650, 0.080 - FW_DROP, plate.z - 0.10, o); const rear = o[1] - 0.080 + FW_DROP;
  f(0.620, 0.024 - FW_DROP, plate.z + 0.10, o); const front = o[1] - 0.024 + FW_DROP;
  plate.y += (rear + front) / 2;
  plate.tilt += (front - rear) / 0.20;
  const D = top.deck;
  f(D.x, read(BASE.top, D.z), D.z, o);
  D.x = o[0];
  D.cap *= Math.min(1, 1 + 2.2 * Math.min(0, read(row(POD_Z, SHAPES[id].podOut), D.z)));
  const made = { side, top };
  zonesMade.set(id, made);
  return made;
}
