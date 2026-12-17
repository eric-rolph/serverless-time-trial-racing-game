// The asynchronous referee (docs/ARCHITECTURE.md). Pipeline per submission:
//   verify signature → telemetry heuristics → wasm replay → KV leaderboard.

// Bundled artifacts — wrangler rules: CompiledWasm for .wasm, Data for .bin.
// CI copies the freshly built sim.wasm + weekly track here before deploy.
// sim_wasm.bin is the same bytes as sim.wasm, imported as Data so we can SERVE
// the canonical binary to clients — a self-built sim.wasm from a different
// compiler version would hash-mismatch on replay.
import SIM_WASM from "../assets/sim.wasm";
import SIM_WASM_BYTES from "../assets/sim_wasm.bin";
import TRACK_BIN from "../assets/track.bin";

import { verifyAndAnalyzeBehavior } from "./behavior";
import { computeLapFingerprint, findReplayClone } from "./fingerprint";
import { analyzeTelemetry, type HeuristicContext } from "./heuristics";
import { recordLap, topEntries } from "./leaderboard";
import {
  b64decode,
  b64encode,
  fnv1a64,
  hex64,
  LogFormatError,
  MAX_LOG_BYTES,
  parseLapLog,
  parseSubmitHeader,
  ticksToMs,
  type SubmitHeader,
} from "./protocol";
import { replayLap } from "./replay";
import {
  finalizeClaimedSession,
  issueSessionToken,
  resolveSessionSecret,
  tryClaimSession,
  verifySessionToken,
} from "./session";
import { verifySignature } from "./verify";

export interface Env {
  LEADERBOARD: KVNamespace;
  /** "edge" (default): replay at the edge, needs Workers Paid CPU budget.
   *  "queue": free-plan mode — verify signature + heuristics here, park the
   *  log in KV as pending:*, and let the GitHub Actions sweeper
   *  (.github/workflows/validate-pending.yml) replay it within ~30 min. */
  VALIDATE_MODE?: string;
  /** Optional HMAC secret for stateless /api/session challenges (ADR-009).
   *  If unset, a 256-bit key is provisioned once in KV and cached per isolate. */
  SESSION_SECRET?: string;
}

export interface RefereeAssets {
  simModule: WebAssembly.Module;
  simBytes: ArrayBuffer | Uint8Array;
  trackBytes: ArrayBuffer | Uint8Array;
}

const encoder = new TextEncoder();
const MAX_DIAG_BYTES = 16 * 1024;
const DIAG_RATE_LIMIT = 10;
const DIAG_WINDOW_MS = 60_000;

const json = (obj: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*", ...headers },
  });

function toArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

function safeSend(ws: WebSocket, payload: string): boolean {
  try {
    ws.send(payload);
    return true;
  } catch {
    return false;
  }
}

function safeClose(ws: WebSocket, code = 1000): void {
  try {
    ws.close(code);
  } catch {
    // Client may already have disconnected.
  }
}

/** Runtimes deliver WebSocket binary frames as ArrayBuffer, a view, or a Blob
 *  depending on spec vintage — normalize all three, and name the type if it's
 *  something else so the rejection detail is diagnosable. */
async function toBuffer(data: unknown): Promise<ArrayBuffer> {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  }
  if (typeof Blob !== "undefined" && data instanceof Blob) return data.arrayBuffer();
  throw new Error(`unsupported binary frame type: ${Object.prototype.toString.call(data)}`);
}

export function createRefereeHandler(assets: RefereeAssets): ExportedHandler<Env> {
  const simModule = assets.simModule;
  const simBuf = toArrayBuffer(assets.simBytes);
  const trackBuf = toArrayBuffer(assets.trackBytes);
  const trackBytes = new Uint8Array(trackBuf);
  const simBytes = new Uint8Array(simBuf);

  // Computed once per isolate/handler; identity of the currently deployed track & kernel.
  const trackHash = fnv1a64(trackBytes);
  const trackHashHex = hex64(trackHash);
  const simHashHex = hex64(fnv1a64(simBytes));

  // A change of physics creates a new competition even on the same layout.
  // Use a hyphen within the event key to preserve the KV rank field offsets.
  const eventKey = (track: string) => `${track}-${simHashHex}`;

  // Per-isolate sliding window rate limiter for /api/diag writes.
  const diagTimestamps: number[] = [];

  /** Serve a per-deploy binary artifact with ETag revalidation. The URLs are
   *  mutable (same path, new bytes after a deploy), so no-cache + etag — the
   *  browser revalidates every load and gets a body-less 304 unless the deploy
   *  changed the artifact. Never max-age/immutable here. */
  const binaryWithEtag = (
    request: Request,
    body: BodyInit,
    contentType: string,
    hashHeader: string,
    hashHex: string,
  ): Response => {
    const etag = `"${hashHex}"`;
    const headers: Record<string, string> = {
      "content-type": contentType,
      [hashHeader]: hashHex,
      "x-event-hash": eventKey(trackHashHex),
      etag,
      "cache-control": "no-cache",
      "access-control-allow-origin": "*",
    };
    const inm = request.headers.get("if-none-match");
    if (inm && inm.split(",").some((t) => t.trim().replace(/^W\//, "") === etag || t.trim() === "*")) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(body, { headers });
  };

  function handleSubmission(ws: WebSocket, env: Env, ctx: ExecutionContext): void {
    ws.accept();
    let header: SubmitHeader | null = null;
    let settled = false;

    ws.addEventListener("close", () => {
      settled = true;
    });
    ws.addEventListener("error", () => {
      settled = true;
    });

    const reject = (reason: string, detail?: string) => {
      settled = true;
      safeSend(ws, JSON.stringify({ type: "result", status: "rejected", reason, detail }));
      safeClose(ws, 1000);
    };

    ws.addEventListener("message", (event) => {
      if (settled) return;
      try {
        if (typeof event.data === "string") {
          if (header !== null) return reject("log_malformed", "duplicate header");
          header = parseSubmitHeader(event.data);
          safeSend(ws, JSON.stringify({ type: "ack", stage: "received" }));
          return;
        }
        if (header === null) return reject("log_malformed", "binary before header");
        const h = header;
        settled = true;
        ctx.waitUntil(
          (async () => {
            let raw: ArrayBuffer;
            try {
              raw = await toBuffer(event.data);
            } catch (err) {
              safeSend(
                ws,
                JSON.stringify({
                  type: "result",
                  status: "rejected",
                  reason: "log_malformed",
                  detail: String(err),
                }),
              );
              safeClose(ws, 1000);
              return;
            }
            try {
              await processLog(ws, env, h, raw);
            } catch (err) {
              safeSend(
                ws,
                JSON.stringify({
                  type: "result",
                  status: "rejected",
                  reason: "internal",
                  detail: String(err),
                }),
              );
              safeClose(ws, 1011);
            }
          })(),
        );
      } catch (err) {
        if (err instanceof LogFormatError) {
          reject(err.message === "too_large" ? "too_large" : "log_malformed", err.message);
        } else {
          reject("internal", String(err));
        }
      }
    });
  }

  async function processLog(
    ws: WebSocket,
    env: Env,
    header: SubmitHeader,
    raw: ArrayBuffer,
  ): Promise<void> {
    const rawBytes = new Uint8Array(raw);
    const done = (msg: Record<string, unknown>) => {
      safeSend(ws, JSON.stringify(msg));
      safeClose(ws, 1000);
    };

    if (rawBytes.byteLength > MAX_LOG_BYTES) {
      return done({
        type: "result",
        status: "rejected",
        reason: "too_large",
        detail: `bytes=${rawBytes.byteLength}`,
      });
    }
    if (header.logBytes !== 0 && header.logBytes !== rawBytes.byteLength) {
      return done({
        type: "result",
        status: "rejected",
        reason: "log_malformed",
        detail: `logBytes=${header.logBytes} actual=${rawBytes.byteLength}`,
      });
    }

    // Parse + track match --------------------------------------------------------
    let log;
    try {
      log = parseLapLog(raw);
    } catch (err) {
      const reason =
        err instanceof LogFormatError && err.message === "too_large" ? "too_large" : "log_malformed";
      return done({ type: "result", status: "rejected", reason, detail: String(err) });
    }
    if (log.claimedLapTicks < 1 || log.claimedLapTicks > log.tickCount) {
      return done({
        type: "result",
        status: "rejected",
        reason: "log_malformed",
        detail: `claimedLapTicks=${log.claimedLapTicks} tickCount=${log.tickCount}`,
      });
    }
    if (log.trackHash !== trackHash) {
      return done({
        type: "result",
        status: "rejected",
        reason: "track_mismatch",
        detail: `log=${hex64(log.trackHash)} active=${trackHashHex}`,
      });
    }

    // 1. Signature ---------------------------------------------------------------
    let pubkey: Uint8Array;
    let sig: Uint8Array;
    try {
      pubkey = b64decode(header.pubkey, 32);
      sig = b64decode(header.sig, 64);
    } catch (err) {
      return done({ type: "result", status: "rejected", reason: "log_malformed", detail: String(err) });
    }
    if (!(await verifySignature(pubkey, sig, rawBytes))) {
      return done({ type: "result", status: "rejected", reason: "bad_signature" });
    }
    safeSend(ws, JSON.stringify({ type: "ack", stage: "verified" }));

    // 2. Multi-layer Anti-TAS gate (ADR-006 + ADR-009):
    //    2A: Stateless session challenge + signed RuntimeBehaviorV1
    //    2B: 4-channel input-stream forensics (steer, throttle, brake, flags)
    //    2C: Cross-leaderboard 128-byte behavioral clone fingerprint
    const pubkeyHex = [...pubkey].map((b) => b.toString(16).padStart(2, "0")).join("");
    const combinedFlags = new Set<string>();
    let expectedSid: string | undefined;
    let sessionElapsedMs: number | undefined;
    let heuristicContext: HeuristicContext | undefined;

    if (header.sessionToken !== undefined) {
      const secret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET);
      const sv = await verifySessionToken(
        secret,
        header.sessionToken,
        trackHashHex,
        simHashHex,
        ticksToMs(Math.max(log.tickCount, log.claimedLapTicks)),
        Date.now(),
        env.LEADERBOARD,
      );
      if (sv.tampered) {
        return done({
          type: "result",
          status: "rejected",
          reason: "telemetry_tampered",
          detail: sv.reason,
        });
      }
      expectedSid = sv.payload?.sid;
      sessionElapsedMs = sv.elapsedMs;
      for (const f of sv.flags) combinedFlags.add(f);
    }

    const hasBehavior = header.behaviorJson !== undefined || header.behaviorSig !== undefined;
    if (hasBehavior) {
      if (!header.behaviorJson || !header.behaviorSig) {
        return done({
          type: "result",
          status: "rejected",
          reason: "telemetry_tampered",
          detail: "incomplete_behavior_envelope",
        });
      }
      const logHash64 = fnv1a64(rawBytes);
      const bv = await verifyAndAnalyzeBehavior(
        pubkey,
        header.behaviorJson,
        header.behaviorSig,
        log,
        logHash64,
        expectedSid,
        sessionElapsedMs,
      );
      if (bv.tampered) {
        return done({
          type: "result",
          status: "rejected",
          reason: "telemetry_tampered",
          detail: bv.reason,
        });
      }
      if (bv.parsed) heuristicContext = { inputMode: bv.parsed.inputMode };
      for (const f of bv.flags) combinedFlags.add(f);
    }

    // Atomically claim and burn the single-use session token BEFORE heuristics/replay
    // so concurrent WS bursts and failed-probe oracles can never reuse a session token.
    if (expectedSid) {
      const claimed = await tryClaimSession(env.LEADERBOARD, expectedSid);
      if (!claimed) {
        return done({
          type: "result",
          status: "rejected",
          reason: "telemetry_tampered",
          detail: "session_token_reused",
        });
      }
      let burned = false;
      try {
        await finalizeClaimedSession(env.LEADERBOARD, expectedSid, pubkeyHex, true);
        burned = true;
      } finally {
        if (!burned) {
          await finalizeClaimedSession(env.LEADERBOARD, expectedSid, pubkeyHex, false);
        }
      }
    }

    if (!header.sessionToken || !hasBehavior) {
      // Backward-compatible advisory signal: legacy clients still pass if
      // input-stream forensics are spotless; offline TAS scripts bypassing
      // /api/session are hard-rejected on ANY single forensic flag.
      combinedFlags.add("no_session_proof");
    }

    const verdict = analyzeTelemetry(log.steer, log.throttle, log.brake, log.flags, heuristicContext);
    for (const f of verdict.flags) combinedFlags.add(f);

    const fp = computeLapFingerprint(log.steer, log.throttle, log.brake);
    const existingTop = await topEntries(env.LEADERBOARD, eventKey(trackHashHex), 100);
    const cloneMatch = findReplayClone(fp, pubkeyHex, existingTop);
    if (cloneMatch?.severe) {
      return done({
        type: "result",
        status: "rejected",
        reason: "heuristics_failed",
        detail: "replay_clone",
      });
    }
    if (cloneMatch) combinedFlags.add("replay_clone");

    const allFlags = [...combinedFlags];
    if (allFlags.length >= 2) {
      return done({
        type: "result",
        status: "rejected",
        reason: "heuristics_failed",
        detail: allFlags.join(","),
      });
    }
    safeSend(ws, JSON.stringify({ type: "ack", stage: "heuristics" }));

    const trust: "verified" | "legacy" | "flagged" =
      allFlags.length === 0
        ? "verified"
        : allFlags.length === 1 && allFlags[0] === "no_session_proof"
          ? "legacy"
          : "flagged";

    // Free-tier mode: defer the CPU-heavy replay to the Actions sweeper.
    if (env.VALIDATE_MODE === "queue") {
      const b64 = b64encode(rawBytes);
      const key = `pending:${Date.now()}:${crypto.randomUUID().slice(0, 8)}`;
      await env.LEADERBOARD.put(
        key,
        JSON.stringify({
          event: eventKey(trackHashHex),
          name: header.name,
          pubkey: header.pubkey,
          sig: header.sig,
          logB64: b64,
          flags: allFlags,
          fp,
          trust,
          submittedAt: new Date().toISOString(),
        }),
        { expirationTtl: 7 * 24 * 3600 },
      );
      return done({ type: "result", status: "pending", lapTimeMs: ticksToMs(log.claimedLapTicks) });
    }

    // 3+4. Headless replay through the same physics binary ------------------------
    const replay = replayLap(simModule, trackBytes, log, rawBytes);
    if (!replay.ok) {
      return done({ type: "result", status: "rejected", reason: "replay_mismatch", detail: replay.reason });
    }
    safeSend(ws, JSON.stringify({ type: "ack", stage: "replayed" }));

    // 5. Leaderboard ---------------------------------------------------------------
    const { improved, rank } = await recordLap(env.LEADERBOARD, eventKey(trackHashHex), {
      pubkey: pubkeyHex,
      name: header.name,
      ticks: replay.lapTicks!,
      ms: replay.lapTimeMs!,
      submittedAt: new Date().toISOString(),
      flags: allFlags,
      fp,
      trust,
    });

    // Replay viewer: persist the validated log so anyone can race this lap as a
    // ghost. Input logs are public by design — they ARE the leaderboard entry.
    if (improved) {
      await env.LEADERBOARD.put(`log:${eventKey(trackHashHex)}:${pubkeyHex.slice(0, 16)}`, raw, {
        expirationTtl: 30 * 24 * 3600,
      });
    }

    const acceptedMsg: Record<string, unknown> = {
      type: "result",
      status: "accepted",
      lapTimeMs: ticksToMs(replay.lapTicks!),
      rank,
      trust,
    };
    if (allFlags.length > 0) acceptedMsg.flags = allFlags;
    done(acceptedMsg);
  }

  return {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
      const url = new URL(request.url);

      switch (url.pathname) {
        case "/":
          return json({
            service: "sttr-referee",
            rev: 7,
            sim: simHashHex,
            track: trackHashHex,
            endpoints: [
              "/api/session",
              "/api/submit (ws)",
              "/api/leaderboard",
              "/api/track/current",
              "/api/sim/current",
              "/api/replay?track&player",
            ],
          });

        case "/api/session": {
          if (request.method !== "GET") return json({ error: "GET only" }, 405);
          const secret = await resolveSessionSecret(env.LEADERBOARD, env.SESSION_SECRET);
          const { token, payload } = await issueSessionToken(secret, trackHashHex, simHashHex);
          return json(
            { token, sid: payload.sid, issuedAtMs: payload.iat, track: payload.track, sim: payload.sim },
            200,
            { "cache-control": "no-store" },
          );
        }

        case "/api/sim/current":
          return binaryWithEtag(request, simBuf, "application/wasm", "x-sim-hash", simHashHex);

        case "/api/diag": {
          // Remote-debug drop box: the setup panel uploads device state here so
          // input problems can be diagnosed without screenshot ping-pong.
          if (request.method !== "POST") return json({ error: "POST only" }, 405);
          const now = Date.now();
          while (diagTimestamps.length > 0 && now - diagTimestamps[0] >= DIAG_WINDOW_MS) {
            diagTimestamps.shift();
          }
          if (diagTimestamps.length >= DIAG_RATE_LIMIT) {
            return json({ error: "rate limited" }, 429);
          }
          const clHeader = request.headers.get("content-length");
          if (clHeader !== null) {
            const cl = Number(clHeader);
            if (Number.isFinite(cl) && cl > MAX_DIAG_BYTES) {
              return json({ error: "too large" }, 413);
            }
          }
          const body = await request.text();
          if (body.length > MAX_DIAG_BYTES || encoder.encode(body).byteLength > MAX_DIAG_BYTES) {
            return json({ error: "too large" }, 413);
          }
          try {
            JSON.parse(body);
          } catch {
            return json({ error: "invalid json" }, 400);
          }
          diagTimestamps.push(now);
          const key = `diag:${new Date(now).toISOString()}:${crypto.randomUUID().slice(0, 8)}`;
          await env.LEADERBOARD.put(key, body, { expirationTtl: 7 * 24 * 3600 });
          return json({ key });
        }

        case "/api/replay": {
          const t = url.searchParams.get("track") ?? trackHashHex;
          const player = url.searchParams.get("player") ?? "";
          if (!/^[0-9a-f]{16}$/.test(t) || !/^[0-9a-f]{16}$/.test(player)) {
            return json({ error: "bad track/player id" }, 400);
          }
          const bytes = await env.LEADERBOARD.get(`log:${eventKey(t)}:${player}`, "arrayBuffer");
          if (!bytes) return json({ error: "no replay stored" }, 404);
          return new Response(bytes, {
            headers: { "content-type": "application/octet-stream", "access-control-allow-origin": "*" },
          });
        }

        case "/api/track/current":
          return binaryWithEtag(request, trackBuf, "application/octet-stream", "x-track-hash", trackHashHex);

        case "/api/leaderboard": {
          const track = url.searchParams.get("track") ?? trackHashHex;
          if (!/^[0-9a-f]{16}$/.test(track)) return json({ error: "bad track hash" }, 400);
          return json(
            { track, sim: simHashHex, entries: await topEntries(env.LEADERBOARD, eventKey(track)) },
            200,
            { "cache-control": "public, max-age=15, stale-while-revalidate=30" },
          );
        }

        case "/api/submit": {
          if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
            return json({ error: "expected websocket" }, 426);
          }
          const pair = new WebSocketPair();
          handleSubmission(pair[1], env, ctx);
          return new Response(null, { status: 101, webSocket: pair[0] });
        }

        default:
          return json({ error: "not found" }, 404);
      }
    },
  };
}

export default createRefereeHandler({
  simModule: SIM_WASM,
  simBytes: SIM_WASM_BYTES as ArrayBuffer,
  trackBytes: TRACK_BIN as ArrayBuffer,
}) satisfies ExportedHandler<Env>;
