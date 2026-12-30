// How Formula 1 drivers move their head and hands in the cockpit, measured picture by picture on laps of two drivers (2016 and 2022,
// 5,270 pictures) filmed from the driver's eye. Only the numbers are used.
//   wheel turned by      13 deg   32 deg   62 deg
//   head tilts inwards   3.1      6.0      7.0 deg     (at the same moment; both drivers alike)
//   eyes turn inwards    2.8      6.6      8.5 deg     (up to 0.4 s before the hands; the drivers differ by half)
// The hands stay at nine and three: the tightest corners took about 75 deg. The forearms point almost straight down, 12 deg outwards.
// On the straights a thumb wanders by 4 to 5 mm and reaches for a button every 2 to 4 s.

export const gearLabel = gear => gear === 0 ? "R" : String(gear ?? 1);

export function forwardVelocity(velocity, quat) {
  const [x, y, z, w] = quat;
  return velocity[0] * 2 * (x * z + y * w) + velocity[1] * 2 * (y * z - x * w)
    + velocity[2] * (1 - 2 * (x * x + y * y));
}

// The kernel reports a speed magnitude. Sign the display only when the
// velocity points behind the car in R. Older replays only saved the gear.
export function signedSpeed(speed, gear, velocity, quat) {
  if (gear !== 0 || !speed) return speed;
  if (!velocity || !quat) return -speed;
  const forward = forwardVelocity(velocity, quat);
  return forward < 0 ? -speed : speed;
}

const DIRECT = 225, FREE = 0.3, REST = 26; // deg per full steer, up to which steer it is direct, deg left beyond that
/**
 * Angle of the drawn wheel, deg, for a steer of -1 to 1 when no real wheel is held: a hairpin takes about 75, as measured. It stops
 * short of 98, where the drawn hands would change their grip: on the measured lap neither hand ever let go.
 */
export const heldRim = (steer) => {
  const x = Math.min(1, Math.abs(steer));
  return Math.sign(steer) * (x <= FREE ? x * DIRECT : FREE * DIRECT + REST * (1 - Math.exp(((FREE - x) * DIRECT) / REST)));
};
/** The same, or one to one with the real wheel on the desk. */
export const rimDeg = (steer, device, wheelLockDeg) => (device === "wheel" ? steer * wheelLockDeg : heldRim(steer));

const QUICK = 11, FASTEST = 12.5; // 1/s: settles in about 0.2 s; rad/s: 720 deg/s, as fast as hands turn a wheel
/**
 * The drawn wheel of a recorded lap. A lap driven from keys or by the house driver steers in steps, which hands on a
 * wheel cannot do: the drawn wheel follows without overshoot and no faster than hands turn. state = [angle, speed, time];
 * a jump in time (a seek) puts it on the recording at once. Returns the angle in the unit of `target`.
 */
export function steadyRim(state, target, time) {
  let dt = time - state[2];
  state[2] = time;
  if (!(dt >= 0) || dt > 0.25) { state[0] = target; state[1] = 0; return target; }
  for (; dt > 1e-6; dt -= 0.02) {
    const step = Math.min(dt, 0.02);
    state[1] = Math.max(-FASTEST, Math.min(FASTEST, state[1] + (QUICK * QUICK * (target - state[0]) - 2 * QUICK * state[1]) * step));
    state[0] += state[1] * step;
  }
  return state[0];
}

const curve = (deg, most, soft) => Math.sign(deg) * most * (1 - Math.exp(-Math.abs(deg) / soft)) * (Math.PI / 180);
/** Tilt of the head into the corner, rad, for a wheel turned by deg (sign kept: + = left). */
export const headLean = (deg) => curve(deg, 7.4, 21);
/** Turn of the eyes into the corner, rad. */
export const headLook = (deg) => curve(deg, 9.4, 30);

const THUMB = 0.05, bump = (x) => (x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * x) ** 2);
/** A thumb at time t (s): out[0] = angle along the face of the wheel, rad, + = towards its middle; out[1] = how far it is on its way to a button, 0-1. */
export function thumbAt(t, side, out) {
  const p = side > 0 ? 0 : 2.4, wander = (0.0052 * Math.sin(t * 1.7 + p) + 0.0034 * Math.sin(t * 3.9 + 2 * p + 1) + 0.0018 * Math.sin(t * 7.3 + p + 4)) / THUMB;
  const slot = side > 0 ? 2.6 : 3.2, n = Math.floor(t / slot), h = Math.sin(n * 91.7 + p * 13.1) * 43758.5453, r = h - Math.floor(h); // one reach a slot, at its own moment
  out[1] = bump((t - (n + 0.1 + 0.55 * r) * slot) / (0.45 + 0.35 * r));
  out[0] = wander + (0.014 / THUMB) * out[1];
  return out;
}

const WHEELBASE = 3.6, FULL = 30; // m, deg of the front wheels at full lock
/** Wheel angle, deg, that a bend of this curvature (1/m, + = left) is going to need: the eyes go there first. */
export const wheelForBend = (curvature) => heldRim((Math.atan(WHEELBASE * curvature) * (180 / Math.PI) * 1.25) / FULL);
