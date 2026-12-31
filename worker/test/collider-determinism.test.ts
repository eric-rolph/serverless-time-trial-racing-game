/// <reference types="node" />
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  b64encode,
  fnv1a64,
  hex64,
  parseLapLog,
  SIGNING_DOMAIN_TAG,
} from "../src/protocol";
import { replayLap, resetReplayCache } from "../src/replay";
import {
  buildWorldColliders,
  MAX_WORLD_COLLIDERS,
  packWorldColliders,
  parseTrackBytes,
  WORLD_COLLIDER_STRIDE,
  WORLD_LAYOUT_VERSION,
} from "../public/js/world-colliders.js";
// @ts-expect-error Node script without .d.ts
import { computeLapFingerprint, sweepPending } from "../../tools/validate_pending.mjs";
// @ts-expect-error browser ES module without .d.ts
import { buildAmbience, buildScenery } from "../public/js/ambience.js";
// @ts-expect-error browser ES module without .d.ts
import { circuitGuide, parseTrack } from "../public/js/track.js";
// @ts-expect-error browser ES module without .d.ts
import { Sim, STATUS, TICK_RATE } from "../public/js/sim.js";
// @ts-expect-error browser ES module without .d.ts
import { PaceBook } from "../public/js/pace.js";
// @ts-expect-error browser ES module without .d.ts
import { prepareCorner } from "../public/js/corner-practice.js";
// @ts-expect-error browser ES module without .d.ts
import { speedPlan } from "../public/js/guide-lap.js";
// @ts-expect-error browser ES module without .d.ts
import { buildLapLog, LapInputs } from "../public/js/lap.js";
// @ts-expect-error browser ES module without .d.ts
import { formatRejection } from "../public/js/rejection.js";

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function loadAsset(relPath: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(relPath, import.meta.url)));
}

function stubCanvasDocument() {
  const base = {
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 20 }),
    createPattern: () => ({}),
  };
  const ctx = new Proxy(base, {
    get(target, prop) {
      return prop in target ? (target as Record<string | symbol, unknown>)[prop] : () => {};
    },
  });
  vi.stubGlobal("document", { createElement: () => ({ width: 256, height: 256, getContext: () => ctx }) });
}

async function makeKeypair() {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pubRaw = new Uint8Array((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer);
  return {
    priv: kp.privateKey,
    pubB64: b64encode(pubRaw),
    pubHex: [...pubRaw].map((b) => b.toString(16).padStart(2, "0")).join(""),
  };
}

async function signLap(priv: CryptoKey, logRaw: Uint8Array): Promise<string> {
  const tag = new TextEncoder().encode(SIGNING_DOMAIN_TAG);
  const msg = new Uint8Array(tag.length + logRaw.length);
  msg.set(tag, 0);
  msg.set(logRaw, tag.length);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, priv, msg));
  return b64encode(sig);
}

/** Synthesize a complete lap on week-902651 that steers through foam brake board #453 before Turn 1. */
async function synthesizeColliderHitLap(simModule: WebAssembly.Module, trackBytes: Uint8Array) {
  const track = parseTrack(trackBytes.buffer.slice(trackBytes.byteOffset, trackBytes.byteOffset + trackBytes.byteLength));
  const colliders = buildWorldColliders(trackBytes);
  const board = colliders.find((c) => c.tag === "foam_board" && Math.abs(c.pos[0] - 122.5) < 5);
  if (!board) throw new Error("Expected Turn-1 brake board near x=122.5");

  const guide = circuitGuide(track);
  const speeds = speedPlan(track, 7.5, 6.2);
  const route = track.center.map(([x, , z]: number[], i: number) => {
    const [tx, , tz] = track.tangent[i];
    const offset = 0.45 * guide.lineOff[i];
    return [x + tz * offset, z - tx * offset];
  });

  const sim = await Sim.instantiate(simModule);
  sim.loadTrack(trackBytes, false);
  sim.registerColliders(colliders);
  const ticks = new LapInputs(TICK_RATE * 180);
  let s = sim.state();
  let throttle = 0;
  let brake = 0;
  let steer = 0;
  let cooldown = 0;
  let firstImpactTick = -1;
  let firstImpactColliderId = 0;

  for (let t = 0; t < TICK_RATE * 160; t++) {
    const station = Math.round(s.lapProgress * track.S);
    const lookahead = Math.max(4, Math.round((5 + 0.45 * s.speed) / 2.5));
    const hitBoard = t < 3500 && s.pos[0] < board.pos[0] + 0.5 && firstImpactTick < 0;
    // Clip the near edge: two wheels stay on the kerb, so the lap keeps within the track limits.
    const target = hitBoard ? [board.pos[0], board.pos[2] + 1] : route[(station + lookahead) % track.S];
    const dx = target[0] - s.pos[0];
    const dz = target[1] - s.pos[2];
    const [x, y, z, w] = s.quat;
    const side = dx * (1 - 2 * (y * y + z * z)) + dz * 2 * (x * z - y * w);
    const forward = dx * 2 * (x * z + y * w) + dz * (1 - 2 * (x * x + y * y));
    const aim = Math.max(-1, Math.min(1, Math.atan2(side, Math.max(1, forward)) / (Math.PI / 6)));
    steer = Math.max(-1, Math.min(1, steer + Math.max(-0.025, Math.min(0.025, aim - steer))));

    const v = hitBoard ? 22 : speeds[(station + 2) % track.S];
    const error = v - s.speed;
    const steerScale = Math.max(0.25, 1 - 1.1 * Math.abs(steer));
    const gas = Math.max(0, Math.min(0.85, 0.15 + 0.25 * error)) * steerScale;
    const pressure = Math.max(0, Math.min(0.55, -0.22 * error));
    throttle += (gas - throttle) * 0.05;
    brake += (pressure - brake) * 0.06;

    let flags = 0;
    if (--cooldown <= 0) {
      if (sim.rpm() > 7050 && sim.gear() < 6) flags = 2;
      else if (sim.rpm() < 4400 && sim.gear() > 1) flags = 4;
      if (flags) cooldown = 150;
    }

    const qSteer = Math.round(Math.max(-1, Math.min(1, steer)) * 32767);
    const qThrot = Math.round(throttle * 65535);
    const qBrake = Math.round(brake * 65535);
    const status = sim.step(qSteer, qThrot, qBrake, flags);
    const imps = sim.impacts();
    if (imps.length > 0 && firstImpactTick < 0) {
      firstImpactTick = t;
      firstImpactColliderId = imps[0].colliderId;
    }
    ticks.push({ steer: qSteer, throttle: qThrot, brake: qBrake, flags });
    s = sim.state();
    if (status & (STATUS.ERROR | STATUS.LAP_INVALID)) {
      throw new Error(`Unexpected lap status 0x${status.toString(16)} at tick ${t}`);
    }
    if (status & STATUS.LAP_COMPLETE) {
      const lapTicks = sim.lapTimeTicks();
      const stateHash = sim.stateHash() as bigint;
      const logRaw = buildLapLog(trackBytes, ticks, stateHash, lapTicks) as Uint8Array;
      return {
        sim,
        track,
        colliders,
        ticks,
        lapTicks,
        stateHash,
        logRaw,
        firstImpactTick,
        firstImpactColliderId,
      };
    }
  }
  throw new Error("Lap did not complete");
}

/** Synthesize a clean (slightly slower) non-colliding lap for same-batch / clone testing. */
async function synthesizeCleanSlowerLap(
  simModule: WebAssembly.Module,
  trackBytes: Uint8Array,
  lateral = 6.2,
  braking = 5.2,
  lineScale = 0.45,
) {
  const track = parseTrack(trackBytes.buffer.slice(trackBytes.byteOffset, trackBytes.byteOffset + trackBytes.byteLength));
  const colliders = buildWorldColliders(trackBytes);
  const guide = circuitGuide(track);
  const speeds = speedPlan(track, lateral, braking);
  const route = track.center.map(([x, , z]: number[], i: number) => {
    const [tx, , tz] = track.tangent[i];
    const offset = lineScale * guide.lineOff[i];
    return [x + tz * offset, z - tx * offset];
  });
  const sim = await Sim.instantiate(simModule);
  sim.loadTrack(trackBytes, false);
  sim.registerColliders(colliders);
  const ticks = new LapInputs(TICK_RATE * 180);
  let s = sim.state();
  let throttle = 0;
  let brake = 0;
  let steer = 0;
  let cooldown = 0;
  for (let t = 0; t < TICK_RATE * 180; t++) {
    const station = Math.round(s.lapProgress * track.S);
    const lookahead = Math.max(4, Math.round((5 + 0.45 * s.speed) / 2.5));
    const target = route[(station + lookahead) % track.S];
    const dx = target[0] - s.pos[0];
    const dz = target[1] - s.pos[2];
    const [x, y, z, w] = s.quat;
    const side = dx * (1 - 2 * (y * y + z * z)) + dz * 2 * (x * z - y * w);
    const forward = dx * 2 * (x * z + y * w) + dz * (1 - 2 * (x * x + y * y));
    const aim = Math.atan2(side, Math.max(1, forward)) / (Math.PI / 6);
    steer += Math.max(-0.008, Math.min(0.008, aim - steer));
    const error = speeds[(station + 2) % track.S] - s.speed;
    throttle += (Math.max(0, Math.min(0.92, 0.13 + 0.25 * error)) - throttle) * 0.04;
    brake += (Math.max(0, Math.min(0.55, -0.22 * error)) - brake) * 0.055;
    let flags = 0;
    if (--cooldown <= 0) {
      if (sim.rpm() > 7050 && sim.gear() < 6) flags = 2;
      else if (sim.rpm() < 4400 && sim.gear() > 1) flags = 4;
      if (flags) cooldown = 150;
    }
    const qSteer = Math.round(Math.max(-1, Math.min(1, steer)) * 32767);
    const qThrot = Math.round(throttle * 65535);
    const qBrake = Math.round(brake * 65535);
    const status = sim.step(qSteer, qThrot, qBrake, flags);
    ticks.push({ steer: qSteer, throttle: qThrot, brake: qBrake, flags });
    s = sim.state();
    if (status & STATUS.LAP_COMPLETE) {
      const lapTicks = sim.lapTimeTicks();
      return buildLapLog(trackBytes, ticks, sim.stateHash(), lapTicks) as Uint8Array;
    }
  }
  throw new Error("Clean slower lap did not complete");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetReplayCache();
});

describe("worldColliders determinism & multi-host physics parity", () => {
  it("matches buildAmbience().userData.worldColliders bit-for-bit across all v2 circuits, v1 fallback, and differing heroAssets", () => {
    stubCanvasDocument();
    for (const name of ["week-902651", "club", "gp"]) {
      const trackBytes = loadAsset(`../../assets/tracks/${name}/track.bin`);
      const trackBuf = trackBytes.buffer.slice(trackBytes.byteOffset, trackBytes.byteOffset + trackBytes.byteLength);
      const track = parseTrack(trackBuf);

      const pureCols = buildWorldColliders(trackBytes);
      const ambNoHero = buildAmbience(track);
      const staged = buildScenery(track, null, { gis: { dem: { rInOffset: 180 } } });
      let fraction = 0, step = staged.next();
      while (!step.done) {
        expect(step.value).toBeGreaterThan(fraction);
        expect(step.value).toBeLessThan(1);
        fraction = step.value;
        step = staged.next();
      }
      expect(fraction).toBeGreaterThan(0);
      const ambMoabOffset = step.value;

      expect(pureCols.length).toBeGreaterThan(80);
      expect(pureCols.length).toBeLessThanOrEqual(MAX_WORLD_COLLIDERS);
      expect(ambNoHero.userData.worldColliders).toEqual(pureCols);
      expect(ambMoabOffset.userData.worldColliders).toEqual(pureCols);

      // Verify 48-byte packWorldColliders roundtrip bounds
      const packed = packWorldColliders(pureCols);
      expect(packed.byteLength).toBe(pureCols.length * WORLD_COLLIDER_STRIDE);
    }

    // Verify v1 fallback (!props) exact parity too
    const wkBytes = loadAsset("../../assets/tracks/week-902651/track.bin");
    const wkTrack = parseTrack(wkBytes.buffer.slice(wkBytes.byteOffset, wkBytes.byteLength));
    const v1Track = { ...wkTrack, props: [] };
    expect(buildAmbience(v1Track).userData.worldColliders).toEqual(buildWorldColliders(v1Track));
  }, 240_000);

  it("reproduces exact collider-impact stateHash across browser Sim, Edge replayLap, PaceBook, prepareCorner, and sweepPending (>1000 KV pagination)", async () => {
    const simBytes = loadAsset("../../assets/practice/ar01.wasm");
    const WasmModuleCtor = WebAssembly.Module as unknown as new (bytes: Uint8Array) => WebAssembly.Module;
    const simModule = new WasmModuleCtor(simBytes);
    const trackBytes = loadAsset("../../assets/tracks/week-902651/track.bin");

    // 1. Browser Sim with worldColliders knocks over Turn-1 brake board & finishes lap
    const hitRun = await synthesizeColliderHitLap(simModule, trackBytes);
    expect(hitRun.firstImpactTick).toBeGreaterThan(0);
    expect(hitRun.firstImpactColliderId).toBeGreaterThan(0);

    // Confirm without colliders registered, the exact same inputs yield a DIFFERENT stateHash
    const noColSim = await Sim.instantiate(simModule);
    noColSim.loadTrack(trackBytes, false);
    for (let i = 0; i < hitRun.ticks.length; i++) {
      const o = i * 8;
      noColSim.step(
        hitRun.ticks.view.getInt16(o, true),
        hitRun.ticks.view.getUint16(o + 2, true),
        hitRun.ticks.view.getUint16(o + 4, true),
        hitRun.ticks.view.getUint16(o + 6, true),
      );
    }
    expect(noColSim.stateHash()).not.toBe(hitRun.stateHash);

    // 2. Edge Worker replayLap() reproduces exact collider-aware hash
    const parsedHit = parseLapLog(toArrayBuffer(hitRun.logRaw));
    resetReplayCache();
    const edgeRes = replayLap(simModule, trackBytes, parsedHit, hitRun.logRaw);
    expect(edgeRes.ok).toBe(true);
    expect(edgeRes.stateHash).toBe(hitRun.stateHash);
    expect(edgeRes.lapTicks).toBe(hitRun.lapTicks);

    // 3. PaceBook.replay() reproduces exact collider-aware hash
    const book = new PaceBook("test-collider-pace", trackBytes.buffer, false, false);
    const paceRef = await book.replay(hitRun.logRaw, fnv1a64(trackBytes), { module: simModule });
    expect(paceRef.lapTicks).toBe(hitRun.lapTicks);
    expect(paceRef.finalHash).toBe(hitRun.stateHash);

    // 4. prepareCorner() registers colliders BEFORE stepping to exercise.start (after impact tick)
    const origInstantiate = Sim.instantiate;
    vi.spyOn(Sim, "instantiate").mockImplementation(async () => origInstantiate(simModule));
    const exerciseStart = hitRun.firstImpactTick + 120;
    const exercise = {
      start: exerciseStart,
      recording: { wet: false, ticks: hitRun.ticks.view },
      gates: [{ actual: null }],
    };
    const cornerSim = await prepareCorner(
      hitRun.track,
      exercise,
      new AbortController().signal,
      () => {},
    );
    // Verify board is ALREADY broken at exercise.start and stateHash matches continuous run at the same tick
    expect(cornerSim.e.sim_collider_broken?.(hitRun.firstImpactColliderId)).toBe(1);
    const contSim = await origInstantiate(simModule);
    contSim.loadTrack(trackBytes, false);
    contSim.registerColliders(hitRun.colliders);
    for (let i = 0; i < exerciseStart; i++) {
      const o = i * 8;
      contSim.step(
        hitRun.ticks.view.getInt16(o, true),
        hitRun.ticks.view.getUint16(o + 2, true),
        hitRun.ticks.view.getUint16(o + 4, true),
        hitRun.ticks.view.getUint16(o + 6, true),
      );
    }
    expect(cornerSim.stateHash()).toBe(contSim.stateHash());

    // 5. sweepPending() with >1,000-key paginated KV (1,050 lb: rows across 2 pages + 2-page pending:),
    //    collider-enabled replay acceptance, page-2 clone rejection, and same-batch knownEntries non-duplication
    const slowerRaw = await synthesizeCleanSlowerLap(simModule, trackBytes, 6.2, 5.2, 0.45);
    const page2VictimRaw = await synthesizeCleanSlowerLap(simModule, trackBytes, 5.8, 4.8, -0.25);
    const page2VictimParsed = parseLapLog(toArrayBuffer(page2VictimRaw));
    const page2VictimFp = computeLapFingerprint(
      page2VictimParsed.steer,
      page2VictimParsed.throttle,
      page2VictimParsed.brake,
    );

    const trackHashHex = hex64(fnv1a64(trackBytes));
    const simHashHex = hex64(fnv1a64(simBytes));
    const eventHashHex = `${trackHashHex}-${simHashHex}-w${WORLD_LAYOUT_VERSION}`;
    const workerUrl = "https://sttr-referee.test";
    const kvPrefix = "https://api.cloudflare.com/client/v4/accounts/acct/storage/kv/namespaces/ns";

    const kvStore = new Map<string, { value: string | Uint8Array; metadata?: unknown }>();
    // Seed 1,050 leaderboard entries; entry #1049 (on page 2 past 1,000 keys!) holds page2VictimFp
    for (let i = 0; i < 1050; i++) {
      const pk = (i + 1).toString(16).padStart(16, "0").repeat(4);
      const ticks = 50000 + i;
      const meta = {
        pubkey: pk,
        name: `Driver${i}`,
        ticks,
        ms: Math.round((ticks * 1000) / 400),
        submittedAt: "2026-07-05T00:00:00Z",
        flags: [],
        fp: i === 1048 ? page2VictimFp : undefined,
      };
      kvStore.set(`lb:${eventHashHex}:${String(ticks).padStart(8, "0")}:${pk.slice(0, 16)}`, {
        value: JSON.stringify(meta),
        metadata: meta,
      });
    }

    const pWinner = await makeKeypair();
    const pPage2Cloner = await makeKeypair();
    const pPbCloner = await makeKeypair();

    // pending:001 -> P1 collider-hitting PB lap
    kvStore.set("pending:001", {
      value: JSON.stringify({
        event: eventHashHex,
        name: "WallGrazer",
        pubkey: pWinner.pubB64,
        sig: await signLap(pWinner.priv, hitRun.logRaw),
        logB64: b64encode(hitRun.logRaw),
        flags: [],
      }),
    });
    // pending:002 -> P1 slower lap (must NOT push a duplicate or clobber P1's PB in knownEntries!)
    kvStore.set("pending:002", {
      value: JSON.stringify({
        event: eventHashHex,
        name: "WallGrazer",
        pubkey: pWinner.pubB64,
        sig: await signLap(pWinner.priv, slowerRaw),
        logB64: b64encode(slowerRaw),
        flags: [],
      }),
    });
    // pending:003 -> Attacker cloning page-2 entry #1049's page2VictimFp
    kvStore.set("pending:003", {
      value: JSON.stringify({
        event: eventHashHex,
        name: "Page2Clone",
        pubkey: pPage2Cloner.pubB64,
        sig: await signLap(pPage2Cloner.priv, page2VictimRaw),
        logB64: b64encode(page2VictimRaw),
        flags: [],
      }),
    });
    // pending:004 (delivered on page 2 of pending: list!) -> Attacker cloning P1's PB after P1's slower lap
    kvStore.set("pending:004", {
      value: JSON.stringify({
        event: eventHashHex,
        name: "PbBatchClone",
        pubkey: pPbCloner.pubB64,
        sig: await signLap(pPbCloner.priv, hitRun.logRaw),
        logB64: b64encode(hitRun.logRaw),
        flags: [],
      }),
    });

    const seenCursors: string[] = [];
    const mockFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
      const urlStr = String(input);
      if (urlStr === `${workerUrl}/api/sim/current`) {
        return new Response(simBytes.slice().buffer, {
          status: 200,
          headers: { "x-sim-hash": simHashHex, "x-event-hash": eventHashHex },
        });
      }
      if (urlStr === `${workerUrl}/api/track/current`) {
        return new Response(trackBytes.slice().buffer, {
          status: 200,
          headers: { "x-track-hash": trackHashHex, "x-event-hash": eventHashHex },
        });
      }
      const u = new URL(urlStr);
      if (urlStr.startsWith(`${kvPrefix}/keys`)) {
        const prefix = u.searchParams.get("prefix") ?? "";
        const cursorParam = u.searchParams.get("cursor") ?? "";
        if (cursorParam) seenCursors.push(`${prefix}:${cursorParam}`);
        const all = [...kvStore.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([name, rec]) => (rec.metadata !== undefined ? { name, metadata: rec.metadata } : { name }));
        // Use pageSize=2 for pending: to exercise multi-page pending cursor pagination, 1000 for lb:
        const pageSize = prefix === "pending:" ? 2 : 1000;
        const offset = cursorParam ? parseInt(cursorParam, 10) : 0;
        const slice = all.slice(offset, offset + pageSize);
        const nextOffset = offset + slice.length;
        const hasMore = nextOffset < all.length;
        return new Response(
          JSON.stringify({
            success: true,
            result: slice,
            result_info: { count: slice.length, cursor: hasMore ? String(nextOffset) : "" },
          }),
          { status: 200 },
        );
      }
      if (urlStr.startsWith(`${kvPrefix}/values/`)) {
        const key = decodeURIComponent(u.pathname.slice(`${new URL(kvPrefix).pathname}/values/`.length));
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "GET") {
          const rec = kvStore.get(key);
          if (!rec) return new Response("not found", { status: 404 });
          return rec.value instanceof Uint8Array
            ? new Response(rec.value.slice().buffer, { status: 200 })
            : new Response(rec.value, { status: 200 });
        }
        if (method === "PUT") {
          let storedValue: string | Uint8Array = "";
          let metadata: unknown;
          if (init?.body instanceof FormData) {
            const v = init.body.get("value");
            const m = init.body.get("metadata");
            storedValue = typeof v === "string" ? v : new Uint8Array(await (v as Blob).arrayBuffer());
            if (typeof m === "string") metadata = JSON.parse(m);
          } else if (typeof init?.body === "string") {
            storedValue = init.body;
          } else if (init?.body instanceof Uint8Array) {
            storedValue = init.body.slice();
          } else if (init?.body instanceof ArrayBuffer) {
            storedValue = new Uint8Array(init.body.slice(0));
          }
          kvStore.set(key, { value: storedValue, metadata });
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (method === "DELETE") {
          kvStore.delete(key);
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
      }
      return new Response("unexpected url", { status: 500 });
    };

    const sweepRes = await sweepPending({
      token: "cf-test-token",
      accountId: "acct",
      namespaceId: "ns",
      workerUrl,
      fetchFn: mockFetch,
      log: () => {},
    });

    expect(seenCursors).toContain(`lb:${eventHashHex}::1000`);
    expect(seenCursors).toContain("pending::2");
    expect(sweepRes.processed).toBe(4);
    expect(sweepRes.accepted).toBe(2);
    expect(sweepRes.rejected).toBe(2);
    expect(sweepRes.deferred).toBe(0);
  }, 240_000);
});

describe("Sim.loadTrack WASM buffer reuse", () => {
  it("allocates track buffer once and reuses _trackPtr across repeated loadTrack calls", async () => {
    const allocCalls: number[] = [];
    let bump = 1024;
    const mem = new WebAssembly.Memory({ initial: 16 });
    const mockExports = {
      memory: mem,
      sim_abi_version: () => 1,
      sim_alloc: (len: number) => {
        allocCalls.push(len);
        const ptr = bump;
        bump += len;
        return ptr;
      },
      sim_load_track: () => 0,
      sim_reset: () => {},
      sim_set_wetness: () => {},
    };

    const sim = new Sim(mockExports);
    const track1 = new Uint8Array(4096).fill(1);
    const track2 = new Uint8Array(2048).fill(2);

    sim.loadTrack(track1, false);
    const ptrAfterFirst = sim._trackPtr;
    expect(allocCalls).toEqual([4096]);

    // Equal and smaller tracks must reuse the exact same _trackPtr without calling sim_alloc
    for (let i = 0; i < 10; i++) {
      sim.loadTrack(i % 2 === 0 ? track1 : track2, i % 3 === 0);
    }
    expect(sim._trackPtr).toBe(ptrAfterFirst);
    expect(allocCalls).toEqual([4096]);

    // Larger track allocates once and updates _trackCap
    const larger = new Uint8Array(8192).fill(3);
    sim.loadTrack(larger, false);
    expect(allocCalls).toEqual([4096, 8192]);
    expect(sim._trackCap).toBe(8192);
    expect(sim._trackPtr).not.toBe(ptrAfterFirst);
  });
});

describe("formatRejection", () => {
  it("surfaces forensic flags instead of letting no_session_proof mask them", () => {
    const flat = formatRejection("heuristics_failed", "no_session_proof,flat_runs");
    expect(flat).toContain("The steering stood perfectly still");
    expect(flat).not.toContain("There was no connection when this lap began");

    const slew = formatRejection("heuristics_failed", "no_session_proof,inhuman_slew,flat_runs");
    expect(slew).toContain("The steering jumped from side to side");
    expect(slew).not.toContain("There was no connection when this lap began");

    const unknownWithNoSession = formatRejection("heuristics_failed", "no_session_proof,unrecognized_heuristic");
    expect(unknownWithNoSession).toContain("did not move like a hand");
    expect(unknownWithNoSession).not.toContain("There was no connection when this lap began");

    const onlyNoSession = formatRejection("heuristics_failed", "no_session_proof");
    expect(onlyNoSession).toContain("There was no connection when this lap began");
  });
});

describe("The world beside the road belongs to a leaderboard", () => {
  // Laps are replayed against these objects. A change here must start new boards, or laps driven
  // in the old world would be judged in the new one: raise WORLD_LAYOUT_VERSION in world-colliders.js,
  // then record the new hashes (they are in the failure message).
  const RECORDED = {
    version: 6,
    circuits: {
      gp: "d826965a00ac16e1",
      // Recorded again on 31 December 2026 without a new version: long towns got their street lamps back, and no
      // circuit with a town had ever been stored, archived or driven by then. From the first one on, the rule holds.
      "gp as a town": "72ec845be41f3e2f",
      "week-902651": "0df20af0c387bb90",
      "rot-916936": "f96e293f1596499a",
    } as Record<string, string>,
  };

  it("keeps the recorded layout for as long as the layout version stays the same", () => {
    const now = Object.fromEntries(Object.keys(RECORDED.circuits).map((name) => {
      const track = parseTrackBytes(loadAsset(`../../assets/tracks/${name.split(" ")[0]}/track.bin`)) as { ext?: object };
      if (name.endsWith("town")) track.ext = { ...track.ext, v: 1, character: "street", biome: "alpine" };
      const packed = packWorldColliders(buildWorldColliders(track));
      return [name, hex64(fnv1a64(new Uint8Array(packed.buffer, packed.byteOffset, packed.byteLength)))];
    }));
    expect({ version: WORLD_LAYOUT_VERSION, circuits: now }).toEqual(RECORDED);
  });
});
