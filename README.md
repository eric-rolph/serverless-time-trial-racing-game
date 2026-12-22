# Serverless Time-Trial Racing

[![CI](https://github.com/eric-rolph/serverless-time-trial-racing-game/actions/workflows/ci.yml/badge.svg)](https://github.com/eric-rolph/serverless-time-trial-racing-game/actions/workflows/ci.yml)
[![Play Live](https://img.shields.io/badge/Play%20Live-sttr--referee.workers.dev-22e0d0?style=flat&logo=cloudflare)](https://sttr-referee.ericrolph.workers.dev)
[![Physics](https://img.shields.io/badge/Physics-400%20Hz%20%2F%201600%20Hz%20WASM-ff3b2e?style=flat)](#architecture)
[![Renderer](https://img.shields.io/badge/Renderer-Three.js%20PBR%20%2B%20Rust%20wgpu-1f6feb?style=flat)](#layout)

Edge-authoritative asynchronous sim racing. You race alone against the clock (or any leaderboard ghost) in the browser or native Rust client; a Cloudflare Worker at the edge decides whether your lap was physically real — by re-simulating it through the exact same WebAssembly physics binary.

![Apex AR-01 at the Summit Crest practice grid](docs/assets/apex-grid.jpg)

## Drive the browser build locally

With Node.js 20 or newer and a WebGL 2 browser, double-click **Play Practice.cmd** on Windows or run the following from the repository root.

```sh
node tools/practice.mjs --open
```

Practice works offline from a clean checkout. The launcher listens only on your computer and never submits laps. It uses the included `assets/practice/ar01.wasm` and Summit Crest from week 902651. If both `worker/assets/track.bin` and `worker/assets/sim.wasm` are staged, it uses those instead. To keep racing a saved personal best, use the same browser profile, port, circuit and physics build.

Drag on the grid to orbit the AR-01, or use the arrows beside the car name for front, rear and side views. Choose **Drive**, press **Enter**, or apply throttle. Use **W/S** to accelerate and brake, **A/D** to steer, **C** for the camera, **I** for setup, **Esc** for the session menu and **R** to restart. Touch controls appear on coarse-pointer devices. Setup includes cockpit field of view, render scale, metric or imperial speed, a fixed lens, and controls for telemetry, assists and ghost visibility.

### Drive with the keyboard

**Tap A/D** for a correction or hold to build up steering angle. The same applies to the arrow keys. **Hold either Shift** for finer steering and a 50% limit on the gas and brake pedals. Pressing brake takes priority over throttle. A held key builds pedal pressure progressively. With assists on, tire slip determines when to back off.

Under **I → Driving**, start at **100% turn speed**. Lower that for gentler turn-in or raise it for a faster response. If a connected rig or gamepad takes over, enable **Keyboard only**. This pauses force feedback and keeps bindings for your next wheel session. The native client supports Shift and the default dry response with `race --input keyboard`. Use Q/E for manual shifts in that client.

### Tune the sound

In the browser, open **I → Sound → Play preview** to hear a launch, shifts, braking and tire slip without moving your car. Adjust exhaust, intake, gearbox, tires and brakes, road and wind, and master level. Levels and mute persist in this browser. **M** toggles sound. **C** changes perspective from the exhaust in chase view to the intake and gearbox in the cockpit. Trackside cameras hear the car approach and recede.

| Approaching a bend | Cockpit | Rain | Night |
|---|---|---|---|
| ![Chase view](docs/assets/apex-golden.jpg) | ![AR-01 cockpit](docs/assets/apex-cockpit.jpg) | ![Braking boards in rain](docs/assets/apex-wet.jpg) | ![Floodlit straight at night](docs/assets/apex-night.jpg) |

### Drive in the wet

On the practice grid choose **Surface** to switch between **Dry** and **Wet**. This reloads the session and disarms force feedback. Wet laps have separate records, sectors and ghosts. The referee's circuit is always dry.

Brake earlier in rain. The polished line, white edge paint, kerbs and standing water reduce grip by different amounts at each contact patch. The rain guide uses an earlier braking point. The water pattern is fixed during a session. See [surface equations and limits](docs/ROAD-SURFACE.md#7-wet-practice) and [tire dynamics](docs/TIRE-MODEL.md).

**T** toggles telemetry. On larger screens the four plots show tire force direction, surface temperature and vertical load. A dot near the rim means high use of estimated peak grip. Watch slip separately for a locked wheel. **X** exports 55 columns including the track condition, per-wheel load, longitudinal and lateral force, thermal grip, force utilization and core temperature.

| Cockpit and live mirrors | Wet lap at Summit Crest |
|---|---|
| ![AR-01 driver view](docs/assets/ar01-driver.jpg) | ![Wet track with reflected scenery](docs/assets/ar01-rain.jpg) |

The cockpit uses a single rear camera shared between the mirrors. The update rate drops under load and narrow screens skip the camera. The front halo post is hidden from this seat for a clear single-screen view. Tire bulge and shear are visual estimates driven by the simulated load and slip.

### Choose a practice circuit

**Circuits** opens the local practice layouts. Falcon Park is a 1.876 km clockwise club circuit with a tight double hairpin. Copper Ridge is a 4.159 km counterclockwise layout with a long straight and flowing esses. The middle option uses Summit Crest or the staged rotation track. Each layout has a separate personal best, splits and ghost. Practice allows five minutes per lap. A lap for the leaderboard keeps its three-minute limit.

Use `python trackgen/generate_practice.py` to rebuild the two fixed circuits and `python trackgen/test_practice.py` to verify geometry and clearance. With `worker/assets/sim.wasm` present, the test also drives both laps and checks their replay hashes.

| Practice circuit selection | Copper Ridge with the virtual wheel hidden |
|---|---|
| ![Three practice layouts](docs/assets/practice-circuits.jpg) | ![Physical rig cockpit view](docs/assets/copper-ridge-cockpit.jpg) |

### Learn a turn

1. Choose **Practice turns** on the local grid. Pick a numbered bend on the map or use **←/→**. The teal trace shows guide speed over the entire run. Orange shows braking. Compare entry, apex and exit speeds before choosing **Watch** or **Drive**.
2. **Drive T8**, for example, puts you in the car up to 2.5 seconds before turn eight. The clock stops about 60 metres past the bend or at the finish line. Check your three speeds against the reference at the same points on the road. Press **R** to restore the approach, including gear, tire temperatures and suspension state, or choose the next turn after a clean run.
3. For a whole lap, choose **Guide lap**. The AR-01 drives in a separate simulation. Use **Corner** to jump to an approach, **Space** to pause, **←/→** to skip five seconds and **C** to change cameras. Try ¼ speed to study brake release.
4. Choose **Race ghost** in a replay to run a full lap. **V** toggles the reference path. Amber and red arrows show light and heavy braking. After a lap, click a turn in **Time lost by turn** to inspect the approach. These gaps include adjoining straights, divided halfway between apexes.

Guide-based turn bests are stored in this browser by circuit, surface and physics build. Attempts from other replays stay with that session. Turn practice never submits a lap or changes your full-lap or sector records.

**I → Display → Turn cues** controls practice prompts for direction, distance to apex, target speed and braking. They use your current speed and the dry or wet guide pace. They never apply the brakes or steer. **T** toggles detailed telemetry and remembers your choice. The first run uses compact instruments. Recording and lap CSV export work with the plots hidden.

| Guide lap | Turn eight practice |
|---|---|
| ![Following the AR-01 from trackside](docs/assets/apex-replay.jpg) | ![Reference path on the approach to turn eight](docs/assets/apex-turn.jpg) |

### Frame pacing and engine checks

Use **Setup → Display → Frame target** to choose 60 (default), 90, 120, 144 or 165 fps, or lock the render scale. This is a GPU time budget, not a frame limiter. During driving and replay, sustained GPU load can reduce each 3D dimension to 60% of the chosen scale. The HUD stays at full resolution. Without HDR post effects or WebGL 2 GPU timing the scale stays fixed.

Press **F** to show fps, smoothed GPU time where available, the 95th percentile of recent frame intervals and the current 3D resolution. The compact phone display shows just fps and GPU time. A graphics interruption pauses a live lap while WebGL resources are rebuilt.

Physics still runs at 400 Hz. The client recovers up to 250 ms of simulation per frame after a hitch. Guide generation and replay checks use a background worker with the same compiled WebAssembly module as the game. A time-sliced fallback supports browsers that block workers. Reopening a guide reuses its verified recording for the current session.

See [engine measurements and reproduction steps](docs/ENGINE.md) for the before/after tests.

### Photograph a lap

In a replay, cycle **C** to **Trackside** for automatically changing viewpoints. Press **H** for an unobstructed view. Press it again or tap the scene to bring the controls back. You can also hide the HUD this way while driving.

Choose **Photo** or press **P** to pause on a frame. Drag to orbit and use the scroll wheel or **Lens** to zoom. **Aim** moves the subject along the car from rear to nose. **EV** adjusts exposure. **Blur** uses scene depth and requires HDR post effects. **Save PNG** exports the rendered frame without overlays at the current drawing buffer resolution. With HDR post effects, exports up to nine megapixels average eight subpixel views in linear light for smoother edges and lens blur. Larger exports and the direct renderer use regular rendering. **Esc** or **P** returns to the same paused frame and camera.

![An in-game AR-01 photograph at Summit Crest](docs/assets/apex-photo.jpg)

For a local visual regression run, start practice on port 8788. Run `npm ci --prefix tools` with Chrome installed, then `npm test --prefix tools` for lighting and `npm run test:cameras --prefix tools` for grid, circuit, setup, replay visibility and photo controls. The camera check uses paired renders with and without the car to detect obstructions. Increase sampling with `node tools/camera-regression.mjs 8788 180`. Run `npm run test:turns --prefix tools` to check corner selection, replay, retries, measured times, display settings and separate records across three viewport sizes.

### Calibrate a wheel and pedals

1. Open **Setup** with **I** and select **Wheel & pedals**. Move each control once, then center the wheel and release both pedals. Select the actual lock-to-lock rotation configured on the base. In **Display**, uncheck **Virtual wheel** to hide the rim and hands in cockpit view.
2. Choose **Detect** for steering. Wait for the prompt and save each stop separately. The game preserves your previous binding until you finish. At zero center dead zone, steering tracks the rim degree for degree up to ±390° on bases with at least 780° rotation. Shorter ranges scale to full lock. **Use sensitivity** keeps the old multiplier.
3. Detect each pedal separately. For a load cell, apply your usual maximum braking pressure when prompted. **Brake rest** removes initial input and **Full brake** sets the point that produces 100% braking. The response between them is linear.
4. Open **Feedback** for experimental, opt-in force feedback. Move **Gain** to zero before connecting. The **F** bar shows the magnitude of the last normalized command. It turns red when demand reaches full scale before compression. Increase **Torque scale** from 18 toward 50 N·m if red is frequent. This value scales simulated torque and cannot measure or limit torque at the physical rim. Changing circuits reloads the page and requires a fresh connection.

**Setup → Feedback** also works without a wheel. The graph shows the last five seconds of simulated steering torque before output filtering. **Export run CSV** saves every 400 Hz tick of the current or last driven run, including steering angle, speed and torque. Starting another run clears the trace.

The browser filters signed steering torque at 400 Hz and averages samples over each output interval. This keeps short kerb impulses and reduces false steady pull from vibration. **Run peak** shows the largest magnitude of this average before gain. **Time at limit** shows how much of the active signal reached full scale before compression, weighted by simulation time. Both reset on the next run.

WebHID commands follow rendered frames, capped at 125 Hz during driving. A slow write blocks new force commands while release commands take priority. Pausing clears pending samples. If reports stop, a browser timer attempts to release the wheel after 100 ms. This depends on a responsive page and a working connection.

The native client uses **Q/E** for downshifts and upshifts in either input mode. Default pad bindings are **LB/RB**. Use `--shift-down-button` and `--shift-up-button` to change them.

### Review a lap

The white ticks on the pedal bars show reference inputs at the same distance. Hiding the ghost keeps the timing reference active. A clean finish shows sector times against earlier sector records. Drag the cursor across the speed and brake graph or use the arrow keys to compare a point on the circuit with your reference. The dotted lines show the previous personal best or the chosen leaderboard driver. **X** exports metric CSV data at 20 Hz of simulation time plus a final sample at the finish. The telemetry overlay shows **LOCK** when braking above 10 km/h with any wheel at a slip ratio of −0.99 or lower.

The CSV separates `ffb_nm` (simulated steering torque) from `ffb_command` (last signed normalized output) and `ffb_saturated` (demand reached full scale). Both output fields are blank without a connected device. Positive steering wheel degrees mean left. Each tire has separate slip angle, slip ratio, temperature and suspension compression channels.

Run `node tools/vehicle_benchmark.mjs` and repeat with `--wet` to test acceleration and six fixed braking pressures on the week-902651 grid straight. The tool uses the staged kernel when available and falls back to the bundled practice build. It checks tire clearance, rejects damage and verifies fresh-instance replay equality.

![Comparing speed and brake pressure against the guide lap](docs/assets/apex-analysis.jpg)

### Reproduce the checks

- From `worker/`, run `npm ci`, `npm run check` and `npm test`. The practice tests run the bundled WebAssembly on all three layouts, dry and wet, including a restored timed attempt at all 35 turns.
- With local practice running and Chrome installed, run `npm ci --prefix tools` and `npm test --prefix tools` from the project root. The Playwright test exercises 120 combinations of track, conditions, camera, viewport and rendering pipeline. It checks frame colors, target restoration, WebGL errors, lamp and halo counts and depth buffer sizes.
- Run `node tools/dynamics-benchmark.mjs --guide` for paired dry and wet braking, steering, torque and guide measurements. With local practice running, `npm run test:feedback --prefix tools` exercises the controls and CSV with a mock device. See the [dynamics report](docs/DYNAMICS.md) and [earlier track test](docs/TRACK-TEST.md).

### Edit the AR-01

The original number 27 single-seater combines the procedural chassis in `worker/public/js/car.js` with a Blender rear assembly. Edit [AR-01.blend](tools/blender/AR-01.blend) and save it, then run the exporter from the repository root. It bakes six material groups into the checked-in browser module. The game needs no Blender installation at runtime.

```sh
uv run --python 3.13 --with bpy==5.3.1 tools/blender/ar01.py --export-only
```

The exporter uses the saved Blender file. The optional `--rebuild` flag replaces it with the procedural source. Keep custom edits backed up before using that flag.

Generated circuits carry their own fictional name; older track files get a stable one from the circuit hash. The map, length and sector boundaries come from the track file. Turn counts, braking boards and visible rubber buildup use curvature estimates. Weather and the added perimeter fencing are visual effects.

## Architecture

**The core trick:** the physics engine (Erin Catto's [Box3D](https://github.com/erincatto/box3d) C17 rigid-body kernel + N=16 brush-model tires + 2-node thermal layer + 6-speed sequential drivetrain) is compiled once to WebAssembly with strict IEEE-754 determinism (`-ffp-contract=off`). Both the browser client and native Rust `wasmtime` client run that exact binary at a strict 400 Hz fixed timestep (1600 Hz wheel/tire substeps); the Cloudflare Worker replays the same bytes in V8 at max speed. Because WebAssembly is bit-exact across hosts, the referee never needs to trust the client — only the signed input log.

```text
wheel/pedals/keyboard
  → Browser (Three.js PBR + Web Audio + WebHID FFB) or Native Rust (wgpu PBR + DirectInput8 FFB)
  → 400 Hz quantized input log (~400 KB, Ed25519-signed)
  → wss://…/api/submit
  → Cloudflare Worker Referee:
      1. Ed25519 signature check
      2. Multi-channel Anti-TAS heuristics (steer slew/jerk/ADC noise, pedal staircases, sync macros)
      3. Deterministic V8 replay through canonical sim.wasm + FNV-1a-64 state hash match
  → Cloudflare KV global leaderboard + downloadable ghost replays
```

Every three days at 00:00 UTC, a GitHub Actions workflow compiles the canonical kernel, designs a fresh circuit from the date (with terrain aprons, collision props, and automated apron/prop clearance verification), drives a full lap among the real world objects as a gate, and redeploys the Worker worldwide.

## Highlights

- **Deterministic Vehicle Dynamics (`physics/`):** 400 Hz chassis + 1600 Hz quarter-car unsprung suspension, N=16 discretized brush contact patch with continuous Stribeck progressive-sliding friction transition, emergent pneumatic trail & combined-slip friction circle, 2-node tire thermal model with track conduction, kinematic camber/toe, anti-roll bars, slip relaxation length ODE, 6-speed sequential gearbox with viscous LSD & downshift rev-match shock, speed-squared aero downforce, analytic C1 road surface, and deterministic soft-body crash damage.
- The **browser renderer** in `worker/public/` uses Three.js and WebGL 2 with local assets. The AR-01 has an articulated driver, working dash, live mirrors and tire deformation. The circuits feature graded guardrails, weather-responsive marshal panels, rolling terrain, floodlights and wet asphalt reflections. Depth-based lens blur is reserved for the grid, trackside and photo views.
- **Controls** in `worker/public/js/input.js` and `client/src/input.rs` process steering, traction control and braking at 400 Hz before quantization. The browser timestamps key events so both ends of a short tap can land within a single rendered frame.
- **Browser sound** in `worker/public/js/audio.js` and `combustion.js` uses a four-cylinder pressure model with separate exhaust and induction paths. AudioWorklet runs at the device sample rate. Browsers without worklet support use synchronized loops synthesized locally by the same model. With practice running locally and Chrome and the tools dependencies installed, `npm run test:sound --prefix tools` renders both versions offline.
- The **APEX HUD** shows your gap, sector progress, optimal time and heading. Press **T** to toggle pedal and steering traces, tire plots, the force feedback meter and the G-force display. Press **X** to export a lap to CSV.
- **Native Rust `wgpu` Client & DirectInput8 FFB (`client/`):** Cook-Torrance GGX PBR shader + full-screen physical atmospheric sky pass + ACES Filmic tone mapping, sculpted 3-material open-wheeler, multi-camera (`C`: chase / cockpit / bumper), speed-reactive FOV, native ultrawide (`21:9` / `32:9`), and DirectInput8 constant-force FFB with standstill attenuation and soft-knee non-clipping limiting.
- **Circuit designer (`trackgen/`):** `--circuit designer --seed <N> --variant <0-5>` draws a circuit of a given character (street, stadium, power, technical, flowing, mountain), the land around it, spectator banks, camp terraces, barriers and a fictional name from one seed. `tools/track_gate.mjs` then drives it with the real kernel among the real world objects and rejects anything that cannot be raced. See [terrain and track design](docs/TERRAIN.md).
- **Older clothoid composer:** `--circuit seeded --seed <N>` with exact 360° heading closure, POCS loop closure, CW/CCW mirroring, C1 elevation anchors + corkscrew drops, fold-capped C1 cosine terrain aprons, tire/Armco collision props, and zero-tolerance mesh/prop verification (`check_apron.py`).

## Layout

| dir | what |
|-----|------|
| `physics/` | C17 deterministic kernel: Box3D + N=16 brush tires + 2-node thermal + 1600 Hz quarter-car suspension + 6-speed drivetrain + softbody damage |
| `client/` | Rust: `wasmtime` host, 400 Hz accumulator loop, Cook-Torrance PBR `wgpu` renderer, 1 kHz input polling, DirectInput8 FFB, Ed25519 signing |
| `worker/` | Cloudflare Worker referee (Ed25519 → multi-channel Anti-TAS → V8 `sim.wasm` replay → KV leaderboard) + self-contained Three.js PBR web client |
| `trackgen/` | Python: circuit designer with its own land, spectator banks and barriers; the older clothoid composer; `check_apron.py` verifier, TRK1 v2 packer |
| `docs/` | ARCHITECTURE, CONTRACTS (binding ABI & binary formats), APEX design spec, TIRE-MODEL, DRIVETRAIN, TERRAIN, FFB, SOFTBODY |

## Live deployment

- **Play in the browser: <https://sttr-referee.ericrolph.workers.dev>** — same `sim.wasm` physics, same referee, multi-device wheel/pedal calibration (`I`), and experimental WebHID Fanatec FFB.
- **Controls** · `Enter` drive · `Esc` session menu · `W/S` or `↑/↓` throttle/brake · `A/D` or `←/→` steer · `Shift` fine control · `Q/E` shift · `G` auto/manual · `C` camera (`chase · cockpit · T-Cam · bumper · TV`) · `L` lighting (`auto · golden · midday · overcast · wet · night`) · `F` performance · `T` telemetry overlay · `X` export lap CSV · `M` mute · `R` restart · `I` driver setup and sound mixer.
- **Referee API:** `/api/leaderboard`, `/api/track/current`, `/api/sim/current`, `/api/replay?track&player`, `/api/submit` (WebSocket).
- Always race native runs with the **canonical** binaries the referee validates against (`curl -O https://sttr-referee.ericrolph.workers.dev/api/sim/current`) — a self-built `sim.wasm` from a different compiler version will replay-mismatch.

## Quick start

```sh
# 1. Design, check and pack a circuit
cd trackgen && pip install -r requirements.txt
python generate_track.py --circuit designer --seed 916937 --out-dir ../assets/tracks/dev
python check_apron.py ../assets/tracks/dev/track.json
python pack_track.py ../assets/tracks/dev/track.json
cd .. && node tools/practice.mjs --track assets/tracks/dev/track.bin   # drive it

# 2. Build the physics kernel to wasm (needs emsdk on PATH)
bash physics/build_wasm.sh && node physics/tests/wasm_smoke.mjs

# 3. Race natively (Rust + wgpu + wasmtime)
cd client
cargo run --release -- race --track ../assets/tracks/dev/track.bin \
  --sim-wasm ../physics/out/sim.wasm

# 4. Submit a recorded lap.laplog
cargo run --release -- submit lap.laplog --to wss://sttr-referee.<your>.workers.dev/api/submit
```

Worker checks & deployment:

```sh
cd worker && npm ci
npm run check && npm test
npx wrangler deploy   # needs CLOUDFLARE_API_TOKEN; assets/ staged by CI
```

`worker/assets/` is not in git. Before deploying by hand, copy the circuit of the current period there (`assets/tracks/rot-<seed>/track.bin`), or the site switches to whatever was staged last. The rotation workflow does this for you: run it with `redeploy` to put new code live with the circuit that is already committed.

## Honest threat model

- **Impossible:** speed hacks, teleports, checkpoint clipping, modified physics — an accepted lap *is* a physics-valid input sequence re-simulated deterministically at the edge.
- **Arms race:** tool-assisted input crafting through the real physics. Stage 2 multi-channel heuristics (`flat_runs`, `spline_smooth`, `value_grid`, `no_sensor_noise`, `inhuman_slew`, `pedal_staircase`, `sync_macro`) flag or reject scripted profiles while keeping honest analog wheels and binary keyboard pedals playable. See [docs/DECISIONS.md](docs/DECISIONS.md) (ADR-006).

## Notes

- Edge replay validation takes seconds of CPU per submission and targets Cloudflare Workers Paid (30 s CPU budget), with a built-in free-tier queue sweeper (`VALIDATE_MODE=queue`).
- Binding binary layouts (`TRK1` v1/v2, `LAPLOG`, `SimStateV1`, WASM ABI) live in [docs/CONTRACTS.md](docs/CONTRACTS.md).
