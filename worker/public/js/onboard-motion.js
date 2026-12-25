// How a Formula 1 driver's head and hands move in the cockpit, measured on one flying lap (122 s, 3,650 pictures) filmed from the
// driver's eye: angle of the wheel, tilt and turn of the head against the cockpit, picture by picture. Only the numbers are used.
//   wheel turned by      13 deg   32 deg   62 deg
//   head tilts inwards   3.1      5.4      7.0 deg     (at the same moment)
//   eyes turn inwards    3.6      7.3      10.7 deg    (0.43 s before the hands; the lens is an estimate)
// The hands stay at nine and three: the tightest corners took about 75 deg.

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

const curve = (deg, most, soft) => Math.sign(deg) * most * (1 - Math.exp(-Math.abs(deg) / soft)) * (Math.PI / 180);
/** Tilt of the head into the corner, rad, for a wheel turned by deg (sign kept: + = left). */
export const headLean = (deg) => curve(deg, 7.3, 24);
/** Turn of the eyes into the corner, rad. */
export const headLook = (deg) => curve(deg, 13, 38);

const WHEELBASE = 3.6, FULL = 30; // m, deg of the front wheels at full lock
/** Wheel angle, deg, that a bend of this curvature (1/m, + = left) is going to need: the eyes go there first. */
export const wheelForBend = (curvature) => heldRim((Math.atan(WHEELBASE * curvature) * (180 / Math.PI) * 1.25) / FULL);
