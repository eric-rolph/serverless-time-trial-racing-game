/**
 * AR-01 2.0L High-Revving Formula Inline-4 Physical Combustion & Exhaust DSP
 * (AudioWorkletProcessor `ar01-four` + Offline/Node Test Engine).
 *
 * Physically grounded in MIT-licensed real-time engine synthesis models:
 *   1. Slider-Crank + Wiebe Heat-Release Cylinder Bank (4 cyl, 1-3-4-2 order):
 *      Exact piston volume/velocity & smooth sin² race cam lift tables, choked
 *      orifice exhaust blowdown coupled to primary-header port back-pressure
 *      (inter-cylinder scavenging), and crank-phase Gaussian-onset pressure
 *      gradient pulses (dp/dθ) whose attack & upper engine orders harden
 *      continuously with MAP load and throttle tip-in.
 *   2. Bidirectional 4-2-1 Titanium Digital Waveguide Exhaust Network:
 *      4 slightly unequal primaries -> paired 1-4 & 2-3 secondaries -> merge
 *      collector -> race midpipe -> compact resonator -> open tailpipe with
 *      frequency-dependent open-end reflection and far-field radiation.
 *      Acoustic speed of sound c(EGT) and gas velocity U continuously shift
 *      fractional waveguide delays (rate-limited, zero pitch zipper).
 *   3. Living Engine Dynamics:
 *      Choked throttle-plate MAP plenum filling & tip-in bark, flywheel
 *      crankshaft speed ripple, 2nd-order damped ECU idle governor, cycle-to-
 *      cycle COV + residual gas scatter, ECU dashpot retard -> fuel-cut ->
 *      port-wall fuel-film overrun collector crackles ("brap-pap-pap"), and
 *      isolated cylinder-by-cylinder spark-cut rev limiting (> 7420 RPM).
 *   4. ITB Carbon Airbox Intake & Stressed-Member Mechanical Layer (`inlet`):
 *      Crank-locked 4-cylinder intake suction through choked throttle blades
 *      into a tuned carbon runner/plenum waveguide + dual-mode Helmholtz bark
 *      & upper ITB trumpet howl + valvetrain/injector/crankcase articulation.
 *   5. Dynamic Track-Vehicle Couplings (optional AudioParams, default 0):
 *      - `wheelSpin` (0..1): rear slick breakaway harmonic rasp & axle-tramp hop
 *      - `drivetrainLash` (0..1): kerb-hop / shift / torque-reversal torsional shudder
 *      - `engineBrake` (0..1): heavy compression-braking vacuum draw & hot overrun
 *
 * Zero per-sample heap allocations, 100% bit-exact across 128-sample quanta,
 * sample-rate invariant across 32–96 kHz, denormal-safe, and NaN-proof.
 */

const TWO_PI = Math.PI * 2;
const DEG = Math.PI / 180;
const CYCLE_DEG = 720;
const TABLE_N = 720; // 1° resolution with linear interpolation (zero RPM-sweep buzz)
const ONSET_S = 60e-6; // 60 µs Gaussian onset prevents step aliasing on firing gradient

// 1-3-4-2 four-stroke inline-4 firing angles (degrees after cyl-1 firing TDC).
// Paired 4-2-1 headers group cylinders 1&4 (0°, 360°) and 2&3 (540°, 180°).
const FIRE_DEG = [0, 540, 180, 360];
const CYL_TRIM = [1.0, 0.92, 0.97, 0.89];
const CYL_DECAY_TRIM = [1.0, 1.04, 0.97, 1.03];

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
// Precomputed Formula 2.0L Slider-Crank, Valve Cam & Wiebe Heat-Release Tables
// Shared read-only across all Combustion instances (zero per-instance alloc).
// ---------------------------------------------------------------------------
const EVO_DEG = 126; // Exhaust valve opening (° ATDC firing)
const EV_DUR = 258;  // Race exhaust cam duration (°)
const IVO_DEG = 342; // Intake valve opening (° ATDC firing — race overlap!)
const IV_DUR = 254;  // Race intake cam duration (°)
const GAMMA = 1.32;  // Hot exhaust gas polytropic exponent

const VOL_TAB = new Float32Array(TABLE_N + 1);
const DVOL_TAB = new Float32Array(TABLE_N + 1);
const EX_LIFT_TAB = new Float32Array(TABLE_N + 1);
const IN_LIFT_TAB = new Float32Array(TABLE_N + 1);
const BURN_TAB = new Float32Array(13 * 7); // start [-30..+30° step 5] × dur [30..90° step 10]

const V_EVO = (() => {
  const stroke = 83.0;
  const rod = 148.0;
  const r = stroke * 0.5;
  const cr = 12.8;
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
    this.nyq = rate * 0.44;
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
    this.n = Math.max(8, Math.ceil((lengthM / 250) * rate) + 4);
    this.fw = new Float32Array(this.n);
    this.bw = new Float32Array(this.n);
    this.w = 0;
    const initD = clamp((lengthM / 520) * rate, 2, this.n - 3);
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
    this.setSpeed(520, 18, rate);
  }

  setSpeed(c, u, rate) {
    const uEff = clamp(u * Math.min(1, 0.0014 / this.area), -c * 0.28, c * 0.32);
    this.tF = clamp((this.len / (c + uEff)) * rate, 2, this.n - 3);
    this.tB = clamp((this.len / Math.max(80, c - uEff)) * rate, 2, this.n - 3);
    const fc = clamp(5600 * (this.diam / 0.05) / Math.sqrt(1 + this.len), 650, rate * 0.44);
    this.k = 1 - Math.exp(-TWO_PI * fc * (1 - this.lossy) / rate);
    this.g = Math.exp(-0.034 * this.len / Math.max(0.02, this.diam) * 0.050) * (1 - 0.14 * this.lossy);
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
// AR-01 Physical Inline-4 Combustion Engine
// ---------------------------------------------------------------------------
export class Combustion {
  constructor(rate = 48000) {
    const sr = Number.isFinite(rate) && rate >= 8000 && rate <= 192000 ? rate : 48000;
    this.rate = sr;
    this.invSr = 1 / sr;
    this.srNoiseScale = Math.sqrt(sr / 48000);

    // Deterministic PRNG streams (rev-limiter cutSeed strictly isolated for tests!)
    this.seed = 7654321;
    this.cutSeed = 0x51a7c3d9;
    this.overrunSeed = 0x37a25b91;

    // Rev-limiter state (strictly gated on rpm > 7420 && load > 0.25)
    this.unburned = 0;
    this.popEnergy = 0;
    this.popDecay = Math.exp(-1 / (sr * 0.0025));

    // Continuous crank & firing state
    this.crankDeg = 125.9; // Start right at cyl-1 EVO so initial samples respond immediately
    this.cylPrevTh = new Float64Array([125.9, 305.9, 665.9, 485.9]);
    this.cylP = new Float64Array([1.6, 1.0, 1.0, 1.0]);
    this.cylOpen = new Uint8Array([0, 0, 0, 0]);
    this.cylResid = new Float64Array(4);

    // Per-cylinder crank-phase Gaussian-onset pressure pulse state (zero heap alloc!)
    // p(u) = A * (1 - exp(-(ts/ONSET_S)^2)) * (1 - exp(-a*u)) * exp(-b*u)
    this.pActive = new Uint8Array(4);
    this.pAmp = new Float64Array(4);
    this.pA = new Float64Array(4);
    this.pB = new Float64Array(4);
    this.pU = new Float64Array(4);   // crank cycles elapsed since firing
    this.pTs = new Float64Array(4);  // seconds elapsed since firing
    this.pPrev = new Float64Array(4);
    this.pGradLP = new Float64Array(4);

    // Intake stroke suction pulse state (360° offset from exhaust firing)
    this.inActive = new Uint8Array(4);
    this.inAmp = new Float64Array(4);
    this.inU = new Float64Array(4);
    this.inTs = new Float64Array(4);
    this.inPrev = new Float64Array(4);
    this.inGradLP = new Float64Array(4);

    // Crankshaft flywheel speed ripple & 2nd-order idle ECU governor
    this.crankVel = 0;
    this.govX = 0;
    this.govV = 0;
    this.govD = 0;
    this.cycleCov = 0;

    // MAP plenum filling, tip-in transient & exhaust thermal state (EGT)
    this.mapP = 0.44;
    this.slowLoad = 0.0;
    this.egt = 0.36;

    // ECU overrun deceleration chain (separate from rev-limiter!)
    this.overrunCutT = 0;
    this.overrunCutting = false;
    this.overrunComb = 1;
    this.overrunFilm = 0.30;
    this.overrunFuelAcc = 0;
    this.overrunPopEnv = 0;
    this.overrunPopChain = 0;
    this.overrunPopDec = Math.exp(-1 / (sr * 0.0036));
    this.overrunBangEnv = 0;
    this.overrunBangDec = Math.exp(-1 / (sr * 0.0115));

    // Track/chassis dynamic interaction state (wheelspin hop & drivetrain lash shudder)
    this.spinSmooth = 0;
    this.lashSmooth = 0;
    this.engBrkSmooth = 0;
    this.pitLimSmooth = 0;
    this.pitLimPhase = 0;
    this.pitLimUnburned = 0;
    this.pitLimPopEnv = 0;
    this.pitLimPopDec = Math.exp(-1 / (sr * 0.0032));
    this.spinHopPh = 0;
    this.lashOscEnv = 0;
    this.lashOscPh = 0;
    this.prevLashIn = 0;
    this.lashDec = Math.exp(-1 / (sr * 0.048));

    // 4-2-1 Titanium Formula Exhaust Digital Waveguide Network
    // Slightly unequal primary lengths impart rich 1x/2x/3x motorsport character;
    // damped midpipe/resonator prevents narrow standing-wave boom at 5200 RPM!
    const primLens = [0.51, 0.56, 0.54, 0.49];
    this.prim = primLens.map(l => new WaveTube(sr, l, 0.044, 0.02));
    this.secA = new WaveTube(sr, 0.42, 0.054, 0.03); // Cyl 1 & 4 merge
    this.secB = new WaveTube(sr, 0.45, 0.054, 0.03); // Cyl 2 & 3 merge
    this.mid = new WaveTube(sr, 0.54, 0.064, 0.07);
    this.res = new WaveTube(sr, 0.18, 0.090, 0.22); // compact straight-through race resonator
    this.tail = new WaveTube(sr, 0.29, 0.068, 0.02);
    this.allTubes = [
      this.prim[0], this.prim[1], this.prim[2], this.prim[3],
      this.secA, this.secB, this.mid, this.res, this.tail,
    ];
    this.jSecA = new Junction([[this.prim[0], 1], [this.prim[3], 1], [this.secA, 0]]);
    this.jSecB = new Junction([[this.prim[1], 1], [this.prim[2], 1], [this.secB, 0]]);
    this.jColl = new Junction([[this.secA, 1], [this.secB, 1], [this.mid, 0]]);
    this.jResIn = new Junction([[this.mid, 1], [this.res, 0]]);
    this.jResOut = new Junction([[this.res, 1], [this.tail, 0]]);
    this.junctions = [this.jSecA, this.jSecB, this.jColl, this.jResIn, this.jResOut];

    // Open tailpipe end reflection & sample-rate-invariant radiation / voicing filters
    this.tailReflK = 1 - Math.exp(-TWO_PI * clamp(0.45 * 560 / (Math.PI * 0.068), 500, sr * 0.42) / sr);
    this.tailLp = 0;
    this.radHP = new SVF(sr, 210, 0.65);
    this.idleBodyF = new SVF(sr, 138, 1.55); // Chesty 4-cyl collector idle rumble mode
    this.idleChuffF = new SVF(sr, 580, 1.25); // Gritty metallic race-cam idle valve chuff
    this.pipeDC = new SVF(sr, 44, 0.707);
    this.jetBP = new SVF(sr, 1180, 0.92);
    this.raspBP = new SVF(sr, 1950, 1.30);
    this.screamBP = new SVF(sr, 3350, 1.25); // Titanium high-RPM formula metallic snarl (2.2–4.8 kHz)
    this.overrunCrackF = new SVF(sr, 780, 0.95); // Dry crisp mid-band collector crackle shaping
    this.collectorWarmLP = new SVF(sr, 6400, 0.72);

    // ITB Carbon Airbox Intake Waveguide + Helmholtz Resonator + Mechanical Layer
    this.inRunner = new WaveTube(sr, 0.22, 0.050, 0.06);
    this.inPlenum = new WaveTube(sr, 0.34, 0.095, 0.14);
    this.jIntake = new Junction([[this.inRunner, 1], [this.inPlenum, 0]]);
    this.airboxHelm = new SVF(sr, 150, 2.0);     // Chesty carbon airbox Helmholtz bark
    this.airboxTrumpet = new SVF(sr, 820, 1.35); // High-RPM ITB trumpet howl
    this.airboxAir = new SVF(sr, 1850, 0.92);    // Choked throttle-blade airflow rush
    this.mechTickF = new SVF(sr, 2680, 1.85);    // Valvetrain / injector crisp articulation
    this.blockLowF = new SVF(sr, 134, 1.45);     // Stressed-member crankcase thrum
    this.inletDC = new SVF(sr, 28, 0.707);

    // Fixed time constants
    this.cFast = expCoeff(0.004, sr);
    this.cMed = expCoeff(0.014, sr);
    this.cNoiseLP = expCoeff(0.00024, sr);
    this.cMechDec = Math.exp(-1 / (sr * 0.00062));
    this.rushLP = 0;
    this.flowLP = 0;
    this.mechEnv = 0;

    // Fixed-stride internal update counter (guarantees bit-exact invariance across ANY buffer size!)
    this.sampleCount = 0;
    this.ctlStride = Math.max(8, Math.round(sr / 3000)); // ~0.33 ms control updates across all SRs
    this.ctlCtr = this.ctlStride; // Force immediate tuning on sample 0
    this.effLoad = 0;
    this.tipIn = 0;
    this.kFlow = 0.032;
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

  // Separate deterministic xorshift32 [0, 1) for overrun crackles / governor scatter.
  overrunRand() {
    let x = this.overrunSeed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.overrunSeed = x;
    return (x >>> 0) / 4294967296;
  }

  flush() {
    for (let i = 0; i < this.allTubes.length; i++) this.allTubes[i].flush();
    this.inRunner.flush();
    this.inPlenum.flush();
    this.radHP.flush();
    this.idleBodyF.flush();
    this.idleChuffF.flush();
    this.pipeDC.flush();
    this.jetBP.flush();
    this.raspBP.flush();
    this.screamBP.flush();
    this.overrunCrackF.flush();
    this.collectorWarmLP.flush();
    this.airboxHelm.flush();
    this.airboxTrumpet.flush();
    this.airboxAir.flush();
    this.mechTickF.flush();
    this.blockLowF.flush();
    this.inletDC.flush();
    if (Math.abs(this.tailLp) < 1e-18) this.tailLp = 0;
    if (this.popEnergy < 1e-12) this.popEnergy = 0;
    if (this.overrunPopEnv < 1e-12) this.overrunPopEnv = 0;
    if (this.overrunBangEnv < 1e-12) this.overrunBangEnv = 0;
    if (this.pitLimPopEnv < 1e-12) this.pitLimPopEnv = 0;
    if (this.lashOscEnv < 1e-12) this.lashOscEnv = 0;
    if (this.mechEnv < 1e-12) this.mechEnv = 0;
  }

  _updateControl(revs, pedal, spin, lash, engBrk) {
    const dtC = this.ctlStride * this.invSr;
    const tb = clamp((revs - 900) / 6700, 0, 1.15);
    const idleW = (1 - smoothstep(0.02, 0.45, pedal)) * (1 - smoothstep(950, 1650, revs));

    // 1. Choked throttle butterfly MAP plenum pressure & tip-in transient
    const plate = (thr) => 1 - Math.cos(clamp(thr, 0, 1) * Math.PI * 0.5) + 0.014;
    const kDem = 0.24 * (revs / 7600);
    const mapAt = (thr) => {
      const x = kDem / plate(thr);
      return 1 / Math.sqrt(1 + x * x);
    };
    const m0 = mapAt(0);
    const m1 = mapAt(1);
    const mapT = mapAt(pedal);
    const plenumTau = clamp(1.10 * 60 / Math.max(450, revs), 0.0045, 0.09);
    this.mapP += (mapT - this.mapP) * (1 - Math.exp(-dtC / plenumTau));
    const effLoad = clamp((this.mapP - m0) / Math.max(1e-3, m1 - m0), 0, 1);
    this.effLoad = effLoad;

    this.slowLoad += (effLoad - this.slowLoad) * (1 - Math.exp(-dtC / 0.125));
    this.tipIn = clamp((effLoad - this.slowLoad) * 1.45, 0, 0.95);

    // 2. ECU overrun lift-off chain: dashpot retard -> fuel cut -> port-wall fuel film -> hot-collector crackles
    const closedPedal = pedal < 0.09;
    const wantCut = closedPedal && revs > (this.overrunCutting ? 1550 : 2150);
    this.overrunCutT = wantCut ? this.overrunCutT + dtC : 0;
    this.overrunCutting = wantCut && this.overrunCutT > 0.048;
    const fuelTarget = this.overrunCutting ? 0.05 : 1.0;
    this.overrunComb += (fuelTarget - this.overrunComb) * (1 - Math.exp(-dtC / (fuelTarget < this.overrunComb ? 0.048 : 0.12)));
    const retard = wantCut && !this.overrunCutting ? 1 : 0;

    if (this.overrunCutting) {
      const rel = this.overrunFilm * (1 - Math.exp(-dtC / 0.34));
      this.overrunFilm -= rel;
      this.overrunFuelAcc += rel * (1.55 + 0.75 * engBrk);
    } else {
      this.overrunFilm += ((0.18 + 0.82 * effLoad) * this.overrunComb - this.overrunFilm) * (1 - Math.exp(-dtC / 0.85));
    }
    this.overrunFuelAcc += retard * dtC * (1.25 + 0.85 * engBrk);
    this.overrunFuelAcc = Math.min(2.4, this.overrunFuelAcc * Math.exp(-dtC / 1.25));

    // 3. Exhaust Gas Temperature (EGT, 0..1 ≈ 300..920 °C) -> waveguide speed of sound & gas flow velocity
    const egtTgt = clamp(0.24 + (0.44 * effLoad + 0.24 * tb + 0.28 * retard + 0.10 * engBrk) * (0.35 + 0.65 * this.overrunComb), 0.18, 1.0);
    this.egt += (egtTgt - this.egt) * (1 - Math.exp(-dtC / (egtTgt > this.egt ? 1.3 : 3.4)));
    const cSound = Math.sqrt(1.4 * 287 * (520 + 620 * this.egt)); // ~457..676 m/s
    const flowU = 7 + (58 * tb + 22 * this.tipIn) * (0.24 + 0.76 * effLoad + 0.15 * engBrk);
    for (let i = 0; i < this.allTubes.length; i++) {
      this.allTubes[i].setSpeed(cSound, flowU, this.rate);
    }
    this.inRunner.setSpeed(346, 6 + 32 * tb * effLoad, this.rate);
    this.inPlenum.setSpeed(346, 4 + 18 * tb * effLoad, this.rate);

    // 4. 2nd-order damped ECU idle governor (organic living race-cam lope!)
    if (idleW > 0.02) {
      const wn = TWO_PI * 0.92;
      const zeta = 0.34;
      const sig = 18.0;
      const rBi = this.overrunRand() * 2 - 1;
      this.govD += (-this.govD * dtC / 0.24) + sig * Math.sqrt(2 * dtC / 0.24) * 1.45 * rBi
        + 0.7 * sig * (this.cycleCov - this.govD / sig) * dtC * 3.5;
      this.govV += (wn * wn * (this.govD - this.govX) - 2 * zeta * wn * this.govV) * dtC;
      this.govX = clamp(this.govX + this.govV * dtC, -65, 65);
    } else {
      const dec = Math.exp(-dtC / 0.12);
      this.govX *= dec;
      this.govV *= dec;
      this.govD *= dec;
    }

    // 5. Radiation knee LP at ~56 half-orders of crank cycle frequency (SR-invariant harmonic ceiling!)
    const fCycle = revs / 120; // 720° cycle rate in Hz (7.5 Hz at 900 RPM -> 63.3 Hz at 7600 RPM)
    const kneeHz = clamp(fCycle * (42 + 30 * effLoad + 18 * spin + 14 * this.tipIn), 360, this.rate * 0.42);
    this.gradLpK = 1 - Math.exp(-TWO_PI * kneeHz / this.rate);
    this.kFlow = 0.024 + 0.012 * tb;

    // 6. Dynamic exhaust / intake resonant filter voicing
    this.idleBodyF.tune(clamp(124 + 34 * this.egt + 18 * tb, 110, 185), 1.55);
    this.idleChuffF.tune(clamp(480 + 260 * this.egt + 160 * tb, 420, 920), 1.25);
    const strouhalHz = clamp(0.2 * Math.max(12, flowU) / 0.068 * 5.0, 420, 3400);
    this.jetBP.tune(strouhalHz, 0.92);
    this.raspBP.tune(clamp(1480 + 1500 * tb + 540 * spin + 360 * this.tipIn, 1200, 4200), 1.25 + 0.50 * spin);
    this.screamBP.tune(clamp(2400 + 1850 * tb + 650 * effLoad + 420 * spin, 2000, 5200), 1.15);
    this.overrunCrackF.tune(clamp(620 + 480 * tb + 220 * this.egt, 480, 1450), 0.90);
    this.collectorWarmLP.tune(clamp(3600 + 3000 * effLoad + 3200 * tb + 1200 * spin, 2800, 9800), 0.72);

    const airboxHz = clamp(142 + 44 * tb + 28 * effLoad + 24 * this.tipIn, 128, 245);
    this.airboxHelm.tune(airboxHz, 1.85 + 0.55 * effLoad);
    this.airboxTrumpet.tune(clamp(620 + 980 * tb + 320 * effLoad, 520, 2200), 1.30 + 0.40 * effLoad);
    this.airboxAir.tune(clamp(1450 + 1450 * tb + 680 * effLoad, 1200, 3900), 0.92);
  }

  /**
   * Render one audio block (zero allocations, bit-exact across any chunk size).
   * Backward-compatible 4-arg signature: render(pipe, inlet, rpm, load)
   * Optional 5th `extras`: { wheelSpin, drivetrainLash, engineBrake } Float32Array/number[]
   */
  render(pipe, inlet, rpm, load, extras = null) {
    const n = pipe.length;
    const invSr = this.invSr;
    const invOnset2 = 1 / (ONSET_S * ONSET_S);
    const spinA = extras?.wheelSpin;
    const lashA = extras?.drivetrainLash;
    const brkA = extras?.engineBrake;
    const pitA = extras?.pitLimiter;

    for (let i = 0; i < n; i++) {
      const rawRpm = clamp(finite(rpm.length === 1 ? rpm[0] : rpm[i], 900), 500, 12000);
      const rawLoad = clamp(finite(load.length === 1 ? load[0] : load[i], 0), 0, 1);
      const rawSpin = clamp(finite(spinA ? (spinA.length === 1 ? spinA[0] : spinA[i]) : 0, 0), 0, 1);
      const rawLash = clamp(finite(lashA ? (lashA.length === 1 ? lashA[0] : lashA[i]) : 0, 0), 0, 1);
      const rawEngBrk = clamp(finite(brkA ? (brkA.length === 1 ? brkA[0] : brkA[i]) : 0, 0), 0, 1);
      const rawPit = clamp(finite(pitA ? (pitA.length === 1 ? pitA[0] : pitA[i]) : 0, 0), 0, 1);

      this.spinSmooth += (rawSpin - this.spinSmooth) * this.cMed;
      this.lashSmooth += (rawLash - this.lashSmooth) * this.cFast;
      this.engBrkSmooth += (rawEngBrk - this.engBrkSmooth) * this.cMed;
      this.pitLimSmooth += (rawPit - this.pitLimSmooth) * this.cFast;

      // Trigger torsional drivetrain shudder on sharp lash/kerb-hop steps
      const dLash = rawLash - this.prevLashIn;
      this.prevLashIn = rawLash;
      if (dLash > 0.12) {
        this.lashOscEnv = Math.min(1.0, Math.max(this.lashOscEnv, dLash * 1.45));
      } else if (this.lashSmooth > 0.25 && this.lashOscEnv < this.lashSmooth * 0.55) {
        this.lashOscEnv = Math.max(this.lashOscEnv, this.lashSmooth * 0.55);
      }

      if (++this.ctlCtr >= this.ctlStride) {
        this.ctlCtr = 0;
        this._updateControl(rawRpm, rawLoad, this.spinSmooth, this.lashSmooth, this.engBrkSmooth);
      }

      const idleFrac = clamp(1 - (rawRpm - 900) / 850, 0, 1);
      const tb = clamp((rawRpm - 900) / 6700, 0, 1.15);
      const effLoad = this.effLoad;
      const tipIn = this.tipIn;
      const spin = this.spinSmooth;
      const engBrk = this.engBrkSmooth;
      const pitLim = this.pitLimSmooth;
      if (pitLim > 0.05) {
        const pitHz = 14.5 + 3.2 * effLoad;
        this.pitLimPhase += pitHz * invSr;
        if (this.pitLimPhase >= 1) this.pitLimPhase -= 1;
      } else {
        this.pitLimUnburned = 0;
      }

      // Wheelspin axle-tramp micro-load modulation (18–34 Hz tire breakaway hop)
      let spinFlutter = 0;
      if (spin > 0.02) {
        const hopHz = 18 + 14 * tb + 8 * spin;
        this.spinHopPh += hopHz * invSr;
        if (this.spinHopPh >= 1) this.spinHopPh -= 1;
        spinFlutter = spin * (0.65 * Math.sin(TWO_PI * this.spinHopPh) + 0.35 * Math.sin(TWO_PI * 2.13 * this.spinHopPh));
      }

      // Effective instantaneous crankshaft speed (RPM + ECU idle governor + flywheel ripple + spin flutter)
      const govW = (1 - effLoad) * idleFrac;
      const instRpm = Math.max(450, rawRpm + this.govX * govW + rawRpm * (this.crankVel + 0.015 * spinFlutter));
      const dDeg = instRpm * 6.0 * invSr; // 360°/60s = 6° per RPM·sec
      const dCycle = dDeg / CYCLE_DEG;
      const invDCycle = dCycle > 1e-9 ? 1 / dCycle : 0;

      // Compression drag pulls flywheel speed deviation smoothly back to zero
      const rippleBase = 0.009 * Math.min(3.2, (950 / Math.max(950, rawRpm)) ** 1.85) * (0.45 + 0.55 * (1 - effLoad));
      this.crankVel -= (rippleBase * 4 + 6.0 * this.crankVel) * dCycle;
      this.crankVel = clamp(this.crankVel, -0.14, 0.14);

      this.crankDeg += dDeg;
      if (this.crankDeg >= CYCLE_DEG) this.crankDeg -= CYCLE_DEG;

      // Broadband sample-rate-invariant noise sources
      const wA = this.noise() * this.srNoiseScale;
      const wB = this.noise() * this.srNoiseScale;
      this.rushLP += this.cNoiseLP * (wA - this.rushLP);
      this.flowLP += this.cNoiseLP * (wB - this.flowLP);

      // Step waveguide reads FIRST so port back-pressures are fresh for cylinder blowdown
      const tubes = this.allTubes;
      for (let t = 0; t < tubes.length; t++) tubes[t].read();
      this.inRunner.read();
      this.inPlenum.read();

      let intakeWaveSum = 0;
      let idleExcite = 0;
      let mechBlock = 0;
      const hotPipe = smoothstep(0.24, 0.56, this.egt);
      const gradK = this.gradLpK;

      // Per-cylinder physical cycle step (slider-crank + Wiebe blowdown + dp/dθ combustion pulse)
      for (let c = 0; c < 4; c++) {
        let th = this.crankDeg - FIRE_DEG[c];
        if (th < 0) th += CYCLE_DEG;
        const prevTh = this.cylPrevTh[c];
        this.cylPrevTh[c] = th;

        // Detect crossing EVO (126° ATDC) -> arm exhaust blowdown & combustion gradient pulse
        const crossedEvo = (prevTh < EVO_DEG && th >= EVO_DEG);
        if (crossedEvo) {
          // --- STRICT REV-LIMITER CONTRACT (rpm > 7420 && load > 0.25) ---
          let ignited = true;
          if (rawRpm > 7420 && rawLoad > 0.25) {
            const rT = Math.min(1, (rawRpm - 7420) / 70);
            const softRamp = rT * rT * (3 - 2 * rT);
            const loadGate = Math.min(1, (rawLoad - 0.25) / 0.45);
            const hardRamp = rawRpm >= 7490 ? Math.min(1, (rawRpm - 7490) / 110) : 0;
            const cutProb = (0.68 * softRamp + 0.14 * hardRamp) * loadGate;
            if (this.cutRand() < cutProb) {
              ignited = false;
              this.unburned = Math.min(2.2, this.unburned + 0.58 + 0.26 * rawLoad);
            }
          } else if (this.unburned > 0) {
            this.unburned *= 0.4;
            if (this.unburned < 0.05) this.unburned = 0;
          }

          // Rhythmic 14–18 Hz pit-lane speed-limiter ignition cut (strictly isolated from rev-limiter cutSeed!)
          if (ignited && pitLim > 0.25 && rawLoad > 0.08) {
            if (this.pitLimPhase < 0.44 * pitLim) {
              ignited = false;
              this.pitLimUnburned = Math.min(1.4, this.pitLimUnburned + 0.44 + 0.24 * rawLoad);
            }
          }

          // Cycle-to-cycle combustion scatter (wider at idle / low load, tighter at high-RPM WOT)
          const covScale = 0.055 + 0.16 * idleFrac + 0.10 * (1 - effLoad);
          const jitter = this.noise() * covScale;
          const residBoost = 1 - 0.14 * this.cylResid[c];
          const cylStr = CYL_TRIM[c] * clamp((1 + jitter) * residBoost, 0.45, 1.45);
          this.cycleCov = jitter;
          this.cylResid[c] = clamp(0.45 * this.cylResid[c] - 0.35 * jitter, -0.5, 0.5);

          // Idle burns real fuel to maintain 900 RPM; only deceleration fuel-cut drops combustion!
          const activeBurn = ignited ? Math.max(idleFrac * 0.48, this.overrunComb) : 0;
          const fuelCharge = clamp(activeBurn * (0.34 + 0.66 * effLoad + 0.30 * tipIn), 0, 1.4);
          const sparkStart = -18 + 10 * (1 - effLoad) - 10 * tb + (this.overrunCutting ? 18 : 0);
          const burnDur = 44 + 18 * (1 - effLoad) - 10 * tb;
          const burnP = wiebePressure(sparkStart, burnDur);
          const mapBar = 0.36 + 0.84 * this.mapP;
          this.cylP[c] = mapBar * (MOTORED_RATIO + fuelCharge * 11.8 * burnP * cylStr);
          this.cylOpen[c] = 1;

          // Arm crank-phase Gaussian-onset blowdown pulse (sharp, RPM-tracking engine orders!)
          const hard = clamp(effLoad * 0.85 + tipIn * 0.55 + spin * 0.30, 0, 1.35);
          this.pActive[c] = 1;
          this.pU[c] = Math.max(0, (th - EVO_DEG) / CYCLE_DEG);
          this.pTs[c] = this.pU[c] / Math.max(4, instRpm / 120);
          this.pPrev[c] = 0;
          if (ignited) {
            // Keep clean compression-pumping engine pitch audible during fuel-cut coast & engine braking!
            const coastPump = (1 - activeBurn) * (0.28 + 0.16 * engBrk);
            this.pAmp[c] = cylStr * (0.38 + 0.72 * effLoad + 0.36 * tipIn + 0.16 * spin + 0.34 * idleFrac) * (coastPump + (0.48 + 0.52 * activeBurn));
            this.pA[c] = (26 + 44 * hard + 12 * tb) * (0.94 + 0.12 * CYL_TRIM[c]);
            this.pB[c] = (14.2 - 3.4 * hard) * CYL_DECAY_TRIM[c];
            this.crankVel += rippleBase * cylStr * (0.72 + 0.48 * effLoad);
            this.mechEnv = Math.min(1.4, this.mechEnv + 0.72 * cylStr);

            // Rev-limiter afterfire light-off when unburned charge hits hot exhaust
            if (this.unburned > 0.35) {
              const popScale = Math.min(1.45, this.unburned * (0.48 + 0.44 * this.cutRand()));
              this.popEnergy = Math.min(1.85, this.popEnergy + popScale);
              this.unburned = 0;
            }
            // Rhythmic pit-limiter bark when unburned pit-cut charge lights off
            if (this.pitLimUnburned > 0.30) {
              this.pitLimPopEnv = Math.min(1.30, this.pitLimPopEnv + this.pitLimUnburned * 0.62);
              this.pitLimUnburned = 0;
            }
          } else {
            // Cold unignited compression pumping pulse keeps authentic 4-cyl cadence
            this.pAmp[c] = cylStr * 0.16;
            this.pA[c] = 18;
            this.pB[c] = 16;
            this.crankVel += rippleBase * 0.22;
          }

          // Overrun fuel-film collector crackle clusters ("brap-pap-pap") — isolated from rev limiter!
          if (rawLoad < 0.10 && rawRpm > 2200 && hotPipe > 0.08 && (this.overrunFuelAcc > 0.035 || engBrk > 0.16)) {
            const crackleProb = clamp(
              hotPipe * (0.05 + 0.25 * this.overrunFuelAcc + 0.18 * engBrk) * (1 + 1.85 * this.overrunPopChain),
              0, 0.74
            );
            if (this.overrunRand() < crackleProb) {
              this.overrunFuelAcc *= 0.82;
              const pAmp = (0.50 + 0.50 * this.overrunRand()) * (0.65 + 0.35 * tb) * (0.75 + 0.45 * this.overrunPopChain);
              this.overrunPopEnv = Math.min(1.45, this.overrunPopEnv + pAmp);
              if (this.overrunRand() < 0.28 + 0.24 * engBrk) {
                this.overrunBangEnv = Math.min(1.25, this.overrunBangEnv + pAmp * 0.78);
              }
              this.overrunPopChain = Math.min(1.0, this.overrunPopChain + 0.44);
            } else {
              this.overrunPopChain *= 0.55;
            }
          } else {
            this.overrunPopChain *= 0.5;
          }
        }

        // Detect crossing IVO (342° ATDC) -> arm crank-locked ITB intake suction pulse
        if (prevTh < IVO_DEG && th >= IVO_DEG) {
          this.inActive[c] = 1;
          this.inU[c] = Math.max(0, (th - IVO_DEG) / CYCLE_DEG);
          this.inTs[c] = this.inU[c] / Math.max(4, instRpm / 120);
          this.inPrev[c] = 0;
          this.inAmp[c] = CYL_TRIM[c] * (0.36 + 0.78 * effLoad + 0.42 * tipIn + 0.22 * engBrk);
        }

        // Smooth linear-interpolated table lookup at exact crank angle
        const idxF = (th / CYCLE_DEG) * TABLE_N;
        const idx0 = idxF >= TABLE_N ? TABLE_N - 1 : (idxF | 0);
        const frac = idxF - idx0;
        const exLift = EX_LIFT_TAB[idx0] + frac * (EX_LIFT_TAB[idx0 + 1] - EX_LIFT_TAB[idx0]);
        const inLift = IN_LIFT_TAB[idx0] + frac * (IN_LIFT_TAB[idx0 + 1] - IN_LIFT_TAB[idx0]);

        // Quasi-steady compressible exhaust blowdown coupled to primary tube back-pressure
        let qEx = 0;
        const pTube = this.prim[c];
        if (this.cylOpen[c] && exLift > 1e-4) {
          const vol = VOL_TAB[idx0] + frac * (VOL_TAB[idx0 + 1] - VOL_TAB[idx0]);
          const dv = (DVOL_TAB[idx0] + frac * (DVOL_TAB[idx0 + 1] - DVOL_TAB[idx0])) * dDeg;
          const pe = clamp(1.0 + 0.22 * pTube.bOut, 0.35, 4.5);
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
          if (u > 0.72 || b * u > 9) {
            this.pActive[c] = 0;
            this.pPrev[c] = 0;
          } else {
            const on = 1 - Math.exp(-(ts * ts) * invOnset2);
            const pVal = this.pAmp[c] * on * (1 - Math.exp(-this.pA[c] * u)) * Math.exp(-b * u);
            const gRaw = (pVal - this.pPrev[c]) * invDCycle;
            this.pPrev[c] = pVal;
            this.pGradLP[c] += gradK * (gRaw - this.pGradLP[c]);
            gradEx = this.pGradLP[c] * 0.024;
            idleExcite += pVal * CYL_TRIM[c];
            mechBlock += pVal;
            this.pU[c] = u + dCycle;
            this.pTs[c] = ts + invSr;
          }
        } else {
          this.pGradLP[c] *= 0.96;
          gradEx = this.pGradLP[c] * 0.024;
        }

        // Valve-end waveguide reflection (rigid when closed, absorbing when open) + combined injection
        const aOpen = exLift * 0.68;
        const valveR = (1 - aOpen) / (1 + aOpen);
        const portDrive = qEx * (1.25 + 0.45 * effLoad)
          + gradEx * (1.15 + 0.55 * effLoad + 0.32 * tipIn) * (1 + 0.34 * this.rushLP);
        pTube.fIn = valveR * pTube.bOut + portDrive;

        // Evaluate crank-locked intake suction pulse + geometric piston draw
        let gradIn = 0;
        if (this.inActive[c]) {
          const u = this.inU[c];
          const ts = this.inTs[c];
          if (u > 0.65 || 14 * u > 9) {
            this.inActive[c] = 0;
            this.inPrev[c] = 0;
          } else {
            const on = 1 - Math.exp(-(ts * ts) * invOnset2);
            const inVal = this.inAmp[c] * on * (1 - Math.exp(-26 * u)) * Math.exp(-13.5 * u);
            const gRaw = (inVal - this.inPrev[c]) * invDCycle;
            this.inPrev[c] = inVal;
            this.inGradLP[c] += gradK * (gRaw - this.inGradLP[c]);
            gradIn = this.inGradLP[c] * 0.028;
            this.inU[c] = u + dCycle;
            this.inTs[c] = ts + invSr;
          }
        } else {
          this.inGradLP[c] *= 0.96;
          gradIn = this.inGradLP[c] * 0.028;
        }
        const dvIn = inLift > 1e-4 ? Math.max(0, DVOL_TAB[idx0] + frac * (DVOL_TAB[idx0 + 1] - DVOL_TAB[idx0])) * inLift : 0;
        intakeWaveSum += gradIn * (1.0 + 0.35 * this.flowLP) + dvIn * CYL_TRIM[c] * (2.2 + 3.8 * effLoad + 2.0 * tipIn);
      }

      // Collector excitations: rev-limiter afterfire + overrun crackle clusters + drivetrain lash bark
      this.popEnergy *= this.popDecay;
      const limCrack = this.popEnergy > 1e-4
        ? this.popEnergy * (0.64 + 0.46 * (wA * 0.5)) * 0.92 : 0;

      this.overrunPopEnv *= this.overrunPopDec;
      this.overrunBangEnv *= this.overrunBangDec;
      this.pitLimPopEnv *= this.pitLimPopDec;
      const pitLimCrack = this.pitLimPopEnv > 1e-4
        ? this.pitLimPopEnv * (0.58 + 0.42 * wA) * 0.72 : 0;
      const overrunRaw = (this.overrunPopEnv > 1e-4 ? this.overrunPopEnv * (0.52 + 0.48 * wA) * 0.78 : 0)
        + (this.overrunBangEnv > 1e-4 ? this.overrunBangEnv * (0.65 + 0.35 * wA) * 0.52 : 0);
      const overrunCrack = this.overrunCrackF.stepUnitBP(overrunRaw) * 1.45;

      let lashSig = 0;
      if (this.lashOscEnv > 1e-4) {
        this.lashOscEnv *= this.lashDec;
        this.lashOscPh += (118 + 45 * tb) * invSr;
        if (this.lashOscPh >= 1) this.lashOscPh -= 1;
        lashSig = this.lashOscEnv * Math.sin(TWO_PI * this.lashOscPh) * 0.34;
      }

      // Inject broadband turbulent port gas + collector pops + lash shock into physical 4-2-1 merge collector
      const turbJet = this.jetBP.stepUnitBP(wA) * (0.14 + 0.24 * effLoad + 0.20 * tb + 0.12 * engBrk);
      this.jColl.src = limCrack + pitLimCrack + overrunCrack + turbJet * 0.36 + lashSig * 0.52;

      // Run 4-2-1 scattering junctions
      const js = this.junctions;
      for (let j = 0; j < js.length; j++) js[j].run();

      // Open tailpipe boundary: frequency-dependent low-pass inverted reflection + far-field radiation
      const tailTube = this.tail;
      this.tailLp += (tailTube.fOut - this.tailLp) * this.tailReflK;
      tailTube.bIn = -0.92 * this.tailLp;
      const tailVel = tailTube.fOut - tailTube.bIn;

      // Write all exhaust waveguide delay lines
      for (let t = 0; t < tubes.length; t++) tubes[t].write();

      // Far-field radiation slope + gritty race-cam idle body + titanium high-RPM metallic scream
      const radLP = this.radHP.stepLP(tailVel);
      const radOut = tailVel * 1.04 - radLP * 0.68;
      const idleThump = this.idleBodyF.stepUnitBP(idleExcite * (1.25 + 0.55 * this.rushLP) + tailTube.fOut * 0.42)
        * (0.92 * idleFrac + 0.12 * (1 - idleFrac) * (0.35 + 0.65 * effLoad));
      const idleChuff = this.idleChuffF.stepUnitBP((wA * 0.55 + this.rushLP * 0.45) * (0.45 + 0.95 * idleExcite))
        * (0.48 * idleFrac);
      const raspLayer = this.raspBP.stepUnitBP(radOut) * (0.18 + 0.46 * effLoad + 0.36 * tb + 0.38 * spin + 0.28 * tipIn);
      const screamLayer = this.screamBP.stepUnitBP(radOut + Math.tanh(radOut * 1.8) * 0.45)
        * (0.10 + 0.48 * effLoad + 0.32 * spin + 0.24 * tipIn) * smoothstep(0.28, 0.95, tb);
      const coastHollow = (1 - effLoad) * (0.14 + 0.22 * engBrk) * radOut;
      const tailJet = turbJet * (0.28 + 0.42 * effLoad + 0.28 * tb);

      // Gentle asymmetric exhaust-collector nonlinearity with generous dynamic crest headroom
      const pipePre = (radOut * (0.56 + 0.52 * effLoad + 0.36 * tb + 0.34 * idleFrac)
        + idleThump + idleChuff + raspLayer + screamLayer + tailJet + coastHollow
        + limCrack * 0.64 + pitLimCrack * 0.56 + overrunCrack * 0.62 + lashSig * 0.46)
        * (1 + 0.12 * spinFlutter);
      const pipeShaped = Math.tanh(pipePre * (0.42 + 0.18 * effLoad) + 0.035 * pipePre * pipePre) * 2.25;
      const pipeWarm = this.collectorWarmLP.stepLP(pipeShaped);
      pipe[i] = pipeWarm - this.pipeDC.stepLP(pipeWarm);

      // --- ITB Carbon Airbox Intake & Stressed-Member Mechanical Layer ---
      this.mechEnv *= this.cMechDec;
      const airExcite = intakeWaveSum * (0.92 + 0.48 * effLoad + 0.36 * tipIn)
        + this.flowLP * (0.16 + 0.30 * effLoad + 0.15 * engBrk);
      this.inRunner.fIn = -0.56 * this.inRunner.bOut + airExcite;
      this.jIntake.run();
      this.inPlenum.bIn = -0.76 * this.inPlenum.fOut;
      this.inRunner.write();
      this.inPlenum.write();

      const plenumWave = this.inPlenum.fOut + 0.52 * this.inRunner.fOut;
      const helmBark = this.airboxHelm.stepUnitBP(plenumWave) * (0.72 + 0.85 * effLoad + 0.48 * tipIn + 0.30 * engBrk);
      const trumpetHowl = this.airboxTrumpet.stepUnitBP(plenumWave) * (0.48 + 0.92 * effLoad + 0.58 * tb + 0.28 * spin);
      const bladeAir = this.airboxAir.stepUnitBP(wB * (0.42 + 0.58 * Math.min(2.0, Math.abs(intakeWaveSum) * 1.4)))
        * (0.28 + 0.50 * effLoad + 0.24 * tipIn);
      const mechArtic = this.mechTickF.stepUnitBP(wB * this.mechEnv) * (0.16 + 0.12 * tb) * (0.35 + 0.65 * this.overrunComb);
      const blockThrum = this.blockLowF.stepUnitBP(mechBlock * 0.62 + lashSig) * (0.36 + 0.26 * effLoad);

      const inRaw = Math.tanh((helmBark + trumpetHowl + bladeAir + mechArtic + blockThrum) * 0.58) * 1.85;
      inlet[i] = inRaw - this.inletDC.stepLP(inRaw);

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
      ];
    }
    engine = new Combustion(sampleRate);
    process(_, outputs, params) {
      this.engine.render(outputs[0][0], outputs[1][0], params.rpm, params.load, params);
      return true;
    }
  });
}
