// Real-time procedural stadium crowd cheer & grandstand atmosphere DSP.
// Runs in AudioWorklet ("ar01-crowd") and standalone JS (fallback & tests).
//
// Acoustic architecture (48 kHz & sample-rate-invariant 32-96 kHz):
//   1. Multi-voice glottal-jittered human vocal chorus (10 staggered baritone/tenor/alto
//      vocal-cord oscillators FM-smeared by band-limited pink breath) fed through
//      4 decorrelated stereo vocal-tract formant clusters (chest 280-370 Hz,
//      primary /a/ shout 610-830 Hz, bright /e/-/i/ cheer 1360-1860 Hz, air shimmer).
//   2. 16-voice stochastic granular hand-clap & applause chorus with randomized
//      palm-cup bandpass cavities (950-2700 Hz), double-slap bounce, and stereo pan.
//   3. 6-voice distant human cheer/"wooo!" soloist formant swells tucked inside
//      stadium reflections when excitement surges (beating ghost / finish eruption).
//   4. Grandstand bleacher floor stomp rumble (76-118 Hz) during big ovations.
//   5. Optional distant motorsport grandstand dual-reed air-horn on major triumphs
//      (beating a rival ghost or taking P1/record), distance-filtered & slapback-echoed.
//   6. Pre-allocated open-air stadium canopy reflections + grandstand stereo pan,
//      distance air-absorption LP, and cockpit helmet/tub occlusion damping.
//   7. Negative / surprise reaction layers (silent unless driven):
//      - gasp:   sharp collective breath intake ("hhh!") + falling rounded "ooooh"
//      - dismay: descending "awww" groan (losing places, a rival's misfortune)
//      - panic:  stochastic high screams + agitated murmur (crash into a stand)
//      - chant:  rhythmic synchronized "clap, clap, clap, HEY!" bed + stomps
//      All are routed through the same canopy, distance and cockpit-muffling chain.
//
// Zero per-sample allocations, strictly NaN/Infinity-safe, exact 0.0 quiescence.

const TWO_PI = Math.PI * 2;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const safeNum = (v, fb = 0) => (Number.isFinite(v) ? v : fb);
const expCoeff = (tauSec, sr) => 1 - Math.exp(-1 / Math.max(1, tauSec * sr));

function paramAt(arr, i, fb) {
  if (!arr || arr.length === 0) return fb;
  const v = arr.length === 1 ? arr[0] : arr[i];
  return Number.isFinite(v) ? v : fb;
}

/** Lightweight stereo-safe biquad (bandpass / lowpass) with zero allocations. */
class Biquad {
  constructor() {
    this.b0 = 1; this.b1 = 0; this.b2 = 0;
    this.a1 = 0; this.a2 = 0;
    this.z1 = 0; this.z2 = 0;
  }
  reset() { this.z1 = 0; this.z2 = 0; }
  setBandpass(hz, q, sr) {
    const nyq = sr * 0.44;
    const f = clamp(hz, 25, nyq);
    const Q = clamp(q, 0.35, 18);
    const w0 = (TWO_PI * f) / sr;
    const sn = Math.sin(w0);
    const cs = Math.cos(w0);
    const alpha = sn / (2 * Q);
    const a0 = 1 + alpha;
    this.b0 = alpha / a0;
    this.b1 = 0;
    this.b2 = -alpha / a0;
    this.a1 = (-2 * cs) / a0;
    this.a2 = (1 - alpha) / a0;
  }
  setLowpass(hz, q, sr) {
    const nyq = sr * 0.44;
    const f = clamp(hz, 40, nyq);
    const Q = clamp(q, 0.4, 8);
    const w0 = (TWO_PI * f) / sr;
    const sn = Math.sin(w0);
    const cs = Math.cos(w0);
    const alpha = sn / (2 * Q);
    const a0 = 1 + alpha;
    this.b0 = ((1 - cs) * 0.5) / a0;
    this.b1 = (1 - cs) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cs) / a0;
    this.a2 = (1 - alpha) / a0;
  }
  tick(x) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

// 12 staggered non-harmonic human voice-register pitches (baritone -> tenor -> alto) for dense chorus grain
const VOICE_BASE_HZ = new Float32Array([112, 129, 147, 168, 191, 217, 244, 273, 307, 342, 381, 424]);
const CLAP_POOL = 24;
const SOLO_POOL = 8;
// Reaction-layer voice registers (rounded "ooh" gasp, lower "aww" groan, chant chord)
const GASP_HZ = new Float32Array([196, 221, 246, 263, 295, 331]);
const DISMAY_HZ = new Float32Array([139, 156, 175, 197, 221, 248]);
const CHANT_VOX_HZ = new Float32Array([165, 220, 277, 330]);
const SCREAM_POOL = 6;
const CHANT_BEAT_HZ = 2.1; // ~126 BPM stadium clap tempo

export class CrowdCheerSynth {
  constructor(sampleRate = 48000) {
    const sr = Number.isFinite(sampleRate) && sampleRate >= 8000 && sampleRate <= 192000
      ? sampleRate
      : 48000;
    this.sr = sr;
    this.dt = 1 / sr;
    this.active = false;
    this.quietSamples = 0;

    // Decorrelated stereo xorshift32 PRNG seeds
    this.rngL = 0x51f15e3d >>> 0;
    this.rngR = 0x9e3779b9 >>> 0;
    this.rngE = 0x243f6a88 >>> 0;

    // Sample-rate-invariant continuous-time 3-pole pink-noise state per channel (32-96 kHz)
    this.srScale = Math.sqrt(sr / 48000);
    this.pinkA0 = expCoeff(1 / (TWO_PI * 24), sr);
    this.pinkA1 = expCoeff(1 / (TWO_PI * 240), sr);
    this.pinkA2 = expCoeff(1 / (TWO_PI * 2400), sr);
    this.pL0 = 0; this.pL1 = 0; this.pL2 = 0;
    this.pR0 = 0; this.pR1 = 0; this.pR2 = 0;

    // 10 glottal chorus oscillator phases + slow jitter states
    this.vPhase = new Float32Array(VOICE_BASE_HZ.length);
    this.vJit = new Float32Array(VOICE_BASE_HZ.length);
    for (let i = 0; i < VOICE_BASE_HZ.length; i++) {
      this.vPhase[i] = (i * 0.6180339) % 1;
    }

    // Independent stereo crowd-wave LFO phases
    this.lfoL0 = 0.11; this.lfoL1 = 0.43; this.lfoL2 = 0.77;
    this.lfoR0 = 0.29; this.lfoR1 = 0.61; this.lfoR2 = 0.05;
    this.stompPhase = 0;

    // 4 vocal-tract formants × 2 ears (chest, /a/, /e/-/i/, air)
    this.formL = [new Biquad(), new Biquad(), new Biquad(), new Biquad()];
    this.formR = [new Biquad(), new Biquad(), new Biquad(), new Biquad()];
    this.stompFlt = new Biquad();
    this.airLpL = new Biquad();
    this.airLpR = new Biquad();
    this.hornLp = new Biquad();

    // 16-voice granular hand-clap pool (zero GC)
    this.clapEnv = new Float32Array(CLAP_POOL);
    this.clapDecay = new Float32Array(CLAP_POOL);
    this.clapPanL = new Float32Array(CLAP_POOL);
    this.clapPanR = new Float32Array(CLAP_POOL);
    this.clapEcho = new Float32Array(CLAP_POOL);
    this.clapDelay = new Int32Array(CLAP_POOL);
    this.clapFlt = Array.from({ length: CLAP_POOL }, () => new Biquad());
    this.clapCursor = 0;
    this.clapAcc = 0;

    // 6-voice distant human "wooo! / yeah!" soloist pool (zero GC)
    this.soloEnv = new Float32Array(SOLO_POOL);
    this.soloAge = new Float32Array(SOLO_POOL);
    this.soloDur = new Float32Array(SOLO_POOL);
    this.soloBaseHz = new Float32Array(SOLO_POOL);
    this.soloPeakHz = new Float32Array(SOLO_POOL);
    this.soloPhase = new Float32Array(SOLO_POOL);
    this.soloVib = new Float32Array(SOLO_POOL);
    this.soloPanL = new Float32Array(SOLO_POOL);
    this.soloPanR = new Float32Array(SOLO_POOL);
    this.soloFlt = Array.from({ length: SOLO_POOL }, () => new Biquad());
    this.soloCursor = 0;
    this.soloAcc = 0;

    // Distant motorsport grandstand dual-reed air-horn state
    this.hornEnv = 0;
    this.hornAge = 0;
    this.hornDur = 0.65;
    this.hornPh1 = 0;
    this.hornPh2 = 0;
    this.hornPrevTrigger = 0;
    this.hornPanL = 0.7;
    this.hornPanR = 0.7;

    // Pre-allocated open-air stadium canopy early reflections (cross-coupled stereo slapback)
    const maxDel = Math.max(64, Math.ceil(sr * 0.095));
    this.delLen = maxDel;
    this.delBufL = new Float32Array(maxDel);
    this.delBufR = new Float32Array(maxDel);
    this.delW = 0;
    this.tap1 = Math.max(8, Math.round(sr * 0.023));
    this.tap2 = Math.max(16, Math.round(sr * 0.047));
    this.tap3 = Math.max(24, Math.round(sr * 0.079));
    // Warm ~2.6 kHz 1-pole air-absorption LP damping inside stadium canopy feedback loop
    this.canopyLpA = expCoeff(1 / (TWO_PI * 2600), sr);
    this.canopyLpL = 0;
    this.canopyLpR = 0;

    // Smoothed control states
    this.smExcite = 0;
    this.smBurst = 0;
    this.smApplause = 0;
    this.smProx = 0;
    this.smPan = 0;
    this.smCockpit = 0;
    this.smDoppler = 1;
    this.ctrlCounter = 0;

    // SR-invariant 1-pole DC blocker (fc = 18 Hz across 32-96 kHz)
    this.dcR = Math.exp(-TWO_PI * 18 / sr);
    this.dcXL = 0; this.dcYL = 0;
    this.dcXR = 0; this.dcYR = 0;

    this._initReactions(sr);
    this._updateFilters(0, 0, 1, 0);
  }

  /** Pre-allocate the gasp / dismay / panic / chant reaction layers (zero GC, fixed formants). */
  _initReactions(sr) {
    this.rxLive = false;
    this.rxOutL = 0;
    this.rxOutR = 0;
    this.smGasp = 0;
    this.smDismay = 0;
    this.smPanic = 0;
    this.smChant = 0;
    this.kRxFast = expCoeff(0.008, sr);
    this.kGaspRel = expCoeff(0.35, sr);
    this.kDisAtk = expCoeff(0.03, sr);
    this.kDisRel = expCoeff(0.5, sr);
    this.kPanAtk = expCoeff(0.03, sr);
    this.kPanRel = expCoeff(0.8, sr);
    this.kChAtk = expCoeff(0.4, sr);
    this.kChRel = expCoeff(1.2, sr);
    this.kRxJit = expCoeff(0.022, sr);
    this.rxJit = new Float32Array(6);

    // Gasp event: intake hiss (0-0.2 s) then a falling rounded "ooh" (0.12-3.4 s)
    this.gaspPrev = 0;
    this.gaspOn = false;
    this.gaspAge = 0;
    this.gaspDet = 1;
    this.gaspAtk = 0;
    this.gaspDec = 0;
    this.gaspGlide = 1;
    this.kGaspOohAtk = expCoeff(0.06, sr);
    this.kGaspOohDec = Math.exp(-1 / (1.0 * sr));
    this.kGaspGlide = expCoeff(0.9, sr);
    this.gaspPh = new Float32Array(6);
    this.gaspHissL = new Biquad(); this.gaspHissL.setBandpass(2750, 0.9, sr);
    this.gaspHissR = new Biquad(); this.gaspHissR.setBandpass(3150, 0.9, sr);
    this.gaspF1L = new Biquad(); this.gaspF1L.setBandpass(355, 2.4, sr);
    this.gaspF1R = new Biquad(); this.gaspF1R.setBandpass(372, 2.4, sr);
    this.gaspF2L = new Biquad(); this.gaspF2L.setBandpass(800, 3.0, sr);
    this.gaspF2R = new Biquad(); this.gaspF2R.setBandpass(835, 3.0, sr);

    // Dismay event: descending "awww" groan (0-3.8 s)
    this.disPrev = 0;
    this.disOn = false;
    this.disAge = 0;
    this.disDet = 1;
    this.disAtk = 0;
    this.disDec = 0;
    this.disGlide = 1;
    this.kDisEnvAtk = expCoeff(0.15, sr);
    this.kDisEnvDec = Math.exp(-1 / (1.45 * sr));
    this.kDisGlide = expCoeff(1.1, sr);
    this.disPh = new Float32Array(6);
    this.disF1L = new Biquad(); this.disF1L.setBandpass(610, 2.2, sr);
    this.disF1R = new Biquad(); this.disF1R.setBandpass(640, 2.2, sr);
    this.disF2L = new Biquad(); this.disF2L.setBandpass(1040, 2.8, sr);
    this.disF2R = new Biquad(); this.disF2R.setBandpass(1090, 2.8, sr);

    // Panic: stochastic scream pool + agitated murmur bed
    this.scrEnv = new Float32Array(SCREAM_POOL);
    this.scrAge = new Float32Array(SCREAM_POOL);
    this.scrDur = new Float32Array(SCREAM_POOL);
    this.scrHz = new Float32Array(SCREAM_POOL);
    this.scrPh = new Float32Array(SCREAM_POOL);
    this.scrVib = new Float32Array(SCREAM_POOL);
    this.scrPanL = new Float32Array(SCREAM_POOL);
    this.scrPanR = new Float32Array(SCREAM_POOL);
    this.scrFlt = Array.from({ length: SCREAM_POOL }, () => new Biquad());
    this.scrCursor = 0;
    this.scrAcc = 0;
    this.scrCount = 0;
    this.panMurL = new Biquad(); this.panMurL.setBandpass(1320, 1.1, sr);
    this.panMurR = new Biquad(); this.panMurR.setBandpass(1460, 1.1, sr);

    // Chant / synchronized clap bed
    this.chPhase = 0.985;
    this.chBeat = 3;
    this.chClapE0 = 0;
    this.chClapE1 = 0;
    this.chClapE2 = 0;
    this.chClapA1 = 0;
    this.chClapA2 = 0;
    this.chClapD1 = 0;
    this.chClapD2 = 0;
    this.chClapDelay1 = Math.max(2, Math.round(sr * 0.011));
    this.chClapDelay2 = Math.max(3, Math.round(sr * 0.024));
    this.kChClapDec = Math.exp(-1 / (0.024 * sr));
    this.chVoxLvl = 0;
    this.chVoxAtk = 0;
    this.chVoxDec = 0;
    this.kChVoxAtk = expCoeff(0.02, sr);
    this.kChVoxDec = Math.exp(-1 / (0.17 * sr));
    this.chVoxPh = new Float32Array(CHANT_VOX_HZ.length);
    this.chStompEnv = 0;
    this.chStompPh = 0;
    this.kChStompDec = Math.exp(-1 / (0.09 * sr));
    this.chClapL = new Biquad(); this.chClapL.setBandpass(1480, 0.8, sr);
    this.chClapR = new Biquad(); this.chClapR.setBandpass(1760, 0.8, sr);
    this.chVoxF1L = new Biquad(); this.chVoxF1L.setBandpass(520, 2.2, sr);
    this.chVoxF1R = new Biquad(); this.chVoxF1R.setBandpass(545, 2.2, sr);
    this.chVoxF2L = new Biquad(); this.chVoxF2L.setBandpass(1820, 3.0, sr);
    this.chVoxF2R = new Biquad(); this.chVoxF2R.setBandpass(1900, 3.0, sr);
  }

  _spawnScream(panBias, level) {
    const idx = this.scrCursor;
    this.scrCursor = (idx + 1) % SCREAM_POOL;
    const r1 = this._randU();
    const r2 = this._randU();
    const r3 = this._randU();
    if (this.scrEnv[idx] <= 0) this.scrCount++;
    this.scrHz[idx] = 760 + r1 * 560;
    this.scrDur[idx] = 0.35 + r2 * 0.75;
    this.scrAge[idx] = 0;
    this.scrVib[idx] = 6.5 + r3 * 2.5;
    this.scrEnv[idx] = (0.5 + 0.5 * r3) * clamp(level, 0.2, 1.4);
    this.scrPh[idx] = r2;
    this.scrFlt[idx].setBandpass(this.scrHz[idx] * 2.15, 1.4, this.sr);
    this.scrFlt[idx].reset();
    const p = clamp(panBias * 0.55 + (this._randU() * 2 - 1) * 0.7, -0.92, 0.92);
    const a = (p + 1) * 0.25 * Math.PI;
    this.scrPanL[idx] = Math.cos(a);
    this.scrPanR[idx] = Math.sin(a);
  }

  /**
   * Per-sample reaction layers. Writes this.rxOutL / this.rxOutR. Only called while a reaction
   * param is non-zero or a reaction is still ringing out, so the classic cheer path stays bit-exact.
   */
  _renderReactions(tG, tD, tP, tC, wL, wR, pinkL, pinkR) {
    const dt = this.dt;
    let outL = 0;
    let outR = 0;

    this.smGasp += (tG - this.smGasp) * (tG > this.smGasp ? this.kRxFast : this.kGaspRel);
    this.smDismay += (tD - this.smDismay) * (tD > this.smDismay ? this.kDisAtk : this.kDisRel);
    this.smPanic += (tP - this.smPanic) * (tP > this.smPanic ? this.kPanAtk : this.kPanRel);
    this.smChant += (tC - this.smChant) * (tC > this.smChant ? this.kChAtk : this.kChRel);

    // Rising-edge triggers (audio.js dips the param to 0 for a few ms to force a fresh reaction)
    if (tG > 0.1 && this.gaspPrev <= 0.1 && (!this.gaspOn || this.gaspAge > 0.6)) {
      this.gaspOn = true;
      this.gaspAge = 0;
      this.gaspAtk = 0;
      this.gaspDec = 1;
      this.gaspGlide = 1;
      this.gaspDet = 0.94 + 0.12 * this._randU();
      this.gaspHissL.reset();
      this.gaspHissR.reset();
    }
    this.gaspPrev = tG;
    if (tD > 0.1 && this.disPrev <= 0.1 && (!this.disOn || this.disAge > 0.8)) {
      this.disOn = true;
      this.disAge = 0;
      this.disAtk = 0;
      this.disDec = 1;
      this.disGlide = 1;
      this.disDet = 0.95 + 0.10 * this._randU();
    }
    this.disPrev = tD;

    const dp = this.smDoppler;
    if (this.gaspOn || this.disOn) {
      const jc = this.kRxJit;
      for (let v = 0; v < 6; v++) {
        this.rxJit[v] += (((v & 1) === 0 ? wL : wR) * 0.42 - this.rxJit[v]) * jc;
      }
    }

    // ---- GASP: sharp collective intake + falling rounded "ooooh"
    if (this.gaspOn) {
      const a = this.gaspAge;
      this.gaspAge = a + dt;
      const lvl = Math.max(this.smGasp, 0.25 * clamp(tG, 0, 1));
      if (a < 0.2) {
        const inEnv = Math.sin(Math.PI * (a / 0.2));
        const hs = inEnv * inEnv * lvl * 0.62;
        outL += this.gaspHissL.tick(wL) * hs;
        outR += this.gaspHissR.tick(wR) * hs;
      }
      if (a >= 0.12) {
        this.gaspAtk += (1 - this.gaspAtk) * this.kGaspOohAtk;
        this.gaspDec *= this.kGaspOohDec;
        this.gaspGlide += (0.70 - this.gaspGlide) * this.kGaspGlide;
        const env = this.gaspAtk * this.gaspDec * lvl;
        let vl = 0;
        let vr = 0;
        const base = this.gaspDet * this.gaspGlide * dp;
        for (let v = 0; v < 6; v++) {
          const hz = GASP_HZ[v] * base * (1 + this.rxJit[v]);
          let ph = this.gaspPh[v] + hz * dt;
          if (ph >= 1) ph -= 1;
          if (ph < 0) ph += 1;
          this.gaspPh[v] = ph;
          const g = Math.sin(TWO_PI * ph) * 0.78 + Math.sin(TWO_PI * ph * 2.003) * 0.22;
          if ((v & 1) === 0) { vl += g; vr += g * 0.3; } else { vr += g; vl += g * 0.3; }
        }
        const excL = (vl * 0.17 + pinkL * 0.34) * env;
        const excR = (vr * 0.17 + pinkR * 0.34) * env;
        outL += this.gaspF1L.tick(excL) * 1.55 + this.gaspF2L.tick(excL) * 0.85;
        outR += this.gaspF1R.tick(excR) * 1.55 + this.gaspF2R.tick(excR) * 0.85;
      }
      if (a > 3.4) this.gaspOn = false;
    }

    // ---- DISMAY: descending "awww" groan
    if (this.disOn) {
      const a = this.disAge;
      this.disAge = a + dt;
      const lvl = Math.max(this.smDismay, 0.25 * clamp(tD, 0, 1));
      this.disAtk += (1 - this.disAtk) * this.kDisEnvAtk;
      this.disDec *= this.kDisEnvDec;
      this.disGlide += (0.62 - this.disGlide) * this.kDisGlide;
      const env = this.disAtk * this.disDec * lvl;
      let vl = 0;
      let vr = 0;
      const base = this.disDet * this.disGlide * dp;
      for (let v = 0; v < 6; v++) {
        const hz = DISMAY_HZ[v] * base * (1 + this.rxJit[v] * 0.8);
        let ph = this.disPh[v] + hz * dt;
        if (ph >= 1) ph -= 1;
        if (ph < 0) ph += 1;
        this.disPh[v] = ph;
        const g = Math.sin(TWO_PI * ph) * 0.62 + Math.sin(TWO_PI * ph * 2.004) * 0.28 + Math.sin(TWO_PI * ph * 3.007) * 0.10;
        if ((v & 1) === 0) { vl += g; vr += g * 0.3; } else { vr += g; vl += g * 0.3; }
      }
      const excL = (vl * 0.16 + pinkL * 0.30) * env;
      const excR = (vr * 0.16 + pinkR * 0.30) * env;
      outL += this.disF1L.tick(excL) * 2.35 + this.disF2L.tick(excL) * 1.25;
      outR += this.disF1R.tick(excR) * 2.35 + this.disF2R.tick(excR) * 1.25;
      if (a > 3.8) this.disOn = false;
    }

    // ---- PANIC: high screams + agitated murmur
    if (this.smPanic > 0.004) {
      this.scrAcc += (3 + 9 * this.smPanic) * dt;
      if (this.scrAcc >= 1) {
        this.scrAcc -= 1;
        if (this._randU() < 0.8) this._spawnScream(this.smPan, this.smPanic);
      }
      const mur = this.smPanic * 0.30;
      outL += this.panMurL.tick(pinkL * mur);
      outR += this.panMurR.tick(pinkR * mur);
    }
    if (this.scrCount > 0) {
      let active = 0;
      for (let k = 0; k < SCREAM_POOL; k++) {
        const sEnv = this.scrEnv[k];
        if (sEnv <= 0) continue;
        const age = this.scrAge[k];
        const dur = this.scrDur[k];
        if (age >= dur) {
          this.scrEnv[k] = 0;
          continue;
        }
        active++;
        this.scrAge[k] = age + dt;
        const u = age / dur;
        const atk = u < 0.08 ? u / 0.08 : 1;
        const rel = 1 - u;
        const shape = atk * rel * Math.sqrt(rel);
        const arc = 1 + 0.10 * Math.sin(Math.min(1, u * 2.2) * Math.PI * 0.5) - 0.22 * Math.max(0, u - 0.5);
        const vib = 1 + 0.03 * Math.sin(TWO_PI * this.scrVib[k] * age);
        const hz = this.scrHz[k] * arc * vib * dp;
        let ph = this.scrPh[k] + hz * dt;
        if (ph >= 1) ph -= 1;
        this.scrPh[k] = ph;
        const raw = (
          Math.sin(TWO_PI * ph) * 0.5
          + Math.sin(TWO_PI * ph * 2) * 0.3
          + Math.sin(TWO_PI * ph * 3) * 0.18
          + ((k & 1) === 0 ? wL : wR) * 0.22
        ) * shape * sEnv;
        const s = this.scrFlt[k].tick(raw) * 0.46;
        outL += s * this.scrPanL[k];
        outR += s * this.scrPanR[k];
      }
      this.scrCount = active;
    }

    // ---- CHANT: synchronized "clap, clap, clap, HEY!" with stomps
    if (this.smChant > 0.002) {
      this.chPhase += CHANT_BEAT_HZ * dt;
      if (this.chPhase >= 1) {
        this.chPhase -= 1;
        this.chBeat = (this.chBeat + 1) & 3;
        const acc = this.chBeat === 0 ? 1 : 0.72;
        this.chClapE0 = acc;
        this.chClapA1 = acc * 0.72;
        this.chClapA2 = acc * 0.46;
        this.chClapD1 = this.chClapDelay1;
        this.chClapD2 = this.chClapDelay2;
        if (this.chBeat === 3 || this.chBeat === 1) {
          this.chVoxLvl = this.chBeat === 3 ? 1.0 : 0.5;
          this.chVoxAtk = 0;
          this.chVoxDec = 1;
        }
        if (this.chBeat === 0 || this.chBeat === 2) this.chStompEnv = 1;
      }
    }
    const chLvl = this.smChant;
    if (this.chClapD1 > 0 && --this.chClapD1 === 0) this.chClapE1 = Math.max(this.chClapE1, this.chClapA1);
    if (this.chClapD2 > 0 && --this.chClapD2 === 0) this.chClapE2 = Math.max(this.chClapE2, this.chClapA2);
    const clapEnv = this.chClapE0 + this.chClapE1 + this.chClapE2;
    if (clapEnv > 1e-4) {
      const cg = clapEnv * chLvl * 0.95;
      outL += this.chClapL.tick(wL * cg);
      outR += this.chClapR.tick(wR * cg);
      this.chClapE0 *= this.kChClapDec;
      this.chClapE1 *= this.kChClapDec;
      this.chClapE2 *= this.kChClapDec;
    } else {
      this.chClapE0 = this.chClapE1 = this.chClapE2 = 0;
    }
    if (this.chVoxDec > 1e-4) {
      this.chVoxAtk += (1 - this.chVoxAtk) * this.kChVoxAtk;
      this.chVoxDec *= this.kChVoxDec;
      const env = this.chVoxAtk * this.chVoxDec * this.chVoxLvl * chLvl;
      let v = 0;
      for (let k = 0; k < CHANT_VOX_HZ.length; k++) {
        let ph = this.chVoxPh[k] + CHANT_VOX_HZ[k] * dp * dt;
        if (ph >= 1) ph -= 1;
        this.chVoxPh[k] = ph;
        v += Math.sin(TWO_PI * ph) * 0.55 + Math.sin(TWO_PI * ph * 2) * 0.28 + Math.sin(TWO_PI * ph * 3) * 0.14;
      }
      const excL = (v * 0.16 + pinkL * 0.22) * env;
      const excR = (v * 0.16 + pinkR * 0.22) * env;
      outL += this.chVoxF1L.tick(excL) * 2.0 + this.chVoxF2L.tick(excL) * 1.5;
      outR += this.chVoxF1R.tick(excR) * 2.0 + this.chVoxF2R.tick(excR) * 1.5;
    } else {
      this.chVoxDec = 0;
    }
    if (this.chStompEnv > 1e-4) {
      this.chStompPh = (this.chStompPh + 62 * dt) % 1;
      const st = Math.sin(TWO_PI * this.chStompPh) * this.chStompEnv * chLvl * 0.16;
      outL += st;
      outR += st;
      this.chStompEnv *= this.kChStompDec;
    } else {
      this.chStompEnv = 0;
    }

    this.rxOutL = outL;
    this.rxOutR = outR;
    this.rxLive = this.gaspOn || this.disOn || this.scrCount > 0
      || this.smGasp > 1e-4 || this.smDismay > 1e-4 || this.smPanic > 1e-4 || this.smChant > 1e-4
      || clapEnv > 1e-4 || this.chVoxDec > 1e-4 || this.chStompEnv > 1e-4;
  }

  _randL() {
    let x = this.rngL;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.rngL = x >>> 0;
    return (this.rngL / 2147483648) - 1;
  }

  _randR() {
    let x = this.rngR;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.rngR = x >>> 0;
    return (this.rngR / 2147483648) - 1;
  }

  _randU() {
    let x = this.rngE;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.rngE = x >>> 0;
    return this.rngE / 4294967296;
  }

  _pinkL(w) {
    this.pL0 += (w - this.pL0) * this.pinkA0;
    this.pL1 += (w - this.pL1) * this.pinkA1;
    this.pL2 += (w - this.pL2) * this.pinkA2;
    return this.pL0 * 6.5 + this.pL1 * 2.1 + this.pL2 * 0.72 + w * 0.045;
  }

  _pinkR(w) {
    this.pR0 += (w - this.pR0) * this.pinkA0;
    this.pR1 += (w - this.pR1) * this.pinkA1;
    this.pR2 += (w - this.pR2) * this.pinkA2;
    return this.pR0 * 6.5 + this.pR1 * 2.1 + this.pR2 * 0.72 + w * 0.045;
  }

  _updateFilters(energy, cockpit, doppler, prox) {
    const sr = this.sr;
    const e = clamp(energy, 0, 1.35);
    const dp = clamp(doppler, 0.88, 1.12);
    // Vocal formants open brighter & higher as crowd surges from murmur -> full eruption!
    const f0 = (265 + 95 * Math.min(1, e)) * dp;
    const f1 = (575 + 245 * Math.min(1.15, e)) * dp;
    const f2 = (1260 + 490 * Math.min(1.15, e)) * dp;
    const f3 = (2550 + 750 * Math.min(1.1, e)) * dp;

    // Slight L/R formant offset (~3-4%) widens stereo chorus across the grandstand span
    // Natural vocal-tract Q values shape genuine human cheering vowels (/a/-/o/-/e/) without vocoder ring
    this.formL[0].setBandpass(f0 * 0.985, 2.15, sr);
    this.formL[1].setBandpass(f1 * 1.022, 3.05, sr);
    this.formL[2].setBandpass(f2 * 0.974, 3.20, sr);
    this.formL[3].setBandpass(f3 * 1.028, 2.35, sr);

    this.formR[0].setBandpass(f0 * 1.018, 2.15, sr);
    this.formR[1].setBandpass(f1 * 0.976, 3.05, sr);
    this.formR[2].setBandpass(f2 * 1.026, 3.20, sr);
    this.formR[3].setBandpass(f3 * 0.970, 2.35, sr);

    this.stompFlt.setBandpass(88 + 16 * Math.min(1, e), 1.35, sr);

    // Distance air absorption + helmet/carbon-tub cockpit muffling (closed F1 helmet rolls off >1.6 kHz)
    const openCut = 2150 + 3850 * clamp(prox * 0.65 + e * 0.45, 0, 1);
    const cut = clamp(openCut * (1 - 0.74 * cockpit) - 220 * cockpit, 960, 6200);
    this.airLpL.setLowpass(cut, 0.72, sr);
    this.airLpR.setLowpass(cut * 0.985, 0.72, sr);
    this.hornLp.setLowpass((1850 + 750 * prox) * (1 - 0.56 * cockpit), 0.9, sr);
  }

  _spawnClap(panBias) {
    const idx = this.clapCursor;
    this.clapCursor = (idx + 1) % CLAP_POOL;
    const r1 = this._randU();
    const r2 = this._randU();
    const r3 = this._randU();
    const hz = 1120 + r1 * 2150;
    const q = 1.15 + r2 * 0.85;
    this.clapFlt[idx].setBandpass(hz, q, this.sr);
    this.clapFlt[idx].reset();
    // Crisp dry palm-slap applause burst: 9-18 ms decay + palm-bounce micro-echo
    const decaySec = 0.0085 + r3 * 0.0095;
    this.clapDecay[idx] = Math.exp(-this.dt / decaySec);
    this.clapEnv[idx] = 0.36 + 0.52 * r2;
    this.clapEcho[idx] = this.clapEnv[idx] * (0.38 + 0.24 * r1);
    this.clapDelay[idx] = Math.max(4, Math.round(this.sr * (0.0028 + r3 * 0.0036)));
    const p = clamp(panBias * 0.55 + (this._randU() * 2 - 1) * 0.72, -0.95, 0.95);
    const a = (p + 1) * 0.25 * Math.PI;
    this.clapPanL[idx] = Math.cos(a);
    this.clapPanR[idx] = Math.sin(a);
  }

  _spawnSolo(panBias, energy) {
    const idx = this.soloCursor;
    this.soloCursor = (idx + 1) % SOLO_POOL;
    const r1 = this._randU();
    const r2 = this._randU();
    const r3 = this._randU();
    const baseHz = 440 + r1 * 280; // enthusiastic mid/high vocal "wooo!" register
    this.soloBaseHz[idx] = baseHz;
    this.soloPeakHz[idx] = baseHz * (1.28 + r2 * 0.34);
    this.soloDur[idx] = 0.38 + r3 * 0.44;
    this.soloAge[idx] = 0;
    this.soloEnv[idx] = (0.35 + 0.55 * r2) * clamp(energy, 0.35, 1.2);
    this.soloPhase[idx] = r1;
    this.soloVib[idx] = 4.6 + r3 * 1.8;
    this.soloFlt[idx].setBandpass(baseHz * 1.35, 4.8, this.sr);
    this.soloFlt[idx].reset();
    const p = clamp(panBias * 0.6 + (this._randU() * 2 - 1) * 0.68, -0.92, 0.92);
    const a = (p + 1) * 0.25 * Math.PI;
    this.soloPanL[idx] = Math.cos(a);
    this.soloPanR[idx] = Math.sin(a);
  }

  render(outL, outR, params = {}) {
    const n = outL.length;
    const mono = outL === outR;
    const sr = this.sr;
    const dt = this.dt;

    const pExcite = params.excite;
    const pBurst = params.burst;
    const pApplause = params.applause;
    const pHorn = params.horn;
    const pProx = params.proximity;
    const pPan = params.pan;
    const pCockpit = params.cockpit;
    const pDoppler = params.doppler;
    const pGasp = params.gasp;
    const pDismay = params.dismay;
    const pPanic = params.panic;
    const pChant = params.chant;

    // Fast exact-silence check when crowd is completely quiet & quiescent
    const peekE = clamp(paramAt(pExcite, 0, 0), 0, 1.2);
    const peekB = clamp(paramAt(pBurst, 0, 0), 0, 1.5);
    const peekA = clamp(paramAt(pApplause, 0, 0), 0, 1.2);
    const peekH = clamp(paramAt(pHorn, 0, 0), 0, 1.2);
    const peekR = Math.max(
      clamp(paramAt(pGasp, 0, 0), 0, 1.5),
      clamp(paramAt(pDismay, 0, 0), 0, 1.5),
      clamp(paramAt(pPanic, 0, 0), 0, 1.5),
      clamp(paramAt(pChant, 0, 0), 0, 1.2),
    );
    if (!this.active && peekE <= 1e-4 && peekB <= 1e-4 && peekA <= 1e-4 && peekH <= 1e-4 && peekR <= 1e-4
      && this.hornEnv <= 1e-4 && !this.rxLive) {
      outL.fill(0);
      if (!mono) outR.fill(0);
      return;
    }
    this.active = true;

    const smCoeff = 1 - Math.exp(-dt / 0.045);
    const burstAtkCoeff = 1 - Math.exp(-dt / 0.065);
    const burstRelCoeff = 1 - Math.exp(-dt / 0.42);
    const jitCoeff = 1 - Math.exp(-dt / 0.018);
    const delLen = this.delLen;
    const tap1 = this.tap1, tap2 = this.tap2, tap3 = this.tap3;
    const delBufL = this.delBufL, delBufR = this.delBufR;

    let blockPeak = 0;

    for (let i = 0; i < n; i++) {
      const tExcite = clamp(paramAt(pExcite, i, 0), 0, 1.2);
      const tBurst = clamp(paramAt(pBurst, i, 0), 0, 1.5);
      const tApplause = clamp(paramAt(pApplause, i, 0), 0, 1.2);
      const tHorn = clamp(paramAt(pHorn, i, 0), 0, 1.2);
      const tProx = clamp(paramAt(pProx, i, 0.7), 0, 1);
      const tPan = clamp(paramAt(pPan, i, 0), -1, 1);
      const tCockpit = clamp(paramAt(pCockpit, i, 0), 0, 1);
      const tDoppler = clamp(paramAt(pDoppler, i, 1), 0.88, 1.12);

      this.smExcite += (tExcite - this.smExcite) * smCoeff;
      this.smBurst += (tBurst - this.smBurst) * (tBurst > this.smBurst ? burstAtkCoeff : burstRelCoeff);
      this.smApplause += (tApplause - this.smApplause) * smCoeff;
      this.smProx += (tProx - this.smProx) * smCoeff;
      this.smPan += (tPan - this.smPan) * smCoeff;
      this.smCockpit += (tCockpit - this.smCockpit) * smCoeff;
      this.smDoppler += (tDoppler - this.smDoppler) * smCoeff;

      // Rising-edge trigger for distant celebratory air-horn blast (only when horn > 0.15)
      if (tHorn > 0.15 && this.hornPrevTrigger <= 0.15 && this.hornEnv < 0.08) {
        this.hornEnv = clamp(tHorn, 0.25, 1.0);
        this.hornAge = 0;
        this.hornDur = 0.56 + this._randU() * 0.22;
        const hp = clamp(this.smPan * 0.6 + (this._randU() * 2 - 1) * 0.35, -0.85, 0.85);
        const ha = (hp + 1) * 0.25 * Math.PI;
        this.hornPanL = Math.cos(ha);
        this.hornPanR = Math.sin(ha);
      }
      this.hornPrevTrigger = tHorn;

      const energy = clamp(this.smExcite * 0.78 + this.smBurst * 1.05, 0, 1.45);
      const clapDrive = clamp(this.smApplause * 0.92 + this.smBurst * 0.85 + Math.max(0, this.smExcite - 0.18) * 0.42, 0, 1.35);

      // Update formant & occlusion filters every 32 samples (~0.67 ms at 48 kHz)
      if ((this.ctrlCounter++ & 31) === 0) {
        this._updateFilters(energy, this.smCockpit, this.smDoppler, this.smProx);
      }

      // 1. Decorrelated SR-invariant stereo breath noise + deeply FM-smeared 12-voice human vocal chorus
      const wL = this._randL() * this.srScale;
      const wR = this._randR() * this.srScale;
      const pinkL = this._pinkL(wL);
      const pinkR = this._pinkR(wR);

      let vocalL = 0;
      let vocalR = 0;
      if (energy > 0.002) {
        const dp = this.smDoppler;
        const pitchLift = 1 + 0.10 * Math.min(1, energy);
        for (let v = 0; v < VOICE_BASE_HZ.length; v++) {
          // Wide band-limited random FM (±52%) dissolves individual strands into a natural stadium crowd
          const noise = (v & 1) === 0 ? wL : wR;
          this.vJit[v] += (noise * 0.56 - this.vJit[v]) * jitCoeff;
          const hz = VOICE_BASE_HZ[v] * dp * pitchLift * (1 + this.vJit[v]);
          let ph = this.vPhase[v] + hz * dt;
          if (ph >= 1) ph -= 1;
          if (ph < 0) ph += 1;
          this.vPhase[v] = ph;
          const glottal = (
            Math.sin(TWO_PI * ph) * 0.68
            + Math.sin(TWO_PI * ph * 2.005) * 0.26
            + Math.sin(TWO_PI * ph * 3.01) * 0.08
          ) * 0.125;
          if ((v & 1) === 0) {
            vocalL += glottal;
            vocalR += glottal * 0.28;
          } else {
            vocalR += glottal;
            vocalL += glottal * 0.28;
          }
        }
      }

      // Rich vocal roar bed: smooth human vocal-chord chorus supported by warm breath (no ocean surf, no buzz!)
      const exciteL = (pinkL * 0.68 + vocalL * 1.10) * energy;
      const exciteR = (pinkR * 0.68 + vocalR * 1.10) * energy;

      // Slow living crowd-wave swell LFOs (grandstand sections rising & breathing independently)
      this.lfoL0 = (this.lfoL0 + 0.37 * dt) % 1;
      this.lfoL1 = (this.lfoL1 + 0.83 * dt) % 1;
      this.lfoL2 = (this.lfoL2 + 1.49 * dt) % 1;
      this.lfoR0 = (this.lfoR0 + 0.41 * dt) % 1;
      this.lfoR1 = (this.lfoR1 + 0.79 * dt) % 1;
      this.lfoR2 = (this.lfoR2 + 1.63 * dt) % 1;

      const waveL = 0.84
        + 0.11 * Math.sin(TWO_PI * this.lfoL0)
        + 0.07 * Math.sin(TWO_PI * this.lfoL1)
        + 0.04 * Math.sin(TWO_PI * this.lfoL2);
      const waveR = 0.84
        + 0.11 * Math.sin(TWO_PI * this.lfoR0)
        + 0.07 * Math.sin(TWO_PI * this.lfoR1)
        + 0.04 * Math.sin(TWO_PI * this.lfoR2);

      // Vocal-tract formant weights shift upward with excitement (warm murmur -> thunderous bright roar!)
      const bright = clamp(energy * 0.88, 0, 1);
      const wF0 = 1.15 - 0.15 * bright;
      const wF1 = 1.65 + 0.55 * bright;
      const wF2 = 0.72 + 1.15 * bright;
      const wF3 = 0.18 + 0.36 * bright;

      let roarL = (
        this.formL[0].tick(exciteL) * wF0 +
        this.formL[1].tick(exciteL) * wF1 +
        this.formL[2].tick(exciteL) * wF2 +
        this.formL[3].tick(exciteL) * wF3
      ) * waveL * 0.68;

      let roarR = (
        this.formR[0].tick(exciteR) * wF0 +
        this.formR[1].tick(exciteR) * wF1 +
        this.formR[2].tick(exciteR) * wF2 +
        this.formR[3].tick(exciteR) * wF3
      ) * waveR * 0.68;

      // 2. Non-periodic stadium floor & concrete bowl low-end rumble on big cheers
      if (energy > 0.32) {
        const rumble = this.stompFlt.tick((pinkL + pinkR) * 0.65 * (energy - 0.32)) * 0.42;
        roarL += rumble;
        roarR += rumble;
      } else {
        this.stompFlt.tick(0);
      }

      // 3. Dense stadium hand-clap & applause wall (24 overlapping voices -> smooth massive crowd applause)
      if (clapDrive > 0.03) {
        const clapsPerSec = 24 + 195 * clapDrive;
        this.clapAcc += clapsPerSec * dt;
        if (this.clapAcc >= 1) {
          this.clapAcc -= 1;
          if (this._randU() < 0.90) this._spawnClap(this.smPan);
        }
      }
      let clapL = 0;
      let clapR = 0;
      for (let c = 0; c < CLAP_POOL; c++) {
        let env = this.clapEnv[c];
        if (this.clapDelay[c] > 0) {
          this.clapDelay[c]--;
          if (this.clapDelay[c] === 0 && this.clapEcho[c] > env) {
            env = this.clapEcho[c];
            this.clapEcho[c] = 0;
          }
        }
        if (env > 0.0008) {
          const exc = ((c & 1) === 0 ? wL : wR) * env;
          const s = this.clapFlt[c].tick(exc) * 0.42;
          clapL += s * this.clapPanL[c];
          clapR += s * this.clapPanR[c];
          this.clapEnv[c] = env * this.clapDecay[c];
        } else {
          this.clapEnv[c] = 0;
        }
      }
      const clapGain = 0.38 + 0.56 * Math.min(1, clapDrive);
      roarL += clapL * clapGain;
      roarR += clapR * clapGain;

      // 4. Distant human cheer / "wooo!" soloist swells (tucked organically inside stadium reverb)
      if (energy > 0.34) {
        const soloRate = 2.0 + 7.5 * (energy - 0.34);
        this.soloAcc += soloRate * dt;
        if (this.soloAcc >= 1) {
          this.soloAcc -= 1;
          if (this._randU() < 0.72) this._spawnSolo(this.smPan, energy);
        }
      }
      let soloL = 0;
      let soloR = 0;
      for (let k = 0; k < SOLO_POOL; k++) {
        const sEnv = this.soloEnv[k];
        if (sEnv <= 0) continue;
        const age = this.soloAge[k];
        const dur = this.soloDur[k];
        if (age >= dur) {
          this.soloEnv[k] = 0;
          continue;
        }
        this.soloAge[k] = age + dt;
        const u = age / dur;
        const win = Math.sin(u * Math.PI);
        const shape = win * win;
        const pitchArc = Math.sin(Math.min(1, u * 1.25) * Math.PI);
        const vib = 1 + 0.022 * Math.sin(TWO_PI * this.soloVib[k] * age);
        const hz = (this.soloBaseHz[k] + (this.soloPeakHz[k] - this.soloBaseHz[k]) * pitchArc) * vib * this.smDoppler;
        let ph = this.soloPhase[k] + hz * dt;
        if (ph >= 1) ph -= 1;
        this.soloPhase[k] = ph;
        const raw = (Math.sin(TWO_PI * ph) * 0.45 + Math.sin(TWO_PI * ph * 2) * 0.20 + ((k & 1) === 0 ? wL : wR) * 0.55) * shape * sEnv;
        const filt = this.soloFlt[k].tick(raw) * 0.26;
        soloL += filt * this.soloPanL[k];
        soloR += filt * this.soloPanR[k];
      }
      roarL += soloL;
      roarR += soloR;

      // 5. Distant motorsport grandstand dual-reed air-horn double-toot (major triumph accent only)
      if (this.hornEnv > 0.001) {
        const age = this.hornAge;
        const dur = this.hornDur;
        if (age >= dur) {
          this.hornEnv = 0;
        } else {
          this.hornAge = age + dt;
          const u = age / dur;
          // Crisp celebratory double-toot envelope ("BAAA-BAAAAA!")
          const pulse = u < 0.26
            ? Math.min(1, u / 0.04) * Math.min(1, (0.26 - u) / 0.05)
            : u < 0.34
              ? 0.08
              : Math.min(1, (u - 0.34) / 0.05) * (u > 0.78 ? (1 - u) / 0.22 : 1);
          const sag = 1 - 0.022 * Math.max(0, (u - 0.70) / 0.30);
          const f1 = 494 * sag * this.smDoppler;
          const f2 = 622 * sag * this.smDoppler;
          this.hornPh1 = (this.hornPh1 + f1 * dt) % 1;
          this.hornPh2 = (this.hornPh2 + f2 * dt) % 1;
          const reed = Math.tanh(((this.hornPh1 * 2 - 1) * 0.55 + (this.hornPh2 * 2 - 1) * 0.50) * 1.55);
          const hornSig = this.hornLp.tick(reed * pulse * this.hornEnv) * 0.14;
          roarL += hornSig * this.hornPanL;
          roarR += hornSig * this.hornPanR;
        }
      }

      // 5b. Negative / surprise reaction layers (gasp, dismay, panic, chant) — skipped entirely at rest
      const tGasp = clamp(paramAt(pGasp, i, 0), 0, 1.5);
      const tDismay = clamp(paramAt(pDismay, i, 0), 0, 1.5);
      const tPanic = clamp(paramAt(pPanic, i, 0), 0, 1.5);
      const tChant = clamp(paramAt(pChant, i, 0), 0, 1.2);
      if (this.rxLive || tGasp > 1e-4 || tDismay > 1e-4 || tPanic > 1e-4 || tChant > 1e-4) {
        this._renderReactions(tGasp, tDismay, tPanic, tChant, wL, wR, pinkL, pinkR);
        roarL += this.rxOutL;
        roarR += this.rxOutR;
      }

      // 6. Grandstand spatial balance (directional bias while preserving wide stereo canopy)
      const pBias = this.smPan * 0.42;
      const panGainL = Math.sqrt(clamp(1 - pBias, 0.25, 1.45));
      const panGainR = Math.sqrt(clamp(1 + pBias, 0.25, 1.45));
      const dryL = roarL * panGainL;
      const dryR = roarR * panGainR;

      // 7. Open-air stadium canopy reflections (cross-coupled stereo slapback with ~2.6 kHz warm air damping)
      const r1 = (this.delW - tap1 + delLen) % delLen;
      const r2 = (this.delW - tap2 + delLen) % delLen;
      const r3 = (this.delW - tap3 + delLen) % delLen;
      const wetL = delBufR[r1] * 0.22 + delBufL[r2] * 0.16 + delBufR[r3] * 0.11;
      const wetR = delBufL[r1] * 0.22 + delBufR[r2] * 0.16 + delBufL[r3] * 0.11;
      this.canopyLpL += (wetL - this.canopyLpL) * this.canopyLpA;
      this.canopyLpR += (wetR - this.canopyLpR) * this.canopyLpA;
      delBufL[this.delW] = dryL + this.canopyLpL * 0.28;
      delBufR[this.delW] = dryR + this.canopyLpR * 0.28;
      this.delW = (this.delW + 1) % delLen;

      // 8. Distance attenuation + cockpit helmet occlusion + warm ~+2.5 dB presence lift inside soft ceiling (< 0.92)
      const distGain = 0.28 + 0.72 * this.smProx;
      const cockGain = 1 - 0.36 * this.smCockpit;
      const scale = distGain * cockGain;

      const sL = this.airLpL.tick((dryL * 0.82 + wetL * 0.52) * scale);
      const sR = this.airLpR.tick((dryR * 0.82 + wetR * 0.52) * scale);

      // SR-invariant 1-pole DC blocker (fc = 18 Hz) + transparent saturation ceiling (strictly < 0.88 < 0.92)
      const dcL = sL - this.dcXL + this.dcR * this.dcYL;
      this.dcXL = sL; this.dcYL = dcL;
      const dcR = sR - this.dcXR + this.dcR * this.dcYR;
      this.dcXR = sR; this.dcYR = dcR;

      const finL = Math.tanh(dcL * 1.46) * 0.88;
      const finR = Math.tanh(dcR * 1.46) * 0.88;

      const absMax = Math.max(Math.abs(finL), Math.abs(finR));
      if (absMax > blockPeak) blockPeak = absMax;

      if (mono) {
        outL[i] = 0.5 * (finL + finR);
      } else {
        outL[i] = finL;
        outR[i] = finR;
      }
    }

    // Return to exact 0.0 quiescence once input & stadium reflections decay completely
    if (blockPeak < 1e-5 && this.smExcite < 1e-4 && this.smBurst < 1e-4 && this.smApplause < 1e-4 && this.hornEnv <= 0 && !this.rxLive) {
      this.quietSamples += n;
      if (this.quietSamples >= Math.round(sr * 0.18)) {
        this.active = false;
        this.quietSamples = 0;
        this.delBufL.fill(0);
        this.delBufR.fill(0);
        this.canopyLpL = 0;
        this.canopyLpR = 0;
      }
    } else {
      this.quietSamples = 0;
    }
  }
}

if (typeof AudioWorkletProcessor !== "undefined" && typeof registerProcessor !== "undefined") {
  class CrowdCheerProcessor extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        { name: "excite",    defaultValue: 0, minValue: 0, maxValue: 1.2, automationRate: "a-rate" },
        { name: "burst",     defaultValue: 0, minValue: 0, maxValue: 1.5, automationRate: "a-rate" },
        { name: "applause",  defaultValue: 0, minValue: 0, maxValue: 1.2, automationRate: "a-rate" },
        { name: "horn",      defaultValue: 0, minValue: 0, maxValue: 1.2, automationRate: "a-rate" },
        { name: "proximity", defaultValue: 0.7, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "pan",       defaultValue: 0, minValue: -1, maxValue: 1, automationRate: "k-rate" },
        { name: "cockpit",   defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" },
        { name: "doppler",   defaultValue: 1, minValue: 0.88, maxValue: 1.12, automationRate: "k-rate" },
        { name: "gasp",      defaultValue: 0, minValue: 0, maxValue: 1.5, automationRate: "a-rate" },
        { name: "dismay",    defaultValue: 0, minValue: 0, maxValue: 1.5, automationRate: "a-rate" },
        { name: "panic",     defaultValue: 0, minValue: 0, maxValue: 1.5, automationRate: "a-rate" },
        { name: "chant",     defaultValue: 0, minValue: 0, maxValue: 1.2, automationRate: "a-rate" },
      ];
    }
    constructor() {
      super();
      this.synth = new CrowdCheerSynth(sampleRate);
    }
    process(_inputs, outputs, parameters) {
      const out = outputs[0];
      if (!out || out.length === 0) return true;
      const outL = out[0];
      const outR = out.length > 1 ? out[1] : outL;
      this.synth.render(outL, outR, parameters);
      return true;
    }
  }
  registerProcessor("ar01-crowd", CrowdCheerProcessor);
}
