// Passive runtime behavioral telemetry collector for browser clients (ADR-009).
//
// Zero-allocation hot path: updates O(1) Welford online statistics on every
// driving frame and hardware/key event, then emits a compact RuntimeBehaviorV1
// JSON object bound to fnv1a64(LAPLOG) + sessionId when a lap completes.
// Never mutates physics inputs or LAPLOG bytes.

import { fnv1a64 } from "./track.js";

const DT_MS = 2.5; // 400 Hz canonical tick period
const SUBHUMAN_DWELL_MS = 22;
const ASSIST = ["easy", "normal", "pro"];

const round2 = (x) => Math.round(x * 100) / 100;
const round3 = (x) => Math.round(x * 1000) / 1000;

export class RuntimeBehaviorCollector {
  constructor() {
    this.reset();
  }

  reset(sessionId = undefined) {
    this.active = false;
    this.sessionId = sessionId;
    this.lapStartWallMs = 0;
    this.pauseStartMs = null;
    this.pauseDurationMs = 0;
    this.sectorPauseMs = 0;
    this.focusLossCount = 0;

    this.sectorStartWallMs = 0;
    this.sectorStartSimTicks = 0;
    this.sectorWallMs = [];
    this.sectorSimMs = [];

    this.frameCount = 0;
    this.frameDtMean = 0;
    this.frameDtM2 = 0;
    this.maxTickBatch = 0;
    this.singleTickFrames = 0;

    this.rawInputEvents = 0;
    this.untrustedEventCount = 0;
    this.uniquePadTimestamps = 0;
    this.lastPadTs = 0;

    this.keyDownAt = new Map();
    this.keyPressCount = 0;
    this.keyDwellMinMs = Infinity;
    this.keyDwellMean = 0;
    this.keyDwellM2 = 0;
    this.subHumanTapCount = 0;

    this.rawSteerChanges = 0;
    this.lastSteer = null;
    this.modeTicks = { analog: 0, gamepad: 0, keyboard: 0, touch: 0 };
    this.assist = undefined;
  }

  setSessionId(sessionId) {
    if (this.active) return;
    if (sessionId) this.sessionId = sessionId;
  }

  /** Label of the driving help: "easy", "normal" or "pro". When it changes in a lap
   *  the most help counts. */
  setAssist(level) {
    const rank = ASSIST.indexOf(level);
    if (rank < 0) return;
    if (!this.active || this.assist === undefined || rank < ASSIST.indexOf(this.assist)) this.assist = level;
  }

  beginLap(sessionId = undefined, nowMs = performance.now()) {
    if (this.active) return;
    if (sessionId) this.sessionId = sessionId;
    this.active = true;
    this.lapStartWallMs = nowMs;
    this.sectorStartWallMs = nowMs;
    this.sectorStartSimTicks = 0;
    this.pauseStartMs = null;
    this.pauseDurationMs = 0;
    this.sectorPauseMs = 0;
  }

  onPauseStart(nowMs = performance.now()) {
    if (!this.active || this.pauseStartMs !== null) return;
    this.pauseStartMs = nowMs;
    this.keyDownAt.clear();
  }

  onPauseEnd(nowMs = performance.now()) {
    if (!this.active || this.pauseStartMs === null) return;
    const delta = Math.max(0, nowMs - this.pauseStartMs);
    this.pauseDurationMs += delta;
    this.sectorPauseMs += delta;
    this.pauseStartMs = null;
  }

  onFocusLoss() {
    if (!this.active) return;
    this.focusLossCount++;
    this.keyDownAt.clear();
  }

  recordFrame(dtMs, ticksThisFrame) {
    if (!this.active || ticksThisFrame <= 0) return;
    if (!Number.isFinite(dtMs) || dtMs < 0) return;
    this.frameCount++;
    const delta = dtMs - this.frameDtMean;
    this.frameDtMean += delta / this.frameCount;
    this.frameDtM2 += delta * (dtMs - this.frameDtMean);
    if (ticksThisFrame > this.maxTickBatch) this.maxTickBatch = ticksThisFrame;
    if (ticksThisFrame === 1) this.singleTickFrames++;
  }

  recordKeyEvent(code, down, isTrusted = true, atMs = performance.now()) {
    if (!this.active || this.pauseStartMs !== null) return;
    this.rawInputEvents++;
    if (isTrusted === false) this.untrustedEventCount++;
    if (down) {
      if (!this.keyDownAt.has(code)) this.keyDownAt.set(code, atMs);
      return;
    }
    const start = this.keyDownAt.get(code);
    if (start === undefined) return;
    this.keyDownAt.delete(code);
    const dwell = atMs - start;
    if (!Number.isFinite(dwell) || dwell < 0 || dwell > 60_000) return;
    this.keyPressCount++;
    if (dwell < this.keyDwellMinMs) this.keyDwellMinMs = dwell;
    if (dwell < SUBHUMAN_DWELL_MS) this.subHumanTapCount++;
    const d = dwell - this.keyDwellMean;
    this.keyDwellMean += d / this.keyPressCount;
    this.keyDwellM2 += d * (dwell - this.keyDwellMean);
  }

  recordTick(source, padTs, qSteer) {
    if (!this.active) return;
    if (source === "analog") this.modeTicks.analog++;
    else if (source === "gamepad") this.modeTicks.gamepad++;
    else if (source === "touch") this.modeTicks.touch++;
    else this.modeTicks.keyboard++;

    if (padTs && padTs !== this.lastPadTs) {
      this.lastPadTs = padTs;
      this.uniquePadTimestamps++;
    }
    if (this.lastSteer !== null && qSteer !== this.lastSteer) {
      this.rawSteerChanges++;
    }
    this.lastSteer = qSteer;
  }

  recordSector(totalSimTicks, nowMs = performance.now()) {
    if (!this.active) return;
    const simTicks = Math.max(0, totalSimTicks - this.sectorStartSimTicks);
    const rawWall = Math.max(0, nowMs - this.sectorStartWallMs - this.sectorPauseMs);
    this.sectorWallMs.push(round2(rawWall));
    this.sectorSimMs.push(round2(simTicks * DT_MS));
    this.sectorStartWallMs = nowMs;
    this.sectorStartSimTicks = totalSimTicks;
    this.sectorPauseMs = 0;
  }

  resolveInputMode() {
    const { analog, gamepad, keyboard, touch } = this.modeTicks;
    const total = analog + gamepad + keyboard + touch;
    if (total === 0) return "keyboard";
    const activeModes = [analog, gamepad, keyboard, touch].filter((c) => c > total * 0.1).length;
    if (activeModes >= 2) return "mixed";
    const most = Math.max(analog, gamepad, keyboard, touch);
    return most === analog ? "analog" : most === gamepad ? "gamepad" : most === touch ? "touch" : "keyboard";
  }

  finalize(logBytes, simTicks, nowMs = performance.now()) {
    this.onPauseEnd(nowMs);
    if (this.active && simTicks > this.sectorStartSimTicks) {
      this.recordSector(simTicks, nowMs);
    }
    const wallDurationMs = this.active ? Math.max(0, nowMs - this.lapStartWallMs) : 0;
    const frameDtStdMs = this.frameCount > 1 ? Math.sqrt(this.frameDtM2 / (this.frameCount - 1)) : 0;
    const dwellStd = this.keyPressCount > 1 ? Math.sqrt(this.keyDwellM2 / (this.keyPressCount - 1)) : 0;
    const keyDwellCv = this.keyDwellMean > 1e-6 ? dwellStd / this.keyDwellMean : 0;
    const logHash = fnv1a64(logBytes).toString(16).padStart(16, "0");

    const payload = {
      v: 1,
      client: "web",
      inputMode: this.resolveInputMode(),
      logHash,
      ...(this.sessionId ? { sessionId: this.sessionId } : {}),
      simTicks,
      simDurationMs: round2(simTicks * DT_MS),
      wallDurationMs: round2(wallDurationMs),
      pauseDurationMs: round2(this.pauseDurationMs),
      focusLossCount: this.focusLossCount,
      sectorWallMs: this.sectorWallMs.slice(0, 16),
      sectorSimMs: this.sectorSimMs.slice(0, 16),
      frameCount: this.frameCount,
      frameDtMeanMs: round3(this.frameDtMean),
      frameDtStdMs: round3(frameDtStdMs),
      maxTickBatch: this.maxTickBatch,
      singleTickFrameRatio: this.frameCount > 0 ? round3(this.singleTickFrames / this.frameCount) : 0,
      rawInputEvents: this.rawInputEvents,
      untrustedEventCount: this.untrustedEventCount,
      uniquePadTimestamps: this.uniquePadTimestamps,
      keyPressCount: this.keyPressCount,
      keyDwellMinMs: Number.isFinite(this.keyDwellMinMs) ? round2(this.keyDwellMinMs) : 0,
      keyDwellMeanMs: round2(this.keyDwellMean),
      keyDwellCv: round3(keyDwellCv),
      subHumanTapCount: this.subHumanTapCount,
      rawSteerChanges: this.rawSteerChanges,
      ...(this.assist ? { assist: this.assist } : {}),
    };
    this.active = false;
    return payload;
  }
}
