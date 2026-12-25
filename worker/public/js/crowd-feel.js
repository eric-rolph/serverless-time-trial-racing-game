/**
 * crowd-feel.js — grief, joy, nerves and relief of the people who watch: whole movements, not one pose held (crowd-feel-data.js).
 *
 *   feel(P, "knees", t, seed)   writes the pose of somebody t seconds after it took hold of them. Nothing is allocated.
 *   FEELS                       knees: sinks onto both knees, face in the hands · sob: stands and weeps · joy: jumps with both arms up ·
 *                               letdown: arms thrown up, dropped again · nerves: hands before the mouth, from one foot to the other ·
 *                               awe: a hand on the head, one at the chest �
 *                               relief: bent over the knees, then up again, a hand on the heart
 *   feelTime(kind)              seconds it takes at least; the ones that last go on for as long as they are asked for
 *
 * The clips know nothing of faces: hands that belong on one are brought there here, with the angles crowd-life.js uses for them.
 */
import { TAKES, CHANNELS } from "./crowd-feel-data.js";

const RATE = 12, W = CHANNELS.length;
const SB = 0, HP = 3, HY = 4, LR = 5, LA = 6, LE = 7, RR = 8, RA = 9, RE = 10, BOB = 15, LT = 18, RT = 19;
const T = {};
for (const k in TAKES) { const o = TAKES[k], s = atob(o.d), d = new Uint8Array(s.length); for (let i = 0; i < d.length; i++) d[i] = s.charCodeAt(i); T[k] = { n: o.n, a: o.a, b: o.b, lo: Float32Array.from(o.lo), by: Float32Array.from(o.hi, (h, i) => (h - o.lo[i]) / 255), d }; }
export const FEELS = Object.freeze(Object.keys(T));
export const feelTime = (kind) => T[kind] ? T[kind].n / RATE : 0;

const smooth = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
const to = (P, k, v, w) => { P[k] += (v - P[k]) * w; };
/** Both hands over the face. */
function face(P, w) { to(P, LR, 1.22, w); to(P, RR, 1.22, w); to(P, LA, -0.12, w); to(P, RA, -0.12, w); to(P, LE, 2.35, w); to(P, RE, 2.35, w); to(P, LT, 0.55, w); to(P, RT, 0.55, w); }

export function feel(P, kind, t, seed = 0) {
  const c = T[kind]; if (!c) return;
  const pace = 0.9 + 0.2 * (seed * 5.77 % 1); t = Math.max(0, t) * pace;
  let f = t * RATE;
  if (c.b > c.a && f > c.b) { const L = c.b - c.a, q = (f - c.b) % (2 * L); f = q < L ? c.b - q : c.a + q - L; } // there and back: no seam
  f = Math.min(f, c.n - 1.001);
  const i = Math.floor(f), u = f - i, i0 = Math.max(0, i - 1) * W, i1 = i * W, i2 = (i + 1) * W, i3 = Math.min(c.n - 1, i + 2) * W, D = c.d;
  const a = u * (-0.5 + u * (1 - 0.5 * u)), b = 1 + u * u * (-2.5 + 1.5 * u), e = u * (0.5 + u * (2 - 1.5 * u)), g = u * u * (-0.5 + 0.5 * u);
  for (let k = 0; k < W; k++) P[CHANNELS[k]] = c.lo[k] + (D[i0 + k] * a + D[i1 + k] * b + D[i2 + k] * e + D[i3 + k] * g) * c.by[k];
  const s = seed * 40;
  switch (kind) {
    case "knees": { // the breath catches, the back shakes with it, and now and then the head comes up
      const w = smooth(0, 0.7, t), q = smooth(2.2, 3.2, t), sob = Math.max(0, Math.sin(t * 0.9 + s)), up = smooth(0.8, 1, Math.sin(t * 0.37 + s * 0.7)) * q;
      face(P, w * (1 - 0.35 * up)); P[HP] = 0.42 * w - 0.5 * up; P[SB] += 0.16 * q + 0.03 * sob * q * Math.sin(t * 12); P[HY] = 0.05 * Math.sin(t * 1.1 + s);
      break;
    }
    case "sob": {
      const w = smooth(0.1, 0.9, t), sob = 0.4 + 0.6 * Math.max(0, Math.sin(t * 1.1 + s));
      face(P, w); P[HP] = 0.42 * w; P[SB] += 0.16 * w + 0.03 * sob * Math.sin(t * 12.5); P[HY] = 0.07 * Math.sin(t * 1.3 + s);
      break;
    }
    case "joy": {
      const on = smooth(0.3, 0.8, t), hop = Math.abs(Math.sin(t * 5.4 + s)); // off the ground again and again
      const pump = 0.5 + 0.5 * Math.sin(t * 5.4 * 2 + s); // both fists, on the way up
      for (let q = 0; q < 2; q++) { const o = q ? RR : LR; P[o] = 0.1 + (2.35 + 0.42 * pump) * on; P[o + 1] = 0.12 + 0.24 * on; P[o + 2] = 0.3 + (0.75 - 0.6 * pump) * on; P[q ? RT : LT] = 0.15; }
      P[BOB] = 0.11 * on * hop * hop; P[HP] = -0.24 * on; P[HY] = 0.18 * Math.sin(t * 2.3 + s);
      break;
    }
    case "awe": { // one hand on the head, the other at the chest, and the eyes stay on it
      const w = smooth(0.1, 0.7, t);
      to(P, LR, 2.55, w); to(P, LA, 0.62, w); to(P, LE, 1.95, w); to(P, LT, 1.1, w); to(P, RR, 0.6, w); to(P, RA, -0.1, w); to(P, RE, 1.95, w); to(P, RT, 0.95, w);
      P[HP] = -0.1 * w; P[HY] = 0.11 * Math.sin(t * 1.2 + s) * smooth(1.2, 2.4, t);
      break;
    }
    case "letdown": P[HP] = -0.16 * (1 - smooth(2.8, 3.8, t)) + 0.34 * smooth(3.2, 4.3, t); P[HY] = 0.26 * smooth(3, 3.6, t) * Math.sin(t * 5); break; // looks up, then down, shaking the head
    case "nerves": { // hands folded before the mouth, up on the toes to see more
      to(P, LR, 0.92, 1); to(P, RR, 0.92, 1); to(P, LA, -0.16, 1); to(P, RA, -0.16, 1); to(P, LE, 2.28, 1); to(P, RE, 2.28, 1); to(P, LT, 0.62, 1); to(P, RT, 0.62, 1);
      P[SB] += 0.10 + 0.05 * Math.sin(t * 0.8 + s); P[1] += 0.05 * Math.sin(t * 1.25 + s); P[HP] = 0.04; P[HY] = 0.16 * Math.sin(t * 0.7 + s * 1.3);
      break;
    }
    case "relief": { // hands on the knees, a long breath, up again with a hand on the heart
      const low = 1 - smooth(1.5, 2.5, t), hold = smooth(2.2, 3, t);
      to(P, SB, 0.86, low); to(P, LR, 0.98, low); to(P, RR, 0.98, low); to(P, LA, 0.08, low); to(P, RA, 0.08, low); to(P, LE, 0.16, low); to(P, RE, 0.16, low); to(P, 11, 0.42, low); to(P, 13, 0.4, low); to(P, 12, 0.62, low); to(P, 14, 0.6, low);
      P[HP] = 0.30 * low - 0.22 * hold * (1 - smooth(3.4, 4, t)); to(P, RR, 0.62, hold); to(P, RA, -0.1, hold); to(P, RE, 1.95, hold); to(P, RT, 0.95, hold);
    }
  }
}
