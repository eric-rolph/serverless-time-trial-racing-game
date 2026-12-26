# Architectural Decision Records

Append-only. Each ADR: context → decision → consequences.

## ADR-001 — Same wasm binary is the physics authority everywhere

**Context.** The spec demands cross-platform floating-point determinism at 400 Hz.
Native C builds cannot guarantee this across x86/ARM/compilers (FMA contraction,
x87 vs SSE, libm differences) even without `-ffast-math`.

**Decision.** Compile the physics kernel to wasm32 once. The Rust client embeds it
via `wasmtime`; the Worker instantiates the same bytes in V8. WebAssembly semantics
mandate bit-exact IEEE-754 arithmetic, so determinism is a property of the
*artifact*, not of every host platform's compiler.

**Consequences.** Client pays wasm-call overhead per tick (~48k calls per 2-minute
lap — negligible). Native builds are test-only. The wasm binary is a release
artifact whose hash must be tracked (client and validator must run the same build).

## ADR-002 — Box3D pinned as submodule @ `540ea38`, scalar, single-threaded

**Context.** Erin Catto's Box3D (C17) is pre-1.0 and moving. Determinism requires
a frozen snapshot and no data-race-dependent solver ordering.

**Decision.** Git submodule pinned to `540ea387b0c02bf714fbfdcc8fb88c039c35fe6f`.
`BOX3D_DISABLE_SIMD=ON` for native test builds; wasm build is scalar (no SIMD128).
Worker/task-system parallelism disabled (single-threaded solve). Single precision.

**Consequences.** Slower than SIMD/threaded — irrelevant at one car per world.
Upgrades are deliberate events that bump the ABI version and reset leaderboards
(weekly rotation makes this cheap).

## ADR-003 — 400 Hz fixed step, integer-quantized inputs as canonical truth

**Context.** Replay validation requires the validator to see *exactly* what the
sim consumed. Raw analog floats sampled at 1 kHz don't align to the 400 Hz grid.

**Decision.** `DT = 0.0025f`, defined once. Inputs quantized to i16/u16 at the
tick boundary; the quantized integers are simultaneously fed to the sim and
appended to the log. LAPLOG records are the ground truth — not the analog signal.

**Consequences.** No client/validator drift by construction. Quantization
resolution (1/32767 steering) is far below hardware ADC noise, so no fidelity loss.

## ADR-004 — Ed25519 signatures; keypair = identity

**Context.** Need tamper-evidence on submitted logs and a lightweight identity
without accounts.

**Decision.** Client-generated Ed25519 keypair, stored locally. Sign
`"sttr-lap-v1" ‖ LAPLOG`. Worker verifies via WebCrypto `Ed25519` (supported on
Workers). Leaderboard identity is the public key.

**Consequences.** No password/account infrastructure. Lost key = lost identity
(acceptable for a time-trial toy). Signature does not prove human origin — that's
the heuristic gate's job (ADR-006).

## ADR-005 — Cloudflare KV for leaderboard; R2 deferred

**Context.** Spec mandates KV. KV list() is lexicographic.

**Decision.** Zero-padded lap-tick counts in keys make prefix scans return
time-sorted results without an index. R2 credentials exist but replay archival to
R2 is out of MVP scope (noted for future ghost-car feature).

**Consequences.** Eventual consistency (~60 s) on leaderboard reads — fine for
async time trials. 100-entry top list per read via one list() call.

## ADR-006 — Heuristic gate is advisory-strict, replay is authoritative

**Context.** TAS detection from telemetry alone has irreducible false-positive
risk; replay validation already bounds cheating to "inputs a robot could produce".

**Decision.** Heuristics reject only on ≥ 2 independent flags; all flags are
persisted with the entry. The replay + state-hash check is the hard gate.

**Consequences.** A sophisticated TAS with injected fake jitter can pass — this is
an arms race by nature. The design goal is raising cost, not perfection.

## ADR-007 — Raycast-suspension vehicle, Pacejka MF on top of Box3D rigid body

**Context.** Spec: Pacejka Magic Formula tires + independent suspension. Full
constraint-based wheels are overkill and harder to keep deterministic.

**Decision.** Chassis = one Box3D rigid body. Each wheel: fixed-point raycast
suspension (spring + damper along chassis-local axis), slip ratio/angle computed
from contact-patch velocity, Pacejka MF-lite (B,C,D,E per axis) forces applied via
`b3Body_ApplyForce` at the patch. Independent geometry per corner (track width,
wheelbase, camber-free v1).

**Consequences.** Industry-standard arcade-sim architecture (same family as
Unity's WheelCollider / BeamNG's simplified modes). No wheel rigid bodies ⇒ fewer
solver islands ⇒ faster, more deterministic. Kerb/jump fidelity limited by
raycast (acceptable for v1).

## ADR-008 — Emscripten STANDALONE_WASM reactor build

**Context.** The module must load in a Worker (no Emscripten JS glue allowed in
bundle budget) *and* in wasmtime (WASI-flavored host).

**Decision.** `emcc -sSTANDALONE_WASM=1 --no-entry` with a fixed export list; no
imports beyond optional WASI stubs that are never called on the hot path.

**Consequences.** One artifact, two hosts. Must avoid libc calls that pull in
WASI imports the Worker can't satisfy (no printf/fopen in kernel code paths).

## ADR-009 — Runtime Behavioral Analytics, Stateless Session Proofs & Deep Anti-TAS Forensics

**Context.** ADR-006 notes that Stage 2 input-only heuristics can be evaded by
injecting synthetic white-noise jitter onto an offline-crafted trajectory, by
binary PWM macro tapping on keyboard channels exempted from analog checks, by
slow-motion / frame-advance splicing, or by cloning and slightly perturbing a
public leaderboard replay from `/api/replay`. Meanwhile, honest keyboard and
deadzone-gamepad drivers produce legitimately flat zero-steer straightaways that
must never be false-flagged as `no_sensor_noise`.

**Decision.** Add a three-tier defense-in-depth behavioral layer without altering
`LAPLOG v1` or `sim.wasm` determinism:
1. **Stateless HMAC real-time session challenge (`GET /api/session`).** Before a
   competitive lap begins, the Worker issues a signed `{ sid, track, sim, issuedAtMs, mac }`
   token (zero KV writes). On submission, the Worker checks that real server wall-clock
   time elapsed since issuance is consistent with the claimed lap duration, blocking
   instant offline solver uploads.
2. **Cryptographically bound runtime behavioral telemetry (`RuntimeBehaviorV1`).**
   Both browser and native clients passively record hardware/OS event trust
   (`KeyboardEvent.isTrusted`, gamepad/HID timestamps), render/poll frame-dt jitter,
   keystroke dwell-time biometrics, per-sector wall-vs-sim timing ratios, and raw
   input mode (`analog` / `gamepad` / `keyboard` / `mixed`), bound to `fnv1a64(LAPLOG)`
   and signed with the driver's Ed25519 key under domain tag `"sttr-behavior-v1"`.
   Submissions omitting session proof remain backward-compatible but receive an
   advisory `no_session_proof` flag; tampered envelopes are hard-rejected.
3. **Deep server-side unforgeable forensics & replay-clone fingerprinting.**
   Stage 2 expands across all 4 tick channels (`steer`, `throttle`, `brake`, `flags`)
   with `pwm_micro_pulse` (< 22.5 ms sub-human binary tapping), `hf_bot_oscillation`
   (> 12 Hz sustained closed-loop PID/MPC hunting), `synthetic_dither` (multi-channel
   anti-correlated high-frequency white-noise injection), `shift_bot_spam`, and
   `replay_clone` (128-byte normalized steering+pedal behavioral fingerprint stored
   with KV leaderboard entries to catch perturbed ghost copies from other keys).
   Honest keyboard and deadzone-gamepad players are explicitly distinguished from
   analog hardware so center deadzone holds never trigger false `no_sensor_noise` flags.

**Consequences.** Raising TAS cost from "add `Math.random()` to an offline spline"
to "defeat server wall-clock bounds, real-time OS/frame jitter, neuromuscular bandwidth,
keystroke biomechanics, cross-channel noise physics, and leaderboard fingerprint
deduplication simultaneously" — at ~1.5 KB JSON overhead per submission, 0 extra KV
writes on `/api/session`, and zero impact on 400 Hz physics determinism.

## ADR-010 — Driving help shapes the inputs, never the physics

**Context.** Traction control, anti-lock brakes and stability help make the car
drivable with keys, a gamepad or a thumb. Inside the kernel they would be one more
thing the referee has to know about each lap.

**Decision.** The help runs in `input.js` before the inputs are rounded and
recorded. The kernel and the lap file know nothing about it. The three steps
(Easy, Normal, Pro) are stored for each kind of controller, and the step in use is
sent along with the lap as information.

**Consequences.** All steps share one leaderboard, and the referee replays exactly
what the car was given. The help can change without a new kernel.

## ADR-011 — A leaderboard belongs to one circuit, one kernel and one world layout

**Context.** A lap only replays with the kernel it was driven on, and among the
same solid objects. The hash of the track file and that of the kernel do not
change when a barrier moves.

**Decision.** The event key is made of the track hash, the kernel hash and
`WORLD_LAYOUT_VERSION`. Page, Worker and `tools/validate_pending.mjs` read the
version from the same file. Whoever changes the solid objects raises it once.

**Consequences.** An update of the car or the world starts new standings. A page
that was opened before the update gets the answer to reload, and no accusation.

## ADR-012 — Medals come from the circuit, not from the fastest player

**Context.** Targets taken from the first place moved whenever somebody was
faster, and an empty leaderboard had none.

**Decision.** When a circuit is published, a script drives one reference lap on
the frozen kernel and three laps at 1.06, 1.15 and 1.30 times its time. They are
gold, silver and bronze, and also ghosts for whoever has no lap yet.

**Consequences.** The first visitor of a circuit has something to race. A new
kernel needs new house laps. A circuit without them falls back to the leader's
time.

## ADR-013 — Finished circuits are kept without names

**Context.** People ask to drive an earlier circuit again. Its leaderboard holds
driver names that were given for three days of racing.

**Decision.** The archive keeps the circuit, the final times, the medals, the house
laps and the recordings of the three fastest laps. It keeps no driver names and no
keys. Laps on a finished circuit are timed on the
player's device and never ranked.

**Consequences.** The referee still loads one circuit only. Nobody can look up
who drove when.

## ADR-014 — Three steps of picture detail, and Automatic

**Context.** Lowering the resolution helps when the graphics card is the limit.
On a slow processor it changes nothing, because the number of draw calls stays
the same.

**Decision.** Low, Medium and High change what is drawn: view distance, crowd,
grass, shadows and reflections. Automatic compares the frame time at two
resolutions, finds out which part of the computer is the limit, and changes the
resolution or the step. The answer is stored for this graphics card and window
size.

**Consequences.** Nothing with a collider, no kerb, no braking board and no other
car is ever left out on a lower step. Every step uses the shaders that were
prepared while loading.

## ADR-015 — Record the car setup once per start

**Context.** Brake split, final drive and wing trim change the result of a
replay even when every driver input matches.

**Decision.** LAPLOG v2 puts three bounded signed settings and one zero byte
between the ticks and the hash. The signed message includes those bytes.
The kernel accepts the settings only on a loaded grid at tick zero.
Readers keep support for stock v1 logs. See [the wire format](CONTRACTS.md).

**Consequences.** Ghosts and the referee can reproduce a driver's setup
without trusting a client-supplied time. Tick offsets and stock logs survive.
New kernel bytes create a separate event. Regenerate the reference laps
and medals with the matching kernel and track before serving the new build.
