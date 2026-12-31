// Stages 3+4 of the referee: instantiate the SAME sim.wasm the client ran, feed
// the input log through it headlessly at max compute speed, and compare the
// outcome against the claim (docs/CONTRACTS.md §1, ADR-001).

import { MAX_TICKS, type LapLog, ticksToMs } from "./protocol";
import { buildWorldColliders, packWorldColliders } from "../public/js/world-colliders.js";

// Status bits — CONTRACTS §1.3
const LAP_COMPLETE = 0x2;
const LAP_INVALID = 0x8;
const TRACK_LIMITS = 0x10; // set by kernels that count excursions; older ones never do
const SIM_ERROR = 0x80000000;
const FEATURE_CONTROLS = 0x1; // SIM_FEATURE_CONTROLS, physics/include/sim/sim.h

export interface ReplayResult {
  ok: boolean;
  reason?: "sim_error" | "track_load_failed" | "lap_not_complete" | "lap_invalid" | "track_limits" | "hash_mismatch" | "time_mismatch";
  lapTicks?: number;
  lapTimeMs?: number;
  stateHash?: bigint;
  replayCpuMs?: number;
}

interface SimExports {
  memory: WebAssembly.Memory;
  sim_abi_version(): number;
  sim_alloc(len: number): number;
  sim_load_track(ptr: number, len: number): number;
  sim_register_colliders?(ptr: number, count: number): number;
  sim_reset(): void;
  sim_set_setup?(wing: number, bias: number, gearing: number): number;
  sim_set_setup3?(ptr: number): number;
  sim_features?(): number;
  sim_replay(logPtr: number, tickCount: number): number;
  sim_state_hash_lo(): number;
  sim_state_hash_hi(): number;
  sim_lap_time_ticks(): number;
}

/** Build no-op stubs for every function import the module declares (e.g. WASI
 *  leftovers from a STANDALONE_WASM build). None are on the hot path. */
function stubImports(module: WebAssembly.Module): WebAssembly.Imports {
  const imports: WebAssembly.Imports = {};
  for (const im of WebAssembly.Module.imports(module)) {
    if (im.kind !== "function") continue;
    const mod = (imports[im.module] ??= {} as Record<string, WebAssembly.ImportValue>);
    (mod as Record<string, WebAssembly.ImportValue>)[im.name] =
      im.name === "proc_exit"
        ? (code: number) => {
            throw new Error(`sim called proc_exit(${code})`);
          }
        : () => 0;
  }
  return imports;
}

interface CachedReplayInstance {
  simModule: WebAssembly.Module;
  trackBin: Uint8Array;
  sim: SimExports;
  trackPtr: number;
  logPtr: number;
  colliderPtr: number;
  colliderCount: number;
}

let cachedInstance: CachedReplayInstance | null = null;
const packedColliderCache = new WeakMap<Uint8Array, { packed: Uint8Array; count: number }>();

function getPackedColliders(trackBin: Uint8Array): { packed: Uint8Array; count: number } {
  const hit = packedColliderCache.get(trackBin);
  if (hit) return hit;
  const colliders = buildWorldColliders(trackBin);
  const packed = packWorldColliders(colliders);
  const entry = { packed, count: colliders.length };
  packedColliderCache.set(trackBin, entry);
  return entry;
}

/** Drop cached warm Wasm replay instance (used in unit tests). */
export function resetReplayCache(): void {
  cachedInstance = null;
}

export function replayLap(
  simModule: WebAssembly.Module,
  trackBin: Uint8Array,
  log: LapLog,
  rawLog: Uint8Array,
): ReplayResult {
  const t0 = Date.now();
  if (log.tickCount < 1 || log.tickCount > MAX_TICKS) {
    return { ok: false, reason: "sim_error", replayCpuMs: Date.now() - t0 };
  }

  try {
    if (
      !cachedInstance ||
      cachedInstance.simModule !== simModule ||
      cachedInstance.trackBin !== trackBin
    ) {
      cachedInstance = null;
      const instance = new WebAssembly.Instance(simModule, stubImports(simModule));
      const sim = instance.exports as unknown as SimExports;
      if (sim.sim_abi_version() !== 1) return { ok: false, reason: "sim_error" };

      const trackPtr = sim.sim_alloc(trackBin.length);
      const logPtr = sim.sim_alloc(8 * MAX_TICKS);
      if (!trackPtr || !logPtr) return { ok: false, reason: "sim_error" };
      new Uint8Array(sim.memory.buffer, trackPtr, trackBin.length).set(trackBin);

      let colliderPtr = 0;
      let colliderCount = 0;
      if (sim.sim_register_colliders) {
        const { packed, count } = getPackedColliders(trackBin);
        if (count > 0 && packed.byteLength > 0) {
          colliderPtr = sim.sim_alloc(packed.byteLength);
          if (!colliderPtr) return { ok: false, reason: "sim_error" };
          new Uint8Array(sim.memory.buffer, colliderPtr, packed.byteLength).set(packed);
          colliderCount = count;
        }
      }
      cachedInstance = { simModule, trackBin, sim, trackPtr, logPtr, colliderPtr, colliderCount };
    }

    const { sim, trackPtr, logPtr, colliderPtr, colliderCount } = cachedInstance;
    if (sim.sim_load_track(trackPtr, trackBin.length) !== 0) {
      cachedInstance = null;
      return { ok: false, reason: "track_load_failed", replayCpuMs: Date.now() - t0 };
    }
    if (colliderCount > 0 && sim.sim_register_colliders) {
      if (sim.sim_register_colliders(colliderPtr, colliderCount) < 0) {
        cachedInstance = null;
        return { ok: false, reason: "sim_error", replayCpuMs: Date.now() - t0 };
      }
    }
    sim.sim_reset();
    if (log.version === 2 && (!log.setup || sim.sim_set_setup?.(log.setup.wing, log.setup.bias, log.setup.gearing) !== 1)) {
      return { ok: false, reason: "sim_error", replayCpuMs: Date.now() - t0 };
    }
    if (log.version === 3) {
      // The twelve setup bytes go to the kernel as they were signed. Live
      // controls exist on tracks that carry the feature only: a log that uses
      // them anywhere else is refused, though the kernel would ignore them.
      const tail = log.ticksByteOffset + 8 * log.tickCount;
      if (log.usesControls && !((sim.sim_features?.() ?? 0) & FEATURE_CONTROLS)) {
        return { ok: false, reason: "sim_error", replayCpuMs: Date.now() - t0 };
      }
      new Uint8Array(sim.memory.buffer, logPtr, 12).set(rawLog.subarray(tail, tail + 12));
      if (!log.setup || rawLog.length < tail + 12 || sim.sim_set_setup3?.(logPtr) !== 1) {
        return { ok: false, reason: "sim_error", replayCpuMs: Date.now() - t0 };
      }
    }

    // Tick records live at rawLog[ticksByteOffset .. +8*tickCount] — copy them
    // verbatim into preallocated wasm memory; sim_replay consumes the exact quantized integers.
    const tickBytes = rawLog.subarray(log.ticksByteOffset, log.ticksByteOffset + 8 * log.tickCount);
    if (log.ticksByteOffset < 0 || tickBytes.length !== 8 * log.tickCount) {
      return { ok: false, reason: "sim_error", replayCpuMs: Date.now() - t0 };
    }
    new Uint8Array(sim.memory.buffer, logPtr, tickBytes.length).set(tickBytes);

    const status = sim.sim_replay(logPtr, log.tickCount) >>> 0;
    const replayCpuMs = Date.now() - t0;

    if (status & SIM_ERROR) {
      cachedInstance = null;
      return { ok: false, reason: "sim_error", replayCpuMs };
    }
    if (status & LAP_INVALID) return { ok: false, reason: "lap_invalid", replayCpuMs };
    if (!(status & LAP_COMPLETE)) return { ok: false, reason: "lap_not_complete", replayCpuMs };

    const stateHash =
      (BigInt(sim.sim_state_hash_hi() >>> 0) << 32n) | BigInt(sim.sim_state_hash_lo() >>> 0);
    const lapTicks = sim.sim_lap_time_ticks();

    if (stateHash !== log.finalStateHash) {
      return { ok: false, reason: "hash_mismatch", lapTicks, stateHash, replayCpuMs };
    }
    if (lapTicks !== log.claimedLapTicks) {
      return { ok: false, reason: "time_mismatch", lapTicks, stateHash, replayCpuMs };
    }
    // Last, so that the answer is only given for a lap that really was driven like this
    if (status & TRACK_LIMITS) return { ok: false, reason: "track_limits", lapTicks, stateHash, replayCpuMs };
    return { ok: true, lapTicks, lapTimeMs: ticksToMs(lapTicks), stateHash, replayCpuMs };
  } catch {
    cachedInstance = null;
    return { ok: false, reason: "sim_error", replayCpuMs: Date.now() - t0 };
  }
}
