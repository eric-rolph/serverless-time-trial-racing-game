// Finger motion for hands whose wrist path is authored in the medical scene.
// Angles follow crew-figures.js. Keep one output per glove so the near model
// and the simple crowd shader read the same pose, even after a cut.
import { HANDS } from "./crew-figures.js";
import { inForearm } from "./crew-space.js";

const clip = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
const smooth = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
const aim = new Float64Array(3);
const goal = new Float64Array(5);
// Rest the fingers against the leg, leaving the thumb open beside it.
const SUPPORT = [HANDS.FLAT[0], HANDS.FLAT[1], 0.03, -0.06, -0.47];

function cup(p, side, center, out) {
  const v = inForearm(p.P, side, p.x, p.y, p.z, p.yaw, p.scale, center, aim);
  // The contact point is 55 mm along the palm from the model's wrist.
  // Roll the forearm to face the shell, then bend the hand so the point
  // nearest the centre falls on the palm. Bound both angles. When reaching
  // straight into the helmet, avoid a flip across the forearm axis.
  const x = -side * v[0], y = -v[1] - 0.235, z = -v[2];
  const turn = clip(Math.atan2(z, Math.max(0.029, x)), -1.40, 1.49);
  const run = Math.max(0.018, Math.cos(turn) * x + Math.sin(turn) * z);
  const bend = Math.atan2(y, run) - Math.asin(Math.min(0.90, 0.055 / Math.hypot(run, y)));
  const contact = 1 - smooth((Math.hypot(x, y, z) - 0.155) / 0.09);
  out[0] = turn;
  // Allow wrist extension over the crown. Open the fingers first
  // when a straight reach would fold the tips into the visor.
  out[1] = clip(bend, -0.38, 1.24);
  const open = smooth((bend - 0.66) / 0.34);
  out[2] = (0.08 + 0.21 * contact) * (1 - open);
  out[3] = (0.07 + 0.17 * contact) * (1 - open);
  out[4] = 0.17 + 0.14 * contact;
}

export function glovePose(p, i, shape, center) {
  const h = p.hands[i], out = h.glove, t = h.t;
  const side = i ? -1 : 1;
  if (center) cup(p, side, center, goal);
  else if (shape === "SUPPORT") goal.set(SUPPORT);
  else goal.set(HANDS[shape] ?? HANDS.LOOSE);

  if (!h.on && shape === "LOOSE") {
    const reach = p.P[i ? 8 : 5] + 0.55 * p.P[i ? 10 : 7];
    const flex = clip(reach, -0.6, 0.9);
    const carry = Math.min(1, p.v / 1.9);
    goal[0] += 0.18 * flex + 0.06 * side * (p.seed - 0.5);
    goal[1] += 0.06 * flex;
    goal[2] += 0.12 * carry + 0.05 * p.seed;
    goal[3] += 0.14 * carry - 0.04 * flex;
    goal[4] += 0.06 * carry;
  }
  // Release a handle before moving the arm away. The fingers lead off
  // the old contact and wrap round the new one only as the reach finishes.
  const hold = h.on && (shape === "GRIP" || shape === "WORK");
  for (let j = 0; j < 5; ++j) {
    let next = goal[j];
    if (h.posed && t < 1) {
      const start = h.opening[j];
      if (j < 2) next = start + (next - start) * smooth(t / 0.92);
      else if (hold) {
        const open = start + (HANDS.LOOSE[j] - start) * smooth(t / 0.36);
        next = open + (next - open) * smooth((t - (j === 3 ? 0.61 : 0.52)) / (j === 3 ? 0.39 : 0.48));
      } else next = start + (next - start) * smooth(t / (h.on ? 0.82 : 0.46));
    }
    const limit = (j < 2 ? (center ? 7.2 : 5.5) : 9.5) * p.dt;
    out[j] = h.posed ? out[j] + clip(next - out[j], -limit, limit) : next;
  }
  h.posed = true;
  return out;
}
