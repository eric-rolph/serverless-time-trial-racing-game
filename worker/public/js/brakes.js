/**
 * AR-01 Physical Carbon-Ceramic Motorsport Brake Synthesizer
 * (AudioWorkletProcessor `ar01-brakes` + Offline/Node Test DSP).
 *
 * SOTA Physical Tribo-Acoustic Architecture:
 *   1. Hydraulic Pad-Bite Snap & Longitudinal Brake-Dive Load Transfer:
 *      Crisp dry sintered-carbon pad-to-rotor contact transient + G-load-coupled
 *      front-upright / chassis brake-dive compression weight (`decel`).
 *   2. Phase-Locked Asymmetric J-Hook Slot-Pass Impulse Train + 4-Mode Caliper/Bell
 *      Structural Resonator Bank + Dual C/SiC Ceramic Disc-Plate Waveguide Combs:
 *      Replaces flat filtered sandpaper noise with real 20-slot J-hook & 48-vane
 *      rotor mechanics sweeping organically downward in frequency & density as speed
 *      drops from 260 -> 40 km/h, imparting unmistakable solid C/SiC hardware mass.
 *   3. LuGre / Stribeck Dynamic Bristle Friction Coupled to 4 Flexural C/SiC Rotor
 *      Nodal-Diameter Modes `(2,0), (3,0), (4,0), (5,0)`:
 *      Unconditionally stable exponential LuGre bristle state `z` with Stribeck
 *      velocity-weakening (`mu_s > mu_c`) drives self-limiting mode-coupled thermal
 *      shimmer that stays crisp inside heavy binary stomps and blooms richly during
 *      warm trail braking (biased left/right by live cornering `steer` load).
 *   4. True Low-Speed LuGre Stick-Slip Creep Groan (< 7 m/s):
 *      Physical Stribeck relaxation bursts exciting 3 caliper structural modes
 *      (340 / 770 / 1510 Hz, zero sub-150 Hz hum) into a clean dry halt settle.
 *   5. Wet Rotor Flash-Steam Boil-Off & Off-Track Mineral/Gravel Pad Grit:
 *      Evaporative micro-droplet steam sizzle (4.2–8.2 kHz) drying into dry carbon
 *      bite, plus intermittent dirt/gravel rotor-face debris scrape when `surface < 0.5`.
 *   6. Dynamic Track-Interaction & Hydraulic ABS / Pre-Lock Modulation:
 *      Live suspension compression velocity (`bumpL`/`bumpR`) modulates corner bite
 *      over kerbs/bumps and excites floating-rotor bobbin clinks on harsh hits;
 *      torsional pre-lock wheel-hop + hydraulic ABS solenoid pulses with >12 dB
 *      stereo cutout when a corner locks (`roll -> 0`).
 *
 * Strictly zero per-sample heap allocations, 100% bit-exact across 128-sample quanta,
 * sample-rate invariant across 32–96 kHz, denormal-safe, NaN-proof, and exact 0.0 at rest.
 */
import { LowRate } from "./sound-math.js";

const TWO_PI = Math.PI * 2;
const WHEEL_CIRC = TWO_PI * 0.33; // ~2.073 m race slick circumference

// Subtle micro-asymmetry across the 20 J-hook rotor slots so slot-pass percussion
// breathes organically like real machined carbon-ceramic discs (never sterile buzz).
const SLOT_WEIGHTS = new Float32Array([
  1.00, 0.88, 0.96, 1.07, 0.91, 0.98, 0.85, 1.04, 0.93, 1.02,
  0.89, 1.06, 0.94, 0.87, 1.03, 0.95, 0.90, 1.05, 0.92, 0.97,
]);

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

class FastRng {
  constructor(seed) {
    this.state = (seed >>> 0) || 0x12345678;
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

class SRNoise {
  constructor(seed, sampleRate) {
    this.rng = new FastRng(seed);
    this.srScale = Math.sqrt(sampleRate / 48000);
    this.a0 = expCoeff(1 / (TWO_PI * 18), sampleRate);
    this.a1 = expCoeff(1 / (TWO_PI * 190), sampleRate);
    this.a2 = expCoeff(1 / (TWO_PI * 1650), sampleRate);
    this.s0 = 0; this.s1 = 0; this.s2 = 0;
    this.white = 0; this.pink = 0;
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

class SVF {
  constructor(sampleRate, freq = 1000, q = 0.707) {
    this.sr = sampleRate;
    this.nyq = sampleRate * 0.44;
    this.ic1eq = 0; this.ic2eq = 0;
    this.g = 0; this.k = 1 / q; this.a1 = 0; this.a2 = 0; this.a3 = 0;
    this.tune(freq, q);
  }
  tune(freq, q) {
    const fc = clamp(freq, 18, this.nyq);
    const Q = clamp(q, 0.35, 95);
    const g = Math.tan(Math.PI * fc / this.sr);
    const k = 1 / Q;
    const a1 = 1 / (1 + g * (g + k));
    this.g = g; this.k = k; this.a1 = a1; this.a2 = g * a1; this.a3 = g * this.a2;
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
 * Short fractional-delay physical C/SiC disc-plate resonator (0.5–1.6 ms) with
 * frequency-dependent ceramic damping. Gives unmistakable solid disc mass.
 */
class DiscResonator {
  constructor(sampleRate, delayMs, fb = 0.34, dampHz = 3000) {
    this.sr = sampleRate;
    const maxN = Math.max(16, Math.ceil(sampleRate * 0.004) + 4);
    this.buf = new Float32Array(maxN);
    this.len = maxN;
    this.w = 0;
    this.fb = clamp(fb, 0, 0.72);
    this.lpA = expCoeff(1 / (TWO_PI * dampHz), sampleRate);
    this.lp = 0;
    this.delaySamples = clamp(delayMs * 0.001 * sampleRate, 2, maxN - 3);
  }
  step(x) {
    const rPos = this.w - this.delaySamples;
    const rWrap = rPos < 0 ? rPos + this.len : rPos;
    const i0 = rWrap | 0;
    const frac = rWrap - i0;
    const i1 = i0 + 1 >= this.len ? 0 : i0 + 1;
    const delayed = this.buf[i0] + (this.buf[i1] - this.buf[i0]) * frac;
    this.lp += (delayed - this.lp) * this.lpA;
    const y = x + this.lp * this.fb;
    this.buf[this.w] = y;
    this.w = this.w + 1 >= this.len ? 0 : this.w + 1;
    return y;
  }
  flush() {
    if (Math.abs(this.lp) < 1e-18) this.lp = 0;
  }
}

// The leading pressure ramp is already smoothed upstream. Measure its
// rise over time, then latch until the pads have actually been released.
// ABS can vent the line without a second application by the driver.
export class PadEngagement {
  constructor(sr) {
    this.sense=1-Math.exp(-1/(sr*.012));
    this.window=Math.round(.008*sr);
    this.resetAfter=Math.round(.055*sr);
    this.reference=0;
    this.latched=false;
    this.rising=0;
    this.unloaded=0;
  }
  step(pressure,venting) {
    const delta=pressure-this.reference;
    this.reference+=this.sense*delta;
    if(this.latched){
      if(pressure>.012 || venting)this.unloaded=0;
      else if(++this.unloaded>=this.resetAfter)this.latched=false;
      return 0;
    }
    if(pressure<.032){
      this.rising=0;
      return 0;
    }
    // For a true step, fire immediately. With a gradual ramp, allow a
    // short measurement interval to separate a stomp from trail pressure.
    if(++this.rising<this.window && delta<.26)return 0;
    this.rising=this.unloaded=0;
    this.latched=true;
    return clamp(.055+3.65*delta,.055,1);
  }
}

class BrakeCorner {
  constructor(sampleRate, side) {
    this.sr = sampleRate;
    this.invSr = 1 / sampleRate;
    this.side = side; // -1 left, +1 right
    const det = side < 0 ? 0.976 : 1.026;
    this.det = det;
    const seedBase = side < 0 ? 0x6b2f91a3 : 0xd41c85e7;

    this.noise = new SRNoise(seedBase ^ 0x11, sampleRate);
    this.sizzleRng = new FastRng(seedBase ^ 0x29);
    this.grainRng = new FastRng(seedBase ^ 0x67);
    this.gritRng = new FastRng(seedBase ^ 0x4b);
    this.coolTickRng = new FastRng(seedBase ^ 0x5d);
    this.chatterRng = new FastRng(seedBase ^ 0x3b);

    this.ouPitch = new OUDrift(seedBase ^ 0x89, 0.095, sampleRate);
    this.ouMode0 = new OUDrift(seedBase ^ 0xa1, 0.072, sampleRate);
    this.ouMode1 = new OUDrift(seedBase ^ 0xb7, 0.088, sampleRate);
    this.ouMode2 = new OUDrift(seedBase ^ 0xcf, 0.078, sampleRate);
    this.ouMode3 = new OUDrift(seedBase ^ 0xdf, 0.105, sampleRate);
    this.ouLoad = new OUDrift(seedBase ^ 0xe3, 0.12, sampleRate);
    this.ouCreep = new OUDrift(seedBase ^ 0xf5, 0.085, sampleRate);

    this.cBrakeAtk = expCoeff(0.0065, sampleRate);
    this.cBrakeRel = expCoeff(0.026, sampleRate);
    this.cRoll = expCoeff(0.011, sampleRate);
    this.cSpeed = expCoeff(0.020, sampleRate);
    this.cSlow = expCoeff(0.055, sampleRate);
    this.cBump = expCoeff(0.006, sampleRate);
    this.cFilmDry = expCoeff(0.50, sampleRate);
    this.cFilmWet = expCoeff(0.25, sampleRate);
    this.cBowAtk = expCoeff(0.034, sampleRate);
    this.cBowRel = expCoeff(0.015, sampleRate); // guarantees bowState < 1e-5 well within 250 ms release

    this.bSmooth = 0;
    this.engagement = new PadEngagement(sampleRate);
    this.rollSmooth = 1;
    this.prevRoll = 1;
    this.speedSmooth = 0;
    this.heatSmooth = 0.25;
    this.preSmooth = 0;
    this.bumpSmooth = 0;
    this.decelSmooth = 0;
    this.steerSmooth = 0;
    this.wetFilm = 0;
    this.bowState = 0;
    this.mgukEnv = 0;
    this.mgukPhase = side < 0 ? 0.13 : 0.61;
    this.wasHotBraking = false;
    this.fadePh = side < 0 ? 0.17 : 0.63;
    this.fadeChatterEnv = 0;
    this.fadeChatterDec = Math.exp(-1 / (0.018 * sampleRate));
    this.coolTickPh = side < 0 ? 0.21 : 0.68;
    this.coolTickEnv = 0;
    this.coolTickDec = Math.exp(-1 / (0.0019 * sampleRate));
    this.coolTickF = new SVF(sampleRate, 3550 * det, 8.2);
    this.coolTickF2 = new SVF(sampleRate, 5950 * (side < 0 ? 1.02 : 0.98), 9.0);
    this.seizeAtk = 0;
    this.seizeEnv = 0;
    this.seizeDec = Math.exp(-1 / (0.024 * sampleRate));
    this.seizeRingEnv = 0;
    this.seizeRingDec = Math.exp(-1 / (0.028 * sampleRate));
    this.cSeizeAtk = expCoeff(0.0025, sampleRate);
    this.seizeClunkF = new SVF(sampleRate, 188 * det, 2.4);
    this.seizeBiteF = new SVF(sampleRate, 960 * det, 2.6);

    // Physical wheel, 20 asymmetric J-hook slots & 48 cooling vanes
    this.wheelPhase = side < 0 ? 0.13 : 0.61;
    this.slotPhase = side < 0 ? 0.27 : 0.74;
    this.slotIdx = side < 0 ? 0 : 7;
    this.slotPulseEnv = 0;
    this.slotPulseDec = Math.exp(-1 / (0.00068 * sampleRate)); // crisp 0.68 ms J-hook slot-edge release -> SR-invariant!
    this.slotBodyEnv = 0;
    this.slotBodyDec = Math.exp(-1 / (0.0022 * sampleRate));
    this.vanePhase = side < 0 ? 0.41 : 0.89;
    this.absPhase = 0;
    this.valveCount=0;
    this.absFastDec=Math.exp(-1/(.005*sampleRate));
    this.lastStroke=-1;
    this.valve=false;
    this.absPulseEnv = 0;
    this.absPulseDec = Math.exp(-1 / (0.015 * sampleRate));

    // LuGre / Stribeck dynamic friction bristle state (unconditionally stable exponential step)
    this.lugreZ = 0;
    this.lugrePrevZ = 0;
    this.creepStick = 0; // Low-speed Stribeck elastic windup -> snap-slip relaxation state
    this.creepSlipEnv = 0;
    this.creepSlipDec = Math.exp(-1 / (0.022 * sampleRate));
    this.modalFb = 0;

    // Layer 1: Initial hydraulic pad-bite snap, monobloc caliper clack, G-load brake-dive thump & bobbin clink
    this.biteEnv = 0;
    this.biteAtk = 0;
    this.cBiteAtk = expCoeff(0.00055, sampleRate); // 0.55 ms hydraulic piston seat -> crisp clack, zero sample-0 click!
    this.biteDec = Math.exp(-1 / (0.0062 * sampleRate));
    this.calClackEnv = 0;
    this.calClackDec = Math.exp(-1 / (0.0095 * sampleRate));
    this.clunkEnv = 0;
    this.clunkDec = Math.exp(-1 / (0.020 * sampleRate));
    this.bobbinEnv = 0;
    this.bobbinDec = Math.exp(-1 / (0.014 * sampleRate));
    this.prevBumpAbs = 0;
    this.biteClickF = new SVF(sampleRate, 2720 * det, 1.90);
    this.biteMidF = new SVF(sampleRate, 610 * det, 2.45);
    this.biteClunkF = new SVF(sampleRate, 128 * det, 1.70);
    this.bobbinF1 = new SVF(sampleRate, 1940 * det, 9.5);
    this.bobbinF2 = new SVF(sampleRate, 3420 * (side < 0 ? 1.02 : 0.98), 11.0);

    // Layer 2: Solid Micro-Drilled C/C Disc & 6-Piston Monobloc Caliper Dense Sintered-Carbon Bite
    this.discCombA = new DiscResonator(sampleRate, 1.18 * (side < 0 ? 1.02 : 0.98), 0.22, 3400);
    this.discCombB = new DiscResonator(sampleRate, 0.74 * (side < 0 ? 0.97 : 1.03), 0.18, 3900);
    this.grainPhase = 0;
    this.grainEnv = 0;
    this.grainDec = Math.exp(-1 / (0.00055 * sampleRate)); // crisp 0.55 ms dry sintered carbon micro-asperities
    this.caliperModeA = new SVF(sampleRate, 315 * det, 1.85);  // 6-piston monobloc bridge & solid rotor body
    this.padBiteLo = new SVF(sampleRate, 520 * det, 1.20);     // Dense dry fibrous low-mid sintered carbon bite
    this.bellModeB = new SVF(sampleRate, 760 * det, 1.45);     // Floating carbon-titanium hat body
    this.padShearC = new SVF(sampleRate, 1280 * det, 1.65);    // Tactile upper sintered C/C composite shear
    this.padGritF = new SVF(sampleRate, 3150 * det, 1.15);     // Dry sintered-carbon micro-grit band (2.4–4.2 kHz)
    this.uprightModeD = new SVF(sampleRate, 178 * det, 1.45);  // Tight 5G upright braking torque & brake-dive thrum
    this.ductAeroF = new SVF(sampleRate, 460 * det, 1.35);     // Subtle front carbon brake-duct cooling rush
    this.fricPostLP = new SVF(sampleRate, 5400, 0.72);

    // Layer 3: 4 C/C Flexural Nodal-Diameter Modes (2,0), (3,0), (4,0), (5,0)
    // 100% noise/chatter-excited damped crystalline carbon-pad shimmer (ZERO tea-kettle whistle!)
    this.baseModes = [
      2360 * det,
      3240 * (side < 0 ? 1.018 : 0.982),
      4420 * (side < 0 ? 0.974 : 1.026),
      5840 * (side < 0 ? 1.012 : 0.988),
    ];
    this.modeF = [
      new SVF(sampleRate, this.baseModes[0], 6.5),
      new SVF(sampleRate, this.baseModes[1], 7.5),
      new SVF(sampleRate, this.baseModes[2], 8.5),
      new SVF(sampleRate, this.baseModes[3], 9.5),
    ];
    this.modePh = [
      side < 0 ? 0.11 : 2.34,
      side < 0 ? 1.72 : 4.18,
      side < 0 ? 3.55 : 0.89,
      side < 0 ? 4.91 : 1.44,
    ];
    this.chatterPh = side < 0 ? 0.19 : 0.67;
    this.chatterEnv = 0;
    this.chatterDec = Math.exp(-1 / (0.011 * sampleRate)); // 11 ms organic pad micro-stick-slip chatter bursts
    this.squealPostLP = new SVF(sampleRate, 6600, 0.707);

    // Layer 4: True Low-Speed LuGre Stick-Slip Creep Groan (< 7 m/s, zero sub-150 Hz hum)
    this.groanF1 = new SVF(sampleRate, 355 * det, 3.4);
    this.groanF2 = new SVF(sampleRate, 775 * det, 3.0);
    this.groanF3 = new SVF(sampleRate, 1520 * det, 2.2);
    this.creepHP = new SVF(sampleRate, 215, 0.707);
    this.prevSpeed = 0;
    this.settleEnv = 0;
    this.settleDec = Math.exp(-1 / (0.015 * sampleRate));

    // Layer 5: Wet Rotor Flash-Steam Boil-Off & Off-Track Gravel/Dirt Pad Grit
    this.steamPhase = 0;
    this.steamDropEnv = 0;
    this.steamDropDec = Math.exp(-1 / (0.0020 * sampleRate));
    this.steamSizzleF = new SVF(sampleRate, 5750 * det, 1.25);
    this.steamHissF = new SVF(sampleRate, 4650 * det, 0.95);
    this.wetWipeF = new SVF(sampleRate, 1380 * det, 1.15);
    this.gritPhase = 0;
    this.gritEnv = 0;
    this.gritDec = Math.exp(-1 / (0.0026 * sampleRate));
    this.gritF = new SVF(sampleRate, 2850 * det, 2.2);

    // Layer 6: Hydraulic ABS Solenoid & Pre-Lock Torsional Wheel-Hop
    this.absBodyF = new SVF(sampleRate, 218 * det, 1.9);
    this.absValveF = new SVF(sampleRate, 1320 * det, 2.1);

    this.dcPrevX = 0; this.dcPrevY = 0;
    this.dcR = Math.exp(-TWO_PI * 28 / sampleRate);

    this.tuneCtr = side < 0 ? 0 : 17;
    this.tuneStride = Math.max(16, Math.round(sampleRate * 0.0015));
  }

  flush() {
    this.noise.flush();
    this.ouPitch.flush(); this.ouMode0.flush(); this.ouMode1.flush();
    this.ouMode2.flush(); this.ouMode3.flush(); this.ouLoad.flush(); this.ouCreep.flush();
    this.discCombA.flush(); this.discCombB.flush();
    this.biteClickF.flush(); this.biteMidF.flush(); this.biteClunkF.flush();
    this.bobbinF1.flush(); this.bobbinF2.flush();
    this.caliperModeA.flush(); this.padBiteLo.flush(); this.bellModeB.flush(); this.padShearC.flush();
    this.padGritF.flush(); this.uprightModeD.flush(); this.ductAeroF.flush(); this.fricPostLP.flush();
    for (let i = 0; i < 4; i++) this.modeF[i].flush();
    this.squealPostLP.flush();
    this.groanF1.flush(); this.groanF2.flush(); this.groanF3.flush();
    this.creepHP.flush();
    this.steamSizzleF.flush(); this.steamHissF.flush(); this.wetWipeF.flush();
    this.gritF.flush();
    this.absBodyF.flush(); this.absValveF.flush();
    this.coolTickF.flush(); this.coolTickF2.flush(); this.seizeClunkF.flush(); this.seizeBiteF.flush();
    if (this.biteEnv < 1e-12) this.biteEnv = 0;
    if (this.biteAtk < 1e-12) this.biteAtk = 0;
    if (this.calClackEnv < 1e-12) this.calClackEnv = 0;
    if (this.clunkEnv < 1e-12) this.clunkEnv = 0;
    if (this.bobbinEnv < 1e-12) this.bobbinEnv = 0;
    if (this.slotPulseEnv < 1e-12) this.slotPulseEnv = 0;
    if (this.slotBodyEnv < 1e-12) this.slotBodyEnv = 0;
    if (this.chatterEnv < 1e-12) this.chatterEnv = 0;
    if (this.grainEnv < 1e-12) this.grainEnv = 0;
    if (this.gritEnv < 1e-12) this.gritEnv = 0;
    if (this.settleEnv < 1e-12) this.settleEnv = 0;
    if (this.steamDropEnv < 1e-12) this.steamDropEnv = 0;
    if (this.absPulseEnv < 1e-12) this.absPulseEnv = 0;
    if (this.creepSlipEnv < 1e-12) this.creepSlipEnv = 0;
    if (this.fadeChatterEnv < 1e-12) this.fadeChatterEnv = 0;
    if (this.coolTickEnv < 1e-12) this.coolTickEnv = 0;
    if (this.seizeAtk < 1e-12) this.seizeAtk = 0;
    if (this.seizeEnv < 1e-12) this.seizeEnv = 0;
    if (this.seizeRingEnv < 1e-12) this.seizeRingEnv = 0;
    if (this.bowState < 1e-12) this.bowState = 0;
    if (this.mgukEnv < 1e-12) this.mgukEnv = 0;
    if (Math.abs(this.lugreZ) < 1e-15) this.lugreZ = 0;
    if (Math.abs(this.modalFb) < 1e-15) this.modalFb = 0;
    if (Math.abs(this.dcPrevY) < 1e-18) this.dcPrevY = 0;
  }

  step(brake, speed, roll, load, heat, preLock, wet, surf, cock, dop, bump, decel, steer, absEn = 1, pressure=0, stroke=-1, rear=false, omega=-1, grit=-1, measured=false, travel=dop) {
    // Integrate shaft motion even through a silent coast. Chassis speed
    // includes lateral travel, which never spins a disc during a slide.
    const measuredHz=omega*travel/TWO_PI;
    if(omega>=0){
      this.wheelPhase+=measuredHz*this.invSr;
      if(this.wheelPhase>=1)this.wheelPhase-=Math.floor(this.wheelPhase);
    }
    const bite=this.engagement.step(brake,absEn>.5 && pressure>.001);
    if (speed <= 0.25 || heat < 0.68) {
      this.wasHotBraking = false;
    }
    const coolTickActive = brake === 0 && heat > 0.72 && speed > 0.5 && this.wasHotBraking;
    const active = (brake > 0.003 && (speed > 0.04 || omega>.12)) || coolTickActive || (absEn>.5 && pressure>.001);
    if (!active && this.bSmooth < 1e-5 && this.bowState < 1e-6 && this.mgukEnv < 1e-6 &&
        this.biteEnv < 1e-6 && this.biteAtk < 1e-6 && this.calClackEnv < 1e-6 && this.clunkEnv < 1e-6 && this.bobbinEnv < 1e-6 &&
        this.settleEnv < 1e-6 && this.absPulseEnv < 1e-6 && this.coolTickEnv < 1e-6 &&
        this.seizeEnv < 1e-6 && this.seizeAtk < 1e-6 && this.seizeRingEnv < 1e-6 &&
        Math.abs(this.dcPrevY) < 1e-7) {
      if (wet > 0.02 && speed > 1) {
        const wetTgt = clamp(wet * (0.45 + 0.55 * fade(speed, 4, 30)), 0, 1);
        this.wetFilm += (wetTgt - this.wetFilm) * this.cFilmWet;
      } else if (wet <= 0.02) {
        this.wetFilm *= 0.9995;
      }
      this.prevRoll = roll;
      this.prevSpeed = speed;
      this.valve=false;
      this.lastStroke=stroke;
      this.prevBumpAbs = Math.abs(bump);
      this.lugreZ *= 0.96;
      this.modalFb = 0;
      return 0;
    }

    const bRate = brake > this.bSmooth ? this.cBrakeAtk : this.cBrakeRel;
    this.bSmooth += (brake - this.bSmooth) * bRate;
    this.rollSmooth += (roll - this.rollSmooth) * this.cRoll;
    this.speedSmooth += (speed - this.speedSmooth) * this.cSpeed;
    this.heatSmooth += (heat - this.heatSmooth) * this.cSlow;
    this.preSmooth += (preLock - this.preSmooth) * this.cRoll;
    this.bumpSmooth += (bump - this.bumpSmooth) * this.cBump;
    this.decelSmooth += (decel - this.decelSmooth) * this.cSpeed;
    this.steerSmooth += (steer - this.steerSmooth) * this.cSlow;

    const b = this.bSmooth;
    const sp = this.speedSmooth;
    const r = this.rollSmooth;
    const h = this.heatSmooth;
    const pre = this.preSmooth;
    const bmp = this.bumpSmooth;
    const decG = this.decelSmooth;
    const str = this.steerSmooth;

    if (brake > 0.15 && h > 0.72 && sp > 3.0) {
      this.wasHotBraking = true;
    }
    const dRoll = roll - this.prevRoll;
    this.prevRoll = roll;
    if (dRoll < -0.15 && b > 0.25 && sp > 8) {
      const sev = clamp((-dRoll - 0.15) / 0.75, 0.25, 1.0) * fade(sp, 8, 28) * clamp(b, 0.25, 1.0);
      this.seizeEnv = Math.max(this.seizeEnv, sev);
      this.seizeRingEnv = Math.max(this.seizeRingEnv, sev * 0.72);
    }

    // Cornering & kerb/bump normal-load modulation:
    // Positive steer loads outside corner; positive bump (compression) loads upright instantaneously!
    const steerBias = clamp(1 + this.side * str * 0.24, 0.72, 1.28);
    const bumpMod = clamp(1 + bmp * 0.16, 0.52, 1.48);
    // Suspension and aero forces have already moved this load.
    const ld = clamp(measured ? load : load*steerBias*bumpMod, .08, 1.85);
    const loadSqrt = Math.sqrt(ld);
    const diveBoost = measured ? 1 : 1 + 0.22 * clamp(decG / 2.2, 0, 1.2);

    const rotorSp = omega>=0 ? .33*omega : sp*r;
    const movingGate = fade(rotorSp, 0.08, 0.75);
    const brakeGate = fade(b, 0.015, 0.075);
    const engage = movingGate * brakeGate * (0.45 + 0.55 * surf);

    if (wet > 0.02) {
      const heatEvap = (0.35 + 1.55 * h) * b * fade(rotorSp, 2, 28);
      const sprayIn = wet * (0.18 + 0.65 * fade(sp, 5, 36)) * (1 - 0.88 * b);
      const filmTarget = clamp(sprayIn / Math.max(0.18, sprayIn + heatEvap * 2.4), 0, 1);
      const cFilm = filmTarget < this.wetFilm ? this.cFilmDry * (0.75 + 1.45 * h * b) : this.cFilmWet;
      this.wetFilm += (filmTarget - this.wetFilm) * clamp(cFilm, 0, 0.05);
    } else {
      this.wetFilm += (0 - this.wetFilm) * this.cFilmDry;
    }
    const film = this.wetFilm;

    this.noise.step();
    const wn = this.noise.white;
    const pn = this.noise.pink;
    const ouP = clamp(this.ouPitch.step(), -1.5, 1.5);
    const ou0 = this.ouMode0.step();
    const ou1 = this.ouMode1.step();
    const ou2 = this.ouMode2.step();
    const ou3 = this.ouMode3.step();
    const ouL = clamp(this.ouLoad.step(), -1.2, 1.2);
    const ouC = clamp(this.ouCreep.step(), -1.2, 1.2);

    // Physical wheel rotation & jittered stochastic C/C micro-drilling texture (ZERO periodic slot siren!)
    const wheelHz = omega>=0 ? measuredHz : (rotorSp / WHEEL_CIRC) * travel;
    const slotHz = wheelHz * 20;
    const vaneHz = wheelHz * 48;
    if(omega<0){
      this.wheelPhase += wheelHz * this.invSr;
      if (this.wheelPhase >= 1) this.wheelPhase -= Math.floor(this.wheelPhase);
    }
    this.slotPhase += slotHz * this.invSr;
    if (this.slotPhase >= 1) {
      this.slotPhase -= 0.78 + 0.44 * this.grainRng.rand01();
      if (this.slotPhase >= 1) this.slotPhase -= Math.floor(this.slotPhase);
      this.slotIdx = (this.slotIdx + 1) % 20;
      const wSlot = SLOT_WEIGHTS[this.slotIdx] * (0.84 + 0.32 * this.grainRng.rand01());
      this.slotPulseEnv = Math.max(this.slotPulseEnv, wSlot);
      this.slotBodyEnv = Math.max(this.slotBodyEnv, wSlot * 0.92);
    }
    this.slotPulseEnv *= this.slotPulseDec;
    this.slotBodyEnv *= this.slotBodyDec;

    this.vanePhase += vaneHz * this.invSr;
    if (this.vanePhase >= 1) this.vanePhase -= Math.floor(this.vanePhase);

    // Layer 1: Hydraulic pad-bite snap, monobloc caliper clack, G-load brake-dive thump & kerb bobbin clink
    if (bite > 0 && speed > 1.5 && roll > 0.15) {
      const stomp = bite * fade(speed, 1.5, 16) * roll;
      this.biteEnv = Math.max(this.biteEnv, stomp);
      this.calClackEnv = Math.max(this.calClackEnv, stomp * 0.95);
      this.clunkEnv = Math.max(this.clunkEnv, stomp * (0.90 + 0.38 * clamp(decG / 2.5, 0, 1)));
    }
    const bumpAbs = Math.abs(bump);
    if (bumpAbs > 1.15 && bumpAbs > this.prevBumpAbs + 0.35 && b > 0.12 && rotorSp > 3.0) {
      this.bobbinEnv = Math.max(this.bobbinEnv, clamp((bumpAbs - 1.0) * 0.45, 0.15, 0.95) * r);
    }
    this.prevBumpAbs = bumpAbs;

    let outBite = 0;
    if (this.biteEnv > 1e-5 || this.biteAtk > 1e-5 || this.calClackEnv > 1e-5 || this.clunkEnv > 1e-5 || this.bobbinEnv > 1e-5) {
      this.biteAtk += (this.biteEnv - this.biteAtk) * this.cBiteAtk;
      const clickRaw = this.biteClickF.stepUnitBP(wn * (this.biteAtk * 1.15 + this.calClackEnv * 0.42)) * 3.15;
      const clickSig = Math.tanh(clickRaw * 0.92) * 1.38
        + this.biteMidF.stepUnitBP((pn * 0.52 + wn * 0.48) * this.calClackEnv) * 1.48;
      const clunkSig = this.biteClunkF.stepUnitBP(pn * this.clunkEnv) * (1.22 + 0.44 * clamp(decG / 2.5, 0, 1));
      const bobSig = this.bobbinEnv > 1e-5
        ? (this.bobbinF1.stepUnitBP(wn * this.bobbinEnv) * 0.55 + this.bobbinF2.stepUnitBP(wn * this.bobbinEnv) * 0.38) * 0.55
        : 0;
      outBite = (clickSig + clunkSig * (0.58 + 0.42 * cock) + bobSig) * loadSqrt;
      this.biteEnv *= this.biteDec;
      this.calClackEnv *= this.calClackDec;
      this.clunkEnv *= this.clunkDec;
      this.bobbinEnv *= this.bobbinDec;
    }

    // Periodic filter retune (~1.5 ms, exact across 32–96 kHz)
    if (++this.tuneCtr >= this.tuneStride) {
      this.tuneCtr = 0;
      const d = this.det * dop;
      const spNorm = clamp(rotorSp / 65, 0, 1.2);
      // 6-band warm, solid carbon-carbon sintered bite & heavy caliper/upright load (ZERO static sandpaper hiss!)
      this.caliperModeA.tune(clamp((205 + slotHz * 0.56 + 52 * b) * d, 185, 680), 1.95);
      this.padBiteLo.tune(clamp((330 + 230 * spNorm + 50 * h) * d, 310, 620), 1.35);
      this.bellModeB.tune(clamp((540 + vaneHz * 0.22 + 85 * b) * d, 490, 1220), 1.55);
      this.padShearC.tune(clamp((820 + 310 * spNorm + 80 * h) * d, 760, 1280), 1.65);
      // Cold glazed carbon (< ~0.3 heat) bites less and rings glassier: lift the grit band & ceiling.
      const coldG = 1 - fade(h, 0.12, 0.34);
      this.padGritF.tune(clamp((1420 + 620 * spNorm + 140 * h + 420 * coldG) * d, 1380, 2650), 1.25);
      this.uprightModeD.tune(clamp((138 + 56 * spNorm + 20 * clamp(decG, 0, 2.5)) * d, 134, 225), 1.48);
      this.ductAeroF.tune(clamp((195 + 340 * spNorm + 48 * b) * d, 180, 720), 1.40);
      // Warm non-fatiguing sintered-carbon ceiling (heavy 120-bar clamp damps high chatter into deep structural bite!)
      const heavyClampWarm = 1 - 0.40 * fade(b, 0.55, 0.92);
      const fricTop = ((2150 * Math.pow(1680 / 2150, cock)) + 150 * spNorm * (1 - 0.45 * cock)) * heavyClampWarm * (1 + 0.30 * coldG);
      this.fricPostLP.tune(clamp(fricTop * dop, 1420, 2600 + 400 * coldG), 0.72);

      const driftMul = (1 + 0.018 * ouP) * dop * (1 - 0.045 * h + 0.024 * b + 0.008 * this.side * str);
      this.modeF[0].tune(this.baseModes[0] * driftMul, 5.2);
      this.modeF[1].tune(this.baseModes[1] * driftMul * (1 + 0.010 * ou1), 5.8);
      this.modeF[2].tune(this.baseModes[2] * driftMul * (1 - 0.010 * ou2), 6.2);
      this.modeF[3].tune(this.baseModes[3] * driftMul * (1 + 0.009 * ou3), 6.8);

      // Low-speed warm taut carbon-pad stick-slip groan (strictly above 150 Hz, zero harsh upper scrape!)
      const crSp = clamp(rotorSp / 6.5, 0, 1);
      this.groanF1.tune((265 + 95 * crSp + 20 * ouC) * d, 3.2);
      this.groanF2.tune((590 + 180 * crSp - 26 * ouC) * d, 2.6);
      this.groanF3.tune((1140 + 280 * crSp) * d, 1.9);
    }

    // -----------------------------------------------------------------------
    // Physical LuGre / Stribeck Dynamic Bristle Friction State
    // dz/dt = v_rel - (|v_rel| / g(v_rel)) * z   (exact exponential step!)
    // -----------------------------------------------------------------------
    const vSlide = Math.max(0.04, rotorSp * 0.36);
    const vRel = vSlide + this.modalFb * 0.42;
    const vAbs = Math.abs(vRel);
    // Carbon-ceramic thermal Stribeck curve: higher static-to-kinetic ratio in cold glaze & hot race windows
    const thermalMu = 0.56 + 0.44 * Math.max(1 - fade(h, 0.14, 0.38), fade(h, 0.48, 0.80));
    const muC = (0.36 + 0.14 * h) * (1 - 0.48 * film);
    const muS = muC + (0.28 * thermalMu) * (1 - 0.78 * film);
    const vStribeck = 2.6;
    const gV = Math.max(0.08, muC + (muS - muC) * Math.exp(-((vAbs / vStribeck) ** 2)));
    const sigma0 = 420;
    const decayRate = clamp((sigma0 * vAbs) / gV, 1, 24000);
    const eStep = Math.exp(-decayRate * this.invSr);
    const zEq = (vRel / Math.max(0.02, vAbs)) * (gV / sigma0);
    this.lugrePrevZ = this.lugreZ;
    this.lugreZ = this.lugreZ * eStep + zEq * (1 - eStep);
    const lugreDz = (this.lugreZ - this.lugrePrevZ) * this.sr;
    const lugreForce = clamp(sigma0 * this.lugreZ + 0.35 * lugreDz / 420, -2.2, 2.2);

    // -----------------------------------------------------------------------
    // Layer 2: Stochastic Micro-Drilled C/C Rotor & Dense Gravelly Sintered-Carbon Bite
    // -----------------------------------------------------------------------
    const wheelEcc = 1 + 0.10 * Math.sin(TWO_PI * this.wheelPhase);

    // Finer dry sintered carbon-carbon micro-asperity contact grain synced to sliding velocity (220..1600 Hz)
    const grainRate = clamp(220 + rotorSp * 24 + b * 260, 220, 1600);
    this.grainPhase += grainRate * this.invSr;
    if (this.grainPhase >= 1) {
      this.grainPhase -= 0.44 + 1.12 * this.grainRng.rand01();
      this.grainEnv = Math.max(this.grainEnv, 0.48 + 0.52 * this.grainRng.rand01());
    }
    this.grainEnv *= this.grainDec;

    // Thermal spectral tilt across C/C disc heat (0..1):
    //   Cold glaze (< 0.28): leaner low-mid bite, brighter upper crystalline modes (4.42/5.84 kHz)
    //   Race hot (0.45..0.85): dense dry sintered caliper/pad bite + warm fibrous composite grind
    //   Blistering hot (> 0.85): subtle thermal fade chatter + delicate titanium-bell cooling ticks on release
    const coldGlaze = 1 - fade(h, 0.12, 0.34);
    const raceHot = fade(h, 0.36, 0.52) * (1 - 0.32 * fade(h, 0.85, 0.98));
    const blisterHot = fade(h, 0.82, 0.96);
    const coldLean = 1 - 0.34 * coldGlaze;
    const hotBite = 1 + 0.16 * raceHot;
    let fadeChatterMod = 1;
    if (blisterHot > 0.01 && engage > 0.02) {
      const fRate = clamp(18 + 10 * blisterHot + 3.5 * ouL, 16, 30);
      this.fadePh += fRate * this.invSr;
      if (this.fadePh >= 1) {
        this.fadePh -= 0.62 + 0.76 * this.grainRng.rand01();
        this.fadeChatterEnv = 0.50 + 0.50 * this.grainRng.rand01();
      }
      this.fadeChatterEnv *= this.fadeChatterDec;
      fadeChatterMod = 1 - blisterHot * (0.20 * this.fadeChatterEnv);
    } else if (this.fadeChatterEnv > 1e-5) {
      this.fadeChatterEnv *= this.fadeChatterDec;
    }

    const hiSpEnv = fade(rotorSp, 2.4, 14.0) * (0.56 + 0.44 * clamp(rotorSp / 56, 0, 1.25));
    const dryFactor = 1 - 0.58 * film;
    const pressCurve = Math.pow(b, 0.68) * (0.84 + 0.26 * h) * loadSqrt * diveBoost * wheelEcc;
    const fricDrive = engage * hiSpEnv * pressCurve * dryFactor * fadeChatterMod * (1 + 0.09 * ouL);

    // Warm, velvety solid C/C rotor mass + sintered-carbon contact grain (pink-dominant -> ZERO sandpaper radio hiss!)
    const slotEdge = this.slotPulseEnv * this.slotPulseEnv;
    const slotPerc = (0.35 + 0.65 * slotEdge) * (pn * 0.84 + wn * 0.16) * 0.56
      + this.slotBodyEnv * pn * 0.34;
    const padAsperity = (pn * 0.82 + wn * 0.18) * (0.28 + 0.72 * this.grainEnv)
      * (0.64 + 0.36 * this.slotPulseEnv) * (0.74 + 0.26 * Math.abs(lugreForce));
    // As rolling contact becomes intermittent, sharpen the slot edges.
    // The periodic valve movement is driven separately by pedal corrections.
    const discIn = padAsperity * (0.88 - .09*pre) + slotPerc * (.72 + .24*pre);
    const hardDisc = this.discCombA.step(discIn * 0.64) + this.discCombB.step(discIn * 0.46);

    const hiSpWeight = fade(rotorSp, 5.5, 18.0);
    const stompBoost = 1 + 0.22 * fade(b, 0.48, 0.85);
    const ductRoar = this.ductAeroF.stepUnitBP((pn * 0.88 + wn * 0.12) * (0.72 + 0.28 * this.slotPulseEnv))
      * (0.14 + 0.12 * clamp(rotorSp / 54, 0, 1.25)) * hiSpWeight;
    const rotorModal = this.caliperModeA.stepUnitBP(hardDisc * 0.92 + slotPerc * 0.64) * 1.32 * coldLean * hotBite
      + this.padBiteLo.stepUnitBP(hardDisc * 0.94 + padAsperity * 0.68) * 1.42 * stompBoost * coldLean * hotBite
      + this.bellModeB.stepUnitBP(hardDisc * 0.84 + slotPerc * 0.38) * 0.72
      + this.padShearC.stepUnitBP(hardDisc * 0.76 + padAsperity * 0.48) * 0.62 * coldLean * hotBite
      + this.padGritF.stepUnitBP((pn * 0.72 + wn * 0.28) * (0.30 + 0.70 * this.grainEnv) * (0.74 + 0.26 * this.slotPulseEnv))
        * 0.18 * (0.85 + 0.35 * coldGlaze) * hotBite
      + this.uprightModeD.stepUnitBP(pn * wheelEcc * (0.66 + 0.34 * this.slotBodyEnv))
        * (1.18 + 0.38 * cock + 0.42 * clamp(decG / 2.0, 0, 1.25)) * stompBoost * (0.32 + 0.68 * hiSpWeight) * coldLean
      + ductRoar;
    const outFriction = this.fricPostLP.stepLP(Math.tanh(rotorModal * 0.96)) * fricDrive * 1.22;

    // -----------------------------------------------------------------------
    // Layer 3: Crystalline Carbon-Pad Shimmer — LOW SPEED ONLY
    // Real carbon-carbon brakes don't audibly squeal at racing speed from the cockpit (the friction
    // roar and engine mask it). Keep only a subtle shimmer near pit-lane / hairpin-exit speeds:
    // full below ~8 m/s, faded out by ~18 m/s.
    // -----------------------------------------------------------------------
    const trailPressWin = fade(b, 0.08, 0.24) * (1 - 0.88 * fade(b, 0.54, 0.90));
    const trailSpWin = fade(rotorSp, 2.0, 8.0) * (1 - fade(rotorSp, 8, 18));
    const squealTarget = engage * trailPressWin * trailSpWin * thermalMu * (1 - 0.84 * film) * loadSqrt;
    const cBow = squealTarget > this.bowState ? this.cBowAtk : this.cBowRel;
    this.bowState += (squealTarget - this.bowState) * cBow;

    let outSqueal = 0;
    const loModeW = (1 - 0.56 * coldGlaze) * (1 + 0.16 * raceHot);
    const hiModeW = Math.min(1.6, 1 + 2.55 * coldGlaze - 0.20 * blisterHot);
    if (this.bowState > 1e-4) {
      const bEnv = this.bowState;
      // Fast stochastic pad-bite micro-instability chatter (14–44 Hz) + per-revolution disc runout breathing
      const chatRate = clamp(16 + rotorSp * 0.52 + (1 - b) * 14 + 4.0 * ouL, 14, 44);
      this.chatterPh += chatRate * this.invSr;
      if (this.chatterPh >= 1) {
        this.chatterPh -= 0.35 + 1.30 * this.chatterRng.rand01();
        this.chatterEnv = Math.max(this.chatterEnv, 0.38 + 0.62 * this.chatterRng.rand01());
      }
      this.chatterEnv *= this.chatterDec;
      const rotBreath = 0.54 + 0.46 * Math.sin(TWO_PI * this.wheelPhase + (this.side < 0 ? 0.35 : 2.15));
      const chatterBurst = (0.22 + 0.78 * this.chatterEnv) * (0.66 + 0.34 * this.slotPulseEnv) * rotBreath;

      const m0Amp = clamp(0.46 + 0.54 * Math.tanh(ou0 * 1.35), 0.04, 1.0) * loModeW;
      const m1Amp = clamp(0.50 + 0.50 * Math.tanh(ou1 * 1.38), 0.05, 1.0) * loModeW;
      const m2Amp = clamp(0.44 + 0.52 * Math.tanh(ou2 * 1.32), 0.05, 0.96) * hiModeW;
      const m3Amp = clamp(0.32 + 0.48 * Math.tanh(ou3 * 1.28), 0.04, 0.82) * hiModeW;

      // Subtle, warm, silky carbon-plate sheen on trail braking (non-irritating, zero kettle whistle or static hiss!)
      const stickDrive = (0.64 + 0.36 * Math.abs(lugreForce)) * chatterBurst;
      const coldCryst = 1 + 1.35 * coldGlaze;
      const texExc = (pn * 0.62 + wn * 0.38);
      const seizeRingAdd = this.seizeRingEnv > 1e-5
        ? pn * 0.36 * this.seizeRingEnv * 0.38 : 0;
      const exc0 = texExc * 0.84 * stickDrive + this.modalFb * 0.010 * bEnv + seizeRingAdd;
      const exc1 = texExc * 0.88 * stickDrive - this.modalFb * 0.008 * bEnv;
      const exc2 = texExc * 0.82 * stickDrive * coldCryst;
      const exc3 = texExc * 0.68 * stickDrive * coldCryst;

      const s0 = this.modeF[0].stepUnitBP(exc0) * m0Amp * 0.88;
      const s1 = this.modeF[1].stepUnitBP(exc1) * m1Amp * 1.12;
      const s2 = this.modeF[2].stepUnitBP(exc2) * m2Amp * 0.92;
      const s3 = this.modeF[3].stepUnitBP(exc3) * m3Amp * 0.56;
      const sumModes = s0 + s1 + s2 + s3;
      this.modalFb = Math.tanh(sumModes * 1.0) * bEnv;
      outSqueal = this.squealPostLP.stepLP(Math.tanh(sumModes * 1.12)) * Math.max(bEnv, this.seizeRingEnv * 0.18) * 0.9;
    } else {
      this.modalFb *= 0.90;
      if (this.chatterEnv > 1e-5) this.chatterEnv *= this.chatterDec;
      if (this.seizeRingEnv > 1e-5) {
        const ringExc = wn * 0.56 * this.seizeRingEnv;
        outSqueal = this.squealPostLP.stepLP(Math.tanh(this.modeF[0].stepUnitBP(ringExc) * 0.85)) * 0.24 * loadSqrt;
      }
    }

    // Smooth bounded caliper-arrest wheel-lock seizure clunk + dry pad-seize grab (2.5 ms attack -> maxJump << 0.65)
    let outSeize = 0;
    if (this.seizeEnv > 1e-5 || this.seizeAtk > 1e-5 || this.seizeRingEnv > 1e-5) {
      this.seizeAtk += (this.seizeEnv - this.seizeAtk) * this.cSeizeAtk;
      const clunk = this.seizeClunkF.stepUnitBP((pn * 0.74 + wn * 0.26) * this.seizeAtk) * 0.82
        + this.seizeBiteF.stepUnitBP((wn * 0.55 + pn * 0.45) * this.seizeAtk) * 0.46;
      outSeize = Math.tanh(clunk * 0.95) * 0.46 * loadSqrt;
      this.seizeEnv *= this.seizeDec;
      this.seizeRingEnv *= this.seizeRingDec;
    }

    // Sparse delicate C/C titanium-bell thermal cooling ticks (3.0–6.8 kHz) strictly gated on hot post-braking release
    let outCoolTick = 0;
    if (coolTickActive) {
      const tickRate = clamp(3.0 + 4.8 * fade(h, 0.72, 0.98) + 0.04 * sp, 2.4, 9.0);
      this.coolTickPh += tickRate * this.invSr;
      if (this.coolTickPh >= 1) {
        this.coolTickPh -= 0.42 + 1.16 * this.coolTickRng.rand01();
        this.coolTickEnv = Math.max(this.coolTickEnv, 0.58 + 0.42 * this.coolTickRng.rand01());
        const baseTickHz = (3200 + 1600 * this.coolTickRng.rand01()) * dop;
        this.coolTickF.tune(baseTickHz, 8.6);
        this.coolTickF2.tune(clamp(baseTickHz * (1.58 + 0.24 * this.coolTickRng.rand01()), 4800, 7800), 9.4);
      }
    }
    if (this.coolTickEnv > 1e-5) {
      const tickSig = this.coolTickF.stepUnitBP(wn * this.coolTickEnv) * 0.90
        + this.coolTickF2.stepUnitBP(wn * this.coolTickEnv) * 0.46;
      outCoolTick = tickSig * 0.13 * (0.76 + 0.24 * (1 - cock));
      this.coolTickEnv *= this.coolTickDec;
    }

    // -----------------------------------------------------------------------
    // Layer 3b: MGU-K Kinetic Energy-Harvest Envelope State (owned audibly by combustion.js!)
    // Preserve exact mgukEnv telemetry integration with 0.0 audible sine output (ZERO duplicate whistle!).
    // -----------------------------------------------------------------------
    const mgukTgt = engage * fade(rotorSp, 16.0, 30.0) * fade(b, 0.35, 0.68)
      * (0.55 + 0.45 * clamp(decG / 2.2, 0.2, 1.25)) * (1 - 0.50 * film) * loadSqrt;
    this.mgukEnv += (mgukTgt - this.mgukEnv) * (mgukTgt > this.mgukEnv ? this.cBowAtk : this.cBowRel);
    const outMguk = 0.0;

    // -----------------------------------------------------------------------
    // Layer 4: True Low-Speed LuGre Stick-Slip Creep Groan (< 7.2 m/s)
    // Elastic windup -> Stribeck release cycle through 3 caliper structural modes
    // -----------------------------------------------------------------------
    const creepWin = fade(rotorSp, 0.14, 0.88) * (1 - fade(rotorSp, 3.6, 7.2)) * brakeGate;
    let outCreep = 0;
    if (creepWin > 1e-4) {
      // Physical Stribeck stick-slip rate grows smoothly with sliding speed & clamp force
      const slipRate = clamp((6.8 + rotorSp * 2.8 + b * 4.2) * (1 + 0.14 * ouC) * dop, 4.5, 24);
      this.creepStick += slipRate * this.invSr;
      if (this.creepStick >= 1) {
        this.creepStick -= 0.78 + 0.44 * this.grainRng.rand01();
        this.creepSlipEnv = Math.max(this.creepSlipEnv, 0.72 + 0.28 * b);
      }
      this.creepSlipEnv *= this.creepSlipDec;
      const stickRelease = 0.42 + 0.58 * Math.tanh(this.creepSlipEnv * 1.35 + ouC * 0.85);
      const padTex = (pn * 0.76 + wn * 0.24) * (0.58 + 0.42 * this.grainEnv) * stickRelease;
      const g1 = this.groanF1.stepUnitBP(padTex) * 0.88;
      const g2 = this.groanF2.stepUnitBP(padTex) * 0.62;
      const g3 = this.groanF3.stepUnitBP((pn * 0.70 + wn * 0.30) * stickRelease) * 0.16;
      const creepRaw = this.creepHP.stepHP(g1 + g2 + g3);
      outCreep = Math.tanh(creepRaw * 1.05) * creepWin * (0.48 + 0.52 * b) * loadSqrt * 0.66;
    }

    // Subtle dry caliper settle right at final 0 km/h stop (NO loud synth spike!)
    if (this.prevSpeed > 0.35 && speed <= 0.35 && brake > 0.15 && r > 0.25) {
      this.settleEnv = Math.max(this.settleEnv, clamp(brake * 0.48, 0.14, 0.44));
    }
    this.prevSpeed = speed;
    let outSettle = 0;
    if (this.settleEnv > 1e-5) {
      outSettle = (this.groanF1.stepUnitBP(pn * this.settleEnv) * 0.32
        + this.biteMidF.stepUnitBP(wn * this.settleEnv) * 0.18) * 0.36;
      this.settleEnv *= this.settleDec;
    }

    // -----------------------------------------------------------------------
    // Layer 5: Wet Rotor Flash-Steam Boil-Off & Off-Track Gravel/Dirt Pad Grit
    // -----------------------------------------------------------------------
    let outWet = 0;
    if (film > 0.015 && engage > 0.01) {
      const steamInt = engage * film * (0.48 + 0.88 * h) * fade(rotorSp, 2.5, 22) * (0.45 + 0.55 * b);
      const dropRate = clamp(145 + rotorSp * 18 + h * 280, 65, 980);
      this.steamPhase += dropRate * this.invSr;
      if (this.steamPhase >= 1) {
        this.steamPhase -= 0.44 + 1.12 * this.sizzleRng.rand01();
        this.steamDropEnv = Math.max(this.steamDropEnv, 0.48 + 0.52 * this.sizzleRng.rand01());
      }
      this.steamDropEnv *= this.steamDropDec;
      const sizzle = this.steamSizzleF.stepUnitBP((pn * 0.45 + wn * 0.55) * this.steamDropEnv) * 0.44
        + this.steamHissF.stepUnitBP((pn * 0.55 + wn * 0.45) * (0.34 + 0.66 * this.slotPulseEnv)) * 0.18;
      const wipe = this.wetWipeF.stepUnitBP((pn * 0.78 + wn * 0.22) * (0.35 + 0.65 * this.slotPulseEnv)) * 0.44;
      outWet = (sizzle + wipe) * steamInt * 0.82;
    }

    let outGrit = 0;
    const dirtAmt = grit>=0 ? grit : clamp((0.65 - surf) / 0.45, 0, 1);
    if (dirtAmt > 0.05 && movingGate > 0.05 && brakeGate > 0.05) {
      const gritRate = clamp(18 + rotorSp * 2.4, 10, 120);
      this.gritPhase += gritRate * this.invSr;
      if (this.gritPhase >= 1) {
        this.gritPhase -= 0.4 + 1.2 * this.gritRng.rand01();
        this.gritEnv = Math.max(this.gritEnv, 0.45 + 0.55 * this.gritRng.rand01());
      }
      this.gritEnv *= this.gritDec;
      outGrit = this.gritF.stepUnitBP(wn * this.gritEnv) * dirtAmt * brakeGate * movingGate * 0.42;
    }

    // -----------------------------------------------------------------------
    // Front-pad vibration and pressure release are different phenomena.
    // A pedal guard issues one command for the whole car. Use its stroke
    // counter in both channels, with local filtering and suspension load.
    const realStroke=stroke>=0;
    const valve=pressure>.001 && absEn>.5 && speed>2.5;
    const edge=valve && (realStroke ? stroke!==this.lastStroke : !this.valve);
    this.lastStroke=stroke;
    this.valve=valve;
    let hydraulic=0;
    if (edge) {
      this.absPulseEnv=.48+.52*pressure;
      this.valveCount++;
      this.absPhase=0;
    }
    // Legacy assist captures contain one intervention bit without the
    // pressure trace. They only drive this fallback while the bit is high.
    if(valve && !realStroke) {
      this.absPhase+=(12.5+4*pressure)*this.invSr;
      if (this.absPhase>=1) {
        this.absPhase-=1;
        this.absPulseEnv=.41+.59*pressure;
        this.valveCount++;
      }
    }
    if(this.absPulseEnv>1e-6 && absEn>.5) {
      this.absPulseEnv*=valve?this.absPulseDec:this.absFastDec;
      const moving=fade(speed,2.5,10);
      const base=moving*(.58+.42*Math.min(1,loadSqrt))*(.78+.46*cock);
      const body=this.absBodyF.stepUnitBP(pn*this.absPulseEnv)*1.66;
      const click=this.absValveF.stepUnitBP(wn*this.absPulseEnv*this.absPulseEnv)*.44;
      hydraulic=(body+click)*base*(rear?.79:1);
    } else this.absPulseEnv=0;
    // A pressure release briefly unloads pad contact. Keep the valve
    // click corroborative and let the driver hear the interruption.
    const absDuck=1-.49*this.absPulseEnv;
    const outAbs=.71*hydraulic;

    const sum = outBite + (outFriction + outSqueal) * absDuck + outSeize + outCoolTick + outMguk + outCreep + outSettle + outWet + outGrit + outAbs;

    const dcOut = sum - this.dcPrevX + this.dcR * this.dcPrevY;
    this.dcPrevX = sum;
    this.dcPrevY = dcOut;
    return dcOut;
  }
}

export class BrakeSynth {
  constructor(sampleRate = 48000) {
    const sr = Number.isFinite(sampleRate) && sampleRate >= 8000 && sampleRate <= 192000 ? sampleRate : 48000;
    this.sr = sr;
    this.left = new BrakeCorner(sr, -1);
    this.right = new BrakeCorner(sr, +1);

    this.rearLP = new SVF(sr, 480, 0.707);
    this.rearNoise = new SRNoise(0x7c4b3915, sr);
    this.rearBarkF = new SVF(sr, 680, 2.35);
    this.rearGroanF = new SVF(sr, 178, 1.95);
    this.rearLockS = 0;
    this.rearLockPrev = 0;
    this.rearSnatchEnv = 0;
    this.cRearLock = expCoeff(0.012, sr);
    this.rearSnatchDec = Math.exp(-1 / (0.018 * sr));
    this.chaseHPL = new SVF(sr, 76, 0.707);
    this.chaseHPR = new SVF(sr, 76, 0.707);
    this.tubResL = new SVF(sr, 198, 1.32);
    this.tubResR = new SVF(sr, 214, 1.32);
    this.outL = new SVF(sr, 12200, 0.707);
    this.outR = new SVF(sr, 12200, 0.707);

    this.tuneCounter = 0;
    this.tuneMask = 63;
    this._cockpitPrev = -1;
    this._wetPrev = -1;
    this.sampleCount = 0;
  }

  flush() {
    this.left.flush(); this.right.flush();
    this.rearLP.flush();
    this.rearNoise.flush();
    this.rearBarkF.flush();
    this.rearGroanF.flush();
    if (this.rearSnatchEnv < 1e-12) this.rearSnatchEnv = 0;
    if (this.rearLockS < 1e-12) this.rearLockS = 0;
    this.chaseHPL.flush(); this.chaseHPR.flush();
    this.tubResL.flush(); this.tubResR.flush();
    this.outL.flush(); this.outR.flush();
  }

  render(outL, outR, p) {
    const n = outL.length;
    const mono = outL === outR;
    const brakeA = p?.brake, speedA = p?.speed;
    const rollLA = p?.rollL, rollRA = p?.rollR;
    const loadLA = p?.loadL, loadRA = p?.loadR;
    const heatLA = p?.heatL, heatRA = p?.heatR;
    const preLA = p?.preLockL, preRA = p?.preLockR;
    const wetA = p?.wetness, surfA = p?.surface;
    const cockA = p?.cockpit, dopA = p?.doppler;
    const bumpLA = p?.bumpL, bumpRA = p?.bumpR;
    const decelA = p?.decel, steerA = p?.steer;
    const absEnA = p?.absEnabled, rearLkA = p?.rearLock;
    const pressureA=p?.absRelief, strokeA=p?.absStroke, axleA=p?.absAxle;
    // k-rate inputs. -1 keeps older recordings and callers on the
    // speed/roll and aggregate-surface fallback.
    const missing=Math.round(clamp(finite(p?.missing?.[0],0),0,3));
    const measured=p?.measuredLoad?.[0]>.5;
    const rate=finite(p?.travelRate?.[0],-1);
    const omegaL=clamp(finite(p?.omegaL?.[0],-1),-1,780);
    const omegaR=clamp(finite(p?.omegaR?.[0],-1),-1,780);
    const gritL=clamp(finite(p?.gritL?.[0],-1),-1,1);
    const gritR=clamp(finite(p?.gritR?.[0],-1),-1,1);

    for (let i = 0; i < n; i++) {
      const b = clamp(finite(brakeA ? (brakeA.length === 1 ? brakeA[0] : brakeA[i]) : 0, 0), 0, 1);
      const sp = clamp(finite(speedA ? (speedA.length === 1 ? speedA[0] : speedA[i]) : 0, 0), 0, 150);
      const rL = clamp(finite(rollLA ? (rollLA.length === 1 ? rollLA[0] : rollLA[i]) : 1, 1), 0, 1);
      const rR = clamp(finite(rollRA ? (rollRA.length === 1 ? rollRA[0] : rollRA[i]) : 1, 1), 0, 1);
      const lL = clamp(finite(loadLA ? (loadLA.length === 1 ? loadLA[0] : loadLA[i]) : 1, 1), 0, 1.5);
      const lR = clamp(finite(loadRA ? (loadRA.length === 1 ? loadRA[0] : loadRA[i]) : 1, 1), 0, 1.5);
      const hL = clamp(finite(heatLA ? (heatLA.length === 1 ? heatLA[0] : heatLA[i]) : 0.25, 0.25), 0, 1);
      const hR = clamp(finite(heatRA ? (heatRA.length === 1 ? heatRA[0] : heatRA[i]) : 0.25, 0.25), 0, 1);
      const pL = clamp(finite(preLA ? (preLA.length === 1 ? preLA[0] : preLA[i]) : 0, 0), 0, 1);
      const pR = clamp(finite(preRA ? (preRA.length === 1 ? preRA[0] : preRA[i]) : 0, 0), 0, 1);
      const wet = clamp(finite(wetA ? (wetA.length === 1 ? wetA[0] : wetA[i]) : 0, 0), 0, 1);
      const surf = clamp(finite(surfA ? (surfA.length === 1 ? surfA[0] : surfA[i]) : 1, 1), 0, 1);
      const cock = clamp(finite(cockA ? (cockA.length === 1 ? cockA[0] : cockA[i]) : 0, 0), 0, 1);
      const dop = clamp(finite(dopA ? (dopA.length === 1 ? dopA[0] : dopA[i]) : 1, 1), 0.5, 1.8);
      const bmpL = clamp(finite(bumpLA ? (bumpLA.length === 1 ? bumpLA[0] : bumpLA[i]) : 0, 0), -5, 5);
      const bmpR = clamp(finite(bumpRA ? (bumpRA.length === 1 ? bumpRA[0] : bumpRA[i]) : 0, 0), -5, 5);
      const dec = clamp(finite(decelA ? (decelA.length === 1 ? decelA[0] : decelA[i]) : 0, 0), 0, 4);
      const str = clamp(finite(steerA ? (steerA.length === 1 ? steerA[0] : steerA[i]) : 0, 0), -1, 1);
      const absEn = clamp(finite(absEnA ? (absEnA.length === 1 ? absEnA[0] : absEnA[i]) : 1, 1), 0, 1);
      const pressure=clamp(finite(pressureA?.[pressureA.length===1?0:i],0),0,1);
      const stroke=Math.round(clamp(finite(strokeA?.[strokeA.length===1?0:i],-1),-1,65535));
      const rear=axleA?.[axleA.length===1?0:i]===2;
      const rearLk = clamp(finite(rearLkA ? (rearLkA.length === 1 ? rearLkA[0] : rearLkA[i]) : 0, 0), 0, 1);

      if ((this.tuneCounter++ & this.tuneMask) === 0 &&
          (Math.abs(cock - this._cockpitPrev) > 0.01 || Math.abs(wet - this._wetPrev) > 0.01)) {
        this._cockpitPrev = cock;
        this._wetPrev = wet;
        const cut = (12200 * Math.pow(2550 / 12200, cock)) * (1 + 1.65 * wet * cock);
        this.outL.tune(cut, 0.707);
        this.outR.tune(cut, 0.707);
      }

      const travel=rate>0?clamp(rate,.05,3.5):dop;
      const leftGone=missing&1,rightGone=missing&2;
      const a=this.left.step(leftGone?0:b, leftGone?0:sp, rL, lL, hL, pL, wet, gritL<0?surf:1-.75*gritL, cock, dop, bmpL, dec, str, absEn, leftGone?0:pressure, stroke, rear, leftGone?0:omegaL,gritL,measured,travel);
      const d=this.right.step(rightGone?0:b, rightGone?0:sp, rR, lR, hR, pR, wet, gritR<0?surf:1-.75*gritR, cock, dop, bmpR, dec, str, absEn, rightGone?0:pressure, stroke, rear, rightGone?0:omegaR,gritR,measured,travel);
      const rawL=leftGone?0:a,rawR=rightGone?0:d;

      // Distinct rear-axle brake lockup / handbrake caliper snatch & dry bark (exact 0 when rearLock === 0)
      let rearBark = 0;
      if (rearLk > 0.005 || this.rearLockS > 1e-4 || this.rearSnatchEnv > 1e-5) {
        this.rearLockS += (rearLk - this.rearLockS) * this.cRearLock;
        const dRear = rearLk - this.rearLockPrev;
        this.rearLockPrev = rearLk;
        const moveRear = fade(sp, 0.6, 8.0);
        if (dRear > 0.08 && sp > 1.2) {
          this.rearSnatchEnv = Math.max(this.rearSnatchEnv, clamp(dRear * 2.4, 0.2, 1.0) * moveRear);
        }
        this.rearSnatchEnv *= this.rearSnatchDec;
        if (moveRear > 1e-4 || this.rearSnatchEnv > 1e-5) {
          this.rearNoise.step();
          const rnW = this.rearNoise.white;
          const rnP = this.rearNoise.pink;
          const barkSig = this.rearBarkF.stepUnitBP((rnW * 0.55 + rnP * 0.45) * (0.55 * this.rearLockS + 0.85 * this.rearSnatchEnv)) * 0.62;
          const groanSig = this.rearGroanF.stepUnitBP(rnP * (0.72 * this.rearLockS + 0.50 * this.rearSnatchEnv)) * 0.54;
          rearBark = Math.tanh((barkSig + groanSig) * 1.15) * moveRear * (0.42 + 0.28 * cock) * (0.65 + 0.35 * surf);
        }
      } else {
        this.rearLockPrev = 0;
      }

      const rearWarm = this.rearLP.stepLP((rawL + rawR) * 0.5) * 0.07 + rearBark;
      const mixL = rawL * 0.93 + rawR * 0.07 + rearWarm;
      const mixR = rawR * 0.93 + rawL * 0.07 + rearWarm;

      const hpL = this.chaseHPL.stepHP(mixL);
      const hpR = this.chaseHPR.stepHP(mixR);
      const tubL = this.tubResL.stepUnitBP(mixL) * 0.38;
      const tubR = this.tubResR.stepUnitBP(mixR) * 0.38;

      const voicedL = (1 - cock) * hpL + cock * (mixL + tubL);
      const voicedR = (1 - cock) * hpR + cock * (mixR + tubR);

      const yL = this.outL.stepLP(Math.tanh(voicedL * 0.74) * 1.04);
      const yR = this.outR.stepLP(Math.tanh(voicedR * 0.74) * 1.04);

      if (mono) {
        outL[i] = 0.5 * (yL + yR);
      } else {
        outL[i] = yL;
        outR[i] = yR;
      }

      if ((++this.sampleCount & 127) === 0) this.flush();
    }
  }
}

if (typeof registerProcessor === "function") {
  registerProcessor("ar01-brakes", class extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        { name: "brake", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "speed", defaultValue: 0, minValue: 0, maxValue: 150, automationRate: "k-rate" },
        ...["omegaL","omegaR"].map(name=>({name,defaultValue:-1,minValue:-1,maxValue:780,automationRate:"k-rate"})),
        ...["gritL","gritR"].map(name=>({name,defaultValue:-1,minValue:-1,maxValue:1,automationRate:"k-rate"})),
        {name:"missing",defaultValue:0,minValue:0,maxValue:3,automationRate:"k-rate"},
        {name:"measuredLoad",defaultValue:0,minValue:0,maxValue:1,automationRate:"k-rate"},
        {name:"travelRate",defaultValue:-1,minValue:-1,maxValue:3.5,automationRate:"k-rate"},
        { name: "rollL", defaultValue: 1, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "rollR", defaultValue: 1, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "loadL", defaultValue: 1, minValue: 0, maxValue: 1.5, automationRate: "k-rate" },
        { name: "loadR", defaultValue: 1, minValue: 0, maxValue: 1.5, automationRate: "k-rate" },
        { name: "heatL", defaultValue: 0.25, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "heatR", defaultValue: 0.25, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "preLockL", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "preLockR", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "wetness", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "surface", defaultValue: 1, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "cockpit", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "doppler", defaultValue: 1, minValue: 0.5, maxValue: 1.8, automationRate: "k-rate" },
        { name: "bumpL", defaultValue: 0, minValue: -5, maxValue: 5, automationRate: "k-rate" },
        { name: "bumpR", defaultValue: 0, minValue: -5, maxValue: 5, automationRate: "k-rate" },
        { name: "decel", defaultValue: 0, minValue: 0, maxValue: 4, automationRate: "k-rate" },
        { name: "steer", defaultValue: 0, minValue: -1, maxValue: 1, automationRate: "k-rate" },
        { name: "absRelief", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "absStroke", defaultValue: -1, minValue: -1, maxValue: 65535, automationRate: "k-rate" },
        { name: "absAxle", defaultValue: 0, minValue: 0, maxValue: 2, automationRate: "k-rate" },
        { name: "absEnabled", defaultValue: 1, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "rearLock", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
      ];
    }

    low = new LowRate(sampleRate, 2);
    synth = new BrakeSynth(this.low.rate);
    raw = {};

    process(_, outputs, params) {
      const out = outputs[0], { low, raw } = this;
      if (!out || out.length === 0) return true;
      const m = low.need(out[0].length), x = low.inputs(m);
      for (const k in params) raw[k] = params[k];
      raw.brake = low.param(params.brake, m);
      this.synth.render(x[0], x[1], raw);
      low.output(out, m);
      return true;
    }
  });
}
