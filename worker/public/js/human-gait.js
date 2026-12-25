/**
 * human-gait.js — what back, head and arms do while somebody walks or runs, measured on real people.
 *
 *   const O = new Float64Array(GAIT_N)
 *   carry(O, seed, ph, run, v)      seed 0..1: whose way of moving · ph: place in the stride, 0 where the left foot lands (gait.js)
 *                                   run 0..1 · v: speed for somebody of scale 1 [m/s]
 *   O[0..4]    back forward, sideways, turned, head nod, head turned: what the stride adds, around 0
 *   O[5..12]   left arm raised, spread, elbow, twist, right arm the same: what the stride adds, around 0
 *   O[13..20]  the same eight angles in the middle of the stride
 *
 * A sine for each arm looks like a toy: real arms swing unevenly, the elbow folds after the shoulder has gone ahead, and a runner carries his
 * elbows behind him, bent well past a right angle. Every table below is one person: the mean and three waves a stride for each joint, in
 * thousandths of a radian (mean, cos, sin, cos 2, sin 2, cos 3, sin 3), worked out from optical recordings of 33 strides at a walk and 12 at a
 * run. Turned left for right they are twenty people. The angles are those of crowd-life.js. The legs stay with gait.js, which they agree with.
 *
 * The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217.
 * (Carnegie Mellon University lets anybody use it, in products too; only the numbers measured on it are kept here.)
 */
const WALKS = [
  { v: 1.10, c: [50,-7,-4,16,-11,1,0,30,-31,0,1,3,3,-2,-2,63,-5,-2,-2,-6,3,235,5,9,-16,11,-1,6,-145,-19,-4,-2,-5,2,-8,-23,-123,-8,17,-14,-4,4,96,-62,2,7,-14,-3,4,472,-92,-42,12,-20,-5,-4,-79,-100,-34,-2,-32,2,7,56,90,5,16,-15,6,-7,22,36,-3,10,-6,2,-2,445,83,22,31,-31,0,9,-392,170,6,27,-78,-6,15] },
  { v: 1.31, c: [53,-2,11,17,-10,2,2,79,-23,-8,1,2,3,-1,-7,53,-2,-3,2,-4,3,250,-9,2,-20,9,-1,2,-133,-19,3,3,-3,2,-4,-27,-127,-19,15,-11,1,4,25,-55,-14,10,-12,-6,2,500,-122,-103,18,-8,-10,-7,-176,-119,-93,13,-73,-2,-5,-19,133,28,13,-21,5,-5,57,60,-3,15,-11,5,-2,538,118,55,37,-21,1,-2,-358,171,59,32,-77,0,-3] },
  { v: 1.40, c: [8,-4,-7,9,-2,0,-2,20,-19,-64,3,-2,8,-8,-9,38,-2,2,6,-6,22,134,7,2,-18,-31,2,6,-43,6,-13,-5,-5,7,-22,-104,-331,16,-2,-41,-20,22,42,-110,22,24,-5,-7,10,473,-379,-100,95,69,23,-24,-459,-574,-201,-27,-153,79,17,-99,328,-82,15,-47,33,-18,22,91,-22,31,5,8,-3,513,418,58,67,55,-44,17,-600,923,91,-186,-75,-47,-7] },
  { v: 1.25, c: [112,10,11,7,-7,1,3,23,-29,-14,-1,-11,4,-4,-6,47,12,-7,5,-6,19,267,-29,-6,-6,-5,1,3,-112,-38,7,8,3,1,-16,-22,-205,7,13,-4,-3,14,119,-42,8,10,-10,-5,5,543,-102,-55,14,-19,-8,6,175,-126,-69,-8,-103,-13,5,-190,97,20,8,-22,-2,-5,186,32,-2,4,-23,9,1,752,92,42,32,-44,12,-7,188,38,37,-8,-15,14,5] },
  { v: 1.08, c: [80,-15,4,14,4,1,1,82,-28,2,-1,4,4,-4,36,54,-8,4,5,-7,10,478,13,-45,-24,-20,-2,-2,-245,-26,8,1,-3,3,-5,-117,-48,-9,13,-3,-4,5,27,-51,-4,13,-5,-3,11,588,-67,-69,35,-5,-5,10,-178,-38,-77,16,-25,9,16,-31,70,-3,8,-9,5,-12,128,53,-15,4,-7,5,-8,540,123,31,24,-25,0,9,-463,146,11,18,-57,-1,8] },
  { v: 0.91, c: [24,-3,-12,9,-18,1,0,38,-23,-28,2,-6,4,-5,33,40,-2,-1,4,-6,1,599,-17,-32,-17,-5,-4,-13,-39,-12,-11,-4,-6,4,-2,-161,-77,55,4,-18,-9,1,42,-61,44,19,-2,-8,5,660,-141,48,25,-24,11,-4,-395,-136,36,2,-19,11,-3,-113,70,-24,14,-18,4,-2,92,33,-27,8,-14,6,-5,509,78,-15,15,-62,4,8,-309,90,15,8,-46,11,16] },
];
const RUNS = [
  { v: 2.95, c: [146,-22,15,-16,30,-1,7,34,-20,-22,1,-3,3,1,27,200,-52,0,2,-8,6,-2,28,-8,19,-31,0,-7,-182,-73,18,-1,-3,8,-8,-328,-230,230,-59,49,-21,-6,71,-13,-8,-3,-9,-8,20,1930,-1,101,-11,-94,19,-2,243,-66,29,-27,31,-17,23,-291,163,-197,-31,49,10,4,39,3,10,-11,-23,13,-14,1875,19,-76,-12,-85,6,2,247,84,-8,-16,12,17,-10] },
  { v: 3.13, c: [178,-27,28,-21,36,-1,10,94,-4,-38,1,-10,5,3,18,205,-26,1,15,-13,7,-16,24,-8,16,-31,-2,-12,-105,-122,17,-4,-13,15,-2,-318,-187,225,-74,50,-18,0,27,-2,-3,24,2,-11,13,1950,-15,218,-15,-73,0,5,162,-17,33,-12,1,-28,18,-383,228,-205,-42,40,17,0,103,15,-20,9,-9,23,-5,2087,48,-110,22,-89,5,0,181,75,-34,-4,2,19,-14] },
  { v: 2.34, c: [206,11,64,-20,40,8,24,23,-17,-39,-1,5,2,4,-84,148,-146,-38,-56,-15,-40,224,-9,-75,30,-71,-12,-29,133,-113,6,25,-5,7,-5,-353,-380,139,-58,18,-2,-19,289,19,-31,53,-7,-10,-2,1670,-97,38,85,-56,2,1,418,-222,34,25,-11,1,-11,-311,202,-51,-71,75,17,24,334,22,-41,9,7,8,5,1750,35,13,52,-41,-12,-1,403,189,37,-21,51,6,28] },
  { v: 2.43, c: [104,-20,41,-17,45,3,8,79,-10,-13,8,-2,9,4,94,193,-60,-8,11,-9,15,-15,-1,-38,6,-42,-2,-4,-82,-52,10,-1,-12,10,-10,-313,-144,169,-25,76,-10,6,59,17,13,19,14,-19,30,2026,15,83,17,-24,3,23,183,-75,56,6,36,-13,42,-332,137,-152,-21,57,17,0,86,8,-35,11,-14,24,-13,2161,12,-65,3,-50,-4,7,129,-17,24,-13,-9,8,-32] },
];
export const GAIT_N = 21;
export const WAYS = WALKS.length * 2, RUNNING = RUNS.length * 2; // both sides

const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const chance = (a, b) => { const v = Math.sin(a * 91.7 + b * 47.3 + 0.7) * 24634.6345; return v - Math.floor(v); };
const W = new Float64Array(6);
// where a channel comes from in somebody who is turned left for right: the arms change sides, sideways and turned change their sign
const FROM = [0, 1, 2, 3, 4, 9, 10, 11, 12, 5, 6, 7, 8], SIGN = [1, -1, -1, 1, -1, 1, 1, 1, 1, 1, 1, 1, 1];
const wave = (c, o) => (c[o + 1] * W[0] + c[o + 2] * W[1] + c[o + 3] * W[2] + c[o + 4] * W[3] + c[o + 5] * W[4] + c[o + 6] * W[5]) * 1e-3;

/** Which walk and which run somebody of this seed has: numbers below WAYS and RUNNING. */
export const wayOf = (seed) => Math.floor(chance(seed, 1) * WAYS), runOf = (seed) => Math.floor(chance(seed, 2) * RUNNING);

export function carry(O, seed, ph, run, v, way = wayOf(seed), ran = runOf(seed)) {
  const wk = WALKS[way >> 1], rn = RUNS[ran >> 1], n = Math.floor(ph), u = ph - n, e = u * u * (3 - 2 * u);
  // no two strides are the same: each arm goes a little farther one time and less the next
  const left = 0.9 + 0.2 * (chance(seed + n * 0.37, 3) * (1 - e) + chance(seed + (n + 1) * 0.37, 3) * e), right = 0.9 + 0.2 * (chance(seed + n * 0.37, 4) * (1 - e) + chance(seed + (n + 1) * 0.37, 4) * e);
  const far = clamp(v / wk.v, 0.2, 1.3), fast = clamp(0.5 + 0.5 * v / rn.v, 0.7, 1.2), body = Math.sqrt(far);
  for (let c = 0; c < GAIT_N; c++) O[c] = 0;
  for (let k = 0; k < 2; k++) {
    const m = (k ? ran : way) & 1, much = k ? run : 1 - run, T = k ? rn.c : wk.c;
    if (!(much > 0)) continue;
    const a = 2 * Math.PI * (u + 0.5 * m), c1 = Math.cos(a), s1 = Math.sin(a);
    W[0] = c1; W[1] = s1; W[2] = c1 * c1 - s1 * s1; W[3] = 2 * c1 * s1; W[4] = W[2] * c1 - W[3] * s1; W[5] = W[3] * c1 + W[2] * s1;
    for (let c = 0; c < 13; c++) {
      const o = (m ? FROM[c] : c) * 7, arm = c > 4, twist = c === 8 || c === 12, amp = (arm ? (k ? fast : far) * (c < 9 ? left : right) : k ? fast : body) * (twist && !k ? 0.4 : 1);
      O[c] += much * amp * (m ? SIGN[c] : 1) * wave(T, o);
      if (!arm) continue;
      const elbow = c === 7 || c === 11, spread = c === 6 || c === 10; // how far arms hang out depends on the clothes, not on the stride
      O[c + 8] += much * (spread ? k ? 0.17 : 0.11 : twist && !k ? 0.08 : T[o] * 1e-3 * (elbow && !k ? 0.55 + 0.45 * Math.min(1, far) : 1));
    }
  }
  return O;
}
