# APEX Time Trial — Leaderboard Security Audit & Hardening Architecture

This document records the comprehensive security audit of the `sttr-referee` Cloudflare Worker, client submission protocol, deferred driver name claim flow, and procedural track rotation pipeline.

## 1. Threat Model & Assets Protected

| Asset | Threat |
|---|---|
| Global standings (`leaderboard_entries` + KV mirror) | Fake lap injection, score/time modification, out-of-band KV tampering, race-condition PB clobbering |
| Driver identity & deferred name claims | Hijacking another player's unclaimed hot lap, injecting fabricated lap times via name-update endpoints, renaming/impersonating published entries, replay attacks |
| Physics & anti-cheat integrity | Offline TAS/gradient solvers bypassing live sessions, speedhacks/slow-motion frame advance, synthetic DOM `dispatchEvent` bots, stealing & re-signing `/api/replay` ghosts |
| Cloudflare Workers edge availability | Cross-Site WebSocket Hijacking (CSWSH), 30 s WASM CPU exhaustion floods, session-token pre-harvesting, `/api/diag` KV write flooding |

## 2. Audit Findings & Mitigations Implemented

### Finding 1 — Unsigned Submit Header & Deferred Name Claim Security (`HIGH`)
- **Risk**: Previously `header.name` was unsigned (not covered by the Ed25519 signature over `LAPLOG`), and unnamed runs immediately posted `"anon"` with no secure way to retroactively claim a qualifying hot lap under a driver name.
- **Fix**:
  - Added Ed25519 **v2 Submission Envelope** (`sttr-submit-v2`, `submitSig`) cryptographically binding `(trackHash, logSha256, name, claimMode, sessionId, behaviorSha256)`. Any in-flight modification of `name` or `claimMode` is hard-rejected (`bad_signature`).
  - Implemented **Cryptographic Deferred Driver Name Claim** (`claimMode: "deferred"` + `POST /api/claim-name`):
    - Unnamed laps pass the **entire** authoritative pipeline (Ed25519 signature, session burn, behavioral & 4-channel forensics, full WASM headless physics replay).
    - Server stages the verified lap + replay log in `unclaimed_laps` (7-day TTL) sealed with domain-separated HMAC-SHA256 (`claimMac`) — never polluting standings with `"anon"`.
    - `POST /api/claim-name` requires a fresh timestamp (`±5 min`), single-use `nonce`, valid `claimMac`, and an **Ed25519 signature** (`sttr-claim-name-v1`) from the **exact keypair that signed the original LAPLOG**.
    - **Zero client-supplied lap metrics are accepted**: `ticks`, `ms`, `stateHash`, `logSha256`, `fp`, `trust`, `flags`, and the replay ghost come 100% exclusively from the server's own staged WASM-verified record.
    - Claim consumption + promotion is strictly single-use and atomic; already-published standings entries are immutable against claim overwrites.

### Finding 2 — Unsigned KV Standings Entries (`CRITICAL`)
- **Risk**: KV `lb:*` entries and metadata carried no cryptographic MAC; any corrupted or unauthorized KV write could inject arbitrary times (`0:00.002`) onto the public leaderboard.
- **Fix**:
  - Every standings entry is sealed with a domain-separated server **HMAC-SHA256 attestation** (`sttr-lb-entry-v1` -> `entry.mac`) binding `eventKey`, `pubkey`, `name`, `ticks`, `ms`, `stateHash`, `logSha256`, `trust`, `flags`, `fp`, and `submittedAt`.
  - Every `/api/leaderboard` read verifies entry MACs in constant time (`crypto.subtle.verify`) and quarantines/strips any tampered row.
  - Exposes a deterministic SHA-256 **Leaderboard Root Digest** (`digest` + `X-Leaderboard-Root` header) and transparency endpoint `GET /api/integrity`.

### Finding 3 — Cross-POP KV Eventual-Consistency & TOCTOU Races (`CRITICAL`)
- **Risk**: KV lacks compare-and-swap (CAS), permitting multi-POP concurrent session-nonce replay, PB lost updates, cold-start HMAC secret split-brain, and bypassable isolate-local rate limits.
- **Fix**:
  - Introduced the **Cloudflare SQLite Durable Object (`RefereeLedger`, `env.REFEREE_LEDGER`)** (`worker/src/ledger.ts`), providing single-writer ACID SQLite transactions across:
    1. Singleton 256-bit HMAC master key (`secrets` table via `INSERT OR IGNORE`).
    2. Atomic single-use session & claim-nonce consumption (`consumed_sessions`, `consumed_nonces`).
    3. Atomic global sliding-window rate limits (`rate_limits`) across `/api/session` (30/min), `/api/submit` (12/min IP, 6/min pubkey), `/api/claim-name` (10/10min), and `/api/diag` (10/min).
    4. Atomic PB compare-and-replace + **append-only SHA-256 Audit Chain** (`audit_chain` table) linking every standings mutation (`prev_hash -> chain_hash`).
    5. Atomic unclaimed hot-lap staging & single-use promotion (`unclaimed_laps`).

### Finding 4 — Offline Solver Legacy Bypass & Soft-Flagged Physical Impossibilities (`HIGH`)
- **Risk**: Omitting `sessionToken` + `behaviorJson` added only 1 advisory flag (`no_session_proof`), and `session_clock_impossible` (finishing an 85 s lap in 2 s of wall-clock time) or `synthetic_dom_events` (`untrustedEventCount > 0`) only added 1 flag — passing the `>= 2` flag gate.
- **Fix**:
  - Production sets `REQUIRE_SESSION_PROOF = "true"` in `worker/wrangler.toml`, hard-rejecting submissions lacking a live `/api/session` token or signed `RuntimeBehaviorV1`.
  - `session_clock_impossible`, `synthetic_dom_events`, and `telemetry_log_mismatch` are now **hard rejections** (`telemetry_tampered`).
  - `/api/session?pk=<pubkey16>` cryptographically binds session tokens to both the driver's Ed25519 pubkey prefix (`pk`, hard-rejected on mismatch) and a privacy-preserving HMAC of the client IP subnet (`iph`).
  - Added exact **SHA-256 LAPLOG deduplication** (`log_hashes`) across drivers to block bit-exact replay theft even on low-variance layouts.

### Finding 5 — CSWSH, Security Headers & Driver-Name Injection (`MEDIUM`)
- **Risk**: Missing `Origin` verification on WebSocket `/api/submit`, missing HTTP security headers, and incomplete Unicode stripping (zero-width characters, Zalgo combining diacritics).
- **Fix**:
  - Enforced WebSocket `Origin` validation on `/api/submit` (allowing same-origin, localhost, `*.workers.dev`, and native non-browser clients).
  - Added `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Strict-Transport-Security` on all API responses.
  - Hardened `sanitizeDriverName()` (NFKC normalization, control/BiDi/zero-width/HTML stripping, single combining-mark Zalgo cap, 24 code-point cap) identically across Worker, browser client, and `validate_pending.mjs`.

## 3. Automated 3-Day Procedural Track Rotation
- Upgraded `.github/workflows/weekly-track.yml` (`Procedural Track Rotation (Every 3 Days)`) to an exact **72-hour UTC epoch cadence** (`seed = 910000 + floor(epoch_sec / 259200)`), running an idempotent daily check at `00:00 UTC`.
- Each rotation generates a fresh clothoid TRK1 v2 track (`trackgen/generate_track.py --circuit seeded`), validates C1 apron clearances (`check_apron.py`), builds `sim.wasm`, verifies full raceability via `tools/autopilot_lap.mjs` (25–240 s), rotates GIS mountain biomes (`alpine` / `eifel` / `moab`) deterministically by track hash, and deploys globally to Cloudflare Workers. (Since December 2026 the rotation designs circuits with `--circuit designer` and drives the guide lap with `tools/track_gate.mjs`.)
