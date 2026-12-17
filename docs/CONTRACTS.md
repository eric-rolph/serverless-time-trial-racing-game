# CONTRACTS — binding interfaces between subsystems

Every subsystem (physics kernel, Rust client, edge validator, track generator) is
built against this document. Changes here require an ADR in `DECISIONS.md` and a
version bump of the affected format.

## 1. The deterministic kernel: `sim.wasm`

One wasm32 binary, compiled by Emscripten from `physics/`, is the **only** physics
authority. The Rust client executes it via `wasmtime`; the Cloudflare Worker
executes it via V8. WebAssembly mandates bit-exact IEEE-754 semantics (no FMA
contraction, no fast-math, deterministic rounding), so:

> identical `sim.wasm` + identical quantized input log ⇒ bit-identical final state.

Native (clang) builds of the kernel exist **only** for unit testing and debugging.
Only wasm-vs-wasm identity is load-bearing.

Build constraints (enforced in `build_wasm.sh` and CI):

- `-O2`. **Never** `-ffast-math`, `-funsafe-math-optimizations`, or `-ffp-contract=fast`
  (`-ffp-contract=off` explicitly).
- `-sSTANDALONE_WASM=1 --no-entry`, no Emscripten JS glue required at runtime.
- Single-threaded. `BOX3D_DISABLE_SIMD=ON` for native test builds; wasm build has no
  x86 SIMD and must not enable wasm SIMD128.
- No `time()`, no `rand()`, no I/O inside the kernel.

### 1.1 Exports

```
memory                                    exported linear memory
sim_abi_version() -> u32                  // = 1
sim_alloc(len: u32) -> u32                // allocate buffer for host→wasm data
sim_load_track(ptr: u32, len: u32) -> i32 // parse TRK1 blob; 0 = ok, <0 = error
sim_reset() -> void                       // car to spawn pose, tick = 0
sim_step(steer: i32, throttle: u32, brake: u32, flags: u32) -> u32
                                          // one 400 Hz tick; quantized args (§2)
                                          // returns status bits (§1.3)
sim_replay(log_ptr: u32, tick_count: u32) -> u32
                                          // ticks[] is 8-byte records (§3), runs at
                                          // max speed; returns final status bits
sim_state_ptr() -> u32                    // pointer to SimStateV1 (§1.2)
sim_state_size() -> u32
sim_state_hash_lo() -> u32                // FNV-1a-64 over dynamic state, low half
sim_state_hash_hi() -> u32                // high half (avoids u64 at JS boundary)
sim_lap_time_ticks() -> u32               // valid when LAP_COMPLETE set
sim_ffb_torque() -> f32                   // ABI 1.1: steering rack torque (Nm)
                                          // for FFB — output-only, never affects
                                          // simulation state or hashes
sim_tire_temp(wheel: u32) -> f32          // ABI 1.2: tire surface temp (°C),
                                          // wheel 0-3 (same slots as SimStateV1); output-only
sim_damage(component: u32) -> f32         // ABI 1.3: deterministic crash damage,
                                          // component 0 = overall [0,1],
                                          // 1 = steer loss [0,1], 2 = |front toe| rad,
                                          // 3 = |rear toe| rad. Additive export;
                                          // derived purely from the input log, so
                                          // replays stay honest. Output-only read —
                                          // out-of-range/no-world → 0.
sim_rpm() -> f32                          // ABI 1.4: engine speed (rpm) for HUD/
                                          // auto-shifter/audio. Output-only; the
                                          // engine state itself is deterministic
                                          // dynamics (never hashed directly — it
                                          // feeds forces). No world → 0.
sim_gear() -> i32                         // ABI 1.4: engaged gear, 0 = reverse,
                                          // 1..6. Reports the outgoing gear during
                                          // a shift. Output-only. No world → 1.
sim_set_wetness(wetness: f32)            // ABI 1.5: 0 dry to 1 wet, practice
sim_tire_load(wheel: u32) -> f32         // normal load, N
sim_tire_fx(wheel: u32) -> f32           // mean forward force, N
sim_tire_fy(wheel: u32) -> f32           // mean leftward force, N
sim_tire_utilization(wheel: u32) -> f32  // fraction of local peak, 0..1
sim_tire_grip(wheel: u32) -> f32         // thermal multiplier alone, 0.88..1
sim_tire_core(wheel: u32) -> f32         // carcass temperature, °C
```

Set the practice condition after loading a track and before the first tick.
Reset and replay preserve the setting. Loading any track restores dry
conditions. LAPLOG v1 does not encode wetness, so practice must store that
context separately. The weekly referee uses the default dry condition.
The additional telemetry functions return zero before loading a world or
for an invalid wheel. The packed state layout is unchanged.

### 1.2 `SimStateV1` (packed, little-endian, fixed offsets)

| offset | type      | field |
|-------:|-----------|-------|
| 0      | u32       | tick |
| 4      | f32[3]    | chassis position (m) |
| 16     | f32[4]    | chassis orientation quat (x,y,z,w) |
| 32     | f32[3]    | linear velocity |
| 44     | f32[3]    | angular velocity |
| 56     | f32[4][8] | per wheel: pos[3], spin_angle, steer_angle, susp_compression, slip_ratio, slip_angle |
| 184    | f32       | speed (m/s) |
| 188    | f32       | lap progress [0,1] |
| 192    | u32       | checkpoint mask |
| 196    | u32       | lap_time_ticks (valid on completion) |

**Driver-relative wheel labels.** The two front hubs precede the two rear hubs. The ABI order is FR, FL, RR, RL. Local +X points left when looking along +Z with +Y up. The browser projects the front axle onto that axis to label the HUD and CSV. Keep raw state, temperature and replay slots in their original order. Toe, camber and split-grip rack torque now follow this same convention. The correction changes replay hashes, so record keys include the physics build.

Total size: 200 bytes. The client copies this out every tick and keeps
previous+current for α-interpolation.

### 1.3 Status bits

```
0x00000001 RUNNING          sim active, no fault
0x00000002 LAP_COMPLETE     all checkpoints hit, start line re-crossed
0x00000004 OFF_TRACK        car left drivable surface this tick (informational)
0x00000008 LAP_INVALID      checkpoint order violated / corner cut
0x80000000 ERROR            internal fault (bad track, not initialized)
```

### 1.4 State hash

FNV-1a 64-bit over the raw bytes of: tick, chassis pos/quat/vel/angvel, all wheel
state, checkpoint mask. Recomputed on demand. This is the determinism fingerprint:
the client submits it, the validator recomputes it after replay; mismatch ⇒ reject.

## 2. Tick rate & input quantization

- `TICK_RATE = 400` Hz. `DT = 0.0025f` — a single float literal defined once in
  `physics/include/sim/sim.h`. Never computed as `1.0/400.0` at runtime.
- `steer`: i16, −32767..32767 ⇒ −1.0..1.0 (full right..full left at max lock)
- `throttle`: u16, 0..65535 ⇒ 0.0..1.0
- `brake`: u16, 0..65535 ⇒ 0.0..1.0
- `flags`: u16 bitfield — bit 0 = handbrake; bit 1 = shift up; bit 2 = shift
  down (docs/DRIVETRAIN.md §1: the kernel EDGE-DETECTS bits 1–2 — a rising
  edge vs the previous tick is one shift request, holding the bit does nothing
  further, so replays are bit-honest by construction); bits 3–15 reserved
  (must be 0)

The client polls hardware at ~1 kHz; each 400 Hz tick consumes the **latest**
sample, quantizes it, feeds the sim, and appends the quantized record to the log.
The quantized values are the canonical truth — both executions consume exactly
these integers, so no analog nuance is lost between client run and validator replay.

## 3. Input log format: `LAPLOG` v1 (little-endian)

```
offset      size  field
0           4     magic "STLG" (0x53544C47 as bytes S,T,L,G)
4           2     version = 1
6           2     tick_rate = 400
8           8     track_hash — FNV-1a-64 of the exact track.bin bytes
16          4     tick_count N  (1 ≤ N ≤ 72000, i.e. ≤ 3 minutes)
20          8·N   tick records: { i16 steer, u16 throttle, u16 brake, u16 flags }
20+8N       8     final_state_hash (sim_state_hash after last tick)
28+8N       4     claimed_lap_ticks (u32)
```

Max size ≈ 576 KiB — fits one WebSocket binary message (< 1 MiB Workers limit).

## 4. Signing (Ed25519)

- Client generates a keypair on first launch, stored in the OS config dir
  (never transmitted). **Identity = public key.**
- Signed message: ASCII domain tag `"sttr-lap-v1"` ‖ the exact LAPLOG bytes as
  transmitted. Signature: Ed25519 (64 bytes).
- Client: `ed25519-dalek`. Worker: WebCrypto `{ name: "Ed25519" }`.
- Scope honesty: the signature proves log integrity and authorship by a keypair —
  it does **not** prove the inputs came from physical hardware. That is the
  heuristic gate's job (§6).

## 5. WebSocket protocol — `wss://…/api/submit` & `GET /api/session`

Before starting a competitive run, clients request a stateless HMAC-signed session
challenge from `GET /api/session` → `{ token, sid, issuedAtMs, track, sim }`.

Client sends one JSON text frame, then one binary frame:

```json
{ "type": "submit", "pubkey": "<base64 32B>", "sig": "<base64 64B>",
  "name": "<display name ≤ 24 chars>", "logBytes": 123456,
  "sessionToken": "<optional HMAC session token>",
  "behaviorJson": "<optional canonical JSON string of RuntimeBehaviorV1>",
  "behaviorSig": "<optional base64 64B Ed25519 over sttr-behavior-v1 || behaviorJson>" }
```

Server responses (JSON text frames):

```json
{ "type": "ack", "stage": "received" | "verified" | "heuristics" | "replayed" }
{ "type": "result", "status": "accepted", "lapTimeMs": 83452, "rank": 4,
  "trust": "verified" | "legacy" | "flagged", "flags": ["…"] }
   // "flags" is omitted when empty
{ "type": "result", "status": "pending", "lapTimeMs": 83452 }
   // VALIDATE_MODE=queue (free tier): signature+heuristics passed; replay
   // validation happens in the Actions sweeper within ~30 min
{ "type": "result", "status": "rejected",
  "reason": "bad_signature" | "heuristics_failed" | "telemetry_tampered" | "replay_mismatch" |
            "track_mismatch" | "log_malformed" | "too_large",
  "detail": "…" }
```

- Session tokens are **single-use**: once a validated submission consumes `sid`,
  re-submitting with the same `sessionToken` hard-rejects with
  `reason: "telemetry_tampered"`, `detail: "session_token_reused"`.
- Logs exceeding `MAX_LOG_BYTES` (1 MiB) — whether declared in `header.logBytes`
  or observed on the binary frame — reject with `reason: "too_large"`.

## 6. Heuristic & behavioral gate (anti-TAS telemetry analysis — ADR-006 / ADR-009)

Runs across all four LAPLOG channels (`steer`, `throttle`, `brake`, `flags`), optional
signed `RuntimeBehaviorV1` telemetry + server session challenge, and top leaderboard
behavioral fingerprints before the expensive replay:

- **Input-stream forensics**: `flat_runs` (sustained ≥ 16-tick plateaus),
  `spline_smooth`, `value_grid`, `no_sensor_noise` (excluding legitimate
  verified keyboard/deadzone/rail holds and 60 Hz ADC noise), `inhuman_slew`,
  `pedal_staircase`, `sync_macro`, `pwm_micro_pulse` (< 22.5 ms binary PWM
  macro bursts), `hf_bot_oscillation` (> 16 Hz sustained steering hunting),
  `synthetic_dither` (multi-channel injected white noise), and `shift_bot_spam`.
- **Runtime behavioral & real-time proofs**: `no_session_proof` (missing live
  session token), `session_clock_impossible` (wall time elapsed < lap time),
  `timescale_manipulation` (slow-motion / speedhack sector ratios, client wall
  clock exceeding server elapsed time, or 60 Hz 1-tick/frame advance),
  `synthetic_dom_events` (`isTrusted === false`), `subhuman_key_dwell` (< 22 ms
  keystroke dwell biometrics), `synthetic_frame_clock` (zero-jitter headless
  tick loop), and `telemetry_log_mismatch`.
- **Cross-replay deduplication**: `replay_clone` (128-byte normalized steer+pedal
  fingerprint trimmed of leading idle ticks via sustained launch-activity
  detection — earliest active tick with ≥ 20 active ticks in its 40-tick
  lookahead window — and compared independently per channel across bin lags
  {-3..+3} against other pubkeys on the active leaderboard; severe clones
  hard-reject immediately).

Verdict `{ score, flags[] }`; reject on ≥ 2 independent flags (or immediately on
cryptographic telemetry tampering or severe replay cloning). Flags, verification
tier (`trust`), and compact behavioral fingerprints (`fp`) are stored with the
leaderboard entry for audit.

## 7. Leaderboard (Cloudflare KV, binding `LEADERBOARD`)

- The event key is `{track_hash_hex}-{sim_hash_hex}` on the current referee. The `x-event-hash` header identifies the active key for queued replay validation. Older track-only records stay separate.
- Entry: `lb:{event}:{lap_ticks zero-padded to 8}:{pubkey_hex[:16]}`
  → JSON `{ pubkey, name, ticks, ms, submittedAt, flags, fp, trust }`, mirrored
  identically in KV entry `metadata` so `GET /api/leaderboard` reads top 100
  from a single `kv.list()` without N+1 `kv.get()` calls.
  KV list is lexicographic ⇒ prefix scan returns ascending lap times for free.
- Personal best: `best:{event}:{pubkey_hex}` → ticks. New entry written
  only on improvement; the superseded `lb:` key is deleted.
- Replay input is stored at `log:{event}:{pubkey_hex[:16]}` (30-day TTL).
- Single-use session markers are stored at `sid:{session_id}` (TTL 6h + 5m;
  written only on validated submission, 0 KV writes on `GET /api/session`).
- `GET /api/leaderboard?track=<hex>` → top 100 JSON with track and simulation
  hashes (`cache-control: public, max-age=15, stale-while-revalidate=30`).
- `GET /api/track/current` → active track.bin (binary) + `x-track-hash` header.

## 8. Track data: `TRK1` (little-endian)

```
offset  size  field
0       4     magic "STRK"
4       2     version = 1
6       2     checkpoint_count C
8       8     seed (u64, generator provenance)
16      4     centerline sample count S
20      4     terrain vertex count V
24      4     terrain triangle count T
28      40·S  centerline: pos f32[3], up f32[3], tangent f32[3], width f32
28+40S  4·C   checkpoint sample indices (u32, ascending; index into centerline)
…       12·V  terrain vertices f32[3]
…       12·T  triangle indices u32[3]
…       12    spawn pose: position index u32, yaw f32, reserved f32
```

- `track_hash = FNV-1a-64(track.bin bytes)` — used in LAPLOG, KV keys, and URLs.
- The kernel builds static collision geometry from the triangle soup; the exact
  Box3D shape mapping (mesh vs. hull decomposition) is `physics/`-internal.
- Binary floats are consumed as IEEE bit patterns — no text parsing in C.

### TRK1 v2 — static props (additive)

Everything in v1 is unchanged through the trailing
(`spawn_index u32, spawn_yaw f32, reserved f32`). A v2 blob sets the version
field (u16 at offset 4) to **2** and APPENDS after the v1 tail:

```
prop_count u32   (0..4096)
then prop_count records of 36 bytes each, packed little-endian:
  offset 0   type u16     (0 = tire_stack, 1 = armco_segment, 2 = wall_generic;
                           renderer picks style, collision identical)
  offset 2   _pad u16     (zero)
  offset 4   pos f32[3]   (world-space center of the collision box)
  offset 16  yaw f32      (rotation about +Y, radians)
  offset 20  half f32[3]  (box half-extents, meters)
  offset 32  reserved u32 (zero — pads the record to its 36-byte stride)
```

Kernel: version 1 parses exactly as today (bit-identical behavior, forever —
archived v1 replays depend on it). Any version other than 1 or 2 →
`SIM_ERR_BAD_VERSION`. Version 2 parses the v1 payload then the props
(prop_count is included in the total size check BEFORE any allocation;
prop_count > 4096 → `SIM_ERR_BAD_COUNTS`, truncated records →
`SIM_ERR_TRUNCATED`, non-positive/NaN half extents or non-finite pose →
`SIM_ERR_BAD_GEOMETRY`); each prop becomes ONE static Box3D box body (box hull
from the half extents, positioned at pos and rotated by yaw about +Y),
collision category = the same terrain/world category the track mesh uses, so
chassis contact → hit events → damage all work. Props never move.

**Ground rule (shared formula)**:
`ground_y = (min over centerline samples of pos.y) − 1.35`.
trackgen bakes a large ground quad into the COLLISION MESH at ground_y (so the
mesh itself is the catch-all floor) AND the kernel road query falls back to a
flat grass plane at ground_y off-corridor **on v2 tracks**
(docs/ROAD-SURFACE.md §6). The client visual ground disc
(worker/public/js/ambience.js) already uses this exact formula — all three
must agree. On v1 tracks the kernel keeps the legacy off-corridor behavior
(mesh raycast only) so existing lap hashes never change.

## 9. Versioning

`sim_abi_version() = 1`, LAPLOG v1, TRK1 v1 move in lockstep; a breaking change to
any of them bumps all three and invalidates in-flight submissions. Weekly track
rotation partitions the leaderboard naturally via `track_hash`.
