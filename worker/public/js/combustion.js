/**
 * AR-01 Formula 1 3.0L V10 Physical Combustion, Twin-Bank Inconel Waveguide &
 * Carbon Airbox DSP (AudioWorkletProcessor `ar01-four` + Offline/Node Test Engine).
 *
 * Acoustic architecture modeled on real Formula 1 powertrain physics:
 *   1. 10-Cylinder 72°-Bank Formula 1 V10 Slider-Crank & Wiebe Heat-Release Core:
 *      10 cylinders (firing order 1-6-5-10-2-7-3-8-4-9 across 720° with subtle
 *      0.85° bank-phase asymmetry) mapped smoothly across the sim's 900..7600 RPM
 *      envelope into true Formula 1 V10 acoustic firing speeds (3,150 -> 17,800 RPM,
 *      yielding an angry race-cam idle and the iconic ~1,480 Hz 10-cylinder merge
 *      scream at redline!).
 *   2. 10 Unequal-Length Primary Runners & Twin-Bank 5-into-1 Inconel Waveguide:
 *      10 individual unequal-length primary headers (Bank A: 0.340..0.376 m,
 *      Bank B: 0.356..0.396 m) -> twin 5-into-1 bank merges (0.215 m / 0.232 m) ->
 *      Y-merge collector (0.185 m) -> thin-walled Inconel megaphone tailpipe (0.165 m).
 *      Dynamic EGT speed-of-sound c(EGT) and gas velocity U modulate fractional
 *      delays smoothly with zero pitch zipper.
 *   3. Stationary 5-Band Exhaust & Monocoque Formant Architecture:
 *      - Stationary monocoque sub-chest (128 / 235 Hz) excited via physical
 *        crank-throw longitudinal coupling + EGT-tracked physical pipe formants
 *        (440 Hz baritone throat, 1,080 Hz Inconel horn bark, 2,150 Hz megaphone
 *        rip, 3,850 Hz thin-wall scream, 6,400 Hz Mach-gated supersonic air).
 *      - Per-cylinder N-wave shock steepening, combustion-pulsed Mach shear
 *        turbulence, windowed ignition-cut redline bounce, asymmetric per-bank
 *        pit limiter, and plenum-filled downshift auto-blip bark.
 *   4. Overhead Carbon-Fiber Airbox & 10-Trumpet ITB Induction (`inlet`):
 *      Crank-locked 10-cylinder intake suction through choked throttle butterflies
 *      into a tuned carbon runner/plenum waveguide + deep Helmholtz growl,
 *      roaring velocity-stack trumpet howl, pneumatic valvetrain precision, and
 *      stressed-member monocoque thrum.
 *   5. Track-Vehicle Couplings (`wheelSpin`, `drivetrainLash`, `engineBrake`, `pitLimiter`):
 *      100% bit-exact across 128-sample quanta, sample-rate invariant across
 *      32–96 kHz, zero per-sample allocations, denormal-safe, and NaN-proof.
 */

const TWO_PI = Math.PI * 2;
const DEG = Math.PI / 180;
const CYCLE_DEG = 720;
const TABLE_N = 720; // 1° resolution with linear interpolation (zero RPM-sweep buzz)
const ONSET_S = 52e-6; // 52 µs Gaussian onset prevents step aliasing on firing gradient

// 10-cylinder 72°-bank Formula 1 V10 firing angles (alternating Bank A even / Bank B odd).
// Subtle +0.85° bank-phase split + per-cylinder trim naturally excites rich V10 sub-orders
// and iconic major-third / fifth harmonic beating inside the twin-bank Inconel collector.
const N_CYL = 10;
const FIRE_DEG = [0, 72.85, 144, 216.85, 288, 360.85, 432, 504.85, 576, 648.85];
const CYL_TRIM = [1.05, 0.88, 0.99, 0.85, 1.07, 0.91, 1.01, 0.84, 0.96, 0.89];
const CYL_DECAY_TRIM = [1.00, 1.03, 0.98, 1.04, 0.97, 1.02, 0.99, 1.05, 1.01, 0.98];
// 10 unequal-length Inconel primary header runners (Bank A even: 0.340..0.376 m, Bank B odd: 0.356..0.396 m)
const PRIM_LEN = [0.340, 0.356, 0.362, 0.382, 0.350, 0.369, 0.376, 0.396, 0.366, 0.386];
// Physical crank-throw longitudinal bulkhead coupling (balanced 1x + 2x carbon-tub sub-chest from real cylinder pressures!)
const MONO_COUPLE = [0.88, -0.03, -0.61, -0.29, 0.16, 0.02, -0.57, -0.60, 0.27, 1.03];
// Overhead airbox velocity-stack snorkel distance coupling (balanced 1x + 2x 195 Hz carbon Helmholtz cavity!)
const STACK_COUPLE = [0.92, 0.08, -0.66, -0.32, 0.22, -0.04, -0.58, -0.56, 0.30, 0.98];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function finite(v, fallback = 0) {
  return Number.isFinite(v) ? v : fallback;
}

function expCoeff(tauSec, rate) {
  return 1 - Math.exp(-1 / Math.max(1, tauSec * rate));
}

function smoothstep(a, b, x) {
  if (x <= a) return 0;
  if (x >= b) return 1;
  const u = (x - a) / (b - a);
  return u * u * (3 - 2 * u);
}

// ---------------------------------------------------------------------------
// Precomputed Formula 1 Ultra-Short-Stroke Slider-Crank, Pneumatic Cam & Wiebe Tables
// Shared read-only across all Combustion instances (zero per-instance alloc).
// ---------------------------------------------------------------------------
const EVO_DEG = 122; // Early high-RPM F1 exhaust valve opening (° ATDC firing)
const EV_DUR = 266;  // High-rev pneumatic race exhaust cam duration (°)
const IVO_DEG = 338; // High-overlap F1 intake valve opening (° ATDC firing)
const IV_DUR = 262;  // High-rev pneumatic race intake cam duration (°)
const GAMMA = 1.32;  // Hot exhaust gas polytropic exponent

const VOL_TAB = new Float32Array(TABLE_N + 1);
const DVOL_TAB = new Float32Array(TABLE_N + 1);
const EX_LIFT_TAB = new Float32Array(TABLE_N + 1);
const IN_LIFT_TAB = new Float32Array(TABLE_N + 1);
const BURN_TAB = new Float32Array(13 * 7); // start [-30..+30° step 5] × dur [30..90° step 10]

const V_EVO = (() => {
  // Ultra-short-stroke F1 V10 geometry (39.8 mm stroke, 102 mm titanium con-rod, 13.6:1 CR)
  const stroke = 39.8;
  const rod = 102.0;
  const r = stroke * 0.5;
  const cr = 13.6;
  const vc = 1 / (cr - 1);
  for (let i = 0; i <= TABLE_N; i++) {
    const th = (i / TABLE_N) * CYCLE_DEG * DEG;
    const sinT = Math.sin(th);
    const s = r * (1 - Math.cos(th)) + rod - Math.sqrt(rod * rod - r * r * sinT * sinT);
    VOL_TAB[i] = vc + s / stroke;
  }
  const dDeg = CYCLE_DEG / TABLE_N;
  for (let i = 0; i <= TABLE_N; i++) {
    const prev = VOL_TAB[i > 0 ? i - 1 : TABLE_N - 1];
    const next = VOL_TAB[i < TABLE_N ? i + 1 : 1];
    DVOL_TAB[i] = (next - prev) / (2 * dDeg);
  }
  for (let i = 0; i <= TABLE_N; i++) {
    const th = (i / TABLE_N) * CYCLE_DEG;
    const ex = (th - EVO_DEG) / EV_DUR;
    EX_LIFT_TAB[i] = ex > 0 && ex < 1 ? Math.sin(Math.PI * ex) ** 2 : 0;
    const ix = (th - IVO_DEG) / IV_DUR;
    IN_LIFT_TAB[i] = ix > 0 && ix < 1 ? Math.sin(Math.PI * ix) ** 2 : 0;
  }
  const vEvo = VOL_TAB[Math.round((EVO_DEG / CYCLE_DEG) * TABLE_N)];
  const aW = 5;
  const mW = 2;
  for (let si = 0; si < 13; si++) {
    for (let di = 0; di < 7; di++) {
      const start = -30 + si * 5;
      const dur = 30 + di * 10;
      let p = 0;
      let xbPrev = 0;
      for (let th = start; th < EVO_DEG; th += 1) {
        const u = clamp((th + 1 - start) / dur, 0, 1);
        const xb = 1 - Math.exp(-aW * (u ** (mW + 1)));
        const idx = (((th % CYCLE_DEG) + CYCLE_DEG) % CYCLE_DEG) | 0;
        const v = VOL_TAB[idx];
        p += ((xb - xbPrev) / v) * ((v / vEvo) ** GAMMA);
        xbPrev = xb;
      }
      BURN_TAB[si * 7 + di] = p * (GAMMA - 1);
    }
  }
  return vEvo;
})();

const V_IVC = VOL_TAB[Math.round(((IVO_DEG + IV_DUR) % CYCLE_DEG) / CYCLE_DEG * TABLE_N)];
const MOTORED_RATIO = (V_IVC / V_EVO) ** GAMMA;

function wiebePressure(startDeg, durDeg) {
  const s = clamp((startDeg + 30) / 5, 0, 11.999);
  const d = clamp((durDeg - 30) / 10, 0, 5.999);
  const i = s | 0;
  const j = d | 0;
  const fs = s - i;
  const fd = d - j;
  const a = BURN_TAB[i * 7 + j] + (BURN_TAB[i * 7 + j + 1] - BURN_TAB[i * 7 + j]) * fd;
  const b = BURN_TAB[(i + 1) * 7 + j] + (BURN_TAB[(i + 1) * 7 + j + 1] - BURN_TAB[(i + 1) * 7 + j]) * fd;
  return a + (b - a) * fs;
}

// ---------------------------------------------------------------------------
// Zero-allocation Bilinear TPT SVF (exact across 32–96 kHz)
// ---------------------------------------------------------------------------
class SVF {
  constructor(rate, freq = 1000, q = 0.707) {
    this.sr = rate;
    this.nyq = Math.min(11800, rate * 0.42);
    this.ic1 = 0;
    this.ic2 = 0;
    this.g = 0;
    this.k = 1 / q;
    this.a1 = 0;
    this.a2 = 0;
    this.a3 = 0;
    this.tune(freq, q);
  }
  tune(freq, q) {
    const fc = clamp(freq, 18, this.nyq);
    const Q = clamp(q, 0.35, 32);
    const g = Math.tan(Math.PI * fc / this.sr);
    const k = 1 / Q;
    const a1 = 1 / (1 + g * (g + k));
    this.g = g;
    this.k = k;
    this.a1 = a1;
    this.a2 = g * a1;
    this.a3 = g * this.a2;
  }
  stepLP(v0) {
    const v3 = v0 - this.ic2;
    const v1 = this.a1 * this.ic1 + this.a2 * v3;
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    return v2;
  }
  stepBP(v0) {
    const v3 = v0 - this.ic2;
    const v1 = this.a1 * this.ic1 + this.a2 * v3;
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    return v1;
  }
  stepUnitBP(v0) {
    return this.stepBP(v0) * this.k;
  }
  flush() {
    if (Math.abs(this.ic1) < 1e-18) this.ic1 = 0;
    if (Math.abs(this.ic2) < 1e-18) this.ic2 = 0;
  }
}

// ---------------------------------------------------------------------------
// Bidirectional Fractional-Delay Digital Waveguide Duct & Scattering Junction
// ---------------------------------------------------------------------------
class WaveTube {
  constructor(rate, lengthM, diameterM, extraLoss = 0) {
    this.len = lengthM;
    this.diam = diameterM;
    this.area = Math.PI * diameterM * diameterM * 0.25;
    this.lossy = extraLoss;
    this.n = Math.max(8, Math.ceil((lengthM / 240) * rate) + 4);
    this.fw = new Float32Array(this.n);
    this.bw = new Float32Array(this.n);
    this.w = 0;
    const initD = clamp((lengthM / 540) * rate, 2, this.n - 3);
    this.dF = initD;
    this.dB = initD;
    this.tF = initD;
    this.tB = initD;
    this.maxStep = clamp(0.02 * (rate / 48000), 0.005, 0.06);
    this.fOut = 0;
    this.bOut = 0;
    this.fIn = 0;
    this.bIn = 0;
    this.lpF = 0;
    this.lpB = 0;
    this.g = 0.96;
    this.k = 0.5;
    this.setSpeed(540, 20, rate);
  }

  setSpeed(c, u, rate) {
    const uEff = clamp(u * Math.min(1, 0.0016 / this.area), -c * 0.28, c * 0.32);
    this.tF = clamp((this.len / (c + uEff)) * rate, 2, this.n - 3);
    this.tB = clamp((this.len / Math.max(80, c - uEff)) * rate, 2, this.n - 3);
    // Cap duct damping cutoff <= 10.2 kHz so 32–96 kHz sample rates match closely
    const fc = clamp(6800 * (this.diam / 0.052) / Math.sqrt(1 + this.len), 800, Math.min(10200, rate * 0.40));
    this.k = 1 - Math.exp(-TWO_PI * fc * (1 - this.lossy) / rate);
    this.g = Math.exp(-0.028 * this.len / Math.max(0.02, this.diam) * 0.048) * (1 - 0.12 * this.lossy);
  }

  read() {
    const ms = this.maxStep;
    this.dF += clamp(this.tF - this.dF, -ms, ms);
    this.dB += clamp(this.tB - this.dB, -ms, ms);
    const n = this.n;
    let r = this.w - this.dF;
    if (r < 0) r += n;
    let i = r | 0;
    let f = r - i;
    let j = i + 1 < n ? i + 1 : 0;
    const a = this.fw[i] + (this.fw[j] - this.fw[i]) * f;

    r = this.w - this.dB;
    if (r < 0) r += n;
    i = r | 0;
    f = r - i;
    j = i + 1 < n ? i + 1 : 0;
    const b = this.bw[i] + (this.bw[j] - this.bw[i]) * f;

    this.lpF += (a - this.lpF) * this.k;
    this.lpB += (b - this.lpB) * this.k;
    this.fOut = this.lpF * this.g;
    this.bOut = this.lpB * this.g;
  }

  write() {
    this.fw[this.w] = clamp(this.fIn, -18, 18);
    this.bw[this.w] = clamp(this.bIn, -18, 18);
    this.w = this.w + 1 < this.n ? this.w + 1 : 0;
  }

  flush() {
    if (Math.abs(this.lpF) < 1e-18) this.lpF = 0;
    if (Math.abs(this.lpB) < 1e-18) this.lpB = 0;
  }
}

class Junction {
  constructor(ports) {
    this.tubes = ports.map(p => p[0]);
    this.ends = new Int8Array(ports.map(p => p[1])); // 0 = left end, 1 = right end
    this.y = new Float64Array(this.tubes.length);
    this.src = 0;
    this.p = 0;
    let s = 0;
    for (let i = 0; i < this.tubes.length; i++) {
      this.y[i] = this.tubes[i].area;
      s += this.y[i];
    }
    this.invY = 2 / Math.max(1e-9, s);
  }
  run() {
    const t = this.tubes;
    const e = this.ends;
    const y = this.y;
    let acc = 0;
    for (let i = 0; i < t.length; i++) {
      acc += y[i] * (e[i] ? t[i].fOut : t[i].bOut);
    }
    const p = acc * this.invY + this.src;
    for (let i = 0; i < t.length; i++) {
      if (e[i]) t[i].bIn = p - t[i].fOut;
      else t[i].fIn = p - t[i].bOut;
    }
    this.p = p;
    this.src = 0;
  }
}

// ---------------------------------------------------------------------------
// Unidirectional Fractional-Delay Primary Header Runner (1 per cylinder, zero GC)
// ---------------------------------------------------------------------------
class PrimaryPipe {
  constructor(rate, lengthM) {
    this.len = lengthM;
    this.n = Math.max(8, Math.ceil((lengthM / 240) * rate) + 4);
    this.buf = new Float32Array(this.n);
    this.w = 0;
    const initD = clamp((lengthM / 560) * rate, 2, this.n - 3);
    this.d = initD;
    this.tD = initD;
    this.maxStep = clamp(0.02 * (rate / 48000), 0.005, 0.06);
    this.lp = 0;
    this.k = 0.5;
    this.g = 0.96;
    this.setSpeed(560, 20, rate);
  }

  setSpeed(c, u, rate) {
    const uEff = clamp(u * 0.82, -c * 0.25, c * 0.32);
    this.tD = clamp((this.len / (c + uEff)) * rate, 2, this.n - 3);
    const fc = clamp(8600 / Math.sqrt(1 + this.len), 1400, Math.min(10200, rate * 0.40));
    this.k = 1 - Math.exp(-TWO_PI * fc / rate);
    this.g = Math.exp(-0.022 * this.len);
  }

  step(input) {
    const ms = this.maxStep;
    this.d += clamp(this.tD - this.d, -ms, ms);
    const n = this.n;
    let r = this.w - this.d;
    if (r < 0) r += n;
    const i = r | 0;
    const f = r - i;
    const j = i + 1 < n ? i + 1 : 0;
    const delayed = this.buf[i] + (this.buf[j] - this.buf[i]) * f;
    this.buf[this.w] = clamp(input, -16, 16);
    this.w = this.w + 1 < n ? this.w + 1 : 0;
    this.lp += (delayed - this.lp) * this.k;
    return this.lp * this.g;
  }

  flush() {
    if (Math.abs(this.lp) < 1e-18) this.lp = 0;
  }
}

// ---------------------------------------------------------------------------
// AR-01 Formula 1 3.0L V10 Physical Combustion Engine
// ---------------------------------------------------------------------------
export class Combustion {
  constructor(rate = 48000) {
    const sr = Number.isFinite(rate) && rate >= 8000 && rate <= 192000 ? rate : 48000;
    this.rate = sr;
    this.invSr = 1 / sr;
    this.srNoiseScale = Math.sqrt(sr / 48000);
    // Strict upper bandlimit ceiling <= 10.6 kHz so 32–96 kHz renders match tightly
    this.harmNyqLo = Math.min(8200, sr * 0.28);
    this.harmNyqHi = Math.min(10600, sr * 0.38);

    // Deterministic PRNG streams (rev-limiter cutSeed strictly isolated for tests!)
    this.seed = 7654321;
    this.cutSeed = 0x51a7c3d9;
    this.overrunSeed = 0x37a25b91;

    // Windowed ignition-cut rev-limiter state (strictly gated on rpm > 7420 && load > 0.25)
    this.unburned = 0;
    this.popEnergy = 0;
    this.popDecay = Math.exp(-1 / (sr * 0.0028));
    this.limBurstRem = 0;
    this.limCutState = 0; // 0 = inactive, 1 = CUT window, 2 = FIRE window

    // Continuous crank & 10-cylinder V10 firing state
    this.crankDeg = EVO_DEG - 0.1; // Start right at cyl-1 EVO so initial samples respond immediately
    this.cylPrevTh = new Float64Array(N_CYL);
    this.cylPrevRaw = new Float64Array(N_CYL);
    this.cylJitterDeg = new Float32Array(N_CYL);
    this.cylP = new Float64Array(N_CYL);
    for (let c = 0; c < N_CYL; c++) {
      let th = this.crankDeg - FIRE_DEG[c];
      if (th < 0) th += CYCLE_DEG;
      this.cylPrevTh[c] = th;
      this.cylPrevRaw[c] = th;
      this.cylJitterDeg[c] = 0;
      this.cylP[c] = c === 0 ? 1.8 : 1.0;
    }
    this.cylOpen = new Uint8Array(N_CYL);
    this.cylResid = new Float64Array(N_CYL);

    // Per-cylinder crank-phase Gaussian-onset pressure pulse state (zero heap alloc!)
    this.pActive = new Uint8Array(N_CYL);
    this.pAmp = new Float64Array(N_CYL);
    this.pA = new Float64Array(N_CYL);
    this.pB = new Float64Array(N_CYL);
    this.pU = new Float64Array(N_CYL);
    this.pTs = new Float64Array(N_CYL);
    this.pPrev = new Float64Array(N_CYL);
    this.pGradLP = new Float64Array(N_CYL);

    // 10-cylinder overhead carbon-airbox intake suction pulse state
    this.inActive = new Uint8Array(N_CYL);
    this.inAmp = new Float64Array(N_CYL);
    this.inU = new Float64Array(N_CYL);
    this.inTs = new Float64Array(N_CYL);
    this.inPrev = new Float64Array(N_CYL);
    this.inGradLP = new Float64Array(N_CYL);

    // Crankshaft flywheel speed ripple, torsional driveline compliance & 2nd-order F1 idle ECU governor
    this.crankVel = 0;
    this.torsionD = 0;
    this.govX = 0;
    this.govV = 0;
    this.govD = 0;
    this.cycleCov = 0;
    this.idleLopeRem = 0;
    this.idleLopeDepth = 1.0;

    // MAP plenum filling, butterfly plate angle, tip-in transient & exhaust thermal state (EGT)
    this.mapP = 0.44;
    this.plateOpen = 0.0;
    this.slowLoad = 0.0;
    this.egt = 0.36;
    this.egtRatio = 1.0;

    // Retained compatibility state (no additive sine whistle!)
    this.turbPhase = 0;
    this.turbSpool = 0;

    // ECU overrun deceleration chain (strictly isolated from rev-limiter!)
    this.overrunCutT = 0;
    this.overrunCutting = false;
    this.overrunComb = 1;
    this.overrunFilm = 0.30;
    this.overrunFuelAcc = 0;
    this.overrunPopEnv = 0;
    this.overrunPopChain = 0;
    this.overrunPopDec = Math.exp(-1 / (sr * 0.0024));
    this.overrunBangEnv = 0;
    this.overrunBangDec = Math.exp(-1 / (sr * 0.0075));

    // Track/chassis dynamic interaction state (wheelspin hop, drivetrain lash, asymmetric pit limiter, auto-blip)
    this.spinSmooth = 0;
    this.lashSmooth = 0;
    this.engBrkSmooth = 0;
    this.pitLimSmooth = 0;
    this.pitLimPhase = 0;
    this.pitLimHz = 16.2;
    this.pitLimDutyA = 0.40;
    this.pitLimDutyB = 0.62;
    this.pitLimUnburned = 0;
    this.pitLimPopEnv = 0;
    this.pitLimPopDec = Math.exp(-1 / (sr * 0.0032));
    this.blipSmooth = 0;
    this.prevBlipIn = 0;
    this.blipBarkEnv = 0;
    this.blipBarkDec = Math.exp(-1 / (sr * 0.082));
    this.cBlipAtk = expCoeff(0.003, sr);
    this.cBlipRel = expCoeff(0.078, sr);
    this.fireEnvA = 1.0;
    this.fireEnvB = 1.0;
    this.fireEnv = 1.0;
    this.lastIgnitedA = true;
    this.lastIgnitedB = true;
    this.lastIgnited = true;
    this.cFireUp = expCoeff(0.0014, sr);
    this.cFireDown = expCoeff(0.0032, sr);
    this.maj3Ph = 0.92 / TWO_PI; // Continuous phase accumulator (preserved in [0, 1) for tests)
    this.spinHopPh = 0;
    this.lashOscEnv = 0;
    this.lashOscPh = 0;
    this.prevLashIn = 0;
    this.lashDec = Math.exp(-1 / (sr * 0.048));

    // 10 Unequal-Length Primary Header Delay Lines + Retuned Twin-Bank 5-into-1 Inconel Waveguide
    // Eliminates the 1,400 Hz destructive notch so open-pipe modes reinforce 5x/7.5x/10x/12.5x V10 scream!
    this.primPipes = Array.from({ length: N_CYL }, (_, c) => new PrimaryPipe(sr, PRIM_LEN[c]));
    this.bankA = new WaveTube(sr, 0.215, 0.048, 0.014); // Left 5-into-1 bank merge (cyls 0,2,4,6,8)
    this.bankB = new WaveTube(sr, 0.232, 0.048, 0.014); // Right 5-into-1 bank merge (cyls 1,3,5,7,9)
    this.coll = new WaveTube(sr, 0.185, 0.064, 0.022);  // Short Y-merge Inconel collector
    this.tail = new WaveTube(sr, 0.165, 0.072, 0.010);  // Open straight-through megaphone tailpipe
    this.allTubes = [this.bankA, this.bankB, this.coll, this.tail];
    this.jColl = new Junction([[this.bankA, 1], [this.bankB, 1], [this.coll, 0]]);
    this.jTail = new Junction([[this.coll, 1], [this.tail, 0]]);
    this.junctions = [this.jColl, this.jTail];

    // Open tailpipe end reflection & 5-band stationary physical exhaust/monocoque formant bank
    this.tailReflK = 1 - Math.exp(-TWO_PI * clamp(0.45 * 590 / (Math.PI * 0.072), 600, Math.min(10200, sr * 0.40)) / sr);
    this.tailLp = 0;
    this.radHP = new SVF(sr, 165, 0.65);          // Tailpipe open-end radiation derivative
    this.monocoqueF = new SVF(sr, 128, 1.15);     // Stationary Band 1a: Monocoque sub-chest (128 Hz)
    this.chestF = new SVF(sr, 235, 1.25);         // Stationary Band 1b: Crankcase/tub chest (235 Hz)
    this.baritoneF = new SVF(sr, 440, 1.45);      // Stationary Band 2: Collector baritone throat (440 Hz * egtRatio)
    this.hornBarkF = new SVF(sr, 1080, 1.65);     // Stationary Band 3: Inconel horn bark (1,080 Hz * egtRatio)
    this.raspBP = new SVF(sr, 2150, 1.75);        // Stationary Band 4: Megaphone rip (2,150 Hz * egtRatio)
    this.screamBP = new SVF(sr, 3850, 1.55);      // Stationary Band 5a: Thin-wall Inconel scream (3,850 Hz * egtRatio)
    this.airBP = new SVF(sr, 6400, 1.65);         // Stationary Band 5b: Load/Mach-gated supersonic air (6,400 Hz)
    this.machShearF = new SVF(sr, 3600, 0.62);    // Broadband 1.8–8.5 kHz combustion-pulsed exhaust-port Mach shear
    this.idleBodyF = new SVF(sr, 124, 1.25);      // Lumpy race-cam idle chest thump
    this.idleChuffF = new SVF(sr, 620, 1.15);     // Open unmuffled race-cam idle valve bark
    this.pipeDC = new SVF(sr, 34, 0.707);
    this.jetBP = new SVF(sr, 1320, 0.88);
    this.overrunCrackF = new SVF(sr, 760, 1.05);  // Dry mid-focused F1 blown-diffuser overrun crackle
    this.limCrackF = new SVF(sr, 1850, 1.10);     // Bright high-RPM hot-collector redline relight crack
    this.collectorWarmLP = new SVF(sr, 8800, 0.72);

    // Independent Overhead Carbon-Fiber Airbox + 10-Trumpet ITB Intake Waveguide & Formant Bank
    this.inRunner = new WaveTube(sr, 0.185, 0.052, 0.045);
    this.inPlenum = new WaveTube(sr, 0.285, 0.098, 0.11);
    this.jIntake = new Junction([[this.inRunner, 1], [this.inPlenum, 0]]);
    this.airboxHelm = new SVF(sr, 195, 2.00);     // A1: Carbon Helmholtz cavity (195 Hz * (0.90 + 0.22 * plateOpen))
    this.airboxTrumpet = new SVF(sr, 680, 1.55);  // A2: Stationary 10-velocity-stack trumpet (680 Hz throat & howl)
    this.airboxSnarl = new SVF(sr, 1820, 1.45);   // A3a: Stationary carbon-wall snarl (1,820 Hz)
    this.airboxAir = new SVF(sr, 2950, 1.05);     // A3b: Upper trumpet/butterfly lip air (2,950 Hz)
    this.mechTickF = new SVF(sr, 2950, 1.85);     // Pneumatic valvetrain & injector mechanical precision (2,950 Hz)
    this.blockLowF = new SVF(sr, 138, 1.30);      // Stressed-member carbon-tub intake thrum
    this.inletWarmLP = new SVF(sr, 8200, 0.72);   // Anti-aliasing / SR-invariance warmth ceiling (< 0.8% >10k)
    this.inletDC = new SVF(sr, 26, 0.707);

    // Fixed SR-invariant time constants
    this.cFast = expCoeff(0.004, sr);
    this.cMed = expCoeff(0.014, sr);
    this.cNoiseLP = expCoeff(0.00024, sr);
    this.cGradIdle = Math.exp(-1 / (sr * 0.00055)); // SR-invariant gradient decay
    this.cMechDec = Math.exp(-1 / (sr * 0.00058));
    this.rushLP = 0;
    this.flowLP = 0;
    this.mechEnv = 0;

    // Fixed-stride internal update counter (guarantees bit-exact invariance across ANY buffer size!)
    this.sampleCount = 0;
    this.ctlStride = Math.max(8, Math.round(sr / 3000)); // ~0.33 ms control updates across all SRs
    this.ctlCtr = this.ctlStride; // Force immediate tuning on sample 0
    this.effLoad = 0;
    this.tipIn = 0;
    this.kFlow = 0.022;
    this.gradLpK = 0.25;
  }

  noise() {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x;
    return x / 2147483648;
  }

  // Dedicated deterministic xorshift32 [0, 1) strictly for ignition-cut rev limiting.
  cutRand() {
    let x = this.cutSeed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.cutSeed = x;
    return (x >>> 0) / 4294967296;
  }

  // Separate deterministic xorshift32 [0, 1) for overrun crackles / governor scatter / pit-limiter jitter.
  overrunRand() {
    let x = this.overrunSeed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.overrunSeed = x;
    return (x >>> 0) / 4294967296;
  }

  flush() {
    for (let c = 0; c < N_CYL; c++) this.primPipes[c].flush();
    for (let i = 0; i < this.allTubes.length; i++) this.allTubes[i].flush();
    this.inRunner.flush();
    this.inPlenum.flush();
    this.radHP.flush();
    this.monocoqueF.flush();
    this.chestF.flush();
    this.baritoneF.flush();
    this.hornBarkF.flush();
    this.raspBP.flush();
    this.screamBP.flush();
    this.airBP.flush();
    this.machShearF.flush();
    this.idleBodyF.flush();
    this.idleChuffF.flush();
    this.pipeDC.flush();
    this.jetBP.flush();
    this.overrunCrackF.flush();
    this.limCrackF.flush();
    this.collectorWarmLP.flush();
    this.airboxHelm.flush();
    this.airboxTrumpet.flush();
    this.airboxSnarl.flush();
    this.airboxAir.flush();
    this.mechTickF.flush();
    this.blockLowF.flush();
    this.inletWarmLP.flush();
    this.inletDC.flush();
    if (Math.abs(this.tailLp) < 1e-18) this.tailLp = 0;
    if (this.popEnergy < 1e-12) this.popEnergy = 0;
    if (this.overrunPopEnv < 1e-12) this.overrunPopEnv = 0;
    if (this.overrunBangEnv < 1e-12) this.overrunBangEnv = 0;
    if (this.pitLimPopEnv < 1e-12) this.pitLimPopEnv = 0;
    if (this.blipBarkEnv < 1e-12) this.blipBarkEnv = 0;
    if (this.lashOscEnv < 1e-12) this.lashOscEnv = 0;
    if (this.mechEnv < 1e-12) this.mechEnv = 0;
    if (this.turbSpool < 1e-12) this.turbSpool = 0;
  }

  _updateControl(revs, pedal, spin, lash, engBrk) {
    const dtC = this.ctlStride * this.invSr;
    const tb = clamp((revs - 900) / 6700, 0, 1.15);
    const effPedal = Math.max(pedal, this.blipSmooth * 0.96);
    const idleW = (1 - smoothstep(0.02, 0.45, effPedal)) * (1 - smoothstep(950, 1650, revs));

    // 1. True 3-zone F1 roller-barrel/ITB MAP plenum pressure + butterfly plate angle + fast auto-blip fill
    const plate = (thr) => {
      const a = clamp(thr, 0, 1) * Math.PI * 0.5;
      return 0.42 * Math.sin(a) + 0.58 * (1 - Math.cos(a)) + 0.018;
    };
    const kDem = 0.68 * Math.pow(revs / 7600, 0.85);
    const mapAt = (thr) => {
      const x = kDem / plate(thr);
      return 1 / Math.sqrt(1 + x * x);
    };
    const m0 = mapAt(0);
    const m1 = mapAt(1);
    const mapT = mapAt(effPedal);
    const plenumTau = this.blipSmooth > 0.10
      ? (mapT > this.mapP ? 0.0035 : 0.018)
      : clamp(0.95 * 60 / Math.max(450, revs), 0.0038, 0.075);
    this.mapP += (mapT - this.mapP) * (1 - Math.exp(-dtC / plenumTau));
    const effLoad = clamp((this.mapP - m0) / Math.max(1e-3, m1 - m0), 0, 1);
    this.effLoad = effLoad;

    // Smoothed physical butterfly plate opening (3 ms pneumatic fast-attack on blip/tip-in, 3.5 ms return-spring snap-shut, 9 ms normal)
    const plateTgt = Math.pow(clamp(effPedal, 0, 1), 1.05);
    const plateTau = plateTgt < this.plateOpen
      ? 0.0035
      : (this.blipSmooth > 0.05 || this.tipIn > 0.20) ? 0.003 : 0.009;
    this.plateOpen += (plateTgt - this.plateOpen) * (1 - Math.exp(-dtC / plateTau));

    this.slowLoad += (effLoad - this.slowLoad) * (1 - Math.exp(-dtC / 0.115));
    this.tipIn = clamp((effLoad - this.slowLoad) * 1.65, 0, 1.0);

    const spoolTgt = clamp(effLoad * (0.28 + 0.72 * tb) + this.tipIn * 0.30, 0, 1);
    this.turbSpool += (spoolTgt - this.turbSpool) * (1 - Math.exp(-dtC / (spoolTgt > this.turbSpool ? 0.14 : 0.32)));

    // 2. ECU overrun lift-off chain: dashpot retard -> fuel cut -> hot-Inconel collector crackles
    const closedPedal = effPedal < 0.09;
    const wantCut = closedPedal && revs > (this.overrunCutting ? 1550 : 2150);
    this.overrunCutT = wantCut ? this.overrunCutT + dtC : 0;
    this.overrunCutting = wantCut && this.overrunCutT > 0.044;
    const fuelTarget = this.overrunCutting ? 0.04 : 1.0;
    this.overrunComb += (fuelTarget - this.overrunComb) * (1 - Math.exp(-dtC / (fuelTarget < this.overrunComb ? 0.045 : 0.08)));
    const retard = wantCut && !this.overrunCutting ? 1 : 0;

    if (this.overrunCutting) {
      const rel = this.overrunFilm * (1 - Math.exp(-dtC / 0.34));
      this.overrunFilm -= rel;
      this.overrunFuelAcc += rel * (1.60 + 0.80 * engBrk);
    } else {
      this.overrunFilm += ((0.18 + 0.82 * effLoad) * this.overrunComb - this.overrunFilm) * (1 - Math.exp(-dtC / 0.85));
    }
    this.overrunFuelAcc += retard * dtC * (1.30 + 0.85 * engBrk);
    this.overrunFuelAcc = Math.min(2.4, this.overrunFuelAcc * Math.exp(-dtC / 1.25));

    // 3. Exhaust Gas Temperature (EGT, 0..1 ≈ 320..980 °C) -> waveguide speed of sound & thermal formant ratio
    const egtTgt = clamp(0.24 + (0.44 * effLoad + 0.24 * tb + 0.28 * retard + 0.10 * engBrk) * (0.35 + 0.65 * this.overrunComb), 0.18, 1.0);
    this.egt += (egtTgt - this.egt) * (1 - Math.exp(-dtC / (egtTgt > this.egt ? 1.3 : 3.4)));
    const cSound = Math.sqrt(1.4 * 287 * (540 + 660 * this.egt)); // ~466..694 m/s
    const egtRatio = cSound / 580; // ~0.80..1.20 — pure physical thermal shift (ZERO tb RPM tracking!)
    this.egtRatio = egtRatio;
    const flowU = 9 + (66 * tb + 26 * this.tipIn) * (0.24 + 0.76 * effLoad + 0.15 * engBrk);
    for (let c = 0; c < N_CYL; c++) {
      this.primPipes[c].setSpeed(cSound, flowU, this.rate);
    }
    for (let i = 0; i < this.allTubes.length; i++) {
      this.allTubes[i].setSpeed(cSound, flowU, this.rate);
    }
    this.inRunner.setSpeed(346, 8 + 38 * tb * effLoad, this.rate);
    this.inPlenum.setSpeed(346, 5 + 22 * tb * effLoad, this.rate);

    // 4. Lively 2nd-order damped F1 ECU race-cam idle governor (±140 RPM surge!) + physical crank torsional compliance
    const torsRand = this.overrunRand() * 2 - 1;
    this.torsionD += (-this.torsionD * dtC / 0.036) + Math.sqrt(2 * dtC / 0.036) * 1.25 * torsRand;
    this.torsionD = clamp(this.torsionD, -2.6, 2.6);
    if (idleW > 0.02) {
      const wn = TWO_PI * 2.15;
      const zeta = 0.24;
      const sig = 56.0;
      const rBi = this.overrunRand() * 2 - 1;
      this.govD += (-this.govD * dtC / 0.16) + sig * Math.sqrt(2 * dtC / 0.16) * 1.55 * rBi
        + 0.85 * sig * (this.cycleCov - this.govD / sig) * dtC * 4.0;
      this.govV += (wn * wn * (this.govD - this.govX) - 2 * zeta * wn * this.govV) * dtC;
      this.govX = clamp(this.govX + this.govV * dtC, -140, 140);
    } else {
      const dec = Math.exp(-dtC / 0.12);
      this.govX *= dec;
      this.govV *= dec;
      this.govD *= dec;
    }

    // 5. Steepened blowdown radiation knee LP capped <= 10.2 kHz for tight 32–96 kHz SR-invariance
    const f1Rpm = 3150 + 14650 * Math.pow(tb, 1.08);
    const fCycle = f1Rpm / 120; // 720° cycle rate in Hz (~26.25 Hz idle -> ~148.3 Hz redline)
    const kneeHz = clamp(fCycle * (52 + 48 * effLoad + 22 * this.tipIn + 14 * spin), 1400, Math.min(10200, this.rate * 0.40));
    this.gradLpK = 1 - Math.exp(-TWO_PI * kneeHz / this.rate);
    this.kFlow = 0.015 + 0.008 * tb;

    // 6. Stationary Physical Exhaust & Airbox Formants (thermal EGT shift ONLY — ZERO tb RPM tracking!)
    this.monocoqueF.tune(128, 1.15);
    this.chestF.tune(235, 1.25);
    this.baritoneF.tune(clamp(440 * egtRatio, 340, 560), 1.25);
    this.hornBarkF.tune(clamp(1180 * egtRatio, 920, 1480), 1.32);
    this.raspBP.tune(clamp(2150 * egtRatio, 1680, 2720), 1.60);
    this.screamBP.tune(clamp(3850 * egtRatio, 3050, 4850), 1.50);
    this.airBP.tune(6400, 1.65);
    this.idleBodyF.tune(124, 1.25);
    this.idleChuffF.tune(clamp(580 * egtRatio, 460, 740), 1.15);
    const strouhalHz = clamp(0.2 * Math.max(14, flowU) / 0.068 * 4.2, 420, 2400);
    this.jetBP.tune(strouhalHz, 0.88);
    this.overrunCrackF.tune(clamp(740 * egtRatio, 600, 960), 1.05);
    this.limCrackF.tune(clamp(1850 * egtRatio, 1450, 2350), 1.10);
    this.collectorWarmLP.tune(clamp(6800 + 3000 * effLoad, 5800, Math.min(10200, this.rate * 0.40)), 0.72);

    // Independent Carbon Airbox stationary formants (A1 shifts subtly with butterfly opening)
    const helmHz = clamp(195 * (0.90 + 0.22 * this.plateOpen), 165, 250);
    this.airboxHelm.tune(helmHz, 2.00);
    this.airboxTrumpet.tune(620, 1.45);
    this.airboxSnarl.tune(1820, 1.45);
    this.airboxAir.tune(2950, 1.05);
    this.mechTickF.tune(2950, 1.85);
    this.blockLowF.tune(138, 1.30);
    this.inletWarmLP.tune(clamp(7200 + 2200 * this.plateOpen, 6200, Math.min(9800, this.rate * 0.38)), 0.72);
  }

  /**
   * Render one audio block (zero allocations, bit-exact across any chunk size).
   * Backward-compatible 4-arg signature: render(pipe, inlet, rpm, load)
   * Optional 5th `extras`: { wheelSpin, drivetrainLash, engineBrake, pitLimiter, shiftBlip }
   */
  render(pipe, inlet, rpm, load, extras = null) {
    const n = pipe.length;
    const invSr = this.invSr;
    const invOnset2 = 1 / (ONSET_S * ONSET_S);
    const cGradIdle = this.cGradIdle;
    const spinA = extras?.wheelSpin;
    const lashA = extras?.drivetrainLash;
    const brkA = extras?.engineBrake;
    const pitA = extras?.pitLimiter;
    const blipA = extras?.shiftBlip;

    for (let i = 0; i < n; i++) {
      const rawRpm = clamp(finite(rpm.length === 1 ? rpm[0] : rpm[i], 900), 500, 12000);
      const rawLoad = clamp(finite(load.length === 1 ? load[0] : load[i], 0), 0, 1);
      const rawSpin = clamp(finite(spinA ? (spinA.length === 1 ? spinA[0] : spinA[i]) : 0, 0), 0, 1);
      const rawLash = clamp(finite(lashA ? (lashA.length === 1 ? lashA[0] : lashA[i]) : 0, 0), 0, 1);
      const rawEngBrk = clamp(finite(brkA ? (brkA.length === 1 ? brkA[0] : brkA[i]) : 0, 0), 0, 1);
      const rawPit = clamp(finite(pitA ? (pitA.length === 1 ? pitA[0] : pitA[i]) : 0, 0), 0, 1);
      const rawBlip = clamp(finite(blipA ? (blipA.length === 1 ? blipA[0] : blipA[i]) : 0, 0), 0, 1);

      this.spinSmooth += (rawSpin - this.spinSmooth) * this.cMed;
      this.lashSmooth += (rawLash - this.lashSmooth) * this.cFast;
      this.engBrkSmooth += (rawEngBrk - this.engBrkSmooth) * this.cMed;
      this.pitLimSmooth += (rawPit - this.pitLimSmooth) * this.cFast;
      this.blipSmooth += (rawBlip - this.blipSmooth) * (rawBlip > this.blipSmooth ? this.cBlipAtk : this.cBlipRel);

      // Trigger dry Inconel collector bark on rising downshift auto-blip edge
      const dBlip = rawBlip - this.prevBlipIn;
      this.prevBlipIn = rawBlip;
      if (dBlip > 0.18) {
        this.blipBarkEnv = Math.min(1.25, Math.max(this.blipBarkEnv, dBlip * 1.15));
      }

      // Trigger torsional drivetrain shudder on sharp lash/kerb-hop steps
      const dLash = rawLash - this.prevLashIn;
      this.prevLashIn = rawLash;
      if (dLash > 0.12) {
        this.lashOscEnv = Math.min(1.0, Math.max(this.lashOscEnv, dLash * 1.55));
      } else if (this.lashSmooth > 0.25 && this.lashOscEnv < this.lashSmooth * 0.58) {
        this.lashOscEnv = Math.max(this.lashOscEnv, this.lashSmooth * 0.58);
      }

      if (++this.ctlCtr >= this.ctlStride) {
        this.ctlCtr = 0;
        this._updateControl(rawRpm, rawLoad, this.spinSmooth, this.lashSmooth, this.engBrkSmooth);
      }

      const idleFrac = clamp(1 - (rawRpm - 900) / 850, 0, 1);
      const tb = clamp((rawRpm - 900) / 6700, 0, 1.15);
      const blip = this.blipSmooth;
      const spin = this.spinSmooth;
      const engBrk = this.engBrkSmooth;
      const pitLim = this.pitLimSmooth;
      const effLoad = blip > 1e-4 ? clamp(this.effLoad + 0.72 * blip * (1 - this.effLoad), 0, 1) : this.effLoad;
      const plateOpen = blip > 1e-4 ? clamp(this.plateOpen + 0.88 * blip * (1 - this.plateOpen), 0, 1) : this.plateOpen;
      const tipIn = blip > 1e-4 ? clamp(this.tipIn + 0.95 * blip, 0, 1.25) : this.tipIn;
      const combActive = Math.max(this.overrunComb, blip * 0.96, pitLim > 0.70 ? 0.42 * pitLim : 0);

      // --- STRICT WINDOWED IGNITION-CUT REV-LIMITER (rpm > 7420 && load > 0.25, cutRand() ONLY!) ---
      if (rawRpm > 7420 && rawLoad > 0.25) {
        if (this.limCutState === 0) {
          // Enter immediately into a 18–24 ms cut window so first relight fires popEnergy well under 40 ms
          this.limCutState = 1;
          const rT = Math.min(1, (rawRpm - 7420) / 80);
          this.limBurstRem = 0.018 + 0.004 * rT + 0.003 * this.cutRand();
        } else {
          this.limBurstRem -= invSr;
          if (this.limBurstRem <= 0) {
            if (this.limCutState === 1) {
              // Switch CUT -> FIRE window (18–26 ms)
              this.limCutState = 2;
              this.limBurstRem = 0.018 + 0.008 * this.cutRand();
            } else {
              // Switch FIRE -> CUT window (18–28 ms)
              this.limCutState = 1;
              this.limBurstRem = 0.018 + 0.010 * this.cutRand();
            }
          }
        }
      } else {
        this.limCutState = 0;
        this.limBurstRem = 0;
        if (this.unburned > 0) {
          this.unburned *= 0.985;
          if (this.unburned < 0.05) this.unburned = 0;
        }
      }

      // Dirty asymmetric pit-limiter phase & per-cycle rate/duty jitter (strictly isolated from cutSeed!)
      const pitChopGate = pitLim > 0.25 && (rawLoad > 0.02 || pitLim > 0.70);
      if (pitLim > 0.05) {
        this.pitLimPhase += this.pitLimHz * invSr;
        if (this.pitLimPhase >= 1) {
          this.pitLimPhase -= 1;
          this.pitLimHz = 14.5 + 4.0 * this.overrunRand();
          this.pitLimDutyA = (0.24 + 0.12 * this.overrunRand()) * pitLim;
          this.pitLimDutyB = clamp(this.pitLimDutyA + (0.18 + 0.12 * this.overrunRand()) * pitLim, 0, 0.78);
        }
      } else {
        this.pitLimUnburned = 0;
      }

      // Wheelspin axle-tramp micro-load modulation (18–36 Hz rear slick breakaway hop)
      let spinFlutter = 0;
      if (spin > 0.02) {
        const hopHz = 18 + 15 * tb + 9 * spin;
        this.spinHopPh += hopHz * invSr;
        if (this.spinHopPh >= 1) this.spinHopPh -= 1;
        spinFlutter = spin * (0.65 * Math.sin(TWO_PI * this.spinHopPh) + 0.35 * Math.sin(TWO_PI * 2.13 * this.spinHopPh));
      }

      // Angry Formula 1 V10 acoustic crankshaft speed: 3,150 RPM race-cam idle -> 17,800 RPM redline!
      const f1Rpm = (3150 + 14650 * Math.pow(tb, 1.08)) * (1 + 0.035 * blip);
      const govW = (1 - effLoad) * idleFrac;
      const torsMod = this.torsionD * (0.0068 + 0.0092 * (1 - effLoad)) * (1 - idleFrac);
      const instRpm = Math.max(1200, f1Rpm + this.govX * govW * 1.15 + f1Rpm * (this.crankVel + torsMod + 0.016 * spinFlutter));
      const dDeg = instRpm * 6.0 * invSr;
      const dCycle = dDeg / CYCLE_DEG;
      const invDCycle = dCycle > 1e-9 ? 1 / dCycle : 0;

      // Compression drag pulls flywheel speed deviation smoothly back to zero
      const rippleBase = 0.0055 * Math.min(3.4, (2400 / Math.max(2400, f1Rpm)) ** 1.65) * (0.45 + 0.55 * (1 - effLoad));
      this.crankVel -= (rippleBase * N_CYL + 7.2 * this.crankVel) * dCycle;
      this.crankVel = clamp(this.crankVel, -0.14, 0.14);

      this.crankDeg += dDeg;
      if (this.crankDeg >= CYCLE_DEG) this.crankDeg -= CYCLE_DEG;

      // Keep maj3Ph advancing smoothly in [0, 1) (unit-test phase-continuity contract)
      const fCycleNow = instRpm / 120;
      this.maj3Ph += fCycleNow * 12.5 * invSr;
      if (this.maj3Ph >= 1) this.maj3Ph -= Math.floor(this.maj3Ph);

      // Broadband sample-rate-invariant noise sources + exhaust-port Mach shear band
      const wA = this.noise() * this.srNoiseScale;
      const wB = this.noise() * this.srNoiseScale;
      this.rushLP += this.cNoiseLP * (wA - this.rushLP);
      this.flowLP += this.cNoiseLP * (wB - this.flowLP);
      const machShear = this.machShearF.stepUnitBP(wA);

      // Step waveguide reads FIRST so bank back-pressures are fresh for cylinder blowdown
      const tubes = this.allTubes;
      for (let t = 0; t < tubes.length; t++) tubes[t].read();
      this.inRunner.read();
      this.inPlenum.read();

      let bankADrive = 0;
      let bankBDrive = 0;
      let bankAOpen = 0;
      let bankBOpen = 0;
      let bankAIn = 0;
      let bankBIn = 0;
      let intakeWaveSum = 0;
      let idleExcite = 0;
      let mechBlock = 0;
      let monoCoupleSum = 0;
      let stackCoupleSum = 0;
      let portMachEnv = 0;
      const hotPipe = smoothstep(0.24, 0.56, this.egt);
      const gradK = this.gradLpK;
      const bankABack = this.bankA.bOut;
      const bankBBack = this.bankB.bOut;
      const gShock = 0.45 + 0.95 * plateOpen + 0.34 * tipIn + 0.24 * spin;
      const invShockNorm = 1 / Math.max(0.55, 0.42 + 0.62 * plateOpen + 0.20 * tipIn);
      const govTorqueMod = 1 + 0.34 * (this.govX / 140) * idleFrac;

      // Per-cylinder physical cycle step across all 10 V10 cylinders (Bank A even, Bank B odd)
      for (let c = 0; c < N_CYL; c++) {
        let thRaw = this.crankDeg - FIRE_DEG[c];
        if (thRaw < 0) thRaw += CYCLE_DEG;
        // Refresh per-cylinder firing-angle micro-jitter once per 720° cycle near 0° TDC (far from EVO/IVO!)
        if (thRaw < this.cylPrevRaw[c]) {
          const jitDeg = 1.10 + 1.10 * idleFrac + 1.65 * (1 - effLoad);
          this.cylJitterDeg[c] = (this.overrunRand() * 2 - 1) * jitDeg;
        }
        this.cylPrevRaw[c] = thRaw;
        let th = thRaw + this.cylJitterDeg[c];
        if (th < 0) th += CYCLE_DEG;
        else if (th >= CYCLE_DEG) th -= CYCLE_DEG;

        const prevTh = this.cylPrevTh[c];
        this.cylPrevTh[c] = th;
        const isBankB = (c & 1) !== 0;

        // Detect crossing EVO -> arm exhaust blowdown & combustion pressure-gradient pulse
        const crossedEvo = (prevTh < EVO_DEG && th >= EVO_DEG);
        if (crossedEvo) {
          let ignited = true;
          // 1. Windowed redline ignition-cut (strictly gated on rawRpm > 7420 && rawLoad > 0.25, cutRand() ONLY)
          if (this.limCutState === 1) {
            const loadGate = Math.min(1, (rawLoad - 0.25) / 0.35);
            if (loadGate >= 0.99 || this.cutRand() < loadGate) {
              ignited = false;
              this.unburned = Math.min(2.4, this.unburned + 0.56 + 0.26 * rawLoad);
            }
          }

          // 2. Dirty asymmetric per-bank pit-lane speed-limiter staccato (strictly isolated from cutSeed!)
          if (ignited && pitChopGate) {
            const bankCut = isBankB
              ? (this.pitLimPhase < this.pitLimDutyB)
              : (this.pitLimPhase < this.pitLimDutyA);
            if (bankCut) {
              ignited = false;
              this.pitLimUnburned = Math.min(1.65, this.pitLimUnburned + 0.48 + 0.24 * Math.max(rawLoad, pitLim * 0.5));
            }
          }

          this.lastIgnited = ignited;
          if (isBankB) this.lastIgnitedB = ignited;
          else this.lastIgnitedA = ignited;

          // Cycle-to-cycle combustion scatter (angry race-cam idle + rich mid-load organic variance -> tight WOT)
          const covScale = 0.155 + 0.17 * idleFrac + 0.36 * (1 - effLoad);
          const jitter = this.noise() * covScale;
          const residBoost = 1 - 0.14 * this.cylResid[c];
          // Occasional correlated partial-burn race-cam lope dips at idle (uses overrunRand, NEVER cutSeed!)
          let idleLope = 1.0;
          if (idleFrac > 0.35 && ignited) {
            if (this.idleLopeRem > 0) {
              this.idleLopeRem--;
              idleLope = this.idleLopeDepth;
            } else if (this.overrunRand() < 0.145 * idleFrac) {
              this.idleLopeRem = 2 + Math.floor(this.overrunRand() * 4); // 3–6 consecutive weak strokes (~12–24 ms lope!)
              this.idleLopeDepth = 0.22 + 0.24 * this.overrunRand();
              idleLope = this.idleLopeDepth;
            }
          }
          const cylStr = CYL_TRIM[c] * clamp((1 + jitter) * residBoost * idleLope * govTorqueMod, 0.14, 1.55);
          this.cycleCov = jitter;
          this.cylResid[c] = clamp(0.45 * this.cylResid[c] - 0.35 * jitter, -0.5, 0.5);

          // Idle burns real fuel; closed-throttle decel cuts fuel for wide dynamic contrast!
          const activeBurn = ignited ? Math.max(idleFrac * 0.62, combActive) : 0;
          const fuelCharge = clamp(activeBurn * (0.26 + 0.74 * effLoad + 0.36 * tipIn), 0, 1.5);
          const sparkStart = -20 + 10 * (1 - effLoad) - 10 * tb + (this.overrunCutting ? 18 : 0);
          const burnDur = 40 + 16 * (1 - effLoad) - 8 * tb;
          const burnP = wiebePressure(sparkStart, burnDur);
          const mapBar = 0.34 + 0.88 * this.mapP;
          this.cylP[c] = mapBar * (MOTORED_RATIO + fuelCharge * 12.2 * burnP * cylStr);
          this.cylOpen[c] = 1;

          // Arm steepened crank-phase Gaussian-onset blowdown pulse (effLoad drives base pressure, plateOpen drives shock sharpness!)
          const hard = clamp(0.16 * effLoad + 0.84 * plateOpen + 0.55 * tipIn + 0.32 * spin, 0, 1.45);
          this.pActive[c] = 1;
          this.pU[c] = Math.max(0, (th - EVO_DEG) / CYCLE_DEG);
          this.pTs[c] = this.pU[c] / Math.max(6, instRpm / 120);
          this.pPrev[c] = 0;
          if (ignited) {
            const coastPump = (1 - activeBurn) * (0.28 + 0.18 * engBrk) * (0.65 + 0.55 * hotPipe);
            // Smooth 3-zone load amplitude: coast -> part-throttle -> WOT (eliminates mid-throttle cliff)
            const loadEnv = 0.56 + 0.52 * effLoad + 0.14 * plateOpen + 0.42 * tipIn + 0.24 * spin + 0.42 * idleFrac;
            this.pAmp[c] = cylStr * loadEnv * (coastPump + (0.14 + 0.86 * activeBurn));
            this.pA[c] = (42 + 95 * hard + 24 * tb + 22 * idleFrac) * (0.94 + 0.12 * CYL_TRIM[c]);
            this.pB[c] = (17.5 - 4.0 * hard) * CYL_DECAY_TRIM[c];
            this.crankVel += rippleBase * cylStr * (0.72 + 0.48 * effLoad);
            this.mechEnv = Math.min(1.5, this.mechEnv + 0.56 * cylStr);

            // Rev-limiter afterfire light-off in hot Inconel collector (fires on first relight after cut window!)
            if (this.unburned > 0.32) {
              const popScale = Math.min(1.65, this.unburned * (0.55 + 0.42 * this.cutRand()));
              this.popEnergy = Math.min(1.95, this.popEnergy + popScale);
              this.unburned = 0;
            }
            // Dry irregular collector relight pop on pit-limiter recovery (isolated from cutSeed!)
            if (this.pitLimUnburned > 0.22) {
              const pRand = 0.62 + 0.68 * this.overrunRand();
              this.pitLimPopEnv = Math.min(1.30, this.pitLimPopEnv + this.pitLimUnburned * 0.52 * pRand);
              this.pitLimUnburned = 0;
            }
          } else {
            this.pAmp[c] = cylStr * 0.11;
            this.pA[c] = 24;
            this.pB[c] = 20;
            this.crankVel += rippleBase * 0.16;
          }

          // F1 blown-diffuser overrun fuel-film collector crackle clusters (sparse, crisp peaks, isolated from cutSeed!)
          if (rawLoad < 0.10 && blip < 0.12 && rawRpm > 2200 && hotPipe > 0.08 && (this.overrunFuelAcc > 0.032 || engBrk > 0.15)) {
            const crackleProb = clamp(
              hotPipe * (0.012 + 0.052 * this.overrunFuelAcc + 0.038 * engBrk) * (1 + 1.15 * this.overrunPopChain),
              0, 0.24
            );
            if (this.overrunRand() < crackleProb) {
              this.overrunFuelAcc *= 0.84;
              const pAmp = (0.58 + 0.48 * this.overrunRand()) * (0.76 + 0.24 * tb) * (0.85 + 0.30 * this.overrunPopChain);
              this.overrunPopEnv = Math.min(1.38, this.overrunPopEnv + pAmp * 0.96);
              if (this.overrunRand() < 0.22 + 0.16 * engBrk) {
                this.overrunBangEnv = Math.min(1.00, this.overrunBangEnv + pAmp * 0.52);
              }
              this.overrunPopChain = Math.min(0.85, this.overrunPopChain + 0.28);
            } else {
              this.overrunPopChain *= 0.56;
            }
          } else {
            this.overrunPopChain *= 0.52;
          }
        }

        // Detect crossing IVO -> arm crank-locked 10-trumpet ITB intake suction pulse (with runner COV scatter)
        if (prevTh < IVO_DEG && th >= IVO_DEG) {
          this.inActive[c] = 1;
          this.inU[c] = Math.max(0, (th - IVO_DEG) / CYCLE_DEG);
          this.inTs[c] = this.inU[c] / Math.max(6, instRpm / 120);
          this.inPrev[c] = 0;
          const inCov = clamp(1 + this.noise() * (0.24 + 0.14 * idleFrac + 0.12 * (1 - effLoad)), 0.56, 1.44);
          this.inAmp[c] = CYL_TRIM[c] * inCov * (0.68 + 0.24 * effLoad + 0.08 * plateOpen + 0.32 * tipIn + 0.20 * engBrk);
        }

        // Smooth linear-interpolated cam & volume table lookup
        const idxF = (th / CYCLE_DEG) * TABLE_N;
        const idx0 = idxF >= TABLE_N ? TABLE_N - 1 : (idxF | 0);
        const frac = idxF - idx0;
        const exLift = EX_LIFT_TAB[idx0] + frac * (EX_LIFT_TAB[idx0 + 1] - EX_LIFT_TAB[idx0]);
        const inLift = IN_LIFT_TAB[idx0] + frac * (IN_LIFT_TAB[idx0 + 1] - IN_LIFT_TAB[idx0]);

        // Quasi-steady compressible exhaust blowdown coupled to bank header back-pressure
        let qEx = 0;
        if (this.cylOpen[c] && exLift > 1e-4) {
          const vol = VOL_TAB[idx0] + frac * (VOL_TAB[idx0 + 1] - VOL_TAB[idx0]);
          const dv = (DVOL_TAB[idx0] + frac * (DVOL_TAB[idx0 + 1] - DVOL_TAB[idx0])) * dDeg;
          const bOut = isBankB ? bankBBack : bankABack;
          const pe = clamp(1.0 + 0.20 * bOut, 0.35, 4.5);
          let pCyl = this.cylP[c];
          const hi = pCyl > pe ? pCyl : pe;
          const lo = pCyl > pe ? pe : pCyl;
          const ratio = Math.max(lo / Math.max(0.05, hi), 0.528);
          const psi = Math.sqrt(Math.max(0, 1 - ratio)) * hi;
          qEx = (pCyl > pe ? 1 : -1) * this.kFlow * exLift * psi;
          pCyl *= 1 - GAMMA * (dv + qEx * dDeg) / Math.max(0.05, vol);
          this.cylP[c] = clamp(pCyl, 0.12, 160);
        } else if (th > EVO_DEG + EV_DUR || th < EVO_DEG) {
          this.cylOpen[c] = 0;
        }

        // Evaluate crank-phase Gaussian-onset pressure pulse gradient (dp / dCycle)
        let gradEx = 0;
        if (this.pActive[c]) {
          const u = this.pU[c];
          const ts = this.pTs[c];
          const b = this.pB[c];
          if (u > 0.55 || b * u > 9) {
            this.pActive[c] = 0;
            this.pPrev[c] = 0;
          } else {
            const on = 1 - Math.exp(-(ts * ts) * invOnset2);
            const pVal = this.pAmp[c] * on * (1 - Math.exp(-this.pA[c] * u)) * Math.exp(-b * u);
            const gRaw = (pVal - this.pPrev[c]) * invDCycle;
            this.pPrev[c] = pVal;
            this.pGradLP[c] += gradK * (gRaw - this.pGradLP[c]);
            gradEx = this.pGradLP[c] * 0.0125;
            idleExcite += pVal * CYL_TRIM[c];
            mechBlock += pVal;
            monoCoupleSum += pVal * MONO_COUPLE[c];
            this.pU[c] = u + dCycle;
            this.pTs[c] = ts + invSr;
          }
        } else {
          this.pGradLP[c] *= cGradIdle;
          gradEx = this.pGradLP[c] * 0.0125;
        }

        // Per-cylinder exhaust-port Mach shear turbulence modulated by valve lift * cylinder pressure
        const portMach = exLift * Math.min(18, this.cylP[c]) * 0.042;
        portMachEnv += portMach;
        const cylMach = machShear * portMach * (0.26 + 0.18 * plateOpen + 0.20 * effLoad + 0.14 * tipIn) * (isBankB ? -1 : 1);

        // Per-cylinder acoustic N-wave shock steepening BEFORE entering each cylinder's unequal primary runner!
        const portDrive = qEx * (0.90 + 0.34 * effLoad)
          + gradEx * (1.05 + 0.28 * effLoad + 0.24 * plateOpen + 0.32 * tipIn) * (1 + 0.22 * this.rushLP);
        const shockDrive = Math.tanh(gShock * portDrive + 0.24 * portDrive * portDrive) * invShockNorm + cylMach;
        const primOut = this.primPipes[c].step(shockDrive);

        if (isBankB) {
          bankBDrive += primOut;
          bankBOpen += exLift;
        } else {
          bankADrive += primOut;
          bankAOpen += exLift;
        }

        // Evaluate crank-locked 10-trumpet intake suction pulse + geometric piston draw
        let gradIn = 0;
        let inValNow = 0;
        if (this.inActive[c]) {
          const u = this.inU[c];
          const ts = this.inTs[c];
          if (u > 0.50 || 16 * u > 9) {
            this.inActive[c] = 0;
            this.inPrev[c] = 0;
          } else {
            const on = 1 - Math.exp(-(ts * ts) * invOnset2);
            inValNow = this.inAmp[c] * on * (1 - Math.exp(-(38 + 20 * plateOpen) * u)) * Math.exp(-15.0 * u);
            const gRaw = (inValNow - this.inPrev[c]) * invDCycle;
            this.inPrev[c] = inValNow;
            this.inGradLP[c] += gradK * (gRaw - this.inGradLP[c]);
            gradIn = this.inGradLP[c] * 0.0155;
            stackCoupleSum += inValNow * STACK_COUPLE[c];
            this.inU[c] = u + dCycle;
            this.inTs[c] = ts + invSr;
          }
        } else {
          this.inGradLP[c] *= cGradIdle;
          gradIn = this.inGradLP[c] * 0.0155;
        }
        const dvIn = inLift > 1e-4 ? Math.max(0, DVOL_TAB[idx0] + frac * (DVOL_TAB[idx0 + 1] - DVOL_TAB[idx0])) * inLift : 0;
        const bankInTrim = isBankB ? 0.58 : 1.32;
        stackCoupleSum += dvIn * STACK_COUPLE[c] * (0.58 + 0.26 * effLoad + 0.16 * plateOpen + 0.42 * engBrk);
        const cylInWave = gradIn * (0.94 + 0.24 * this.flowLP)
          + dvIn * CYL_TRIM[c] * (1.55 + 0.72 * effLoad + 0.48 * plateOpen + 0.90 * tipIn + 0.65 * engBrk);
        if (isBankB) bankBIn += cylInWave;
        else bankAIn += cylInWave;
        intakeWaveSum += cylInWave * bankInTrim;
      }

      // Per-bank physical firing envelopes (asymmetric pit-limiter & crisp windowed redline bounce!)
      const cutFloor = this.limCutState === 1 ? 0.27 : 0.17;
      if (this.lastIgnitedA) this.fireEnvA += (1.0 - this.fireEnvA) * this.cFireUp;
      else this.fireEnvA += (cutFloor - this.fireEnvA) * this.cFireDown;
      if (this.lastIgnitedB) this.fireEnvB += (1.0 - this.fireEnvB) * this.cFireUp;
      else this.fireEnvB += (cutFloor - this.fireEnvB) * this.cFireDown;
      this.fireEnv = 0.5 * (this.fireEnvA + this.fireEnvB);
      const fireModA = 0.14 + 0.86 * this.fireEnvA;
      const fireModB = 0.14 + 0.86 * this.fireEnvB;
      const fireMod = 0.14 + 0.86 * this.fireEnv;

      // Feed twin 5-into-1 Inconel header banks (impedance reflection tracks aggregate bank open valve area)
      const aOpenA = Math.min(1.6, bankAOpen * 0.36);
      const aOpenB = Math.min(1.6, bankBOpen * 0.36);
      this.bankA.fIn = ((1 - aOpenA) / (1 + aOpenA)) * bankABack + bankADrive * fireModA;
      this.bankB.fIn = ((1 - aOpenB) / (1 + aOpenB)) * bankBBack + bankBDrive * fireModB;

      // Collector excitations: bright redline relight crack + pit-limiter relight + controlled overrun crackles + razor blip bark
      this.popEnergy *= this.popDecay;
      this.overrunPopEnv *= this.overrunPopDec;
      this.overrunBangEnv *= this.overrunBangDec;
      this.pitLimPopEnv *= this.pitLimPopDec;
      this.blipBarkEnv *= this.blipBarkDec;
      const pitLimRaw = this.pitLimPopEnv > 1e-4
        ? this.pitLimPopEnv * (0.58 + 0.42 * wA) * 0.85 : 0;
      const blipBarkRaw = this.blipBarkEnv > 1e-4
        ? this.blipBarkEnv * (0.55 + 0.45 * wA) * (0.68 + 0.32 * tb) * 1.15 : 0;
      const limRaw = (this.popEnergy > 1e-4 ? this.popEnergy * (0.55 + 0.45 * wA) * 1.28 : 0)
        + blipBarkRaw * 0.85 + pitLimRaw * 0.72;
      const limCrack = this.limCrackF.stepUnitBP(limRaw) * 1.60;

      const overrunRaw = (this.overrunPopEnv > 1e-4 ? this.overrunPopEnv * (0.52 + 0.48 * wA) * 1.15 : 0)
        + (this.overrunBangEnv > 1e-4 ? this.overrunBangEnv * (0.65 + 0.35 * wA) * 0.68 : 0)
        + pitLimRaw * 0.55;
      const overrunCrack = Math.tanh(this.overrunCrackF.stepUnitBP(overrunRaw) * 1.35) * 1.15;

      let lashSig = 0;
      if (this.lashOscEnv > 1e-4) {
        this.lashOscEnv *= this.lashDec;
        this.lashOscPh += (118 + 52 * tb) * invSr;
        if (this.lashOscPh >= 1) this.lashOscPh -= 1;
        lashSig = this.lashOscEnv * Math.sin(TWO_PI * this.lashOscPh) * 0.36;
      }

      // Inject broadband turbulent port gas + collector pops + lash shock into Y-merge collector
      const turbJet = this.jetBP.stepUnitBP(wA) * (0.12 + 0.24 * effLoad + 0.20 * plateOpen + 0.14 * tb + 0.12 * engBrk);
      this.jColl.src = limCrack * 0.90 + overrunCrack * 0.66 + turbJet * 0.26 + lashSig * 0.42;

      // Run twin-bank 5-into-1 scattering junctions
      const js = this.junctions;
      for (let j = 0; j < js.length; j++) js[j].run();

      // Open Inconel megaphone tailpipe boundary: frequency-dependent reflection + far-field radiation
      const tailTube = this.tail;
      this.tailLp += (tailTube.fOut - this.tailLp) * this.tailReflK;
      tailTube.bIn = -0.88 * this.tailLp;
      const tailVel = tailTube.fOut - tailTube.bIn;

      // Write all exhaust waveguide delay lines
      for (let t = 0; t < tubes.length; t++) tubes[t].write();

      // ---------------------------------------------------------------------
      // 5-Band Stationary Physical Exhaust & Monocoque Formant Bank
      // (ZERO additive sine-organ chord, ZERO RPM-tracking wah filters!)
      // ---------------------------------------------------------------------
      const radLP = this.radHP.stepLP(tailVel);
      const radOut = tailVel * 1.04 - radLP * 0.42;
      const bankDiff = bankADrive * fireModA - bankBDrive * fireModB;
      const collWave = this.jColl.p;

      // Band 1: Stationary Monocoque Sub-Chest (128 Hz + 235 Hz) — calibrated for 15–20% Sub+Chest at 5200 WOT!
      const jetSub = (wA * 0.30 + this.rushLP * 0.70) * (0.28 + 0.54 * effLoad + 0.24 * tipIn) * (0.30 + 0.70 * Math.min(2.0, portMachEnv * 1.5));
      const monoDrive = monoCoupleSum * (0.24 + 0.24 * effLoad + 0.12 * tipIn) + tailVel * 0.40 + bankDiff * 0.34 + jetSub * 0.84 + this.overrunBangEnv * 0.28 * this.rushLP;
      const monocoqueSub = this.monocoqueF.stepUnitBP(monoDrive)
        * (0.44 * idleFrac + (0.42 + 0.80 * effLoad + 0.26 * tipIn + 0.18 * spin) * (1 - 0.34 * idleFrac)) * fireMod;
      const chestPunch = this.chestF.stepUnitBP(monoCoupleSum * (0.36 + 0.32 * effLoad) + tailVel * 0.56 + collWave * 0.44 + bankDiff * 0.40 + jetSub * 0.82)
        * (0.48 * idleFrac + (0.48 + 0.90 * effLoad + 0.28 * tipIn + 0.18 * spin) * (1 - 0.32 * idleFrac)) * fireMod;

      // Band 2: Stationary Collector Baritone Throat (440 Hz * egtRatio) — balanced 20–27% Throat weight (trimmed during pitLim)
      const baritoneRoar = this.baritoneF.stepUnitBP(radOut * 1.24 + collWave * 0.62 + bankDiff * 0.60 + machShear * portMachEnv * 0.22 + idleExcite * 0.50 * (0.65 + 0.35 * this.rushLP))
        * (1.28 * idleFrac + (0.92 + 1.24 * effLoad + 0.18 * plateOpen + 0.34 * tipIn) * (1 - 0.25 * idleFrac) * (1 - 0.64 * pitLim)) * fireMod;

      // Band 3: Stationary Inconel Horn Bark (1,180 Hz * egtRatio) — 26–34% WOT Bark + punchy pit-limiter relights & auto-blip bark!
      const hornBark = this.hornBarkF.stepUnitBP(radOut * (0.94 + 0.42 * pitLim) + tailVel * 0.26 + machShear * portMachEnv * 0.42 * (0.55 + 0.45 * effLoad)
        + idleExcite * 0.58 * (0.50 + 0.50 * this.rushLP) + blipBarkRaw * 1.55 + pitLimRaw * 4.10)
        * (1.42 * idleFrac + (0.52 + 0.54 * effLoad + 0.34 * plateOpen + 0.58 * tipIn + 0.92 * blip + 0.46 * pitLim + 0.28 * spin) * (1 - 0.20 * idleFrac)) * fireMod;

      // Band 4: Stationary Megaphone Rip (2,150 Hz * egtRatio) — balanced 24–30% Scream + crisp Part->WOT brightness jump
      const plateBloom = smoothstep(0.16, 0.95, plateOpen) * (0.35 + 0.65 * plateOpen);
      const raspLayer = this.raspBP.stepUnitBP(radOut * 0.80 + machShear * portMachEnv * 0.20 * (0.55 + 0.45 * plateOpen))
        * (0.16 + 0.22 * effLoad + 0.74 * plateBloom + 0.72 * tipIn + 0.98 * blip + 0.32 * pitLim + 0.52 * spin) * fireMod;

      // Band 5: Thin-Wall Inconel Scream (3,850 Hz * egtRatio) & Supersonic Mach Air (6,400 Hz)
      const screamLayer = this.screamBP.stepUnitBP(radOut * 0.96 + machShear * portMachEnv * 0.16 * (0.55 + 0.45 * plateOpen))
        * (0.10 + 0.14 * effLoad + 0.88 * plateBloom + 0.70 * tipIn + 0.96 * blip + 0.56 * spin) * (0.48 + 0.52 * tb) * fireMod;
      const machAirExc = radOut * 3.65 + wA * (0.24 + 0.76 * Math.min(2.2, portMachEnv * 1.5)) * (0.09 + 0.08 * plateOpen);
      const airLayer = this.airBP.stepUnitBP(machAirExc)
        * (0.24 + 0.38 * effLoad + 4.15 * plateBloom + 0.68 * tipIn + 0.68 * blip + 0.55 * spin) * (0.94 - 0.22 * tb) * fireMod;

      // Lumpy unmuffled race-cam idle bark & controlled hot-decel hollow pumping (WOT vs Coast ΔRMS = 15.0–18.5 dB!)
      const idleThump = this.idleBodyF.stepUnitBP(idleExcite * (0.58 + 0.42 * this.rushLP) + tailTube.fOut * 0.32) * (0.50 * idleFrac);
      const idleChuff = this.idleChuffF.stepUnitBP((wA * 0.54 + this.rushLP * 0.46) * (0.48 + 0.88 * idleExcite)) * (2.15 * idleFrac);
      const hotCoastBoost = 0.20 + 0.62 * hotPipe * smoothstep(0.15, 0.70, engBrk);
      const coastHollow = (1 - effLoad) * (0.48 + 0.68 * engBrk) * hotCoastBoost
        * (this.baritoneF.ic1 * 0.70 + this.chestF.ic1 * 0.54 + radOut * 0.72 + turbJet * 0.32);
      const tailJet = turbJet * (0.40 + 0.34 * effLoad + 0.22 * plateOpen);

      // Musical-Knee Asymmetric Steepening + Transparent Soft-Knee Ceiling (strictly |pipe[i]| < 0.91, lively 7.2–10 dB WOT Crest!)
      const pipePre = (radOut * (0.44 + 0.42 * effLoad + 0.46 * plateOpen + 0.42 * idleFrac) * fireMod
        + monocoqueSub + chestPunch + baritoneRoar + hornBark + raspLayer + screamLayer + airLayer
        + idleThump + idleChuff + tailJet + coastHollow
        + limCrack * 1.62 + overrunCrack * 1.55 + lashSig * 0.38)
        * (1 + 0.16 * spinFlutter);
      const kSat = 0.31 + 0.12 * effLoad + 0.08 * tipIn;
      const xP = pipePre * kSat;
      const asym = xP + 0.14 * xP * xP / (1 + 0.45 * Math.abs(xP));
      const pipeWarm = this.collectorWarmLP.stepLP(Math.tanh(asym) * 0.90);
      const pipeDCed = pipeWarm - this.pipeDC.stepLP(pipeWarm);
      const axP = Math.abs(pipeDCed);
      pipe[i] = axP <= 0.72
        ? pipeDCed
        : Math.sign(pipeDCed) * (0.72 + 0.19 * Math.tanh((axP - 0.72) / 0.19));

      // --- Independent Overhead Carbon-Fiber Airbox & 10-Trumpet ITB Induction (`inlet`) ---
      // ZERO exhaust cross-feed! Purely 10-cylinder staggered IVO suction through stationary carbon formants.
      this.mechEnv *= this.cMechDec;
      const bankInDiff = bankAIn - bankBIn; // Transverse left-vs-right V-bank dipole excites 5x (350–800 Hz Throat)!
      const airExcite = intakeWaveSum * (0.76 + 0.18 * effLoad + 0.06 * plateOpen + 0.22 * tipIn)
        + this.flowLP * (0.06 + 0.16 * effLoad * (0.45 + 0.55 * plateOpen) + 0.10 * tipIn);
      this.inRunner.fIn = -0.38 * this.inRunner.bOut + airExcite;
      this.jIntake.run();
      this.inPlenum.bIn = -0.54 * this.inPlenum.fOut;
      this.inRunner.write();
      this.inPlenum.write();

      const plenumWave = this.inPlenum.fOut + 0.52 * this.inRunner.fOut;
      const intakePulseAmp = Math.min(2.2, Math.abs(intakeWaveSum) * 1.25);
      // 1st-order asymmetric carbon-wall wave-shaper (linear part-throttle tracking, rich even+odd harmonics!)
      const plenumAsym = Math.tanh((plenumWave + 0.32 * plenumWave * Math.abs(plenumWave)) * (0.96 + 0.24 * plateOpen));
      // Smoothly gate broadband mouth turbulence by effLoad * plateOpen (+ subtle hollow closed-plate vacuum air)
      const turbGate = 0.04 + 0.96 * effLoad * (0.50 + 0.50 * plateOpen);
      const mouthTurb = (wB * 0.50 + this.flowLP * 0.50) * (0.30 + 0.70 * intakePulseAmp) * turbGate;
      const blipSnap = Math.max(blip, this.blipBarkEnv * 0.95);
      const inLoadRoot = Math.sqrt(effLoad);

      // Balanced closed-plate coast vacuum pumping (gated off during both downshift blips AND manual tip-in stabs!)
      const coastInPump = (1 - effLoad) * (0.58 + 0.62 * engBrk) * (0.40 + 0.60 * tb)
        * (1 - Math.min(1, (blipSnap + tipIn * 1.4) * 3.0));
      const coastAir = (wB * 0.55 + this.flowLP * 0.45) * (0.35 + 0.65 * intakePulseAmp) * coastInPump;
      // A1 Helmholtz Cavity (195 Hz): warm carbon airbox chest, balanced coast vacuum, ducks cleanly on blip & stab!
      const helmExc = stackCoupleSum * (0.58 + 0.24 * plateOpen + 0.40 * coastInPump) + plenumWave * 0.24
        + mouthTurb * (0.52 + 0.75 * plateOpen);
      const helmBark = this.airboxHelm.stepUnitBP(helmExc)
        * (0.04 + inLoadRoot * (0.94 + 0.32 * plateOpen) + 0.22 * tipIn + 0.58 * coastInPump)
        * Math.max(0.08, 1 - 0.84 * blipSnap - 0.35 * tipIn);
      // A2 Stationary 10-Velocity-Stack Trumpet (620 Hz): balanced bankInDiff dipole fills 320–800 Hz Throat% (16–24%)!
      const trumpetHowl = this.airboxTrumpet.stepUnitBP(
        bankInDiff * (1.18 + 0.22 * plateOpen) + plenumAsym * 0.68 + intakeWaveSum * 0.34 + stackCoupleSum * 0.14
        + mouthTurb * (0.66 + 0.55 * plateOpen) + coastAir * 0.82
      ) * (0.04 + inLoadRoot * (1.12 + 0.26 * plateOpen) + 0.32 * tipIn + 0.92 * coastInPump + 0.20 * spin) * (1 - 0.68 * blipSnap);
      // A3a Carbon Wall Snarl (1,820 Hz): linear Part->WOT, fierce manual tipIn & downshift blip snap + hollow coast cavity!
      const carbonSnarl = this.airboxSnarl.stepUnitBP(
        plenumAsym * (1.28 + 1.65 * blipSnap + 0.95 * tipIn) + bankInDiff * 0.42 + plenumWave * 0.42
        + mouthTurb * (1.05 + 1.25 * plateOpen) + coastAir * 1.60 + blipBarkRaw * 1.55
      ) * (0.04 + inLoadRoot * (1.32 + 0.92 * plateOpen) + 2.35 * tipIn + 3.60 * blipSnap + 1.12 * coastInPump + 0.32 * spin);
      // A3b Upper Trumpet & Butterfly Lip Air (2,950 Hz): crisp WOT/blip/tipIn lip air + subtle coast vacuum shimmer!
      const chokeGate = (0.02 + 0.08 * (1 - smoothstep(0.45, 0.92, plateOpen))) * (0.25 + 0.75 * tb) * (0.20 + 0.80 * effLoad);
      const bladeAir = this.airboxAir.stepUnitBP(
        wB * (0.22 + 0.78 * intakePulseAmp) * (0.14 + 0.86 * Math.max(plateOpen, blipSnap * 0.90, tipIn * 0.85))
        + plenumAsym * 1.00 * Math.max(plateOpen, blipSnap, tipIn * 0.85) + coastAir * 0.22 + blipBarkRaw * 1.35
      ) * (0.02 + 0.08 * chokeGate + inLoadRoot * (0.38 + 0.74 * plateOpen) + 1.25 * tipIn + 2.60 * blipSnap + 0.14 * coastInPump);
      // Pneumatic valvetrain & injector mechanical precision (2,950 Hz, crisp mechanical tick even on off-throttle coast!)
      const mechArtic = this.mechTickF.stepUnitBP(wB * this.mechEnv) * (0.06 + 0.14 * tb) * (0.28 + 0.72 * effLoad) * (0.42 + 0.58 * combActive);
      // Stressed-member carbon-tub intake thrum (purely from intake suction + mechanical pulse, ZERO exhaust feed)
      const blockThrum = this.blockLowF.stepUnitBP(stackCoupleSum * 0.24 + plenumWave * 0.22 + mechBlock * 0.08 + lashSig * 0.52)
        * (0.04 + inLoadRoot * (0.50 + 0.22 * plateOpen) + 0.16 * tipIn + 0.26 * coastInPump)
        * Math.max(0.08, 1 - 0.82 * blipSnap - 0.30 * tipIn);

      const inPre = helmBark + trumpetHowl + carbonSnarl + bladeAir + mechArtic + blockThrum;
      const inWarm = this.inletWarmLP.stepLP(Math.tanh(inPre * (0.54 + 0.06 * plateOpen + 0.06 * tipIn)) * 0.80);
      const inDCed = inWarm - this.inletDC.stepLP(inWarm);
      const axI = Math.abs(inDCed);
      inlet[i] = axI <= 0.72
        ? inDCed
        : Math.sign(inDCed) * (0.72 + 0.19 * Math.tanh((axI - 0.72) / 0.19));

      if ((++this.sampleCount & 127) === 0) this.flush();
    }
  }
}

if (typeof registerProcessor === "function") {
  registerProcessor("ar01-four", class extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        { name: "rpm", defaultValue: 900, minValue: 600, maxValue: 11500 },
        { name: "load", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "wheelSpin", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "drivetrainLash", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "engineBrake", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "pitLimiter", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "shiftBlip", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
      ];
    }
    engine = new Combustion(sampleRate);
    process(_, outputs, params) {
      this.engine.render(outputs[0][0], outputs[1][0], params.rpm, params.load, params);
      return true;
    }
  });
}
