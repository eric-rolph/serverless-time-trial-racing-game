/**
 * AR-01 2024–2026 Formula 1 1.6L 90° V6 Turbo-Hybrid Power Unit Physical DSP
 * (AudioWorkletProcessor `ar01-four` + Offline/Node Test Engine).
 *
 * Acoustic architecture modeled on real 2024–2026 Formula 1 Power Units
 * (Ferrari 066/12–16, Mercedes-AMG M15–17, Honda RBPT H002–RA626H, 2026 RBPT-Ford DM01,
 * 2026 Audi AFR 26 — 2026 MGU-H-free raw exhaust + 350 kW MGU-K 50/50 hybrid architecture):
 *   1. 6-Cylinder 90° V6 Slider-Crank & Wiebe Heat-Release Core (1-4-3-6-2-5):
 *      6 cylinders with +1.6° bank-collector stagger mapped across the sim's 900..7600 RPM
 *      envelope into authentic 2024–2026 F1 V6 firing speeds (4,050 RPM urgent idle ->
 *      13,700 RPM race shift peak, ~14,200 RPM redline), exciting true 1.5x, 3.0x primary
 *      (202..685 Hz), 4.5x, 6.0x, and 9.0x V6 orders.
 *   2. 6 Unequal 3-into-1 Titanium/Inconel Primaries -> Turbine Volute -> Center Tailpipe:
 *      6 individual primary runners (Bank A: 0.295..0.312 m, Bank B: 0.318..0.336 m) ->
 *      twin 3-into-1 log banks -> pressurized turbine scroll/volute -> center tailpipe.
 *      Dynamic EGT speed-of-sound c(EGT) and gas velocity U modulate fractional delays.
 *   3. Physical Turbocharger (Spool Inertia 24k–125k RPM, Compressor BPF Whistle,
 *      Lift-Off Screamer-Pipe Wastegate Crack/Dump & 2026 Compressor Surge Flutter):
 *      Asymmetric MGU-H-free spool inertia drives boost charge density, hybrid airflow-
 *      resonator + turbulence-AM compressor blade-pass whistle (2.2–6.5 kHz), wastegate
 *      bypass crack/dump hiss, and damped 20–24 Hz compressor flutter on rapid throttle lifts.
 *   4. 2026 350 kW MGU-K Electric Powertrain & SiC Inverter (Output 2 `aux`):
 *      - Deployment whine + SiC PWM inverter carrier under acceleration with 2026 top-speed
 *        super-clipping taper above ~240–310 km/h.
 *      - Dramatic descending rear-axle regenerative braking howl under braking/engine-brake.
 *   5. Off-Throttle 3-of-6 Cylinder Deactivation (Honda/RBPT Decel Growl) & 2026 Anti-Lag:
 *      Asymmetric 3-of-6 retarded firing on closed-throttle deceleration excites guttural
 *      0.5x/1.0x/1.5x half-order chest rumble + anti-lag exhaust pops that keep turbo spooled.
 *   6. Subtle Micro-Mechanicals & Pressurized Carbon-Fiber Snorkel Airbox (`inlet` & `aux`):
 *      - 500-bar piezo direct fuel injection rapid metallic ticks (3.4 + 5.9 kHz).
 *      - Pneumatic nitrogen valve-return seat clicks & regulated bleed chatter/hiss.
 *      - Pressurized overhead carbon snorkel induction (`inlet`, gated cleanly by audio.js).
 *      - Synchronized ragged 15–17.5 Hz F1 pit-lane speed limiter across pipe, inlet & aux.
 *   7. 3-Output AudioWorklet (`[pipe, inlet, aux]`):
 *      Output 2 (`aux`) carries always-alive turbo whistle/flutter, MGU-K deploy/regen,
 *      500-bar GDI ticks, and pneumatic valvetrain even at throttle = 0 (idle & braking).
 *      100% bit-exact across 128-sample quanta, sample-rate invariant across 32–96 kHz,
 *      zero per-sample allocations, denormal-safe, and NaN-proof.
 */

const TWO_PI = Math.PI * 2;
const DEG = Math.PI / 180;
const CYCLE_DEG = 720;
const TABLE_N = 720; // 1° resolution with linear interpolation (zero RPM-sweep buzz)
const ONSET_S = 56e-6; // 56 µs Gaussian onset prevents step aliasing on firing gradient

// 6-cylinder 90° V6 Formula 1 firing angles (1-4-3-6-2-5, Bank A even / Bank B odd).
// +1.6° 90° V-bank collector phase asymmetry organically excites 1.5x, 3.0x, 4.5x, 6.0x & 9.0x orders.
const N_CYL = 6;
const FIRE_DEG = [0, 121.6, 240, 361.6, 480, 601.6];
const CYL_TRIM = [1.06, 0.90, 0.98, 0.87, 1.04, 0.92];
const CYL_DECAY_TRIM = [1.00, 1.04, 0.98, 1.05, 0.99, 1.03];
// Compact 3-into-1 unequal titanium/Inconel primaries (Bank A even, Bank B odd)
const PRIM_LEN = [0.295, 0.318, 0.312, 0.336, 0.304, 0.326];
// Physical 90° V6 crank-throw bulkhead & snorkel coupling (balanced 1.5x + 3.0x sub-chest!)
const MONO_COUPLE = [0.92, -0.35, -0.72, 0.28, 0.64, -0.84];
const STACK_COUPLE = [0.95, -0.25, -0.68, 0.32, 0.58, -0.88];
// Asymmetric 3-of-6 off-throttle cylinder-deactivation mask (Honda/RBPT half-order growl):
// Cyls 0, 2, 5 fire heavily retarded (240° / 361.6° / 118.4° irregular gaps -> gritty 0.5x/1.0x/1.5x rumble!)
const DEACT_FIRE = [1, 0, 1, 0, 0, 1];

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
// Precomputed 2024–2026 F1 1.6L V6 Slider-Crank, Pneumatic Cam & Wiebe Tables
// Shared read-only across all Combustion instances (zero per-instance alloc).
// ---------------------------------------------------------------------------
const EVO_DEG = 126; // Turbo F1 exhaust valve opening (° ATDC firing)
const EV_DUR = 258;  // Pneumatic turbo exhaust cam duration (°)
const IVO_DEG = 342; // Tighter-overlap turbo F1 intake valve opening (° ATDC firing)
const IV_DUR = 254;  // Pneumatic turbo intake cam duration (°)
const EVC_DEG = EVO_DEG + EV_DUR;            // 384° — exhaust valve seat closure
const IVC_DEG = (IVO_DEG + IV_DUR) % CYCLE_DEG; // 596° — intake valve seat closure
const GDI_DEG = 346; // 500-bar piezo direct-injection high-pressure pulse timing (°)
const GAMMA = 1.32;  // Hot exhaust gas polytropic exponent

const VOL_TAB = new Float32Array(TABLE_N + 1);
const DVOL_TAB = new Float32Array(TABLE_N + 1);
const EX_LIFT_TAB = new Float32Array(TABLE_N + 1);
const IN_LIFT_TAB = new Float32Array(TABLE_N + 1);
const BURN_TAB = new Float32Array(13 * 7); // start [-30..+30° step 5] × dur [30..90° step 10]

const V_EVO = (() => {
  // 2026 FIA 1.6L V6 geometry (80 mm bore, 53.0 mm stroke, 104.0 mm titanium con-rod, 16.0:1 CR)
  const stroke = 53.0;
  const rod = 104.0;
  const r = stroke * 0.5;
  const cr = 16.0;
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

const V_IVC = VOL_TAB[Math.round((IVC_DEG / CYCLE_DEG) * TABLE_N)];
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
    this.nyq = Math.min(11200, rate * 0.41);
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
    const fc = clamp(6800 * (this.diam / 0.052) / Math.sqrt(1 + this.len), 800, Math.min(10200, rate * 0.40));
    this.k = 1 - Math.exp(-TWO_PI * fc * (1 - this.lossy) / rate);
    this.g = Math.exp(-0.028 * this.len / Math.max(0.02, this.diam) * 0.048) * (1 - 0.14 * this.lossy);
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
    const fc = clamp(8200 / Math.sqrt(1 + this.len), 1400, Math.min(10200, rate * 0.40));
    this.k = 1 - Math.exp(-TWO_PI * fc / rate);
    this.g = Math.exp(-0.024 * this.len);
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
// AR-01 2024–2026 Formula 1 1.6L 90° V6 Turbo-Hybrid Power Unit
// ---------------------------------------------------------------------------
export class Combustion {
  constructor(rate = 48000) {
    const sr = Number.isFinite(rate) && rate >= 8000 && rate <= 192000 ? rate : 48000;
    this.rate = sr;
    this.invSr = 1 / sr;
    this.srNoiseScale = Math.sqrt(sr / 48000);
    // Strict upper bandlimit ceiling <= 10.2 kHz so 32–96 kHz renders match tightly
    this.harmNyqHi = Math.min(10200, sr * 0.39);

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

    // Continuous crank & 6-cylinder 90° V6 firing state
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
      this.cylP[c] = c === 0 ? 2.2 : 1.0;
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

    // 6-cylinder pressurized carbon-snorkel intake suction pulse state
    this.inActive = new Uint8Array(N_CYL);
    this.inAmp = new Float64Array(N_CYL);
    this.inU = new Float64Array(N_CYL);
    this.inTs = new Float64Array(N_CYL);
    this.inPrev = new Float64Array(N_CYL);
    this.inGradLP = new Float64Array(N_CYL);

    // Crankshaft flywheel speed ripple, torsional driveline compliance & 2nd-order F1 idle governor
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
    this.prevPlateCtl = 0.0;
    this.slowLoad = 0.0;
    this.egt = 0.38;
    this.egtRatio = 1.0;

    // Physical 2026 MGU-H-Free Turbocharger State (24k -> 125k RPM shaft inertia, boost, wastegate & surge)
    this.turbRpm = 26000;
    this.turbSpool = 0;
    this.boostBar = 0;
    this.turbPhase = 0;
    this.turbPhase2 = 0;
    this.wgCrackEnv = 0;
    this.wgCrackDec = Math.exp(-1 / (sr * 0.042));
    this.wgDumpEnv = 0;
    this.wgDumpDec = Math.exp(-1 / (sr * 0.165));
    this.surgeEnv = 0;
    this.surgeDec = Math.exp(-1 / (sr * 0.145));
    this.surgePh = 0;
    this.surgeHz = 21.5;
    this.wgLiftCool = 0;

    // 2026 350 kW MGU-K Electric Powertrain & SiC Inverter State (Deploy + Super-Clipping + Rear-Axle Regen)
    this.mgukPh1 = 0;
    this.mgukPh2 = 0;
    this.mgukCarPh = 0;
    this.regenPh1 = 0;
    this.regenPh2 = 0;
    this.regenCarPh = 0;
    this.deploySmooth = 0;
    this.regenSmooth = 0;
    this.superClipSmooth = 0;

    // 500-bar Piezo Direct Fuel Injection & Pneumatic Nitrogen Valve-Return Mechanical Impulses
    this.gdiEnv = 0;
    this.gdiDec = Math.exp(-1 / (sr * 0.00034));
    this.valveEnv = 0;
    this.valveDec = Math.exp(-1 / (sr * 0.00050));

    // ECU overrun deceleration & 3-of-6 Honda-RBPT cylinder-deactivation chain (isolated from cutSeed!)
    this.overrunCutT = 0;
    this.overrunCutting = false;
    this.overrunComb = 1;
    this.overrunFilm = 0.30;
    this.overrunFuelAcc = 0;
    this.overrunPopEnv = 0;
    this.overrunPopChain = 0;
    this.overrunPopDec = Math.exp(-1 / (sr * 0.0026));
    this.overrunBangEnv = 0;
    this.overrunBangDec = Math.exp(-1 / (sr * 0.0085));
    this.deactBlend = 0;

    // Track/chassis dynamic interaction state (wheelspin hop, drivetrain lash, pit limiter, auto-blip, upshift)
    this.spinSmooth = 0;
    this.lashSmooth = 0;
    this.engBrkSmooth = 0;
    this.brakeSmooth = 0;
    this.speedSmooth = 0;
    this.dopplerSmooth = 1;
    this.tvRecedeSmooth = 0;
    this.pitLimSmooth = 0;
    this.pitLimPhase = 0;
    this.pitLimHz = 16.2;
    this.pitLimDutyA = 0.56;
    this.pitLimDutyB = 0.62;
    this.pitLimUnburned = 0;
    this.pitLimPopEnv = 0;
    this.pitLimPopDec = Math.exp(-1 / (sr * 0.0034));
    this.blipSmooth = 0;
    this.prevBlipIn = 0;
    this.blipBarkEnv = 0;
    this.blipBarkDec = Math.exp(-1 / (sr * 0.078));
    this.upshiftSmooth = 0;
    this.prevUpshiftIn = 0;
    this.upshiftCrackEnv = 0;
    this.upshiftCrackDec = Math.exp(-1 / (sr * 0.022));
    this.cBlipAtk = expCoeff(0.0028, sr);
    this.cBlipRel = expCoeff(0.068, sr);
    this.fireEnvA = 1.0;
    this.fireEnvB = 1.0;
    this.fireEnv = 1.0;
    this.lastIgnitedA = true;
    this.lastIgnitedB = true;
    this.lastIgnited = true;
    this.cFireUp = expCoeff(0.0012, sr);
    this.cFireDown = expCoeff(0.0024, sr);
    this.maj3Ph = 0.92 / TWO_PI; // Continuous phase accumulator (preserved in [0, 1) for unit tests)
    this.spinHopPh = 0;
    this.lashOscEnv = 0;
    this.lashOscPh = 0;
    this.prevLashIn = 0;
    this.lashDec = Math.exp(-1 / (sr * 0.045));

    // 6 Unequal Close-Coupled 3-into-1 Titanium Primaries -> Turbo-Damped Compact Twin Logs -> Volute -> Tailpipe
    // Compact total path (0.132 + 0.102 + 0.138 = 0.372 m) pushes the first half-wave null safely up to ~860 Hz
    // (above the entire 450–720 Hz 3.0x V6 primary band), while realistic turbine-wheel damping eliminates deep comb notches!
    this.primPipes = Array.from({ length: N_CYL }, (_, c) => new PrimaryPipe(sr, PRIM_LEN[c]));
    this.bankA = new WaveTube(sr, 0.132, 0.044, 0.028); // Close-coupled left 3-into-1 turbo log (cyls 0,2,4)
    this.bankB = new WaveTube(sr, 0.144, 0.044, 0.028); // Close-coupled right 3-into-1 turbo log (cyls 1,3,5)
    this.coll = new WaveTube(sr, 0.102, 0.058, 0.115);  // Turbine-wheel acoustically damped scroll/volute
    this.tail = new WaveTube(sr, 0.138, 0.088, 0.032);  // Center wastegate-fed F1 tailpipe
    this.allTubes = [this.bankA, this.bankB, this.coll, this.tail];
    this.jColl = new Junction([[this.bankA, 1], [this.bankB, 1], [this.coll, 0]]);
    this.jTail = new Junction([[this.coll, 1], [this.tail, 0]]);
    this.junctions = [this.jColl, this.jTail];

    // Open tailpipe end reflection & Stationary 2024–2026 1.6L V6 Exhaust/Monocoque Formant Bank
    this.tailReflK = 1 - Math.exp(-TWO_PI * clamp(0.45 * 590 / (Math.PI * 0.088), 520, Math.min(10200, sr * 0.40)) / sr);
    this.tailLp = 0;
    this.radHP = new SVF(sr, 125, 0.65);          // Tailpipe open-end radiation derivative
    this.monocoqueF = new SVF(sr, 108, 1.02);     // Band 1a: Tight carbon-floor sub-chest (108 Hz)
    this.chestF = new SVF(sr, 255, 0.85);         // Band 1b: Controlled 1.5x V6 baritone chest (255 Hz, zero 293 Hz spike!)
    this.baritoneF = new SVF(sr, 590, 0.90);      // Band 2: Wide un-notchable 3.0x V6 throat (590 Hz * egtRatio)
    this.hornBarkF = new SVF(sr, 1180, 1.25);     // Band 3: 4.5x/6.0x raw MGU-H-free V6 snarl (1,180 Hz * egtRatio)
    this.raspBP = new SVF(sr, 2250, 1.32);        // Band 4: 9.0x turbine-exit exhaust rip (2,250 Hz * egtRatio)
    this.screamBP = new SVF(sr, 4100, 1.28);      // Band 5a: High-flow turbine exhaust air (4,100 Hz * egtRatio)
    this.airBP = new SVF(sr, 6400, 1.40);         // Band 5b: Mach-gated tailpipe & screamer jet air (6,400 Hz)
    this.machShearF = new SVF(sr, 3400, 0.64);    // Broadband combustion-pulsed exhaust-port Mach shear
    this.idleBodyF = new SVF(sr, 104, 1.15);      // Urgent 4,050 RPM 1.5x V6 idle chest thump
    this.idleChuffF = new SVF(sr, 420, 1.12);     // Unmuffled 4,050 RPM 3.0x/6.0x race-cam V6 idle bark
    this.deactGrowlF = new SVF(sr, 220, 1.05);    // Honda/RBPT 3-of-6 off-throttle half-order chest growl
    this.deactThroatF = new SVF(sr, 475, 0.98);   // Honda/RBPT 3-of-6 off-throttle rattling exhaust throat bark
    this.deactTubF = new SVF(sr, 195, 1.05);      // Cockpit/T-Cam carbon-tub 3-of-6 braking chest throb (aux-only)
    this.deactTubThroatF = new SVF(sr, 475, 0.98);// Cockpit/T-Cam 3-of-6 dry rattling bark (aux-only)
    this.wgScreamerF = new SVF(sr, 1650, 1.05);   // External wastegate screamer-pipe crack & bypass rasp
    this.wgDumpF = new SVF(sr, 4800, 0.78);       // Pressurized wastegate dump hiss (3.2–7.6 kHz)
    this.pipeDC = new SVF(sr, 30, 0.707);
    this.jetBP = new SVF(sr, 1240, 0.85);
    this.overrunCrackF = new SVF(sr, 720, 1.02);  // Anti-lag & hot-turbine overrun crackles
    this.limCrackF = new SVF(sr, 1680, 1.08);     // Bright redline & seamless upshift ignition relight crack
    this.collectorWarmLP = new SVF(sr, 8800, 0.72);

    // Independent Pressurized Overhead Carbon-Fiber Snorkel Airbox (`inlet`)
    // Shortened plenum (0.205 m) moves quarter-wave notch above 840 Hz so 3.0x snorkel throat blooms cleanly!
    this.inRunner = new WaveTube(sr, 0.165, 0.052, 0.045);
    this.inPlenum = new WaveTube(sr, 0.205, 0.098, 0.11);
    this.jIntake = new Junction([[this.inRunner, 1], [this.inPlenum, 0]]);
    this.airboxHelm = new SVF(sr, 152, 1.65);     // A1: Tight carbon snorkel cavity (152 Hz — zero 240 Hz mud!)
    this.airboxTrumpet = new SVF(sr, 560, 1.15);  // A2: In-phase V6 3.0x carbon snorkel throat (560 Hz)
    this.airboxSnarl = new SVF(sr, 1580, 1.32);   // A3a: Carbon-weave plenum snarl (1,580 Hz)
    this.airboxAir = new SVF(sr, 3450, 0.98);     // A3b: Pressurized boost & snorkel ram-air rush (3,450 Hz)
    this.blockLowF = new SVF(sr, 118, 1.18);      // Stressed-member carbon-tub intake thrum
    this.inletWarmLP = new SVF(sr, 8600, 0.72);
    this.inletDC = new SVF(sr, 26, 0.707);

    // Output 2 (`aux`) Dedicated Physical Resonators: Turbo Compressor + Surge + MGU-K + 500-Bar GDI + Pneumatic Valves
    this.compWhistleF1 = new SVF(sr, 2800, 10.5); // Compressor 1x blade-pass aerodynamic airflow resonator
    this.compWhistleF2 = new SVF(sr, 4200, 8.5);  // Compressor 1.5x splitter blade aerodynamic airflow resonator
    this.compAirF = new SVF(sr, 4200, 0.88);      // Pressurized compressor inducer air rush
    this.surgeF = new SVF(sr, 1650, 2.20);        // Compressor surge flutter swept cavity (2,200 -> 1,150 Hz)
    this.mgukResF = new SVF(sr, 1500, 1.20);      // Warm carbon-mounted MGU-K stator housing coloration
    this.gdiTickLoF = new SVF(sr, 3450, 3.0);     // 500-bar piezo direct-injection primary metallic tick
    this.gdiTickHiF = new SVF(sr, 5900, 2.6);     // 500-bar piezo direct-injection high harmonic clack
    this.valveSeatF = new SVF(sr, 3100, 2.2);     // Pneumatic nitrogen valve-return seat chatter
    this.valveHissF = new SVF(sr, 6200, 1.5);     // Pressurized nitrogen valve-spring regulated hiss
    this.auxWarmLP = new SVF(sr, 9400, 0.72);     // SR-invariant ceiling <= 9.4 kHz across 32–96 kHz
    this.auxDC = new SVF(sr, 45, 0.707);

    // Fixed SR-invariant time constants
    this.cFast = expCoeff(0.004, sr);
    this.cMed = expCoeff(0.014, sr);
    this.cSlow = expCoeff(0.032, sr);
    this.cNoiseLP = expCoeff(0.00024, sr);
    this.cGradIdle = Math.exp(-1 / (sr * 0.00055));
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
    this.compHz1 = 1200;
    this.compHz2 = 1800;
    this.mgukHz = 600;
    this.mgukCarHz = 5400;
    this.regenHz = 500;
    this.regenCarHz = 5800;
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

  // Separate deterministic xorshift32 [0, 1) for overrun crackles / cylinder-cut / governor / pit-limiter.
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
    this.deactGrowlF.flush();
    this.deactThroatF.flush();
    this.deactTubF.flush();
    this.deactTubThroatF.flush();
    this.wgScreamerF.flush();
    this.wgDumpF.flush();
    this.pipeDC.flush();
    this.jetBP.flush();
    this.overrunCrackF.flush();
    this.limCrackF.flush();
    this.collectorWarmLP.flush();
    this.airboxHelm.flush();
    this.airboxTrumpet.flush();
    this.airboxSnarl.flush();
    this.airboxAir.flush();
    this.blockLowF.flush();
    this.inletWarmLP.flush();
    this.inletDC.flush();
    this.compWhistleF1.flush();
    this.compWhistleF2.flush();
    this.compAirF.flush();
    this.surgeF.flush();
    this.mgukResF.flush();
    this.gdiTickLoF.flush();
    this.gdiTickHiF.flush();
    this.valveSeatF.flush();
    this.valveHissF.flush();
    this.auxWarmLP.flush();
    this.auxDC.flush();
    if (Math.abs(this.tailLp) < 1e-18) this.tailLp = 0;
    if (this.popEnergy < 1e-12) this.popEnergy = 0;
    if (this.overrunPopEnv < 1e-12) this.overrunPopEnv = 0;
    if (this.overrunBangEnv < 1e-12) this.overrunBangEnv = 0;
    if (this.pitLimPopEnv < 1e-12) this.pitLimPopEnv = 0;
    if (this.blipBarkEnv < 1e-12) this.blipBarkEnv = 0;
    if (this.upshiftCrackEnv < 1e-12) this.upshiftCrackEnv = 0;
    if (this.wgCrackEnv < 1e-12) this.wgCrackEnv = 0;
    if (this.wgDumpEnv < 1e-12) this.wgDumpEnv = 0;
    if (this.surgeEnv < 1e-12) this.surgeEnv = 0;
    if (this.gdiEnv < 1e-12) this.gdiEnv = 0;
    if (this.valveEnv < 1e-12) this.valveEnv = 0;
    if (this.lashOscEnv < 1e-12) this.lashOscEnv = 0;
    if (this.mechEnv < 1e-12) this.mechEnv = 0;
    if (this.turbSpool < 1e-12) this.turbSpool = 0;
  }

  _updateControl(revs, pedal, spin, lash, engBrk, brk, spd, dop) {
    const dtC = this.ctlStride * this.invSr;
    const tb = clamp((revs - 900) / 6700, 0, 1.15);
    const effPedal = Math.max(pedal, this.blipSmooth * 0.96);
    const idleW = (1 - smoothstep(0.02, 0.45, effPedal)) * (1 - smoothstep(950, 1700, revs));
    const dopC = clamp(dop, 0.55, 1.65);

    // 1. Pressurized F1 V6 Plenum MAP Filling & Throttle Plate Opening
    const plate = (thr) => {
      const a = clamp(thr, 0, 1) * Math.PI * 0.5;
      return 0.44 * Math.sin(a) + 0.56 * (1 - Math.cos(a)) + 0.018;
    };
    const kDem = 0.64 * Math.pow(revs / 7600, 0.85);
    const mapAt = (thr) => {
      const x = kDem / plate(thr);
      return 1 / Math.sqrt(1 + x * x);
    };
    const m0 = mapAt(0);
    const m1 = mapAt(1);
    const mapT = mapAt(effPedal);
    const plenumTau = this.blipSmooth > 0.10
      ? (mapT > this.mapP ? 0.0035 : 0.018)
      : clamp(0.90 * 60 / Math.max(450, revs), 0.0040, 0.070);
    this.mapP += (mapT - this.mapP) * (1 - Math.exp(-dtC / plenumTau));
    const effLoad = clamp((this.mapP - m0) / Math.max(1e-3, m1 - m0), 0, 1);
    this.effLoad = effLoad;

    const plateTgt = Math.pow(clamp(effPedal, 0, 1), 1.04);
    const plateTau = plateTgt < this.plateOpen
      ? 0.0035
      : (this.blipSmooth > 0.05 || this.tipIn > 0.20) ? 0.003 : 0.009;
    this.plateOpen += (plateTgt - this.plateOpen) * (1 - Math.exp(-dtC / plateTau));

    this.slowLoad += (effLoad - this.slowLoad) * (1 - Math.exp(-dtC / 0.115));
    this.tipIn = clamp((effLoad - this.slowLoad) * 1.65, 0, 1.0);

    // 2. Physical 2026 MGU-H-Free Turbocharger Shaft Inertia (24k -> 125k RPM), Boost & Lift-Off Wastegate/Flutter
    const antiLagActive = clamp((1 - effPedal) * engBrk * smoothstep(2000, 4600, revs), 0, 1);
    const turbTarget = 24000 + 101000 * clamp(
      0.11 * tb + 0.89 * Math.pow(effLoad, 0.72) * (0.38 + 0.62 * tb) + 0.26 * this.tipIn + 0.26 * antiLagActive + 0.24 * this.blipSmooth,
      0, 1.05
    );
    const tauTurb = turbTarget > this.turbRpm ? (0.21 - 0.08 * tb) : 0.48;
    this.turbRpm += (turbTarget - this.turbRpm) * (1 - Math.exp(-dtC / Math.max(0.05, tauTurb)));
    this.turbSpool = clamp((this.turbRpm - 24000) / 101000, 0, 1);
    this.boostBar = clamp(Math.pow(Math.max(0, this.turbRpm - 26000) / 96000, 1.38) * (0.16 + 0.84 * this.plateOpen), 0, 3.8);

    // Detect sharp throttle lift while on boost -> trigger 2026 wastegate screamer crack + dump hiss + compressor surge flutter!
    if (this.wgLiftCool > 0) this.wgLiftCool = Math.max(0, this.wgLiftCool - dtC);
    const dPlateDrop = this.prevPlateCtl - this.plateOpen;
    this.prevPlateCtl = this.plateOpen;
    if (dPlateDrop > 0.042 && this.turbRpm > 40000 && this.wgLiftCool <= 0 && this.blipSmooth < 0.15) {
      const liftStr = clamp(dPlateDrop * 5.2 * this.turbSpool, 0.30, 1.35);
      this.wgCrackEnv = Math.min(1.45, Math.max(this.wgCrackEnv, liftStr * 1.25));
      this.wgDumpEnv = Math.min(1.40, Math.max(this.wgDumpEnv, liftStr * 1.15));
      this.surgeEnv = Math.min(1.40, Math.max(this.surgeEnv, liftStr * 1.12));
      this.surgePh = 0;
      this.surgeHz = 20.0 + 4.2 * this.overrunRand();
      this.wgLiftCool = 0.14;
    }

    // 3. ECU Overrun Lift-Off, 3-of-6 Honda-RBPT Cylinder Deactivation & Anti-Lag Chain
    const closedPedal = effPedal < 0.09;
    const wantCut = closedPedal && revs > (this.overrunCutting ? 1550 : 2050);
    this.overrunCutT = wantCut ? this.overrunCutT + dtC : 0;
    this.overrunCutting = wantCut && this.overrunCutT > 0.036;
    const fuelTarget = this.overrunCutting ? 0.04 : 1.0;
    this.overrunComb += (fuelTarget - this.overrunComb) * (1 - Math.exp(-dtC / (fuelTarget < this.overrunComb ? 0.038 : 0.072)));
    const retard = wantCut && !this.overrunCutting ? 1 : 0;

    // Smooth blend into 3-of-6 cylinder-deactivation growl during off-throttle decel/braking
    // 62 ms attack lets the initial lift-off wastegate crack & compressor surge flutter punch cleanly before growl locks in!
    const wantDeact = (this.overrunCutting || (closedPedal && engBrk > 0.10)) && revs > 1850 && this.blipSmooth < 0.14;
    const deactTgt = wantDeact ? clamp(0.45 + 0.55 * Math.max(engBrk, brk), 0, 1) : 0;
    this.deactBlend += (deactTgt - this.deactBlend) * (1 - Math.exp(-dtC / (deactTgt > this.deactBlend ? 0.062 : 0.045)));

    if (this.overrunCutting) {
      const rel = this.overrunFilm * (1 - Math.exp(-dtC / 0.34));
      this.overrunFilm -= rel;
      this.overrunFuelAcc += rel * (1.75 + 0.95 * engBrk);
    } else {
      this.overrunFilm += ((0.18 + 0.82 * effLoad) * this.overrunComb - this.overrunFilm) * (1 - Math.exp(-dtC / 0.85));
    }
    this.overrunFuelAcc += retard * dtC * (1.45 + 0.95 * engBrk);
    this.overrunFuelAcc = Math.min(2.5, this.overrunFuelAcc * Math.exp(-dtC / 1.25));

    // 4. Exhaust Gas Temperature (EGT, 0..1 ≈ 340..1020 °C) -> waveguide speed of sound & thermal formants
    const egtTgt = clamp(0.24 + (0.44 * effLoad + 0.24 * tb + 0.28 * retard + 0.12 * engBrk) * (0.35 + 0.65 * this.overrunComb), 0.18, 1.0);
    this.egt += (egtTgt - this.egt) * (1 - Math.exp(-dtC / (egtTgt > this.egt ? 1.2 : 3.2)));
    const cSound = Math.sqrt(1.4 * 287 * (540 + 680 * this.egt));
    const egtRatio = cSound / 585;
    this.egtRatio = egtRatio;
    const flowU = 10 + (62 * tb + 28 * this.tipIn + 14 * this.boostBar * 0.25) * (0.24 + 0.76 * effLoad + 0.18 * engBrk);
    for (let c = 0; c < N_CYL; c++) {
      this.primPipes[c].setSpeed(cSound, flowU, this.rate);
    }
    for (let i = 0; i < this.allTubes.length; i++) {
      this.allTubes[i].setSpeed(cSound, flowU, this.rate);
    }
    this.inRunner.setSpeed(346, 8 + 40 * tb * effLoad, this.rate);
    this.inPlenum.setSpeed(346, 5 + 24 * tb * effLoad, this.rate);

    // 5. Urgent 2nd-order 2024–2026 F1 4,050 RPM Idle Governor & Crankshaft Torsional Compliance
    const torsRand = this.overrunRand() * 2 - 1;
    this.torsionD += (-this.torsionD * dtC / 0.036) + Math.sqrt(2 * dtC / 0.036) * 1.20 * torsRand;
    this.torsionD = clamp(this.torsionD, -2.5, 2.5);
    if (idleW > 0.02) {
      const wn = TWO_PI * 2.35;
      const zeta = 0.25;
      const sig = 48.0;
      const rBi = this.overrunRand() * 2 - 1;
      this.govD += (-this.govD * dtC / 0.15) + sig * Math.sqrt(2 * dtC / 0.15) * 1.50 * rBi
        + 0.85 * sig * (this.cycleCov - this.govD / sig) * dtC * 4.0;
      this.govV += (wn * wn * (this.govD - this.govX) - 2 * zeta * wn * this.govV) * dtC;
      this.govX = clamp(this.govX + this.govV * dtC, -135, 135);
    } else {
      const dec = Math.exp(-dtC / 0.12);
      this.govX *= dec;
      this.govV *= dec;
      this.govD *= dec;
    }

    // 6. 2024–2026 F1 1.6L V6 RPM Mapping (4,050 RPM idle -> 13,700 RPM race peak)
    const f1Rpm = 4050 + 9650 * Math.pow(tb, 0.96);
    const fCycle = f1Rpm / 120; // 33.75 Hz idle -> 114.2 Hz peak
    const kneeHz = clamp(fCycle * (56 + 52 * effLoad + 26 * this.tipIn + 14 * spin + 10 * this.boostBar), 1500, Math.min(10000, this.rate * 0.39));
    this.gradLpK = 1 - Math.exp(-TWO_PI * kneeHz / this.rate);
    this.kFlow = 0.017 + 0.009 * tb;

    // 7. 2026 350 kW MGU-K Deployment (disabled in pit lane; top-speed super-clipping) & Rear-Axle Regen Envelopes
    const pitMgukMute = 1 - smoothstep(0.12, 0.45, this.pitLimSmooth);
    const superClip = 1 - 0.82 * smoothstep(56, 78, spd);
    const deployTgt = smoothstep(0.16, 0.72, effLoad) * smoothstep(3.0, 14.0, spd) * (0.18 + 0.82 * superClip) * pitMgukMute;
    const clipHarvTgt = smoothstep(0.65, 0.90, effLoad) * smoothstep(60, 78, spd) * pitMgukMute;
    const regenTgt = (1 - smoothstep(0.06, 0.22, effLoad)) * clamp(0.32 * engBrk + 0.92 * brk, 0, 1.15) * smoothstep(4.0, 20.0, spd);
    this.deploySmooth += (deployTgt - this.deploySmooth) * (1 - Math.exp(-dtC / 0.045));
    this.superClipSmooth += (clipHarvTgt - this.superClipSmooth) * (1 - Math.exp(-dtC / 0.075));
    this.regenSmooth += (regenTgt - this.regenSmooth) * (1 - Math.exp(-dtC / (regenTgt > this.regenSmooth ? 0.032 : 0.085)));

    // 8. Stationary Physical V6 Exhaust Formants (thermal EGT shift ONLY — thick un-notched 3.0x V6 core!)
    this.monocoqueF.tune(108, 1.02);
    this.chestF.tune(255, 0.85);
    this.baritoneF.tune(clamp(590 * egtRatio, 460, 740), 0.90);
    this.hornBarkF.tune(clamp(1180 * egtRatio, 940, 1480), 1.25);
    this.raspBP.tune(clamp(2250 * egtRatio, 1780, 2850), 1.32);
    this.screamBP.tune(clamp(4100 * egtRatio, 3250, 5100), 1.28);
    this.airBP.tune(6400, 1.40);
    this.idleBodyF.tune(104, 1.15);
    this.idleChuffF.tune(clamp(420 * egtRatio, 340, 540), 1.12);
    this.deactGrowlF.tune(clamp(225 * egtRatio, 175, 295), 1.05);
    this.deactThroatF.tune(clamp(475 * egtRatio, 370, 620), 0.98);
    this.deactTubF.tune(clamp(195 * egtRatio, 150, 260), 1.05);
    this.deactTubThroatF.tune(clamp(475 * egtRatio, 370, 620), 0.98);
    this.wgScreamerF.tune(clamp(1650 * dopC, 1050, 2400), 1.05);
    this.wgDumpF.tune(clamp(4800 * dopC, 2800, 6800), 0.78);
    const strouhalHz = clamp(0.2 * Math.max(14, flowU) / 0.076 * 4.0, 380, 2200);
    this.jetBP.tune(strouhalHz, 0.85);
    this.overrunCrackF.tune(clamp(720 * egtRatio, 560, 940), 1.02);
    this.limCrackF.tune(clamp(1680 * egtRatio, 1320, 2150), 1.08);
    this.collectorWarmLP.tune(clamp(6800 + 2800 * effLoad + 600 * this.turbSpool, 5800, Math.min(10000, this.rate * 0.39)), 0.72);

    // Independent Pressurized Carbon-Fiber Snorkel Airbox (`inlet`)
    const helmHz = clamp(208 * (0.90 + 0.16 * this.plateOpen), 185, 224);
    this.airboxHelm.tune(helmHz, 0.92);
    this.airboxTrumpet.tune(560, 1.15);
    this.airboxSnarl.tune(1580, 1.32);
    this.airboxAir.tune(3450, 0.98);
    this.blockLowF.tune(118, 1.18);
    this.inletWarmLP.tune(clamp(7400 + 2000 * this.plateOpen, 6400, Math.min(9800, this.rate * 0.38)), 0.72);

    // Output 2 (`aux`) Turbo Compressor BPF, Surge Cavity, MGU-K Stator, 500-Bar GDI & Pneumatic Valves
    const nyqAux = Math.min(9400, this.rate * 0.38);
    this.compHz1 = clamp((this.turbRpm / 60) * 2.4 * dopC, 750, Math.min(5600, nyqAux * 0.65));
    this.compHz2 = clamp(this.compHz1 * 1.5, 1125, Math.min(8400, nyqAux * 0.92));
    this.compWhistleF1.tune(this.compHz1, 10.5);
    this.compWhistleF2.tune(this.compHz2, 8.5);
    this.compAirF.tune(clamp(4100 * dopC, 2200, Math.min(6800, nyqAux * 0.82)), 0.88);
    const surgeSweepHz = clamp((1150 + 1050 * clamp(this.surgeEnv, 0, 1)) * dopC, 700, 3200);
    this.surgeF.tune(surgeSweepHz, 2.2);

    this.mgukHz = clamp((f1Rpm / 60) * 8.5 * dopC, 420, Math.min(2350, nyqAux * 0.32));
    this.mgukCarHz = clamp((4800 + (f1Rpm / 60) * 2.6) * dopC, 3000, Math.min(7600, nyqAux * 0.88));
    // FIXED: Positive speed slope so MGU-K regen motor & SiC inverter sweep smoothly DOWNWARD during braking!
    this.regenHz = clamp((spd * 21.0 + f1Rpm * 0.038) * dopC, 260, Math.min(2200, nyqAux * 0.34));
    this.regenCarHz = clamp((4200 + spd * 26.0) * dopC, 3400, Math.min(7600, nyqAux * 0.88));
    this.mgukResF.tune(clamp(1500 * dopC, 950, 2600), 1.20);

    this.gdiTickLoF.tune(clamp(3450 * dopC, 1800, Math.min(5400, nyqAux * 0.72)), 3.0);
    this.gdiTickHiF.tune(clamp(5900 * dopC, 3000, Math.min(8200, nyqAux * 0.92)), 2.6);
    this.valveSeatF.tune(clamp(3100 * dopC, 1600, Math.min(4800, nyqAux * 0.68)), 2.2);
    this.valveHissF.tune(clamp(6200 * dopC, 3200, Math.min(8400, nyqAux * 0.92)), 1.5);
    this.auxWarmLP.tune(nyqAux, 0.72);
  }

  /**
   * Render one audio block (zero allocations, bit-exact across any chunk size).
   * Backward-compatible 4-arg signature: render(pipe, inlet, rpm, load)
   * Optional 5th `extras`: { wheelSpin, drivetrainLash, engineBrake, pitLimiter, shiftBlip,
   *                          brake, speed, gear, upshift, doppler, camMode, tvRecede }
   * Optional 6th `aux`: Output 2 Float32Array (turbo whistle/flutter, MGU-K, 500-bar GDI, pneumatic valves).
   */
  render(pipe, inlet, rpm, load, extras = null, aux = null) {
    const n = pipe.length;
    const invSr = this.invSr;
    const invOnset2 = 1 / (ONSET_S * ONSET_S);
    const cGradIdle = this.cGradIdle;
    const spinA = extras?.wheelSpin;
    const lashA = extras?.drivetrainLash;
    const brkA = extras?.engineBrake;
    const pitA = extras?.pitLimiter;
    const blipA = extras?.shiftBlip;
    const brakePedA = extras?.brake;
    const speedA = extras?.speed;
    const upshiftA = extras?.upshift;
    const dopA = extras?.doppler;
    const tvRecA = extras?.tvRecede;

    for (let i = 0; i < n; i++) {
      const rawRpm = clamp(finite(rpm.length === 1 ? rpm[0] : rpm[i], 900), 500, 12000);
      const rawLoad = clamp(finite(load.length === 1 ? load[0] : load[i], 0), 0, 1);
      const rawSpin = clamp(finite(spinA ? (spinA.length === 1 ? spinA[0] : spinA[i]) : 0, 0), 0, 1);
      const rawLash = clamp(finite(lashA ? (lashA.length === 1 ? lashA[0] : lashA[i]) : 0, 0), 0, 1);
      const rawEngBrk = clamp(finite(brkA ? (brkA.length === 1 ? brkA[0] : brkA[i]) : 0, 0), 0, 1);
      const rawPit = clamp(finite(pitA ? (pitA.length === 1 ? pitA[0] : pitA[i]) : 0, 0), 0, 1);
      const rawBlip = clamp(finite(blipA ? (blipA.length === 1 ? blipA[0] : blipA[i]) : 0, 0), 0, 1);
      const rawBrake = clamp(finite(brakePedA ? (brakePedA.length === 1 ? brakePedA[0] : brakePedA[i]) : 0, 0), 0, 1);
      const rawSpeed = clamp(finite(speedA ? (speedA.length === 1 ? speedA[0] : speedA[i]) : 0, 0), 0, 130);
      const rawUpshift = clamp(finite(upshiftA ? (upshiftA.length === 1 ? upshiftA[0] : upshiftA[i]) : 0, 0), 0, 1);
      const rawDop = clamp(finite(dopA ? (dopA.length === 1 ? dopA[0] : dopA[i]) : 1, 1), 0.55, 1.65);
      const rawTvRec = clamp(finite(tvRecA ? (tvRecA.length === 1 ? tvRecA[0] : tvRecA[i]) : 0, 0), 0, 1);

      this.spinSmooth += (rawSpin - this.spinSmooth) * this.cMed;
      this.lashSmooth += (rawLash - this.lashSmooth) * this.cFast;
      this.engBrkSmooth += (rawEngBrk - this.engBrkSmooth) * this.cMed;
      this.brakeSmooth += (rawBrake - this.brakeSmooth) * this.cFast;
      this.speedSmooth += (rawSpeed - this.speedSmooth) * this.cSlow;
      this.dopplerSmooth += (rawDop - this.dopplerSmooth) * this.cMed;
      this.tvRecedeSmooth += (rawTvRec - this.tvRecedeSmooth) * this.cMed;
      this.pitLimSmooth += (rawPit - this.pitLimSmooth) * this.cFast;
      this.blipSmooth += (rawBlip - this.blipSmooth) * (rawBlip > this.blipSmooth ? this.cBlipAtk : this.cBlipRel);
      this.upshiftSmooth += (rawUpshift - this.upshiftSmooth) * this.cFast;

      // Trigger compressed V6 turbo downshift auto-blip bark on rising shiftBlip edge
      const dBlip = rawBlip - this.prevBlipIn;
      this.prevBlipIn = rawBlip;
      if (dBlip > 0.18) {
        this.blipBarkEnv = Math.min(1.25, Math.max(this.blipBarkEnv, dBlip * 1.12));
      }

      // Trigger seamless-shift torque-overlap ignition crack & micro wastegate chirp on rising upshift edge
      const dUp = rawUpshift - this.prevUpshiftIn;
      this.prevUpshiftIn = rawUpshift;
      if (dUp > 0.20) {
        this.upshiftCrackEnv = Math.min(1.20, Math.max(this.upshiftCrackEnv, dUp * 1.05));
        if (this.turbRpm > 52000) {
          this.wgCrackEnv = Math.min(1.15, Math.max(this.wgCrackEnv, 0.55 * this.turbSpool));
          this.wgDumpEnv = Math.min(0.85, Math.max(this.wgDumpEnv, 0.34 * this.turbSpool));
        }
      }

      // Trigger torsional drivetrain shudder on sharp lash/kerb-hop steps
      const dLash = rawLash - this.prevLashIn;
      this.prevLashIn = rawLash;
      if (dLash > 0.12) {
        this.lashOscEnv = Math.min(1.0, Math.max(this.lashOscEnv, dLash * 1.45));
      } else if (this.lashSmooth > 0.25 && this.lashOscEnv < this.lashSmooth * 0.52) {
        this.lashOscEnv = Math.max(this.lashOscEnv, this.lashSmooth * 0.52);
      }

      if (++this.ctlCtr >= this.ctlStride) {
        this.ctlCtr = 0;
        this._updateControl(
          rawRpm, rawLoad, this.spinSmooth, this.lashSmooth, this.engBrkSmooth,
          this.brakeSmooth, this.speedSmooth, this.dopplerSmooth
        );
      }

      const idleFrac = clamp(1 - (rawRpm - 900) / 850, 0, 1);
      const tb = clamp((rawRpm - 900) / 6700, 0, 1.15);
      const blip = this.blipSmooth;
      const spin = this.spinSmooth;
      const engBrk = this.engBrkSmooth;
      const pitLim = this.pitLimSmooth;
      const boostN = this.boostBar * 0.263; // 0..1 normalized boost
      const effLoad = blip > 1e-4 ? clamp(this.effLoad + 0.72 * blip * (1 - this.effLoad), 0, 1) : this.effLoad;
      const plateOpen = blip > 1e-4 ? clamp(this.plateOpen + 0.88 * blip * (1 - this.plateOpen), 0, 1) : this.plateOpen;
      const tipIn = blip > 1e-4 ? clamp(this.tipIn + 0.95 * blip, 0, 1.25) : this.tipIn;
      const combActive = Math.max(this.overrunComb, blip * 0.96, pitLim > 0.70 ? 0.42 * pitLim : 0);

      // --- STRICT WINDOWED IGNITION-CUT REV-LIMITER (rpm > 7420 && load > 0.25, cutRand() ONLY!) ---
      if (rawRpm > 7420 && rawLoad > 0.25) {
        if (this.limCutState === 0) {
          this.limCutState = 1;
          const rT = Math.min(1, (rawRpm - 7420) / 80);
          // Fast initial entry (22–28 ms) guarantees first relight pop < 35 ms even at 96 kHz;
          // subsequent windows run at fierce 28–36 ms CUT / 24–30 ms FIRE F1 redline cadence!
          this.limBurstRem = 0.022 + 0.004 * rT + 0.002 * this.cutRand();
        } else {
          this.limBurstRem -= invSr;
          if (this.limBurstRem <= 0) {
            if (this.limCutState === 1) {
              this.limCutState = 2;
              this.limBurstRem = 0.024 + 0.006 * this.cutRand();
            } else {
              this.limCutState = 1;
              this.limBurstRem = 0.034 + 0.010 * this.cutRand();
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

      // Unmistakable synchronized ragged 15–17.5 Hz F1 pit-lane speed limiter (isolated from cutSeed!)
      const pitChopGate = pitLim > 0.25 && (rawLoad > 0.02 || pitLim > 0.70);
      if (pitLim > 0.05) {
        this.pitLimPhase += this.pitLimHz * invSr;
        if (this.pitLimPhase >= 1) {
          this.pitLimPhase -= 1;
          this.pitLimHz = 14.8 + 3.0 * this.overrunRand();
          // Synchronize primary cut across both banks (52–66% cut duty) with tiny stagger for gritty F1 bark!
          const baseDuty = (0.50 + 0.14 * this.overrunRand()) * pitLim;
          this.pitLimDutyA = clamp(baseDuty, 0, 0.74);
          this.pitLimDutyB = clamp(baseDuty + (0.04 + 0.05 * this.overrunRand()) * pitLim, 0, 0.78);
        }
      } else {
        this.pitLimUnburned = 0;
      }

      // Wheelspin axle-tramp micro-load modulation
      let spinFlutter = 0;
      if (spin > 0.02) {
        const hopHz = 18 + 15 * tb + 9 * spin;
        this.spinHopPh += hopHz * invSr;
        if (this.spinHopPh >= 1) this.spinHopPh -= 1;
        spinFlutter = spin * (0.65 * Math.sin(TWO_PI * this.spinHopPh) + 0.35 * Math.sin(TWO_PI * 2.13 * this.spinHopPh));
      }

      // Authentic 2024–2026 Formula 1 1.6L V6 Turbo-Hybrid acoustic crankshaft speed: 4,050 -> 13,700 RPM
      const f1Rpm = (4050 + 9650 * Math.pow(tb, 0.96)) * (1 + 0.030 * blip);
      const govW = (1 - effLoad) * idleFrac;
      const torsMod = this.torsionD * (0.0062 + 0.0085 * (1 - effLoad)) * (1 - idleFrac);
      const instRpm = Math.max(1400, f1Rpm + this.govX * govW * 1.15 + f1Rpm * (this.crankVel + torsMod + 0.015 * spinFlutter));
      const dDeg = instRpm * 6.0 * invSr;
      const dCycle = dDeg / CYCLE_DEG;
      const invDCycle = dCycle > 1e-9 ? 1 / dCycle : 0;

      // Compression drag pulls flywheel speed deviation smoothly back to zero
      const rippleBase = 0.0072 * Math.min(3.2, (3200 / Math.max(3200, f1Rpm)) ** 1.55) * (0.45 + 0.55 * (1 - effLoad));
      this.crankVel -= (rippleBase * N_CYL + 7.2 * this.crankVel) * dCycle;
      this.crankVel = clamp(this.crankVel, -0.14, 0.14);

      this.crankDeg += dDeg;
      if (this.crankDeg >= CYCLE_DEG) this.crankDeg -= CYCLE_DEG;

      // Keep maj3Ph advancing smoothly in [0, 1) (unit-test phase-continuity contract)
      const fCycleNow = instRpm / 120;
      this.maj3Ph += fCycleNow * 9.0 * invSr;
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
      let deactExcite = 0;
      let mechBlock = 0;
      let monoCoupleSum = 0;
      let stackCoupleSum = 0;
      let portMachEnv = 0;
      const hotPipe = smoothstep(0.22, 0.54, this.egt);
      const gradK = this.gradLpK;
      const bankABack = this.bankA.bOut;
      const bankBBack = this.bankB.bOut;
      const gShock = 0.50 + 0.92 * plateOpen + 0.34 * tipIn + 0.24 * spin + 0.24 * boostN;
      const invShockNorm = 1 / Math.max(0.55, 0.44 + 0.62 * plateOpen + 0.20 * tipIn + 0.14 * boostN);
      const govTorqueMod = 1 + 0.30 * (this.govX / 135) * idleFrac;
      const deactOn = this.deactBlend > 0.18 && !pitChopGate && this.limCutState === 0;

      // Per-cylinder physical cycle step across all 6 V6 cylinders (Bank A even, Bank B odd)
      for (let c = 0; c < N_CYL; c++) {
        let thRaw = this.crankDeg - FIRE_DEG[c];
        if (thRaw < 0) thRaw += CYCLE_DEG;
        // Refresh per-cylinder firing-angle micro-jitter once per 720° cycle near 0° TDC
        if (thRaw < this.cylPrevRaw[c]) {
          const jitDeg = 1.15 + 1.15 * idleFrac + 1.75 * (1 - effLoad);
          this.cylJitterDeg[c] = (this.overrunRand() * 2 - 1) * jitDeg;
        }
        this.cylPrevRaw[c] = thRaw;
        let th = thRaw + this.cylJitterDeg[c];
        if (th < 0) th += CYCLE_DEG;
        else if (th >= CYCLE_DEG) th -= CYCLE_DEG;

        const prevTh = this.cylPrevTh[c];
        this.cylPrevTh[c] = th;
        const isBankB = (c & 1) !== 0;

        // 500-Bar Piezo Direct Fuel Injection rapid metallic tick near TDC (346°)
        if (prevTh < GDI_DEG && th >= GDI_DEG) {
          const gdiStr = (0.58 + 0.42 * effLoad + 0.36 * idleFrac) * (0.88 + 0.24 * CYL_TRIM[c]);
          this.gdiEnv = Math.min(1.6, this.gdiEnv + gdiStr * (1 - 0.55 * (1 - combActive) * (1 - idleFrac)));
        }

        // Pneumatic Nitrogen Valve-Return seat seating clicks at EVC (384°) & IVC (596°)
        if ((prevTh < EVC_DEG && th >= EVC_DEG) || (prevTh < IVC_DEG && th >= IVC_DEG)) {
          this.valveEnv = Math.min(1.5, this.valveEnv + 0.46 * (0.85 + 0.30 * CYL_TRIM[c]));
        }

        // Detect crossing EVO -> arm exhaust blowdown & combustion pressure-gradient pulse
        const crossedEvo = (prevTh < EVO_DEG && th >= EVO_DEG);
        if (crossedEvo) {
          let ignited = true;
          let isDeactFire = false;

          // 1. Windowed redline ignition-cut (strictly gated on rawRpm > 7420 && rawLoad > 0.25, cutRand() ONLY)
          if (this.limCutState === 1) {
            const loadGate = Math.min(1, (rawLoad - 0.25) / 0.35);
            if (loadGate >= 0.99 || this.cutRand() < loadGate) {
              ignited = false;
              this.unburned = Math.min(2.4, this.unburned + 0.58 + 0.26 * rawLoad);
            }
          }

          // 2. Synchronized ragged F1 pit-lane speed-limiter staccato (isolated from cutSeed!)
          if (ignited && pitChopGate) {
            // Cut 5 of 6 cylinders synchronously (slight stagger on cyl 2 for dirty F1 bark!)
            const duty = c === 2 ? this.pitLimDutyA * 0.72 : (isBankB ? this.pitLimDutyB : this.pitLimDutyA);
            if (this.pitLimPhase < duty) {
              ignited = false;
              this.pitLimUnburned = Math.min(1.85, this.pitLimUnburned + 0.52 + 0.26 * Math.max(rawLoad, pitLim * 0.5));
            }
          }

          // 3. Honda-RBPT / 2026 Off-Throttle 3-of-6 Cylinder Deactivation & Retarded Anti-Lag Growl
          if (ignited && deactOn) {
            if (!DEACT_FIRE[c]) {
              ignited = false;
            } else {
              isDeactFire = true;
            }
          }

          this.lastIgnited = ignited;
          if (isBankB) this.lastIgnitedB = ignited;
          else this.lastIgnitedA = ignited;

          // Cycle-to-cycle combustion scatter
          const covScale = 0.145 + 0.16 * idleFrac + 0.34 * (1 - effLoad);
          const jitter = this.noise() * covScale;
          const residBoost = 1 - 0.13 * this.cylResid[c];
          let idleLope = 1.0;
          if (idleFrac > 0.35 && ignited) {
            if (this.idleLopeRem > 0) {
              this.idleLopeRem--;
              idleLope = this.idleLopeDepth;
            } else if (this.overrunRand() < 0.13 * idleFrac) {
              this.idleLopeRem = 1 + Math.floor(this.overrunRand() * 3);
              this.idleLopeDepth = 0.28 + 0.24 * this.overrunRand();
              idleLope = this.idleLopeDepth;
            }
          }
          const cylStr = CYL_TRIM[c] * clamp((1 + jitter) * residBoost * idleLope * govTorqueMod, 0.16, 1.55);
          this.cycleCov = jitter;
          this.cylResid[c] = clamp(0.45 * this.cylResid[c] - 0.35 * jitter, -0.5, 0.5);

          // Active burn: idle burns fuel; off-throttle 3-of-6 deactivation fires heavily retarded!
          const deactBurn = isDeactFire ? this.deactBlend * (0.14 + 0.11 * engBrk) * (0.72 + 0.56 * this.overrunRand()) : 0;
          const activeBurn = ignited ? Math.max(idleFrac * 0.72, combActive, deactBurn) : 0;
          const boostMul = 1 + 0.44 * boostN;
          const fuelCharge = clamp(activeBurn * (0.28 + 0.72 * effLoad + 0.36 * tipIn) * boostMul, 0, 1.75);
          const sparkStart = -18 + 10 * (1 - effLoad) - 9 * tb + (isDeactFire ? 22 : (this.overrunCutting ? 18 : 0));
          const burnDur = 38 + 16 * (1 - effLoad) - 7 * tb + (isDeactFire ? 14 : 0);
          const burnP = wiebePressure(sparkStart, burnDur);
          const mapBar = (0.36 + 0.92 * this.mapP) * (1 + 0.55 * boostN);
          this.cylP[c] = mapBar * (MOTORED_RATIO + fuelCharge * 12.6 * burnP * cylStr);
          this.cylOpen[c] = 1;

          // Arm steepened crank-phase Gaussian-onset blowdown pulse
          const hard = clamp(0.18 * effLoad + 0.82 * plateOpen + 0.52 * tipIn + 0.30 * spin + 0.22 * boostN, 0, 1.5);
          this.pActive[c] = 1;
          this.pU[c] = Math.max(0, (th - EVO_DEG) / CYCLE_DEG);
          this.pTs[c] = this.pU[c] / Math.max(6, instRpm / 120);
          this.pPrev[c] = 0;
          if (ignited) {
            if (isDeactFire) {
              // Gritty, thick retarded 3-of-6 Honda-RBPT half-order deceleration growl pulse!
              const gritRand = 0.68 + 0.64 * this.overrunRand();
              this.pAmp[c] = cylStr * gritRand * (0.20 + 0.14 * engBrk) * (0.75 + 0.35 * hotPipe);
              this.pA[c] = 26 + 14 * engBrk;
              this.pB[c] = 11.5 * CYL_DECAY_TRIM[c];
              this.crankVel += rippleBase * cylStr * 0.48;
            } else {
              const coastPump = (1 - activeBurn) * (0.20 + 0.12 * engBrk) * (0.65 + 0.45 * hotPipe);
              const loadEnv = (0.58 + 0.54 * effLoad + 0.16 * plateOpen + 0.42 * tipIn + 0.24 * spin + 0.58 * idleFrac) * (0.90 + 0.24 * boostN);
              this.pAmp[c] = cylStr * loadEnv * (coastPump + (0.14 + 0.86 * activeBurn));
              this.pA[c] = (44 + 92 * hard + 22 * tb + 24 * idleFrac) * (0.94 + 0.12 * CYL_TRIM[c]);
              this.pB[c] = (16.5 - 3.6 * hard) * CYL_DECAY_TRIM[c];
              this.crankVel += rippleBase * cylStr * (0.74 + 0.46 * effLoad);
            }
            this.mechEnv = Math.min(1.5, this.mechEnv + 0.62 * cylStr);

            // Rev-limiter afterfire light-off in hot turbine/collector
            if (this.unburned > 0.32) {
              const popScale = Math.min(1.65, this.unburned * (0.55 + 0.42 * this.cutRand()));
              this.popEnergy = Math.min(1.95, this.popEnergy + popScale);
              this.unburned = 0;
            }
            // Dry irregular collector relight pop on pit-limiter recovery (isolated from cutSeed!)
            if (this.pitLimUnburned > 0.22) {
              const pRand = 0.65 + 0.70 * this.overrunRand();
              this.pitLimPopEnv = Math.min(1.45, this.pitLimPopEnv + this.pitLimUnburned * 0.58 * pRand);
              this.pitLimUnburned = 0;
            }
          } else {
            this.pAmp[c] = cylStr * (deactOn ? 0.045 : 0.08);
            this.pA[c] = 22;
            this.pB[c] = 19;
            this.crankVel += rippleBase * 0.12;
          }

          // 2026 Anti-lag & overrun exhaust collector crackles (isolated from cutSeed!)
          if (rawLoad < 0.10 && blip < 0.12 && rawRpm > 2100 && hotPipe > 0.08 && (this.overrunFuelAcc > 0.028 || engBrk > 0.14)) {
            const crackleProb = clamp(
              hotPipe * (0.018 + 0.068 * this.overrunFuelAcc + 0.055 * engBrk) * (1 + 1.15 * this.overrunPopChain),
              0, 0.30
            );
            if (this.overrunRand() < crackleProb) {
              this.overrunFuelAcc *= 0.85;
              const pAmp = (0.52 + 0.44 * this.overrunRand()) * (0.74 + 0.26 * tb) * (0.85 + 0.28 * this.overrunPopChain);
              this.overrunPopEnv = Math.min(1.32, this.overrunPopEnv + pAmp * 0.88);
              if (this.overrunRand() < 0.24 + 0.18 * engBrk) {
                this.overrunBangEnv = Math.min(0.96, this.overrunBangEnv + pAmp * 0.48);
              }
              this.overrunPopChain = Math.min(0.85, this.overrunPopChain + 0.26);
            } else {
              this.overrunPopChain *= 0.56;
            }
          } else {
            this.overrunPopChain *= 0.52;
          }
        }

        // Detect crossing IVO -> arm crank-locked pressurized 6-cylinder snorkel suction pulse
        if (prevTh < IVO_DEG && th >= IVO_DEG) {
          this.inActive[c] = 1;
          this.inU[c] = Math.max(0, (th - IVO_DEG) / CYCLE_DEG);
          this.inTs[c] = this.inU[c] / Math.max(6, instRpm / 120);
          this.inPrev[c] = 0;
          const inCov = clamp(1 + this.noise() * (0.22 + 0.14 * idleFrac + 0.12 * (1 - effLoad)), 0.56, 1.44);
          this.inAmp[c] = CYL_TRIM[c] * inCov * (0.72 + 0.26 * effLoad + 0.10 * plateOpen + 0.34 * tipIn + 0.22 * engBrk + 0.26 * boostN);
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
          const pe = clamp(1.0 + 0.22 * bOut, 0.35, 4.5);
          let pCyl = this.cylP[c];
          const hi = pCyl > pe ? pCyl : pe;
          const lo = pCyl > pe ? pe : pCyl;
          const ratio = Math.max(lo / Math.max(0.05, hi), 0.528);
          const psi = Math.sqrt(Math.max(0, 1 - ratio)) * hi;
          qEx = (pCyl > pe ? 1 : -1) * this.kFlow * exLift * psi;
          pCyl *= 1 - GAMMA * (dv + qEx * dDeg) / Math.max(0.05, vol);
          this.cylP[c] = clamp(pCyl, 0.12, 180);
        } else if (th > EVO_DEG + EV_DUR || th < EVO_DEG) {
          this.cylOpen[c] = 0;
        }

        // Evaluate crank-phase Gaussian-onset pressure pulse gradient (dp / dCycle)
        let gradEx = 0;
        if (this.pActive[c]) {
          const u = this.pU[c];
          const ts = this.pTs[c];
          const b = this.pB[c];
          if (u > 0.58 || b * u > 9) {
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
            if (deactOn && DEACT_FIRE[c]) deactExcite += pVal * CYL_TRIM[c];
            mechBlock += pVal;
            monoCoupleSum += pVal * MONO_COUPLE[c];
            this.pU[c] = u + dCycle;
            this.pTs[c] = ts + invSr;
          }
        } else {
          this.pGradLP[c] *= cGradIdle;
          gradEx = this.pGradLP[c] * 0.0155;
        }

        // Per-cylinder exhaust-port Mach shear turbulence modulated by valve lift * cylinder pressure
        const portMach = exLift * Math.min(20, this.cylP[c]) * 0.048;
        portMachEnv += portMach;
        const cylMach = machShear * portMach * (0.28 + 0.18 * plateOpen + 0.20 * effLoad + 0.14 * tipIn + 0.14 * boostN) * (isBankB ? -1 : 1);

        // Per-cylinder acoustic N-wave shock steepening BEFORE entering each unequal 3-into-1 primary!
        const portDrive = qEx * (0.96 + 0.36 * effLoad)
          + gradEx * (1.12 + 0.30 * effLoad + 0.24 * plateOpen + 0.34 * tipIn) * (1 + 0.22 * this.rushLP);
        const shockDrive = Math.tanh(gShock * portDrive + 0.24 * portDrive * portDrive) * invShockNorm + cylMach;
        const primOut = this.primPipes[c].step(shockDrive);

        if (isBankB) {
          bankBDrive += primOut;
          bankBOpen += exLift;
        } else {
          bankADrive += primOut;
          bankAOpen += exLift;
        }

        // Evaluate crank-locked 6-cylinder pressurized snorkel suction pulse
        let gradIn = 0;
        let inValNow = 0;
        if (this.inActive[c]) {
          const u = this.inU[c];
          const ts = this.inTs[c];
          if (u > 0.52 || 15 * u > 9) {
            this.inActive[c] = 0;
            this.inPrev[c] = 0;
          } else {
            const on = 1 - Math.exp(-(ts * ts) * invOnset2);
            inValNow = this.inAmp[c] * on * (1 - Math.exp(-(36 + 22 * plateOpen) * u)) * Math.exp(-14.5 * u);
            const gRaw = (inValNow - this.inPrev[c]) * invDCycle;
            this.inPrev[c] = inValNow;
            this.inGradLP[c] += gradK * (gRaw - this.inGradLP[c]);
            gradIn = this.inGradLP[c] * 0.0175;
            stackCoupleSum += inValNow * STACK_COUPLE[c];
            this.inU[c] = u + dCycle;
            this.inTs[c] = ts + invSr;
          }
        } else {
          this.inGradLP[c] *= cGradIdle;
          gradIn = this.inGradLP[c] * 0.0175;
        }
        const dvIn = inLift > 1e-4 ? Math.max(0, DVOL_TAB[idx0] + frac * (DVOL_TAB[idx0 + 1] - DVOL_TAB[idx0])) * inLift : 0;
        const bankInTrim = isBankB ? 0.86 : 1.14;
        stackCoupleSum += dvIn * STACK_COUPLE[c] * (0.58 + 0.26 * effLoad + 0.18 * plateOpen + 0.36 * engBrk);
        const cylInWave = gradIn * (0.96 + 0.24 * this.flowLP)
          + dvIn * CYL_TRIM[c] * (1.58 + 0.72 * effLoad + 0.48 * plateOpen + 0.90 * tipIn + 0.55 * engBrk);
        if (isBankB) bankBIn += cylInWave;
        else bankAIn += cylInWave;
        intakeWaveSum += cylInWave * bankInTrim;
      }

      // Per-bank physical firing envelopes (synchronized pit-limiter staccato & razor-crisp windowed redline!)
      const cutFloor = this.limCutState === 1 ? 0.05 : (pitChopGate ? 0.09 : 0.22);
      if (this.lastIgnitedA) this.fireEnvA += (1.0 - this.fireEnvA) * this.cFireUp;
      else this.fireEnvA += (cutFloor - this.fireEnvA) * this.cFireDown;
      if (this.lastIgnitedB) this.fireEnvB += (1.0 - this.fireEnvB) * this.cFireUp;
      else this.fireEnvB += (cutFloor - this.fireEnvB) * this.cFireDown;
      this.fireEnv = 0.5 * (this.fireEnvA + this.fireEnvB);
      // During off-throttle 3-of-6 deactivation, keep full waveguide gain so the asymmetric cylinder-cut pulses shine!
      const fireModA = deactOn ? 1.0 : (0.04 + 0.96 * this.fireEnvA);
      const fireModB = deactOn ? 1.0 : (0.04 + 0.96 * this.fireEnvB);
      const fireMod = deactOn ? 1.0 : (0.04 + 0.96 * this.fireEnv);

      // Feed twin 3-into-1 log header banks into turbine volute
      const aOpenA = Math.min(1.5, bankAOpen * 0.44);
      const aOpenB = Math.min(1.5, bankBOpen * 0.44);
      this.bankA.fIn = ((1 - aOpenA) / (1 + aOpenA)) * bankABack + bankADrive * fireModA * 1.18;
      this.bankB.fIn = ((1 - aOpenB) / (1 + aOpenB)) * bankBBack + bankBDrive * fireModB * 1.18;

      // Collector & Wastegate Excitations
      this.popEnergy *= this.popDecay;
      this.overrunPopEnv *= this.overrunPopDec;
      this.overrunBangEnv *= this.overrunBangDec;
      this.pitLimPopEnv *= this.pitLimPopDec;
      this.blipBarkEnv *= this.blipBarkDec;
      this.upshiftCrackEnv *= this.upshiftCrackDec;
      this.wgCrackEnv *= this.wgCrackDec;
      this.wgDumpEnv *= this.wgDumpDec;
      this.surgeEnv *= this.surgeDec;

      const pitLimRaw = this.pitLimPopEnv > 1e-4 ? this.pitLimPopEnv * (0.58 + 0.42 * wA) * 1.45 : 0;
      const blipBarkRaw = this.blipBarkEnv > 1e-4 ? this.blipBarkEnv * (0.55 + 0.45 * wA) * (0.68 + 0.32 * tb) * 1.18 : 0;
      const upshiftRaw = this.upshiftCrackEnv > 1e-4 ? this.upshiftCrackEnv * (0.52 + 0.48 * wA) * 1.15 : 0;
      const limRaw = (this.popEnergy > 1e-4 ? this.popEnergy * (0.55 + 0.45 * wA) * 1.65 : 0)
        + blipBarkRaw * 0.85 + pitLimRaw * 0.92 + upshiftRaw * 0.82;
      const limCrack = this.limCrackF.stepUnitBP(limRaw) * 1.68;

      const overrunRaw = (this.overrunPopEnv > 1e-4 ? this.overrunPopEnv * (0.52 + 0.48 * wA) * 1.15 : 0)
        + (this.overrunBangEnv > 1e-4 ? this.overrunBangEnv * (0.65 + 0.35 * wA) * 0.68 : 0)
        + pitLimRaw * 0.72;
      const overrunCrack = Math.tanh(this.overrunCrackF.stepUnitBP(overrunRaw) * 1.35) * 1.15;

      // 2026 External Wastegate Screamer-Pipe Crack & High-Boost Bypass Rasp + Dump Hiss
      const highBoostBleed = smoothstep(2.55, 3.55, this.boostBar) * plateOpen * (0.26 + 0.26 * tb);
      const wgScreamerExc = (this.wgCrackEnv * 1.65 + highBoostBleed) * (0.54 * wA + 0.46 * this.rushLP);
      const wgScreamerSig = this.wgScreamerF.stepUnitBP(wgScreamerExc) * (2.20 + 0.78 * this.tvRecedeSmooth);
      const wgDumpSig = this.wgDumpF.stepUnitBP(this.wgDumpEnv * wA) * 1.28;

      let lashSig = 0;
      if (this.lashOscEnv > 1e-4) {
        this.lashOscEnv *= this.lashDec;
        this.lashOscPh += (118 + 48 * tb) * invSr;
        if (this.lashOscPh >= 1) this.lashOscPh -= 1;
        lashSig = this.lashOscEnv * Math.sin(TWO_PI * this.lashOscPh) * 0.32;
      }

      const turbJet = this.jetBP.stepUnitBP(wA) * (0.12 + 0.24 * effLoad + 0.22 * plateOpen + 0.14 * tb + 0.14 * engBrk + 0.16 * boostN);
      this.jColl.src = limCrack * 0.88 + overrunCrack * 0.68 + turbJet * 0.28 + wgScreamerSig * 0.42 + lashSig * 0.36;

      // Run twin-bank 3-into-1 -> turbine volute -> center tailpipe scattering junctions
      const js = this.junctions;
      for (let j = 0; j < js.length; j++) js[j].run();

      // Open tailpipe boundary: realistic turbine-damped reflection (-0.60 eliminates narrow comb notches!)
      const tailTube = this.tail;
      this.tailLp += (tailTube.fOut - this.tailLp) * this.tailReflK;
      tailTube.bIn = -0.60 * this.tailLp;
      const tailVel = tailTube.fOut - tailTube.bIn;

      for (let t = 0; t < tubes.length; t++) tubes[t].write();

      // ---------------------------------------------------------------------
      // Output 0 (`pipe`): 2024–2026 1.6L 90° V6 Stationary Physical Formant Bank
      // ---------------------------------------------------------------------
      const radLP = this.radHP.stepLP(tailVel);
      const radOut = tailVel * 1.06 - radLP * 0.38;
      const bankSum = bankADrive * fireModA + bankBDrive * fireModB;
      const bankDiff = bankADrive * fireModA - bankBDrive * fireModB;
      const collWave = this.jColl.p;

      // Band 1a: Tight Carbon-Floor Sub-Chest (108 Hz)
      const jetSub = (wA * 0.30 + this.rushLP * 0.70) * (0.26 + 0.50 * effLoad + 0.22 * tipIn) * (0.30 + 0.70 * Math.min(2.0, portMachEnv * 1.5));
      const monoDrive = monoCoupleSum * (0.30 + 0.28 * effLoad + 0.12 * tipIn) + tailVel * 0.38 + bankDiff * 0.36 + jetSub * 0.72 + this.overrunBangEnv * 0.28 * this.rushLP;
      const monocoqueSub = this.monocoqueF.stepUnitBP(monoDrive)
        * (1.25 * idleFrac + (0.55 + 1.08 * effLoad + 0.28 * tipIn + 0.18 * spin) * (1 - 0.30 * idleFrac)) * fireMod;

      // Band 1b: Muscular 1.5x V6 Baritone Chest (255 Hz, Q=0.85 — warm chesty V6, zero 293 Hz spike!)
      const chestPunch = this.chestF.stepUnitBP(monoCoupleSum * (0.32 + 0.28 * effLoad) + tailVel * 0.54 + collWave * 0.46 + bankDiff * 0.44 + jetSub * 0.52)
        * (1.35 * idleFrac + (0.58 + 1.18 * effLoad + 0.28 * tipIn + 0.18 * spin) * (1 - 0.30 * idleFrac)) * fireMod;

      // Band 2: Un-Notchable Core 3.0x V6 Throat (590 Hz * egtRatio, wide Q=0.90 + in-phase pre-turbine bankSum!)
      const baritoneRoar = this.baritoneF.stepUnitBP(radOut * 0.90 + bankSum * 0.44 + collWave * 0.42 + bankDiff * 0.28 + machShear * portMachEnv * 0.22 + idleExcite * 0.92 * (0.65 + 0.35 * this.rushLP))
        * (2.65 * idleFrac + (0.90 + 1.24 * effLoad + 0.26 * plateOpen + 0.34 * tipIn + 0.28 * boostN) * (1 - 0.22 * idleFrac) * (1 - 0.68 * pitLim) * (1 - 0.32 * this.tvRecedeSmooth)) * fireMod;

      // Band 3: Un-Notchable 4.5x/6.0x Raw MGU-H-Free 2026 V6 Exhaust Snarl (1,180 Hz * egtRatio + rear tailpipe directivity!)
      const hornBark = this.hornBarkF.stepUnitBP(radOut * (0.98 + 0.48 * pitLim) + bankSum * (0.38 + 0.32 * this.tvRecedeSmooth) + bankDiff * (0.36 + 0.30 * this.tvRecedeSmooth) + tailVel * 0.28 + machShear * portMachEnv * 0.44 * (0.55 + 0.45 * effLoad)
        + idleExcite * 0.95 * (0.50 + 0.50 * this.rushLP) + blipBarkRaw * 1.85 + pitLimRaw * 5.20 + upshiftRaw * 1.55)
        * (2.35 * idleFrac + (0.58 + 0.76 * effLoad + 0.38 * plateOpen + 0.52 * tipIn + 0.96 * blip + 0.65 * pitLim + 0.30 * spin + 0.32 * boostN + 0.72 * this.tvRecedeSmooth) * (1 - 0.20 * idleFrac)) * fireMod;

      // Band 4: 9.0x Turbine-Exit Exhaust Rip (2,250 Hz * egtRatio)
      const plateBloom = smoothstep(0.14, 0.94, plateOpen) * (0.35 + 0.65 * plateOpen);
      const raspLayer = this.raspBP.stepUnitBP(radOut * 0.94 + bankSum * (0.18 + 0.16 * this.tvRecedeSmooth) + bankDiff * (0.18 + 0.16 * this.tvRecedeSmooth) + machShear * portMachEnv * 0.34 * (0.55 + 0.45 * plateOpen))
        * (0.20 + 0.34 * effLoad + 0.98 * plateBloom + 0.72 * tipIn + 0.96 * blip + 0.40 * pitLim + 0.48 * spin + 0.42 * boostN + 0.42 * this.tvRecedeSmooth) * fireMod;

      // Band 5: Fiery 2026 High-Flow Turbine Exhaust Air (4,100 Hz) & Supersonic Screamer Air (6,400 Hz)
      const screamLayer = this.screamBP.stepUnitBP(radOut * 0.96 + machShear * portMachEnv * 0.32 * (0.55 + 0.45 * plateOpen))
        * (0.14 + 0.22 * effLoad + 1.10 * plateBloom + 0.72 * tipIn + 0.94 * blip + 0.54 * spin + 0.48 * boostN) * (0.56 + 0.44 * tb) * fireMod;
      const machAirExc = radOut * 3.85 + wA * (0.28 + 0.72 * Math.min(2.2, portMachEnv * 1.5)) * (0.16 + 0.19 * plateOpen + 0.16 * boostN);
      const airLayer = this.airBP.stepUnitBP(machAirExc)
        * (0.26 + 0.46 * effLoad + 4.45 * plateBloom + 0.78 * tipIn + 0.68 * blip + 0.54 * spin) * (0.94 - 0.16 * tb) * fireMod;

      // Urgent 4,050 RPM F1 V6 Idle Bark (104 Hz + 420 Hz, strictly idleFrac -> 0 above 1,750 sim RPM!)
      const idleThump = this.idleBodyF.stepUnitBP(idleExcite * (0.62 + 0.38 * this.rushLP) + tailTube.fOut * 0.42) * (3.55 * idleFrac);
      const idleChuff = this.idleChuffF.stepUnitBP((wA * 0.46 + this.rushLP * 0.54) * (0.55 + 0.98 * idleExcite) + radOut * 0.75) * (5.95 * idleFrac);

      // Honda-RBPT / 2026 Off-Throttle 3-of-6 Cylinder-Deactivation Gritty Deceleration Growl!
      // Rich dual-band (225 Hz chest rumble + 475 Hz rattling dry exhaust bark); raw pipe WOT-vs-Coast stays > 14.5 dB!
      const deactSrc = deactExcite * 0.94 + bankDiff * 0.62 + radOut * 0.66 + (wA * 0.32 + this.rushLP * 0.68) * 0.22;
      const deactGrowl = (this.deactGrowlF.stepUnitBP(deactSrc) * 0.95 + this.deactThroatF.stepUnitBP(deactSrc) * 1.35)
        * this.deactBlend * (0.28 + 0.26 * engBrk) * (0.72 + 0.28 * hotPipe);
      const hotCoastBoost = 0.14 + 0.36 * hotPipe * smoothstep(0.15, 0.70, engBrk);
      const coastHollow = (1 - effLoad) * (0.30 + 0.42 * engBrk) * hotCoastBoost
        * (this.baritoneF.ic1 * 0.46 + this.chestF.ic1 * 0.34 + radOut * 0.48 + turbJet * 0.24);
      const tailJet = turbJet * (0.36 + 0.32 * effLoad + 0.22 * plateOpen + 0.16 * boostN);

      // ---------------------------------------------------------------------
      // Output 2 (`aux`): Always-Alive Aerodynamic Turbo Whistle + Surge Flutter +
      // 2026 350 kW MGU-K (Deploy + Super-Clipping + Downward-Sweeping Regen) +
      // Cockpit/T-Cam 3-of-6 Deactivation Tub Throb + 500-Bar GDI + Pneumatic Valves
      // ---------------------------------------------------------------------
      this.gdiEnv *= this.gdiDec;
      this.valveEnv *= this.valveDec;

      // 1. Natural Aerodynamic Turbocharger Compressor Blade-Pass Whistle (74% airflow SVF / 26% turbulence-AM blade carrier)
      this.turbPhase += this.compHz1 * invSr;
      if (this.turbPhase >= 1) this.turbPhase -= Math.floor(this.turbPhase);
      this.turbPhase2 += this.compHz2 * invSr;
      if (this.turbPhase2 >= 1) this.turbPhase2 -= Math.floor(this.turbPhase2);
      const tPh1 = TWO_PI * this.turbPhase;
      const tPh2 = TWO_PI * this.turbPhase2;
      const turbTurbAM = 0.70 + 0.30 * this.flowLP;
      const compCarrier = (Math.sin(tPh1) * 0.70 + Math.sin(2 * tPh1 + 0.35) * 0.18 + Math.sin(tPh2) * 0.28) * turbTurbAM;
      const compRes = this.compWhistleF1.stepUnitBP(wB) * 1.65 + this.compWhistleF2.stepUnitBP(wA) * 1.05;
      const spoolCurve = Math.pow(this.turbSpool, 1.15);
      const cutAuxGate = (pitChopGate || this.limCutState === 1) ? (0.12 + 0.88 * this.fireEnv) : 1.0;
      const compLevel = (0.032 * idleFrac + spoolCurve * (0.28 + 0.42 * plateOpen + 0.14 * this.deactBlend + 0.24 * tipIn)) * cutAuxGate;
      const compWhistle = (compCarrier * 0.26 + compRes * 0.74) * compLevel;
      const compAirRush = this.compAirF.stepUnitBP(wB * (0.45 + 0.55 * this.flowLP))
        * (boostN * (0.24 + 0.46 * plateOpen + 0.32 * tipIn)) * cutAuxGate;

      // 2. Punchy 20–24 Hz Compressor Surge Flutter ("stu-tu-tu") on rapid high-boost throttle lift
      let surgeSig = 0;
      if (this.surgeEnv > 0.005) {
        this.surgePh += this.surgeHz * invSr;
        if (this.surgePh >= 1) this.surgePh -= 1;
        const chop = 0.5 + 0.5 * Math.sin(TWO_PI * this.surgePh);
        const pulse = chop * chop * chop;
        surgeSig = (this.surgeF.stepUnitBP(wB * 1.85 + compCarrier * 0.28) * 1.25
          + this.compAirF.ic1 * 0.42) * this.surgeEnv * pulse * 2.15;
      }

      // 3. 2026 350 kW MGU-K Electric Deployment Whine (+ Audible Top-Speed Super-Clipping Harvest Inflection!)
      let mgukDeploySig = 0;
      if (this.deploySmooth > 0.002 || this.superClipSmooth > 0.002) {
        this.mgukPh1 += this.mgukHz * invSr;
        if (this.mgukPh1 >= 1) this.mgukPh1 -= Math.floor(this.mgukPh1);
        this.mgukPh2 += this.mgukCarHz * invSr;
        if (this.mgukPh2 >= 1) this.mgukPh2 -= Math.floor(this.mgukPh2);
        const mP1 = TWO_PI * this.mgukPh1;
        const mCar = TWO_PI * this.mgukPh2;
        const mRaw = Math.sin(mP1) * 0.62 + Math.sin(2 * mP1 + 0.4) * 0.24 + Math.sin(3 * mP1 + 0.8) * 0.08;
        const mClipUndertone = Math.sin(0.75 * mP1 + 0.5) * 0.55 + Math.sin(1.5 * mP1) * 0.25;
        const mSic = (Math.sin(mCar) * 0.55 + Math.sin(mCar + mP1 * 0.30) * 0.25 + Math.sin(mCar - mP1 * 0.30) * 0.20) * 0.15;
        const mShaped = Math.tanh((mRaw + mSic) * 1.25);
        const mColored = mShaped * 0.62 + this.mgukResF.stepUnitBP(mShaped) * 0.55;
        mgukDeploySig = (mColored * 0.40 * this.deploySmooth + Math.tanh((mClipUndertone + mSic * 0.8) * 1.2) * 0.20 * this.superClipSmooth) * cutAuxGate;
      }

      // 4. 2026 350 kW MGU-K Rear-Axle Regenerative Braking Howl (balanced smoothly behind Honda-RBPT growl!)
      let mgukRegenSig = 0;
      if (this.regenSmooth > 0.002) {
        this.regenPh1 += this.regenHz * invSr;
        if (this.regenPh1 >= 1) this.regenPh1 -= Math.floor(this.regenPh1);
        this.regenPh2 += this.regenCarHz * invSr;
        if (this.regenPh2 >= 1) this.regenPh2 -= Math.floor(this.regenPh2);
        const rP1 = TWO_PI * this.regenPh1;
        const rCar = TWO_PI * this.regenPh2;
        const rRaw = Math.sin(rP1) * 0.64 + Math.sin(1.5 * rP1 + 0.3) * 0.16 + Math.sin(2 * rP1 + 0.6) * 0.20;
        const rSic = (Math.sin(rCar) * 0.55 + Math.sin(rCar - rP1 * 0.25) * 0.30) * 0.14;
        const rShaped = Math.tanh((rRaw + rSic) * 1.30);
        const rColored = rShaped * 0.58 + this.mgukResF.stepUnitBP(rShaped) * 0.58;
        mgukRegenSig = rColored * 0.21 * this.regenSmooth;
      }

      // 5. Cockpit/T-Cam Carbon-Tub 3-of-6 Deactivation Braking Throb + Dry Rattling Bark (aux-only; 0 when aux===null!)
      const deactTubSrc = deactExcite * 1.40 + bankDiff * 0.90 + monoCoupleSum * 0.55;
      const deactTubThrob = aux
        ? (this.deactTubF.stepUnitBP(deactTubSrc) * 0.92 + this.deactTubThroatF.stepUnitBP(deactTubSrc + radOut * 0.55) * 1.18)
          * this.deactBlend * (0.58 + 0.58 * engBrk) * (0.75 + 0.25 * hotPipe)
        : 0;

      // 6. Crisp Impulsive 500-Bar Piezo Direct-Injection Ticks & Pneumatic Nitrogen Valvetrain Chatter (zero white hiss!)
      const gdiPulse = this.gdiEnv * (0.55 + 0.45 * wB);
      const gdiSig = (this.gdiTickLoF.stepUnitBP(gdiPulse) * 0.68 + this.gdiTickHiF.stepUnitBP(gdiPulse) * 0.58)
        * (0.96 * idleFrac + 0.32 * (1 - idleFrac) * (0.45 + 0.55 * effLoad));
      const valvePulse = this.valveEnv * (0.50 + 0.50 * wA);
      const valveSig = this.valveSeatF.stepUnitBP(valvePulse) * (0.62 * idleFrac + 0.20 * (1 - idleFrac))
        + this.valveHissF.stepUnitBP(wB * (0.35 + 0.65 * this.valveEnv)) * (0.046 * idleFrac + 0.018 * (1 - idleFrac) * (0.4 + 0.6 * tb));

      const auxPre = compWhistle + compAirRush + surgeSig + wgDumpSig * 0.68 + mgukDeploySig + mgukRegenSig + deactTubThrob + gdiSig + valveSig;
      const auxWarm = this.auxWarmLP.stepLP(Math.tanh(auxPre * 1.05) * 0.88);
      const auxDCed = auxWarm - this.auxDC.stepLP(auxWarm);
      const axA = Math.abs(auxDCed);
      const auxSample = axA <= 0.74
        ? auxDCed
        : Math.sign(auxDCed) * (0.74 + 0.17 * Math.tanh((axA - 0.74) / 0.17));
      if (aux) aux[i] = auxSample;

      // Musical-Knee Asymmetric Steepening + Transparent Soft-Knee Ceiling for Output 0 (`pipe`)
      const auxFold = aux ? 0 : auxSample * 0.14;
      const pipePre = (radOut * (0.46 + 0.44 * effLoad + 0.44 * plateOpen + 0.82 * idleFrac) * fireMod
        + monocoqueSub + chestPunch + baritoneRoar + hornBark + raspLayer + screamLayer + airLayer
        + idleThump + idleChuff + deactGrowl + tailJet + coastHollow
        + wgScreamerSig + wgDumpSig * 0.45
        + limCrack * 1.65 + overrunCrack * 1.52 + lashSig * 0.36)
        * (1 + 0.16 * spinFlutter) + auxFold;
      const kSat = 0.27 + 0.11 * effLoad + 0.07 * tipIn + 0.04 * boostN;
      const xP = pipePre * kSat;
      const asym = xP + 0.14 * xP * xP / (1 + 0.45 * Math.abs(xP));
      const pipeWarm = this.collectorWarmLP.stepLP(Math.tanh(asym) * 0.90);
      const pipeDCed = pipeWarm - this.pipeDC.stepLP(pipeWarm);
      const axP = Math.abs(pipeDCed);
      pipe[i] = axP <= 0.72
        ? pipeDCed
        : Math.sign(pipeDCed) * (0.72 + 0.19 * Math.tanh((axP - 0.72) / 0.19));

      // ---------------------------------------------------------------------
      // Output 1 (`inlet`): Pressurized Overhead Carbon-Fiber Snorkel Airbox
      // ---------------------------------------------------------------------
      this.mechEnv *= this.cMechDec;
      const bankInDiff = bankAIn - bankBIn;
      const pitInGate = pitChopGate ? (0.08 + 0.92 * this.fireEnv) : (this.limCutState === 1 ? (0.10 + 0.90 * this.fireEnv) : 1.0);
      const airExcite = (intakeWaveSum * (0.78 + 0.20 * effLoad + 0.08 * plateOpen + 0.24 * tipIn + 0.18 * boostN)
        + this.flowLP * (0.08 + 0.18 * effLoad * (0.45 + 0.55 * plateOpen) + 0.12 * tipIn)) * pitInGate;
      this.inRunner.fIn = -0.36 * this.inRunner.bOut + airExcite;
      this.jIntake.run();
      this.inPlenum.bIn = -0.52 * this.inPlenum.fOut;
      this.inRunner.write();
      this.inPlenum.write();

      const plenumWave = this.inPlenum.fOut + 0.52 * this.inRunner.fOut;
      const intakePulseAmp = Math.min(2.2, Math.abs(intakeWaveSum) * 1.25);
      const plenumAsym = Math.tanh((plenumWave + 0.30 * plenumWave * Math.abs(plenumWave)) * (0.94 + 0.24 * plateOpen));
      const turbGate = 0.04 + 0.96 * effLoad * (0.50 + 0.50 * plateOpen);
      const mouthTurb = (wB * 0.50 + this.flowLP * 0.50) * (0.30 + 0.70 * intakePulseAmp) * turbGate;
      const blipSnap = Math.max(blip, this.blipBarkEnv * 0.95);
      const inLoadRoot = Math.sqrt(effLoad);

      const coastInPump = (1 - effLoad) * (0.52 + 0.58 * engBrk) * (0.40 + 0.60 * tb)
        * (1 - Math.min(1, (blipSnap + tipIn * 1.4) * 3.0));
      const coastAir = (wB * 0.55 + this.flowLP * 0.45) * (0.35 + 0.65 * intakePulseAmp) * coastInPump;

      // A1 Warm Carbon Snorkel Cavity (208 Hz, wide Q=0.92 — visceral 1.5x carbon-tub chest without 240 Hz mud!)
      const helmExc = stackCoupleSum * (0.48 + 0.22 * plateOpen + 0.30 * coastInPump) + bankInDiff * 0.78 + plenumWave * 0.26 + mouthTurb * (0.42 + 0.58 * plateOpen);
      const helmBark = this.airboxHelm.stepUnitBP(helmExc)
        * (0.04 + inLoadRoot * (1.35 + 0.46 * plateOpen) + 0.26 * tipIn + 0.44 * coastInPump)
        * Math.max(0.08, 1 - 0.84 * blipSnap - 0.35 * tipIn);
      // A2 In-Phase V6 3.0x Carbon Snorkel Throat (560 Hz — balanced in-phase intakeWaveSum + warm 1.5x tub chest!)
      const trumpetHowl = this.airboxTrumpet.stepUnitBP(
        intakeWaveSum * (1.05 + 0.22 * plateOpen) + plenumAsym * 0.68 + bankInDiff * 0.48 + stackCoupleSum * 0.14
        + mouthTurb * (0.66 + 0.54 * plateOpen) + coastAir * 0.82
      ) * (0.05 + inLoadRoot * (1.08 + 0.32 * plateOpen + 0.24 * boostN) + 0.40 * tipIn + 0.88 * coastInPump + 0.22 * spin) * (1 - 0.62 * blipSnap);
      // A3a Carbon-Weave Plenum Snarl (1,580 Hz)
      const carbonSnarl = this.airboxSnarl.stepUnitBP(
        plenumAsym * (1.10 + 1.50 * blipSnap + 0.85 * tipIn) + bankInDiff * 0.36 + plenumWave * 0.36
        + mouthTurb * (0.88 + 1.05 * plateOpen + 0.30 * boostN) + coastAir * 1.25 + blipBarkRaw * 1.50
      ) * (0.04 + inLoadRoot * (1.08 + 0.74 * plateOpen + 0.24 * boostN) + 2.05 * tipIn + 3.40 * blipSnap + 0.92 * coastInPump + 0.28 * spin);
      // A3b Pressurized Boost & Snorkel Ram-Air Rush (3,450 Hz)
      const bladeAir = this.airboxAir.stepUnitBP(
        wB * (0.24 + 0.76 * intakePulseAmp) * (0.16 + 0.84 * Math.max(plateOpen, blipSnap * 0.90, tipIn * 0.85, boostN * 0.65))
        + plenumAsym * 0.96 * Math.max(plateOpen, blipSnap, tipIn * 0.85) + coastAir * 0.22 + blipBarkRaw * 1.35
      ) * (0.02 + inLoadRoot * (0.48 + 0.82 * plateOpen + 0.42 * boostN) + 1.30 * tipIn + 2.55 * blipSnap + 0.14 * coastInPump);
      // Stressed-member carbon-tub intake thrum (118 Hz — warm tactile carbon tub!)
      const blockThrum = this.blockLowF.stepUnitBP(stackCoupleSum * 0.24 + plenumWave * 0.22 + mechBlock * 0.08 + lashSig * 0.44)
        * (0.03 + inLoadRoot * (0.52 + 0.22 * plateOpen) + 0.16 * tipIn + 0.22 * coastInPump)
        * Math.max(0.08, 1 - 0.82 * blipSnap - 0.30 * tipIn);

      const inPre = (helmBark + trumpetHowl + carbonSnarl + bladeAir + blockThrum) * pitInGate;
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
        { name: "brake", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "speed", defaultValue: 0, minValue: 0, maxValue: 130, automationRate: "k-rate" },
        { name: "gear", defaultValue: 1, minValue: 0, maxValue: 8, automationRate: "k-rate" },
        { name: "upshift", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "doppler", defaultValue: 1, minValue: 0.55, maxValue: 1.65, automationRate: "k-rate" },
        { name: "camMode", defaultValue: 0, minValue: 0, maxValue: 4, automationRate: "k-rate" },
        { name: "tvRecede", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
      ];
    }
    engine = new Combustion(sampleRate);
    process(_, outputs, params) {
      const auxOut = outputs[2]?.[0] ?? null;
      this.engine.render(outputs[0][0], outputs[1][0], params.rpm, params.load, params, auxOut);
      return true;
    }
  });
}
