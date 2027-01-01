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
 *                      hollow rubber-thwack sawtooth kerbs (ZERO buzzing sines!), dry
 *                      non-tonal carbon-floor rubber marbles (ZERO water-drip bloops!),
 *                      granular gravel-bed crunch & stone pelts, undulating wet water-sheet
 *                      spray & crisp visor raindrops, and velvety open-cockpit helmet wind.
 *
 * Strictly zero per-sample heap allocations, 100% deterministic across 128-sample quanta,
 * sample-rate invariant across 32–96 kHz, denormal-safe, NaN-proof, and exact 0.0 at rest.
 */
import { HUB_F, HUB_R, TYRE_R } from "./car-size.js";
import { LowRate, sin, tanh } from "./sound-math.js";

const TWO_PI = Math.PI * 2;
const WHEELBASE_M = HUB_F - HUB_R;
const WHEEL_CIRC = TWO_PI * TYRE_R; // ~2.073 m slick circumference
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

// On a steady run over the ribs the tyre flexes more than the suspension.
// Keep the grain, but give the tub a hard pulse only as that corner compresses.
function kerbDrive(compressionRate, pink, hz) {
  const rising = clamp(compressionRate / .36, 0, 1);
  if (hz < 0) return (.075 + .145 * rising) + (1.20 - .42 * rising) * pink;
  return (.030 + .190 * rising) + (1.45 - .67 * rising) * pink;
}

// Sample the spring load and bump/rebound velocity at the instant a
// tooth passes. A wheel on rebound follows the surface more lightly.
// Keep old side-only recordings on their original impulse envelope.
function ribForce(hz, load, rate, rng) {
  const reaction = hz > 0 ? .59 + .31 * load + .32 * clamp(rate / .14, -1, 1) : 1;
  return reaction * (.84 + .32 * rng.rand01());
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
 * Authentic rubber-friction architecture:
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
    this.dirt = 0;

    this.noise = new SRNoise(seedBase ^ 0x13, sampleRate);
    this.grainRng = new FastRng(seedBase ^ 0x37);
    this.tearRng = new FastRng(seedBase ^ 0x4d);
    this.ouPitch = new OUDrift(seedBase ^ 0x55, 0.22, sampleRate);
    this.ouTex = new OUDrift(seedBase ^ 0x73, 0.12, sampleRate);
    this.ouPatch = new OUDrift(seedBase ^ 0x91, 0.08, sampleRate);

    // Control smoothing
    this.cSlipAtk = expCoeff(0.012, sampleRate);
    this.cSlipRel = expCoeff(0.042, sampleRate);
    this.cLoad = expCoeff(0.015, sampleRate);
    this.cLock = expCoeff(0.014, sampleRate);
    this.biteS = 0;
    this.releaseRng = new FastRng(seedBase ^ 0xa9);
    this.patchLoaded = false;
    this.releasePhase = this.releaseEnv = this.releaseDrive = 0;
    // The patch deforms over a few milliseconds. A hard step here sounds
    // like a crack on the intercom, especially with the front tyre.
    this.releaseAttack = expCoeff(isFront ? .0032 : .0064, sampleRate);
    this.releaseDecay = Math.exp(-1 / ((isFront ? .010 : .020) * sampleRate));
    this.cSlow = expCoeff(0.055, sampleRate);

    this.slipS = 0;
    this.loadS = 1;
    this.lockS = 0;
    this.preS = 0;
    this.speedS = 0;

    // Wheel-rotation tread roughness, flat-spot memory, breakaway squirm & unlock chirp state
    this.wheelPh = cornerIdx * 0.23;
    this.hopPh = cornerIdx * 0.19;
    this.squirmPh = cornerIdx * 0.29;
    this.squirmEnv = 0;
    this.squirmDec = Math.exp(-1 / (0.032 * sampleRate));
    this.flatSpot = 0;
    this.flatThumpEnv = 0;
    this.flatThumpDec = Math.exp(-1 / (0.014 * sampleRate));
    this.prevLock = 0;
    this.cPrevLockDec = Math.exp(-1 / (0.18 * sampleRate));
    this.unlockChirpEnv = 0;
    this.unlockChirpDec = Math.exp(-1 / (0.012 * sampleRate));
    this.grainPh = 0;
    this.grainEnv = 0;
    this.grainDec = Math.exp(-1 / (0.00085 * sampleRate)); // crisp 0.85 ms tacky rubber-on-aggregate snaps
    this.tearPh = cornerIdx * 0.31;
    this.tearEnv = 0;
    this.tearDec = Math.exp(-1 / ((isFront ? 0.0062 : 0.0086) * sampleRate)); // heavier low-mid chunking on 405 mm rear slicks

    // Stage 1: Warm, tactile loaded rubber-on-aggregate scrub + deep vulcanized carcass body (ZERO vacuum hiss!)
    const fScrubLo = (isFront ? 360 : 235) * det;
    const fScrubHi = (isFront ? 960 : 590) * det;
    this.scrubLoF = new SVF(sampleRate, fScrubLo, 1.55);
    this.scrubHiF = new SVF(sampleRate, fScrubHi, 1.55);
    // The exposed front contact carries sharper detail to the cockpit. The
    // longer path through the rear bulkhead favours the lower tread chatter.
    this.patchF = new SVF(sampleRate, (isFront ? 1610 : 570) * det, 2.25);
    this.carcassBodyF = new SVF(sampleRate, (isFront ? 290 : 225) * det, isFront ? 2.15 : 1.75);

    // Stage 2: Warm, Chewy Viscoelastic Slick Rubber Limit Bite (non-fatiguing low-mid focus!)
    this.baseSingHz = (isFront ? 840 : 520) * det;
    this.singClusterA = new SVF(sampleRate, this.baseSingHz * 0.82, 2.3);
    this.singClusterB = new SVF(sampleRate, this.baseSingHz * 1.00, 3.0);
    this.singClusterC = new SVF(sampleRate, this.baseSingHz * 1.24, 2.2);
    this.singShoulder = new SVF(sampleRate, this.baseSingHz * 1.62, 2.0);
    this.singGritF = new SVF(sampleRate, (isFront ? 1240 : 960) * det, isFront ? 1.85 : 1.25);
    this.patchPhA = cornerIdx * 0.17;
    this.patchPhB = cornerIdx * 0.43 + 0.31;

    // Stage 3: Full lockup heavy tearing rubber scrub + visceral carcass flat-spot thump (ZERO 3.5 kHz screech!)
    // Both shear and lock run during a slide. Sharing phase adds their two
    // pitches, and sharing filter memory advances the resonance twice per sample.
    this.lockPhA = this.patchPhA;
    this.lockPhB = this.patchPhB;
    this.lockBodyF = new SVF(sampleRate, (isFront ? 290 : 225) * det, isFront ? 2.15 : 1.75);
    this.lockScreechA = new SVF(sampleRate, (isFront ? 780 : 540) * det, 2.5);
    this.lockScreechB = new SVF(sampleRate, (isFront ? 1260 : 880) * det, 2.2);
    this.lockRaspF = new SVF(sampleRate, (isFront ? 1820 : 1380) * det, 1.35);
    this.carcassHopF = new SVF(sampleRate, (isFront ? 96 : 82) * det, 1.85);
    this.flatSpotF = new SVF(sampleRate, (isFront ? 94 : 80) * det, 2.0);
    this.unlockChirpF = new SVF(sampleRate, (isFront ? 1180 : 840) * det, 4.2);
    this.hopEnv = 0;
    this.lockSec = 0;
    this.hopDec = Math.exp(-1 / (0.012 * sampleRate));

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
    this.patchF.flush();
    this.carcassBodyF.flush();
    this.singClusterA.flush();
    this.singClusterB.flush();
    this.singClusterC.flush();
    this.singShoulder.flush();
    this.singGritF.flush();
    this.lockBodyF.flush();
    this.lockScreechA.flush();
    this.lockScreechB.flush();
    this.lockRaspF.flush();
    this.carcassHopF.flush();
    this.flatSpotF.flush();
    this.unlockChirpF.flush();
    this.wetSlipF.flush();
    if (this.grainEnv < 1e-12) this.grainEnv = 0;
    if (this.tearEnv < 1e-12) this.tearEnv = 0;
    if (this.hopEnv < 1e-12) this.hopEnv = 0;
    if (this.squirmEnv < 1e-12) this.squirmEnv = 0;
    if (this.flatThumpEnv < 1e-12) this.flatThumpEnv = 0;
    if (this.unlockChirpEnv < 1e-12) this.unlockChirpEnv = 0;
    if (this.prevLock < 1e-12) this.prevLock = 0;
    if (Math.abs(this.dcY) < 1e-18) this.dcY = 0;
  }

  resetFlatSpot() {
    this.flatSpot = 0;
    this.flatThumpEnv = 0;
    this.unlockChirpEnv = 0;
    this.prevLock = 0;
    this.flatSpotF.ic1eq = 0;
    this.flatSpotF.ic2eq = 0;
  }

  // A negative level is reserved for standalone synthesis without a
  // physics source. Explicit zero is authoritative, even under full lock.
  contact(level, strike) {
    const measured = level >= 0;
    this.hit = measured && this.measured && strike > 0 && strike !== this.strike && level > .02;
    const cleared = measured && ((level <= .01 && this.flatSpot > .01) || (!strike && this.strike));
    if (measured !== this.measured || cleared) {
      this.flatThumpEnv = 0;
      this.flatSpotF.ic1eq = this.flatSpotF.ic2eq = 0;
      this.flatSpot = 0;
    }
    if (measured) this.flatSpot = level;
    this.measured = measured;
    this.strike = strike;
  }

  step(speed, slip, load, lock, preLock, temp, wet, offTrack, dop, bite = 0, braking = 0, rearPair = false) {
    // The hop envelope only advances during lock. Clear it at release
    // so an old pulse can't carry into the next contact or block idle.
    if ((this.hopEnv || this.lockSec || this.carcassHopF.ic1eq) && (this.lockS <= .02 || load <= .001 || speed < .05)) {
      this.hopEnv = this.lockSec = 0;
      this.carcassHopF.ic1eq = this.carcassHopF.ic2eq = 0;
    }
    // Reset persistent flat-spot cleanly at standstill (< 0.05 m/s)
    if (speed < 0.05) {
      this.flatSpot = 0;
      this.flatThumpEnv = 0;
      this.unlockChirpEnv = 0;
      this.prevLock = 0;
      this.flatSpotF.ic1eq = 0;
      this.flatSpotF.ic2eq = 0;
    }
    // Exact 0.0 fast-path when tire is unloaded, stopped, or rolling cleanly without slip/flat-spot
    const hasFlatSpot = this.flatSpot > 0.02 && speed > 1.0 && load > 0.15;
    // A wheel spinning in the air cannot make an unlock chirp on landing.
    if (load <= .001 || speed < .05) {
      this.prevLock = this.unlockChirpEnv = this.biteS = 0;
      this.patchLoaded = false;
      this.releasePhase = this.releaseEnv = this.releaseDrive = 0;
    } else {
      this.biteS += (bite - this.biteS) * this.cLock;
    }
    // Let go as soon as the patch strains, before the slower rear cadence
    // has run a full cycle. Hysteresis keeps a steady slip from retriggering.
    if (this.biteS < .035) this.patchLoaded = false;
    if (!this.patchLoaded && this.biteS > .2) {
      this.patchLoaded = true;
      this.releasePhase = 1;
    }
    const want = (speed > 0.25 && load > 0.005 && (slip > 0.04 || lock > 0.02 || preLock > 0.04 || bite > .01))
      || hasFlatSpot || this.flatThumpEnv > 1e-5 || this.unlockChirpEnv > 1e-5;
    if (!want && this.slipS < 1e-4 && this.lockS < 1e-4 && this.preS < 1e-4 &&
        this.hopEnv < 1e-5 && Math.abs(this.dcY) < 1e-7) {
      this.slipS = 0;
      this.lockS = 0;
      this.preS = 0;
      this.dcX = 0;
      this.dcY = 0;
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

    // Persistent per-corner flat-spot memory & sharp lockup-unlock re-spin chirp
    if (!this.measured && lk > 0.45 && sp > 18) {
      this.flatSpot = clamp(this.flatSpot + (lk - 0.45) * clamp((sp - 18) / 28, 0.25, 1.4) * 0.95 * this.invSr, 0, 1);
    } else if (!this.measured && this.flatSpot > 0 && sp > 0.05) {
      this.flatSpot = Math.max(0, this.flatSpot - (sp * this.invSr) / 900);
    }
    if (lk > 0.65) {
      this.prevLock = Math.max(this.prevLock, lk);
    } else if (this.prevLock > 0.65 && lk < 0.35 && sp > 12) {
      this.unlockChirpEnv = Math.max(this.unlockChirpEnv, clamp(0.68 + 0.32 * spNorm, 0.55, 1.0));
      this.prevLock = 0;
    } else {
      this.prevLock *= this.cPrevLockDec;
    }

    // Wheel-rotation tread modulation, flat-spot revolution thump & coarse-tarmac grain impulses
    const wheelHz = (sp * (1 - 0.85 * lk) / WHEEL_CIRC) * dop;
    this.wheelPh += wheelHz * this.invSr;
    const turn = this.wheelPh >= 1;
    if (turn) this.wheelPh -= Math.floor(this.wheelPh);
    const strike = this.measured ? this.hit : turn;
    if (strike && lk < .3 && ld > .15 && this.flatSpot > .02) {
      const fsAmp = Math.sqrt(this.flatSpot) * (.62 + .38 * spNorm);
      this.flatThumpEnv = Math.max(this.flatThumpEnv, clamp(fsAmp, .08, 1));
    }
    const treadPulse = 0.86 + 0.14 * sin(TWO_PI * this.wheelPh);

    // Stochastic tacky rubber-on-aggregate micro-snaps & fibrous tread-block tear-chatter (SR-invariant Poisson renewal)
    const grainRate = clamp(115 + sp * 15 + sl * 175, 75, 920);
    this.grainPh += grainRate * this.invSr;
    if (this.grainPh >= 1) {
      this.grainPh -= 0.44 + 1.12 * this.grainRng.rand01();
      this.grainEnv = Math.max(this.grainEnv, 0.42 + 0.58 * this.grainRng.rand01());
    }
    this.grainEnv *= this.grainDec;

    const tearRate = this.isFront
      ? clamp((26 + 24 * clamp(sl, 0, 1.8) + 18 * lk) * (0.86 + 0.28 * ouG), 20, 88)
      : clamp((18 + 14 * clamp(sl, 0, 1.8) + 10 * lk) * (0.86 + 0.28 * ouG), 18, 45);
    this.tearPh += tearRate * this.invSr;
    if (this.tearPh >= 1) {
      this.tearPh -= 0.42 + 1.16 * this.tearRng.rand01();
      this.tearEnv = Math.max(this.tearEnv, 0.46 + 0.54 * this.tearRng.rand01());
    }
    this.tearEnv *= this.tearDec;

    // Periodic filter retune (~1.8 ms, exact across 32–96 kHz)
    if (++this.tuneCtr >= this.tuneStride) {
      this.tuneCtr = 0;
      const d = this.det * dop;
      // 3-zone viscoelastic slip shaping:
      //   80–93% grip (sl 0.72..0.95): textured fibrous loading scrub
      //   95–106% peak grip (sl 0.95..1.08): taut tacky rubber bite (1.06x Q)
      //   > 112% breakaway slide: broader Q (0.76x) + -22% pitch sag
      const peakWin = fade(sl, 0.90, 0.98) * (1 - fade(sl, 1.06, 1.14));
      const breakWin = fade(sl, 1.10, 1.52);
      const zoneQ = (1 + 0.06 * peakWin) * (1 - 0.24 * breakWin);
      const peakLift = 1 + 0.12 * fade(sl, 0.55, 1.02) - 0.24 * fade(sl, 1.10, 1.65);
      const loadShift = 0.94 + 0.10 * ld;
      const tempShift = 1.05 - 0.10 * tempNorm;
      const driftShift = 1 + 0.026 * ouP;

      const singHz = this.baseSingHz * peakLift * loadShift * tempShift * driftShift * (0.92 + 0.14 * spNorm) * dop;
      const qScale = (1 - 0.38 * wet) * zoneQ;
      this.singClusterA.tune(singHz * (0.82 + 0.015 * ouT), 2.3 * qScale);
      this.singClusterB.tune(singHz * 1.00, 3.0 * qScale);
      this.singClusterC.tune(singHz * (1.24 - 0.015 * ouG), 2.2 * qScale);
      this.singShoulder.tune(singHz * (1.62 + 0.03 * ouT), 2.0 * qScale);
      this.singGritF.tune((this.isFront ? 1240 : 960) * d * (0.86 + 0.22 * spNorm), this.isFront ? 1.85 : 1.25);

      this.scrubLoF.tune((this.isFront ? 360 : 235) * d * (0.86 + 0.24 * spNorm), 1.55);
      this.scrubHiF.tune((this.isFront ? 960 : 590) * d * (0.86 + 0.24 * spNorm), 1.55);
      this.patchF.tune((this.isFront ? 1610 : 570) * d * (.89 + .15 * spNorm) * tempShift * driftShift, 2.25);
      const bodyHz = (this.isFront ? 290 : 225) * d * (0.86 + 0.20 * spNorm) * (1 - 0.12 * breakWin);
      const bodyQ = this.isFront ? 2.15 : 1.75;
      this.carcassBodyF.tune(bodyHz, bodyQ);
      this.lockBodyF.tune(bodyHz, bodyQ);

      // Heavy rubbery lockup scrub, carcass flat-spot thump & crisp unlock chirp (ZERO piercing 3.5 kHz screech!)
      const lkSp = 0.86 + 0.22 * spNorm + 0.03 * ouP;
      const qWet = 1 - 0.40 * wet;
      this.lockScreechA.tune((this.isFront ? 780 : 540) * d * lkSp, 2.5 * qWet);
      this.lockScreechB.tune((this.isFront ? 1260 : 880) * d * lkSp, 2.2 * qWet);
      this.lockRaspF.tune((this.isFront ? 1820 : 1380) * d * lkSp, 1.35);
      this.carcassHopF.tune((this.isFront ? 96 : 82) * d * (0.88 + 0.20 * spNorm), 1.85);
      this.flatSpotF.tune((this.isFront ? 94 : 80) * d * (0.88 + 0.20 * spNorm), 2.0);
      this.unlockChirpF.tune((this.isFront ? 1180 : 840) * d * (0.90 + 0.20 * spNorm), 4.2 * qWet);
    }

    // --- STAGE 1: Tactile Pre-Limit & Loaded Warm Rubber Scrub (pink-dominant -> ZERO vacuum hiss!) ---
    const loadScrubRise = 1 + 0.16 * fade(sl, 0.72, 0.88) * (1 - fade(sl, 0.88, 0.96));
    // The warning before the limit: from 40 % of the peak on, and 5 dB up until the tyre lets go
    const slide = fade(sl, 0.92, 1.12);
    const warn = 1 + 0.80 * fade(sl, 0.36, 0.60) * (1 - slide);
    const scrubEnv = fade(sl, 0.14, 0.72) * warn * loadScrubRise * (1 - 0.50 * fade(sl, 0.80, 1.04)) * (1 - 0.42 * lk) * (0.74 + 0.26 * spNorm);
    const choppyTex = (0.24 + 0.76 * this.grainEnv) * (0.46 + 0.54 * this.tearEnv) * treadPulse * (1 + 0.12 * ouG);
    const scrubLo = this.scrubLoF.stepUnitBP((pn * 0.86 + wn * 0.14) * choppyTex);
    // Fine dirt muffles the upper scrub. Leave the warning at the
    // limit, lockup and carcass impacts on their own signal paths.
    const scrubHi = this.scrubHiF.stepUnitBP((pn * 0.76 + wn * 0.24) * choppyTex) * (1 - .75 * this.dirt);
    // Keep low scrub behind the brakes while still rolling. As a slide
    // develops, yield the extra patch attack instead. Both cues start on time.
    const outScrub = (scrubLo * (this.isFront ? 1.12 : 1.54) * (1 - .68 * braking * (1 - slide))
      + scrubHi * (this.isFront ? 0.74 : 0.34)) * scrubEnv * (0.48 + 0.52 * dryMul) * 2.95;

    // --- STAGE 2: Tacky Fibrous Viscoelastic Limit-Grip Bite + >112% Breakaway Tread-Squirm Tear ---
    let squirmMod = 1;
    if (sl > 1.12) {
      const breakAmt = fade(sl, 1.12, 1.55);
      const sqRate = clamp((10.5 + 7.5 * clamp(sl - 1.12, 0, 1.0)) * (0.90 + 0.20 * ouT), 10, 18);
      this.squirmPh += sqRate * this.invSr;
      if (this.squirmPh >= 1) {
        this.squirmPh -= 0.65 + 0.70 * this.grainRng.rand01();
        this.squirmEnv = 0.55 + 0.45 * this.grainRng.rand01();
      }
      this.squirmEnv *= this.squirmDec;
      squirmMod = 1 + breakAmt * (0.38 * this.squirmEnv - 0.14);
    } else if (this.squirmEnv > 1e-5) {
      this.squirmEnv *= this.squirmDec;
    }
    const singEnv = fade(sl, 0.62, 1.15) * (1 - 0.62 * lk) * (0.70 + 0.30 * spNorm) * dryMul;
    let outSing = 0;
    if (singEnv > 1e-4) {
      // Pink-noise + OU jittered asymmetric sawtooth/relaxation stick-slip micro-snaps (ZERO hollow wind pipe!)
      const peakLift = 1 + 0.12 * fade(sl, 0.55, 1.02) - 0.24 * fade(sl, 1.10, 1.65);
      const singHz = this.baseSingHz * peakLift * (0.92 + 0.14 * spNorm) * dop;
      this.patchPhA += singHz * (0.965 + 0.065 * ouP + 0.085 * pn) * this.invSr;
      this.patchPhB += singHz * (1.038 - 0.055 * ouT - 0.080 * pn) * this.invSr;
      if (this.patchPhA >= 1) this.patchPhA -= Math.floor(this.patchPhA);
      if (this.patchPhB >= 1) this.patchPhB -= Math.floor(this.patchPhB);
      const sawA = this.patchPhA * 2 - 1;
      const sawB = this.patchPhB * 2 - 1;
      const stickA = tanh(sawA * 2.2) - 0.5 * sawA;
      const stickB = tanh(sawB * 2.2) - 0.5 * sawB;
      const stickMicro = (stickA * 0.62 + stickB * 0.38) * 0.72 * (0.28 + 0.72 * this.tearEnv) * (0.34 + 0.66 * this.grainEnv);

      // Keep wideband noise strictly linear BEFORE band-limiting SVFs so RMS & spectrum are 100% SR-invariant (32–96 kHz)!
      const peakSingComp = 1 + 0.14 * fade(sl, 0.90, 0.98) * (1 - fade(sl, 1.06, 1.14));
      const fibChop = (0.26 + 0.74 * this.grainEnv) * (0.44 + 0.56 * this.tearEnv);
      const frictionExc = ((pn * 0.76 + wn * 0.24) * fibChop * 1.65 + stickMicro * 0.82) * squirmMod;
      const cA = this.singClusterA.stepUnitBP(frictionExc) * 0.74 * peakSingComp;
      const cB = this.singClusterB.stepUnitBP(frictionExc) * 1.18 * peakSingComp;
      const cC = this.singClusterC.stepUnitBP(frictionExc) * 0.58 * peakSingComp;
      const sh = this.singShoulder.stepUnitBP(frictionExc) * (this.isFront ? 0.24 : 0.45) * (0.75 + 0.25 * ouT);
      const grit = this.singGritF.stepUnitBP((pn * 0.64 + wn * 0.36) * choppyTex) * (this.isFront ? 0.54 : 0.94);
      const bodyTex = this.isFront
        ? (pn * 0.84 + wn * 0.16) * (0.56 + 0.44 * this.tearEnv) * treadPulse * squirmMod
        : (pn * 0.82 + wn * 0.18) * choppyTex * squirmMod;
      const bodyRaw = this.carcassBodyF.stepUnitBP(bodyTex);
      const body = bodyRaw * (this.isFront ? 0.82 : 1.15);
      const breath = 0.84 + 0.16 * ouT;
      const singSum = cA + cB + cC + sh + grit + body;
      const frontBodyLift = this.isFront ? bodyRaw * (2.15 - 1.52 * braking * slide) : 0;
      outSing = (tanh((singSum + 0.12 * singSum * singSum) * 0.84) + frontBodyLift) * singEnv * breath * 1.08;
    }

    // A stretched contact patch grips in irregular clusters, unlike a valve
    // cycling. Reuse this wheel's tread and aggregate noise so a dry stop,
    // a wet patch and the recovery all maintain continuous tread phase.
    // Keep the short onset separate from the slower transition to full lock.
    const grab = fade(pre, .075, .64) * (1 - lk);
    const shudderMul = 1 + grab * (.37 * this.tearEnv + .23 * this.grainEnv + .11 * ouG - .13);
    const tension = grab * (.60 + .40 * spNorm) * (1 - .32 * wet);
    // The slide and the patch share grain impulses. Crossfade by slip even
    // in rain, where the sustained tone is quieter. A wheel already sliding
    // sideways can still send a drive cue. Leave the brake warning intact.
    const overlap = slide * (1 - fade(pre, 0, .04));
    const residual = .25 * (1 - fade(sl, 1.5, 2.4));
    const texture = .54 + .70 * this.tearEnv + .27 * this.grainEnv;
    const strain = this.biteS * (1 - lk) * (.54 + .46 * spNorm) * (1 + .24 * wet);
    // A dusted tyre rejoins through loose grains before the tackier
    // centre of the slick reaches clean asphalt. Keep lock and brake cues.
    const grains = strain * (texture + (residual - texture) * overlap) * (1 - .65 * offTrack) * (1 - .65 * this.dirt * (1 - braking));
    // Loaded rubber releases in short groups. Larger rear contact patches
    // let go more slowly, with a little variation in spacing and strength.
    if (this.biteS > .008) {
      const rate = (this.isFront ? 15 + .20 * sp : 6 + .10 * sp) * (.86 + .16 * ld + .12 * ouG);
      this.releasePhase += rate * this.invSr;
      if (this.releasePhase >= 1) {
        this.releasePhase -= .72 + .56 * this.releaseRng.rand01();
        this.releaseDrive = .78 + .37 * this.releaseRng.rand01();
      }
      this.releaseDrive *= this.releaseDecay;
      this.releaseEnv += this.releaseAttack * (this.releaseDrive - this.releaseEnv);
    } else {
      this.releasePhase = this.releaseEnv = this.releaseDrive = 0;
    }
    // Bite peaks on the way into a lock and again as the wheel recovers.
    // Either peak can coincide with a release pulse and swamp the lock.
    // Ease only the pulse drive above 2, approaching 4 without clipping
    // the waveform. Leave the slide crossfade and brake shudder separate.
    const patchGain = this.isFront ? 20 : 33.6;
    const pulse = .12 + 3.84 * this.releaseEnv;
    const drive = strain * texture * pulse * patchGain;
    const excess = drive > 2 ? 1 - 2 / drive : 0;
    const cluster = pulse * (1 - excess * excess);
    // The more continuous front warning under hard braking already has
    // a shallow attack. Preserve it as pressure takes over from the pulse.
    const release = this.isFront ? cluster * (1 - braking) + (.57 + .72 * this.releaseEnv) * braking : cluster;
    const patch = this.patchF.stepUnitBP((pn * .64 + wn * .36) * choppyTex * release);
    const pull = (1 - .68 * braking * slide) * (
      tension * (scrubLo * (4.7 + 1.5 * tempNorm) + scrubHi * (4.8 - 1.3 * tempNorm))
      + grains * (patch * patchGain + scrubHi * 2.6));

    // --- STAGE 3B: Full Lockup Violent Rubber Shred & Unipolar Flat-Spot Carcass Thump ---
    let outLock = 0;
    if (lk > 0.02) {
      // Two sustained rear locks stack their low hops and pitched buzz.
      // Keep each attack, then let those two components settle into the
      // broadband shear. A lone lock and the front warnings stay distinct.
      let settled = 0;
      if (rearPair || this.lockSec) {
        this.lockSec = clamp(this.lockSec + (rearPair && lk > .8 ? 1 : -3) * this.invSr, 0, .235);
        settled = fade(this.lockSec, .075, .235);
      }
      const lkEnv = fade(lk, 0.04, 0.40) * (0.68 + 0.32 * spNorm);
      const hopRate = clamp(14 + sp * 0.48, 12, 32);
      this.hopPh += hopRate * this.invSr;
      if (this.hopPh >= 1) {
        this.hopPh -= 0.55 + 0.90 * this.grainRng.rand01();
        if (this.hopPh >= 1) this.hopPh -= Math.floor(this.hopPh);
        this.hopEnv = Math.max(this.hopEnv, 0.70 + 0.30 * this.grainRng.rand01());
      }
      this.hopEnv *= this.hopDec;
      const carcassHop = this.carcassHopF.stepUnitBP(this.hopEnv * (0.35 + 0.65 * pn) + pn * 0.20) * 3.15;

      // Warm, heavy tearing locked-slick rubber scrub + visceral flat-spot carcass thump (ZERO ear-piercing 3.5 kHz screech!)
      const lkHz = (this.isFront ? 780 : 540) * (0.86 + 0.22 * spNorm) * dop;
      this.lockPhA += lkHz * (0.97 + 0.08 * pn + 0.04 * ouP) * this.invSr;
      this.lockPhB += lkHz * 1.54 * (1.02 - 0.07 * pn + 0.04 * ouT) * this.invSr;
      if (this.lockPhA >= 1) this.lockPhA -= Math.floor(this.lockPhA);
      if (this.lockPhB >= 1) this.lockPhB -= Math.floor(this.lockPhB);
      const lSawA = this.lockPhA * 2 - 1;
      const lSawB = this.lockPhB * 2 - 1;
      const lTearA = tanh(lSawA * 1.85) - 0.45 * lSawA;
      const lTearB = tanh(lSawB * 1.85) - 0.45 * lSawB;
      const lockChop = (0.34 + 0.66 * this.grainEnv) * (0.48 + 0.52 * this.tearEnv);
      const lkBite = (lTearA * 0.34 + lTearB * 0.20) * (0.42 + 0.58 * this.tearEnv) * (0.46 + 0.54 * this.grainEnv);

      // Linear pre-filter excitation guarantees SR-invariant locked-wheel tear across 32–96 kHz
      const shearExc = (pn * 0.76 + wn * 0.24) * lockChop * 1.85 + lkBite * (1 - .74 * settled);
      const scA = this.lockScreechA.stepUnitBP(shearExc) * 1.30;
      const scB = this.lockScreechB.stepUnitBP(shearExc) * 0.72;
      const rasp = this.lockRaspF.stepUnitBP((pn * 0.64 + wn * 0.36) * lockChop * 0.92) * 0.46;
      const lkBody = this.lockBodyF.stepUnitBP((pn * 0.84 + wn * 0.16) * lockChop * 1.72) * (this.isFront ? 1.15 : 1.40);
      const lockRaw = scA + scB + rasp + lkBody;
      const dryTear = tanh((lockRaw + 0.12 * lockRaw * lockRaw) * 0.88) * (0.44 + 0.56 * dryMul);
      // The hop filter already adds body gain. Leave this pulse below the
      // continuous tear so two braking wheels do not resemble two impacts.
      outLock = (dryTear * 1.85 + carcassHop * (1 - .57 * settled)) * lkEnv;
    }

    // --- Per-Revolution Persistent Flat-Spot Thump & Sharp Lockup-Unlock Re-Spin Chirp ---
    let outFlatSpot = 0;
    if (this.flatThumpEnv > 1e-5) {
      outFlatSpot = this.flatSpotF.stepUnitBP((0.55 + 0.45 * pn) * this.flatThumpEnv) * 2.65 * (1 - lk);
      this.flatThumpEnv *= this.flatThumpDec;
    }
    let outUnlockChirp = 0;
    if (this.unlockChirpEnv > 1e-5) {
      outUnlockChirp = this.unlockChirpF.stepUnitBP((wn * 0.65 + pn * 0.35) * this.unlockChirpEnv) * 1.20 * (0.40 + 0.60 * dryMul);
      this.unlockChirpEnv *= this.unlockChirpDec;
    }

    // --- Wet Hydro-Sliding Shear Sizzle ---
    let outWetSlip = 0;
    if (wet > 0.03 && (sl > 0.25 || lk > 0.05)) {
      const wEnv = wet * clamp(sl * 0.7 + lk * 0.85, 0, 1.35) * (0.55 + 0.45 * spNorm);
      outWetSlip = this.wetSlipF.stepUnitBP((wn * 0.75 + pn * 0.25) * (0.65 + 0.35 * this.grainEnv)) * wEnv * 0.26;
    }

    const total = ((outScrub + outSing) * (1 - .76 * this.dirt * (1 - .36 * slide)) * shudderMul + pull + outLock + outFlatSpot + outUnlockChirp + outWetSlip) * moveGate * loadGain;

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
    // Changing one wheel's tooth count must not move later rain drops,
    // road grains or the other axle's impulses.
    this.ribFL = new FastRng(0x185ac90f);
    this.ribFR = new FastRng(0x7e1cd281);
    this.ribRL = new FastRng(0x1e4a7925);
    this.ribRR = new FastRng(0x86e2d0ab);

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
    this.offFL = 0; this.offFR = 0; this.offRL = 0; this.offRR = 0; // how far each wheel is off the road
    this.stonesL = 0; this.stonesR = 0;                             // how much of that is gravel
    this.kerbLS = 0;
    this.kerbRS = 0;
    this.cockS = 0;
    this.recordedRoad = 0;
    this.windCamS = 1;
    this.yawS = 0;
    this.marbleS = 0;
    this.draftS = 0;
    this.draftPanS = 0;
    this.drsS = 0;
    this.prevDrsIn = 0;
    this.drsBurstEnv = 0;
    this.drsBurstDec = Math.exp(-1 / (0.062 * sr));
    this.vortexPhL = 0.11;
    this.vortexPhR = 0.57;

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
    this.asphMicroPhL = 0.13;
    this.asphMicroPhR = 0.61;
    this.asphMicroEnvL = 0;
    this.asphMicroEnvR = 0;
    this.asphMicroDec = Math.exp(-1 / (0.0020 * sr));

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

    // 3. SAWTOOTH KERBS (two-axle unipolar upward impulse + rebound — ZERO square-wave sign flips!)
    this.kerbWbTeeth = WHEELBASE_M / KERB_SPACING_M;
    this.kerbDistLF = 0;
    this.kerbDistLR = -this.kerbWbTeeth;
    this.kerbDistRF = 0.18;
    this.kerbDistRR = 0.18 - this.kerbWbTeeth;
    this.ribStartFL = this.ribStartFR = this.ribStartRL = this.ribStartRR = -1;
    this.kerbImpLF = 0;
    this.kerbImpLR = 0;
    this.kerbImpRF = 0;
    this.kerbImpRR = 0;
    this.kerbRebLF = 0;
    this.kerbRebLR = 0;
    this.kerbRebRF = 0;
    this.kerbRebRR = 0;
    this.kerbSnapLF = 0;
    this.kerbSnapLR = 0;
    this.kerbSnapRF = 0;
    this.kerbSnapRR = 0;
    this.kerbImpDecF = Math.exp(-1 / (0.0045 * sr));
    this.kerbImpDecR = Math.exp(-1 / (0.0066 * sr));
    this.cKerbReb = expCoeff(0.0032, sr);              // fast physical suspension rebound follower (SR-invariant!)
    this.kerbSnapDec = Math.exp(-1 / (0.0017 * sr));   // crisp 1.7 ms leading-edge concrete-tooth rubber slap
    this.kerbFrontDrumL = new SVF(sr, 96, 1.35);       // punchy damped front slick-carcass / wishbone hit (~98 Hz)
    this.kerbFrontDrumR = new SVF(sr, 101, 1.35);
    this.kerbFrontTubL = new SVF(sr, 316, 1.55);       // woody front carbon bulkhead / upright thwack (~320 Hz)
    this.kerbFrontTubR = new SVF(sr, 332, 1.55);
    this.kerbRearDrumL = new SVF(sr, 68, 1.30);        // deeper wide-slick rear floorboard carcass (~70 Hz)
    this.kerbRearDrumR = new SVF(sr, 72, 1.30);
    this.kerbRearTubL = new SVF(sr, 215, 1.50);        // deeper rear monocoque floorboard vibration (~220 Hz)
    this.kerbRearTubR = new SVF(sr, 228, 1.50);
    this.kerbRibL = new SVF(sr, 660, 1.50);            // dry rubber edge slapping concrete sawtooth rib
    this.kerbRibR = new SVF(sr, 700, 1.50);
    this.kerbEdgeL = new SVF(sr, 1340, 1.45);          // punchy high-mid concrete-tooth leading edge cut
    this.kerbEdgeR = new SVF(sr, 1420, 1.45);

    // 4. OFF-LINE RUBBER MARBLES (burst-clustered hollow carbon-floor & sidepod clag pings!)
    // A brief crossing can cover several metres before a second strike.
    // Start partway through the first interval after a genuinely clean
    // stretch. A single rough sample must not restart a burst. Keep the
    // timing RNG separate so strikes never change tyre or wind noise.
    this.rubberL = new FastRng(0x48f9541b);
    this.rubberR = new FastRng(0x9d23b70e);
    this.marbleQuiet = 1;
    this.marblePhL = this.marblePhR = 0;
    this.marbleEnvL = 0;
    this.marbleEnvR = 0;
    this.marbleBurstLeftL = 0;
    this.marbleBurstLeftR = 0;
    this.marbleSubTimerL = 0;
    this.marbleSubTimerR = 0;
    this.marbleDecL = this.marbleDecR = Math.exp(-1 / (0.0031 * sr));
    this.marbleHiL = new SVF(sr, 3250, 1.55);
    this.marbleHiR = new SVF(sr, 3550, 1.55);
    this.marbleMidL = new SVF(sr, 1180, 3.2);
    this.marbleMidR = new SVF(sr, 1280, 3.2);
    // The first pellet of a cluster also kicks the floor. The smaller
    // rebounds tick against the arch without repeating the low impact.
    this.floorL = new SVF(sr, 365, 4);
    this.floorR = new SVF(sr, 365, 4);

    // 5. OFF-TRACK GRASS / DIRT & LOOSE GRAVEL CRUNCH (granular stone crush + dry stone ticks — ZERO tin foil/bloops!)
    this.turfPhL = 0.2;
    this.turfPhR = 0.7;
    this.turfEnvL = 0;
    this.turfEnvR = 0;
    this.turfDec = Math.exp(-1 / (0.020 * sr));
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
    this.turfSubL = new SVF(sr, 128, 0.80);
    this.turfSubR = new SVF(sr, 136, 0.80);
    this.turfMidL = new SVF(sr, 330, 0.95);
    this.turfMidR = new SVF(sr, 352, 0.95);
    this.gravelCrunchL = new SVF(sr, 1850, 0.90);
    this.gravelCrunchR = new SVF(sr, 2020, 0.90);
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
    this.spraySheetL = new SVF(sr, 2900, 0.95);
    this.spraySheetR = new SVF(sr, 3100, 0.95);
    this.hydroBowL = new SVF(sr, 520, 0.95);
    this.hydroBowR = new SVF(sr, 560, 0.95);
    this.hydroSprayL = new SVF(sr, 2950, 0.88);
    this.hydroSprayR = new SVF(sr, 3150, 0.88);
    this.rainVisorL = new SVF(sr, 2250, 1.15);
    this.rainVisorR = new SVF(sr, 2480, 1.15);
    this.rainShellL = new SVF(sr, 760, 1.30);
    this.rainShellR = new SVF(sr, 840, 1.30);
    this.floorWaterL = new SVF(sr, 210, 0.95);
    this.floorWaterR = new SVF(sr, 228, 0.95);
    this.wetPace = 0;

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

    this.asphPace = 0; this.aeroPace = 0; this.asphLoadL = 1; this.asphLoadR = 1; // slow curves, renewed with the filters
    this.tuneStride = Math.max(24, Math.round(sr * 0.0022));
    this.tuneCtr = this.tuneStride; // the first sample sets everything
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
    this.kerbFrontDrumL.flush(); this.kerbFrontDrumR.flush();
    this.kerbFrontTubL.flush(); this.kerbFrontTubR.flush();
    this.kerbRearDrumL.flush(); this.kerbRearDrumR.flush();
    this.kerbRearTubL.flush(); this.kerbRearTubR.flush();
    this.kerbRibL.flush(); this.kerbRibR.flush();
    this.kerbEdgeL.flush(); this.kerbEdgeR.flush();
    this.marbleHiL.flush(); this.marbleHiR.flush();
    this.marbleMidL.flush(); this.marbleMidR.flush();
    this.floorL.flush(); this.floorR.flush();
    this.turfSubL.flush(); this.turfSubR.flush();
    this.turfMidL.flush(); this.turfMidR.flush();
    this.gravelCrunchL.flush(); this.gravelCrunchR.flush();
    this.stoneTickL.flush(); this.stoneTickR.flush();
    this.sprayBodyL.flush(); this.sprayBodyR.flush();
    this.spraySheetL.flush(); this.spraySheetR.flush();
    this.hydroBowL.flush(); this.hydroBowR.flush();
    this.hydroSprayL.flush(); this.hydroSprayR.flush();
    this.rainVisorL.flush(); this.rainVisorR.flush();
    this.rainShellL.flush(); this.rainShellR.flush();
    this.floorWaterL.flush(); this.floorWaterR.flush();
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
    if (this.kerbImpLF < 1e-12) this.kerbImpLF = 0;
    if (this.kerbImpLR < 1e-12) this.kerbImpLR = 0;
    if (this.kerbImpRF < 1e-12) this.kerbImpRF = 0;
    if (this.kerbImpRR < 1e-12) this.kerbImpRR = 0;
    if (Math.abs(this.kerbRebLF) < 1e-12) this.kerbRebLF = 0;
    if (Math.abs(this.kerbRebLR) < 1e-12) this.kerbRebLR = 0;
    if (Math.abs(this.kerbRebRF) < 1e-12) this.kerbRebRF = 0;
    if (Math.abs(this.kerbRebRR) < 1e-12) this.kerbRebRR = 0;
    if (this.kerbSnapLF < 1e-12) this.kerbSnapLF = 0;
    if (this.kerbSnapLR < 1e-12) this.kerbSnapLR = 0;
    if (this.kerbSnapRF < 1e-12) this.kerbSnapRF = 0;
    if (this.kerbSnapRR < 1e-12) this.kerbSnapRR = 0;
    if (this.asphMicroEnvL < 1e-12) this.asphMicroEnvL = 0;
    if (this.asphMicroEnvR < 1e-12) this.asphMicroEnvR = 0;
    if (this.drsBurstEnv < 1e-12) this.drsBurstEnv = 0;
    if (this.marbleEnvL < 1e-12) this.marbleEnvL = 0;
    if (this.marbleEnvR < 1e-12) this.marbleEnvR = 0;
    if (this.turfEnvL < 1e-12) this.turfEnvL = 0;
    if (this.turfEnvR < 1e-12) this.turfEnvR = 0;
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

  resetFlatSpots() {
    this.fl.resetFlatSpot();
    this.fr.resetFlatSpot();
    this.rl.resetFlatSpot();
    this.rr.resetFlatSpot();
  }

  render(tOutL, tOutR, rOutL, rOutR, p) {
    const n = tOutL.length;
    const monoT = tOutL === tOutR;
    const monoR = rOutL === rOutR;

    const get = (arr, i, def, lo, hi) => {
      const v = arr ? arr[arr.length === 1 ? 0 : i] : def;
      return v >= lo ? (v <= hi ? v : v === Infinity ? def : hi) : v < lo && v !== -Infinity ? lo : def;
    };
    // The values hold still for a whole block in the game, so they are read once
    let still = true;
    for (const k in p) if (p[k] && p[k].length > 1) { still = false; break; }
    let bFL, bFR, bRL, bRR, rearPair;
    let soilL, soilR, sprayL, sprayR, marblePan;
    let kFL, kFR, kRL, kRR, exactL, exactR;
    let hzFL, hzFR, hzRL, hzRR;
    let speed, sFL, sFR, sRL, sRR, lFL, lFR, lRL, lRR, lkFL, lkFR, lkRL, lkRR, pFL, pFR, pRL, pRR, tempF, tempR, tFL, tFR, tRL, tRR, kerbLIn, kerbRIn, bumpLIn, bumpRIn, offIn, wetIn, cockIn, recording, camWIn, yawIn, dop, dcFL, dcFR, dcRL, dcRR, mblIn, brkIn, braking, draftIn, draftPanIn, drsIn, sfFL, sfFR, sfRL, sfRR;

    for (let i = 0; i < n; i++) {
      if (i === 0 || !still) {
        speed = get(p?.speed, i, 0, 0, 150);
        sFL = get(p?.slipFL, i, 0, 0, 4);
        sFR = get(p?.slipFR, i, 0, 0, 4);
        sRL = get(p?.slipRL, i, 0, 0, 4);
        sRR = get(p?.slipRR, i, 0, 0, 4);
        lFL = get(p?.loadFL, i, 1, 0, 1.5);
        lFR = get(p?.loadFR, i, 1, 0, 1.5);
        lRL = get(p?.loadRL, i, 1, 0, 1.5);
        lRR = get(p?.loadRR, i, 1, 0, 1.5);
        lkFL = get(p?.lockFL, i, 0, 0, 1);
        lkFR = get(p?.lockFR, i, 0, 0, 1);
        lkRL = get(p?.lockRL, i, 0, 0, 1);
        lkRR = get(p?.lockRR, i, 0, 0, 1);
        rearPair = lkRL > .8 && lkRR > .8 && lRL > .03 && lRR > .03;
        pFL = get(p?.preLockFL, i, 0, 0, 1);
        pFR = get(p?.preLockFR, i, 0, 0, 1);
        tempF = get(p?.tempF, i, 80, 20, 140);
        tempR = get(p?.tempR, i, 80, 20, 140);
        pRL = get(p?.preLockRL, i, 0, 0, 1);
        pRR = get(p?.preLockRR, i, 0, 0, 1);
        bFL = get(p?.biteFL, i, 0, 0, 1);
        bFR = get(p?.biteFR, i, 0, 0, 1);
        bRL = get(p?.biteRL, i, 0, 0, 1);
        bRR = get(p?.biteRR, i, 0, 0, 1);
        // A legacy capture may only contain axle averages.
        tFL = get(p?.tempFL, i, 0, 0, 140) || tempF;
        tFR = get(p?.tempFR, i, 0, 0, 140) || tempF;
        tRL = get(p?.tempRL, i, 0, 0, 140) || tempR;
        tRR = get(p?.tempRR, i, 0, 0, 140) || tempR;
        kerbLIn = get(p?.kerbL, i, 0, 0, 1);
        kerbRIn = get(p?.kerbR, i, 0, 0, 1);
        // -1 means no channel. A measured zero must suppress legacy strikes.
        kFL = get(p?.kerbFL, i, -1, -1, 1);
        kFR = get(p?.kerbFR, i, -1, -1, 1);
        kRL = get(p?.kerbRL, i, -1, -1, 1);
        kRR = get(p?.kerbRR, i, -1, -1, 1);
        hzFL = get(p?.ribHzFL, i, -1, -1, 1500);
        hzFR = get(p?.ribHzFR, i, -1, -1, 1500);
        hzRL = get(p?.ribHzRL, i, -1, -1, 1500);
        hzRR = get(p?.ribHzRR, i, -1, -1, 1500);
        // A new contact can start between any two ribs. Preserve the old
        // wheelbase phase when a replay has no absolute station table.
        // 2..3 repeats the last 0..1 phase after a seek to the same point.
        const fl = get(p?.ribStartFL, i, -1, -1, 3), fr = get(p?.ribStartFR, i, -1, -1, 3);
        const rl = get(p?.ribStartRL, i, -1, -1, 3), rr = get(p?.ribStartRR, i, -1, -1, 3);
        if (fl >= 0 && fl !== this.ribStartFL) this.kerbDistLF = fl % 2;
        if (fr >= 0 && fr !== this.ribStartFR) this.kerbDistRF = fr % 2;
        if (rl >= 0 && rl !== this.ribStartRL) this.kerbDistLR = rl % 2;
        if (rr >= 0 && rr !== this.ribStartRR) this.kerbDistRR = rr % 2;
        this.ribStartFL = fl; this.ribStartFR = fr;
        this.ribStartRL = rl; this.ribStartRR = rr;
        exactL = kFL >= 0 || kRL >= 0;
        exactR = kFR >= 0 || kRR >= 0;
        if (exactL) {
          if (lFL <= .03) kFL = 0;
          if (lRL <= .03) kRL = 0;
          kerbLIn = Math.max(0, kFL, kRL);
        }
        if (exactR) {
          if (lFR <= .03) kFR = 0;
          if (lRR <= .03) kRR = 0;
          kerbRIn = Math.max(0, kFR, kRR);
        }
        bumpLIn = get(p?.bumpL, i, 0, 0, 1);
        bumpRIn = get(p?.bumpR, i, 0, 0, 1);
        offIn = get(p?.offTrack, i, 0, 0, 1);
        soilL = get(p?.soilL, i, 1, 0, 1);
        soilR = get(p?.soilR, i, 1, 0, 1);
        sprayL = get(p?.sprayL, i, 1, 0, 1);
        sprayR = get(p?.sprayR, i, 1, 0, 1);
        wetIn = get(p?.wetness, i, 0, 0, 1);
        cockIn = get(p?.cockpit, i, 0, 0, 1);
        recording = get(p?.recordedRoad, i, 0, 0, 1);
        camWIn = get(p?.camWind, i, 1, 0, 2);
        yawIn = get(p?.yaw, i, 0, -1, 1);
        dop = get(p?.doppler, i, 1, 0.5, 1.8);
        dcFL = get(p?.dCompFL, i, 0, -6, 6);
        dcFR = get(p?.dCompFR, i, 0, -6, 6);
        dcRL = get(p?.dCompRL, i, 0, -6, 6);
        dcRR = get(p?.dCompRR, i, 0, -6, 6);
        // Match Runoff's pickup gate, including older clips with only
        // a chassis-level estimate. Existing impacts ring down below.
        mblIn = speed > 26.5 && wetIn < .35 ? get(p?.marble, i, 0, 0, 1) : 0;
        marblePan = get(p?.marblePan, i, 0, -1, 1);
        brkIn = get(p?.brake, i, 0, 0, 1);
        braking = fade(brkIn, .30, .85);
        draftIn = get(p?.draft, i, 0, 0, 1);
        draftPanIn = get(p?.draftPan, i, 0, -1, 1);
        drsIn = get(p?.drs, i, 0, 0, 1);
        this.fl.dirt = get(p?.dirtFL, i, 0, 0, 1);
        this.fr.dirt = get(p?.dirtFR, i, 0, 0, 1);
        this.rl.dirt = get(p?.dirtRL, i, 0, 0, 1);
        this.rr.dirt = get(p?.dirtRR, i, 0, 0, 1);
        this.fl.contact(get(p?.flatFL, i, -1, -1, 1), get(p?.strikeFL, i, 0, 0, 65535));
        this.fr.contact(get(p?.flatFR, i, -1, -1, 1), get(p?.strikeFR, i, 0, 0, 65535));
        this.rl.contact(get(p?.flatRL, i, -1, -1, 1), get(p?.strikeRL, i, 0, 0, 65535));
        this.rr.contact(get(p?.flatRR, i, -1, -1, 1), get(p?.strikeRR, i, 0, 0, 65535));
        // What each wheel stands on: 0 road, 1 grass, 2 gravel. Not given: the car as a whole, on grass and stones.
        sfFL = get(p?.surfFL, i, -1, -1, 2); sfFR = get(p?.surfFR, i, -1, -1, 2);
        sfRL = get(p?.surfRL, i, -1, -1, 2); sfRR = get(p?.surfRR, i, -1, -1, 2);
      }

      // Rising DRS edge triggers smooth 180 ms laminar rear-wing aero pressure-release sweep
      if (drsIn > 0.5 && this.prevDrsIn <= 0.5 && speed > 22) {
        this.drsBurstEnv = 1.0;
      }
      this.prevDrsIn = drsIn;

      // Smooth control parameters
      this.spS += (speed - this.spS) * this.cSpeed;
      this.wetS += (wetIn - this.wetS) * this.cWet;
      const known = sfFL >= 0;
      this.offFL += ((known ? (sfFL < 1 ? sfFL : 1) : offIn) - this.offFL) * this.cOff;
      this.offFR += ((known ? (sfFR < 1 ? sfFR : 1) : offIn) - this.offFR) * this.cOff;
      this.offRL += ((known ? (sfRL < 1 ? sfRL : 1) : offIn) - this.offRL) * this.cOff;
      this.offRR += ((known ? (sfRR < 1 ? sfRR : 1) : offIn) - this.offRR) * this.cOff;
      this.stonesL += ((known ? 0.5 * (Math.max(0, sfFL - 1) + Math.max(0, sfRL - 1)) : 0.6 * offIn) - this.stonesL) * this.cOff;
      this.stonesR += ((known ? 0.5 * (Math.max(0, sfFR - 1) + Math.max(0, sfRR - 1)) : 0.6 * offIn) - this.stonesR) * this.cOff;
      this.kerbLS += (kerbLIn - this.kerbLS) * this.cKerb;
      this.kerbRS += (kerbRIn - this.kerbRS) * this.cKerb;
      this.cockS += (cockIn - this.cockS) * this.cSlow;
      this.recordedRoad += (recording - this.recordedRoad) * this.cSlow;
      this.windCamS += (camWIn - this.windCamS) * this.cSlow;
      this.yawS += (yawIn - this.yawS) * this.cSlow;
      this.marbleS += (mblIn - this.marbleS) * this.cSlow;
      this.draftS += (draftIn - this.draftS) * this.cSlow;
      this.draftPanS += (draftPanIn - this.draftPanS) * this.cSlow;
      this.drsS += (drsIn - this.drsS) * this.cSlow;

      const sp = this.spS;
      const wet = this.wetS;
      const offL = 0.5 * (this.offFL + this.offRL), offR = 0.5 * (this.offFR + this.offRR);
      const off = 0.5 * (offL + offR);
      const kerbL = this.kerbLS;
      const kerbR = this.kerbRS;
      const cock = this.cockS;
      const camW = this.windCamS;
      const yaw = this.yawS;
      const mbl = this.marbleS;
      const draft = this.draftS;
      const draftPan = this.draftPanS;
      const drs = this.drsS;

      // Exact 0.0 idle fast-path when completely stationary, dry, and all impulses decayed
      const hasDComp = Math.abs(dcFL) > 0.02 || Math.abs(dcFR) > 0.02 || Math.abs(dcRL) > 0.02 || Math.abs(dcRR) > 0.02;
      const idleRest = speed < 0.01 && this.spS < 1e-4 && wetIn < 0.01 && this.wetS < 1e-4 &&
        !hasDComp && bumpLIn < 0.01 && bumpRIn < 0.01 &&
        this.frontSeamEnv < 1e-6 && this.rearSeamEnv < 1e-6 &&
        this.suspEnvL < 1e-6 && this.suspEnvR < 1e-6 &&
        this.kerbImpLF < 1e-6 && this.kerbImpLR < 1e-6 &&
        this.kerbImpRF < 1e-6 && this.kerbImpRR < 1e-6 &&
        this.kerbRebLF < 1e-6 && this.kerbRebLR < 1e-6 &&
        this.kerbRebRF < 1e-6 && this.kerbRebRR < 1e-6 &&
        this.kerbSnapLF < 1e-6 && this.kerbSnapLR < 1e-6 &&
        this.kerbSnapRF < 1e-6 && this.kerbSnapRR < 1e-6 &&
        this.drsBurstEnv < 1e-6 &&
        this.rainEnvL < 1e-6 && this.rainEnvR < 1e-6 &&
        this.marbleEnvL < 1e-6 && this.marbleEnvR < 1e-6 &&
        this.stoneEnvL < 1e-6 && this.stoneEnvR < 1e-6 &&
        Math.abs(this.dcRLy) < 1e-7 && Math.abs(this.dcRRy) < 1e-7 &&
        Math.abs(this.dcTLy) < 1e-7 && Math.abs(this.dcTRy) < 1e-7;
      if (idleRest) {
        this.fl.resetFlatSpot(); this.fr.resetFlatSpot();
        this.rl.resetFlatSpot(); this.rr.resetFlatSpot();
        tOutL[i] = 0; if (!monoT) tOutR[i] = 0;
        rOutL[i] = 0; if (!monoR) rOutR[i] = 0;
        if ((++this.sampleCount & 127) === 0) this.flush();
        continue;
      }

      // =====================================================================
      // OUTPUT 0: 4-CORNER RACING SLICK TIRES (Stereo L/R separation > 12 dB)
      // =====================================================================
      const yFL = this.fl.step(speed, sFL, lFL, lkFL, pFL, tFL, wet, this.offFL, dop, bFL, braking);
      const yFR = this.fr.step(speed, sFR, lFR, lkFR, pFR, tFR, wet, this.offFR, dop, bFR, braking);
      const yRL = this.rl.step(speed, sRL, lRL, lkRL, pRL, tRL, wet, this.offRL, dop, bRL, 0, rearPair);
      const yRR = this.rr.step(speed, sRR, lRR, lkRR, pRR, tRR, wet, this.offRR, dop, bRR, 0, rearPair);
      this.fl.hit = this.fr.hit = this.rl.hit = this.rr.hit = false;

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
        tL = tanh(dTL * 0.94) * 0.92;
        tR = tanh(dTR * 0.94) * 0.92;
      } else {
        this.dcTLx = 0; this.dcTLy = 0;
        this.dcTRx = 0; this.dcTRy = 0;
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
        this.asphMacroL.tune((68 + 64 * spNorm) * dop, 0.85);
        this.asphMacroR.tune((73 + 66 * spNorm) * dop, 0.85);
        this.asphCavityL.tune((198 + 20 * spNorm + 8 * loadAvg) * dop, 1.75);
        this.asphCavityR.tune((208 + 20 * spNorm + 8 * loadAvg) * dop, 1.75);
        this.asphGrainL.tune((310 + 440 * spNorm) * dop, 1.05);
        this.asphGrainR.tune((335 + 460 * spNorm) * dop, 1.05);
        this.asphFineL.tune((880 + 740 * spNorm) * dop, 0.90);
        this.asphFineR.tune((930 + 770 * spNorm) * dop, 0.90);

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
        if (drs > 0.005 || this.drsBurstEnv > 1e-4) {
          const drsSweep = 340 * this.drsBurstEnv;
          this.windDrsL.tune(clamp(520 + 460 * spNorm + drsSweep, 480, 1480), 0.86);
          this.windDrsR.tune(clamp(565 + 490 * spNorm + drsSweep, 520, 1560), 0.86);
        }

        // Dynamic two-axle sawtooth kerb resonances track vehicle speed & individual corner loads
        const lFLn = clamp(lFL, 0.2, 1.5), lFRn = clamp(lFR, 0.2, 1.5);
        const lRLn = clamp(lRL, 0.2, 1.5), lRRn = clamp(lRR, 0.2, 1.5);
        this.kerbFrontDrumL.tune(clamp((92 + 20 * spNorm + 8 * lFLn) * dop, 78, 148), 1.35);
        this.kerbFrontDrumR.tune(clamp((97 + 20 * spNorm + 8 * lFRn) * dop, 82, 155), 1.35);
        this.kerbFrontTubL.tune(clamp((296 + 52 * spNorm + 22 * lFLn) * dop, 248, 455), 1.55);
        this.kerbFrontTubR.tune(clamp((312 + 52 * spNorm + 22 * lFRn) * dop, 260, 475), 1.55);
        this.kerbRearDrumL.tune(clamp((64 + 14 * spNorm + 6 * lRLn) * dop, 54, 108), 1.30);
        this.kerbRearDrumR.tune(clamp((68 + 14 * spNorm + 6 * lRRn) * dop, 58, 114), 1.30);
        this.kerbRearTubL.tune(clamp((202 + 38 * spNorm + 16 * lRLn) * dop, 170, 325), 1.50);
        this.kerbRearTubR.tune(clamp((214 + 38 * spNorm + 16 * lRRn) * dop, 180, 342), 1.50);
        this.kerbRibL.tune(clamp((520 + 280 * spNorm) * dop, 460, 920), 1.50);
        this.kerbRibR.tune(clamp((555 + 290 * spNorm) * dop, 490, 920), 1.50);
        this.kerbEdgeL.tune(clamp((1180 + 420 * spNorm) * dop, 1020, 1820), 1.45);
        this.kerbEdgeR.tune(clamp((1260 + 440 * spNorm) * dop, 1080, 1920), 1.45);

        this.wetPace = Math.pow(clamp(sp / 44, 0.08, 1.35), 1.35);
        this.asphPace = Math.pow(clamp(sp / 48, 0.05, 1.45), 1.15);
        this.aeroPace = Math.pow(fade(sp, 6, 72), 1.85);
        this.asphLoadL = Math.sqrt(clamp(0.5 * (lFL + lRL), 0.12, 1.4));
        this.asphLoadR = Math.sqrt(clamp(0.5 * (lFR + lRR), 0.12, 1.4));

        // Wet water-sheet spray & hydroplane bow-wave sweep naturally with wheel-arch velocity
        this.sprayBodyL.tune(clamp(300 + 440 * spNorm, 260, 880), 0.85);
        this.sprayBodyR.tune(clamp(330 + 470 * spNorm, 280, 940), 0.85);
        this.spraySheetL.tune(clamp(1650 + 1650 * spNorm, 1400, 3800), 0.82);
        this.spraySheetR.tune(clamp(1780 + 1750 * spNorm, 1500, 4000), 0.82);
        this.hydroBowL.tune(clamp(340 + 480 * spNorm, 340, 880), 0.95);
        this.hydroBowR.tune(clamp(365 + 505 * spNorm, 340, 880), 0.95);
        this.hydroSprayL.tune(clamp(2200 + 1750 * spNorm, 2200, 4200), 0.88);
        this.hydroSprayR.tune(clamp(2340 + 1820 * spNorm, 2200, 4200), 0.88);

        // Open the road filter only on the side with fresh rubber.
        // Brightening a louder gravel bed across the car can put the
        // strongest change in timbre on the opposite side of a split.
        const detail = Math.max(wet * .52, this.stonesL, this.stonesR, off * .25, Math.max(kerbL, kerbR) * .34);
        const rubber = mbl * 1.67 * fade(sp, 18, 22);
        const dryCut = 5600 * Math.pow(1280 / 5600, cock);
        const depth = 3.2 * cock + .55 * (1 - cock);
        const hiL = Math.max(detail, rubber * (1 - Math.max(0, marblePan)));
        const hiR = Math.max(detail, rubber * (1 + Math.min(0, marblePan)));
        this.roadOutL.tune(clamp(dryCut * (1 + depth * hiL), 1180, 11500), .707);
        this.roadOutR.tune(clamp(dryCut * (1 + depth * hiR), 1180, 11500), .707);
        const tireCut = 4800 * Math.pow(4150 / 4800, cock);
        this.tireOutL.tune(tireCut, 0.707);
        this.tireOutR.tune(tireCut, 0.707);
      }

      let roadL = 0;
      let roadR = 0;
      let offOutL = 0;
      let offOutR = 0;

      // ---------------------------------------------------------------------
      // 1. DRY ASPHALT ROLLING AGGREGATE & SUBTLE CARCASS CAVITY WARMTH
      // ---------------------------------------------------------------------
      if (moving > 0.001) {
        const loadL = this.asphLoadL, loadR = this.asphLoadR;
        const speedPow = this.asphPace * moving;

        // Spatial multi-scale tarmac undulation + coarse aggregate pebble micro-texture (zero sterile static!)
        this.asphDistM += sp * this.invRate;
        const patchWaveL = 0.80 + 0.14 * sin(this.asphDistM * 1.90) + 0.08 * sin(this.asphDistM * 5.30 + 0.6) + 0.14 * ouAsL;
        const patchWaveR = 0.80 + 0.14 * sin(this.asphDistM * 1.90 + 1.1) + 0.08 * sin(this.asphDistM * 5.30 + 2.0) + 0.14 * ouAsR;

        const aggRate = clamp(65 + sp * 4.8, 35, 380);
        this.asphMicroPhL += aggRate * this.invRate;
        this.asphMicroPhR += aggRate * this.invRate;
        if (this.asphMicroPhL >= 1) {
          this.asphMicroPhL -= 0.45 + 1.10 * this.rngL.rand01();
          this.asphMicroEnvL = Math.max(this.asphMicroEnvL, 0.42 + 0.58 * this.rngL.rand01());
        }
        if (this.asphMicroPhR >= 1) {
          this.asphMicroPhR -= 0.45 + 1.10 * this.rngR.rand01();
          this.asphMicroEnvR = Math.max(this.asphMicroEnvR, 0.42 + 0.58 * this.rngR.rand01());
        }
        this.asphMicroEnvL *= this.asphMicroDec;
        this.asphMicroEnvR *= this.asphMicroDec;
        const aggModL = 0.56 + 0.44 * this.asphMicroEnvL;
        const aggModR = 0.56 + 0.44 * this.asphMicroEnvR;

        // Macro-aggregate rolling rumble (warm, tactile coarse race tarmac — ZERO vacuum-cleaner drone!)
        const macroL = this.asphMacroL.stepUnitBP(pL * 0.85 + pC * 0.15) * patchWaveL * (0.86 + 0.14 * this.asphMicroEnvL);
        const macroR = this.asphMacroR.stepUnitBP(pR * 0.85 + pC * 0.15) * patchWaveR * (0.86 + 0.14 * this.asphMicroEnvR);

        // Warm pneumatic radial slick cavity & sidewall thrum (gives authentic carcass weight without pipe hum!)
        const cavL = this.asphCavityL.stepUnitBP(pL * 0.75 + pC * 0.25) * (0.84 + 0.16 * ouAsL);
        const cavR = this.asphCavityR.stepUnitBP(pR * 0.75 + pC * 0.25) * (0.84 + 0.16 * ouAsR);

        // Coarse tarmac contact-patch grain (tactile stone-aggregate texture, NOT static hiss!)
        const grL = this.asphGrainL.stepUnitBP((pL * 0.62 + wL * 0.38) * patchWaveL * aggModL);
        const grR = this.asphGrainR.stepUnitBP((pR * 0.62 + wR * 0.38) * patchWaveR * aggModR);
        // Fine aggregate texture (crisp in open-air chase, cleanly damped inside carbon cockpit)
        const fnL = this.asphFineL.stepUnitBP((wL * 0.62 + pL * 0.38) * aggModL) * (1 - 0.78 * cock) * (1 - 0.45 * wet);
        const fnR = this.asphFineR.stepUnitBP((wR * 0.62 + pR * 0.38) * aggModR) * (1 - 0.78 * cock) * (1 - 0.45 * wet);

        // Deep hydroplaning contact-patch float attenuates dry asphalt macro/grain up to -4.5 dB
        const maxSlipRoad = Math.max(sFL, sFR, sRL, sRR);
        const hydroFloat = (wet > 0.5 && sp > 32 && maxSlipRoad > 0.85)
          ? fade(wet, 0.50, 0.92) * fade(sp, 32, 54) * fade(maxSlipRoad, 0.85, 1.35)
          : 0;
        const dryContactMul = 1 - 0.404 * hydroFloat;

        // Heavy braking transfers load & intensifies road rumble; carbon monocoque conducts rich low-end aggregate!
        const brkLoad = 1 + 0.14 * brkIn;
        // Only crossfade the steady floor wash. Kerbs, gravel, water and
        // wheel-specific warnings retain the same level on both paths.
        const pavement = Math.min(1, this.asphPace) * this.recordedRoad;
        const cockWarm = 1 + (1.08 - .12*this.recordedRoad - 1.21*pavement) * cock;
        const aL = (macroL * 0.78 * cockWarm * dryContactMul + cavL * 0.28 * (0.82 + 0.82 * cock) + grL * 0.48 * dryContactMul + fnL * 0.036) * loadL * brkLoad;
        const aR = (macroR * 0.78 * cockWarm * dryContactMul + cavR * 0.28 * (0.82 + 0.82 * cock) + grR * 0.48 * dryContactMul + fnR * 0.036) * loadR * brkLoad;

        const dryScale = speedPow * (1 - .48 * cock * pavement);
        // Follow loaded contact, retaining the uneven pulse of aggregate
        // as fine soil replaces the clear hiss on a bare tyre.
        const dustL = .53 * this.fl.dirt * Math.min(1, lFL) + .47 * this.rl.dirt * Math.min(1, lRL);
        const dustR = .53 * this.fr.dirt * Math.min(1, lFR) + .47 * this.rr.dirt * Math.min(1, lRR);
        roadL += dustL * ((.40 + .63 * this.asphMicroEnvL) * macroL - .34 * grL) * dryScale * (1 - offL);
        roadR += dustR * ((.40 + .63 * this.asphMicroEnvR) * macroR - .34 * grR) * dryScale * (1 - offR);
        roadL += (aL * 0.80 * (1 - 0.78 * offL) + aR * 0.20 * (1 - 0.78 * offR)) * dryScale;
        roadR += (aR * 0.80 * (1 - 0.78 * offR) + aL * 0.20 * (1 - 0.78 * offL)) * dryScale;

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
        } else if (this.rearSeamQueue > 0) {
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
      // A measured rear contact already includes the car's travel to that
      // wheel. Keep only the fractional tooth phase in that case. Side-only
      // recordings need the full first delay. Vary strength, never the pitch.
      // ---------------------------------------------------------------------
      // Mapped wheel rates already include replay and microphone pitch.
      // Only fall back to chassis speed where projection is unavailable.
      const toothStep = (sp * dop / KERB_SPACING_M) * this.invRate;
      const frontL = exactL ? kFL : kerbL;
      const rearL = exactL ? kRL : kerbL;
      if (moving > .01 && (frontL > .02 || rearL > .02)) {
        if (exactL && this.kerbDistLR < 0) this.kerbDistLR -= Math.floor(this.kerbDistLR);
        this.kerbDistLF += hzFL >= 0 ? hzFL * this.invRate : toothStep;
        this.kerbDistLR += hzRL >= 0 ? hzRL * this.invRate : toothStep;
        if (this.kerbDistLF >= 1) {
          this.kerbDistLF -= 1;
          if (frontL > .02) {
            const amp = frontL * (.72 + .34 * spNorm) * ribForce(hzFL, lFL, dcFL, this.ribFL);
            this.kerbImpLF = Math.max(this.kerbImpLF, amp);
            this.kerbSnapLF = Math.max(this.kerbSnapLF, amp * 1.05);
          }
        }
        if (this.kerbDistLR >= 1) {
          this.kerbDistLR -= 1;
          if (rearL > .02) {
            const amp = rearL * (.64 + .32 * spNorm) * ribForce(hzRL, lRL, dcRL, this.ribRL);
            this.kerbImpLR = Math.max(this.kerbImpLR, amp);
            this.kerbSnapLR = Math.max(this.kerbSnapLR, amp * .92);
          }
        }
      } else if (kerbL < .005 && this.kerbImpLR < 1e-5) {
        this.kerbDistLR = this.kerbDistLF - this.kerbWbTeeth;
      }
      const frontR = exactR ? kFR : kerbR;
      const rearR = exactR ? kRR : kerbR;
      if (moving > .01 && (frontR > .02 || rearR > .02)) {
        if (exactR && this.kerbDistRR < 0) this.kerbDistRR -= Math.floor(this.kerbDistRR);
        this.kerbDistRF += hzFR >= 0 ? hzFR * this.invRate : toothStep;
        this.kerbDistRR += hzRR >= 0 ? hzRR * this.invRate : toothStep;
        if (this.kerbDistRF >= 1) {
          this.kerbDistRF -= 1;
          if (frontR > .02) {
            const amp = frontR * (.72 + .34 * spNorm) * ribForce(hzFR, lFR, dcFR, this.ribFR);
            this.kerbImpRF = Math.max(this.kerbImpRF, amp);
            this.kerbSnapRF = Math.max(this.kerbSnapRF, amp * 1.05);
          }
        }
        if (this.kerbDistRR >= 1) {
          this.kerbDistRR -= 1;
          if (rearR > .02) {
            const amp = rearR * (.64 + .32 * spNorm) * ribForce(hzRR, lRR, dcRR, this.ribRR);
            this.kerbImpRR = Math.max(this.kerbImpRR, amp);
            this.kerbSnapRR = Math.max(this.kerbSnapRR, amp * .92);
          }
        }
      } else if (kerbR < .005 && this.kerbImpRR < 1e-5) {
        this.kerbDistRR = this.kerbDistRF - this.kerbWbTeeth;
      }

      if (this.kerbImpLF > 1e-5 || this.kerbImpLR > 1e-5 || this.kerbImpRF > 1e-5 || this.kerbImpRR > 1e-5 ||
          this.kerbRebLF > 1e-5 || this.kerbRebLR > 1e-5 || this.kerbRebRF > 1e-5 || this.kerbRebRR > 1e-5 ||
          this.kerbSnapLF > 1e-5 || this.kerbSnapLR > 1e-5 || this.kerbSnapRF > 1e-5 || this.kerbSnapRR > 1e-5) {
        // Unipolar physical upward wheel impulse + fast negative suspension rebound (> 2.5x L/R isolation)
        this.kerbRebLF += (this.kerbImpLF - this.kerbRebLF) * this.cKerbReb;
        this.kerbRebLR += (this.kerbImpLR - this.kerbRebLR) * this.cKerbReb;
        this.kerbRebRF += (this.kerbImpRF - this.kerbRebRF) * this.cKerbReb;
        this.kerbRebRR += (this.kerbImpRR - this.kerbRebRR) * this.cKerbReb;
        const pulseLF = this.kerbImpLF - 0.42 * this.kerbRebLF;
        const pulseLR = this.kerbImpLR - 0.42 * this.kerbRebLR;
        const pulseRF = this.kerbImpRF - 0.42 * this.kerbRebRF;
        const pulseRR = this.kerbImpRR - 0.42 * this.kerbRebRR;

        const kLoadLF = 0.72 + 0.38 * Math.sqrt(clamp(lFL, 0.15, 1.5));
        const kLoadLR = 0.72 + 0.38 * Math.sqrt(clamp(lRL, 0.15, 1.5));
        const kLoadRF = 0.72 + 0.38 * Math.sqrt(clamp(lFR, 0.15, 1.5));
        const kLoadRR = 0.72 + 0.38 * Math.sqrt(clamp(lRR, 0.15, 1.5));
        const kExcLF = (pulseLF * 0.74 + this.kerbSnapLF * 0.56) * kerbDrive(dcFL, pL, hzFL);
        const kExcLR = (pulseLR * 0.74 + this.kerbSnapLR * 0.52) * kerbDrive(dcRL, pL, hzRL);
        const kExcRF = (pulseRF * 0.74 + this.kerbSnapRF * 0.56) * kerbDrive(dcFR, pR, hzFR);
        const kExcRR = (pulseRR * 0.74 + this.kerbSnapRR * 0.52) * kerbDrive(dcRR, pR, hzRR);
        const kSigLF = (this.kerbFrontDrumL.stepUnitBP(kExcLF) * 1.06
          + this.kerbFrontTubL.stepUnitBP(kExcLF) * (1.18 + 0.30 * cock)) * kLoadLF;
        const kSigLR = (this.kerbRearDrumL.stepUnitBP(kExcLR) * 1.18
          + this.kerbRearTubL.stepUnitBP(kExcLR) * (1.22 + 0.34 * cock)) * kLoadLR;
        const kSigRF = (this.kerbFrontDrumR.stepUnitBP(kExcRF) * 1.06
          + this.kerbFrontTubR.stepUnitBP(kExcRF) * (1.18 + 0.30 * cock)) * kLoadRF;
        const kSigRR = (this.kerbRearDrumR.stepUnitBP(kExcRR) * 1.18
          + this.kerbRearTubR.stepUnitBP(kExcRR) * (1.22 + 0.34 * cock)) * kLoadRR;
        // A tyre skimming the crest makes a softer slap. Weight each
        // axle before mixing so a loaded rear cannot harden the front.
        const kSnapMaxL = Math.max(this.kerbSnapLF * (.52 + .42 * lFL), this.kerbSnapLR * (.52 + .42 * lRL) * .85);
        const kSnapMaxR = Math.max(this.kerbSnapRF * (.52 + .42 * lFR), this.kerbSnapRR * (.52 + .42 * lRR) * .85);
        // Keep the edge clear under tyre spray. Leave room for grit when
        // crossing the verge, then taper the knock as the ribs run together.
        const edge = 1.05 + .30 * wet * (1 - off);
        const knock = (.62 - .38 * Math.min(1, spNorm * 1.85)) * (1 - .8 * off);
        // Projected teeth already carry a distinct mechanical beat.
        // Keep the broadband tread noise over the quieter repeated tap.
        const knockL = hzFL >= 0 || hzRL >= 0 ? .46 * knock : knock;
        const knockR = hzFR >= 0 || hzRR >= 0 ? .46 * knock : knock;
        const kRibL = this.kerbRibL.stepUnitBP((wL * 0.56 + pL * 0.44) * (0.44 * Math.max(this.kerbImpLF, this.kerbImpLR) + 0.92 * kSnapMaxL)) * 1.45
          + this.kerbEdgeL.stepUnitBP((wL + knockL) * kSnapMaxL) * edge;
        const kRibR = this.kerbRibR.stepUnitBP((wR * 0.56 + pR * 0.44) * (0.44 * Math.max(this.kerbImpRF, this.kerbImpRR) + 0.92 * kSnapMaxR)) * 1.45
          + this.kerbEdgeR.stepUnitBP((wR + knockR) * kSnapMaxR) * edge;
        const kBodyL = (kSigLF + kSigLR) * 1.3; // a kerb is felt in the whole car, and heard over full throttle
        const kBodyR = (kSigRF + kSigRR) * 1.3;
        const kSlapL = kRibL * 1.3;
        const kSlapR = kRibR * 1.3;
        roadL += kBodyL * 0.84 + kBodyR * 0.16 + kSlapL * 0.94 + kSlapR * 0.06;
        roadR += kBodyR * 0.84 + kBodyL * 0.16 + kSlapR * 0.94 + kSlapL * 0.06;
        this.kerbImpLF *= this.kerbImpDecF;
        this.kerbImpLR *= this.kerbImpDecR;
        this.kerbImpRF *= this.kerbImpDecF;
        this.kerbImpRR *= this.kerbImpDecR;
        this.kerbSnapLF *= this.kerbSnapDec;
        this.kerbSnapLR *= this.kerbSnapDec;
        this.kerbSnapRF *= this.kerbSnapDec;
        this.kerbSnapRR *= this.kerbSnapDec;
      }

      // ---------------------------------------------------------------------
      // 4. Off-line rubber hitting the floor on the side that picked it up
      // ---------------------------------------------------------------------
      let kickL = 0, kickR = 0;
      const marbleActive = mbl > 0.12 && mblIn > 0 && sp > 18;
      if (marbleActive) {
        if (this.marbleQuiet > .35) {
          // Offset the two sides by part of a revolution without
          // favouring the inside of a particular bend.
          const firstLeft = this.rubberL.rand01() < .5;
          this.marblePhL = (firstLeft ? .87 : .78) + .07 * this.rubberL.rand01();
          this.marblePhR = (firstLeft ? .78 : .87) + .07 * this.rubberR.rand01();
        }
        this.marbleQuiet = 0;
        // The mixer's pan identifies which side picked up rubber. Only
        // silence a side when both patches are off, even on a diagonal.
        const left = marblePan < 1 && (known ? sfFL < .35 || sfRL < .35 : offIn < .35);
        const right = marblePan > -1 && (known ? sfFR < .35 || sfRR < .35 : offIn < .35);
        const mBurstRate = clamp((mbl - .07) * (5.6 + (sp - 16) * .26), 0, 10);
        if (left) this.marblePhL += mBurstRate * this.invRate * (1 - Math.max(0, marblePan));
        else this.marbleBurstLeftL = this.marbleSubTimerL = 0;
        if (right) this.marblePhR += mBurstRate * this.invRate * (1 + Math.min(0, marblePan));
        else this.marbleBurstLeftR = this.marbleSubTimerR = 0;
        if (this.marblePhL >= 1) {
          this.marblePhL -= 0.42 + 1.16 * this.rubberL.rand01();
          const sz = this.rubberL.rand01();
          this.marbleEnvL = Math.max(this.marbleEnvL, 0.46 + 0.54 * sz * sz);
          this.marbleDecL = Math.exp(-this.invRate / (.00155 + .0022 * sz));
          this.floorL.tune(487 - 177 * sz, 2.5 + 2.1 * sz);
          kickL = (2.3 + 7.6 * sz * sz) * srNorm;
          this.marbleHiL.tune(3250 + 2700 * this.rubberL.rand01(), .68 + .95 * this.rubberL.rand01());
          this.marbleMidL.tune(1010 + 1270 * this.rubberL.rand01(), 1.1 + 1.1 * this.rubberL.rand01());
          this.marbleBurstLeftL = (this.rubberL.rand01() * 3) | 0;
          this.marbleSubTimerL = .014 + .031 * this.rubberL.rand01();
        }
        if (this.marbleBurstLeftL > 0) {
          this.marbleSubTimerL -= this.invRate;
          if (this.marbleSubTimerL <= 0) {
            this.marbleBurstLeftL--;
            const sz = this.rubberL.rand01();
            this.marbleDecL = Math.exp(-this.invRate / (.0013 + .0015 * sz));
            this.marbleEnvL = Math.max(this.marbleEnvL, .21 + .42 * sz * sz);
            this.marbleHiL.tune(2450 + 3100 * this.rubberL.rand01(), 1.45 + 0.95 * this.rubberL.rand01());
            this.marbleMidL.tune(820 + 980 * this.rubberL.rand01(), 1.2 + .7 * this.rubberL.rand01());
            this.marbleSubTimerL = this.marbleBurstLeftL > 0 ? (0.009 + 0.015 * this.rubberL.rand01()) : 0;
          }
        }
        if (this.marblePhR >= 1) {
          this.marblePhR -= 0.42 + 1.16 * this.rubberR.rand01();
          const sz = this.rubberR.rand01();
          this.marbleEnvR = Math.max(this.marbleEnvR, 0.46 + 0.54 * sz * sz);
          this.marbleDecR = Math.exp(-this.invRate / (.00155 + .0022 * sz));
          this.floorR.tune(487 - 177 * sz, 2.5 + 2.1 * sz);
          kickR = (2.3 + 7.6 * sz * sz) * srNorm;
          this.marbleHiR.tune(3250 + 2700 * this.rubberR.rand01(), .68 + .95 * this.rubberR.rand01());
          this.marbleMidR.tune(1010 + 1270 * this.rubberR.rand01(), 1.1 + 1.1 * this.rubberR.rand01());
          this.marbleBurstLeftR = (this.rubberR.rand01() * 3) | 0;
          this.marbleSubTimerR = .014 + .031 * this.rubberR.rand01();
        }
        if (this.marbleBurstLeftR > 0) {
          this.marbleSubTimerR -= this.invRate;
          if (this.marbleSubTimerR <= 0) {
            this.marbleBurstLeftR--;
            const sz = this.rubberR.rand01();
            this.marbleDecR = Math.exp(-this.invRate / (.0013 + .0015 * sz));
            this.marbleEnvR = Math.max(this.marbleEnvR, .21 + .42 * sz * sz);
            this.marbleHiR.tune(2450 + 3100 * this.rubberR.rand01(), 1.45 + 0.95 * this.rubberR.rand01());
            this.marbleMidR.tune(820 + 980 * this.rubberR.rand01(), 1.2 + .7 * this.rubberR.rand01());
            this.marbleSubTimerR = this.marbleBurstLeftR > 0 ? (0.009 + 0.015 * this.rubberR.rand01()) : 0;
          }
        }
      } else {
        this.marbleQuiet += this.invRate;
        this.marbleBurstLeftL = 0;
        this.marbleBurstLeftR = 0;
        this.marbleSubTimerL = 0;
        this.marbleSubTimerR = 0;
      }
      if (this.marbleEnvL > 1e-5 || this.marbleEnvR > 1e-5) {
        const mGain = (1.02 + 2.82 * cock) * (.38 + .62 * mbl);
        const mpL = (this.marbleHiL.stepUnitBP(wL * this.marbleEnvL + .21 * kickL) * 1.59
          + this.marbleMidL.stepUnitBP((pL * .35 + wL * .65) * this.marbleEnvL + .34 * kickL) * 1.89
          + this.floorL.stepBP(kickL) * (.58 + .42 * cock)) * mGain * (1 - Math.max(0, marblePan));
        const mpR = (this.marbleHiR.stepUnitBP(wR * this.marbleEnvR + .21 * kickR) * 1.59
          + this.marbleMidR.stepUnitBP((pR * .35 + wR * .65) * this.marbleEnvR + .34 * kickR) * 1.89
          + this.floorR.stepBP(kickR) * (.58 + .42 * cock)) * mGain * (1 + Math.min(0, marblePan));
        roadL += mpL * .94 + mpR * .06;
        roadR += mpR * .94 + mpL * .06;
        this.marbleEnvL *= this.marbleDecL;
        this.marbleEnvR *= this.marbleDecR;
      }

      // ---------------------------------------------------------------------
      // 5. GRASS (dull thumps and brushing, 80-600 Hz) AND GRAVEL (dense stone clicks, 1-6 kHz), EACH SIDE BY ITSELF
      // ---------------------------------------------------------------------
      if ((offL > 0.01 || offR > 0.01) && moving > 0.01) {
        const pace = moving * clamp(0.30 + sp / 42, 0.30, 1.30);
        const lumpRate = clamp(3 + sp * 0.62, 3, 38) * this.invRate;
        const gRate = clamp(60 + sp * 6.4, 60, 420) * this.invRate;
        const sRate = clamp(14 + sp * 2.6, 14, 190) * this.invRate;
        if (offL > 0.01) {
          const lump = 0.72 + 0.28 * tanh(ouTL * 1.2), stones = Math.min(1, this.stonesL / offL);
          const grass = 1 - stones;
          this.turfPhL += lumpRate * lump;
          if (this.turfPhL >= 1) { this.turfPhL -= 0.35 + 1.30 * this.rngL.rand01(); this.turfEnvL = Math.max(this.turfEnvL, 0.35 + 0.65 * this.rngL.rand01()); }
          this.gravelGrainPhL += gRate * lump * stones;
          if (this.gravelGrainPhL >= 1) { this.gravelGrainPhL -= 0.45 + 1.10 * this.rngL.rand01(); this.gravelGrainEnvL = Math.max(this.gravelGrainEnvL, 0.40 + 0.60 * this.rngL.rand01()); }
          this.stonePhL += sRate * lump * stones;
          if (this.stonePhL >= 1) {
            this.stonePhL -= 0.40 + 1.20 * this.rngL.rand01();
            const size = this.rngL.rand01();
            this.stoneEnvL = Math.max(this.stoneEnvL, 0.35 + 0.65 * size * size);
            this.stoneTickL.tune(2200 + 3300 * this.rngL.rand01(), 1.1);
          }
          const soil = this.turfSubL.stepUnitBP(this.turfEnvL * (0.30 + 0.55 * pL) + pL * 0.40 * lump) * (2.60 * grass + 0.60 * stones)
            + this.turfMidL.stepUnitBP((pL * 0.84 + wL * 0.16) * (0.30 + 0.70 * this.turfEnvL)) * (3.00 * grass + 0.12 * stones);
          const crunch = this.gravelCrunchL.stepUnitBP((wL * 0.72 + pL * 0.28) * (0.16 + 0.84 * this.gravelGrainEnvL)) * 1.05 * stones;
          offOutL = (soil + crunch) * Math.pow(offL, 0.7) * pace;
        }
        if (offR > 0.01) {
          const lump = 0.72 + 0.28 * tanh(ouTR * 1.2), stones = Math.min(1, this.stonesR / offR);
          const grass = 1 - stones;
          this.turfPhR += lumpRate * lump;
          if (this.turfPhR >= 1) { this.turfPhR -= 0.35 + 1.30 * this.rngR.rand01(); this.turfEnvR = Math.max(this.turfEnvR, 0.35 + 0.65 * this.rngR.rand01()); }
          this.gravelGrainPhR += gRate * lump * stones;
          if (this.gravelGrainPhR >= 1) { this.gravelGrainPhR -= 0.45 + 1.10 * this.rngR.rand01(); this.gravelGrainEnvR = Math.max(this.gravelGrainEnvR, 0.40 + 0.60 * this.rngR.rand01()); }
          this.stonePhR += sRate * lump * stones;
          if (this.stonePhR >= 1) {
            this.stonePhR -= 0.40 + 1.20 * this.rngR.rand01();
            const size = this.rngR.rand01();
            this.stoneEnvR = Math.max(this.stoneEnvR, 0.35 + 0.65 * size * size);
            this.stoneTickR.tune(2200 + 3300 * this.rngR.rand01(), 1.1);
          }
          const soil = this.turfSubR.stepUnitBP(this.turfEnvR * (0.30 + 0.55 * pR) + pR * 0.40 * lump) * (2.60 * grass + 0.60 * stones)
            + this.turfMidR.stepUnitBP((pR * 0.84 + wR * 0.16) * (0.30 + 0.70 * this.turfEnvR)) * (3.00 * grass + 0.12 * stones);
          const crunch = this.gravelCrunchR.stepUnitBP((wR * 0.72 + pR * 0.28) * (0.16 + 0.84 * this.gravelGrainEnvR)) * 1.05 * stones;
          offOutR = (soil + crunch) * Math.pow(offR, 0.7) * pace;
        }
        // A ready field recording replaces part of this layer only. The
        // tyre signal above still uses the full off-road contact per wheel.
        roadL += offOutL * soilL * 0.92 + offOutR * soilR * 0.08;
        roadR += offOutR * soilR * 0.92 + offOutL * soilL * 0.08;
        this.turfEnvL *= this.turfDec; this.turfEnvR *= this.turfDec;
      }
      if (this.gravelGrainEnvL > 1e-5 || this.gravelGrainEnvR > 1e-5) {
        this.gravelGrainEnvL *= this.gravelGrainDec;
        this.gravelGrainEnvR *= this.gravelGrainDec;
      }
      if (this.stoneEnvL > 1e-5 || this.stoneEnvR > 1e-5) {
        // Stones against the floor and the wheel arches
        const stGain = 1.10 + 0.30 * cock;
        const stL = this.stoneTickL.stepUnitBP(wL * this.stoneEnvL) * stGain * soilL;
        const stR = this.stoneTickR.stepUnitBP(wR * this.stoneEnvR) * stGain * soilR;
        roadL += stL * 0.90 + stR * 0.10;
        roadR += stR * 0.90 + stL * 0.10;
        this.stoneEnvL *= this.stoneDec;
        this.stoneEnvR *= this.stoneDec;
      }

      // ---------------------------------------------------------------------
      // 6. WET TRACK WATER-SHEET HYDRO-SPRAY, HYDROPLANE BOW-WAVE & VISOR RAINDROPS
      // ---------------------------------------------------------------------
      if (wet > 0.015) {
        if (moving > 0.01) {
          const draftSprayBoost = 1 + 0.95 * draft;
          const draftSideL = 1 - 0.20 * draft * draftPan;
          const draftSideR = 1 + 0.20 * draft * draftPan;
          const wetSp = this.wetPace * moving * wet;
          const pudL = 0.78 + 0.16 * sin(this.asphDistM * 0.52) + 0.10 * sin(this.asphDistM * 1.27 + 0.9) + 0.14 * tanh(ouPL);
          const pudR = 0.78 + 0.16 * sin(this.asphDistM * 0.52 + 1.45) + 0.10 * sin(this.asphDistM * 1.27 + 2.3) + 0.14 * tanh(ouPR);
          // Water thrown against the floor, heard most from inside the car. What one knows of a wet race is the hiss of the sheet above it
          const under = 0.38 + 0.26 * cock;
          const spBodyL = (this.sprayBodyL.stepUnitBP((pL * 0.75 + wL * 0.25) * pudL) + this.floorWaterL.stepUnitBP(pL * pudL * pudL)) * under * draftSprayBoost;
          const spBodyR = (this.sprayBodyR.stepUnitBP((pR * 0.75 + wR * 0.25) * pudR) + this.floorWaterR.stepUnitBP(pR * pudR * pudR)) * under * draftSprayBoost;
          const spSheetL = this.spraySheetL.stepLP((wL * 0.8 + pL * 0.2) * pudL) * (0.30 - 0.13 * cock) * draftSprayBoost * draftSideL;
          const spSheetR = this.spraySheetR.stepLP((wR * 0.8 + pR * 0.2) * pudR) * (0.30 - 0.13 * cock) * draftSprayBoost * draftSideR;
          // Hydroplane bow-wave (340–880 Hz) + spray (2.2–4.2 kHz) coupled to wet * (sl*0.75 + lk*0.95) * pudSide
          const slipL = Math.max(sFL, sRL);
          const slipR = Math.max(sFR, sRR);
          const lockL = Math.max(lkFL, lkRL);
          const lockR = Math.max(lkFR, lkRR);
          const hExcL = wet * clamp(slipL * 0.75 + lockL * 0.95, 0, 1.6) * pudL;
          const hExcR = wet * clamp(slipR * 0.75 + lockR * 0.95, 0, 1.6) * pudR;
          let hydroL = 0, hydroR = 0;
          if (hExcL > 0.02 || hExcR > 0.02) {
            const hSp = fade(sp, 6, 36) * (0.62 + 0.38 * spNorm);
            hydroL = (this.hydroBowL.stepUnitBP((pL * 0.70 + wL * 0.30) * hExcL) * 0.50
              + this.hydroSprayL.stepUnitBP((wL * 0.74 + pL * 0.26) * hExcL) * (0.42 - 0.09 * cock)) * hSp;
            hydroR = (this.hydroBowR.stepUnitBP((pR * 0.70 + wR * 0.30) * hExcR) * 0.50
              + this.hydroSprayR.stepUnitBP((wR * 0.74 + pR * 0.26) * hExcR) * (0.42 - 0.09 * cock)) * hSp;
          }
          // Both sides of the floor conduct the low wash into the cockpit.
          // Keep the higher sheet, steering spray and individual slip separate.
          const across = .60 * cock, direct = 1 - .20 * cock;
          roadL += ((direct * spBodyL + across * spBodyR) * draftSideL + spSheetL) * wetSp * sprayL + hydroL;
          roadR += ((direct * spBodyR + across * spBodyL) * draftSideR + spSheetR) * wetSp * sprayR + hydroR;
        }

        // Drops on the helmet and the bodywork: soft knocks between 400 Hz and 3 kHz, denser with speed
        const draftRainMul = 1 + 1.2 * draft * fade(sp, 20, 50);
        const rainRate = clamp(wet * (55 + sp * 3.2) * draftRainMul, 4, 520);
        this.rainPhL += rainRate * this.invRate;
        this.rainPhR += rainRate * this.invRate;
        if (this.rainPhL >= 1) {
          this.rainPhL -= 0.42 + 1.16 * this.rngL.rand01();
          const size = this.rngL.rand01();
          this.rainEnvL = Math.max(this.rainEnvL, 0.22 + 0.78 * size * size * size);
        }
        if (this.rainPhR >= 1) {
          this.rainPhR -= 0.42 + 1.16 * this.rngR.rand01();
          const size = this.rngR.rand01();
          this.rainEnvR = Math.max(this.rainEnvR, 0.22 + 0.78 * size * size * size);
        }
      }
      if (this.rainEnvL > 1e-5 || this.rainEnvR > 1e-5) {
        const rGain = (0.36 + 1.75 * cock) * clamp(wet * 1.1, 0.18, 1.0);
        const dpL = (this.rainVisorL.stepUnitBP(wL * this.rainEnvL) * 0.62
          + this.rainShellL.stepUnitBP((pL * 0.6 + wL * 0.4) * this.rainEnvL) * 0.95) * rGain;
        const dpR = (this.rainVisorR.stepUnitBP(wR * this.rainEnvR) * 0.62
          + this.rainShellR.stepUnitBP((pR * 0.6 + wR * 0.4) * this.rainEnvR) * 0.95) * rGain;
        roadL += dpL * 0.84 + dpR * 0.16;
        roadR += dpR * 0.84 + dpL * 0.16;
        this.rainEnvL *= this.rainDec;
        this.rainEnvR *= this.rainDec;
      }

      // ---------------------------------------------------------------------
      // 7. VELVETY AERODYNAMIC WIND, OPEN-COCKPIT HELMET BUFFETING, CLOSE-TOW VORTEX & DRS SWEEP
      // ---------------------------------------------------------------------
      if (this.drsBurstEnv > 1e-5) this.drsBurstEnv *= this.drsBurstDec;
      if (sp > 6 && camW > 0.01) {
        const aero = this.aeroPace * camW;
        const yawL = clamp(1 + yaw * 0.34, 0.55, 1.45);
        const yawR = clamp(1 - yaw * 0.34, 0.55, 1.45);
        let eddyL = 0.74 + 0.26 * tanh(ouWL * 1.2);
        let eddyR = 0.74 + 0.26 * tanh(ouWR * 1.2);
        let wakeL = 0;
        let wakeR = 0;
        let vortexModL = 1;
        let vortexModR = 1;
        if (draft > 0.005) {
          const wkl = clamp(this.ouWakeL.step(), -1.5, 1.5);
          const wkr = clamp(this.ouWakeR.step(), -1.5, 1.5);
          eddyL += 0.34 * draft * tanh(wkl * 1.4);
          eddyR += 0.34 * draft * tanh(wkr * 1.4);
          const closeDraft = fade(draft, 0.55, 0.96);
          const dpL = clamp(1 - 0.52 * draftPan, 0.5, 1.5);
          const dpR = clamp(1 + 0.52 * draftPan, 0.5, 1.5);
          if (closeDraft > 1e-4) {
            const vHzL = clamp(14.5 + 10.5 * spNorm + 2.2 * ouWL, 14, 26);
            const vHzR = clamp(15.3 + 10.8 * spNorm + 2.2 * ouWR, 14, 26);
            this.vortexPhL += vHzL * this.invRate;
            this.vortexPhR += vHzR * this.invRate;
            if (this.vortexPhL >= 1) this.vortexPhL -= Math.floor(this.vortexPhL);
            if (this.vortexPhR >= 1) this.vortexPhR -= Math.floor(this.vortexPhR);
            const slapL = 0.5 + 0.5 * sin(TWO_PI * this.vortexPhL + 0.45 * sin(TWO_PI * this.vortexPhL));
            const slapR = 0.5 + 0.5 * sin(TWO_PI * this.vortexPhR + 0.45 * sin(TWO_PI * this.vortexPhR));
            vortexModL = (1 + closeDraft * (0.68 * slapL - 0.14)) * dpL;
            vortexModR = (1 + closeDraft * (0.68 * slapR - 0.14)) * dpR;
          } else {
            vortexModL = 1 - 0.18 * draft * draftPan;
            vortexModR = 1 + 0.18 * draft * draftPan;
          }
          wakeL = this.wakeSubL.stepUnitBP(pL * (0.75 + 0.45 * tanh(wkl * 1.3))) * draft * (0.56 + 0.22 * cock) * vortexModL;
          wakeR = this.wakeSubR.stepUnitBP(pR * (0.75 + 0.45 * tanh(wkr * 1.3))) * draft * (0.56 + 0.22 * cock) * vortexModR;
        }

        // Open DRS flap lightens rear-wing drag buffet while introducing velvety laminar slot-gap airflow & 180 ms unload sweep
        const drsBufRelief = 1 - 0.28 * drs;
        const bufL = this.windBuffetL.stepUnitBP(pL * eddyL) * (0.44 + 0.20 * cock) * (1 + 0.84 * draft) * vortexModL * drsBufRelief;
        const bufR = this.windBuffetR.stepUnitBP(pR * eddyR) * (0.44 + 0.20 * cock) * (1 + 0.84 * draft) * vortexModR * drsBufRelief;
        const rushL = this.windRushL.stepUnitBP((pL * 0.85 + wL * 0.15) * eddyL) * (0.14 - 0.04 * cock) * (1 - 0.24 * draft);
        const rushR = this.windRushR.stepUnitBP((pR * 0.85 + wR * 0.15) * eddyR) * (0.14 - 0.04 * cock) * (1 - 0.24 * draft);
        const airL = this.windAirL.stepUnitBP(pL * 0.72 + wL * 0.28) * 0.026 * (1 - 0.86 * cock) * (1 - 0.68 * draft);
        const airR = this.windAirR.stepUnitBP(pR * 0.72 + wR * 0.28) * 0.026 * (1 - 0.86 * cock) * (1 - 0.68 * draft);
        let drsL = 0;
        let drsR = 0;
        const drsSteadyGain = (drs > 0.005 && sp > 36) ? drs * fade(sp, 36, 62) * (0.15 - 0.04 * cock) : 0;
        const drsBurstGain = (this.drsBurstEnv > 1e-4 && sp > 20) ? this.drsBurstEnv * fade(sp, 20, 48) * (0.28 - 0.06 * cock) : 0;
        const drsTotalGain = drsSteadyGain + drsBurstGain;
        if (drsTotalGain > 1e-5) {
          drsL = this.windDrsL.stepUnitBP((pL * 0.76 + wL * 0.24) * (0.88 + 0.12 * eddyL)) * drsTotalGain;
          drsR = this.windDrsR.stepUnitBP((pR * 0.76 + wR * 0.24) * (0.88 + 0.12 * eddyR)) * drsTotalGain;
        }

        roadL += (bufL + rushL + airL + wakeL + drsL) * aero * yawL;
        roadR += (bufR + rushR + airR + wakeR + drsR) * aero * yawR;
      }

      // Uniform ~1.45x road-layer presence lift vs boosted racing V6 + carbon-monocoque body warmth & clean ceiling (< 0.94)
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

      const rL = tanh(dRL * 0.96) * 0.92;
      const rR = tanh(dRR * 0.96) * 0.92;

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
        { name: "speed", defaultValue: 0, minValue: 0, maxValue: 150, automationRate: "k-rate" },
        { name: "slipFL", defaultValue: 0, minValue: 0, maxValue: 4, automationRate: "k-rate" },
        { name: "slipFR", defaultValue: 0, minValue: 0, maxValue: 4, automationRate: "k-rate" },
        { name: "slipRL", defaultValue: 0, minValue: 0, maxValue: 4, automationRate: "k-rate" },
        { name: "slipRR", defaultValue: 0, minValue: 0, maxValue: 4, automationRate: "k-rate" },
        { name: "loadFL", defaultValue: 1, minValue: 0, maxValue: 1.5, automationRate: "k-rate" },
        { name: "loadFR", defaultValue: 1, minValue: 0, maxValue: 1.5, automationRate: "k-rate" },
        { name: "loadRL", defaultValue: 1, minValue: 0, maxValue: 1.5, automationRate: "k-rate" },
        { name: "loadRR", defaultValue: 1, minValue: 0, maxValue: 1.5, automationRate: "k-rate" },
        { name: "lockFL", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "lockFR", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "lockRL", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "lockRR", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "preLockFL", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "preLockFR", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        ...["preLockRL", "preLockRR", "biteFL", "biteFR", "biteRL", "biteRR"].map(name => ({ name, defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" })),
        ...["dirtFL", "dirtFR", "dirtRL", "dirtRR"].map(name =>
          ({ name, defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" })),
        ...["tempFL", "tempFR", "tempRL", "tempRR"].map(name => ({ name, defaultValue: 0, minValue: 0, maxValue: 140, automationRate: "k-rate" })),
        { name: "tempF", defaultValue: 80, minValue: 20, maxValue: 140, automationRate: "k-rate" },
        { name: "tempR", defaultValue: 80, minValue: 20, maxValue: 140, automationRate: "k-rate" },
        { name: "kerbL", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "kerbR", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        ...["kerbFL", "kerbFR", "kerbRL", "kerbRR"].map(name =>
          ({ name, defaultValue: -1, minValue: -1, maxValue: 1, automationRate: "k-rate" })),
        ...["ribHzFL", "ribHzFR", "ribHzRL", "ribHzRR"].map(name =>
          ({ name, defaultValue: -1, minValue: -1, maxValue: 1500, automationRate: "k-rate" })),
        ...["ribStartFL", "ribStartFR", "ribStartRL", "ribStartRR"].map(name =>
          ({ name, defaultValue: -1, minValue: -1, maxValue: 3, automationRate: "k-rate" })),
        { name: "bumpL", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "bumpR", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "offTrack", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        ...["soilL", "soilR", "sprayL", "sprayR"].map(name =>
          ({ name, defaultValue: 1, minValue: 0, maxValue: 1, automationRate: "k-rate" })),
        { name: "wetness", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "brake", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "cockpit", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "recordedRoad", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "camWind", defaultValue: 1, minValue: 0, maxValue: 2, automationRate: "k-rate" },
        { name: "yaw", defaultValue: 0, minValue: -1, maxValue: 1, automationRate: "k-rate" },
        { name: "doppler", defaultValue: 1, minValue: 0.5, maxValue: 1.8, automationRate: "k-rate" },
        { name: "dCompFL", defaultValue: 0, minValue: -6, maxValue: 6, automationRate: "k-rate" },
        { name: "dCompFR", defaultValue: 0, minValue: -6, maxValue: 6, automationRate: "k-rate" },
        { name: "dCompRL", defaultValue: 0, minValue: -6, maxValue: 6, automationRate: "k-rate" },
        { name: "dCompRR", defaultValue: 0, minValue: -6, maxValue: 6, automationRate: "k-rate" },
        { name: "marble", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "marblePan", defaultValue: 0, minValue: -1, maxValue: 1, automationRate: "k-rate" },
        { name: "draft", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "draftPan", defaultValue: 0, minValue: -1, maxValue: 1, automationRate: "k-rate" },
        { name: "drs", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "flatFL", defaultValue: -1, minValue: -1, maxValue: 1, automationRate: "k-rate" },
        { name: "flatFR", defaultValue: -1, minValue: -1, maxValue: 1, automationRate: "k-rate" },
        { name: "flatRL", defaultValue: -1, minValue: -1, maxValue: 1, automationRate: "k-rate" },
        { name: "flatRR", defaultValue: -1, minValue: -1, maxValue: 1, automationRate: "k-rate" },
        { name: "strikeFL", defaultValue: 0, minValue: 0, maxValue: 65535, automationRate: "k-rate" },
        { name: "strikeFR", defaultValue: 0, minValue: 0, maxValue: 65535, automationRate: "k-rate" },
        { name: "strikeRL", defaultValue: 0, minValue: 0, maxValue: 65535, automationRate: "k-rate" },
        { name: "strikeRR", defaultValue: 0, minValue: 0, maxValue: 65535, automationRate: "k-rate" },
        { name: "surfFL", defaultValue: -1, minValue: -1, maxValue: 2, automationRate: "k-rate" },
        { name: "surfFR", defaultValue: -1, minValue: -1, maxValue: 2, automationRate: "k-rate" },
        { name: "surfRL", defaultValue: -1, minValue: -1, maxValue: 2, automationRate: "k-rate" },
        { name: "surfRR", defaultValue: -1, minValue: -1, maxValue: 2, automationRate: "k-rate" },
      ];
    }

    low = new LowRate(sampleRate, 4);
    synth = new TiresRoadSynth(this.low.rate);
    outs = [null, null, null, null];

    process(_, outputs, params) {
      const { low, outs } = this;
      for (let c = 0; c < 4; c++) outs[c] = outputs[c >> 1]?.[c & 1];
      if (!outs[0]) return true;
      const m = low.need(outs[0].length), x = low.inputs(m);
      this.synth.render(x[0], x[1], x[2], x[3], params);
      low.output(outs, m);
      return true;
    }
  });
}
