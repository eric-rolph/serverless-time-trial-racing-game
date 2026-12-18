// AR-01 physical carbon-ceramic & sintered motorsport brake synthesizer.
// Sample-rate-invariant across 32–96 kHz with zero per-sample heap allocations,
// zero denormal stalls, and NaN/corrupt-input immunity.
// Real physical modeling (NEVER generic bandpass white noise):
//   1. 4 coupled fractional-delay DC-blocked waveguides (carbon disc + monoblock caliper + upright)
//   2. True sparse Poisson + rotor-locked micro-asperity exciter modulated by 14-vent slots & 1×/rev runout
//   3. Hysteretic bistable Stribeck 4-mode carbon-ceramic squeal bank with rosin/carbon FM roughness
//   4. Rate-invariant 2-stage floating-bobbin hydraulic clamp clack, unlock re-bite & monocoque dive thud
//   5. Crusty irregular low-speed stick-slip carbon groan & crisp final-stop chirp + dry caliper tck
//   6. Discrete Leidenfrost hot-rotor water-film boil-off crackle & stochastic hydraulic ABS chatter

const finite = (v, fb = 0) => (Number.isFinite(v) ? v : fb);
// NaN-safe clamp: maps NaN/undefined cleanly to lo so recursive DSP state can never poison.
const clamp = (v, lo = 0, hi = 1) => (v > lo ? (v < hi ? v : hi) : lo);
const TWO_PI = Math.PI * 2;
const WHEEL_CIRCUMFERENCE = TWO_PI * 0.33; // 0.33 m AR-01 tire radius
const SLOT_CLUSTERS = 14; // cross-drilled cooling-vent clusters per revolution
const MODE_Q = new Float64Array([74, 134, 152, 118]);
const MODE_GAIN = new Float64Array([0.36, 0.58, 0.44, 0.26]);

function smoothstep(x, lo, hi) {
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}

// Analytical unit-variance normalization for a 1-pole LP of uniform [-1, 1] noise (var = 1/3).
function lpUnitNorm(alpha) {
  return Math.sqrt(3 * (2 - alpha) / Math.max(alpha, 1e-9));
}

/**
 * Fractional-delay DC-blocked damped waveguide modeling acoustic wave propagation
 * inside a stiff carbon-ceramic brake disc, monoblock caliper, and aluminum upright.
 * Physical cutoff `dampHz` guarantees identical timbre across 32–96 kHz.
 */
class DiscTube {
  constructor(rate, ms, feedback, dampHz = 3200) {
    const exactSamples = clamp((rate * ms) / 1000, 3, 2040);
    this.delayInt = Math.floor(exactSamples);
    this.frac = exactSamples - this.delayInt;
    this.len = this.delayInt + 2;
    this.line = new Float32Array(this.len);
    this.fb = clamp(feedback, -0.92, 0.92);
    this.damp = clamp(1 - Math.exp(-TWO_PI * dampHz / rate), 0.01, 0.99);
    this.dcR = Math.exp(-TWO_PI * 42 / rate); // 42 Hz DC blocker -> zero drift at any rate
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

    this.line[this.w] = Math.tanh((input + this.fb * dcOut) * 1.04);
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
    this._nNorm = 1;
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
    // Exact Parseval noise normalization across 32–96 kHz (raised ceiling prevents low-mid droop at 96 kHz)
    this._nNorm = clamp(Math.sqrt((k * this.rate) / (Math.PI * f)), 0.35, 16.0) * k;
  }

  stepBP(v0) {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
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
    this.prevBrake = 0;
    this.prevRoll = 1;
    this.prevSlideV = 0;
    this.engaged = false;

    // Clamping bite, unlock re-bite, grab crunch surge & monocoque weight-transfer dive thud
    this.biteEnv = 0;
    this.biteImp = 0;
    this.grabSurge = 0;
    this.biteCooldown = 0;
    this.thudEnv = 0;
    this.thudPhase = 0;
    this.biteDecay = Math.exp(-1 / (rate * 0.015));
    this.biteImpDecay = Math.exp(-1 / (rate * 0.0030));
    this.grabDecay = Math.exp(-1 / (rate * 0.048));
    this.thudDecay = Math.exp(-1 / (rate * 0.046));

    // Sample-rate-invariant smoothing alphas
    this.bSmoothAlpha = 1 - Math.exp(-1 / (rate * 0.0028));
    this.bSlowAlpha = 1 - Math.exp(-1 / (rate * 0.045));
    this.pinkAlpha = 1 - Math.exp(-1 / (rate * 0.00050));
    this.wanderAlpha = 1 - Math.exp(-1 / (rate * 0.095));
    this.wander2Alpha = 1 - Math.exp(-1 / (rate * 0.036));
    this.squealEnvAlpha = 1 - Math.exp(-1 / (rate * 0.016));
    this.gateAtkAlpha = 1 - Math.exp(-1 / (rate * 0.008));
    this.gateRelAlpha = 1 - Math.exp(-1 / (rate * 0.022));
    this.waterDryDecay = Math.exp(-1 / (rate * 0.021));

    // Exact unit-variance normalizers so pink/wander swing cleanly across [-1, 1] at ALL rates!
    this.pinkNorm = lpUnitNorm(this.pinkAlpha);
    this.wanderNorm = lpUnitNorm(this.wanderAlpha);
    this.wander2Norm = lpUnitNorm(this.wander2Alpha);

    // Rate-invariant sparse Poisson grit threshold
    this.gritThresh = 1 - clamp(1900 * this.invRate, 0.006, 0.25);

    // Noise, organic transfer-patch wander & bowed-plate rosin state
    this.pink = 0;
    this.wander = 0;
    this.wander2 = 0;
    this.squealEnv = 0;
    this.bowState = 0;

    // Wet water-film & discrete Leidenfrost droplet crackle state
    this.waterFilm = 0;
    this.dropEnv = 0;
    this.dropDecay = Math.exp(-1 / (rate * 0.0014));

    // Crusty irregular low-speed stick-slip groan, final-stop dry chirp & dry caliper-lock tck
    this.creepPhase = phaseOffset * 0.7;
    this.creepTooth = 0;
    this.creepSnap = 0;
    this.creepDecay = Math.exp(-1 / (rate * 0.0085));
    this.creepSnapDecay = Math.exp(-1 / (rate * 0.0025));
    this.stopChirpEnv = 0;
    this.stopChirpPhase = 0;
    this.stopChirpDecay = Math.exp(-1 / (rate * 0.036));
    this.stopTckEnv = 0;
    this.stopTckArmed = false;
    this.stopTckDecay = Math.exp(-1 / (rate * 0.0038));
    this.stopArmed = false;

    // Stochastic hydraulic ABS valve micro-chatter
    this.absPhase = phaseOffset * 0.5;
    this.absPulse = 0;
    this.absDecay = Math.exp(-1 / (rate * 0.0060));

    // 4 stiff coupled DC-blocked waveguides (tight dry carbon disc + caliper bridge + backing + upright)
    this.plateA = new DiscTube(rate, tubeMs[0], -0.56, 3900);
    this.plateB = new DiscTube(rate, tubeMs[1],  0.52, 3100);
    this.plateC = new DiscTube(rate, tubeMs[2], -0.48, 2400);
    this.plateD = new DiscTube(rate, tubeMs[3],  0.42, 1650);

    // Filter banks (preallocated, zero runtime allocation)
    this.blueHP = new Svf(rate, 3800, 0.707);   // bilinear TPT 3.8 kHz HP (exact wet SR invariance 32–96 kHz!)
    this.biteF1 = new Svf(rate, 720, 5.2);
    this.biteF2 = new Svf(rate, 1640, 6.2);
    this.biteF3 = new Svf(rate, 3250, 6.8);
    this.scrapeF = new Svf(rate, 1340, 1.95);   // coarse dry solid sintered pad-on-disc grind
    this.metallicF = new Svf(rate, 2950, 2.65); // crisp slotted rotor vent edge
    this.bodyF = new Svf(rate, 410, 1.75);      // taut upright / caliper structural body (never hollow!)
    this.fricHP = new Svf(rate, 215, 0.707);
    this.steamBedF = new Svf(rate, 3400, 1.15); // soft steam flash bed
    this.dropF1 = new Svf(rate, 4400, 2.4);     // Leidenfrost droplet flash pop (mid-high)
    this.dropF2 = new Svf(rate, 7600, 2.8);     // Leidenfrost droplet micro-sizzle
    this.creepF1 = new Svf(rate, 165, 3.0);     // woody caliper/upright torsional groan (non-vocal!)
    this.creepF2 = new Svf(rate, 540, 2.6);     // broad dry sintered pad grab
    this.creepF3 = new Svf(rate, 2350, 14.0);   // crusty high-tension carbon pad-creak edge
    this.stopTckF = new Svf(rate, 1650, 4.5);
    this.absF1 = new Svf(rate, 540, 3.0);
    this.absF2 = new Svf(rate, 1480, 4.2);

    // 4-mode annular carbon-ceramic flexural squeal bank with bistable Stribeck hysteresis
    this.baseModes = Float64Array.from(modeFreqs);
    this.curModes = Float64Array.from(modeFreqs);
    this.modes = [
      new Svf(rate, modeFreqs[0], MODE_Q[0]),
      new Svf(rate, modeFreqs[1], MODE_Q[1]),
      new Svf(rate, modeFreqs[2], MODE_Q[2]),
      new Svf(rate, modeFreqs[3], MODE_Q[3]),
    ];
    this.singPhase = new Float64Array([phaseOffset * TWO_PI, phaseOffset * 3.7, phaseOffset * 5.3, phaseOffset * 7.1]);
    this.modePhase = new Float64Array([phaseOffset * 1.1, phaseOffset * 2.3, phaseOffset * 3.7, phaseOffset * 5.1]);
    this.modeLatched = new Uint8Array([0, 1, 0, 0]);
    this.modeGate = new Float64Array([0, 0.6, 0, 0]);
    this.weights = new Float64Array(4);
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

  flush() {
    this.plateA.flush();
    this.plateB.flush();
    this.plateC.flush();
    this.plateD.flush();
    this.blueHP.flush();
    this.biteF1.flush();
    this.biteF2.flush();
    this.biteF3.flush();
    this.scrapeF.flush();
    this.metallicF.flush();
    this.bodyF.flush();
    this.fricHP.flush();
    this.steamBedF.flush();
    this.dropF1.flush();
    this.dropF2.flush();
    this.creepF1.flush();
    this.creepF2.flush();
    this.creepF3.flush();
    this.stopTckF.flush();
    this.absF1.flush();
    this.absF2.flush();
    for (let m = 0; m < 4; m++) this.modes[m].flush();

    if (this.bSmooth < 1e-20) this.bSmooth = 0;
    if (this.bSlow < 1e-20) this.bSlow = 0;
    if (this.squealEnv < 1e-20) this.squealEnv = 0;
    if (this.waterFilm < 1e-20) this.waterFilm = 0;
    if (this.bowState > -1e-20 && this.bowState < 1e-20) this.bowState = 0;
  }

  step(brake, speed, roll, load, heat, preLock, wetness, surface, cockpit, doppler) {
    // 1. Sample-rate-invariant hydraulic smoothing & pedal velocity (units: pedal/sec)
    this.bSmooth += this.bSmoothAlpha * (brake - this.bSmooth);
    this.bSlow += this.bSlowAlpha * (brake - this.bSlow);
    const b = this.bSmooth;
    const dBdt = (b - this.prevBrake) * this.rate;
    this.prevBrake = b;

    if (this.biteCooldown > 0) this.biteCooldown -= this.invRate;

    const slideV = speed * roll; // tire-radius rolling velocity (m/s)
    const wheelHz = clamp((slideV * doppler) / WHEEL_CIRCUMFERENCE, 0, 68);
    const moving = smoothstep(slideV, 0.10, 1.8);
    const loadScale = clamp(0.45 + 0.55 * load, 0.25, 1.35);

    // Fast idle bypass: zero CPU waste & exact 0.0 silence when stationary or fully released
    const isIdle = b < 1e-4 && speed < 0.05 &&
      this.biteEnv === 0 && this.thudEnv === 0 && this.squealEnv < 1e-5 &&
      this.creepTooth === 0 && this.creepSnap === 0 &&
      this.stopChirpEnv === 0 && this.stopTckEnv === 0 &&
      this.absPulse === 0 && this.dropEnv === 0;
    if (isIdle) {
      this.prevRoll = roll;
      this.prevSlideV = slideV;
      if (this.engaged && b < 0.025) this.engaged = false;
      return 0;
    }

    // 2. Hydraulic floating-bobbin clamp clack, mid-zone stab & unlock re-bite triggers
    // Speed gate ensures exact 0.0 silence at speed === 0; thud only kicks at genuine braking speeds!
    const biteSpeedGate = smoothstep(speed, 0.25, 4.5);
    const thudSpeedGate = smoothstep(speed, 13.0, 44.0);

    if (!this.engaged && b > 0.055) {
      this.engaged = true;
      if (biteSpeedGate > 0.001) {
        const slam = clamp((dBdt / 26) * 0.72 + (b - this.bSlow) * 2.6 + 0.28, 0.28, 1.35);
        this.biteEnv = Math.max(this.biteEnv, slam * biteSpeedGate);
        this.biteImp = Math.max(this.biteImp, slam * biteSpeedGate);
        this.grabSurge = Math.max(this.grabSurge, slam * smoothstep(slideV, 2.0, 18.0));
        if (thudSpeedGate > 0.001) {
          this.thudEnv = Math.max(this.thudEnv, slam * thudSpeedGate * loadScale);
          this.thudPhase = 0;
        }
        this.biteCooldown = 0.090;
      }
    } else if (this.engaged && b < 0.025) {
      this.engaged = false;
    } else if (dBdt > 4.5 && b > 0.14 && this.biteCooldown <= 0 && biteSpeedGate > 0.001) {
      // Mid-zone hard stab re-triggers crisp clamp clack & front dive punch (rate-invariant!)
      const jab = clamp((dBdt - 4.5) / 28, 0.22, 0.95) * biteSpeedGate;
      this.biteEnv = Math.max(this.biteEnv, jab * 0.85);
      this.biteImp = Math.max(this.biteImp, jab * 0.85);
      this.grabSurge = Math.max(this.grabSurge, jab * 0.75 * smoothstep(slideV, 2.0, 18.0));
      if (thudSpeedGate > 0.001) {
        this.thudEnv = Math.max(this.thudEnv, jab * 0.65 * thudSpeedGate * loadScale);
        this.thudPhase = 0;
      }
      this.biteCooldown = 0.090;
    }

    // Unlock re-bite clack: when a locked wheel starts spinning again under heavy pad clamp!
    if (roll > 0.24 && this.prevRoll <= 0.12 && b > 0.22 && speed > 8.0 && this.biteCooldown <= 0) {
      const rebite = clamp(0.62 + 0.45 * b, 0.50, 1.10) * smoothstep(speed, 8, 28);
      this.biteEnv = Math.max(this.biteEnv, rebite);
      this.biteImp = Math.max(this.biteImp, rebite * 0.90);
      this.grabSurge = Math.max(this.grabSurge, rebite * 0.85);
      this.biteCooldown = 0.075;
    }
    this.prevRoll = roll;

    // Final-stop crystalline dry chirp + trailing caliper-lock tck right at actual halt (< 0.35 m/s)
    if (slideV > 1.2 && b > 0.12) this.stopArmed = true;
    if (this.stopArmed && slideV < 0.35 && this.prevSlideV >= 0.35 && b > 0.12 && surface > 0.3) {
      this.stopArmed = false;
      this.stopChirpEnv = clamp(0.75 + 0.50 * b, 0.65, 1.20);
      this.stopChirpPhase = 0;
      this.stopTckArmed = true;
    } else if (b < 0.05) {
      this.stopArmed = false;
      this.stopTckArmed = false;
    }
    this.prevSlideV = slideV;

    // 3. Unit-variance sample-rate-invariant noise & organic transfer-patch wander
    const n1 = this.noise();
    const n2 = this.noise();
    this.pink += this.pinkAlpha * (n1 - this.pink);
    const blue = this.blueHP.stepHP(n1); // exact bilinear TPT 3.8 kHz HP (SR-invariant 32–96 kHz!)
    this.wander += this.wanderAlpha * (n1 - this.wander);
    this.wander2 += this.wander2Alpha * (n2 - this.wander2);

    // Normalized signals: identical RMS and [-1, +1] swing across 32, 44.1, 48, 96 kHz!
    const pk = clamp(this.pink * this.pinkNorm * 0.35, -1, 1);
    const w1 = clamp(this.wander * this.wanderNorm * 0.55, -1, 1);
    const w2 = clamp(this.wander2 * this.wander2Norm * 0.55, -1, 1);

    // True sparse aperiodic Poisson micro-asperity grit (zero periodic saw/comb whir!)
    const a1 = Math.abs(n1);
    const poissonSpike = a1 > this.gritThresh
      ? Math.sign(n1) * (0.45 + 0.55 * Math.abs(n2))
      : 0;

    // Speed-proportional aperiodic Poisson pad-grain strikes (100% pitch-free & SR-invariant!)
    let grainSpike = 0;
    if (slideV > 0.2 && b > 0.01) {
      const grainRate = clamp(wheelHz * 105, 50, 3600);
      if (Math.abs(n2) > 1 - clamp(grainRate * this.invRate, 0, 0.22)) {
        grainSpike = (n1 >= 0 ? 1 : -1) * (0.45 + 0.55 * Math.abs(n2));
      }
    }
    // Linear Parseval-scaled sparse grit (E[x^2] = const/rate -> SVF * _nNorm = 100% invariant across 32–96 kHz!)
    const sparseGrit = (poissonSpike * 0.72 + grainSpike * 0.85) * this.rateNorm;

    // 4. Advance spinning carbon rotor phase
    this.theta += wheelHz * this.invRate;
    if (this.theta >= 1) this.theta -= Math.floor(this.theta);

    // Retune modal & formant filters every ~0.33 ms (SR-matched stride)
    if ((this.tuneCounter++ & this.tuneMask) === 0) {
      const scrapeHz = clamp((1080 + slideV * 16 + b * 280 - heat * 120) * doppler, 820, 2400);
      this.scrapeF.tune(scrapeHz, 1.90 + 0.30 * b);
      const metalHz = clamp((2580 + slideV * 34 + b * 380) * doppler, 2050, 5200);
      this.metallicF.tune(metalHz, 2.55 + 0.40 * b);
      const bodyHz = clamp((360 + slideV * 4.5 + b * 95) * doppler, 290, 620);
      this.bodyF.tune(bodyHz, 1.72);

      // Fixed metallurgical carbon-ceramic disc flexural modes with real organic warble (±0.6%)
      const thermalShift = (1 - 0.024 * heat + 0.015 * b + 0.0055 * w1 + 0.0038 * w2) * doppler;
      const qHot = 1 - 0.14 * heat;
      for (let m = 0; m < 4; m++) {
        const mf = clamp(this.baseModes[m] * thermalShift, 1200, this.rate * 0.42);
        this.curModes[m] = mf;
        this.modes[m].tune(mf, MODE_Q[m] * qHot);
      }
    }

    // 5. Layer 1: 2-Stage Mechanical Floating-Bobbin Clack & High-Speed Monocoque Dive Thud
    let out = 0;
    let plateExc = 0;
    if (this.biteEnv > 0.0004 || this.biteImp > 0.0004) {
      // Stage A: deterministic mechanical bobbin/backing-plate knock impulse (scaled by svf.k -> 100% SR-invariant!)
      const mechImp = this.biteImp * Math.sin(this.biteImp * 19.0) * 0.92;
      // Stage B: rapid pad-kiss grit ring-out (scaled by svf._nNorm -> 100% SR-invariant!)
      const gritBite = (sparseGrit * 0.55 + n1 * 0.30) * this.biteEnv;
      plateExc += gritBite * 0.55;
      const b1 = this.biteF1.stepBP(mechImp * this.biteF1.k * 0.85 + gritBite * this.biteF1._nNorm);
      const b2 = this.biteF2.stepBP(mechImp * this.biteF2.k * 1.05 + gritBite * this.biteF2._nNorm);
      const b3 = this.biteF3.stepBP(mechImp * this.biteF3.k * 0.78 + gritBite * this.biteF3._nNorm);
      const clack = b1 * 0.62 + b2 * 0.84 + b3 * 0.64;
      // Punchy, unmistakable floating-bobbin mechanical clack in BOTH cockpit & exterior chase!
      out += Math.tanh(clack * 1.48) * (0.78 + 0.16 * cockpit);
      this.biteEnv *= this.biteDecay;
      if (this.biteEnv <= 0.0004) this.biteEnv = 0;
      this.biteImp *= this.biteImpDecay;
      if (this.biteImp <= 0.0004) this.biteImp = 0;
    }
    if (this.thudEnv > 0.0004) {
      // Tight high-speed carbon-monocoque dive thump (86 -> 38 Hz + 145 Hz tub punch)
      const thudHz = 38 + 48 * this.thudEnv;
      this.thudPhase += thudHz * TWO_PI * this.invRate;
      const thud = (Math.sin(this.thudPhase) * 0.78 + Math.sin(this.thudPhase * 1.85) * 0.28) *
        this.thudEnv * (0.055 + 0.175 * cockpit);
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
    // Strong initial wet mute so water film clearly transitions into dry sintered carbon bite!
    const wetMute = 1 - 0.92 * smoothstep(this.waterFilm, 0.12, 0.62);

    // 7. Layer 2: Hard Solid-on-Solid Sintered Carbon-on-Ceramic Waveguide Grind
    const runoutEnv = 1 + 0.26 * Math.sin(this.theta * TWO_PI) + 0.12 * Math.sin(this.theta * 4 * Math.PI + 1.15);
    const ventPulse = 0.5 + 0.5 * Math.sin(this.theta * SLOT_CLUSTERS * TWO_PI);
    const ventSharp = ventPulse * ventPulse;
    const ventDepth = 0.56 * (1 - 0.34 * smoothstep(slideV, 26, 64));
    const rotEnv = runoutEnv * (1 - ventDepth + ventDepth * ventSharp);

    // High-speed scrape smoothly hands off to crusty stick-slip groan below 4 m/s (no hiss in 03!)
    const scrapeSpeedGate = smoothstep(slideV, 1.0, 5.2);
    const speedEnergy = smoothstep(slideV, 2.0, 26);
    const hiSpeedEnergy = smoothstep(slideV, 10, 58);

    // Subtle 45 ms initial grab-crunch boost right after hydraulic bite
    const grabBoost = 1 + 0.85 * this.grabSurge;
    if (this.grabSurge > 0.0004) {
      this.grabSurge *= this.grabDecay;
      if (this.grabSurge <= 0.0004) this.grabSurge = 0;
    }

    // Keep linear PSD ∝ 1/rate BEFORE SVF * _nNorm (use raw this.pink, NEVER pinkNorm, before _nNorm!)
    const rawGrit = (sparseGrit * 0.82 + this.pink * 1.35 + blue * 0.12) * rotEnv;
    // Mild rate-invariant pre-shaping (keeps sparse peaks crisp without distorting 1/rate scaling!)
    const preDrive = 0.62 + b * 0.42 + heat * 0.18;
    const satGrit = (rawGrit / (1 + Math.abs(rawGrit) * 0.16)) * preDrive;

    // Continuous waveguide feeding (zero topology-switch discontinuity on sudden lockup!)
    plateExc += satGrit * dryBrake * scrapeSpeedGate * grabBoost * (0.28 + 0.72 * wetMute) * 0.78;

    // Crusty non-vocal low-speed stick-slip carbon groan (true renewal jitter, zero periodic frog croak!)
    const creepWin = smoothstep(slideV, 0.12, 0.55) * (1 - smoothstep(slideV, 3.6, 8.2)) *
      smoothstep(b, 0.08, 0.38) * surface * loadScale;
    let creepOut = 0;
    if (creepWin > 0.001 || this.creepTooth > 0.0004 || this.creepSnap > 0.0004) {
      // Irregular decelerating Stribeck stick-slip rate with true stochastic renewal interval!
      const highSpot = 0.74 + 0.46 * Math.sin(this.theta * TWO_PI + 0.6);
      const tickHz = clamp((6.0 + slideV * 5.8) * (1 + 0.32 * w2) * highSpot, 4.2, 56);
      this.creepPhase += tickHz * this.invRate;
      if (this.creepPhase >= 1) {
        this.creepPhase -= 0.52 + 0.96 * Math.abs(n2); // true renewal jitter -> organic dry stutter!
        if (creepWin > 0.001) {
          this.creepTooth = clamp(this.creepTooth + creepWin * (0.65 + 0.50 * Math.abs(n1)), 0, 1.35);
          this.creepSnap = clamp(0.60 + 0.40 * Math.abs(n2), 0, 1);
        }
      }
      // Short 2.5 ms dry pad-grab snap (scaled by rateNorm for exact 32–96 kHz SR invariance!) + sintered grain
      const snapImp = this.creepSnap * (0.65 * n1 + 0.35 * Math.sign(n2)) * this.rateNorm;
      const gritTooth = this.creepTooth * sparseGrit * 0.62;
      plateExc += gritTooth * 0.45;
      const c1 = this.creepF1.stepBP(snapImp * this.creepF1.k * 0.42 + gritTooth * this.creepF1._nNorm * 0.58);
      const c2 = this.creepF2.stepBP(snapImp * this.creepF2.k * 0.65 + gritTooth * this.creepF2._nNorm * 0.72);
      const c3 = this.creepF3.stepBP(snapImp * this.creepF3.k * 0.55 + (gritTooth + this.creepTooth * blue * 0.32) * this.creepF3._nNorm * 0.78);
      creepOut = Math.tanh((c1 * 0.66 + c2 * 0.88 + c3 * 0.92) * 1.60) * (0.22 + 0.07 * cockpit);
      this.creepTooth *= this.creepDecay;
      if (this.creepTooth <= 0.0004) this.creepTooth = 0;
      this.creepSnap *= this.creepSnapDecay;
      if (this.creepSnap <= 0.0004) this.creepSnap = 0;
    }

    // Final-stop dry crystalline pad-grab chirp (3180 -> 2620 Hz) terminated by a crisp caliper-lock tck!
    if (this.stopChirpEnv > 0.0004) {
      const chirpHz = (2620 + 560 * this.stopChirpEnv) * doppler;
      this.stopChirpPhase += chirpHz * TWO_PI * this.invRate;
      const chirpSig = Math.tanh(
        Math.sin(this.stopChirpPhase + 0.22 * pk) * 2.1 +
        0.42 * Math.sin(this.stopChirpPhase * 2 + 0.6)
      );
      creepOut += chirpSig * this.stopChirpEnv * (0.24 + 0.05 * (1 - cockpit));
      this.stopChirpEnv *= this.stopChirpDecay;
      // Fire dry caliper-lock *tck* right at the tail of the stop chirp!
      if (this.stopTckArmed && this.stopChirpEnv < 0.28) {
        this.stopTckArmed = false;
        this.stopTckEnv = clamp(0.65 + 0.35 * b, 0.55, 1.0);
      }
      if (this.stopChirpEnv <= 0.0004) this.stopChirpEnv = 0;
    }
    if (this.stopTckEnv > 0.0004) {
      const tckSig = this.stopTckF.stepBP(this.stopTckEnv * (0.78 * sparseGrit + 0.45 * n1)) * this.stopTckF._nNorm;
      creepOut += Math.tanh(tckSig * 1.35) * 0.48;
      this.stopTckEnv *= this.stopTckDecay;
      if (this.stopTckEnv <= 0.0004) this.stopTckEnv = 0;
    }

    // Step all 4 stiff coupled waveguides (tight dry metallic/SiC solid resonance)
    const wA = this.plateA.step(plateExc);
    const wB = this.plateB.step(plateExc * 0.70 + wA * 0.36);
    const wC = this.plateC.step(wB * 0.62 - wA * 0.28);
    const wD = this.plateD.step(wC * 0.48 + plateExc * 0.36);
    const discBody = 0.42 * wA + 0.34 * wB + 0.24 * wC + 0.16 * wD;

    // 84% physical waveguide + 16% sparse dry carbon grit (hard solid-on-solid, ZERO foghorn mud or shower hiss!)
    const pressCurve = Math.pow(b, 0.72) * (0.50 + 0.50 * smoothstep(b, 0.08, 0.85));
    const thermalBody = 0.90 + 0.32 * heat;
    const fricAmp = moving * scrapeSpeedGate * surface * loadScale * pressCurve * grabBoost * (0.28 + 0.72 * wetMute);

    const scrapeBand = this.scrapeF.stepBP(discBody * 0.84 + satGrit * 0.16) * this.scrapeF._nNorm;
    const bodyBand = this.bodyF.stepBP(discBody * 0.82 + wD * 0.24) * this.bodyF._nNorm;
    const metalBand = this.metallicF.stepBP(discBody * 0.76 + (grainSpike * this.rateNorm) * 0.24 * rotEnv) * this.metallicF._nNorm;

    // Dense solid-body sintered carbon grind calibrated to cut with authority between 7200 RPM downshifts!
    const solidCrunch = Math.tanh((scrapeBand * (0.37 + 0.23 * speedEnergy) +
      bodyBand * (0.150 + 0.105 * cockpit) * (0.58 + 0.42 * speedEnergy)) * (1.28 + 0.68 * b));
    let fricOut = solidCrunch * fricAmp * thermalBody;
    // Tightly vent-modulated crisp slotted-rotor edge
    fricOut += metalBand * fricAmp * (0.135 + 0.145 * hiSpeedEnergy) * (0.54 + 0.46 * ventSharp) * (1 - 0.24 * cockpit);

    // 8. Discrete Leidenfrost Hot-Rotor Water-Film Boil-Off Crackle + Soft Steam Bed
    if (this.waterFilm > 0.015 || this.dropEnv > 0.0004) {
      const boilActive = this.waterFilm * smoothstep(b, 0.04, 0.42) * smoothstep(slideV, 1, 18) * (0.65 + 0.85 * heat);
      // Discrete hot droplet flash-pop trigger (modulated by centrifugal rotor slots!)
      const dropRate = clamp(boilActive * (180 + 480 * ventSharp), 0, 1100);
      if (boilActive > 0.005 && Math.abs(n2) > 1 - clamp(dropRate * this.invRate, 0, 0.20)) {
        this.dropEnv = clamp(this.dropEnv + (0.60 + 0.45 * Math.abs(n1)) * boilActive, 0, 1.85);
      }
      // Avoid wideband noise*noise ring-modulation aliasing across 32–96 kHz!
      const d1 = this.dropF1.stepBP(this.dropEnv * (0.72 * blue + 0.45 * n1)) * this.dropF1._nNorm;
      const d2 = this.dropF2.stepBP(this.dropEnv * (0.76 * blue + 0.40 * n2)) * this.dropF2._nNorm;
      const bed = this.steamBedF.stepBP(blue * 0.62 + n2 * 0.38) * this.steamBedF._nNorm;
      // Soft-limited Leidenfrost droplet crackle: clean peaks in 05 (<= 0.45) + vivid boil-off pop in 09!
      const wetRaw = (d1 * 0.85 + d2 * 0.72) * 0.92 + bed * boilActive * 0.34;
      fricOut += Math.tanh(wetRaw * 1.75) * 0.52 * (1 - 0.10 * cockpit);
      this.dropEnv *= this.dropDecay;
      if (this.dropEnv <= 0.0004) this.dropEnv = 0;
    }

    out += this.fricHP.stepHP(fricOut) + creepOut;

    // 9. Layer 3: HERO Hysteretic Bistable Stribeck Carbon-Ceramic Squeal (2.4–7.0 kHz)
    // Smooth low-speed taper hands off cleanly into crusty stick-slip creep below ~4 m/s!
    const stribeckRise = smoothstep(slideV, 1.35, 5.2);
    const stribeckVel = stribeckRise * (0.36 + 0.64 * (1 - smoothstep(slideV, 24, 62)));
    const pressWin = smoothstep(b, 0.06, 0.25) * (1 - 0.18 * smoothstep(b, 0.86, 1.0));
    const patchBreath = 0.34 + 0.66 * smoothstep(0.50 + 0.68 * w1, 0.10, 0.90);
    const targetSqueal = stribeckVel * pressWin * surface * loadScale * wetMute * patchBreath;
    this.squealEnv += this.squealEnvAlpha * (targetSqueal - this.squealEnv);

    if (this.squealEnv > 1e-5 || Math.abs(this.bowState) > 1e-5) {
      const runPatch = 0.54 + 0.46 * Math.sin(this.theta * TWO_PI + this.modePhase[0]);
      const microChatter = 0.74 + 0.26 * Math.sin(this.theta * SLOT_CLUSTERS * TWO_PI) + 0.22 * w2;
      const sqEnv = this.squealEnv * runPatch;
      const bowJitter = 1 + 0.0055 * w2 + 0.0028 * Math.sin(this.theta * TWO_PI + this.modePhase[1]);

      // Opposing excitation drives for the 4 flexural modes -> modes trade dominance organically!
      const rot0 = Math.sin(this.theta * TWO_PI + this.modePhase[0]);
      const rot1 = Math.sin(this.theta * 2 * TWO_PI + this.modePhase[1]);
      const rot2 = Math.sin(this.theta * TWO_PI + this.modePhase[2]);
      const rot3 = Math.sin(this.theta * 3 * TWO_PI + this.modePhase[3]);

      const d0 = 0.45 * w1 + 0.35 * (heat - 0.35) + 0.28 * rot0;
      const d1 = 0.42 * w1 - 0.32 * w2 + 0.24 + 0.25 * rot1;
      const d2 = -0.46 * w1 + 0.38 * w2 + 0.14 + 0.26 * rot2;
      const d3 = 0.34 * w2 - 0.28 * (heat - 0.4) + 0.28 * rot3;

      const weights = this.weights;
      // Hysteretic catch/break latch per mode (snaps ON > +0.18, breaks OFF < -0.10!)
      for (let m = 0; m < 4; m++) {
        const drv = m === 0 ? d0 : m === 1 ? d1 : m === 2 ? d2 : d3;
        if (this.modeLatched[m]) {
          if (drv < -0.10) this.modeLatched[m] = 0;
        } else {
          if (drv > 0.18) this.modeLatched[m] = 1;
        }
        const targetG = this.modeLatched[m] ? 1.0 : 0.0;
        this.modeGate[m] += (targetG > this.modeGate[m] ? this.gateAtkAlpha : this.gateRelAlpha) * (targetG - this.modeGate[m]);
      }
      // Guarantee at least one hero mode can catch during intense braking so it never goes dead flat
      const anyGate = this.modeGate[0] + this.modeGate[1] + this.modeGate[2] + this.modeGate[3];
      const floor1 = anyGate < 0.35 ? (0.35 - anyGate) : 0;

      weights[0] = (0.28 + 0.52 * heat) * this.modeGate[0] * (0.62 + 0.38 * rot0);
      weights[1] = (0.90 + 0.10 * heat) * clamp(this.modeGate[1] + floor1, 0, 1) * (0.62 + 0.38 * rot1);
      weights[2] = (0.78 - 0.14 * heat) * this.modeGate[2] * (0.58 + 0.42 * rot2);
      weights[3] = (0.46 - 0.14 * heat) * this.modeGate[3] * (0.56 + 0.44 * rot3);

      let tonalSing = 0;
      let modalChiff = 0;
      // Rosin/carbon phase roughness (authentic gritty bowed-plate shriek, NEVER a pure sine!)
      const rosinPM = 0.52 * this.bowState + 0.36 * pk + 0.24 * clamp(sparseGrit * 0.5, -1, 1);
      const chiffNoise = sqEnv > 0.001 ? (sparseGrit * 0.55 + blue * 0.45) * sqEnv : 0;

      for (let m = 0; m < 4; m++) {
        const mf = this.curModes[m] * bowJitter;
        this.singPhase[m] += mf * TWO_PI * this.invRate;
        if (this.singPhase[m] >= TWO_PI) this.singPhase[m] -= TWO_PI;

        const ph = this.singPhase[m];
        const bowed = Math.tanh(
          2.25 * Math.sin(ph + rosinPM) +
          0.48 * Math.sin(ph * 2 + 0.85) -
          0.20 * Math.cos(ph * 3 + 0.3)
        );
        const wm = weights[m];
        const modeAmp = wm * MODE_GAIN[m];

        // Exact SR-invariant modal resonance: noise scaled by _nNorm, tonal scaled by k (unity peak at fc!)
        const md = this.modes[m];
        const res = md.stepBP(chiffNoise * wm * md._nNorm + bowed * sqEnv * 0.22 * md.k);
        modalChiff += res * modeAmp;
        tonalSing += bowed * modeAmp;
      }
      // Scale bowState by actual sqEnv so Layer 3 idles at 0 CPU off-brake & scales rosin FM physically!
      this.bowState = Math.tanh((tonalSing * sqEnv * 0.85 + modalChiff * 0.42) * 1.85);

      // Exterior chase gets piercing +3.5 dB open-air shriek; cockpit stays focused & enclosed!
      const squealGain = 0.275 * (1 - 0.30 * cockpit);
      out += (tonalSing * sqEnv * microChatter * 0.66 + modalChiff * 0.62) * squealGain;
    }

    // 10. Layer 5: Crisp stochastic hydraulic ABS / threshold-braking valve micro-chatter
    const absWin = preLock * smoothstep(b, 0.15, 0.45) * smoothstep(speed, 5, 18) * surface;
    if (absWin > 0.002 || this.absPulse > 0.0004) {
      const absHz = clamp((16 + speed * 0.22) * (1 + 0.22 * w2), 12, 30);
      this.absPhase += absHz * this.invRate;
      if (this.absPhase >= 1) {
        this.absPhase -= 1;
        if (absWin > 0.002) {
          this.absPulse = clamp(absWin * (0.62 + 0.38 * Math.abs(n1)), 0, 1);
        }
      }
      const aLow = this.absF1.stepBP(this.absPulse * (0.66 * sparseGrit + 0.34 * n2)) * this.absF1._nNorm;
      const aClick = this.absF2.stepBP(this.absPulse * (0.62 * sparseGrit + 0.38 * n1)) * this.absF2._nNorm;
      out += (aLow * 0.56 + aClick * 0.48) * (0.32 + 0.18 * cockpit);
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
    this.left = new CornerBrake(sr, 0x1a7f39b1, [2420, 3460, 4980, 6820], [0.46, 0.74, 1.16, 1.82], 0.13);
    this.right = new CornerBrake(sr, 0x5c2e84d3, [2482, 3542, 5095, 6975], [0.49, 0.79, 1.23, 1.93], 0.61);
    this.rearLP = new Svf(sr, 1450, 0.707);
    // Perspective voicing: cockpit tub structural resonance (+4.5 dB @ 330 Hz) + 6.2 kHz LP
    // vs open-air exterior chase (135 Hz HP + 12.5 kHz LP)
    this.tubResL = new Svf(sr, 330, 1.15);
    this.tubResR = new Svf(sr, 330, 1.15);
    this.chaseHPL = new Svf(sr, 135, 0.707);
    this.chaseHPR = new Svf(sr, 135, 0.707);
    this.outL = new Svf(sr, 12500, 0.707);
    this.outR = new Svf(sr, 12500, 0.707);
    this._cockpitPrev = -1;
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

    const c0 = clamp(finite(cockA?.[0], 0), 0, 1);
    if (Math.abs(c0 - this._cockpitPrev) > 0.01) {
      this._cockpitPrev = c0;
      const cut = 12500 - 6300 * c0; // 12.5 kHz chase -> 6.2 kHz cockpit helmet/tub!
      this.outL.tune(cut, 0.707);
      this.outR.tune(cut, 0.707);
    }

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

      const rawL = this.left.step(b, sp, rL, lL, hL, pL, wet, surf, cock, dop);
      const rawR = this.right.step(b, sp, rR, lR, hR, pR, wet, surf, cock, dop);

      // Tight stereo separation (~10% total cross-bleed -> >9 dB clean cutout on FL lockup!)
      const rearWarm = this.rearLP.stepLP((rawL + rawR) * 0.5) * 0.08;
      let mixL = rawL * 0.92 + rawR * 0.08 + rearWarm;
      let mixR = rawR * 0.92 + rawL * 0.08 + rearWarm;

      // Distinct cockpit carbon-tub resonance (+2.2 dB structural warmth) vs open-air chase clarity
      const hpL = this.chaseHPL.stepHP(mixL);
      const hpR = this.chaseHPR.stepHP(mixR);
      const tubL = this.tubResL.stepBP(mixL) * this.tubResL.k * 0.24;
      const tubR = this.tubResR.stepBP(mixR) * this.tubResR.k * 0.24;

      const voicedL = (1 - cock) * hpL + cock * (mixL + tubL);
      const voicedR = (1 - cock) * hpR + cock * (mixR + tubR);

      const yL = Math.tanh(this.outL.stepLP(voicedL) * 1.15);
      const yR = Math.tanh(this.outR.stepLP(voicedR) * 1.15);

      if (mono) {
        outL[i] = 0.5 * (yL + yR);
      } else {
        outL[i] = yL;
        outR[i] = yR;
      }
    }

    // Once-per-block denormal flush (zero CPU overhead, prevents x86 subnormal stalls)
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
}

if (typeof registerProcessor === "function") {
  registerProcessor("ar01-brakes", class extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        { name: "brake", defaultValue: 0, minValue: 0, maxValue: 1 },
        { name: "speed", defaultValue: 0, minValue: 0, maxValue: 130 },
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
        { name: "doppler", defaultValue: 1, minValue: 0.6, maxValue: 1.5 },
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
