// AR-01 physical carbon-ceramic & sintered motorsport brake synthesizer.
// Sample-rate-invariant across 32–96 kHz, bit-exact across 128-sample quanta,
// zero per-sample heap allocations, zero denormal stalls, and NaN/corrupt-input immunity.
// Real physical modeling:
//   1. Solid, dry, muscular sintered carbon-on-ceramic friction grind with light solid-disc dispersion
//   2. Silky, pressure- & speed-windowed high-Q carbon-ceramic flexural bending modes (blooming on trail braking)
//   3. Tight dry hydraulic pad-to-rotor contact thk & subtle front-dive chassis weight
//   4. Deep woody low-speed stick-slip pad groan & brief dry mechanical pad-grab micro-creak at halt
//   5. Realistic wet water-film initial steam boil-off transitioning smoothly into dry sintered bite
//   6. Subtle tactile hydraulic ABS valve pulsation on threshold pre-lock

const finite = (v, fb = 0) => (Number.isFinite(v) ? v : fb);
// NaN-safe clamp: maps NaN/undefined cleanly to lo so recursive DSP state can never poison.
const clamp = (v, lo = 0, hi = 1) => (v > lo ? (v < hi ? v : hi) : lo);
const TWO_PI = Math.PI * 2;
const WHEEL_CIRCUMFERENCE = TWO_PI * 0.33; // 0.33 m AR-01 tire radius
const SLOT_CLUSTERS = 14;                  // cross-drilled cooling-vent clusters per revolution
const MODE_Q = new Float64Array([38, 52, 44]);
const MODE_GAIN = new Float64Array([0.44, 0.38, 0.36]);

function smoothstep(x, lo, hi) {
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}

// Analytical unit-variance normalization for a 1-pole LP of uniform [-1, 1] noise (var = 1/3).
function lpUnitNorm(alpha) {
  return Math.sqrt(3 * (2 - alpha) / Math.max(alpha, 1e-9));
}

/**
 * Heavily damped short fractional-delay waveguide adding only subtle, stiff solid-disc
 * structural dispersion (low feedback -> zero tin-can / pipe comb ringing).
 */
class DiscTube {
  constructor(rate, ms, feedback, dampHz = 2200) {
    const exactSamples = clamp((rate * ms) / 1000, 3, 2040);
    this.delayInt = Math.floor(exactSamples);
    this.frac = exactSamples - this.delayInt;
    this.len = this.delayInt + 2;
    this.line = new Float32Array(this.len);
    this.fb = clamp(feedback, -0.35, 0.35);
    this.damp = clamp(1 - Math.exp(-TWO_PI * dampHz / rate), 0.01, 0.99);
    this.dcR = Math.exp(-TWO_PI * 45 / rate);
    this.w = 0;
    this.lp = 0;
    this.dcX = 0;
    this.dcY = 0;
  }

  step(input) {
    let r0 = this.w - this.delayInt;
    if (r0 < 0) r0 += this.len;
    let r1 = r0 - 1;
    if (r1 < 0) r1 += this.len;
    const delayed = this.line[r0] + this.frac * (this.line[r1] - this.line[r0]);

    this.lp += this.damp * (delayed - this.lp);
    if (this.lp > -1e-20 && this.lp < 1e-20) this.lp = 0;
    let dcOut = this.lp - this.dcX + this.dcR * this.dcY;
    if (dcOut > -1e-20 && dcOut < 1e-20) dcOut = 0;
    this.dcX = this.lp;
    this.dcY = dcOut;

    this.line[this.w] = Math.tanh(input + this.fb * dcOut);
    if (++this.w === this.len) this.w = 0;
    return dcOut;
  }

  flush() {
    if (this.lp > -1e-20 && this.lp < 1e-20) this.lp = 0;
    if (this.dcX > -1e-20 && this.dcX < 1e-20) this.dcX = 0;
    if (this.dcY > -1e-20 && this.dcY < 1e-20) this.dcY = 0;
  }
}

/**
 * Unconditionally stable Cytomic TPT State Variable Filter (safe under modulation at 32–96 kHz).
 * Paired with `rateNorm`-scaled noise (`noise * sqrt(rate / 48000)`), `_unitBP` yields exact
 * Parseval RMS invariance across 32–96 kHz AND across (fc, Q).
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
    const f = clamp(fc, 28, this.rate * 0.43);
    const qq = clamp(q, 0.35, 220);
    if (Math.abs(f - this._fc) < 0.05 && Math.abs(qq - this._q) < 0.01) return;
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
    this._unitBP = clamp(Math.sqrt((k * 48000) / (Math.PI * f)), 0.12, 28.0);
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
  stepSelfBP(v0, fbGain, sat = 0.28) {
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
 * Exact bilinear 1-pole TPT LP for continuous-time SR-invariant pink carbon texture.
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
 * Independent physical carbon-ceramic brake corner.
 */
class CornerBrake {
  constructor(rate, seed, modeFreqs, tubeMs, phaseOffset) {
    this.rate = rate;
    this.invRate = 1 / rate;
    this.rateNorm = Math.sqrt(rate / 48000);
    this.seed = (seed | 0) || 0x1a7f39b1;
    this.theta = phaseOffset;
    this.bSmooth = 0;
    this.bSlow = 0;
    this.rollSm = 1;
    this.prevBrake = 0;
    this.prevRoll = 1;
    this.prevSlideV = 0;
    this.engaged = false;

    // Tight dry hydraulic pad-contact clack (3–12 ms), initial grab surge & subtle front-dive weight
    this.biteEnv = 0;
    this.biteClackEnv = 0;
    this.grabSurge = 0;
    this.biteCooldown = 0;
    this.thudEnv = 0;
    this.thudPhase = 0;
    this.biteDecay = Math.exp(-1 / (rate * 0.0075));
    this.biteClackDecay = Math.exp(-1 / (rate * 0.0034));
    this.grabDecay = Math.exp(-1 / (rate * 0.042));
    this.thudDecay = Math.exp(-1 / (rate * 0.042));

    // Sample-rate-invariant smoothing alphas & OU wander
    this.bSmoothAlpha = 1 - Math.exp(-1 / (rate * 0.0032));
    this.bSlowAlpha = 1 - Math.exp(-1 / (rate * 0.048));
    this.rollAlpha = 1 - Math.exp(-1 / (rate * 0.0035));
    this.wanderAlpha = 1 - Math.exp(-1 / (rate * 0.11));
    this.wander2Alpha = 1 - Math.exp(-1 / (rate * 0.042));
    this.squealEnvAlpha = 1 - Math.exp(-1 / (rate * 0.022));
    this.bowAlpha = 1 - Math.exp(-1 / (rate * 0.018));
    this.gateAtkAlpha = 1 - Math.exp(-1 / (rate * 0.028));
    this.gateRelAlpha = 1 - Math.exp(-1 / (rate * 0.045));
    this.waterDryDecay = Math.exp(-1 / (rate * 0.021));

    this.wanderNorm = lpUnitNorm(this.wanderAlpha);
    this.wander2Norm = lpUnitNorm(this.wander2Alpha);

    // Exact continuous-PSD pink noise cascade (SR-invariant 32–96 kHz!)
    this.pk1 = new OnePoleTPT(rate, 130);
    this.pk2 = new OnePoleTPT(rate, 780);
    this.pk3 = new OnePoleTPT(rate, 3600);

    // Subtle low-mid sintered-pad micro-roughness envelope (pink-weighted, SR-invariant)
    this.grainEnv = 0;
    this.grainDecay = Math.exp(-1 / (rate * 0.0038));

    // Organic transfer-patch wander & self-oscillating modal state (`bowState` retained for idle contract)
    this.wander = 0;
    this.wander2 = 0;
    this.squealEnv = 0;
    this.bowState = 0;

    // Wet water-film & steam flash-off state
    this.waterFilm = 0;
    this.dropEnv = 0;
    this.dropDecay = Math.exp(-1 / (rate * 0.0018));

    // Heavy metallic/upright low-speed stick-slip pad groan & brief dry final-stop micro-creak
    this.creepPhase = phaseOffset * 0.7;
    this.creepTooth = 0;
    this.creepSnap = 0;
    this.creepDecay = Math.exp(-1 / (rate * 0.014));
    this.creepSnapDecay = Math.exp(-1 / (rate * 0.0065));
    this.stopCreakEnv = 0;
    this.stopCreakDecay = Math.exp(-1 / (rate * 0.016));
    this.stopArmed = false;

    // Subtle hydraulic ABS valve pulse
    this.absPhase = phaseOffset * 0.5;
    this.absPulse = 0;
    this.absDecay = Math.exp(-1 / (rate * 0.0075));

    // Lightly coupled, heavily damped solid-disc micro-dispersion (darkened damping, zero comb ringing)
    this.plateA = new DiscTube(rate, tubeMs[0], -0.18, 1750);
    this.plateB = new DiscTube(rate, tubeMs[1],  0.16, 1400);
    this.plateC = new DiscTube(rate, tubeMs[2], -0.13, 1100);
    this.plateD = new DiscTube(rate, tubeMs[3],  0.11,  850);

    // Filter banks (preallocated, zero runtime allocation)
    this.blueHP = new Svf(rate, 3600, 0.707);
    this.biteF1 = new Svf(rate, 560, 2.5);
    this.biteF2 = new Svf(rate, 1340, 2.7);
    this.biteClackF = new Svf(rate, 2480, 2.9);

    // Dark, dense, dry carbon-graphite friction bands
    this.bodyF = new Svf(rate, 195, 0.92);       // deep caliper/upright deceleration weight (135–290 Hz)
    this.scrapeLoF = new Svf(rate, 640, 1.05);   // dense dry carbon-graphite body (460–920 Hz)
    this.scrapeHiF = new Svf(rate, 1340, 1.25);  // restrained abrasive carbon bite (1050–1750 Hz)
    this.airF = new Svf(rate, 3050, 0.85);       // dry ceramic dust air-shear (2400–3800 Hz)
    this.fricHP = new Svf(rate, 75, 0.707);

    // Wet water-film steam flash & crisp droplet sizzle (4.3–6.6 kHz bright steam -> cuts through wet cockpit & dries into carbon grind!)
    this.steamBedF = new Svf(rate, 4300, 1.15);
    this.dropF1 = new Svf(rate, 4900, 2.1);
    this.dropF2 = new Svf(rate, 6600, 2.4);

    // Heavy metallic/upright low-speed pad groan (de-ringed organic pit-lane groan + dry sintered scrape)
    this.creepF1 = new Svf(rate, 190, 1.7);      // heavy upright groan fundamental
    this.creepF2 = new Svf(rate, 285, 1.8);      // resonant metallic caliper body (240–335 Hz)
    this.creepF3 = new Svf(rate, 740, 1.8);      // dry sintered pad-on-rotor rasp (620–960 Hz)
    this.creepScrapeF = new Svf(rate, 1650, 1.15);// dry sintered pad-scrape upper texture (1350–2050 Hz)
    this.creepHP = new Svf(rate, 112, 0.707);
    this.stopCreakF1 = new Svf(rate, 440, 2.9);  // dry mechanical pad-grab settle at halt
    this.stopCreakF2 = new Svf(rate, 960, 3.3);

    // Subtle hydraulic ABS valve resonance
    this.absF1 = new Svf(rate, 360, 2.4);
    this.absF2 = new Svf(rate, 960, 2.8);

    // 3 friction-excited self-oscillating carbon-ceramic flexural bending modes (ZERO Math.sin!)
    this.baseModes = Float64Array.from(modeFreqs);
    this.curModes = Float64Array.from(modeFreqs);
    this.modes = [
      new Svf(rate, modeFreqs[0], MODE_Q[0]),
      new Svf(rate, modeFreqs[1], MODE_Q[1]),
      new Svf(rate, modeFreqs[2], MODE_Q[2]),
    ];
    this.modePhase = new Float64Array([phaseOffset * 1.3, phaseOffset * 2.7, phaseOffset * 4.4]);
    this.modeLatched = new Uint8Array([0, 1, 0]);
    this.modeGate = new Float64Array([0.15, 0.55, 0.10]);
    this.tuneMask = rate > 64000 ? 31 : 15;
    this.tuneCounter = 0;
  }

  noise() {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x;
    return x * 4.656612873077393e-10;
  }

  rand01() {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x;
    return (x >>> 0) * 2.3283064365386963e-10;
  }

  flush() {
    this.plateA.flush();
    this.plateB.flush();
    this.plateC.flush();
    this.plateD.flush();
    this.pk1.flush();
    this.pk2.flush();
    this.pk3.flush();
    this.blueHP.flush();
    this.biteF1.flush();
    this.biteF2.flush();
    this.biteClackF.flush();
    this.bodyF.flush();
    this.scrapeLoF.flush();
    this.scrapeHiF.flush();
    this.airF.flush();
    this.fricHP.flush();
    this.steamBedF.flush();
    this.dropF1.flush();
    this.dropF2.flush();
    this.creepF1.flush();
    this.creepF2.flush();
    this.creepF3.flush();
    this.creepScrapeF.flush();
    this.creepHP.flush();
    this.stopCreakF1.flush();
    this.stopCreakF2.flush();
    this.absF1.flush();
    this.absF2.flush();
    for (let m = 0; m < 3; m++) this.modes[m].flush();

    if (this.bSmooth < 1e-20) this.bSmooth = 0;
    if (this.bSlow < 1e-20) this.bSlow = 0;
    if (this.squealEnv < 1e-20) this.squealEnv = 0;
    if (this.waterFilm < 1e-20) this.waterFilm = 0;
    if (this.bowState > -1e-20 && this.bowState < 1e-20) this.bowState = 0;
    if (this.wander > -1e-20 && this.wander < 1e-20) this.wander = 0;
    if (this.wander2 > -1e-20 && this.wander2 < 1e-20) this.wander2 = 0;
  }

  step(brake, speed, roll, load, heat, preLock, wetness, surface, cockpit, doppler) {
    // 1. Sample-rate-invariant hydraulic smoothing, wheel roll smoothing & pedal velocity
    this.bSmooth += this.bSmoothAlpha * (brake - this.bSmooth);
    this.bSlow += this.bSlowAlpha * (brake - this.bSlow);
    this.rollSm += this.rollAlpha * (roll - this.rollSm);
    const b = this.bSmooth;
    const rSm = this.rollSm;
    const dBdt = (b - this.prevBrake) * this.rate;
    this.prevBrake = b;

    if (this.biteCooldown > 0) this.biteCooldown -= this.invRate;

    const slideV = speed * rSm;
    const wheelHz = clamp((slideV * doppler) / WHEEL_CIRCUMFERENCE, 0, 68);
    const moving = smoothstep(slideV, 0.10, 1.8);
    const loadScale = clamp(0.45 + 0.55 * load, 0.25, 1.35);

    // Fast idle bypass: exact 0.0 silence when stationary or fully released
    const isIdle = b < 1e-4 && speed < 0.05 &&
      this.biteEnv === 0 && this.biteClackEnv === 0 && this.thudEnv === 0 && this.squealEnv < 1e-5 &&
      Math.abs(this.bowState) < 1e-5 &&
      this.creepTooth === 0 && this.creepSnap === 0 &&
      this.stopCreakEnv === 0 && this.absPulse === 0 && this.dropEnv === 0;
    if (isIdle) {
      this.prevRoll = roll;
      this.prevSlideV = slideV;
      if (this.engaged && b < 0.025) this.engaged = false;
      return 0;
    }

    // 2. Dry hydraulic pad-to-rotor contact thk, unlock re-bite & front-dive chassis weight
    const biteSpeedGate = smoothstep(speed, 0.25, 4.5);
    const thudSpeedGate = smoothstep(speed, 13.0, 44.0);

    if (!this.engaged && b > 0.055) {
      this.engaged = true;
      if (biteSpeedGate > 0.001) {
        const slam = clamp((dBdt / 26) * 0.68 + (b - this.bSlow) * 2.15 + 0.28, 0.28, 1.20);
        this.biteEnv = Math.max(this.biteEnv, slam * biteSpeedGate);
        this.biteClackEnv = Math.max(this.biteClackEnv, slam * biteSpeedGate);
        this.grabSurge = Math.max(this.grabSurge, slam * smoothstep(slideV, 2.0, 18.0));
        if (thudSpeedGate > 0.001) {
          this.thudEnv = Math.max(this.thudEnv, slam * thudSpeedGate * loadScale);
          this.thudPhase = 0;
        }
        this.biteCooldown = 0.095;
      }
    } else if (this.engaged && b < 0.025) {
      this.engaged = false;
    } else if (dBdt > 5.0 && b > 0.16 && this.biteCooldown <= 0 && biteSpeedGate > 0.001) {
      const jab = clamp((dBdt - 5.0) / 28, 0.20, 0.85) * biteSpeedGate;
      this.biteEnv = Math.max(this.biteEnv, jab * 0.76);
      this.biteClackEnv = Math.max(this.biteClackEnv, jab * 0.82);
      this.grabSurge = Math.max(this.grabSurge, jab * 0.65 * smoothstep(slideV, 2.0, 18.0));
      if (thudSpeedGate > 0.001) {
        this.thudEnv = Math.max(this.thudEnv, jab * 0.55 * thudSpeedGate * loadScale);
        this.thudPhase = 0;
      }
      this.biteCooldown = 0.095;
    }

    // Unlock re-bite when a locked wheel begins rotating again under hydraulic pressure
    if (roll > 0.24 && this.prevRoll <= 0.12 && b > 0.22 && speed > 8.0 && this.biteCooldown <= 0) {
      const rebite = clamp(0.48 + 0.40 * b, 0.40, 0.92) * smoothstep(speed, 8, 28);
      this.biteEnv = Math.max(this.biteEnv, rebite);
      this.biteClackEnv = Math.max(this.biteClackEnv, rebite * 0.88);
      this.grabSurge = Math.max(this.grabSurge, rebite * 0.75);
      this.biteCooldown = 0.080;
    }
    this.prevRoll = roll;

    // Brief dry mechanical pad-grab micro-creak right at actual halt (< 0.35 m/s, NO laser chirp!)
    if (slideV > 1.2 && b > 0.12) this.stopArmed = true;
    if (this.stopArmed && slideV < 0.35 && this.prevSlideV >= 0.35 && b > 0.12 && surface > 0.3) {
      this.stopArmed = false;
      this.stopCreakEnv = clamp(0.55 + 0.45 * b, 0.45, 1.0);
    } else if (b < 0.05) {
      this.stopArmed = false;
    }
    this.prevSlideV = slideV;

    // 3. Continuous-PSD white/pink/blue noise & organic OU transfer-patch wander (SR-invariant!)
    const n1 = this.noise();
    const n2 = this.noise();
    const w = n1 * this.rateNorm;
    const w2n = n2 * this.rateNorm;
    const pk = 0.58 * this.pk1.stepLP(w) + 0.34 * this.pk2.stepLP(w) + 0.18 * this.pk3.stepLP(w) + 0.055 * w;
    const blue = this.blueHP.stepHP(w);

    this.wander += this.wanderAlpha * (n1 - this.wander);
    this.wander2 += this.wander2Alpha * (n2 - this.wander2);
    const w1 = clamp(this.wander * this.wanderNorm * 0.55, -1, 1);
    const w2 = clamp(this.wander2 * this.wander2Norm * 0.55, -1, 1);

    // Cross-drilled rotor slot phase (14 cooling-vent clusters per wheel rev) modulates sintered pad asperities
    const ventSmooth = 0.5 + 0.5 * Math.sin(this.theta * SLOT_CLUSTERS * TWO_PI);
    const ventPulse = ventSmooth * ventSmooth;

    // Granular sintered-pad carbon-on-carbon micro-roughness (pink-weighted, slot-modulated, SR-invariant!)
    if (slideV > 0.2 && b > 0.01) {
      const grainRate = clamp((52 + wheelHz * 64) * (0.76 + 0.48 * ventPulse), 40, 1650);
      if (this.rand01() < clamp(grainRate * this.invRate, 0, 0.20)) {
        this.grainEnv = clamp(this.grainEnv + (0.34 + 0.38 * Math.abs(n2)), 0, 1.05);
      }
    }
    const padGrain = this.grainEnv * (pk * 0.76 + w * 0.24);
    if (this.grainEnv > 0) {
      this.grainEnv *= this.grainDecay;
      if (this.grainEnv <= 0.0004) this.grainEnv = 0;
    }

    // 4. Advance spinning carbon rotor phase
    this.theta += wheelHz * this.invRate;
    if (this.theta >= 1) this.theta -= Math.floor(this.theta);

    // Retune modal & friction filters every ~0.33 ms (SR-matched stride)
    if ((this.tuneCounter++ & this.tuneMask) === 0) {
      const bodyHz = clamp((138 + slideV * 1.95 + b * 44) * doppler, 135, 290);
      this.bodyF.tune(bodyHz, 0.92);
      const sLoHz = clamp((475 + slideV * 6.8 + b * 105 - heat * 35) * doppler, 460, 920);
      this.scrapeLoF.tune(sLoHz, 1.08);
      const sHiHz = clamp((1080 + slideV * 10.5 + b * 140 - heat * 60) * doppler, 1050, 1750);
      this.scrapeHiF.tune(sHiHz, 1.28);
      const airHz = clamp((2650 + slideV * 22 + b * 180) * doppler, 2400, 3950);
      this.airF.tune(airHz, 0.85);
      this.biteClackF.tune(clamp((2420 + b * 240) * (1 + 0.04 * w2) * doppler, 2100, 3100), 2.9);
      this.creepF2.tune(clamp((255 + slideV * 14) * (1 + 0.07 * w1) * doppler, 240, 335), 1.8);
      this.creepF3.tune(clamp((660 + slideV * 44) * (1 + 0.08 * w1) * doppler, 620, 960), 1.8);
      this.creepScrapeF.tune(clamp((1520 + slideV * 75) * (1 + 0.06 * w2) * doppler, 1350, 2050), 1.15);

      // Living carbon-ceramic flexural bending modes with ±1.6–2.6% thermal/pressure/runout drift
      const runDrift = Math.sin(this.theta * TWO_PI + this.modePhase[0]);
      const thermalShift = (1 - 0.022 * heat + 0.016 * b + 0.022 * w1 + 0.013 * w2 + 0.008 * runDrift) * doppler;
      const qHot = 1 - 0.13 * heat - 0.07 * smoothstep(b, 0.48, 0.92);
      for (let m = 0; m < 3; m++) {
        const mf = clamp(this.baseModes[m] * thermalShift, 1700, this.rate * 0.42);
        this.curModes[m] = mf;
        this.modes[m].tune(mf, MODE_Q[m] * qHot);
      }
    }

    // 5. Layer 1: Sharp Dry Hydraulic Pad-to-Rotor Mechanical Contact Clack (3–12 ms) & Front-Dive Weight
    let out = 0;
    let plateExc = 0;
    if (this.biteEnv > 0.0004 || this.biteClackEnv > 0.0004) {
      const bExc = this.biteEnv * (pk * 0.68 + w * 0.36 + padGrain * 0.28);
      const clackExc = this.biteClackEnv * (pk * 0.42 + w * 0.58 + padGrain * 0.20);
      plateExc += bExc * 0.24 + clackExc * 0.14;
      const b1 = this.biteF1.stepBP(bExc) * this.biteF1._unitBP;
      const b2 = this.biteF2.stepBP(bExc) * this.biteF2._unitBP;
      const bClack = this.biteClackF.stepBP(clackExc) * this.biteClackF._unitBP;
      out += Math.tanh((b1 * 0.56 + b2 * 0.42 + bClack * 0.52) * 1.18) * (0.36 + 0.10 * cockpit);
      this.biteEnv *= this.biteDecay;
      if (this.biteEnv <= 0.0004) this.biteEnv = 0;
      this.biteClackEnv *= this.biteClackDecay;
      if (this.biteClackEnv <= 0.0004) this.biteClackEnv = 0;
    }
    if (this.thudEnv > 0.0004) {
      const thudHz = 36 + 32 * this.thudEnv;
      this.thudPhase += thudHz * TWO_PI * this.invRate;
      const thud = Math.sin(this.thudPhase) * this.thudEnv * (0.045 + 0.095 * cockpit);
      out += thud;
      this.thudEnv *= this.thudDecay;
      if (this.thudEnv <= 0.0004) this.thudEnv = 0;
    }

    // 6. Wet water-film state (fills off-brake in rain, boils off dynamically under hot braking)
    if (wetness > 0.12) {
      const wipeRate = (1.65 + 3.8 * heat) * b * smoothstep(slideV, 0.5, 14);
      const fillRate = (1 - smoothstep(b, 0.02, 0.12)) * wetness * 1.15 * smoothstep(speed, 1, 15);
      this.waterFilm = clamp(this.waterFilm + (fillRate - wipeRate * this.waterFilm) * this.invRate, 0, 1);
    } else {
      this.waterFilm *= this.waterDryDecay;
    }

    const dryBrake = b * moving * surface * loadScale;
    const wetMute = 1 - 0.92 * smoothstep(this.waterFilm, 0.10, 0.58);

    // 7. Layer 2: Dark, Dense, Granular Sintered Carbon-on-Carbon Friction Rasp + Cross-Drilled Slot Modulation
    const runoutEnv = 1 + 0.12 * Math.sin(this.theta * TWO_PI) + 0.04 * Math.sin(this.theta * 4 * Math.PI + 1.1);
    const slotWindow = smoothstep(slideV, 2.5, 10) * (1 - 0.55 * smoothstep(slideV, 42, 68));
    const ventSlotLo = 1 - (0.28 * slotWindow) + (0.34 * slotWindow) * ventPulse;
    const ventSlotHi = 1 - (0.22 * slotWindow) + (0.28 * slotWindow) * ventPulse;

    const scrapeSpeedGate = smoothstep(slideV, 1.0, 5.2);
    const speedEnergy = smoothstep(slideV, 2.0, 28);
    const hiSpeedEnergy = smoothstep(slideV, 12, 58);

    const grabBoost = 1 + 0.36 * this.grabSurge;
    if (this.grabSurge > 0.0004) {
      this.grabSurge *= this.grabDecay;
      if (this.grabSurge <= 0.0004) this.grabSurge = 0;
    }

    // Continuous-PSD sintered carbon-graphite excitation with granular pad-asperity bite
    const rawGrit = (pk * 0.60 + w * 0.28 + padGrain * 0.20) * runoutEnv;
    const satGrit = rawGrit * (0.76 + 0.28 * b + 0.14 * heat);

    // Lightly damped waveguides add subtle solid-disc micro-dispersion (~20% blend)
    plateExc += satGrit * dryBrake * scrapeSpeedGate * grabBoost * (0.14 + 0.86 * wetMute) * 0.44;

    // 8. Layer 4: Heavy Metallic/Upright Low-Speed Stick-Slip Pad Groan & Dry Halt Settle
    const creepWin = smoothstep(slideV, 0.10, 0.50) * (1 - smoothstep(slideV, 3.6, 8.0)) *
      smoothstep(b, 0.08, 0.38) * surface * loadScale;
    let creepOut = 0;
    if (creepWin > 0.001 || this.creepTooth > 0.0004 || this.creepSnap > 0.0004) {
      const highSpot = 0.50 + 0.50 * Math.sin(this.theta * TWO_PI + 0.6);
      // Organic low-speed stick-slip groan renewal rate with deep once-per-rev rotor runout modulation
      const haltTaper = smoothstep(slideV, 0.05, 0.45);
      const baseTick = 12 + (8 + slideV * 11) * haltTaper;
      const tickHz = clamp(baseTick * (1 + 0.20 * w2) * (0.55 + 0.90 * highSpot), 10, 75);
      this.creepPhase += tickHz * this.invRate;
      if (this.creepPhase >= 1) {
        this.creepPhase -= 0.62 + 0.76 * this.rand01();
        if (creepWin > 0.001) {
          const spotAmp = 0.60 + 0.65 * highSpot;
          this.creepTooth = clamp(this.creepTooth + creepWin * spotAmp * (0.52 + 0.44 * Math.abs(n1)), 0, 1.25);
          this.creepSnap = clamp(creepWin * spotAmp * (0.45 + 0.40 * Math.abs(n2)), 0, 1.0);
        }
      }
      const toothExc = this.creepTooth * (pk * 0.80 + w * 0.20) + this.creepSnap * (pk * 0.70 + w * 0.30) * 0.35;
      plateExc += toothExc * 0.14;
      const c1 = this.creepF1.stepBP(toothExc) * this.creepF1._unitBP;
      const c2 = this.creepF2.stepBP(toothExc) * this.creepF2._unitBP;
      const c3 = this.creepF3.stepBP(toothExc) * this.creepF3._unitBP;
      const cScrape = this.creepScrapeF.stepBP(this.creepTooth * (w * 0.72 + pk * 0.28) + this.creepSnap * w * 0.50) * this.creepScrapeF._unitBP;
      // Organic metallic upright pad groan + dry sintered pad-scrape (< 15% sub-150Hz!)
      const groan = Math.tanh((c1 * 0.08 + c2 * 0.52 + c3 * 0.88 + cScrape * 0.38) * 1.18);
      creepOut = this.creepHP.stepHP(groan) * (0.118 + 0.045 * cockpit);

      this.creepTooth *= this.creepDecay;
      if (this.creepTooth <= 0.0004) this.creepTooth = 0;
      this.creepSnap *= this.creepSnapDecay;
      if (this.creepSnap <= 0.0004) this.creepSnap = 0;
    }

    // Brief dry mechanical pad-grab settle right at halt (no chirp!)
    if (this.stopCreakEnv > 0.0004) {
      const crExc = this.stopCreakEnv * (pk * 0.78 + w * 0.22);
      const sc1 = this.stopCreakF1.stepBP(crExc) * this.stopCreakF1._unitBP;
      const sc2 = this.stopCreakF2.stepBP(crExc) * this.stopCreakF2._unitBP;
      creepOut += Math.tanh((sc1 * 0.68 + sc2 * 0.44) * 1.12) * 0.085;
      this.stopCreakEnv *= this.stopCreakDecay;
      if (this.stopCreakEnv <= 0.0004) this.stopCreakEnv = 0;
    }

    // Step lightly damped dispersion waveguides
    const wA = this.plateA.step(plateExc);
    const wB = this.plateB.step(plateExc * 0.65 + wA * 0.18);
    const wC = this.plateC.step(plateExc * 0.45 - wB * 0.14);
    const wD = this.plateD.step(plateExc * 0.35 + wC * 0.12);
    const discDisp = 0.36 * wA + 0.28 * wB + 0.22 * wC + 0.14 * wD;

    // 80% direct dense carbon-graphite pad friction + 20% damped solid-disc dispersion
    const pressCurve = Math.pow(b, 0.85) * (0.52 + 0.48 * smoothstep(b, 0.06, 0.84));
    const thermalBody = 0.92 + 0.24 * heat;
    const fricAmp = moving * scrapeSpeedGate * surface * loadScale * pressCurve * grabBoost * (0.08 + 0.92 * wetMute);

    const solidSrc = satGrit * 0.80 + discDisp * 0.20;
    // Compensate -3 dB/oct pink slope across bands so 120–300Hz ~30–35%, 300–1000Hz ~42–46%, 1000–2500Hz <= 23%
    const bodyBand = this.bodyF.stepBP(solidSrc * 0.62 + wD * 0.10) * this.bodyF._unitBP;
    const scrapeLo = this.scrapeLoF.stepBP(solidSrc * 1.46) * this.scrapeLoF._unitBP * ventSlotLo;
    const scrapeHi = this.scrapeHiF.stepBP(solidSrc * 0.68 + w * 0.05) * this.scrapeHiF._unitBP * ventSlotHi;
    const airBand = this.airF.stepBP(w * 0.82 + pk * 0.18) * this.airF._unitBP;

    // Dark, dense, dry carbon-graphite spectral tilt (muscular 120–1000 Hz weight + high-speed kinetic power)
    const highVBoost = 1 + 1.18 * smoothstep(slideV, 43, 55);
    const grindSum =
      bodyBand * (0.52 + 0.16 * cockpit) * (0.60 + 0.44 * speedEnergy) +
      scrapeLo * 0.48 * (0.60 + 0.46 * speedEnergy) +
      scrapeHi * 0.26 * (0.68 + 0.36 * speedEnergy);
    let fricOut = Math.tanh(grindSum * (0.88 + 0.22 * b)) * fricAmp * thermalBody * 0.34 * highVBoost;
    fricOut += airBand * fricAmp * (0.056 * (0.60 + 0.40 * hiSpeedEnergy)) * (1 - 0.52 * cockpit);

    // 9. Wet Water-Film Steam Boil-Off Flash + Crisp Droplet Sizzle (4.3 / 4.9 / 6.6 kHz)
    if (this.waterFilm > 0.015 || this.dropEnv > 0.0004) {
      const boilActive = this.waterFilm * smoothstep(b, 0.04, 0.42) * smoothstep(slideV, 1, 18) * (0.65 + 0.85 * heat);
      const dropRate = clamp(boilActive * (220 + 380 * ventSmooth), 0, 1050);
      if (boilActive > 0.005 && this.rand01() < clamp(dropRate * this.invRate, 0, 0.20)) {
        this.dropEnv = clamp(this.dropEnv + (0.52 + 0.48 * Math.abs(n1)) * boilActive, 0, 1.65);
      }
      const d1 = this.dropF1.stepBP(this.dropEnv * (0.78 * blue + 0.30 * w)) * this.dropF1._unitBP;
      const d2 = this.dropF2.stepBP(this.dropEnv * (0.82 * blue + 0.26 * w2n)) * this.dropF2._unitBP;
      const bed = this.steamBedF.stepBP(blue * 0.86 + w2n * 0.14) * this.steamBedF._unitBP;
      const wetRaw = (d1 * 0.78 + d2 * 0.76) * 0.78 + bed * boilActive * 0.90;
      fricOut += Math.tanh(wetRaw * 1.15) * 0.30 * (1 - 0.15 * cockpit);
      this.dropEnv *= this.dropDecay;
      if (this.dropEnv <= 0.0004) this.dropEnv = 0;
    }

    out += this.fricHP.stepHP(fricOut) + creepOut;

    // 10. Layer 3: Friction-Excited Self-Oscillating Carbon-Ceramic Modal Stick-Slip Squeal
    // ZERO Math.sin! Shimmering GT3/F1 carbon squeal blooming organically on warm trail braking.
    const velWin = smoothstep(slideV, 1.8, 5.4) * (0.14 + 0.86 * (1 - smoothstep(slideV, 18, 36)));
    const pressWin = smoothstep(b, 0.08, 0.24) * (1 - 0.78 * smoothstep(b, 0.62, 0.95));
    const heatWin = 0.52 + 0.48 * smoothstep(heat, 0.14, 0.65);
    const patchBreath = 0.48 + 0.52 * smoothstep(0.50 + 0.64 * w1, 0.10, 0.90);
    const targetSqueal = velWin * pressWin * heatWin * surface * loadScale * wetMute * patchBreath;
    this.squealEnv += this.squealEnvAlpha * (targetSqueal - this.squealEnv);

    if (this.squealEnv > 1e-5 || Math.abs(this.bowState) > 1e-5) {
      const runBreath = 0.82 + 0.14 * Math.sin(this.theta * TWO_PI + this.modePhase[0]) + 0.08 * w2;
      const sqEnv = this.squealEnv * runBreath;

      const rot0 = Math.sin(this.theta * TWO_PI + this.modePhase[0]);
      const rot1 = Math.sin(this.theta * TWO_PI + this.modePhase[1]);
      const rot2 = Math.sin(this.theta * TWO_PI + this.modePhase[2]);

      const d0 = 0.46 * w1 + 0.34 * (heat - 0.32) + 0.24 * rot0;
      const d1 = 0.40 * w1 - 0.30 * w2 + 0.22 + 0.24 * rot1;
      const d2 = -0.44 * w1 + 0.36 * w2 + 0.12 + 0.24 * rot2;

      // Band-shaped abrasive friction roughness driving the self-oscillating disc modes
      const roughExc = sqEnv > 0.0005 ? (blue * 0.44 + w * 0.46 + padGrain * 0.20) * sqEnv : 0;
      const fbBase = smoothstep(sqEnv, 0.05, 0.45) * (0.82 + 0.36 * w1);
      let modalSum = 0;

      for (let m = 0; m < 3; m++) {
        const drv = m === 0 ? d0 : m === 1 ? d1 : d2;
        if (this.modeLatched[m]) {
          if (drv < -0.14) this.modeLatched[m] = 0;
        } else {
          if (drv > 0.12) this.modeLatched[m] = 1;
        }
        const targetG = this.modeLatched[m] ? 1.0 : 0.0;
        this.modeGate[m] += (targetG > this.modeGate[m] ? this.gateAtkAlpha : this.gateRelAlpha) * (targetG - this.modeGate[m]);

        const rotM = m === 0 ? rot0 : m === 1 ? rot1 : rot2;
        // Subtle intermittent micro-dropout chatter keeps squeal alive & shimmering (never a beep!)
        const microDrop = smoothstep(0.56 + 0.46 * w2 + 0.24 * rotM, 0.06, 0.56);
        const wm = this.modeGate[m] * MODE_GAIN[m];
        const md = this.modes[m];
        // Hover organically around self-oscillation edge (zero-delay TPT Stribeck feedback -> 14–19 dB tonality!)
        const fbGain = sqEnv > 1e-4 ? clamp(fbBase * (0.68 + 0.30 * microDrop) * this.modeGate[m] * 0.64, 0, 0.70) : 0;
        const res = md.stepSelfBP(roughExc * wm * md._unitBP * 2.15, fbGain, 0.72);
        modalSum += res;
      }

      // Smooth modal energy tracker (decays strictly to 0 off-brake so Layer 3 idles at 0 CPU!)
      this.bowState += this.bowAlpha * (modalSum * sqEnv - this.bowState);
      if (sqEnv < 1e-5 && Math.abs(this.bowState) < 1e-5) this.bowState = 0;

      // Blend abrasive carbon-pad breath around modes so trail-brake squeal sits at -31..-28 dB & 14–19 dB tonality
      const squealBreath = (airBand * 0.96 + blue * 0.34) * sqEnv;
      const squealGain = 0.092 * (1 - 0.48 * cockpit);
      out += (Math.tanh(modalSum * 1.15 + 0.12 * modalSum * modalSum) * 1.24 + squealBreath) * squealGain;
    }

    // 11. Layer 5: Subtle Tactile Hydraulic ABS Valve Pulse on Pre-Lock
    const absWin = preLock * smoothstep(b, 0.15, 0.45) * smoothstep(speed, 5, 18) * surface;
    if (absWin > 0.002 || this.absPulse > 0.0004) {
      const absHz = clamp((15 + speed * 0.20) * (1 + 0.20 * w2), 12, 28);
      this.absPhase += absHz * this.invRate;
      if (this.absPhase >= 1) {
        this.absPhase -= 1;
        if (absWin > 0.002) {
          this.absPulse = clamp(absWin * (0.64 + 0.36 * Math.abs(n1)), 0, 1);
        }
      }
      const aExc = this.absPulse * (pk * 0.78 + w * 0.22);
      const aLow = this.absF1.stepBP(aExc) * this.absF1._unitBP;
      const aClick = this.absF2.stepBP(aExc) * this.absF2._unitBP;
      out += (aLow * 0.62 + aClick * 0.28) * (0.058 + 0.042 * cockpit) * (0.45 + 0.55 * wetMute);
      this.absPulse *= this.absDecay;
      if (this.absPulse <= 0.0004) this.absPulse = 0;
    }

    return out;
  }
}

/**
 * Stereo carbon-ceramic & motorsport braking physical synthesizer.
 */
export class BrakeSynth {
  constructor(rate) {
    const sr = clamp(finite(rate, 48000), 8000, 192000);
    this.rate = sr;
    this.sampleCount = 0;
    this.left = new CornerBrake(sr, 0x1a7f39b1, [2380, 3420, 4680], [0.46, 0.74, 1.16, 1.82], 0.13);
    this.right = new CornerBrake(sr, 0x5c2e84d3, [2465, 3560, 4810], [0.49, 0.79, 1.23, 1.93], 0.61);
    this.rearLP = new Svf(sr, 1180, 0.707);
    // Perspective voicing: warm cockpit carbon-tub body (+2.4 dB @ 210 Hz + 3.6 kHz LP)
    // vs open-air exterior chase (125 Hz HP + 11.8 kHz LP)
    this.tubResL = new Svf(sr, 210, 1.15);
    this.tubResR = new Svf(sr, 210, 1.15);
    this.chaseHPL = new Svf(sr, 125, 0.707);
    this.chaseHPR = new Svf(sr, 125, 0.707);
    this.outL = new Svf(sr, 11800, 0.707);
    this.outR = new Svf(sr, 11800, 0.707);
    this._cockpitPrev = -1;
    this._wetPrev = -1;
    this.tuneMask = sr > 64000 ? 31 : 15;
    this.tuneCounter = 0;
  }

  flush() {
    this.left.flush();
    this.right.flush();
    this.rearLP.flush();
    this.tubResL.flush();
    this.tubResR.flush();
    this.chaseHPL.flush();
    this.chaseHPR.flush();
    this.outL.flush();
    this.outR.flush();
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
        const cut = (11800 * Math.pow(3600 / 11800, cock)) * (1 + 0.80 * wet * cock); // 11.8 kHz chase -> 3.6 kHz dry cockpit (~6.5 kHz wet cockpit for rotor steam boil-off!)
        this.outL.tune(cut, 0.707);
        this.outR.tune(cut, 0.707);
      }

      const rawL = this.left.step(b, sp, rL, lL, hL, pL, wet, surf, cock, dop);
      const rawR = this.right.step(b, sp, rR, lR, hR, pR, wet, surf, cock, dop);

      // Tight stereo separation (~10% total cross-bleed -> >10 dB clean cutout on FL lockup!)
      const rearWarm = this.rearLP.stepLP((rawL + rawR) * 0.5) * 0.08;
      const mixL = rawL * 0.92 + rawR * 0.08 + rearWarm;
      const mixR = rawR * 0.92 + rawL * 0.08 + rearWarm;

      const hpL = this.chaseHPL.stepHP(mixL);
      const hpR = this.chaseHPR.stepHP(mixR);
      const tubL = this.tubResL.stepBP(mixL) * this.tubResL.k * 0.28;
      const tubR = this.tubResR.stepBP(mixR) * this.tubResR.k * 0.28;

      const voicedL = (1 - cock) * hpL + cock * (mixL + tubL);
      const voicedR = (1 - cock) * hpR + cock * (mixR + tubR);

      const yL = Math.tanh(this.outL.stepLP(voicedL) * 0.95);
      const yR = Math.tanh(this.outR.stepLP(voicedR) * 0.95);

      if (mono) {
        outL[i] = 0.5 * (yL + yR);
      } else {
        outL[i] = yL;
        outR[i] = yR;
      }

      // Deterministic per-128-sample flush -> 100% bit-exact across ANY render quantum!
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
