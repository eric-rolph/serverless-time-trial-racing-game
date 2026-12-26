// What a lap may carry besides steering and pedals: buttons, how it was driven, and whether it stayed on the track.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { verifyAndAnalyzeBehavior, type RuntimeBehaviorV1 } from "../src/behavior";
import { BEHAVIOR_DOMAIN_TAG, fnv1a64, hex64, parseLapLog } from "../src/protocol";
import { replayLap } from "../src/replay";
// @ts-expect-error -- the game is plain JavaScript
import { guideLap } from "../public/js/guide-lap.js";
// @ts-expect-error -- the game is plain JavaScript
import { buildLapLog, LapInputs } from "../public/js/lap.js";
// @ts-expect-error -- the game is plain JavaScript
import { REJECTION_DETAIL_MAP, claimProblem, formatRejection } from "../public/js/rejection.js";
// @ts-expect-error -- the game is plain JavaScript
import { ReplayTape } from "../public/js/replay.js";
// @ts-expect-error -- the game is plain JavaScript
import { Sim, STATUS } from "../public/js/sim.js";
// @ts-expect-error -- the game is plain JavaScript
import { parseTrack } from "../public/js/track.js";

const read = (path: string) => Uint8Array.from(readFileSync(new URL(path, import.meta.url)));
const Module = WebAssembly.Module as unknown as new (bytes: Uint8Array) => WebAssembly.Module;
const wasm = new Module(read("../../assets/practice/ar01.wasm")), trackBytes = read("../../assets/tracks/club/track.bin");

/** The guide's lap; `disturb` may change an input on its way to the car. */
async function drive(disturb: (tick: number, steer: number) => number, buttons = (_throttle: number, _steer: number) => 0) {
  const track = parseTrack(trackBytes.slice().buffer), sim = await Sim.instantiate(wasm), step = sim.step.bind(sim), inputs = new LapInputs(400 * 180);
  let seen = 0;
  sim.step = (steer: number, throttle: number, brake: number, flags: number) => {
    const q = { steer: disturb(inputs.length, steer), throttle, brake, flags: flags | buttons(throttle, steer) };
    inputs.push(q);
    const status = step(q.steer, q.throttle, q.brake, q.flags);
    seen |= status;
    // Off the road or not, the guide goes on and looks for its way back
    return status & ~(STATUS.OFF_TRACK | STATUS.LIMITS);
  };
  await guideLap(sim, track, { background: true });
  return { log: buildLapLog(track.bytes, inputs, sim.stateHash(), sim.lapTimeTicks()) as Uint8Array, seen };
}

describe("a lap that leaves the track", () => {
  it("is refused with that reason, after the referee has seen that it was really driven so", async () => {
    const clean = await drive((_, steer) => steer);
    expect(clean.seen & STATUS.LIMITS).toBe(0);
    expect(replayLap(wasm, trackBytes, parseLapLog(clean.log.slice().buffer), clean.log)).toMatchObject({ ok: true });

    // Half a second of steering leaves Club wide but recoverable with the eight-speed car.
    const wide = await drive((tick, steer) => (tick > 1500 && tick <= 1700 ? 4500 : steer));
    expect(wide.seen & STATUS.LIMITS).toBe(STATUS.LIMITS);
    const parsed = parseLapLog(wide.log.slice().buffer), verdict = replayLap(wasm, trackBytes, parsed, wide.log);
    expect(verdict).toMatchObject({ ok: false, reason: "track_limits", stateHash: parsed.finalStateHash, lapTicks: parsed.claimedLapTicks });

    // A made-up result does not get as far as that answer
    const forged = wide.log.slice();
    forged[forged.length - 12] ^= 1;
    expect(replayLap(wasm, trackBytes, parseLapLog(forged.slice().buffer), forged)).toMatchObject({ ok: false, reason: "hash_mismatch" });
  });

  it("is explained to the driver in words", () => {
    expect(formatRejection("track_limits")).toMatch(/^Not accepted\. You left the track/);
    // Players read these: no word of the referee's own language, nothing long
    for (const text of [...Object.values(REJECTION_DETAIL_MAP), formatRejection("replay_mismatch", "", ""), formatRejection("internal", "", "")]) {
      expect(text).not.toMatch(/token|proof|telemetry|session|schema|signature|header|heuristic|payload|\bPB\b|\u2014/i);
      expect(text.length).toBeLessThan(140);
    }
  });

  it("says in words why a name could not be posted, never the referee's code", () => {
    for (const code of ["event_mismatch", "no_unclaimed_lap", "claim_expired", "rate_limited", "bad_signature", "500"]) {
      expect(claimProblem({ code, message: code })).toMatch(/^Not posted\. [A-Z][^_]+\.$/);
    }
    expect(claimProblem(new TypeError("Failed to fetch"))).toMatch(/no connection.*kept/);
  });
});

describe("a lap with wing and battery", () => {
  it("counts, and its replay shows when the wing was open", async () => {
    const { log } = await drive((_, steer) => steer, (throttle, steer) => (throttle > 60000 && Math.abs(steer) < 1500 ? 0x18 : 0));
    const parsed = parseLapLog(log.slice().buffer);
    expect(new Set(parsed.flags as unknown as Iterable<number>).size).toBeGreaterThan(1);
    expect(replayLap(wasm, trackBytes, parsed, log)).toMatchObject({ ok: true });

    const sim = await Sim.instantiate(wasm), n = parsed.tickCount, ticks = new DataView(log.slice(20, 20 + n * 8).buffer), tape = new ReplayTape(n, ticks);
    sim.loadTrack(trackBytes, false);
    const wing = [0];
    tape.capture(sim, 0, 0);
    for (let t = 1; t <= n; t++) {
      const at = (t - 1) * 8, status = sim.step(ticks.getInt16(at, true), ticks.getUint16(at + 2, true), ticks.getUint16(at + 4, true), ticks.getUint16(at + 6, true));
      tape.capture(sim, t, status);
      if (t % 4 === 0) wing.push(sim.drsOpen());
    }
    expect(Math.max(...wing)).toBeGreaterThan(0.9);
    let differ = 0;
    for (let i = 0; i < wing.length - 1; i++) { tape.seek(i * 4); tape.advance(0); differ += Number(Math.abs(tape.drsOpen() - wing[i]) > 1e-6); }
    expect(differ).toBe(0);
  });
});

describe("how a lap was driven", () => {
  let keys: CryptoKeyPair, pubkey: Uint8Array;
  const raw = new Uint8Array(32 + 8 * 4000), view = new DataView(raw.buffer), encoder = new TextEncoder();
  beforeAll(async () => {
    raw.set([0x53, 0x54, 0x4c, 0x47, 1, 0, 0x90, 1]);
    view.setUint32(16, 4000, true);
    for (let i = 0; i < 4000; i++) { view.setInt16(20 + 8 * i, 9000 * Math.sin(i / 60), true); view.setUint16(22 + 8 * i, 40_000, true); }
    view.setUint32(28 + 8 * 4000, 4000, true);
    keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    pubkey = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey) as ArrayBuffer);
  });
  const told = (more: Record<string, unknown>): Record<string, unknown> => ({
    v: 1, client: "web", inputMode: "touch", logHash: hex64(fnv1a64(raw)), simTicks: 4000, simDurationMs: 10_000, wallDurationMs: 10_050,
    pauseDurationMs: 0, focusLossCount: 0, sectorWallMs: [5000, 5050], sectorSimMs: [5000, 5000], frameCount: 600, frameDtMeanMs: 16.7,
    frameDtStdMs: 1.4, maxTickBatch: 7, singleTickFrameRatio: 0, rawInputEvents: 60, untrustedEventCount: 0, uniquePadTimestamps: 0,
    keyPressCount: 0, keyDwellMinMs: 0, keyDwellMeanMs: 0, keyDwellCv: 0, subHumanTapCount: 0, rawSteerChanges: 300, ...more,
  });
  const judge = async (behavior: Record<string, unknown>) => {
    const json = JSON.stringify(behavior), tag = encoder.encode(BEHAVIOR_DOMAIN_TAG), body = encoder.encode(json), message = new Uint8Array(tag.length + body.length);
    message.set(tag); message.set(body, tag.length);
    const sig = Buffer.from(await crypto.subtle.sign("Ed25519", keys.privateKey, message)).toString("base64");
    return verifyAndAnalyzeBehavior(pubkey, json, sig, parseLapLog(raw.slice().buffer), fnv1a64(raw));
  };
  const parsed = (v: { parsed?: RuntimeBehaviorV1 }) => v.parsed!;

  it("may be by touch", async () => {
    const verdict = await judge(told({}));
    expect(verdict).toMatchObject({ tampered: false, flags: [] });
    expect(parsed(verdict).inputMode).toBe("touch");
  });
  it("by touch, but without a finger on the screen, is a contradiction", async () => {
    expect((await judge(told({ rawInputEvents: 0, rawSteerChanges: 0 }))).flags).toContain("telemetry_log_mismatch");
  });
  it("must be by a way there is", async () => {
    expect(await judge(told({ inputMode: "telepathy" }))).toMatchObject({ tampered: true, reason: "behavior_schema_invalid" });
  });
  it("names the driving aids when it wants to, and an unknown name costs nothing", async () => {
    for (const assist of ["easy", "normal", "pro"]) expect(parsed(await judge(told({ assist }))).assist).toBe(assist);
    for (const assist of [undefined, "autopilot", 7, { easy: true }]) {
      const verdict = await judge(told({ assist }));
      expect(verdict.tampered, String(assist)).toBe(false);
      expect(parsed(verdict).assist, String(assist)).toBeUndefined();
    }
  });
});
