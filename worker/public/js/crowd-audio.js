// Real-time procedural stadium crowd cheer & grandstand atmosphere DSP.
// Runs in AudioWorklets ("ar01-crowd", "ar01-crowd-places") and standalone JS (fallback & tests).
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
//      - chant:  a stand clapping together, "clap, clap, clap, HEY!": twenty pairs of hands and six throats,
//                each a little early or late, in a tempo that nobody holds quite steady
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
const SOLO_POOL = 14;
// Reaction-layer voice registers (rounded "ooh" gasp, lower "aww" groan, chant chord)
const GASP_HZ = new Float32Array([196, 221, 246, 263, 295, 331]);
const DISMAY_HZ = new Float32Array([139, 156, 175, 197, 221, 248]);
const CHANT_VOX_HZ = new Float32Array([131, 158, 181, 226, 263, 317]);
const SCREAM_POOL = 6;
const CHANT_BEAT_HZ = 2.05; // about 123 claps a minute
const CHANT_HANDS = 20;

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

    // The stand that claps together: every pair of hands has its place, its sound and its habit of coming early or late
    this.chPhase = 0.985;
    this.chBeat = 3;
    this.chTempo = 1;
    this.chWait = new Int32Array(CHANT_HANDS);
    this.chEnv = new Float32Array(CHANT_HANDS);
    this.chDec = new Float32Array(CHANT_HANDS);
    this.chLag = new Float32Array(CHANT_HANDS);
    this.chPanL = new Float32Array(CHANT_HANDS);
    this.chPanR = new Float32Array(CHANT_HANDS);
    this.chFlt = Array.from({ length: CHANT_HANDS }, () => new Biquad());
    for (let k = 0; k < CHANT_HANDS; k++) {
      const u = (k * 0.6180339) % 1, w = (k * 0.7548777 + 0.31) % 1, a = (0.08 + 0.84 * w) * 0.5 * Math.PI;
      this.chLag[k] = 0.050 + 0.055 * (u - 0.35);
      this.chDec[k] = Math.exp(-1 / ((0.010 + 0.010 * w) * sr));
      this.chPanL[k] = Math.cos(a);
      this.chPanR[k] = Math.sin(a);
      this.chFlt[k].setBandpass(880 + 1500 * ((u + w) % 1), 1.0 + 0.7 * w, sr);
    }
    this.chLive = 0;
    this.chVoxWait = new Int32Array(CHANT_VOX_HZ.length);
    this.chVoxLvl = new Float32Array(CHANT_VOX_HZ.length);
    this.chVoxAtk = new Float32Array(CHANT_VOX_HZ.length);
    this.chVoxDec = new Float32Array(CHANT_VOX_HZ.length);
    this.chVoxHz = new Float32Array(CHANT_VOX_HZ.length);
    this.kChVoxAtk = expCoeff(0.03, sr);
    this.kChVoxDec = Math.exp(-1 / (0.15 * sr));
    this.chVoxPh = new Float32Array(CHANT_VOX_HZ.length);
    this.chStompEnv = 0;
    this.chStompPh = 0;
    this.kChStompDec = Math.exp(-1 / (0.09 * sr));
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

    // ---- CHANT: a stand clapping together, "clap, clap, clap, HEY!"
    if (this.smChant > 0.002) {
      this.chPhase += CHANT_BEAT_HZ * this.chTempo * dt;
      if (this.chPhase >= 1) {
        this.chPhase -= 1;
        this.chBeat = (this.chBeat + 1) & 3;
        this.chTempo = 1 + 0.07 * (this._randU() - 0.5);
        const shout = this.chBeat === 3, loud = this.chBeat === 0 ? 1 : 0.85;
        for (let k = 0; k < CHANT_HANDS; k++) {
          if (this._randU() > (shout ? 0.45 : 0.86)) continue; // some shout instead, some miss it
          this.chWait[k] = Math.max(1, Math.round((this.chLag[k] + 0.030 * (this._randU() + this._randU() - 1)) * this.sr));
          this.chEnv[k] = -loud * (0.55 + 0.45 * this._randU()); // negative: still to come
        }
        this.chLive = 1;
        if (shout) {
          for (let k = 0; k < CHANT_VOX_HZ.length; k++) {
            this.chVoxWait[k] = Math.round((0.02 + 0.09 * this._randU()) * this.sr);
            this.chVoxLvl[k] = 0.6 + 0.4 * this._randU();
            this.chVoxHz[k] = CHANT_VOX_HZ[k] * (0.94 + 0.12 * this._randU());
            this.chVoxAtk[k] = 0;
            this.chVoxDec[k] = 1;
          }
        }
        if (this.chBeat === 0 || this.chBeat === 2) this.chStompEnv = 0.7 + 0.3 * this._randU();
      }
    }
    const chLvl = this.smChant;
    if (this.chLive > 0) {
      let live = 0;
      const cg = chLvl * 0.62;
      for (let k = 0; k < CHANT_HANDS; k++) {
        let e = this.chEnv[k];
        if (e === 0) continue;
        live = 1;
        if (e < 0) { if (--this.chWait[k] > 0) continue; e = -e; }
        const s = this.chFlt[k].tick(((k & 1) === 0 ? wL : wR) * e) * cg;
        outL += s * this.chPanL[k];
        outR += s * this.chPanR[k];
        e *= this.chDec[k];
        this.chEnv[k] = e > 1e-4 ? e : 0;
      }
      this.chLive = live;
    }
    let vox = 0, voxOn = false;
    for (let k = 0; k < CHANT_VOX_HZ.length; k++) {
      if (this.chVoxDec[k] <= 0) continue;
      voxOn = true;
      if (this.chVoxWait[k] > 0) { this.chVoxWait[k]--; continue; }
      const atk = this.chVoxAtk[k] += (1 - this.chVoxAtk[k]) * this.kChVoxAtk, dec = this.chVoxDec[k] *= this.kChVoxDec;
      if (dec < 1e-4) { this.chVoxDec[k] = 0; continue; }
      let ph = this.chVoxPh[k] + this.chVoxHz[k] * (0.82 + 0.22 * atk * dec) * dp * dt; // up into the shout, then falling
      if (ph >= 1) ph -= 1;
      this.chVoxPh[k] = ph;
      vox += (Math.sin(TWO_PI * ph) * 0.55 + Math.sin(TWO_PI * ph * 2) * 0.32 + Math.sin(TWO_PI * ph * 3) * 0.2 + Math.sin(TWO_PI * ph * 5) * 0.1) * atk * dec * this.chVoxLvl[k];
    }
    if (voxOn) {
      const breath = Math.abs(vox) * 0.5;
      const excL = (vox * 0.15 + pinkL * breath * 0.3) * chLvl;
      const excR = (vox * 0.15 + pinkR * breath * 0.3) * chLvl;
      outL += this.chVoxF1L.tick(excL) * 2.0 + this.chVoxF2L.tick(excL) * 1.5;
      outR += this.chVoxF1R.tick(excR) * 2.0 + this.chVoxF2R.tick(excR) * 1.5;
    }
    if (this.chStompEnv > 1e-4) {
      this.chStompPh = (this.chStompPh + 62 * dt) % 1;
      const st = Math.sin(TWO_PI * this.chStompPh) * this.chStompEnv * chLvl * 0.05;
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
      || this.chLive > 0 || voxOn || this.chStompEnv > 1e-4;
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

    // Distance air absorption + helmet/carbon-tub cockpit muffling (closed helmet rolls off >1.6 kHz)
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
    const baseHz = r1 < 0.04 ? 1500 + r2 * 700 : 330 + r1 * 420; // men and women shouting "wooo!", now and then a whistle
    this.soloBaseHz[idx] = baseHz;
    this.soloPeakHz[idx] = baseHz * (1.28 + r2 * 0.34);
    this.soloDur[idx] = 0.38 + r3 * 0.75;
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
      // Throats, not an engine: a cheering stand has little below 300 Hz and most of its sound around 1 kHz
      const wF0 = 1.1 - 0.75 * bright;
      const wF1 = 1.65 + 0.35 * bright;
      const wF2 = 0.72 + 1.75 * bright;
      const wF3 = 0.18 + 0.75 * bright;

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
        const rumble = this.stompFlt.tick((pinkL + pinkR) * 0.65 * (energy - 0.32)) * 0.1;
        roarL += rumble;
        roarR += rumble;
      } else {
        this.stompFlt.tick(0);
      }

      // A few people start, then nearby rows join at irregular intervals.
      if (clapDrive > 0.03) {
        const clapsPerSec = 3 + 118 * clapDrive * clapDrive;
        this.clapAcc += clapsPerSec * dt;
        if (this.clapAcc >= 1) {
          this.clapAcc -= .39 + 1.22 * this._randU();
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
      const clapGain = .83 + .48 * Math.min(1, clapDrive);
      roarL += clapL * clapGain;
      roarR += clapR * clapGain;

      // 4. Distant human cheer / "wooo!" soloist swells (tucked organically inside stadium reverb)
      if (energy > 0.34) {
        const soloRate = 3.0 + 16 * (energy - 0.34);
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
        const filt = this.soloFlt[k].tick(raw) * 0.36;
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

// ---------------------------------------------------------------------------------- voices from a place
//
// The synth above is the sea of a full grandstand, in stereo, from everywhere. What follows is the people you can
// point at: the stand you roll past, the bank, the camp behind the fence. A bank of made-up talk, laughter, gasps
// and screams is synthesised once, a little at a time, from a glottal pulse and a moving vocal tract. The places
// then play it as many people: every use has its own speed (so its own throat and age), start and strength.

const VOICE = Object.freeze({
  CHAT: 0, LAUGH: 1, WORRY: 2, SHOUT: 3, SCREAM: 4, OOH: 5, GASP: 6, AWW: 7, WOO: 8, CLAP: 9, WHISTLE: 10, PHEW: 11,
});
// [kind, 0 man 1 woman 2 child, seconds], in the order they are made: talk first, it is needed at once
const BANK = Object.freeze([
  [0, 0, 1.9], [0, 1, 1.8], [5, 1, 1.25], [6, 1, 0.62], [4, 1, 1.25], [9, 0, 0.075], [9, 1, 0.07], [0, 0, 2.1], [0, 1, 2.0],
  [2, 1, 1.6], [2, 0, 1.6], [4, 0, 1.1], [4, 1, 0.8], [5, 0, 1.3], [6, 0, 0.7], [9, 0, 0.08], [9, 1, 0.065], [1, 1, 1.15],
  [1, 0, 1.3], [0, 2, 1.7], [4, 2, 1.0], [4, 1, 1.45], [5, 1, 1.1], [7, 0, 1.4], [7, 1, 1.35], [8, 1, 1.1], [8, 0, 1.15],
  [9, 0, 0.07], [9, 1, 0.08], [2, 1, 1.5], [2, 0, 1.7], [3, 0, 0.7], [3, 1, 0.65], [4, 0, 1.3], [4, 1, 1.05], [5, 0, 1.2],
  [6, 1, 0.55], [0, 1, 1.8], [0, 0, 1.8], [1, 2, 1.0], [8, 2, 0.9], [8, 1, 1.25], [11, 0, 0.8], [11, 1, 0.75], [10, 0, 0.9],
  [10, 1, 0.8], [5, 1, 1.4], [4, 1, 1.6], [3, 0, 0.8], [7, 1, 1.2],
]);
// First three formants of a man's vowels: a e i o u uh ae aw
const VOWELS = Object.freeze([
  [730, 1090, 2440], [530, 1840, 2480], [290, 2250, 2980], [560, 850, 2400], [320, 860, 2240], [500, 1480, 2500], [660, 1720, 2410], [590, 900, 2450],
]);
const TRACT = Object.freeze([1, 1.17, 1.36]);
const PITCH = Object.freeze([118, 212, 292]);

class PlaceRng {
  constructor(seed) { this.s = seed >>> 0 || 1; }
  u() {
    let x = this.s;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.s = x >>> 0;
    return this.s / 4294967296;
  }
  r(a, b) { return a + (b - a) * this.u(); }
}

/** Makes the recordings nobody made. `step(n)` advances by n samples; `finish()` does all of it. */
export class VoiceBank {
  constructor(rate = 24000, seed = 0x6d2b79f5) {
    this.rate = rate;
    this.rng = new PlaceRng(seed);
    this.clips = BANK.map(([kind, who, sec]) => ({ kind, who, data: new Float32Array(Math.round(sec * rate)), ready: false }));
    this.byKind = Array.from({ length: 12 }, () => []);
    this.at = 0; this.pos = 0;
    this.f = [new Biquad(), new Biquad(), new Biquad(), new Biquad(), new Biquad()];
    this.syl = Array.from({ length: 16 }, () => ({ t0: 0, t1: 0, v: 0, v2: 0, c: 0, up: 1, amp: 1 }));
    this.nSyl = 0;
    this.F = new Float64Array(3);
    this.c = { f0: 120, av: 0, ah: 0, af: 0, rough: 0, press: 0.4 };
    this.ph = 0; this.am = 0; this.jit = 0; this.lp = 0; this.sine = 0; this.oAv = 0; this.oAh = 0; this.oAf = 0; this.fric = 3800;
    this.bend = 0; this.wantBend = 0; this.tear = 0; this.amHz = 60;
    this.done = false;
  }

  finish() { while (!this.done) this.step(4096); return this; }

  step(n) {
    while (n > 0 && !this.done) {
      const clip = this.clips[this.at];
      if (this.pos === 0) this._plan(clip);
      const m = Math.min(n, clip.data.length - this.pos);
      this._make(clip, this.pos, m);
      this.pos += m; n -= m;
      if (this.pos >= clip.data.length) {
        this._trim(clip);
        this.byKind[clip.kind].push(this.at);
        clip.ready = true;
        this.pos = 0;
        this.done = ++this.at >= this.clips.length;
      }
    }
  }

  _plan(clip) {
    const R = this.rng, dur = clip.data.length / this.rate, k = clip.kind;
    this.base = PITCH[clip.who] * R.r(0.88, 1.16);
    this.size = TRACT[clip.who] * R.r(0.95, 1.05);
    this.kindA = R.u(); this.kindB = R.u(); this.kindC = R.u();
    this.ph = 0; this.am = 0; this.lp = 0; this.sine = 0; this.oAv = this.oAh = this.oAf = 0; this.jit = 0;
    this.bend = 0; this.wantBend = 0; this.tear = 0;
    for (const f of this.f) f.reset();
    this.nSyl = 0;
    const v0 = VOWELS[k === VOICE.OOH || k === VOICE.WOO ? 4 : 5];
    for (let j = 0; j < 3; j++) this.F[j] = v0[j];
    if (k === VOICE.CHAT || k === VOICE.WORRY || k === VOICE.SHOUT || k === VOICE.LAUGH) {
      const slow = k === VOICE.WORRY ? 1.22 : 1;
      let t = 0.02;
      while (t < dur - 0.16 && this.nSyl < 16) {
        const s = this.syl[this.nSyl++];
        const len = k === VOICE.LAUGH ? R.r(0.175, 0.205) : R.r(0.12, 0.235) * slow;
        s.t0 = t; s.t1 = Math.min(dur - 0.05, t + len);
        s.v = k === VOICE.LAUGH ? (this.kindA < 0.5 ? 0 : 5) : (R.u() * 8) | 0;
        s.v2 = k === VOICE.LAUGH ? s.v : R.u() < 0.35 ? (R.u() * 8) | 0 : s.v;
        s.c = k === VOICE.LAUGH ? 4 : (R.u() * 4) | 0; // none, stop, hiss, hum, breath
        s.up = k === VOICE.LAUGH ? 1.5 - 0.075 * this.nSyl : k === VOICE.SHOUT ? R.r(1.75, 2.3) : 1 + R.r(-0.09, k === VOICE.WORRY ? 0.1 : 0.32);
        s.amp = k === VOICE.LAUGH ? Math.max(0.25, 1.05 - 0.13 * this.nSyl) : R.r(0.55, 1);
        t += len + (k !== VOICE.LAUGH && R.u() < 0.17 ? R.r(0.12, 0.3) : 0);
      }
    }
  }

  /** What the voice is doing at time t: pitch, buzz, breath, hiss, and where the tongue is heading. */
  _control(clip, t, dt) {
    const c = this.c, dur = clip.data.length / this.rate, k = t / dur, kind = clip.kind, F = this.F;
    let va = 5, vb = 5, mix = 0, glide = 0.026;
    c.av = 0; c.ah = 0; c.af = 0; c.rough = 0; c.press = 0.35;
    const rise = (a) => Math.min(1, t / a), out = (a) => clamp((dur - 0.012 - t) / a, 0, 1);
    switch (kind) {
      case VOICE.CHAT: case VOICE.WORRY: case VOICE.SHOUT: case VOICE.LAUGH: {
        let s = null;
        for (let i = 0; i < this.nSyl; i++) if (t >= this.syl[i].t0 && t < this.syl[i].t1) { s = this.syl[i]; break; }
        const fall = kind === VOICE.WORRY ? 1.02 - 0.06 * k : kind === VOICE.SHOUT ? 1.06 - 0.3 * k * k : 1.12 - 0.26 * k;
        if (!s) { c.f0 = this.base * fall; break; }
        const p = (t - s.t0) / (s.t1 - s.t0);
        va = s.v; vb = s.v2; mix = p;
        c.f0 = this.base * fall * (1 + (s.up - 1) * Math.sin(Math.PI * Math.min(1, 0.15 + p)));
        const lead = s.c === 0 ? 0.08 : s.c === 3 ? 0.22 : 0.3;
        const body = p < lead ? 0 : Math.sin(Math.PI * Math.pow((p - lead) / (1 - lead), 0.7));
        c.av = s.amp * Math.pow(Math.max(0, body), 0.55);
        if (p < lead) {
          if (s.c === 1) c.af = p > lead * 0.62 ? 0.36 * s.amp : 0;        // closed, then a small burst
          else if (s.c === 2) c.af = 0.2 * s.amp * Math.sin(Math.PI * p / lead);
          else if (s.c === 3) { c.av = 0.3 * s.amp; va = vb = 2; }
          else if (s.c === 4) c.ah = 0.9 * s.amp * Math.sin(Math.PI * p / lead);
        }
        if (kind === VOICE.WORRY) { c.ah += 0.32 * c.av; c.av *= 0.72; c.press = 0.2; }
        if (kind === VOICE.SHOUT) { c.press = 0.85; c.rough = 0.12; }
        if (kind === VOICE.LAUGH) { c.ah += 0.2 * c.av; c.press = 0.5; }
        break;
      }
      case VOICE.SCREAM: { // open mouth, far above the speaking voice, the cords half out of control
        const top = clip.who === 0 ? 560 + 260 * this.kindA : 880 + 520 * this.kindA;
        const shape = this.kindB < 0.4 ? (t < 0.09 ? 0.72 + 3.1 * t : 1 - 0.3 * Math.pow(k, 1.7))   // jumps up, sags
          : this.kindB < 0.75 ? 0.8 + 0.26 * Math.sin(Math.PI * Math.pow(k, 0.8))                   // swells over the top
            : (k < 0.42 ? 0.86 + 0.2 * k : 1.08 - 0.42 * (k - 0.42));                             // breaks, tries again
        // The pitch wanders, and now and then the cords drop to half speed: the tearing edge of a real scream
        const R = this.rng;
        if (R.u() < dt * 7) this.wantBend = R.r(-0.13, 0.12);
        this.bend += (this.wantBend - this.bend) * (1 - Math.exp(-dt / 0.06));
        if (this.tear > 0) this.tear -= dt; else if (t > 0.12 && R.u() < dt * 2.2 * this.kindC) this.tear = R.r(0.05, 0.16);
        c.f0 = top * shape * (1 + this.bend + 0.012 * Math.sin(t * TWO_PI * (5 + 2 * this.kindC))) * (this.tear > 0 ? 0.5 : 1);
        const gap = this.kindB >= 0.75 && k > 0.38 && k < 0.45 ? 0.12 : 1;
        c.av = Math.pow(rise(0.045), 0.7) * Math.pow(out(0.12 + 0.35 * this.kindC), 0.8) * gap;
        c.ah = 0.28 * c.av; c.rough = 0.25 + 0.5 * this.kindC * Math.min(1, t / 0.2) + (this.tear > 0 ? 0.25 : 0); c.press = 0.95;
        va = 0; vb = 6; mix = k; glide = 0.05;
        break;
      }
      case VOICE.OOH: // round lips, sliding down
        c.f0 = this.base * (1.28 + 0.16 * this.kindA) * (t < 0.12 ? 0.86 + 1.15 * t : 1 - 0.36 * Math.pow(k, 1.3));
        c.av = Math.pow(rise(0.075), 1.2) * Math.pow(1 - k, 0.75); c.ah = 0.16 * c.av;
        va = 4; vb = 3; mix = Math.min(1, k * 1.6); glide = 0.07;
        break;
      case VOICE.AWW:
        c.f0 = this.base * (1.12 + 0.1 * this.kindA) * (1 - 0.34 * k);
        c.av = Math.pow(rise(0.1), 1.2) * Math.pow(1 - k, 0.8); c.ah = 0.14 * c.av;
        va = 7; vb = 3; mix = k; glide = 0.08;
        break;
      case VOICE.GASP: { // air rushing in: swells and is cut off
        const e = Math.pow(k, 0.6) * out(0.05);
        c.f0 = this.base * 2.1; c.ah = 1.1 * e; c.af = 0.22 * e; c.av = 0.12 * e * (this.kindA > 0.5 ? 1 : 0);
        va = 5; vb = 0; mix = k; glide = 0.05;
        break;
      }
      case VOICE.WOO:
        c.f0 = this.base * (1.7 + 0.75 * Math.sin(Math.PI * Math.pow(k, 0.62)));
        c.av = Math.pow(rise(0.07), 1.1) * Math.pow(out(0.4), 0.8); c.ah = 0.12 * c.av; c.press = 0.65; c.rough = 0.08;
        va = 4; vb = this.kindA < 0.5 ? 4 : 0; mix = k; glide = 0.07;
        break;
      case VOICE.PHEW:
        c.f0 = this.base; c.ah = 0.95 * rise(0.03) * Math.pow(1 - k, 1.5); c.af = 0.2 * c.ah;
        va = 5; vb = 4; mix = Math.min(1, k * 1.8); glide = 0.06;
        break;
    }
    const a = 1 - Math.exp(-dt / glide), A = VOWELS[va], B = VOWELS[vb];
    for (let j = 0; j < 3; j++) F[j] += (A[j] + (B[j] - A[j]) * clamp(mix, 0, 1) - F[j]) * a;
  }

  _make(clip, from, n) {
    const sr = this.rate, R = this.rng, d = clip.data, c = this.c;
    if (clip.kind === VOICE.CLAP || clip.kind === VOICE.WHISTLE) { this._simple(clip, from, n); return; }
    const H = 32, dt = H / sr;
    for (let i = from; i < from + n;) {
      const hop = Math.min(from + n - i, H - (i % H));
      if (i % H === 0) {
        this._control(clip, i / sr, dt);
        this.jit += (R.u() * 2 - 1 - this.jit) * 0.35;
        const s = this.size, open = clip.kind === VOICE.SCREAM ? 1.3 : 1;
        this.f[0].setBandpass(this.F[0] * s * open, clip.kind === VOICE.SCREAM ? 3 : 5, sr);
        this.f[1].setBandpass(this.F[1] * s, 8, sr); this.f[2].setBandpass(this.F[2] * s, 10, sr);
        this.f[3].setBandpass(Math.min(sr * 0.42, 3500 * s), 9, sr);
        if (i === 0) this.fric = R.r(3000, 6800);
        this.f[4].setBandpass(Math.min(sr * 0.42, this.fric), 1.1, sr);
        this.amHz = R.r(38, 82);
      }
      const step = (c.f0 * (1 + this.jit * (0.012 + 0.035 * c.rough))) / sr;
      const b = 0.25 + 0.6 * c.press, bite = clip.kind === VOICE.SCREAM ? 1.9 : 1;
      const cut = 0.1 + 0.85 * c.press; // a pressed voice closes its cords hard: brighter
      for (let j = 0; j < hop; j++, i++) {
        this.ph += step; if (this.ph >= 1) this.ph -= 1;
        this.am += this.amHz / sr; if (this.am >= 1) this.am -= 1;
        const p = this.ph;
        const g = p < 0.4 ? Math.sin(Math.PI * p / 0.4) * 0.5 : p < 0.56 ? -1.25 * Math.sin(Math.PI * (p - 0.4) / 0.32) : 0;
        this.lp += (g - this.lp) * cut;
        const w = R.u() * 2 - 1;
        this.oAv += (c.av - this.oAv) * 0.01; this.oAh += (c.ah - this.oAh) * 0.01; this.oAf += (c.af - this.oAf) * 0.02;
        const rough = 1 - c.rough * (0.5 + 0.5 * Math.sin(TWO_PI * this.am) + 0.35 * w * w);
        const x = this.lp * this.oAv * rough + w * 0.22 * this.oAh;
        d[i] = this.f[0].tick(x) - this.f[1].tick(x) * (0.55 + 0.35 * b) + this.f[2].tick(x) * (0.24 + 0.5 * b) * bite
          - this.f[3].tick(x) * (0.1 + 0.42 * b) + this.f[4].tick(w) * 0.5 * this.oAf;
      }
    }
  }

  _simple(clip, from, n) {
    const sr = this.rate, R = this.rng, d = clip.data;
    if (from === 0) {
      this.f[0].setBandpass((clip.who ? 1350 : 930) * (0.85 + 0.35 * this.kindA), 1.8, sr);
      this.f[1].setBandpass(3100 * (0.85 + 0.35 * this.kindB), 0.9, sr);
    }
    for (let i = from; i < from + n; i++) {
      const t = i / sr, w = R.u() * 2 - 1;
      if (clip.kind === VOICE.CLAP) { // palms, then the air under them
        const e = Math.min(1, t / 0.0006) * Math.exp(-t / 0.0075);
        d[i] = (this.f[0].tick(w) * 1.5 + this.f[1].tick(w) * 0.8 * Math.exp(-t / 0.003)) * e;
      } else { // two fingers: up, over and away
        const k = i / d.length, up = k < 0.35 ? k / 0.35 : 1;
        const hz = 1500 + 1250 * this.kindA + 900 * Math.sin(Math.PI * 0.5 * up) - (k > 0.35 ? 700 * Math.pow((k - 0.35) / 0.65, 1.4) : 0);
        this.sine += (TWO_PI * hz) / sr; if (this.sine > TWO_PI) this.sine -= TWO_PI;
        const e = Math.min(1, t / 0.03) * Math.min(1, (1 - k) / 0.2);
        d[i] = (Math.sin(this.sine) * (1 + 0.12 * w) + 0.06 * w) * e;
      }
    }
  }

  /** Same loudness for every clip, and silence at both ends. */
  _trim(clip) {
    const d = clip.data, edge = Math.min(48, d.length >> 2);
    let e = 0, peak = 1e-6;
    for (let i = 0; i < d.length; i++) { e += d[i] * d[i]; const a = Math.abs(d[i]); if (a > peak) peak = a; }
    const g = Math.min(0.17 / Math.sqrt(e / d.length + 1e-12), 0.95 / peak);
    for (let i = 0; i < d.length; i++) d[i] *= g * Math.min(1, i / edge, (d.length - 1 - i) / edge);
  }
}

export const PLACE_VOICES = 4;
const PLACE_GRAINS = 88;
const PLACE_CHUNK = 64;
/** Things a place can do all at once, in the order of their numbers. */
export const PLACE_EVENTS = Object.freeze(["ooh", "gasp", "scream", "aww", "cheer", "relief", "shout"]);

/** Up to four places full of people, each a mono signal. */
export class CrowdPlacesSynth {
  constructor(sampleRate = 48000, seed = 0x3ade68b1) {
    const sr = this.sr = sampleRate >= 8000 && sampleRate <= 192000 ? sampleRate : 48000;
    this.half = sr > 30000 ? sr / 2 : sr; // speech needs no more bandwidth than this
    this.bank = new VoiceBank(this.half);
    this.rng = new PlaceRng(seed);
    this.clock = 0;
    const G = PLACE_GRAINS;
    this.gOn = new Uint8Array(G); this.gZone = new Uint8Array(G); this.gClip = new Uint8Array(G); this.gTalk = new Uint8Array(G);
    this.gPos = new Float64Array(G); this.gRate = new Float64Array(G); this.gAmp = new Float64Array(G);
    this.gEnv = new Float64Array(G); this.gUp = new Float64Array(G); this.gStop = new Uint8Array(G); this.gWait = new Int32Array(G);
    this.live = 0; this.cur = 0;
    this.last = new Int16Array(12).fill(-1); this.last2 = new Int16Array(12).fill(-1);
    this.zones = Array.from({ length: PLACE_VOICES }, () => ({
      size: 0, camp: false, murmur: 0, worry: 0, clap: 0, cheer: 0, cut: 12000, talk: 0, nextTalk: 0, nextClap: 0, nextCheer: 0, gulp: 0, gulpIn: 0, lp: 0, lp2: 0, hot: 0,
    }));
    this.buf = Array.from({ length: PLACE_VOICES }, () => new Float64Array(PLACE_CHUNK));
  }

  /** A slot now stands for another place. Whoever is still talking there fades within 50 ms. */
  setZone(z, size, camp) {
    const o = this.zones[z];
    if (!o) return;
    for (let i = 0; i < PLACE_GRAINS; i++) if (this.gOn[i] && this.gZone[i] === z) this.gStop[i] = 1;
    o.size = clamp(safeNum(size), 0, 400); o.camp = !!camp;
    o.nextTalk = 0.1; o.nextClap = 0; o.nextCheer = 0.3; o.gulp = 0;
  }

  setMood(z, murmur, worry, clap, cheer, cut) {
    const o = this.zones[z];
    o.murmur = clamp(safeNum(murmur), 0, 1); o.worry = clamp(safeNum(worry), 0, 1); o.clap = clamp(safeNum(clap), 0, 1.2);
    o.cheer = clamp(safeNum(cheer), 0, 1.2); o.cut = clamp(safeNum(cut, 12000), 300, 16000);
  }

  _grain(z, kind, amp, wait, rate, from = 0, talk = 0) {
    const have = this.bank.byKind[kind], R = this.rng;
    if (!have.length || !(amp > 1e-3)) return false;
    let i = this.cur, tries = PLACE_GRAINS;
    while (this.gOn[i] && tries-- > 0) i = (i + 1) % PLACE_GRAINS;
    if (this.gOn[i]) return false;
    this.cur = (i + 1) % PLACE_GRAINS;
    // Not the clip that was just used, nor the one before
    let clip = have[(R.u() * have.length) | 0];
    for (let k = 0; k < 4 && have.length > 2 && (clip === this.last[kind] || clip === this.last2[kind]); k++) clip = have[(R.u() * have.length) | 0];
    this.last2[kind] = this.last[kind]; this.last[kind] = clip;
    this.gOn[i] = 1; this.live++;
    this.gZone[i] = z; this.gClip[i] = clip; this.gTalk[i] = talk; this.gStop[i] = 0;
    this.gPos[i] = from * this.bank.clips[clip].data.length;
    this.gRate[i] = (rate * this.half) / this.sr;
    this.gAmp[i] = amp; this.gEnv[i] = from > 0 ? 0 : 1; this.gUp[i] = 1 / (0.02 * this.sr);
    this.gWait[i] = Math.max(0, wait * this.sr) | 0;
    return true;
  }

  /** One shared moment: `amount` 0..1.4, `delay` in seconds. The number of throats follows the size of the place. */
  event(z, kind, amount, delay = 0) {
    const o = this.zones[z], R = this.rng;
    let a = clamp(safeNum(amount), 0, 1.4);
    if (!o || !(o.size > 0) || a < 0.04) return;
    const many = Math.sqrt(o.size); // 3 for a camp, 14 for a stand
    a *= 1.2;
    // A shock stops people in the middle of a sentence; it takes them a second or two to find words again
    if (kind <= 2 && a > 0.4) { o.gulp = Math.min(1, a); o.gulpIn = delay; }
    const each = (n, clip, amp, spread, lo, hi, skew = 1) => {
      for (let i = 0; i < n; i++) this._grain(z, clip, amp * R.r(0.45, 1), delay + spread * Math.pow(R.u(), skew), R.r(lo, hi));
    };
    const n = (lo, hi) => Math.round(clamp(lo + many * a * 0.95, lo, hi));
    switch (PLACE_EVENTS[kind]) {
      case "ooh": each(n(2, 15), VOICE.OOH, 0.42 * a, 0.2, 0.82, 1.22); break;
      case "gasp": each(n(2, 11), VOICE.GASP, 0.4 * a, 0.11, 0.85, 1.2); each(n(1, 6), VOICE.OOH, 0.26 * a, 0.25, 0.85, 1.2); break;
      case "scream": // the first few at once, more as people see it, the last ones late
        each(n(1, 5), VOICE.SCREAM, 0.6 * a, 0.22, 0.8, 1.24);
        each(n(1, 8), VOICE.SCREAM, 0.42 * a, 2.6 * a, 0.76, 1.28, 1.5);
        each(n(1, 5), VOICE.SHOUT, 0.36 * a, 2.2, 0.85, 1.2);
        break;
      case "aww": each(n(2, 13), VOICE.AWW, 0.4 * a, 0.28, 0.82, 1.2); break;
      case "cheer": each(n(1, 10), VOICE.WOO, 0.4 * a, 0.9, 0.82, 1.24); each(n(1, 5), VOICE.SHOUT, 0.3 * a, 1.1, 0.85, 1.2); if (R.u() < 0.6 * a) each(1, VOICE.WHISTLE, 0.22 * a, 1.5, 0.85, 1.15); break;
      case "relief": each(n(2, 10), VOICE.PHEW, 0.38 * a, 0.5, 0.85, 1.2); each(n(1, 5), VOICE.WOO, 0.24 * a, 1.6, 0.8, 1.15); break;
      case "shout": each(n(1, 3), VOICE.SHOUT, 0.4 * a, 0.8, 0.85, 1.2); break;
    }
  }

  get idle() {
    if (this.live > 0) return false;
    for (const o of this.zones) if (o.hot > 0 || (o.size > 0 && (o.murmur > 0.01 || o.clap > 0.01 || o.cheer > 0.01))) return false;
    return true;
  }

  _spawn(z, dt) {
    const o = this.zones[z], R = this.rng;
    if (!(o.size > 0)) return;
    if (o.gulp > 0 && (o.gulpIn -= dt) <= 0) {
      for (let i = 0; i < PLACE_GRAINS; i++) if (this.gOn[i] && this.gTalk[i] && this.gZone[i] === z && R.u() < 0.85 * o.gulp) this.gStop[i] = 1;
      o.nextTalk = 0.7 + 0.9 * o.gulp; o.gulp = 0;
    }
    // Conversations: as many as a real group that size has within earshot, never in step
    o.nextTalk -= dt;
    if (o.nextTalk <= 0 && o.murmur > 0.01) {
      const want = clamp(0.7 + Math.sqrt(o.size) * 0.78, 1, 11) * (0.35 + 0.65 * o.murmur);
      if (o.talk < want) {
        const worried = R.u() < o.worry * 0.92;
        const kind = worried ? VOICE.WORRY : R.u() < (o.camp ? 0.15 : 0.07) ? VOICE.LAUGH : VOICE.CHAT;
        const amp = 0.33 * Math.sqrt(o.murmur) * R.r(0.35, 1);
        const from = kind === VOICE.LAUGH ? 0 : R.r(0, 0.45);
        if (this._grain(z, kind, amp, 0, R.r(0.84, 1.18), from, 1)) o.talk++;
      }
      o.nextTalk = R.r(0.03, 0.5) * (o.camp ? 2.4 : 1) / (0.35 + o.murmur);
    }
    if (o.clap > 0.02) {
      const rate = clamp(o.size * 1.5, 6, 130) * Math.min(1, o.clap);
      o.nextClap -= dt;
      while (o.nextClap <= 0) {
        this._grain(z, VOICE.CLAP, 0.62 * Math.sqrt(o.clap) * R.r(0.3, 1), Math.max(0, o.nextClap + dt), R.r(0.78, 1.3));
        o.nextClap += -Math.log(1 - 0.999 * R.u()) / rate;
      }
    } else o.nextClap = 0;
    if (o.cheer > 0.05) {
      o.nextCheer -= dt;
      if (o.nextCheer <= 0) {
        this._grain(z, R.u() < 0.72 ? VOICE.WOO : R.u() < 0.7 ? VOICE.SHOUT : VOICE.WHISTLE, 0.32 * o.cheer * R.r(0.3, 1), 0, R.r(0.82, 1.24));
        o.nextCheer = -Math.log(1 - 0.999 * R.u()) / (0.6 + 0.035 * Math.min(200, o.size) * o.cheer);
      }
    }
  }

  /** outs[z] mono per place. */
  render(outs, n) {
    for (let done = 0; done < n;) {
      const m = Math.min(n - done, PLACE_CHUNK - (this.clock % PLACE_CHUNK));
      if (this.clock % PLACE_CHUNK === 0) {
        if (!this.bank.done) this.bank.step(PLACE_CHUNK * 3);
        for (let z = 0; z < PLACE_VOICES; z++) this._spawn(z, PLACE_CHUNK / this.sr);
      }
      for (let z = 0; z < PLACE_VOICES; z++) this.buf[z].fill(0, 0, m);
      const down = 1 / (0.05 * this.sr);
      for (let i = 0; i < PLACE_GRAINS; i++) {
        if (!this.gOn[i]) continue;
        let j = 0;
        if (this.gWait[i] > 0) {
          if (this.gStop[i]) { this._end(i); continue; }
          if (this.gWait[i] >= m) { this.gWait[i] -= m; continue; }
          j = this.gWait[i]; this.gWait[i] = 0;
        }
        const d = this.bank.clips[this.gClip[i]].data, b = this.buf[this.gZone[i]], rate = this.gRate[i], amp = this.gAmp[i], end = d.length - 1;
        let pos = this.gPos[i], env = this.gEnv[i];
        const stop = this.gStop[i] === 1, up = this.gUp[i];
        for (; j < m; j++) {
          const k = pos | 0;
          if (k >= end) break;
          if (stop) env -= down; else if (env < 1) env = Math.min(1, env + up);
          if (env <= 0) break;
          const f = pos - k;
          b[j] += (d[k] + (d[k + 1] - d[k]) * f) * amp * env;
          pos += rate;
        }
        this.gPos[i] = pos; this.gEnv[i] = env;
        if (j < m) this._end(i);
      }
      for (let z = 0; z < PLACE_VOICES; z++) {
        const o = this.zones[z], b = this.buf[z], out = outs[z], k = 1 - Math.exp((-TWO_PI * Math.min(o.cut, this.sr * 0.42)) / this.sr);
        let lp = o.lp, lp2 = o.lp2, peak = 0;
        for (let j = 0; j < m; j++) {
          lp += (b[j] - lp) * k; lp2 += (lp - lp2) * k;
          const y = lp2 / Math.sqrt(1 + lp2 * lp2);
          if (y > peak || -y > peak) peak = Math.abs(y);
          if (out) out[done + j] = y;
        }
        o.hot = peak > 1e-6 ? 8 : Math.max(0, o.hot - 1);
        if (o.hot === 0) { lp = 0; lp2 = 0; if (out && peak > 0) out.fill(0, done, done + m); }
        o.lp = lp; o.lp2 = lp2;
      }
      this.clock += m; done += m;
    }
  }

  _end(i) {
    this.gOn[i] = 0; this.live--;
    if (this.gTalk[i]) { const o = this.zones[this.gZone[i]]; if (o.talk > 0) o.talk--; }
  }

  clear() {
    for (let i = 0; i < PLACE_GRAINS; i++) if (this.gOn[i]) this.gStop[i] = 1;
  }
}

/** Where people stand, flattened from the zones of crowd-react's buildCrowdZones(). */
export function crowdPlaces(zones) {
  const list = [];
  for (const s of zones?.stands || []) {
    const area = 2 * s.halfL * Math.max(2, s.depth || 6);
    list.push({ x: s.x, y: (s.y || 0) + (s.soft ? 1.6 : 3.2), z: s.z, rx: s.rx, rz: s.rz, fx: s.fx || 0, fz: s.fz || 0, half: Math.max(0, s.halfL * 0.85), back: Math.min(6, (s.depth || 6) * 0.4),
      size: clamp(area * (s.soft ? 0.3 : 0.8), 8, 320), camp: false, pa: !s.soft });
  }
  for (const f of zones?.fans || []) list.push({ x: f.x, y: (f.y || 0) + 1.6, z: f.z, rx: 1, rz: 0, fx: 0, fz: 0, half: 2, back: 0, size: 24, camp: false });
  for (const c of zones?.camps || []) list.push({ x: c.x, y: (c.y || 0) + 1.4, z: c.z, rx: 1, rz: 0, fx: 0, fz: 0, half: 1.5, back: 0, size: 9, camp: true });
  return list;
}

const PLACE_REACH = 190;

/** Main-thread side: gives the four signals to the nearest places and sits them where they are. */
export class CrowdPlaces {
  constructor(ctx, dest) {
    this.ctx = ctx; this.dest = dest;
    this.node = new AudioWorkletNode(ctx, "ar01-crowd-places", {
      numberOfInputs: 0, numberOfOutputs: PLACE_VOICES, outputChannelCount: new Array(PLACE_VOICES).fill(1),
    });
    const p = this.node.parameters;
    this.slots = Array.from({ length: PLACE_VOICES }, (_, i) => {
      const pan = ctx.createPanner();
      pan.panningModel = "HRTF"; pan.distanceModel = "inverse"; pan.refDistance = 9; pan.rolloffFactor = 1; pan.maxDistance = 2000;
      this.node.connect(pan, i);
      return {
        pan, on: false, place: -1, x: 0, y: 0, z: 0, d: 0, offAt: 0,
        murmur: p.get(`murmur${i}`), worry: p.get(`worry${i}`), clap: p.get(`clap${i}`), cheer: p.get(`cheer${i}`), cut: p.get(`cut${i}`),
      };
    });
    this.list = [];
    this.dist = new Float64Array(0); this.rank = new Float64Array(0);
    this.near = new Int32Array(PLACE_VOICES);
  }

  setPlaces(list) {
    this.list = list || [];
    this.dist = new Float64Array(this.list.length); this.rank = new Float64Array(this.list.length);
    const t = this.ctx.currentTime;
    for (let i = 0; i < PLACE_VOICES; i++) {
      if (this.slots[i].place < 0) continue;
      this.slots[i].place = -1; this.slots[i].offAt = t + 0.12;
      this.node.port.postMessage({ k: "zone", z: i, size: 0, camp: false });
    }
  }

  _nearest(p, x, z, out) {
    const along = clamp((x - p.x) * p.rx + (z - p.z) * p.rz, -p.half, p.half);
    out.x = p.x + p.rx * along + p.fx * p.back; out.z = p.z + p.rz * along + p.fz * p.back; out.y = p.y;
  }

  /** Once a frame. Amounts 0..1; `cockpit` 0..1 dulls everything. */
  update(x, y, z, murmur, worry, clap, cheer, cockpit) {
    const t = this.ctx.currentTime, L = this.list, near = this.near, slots = this.slots;
    near.fill(-1);
    for (let i = 0; i < L.length; i++) {
      const p = L[i], along = clamp((x - p.x) * p.rx + (z - p.z) * p.rz, -p.half, p.half);
      const d = this.dist[i] = Math.hypot(p.x + p.rx * along - x, p.z + p.rz * along - z);
      if (d > PLACE_REACH) continue;
      let rank = d;
      for (let k = 0; k < PLACE_VOICES; k++) if (slots[k].place === i) rank = d * 0.78 - 4; // whoever is speaking keeps the floor
      this.rank[i] = rank;
      for (let k = 0; k < PLACE_VOICES; k++) {
        if (near[k] >= 0 && rank >= this.rank[near[k]]) continue;
        for (let m = PLACE_VOICES - 1; m > k; m--) near[m] = near[m - 1];
        near[k] = i;
        break;
      }
    }
    for (let i = 0; i < PLACE_VOICES; i++) {
      const s = slots[i];
      if (s.place < 0) continue;
      let kept = false;
      for (let k = 0; k < PLACE_VOICES; k++) if (near[k] === s.place) { near[k] = -1; kept = true; break; }
      if (!kept) { s.place = -1; s.offAt = t + 0.12; this.node.port.postMessage({ k: "zone", z: i, size: 0, camp: false }); }
    }
    for (let k = 0; k < PLACE_VOICES; k++) {
      if (near[k] < 0) continue;
      for (let i = 0; i < PLACE_VOICES; i++) {
        const s = slots[i];
        if (s.place >= 0 || t < s.offAt) continue;
        s.place = near[k];
        const p = L[s.place];
        this.node.port.postMessage({ k: "zone", z: i, size: p.size, camp: p.camp });
        this._nearest(p, x, z, s);
        this._move(s, t, true);
        if (!s.on) { s.on = true; s.pan.connect(this.dest); }
        break;
      }
    }
    for (let i = 0; i < PLACE_VOICES; i++) {
      const s = slots[i];
      if (s.place < 0) {
        if (s.on && t > s.offAt + 1) { s.on = false; s.pan.disconnect(); }
        continue;
      }
      const p = L[s.place];
      this._nearest(p, x, z, s);
      this._move(s, t, false);
      const d = s.d = this.dist[s.place], edge = clamp((PLACE_REACH - d) / 50, 0, 1), k = (1 - 0.42 * cockpit) * edge;
      this._set(s.murmur, murmur * k); this._set(s.worry, worry); this._set(s.clap, clap * k * (p.camp ? 0.6 : 1)); this._set(s.cheer, cheer * k);
      this._set(s.cut, (12500 / (1 + d / 70)) * (1 - 0.72 * cockpit));
    }
  }

  _set(param, v) { if (Math.abs(param.value - v) > 2e-3 * (1 + Math.abs(v))) param.value = v; }

  _move(s, t, jump) {
    const q = s.pan;
    // The listener can move past a stand while its nearest point
    // stays fixed. Leave a glide running until its destination moves.
    const dx = s.x !== s.lastX, dy = s.y !== s.lastY, dz = s.z !== s.lastZ;
    if (!jump && !dx && !dy && !dz) return;
    s.lastX = s.x; s.lastY = s.y; s.lastZ = s.z;
    if (!q.positionX) { q.setPosition(s.x, s.y, s.z); return; }
    if (jump) {
      q.positionX.cancelScheduledValues(t); q.positionY.cancelScheduledValues(t); q.positionZ.cancelScheduledValues(t);
      q.positionX.setValueAtTime(s.x, t); q.positionY.setValueAtTime(s.y, t); q.positionZ.setValueAtTime(s.z, t);
      return;
    }
    if (dx) q.positionX.setTargetAtTime(s.x, t, 0.03);
    if (dy) q.positionY.setTargetAtTime(s.y, t, 0.03);
    if (dz) q.positionZ.setTargetAtTime(s.z, t, 0.03);
  }

  /**
   * Everyone near does this. With `pos` only those who can see the place do, the nearest loudest; `reach` is the
   * distance (m) at which half of it is left. Sound takes its time to arrive.
   */
  event(name, amount, pos = null, reach = 90, delay = 0) {
    const kind = PLACE_EVENTS.indexOf(name);
    if (kind < 0) return;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (s.place < 0) continue;
      let a = amount;
      if (pos) { const d = Math.hypot(pos.x - s.x, pos.z - s.z) / reach; a /= 1 + d * d; }
      if (a > 0.05) this.node.port.postMessage({ k: "event", z: i, kind, amount: a, delay: delay + Math.min(0.6, s.d / 343) });
    }
  }

  clear() { this.node.port.postMessage({ k: "clear" }); }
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

  /** One mono output per place. Messages: zone (who a slot stands for), event, clear, ready (build the bank at once). */
  class CrowdPlacesProcessor extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      const list = [];
      for (let z = 0; z < PLACE_VOICES; z++) {
        for (const name of ["murmur", "worry", "clap", "cheer"]) list.push({ name: name + z, defaultValue: 0, minValue: 0, maxValue: 1.2, automationRate: "k-rate" });
        list.push({ name: `cut${z}`, defaultValue: 9000, minValue: 100, maxValue: 24000, automationRate: "k-rate" });
      }
      return list;
    }
    constructor() {
      super();
      this.synth = new CrowdPlacesSynth(sampleRate, (Math.random() * 0xffffffff) >>> 0);
      this.names = Array.from({ length: PLACE_VOICES }, (_, z) => [`murmur${z}`, `worry${z}`, `clap${z}`, `cheer${z}`, `cut${z}`]);
      this.outs = new Array(PLACE_VOICES).fill(null);
      this.port.onmessage = (e) => {
        const m = e.data;
        if (m?.k === "zone") this.synth.setZone(m.z, m.size, m.camp);
        else if (m?.k === "event") this.synth.event(m.z, m.kind, m.amount, m.delay);
        else if (m?.k === "clear") this.synth.clear();
        else if (m?.k === "ready") this.synth.bank.finish();
      };
    }
    process(_inputs, outputs, p) {
      const s = this.synth;
      for (let z = 0; z < PLACE_VOICES; z++) {
        const k = this.names[z];
        s.setMood(z, p[k[0]][0], p[k[1]][0], p[k[2]][0], p[k[3]][0], p[k[4]][0]);
        this.outs[z] = outputs[z]?.[0] || null;
      }
      if (s.bank.done && s.idle) return true;
      s.render(this.outs, outputs[0][0].length);
      return true;
    }
  }
  registerProcessor("ar01-crowd-places", CrowdPlacesProcessor);
}
