// Runtime Behavioral Telemetry verification (ADR-009, CONTRACTS §5–§6).
//
// Clients passively record real-time behavioral signals while the driver is on
// track (OS/DOM input event trust, render/poll clock jitter, keystroke dwell
// biometrics, per-sector wall-clock vs sim-clock ratios, and raw input mode),
// bind the JSON payload to fnv1a64(LAPLOG) + sessionId, and sign it with their
// Ed25519 key under domain tag "sttr-behavior-v1".

import { BEHAVIOR_DOMAIN_TAG, b64decode, hex64, ticksToMs, type LapLog } from "./protocol";
import { verifyTaggedSignature } from "./verify";

export type InputMode = "analog" | "gamepad" | "keyboard" | "mixed" | "touch";
export type AssistLevel = "easy" | "normal" | "pro";

export interface RuntimeBehaviorV1 {
  v: 1;
  client: "web" | "native";
  inputMode: InputMode;
  logHash: string; // 16-hex fnv1a64 of the exact LAPLOG bytes
  sessionId?: string;
  simTicks: number;
  simDurationMs: number;
  wallDurationMs: number;
  pauseDurationMs: number;
  focusLossCount: number;
  sectorWallMs: number[];
  sectorSimMs: number[];
  frameCount: number;
  frameDtMeanMs: number;
  frameDtStdMs: number;
  maxTickBatch: number;
  singleTickFrameRatio: number;
  rawInputEvents: number;
  untrustedEventCount: number;
  uniquePadTimestamps: number;
  keyPressCount: number;
  keyDwellMinMs: number;
  keyDwellMeanMs: number;
  keyDwellCv: number;
  subHumanTapCount: number;
  rawSteerChanges: number;
  /** Which driving aids were on. Shown beside the lap, never used to rank or refuse it. */
  assist?: AssistLevel;
}

export interface BehaviorVerdict {
  tampered: boolean;
  reason?: string;
  parsed?: RuntimeBehaviorV1;
  flags: string[];
}

const VALID_MODES = new Set<InputMode>(["analog", "gamepad", "keyboard", "mixed", "touch"]);
const ASSIST_LEVELS = new Set<AssistLevel>(["easy", "normal", "pro"]);
const encoder = new TextEncoder();

function isFiniteNonNeg(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
}

function parseBehaviorPayload(rawJson: string): RuntimeBehaviorV1 | null {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(rawJson) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  if (obj.v !== 1) return null;
  if (obj.client !== "web" && obj.client !== "native") return null;
  if (!VALID_MODES.has(obj.inputMode as InputMode)) return null;
  if (typeof obj.logHash !== "string" || !/^[0-9a-f]{16}$/i.test(obj.logHash)) return null;
  if (!isFiniteNonNeg(obj.simTicks) || !isFiniteNonNeg(obj.simDurationMs)) return null;
  if (!isFiniteNonNeg(obj.wallDurationMs) || !isFiniteNonNeg(obj.pauseDurationMs)) return null;
  if (!isFiniteNonNeg(obj.focusLossCount) || !isFiniteNonNeg(obj.frameCount)) return null;
  if (!isFiniteNonNeg(obj.frameDtMeanMs) || !isFiniteNonNeg(obj.frameDtStdMs)) return null;
  if (!isFiniteNonNeg(obj.maxTickBatch) || !isFiniteNonNeg(obj.singleTickFrameRatio)) return null;
  if (!isFiniteNonNeg(obj.rawInputEvents) || !isFiniteNonNeg(obj.untrustedEventCount)) return null;
  if (!isFiniteNonNeg(obj.uniquePadTimestamps)) return null;
  if (!isFiniteNonNeg(obj.keyPressCount) || !isFiniteNonNeg(obj.keyDwellMinMs)) return null;
  if (!isFiniteNonNeg(obj.keyDwellMeanMs) || !isFiniteNonNeg(obj.keyDwellCv)) return null;
  if (!isFiniteNonNeg(obj.subHumanTapCount) || !isFiniteNonNeg(obj.rawSteerChanges)) return null;
  if (!Array.isArray(obj.sectorWallMs) || !Array.isArray(obj.sectorSimMs)) return null;
  if (obj.sectorWallMs.length > 16 || obj.sectorWallMs.length !== obj.sectorSimMs.length) return null;
  if (!obj.sectorWallMs.every(isFiniteNonNeg) || !obj.sectorSimMs.every(isFiniteNonNeg)) return null;
  if (obj.sessionId !== undefined && typeof obj.sessionId !== "string") return null;
  // A label this version does not know must not cost anyone a lap
  if (!ASSIST_LEVELS.has(obj.assist as AssistLevel)) delete obj.assist;

  return obj as unknown as RuntimeBehaviorV1;
}

/**
 * Cryptographically verify the signed RuntimeBehaviorV1 envelope against the
 * submitter's Ed25519 key, LAPLOG hash, sessionId, and evaluate runtime
 * behavioral anti-TAS signals.
 */
export async function verifyAndAnalyzeBehavior(
  pubkey: Uint8Array,
  behaviorJson: string,
  behaviorSigB64: string,
  log: LapLog,
  logHash64: bigint,
  expectedSessionId?: string,
  sessionElapsedMs?: number,
): Promise<BehaviorVerdict> {
  if (behaviorJson.length > 8192) {
    return { tampered: true, reason: "behavior_too_large", flags: ["telemetry_tampered"] };
  }
  let sigBytes: Uint8Array;
  try {
    sigBytes = b64decode(behaviorSigB64, 64);
  } catch {
    return { tampered: true, reason: "behavior_sig_malformed", flags: ["telemetry_tampered"] };
  }

  const sigOk = await verifyTaggedSignature(
    pubkey,
    sigBytes,
    BEHAVIOR_DOMAIN_TAG,
    encoder.encode(behaviorJson),
  );
  if (!sigOk) {
    return { tampered: true, reason: "behavior_bad_signature", flags: ["telemetry_tampered"] };
  }

  const b = parseBehaviorPayload(behaviorJson);
  if (!b) {
    return { tampered: true, reason: "behavior_schema_invalid", flags: ["telemetry_tampered"] };
  }

  // Hard cryptographic binding to the exact LAPLOG bytes & session token
  const expectedLogHash = hex64(logHash64);
  if (b.logHash.toLowerCase() !== expectedLogHash) {
    return { tampered: true, reason: "behavior_log_hash_mismatch", parsed: b, flags: ["telemetry_tampered"] };
  }
  if (expectedSessionId && b.sessionId !== expectedSessionId) {
    return { tampered: true, reason: "behavior_session_mismatch", parsed: b, flags: ["telemetry_tampered"] };
  }

  const flags: string[] = [];
  const activeWall = Math.max(0, b.wallDurationMs - b.pauseDurationMs);

  // 1. Cross-check telemetry tick count, duration, sectors & active input consistency against LAPLOG
  let logHasActivity = false;
  for (let i = 0; i < log.tickCount; i++) {
    if (Math.abs(log.steer[i]) > 1500 || log.throttle[i] > 5000 || log.brake[i] > 5000) {
      logHasActivity = true;
      break;
    }
  }
  let telemetryMismatch =
    Math.abs(b.simTicks - log.tickCount) > 4 ||
    Math.abs(b.simDurationMs - ticksToMs(log.tickCount)) > 25;

  if (!telemetryMismatch && b.simDurationMs >= 10_000) {
    let sectorSimSum = 0;
    let sectorWallSum = 0;
    for (let i = 0; i < b.sectorSimMs.length; i++) {
      sectorSimSum += b.sectorSimMs[i];
      sectorWallSum += b.sectorWallMs[i];
    }
    if (
      b.frameCount < 100 ||
      b.sectorSimMs.length === 0 ||
      b.pauseDurationMs > b.wallDurationMs ||
      Math.abs(sectorSimSum - b.simDurationMs) > Math.max(500, b.simDurationMs * 0.08) ||
      Math.abs(sectorWallSum - activeWall) > Math.max(1500, activeWall * 0.15)
    ) {
      telemetryMismatch = true;
    }
  }

  if (!telemetryMismatch && logHasActivity && b.simDurationMs >= 8000) {
    if (b.inputMode === "keyboard") {
      const minEvents = Math.max(4, Math.floor(b.simDurationMs / 5000));
      if (b.rawInputEvents < minEvents) telemetryMismatch = true;
    } else if (b.inputMode === "analog") {
      if (b.uniquePadTimestamps < 10 && b.rawSteerChanges < 10) telemetryMismatch = true;
    } else if (b.inputMode === "touch") {
      if (b.rawSteerChanges < 10 && b.rawInputEvents < 4) telemetryMismatch = true;
    } else if (b.inputMode === "gamepad" || b.inputMode === "mixed") {
      if (b.uniquePadTimestamps < 10 && b.rawSteerChanges < 10 && b.rawInputEvents < 4) {
        telemetryMismatch = true;
      }
    }
  }

  if (telemetryMismatch) {
    flags.push("telemetry_log_mismatch");
  }

  // 2. Wall-clock vs Sim-clock timescale manipulation (slow-motion / speedhack / frame-advance TAS)
  let timescaleFlag = false;
  if (b.simDurationMs >= 8000) {
    const overallRatio = activeWall / b.simDurationMs;
    const speedhack = overallRatio < 0.91;
    const slowMo = overallRatio > (b.focusLossCount > 0 ? 1.75 : 1.38);
    let fastSectors = 0;
    let slowSectors = 0;
    for (let i = 0; i < b.sectorSimMs.length; i++) {
      if (b.sectorSimMs[i] < 2000) continue;
      const r = b.sectorWallMs[i] / b.sectorSimMs[i];
      if (r < 0.88) fastSectors++;
      else if (r > 1.42) slowSectors++;
    }
    const excusedSlow = b.focusLossCount > 0 ? Math.max(0, slowSectors - 1) : slowSectors;
    if (speedhack || slowMo || fastSectors + excusedSlow >= 2) {
      timescaleFlag = true;
    }
  }
  if (sessionElapsedMs !== undefined && b.wallDurationMs > sessionElapsedMs + 5000) {
    timescaleFlag = true;
  }
  if (
    b.client === "web" &&
    b.frameCount >= 300 &&
    b.singleTickFrameRatio > 0.85 &&
    b.frameDtMeanMs > 10
  ) {
    timescaleFlag = true;
  }
  if (timescaleFlag) {
    flags.push("timescale_manipulation");
  }

  // 3. Browser DOM Event Trust (synthetic dispatchEvent / automated scripts)
  if (b.client === "web" && b.untrustedEventCount > 0) {
    flags.push("synthetic_dom_events");
  }

  // 4. Keystroke Dwell-Time Biometrics (catches sub-human keyboard macros / PWM)
  if (b.keyPressCount >= 12) {
    const subRatio = b.subHumanTapCount / b.keyPressCount;
    const roboticUniform = b.keyPressCount >= 20 && b.keyDwellMinMs < 15 && b.keyDwellCv < 0.08;
    if ((b.subHumanTapCount >= 6 && subRatio >= 0.15) || roboticUniform) {
      flags.push("subhuman_key_dwell");
    }
  }

  // 5. Render / Poll Clock Micro-Jitter (headless deterministic loop vs real display)
  if (b.frameCount >= 300) {
    const minDtMean = b.client === "web" ? 1.0 : 0.1;
    if (b.frameDtStdMs < 0.015 || b.frameDtMeanMs < minDtMean) {
      flags.push("synthetic_frame_clock");
    }
  }

  return { tampered: false, parsed: b, flags };
}
