# Development guide

How to build, test, change and deploy the project. To play, see the [README](../README.md).

| I want to | Go to |
| --- | --- |
| Learn what each part does | [What is in it](#what-is-in-it) |
| Design and drive a circuit | [Make a circuit](#make-a-circuit) |
| Move a barrier or a wall | [Change the solid world](#change-the-solid-world) |
| Make medal laps or keep an old circuit | [House laps and finished circuits](#house-laps-and-finished-circuits) |
| Build the physics to WebAssembly | [Build the physics](#build-the-physics) |
| Race in the native client | [Run the native client](#run-the-native-client) |
| Run the tests and benchmarks | [Reproduce the checks](#reproduce-the-checks) |
| Deploy the Worker | [Deploy](#deploy) |
| Edit the car in Blender | [Edit the AR-01](#edit-the-ar-01) |

Run every command from the repository root unless it says otherwise.

## What is in it

### Physics, in `physics/`

A C17 kernel built on Erin Catto's [Box3D](https://github.com/erincatto/box3d). It is compiled once to WebAssembly with strict IEEE-754 determinism (`-ffp-contract=off`). The browser client and the native Rust `wasmtime` client run it at a fixed 400 Hz timestep, with 1600 Hz wheel and tire substeps. The Cloudflare Worker replays the same bytes in V8 at full speed.

- **Car:** 800 kg, 0 to 200 km/h in 4.89 s, peak 341 km/h with both active wings and 350 kW electric assist available. See [test conditions](FORMULA-26.md). `worker/public/js/car-data.js` holds its measured numbers and is written by `node tools/car_table.mjs` after every kernel change.
- **Tires:** three compounds, wear for races and practice, an N=16 brush contact patch with a continuous Stribeck transition into sliding, emergent pneumatic trail, a combined-slip friction circle, a slip relaxation length and a 2-node thermal model with track conduction.
- **Suspension:** 1600 Hz quarter-car unsprung mass, kinematic camber and toe, and anti-roll bars.
- **Drivetrain:** an 8-speed sequential gearbox with a viscous limited-slip differential and downshift rev-match shock.
- **Body and road:** downforce that grows with speed squared, an analytic C1 road surface and deterministic soft-body crash damage.

### Browser game, in `worker/public/`

- **Renderer:** Three.js and WebGL 2 with local assets. The AR-01 has an articulated driver, working dash, live mirrors and tire deformation. The circuits have graded guardrails, marshal panels that respond to weather, rolling terrain, floodlights and wet asphalt reflections. Depth-based lens blur is reserved for the grid, trackside and photo views.
- **Loading:** `loader.js` fetches with a time limit and three tries, and `load-meter.js` counts every module, model and picture for the bar. Add new files there.
- **Errors:** `frame-guard.js` stops the game with a panel after three failed frames in a row, and releases the wheel.
- **Picture detail:** Low, Medium and High change what is drawn. `graphics-levels.js` finds the right one for a computer.
- **Controls:** `worker/public/js/input.js` processes steering, traction control and braking at 400 Hz before quantization. `bindings.js` is the one table of keys and buttons, `assist-levels.js` holds the three steps of driving help. So does `client/src/input.rs` in the native client. The browser timestamps key events so both ends of a short tap can land within a single rendered frame.
- **Sound:** `audio.js` and `combustion.js` use a four-cylinder pressure model with separate exhaust and induction paths. AudioWorklet runs at the device sample rate. Browsers without worklet support use synchronized loops synthesized locally by the same model.
- **Pages:** `session.js` runs the start page, the result page and the settings, `lap.js` and `outbox.js` post laps, `career.js` keeps medals and best times on the player's device.
- **Crashes:** `rescue.js` sends marshals, tow truck and ambulance, `injury.js` works out what a crash does to people. No wounds are shown.

### Native client, in `client/`

A Rust client that hosts the physics in `wasmtime` and renders with `wgpu`. It has Cook-Torrance GGX shading, a full-screen atmospheric sky, ACES filmic tone mapping, a field of view that reacts to speed and native ultrawide support (`21:9` and `32:9`). It polls input at 1 kHz and signs laps with Ed25519. DirectInput8 constant-force feedback fades out at a standstill and limits softly near full output.

### Circuits, in `trackgen/`

- **Circuit designer:** `--circuit designer --seed <N> --variant <0-5>` draws a circuit of a given character (street, stadium, power, technical, flowing or mountain), the land around it, spectator banks, camp terraces, barriers and a fictional name from one seed. `tools/track_gate.mjs` then drives it with the real kernel among the real world objects and rejects anything that cannot be raced. `trackgen/circuit_quality.py` measures how good a circuit is to drive, and `tools/design_circuit.sh <seed> <folder>` does what the rotation does: six variants, every gate, the best one wins. See [terrain and track design](TERRAIN.md).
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
| `/api/room/<CODE>` (WebSocket) | 2–8 driver `RaceRoom` Durable Object (WebSocket Hibernation); local mirror in `tools/multi-hub.mjs` |

Edge replay validation takes seconds of CPU per submission and targets Cloudflare Workers Paid (30 s CPU budget). For the free tier, `VALIDATE_MODE=queue` parks laps for a scheduled sweeper.

Binding binary layouts (`TRK1` v1/v2, `LAPLOG`, `SimStateV1`, WASM ABI) live in [CONTRACTS](CONTRACTS.md).

### Anti-cheat checks

The referee checks the Ed25519 signature, then the input channels, then replays the lap through its own `sim.wasm` and compares an FNV-1a-64 state hash.

The input heuristics look at steering slew, jerk and sensor noise, pedal staircases and synchronized macros. Among their flags are `flat_runs`, `spline_smooth`, `value_grid`, `no_sensor_noise`, `inhuman_slew`, `pedal_staircase` and `sync_macro`. The reasoning is in [DECISIONS](DECISIONS.md), ADR-006 and ADR-009.

## Change the solid world

Laps are replayed among the same barriers, walls and posts the player met. After any change to `world-colliders.js` or to something it places, raise `WORLD_LAYOUT_VERSION` once (currently `4` for the two-lane FIA pit complex). The version is part of the event key in the page, the Worker and `tools/validate_pending.mjs`, so the change starts new standings. `worker/test/collider-determinism.test.ts` fails until the recorded layout and the version fit together.

`node tools/trackside_check.mjs <track.bin>...` slides a car straight off the road from every place, at the speed driven there, and counts what it finds: hard things without a barrier before them (`open`), hard things it can still reach (`bare`), ends of rails that point at traffic, and walls and rails met at a steep angle. `--list` names each one, `--town` builds a permanent circuit as a town.

After a change, drive the house laps again before the release (next section): their file names the layout they belong to. Replays in the archive are only offered in the layout they were driven in.

## House laps and finished circuits

| To | Run |
| --- | --- |
| Drive the reference lap and the medal laps of a circuit | `node tools/house_laps.mjs worker/assets/track.bin --wasm worker/assets/sim.wasm` |
| Keep the circuit that is about to end | `node tools/archive_circuit.mjs --next new-track.bin` |
| Fit the rivals to a new kernel | `node tools/rival_calibrate.mjs` |
| Drive races without a browser | `node tools/race_batch.mjs --laps 3 --seeds 2` |

The rotation workflow runs the first two by itself. The archive holds no names and no keys. These tools need Node.js 22.18 or newer.

## Make a circuit

To draw one yourself in Blender, follow [Drive a circuit you drew](CIRCUIT-IMPORT.md). The rest of this part is about generated circuits.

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

Add `--visitor` to see the game as a visitor of the site does, without the local tools. Add `--dir dist` after `npm run build` in `worker/` to run the bundled build that is deployed.

`node tools/practice.mjs` listens only on your computer. It uses the included `assets/practice/ar01.wasm` and Summit Crest from week 902651. If both `worker/assets/track.bin` and `worker/assets/sim.wasm` are staged, it uses those instead. To keep racing a saved personal best, use the same browser profile, port, circuit and physics build.

## Build the physics

You need `emsdk` on your PATH. Box3D is a Git submodule, so fetch it first.

```sh
git submodule update --init --recursive
bash physics/build_wasm.sh && node physics/tests/wasm_smoke.mjs
bash physics/build_wasm.sh --practice-balance   # builds worker/public/setup-test/balance.wasm
```

CI checks both outputs against the committed binaries (`assets/practice/ar01.wasm` and `worker/public/setup-test/balance.wasm`).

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
cargo run --release
```

Every start fetches what the referee drives with today: the circuit, the **canonical** physics binary and the list of solid objects beside the road. Nothing has to be downloaded or updated by hand. Without a connection, the client uses the files of the last start and submits nothing. To set your name, run `cargo run --release -- race --name "Your name"`. `--no-submit` keeps your laps on this computer and `--server` takes another Worker.

A `sim.wasm` you built with a different compiler version will not match on replay, so laps driven with `--sim-wasm` on the live circuit are not submitted.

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

From `worker/`, run `npm ci`, `npm run check` and `npm test`. CI runs the Worker test suite in six shards (`npm test -- --shard=1/6` through `6/6`). The practice tests run the bundled WebAssembly on all three layouts, dry and wet, including a restored timed attempt at all 35 turns. `race-length.test.js` drives a race beyond the time limit of a single lap.

| To check | Run |
| --- | --- |
| Paired dry and wet braking, steering, torque and guide measurements | `node tools/dynamics-benchmark.mjs --guide` |
| Acceleration and six fixed braking pressures on the week-902651 grid straight | `node tools/vehicle_benchmark.mjs`, then again with `--wet` |
| Reference-library unit tests and measured braking/platform comparison ([PHYSICS-REFERENCES](PHYSICS-REFERENCES.md)) | `node --test tools/reference/*.test.mjs` and `node tools/reference/verify.mjs --require-reference` |

For running the sharded CPU checks in GitHub Actions, see [SIMULATION-CHECKS](SIMULATION-CHECKS.md).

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
npx wrangler deploy   # runs build.mjs first; needs CLOUDFLARE_API_TOKEN; assets/ staged by CI
```

> [!IMPORTANT]
> `worker/assets/` is not in git. Before deploying by hand, copy the circuit of the current period there (`assets/tracks/rot-<seed>/track.bin`), or the site switches to whatever was staged last.

The rotation workflow does this for you. Run it with `redeploy` to put new code live with the circuit that is already committed.

Every three days at 00:00 UTC, the same workflow compiles the canonical kernel and designs a fresh circuit from the date, with terrain aprons and collision props. It drives the house laps and archives the circuit that ends. It checks the terrain and prop clearance, drives a full lap among the real world objects as a gate, and redeploys the Worker.

## Edit the AR-01

The original number 27 single-seater combines the procedural chassis in `worker/public/js/car.js` with a Blender rear assembly. Edit [AR-01.blend](../tools/blender/AR-01.blend) and save it, then run the exporter from the repository root. It bakes six material groups into the checked-in browser module. The game needs no Blender installation at runtime.

```sh
uv run --python 3.13 --with bpy==5.3.1 tools/blender/ar01.py --export-only
```

> [!CAUTION]
> The exporter uses the saved Blender file. The optional `--rebuild` flag replaces it with the procedural source. Back up custom edits before using that flag.
