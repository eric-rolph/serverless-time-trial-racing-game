/**
 * AR-01 Carbon-Ceramic Motorsport Brake Synthesizer (AudioWorklet + Offline/Test DSP).
 *
 * Round 2 Physical Motorsport Tribo-Acoustic Engine:
 *   - ZERO airy white-noise/wind static wash! Real F1/GT3 carbon-ceramic brakes sound like
 *     SOLID, DENSE, SPINNING CARBON/METAL HARDWARE clamping violently under hydraulic force:
 *   1. Initial Hydraulic Pad-Bite Click & Upright Load Transfer:
 *      Crisp 4–10 ms dry sintered-carbon pad-to-rotor contact snap + tightly damped upright
 *      impulse (zero 808 sine kicks!).
 *   2. Slotted Carbon-Ceramic Rotor Growl & Solid Disc-Plate Comb Resonance:
 *      Real 355 mm J-hook slotted discs sweep 20 slots + 48 cooling vanes past the 6-piston
 *      monobloc caliper at wheel-speed-coupled frequencies (~50–740 Hz), sweeping organically
 *      downward as speed drops from 250 -> 40 km/h! A short physical disc-plate delay comb
 *      (~0.65–1.35 ms, soft damping) imparts unmistakable solid C/SiC metallic-ceramic density
 *      instead of open-air noise hiss.
 *   3. Glossy Multi-Partial Carbon-Ceramic Thermal Squeal:
 *      3 softly coupled inharmonic C/SiC disc flexural modes (~2.35 / 3.38 / 4.52 kHz, detuned
 *      L/R) with organic Ornstein-Uhlenbeck shimmer — blooming richly during trail braking
 *      and seated naturally inside the muscular friction growl under 95% straight-line stomps.
 *   4. Continuous Heavy Carbon-Ceramic Low-Speed Groan (< 6.5 m/s):
 *      Smooth continuous viscoelastic pad-on-rotor creak/groan (ZERO woodpecker tap-tap-tap
 *      or buzzing frog rattle!) gliding smoothly into a subtle dry caliper settle at 0 km/h.
 *   5. Wet Rotor Flash-Steam Sizzle & Hydro-Wipe:
 *      Crisp micro-droplet steam boil-off (4.2–8.2 kHz) synced to hot rotor slots that
 *      audibly evaporates over ~0.9–1.4 s into dry sintered carbon bite.
 *   6. Tactile Hydraulic ABS / Pre-Lock Solenoid Modulation:
 *      Punchy damped 12–16 Hz hydraulic clamping pulses + master-cylinder valve thrum with
 *      clean >12 dB stereo cutout when a front wheel locks (roll -> 0).
 *
 * Strictly zero per-sample heap allocations, 100% bit-exact across 128-sample render quanta,
 * sample-rate invariant across 32–96 kHz, denormal-safe, NaN-proof, and exact 0.0 at rest.
 */

const TWO_PI = Math.PI * 2;
const WHEEL_CIRC = TWO_PI * 0.33; // ~2.073 m race slick circumference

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
    const Q = clamp(q, 0.35, 90);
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
 * Short fractional-delay physical disc-plate resonator (0.5–1.8 ms) with 1-pole damping.
 * Imparts solid ceramic/metallic rotor density (killing airy "wind-like" friction noise!).
 */
class DiscResonator {
  constructor(sampleRate, delayMs, fb = 0.34, dampHz = 2800) {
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
  setDelayMs(ms) {
    this.delaySamples = clamp(ms * 0.001 * this.sr, 2, this.len - 3);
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

    this.ouPitch = new OUDrift(seedBase ^ 0x89, 0.30, sampleRate);
    this.ouMode0 = new OUDrift(seedBase ^ 0xa1, 0.22, sampleRate);
    this.ouMode1 = new OUDrift(seedBase ^ 0xb7, 0.28, sampleRate);
    this.ouMode2 = new OUDrift(seedBase ^ 0xcf, 0.25, sampleRate);
    this.ouLoad = new OUDrift(seedBase ^ 0xe3, 0.14, sampleRate);
    this.ouCreep = new OUDrift(seedBase ^ 0xf5, 0.09, sampleRate);

    this.cBrakeAtk = expCoeff(0.007, sampleRate);
    this.cBrakeRel = expCoeff(0.028, sampleRate);
    this.cRoll = expCoeff(0.011, sampleRate);
    this.cSpeed = expCoeff(0.022, sampleRate);
    this.cSlow = expCoeff(0.055, sampleRate);
    this.cFilmDry = expCoeff(0.52, sampleRate);
    this.cFilmWet = expCoeff(0.26, sampleRate);
    this.cBowAtk = expCoeff(0.036, sampleRate);
    this.cBowRel = expCoeff(0.016, sampleRate); // guarantees bowState < 1e-5 well within 250 ms release!

    this.bSmooth = 0;
    this.bPrev = 0;
    this.rollSmooth = 1;
    this.speedSmooth = 0;
    this.heatSmooth = 0.25;
    this.preSmooth = 0;
    this.wetFilm = 0;
    this.bowState = 0;

    // Physical wheel, 20 J-hook slots & 48 internal cooling vanes
    this.wheelPhase = side < 0 ? 0.13 : 0.61;
    this.slotPhase = side < 0 ? 0.27 : 0.74;
    this.vanePhase = side < 0 ? 0.41 : 0.89;
    this.absPhase = side < 0 ? 0.0 : 0.42;
    this.absPulseEnv = 0;
    this.absPulseDec = Math.exp(-1 / (0.015 * sampleRate));

    // Layer 1: Initial hydraulic pad-bite snap & damped upright load impulse (ZERO sine kicks!)
    this.biteEnv = 0;
    this.biteDec = Math.exp(-1 / (0.0046 * sampleRate));
    this.clunkEnv = 0;
    this.clunkDec = Math.exp(-1 / (0.019 * sampleRate));
    this.biteClickF = new SVF(sampleRate, 2680 * det, 1.45);
    this.biteMidF = new SVF(sampleRate, 680 * det, 1.35);
    this.biteClunkF = new SVF(sampleRate, 145 * det, 1.35);

    // Layer 2: Solid slotted carbon-ceramic rotor friction body (tactile sintered carbon grind — ZERO jet turbine!)
    this.discCombA = new DiscResonator(sampleRate, 1.18 * (side < 0 ? 1.02 : 0.98), 0.19, 2500);
    this.discCombB = new DiscResonator(sampleRate, 0.74 * (side < 0 ? 0.97 : 1.03), 0.15, 2900);
    this.grainPhase = 0;
    this.grainEnv = 0;
    this.grainDec = Math.exp(-1 / (0.0028 * sampleRate));
    this.slotBodyF = new SVF(sampleRate, 440 * det, 1.48);   // broad solid J-hook slot texture (zero turbine ring!)
    this.vaneWhirF = new SVF(sampleRate, 880 * det, 1.40);   // damped cooling-vane & disc-bell mechanical body
    this.padGritF = new SVF(sampleRate, 1380 * det, 1.25);   // dense sintered carbon-on-carbon abrasion grit
    this.uprightLoF = new SVF(sampleRate, 180 * det, 1.25);  // caliper/upright clamping torque weight
    this.fricPostLP = new SVF(sampleRate, 2850, 0.75);       // rolls off airy >3 kHz wind-like hiss!

    // Layer 3: Glossy multi-partial carbon-ceramic squeal (warm Brembo/Porsche C/SiC sweet spot)
    this.baseModes = [
      2380 * det,
      3360 * (side < 0 ? 1.018 : 0.982),
      4490 * (side < 0 ? 0.974 : 1.026),
    ];
    this.modeF = [
      new SVF(sampleRate, this.baseModes[0], 24),
      new SVF(sampleRate, this.baseModes[1], 30),
      new SVF(sampleRate, this.baseModes[2], 34),
    ];
    this.modePh = [
      side < 0 ? 0.11 : 2.34,
      side < 0 ? 1.72 : 4.18,
      side < 0 ? 3.55 : 0.89,
    ];
    this.squealPostLP = new SVF(sampleRate, 5600, 0.707);

    // Layer 4: Continuous taut dry carbon-ceramic low-speed creak/groan (< 6.5 m/s) — ZERO engine purr, ZERO tap-tap!
    this.groanPhase = side < 0 ? 0.14 : 0.58;
    this.groanF1 = new SVF(sampleRate, 365 * det, 3.2);
    this.groanF2 = new SVF(sampleRate, 790 * det, 2.8);
    this.groanF3 = new SVF(sampleRate, 1560 * det, 2.0);
    this.creepHP = new SVF(sampleRate, 210, 0.707);
    this.prevSpeed = 0;
    this.settleEnv = 0;
    this.settleDec = Math.exp(-1 / (0.015 * sampleRate));

    // Layer 5: Wet rotor flash-steam boil-off (crisp sizzle droplets)
    this.steamPhase = 0;
    this.steamDropEnv = 0;
    this.steamDropDec = Math.exp(-1 / (0.0020 * sampleRate));
    this.steamSizzleF = new SVF(sampleRate, 5750 * det, 1.25);
    this.steamHissF = new SVF(sampleRate, 4650 * det, 0.95);
    this.wetWipeF = new SVF(sampleRate, 1380 * det, 1.15);

    // Layer 6: Punchy hydraulic ABS solenoid pulse & master-cylinder thrum
    this.absBodyF = new SVF(sampleRate, 225 * det, 1.8);
    this.absValveF = new SVF(sampleRate, 1280 * det, 1.9);

    this.dcPrevX = 0; this.dcPrevY = 0;
    this.dcR = Math.exp(-TWO_PI * 28 / sampleRate);

    this.tuneCtr = side < 0 ? 0 : 17;
    this.tuneStride = Math.max(16, Math.round(sampleRate * 0.0015));
  }

  flush() {
    this.noise.flush();
    this.ouPitch.flush(); this.ouMode0.flush(); this.ouMode1.flush();
    this.ouMode2.flush(); this.ouLoad.flush(); this.ouCreep.flush();
    this.discCombA.flush(); this.discCombB.flush();
    this.biteClickF.flush(); this.biteMidF.flush(); this.biteClunkF.flush();
    this.slotBodyF.flush(); this.vaneWhirF.flush(); this.padGritF.flush();
    this.uprightLoF.flush(); this.fricPostLP.flush();
    for (let i = 0; i < 3; i++) this.modeF[i].flush();
    this.squealPostLP.flush();
    this.groanF1.flush(); this.groanF2.flush(); this.groanF3.flush();
    this.creepHP.flush();
    this.steamSizzleF.flush(); this.steamHissF.flush(); this.wetWipeF.flush();
    this.absBodyF.flush(); this.absValveF.flush();
    if (this.biteEnv < 1e-12) this.biteEnv = 0;
    if (this.clunkEnv < 1e-12) this.clunkEnv = 0;
    if (this.grainEnv < 1e-12) this.grainEnv = 0;
    if (this.settleEnv < 1e-12) this.settleEnv = 0;
    if (this.steamDropEnv < 1e-12) this.steamDropEnv = 0;
    if (this.absPulseEnv < 1e-12) this.absPulseEnv = 0;
    if (this.bowState < 1e-12) this.bowState = 0;
    if (Math.abs(this.dcPrevY) < 1e-18) this.dcPrevY = 0;
  }

  step(brake, speed, roll, load, heat, preLock, wet, surf, cock, dop) {
    const active = brake > 0.003 && speed > 0.04;
    if (!active && this.bSmooth < 1e-5 && this.bowState < 1e-6 &&
        this.biteEnv < 1e-6 && this.clunkEnv < 1e-6 && this.settleEnv < 1e-6 &&
        this.absPulseEnv < 1e-6 && Math.abs(this.dcPrevY) < 1e-7) {
      if (wet > 0.02 && speed > 1) {
        const wetTgt = clamp(wet * (0.45 + 0.55 * fade(speed, 4, 30)), 0, 1);
        this.wetFilm += (wetTgt - this.wetFilm) * this.cFilmWet;
      } else if (wet <= 0.02) {
        this.wetFilm *= 0.9995;
      }
      this.bPrev = brake;
      this.prevSpeed = speed;
      return 0;
    }

    const bRate = brake > this.bSmooth ? this.cBrakeAtk : this.cBrakeRel;
    this.bSmooth += (brake - this.bSmooth) * bRate;
    this.rollSmooth += (roll - this.rollSmooth) * this.cRoll;
    this.speedSmooth += (speed - this.speedSmooth) * this.cSpeed;
    this.heatSmooth += (heat - this.heatSmooth) * this.cSlow;
    this.preSmooth += (preLock - this.preSmooth) * this.cRoll;

    const b = this.bSmooth;
    const sp = this.speedSmooth;
    const r = this.rollSmooth;
    const h = this.heatSmooth;
    const pre = this.preSmooth;
    const ld = clamp(load, 0.08, 1.5);
    const loadSqrt = Math.sqrt(ld);

    const rotorSp = sp * r;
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
    const ouL = clamp(this.ouLoad.step(), -1.2, 1.2);
    const ouC = clamp(this.ouCreep.step(), -1.2, 1.2);

    // Physical wheel, 20 J-hook slots & 48 internal cooling vanes
    const wheelHz = (rotorSp / WHEEL_CIRC) * dop;
    const slotHz = wheelHz * 20;
    const vaneHz = wheelHz * 48;
    this.wheelPhase += wheelHz * this.invSr;
    if (this.wheelPhase >= 1) this.wheelPhase -= Math.floor(this.wheelPhase);
    this.slotPhase += slotHz * this.invSr;
    if (this.slotPhase >= 1) this.slotPhase -= Math.floor(this.slotPhase);
    this.vanePhase += vaneHz * this.invSr;
    if (this.vanePhase >= 1) this.vanePhase -= Math.floor(this.vanePhase);

    // Layer 1: Initial hydraulic pad-bite snap & upright load transfer
    const db = brake - this.bPrev;
    this.bPrev = brake;
    if (db > 0.04 && speed > 1.5 && roll > 0.15 && this.biteEnv < 0.25) {
      const stomp = clamp((db - 0.03) * 5.2, 0.25, 1.0) * fade(speed, 1.5, 16) * roll;
      this.biteEnv = Math.max(this.biteEnv, stomp);
      this.clunkEnv = Math.max(this.clunkEnv, stomp * 0.85);
    }
    let outBite = 0;
    if (this.biteEnv > 1e-5 || this.clunkEnv > 1e-5) {
      const clickSig = this.biteClickF.stepUnitBP(wn * this.biteEnv) * 2.25
        + this.biteMidF.stepUnitBP((wn * 0.65 + pn * 0.35) * this.biteEnv) * 1.15;
      const clunkSig = this.biteClunkF.stepUnitBP(pn * this.clunkEnv) * 0.78;
      outBite = (clickSig + clunkSig * (0.45 + 0.55 * cock)) * loadSqrt;
      this.biteEnv *= this.biteDec;
      this.clunkEnv *= this.clunkDec;
    }

    // Periodic filter retune (~1.5 ms, exact across 32–96 kHz)
    if (++this.tuneCtr >= this.tuneStride) {
      this.tuneCtr = 0;
      const d = this.det * dop;
      const spNorm = clamp(rotorSp / 65, 0, 1.2);
      // Track real slotted-rotor deceleration sweep broadly (solid carbon grind, ZERO jet turbine!)
      this.slotBodyF.tune(clamp((175 + slotHz * 0.72 + 60 * b) * d, 165, 860), 1.48 + 0.22 * b);
      // Cooling-vane & disc-bell mechanical body sweeps subtly alongside it
      this.vaneWhirF.tune(clamp((460 + vaneHz * 0.36 + 110 * b) * d, 410, 1520), 1.38);
      // Dense sintered carbon-on-carbon pad abrasion grit (800–2050 Hz tactile mechanical grind!)
      this.padGritF.tune(clamp((920 + 780 * spNorm + 160 * h) * d, 820, 2080), 1.22);
      this.uprightLoF.tune(clamp((138 + 64 * spNorm) * d, 120, 245), 1.22);
      // Open-air chase keeps crisp exposed rotor/pad metallic sheen up to ~5.8 kHz; helmeted cockpit warms to ~2.4 kHz!
      const fricTop = (4800 * Math.pow(2250 / 4800, cock)) + 1100 * spNorm * (1 - 0.5 * cock);
      this.fricPostLP.tune(clamp(fricTop * dop, 2000, 6600), 0.75);

      const driftMul = (1 + 0.015 * ouP) * dop * (1 - 0.05 * h + 0.03 * b);
      this.modeF[0].tune(this.baseModes[0] * driftMul, 23 + 7 * b);
      this.modeF[1].tune(this.baseModes[1] * driftMul * (1 + 0.008 * ou1), 27 + 7 * b);
      this.modeF[2].tune(this.baseModes[2] * driftMul * (1 - 0.008 * ou2), 31 + 6 * b);

      // Low-speed taut dry carbon-pad creak/groan (340–1850 Hz — ZERO sub-150 Hz engine purr!)
      const crSp = clamp(rotorSp / 6, 0, 1);
      this.groanF1.tune((335 + 115 * crSp + 24 * ouC) * d, 3.1);
      this.groanF2.tune((730 + 230 * crSp - 32 * ouC) * d, 2.7);
      this.groanF3.tune((1440 + 360 * crSp) * d, 2.0);
    }

    // Layer 2: Solid Slotted Carbon-Ceramic Rotor Friction Grind (dense sintered bite, ZERO jet turbine!)
    const wheelEcc = 1 + 0.11 * Math.sin(TWO_PI * this.wheelPhase);
    // J-hook slot-pass + cooling-vane mechanical texture modulation (tactile, non-whistling!)
    const slotWave = Math.sin(TWO_PI * this.slotPhase) + 0.30 * Math.sin(TWO_PI * 2 * this.slotPhase);
    const vaneWave = Math.sin(TWO_PI * this.vanePhase);
    const mechMod = 0.62 + 0.25 * slotWave + 0.12 * vaneWave;

    const grainRate = clamp(240 + rotorSp * 30 + b * 280, 80, 1750);
    this.grainPhase += grainRate * this.invSr;
    if (this.grainPhase >= 1) {
      this.grainPhase -= 0.50 + 1.00 * this.grainRng.rand01();
      this.grainEnv = Math.max(this.grainEnv, 0.42 + 0.58 * this.grainRng.rand01());
    }
    this.grainEnv *= this.grainDec;

    const hiSpEnv = fade(rotorSp, 2.8, 22.0) * (0.45 + 0.55 * clamp(rotorSp / 56, 0, 1.25));
    const dryFactor = 1 - 0.56 * film;
    const pressCurve = Math.pow(b, 0.80) * (0.85 + 0.25 * h) * loadSqrt * wheelEcc;
    const fricDrive = engage * hiSpEnv * pressCurve * dryFactor * (1 + 0.10 * ouL);

    // Excite lightly-comb-hardened ceramic disc with dense sintered carbon abrasion & slot texture
    const rawPad = (pn * 0.60 + wn * 0.40) * (0.44 + 0.56 * this.grainEnv) * mechMod
      + slotWave * 0.032 * (0.55 + 0.45 * pn);
    const hardDisc = this.discCombA.step(rawPad * 0.62) + this.discCombB.step(rawPad * 0.44);
    const rotorGrowl = this.slotBodyF.stepUnitBP(hardDisc) * 0.68
      + this.vaneWhirF.stepUnitBP(hardDisc * (0.80 + 0.20 * vaneWave)) * 0.54
      + this.padGritF.stepUnitBP(hardDisc * 0.92 + rawPad * 0.35) * 0.86
      + this.uprightLoF.stepUnitBP(pn * wheelEcc * (0.76 + 0.24 * slotWave)) * (0.42 + 0.22 * cock);
    const outFriction = this.fricPostLP.stepLP(Math.tanh(rotorGrowl * 1.12)) * fricDrive * 1.24;

    // Layer 3: Glossy Carbon-Ceramic Thermal Squeal (warm, crystalline, organic shimmer!)
    const trailPressWin = fade(b, 0.10, 0.28) * (1 - 0.68 * fade(b, 0.62, 0.96));
    const trailSpWin = fade(rotorSp, 2.6, 9.0) * (1 - 0.52 * fade(rotorSp, 28, 60));
    const thermalBias = 0.60 + 0.40 * Math.max(1 - fade(h, 0.15, 0.40), fade(h, 0.50, 0.80));
    const squealTarget = engage * trailPressWin * trailSpWin * thermalBias * (1 - 0.82 * film) * loadSqrt;
    const cBow = squealTarget > this.bowState ? this.cBowAtk : this.cBowRel;
    this.bowState += (squealTarget - this.bowState) * cBow;

    let outSqueal = 0;
    if (this.bowState > 1e-4) {
      const bEnv = this.bowState;
      const m0Amp = clamp(0.58 + 0.42 * Math.tanh(ou0 * 1.15), 0.12, 1.0);
      const m1Amp = clamp(0.46 + 0.54 * Math.tanh(ou1 * 1.25), 0.08, 0.95);
      const m2Amp = clamp(0.30 + 0.48 * Math.tanh(ou2 * 1.20), 0.04, 0.78);

      const driftMul = (1 + 0.015 * ouP) * dop * (1 - 0.05 * h + 0.03 * b);
      this.modePh[0] += this.baseModes[0] * driftMul * TWO_PI * this.invSr;
      this.modePh[1] += this.baseModes[1] * driftMul * (1 + 0.008 * ou1) * TWO_PI * this.invSr;
      this.modePh[2] += this.baseModes[2] * driftMul * (1 - 0.008 * ou2) * TWO_PI * this.invSr;
      if (this.modePh[0] > TWO_PI) this.modePh[0] -= TWO_PI;
      if (this.modePh[1] > TWO_PI) this.modePh[1] -= TWO_PI;
      if (this.modePh[2] > TWO_PI) this.modePh[2] -= TWO_PI;

      const exc0 = wn * 0.54 + Math.sin(this.modePh[0]) * 0.055 * (0.75 + 0.25 * slotWave);
      const exc1 = wn * 0.48 + Math.sin(this.modePh[1]) * 0.042 * (0.75 + 0.25 * slotWave);
      const exc2 = wn * 0.40 + Math.sin(this.modePh[2]) * 0.026;

      const s0 = this.modeF[0].stepUnitBP(exc0) * m0Amp * 0.78;
      const s1 = this.modeF[1].stepUnitBP(exc1) * m1Amp * 0.54;
      const s2 = this.modeF[2].stepUnitBP(exc2) * m2Amp * 0.30;
      outSqueal = this.squealPostLP.stepLP(Math.tanh((s0 + s1 + s2) * 1.32)) * bEnv * 0.62;
    }

    // Layer 4: Continuous Taut Dry Carbon-Ceramic Low-Speed Creak/Groan (< 6.8 m/s)
    // Pure mid-band sintered-pad stick-slip tension — ZERO 75 Hz engine purr, ZERO tap-tap rattle!
    const creepWin = fade(rotorSp, 0.14, 0.90) * (1 - fade(rotorSp, 3.6, 7.2)) * brakeGate;
    let outCreep = 0;
    if (creepWin > 1e-4) {
      // Slow organic viscoelastic pad-creak tension cycle (~6–19 Hz envelope swell, NO sub-150 Hz tone!)
      const creakRate = clamp((6.5 + rotorSp * 2.6 + b * 4.0) * (1 + 0.15 * ouC) * dop, 4.5, 22);
      this.groanPhase += creakRate * this.invSr;
      if (this.groanPhase >= 1) this.groanPhase -= Math.floor(this.groanPhase);
      const slipBreath = 0.46 + 0.54 * Math.tanh(ouC * 1.45 + 0.62 * Math.sin(TWO_PI * this.groanPhase));
      const padTex = (pn * 0.44 + wn * 0.56) * (0.58 + 0.42 * this.grainEnv) * slipBreath;
      const g1 = this.groanF1.stepUnitBP(padTex) * 0.70;
      const g2 = this.groanF2.stepUnitBP(padTex) * 0.66;
      const g3 = this.groanF3.stepUnitBP((wn * 0.62 + pn * 0.38) * slipBreath) * 0.38;
      const creepRaw = this.creepHP.stepHP(g1 + g2 + g3);
      outCreep = Math.tanh(creepRaw * 1.12) * creepWin * (0.48 + 0.52 * b) * loadSqrt * 0.72;
    }

    // Subtle dry caliper settle right at final 0 km/h stop (NO loud synth spike!)
    if (this.prevSpeed > 0.35 && speed <= 0.35 && brake > 0.15 && r > 0.25) {
      this.settleEnv = Math.max(this.settleEnv, clamp(brake * 0.50, 0.14, 0.46));
    }
    this.prevSpeed = speed;
    let outSettle = 0;
    if (this.settleEnv > 1e-5) {
      outSettle = (this.groanF1.stepUnitBP(pn * this.settleEnv) * 0.32
        + this.biteMidF.stepUnitBP(wn * this.settleEnv) * 0.18) * 0.36;
      this.settleEnv *= this.settleDec;
    }

    // Layer 5: Wet Rotor Flash-Steam Boil-Off Sizzle (crisp evaporative droplets, NOT flat waterfall!)
    let outWet = 0;
    if (film > 0.015 && engage > 0.01) {
      const steamInt = engage * film * (0.48 + 0.88 * h) * fade(rotorSp, 2.5, 22) * (0.45 + 0.55 * b);
      const dropRate = clamp(140 + rotorSp * 18 + h * 280, 65, 980);
      this.steamPhase += dropRate * this.invSr;
      if (this.steamPhase >= 1) {
        this.steamPhase -= 0.44 + 1.12 * this.sizzleRng.rand01();
        this.steamDropEnv = Math.max(this.steamDropEnv, 0.48 + 0.52 * this.sizzleRng.rand01());
      }
      this.steamDropEnv *= this.steamDropDec;
      const sizzle = this.steamSizzleF.stepUnitBP(wn * this.steamDropEnv) * 0.92
        + this.steamHissF.stepUnitBP(wn * (0.35 + 0.65 * Math.max(0, mechMod))) * 0.36;
      const wipe = this.wetWipeF.stepUnitBP((pn * 0.55 + wn * 0.45) * Math.max(0.2, mechMod)) * 0.36;
      outWet = (sizzle + wipe) * steamInt * 1.10;
    }

    // Layer 6: Punchy Hydraulic ABS Solenoid Pulse & Upright Modulation
    let outAbs = 0;
    let absDuck = 1;
    if (pre > 0.06 && engage > 0.02) {
      const absGate = fade(pre, 0.06, 0.42) * fade(rotorSp, 3.5, 16) * b;
      const absRate = 12.0 + 5.2 * pre;
      this.absPhase += absRate * this.invSr;
      if (this.absPhase >= 1) {
        this.absPhase -= 1;
        this.absPulseEnv = Math.max(this.absPulseEnv, 0.80 + 0.20 * pre);
      }
      this.absPulseEnv *= this.absPulseDec;
      absDuck = 1 - 0.38 * absGate * this.absPulseEnv;
      const thrum = this.absBodyF.stepUnitBP(pn * this.absPulseEnv) * 0.72
        + this.absValveF.stepUnitBP(wn * this.absPulseEnv) * 0.48;
      outAbs = thrum * absGate * (0.70 + 0.30 * cock) * 0.95;
    }

    const sum = outBite + outFriction * absDuck + outSqueal + outCreep + outSettle + outWet + outAbs;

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
    this.chaseHPL = new SVF(sr, 110, 0.707);
    this.chaseHPR = new SVF(sr, 110, 0.707);
    this.tubResL = new SVF(sr, 228, 1.35);
    this.tubResR = new SVF(sr, 242, 1.35);
    this.outL = new SVF(sr, 10800, 0.707);
    this.outR = new SVF(sr, 10800, 0.707);

    this.tuneCounter = 0;
    this.tuneMask = 63;
    this._cockpitPrev = -1;
    this._wetPrev = -1;
    this.sampleCount = 0;
  }

  flush() {
    this.left.flush(); this.right.flush();
    this.rearLP.flush();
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

      if ((this.tuneCounter++ & this.tuneMask) === 0 &&
          (Math.abs(cock - this._cockpitPrev) > 0.01 || Math.abs(wet - this._wetPrev) > 0.01)) {
        this._cockpitPrev = cock;
        this._wetPrev = wet;
        const cut = (11200 * Math.pow(3050 / 11200, cock)) * (1 + 0.95 * wet * cock);
        this.outL.tune(cut, 0.707);
        this.outR.tune(cut, 0.707);
      }

      const rawL = this.left.step(b, sp, rL, lL, hL, pL, wet, surf, cock, dop);
      const rawR = this.right.step(b, sp, rR, lR, hR, pR, wet, surf, cock, dop);

      const rearWarm = this.rearLP.stepLP((rawL + rawR) * 0.5) * 0.07;
      const mixL = rawL * 0.93 + rawR * 0.07 + rearWarm;
      const mixR = rawR * 0.93 + rawL * 0.07 + rearWarm;

      const hpL = this.chaseHPL.stepHP(mixL);
      const hpR = this.chaseHPR.stepHP(mixR);
      const tubL = this.tubResL.stepUnitBP(mixL) * 0.26;
      const tubR = this.tubResR.stepUnitBP(mixR) * 0.26;

      const voicedL = (1 - cock) * hpL + cock * (mixL + tubL);
      const voicedR = (1 - cock) * hpR + cock * (mixR + tubR);

      const yL = this.outL.stepLP(Math.tanh(voicedL * 0.88));
      const yR = this.outR.stepLP(Math.tanh(voicedR * 0.88));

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
        { name: "speed", defaultValue: 0, minValue: 0, maxValue: 150 },
        { name: "rollL", defaultValue: 1, minValue: 0, maxValue: 1 },
        { name: "rollR", defaultValue: 1, minValue: 0, maxValue: 1 },
        { name: "loadL", defaultValue: 1, minValue: 0, maxValue: 1.5 },
        { name: "loadR", defaultValue: 1, minValue: 0, maxValue: 1.5 },
        { name: "heatL", defaultValue: 0.25, minValue: 0, maxValue: 1 },
        { name: "heatR", defaultValue: 0.25, minValue: 0, maxValue: 1 },
        { name: "preLockL", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "preLockR", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "wetness", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "surface", defaultValue: 1, minValue: 0, maxValue: 1 },
        { name: "cockpit", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "doppler", defaultValue: 1, minValue: 0.5, maxValue: 1.8 },
      ];
    }

    synth = new BrakeSynth(sampleRate);

    process(_, outputs, params) {
      const out = outputs[0];
      if (!out || out.length === 0) return true;
      const outL = out[0];
      const outR = out[1] || outL;
      this.synth.render(outL, outR, params);
      return true;
    }
  });
}
