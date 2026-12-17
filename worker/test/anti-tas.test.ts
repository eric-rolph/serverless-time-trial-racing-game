/// <reference types="node" />
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { verifyAndAnalyzeBehavior, type RuntimeBehaviorV1 } from "../src/behavior";
import { computeLapFingerprint, findReplayClone } from "../src/fingerprint";
import { analyzeTelemetry } from "../src/heuristics";
import {
  b64encode,
  BEHAVIOR_DOMAIN_TAG,
  fnv1a64,
  hex64,
  LAPLOG_MAGIC,
  LogFormatError,
  MAX_TICKS,
  parseLapLog,
  parseSubmitHeader,
  SIGNING_DOMAIN_TAG,
  TICK_RATE,
} from "../src/protocol";
import {
  issueSessionToken,
  resetSessionSecretCache,
  resolveSessionSecret,
  verifySessionToken,
} from "../src/session";
// @ts-expect-error Node script without .d.ts
import { computeLapFingerprint as sweeperComputeLapFingerprint, findReplayClone as sweeperFindReplayClone } from "../../tools/validate_pending.mjs";
// @ts-expect-error browser ES module has no separate .d.ts
import { RuntimeBehaviorCollector } from "../public/js/behavior.js";

const N = 8000; // 20 s at 400 Hz
const enc = new TextEncoder();

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

function toB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

async function makeKeypair() {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pub = new Uint8Array((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer);
  return { priv: kp.privateKey, pub };
}

async function signTagged(priv: CryptoKey, tag: string, payload: Uint8Array): Promise<string> {
  const t = enc.encode(tag);
  const msg = new Uint8Array(t.length + payload.length);
  msg.set(t, 0);
  msg.set(payload, t.length);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, priv, msg));
  return toB64(sig);
}

function packLapLog(
  steer: Int16Array,
  throttle: Uint16Array,
  brake: Uint16Array,
  flags: Uint16Array = new Uint16Array(steer.length),
  trackHash = 0x1122334455667788n,
): Uint8Array {
  const n = steer.length;
  const buf = new ArrayBuffer(20 + 8 * n + 12);
  const dv = new DataView(buf);
  dv.setUint32(0, LAPLOG_MAGIC, true);
  dv.setUint16(4, 1, true);
  dv.setUint16(6, TICK_RATE, true);
  dv.setBigUint64(8, trackHash, true);
  dv.setUint32(16, n, true);
  for (let i = 0; i < n; i++) {
    const o = 20 + 8 * i;
    dv.setInt16(o, steer[i], true);
    dv.setUint16(o + 2, throttle[i], true);
    dv.setUint16(o + 4, brake[i], true);
    dv.setUint16(o + 6, flags[i], true);
  }
  dv.setBigUint64(20 + 8 * n, 0xabcdef0123456789n, true);
  dv.setUint32(28 + 8 * n, n, true);
  return new Uint8Array(buf);
}

/** Realistic direct-drive wheel + load-cell pedals with correlated neuromuscular motion + tiny ADC floor. */
function honestAnalogWheelLap(seed = 101) {
  const rnd = lcg(seed);
  const steer = new Int16Array(N);
  const throttle = new Uint16Array(N);
  const brake = new Uint16Array(N);
  const flags = new Uint16Array(N);

  // Correlated neuromuscular micro-drift (AR(1) low-frequency hand movement) + realistic ±3 count ADC noise
  let handDrift = 0;
  let footDrift = 0;
  for (let i = 0; i < N; i++) {
    handDrift = 0.96 * handDrift + (rnd() - 0.5) * 45;
    footDrift = 0.95 * footDrift + (rnd() - 0.5) * 80;
    const adcSteer = Math.round((rnd() - 0.5) * 8); // ±4 counts real 16-bit encoder floor
    const corner =
      15000 * Math.sin((2 * Math.PI * i) / 2600 + seed * 0.1) +
      6000 * Math.cos((2 * Math.PI * i) / 900);
    steer[i] = Math.max(-32767, Math.min(32767, Math.round(corner + handDrift + adcSteer)));

    const phase = (i % 2000) / 2000;
    const rawT = phase < 0.65 ? 0.92 - 0.25 * Math.sin(phase * 6) : Math.max(0, (0.75 - phase) * 8);
    const rawB = phase >= 0.68 && phase < 0.92 ? Math.sin(((phase - 0.68) / 0.24) * Math.PI) * 0.85 : 0;
    throttle[i] = Math.max(0, Math.min(65535, Math.round(rawT * 65535 + footDrift)));
    brake[i] = Math.max(0, Math.min(65535, Math.round(rawB * 65535 + (rawB > 0.05 ? footDrift * 0.5 : 0))));
  }
  // Honest 8-tick auto-shifter pulses every 1200 ticks (AUTO_PULSE_S = 0.02s = 8 ticks)
  for (let i = 900; i + 8 < N; i += 1200) {
    for (let k = 0; k < 8; k++) flags[i + k] = 0x0002;
  }
  return { steer, throttle, brake, flags };
}

/** Realistic gamepad with center deadzone straightaways and analog triggers. */
function honestGamepadLap() {
  const rnd = lcg(77);
  const steer = new Int16Array(N);
  const throttle = new Uint16Array(N);
  const brake = new Uint16Array(N);
  const flags = new Uint16Array(N);
  let drift = 0;
  for (let i = 0; i < N; i++) {
    drift = 0.94 * drift + (rnd() - 0.5) * 40;
    // 55% straightaways with dead-zero center deadzone; 45% smooth corner arcs
    const seg = i % 2000;
    if (seg < 1100) {
      steer[i] = 0;
      throttle[i] = 65535;
    } else {
      const t = (seg - 1100) / 900;
      const arc = Math.sin(t * Math.PI) * 19000 * (i < 4000 ? 1 : -1);
      steer[i] = Math.round(arc + drift + (rnd() - 0.5) * 6);
      throttle[i] = Math.round((0.35 + 0.65 * Math.cos(t * Math.PI) ** 2) * 65535);
      brake[i] = t < 0.25 ? Math.round(Math.sin((t / 0.25) * Math.PI) * 52000) : 0;
    }
  }
  return { steer, throttle, brake, flags };
}

/** Realistic browser keyboard driver with kbAssist ramping + held sweepers. */
function honestKeyboardAssistLap() {
  const steer = new Int16Array(N);
  const throttle = new Uint16Array(N);
  const brake = new Uint16Array(N);
  const flags = new Uint16Array(N);
  let kSteer = 0;
  let kTh = 0;
  let kBr = 0;
  const move = (cur: number, tgt: number, step: number) =>
    cur + Math.max(-step, Math.min(step, tgt - cur));

  for (let i = 0; i < N; i++) {
    const seg = i % 1600;
    const dir = seg >= 500 && seg < 950 ? 1 : seg >= 1150 && seg < 1450 ? -1 : 0;
    const brHeld = seg >= 420 && seg < 560;
    const thHeld = !brHeld;
    const dt = 0.0025;
    kSteer = move(kSteer, dir, (dir === 0 ? 5 : 2.9) * dt);
    // Speed varies across lap so speedSteerCap varies gently as in input.js
    const speed = 28 + 18 * Math.sin((2 * Math.PI * i) / 1600);
    const cap = Math.min(1, 0.15 + 51 / (speed * speed + 18));
    const shaped = kSteer * (0.42 + 0.58 * Math.abs(kSteer)) * cap;
    kTh = move(kTh, thHeld ? 1 : 0, (thHeld ? 3.6 : 12) * dt);
    kBr = move(kBr, brHeld ? 1 : 0, (brHeld ? 6 : 14) * dt);

    steer[i] = Math.round(shaped * 32767);
    throttle[i] = Math.round(kTh * 65535);
    brake[i] = Math.round(kBr * 65535);
  }
  return { steer, throttle, brake, flags };
}

function makeBaseBehavior(
  logHash: string,
  overrides: Partial<RuntimeBehaviorV1> = {},
): RuntimeBehaviorV1 {
  return {
    v: 1,
    client: "web",
    inputMode: "analog",
    logHash,
    sessionId: "sid-honest-001",
    simTicks: N,
    simDurationMs: 20_000,
    wallDurationMs: 20_120,
    pauseDurationMs: 0,
    focusLossCount: 0,
    sectorWallMs: [6700, 6680, 6740],
    sectorSimMs: [6667, 6667, 6666],
    frameCount: 1200,
    frameDtMeanMs: 16.67,
    frameDtStdMs: 0.85,
    maxTickBatch: 8,
    singleTickFrameRatio: 0,
    rawInputEvents: 0,
    untrustedEventCount: 0,
    uniquePadTimestamps: 1180,
    keyPressCount: 0,
    keyDwellMinMs: 0,
    keyDwellMeanMs: 0,
    keyDwellCv: 0,
    subHumanTapCount: 0,
    rawSteerChanges: 7600,
    ...overrides,
  };
}

describe("Anti-TAS: honest drivers remain 100% unflagged", () => {
  it("passes honest direct-drive wheel + auto-shifter + session + signed behavior with 0 flags", async () => {
    const lap = honestAnalogWheelLap();
    const raw = packLapLog(lap.steer, lap.throttle, lap.brake, lap.flags);
    const parsed = parseLapLog(raw);
    const logHash64 = fnv1a64(raw);

    const secret = enc.encode("test-hmac-secret-at-least-16-bytes");
    const t0 = 1_700_000_000_000;
    const { token, payload } = await issueSessionToken(secret, "1122334455667788", "aabbccddeeff0011", t0);
    const sv = await verifySessionToken(secret, token, "1122334455667788", "aabbccddeeff0011", 20_000, t0 + 21_500);
    expect(sv.ok).toBe(true);
    expect(sv.tampered).toBe(false);
    expect(sv.flags).toEqual([]);

    const { priv, pub } = await makeKeypair();
    const beh = makeBaseBehavior(hex64(logHash64), { sessionId: payload.sid });
    const bJson = JSON.stringify(beh);
    const bSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(bJson));

    const bv = await verifyAndAnalyzeBehavior(pub, bJson, bSig, parsed, logHash64, payload.sid);
    expect(bv.tampered).toBe(false);
    expect(bv.flags).toEqual([]);

    const hv = analyzeTelemetry(parsed.steer, parsed.throttle, parsed.brake, parsed.flags, {
      inputMode: bv.parsed?.inputMode,
    });
    expect(hv.flags).toEqual([]);
    expect(hv.rejected).toBe(false);
  });

  it("passes honest gamepad driver with long center-deadzone straightaways", () => {
    const lap = honestGamepadLap();
    const hv = analyzeTelemetry(lap.steer, lap.throttle, lap.brake, lap.flags, { inputMode: "gamepad" });
    expect(hv.flags).toEqual([]);
    expect(hv.rejected).toBe(false);
  });

  it("passes honest keyboard driver (kbAssist + pauses + natural key dwells) end-to-end via RuntimeBehaviorCollector", async () => {
    const lap = honestKeyboardAssistLap();
    const raw = packLapLog(lap.steer, lap.throttle, lap.brake, lap.flags);
    const parsed = parseLapLog(raw);
    const logHash64 = fnv1a64(raw);

    // Feed real RuntimeBehaviorCollector from worker/public/js/behavior.js
    const collector = new RuntimeBehaviorCollector();
    const rnd = lcg(19);
    const sid = "sid-kb-live-42";
    collector.reset(sid);
    collector.beginLap(sid, 1000);

    let now = 1000;
    let tick = 0;
    // Simulate 1200 browser rAF frames (~60 Hz with real display jitter) + one 4 s pause mid-lap
    for (let f = 0; f < 1200 && tick < N; f++) {
      if (f === 500) {
        collector.onPauseStart(now);
        now += 4000;
        collector.onPauseEnd(now);
      }
      const dt = 15.8 + rnd() * 1.8; // realistic 60 Hz display jitter (std ~0.52 ms)
      now += dt;
      const step = Math.min(N - tick, Math.round(dt / 2.5));
      for (let k = 0; k < step; k++) {
        collector.recordTick("keyboard", 0, lap.steer[tick]);
        tick++;
        if (tick === 2667 || tick === 5334) collector.recordSector(tick, now);
      }
      collector.recordFrame(dt, step);
      // Natural human key presses (80-320 ms dwell) every ~35 frames
      if (f % 35 === 0) {
        const dwell = 85 + rnd() * 235;
        collector.recordKeyEvent("KeyD", true, true, now);
        collector.recordKeyEvent("KeyD", false, true, now + dwell);
      }
    }
    const payload = collector.finalize(raw, N, now);
    expect(payload.inputMode).toBe("keyboard");
    expect(payload.pauseDurationMs).toBeGreaterThanOrEqual(3999);

    const { priv, pub } = await makeKeypair();
    const bJson = JSON.stringify(payload);
    const bSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(bJson));
    const bv = await verifyAndAnalyzeBehavior(pub, bJson, bSig, parsed, logHash64, sid);
    expect(bv.tampered).toBe(false);
    expect(bv.flags).toEqual([]);

    const hv = analyzeTelemetry(parsed.steer, parsed.throttle, parsed.brake, parsed.flags, {
      inputMode: bv.parsed?.inputMode,
    });
    expect(hv.flags).toEqual([]);
    expect(hv.rejected).toBe(false);
  });

  it.each([60, 120])("passes honest %i Hz zero-order-hold browser DD wheel over 90 s (36,000 ticks, ±4 count ADC noise)", (hz) => {
    const T = 36_000; // 90 s at 400 Hz
    const rnd = lcg(hz === 60 ? 6001 : 12001);
    const steer = new Int16Array(T);
    const throttle = new Uint16Array(T);
    const brake = new Uint16Array(T);
    const flags = new Uint16Array(T);

    let lastFrame = -1;
    let handDrift = 0;
    let footDrift = 0;
    let heldSteer = 0;
    let heldThrottle = 65535;
    let heldBrake = 0;

    for (let i = 0; i < T; i++) {
      const frame = Math.floor((i * hz) / TICK_RATE);
      if (frame !== lastFrame) {
        lastFrame = frame;
        handDrift = 0.94 * handDrift + (rnd() - 0.5) * 40;
        footDrift = 0.93 * footDrift + (rnd() - 0.5) * 70;
        const adcSteer = Math.round((rnd() - 0.5) * 8); // ±4 counts
        const adcPedal = Math.round((rnd() - 0.5) * 8);
        const seg = i % 3600;
        let corner: number;
        if (seg < 600) {
          // Gentle steady long sweeper (exercises quiet non-deadzone windows with ZOH + ±4 count ADC floor)
          corner = 7200 + 80 * Math.sin((2 * Math.PI * seg) / 600);
        } else {
          corner =
            16000 * Math.sin((2 * Math.PI * i) / 3100) +
            6500 * Math.cos((2 * Math.PI * i) / 1050);
        }
        heldSteer = Math.max(-32767, Math.min(32767, Math.round(corner + handDrift + adcSteer)));

        const phase = (i % 2400) / 2400;
        const rawT = phase < 0.65 ? 0.9 - 0.22 * Math.sin(phase * 6) : Math.max(0, (0.74 - phase) * 9);
        const rawB = phase >= 0.68 && phase < 0.92 ? Math.sin(((phase - 0.68) / 0.24) * Math.PI) * 0.85 : 0;
        heldThrottle = Math.max(0, Math.min(65535, Math.round(rawT * 65535 + footDrift + adcPedal)));
        heldBrake = Math.max(
          0,
          Math.min(65535, Math.round(rawB * 65535 + (rawB > 0.05 ? footDrift * 0.5 + adcPedal : 0))),
        );
      }
      steer[i] = heldSteer;
      throttle[i] = heldThrottle;
      brake[i] = heldBrake;
    }
    for (let i = 1000; i + 8 < T; i += 1400) {
      for (let k = 0; k < 8; k++) flags[i + k] = 0x0002;
    }

    const hv = analyzeTelemetry(steer, throttle, brake, flags, { inputMode: "analog" });
    expect(hv.flags).toEqual([]);
    expect(hv.rejected).toBe(false);
  });

  it.each([8, 10])("passes honest 125 Hz %i-bit gamepad over 90 s (36,000 ticks)", (bits) => {
    const T = 36_000; // 90 s at 400 Hz
    const rnd = lcg(bits === 8 ? 8125 : 10125);
    const halfLevels = (1 << (bits - 1)) - 1;
    const fullLevels = (1 << bits) - 1;
    const steer = new Int16Array(T);
    const throttle = new Uint16Array(T);
    const brake = new Uint16Array(T);
    const flags = new Uint16Array(T);

    let lastPoll = -1;
    let drift = 0;
    let heldSteer = 0;
    let heldThrottle = 65535;
    let heldBrake = 0;

    for (let i = 0; i < T; i++) {
      const poll = Math.floor((i * 125) / TICK_RATE);
      if (poll !== lastPoll) {
        lastPoll = poll;
        drift = 0.92 * drift + (rnd() - 0.5) * 0.04;
        const seg = i % 2400;
        if (seg < 1000) {
          // Straightaway in center deadzone
          heldSteer = 0;
          heldThrottle = 65535;
          heldBrake = 0;
        } else {
          const t = (seg - 1000) / 1400;
          const dir = Math.floor(i / 2400) % 2 === 0 ? 1 : -1;
          const rawS = dir * (0.72 * Math.sin(t * Math.PI) + 0.14 * Math.sin(t * 3 * Math.PI)) + drift;
          const clampedS = Math.max(-1, Math.min(1, rawS));
          heldSteer = Math.round((Math.round(clampedS * halfLevels) / halfLevels) * 32767);

          const rawT = Math.max(0, Math.min(1, 0.35 + 0.65 * Math.cos(t * Math.PI) ** 2 + drift * 0.3));
          heldThrottle = Math.round((Math.round(rawT * fullLevels) / fullLevels) * 65535);

          const rawB = t < 0.3 ? Math.max(0, Math.min(1, Math.sin((t / 0.3) * Math.PI) * 0.85)) : 0;
          heldBrake = Math.round((Math.round(rawB * fullLevels) / fullLevels) * 65535);
        }
      }
      steer[i] = heldSteer;
      throttle[i] = heldThrottle;
      brake[i] = heldBrake;
    }

    const hv = analyzeTelemetry(steer, throttle, brake, flags, { inputMode: "gamepad" });
    expect(hv.flags).toEqual([]);
    expect(hv.rejected).toBe(false);
  });

  it("passes unassisted keyboard (kbAssist.enabled = false, 90 s) + Shift 50% fine-control holds + response = 0.6", () => {
    const T = 36_000; // 90 s at 400 Hz
    const steer = new Int16Array(T);
    const throttle = new Uint16Array(T);
    const brake = new Uint16Array(T);
    const flags = new Uint16Array(T);
    const response = 0.6;
    const dt = 1 / TICK_RATE;
    const move = (cur: number, tgt: number, step: number) =>
      cur + Math.max(-step, Math.min(step, tgt - cur));

    let kSteer = 0;
    let kTh = 0;
    let kBr = 0;

    for (let i = 0; i < T; i++) {
      const seg = i % 1800;
      const fine = seg >= 300 && seg < 1100; // sustained Shift fine-control window
      const travel = fine ? 0.5 : 1.0;
      // Mix of taps, counter-turns, and sweepers so steering has natural movement and never exceeds keyboardMaxSteerStep
      let dir = 0;
      if (seg >= 360 && seg < 520) dir = 1;
      else if (seg >= 560 && seg < 680) dir = -1;
      else if (seg >= 800 && seg < 960) dir = 1;
      else if (seg >= 1200 && seg < 1360) dir = -1;
      else if (seg >= 1450 && seg < 1560) dir = 1;

      const brHeld = (seg >= 300 && seg < 480) || (seg >= 1140 && seg < 1260);
      const gas = !brHeld;

      if (dir * kSteer < 0) {
        kSteer = move(kSteer, 0, 9 * dt);
      } else {
        const rate = !dir ? 5 : 2.9 * response * (fine ? 0.55 : 1);
        kSteer = move(kSteer, dir * travel, rate * dt);
      }
      // kbAssist.enabled = false => speedSteerCap() = 1
      const shaped = kSteer * (0.42 + 0.58 * Math.abs(kSteer));
      kTh = move(kTh, gas ? travel : 0, (gas ? 3.6 : 12) * dt);
      kBr = move(kBr, brHeld ? travel : 0, (brHeld ? 6 : 14) * dt);

      steer[i] = Math.round(shaped * 32767);
      throttle[i] = Math.round(kTh * 65535);
      brake[i] = Math.round(kBr * 65535);
    }

    // Confirm substantial 50% Shift fine-control holds (32768) exist on both pedals
    const halfThrottleTicks = throttle.filter((v) => Math.abs(v - 32768) <= 2).length;
    const halfBrakeTicks = brake.filter((v) => Math.abs(v - 32768) <= 2).length;
    expect(halfThrottleTicks).toBeGreaterThan(2000);
    expect(halfBrakeTicks).toBeGreaterThan(1500);

    const hv = analyzeTelemetry(steer, throttle, brake, flags, { inputMode: "keyboard" });
    expect(hv.flags).toEqual([]);
    expect(hv.rejected).toBe(false);
  });

  it("passes honest unassisted keyboard (response=0.6, Shift fine holds) with 2 mid-corner pauses (16500->0) and 1 handbrake drift snap (9000-count step)", () => {
    const T = 36_000;
    const steer = new Int16Array(T);
    const throttle = new Uint16Array(T);
    const brake = new Uint16Array(T);
    const flags = new Uint16Array(T);
    const response = 0.6;
    const dt = 1 / TICK_RATE;
    const move = (cur: number, tgt: number, step: number) =>
      cur + Math.max(-step, Math.min(step, tgt - cur));

    let kSteer = 0;
    let kTh = 0;
    let kBr = 0;
    let pauseRemain = 0;
    let pausesInjected = 0;
    let handbrakeSnapDone = false;

    for (let i = 0; i < T; i++) {
      const seg = i % 1800;
      const fine = seg >= 300 && seg < 1100;
      const travel = fine ? 0.5 : 1.0;

      // Inject 2 mid-corner pauses dropping >=16500 -> 0 in 1 tick, then resuming from 0
      if (
        pauseRemain === 0 &&
        i > 0 &&
        ((pausesInjected === 0 && i >= 6_000) || (pausesInjected === 1 && i >= 18_000)) &&
        Math.abs(steer[i - 1]) >= 16_500
      ) {
        pausesInjected++;
        pauseRemain = 120;
      }

      if (pauseRemain > 0) {
        pauseRemain--;
        kSteer = 0;
        kTh = 0;
        kBr = 0;
        steer[i] = 0;
        throttle[i] = 0;
        brake[i] = 0;
        continue;
      }

      // Inject 1 handbrake drift countersteer snap (~9000 counts in 1 tick) from centered steer
      if (!handbrakeSnapDone && i >= 27_000 && steer[i - 1] === 0) {
        handbrakeSnapDone = true;
        kSteer = 0.4158; // shaped = 0.4158 * (0.42 + 0.58 * 0.4158) => ~9001 counts
        steer[i] = Math.round(kSteer * (0.42 + 0.58 * Math.abs(kSteer)) * 32767);
        throttle[i] = Math.round(kTh * 65535);
        brake[i] = Math.round(kBr * 65535);
        continue;
      }

      let dir = 0;
      if (seg >= 360 && seg < 520) dir = 1;
      else if (seg >= 560 && seg < 680) dir = -1;
      else if (seg >= 800 && seg < 960) dir = 1;
      else if (seg >= 1200 && seg < 1360) dir = -1;
      else if (seg >= 1450 && seg < 1560) dir = 1;

      const brHeld = (seg >= 300 && seg < 480) || (seg >= 1140 && seg < 1260);
      const gas = !brHeld;

      if (dir * kSteer < 0) {
        kSteer = move(kSteer, 0, 9 * dt);
      } else {
        const rate = !dir ? 5 : 2.9 * response * (fine ? 0.55 : 1);
        kSteer = move(kSteer, dir * travel, rate * dt);
      }
      const shaped = kSteer * (0.42 + 0.58 * Math.abs(kSteer));
      kTh = move(kTh, gas ? travel : 0, (gas ? 3.6 : 12) * dt);
      kBr = move(kBr, brHeld ? travel : 0, (brHeld ? 6 : 14) * dt);

      steer[i] = Math.round(shaped * 32767);
      throttle[i] = Math.round(kTh * 65535);
      brake[i] = Math.round(kBr * 65535);
    }

    expect(pausesInjected).toBe(2);
    expect(handbrakeSnapDone).toBe(true);
    let largeSteps = 0;
    for (let i = 1; i < T; i++) {
      if (Math.abs(steer[i] - steer[i - 1]) > 4000) largeSteps++;
    }
    expect(largeSteps).toBe(3);

    const hv = analyzeTelemetry(steer, throttle, brake, flags, { inputMode: "keyboard" });
    expect(hv.metrics.slewViolations).toBe(2);
    expect(hv.flags).toEqual([]);
    expect(hv.rejected).toBe(false);
  });

  it("passes 12 Hz ±450-count DD FFB kerb oscillation across 30% of windows", () => {
    const lap = honestAnalogWheelLap(707);
    const totalWindows = Math.floor(N / 400); // 20 windows
    const kerbWindows = Math.round(totalWindows * 0.3); // 6 windows (30%)
    for (let w = 0; w < kerbWindows; w++) {
      const start = w * 3 * 400; // spread across lap
      for (let j = 0; j < 400 && start + j < N; j++) {
        const idx = start + j;
        const kerb = Math.round(450 * Math.sin((2 * Math.PI * 12 * idx) / TICK_RATE));
        lap.steer[idx] = Math.max(-32767, Math.min(32767, lap.steer[idx] + kerb));
      }
    }
    const hv = analyzeTelemetry(lap.steer, lap.throttle, lap.brake, lap.flags, { inputMode: "analog" });
    expect(hv.flags).toEqual([]);
    expect(hv.rejected).toBe(false);
  });

  it("passes a single 10-tick (25 ms) Q+E shift rollover while flagging 6+ repeated simultaneous episodes", () => {
    const lap = honestAnalogWheelLap(818);
    // Single accidental 10-tick (25 ms) Q+E keyboard rollover
    const rolloverFlags = lap.flags.slice();
    for (let k = 0; k < 10; k++) rolloverFlags[2500 + k] = 0x0006;
    const honest = analyzeTelemetry(lap.steer, lap.throttle, lap.brake, rolloverFlags, { inputMode: "analog" });
    expect(honest.flags).toEqual([]);
    expect(honest.rejected).toBe(false);

    // 6 repeated distinct simultaneous Q+E episodes (only 60 total ticks < 120, but >= 6 episodes -> flagged!)
    const spamFlags = lap.flags.slice();
    for (let ep = 0; ep < 6; ep++) {
      const base = 1000 + ep * 900;
      for (let k = 0; k < 10; k++) spamFlags[base + k] = 0x0006;
    }
    const flagged = analyzeTelemetry(lap.steer, lap.throttle, lap.brake, spamFlags, { inputMode: "analog" });
    expect(flagged.flags).toContain("shift_bot_spam");
  });

  it("passes honest browser alt-tab pause (focusLossCount: 1, pauseDurationMs: 5000, sectorWallMs ≈ sectorSimMs)", async () => {
    const lap = honestAnalogWheelLap(909);
    const raw = packLapLog(lap.steer, lap.throttle, lap.brake, lap.flags);
    const parsed = parseLapLog(raw);
    const logHash64 = fnv1a64(raw);
    const { priv, pub } = await makeKeypair();

    const beh = makeBaseBehavior(hex64(logHash64), {
      focusLossCount: 1,
      pauseDurationMs: 5000,
      wallDurationMs: 25_120,
      sectorWallMs: [6700, 6680, 6740],
      sectorSimMs: [6667, 6667, 6666],
    });
    const bJson = JSON.stringify(beh);
    const bSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(bJson));

    const bv = await verifyAndAnalyzeBehavior(pub, bJson, bSig, parsed, logHash64, beh.sessionId, 26_000);
    expect(bv.tampered).toBe(false);
    expect(bv.flags).toEqual([]);

    const hv = analyzeTelemetry(parsed.steer, parsed.throttle, parsed.brake, parsed.flags, {
      inputMode: bv.parsed?.inputMode,
    });
    expect(hv.flags).toEqual([]);
    expect(hv.rejected).toBe(false);
  });

  it("passes native uncapped FPS client (frameDtMeanMs: 0.4, frameDtStdMs: 0.08)", async () => {
    const lap = honestAnalogWheelLap(404);
    const raw = packLapLog(lap.steer, lap.throttle, lap.brake, lap.flags);
    const parsed = parseLapLog(raw);
    const logHash64 = fnv1a64(raw);
    const { priv, pub } = await makeKeypair();

    const beh = makeBaseBehavior(hex64(logHash64), {
      client: "native",
      frameCount: 50_000,
      frameDtMeanMs: 0.4,
      frameDtStdMs: 0.08,
      singleTickFrameRatio: 0.99,
    });
    const bJson = JSON.stringify(beh);
    const bSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(bJson));

    const bv = await verifyAndAnalyzeBehavior(pub, bJson, bSig, parsed, logHash64, beh.sessionId);
    expect(bv.tampered).toBe(false);
    expect(bv.flags).toEqual([]);

    const hv = analyzeTelemetry(parsed.steer, parsed.throttle, parsed.brake, parsed.flags, {
      inputMode: bv.parsed?.inputMode,
    });
    expect(hv.flags).toEqual([]);
    expect(hv.rejected).toBe(false);
  });
});

describe("Anti-TAS: adversarial attacks are detected and rejected", () => {
  it("defeats ADR-006 noise-injection evasion (spline + synthetic white noise on steer & throttle)", () => {
    const rnd = lcg(314);
    const steer = new Int16Array(N);
    const throttle = new Uint16Array(N);
    const brake = new Uint16Array(N);
    for (let i = 0; i < N; i++) {
      const sBase = 16000 * Math.sin((2 * Math.PI * i) / 2400);
      const tBase = 38000 + 18000 * Math.sin((2 * Math.PI * i) / 1800);
      // Attacker injects i.i.d. white noise to evade spline_smooth / no_sensor_noise
      steer[i] = Math.round(sBase + (rnd() - 0.5) * 180);
      throttle[i] = Math.round(tBase + (rnd() - 0.5) * 260);
    }
    const hv = analyzeTelemetry(steer, throttle, brake);
    expect(hv.flags).toContain("synthetic_dither");
    expect(hv.metrics.syntheticDitherDetected).toBe(true);
  });

  it("defeats flat-plateau TAS disguised with uniform box dither", () => {
    const rnd = lcg(999);
    const steer = new Int16Array(N);
    const levels = [0, 15000, -22000, 8000, 0, -15000, 26000, 0];
    for (let i = 0; i < N; i++) {
      const base = levels[Math.floor(i / (N / levels.length))];
      steer[i] = Math.round(base + (rnd() - 0.5) * 200);
    }
    const hv = analyzeTelemetry(steer);
    expect(hv.flags).toContain("synthetic_dither");
  });

  it("rejects binary PWM keyboard throttle macro + sub-human key dwell", async () => {
    const lap = honestKeyboardAssistLap();
    // Inject 60% PWM throttle macro (3 ticks ON, 2 ticks OFF = 7.5 ms / 5 ms)
    for (let i = 1000; i < 4000; i++) {
      lap.throttle[i] = i % 5 < 3 ? 65535 : 0;
    }
    const hv = analyzeTelemetry(lap.steer, lap.throttle, lap.brake, lap.flags, { inputMode: "keyboard" });
    expect(hv.flags).toContain("pwm_micro_pulse");
    expect(hv.metrics.pwmMicroPulses).toBeGreaterThan(100);

    // Pair with RuntimeBehaviorV1 reporting 8 ms macro key dwells
    const raw = packLapLog(lap.steer, lap.throttle, lap.brake, lap.flags);
    const parsed = parseLapLog(raw);
    const logHash64 = fnv1a64(raw);
    const { priv, pub } = await makeKeypair();
    const beh = makeBaseBehavior(hex64(logHash64), {
      inputMode: "keyboard",
      rawInputEvents: 240,
      keyPressCount: 120,
      keyDwellMinMs: 7.5,
      keyDwellMeanMs: 8.2,
      keyDwellCv: 0.04,
      subHumanTapCount: 118,
    });
    const bJson = JSON.stringify(beh);
    const bSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(bJson));
    const bv = await verifyAndAnalyzeBehavior(pub, bJson, bSig, parsed, logHash64, beh.sessionId);
    expect(bv.flags).toContain("subhuman_key_dwell");
    expect(hv.flags.length + bv.flags.length).toBeGreaterThanOrEqual(2);
  });

  it("flags closed-loop PID/MPC 20 Hz steering hunting (hf_bot_oscillation)", () => {
    const lap = honestAnalogWheelLap(55);
    // Superimpose sustained 20 Hz closed-loop PID hunting (±750 counts)
    for (let i = 0; i < N; i++) {
      const hunt = Math.round(750 * Math.sin((2 * Math.PI * 20 * i) / 400));
      lap.steer[i] = Math.max(-32767, Math.min(32767, lap.steer[i] + hunt));
    }
    const hv = analyzeTelemetry(lap.steer, lap.throttle, lap.brake, lap.flags);
    expect(hv.flags).toContain("hf_bot_oscillation");
    expect(hv.metrics.hfOscillationRatio).toBeGreaterThan(0.8);
  });

  it("flags sub-human 2-tick shift-spam bot while passing 8-tick auto-shifter", () => {
    const lap = honestAnalogWheelLap(12);
    // Clean auto-shifter lap has 0 shift anomalies
    const clean = analyzeTelemetry(lap.steer, lap.throttle, lap.brake, lap.flags);
    expect(clean.flags).not.toContain("shift_bot_spam");

    // Inject 20 sub-human 2-tick (5 ms) shift bursts
    const botFlags = new Uint16Array(N);
    for (let k = 1; k <= 20; k++) {
      const idx = k * 300;
      botFlags[idx] = 0x0002;
      botFlags[idx + 1] = 0x0002;
    }
    const bot = analyzeTelemetry(lap.steer, lap.throttle, lap.brake, botFlags);
    expect(bot.flags).toContain("shift_bot_spam");
  });

  it("flags offline instant solver upload via stateless server session wall-clock lower bound", async () => {
    const secret = enc.encode("test-hmac-secret-at-least-16-bytes");
    const t0 = 1_700_000_000_000;
    const { token } = await issueSessionToken(secret, "1122334455667788", "aabbccddeeff0011", t0);
    // Claiming an 85-second lap only 3 seconds after requesting /api/session -> impossible!
    const sv = await verifySessionToken(secret, token, "1122334455667788", "aabbccddeeff0011", 85_000, t0 + 3_000);
    expect(sv.ok).toBe(true);
    expect(sv.tampered).toBe(false);
    expect(sv.flags).toContain("session_clock_impossible");
  });

  it("flags 0.25x slow-motion frame-advance TAS without focus loss (timescale_manipulation)", async () => {
    const lap = honestAnalogWheelLap(33);
    const raw = packLapLog(lap.steer, lap.throttle, lap.brake, lap.flags);
    const parsed = parseLapLog(raw);
    const logHash64 = fnv1a64(raw);
    const { priv, pub } = await makeKeypair();

    const beh = makeBaseBehavior(hex64(logHash64), {
      wallDurationMs: 80_000, // 4x real time for a 20 s lap
      pauseDurationMs: 0,
      focusLossCount: 0,
      sectorWallMs: [26_500, 26_700, 26_800],
      sectorSimMs: [6667, 6667, 6666],
    });
    const bJson = JSON.stringify(beh);
    const bSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(bJson));
    const bv = await verifyAndAnalyzeBehavior(pub, bJson, bSig, parsed, logHash64, beh.sessionId);
    expect(bv.tampered).toBe(false);
    expect(bv.flags).toContain("timescale_manipulation");
  });

  it("rejects synthetic DOM dispatchEvent automation + deterministic headless clock", async () => {
    const lap = honestKeyboardAssistLap();
    const raw = packLapLog(lap.steer, lap.throttle, lap.brake, lap.flags);
    const parsed = parseLapLog(raw);
    const logHash64 = fnv1a64(raw);
    const { priv, pub } = await makeKeypair();

    const beh = makeBaseBehavior(hex64(logHash64), {
      client: "web",
      inputMode: "keyboard",
      frameCount: 1200,
      frameDtMeanMs: 16.667,
      frameDtStdMs: 0.0, // synthetic headless deterministic clock
      rawInputEvents: 40,
      untrustedEventCount: 40, // synthetic dispatchEvent
      keyPressCount: 20,
      keyDwellMinMs: 120,
      keyDwellMeanMs: 200,
      keyDwellCv: 0.25,
    });
    const bJson = JSON.stringify(beh);
    const bSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(bJson));
    const bv = await verifyAndAnalyzeBehavior(pub, bJson, bSig, parsed, logHash64, beh.sessionId);
    expect(bv.flags).toContain("synthetic_dom_events");
    expect(bv.flags).toContain("synthetic_frame_clock");
    expect(bv.flags.length).toBeGreaterThanOrEqual(2);
  });

  it("flags active log claiming keyboard mode with zero raw OS/DOM input events (telemetry_log_mismatch)", async () => {
    const lap = honestKeyboardAssistLap();
    const raw = packLapLog(lap.steer, lap.throttle, lap.brake, lap.flags);
    const parsed = parseLapLog(raw);
    const logHash64 = fnv1a64(raw);
    const { priv, pub } = await makeKeypair();

    const beh = makeBaseBehavior(hex64(logHash64), {
      inputMode: "keyboard",
      rawInputEvents: 0,
      keyPressCount: 0,
    });
    const bJson = JSON.stringify(beh);
    const bSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(bJson));
    const bv = await verifyAndAnalyzeBehavior(pub, bJson, bSig, parsed, logHash64, beh.sessionId);
    expect(bv.flags).toContain("telemetry_log_mismatch");
  });

  it("hard-rejects tampered session tokens, swapped LAPLOGs, and domain-confused signatures", async () => {
    const secret = enc.encode("test-hmac-secret-at-least-16-bytes");
    const t0 = 1_700_000_000_000;
    const { token, payload } = await issueSessionToken(secret, "1122334455667788", "aabbccddeeff0011", t0);

    // Tampered MAC
    const badToken = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
    const badMac = await verifySessionToken(secret, badToken, "1122334455667788", "aabbccddeeff0011", 20_000, t0 + 25_000);
    expect(badMac.tampered).toBe(true);
    expect(badMac.reason).toBe("invalid_session_mac");

    // Wrong track binding
    const wrongTrack = await verifySessionToken(secret, token, "ffffffffffffffff", "aabbccddeeff0011", 20_000, t0 + 25_000);
    expect(wrongTrack.tampered).toBe(true);
    expect(wrongTrack.reason).toBe("session_event_mismatch");

    // Expired (> 6 hours)
    const expired = await verifySessionToken(secret, token, "1122334455667788", "aabbccddeeff0011", 20_000, t0 + 7 * 3600 * 1000);
    expect(expired.tampered).toBe(true);
    expect(expired.reason).toBe("session_expired");

    // Swapped LAPLOG hash mismatch
    const lap = honestAnalogWheelLap(44);
    const raw = packLapLog(lap.steer, lap.throttle, lap.brake, lap.flags);
    const parsed = parseLapLog(raw);
    const logHash64 = fnv1a64(raw);
    const { priv, pub } = await makeKeypair();

    const swappedBeh = makeBaseBehavior("0000000000000000", { sessionId: payload.sid });
    const swappedJson = JSON.stringify(swappedBeh);
    const swappedSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(swappedJson));
    const vSwap = await verifyAndAnalyzeBehavior(pub, swappedJson, swappedSig, parsed, logHash64, payload.sid);
    expect(vSwap.tampered).toBe(true);
    expect(vSwap.reason).toBe("behavior_log_hash_mismatch");

    // Domain-separation check: signature under sttr-lap-v1 must NOT verify as sttr-behavior-v1
    const goodBeh = makeBaseBehavior(hex64(logHash64), { sessionId: payload.sid });
    const goodJson = JSON.stringify(goodBeh);
    const wrongDomainSig = await signTagged(priv, SIGNING_DOMAIN_TAG, enc.encode(goodJson));
    const vDomain = await verifyAndAnalyzeBehavior(pub, goodJson, wrongDomainSig, parsed, logHash64, payload.sid);
    expect(vDomain.tampered).toBe(true);
    expect(vDomain.reason).toBe("behavior_bad_signature");

    // Session ID mismatch
    const goodSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(goodJson));
    const vSid = await verifyAndAnalyzeBehavior(pub, goodJson, goodSig, parsed, logHash64, "different-sid");
    expect(vSid.tampered).toBe(true);
    expect(vSid.reason).toBe("behavior_session_mismatch");
  });

  it("detects stolen/perturbed /api/replay clones under another key while allowing own PBs & distinct drivers", () => {
    const leader = honestAnalogWheelLap(202);
    const leaderFp = computeLapFingerprint(leader.steer, leader.throttle, leader.brake);

    // Clone attack: copy leader's lap + add ±0.5% random perturbation, re-sign under attacker pubkey
    const rnd = lcg(808);
    const clonedSteer = new Int16Array(N);
    const clonedTh = new Uint16Array(N);
    const clonedBr = new Uint16Array(N);
    for (let i = 0; i < N; i++) {
      clonedSteer[i] = Math.max(-32767, Math.min(32767, Math.round(leader.steer[i] + (rnd() - 0.5) * 320)));
      clonedTh[i] = Math.max(0, Math.min(65535, Math.round(leader.throttle[i] + (rnd() - 0.5) * 600)));
      clonedBr[i] = Math.max(0, Math.min(65535, Math.round(leader.brake[i] + (rnd() - 0.5) * 600)));
    }
    const cloneFp = computeLapFingerprint(clonedSteer, clonedTh, clonedBr);

    const board = [{ pubkey: "a".repeat(64), fp: leaderFp }];
    const hit = findReplayClone(cloneFp, "b".repeat(64), board);
    expect(hit).not.toBeNull();
    expect(hit!.correlation).toBeGreaterThan(0.993);
    expect(hit!.meanL1).toBeLessThan(0.015);

    // Same pubkey improving own PB is NOT flagged
    expect(findReplayClone(cloneFp, "a".repeat(64), board)).toBeNull();

    // Distinct honest driver with different driving profile is NOT flagged
    const rival = honestAnalogWheelLap(509);
    const rivalFp = computeLapFingerprint(rival.steer, rival.throttle, rival.brake);
    expect(findReplayClone(rivalFp, "c".repeat(64), board)).toBeNull();

    // Degenerate straight-line lap (no steering variance) is NOT flagged
    const flatFp = computeLapFingerprint(new Int16Array(N), new Uint16Array(N).fill(65535), new Uint16Array(N));
    expect(findReplayClone(flatFp, "d".repeat(64), [{ pubkey: "e".repeat(64), fp: flatFp }])).toBeNull();
  });

  it("parses extended submit headers cleanly while staying backward-compatible with legacy headers", () => {
    const legacy = parseSubmitHeader(
      JSON.stringify({ type: "submit", pubkey: "AAAA", sig: "BBBB", name: "old-client", logBytes: 1234 }),
    );
    expect(legacy.sessionToken).toBeUndefined();
    expect(legacy.behaviorJson).toBeUndefined();
    expect(legacy.behaviorSig).toBeUndefined();

    const modern = parseSubmitHeader(
      JSON.stringify({
        type: "submit",
        pubkey: "AAAA",
        sig: "BBBB",
        name: "modern",
        logBytes: 1234,
        sessionToken: "body.mac",
        behaviorJson: '{"v":1}',
        behaviorSig: "CCCC",
      }),
    );
    expect(modern.sessionToken).toBe("body.mac");
    expect(modern.behaviorJson).toBe('{"v":1}');
    expect(modern.behaviorSig).toBe("CCCC");
  });

  it("hard-rejects behaviorJson omitting sessionId when expectedSessionId is set", async () => {
    const lap = honestAnalogWheelLap(611);
    const raw = packLapLog(lap.steer, lap.throttle, lap.brake, lap.flags);
    const parsed = parseLapLog(raw);
    const logHash64 = fnv1a64(raw);
    const { priv, pub } = await makeKeypair();

    const beh = makeBaseBehavior(hex64(logHash64));
    delete beh.sessionId;
    const bJson = JSON.stringify(beh);
    const bSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(bJson));

    const bv = await verifyAndAnalyzeBehavior(pub, bJson, bSig, parsed, logHash64, "sid-required-99");
    expect(bv.tampered).toBe(true);
    expect(bv.reason).toBe("behavior_session_mismatch");
  });

  it("flags wallDurationMs > sessionElapsedMs + 5000 as timescale_manipulation", async () => {
    const lap = honestAnalogWheelLap(612);
    const raw = packLapLog(lap.steer, lap.throttle, lap.brake, lap.flags);
    const parsed = parseLapLog(raw);
    const logHash64 = fnv1a64(raw);
    const { priv, pub } = await makeKeypair();

    // Attacker claims 26s wall time (with 6s fake pause) when server session is only 20s old
    const beh = makeBaseBehavior(hex64(logHash64), {
      wallDurationMs: 26_000,
      pauseDurationMs: 6_000,
      focusLossCount: 1,
    });
    const bJson = JSON.stringify(beh);
    const bSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(bJson));

    const bv = await verifyAndAnalyzeBehavior(pub, bJson, bSig, parsed, logHash64, beh.sessionId, 20_000);
    expect(bv.tampered).toBe(false);
    expect(bv.flags).toContain("timescale_manipulation");
  });

  it("rejects analog step-function TAS spoofing inputMode=keyboard with sparse events and empty sectors", async () => {
    const steer = new Int16Array(N);
    const throttle = new Uint16Array(N).fill(65535);
    const brake = new Uint16Array(N);
    const flags = new Uint16Array(N);
    const levels = [0, 15000, -22000, 8000, 0, -15000, 26000, 0];
    for (let i = 0; i < N; i++) {
      steer[i] = levels[Math.floor(i / (N / levels.length))];
    }
    const raw = packLapLog(steer, throttle, brake, flags);
    const parsed = parseLapLog(raw);
    const logHash64 = fnv1a64(raw);
    const { priv, pub } = await makeKeypair();

    const beh = makeBaseBehavior(hex64(logHash64), {
      inputMode: "keyboard",
      rawInputEvents: 10,
      frameCount: 200,
      sectorWallMs: [],
      sectorSimMs: [],
    });
    const bJson = JSON.stringify(beh);
    const bSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(bJson));

    const bv = await verifyAndAnalyzeBehavior(pub, bJson, bSig, parsed, logHash64, beh.sessionId);
    expect(bv.tampered).toBe(false);
    expect(bv.flags).toContain("telemetry_log_mismatch");

    const hv = analyzeTelemetry(parsed.steer, parsed.throttle, parsed.brake, parsed.flags, {
      inputMode: bv.parsed?.inputMode,
    });
    expect(hv.rejected).toBe(true);
    expect(hv.flags.length + bv.flags.length).toBeGreaterThanOrEqual(2);
    expect(hv.flags).toContain("flat_runs");
    expect(hv.flags).toContain("no_sensor_noise");
  });

  it("rejects smooth spline TAS (perfect cosine spline + quiet holds) spoofing inputMode=keyboard", () => {
    const steer = new Int16Array(N);
    const throttle = new Uint16Array(N).fill(65535);
    const brake = new Uint16Array(N);
    const flags = new Uint16Array(N);
    for (let i = 0; i < N; i++) {
      const seg = i % 2000;
      if (seg < 500) {
        steer[i] = Math.round(-15000 * Math.cos((Math.PI * seg) / 500));
      } else if (seg < 1000) {
        steer[i] = 15000;
      } else if (seg < 1500) {
        steer[i] = Math.round(15000 * Math.cos((Math.PI * (seg - 1000)) / 500));
      } else {
        steer[i] = -15000;
      }
    }

    const hv = analyzeTelemetry(steer, throttle, brake, flags, { inputMode: "keyboard" });
    expect(hv.metrics.slewViolations).toBe(0);
    expect(hv.metrics.jerkVariance).toBeLessThan(1.0);
    expect(hv.flags).toContain("spline_smooth");
    expect(hv.flags).toContain("no_sensor_noise");
    expect(hv.rejected).toBe(true);
  });

  it("flags 0.25x slow-motion across 3 sectors even when focusLossCount === 1", async () => {
    const lap = honestAnalogWheelLap(613);
    const raw = packLapLog(lap.steer, lap.throttle, lap.brake, lap.flags);
    const parsed = parseLapLog(raw);
    const logHash64 = fnv1a64(raw);
    const { priv, pub } = await makeKeypair();

    const beh = makeBaseBehavior(hex64(logHash64), {
      wallDurationMs: 80_000,
      pauseDurationMs: 0,
      focusLossCount: 1,
      sectorWallMs: [26_500, 26_700, 26_800],
      sectorSimMs: [6667, 6667, 6666],
    });
    const bJson = JSON.stringify(beh);
    const bSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(bJson));

    const bv = await verifyAndAnalyzeBehavior(pub, bJson, bSig, parsed, logHash64, beh.sessionId);
    expect(bv.tampered).toBe(false);
    expect(bv.flags).toContain("timescale_manipulation");
  });

  it("flags 60 Hz 1-tick/frame frame-advance TAS (singleTickFrameRatio: 0.98, frameDtMeanMs: 16.67)", async () => {
    const lap = honestAnalogWheelLap(614);
    const raw = packLapLog(lap.steer, lap.throttle, lap.brake, lap.flags);
    const parsed = parseLapLog(raw);
    const logHash64 = fnv1a64(raw);
    const { priv, pub } = await makeKeypair();

    const beh = makeBaseBehavior(hex64(logHash64), {
      client: "web",
      frameCount: 1200,
      singleTickFrameRatio: 0.98,
      frameDtMeanMs: 16.67,
      frameDtStdMs: 0.85,
    });
    const bJson = JSON.stringify(beh);
    const bSig = await signTagged(priv, BEHAVIOR_DOMAIN_TAG, enc.encode(bJson));

    const bv = await verifyAndAnalyzeBehavior(pub, bJson, bSig, parsed, logHash64, beh.sessionId);
    expect(bv.tampered).toBe(false);
    expect(bv.flags).toContain("timescale_manipulation");
  });

  it("detects launch-delayed P1 replay clone (600 leading idle ticks) as severe replay_clone", () => {
    const leader = honestAnalogWheelLap(202);
    const leaderFp = computeLapFingerprint(leader.steer, leader.throttle, leader.brake);

    const delay = 600;
    const delayedSteer = new Int16Array(delay + N);
    const delayedTh = new Uint16Array(delay + N);
    const delayedBr = new Uint16Array(delay + N);
    delayedSteer.set(leader.steer, delay);
    delayedTh.set(leader.throttle, delay);
    delayedBr.set(leader.brake, delay);

    const delayedFp = computeLapFingerprint(delayedSteer, delayedTh, delayedBr);
    const hit = findReplayClone(delayedFp, "b".repeat(64), [{ pubkey: "a".repeat(64), fp: leaderFp }]);
    expect(hit).not.toBeNull();
    expect(hit!.severe).toBe(true);
    expect(hit!.steerCorr).toBeGreaterThan(0.996);
  });

  it("detects 1-tick throttle-blip + 600 zero-input ticks before P1 replay as severe replay_clone in both fingerprint.ts and validate_pending.mjs", () => {
    const leader = honestAnalogWheelLap(202);
    const leaderFp = computeLapFingerprint(leader.steer, leader.throttle, leader.brake);
    const sweeperLeaderFp = sweeperComputeLapFingerprint(leader.steer, leader.throttle, leader.brake);
    expect(sweeperLeaderFp).toBe(leaderFp);

    const pad = 601; // tick 0: 1-tick throttle blip, ticks 1..600: 600 zero-input ticks
    const blipSteer = new Int16Array(pad + N);
    const blipTh = new Uint16Array(pad + N);
    const blipBr = new Uint16Array(pad + N);
    blipTh[0] = 65535;
    blipSteer.set(leader.steer, pad);
    blipTh.set(leader.throttle, pad);
    blipBr.set(leader.brake, pad);

    const blipFp = computeLapFingerprint(blipSteer, blipTh, blipBr);
    const sweeperBlipFp = sweeperComputeLapFingerprint(blipSteer, blipTh, blipBr);
    expect(sweeperBlipFp).toBe(blipFp);

    const board = [{ pubkey: "a".repeat(64), fp: leaderFp }];
    const workerHit = findReplayClone(blipFp, "b".repeat(64), board);
    const sweeperHit = sweeperFindReplayClone(sweeperBlipFp, "b".repeat(64), board);
    expect(workerHit).not.toBeNull();
    expect(workerHit!.severe).toBe(true);
    expect(sweeperHit).not.toBeNull();
    expect(sweeperHit!.severe).toBe(true);
    expect(sweeperHit).toEqual(workerHit);
  });

  it("self-heals cold-start KV split-brain secret mismatch in resolveSessionSecret + verifySessionToken", async () => {
    resetSessionSecretCache();
    const store = new Map<string, string>();
    let getCalls = 0;
    const kv = {
      get: async (key: string) => {
        getCalls++;
        return store.get(key) ?? null;
      },
      put: async (key: string, value: string) => {
        store.set(key, value);
      },
    } as unknown as KVNamespace;

    // Isolate A cold-starts on empty KV, provisions secretA, and caches it locally.
    const secretA = await resolveSessionSecret(kv);
    expect(secretA.length).toBe(32);
    expect(store.has("sys:session-hmac-key-v1")).toBe(true);

    // Isolate B raced cold-start and overwrote KV with canonical secretB.
    const secretB = new Uint8Array(32);
    for (let i = 0; i < 32; i++) secretB[i] = (secretA[i] ^ 0xa5) & 0xff;
    let bin = "";
    for (let i = 0; i < secretB.length; i++) bin += String.fromCharCode(secretB[i]);
    const secretBB64Url = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    store.set("sys:session-hmac-key-v1", secretBB64Url);

    // Isolate B mints a session token signed with secretB.
    const t0 = 1_700_000_000_000;
    const { token } = await issueSessionToken(secretB, "1122334455667788", "aabbccddeeff0011", t0);

    // Isolate A verifies using stale cached secretA + kv -> refreshes canonical secretB and succeeds!
    const sv = await verifySessionToken(
      secretA,
      token,
      "1122334455667788",
      "aabbccddeeff0011",
      20_000,
      t0 + 21_000,
      kv,
    );
    expect(sv.ok).toBe(true);
    expect(sv.tampered).toBe(false);
    expect(sv.flags).toEqual([]);

    // Cached isolate secret is now healed to secretB with 0 extra KV reads.
    const getsBefore = getCalls;
    const healed = await resolveSessionSecret(kv);
    expect(getCalls).toBe(getsBefore);
    expect(healed).toEqual(secretB);

    // A genuinely forged token still fails hard even with KV passed.
    const forged = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
    const bad = await verifySessionToken(
      healed,
      forged,
      "1122334455667788",
      "aabbccddeeff0011",
      20_000,
      t0 + 21_000,
      kv,
    );
    expect(bad.ok).toBe(false);
    expect(bad.tampered).toBe(true);
    expect(bad.reason).toBe("invalid_session_mac");
    resetSessionSecretCache();
  });

  it("enforces session clock-skew, invalid lapTimeMs, and LAPLOG tick-count boundaries", async () => {
    const secret = enc.encode("test-hmac-secret-at-least-16-bytes");
    const t0 = 1_700_000_000_000;
    const { token } = await issueSessionToken(secret, "1122334455667788", "aabbccddeeff0011", t0);

    // -4000 ms clock skew is within the 5000 ms tolerance
    const skewOk = await verifySessionToken(secret, token, "1122334455667788", "aabbccddeeff0011", 3_000, t0 - 4_000);
    expect(skewOk.ok).toBe(true);
    expect(skewOk.tampered).toBe(false);
    expect(skewOk.flags).toEqual([]);

    // -6000 ms clock skew exceeds tolerance -> session_expired
    const skewExpired = await verifySessionToken(secret, token, "1122334455667788", "aabbccddeeff0011", 3_000, t0 - 6_000);
    expect(skewExpired.ok).toBe(false);
    expect(skewExpired.tampered).toBe(true);
    expect(skewExpired.reason).toBe("session_expired");

    // NaN / negative lapTimeMs rejected as invalid_lap_time
    for (const badMs of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      const bad = await verifySessionToken(secret, token, "1122334455667788", "aabbccddeeff0011", badMs, t0 + 10_000);
      expect(bad.ok).toBe(false);
      expect(bad.tampered).toBe(true);
      expect(bad.reason).toBe("invalid_lap_time");
    }

    // 1-tick short lap parses cleanly and skips heuristics
    const oneRaw = packLapLog(new Int16Array(1), new Uint16Array(1), new Uint16Array(1));
    const oneParsed = parseLapLog(oneRaw);
    expect(oneParsed.tickCount).toBe(1);
    const oneVerdict = analyzeTelemetry(oneParsed.steer, oneParsed.throttle, oneParsed.brake, oneParsed.flags);
    expect(oneVerdict.skipped).toBe(true);
    expect(oneVerdict.flags).toEqual([]);
    expect(oneVerdict.rejected).toBe(false);

    // 72,000-tick max lap parses cleanly
    const maxRaw = packLapLog(new Int16Array(MAX_TICKS), new Uint16Array(MAX_TICKS), new Uint16Array(MAX_TICKS));
    expect(parseLapLog(maxRaw).tickCount).toBe(MAX_TICKS);

    // 72,001-tick lap is rejected by parseLapLog
    const overRaw = packLapLog(
      new Int16Array(MAX_TICKS + 1),
      new Uint16Array(MAX_TICKS + 1),
      new Uint16Array(MAX_TICKS + 1),
    );
    expect(() => parseLapLog(overRaw)).toThrow(LogFormatError);
    expect(() => parseLapLog(overRaw)).toThrow(/tick count out of range/);
  });

  it("keeps 32-bit fnv1a64 bit-identical to BigInt reference and round-trips large b64encode payloads cleanly", () => {
    const refFnv1a64 = (bytes: Uint8Array): bigint => {
      let h = 0xcbf29ce484222325n;
      for (let i = 0; i < bytes.length; i++) {
        h = ((h ^ BigInt(bytes[i])) * 0x100000001b3n) & 0xffffffffffffffffn;
      }
      return h;
    };

    // Empty, ASCII, all-256-bytes, and 576 KiB random buffer parity
    expect(fnv1a64(new Uint8Array(0))).toBe(refFnv1a64(new Uint8Array(0)));
    const ascii = enc.encode("APEX AR-01 400Hz deterministic telemetry & LAPLOG v1!");
    expect(fnv1a64(ascii)).toBe(refFnv1a64(ascii));
    const allBytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(fnv1a64(allBytes)).toBe(refFnv1a64(allBytes));

    const rnd = lcg(0x57612345);
    const buf576k = new Uint8Array(576 * 1024);
    for (let i = 0; i < buf576k.length; i++) buf576k[i] = (rnd() * 256) | 0;
    expect(fnv1a64(buf576k)).toBe(refFnv1a64(buf576k));

    // b64encode on 65,536-byte (> 0x8000) and 320,032-byte (40,000-tick LAPLOG) buffers
    for (const size of [65_536, 320_032]) {
      const payload = buf576k.subarray(0, size);
      const b64 = b64encode(payload);
      // Zero mid-stream '=' padding
      expect(b64).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
      expect(b64.replace(/=+$/, "")).not.toContain("=");

      // Exact round-trip via Buffer.from(..., "base64")
      const fromBuf = new Uint8Array(Buffer.from(b64, "base64"));
      expect(fromBuf.length).toBe(size);
      expect(fromBuf).toEqual(payload);

      // Exact round-trip via atob(...)
      const bin = atob(b64);
      expect(bin.length).toBe(size);
      const fromAtob = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) fromAtob[i] = bin.charCodeAt(i);
      expect(fromAtob).toEqual(payload);
    }
  });
});
