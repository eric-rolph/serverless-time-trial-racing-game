# Architecture — Serverless Time-Trial Racing

Edge-authoritative asynchronous sim racing: players race alone against the clock;
a Cloudflare Worker at the edge is the referee that decides whether a lap is real.

```
┌────────────────────────────── PLAYER MACHINE ─────────────────────────────┐
│  USB wheel/pedals ──1 kHz poll──► input thread ──latest sample──┐         │
│                                                                 ▼         │
│  ┌───────────────────── Rust client (native) ────────────────────────┐    │
│  │  accumulator loop:                                                │    │
│  │    while acc ≥ 2.5 ms:  quantize input → sim.wasm step (wasmtime) │    │
│  │                         append tick to LAPLOG                     │    │
│  │    α = acc/DT → render interpolated state (wgpu, uncapped fps,    │    │
│  │                 aspect-native projection → 32:9 just works)       │    │
│  │  on lap complete: Ed25519-sign LAPLOG → WebSocket submit          │    │
│  └───────────────────────────────────────────────────────────────────┘    │
└───────────────────────────────────┬────────────────────────────────────────┘
                                    │ wss (signed LAPLOG, ≤576 KiB)
                                    ▼
┌────────────────────────── CLOUDFLARE EDGE ────────────────────────────────┐
│  Worker (TypeScript)                                                      │
│   1. verify Ed25519 signature (WebCrypto)          → reject: bad_signature│
│   2. telemetry heuristics (jitter/smoothness/grid) → reject: heuristics   │
│   3. instantiate sim.wasm (same binary as client)                         │
│   4. sim_replay(log) at max compute speed                                 │
│      compare final state hash + lap ticks          → reject: mismatch     │
│   5. write KV: lb:{track}:{ticks}:{player}         → accepted + rank      │
│                                                                           │
│  KV LEADERBOARD ◄── GET /api/leaderboard   GET /api/track/current         │
└───────────────────────────────────▲────────────────────────────────────────┘
                                    │ deploy every 3 days
┌────────────────────────── GITHUB ACTIONS ─────────────────────────────────┐
│  daily check 00:00 UTC, new circuit every 72 h                            │
│    → emcc build sim.wasm → generate_track.py --circuit designer (v0-v5)   │
│    → check_apron.py + track_gate.mjs + venue rules                        │
│    → circuit_quality.py picks the best of those that pass                 │
│    → wrangler deploy → commit the circuit                                 │
└────────────────────────────────────────────────────────────────────────────┘
```

## Subsystems

| dir | language | role |
|-----|----------|------|
| `physics/` | C17 (Box3D submodule) | deterministic 400 Hz kernel: rigid body, raycast suspension, Pacejka MF tires, track collision, state hash |
| `client/` | Rust | wasmtime host, decoupled game loop, wgpu renderer, HID polling, signing, submission |
| `worker/` | TypeScript and JS | edge referee (`RefereeLedger` SQLite DO, KV leaderboard, Workers AI engineer TTS), 2–8 driver multiplayer rooms (`RaceRoom` SQLite DO with WebSocket Hibernation), and the browser game |
| `tools/` | JavaScript | local practice server, `multi-hub.mjs` room hub, `reference/` physics comparison harness, benchmarks and browser checks |
| `trackgen/` | Python | circuit designer + terrain → TRK1 binary |
| `.github/workflows/` | YAML | CI + 3-day Game Master pipeline |

## How the page loads

`worker/public/js/load-meter.js` owns the loading bar. The wait is a list of named steps with measured
times (`STEPS`); a returning browser's own times (`sttr-load-times` in local storage) replace them. Real
counts, bytes and finished shaders, correct the estimate inside the long steps, so the rest of the bar
always stands for the rest of the wait.

The start screen builds only the shaders it shows (`buildFirst()`), so it comes sooner. `buildRest()` builds the others behind it, and
`warmUp()` draws everything once before the first drive; whoever clicks earlier sees the bar once more. A material that shows itself only
while the first picture is drawn needs `userData.atOnce`. `buildShaders()` in `app.js` collects the shaders through
`Lighting.queuePrograms()` and `PostProcessPipeline.queuePrograms()`, for every light and one
rival car, and hands them to the driver in batches. A program linked later is a pause while driving, so
`renderer.info.programs.length` must not grow after `warmUp()`, except for further
rival cars and files that arrive late. three.js writes the size of a reflection map into the shaders, which would double those of the car;
`lighting.js` lets the shader ask the map instead, so every such map has to go through `oneHeight()`. `rehearseDashboard()` shows the
dashboard in all its states behind the loading picture, beside the building of the shaders. Every way into a drive or a replay has to await `readyToStart()` or `warmUp()`. A new material belongs in the scene, or in one
of these functions, before that step.

Files come through `js/loader.js`: 15 seconds without a new byte end a try, and three more follow after 1, 3 and 8 seconds.
What the game needs (page, circuit, kernel) then asks the player with **Try again** and goes on from there, without
a reload. What it can do without (a picture, a model, a house lap) gets fewer tries, is replaced by something plain and
never stops the start. `build.mjs` writes the real packed sizes into the page, so the bar counts bytes that exist.

Whatever is big and only seen later (people close by, the detailed camps) begins with `await startFirst()` of `js/loader.js`,
so that the start has the line to itself. `app.js` lets it go once `buildRest()` is done.

## When something fails while driving

`js/frame-guard.js` runs every frame. One error is only written to the console; after three failed frames in a row the wheel
is released and a panel offers to restart, to go back to the menu or to load the page again. Nothing is sent anywhere.

When the graphics card drops the picture, the game pauses and builds it again. `letLostObjectsGo()` then keeps requests to
delete objects of the lost picture away from WebGL. Without it an error is left behind each time and hides the real ones.

## What stands on the race display

At rest there are five things: clock, order, menu key, map, and one panel with speed, pedals and tyres. `js/race-display.js`
decides about everything else. `OneMessage` lets one message stand at a time, by urgency; whoever is cut off is not shown again
with the rest of his time, only signs (off the track, wrong way, pit lane) come back. The answer is written to `data-note` on
the body and `session.css` hides the others. `GapPill` names one car, when a place has changed hands or somebody is within
1.5 s. A new message needs a name in `MESSAGES` and a rank in `syncMessages()` of `app.js`, and its line in the style sheet.
While the car slides or has just been hit (`body.upset`) there are no lessons and no gaps; while somebody is badly hurt
(`body.hurt`) there is one line about him and nothing else. `rescue.medical.word()` says what somebody can know by then, and
what is said at the wreck takes the place of that sentence for as long as it takes to read. The result page waits for the scene.

## The detail of the picture

`js/graphics-levels.js` decides for **Automatic**: it compares the time of the graphics card and of the processor with
the frame target. If fewer pixels would not help, it lowers the detail instead of the resolution. What it learned is kept per
graphics card, window size and frame target, so that the next start begins there.

## Memory on the graphics card

`js/texture-pack.js` sits between three.js and WebGL and packs every picture of 256 x 256 or more that has smaller copies
to BC7, a quarter of the size, with a shader while it is loaded. Nothing else in the code has to know. This follows from it:

- A canvas that is painted again while somebody drives goes through `repainted()`, or each painting is packed again. On the
  practice page `__sttr.packedPictures.again` counts those that were missed and must stay 0.
- A texture array needs its layers whole and one by one, and `renderer.initTexture()` once the array has its images,
  or it gets no smaller copies and sparkles in the distance.
- `gl.getParameter()` mostly waits until the card has finished all its work. `answerAtOnce()` answers what three.js and the packing ask.
- The low step has pictures at half their size (`LOW_PICTURES` in `js/loader.js`), reflections of 128 instead of 256, and the
  plain camps. A telephone starts with it (`firstLevel()`). It does not know BC7, so there the largest copy of everything
  from 512 x 512 on is left out instead. No shader may count the points of such a picture (`texelFetch`, `textureSize`).

A race of eight cars takes about 540 MB on the high step, 300 MB on the low one and 330 MB on a telephone; 150 MB of it are corners of meshes.

## Online rooms and rollback

Multi-driver rooms (2–8 humans) run on a second Cloudflare SQLite Durable Object (`RaceRoom`, alongside `RefereeLedger`) using WebSocket Hibernation so idle lobbies consume zero CPU. Both `RaceRoom` and the local Node hub (`tools/multi-hub.mjs`) share `worker/public/js/online-room-protocol.js`. Inputs arrive as 12-byte little-endian binary frames at 40 Hz (25 ms groups, 10 ticks at 400 Hz). An adaptive seal window (45–110 ms, capped at 150 ms) waits for differing latencies without stalling faster drivers. Missing inputs hold the last verified command (masking shift pulses and retirement) and ghost the car after 250 ms until 100 ms of fresh inputs return. Unexpected drops get a 15-second reconnect grace window backed by a 30-second seal ring buffer.

Each browser runs two copies of the same 400 Hz WebAssembly physics: a confirmed world fed only verified inputs and a predicted display world for immediate steering, engine audio and force feedback. When a late verified input diverges from the prediction, selective rollback rewinds only affected state bit-exactly, replays forward and damps any visual offset.

Production ranked submissions require `REQUIRE_SESSION_PROOF = "true"` in `worker/wrangler.toml`, and `VALIDATE_MODE` switches between `"edge"` replay and `"queue"` deferral. An optional practice-only physics build (`worker/public/setup-test/balance.wasm`, built with `bash physics/build_wasm.sh --practice-balance`) supports offline anti-roll bar and differential testing without changing the ranked kernel.

## Why this is cheat-resistant (and where it isn't)

Accepted lap ⇒ there exists an input sequence that, fed through the real physics,
produces that time — **speed hacks, teleports, and clipped checkpoints are
impossible** regardless of client modification, because the client is untrusted;
only the log is.

Remaining attack surface: tool-assisted input crafting (a bot that plays through
the real physics). Mitigated (not solved) by the telemetry heuristic gate —
see ADR-006 for the honest threat model.

## Determinism invariants (checked in CI)

1. Same LAPLOG replayed twice through `sim.wasm` ⇒ identical state hash.
2. `sim.wasm` built with `-ffp-contract=off`, no fast-math, no SIMD, no threads.
3. `DT = 0.0025f` literal; tick counts are integers; no wall-clock anywhere in kernel.
4. Kernel has no source of entropy: no `rand`, no `time`, no uninitialized reads
   (validated by ASan/UBSan native test builds).
