/**
 * AR-01 Physical Tire-Road-Aero Synthesizer (Dual-Stereo AudioWorklet + Offline/Test DSP).
 *
 * Outputs:
 *   Output 0 (Stereo): 4-corner slick tire friction (FL, FR, RL, RR) — progressive loaded
 *                      scrub, viscoelastic limit-grip singing with breakaway pitch sag,
 *                      threshold braking shudder, full lockup rubber tear + flat-spot hop.
 *   Output 1 (Stereo): Road surface & aero environment — coarse race-tarmac macro/micro
 *                      aggregate roll, subtly damped carcass cavity warmth, wheelbase-delayed
 *                      dry chassis expansion-joint seams, real dComp pushrod suspension bumps,
 *                      hollow rubber-thwack FIA sawtooth kerbs (ZERO buzzing sines!), dry
 *                      non-tonal carbon-floor rubber marbles (ZERO water-drip bloops!),
 *                      granular gravel-bed crunch & stone pelts, undulating wet water-sheet
 *                      spray & crisp visor raindrops, and velvety open-cockpit helmet wind.
 *
 * Strictly zero per-sample heap allocations, 100% deterministic across 128-sample quanta,
 * sample-rate invariant across 32–96 kHz, denormal-safe, NaN-proof, and exact 0.0 at rest.
 */

const TWO_PI = Math.PI * 2;
const WHEELBASE_M = 2.75;
const WHEEL_CIRC = TWO_PI * 0.33; // ~2.073 m slick circumference
const KERB_SPACING_M = 0.42;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function finite(v, fallback = 0) {
  return Number.isFinite(v) ? v : fallback;
}

function expCoeff(tauSec, sampleRate) {
  return 1 - Math.exp(-1 / Math.max(1, tauSec * sampleRate));
}

function fade(x, a, b) {
  if (x <= a) return 0;
  if (x >= b) return 1;
  const u = (x - a) / (b - a);
  return u * u * (3 - 2 * u);
}

/** Deterministic xorshift32 PRNG. */
class FastRng {
  constructor(seed) {
    this.state = (seed >>> 0) || 0x2468ace1;
  }
  next() {
    let x = this.state;
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    this.state = x >>> 0;
    return (this.state / 2147483648) - 1;
  }
  rand01() {
    return (this.next() + 1) * 0.5;
  }
}

/** Sample-rate-invariant white & continuous-time pink noise source. */
class SRNoise {
  constructor(seed, sampleRate) {
    this.rng = new FastRng(seed);
    this.srScale = Math.sqrt(sampleRate / 48000);
    this.a0 = expCoeff(1 / (TWO_PI * 22), sampleRate);
    this.a1 = expCoeff(1 / (TWO_PI * 210), sampleRate);
    this.a2 = expCoeff(1 / (TWO_PI * 1750), sampleRate);
    this.s0 = 0;
    this.s1 = 0;
    this.s2 = 0;
    this.white = 0;
    this.pink = 0;
  }
  step() {
    const w = this.rng.next() * this.srScale;
    this.s0 += (w - this.s0) * this.a0;
    this.s1 += (w - this.s1) * this.a1;
    this.s2 += (w - this.s2) * this.a2;
    this.white = w;
    this.pink = (this.s0 * 0.36 + this.s1 * 0.34 + this.s2 * 0.24 + w * 0.14) * 1.12;
  }
  flush() {
    if (Math.abs(this.s0) < 1e-18) this.s0 = 0;
    if (Math.abs(this.s1) < 1e-18) this.s1 = 0;
    if (Math.abs(this.s2) < 1e-18) this.s2 = 0;
  }
}

/** Unconditionally stable Cytomic / Zavalishin TPT State Variable Filter. */
class SVF {
  constructor(sampleRate, freq = 1000, q = 0.707) {
    this.sr = sampleRate;
    this.nyq = sampleRate * 0.44;
    this.ic1eq = 0;
    this.ic2eq = 0;
    this.g = 0;
    this.k = 1 / q;
    this.a1 = 0;
    this.a2 = 0;
    this.a3 = 0;
    this.tune(freq, q);
  }
  tune(freq, q) {
    const fc = clamp(freq, 18, this.nyq);
    const Q = clamp(q, 0.35, 40);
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
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    return v2;
  }
  stepBP(v0) {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    return v1;
  }
  stepHP(v0) {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    return v0 - this.k * v1 - v2;
  }
  stepUnitBP(v0) {
    return this.stepBP(v0) * this.k;
  }
  flush() {
    if (Math.abs(this.ic1eq) < 1e-18) this.ic1eq = 0;
    if (Math.abs(this.ic2eq) < 1e-18) this.ic2eq = 0;
  }
}

/** Smooth continuous-time Ornstein-Uhlenbeck drift process (zero periodic LFO feel). */
class OUDrift {
  constructor(seed, tauSec, sampleRate) {
    this.rng = new FastRng(seed);
    this.a = expCoeff(tauSec, sampleRate);
    this.gain = Math.sqrt(2 * this.a);
    this.val = 0;
  }
  step() {
    this.val += -this.val * this.a + this.rng.next() * this.gain;
    return this.val;
  }
  flush() {
    if (Math.abs(this.val) < 1e-18) this.val = 0;
  }
}

/**
 * Single racing slick tire corner voice (FL / FR / RL / RR).
 *
 * Authentic ACC/iRacing rubber-friction architecture:
 *   - NO kazoo sawtooth oscillator, NO harmonic 1x/2x/3x vowel-formant stack!
 *   - Wideband, gritty, viscous vulcanized-rubber scrub (Stage 1) transitioning seamlessly
 *     into noise-excited viscoelastic rubber-carcass singing (Stage 2, two inharmonic medium-Q
 *     modes with authentic breakaway pitch sag past peak grip!) and visceral locked-wheel
 *     rubber shear + hollow flat-spot carcass hop (Stage 3).
 *   - Front slicks naturally voice ~1.35x higher & crisper than wider rear slicks for
 *     instant understeer vs oversteer audio telemetry!
 */
class CornerTire {
  constructor(sampleRate, isFront, side) {
    this.sr = sampleRate;
    this.invSr = 1 / sampleRate;
    this.isFront = isFront;
    this.side = side; // -1 left, +1 right
    const cornerIdx = (isFront ? 0 : 2) + (side < 0 ? 0 : 1);
    const seedBase = 0x3190f12b ^ (cornerIdx * 0x9e3779b1);
    const det = [0.976, 1.028, 0.968, 1.032][cornerIdx];
    this.det = det;

    this.noise = new SRNoise(seedBase ^ 0x13, sampleRate);
    this.grainRng = new FastRng(seedBase ^ 0x37);
    this.ouPitch = new OUDrift(seedBase ^ 0x55, 0.22, sampleRate);
    this.ouTex = new OUDrift(seedBase ^ 0x73, 0.12, sampleRate);
    this.ouPatch = new OUDrift(seedBase ^ 0x91, 0.08, sampleRate);

    // Control smoothing
    this.cSlipAtk = expCoeff(0.012, sampleRate);
    this.cSlipRel = expCoeff(0.042, sampleRate);
    this.cLoad = expCoeff(0.015, sampleRate);
    this.cLock = expCoeff(0.014, sampleRate);
    this.cSlow = expCoeff(0.055, sampleRate);

    this.slipS = 0;
    this.loadS = 1;
    this.lockS = 0;
    this.preS = 0;
    this.speedS = 0;

    // Wheel-rotation tread roughness & pre-lock shudder phases
    this.wheelPh = cornerIdx * 0.23;
    this.shudderPh = cornerIdx * 0.37;
    this.hopPh = cornerIdx * 0.19;
    this.grainPh = 0;
    this.grainEnv = 0;
    this.grainDec = Math.exp(-1 / (0.0026 * sampleRate));

    // Stage 1: Loaded broadband rubber-on-aggregate scrub (tactile, tacky rubber grip — NOT water hiss!)
    const fScrubLo = (isFront ? 520 : 320) * det;
    const fScrubHi = (isFront ? 1320 : 810) * det;
    this.scrubLoF = new SVF(sampleRate, fScrubLo, 1.35);
    this.scrubHiF = new SVF(sampleRate, fScrubHi, 1.45);

    // Stage 2: Multi-Patch Clustered Viscoelastic Rubber Singing (ACC / iRacing secret sauce!)
    // 3 tightly clustered (±4.2%) rubber tread-block resonators excited by textured friction +
    // subtle phase-jittered stick-slip micro-oscillation: beats and sings like REAL SCREAMING
    // VULCANIZED SLICK RUBBER — zero kazoo organ, zero flat white-noise wind!
    this.baseSingHz = (isFront ? 980 : 615) * det;
    this.singClusterA = new SVF(sampleRate, this.baseSingHz * 0.955, 8.2);
    this.singClusterB = new SVF(sampleRate, this.baseSingHz * 1.000, 9.5);
    this.singClusterC = new SVF(sampleRate, this.baseSingHz * 1.048, 7.8);
    this.singShoulder = new SVF(sampleRate, this.baseSingHz * 1.54, 4.8); // subtle inharmonic shoulder
    this.singGritF = new SVF(sampleRate, (isFront ? 1820 : 1180) * det, 1.25);
    this.patchPhA = cornerIdx * 0.17;
    this.patchPhB = cornerIdx * 0.43 + 0.31;

    // Stage 3: Full lockup piercing vulcanized-rubber screech + hollow pneumatic flat-spot carcass hop
    this.lockScreechA = new SVF(sampleRate, (isFront ? 1240 : 880) * det, 6.2);
    this.lockScreechB = new SVF(sampleRate, (isFront ? 1890 : 1360) * det, 5.4);
    this.lockRaspF = new SVF(sampleRate, (isFront ? 2950 : 2180) * det, 1.35);
    this.carcassHopF = new SVF(sampleRate, (isFront ? 104 : 92) * det, 2.2);
    this.hopEnv = 0;
    this.hopDec = Math.exp(-1 / (0.015 * sampleRate));

    // Wet hydro-slip filter
    this.wetSlipF = new SVF(sampleRate, (isFront ? 2450 : 1850) * det, 1.05);

    // Corner DC blocker
    this.dcX = 0;
    this.dcY = 0;
    this.dcR = Math.exp(-TWO_PI * 34 / sampleRate);

    this.tuneCtr = cornerIdx * 9;
    this.tuneStride = Math.max(16, Math.round(sampleRate * 0.0018));
  }

  flush() {
    this.noise.flush();
    this.ouPitch.flush();
    this.ouTex.flush();
    this.ouPatch.flush();
    this.scrubLoF.flush();
    this.scrubHiF.flush();
    this.singClusterA.flush();
    this.singClusterB.flush();
    this.singClusterC.flush();
    this.singShoulder.flush();
    this.singGritF.flush();
    this.lockScreechA.flush();
    this.lockScreechB.flush();
    this.lockRaspF.flush();
    this.carcassHopF.flush();
    this.wetSlipF.flush();
    if (this.grainEnv < 1e-12) this.grainEnv = 0;
    if (this.hopEnv < 1e-12) this.hopEnv = 0;
    if (Math.abs(this.dcY) < 1e-18) this.dcY = 0;
  }

  step(speed, slip, load, lock, preLock, temp, wet, offTrack, dop) {
    // Exact 0.0 fast-path when tire is unloaded, stopped, or rolling without slip
    const want = speed > 0.25 && load > 0.005 && (slip > 0.04 || lock > 0.02 || preLock > 0.04);
    if (!want && this.slipS < 1e-4 && this.lockS < 1e-4 && this.preS < 1e-4 &&
        this.hopEnv < 1e-5 && Math.abs(this.dcY) < 1e-7) {
      this.slipS = 0;
      this.lockS = 0;
      this.preS = 0;
      return 0;
    }

    // Immediate zero when corner goes airborne / unloaded (prevents phantom airborne squeal!)
    const loadClamped = clamp(load, 0, 1.5);
    if (loadClamped <= 0.001) {
      this.loadS *= 0.85;
      if (this.loadS < 1e-5) {
        this.loadS = 0;
        this.slipS = 0;
        this.lockS = 0;
        this.preS = 0;
        this.dcX = 0;
        this.dcY = 0;
        return 0;
      }
    } else {
      this.loadS += (loadClamped - this.loadS) * this.cLoad;
    }

    const cSl = slip > this.slipS ? this.cSlipAtk : this.cSlipRel;
    this.slipS += (slip - this.slipS) * cSl;
    this.lockS += (lock - this.lockS) * this.cLock;
    this.preS += (preLock - this.preS) * this.cLock;
    this.speedS += (speed - this.speedS) * this.cSlow;

    const sp = this.speedS;
    const sl = this.slipS;
    const ld = this.loadS;
    const lk = this.lockS;
    const pre = this.preS;
    const moveGate = fade(sp, 0.6, 5.5);
    const loadGain = Math.sqrt(ld) * (1 - 0.55 * offTrack);
    if (moveGate * loadGain < 1e-5) return 0;

    this.noise.step();
    const wn = this.noise.white;
    const pn = this.noise.pink;
    const ouP = clamp(this.ouPitch.step(), -1.5, 1.5);
    const ouT = clamp(this.ouTex.step(), -1.5, 1.5);
    const ouG = clamp(this.ouPatch.step(), -1.5, 1.5);

    // Tire compound thermal stiffness factor (cold slick = slightly sharper/harder, hot = meatier)
    const tempNorm = clamp((temp - 40) / 80, 0, 1);
    const dryMul = 1 - 0.64 * wet;
    const spNorm = clamp(sp / 55, 0, 1.2);

    // Wheel-rotation tread modulation & coarse-tarmac grain impulses
    const wheelHz = (sp * (1 - 0.85 * lk) / WHEEL_CIRC) * dop;
    this.wheelPh += wheelHz * this.invSr;
    if (this.wheelPh >= 1) this.wheelPh -= Math.floor(this.wheelPh);
    const treadPulse = 0.86 + 0.14 * Math.sin(TWO_PI * this.wheelPh);

    // Stochastic rubber-asperity micro-snaps (SR-invariant Poisson renewal)
    const grainRate = clamp(240 + sp * 28 + sl * 380, 100, 1900);
    this.grainPh += grainRate * this.invSr;
    if (this.grainPh >= 1) {
      this.grainPh -= 0.48 + 1.04 * this.grainRng.rand01();
      this.grainEnv = Math.max(this.grainEnv, 0.35 + 0.65 * this.grainRng.rand01());
    }
    this.grainEnv *= this.grainDec;

    // Periodic filter retune (~1.8 ms, exact across 32–96 kHz)
    if (++this.tuneCtr >= this.tuneStride) {
      this.tuneCtr = 0;
      const d = this.det * dop;
      // Authentic breakaway pitch sag: peaks right at optimal peak slip (~1.0),
      // drops naturally ~16–20% as the tire breaks away past peak grip (slip 1.1 -> 1.75)!
      const peakLift = 1 + 0.11 * fade(sl, 0.55, 1.04) - 0.20 * fade(sl, 1.08, 1.72);
      const loadShift = 0.94 + 0.10 * ld;
      const tempShift = 1.05 - 0.10 * tempNorm;
      const driftShift = 1 + 0.026 * ouP;

      const singHz = this.baseSingHz * peakLift * loadShift * tempShift * driftShift * (0.92 + 0.14 * spNorm) * dop;
      const qScale = 1 - 0.42 * wet;
      this.singClusterA.tune(singHz * (0.952 + 0.014 * ouT), 6.6 * qScale);
      this.singClusterB.tune(singHz * 1.000, 7.8 * qScale);
      this.singClusterC.tune(singHz * (1.048 - 0.014 * ouG), 6.4 * qScale);
      this.singShoulder.tune(singHz * (1.53 + 0.03 * ouT), 4.2 * qScale);
      this.singGritF.tune((this.isFront ? 1680 : 1090) * d * (0.86 + 0.24 * spNorm), 1.25);

      this.scrubLoF.tune((this.isFront ? 520 : 320) * d * (0.88 + 0.22 * spNorm), 1.32);
      this.scrubHiF.tune((this.isFront ? 1320 : 810) * d * (0.86 + 0.28 * spNorm), 1.42);

      // Lockup rubber shear screech pitches smoothly with slide speed
      const lkSp = 0.86 + 0.26 * spNorm + 0.03 * ouP;
      this.lockScreechA.tune((this.isFront ? 1240 : 880) * d * lkSp, 5.8 * qScale);
      this.lockScreechB.tune((this.isFront ? 1880 : 1350) * d * lkSp, 5.2 * qScale);
      this.lockRaspF.tune((this.isFront ? 2850 : 2120) * d * lkSp, 1.30);
      this.carcassHopF.tune((this.isFront ? 104 : 90) * d * (0.88 + 0.22 * spNorm), 2.15);
    }

    // --- STAGE 1: Tactile Pre-Limit & Loaded Rubber Scrub (crossfades naturally into Stage 2 limit singing!) ---
    const scrubEnv = fade(sl, 0.14, 0.72) * (1 - 0.42 * fade(sl, 0.76, 1.15)) * (1 - 0.42 * lk) * (0.74 + 0.26 * spNorm);
    const gritTex = (0.54 + 0.46 * this.grainEnv) * treadPulse * (1 + 0.16 * ouG);
    const scrubLo = this.scrubLoF.stepUnitBP((pn * 0.74 + wn * 0.26) * gritTex);
    const scrubHi = this.scrubHiF.stepUnitBP((wn * 0.62 + pn * 0.38) * gritTex);
    const outScrub = (scrubLo * (this.isFront ? 0.48 : 0.90) + scrubHi * (this.isFront ? 0.66 : 0.38))
      * scrubEnv * (0.48 + 0.52 * dryMul) * 1.54;

    // --- STAGE 2: Multi-Patch Clustered Viscoelastic Limit-Grip Singing (ACC/iRacing scream!) ---
    const singEnv = fade(sl, 0.62, 1.15) * (1 - 0.62 * lk) * (0.70 + 0.30 * spNorm) * dryMul;
    let outSing = 0;
    if (singEnv > 1e-4) {
      // Advance 2 heavily jittered micro-patch stick-slip oscillators around the rubber cluster
      // (adds living elastic rubber bite inside the 3-resonator cluster — NEVER clean synth tone!)
      const peakLift = 1 + 0.11 * fade(sl, 0.55, 1.04) - 0.20 * fade(sl, 1.08, 1.72);
      const singHz = this.baseSingHz * peakLift * (0.92 + 0.14 * spNorm) * dop;
      this.patchPhA += singHz * (0.97 + 0.06 * ouP + 0.04 * pn) * this.invSr;
      this.patchPhB += singHz * (1.03 - 0.05 * ouT + 0.04 * wn) * this.invSr;
      if (this.patchPhA >= 1) this.patchPhA -= Math.floor(this.patchPhA);
      if (this.patchPhB >= 1) this.patchPhB -= Math.floor(this.patchPhB);
      const stickMicro = (Math.sin(TWO_PI * this.patchPhA) + Math.sin(TWO_PI * this.patchPhB)) * 0.11 * (0.65 + 0.35 * this.grainEnv);

      // Keep wideband noise strictly linear BEFORE narrowband resonators so output RMS is 100% SR-invariant (32-96 kHz)!
      const frictionExc = (pn * 0.52 + wn * 0.48) * (0.62 + 0.58 * this.grainEnv) * 1.22 + stickMicro;
      const cA = this.singClusterA.stepUnitBP(frictionExc) * 0.60;
      const cB = this.singClusterB.stepUnitBP(frictionExc) * 0.74;
      const cC = this.singClusterC.stepUnitBP(frictionExc) * 0.56;
      const sh = this.singShoulder.stepUnitBP(frictionExc) * 0.34 * (0.75 + 0.25 * ouT);
      const grit = this.singGritF.stepUnitBP((wn * 0.68 + pn * 0.32) * gritTex) * 0.62;
      const breath = 0.84 + 0.16 * ouT;
      outSing = Math.tanh((cA + cB + cC + sh + grit) * 0.88) * singEnv * breath * 1.16;
    }

    // --- STAGE 3A: Pre-Lock Threshold Shudder (15–21 Hz cyclic tread-grab warning) ---
    let shudderMul = 1;
    if (pre > 0.04 && lk < 0.85) {
      const shRate = 15.0 + 6.0 * pre;
      this.shudderPh += shRate * this.invSr;
      if (this.shudderPh >= 1) this.shudderPh -= 1;
      const shEnv = fade(pre, 0.04, 0.45) * (1 - lk);
      shudderMul = 1 + 0.36 * shEnv * Math.sin(TWO_PI * this.shudderPh);
    }

    // --- STAGE 3B: Full Lockup Raw Vulcanized-Rubber Screech & Hollow Flat-Spot Carcass Hop ---
    let outLock = 0;
    if (lk > 0.02) {
      const lkEnv = fade(lk, 0.04, 0.40) * (0.68 + 0.32 * spNorm);
      const hopRate = clamp(12 + sp * 0.44, 10, 28);
      this.hopPh += hopRate * this.invSr;
      if (this.hopPh >= 1) {
        this.hopPh -= 0.72 + 0.56 * this.grainRng.rand01();
        this.hopEnv = Math.max(this.hopEnv, 0.68 + 0.32 * this.grainRng.rand01());
      }
      this.hopEnv *= this.hopDec;
      const carcassHop = this.carcassHopF.stepUnitBP(pn * (0.35 + 0.65 * this.hopEnv)) * 2.95;

      // Visceral locked-rubber screech driven by heavily textured shear + micro-stick bite!
      const lkHz = (this.isFront ? 1240 : 880) * (0.86 + 0.26 * spNorm) * dop;
      this.patchPhA += lkHz * (0.98 + 0.05 * pn) * this.invSr;
      this.patchPhB += lkHz * 1.51 * (1.01 + 0.05 * wn) * this.invSr;
      if (this.patchPhA >= 1) this.patchPhA -= Math.floor(this.patchPhA);
      if (this.patchPhB >= 1) this.patchPhB -= Math.floor(this.patchPhB);
      const lkBite = (Math.sin(TWO_PI * this.patchPhA) * 0.14 + Math.sin(TWO_PI * this.patchPhB) * 0.09);

      // Linear pre-filter excitation guarantees SR-invariant locked-wheel screech across 32-96 kHz
      const shearExc = (wn * 0.60 + pn * 0.40) * (0.62 + 0.58 * this.grainEnv) * 1.32 + lkBite;
      const scA = this.lockScreechA.stepUnitBP(shearExc) * 0.88;
      const scB = this.lockScreechB.stepUnitBP(shearExc) * 0.76;
      const rasp = this.lockRaspF.stepUnitBP(wn * (0.55 + 0.45 * this.grainEnv)) * 0.52;
      const dryTear = Math.tanh((scA + scB + rasp) * 0.94) * (0.42 + 0.58 * dryMul);
      outLock = (dryTear * 1.62 + carcassHop * 1.48) * lkEnv;
    }

    // --- Wet Hydro-Sliding Shear Sizzle ---
    let outWetSlip = 0;
    if (wet > 0.03 && (sl > 0.25 || lk > 0.05)) {
      const wEnv = wet * clamp(sl * 0.7 + lk * 0.85, 0, 1.35) * (0.55 + 0.45 * spNorm);
      outWetSlip = this.wetSlipF.stepUnitBP((wn * 0.75 + pn * 0.25) * (0.65 + 0.35 * this.grainEnv)) * wEnv * 0.26;
    }

    const total = ((outScrub + outSing) * shudderMul + outLock + outWetSlip) * moveGate * loadGain;

    const dcOut = total - this.dcX + this.dcR * this.dcY;
    this.dcX = total;
    this.dcY = dcOut;
    return dcOut;
  }
}

/**
 * Dual-Stereo Physical Tire-Road-Aero Synthesizer.
 */
export class TiresRoadSynth {
  constructor(sampleRate = 48000) {
    const sr = Number.isFinite(sampleRate) && sampleRate >= 8000 && sampleRate <= 192000 ? sampleRate : 48000;
    this.sr = sr;
    this.invRate = 1 / sr;

    // 4 independent corner slick voices
    this.fl = new CornerTire(sr, true, -1);
    this.fr = new CornerTire(sr, true, +1);
    this.rl = new CornerTire(sr, false, -1);
    this.rr = new CornerTire(sr, false, +1);

    // Independent L/R & center road noise sources + deterministic PRNGs
    this.nL = new SRNoise(0x41c64e6d, sr);
    this.nR = new SRNoise(0x9b5a7c13, sr);
    this.nC = new SRNoise(0x27d4eb2f, sr);
    this.rngL = new FastRng(0x811c9dc5);
    this.rngR = new FastRng(0x5a3c7e91);
    this.rngC = new FastRng(0xc2b2ae35);

    // Organic spatial & atmospheric drifts (puddle depth swells, wind turbulence, turf lumps)
    this.ouWindL = new OUDrift(0x1111a1, 0.24, sr);
    this.ouWindR = new OUDrift(0x2222b2, 0.27, sr);
    this.ouPuddleL = new OUDrift(0x3333c3, 0.42, sr);
    this.ouPuddleR = new OUDrift(0x4444d4, 0.46, sr);
    this.ouTurfL = new OUDrift(0x5555e5, 0.14, sr);
    this.ouTurfR = new OUDrift(0x6666f6, 0.16, sr);
    this.ouPatchL = new OUDrift(0x777707, 0.32, sr);
    this.ouPatchR = new OUDrift(0x888818, 0.35, sr);
    this.ouWakeL = new OUDrift(0x888829, 0.085, sr);
    this.ouWakeR = new OUDrift(0x99993a, 0.105, sr);

    // Control smoothers
    this.cSpeed = expCoeff(0.025, sr);
    this.cSlow = expCoeff(0.050, sr);
    this.cKerb = expCoeff(0.012, sr);
    this.cWet = expCoeff(0.045, sr);
    this.cOff = expCoeff(0.030, sr);
    this.spS = 0;
    this.wetS = 0;
    this.offS = 0;
    this.kerbLS = 0;
    this.kerbRS = 0;
    this.cockS = 0;
    this.windCamS = 1;
    this.yawS = 0;
    this.marbleS = 0;
    this.draftS = 0;
    this.drsS = 0;

    // 1. DRY ASPHALT ROLLING TEXTURE (warm broadband macro-aggregate + subtly damped carcass cavity
    //    + speed-scaled fine aggregate grain — ZERO hollow vacuum-cleaner Q=4.5 drone!)
    this.asphMacroL = new SVF(sr, 96, 0.80);
    this.asphMacroR = new SVF(sr, 102, 0.80);
    this.asphCavityL = new SVF(sr, 212, 1.65); // subtle real radial slick cavity (NOT Q=4.5 pipe!)
    this.asphCavityR = new SVF(sr, 222, 1.65);
    this.asphGrainL = new SVF(sr, 520, 0.95);
    this.asphGrainR = new SVF(sr, 545, 0.95);
    this.asphFineL = new SVF(sr, 1280, 0.90);
    this.asphFineR = new SVF(sr, 1340, 0.90);
    this.asphDistM = 0;

    // 2. WHEELBASE-DELAYED EXPANSION-JOINT SEAMS & SUSPENSION dComp CONDUCTION (ZERO 808 sine kicks!)
    this.seamDistM = 0;
    this.nextSeamM = 11.5;
    this.rearSeamQueue = -1; // distance remaining (m) until rear axle crosses seam
    this.frontSeamEnv = 0;   // exposed for wheelbase-delay verification!
    this.rearSeamEnv = 0;    // exposed for wheelbase-delay verification!
    this.seamDec = Math.exp(-1 / (0.011 * sr));
    this.seamBodyF = new SVF(sr, 82, 1.35);
    this.seamSlapF = new SVF(sr, 245, 1.20);
    this.seamEdgeF = new SVF(sr, 680, 1.05);

    // Real dCompFL..RR pushrod suspension bumps (stereo L/R damped carbon-tub + pneumatic tire thud)
    this.suspEnvL = 0;
    this.suspEnvR = 0;
    this.suspTickL = 0;
    this.suspTickR = 0;
    this.suspDec = Math.exp(-1 / (0.022 * sr));
    this.suspTickDec = Math.exp(-1 / (0.0045 * sr));
    this.suspBodyL = new SVF(sr, 78, 1.35);
    this.suspBodyR = new SVF(sr, 84, 1.35);
    this.suspTireL = new SVF(sr, 228, 1.25);
    this.suspTireR = new SVF(sr, 242, 1.25);
    this.suspJointL = new SVF(sr, 940, 1.15);
    this.suspJointR = new SVF(sr, 1010, 1.15);
    this.prevDCompFL = 0;
    this.prevDCompFR = 0;
    this.prevDCompRL = 0;
    this.prevDCompRR = 0;

    // 3. FIA SAWTOOTH KERBS (two-axle staggered hollow rubber-thwack impulse percussion — ZERO sine buzz!)
    this.kerbDistLF = 0;
    this.kerbDistLR = 0.55; // rear axle staggered by wheelbase (2.75 / 0.42 = 6.548 -> natural half-tooth beat!)
    this.kerbDistRF = 0.18;
    this.kerbDistRR = 0.73;
    this.kerbImpL = 0;
    this.kerbImpR = 0;
    this.kerbImpDec = Math.exp(-1 / (0.0068 * sr));
    this.kerbDrumL = new SVF(sr, 78, 1.65);   // deeper loaded hollow pneumatic slick-carcass thwack
    this.kerbDrumR = new SVF(sr, 84, 1.65);
    this.kerbTubL = new SVF(sr, 250, 1.75);   // rigid carbon monocoque floorboard vibration
    this.kerbTubR = new SVF(sr, 268, 1.75);
    this.kerbRibL = new SVF(sr, 880, 1.05);   // dry rubber edge slapping concrete sawtooth rib
    this.kerbRibR = new SVF(sr, 940, 1.05);

    // 4. OFF-LINE RUBBER MARBLES (crisp dry 2–5 ms non-tonal carbon-panel taps — ZERO water-drip bloops!)
    this.marblePhL = 0;
    this.marblePhR = 0.41;
    this.marbleEnvL = 0;
    this.marbleEnvR = 0;
    this.marbleDec = Math.exp(-1 / (0.0024 * sr));
    this.marbleHiL = new SVF(sr, 3150, 1.05);
    this.marbleHiR = new SVF(sr, 3450, 1.05);
    this.marbleMidL = new SVF(sr, 640, 1.00);
    this.marbleMidR = new SVF(sr, 710, 1.00);

    // 5. OFF-TRACK GRASS / DIRT & LOOSE GRAVEL CRUNCH (granular stone crush + dry stone ticks — ZERO tin foil/bloops!)
    this.gravelGrainPhL = 0;
    this.gravelGrainPhR = 0.37;
    this.gravelGrainEnvL = 0;
    this.gravelGrainEnvR = 0;
    this.gravelGrainDec = Math.exp(-1 / (0.0038 * sr));
    this.stonePhL = 0;
    this.stonePhR = 0.53;
    this.stoneEnvL = 0;
    this.stoneEnvR = 0;
    this.stoneDec = Math.exp(-1 / (0.0022 * sr));
    this.turfSubL = new SVF(sr, 86, 0.90);
    this.turfSubR = new SVF(sr, 92, 0.90);
    this.turfMidL = new SVF(sr, 285, 0.95);
    this.turfMidR = new SVF(sr, 305, 0.95);
    this.gravelCrunchL = new SVF(sr, 1180, 1.05);
    this.gravelCrunchR = new SVF(sr, 1290, 1.05);
    this.stoneTickL = new SVF(sr, 3450, 1.05);
    this.stoneTickR = new SVF(sr, 3820, 1.05);

    // 6. WET WATER-SHEET HYDRO-SPRAY & CRISP VISOR RAINDROPS (fluid undulating spray + dry ticks — ZERO static/bloops!)
    this.rainPhL = 0;
    this.rainPhR = 0.47;
    this.rainEnvL = 0;
    this.rainEnvR = 0;
    this.rainDec = Math.exp(-1 / (0.0018 * sr));
    this.sprayBodyL = new SVF(sr, 480, 0.85);
    this.sprayBodyR = new SVF(sr, 520, 0.85);
    this.spraySheetL = new SVF(sr, 2350, 0.82);
    this.spraySheetR = new SVF(sr, 2550, 0.82);
    this.rainVisorL = new SVF(sr, 4300, 1.05);
    this.rainVisorR = new SVF(sr, 4750, 1.05);
    this.rainShellL = new SVF(sr, 1450, 1.00);
    this.rainShellR = new SVF(sr, 1580, 1.00);

    // 7. VELVETY AERODYNAMIC WIND & OPEN-COCKPIT HELMET BUFFETING (ZERO hairdryer white noise!)
    this.windBuffetL = new SVF(sr, 108, 0.95);
    this.windBuffetR = new SVF(sr, 118, 0.95);
    this.windRushL = new SVF(sr, 460, 0.78);
    this.windRushR = new SVF(sr, 505, 0.78);
    this.windAirL = new SVF(sr, 1420, 0.75);
    this.windAirR = new SVF(sr, 1520, 0.75);
    this.wakeSubL = new SVF(sr, 64, 1.15);
    this.wakeSubR = new SVF(sr, 70, 1.15);
    this.windDrsL = new SVF(sr, 660, 0.86);   // velvety laminar rear-wing DRS slot-gap rush
    this.windDrsR = new SVF(sr, 715, 0.86);

    // Master output voicing filters (cockpit carbon-monocoque warmth vs open-air chase clarity)
    this.tireOutL = new SVF(sr, 9200, 0.707);
    this.tireOutR = new SVF(sr, 9200, 0.707);
    this.roadOutL = new SVF(sr, 9600, 0.707);
    this.roadOutR = new SVF(sr, 9600, 0.707);
    this.roadTubL = new SVF(sr, 185, 1.10);
    this.roadTubR = new SVF(sr, 195, 1.10);

    // Output DC blockers (clean < 26 Hz)
    this.dcTLx = 0; this.dcTLy = 0;
    this.dcTRx = 0; this.dcTRy = 0;
    this.dcRLx = 0; this.dcRLy = 0;
    this.dcRRx = 0; this.dcRRy = 0;
    this.dcR = Math.exp(-TWO_PI * 24 / sr);

    this.tuneCtr = 0;
    this.tuneStride = Math.max(24, Math.round(sr * 0.0022));
    this.sampleCount = 0;
  }

  flush() {
    this.fl.flush(); this.fr.flush(); this.rl.flush(); this.rr.flush();
    this.nL.flush(); this.nR.flush(); this.nC.flush();
    this.ouWindL.flush(); this.ouWindR.flush();
    this.ouPuddleL.flush(); this.ouPuddleR.flush();
    this.ouTurfL.flush(); this.ouTurfR.flush();
    this.ouPatchL.flush(); this.ouPatchR.flush();
    this.ouWakeL.flush(); this.ouWakeR.flush();
    this.asphMacroL.flush(); this.asphMacroR.flush();
    this.asphCavityL.flush(); this.asphCavityR.flush();
    this.asphGrainL.flush(); this.asphGrainR.flush();
    this.asphFineL.flush(); this.asphFineR.flush();
    this.seamBodyF.flush(); this.seamSlapF.flush(); this.seamEdgeF.flush();
    this.suspBodyL.flush(); this.suspBodyR.flush();
    this.suspTireL.flush(); this.suspTireR.flush();
    this.suspJointL.flush(); this.suspJointR.flush();
    this.kerbDrumL.flush(); this.kerbDrumR.flush();
    this.kerbTubL.flush(); this.kerbTubR.flush();
    this.kerbRibL.flush(); this.kerbRibR.flush();
    this.marbleHiL.flush(); this.marbleHiR.flush();
    this.marbleMidL.flush(); this.marbleMidR.flush();
    this.turfSubL.flush(); this.turfSubR.flush();
    this.turfMidL.flush(); this.turfMidR.flush();
    this.gravelCrunchL.flush(); this.gravelCrunchR.flush();
    this.stoneTickL.flush(); this.stoneTickR.flush();
    this.sprayBodyL.flush(); this.sprayBodyR.flush();
    this.spraySheetL.flush(); this.spraySheetR.flush();
    this.rainVisorL.flush(); this.rainVisorR.flush();
    this.rainShellL.flush(); this.rainShellR.flush();
    this.windBuffetL.flush(); this.windBuffetR.flush();
    this.windRushL.flush(); this.windRushR.flush();
    this.windAirL.flush(); this.windAirR.flush();
    this.wakeSubL.flush(); this.wakeSubR.flush();
    this.windDrsL.flush(); this.windDrsR.flush();
    this.tireOutL.flush(); this.tireOutR.flush();
    this.roadOutL.flush(); this.roadOutR.flush();
    this.roadTubL.flush(); this.roadTubR.flush();

    if (this.frontSeamEnv < 1e-12) this.frontSeamEnv = 0;
    if (this.rearSeamEnv < 1e-12) this.rearSeamEnv = 0;
    if (this.suspEnvL < 1e-12) this.suspEnvL = 0;
    if (this.suspEnvR < 1e-12) this.suspEnvR = 0;
    if (this.suspTickL < 1e-12) this.suspTickL = 0;
    if (this.suspTickR < 1e-12) this.suspTickR = 0;
    if (this.kerbImpL < 1e-12) this.kerbImpL = 0;
    if (this.kerbImpR < 1e-12) this.kerbImpR = 0;
    if (this.marbleEnvL < 1e-12) this.marbleEnvL = 0;
    if (this.marbleEnvR < 1e-12) this.marbleEnvR = 0;
    if (this.gravelGrainEnvL < 1e-12) this.gravelGrainEnvL = 0;
    if (this.gravelGrainEnvR < 1e-12) this.gravelGrainEnvR = 0;
    if (this.stoneEnvL < 1e-12) this.stoneEnvL = 0;
    if (this.stoneEnvR < 1e-12) this.stoneEnvR = 0;
    if (this.rainEnvL < 1e-12) this.rainEnvL = 0;
    if (this.rainEnvR < 1e-12) this.rainEnvR = 0;
    if (Math.abs(this.dcTLy) < 1e-18) this.dcTLy = 0;
    if (Math.abs(this.dcTRy) < 1e-18) this.dcTRy = 0;
    if (Math.abs(this.dcRLy) < 1e-18) this.dcRLy = 0;
    if (Math.abs(this.dcRRy) < 1e-18) this.dcRRy = 0;
  }

  render(tOutL, tOutR, rOutL, rOutR, p) {
    const n = tOutL.length;
    const monoT = tOutL === tOutR;
    const monoR = rOutL === rOutR;

    const get = (arr, i, def) => (arr ? (arr.length === 1 ? arr[0] : arr[i]) : def);

    const speedA = p?.speed;
    const sFLA = p?.slipFL, sFRA = p?.slipFR, sRLA = p?.slipRL, sRRA = p?.slipRR;
    const lFLA = p?.loadFL, lFRA = p?.loadFR, lRLA = p?.loadRL, lRRA = p?.loadRR;
    const lkFLA = p?.lockFL, lkFRA = p?.lockFR, lkRLA = p?.lockRL, lkRRA = p?.lockRR;
    const pFLA = p?.preLockFL, pFRA = p?.preLockFR;
    const tFA = p?.tempF, tRA = p?.tempR;
    const kLA = p?.kerbL, kRA = p?.kerbR;
    const bLA = p?.bumpL, bRA = p?.bumpR;
    const offA = p?.offTrack, wetA = p?.wetness, brkA = p?.brake;
    const cockA = p?.cockpit, camWA = p?.camWind, yawA = p?.yaw, dopA = p?.doppler;
    const dcFLA = p?.dCompFL, dcFRA = p?.dCompFR, dcRLA = p?.dCompRL, dcRRA = p?.dCompRR;
    const mblA = p?.marble;
    const draftA = p?.draft;
    const drsA = p?.drs;

    for (let i = 0; i < n; i++) {
      const speed = clamp(finite(get(speedA, i, 0), 0), 0, 150);
      const sFL = clamp(finite(get(sFLA, i, 0), 0), 0, 4);
      const sFR = clamp(finite(get(sFRA, i, 0), 0), 0, 4);
      const sRL = clamp(finite(get(sRLA, i, 0), 0), 0, 4);
      const sRR = clamp(finite(get(sRRA, i, 0), 0), 0, 4);
      const lFL = clamp(finite(get(lFLA, i, 1), 1), 0, 1.5);
      const lFR = clamp(finite(get(lFRA, i, 1), 1), 0, 1.5);
      const lRL = clamp(finite(get(lRLA, i, 1), 1), 0, 1.5);
      const lRR = clamp(finite(get(lRRA, i, 1), 1), 0, 1.5);
      const lkFL = clamp(finite(get(lkFLA, i, 0), 0), 0, 1);
      const lkFR = clamp(finite(get(lkFRA, i, 0), 0), 0, 1);
      const lkRL = clamp(finite(get(lkRLA, i, 0), 0), 0, 1);
      const lkRR = clamp(finite(get(lkRRA, i, 0), 0), 0, 1);
      const pFL = clamp(finite(get(pFLA, i, 0), 0), 0, 1);
      const pFR = clamp(finite(get(pFRA, i, 0), 0), 0, 1);
      const tempF = clamp(finite(get(tFA, i, 80), 80), 20, 140);
      const tempR = clamp(finite(get(tRA, i, 80), 80), 20, 140);
      const kerbLIn = clamp(finite(get(kLA, i, 0), 0), 0, 1);
      const kerbRIn = clamp(finite(get(kRA, i, 0), 0), 0, 1);
      const bumpLIn = clamp(finite(get(bLA, i, 0), 0), 0, 1);
      const bumpRIn = clamp(finite(get(bRA, i, 0), 0), 0, 1);
      const offIn = clamp(finite(get(offA, i, 0), 0), 0, 1);
      const wetIn = clamp(finite(get(wetA, i, 0), 0), 0, 1);
      const cockIn = clamp(finite(get(cockA, i, 0), 0), 0, 1);
      const camWIn = clamp(finite(get(camWA, i, 1), 1), 0, 2);
      const yawIn = clamp(finite(get(yawA, i, 0), 0), -1, 1);
      const dop = clamp(finite(get(dopA, i, 1), 1), 0.5, 1.8);
      const dcFL = clamp(finite(get(dcFLA, i, 0), 0), -6, 6);
      const dcFR = clamp(finite(get(dcFRA, i, 0), 0), -6, 6);
      const dcRL = clamp(finite(get(dcRLA, i, 0), 0), -6, 6);
      const dcRR = clamp(finite(get(dcRRA, i, 0), 0), -6, 6);
      const mblIn = clamp(finite(get(mblA, i, 0), 0), 0, 1);
      const brkIn = clamp(finite(get(brkA, i, 0), 0), 0, 1);
      const draftIn = clamp(finite(get(draftA, i, 0), 0), 0, 1);
      const drsIn = clamp(finite(get(drsA, i, 0), 0), 0, 1);

      // Smooth control parameters
      this.spS += (speed - this.spS) * this.cSpeed;
      this.wetS += (wetIn - this.wetS) * this.cWet;
      this.offS += (offIn - this.offS) * this.cOff;
      this.kerbLS += (kerbLIn - this.kerbLS) * this.cKerb;
      this.kerbRS += (kerbRIn - this.kerbRS) * this.cKerb;
      this.cockS += (cockIn - this.cockS) * this.cSlow;
      this.windCamS += (camWIn - this.windCamS) * this.cSlow;
      this.yawS += (yawIn - this.yawS) * this.cSlow;
      this.marbleS += (mblIn - this.marbleS) * this.cSlow;
      this.draftS += (draftIn - this.draftS) * this.cSlow;
      this.drsS += (drsIn - this.drsS) * this.cSlow;

      const sp = this.spS;
      const wet = this.wetS;
      const off = this.offS;
      const kerbL = this.kerbLS;
      const kerbR = this.kerbRS;
      const cock = this.cockS;
      const camW = this.windCamS;
      const yaw = this.yawS;
      const mbl = this.marbleS;
      const draft = this.draftS;
      const drs = this.drsS;

      // Exact 0.0 idle fast-path when completely stationary, dry, and all impulses decayed
      const hasDComp = Math.abs(dcFL) > 0.02 || Math.abs(dcFR) > 0.02 || Math.abs(dcRL) > 0.02 || Math.abs(dcRR) > 0.02;
      const idleRest = speed < 0.01 && this.spS < 1e-4 && wetIn < 0.01 && this.wetS < 1e-4 &&
        !hasDComp && bumpLIn < 0.01 && bumpRIn < 0.01 &&
        this.frontSeamEnv < 1e-6 && this.rearSeamEnv < 1e-6 &&
        this.suspEnvL < 1e-6 && this.suspEnvR < 1e-6 &&
        this.kerbImpL < 1e-6 && this.kerbImpR < 1e-6 &&
        this.rainEnvL < 1e-6 && this.rainEnvR < 1e-6 &&
        this.marbleEnvL < 1e-6 && this.marbleEnvR < 1e-6 &&
        this.stoneEnvL < 1e-6 && this.stoneEnvR < 1e-6 &&
        Math.abs(this.dcRLy) < 1e-7 && Math.abs(this.dcRRy) < 1e-7 &&
        Math.abs(this.dcTLy) < 1e-7 && Math.abs(this.dcTRy) < 1e-7;
      if (idleRest) {
        tOutL[i] = 0; if (!monoT) tOutR[i] = 0;
        rOutL[i] = 0; if (!monoR) rOutR[i] = 0;
        if ((++this.sampleCount & 127) === 0) this.flush();
        continue;
      }

      // =====================================================================
      // OUTPUT 0: 4-CORNER RACING SLICK TIRES (Stereo L/R separation > 12 dB)
      // =====================================================================
      const yFL = this.fl.step(speed, sFL, lFL, lkFL, pFL, tempF, wet, off, dop);
      const yFR = this.fr.step(speed, sFR, lFR, lkFR, pFR, tempF, wet, off, dop);
      const yRL = this.rl.step(speed, sRL, lRL, lkRL, 0, tempR, wet, off, dop);
      const yRR = this.rr.step(speed, sRR, lRR, lkRR, 0, tempR, wet, off, dop);

      let tL = 0, tR = 0;
      const anyTire = yFL !== 0 || yFR !== 0 || yRL !== 0 || yRR !== 0 || Math.abs(this.dcTLy) > 1e-7 || Math.abs(this.dcTRy) > 1e-7;
      if (anyTire) {
        // Wide authentic corner panning (front wider ~88/12, rear grounded ~82/18)
        const rawTL = yFL * 0.90 + yFR * 0.10 + yRL * 0.84 + yRR * 0.16;
        const rawTR = yFR * 0.90 + yFL * 0.10 + yRR * 0.84 + yRL * 0.16;
        const fTL = this.tireOutL.stepLP(rawTL);
        const fTR = this.tireOutR.stepLP(rawTR);
        const dTL = fTL - this.dcTLx + this.dcR * this.dcTLy;
        const dTR = fTR - this.dcTRx + this.dcR * this.dcTRy;
        this.dcTLx = fTL; this.dcTLy = dTL;
        this.dcTRx = fTR; this.dcTRy = dTR;
        tL = Math.tanh(dTL * 0.94) * 0.92;
        tR = Math.tanh(dTR * 0.94) * 0.92;
      }

      // =====================================================================
      // OUTPUT 1: ROAD SURFACE, KERBS, MARBLES, GRAVEL, WET & AERO WIND
      // =====================================================================
      this.nL.step();
      this.nR.step();
      this.nC.step();
      const wL = this.nL.white, pL = this.nL.pink;
      const wR = this.nR.white, pR = this.nR.pink;
      const wC = this.nC.white, pC = this.nC.pink;

      const ouWL = clamp(this.ouWindL.step(), -1.5, 1.5);
      const ouWR = clamp(this.ouWindR.step(), -1.5, 1.5);
      const ouPL = clamp(this.ouPuddleL.step(), -1.5, 1.5);
      const ouPR = clamp(this.ouPuddleR.step(), -1.5, 1.5);
      const ouTL = clamp(this.ouTurfL.step(), -1.5, 1.5);
      const ouTR = clamp(this.ouTurfR.step(), -1.5, 1.5);
      const ouAsL = clamp(this.ouPatchL.step(), -1.5, 1.5);
      const ouAsR = clamp(this.ouPatchR.step(), -1.5, 1.5);

      const spNorm = clamp(sp / 68, 0, 1.3);
      const moving = fade(sp, 0.35, 3.8);

      // Periodic filter retune (~2.2 ms, SR-invariant)
      if (++this.tuneCtr >= this.tuneStride) {
        this.tuneCtr = 0;
        const loadAvg = clamp(0.25 * (lFL + lFR + lRL + lRR), 0.25, 1.4);
        // Asphalt encounter frequencies track real vehicle speed (f = v / lambda)!
        this.asphMacroL.tune((68 + 64 * spNorm) * dop, 0.80);
        this.asphMacroR.tune((73 + 66 * spNorm) * dop, 0.80);
        this.asphCavityL.tune((206 + 18 * spNorm + 8 * loadAvg) * dop, 1.65);
        this.asphCavityR.tune((216 + 18 * spNorm + 8 * loadAvg) * dop, 1.65);
        this.asphGrainL.tune((340 + 520 * spNorm) * dop, 0.92);
        this.asphGrainR.tune((365 + 540 * spNorm) * dop, 0.92);
        this.asphFineL.tune((880 + 780 * spNorm) * dop, 0.88);
        this.asphFineR.tune((930 + 810 * spNorm) * dop, 0.88);

        // Aero wind frequencies sweep smoothly with airspeed (velvety low-mid rush, ZERO hairdryer!);
        // slipstream dirty-air tow (`draft`) shifts wind downward into heavier turbulent wake buffet.
        const bufShift = 1 - 0.24 * draft;
        const rushShift = 1 - 0.28 * draft;
        const airShift = 1 - 0.22 * draft;
        this.windBuffetL.tune(clamp((74 + 78 * spNorm) * bufShift, 52, 180), 0.92 + 0.18 * draft);
        this.windBuffetR.tune(clamp((82 + 82 * spNorm) * bufShift, 56, 190), 0.92 + 0.18 * draft);
        this.windRushL.tune(clamp((230 + 390 * spNorm) * rushShift, 165, 760), 0.80);
        this.windRushR.tune(clamp((255 + 415 * spNorm) * rushShift, 180, 810), 0.80);
        this.windAirL.tune(clamp((680 + 620 * spNorm) * airShift, 480, 1480), 0.80);
        this.windAirR.tune(clamp((720 + 650 * spNorm) * airShift, 510, 1560), 0.80);
        if (draft > 0.005) {
          this.wakeSubL.tune(clamp(52 + 44 * spNorm, 48, 108), 1.15);
          this.wakeSubR.tune(clamp(58 + 46 * spNorm, 52, 116), 1.15);
        }
        if (drs > 0.005) {
          this.windDrsL.tune(clamp(520 + 460 * spNorm, 480, 1140), 0.86);
          this.windDrsR.tune(clamp(565 + 490 * spNorm, 520, 1220), 0.86);
        }

        // Wet water-sheet spray sweeps naturally with wheel-arch displacement velocity
        this.sprayBodyL.tune(clamp(300 + 440 * spNorm, 260, 880), 0.85);
        this.sprayBodyR.tune(clamp(330 + 470 * spNorm, 280, 940), 0.85);
        this.spraySheetL.tune(clamp(1650 + 1650 * spNorm, 1400, 3800), 0.82);
        this.spraySheetR.tune(clamp(1780 + 1750 * spNorm, 1500, 4000), 0.82);

        // Output voicing: cockpit carbon-monocoque stays super warm (<4% >2 kHz dry hiss!),
        // chase stays muscular & silky (no surf hiss!), opening smoothly ONLY when active marbles (>18 m/s)/gravel/rain hit!
        const mblActiveGain = mbl * fade(sp, 18, 22);
        const hiDetail = clamp(Math.max(wet * 0.95, off * 0.88, mblActiveGain * 0.86), 0, 1);
        const roadCut = (5600 * Math.pow(1280 / 5600, cock)) * (1 + 3.2 * hiDetail * cock + 0.55 * hiDetail * (1 - cock));
        this.roadOutL.tune(clamp(roadCut, 1180, 11500), 0.707);
        this.roadOutR.tune(clamp(roadCut, 1180, 11500), 0.707);
        const tireCut = 9600 * Math.pow(5400 / 9600, cock);
        this.tireOutL.tune(tireCut, 0.707);
        this.tireOutR.tune(tireCut, 0.707);
      }

      let roadL = 0;
      let roadR = 0;

      // ---------------------------------------------------------------------
      // 1. DRY ASPHALT ROLLING AGGREGATE & SUBTLE CARCASS CAVITY WARMTH
      // ---------------------------------------------------------------------
      if (moving > 0.001) {
        const onTarmac = 1 - 0.78 * off;
        const loadL = Math.sqrt(clamp(0.5 * (lFL + lRL), 0.12, 1.4));
        const loadR = Math.sqrt(clamp(0.5 * (lFR + lRR), 0.12, 1.4));
        const speedPow = Math.pow(clamp(sp / 48, 0.05, 1.45), 1.15) * moving;

        // Spatial micro-patch roughness modulation (feels like rolling over real textured tarmac!)
        this.asphDistM += sp * this.invRate;
        const patchWaveL = 0.84 + 0.16 * Math.sin(this.asphDistM * 2.15) + 0.14 * ouAsL;
        const patchWaveR = 0.84 + 0.16 * Math.sin(this.asphDistM * 2.15 + 1.1) + 0.14 * ouAsR;

        // Macro-aggregate rolling rumble (low-Q 0.80 — warm, visceral, ZERO vacuum-cleaner drone!)
        const macroL = this.asphMacroL.stepUnitBP(pL * 0.85 + pC * 0.15) * patchWaveL;
        const macroR = this.asphMacroR.stepUnitBP(pR * 0.85 + pC * 0.15) * patchWaveR;

        // Subtle, heavily damped slick tire-cavity resonance (gives pneumatic weight without pipe hum!)
        const cavL = this.asphCavityL.stepUnitBP(pL * 0.75 + pC * 0.25) * (0.85 + 0.15 * ouAsL);
        const cavR = this.asphCavityR.stepUnitBP(pR * 0.75 + pC * 0.25) * (0.85 + 0.15 * ouAsR);

        // Coarse tarmac contact-patch grain (tactile rubber-on-aggregate texture!)
        const grL = this.asphGrainL.stepUnitBP((pL * 0.58 + wL * 0.42) * patchWaveL);
        const grR = this.asphGrainR.stepUnitBP((pR * 0.58 + wR * 0.42) * patchWaveR);
        // Fine aggregate texture (present in open-air chase, softly damped inside carbon cockpit)
        const fnL = this.asphFineL.stepUnitBP(wL * 0.65 + pL * 0.35) * (1 - 0.72 * cock) * (1 - 0.45 * wet);
        const fnR = this.asphFineR.stepUnitBP(wR * 0.65 + pR * 0.35) * (1 - 0.72 * cock) * (1 - 0.45 * wet);

        // Heavy braking transfers load & intensifies road rumble; carbon monocoque conducts rich low-end aggregate!
        const brkLoad = 1 + 0.14 * brkIn;
        const cockWarm = 1 + 1.08 * cock;
        const aL = (macroL * 0.74 * cockWarm + cavL * 0.16 * (0.80 + 0.82 * cock) + grL * 0.270 + fnL * 0.036) * loadL * brkLoad;
        const aR = (macroR * 0.74 * cockWarm + cavR * 0.16 * (0.80 + 0.82 * cock) + grR * 0.270 + fnR * 0.036) * loadR * brkLoad;

        const dryScale = speedPow * onTarmac;
        roadL += (aL * 0.80 + aR * 0.20) * dryScale;
        roadR += (aR * 0.80 + aL * 0.20) * dryScale;

        // -------------------------------------------------------------------
        // 2A. WHEELBASE-DELAYED EXPANSION-JOINT SEAMS (DRY "ba-dump", ZERO 808!)
        // -------------------------------------------------------------------
        const dm = sp * this.invRate;
        this.seamDistM += dm;
        if (this.seamDistM >= this.nextSeamM && off < 0.35) {
          this.seamDistM -= this.nextSeamM;
          this.nextSeamM = 38.5 + 7.0 * this.rngC.rand01(); // synced to road.c 42 m expansion-joint spacing (±3.5 m variance)
          const seamAmp = clamp(0.45 + 0.55 * spNorm, 0.35, 1.0) * (1 - off);
          this.frontSeamEnv = Math.max(this.frontSeamEnv, seamAmp);
          this.rearSeamQueue = WHEELBASE_M;
        }
        if (this.rearSeamQueue > 0) {
          this.rearSeamQueue -= dm;
          if (this.rearSeamQueue <= 0) {
            this.rearSeamQueue = -1;
            const seamAmp = clamp(0.42 + 0.52 * spNorm, 0.32, 0.95) * (1 - off);
            this.rearSeamEnv = Math.max(this.rearSeamEnv, seamAmp);
          }
        }
      }

      if (this.frontSeamEnv > 1e-5 || this.rearSeamEnv > 1e-5) {
        // Pure damped impulse percussion — front axle slightly crisper, rear slightly deeper!
        const fExc = (pC * 0.65 + wC * 0.35) * this.frontSeamEnv;
        const rExc = (pC * 0.80 + wC * 0.20) * this.rearSeamEnv;
        const seamSig = this.seamBodyF.stepUnitBP(fExc * 0.82 + rExc * 1.08) * 0.36
          + this.seamSlapF.stepUnitBP(fExc * 1.05 + rExc * 0.74) * 0.28
          + this.seamEdgeF.stepUnitBP(wC * (this.frontSeamEnv * 0.85 + this.rearSeamEnv * 0.55)) * 0.10;
        const seamGain = 0.72 + 0.48 * cock;
        roadL += seamSig * seamGain;
        roadR += seamSig * seamGain;
        this.frontSeamEnv *= this.seamDec;
        this.rearSeamEnv *= this.seamDec;
      }

      // ---------------------------------------------------------------------
      // 2B. REAL dCompFL..RR PUSHROD SUSPENSION CONDUCTION & BUMP THUMPS
      // ---------------------------------------------------------------------
      const impL = Math.max(
        Math.abs(dcFL) > 0.18 ? Math.abs(dcFL) : 0,
        Math.abs(dcRL) > 0.18 ? Math.abs(dcRL) * 0.88 : 0,
        bumpLIn * 2.2
      );
      const impR = Math.max(
        Math.abs(dcFR) > 0.18 ? Math.abs(dcFR) : 0,
        Math.abs(dcRR) > 0.18 ? Math.abs(dcRR) * 0.88 : 0,
        bumpRIn * 2.2
      );
      const srNorm = this.sr / 48000;
      const dJumpL = Math.max(Math.abs(dcFL - this.prevDCompFL), Math.abs(dcRL - this.prevDCompRL)) * srNorm;
      const dJumpR = Math.max(Math.abs(dcFR - this.prevDCompFR), Math.abs(dcRR - this.prevDCompRR)) * srNorm;
      this.prevDCompFL = dcFL; this.prevDCompFR = dcFR;
      this.prevDCompRL = dcRL; this.prevDCompRR = dcRR;

      if (impL > 0.22) {
        const tgt = clamp(impL * 0.34, 0, 1.15);
        if (tgt > this.suspEnvL) this.suspEnvL = tgt;
        if (dJumpL > 0.45) this.suspTickL = Math.max(this.suspTickL, clamp(dJumpL * 0.24, 0.15, 0.85));
      }
      if (impR > 0.22) {
        const tgt = clamp(impR * 0.34, 0, 1.15);
        if (tgt > this.suspEnvR) this.suspEnvR = tgt;
        if (dJumpR > 0.45) this.suspTickR = Math.max(this.suspTickR, clamp(dJumpR * 0.24, 0.15, 0.85));
      }

      if (this.suspEnvL > 1e-5 || this.suspEnvR > 1e-5 || this.suspTickL > 1e-5 || this.suspTickR > 1e-5) {
        // Real damped pushrod/monocoque impulse conduction: physical compression pulse drives 78 Hz chassis resonator
        // directly (SR-invariant dry thump, ZERO 808 sine wave!) + pneumatic tire-slap texture at 230 Hz!
        const sL = (this.suspBodyL.stepUnitBP(this.suspEnvL * (0.48 + 0.16 * pL)) * 2.15
          + this.suspTireL.stepUnitBP((pL * 0.55 + wL * 0.45) * this.suspEnvL) * 1.45
          + this.suspJointL.stepUnitBP(wL * this.suspTickL) * 0.85) * (0.65 + 0.35 * cock);
        const sR = (this.suspBodyR.stepUnitBP(this.suspEnvR * (0.48 + 0.16 * pR)) * 2.15
          + this.suspTireR.stepUnitBP((pR * 0.55 + wR * 0.45) * this.suspEnvR) * 1.45
          + this.suspJointR.stepUnitBP(wR * this.suspTickR) * 0.85) * (0.65 + 0.35 * cock);
        roadL += sL * 0.88 + sR * 0.12;
        roadR += sR * 0.88 + sL * 0.12;
        this.suspEnvL *= this.suspDec;
        this.suspEnvR *= this.suspDec;
        this.suspTickL *= this.suspTickDec;
        this.suspTickR *= this.suspTickDec;
      }

      // ---------------------------------------------------------------------
      // 3. FIA SAWTOOTH KERBS (HOLLOW RUBBER-THWACK PERCUSSION — ZERO SINE BUZZ!)
      // ---------------------------------------------------------------------
      if (moving > 0.01 && (kerbL > 0.02 || kerbR > 0.02)) {
        const toothStep = (sp * dop / KERB_SPACING_M) * this.invRate;
        if (kerbL > 0.02) {
          this.kerbDistLF += toothStep;
          this.kerbDistLR += toothStep;
          if (this.kerbDistLF >= 1) {
            this.kerbDistLF -= 0.96 + 0.08 * this.rngL.rand01(); // ±4% natural jitter kills robotic buzz!
            const amp = kerbL * (0.68 + 0.32 * spNorm) * (0.88 + 0.24 * this.rngL.rand01());
            this.kerbImpL = Math.max(this.kerbImpL, amp);
          }
          if (this.kerbDistLR >= 1) {
            this.kerbDistLR -= 0.96 + 0.08 * this.rngL.rand01();
            const amp = kerbL * (0.58 + 0.28 * spNorm) * (0.86 + 0.24 * this.rngL.rand01());
            this.kerbImpL = Math.max(this.kerbImpL, amp);
          }
        }
        if (kerbR > 0.02) {
          this.kerbDistRF += toothStep;
          this.kerbDistRR += toothStep;
          if (this.kerbDistRF >= 1) {
            this.kerbDistRF -= 0.96 + 0.08 * this.rngR.rand01();
            const amp = kerbR * (0.68 + 0.32 * spNorm) * (0.88 + 0.24 * this.rngR.rand01());
            this.kerbImpR = Math.max(this.kerbImpR, amp);
          }
          if (this.kerbDistRR >= 1) {
            this.kerbDistRR -= 0.96 + 0.08 * this.rngR.rand01();
            const amp = kerbR * (0.58 + 0.28 * spNorm) * (0.86 + 0.24 * this.rngR.rand01());
            this.kerbImpR = Math.max(this.kerbImpR, amp);
          }
        }
      }

      if (this.kerbImpL > 1e-5 || this.kerbImpR > 1e-5) {
        // Pure hollow pneumatic rubber thump (78/84 Hz, load-weighted by side load) + carbon floor rattle + crisp tread rib hit!
        const kLoadL = 0.76 + 0.36 * Math.sqrt(clamp(0.5 * (lFL + lRL), 0.15, 1.5));
        const kLoadR = 0.76 + 0.36 * Math.sqrt(clamp(0.5 * (lFR + lRR), 0.15, 1.5));
        const kExcL = (pL * 0.68 + wL * 0.32) * this.kerbImpL;
        const kExcR = (pR * 0.68 + wR * 0.32) * this.kerbImpR;
        const kSigL = (this.kerbDrumL.stepUnitBP(kExcL) * 1.14
          + this.kerbTubL.stepUnitBP(kExcL) * (0.64 + 0.30 * cock)
          + this.kerbRibL.stepUnitBP(wL * this.kerbImpL) * 0.28) * 2.55 * kLoadL;
        const kSigR = (this.kerbDrumR.stepUnitBP(kExcR) * 1.14
          + this.kerbTubR.stepUnitBP(kExcR) * (0.64 + 0.30 * cock)
          + this.kerbRibR.stepUnitBP(wR * this.kerbImpR) * 0.28) * 2.55 * kLoadR;
        roadL += kSigL * 0.94 + kSigR * 0.06;
        roadR += kSigR * 0.94 + kSigL * 0.06;
        this.kerbImpL *= this.kerbImpDec;
        this.kerbImpR *= this.kerbImpDec;
      }

      // ---------------------------------------------------------------------
      // 4. OFF-LINE RUBBER MARBLES (DRY 2–5 ms CARBON TAPS — ZERO WATER DRIPS!)
      // ---------------------------------------------------------------------
      const marbleActive = mbl > 0.12 && sp > 18 && off < 0.35;
      if (marbleActive) {
        const mRate = clamp((mbl - 0.10) * (10 + (sp - 16) * 0.85), 0, 44);
        this.marblePhL += mRate * this.invRate;
        this.marblePhR += mRate * this.invRate;
        if (this.marblePhL >= 1) {
          this.marblePhL -= 0.42 + 1.16 * this.rngL.rand01();
          this.marbleEnvL = Math.max(this.marbleEnvL, 0.45 + 0.55 * this.rngL.rand01());
        }
        if (this.marblePhR >= 1) {
          this.marblePhR -= 0.42 + 1.16 * this.rngR.rand01();
          this.marbleEnvR = Math.max(this.marbleEnvR, 0.45 + 0.55 * this.rngR.rand01());
        }
      }
      if (this.marbleEnvL > 1e-5 || this.marbleEnvR > 1e-5) {
        // Low-Q (1.05) broadband dry taps -> crisp matte rubber-on-carbon "tck-ptk", ZERO tonal bloop!
        const mGain = (0.62 + 0.34 * cock) * clamp(0.35 + mbl * 0.65, 0.35, 1.0);
        const mpL = (this.marbleHiL.stepUnitBP(wL * this.marbleEnvL) * 0.82
          + this.marbleMidL.stepUnitBP(pL * this.marbleEnvL) * 0.34) * mGain;
        const mpR = (this.marbleHiR.stepUnitBP(wR * this.marbleEnvR) * 0.82
          + this.marbleMidR.stepUnitBP(pR * this.marbleEnvR) * 0.34) * mGain;
        roadL += mpL * 0.88 + mpR * 0.12;
        roadR += mpR * 0.88 + mpL * 0.12;
        this.marbleEnvL *= this.marbleDec;
        this.marbleEnvR *= this.marbleDec;
      }

      // ---------------------------------------------------------------------
      // 5. OFF-TRACK EARTHY TURF & GRANULAR LOOSE GRAVEL BED (ZERO TIN FOIL / BLOOPS!)
      // ---------------------------------------------------------------------
      if (off > 0.015 && moving > 0.01) {
        const offEnv = off * moving * clamp(sp / 22, 0.18, 1.25);
        const lumpL = 0.70 + 0.30 * Math.tanh(ouTL * 1.2);
        const lumpR = 0.70 + 0.30 * Math.tanh(ouTR * 1.2);

        // Dense granular gravel-bed stone-crushing micro-bursts (SR-invariant Poisson renewal)
        const gRate = clamp(off * (68 + sp * 5.0), 18, 230);
        this.gravelGrainPhL += gRate * lumpL * this.invRate;
        this.gravelGrainPhR += gRate * lumpR * this.invRate;
        if (this.gravelGrainPhL >= 1) {
          this.gravelGrainPhL -= 0.45 + 1.10 * this.rngL.rand01();
          this.gravelGrainEnvL = Math.max(this.gravelGrainEnvL, 0.48 + 0.52 * this.rngL.rand01());
        }
        if (this.gravelGrainPhR >= 1) {
          this.gravelGrainPhR -= 0.45 + 1.10 * this.rngR.rand01();
          this.gravelGrainEnvR = Math.max(this.gravelGrainEnvR, 0.48 + 0.52 * this.rngR.rand01());
        }

        // Crisp dry gravel pebbles pelting the carbon floor & wheel arches (varied stone size!)
        const sRate = clamp(off * (20 + sp * 1.55), 6, 72);
        this.stonePhL += sRate * lumpL * this.invRate;
        this.stonePhR += sRate * lumpR * this.invRate;
        if (this.stonePhL >= 1) {
          this.stonePhL -= 0.40 + 1.20 * this.rngL.rand01();
          this.stoneEnvL = Math.max(this.stoneEnvL, 0.45 + 0.55 * this.rngL.rand01());
          this.stoneTickL.tune(2100 + 3200 * this.rngL.rand01(), 0.98);
        }
        if (this.stonePhR >= 1) {
          this.stonePhR -= 0.40 + 1.20 * this.rngR.rand01();
          this.stoneEnvR = Math.max(this.stoneEnvR, 0.45 + 0.55 * this.rngR.rand01());
          this.stoneTickR.tune(2100 + 3200 * this.rngR.rand01(), 0.98);
        }

        const turfL = this.turfSubL.stepUnitBP(pL * lumpL) * 0.46
          + this.turfMidL.stepUnitBP((pL * 0.62 + wL * 0.38) * lumpL * (0.55 + 0.45 * this.gravelGrainEnvL)) * 0.30;
        const turfR = this.turfSubR.stepUnitBP(pR * lumpR) * 0.46
          + this.turfMidR.stepUnitBP((pR * 0.62 + wR * 0.38) * lumpR * (0.55 + 0.45 * this.gravelGrainEnvR)) * 0.30;
        const crunchL = this.gravelCrunchL.stepUnitBP((wL * 0.58 + pL * 0.42) * (0.26 + 0.74 * this.gravelGrainEnvL)) * 0.50;
        const crunchR = this.gravelCrunchR.stepUnitBP((wR * 0.58 + pR * 0.42) * (0.26 + 0.74 * this.gravelGrainEnvR)) * 0.50;

        roadL += (turfL + crunchL) * offEnv;
        roadR += (turfR + crunchR) * offEnv;
      }
      if (this.gravelGrainEnvL > 1e-5 || this.gravelGrainEnvR > 1e-5) {
        this.gravelGrainEnvL *= this.gravelGrainDec;
        this.gravelGrainEnvR *= this.gravelGrainDec;
      }
      if (this.stoneEnvL > 1e-5 || this.stoneEnvR > 1e-5) {
        const stGain = (0.64 + 0.28 * cock) * clamp(0.35 + off * 0.65, 0.35, 1.0);
        const stL = this.stoneTickL.stepUnitBP(wL * this.stoneEnvL) * stGain;
        const stR = this.stoneTickR.stepUnitBP(wR * this.stoneEnvR) * stGain;
        roadL += stL * 0.86 + stR * 0.14;
        roadR += stR * 0.86 + stL * 0.14;
        this.stoneEnvL *= this.stoneDec;
        this.stoneEnvR *= this.stoneDec;
      }

      // ---------------------------------------------------------------------
      // 6. WET TRACK WATER-SHEET HYDRO-SPRAY & CRISP VISOR RAINDROPS
      // ---------------------------------------------------------------------
      if (wet > 0.015) {
        // Tire rooster-tail water-sheet spray with spatial distance-coupled standing-water puddle swells!
        if (moving > 0.01) {
          const wetSp = Math.pow(clamp(sp / 44, 0.08, 1.35), 1.35) * moving * wet;
          const pudL = 0.78 + 0.16 * Math.sin(this.asphDistM * 0.52) + 0.10 * Math.sin(this.asphDistM * 1.27 + 0.9) + 0.14 * Math.tanh(ouPL);
          const pudR = 0.78 + 0.16 * Math.sin(this.asphDistM * 0.52 + 1.45) + 0.10 * Math.sin(this.asphDistM * 1.27 + 2.3) + 0.14 * Math.tanh(ouPR);
          const spBodyL = this.sprayBodyL.stepUnitBP((pL * 0.65 + wL * 0.35) * pudL) * 0.34;
          const spBodyR = this.sprayBodyR.stepUnitBP((pR * 0.65 + wR * 0.35) * pudR) * 0.34;
          const spSheetL = this.spraySheetL.stepUnitBP((wL * 0.72 + pL * 0.28) * pudL) * (0.44 - 0.10 * cock);
          const spSheetR = this.spraySheetR.stepUnitBP((wR * 0.72 + pR * 0.28) * pudR) * (0.44 - 0.10 * cock);
          roadL += (spBodyL + spSheetL) * wetSp;
          roadR += (spBodyR + spSheetR) * wetSp;
        }

        // Crisp 1.8 ms raindrop ticks hitting visor & carbon tub (ZERO water-drip bloops!)
        const rainRate = clamp(wet * (16 + sp * 0.82), 4, 66);
        this.rainPhL += rainRate * this.invRate;
        this.rainPhR += rainRate * this.invRate;
        if (this.rainPhL >= 1) {
          this.rainPhL -= 0.42 + 1.16 * this.rngL.rand01();
          this.rainEnvL = Math.max(this.rainEnvL, 0.42 + 0.58 * this.rngL.rand01());
        }
        if (this.rainPhR >= 1) {
          this.rainPhR -= 0.42 + 1.16 * this.rngR.rand01();
          this.rainEnvR = Math.max(this.rainEnvR, 0.42 + 0.58 * this.rngR.rand01());
        }
      }
      if (this.rainEnvL > 1e-5 || this.rainEnvR > 1e-5) {
        const rGain = (0.28 + 0.28 * cock) * clamp(wet * 1.1, 0.18, 1.0);
        const dpL = (this.rainVisorL.stepUnitBP(wL * this.rainEnvL) * 0.76
          + this.rainShellL.stepUnitBP(pL * this.rainEnvL) * 0.30) * rGain;
        const dpR = (this.rainVisorR.stepUnitBP(wR * this.rainEnvR) * 0.76
          + this.rainShellR.stepUnitBP(pR * this.rainEnvR) * 0.30) * rGain;
        roadL += dpL * 0.84 + dpR * 0.16;
        roadR += dpR * 0.84 + dpL * 0.16;
        this.rainEnvL *= this.rainDec;
        this.rainEnvR *= this.rainDec;
      }

      // ---------------------------------------------------------------------
      // 7. VELVETY AERODYNAMIC WIND, OPEN-COCKPIT HELMET BUFFETING & SLIPSTREAM WAKE
      // ---------------------------------------------------------------------
      if (sp > 6 && camW > 0.01) {
        const aero = Math.pow(fade(sp, 6, 72), 1.85) * camW;
        const yawL = clamp(1 + yaw * 0.34, 0.55, 1.45);
        const yawR = clamp(1 - yaw * 0.34, 0.55, 1.45);
        let eddyL = 0.74 + 0.26 * Math.tanh(ouWL * 1.2);
        let eddyR = 0.74 + 0.26 * Math.tanh(ouWR * 1.2);
        let wakeL = 0;
        let wakeR = 0;
        if (draft > 0.005) {
          const wkl = clamp(this.ouWakeL.step(), -1.5, 1.5);
          const wkr = clamp(this.ouWakeR.step(), -1.5, 1.5);
          eddyL += 0.34 * draft * Math.tanh(wkl * 1.4);
          eddyR += 0.34 * draft * Math.tanh(wkr * 1.4);
          wakeL = this.wakeSubL.stepUnitBP(pL * (0.75 + 0.45 * Math.tanh(wkl * 1.3))) * draft * (0.56 + 0.22 * cock);
          wakeR = this.wakeSubR.stepUnitBP(pR * (0.75 + 0.45 * Math.tanh(wkr * 1.3))) * draft * (0.56 + 0.22 * cock);
        }

        // Open DRS flap lightens rear-wing drag buffet while introducing velvety laminar slot-gap airflow > 36 m/s
        const drsBufRelief = 1 - 0.28 * drs;
        const bufL = this.windBuffetL.stepUnitBP(pL * eddyL) * (0.44 + 0.20 * cock) * (1 + 0.84 * draft) * drsBufRelief;
        const bufR = this.windBuffetR.stepUnitBP(pR * eddyR) * (0.44 + 0.20 * cock) * (1 + 0.84 * draft) * drsBufRelief;
        const rushL = this.windRushL.stepUnitBP((pL * 0.85 + wL * 0.15) * eddyL) * (0.14 - 0.04 * cock) * (1 - 0.24 * draft);
        const rushR = this.windRushR.stepUnitBP((pR * 0.85 + wR * 0.15) * eddyR) * (0.14 - 0.04 * cock) * (1 - 0.24 * draft);
        const airL = this.windAirL.stepUnitBP(pL * 0.72 + wL * 0.28) * 0.026 * (1 - 0.86 * cock) * (1 - 0.68 * draft);
        const airR = this.windAirR.stepUnitBP(pR * 0.72 + wR * 0.28) * 0.026 * (1 - 0.86 * cock) * (1 - 0.68 * draft);
        let drsL = 0;
        let drsR = 0;
        if (drs > 0.005 && sp > 36) {
          const drsGate = drs * fade(sp, 36, 62);
          const lamGain = drsGate * (0.15 - 0.04 * cock);
          drsL = this.windDrsL.stepUnitBP((pL * 0.76 + wL * 0.24) * (0.88 + 0.12 * eddyL)) * lamGain;
          drsR = this.windDrsR.stepUnitBP((pR * 0.76 + wR * 0.24) * (0.88 + 0.12 * eddyR)) * lamGain;
        }

        roadL += (bufL + rushL + airL + wakeL + drsL) * aero * yawL;
        roadR += (bufR + rushR + airR + wakeR + drsR) * aero * yawR;
      }

      // Uniform ~1.45x road-layer presence lift vs boosted F1 V10 + carbon-monocoque body warmth & clean ceiling (< 0.94)
      roadL *= 1.45;
      roadR *= 1.45;
      const tubL = this.roadTubL.stepUnitBP(roadL) * 0.30 * cock;
      const tubR = this.roadTubR.stepUnitBP(roadR) * 0.30 * cock;
      const fRL = this.roadOutL.stepLP(roadL + tubL);
      const fRR = this.roadOutR.stepLP(roadR + tubR);

      const dRL = fRL - this.dcRLx + this.dcR * this.dcRLy;
      const dRR = fRR - this.dcRRx + this.dcR * this.dcRRy;
      this.dcRLx = fRL; this.dcRLy = dRL;
      this.dcRRx = fRR; this.dcRRy = dRR;

      const rL = Math.tanh(dRL * 0.96) * 0.92;
      const rR = Math.tanh(dRR * 0.96) * 0.92;

      if (monoT) {
        tOutL[i] = 0.5 * (tL + tR);
      } else {
        tOutL[i] = tL;
        tOutR[i] = tR;
      }
      if (monoR) {
        rOutL[i] = 0.5 * (rL + rR);
      } else {
        rOutL[i] = rL;
        rOutR[i] = rR;
      }

      if ((++this.sampleCount & 127) === 0) this.flush();
    }
  }
}

if (typeof registerProcessor === "function") {
  registerProcessor("ar01-tires-road", class extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        { name: "speed", defaultValue: 0, minValue: 0, maxValue: 150 },
        { name: "slipFL", defaultValue: 0, minValue: 0, maxValue: 4 },
        { name: "slipFR", defaultValue: 0, minValue: 0, maxValue: 4 },
        { name: "slipRL", defaultValue: 0, minValue: 0, maxValue: 4 },
        { name: "slipRR", defaultValue: 0, minValue: 0, maxValue: 4 },
        { name: "loadFL", defaultValue: 1, minValue: 0, maxValue: 1.5 },
        { name: "loadFR", defaultValue: 1, minValue: 0, maxValue: 1.5 },
        { name: "loadRL", defaultValue: 1, minValue: 0, maxValue: 1.5 },
        { name: "loadRR", defaultValue: 1, minValue: 0, maxValue: 1.5 },
        { name: "lockFL", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "lockFR", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "lockRL", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "lockRR", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "preLockFL", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "preLockFR", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "tempF", defaultValue: 80, minValue: 20, maxValue: 140 },
        { name: "tempR", defaultValue: 80, minValue: 20, maxValue: 140 },
        { name: "kerbL", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "kerbR", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "bumpL", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "bumpR", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "offTrack", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "wetness", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "brake", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "cockpit", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "camWind", defaultValue: 1, minValue: 0, maxValue: 2 },
        { name: "yaw", defaultValue: 0, minValue: -1, maxValue: 1 },
        { name: "doppler", defaultValue: 1, minValue: 0.5, maxValue: 1.8 },
        { name: "dCompFL", defaultValue: 0, minValue: -6, maxValue: 6 },
        { name: "dCompFR", defaultValue: 0, minValue: -6, maxValue: 6 },
        { name: "dCompRL", defaultValue: 0, minValue: -6, maxValue: 6 },
        { name: "dCompRR", defaultValue: 0, minValue: -6, maxValue: 6 },
        { name: "marble", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "draft", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "drs", defaultValue: 0, minValue: 0, maxValue: 1 },
      ];
    }

    synth = new TiresRoadSynth(sampleRate);

    process(_, outputs, params) {
      const outT = outputs[0];
      const outR = outputs[1];
      if (!outT || outT.length === 0 || !outR || outR.length === 0) return true;
      const tL = outT[0];
      const tR = outT[1] || tL;
      const rL = outR[0];
      const rR = outR[1] || rL;
      this.synth.render(tL, tR, rL, rR, params);
      return true;
    }
  });
}
