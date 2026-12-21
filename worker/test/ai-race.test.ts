/// <reference types="node" />
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../assets/sim.wasm", () => ({ default: {} as WebAssembly.Module }));
vi.mock("../assets/sim_wasm.bin", () => ({ default: new ArrayBuffer(0) }));
vi.mock("../assets/track.bin", () => ({ default: new ArrayBuffer(0) }));

import {
  adaptAIRace,
  AI_DAILY_SOFT_CAP_NEURONS,
  AI_FREE_TIER_DAILY_NEURONS,
  AI_GRID_RESERVE_NEURONS,
  AI_PRIMARY_MODEL,
  generateAIGrid,
  type WorkersAIBinding,
} from "../src/ai-race";
import { createRefereeHandler, type Env } from "../src/index";
import type { LedgerClient } from "../src/ledger";
// @ts-expect-error browser ES module without .d.ts
import { AIRaceManager, computeGridSlot } from "../public/js/ai-race.js";
// @ts-expect-error browser ES module without .d.ts
import { OPTIMAL_MANUAL_SHIFT_RPM } from "../public/js/input.js";
// @ts-expect-error browser ES module without .d.ts
import { Sim } from "../public/js/sim.js";
// @ts-expect-error browser ES module without .d.ts
import { parseTrack } from "../public/js/track.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMockKV() {
  const store = new Map<string, string>();
  return {
    store,
    kv: {
      get: async (k: string, type?: string) => {
        const v = store.get(k);
        if (v === undefined) return null;
        return type === "json" ? JSON.parse(v) : v;
      },
      put: async (k: string, v: string | ArrayBuffer | ArrayBufferView) => {
        store.set(k, typeof v === "string" ? v : dec.decode(v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer)));
      },
      delete: async (k: string) => { store.delete(k); },
      list: async () => ({ keys: [], list_complete: true, cacheStatus: null }),
    } as unknown as KVNamespace,
  };
}

function createBudgetLedger(initialUsed = 0): LedgerClient {
  let used = initialUsed;
  let calls = 0;
  return {
    getOrCreateSecret: async () => "secret",
    rateLimit: async () => ({ allowed: true, remaining: 10, retryAfterMs: 0 }),
    consumeSession: async () => true,
    consumeNonce: async () => true,
    checkLogHash: async () => ({ duplicateOfOther: false }),
    recordLap: async () => ({ improved: true, rank: 1, chainHead: "0".repeat(64) }),
    stageUnclaimed: async (r) => ({ staged: true, projectedRank: 1, qualifies: true, active: r }),
    getUnclaimed: async () => null,
    consumeUnclaimedAndPromote: async () => ({ ok: true }),
    topEntries: async () => ({ entries: [], chainHead: "0".repeat(64) }),
    auditChain: async () => ({ count: 0, head: "0".repeat(64), verified: true }),
    reserveAiBudget: async (_day, cost, softCap) => {
      if (used + cost > softCap) return { allowed: false, usedNeurons: used, calls };
      used += cost;
      calls++;
      return { allowed: true, usedNeurons: used, calls };
    },
    getAiBudget: async () => ({ usedNeurons: used, calls }),
  };
}

type WorkerReq = Parameters<NonNullable<ExportedHandler<Env>["fetch"]>>[0];
const makeReq = (url: string, init?: RequestInit) => new Request(url, init) as unknown as WorkerReq;

describe("Cloudflare Workers AI Race Director, Free-Tier Guard, Multi-Car Physics & Shift Edge", () => {
  let simBytes: Uint8Array;
  let trackBytes: Uint8Array;
  let simModule: WebAssembly.Module;

  beforeAll(() => {
    simBytes = Uint8Array.from(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
    trackBytes = Uint8Array.from(readFileSync(new URL("../../assets/tracks/week-902651/track.bin", import.meta.url)));
    const WasmModuleCtor = WebAssembly.Module as unknown as new (bytes: Uint8Array) => WebAssembly.Module;
    simModule = new WasmModuleCtor(simBytes);
  });

  it("generates Workers AI grids with strict JSON sanitization, KV caching (0 Neurons on hit), and $0 daily Neuron hard-cap", async () => {
    const { kv } = createMockKV();
    const ledger = createBudgetLedger(0);
    let aiCalls = 0;
    const mockAI: WorkersAIBinding = {
      run: async (model, input) => {
        aiCalls++;
        expect(model).toBe(AI_PRIMARY_MODEL);
        expect((input.response_format as Record<string, unknown>)?.type).toBe("json_schema");
        return {
          response: {
            trackBrief: "High-speed mountain circuit with heavy hairpin braking zones.",
            raceEngineerIntro: "Watch Alvarez diving late into Turn 1; tuck into his tow on exit.",
            rivals: [
              { name: "Elena<script>Vance", code: "van", team: "Apex Alpine", skillOffset: 0.04, aggression: 0.92, optimism: 0.88, smoothness: 0.72, defensiveBias: 0.82, draftingAffinity: 0.9, style: "late_braker", bio: "Aggressive late braker." },
              { name: "Tariq Mansoor", code: "MAN", team: "Desert GP", skillOffset: 0.01, aggression: 0.25, optimism: 0.76, smoothness: 0.94, defensiveBias: 0.35, draftingAffinity: 0.8, style: "clean", bio: "Smooth tire manager." },
              { name: "Hanna Lind", code: "LIN", team: "Nordic Works", skillOffset: -0.02, aggression: 0.68, optimism: 0.82, smoothness: 0.80, defensiveBias: 0.74, draftingAffinity: 0.85, style: "defensive", bio: "Protects the inside cleanly." },
            ],
          },
        };
      },
    };

    // 1. Fresh call invokes Cloudflare Workers AI once and reserves 28 Neurons
    const g1 = await generateAIGrid(
      { trackHash: "abcdef0123456789", trackName: "Alpine Pass", gridSize: 4, skillMode: "adaptive", aggressionPreset: "realistic" },
      { ai: mockAI, kv, ledger },
    );
    expect(g1.source).toBe("cloudflare-workers-ai");
    expect(aiCalls).toBe(1);
    expect(g1.rivals).toHaveLength(3);
    expect(g1.rivals[0].name).not.toContain("<script>");
    expect(g1.budget.usedNeurons).toBe(AI_GRID_RESERVE_NEURONS);
    expect(g1.budget.softCapNeurons).toBe(AI_DAILY_SOFT_CAP_NEURONS);
    expect(g1.budget.freeTierNeurons).toBe(AI_FREE_TIER_DAILY_NEURONS);

    // 2. Identical preset hits KV cache -> ZERO extra Workers AI calls / 0 Neurons!
    const g2 = await generateAIGrid(
      { trackHash: "abcdef0123456789", trackName: "Alpine Pass", gridSize: 4, skillMode: "adaptive", aggressionPreset: "realistic" },
      { ai: mockAI, kv, ledger },
    );
    expect(g2.source).toBe("cloudflare-kv-cache");
    expect(aiCalls).toBe(1);

    // 3. Budget at soft cap (8,000 / 10,000 free Neurons) -> hard-stops Workers AI -> $0.00 spend guaranteed!
    const cappedLedger = createBudgetLedger(AI_DAILY_SOFT_CAP_NEURONS - 10);
    const gCapped = await generateAIGrid(
      { trackHash: "1111222233334444", gridSize: 6, skillMode: "pro", aggressionPreset: "clean" },
      { ai: mockAI, ledger: cappedLedger },
    );
    expect(gCapped.source).toBe("deterministic-fallback");
    expect(aiCalls).toBe(1); // Workers AI was NEVER invoked past the free-tier soft cap!
    expect(gCapped.rivals).toHaveLength(5);
    expect(gCapped.rivals.every((r) => r.aggression <= 0.50)).toBe(true);

    // 4. Adaptive post-lap call returns bounded tactical adjustments + Race Engineer radio
    const adapt = await adaptAIRace(
      {
        lap: 1,
        totalLaps: 3,
        skillMode: "adaptive",
        currentSkillBase: 0.89,
        playerPos: 1,
        totalCars: 6,
        playerLapMs: 92_000,
        referenceLapMs: 98_000,
        leaderGapSec: -2.4,
        offTrackCount: 0,
        contactCount: 0,
        rivals: g1.rivals.map((r, i) => ({
          id: r.id,
          code: r.code,
          pos: i + 2,
          gapToPlayerSec: -(i + 1) * 1.4,
          skill: r.skill,
          aggression: r.aggression,
          style: r.style,
        })),
      },
      {
        ai: {
          run: async () => ({
            response: {
              targetSkillDelta: 0.99, // adversarial extreme value must be clamped to <= 0.038!
              aggressionShift: 0.04,
              radioMessage: "Great pace — rivals are pushing harder into S2 braking.",
              rivalTactics: [{ id: g1.rivals[0].id, tactic: "push", skillDelta: 0.02 }],
            },
          }),
        },
        ledger,
      },
    );
    expect(adapt.source).toBe("cloudflare-workers-ai");
    expect(adapt.targetSkillDelta).toBeLessThanOrEqual(0.038);
    expect(adapt.radioMessage).toContain("rivals");

    // 5. HTTP routes /api/ai/status, /api/ai/grid, /api/ai/adapt work cleanly on the Worker handler
    const handler = createRefereeHandler({ simModule, simBytes, trackBytes });
    const env: Env = { LEADERBOARD: kv, AI: mockAI };
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const stResp = await handler.fetch!(makeReq("https://sttr-referee.example/api/ai/status"), env, ctx);
    expect(stResp.status).toBe(200);
    const stBody = (await stResp.json()) as { available: boolean; zeroSpendGuard: boolean };
    expect(stBody.available).toBe(true);
    expect(stBody.zeroSpendGuard).toBe(true);

    const gridResp = await handler.fetch!(
      makeReq("https://sttr-referee.example/api/ai/grid", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ gridSize: 6, skillMode: "adaptive", aggressionPreset: "aggressive" }),
      }),
      env,
      ctx,
    );
    expect(gridResp.status).toBe(200);
    const gridBody = (await gridResp.json()) as { rivals: Array<{ aggression: number }> };
    expect(gridBody.rivals).toHaveLength(5);
    expect(gridBody.rivals.every((r) => r.aggression >= 0.55)).toBe(true);
  });

  it("enforces tuned wheel-to-wheel collision curve (light bump = 0 damage; heavy crash = real BeamNG damage) and ABI 1.7 grid placement + slipstream", async () => {
    const sim = await Sim.instantiate(simModule);
    sim.loadTrack(trackBytes, false);
    const track = parseTrack(trackBytes.buffer.slice(trackBytes.byteOffset, trackBytes.byteOffset + trackBytes.byteLength));
    const mgr = new AIRaceManager(track);
    const slot3 = computeGridSlot(track, 3, mgr.geom);

    // 1. ABI 1.7 grid pose spawns player cleanly in P4 grid slot
    sim.setGridPose(slot3.pos[0], slot3.pos[1], slot3.pos[2], slot3.yaw);
    const st0 = sim.state();
    expect(Math.hypot(st0.pos[0] - slot3.pos[0], st0.pos[2] - slot3.pos[2])).toBeLessThan(0.2);

    // 2. Light racing bump (3.0 m/s closing speed) -> real physical recoil, ZERO structural damage & ZERO detached parts!
    sim.step(0, 32768, 0, 0);
    const beforeRub = sim.state();
    const vxBefore = beforeRub.linVel[0];
    sim.applyCarContact(beforeRub.pos[0] + 0.9, beforeRub.pos[1], beforeRub.pos[2], -1, 0, 0, 3.0, 2400, 1);
    expect(sim.damage(0)).toBe(0);
    expect(sim.partFlags()).toBe(0);
    expect(sim.impacts().length).toBe(1);
    expect(sim.impacts()[0].colliderKind).toBe(9);
    sim.step(0, 32768, 0, 0);
    expect(Math.abs(sim.state().linVel[0] - vxBefore)).toBeGreaterThan(0.5); // real Box3D momentum transfer!

    // 3. Heavy collision (16.5 m/s front-left shunt) -> triggers realistic BeamNG damage & structural deformation!
    const beforeCrash = sim.state();
    sim.applyCarContact(beforeCrash.pos[0] + 0.7, beforeCrash.pos[1], beforeCrash.pos[2] + 1.8, -0.6, 0, -0.8, 16.5, 13000, 2);
    expect(sim.damage(0)).toBeGreaterThan(0.18);
    expect(sim.zoneDamage(0) + sim.zoneDamage(1) + sim.zoneDamage(2)).toBeGreaterThan(0.25);

    // 4. Multi-car AIRaceManager launches cleanly, races multiple seconds with finite positions & slipstream
    sim.reset();
    const setup = mgr.setupRace(null, { gridSize: 6, laps: 3, placementMode: "choose", chosenSlot: 4, skillMode: "adaptive", aggressionPreset: "realistic" });
    expect(setup.playerGridPos).toBe(4);
    expect(mgr.cars).toHaveLength(5);
    sim.setGridPose(setup.playerPose.pos[0], setup.playerPose.pos[1], setup.playerPose.pos[2], setup.playerPose.yaw);
    mgr.goGreen();
    for (let t = 0; t < 400 * 5; t++) {
      sim.step(0, 65535, 0, 0);
      mgr.stepPhysics(0.0025, sim, sim.state(), false);
    }
    const standings = mgr.getStandings("TestDriver");
    expect(standings).toHaveLength(6);
    expect(mgr.cars.every((c: { v: number; pos: number[] }) => c.v > 15 && Number.isFinite(c.pos[0]))).toBe(true);
  }, 25_000);

  it("gives skilled Manual shifting a genuine slight powertrain timing advantage over Automatic on real sim.wasm", async () => {
    async function runStraightSprint(mode: "manual" | "auto") {
      const sim = await Sim.instantiate(simModule);
      sim.loadTrack(trackBytes, false);
      let dist = 0;
      let upHold = 0;
      let cd = 0;
      let pulseT = 0;
      for (let i = 0; i < 400 * 12; i++) {
        let flags = 0;
        const rpm = sim.rpm();
        const gear = sim.gear();
        cd = Math.max(0, cd - 0.0025);
        if (pulseT > 0) {
          pulseT -= 0.0025;
          flags = 2;
        } else if (mode === "manual") {
          if (cd <= 0 && gear < 6 && rpm >= OPTIMAL_MANUAL_SHIFT_RPM) {
            flags = 2;
            pulseT = 0.02;
            cd = 0.14;
          }
        } else if (cd <= 0 && gear < 6 && rpm >= 6950) {
          upHold += 0.0025;
          if (upHold >= 0.055) {
            flags = 2;
            pulseT = 0.02;
            cd = 0.27;
            upHold = 0;
          }
        } else {
          upHold = 0;
        }
        sim.step(0, 65535, 0, flags);
        dist += sim.state().speed * 0.0025;
      }
      return { dist, gear: sim.gear(), speedKmh: sim.state().speed * 3.6 };
    }

    const man = await runStraightSprint("manual");
    const auto = await runStraightSprint("auto");
    // Both reach 6th gear cleanly; Manual at optimal 7300 RPM crossover gains a genuine
    // advantage over conservative 6950 RPM + 55 ms Automatic on the broader 7-point race curve.
    expect(man.gear).toBe(6);
    expect(auto.gear).toBe(6);
    expect(man.dist).toBeGreaterThan(auto.dist + 0.75);
    expect(man.dist).toBeLessThan(auto.dist + 18.0);
    expect(man.speedKmh).toBeGreaterThan(auto.speedKmh);
  });

  it("supports P1 adaptive catch-up, micro-sector cumTime gaps, cold grid brakes & crisp F1 grid radio", () => {
    const track = parseTrack(trackBytes.buffer.slice(trackBytes.byteOffset, trackBytes.byteOffset + trackBytes.byteLength));
    const mgr = new AIRaceManager(track);
    expect(mgr.geom.cumDryTime.length).toBeGreaterThan(100);
    expect(mgr.geom.cumWetTime.length).toBe(mgr.geom.cumDryTime.length);
    const setup = mgr.setupRace(null, { gridSize: 6, laps: 3, placementMode: "choose", chosenSlot: 1, skillMode: "adaptive", aggressionPreset: "realistic" });
    expect(setup.playerGridPos).toBe(1);
    // Cold standing grid starts with zero brake rotor glow and unique staggered rain light phases
    expect(mgr.cars.every((c: { brakeGlow: number }) => c.brakeGlow === 0)).toBe(true);
    const phases = new Set(mgr.cars.map((c: { rainLightPhase: number }) => c.rainLightPhase.toFixed(3)));
    expect(phases.size).toBe(mgr.cars.length);
    // Concise F1 Race Engineer standing-grid radio callout
    const callout = mgr.getGridRadioCallout(1);
    expect(callout.length).toBeGreaterThan(10);
    expect(callout.length).toBeLessThan(95);
    expect(callout.toLowerCase()).not.toContain("converges naturally");
  });

  it("speaks like a real spotter/engineer: rotating short variants, correct blue-flag meaning, single VSC & final-lap calls", () => {
    const track = parseTrack(trackBytes.buffer.slice(trackBytes.byteOffset, trackBytes.byteOffset + trackBytes.byteLength));
    const onRadio = vi.fn();
    const mgr = new AIRaceManager(track, { onRadio });
    mgr.setupRace(null, { gridSize: 6, laps: 3, placementMode: "choose", chosenSlot: 1, skillMode: "adaptive", aggressionPreset: "realistic" });

    // Grid callouts rotate between natural variants and stay concise
    for (const p of [1, 2, 5]) {
      const a = mgr.getGridRadioCallout(p);
      const b = mgr.getGridRadioCallout(p);
      expect(a).not.toBe(b);
      for (const s of [a, b]) {
        expect(s.length).toBeGreaterThan(10);
        expect(s.length).toBeLessThan(95);
      }
    }

    mgr.active = true;
    mgr.phase = "racing";
    onRadio.mockClear();

    // VSC is announced exactly once (race-control radio); the spotter poll does not repeat it
    expect(mgr.triggerVsc(10)).toBe(true);
    expect(onRadio).toHaveBeenCalledTimes(1);
    expect(mgr.pollSpotterEvent(50)).toBeNull();

    // Final lap is called once
    mgr._spotterFinalLapPending = true;
    const fl = mgr.pollSpotterEvent(60);
    expect(fl?.code).toBe("final_lap");
    expect(fl.message.toLowerCase()).toMatch(/last lap|final lap/);
    expect(mgr.pollSpotterEvent(70)).toBeNull();

    // Blue flags are shown to the lapped backmarker ahead, who lets the player through
    mgr.spotterState.blueFlagAhead = true;
    mgr._spotterBlueFlagHold = 0.5;
    const blue = mgr.pollSpotterEvent(80);
    expect(blue?.code).toBe("blue_flag");
    expect(blue.message).toMatch(/blue/i);
    expect(blue.message).toMatch(/let you by|move over|blue flags out for him/i);
    mgr.spotterState.blueFlagAhead = false;

    // Car-left calls rotate (zero-GC counter into frozen arrays) and stay short
    const lefts = new Set<string>();
    let t = 100;
    for (let i = 0; i < 3; i++) {
      mgr.spotterState.carLeft = true;
      mgr.spotterState.carRight = false;
      mgr._spotterHadLeft = false;
      mgr._spotterLeftHold = 0.5;
      const ev = mgr.pollSpotterEvent(t);
      expect(ev?.code).toBe("car_left");
      expect(ev.message.length).toBeLessThan(40);
      lefts.add(ev.message);
      t += 5;
    }
    expect(lefts.size).toBe(3);

    // No radio line leaks AI-difficulty mechanics or the old wrong blue-flag wording
    const src = readFileSync(new URL("../public/js/ai-race.js", import.meta.url), "utf8");
    expect(src).not.toContain("raising their corner speed");
    expect(src).not.toContain("pack pace is stabilizing");
    expect(src).not.toContain("backmarker yielding");
    expect(src).not.toContain("match VSC delta");
  });
});
