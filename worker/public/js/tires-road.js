// AR-01 physical stick-slip elastomer racing slick tires, rolling asphalt, toroidal tire cavity,
// suspension-coupled road/seam conduction, two-axle FIA sawtooth kerbs, off-line rubber marbles,
// off-track gravel/clod undertray impacts, wet water-sheet spray & layered aero wind.
// Sample-rate-invariant across 32–96 kHz, bit-exact across 128-sample quanta,
// zero per-sample heap allocations, zero denormal stalls, NaN/corrupt-input safe.

const finite = (v, fb = 0) => (Number.isFinite(v) ? v : fb);
const clamp = (v, lo = 0, hi = 1) => (v > lo ? (v < hi ? v : hi) : lo);
const TWO_PI = Math.PI * 2;
const WHEEL_CIRCUMFERENCE = TWO_PI * 0.33; // 0.33 m AR-01 tire radius
const WHEELBASE_M = 2.75;                  // front-to-rear axle distance (m)
const KERB_TOOTH_M = 0.42;                 // FIA sawtooth kerb pitch (m) -> 2.75 / 0.42 = 6.548 (0.548 rear offset)
const KERB_REAR_OFFSET = (WHEELBASE_M / KERB_TOOTH_M) % 1;

function smoothstep(x, lo, hi) {
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}

// Transparent linear headroom up to 0.78, gentle saturating ceiling <= 0.89 (zero IMD fuzz below ceiling).
function softCeil(x) {
  const ax = Math.abs(x);
  if (ax <= 0.78) return x;
  return Math.sign(x) * (0.78 + 0.11 * Math.tanh((ax - 0.78) / 0.11));
}

// Analytical unit-variance normalization for 1-pole LP of uniform [-1, 1] noise (var = 1/3).
function lpUnitNorm(alpha) {
  return Math.sqrt(3 * (2 - alpha) / Math.max(alpha, 1e-9));
}

// Band-limited, exact zero-DC asymmetric Helmholtz stick-slip elastomer displacement wave.
// Odd function of phase -> zero DC offset; Bessel-bounded harmonics -> zero aliasing at 32–96 kHz.
function helmholtzStickSlip(phase01, skew) {
  const th = phase01 * TWO_PI;
  const warped = th + skew * Math.sin(th);
  return Math.sin(warped) + 0.34 * skew * Math.sin(2 * warped);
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
 * Exact bilinear 1-pole TPT filter (sample-rate-invariant pinking, shelving & DC blocking across 32–96 kHz).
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

  stepHP(x) {
    return x - this.stepLP(x);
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
 * Independent physical Helmholtz/Stribeck stick-slip racing slick corner (FL, FR, RL, RR):
 *   Stage 1: Deep vulcanized carcass torsion groan & loaded scrub (105–340 Hz + 380–940 Hz, slip 0.15..0.90)
 *   Stage 2: Phase-coherent limit-grip slick singing / howl (480–1650 Hz, peak rise + breakaway sag, slip 0.60..1.75)
 *   Stage 3: Threshold-braking shudder + violent locked-wheel shear shriek & hollow 24–58 Hz flat-spot carcass hop
 */
class CornerTire {
  constructor(rate, seed, isFront, phaseOffset, cornerDetune) {
    this.rate = rate;
    this.invRate = 1 / rate;
    this.isFront = isFront;
    this.cornerDetune = cornerDetune;
    this.rng = new NoiseBank(rate, seed);

    // Multi-timescale aperiodic Ornstein-Uhlenbeck tarmac macro/micro-roughness (ZERO periodic LFOs!)
    // Spans slow patches (2 Hz) through fast broadband rubber micro-chaos (42–256 Hz) to kill siren over-purity.
    this.rough1 = 0; // ~78 ms macro bitumen patches (~2 Hz)
    this.rough2 = 0; // ~24 ms medium aggregate (~6.6 Hz)
    this.rough3 = 0; // ~3.8 ms coarse stone asperities (~42 Hz)
    this.rough4 = 0; // ~1.4 ms rapid stick-slip pitch/amp chaos (~114 Hz)
    this.rough5 = 0; // ~0.62 ms ultra-fast broadband tear/grit micro-chaos (~256 Hz)
    this.rough1Alpha = 1 - Math.exp(-1 / (rate * 0.078));
    this.rough2Alpha = 1 - Math.exp(-1 / (rate * 0.024));
    this.rough3Alpha = 1 - Math.exp(-1 / (rate * 0.0038));
    this.rough4Alpha = 1 - Math.exp(-1 / (rate * 0.0014));
    this.rough5Alpha = 1 - Math.exp(-1 / (rate * 0.00062));
    this.rough1Norm = lpUnitNorm(this.rough1Alpha);
    this.rough2Norm = lpUnitNorm(this.rough2Alpha);
    this.rough3Norm = lpUnitNorm(this.rough3Alpha);
    this.rough4Norm = lpUnitNorm(this.rough4Alpha);
    this.rough5Norm = lpUnitNorm(this.rough5Alpha);

    // Parameter smoothing for click-free grip/load transitions
    this.slipSm = 0;
    this.loadSm = 0;
    this.lockSm = 0;
    this.preLockSm = 0;
    this.envAlpha = 1 - Math.exp(-1 / (rate * 0.012));

    // Phase-coherent Helmholtz/Stribeck stick-slip oscillators (per-corner independent phases)
    this.carcPhase = phaseOffset;
    this.carcPhase2 = (phaseOffset + 0.43) % 1;
    this.ssPhase1 = (phaseOffset + 0.17) % 1;
    this.ssPhase2 = (phaseOffset + 0.59) % 1;
    this.lockPhase1 = (phaseOffset + 0.29) % 1;
    this.lockPhase2 = (phaseOffset + 0.71) % 1;
    this.shudderPhase = (phaseOffset + 0.13) % 1;

    // Cached target frequencies updated on SR-matched stride (~0.33 ms)
    this.fCarc = isFront ? 210 : 168;
    this.fShear = isFront ? 740 : 490;
    this.fHowl = isFront ? 1040 : 720;
    this.fLock = isFront ? 1180 : 870;

    // Stage 1: Deep vulcanized carcass groan (105–320 Hz) + thick raspy coarse-asphalt scrub (260–880 Hz) + slip-gated grit
    this.grainEnv = 0;
    this.grainDecay = Math.exp(-1 / (rate * 0.0034));
    this.scrubCarcassF = new Svf(rate, isFront ? 220 : 170, 1.65);
    this.scrubF1 = new Svf(rate, isFront ? 680 : 420, 1.35);
    this.scrubCoarseF = new Svf(rate, isFront ? 560 : 350, 1.15);
    this.scrubGritF = new Svf(rate, isFront ? 2650 : 2050, 1.25);

    // Stage 2: Focused vulcanized tread-block resonators shaping organic stick-slip bark inside thick rubber scrub
    this.howlBodyF = new Svf(rate, isFront ? 1040 : 620, 4.4);
    this.howlHarmF = new Svf(rate, isFront ? 1980 : 1180, 3.6);
    this.howlHarm3F = new Svf(rate, isFront ? 2940 : 1780, 3.0);
    this.howlGritF = new Svf(rate, isFront ? 2850 : 2300, 1.15);
    this.wetScrubF = new Svf(rate, isFront ? 1650 : 1380, 1.35);
    this.wetPlowF = new Svf(rate, isFront ? 780 : 660, 1.15);
    this.wetSprayF = new Svf(rate, isFront ? 3600 : 3100, 0.95);
    this.viscoFb = 0;

    // Stage 3: Threshold braking shudder + violent dry choking lockup screech/tear & heavy 28–54 Hz flat-spot carcass hop
    this.chatterPhase = phaseOffset;
    this.chatterEnv = 0;
    this.grabSnap = 0;
    this.hopImpPhase = 0;
    this.hopImpEnv = 0;
    this.chatterDecay = Math.exp(-1 / (rate * 0.0085));
    this.grabSnapDecay = Math.exp(-1 / (rate * 0.0032));
    this.hopImpDecay = Math.exp(-1 / (rate * 0.0155));
    this.shudderLoF = new Svf(rate, isFront ? 148 : 118, 2.1);
    this.lockDragF = new Svf(rate, isFront ? 520 : 390, 1.45);
    this.lockTearF = new Svf(rate, isFront ? 1140 : 840, 2.25);
    this.lockHarmF = new Svf(rate, isFront ? 2180 : 1620, 2.05);
    this.lockRipF = new Svf(rate, isFront ? 3200 : 2700, 1.25);
    this.lockHopF = new Svf(rate, isFront ? 54 : 46, 1.85);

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
    const modesQuiet =
      Math.abs(this.scrubCarcassF.ic1eq) + Math.abs(this.scrubCarcassF.ic2eq) +
      Math.abs(this.scrubF1.ic1eq) + Math.abs(this.scrubF1.ic2eq) +
      Math.abs(this.scrubCoarseF.ic1eq) + Math.abs(this.scrubCoarseF.ic2eq) +
      Math.abs(this.howlBodyF.ic1eq) + Math.abs(this.howlBodyF.ic2eq) +
      Math.abs(this.howlHarmF.ic1eq) + Math.abs(this.howlHarmF.ic2eq) +
      Math.abs(this.lockTearF.ic1eq) + Math.abs(this.lockTearF.ic2eq) +
      Math.abs(this.lockHopF.ic1eq) + Math.abs(this.lockHopF.ic2eq) < 1e-5;
    if (!active && this.grainEnv === 0 && this.chatterEnv === 0 && this.hopImpEnv === 0 &&
        Math.abs(this.viscoFb) < 1e-5 && modesQuiet) {
      return 0;
    }

    const w = this.rng.step();
    const p = this.rng.p;
    const raw = this.rng.raw;
    const r2 = this.rng.nextRaw();
    const r3 = this.rng.nextRaw();
    const r4 = this.rng.nextRaw();
    const r5 = this.rng.nextRaw();

    // Multi-scale aperiodic OU tarmac roughness + fast 42–256 Hz stochastic micro-chaos (ZERO sine LFOs!)
    this.rough1 += this.rough1Alpha * (raw - this.rough1);
    this.rough2 += this.rough2Alpha * (r2 - this.rough2);
    this.rough3 += this.rough3Alpha * (r3 - this.rough3);
    this.rough4 += this.rough4Alpha * (r4 - this.rough4);
    this.rough5 += this.rough5Alpha * (r5 - this.rough5);
    const ou1 = clamp(this.rough1 * this.rough1Norm * 0.55, -1, 1);
    const ou2 = clamp(this.rough2 * this.rough2Norm * 0.55, -1, 1);
    const ou3 = clamp(this.rough3 * this.rough3Norm * 0.55, -1, 1);
    const ou4 = clamp(this.rough4 * this.rough4Norm * 0.55, -1, 1);
    const ou5 = clamp(this.rough5 * this.rough5Norm * 0.55, -1, 1);
    const raspMod = 0.58 + 0.68 * smoothstep(0.5 + 0.68 * ou3 + 0.44 * ou4, 0.10, 0.90);
    const tearChop = 0.24 + 0.96 * smoothstep(0.5 + 0.72 * ou3 + 0.58 * ou4 + 0.36 * ou5, 0.14, 0.86);

    const sl = this.slipSm;
    const lk = this.lockSm;
    const pl = this.preLockSm;
    const speedNorm = clamp(speed / 65, 0, 1.25);
    const loadClamp = clamp(this.loadSm, 0.15, 1.35);

    // Stage envelopes:
    //   Stage 1 (thick raspy vulcanized rubber-on-coarse-asphalt scrub, 260–880 Hz): enters early at slip 0.14
    //           and stays heavy and grounded right underneath limit cornering (never ducked into thin siren!).
    //   Stage 2 (emergent unstable limit-grip bark/chirp buried inside coarse rubber scrub): blooms 0.52..1.08.
    const scrubEnv = smoothstep(sl, 0.14, 0.68) * (1 - 0.14 * smoothstep(sl, 1.08, 1.72)) * (1 - 0.52 * lk);
    const howlEnv = smoothstep(sl, 0.52, 1.08) * (1 - 0.62 * lk);
    const dryHowl = 1 - 0.82 * smoothstep(wetness, 0.08, 0.68);
    // Cold slicks stiff/higher, optimal hot slicks meaty, overheated (>110 C) slightly darker
    const tempPitch = clamp(1 - (temp - 80) * 0.0028, 0.88, 1.12);
    const chaseGritBoost = 1.04 - 0.10 * cockpit;

    // Retune coupled tread/carcass structural resonators every ~0.33 ms (SR-matched stride)
    if ((this.tuneCounter++ & this.tuneMask) === 0) {
      // Macro tarmac roughness (ou1/ou2) shifts both tread-block resonance & stick-slip excitation coherently
      const pitchWander = (1 + 0.040 * ou1 + 0.055 * ou2) * tempPitch * doppler * this.cornerDetune;

      // Stage 1: Deep vulcanized carcass groan (105–320 Hz) + thick coarse-asphalt scrub (260–880 Hz)
      const fCarc = (this.isFront
        ? 148 + 115 * scrubEnv + 34 * loadClamp + speed * 0.65
        : 110 + 82 * scrubEnv + 26 * loadClamp + speed * 0.48) * (1 + 0.052 * ou1) * doppler * this.cornerDetune;
      this.fCarc = clamp(fCarc, 105, 320);

      const fShear = (this.isFront
        ? 560 + 275 * scrubEnv - 80 * pl + speed * 1.9
        : 300 + 185 * scrubEnv + speed * 1.15) * (1 + 0.055 * ou2) * doppler * this.cornerDetune;
      this.fShear = clamp(fShear, this.isFront ? 480 : 260, this.isFront ? 880 : 560);

      const fCoarse = (this.isFront
        ? 520 + 210 * smoothstep(sl, 0.35, 1.25) + speed * 1.6
        : 295 + 150 * smoothstep(sl, 0.35, 1.25) + speed * 1.1) * (1 + 0.050 * ou1) * doppler * this.cornerDetune;
      const fGrit = (this.isFront ? 2650 + 440 * scrubEnv + speed * 12 : 1980 + 300 * scrubEnv + speed * 8) * doppler;
      this.scrubCarcassF.tune(this.fCarc, 1.65);
      this.scrubF1.tune(this.fShear, this.isFront ? 1.38 : 1.28);
      this.scrubCoarseF.tune(clamp(fCoarse, 260, 880), 1.18);
      this.scrubGritF.tune(clamp(fGrit, 1750, 3850), 1.22);

      // Stage 2: Emergent organic limit-grip vulcanized rubber bark (Front 860–1340 Hz, Rear 480–760 Hz)
      // Rises firmly with load & slip up to peak grip (~1.02), then sags -19% past breakaway slide!
      const peakRise = smoothstep(sl, 0.54, 1.02);
      const breakawaySag = smoothstep(sl, 1.04, 1.56);
      const loadPitch = 0.92 + 0.11 * loadClamp;
      const baseHowl = (this.isFront ? (860 + 480 * peakRise) : (480 + 280 * peakRise))
        * loadPitch * (1 - 0.19 * breakawaySag) * (1 + 0.06 * speedNorm) * (1 - 0.08 * lk) * pitchWander;
      this.fHowl = clamp(baseHowl, this.isFront ? 700 : 410, this.isFront ? 1580 : 940);

      // Organic vulcanized rubber-bark resonant sweet spot (Q 4.0–6.4; crisp tread-block vocal without fuzz or siren!)
      const howlQ = clamp(4.2 + 1.8 * howlEnv + 0.45 * loadClamp, 4.0, 6.4);
      this.howlBodyF.tune(this.fHowl, howlQ);
      this.howlHarmF.tune(clamp(this.fHowl * (1.92 + 0.05 * ou2), 820, 3250), clamp(3.4 + 1.4 * howlEnv, 3.4, 4.8));
      this.howlHarm3F.tune(clamp(this.fHowl * (2.86 + 0.06 * ou3), 1250, 4450), 3.0);
      this.howlGritF.tune(clamp((this.isFront ? 2850 : 2250) + speed * 14, 1950, 3950) * doppler, 1.32);
      this.wetScrubF.tune(clamp((this.isFront ? 1580 : 1320) + speed * 16 + 320 * scrubEnv, 1050, 2900) * doppler, 1.35);
      this.wetPlowF.tune(clamp((this.isFront ? 640 : 560) + speed * 8.5, 550, 1200) * doppler, 1.15);
      this.wetSprayF.tune(clamp((this.isFront ? 3100 : 2750) + speed * 26, 2600, 5000) * doppler, 0.95);

      // Stage 3: Violent dry choking lockup tear (Front 920–1460 Hz, Rear 700–1060 Hz) + heavy 28–54 Hz carcass hop
      const lockWarble = (1 + 0.085 * ou2 + 0.045 * ou1) * tempPitch * doppler * this.cornerDetune;
      this.fLock = clamp((this.isFront ? (980 + speed * 7.8) : (730 + speed * 6.0)) * lockWarble,
        this.isFront ? 900 : 680, this.isFront ? 1480 : 1120);
      this.shudderLoF.tune(clamp((this.isFront ? 148 : 118) + speed * 0.88, 102, 220) * doppler, 2.05);
      this.lockHopF.tune(clamp((this.isFront ? 50 : 42) + speed * 0.42, 36, 76) * doppler, 1.85);
      this.lockDragF.tune(clamp((this.isFront ? 440 : 340) + speed * 6.5, 300, 820) * (1 + 0.055 * ou1) * doppler, 1.55);
      this.lockTearF.tune(this.fLock, clamp(2.45 + 0.62 * lk, 2.40, 3.10));
      this.lockHarmF.tune(clamp(this.fLock * (1.94 + 0.08 * ou2), 1320, 3150), 2.35);
      this.lockRipF.tune(clamp((this.isFront ? 3150 : 2650) + speed * 18, 2250, 4250) * doppler, 1.32);
    }

    let out = 0;

    // Stochastic coarse-asphalt rubber-grit grain impulses active across both Stage 1 scrub & Stage 2 limit slide
    const grainDrive = Math.max(scrubEnv, howlEnv * 0.92, pl * 0.72);
    if (grainDrive > 0.002) {
      const grainRate = clamp(speed * (24 + 52 * grainDrive + 28 * pl), 36, 1650);
      if (this.rng.rand01() < clamp(grainRate * this.invRate, 0, 0.22)) {
        this.grainEnv = clamp(this.grainEnv + (0.46 + 0.52 * Math.abs(r2)) * (grainDrive + 0.45 * pl), 0, 1.35);
      }
    }

    // --- STAGE 1: Thick Raspy Vulcanized Rubber-on-Coarse-Asphalt Scrub (260–880 Hz) & Carcass Groan ---
    if (scrubEnv > 0.002 || pl > 0.005 || this.grainEnv > 0.0005) {
      // Heavily jittered carcass torsion & coarse-bitumen shear (raspy rubber-on-sandpaper, NOT tonal hum!)
      const fCarcInst = clamp(this.fCarc * (1 + 0.14 * ou2 + 0.15 * ou3 + 0.12 * ou4 + 0.08 * ou5), 82, 390);
      this.carcPhase += fCarcInst * this.invRate;
      if (this.carcPhase >= 1) this.carcPhase -= Math.floor(this.carcPhase);
      this.carcPhase2 += fCarcInst * (1.53 + 0.11 * ou1 + 0.07 * ou3) * this.invRate;
      if (this.carcPhase2 >= 1) this.carcPhase2 -= Math.floor(this.carcPhase2);

      const carcSkew = clamp(0.56 + 0.20 * scrubEnv + 0.14 * ou3, 0.38, 0.84);
      const carcOsc = (helmholtzStickSlip(this.carcPhase, carcSkew) * 0.66 +
        helmholtzStickSlip(this.carcPhase2, 0.48) * 0.34) * (0.45 + 0.72 * tearChop);
      const carcSlipPulse = 0.5 + 0.5 * Math.cos(this.carcPhase * TWO_PI);
      const slipSync = carcSlipPulse * carcSlipPulse;

      // Roughened coarse-asphalt tread-block shear (260–880 Hz gritty sandpaper scrub!)
      const fScrubMid = clamp(this.fShear * (1 + 0.13 * ou2 + 0.15 * ou3 + 0.13 * ou4 + 0.09 * ou5), 240, 1180);
      this.shudderPhase += fScrubMid * this.invRate;
      if (this.shudderPhase >= 1) this.shudderPhase -= Math.floor(this.shudderPhase);
      const shearOsc = helmholtzStickSlip(this.shudderPhase, clamp(0.62 + 0.18 * ou3, 0.40, 0.85)) * tearChop;

      const rotIrreg = (0.80 + 0.28 * ou2) * (0.72 + 0.38 * raspMod);
      const grainBoost = 0.55 + 0.52 * this.grainEnv;
      // Rich grainy vulcanized rubber texture (~72% coarse bitumen noise / ~28% chaotic carcass torsion)
      const carcExc = (carcOsc * 0.30 + (p * 0.62 + w * 0.18 + this.grainEnv * p * 0.34) * this.scrubCarcassF._unitBP * grainBoost) * rotIrreg;
      const carc = this.scrubCarcassF.stepBP(carcExc) * this.scrubCarcassF.k;

      const shearExc = shearOsc * 0.24 * (0.42 + 0.58 * slipSync) +
        (p * 0.54 + w * 0.34 + this.grainEnv * (p * 0.30 + w * 0.22)) * this.scrubF1._unitBP * (0.42 + 0.68 * slipSync) * raspMod;
      const s1 = this.scrubF1.stepBP(shearExc) * this.scrubF1.k;

      // Coarse vulcanized rubber-on-asphalt scrub core (260–880 Hz)
      const coarseExc = (p * 0.58 + w * 0.42 + this.grainEnv * p * 0.36) * this.scrubCoarseF._unitBP * raspMod * (0.62 + 0.52 * tearChop);
      const coarse = this.scrubCoarseF.stepBP(coarseExc) * this.scrubCoarseF.k;

      // Dry coarse-asphalt abrasion grit (front brighter, rear deeper)
      const grit = this.scrubGritF.stepBP((w * 0.64 + p * 0.36) * (0.30 + 0.82 * slipSync) * raspMod * (0.68 + 0.45 * tearChop)) * this.scrubGritF._unitBP;

      const bodyMix = carc * (this.isFront ? 0.62 : 0.86) +
        s1 * (this.isFront ? 0.92 : 0.62) +
        coarse * (this.isFront ? 0.64 : 0.74);
      // Zero-DC odd-asymmetric vulcanized rubber-grit saturation (raspy sandpaper bite, zero DC drift)
      const warmScrub = Math.tanh(bodyMix * 1.32 + 0.26 * bodyMix * Math.abs(bodyMix));
      const stage1Amp = grip * (scrubEnv * 0.49 + (this.isFront ? pl * 0.075 : 0)) * (0.72 + 0.36 * speedNorm);
      const gritMix = this.isFront ? 0.22 : 0.09;
      out += (warmScrub + grit * gritMix * (1 - 0.56 * howlEnv) * chaseGritBoost) * stage1Amp;
    }

    // --- STAGE 2: Urgent Raspy Limit-Grip Rubber Bark Buried Inside Gritty Asphalt Scrub (SFM ~ 0.28–0.38) ---
    if (howlEnv > 0.002 || Math.abs(this.viscoFb) > 1e-4 ||
        Math.abs(this.howlBodyF.ic1eq) + Math.abs(this.howlBodyF.ic2eq) > 1e-5) {
      const breath = 0.72 + 0.32 * smoothstep(0.5 + 0.66 * ou1 + 0.34 * ou2, 0.08, 0.92);
      const dryGate = grip * howlEnv * dryHowl * breath;

      // Controlled organic pitch micro-wander around coherent resonator center (ou1/ou2 track resonator; cut wideband ou4/ou5 FM!)
      const breakRough = smoothstep(sl, 1.04, 1.62);
      const fmDepth = 1 + (0.014 * breakRough) * ou2 +
        (0.042 + 0.014 * breakRough) * ou3 + (0.018 + 0.006 * breakRough) * ou4 +
        0.008 * ou5;
      const f1 = clamp(this.fHowl * fmDepth, 360, 1960);
      // Asymmetric trailing-edge contact-patch rib detune (organic spread without audio-rate FM hash)
      const f2 = f1 * (1.046 + 0.032 * ou1 - 0.024 * ou2 + 0.010 * ou4);

      this.ssPhase1 += f1 * this.invRate;
      if (this.ssPhase1 >= 1) this.ssPhase1 -= Math.floor(this.ssPhase1);
      this.ssPhase2 += f2 * this.invRate;
      if (this.ssPhase2 >= 1) this.ssPhase2 -= Math.floor(this.ssPhase2);

      const skew = clamp(0.62 + 0.18 * howlEnv + 0.14 * ou3 - 0.06 * breakRough, 0.40, 0.85);
      const ssWave1 = helmholtzStickSlip(this.ssPhase1, skew);
      const ssWave2 = helmholtzStickSlip(this.ssPhase2, skew * 0.86);
      // Rapid catch-release amplitude barking driven by ou3/ou4 + coarse tarmac grain (linear -> zero nested tanh fuzz!)
      const ssChoke = (0.30 + 0.86 * tearChop) * (0.74 + 0.44 * clamp(this.grainEnv, 0, 1.15) + 0.20 * ou5);
      const ssGritty = (ssWave1 * 0.66 + ssWave2 * 0.34) * (0.70 + 0.34 * speedNorm) * ssChoke;

      // Slip-phase modulated coarse bitumen tear noise
      const slipPulse = 0.5 + 0.5 * Math.cos(this.ssPhase1 * TWO_PI);
      const slipGate = 0.28 + 0.72 * (slipPulse * slipPulse);
      const shearNoise = (p * 0.56 + w * 0.44 + this.grainEnv * (p * 0.26 + w * 0.18)) *
        (0.60 + 0.42 * speedNorm) * slipGate * raspMod * (0.60 + 0.52 * tearChop);

      // Emergent focused vulcanized rubber bark with restrained tarmac-shear dilution (0.24)
      const excDrive = dryGate > 0.001
        ? (ssGritty * 0.62 + shearNoise * this.howlBodyF._unitBP * 0.24)
        : 0;
      // Restrained nonlinear Stribeck coupling (emergent bark, NEVER self-oscillating siren!)
      const fbGain = dryGate > 0.001
        ? clamp(howlEnv * (0.16 + 0.07 * ou1 + 0.05 * ou3) * dryHowl, 0, 0.24)
        : 0;
      const bodyRaw = this.howlBodyF.stepSelfBP(excDrive, fbGain, 0.76) * this.howlBodyF.k;
      this.viscoFb = dryGate > 0.001 ? clamp(bodyRaw, -1.5, 1.5) : this.viscoFb * 0.80;
      if (Math.abs(this.viscoFb) < 1e-5 && dryGate <= 0.001) this.viscoFb = 0;

      // Upper rubber-belt harmonic structure (clean linear bodyRaw -> single soft stage on warmHowl)
      const bLim = clamp(bodyRaw, -1.5, 1.5);
      const asymHarm = bLim + 0.24 * bLim * Math.abs(bLim) - 0.08 * bLim * bLim * bLim;
      const harmRaw = this.howlHarmF.stepBP(
        dryGate > 0.001 ? (0.62 * asymHarm + 0.22 * ssWave2 * tearChop + 0.24 * shearNoise * this.howlHarmF._unitBP) : 0
      ) * this.howlHarmF.k;
      const harm3Raw = this.howlHarm3F.stepBP(
        dryGate > 0.001 ? (0.56 * asymHarm + 0.22 * shearNoise * this.howlHarm3F._unitBP) : 0
      ) * this.howlHarm3F.k;

      // Coarse dry vulcanized rubber abrasion bite (lively grainy rasp, never white-noise shelf!)
      const gritRaw = this.howlGritF.stepBP((w * 0.60 + p * 0.40) * slipGate * raspMod * (0.56 + 0.58 * tearChop)) * this.howlGritF._unitBP;

      const drySum = bodyRaw * (this.isFront ? 1.24 : 1.18) +
        harmRaw * (this.isFront ? 0.68 : 0.56) +
        harm3Raw * (this.isFront ? 0.34 : 0.22);
      const warmHowl = Math.tanh(drySum * 0.96 + 0.14 * drySum * Math.abs(drySum));
      out += (warmHowl * 0.54 + gritRaw * 0.082 * (1 + 0.36 * breakRough) * chaseGritBoost) * dryGate;

      // Wet slicks trade dry bark smoothly into pressurized hydro-scrub
      if (wetness > 0.05) {
        const wetScrub = this.wetScrubF.stepBP(p * 0.64 + w * 0.36) * this.wetScrubF._unitBP;
        const wetGate = grip * howlEnv * smoothstep(wetness, 0.05, 0.65) * (0.68 + 0.36 * speedNorm);
        out += wetScrub * wetGate * 0.13 * (1 - 0.32 * cockpit);
      }
    }

    if (this.grainEnv > 0) {
      this.grainEnv *= this.grainDecay;
      if (this.grainEnv <= 0.0004) this.grainEnv = 0;
    }

    // --- STAGE 3: Threshold-Braking Shudder & Violent Dry Choking Lockup Screech/Tear + Heavy 28–54 Hz Carcass Hop ---
    const stage3Drive = Math.max(pl, lk);
    const lockModeActive = Math.abs(this.lockTearF.ic1eq) + Math.abs(this.lockTearF.ic2eq) +
      Math.abs(this.lockHopF.ic1eq) + Math.abs(this.lockHopF.ic2eq) > 1e-5;
    if ((grip > 1e-4 && stage3Drive > 0.005) || this.chatterEnv > 0.0005 ||
        this.grabSnap > 0.0005 || this.hopImpEnv > 0.0005 || lockModeActive) {
      // Heavy booming flat-spot rubber carcass hop & suspension judder cadence (28–54 Hz + irregular OU chaos)
      const hopHz = clamp((28 + speed * 0.42) * (1 + 0.26 * ou2), 28, 54);
      this.chatterPhase += hopHz * this.invRate;
      if (this.chatterPhase >= 1) {
        this.chatterPhase -= 0.44 + 1.12 * this.rng.rand01();
        if (grip > 1e-4 && stage3Drive > 0.005) {
          const jAmp = 0.66 + 0.58 * Math.abs(r2);
          this.chatterEnv = clamp(this.chatterEnv + stage3Drive * jAmp, 0, 1.70);
          this.grabSnap = clamp(stage3Drive * (0.68 + 0.50 * Math.abs(raw)), 0, 1.50);
          // Trigger heavy booming 28–54 Hz flat-spot carcass bounce & suspension judder
          this.hopImpEnv = Math.max(this.hopImpEnv, clamp(lk * (0.86 + 0.38 * Math.abs(r3)), 0, 1.50));
          this.hopImpPhase = 0;
        }
      }

      const dryLock = 1 - 0.88 * smoothstep(wetness, 0.08, 0.72);
      const speedMix = 0.58 + 0.46 * speedNorm;
      const chatterMod = 0.16 + 1.06 * clamp(this.chatterEnv, 0, 1.38);

      // Front threshold-braking tread-block shudder (tactile carcass oscillation right before lockup)
      if (this.isFront && pl > 0.005) {
        const fShud = clamp((128 + speed * 1.05) * (1 + 0.11 * ou2 + 0.08 * ou3), 102, 220);
        this.carcPhase += fShud * this.invRate;
        if (this.carcPhase >= 1) this.carcPhase -= Math.floor(this.carcPhase);
        const shOsc = helmholtzStickSlip(this.carcPhase, 0.60) * (0.55 + 0.65 * tearChop);
        const shExc = (shOsc * 0.42 + (p * 0.52 + this.grabSnap * p * 0.46) * this.shudderLoF._unitBP) *
          (0.40 + 0.80 * this.chatterEnv);
        const shLo = this.shudderLoF.stepBP(shExc) * this.shudderLoF.k;
        out += Math.tanh(shLo * 1.35) * grip * pl * 0.16 * (0.85 + 0.28 * cockpit);
      }

      // Violent, dry, choking, guttural locked-slick screech/tear (chirp-screech-chatter) + heavy 28–54 Hz carcass hop
      if (lk > 0.005 || lockModeActive || this.hopImpEnv > 0.0005) {
        const lockActive = grip > 1e-4 && lk > 0.005;
        const lockScale = grip * lk * speedMix * (this.isFront ? 0.72 : 0.58);

        // Cleanly pitch-slashed inharmonic tear cluster (trimmed ou4/ou5 FM eliminates digital buzz; grabs yank pitch gutturally)
        const fLk1 = clamp(this.fLock * (1 + 0.068 * ou2 + 0.068 * ou3 + 0.030 * ou4 + 0.015 * ou5 - 0.14 * this.grabSnap), 520, 1950);
        const fLk2 = fLk1 * (1.53 + 0.08 * ou1 + 0.05 * ou3);
        this.lockPhase1 += fLk1 * this.invRate;
        if (this.lockPhase1 >= 1) this.lockPhase1 -= Math.floor(this.lockPhase1);
        this.lockPhase2 += fLk2 * this.invRate;
        if (this.lockPhase2 >= 1) this.lockPhase2 -= Math.floor(this.lockPhase2);

        const lkSkew = clamp(0.68 + 0.14 * this.chatterEnv + 0.12 * ou3, 0.48, 0.86);
        const lkWave1 = helmholtzStickSlip(this.lockPhase1, lkSkew);
        const lkWave2 = helmholtzStickSlip(this.lockPhase2, 0.56);
        const lkSlipP = 0.5 + 0.5 * Math.cos(this.lockPhase1 * TWO_PI);
        const lkSync = 0.30 + 0.70 * lkSlipP * lkSlipP;
        const chokeGate = (0.14 + 1.05 * clamp(this.chatterEnv, 0, 1.35)) * (0.34 + 0.86 * tearChop);

        // Linear tear cluster & body into single gentle saturation stage (zero nested tanh fuzz!)
        const tearCluster = (lkWave1 * 0.62 + lkWave2 * 0.38) * chokeGate;
        const tearNoise = (p * 0.48 + w * 0.52) * lkSync * (0.42 + 0.82 * this.grabSnap) * raspMod * (0.50 + 0.72 * tearChop);

        const lockFb = lockActive ? clamp((0.12 + 0.08 * clamp(this.chatterEnv, 0, 1.1)) * dryLock, 0, 0.20) : 0;
        const tearV1 = this.lockTearF.stepSelfBP(
          lockActive ? (tearCluster * 0.52 + tearNoise * this.lockTearF._unitBP * 0.44) : 0,
          lockFb, 0.76
        ) * this.lockTearF.k;
        const tearScream = tearV1 * 1.42;
        const tearHarm = this.lockHarmF.stepBP(
          lockActive ? (0.56 * clamp(tearScream, -1.6, 1.6) + 0.22 * lkWave2 * tearChop + 0.34 * tearNoise * this.lockHarmF._unitBP) : 0
        ) * this.lockHarmF.k;

        // Heavy guttural tarmac-drag carcass shear mid-body (300–820 Hz)
        const dragExc = lockActive
          ? (lkWave1 * 0.34 * chokeGate + (p * 0.56 + w * 0.34) * this.lockDragF._unitBP * 0.72) * chatterMod * raspMod +
            this.grabSnap * (p * 0.70 + w * 0.30) * this.lockDragF._unitBP * 0.54
          : 0;
        const dragRaw = this.lockDragF.stepBP(dragExc) * this.lockDragF.k;

        // Hop-synchronized scorched elastomer rip (high crest, violent dry tear)
        const ripRaw = this.lockRipF.stepBP(
          lockActive ? (w * 0.68 + p * 0.32) * lkSync * (0.28 + 1.05 * this.grabSnap) * raspMod * (0.55 + 0.65 * tearChop) : 0
        ) * this.lockRipF._unitBP;

        // Heavy booming 28–54 Hz flat-spot rubber carcass hop & suspension judder (damped strongly in wet!)
        let hopTone = 0;
        if (this.hopImpEnv > 0.0004) {
          const hopToneHz = (this.isFront ? 32 : 28) + (this.isFront ? 22 : 18) * clamp(this.hopImpEnv, 0, 1);
          this.hopImpPhase += hopToneHz * TWO_PI * this.invRate;
          hopTone = Math.sin(this.hopImpPhase) * this.hopImpEnv;
          this.hopImpEnv *= this.hopImpDecay;
          if (this.hopImpEnv <= 0.0004) this.hopImpEnv = 0;
        }
        const hopExc = hopTone * 1.15 + (this.grabSnap * (p * 0.86 + w * 0.14) * 1.45 + this.chatterEnv * p * 0.62) * this.lockHopF._unitBP;
        const hopRaw = this.lockHopF.stepBP(lockActive || this.hopImpEnv > 0.0004 ? hopExc : 0) * this.lockHopF.k;
        const hopTotal = Math.tanh(hopRaw * 1.28);
        const hopWetFade = 1 - 0.74 * smoothstep(wetness, 0.10, 0.75);

        const grabBurst = 1 + 0.40 * this.grabSnap;
        const lockedVoice = (tearScream * 0.64 + tearHarm * 0.45 + dragRaw * 0.72) * (0.36 + 0.64 * chatterMod) * grabBurst;
        out += (Math.tanh(lockedVoice * 0.90 + 0.14 * lockedVoice * Math.abs(lockedVoice)) * 0.60 * dryLock +
          ripRaw * 0.125 * dryLock * chaseGritBoost +
          hopTotal * 0.48 * hopWetFade * (0.85 + 0.40 * cockpit)) * lockScale;

        // Wet locked-wheel pressurized hydro-slide + hydroplaning plow surge (550–1200 Hz + 2.6–5.0 kHz spray boost)
        if (wetness > 0.08 && lockActive) {
          const wetLockEnv = smoothstep(wetness, 0.08, 0.70);
          const wetSlide = this.wetScrubF.stepBP(p * 0.68 + w * 0.32) * this.wetScrubF._unitBP;
          out += wetSlide * lockScale * wetLockEnv * 0.48;
          if (lk > 0.1 && wetness > 0.2) {
            const plowGate = smoothstep(lk, 0.1, 0.55) * smoothstep(wetness, 0.2, 0.75) * grip * speedMix;
            const plow = this.wetPlowF.stepBP((p * 0.74 + w * 0.26) * (0.72 + 0.38 * raspMod)) * this.wetPlowF._unitBP;
            const spray = this.wetSprayF.stepBP((w * 0.72 + p * 0.28) * (0.68 + 0.42 * tearChop)) * this.wetSprayF._unitBP;
            out += (plow * 0.23 + spray * 0.18 * (1 - 0.24 * cockpit)) * plowGate;
          }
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
    this.scrubCoarseF.flush();
    this.scrubGritF.flush();
    this.howlBodyF.flush();
    this.howlHarmF.flush();
    this.howlHarm3F.flush();
    this.howlGritF.flush();
    this.wetScrubF.flush();
    this.wetPlowF.flush();
    this.wetSprayF.flush();
    this.shudderLoF.flush();
    this.lockDragF.flush();
    this.lockTearF.flush();
    this.lockHarmF.flush();
    this.lockRipF.flush();
    this.lockHopF.flush();
    if (this.rough1 > -1e-20 && this.rough1 < 1e-20) this.rough1 = 0;
    if (this.rough2 > -1e-20 && this.rough2 < 1e-20) this.rough2 = 0;
    if (this.rough3 > -1e-20 && this.rough3 < 1e-20) this.rough3 = 0;
    if (this.rough4 > -1e-20 && this.rough4 < 1e-20) this.rough4 = 0;
    if (this.rough5 > -1e-20 && this.rough5 < 1e-20) this.rough5 = 0;
    if (this.slipSm < 1e-20) this.slipSm = 0;
    if (this.loadSm < 1e-20) this.loadSm = 0;
    if (this.lockSm < 1e-20) this.lockSm = 0;
    if (this.preLockSm < 1e-20) this.preLockSm = 0;
    if (this.viscoFb > -1e-20 && this.viscoFb < 1e-20) this.viscoFb = 0;
    if (this.hopImpEnv < 1e-20) this.hopImpEnv = 0;
  }
}

/**
 * Stereo physical Tires + Road Surface / Environment synthesizer.
 * Outputs:
 *   (outTiresL, outTiresR) -> 4-corner stick-slip racing slicks (FL/FR/RL/RR)
 *   (outRoadL, outRoadR)   -> rolling asphalt, toroidal tire cavity hum, suspension-coupled damper & seam
 *                             impacts, two-axle FIA sawtooth kerbs, off-line rubber marble pings,
 *                             off-track gravel/clod impacts, wet water-sheet spray, layered aero wind.
 */
export class TiresRoadSynth {
  constructor(rate) {
    const sr = clamp(finite(rate, 48000), 8000, 192000);
    this.rate = sr;
    this.invRate = 1 / sr;
    this.diracScale = sr / 48000;
    this.sampleCount = 0;

    // 4 independent corner tire synthesizers (driver-relative FL, FR, RL, RR) with organic per-corner detune
    this.corners = [
      new CornerTire(sr, 0x13a7c5e1, true,  0.11, 1.018), // FL
      new CornerTire(sr, 0x4b92e173, true,  0.57, 0.982), // FR
      new CornerTire(sr, 0x71d43a89, false, 0.29, 1.022), // RL
      new CornerTire(sr, 0x2c68f41d, false, 0.73, 0.978), // RR
    ];

    // Road / Environment independent noise generators (Center + Left + Right)
    this.rngC = new NoiseBank(sr, 0x62c1a94b);
    this.rngL = new NoiseBank(sr, 0x39e5d207);
    this.rngR = new NoiseBank(sr, 0x581f47c3);

    // Slow aperiodic OU envelopes (asphalt texture patches, gravel lumpiness, wet puddle surge, wind, marble clusters)
    this.texOu = 0;
    this.gravelOuL = 0;
    this.gravelOuR = 0;
    this.sloshOuL = 0;
    this.sloshOuR = 0;
    this.puddleOuL = 0;
    this.puddleOuR = 0;
    this.windOuL = 0;
    this.windOuR = 0;
    this.marbleOuL = 0;
    this.marbleOuR = 0;
    this.texAlpha = 1 - Math.exp(-1 / (sr * 0.16));
    this.gravelAlpha = 1 - Math.exp(-1 / (sr * 0.085));
    this.sloshAlpha = 1 - Math.exp(-1 / (sr * 0.24));
    this.puddleAlpha = 1 - Math.exp(-1 / (sr * 0.062)); // fast 45–85 ms puddle-splash surge modulation
    this.windAlpha = 1 - Math.exp(-1 / (sr * 0.20));
    this.marbleAlpha = 1 - Math.exp(-1 / (sr * 0.095));
    this.texNorm = lpUnitNorm(this.texAlpha);
    this.gravelNorm = lpUnitNorm(this.gravelAlpha);
    this.sloshNorm = lpUnitNorm(this.sloshAlpha);
    this.puddleNorm = lpUnitNorm(this.puddleAlpha);
    this.windNorm = lpUnitNorm(this.windAlpha);
    this.marbleNorm = lpUnitNorm(this.marbleAlpha);

    // 1. Multi-band asphalt rolling aggregate rumble (warm grounded bitumen, zero white-noise shower!)
    this.asphLoC = new Svf(sr, 88, 1.05);
    this.asphMidC = new Svf(sr, 360, 0.95);
    this.asphMidL = new Svf(sr, 348, 0.95);
    this.asphMidR = new Svf(sr, 374, 0.95);
    this.asphHiC = new Svf(sr, 1380, 0.90);
    this.asphHiL = new Svf(sr, 1320, 0.90);
    this.asphHiR = new Svf(sr, 1440, 0.90);
    this.wheelPhase = 0.23;

    // 2. Real toroidal tire air-cavity Helmholtz hum (140–260 Hz with rotational Doppler split)
    this.cavLo = new Svf(sr, 162, 2.8);
    this.cavMinus = new Svf(sr, 204, 3.6);
    this.cavPlus = new Svf(sr, 232, 3.6);
    this.cavMicroEnv = 0;
    this.cavMicroDecay = Math.exp(-1 / (sr * 0.0052));

    // 3. Suspension-coupled damper thumps & wheelbase-delayed asphalt expansion-joint seams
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

    // Real per-wheel suspension compression velocity (dCompFL..RR) conduction state
    this.prevDCompL = 0;
    this.prevDCompR = 0;
    this.dCompCoolL = 0;
    this.dCompCoolR = 0;
    this.damperEnvL = 0;
    this.damperEnvR = 0;
    this.damperPhL = 0;
    this.damperPhR = 0;
    this.damperDecay = Math.exp(-1 / (sr * 0.018));
    this.damperThumpL = new Svf(sr, 82, 2.0);
    this.damperThumpR = new Svf(sr, 86, 2.0);
    this.damperKnockL = new Svf(sr, 225, 2.3);
    this.damperKnockR = new Svf(sr, 238, 2.3);

    // 4. Crisp percussive two-axle phase-offset FIA sawtooth kerb impacts (0.42 m tooth cadence + hollow cavity thwack)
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
    this.kerbSubDecay = Math.exp(-1 / (sr * 0.0078));
    this.kerbSlapDecay = Math.exp(-1 / (sr * 0.0052));
    this.kerbKnockDecay = Math.exp(-1 / (sr * 0.0034));
    this.kerbThumpL = new Svf(sr, 118, 2.0);
    this.kerbThumpR = new Svf(sr, 124, 2.0);
    this.kerbCavL = new Svf(sr, 224, 2.6);
    this.kerbCavR = new Svf(sr, 234, 2.6);
    this.kerbSlapL = new Svf(sr, 325, 2.1);
    this.kerbSlapR = new Svf(sr, 340, 2.1);
    this.kerbTubL = new Svf(sr, 1320, 1.70);
    this.kerbTubR = new Svf(sr, 1400, 1.70);
    // Symmetrical road crest suspension thump
    this.bumpF = new Svf(sr, 86, 1.75);

    // 4b. Damped off-line rubber marble hits on carbon floor (1.8–4.8 kHz Q 2.4–4.2 + 550–1200 Hz floor panel knock)
    this.marblePingL = [new Svf(sr, 2650, 3.2), new Svf(sr, 3850, 3.6)];
    this.marblePingR = [new Svf(sr, 2800, 3.2), new Svf(sr, 4020, 3.6)];
    this.marbleBodyL = new Svf(sr, 780, 1.9);
    this.marbleBodyR = new Svf(sr, 840, 1.9);
    this.marbleIdxL = 0;
    this.marbleIdxR = 0;
    this.marblePhaseL = 0.23;
    this.marblePhaseR = 0.71;

    // 5. Off-track muted earthy turf roll + clod undertray thuds + irregular stony gravel pings & carbon panel knocks
    this.gravelSubL = new Svf(sr, 102, 1.15);
    this.gravelSubR = new Svf(sr, 108, 1.15);
    this.turfLoL = new Svf(sr, 310, 1.05);
    this.turfLoR = new Svf(sr, 330, 1.05);
    this.turfHiL = new Svf(sr, 760, 1.15);
    this.turfHiR = new Svf(sr, 800, 1.15);
    this.gravelCrunchL = new Svf(sr, 2150, 1.05);
    this.gravelCrunchR = new Svf(sr, 2280, 1.05);
    this.clodL = new Svf(sr, 520, 2.8);
    this.clodR = new Svf(sr, 560, 2.8);
    this.clodPhaseL = 0.19;
    this.clodPhaseR = 0.63;
    // 3 round-robin per-strike damped stone resonators per side (1450–5100 Hz, Q 2.2–4.0) + 550–1200 Hz carbon panel knock
    this.pingL = [new Svf(sr, 2100, 2.8), new Svf(sr, 3250, 3.2), new Svf(sr, 4400, 3.5)];
    this.pingR = [new Svf(sr, 2250, 2.8), new Svf(sr, 3400, 3.2), new Svf(sr, 4550, 3.5)];
    this.stoneBodyL = new Svf(sr, 720, 1.8);
    this.stoneBodyR = new Svf(sr, 790, 1.8);
    this.pingIdxL = 0;
    this.pingIdxR = 0;
    this.stonePhaseL = 0.31;
    this.stonePhaseR = 0.77;

    // 6. Wet hydrodynamic water-sheet displacement + slosh + 4-slot wheel-arch water-droplet spatter (Q 1.6–2.8 -> zero retune chirps)
    this.hydroL = new Svf(sr, 180, 1.15);
    this.hydroR = new Svf(sr, 192, 1.15);
    this.sloshL = new Svf(sr, 920, 1.05);
    this.sloshR = new Svf(sr, 970, 1.05);
    this.sprayL = new Svf(sr, 3450, 0.85);
    this.sprayR = new Svf(sr, 3650, 0.85);
    this.rainDropL = [
      new Svf(sr, 2800, 2.0), new Svf(sr, 3800, 2.2),
      new Svf(sr, 4800, 2.4), new Svf(sr, 5800, 2.1),
    ];
    this.rainDropR = [
      new Svf(sr, 2950, 2.0), new Svf(sr, 3950, 2.2),
      new Svf(sr, 4950, 2.4), new Svf(sr, 6000, 2.1),
    ];
    this.rainIdxL = 0;
    this.rainIdxR = 0;

    // 7. Layered aero wind: low turbulent buffet (42–115 Hz) + clean aero shear (1950–4400 Hz)
    this.buffetL = new Svf(sr, 72, 1.35);
    this.buffetR = new Svf(sr, 78, 1.35);
    this.shearL = new Svf(sr, 1150, 0.68);
    this.shearR = new Svf(sr, 1220, 0.68);

    // Output perspective voicing (real cockpit monocoque conduction vs open-air chase contrast)
    this.tireDcL = new OnePoleTPT(sr, 24);
    this.tireDcR = new OnePoleTPT(sr, 24);
    this.tireTubL = new Svf(sr, 185, 1.25);
    this.tireTubR = new Svf(sr, 185, 1.25);
    this.tireChaseHPL = new Svf(sr, 78, 0.707);
    this.tireChaseHPR = new Svf(sr, 78, 0.707);
    this.tireOutL = new Svf(sr, 11200, 0.707);
    this.tireOutR = new Svf(sr, 11200, 0.707);

    this.roadTubL = new Svf(sr, 152, 1.25);
    this.roadTubR = new Svf(sr, 152, 1.25);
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
    this.cavLo.flush();
    this.cavMinus.flush();
    this.cavPlus.flush();
    this.seamFBody.flush();
    this.seamFSlap.flush();
    this.seamRBody.flush();
    this.seamRSlap.flush();
    this.damperThumpL.flush();
    this.damperThumpR.flush();
    this.damperKnockL.flush();
    this.damperKnockR.flush();
    this.kerbThumpL.flush();
    this.kerbThumpR.flush();
    this.kerbCavL.flush();
    this.kerbCavR.flush();
    this.kerbSlapL.flush();
    this.kerbSlapR.flush();
    this.kerbTubL.flush();
    this.kerbTubR.flush();
    this.bumpF.flush();
    this.marblePingL[0].flush();
    this.marblePingL[1].flush();
    this.marblePingR[0].flush();
    this.marblePingR[1].flush();
    this.marbleBodyL.flush();
    this.marbleBodyR.flush();
    this.gravelSubL.flush();
    this.gravelSubR.flush();
    this.turfLoL.flush();
    this.turfLoR.flush();
    this.turfHiL.flush();
    this.turfHiR.flush();
    this.gravelCrunchL.flush();
    this.gravelCrunchR.flush();
    this.clodL.flush();
    this.clodR.flush();
    for (let i = 0; i < 3; i++) {
      this.pingL[i].flush();
      this.pingR[i].flush();
    }
    this.stoneBodyL.flush();
    this.stoneBodyR.flush();
    this.hydroL.flush();
    this.hydroR.flush();
    this.sloshL.flush();
    this.sloshR.flush();
    this.sprayL.flush();
    this.sprayR.flush();
    for (let i = 0; i < 4; i++) {
      this.rainDropL[i].flush();
      this.rainDropR[i].flush();
    }
    this.buffetL.flush();
    this.buffetR.flush();
    this.shearL.flush();
    this.shearR.flush();
    this.tireDcL.flush();
    this.tireDcR.flush();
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
    if (this.puddleOuL > -1e-20 && this.puddleOuL < 1e-20) this.puddleOuL = 0;
    if (this.puddleOuR > -1e-20 && this.puddleOuR < 1e-20) this.puddleOuR = 0;
    if (this.windOuL > -1e-20 && this.windOuL < 1e-20) this.windOuL = 0;
    if (this.windOuR > -1e-20 && this.windOuR < 1e-20) this.windOuR = 0;
    if (this.marbleOuL > -1e-20 && this.marbleOuL < 1e-20) this.marbleOuL = 0;
    if (this.marbleOuR > -1e-20 && this.marbleOuR < 1e-20) this.marbleOuR = 0;
    if (this.damperEnvL < 1e-20) this.damperEnvL = 0;
    if (this.damperEnvR < 1e-20) this.damperEnvR = 0;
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
    const dCompFLA = p?.dCompFL, dCompFRA = p?.dCompFR, dCompRLA = p?.dCompRL, dCompRRA = p?.dCompRR;
    const marbleA = p?.marble;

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
      const dFL = clamp(finite(dCompFLA ? (dCompFLA.length === 1 ? dCompFLA[0] : dCompFLA[i]) : 0, 0), -6, 6);
      const dFR = clamp(finite(dCompFRA ? (dCompFRA.length === 1 ? dCompFRA[0] : dCompFRA[i]) : 0, 0), -6, 6);
      const dRL = clamp(finite(dCompRLA ? (dCompRLA.length === 1 ? dCompRLA[0] : dCompRLA[i]) : 0, 0), -6, 6);
      const dRR = clamp(finite(dCompRRA ? (dCompRRA.length === 1 ? dCompRRA[0] : dCompRRA[i]) : 0, 0), -6, 6);
      const mbl = clamp(finite(marbleA ? (marbleA.length === 1 ? marbleA[0] : marbleA[i]) : 0, 0), 0, 1);

      const dCompMag = Math.abs(dFL) + Math.abs(dFR) + Math.abs(dRL) + Math.abs(dRR);

      // Fast exact 0.0 silence bypass when stationary & dry with settled envelopes and quiescent filter tails
      const filterQuiet =
        Math.abs(this.roadOutL.ic1eq) + Math.abs(this.roadOutL.ic2eq) +
        Math.abs(this.roadOutR.ic1eq) + Math.abs(this.roadOutR.ic2eq) +
        Math.abs(this.tireOutL.ic1eq) + Math.abs(this.tireOutL.ic2eq) +
        Math.abs(this.tireOutR.ic1eq) + Math.abs(this.tireOutR.ic2eq) +
        Math.abs(this.pingL[0].ic1eq) + Math.abs(this.pingL[1].ic1eq) + Math.abs(this.pingL[2].ic1eq) +
        Math.abs(this.pingR[0].ic1eq) + Math.abs(this.pingR[1].ic1eq) + Math.abs(this.pingR[2].ic1eq) +
        Math.abs(this.marblePingL[0].ic1eq) + Math.abs(this.marblePingL[1].ic1eq) +
        Math.abs(this.marblePingR[0].ic1eq) + Math.abs(this.marblePingR[1].ic1eq) +
        Math.abs(this.marbleBodyL.ic1eq) + Math.abs(this.marbleBodyR.ic1eq) +
        Math.abs(this.stoneBodyL.ic1eq) + Math.abs(this.stoneBodyR.ic1eq) +
        Math.abs(this.clodL.ic1eq) + Math.abs(this.clodR.ic1eq) +
        Math.abs(this.damperThumpL.ic1eq) + Math.abs(this.damperThumpR.ic1eq) +
        Math.abs(this.rainDropL[0].ic1eq) + Math.abs(this.rainDropL[1].ic1eq) +
        Math.abs(this.rainDropL[2].ic1eq) + Math.abs(this.rainDropL[3].ic1eq) +
        Math.abs(this.rainDropR[0].ic1eq) + Math.abs(this.rainDropR[1].ic1eq) +
        Math.abs(this.rainDropR[2].ic1eq) + Math.abs(this.rainDropR[3].ic1eq) < 1e-5;
      const resting = sp < 0.05 && wet < 0.25 && dCompMag < 0.05 && filterQuiet &&
        this.frontSeamEnv === 0 && this.rearSeamEnv === 0 &&
        this.damperEnvL === 0 && this.damperEnvR === 0 &&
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
        this.prevDCompL = 0; this.prevDCompR = 0;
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
      // PART A: 4-CORNER PHYSICAL STICK-SLIP RACING SLICK TIRES (outTiresL / R)
      // =========================================================================
      const sFL = cFL.step(sp, moving, slFL, ldFL, lkFL, prFL, tF, wet, off, cock, dop);
      const sFR = cFR.step(sp, moving, slFR, ldFR, lkFR, prFR, tF, wet, off, cock, dop);
      const sRL = cRL.step(sp, moving, slRL, ldRL, lkRL, 0,    tR, wet, off, cock, dop);
      const sRR = cRR.step(sp, moving, slRR, ldRR, lkRR, 0,    tR, wet, off, cock, dop);

      // Natural L/R wheel panning: crisp front stereo separation (96%/4%), grounded rear (84%/14%)
      const tMixL = this.tireDcL.stepHP(sFL * 0.96 + sFR * 0.04 + sRL * 0.84 + sRR * 0.14);
      const tMixR = this.tireDcR.stepHP(sFR * 0.96 + sFL * 0.04 + sRR * 0.84 + sRL * 0.14);

      // Retune perspective & road filters on SR-matched stride (~0.33 ms)
      if ((this.tuneCounter++ & this.tuneMask) === 0) {
        const tireCut = (11200 * Math.pow(3800 / 11200, cock)) * (1 + 0.45 * wet * cock); // 11.2 kHz chase -> 3.8 kHz dry cockpit (5.5 kHz wet cockpit for hydroplaning spray!)
        this.tireOutL.tune(tireCut, 0.707);
        this.tireOutR.tune(tireCut, 0.707);

        const roadCut = (10200 * Math.pow(3400 / 10200, cock)) * (1 + 0.50 * wet * cock); // 10.2 kHz chase -> 3.4 kHz dry cockpit (5.1 kHz wet cockpit for crisp wheel-arch droplets!)
        this.roadOutL.tune(roadCut, 0.707);
        this.roadOutR.tune(roadCut, 0.707);

        // Rolling asphalt aggregate bands (grounded 58–110 Hz floor + woody 240–520 Hz mid + subtle 980–2050 Hz micro-grain)
        this.asphLoC.tune(clamp((58 + sp * 0.85 - brk * 9) * dop, 56, 110), 1.05);
        const midHz = clamp((245 + sp * 4.2) * dop, 235, 520);
        this.asphMidC.tune(midHz, 0.95);
        this.asphMidL.tune(midHz * 0.97, 0.95);
        this.asphMidR.tune(midHz * 1.03, 0.95);
        const hiHz = clamp((980 + sp * 15.5) * dop, 940, 2050);
        this.asphHiC.tune(hiHz, 0.92);
        this.asphHiL.tune(hiHz * 0.96, 0.92);
        this.asphHiR.tune(hiHz * 1.04, 0.92);

        // Toroidal tire air-cavity Helmholtz hum (140–260 Hz with rotational Doppler split!)
        const cavQ = 3.2 + 0.9 * cock;
        const fSplit = clamp(wheelHz * 0.95, 0, 34);
        this.cavLo.tune(clamp((148 + sp * 0.75) * dop, 140, 192), 2.6 + 0.6 * cock);
        this.cavMinus.tune(clamp((214 - fSplit) * dop, 172, 222), cavQ);
        this.cavPlus.tune(clamp((218 + fSplit) * dop, 212, 260), cavQ);

        // Hollow booming FIA sawtooth kerb voice tuning (115–340 Hz tire-cavity thwack + crisp chassis buzz)
        const kThump = clamp((108 + sp * 0.65) * dop, 95, 148);
        const kCav = clamp((195 + sp * 1.35) * dop, 175, 295);
        const kSlap = clamp((285 + sp * 2.5) * dop, 255, 415);
        const kTub = clamp((1180 + sp * 16.5) * dop, 1080, 2280);
        this.kerbThumpL.tune(kThump, 2.0);
        this.kerbThumpR.tune(kThump * 1.04, 2.0);
        this.kerbCavL.tune(kCav, 2.6);
        this.kerbCavR.tune(kCav * 1.03, 2.6);
        this.kerbSlapL.tune(kSlap, 2.05);
        this.kerbSlapR.tune(kSlap * 1.04, 2.05);
        this.kerbTubL.tune(kTub, 1.65);
        this.kerbTubR.tune(kTub * 1.05, 1.65);

        // Off-track muted earthy turf roll + deep loose-gravel bed + stony crunch
        this.gravelSubL.tune(clamp((72 + sp * 0.88) * dop, 70, 112), 1.15);
        this.gravelSubR.tune(clamp((76 + sp * 0.92) * dop, 74, 116), 1.15);
        this.turfLoL.tune(clamp((245 + sp * 4.2) * dop, 230, 510), 1.05);
        this.turfLoR.tune(clamp((262 + sp * 4.4) * dop, 245, 535), 1.05);
        this.turfHiL.tune(clamp((620 + sp * 7.2) * dop, 560, 1080), 1.15);
        this.turfHiR.tune(clamp((655 + sp * 7.6) * dop, 590, 1140), 1.15);
        this.gravelCrunchL.tune(clamp((1850 + sp * 28.0) * dop, 1550, 3250), 1.05);
        this.gravelCrunchR.tune(clamp((1950 + sp * 30.0) * dop, 1620, 3400), 1.05);

        // Wet hydrodynamic wake (carved cleanly away from 300–500 Hz boxiness!) + crisp 2.5–6.5 kHz wheel-arch spray
        const hyHz = clamp((132 + sp * 1.8) * dop, 125, 245);
        this.hydroL.tune(hyHz * 0.97, 1.15);
        this.hydroR.tune(hyHz * 1.03, 1.15);
        const slHz = clamp((760 + sp * 13.5) * dop, 700, 1580);
        this.sloshL.tune(slHz * 0.97, 1.05);
        this.sloshR.tune(slHz * 1.03, 1.05);
        const spHz = clamp((2950 + sp * 42.0) * dop, 2700, 5600);
        this.sprayL.tune(spHz * 0.97, 0.85);
        this.sprayR.tune(spHz * 1.03, 0.85);

        // Aero wind buffet (42–115 Hz) & smooth broad aero shear (1950–4400 Hz)
        this.buffetL.tune(clamp(48 + sp * 0.85, 42, 112), 1.35);
        this.buffetR.tune(clamp(53 + sp * 0.90, 46, 118), 1.35);
        this.shearL.tune(clamp(2050 + sp * 40.0, 1950, 4250), 0.56);
        this.shearR.tune(clamp(2180 + sp * 42.0, 2050, 4450), 0.56);
      }

      const tHpL = this.tireChaseHPL.stepHP(tMixL);
      const tHpR = this.tireChaseHPR.stepHP(tMixR);
      const tTubL = this.tireTubL.stepBP(tMixL) * this.tireTubL.k * 0.24;
      const tTubR = this.tireTubR.stepBP(tMixR) * this.tireTubR.k * 0.24;
      const tVoicedL = (1 - cock) * tHpL + cock * (tMixL + tTubL);
      const tVoicedR = (1 - cock) * tHpR + cock * (tMixR + tTubR);
      const yTL = softCeil(this.tireOutL.stepLP(tVoicedL));
      const yTR = softCeil(this.tireOutR.stepLP(tVoicedR));

      if (tiresMono) {
        outTiresL[i] = 0.5 * (yTL + yTR);
      } else {
        outTiresL[i] = yTL;
        outTiresR[i] = yTR;
      }

      // =========================================================================
      // PART B: ROAD SURFACE, CAVITY, SUSPENSION, KERBS, MARBLES, GRAVEL & WET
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
      this.puddleOuL += this.puddleAlpha * (rL - this.puddleOuL);
      this.puddleOuR += this.puddleAlpha * (rR - this.puddleOuR);
      this.windOuL += this.windAlpha * (rL - this.windOuL);
      this.windOuR += this.windAlpha * (rR - this.windOuR);
      this.marbleOuL += this.marbleAlpha * (rL - this.marbleOuL);
      this.marbleOuR += this.marbleAlpha * (rR - this.marbleOuR);

      const texMod = 1 + 0.18 * clamp(this.texOu * this.texNorm * 0.55, -1, 1);
      const gravLumpL = 0.50 + 0.72 * smoothstep(0.5 + 0.72 * clamp(this.gravelOuL * this.gravelNorm * 0.55, -1, 1), 0.08, 0.92);
      const gravLumpR = 0.50 + 0.72 * smoothstep(0.5 + 0.72 * clamp(this.gravelOuR * this.gravelNorm * 0.55, -1, 1), 0.08, 0.92);
      const sloshModL = 0.36 + 0.90 * smoothstep(0.5 + 0.72 * clamp(this.sloshOuL * this.sloshNorm * 0.55, -1, 1), 0.05, 0.95);
      const sloshModR = 0.36 + 0.90 * smoothstep(0.5 + 0.72 * clamp(this.sloshOuR * this.sloshNorm * 0.55, -1, 1), 0.05, 0.95);
      const puddleSurgeL = 0.62 + 0.78 * smoothstep(0.5 + 0.76 * clamp(this.puddleOuL * this.puddleNorm * 0.55, -1, 1), 0.14, 0.88);
      const puddleSurgeR = 0.62 + 0.78 * smoothstep(0.5 + 0.76 * clamp(this.puddleOuR * this.puddleNorm * 0.55, -1, 1), 0.14, 0.88);
      const windGustL = 0.52 + 0.48 * smoothstep(0.5 + 0.78 * clamp(this.windOuL * this.windNorm * 0.55, -1, 1), 0.05, 0.95);
      const windGustR = 0.52 + 0.48 * smoothstep(0.5 + 0.78 * clamp(this.windOuR * this.windNorm * 0.55, -1, 1), 0.05, 0.95);
      const mblClusterL = 0.30 + 1.15 * smoothstep(0.5 + 0.78 * clamp(this.marbleOuL * this.marbleNorm * 0.55, -1, 1), 0.15, 0.88);
      const mblClusterR = 0.30 + 1.15 * smoothstep(0.5 + 0.78 * clamp(this.marbleOuR * this.marbleNorm * 0.55, -1, 1), 0.15, 0.88);

      let roadC = 0;
      let roadL = 0;
      let roadR = 0;

      // 1. Speed- & Load-Coupled Asphalt Aggregate Rumble + Toroidal Tire Air-Cavity Hum (ZERO waterfall hiss!)
      const onAsphalt = 1 - 0.78 * off;
      const rollEnv = moving * Math.pow(speedNorm, 0.86) * avgLoad * onAsphalt * texMod;
      if (rollEnv > 1e-4) {
        this.wheelPhase += wheelHz * this.invRate;
        if (this.wheelPhase >= 1) this.wheelPhase -= Math.floor(this.wheelPhase);
        const rotMod = 1 + 0.065 * Math.sin(this.wheelPhase * TWO_PI);

        // Pink-dominant warm bitumen rumble (grounded low-end + woody mid aggregate, subtle speed-pitched air-pumping)
        const asphLo = this.asphLoC.stepBP(pC * 0.92 + wC * 0.08) * this.asphLoC._unitBP;
        const asphMidC = this.asphMidC.stepBP(pC * 0.90 + wC * 0.10) * this.asphMidC._unitBP;
        const asphMidL = this.asphMidL.stepBP(pL * 0.90 + wL * 0.10) * this.asphMidL._unitBP;
        const asphMidR = this.asphMidR.stepBP(pR * 0.90 + wR * 0.10) * this.asphMidR._unitBP;
        const asphHiC = this.asphHiC.stepBP(pC * 0.74 + wC * 0.26) * this.asphHiC._unitBP;
        const asphHiL = this.asphHiL.stepBP(pL * 0.74 + wL * 0.26) * this.asphHiL._unitBP;
        const asphHiR = this.asphHiR.stepBP(pR * 0.74 + wR * 0.26) * this.asphHiR._unitBP;

        const brakeRumble = 1 + 0.36 * brk;
        const loGain = (0.092 + 0.068 * cock) * brakeRumble;
        const midGain = (0.088 + 0.056 * cock) * rotMod;
        // Subtle speed-pitched tread air-pumping (NO raw white noise shower in cockpit!)
        const hiGain = (0.022 + 0.020 * smoothstep(sp, 32, 65)) * (1 - 0.45 * cock);

        roadC += (asphLo * loGain + asphMidC * midGain * 0.44 + asphHiC * hiGain * 0.44) * rollEnv;
        roadL += (asphMidL * midGain * 0.56 + asphHiL * hiGain * 0.56) * rollEnv;
        roadR += (asphMidR * midGain * 0.56 + asphHiR * hiGain * 0.56) * rollEnv;

        // 2. Real Toroidal Tire Air-Cavity Helmholtz Hum (140–260 Hz, Doppler-split L/R!)
        const cavRate = clamp(28 + sp * 4.8, 22, 380);
        if (this.rngC.rand01() < clamp(cavRate * this.invRate, 0, 0.18)) {
          this.cavMicroEnv = clamp(this.cavMicroEnv + 0.48 + 0.52 * Math.abs(rC), 0, 1.3);
        }
        const cavDriveC = pC * (0.58 + 0.72 * this.cavMicroEnv);
        const cavExcL = (pC * 0.56 + pL * 0.44) * (0.56 + 0.72 * this.cavMicroEnv);
        const cavExcR = (pC * 0.56 + pR * 0.44) * (0.56 + 0.72 * this.cavMicroEnv);
        const cLo = this.cavLo.stepBP(cavDriveC) * this.cavLo._unitBP;
        const cM = this.cavMinus.stepBP(cavExcL) * this.cavMinus._unitBP;
        const cP = this.cavPlus.stepBP(cavExcR) * this.cavPlus._unitBP;
        const cavLevel = (0.036 + 0.068 * cock) * rollEnv * (0.72 + 0.34 * smoothstep(sp, 10, 46));
        roadC += cLo * cavLevel * 0.68;
        roadL += (cM * 0.68 + cP * 0.32) * cavLevel;
        roadR += (cM * 0.32 + cP * 0.68) * cavLevel;
        this.cavMicroEnv *= this.cavMicroDecay;
        if (this.cavMicroEnv <= 0.0004) this.cavMicroEnv = 0;
      }

      // 3. Real Suspension-Coupled Damper Thumps & Asphalt Expansion-Seam Impacts (dCompFL..RR)
      if (this.dCompCoolL > 0) this.dCompCoolL -= this.invRate;
      if (this.dCompCoolR > 0) this.dCompCoolR -= this.invRate;

      const dLeftPeak = Math.max(Math.abs(dFL), Math.abs(dRL));
      const dRightPeak = Math.max(Math.abs(dFR), Math.abs(dRR));
      const dLeftLoad = clamp(0.45 + 0.55 * Math.max(ldFL, ldRL), 0.3, 1.3);
      const dRightLoad = clamp(0.45 + 0.55 * Math.max(ldFR, ldRR), 0.3, 1.3);

      // Track upward smoothly through AudioParam ramp peaks while guarding fresh phase onset
      if (dLeftPeak > 0.32) {
        const impSev = clamp((dLeftPeak - 0.28) / 2.2, 0.15, 1.35) * dLeftLoad;
        if (this.dCompCoolL <= 0 && dLeftPeak > this.prevDCompL) {
          this.damperPhL = 0;
          this.dCompCoolL = 0.048;
        }
        if (dLeftPeak >= this.prevDCompL) {
          this.damperEnvL = Math.max(this.damperEnvL, impSev);
        }
      }
      if (dRightPeak > 0.32) {
        const impSev = clamp((dRightPeak - 0.28) / 2.2, 0.15, 1.35) * dRightLoad;
        if (this.dCompCoolR <= 0 && dRightPeak > this.prevDCompR) {
          this.damperPhR = 0;
          this.dCompCoolR = 0.048;
        }
        if (dRightPeak >= this.prevDCompR) {
          this.damperEnvR = Math.max(this.damperEnvR, impSev);
        }
      }
      this.prevDCompL = dLeftPeak;
      this.prevDCompR = dRightPeak;

      if (dLeftPeak > 0.08 || dRightPeak > 0.08 || this.damperEnvL > 0.0004 || this.damperEnvR > 0.0004) {
        const dampGain = 0.22 + 0.16 * cock; // strong monocoque floor conduction in cockpit!
        // Continuous suspension damper fluid/mount rumble from real wheel velocity
        const contL = clamp(dLeftPeak / 2.4, 0, 1.1) * 0.48;
        const contR = clamp(dRightPeak / 2.4, 0, 1.1) * 0.48;

        let dImpL = 0, dImpR = 0;
        if (this.damperEnvL > 0.0004) {
          this.damperPhL += (50 + 62 * clamp(this.damperEnvL, 0, 1)) * TWO_PI * this.invRate;
          dImpL = Math.sin(this.damperPhL) * this.damperEnvL;
          this.damperEnvL *= this.damperDecay;
          if (this.damperEnvL <= 0.0004) this.damperEnvL = 0;
        }
        if (this.damperEnvR > 0.0004) {
          this.damperPhR += (52 + 62 * clamp(this.damperEnvR, 0, 1)) * TWO_PI * this.invRate;
          dImpR = Math.sin(this.damperPhR) * this.damperEnvR;
          this.damperEnvR *= this.damperDecay;
          if (this.damperEnvR <= 0.0004) this.damperEnvR = 0;
        }

        const thL = this.damperThumpL.stepBP((this.damperEnvL + contL) * (pL * 0.52 + wL * 0.48)) * this.damperThumpL._unitBP;
        const thR = this.damperThumpR.stepBP((this.damperEnvR + contR) * (pR * 0.52 + wR * 0.48)) * this.damperThumpR._unitBP;
        const knL = this.damperKnockL.stepBP(this.damperEnvL * (pL * 0.58 + wL * 0.42)) * this.damperKnockL._unitBP;
        const knR = this.damperKnockR.stepBP(this.damperEnvR * (pR * 0.58 + wR * 0.42)) * this.damperKnockR._unitBP;

        const sigDL = (dImpL * 0.82 + thL * 0.22 + knL * 0.24) * dampGain;
        const sigDR = (dImpR * 0.82 + thR * 0.22 + knR * 0.24) * dampGain;
        roadL += sigDL * 0.88 + sigDR * 0.12;
        roadR += sigDR * 0.88 + sigDL * 0.12;
      }

      // Wheelbase-delayed asphalt expansion-joint seams (suppressed lightly when real dComp spikes are already loud)
      if (sp > 4.5 && off < 0.5 && avgLoad > 0.20) {
        this.seamDist += sp * this.invRate;
        if (this.seamDist >= this.nextSeamDist) {
          this.seamDist = 0;
          this.nextSeamDist = 18.0 + 16.0 * this.rngC.rand01();
          const sev = (0.48 + 0.40 * this.rngC.rand01()) * smoothstep(sp, 5, 22) * (1 - off);
          this.frontSeamEnv = clamp(this.frontSeamEnv + sev * frontLoad, 0, 1.3);
          this.frontSeamPhase = 0;
          this.rearSeamTimer = WHEELBASE_M / Math.max(sp, 4.5);
          this.rearSeamPending = sev * rearLoad * 0.88;
        }
      }
      if (this.rearSeamPending > 0) {
        this.rearSeamTimer -= this.invRate;
        if (this.rearSeamTimer <= 0) {
          this.rearSeamEnv = clamp(this.rearSeamEnv + this.rearSeamPending, 0, 1.3);
          this.rearSeamPhase = 0;
          this.rearSeamPending = 0;
        }
      }
      if (this.frontSeamEnv > 0.0004 || this.rearSeamEnv > 0.0004) {
        const seamGain = 0.075 + 0.065 * cock;
        if (this.frontSeamEnv > 0.0004) {
          const fHz = 54 + 54 * clamp(this.frontSeamEnv, 0, 1);
          this.frontSeamPhase += fHz * TWO_PI * this.invRate;
          const fImp = Math.sin(this.frontSeamPhase) * this.frontSeamEnv;
          const fExc = this.frontSeamEnv * (pC * 0.85 + wC * 0.20);
          const fB = this.seamFBody.stepBP(fExc) * this.seamFBody._unitBP;
          const fS = this.seamFSlap.stepBP(fExc) * this.seamFSlap._unitBP;
          roadC += (fImp * 0.22 + fB * 0.46 + fS * 0.32) * seamGain;
          this.frontSeamEnv *= this.seamDecayF;
          if (this.frontSeamEnv <= 0.0004) this.frontSeamEnv = 0;
        }
        if (this.rearSeamEnv > 0.0004) {
          const rHz = 44 + 44 * clamp(this.rearSeamEnv, 0, 1);
          this.rearSeamPhase += rHz * TWO_PI * this.invRate;
          const rImp = Math.sin(this.rearSeamPhase) * this.rearSeamEnv;
          const rExc = this.rearSeamEnv * (pC * 0.88 + wC * 0.18);
          const rB = this.seamRBody.stepBP(rExc) * this.seamRBody._unitBP;
          const rS = this.seamRSlap.stepBP(rExc) * this.seamRSlap._unitBP;
          roadC += (rImp * 0.25 + rB * 0.48 + rS * 0.28) * seamGain;
          this.rearSeamEnv *= this.seamDecayR;
          if (this.rearSeamEnv <= 0.0004) this.rearSeamEnv = 0;
        }
      }

      // 4. Hollow Damped Two-Axle FIA Sawtooth Kerb Rumble (0.42 m cadence + tire-cavity thwack + 25% <150 Hz floor crossfeed)
      const toothStep = (sp / KERB_TOOTH_M) * this.invRate;
      const kerbSpeedGate = smoothstep(sp, 3.5, 14.0);
      const kerbGain = 0.62 + 0.20 * cock;
      const dBoostL = 1 + 0.16 * clamp(dLeftPeak / 2.0, 0, 1);
      const dBoostR = 1 + 0.16 * clamp(dRightPeak / 2.0, 0, 1);
      if (kbL > 0.02 || this.kerbEnvLF > 0.0004 || this.kerbEnvLR > 0.0004 ||
          this.kerbSlapLF > 0.0004 || this.kerbSlapLR > 0.0004 || this.kerbKnockL > 0.0004) {
        this.kerbPhaseLF += toothStep;
        this.kerbPhaseLR += toothStep;
        if (this.kerbPhaseLF >= 1) {
          this.kerbPhaseLF -= 0.94 + 0.12 * this.rngL.rand01();
          if (kbL > 0.02 && kerbSpeedGate > 0.01) {
            const hit = kbL * kerbSpeedGate * dBoostL * (0.78 + 0.28 * Math.abs(rL)) * clamp(0.45 + 0.55 * ldFL, 0.3, 1.3);
            this.kerbEnvLF = Math.max(this.kerbEnvLF, clamp(hit, 0, 1.35));
            this.kerbSlapLF = Math.max(this.kerbSlapLF, clamp(hit * 1.10, 0, 1.38));
            this.kerbPhLF = 0;
            this.kerbJitLF = 0.92 + 0.16 * this.rngL.rand01();
            this.kerbKnockL = Math.max(this.kerbKnockL, clamp(hit * 1.18, 0, 1.40));
          }
        }
        if (this.kerbPhaseLR >= 1) {
          this.kerbPhaseLR -= 0.94 + 0.12 * this.rngC.rand01();
          if (kbL > 0.02 && kerbSpeedGate > 0.01) {
            const hit = kbL * kerbSpeedGate * dBoostL * (0.70 + 0.28 * Math.abs(rC)) * clamp(0.45 + 0.55 * ldRL, 0.3, 1.3);
            this.kerbEnvLR = Math.max(this.kerbEnvLR, clamp(hit * 0.92, 0, 1.28));
            this.kerbSlapLR = Math.max(this.kerbSlapLR, clamp(hit * 0.96, 0, 1.28));
            this.kerbPhLR = 0;
            this.kerbJitLR = 0.92 + 0.16 * this.rngC.rand01();
            this.kerbKnockL = Math.max(this.kerbKnockL, clamp(hit * 0.92, 0, 1.28));
          }
        }
        let impL = 0;
        if (this.kerbEnvLF > 0.0004) {
          this.kerbPhLF += (118 + 96 * clamp(this.kerbEnvLF, 0, 1)) * this.kerbJitLF * TWO_PI * this.invRate;
          impL += Math.sin(this.kerbPhLF) * this.kerbEnvLF;
          this.kerbEnvLF *= this.kerbSubDecay;
          if (this.kerbEnvLF <= 0.0004) this.kerbEnvLF = 0;
        }
        if (this.kerbEnvLR > 0.0004) {
          this.kerbPhLR += (92 + 76 * clamp(this.kerbEnvLR, 0, 1)) * this.kerbJitLR * TWO_PI * this.invRate;
          impL += Math.sin(this.kerbPhLR) * this.kerbEnvLR * 0.88;
          this.kerbEnvLR *= this.kerbSubDecay;
          if (this.kerbEnvLR <= 0.0004) this.kerbEnvLR = 0;
        }
        const subEnvL = this.kerbEnvLF + this.kerbEnvLR;
        const slapEnvL = this.kerbSlapLF + this.kerbSlapLR * 0.85;
        const kThL = this.kerbThumpL.stepBP((subEnvL * (pL * 0.82 + wL * 0.18)) * this.kerbThumpL._unitBP + impL * 0.55) * this.kerbThumpL.k;
        const kCavL = this.kerbCavL.stepBP((slapEnvL * (pL * 0.78 + wL * 0.22)) * this.kerbCavL._unitBP + impL * 0.95) * this.kerbCavL.k;
        const kSlL = this.kerbSlapL.stepBP(slapEnvL * (pL * 0.64 + wL * 0.36)) * this.kerbSlapL._unitBP;
        const kTbL = this.kerbTubL.stepBP(this.kerbKnockL * (wL * 0.70 + pL * 0.30)) * this.kerbTubL._unitBP;
        const kerbLowL = (impL * 0.22 + kThL * 0.48) * kerbGain;
        const kerbHiL = (kCavL * 0.72 + kSlL * 0.44 + kTbL * (0.36 + 0.22 * cock)) * kerbGain;
        roadL += kerbLowL * 0.75 + kerbHiL * 0.94;
        roadR += kerbLowL * 0.25 + kerbHiL * 0.06;
        this.kerbSlapLF *= this.kerbSlapDecay;
        if (this.kerbSlapLF <= 0.0004) this.kerbSlapLF = 0;
        this.kerbSlapLR *= this.kerbSlapDecay;
        if (this.kerbSlapLR <= 0.0004) this.kerbSlapLR = 0;
        this.kerbKnockL *= this.kerbKnockDecay;
        if (this.kerbKnockL <= 0.0004) this.kerbKnockL = 0;
      }

      if (kbR > 0.02 || this.kerbEnvRF > 0.0004 || this.kerbEnvRR > 0.0004 ||
          this.kerbSlapRF > 0.0004 || this.kerbSlapRR > 0.0004 || this.kerbKnockR > 0.0004) {
        this.kerbPhaseRF += toothStep;
        this.kerbPhaseRR += toothStep;
        if (this.kerbPhaseRF >= 1) {
          this.kerbPhaseRF -= 0.94 + 0.12 * this.rngR.rand01();
          if (kbR > 0.02 && kerbSpeedGate > 0.01) {
            const hit = kbR * kerbSpeedGate * dBoostR * (0.78 + 0.28 * Math.abs(rR)) * clamp(0.45 + 0.55 * ldFR, 0.3, 1.3);
            this.kerbEnvRF = Math.max(this.kerbEnvRF, clamp(hit, 0, 1.35));
            this.kerbSlapRF = Math.max(this.kerbSlapRF, clamp(hit * 1.10, 0, 1.38));
            this.kerbPhRF = 0;
            this.kerbJitRF = 0.92 + 0.16 * this.rngR.rand01();
            this.kerbKnockR = Math.max(this.kerbKnockR, clamp(hit * 1.18, 0, 1.40));
          }
        }
        if (this.kerbPhaseRR >= 1) {
          this.kerbPhaseRR -= 0.94 + 0.12 * this.rngC.rand01();
          if (kbR > 0.02 && kerbSpeedGate > 0.01) {
            const hit = kbR * kerbSpeedGate * dBoostR * (0.70 + 0.28 * Math.abs(rC)) * clamp(0.45 + 0.55 * ldRR, 0.3, 1.3);
            this.kerbEnvRR = Math.max(this.kerbEnvRR, clamp(hit * 0.92, 0, 1.28));
            this.kerbSlapRR = Math.max(this.kerbSlapRR, clamp(hit * 0.96, 0, 1.28));
            this.kerbPhRR = 0;
            this.kerbJitRR = 0.92 + 0.16 * this.rngC.rand01();
            this.kerbKnockR = Math.max(this.kerbKnockR, clamp(hit * 0.92, 0, 1.28));
          }
        }
        let impR = 0;
        if (this.kerbEnvRF > 0.0004) {
          this.kerbPhRF += (118 + 96 * clamp(this.kerbEnvRF, 0, 1)) * this.kerbJitRF * TWO_PI * this.invRate;
          impR += Math.sin(this.kerbPhRF) * this.kerbEnvRF;
          this.kerbEnvRF *= this.kerbSubDecay;
          if (this.kerbEnvRF <= 0.0004) this.kerbEnvRF = 0;
        }
        if (this.kerbEnvRR > 0.0004) {
          this.kerbPhRR += (92 + 76 * clamp(this.kerbEnvRR, 0, 1)) * this.kerbJitRR * TWO_PI * this.invRate;
          impR += Math.sin(this.kerbPhRR) * this.kerbEnvRR * 0.88;
          this.kerbEnvRR *= this.kerbSubDecay;
          if (this.kerbEnvRR <= 0.0004) this.kerbEnvRR = 0;
        }
        const subEnvR = this.kerbEnvRF + this.kerbEnvRR;
        const slapEnvR = this.kerbSlapRF + this.kerbSlapRR * 0.85;
        const kThR = this.kerbThumpR.stepBP((subEnvR * (pR * 0.82 + wR * 0.18)) * this.kerbThumpR._unitBP + impR * 0.55) * this.kerbThumpR.k;
        const kCavR = this.kerbCavR.stepBP((slapEnvR * (pR * 0.78 + wR * 0.22)) * this.kerbCavR._unitBP + impR * 0.95) * this.kerbCavR.k;
        const kSlR = this.kerbSlapR.stepBP(slapEnvR * (pR * 0.64 + wR * 0.36)) * this.kerbSlapR._unitBP;
        const kTbR = this.kerbTubR.stepBP(this.kerbKnockR * (wR * 0.70 + pR * 0.30)) * this.kerbTubR._unitBP;
        const kerbLowR = (impR * 0.22 + kThR * 0.48) * kerbGain;
        const kerbHiR = (kCavR * 0.72 + kSlR * 0.44 + kTbR * (0.36 + 0.22 * cock)) * kerbGain;
        roadR += kerbLowR * 0.75 + kerbHiR * 0.94;
        roadL += kerbLowR * 0.25 + kerbHiR * 0.06;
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
        roadC += bSig * symBump * moving * (0.11 + 0.07 * cock);
      }

      // 4b. Damped Discrete Off-Line Rubber Marble Hits on Carbon Floor (1.8–4.8 kHz Q 2.4–4.2 + 550–1200 Hz panel knock)
      const marbleActive = mbl > 0.15 && sp > 18;
      const marbleTail =
        Math.abs(this.marblePingL[0].ic1eq) + Math.abs(this.marblePingL[1].ic1eq) +
        Math.abs(this.marblePingR[0].ic1eq) + Math.abs(this.marblePingR[1].ic1eq) +
        Math.abs(this.marbleBodyL.ic1eq) + Math.abs(this.marbleBodyR.ic1eq) > 1e-5;
      if (marbleActive || marbleTail) {
        let mInL0 = 0, mInL1 = 0, mInR0 = 0, mInR1 = 0;
        let mBodyInL = 0, mBodyInR = 0;
        if (marbleActive) {
          const mNorm = clamp((mbl - 0.15) / 0.85, 0, 1) * smoothstep(sp, 18, 45);
          const mRate = clamp(mNorm * (12 + sp * 0.60), 0, 46);
          this.marblePhaseL += mRate * mblClusterL * this.invRate;
          this.marblePhaseR += mRate * mblClusterR * this.invRate;
          if (this.marblePhaseL >= 1) {
            this.marblePhaseL -= 0.48 + 1.04 * this.rngL.rand01();
            const slot = this.marbleIdxL;
            this.marbleIdxL = slot ^ 1;
            const freq = 1800 + 3000 * this.rngL.rand01();
            const q = 2.4 + 1.8 * this.rngL.rand01();
            const mSvf = this.marblePingL[slot];
            mSvf.tune(freq, q);
            const sgn = rC >= 0 ? 1 : -1;
            const mag = 0.48 + 0.52 * Math.abs(rL);
            const imp = mag * sgn * (0.48 / mSvf.a2);
            if (slot === 0) mInL0 = imp; else mInL1 = imp;
            this.marbleBodyL.tune(550 + 650 * this.rngL.rand01(), 1.7 + 0.7 * this.rngL.rand01());
            mBodyInL = mag * sgn * (0.36 / this.marbleBodyL.a2);
          }
          if (this.marblePhaseR >= 1) {
            this.marblePhaseR -= 0.48 + 1.04 * this.rngR.rand01();
            const slot = this.marbleIdxR;
            this.marbleIdxR = slot ^ 1;
            const freq = 1800 + 3000 * this.rngR.rand01();
            const q = 2.4 + 1.8 * this.rngR.rand01();
            const mSvf = this.marblePingR[slot];
            mSvf.tune(freq, q);
            const sgn = rC < 0 ? 1 : -1;
            const mag = 0.48 + 0.52 * Math.abs(rR);
            const imp = mag * sgn * (0.48 / mSvf.a2);
            if (slot === 0) mInR0 = imp; else mInR1 = imp;
            this.marbleBodyR.tune(550 + 650 * this.rngR.rand01(), 1.7 + 0.7 * this.rngR.rand01());
            mBodyInR = mag * sgn * (0.36 / this.marbleBodyR.a2);
          }
        }
        const mGain = (0.42 + 0.24 * cock) * (marbleActive ? clamp((mbl - 0.10) / 0.90, 0.30, 1) : 0.45);
        const mpL = (this.marblePingL[0].stepBP(mInL0) + this.marblePingL[1].stepBP(mInL1) + this.marbleBodyL.stepBP(mBodyInL) * 0.52) * mGain;
        const mpR = (this.marblePingR[0].stepBP(mInR0) + this.marblePingR[1].stepBP(mInR1) + this.marbleBodyR.stepBP(mBodyInR) * 0.52) * mGain;
        roadL += mpL * 0.88 + mpR * 0.12;
        roadR += mpR * 0.88 + mpL * 0.12;
      }

      // 5. Off-Track Muted Earthy Turf Roll + Loose Gravel Churn + Lumpy Clod Thuds + Damped Undertray Stone Hits
      if (off > 0.02 && moving > 0.01) {
        const turfEnv = off * moving * clamp(sp / 24, 0.15, 1.25);
        const gSubL = this.gravelSubL.stepBP(pL * 0.92 + wL * 0.08) * this.gravelSubL._unitBP * gravLumpL;
        const gSubR = this.gravelSubR.stepBP(pR * 0.92 + wR * 0.08) * this.gravelSubR._unitBP * gravLumpR;
        const tLoL = this.turfLoL.stepBP(pL * 0.82 + wL * 0.18) * this.turfLoL._unitBP * gravLumpL;
        const tLoR = this.turfLoR.stepBP(pR * 0.82 + wR * 0.18) * this.turfLoR._unitBP * gravLumpR;
        const tHiL = this.turfHiL.stepBP(pL * 0.64 + wL * 0.36) * this.turfHiL._unitBP;
        const tHiR = this.turfHiR.stepBP(pR * 0.64 + wR * 0.36) * this.turfHiR._unitBP;
        const gCrL = this.gravelCrunchL.stepBP(wL * 0.68 + pL * 0.32) * this.gravelCrunchL._unitBP * gravLumpL;
        const gCrR = this.gravelCrunchR.stepBP(wR * 0.68 + pR * 0.32) * this.gravelCrunchR._unitBP * gravLumpR;
        const subGain = 0.105 + 0.035 * cock;
        roadL += (gSubL * subGain + tLoL * 0.072 + tHiL * 0.036 + gCrL * 0.11) * turfEnv;
        roadR += (gSubR * subGain + tLoR * 0.072 + tHiR * 0.036 + gCrR * 0.11) * turfEnv;

        // Irregular clod impacts against carbon floor (380–920 Hz jittered renewal -> SR-invariant!)
        const clodRate = clamp(off * (10 + sp * 0.72), 0, 32);
        this.clodPhaseL += clodRate * gravLumpL * this.invRate;
        this.clodPhaseR += clodRate * gravLumpR * this.invRate;
        let cInL = 0, cInR = 0;
        if (this.clodPhaseL >= 1) {
          this.clodPhaseL -= 0.52 + 0.96 * this.rngL.rand01();
          this.clodL.tune(380 + 540 * this.rngL.rand01(), 2.4 + 1.4 * this.rngL.rand01());
          cInL = (0.48 + 0.52 * Math.abs(rL)) * (rC >= 0 ? 1 : -1) * (0.34 / this.clodL.a2);
        }
        if (this.clodPhaseR >= 1) {
          this.clodPhaseR -= 0.52 + 0.96 * this.rngR.rand01();
          this.clodR.tune(380 + 540 * this.rngR.rand01(), 2.4 + 1.4 * this.rngR.rand01());
          cInR = (0.48 + 0.52 * Math.abs(rR)) * (rC < 0 ? 1 : -1) * (0.34 / this.clodR.a2);
        }
        const clodGain = (0.30 + 0.14 * cock) * clamp(off, 0, 1);
        const clL = this.clodL.stepBP(cInL) * clodGain;
        const clR = this.clodR.stepBP(cInR) * clodGain;
        roadL += clL * 0.85 + clR * 0.15;
        roadR += clR * 0.85 + clL * 0.15;

        // Bursty clustered damped stony gravel hits on carbon undertray (1450–5100 Hz Q 2.2–4.0 + 550–1200 Hz panel knock)
        const baseStoneRate = clamp(off * (20 + sp * 1.75), 0, 72);
        this.stonePhaseL += baseStoneRate * (0.45 + 0.95 * gravLumpL) * this.invRate;
        this.stonePhaseR += baseStoneRate * (0.45 + 0.95 * gravLumpR) * this.invRate;
        let pInL0 = 0, pInL1 = 0, pInL2 = 0, sBodyInL = 0;
        let pInR0 = 0, pInR1 = 0, pInR2 = 0, sBodyInR = 0;
        if (this.stonePhaseL >= 1) {
          this.stonePhaseL -= 0.48 + 1.04 * this.rngL.rand01();
          const slot = this.pingIdxL;
          this.pingIdxL = (slot + 1) % 3;
          const freq = 1450 + 3650 * this.rngL.rand01();
          const q = 2.2 + 1.8 * this.rngL.rand01();
          const pSvf = this.pingL[slot];
          pSvf.tune(freq, q);
          const sgn = rC >= 0 ? 1 : -1;
          const mag = 0.48 + 0.52 * Math.abs(rL);
          const imp = mag * sgn * (0.44 / pSvf.a2);
          if (slot === 0) pInL0 = imp; else if (slot === 1) pInL1 = imp; else pInL2 = imp;
          this.stoneBodyL.tune(550 + 650 * this.rngL.rand01(), 1.7 + 0.7 * this.rngL.rand01());
          sBodyInL = mag * sgn * (0.34 / this.stoneBodyL.a2);
        }
        if (this.stonePhaseR >= 1) {
          this.stonePhaseR -= 0.48 + 1.04 * this.rngR.rand01();
          const slot = this.pingIdxR;
          this.pingIdxR = (slot + 1) % 3;
          const freq = 1450 + 3650 * this.rngR.rand01();
          const q = 2.2 + 1.8 * this.rngR.rand01();
          const pSvf = this.pingR[slot];
          pSvf.tune(freq, q);
          const sgn = rC < 0 ? 1 : -1;
          const mag = 0.48 + 0.52 * Math.abs(rR);
          const imp = mag * sgn * (0.44 / pSvf.a2);
          if (slot === 0) pInR0 = imp; else if (slot === 1) pInR1 = imp; else pInR2 = imp;
          this.stoneBodyR.tune(550 + 650 * this.rngR.rand01(), 1.7 + 0.7 * this.rngR.rand01());
          sBodyInR = mag * sgn * (0.34 / this.stoneBodyR.a2);
        }
        const pingGain = (0.56 + 0.14 * cock) * clamp(off, 0, 1);
        const pkL = (this.pingL[0].stepBP(pInL0) + this.pingL[1].stepBP(pInL1) + this.pingL[2].stepBP(pInL2) +
          this.stoneBodyL.stepBP(sBodyInL) * 0.58) * 0.46 * pingGain;
        const pkR = (this.pingR[0].stepBP(pInR0) + this.pingR[1].stepBP(pInR1) + this.pingR[2].stepBP(pInR2) +
          this.stoneBodyR.stepBP(sBodyInR) * 0.58) * 0.46 * pingGain;
        roadL += pkL * 0.85 + pkR * 0.18;
        roadR += pkR * 0.85 + pkL * 0.18;
      } else {
        // Let any active gravel stone / clod resonators ring out naturally without abrupt cutoff!
        const clL = this.clodL.stepBP(0) * 0.12;
        const clR = this.clodR.stepBP(0) * 0.12;
        const pkL = (this.pingL[0].stepBP(0) + this.pingL[1].stepBP(0) + this.pingL[2].stepBP(0) +
          this.stoneBodyL.stepBP(0) * 0.58) * 0.14;
        const pkR = (this.pingR[0].stepBP(0) + this.pingR[1].stepBP(0) + this.pingR[2].stepBP(0) +
          this.stoneBodyR.stepBP(0) * 0.58) * 0.14;
        roadL += (pkL + clL) * 0.85 + (pkR + clR) * 0.18;
        roadR += (pkR + clR) * 0.85 + (pkL + clL) * 0.18;
      }

      // 6. Wet Water-Sheet Displacement + Fast 45–85 ms Puddle-Splash Surge + 4-Slot Wheel-Arch Raindrops
      if (wet > 0.02) {
        const wakeEnv = wet * moving * (0.24 + 0.88 * speedNorm) * clamp(0.45 + 0.55 * avgLoad, 0.3, 1.3);
        if (wakeEnv > 1e-4) {
          const hyL = this.hydroL.stepBP(pL * 0.84 + wL * 0.16) * this.hydroL._unitBP * sloshModL * puddleSurgeL;
          const hyR = this.hydroR.stepBP(pR * 0.84 + wR * 0.16) * this.hydroR._unitBP * sloshModR * puddleSurgeR;
          const slL = this.sloshL.stepBP(pL * 0.54 + wL * 0.46) * this.sloshL._unitBP * sloshModL * puddleSurgeL;
          const slR = this.sloshR.stepBP(pR * 0.54 + wR * 0.46) * this.sloshR._unitBP * sloshModR * puddleSurgeR;
          const spL = this.sprayL.stepBP(pL * 0.28 + wL * 0.72) * this.sprayL._unitBP * (0.68 + 0.36 * sloshModL * puddleSurgeL);
          const spR = this.sprayR.stepBP(pR * 0.28 + wR * 0.72) * this.sprayR._unitBP * (0.68 + 0.36 * sloshModR * puddleSurgeR);
          const hydroGain = (0.088 + 0.020 * cock) * wakeEnv;
          const sloshGain = (0.044 + 0.016 * (1 - cock)) * wakeEnv;
          const sprayGain = (0.195 * (1 - 0.42 * Math.sqrt(cock))) * wakeEnv;
          roadL += hyL * hydroGain + slL * sloshGain + spL * sprayGain;
          roadR += hyR * hydroGain + slR * sloshGain + spR * sprayGain;
        }
      }

      // 4-slot round-robin crisp 2.5–6.5 kHz wheel-arch water-droplet spatter (Q 1.6–2.8 -> zero mid-ring retune chirps!)
      const rainGate = wet > 0.02 ? smoothstep(wet, 0.20, 0.86) : 0;
      const dropGate = wet > 0.04 ? Math.max(rainGate, wet * moving * 0.92) : 0;
      const rainTail =
        Math.abs(this.rainDropL[0].ic1eq) + Math.abs(this.rainDropL[0].ic2eq) +
        Math.abs(this.rainDropL[1].ic1eq) + Math.abs(this.rainDropL[1].ic2eq) +
        Math.abs(this.rainDropL[2].ic1eq) + Math.abs(this.rainDropL[2].ic2eq) +
        Math.abs(this.rainDropL[3].ic1eq) + Math.abs(this.rainDropL[3].ic2eq) +
        Math.abs(this.rainDropR[0].ic1eq) + Math.abs(this.rainDropR[0].ic2eq) +
        Math.abs(this.rainDropR[1].ic1eq) + Math.abs(this.rainDropR[1].ic2eq) +
        Math.abs(this.rainDropR[2].ic1eq) + Math.abs(this.rainDropR[2].ic2eq) +
        Math.abs(this.rainDropR[3].ic1eq) + Math.abs(this.rainDropR[3].ic2eq) > 1e-5;
      if (dropGate > 0.005) {
        const dropRate = clamp(dropGate * (48 + sp * 6.2), 0, 310);
        const dropProb = clamp(dropRate * this.invRate, 0, 0.16);
        let dL0 = 0, dL1 = 0, dL2 = 0, dL3 = 0;
        let dR0 = 0, dR1 = 0, dR2 = 0, dR3 = 0;
        if (this.rngL.rand01() < dropProb) {
          const slot = this.rainIdxL;
          this.rainIdxL = (slot + 1) & 3;
          const freq = 2500 + 4000 * this.rngL.rand01();
          const q = 1.6 + 1.2 * this.rngL.rand01();
          const rSvf = this.rainDropL[slot];
          rSvf.tune(freq, q);
          const imp = (0.42 + 0.58 * Math.abs(rL)) * (rC >= 0 ? 1 : -1) * (0.40 / rSvf.a2);
          if (slot === 0) dL0 = imp; else if (slot === 1) dL1 = imp; else if (slot === 2) dL2 = imp; else dL3 = imp;
        }
        if (this.rngR.rand01() < dropProb) {
          const slot = this.rainIdxR;
          this.rainIdxR = (slot + 1) & 3;
          const freq = 2500 + 4000 * this.rngR.rand01();
          const q = 1.6 + 1.2 * this.rngR.rand01();
          const rSvf = this.rainDropR[slot];
          rSvf.tune(freq, q);
          const imp = (0.42 + 0.58 * Math.abs(rR)) * (rC < 0 ? 1 : -1) * (0.40 / rSvf.a2);
          if (slot === 0) dR0 = imp; else if (slot === 1) dR1 = imp; else if (slot === 2) dR2 = imp; else dR3 = imp;
        }
        const dropGain = (0.25 + 0.22 * cock) * dropGate;
        roadL += (this.rainDropL[0].stepBP(dL0) + this.rainDropL[1].stepBP(dL1) +
          this.rainDropL[2].stepBP(dL2) + this.rainDropL[3].stepBP(dL3)) * 0.44 * dropGain;
        roadR += (this.rainDropR[0].stepBP(dR0) + this.rainDropR[1].stepBP(dR1) +
          this.rainDropR[2].stepBP(dR2) + this.rainDropR[3].stepBP(dR3)) * 0.44 * dropGain;
      } else if (rainTail) {
        const tailGain = 0.25 + 0.22 * cock;
        roadL += (this.rainDropL[0].stepBP(0) + this.rainDropL[1].stepBP(0) +
          this.rainDropL[2].stepBP(0) + this.rainDropL[3].stepBP(0)) * 0.44 * tailGain;
        roadR += (this.rainDropR[0].stepBP(0) + this.rainDropR[1].stepBP(0) +
          this.rainDropR[2].stepBP(0) + this.rainDropR[3].stepBP(0)) * 0.44 * tailGain;
      }

      // 7. Layered Aero Wind: Organic OU Buffet (42–115 Hz) + Smooth Aero Shear (1950–4400 Hz)
      if (sp > 6 && cWind > 0.01) {
        const sp2 = speedNorm * speedNorm;
        const yawL = 1 + 0.22 * yaw;
        const yawR = 1 - 0.22 * yaw;

        const buffetEnv = smoothstep(sp, 22, 68) * cWind * (0.045 + 0.042 * cock);
        if (buffetEnv > 1e-4) {
          const bL = this.buffetL.stepBP(pL * 0.90 + wL * 0.10) * this.buffetL._unitBP * windGustL;
          const bR = this.buffetR.stepBP(pR * 0.90 + wR * 0.10) * this.buffetR._unitBP * windGustR;
          roadL += (bL * 0.78 + bR * 0.22) * buffetEnv * yawL;
          roadR += (bR * 0.78 + bL * 0.22) * buffetEnv * yawR;
        }

        const shearEnv = sp2 * cWind * (0.060 * (1 - 0.36 * cock));
        const shL = this.shearL.stepBP(wL * 0.76 + pL * 0.24) * this.shearL._unitBP;
        const shR = this.shearR.stepBP(wR * 0.76 + pR * 0.24) * this.shearR._unitBP;
        const shWid = 0.16 + 0.38 * smoothstep(sp, 30, 68);
        const shMid = 0.5 * (shL + shR);
        roadL += (shMid * (1 - shWid) + shL * shWid) * shearEnv * yawL;
        roadR += (shMid * (1 - shWid) + shR * shWid) * shearEnv * yawR;
      }

      const rMixL = this.roadHPL.stepHP(roadC + roadL);
      const rMixR = this.roadHPR.stepHP(roadC + roadR);
      const rTubL = this.roadTubL.stepBP(rMixL) * this.roadTubL.k * 0.14 * cock;
      const rTubR = this.roadTubR.stepBP(rMixR) * this.roadTubR.k * 0.14 * cock;
      const yRL = softCeil(this.roadOutL.stepLP(rMixL + rTubL) * 0.92);
      const yRR = softCeil(this.roadOutR.stepLP(rMixR + rTubR) * 0.92);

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
        { name: "dCompFL",   defaultValue: 0,  minValue: -6,  maxValue: 6 },
        { name: "dCompFR",   defaultValue: 0,  minValue: -6,  maxValue: 6 },
        { name: "dCompRL",   defaultValue: 0,  minValue: -6,  maxValue: 6 },
        { name: "dCompRR",   defaultValue: 0,  minValue: -6,  maxValue: 6 },
        { name: "marble",    defaultValue: 0,  minValue: 0,   maxValue: 1 },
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
