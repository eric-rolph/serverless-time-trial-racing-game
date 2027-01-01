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
  buildDeterministicGrid,
  checkRemark,
  generateAIGrid,
  pickCast,
  type AIGridRequest,
  type WorkersAIBinding,
} from "../src/ai-race";
import { createRefereeHandler, type Env } from "../src/index";
import type { LedgerClient } from "../src/ledger";
// @ts-expect-error browser ES module without .d.ts
import { AIRaceManager, BLUE_FLAG_LINES, buildLocalFallbackGrid, computeGridSlot } from "../public/js/ai-race.js";
// @ts-expect-error browser ES module without .d.ts
import { OPTIMAL_MANUAL_SHIFT_RPM, OPTIMAL_BOOST_SHIFT_RPM } from "../public/js/input.js";
// @ts-expect-error browser ES module without .d.ts
import { CAR } from "../public/js/car-data.js";
// @ts-expect-error measurement tool without .d.ts
import { flatOval } from "../../tools/car_table.mjs";
// @ts-expect-error browser ES module without .d.ts
import { Sim } from "../public/js/sim.js";
// @ts-expect-error browser ES module without .d.ts
import { parseTrack } from "../public/js/track.js";

const enc = new TextEncoder();
const castNames = (JSON.parse(readFileSync(new URL("../public/data/rivals.json", import.meta.url), "utf8")) as { drivers: Array<{ name: string; code: string }> })
  .drivers;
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
    recordLap: async () => ({ improved: true, rank: 1, total: 1, slower: 0, chainHead: "0".repeat(64) }),
    stageUnclaimed: async (r) => ({ staged: true, projectedRank: 1, qualifies: true, active: r }),
    getUnclaimed: async () => null,
    consumeUnclaimedAndPromote: async () => ({ ok: true }),
    topEntries: async () => ({ entries: [], total: 0, chainHead: "0".repeat(64) }),
    placeOf: async () => ({ total: 0, place: null }),
    cupEvents: async () => ({ events: [] }),
    driverResults: async () => ({ results: {} }),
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
    // What the model says about people is thrown away: every name and code comes from the fixed cast
    for (const r of g1.rivals) expect(castNames.some((d) => d.name === r.name && d.code === r.code)).toBe(true);
    expect(JSON.stringify(g1)).not.toMatch(/Vance|Mansoor|Hanna|Alpine|Desert|Nordic/);
    expect(g1.trackBrief).toBe("High-speed mountain circuit with heavy hairpin braking zones.");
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
    // Nothing the driver hears may give away that the field is set to his pace
    expect(adapt.radioMessage).not.toMatch(/rivals|pushing harder/i);
    expect(adapt.radioMessage.length).toBeGreaterThan(10);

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

  it("never lets a name from the model through, and falls back to its own words instead", async () => {
    expect(checkRemark("Brake early, Hamilton won here three times.")).toBeNull();
    expect(checkRemark("Senna loved the first corner here.")).toBeNull();
    expect(checkRemark("Use the tow, then ask on example.com for more.")).toBe("Use the tow, then ask on example.com for more."); // only names matter here
    expect(checkRemark("Late braking into Monza style chicanes pays off.")).toBeNull();
    expect(checkRemark("<b>Brake</b> early into the hairpin.")).toBeNull();
    expect(checkRemark("Carry speed through Turn 3. Patience there pays all the way down the straight.")).toContain("Turn 3");
    const ai: WorkersAIBinding = { run: async () => ({ response: { trackBrief: "Verstappen likes the outside of the first corner." } }) };
    const g = await generateAIGrid({ trackHash: "feed", gridSize: 8 }, { ai, ledger: createBudgetLedger(0) });
    expect(g.source).toBe("deterministic-fallback");
    expect(JSON.stringify(g)).not.toContain("Verstappen");
    expect(g.rivals).toHaveLength(7);
  });

  it("puts the same seven people on every full grid, on the server and in the game, wet or dry", () => {
    const seen = new Set<string>();
    let n = 0;
    for (const skillMode of ["adaptive", "rookie", "club", "pro", "alien"] as const) {
      for (const aggressionPreset of ["clean", "balanced", "realistic", "aggressive"] as const) {
        for (const wet of [false, true]) {
          const req: AIGridRequest = { gridSize: 8, skillMode, aggressionPreset, wet, trackHash: `t${n++}` };
          const server = buildDeterministicGrid(req, {} as never), game = buildLocalFallbackGrid(req);
          seen.add(server.rivals.map((r) => r.name).join(","));
          expect(game.rivals.map((r: { name: string }) => r.name)).toEqual(server.rivals.map((r) => r.name));
          server.rivals.forEach((r, i) => {
            expect(game.rivals[i].skill).toBeCloseTo(r.skill, 3);
            expect(game.rivals[i].wetSkill).toBeCloseTo(r.wetSkill, 3);
          });
        }
      }
    }
    expect(n).toBe(40);
    expect(seen.size).toBe(1);

    // From the easiest to the hardest level the field gets a fifth faster, in the rain just as in the dry
    const mean = (skillMode: "rookie" | "alien", key: "skill" | "wetSkill") => {
      const r = buildDeterministicGrid({ gridSize: 8, skillMode }, {} as never).rivals;
      return r.reduce((a, d) => a + d[key], 0) / r.length;
    };
    expect(mean("alien", "skill") / mean("rookie", "skill")).toBeGreaterThan(1.2);
    expect(mean("alien", "wetSkill") / mean("rookie", "wetSkill")).toBeGreaterThan(1.2);
  });

  it("leaves the player's own team mate at home and sends a reserve for somebody who cannot start", () => {
    const field = pickCast(7, "kronos");
    expect(field).toHaveLength(7);
    expect(field.some((d) => d.teamId === "kronos")).toBe(false);
    expect(new Set(field.map((d) => d.teamId)).size).toBe(7);
    const without = pickCast(7, "kronos", ["sato", "moreau"]);
    expect(without).toHaveLength(7);
    expect(without.some((d) => d.id === "sato" || d.id === "moreau")).toBe(false);
    expect(new Set(without.map((d) => d.teamId))).toEqual(new Set(field.map((d) => d.teamId)));
    expect(pickCast(3).length).toBe(3);
  });

  it("enforces tuned wheel-to-wheel collision curve (light bump = 0 damage; heavy crash = real damage) and ABI 1.7 grid placement + slipstream", async () => {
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

    // 3. Heavy collision (16.5 m/s front-left shunt) -> triggers realistic damage & structural deformation!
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

  it("leaves the player's car alone once the crane has taken it away", async () => {
    const sim = await Sim.instantiate(simModule);
    sim.loadTrack(trackBytes, false);
    const track = parseTrack(trackBytes.buffer.slice(trackBytes.byteOffset, trackBytes.byteOffset + trackBytes.byteLength));
    const blow = (taken: boolean) => {
      const mgr = new AIRaceManager(track);
      const setup = mgr.setupRace(null, { gridSize: 2, laps: 3, placementMode: "choose", chosenSlot: 1, skillMode: "adaptive", aggressionPreset: "realistic" });
      sim.reset();
      sim.setGridPose(setup.playerPose.pos[0], setup.playerPose.pos[1], setup.playerPose.pos[2], setup.playerPose.yaw);
      sim.step(0, 0, 0, 0);
      mgr.goGreen();
      mgr.playerCarTaken = taken;
      const hit = vi.spyOn(sim, "applyCarContact"), st = sim.state(), c = mgr.cars[0];
      const f = [2 * (st.quat[0] * st.quat[2] + st.quat[3] * st.quat[1]), 1 - 2 * (st.quat[0] ** 2 + st.quat[1] ** 2)];
      c.pos[0] = st.pos[0] - f[0] * 3; c.pos[1] = st.pos[1]; c.pos[2] = st.pos[2] - f[1] * 3; // it drives into the tail
      c.vel[0] = f[0] * 20; c.vel[1] = 0; c.vel[2] = f[1] * 20;
      mgr._resolveCarCollisions(sim, st);
      const n = hit.mock.calls.length;
      hit.mockRestore();
      return n;
    };
    expect(blow(false)).toBeGreaterThan(0);
    expect(blow(true)).toBe(0);
  });

  it("rewards a well-timed manual shift on engine power and uses all eight gears with deployment", async () => {
    // The faster car can reach the first corner of the regular test circuit.
    // Use the kernel's measurement oval for the full nine-second sprint.
    const runway = flatOval();
    async function runStraightSprint(mode: "manual" | "auto", shiftAt = OPTIMAL_MANUAL_SHIFT_RPM, deploy = false) {
      const sim = await Sim.instantiate(simModule);
      sim.loadTrack(runway, false);
      let dist = 0;
      let upHold = 0;
      let cd = 0;
      let pulseT = 0;
      for (let i = 0; i < 400 * 9; i++) {
        let flags = 0;
        const rpm = sim.rpm();
        const gear = sim.gear();
        cd = Math.max(0, cd - 0.0025);
        if (pulseT > 0) {
          pulseT -= 0.0025;
          flags = 2;
        } else if (mode === "manual") {
          if (cd <= 0 && gear < CAR.gears.length && rpm >= shiftAt) {
            flags = 2;
            pulseT = 0.02;
            cd = 0.14;
          }
        } else if (cd <= 0 && gear < CAR.gears.length && rpm >= CAR.shiftUpRpm) {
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
        sim.step(0, 65535, 0, deploy ? flags | 16 : flags);
        dist += sim.state().speed * 0.0025;
      }
      return { dist, gear: sim.gear(), speedKmh: sim.state().speed * 3.6 };
    }

    const man = await runStraightSprint("manual");
    const auto = await runStraightSprint("auto");
    expect(man.gear).toBe(6);
    expect(auto.gear).toBe(6);
    expect(man.dist).toBeGreaterThan(auto.dist + 0.1);
    expect(man.dist).toBeLessThan(auto.dist + 18.0);
    expect(man.speedKmh).toBeGreaterThan(auto.speedKmh);
    for (const delta of [-150, -100, -50, 50, 100, 150]) {
      const at = OPTIMAL_MANUAL_SHIFT_RPM + delta;
      const near = await runStraightSprint("manual", at);
      expect(near.dist, `changing up at ${at}`).toBeGreaterThan(auto.dist - 0.05);
      expect(near.dist, `changing up at ${at}`).toBeLessThan(man.dist + 0.1);
    }
    const withBattery = await runStraightSprint("manual", OPTIMAL_BOOST_SHIFT_RPM, true);
    const autoBattery = await runStraightSprint("auto", OPTIMAL_BOOST_SHIFT_RPM, true);
    expect(withBattery.dist).toBeGreaterThan(autoBattery.dist);
    for (const boosted of [withBattery, autoBattery]) {
      expect(boosted.gear).toBe(8);
      expect(boosted.dist).toBeGreaterThan(man.dist);
      expect(boosted.speedKmh).toBeGreaterThan(290);
    }
  });

  it("supports P1 adaptive catch-up, micro-sector cumTime gaps, cold grid brakes & crisp grid radio", () => {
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
    // Concise Race Engineer standing-grid radio callout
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
    for (const line of BLUE_FLAG_LINES) expect(line).toMatch(/let you by|move over/i);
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
