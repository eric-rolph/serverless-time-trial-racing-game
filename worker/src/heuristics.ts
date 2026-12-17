// Stage 2 of the referee: multi-channel telemetry forensics
// (docs/CONTRACTS.md §6, ADR-006, ADR-009).
//
// Real hardware (wheel hall/optical encoder + load-cell/potentiometer pedals)
// leaves physical fingerprints: perpetual ADC micro-noise, bounded human limb
// slew rates, non-synchronized hand/foot transitions, physiological bandwidth
// (<10 Hz), and dense quantization. Synthetic TAS macros leave pathologically
// clean plateaus, impossible single-tick full-lock snaps, exact 2.5 ms
// cross-channel step alignments, sub-25 ms PWM bursts, closed-loop >12 Hz
// steering hunting, or anti-correlated injected white-noise dither.
//
// Verdict stays advisory-strict: reject only on >= 2 independent flags,
// exempt binary 0 / 65535 keyboard pedal presses from analog pedal plateau
// checks, and exclude centered deadzone / bump-stop rails from ADC noise
// checks so honest wheels, gamepads, and keyboards are never false-flagged.

import type { InputMode } from "./behavior";

export interface HeuristicContext {
  inputMode?: InputMode;
}

export interface HeuristicVerdict {
  flags: string[];
  score: number;
  metrics: {
    identicalRunRatio: number;
    jerkVariance: number;
    distinctValueRatio: number;
    microJitterEnergy: number | null;
    quietCoverage: number;
    slewViolations: number;
    pedalFlatRatio: number | null;
    syncSnapCount: number;
    pwmMicroPulses: number;
    hfOscillationRatio: number;
    syntheticDitherDetected: boolean;
    shiftBotAnomalies: number;
  };
  rejected: boolean;
  skipped: boolean;
}

const DEAD_ZONE = 1000; // i16 counts treated as "wheel centered"
const RAIL_LIMIT = 32500; // i16 counts pinned against physical/digital full lock
const MIN_SAMPLES = 2000; // < 5 s of input: too short to judge fairly
const FLAT_PLATEAU_MIN_TICKS = 16; // 40 ms — strictly longer than 30-60 Hz ZOH batches and 125 Hz USB holds
const DISTINCT_MAX_LEVELS = 48; // 8/10-bit gamepads exceed this; scripted step tables sit well below
const DISTINCT_REF_TICKS = 8000; // normalize distinct ratio against 20 s reference window

// Reusable 64K-bit (8 KiB) bitset for zero-GC distinct-value counting across 16-bit channels.
const seenBits = new Uint8Array(8192);

function markSeen(u16: number): number {
  const byteIdx = u16 >>> 3;
  const bit = 1 << (u16 & 7);
  if ((seenBits[byteIdx] & bit) !== 0) return 0;
  seenBits[byteIdx] |= bit;
  return 1;
}

const THRESH = {
  identicalRunRatio: 0.7, // >70% sustained >=16-tick flat plateaus outside dead zone (analog/gamepad)
  identicalRunRatioKeyboard: 0.88, // held keys at speedSteerCap sit flat in long sweepers
  jerkVariance: 1.0, // counts² — spline-smooth inputs sit near 0
  distinctValueRatio: 0.02, // <2% unique values (and <48 levels) ⇒ scripted step functions
  microJitterEnergy: 0.12, // mean |Δ| inside quiet windows — ADC never reads flat
  microJitterMinChangesPerWindow: 2.0, // 60 Hz real ±4-count ADC noise has ~15-30 changes/window
  quietCoverageForJitter: 0.1,
  slewStepCounts: 16_000, // ~50% lock jump in 2.5 ms (>7000 deg/s physical wheel)
  slewViolations: 8, // repeated superhuman snaps across a lap
  keyboardLargeSteerStep: 4000, // anti-spoofing large-step threshold for genuine keyboard
  keyboardMaxLargeSteps: 4, // allows occasional mid-corner pauses / handbrake drift snaps
  keyboardMaxSlewViolations: 2, // allows up to 2 mid-corner pause resets to zero
  pedalFlatRatio: 0.92, // >92% sustained >=16-tick flat intermediate analog pedal plateaus
  pedalDistinctRatio: 0.015, // <1.5% unique intermediate pedal levels (and <48 levels)
  pedalMinIntermediate: 1000, // ignores binary 0/65535 keyboard presses
  syncSteerJump: 8_000,
  syncPedalJump: 30_000,
  syncSnapCount: 10,
  pwmMaxPulseTicks: 9, // <= 22.5 ms binary square pulse (well below human ~50 ms tap)
  pwmMicroPulses: 12,
  hfWindowTicks: 400, // 1 s tumbling window
  hfMinRms: 400, // > ~1.2% full-lock RMS (avoids 10-14 Hz DD FFB kerb wobble)
  hfMinFreqHz: 16, // above human neuromuscular & FFB wobble band, catches 20+ Hz PID hunting
  hfMinWindows: 4,
  hfMinRatio: 0.25,
};

function pedalStaircaseRatio(
  ch: Uint16Array,
  isKeyboard: boolean,
): { flatRatio: number; distinctRatio: number; active: number; isStaircase: boolean } {
  seenBits.fill(0);
  let active = 0;
  let seenCount = 0;
  let flatPlateauTicks = 0;
  let runLen = 0;
  let prevVal = -1;
  for (let i = 0; i < ch.length; i++) {
    const v = ch[i];
    // Intermediate analog band only — binary 0 / 65535 keyboard holds ignored.
    // Verified keyboard Shift fine-control 50% rail (32768 ± 2) is also excluded.
    const isIntermediate =
      v > 500 && v < 65000 && !(isKeyboard && Math.abs(v - 32768) <= 2);
    if (isIntermediate) {
      active++;
      seenCount += markSeen(v);
      if (v === prevVal) {
        runLen++;
      } else {
        if (runLen >= FLAT_PLATEAU_MIN_TICKS) flatPlateauTicks += runLen;
        runLen = 1;
        prevVal = v;
      }
    } else {
      if (runLen >= FLAT_PLATEAU_MIN_TICKS) flatPlateauTicks += runLen;
      runLen = 0;
      prevVal = -1;
    }
  }
  if (runLen >= FLAT_PLATEAU_MIN_TICKS) flatPlateauTicks += runLen;
  if (active < THRESH.pedalMinIntermediate) {
    return { flatRatio: 0, distinctRatio: 1, active, isStaircase: false };
  }
  const flatRatio = flatPlateauTicks / active;
  const distinctRatio = seenCount / active;
  const isStaircase =
    flatRatio > THRESH.pedalFlatRatio &&
    seenCount < DISTINCT_MAX_LEVELS &&
    seenCount / Math.min(active, DISTINCT_REF_TICKS) < THRESH.pedalDistinctRatio;
  return { flatRatio, distinctRatio, active, isStaircase };
}

function countPedalMicroPulses(ch: Uint16Array): number {
  const n = ch.length;
  let pulses = 0;
  let i = 0;
  while (i < n) {
    const state = ch[i] >= 55_000 ? 1 : ch[i] <= 10_000 ? 0 : -1;
    if (state === -1) {
      i++;
      continue;
    }
    const start = i;
    while (i < n && (state === 1 ? ch[i] >= 55_000 : ch[i] <= 10_000)) i++;
    const len = i - start;
    if (len >= 1 && len <= THRESH.pwmMaxPulseTicks && start > 0 && i < n) {
      const prevOpp = state === 1 ? ch[start - 1] <= 10_000 : ch[start - 1] >= 55_000;
      const nextOpp = state === 1 ? ch[i] <= 10_000 : ch[i] >= 55_000;
      if (prevOpp && nextOpp) pulses++;
    }
  }
  return pulses;
}

function countSteerMicroPulses(steer: Int16Array): number {
  const n = steer.length;
  let pulses = 0;
  let i = 0;
  while (i < n) {
    const s = steer[i] >= 20_000 ? 1 : steer[i] <= -20_000 ? -1 : 0;
    if (s === 0) {
      i++;
      continue;
    }
    const start = i;
    while (i < n && (s === 1 ? steer[i] >= 20_000 : steer[i] <= -20_000)) i++;
    const len = i - start;
    if (len >= 1 && len <= THRESH.pwmMaxPulseTicks && start > 0 && i < n) {
      const leftJump = Math.abs(steer[start] - steer[start - 1]);
      const rightJump = Math.abs(steer[i] - steer[i - 1]);
      if (leftJump >= 15_000 && rightJump >= 15_000) pulses++;
    }
  }
  return pulses;
}

/** Detect sustained >12 Hz closed-loop PID/MPC steering hunting. */
function analyzeHfOscillation(steer: Int16Array): { ratio: number; windows: number; detected: boolean } {
  const n = steer.length;
  const WIN = THRESH.hfWindowTicks;
  const HALF = 12; // 25-tick (62.5 ms) boxcar isolates > ~8 Hz residuals
  const MA_LEN = 2 * HALF + 1;
  const interior = WIN - 2 * HALF;
  const ps = new Float64Array(WIN + 1);
  let totalWindows = 0;
  let hfWindows = 0;

  for (let w = 0; w + WIN <= n; w += WIN) {
    totalWindows++;
    ps[0] = 0;
    for (let j = 0; j < WIN; j++) ps[j + 1] = ps[j] + steer[w + j];

    let sumSq = 0;
    let sign = 0;
    let crossings = 0;
    for (let j = HALF; j < WIN - HALF; j++) {
      const ma = (ps[j + HALF + 1] - ps[j - HALF]) / MA_LEN;
      const res = steer[w + j] - ma;
      sumSq += res * res;
      if (res > 150) {
        if (sign === -1) crossings++;
        sign = 1;
      } else if (res < -150) {
        if (sign === 1) crossings++;
        sign = -1;
      }
    }
    const hfRms = Math.sqrt(sumSq / interior);
    const freqHz = crossings / (2 * (interior / 400));
    if (hfRms >= THRESH.hfMinRms && freqHz >= THRESH.hfMinFreqHz) {
      hfWindows++;
    }
  }

  const ratio = totalWindows > 0 ? hfWindows / totalWindows : 0;
  return {
    ratio,
    windows: hfWindows,
    detected: hfWindows >= THRESH.hfMinWindows && ratio >= THRESH.hfMinRatio,
  };
}

interface DiffNoiseStats {
  count: number;
  /** Lag-1 autocorrelation of 2nd differences j_i = x_{i-1} - 2x_i + x_{i+1}.
   *  Slope-invariant: ~ -0.667 for i.i.d. white noise vs ~ -0.50 for AR(1) drift. */
  rhoJ: number;
  signFlipRate: number;
  hpRms: number;
}

function computeDiffNoiseStats(
  arr: ArrayLike<number>,
  start: number,
  end: number,
  bandMin?: number,
  bandMax?: number,
): DiffNoiseStats {
  let cov = 0;
  let varJ = 0;
  let flips = 0;
  let hpSumSq = 0;
  let count = 0;
  for (let i = start + 1; i + 2 < end; i++) {
    const a = arr[i - 1];
    const b = arr[i];
    const c = arr[i + 1];
    const d = arr[i + 2];
    if (bandMin !== undefined && bandMax !== undefined) {
      if (
        a <= bandMin || a >= bandMax ||
        b <= bandMin || b >= bandMax ||
        c <= bandMin || c >= bandMax ||
        d <= bandMin || d >= bandMax
      ) {
        continue;
      }
    }
    const j0 = a - 2 * b + c;
    const j1 = b - 2 * c + d;
    cov += j0 * j1;
    varJ += j0 * j0;
    if (j0 * j1 < 0) flips++;
    const hp = -0.5 * j0; // b - 0.5*(a + c); identically 0 on any linear ramp
    hpSumSq += hp * hp;
    count++;
  }
  return {
    count,
    rhoJ: varJ > 1e-6 ? cov / varJ : 0,
    signFlipRate: count > 0 ? flips / count : 0,
    hpRms: count > 0 ? Math.sqrt(hpSumSq / count) : 0,
  };
}

/**
 * Defeat ADR-006 "add synthetic white-noise jitter to a TAS" evasion without
 * false-flagging real encoders or honest human inputs.
 */
function detectSyntheticDither(
  steer: Int16Array,
  throttle?: Uint16Array,
  brake?: Uint16Array,
): boolean {
  const n = steer.length;
  const sStats = computeDiffNoiseStats(steer, 0, n);

  // Path C: Extreme full-lap 200 Hz anti-correlated white noise on steering alone
  if (sStats.count >= MIN_SAMPLES - 10 && sStats.rhoJ < -0.59 && sStats.signFlipRate > 0.68 && sStats.hpRms >= 180) {
    return true;
  }

  // Path A: Simultaneous high-amplitude 200 Hz i.i.d. white noise injected on BOTH
  // steer and an intermediate analog pedal channel (physically impossible on real rigs).
  if (sStats.rhoJ < -0.57 && sStats.signFlipRate > 0.66 && sStats.hpRms >= 28) {
    const hasPedalNoise = (ch?: Uint16Array) => {
      if (!ch || ch.length !== n) return false;
      const p = computeDiffNoiseStats(ch, 0, n, 500, 65_000);
      return p.count >= 800 && p.rhoJ < -0.57 && p.signFlipRate > 0.66 && p.hpRms >= 40;
    };
    if (hasPedalNoise(throttle) || hasPedalNoise(brake)) {
      return true;
    }
  }

  // Path B: Dithered flat non-zero plateaus (stepFunctionTAS + uniform/Gaussian noise).
  const WIN = 200;
  let totalWindows = 0;
  let ditheredPlateaus = 0;
  for (let w = 0; w + WIN <= n; w += WIN) {
    totalWindows++;
    let sum1 = 0;
    let sum2 = 0;
    const half = WIN >> 1;
    for (let i = 0; i < half; i++) sum1 += steer[w + i];
    for (let i = half; i < WIN; i++) sum2 += steer[w + i];
    const m1 = sum1 / half;
    const m2 = sum2 / half;
    const mean = 0.5 * (m1 + m2);
    const slope = (m2 - m1) / half;
    if (Math.abs(mean) <= DEAD_ZONE || Math.abs(mean) >= RAIL_LIMIT) continue;
    if (Math.abs(slope) >= 2.0) continue;

    let varSum = 0;
    for (let i = 0; i < WIN; i++) {
      const e = steer[w + i] - mean;
      varSum += e * e;
    }
    const std = Math.sqrt(varSum / WIN);
    if (std < 22) continue;
    const wStats = computeDiffNoiseStats(steer, w, w + WIN);
    if (wStats.rhoJ < -0.57 && wStats.signFlipRate > 0.66) {
      ditheredPlateaus++;
    }
  }
  return totalWindows >= 10 && ditheredPlateaus / totalWindows >= 0.3;
}

/** Detect sub-human 1-3 tick shift-pulse spam or impossible simultaneous up+down holds. */
function analyzeShiftFlags(flags?: Uint16Array): { anomalies: number; flagged: boolean } {
  if (!flags || flags.length < MIN_SAMPLES) return { anomalies: 0, flagged: false };
  const n = flags.length;
  let shortPulses = 0;

  // Count short 1..3 tick pulses independently on bit 1 (shiftUp) and bit 2 (shiftDown).
  // Client auto-shifter emits 8-tick pulses (AUTO_PULSE_S = 0.02s), so 1..3 ticks never false-triggers it.
  for (const mask of [0x0002, 0x0004]) {
    let i = 0;
    while (i < n) {
      if ((flags[i] & mask) === 0) {
        i++;
        continue;
      }
      const start = i;
      while (i < n && (flags[i] & mask) !== 0) i++;
      const len = i - start;
      if (len >= 1 && len <= 3 && start > 0 && i < n) shortPulses++;
    }
  }

  // Sliding 1-second (400-tick) rising-edge counter + distinct simultaneous up+down episodes
  const edgeIdx: number[] = [];
  let maxEdgesPerSec = 0;
  let head = 0;
  let simultaneousTicks = 0;
  let simultaneousEpisodes = 0;
  let prevBoth = false;
  for (let i = 0; i < n; i++) {
    const f = flags[i];
    const isBoth = (f & 0x0006) === 0x0006;
    if (isBoth) {
      simultaneousTicks++;
      if (!prevBoth) simultaneousEpisodes++;
    }
    prevBoth = isBoth;
    if (i > 0) {
      const prev = flags[i - 1];
      const upEdge = (f & 0x0002) !== 0 && (prev & 0x0002) === 0;
      const downEdge = (f & 0x0004) !== 0 && (prev & 0x0004) === 0;
      if (upEdge || downEdge) {
        edgeIdx.push(i);
        while (head < edgeIdx.length && i - edgeIdx[head] >= 400) head++;
        const inWin = edgeIdx.length - head;
        if (inWin > maxEdgesPerSec) maxEdgesPerSec = inWin;
      }
    }
  }

  const flagged =
    shortPulses >= 12 ||
    simultaneousEpisodes >= 6 ||
    simultaneousTicks >= 120 ||
    maxEdgesPerSec >= 10;
  const anomalies =
    shortPulses +
    simultaneousEpisodes +
    (simultaneousTicks >= 120 ? 1 : 0) +
    (maxEdgesPerSec >= 10 ? maxEdgesPerSec : 0);
  return { anomalies, flagged };
}

/** Multi-channel Anti-TAS analysis across steer, throttle, brake, and shift flags. */
export function analyzeTelemetry(
  steer: Int16Array,
  throttle?: Uint16Array,
  brake?: Uint16Array,
  tickFlags?: Uint16Array,
  context?: HeuristicContext,
): HeuristicVerdict {
  const n = steer.length;
  const empty = {
    identicalRunRatio: 0,
    jerkVariance: 0,
    distinctValueRatio: 0,
    microJitterEnergy: null,
    quietCoverage: 0,
    slewViolations: 0,
    pedalFlatRatio: null,
    syncSnapCount: 0,
    pwmMicroPulses: 0,
    hfOscillationRatio: 0,
    syntheticDitherDetected: false,
    shiftBotAnomalies: 0,
  };
  if (n < MIN_SAMPLES) {
    return { flags: [], score: 0, metrics: empty, rejected: false, skipped: true };
  }

  // -- sustained flat plateaus (>=16 ticks), slew ceiling & largeSteerSteps ---
  let active = 0;
  let flatPlateauTicks = 0;
  let runLen = 0;
  let slewViolations = 0;
  let largeSteerSteps = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      const dv = Math.abs(steer[i] - steer[i - 1]);
      if (dv > THRESH.keyboardLargeSteerStep) largeSteerSteps++;
      if (dv > THRESH.slewStepCounts) slewViolations++;
    }
    if (Math.abs(steer[i]) > DEAD_ZONE) {
      active++;
      if (i > 0 && steer[i] === steer[i - 1]) {
        runLen++;
      } else {
        if (runLen >= FLAT_PLATEAU_MIN_TICKS) flatPlateauTicks += runLen;
        runLen = 1;
      }
    } else {
      if (runLen >= FLAT_PLATEAU_MIN_TICKS) flatPlateauTicks += runLen;
      runLen = 0;
    }
  }
  if (runLen >= FLAT_PLATEAU_MIN_TICKS) flatPlateauTicks += runLen;
  const identicalRunRatio = active > 100 ? flatPlateauTicks / active : 0;

  // -- jerk_variance: variance of the second difference -----------------------
  let sum = 0;
  let sumSq = 0;
  for (let i = 2; i < n; i++) {
    const jerk = steer[i] - 2 * steer[i - 1] + steer[i - 2];
    sum += jerk;
    sumSq += jerk * jerk;
  }
  const m = n - 2;
  const jerkVariance = Math.max(0, sumSq / m - (sum / m) * (sum / m));

  // Anti-spoofing gate: only relax keyboard-sensitive checks when input actually
  // matches keyboard ramp dynamics (blocks smooth-spline & analog step TAS
  // spoofing inputMode="keyboard", while tolerating honest pauses/handbrake snaps).
  const verifiedKeyboard =
    context?.inputMode === "keyboard" &&
    slewViolations <= THRESH.keyboardMaxSlewViolations &&
    largeSteerSteps <= THRESH.keyboardMaxLargeSteps &&
    jerkVariance >= THRESH.jerkVariance;

  // -- distinct_value_ratio (zero-GC 8 KiB bitset) ----------------------------
  seenBits.fill(0);
  let seenCount = 0;
  for (let i = 0; i < n; i++) seenCount += markSeen(steer[i] & 0xffff);
  const distinctValueRatio = seenCount / n;

  // -- micro_jitter_energy inside quiet non-deadzone, non-rail windows --------
  const WINDOW = 200;
  let quietWindows = 0;
  let totalWindows = 0;
  let jitterSum = 0;
  let jitterCount = 0;
  let quietChanges = 0;
  for (let w = 0; w + WINDOW <= n; w += WINDOW) {
    totalWindows++;
    let lo = 32767;
    let hi = -32768;
    for (let i = w; i < w + WINDOW; i++) {
      if (steer[i] < lo) lo = steer[i];
      if (steer[i] > hi) hi = steer[i];
    }
    // Skip legitimate centered deadzone holds and full-lock end-stop rails
    const isCenteredDeadzone = Math.abs(lo) <= DEAD_ZONE && Math.abs(hi) <= DEAD_ZONE;
    const isFullLockRail = (lo >= RAIL_LIMIT && hi >= RAIL_LIMIT) || (lo <= -RAIL_LIMIT && hi <= -RAIL_LIMIT);
    if (!isCenteredDeadzone && !isFullLockRail && hi - lo < 500) {
      quietWindows++;
      for (let i = w + 1; i < w + WINDOW; i++) {
        const d = Math.abs(steer[i] - steer[i - 1]);
        jitterSum += d;
        jitterCount++;
        if (d !== 0) quietChanges++;
      }
    }
  }
  const quietCoverage = totalWindows > 0 ? quietWindows / totalWindows : 0;
  const microJitterEnergy = jitterCount > 0 ? jitterSum / jitterCount : null;

  // -- multi-channel pedal staircase, frame-exact snaps & PWM micro-pulses ----
  let pedalFlatRatio: number | null = null;
  let pedalStaircase = false;
  let syncSnapCount = 0;
  let pwmMicroPulses = countSteerMicroPulses(steer);
  const hasPedals =
    throttle && brake && throttle.length === n && brake.length === n;

  if (hasPedals) {
    const tStats = pedalStaircaseRatio(throttle, verifiedKeyboard);
    const bStats = pedalStaircaseRatio(brake, verifiedKeyboard);
    if (tStats.active >= THRESH.pedalMinIntermediate || bStats.active >= THRESH.pedalMinIntermediate) {
      pedalFlatRatio = Math.max(tStats.flatRatio, bStats.flatRatio);
    }
    if (tStats.isStaircase || bStats.isStaircase) {
      pedalStaircase = true;
    }

    pwmMicroPulses += countPedalMicroPulses(throttle) + countPedalMicroPulses(brake);

    for (let i = 1; i < n; i++) {
      const ds = Math.abs(steer[i] - steer[i - 1]);
      if (ds <= THRESH.syncSteerJump) continue;
      const dt = Math.abs(throttle[i] - throttle[i - 1]);
      const db = Math.abs(brake[i] - brake[i - 1]);
      if (dt > THRESH.syncPedalJump || db > THRESH.syncPedalJump) {
        syncSnapCount++;
      }
    }
  }

  // -- ADR-009 deep forensics: HF hunting, synthetic dither, shift bot spam ---
  const hf = analyzeHfOscillation(steer);
  const syntheticDitherDetected = detectSyntheticDither(steer, throttle, brake);
  const shiftStats = analyzeShiftFlags(tickFlags);

  const flags: string[] = [];
  const flatThresh = verifiedKeyboard ? THRESH.identicalRunRatioKeyboard : THRESH.identicalRunRatio;
  if (identicalRunRatio > flatThresh) flags.push("flat_runs");
  if (jerkVariance < THRESH.jerkVariance) flags.push("spline_smooth");
  if (
    seenCount < DISTINCT_MAX_LEVELS &&
    seenCount / Math.min(n, DISTINCT_REF_TICKS) < THRESH.distinctValueRatio
  ) {
    flags.push("value_grid");
  }
  if (
    !verifiedKeyboard &&
    quietCoverage > THRESH.quietCoverageForJitter &&
    microJitterEnergy !== null &&
    microJitterEnergy < THRESH.microJitterEnergy &&
    quietWindows > 0 &&
    quietChanges / quietWindows < THRESH.microJitterMinChangesPerWindow
  ) {
    flags.push("no_sensor_noise");
  }
  if (slewViolations >= THRESH.slewViolations) flags.push("inhuman_slew");
  if (pedalStaircase) flags.push("pedal_staircase");
  if (syncSnapCount >= THRESH.syncSnapCount) flags.push("sync_macro");
  if (pwmMicroPulses >= THRESH.pwmMicroPulses) flags.push("pwm_micro_pulse");
  if (hf.detected) flags.push("hf_bot_oscillation");
  if (syntheticDitherDetected) flags.push("synthetic_dither");
  if (shiftStats.flagged) flags.push("shift_bot_spam");

  return {
    flags,
    score: flags.length,
    metrics: {
      identicalRunRatio,
      jerkVariance,
      distinctValueRatio,
      microJitterEnergy,
      quietCoverage,
      slewViolations,
      pedalFlatRatio,
      syncSnapCount,
      pwmMicroPulses,
      hfOscillationRatio: hf.ratio,
      syntheticDitherDetected,
      shiftBotAnomalies: shiftStats.anomalies,
    },
    rejected: flags.length >= 2,
    skipped: false,
  };
}

/** Backward-compatible single-channel entry point. */
export function analyzeSteer(steer: Int16Array): HeuristicVerdict {
  return analyzeTelemetry(steer);
}
