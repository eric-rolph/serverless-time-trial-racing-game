// Incident sound: crashes, the things they wreck, and the crews and camps working beside the track.
// Runs in AudioWorklets ("ar01-crash", "ar01-trackside") and as plain JS (tests).
//
//   CrashSynth      The body of a crash is noise in 18 bands that rises and falls as real crashes were measured to
//                   (crash-shapes.js): nearly full level for a tenth of a second and more, even from the lowest
//                   bass to 2 kHz, and hardly a clean tone anywhere. Low, middle and high bands come from
//                   different recordings each time, stretched and shaken a little, so no two hits are alike.
//                   On top come "grains", short bursts of noise for single cracks, and whatever the struck
//                   object is made of (rail, masonry, RV skin, tent cloth, bleacher tubes ...).
//                   Nothing here may whistle, chime or slide in pitch: that is what makes a crash a cartoon.
//   TracksideSynth  Eight mono voices for sirens, diesels, fire, extinguishers, cranes, reversing beepers,
//                   brooms, grills, hand clapping and a camp radio. Every kind is a small physical model.
//
// Everything is allocated once in the constructors. Control work happens every 32 samples on a grid fixed to
// the synth's own clock, so the result does not depend on the block size. Strictly finite, exact 0 at rest.

import { BANDS, HIGHEST, LOWEST, MOMENTS, SHAPES, SPANS } from "./crash-shapes.js";

const TWO_PI = Math.PI * 2;
const CHUNK = 32;
const NOISE_LEN = 1 << 16;
const NOISE_MASK = NOISE_LEN - 1;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const num = (v, fb = 0) => (Number.isFinite(v) ? v : fb);
const lerp = (a, b, k) => a + (b - a) * k;
const fadeIn = (x, lo, hi) => { const k = clamp((x - lo) / (hi - lo), 0, 1); return k * k * (3 - 2 * k); };

/** Seeded white noise shared by every grain, each reading it from its own place. */
function makeNoise(seed) {
  const buf = new Float32Array(NOISE_LEN);
  let s = seed >>> 0;
  for (let i = 0; i < NOISE_LEN; i++) {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    buf[i] = (s >>> 0) / 2147483648 - 1;
  }
  return buf;
}

class Rng {
  constructor(seed) { this.s = (seed >>> 0) || 1; }
  seed(v) { this.s = (Math.imul(v | 1, 0x9e3779b1) ^ 0x5bf03635) >>> 0 || 1; this.u(); this.u(); }
  u() {
    let x = this.s;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.s = x >>> 0;
    return this.s / 4294967296;
  }
  r(lo, hi) { return lo + (hi - lo) * this.u(); }
  /** Log-uniform: pitches spread evenly over octaves. */
  f(lo, hi) { return lo * Math.pow(hi / lo, this.u()); }
}

/** Two-pole band-pass (0 dB peak) or low-pass, allocation-free. */
class Biquad {
  constructor() { this.b0 = 0; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0; this.z1 = 0; this.z2 = 0; }
  reset() { this.z1 = this.z2 = 0; }
  band(hz, q, sr) {
    const w = (TWO_PI * clamp(hz, 18, sr * 0.44)) / sr;
    const al = Math.sin(w) / (2 * clamp(q, 0.2, 60));
    const a0 = 1 + al;
    this.b0 = al / a0; this.b1 = 0; this.b2 = -this.b0;
    this.a1 = (-2 * Math.cos(w)) / a0; this.a2 = (1 - al) / a0;
    return this;
  }
  low(hz, q, sr) {
    const w = (TWO_PI * clamp(hz, 18, sr * 0.44)) / sr;
    const al = Math.sin(w) / (2 * clamp(q, 0.2, 20)), c = Math.cos(w);
    const a0 = 1 + al;
    this.b0 = ((1 - c) * 0.5) / a0; this.b1 = (1 - c) / a0; this.b2 = this.b0;
    this.a1 = (-2 * c) / a0; this.a2 = (1 - al) / a0;
    return this;
  }
  tick(x) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

// ------------------------------------------------------------------------------------- measured crashes

/** The measured shapes as loudness 0..1 per moment and band, each scaled so that its loudest 100 ms have the power 1. */
const MEASURED = {};
for (const name in SHAPES) {
  const raw = decode64(SHAPES[name]), t = new Float32Array(MOMENTS * BANDS);
  for (let i = 0; i < t.length; i++) { const v = i & 1 ? raw[i >> 1] & 15 : raw[i >> 1] >> 4; t[i] = v ? Math.pow(10, (v - 15) * 0.15) : 0; }
  let most = 0;
  for (let m = 0; m + 20 <= 48; m++) { let p = 0; for (let i = m * BANDS; i < (m + 20) * BANDS; i++) p += t[i] * t[i]; most = Math.max(most, p / 20); }
  const k = 1 / Math.sqrt(most);
  for (let i = 0; i < t.length; i++) t[i] *= k;
  MEASURED[name] = t;
}
/** atob() does not exist in an AudioWorklet. */
function decode64(s) {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", out = new Uint8Array(Math.floor(s.length * 0.75));
  let n = 0, bits = 0, o = 0;
  for (let i = 0; i < s.length; i++) {
    const v = abc.indexOf(s[i]);
    if (v < 0) break;
    bits = (bits << 6) | v; n += 6;
    if (n >= 8) { n -= 8; out[o++] = (bits >> n) & 255; }
  }
  return out;
}
/** Where on the list of moments a time lies, with the fraction to the next one; past the end: MOMENTS. */
function momentAt(t) {
  let from = 0;
  for (let i = 0; i < SPANS.length; i++) {
    const n = SPANS[i][0], d = SPANS[i][1];
    if (t < n * d) return from + t / d;
    t -= n * d; from += n;
  }
  return MOMENTS;
}
const MEASURED_SEC = SPANS.reduce((a, s) => a + s[0] * s[1], 0);
const BAND_HZ = Array.from({ length: BANDS }, (_, b) => LOWEST * Math.pow(HIGHEST / LOWEST, (b + 0.5) / BANDS));
const BAND_Q = 1 / (Math.pow(HIGHEST / LOWEST, 0.5 / BANDS) - Math.pow(HIGHEST / LOWEST, -0.5 / BANDS));
const MAX_BODIES = 6;
/** What comes back from the ground, the wall and the stands: after how long [s], how loud on the left and on the right. The last one goes round again. */
const ECHOES = [[0.009, 0.26, 0.20], [0.021, 0.15, 0.24], [0.043, 0.22, 0.10], [0.071, 0.09, 0.18], [0.118, 0.14, 0.08], [0.187, 0.06, 0.12], [0.291, 0.09, 0.07]];
const ECHO_SEC = 2.6, ECHO_ROUND = 0.26;

function makeBody() {
  return {
    on: false, bus: 0, wait: 0, t: 0, stretch: 1, amp: 0, low: null, mid: null, high: null, bright: false, gL: 1, gR: 1, p: 0, crack: 0,
    tilt: new Float32Array(BANDS), shake: new Float32Array(BANDS).fill(1), was: new Float32Array(BANDS), left: new Int32Array(BANDS),
    b0: new Float64Array(BANDS), a1: new Float64Array(BANDS), a2: new Float64Array(BANDS), z: new Float64Array(BANDS * 4),
  };
}

// ---------------------------------------------------------------------------------------------- crashes

// Mode ratios and relative loudness of the bodies that ring when struck
const TUBE_MODES = [1, 2.756, 5.404, 8.933];          // free tube: scaffolding, poles, flag masts
const SHEET_MODES = [1, 1.52, 2.27, 3.26, 4.61, 6.28]; // buckled sheet: dense and inharmonic
const RAIL_MODES = [148, 312, 505, 748, 1010, 1495, 2110, 2680, 3590];
const LID_MODES = [418, 694, 1127, 1783, 2510];

// Grain recipes: what one small contact inside a crash sounds like
const G = Object.freeze({
  CARBON: 0, SHEET: 1, PLATE: 2, TUBE: 3, GLASS: 4, WOOD: 5, STONE: 6, CROCKERY: 7, PAN: 8, PLASTIC: 9,
  RUBBER: 10, BOLT: 13, LINK: 14, FLAP: 15, THUD: 16, LEAF: 17, LID: 18, RIP: 19,
});

// What was hit
const S = Object.freeze({
  CONCRETE: 0, RAIL: 1, TYRES: 2, TREE: 3, ROCK: 4, FOAM: 5, PLASTIC: 6, RV: 7, TRUCK: 8, VEHICLE: 9, TENT: 10,
  TABLE: 11, GRILL: 12, BOOTH: 13, STAND: 14, FENCE: 15, SIGN: 16, RESTROOM: 17, TOWER: 18, CAR: 19, GROUND: 20,
});

const TAGS = new Map(Object.entries({
  concrete: S.CONCRETE, wall: S.CONCRETE, pit_wall: S.CONCRETE, building: S.CONCRETE,
  armco: S.RAIL, rail: S.RAIL, guardrail: S.RAIL, barrier: S.RAIL, steel: S.RAIL,
  tyres: S.TYRES, tires: S.TYRES, tyre_stack: S.TYRES, rubber: S.TYRES,
  tree: S.TREE, wood: S.TREE, rock: S.ROCK, boulder: S.ROCK,
  foam_board: S.FOAM, foam: S.FOAM, brake_board: S.FOAM,
  flex_bollard: S.PLASTIC, pit_bollard: S.PLASTIC, plastic: S.PLASTIC, cone: S.PLASTIC,
  coach: S.RV, rv: S.RV, caravan: S.RV,
  truck: S.TRUCK, food_truck: S.TRUCK, tv_truck: S.TRUCK, rescue_truck: S.TRUCK, crane_truck: S.TRUCK,
  pickup: S.VEHICLE, parked_car: S.VEHICLE, ambulance: S.VEHICLE, medical_car: S.VEHICLE,
  fire_pickup: S.VEHICLE, course_car: S.VEHICLE, vehicle: S.VEHICLE, van: S.VEHICLE,
  tent: S.TENT, small_tent: S.TENT, awning: S.TENT, gazebo: S.TENT, umbrella_table: S.TENT, umbrella: S.TENT,
  table: S.TABLE, prep_table: S.TABLE, serving_table: S.TABLE, camp_chair: S.TABLE, cooler: S.TABLE, bin: S.TABLE,
  moped: S.VEHICLE, bike: S.SIGN, telly: S.PLASTIC, planter: S.TABLE, hammock: S.SIGN, log: S.TREE, paddling_pool: S.TENT, firebowl: S.GRILL,
  grill: S.GRILL, booth: S.BOOTH, merch: S.BOOTH, stand: S.STAND, stand_panel: S.STAND, bleacher: S.STAND, terrace: S.STAND,
  fence: S.FENCE, catch_fence: S.FENCE, rope_post: S.SIGN, sign: S.SIGN, flag_pole: S.SIGN, camp_flagpole: S.SIGN,
  windsock: S.SIGN, marshal_post: S.SIGN, post: S.SIGN,
  restroom: S.RESTROOM, jumbotron: S.TOWER, floodlight: S.TOWER, gantry: S.TOWER, tower: S.TOWER,
  car: S.CAR, ground: S.GROUND, roof: S.GROUND,
}));
// audio.impact() material codes 0..6 (rubber, steel, concrete, wood, rock, foam, plastic)
const MATERIAL_STRUCT = [S.TYRES, S.RAIL, S.CONCRETE, S.TREE, S.ROCK, S.FOAM, S.PLASTIC];

/** Number of the struck-object class for a collider tag, or a fallback from its material code. */
export function crashStruct(tag, material = 2) {
  const s = typeof tag === "string" ? TAGS.get(tag) : undefined;
  if (s !== undefined) return s;
  return MATERIAL_STRUCT[clamp(Math.round(num(material, 2)), 0, 6)];
}

// Layer kinds
const L_GRAINS = 1, L_BED = 2, L_TEAR = 3, L_HISS = 5;
const MAX_LAYERS = 56;
/** Output buses: 0 is the stereo bus of the player's own car, 1..3 are mono and get placed in the world. */
export const CRASH_BUSES = 4;

function makeLayer() {
  return {
    on: false, type: 0, bus: 0, pan: 0, wide: 0.6, wait: 0, t: 0, dur: 0, amp: 0, fall: 1,
    rate: 0, rateFall: 1, grain: 0, lo: 0, hi: 0, drift: 0, next: 0,
    env: 0, jit: 1, jitTo: 1, jitLeft: 0, jitHz: 90, wave: 0, hold: 0, tau: 0.1, hp: 0, lp: 0, hpK: 0, lpK: 0,
    sL: 0, sR: 0, nL: 0, nR: 0, ph: 0, f0: 0, f1: 0, rough: 0, kick: 0, q: 8,
    b0: new Biquad(), b1: new Biquad(), b2: new Biquad(), h0: 0, h1: 0, h2: 0, gL: 1, gR: 1,
  };
}

/**
 * The small contacts everything here is made of: damped resonances ("pings") and short filtered noise bursts,
 * rendered from fixed pools into `bufs`. Bus 0 is stereo (bufs 0 and 1), every further bus is mono.
 */
class GrainPool {
  constructor(sampleRate, seed, buses, pings, bursts) {
    const sr = this.sr = sampleRate >= 8000 && sampleRate <= 192000 ? sampleRate : 48000;
    this.nyq = sr * 0.44;
    this.rng = new Rng(seed);
    this.noise = makeNoise(0x1b873593);
    this.clock = 0;
    this.bufs = Array.from({ length: buses + 1 }, () => new Float64Array(CHUNK));

    // Damped resonances: a complex phasor turned and shrunk every sample
    const P = this.maxP = pings;
    this.pOn = new Uint8Array(P); this.pWait = new Int32Array(P); this.pBus = new Uint8Array(P);
    this.pRe = new Float64Array(P); this.pIm = new Float64Array(P);
    this.pC = new Float64Array(P); this.pS = new Float64Array(P);
    this.pHz = new Float64Array(P); this.pTo = new Float64Array(P); this.pGk = new Float64Array(P); this.pR = new Float64Array(P);
    this.pL = new Float64Array(P); this.pRr = new Float64Array(P);
    this.pLive = 0; this.pCur = 0;
    // Filtered noise bursts
    const B = this.maxB = bursts;
    this.bOn = new Uint8Array(B); this.bWait = new Int32Array(B); this.bBus = new Uint8Array(B); this.bSrc = new Uint8Array(B);
    this.bPos = new Int32Array(B);
    this.bB0 = new Float64Array(B); this.bA1 = new Float64Array(B); this.bA2 = new Float64Array(B);
    this.bZ1 = new Float64Array(B); this.bZ2 = new Float64Array(B);
    this.bHz = new Float64Array(B); this.bTo = new Float64Array(B); this.bGk = new Float64Array(B); this.bQ = new Float64Array(B);
    this.bEnv = new Float64Array(B); this.bAtk = new Float64Array(B); this.bHold = new Int32Array(B); this.bDec = new Float64Array(B);
    this.bUp = new Uint8Array(B);
    this.bL = new Float64Array(B); this.bRr = new Float64Array(B);
    this.bLive = 0; this.bCur = 0;
  }

  _dropGrains(bus = -1) {
    for (let i = 0; i < this.maxP; i++) if (this.pOn[i] && (bus < 0 || this.pBus[i] === bus)) { this.pOn[i] = 0; this.pLive--; }
    for (let i = 0; i < this.maxB; i++) if (this.bOn[i] && (bus < 0 || this.bBus[i] === bus)) { this.bOn[i] = 0; this.bLive--; }
  }

  // ---- grains

  _ping(hz, amp, tau, bus, pan, wait = 0, glideTo = 0, glideTau = 0.02) {
    if (!(amp > 1e-4) || hz < 16 || hz > this.nyq) return;
    let i = this.pCur, tries = this.maxP;
    while (this.pOn[i] && tries-- > 0) i = (i + 1) % this.maxP;
    if (this.pOn[i]) return; // a full pool drops the newcomer: stealing would click
    this.pCur = (i + 1) % this.maxP;
    const sr = this.sr;
    this.pOn[i] = 1; this.pLive++;
    this.pWait[i] = Math.max(0, wait | 0);
    this.pBus[i] = bus;
    const r = Math.exp(-1 / (Math.max(0.0006, tau) * sr));
    this.pR[i] = r;
    this.pHz[i] = hz; this.pTo[i] = glideTo > 0 ? glideTo : hz;
    this.pGk[i] = glideTo > 0 ? 1 - Math.exp(-CHUNK / (Math.max(0.002, glideTau) * sr)) : 0;
    const w = (TWO_PI * hz) / sr;
    this.pC[i] = Math.cos(w) * r; this.pS[i] = Math.sin(w) * r;
    this.pRe[i] = amp; this.pIm[i] = 0; // starts on a zero crossing
    this._gains(this.pL, this.pRr, i, bus, pan);
  }

  _burst(src, hz, q, amp, attack, hold, tau, bus, pan, wait = 0, glideTo = 0, glideTau = 0.05) {
    if (!(amp > 1e-4)) return;
    let i = this.bCur, tries = this.maxB;
    while (this.bOn[i] && tries-- > 0) i = (i + 1) % this.maxB;
    if (this.bOn[i]) return;
    this.bCur = (i + 1) % this.maxB;
    const sr = this.sr;
    this.bOn[i] = 1; this.bLive++;
    this.bWait[i] = Math.max(0, wait | 0);
    this.bBus[i] = bus; this.bSrc[i] = src;
    this.bPos[i] = (this.rng.u() * NOISE_LEN) | 0;
    this.bHz[i] = clamp(hz, 20, this.nyq); this.bTo[i] = glideTo > 0 ? clamp(glideTo, 20, this.nyq) : this.bHz[i];
    this.bGk[i] = glideTo > 0 ? 1 - Math.exp(-CHUNK / (Math.max(0.002, glideTau) * sr)) : 0;
    this.bQ[i] = q;
    this._burstFilter(i);
    this.bZ1[i] = this.bZ2[i] = 0;
    // A narrow band passes less of the noise: make up for it so `amp` means the same at every Q
    const makeup = Math.min(9, Math.sqrt((sr * 0.5 * q) / (this.bHz[i] * 1.6)));
    this.bEnv[i] = 0; this.bUp[i] = 1;
    this.bAtk[i] = 1 / Math.max(1, attack * sr);
    this.bHold[i] = Math.max(0, (hold * sr) | 0);
    this.bDec[i] = Math.exp(-1 / (Math.max(0.0004, tau) * sr));
    this._gains(this.bL, this.bRr, i, bus, pan);
    this.bL[i] *= amp * makeup; this.bRr[i] *= amp * makeup;
  }

  _burstFilter(i) {
    const w = (TWO_PI * this.bHz[i]) / this.sr;
    const al = Math.sin(w) / (2 * this.bQ[i]), a0 = 1 + al;
    this.bB0[i] = al / a0; this.bA1[i] = (-2 * Math.cos(w)) / a0; this.bA2[i] = (1 - al) / a0;
  }

  _gains(L, R, i, bus, pan) {
    if (bus !== 0) { L[i] = 1; R[i] = 0; return; }
    const a = (clamp(pan, -1, 1) + 1) * 0.25 * Math.PI;
    L[i] = Math.cos(a) * 1.2; R[i] = Math.sin(a) * 1.2;
  }

  /** One small contact of the given stuff. `size` 0..1: bigger pieces are lower, longer and louder. */
  _grain(g, hz, amp, bus, pan, wait) {
    const R = this.rng;
    switch (g) {
      case G.CARBON: // laminate snap: all crack, no ring
        this._burst(1, hz, 1.3, amp, 0.0004, 0, R.r(0.0025, 0.012), bus, pan, wait);
        if (R.u() < 0.35) this._burst(0, Math.min(hz * 2.6, 13000), 0.8, amp * 0.55, 0.0003, 0, R.r(0.001, 0.004), bus, pan, wait);
        break;
      case G.SHEET: { // thin sheet kinks: a cluster of dull inharmonic modes
        const f = hz, tau = R.r(0.018, 0.075);
        for (let k = 0; k < 3; k++) {
          const m = SHEET_MODES[(k + ((R.u() * 3) | 0)) % SHEET_MODES.length] * R.r(0.94, 1.07);
          this._burst(1, f * m, R.r(3, 6), amp * R.r(0.4, 0.75) / (1 + k * 0.4), 0.0006, 0, tau / (1 + k * 0.35), bus, pan, wait);
        }
        this._burst(1, Math.min(f * 7, 9000), 0.7, amp * 0.55, 0.0005, 0, tau * 0.35, bus, pan, wait);
        break;
      }
      case G.PLATE: { // W-beam rail: bolted down every two metres, so it clanks and does not ring
        const d = R.r(0.93, 1.07);
        for (let k = 0; k < 4; k++) {
          const m = RAIL_MODES[(R.u() * RAIL_MODES.length) | 0] * d * (hz / 500);
          this._burst(1, m, R.r(6, 13), amp * R.r(0.25, 0.5), 0.0005, 0, R.r(0.03, 0.10) * Math.min(1.3, 620 / m + 0.35), bus, pan, wait);
        }
        this._burst(1, R.f(1200, 5200), 0.8, amp * 0.5, 0.0004, 0, R.r(0.004, 0.016), bus, pan, wait);
        break;
      }
      case G.TUBE: { // aluminium tube, clamped and bent: a clank with a little tone in it
        const tau = clamp(40 / hz, 0.03, 0.14) * R.r(0.6, 1.25);
        const n = hz > 900 ? 2 : 3;
        for (let k = 0; k < n; k++) {
          const m = hz * TUBE_MODES[k] * R.r(0.97, 1.03);
          this._burst(1, m, 11, amp * R.r(0.35, 0.65) / (1 + k * 0.55), 0.0004, 0, tau / (1 + k * 0.9), bus, pan, wait);
          if (k === 0) this._ping(m, amp * 0.12, tau, bus, pan, wait);
        }
        this._burst(0, Math.min(hz * 9, 9500), 0.9, amp * 0.3, 0.0003, 0, 0.0025, bus, pan, wait);
        break;
      }
      case G.GLASS: { // shard on a hard surface
        const tau = R.r(0.002, 0.012);
        this._ping(hz, amp * 0.22, tau, bus, pan, wait);
        this._burst(0, hz * R.r(1.2, 1.7), 4, amp * 0.4, 0.0002, 0, tau * 0.8, bus, pan, wait);
        this._burst(0, Math.min(hz * 1.5, 13000), 1.2, amp * 0.5, 0.0002, 0, 0.0016, bus, pan, wait);
        break;
      }
      case G.WOOD: // timber: splinter crack plus a hollow knock
        this._burst(1, hz * 2.3, 1.6, amp * 0.8, 0.0004, 0, R.r(0.003, 0.014), bus, pan, wait);
        this._burst(2, hz, 2.4, amp * 0.8, 0.0006, 0, R.r(0.008, 0.022), bus, pan, wait);
        break;
      case G.STONE: // rubble or gravel: dry, broad, dead
        this._burst(1, hz, 1.1, amp * 0.95, 0.0004, 0, R.r(0.004, 0.017), bus, pan, wait);
        if (R.u() < 0.4) this._burst(1, hz * 0.42, 2, amp * 0.5, 0.0004, 0, R.r(0.005, 0.012), bus, pan, wait);
        break;
      case G.CROCKERY: { // plates and mugs
        const tau = R.r(0.006, 0.022); // broken, not chiming
        this._ping(hz, amp * 0.16, tau, bus, pan, wait);
        this._burst(1, hz * R.r(1.2, 1.7), 4, amp * 0.5, 0.0003, 0, tau * 0.8, bus, pan, wait);
        this._burst(0, 6200, 0.9, amp * 0.42, 0.0002, 0, 0.0028, bus, pan, wait);
        break;
      }
      case G.PAN: { // pots, pans, hubcaps
        const tau = R.r(0.02, 0.07);
        for (let k = 0; k < 3; k++) this._burst(1, hz * SHEET_MODES[k + 1] * R.r(0.95, 1.05), 8, amp * 0.5 / (1 + k * 0.5), 0.0005, 0, tau / (1 + k * 0.5), bus, pan, wait);
        this._burst(1, 3400, 0.9, amp * 0.42, 0.0003, 0, 0.004, bus, pan, wait);
        break;
      }
      case G.PLASTIC:
        this._burst(1, hz, 2.2, amp * 0.7, 0.0005, 0, R.r(0.006, 0.013), bus, pan, wait);
        this._burst(1, hz * 3.1, 1, amp * 0.72, 0.0005, 0, R.r(0.003, 0.009), bus, pan, wait);
        break;
      case G.RUBBER: // tyre carcass: heavy and damped
        this._burst(2, hz, 1.5, amp * 1.25, 0.004, 0.004, R.r(0.03, 0.06), bus, pan, wait);
        this._burst(2, hz * 3, 0.8, amp * 0.65, 0.002, 0, R.r(0.012, 0.03), bus, pan, wait);
        this._burst(0, R.f(500, 1100), 1.2, amp * 0.2, 0.002, 0, 0.012, bus, pan, wait);
        break;
      case G.BOLT: {
        const tau = R.r(0.016, 0.07);
        this._burst(1, hz, 9, amp * 0.5, 0.0004, 0, tau * 0.7, bus, pan, wait);
        this._burst(1, hz * 2.71, 7, amp * 0.3, 0.0003, 0, tau * 0.35, bus, pan, wait);
        this._burst(0, 7000, 0.9, amp * 0.34, 0.0002, 0, 0.0018, bus, pan, wait);
        break;
      }
      case G.LINK: // chain link
        this._ping(hz, amp * 0.36, R.r(0.007, 0.024), bus, pan, wait);
        this._ping(hz * R.r(1.2, 1.5), amp * 0.28, R.r(0.005, 0.016), bus, pan, wait);
        this._burst(0, 6800, 0.8, amp * 0.24, 0.0003, 0, 0.0022, bus, pan, wait);
        break;
      case G.FLAP: // cloth snapping taut
        this._burst(2, hz, 0.7, amp * 0.9, 0.006, 0.008, R.r(0.02, 0.05), bus, pan, wait, hz * 0.6, 0.05);
        this._burst(0, hz * 9, 0.6, amp * 0.3, 0.002, 0, R.r(0.006, 0.014), bus, pan, wait);
        break;
      case G.THUD: // something heavy landing
        this._burst(2, hz, 1.3, amp * 1.4, 0.003, 0.006, R.r(0.04, 0.10), bus, pan, wait);
        this._burst(2, hz * 2.6, 0.7, amp * 0.8, 0.001, 0.004, R.r(0.02, 0.05), bus, pan, wait);
        this._burst(1, hz * 14, 0.8, amp * 0.3, 0.0006, 0, 0.01, bus, pan, wait);
        break;
      case G.LEAF:
        this._burst(0, hz, 0.7, amp * 0.5, 0.012, 0.01, R.r(0.02, 0.07), bus, pan, wait);
        break;
      case G.LID: { // a steel lid rocking on its rim
        const d = hz / 418;
        for (let k = 0; k < LID_MODES.length; k++) this._burst(1, LID_MODES[k] * d * R.r(0.97, 1.03), 12, amp * R.r(0.2, 0.42) / (1 + 0.3 * k), 0.0005, 0, R.r(0.04, 0.10) / (1 + 0.4 * k), bus, pan, wait);
        this._burst(1, 3800, 0.8, amp * 0.34, 0.0003, 0, 0.005, bus, pan, wait);
        break;
      }
      case G.RIP: // one torn stitch
        this._burst(1, hz, 1.1, amp * 0.8, 0.0003, 0, R.r(0.0012, 0.004), bus, pan, wait);
        break;
    }
  }

  _renderPings(n) {
    const sr = this.sr;
    for (let i = 0; i < this.maxP; i++) {
      if (!this.pOn[i]) continue;
      let from = 0;
      if (this.pWait[i] > 0) {
        if (this.pWait[i] >= n) { this.pWait[i] -= n; continue; }
        from = this.pWait[i]; this.pWait[i] = 0;
      }
      const bus = this.pBus[i];
      const L = this.bufs[bus === 0 ? 0 : bus + 1], Rr = bus === 0 ? this.bufs[1] : null;
      let re = this.pRe[i], im = this.pIm[i];
      const c = this.pC[i], s = this.pS[i], gL = this.pL[i], gR = this.pRr[i];
      for (let j = from; j < n; j++) {
        const nr = re * c - im * s;
        im = re * s + im * c;
        re = nr;
        L[j] += im * gL;
        if (Rr) Rr[j] += im * gR;
      }
      this.pRe[i] = re; this.pIm[i] = im;
      if (re * re + im * im < 4e-9) { this.pOn[i] = 0; this.pLive--; continue; }
      if (this.pGk[i] > 0) {
        const hz = this.pHz[i] += (this.pTo[i] - this.pHz[i]) * this.pGk[i];
        const w = (TWO_PI * hz) / sr;
        this.pC[i] = Math.cos(w) * this.pR[i]; this.pS[i] = Math.sin(w) * this.pR[i];
      }
    }
  }

  _renderBursts(n) {
    const noise = this.noise;
    for (let i = 0; i < this.maxB; i++) {
      if (!this.bOn[i]) continue;
      let from = 0;
      if (this.bWait[i] > 0) {
        if (this.bWait[i] >= n) { this.bWait[i] -= n; continue; }
        from = this.bWait[i]; this.bWait[i] = 0;
      }
      const bus = this.bBus[i];
      const L = this.bufs[bus === 0 ? 0 : bus + 1], Rr = bus === 0 ? this.bufs[1] : null;
      const b0 = this.bB0[i], a1 = this.bA1[i], a2 = this.bA2[i], src = this.bSrc[i];
      let z1 = this.bZ1[i], z2 = this.bZ2[i], env = this.bEnv[i], up = this.bUp[i], hold = this.bHold[i], p = this.bPos[i];
      const atk = this.bAtk[i], dec = this.bDec[i], gL = this.bL[i], gR = this.bRr[i];
      for (let j = from; j < n; j++) {
        let x = noise[p = (p + 1) & NOISE_MASK];
        if (src === 1) x *= 0.35 + 1.5 * x * x;            // splintery: few strong samples
        else if (src === 2) x = (x + noise[(p + 977) & NOISE_MASK]) * 0.7;
        if (up) { env += atk; if (env >= 1) { env = 1; up = 0; } }
        else if (hold > 0) hold--;
        else env *= dec;
        const y = b0 * x + z1;
        z1 = z2 - a1 * y;
        z2 = -b0 * x - a2 * y;
        const o = y * env;
        L[j] += o * gL;
        if (Rr) Rr[j] += o * gR;
      }
      this.bZ1[i] = z1; this.bZ2[i] = z2; this.bEnv[i] = env; this.bUp[i] = up; this.bHold[i] = hold; this.bPos[i] = p;
      if (!up && env < 6e-5) { this.bOn[i] = 0; this.bLive--; continue; }
      if (this.bGk[i] > 0) {
        this.bHz[i] += (this.bTo[i] - this.bHz[i]) * this.bGk[i];
        this._burstFilter(i);
      }
    }
  }
}

export class CrashSynth extends GrainPool {
  constructor(sampleRate = 48000, seed = 0x2f6e2b1) {
    super(sampleRate, seed, CRASH_BUSES, 96, 160);
    this.count = 0;         // how many hits so far: the seed of the next one
    this.lastHit = -1e9;    // clock of the last slam on the player's bus
    this.lastSlam = 0;
    this.tailUntil = new Float64Array(CRASH_BUSES);
    this.tailLevel = new Float32Array(CRASH_BUSES);

    this.layers = Array.from({ length: MAX_LAYERS }, makeLayer);
    this.lLive = 0;
    this.bodies = Array.from({ length: MAX_BODIES }, makeBody);
    this.kLive = 0;
    this.crackL = new Float64Array(CHUNK); this.crackR = new Float64Array(CHUNK);
    // The road, the wall and the stands throw the player's own crash back
    this.room = new Float32Array(Math.ceil(0.4 * this.sr)); this.roomAt = 0; this.roomLeft = 0; this.roomLow = 0; this.roomAmount = 1;
    this.taps = ECHOES.map(([sec]) => Math.round(sec * this.sr));

    this.dcX = new Float64Array(CRASH_BUSES + 1); this.dcY = new Float64Array(CRASH_BUSES + 1);
    this.airK = new Float64Array(CRASH_BUSES + 1).fill(1); this.airZ = new Float64Array(CRASH_BUSES + 1);
    this.dcR = Math.exp((-TWO_PI * 22) / this.sr);
    this.busHot = new Int32Array(CRASH_BUSES + 1);
    this.fade = 1; this.fading = false;
  }

  get idle() { return this.pLive === 0 && this.bLive === 0 && this.lLive === 0 && this.kLive === 0 && this.roomLeft === 0; }

  /** Nothing sounding and nothing left in the filters. */
  get asleep() { return this.idle && !this.fading && this._settled(); }

  /** Fade out in 15 ms, then forget everything (a reset or a replay jump). */
  release() { if (this.asleep) this.clear(); else this.fading = true; }

  /** Drop everything at once. */
  clear() {
    this._dropGrains();
    this.lLive = 0;
    for (const l of this.layers) l.on = false;
    this.kLive = 0;
    for (const k of this.bodies) k.on = false;
    this.room.fill(0); this.roomLeft = 0; this.roomLow = 0;
    this.airZ.fill(0); this.dcX.fill(0); this.dcY.fill(0);
    this.tailUntil.fill(0); this.tailLevel.fill(0);
    this.lastHit = -1e9; this.lastSlam = 0;
    this.fade = 1; this.fading = false;
    this.busHot.fill(0);
  }

  // ---- layers

  _layer(type, bus, pan, delay, dur, amp) {
    let l = null;
    for (let i = 0; i < MAX_LAYERS; i++) if (!this.layers[i].on) { l = this.layers[i]; break; }
    if (!l || !(amp > 1e-4)) return SPARE_LAYER;
    l.on = true; this.lLive++;
    l.type = type; l.bus = bus; l.pan = pan; l.wide = 0.6;
    l.wait = Math.max(0, delay); l.t = 0; l.dur = dur; l.amp = amp; l.fall = 1; l.drift = 0;
    l.next = 0; l.env = 0; l.jit = 1; l.jitTo = 1; l.jitLeft = 0; l.sL = l.sR = 0; l.ph = 0; l.kick = 0;
    l.jitHz = 90; l.wave = 0; l.hp = l.lp = 0;
    l.nL = (this.rng.u() * NOISE_LEN) | 0; l.nR = (this.rng.u() * NOISE_LEN) | 0;
    l.b0.reset(); l.b1.reset(); l.b2.reset();
    const a = (clamp(pan * 0.7, -1, 1) + 1) * 0.25 * Math.PI;
    l.gL = bus === 0 ? Math.cos(a) * 1.3 : 1; l.gR = bus === 0 ? Math.sin(a) * 1.3 : 0;
    return l;
  }

  /** `rate` contacts a second thinning out over `dur`, pitched lo..hi and getting quieter by power `fall`. */
  _grains(g, bus, pan, delay, dur, rate, lo, hi, amp, fall = 1.2, rateFall = 1.4, drift = 0, wide = 0.7) {
    const l = this._layer(L_GRAINS, bus, pan, delay, dur, amp);
    l.grain = g; l.rate = rate; l.lo = lo; l.hi = hi; l.fall = fall; l.rateFall = rateFall; l.drift = drift; l.wide = wide;
    l.next = 0;
    return l;
  }

  /** Dense crushing noise whose loudness jumps at random `jitHz` times a second: thousands of fractures too close to tell apart. */
  _bed(bus, pan, delay, hold, tau, amp, hp, lp, jitHz) {
    const l = this._layer(L_BED, bus, pan, delay, hold + tau * 7, amp);
    l.hold = hold; l.tau = tau; l.jitHz = jitHz;
    l.hpK = 1 - Math.exp((-TWO_PI * hp) / this.sr); l.lpK = 1 - Math.exp((-TWO_PI * Math.min(lp, this.sr * 0.42)) / this.sr);
    return l;
  }

  /** Stick-slip: metal or timber dragged and torn, sounding the resonances of what it is part of. */
  _tear(bus, pan, delay, dur, f0, f1, amp, h0, h1, h2, q, rough = 0.4) {
    const l = this._layer(L_TEAR, bus, pan, delay, dur, amp);
    l.f0 = f0; l.f1 = f1; l.rough = rough; l.h0 = h0; l.h1 = h1; l.h2 = h2; l.q = q;
    return l;
  }

  /**
   * The noise of a measured crash. `low`, `mid`, `high`: names of the shapes that the bass, the middle and the top follow;
   * `stretch` its length, `dark` dB that every octave above 500 Hz loses (or gains, below 0), `amp` 1 = a full slam.
   */
  _body(low, mid, high, bus, pan, delay, amp, stretch = 1, dark = 0) {
    if (!(amp > 1e-3)) return;
    let k = null, old = null;
    for (const o of this.bodies) { if (!o.on) { k = o; break; } if (!old || o.t > old.t) old = o; }
    if (!k) { if (old.t < 0.4) return; k = old; this.kLive--; } // the one that has nearly died away makes room
    const R = this.rng, sr = this.sr;
    k.on = true; this.kLive++;
    k.bus = bus; k.wait = Math.max(0, delay); k.t = 0; k.stretch = stretch * R.r(0.92, 1.1); k.amp = amp;
    k.low = MEASURED[low]; k.mid = MEASURED[mid]; k.high = MEASURED[high]; k.bright = high === "glass";
    k.p = (R.u() * NOISE_LEN) | 0; k.crack = 0; k.z.fill(0); k.was.fill(0); k.left.fill(0);
    const a = (clamp(pan * 0.7, -1, 1) + 1) * 0.25 * Math.PI;
    k.gL = bus === 0 ? Math.cos(a) * 1.3 : 1; k.gR = bus === 0 ? Math.sin(a) * 1.3 : 0;
    for (let b = 0; b < BANDS; b++) {
      const hz = BAND_HZ[b] * R.r(0.95, 1.05), q = BAND_Q;
      if (hz > this.nyq) { k.tilt[b] = 0; k.b0[b] = k.a1[b] = k.a2[b] = 0; continue; }
      const w = (TWO_PI * hz) / sr, al = Math.sin(w) / (2 * q), a0 = 1 + al;
      k.b0[b] = al / a0; k.a1[b] = (-2 * Math.cos(w)) / a0; k.a2[b] = (1 - al) / a0;
      // unit power out of white noise, then the tilt and up to 2 dB of chance
      const unit = 1 / Math.sqrt((1 / 3) * Math.min(1, (Math.PI * hz / q) / sr));
      k.tilt[b] = unit * Math.pow(10, (R.r(-2, 2) + (b < 5 ? 2 : 0) - Math.max(0, Math.log2(hz / 500)) * dark) / 20);
    }
  }

  // ---- what happens

  /**
   * The car hits something. `sev` 0..1.5. Light touches are a knock and a scrape of paint; hard ones crush.
   * Repeated contacts of one long accident add crunching without repeating the first bang. `inside`: heard from the seat.
   */
  hit(struct, sev, speed = 20, bus = 0, pan = 0, delay = 0, seed = 0, inside = false) {
    const x = clamp(num(sev) / 1.3, 0, 1.12);
    if (!(x > 0.02)) return;
    const R = this.rng;
    R.seed((seed | 0) + 7919 * ++this.count);
    const spd = clamp(num(speed, 20), 0, 110);
    const soft = struct === S.FOAM || struct === S.PLASTIC;
    const since = (this.clock - this.lastHit) / this.sr;
    // Within a third of a second only a clearly harder contact is a new blow
    let fresh = bus !== 0 || since > 0.3 ? 1 : clamp((x - this.lastSlam * 0.75) * 2.4 + since * 1.6, 0.16, 1);
    if (bus === 0 && !soft) {
      if (since > 0.3 || x > this.lastSlam) this.lastSlam = x;
      this.lastHit = this.clock;
    }
    if (soft) {
      this._softHit(struct, x, bus, pan, delay);
      return;
    }
    const heavy = fadeIn(x, 0.2, 0.75);
    const ruin = fadeIn(x, 0.55, 1);
    const w = delay * this.sr;
    const slam = Math.pow(x, 0.62) * fresh;
    const absorb = struct === S.TYRES ? 0.5 : struct === S.TENT || struct === S.TABLE || struct === S.SIGN || struct === S.FENCE ? 0.34 : 1;

    // First contact: a click as hard as the surfaces
    this._burst(1, R.f(1300, 2600) * lerp(0.55, 1, absorb), 0.5, (inside ? .56 : 1.1) * slam * absorb, inside ? .0012 : .0002, .0006, lerp(0.0022, 0.005, heavy), bus, pan, w);
    this._burst(2, lerp(170, 92, heavy) * R.r(0.9, 1.1), 0.7, 0.8 * slam * lerp(0.7, 1, absorb) * clamp(x / 0.35, 0.3, 1), 0.0006, 0.01, lerp(0.018, 0.05, heavy), bus, pan * 0.4, w);
    this._crush(struct, x, heavy, ruin, inside, bus, pan, delay, slam, fresh, spd);
    if (x > 0.14) {
      // Single cracks that stand out of the noise: laminate, suspension, windows
      const D = lerp(0.05, 0.34, heavy) * R.r(0.88, 1.15);
      const c = lerp(0.35, 1, heavy) * lerp(0.55, 1, absorb) * lerp(0.6, 1, fresh) * (inside ? 0.5 : 1);
      this._grains(G.CARBON, bus, pan, delay + 0.004, D * 1.9, lerp(50, 120, heavy), 700, 7500, 0.62 * c, 1.1, 1.3, -0.3);
      if (x > 0.26) this._grains(G.BOLT, bus, pan, delay + 0.012, D * 1.6, lerp(10, 26, heavy), 320, 1900, 0.4 * c, 1.3, 1.2, 0);
      if (heavy > 0.3) this._grains(G.SHEET, bus, pan, delay + 0.01, D * 1.5, lerp(8, 22, heavy), 150, 560, 0.5 * c * heavy, 1.2, 1.1, 0);
    }
    this._struck(struct, x, heavy, ruin, spd, bus, pan, delay + (inside ? .009 : 0), inside ? .81 : 1);
    if (x > 0.3) this.tail(sev * lerp(0.75, 1, fresh), bus, pan, delay + lerp(0.12, 0.3, heavy), struct, seed);
  }

  /** The noise of the crash itself, after recordings of the same kind of thing. */
  _crush(struct, x, heavy, ruin, inside, bus, pan, delay, slam, fresh, spd) {
    const R = this.rng, k = 0.5 * slam, light = 1 - heavy;
    if (bus === 0) this.roomAmount = inside ? 0.45 : 1;
    if (x < 0.3) { // a knock on the bodywork
      this._body("hood", "hood", "hood", bus, pan, delay, k * 0.75, lerp(0.16, 0.7, (x / 0.3) ** 2), 1);
      if (spd > 10 && x > 0.1) this._body("hood", "swipe", "swipe", bus, pan, delay + 0.012, k * 0.45 * clamp(spd / 40, 0.3, 1), lerp(0.3, 0.6, x / 0.3), 0); // and at speed it brushes along
      if (x > 0.15) { // and something on it rattles
        this._body("hood", "fall2", "fall2", bus, -pan, delay + R.r(0.05, 0.09), k * 0.32, lerp(0.15, 0.4, x / 0.3), 1);
        this._grains(G.BOLT, bus, pan, delay + 0.03, 0.35, 16, 300, 1500, 0.22 * slam, 1.2, 1.2, 0);
      }
      return;
    }
    const len = lerp(0.55, 1.15, heavy), pick = R.u();
    let low = pick < 0.5 ? "big" : "ext", mid = pick < 0.35 ? "ext" : pick < 0.7 ? "big" : "mid", high = R.u() < 0.5 ? "ext" : "mid", dark = 1.5 * light, amp = k;
    switch (struct) {
      case S.RAIL: mid = "swipe"; high = pick < 0.6 ? "swipe" : "ext"; break;
      case S.STAND: case S.TOWER: mid = "swipe"; high = pick < 0.5 ? "fall" : "mid"; break;
      case S.TYRES: low = "big"; mid = "hood"; high = "hood"; dark = 3.5; break;
      case S.TREE: low = "mid"; mid = pick < 0.5 ? "fall" : "ext"; high = "fall"; break;
      case S.RV: case S.TRUCK: case S.VEHICLE: high = "glass"; mid = pick < 0.5 ? "glass" : "ext"; break;
      case S.TENT: case S.TABLE: case S.SIGN: case S.FENCE: low = mid = "hood"; high = "mid"; amp *= 0.6; break;
      case S.BOOTH: case S.RESTROOM: case S.GRILL: mid = "fall"; amp *= 0.8; break;
      default: break;
    }
    if (inside) { low = "int"; if (pick < 0.6) mid = "int"; dark += 2; } // from the seat it is a blow in the bones first
    this._body(low, mid, high, bus, pan, delay, amp, len, dark);
    // The tail of the car follows the nose in, and what broke off comes down
    if (ruin > 0.05) {
      this._body("mid", pick < 0.5 ? "mid" : "ext", "ext", bus, -pan * 0.5, delay + R.r(0.22, 0.42), k * 0.5 * ruin * fresh, 0.7, dark + 1);
      this._body("fall", "fall2", "fall2", bus, pan * 0.3, delay + R.r(0.3, 0.6), k * 0.2 * ruin * fresh, 1.2, dark + 1.5);
    }
  }

  /** Boards, cones and bollards: a pop, a hollow knock and a skitter, whatever the speed. */
  _softHit(struct, x, bus, pan, delay) {
    const R = this.rng, w = delay * this.sr, a = 0.45 + 0.5 * x;
    if (struct === S.FOAM) {
      this._burst(1, 1500 * R.r(0.85, 1.2), 0.7, 0.8 * a, 0.0005, 0.003, 0.011, bus, pan, w);
      this._burst(2, 210, 0.9, 0.5 * a, 0.001, 0.002, 0.016, bus, pan, w);
      this._grains(G.RIP, bus, pan, delay + 0.004, 0.13, 120, 900, 3600, 0.42 * a, 1.4, 1.2);
      this._grains(G.PLASTIC, bus, pan, delay + 0.18, 0.7, 7, 420, 900, 0.16 * a, 1.2, 1.2);
    } else {
      this._ping(R.f(170, 230), 0.8 * a, 0.02, bus, pan, w, 130, 0.02);
      this._burst(1, 1250 * R.r(0.85, 1.2), 0.9, 0.75 * a, 0.0005, 0.001, 0.009, bus, pan, w);
      this._grains(G.PLASTIC, bus, pan, delay + 0.09, 0.8, 9, 260, 520, 0.3 * a, 1.5, 1.4);
    }
  }

  /** The struck object's own voice. `own` 1 as part of a hit, louder when it is the subject (collapse). */
  _struck(struct, x, heavy, ruin, spd, bus, pan, delay, own) {
    const R = this.rng, w = delay * this.sr;
    const a = own * Math.pow(x, 0.55);
    switch (struct) {
      case S.RAIL: { // the whole run of rail answers, then the posts let go one after the other
        const d = R.r(0.94, 1.07);
        for (let k = 0; k < RAIL_MODES.length; k++) {
          const m = RAIL_MODES[k] * d * R.r(0.97, 1.03);
          this._burst(1, m, R.r(7, 14), a * R.r(0.12, 0.3) * (k < 4 ? 1 : 0.75), 0.0006, 0, lerp(0.05, 0.16, x) * Math.min(1.2, 700 / m + 0.3), bus, pan, w + R.r(0, 0.012) * this.sr);
        }
        this._grains(G.PLATE, bus, pan, delay + 0.015, lerp(0.14, 0.62, heavy), lerp(16, 30, heavy), 420, 640, 0.5 * a, 1.2, 1.2, 0, 0.9);
        const slide = clamp(spd / 40, 0, 1);
        if (spd > 6) this._tear(bus, pan, delay + 0.02, lerp(0.12, 0.62, slide), lerp(130, 330, slide), lerp(70, 120, slide), 0.3 * a * slide, 690, 1640, 3350, 9, 0.55);
        break;
      }
      case S.CONCRETE: // masonry does not ring: a dead slam, then lumps and grit
        this._burst(2, 330, 0.7, 0.55 * a, 0.0005, 0.006, 0.03, bus, pan, w);
        this._grains(G.STONE, bus, pan, delay + 0.03, lerp(0.2, 1.25, heavy), lerp(18, 62, heavy), 520, 3600, 0.46 * a, 1.2, 1.7, 0.35, 0.85);
        break;
      case S.TYRES: { // the stack folds and rolls: soft thumps chasing each other
        const n = 3 + Math.round(5 * heavy);
        let t = 0;
        for (let k = 0; k < n; k++) {
          this._grain(G.RUBBER, R.f(58, 118), a * (0.95 - 0.075 * k) * R.r(0.65, 1), bus, pan + R.r(-0.4, 0.4), w + t * this.sr);
          t += R.r(0.028, 0.085) * (1 + k * 0.16);
        }
        this._grains(G.RUBBER, bus, pan, delay + 0.4, 1 + 0.5 * heavy, 5 * heavy, 66, 130, 0.42 * a, 1.2, 1, 0, 0.9);
        this._tear(bus, pan, delay + 0.03, 0.2, 260, 150, 0.12 * a, 420, 760, 1350, 5, 0.3);
        break;
      }
      case S.TREE: {
        this._grain(G.THUD, 118 * R.r(0.9, 1.1), 0.6 * a, bus, pan, w);
        this._burst(2, 274, 2, 0.5 * a, 0.0008, 0, 0.03, bus, pan, w);
        this._grains(G.WOOD, bus, pan, delay + 0.004, lerp(0.12, 0.75, heavy), lerp(26, 52, heavy), 260, 1150, 0.68 * a, 1, 1.5, 0.2, 0.5);
        if (ruin > 0.1) this._tear(bus, pan, delay + 0.22, lerp(0.35, 0.95, ruin), 24, 74, 0.55 * ruin * own, 330, 720, 1480, 11, 0.8); // the trunk leaning
        this._grains(G.LEAF, bus, pan, delay + 0.05, 0.9 + 0.9 * heavy, 46, 2600, 7400, 0.2 * a, 1.1, 1, 0.2, 1);
        break;
      }
      case S.ROCK:
        this._burst(1, 1500, 0.8, 0.9 * a, 0.0003, 0.002, 0.012, bus, pan, w);
        this._grains(G.STONE, bus, pan, delay + 0.02, lerp(0.25, 0.9, heavy), lerp(20, 44, heavy), 900, 5200, 0.4 * a, 1.3, 1.6, 0.4, 0.8);
        break;
      case S.RV: // a big thin box full of cupboards
      case S.TRUCK:
      case S.VEHICLE:
        this._shell(struct, x, heavy, ruin, bus, pan, delay, a);
        break;
      case S.TENT:
        this._grain(G.FLAP, 150, 0.9 * a, bus, pan, w);
        this._grains(G.FLAP, bus, pan, delay + 0.06, 1.1, 6.5, 120, 260, 0.5 * a, 1, 0.8, 0, 0.8);
        this._rip(bus, pan, delay + 0.02, lerp(0.16, 0.5, heavy), 0.4 * a);
        this._grains(G.TUBE, bus, pan, delay + 0.05, 1.15, lerp(7, 13, heavy), 330, 1250, 0.42 * a, 1.3, 1.5, 0.15, 0.9);
        break;
      case S.TABLE:
        this._grain(G.THUD, 128, 0.35 * a, bus, pan, w);
        this._grains(G.WOOD, bus, pan, delay + 0.003, lerp(0.14, 0.34, heavy), 60, 330, 1300, 0.62 * a, 0.9, 1.1, 0, 0.7);
        this._grains(G.CROCKERY, bus, pan, delay + 0.03, 0.75, 22, 1400, 4400, 0.3 * a, 1.1, 1.4, 0, 0.9);
        this._grains(G.PLASTIC, bus, pan, delay + 0.12, 0.9, 8, 300, 820, 0.3 * a, 1.2, 1.1, 0, 0.9);
        break;
      case S.GRILL:
        this._grain(G.LID, 418 * R.r(0.9, 1.1), 0.8 * a, bus, pan, w);
        this._grains(G.SHEET, bus, pan, delay + 0.01, 0.4, 24, 260, 620, 0.5 * a, 1.1, 1.2);
        this._grain(G.LID, 440 * R.r(0.9, 1.1), 0.3 * a, bus, pan + 0.2, w + R.r(0.3, 0.5) * this.sr);
        this._grains(G.STONE, bus, pan, delay + 0.08, 0.8, 30, 1500, 4200, 0.2 * a, 1.2, 1.5);
        this._hiss(bus, pan, delay + 0.1, 1.5, 0.1 * a, 4200, 0.7);
        break;
      case S.BOOTH: // ply panels, a counter, cans and bottles
        this._grain(G.THUD, 96, 0.6 * a, bus, pan, w);
        this._grains(G.WOOD, bus, pan, delay + 0.004, lerp(0.22, 0.65, heavy), 56, 170, 780, 0.75 * a, 0.9, 1.2, 0, 0.7);
        this._grains(G.CROCKERY, bus, pan, delay + 0.06, 1.05, 24, 1500, 4800, 0.3 * a, 1, 1.3, 0, 0.9);
        this._grains(G.PLASTIC, bus, pan, delay + 0.1, 1.25, 15, 260, 760, 0.36 * a, 1.1, 1.1, 0, 0.9);
        this._rip(bus, pan, delay + 0.08, 0.25, 0.25 * a);
        this._grain(G.THUD, 82, 0.5 * a, bus, pan + 0.3, w + R.r(0.42, 0.62) * this.sr);
        break;
      case S.STAND: { // aluminium terrace: planks, tubes, concrete toe
        this._grain(G.THUD, 58, 1.9 * a, bus, pan * 0.3, w);
        this._grains(G.STONE, bus, pan, delay + 0.02, 0.8, 50 * heavy, 480, 2600, 0.42 * a, 1.2, 1.5, 0.2, 0.7);
        this._grains(G.TUBE, bus, pan, delay + 0.03, lerp(0.7, 1.9, heavy), lerp(14, 27, heavy), 180, 980, 0.5 * a, 1, 1.35, 0.1, 1);
        this._grains(G.SHEET, bus, pan, delay + 0.05, lerp(0.5, 1.7, heavy), lerp(8, 17, heavy), 110, 300, 0.66 * a, 0.9, 1.2, 0, 1);
        if (ruin > 0.1) {
          this._tear(bus, pan, delay + 0.15, 0.85, 62, 34, 0.42 * ruin * own, 236, 517, 1180, 14, 0.7);
          for (let k = 0; k < 3; k++) this._grain(G.THUD, R.f(58, 92), 0.6 * ruin * own * R.r(0.6, 1), bus, pan + R.r(-0.6, 0.6), w + R.r(0.3, 1.5) * this.sr);
        }
        break;
      }
      case S.FENCE: { // mesh shaking itself quiet, a post humming
        const l = this._grains(G.LINK, bus, pan, delay, lerp(0.5, 1.3, heavy), lerp(110, 190, heavy), 1300, 5400, 0.3 * a, 1.1, 0.5, 0, 1);
        l.wave = 6.5 * R.r(0.9, 1.1); // the net swings: contacts come in waves
        this._grains(G.TUBE, bus, pan, delay + 0.01, 0.6, 9, 260, 700, 0.3 * a, 1.2, 1.2);
        break;
      }
      case S.SIGN:
        this._grain(G.TUBE, R.f(230, 420), 0.7 * a, bus, pan, w);
        this._grains(G.SHEET, bus, pan, delay + 0.006, 0.3, 24, 280, 700, 0.42 * a, 1.1, 1.2);
        this._grain(G.TUBE, R.f(300, 560), 0.3 * a, bus, pan + 0.2, w + R.r(0.3, 0.6) * this.sr);
        break;
      case S.RESTROOM: // hollow moulded box
        this._burst(2, R.f(120, 150), 2.2, 1.1 * a, 0.001, 0.004, 0.05, bus, pan, w);
        this._burst(2, R.f(225, 270), 2.2, 0.6 * a, 0.001, 0.002, 0.035, bus, pan, w);
        this._grains(G.PLASTIC, bus, pan, delay + 0.004, 0.55, 48, 230, 820, 0.62 * a, 1, 1.3);
        this._grain(G.THUD, 104, 0.55 * a, bus, pan, w + R.r(0.38, 0.6) * this.sr);
        break;
      case S.TOWER: // tall steel: a dull boom, then groaning
        for (let k = 0; k < 4; k++) this._burst(2, [88, 171, 292, 468][k] * R.r(0.95, 1.05), 9, a * [0.6, 0.42, 0.3, 0.2][k], 0.002, 0, [0.3, 0.24, 0.18, 0.12][k], bus, pan, w);
        this._grains(G.PLATE, bus, pan, delay + 0.02, 0.6, 16, 340, 560, 0.42 * a);
        if (heavy > 0.3) this._tear(bus, pan, delay + 0.25, 1.15, 46, 27, 0.5 * heavy * own, 188, 402, 910, 16, 0.65);
        this._grains(G.GLASS, bus, pan, delay + 0.3, 0.9, 46 * heavy, 2600, 8200, 0.22 * a, 1, 1.3);
        break;
      case S.CAR: // two racing cars: more carbon, a wheel, no wall behind it
        this._grains(G.CARBON, bus, pan, delay + 0.002, lerp(0.1, 0.32, heavy), lerp(60, 130, heavy), 1200, 6800, 0.5 * a, 1, 1.2);
        this._grain(G.RUBBER, 104, 0.6 * a, bus, -pan, w + 0.006 * this.sr);
        break;
      case S.GROUND: // floor or roll hoop meeting the ground
        this._grain(G.THUD, 74, 0.8 * a, bus, pan, w);
        this._grains(G.STONE, bus, pan, delay + 0.01, 0.4, 40, 1200, 5200, 0.3 * a, 1.2, 1.3);
        this._tear(bus, pan, delay + 0.01, lerp(0.15, 0.5, clamp(spd / 40, 0, 1)), 210, 90, 0.22 * a, 620, 1500, 3100, 7, 0.6);
        break;
    }
  }

  /** Coach, truck or parked car: skin buckles and rips, windows go, and the inside falls over. */
  _shell(struct, x, heavy, ruin, bus, pan, delay, a) {
    const R = this.rng, w = delay * this.sr;
    const rv = struct === S.RV, big = rv || struct === S.TRUCK;
    // The body panel booms like a drum
    const boom = (rv ? 74 : big ? 82 : 118) * R.r(0.92, 1.08);
    this._burst(2, boom, 2.2, 1.1 * a, 0.002, 0.004, big ? 0.10 : 0.06, bus, pan * 0.4, w + 0.003 * this.sr);
    this._burst(2, boom * 2.13, 2.2, 0.5 * a, 0.002, 0.002, 0.06, bus, pan * 0.4, w + 0.003 * this.sr);
    this._grains(G.SHEET, bus, pan, delay + 0.004, lerp(0.2, big ? 0.95 : 0.6, heavy), lerp(26, 58, heavy), rv ? 130 : 170, rv ? 520 : 760, 0.62 * a, 1, 1.2, 0.2, 0.7);
    if (heavy > 0.15) {
      this._tear(bus, pan, delay + 0.035, lerp(0.16, 0.55, heavy), lerp(120, 205, R.u()), 64, 0.46 * heavy * a, rv ? 520 : 640, rv ? 1270 : 1580, 2900, 7, 0.65);
      // Toughened windows: one sharp crack, then a rush of crumbs
      const g = delay + R.r(0.02, 0.06);
      this._burst(0, 4600, 0.6, 0.62 * heavy * a, 0.0002, 0.001, 0.007, bus, pan, g * this.sr);
      this._grains(G.GLASS, bus, pan, g, lerp(0.25, rv ? 1.25 : 0.85, heavy), lerp(90, 230, heavy), 3000, 10500, 0.27 * a, 1.1, 2, 0.15, 0.9);
    }
    if (rv || struct === S.TRUCK) {
      // Cupboards empty themselves for a second and a half
      const spill = lerp(0.35, 1, heavy);
      this._grains(G.CROCKERY, bus, pan, delay + 0.09, lerp(0.5, 1.2, heavy), 16 * spill, 900, 3600, 0.2 * a, 0.9, 1.3, 0, 0.8);
      this._grains(G.PAN, bus, pan, delay + 0.13, lerp(0.5, 1.2, heavy), 5 * spill, 300, 800, 0.24 * a, 0.9, 1.1, 0, 0.8);
      if (rv) this._grains(G.WOOD, bus, pan, delay + 0.05, lerp(0.4, 1.2, heavy), 20 * spill, 170, 640, 0.55 * a, 1, 1.4, 0, 0.6);
    } else {
      this._grains(G.PLASTIC, bus, pan, delay + 0.03, 0.6, 24, 330, 950, 0.36 * a, 1.1, 1.3);
    }
    // It rocks back on its springs
    const rock = R.r(0.44, 0.6) * (big ? 1 : 0.7);
    this._grain(G.THUD, big ? 54 : 72, 0.5 * a * lerp(0.6, 1, heavy), bus, pan * 0.3, w + rock * this.sr);
    this._tear(bus, pan * 0.5, delay + rock * 0.6, rock * 0.9, 96, 138, 0.07 * a, 640, 1130, 2050, 18, 0.12);
    if (ruin > 0.2) this._grain(G.THUD, big ? 49 : 66, 0.34 * a * ruin, bus, pan * 0.3, w + rock * 1.95 * this.sr);
  }

  _rip(bus, pan, delay, dur, amp) {
    const l = this._grains(G.RIP, bus, pan, delay, dur, 250, 1600, 5200, amp, 0.5, 0.2, 0.5, 0.3);
    return l;
  }

  _hiss(bus, pan, delay, dur, amp, hz, sputter) {
    const l = this._layer(L_HISS, bus, pan, delay, dur, amp);
    l.h0 = hz; l.rough = sputter; l.b0.band(hz, 0.7, this.sr); l.b1.band(hz * 1.75, 0.8, this.sr);
    return l;
  }

  /** A stand, coach, tent or booth coming apart at its own place in the world, without the car's own noise. */
  collapse(struct, sev, bus = 1, pan = 0, delay = 0, seed = 0) {
    const x = clamp(num(sev) / 1.3, 0, 1.12);
    if (!(x > 0.02)) return;
    this.rng.seed((seed | 0) + 104729 * ++this.count);
    const heavy = fadeIn(x, 0.2, 0.75), ruin = fadeIn(x, 0.55, 1);
    if (struct === S.FOAM || struct === S.PLASTIC) { this._softHit(struct, x, bus, pan, delay); return; }
    const loose = struct === S.TENT || struct === S.TABLE || struct === S.SIGN || struct === S.FENCE;
    if (!loose) {
      const big = struct === S.STAND || struct === S.TOWER, shell = struct === S.RV || struct === S.TRUCK || struct === S.VEHICLE, k = (big ? 0.4 : 0.5) * Math.pow(x, 0.62);
      if (struct === S.TYRES) this._body("big", "hood", "hood", bus, pan, delay, k, lerp(0.6, 1.1, heavy), 6);
      else this._body(big ? "fall" : "big", "fall", shell ? "glass" : "fall", bus, pan, delay, k, lerp(0.6, big ? 1.5 : 1.1, heavy), shell ? 0 : big ? 6 : 1);
      if (big && heavy > 0.3) this._body("fall2", "fall2", "fall", bus, pan, delay + this.rng.r(0.35, 0.7), k * 0.7 * heavy, 1.4, 6);
    }
    this._struck(struct, x, heavy, ruin, 20, bus, pan, delay, 1.25);
  }

  /**
   * Two to four seconds of things coming to rest. A second call for the same place while one is running only
   * tops it up, so a long accident does not stack six rolling wheels.
   */
  tail(sev, bus = 0, pan = 0, delay = 0.2, struct = S.CONCRETE, seed = 0) {
    const x = clamp(num(sev) / 1.3, 0, 1.12);
    if (!(x > 0.12)) return;
    const R = this.rng;
    if (seed) R.seed((seed | 0) + 15485863 * ++this.count);
    const now = this.clock / this.sr;
    const running = now < this.tailUntil[bus];
    const add = running ? clamp((x - this.tailLevel[bus]) * 1.6, 0, 1) : 1;
    if (add < 0.12) return;
    const heavy = fadeIn(x, 0.25, 0.85);
    const len = lerp(0.9, 3.5, heavy) * R.r(0.9, 1.12);
    this.tailUntil[bus] = now + delay + len * 0.8;
    this.tailLevel[bus] = Math.max(running ? this.tailLevel[bus] : 0, x);
    const a = lerp(0.3, 1, heavy) * add;
    const steel = struct === S.RAIL || struct === S.STAND || struct === S.TOWER || struct === S.FENCE;
    const shell = struct === S.RV || struct === S.TRUCK || struct === S.VEHICLE;
    const quietThing = struct === S.TENT || struct === S.TABLE || struct === S.SIGN;
    const m = a * (quietThing ? 0.6 : 1);

    // Loose metal and carbon finding the ground, ever fewer and smaller
    this._grains(G.BOLT, bus, pan, delay, len * 0.85, 7, 420, 2200, 0.2 * m, 1.7, 1.7, 0.2, 1);
    this._grains(G.CARBON, bus, pan, delay, len * 0.6, 30, 1500, 8800, 0.34 * m, 1.7, 1.9, 0.2, 1);
    this._grains(steel ? G.PLATE : G.SHEET, bus, pan, delay + 0.1, len * 0.8, steel ? 3.6 : 3, steel ? 380 : 190, steel ? 620 : 520, 0.24 * m, 1.3, 1.2, 0, 1);
    // Grit and gravel
    this._grains(G.STONE, bus, pan, delay, len * 0.7, struct === S.CONCRETE || struct === S.ROCK ? 34 : 19, 1100, 5600, 0.17 * m, 1.7, 2.1, 0.5, 1);
    // Glass keeps dropping out of its frame
    if (shell || heavy > 0.55) this._grains(G.GLASS, bus, pan, delay + 0.15, len * 0.85, shell ? 30 : 13, 3200, 10500, (shell ? 0.2 : 0.13) * m, 1.4, 1.9, 0.1, 1);
    if (heavy > 0.2) {
      // The wreck shifts once more as it takes its own weight
      this._tear(bus, pan, delay + R.r(0.5, 1.1), R.r(0.2, 0.45), R.r(34, 60), R.r(20, 34), 0.13 * m * heavy, R.f(260, 420), R.f(620, 900), R.f(1400, 2100), 6, 0.85);
      this._grain(G.THUD, R.f(70, 110), 0.3 * m * heavy, bus, pan * 0.5, (delay + R.r(0.35, 0.9)) * this.sr);
    }
    // Water, oil and heat
    if (heavy > 0.45) this._hiss(bus, pan, delay + 0.2, len * 1.05, 0.011 * m * heavy, R.r(3200, 4400), 0.55);
  }

  // ---- rendering

  _stepLayers(n) {
    const sr = this.sr, dt = n / sr, R = this.rng;
    for (let i = 0; i < MAX_LAYERS; i++) {
      const l = this.layers[i];
      if (!l.on) continue;
      if (l.wait > 0) {
        l.wait -= dt;
        if (l.wait > 0) continue;
      }
      switch (l.type) {
        case L_GRAINS: {
          const end = l.t + dt;
          while (l.next < end) {
            const k = clamp(l.next / l.dur, 0, 1);
            const left = 1 - k;
            if (l.next >= l.t) {
              // Many small contacts, few big ones
              const u = R.u();
              let amp = l.amp * Math.pow(left, l.fall) * (0.16 + 0.84 * u * u);
              if (l.wave > 0) amp *= 0.35 + 0.65 * Math.abs(Math.sin(Math.PI * l.wave * l.next));
              const up = Math.pow(2, l.drift * k * 2);
              const hz = R.f(l.lo, l.hi) * up * (1.25 - 0.45 * u);
              this._grain(l.grain, hz, amp, l.bus, l.pan * 0.6 + R.r(-l.wide, l.wide), (l.next - l.t) * sr);
            }
            const rate = Math.max(0.35, l.rate * Math.pow(left, l.rateFall));
            l.next += clamp(-Math.log(1 - R.u() * 0.9999) / rate, 0.0004, 1.5);
          }
          l.t = end;
          if (l.t >= l.dur) this._endLayer(l);
          break;
        }
        case L_BED: this._renderBed(l, n, dt); break;
        case L_TEAR: this._renderTear(l, n, dt); break;
        case L_HISS: this._renderHiss(l, n, dt); break;
      }
    }
  }

  _endLayer(l) { l.on = false; this.lLive--; }

  /** Dull copies of the player's own crash, a little later each. */
  _renderRoom(n) {
    const L = this.bufs[0], Rr = this.bufs[1], D = this.room, len = D.length, T = this.taps, k = 1 - Math.exp((-TWO_PI * 2600) / this.sr), a = this.roomAmount;
    let peak = 0;
    for (let j = 0; j < n; j++) { const v = Math.abs(L[j]) + Math.abs(Rr[j]); if (v > peak) peak = v; }
    if (peak > 1e-4) this.roomLeft = Math.round(ECHO_SEC * this.sr);
    if (this.roomLeft === 0) return;
    let w = this.roomAt, low = this.roomLow;
    for (let j = 0; j < n; j++) {
      low += (0.5 * (L[j] + Rr[j]) - low) * k;
      let l = 0, r = 0, v = 0;
      for (let e = 0; e < T.length; e++) { let i = w - T[e]; if (i < 0) i += len; v = D[i]; l += v * ECHOES[e][1]; r += v * ECHOES[e][2]; }
      D[w] = low + v * ECHO_ROUND;
      if (++w === len) w = 0;
      L[j] += l * a; Rr[j] += r * a;
    }
    this.roomAt = w; this.roomLow = low;
    this.roomLeft = Math.max(0, this.roomLeft - n);
    if (this.roomLeft === 0) { D.fill(0); this.roomLow = 0; }
  }

  _renderBodies(n) {
    const noise = this.noise, sr = this.sr, R = this.rng;
    for (let i = 0; i < MAX_BODIES; i++) {
      const k = this.bodies[i];
      if (!k.on) continue;
      if (k.wait > 0) { k.wait -= n / sr; if (k.wait > 0) continue; }
      const L = this.bufs[k.bus === 0 ? 0 : k.bus + 1], Rr = k.bus === 0 ? this.bufs[1] : null;
      const at = momentAt(k.t / k.stretch), m = Math.min(MOMENTS - 1, Math.floor(at)), f = at - m, next = m + 1;
      const over = at >= MOMENTS, late = clamp(k.t / 0.7, 0, 1);
      let loud = 0;
      // Something that breaks makes one short crack, and that crack holds every pitch at the same instant. Noise of its own for each band
      // is steam; cracks they all share are a crash. Thousands a second at first, then so few that one hears single pieces.
      const xL = this.crackL, xR = this.crackR, rate = 260 + 3400 * Math.exp(-k.t / (0.13 * k.stretch)), per = rate / sr;
      const hiss = 0.3 + 0.15 * (1 - late), hard = Math.sqrt((1 - hiss * hiss) / 3 / per);
      for (let j = 0, p = k.p; j < n; j++) { p = (p + 1) & NOISE_MASK; xL[j] = noise[p] * hiss; xR[j] = noise[(p + 29989) & NOISE_MASK] * hiss; }
      while (k.crack < n) {
        const j = k.crack | 0, a = Math.exp(1.05 * (R.u() + R.u() + R.u() + R.u() - 2) * 1.73 - 1.1) * (R.u() < 0.5 ? -hard : hard), side = R.u();
        xL[j] += a * Math.sqrt(1.6 * (1 - side) + 0.2); xR[j] += a * Math.sqrt(1.6 * side + 0.2);
        k.crack += Math.max(0.5, -Math.log(1 - R.u() * 0.9999) / per);
      }
      k.crack -= n;
      for (let b = 0; b < BANDS; b++) {
        if (k.tilt[b] === 0) continue;
        const S = b < 5 ? k.low : b < 11 ? k.mid : k.high;
        const g0 = S[m * BANDS + b], g1 = next < MOMENTS ? S[next * BANDS + b] : 0;
        // Between two measured moments the middle and the top still crackle: many weak instants, few strong ones
        k.left[b] -= n;
        if (k.left[b] <= 0) {
          const u = R.u(), rough = b < 5 ? 0 : b < 11 ? 0.3 : 0.4;
          k.shake[b] = 1 - rough + rough * (0.25 + 2.1 * u * u);
          k.left[b] = sr * (b < 11 ? 0.0032 : 0.0011) * R.r(0.5, 1.6);
        }
        // what is still loud after the crush is heavy: the top goes first, otherwise it hisses
        const dull = b > 9 && !k.bright ? 1 - late * (b - 9) * 0.075 : 1;
        const want = over ? 0 : (g0 + (g1 - g0) * f) * k.shake[b] * k.tilt[b] * k.amp * dull, from = k.was[b];
        k.was[b] = want;
        if (want < 1e-5 && from < 1e-5) { k.z[b * 4] = k.z[b * 4 + 1] = k.z[b * 4 + 2] = k.z[b * 4 + 3] = 0; continue; }
        loud = 1;
        const step = (want - from) / n, b0 = k.b0[b], a1 = k.a1[b], a2 = k.a2[b], o = b * 4, wide = b > 4;
        let g = from, p = (k.p + b * 3671) & NOISE_MASK, z1 = k.z[o], z2 = k.z[o + 1], y1 = k.z[o + 2], y2 = k.z[o + 3];
        for (let j = 0; j < n; j++) {
          g += step;
          const x = wide ? xL[j] : noise[p = (p + 1) & NOISE_MASK], y = b0 * x + z1;
          z1 = z2 - a1 * y; z2 = -b0 * x - a2 * y;
          L[j] += y * g * k.gL;
          if (!Rr) continue;
          if (wide) { // every piece has its place, but the bass comes from everywhere
            const v = xR[j], q = b0 * v + y1;
            y1 = y2 - a1 * q; y2 = -b0 * v - a2 * q;
            Rr[j] += q * g * k.gR;
          } else Rr[j] += y * g * k.gR;
        }
        k.z[o] = z1; k.z[o + 1] = z2; k.z[o + 2] = y1; k.z[o + 3] = y2;
      }
      k.p = (k.p + n) & NOISE_MASK; k.t += n / sr;
      if (over && !loud) { k.on = false; this.kLive--; }
    }
  }

  _renderBed(l, n, dt) {
    const L = this.bufs[l.bus === 0 ? 0 : l.bus + 1], Rr = l.bus === 0 ? this.bufs[1] : null;
    const noise = this.noise, sr = this.sr;
    // Loudness jumps to a new random value a few dozen to a couple of hundred times a second
    l.jitLeft -= n;
    if (l.jitLeft <= 0) {
      const u = this.rng.u();
      l.jitTo = 0.22 + 1.25 * u * u;
      l.jitLeft = (sr / l.jitHz) * this.rng.r(0.4, 1.7);
    }
    const jk = 1 - Math.exp(-1 / (0.0016 * sr));
    const atk = 1 / (0.0016 * sr);
    const dec = Math.exp(-1 / (l.tau * sr));
    const holding = l.t < l.hold;
    let env = l.env, jit = l.jit, hpL = l.hp, lpL = l.sL, hpR = l.kick, lpR = l.sR;
    const hk = l.hpK, lk = l.lpK, a = l.amp, gL = l.gL, gR = l.gR;
    let pL = l.nL, pR = l.nR;
    for (let i = 0; i < n; i++) {
      if (holding) env = Math.min(1, env + atk); else env *= dec;
      jit += (l.jitTo - jit) * jk;
      const g = env * jit * a;
      const x = noise[pL = (pL + 1) & NOISE_MASK];
      hpL += (x - hpL) * hk; lpL += (x - hpL - lpL) * lk;
      // Cubing sharpens the grain: gaussian-like noise turns into splinters
      const yl = lpL * (0.62 + 0.75 * lpL * lpL);
      L[i] += yl * g * gL;
      if (Rr) {
        const y = noise[pR = (pR + 1) & NOISE_MASK];
        hpR += (y - hpR) * hk; lpR += (y - hpR - lpR) * lk;
        Rr[i] += (lpR * 0.7 + lpL * 0.3) * (0.62 + 0.75 * lpR * lpR) * g * gR;
      }
    }
    l.env = env; l.jit = jit; l.hp = hpL; l.sL = lpL; l.kick = hpR; l.sR = lpR; l.nL = pL; l.nR = pR;
    l.t += dt;
    if (l.t >= l.dur || (!holding && env < 1e-4)) this._endLayer(l);
  }

  _renderTear(l, n, dt) {
    const sr = this.sr, R = this.rng;
    const k = clamp(l.t / l.dur, 0, 1);
    const f = l.f0 * Math.pow(l.f1 / l.f0, k);
    const bend = 1 + 0.1 * Math.sin(l.t * 23 + l.nL) - 0.12 * k;
    l.b0.band(l.h0 * bend, l.q, sr); l.b1.band(l.h1 * bend, l.q * 1.2, sr); l.b2.band(l.h2 * bend, l.q * 0.8, sr);
    const L = this.bufs[l.bus === 0 ? 0 : l.bus + 1], Rr = l.bus === 0 ? this.bufs[1] : null;
    const atkN = 1 / (0.012 * sr);
    const fadeAt = 1 - 0.35;
    const noise = this.noise;
    let env = l.env, ph = l.ph, kick = l.kick, p = l.nL;
    const kd = Math.exp(-1 / (0.0011 * sr));
    const goal = k < fadeAt ? 1 : (1 - k) / 0.35;
    const g = l.amp * Math.sqrt(l.q) * 1.35;
    let step = l.jit * f / sr;
    for (let i = 0; i < n; i++) {
      env += clamp(goal - env, -atkN, atkN);
      ph += step;
      if (ph >= 1) { // the surfaces let go: one irregular slip
        ph -= 1;
        l.jit = clamp(1 + l.rough * (R.u() * 2 - 1) * 1.25, 0.25, 2.4);
        step = (l.jit * f) / sr;
        kick = (0.45 + 0.75 * R.u()) * (R.u() < 0.5 ? -1 : 1);
      }
      const x = kick * (0.6 + 0.8 * noise[p = (p + 1) & NOISE_MASK]);
      kick *= kd;
      const y = (l.b0.tick(x) + l.b1.tick(x) * 0.8 + l.b2.tick(x) * 0.55 + x * 0.035) * env * g;
      L[i] += y * l.gL;
      if (Rr) Rr[i] += y * l.gR;
    }
    l.env = env; l.ph = ph; l.kick = kick; l.nL = p;
    l.t += dt;
    if (l.t >= l.dur && env < 1e-3) this._endLayer(l);
  }

  _renderHiss(l, n, dt) {
    const k = clamp(l.t / l.dur, 0, 1);
    l.jitLeft -= n;
    if (l.jitLeft <= 0) {
      const u = this.rng.u();
      l.jitTo = 1 - l.rough * (u < 0.24 ? 0.9 : 0.35 * u);
      l.jitLeft = this.sr * this.rng.r(0.03, 0.16);
    }
    const goal = Math.min(1, l.t / 0.07) * Math.pow(1 - k, 1.35) * l.amp;
    const e0 = l.env, e1 = goal;
    const jk = 1 - Math.exp(-1 / (0.011 * this.sr));
    const L = this.bufs[l.bus === 0 ? 0 : l.bus + 1], Rr = l.bus === 0 ? this.bufs[1] : null;
    const noise = this.noise;
    let p = l.nL, jit = l.jit;
    for (let i = 0; i < n; i++) {
      jit += (l.jitTo - jit) * jk;
      const x = noise[p = (p + 1) & NOISE_MASK];
      const y = (l.b0.tick(x) * 1.3 + l.b1.tick(x)) * jit * (e0 + ((e1 - e0) * i) / n);
      L[i] += y * l.gL;
      if (Rr) Rr[i] += y * l.gR;
    }
    l.nL = p; l.jit = jit; l.env = e1;
    l.t += dt;
    if (l.t >= l.dur) this._endLayer(l);
  }

  /** Far-away wrecks lose their top end. `hz` 0 = open. */
  setAir(bus, hz) {
    this.airK[bus === 0 ? 0 : bus + 1] = hz > 0 && hz < this.sr * 0.4 ? 1 - Math.exp((-TWO_PI * hz) / this.sr) : 1;
    if (bus === 0) this.airK[1] = this.airK[0];
  }

  /** outs = [playerL, playerR, world1, world2, world3]; any may be missing. */
  render(outs, n) {
    const bufs = this.bufs;
    const CH = CRASH_BUSES + 1;
    for (let done = 0; done < n;) {
      const m = Math.min(n - done, CHUNK - (this.clock % CHUNK));
      if (this.idle && this._settled()) {
        if (this.fading) this.clear(); // released while the last sound was dying away
        for (let c = 0; c < CH; c++) if (outs[c]) outs[c].fill(0, done, done + m);
        this.clock += m; done += m;
        continue;
      }
      for (let c = 0; c < CH; c++) for (let j = 0; j < m; j++) bufs[c][j] = 0;
      this._stepLayers(m);
      this._renderBodies(m);
      this._renderPings(m);
      this._renderBursts(m);
      this._renderRoom(m);
      const f0 = this.fade, df = this.fading ? -1 / (0.015 * this.sr) : 0;
      for (let c = 0; c < CH; c++) {
        const b = bufs[c], out = outs[c], k = this.airK[c], r = this.dcR;
        let z = this.airZ[c], x1 = this.dcX[c], y1 = this.dcY[c], peak = 0;
        for (let j = 0; j < m; j++) {
          z += (b[j] - z) * k;
          const y = z - x1 + r * y1;
          x1 = z; y1 = y;
          // Rounded ceiling: linear to about 0.5, never above 1
          const o = y / Math.pow(1 + y * y * y * y, 0.25);
          if (out) out[done + j] = df === 0 ? o : o * Math.max(0, f0 + df * j);
          const ab = y < 0 ? -y : y;
          if (ab > peak) peak = ab;
        }
        this.airZ[c] = z; this.dcX[c] = x1; this.dcY[c] = y1;
        this.busHot[c] = peak > 3e-6 ? 40 : Math.max(0, this.busHot[c] - 1);
        if (this.busHot[c] === 0) { this.airZ[c] = 0; this.dcX[c] = 0; this.dcY[c] = 0; }
      }
      if (this.fading && (this.fade = Math.max(0, f0 + df * m)) === 0) this.clear();
      this.clock += m; done += m;
    }
  }

  _settled() {
    for (let c = 0; c <= CRASH_BUSES; c++) if (this.busHot[c] > 0) return false;
    return true;
  }
}

/** Written to when every layer is busy, so callers need no null checks. */
const SPARE_LAYER = makeLayer();

// -------------------------------------------------------------------------------------------- trackside

/** Emitter kinds in the order of their numbers; 0 is silence. */
export const TRACKSIDE_KINDS = Object.freeze([
  "", "siren", "diesel", "fire", "extinguisher", "crane", "beeper", "applause_driver", "grill", "broom", "radio", "drone",
]);
const K = Object.freeze({
  SIREN: 1, DIESEL: 2, FIRE: 3, EXTINGUISHER: 4, CRANE: 5, BEEPER: 6, APPLAUSE: 7, GRILL: 8, BROOM: 9, RADIO: 10, DRONE: 11,
});
export const TRACKSIDE_VOICES = 8;
/** Seconds a voice takes to open and to close, by kind. Closing is never faster than a click-free 30 ms. */
const GATE_IN = [0.03, 0.05, 0.35, 0.5, 0.03, 0.12, 0.004, 0.25, 0.4, 0.05, 0.6, 0.3];
const GATE_OUT = [0.05, 0.16, 0.5, 0.7, 0.09, 0.2, 0.03, 0.5, 0.5, 0.12, 0.6, 0.5];
/** Trim that brings every kind to about the same loudness at level 1, before distance. */
const KIND_GAIN = [0, 0.5, 0.45, 0.46, 0.46, 0.25, 0.32, 0.66, 0.8, 0.62, 0.2, 0.42];

const CLAPPERS = 26;
const semi = (hz, steps) => hz * Math.pow(2, steps / 12);

function makeVoice(index) {
  return {
    bus: index + 1, kind: 0, want: 0, seed: 1, wantSeed: 1, gate: 0, open: false,
    level: 0, levelTo: 0, rate: 0, rateTo: 0, pitch: 1, pitchTo: 1, cut: 18000, cutTo: 18000, gain: 0,
    t: 0, ph: 0, ph2: 0, ph3: 0, a: 0, b: 0, c: 0, d: 0, e: 0, kick: 0, knock: 0, cyl: 0, jit: 1,
    w0: 0.5, w1: 0.5, w2: 0.5, g0: 0.5, g1: 0.5, g2: 0.5, n0: 0, n1: 0, n2: 0, n3: 0, step: 0, np: 0, lp: 0, lp2: 0, air: 0, dcX: 0, dcY: 0,
    f0: new Biquad(), f1: new Biquad(), f2: new Biquad(), f3: new Biquad(), f4: new Biquad(),
    claps: new Float64Array(CLAPPERS), tune: new Int8Array(16), rng: new Rng(index * 77 + 5), hot: 0,
  };
}

/** Sawtooth corner rounded off, so a siren stays clean at every pitch. */
function blep(ph, step) {
  if (ph < step) { const x = ph / step; return x + x - x * x - 1; }
  if (ph > 1 - step) { const x = (ph - 1) / step; return x * x + x + x + 1; }
  return 0;
}

export class TracksideSynth extends GrainPool {
  constructor(sampleRate = 48000, seed = 0x5a17c3d) {
    super(sampleRate, seed, TRACKSIDE_VOICES + 1, 150, 110);
    this.voices = Array.from({ length: TRACKSIDE_VOICES }, (_, i) => makeVoice(i));
    this.live = 0;
    this.dcR = Math.exp((-TWO_PI * 18) / this.sr);
  }

  get idle() { return this.live === 0; }

  /**
   * Give voice `v` another job. It closes its old sound first, so a switch never clicks. `kind` 0 = off.
   * The seed picks this vehicle's own pitch, idle speed, or tune.
   */
  setKind(v, kind, seed = 1) {
    const o = this.voices[v];
    if (!o) return;
    o.want = kind >= 0 && kind < TRACKSIDE_KINDS.length ? kind | 0 : 0;
    o.wantSeed = (seed | 0) || 1;
    if (o.want !== 0) this.live = Math.max(1, this.live);
  }

  /** level 0..1, rate by kind (see EngineAudio.setWorldEmitters), pitch = Doppler ratio, cut = air absorption in Hz. */
  setVoice(v, level, rate, pitch, cut) {
    const o = this.voices[v];
    if (!o) return;
    o.levelTo = clamp(num(level), 0, 1); o.rateTo = clamp(num(rate), 0, 4);
    o.pitchTo = clamp(num(pitch, 1), 0.7, 1.45); o.cutTo = clamp(num(cut, 18000), 300, 20000);
  }

  clear() {
    this._dropGrains();
    for (const v of this.voices) { v.kind = v.want = 0; v.gate = v.gain = 0; v.open = false; v.air = v.dcX = v.dcY = 0; v.hot = 0; }
    this.live = 0;
  }

  _start(v) {
    const sr = this.sr, R = v.rng;
    v.kind = v.want; v.seed = v.wantSeed;
    R.seed(v.seed * 31 + v.kind);
    v.t = 0; v.gate = 0; v.gain = 0; v.open = false; v.ph = v.ph2 = v.ph3 = 0; v.kick = v.knock = 0; v.cyl = 0; v.jit = 1;
    v.w0 = v.w1 = v.w2 = v.g0 = v.g1 = v.g2 = 0.5; v.n0 = v.n1 = v.n2 = v.n3 = 0; v.step = 0; v.lp = v.lp2 = 0; v.e = 0;
    v.b = v.c = v.d = 0; // engine speed, key or loudness, depending on the kind: never the last one's
    v.np = (R.u() * NOISE_LEN) | 0;
    v.level = v.levelTo; v.rate = v.rateTo; v.pitch = v.pitchTo; v.cut = v.cutTo;
    v.f0.reset(); v.f1.reset(); v.f2.reset(); v.f3.reset(); v.f4.reset();
    v.a = R.r(0.965, 1.035); // no two machines are tuned alike
    switch (v.kind) {
      case K.SIREN: v.b = v.rate; v.f0.band(1080, 1.5, sr); v.f1.band(2250, 2.1, sr); v.f2.band(3900, 1.6, sr); break;
      case K.DIESEL:
        v.b = 780 * v.a; v.c = 0;
        v.f0.band(58 * v.a, 1.7, sr); v.f1.band(121 * v.a, 2.2, sr); v.f2.band(262 * v.a, 1.6, sr); v.f3.band(860 * v.a, 1.1, sr); v.f4.band(2300, 1.1, sr);
        break;
      case K.FIRE: v.f0.band(540, 0.6, sr); v.f1.band(3400, 0.5, sr); v.f2.band(92, 0.8, sr); break;
      case K.EXTINGUISHER: v.f0.band(5000, 0.55, sr); v.f1.band(2300, 0.7, sr); v.f2.band(420, 0.8, sr); break;
      case K.CRANE: v.f0.band(304 * v.a, 5, sr); v.f1.band(1380, 1.1, sr); v.f2.band(5200, 0.8, sr); break;
      case K.GRILL: v.f0.band(4300, 0.6, sr); v.f1.band(8200, 0.7, sr); break;
      case K.BROOM: v.f0.band(2300, 0.8, sr); break;
      case K.APPLAUSE: for (let i = 0; i < CLAPPERS; i++) v.claps[i] = R.r(0, 0.5); break;
      case K.DRONE: v.b = v.rate; v.f0.band(2900, 0.7, sr); v.f1.band(6400, 0.7, sr); break;
      case K.RADIO: v.f0.band(1450, 0.8, sr); v.f1.low(3700, 0.8, sr); this._writeTune(v); break;
    }
  }

  /** Random wandering value 0..1 that finds a new target `hz` times a second. */
  _wander(v, i, hz, dt) {
    const g = i === 0 ? v.g0 : i === 1 ? v.g1 : v.g2;
    let w = i === 0 ? v.w0 : i === 1 ? v.w1 : v.w2, goal = g;
    if (v.rng.u() < hz * dt) goal = v.rng.u();
    w += (goal - w) * (1 - Math.exp(-dt * hz * 2.2));
    if (i === 0) { v.g0 = goal; v.w0 = w; } else if (i === 1) { v.g1 = goal; v.w1 = w; } else { v.g2 = goal; v.w2 = w; }
    return w;
  }

  // ---- one block of each kind, added to `b`

  /** Two-tone horn (rate 0..1), wail (2) or yelp (3). Horn throats, driven hard. */
  _siren(v, b, n, dt) {
    const sr = this.sr, mode = Math.round(v.b);
    let hz;
    if (mode < 2) {
      const high = (v.t % 1.1) >= 0.55;
      hz = high ? 560 : 420;
    } else if (mode === 2) { // hand-wound wail, 20 a minute: quick up, slow down
      const p = (v.t / 3) % 1;
      const k = p < 0.4 ? 0.5 - 0.5 * Math.cos(Math.PI * p / 0.4) : 0.5 + 0.5 * Math.cos(Math.PI * (p - 0.4) / 0.6);
      hz = 600 * Math.pow(1400 / 600, k);
    } else {
      const p = (v.t * 3.1) % 1;
      hz = 620 * Math.pow(1350 / 620, p < 0.55 ? p / 0.55 : 1 - (p - 0.55) / 0.45);
    }
    hz *= v.a * v.pitch;
    if (v.c < 100) v.c = hz;
    v.c += (hz - v.c) * (1 - Math.exp(-dt / 0.011));
    const step = v.c / sr, step2 = step * 1.0047; // the pair of horns beats slowly
    const two = mode < 2 ? 1 : 0.55;
    for (let i = 0; i < n; i++) {
      v.ph += step; if (v.ph >= 1) v.ph -= 1;
      v.ph2 += step2; if (v.ph2 >= 1) v.ph2 -= 1;
      const x = (2 * v.ph - 1 - blep(v.ph, step)) + two * (2 * v.ph2 - 1 - blep(v.ph2, step2));
      const y = x * 0.16 + v.f0.tick(x) * 0.95 + v.f1.tick(x) * 0.8 + v.f2.tick(x) * 0.5;
      b[i] += y / Math.sqrt(1 + y * y);
    }
  }

  /** Four-cylinder truck diesel. rate up to 0.5 = idle, 1.1 = full revs; revs follow with the weight of a flywheel. */
  _diesel(v, b, n, dt) {
    const sr = this.sr, R = v.rng, noise = this.noise;
    const gas = clamp((v.rate - 0.5) / 0.6, 0, 1), goal = (780 + 1750 * gas) * v.a;
    const load = clamp((goal - v.b) / 500, 0, 1);
    v.b += (goal - v.b) * (1 - Math.exp(-dt / (goal > v.b ? 0.42 : 0.85)));
    // Lifting off after a hard pull lets the air brakes sigh
    v.c += (gas - v.c) * (1 - Math.exp(-dt / 1.1));
    if (v.c > 0.3 && gas < 0.06 && v.t > 1) {
      v.c = 0;
      this._burst(0, 4600, 0.6, 0.3, 0.012, 0.16, 0.11, v.bus, 0, 0.35 * sr, 3000, 0.2);
      this._burst(0, 5200, 0.6, 0.18, 0.006, 0.03, 0.05, v.bus, 0, 0.78 * sr);
    }
    const r = v.b / 780, up = clamp((v.b / v.a - 780) / 1750, 0, 1);
    const step = (v.b / 30 / sr) * v.pitch, kd = Math.exp(-1 / (0.0024 * sr / Math.sqrt(r))), nd = Math.exp(-1 / (0.0011 * sr));
    const flow = 0.03 + 0.16 * up + 0.12 * load, whistle = 0.0025 + 0.03 * up * up;
    const ws = (TWO_PI * (2300 + 4300 * up) * v.a * v.pitch) / sr;
    for (let i = 0; i < n; i++) {
      v.ph += step * v.jit;
      if (v.ph >= 1) {
        v.ph -= 1; v.cyl = (v.cyl + 1) & 3;
        v.jit = 1 + R.r(-0.02, 0.02) * (1.6 - up);
        v.kick = (v.cyl === 0 ? 1 : v.cyl === 1 ? 0.8 : v.cyl === 2 ? 0.93 : 0.74) * R.r(0.82, 1.08) * (0.75 + 0.5 * load);
        v.knock = R.r(0.55, 1) * (1 - 0.45 * up);
      }
      const w = noise[v.np = (v.np + 1) & NOISE_MASK];
      v.kick *= kd; v.knock *= nd;
      const x = v.kick * (1 + 0.35 * w);
      v.ph3 += ws; if (v.ph3 > TWO_PI) v.ph3 -= TWO_PI;
      const y = v.f0.tick(x) * 3.1 + v.f1.tick(x) * 2.6 + v.f2.tick(x + w * flow * (0.4 + v.kick)) * 2.6
        + v.f3.tick(w * v.knock) * 2.6 + v.f4.tick(w * v.knock) * 1.7 + Math.sin(v.ph3) * whistle;
      b[i] += y / Math.sqrt(1 + 0.6 * y * y);
    }
  }

  /** Fuel fire: a roar that breathes, flapping flames and cracks. The level is also the size of the fire. */
  _fire(v, b, n, dt) {
    const sr = this.sr, R = v.rng, noise = this.noise, size = v.level;
    const u0 = this._wander(v, 0, 9, dt), u1 = this._wander(v, 1, 1.7, dt), u2 = this._wander(v, 2, 22, dt);
    v.ph += dt * lerp(2.6, 1.15, size); // a pool of flame puffs, the slower the wider
    const puff = 0.5 + 0.5 * Math.sin(v.ph * TWO_PI);
    const roar = 0.4 + 0.4 * u0 + 0.35 * u1 + 0.22 * puff, flap = 0.1 + 0.75 * u2 * u2 * u0 + 0.12 * puff, hiss = 0.03 + 0.1 * u1;
    const k1 = 1 - Math.exp((-TWO_PI * 130) / sr), k2 = 1 - Math.exp((-TWO_PI * 330) / sr);
    for (let i = 0; i < n; i++) {
      const x = noise[v.np = (v.np + 1) & NOISE_MASK];
      v.lp += (x - v.lp) * k1; v.lp2 += (v.lp - v.lp2) * k2;
      b[i] += v.lp2 * 5.2 * roar + v.f2.tick(x) * 2.2 * roar + v.f0.tick(x) * flap + v.f1.tick(x) * hiss;
    }
    v.n0 -= dt;
    while (v.n0 <= 0) {
      const u = R.u(), a = 0.05 + 0.75 * Math.pow(u, 5);
      this._burst(1, R.f(1100, 7600), R.r(0.9, 2.2), a, 0.0003, 0, R.r(0.0012, 0.006), v.bus, 0, Math.max(0, (v.n0 + dt) * sr));
      if (u > 0.93) this._ping(R.f(190, 420), a * 0.5, 0.012, v.bus, 0, Math.max(0, (v.n0 + dt) * sr));
      v.n0 += -Math.log(1 - 0.999 * R.u()) / lerp(6, 27, size);
    }
  }

  /** Powder or foam under pressure. Opens in 30 ms, sags as the bottle empties, spits when it is shut. */
  _extinguisher(v, b, n, dt) {
    const sr = this.sr, noise = this.noise;
    const u0 = this._wander(v, 0, 34, dt), u1 = this._wander(v, 1, 5, dt);
    const sag = Math.exp(-v.t * 0.11);
    v.f0.band(5200 * (0.72 + 0.28 * sag), 0.55, sr); v.f1.band(2300 * (0.8 + 0.2 * sag), 0.7, sr);
    const g = (0.72 + 0.28 * u0) * (0.75 + 0.25 * u1), hp = 1 - Math.exp((-TWO_PI * 1500) / sr);
    if (v.step === 0) { v.step = 1; this._burst(1, 1900, 0.6, 0.5, 0.001, 0.004, 0.02, v.bus, 0, 0); }
    for (let i = 0; i < n; i++) {
      const x = noise[v.np = (v.np + 1) & NOISE_MASK];
      v.lp += (x - v.lp) * hp;
      b[i] += ((x - v.lp) * 0.36 + v.f0.tick(x) * 1.25 + v.f1.tick(x) * 0.75 + v.f2.tick(x) * 0.3 * u0) * g;
    }
  }

  /** Hydraulic pump and rams. rate = how fast the boom moves, 0..1. */
  _crane(v, b, n, dt) {
    const sr = this.sr, R = v.rng, noise = this.noise;
    const move = clamp(v.rate, 0, 1);
    v.b += (move - v.b) * (1 - Math.exp(-dt / 0.16));
    if (v.c < 0.25 && v.b > 0.25) { v.c = 1; this._grain(G.THUD, 120, 0.3, v.bus, 0, 0); }
    if (v.c > 0.5 && v.b < 0.12) { v.c = 0; this._burst(0, 4200, 0.7, 0.34, 0.004, 0.05, 0.07, v.bus, 0, 0); this._grain(G.THUD, 96, 0.35, v.bus, 0, 0.02 * sr); }
    const hz = 180 * v.a * (1 + 0.16 * v.b) * v.pitch, step = hz / sr;
    const hum = 0.09 + 0.24 * v.b, flow = 0.05 + 0.75 * v.b, u0 = this._wander(v, 0, 12, dt);
    for (let i = 0; i < n; i++) {
      v.ph += step; if (v.ph >= 1) v.ph -= 1;
      const p = v.ph * TWO_PI, x = noise[v.np = (v.np + 1) & NOISE_MASK];
      const tone = Math.sin(p) + 0.55 * Math.sin(2 * p + 0.6) + 0.38 * Math.sin(3 * p) + 0.3 * Math.sin(7 * p + 1.1) + 0.12 * Math.sin(14 * p);
      b[i] += tone * hum * (0.85 + 0.3 * u0) + (v.f0.tick(x) * 2.6 + v.f1.tick(x) * 0.4 + v.f2.tick(x) * 0.12) * flow;
    }
    // Load swinging on its chain
    v.n0 -= dt;
    if (v.n0 <= 0) {
      v.n0 = R.r(0.25, 1.1);
      if (v.b > 0.1) { this._grain(G.LINK, R.f(1100, 2600), 0.22, v.bus, 0, 0); if (R.u() < 0.35) this._grain(G.TUBE, R.f(240, 420), 0.14, v.bus, 0, 0.03 * sr); }
    }
  }

  /** Racing drone: four rotors that never turn quite alike, their blades tearing at the air. rate = share of full thrust. */
  _drone(v, b, n, dt) {
    const sr = this.sr, noise = this.noise;
    v.b += (clamp(v.rate, 0.1, 1.2) - v.b) * (1 - Math.exp(-dt / 0.07));
    // thrust goes with the square of the speed; three blades a rotor: about 560 Hz when it hovers, 1,400 flat out
    const hz = 1360 * Math.sqrt(v.b) * v.a * v.pitch, u0 = this._wander(v, 0, 9, dt) - 0.5, u1 = this._wander(v, 1, 7, dt) - 0.5, u2 = this._wander(v, 2, 11, dt) - 0.5;
    const s0 = hz * (1 + 0.035 * u0) / sr, s1 = hz * (1.017 + 0.03 * u1) / sr, s2 = hz * (0.981 + 0.03 * u2) / sr, air = 0.25 + 0.75 * v.b;
    for (let i = 0; i < n; i++) {
      v.ph += s0; if (v.ph >= 1) v.ph -= 1; v.ph2 += s1; if (v.ph2 >= 1) v.ph2 -= 1; v.ph3 += s2; if (v.ph3 >= 1) v.ph3 -= 1;
      const x = noise[v.np = (v.np + 1) & NOISE_MASK], saw = 2 * (v.ph + v.ph2 + v.ph3) - 3 - blep(v.ph, s0) - blep(v.ph2, s1) - blep(v.ph3, s2);
      b[i] += saw * 0.30 + Math.sin(v.ph * TWO_PI / 1) * 0.22 + (v.f0.tick(x) * 0.9 + v.f1.tick(x) * 0.6) * air * (1 + 0.5 * saw * 0.33);
    }
  }

  /** Reversing alarm. rate = tempo, 1 = half a second on, half off. */
  _beeper(v, b, n, dt) {
    const sr = this.sr, tempo = v.rate > 0.05 ? clamp(v.rate, 0.5, 2) : 1;
    v.ph2 += dt * tempo;
    if (v.ph2 >= 1) v.ph2 -= 1;
    const goal = v.ph2 < 0.5 ? 1 : 0, atk = 1 / (0.004 * sr), step = (1190 * v.a * v.pitch) / sr;
    for (let i = 0; i < n; i++) {
      v.b += clamp(goal - v.b, -atk, atk);
      v.ph += step; if (v.ph >= 1) v.ph -= 1;
      const p = v.ph * TWO_PI;
      b[i] += (Math.sin(p) + 0.22 * Math.sin(2 * p) + 0.34 * Math.sin(3 * p) + 0.08 * Math.sin(5 * p)) * v.b * v.b * (3 - 2 * v.b);
    }
  }

  /** Two dozen people clapping, every one at a pace, a pitch and a strength of their own. */
  _applause(v, dt) {
    const R = v.rng, sr = this.sr, on = Math.ceil(CLAPPERS * clamp(0.25 + 0.85 * v.level, 0, 1));
    for (let i = 0; i < CLAPPERS; i++) {
      v.claps[i] -= dt;
      if (v.claps[i] > 0) continue;
      const own = ((i * 0.618034) % 1), own2 = ((i * 0.754878) % 1);
      const wait = Math.max(0, (v.claps[i] + dt) * sr);
      v.claps[i] += lerp(0.2, 0.33, own) * R.r(0.9, 1.12);
      if (i >= on || R.u() < 0.06) continue;
      const a = lerp(0.22, 0.62, own2) * R.r(0.7, 1.1), hz = lerp(760, 1750, own2) * R.r(0.93, 1.07);
      this._burst(1, hz, 1.7, a, 0.0004, 0.0008, lerp(0.0045, 0.009, own), v.bus, 0, wait); // the cupped hands
      this._burst(0, hz * 2.7, 0.8, a * 0.42, 0.0003, 0, 0.0028, v.bus, 0, wait);            // the skin
    }
  }

  /** Fat on hot steel: a sizzle made of bursting droplets, spits, and now and then a spatula. */
  _grillKind(v, b, n, dt) {
    const sr = this.sr, R = v.rng, noise = this.noise;
    const u0 = this._wander(v, 0, 60, dt), u1 = this._wander(v, 1, 0.9, dt), u2 = this._wander(v, 2, 17, dt);
    const g = (0.12 + 0.5 * u0 * u0 + 0.35 * u2) * (0.45 + 0.75 * u1);
    for (let i = 0; i < n; i++) {
      const x = noise[v.np = (v.np + 1) & NOISE_MASK];
      b[i] += (v.f0.tick(x) * 0.8 + v.f1.tick(x) * 0.85) * g;
    }
    v.n0 -= dt;
    while (v.n0 <= 0) {
      const u = R.u();
      this._burst(1, R.f(3000, 10500), 1.4, 0.05 + 0.4 * u * u * u * u, 0.0002, 0, R.r(0.0008, 0.004), v.bus, 0, Math.max(0, (v.n0 + dt) * sr));
      v.n0 += -Math.log(1 - 0.999 * R.u()) / (26 + 34 * u1);
    }
    v.n1 -= dt;
    if (v.n1 <= 0) { // turning the food
      if (v.t > 1) {
        const f = R.f(1500, 2300);
        for (let k = 0, w = 0; k < 2 + (R.u() * 3 | 0); k++, w += R.r(0.09, 0.2)) this._grain(G.PAN, f * R.r(0.97, 1.03), 0.13, v.bus, 0, w * sr);
        v.g1 = 1; // and it hisses up
      }
      v.n1 = R.r(5, 12);
    }
  }

  /** A stiff broom on asphalt pushing glass and carbon: long stroke, short return. */
  _broom(v, b, n, dt) {
    const sr = this.sr, R = v.rng, noise = this.noise, tempo = v.rate > 0.05 ? clamp(v.rate, 0.5, 2) : 1;
    v.ph += dt * tempo / 0.98;
    if (v.ph >= 1) { v.ph -= 1; v.b = R.r(0.75, 1.05); v.d = R.r(0.94, 1.08); v.n0 = 0; }
    if (v.b === 0) { v.b = 1; v.d = 1; }
    const push = v.ph < 0.44, p = push ? v.ph / 0.44 : (v.ph - 0.56) / 0.26;
    const env = p > 0 && p < 1 ? Math.pow(Math.sin(Math.PI * Math.pow(p, 0.72)), 1.3) * (push ? 1 : 0.42) * v.b : 0;
    const e0 = v.c; v.c = env;
    v.f0.band((push ? lerp(1700, 3300, p) : 2600) * v.d, 0.75, sr);
    const u0 = this._wander(v, 0, 90, dt);
    for (let i = 0; i < n; i++) {
      const x = noise[v.np = (v.np + 1) & NOISE_MASK];
      b[i] += v.f0.tick(x * (0.5 + 1.1 * x * x)) * (0.5 + 1.0 * u0) * (e0 + ((env - e0) * i) / n) * 1.5;
    }
    if (push && env > 0.3) { // what it is sweeping
      v.n0 -= dt;
      while (v.n0 <= 0) {
        const u = R.u();
        this._grain(u < 0.45 ? G.GLASS : u < 0.75 ? G.STONE : G.CARBON, R.f(2200, 7600), 0.07 + 0.16 * u * u, v.bus, 0, Math.max(0, (v.n0 + dt) * sr));
        v.n0 += -Math.log(1 - 0.999 * R.u()) / 16;
      }
    }
  }

  /** Sixteen melody notes that lean on a pentatonic scale and repeat like a chorus: made up on the spot, nobody's song. */
  _writeTune(v) {
    const R = v.rng;
    let p = 2 + (R.u() * 3 | 0);
    for (let i = 0; i < 8; i++) {
      p = clamp(p + ((R.u() * 5) | 0) - 2, 0, 7);
      v.tune[i] = i > 0 && R.u() < 0.24 ? -1 : p;
      v.tune[i + 8] = i < 5 ? v.tune[i] : clamp(p - (i - 5), 0, 7);
    }
    v.b = R.f(98, 131);                 // key
    v.c = R.r(0.146, 0.176);            // eighth note, seconds
    v.d = R.u() < 0.5 ? 0 : 1;          // which chord round
  }

  _pluck(v, hz, amp, tau, wait, bright) {
    for (let k = 1; k <= (hz > 500 ? 3 : 4); k++) this._ping(hz * k * (1 + 0.0004 * k * k), (amp * bright) / Math.pow(k, 1.15), tau / Math.sqrt(k), v.bus, 0, wait);
  }

  _late(R, on) { return on + R.u() * 0.022 * this.sr; }

  /** A camp radio: a small band playing through a small loudspeaker. */
  _radio(v, b, n, dt) {
    const sr = this.sr;
    v.n0 -= dt;
    if (v.n0 <= 0) {
      // Players, not a machine: no two notes come equally hard or exactly on the beat
      const R = v.rng, on = Math.max(0, (v.n0 + dt) * sr);
      const s = v.step, bar = (s >> 3) & 3, q = s & 7, key = v.b;
      const root = ROUNDS[v.d][bar], minor = root === 9;
      if (q === 0 || q === 4 || (q === 7 && bar & 1)) this._pluck(v, semi(key, root) / (root > 6 ? 2 : 1), 0.44 * (0.62 + 0.62 * R.u()), 0.3, this._late(R, on), 1);          // bass
      if (q === 2 || q === 6 || (q === 3 && R.u() < 0.7)) {
        const w = this._late(R, on), g = (q === 3 ? 0.08 : 0.14) * (0.62 + 0.62 * R.u());
        for (const t of minor ? CHORD_MIN : CHORD_MAJ) this._pluck(v, semi(key, root + t) * 2, g, 0.16, w + 0.0025 * t * sr, 1);
      }
      if (q === 0 || q === 5) this._ping(92, 0.55 * (0.62 + 0.62 * R.u()), 0.07, v.bus, 0, this._late(R, on), 52, 0.03);                                                 // kick
      if (q === 2 || q === 6) this._burst(0, 1900, 0.5, 0.3 * (0.62 + 0.62 * R.u()), 0.0006, 0.004, 0.045, v.bus, 0, this._late(R, on));                                 // snare
      if (!(q & 1) || R.u() < 0.6) this._burst(0, 7000, 0.8, (q & 1 ? 0.035 : 0.07) * (0.62 + 0.62 * R.u()), 0.0004, 0, 0.012, v.bus, 0, this._late(R, on));                                             // hat
      const sung = (s >> 6) % 3 !== 2, note = v.tune[(s >> 1) & 15];                                                                // the third time round the band plays alone
      if (sung && (s & 1) === 0 && note >= 0) this._pluck(v, semi(key, PENTA[note]) * 4, 0.27 * (0.62 + 0.62 * R.u()), 0.3, this._late(R, on), 1);
      v.step++;
      v.n0 += v.c * (q & 1 ? 0.92 : 1.08); // it swings a little
    }
    for (let i = 0; i < n; i++) { // grains are already in the bus: squeeze them through the speaker
      const y = v.f1.tick(v.f0.tick(b[i]) * 4.7);
      b[i] = y / Math.sqrt(1 + y * y);
    }
  }

  /** outs[v] is a mono block per voice; missing ones are skipped. */
  render(outs, n) {
    const V = TRACKSIDE_VOICES;
    for (let done = 0; done < n;) {
      const m = Math.min(n - done, CHUNK - (this.clock % CHUNK));
      if (this.live === 0) {
        for (let i = 0; i < V; i++) if (outs[i]) outs[i].fill(0, done, done + m);
        this.clock += m; done += m;
        continue;
      }
      const sr = this.sr, dt = m / sr;
      for (let i = 0; i < V; i++) this.bufs[i + 2].fill(0, 0, m);
      for (let i = 0; i < V; i++) { // sources that only throw grains must do so before the grains are drawn
        const v = this.voices[i];
        if (v.kind !== v.want && v.gain < 1e-4) {
          if (v.kind !== 0) this._dropGrains(v.bus);
          if (v.want !== 0) this._start(v); else { v.kind = 0; v.gate = v.gain = 0; v.air = v.dcX = v.dcY = 0; }
        }
        if (v.kind === 0) continue;
        if (v.kind === K.APPLAUSE && (v.open || v.gate > 0)) this._applause(v, dt);
      }
      this._renderPings(m);
      this._renderBursts(m);
      let live = 0;
      for (let i = 0; i < V; i++) {
        const v = this.voices[i], b = this.bufs[i + 2], out = outs[i];
        if (v.kind === 0) { if (out) out.fill(0, done, done + m); if (v.want !== 0) live++; continue; }
        live++;
        const ks = 1 - Math.exp(-dt / 0.03);
        v.level += (v.levelTo - v.level) * ks; v.rate += (v.rateTo - v.rate) * ks;
        v.pitch += (v.pitchTo - v.pitch) * ks; v.cut += (v.cutTo - v.cut) * ks;
        const wantOpen = v.kind === v.want && v.levelTo > 0.004;
        if (wantOpen && !v.open && v.gate < 0.02) { v.t = 0; v.step = v.kind === K.RADIO ? v.step : 0; } // a new spray, a new siren cycle
        v.open = wantOpen;
        // A fire or a pump sounds for minutes: every 0.2 s it goes on somewhere else in the noise, or one hears the 1.4 s go round
        if ((this.clock & 8191) === 0) {
          let h = (this.clock >>> 13) * 8 + i + 1;
          h = Math.imul(h ^ (h >>> 5), 0x45d9f3b); h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
          v.np = (h ^ (h >>> 13)) & NOISE_MASK;
        }
        const g0 = v.gain;
        v.gate = clamp(v.gate + (wantOpen ? dt / GATE_IN[v.kind] : -dt / GATE_OUT[v.kind]), 0, 1);
        const s = v.gate * v.gate * (3 - 2 * v.gate);
        const g1 = v.gate <= 0 ? 0 : s * KIND_GAIN[v.kind] * Math.sqrt(Math.max(v.level, wantOpen ? 0 : 0.02));
        v.gain = g1;
        if (g1 > 0 || g0 > 0) {
          switch (v.kind) {
            case K.SIREN: this._siren(v, b, m, dt); break;
            case K.DIESEL: this._diesel(v, b, m, dt); break;
            case K.FIRE: this._fire(v, b, m, dt); break;
            case K.EXTINGUISHER: this._extinguisher(v, b, m, dt); break;
            case K.CRANE: this._crane(v, b, m, dt); break;
            case K.BEEPER: this._beeper(v, b, m, dt); break;
            case K.GRILL: this._grillKind(v, b, m, dt); break;
            case K.BROOM: this._broom(v, b, m, dt); break;
            case K.DRONE: this._drone(v, b, m, dt); break;
            case K.RADIO: this._radio(v, b, m, dt); break;
          }
          v.t += dt;
        }
        // Air absorption, DC trap, gate, rounded ceiling
        const k = 1 - Math.exp((-TWO_PI * Math.min(v.cut, sr * 0.42)) / sr), r = this.dcR, slope = (g1 - g0) / m;
        let z = v.air, x1 = v.dcX, y1 = v.dcY, g = g0;
        for (let j = 0; j < m; j++) {
          g += slope;
          z += (b[j] - z) * k;
          const y = z - x1 + r * y1;
          x1 = z; y1 = y;
          const o = y * g;
          if (out) out[done + j] = o / Math.pow(1 + o * o * o * o, 0.25);
        }
        v.air = z; v.dcX = x1; v.dcY = y1;
      }
      this.live = live;
      this.clock += m; done += m;
    }
  }
}
const CHORD_MAJ = [0, 4, 7], CHORD_MIN = [0, 3, 7], PENTA = [0, 2, 4, 7, 9, 12, 14, 16];
const ROUNDS = [[0, 5, 9, 7], [0, 9, 5, 7]]; // I IV vi V, or I vi IV V

export { S as CRASH_STRUCT, NOISE_MASK, makeNoise, Rng, Biquad, clamp as clampNum };

// ------------------------------------------------------------------------------------------ main thread

// By kind: how much it matters when voices run out, the distance (m) at which it is at full level, how far it
// is worth a voice at all, and how many of it may sound together.
const PRIORITY = [0, 1, 0.8, 0.95, 1, 0.85, 0.7, 0.9, 0.35, 0.5, 0.4, 0.6];
const REF_M = [1, 15, 6.5, 7, 6, 7, 7, 9, 2.4, 4, 3.6, 5.5];
const REACH_M = [1, 1100, 300, 240, 170, 220, 280, 240, 50, 80, 75, 210];
const CAP = [0, 2, 3, 2, 2, 1, 2, 1, 2, 1, 1, 1];
const PEOPLE = [0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 1, 0]; // follow the crowd slider
const KIND_NUMBER = new Map(TRACKSIDE_KINDS.map((name, i) => [name, i]).filter(([name]) => name));
const MAX_PICKS = 24;
const SOUND_SPEED = 343;

/**
 * Hands the few voices to the emitters that matter most, frame after frame, without allocating.
 * An emitter keeps its voice until something clearly more important needs it, so nothing flickers.
 */
export class VoiceAllocator {
  constructor(voices = TRACKSIDE_VOICES) {
    this.slots = Array.from({ length: voices }, () => ({
      src: null, kind: 0, x: 0, y: 0, z: 0, dist: 0, slope: 0, level: 0, rate: 0, pitch: 1, cut: 18000,
      seed: 0, fresh: false, freeAt: 0, still: 0, px: 0, pz: 0, mode: -1, quiet: 0,
    }));
    this.pick = new Array(MAX_PICKS).fill(null);
    this.score = new Float64Array(MAX_PICKS);
    this.index = new Int32Array(MAX_PICKS);
    this.dists = new Float64Array(MAX_PICKS);
    this.n = 0;
    this.used = new Int32Array(TRACKSIDE_KINDS.length);
    this.serial = 0;
  }

  _slotOf(e) {
    for (let i = 0; i < this.slots.length; i++) if (this.slots[i].src === e) return this.slots[i];
    return null;
  }

  _offer(e, x, y, z) {
    this.serial++;
    if (!e || !e.active || !Number.isFinite(e.x) || !Number.isFinite(e.y) || !Number.isFinite(e.z)) return;
    const kind = KIND_NUMBER.get(e.kind) || 0;
    if (kind === 0) return;
    const own = this._slotOf(e);
    // A shut-off nozzle keeps its voice for a moment: the next spray follows soon
    if (!(e.level > 0.004) && !own) return;
    const d = Math.hypot(e.x - x, e.y - y, e.z - z);
    if (d > REACH_M[kind] * (own ? 1.1 : 1)) return;
    let s = PRIORITY[kind] * Math.sqrt(Math.min(1, REF_M[kind] / Math.max(1, d))) * (0.5 + 0.5 * Math.min(1, num(e.level, 0)));
    if (own && own.kind === kind) s = s * 1.35 + 0.02;
    if (this.n === MAX_PICKS && s <= this.score[MAX_PICKS - 1]) return;
    let i = this.n < MAX_PICKS ? this.n++ : MAX_PICKS - 1;
    for (; i > 0 && this.score[i - 1] < s; i--) {
      this.score[i] = this.score[i - 1]; this.pick[i] = this.pick[i - 1]; this.index[i] = this.index[i - 1]; this.dists[i] = this.dists[i - 1];
    }
    this.score[i] = s; this.pick[i] = e; this.index[i] = this.serial; this.dists[i] = d;
  }

  _walk(list, x, y, z) {
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (Array.isArray(e)) this._walk(e, x, y, z); else this._offer(e, x, y, z);
    }
  }

  /** `list`: emitters, or arrays of emitters. (x, y, z) is the ear, `now` a clock in seconds, `people` 0..1 the crowd slider. */
  update(list, x, y, z, now, dt, people = 1) {
    this.n = 0; this.serial = 0;
    if (list) this._walk(list, x, y, z);
    // Best first, within the cap of each kind; everything past the number of voices goes without
    this.used.fill(0);
    let room = this.slots.length;
    for (let i = 0; i < this.n; i++) {
      const kind = KIND_NUMBER.get(this.pick[i].kind);
      if (room <= 0 || this.used[kind] >= CAP[kind]) { this.pick[i] = null; continue; }
      this.used[kind]++; room--;
    }
    for (let j = 0; j < this.slots.length; j++) {
      const s = this.slots[j];
      if (!s.src) continue;
      let kept = -1;
      for (let i = 0; i < this.n; i++) if (this.pick[i] === s.src) { kept = i; break; }
      const jumped = kept >= 0 && Math.hypot(s.src.x - s.x, s.src.z - s.z) > 30; // the pooled record now stands for something else
      if (kept < 0 || jumped || KIND_NUMBER.get(s.src.kind) !== s.kind) {
        s.src = null; s.level = 0; s.freeAt = now + GATE_OUT[s.kind] + 0.06;
        continue;
      }
      this._follow(s, s.src, this.dists[kept], now, dt, people);
      this.pick[kept] = null;
    }
    for (let i = 0; i < this.n; i++) {
      const e = this.pick[i];
      if (!e) continue;
      this.pick[i] = null;
      let slot = null;
      for (let j = 0; j < this.slots.length; j++) if (!this.slots[j].src && now >= this.slots[j].freeAt) { slot = this.slots[j]; break; }
      if (!slot) continue;
      const kind = KIND_NUMBER.get(e.kind);
      slot.src = e; slot.kind = kind; slot.fresh = true; slot.seed = 11 + this.index[i] * 37;
      slot.x = slot.px = e.x; slot.z = slot.pz = e.z; slot.y = e.y;
      slot.dist = this.dists[i]; slot.slope = 0; slot.still = 0; slot.pitch = 1; slot.mode = -1;
      this._follow(slot, e, slot.dist, now, dt, people);
    }
  }

  _follow(s, e, dist, now, dt, people) {
    const step = Math.max(1e-3, dt);
    // Doppler from the change of distance; a camera cut is not motion
    const v = (dist - s.dist) / step;
    if (Math.abs(v) < 130) s.slope += (v - s.slope) * (1 - Math.exp(-step / 0.09));
    s.dist = dist;
    s.pitch = clamp(SOUND_SPEED / (SOUND_SPEED + s.slope), 0.78, 1.28);
    s.cut = clamp(21000 / (1 + dist / 55), 1400, 18000);
    let level = clamp(num(e.level), 0, 1), rate = num(e.rate, 0);
    if (s.kind === K.SIREN) {
      // Two vehicles never carry the same siren; and nobody leaves it howling once they have pulled up
      if (s.mode < 0) {
        s.mode = rate >= 1.5 ? Math.min(3, Math.round(rate)) : 0;
        for (const o of this.slots) if (o !== s && o.src && o.kind === K.SIREN && o.mode === s.mode) s.mode = s.mode === 0 ? 2 : 0;
      }
      rate = s.mode;
      const speed = Math.hypot(e.x - s.px, e.z - s.pz) / step;
      s.still = speed < 2 ? s.still + step : 0;
      if (s.still > 1.6) level = 0;
    }
    // Parked beside a wreck for a minute or two, an idling truck must not fill the whole scene
    if (s.kind === K.DIESEL) level *= 0.5 + 0.5 * clamp((rate - 0.5) / 0.4, 0, 1);
    s.px = e.x; s.pz = e.z;
    s.x = e.x; s.y = e.y; s.z = e.z;
    if (PEOPLE[s.kind]) level *= people * people;
    // Fade in from the edge of its reach instead of switching on
    level *= clamp((REACH_M[s.kind] - dist) / (REACH_M[s.kind] * 0.2), 0, 1);
    s.level = level; s.rate = rate;
  }

  release(now) {
    for (const s of this.slots) if (s.src) { s.src = null; s.level = 0; s.freeAt = now + GATE_OUT[s.kind] + 0.06; }
  }
}

function setNow(param, value) { if (param && Math.abs(param.value - value) > 1e-4 * (1 + Math.abs(value))) param.value = value; }

/**
 * The nodes around the two processors: a panner per voice, a panner per wreck. Built once; panners that have been
 * silent for a while are taken off the graph so they cost nothing. The owner feeds `world` through whatever the
 * listener sits inside.
 */
export class IncidentAudio {
  /** own = where the player's crash goes (stereo), world = everything placed in the scene. */
  constructor(ctx, own, world) {
    this.ctx = ctx;
    this.world = world;
    this.alloc = new VoiceAllocator();
    this.crash = new AudioWorkletNode(ctx, "ar01-crash", {
      numberOfInputs: 0, numberOfOutputs: CRASH_BUSES, outputChannelCount: [2, 1, 1, 1],
    });
    this.crash.connect(own, 0);
    this.trackside = new AudioWorkletNode(ctx, "ar01-trackside", {
      numberOfInputs: 0, numberOfOutputs: TRACKSIDE_VOICES, outputChannelCount: new Array(TRACKSIDE_VOICES).fill(1),
    });
    const p = this.trackside.parameters;
    this.voices = Array.from({ length: TRACKSIDE_VOICES }, (_, v) => {
      const place = this._place(8, 1);
      this.trackside.connect(place.node, v);
      return { ...place, kind: 0, level: p.get(`level${v}`), rate: p.get(`rate${v}`), pitch: p.get(`pitch${v}`), cut: p.get(`cut${v}`) };
    });
    this.wrecks = Array.from({ length: CRASH_BUSES - 1 }, (_, i) => {
      const place = this._place(16, 0.95);
      this.crash.connect(place.node, i + 1);
      return { ...place, x: 0, y: 0, z: 0, until: -1, sev: 0 };
    });
    this.lastNow = 0;
    this.seed = (Math.random() * 0xffff) | 0; // the first crash of a session is not always the same one
  }

  _place(ref, rolloff) {
    const node = this.ctx.createPanner();
    node.panningModel = "HRTF";
    node.distanceModel = "inverse";
    node.refDistance = ref; node.rolloffFactor = rolloff; node.maxDistance = 4000;
    return { node, on: false, offAt: 0, px: node.positionX, py: node.positionY, pz: node.positionZ };
  }

  _attach(o) { if (!o.on) { o.on = true; o.node.connect(this.world); } }
  _detach(o) { if (o.on) { o.on = false; o.node.disconnect(); } }

  _put(o, x, y, z, t, jump) {
    if (o.px) {
      if (jump) {
        o.px.cancelScheduledValues(t); o.py.cancelScheduledValues(t); o.pz.cancelScheduledValues(t);
        o.px.setValueAtTime(x, t); o.py.setValueAtTime(y, t); o.pz.setValueAtTime(z, t);
      } else {
        o.px.setTargetAtTime(x, t, 0.015); o.py.setTargetAtTime(y, t, 0.015); o.pz.setTargetAtTime(z, t, 0.015);
      }
    } else o.node.setPosition(x, y, z);
  }

  /** The player's own crash. `struct` from crashStruct(); severity 0..1.5. */
  hit(struct, sev, speed, pan, cockpit) {
    this._air(cockpit);
    this.crash.port.postMessage({ k: "hit", struct, sev, speed, inside: !!cockpit, bus: 0, pan, delay: 0, seed: this.seed = (this.seed + 1) & 0xffff, at: this.ctx.currentTime });
  }

  /** A longer tail around the player's own car. */
  ownTail(struct, sev, delay) {
    this.crash.port.postMessage({ k: "tail", struct, sev, speed: 0, bus: 0, pan: 0, delay, seed: this.seed = (this.seed + 1) & 0xffff, at: this.ctx.currentTime });
  }

  /** From inside the car the bodywork takes the edge off the top. */
  _air(cockpit) {
    const hz = cockpit ? 8200 : 0;
    if (hz === this.ownAir) return;
    this.ownAir = hz;
    this.crash.port.postMessage({ k: "air", bus: 0, hz });
  }

  /** Something happening at a place in the world: "hit" (a car crashing there), "collapse" or "tail". */
  at(kind, struct, sev, speed, x, y, z, earX, earY, earZ, delay = 0) {
    const t = this.ctx.currentTime, d = Math.hypot(x - earX, y - earY, z - earZ);
    if (d > 900) return;
    // The same wreck keeps its place; otherwise a silent one; otherwise the one with least left to say
    let w = null;
    for (const o of this.wrecks) if (o.until > t && Math.hypot(x - o.x, z - o.z) < 14) { w = o; break; }
    const same = !!w;
    if (!w) for (const o of this.wrecks) if (!w || o.until < w.until) w = o;
    const bus = 1 + this.wrecks.indexOf(w);
    if (!same) { w.x = x; w.y = y; w.z = z; w.sev = 0; }
    w.sev = Math.max(w.sev, sev);
    w.until = Math.max(same ? w.until : 0, t + 1.2 + 4.2 * clamp(sev, 0, 1.2) + d / SOUND_SPEED);
    this._attach(w);
    this._put(w, w.x, w.y, w.z, t, !same);
    const port = this.crash.port;
    port.postMessage({ k: "air", bus, hz: clamp(21000 / (1 + d / 55), 1300, 18000) });
    port.postMessage({ k: kind, struct, sev, speed, bus, pan: 0, delay: delay + Math.min(0.8, d / SOUND_SPEED), seed: this.seed = (this.seed + 1) & 0xffff, at: t });
  }

  /** Once a frame. */
  emitters(list, x, y, z, people) {
    const t = this.ctx.currentTime, dt = clamp(t - this.lastNow, 0, 0.1);
    if (dt <= 0) return;
    this.lastNow = t;
    this.alloc.update(list, x, y, z, t, dt, people);
    for (let i = 0; i < this.voices.length; i++) {
      const s = this.alloc.slots[i], v = this.voices[i];
      if (s.src) {
        if (s.fresh) {
          s.fresh = false;
          v.kind = s.kind;
          v.node.refDistance = REF_M[s.kind];
          this._attach(v);
          this._put(v, s.x, s.y, s.z, t, true);
          v.level.value = s.level; v.rate.value = s.rate; v.pitch.value = s.pitch; v.cut.value = s.cut;
          this.trackside.port.postMessage({ v: i, kind: s.kind, seed: s.seed });
        } else this._put(v, s.x, s.y, s.z, t, false);
        setNow(v.level, s.level); setNow(v.rate, s.rate); setNow(v.pitch, s.pitch); setNow(v.cut, s.cut);
        v.offAt = t + 1.4;
      } else if (v.kind !== 0) {
        v.kind = 0;
        v.level.value = 0;
        this.trackside.port.postMessage({ v: i, kind: 0, seed: 1 });
        v.offAt = t + 1.4;
      } else if (v.on && t > v.offAt) this._detach(v);
    }
    for (let i = 0; i < this.wrecks.length; i++) if (this.wrecks[i].on && t > this.wrecks[i].until + 1.5) this._detach(this.wrecks[i]);
  }

  /** Voices do not hang on when nobody calls emitters() any more. */
  watch(t) { if (this.lastNow > 0 && t - this.lastNow > 0.5) this.emitters(null, 0, 0, 0, 1); }

  /** Reset, replay jump or leaving the race: everything stops within a few hundredths of a second. */
  clear() {
    const t = this.ctx.currentTime;
    this.crash.port.postMessage({ k: "clear" });
    for (const w of this.wrecks) { w.until = Math.min(w.until, t); w.sev = 0; }
    this.alloc.release(t);
    for (let i = 0; i < this.voices.length; i++) {
      const v = this.voices[i];
      if (v.kind === 0) continue;
      v.kind = 0; v.level.value = 0; v.offAt = t + 1.4;
      this.trackside.port.postMessage({ v: i, kind: 0, seed: 1 });
    }
  }
}

// ------------------------------------------------------------------------------------------- processors

if (typeof registerProcessor === "function" && typeof AudioWorkletProcessor === "function") {
  /**
   * Outputs: 0 stereo (the player's car), 1..3 mono (wrecks elsewhere, one panner each).
   * Messages: {k:"hit"|"collapse"|"tail", struct, sev, speed, bus, pan, delay, seed, at}, {k:"air", bus, hz}, {k:"clear"}.
   * `at` is a context time; the event waits for it.
   */
  class CrashProcessor extends AudioWorkletProcessor {
    constructor() {
      super();
      this.synth = new CrashSynth(sampleRate);
      this.queue = [];
      this.outs = new Array(CRASH_BUSES + 1).fill(null);
      this.port.onmessage = (e) => {
        const m = e.data;
        if (!m) return;
        if (m.k === "clear") { this.queue.length = 0; this.synth.release(); }
        else if (m.k === "air") this.synth.setAir(m.bus, m.hz);
        else if (this.queue.length < 24) this.queue.push(m);
      };
    }
    process(_inputs, outputs) {
      const s = this.synth, q = this.queue;
      for (let i = 0; i < q.length;) {
        const m = q[i];
        if (m.at > currentTime + 0.003) { i++; continue; }
        q.splice(i, 1);
        if (m.k === "hit") s.hit(m.struct, m.sev, m.speed, m.bus, m.pan, m.delay, m.seed, m.inside);
        else if (m.k === "collapse") s.collapse(m.struct, m.sev, m.bus, m.pan, m.delay, m.seed);
        else if (m.k === "tail") s.tail(m.sev, m.bus, m.pan, m.delay, m.struct, m.seed);
      }
      if (s.asleep) return true; // the graph hands out cleared buffers
      this.outs[0] = outputs[0][0]; this.outs[1] = outputs[0][1] || null;
      for (let b = 1; b < CRASH_BUSES; b++) this.outs[b + 1] = outputs[b]?.[0] || null;
      s.render(this.outs, outputs[0][0].length);
      return true;
    }
  }
  registerProcessor("ar01-crash", CrashProcessor);

  /** One mono output per voice. AudioParams level0.., rate0.., pitch0.., cut0..; message {v, kind, seed} changes the job. */
  class TracksideProcessor extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      const list = [];
      for (let v = 0; v < TRACKSIDE_VOICES; v++) {
        list.push({ name: `level${v}`, defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" });
        list.push({ name: `rate${v}`, defaultValue: 0, minValue: 0, maxValue: 4, automationRate: "k-rate" });
        list.push({ name: `pitch${v}`, defaultValue: 1, minValue: 0.5, maxValue: 2, automationRate: "k-rate" });
        list.push({ name: `cut${v}`, defaultValue: 18000, minValue: 200, maxValue: 24000, automationRate: "k-rate" });
      }
      return list;
    }
    constructor() {
      super();
      this.synth = new TracksideSynth(sampleRate);
      this.names = Array.from({ length: TRACKSIDE_VOICES }, (_, v) => [`level${v}`, `rate${v}`, `pitch${v}`, `cut${v}`]);
      this.outs = new Array(TRACKSIDE_VOICES).fill(null);
      this.port.onmessage = (e) => {
        const m = e.data;
        if (!m) return;
        if (m.clear) this.synth.clear();
        else this.synth.setKind(m.v, m.kind, m.seed);
      };
    }
    process(_inputs, outputs, p) {
      const s = this.synth;
      if (s.idle) return true;
      for (let v = 0; v < TRACKSIDE_VOICES; v++) {
        const k = this.names[v];
        s.setVoice(v, p[k[0]][0], p[k[1]][0], p[k[2]][0], p[k[3]][0]);
        this.outs[v] = outputs[v]?.[0] || null;
      }
      s.render(this.outs, outputs[0][0].length);
      return true;
    }
  }
  registerProcessor("ar01-trackside", TracksideProcessor);
}
