# Development guide

How to build, test, change and deploy the project. To play, see the [README](../README.md).

| I want to | Go to |
| --- | --- |
| Learn what each part does | [What is in it](#what-is-in-it) |
| Design and drive a circuit | [Make a circuit](#make-a-circuit) |
| Build the physics to WebAssembly | [Build the physics](#build-the-physics) |
| Race in the native client | [Run the native client](#run-the-native-client) |
| Run the tests and benchmarks | [Reproduce the checks](#reproduce-the-checks) |
| Deploy the Worker | [Deploy](#deploy) |
| Edit the car in Blender | [Edit the AR-01](#edit-the-ar-01) |

Run every command from the repository root unless it says otherwise.

## What is in it

### Physics, in `physics/`

A C17 kernel built on Erin Catto's [Box3D](https://github.com/erincatto/box3d). It is compiled once to WebAssembly with strict IEEE-754 determinism (`-ffp-contract=off`). The browser client and the native Rust `wasmtime` client run it at a fixed 400 Hz timestep, with 1600 Hz wheel and tire substeps. The Cloudflare Worker replays the same bytes in V8 at full speed.

- **Tires:** an N=16 brush contact patch with a continuous Stribeck transition into sliding, emergent pneumatic trail, a combined-slip friction circle, a slip relaxation length and a 2-node thermal model with track conduction.
- **Suspension:** 1600 Hz quarter-car unsprung mass, kinematic camber and toe, and anti-roll bars.
- **Drivetrain:** a 6-speed sequential gearbox with a viscous limited-slip differential and downshift rev-match shock.
- **Body and road:** downforce that grows with speed squared, an analytic C1 road surface and deterministic soft-body crash damage.

### Browser game, in `worker/public/`

- **Renderer:** Three.js and WebGL 2 with local assets. The AR-01 has an articulated driver, working dash, live mirrors and tire deformation. The circuits have graded guardrails, marshal panels that respond to weather, rolling terrain, floodlights and wet asphalt reflections. Depth-based lens blur is reserved for the grid, trackside and photo views.
- **Controls:** `worker/public/js/input.js` processes steering, traction control and braking at 400 Hz before quantization. So does `client/src/input.rs` in the native client. The browser timestamps key events so both ends of a short tap can land within a single rendered frame.
- **Sound:** `audio.js` and `combustion.js` use a four-cylinder pressure model with separate exhaust and induction paths. AudioWorklet runs at the device sample rate. Browsers without worklet support use synchronized loops synthesized locally by the same model.
- **HUD:** shows your gap, sector progress, optimal time and heading.

### Native client, in `client/`

A Rust client that hosts the physics in `wasmtime` and renders with `wgpu`. It has Cook-Torrance GGX shading, a full-screen atmospheric sky, ACES filmic tone mapping, a field of view that reacts to speed and native ultrawide support (`21:9` and `32:9`). It polls input at 1 kHz and signs laps with Ed25519. DirectInput8 constant-force feedback fades out at a standstill and limits softly near full output.

### Circuits, in `trackgen/`

- **Circuit designer:** `--circuit designer --seed <N> --variant <0-5>` draws a circuit of a given character (street, stadium, power, technical, flowing or mountain), the land around it, spectator banks, camp terraces, barriers and a fictional name from one seed. `tools/track_gate.mjs` then drives it with the real kernel among the real world objects and rejects anything that cannot be raced. See [terrain and track design](TERRAIN.md).
- **Older clothoid composer:** `--circuit seeded --seed <N>` with exact 360° heading closure, POCS loop closure, clockwise and counterclockwise mirroring, C1 elevation anchors and corkscrew drops, fold-capped C1 cosine terrain aprons, tire and Armco collision props, and zero-tolerance mesh and prop checks (`check_apron.py`).

### Referee, in `worker/src/`

| Request | What it does |
| --- | --- |
| `/api/leaderboard` | Current standings |
| `/api/track/current` | Current circuit |
| `/api/sim/current` | Physics binary the referee uses |
| `/api/replay?track&player` | A stored lap |
| `/api/session` | Session token that a competitive lap needs |
| `/api/submit` (WebSocket) | Checks a lap |

Edge replay validation takes seconds of CPU per submission and targets Cloudflare Workers Paid (30 s CPU budget). For the free tier, `VALIDATE_MODE=queue` parks laps for a scheduled sweeper.

Binding binary layouts (`TRK1` v1/v2, `LAPLOG`, `SimStateV1`, WASM ABI) live in [CONTRACTS](CONTRACTS.md).

### Anti-cheat checks

The referee checks the Ed25519 signature, then the input channels, then replays the lap through its own `sim.wasm` and compares an FNV-1a-64 state hash.

The input heuristics look at steering slew, jerk and sensor noise, pedal staircases and synchronized macros. Among their flags are `flat_runs`, `spline_smooth`, `value_grid`, `no_sensor_noise`, `inhuman_slew`, `pedal_staircase` and `sync_macro`. The reasoning is in [DECISIONS](DECISIONS.md), ADR-006 and ADR-009.

## Make a circuit

You need Python and Node.js.

```sh
cd trackgen && pip install -r requirements.txt
python generate_track.py --circuit designer --seed 916937 --out-dir ../assets/tracks/dev
python check_apron.py ../assets/tracks/dev/track.json
python pack_track.py ../assets/tracks/dev/track.json
cd .. && node tools/practice.mjs --track assets/tracks/dev/track.bin   # drive it
```

`python trackgen/generate_practice.py` rebuilds the two fixed practice circuits, Falcon Park and Copper Ridge. `python trackgen/test_practice.py` verifies their geometry and clearance. With `worker/assets/sim.wasm` present, the test also drives both laps and checks their replay hashes.

### What local practice loads

`node tools/practice.mjs` listens only on your computer. It uses the included `assets/practice/ar01.wasm` and Summit Crest from week 902651. If both `worker/assets/track.bin` and `worker/assets/sim.wasm` are staged, it uses those instead. To keep racing a saved personal best, use the same browser profile, port, circuit and physics build.

## Build the physics

You need `emsdk` on your PATH. Box3D is a Git submodule, so fetch it first.

```sh
git submodule update --init --recursive
bash physics/build_wasm.sh && node physics/tests/wasm_smoke.mjs
```

## Run the native client

To drive your own circuit and build:

```sh
cd client
cargo run --release -- race --track ../assets/tracks/dev/track.bin \
  --sim-wasm ../physics/out/sim.wasm
```

To drive the live circuit and submit completed laps:

```sh
cd client
cargo run --release -- race --server https://sttr-referee.ericrolph.workers.dev \
  --submit-to wss://sttr-referee.ericrolph.workers.dev/api/submit --name "Your name"
```

`--server` downloads the circuit and the **canonical** physics binary that the referee uses. A `sim.wasm` you built with a different compiler version will not match on replay.

To fetch that binary by itself, run `curl -O https://sttr-referee.ericrolph.workers.dev/api/sim/current`.

You can also send a recorded lap with `cargo run --release -- submit lap.laplog --to wss://<your-worker>/api/submit`. This command sends no session token, so a referee with `REQUIRE_SESSION_PROOF = "true"` rejects the lap. That is the setting in `worker/wrangler.toml`.

| Action | Key |
| --- | --- |
| Throttle, brake, steer, handbrake, fine control | The same as in the browser |
| Shift down, up | `Q` `E`, or `LB` `RB` on a gamepad |
| Camera: chase, cockpit, bumper | `C` |
| Lighting | `L` |
| Restart | `R` |
| Quit | `Esc` |

Use `--input keyboard` to ignore a connected wheel, and `--shift-down-button` and `--shift-up-button` to change the gamepad bindings. `--no-ffb` turns off force feedback. Its settings are described in [FFB](FFB.md#native-output).

## Reproduce the checks

### Without a browser

From `worker/`, run `npm ci`, `npm run check` and `npm test`. The practice tests run the bundled WebAssembly on all three layouts, dry and wet, including a restored timed attempt at all 35 turns.

| To check | Run |
| --- | --- |
| Paired dry and wet braking, steering, torque and guide measurements | `node tools/dynamics-benchmark.mjs --guide` |
| Acceleration and six fixed braking pressures on the week-902651 grid straight | `node tools/vehicle_benchmark.mjs`, then again with `--wet` |

The vehicle benchmark uses the staged kernel when available and falls back to the bundled practice build. It checks tire clearance, rejects damage and verifies fresh-instance replay equality.

### With a browser

Start local practice on port 8788, install Chrome, and run `npm ci --prefix tools` once.

| To check | Run |
| --- | --- |
| Lighting: 120 combinations of track, conditions, camera, viewport and rendering pipeline | `npm test --prefix tools` |
| Grid, circuit, setup, replay visibility and photo controls | `npm run test:cameras --prefix tools` |
| Corner selection, replay, retries, measured times, display settings and separate records across three viewport sizes | `npm run test:turns --prefix tools` |
| Force feedback controls and CSV, with a mock device | `npm run test:feedback --prefix tools` |
| Both versions of the engine sound, rendered offline | `npm run test:sound --prefix tools` |

The lighting test checks frame colors, target restoration, WebGL errors, lamp and halo counts and depth buffer sizes. The camera check uses paired renders with and without the car to detect obstructions. Increase its sampling with `node tools/camera-regression.mjs 8788 180`.

Results are in the [dynamics report](DYNAMICS.md), the [engine measurements](ENGINE.md) and an [earlier track test](TRACK-TEST.md).

## Deploy

```sh
cd worker && npm ci
npm run check && npm test
npx wrangler deploy   # needs CLOUDFLARE_API_TOKEN; assets/ staged by CI
```

> [!IMPORTANT]
> `worker/assets/` is not in git. Before deploying by hand, copy the circuit of the current period there (`assets/tracks/rot-<seed>/track.bin`), or the site switches to whatever was staged last.

The rotation workflow does this for you. Run it with `redeploy` to put new code live with the circuit that is already committed.

Every three days at 00:00 UTC, the same workflow compiles the canonical kernel and designs a fresh circuit from the date, with terrain aprons and collision props. It checks the terrain and prop clearance, drives a full lap among the real world objects as a gate, and redeploys the Worker.

## Edit the AR-01

The original number 27 single-seater combines the procedural chassis in `worker/public/js/car.js` with a Blender rear assembly. Edit [AR-01.blend](../tools/blender/AR-01.blend) and save it, then run the exporter from the repository root. It bakes six material groups into the checked-in browser module. The game needs no Blender installation at runtime.

```sh
uv run --python 3.13 --with bpy==5.3.1 tools/blender/ar01.py --export-only
```

> [!CAUTION]
> The exporter uses the saved Blender file. The optional `--rebuild` flag replaces it with the procedural source. Back up custom edits before using that flag.
