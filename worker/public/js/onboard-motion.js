// How Formula 1 drivers move their head and hands in the cockpit, measured picture by picture on laps of two drivers (2016 and 2022,
// 5,270 pictures) filmed from the driver's eye. Only the numbers are used.
//   wheel turned by      13 deg   32 deg   62 deg
//   head tilts inwards   3.1      6.0      7.0 deg     (at the same moment; both drivers alike)
//   eyes turn inwards    2.8      6.6      8.5 deg     (up to 0.4 s before the hands; the drivers differ by half)
// The hands stay at nine and three: the tightest corners took about 75 deg. The forearms point almost straight down, 12 deg outwards.
// On the straights a thumb wanders by 4 to 5 mm and reaches for a button every 2 to 4 s; between two reaches it lies still.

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
 * a jump in time (a seek) puts it on the recording at once. Angles in rad, time in s.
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

const ramp = (x) => { const u = Math.max(0, Math.min(1, x)); return u * u * (3 - 2 * u); };
const curve = (deg, most, soft) => Math.sign(deg) * most * (1 - Math.exp(-Math.abs(deg) / soft)) * (Math.PI / 180);
/** Tilt of the head into the corner, rad, for a wheel turned by deg (sign kept: + = left). */
export const headLean = (deg) => curve(deg, 7.4, 21);
/** Turn of the eyes into the corner, rad. */
export const headLook = (deg) => curve(deg, 9.4, 30);

// The two above are what a camera on the helmet sees. The view of the game is what the driver perceives (seat-body.js):
/**
 * How far the view turns into a bend, rad, for the wheel that the bend ahead is going to need (deg, + = left) at a speed in m/s.
 * At speed the bend lies in the middle of the picture anyway, and a view that turned would only slide wheel, mirrors and halo
 * across it from side to side: from 160 km/h the cockpit stands still. In a hairpin the exit lies outside the picture, and there
 * a turn of two degrees is enough to see it.
 */
export const gazeInto = (deg, speed) => curve(deg, 2.6, 34) * (1 - ramp((speed * 3.6 - 100) / 60));
/** The stretch of road the eyes are on: from about a second ahead to two, m. The turn of the view settles in half a second, so it leads the car by as much. */
export const gazeFrom = (speed) => Math.max(10, speed * 0.75);
export const gazeTo = (speed) => Math.max(26, speed * 1.65);

const LEAN_KEPT = 0.15, LEAN_RAW = 0.5, LEAN_MOST = 0.07; // shares of the car's lean, and rad: 4 deg
/**
 * How far to turn the drawn car back about its long axis, rad, when it is seen from its own seat. lean: the car against the road,
 * bank: the road against the world, rad, right side down; steady: how still the horizon is to be, 0 to 1.
 * On springs and tyres the car leans outwards by a degree for each g. The driver is strapped into it and does not perceive that;
 * in the picture it rocked either the horizon or, with a steady horizon, wheel, mirrors and halo by 3 degrees each way in a fast
 * left-right. So the seat shows a quarter of it, and a part of a banked
 * road goes into the lean as well, as when the springs give way on it. In a roll-over the car turns as it does.
 */
export const leanTaken = (lean, bank, steady) => {
  const most = LEAN_MOST * Math.max(0, Math.min(1, (0.8 - Math.abs(lean)) / 0.3));
  return Math.max(-most, Math.min(most, lean * (1 - LEAN_KEPT - LEAN_RAW * (1 - steady)) + 0.5 * steady * steady * bank));
};

/** How much a track bends between two places ahead of a station, rad/m, + = left. `step`: metres from one station to the next. */
export function bendAhead(track, step, station, from, to) {
  const first = Math.round(from / step), last = Math.max(first + 2, Math.round(to / step));
  const a = track.tangent[(station + first) % track.S], b = track.tangent[(station + last) % track.S];
  return Math.max(-0.08, Math.min(0.08, Math.atan2(a[2] * b[0] - a[0] * b[2], a[0] * b[0] + a[2] * b[2]) / (to - from)));
}

/**
 * How a resting thumb lies at time t (s): rad about its knuckle, + = towards the middle of the wheel. It keeps still for
 * six to eight seconds, then settles a millimetre or two further along the rubber, each hand at its own moment. (A thumb
 * that keeps moving by the measured 4 to 5 mm looks like one that has lost its hold; a real one only moves to press.)
 */
export function thumbRest(t, side) {
  const slot = side > 0 ? 6.3 : 7.9, n = Math.floor(t / slot), u = Math.min(1, (t / slot - n) * slot / 0.4);
  const at = (k) => { const h = Math.sin(k * 91.7 + (side > 0 ? 0 : 31.4)) * 43758.5453; return (h - Math.floor(h) - 0.5) * 0.06; };
  return at(n - 1) + (at(n) - at(n - 1)) * u * u * u * (10 - 15 * u + 6 * u * u);
}

const WHEELBASE = 3.6, FULL = 30; // m, deg of the front wheels at full lock
/** Wheel angle, deg, that a bend of this curvature (1/m, + = left) is going to need: the eyes go there first. */
export const wheelForBend = (curvature) => heldRim((Math.atan(WHEELBASE * curvature) * (180 / Math.PI) * 1.25) / FULL);
