/**
 * crew-motion.js — how real rescue crews move, taken from film with motion capture (crew-motion-data.js, made by a program).
 *
 *   sway(P, "kneel", t, seed, much, arms)    adds to a pose what nobody can help while he waits, leans, kneels, lifts or pushes: the weight
 *                                            that shifts, the back that follows the hands, the head that looks up. Nothing is allocated.
 *   down(P, a, b, u)                         from standing onto the knees: the back goes first, one knee after the other, the back comes up again;
 *                                            with u from 1 to 0 up from them again
 *
 * The angles are those of crowd-life.js (20 channels, see crew-space.js). A loop holds only what differs from its own mean, so it goes with any
 * pose of its kind; hands that hold something are brought back to it by whoever moves them.
 */
import { LOOPS, WAYS_IN } from "./crew-motion-data.js";
import { CH } from "./crew-space.js";

const RATE = 12, HEADS = 5; // looks a second; channels below this one are back and head
const read = (s) => { const b = atob(s), d = new Int8Array(b.length); for (let i = 0; i < d.length; i++) d[i] = b.charCodeAt(i) << 24 >> 24; return d; };
const KINDS = {};
for (const k in LOOPS) KINDS[k] = LOOPS[k].map((c) => ({ n: c.n, w: c.ch.length, ch: Uint8Array.from(c.ch), amp: Float32Array.from(c.amp, (a) => a / 127), d: read(c.d) }));
export const SWAYS = Object.freeze(Object.keys(KINDS));

function add(P, c, t, much, arms) {
  let f = t * RATE % c.n; if (f < 0) f += c.n;
  const i = Math.floor(f), u = f - i, i0 = (i + c.n - 1) % c.n * c.w, i1 = i % c.n * c.w, i2 = (i + 1) % c.n * c.w, i3 = (i + 2) % c.n * c.w, D = c.d;
  // a curve through the looks (Catmull and Rom): twelve a second are enough for a body, but not for straight lines
  const a = u * (-0.5 + u * (1 - 0.5 * u)), b = 1 + u * u * (-2.5 + 1.5 * u), e = u * (0.5 + u * (2 - 1.5 * u)), g = u * u * (-0.5 + 0.5 * u);
  for (let k = 0; k < c.w; k++) { const q = c.ch[k], m = q < HEADS ? much : much * arms; if (m) P[q] += (D[i0 + k] * a + D[i1 + k] * b + D[i2 + k] * e + D[i3 + k] * g) * c.amp[k] * m; }
}

/** `kind` from SWAYS, `t` seconds, `seed` 0..1, `arms`: how much of it the arms take part in. */
export function sway(P, kind, t, seed, much = 1, arms = 1) {
  const L = KINDS[kind]; if (!L || !(much > 0)) return;
  const n = L.length, at = seed * 97.3; t = (t + at) * (0.92 + 0.16 * (seed * 7.31 % 1));
  if (n === 1) { add(P, L[0], t, much, arms); return; }
  // from one take to the next every ten seconds or so: nobody repeats himself while somebody watches
  const v = t / 9.7, i = Math.floor(v), x = Math.min(1, Math.max(0, (v - i - 0.75) / 0.25)), w = x * x * (3 - 2 * x), o = Math.floor(seed * 13);
  if (w < 1) add(P, L[((i + o) % n + n) % n], t, much * (1 - w), arms);
  if (w > 0) add(P, L[((i + 1 + o) % n + n) % n], t, much * w, arms);
}

const K = WAYS_IN.kneel, N = K.HL.length - 1, LEG = [[CH.HL, K.HL], [CH.KL, K.KL], [CH.HR, K.HR], [CH.KR, K.KR]], BACK = [[CH.SB, K["SB+"], 1], [CH.SR, K["SR+"], 0.6], [CH.SY, K["SY+"], 0.6], [CH.HP, K["HP+"], 0.6]];
const look = (d, u) => { const f = Math.min(1, Math.max(0, u)) * N, i = Math.min(N - 1, Math.floor(f)); return d[i] + (d[i + 1] - d[i]) * (f - i); };
/** Does this change of pose lead from standing onto a knee (1), up from it (-1), or neither (0)? */
export function knees(a, b) {
  const la = Math.max(a[CH.KL], a[CH.KR]), lb = Math.max(b[CH.KL], b[CH.KR]);
  return la < 0.8 && lb > 1.35 ? 1 : la > 1.35 && lb < 0.8 ? -1 : 0;
}
/** Legs and back of P, between the poses a (standing) and b (kneeling); u: 0 standing, 1 down. */
export function down(P, a, b, u) {
  for (const [c, d] of LEG) P[c] = a[c] + (b[c] - a[c]) * look(d, u);
  for (const [c, d, m] of BACK) P[c] += look(d, u) * m;
}
