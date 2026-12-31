#!/usr/bin/env node
// Free-tier validation sweeper: replays pending:* submissions (parked by the
// Worker in VALIDATE_MODE=queue) against the CANONICAL sim.wasm + track served
// by the deployed Worker, then writes accepted laps to the leaderboard via the
// Cloudflare KV REST API. Runs on a GitHub Actions cron — costs nothing.
//
// Env: CLOUDFLARE_API_TOKEN (required), CF_ACCOUNT_ID, KV_NAMESPACE_ID, WORKER_URL

import { flagsValid, readLogSetup, setupBytes, setupUsesControls } from "../worker/public/js/car-setup.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildWorldColliders, fnv1a64, packWorldColliders, WORLD_LAYOUT_VERSION } from "../worker/public/js/world-colliders.js";

const LAPLOG_MAGIC = 0x474c5453; // "STLG" LE
const TICK_RATE = 400;
const MAX_TICKS = 72_000;
const MAX_LOG_BYTES = 1024 * 1024;
const LOG_TTL_S = 2_592_000; // 30 days
const TICK_FLAG_MASK = 0x001f; // as worker/src/protocol.ts
const TRACK_LIMITS = 0x10; // as worker/src/replay.ts
const FP_BINS = 64;
const FP_LEN = FP_BINS * 2;
const NAME_STRIP_RE = /[\x00-\x1f\x7f-\x9f\u00ad\u034f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff<>"'`]/g;
const EXCESS_COMBINING_RE = /(\p{M})\p{M}+/gu;
const COMBINING_LEAD_RE = /^\p{M}+/u;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const encoder = new TextEncoder();

class ValidationError extends Error {}
class KvError extends Error {}

function b64decodeStrict(s, label) {
  if (typeof s !== "string" || s.length === 0 || s.length % 4 !== 0 || !BASE64_RE.test(s)) {
    throw new ValidationError(`invalid base64 (${label})`);
  }
  return Uint8Array.from(Buffer.from(s, "base64"));
}

function pad8(ticks) {
  return String(ticks).padStart(8, "0");
}

function sanitizeName(raw) {
  if (typeof raw !== "string") return "anon";
  let clean = raw
    .normalize("NFKC")
    .replace(NAME_STRIP_RE, "")
    .replace(EXCESS_COMBINING_RE, "$1")
    .replace(COMBINING_LEAD_RE, "")
    .replace(/\s+/g, " ")
    .trim();
  const cp = [...clean];
  if (cp.length > 24) clean = cp.slice(0, 24).join("").trim();
  return clean.length > 0 ? clean : "anon";
}

async function verifySig(pubkey, sig, log) {
  let key;
  try {
    key = await crypto.subtle.importKey("raw", pubkey, { name: "Ed25519" }, false, ["verify"]);
  } catch {
    return false;
  }
  const tag = encoder.encode("sttr-lap-v1");
  const msg = new Uint8Array(tag.length + log.length);
  msg.set(tag, 0);
  msg.set(log, tag.length);
  return crypto.subtle.verify({ name: "Ed25519" }, key, sig, msg);
}

// ---- Behavioral fingerprint & clone detector (mirrors worker/src/fingerprint.ts) ----
function decodeFp(s) {
  if (typeof s !== "string") return null;
  try {
    const buf = Buffer.from(s, "base64");
    if (buf.length !== FP_LEN) return null;
    const out = new Int8Array(FP_LEN);
    for (let i = 0; i < FP_LEN; i++) out[i] = buf[i] > 127 ? buf[i] - 256 : buf[i];
    return out;
  } catch {
    return null;
  }
}

export function computeLapFingerprint(steer, throttle, brake) {
  const n = steer.length;
  const out = new Int8Array(FP_LEN);
  if (n < FP_BINS) return Buffer.from(out.buffer).toString("base64");

  // Sustained launch-activity trim: find earliest index i whose 40-tick lookahead
  // window [i, min(n, i + 40)) contains at least 20 active ticks so a single-tick
  // throttle blip before idle padding cannot defeat leading-idle trimming.
  const LAUNCH_WIN = 40;
  const LAUNCH_MIN_ACTIVE = 20;
  const isActive = (k) =>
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
  if (start < 0 || n - start < FP_BINS) start = 0;
  const len = n - start;

  for (let b = 0; b < FP_BINS; b++) {
    const i0 = start + Math.floor((b * len) / FP_BINS);
    const i1 = Math.max(i0 + 1, start + Math.floor(((b + 1) * len) / FP_BINS));
    let sSum = 0;
    let pSum = 0;
    const count = i1 - i0;
    for (let i = i0; i < i1; i++) {
      sSum += steer[i] / 32767;
      pSum += (throttle[i] - brake[i]) / 65535;
    }
    out[b] = Math.max(-127, Math.min(127, Math.round((sSum / count) * 127)));
    out[FP_BINS + b] = Math.max(-127, Math.min(127, Math.round((pSum / count) * 127)));
  }
  return Buffer.from(out.buffer).toString("base64");
}

function channelStd(arr, offset) {
  let mean = 0;
  for (let i = 0; i < FP_BINS; i++) mean += arr[offset + i] / 127;
  mean /= FP_BINS;
  let variance = 0;
  for (let i = 0; i < FP_BINS; i++) {
    const d = arr[offset + i] / 127 - mean;
    variance += d * d;
  }
  return Math.sqrt(variance / FP_BINS);
}

function compareChannelAtLag(a, b, offset, lag) {
  const iStart = lag < 0 ? -lag : 0;
  const iEnd = lag > 0 ? FP_BINS - lag : FP_BINS;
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

function compareDecoded(a, b, steerStdA) {
  let best = null;
  let bestScore = -Infinity;
  for (const lag of [-3, -2, -1, 0, 1, 2, 3]) {
    const s = compareChannelAtLag(a, b, 0, lag);
    const p = compareChannelAtLag(a, b, FP_BINS, lag);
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
  return best;
}

export function findReplayClone(candidateFp, candidatePubkeyHex, entries) {
  const cand = decodeFp(candidateFp);
  if (!cand) return null;
  const steerStd = channelStd(cand, 0);
  if (steerStd < 0.015) return null;

  let bestMatch = null;
  for (const e of entries) {
    if (!e || !e.fp || e.pubkey === candidatePubkeyHex) continue;
    const other = decodeFp(e.fp);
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

    const match = {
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

/** One of the laps the game drove itself, also when altered: the same rule as isHouseLap in worker/src/fingerprint.ts. */
export function isHouseLap(fp, house) {
  const lap = decodeFp(fp);
  if (!lap) return false;
  const steerStd = channelStd(lap, 0);
  if (steerStd < 0.015) return false;
  return house.some((h) => {
    const other = decodeFp(h);
    if (!other) return false;
    const c = compareDecoded(lap, other, steerStd);
    return c.pedalCorr > 0.975 && c.pedalL1 < 0.06 && c.steerCorr > 0.6 && c.steerL1 < 0.035;
  });
}

function parseLapLogStrict(log, expectedTrackHashHex) {
  if (log.byteLength > MAX_LOG_BYTES) throw new ValidationError("log too large");
  if (log.byteLength < 32) throw new ValidationError("truncated header");
  const dv = new DataView(log.buffer, log.byteOffset, log.byteLength);
  if (dv.getUint32(0, true) !== LAPLOG_MAGIC) throw new ValidationError("bad magic");
  const version = dv.getUint16(4, true);
  if (setupBytes(version) < 0) throw new ValidationError(`unsupported version ${version}`);
  const tickRate = dv.getUint16(6, true);
  if (tickRate !== TICK_RATE) throw new ValidationError(`bad tick rate ${tickRate}`);
  const logTrackHash = dv.getBigUint64(8, true).toString(16).padStart(16, "0");
  if (logTrackHash !== expectedTrackHashHex) {
    throw new ValidationError(`track rotated (log=${logTrackHash})`);
  }
  const tickCount = dv.getUint32(16, true);
  if (tickCount < 1 || tickCount > MAX_TICKS) {
    throw new ValidationError(`tick count out of range (${tickCount})`);
  }
  const tail = 20 + 8 * tickCount + setupBytes(version);
  const expectedLen = tail + 12;
  if (log.byteLength !== expectedLen) {
    throw new ValidationError(`length ${log.byteLength} != expected ${expectedLen}`);
  }

  const steer = new Int16Array(tickCount);
  const throttle = new Uint16Array(tickCount);
  const brake = new Uint16Array(tickCount);
  let usesControls = false;
  for (let i = 0; i < tickCount; i++) {
    const o = 20 + 8 * i;
    steer[i] = dv.getInt16(o, true);
    throttle[i] = dv.getUint16(o + 2, true);
    brake[i] = dv.getUint16(o + 4, true);
    const f = dv.getUint16(o + 6, true);
    if (!flagsValid(f, version)) throw new ValidationError("reserved flag bits set");
    if ((f & ~TICK_FLAG_MASK) !== 0) usesControls = true;
  }

  let setup;
  if (version >= 2) {
    try { setup = readLogSetup(dv, version, tail); }
    catch { throw new ValidationError("invalid car setup"); }
  }
  usesControls ||= setupUsesControls(setup);
  const finalHash = dv.getBigUint64(tail, true);
  const claimed = dv.getUint32(tail + 8, true);
  if (claimed < 1 || claimed !== tickCount) { // the same rule as the Worker: a standing start, nothing before it
    throw new ValidationError(`claimed lap ticks out of range (${claimed}/${tickCount})`);
  }
  return { tickCount, steer, throttle, brake, finalHash, claimed, setup, version, tail, usesControls };
}

function instantiateSim(module) {
  const imports = {};
  for (const im of WebAssembly.Module.imports(module)) {
    if (im.kind !== "function") continue;
    (imports[im.module] ??= {})[im.name] =
      im.name === "proc_exit"
        ? (code) => {
            throw new Error(`sim called proc_exit(${code})`);
          }
        : () => 0;
  }
  return new WebAssembly.Instance(module, imports).exports;
}

export async function sweepPending(opts = {}) {
  const token = opts.token ?? process.env.CLOUDFLARE_API_TOKEN;
  if (!token) throw new Error("CLOUDFLARE_API_TOKEN not set");
  const accountId = opts.accountId ?? process.env.CF_ACCOUNT_ID ?? "0d47baeaa7616f08763e6ab8b13aec34";
  const namespaceId = opts.namespaceId ?? process.env.KV_NAMESPACE_ID ?? "427a0d7959b741f3bda621d63196711b";
  const workerUrl = opts.workerUrl ?? process.env.WORKER_URL ?? "https://sttr-referee.ericrolph.workers.dev";
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const logOut = opts.log ?? console.log;

  const kvBase = `https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces/${namespaceId}`;
  const authHeaders = { Authorization: `Bearer ${token}` };

  const kvList = async (prefix) => {
    const all = [];
    let cursor = "";
    while (true) {
      const cursorQs = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
      const resp = await fetchFn(
        `${kvBase}/keys?prefix=${encodeURIComponent(prefix)}&limit=1000${cursorQs}`,
        { headers: authHeaders },
      );
      if (!resp.ok) throw new KvError(`kvList(${prefix}) failed: HTTP ${resp.status}`);
      const body = await resp.json();
      if (body && body.success === false) {
        throw new KvError(`kvList(${prefix}) API error`);
      }
      const page = Array.isArray(body?.result) ? body.result : [];
      all.push(...page);
      const nextCursor = body?.result_info?.cursor ?? body?.cursor ?? "";
      const listComplete = body?.result_info?.list_complete ?? body?.list_complete;
      if (listComplete === true || !nextCursor || page.length === 0 || nextCursor === cursor) break;
      cursor = nextCursor;
    }
    return all;
  };

  const kvGet = async (key) => {
    const resp = await fetchFn(
      `${kvBase}/values/${encodeURIComponent(key)}`,
      { headers: authHeaders },
    );
    if (resp.status === 404) return null;
    if (!resp.ok) throw new KvError(`kvGet(${key}) failed: HTTP ${resp.status}`);
    return resp;
  };

  const kvPut = async (key, value, { metadata, expirationTtl } = {}) => {
    const qs = expirationTtl ? `?expiration_ttl=${encodeURIComponent(String(expirationTtl))}` : "";
    const url = `${kvBase}/values/${encodeURIComponent(key)}${qs}`;
    let body = value;
    if (metadata !== undefined) {
      const form = new FormData();
      form.append("value", typeof value === "string" ? value : new Blob([value]));
      form.append("metadata", JSON.stringify(metadata));
      body = form;
    }
    const resp = await fetchFn(url, { method: "PUT", headers: authHeaders, body });
    if (!resp.ok) throw new KvError(`kvPut(${key}) failed: HTTP ${resp.status}`);
    return resp;
  };

  const kvDelete = async (key) => {
    const resp = await fetchFn(
      `${kvBase}/values/${encodeURIComponent(key)}`,
      { method: "DELETE", headers: authHeaders },
    );
    if (!resp.ok && resp.status !== 404) {
      throw new KvError(`kvDelete(${key}) failed: HTTP ${resp.status}`);
    }
    return resp;
  };

  // ---- canonical binaries from the deployment itself --------------------------
  const simResp = await fetchFn(`${workerUrl}/api/sim/current`);
  const trackResp = await fetchFn(`${workerUrl}/api/track/current`);
  const trackHashHex = trackResp.headers.get("x-track-hash");
  const simHashHex = simResp.headers.get("x-sim-hash");
  // The binaries are remote, but this checkout supplies the solid objects.
  // Refuse a rolling deployment before even listing submissions.
  const eventKey = `${trackHashHex}-${simHashHex}-w${WORLD_LAYOUT_VERSION}`;
  if (
    !trackResp.ok ||
    !simResp.ok ||
    !trackHashHex ||
    !simHashHex ||
    trackResp.headers.get("x-event-hash") !== eventKey ||
    simResp.headers.get("x-event-hash") !== eventKey
  ) {
    throw new Error("Referee assets unavailable or changed during download. Retry before reading the queue.");
  }
  const simBytes = new Uint8Array(await simResp.arrayBuffer());
  const trackBytes = new Uint8Array(await trackResp.arrayBuffer());
  const hash = bytes => fnv1a64(bytes).toString(16).padStart(16, "0");
  if (hash(simBytes) !== simHashHex || hash(trackBytes) !== trackHashHex) {
    throw new Error("Referee assets do not match their hashes. Retry before reading the queue.");
  }
  const module = new WebAssembly.Module(simBytes);
  const worldColliders = buildWorldColliders(trackBytes);
  const packedColliders = packWorldColliders(worldColliders);
  logOut(`canonical: sim=${simBytes.length}B track=${trackBytes.length}B colliders=${worldColliders.length} hash=${trackHashHex}`);

  // Verify ABI once up front; warm reusable Wasm instance across the batch.
  let warm = null;
  function getWarmSim() {
    if (!warm) {
      const sim = instantiateSim(module);
      if (sim.sim_abi_version() !== 1) {
        throw new Error(`unsupported sim_abi_version=${sim.sim_abi_version()}`);
      }
      const trackPtr = sim.sim_alloc(trackBytes.length);
      const logPtr = sim.sim_alloc(8 * MAX_TICKS);
      if (!trackPtr || !logPtr) throw new Error("sim_alloc failed");
      new Uint8Array(sim.memory.buffer, trackPtr, trackBytes.length).set(trackBytes);
      let colliderPtr = 0;
      let colliderCount = 0;
      if (sim.sim_register_colliders && worldColliders.length > 0 && packedColliders.byteLength > 0) {
        colliderPtr = sim.sim_alloc(packedColliders.byteLength);
        if (!colliderPtr) throw new Error("sim_alloc collider buffer failed");
        new Uint8Array(sim.memory.buffer, colliderPtr, packedColliders.byteLength).set(packedColliders);
        colliderCount = worldColliders.length;
      }
      warm = { sim, trackPtr, logPtr, colliderPtr, colliderCount };
    }
    return warm;
  }
  // Eagerly check ABI before touching queue.
  getWarmSim();

  // Load existing leaderboard entries for replay-clone checks (preferring KV metadata).
  const knownEntries = [];
  const lbKeys = await kvList(`lb:${eventKey}:`);
  for (const k of lbKeys) {
    if (k.metadata && typeof k.metadata === "object" && typeof k.metadata.pubkey === "string") {
      knownEntries.push(k.metadata);
    } else {
      const r = await kvGet(k.name);
      if (r !== null) {
        try {
          const parsed = await r.json();
          if (parsed && typeof parsed.pubkey === "string") knownEntries.push(parsed);
        } catch {
          // Ignore corrupt legacy leaderboard row.
        }
      }
    }
  }

  // The laps the game brings along for this circuit. Without the file laps are judged as before.
  const house = [];
  try {
    const resp = await fetchFn(`${workerUrl}/house/${trackHashHex}-${simHashHex}.json`);
    const list = resp.ok ? (await resp.json())?.guard : null;
    for (const lap of Array.isArray(list) ? list : []) if (typeof lap?.fp === "string") house.push(lap.fp);
  } catch {
    logOut("house laps could not be read");
  }

  const pending = await kvList("pending:");
  logOut(`${pending.length} pending submission(s)`);

  let accepted = 0;
  let rejected = 0;
  let deferred = 0;
  const errors = [];

  for (const { name: key } of pending) {
    try {
      const entryResp = await kvGet(key);
      if (entryResp === null) continue; // already processed/removed concurrently
      let entry;
      try {
        entry = JSON.parse(await entryResp.text());
      } catch {
        throw new ValidationError("invalid pending JSON");
      }
      if (!entry || typeof entry !== "object") {
        throw new ValidationError("invalid pending entry");
      }
      if (entry.event !== eventKey) {
        // A ValidationError deletes the row. A different referee may still
        // be draining its queue, and legacy rows have no proven layout.
        throw new Error("submission belongs to another or unknown event");
      }
      if (!entry.sig) throw new ValidationError("missing signature");
      if (!entry.pubkey) throw new ValidationError("missing pubkey");
      if (!entry.logB64) throw new ValidationError("missing logB64");

      const log = b64decodeStrict(entry.logB64, "logB64");
      const parsed = parseLapLogStrict(log, trackHashHex);
      const pubkey = b64decodeStrict(entry.pubkey, "pubkey");
      const sig = b64decodeStrict(entry.sig, "sig");
      if (pubkey.length !== 32 || sig.length !== 64) {
        throw new ValidationError("invalid pubkey or sig length");
      }
      if (!(await verifySig(pubkey, sig, log))) {
        throw new ValidationError("bad signature");
      }

      // Recompute behavioral fingerprint & check against existing + same-batch entries
      const pubkeyHex = Buffer.from(pubkey).toString("hex");
      const fp = computeLapFingerprint(parsed.steer, parsed.throttle, parsed.brake);
      const combinedFlags = new Set(
        Array.isArray(entry.flags) ? entry.flags.filter((f) => typeof f === "string") : [],
      );
      const cloneMatch = findReplayClone(fp, pubkeyHex, knownEntries);
      if (cloneMatch?.severe || isHouseLap(fp, house)) {
        throw new ValidationError("replay_clone");
      }
      if (cloneMatch) combinedFlags.add("replay_clone");
      const allFlags = [...combinedFlags];
      if (allFlags.length >= 2) {
        throw new ValidationError(`heuristics_failed: ${allFlags.join(",")}`);
      }
      const trust =
        allFlags.length === 0
          ? "verified"
          : allFlags.length === 1 && allFlags[0] === "no_session_proof"
            ? "legacy"
            : "flagged";

      // Headless replay against canonical sim.wasm
      const { sim, trackPtr, logPtr, colliderPtr, colliderCount } = getWarmSim();
      if (sim.sim_load_track(trackPtr, trackBytes.length) !== 0) {
        warm = null;
        throw new Error("track load failed");
      }
      if (colliderCount > 0 && sim.sim_register_colliders) {
        if (sim.sim_register_colliders(colliderPtr, colliderCount) < 0) {
          warm = null;
          throw new Error("collider registration failed");
        }
      }
      sim.sim_reset();
      const { setup } = parsed;
      if (parsed.version === 3) {
        // As worker/src/replay.ts: the signed bytes, and live controls only where the track has them.
        if (parsed.usesControls && !((sim.sim_features?.() ?? 0) & 1)) throw new ValidationError("live controls on a track without them");
        new Uint8Array(sim.memory.buffer, logPtr, 12).set(log.subarray(parsed.tail - 12, parsed.tail));
        if (sim.sim_set_setup3?.(logPtr) !== 1) throw new ValidationError("car setup unavailable");
      } else if (setup && sim.sim_set_setup?.(setup.wing, setup.bias, setup.gearing) !== 1) {
        throw new ValidationError("car setup unavailable");
      }
      const tickBytes = log.subarray(20, 20 + 8 * parsed.tickCount);
      new Uint8Array(sim.memory.buffer, logPtr, tickBytes.length).set(tickBytes);
      let status;
      let hash;
      let lapTicks;
      try {
        status = sim.sim_replay(logPtr, parsed.tickCount) >>> 0;
        hash = (BigInt(sim.sim_state_hash_hi() >>> 0) << 32n) | BigInt(sim.sim_state_hash_lo() >>> 0);
        lapTicks = sim.sim_lap_time_ticks();
      } catch (simErr) {
        warm = null;
        throw new ValidationError(`sim replay trapped: ${simErr.message}`);
      }

      if ((status & 0x80000000) !== 0) {
        warm = null;
        throw new ValidationError(`sim error (status=0x${status.toString(16)})`);
      }
      if (!(status & 0x2) || (status & 0x8) !== 0) {
        throw new ValidationError(`lap not valid (status=0x${status.toString(16)})`);
      }
      if ((status & TRACK_LIMITS) !== 0) throw new ValidationError("track_limits");
      if (hash !== parsed.finalHash || lapTicks !== parsed.claimed) {
        throw new ValidationError("replay mismatch");
      }

      // Personal-best dedupe + leaderboard write (mirrors worker/src/leaderboard.ts).
      const bestKey = `best:${eventKey}:${pubkeyHex}`;
      const bestResp = await kvGet(bestKey);
      const parsedPrev = bestResp === null ? Infinity : parseInt(await bestResp.text(), 10);
      const prevTicks = Number.isFinite(parsedPrev) && parsedPrev > 0 ? parsedPrev : Infinity;

      const cleanName = sanitizeName(entry.name);
      const lbEntry = {
        pubkey: pubkeyHex,
        name: cleanName,
        ticks: lapTicks,
        ms: Math.round((lapTicks * 1000) / TICK_RATE),
        submittedAt: typeof entry.submittedAt === "string" ? entry.submittedAt : new Date().toISOString(),
        flags: allFlags,
        fp,
        trust,
      };

      if (lapTicks < prevTicks) {
        await kvPut(
          `lb:${eventKey}:${pad8(lapTicks)}:${pubkeyHex.slice(0, 16)}`,
          JSON.stringify(lbEntry),
          { metadata: lbEntry },
        );
        await kvPut(bestKey, String(lapTicks));
        await kvPut(
          `log:${eventKey}:${pubkeyHex.slice(0, 16)}`,
          Buffer.from(log),
          { expirationTtl: LOG_TTL_S },
        );
        if (Number.isFinite(prevTicks)) {
          await kvDelete(`lb:${eventKey}:${pad8(prevTicks)}:${pubkeyHex.slice(0, 16)}`);
        }
        logOut(`ACCEPTED ${key}: ${cleanName} ${(lapTicks / TICK_RATE).toFixed(3)}s (PB)`);
      } else {
        logOut(`accepted ${key}: ${cleanName} — slower than PB, not listed`);
      }

      // Record accepted entry for same-batch replay-clone detection without evicting a faster PB.
      const existingIdx = knownEntries.findIndex((e) => e.pubkey === pubkeyHex);
      if (existingIdx >= 0) {
        if (lapTicks < prevTicks) knownEntries[existingIdx] = lbEntry;
      } else {
        knownEntries.push(lbEntry);
      }

      await kvDelete(key);
      accepted++;
    } catch (err) {
      if (err instanceof ValidationError) {
        rejected++;
        logOut(`REJECTED ${key}: ${err.message}`);
        try {
          await kvDelete(key); // rejected submissions don't get retried
        } catch (delErr) {
          logOut(`WARN failed to delete rejected ${key}: ${delErr.message}`);
        }
      } else {
        deferred++;
        errors.push({ key, message: err instanceof Error ? err.message : String(err) });
        logOut(`DEFERRED ${key} (transient error): ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  logOut("sweep complete");
  return { processed: pending.length, accepted, rejected, deferred, errors };
}

async function main() {
  await sweepPending();
}

const isMain =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
