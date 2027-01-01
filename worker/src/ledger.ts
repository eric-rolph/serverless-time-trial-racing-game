// Strongly-consistent SQLite-backed Cloudflare Durable Object (RefereeLedger).
//
// Provides single-writer linearizable ACID serialization at Cloudflare's edge,
// eliminating cross-POP KV eventual-consistency races for:
//   1. Singleton 256-bit HMAC master secret (zero cold-start split-brain)
//   2. Atomic single-use /api/session nonce burn (blocks concurrent multi-POP replay)
//   3. Atomic sliding-window rate limiting across all endpoints
//   4. Exact-log SHA-256 deduplication across drivers
//   5. Atomic hash-chained, HMAC-sealed leaderboard writes (zero PB TOCTOU races)
//   6. Atomic single-use staging & promotion for deferred driver name claims
//   7. The answer given to every used session token, so that a lap sent again after a lost
//      connection gets that answer instead of a refusal
//
// Zero external imports — compatible with Cloudflare Workers runtime AND Node/Vitest.

import { nextAuditChainHash, ROTATION_PERIOD_MS, toB64Url, type SealableLeaderboardEntry } from "./integrity";

const GENESIS_CHAIN_HASH = "0".repeat(64);
const MAX_RATE_WINDOW_ROWS = 4096;
/** Who scores in the cup on a circuit: as many as in a race of the season. */
const CUP_PLACES = 8;
/** Everybody who shares the eighth time scores too. No more laps of one event than this are read. */
const CUP_ROWS = 32;
/** How many events back a rating looks for laps: two months when every circuit is one event. */
const RATED_EVENTS = 24;
/** A check that has given no answer after this long has died with its connection or its isolate. */
export const CHECK_ABANDONED_MS = 30_000;
/** A lap that ends the referee every time must not be tried for ever. */
export const MAX_CHECKS = 3;

export interface StagedUnclaimedRecord {
  eventKey: string;
  pubkey: string;
  claimId: string;
  ticks: number;
  ms: number;
  stateHash: string;
  logSha256: string;
  trust: "verified" | "legacy" | "flagged";
  flags: string[];
  fp?: string;
  submittedAt: string;
  claimMac: string;
  expiresAt: number;
  /** How the lap was driven. For display only, so neither the claim nor the seal covers them. */
  input?: string;
  assist?: string;
}

/**
 * What the referee may do with a session token:
 * `check` - this submission is the one to replay, `answered` - the same lap was already judged,
 * `checking` - it is being judged right now, `used` - the token belongs to another lap.
 */
export type SessionClaim =
  | { state: "check" }
  | { state: "answered"; answer: Record<string, unknown> }
  | { state: "checking" }
  | { state: "used" };

/** A time among the published times of one event: its place, how many drivers there are, and how many are slower. */
export interface Standing { rank: number; total: number; slower: number }

/** The house lap of an event: what a rating measures by. */
export interface Reference { eventKey: string; ms: number }
export interface CupEvent { eventKey: string; period: number; top: SealableLeaderboardEntry[] }
export interface DriverResult { eventKey: string; period: number; ms: number; reference: number | null }

export interface LedgerClient {
  getOrCreateSecret(): Promise<string>;
  rateLimit(bucket: string, limit: number, windowMs: number, nowMs?: number): Promise<{ allowed: boolean; remaining: number; retryAfterMs: number }>;
  consumeSession(sid: string, pubkey: string, ttlMs: number, nowMs?: number): Promise<boolean>;
  consumeNonce(nonce: string, kind: string, ttlMs: number, nowMs?: number): Promise<boolean>;
  checkLogHash(eventKey: string, logSha256: string, pubkey: string): Promise<{ duplicateOfOther: boolean; ownerPubkey?: string }>;
  recordLap(eventKey: string, entry: SealableLeaderboardEntry & { mac: string }, nowMs?: number, referenceMs?: number | null): Promise<{ improved: boolean; chainHead: string } & Standing>;
  stageUnclaimed(record: StagedUnclaimedRecord, nowMs?: number): Promise<{ staged: boolean; projectedRank: number; qualifies: boolean; active: StagedUnclaimedRecord }>;
  getUnclaimed(eventKey: string, pubkey: string, nowMs?: number): Promise<StagedUnclaimedRecord | null>;
  consumeUnclaimedAndPromote(args: {
    eventKey: string;
    pubkey: string;
    claimId: string;
    sealedEntry: SealableLeaderboardEntry & { mac: string };
    nowMs?: number;
    referenceMs?: number | null;
  }): Promise<{ ok: boolean; reason?: string; improved?: boolean; chainHead?: string } & Partial<Standing>>;
  topEntries(eventKey: string, limit?: number, offset?: number): Promise<{ entries: SealableLeaderboardEntry[]; total: number; chainHead: string }>;
  /** Where a driver stands, by the first 16 digits of the public key. `place` is null without a published lap.
   *  Equal times share the `rank`; `position` is the row in the standings, which tells the page. */
  placeOf(eventKey: string, player: string): Promise<{ total: number; place: (Standing & { ms: number; position: number }) | null }>;
  /** The fastest verified laps of every event from period `from` to period `to`. */
  cupEvents(from: number, to: number): Promise<{ events: CupEvent[] }>;
  /** Verified laps of up to 96 drivers, by the first 16 digits of their keys, on the newest circuits. */
  driverResults(players: string[], current?: Reference | null): Promise<{ results: Record<string, DriverResult[]> }>;
  auditChain(eventKey: string, limit?: number): Promise<{ count: number; head: string; verified: boolean }>;
  reserveAiBudget(day: string, costNeurons: number, softCap: number): Promise<{ allowed: boolean; usedNeurons: number; calls: number }>;
  getAiBudget(day: string): Promise<{ usedNeurons: number; calls: number }>;
}

/** What the lap referee needs on top: the verdicts that belong to used session tokens. */
export interface VerdictLedger extends LedgerClient {
  claimSession(sid: string, pubkey: string, logSha256: string, ttlMs: number, nowMs?: number): Promise<SessionClaim>;
  storeAnswer(sid: string, pubkey: string, logSha256: string, answer: Record<string, unknown>): Promise<void>;
  /** The check broke off without a verdict: the next attempt with the same lap may start at once. */
  releaseSession(sid: string, pubkey: string, logSha256: string): Promise<void>;
}

function jsonResp(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Cloudflare SQLite Durable Object backing the global referee ledger.
 * Exported from worker/src/index.ts and bound as env.REFEREE_LEDGER.
 */
export class RefereeLedger {
  private readonly sql: SqlStorage;
  private initialized = false;
  private pruneCounter = 0;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly state: DurableObjectState) {
    this.sql = state.storage.sql;
  }

  /**
   * Hashing the audit chain waits, and while it waits the object takes other requests: two laps at the same moment
   * would both follow the same link. Everything that adds a link goes through here, one after the other.
   */
  private inOrder<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work);
    this.tail = run.catch(() => {});
    return run;
  }

  private ensureSchema(): void {
    if (this.initialized) return;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS secrets (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS consumed_sessions (
        sid TEXT PRIMARY KEY,
        pubkey TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS session_answers (
        sid TEXT PRIMARY KEY,
        pubkey TEXT NOT NULL,
        log_sha256 TEXT NOT NULL,
        answer TEXT,
        started_at INTEGER NOT NULL,
        checks INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS lap_labels (
        event_key TEXT NOT NULL,
        log_sha256 TEXT NOT NULL,
        input TEXT,
        assist TEXT,
        PRIMARY KEY (event_key, log_sha256)
      );
      CREATE TABLE IF NOT EXISTS consumed_nonces (
        nonce TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rate_limits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bucket TEXT NOT NULL,
        ts INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_rate_limits_bucket_ts ON rate_limits(bucket, ts);
      CREATE TABLE IF NOT EXISTS log_hashes (
        event_key TEXT NOT NULL,
        log_sha256 TEXT NOT NULL,
        pubkey TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (event_key, log_sha256)
      );
      CREATE TABLE IF NOT EXISTS leaderboard_entries (
        event_key TEXT NOT NULL,
        pubkey TEXT NOT NULL,
        ticks INTEGER NOT NULL,
        ms INTEGER NOT NULL,
        name TEXT NOT NULL,
        state_hash TEXT NOT NULL,
        log_sha256 TEXT NOT NULL,
        trust TEXT NOT NULL,
        flags_json TEXT NOT NULL,
        fp TEXT,
        submitted_at TEXT NOT NULL,
        mac TEXT NOT NULL,
        PRIMARY KEY (event_key, pubkey)
      );
      CREATE INDEX IF NOT EXISTS idx_lb_event_ticks ON leaderboard_entries(event_key, ticks ASC);
      CREATE TABLE IF NOT EXISTS ai_budget (
        day TEXT PRIMARY KEY,
        neurons INTEGER NOT NULL,
        calls INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS unclaimed_laps (
        event_key TEXT NOT NULL,
        pubkey TEXT NOT NULL,
        claim_id TEXT NOT NULL,
        ticks INTEGER NOT NULL,
        ms INTEGER NOT NULL,
        state_hash TEXT NOT NULL,
        log_sha256 TEXT NOT NULL,
        trust TEXT NOT NULL,
        flags_json TEXT NOT NULL,
        fp TEXT,
        submitted_at TEXT NOT NULL,
        claim_mac TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (event_key, pubkey)
      );
      CREATE TABLE IF NOT EXISTS audit_chain (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_key TEXT NOT NULL,
        action TEXT NOT NULL,
        pubkey TEXT NOT NULL,
        ticks INTEGER NOT NULL,
        entry_mac TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        chain_hash TEXT NOT NULL,
        ts INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_event_seq ON audit_chain(event_key, seq DESC);
      CREATE TABLE IF NOT EXISTS events (
        event_key TEXT PRIMARY KEY,
        period INTEGER NOT NULL,
        reference_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_events_period ON events(period);
    `);
    // Once, when this table is new: the events that already have laps. Their period is that of the first lap.
    this.sql.exec(`
      INSERT OR IGNORE INTO events (event_key, period)
      SELECT event_key, CAST(strftime('%s', MIN(submitted_at)) AS INTEGER) / ${ROTATION_PERIOD_MS / 1000}
      FROM leaderboard_entries WHERE NOT EXISTS (SELECT 1 FROM events)
      GROUP BY event_key HAVING strftime('%s', MIN(submitted_at)) IS NOT NULL
    `);
    this.initialized = true;
  }

  private maybePrune(nowMs: number): void {
    this.pruneCounter++;
    if ((this.pruneCounter & 31) !== 0) return;
    this.sql.exec("DELETE FROM consumed_sessions WHERE expires_at <= ?", nowMs);
    this.sql.exec("DELETE FROM session_answers WHERE expires_at <= ?", nowMs);
    this.sql.exec("DELETE FROM consumed_nonces WHERE expires_at <= ?", nowMs);
    this.sql.exec("DELETE FROM unclaimed_laps WHERE expires_at <= ?", nowMs);
    this.sql.exec("DELETE FROM rate_limits WHERE ts <= ?", nowMs - 3_600_000);
  }

  private latestChainHash(eventKey: string): string {
    const rows = this.sql
      .exec<{ chain_hash: string }>(
        "SELECT chain_hash FROM audit_chain WHERE event_key = ? ORDER BY seq DESC LIMIT 1",
        eventKey,
      )
      .toArray();
    return rows.length > 0 ? rows[0].chain_hash : GENESIS_CHAIN_HASH;
  }

  private computeRank(eventKey: string, ticks: number): number {
    const rows = this.sql
      .exec<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM leaderboard_entries WHERE event_key = ? AND ticks < ?",
        eventKey,
        ticks,
      )
      .toArray();
    return (rows[0]?.cnt ?? 0) + 1;
  }

  /** Reads one index row for each driver of the event, so it is for a posted lap or somebody's own place, not for a list. */
  private standing(eventKey: string, ticks: number): Standing {
    const r = this.sql
      .exec<{ total: number; faster: number | null; slower: number | null }>(
        "SELECT COUNT(*) AS total, SUM(ticks < ?) AS faster, SUM(ticks > ?) AS slower FROM leaderboard_entries WHERE event_key = ?",
        ticks,
        ticks,
        eventKey,
      )
      .toArray()[0];
    return { rank: Number(r?.faster ?? 0) + 1, total: Number(r?.total ?? 0), slower: Number(r?.slower ?? 0) };
  }

  /** An event with a published lap has a row here. What the house lap took may become known later. */
  private noteEvent(eventKey: string, nowMs: number, referenceMs: unknown): void {
    this.sql.exec(
      "INSERT OR IGNORE INTO events (event_key, period) VALUES (?, ?)",
      eventKey,
      Math.floor(nowMs / ROTATION_PERIOD_MS),
    );
    this.noteReference(eventKey, referenceMs);
  }

  private noteReference(eventKey: string, referenceMs: unknown): void {
    const ms = Math.round(Number(referenceMs));
    if (!(ms > 0)) return;
    this.sql.exec("UPDATE events SET reference_ms = ? WHERE event_key = ? AND reference_ms IS NULL", ms, eventKey);
  }

  private keepLabels(eventKey: string, lap: { logSha256?: string; input?: string; assist?: string }): void {
    if (!lap.logSha256 || (!lap.input && !lap.assist)) return;
    this.sql.exec(
      "INSERT OR REPLACE INTO lap_labels (event_key, log_sha256, input, assist) VALUES (?, ?, ?, ?)",
      eventKey,
      lap.logSha256,
      lap.input ?? null,
      lap.assist ?? null,
    );
  }

  private withLabels<T extends { logSha256?: string; input?: string; assist?: string }>(eventKey: string, lap: T): T {
    if (!lap.logSha256) return lap;
    const row = this.sql
      .exec<{ input: string | null; assist: string | null }>(
        "SELECT input, assist FROM lap_labels WHERE event_key = ? AND log_sha256 = ?",
        eventKey,
        lap.logSha256,
      )
      .toArray()[0];
    if (row?.input) lap.input = row.input;
    if (row?.assist) lap.assist = row.assist;
    return lap;
  }

  private rowToEntry(r: Record<string, SqlStorageValue>): SealableLeaderboardEntry {
    let flags: string[] = [];
    try {
      const parsed = JSON.parse(String(r.flags_json ?? "[]"));
      if (Array.isArray(parsed)) flags = parsed.filter((x): x is string => typeof x === "string");
    } catch {
      flags = [];
    }
    const out: SealableLeaderboardEntry = {
      pubkey: String(r.pubkey),
      name: String(r.name),
      ticks: Number(r.ticks),
      ms: Number(r.ms),
      submittedAt: String(r.submitted_at),
      flags,
      trust: (String(r.trust) as "verified" | "legacy" | "flagged") || "verified",
      stateHash: String(r.state_hash ?? ""),
      logSha256: String(r.log_sha256 ?? ""),
      mac: String(r.mac ?? ""),
    };
    if (typeof r.fp === "string" && r.fp.length > 0) out.fp = r.fp;
    return out;
  }

  private rowToUnclaimed(r: Record<string, SqlStorageValue>): StagedUnclaimedRecord {
    let flags: string[] = [];
    try {
      const parsed = JSON.parse(String(r.flags_json ?? "[]"));
      if (Array.isArray(parsed)) flags = parsed.filter((x): x is string => typeof x === "string");
    } catch {
      flags = [];
    }
    return {
      eventKey: String(r.event_key),
      pubkey: String(r.pubkey),
      claimId: String(r.claim_id),
      ticks: Number(r.ticks),
      ms: Number(r.ms),
      stateHash: String(r.state_hash),
      logSha256: String(r.log_sha256),
      trust: (String(r.trust) as "verified" | "legacy" | "flagged") || "verified",
      flags,
      fp: typeof r.fp === "string" && r.fp.length > 0 ? r.fp : undefined,
      submittedAt: String(r.submitted_at),
      claimMac: String(r.claim_mac),
      expiresAt: Number(r.expires_at),
    };
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    return path === "/record-lap" || path === "/claim-name" ? this.inOrder(() => this.answer(request)) : this.answer(request);
  }

  private async answer(request: Request): Promise<Response> {
    this.ensureSchema();
    const url = new URL(request.url);
    if (request.method !== "POST") return jsonResp({ error: "POST only" }, 405);

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const nowMs = typeof body.nowMs === "number" && Number.isFinite(body.nowMs) ? body.nowMs : Date.now();
    this.maybePrune(nowMs);

    switch (url.pathname) {
      case "/secret": {
        const keyName = "master_hmac_v1";
        const existing = this.sql.exec<{ v: string }>("SELECT v FROM secrets WHERE k = ?", keyName).toArray();
        if (existing.length > 0) return jsonResp({ secretB64Url: existing[0].v });
        const fresh = new Uint8Array(32);
        crypto.getRandomValues(fresh);
        const encoded = toB64Url(fresh);
        this.sql.exec("INSERT OR IGNORE INTO secrets (k, v) VALUES (?, ?)", keyName, encoded);
        const canonical = this.sql.exec<{ v: string }>("SELECT v FROM secrets WHERE k = ?", keyName).toArray();
        return jsonResp({ secretB64Url: canonical[0]?.v ?? encoded });
      }

      case "/rate-limit": {
        const bucket = String(body.bucket ?? "");
        const limit = Math.max(1, Math.min(MAX_RATE_WINDOW_ROWS, Number(body.limit ?? 10)));
        const windowMs = Math.max(1000, Number(body.windowMs ?? 60_000));
        const cutoff = nowMs - windowMs;
        this.sql.exec("DELETE FROM rate_limits WHERE bucket = ? AND ts <= ?", bucket, cutoff);
        const rows = this.sql
          .exec<{ ts: number }>(
            "SELECT ts FROM rate_limits WHERE bucket = ? ORDER BY ts ASC",
            bucket,
          )
          .toArray();
        if (rows.length >= limit) {
          const oldest = rows[0]?.ts ?? nowMs;
          const retryAfterMs = Math.max(1000, oldest + windowMs - nowMs);
          return jsonResp({ allowed: false, remaining: 0, retryAfterMs });
        }
        this.sql.exec("INSERT INTO rate_limits (bucket, ts) VALUES (?, ?)", bucket, nowMs);
        return jsonResp({ allowed: true, remaining: Math.max(0, limit - rows.length - 1), retryAfterMs: 0 });
      }

      case "/consume-session": {
        const sid = String(body.sid ?? "");
        const pubkey = String(body.pubkey ?? "");
        const ttlMs = Math.max(60_000, Number(body.ttlMs ?? 21_900_000));
        if (!sid) return jsonResp({ claimed: false });
        this.sql.exec("DELETE FROM consumed_sessions WHERE sid = ? AND expires_at <= ?", sid, nowMs);
        const existing = this.sql
          .exec<{ sid: string }>("SELECT sid FROM consumed_sessions WHERE sid = ?", sid)
          .toArray();
        if (existing.length > 0) return jsonResp({ claimed: false });
        this.sql.exec(
          "INSERT INTO consumed_sessions (sid, pubkey, expires_at) VALUES (?, ?, ?)",
          sid,
          pubkey,
          nowMs + ttlMs,
        );
        return jsonResp({ claimed: true });
      }

      case "/claim-session": {
        const sid = String(body.sid ?? "");
        const pubkey = String(body.pubkey ?? "");
        const logSha256 = String(body.logSha256 ?? "");
        const ttlMs = Math.max(60_000, Number(body.ttlMs ?? 21_900_000));
        if (!sid || !pubkey || !logSha256) return jsonResp({ state: "used" });
        const used = this.sql
          .exec<{ sid: string }>("SELECT sid FROM consumed_sessions WHERE sid = ? AND expires_at > ?", sid, nowMs)
          .toArray();
        if (used.length === 0) {
          this.sql.exec(
            "INSERT OR REPLACE INTO consumed_sessions (sid, pubkey, expires_at) VALUES (?, ?, ?)",
            sid,
            pubkey,
            nowMs + ttlMs,
          );
          this.sql.exec(
            `INSERT OR REPLACE INTO session_answers (sid, pubkey, log_sha256, answer, started_at, checks, expires_at)
             VALUES (?, ?, ?, NULL, ?, 1, ?)`,
            sid,
            pubkey,
            logSha256,
            nowMs,
            nowMs + ttlMs,
          );
          return jsonResp({ state: "check" });
        }
        const row = this.sql
          .exec<{ pubkey: string; log_sha256: string; answer: string | null; started_at: number; checks: number }>(
            "SELECT pubkey, log_sha256, answer, started_at, checks FROM session_answers WHERE sid = ?",
            sid,
          )
          .toArray()[0];
        if (!row || row.pubkey !== pubkey || row.log_sha256 !== logSha256) return jsonResp({ state: "used" });
        if (row.answer) return jsonResp({ state: "answered", answer: JSON.parse(row.answer) });
        if (nowMs - row.started_at < CHECK_ABANDONED_MS) return jsonResp({ state: "checking" });
        if (row.checks >= MAX_CHECKS) {
          return jsonResp({ state: "answered", answer: { type: "result", status: "rejected", reason: "check_failed" } });
        }
        this.sql.exec("UPDATE session_answers SET started_at = ?, checks = checks + 1 WHERE sid = ?", nowMs, sid);
        return jsonResp({ state: "check" });
      }

      case "/store-answer": {
        this.sql.exec(
          "UPDATE session_answers SET answer = ? WHERE sid = ? AND pubkey = ? AND log_sha256 = ? AND answer IS NULL",
          JSON.stringify(body.answer ?? null),
          String(body.sid ?? ""),
          String(body.pubkey ?? ""),
          String(body.logSha256 ?? ""),
        );
        return jsonResp({ ok: true });
      }

      case "/release-session": {
        this.sql.exec(
          "UPDATE session_answers SET started_at = 0 WHERE sid = ? AND pubkey = ? AND log_sha256 = ? AND answer IS NULL",
          String(body.sid ?? ""),
          String(body.pubkey ?? ""),
          String(body.logSha256 ?? ""),
        );
        return jsonResp({ ok: true });
      }

      case "/consume-nonce": {
        const nonce = String(body.nonce ?? "");
        const kind = String(body.kind ?? "claim");
        const ttlMs = Math.max(60_000, Number(body.ttlMs ?? 600_000));
        if (!nonce) return jsonResp({ claimed: false });
        this.sql.exec("DELETE FROM consumed_nonces WHERE nonce = ? AND expires_at <= ?", nonce, nowMs);
        const existing = this.sql
          .exec<{ nonce: string }>("SELECT nonce FROM consumed_nonces WHERE nonce = ?", nonce)
          .toArray();
        if (existing.length > 0) return jsonResp({ claimed: false });
        this.sql.exec(
          "INSERT INTO consumed_nonces (nonce, kind, expires_at) VALUES (?, ?, ?)",
          nonce,
          kind,
          nowMs + ttlMs,
        );
        return jsonResp({ claimed: true });
      }

      case "/check-log-hash": {
        const eventKey = String(body.eventKey ?? "");
        const logSha256 = String(body.logSha256 ?? "");
        const pubkey = String(body.pubkey ?? "");
        const rows = this.sql
          .exec<{ pubkey: string }>(
            "SELECT pubkey FROM log_hashes WHERE event_key = ? AND log_sha256 = ?",
            eventKey,
            logSha256,
          )
          .toArray();
        if (rows.length > 0 && rows[0].pubkey !== pubkey) {
          return jsonResp({ duplicateOfOther: true, ownerPubkey: rows[0].pubkey });
        }
        return jsonResp({ duplicateOfOther: false });
      }

      case "/record-lap": {
        const eventKey = String(body.eventKey ?? "");
        const entry = body.entry as SealableLeaderboardEntry & { mac: string };
        if (!eventKey || !entry || !Number.isFinite(entry.ticks) || entry.ticks <= 0 || !entry.mac) {
          return jsonResp({ error: "invalid entry" }, 400);
        }
        const prev = this.sql
          .exec<{ ticks: number }>(
            "SELECT ticks FROM leaderboard_entries WHERE event_key = ? AND pubkey = ?",
            eventKey,
            entry.pubkey,
          )
          .toArray();
        const prevTicks = prev.length > 0 ? prev[0].ticks : Infinity;
        if (entry.ticks < prevTicks) {
          const prevHash = this.latestChainHash(eventKey);
          const chainHash = await nextAuditChainHash(
            prevHash,
            eventKey,
            "record_lap",
            entry.pubkey,
            entry.ticks,
            entry.mac,
            nowMs,
          );
          this.sql.exec(
            `INSERT INTO leaderboard_entries
              (event_key, pubkey, ticks, ms, name, state_hash, log_sha256, trust, flags_json, fp, submitted_at, mac)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(event_key, pubkey) DO UPDATE SET
              ticks = excluded.ticks,
              ms = excluded.ms,
              name = excluded.name,
              state_hash = excluded.state_hash,
              log_sha256 = excluded.log_sha256,
              trust = excluded.trust,
              flags_json = excluded.flags_json,
              fp = excluded.fp,
              submitted_at = excluded.submitted_at,
              mac = excluded.mac
             WHERE excluded.ticks < leaderboard_entries.ticks`,
            eventKey,
            entry.pubkey,
            entry.ticks,
            entry.ms,
            entry.name,
            entry.stateHash ?? "",
            entry.logSha256 ?? "",
            entry.trust ?? "verified",
            JSON.stringify(entry.flags ?? []),
            entry.fp ?? null,
            entry.submittedAt,
            entry.mac,
          );
          if (entry.logSha256) {
            this.sql.exec(
              "INSERT OR IGNORE INTO log_hashes (event_key, log_sha256, pubkey, created_at) VALUES (?, ?, ?, ?)",
              eventKey,
              entry.logSha256,
              entry.pubkey,
              nowMs,
            );
          }
          this.keepLabels(eventKey, entry);
          this.noteEvent(eventKey, nowMs, body.referenceMs);
          this.sql.exec(
            `INSERT INTO audit_chain (event_key, action, pubkey, ticks, entry_mac, prev_hash, chain_hash, ts)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            eventKey,
            "record_lap",
            entry.pubkey,
            entry.ticks,
            entry.mac,
            prevHash,
            chainHash,
            nowMs,
          );
          return jsonResp({ improved: true, ...this.standing(eventKey, entry.ticks), chainHead: chainHash });
        }
        return jsonResp({ improved: false, ...this.standing(eventKey, prevTicks), chainHead: this.latestChainHash(eventKey) });
      }

      case "/stage-unclaimed": {
        const rec = body.record as StagedUnclaimedRecord;
        if (!rec || !rec.eventKey || !rec.pubkey || !rec.claimId || rec.ticks <= 0) {
          return jsonResp({ error: "invalid unclaimed record" }, 400);
        }
        // Check published PB & existing staged unclaimed lap so we only keep the fastest verified lap!
        const pubBest = this.sql
          .exec<{ ticks: number }>(
            "SELECT ticks FROM leaderboard_entries WHERE event_key = ? AND pubkey = ?",
            rec.eventKey,
            rec.pubkey,
          )
          .toArray();
        const publishedTicks = pubBest.length > 0 ? pubBest[0].ticks : Infinity;

        const existingRows = this.sql
          .exec<Record<string, SqlStorageValue>>(
            "SELECT * FROM unclaimed_laps WHERE event_key = ? AND pubkey = ? AND expires_at > ?",
            rec.eventKey,
            rec.pubkey,
            nowMs,
          )
          .toArray();
        const existing = existingRows.length > 0 ? this.rowToUnclaimed(existingRows[0]) : null;
        const bestKnown = Math.min(publishedTicks, existing ? existing.ticks : Infinity);

        let active = rec;
        let staged = false;
        if (rec.ticks < bestKnown) {
          this.sql.exec(
            `INSERT INTO unclaimed_laps
              (event_key, pubkey, claim_id, ticks, ms, state_hash, log_sha256, trust, flags_json, fp, submitted_at, claim_mac, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(event_key, pubkey) DO UPDATE SET
              claim_id = excluded.claim_id,
              ticks = excluded.ticks,
              ms = excluded.ms,
              state_hash = excluded.state_hash,
              log_sha256 = excluded.log_sha256,
              trust = excluded.trust,
              flags_json = excluded.flags_json,
              fp = excluded.fp,
              submitted_at = excluded.submitted_at,
              claim_mac = excluded.claim_mac,
              expires_at = excluded.expires_at`,
            rec.eventKey,
            rec.pubkey,
            rec.claimId,
            rec.ticks,
            rec.ms,
            rec.stateHash,
            rec.logSha256,
            rec.trust,
            JSON.stringify(rec.flags ?? []),
            rec.fp ?? null,
            rec.submittedAt,
            rec.claimMac,
            rec.expiresAt,
          );
          if (rec.logSha256) {
            this.sql.exec(
              "INSERT OR IGNORE INTO log_hashes (event_key, log_sha256, pubkey, created_at) VALUES (?, ?, ?, ?)",
              rec.eventKey,
              rec.logSha256,
              rec.pubkey,
              nowMs,
            );
          }
          this.keepLabels(rec.eventKey, rec);
          staged = true;
        } else if (existing) {
          active = existing;
        }

        const projectedRank = this.computeRank(rec.eventKey, active.ticks);
        const qualifies = active.ticks < publishedTicks;
        return jsonResp({ staged, projectedRank, qualifies, active });
      }

      case "/get-unclaimed": {
        const eventKey = String(body.eventKey ?? "");
        const pubkey = String(body.pubkey ?? "");
        const rows = this.sql
          .exec<Record<string, SqlStorageValue>>(
            "SELECT * FROM unclaimed_laps WHERE event_key = ? AND pubkey = ? AND expires_at > ?",
            eventKey,
            pubkey,
            nowMs,
          )
          .toArray();
        return jsonResp({ record: rows.length > 0 ? this.withLabels(eventKey, this.rowToUnclaimed(rows[0])) : null });
      }

      case "/claim-name": {
        const eventKey = String(body.eventKey ?? "");
        const pubkey = String(body.pubkey ?? "");
        const claimId = String(body.claimId ?? "");
        const sealedEntry = body.sealedEntry as SealableLeaderboardEntry & { mac: string };
        if (!eventKey || !pubkey || !claimId || !sealedEntry?.mac) {
          return jsonResp({ ok: false, reason: "invalid_request" }, 400);
        }
        const rows = this.sql
          .exec<Record<string, SqlStorageValue>>(
            "SELECT * FROM unclaimed_laps WHERE event_key = ? AND pubkey = ? AND expires_at > ?",
            eventKey,
            pubkey,
            nowMs,
          )
          .toArray();
        if (rows.length === 0) {
          return jsonResp({ ok: false, reason: "no_unclaimed_lap" });
        }
        const stored = this.rowToUnclaimed(rows[0]);
        if (stored.claimId !== claimId) {
          return jsonResp({ ok: false, reason: "claim_id_mismatch" });
        }
        // Strict server invariant: promoted ticks/hashes MUST equal stored verified lap!
        if (
          sealedEntry.ticks !== stored.ticks ||
          sealedEntry.pubkey !== stored.pubkey ||
          sealedEntry.stateHash !== stored.stateHash ||
          sealedEntry.logSha256 !== stored.logSha256
        ) {
          return jsonResp({ ok: false, reason: "claim_invariant_violation" });
        }

        // Single-use delete of unclaimed staging row before promotion
        this.sql.exec("DELETE FROM unclaimed_laps WHERE event_key = ? AND pubkey = ?", eventKey, pubkey);

        const prev = this.sql
          .exec<{ ticks: number }>(
            "SELECT ticks FROM leaderboard_entries WHERE event_key = ? AND pubkey = ?",
            eventKey,
            pubkey,
          )
          .toArray();
        const prevTicks = prev.length > 0 ? prev[0].ticks : Infinity;
        let improved = false;
        let chainHead = this.latestChainHash(eventKey);

        if (sealedEntry.ticks < prevTicks) {
          improved = true;
          const prevHash = chainHead;
          chainHead = await nextAuditChainHash(
            prevHash,
            eventKey,
            "claim_name",
            sealedEntry.pubkey,
            sealedEntry.ticks,
            sealedEntry.mac,
            nowMs,
          );
          this.sql.exec(
            `INSERT INTO leaderboard_entries
              (event_key, pubkey, ticks, ms, name, state_hash, log_sha256, trust, flags_json, fp, submitted_at, mac)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(event_key, pubkey) DO UPDATE SET
              ticks = excluded.ticks,
              ms = excluded.ms,
              name = excluded.name,
              state_hash = excluded.state_hash,
              log_sha256 = excluded.log_sha256,
              trust = excluded.trust,
              flags_json = excluded.flags_json,
              fp = excluded.fp,
              submitted_at = excluded.submitted_at,
              mac = excluded.mac
             WHERE excluded.ticks < leaderboard_entries.ticks`,
            eventKey,
            sealedEntry.pubkey,
            sealedEntry.ticks,
            sealedEntry.ms,
            sealedEntry.name,
            sealedEntry.stateHash ?? "",
            sealedEntry.logSha256 ?? "",
            sealedEntry.trust ?? "verified",
            JSON.stringify(sealedEntry.flags ?? []),
            sealedEntry.fp ?? null,
            sealedEntry.submittedAt,
            sealedEntry.mac,
          );
          this.noteEvent(eventKey, nowMs, body.referenceMs);
          this.sql.exec(
            `INSERT INTO audit_chain (event_key, action, pubkey, ticks, entry_mac, prev_hash, chain_hash, ts)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            eventKey,
            "claim_name",
            sealedEntry.pubkey,
            sealedEntry.ticks,
            sealedEntry.mac,
            prevHash,
            chainHead,
            nowMs,
          );
        }
        return jsonResp({ ok: true, improved, ...this.standing(eventKey, Math.min(prevTicks, sealedEntry.ticks)), chainHead });
      }

      case "/top": {
        const eventKey = String(body.eventKey ?? "");
        const limit = Math.max(1, Math.min(500, Number(body.limit ?? 100)));
        const offset = Math.max(0, Math.min(1_000_000, Math.floor(Number(body.offset ?? 0)) || 0));
        // Equal times keep the order of the index, so that no page repeats or leaves out a driver
        const rows = this.sql
          .exec<Record<string, SqlStorageValue>>(
            "SELECT * FROM leaderboard_entries WHERE event_key = ? ORDER BY ticks ASC, rowid ASC LIMIT ? OFFSET ?",
            eventKey,
            limit,
            offset,
          )
          .toArray();
        const count = this.sql
          .exec<{ total: number }>("SELECT COUNT(*) AS total FROM leaderboard_entries WHERE event_key = ?", eventKey)
          .toArray();
        return jsonResp({
          entries: rows.map((r) => this.withLabels(eventKey, this.rowToEntry(r))),
          total: Number(count[0]?.total ?? 0),
          chainHead: this.latestChainHash(eventKey),
        });
      }

      case "/place": {
        const eventKey = String(body.eventKey ?? ""), player = String(body.player ?? "");
        if (!/^[0-9a-f]{16}$/.test(player)) return jsonResp({ error: "invalid player" }, 400);
        const own = this.sql
          .exec<{ ticks: number; ms: number; id: number }>(
            "SELECT ticks, ms, rowid AS id FROM leaderboard_entries WHERE event_key = ? AND pubkey >= ? AND pubkey < ? LIMIT 1",
            eventKey,
            player,
            `${player}g`,
          )
          .toArray()[0];
        const { total, ...at } = this.standing(eventKey, own ? Number(own.ticks) : 0);
        if (!own) return jsonResp({ total, place: null });
        const level = this.sql
          .exec<{ n: number }>(
            "SELECT COUNT(*) AS n FROM leaderboard_entries WHERE event_key = ? AND ticks = ? AND rowid < ?",
            eventKey,
            Number(own.ticks),
            Number(own.id),
          )
          .toArray()[0];
        return jsonResp({ total, place: { ...at, total, ms: Number(own.ms), position: at.rank + Number(level?.n ?? 0) } });
      }

      case "/cup-events": {
        const from = Math.floor(Number(body.from)), to = Math.floor(Number(body.to));
        if (!(to >= from) || to - from > 11) return jsonResp({ error: "invalid periods" }, 400);
        const events = this.sql
          .exec<{ event_key: string; period: number }>(
            "SELECT event_key, period FROM events WHERE period BETWEEN ? AND ? ORDER BY period DESC LIMIT 48",
            from,
            to,
          )
          .toArray()
          .map((e) => ({
            eventKey: e.event_key,
            period: Number(e.period),
            top: this.sql
              .exec<Record<string, SqlStorageValue>>(
                `SELECT * FROM leaderboard_entries WHERE event_key = ? AND trust = 'verified' AND ticks <= COALESCE(
                   (SELECT ticks FROM leaderboard_entries WHERE event_key = ? AND trust = 'verified' ORDER BY ticks ASC LIMIT 1 OFFSET ?),
                   9007199254740991)
                 ORDER BY ticks ASC, rowid ASC LIMIT ?`,
                e.event_key,
                e.event_key,
                CUP_PLACES - 1,
                CUP_ROWS,
              )
              .toArray()
              .map((r) => this.withLabels(e.event_key, this.rowToEntry(r))),
          }));
        return jsonResp({ events });
      }

      case "/driver-results": {
        const players = Array.isArray(body.players) ? body.players.slice(0, 96).map(String) : [];
        if (!players.every((p) => /^[0-9a-f]{16}$/.test(p))) return jsonResp({ error: "invalid player" }, 400);
        const current = body.current as Reference | null;
        if (current?.eventKey) this.noteReference(String(current.eventKey), current.ms);
        const events = this.sql
          .exec<{ event_key: string; period: number; reference_ms: number | null }>(
            "SELECT event_key, period, reference_ms FROM events ORDER BY period DESC LIMIT ?",
            RATED_EVENTS,
          )
          .toArray();
        const results: Record<string, DriverResult[]> = {};
        for (const player of players) {
          results[player] = events.flatMap((e) =>
            this.sql
              .exec<{ ms: number }>(
                "SELECT ms FROM leaderboard_entries WHERE event_key = ? AND pubkey >= ? AND pubkey < ? AND trust = 'verified' LIMIT 1",
                e.event_key,
                player,
                `${player}g`,
              )
              .toArray()
              .map((r) => ({ eventKey: e.event_key, period: Number(e.period), ms: Number(r.ms), reference: e.reference_ms })),
          );
        }
        return jsonResp({ results });
      }

      case "/audit": {
        const eventKey = String(body.eventKey ?? "");
        const limit = Math.max(1, Math.min(500, Number(body.limit ?? 200)));
        const rows = this.sql
          .exec<{
            action: string;
            pubkey: string;
            ticks: number;
            entry_mac: string;
            prev_hash: string;
            chain_hash: string;
            ts: number;
          }>(
            "SELECT action, pubkey, ticks, entry_mac, prev_hash, chain_hash, ts FROM audit_chain WHERE event_key = ? ORDER BY seq ASC LIMIT ?",
            eventKey,
            limit,
          )
          .toArray();
        let expectedPrev = GENESIS_CHAIN_HASH;
        let verified = true;
        for (const r of rows) {
          if (r.prev_hash !== expectedPrev) {
            verified = false;
            break;
          }
          const recomputed = await nextAuditChainHash(
            r.prev_hash,
            eventKey,
            r.action,
            r.pubkey,
            r.ticks,
            r.entry_mac,
            r.ts,
          );
          if (recomputed !== r.chain_hash) {
            verified = false;
            break;
          }
          expectedPrev = r.chain_hash;
        }
        return jsonResp({ count: rows.length, head: expectedPrev, verified });
      }

      case "/ai-budget-reserve": {
        const day = String(body.day ?? "").slice(0, 16);
        const cost = Math.max(0, Math.min(1000, Math.round(Number(body.costNeurons ?? 0))));
        const softCap = Math.max(0, Math.min(100_000, Math.round(Number(body.softCap ?? 8000))));
        const cur = this.sql
          .exec<{ neurons: number; calls: number }>("SELECT neurons, calls FROM ai_budget WHERE day = ?", day)
          .toArray();
        const used = cur.length > 0 ? Number(cur[0].neurons) : 0;
        const calls = cur.length > 0 ? Number(cur[0].calls) : 0;
        if (used + cost > softCap) {
          return jsonResp({ allowed: false, usedNeurons: used, calls });
        }
        const nextUsed = used + cost;
        const nextCalls = calls + 1;
        this.sql.exec(
          "INSERT OR REPLACE INTO ai_budget(day, neurons, calls) VALUES (?, ?, ?)",
          day,
          nextUsed,
          nextCalls,
        );
        return jsonResp({ allowed: true, usedNeurons: nextUsed, calls: nextCalls });
      }

      case "/ai-budget-status": {
        const day = String(body.day ?? "").slice(0, 16);
        const cur = this.sql
          .exec<{ neurons: number; calls: number }>("SELECT neurons, calls FROM ai_budget WHERE day = ?", day)
          .toArray();
        return jsonResp({
          usedNeurons: cur.length > 0 ? Number(cur[0].neurons) : 0,
          calls: cur.length > 0 ? Number(cur[0].calls) : 0,
        });
      }

      default:
        return jsonResp({ error: "not found" }, 404);
    }
  }
}

/** Create a typed RPC client bound to the global RefereeLedger Durable Object singleton. */
export function createLedgerClient(ns?: DurableObjectNamespace): VerdictLedger | null {
  if (!ns) return null;
  const stub = ns.get(ns.idFromName("sttr-global-ledger-v1"));
  const call = async <T>(path: string, payload: Record<string, unknown>): Promise<T> => {
    const resp = await stub.fetch(`https://ledger.internal${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      throw new Error(`RefereeLedger ${path} failed: HTTP ${resp.status}`);
    }
    return resp.json() as Promise<T>;
  };

  return {
    async getOrCreateSecret() {
      const r = await call<{ secretB64Url: string }>("/secret", {});
      return r.secretB64Url;
    },
    rateLimit(bucket, limit, windowMs, nowMs = Date.now()) {
      return call("/rate-limit", { bucket, limit, windowMs, nowMs });
    },
    async consumeSession(sid, pubkey, ttlMs, nowMs = Date.now()) {
      const r = await call<{ claimed: boolean }>("/consume-session", { sid, pubkey, ttlMs, nowMs });
      return r.claimed;
    },
    claimSession(sid, pubkey, logSha256, ttlMs, nowMs = Date.now()) {
      return call("/claim-session", { sid, pubkey, logSha256, ttlMs, nowMs });
    },
    async storeAnswer(sid, pubkey, logSha256, answer) {
      await call("/store-answer", { sid, pubkey, logSha256, answer });
    },
    async releaseSession(sid, pubkey, logSha256) {
      await call("/release-session", { sid, pubkey, logSha256 });
    },
    async consumeNonce(nonce, kind, ttlMs, nowMs = Date.now()) {
      const r = await call<{ claimed: boolean }>("/consume-nonce", { nonce, kind, ttlMs, nowMs });
      return r.claimed;
    },
    checkLogHash(eventKey, logSha256, pubkey) {
      return call("/check-log-hash", { eventKey, logSha256, pubkey });
    },
    recordLap(eventKey, entry, nowMs = Date.now(), referenceMs = null) {
      return call("/record-lap", { eventKey, entry, nowMs, referenceMs });
    },
    stageUnclaimed(record, nowMs = Date.now()) {
      return call("/stage-unclaimed", { record, nowMs });
    },
    async getUnclaimed(eventKey, pubkey, nowMs = Date.now()) {
      const r = await call<{ record: StagedUnclaimedRecord | null }>("/get-unclaimed", { eventKey, pubkey, nowMs });
      return r.record;
    },
    consumeUnclaimedAndPromote(args) {
      return call("/claim-name", args);
    },
    topEntries(eventKey, limit = 100, offset = 0) {
      return call("/top", { eventKey, limit, offset });
    },
    placeOf(eventKey, player) {
      return call("/place", { eventKey, player });
    },
    cupEvents(from, to) {
      return call("/cup-events", { from, to });
    },
    driverResults(players, current = null) {
      return call("/driver-results", { players, current });
    },
    auditChain(eventKey, limit = 200) {
      return call("/audit", { eventKey, limit });
    },
    reserveAiBudget(day, costNeurons, softCap) {
      return call("/ai-budget-reserve", { day, costNeurons, softCap });
    },
    getAiBudget(day) {
      return call("/ai-budget-status", { day });
    },
  };
}
