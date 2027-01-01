# Serverless Time-Trial Racing

[![CI](https://github.com/eric-rolph/serverless-time-trial-racing-game/actions/workflows/ci.yml/badge.svg)](https://github.com/eric-rolph/serverless-time-trial-racing-game/actions/workflows/ci.yml)
[![Play Live](https://img.shields.io/badge/Play%20Live-sttr--referee.workers.dev-22e0d0?style=flat&logo=cloudflare)](https://sttr-referee.ericrolph.workers.dev)
[![Physics](https://img.shields.io/badge/Physics-400%20Hz%20%2F%201600%20Hz%20WASM-ff3b2e?style=flat)](#architecture)
[![Renderer](https://img.shields.io/badge/Renderer-Three.js%20PBR%20%2B%20Rust%20wgpu-1f6feb?style=flat)](#layout)

Apex is an open-wheel racing sim that runs in your browser. Drive against the clock, against the ghost of any lap on the standings, against a grid of AI rivals, or in an online room of up to 8 drivers, on a circuit that changes every three days. Before a ranked lap reaches the standings, the referee replays your inputs through the same physics.

**[▶ Play in the browser](https://sttr-referee.ericrolph.workers.dev)** · [Driving guide](docs/DRIVING-GUIDE.md) · [Development guide](docs/DEVELOPMENT.md)

[![The AR-01 leaving a bend at Summit Crest in a guide lap replay](docs/assets/apex-golden.jpg)](https://sttr-referee.ericrolph.workers.dev)

## Ways to drive

| Session | What it is | Ranked |
| --- | --- | --- |
| **Time trial** | One lap from a standing start, against your best lap, a rival's from **Standings**, or one of three laps the game brings along for bronze, silver and gold | Opt in |
| **Race** | 3, 5 or 10 laps in a grid of 4, 6 or 8 cars, with active front and rear wings, a hybrid power unit, stewards and two-lane pit stops. Six circuits in a row make a season | No |
| **Practice** | Repeat one turn, watch a guide lap, drive freely, try a rain session, or test anti-roll bars and differential in **Setup test** | No |
| **Online room** | Share a 6-character code or link to race 2 to 8 human drivers for 1 or 3 laps. Each browser runs local WASM rollback, ghosts lagging cars until they recover, and holds your seat for 15 seconds on a brief disconnect | No |
| **[Direct duel](docs/ONLINE.md)** | Race a friend for 1 or 3 laps on a direct WebRTC connection with two optional AI drivers, or practise the same grid locally against AI | No |
| **[Private LAN duel](tools/duel/README.md)** | Two drivers on a trusted LAN race a live ghost on Club. A local PC runs both cars in a separate top-down game | No |
| **Past circuits** | Circuits that are over, with their final times | No |

| Cockpit | Rain |
| --- | --- |
| ![Cockpit view with steering wheel display and mirrors](docs/assets/apex-cockpit.jpg) | ![Approaching a braking board on a wet straight](docs/assets/apex-wet.jpg) |

## After the flag

A clean time trial or an on-track online win starts a cooldown lap. The result is already recorded. Choose **Pits** (P or the left face button) to jump to pit entry, or **Results** (Esc or the bottom face button) to skip the film. Reduced motion goes straight to results.

The crew reacts to this finish. Your best helmet-off look stays on this device, even after a slower lap.

| Look | How to earn it |
| --- | --- |
| Paper bag | Complete a clean lap |
| Crayon | Earn bronze or improve an existing personal best |
| Cartoon | Earn silver or beat a rival ghost |
| Portrait | Earn gold |
| Champion | Beat gold by at least 2%, beat the first-place ghost or win an online race on track |

The face changes are cosmetic. Clearing site data resets the unlocks. Neither a skipped film nor a missing picture changes a lap, a replay or a race result.

## Controls

Keyboard, gamepad and touch work without setup. For a wheel and pedals, follow the [calibration steps](docs/DRIVING-GUIDE.md#calibrate-a-wheel-and-pedals). Physical wheel rotation maps to the AR-01's steering and native soft stop, **Setup → Controls** previews pedal travel and brake response, and **Setup → Feedback** tunes wheel force feedback (plus DualSense adaptive triggers on supported browsers).

| Action | Keyboard | Gamepad |
| --- | --- | --- |
| Throttle and brake | `W` `S` or `↑` `↓` | `RT` and `LT` |
| Steer | `A` `D` or `←` `→` | Left stick |
| Fine steering, partial pedals | Hold `Shift` | |
| Handbrake | `Space` | Press the left stick |
| Shift down or up | `Q` `E` | `LB` and `RB` |
| Open both wings | `F` | Press the right stick |
| Battery boost | `X` | `A` or `✕` |
| Automatic or manual gears | `G` | |
| Change camera | `C`, or `1` to `8` (Drone) | `Y` or `△` |
| Look left, right or back | `[` `]` `B` | Right stick |
| Restart | `R` | View button |
| Session menu | `Esc` | Menu button |
| Setup | `I` | |

A phone or tablet shows a thumb pad and pedals, and can steer by tilting.

New drivers start on **Normal** with automatic gears. You steer and brake, and the car helps you stay steady. **Easy** adds help slowing down for turns and runs the wings and battery for you. **Pro** switches the help off. The choice is under **Setup → Driving**, separately for each kind of controller.

For solo driving and AI races, **Pro → Direct keyboard pedals** gives the keys full pedal travel. Hold `Shift` for [adjustable partial throttle and braking](docs/DRIVING-GUIDE.md#drive-with-the-keyboard). Use `S` or `↓` for regular braking.

Set wing trim, front brake balance and final drive in **Setup → Driving** (changes take effect at your next start). See the [car measurements and test procedure](docs/FORMULA-26.md). Anti-roll bars and coast differential can be tested offline in **Practice → Setup test** ([setup sensitivity](docs/SETUP-SENSITIVITY.md)).

After a lap, **Where the time went** highlights corner losses (including front lockups and gear choice) with direct jumps to practise that turn, and **Save lap as CSV** exports 20 Hz telemetry (controls, accelerations, tyres, suspension, brake temperatures and pressure, ERS, DRS, wear and position).

The rest are in the [full key list](docs/DRIVING-GUIDE.md#all-keys), including pit stops, traces, photos and replays. In the game, press `F1`. Under **Setup → Controls** every action can have two keys and two buttons of your choice.

## Drive the browser build locally

Local practice adds two more circuits. It works offline from a clean checkout and never submits laps. You need Node.js 20 or newer and a WebGL 2 browser.

On Windows, double-click **Play Practice.cmd**. Anywhere else, run this from the repository root:

```sh
node tools/practice.mjs --open
```

![Practice grid at Summit Crest with the AR-01 and the circuit map](docs/assets/apex-grid.jpg)

## What the live site sends and stores

**Time trial.** Ranked is off by default. Clean laps can set a personal best on this device. To compete for a place on the standings, turn on **Ranked** and select **Drive ranked**. If the referee is unavailable at the start, you can still drive locally.

**Ranked laps.** The game sends your recorded inputs to the referee. The lap also carries the driving help you used and measurements used to spot bots, such as frame timing and how long keys are held. If the connection breaks, the lap waits on your device and is sent later. Your driver name, time and lap recording are public once the lap is on the standings. A lap without a name stays off the standings until you add one.

**Past circuits.** When a circuit is over, the site keeps its final times and the three fastest laps, without driver names.

**Race.** Your browser chooses the rivals and runs the race locally. Qualifying and race laps stay off the standings.

**Online rooms.** Share the code, link or local QR. The host approves each driver. Room traffic goes through a Cloudflare Durable Object (`/api/room/<CODE>`), so drivers do not exchange IP addresses with each other. The room receives your chosen display name and 40 Hz control batches, keeps a 30-second buffer for reconnect catch-up, and expires automatically after 15 minutes (or clears from storage once empty in the lobby). Results stay off the leaderboard.

**Direct duel.** Send a trusted friend a one-use link or show its QR code. The Apex service passes the connection details between browsers before the race. You can still exchange manual codes on a LAN. Browser-to-browser WebRTC can reveal your IP address to that driver. Optional Cloudflare STUN helps find a direct route. If both players opt into a [private relay](docs/RELAY.md), its operator can see their inputs. Results stay off the leaderboard. [Connection guide and limits](docs/ONLINE.md)

**Race engineer.** The voice is off by default. If you turn it on, the text of each radio line goes to the server to be spoken.

**Diagnostics.** This button in the controller setup sends your browser version and the list of connected controllers. The server keeps it for seven days.

**Network address.** To limit abuse, the server keeps a scrambled code made from part of your IP address. Its own code does not store the address itself.

Settings, personal bests, medals, your season and your signing key are stored in this browser. **Your driver page** can save the key to a file, so that you can take your name to another computer. Whoever has that file can post laps as you.

## Architecture

The physics engine is compiled once to WebAssembly. The browser, the native client and the referee all run it. The deployed game loads its physics and circuit as static files. Solo driving, local AI and direct duels work independently of the ranked service. For ranked attempts, the browser gets a session challenge before the start and signs the input log and driving telemetry.

```text
Ranked time trial
→ Browser, 400 Hz
→ Signed input log, behavior and session proof
→ Cloudflare Worker referee
   1. Checks the signature
   2. Looks for scripted driving
   3. Replays the lap
→ Leaderboard and ghosts
```

Online rooms use a second Cloudflare SQLite Durable Object (`RaceRoom`, alongside `RefereeLedger`) with WebSocket Hibernation so idle lobbies use zero compute. Each browser runs a confirmed 400 Hz WASM simulation and a predicted display world with selective bit-exact rollback, keeping local steering, audio and force feedback responsive without waiting for a network round trip.

Every three days at 00:00 UTC, a GitHub Actions workflow designs a new circuit from the date, checks its terrain, drives a full lap on it and redeploys the Worker. If no design passes, the old circuit stays.

Braking progression, heave/roll platform and road smoothness are checked against a versioned offline reference library ([PHYSICS-REFERENCES](docs/PHYSICS-REFERENCES.md)). Read the [architecture](docs/ARCHITECTURE.md) for the details and the [development guide](docs/DEVELOPMENT.md#what-is-in-it) for a tour of each part.

## Honest threat model

- **Impossible:** speed hacks, teleports, checkpoint clipping and modified physics. An accepted lap *is* a physics-valid input sequence, simulated again at the edge.
- **Arms race:** tool-assisted input crafted through the real physics. Heuristics flag or reject scripted profiles while keeping honest analog wheels and keyboards playable. See [ADR-006 and ADR-009](docs/DECISIONS.md) for the reasoning and [the checks by name](docs/DEVELOPMENT.md#anti-cheat-checks).

## Quick start for developers

| I want to | Go to |
| --- | --- |
| Draw a circuit in Blender and drive it | [Drive a circuit you drew](docs/CIRCUIT-IMPORT.md) |
| Generate a circuit | [Make a circuit](docs/DEVELOPMENT.md#make-a-circuit) |
| Build the physics to WebAssembly | [Build the physics](docs/DEVELOPMENT.md#build-the-physics) |
| Race in the native Rust client | [Run the native client](docs/DEVELOPMENT.md#run-the-native-client) |
| Run the tests and benchmarks | [Reproduce the checks](docs/DEVELOPMENT.md#reproduce-the-checks) |
| Compare physics against reference trials | [Physics references](docs/PHYSICS-REFERENCES.md) |
| Run sharded CPU simulation checks | [Simulation checks](docs/SIMULATION-CHECKS.md) |
| Deploy the Worker | [Deploy](docs/DEVELOPMENT.md#deploy) |
| Prepare for a traffic spike | [Scaling and outage tests](docs/SCALING.md) · [Check quotas](docs/QUOTAS.md) |
| Offer a private relay for blocked connections | [Host and limit a relay](docs/RELAY.md) |
| Edit the car in Blender | [Edit the AR-01](docs/DEVELOPMENT.md#edit-the-ar-01) |

## Layout

| Part | Folder | Language |
| --- | --- | --- |
| Physics kernel: [Box3D](https://github.com/erincatto/box3d), tires, suspension, drivetrain and damage | `physics/` | C17 |
| Referee, multiplayer rooms, leaderboard and the browser game | `worker/` | TypeScript and JavaScript |
| Native client with DirectInput force feedback | `client/` | Rust |
| Circuit designer and terrain checks | `trackgen/` | Python |
| Practice server, local room hub, benchmarks and visual tests | `tools/` | JavaScript |

The deeper specifications live in `docs/`:

| Topic | Documents |
| --- | --- |
| File formats and the WebAssembly interface | [CONTRACTS](docs/CONTRACTS.md) |
| Decisions and security | [DECISIONS](docs/DECISIONS.md), [SECURITY-AUDIT](docs/SECURITY-AUDIT.md) |
| Online racing and hosting | [ONLINE](docs/ONLINE.md), [RELAY](docs/RELAY.md), [SCALING](docs/SCALING.md), [QUOTAS](docs/QUOTAS.md) |
| Tires and road | [TIRE-MODEL](docs/TIRE-MODEL.md), [ROAD-SURFACE](docs/ROAD-SURFACE.md) |
| Car and setup | [FORMULA-26](docs/FORMULA-26.md), [SUSPENSION](docs/SUSPENSION.md), [DRIVETRAIN](docs/DRIVETRAIN.md), [SOFTBODY](docs/SOFTBODY.md), [FFB](docs/FFB.md), [SETUP-SENSITIVITY](docs/SETUP-SENSITIVITY.md) |
| Circuits and characters | [TERRAIN](docs/TERRAIN.md), [CHARACTER-MOTION](docs/CHARACTER-MOTION.md) |
| Look | [APEX](docs/APEX.md) |
| Measurements and checks | [PHYSICS-REFERENCES](docs/PHYSICS-REFERENCES.md), [DYNAMICS](docs/DYNAMICS.md), [ENGINE](docs/ENGINE.md), [TRACK-TEST](docs/TRACK-TEST.md), [QUALITY](docs/QUALITY.md), [SIMULATION-CHECKS](docs/SIMULATION-CHECKS.md) |

## License

The project is available under the [MIT License](LICENSE). The bundled fonts have their own licenses in `worker/public/vendor/fonts/`.
