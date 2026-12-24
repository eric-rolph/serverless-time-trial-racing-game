// Compact 128-byte behavioral lap fingerprint for replay-clone detection (ADR-009).
//
// Defends against an attacker downloading the #1 public /api/replay LAPLOG,
// injecting minor noise or tweaking a single corner, re-signing under a new
// Ed25519 keypair, and submitting as their own run.
//
// Layout: 128 signed int8 bins (base64-encoded, ~172 chars stored on LeaderboardEntry):
//   [0..63]   64 equal-progress bins of mean normalized steering [-1..+1] → [-127..+127]
//   [64..127] 64 equal-progress bins of mean longitudinal drive (throttle - brake) [-1..+1]

const BINS = 64;
const FP_LEN = BINS * 2;

export interface FingerprintComparison {
  correlation: number;
  meanL1: number; // mean normalized absolute difference in [0..2]
  steerStd: number;
  steerCorr: number;
  steerL1: number;
  pedalCorr: number;
  pedalL1: number;
  pedalStd: number;
}

export interface CloneMatch {
  clonedFrom: string;
  correlation: number;
  meanL1: number;
  steerCorr: number;
  steerL1: number;
  pedalCorr: number;
  pedalL1: number;
  severe: boolean;
}

function encodeB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function decodeB64(s: string): Int8Array | null {
  try {
    const bin = atob(s);
    if (bin.length !== FP_LEN) return null;
    const out = new Int8Array(FP_LEN);
    for (let i = 0; i < FP_LEN; i++) {
      const b = bin.charCodeAt(i);
      out[i] = b > 127 ? b - 256 : b;
    }
    return out;
  } catch {
    return null;
  }
}

/** Compute compact 128-byte base64 behavioral fingerprint of a lap's control profile. */
export function computeLapFingerprint(
  steer: Int16Array,
  throttle: Uint16Array,
  brake: Uint16Array,
): string {
  const n = steer.length;
  const out = new Int8Array(FP_LEN);
  if (n < BINS) return encodeB64(new Uint8Array(out.buffer));

  // Sustained launch-activity trim: find earliest index i whose 40-tick lookahead
  // window [i, min(n, i + 40)) contains at least 20 active ticks so a single-tick
  // throttle blip before idle padding cannot defeat leading-idle trimming.
  const LAUNCH_WIN = 40;
  const LAUNCH_MIN_ACTIVE = 20;
  const isActive = (k: number) =>
    Math.abs(steer[k]) >= 1000 || throttle[k] >= 5000 || brake[k] >= 5000;

  let activeInWin = 0;
  const initEnd = Math.min(n, LAUNCH_WIN);
  for (let k = 0; k < initEnd; k++) {
    if (isActive(k)) activeInWin++;
  }
  let start = -1;
  for (let i = 0; i < n; i++) {
    if (isActive(i) && activeInWin >= LAUNCH_MIN_ACTIVE) {
      start = i;
      break;
    }
    if (isActive(i)) activeInWin--;
    const enter = i + LAUNCH_WIN;
    if (enter < n && isActive(enter)) activeInWin++;
  }
  if (start < 0 || n - start < BINS) start = 0;
  const len = n - start;

  for (let b = 0; b < BINS; b++) {
    const i0 = start + Math.floor((b * len) / BINS);
    const i1 = Math.max(i0 + 1, start + Math.floor(((b + 1) * len) / BINS));
    let sSum = 0;
    let pSum = 0;
    const count = i1 - i0;
    for (let i = i0; i < i1; i++) {
      sSum += steer[i] / 32767;
      pSum += (throttle[i] - brake[i]) / 65535;
    }
    out[b] = Math.max(-127, Math.min(127, Math.round((sSum / count) * 127)));
    out[BINS + b] = Math.max(-127, Math.min(127, Math.round((pSum / count) * 127)));
  }
  return encodeB64(new Uint8Array(out.buffer));
}

function channelStd(arr: Int8Array, offset: number): number {
  let mean = 0;
  for (let i = 0; i < BINS; i++) mean += arr[offset + i] / 127;
  mean /= BINS;
  let variance = 0;
  for (let i = 0; i < BINS; i++) {
    const d = arr[offset + i] / 127 - mean;
    variance += d * d;
  }
  return Math.sqrt(variance / BINS);
}

function compareChannelAtLag(
  a: Int8Array,
  b: Int8Array,
  offset: number,
  lag: number,
): { corr: number; l1: number; stdA: number; stdB: number } {
  const iStart = lag < 0 ? -lag : 0;
  const iEnd = lag > 0 ? BINS - lag : BINS;
  const count = iEnd - iStart;
  let meanA = 0;
  let meanB = 0;
  for (let i = iStart; i < iEnd; i++) {
    meanA += a[offset + i] / 127;
    meanB += b[offset + i + lag] / 127;
  }
  meanA /= count;
  meanB /= count;

  let cov = 0;
  let varA = 0;
  let varB = 0;
  let l1Sum = 0;
  for (let i = iStart; i < iEnd; i++) {
    const va = a[offset + i] / 127;
    const vb = b[offset + i + lag] / 127;
    const da = va - meanA;
    const db = vb - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
    l1Sum += Math.abs(va - vb);
  }
  const denom = Math.sqrt(varA * varB);
  return {
    corr: denom > 1e-6 ? cov / denom : 0,
    l1: l1Sum / count,
    stdA: Math.sqrt(varA / count),
    stdB: Math.sqrt(varB / count),
  };
}

function compareDecoded(a: Int8Array, b: Int8Array, steerStdA: number): FingerprintComparison {
  let best: FingerprintComparison | null = null;
  let bestScore = -Infinity;

  for (const lag of [-3, -2, -1, 0, 1, 2, 3]) {
    const s = compareChannelAtLag(a, b, 0, lag);
    const p = compareChannelAtLag(a, b, BINS, lag);
    const pedalStd = Math.max(p.stdA, p.stdB);
    const correlation = pedalStd < 0.05 ? s.corr : Math.min(s.corr, p.corr);
    const meanL1 = 0.5 * (s.l1 + p.l1);
    const score = s.corr - s.l1 + (pedalStd < 0.05 ? 0 : p.corr - p.l1);
    if (score > bestScore) {
      bestScore = score;
      best = {
        correlation,
        meanL1,
        steerStd: steerStdA,
        steerCorr: s.corr,
        steerL1: s.l1,
        pedalCorr: p.corr,
        pedalL1: p.l1,
        pedalStd,
      };
    }
  }
  return best!;
}

/** Compare two 128-byte behavioral lap fingerprints across bin lags {-3..+3}. */
export function compareFingerprints(aB64: string, bB64: string): FingerprintComparison | null {
  const a = decodeB64(aB64);
  const b = decodeB64(bB64);
  if (!a || !b) return null;
  return compareDecoded(a, b, channelStd(a, 0));
}

/**
 * Scan leaderboard entries from *other* drivers for near-identical control
 * profiles (stolen/perturbed /api/replay ghosts re-signed under a new key).
 */
export function findReplayClone(
  candidateFp: string,
  candidatePubkeyHex: string,
  entries: ReadonlyArray<{ pubkey: string; fp?: string }>,
): CloneMatch | null {
  const cand = decodeB64(candidateFp);
  if (!cand) return null;
  const steerStd = channelStd(cand, 0);
  // Ignore degenerate straight-line test tracks with almost no steering variance.
  // Real AR-01 high-speed GP circuits have 64-bin normalized steerStd ~0.039-0.075.
  if (steerStd < 0.015) return null;

  let bestMatch: CloneMatch | null = null;
  for (const e of entries) {
    if (!e.fp || e.pubkey === candidatePubkeyHex) continue;
    const other = decodeB64(e.fp);
    if (!other) continue;
    const cmp = compareDecoded(cand, other, steerStd);
    const isClone =
      cmp.steerCorr > 0.99 &&
      cmp.steerL1 < 0.018 &&
      (cmp.pedalStd < 0.05 || (cmp.pedalCorr > 0.985 && cmp.pedalL1 < 0.02));
    if (!isClone) continue;

    const severe =
      cmp.steerCorr > 0.996 &&
      cmp.steerL1 < 0.012 &&
      (cmp.pedalStd < 0.05 || (cmp.pedalCorr > 0.99 && cmp.pedalL1 < 0.015));

    const match: CloneMatch = {
      clonedFrom: e.pubkey.slice(0, 16),
      correlation: cmp.correlation,
      meanL1: cmp.meanL1,
      steerCorr: cmp.steerCorr,
      steerL1: cmp.steerL1,
      pedalCorr: cmp.pedalCorr,
      pedalL1: cmp.pedalL1,
      severe,
    };
    if (severe) return match;
    if (!bestMatch || match.steerCorr > bestMatch.steerCorr) {
      bestMatch = match;
    }
  }
  return bestMatch;
}

/**
 * Is this one of the laps the game drove itself, or the same driver with noise or slightly other settings?
 * Those laps are public files and nobody's own, so this is stricter than the comparison between two people, who may
 * well drive alike. Measured on two circuits: people and imitated people reach a pedal correlation of 0.969 at most and
 * a pedal distance of 0.114 at least; altered house laps have 0.986 or more and 0.070 or less.
 */
export function isHouseLap(fp: string, house: ReadonlyArray<string>): boolean {
  const lap = decodeB64(fp);
  if (!lap) return false;
  const steerStd = channelStd(lap, 0);
  if (steerStd < 0.015) return false;
  return house.some((h) => {
    const other = decodeB64(h);
    if (!other) return false;
    const c = compareDecoded(lap, other, steerStd);
    return c.pedalCorr > 0.975 && c.pedalL1 < 0.085 && c.steerCorr > 0.6 && c.steerL1 < 0.035;
  });
}
