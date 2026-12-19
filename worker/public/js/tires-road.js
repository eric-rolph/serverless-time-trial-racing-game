// AR-01 physical racing slick tires, rolling asphalt, toroidal tire cavity,
// wheelbase-delayed road seams, two-axle FIA kerbs, gravel pings, wet spray & aero wind.
// Sample-rate-invariant across 32–96 kHz, bit-exact across 128-sample quanta,
// zero per-sample heap allocations, zero denormal stalls, NaN/corrupt-input safe.

const finite = (v, fb = 0) => (Number.isFinite(v) ? v : fb);
const clamp = (v, lo = 0, hi = 1) => (v > lo ? (v < hi ? v : hi) : lo);
const TWO_PI = Math.PI * 2;
const WHEEL_CIRCUMFERENCE = TWO_PI * 0.33; // 0.33 m AR-01 tire radius
const WHEELBASE_M = 2.75;                  // front-to-rear axle distance (m)
const KERB_TOOTH_M = 0.36;                 // FIA sawtooth kerb pitch (m) -> 2.75 / 0.36 = 7.639 (0.361 rear offset)
const KERB_REAR_OFFSET = (WHEELBASE_M / KERB_TOOTH_M) % 1;

function smoothstep(x, lo, hi) {
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}

// Analytical unit-variance normalization for 1-pole LP of uniform [-1, 1] noise (var = 1/3).
function lpUnitNorm(alpha) {
  return Math.sqrt(3 * (2 - alpha) / Math.max(alpha, 1e-9));
}

/**
 * Unconditionally stable Cytomic TPT State Variable Filter (safe under modulation at 32–96 kHz).
 * When fed with `rateNorm`-scaled continuous-PSD noise (`noise * sqrt(rate / 48000)`),
 * multiplying `stepBP` by `_unitBP` yields constant RMS across both sample rate AND (fc, Q).
 */
class Svf {
  constructor(rate, fc = 1000, q = 1) {
    this.rate = rate;
    this.ic1eq = 0;
    this.ic2eq = 0;
    this.g = 0;
    this.k = 1;
    this.a1 = 0;
    this.a2 = 0;
    this.a3 = 0;
    this._fc = -1;
    this._q = -1;
    this._unitBP = 1;
    this.invHypG = 1;
    this.tune(fc, q);
  }

  tune(fc, q) {
    const f = clamp(fc, 24, this.rate * 0.43);
    const qq = clamp(q, 0.35, 180);
    if (Math.abs(f - this._fc) < 0.08 && Math.abs(qq - this._q) < 0.01) return;
    this._fc = f;
    this._q = qq;
    const g = Math.tan(Math.PI * f / this.rate);
    const k = 1 / qq;
    const a1 = 1 / (1 + g * (g + k));
    this.g = g;
    this.k = k;
    this.a1 = a1;
    this.a2 = g * a1;
    this.a3 = g * this.a2;
    this.invHypG = 1 / Math.sqrt(1 + g * g);
    // Exact Parseval RMS normalization for rateNorm-scaled noise across 32–96 kHz
    this._unitBP = clamp(Math.sqrt((k * 48000) / (Math.PI * f)), 0.15, 28.0);
  }

  stepBP(v0) {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    return v1;
  }

  // Zero-delay TPT nonlinear Stribeck self-excitation step (exact 32–96 kHz SR invariance).
  stepSelfBP(v0, fbGain, sat = 0.55) {
    const env = Math.hypot(this.ic1eq, this.ic2eq) * this.invHypG;
    const u = env / sat;
    const envSat = u > 1e-4 ? Math.tanh(u) / u : 1;
    const kEff = Math.max(this.k * (1 - fbGain * envSat), -Math.min(this.k * 0.42, this.g * 0.45));
    const a1 = 1 / (1 + this.g * (this.g + kEff));
    const a2 = this.g * a1;
    const a3 = this.g * a2;
    const v3 = v0 - this.ic2eq;
    const v1 = a1 * this.ic1eq + a2 * v3;
    const v2 = this.ic2eq + a2 * this.ic1eq + a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    return v1;
  }

  stepLP(v0) {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    return v2;
  }

  stepHP(v0) {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    return v0 - this.k * v1 - v2;
  }

  flush() {
    if (this.ic1eq > -1e-20 && this.ic1eq < 1e-20) this.ic1eq = 0;
    if (this.ic2eq > -1e-20 && this.ic2eq < 1e-20) this.ic2eq = 0;
  }
}

/**
 * Exact bilinear 1-pole TPT filter (sample-rate-invariant pinking & shelving across 32–96 kHz).
 */
class OnePoleTPT {
  constructor(rate, fc) {
    const g = Math.tan(Math.PI * clamp(fc, 10, rate * 0.43) / rate);
    this.f = g / (1 + g);
    this.s = 0;
  }

  stepLP(x) {
    const v = (x - this.s) * this.f;
    const y = v + this.s;
    this.s = y + v;
    return y;
  }

  flush() {
    if (this.s > -1e-20 && this.s < 1e-20) this.s = 0;
  }
}

/**
 * Independent deterministic white & exact continuous-PSD pink noise generator.
 * Output `w` and `p` maintain identical continuous-time PSD across 32–96 kHz.
 */
class NoiseBank {
  constructor(rate, seed) {
    this.seed = (seed | 0) || 0x2f6e2b1;
    this.rateNorm = Math.sqrt(rate / 48000);
    this.lp1 = new OnePoleTPT(rate, 115);
    this.lp2 = new OnePoleTPT(rate, 720);
    this.lp3 = new OnePoleTPT(rate, 3600);
    this.raw = 0;
    this.w = 0;
    this.p = 0;
  }

  nextRaw() {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x;
    return x * 4.656612873077393e-10; // [-1, 1)
  }

  rand01() {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x;
    return (x >>> 0) * 2.3283064365386963e-10; // [0, 1)
  }

  step() {
    const r = this.nextRaw();
    const w = r * this.rateNorm;
    this.raw = r;
    this.w = w;
    // Exact -3 dB/oct continuous-time pink spectrum across 40 Hz – 10 kHz
    this.p = 0.60 * this.lp1.stepLP(w) + 0.34 * this.lp2.stepLP(w) + 0.17 * this.lp3.stepLP(w) + 0.055 * w;
    return w;
  }

  flush() {
    this.lp1.flush();
    this.lp2.flush();
    this.lp3.flush();
  }
}

/**
 * Independent physical racing slick corner (FL, FR, RL, RR):
 *   Stage 1: Pre-limit carcass load & leathery rubber scrub (slip 0.25..0.85)
 *   Stage 2: Limit-grip organic viscoelastic slick howl & tearing grit (slip 0.72..1.65)
 *   Stage 3: Threshold-braking shudder & locked-wheel renewal stick-slip tear
 */
class CornerTire {
  constructor(rate, seed, isFront, phaseOffset) {
    this.rate = rate;
    this.invRate = 1 / rate;
    this.diracScale = rate / 48000;
    this.isFront = isFront;
    this.rng = new NoiseBank(rate, seed);

    // Smooth aperiodic surface-roughness Ornstein-Uhlenbeck wander (ZERO periodic LFOs!)
    this.rough1 = 0;
    this.rough2 = 0;
    this.rough3 = 0;
    this.rough1Alpha = 1 - Math.exp(-1 / (rate * 0.078));
    this.rough2Alpha = 1 - Math.exp(-1 / (rate * 0.026));
    this.rough3Alpha = 1 - Math.exp(-1 / (rate * 0.0045));
    this.rough1Norm = lpUnitNorm(this.rough1Alpha);
    this.rough2Norm = lpUnitNorm(this.rough2Alpha);
    this.rough3Norm = lpUnitNorm(this.rough3Alpha);

    // Parameter smoothing to guarantee click-free transitions
    this.slipSm = 0;
    this.loadSm = 0;
    this.lockSm = 0;
    this.preLockSm = 0;
    this.envAlpha = 1 - Math.exp(-1 / (rate * 0.012));

    // Stage 1: Carcass load weight + dry leathery tread-shear formant + crisp dry micro-grit
    this.grainEnv = 0;
    this.grainDecay = Math.exp(-1 / (rate * 0.0028));
    this.scrubCarcassF = new Svf(rate, isFront ? 245 : 215, 1.7);
    this.scrubF1 = new Svf(rate, isFront ? 780 : 560, 1.45);
    this.scrubGritF = new Svf(rate, isFront ? 3050 : 2650, 0.90);

    // Stage 2: Husky bowed-rubber viscoelastic slick howl (fundamental + 2nd + 3rd harmonic) + dry abrasion grit
    this.howlBodyF = new Svf(rate, isFront ? 980 : 760, 4.8);
    this.howlHarmF = new Svf(rate, isFront ? 1920 : 1490, 4.4);
    this.howlHarm3F = new Svf(rate, isFront ? 2880 : 2240, 3.8);
    this.howlGritF = new Svf(rate, isFront ? 3350 : 3000, 1.05);
    this.wetScrubF = new Svf(rate, isFront ? 1650 : 1380, 1.25);
    this.viscoFb = 0;

    // Stage 3: Threshold shudder + choked locked-slick tear scream & carcass-hop drag
    this.chatterPhase = phaseOffset;
    this.chatterEnv = 0;
    this.grabSnap = 0;
    this.chatterDecay = Math.exp(-1 / (rate * 0.0068));
    this.grabSnapDecay = Math.exp(-1 / (rate * 0.0028));
    this.shudderLoF = new Svf(rate, isFront ? 172 : 140, 2.2);
    this.lockDragF = new Svf(rate, isFront ? 580 : 480, 1.35);
    this.lockTearF = new Svf(rate, isFront ? 1280 : 990, 4.6);
    this.lockHarmF = new Svf(rate, isFront ? 2585 : 2000, 3.8);
    this.lockRipF = new Svf(rate, isFront ? 3500 : 3150, 1.05);
    this.lockHopF = new Svf(rate, isFront ? 128 : 104, 2.2);

    this.tuneMask = rate > 64000 ? 31 : 15;
    this.tuneCounter = (seed & 7);
  }

  step(speed, moving, slip, load, lock, preLock, temp, wetness, offTrack, cockpit, doppler) {
    this.slipSm += this.envAlpha * (slip - this.slipSm);
    this.loadSm += this.envAlpha * (load - this.loadSm);
    this.lockSm += this.envAlpha * (lock - this.lockSm);
    this.preLockSm += this.envAlpha * (preLock - this.preLockSm);

    const grip = moving * this.loadSm * (1 - 0.72 * offTrack);
    const active = grip > 1e-4 && (this.slipSm > 0.14 || this.lockSm > 0.005 || this.preLockSm > 0.005);
    const modesQuiet = Math.abs(this.howlBodyF.ic1eq) + Math.abs(this.howlBodyF.ic2eq) +
      Math.abs(this.lockTearF.ic1eq) + Math.abs(this.lockTearF.ic2eq) < 1e-5;
    if (!active && this.grainEnv === 0 && this.chatterEnv === 0 && Math.abs(this.viscoFb) < 1e-5 && modesQuiet) {
      return 0;
    }

    const w = this.rng.step();
    const p = this.rng.p;
    const raw = this.rng.raw;
    const r2 = this.rng.nextRaw();
    const r3 = this.rng.nextRaw();

    // Aperiodic OU surface-roughness wander + 4.5 ms coarse asphalt-aggregate rasp (ZERO sine LFO!)
    this.rough1 += this.rough1Alpha * (raw - this.rough1);
    this.rough2 += this.rough2Alpha * (r2 - this.rough2);
    this.rough3 += this.rough3Alpha * (r3 - this.rough3);
    const ou1 = clamp(this.rough1 * this.rough1Norm * 0.55, -1, 1);
    const ou2 = clamp(this.rough2 * this.rough2Norm * 0.55, -1, 1);
    const ou3 = clamp(this.rough3 * this.rough3Norm * 0.55, -1, 1);
    const raspMod = 0.62 + 0.62 * smoothstep(0.5 + 0.72 * ou3, 0.08, 0.92);

    const sl = this.slipSm;
    const lk = this.lockSm;
    const pl = this.preLockSm;
    const speedNorm = clamp(speed / 65, 0, 1.25);

    // Stage envelopes (keep Stage 1 leathery scrub alive underneath Stage 2 howl)
    const scrubEnv = smoothstep(sl, 0.30, 0.84) * (1 - 0.34 * smoothstep(sl, 0.92, 1.55));
    const howlEnv = smoothstep(sl, 0.72, 1.50) * (1 - 0.55 * lk);
    const dryHowl = 1 - 0.80 * smoothstep(wetness, 0.08, 0.68);
    const tempPitch = clamp(1 - (temp - 80) * 0.0030, 0.87, 1.13);
    const chaseGritBoost = 1.05 - 0.05 * cockpit; // subtle open-air boost on top of 11.2 kHz vs 3.8 kHz perspective LP

    // Retune modal/formant filters every ~0.33 ms (SR-matched stride)
    if ((this.tuneCounter++ & this.tuneMask) === 0) {
      const pitchWander = (1 + 0.036 * ou1 + 0.018 * ou2) * tempPitch * doppler;

      // Stage 1: Carcass load (185–320 Hz) + dry leathery tread-shear (Front 620–1050, Rear 440–760 Hz) + dry abrasion grit
      const fCarc = (this.isFront ? 205 + 88 * scrubEnv + 24 * clamp(this.loadSm, 0, 1.3) : 185 + 68 * scrubEnv + 18 * clamp(this.loadSm, 0, 1.3))
        * (1 + 0.03 * ou1) * doppler;
      const fShear = (this.isFront ? 640 + 365 * scrubEnv - 95 * pl : 455 + 275 * scrubEnv)
        * (1 + 0.035 * ou2) * doppler;
      const fGrit = (this.isFront ? 3100 + 480 * scrubEnv + speed * 14 : 2650 + 400 * scrubEnv + speed * 12) * doppler;
      this.scrubCarcassF.tune(clamp(fCarc, 185, 320), 1.7);
      this.scrubF1.tune(clamp(fShear, this.isFront ? 620 : 440, this.isFront ? 1050 : 760), 1.45);
      this.scrubGritF.tune(clamp(fGrit, 2300, 4400), 0.85);

      // Stage 2: Husky viscoelastic slick howl (rises with load up to peak ~1.05, sags -8% past breakaway >1.22!)
      const peakRise = smoothstep(sl, 0.72, 1.06);
      const breakawaySag = smoothstep(sl, 1.22, 1.72);
      const loadPitch = 0.94 + 0.09 * clamp(this.loadSm, 0.2, 1.35);
      const baseHowl = (this.isFront ? (880 + 250 * peakRise) : (680 + 205 * peakRise))
        * loadPitch * (1 - 0.08 * breakawaySag) * (1 + 0.05 * speedNorm) * (1 - 0.08 * lk) * pitchWander;
      const clampedHowl = clamp(baseHowl, this.isFront ? 860 : 660, this.isFront ? 1160 : 920);
      const howlQ = clamp(4.4 + 1.0 * howlEnv + 0.4 * clamp(this.loadSm, 0, 1.2), 4.4, 5.8);
      this.howlBodyF.tune(clampedHowl, howlQ);
      this.howlHarmF.tune(clamp(clampedHowl * 1.96, 1280, 2450), clamp(4.0 + 1.2 * howlEnv, 4.0, 5.2));
      this.howlHarm3F.tune(clamp(clampedHowl * 2.94, 1920, 3600), 3.8);
      this.howlGritF.tune(clamp((this.isFront ? 3200 : 2900) + speed * 14, 2400, 4000) * doppler, 1.15);
      this.wetScrubF.tune(clamp((this.isFront ? 1580 : 1320) + speed * 16 + 320 * scrubEnv, 1050, 2900) * doppler, 1.25);

      // Stage 3: Choked locked-slick scream (Front 1120–1480 Hz, Rear 860–1160 Hz, speed-linked + ±5% fast OU warble)
      const lockWarble = (1 + 0.050 * ou2 + 0.022 * ou1) * tempPitch * doppler;
      const fLockTear = clamp((this.isFront ? (1130 + speed * 8.0) : (870 + speed * 6.4)) * lockWarble,
        this.isFront ? 1120 : 860, this.isFront ? 1480 : 1160);
      this.shudderLoF.tune(clamp((this.isFront ? 168 : 135) + speed * 1.0, 115, 250) * doppler, 2.2);
      this.lockHopF.tune(clamp((this.isFront ? 108 : 96) + speed * 1.1, 95, 165) * doppler, 2.2);
      this.lockDragF.tune(clamp((this.isFront ? 520 : 420) + speed * 8.5, 380, 950) * (1 + 0.04 * ou1) * doppler, 1.35);
      this.lockTearF.tune(fLockTear, clamp(4.2 + 1.4 * lk, 4.2, 5.6));
      this.lockHarmF.tune(clamp(fLockTear * 2.02, 1720, 3200), 3.8);
      this.lockRipF.tune(clamp((this.isFront ? 3300 : 3000) + speed * 20, 2600, 4400) * doppler, 1.10);
    }

    let out = 0;

    // --- STAGE 1: Pre-Limit Carcass Load & Dry Leathery Rubber Scrub (slip 0.22..0.85) ---
    if (scrubEnv > 0.002 || pl > 0.005 || this.grainEnv > 0.0005) {
      const grainRate = clamp(speed * (18 + 42 * scrubEnv + 24 * pl), 30, 1600);
      if ((scrubEnv > 0.002 || pl > 0.005) && this.rng.rand01() < clamp(grainRate * this.invRate, 0, 0.20)) {
        this.grainEnv = clamp(this.grainEnv + (0.45 + 0.42 * Math.abs(r2)) * (scrubEnv + 0.55 * pl), 0, 1.3);
      }
      const rotIrreg = (1 + 0.14 * ou2) * (0.82 + 0.24 * raspMod);
      const shearExc = (p * 0.50 + w * 0.50 + this.grainEnv * p * 0.30) * rotIrreg;
      const carc = this.scrubCarcassF.stepBP(p * 0.85 + w * 0.15) * this.scrubCarcassF._unitBP * rotIrreg;
      const s1 = this.scrubF1.stepBP(shearExc) * this.scrubF1._unitBP;
      const grit = this.scrubGritF.stepBP((w * 0.84 + p * 0.16) * raspMod) * this.scrubGritF._unitBP;

      // Compensate pink low-end slope so leathery tread-shear leads over carcass load weight
      const bodyMix = carc * (this.isFront ? 0.24 : 0.34) + s1 * (this.isFront ? 0.72 : 0.62);
      const warmScrub = Math.tanh(bodyMix * 1.12 + 0.12 * bodyMix * bodyMix);
      const stage1Amp = grip * (scrubEnv * 0.36 + (this.isFront ? pl * 0.035 : 0)) * (0.72 + 0.32 * speedNorm);
      // Crisp dry rubber abrasion grit (front sharper than deep rear carcass; hands off smoothly to howlGritF in Stage 2)
      const gritMix = this.isFront ? 0.76 : 0.42;
      out += (warmScrub + grit * gritMix * (1 - 0.68 * howlEnv) * chaseGritBoost) * stage1Amp;

      this.grainEnv *= this.grainDecay;
      if (this.grainEnv <= 0.0004) this.grainEnv = 0;
    }

    // --- STAGE 2: Husky Viscoelastic Limit-Grip Slick Howl (slip 0.72..1.65) ---
    if (howlEnv > 0.002 || Math.abs(this.viscoFb) > 1e-4 || Math.abs(this.howlBodyF.ic1eq) + Math.abs(this.howlBodyF.ic2eq) > 1e-5) {
      const breath = 0.68 + 0.32 * smoothstep(0.5 + 0.64 * ou1, 0.08, 0.92);
      const dryGate = grip * howlEnv * dryHowl * breath;
      const shearNoise = (p * 0.46 + w * 0.54 + this.grainEnv * p * 0.24) * (0.55 + 0.45 * speedNorm) * raspMod;

      // Smoothly gated TPT Stribeck feedback (scales from 0 with howlEnv, max Q_eff ~9.5 -> zero flute ring!)
      const fbGain = dryGate > 0.001
        ? clamp(howlEnv * (0.30 + 0.14 * ou1 + 0.08 * ou2) * dryHowl, 0, 0.44)
        : 0;
      const rawV1 = this.howlBodyF.stepSelfBP(shearNoise * this.howlBodyF._unitBP * (dryGate > 0.001 ? 0.62 : 0), fbGain, 0.54);
      const bodyRaw = Math.tanh(rawV1 * 1.20 + 0.14 * rawV1 * rawV1);
      this.viscoFb = dryGate > 0.001 ? bodyRaw : this.viscoFb * 0.85;
      if (Math.abs(this.viscoFb) < 1e-5 && dryGate <= 0.001) this.viscoFb = 0;

      // Coherent 2nd (1.96x) & 3rd (2.94x) overtones driven from asymmetric waveshaping + raspy shear
      const asymBody = bodyRaw + 0.35 * bodyRaw * bodyRaw - 0.15 * bodyRaw * bodyRaw * bodyRaw;
      const harmRaw = this.howlHarmF.stepBP(
        0.78 * asymBody * this.howlHarmF.k + 0.22 * shearNoise * this.howlHarmF._unitBP
      );
      const harm3Raw = this.howlHarm3F.stepBP(
        0.78 * asymBody * this.howlHarm3F.k + 0.22 * shearNoise * this.howlHarm3F._unitBP
      );
      const gritRaw = this.howlGritF.stepBP((w * 0.78 + p * 0.22) * raspMod) * this.howlGritF._unitBP;

      const drySum = bodyRaw * (this.isFront ? 0.86 : 0.90) + harmRaw * (this.isFront ? 0.46 : 0.38) + harm3Raw * 0.22;
      const warmHowl = Math.tanh(drySum * 1.15 + 0.08 * drySum * drySum);
      // Restored crisp dry rubber-abrasion grit (7–13% in 2.5–5.5 kHz cockpit, open-air bright in chase)
      out += (warmHowl * 0.162 + gritRaw * 0.084 * chaseGritBoost) * dryGate;

      // Wet slicks trade dry singing smoothly into pressurized hydro-scrub
      if (wetness > 0.05) {
        const wetScrub = this.wetScrubF.stepBP(p * 0.64 + w * 0.36) * this.wetScrubF._unitBP;
        const wetGate = grip * howlEnv * smoothstep(wetness, 0.05, 0.65) * (0.68 + 0.36 * speedNorm);
        out += wetScrub * wetGate * 0.11 * (1 - 0.35 * cockpit);
      }
    }

    // --- STAGE 3: Threshold-Braking Shudder & Visceral Choked Locked-Slick Scream ---
    const stage3Drive = Math.max(pl, lk);
    const lockModeActive = Math.abs(this.lockTearF.ic1eq) + Math.abs(this.lockTearF.ic2eq) > 1e-5;
    if ((grip > 1e-4 && stage3Drive > 0.005) || this.chatterEnv > 0.0005 || this.grabSnap > 0.0005 || lockModeActive) {
      // Irregular stochastic grab-tear chatter (gives real tearing crest factor 11.5–13.5 dB!)
      const chatterHz = clamp((12.5 + speed * 0.40) * (1 + 0.34 * ou2), 9, 44);
      this.chatterPhase += chatterHz * this.invRate;
      if (this.chatterPhase >= 1) {
        this.chatterPhase -= 0.46 + 1.08 * this.rng.rand01();
        if (grip > 1e-4 && stage3Drive > 0.005) {
          const jAmp = 0.58 + 0.56 * Math.abs(r2);
          this.chatterEnv = clamp(this.chatterEnv + stage3Drive * jAmp, 0, 1.65);
          this.grabSnap = clamp(stage3Drive * (0.55 + 0.50 * Math.abs(raw)), 0, 1.35);
        }
      }

      const dryLock = 1 - 0.58 * smoothstep(wetness, 0.12, 0.78);
      const speedMix = 0.55 + 0.48 * speedNorm;
      const chatterMod = 0.26 + 0.96 * clamp(this.chatterEnv, 0, 1.40);

      // Front threshold-braking tread-block shudder (tactile pre-lock cue, never overshadows locked corner)
      if (this.isFront && pl > 0.005) {
        const shExc = (p * 0.72 + w * 0.28) * (0.35 + 0.85 * this.chatterEnv) + this.grabSnap * p * 0.55;
        const shLo = this.shudderLoF.stepBP(shExc) * this.shudderLoF._unitBP;
        out += Math.tanh(shLo * 1.25) * grip * pl * 0.075 * (0.82 + 0.28 * cockpit);
      }

      // Choked locked-slick scream + wide tarmac-drag tear + scorched rubber-smoke rip + carcass hop
      if (lk > 0.005 || lockModeActive) {
        const lockActive = grip > 1e-4 && lk > 0.005;
        const lockScale = grip * lk * speedMix * (this.isFront ? 0.92 : 0.70);
        const dragExc = (p * 0.68 + w * 0.32) * chatterMod * raspMod + this.grabSnap * (p * 0.60 + w * 0.40) * 0.75;
        const dragRaw = this.lockDragF.stepBP(lockActive ? dragExc : 0) * this.lockDragF._unitBP;

        // Controlled choking lock-tear (Q 4.2–5.6, fb <= 0.42 -> max Q_eff ~8.5, ZERO theremin whistle!)
        const tearNoise = (p * 0.42 + w * 0.58) * (0.48 + 0.62 * clamp(this.chatterEnv, 0, 1.2)) * raspMod;
        const lockFb = lockActive ? clamp((0.26 + 0.16 * clamp(this.chatterEnv, 0, 1.1)) * dryLock, 0, 0.42) : 0;
        const tearV1 = this.lockTearF.stepSelfBP(lockActive ? tearNoise * this.lockTearF._unitBP * 0.72 : 0, lockFb, 0.56);
        const tearScream = Math.tanh(2.0 * tearV1 + 0.36 * tearV1 * tearV1);
        const tearHarm = this.lockHarmF.stepBP(
          0.78 * tearScream * this.lockHarmF.k + 0.22 * (lockActive ? tearNoise : 0) * this.lockHarmF._unitBP
        );

        // Scorched rubber-smoke abrasion rip (9–15% in 2.5–5.5 kHz cockpit, open-air bright in chase)
        const ripRaw = this.lockRipF.stepBP(lockActive ? (w * 0.80 + p * 0.20) * (0.55 + 0.55 * this.grabSnap) * raspMod : 0) * this.lockRipF._unitBP;

        // Weighty flat-spot carcass-hop low-mid punch
        const hopExc = this.grabSnap * (p * 0.75 + w * 0.25) * 1.15 + this.chatterEnv * p * 0.40;
        const hopRaw = this.lockHopF.stepBP(lockActive ? hopExc : 0) * this.lockHopF._unitBP;

        const grabBurst = 1 + 0.32 * this.grabSnap;
        const lockedVoice = (tearScream * 0.66 + tearHarm * 0.38 + dragRaw * 0.78) * (0.44 + 0.56 * chatterMod) * grabBurst;
        out += (Math.tanh(lockedVoice * 1.05) * 0.90 * dryLock +
          ripRaw * 0.215 * dryLock * chaseGritBoost +
          hopRaw * 0.17 * (0.78 + 0.38 * cockpit)) * lockScale;

        // Wet locked-wheel pressurized hydro-slide
        if (wetness > 0.08 && lockActive) {
          const wetSlide = this.wetScrubF.stepBP(p * 0.68 + w * 0.32) * this.wetScrubF._unitBP;
          out += wetSlide * lockScale * smoothstep(wetness, 0.08, 0.70) * 0.20;
        }
      }

      this.chatterEnv *= this.chatterDecay;
      if (this.chatterEnv <= 0.0004) this.chatterEnv = 0;
      this.grabSnap *= this.grabSnapDecay;
      if (this.grabSnap <= 0.0004) this.grabSnap = 0;
    }

    return out;
  }

  flush() {
    this.rng.flush();
    this.scrubCarcassF.flush();
    this.scrubF1.flush();
    this.scrubGritF.flush();
    this.howlBodyF.flush();
    this.howlHarmF.flush();
    this.howlHarm3F.flush();
    this.howlGritF.flush();
    this.wetScrubF.flush();
    this.shudderLoF.flush();
    this.lockDragF.flush();
    this.lockTearF.flush();
    this.lockHarmF.flush();
    this.lockRipF.flush();
    this.lockHopF.flush();
    if (this.rough1 > -1e-20 && this.rough1 < 1e-20) this.rough1 = 0;
    if (this.rough2 > -1e-20 && this.rough2 < 1e-20) this.rough2 = 0;
    if (this.rough3 > -1e-20 && this.rough3 < 1e-20) this.rough3 = 0;
    if (this.slipSm < 1e-20) this.slipSm = 0;
    if (this.loadSm < 1e-20) this.loadSm = 0;
    if (this.lockSm < 1e-20) this.lockSm = 0;
    if (this.preLockSm < 1e-20) this.preLockSm = 0;
    if (this.viscoFb > -1e-20 && this.viscoFb < 1e-20) this.viscoFb = 0;
  }
}

/**
 * Stereo physical Tires + Road Surface / Environment synthesizer.
 * Outputs:
 *   (outTiresL, outTiresR) -> 4-corner racing slicks (FL/FR/RL/RR)
 *   (outRoadL, outRoadR)   -> rolling asphalt, toroidal tire cavity, seams, two-axle kerbs,
 *                             off-track gravel pings, wet hydro-slosh/raindrops, layered aero wind.
 */
export class TiresRoadSynth {
  constructor(rate) {
    const sr = clamp(finite(rate, 48000), 8000, 192000);
    this.rate = sr;
    this.invRate = 1 / sr;
    this.diracScale = sr / 48000;
    this.sampleCount = 0;

    // 4 independent corner tire synthesizers (driver-relative FL, FR, RL, RR)
    this.corners = [
      new CornerTire(sr, 0x13a7c5e1, true,  0.11), // FL
      new CornerTire(sr, 0x4b92e173, true,  0.57), // FR
      new CornerTire(sr, 0x71d43a89, false, 0.29), // RL
      new CornerTire(sr, 0x2c68f41d, false, 0.73), // RR
    ];

    // Road / Environment independent noise generators (Center + Left + Right)
    this.rngC = new NoiseBank(sr, 0x62c1a94b);
    this.rngL = new NoiseBank(sr, 0x39e5d207);
    this.rngR = new NoiseBank(sr, 0x581f47c3);

    // Slow aperiodic OU envelopes (asphalt texture patches, gravel lumpiness, wet puddle surge, aero wind buffet)
    this.texOu = 0;
    this.gravelOuL = 0;
    this.gravelOuR = 0;
    this.sloshOuL = 0;
    this.sloshOuR = 0;
    this.windOuL = 0;
    this.windOuR = 0;
    this.texAlpha = 1 - Math.exp(-1 / (sr * 0.16));
    this.gravelAlpha = 1 - Math.exp(-1 / (sr * 0.085));
    this.sloshAlpha = 1 - Math.exp(-1 / (sr * 0.24));
    this.windAlpha = 1 - Math.exp(-1 / (sr * 0.20));
    this.texNorm = lpUnitNorm(this.texAlpha);
    this.gravelNorm = lpUnitNorm(this.gravelAlpha);
    this.sloshNorm = lpUnitNorm(this.sloshAlpha);
    this.windNorm = lpUnitNorm(this.windAlpha);

    // 1. Multi-band asphalt rolling roar (grounded mono floor weight + natural stereo mid/hi width)
    this.asphLoC = new Svf(sr, 95, 0.90);
    this.asphMidC = new Svf(sr, 440, 0.85);
    this.asphMidL = new Svf(sr, 425, 0.85);
    this.asphMidR = new Svf(sr, 458, 0.85);
    this.asphHiC = new Svf(sr, 1650, 0.72);
    this.asphHiL = new Svf(sr, 1585, 0.72);
    this.asphHiR = new Svf(sr, 1715, 0.72);
    this.wheelPhase = 0.23;

    // 2. Real toroidal tire air-cavity resonance (~218 Hz with rotational Doppler split, subtle L/R stereo split)
    this.cavMinus = new Svf(sr, 206, 3.2);
    this.cavPlus = new Svf(sr, 230, 3.2);
    this.cavMicroEnv = 0;
    this.cavMicroDecay = Math.exp(-1 / (sr * 0.0055));

    // 3. Wheelbase-delayed asphalt expansion-joint / tar-strip thumps (taut damped ba-dum!)
    this.seamDist = 4.0;
    this.nextSeamDist = 18.5;
    this.frontSeamEnv = 0;
    this.rearSeamEnv = 0;
    this.frontSeamPhase = 0;
    this.rearSeamPhase = 0;
    this.rearSeamTimer = 0;
    this.rearSeamPending = 0;
    this.seamDecayF = Math.exp(-1 / (sr * 0.011));
    this.seamDecayR = Math.exp(-1 / (sr * 0.014));
    this.seamFBody = new Svf(sr, 96, 2.2);
    this.seamFSlap = new Svf(sr, 300, 1.85);
    this.seamRBody = new Svf(sr, 78, 2.15);
    this.seamRSlap = new Svf(sr, 240, 1.80);

    // 4. Crisp percussive two-axle phase-offset FIA sawtooth kerb impacts (split front/rear envelopes!)
    this.kerbPhaseLF = 0.15;
    this.kerbPhaseLR = (0.15 + KERB_REAR_OFFSET) % 1;
    this.kerbPhaseRF = 0.62;
    this.kerbPhaseRR = (0.62 + KERB_REAR_OFFSET) % 1;
    this.kerbEnvLF = 0;
    this.kerbEnvLR = 0;
    this.kerbEnvRF = 0;
    this.kerbEnvRR = 0;
    this.kerbSlapLF = 0;
    this.kerbSlapLR = 0;
    this.kerbSlapRF = 0;
    this.kerbSlapRR = 0;
    this.kerbPhLF = 0;
    this.kerbPhLR = 0;
    this.kerbPhRF = 0;
    this.kerbPhRR = 0;
    this.kerbJitLF = 1;
    this.kerbJitLR = 1;
    this.kerbJitRF = 1;
    this.kerbJitRR = 1;
    this.kerbKnockL = 0;
    this.kerbKnockR = 0;
    this.kerbSubDecay = Math.exp(-1 / (sr * 0.0055));
    this.kerbSlapDecay = Math.exp(-1 / (sr * 0.0035));
    this.kerbKnockDecay = Math.exp(-1 / (sr * 0.0020));
    this.kerbThumpL = new Svf(sr, 96, 2.1);
    this.kerbThumpR = new Svf(sr, 100, 2.1);
    this.kerbSlapL = new Svf(sr, 420, 2.2);
    this.kerbSlapR = new Svf(sr, 440, 2.2);
    this.kerbTubL = new Svf(sr, 1480, 1.9);
    this.kerbTubR = new Svf(sr, 1560, 1.9);
    // Symmetrical road crest suspension thump
    this.bumpF = new Svf(sr, 88, 1.65);

    // 5. Off-track deep loose-gravel plowing bed + pebble crunch + randomized carbon-kevlar stone pings
    this.gravelSubL = new Svf(sr, 112, 1.0);
    this.gravelSubR = new Svf(sr, 118, 1.0);
    this.turfLoL = new Svf(sr, 350, 0.95);
    this.turfLoR = new Svf(sr, 375, 0.95);
    this.turfHiL = new Svf(sr, 820, 1.05);
    this.turfHiR = new Svf(sr, 860, 1.05);
    this.gravelCrunchL = new Svf(sr, 2200, 0.85);
    this.gravelCrunchR = new Svf(sr, 2320, 0.85);
    // 3 round-robin per-strike randomized stone resonators per side (1350–4900 Hz, Q 3.8–6.8)
    this.pingL = [new Svf(sr, 2100, 5.0), new Svf(sr, 3200, 5.4), new Svf(sr, 4300, 5.8)];
    this.pingR = [new Svf(sr, 2250, 5.0), new Svf(sr, 3350, 5.4), new Svf(sr, 4450, 5.8)];
    this.pingIdxL = 0;
    this.pingIdxR = 0;

    // 6. Wet hydrodynamic water-evacuation roar + swirling slosh + pink-heavy spray + randomized rain splats
    this.hydroL = new Svf(sr, 210, 0.85);
    this.hydroR = new Svf(sr, 224, 0.85);
    this.sloshL = new Svf(sr, 680, 1.10);
    this.sloshR = new Svf(sr, 720, 1.10);
    this.sprayL = new Svf(sr, 2400, 0.88);
    this.sprayR = new Svf(sr, 2550, 0.88);
    this.rainDropL1 = new Svf(sr, 2400, 4.5);
    this.rainDropL2 = new Svf(sr, 3600, 4.8);
    this.rainDropR1 = new Svf(sr, 2520, 4.5);
    this.rainDropR2 = new Svf(sr, 3740, 4.8);
    this.rainIdxL = 0;
    this.rainIdxR = 0;

    // 7. Layered aero wind: low turbulent buffet (42–115 Hz) + clean aero shear (600–2200 Hz)
    this.buffetL = new Svf(sr, 72, 1.35);
    this.buffetR = new Svf(sr, 78, 1.35);
    this.shearL = new Svf(sr, 1150, 0.68);
    this.shearR = new Svf(sr, 1220, 0.68);

    // Output perspective voicing (real cockpit monocoque conduction vs open-air chase contrast)
    this.tireTubL = new Svf(sr, 185, 1.25);
    this.tireTubR = new Svf(sr, 185, 1.25);
    this.tireChaseHPL = new Svf(sr, 135, 0.707);
    this.tireChaseHPR = new Svf(sr, 135, 0.707);
    this.tireOutL = new Svf(sr, 11200, 0.707);
    this.tireOutR = new Svf(sr, 11200, 0.707);

    this.roadTubL = new Svf(sr, 148, 1.20);
    this.roadTubR = new Svf(sr, 148, 1.20);
    this.roadOutL = new Svf(sr, 10200, 0.707);
    this.roadOutR = new Svf(sr, 10200, 0.707);
    this.roadHPL = new Svf(sr, 34, 0.707);
    this.roadHPR = new Svf(sr, 34, 0.707);

    this.tuneMask = sr > 64000 ? 31 : 15;
    this.tuneCounter = 0;
  }

  flush() {
    for (let c = 0; c < 4; c++) this.corners[c].flush();
    this.rngC.flush();
    this.rngL.flush();
    this.rngR.flush();
    this.asphLoC.flush();
    this.asphMidC.flush();
    this.asphMidL.flush();
    this.asphMidR.flush();
    this.asphHiC.flush();
    this.asphHiL.flush();
    this.asphHiR.flush();
    this.cavMinus.flush();
    this.cavPlus.flush();
    this.seamFBody.flush();
    this.seamFSlap.flush();
    this.seamRBody.flush();
    this.seamRSlap.flush();
    this.kerbThumpL.flush();
    this.kerbThumpR.flush();
    this.kerbSlapL.flush();
    this.kerbSlapR.flush();
    this.kerbTubL.flush();
    this.kerbTubR.flush();
    this.bumpF.flush();
    this.gravelSubL.flush();
    this.gravelSubR.flush();
    this.turfLoL.flush();
    this.turfLoR.flush();
    this.turfHiL.flush();
    this.turfHiR.flush();
    this.gravelCrunchL.flush();
    this.gravelCrunchR.flush();
    for (let i = 0; i < 3; i++) {
      this.pingL[i].flush();
      this.pingR[i].flush();
    }
    this.hydroL.flush();
    this.hydroR.flush();
    this.sloshL.flush();
    this.sloshR.flush();
    this.sprayL.flush();
    this.sprayR.flush();
    this.rainDropL1.flush();
    this.rainDropL2.flush();
    this.rainDropR1.flush();
    this.rainDropR2.flush();
    this.buffetL.flush();
    this.buffetR.flush();
    this.shearL.flush();
    this.shearR.flush();
    this.tireTubL.flush();
    this.tireTubR.flush();
    this.tireChaseHPL.flush();
    this.tireChaseHPR.flush();
    this.tireOutL.flush();
    this.tireOutR.flush();
    this.roadTubL.flush();
    this.roadTubR.flush();
    this.roadOutL.flush();
    this.roadOutR.flush();
    this.roadHPL.flush();
    this.roadHPR.flush();

    if (this.texOu > -1e-20 && this.texOu < 1e-20) this.texOu = 0;
    if (this.gravelOuL > -1e-20 && this.gravelOuL < 1e-20) this.gravelOuL = 0;
    if (this.gravelOuR > -1e-20 && this.gravelOuR < 1e-20) this.gravelOuR = 0;
    if (this.sloshOuL > -1e-20 && this.sloshOuL < 1e-20) this.sloshOuL = 0;
    if (this.sloshOuR > -1e-20 && this.sloshOuR < 1e-20) this.sloshOuR = 0;
    if (this.windOuL > -1e-20 && this.windOuL < 1e-20) this.windOuL = 0;
    if (this.windOuR > -1e-20 && this.windOuR < 1e-20) this.windOuR = 0;
  }

  render(outTiresL, outTiresR, outRoadL, outRoadR, p) {
    const n = outTiresL.length;
    const tiresMono = outTiresL === outTiresR;
    const roadMono = outRoadL === outRoadR;

    const speedA = p?.speed;
    const slipFLA = p?.slipFL, slipFRA = p?.slipFR, slipRLA = p?.slipRL, slipRRA = p?.slipRR;
    const loadFLA = p?.loadFL, loadFRA = p?.loadFR, loadRLA = p?.loadRL, loadRRA = p?.loadRR;
    const lockFLA = p?.lockFL, lockFRA = p?.lockFR, lockRLA = p?.lockRL, lockRRA = p?.lockRR;
    const preFLA = p?.preLockFL, preFRA = p?.preLockFR;
    const tempFA = p?.tempF, tempRA = p?.tempR;
    const kerbLA = p?.kerbL, kerbRA = p?.kerbR;
    const bumpLA = p?.bumpL, bumpRA = p?.bumpR;
    const offA = p?.offTrack, wetA = p?.wetness, brakeA = p?.brake;
    const cockA = p?.cockpit, windA = p?.camWind, yawA = p?.yaw, dopA = p?.doppler;

    const cFL = this.corners[0], cFR = this.corners[1], cRL = this.corners[2], cRR = this.corners[3];

    for (let i = 0; i < n; i++) {
      const sp = clamp(finite(speedA ? (speedA.length === 1 ? speedA[0] : speedA[i]) : 0, 0), 0, 150);
      const slFL = clamp(finite(slipFLA ? (slipFLA.length === 1 ? slipFLA[0] : slipFLA[i]) : 0, 0), 0, 4);
      const slFR = clamp(finite(slipFRA ? (slipFRA.length === 1 ? slipFRA[0] : slipFRA[i]) : 0, 0), 0, 4);
      const slRL = clamp(finite(slipRLA ? (slipRLA.length === 1 ? slipRLA[0] : slipRLA[i]) : 0, 0), 0, 4);
      const slRR = clamp(finite(slipRRA ? (slipRRA.length === 1 ? slipRRA[0] : slipRRA[i]) : 0, 0), 0, 4);
      const ldFL = clamp(finite(loadFLA ? (loadFLA.length === 1 ? loadFLA[0] : loadFLA[i]) : 1, 1), 0, 1.5);
      const ldFR = clamp(finite(loadFRA ? (loadFRA.length === 1 ? loadFRA[0] : loadFRA[i]) : 1, 1), 0, 1.5);
      const ldRL = clamp(finite(loadRLA ? (loadRLA.length === 1 ? loadRLA[0] : loadRLA[i]) : 1, 1), 0, 1.5);
      const ldRR = clamp(finite(loadRRA ? (loadRRA.length === 1 ? loadRRA[0] : loadRRA[i]) : 1, 1), 0, 1.5);
      const lkFL = clamp(finite(lockFLA ? (lockFLA.length === 1 ? lockFLA[0] : lockFLA[i]) : 0, 0), 0, 1);
      const lkFR = clamp(finite(lockFRA ? (lockFRA.length === 1 ? lockFRA[0] : lockFRA[i]) : 0, 0), 0, 1);
      const lkRL = clamp(finite(lockRLA ? (lockRLA.length === 1 ? lockRLA[0] : lockRLA[i]) : 0, 0), 0, 1);
      const lkRR = clamp(finite(lockRRA ? (lockRRA.length === 1 ? lockRRA[0] : lockRRA[i]) : 0, 0), 0, 1);
      const prFL = clamp(finite(preFLA ? (preFLA.length === 1 ? preFLA[0] : preFLA[i]) : 0, 0), 0, 1);
      const prFR = clamp(finite(preFRA ? (preFRA.length === 1 ? preFRA[0] : preFRA[i]) : 0, 0), 0, 1);
      const tF = clamp(finite(tempFA ? (tempFA.length === 1 ? tempFA[0] : tempFA[i]) : 80, 80), 20, 140);
      const tR = clamp(finite(tempRA ? (tempRA.length === 1 ? tempRA[0] : tempRA[i]) : 80, 80), 20, 140);
      const kbL = clamp(finite(kerbLA ? (kerbLA.length === 1 ? kerbLA[0] : kerbLA[i]) : 0, 0), 0, 1);
      const kbR = clamp(finite(kerbRA ? (kerbRA.length === 1 ? kerbRA[0] : kerbRA[i]) : 0, 0), 0, 1);
      const bmL = clamp(finite(bumpLA ? (bumpLA.length === 1 ? bumpLA[0] : bumpLA[i]) : 0, 0), 0, 1);
      const bmR = clamp(finite(bumpRA ? (bumpRA.length === 1 ? bumpRA[0] : bumpRA[i]) : 0, 0), 0, 1);
      const off = clamp(finite(offA ? (offA.length === 1 ? offA[0] : offA[i]) : 0, 0), 0, 1);
      const wet = clamp(finite(wetA ? (wetA.length === 1 ? wetA[0] : wetA[i]) : 0, 0), 0, 1);
      const brk = clamp(finite(brakeA ? (brakeA.length === 1 ? brakeA[0] : brakeA[i]) : 0, 0), 0, 1);
      const cock = clamp(finite(cockA ? (cockA.length === 1 ? cockA[0] : cockA[i]) : 0, 0), 0, 1);
      const cWind = clamp(finite(windA ? (windA.length === 1 ? windA[0] : windA[i]) : 1, 1), 0, 2);
      const yaw = clamp(finite(yawA ? (yawA.length === 1 ? yawA[0] : yawA[i]) : 0, 0), -1, 1);
      const dop = clamp(finite(dopA ? (dopA.length === 1 ? dopA[0] : dopA[i]) : 1, 1), 0.5, 1.8);

      // Fast exact 0.0 silence bypass when stationary & dry with settled envelopes and quiescent filter tails
      const filterQuiet =
        Math.abs(this.roadOutL.ic1eq) + Math.abs(this.roadOutL.ic2eq) +
        Math.abs(this.roadOutR.ic1eq) + Math.abs(this.roadOutR.ic2eq) +
        Math.abs(this.tireOutL.ic1eq) + Math.abs(this.tireOutL.ic2eq) +
        Math.abs(this.tireOutR.ic1eq) + Math.abs(this.tireOutR.ic2eq) +
        Math.abs(this.pingL[0].ic1eq) + Math.abs(this.pingL[1].ic1eq) + Math.abs(this.pingL[2].ic1eq) +
        Math.abs(this.pingR[0].ic1eq) + Math.abs(this.pingR[1].ic1eq) + Math.abs(this.pingR[2].ic1eq) +
        Math.abs(this.rainDropL1.ic1eq) + Math.abs(this.rainDropL2.ic1eq) +
        Math.abs(this.rainDropR1.ic1eq) + Math.abs(this.rainDropR2.ic1eq) < 1e-5;
      const resting = sp < 0.05 && wet < 0.25 && filterQuiet &&
        this.frontSeamEnv === 0 && this.rearSeamEnv === 0 &&
        this.kerbEnvLF === 0 && this.kerbEnvLR === 0 && this.kerbEnvRF === 0 && this.kerbEnvRR === 0 &&
        this.kerbSlapLF === 0 && this.kerbSlapLR === 0 && this.kerbSlapRF === 0 && this.kerbSlapRR === 0 &&
        this.kerbKnockL === 0 && this.kerbKnockR === 0 &&
        cFL.slipSm < 1e-4 && cFR.slipSm < 1e-4 && cRL.slipSm < 1e-4 && cRR.slipSm < 1e-4 &&
        cFL.lockSm < 1e-4 && cFR.lockSm < 1e-4 && cRL.lockSm < 1e-4 && cRR.lockSm < 1e-4;
      if (resting) {
        outTiresL[i] = 0;
        if (!tiresMono) outTiresR[i] = 0;
        outRoadL[i] = 0;
        if (!roadMono) outRoadR[i] = 0;
        if ((++this.sampleCount & 127) === 0) this.flush();
        continue;
      }

      const moving = smoothstep(sp, 0.6, 6.5);
      const speedNorm = clamp(sp / 70, 0, 1.35);
      const frontLoad = clamp(0.5 * (ldFL + ldFR), 0, 1.35);
      const rearLoad = clamp(0.5 * (ldRL + ldRR), 0, 1.35);
      const avgLoad = clamp(0.5 * (frontLoad + rearLoad), 0, 1.35);
      const wheelHz = clamp((sp * dop) / WHEEL_CIRCUMFERENCE, 0, 75);

      // =========================================================================
      // PART A: 4-CORNER PHYSICAL RACING SLICK TIRES (outTiresL / outTiresR)
      // =========================================================================
      const sFL = cFL.step(sp, moving, slFL, ldFL, lkFL, prFL, tF, wet, off, cock, dop);
      const sFR = cFR.step(sp, moving, slFR, ldFR, lkFR, prFR, tF, wet, off, cock, dop);
      const sRL = cRL.step(sp, moving, slRL, ldRL, lkRL, 0,    tR, wet, off, cock, dop);
      const sRR = cRR.step(sp, moving, slRR, ldRR, lkRR, 0,    tR, wet, off, cock, dop);

      // Natural L/R wheel panning: crisp front stereo separation (96%/4%), grounded rear (84%/14%)
      const tMixL = sFL * 0.96 + sFR * 0.04 + sRL * 0.84 + sRR * 0.14;
      const tMixR = sFR * 0.96 + sFL * 0.04 + sRR * 0.84 + sRL * 0.14;

      // Retune perspective & road filters on SR-matched stride (~0.33 ms)
      if ((this.tuneCounter++ & this.tuneMask) === 0) {
        const tireCut = 11200 * Math.pow(3800 / 11200, cock); // 11.2 kHz chase -> 3.8 kHz cockpit!
        this.tireOutL.tune(tireCut, 0.707);
        this.tireOutR.tune(tireCut, 0.707);

        const roadCut = 10200 * Math.pow(3400 / 10200, cock); // 10.2 kHz chase -> 3.4 kHz cockpit!
        this.roadOutL.tune(roadCut, 0.707);
        this.roadOutR.tune(roadCut, 0.707);

        // Rolling asphalt bands (grounded 60–112 Hz floor + wide stereo 280–620 Hz mid + 1100–2350 Hz aggregate)
        this.asphLoC.tune(clamp((62 + sp * 0.90 - brk * 10) * dop, 60, 112), 0.95);
        const midHz = clamp((300 + sp * 5.0) * dop, 280, 620);
        this.asphMidC.tune(midHz, 0.85);
        this.asphMidL.tune(midHz * 0.97, 0.85);
        this.asphMidR.tune(midHz * 1.03, 0.85);
        const hiHz = clamp((1180 + sp * 18.0) * dop, 1100, 2350);
        this.asphHiC.tune(hiHz, 0.72);
        this.asphHiL.tune(hiHz * 0.96, 0.72);
        this.asphHiR.tune(hiHz * 1.04, 0.72);

        // Toroidal tire air-cavity Doppler split (lower Q 2.8+0.7*cock so it breathes without whistling!)
        const cavQ = 2.8 + 0.7 * cock;
        const fSplit = clamp(wheelHz * 0.95, 0, 34);
        this.cavMinus.tune(clamp((218 - fSplit) * dop, 172, 224), cavQ);
        this.cavPlus.tune(clamp((218 + fSplit) * dop, 214, 268), cavQ);

        // Crisp percussive FIA sawtooth kerb voice tuning
        const kThump = clamp((86 + sp * 0.55) * dop, 78, 128);
        const kSlap = clamp((330 + sp * 4.5) * dop, 320, 560);
        const kTub = clamp((1520 + sp * 20.0) * dop, 1450, 2650);
        this.kerbThumpL.tune(kThump, 2.1);
        this.kerbThumpR.tune(kThump * 1.04, 2.1);
        this.kerbSlapL.tune(kSlap, 1.85);
        this.kerbSlapR.tune(kSlap * 1.04, 1.85);
        this.kerbTubL.tune(kTub, 1.35);
        this.kerbTubR.tune(kTub * 1.05, 1.35);

        // Off-track deep loose-gravel plowing bed (75–118 Hz) + mid grit + loose pebble crunch (1500–3200 Hz)
        this.gravelSubL.tune(clamp((76 + sp * 0.95) * dop, 75, 115), 1.0);
        this.gravelSubR.tune(clamp((80 + sp * 1.00) * dop, 78, 118), 1.0);
        this.turfLoL.tune(clamp((285 + sp * 4.8) * dop, 260, 590), 0.95);
        this.turfLoR.tune(clamp((305 + sp * 5.0) * dop, 275, 620), 0.95);
        this.turfHiL.tune(clamp((690 + sp * 8.0) * dop, 620, 1180), 1.05);
        this.turfHiR.tune(clamp((725 + sp * 8.4) * dop, 650, 1240), 1.05);
        this.gravelCrunchL.tune(clamp((1900 + sp * 30.0) * dop, 1500, 3200), 0.85);
        this.gravelCrunchR.tune(clamp((2000 + sp * 32.0) * dop, 1500, 3200), 0.85);

        // Wet hydrodynamic water-evacuation roar (145–360 Hz) + slosh + airborne mist spray
        const hyHz = clamp((145 + sp * 2.5) * dop, 145, 360);
        this.hydroL.tune(hyHz * 0.97, 0.85);
        this.hydroR.tune(hyHz * 1.03, 0.85);
        const slHz = clamp((480 + sp * 9.5) * dop, 420, 1080);
        this.sloshL.tune(slHz * 0.97, 1.10);
        this.sloshR.tune(slHz * 1.03, 1.10);
        const spHz = clamp((2350 + sp * 32.0) * dop, 2100, 4200);
        this.sprayL.tune(spHz * 0.97, 0.80);
        this.sprayR.tune(spHz * 1.03, 0.80);

        // Aero wind buffet (42–115 Hz) & smooth broad aero shear (2100–4400 Hz)
        this.buffetL.tune(clamp(48 + sp * 0.85, 42, 112), 1.35);
        this.buffetR.tune(clamp(53 + sp * 0.90, 46, 118), 1.35);
        this.shearL.tune(clamp(2050 + sp * 40.0, 1950, 4250), 0.56);
        this.shearR.tune(clamp(2180 + sp * 42.0, 2050, 4450), 0.56);
      }

      const tHpL = this.tireChaseHPL.stepHP(tMixL);
      const tHpR = this.tireChaseHPR.stepHP(tMixR);
      const tTubL = this.tireTubL.stepBP(tMixL) * this.tireTubL.k * 0.22;
      const tTubR = this.tireTubR.stepBP(tMixR) * this.tireTubR.k * 0.22;
      const tVoicedL = (1 - cock) * tHpL + cock * (tMixL + tTubL);
      const tVoicedR = (1 - cock) * tHpR + cock * (tMixR + tTubR);
      const yTL = Math.tanh(this.tireOutL.stepLP(tVoicedL) * 0.94);
      const yTR = Math.tanh(this.tireOutR.stepLP(tVoicedR) * 0.94);

      if (tiresMono) {
        outTiresL[i] = 0.5 * (yTL + yTR);
      } else {
        outTiresL[i] = yTL;
        outTiresR[i] = yTR;
      }

      // =========================================================================
      // PART B: ROAD SURFACE, CAVITY, SEAMS, KERBS, GRAVEL, WET & AERO WIND
      // =========================================================================
      const wC = this.rngC.step(), pC = this.rngC.p, rC = this.rngC.raw;
      const wL = this.rngL.step(), pL = this.rngL.p, rL = this.rngL.raw;
      const wR = this.rngR.step(), pR = this.rngR.p, rR = this.rngR.raw;

      // Update aperiodic OU wander states
      this.texOu += this.texAlpha * (rC - this.texOu);
      this.gravelOuL += this.gravelAlpha * (rL - this.gravelOuL);
      this.gravelOuR += this.gravelAlpha * (rR - this.gravelOuR);
      this.sloshOuL += this.sloshAlpha * (rL - this.sloshOuL);
      this.sloshOuR += this.sloshAlpha * (rR - this.sloshOuR);
      this.windOuL += this.windAlpha * (rL - this.windOuL);
      this.windOuR += this.windAlpha * (rR - this.windOuR);

      const texMod = 1 + 0.16 * clamp(this.texOu * this.texNorm * 0.55, -1, 1);
      const gravLumpL = 0.55 + 0.65 * smoothstep(0.5 + 0.72 * clamp(this.gravelOuL * this.gravelNorm * 0.55, -1, 1), 0.08, 0.92);
      const gravLumpR = 0.55 + 0.65 * smoothstep(0.5 + 0.72 * clamp(this.gravelOuR * this.gravelNorm * 0.55, -1, 1), 0.08, 0.92);
      const sloshModL = 0.38 + 0.87 * smoothstep(0.5 + 0.72 * clamp(this.sloshOuL * this.sloshNorm * 0.55, -1, 1), 0.05, 0.95);
      const sloshModR = 0.38 + 0.87 * smoothstep(0.5 + 0.72 * clamp(this.sloshOuR * this.sloshNorm * 0.55, -1, 1), 0.05, 0.95);
      const windGustL = 0.52 + 0.48 * smoothstep(0.5 + 0.78 * clamp(this.windOuL * this.windNorm * 0.55, -1, 1), 0.05, 0.95);
      const windGustR = 0.52 + 0.48 * smoothstep(0.5 + 0.78 * clamp(this.windOuR * this.windNorm * 0.55, -1, 1), 0.05, 0.95);

      let roadC = 0;
      let roadL = 0;
      let roadR = 0;

      // 1. Speed- & Load-Coupled Asphalt Aggregate Rolling Roar
      const onAsphalt = 1 - 0.78 * off;
      const rollEnv = moving * Math.pow(speedNorm, 0.88) * avgLoad * onAsphalt * texMod;
      if (rollEnv > 1e-4) {
        this.wheelPhase += wheelHz * this.invRate;
        if (this.wheelPhase >= 1) this.wheelPhase -= Math.floor(this.wheelPhase);
        const rotMod = 1 + 0.055 * Math.sin(this.wheelPhase * TWO_PI);

        const asphLo = this.asphLoC.stepBP(pC * 0.85 + wC * 0.15) * this.asphLoC._unitBP;
        const asphMidC = this.asphMidC.stepBP(pC * 0.86 + wC * 0.14) * this.asphMidC._unitBP;
        const asphMidL = this.asphMidL.stepBP(pL * 0.86 + wL * 0.14) * this.asphMidL._unitBP;
        const asphMidR = this.asphMidR.stepBP(pR * 0.86 + wR * 0.14) * this.asphMidR._unitBP;
        const asphHiC = this.asphHiC.stepBP(pC * 0.55 + wC * 0.45) * this.asphHiC._unitBP;
        const asphHiL = this.asphHiL.stepBP(pL * 0.55 + wL * 0.45) * this.asphHiL._unitBP;
        const asphHiR = this.asphHiR.stepBP(pR * 0.55 + wR * 0.45) * this.asphHiR._unitBP;

        const brakeRumble = 1 + 0.34 * brk;
        const loGain = (0.088 + 0.058 * cock) * brakeRumble;
        const midGain = (0.105 + 0.048 * cock) * rotMod;
        // Pink-balanced 1.1–2.35 kHz aggregate texture + continuous-PSD tread air-pumping floor (flat non-tonal cockpit!)
        const hiChase = 0.022 + 0.068 * smoothstep(sp, 41, 52);
        const hiCock = 0.196 * (0.58 + 0.42 * smoothstep(sp, 14, 46));
        const hiGain = hiChase * (1 - cock) + hiCock * cock;
        const airPump = (0.002 + 0.068 * cock) * rollEnv;

        // Grounded mono-center floor weight + ~42% center / ~58% decorrelated L+R mid & hi -> stereoCorr ~0.68–0.76!
        roadC += (asphLo * loGain + asphMidC * midGain * 0.42 + asphHiC * hiGain * 0.42) * rollEnv;
        roadL += (asphMidL * midGain * 0.58 + asphHiL * hiGain * 0.58) * rollEnv + wL * airPump;
        roadR += (asphMidR * midGain * 0.58 + asphHiR * hiGain * 0.58) * rollEnv + wR * airPump;

        // 2. Subtle Toroidal Tire Air-Cavity Resonance (~218 Hz +/- f_wheel Doppler Split, split L/R!)
        const cavRate = clamp(24 + sp * 4.2, 20, 340);
        if (this.rngC.rand01() < clamp(cavRate * this.invRate, 0, 0.18)) {
          this.cavMicroEnv = clamp(this.cavMicroEnv + 0.42 + 0.48 * Math.abs(rC), 0, 1.2);
        }
        const cavExcL = (pC * 0.60 + pL * 0.40) * (0.55 + 0.65 * this.cavMicroEnv);
        const cavExcR = (pC * 0.60 + pR * 0.40) * (0.55 + 0.65 * this.cavMicroEnv);
        const cM = this.cavMinus.stepBP(cavExcL) * this.cavMinus._unitBP;
        const cP = this.cavPlus.stepBP(cavExcR) * this.cavPlus._unitBP;
        const cavLevel = (0.011 + 0.016 * cock) * rollEnv * (0.72 + 0.28 * smoothstep(sp, 14, 48));
        roadL += (cM * 0.65 + cP * 0.35) * cavLevel;
        roadR += (cM * 0.35 + cP * 0.65) * cavLevel;
        this.cavMicroEnv *= this.cavMicroDecay;
        if (this.cavMicroEnv <= 0.0004) this.cavMicroEnv = 0;
      }

      // 3. Wheelbase-Delayed Asphalt Expansion-Joint / Tar-Strip Thumps (damped pitch-dropping ba-dum!)
      if (sp > 4.5 && off < 0.5 && avgLoad > 0.20) {
        this.seamDist += sp * this.invRate;
        if (this.seamDist >= this.nextSeamDist) {
          this.seamDist = 0;
          this.nextSeamDist = 16.0 + 12.0 * this.rngC.rand01(); // 16–28 m stochastic spacing
          const sev = (0.55 + 0.45 * this.rngC.rand01()) * smoothstep(sp, 5, 22) * (1 - off);
          this.frontSeamEnv = clamp(this.frontSeamEnv + sev * frontLoad, 0, 1.4);
          this.frontSeamPhase = 0;
          this.rearSeamTimer = WHEELBASE_M / Math.max(sp, 4.5);
          this.rearSeamPending = sev * rearLoad * 0.90;
        }
      }
      if (this.rearSeamPending > 0) {
        this.rearSeamTimer -= this.invRate;
        if (this.rearSeamTimer <= 0) {
          this.rearSeamEnv = clamp(this.rearSeamEnv + this.rearSeamPending, 0, 1.4);
          this.rearSeamPhase = 0;
          this.rearSeamPending = 0;
        }
      }
      if (this.frontSeamEnv > 0.0004 || this.rearSeamEnv > 0.0004) {
        // +3 dB chassis sub-thump conduction in cockpit
        const seamGain = 0.095 + 0.075 * cock;
        if (this.frontSeamEnv > 0.0004) {
          // Damped pitch-dropping front carcass impulse (108 -> 54 Hz over ~20 ms)
          const fHz = 54 + 54 * clamp(this.frontSeamEnv, 0, 1);
          this.frontSeamPhase += fHz * TWO_PI * this.invRate;
          const fImp = Math.sin(this.frontSeamPhase) * this.frontSeamEnv;
          const fExc = this.frontSeamEnv * (pC * 0.85 + wC * 0.20);
          const fB = this.seamFBody.stepBP(fExc) * this.seamFBody._unitBP;
          const fS = this.seamFSlap.stepBP(fExc) * this.seamFSlap._unitBP;
          roadC += (fImp * 0.34 + fB * 0.48 + fS * 0.22) * seamGain;
          this.frontSeamEnv *= this.seamDecayF;
          if (this.frontSeamEnv <= 0.0004) this.frontSeamEnv = 0;
        }
        if (this.rearSeamEnv > 0.0004) {
          // Damped pitch-dropping rear carcass impulse (88 -> 44 Hz over ~14 ms)
          const rHz = 44 + 44 * clamp(this.rearSeamEnv, 0, 1);
          this.rearSeamPhase += rHz * TWO_PI * this.invRate;
          const rImp = Math.sin(this.rearSeamPhase) * this.rearSeamEnv;
          const rExc = this.rearSeamEnv * (pC * 0.88 + wC * 0.18);
          const rB = this.seamRBody.stepBP(rExc) * this.seamRBody._unitBP;
          const rS = this.seamRSlap.stepBP(rExc) * this.seamRSlap._unitBP;
          roadC += (rImp * 0.38 + rB * 0.50 + rS * 0.18) * seamGain;
          this.rearSeamEnv *= this.seamDecayR;
          if (this.rearSeamEnv <= 0.0004) this.rearSeamEnv = 0;
        }
      }

      // 4. Crisp Percussive Two-Axle Phase-Offset FIA Sawtooth Kerb Impacts (split F/R envelopes!)
      const toothStep = (sp / KERB_TOOTH_M) * this.invRate;
      const kerbSpeedGate = smoothstep(sp, 3.5, 14.0);
      const kerbGain = 0.56 + 0.22 * cock; // +3 dB cockpit monocoque kerb sub-thump, strong L/R separation!
      if (kbL > 0.02 || this.kerbEnvLF > 0.0004 || this.kerbEnvLR > 0.0004 || this.kerbSlapLF > 0.0004 || this.kerbSlapLR > 0.0004 || this.kerbKnockL > 0.0004) {
        this.kerbPhaseLF += toothStep;
        this.kerbPhaseLR += toothStep;
        if (this.kerbPhaseLF >= 1) {
          this.kerbPhaseLF -= 0.94 + 0.12 * this.rngL.rand01();
          if (kbL > 0.02 && kerbSpeedGate > 0.01) {
            const hit = kbL * kerbSpeedGate * (0.76 + 0.30 * Math.abs(rL)) * clamp(0.45 + 0.55 * ldFL, 0.3, 1.3);
            this.kerbEnvLF = Math.max(this.kerbEnvLF, clamp(hit, 0, 1.35));
            this.kerbSlapLF = Math.max(this.kerbSlapLF, clamp(hit * 1.05, 0, 1.35));
            this.kerbPhLF = 0;
            this.kerbJitLF = 0.90 + 0.20 * this.rngL.rand01();
            this.kerbKnockL = Math.max(this.kerbKnockL, clamp(hit * 1.10, 0, 1.35));
          }
        }
        if (this.kerbPhaseLR >= 1) {
          this.kerbPhaseLR -= 0.94 + 0.12 * this.rngC.rand01();
          if (kbL > 0.02 && kerbSpeedGate > 0.01) {
            const hit = kbL * kerbSpeedGate * (0.68 + 0.28 * Math.abs(rC)) * clamp(0.45 + 0.55 * ldRL, 0.3, 1.3);
            this.kerbEnvLR = Math.max(this.kerbEnvLR, clamp(hit * 0.90, 0, 1.25));
            this.kerbSlapLR = Math.max(this.kerbSlapLR, clamp(hit * 0.92, 0, 1.25));
            this.kerbPhLR = 0;
            this.kerbJitLR = 0.90 + 0.20 * this.rngC.rand01();
            this.kerbKnockL = Math.max(this.kerbKnockL, clamp(hit * 0.85, 0, 1.25));
          }
        }
        let impL = 0;
        if (this.kerbEnvLF > 0.0004) {
          this.kerbPhLF += (58 + 67 * clamp(this.kerbEnvLF, 0, 1)) * this.kerbJitLF * TWO_PI * this.invRate;
          impL += Math.sin(this.kerbPhLF) * this.kerbEnvLF;
          this.kerbEnvLF *= this.kerbSubDecay;
          if (this.kerbEnvLF <= 0.0004) this.kerbEnvLF = 0;
        }
        if (this.kerbEnvLR > 0.0004) {
          this.kerbPhLR += (48 + 50 * clamp(this.kerbEnvLR, 0, 1)) * this.kerbJitLR * TWO_PI * this.invRate;
          impL += Math.sin(this.kerbPhLR) * this.kerbEnvLR * 0.88;
          this.kerbEnvLR *= this.kerbSubDecay;
          if (this.kerbEnvLR <= 0.0004) this.kerbEnvLR = 0;
        }
        const slapEnvL = this.kerbSlapLF + this.kerbSlapLR * 0.85;
        const kThL = this.kerbThumpL.stepBP((this.kerbEnvLF + this.kerbEnvLR) * (pL * 0.86 + wL * 0.14)) * this.kerbThumpL._unitBP;
        const kSlL = this.kerbSlapL.stepBP(slapEnvL * (pL * 0.65 + wL * 0.35)) * this.kerbSlapL._unitBP;
        const kTbL = this.kerbTubL.stepBP(this.kerbKnockL * (wL * 0.78 + pL * 0.22)) * this.kerbTubL._unitBP;
        const kerbSigL = (impL * 0.40 + kThL * 0.32 + kSlL * 0.64 + kTbL * (0.42 + 0.30 * cock)) * kerbGain;
        roadL += kerbSigL * 0.95;
        roadR += kerbSigL * 0.06;
        this.kerbSlapLF *= this.kerbSlapDecay;
        if (this.kerbSlapLF <= 0.0004) this.kerbSlapLF = 0;
        this.kerbSlapLR *= this.kerbSlapDecay;
        if (this.kerbSlapLR <= 0.0004) this.kerbSlapLR = 0;
        this.kerbKnockL *= this.kerbKnockDecay;
        if (this.kerbKnockL <= 0.0004) this.kerbKnockL = 0;
      }

      if (kbR > 0.02 || this.kerbEnvRF > 0.0004 || this.kerbEnvRR > 0.0004 || this.kerbSlapRF > 0.0004 || this.kerbSlapRR > 0.0004 || this.kerbKnockR > 0.0004) {
        this.kerbPhaseRF += toothStep;
        this.kerbPhaseRR += toothStep;
        if (this.kerbPhaseRF >= 1) {
          this.kerbPhaseRF -= 0.94 + 0.12 * this.rngR.rand01();
          if (kbR > 0.02 && kerbSpeedGate > 0.01) {
            const hit = kbR * kerbSpeedGate * (0.76 + 0.30 * Math.abs(rR)) * clamp(0.45 + 0.55 * ldFR, 0.3, 1.3);
            this.kerbEnvRF = Math.max(this.kerbEnvRF, clamp(hit, 0, 1.35));
            this.kerbSlapRF = Math.max(this.kerbSlapRF, clamp(hit * 1.05, 0, 1.35));
            this.kerbPhRF = 0;
            this.kerbJitRF = 0.90 + 0.20 * this.rngR.rand01();
            this.kerbKnockR = Math.max(this.kerbKnockR, clamp(hit * 1.10, 0, 1.35));
          }
        }
        if (this.kerbPhaseRR >= 1) {
          this.kerbPhaseRR -= 0.94 + 0.12 * this.rngC.rand01();
          if (kbR > 0.02 && kerbSpeedGate > 0.01) {
            const hit = kbR * kerbSpeedGate * (0.68 + 0.28 * Math.abs(rC)) * clamp(0.45 + 0.55 * ldRR, 0.3, 1.3);
            this.kerbEnvRR = Math.max(this.kerbEnvRR, clamp(hit * 0.90, 0, 1.25));
            this.kerbSlapRR = Math.max(this.kerbSlapRR, clamp(hit * 0.92, 0, 1.25));
            this.kerbPhRR = 0;
            this.kerbJitRR = 0.90 + 0.20 * this.rngC.rand01();
            this.kerbKnockR = Math.max(this.kerbKnockR, clamp(hit * 0.85, 0, 1.25));
          }
        }
        let impR = 0;
        if (this.kerbEnvRF > 0.0004) {
          this.kerbPhRF += (58 + 67 * clamp(this.kerbEnvRF, 0, 1)) * this.kerbJitRF * TWO_PI * this.invRate;
          impR += Math.sin(this.kerbPhRF) * this.kerbEnvRF;
          this.kerbEnvRF *= this.kerbSubDecay;
          if (this.kerbEnvRF <= 0.0004) this.kerbEnvRF = 0;
        }
        if (this.kerbEnvRR > 0.0004) {
          this.kerbPhRR += (48 + 50 * clamp(this.kerbEnvRR, 0, 1)) * this.kerbJitRR * TWO_PI * this.invRate;
          impR += Math.sin(this.kerbPhRR) * this.kerbEnvRR * 0.88;
          this.kerbEnvRR *= this.kerbSubDecay;
          if (this.kerbEnvRR <= 0.0004) this.kerbEnvRR = 0;
        }
        const slapEnvR = this.kerbSlapRF + this.kerbSlapRR * 0.85;
        const kThR = this.kerbThumpR.stepBP((this.kerbEnvRF + this.kerbEnvRR) * (pR * 0.86 + wR * 0.14)) * this.kerbThumpR._unitBP;
        const kSlR = this.kerbSlapR.stepBP(slapEnvR * (pR * 0.65 + wR * 0.35)) * this.kerbSlapR._unitBP;
        const kTbR = this.kerbTubR.stepBP(this.kerbKnockR * (wR * 0.78 + pR * 0.22)) * this.kerbTubR._unitBP;
        const kerbSigR = (impR * 0.40 + kThR * 0.32 + kSlR * 0.64 + kTbR * (0.42 + 0.30 * cock)) * kerbGain;
        roadR += kerbSigR * 0.95;
        roadL += kerbSigR * 0.06;
        this.kerbSlapRF *= this.kerbSlapDecay;
        if (this.kerbSlapRF <= 0.0004) this.kerbSlapRF = 0;
        this.kerbSlapRR *= this.kerbSlapDecay;
        if (this.kerbSlapRR <= 0.0004) this.kerbSlapRR = 0;
        this.kerbKnockR *= this.kerbKnockDecay;
        if (this.kerbKnockR <= 0.0004) this.kerbKnockR = 0;
      }

      // Symmetrical tarmac crest / suspension compression bump (zero sawtooth!)
      const symBump = 0.5 * (bmL + bmR);
      if (symBump > 0.02 && moving > 0.01) {
        const bSig = this.bumpF.stepBP(pC * 0.90 + wC * 0.10) * this.bumpF._unitBP;
        roadC += bSig * symBump * moving * (0.11 + 0.06 * cock);
      }

      // 5. Off-Track Deep Loose-Gravel Plowing Bed + Per-Strike Randomized Hollow Carbon Stone Pings!
      if (off > 0.02 && moving > 0.01) {
        const turfEnv = off * moving * clamp(sp / 24, 0.15, 1.25);
        const gSubL = this.gravelSubL.stepBP(pL * 0.88 + wL * 0.12) * this.gravelSubL._unitBP * gravLumpL;
        const gSubR = this.gravelSubR.stepBP(pR * 0.88 + wR * 0.12) * this.gravelSubR._unitBP * gravLumpR;
        const tLoL = this.turfLoL.stepBP(pL * 0.72 + wL * 0.28) * this.turfLoL._unitBP;
        const tLoR = this.turfLoR.stepBP(pR * 0.72 + wR * 0.28) * this.turfLoR._unitBP;
        const tHiL = this.turfHiL.stepBP(pL * 0.54 + wL * 0.46) * this.turfHiL._unitBP;
        const tHiR = this.turfHiR.stepBP(pR * 0.54 + wR * 0.46) * this.turfHiR._unitBP;
        const gCrL = this.gravelCrunchL.stepBP(wL * 0.72 + pL * 0.28) * this.gravelCrunchL._unitBP * gravLumpL;
        const gCrR = this.gravelCrunchR.stepBP(wR * 0.72 + pR * 0.28) * this.gravelCrunchR._unitBP * gravLumpR;
        const subGain = 0.095 + 0.028 * cock;
        roadL += (gSubL * subGain + tLoL * 0.105 + tHiL * 0.064 + gCrL * 0.092) * turfEnv;
        roadR += (gSubR * subGain + tLoR * 0.105 + tHiR * 0.064 + gCrR * 0.092) * turfEnv;

        // Bursty clustered stochastic gravel-stone pings (14 + sp * 1.4, max 55/sec/side, randomized 1350–4900 Hz, Q 3.8–6.8!)
        const baseStoneRate = clamp(off * (14 + sp * 1.4), 0, 55);
        const probL = clamp(baseStoneRate * (0.45 + 0.95 * gravLumpL) * this.invRate, 0, 0.08);
        const probR = clamp(baseStoneRate * (0.45 + 0.95 * gravLumpR) * this.invRate, 0, 0.08);
        let pInL0 = 0, pInL1 = 0, pInL2 = 0;
        let pInR0 = 0, pInR1 = 0, pInR2 = 0;
        if (this.rngL.rand01() < probL) {
          const slot = this.pingIdxL;
          this.pingIdxL = (slot + 1) % 3;
          const freq = 1350 + 3550 * this.rngL.rand01();
          const q = 3.8 + 3.0 * this.rngL.rand01();
          const pSvf = this.pingL[slot];
          pSvf.tune(freq, q);
          const imp = (0.42 + 0.58 * Math.abs(rL)) * (rC >= 0 ? 1 : -1) * (0.42 / pSvf.a2);
          if (slot === 0) pInL0 = imp; else if (slot === 1) pInL1 = imp; else pInL2 = imp;
        }
        if (this.rngR.rand01() < probR) {
          const slot = this.pingIdxR;
          this.pingIdxR = (slot + 1) % 3;
          const freq = 1350 + 3550 * this.rngR.rand01();
          const q = 3.8 + 3.0 * this.rngR.rand01();
          const pSvf = this.pingR[slot];
          pSvf.tune(freq, q);
          const imp = (0.42 + 0.58 * Math.abs(rR)) * (rC < 0 ? 1 : -1) * (0.42 / pSvf.a2);
          if (slot === 0) pInR0 = imp; else if (slot === 1) pInR1 = imp; else pInR2 = imp;
        }
        const pingGain = (0.72 + 0.08 * cock) * clamp(off, 0, 1);
        const pkL = (this.pingL[0].stepBP(pInL0) + this.pingL[1].stepBP(pInL1) + this.pingL[2].stepBP(pInL2)) * 0.44 * pingGain;
        const pkR = (this.pingR[0].stepBP(pInR0) + this.pingR[1].stepBP(pInR1) + this.pingR[2].stepBP(pInR2)) * 0.44 * pingGain;
        roadL += pkL * 0.85 + pkR * 0.18;
        roadR += pkR * 0.85 + pkL * 0.18;
      } else {
        // Let any active stone ping resonators ring out naturally without abrupt cutoff!
        const pkL = (this.pingL[0].stepBP(0) + this.pingL[1].stepBP(0) + this.pingL[2].stepBP(0)) * 0.14;
        const pkR = (this.pingR[0].stepBP(0) + this.pingR[1].stepBP(0) + this.pingR[2].stepBP(0)) * 0.14;
        roadL += pkL * 0.85 + pkR * 0.18;
        roadR += pkR * 0.85 + pkL * 0.18;
      }

      // 6. Wet Hydrodynamic Water-Evacuation Roar, Swirling Slosh, Pink-Heavy Spray & Randomized Rain Splats
      if (wet > 0.02) {
        const wakeEnv = wet * moving * (0.24 + 0.86 * speedNorm) * clamp(0.45 + 0.55 * avgLoad, 0.3, 1.3);
        if (wakeEnv > 1e-4) {
          // Low-mid hydrodynamic water-evacuation roar (145–360 Hz modulated by slow L/R puddle surges!)
          const hyL = this.hydroL.stepBP(pL * 0.86 + wL * 0.14) * this.hydroL._unitBP * sloshModL;
          const hyR = this.hydroR.stepBP(pR * 0.86 + wR * 0.14) * this.hydroR._unitBP * sloshModR;
          // Swirling liquid-sheet slosh (420–1080 Hz)
          const slL = this.sloshL.stepBP(pL * 0.68 + wL * 0.32) * this.sloshL._unitBP * sloshModL;
          const slR = this.sloshR.stepBP(pR * 0.68 + wR * 0.32) * this.sloshR._unitBP * sloshModR;
          // Airborne tire-wake mist spray (crisp open-air wet mist in chase, smoothly damped in cockpit)
          const spL = this.sprayL.stepBP(pL * 0.40 + wL * 0.60) * this.sprayL._unitBP;
          const spR = this.sprayR.stepBP(pR * 0.40 + wR * 0.60) * this.sprayR._unitBP;
          const hydroGain = (0.150 + 0.032 * cock) * wakeEnv;
          const sloshGain = (0.028 + 0.008 * (1 - cock)) * wakeEnv;
          const sprayGain = (0.142 * (1 - 0.86 * Math.sqrt(cock))) * wakeEnv;
          roadL += hyL * hydroGain + slL * sloshGain + spL * sprayGain;
          roadR += hyR * hydroGain + slR * sloshGain + spR * sprayGain;
        }
      }

      // Discrete Poisson randomized raindrop water splats (1500–4800 Hz, damped Q 3.5–5.5) + smooth ring-out!
      const rainGate = wet > 0.02 ? smoothstep(wet, 0.25, 0.88) : 0;
      const rainTail =
        Math.abs(this.rainDropL1.ic1eq) + Math.abs(this.rainDropL1.ic2eq) +
        Math.abs(this.rainDropL2.ic1eq) + Math.abs(this.rainDropL2.ic2eq) +
        Math.abs(this.rainDropR1.ic1eq) + Math.abs(this.rainDropR1.ic2eq) +
        Math.abs(this.rainDropR2.ic1eq) + Math.abs(this.rainDropR2.ic2eq) > 1e-5;
      if (rainGate > 0.005) {
        const dropRate = clamp(rainGate * (26 + sp * 2.8), 0, 150);
        const dropProb = clamp(dropRate * this.invRate, 0, 0.12);
        let dL1 = 0, dL2 = 0, dR1 = 0, dR2 = 0;
        if (this.rngL.rand01() < dropProb) {
          const slot = this.rainIdxL;
          this.rainIdxL = slot ^ 1;
          const freq = 1500 + 3300 * this.rngL.rand01();
          const q = 3.5 + 2.0 * this.rngL.rand01();
          const impBase = (0.38 + 0.62 * Math.abs(rL)) * (rC >= 0 ? 1 : -1);
          if (slot === 0) { this.rainDropL1.tune(freq, q); dL1 = impBase * (0.24 / this.rainDropL1.a2); }
          else { this.rainDropL2.tune(freq, q); dL2 = impBase * (0.24 / this.rainDropL2.a2); }
        }
        if (this.rngR.rand01() < dropProb) {
          const slot = this.rainIdxR;
          this.rainIdxR = slot ^ 1;
          const freq = 1500 + 3300 * this.rngR.rand01();
          const q = 3.5 + 2.0 * this.rngR.rand01();
          const impBase = (0.38 + 0.62 * Math.abs(rR)) * (rC < 0 ? 1 : -1);
          if (slot === 0) { this.rainDropR1.tune(freq, q); dR1 = impBase * (0.24 / this.rainDropR1.a2); }
          else { this.rainDropR2.tune(freq, q); dR2 = impBase * (0.24 / this.rainDropR2.a2); }
        }
        const dropGain = (0.12 + 0.09 * cock) * rainGate;
        roadL += (this.rainDropL1.stepBP(dL1) * 0.48 + this.rainDropL2.stepBP(dL2) * 0.42) * dropGain;
        roadR += (this.rainDropR1.stepBP(dR1) * 0.48 + this.rainDropR2.stepBP(dR2) * 0.42) * dropGain;
      } else if (rainTail) {
        // Ring out remaining raindrop splats cleanly with zero input when rain stops!
        const tailGain = 0.14 + 0.10 * cock;
        roadL += (this.rainDropL1.stepBP(0) * 0.48 + this.rainDropL2.stepBP(0) * 0.42) * tailGain;
        roadR += (this.rainDropR1.stepBP(0) * 0.48 + this.rainDropR2.stepBP(0) * 0.42) * tailGain;
      }

      // 7. Layered Aero Wind: Organic OU Buffet (42–115 Hz) + Smooth Aero Shear (600–2200 Hz)
      if (sp > 6 && cWind > 0.01) {
        const sp2 = speedNorm * speedNorm;
        const yawL = 1 + 0.22 * yaw;
        const yawR = 1 - 0.22 * yaw;

        // Low-frequency turbulent buffet (> 24 m/s -> clean stereo at 24 m/s coast, rich at race speeds!)
        const buffetEnv = smoothstep(sp, 22, 68) * cWind * (0.045 + 0.040 * cock);
        if (buffetEnv > 1e-4) {
          const bL = this.buffetL.stepBP(pL * 0.90 + wL * 0.10) * this.buffetL._unitBP * windGustL;
          const bR = this.buffetR.stepBP(pR * 0.90 + wR * 0.10) * this.buffetR._unitBP * windGustR;
          roadL += (bL * 0.78 + bR * 0.22) * buffetEnv * yawL;
          roadR += (bR * 0.78 + bL * 0.22) * buffetEnv * yawR;
        }

        // Smooth speed-squared aero shear (mostly center-coherent at low speed, opens naturally at high speed)
        const shearEnv = sp2 * cWind * (0.068 * (1 - 0.32 * cock));
        const shL = this.shearL.stepBP(wL * 0.80 + pL * 0.20) * this.shearL._unitBP;
        const shR = this.shearR.stepBP(wR * 0.80 + pR * 0.20) * this.shearR._unitBP;
        const shWid = 0.16 + 0.38 * smoothstep(sp, 30, 68);
        const shMid = 0.5 * (shL + shR);
        roadL += (shMid * (1 - shWid) + shL * shWid) * shearEnv * yawL;
        roadR += (shMid * (1 - shWid) + shR * shWid) * shearEnv * yawR;
      }

      const rMixL = this.roadHPL.stepHP(roadC + roadL);
      const rMixR = this.roadHPR.stepHP(roadC + roadR);
      const rTubL = this.roadTubL.stepBP(rMixL) * this.roadTubL.k * 0.12 * cock;
      const rTubR = this.roadTubR.stepBP(rMixR) * this.roadTubR.k * 0.12 * cock;
      const yRL = Math.tanh(this.roadOutL.stepLP(rMixL + rTubL) * 1.02);
      const yRR = Math.tanh(this.roadOutR.stepLP(rMixR + rTubR) * 1.02);

      if (roadMono) {
        outRoadL[i] = 0.5 * (yRL + yRR);
      } else {
        outRoadL[i] = yRL;
        outRoadR[i] = yRR;
      }

      // Deterministic per-128-sample denormal flush -> 100% bit-exact across ANY render quantum!
      if ((++this.sampleCount & 127) === 0) this.flush();
    }
  }
}

if (typeof registerProcessor === "function") {
  registerProcessor("ar01-tires-road", class extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        { name: "speed",     defaultValue: 0,  minValue: 0,   maxValue: 150 },
        { name: "slipFL",    defaultValue: 0,  minValue: 0,   maxValue: 4 },
        { name: "slipFR",    defaultValue: 0,  minValue: 0,   maxValue: 4 },
        { name: "slipRL",    defaultValue: 0,  minValue: 0,   maxValue: 4 },
        { name: "slipRR",    defaultValue: 0,  minValue: 0,   maxValue: 4 },
        { name: "loadFL",    defaultValue: 1,  minValue: 0,   maxValue: 1.5 },
        { name: "loadFR",    defaultValue: 1,  minValue: 0,   maxValue: 1.5 },
        { name: "loadRL",    defaultValue: 1,  minValue: 0,   maxValue: 1.5 },
        { name: "loadRR",    defaultValue: 1,  minValue: 0,   maxValue: 1.5 },
        { name: "lockFL",    defaultValue: 0,  minValue: 0,   maxValue: 1 },
        { name: "lockFR",    defaultValue: 0,  minValue: 0,   maxValue: 1 },
        { name: "lockRL",    defaultValue: 0,  minValue: 0,   maxValue: 1 },
        { name: "lockRR",    defaultValue: 0,  minValue: 0,   maxValue: 1 },
        { name: "preLockFL", defaultValue: 0,  minValue: 0,   maxValue: 1 },
        { name: "preLockFR", defaultValue: 0,  minValue: 0,   maxValue: 1 },
        { name: "tempF",     defaultValue: 80, minValue: 20,  maxValue: 140 },
        { name: "tempR",     defaultValue: 80, minValue: 20,  maxValue: 140 },
        { name: "kerbL",     defaultValue: 0,  minValue: 0,   maxValue: 1 },
        { name: "kerbR",     defaultValue: 0,  minValue: 0,   maxValue: 1 },
        { name: "bumpL",     defaultValue: 0,  minValue: 0,   maxValue: 1 },
        { name: "bumpR",     defaultValue: 0,  minValue: 0,   maxValue: 1 },
        { name: "offTrack",  defaultValue: 0,  minValue: 0,   maxValue: 1 },
        { name: "wetness",   defaultValue: 0,  minValue: 0,   maxValue: 1 },
        { name: "brake",     defaultValue: 0,  minValue: 0,   maxValue: 1 },
        { name: "cockpit",   defaultValue: 0,  minValue: 0,   maxValue: 1 },
        { name: "camWind",   defaultValue: 1,  minValue: 0,   maxValue: 2 },
        { name: "yaw",       defaultValue: 0,  minValue: -1,  maxValue: 1 },
        { name: "doppler",   defaultValue: 1,  minValue: 0.5, maxValue: 1.8 },
      ];
    }

    synth = new TiresRoadSynth(sampleRate);

    process(_, outputs, params) {
      const oTires = outputs[0];
      const oRoad = outputs[1];
      if (!oTires || oTires.length === 0 || !oRoad || oRoad.length === 0) return true;
      const tL = oTires[0], tR = oTires[1] || tL;
      const rL = oRoad[0],  rR = oRoad[1] || rL;
      this.synth.render(tL, tR, rL, rR, params);
      return true;
    }
  });
}
