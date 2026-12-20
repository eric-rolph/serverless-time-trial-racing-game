/**
 * AR-01 Formula 1 3.0L V10 Physical Combustion, Twin-Bank Inconel Waveguide &
 * Carbon Airbox DSP (AudioWorkletProcessor `ar01-four` + Offline/Node Test Engine).
 *
 * Acoustic architecture modeled on real Formula 1 powertrain physics:
 *   1. 10-Cylinder 72°-Bank Formula 1 V10 Slider-Crank & Wiebe Heat-Release Core:
 *      10 cylinders (firing order 1-6-5-10-2-7-3-8-4-9 across 720° with subtle
 *      0.85° bank-phase asymmetry) mapped smoothly across the sim's 900..7600 RPM
 *      envelope into true Formula 1 V10 acoustic firing speeds (~1,665 -> 17,800 RPM,
 *      yielding the iconic ~1,480 Hz 10-cylinder merge scream at redline!).
 *   2. Twin-Bank Unequal-Length 5-into-1 Inconel Digital Waveguide Exhaust:
 *      Bank A (0.365 m) & Bank B (0.392 m) 5-into-1 headers -> short Y-merge
 *      collector (0.255 m) -> straight-through thin-walled Inconel megaphone
 *      tailpipe (0.215 m). Dynamic EGT speed-of-sound c(EGT) and gas velocity U
 *      modulate fractional delays smoothly with zero pitch zipper.
 *   3. Multi-Dimensional Full-Spectrum F1 Depth & Complexity:
 *      - Deep carbon-monocoque & crankcase structural bass (75–165 Hz) driven by
 *        firing torque & bank-to-bank pulse asymmetry (felt chest weight).
 *      - Muscular 5-into-1 baritone throat (220–680 Hz) anchoring the mid-range.
 *      - Bandlimited crank-locked F1 V10 harmonic cluster (2.5x bank, 5x merge,
 *        6.25x iconic V10 major-third interval, 7.5x fifth, 10x/12.5x/15x Inconel
 *        scream) modulated by combustion COV & load for raw organic bite.
 *      - Dynamic load & tip-in metamorphosis: deep lumpy race idle -> hollow raspy
 *        exhaust-blown overrun crackles -> violent throttle tip-in bark -> soaring
 *        high-RPM harmonic shriek + subtle high-tech turbine/gear-train air shimmer.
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
const CYL_TRIM = [1.00, 0.94, 0.97, 0.91, 1.02, 0.95, 0.98, 0.90, 0.96, 0.93];
const CYL_DECAY_TRIM = [1.00, 1.03, 0.98, 1.04, 0.97, 1.02, 0.99, 1.05, 1.01, 0.98];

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

    // Rev-limiter state (strictly gated on rpm > 7420 && load > 0.25)
    this.unburned = 0;
    this.popEnergy = 0;
    this.popDecay = Math.exp(-1 / (sr * 0.0028));

    // Continuous crank & 10-cylinder V10 firing state
    this.crankDeg = EVO_DEG - 0.1; // Start right at cyl-1 EVO so initial samples respond immediately
    this.cylPrevTh = new Float64Array(N_CYL);
    this.cylP = new Float64Array(N_CYL);
    for (let c = 0; c < N_CYL; c++) {
      let th = this.crankDeg - FIRE_DEG[c];
      if (th < 0) th += CYCLE_DEG;
      this.cylPrevTh[c] = th;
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

    // Crankshaft flywheel speed ripple & 2nd-order F1 idle ECU governor
    this.crankVel = 0;
    this.govX = 0;
    this.govV = 0;
    this.govD = 0;
    this.cycleCov = 0;

    // MAP plenum filling, tip-in transient & exhaust thermal state (EGT)
    this.mapP = 0.44;
    this.slowLoad = 0.0;
    this.egt = 0.36;

    // Subtle F1 MGU-H / high-speed turbine-air acoustic edge state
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
    this.overrunPopDec = Math.exp(-1 / (sr * 0.0038));
    this.overrunBangEnv = 0;
    this.overrunBangDec = Math.exp(-1 / (sr * 0.0125));

    // Track/chassis dynamic interaction state (wheelspin hop, drivetrain lash, pit limiter, downshift auto-blip)
    this.spinSmooth = 0;
    this.lashSmooth = 0;
    this.engBrkSmooth = 0;
    this.pitLimSmooth = 0;
    this.pitLimPhase = 0;
    this.pitLimUnburned = 0;
    this.pitLimPopEnv = 0;
    this.pitLimPopDec = Math.exp(-1 / (sr * 0.0032));
    this.blipSmooth = 0;
    this.prevBlipIn = 0;
    this.blipBarkEnv = 0;
    this.blipBarkDec = Math.exp(-1 / (sr * 0.018));
    this.fireEnv = 1.0;
    this.lastIgnited = true;
    this.cFireUp = expCoeff(0.0016, sr);
    this.cFireDown = expCoeff(0.0045, sr);
    this.maj3Ph = 0.92 / TWO_PI; // Continuous phase accumulator for 12.5x half-order V10 major-third
    this.spinHopPh = 0;
    this.lashOscEnv = 0;
    this.lashOscPh = 0;
    this.prevLashIn = 0;
    this.lashDec = Math.exp(-1 / (sr * 0.048));

    // Twin-Bank Unequal-Length 5-into-1 Inconel Formula 1 Exhaust Waveguide
    // Short thin-walled F1 headers with zero heavy muffler ring with true F1 brassy projection!
    this.bankA = new WaveTube(sr, 0.365, 0.048, 0.014); // Left 5-into-1 bank (cyls 0,2,4,6,8)
    this.bankB = new WaveTube(sr, 0.392, 0.048, 0.014); // Right 5-into-1 bank (cyls 1,3,5,7,9)
    this.coll = new WaveTube(sr, 0.255, 0.064, 0.024);  // Y-merge Inconel collector
    this.tail = new WaveTube(sr, 0.215, 0.072, 0.012);  // Open straight-through megaphone tailpipe
    this.allTubes = [this.bankA, this.bankB, this.coll, this.tail];
    this.jColl = new Junction([[this.bankA, 1], [this.bankB, 1], [this.coll, 0]]);
    this.jTail = new Junction([[this.coll, 1], [this.tail, 0]]);
    this.junctions = [this.jColl, this.jTail];

    // Open tailpipe end reflection & sample-rate-invariant F1 voicing filter bank
    this.tailReflK = 1 - Math.exp(-TWO_PI * clamp(0.45 * 590 / (Math.PI * 0.072), 600, Math.min(10200, sr * 0.40)) / sr);
    this.tailLp = 0;
    this.radHP = new SVF(sr, 165, 0.65);          // Keeps deep F1 monocoque punch intact
    this.monocoqueF = new SVF(sr, 118, 1.35);     // Deep chest-thumping carbon-tub & crankcase sub-body (78–160 Hz)
    this.baritoneF = new SVF(sr, 360, 1.25);      // Muscular 5-into-1 bank baritone throat (240–640 Hz)
    this.idleBodyF = new SVF(sr, 112, 1.50);      // Angry guttural F1 race-cam idle thump
    this.idleChuffF = new SVF(sr, 560, 1.20);     // Snappy metallic race-cam idle valve bark
    this.pipeDC = new SVF(sr, 34, 0.707);
    this.jetBP = new SVF(sr, 1320, 0.88);
    this.raspBP = new SVF(sr, 1850, 1.25);        // Raw brassy Inconel exhaust snarl (1.3–3.8 kHz)
    this.screamBP = new SVF(sr, 3250, 1.20);      // Piercing high-RPM F1 titanium/Inconel scream (2.2–5.6 kHz)
    this.overrunCrackF = new SVF(sr, 820, 0.92);  // Dry crisp F1 blown-diffuser overrun crackle
    this.collectorWarmLP = new SVF(sr, 8800, 0.72);

    // Overhead Carbon-Fiber Airbox + 10-Trumpet ITB Intake Waveguide & Mechanical Layer
    this.inRunner = new WaveTube(sr, 0.185, 0.052, 0.045);
    this.inPlenum = new WaveTube(sr, 0.285, 0.098, 0.11);
    this.jIntake = new Junction([[this.inRunner, 1], [this.inPlenum, 0]]);
    this.airboxHelm = new SVF(sr, 168, 1.95);     // Deep chesty overhead carbon airbox Helmholtz bark
    this.airboxTrumpet = new SVF(sr, 940, 1.35);  // Soaring 10-trumpet velocity-stack harmonic howl
    this.airboxAir = new SVF(sr, 2150, 0.90);     // Choked throttle-butterfly intake suck
    this.mechTickF = new SVF(sr, 2950, 1.85);     // Pneumatic valvetrain & injector mechanical precision
    this.blockLowF = new SVF(sr, 122, 1.40);      // Stressed-member carbon-tub crankcase thrum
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
    this.monocoqueF.flush();
    this.baritoneF.flush();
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
    if (this.blipBarkEnv < 1e-12) this.blipBarkEnv = 0;
    if (this.lashOscEnv < 1e-12) this.lashOscEnv = 0;
    if (this.mechEnv < 1e-12) this.mechEnv = 0;
    if (this.turbSpool < 1e-12) this.turbSpool = 0;
  }

  _updateControl(revs, pedal, spin, lash, engBrk) {
    const dtC = this.ctlStride * this.invSr;
    const tb = clamp((revs - 900) / 6700, 0, 1.15);
    const idleW = (1 - smoothstep(0.02, 0.45, pedal)) * (1 - smoothstep(950, 1650, revs));

    // 1. Choked 10-butterfly ITB MAP plenum pressure & explosive tip-in transient
    const plate = (thr) => 1 - Math.cos(clamp(thr, 0, 1) * Math.PI * 0.5) + 0.014;
    const kDem = 0.24 * (revs / 7600);
    const mapAt = (thr) => {
      const x = kDem / plate(thr);
      return 1 / Math.sqrt(1 + x * x);
    };
    const m0 = mapAt(0);
    const m1 = mapAt(1);
    const mapT = mapAt(pedal);
    const plenumTau = clamp(0.95 * 60 / Math.max(450, revs), 0.0038, 0.075);
    this.mapP += (mapT - this.mapP) * (1 - Math.exp(-dtC / plenumTau));
    const effLoad = clamp((this.mapP - m0) / Math.max(1e-3, m1 - m0), 0, 1);
    this.effLoad = effLoad;

    this.slowLoad += (effLoad - this.slowLoad) * (1 - Math.exp(-dtC / 0.115));
    this.tipIn = clamp((effLoad - this.slowLoad) * 1.65, 0, 1.0);

    // Subtle F1 MGU-H / turbine aerodynamic spool envelope (rises swiftly on WOT, sighs gently on lift)
    const spoolTgt = clamp(effLoad * (0.28 + 0.72 * tb) + this.tipIn * 0.30, 0, 1);
    this.turbSpool += (spoolTgt - this.turbSpool) * (1 - Math.exp(-dtC / (spoolTgt > this.turbSpool ? 0.14 : 0.32)));

    // 2. ECU overrun lift-off chain: dashpot retard -> fuel cut -> hot-Inconel collector crackles
    const closedPedal = pedal < 0.09;
    const wantCut = closedPedal && revs > (this.overrunCutting ? 1550 : 2150);
    this.overrunCutT = wantCut ? this.overrunCutT + dtC : 0;
    this.overrunCutting = wantCut && this.overrunCutT > 0.044;
    const fuelTarget = this.overrunCutting ? 0.04 : 1.0;
    this.overrunComb += (fuelTarget - this.overrunComb) * (1 - Math.exp(-dtC / (fuelTarget < this.overrunComb ? 0.045 : 0.10)));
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

    // 3. Exhaust Gas Temperature (EGT, 0..1 ≈ 320..980 °C) -> waveguide speed of sound & gas flow
    const egtTgt = clamp(0.24 + (0.44 * effLoad + 0.24 * tb + 0.28 * retard + 0.10 * engBrk) * (0.35 + 0.65 * this.overrunComb), 0.18, 1.0);
    this.egt += (egtTgt - this.egt) * (1 - Math.exp(-dtC / (egtTgt > this.egt ? 1.3 : 3.4)));
    const cSound = Math.sqrt(1.4 * 287 * (540 + 660 * this.egt)); // ~466..694 m/s
    const flowU = 9 + (66 * tb + 26 * this.tipIn) * (0.24 + 0.76 * effLoad + 0.15 * engBrk);
    for (let i = 0; i < this.allTubes.length; i++) {
      this.allTubes[i].setSpeed(cSound, flowU, this.rate);
    }
    this.inRunner.setSpeed(346, 8 + 38 * tb * effLoad, this.rate);
    this.inPlenum.setSpeed(346, 5 + 22 * tb * effLoad, this.rate);

    // 4. 2nd-order damped ECU idle governor (organic living lumpy F1 race-cam idle!)
    if (idleW > 0.02) {
      const wn = TWO_PI * 1.15;
      const zeta = 0.32;
      const sig = 22.0;
      const rBi = this.overrunRand() * 2 - 1;
      this.govD += (-this.govD * dtC / 0.22) + sig * Math.sqrt(2 * dtC / 0.22) * 1.45 * rBi
        + 0.7 * sig * (this.cycleCov - this.govD / sig) * dtC * 3.5;
      this.govV += (wn * wn * (this.govD - this.govX) - 2 * zeta * wn * this.govV) * dtC;
      this.govX = clamp(this.govX + this.govV * dtC, -75, 75);
    } else {
      const dec = Math.exp(-dtC / 0.12);
      this.govX *= dec;
      this.govV *= dec;
      this.govD *= dec;
    }

    // 5. Radiation knee LP capped <= 10.6 kHz for tight 32–96 kHz SR-invariance
    const f1Rpm = revs * (1.85 + 0.52 * tb);
    const fCycle = f1Rpm / 120; // 720° cycle rate in Hz (~13.9 Hz idle -> ~148 Hz redline)
    const kneeHz = clamp(fCycle * (30 + 28 * effLoad + 14 * spin + 12 * this.tipIn), 480, Math.min(10400, this.rate * 0.40));
    this.gradLpK = 1 - Math.exp(-TWO_PI * kneeHz / this.rate);
    this.kFlow = 0.015 + 0.008 * tb;

    // 6. Dynamic Formula 1 exhaust / monocoque / airbox resonant filter voicing
    this.monocoqueF.tune(clamp(88 + 52 * tb + 22 * effLoad + 14 * this.tipIn, 82, 172), 1.30 + 0.25 * effLoad);
    this.baritoneF.tune(clamp(235 + 310 * tb + 115 * effLoad + 65 * this.tipIn, 210, 720), 1.25 + 0.30 * effLoad);
    this.idleBodyF.tune(clamp(104 + 28 * this.egt + 16 * tb, 96, 158), 1.50);
    this.idleChuffF.tune(clamp(460 + 280 * this.egt + 180 * tb, 400, 940), 1.20);
    const strouhalHz = clamp(0.2 * Math.max(14, flowU) / 0.068 * 5.2, 460, 3600);
    this.jetBP.tune(strouhalHz, 0.88);
    this.raspBP.tune(clamp(1380 + 2150 * tb + 580 * spin + 380 * this.tipIn, 1250, 4600), 1.25 + 0.45 * spin);
    this.screamBP.tune(clamp(2350 + 2750 * tb + 680 * effLoad + 420 * spin, 2100, 6200), 1.15);
    this.overrunCrackF.tune(clamp(680 + 540 * tb + 240 * this.egt, 680, this.pitLimSmooth > 0.25 ? 1400 : 1580), 0.90);
    this.collectorWarmLP.tune(clamp(4400 + 3600 * effLoad + 2600 * tb + 900 * spin, 3600, 10200), 0.72);

    const airboxHz = clamp(152 + 68 * tb + 32 * effLoad + 28 * this.tipIn, 138, 285);
    this.airboxHelm.tune(airboxHz, 1.85 + 0.55 * effLoad);
    this.airboxTrumpet.tune(clamp(680 + 1450 * tb + 420 * effLoad, 580, 2850), 1.30 + 0.40 * effLoad);
    this.airboxAir.tune(clamp(1650 + 1850 * tb + 740 * effLoad, 1400, 4600), 0.90);
    this.blockLowF.tune(clamp(102 + 44 * tb + 18 * effLoad, 95, 185), 1.40);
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
    const nyqLo = this.harmNyqLo;
    const nyqHi = this.harmNyqHi;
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
      this.blipSmooth += (rawBlip - this.blipSmooth) * this.cFast;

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
      const effLoad = blip > 1e-4 ? clamp(this.effLoad + 0.58 * blip * (1 - this.effLoad), 0, 1) : this.effLoad;
      const tipIn = blip > 1e-4 ? clamp(this.tipIn + 0.85 * blip, 0, 1.25) : this.tipIn;
      const combActive = Math.max(this.overrunComb, blip * 0.92, pitLim > 0.70 ? 0.35 * pitLim : 0);
      const pitChopGate = pitLim > 0.25 && (rawLoad > 0.02 || pitLim > 0.70);
      if (pitLim > 0.05) {
        const pitHz = 15.5 + 2.0 * effLoad;
        this.pitLimPhase += pitHz * invSr;
        if (this.pitLimPhase >= 1) this.pitLimPhase -= 1;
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

      // Formula 1 V10 acoustic crankshaft speed (~1,665 RPM idle -> ~17,800 RPM redline, +3.5% on auto-blip!)
      const f1Rpm = rawRpm * (1.85 + 0.52 * tb) * (1 + 0.035 * blip);
      const govW = (1 - effLoad) * idleFrac;
      const instRpm = Math.max(850, f1Rpm + this.govX * govW * 1.45 + f1Rpm * (this.crankVel + 0.016 * spinFlutter));
      const dDeg = instRpm * 6.0 * invSr;
      const dCycle = dDeg / CYCLE_DEG;
      const invDCycle = dCycle > 1e-9 ? 1 / dCycle : 0;

      // Compression drag pulls flywheel speed deviation smoothly back to zero
      const rippleBase = 0.0055 * Math.min(3.4, (1700 / Math.max(1700, f1Rpm)) ** 1.75) * (0.45 + 0.55 * (1 - effLoad));
      this.crankVel -= (rippleBase * N_CYL + 7.2 * this.crankVel) * dCycle;
      this.crankVel = clamp(this.crankVel, -0.14, 0.14);

      this.crankDeg += dDeg;
      if (this.crankDeg >= CYCLE_DEG) this.crankDeg -= CYCLE_DEG;

      // Broadband sample-rate-invariant noise sources
      const wA = this.noise() * this.srNoiseScale;
      const wB = this.noise() * this.srNoiseScale;
      this.rushLP += this.cNoiseLP * (wA - this.rushLP);
      this.flowLP += this.cNoiseLP * (wB - this.flowLP);

      // Step waveguide reads FIRST so bank back-pressures are fresh for cylinder blowdown
      const tubes = this.allTubes;
      for (let t = 0; t < tubes.length; t++) tubes[t].read();
      this.inRunner.read();
      this.inPlenum.read();

      let bankADrive = 0;
      let bankBDrive = 0;
      let bankAOpen = 0;
      let bankBOpen = 0;
      let intakeWaveSum = 0;
      let idleExcite = 0;
      let mechBlock = 0;
      const hotPipe = smoothstep(0.24, 0.56, this.egt);
      const gradK = this.gradLpK;
      const bankABack = this.bankA.bOut;
      const bankBBack = this.bankB.bOut;

      // Per-cylinder physical cycle step across all 10 V10 cylinders (Bank A even, Bank B odd)
      for (let c = 0; c < N_CYL; c++) {
        let th = this.crankDeg - FIRE_DEG[c];
        if (th < 0) th += CYCLE_DEG;
        const prevTh = this.cylPrevTh[c];
        this.cylPrevTh[c] = th;

        // Detect crossing EVO -> arm exhaust blowdown & combustion pressure-gradient pulse
        const crossedEvo = (prevTh < EVO_DEG && th >= EVO_DEG);
        if (crossedEvo) {
          // --- STRICT REV-LIMITER CONTRACT (rpm > 7420 && load > 0.25) ---
          let ignited = true;
          if (rawRpm > 7420 && rawLoad > 0.25) {
            const rT = Math.min(1, (rawRpm - 7420) / 70);
            const softRamp = rT * rT * (3 - 2 * rT);
            const loadGate = Math.min(1, (rawLoad - 0.25) / 0.45);
            const hardRamp = rawRpm >= 7490 ? Math.min(1, (rawRpm - 7490) / 110) : 0;
            const cutProb = (0.48 * softRamp + 0.16 * hardRamp) * loadGate;
            if (this.cutRand() < cutProb) {
              ignited = false;
              this.unburned = Math.min(2.4, this.unburned + 0.52 + 0.24 * rawLoad);
            }
          } else if (this.unburned > 0) {
            this.unburned *= 0.4;
            if (this.unburned < 0.05) this.unburned = 0;
          }

          // Asymmetric 15.5–17.5 Hz half-bank/full-bank pit-lane speed-limiter staccato (strictly isolated from cutSeed!)
          if (ignited && pitChopGate) {
            const fullCutWin = 0.36 * pitLim;
            const halfCutWin = 0.56 * pitLim;
            if (this.pitLimPhase < fullCutWin || (this.pitLimPhase < halfCutWin && (c & 1) !== 0)) {
              ignited = false;
              this.pitLimUnburned = Math.min(1.65, this.pitLimUnburned + 0.44 + 0.24 * Math.max(rawLoad, pitLim * 0.5));
            }
          }
          this.lastIgnited = ignited;

          // Cycle-to-cycle combustion scatter (angry lumpy race idle, razor-tight at 18k WOT)
          const covScale = 0.048 + 0.18 * idleFrac + 0.09 * (1 - effLoad);
          const jitter = this.noise() * covScale;
          const residBoost = 1 - 0.14 * this.cylResid[c];
          const cylStr = CYL_TRIM[c] * clamp((1 + jitter) * residBoost, 0.48, 1.48);
          this.cycleCov = jitter;
          this.cylResid[c] = clamp(0.45 * this.cylResid[c] - 0.35 * jitter, -0.5, 0.5);

          // Idle burns real fuel; closed-throttle decel cuts fuel for dramatic dynamic contrast!
          const activeBurn = ignited ? Math.max(idleFrac * 0.50, combActive) : 0;
          const fuelCharge = clamp(activeBurn * (0.24 + 0.76 * effLoad + 0.36 * tipIn), 0, 1.5);
          const sparkStart = -20 + 10 * (1 - effLoad) - 10 * tb + (this.overrunCutting ? 18 : 0);
          const burnDur = 40 + 16 * (1 - effLoad) - 8 * tb;
          const burnP = wiebePressure(sparkStart, burnDur);
          const mapBar = 0.34 + 0.88 * this.mapP;
          this.cylP[c] = mapBar * (MOTORED_RATIO + fuelCharge * 12.2 * burnP * cylStr);
          this.cylOpen[c] = 1;

          // Arm crank-phase Gaussian-onset blowdown pulse (sharp, RPM-tracking F1 orders!)
          const hard = clamp(effLoad * 0.90 + tipIn * 0.60 + spin * 0.34, 0, 1.45);
          this.pActive[c] = 1;
          this.pU[c] = Math.max(0, (th - EVO_DEG) / CYCLE_DEG);
          this.pTs[c] = this.pU[c] / Math.max(6, instRpm / 120);
          this.pPrev[c] = 0;
          if (ignited) {
            const coastPump = (1 - activeBurn) * (0.18 + 0.12 * engBrk);
            // Wide dynamic range: lean raspy coast (0.20) -> thunderous WOT + tip-in explosion (1.55)!
            const loadEnv = 0.22 + 0.96 * effLoad + 0.44 * tipIn + 0.22 * spin + 0.36 * idleFrac;
            this.pAmp[c] = cylStr * loadEnv * (coastPump + (0.36 + 0.64 * activeBurn));
            this.pA[c] = (34 + 54 * hard + 18 * tb) * (0.94 + 0.12 * CYL_TRIM[c]);
            this.pB[c] = (18.5 - 4.2 * hard) * CYL_DECAY_TRIM[c];
            this.crankVel += rippleBase * cylStr * (0.72 + 0.48 * effLoad);
            this.mechEnv = Math.min(1.5, this.mechEnv + 0.56 * cylStr);

            // Rev-limiter afterfire light-off in hot Inconel collector
            if (this.unburned > 0.32) {
              const popScale = Math.min(1.55, this.unburned * (0.50 + 0.44 * this.cutRand()));
              this.popEnergy = Math.min(1.95, this.popEnergy + popScale);
              this.unburned = 0;
            }
            // Rhythmic dry Inconel collector relight pop on pit-limiter recovery
            if (this.pitLimUnburned > 0.22) {
              this.pitLimPopEnv = Math.min(1.45, this.pitLimPopEnv + this.pitLimUnburned * 0.68);
              this.pitLimUnburned = 0;
            }
          } else {
            this.pAmp[c] = cylStr * 0.12;
            this.pA[c] = 22;
            this.pB[c] = 19;
            this.crankVel += rippleBase * 0.20;
          }

          // F1 blown-diffuser overrun fuel-film collector crackle clusters (isolated from cutSeed!)
          if (rawLoad < 0.10 && rawRpm > 2200 && hotPipe > 0.08 && (this.overrunFuelAcc > 0.032 || engBrk > 0.15)) {
            const crackleProb = clamp(
              hotPipe * (0.025 + 0.14 * this.overrunFuelAcc + 0.10 * engBrk) * (1 + 1.65 * this.overrunPopChain),
              0, 0.56
            );
            if (this.overrunRand() < crackleProb) {
              this.overrunFuelAcc *= 0.84;
              const pAmp = (0.52 + 0.48 * this.overrunRand()) * (0.68 + 0.32 * tb) * (0.78 + 0.42 * this.overrunPopChain);
              this.overrunPopEnv = Math.min(1.55, this.overrunPopEnv + pAmp);
              if (this.overrunRand() < 0.26 + 0.22 * engBrk) {
                this.overrunBangEnv = Math.min(1.30, this.overrunBangEnv + pAmp * 0.80);
              }
              this.overrunPopChain = Math.min(1.0, this.overrunPopChain + 0.40);
            } else {
              this.overrunPopChain *= 0.64;
            }
          } else {
            this.overrunPopChain *= 0.58;
          }
        }

        // Detect crossing IVO -> arm crank-locked 10-trumpet ITB intake suction pulse
        if (prevTh < IVO_DEG && th >= IVO_DEG) {
          this.inActive[c] = 1;
          this.inU[c] = Math.max(0, (th - IVO_DEG) / CYCLE_DEG);
          this.inTs[c] = this.inU[c] / Math.max(6, instRpm / 120);
          this.inPrev[c] = 0;
          this.inAmp[c] = CYL_TRIM[c] * (0.28 + 0.92 * effLoad + 0.52 * tipIn + 0.22 * engBrk);
        }

        // Smooth linear-interpolated cam & volume table lookup
        const idxF = (th / CYCLE_DEG) * TABLE_N;
        const idx0 = idxF >= TABLE_N ? TABLE_N - 1 : (idxF | 0);
        const frac = idxF - idx0;
        const exLift = EX_LIFT_TAB[idx0] + frac * (EX_LIFT_TAB[idx0 + 1] - EX_LIFT_TAB[idx0]);
        const inLift = IN_LIFT_TAB[idx0] + frac * (IN_LIFT_TAB[idx0 + 1] - IN_LIFT_TAB[idx0]);
        const isBankB = (c & 1) !== 0;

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
            gradEx = this.pGradLP[c] * 0.0155;
            idleExcite += pVal * CYL_TRIM[c];
            mechBlock += pVal;
            this.pU[c] = u + dCycle;
            this.pTs[c] = ts + invSr;
          }
        } else {
          this.pGradLP[c] *= cGradIdle;
          gradEx = this.pGradLP[c] * 0.0155;
        }

        const portDrive = qEx * (0.88 + 0.42 * effLoad)
          + gradEx * (0.95 + 0.58 * effLoad + 0.36 * tipIn) * (1 + 0.28 * this.rushLP);
        if (isBankB) {
          bankBDrive += portDrive;
          bankBOpen += exLift;
        } else {
          bankADrive += portDrive;
          bankAOpen += exLift;
        }

        // Evaluate crank-locked 10-trumpet intake suction pulse + geometric piston draw
        let gradIn = 0;
        if (this.inActive[c]) {
          const u = this.inU[c];
          const ts = this.inTs[c];
          if (u > 0.50 || 16 * u > 9) {
            this.inActive[c] = 0;
            this.inPrev[c] = 0;
          } else {
            const on = 1 - Math.exp(-(ts * ts) * invOnset2);
            const inVal = this.inAmp[c] * on * (1 - Math.exp(-32 * u)) * Math.exp(-15.5 * u);
            const gRaw = (inVal - this.inPrev[c]) * invDCycle;
            this.inPrev[c] = inVal;
            this.inGradLP[c] += gradK * (gRaw - this.inGradLP[c]);
            gradIn = this.inGradLP[c] * 0.0165;
            this.inU[c] = u + dCycle;
            this.inTs[c] = ts + invSr;
          }
        } else {
          this.inGradLP[c] *= cGradIdle;
          gradIn = this.inGradLP[c] * 0.0165;
        }
        const dvIn = inLift > 1e-4 ? Math.max(0, DVOL_TAB[idx0] + frac * (DVOL_TAB[idx0 + 1] - DVOL_TAB[idx0])) * inLift : 0;
        intakeWaveSum += gradIn * (0.95 + 0.34 * this.flowLP) + dvIn * CYL_TRIM[c] * (1.35 + 2.65 * effLoad + 1.45 * tipIn);
      }

      // Feed twin 5-into-1 Inconel header banks (impedance reflection tracks aggregate bank open valve area)
      const aOpenA = Math.min(1.6, bankAOpen * 0.38);
      const aOpenB = Math.min(1.6, bankBOpen * 0.38);
      this.bankA.fIn = ((1 - aOpenA) / (1 + aOpenA)) * bankABack + bankADrive;
      this.bankB.fIn = ((1 - aOpenB) / (1 + aOpenB)) * bankBBack + bankBDrive;

      // Update physical cylinder-firing envelope (fast rise on fire, 4.5 ms drop toward 0.16 on ignition cut)
      if (this.lastIgnited) {
        this.fireEnv += (1.0 - this.fireEnv) * this.cFireUp;
      } else {
        this.fireEnv += (0.16 - this.fireEnv) * this.cFireDown;
      }
      const fireMod = 0.22 + 0.78 * this.fireEnv;

      // Collector excitations: rev-limiter afterfire + pit-limiter relight + overrun crackles + downshift auto-blip bark
      this.popEnergy *= this.popDecay;
      const limCrack = this.popEnergy > 1e-4
        ? this.popEnergy * (0.64 + 0.46 * (wA * 0.5)) * 0.96 : 0;

      this.overrunPopEnv *= this.overrunPopDec;
      this.overrunBangEnv *= this.overrunBangDec;
      this.pitLimPopEnv *= this.pitLimPopDec;
      this.blipBarkEnv *= this.blipBarkDec;
      const pitLimRaw = this.pitLimPopEnv > 1e-4
        ? this.pitLimPopEnv * (0.58 + 0.42 * wA) * 0.86 : 0;
      const blipBarkRaw = this.blipBarkEnv > 1e-4
        ? this.blipBarkEnv * (0.55 + 0.45 * wA) * (0.65 + 0.35 * tb) * 0.92 : 0;
      const overrunRaw = (this.overrunPopEnv > 1e-4 ? this.overrunPopEnv * (0.52 + 0.48 * wA) * 0.84 : 0)
        + (this.overrunBangEnv > 1e-4 ? this.overrunBangEnv * (0.65 + 0.35 * wA) * 0.56 : 0)
        + pitLimRaw + blipBarkRaw;
      const overrunCrack = this.overrunCrackF.stepUnitBP(overrunRaw) * 1.55;

      let lashSig = 0;
      if (this.lashOscEnv > 1e-4) {
        this.lashOscEnv *= this.lashDec;
        this.lashOscPh += (118 + 52 * tb) * invSr;
        if (this.lashOscPh >= 1) this.lashOscPh -= 1;
        lashSig = this.lashOscEnv * Math.sin(TWO_PI * this.lashOscPh) * 0.38;
      }

      // Inject broadband turbulent port gas + collector pops + lash shock into Y-merge collector
      const turbJet = this.jetBP.stepUnitBP(wA) * (0.14 + 0.28 * effLoad + 0.24 * tb + 0.14 * engBrk);
      this.jColl.src = limCrack + overrunCrack + turbJet * 0.34 + lashSig * 0.52;

      // Run twin-bank 5-into-1 scattering junctions
      const js = this.junctions;
      for (let j = 0; j < js.length; j++) js[j].run();

      // Open Inconel megaphone tailpipe boundary: frequency-dependent reflection + far-field radiation
      const tailTube = this.tail;
      this.tailLp += (tailTube.fOut - this.tailLp) * this.tailReflK;
      tailTube.bIn = -0.90 * this.tailLp;
      const tailVel = tailTube.fOut - tailTube.bIn;

      // Write all exhaust waveguide delay lines
      for (let t = 0; t < tubes.length; t++) tubes[t].write();

      // ---------------------------------------------------------------------
      // Multi-Dimensional Formula 1 V10 Acoustic Layering:
      //   1. Physical twin-bank Inconel waveguide wave (radOut)
      //   2. Deep chest-thumping carbon-monocoque & crankcase body (78–172 Hz)
      //   3. Muscular 5-into-1 baritone throat (220–680 Hz)
      //   4. Crank-locked bandlimited F1 V10 harmonic chord (2.5x bank, 5x merge,
      //      6.25x iconic V10 major-third, 7.5x fifth, 10x/12.5x/15x Inconel scream)
      //   5. Subtle modern F1 MGU-H / turbine aerodynamic shimmer
      // ---------------------------------------------------------------------
      const radLP = this.radHP.stepLP(tailVel);
      const radOut = tailVel * 1.06 - radLP * 0.52;
      const bankDiff = bankADrive - bankBDrive;

      // Deep physical monocoque/crankcase bass weight & Mach-0.7 exhaust jet rumble
      // Driven by real crank sub-orders (1x cycle 75-148 Hz, 2x cycle 150-296 Hz, 3x cycle 225-444 Hz)
      // + combustion-pulsed broadband gas turbulence -> genuine chest-thumping F1 depth at ALL RPMs!
      const fCycleNow = instRpm / 120; // 720° crank cycle Hz (~13.9..148 Hz)
      const cycRad = this.crankDeg * (TWO_PI / CYCLE_DEG);
      // Continuous phase accumulator for 12.5x half-order V10 major-third (zero 180° wrap flip!)
      this.maj3Ph += fCycleNow * 12.5 * invSr;
      if (this.maj3Ph >= 1) this.maj3Ph -= Math.floor(this.maj3Ph);
      const roughMod = 1 + 0.22 * this.rushLP + 0.16 * this.cycleCov;
      const wotSing = (0.04 + 0.62 * effLoad + 0.38 * tipIn + 0.24 * spin) * (0.40 + 0.60 * combActive) * fireMod;
      const hiRevBloom = smoothstep(0.16, 0.88, tb);
      const bandGate = (hz) => (hz <= nyqLo ? 1 : hz >= nyqHi ? 0 : 1 - (hz - nyqLo) / (nyqHi - nyqLo));

      const crankPulse = 0.65 + 0.35 * Math.sin(5 * cycRad);
      const subCrank = (Math.sin(cycRad + 0.2) * 0.56 + Math.sin(2 * cycRad + 0.7) * 0.46 + Math.sin(3 * cycRad + 1.1) * 0.30)
        * (0.08 + 0.58 * effLoad + 0.36 * tipIn + 0.14 * spin) * (0.35 + 0.65 * combActive) * (1 - 0.45 * idleFrac);
      const jetSub = (wA * 0.42 + this.rushLP * 0.58) * crankPulse * (0.16 + 0.52 * effLoad + 0.32 * tb + 0.24 * tipIn);
      const monocoqueSub = this.monocoqueF.stepUnitBP(
        mechBlock * 0.24 + bankDiff * 0.36 + tailVel * 0.40 + idleExcite * 0.30 + subCrank * 0.85 + jetSub * 0.58
      ) * (0.76 * idleFrac + (0.30 + 0.66 * effLoad + 0.38 * tipIn + 0.18 * spin) * (1 - 0.38 * idleFrac)) * (0.15 + 0.85 * this.fireEnv);

      // Muscular 5-into-1 bank baritone growl (220-760 Hz) anchoring the screaming V10 upper harmonics
      const bankGrowl = (Math.sin(4 * cycRad + 0.4) * 0.32 + Math.sin(5 * cycRad) * 0.66 + Math.sin(6 * cycRad + 1.3) * 0.24)
        * wotSing * roughMod * (1 - 0.45 * idleFrac);
      const baritoneRoar = this.baritoneF.stepUnitBP(
        radOut * 0.86 + bankDiff * 0.42 + bankGrowl * 0.88 + jetSub * 0.42
      ) * (0.22 + 0.74 * effLoad + 0.36 * tipIn + 0.22 * tb) * fireMod;

      // Crank-locked bandlimited F1 V10 musical harmonic projection (modulated by real combustion scatter!)
      const fBank = fCycleNow * 5;      // 2.5x crank = 5-cyl bank fundamental (70 -> 740 Hz)
      const fMerge = fCycleNow * 10;    // 5.0x crank = 10-cyl V10 merge scream (140 -> 1480 Hz)
      const fMaj3 = fCycleNow * 12.5;   // 6.25x crank = iconic V10 major-third interval (175 -> 1850 Hz)
      const fFifth = fCycleNow * 15;    // 7.5x crank = brassy perfect fifth (210 -> 2220 Hz)
      const fOct = fCycleNow * 20;      // 10.0x crank = screaming octave (280 -> 2960 Hz)
      const fHi3 = fCycleNow * 25;      // 12.5x crank = razor upper major third (350 -> 3700 Hz)
      const fInconel = fCycleNow * 30;  // 15.0x crank = sparkling Inconel shimmer (420 -> 4440 Hz)

      let v10Chord = 0;
      if (wotSing > 1e-4) {
        v10Chord += Math.sin(5 * cycRad) * 0.50 * bandGate(fBank);
        v10Chord += Math.sin(10 * cycRad + 0.35) * (0.64 + 0.38 * hiRevBloom) * bandGate(fMerge);
        v10Chord += Math.sin(TWO_PI * this.maj3Ph) * (0.24 + 0.26 * hiRevBloom) * bandGate(fMaj3);
        v10Chord += Math.sin(15 * cycRad + 1.54) * (0.28 + 0.28 * hiRevBloom) * bandGate(fFifth);
        v10Chord += Math.sin(20 * cycRad + 2.18) * (0.18 + 0.26 * hiRevBloom) * bandGate(fOct);
        v10Chord += Math.sin(25 * cycRad + 0.48) * (0.08 + 0.16 * hiRevBloom) * bandGate(fHi3);
        v10Chord += Math.sin(30 * cycRad + 1.85) * (0.05 + 0.12 * hiRevBloom) * bandGate(fInconel);
        v10Chord *= wotSing * roughMod * (1 - 0.58 * idleFrac);
      }

      // Subtle modern F1 MGU-H / high-speed turbine aerodynamic edge (cleanly bandlimited)
      let turbEdge = 0;
      if (this.turbSpool > 0.04) {
        const tHz = clamp(1650 + 3150 * tb + 850 * this.turbSpool, 1600, nyqLo);
        this.turbPhase += tHz * invSr;
        if (this.turbPhase >= 1) this.turbPhase -= 1;
        turbEdge = (Math.sin(TWO_PI * this.turbPhase) * 0.72 + Math.sin(TWO_PI * 2 * this.turbPhase) * 0.22 * bandGate(tHz * 2))
          * this.turbSpool * smoothstep(0.18, 0.85, tb) * 0.11 * (0.85 + 0.15 * this.rushLP);
      }

      const idleThump = this.idleBodyF.stepUnitBP(idleExcite * (0.72 + 0.38 * this.rushLP) + tailTube.fOut * 0.45)
        * (0.98 * idleFrac + 0.10 * (1 - idleFrac) * (0.30 + 0.70 * effLoad));
      const idleChuff = this.idleChuffF.stepUnitBP((wA * 0.52 + this.rushLP * 0.48) * (0.42 + 0.75 * idleExcite))
        * (0.46 * idleFrac);
      const raspLayer = this.raspBP.stepUnitBP(radOut + v10Chord * 0.55)
        * (0.14 + 0.54 * effLoad + 0.42 * tb + 0.46 * spin + 0.34 * tipIn) * fireMod;
      const screamLayer = this.screamBP.stepUnitBP(radOut + v10Chord * 0.75 + Math.tanh((radOut + v10Chord) * 1.65) * 0.42)
        * (0.08 + 0.56 * effLoad + 0.40 * spin + 0.30 * tipIn) * smoothstep(0.22, 0.90, tb) * fireMod;
      const coastHollow = (1 - effLoad) * (0.12 + 0.20 * engBrk) * radOut;
      const tailJet = turbJet * (0.24 + 0.44 * effLoad + 0.30 * tb);

      // Rich dynamic collector saturation with generous headroom so WOT explodes over coast!
      const pipePre = (radOut * (0.44 + 0.62 * effLoad + 0.42 * tb + 0.34 * idleFrac)
        + monocoqueSub + baritoneRoar + v10Chord + turbEdge
        + idleThump + idleChuff + raspLayer + screamLayer + tailJet + coastHollow
        + limCrack * 0.68 + overrunCrack * 0.66 + lashSig * 0.48)
        * (1 + 0.16 * spinFlutter);
      const pipeShaped = Math.tanh(pipePre * (0.30 + 0.14 * effLoad) + 0.024 * pipePre * pipePre) * 2.85;
      const pipeWarm = this.collectorWarmLP.stepLP(pipeShaped);
      pipe[i] = pipeWarm - this.pipeDC.stepLP(pipeWarm);

      // --- Overhead Carbon-Fiber Airbox & 10-Trumpet ITB Mechanical Layer (`inlet`) ---
      this.mechEnv *= this.cMechDec;
      const airExcite = intakeWaveSum * (0.94 + 0.58 * effLoad + 0.44 * tipIn)
        + this.flowLP * (0.14 + 0.32 * effLoad + 0.16 * engBrk);
      this.inRunner.fIn = -0.54 * this.inRunner.bOut + airExcite;
      this.jIntake.run();
      this.inPlenum.bIn = -0.74 * this.inPlenum.fOut;
      this.inRunner.write();
      this.inPlenum.write();

      const plenumWave = this.inPlenum.fOut + 0.54 * this.inRunner.fOut;
      const helmBark = this.airboxHelm.stepUnitBP(plenumWave + monocoqueSub * 0.36 + subCrank * 0.42)
        * (0.78 + 0.96 * effLoad + 0.56 * tipIn + 0.32 * engBrk);
      const trumpetHowl = this.airboxTrumpet.stepUnitBP(plenumWave + v10Chord * 0.68 + bankGrowl * 0.42)
        * (0.48 + 1.15 * effLoad + 0.72 * tb + 0.36 * spin);
      const bladeAir = this.airboxAir.stepUnitBP(wB * (0.40 + 0.60 * Math.min(2.0, Math.abs(intakeWaveSum) * 1.4)))
        * (0.28 + 0.54 * effLoad + 0.28 * tipIn);
      const mechArtic = this.mechTickF.stepUnitBP(wB * this.mechEnv) * (0.18 + 0.16 * tb) * (0.35 + 0.65 * this.overrunComb);
      const blockThrum = this.blockLowF.stepUnitBP(mechBlock * 0.38 + lashSig + bankDiff * 0.22 + subCrank * 0.55)
        * (0.46 + 0.46 * effLoad + 0.28 * tipIn);

      const inRaw = Math.tanh((helmBark + trumpetHowl + bladeAir + mechArtic + blockThrum + turbEdge * 0.65) * 0.46) * 2.15;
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
