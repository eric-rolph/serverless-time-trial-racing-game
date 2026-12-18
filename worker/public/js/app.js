// Serverless Time Trial — browser client. Same wasm physics, same referee,
// no install. Fixed 400 Hz accumulator + interpolated rendering (uncapped rAF).
import * as THREE from "../vendor/three.module.js";
import { cornerPractice, prepareCorner, checkAttempt, cornerPlan, TurnRecords, stationMetres } from "./corner-practice.js";
import { prepareRecording } from "./replay-job.js";
import { opportunities, reviewControls, orbitDrag, photoControls } from "./review-controls.js";
import { DistanceTrace, lapGraph } from "./trace.js";
import { describeTrack, practiceOption, sessionPreferences, touchControls, debrief, turnSelector, cornerDebrief, distanceLabel } from "./session.js";
import { gridState, gridCamera, contactPatch, photoCamera, broadcastPlan, filmPass, SHELL_Y } from "./presentation.js";
import { PaceBook, deltaSeconds, referenceAt } from "./pace.js";
import { Sim, STATUS, DT_MS } from "./sim.js";
import { parseTrack, buildTrackMeshes, buildReferenceLine, Minimap, fnv1a64 } from "./track.js";
import { Input, quantize, RIM_LOCK_DEG } from "./input.js";
import { RuntimeBehaviorCollector } from "./behavior.js";
import { buildLapLog, LapInputs, submitLap, fetchLeaderboard, fetchReplay, SessionManager, fmtMs } from "./lap.js";
import * as lapApi from "./lap.js";
import { EngineAudio } from "./audio.js";
import { setupSound } from "./sound-setup.js";
import { buildCar, buildWheel } from "./car.js";
import { loadHeroAssets, loadGisMountain } from "./assets.js";
import { Crumple } from "./crumple.js";
import { buildAmbience } from "./ambience.js";
import { Lighting } from "./lighting.js";
import { graphicsControls } from "./graphics.js";
import { PostProcessPipeline } from "./postprocess.js";
import { RaceEffects } from "./effects.js";
import { RackTrace, TelemetryHUD, driverWheelIndices } from "./telemetry.js";
import { FanatecFFB } from "./ffb.js";
import { CockpitFeel } from "./cockpit-feel.js";
import { GamepadHaptics } from "./haptics.js";
import { addHidDevices, autoReconnectHid, hidDiagnostics, hidDump, hidVirtualPads, registerHidDevice } from "./hid-input.js";

const $ = (id) => document.getElementById(id);
const lerp = (a, b, t) => a + (b - a) * t;
const TIRE_STOPS = [[35, 212], [60, 148], [105, 96], [125, 6]]; // [°C, hue]
function storageGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function storageSet(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}
let statusTimer;
function setStatus(text, cls = "info") {
  clearTimeout(statusTimer);
  $("status").hidden = !text;
  $("statusText").textContent = text;
  $("statusText").className = cls;
  if (!document.body.classList.contains("loading")) {
    statusTimer = setTimeout(() => { $("status").hidden = true; }, cls === "bad" ? 6000 : 2300);
  }
}

// ---------------------------------------------------------------- bootstrap
function loading(stage, text) {
  setStatus(text);
  const steps = $("loadStages").children;
  for (let i = 0; i < steps.length; i++) steps[i].classList.toggle("lit", i < stage);
  // Yield so the browser can paint a milestone before generating the meshes.
  return new Promise(resolve => setTimeout(resolve, 18));
}
setStatus("Loading simulation and circuit…");
// Backstop: any unhandled async failure surfaces on the status line instead of
// dying silently in the console.
addEventListener("unhandledrejection", (e) => {
  setStatus(`failed to load: ${e.reason?.message ?? e.reason} — reload to retry`, "bad");
});
let sim, trackBuf, track, practice, wet = false, selectedCircuit = "current";
const circuitStyles = { club: "Club", current: "National", gp: "Grand Prix" };
async function practiceCircuit(id) {
  const url = id === "current" ? "/api/track/current" : "/api/practice/" + id;
  const res = await fetch(url);
  if (!res.ok || res.headers.get("X-Apex-Practice") !== "1") throw new Error("Practice circuit unavailable");
  return res.arrayBuffer();
}
const heroAssetsPromise = loadHeroAssets();
try {
  const [simLoaded, trackResp] = await Promise.all([Sim.load(), fetch("/api/track/current")]);
  // sim.wasm response .ok is checked inside Sim.load(); mirror it for the track.
  if (!trackResp.ok) throw new Error(`track fetch failed: ${trackResp.status}`);
  practice = trackResp.headers.get("X-Apex-Practice") === "1";
  sim = simLoaded;
  const layout = new URLSearchParams(location.search).get("layout");
  if (practice && Object.hasOwn(circuitStyles, layout)) selectedCircuit = layout;
  trackBuf = selectedCircuit === "current" ? await trackResp.arrayBuffer() : await practiceCircuit(selectedCircuit);
  track = parseTrack(trackBuf);
  wet = practice && new URLSearchParams(location.search).get("surface") === "wet";
  sim.loadTrack(new Uint8Array(trackBuf), wet);
} catch (err) {
  setStatus(`failed to load: ${err.message} — reload to retry`, "bad");
  throw err; // halt the module — nothing below can run without physics + track
}
const trackHash = fnv1a64(track.bytes);
const trackHashHex = trackHash.toString(16).padStart(16, "0");
const gisSite = trackHash === 0x1af3d34e95b4c727n ? "eifel"
  : trackHash === 0xa536a86bb2ea2e20n ? "moab" : "alpine";
const gisPromise = loadGisMountain(gisSite);

$("name").value = storageGet("sttr-name") ?? "";
$("name").addEventListener("change", () => storageSet("sttr-name", $("name").value));
$("name").addEventListener("keydown", (e) => { if (e.key === "Enter") e.target.blur(); });

// ---------------------------------------------------------------- three.js
const resolution = $("resolution");
const storedScale = Number(storageGet("sttr-resolution"));
if (storedScale >= 50 && storedScale <= 150) resolution.value = storedScale;
const pixelRatio = () => Math.min(devicePixelRatio, 2) * Number(resolution.value) / 100;
$("scaleText").textContent = resolution.value + "%";
resolution.oninput = () => { $("scaleText").textContent = resolution.value + "%"; };
resolution.onchange = () => {
  storageSet("sttr-resolution", resolution.value);
  resize();
};
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas: $("gl"), antialias: true });
} catch (err) {
  setStatus("WebGL 2 is unavailable. Enable hardware acceleration and reload the game.", "bad");
  throw err;
}
renderer.setPixelRatio(pixelRatio());
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1; // per-condition, driven by Lighting.update
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap; // single 2048² map (Lighting)
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0e1420); // Lighting owns bg/fog from frame 0
scene.fog = new THREE.Fog(0x0e1420, 150, 480);
const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 2400);

await loading(1, "Laying the track surface…");
const trackGroup = buildTrackMeshes(track);
scene.add(trackGroup);
// Trackside dressing — trees, tire barriers, gantry, brake boards — all
// seeded from the track hash so placement is deterministic per track.
await loading(2, "Building the paddock and landscape…");
const [heroAssets, gisMountain] = await Promise.all([heroAssetsPromise, gisPromise]);
const ambience = buildAmbience(track, trackHash, { ...heroAssets, gis: gisMountain });
scene.add(ambience);

await loading(3, "Preparing the AR-01…");
const car = buildCar(0xed3b31, 1, false, true, heroAssets); // deformable body for crash denting
scene.add(car);
// Cosmetic crash deformation (SOFTBODY.md Phase 1). Only the player car owns a
// Crumple; the ghost keeps its own pristine geometries and gets none.
const crumple = new Crumple(car);
const ghostCar = buildCar(0xbfd9ff, 0.35, true, false, heroAssets); // translucent, with static wheels
ghostCar.visible = false;
scene.add(ghostCar);

const wheelMeshes = [];
for (let i = 0; i < 4; i++) {
  const holder = buildWheel(); // racing slick + rim, posed from physics below
  scene.add(holder);
  wheelMeshes.push(holder);
}
const effects = new RaceEffects(scene);

// APEX lighting core (cosmetic; auto = local clock; L cycles the five
// conditions). Owns sky dome + sun disc, PMREM sky IBL, dynamic wet tarmac,
// shadow-casting key light, hemisphere fill, exposure, and night headlights.
// Constructed AFTER every scene mesh (car, wheels, track, ambience) so its
// one-time shadow cast/receive traversal sees them all.
await loading(4, "Setting up lighting and reflections…");
const lighting = new Lighting(
  scene,
  car,
  ambience.userData.glowMaterials,
  renderer,
  track,
  {
    asphaltMat: trackGroup.userData.asphaltMat,
    grassMat: trackGroup.userData.grassMat,
    kerbMat: trackGroup.userData.kerbMat,
    updateSurface: trackGroup.userData.updateSurface,
  },
);
const updateShadow = contactPatch(scene);
let angle = 0;
const orbit = {yaw:0, pitch:0};
function turnGrid(step) {
  angle = (angle + step + 3) % 3;
  orbit.yaw = orbit.pitch = 0;
}
orbitDrag($("grid"),orbit,()=>!started && !gridBlocked());
lighting.override = "golden";
const postFx = new PostProcessPipeline(renderer, scene, camera);
let postFxEnabled = storageGet("sttr-postfx") !== "false";
let syncTimingBottom = null;

function resize() {
  if (!innerWidth || !innerHeight) return; // mid-layout; the frame guard retries
  const pr = pixelRatio();
  renderer.setPixelRatio(pr); // scaling can change at runtime
  renderer.setSize(innerWidth, innerHeight, false);
  postFx.setSize(innerWidth, innerHeight, pr);
  camera.aspect = innerWidth / innerHeight; // aspect-native: 32:9 just works
  camera.updateProjectionMatrix();
  syncTimingBottom?.();
}
addEventListener("resize", resize);
resize();
// Boot-order guard: if the page loads while the window reports 0×0 (laptop
// display-scaling reflow, restored/background windows), the buffer is created
// empty and no resize event ever arrives — nothing renders, "can't see the
// car". Verify the buffer against the live viewport every frame; cheap, and
// it also catches devicePixelRatio changes (zoom, moving between monitors).
function ensureCanvasSize() {
  const pr = pixelRatio();
  const cv = renderer.domElement;
  if (cv.width !== Math.floor(innerWidth * pr) || cv.height !== Math.floor(innerHeight * pr)) resize();
}

// ---------------------------------------------------------------- ghost (PB)
// Different handling builds must never share records or stale sectors.
const eventKey = `${trackHashHex}-${Sim.build}${wet ? "-wet" : ""}`;
const BEST_KEY = `sttr-best-${eventKey}`;
const SECT_KEY = `sttr-sectors-${eventKey}`;
let ghostSim = null;
let ghost = null; // {lapTicks, ticks: DataView-able bytes, progress: Float32Array}
let ghostIdx = 0;
let ghostPrev = null;
let ghostCurr = null;
const pace = new PaceBook(BEST_KEY, trackBuf, practice, wet);
await pace.restore(trackHash);

/** Replay viewer: download a leaderboard lap and race it as the ghost. */
async function raceReplay(entry, rank = null) {
  const request = ++replayId;
  try {
    setStatus(`downloading ${entry.name}'s lap…`);
    const buf = await fetchReplay(entry.pubkey.slice(0, 16));
    const rival = await pace.replay(buf, trackHash);
    if (request !== replayId || started) return;
    sessionGhost = rival;
    sessionGhostName = entry.name;
    sessionGhostRank = rank;
    sessionGhostPubkey = entry.pubkey;
    syncOptions();
    await resetRun({ countdownMs: 3000 });
    setStatus(`racing ${entry.name}'s ${fmtMs(entry.ms)} lap — beat the ghost! (R restarts, ghost stays)`, "ok");
  } catch (err) {
    if (request === replayId) setStatus(`replay: ${err.message}`, "bad");
  }
}

// ---------------------------------------------------------------- game state
const input = new Input();
const behavior = new RuntimeBehaviorCollector();
input.onBehaviorKey = (code, down, isTrusted, atMs) => behavior.recordKeyEvent(code, down, isTrusted, atMs);
let sessionStatusEl = null;
function renderSessionStatus() {
  if (!sessionStatusEl) return;
  if (practice) {
    sessionStatusEl.hidden = true;
    return;
  }
  sessionStatusEl.hidden = false;
  const st = sessionMgr.state;
  if (st === "ready") {
    sessionStatusEl.textContent = "Live verification ready";
    sessionStatusEl.className = "sessionStatus ready";
  } else if (st === "pending") {
    sessionStatusEl.textContent = "Connecting verification…";
    sessionStatusEl.className = "sessionStatus pending";
  } else {
    sessionStatusEl.textContent = "Offline · local ghost only";
    sessionStatusEl.className = "sessionStatus offline";
  }
}
const sessionMgr = new SessionManager({
  onStateChange: () => {
    if (sessionMgr.current?.sid) behavior.setSessionId(sessionMgr.current.sid);
    renderSessionStatus();
  },
});
if (!practice) sessionMgr.refresh();
input.setVirtualPads(hidVirtualPads);
input.attachSim(sim); // auto-gearbox reads sim.rpm()/sim.gear() thresholds (DRIVETRAIN §6)
// Reopen previously-granted WebHID input devices (permission persists).
autoReconnectHid().then((n) => {
  if (n) $("calMsg").textContent = `${n} WebHID device(s) reconnected — bindings ready`;
});
const minimap = new Minimap($("minimap"), track);
const telemetry = new TelemetryHUD($("telemetryCanvas"));
const audio = new EngineAudio();
const cockpitFeel = new CockpitFeel();
const haptics = new GamepadHaptics();

// Tire glyph: the four wheel rects of the car schematic, order FL FR RL RR.
const TIRE_LABELS = ["FL", "FR", "RL", "RR"];
const tireEls = ["fl", "fr", "rl", "rr"].map((p) => document.querySelector(`#tireTemps .wheel.${p}`));
/** Continuous temp → color scale: cold blue → operating-window green →
 *  overheated red (hue interpolated between anchor stops). */
function tireColor(t) {
  if (t <= TIRE_STOPS[0][0]) return `hsl(${TIRE_STOPS[0][1]} 62% 56%)`;
  for (let i = 1; i < TIRE_STOPS.length; i++) {
    if (t <= TIRE_STOPS[i][0]) {
      const a = TIRE_STOPS[i - 1][0], ha = TIRE_STOPS[i - 1][1];
      const b = TIRE_STOPS[i][0], hb = TIRE_STOPS[i][1];
      return `hsl(${Math.round(ha + ((hb - ha) * (t - a)) / (b - a))} 62% 56%)`;
    }
  }
  return `hsl(${TIRE_STOPS[TIRE_STOPS.length - 1][1]} 62% 56%)`;
}
// Drivetrain HUD (ABI 1.4) + cached per-frame HUD DOM refs (zero getElementById churn).
const gearEl = $("gear"), shiftModeEl = $("shiftMode"), rpmBarEl = $("rpmBar"), rpmFillEl = $("rpmFill");
const lapTimeEl = $("lapTime"), speedEl = $("speed"), sectorIdEl = $("sectorId"), sectorNoteEl = $("sectorNote");
const cornerCueEl = $("cornerCue"), cueNameEl = $("cueName"), cueDistanceEl = $("cueDistance");
const cueActionEl = $("cueAction"), cueSpeedEl = $("cueSpeed"), revsEl = $("revs");
const brakingEl = $("braking"), gasEl = $("gas"), refBrakeEl = $("refBrake"), refGasEl = $("refGas");
const bestValEl = $("bestVal"), lastValEl = $("lastVal"), raceEl = $("race");
const contactForcesEl = $("contactForces"), tireTempsEl = $("tireTemps"), damageEl = $("damage");
const deltaEl = $("delta"), deltaBarEl = $("deltaBar"), deltaBarFillEl = $("deltaBarFill");
const flagFineEl = $("flagFine"), flagTcEl = $("flagTc"), flagAbsEl = $("flagAbs");
const flagStabEl = $("flagStab"), flagLockEl = $("flagLock"), timingEl = $("timing");
const drivingLineEl = $("drivingLine"), showGhostEl = $("showGhost"), cameraLockEl = $("cameraLock");
const cockpitFovEl = $("cockpitFov"), virtualWheelEl = $("virtualWheel"), turnCuesEl = $("turnCues");
const horizonLockEl = $("horizonLock"), headMotionEl = $("headMotion");
const mFfbEl = $("mFfb"), ffbPeakEl = $("ffbPeak"), ffbClipEl = $("ffbClip"), mSteerEl = $("mSteer");
const rimAngleEl = $("rimAngle"), brakePctEl = $("brakePct"), mThrottleEl = $("mThrottle");
const mBrakeEl = $("mBrake"), mHandbrakeEl = $("mHandbrake"), gpNameEl = $("gpName");
const hidDiagEl = $("hidDiag"), bindingsEl = $("bindings");

const SHIFT_LIGHT_RPM = 7200; // cyan pulse threshold (DRIVETRAIN.md §6); redline (fuel cut) is 7500
const RPM_BAR_MAX = 8000;     // bar full scale — the redline tick sits at 7500/8000 = 93.75% (CSS)
let drivetrainHudOn = false;
/** AUTO/MANUAL per the shift-mode contract (DRIVETRAIN.md §6.6): prefer the
 *  input module's live `.shiftMode` ("auto"|"manual") when it exposes one,
 *  else the persisted localStorage key "sttr-shift-mode" that the input side
 *  keeps in sync. A missing key means "auto" — the spec's default-ON. */
const shiftModeLabel = () =>
  (input.shiftMode ?? storageGet("sttr-shift-mode") ?? "auto") === "manual" ? "MANUAL" : "AUTO";

const fellOffY = Math.min(...track.center.map((c) => c[1])) - 25;
let prev = gridState(sim);
let curr = prev;
const ticks = new LapInputs(pace.limit);
const rackTrace = new RackTrace(pace.limit);
const command = {};
let lapTrace = new DistanceTrace();
let frozen = false;
let invalid = false;
let acc = 0;
let last = performance.now();
let bestMs = pace.bestMs;
let lastMs = null;
let inputOverride = null; // test hook: (state) => RawInput
let runTainted = false;   // true if inputOverride or external debug advance touched this run
let debugHidRegistered = false; // true if debug __sttr.registerHidDevice was called
let countdownMs = 0; // > 0 → standing start in progress
let referenceLine = null;
let drill = null;
let started = false; // live grid until Drive / Enter / throttle
let countdownHideTimer = 0; // pending auto-hide for the #countdown overlay
let countdownBeepN = 0; // last countdown integer beeped (0 = none yet this run)
// Camera seats (APEX "pick your seat"): C cycles chase → cockpit → bumper → TV.
const CAMERA_SEATS = ["chase", "cockpit", "bumper", "tv"];
let cameraMode = "chase";
let snapCamera = true;
let ffb = null;
let lastThrottle = 0;
let lastBrake = 0;
let lastSteer = 0;
let lastRackNm = 0;
let lastOffTrack = false;
let lastInputSource = "keyboard";
let goLightUntil = 0;
let sectorTicks = []; // ticks at S1/S2/S3 boundaries this run
let prevCpMask = 0;
let rolloverTicks = 0;
let sessionGhost = null; // downloaded leaderboard lap (replay viewer)
let sessionGhostName = null;
let sessionGhostRank = null; // leaderboard rank of the downloaded lap (1 = P1)
let sessionGhostPubkey = null; // pubkey of armed leaderboard rival ghost

/** Text overlay in the reused #countdown element — client theater only (never
 *  touches the sim, the input quantiser, or the lap log). Big countdown type
 *  by default; inline color/fontSize override per message, cleared on the next
 *  resetRun. hideAfterMs > 0 auto-hides. Unboxed, per APEX. */
function showOverlay(text, { color = "", fontSize = "", hideAfterMs = 0 } = {}) {
  const el = $("countdown");
  clearTimeout(countdownHideTimer);
  el.classList.remove("launch");
  el.textContent = text;
  el.style.color = color;
  el.style.fontSize = fontSize;
  el.style.display = "block";
  if (hideAfterMs) countdownHideTimer = setTimeout(() => (el.style.display = "none"), hideAfterMs);
}

async function resetRun({ countdownMs: startCountdownMs = 400, grid = false, exercise = null } = {}) {
  ffb?.release();
  if (!grid) {
    ffb?.resetStats();
    rackTrace.clear();
  }
  drill = exercise;
  document.body.classList.toggle("drilling", !!drill);
  $("again").textContent = drill ? "Retry turn" : "Restart lap";
  const currentRun = ++runId;
  replayId++;
  if (menu.open) menu.close();
  $("result").replaceChildren();
  document.activeElement?.blur();
  document.body.classList.remove("cleanView");
  document.body.classList.toggle("racing", !grid);
  camera.clearViewOffset();
  started = !grid;
  loadingGhost = false;
  snapLens = true;
  input.resetSmoothing();
  lastThrottle = 0;
  $("countdown").style.display = "none";
  setStatus("");
  $("lapLabel").textContent = drill ? "Corner practice" : "Lap time";
  if (!drill) sim.reset();
  prev = curr = drill && drill.start ? sim.state() : gridState(sim);
  if (drill) drill.previous = curr.lapProgress;
  crumple.reset(); // restore the player car to pristine (undented)
  effects.reset();
  cockpitFeel.reset();
  haptics.stop();
  telemetry.resetLap(curr);
  lastBrake = 0;
  lastSteer = 0;
  lastRackNm = 0;
  lastOffTrack = false;
  snapCamera = true;
  goLightUntil = 0;
  ambience.userData.setStartLights?.(0, false);
  impactCooldown = 0;
  prevDamage = sim.damage(0) ?? 0;  // warm starts can include earlier impacts
  ticks.clear();
  runTainted = !!inputOverride || debugHidRegistered;
  sessionMgr.clearLap();
  behavior.reset(!grid && !exercise && !practice ? sessionMgr.current?.sid : undefined);
  lapTrace = new DistanceTrace();
  frozen = false;
  invalid = false;
  acc = 0;
  sectorTicks = [];
  prevCpMask = 0;
  deltaEl.textContent = "";
  deltaBarEl.style.display = "none";
  renderSectors([]);
  // Countdown length is client theater: the lap starts at tick 0 from rest
  // either way (no ticks are stepped or logged until it hits zero). Restarts
  // get one beat (400 ms → "1", GO); only the first run gets the full 3-2-1.
  countdownMs = grid ? 0 : startCountdownMs;
  countdownBeepN = 0; // re-arm the per-integer countdown beeps
  clearTimeout(countdownHideTimer);
  $("countdown").classList.remove("launch");
  $("countdown").style.color = "";
  $("countdown").style.fontSize = "";

  rolloverTicks = 0;
  ghost = grid ? null : drill?.recording ?? sessionGhost ?? pace.best;
  if (referenceLine) {
    scene.remove(referenceLine);
    referenceLine.geometry.dispose();
    referenceLine.material.dispose();
    referenceLine = null;
  }
  if (ghost) {
    referenceLine = buildReferenceLine(track, ghost.graph, drill?.target ?? 1);
    scene.add(referenceLine);
  }
  ghostCar.visible = false;
  ghostIdx = 0;
  if (drill) {
    ghostIdx = drill.start;
    $("deltaLabel").textContent = "vs reference";
    syncTimingBottom?.();
    return;
  }
  // Competitive runs wait briefly (<= 1200 ms) if /api/session is still in flight
  // so the token is minted before tick 0 rather than missing or arriving mid-lap.
  if (!grid && !practice) {
    const pendingSession = sessionMgr.refresh();
    if (sessionMgr.state !== "ready") {
      loadingGhost = true;
      try {
        await Promise.race([pendingSession, new Promise((r) => setTimeout(r, 1200))]);
      } finally {
        if (currentRun === runId) loadingGhost = false;
      }
      if (currentRun !== runId) return;
      behavior.reset(sessionMgr.current?.sid);
    }
  }
  if (ghost) {
    if (!ghostSim) {
      loadingGhost = true;
      try {
        const replay = await Sim.instantiate();
        if (currentRun !== runId) return;
        replay.loadTrack(new Uint8Array(trackBuf), wet);
        ghostSim = replay;
      } finally {
        if (currentRun === runId) loadingGhost = false;
      }
    }
    ghostSim.reset();
    ghostPrev = ghostCurr = gridState(ghostSim);
    ghostCar.visible = showGhostEl.checked;
  } else {
    ghostCar.visible = false;
  }
  // Annotate what the hero delta compares against (ghost identity):
  // leaderboard ghost → "vs P1 name" (session-best reference, purple when
  // ahead); own PB ghost → "vs best lap" (green when ahead).
  $("deltaLabel").textContent = ghost
    ? (sessionGhostName ? (sessionGhostRank ? `vs P${sessionGhostRank} ${sessionGhostName}` : `vs ${sessionGhostName}`) : "vs best lap")
    : "";
  syncTimingBottom?.();
}
function safeReset(opts) {
  return resetRun(opts).catch((err) => setStatus(`reset failed: ${err?.message ?? err}`, "bad"));
}

// Session controls. Only deliberate driving input launches a lap. Opening a
// dialog freezes the accumulator without adding blank ticks to a recording.
const menu = $("menu"), config = $("config");
const lightNames = { golden: "Golden hour", midday: "Midday", overcast: "Overcast", wet: "Rain", night: "Night", auto: "Local time" };
const turnsDialog = $("turnsDialog");
const gridBlocked = () => turnsDialog.open || $("circuits").open || config.open || menu.open || !$("board").hidden || document.activeElement === $("name");
let padReady = false;
let runId = 0;
let replayId = 0;
let loadingGhost = false;
let hold = false;
let graphicsLost = false;
const running = () => !hold && !loadingGhost;
const speedUnit = document.querySelector(".unit");
let syncArmedBoardRow = null;
function syncOptions() {
  $("envTag").textContent = lightNames[lighting.override ?? "auto"];
  $("camTag").textContent = cameraMode === "tv" ? "Trackside" : cameraMode[0].toUpperCase() + cameraMode.slice(1);
  $("gearTag").textContent = input.gearAuto ? "Automatic" : "Manual";
  document.body.classList.toggle("gear-auto", input.gearAuto);
  $("gridBest").textContent = bestMs == null ? "—" : fmtMs(bestMs);
  const hasRival = Boolean(sessionGhost && sessionGhostName);
  $("rivalLine").hidden = !hasRival;
  if (hasRival) {
    $("rivalName").textContent = sessionGhostRank ? `P${sessionGhostRank} ${sessionGhostName}` : sessionGhostName;
  }
  $("ownGhost").hidden = !sessionGhost;
  $("watchBest").hidden = $("watchRecord").hidden = !pace.best;
  $("speaker").setAttribute("href", audio.muted ? "#muted" : "#sound");
  $("mute").setAttribute("aria-label", audio.muted ? "Enable sound" : "Mute sound");
  $("mute").setAttribute("aria-pressed", String(audio.muted));
  syncArmedBoardRow?.();
}
function boardView(visible) {
  $("board").hidden = !visible;
  $("event").hidden = visible;
  $("boardTab").setAttribute("aria-pressed", String(visible));
  $("trialTab").setAttribute("aria-pressed", String(!visible));
}
function cycleCamera() {
  cameraMode = CAMERA_SEATS[(CAMERA_SEATS.indexOf(cameraMode) + 1) % CAMERA_SEATS.length];
  if (!viewer) storageSet("sttr-seat", cameraMode);
  snapCamera = true;
  cockpitFeel.reset();
  syncOptions();
  snapLens = true;
  if (started && !viewer) setStatus("Camera · " + $("camTag").textContent);
}
function cycleLight() {
  if (wet) return setStatus("Rain session · Select Dry on the grid to change lighting");
  lighting.cycle();
  if (lighting.override === "wet") lighting.cycle();
  storageSet("sttr-condition", lighting.override ?? "auto");
  syncOptions();
  if (started) setStatus("Lighting · " + $("envTag").textContent);
}
const toggleSound = setupSound(audio, () => cameraMode, syncOptions);
function mute() {
  audio.start();
  toggleSound();
  setStatus(audio.muted ? "Sound off" : "Sound on");
}
function toggleTelemetry() {
  $("showTelemetry").checked = telemetry.toggle();
  storageSet("sttr-telemetry", String(telemetry.visible));
  setStatus(telemetry.visible ? "Telemetry on" : "Telemetry off");
}
// Keep instruments compact on a first run. Recording continues even when
// the detailed tire and control plots are hidden.
if (storageGet("sttr-telemetry") !== "true") telemetry.toggle();
$("showTelemetry").checked = telemetry.visible;
$("showTelemetry").onchange = toggleTelemetry;
function holdSession() {
  hold = true;
  behavior.onPauseStart(performance.now());
  input.releaseControls();
  ffb?.neutral();
  haptics.stop();
  if (audio.ctx?.state === "running") audio.ctx.suspend().catch(() => {});
}
function releaseSession() {
  // A dialog's close event can arrive after the next dialog has opened.
  // Never re-arm steering torque or advance the car underneath a pause.
  if (config.open || menu.open || turnsDialog.open || $("circuits").open) return;
  hold = false;
  last = performance.now();
  behavior.onPauseEnd(last);
  // holdSession already cleared held keys. Dialog close fires asynchronously,
  // so a new press after dismissal can already be waiting for the next tick.
  input.resetSmoothing();
  if (started) audio.start();
  padReady = false;
}
function showSetup() {
  if (config.open) return config.close();
  if (menu.open) return;
  holdSession();
  config.showModal();
  const {seconds,scale} = rackTrace.plot($("rackTrace"));
  $("saveRack").disabled = !rackTrace.length;
  $("rackSummary").textContent = rackTrace.length
    ? "Last " + seconds.toFixed(2) + " s · Scale ±" + scale.toFixed(1) + " N·m · Raw peak " +
      rackTrace.peak.toFixed(1) + " N·m · Before gain"
    : "Drive to record simulated steering torque. A wheel connection is optional.";
}
config.addEventListener("close", releaseSession);
function showMenu(reason = "Paused", message = "") {
  if (config.open || menu.open || !started) return;
  holdSession();
  document.body.classList.remove("cleanView");
  $("resume").hidden = frozen;
  $("watchLast").hidden = true;
  $("advanceTurn").hidden = true;
  $("openTurns").hidden = !practice || !guide.turns.length || (!drill && !frozen && !invalid);
  $("export").hidden = !!drill || !telemetry.lastCompletedRows.length && !telemetry.lapRows.length;
  $("verdict").textContent = reason;
  $("pauseContext").textContent = sessionContext;
  $("sessionClock").hidden = frozen;
  $("sessionClock").querySelector("span").textContent = drill
    ? "Turn " + drill.number : "Sector " + Math.min(sectorCount,sectorTicks.length+1) + " / " + sectorCount;
  $("sessionClock").querySelector("time").textContent = fmtMs(Math.round(ticks.length * DT_MS));
  $("result").replaceChildren();
  $("response").textContent = message;
  $("response").className = "";
  $("response").title = "";
  menu.showModal();
}
function leaveTrack() {
  replayId++;
  safeReset({ grid: true });
  boardView(false);
  syncOptions();
}
function startFirstRun() {
  if (graphicsLost || started || config.open || menu.open) return;
  audio.start();
  safeReset({ countdownMs: 3000 });
}
$("boardTab").onclick = () => boardView(true);
$("trialTab").onclick = () => boardView(false);
function clearRivalGhost() {
  replayId++;
  sessionGhost = sessionGhostName = sessionGhostRank = sessionGhostPubkey = null;
  boardView(false);
  syncOptions();
}
$("ownGhost").onclick = clearRivalGhost;
$("clearRival").onclick = clearRivalGhost;
for (const btn of document.querySelectorAll("#quickBar button")) {
  btn.addEventListener("click", () => btn.blur());
}
$("prev").onclick = () => { turnGrid(-1); };
$("nextAngle").onclick = () => { turnGrid(1); };
$("btnCam").onclick = $("raceCam").onclick = cycleCamera;
$("btnLight").onclick = cycleLight;
$("btnSetup").onclick = showSetup;
$("btnShift").onclick = () => input.setGearMode(!input.gearAuto);
input.onGearMode = msg => { syncOptions(); if (started) setStatus(msg); };
$("mute").onclick = mute;
$("drive").onclick = startFirstRun;
$("pause").onclick = () => showMenu();
$("restart").onclick = $("again").onclick = restartSession;
$("resume").onclick = () => menu.close();
$("returnGrid").onclick = leaveTrack;
$("export").onclick = () => telemetry.exportCSV(trackHashHex);
$("dismiss").onclick = $("closeConfig").onclick = () => config.close();
menu.addEventListener("cancel", e => {
  if (graphicsLost) return e.preventDefault();
  if (frozen) { e.preventDefault(); leaveTrack(); }
});
menu.addEventListener("close", () => { if (!viewer && !preparing) releaseSession(); });
addEventListener("blur", () => {
  behavior.onFocusLoss();
  input.releaseControls();
  haptics.stop();
  if (viewer) viewer.recording.tape.playing = false;
  else if (started && !frozen) showMenu();
});
addEventListener("pagehide", () => { ffb?.neutral(); haptics.stop(); });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    behavior.onFocusLoss();
    ffb?.release();
    haptics.stop();
    audio.ctx?.suspend?.().catch(() => {});
    if (started && !frozen && !viewer) showMenu();
  } else if ((viewer && !config.open) || (!hold && started)) {
    audio.start();
  }
});
const toggleView = () => document.body.classList.toggle("cleanView");
$("cleanReplay").onclick = toggleView;
$("gl").addEventListener("pointerdown", () => document.body.classList.remove("cleanView"));
addEventListener("keydown", e => {
  if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
  if (graphicsLost || preparing || turnsDialog.open || $("circuits").open) return;
  if (e.code === "KeyF" && !photo.active && !e.target.closest?.("input,textarea,select,dialog")) return graphics.toggle();
  if (viewer) {
    if (photo.active) return photo.key(e);
    if (e.code === "KeyH") return toggleView();
    if (e.code === "KeyP") return $("takePhoto").click();
    if (e.code === "KeyT") return toggleTelemetry();
    if (e.code === "KeyC") return cycleCamera();
    if (e.code === "KeyL") return cycleLight();
    if (e.code === "KeyM") return mute();
    return controls.key(e);
  }
  if (config.open) {
    if (e.code === "KeyI") config.close();
    return;
  }
  if (menu.open) {
    if (e.code === "KeyR") restartSession();
    if (!drill && e.code === "KeyX") telemetry.exportCSV(trackHashHex);
    return;
  }
  if (e.target.closest?.("input,textarea,select")) return;
  if (e.code === "Escape") {
    if (started) { e.preventDefault(); showMenu(); }
    else boardView(false);
    return;
  }
  if (started && e.code === "KeyH") return toggleView();
  if (started && e.code === "Space" && e.target.closest?.("button")) e.preventDefault();
  if (e.code === "KeyI") return showSetup();
  if (e.code === "KeyC") return cycleCamera();
  if (e.code === "KeyM") return mute();
  if (e.code === "KeyL") return cycleLight();
  if (e.code === "KeyT") return toggleTelemetry();
  if (e.code === "KeyV") {
    $("drivingLine").click();
    return setStatus($("drivingLine").checked ? "Reference line on with a ghost" : "Reference line off");
  }
  if (!drill && e.code === "KeyX") return setStatus(telemetry.exportCSV(trackHashHex) ? "Lap CSV exported" : "Drive a lap to record telemetry");
  if (!started) {
    if (gridBlocked()) return;
    if (e.code === "KeyW" || e.code === "ArrowUp" || (e.code === "Enter" && !e.target.closest?.("button"))) startFirstRun();
  } else {
    audio.start();
    if (e.code === "KeyR") restartSession();
  }
});
const seat = storageGet("sttr-seat");
if (CAMERA_SEATS.includes(seat)) cameraMode = seat;
const light = storageGet("sttr-condition");
if (wet) lighting.override = "wet";
else if (light !== "wet" && Object.hasOwn(lightNames, light)) lighting.override = light === "auto" ? null : light;
if (practice && sim.e.sim_set_wetness) {
  $("btnSurface").hidden = false;
  $("btnSurface").setAttribute("aria-pressed", String(wet));
  $("surfaceTag").textContent = wet ? "Wet" : "Dry";
  $("btnSurface").title = wet ? "Switch to dry practice" : "Switch to wet practice with reduced grip";
  $("btnSurface").onclick = () => {
    const url = new URL(location.href);
    if (wet) url.searchParams.delete("surface");
    else url.searchParams.set("surface", "wet");
    location.assign(url);
  };
  $("btnLight").disabled = wet;
  $("btnLight").title = wet ? "Rain stays on throughout wet practice" : "Cycle lighting (L)";
  $("conditionNote").textContent = wet ? "Wet practice · Less grip on the line, paint and standing water." : "Change track surface on the grid. Dry and wet records are separate.";
}
const guide = describeTrack(track, trackHash, practice);
const sessionContext = [...$("trackName").children].map(node => node.textContent).join(" ") +
  "  ·  " + (wet ? "Wet" : "Dry") + "  ·  " + $("distance").textContent;
const cueAt = practice && guide.turns.length ? cornerPlan(track, guide, wet) : null;
function updateCue(element, label) {
  if (element.textContent !== label) element.textContent = label;
}
const turnRecords = practice ? new TurnRecords(eventKey, guide.turns.length) : null;
$("cueSetting").hidden = !cueAt;
$("drivingLine").checked = practice;
sessionPreferences();
touchControls(input);
syncOptions();
if (practice) {
  $("pickCircuit").hidden = false;
  $("closeCircuits").onclick = () => $("circuits").close();
  $("circuits").addEventListener("close", releaseSession);
  $("pickCircuit").onclick = async () => {
    holdSession();
    $("circuits").showModal();
    const list = $("circuitList");
    if (list.querySelector(".route")) return;
    list.textContent = "Loading circuits…";
    try {
      const rows = await Promise.all(Object.entries(circuitStyles).map(async ([id, style]) => {
        const current = id === selectedCircuit;
        const route = current ? track : parseTrack(await practiceCircuit(id));
        const row = practiceOption(route, fnv1a64(route.bytes), style, current);
        row.onclick = () => {
          if (current) return $("circuits").close();
          const url = new URL(location.href);
          if (id === "current") url.searchParams.delete("layout");
          else url.searchParams.set("layout", id);
          location.assign(url);
        };
        return row;
      }));
      list.replaceChildren(...rows);
    } catch (error) {
      list.textContent = error.message;
    }
  };
  $("sendDiag").hidden = true;
  $("boardTab").textContent = "Records";
  $("ghostHelp").textContent = "Practice laps stay in this browser.";
}

// The replay transport owns its own WASM recording. Live state, telemetry,
// lap timer and race controls stay untouched while the camera reviews a lap.
let viewer = null, preparing = null, lastLog = null;
let lastTimingBottom = -1;
syncTimingBottom = () => {
  if (!started || viewer || !timingEl) return;
  const rect = timingEl.getBoundingClientRect();
  if (!rect.height) return;
  const next = Math.ceil(rect.bottom) + 10;
  if (next !== lastTimingBottom) {
    lastTimingBottom = next;
    raceEl.style.setProperty("--timing-bottom", next + "px");
  }
};
if (typeof ResizeObserver !== "undefined" && timingEl) {
  new ResizeObserver(syncTimingBottom).observe(timingEl);
}
const controls = reviewControls(track, guide, {
  seek() {
    if (!document.hidden) audio.start();
    audio.resetMotion();
    cockpitFeel.reset();
    snapCamera = snapLens = true;
    effects.reset();
    last = performance.now();
  },
  toggle() {
    if (!document.hidden) audio.start();
  },
  camera: cycleCamera,
  race: () => exitReplay(true),
  close: () => exitReplay(false),
});

const photo = photoControls($("gl"), () => {
  snapCamera = snapLens = true;
  last = performance.now();
  controls.reflect();
});
$("takePhoto").onclick = () => { if (viewer) photo.open(viewer.recording,postFxEnabled && postFx.enabled); };

function exitReplay(race) {
  photo.close();
  document.body.classList.remove("cleanView");
  if (!viewer) return;
  const { recording, title, fromMenu, seat, rival } = viewer;
  viewer = null;
  controls.hide();
  document.body.classList.remove("reviewing");
  document.body.classList.toggle("racing", started);
  cameraMode = seat;
  effects.reset();
  cockpitFeel.reset();
  snapCamera = snapLens = true;
  input.releaseControls();
  if (race) {
    const { tape, ...reference } = recording;
    sessionGhost = title === "Personal best" ? null : reference;
    sessionGhostName = sessionGhost ? (rival?.name ?? title) : null;
    sessionGhostRank = sessionGhost ? (rival?.rank ?? null) : null;
    sessionGhostPubkey = sessionGhost ? (rival?.pubkey ?? null) : null;
    boardView(false);
    releaseSession();
    safeReset({ countdownMs: 3000 });
  } else if (fromMenu) {
    holdSession();
    menu.showModal();
  } else {
    releaseSession();
  }
  syncOptions();
}

$("cancelReplay").onclick = () => preparing?.abort();
$("preparing").addEventListener("cancel", e => { e.preventDefault(); preparing?.abort(); });
let guideRecording = null; // One validated tape, scoped to this track, surface and WASM build.
async function watch(source, start = 0, { pick = false, pinned = -1, rival = null } = {}) {
  if (viewer || preparing || config.open) return;
  ++replayId;
  const fromMenu = menu.open;
  const rivalTitle = rival ? (rival.rank ? `P${rival.rank} ${rival.entry.name}` : rival.entry.name) : "Rival lap";
  const title = source === "guide" ? "Guide lap" : source === "best" ? "Personal best" : source === "rival" ? rivalTitle : "Last lap";
  let log = lastLog;
  const task = preparing = new AbortController();
  const signal = task.signal;
  holdSession();
  $("preparingTitle").textContent = source === "guide" ? "Driving guide lap" : source === "rival" ? "Downloading replay" : "Preparing replay";
  $("replayProgress").value = 0;
  $("preparing").showModal();
  try {
    if (source === "rival") {
      log = await fetchReplay(rival.entry.pubkey.slice(0, 16));
      signal.throwIfAborted();
      $("preparingTitle").textContent = "Preparing replay";
    }
    const guideMode = source === "guide";
    const best = source === "best" && pace.best ? {
      ticks:pace.best.ticks, lapTicks:pace.best.lapTicks, finalHash:pace.best.finalHash,
    } : null;
    const recording = (guideMode && guideRecording) || await prepareRecording({
      source: source === "rival" ? "last" : source,
      module: Sim.module, trackBuffer: trackBuf, practice, wet, best,
      log: source === "last" || source === "rival" ? log : null,
    }, progress => {
      if (guideMode && progress >= .5) $("preparingTitle").textContent = "Checking replay";
      $("replayProgress").value = progress;
    }, signal);
    signal.throwIfAborted();
    if (guideMode) guideRecording = recording;
    if (pick) {
      $("preparing").close();
      const near = started ? guide.turns.findIndex(t => t.end >= curr.lapProgress * track.S) : -1;
      showTurns(recording, drill ? drill.number - 1 : near < 0 ? undefined : near);
      return;
    }
    if (turnsDialog.open) turnsDialog.close();
    const rivalMeta = rival ? { name: rival.entry.name, rank: rival.rank ?? null, pubkey: rival.entry.pubkey } : null;
    viewer = { recording, title, fromMenu, seat: cameraMode, rival: rivalMeta };
    $("preparing").close();
    if (fromMenu) menu.close();
    document.body.classList.add("reviewing", "racing");
    camera.clearViewOffset();
    controls.open(recording, title, start, pinned);
    if (document.hidden) recording.tape.playing = false;
    else audio.start();
    setStatus("");
  } catch (err) {
    if (!signal.aborted) {
      if (fromMenu) $("response").textContent = err.message;
      else setStatus(err.message, "bad");
    }
  } finally {
    preparing = null;
    $("preparing").close();
    if (!viewer && !fromMenu) releaseSession();
  }
}
const showTurns = cueAt && turnSelector(track, guide, turnRecords, sessionContext,
  (start, pinned) => watch("guide", start, { pinned }), startCorner);
$("pickTurn").hidden = !showTurns;
$("pickTurn").onclick = $("openTurns").onclick = () => watch("guide", 0, {pick:true});
turnsDialog.addEventListener("close", () => {
  if (!preparing && !viewer) releaseSession();
});
$("advanceTurn").onclick = () => {
  if (drill && !preparing) startCorner(cornerPractice(guide, drill.recording, drill.number % guide.turns.length));
};
$("watchGuide").hidden = !practice;
$("studyCircuit").onclick = $("watchGuide").onclick = () => watch("guide");
$("watchBest").onclick = $("watchRecord").onclick = () => watch("best");
$("watchLast").onclick = () => watch("last");

// Dedicated practice sessions never submit, save a PB or change sector records.
$("practiceTurn").hidden = !practice || !guide.turns.length;
$("practiceTurn").onclick = () => {
  if (!viewer || !practice) return;
  const index = Number($("practiceTurn").dataset.turn);
  startCorner(cornerPractice(guide, viewer.recording, index));
};

async function startCorner(exercise) {
  if (!practice || preparing) return;
  const task = preparing = new AbortController();
  if (viewer) viewer.recording.tape.playing = false;
  const paused = menu.open;
  holdSession();
  $("preparingTitle").textContent = "Setting up turn " + exercise.number;
  $("replayProgress").value = 0;
  $("preparing").showModal();
  try {
    const warmed = await prepareCorner(track, exercise, task.signal, p => { $("replayProgress").value = p; });
    task.signal.throwIfAborted();
    if (viewer) {
      cameraMode = viewer.seat;
      viewer = null;
      controls.hide();
      document.body.classList.remove("reviewing");
    }
    if (turnsDialog.open) turnsDialog.close();
    if (exercise.recording === guideRecording) exercise.best = turnRecords.best[exercise.number-1];
    sim = warmed;
    input.attachSim(sim);
    boardView(false);
    await resetRun({ countdownMs: 3000, exercise });
    $("preparing").close();
    releaseSession();
    syncOptions();
    if (document.hidden || !document.hasFocus()) showMenu();
  } catch (error) {
    if (!task.signal.aborted) {
      if (turnsDialog.open) $("turnNotice").textContent = error.message;
      else if (paused) $("response").textContent = error.message;
      else setStatus(error.message, "bad");
    }
    if (!viewer && !paused && !turnsDialog.open) showMenu();
  } finally {
    preparing = null;
    $("preparing").close();
  }
}

function restartSession() {
  if (drill) startCorner(drill);
  else safeReset();
}

function endCorner(result) {
  frozen = true;
  ffb?.neutral();
  const clean = result === "Complete";
  const target = drill.finish - drill.start;
  const time = ticks.length;
  drill.attempts++;
  const improvement = clean && (drill.best === null || time < drill.best);
  if (improvement) {
    drill.best = time;
    if (drill.recording === guideRecording) turnRecords.record(drill.number-1, time);
  }
  const clock = t => fmtMs(Math.round(t * DT_MS));
  const delta = (time - target) * DT_MS / 1000;
  showMenu("Turn " + drill.number + (clean ? " complete" : " · Retry"),
    clean ? "Practice only. Press R to repeat the same approach." : result + ". Keep all attempts on track.");
  const summary = document.createElement("strong");
  summary.textContent = clean ? clock(time) : "No time";
  const compare = document.createElement("div");
  compare.className = "split";
  const label = document.createElement("span");
  label.textContent = "Reference";
  const ref = document.createElement("span");
  ref.textContent = clock(target);
  const diff = document.createElement("b");
  diff.className = delta <= 0 ? "faster" : "";
  diff.textContent = clean ? (delta > 0 ? "+" : "") + delta.toFixed(3) : "—";
  compare.append(label, ref, diff);
  const best = document.createElement("p");
  best.textContent = "Attempt " + drill.attempts + "   ·   Best " + (drill.best ? clock(drill.best) : "—");
  $("result").append(summary, compare);
  cornerDebrief(drill, speedUnit.textContent);
  if (improvement) best.textContent += " · New best";
  $("result").append(best);
  $("advanceTurn").hidden = !clean || guide.turns.length < 2;
  $("advanceTurn").textContent = "Drive T" + (drill.number % guide.turns.length + 1);
  $("export").hidden = true;
}

// Calibration UI. Keep the previous binding until the driver confirms both stops.
function finishDetection(message) {
  input.calibrating = null;
  $("stopButtons").hidden = true;
  $("calMsg").textContent = message;
}
config.addEventListener("close", () => {
  if (input.calibrating) finishDetection("Detection cancelled. Previous bindings kept.");
});
$("cancelStop").onclick = () => finishDetection("Detection cancelled. Previous bindings kept.");
$("saveStop").onclick = () => {
  const prompt = input.confirmSteeringStop();
  if (prompt) $("calMsg").textContent = prompt;
  if (input.calibrating?.phase === "right") $("saveStop").textContent = "Save right stop";
};
for (const btn of document.querySelectorAll("[data-cal]")) {
  btn.addEventListener("click", () => {
    const ch = btn.dataset.cal;
    if (!input.startCalibration(ch, finishDetection)) {
      return finishDetection("No devices visible. Move each control once and try again.");
    }
    const attempt = input.calibrating;
    $("stopButtons").hidden = ch !== "steer";
    $("saveStop").textContent = "Save left stop";
    $("saveStop").disabled = true;
    $("calMsg").textContent = "Keep the wheel centered and the pedals released…";
    setTimeout(() => {
      if (input.calibrating !== attempt) return;
      $("saveStop").disabled = false;
      $("calMsg").textContent = ch === "steer" ? "Turn fully left, then save the left stop."
        : ch === "brake" ? "Press to your usual maximum braking pressure now."
        : `Apply full ${ch} now.`;
    }, 750);
  });
}
$("clearCal").addEventListener("click", () => {
  input.clearCalibration();
  finishDetection("Bindings cleared. Detect each channel again.");
});
const range = $("wheelRange");
range.value = String(input.steerSettings.range);
function explainRange() {
  const deg = Number(range.value);
  $("rangeHint").textContent = deg === 0 ? "Uses Sensitivity above. Choose your base’s actual rotation to match the AR-01."
    : deg >= 2 * RIM_LOCK_DEG ? "1:1 up to 390° each way. Rotation beyond this has no effect."
    : "Short range scaled to reach full AR-01 lock. Wheel sensitivity is automatic.";
}
explainRange();
range.onchange = () => {
  input.setSteerSettings({ range: Number(range.value) });
  explainRange();
};
for (const key of ["deadZone", "brakeStart", "brakeEnd"]) {
  const el = $(key);
  el.value = input.steerSettings[key] * 100;
  $(key + "Val").value = el.value + "%";
  el.oninput = () => {
    input.setSteerSettings({ [key]: Number(el.value) / 100 });
    $(key + "Val").value = el.value + "%";
  };
}
if ($("brakeCurve")) {
  const bc = $("brakeCurve");
  bc.value = String(input.steerSettings.brakeCurve ?? 1);
  $("brakeCurveVal").value = Number(bc.value).toFixed(1);
  bc.oninput = () => {
    const v = Number(bc.value);
    input.setSteerSettings({ brakeCurve: v });
    $("brakeCurveVal").value = v.toFixed(1);
  };
}
// Wheel and keyboard preferences are independent. Keyboard-only mode leaves
// saved bindings intact and inhibits feedback even for a connected base.
const keyResponse = $("keyResponse");
keyResponse.value = Math.round(input.kbAssist.response * 100);
$("keyResponseVal").value = keyResponse.value + "%";
keyResponse.oninput = () => {
  input.setKbAssist({response: Number(keyResponse.value) / 100});
  $("keyResponseVal").value = keyResponse.value + "%";
};
function syncKeyboardMode() {
  const keys = input.kbAssist.keyboardOnly;
  $("keyboardOnly").checked = keys;
  $("keyFeedback").hidden = !keys;
  $("ffbConnect").disabled = !FanatecFFB.supported() || (keys && !ffb);
  if (keys) ffb?.release();
}
$("keyboardOnly").onchange = () => {
  input.setKbAssist({keyboardOnly: $("keyboardOnly").checked});
  syncKeyboardMode();
};
syncKeyboardMode();

// Steering feel & keyboard driving assists
const kbAssistPairs = [
  ["kbAssist", "enabled"],
  ["kbSpeedSteer", "speedSteer"],
  ["kbStability", "stability"],
  ["kbTraction", "traction"],
  ["kbAbs", "abs"],
];
const syncKbAssistDisabled = () => {
  const on = input.kbAssist.enabled;
  for (const [id] of kbAssistPairs.slice(1)) {
    if ($(id)) $(id).disabled = !on;
  }
};
for (const [id, key] of kbAssistPairs) {
  const el = $(id);
  if (!el) continue;
  el.checked = !!input.kbAssist[key];
  el.addEventListener("change", () => {
    input.setKbAssist({ [key]: el.checked });
    syncKbAssistDisabled();
  });
}
syncKbAssistDisabled();

if ($("postFx")) {
  $("postFx").checked = postFxEnabled;
  $("postFx").addEventListener("change", () => {
    postFxEnabled = $("postFx").checked;
    storageSet("sttr-postfx", String(postFxEnabled));
  });
}

const graphics = graphicsControls(renderer,postFx);
$("steerInvert").checked = input.steerSettings.invert;
$("steerSens").value = input.steerSettings.sensitivity;
$("steerSensVal").textContent = `${input.steerSettings.sensitivity.toFixed(1)}×`;
$("steerInvert").addEventListener("change", () => input.setSteerSettings({ invert: $("steerInvert").checked }));
$("steerSens").addEventListener("input", () => {
  const v = Number($("steerSens").value);
  input.setSteerSettings({ sensitivity: v });
  $("steerSensVal").textContent = `${v.toFixed(1)}×`;
});

$("sendDiag").addEventListener("click", async () => {
  try {
    const payload = {
      ts: new Date().toISOString(),
      ua: navigator.userAgent,
      nativePads: [...(navigator.getGamepads?.() ?? [])]
        .filter((g) => g && g.connected)
        .map((g) => ({ id: g.id, mapping: g.mapping, axes: g.axes.map((a) => +a.toFixed(3)), buttons: g.buttons.length })),
      hid: hidDump(),
      bindings: input.cal,
      lastCalibration: input.lastCalDebug ?? null,
    };
    const r = await fetch("/api/diag", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    let body = null;
    try { body = await r.json(); } catch {}
    if (!r.ok) throw new Error(body?.error || `HTTP ${r.status}`);
    if (!body?.key) throw new Error("unexpected response");
    $("calMsg").textContent = `Diagnostics sent (${body.key})`;
  } catch (err) {
    $("calMsg").textContent = `diag send failed: ${err.message}`;
  }
});
$("addHid").addEventListener("click", async () => {
  try {
    const n = await addHidDevices();
    $("calMsg").textContent = n
      ? `${n} device(s) added via raw HID — now detect each channel`
      : "no device selected";
  } catch (err) {
    $("calMsg").textContent = `WebHID: ${err.message}`;
  }
});

$("saveRack").onclick = () => {
  if (!rackTrace.length) return;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([rackTrace.csv()], {type:"text/csv;charset=utf-8"}));
  link.download = "apex-rack-" + trackHashHex.slice(0,8) + (wet ? "-wet" : "-dry") + ".csv";
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
};

// FFB UI (WebHID, experimental)
navigator.hid?.addEventListener?.("disconnect", event => {
  if (!ffb || ffb.device !== event.device) return;
  const lost = ffb;
  ffb = null;
  lost.stop();
  $("mFfb").value = 0;
  $("ffbConnect").textContent = "Connect wheel";
  $("ffbMsg").textContent = "Wheel disconnected. Reconnect to enable feedback.";
  syncKeyboardMode();
  if (!input.kbAssist.keyboardOnly && started && !viewer && !frozen) showMenu("Paused", "Wheel disconnected.");
});
$("ffbConnect").addEventListener("click", async () => {
  $("ffbConnect").disabled = true;
  try {
    if (ffb) {
      await ffb.stop();
      ffb = null;
      $("mFfb").value = 0;
      $("ffbConnect").textContent = "Connect wheel";
      $("ffbMsg").textContent = "Disconnected";
      return;
    }
    ffb = await FanatecFFB.connect();
    syncForceSettings();
    // Same open connection also feeds the input binder (raw HID axes).
    await registerHidDevice(ffb.device, { allowMock: practice });
    $("ffbConnect").textContent = "Disconnect wheel";
    $("ffbMsg").textContent = `${ffb.device.productName || "Fanatec base"} connected. Check steering under Wheel & pedals.`;
  } catch (err) {
    await ffb?.stop();
    ffb = null;
    $("ffbMsg").textContent = `FFB: ${err.message}`;
  } finally {
    syncKeyboardMode();
  }
});
const FFB_KEY = "sttr-ffb-v1";
function loadForceSettings() {
  let saved = null;
  try { saved = JSON.parse(storageGet(FFB_KEY)); } catch {}
  const gain = Number.isFinite(saved?.gain) && saved.gain >= 0 && saved.gain <= 1.5 ? saved.gain : 0.3;
  const maxNm = Number.isFinite(saved?.maxNm) && saved.maxNm >= 18 && saved.maxNm <= 50 ? Math.round(saved.maxNm) : 18;
  const invert = typeof saved?.invert === "boolean" ? saved.invert : false;
  $("ffbGain").value = String(gain);
  $("ffbScale").value = String(maxNm);
  $("ffbInvert").checked = invert;
}
function syncForceSettings(persist = true) {
  const rawGain = Number($("ffbGain").value);
  const rawMax = Number($("ffbScale").value);
  const gain = Number.isFinite(rawGain) ? Math.max(0, Math.min(1.5, rawGain)) : 0.3;
  const maxNm = Number.isFinite(rawMax) ? Math.max(18, Math.min(50, Math.round(rawMax))) : 18;
  const invert = $("ffbInvert").checked;
  $("gainPct").value = Math.round(100 * gain) + "%";
  $("scaleNm").value = maxNm + " N·m";
  if (persist) storageSet(FFB_KEY, JSON.stringify({ gain, maxNm, invert }));
  if (!ffb) return;
  ffb.gain = gain;
  ffb.maxNm = maxNm;
  ffb.invert = invert;
  ffb.release();
}
loadForceSettings();
syncForceSettings(false);
if (!FanatecFFB.supported()) {
  $("ffbMsg").textContent = "Requires WebHID in Chrome or Edge.";
}
$("ffbZero")?.addEventListener("click", () => {
  $("ffbGain").value = "0";
  syncForceSettings();
  ffb?.neutral();
  if (ffb) $("ffbMsg").textContent = "Force zeroed (gain 0%).";
});
$("ffbGain").addEventListener("input", () => syncForceSettings());
$("ffbScale").addEventListener("input", () => syncForceSettings());
$("ffbInvert").addEventListener("change", () => syncForceSettings());

// ---------------------------------------------------------------- leaderboard
// Full fetched board kept in memory; rendered as top-5 plus a 3-row window
// around the player's own entry (real ranks). Quiet ranked list — the cyan
// accent stays reserved for the record holder's time; P2+ read as
// +gap-to-leader (exact time on hover).
let boardEntries = [];
let medalTargets = null; // { gold, silver, bronze } ms — client-derived from P1
let myKeyHex = null;     // this client's pubkey, lowercase hex (matches entry.pubkey)

// myPubkeyHex ships with lap.js; if an older copy lacks the export, derive the
// same identity locally (same localStorage seed, same vendored ed25519).
const myPubkeyHex = lapApi.myPubkeyHex ?? (async () => {
  const seedHex = storageGet("sttr-ed25519-seed");
  if (!seedHex || !/^[0-9a-f]{64}$/i.test(seedHex)) return null;
  const ed = await import("../vendor/ed25519.js");
  const pub = await ed.getPublicKeyAsync(new Uint8Array(seedHex.match(/../g).map((h) => parseInt(h, 16))));
  return [...pub].map((b) => b.toString(16).padStart(2, "0")).join("");
});

const sanitizeName = (s) => String(s).replace(/[<>&"']/g, "");

/** Player's best lap in ms: this session's, else the stored PB ghost's. */
function playerBestMs() {
  return bestMs;
}

function trustBadge(trust) {
  if (trust === "verified") return `<span class="trust verified" title="Verified live session &amp; telemetry" aria-label="Verified">✓</span>`;
  if (trust === "legacy") return `<span class="trust legacy" title="Legacy client (no live session proof)" aria-label="Legacy client">LEG</span>`;
  if (trust === "flagged") return `<span class="trust flagged" title="Flagged for review" aria-label="Flagged for review">!</span>`;
  return "";
}

/** One board row (i = index into boardEntries; rank = i + 1). */
function boardRow(e, i, isYou) {
  const safeName = sanitizeName(e.name);
  const armed = Boolean(sessionGhost && sessionGhostPubkey && e.pubkey === sessionGhostPubkey);
  const cls = [isYou ? "you" : "", armed ? "armed" : ""].filter(Boolean).join(" ");
  const time = i === 0
    ? `<span class="t accent">${fmtMs(e.ms)}</span>`
    : `<span class="t" title="${fmtMs(e.ms)}">+${((e.ms - boardEntries[0].ms) / 1000).toFixed(3)}</span>`;
  return `<li data-i="${i}"${cls ? ` class="${cls}"` : ""}>` +
    `<span class="rank">${i + 1}</span>${time}<span class="driver"><span class="driverName" title="${safeName}">${safeName}</span>${trustBadge(e.trust)}</span>` +
    `<button class="watchEntry" title="Watch this lap in replay viewer" aria-label="Watch ${safeName}'s replay">Watch</button>` +
    `<button class="race" title="Race this lap as a ghost" aria-label="Race ${safeName}'s ghost">▶</button></li>`;
}

syncArmedBoardRow = () => {
  for (const li of $("entries").querySelectorAll("li[data-i]")) {
    const entry = boardEntries[Number(li.dataset.i)];
    li.classList.toggle("armed", Boolean(entry && sessionGhost && sessionGhostPubkey && entry.pubkey === sessionGhostPubkey));
  }
};

async function refreshBoard(fresh = false) {
  if (practice) {
    $("board").querySelector(".caps").textContent = "Local records";
    resetEl.hidden = true;
    const list = $("entries");
    list.replaceChildren();
    $("recordContext").hidden = false;
    $("recordContext").textContent = sessionContext;
    $("studyCircuit").hidden = !!pace.best;
    $("ghostHelp").textContent = bestMs == null
      ? "Finish a clean lap to save your first ghost on this surface."
      : "Best sectors can come from different laps. Records stay in this browser.";
    function addTime(label, ms) {
      const row = document.createElement("li");
      const value = document.createElement("b");
      value.textContent = ms == null ? "—" : fmtMs(ms);
      row.append(label, value);
      list.append(row);
    }
    addTime("Personal best", bestMs);
    for (let i = 0; i < sectorCount; i++) {
      addTime("Sector " + (i+1), sectorBests[i] ? Math.round(sectorBests[i] * DT_MS) : null);
    }
    if (sectorBests.length) addTime("Optimal lap", Math.round(sectorBests.reduce((a,b)=>a+b,0)*DT_MS));
    return;
  }
  try {
    boardEntries = await fetchLeaderboard({ fresh }); // keep everything the API returns
    if (myKeyHex === null) myKeyHex = await myPubkeyHex().catch(() => null);
    const myIdx = myKeyHex ? boardEntries.findIndex((e) => e.pubkey === myKeyHex) : -1;
    let rows;
    $("ghostHelp").hidden = boardEntries.length === 0;
    if (!boardEntries.length) {
      rows = [`<li class="sub">no laps yet — be first</li>`];
    } else {
      rows = boardEntries.slice(0, 5).map((e, i) => boardRow(e, i, i === myIdx));
      if (myIdx >= 5) {
        // 3-row window around YOU with real ranks; '···' marks a rank gap.
        const from = Math.max(5, myIdx - 1);
        const to = Math.min(boardEntries.length - 1, myIdx + 1);
        if (from > 5) rows.push(`<li class="sub">···</li>`);
        for (let i = from; i <= to; i++) rows.push(boardRow(boardEntries[i], i, i === myIdx));
      } else if (myIdx === -1) {
        // Not in the fetched set: pin an unranked YOU row with the local best.
        const mine = playerBestMs();
        rows.push(`<li class="you"><span class="rank">YOU · —</span><span class="t">${mine !== null ? fmtMs(mine) : "—"}</span></li>`);
      }
    }
    $("entries").innerHTML = rows.join("");
    const p1 = boardEntries[0]?.ms;
    medalTargets = p1
      ? { gold: Math.round(p1 * 1.02), silver: Math.round(p1 * 1.08), bronze: Math.round(p1 * 1.20) }
      : null;
    renderTarget();
  } catch {
    $("entries").innerHTML = `<li class="sub">leaderboard unavailable</li>`;
  }
}
// Row races that ghost; secondary Watch button opens it in the replay viewer.
$("entries").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-i]");
  if (!li) return;
  const idx = Number(li.dataset.i);
  const entry = boardEntries[idx];
  if (!entry) return;
  audio.start();
  if (e.target.closest("button.watchEntry")) {
    watch("rival", 0, { rival: { entry, rank: idx + 1 } });
  } else {
    raceReplay(entry, idx + 1);
  }
});

// Sector small multiples: one thin bar per sector, width proportional to the
// sector's duration (best-known, so proportions are stable lap to lap), fill
// appearing as sectors complete, color = faster/slower than the stored best.
// Exact times live in each bar's title.
const sectorCount = track.checkpoints.length + 1;
let sectorBests = [];
try {
  const saved = JSON.parse(storageGet(SECT_KEY) ?? "[]");
  if (Array.isArray(saved) && saved.length === sectorCount &&
      saved.every(t => Number.isInteger(t) && t > 0 && t < pace.limit)) sectorBests = saved;
} catch { /* Ignore corrupt and pre-fix sector records. */ }
const sectorEls = [];
{
  const wrap = $("sectors");
  for (let i = 0; i < sectorCount; i++) {
    const el = document.createElement("span");
    el.className = "sector";
    wrap.appendChild(el);
    sectorEls.push(el);
  }
}

const signed = (s) => (Math.round(s * 100) === 0 ? "0.00" : `${s > 0 ? "+" : "−"}${Math.abs(s).toFixed(2)}`);

function renderSectors(durations) {
  const best = sectorBests;
  const known = sectorEls.map((_, i) => best[i] ?? durations[i] ?? null);
  const filled = known.filter((k) => k !== null);
  const avg = filled.length ? filled.reduce((a, b) => a + b, 0) / filled.length : 1;
  const widths = known.map((k) => k ?? avg);
  const total = widths.reduce((a, b) => a + b, 0);
  let note = "", noteCls = "";
  for (let i = 0; i < sectorCount; i++) {
    const el = sectorEls[i];
    el.style.flexGrow = (widths[i] / total).toFixed(4);
    if (i < durations.length) {
      const diff = best[i] ? (durations[i] - best[i]) / 400 : null;
      el.className = `sector ${diff === null ? "done" : diff <= 0 ? "faster" : "slower"}`;
      el.title = `S${i + 1} ${fmtMs(Math.round((durations[i] * 1000) / 400))}${diff !== null ? ` (${signed(diff)})` : ""}`;
      if (i === durations.length - 1 && diff !== null) {
        note = `S${i + 1} ${signed(diff)}`;
        noteCls = diff <= 0 ? "faster" : "slower";
      }
    } else {
      el.className = i === durations.length && !drill ? "sector current" : "sector";
      el.title = `S${i + 1}`;
    }
  }
  $("sectorNote").textContent = note;
  $("sectorNote").className = noteCls;
}

// ---------------------------------------------------- goals & board context
// Extra HUD lines are created here (not in index.html markup): all text-only
// and unboxed per APEX, inheriting the #lapInfo / #board type system.

// OPT — theoretical best: the sum of the stored sector bests, shown alongside
// BEST/LAST once a best exists for every sector.
const optWrap = document.createElement("span");
optWrap.style.display = "none";
optWrap.innerHTML = `<span class="lbl" style="margin-left:10px">OPT</span> <span class="val">—</span>`;
$("lapInfo").appendChild(optWrap);
const optVal = optWrap.querySelector(".val");
function updateOpt() {
  const best = sectorBests;
  const full = best.length === sectorCount;
  if (full) optVal.textContent = fmtMs(Math.round((best.reduce((a, b) => a + b, 0) * 1000) / 400));
  optWrap.style.display = full ? "" : "none";
}

// Medal target line under BEST/LAST: the next unachieved tier vs the player's
// best. Targets are client-derived from P1 (gold 102% · silver 108% ·
// bronze 120%, ms-rounded in refreshBoard).
const targetEl = document.createElement("div");
$("lapInfo").appendChild(targetEl);
const fmtTenths = (ms) => {
  const t = Math.round(ms / 100); // tenths, rounded before splitting
  const m = Math.floor(t / 600), s = (t % 600) / 10;
  return `${m}:${s < 10 ? "0" : ""}${s.toFixed(1)}`;
};
/** Tier a lap of `ms` earns against the current targets, or null. */
function earnedTier(ms) {
  if (!medalTargets || ms === null) return null;
  if (ms <= medalTargets.gold) return "GOLD";
  if (ms <= medalTargets.silver) return "SILVER";
  if (ms <= medalTargets.bronze) return "BRONZE";
  return null;
}
function renderTarget() {
  if (!medalTargets) {
    targetEl.textContent = "";
    return;
  }
  const best = playerBestMs();
  const next = [["BRONZE", medalTargets.bronze], ["SILVER", medalTargets.silver], ["GOLD", medalTargets.gold]]
    .find(([, ms]) => best === null || best > ms);
  if (!next) { // gold already achieved — nothing left to chase but P1
    targetEl.innerHTML = `<span class="lbl">TARGET · GOLD</span> <span class="val">${fmtTenths(medalTargets.gold)}</span> <span class="lbl">✓</span>`;
    return;
  }
  const gap = best === null ? "" : ` <span class="lbl">(−${((best - next[1]) / 1000).toFixed(1)}s)</span>`;
  targetEl.innerHTML = `<span class="lbl">TARGET · ${next[0]}</span> <span class="val">${fmtTenths(next[1])}</span>${gap}`;
}

// Weekly reset countdown under the board caption. One 60 s interval (created
// once at boot, page-lifetime — no leaks) refreshes the label AND re-polls
// the leaderboard.
const resetEl = document.createElement("div");
resetEl.className = "reset";
document.querySelector("#board .caps").insertAdjacentElement("afterend", resetEl);
sessionStatusEl = document.createElement("div");
sessionStatusEl.id = "sessionStatus";
sessionStatusEl.className = "sessionStatus";
resetEl.insertAdjacentElement("afterend", sessionStatusEl);
renderSessionStatus();
function nextMondayUtc(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7 || 7));
  return d;
}
function updateResetLabel() {
  const left = Math.max(0, nextMondayUtc() - Date.now());
  const dd = Math.floor(left / 86400000);
  const hh = Math.floor((left % 86400000) / 3600000);
  const mm = Math.floor((left % 3600000) / 60000);
  resetEl.textContent = `resets in ${dd > 0 ? `${dd}d ${hh}h` : hh > 0 ? `${hh}h ${mm}m` : `${Math.max(mm, 1)}m`}`;
}
updateResetLabel();
updateOpt();
refreshBoard();
if (!practice) setInterval(() => { updateResetLabel(); refreshBoard(); sessionMgr.refresh(); }, 60_000);

const REJECTION_DETAIL_MAP = {
  no_session_proof: "Live session proof was missing (offline at lap start) — return to the grid to reconnect and drive a fresh lap.",
  session_expired: "Session expired — start a fresh lap from the grid to reconnect.",
  session_event_mismatch: "Circuit updated — reload the page to load this week's track.",
  session_token_reused: "Session already used — start a fresh lap from the grid.",
  invalid_session_mac: "Session proof invalid — reload and drive a fresh lap.",
  behavior_log_hash_mismatch: "Telemetry did not match lap recording — reload and retry.",
  behavior_bad_signature: "Telemetry signature invalid — reload and retry.",
  behavior_session_mismatch: "Session changed mid-lap — start a fresh lap from the grid.",
  behavior_too_large: "Telemetry proof exceeded size limit — reload and drive a fresh lap.",
  behavior_sig_malformed: "Telemetry signature was malformed — reload and drive a fresh lap.",
  behavior_schema_invalid: "Telemetry proof format was invalid — reload the page to update your client.",
  incomplete_behavior_envelope: "Incomplete telemetry proof — reload and retry.",
  timescale_manipulation: "Unusual clock speed detected — keep the browser tab active while driving.",
  synthetic_dom_events: "Synthetic input events detected — drive with physical keyboard, pad or wheel.",
  synthetic_frame_clock: "Non-standard display clock detected — drive in a standard browser tab.",
  subhuman_key_dwell: "Macro or sub-human key timing detected — disable input macros.",
  telemetry_log_mismatch: "Input telemetry mismatch — reload and drive a fresh lap.",
  replay_clone: "Inputs matched an existing leaderboard lap — drive your own lap.",
  flat_runs: "Steering stayed abnormally flat — drive directly without macros or frozen virtual axes.",
  spline_smooth: "Steering curve looked synthetically smooth — disable steering scripts or smoothing macros.",
  value_grid: "Steering used too few distinct steps — disable macro step tables or re-calibrate your device.",
  no_sensor_noise: "Missing natural steering sensor variation — drive with physical controls instead of scripted input.",
  inhuman_slew: "Instantaneous full-lock steering snaps detected — disable steering macros or scripts.",
  pedal_staircase: "Throttle or brake held in artificial stepped plateaus — disable pedal macros.",
  sync_macro: "Simultaneous steering and pedal snaps detected — disable synchronized input macros.",
  pwm_micro_pulse: "Rapid macro pulsing detected — disable throttle/brake macros.",
  hf_bot_oscillation: "Automated steering oscillation detected — disable steering scripts.",
  shift_bot_spam: "Automated shift spam detected — use standard manual or auto shifting.",
  synthetic_dither: "Synthetic input noise detected — use genuine driver controls.",
  session_clock_impossible: "Lap submitted faster than real time — drive live in one session.",
};

const FLAG_LABELS = {
  no_session_proof: "no live session",
  flat_runs: "flat steering",
  spline_smooth: "smooth steering",
  value_grid: "stepped steering",
  no_sensor_noise: "low sensor variation",
  inhuman_slew: "rapid steering snap",
  pedal_staircase: "stepped pedals",
  sync_macro: "synced snaps",
  pwm_micro_pulse: "rapid pulsing",
  hf_bot_oscillation: "steering oscillation",
  shift_bot_spam: "rapid shifts",
  synthetic_dither: "synthetic noise",
  replay_clone: "similar line",
  timescale_manipulation: "clock drift",
  synthetic_dom_events: "untrusted events",
  synthetic_frame_clock: "irregular frame clock",
  subhuman_key_dwell: "ultra-short key taps",
  telemetry_log_mismatch: "telemetry mismatch",
  session_clock_impossible: "session timing",
};

function formatRejection(reason, detail = "") {
  const d = String(detail || "");
  const tokens = d.split(",").map((t) => t.trim()).filter(Boolean);
  const withGhostNote = (msg) => (/pb ghost/i.test(msg) ? msg : `${msg} Your local PB ghost is still saved.`);
  if (tokens.includes("no_session_proof")) {
    return withGhostNote(`Rejected · ${REJECTION_DETAIL_MAP.no_session_proof}`);
  }
  const matched = tokens.find((t) => Object.hasOwn(REJECTION_DETAIL_MAP, t));
  if (matched) return withGhostNote(`Rejected · ${REJECTION_DETAIL_MAP[matched]}`);
  const reasonMap = {
    track_mismatch: "Circuit updated — reload the page for this week's track.",
    replay_mismatch: "Physics version changed — reload the page to sync the simulator.",
    bad_signature: "Driver key signature failed — reload and try another lap.",
    telemetry_tampered: "Session or telemetry proof failed — reload and drive a fresh lap.",
    session_expired: "Session expired — start a fresh lap from the grid to reconnect.",
    session_token_reused: "Session already used — start a fresh lap from the grid.",
    heuristics_failed: "Input verification flagged anomalous patterns — disable macros/scripts and retry.",
    log_malformed: "Lap recording was incomplete — start a fresh lap from the grid.",
    too_large: "Lap recording exceeded size limit — complete a faster clean lap.",
    internal: "Referee error — your PB ghost is saved locally; try submitting again.",
  };
  if (Object.hasOwn(reasonMap, reason)) return withGhostNote(`Rejected · ${reasonMap[reason]}`);
  return withGhostNote(`Rejected · ${reason || "unknown"}${d ? ` (${d})` : ""}`);
}

async function onLapComplete() {
  frozen = true;
  telemetry.finishLap();
  ffb?.neutral();
  const lapTicks = sim.lapTimeTicks();
  const boundaries = [...sectorTicks, lapTicks];
  const sectors = boundaries.map((t, i) => t - (boundaries[i - 1] ?? 0));
  // Crossing backwards resets the kernel's lap origin. A truncated run
  // would not reproduce the standing start the referee requires.
  if (lapTicks !== ticks.length || sectors.length !== sectorCount || sectors.some(t => t <= 0)) {
    showMenu("Incomplete lap", "Restart from the grid and cross each sector in order.");
    return;
  }
  const lapId = runId;
  const driver = $("name").value.trim() || "anon";
  const log = lastLog = buildLapLog(track.bytes, ticks, sim.stateHash(), lapTicks);
  const activeSession = !practice ? sessionMgr.consume() : null;
  const submissionProof = !practice
    ? { sessionToken: activeSession?.token, behavior: behavior.finalize(log, lapTicks, performance.now()) }
    : null;
  lastMs = Math.round(lapTicks * DT_MS);
  const isPB = bestMs === null || lastMs < bestMs;
  if (isPB) bestMs = lastMs;
  const tier = earnedTier(lastMs);
  const prior = sectorBests;
  renderSectors(sectors);
  sectorBests = sectors.map((t, i) => Math.min(t, prior[i] ?? Infinity));
  storageSet(SECT_KEY, JSON.stringify(sectorBests));
  updateOpt();
  syncOptions();
  showMenu("Lap complete", practice ? "Saving practice lap…" : "Validating lap…");
  debrief(lastMs, isPB, sectors, prior);
  $("watchLast").hidden = false;
  $("result").append(lapGraph(lapTrace, ghost?.graph, sessionGhostName || "Previous best",
    guide, track.checkpoints, speedUnit.textContent));
  if (ghost?.graph) opportunities(lapTrace, ghost.graph, guide, tick => watch("last", tick));
  const report = (message, cls = "", title = "") => {
    if (runId !== lapId) return;
    const el = $("response");
    el.textContent = message;
    el.className = cls;
    el.title = title;
  };
  // Capture timing and log before yielding. A restart or return to the grid
  // during validation must never change the data sent or overwrite a new run.
  const persisted = !isPB || await pace.save(log, trackHash);
  syncOptions();
  if (practice) {
    report(persisted ? (isPB ? "Ghost saved on this device." : "Your faster ghost is still selected.")
      : "Ghost could not be saved to browser storage.", persisted ? "ok" : "warn");
    refreshBoard();
    return;
  }
  if (runTainted) {
    report("Local debug/override run — not submitted to the leaderboard.", "warn");
    refreshBoard();
    return;
  }
  try {
    const result = await submitLap(log, driver, stage => report("Referee · " + stage), submissionProof);
    if (result.status === "accepted") {
      let trustTag = "";
      let trustTitle = "";
      if (result.trust === "verified") {
        trustTag = " · Verified";
      } else if (result.trust === "flagged") {
        const flags = Array.isArray(result.flags) ? result.flags.filter(Boolean) : [];
        if (flags.length) {
          const summary = flags.map((f) => FLAG_LABELS[f] || f.replace(/_/g, " ")).join(", ");
          trustTag = ` · Flagged for review (${summary})`;
          trustTitle = flags.map((f) => (REJECTION_DETAIL_MAP[f] ? `${f} — ${REJECTION_DETAIL_MAP[f]}` : f)).join("\n");
        } else {
          trustTag = " · Flagged for review";
        }
      } else if (result.trust === "legacy") {
        trustTag = " · Legacy (no live session)";
      } else if (submissionProof?.sessionToken) {
        trustTag = " · Verified";
      }
      report(`Accepted · World rank #${result.rank}${tier ? " · " + tier : ""}${trustTag}`,
        result.trust === "flagged" ? "warn" : "ok", trustTitle);
    } else if (result.status === "pending") {
      report("Queued for validation. Check the standings in 30 minutes.", "warn");
    } else {
      report(formatRejection(result.reason, result.detail), "bad", result.detail ? String(result.detail) : "");
    }
  } catch (err) {
    report("Submission failed · " + err.message, "bad");
  }
  refreshBoard(true);
}

// ---------------------------------------------------------------- main loop
const tmpQa = new THREE.Quaternion(), tmpQb = new THREE.Quaternion();
const chaseOffset = new THREE.Vector3();
const _camA = new THREE.Vector3(), _camB = new THREE.Vector3(); // per-frame camera scratch
const _wheelSteer = new Float32Array(4);
const _wheelLocals = [
  new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(),
];
const _carMinimapPos = [0, 0, 0];
const _ghostMinimapPos = [0, 0, 0];
const _effectsParams = {
  state: null, carGroup: car, wheelMeshes, camera, dtSec: 0,
  brake: 0, throttle: 0, gear: 1, offTrack: false, wetness: 0, sim: null, frozen: true,
};
const _carTelParams = {
  renderer, scene, sim: null, wheels: null, wheelSteer: _wheelSteer,
  steerAngle: 0, virtualWheel: true, rimAngle: 0, rpm: 900,
  brake: 0, throttle: 0, speed: 0, gear: 1, wet: false, wetness: 0, timeSec: 0,
  unit: "km/h", cameraMode: "chase", backfire: 0,
};
const _postFxParams = {
  exposure: 1, capture: false, focusDistance: 10, aperture: 0,
  bloomStrength: 0.4, bloomThreshold: 1.05, speedNorm: 0, wetness: 0, timeSec: 0, cockpit: false,
};
let prevPadStart = false, prevPadView = false, prevPadY = false;
function pollGamepadUI() {
  if (config.open || input.kbAssist.keyboardOnly || graphicsLost || preparing || turnsDialog.open || $("circuits").open) {
    prevPadStart = prevPadView = prevPadY = false;
    return;
  }
  const pads = input.gamepads();
  let std = null;
  for (let i = 0; i < pads.length; i++) {
    if (pads[i].mapping === "standard") { std = pads[i]; break; }
  }
  if (!std) {
    prevPadStart = prevPadView = prevPadY = false;
    return;
  }
  const startDown = !!std.buttons[9]?.pressed;
  const viewDown = !!std.buttons[8]?.pressed;
  const yDown = !!std.buttons[3]?.pressed;
  const startEdge = startDown && !prevPadStart;
  const viewEdge = viewDown && !prevPadView;
  const yEdge = yDown && !prevPadY;
  prevPadStart = startDown;
  prevPadView = viewDown;
  prevPadY = yDown;

  if (startEdge) {
    if (viewer) {
      if (photo.active) photo.close();
      else exitReplay(false);
    } else if (menu.open) {
      if (frozen) leaveTrack();
      else menu.close();
    } else if (started) {
      showMenu();
    }
  } else if (viewEdge) {
    if (!viewer && (started || menu.open)) restartSession();
  } else if (yEdge) {
    if (!photo.active && !menu.open) cycleCamera();
  }
}
let snapLens = true;
let fov = 62; // per-seat FOV, smoothed toward its target each frame

const coverage = broadcastPlan(track);

// Crash-deformation trigger (render-only). Two sources, preferring the
// authoritative one:
//
//   • ABI 1.3+ binaries export sim_damage(0) — the kernel's DETERMINISTIC
//     overall crash-damage scalar, the exact value the edge referee recomputes
//     from the input log. We drive the visible crumple SEVERITY from its
//     per-tick increase, so the dent the player sees matches the physics damage
//     that will be scored. Direction still comes from the chassis Δvelocity
//     (which face was struck — purely cosmetic).
//   • Older binaries lack the export → fall back to the self-contained Phase-1
//     Δvelocity trigger below.
//
// Either way this is render-only: it never feeds back into the sim, the input
// quantiser, or the lap log, so determinism/replay are untouched.
const IMPACT_DV = 0.7;         // m/s of horizontal Δv in one tick to count as a hit (fallback)
const IMPACT_SEV_SCALE = 2.4;  // Δv (above threshold) that maps to severity 1 (fallback)
const IMPACT_COOLDOWN = 48;    // ticks to wait before another auto-impact (fallback)
const DAMAGE_SEV_SCALE = 4.0;  // kernel overall-damage Δ (per tick) → crumple severity
const DAMAGE_DELTA_MIN = 1e-4; // ignore float noise; a clean lap reads exactly 0 damage
let impactCooldown = 0;
let prevDamage = 0;            // previous tick's sim_damage(0), for the delta trigger
const _dv = new THREE.Vector3();
const _iq = new THREE.Quaternion();

/** World Δv (prev→curr chassis velocity, horizontal) → normalised car-local
 *  crush direction. Returns the magnitude of the world Δv. */
function localCrushDir(prevS, currS) {
  _dv.set(currS.linVel[0] - prevS.linVel[0], 0, currS.linVel[2] - prevS.linVel[2]);
  const mag = _dv.length();
  if (mag > 1e-4) {
    _iq.set(currS.quat[0], currS.quat[1], currS.quat[2], currS.quat[3]).invert();
    _dv.applyQuaternion(_iq).normalize();
  }
  return mag;
}

/** Dent the player car on impact. Cosmetic only — never feeds back into the sim. */
function detectImpact(prevS, currS) {
  const dmg = sim.damage(0); // authoritative overall damage, or null on old binaries

  if (dmg !== null) {
    // --- authoritative path: severity tracks the deterministic damage delta ---
    const delta = dmg - prevDamage;
    prevDamage = dmg;
    if (delta <= DAMAGE_DELTA_MIN) return; // no new damage this tick
    const severity = Math.min(1.5, delta * DAMAGE_SEV_SCALE);
    if (localCrushDir(prevS, currS) <= 1e-4) {
      // Damage rose without a velocity swing (rare): infer the struck axle from
      // whichever toe component took the hit — nose (−Z) vs tail (+Z).
      const front = sim.damage(2) ?? 0, rear = sim.damage(3) ?? 0;
      _dv.set(0, 0, front >= rear ? -1 : 1);
    }
    crumple.applyImpact(_dv, severity);
    audio.impact(severity); // crunch + body thump scaled to the same severity
    haptics.impact(severity);
    effects.emitImpactSparks(car.position, severity);
    return;
  }

  // --- fallback path (pre-1.3 binaries): Phase-1 Δvelocity trigger ---
  if (impactCooldown > 0) { impactCooldown--; return; }
  const dv = localCrushDir(prevS, currS);
  if (dv < IMPACT_DV) return;
  const severity = Math.min(1.5, (dv - IMPACT_DV) / IMPACT_SEV_SCALE + 0.25);
  crumple.applyImpact(_dv, severity);
  audio.impact(severity); // crunch + body thump scaled to the same severity
  haptics.impact(severity);
  effects.emitImpactSparks(car.position, severity);
  impactCooldown = IMPACT_COOLDOWN;
}

/** Step physics by dtMs of wall time. Extracted from the rAF handler so tests
 *  (and the debug hook below) can pump the sim when rAF is throttled. */
function advance(dtMs, frameEndMs = Infinity) {
  if (graphicsLost || viewer || preparing || !started || !running()) return;
  if (countdownMs > 0) {
    // Skip-on-input: an eager driver cuts the theater short. Pure client-side
    // presentation — the lap still starts at tick 0 from rest.
    let raw;
    if (inputOverride) {
      runTainted = true;
      raw = inputOverride(curr);
    } else {
      raw = input.sample(dtMs / 1000, curr);
    }
    lastInputSource = raw.source ?? "keyboard";
    if (!drill && (raw.throttle >= 0.5 || Math.abs(raw.steer) > 0.5)) countdownMs = Math.min(countdownMs, 1);
    countdownMs -= dtMs;
    const n = Math.ceil(countdownMs / 1000);
    $("countdown").classList.add("launch");
    $("countdown").textContent = countdownMs <= 0 ? "GO" : String(n);
    $("countdown").style.display = "block";
    // Sync the 5 overhead FIA start-gantry LEDs with the countdown sequence
    if (countdownMs > 0) {
      const lit = Math.min(5, Math.max(1, Math.ceil(((3200 - Math.min(3200, countdownMs)) / 3200) * 5)));
      ambience.userData.setStartLights?.(lit, false);
    }
    // Countdown beeps track the DISPLAYED number: one short blip per integer
    // (fast 400 ms restarts get exactly one "1" blip), long high blip on GO.
    if (countdownMs > 0 && n !== countdownBeepN) {
      countdownBeepN = n;
      audio.beep(660, 80);
    }
    if (countdownMs <= 0) {
      audio.beep(880, 300);
      ambience.userData.setStartLights?.(5, true);
      goLightUntil = performance.now() + 1400;
      setStatus("");
      clearTimeout(countdownHideTimer);
      countdownHideTimer = setTimeout(() => ($("countdown").style.display = "none"), 700);
    }
    return;
  }
  if (frozen) return;
  // Recover a dropped render frame without dropping 400 Hz inputs. A long
  // suspension contributes at most 100 ticks, plus any fractional remainder.
  acc += Math.min(250,Math.max(0,dtMs));
  const ticksBefore = ticks.length;
  while (acc >= DT_MS) {
    acc -= DT_MS;
    if (!drill && ticks.length === 0) {
      const activeSession = !practice ? sessionMgr.snapshotForLap() : null;
      behavior.beginLap(activeSession?.sid, performance.now());
    }
    let raw;
    if (inputOverride) {
      runTainted = true;
      raw = inputOverride(curr);
    } else {
      raw = input.sample(DT_MS / 1000, curr, frameEndMs - acc);
    }
    lastThrottle = raw.throttle;
    lastBrake = raw.brake;
    lastInputSource = raw.source ?? "keyboard";
    const q = quantize(raw,command);
    lastSteer = q.steer / 32767;
    const status = sim.step(q.steer, q.throttle, q.brake, q.flags);
    lastOffTrack = (status & STATUS.OFF_TRACK) !== 0;
    ticks.push(q);
    if (!drill) behavior.recordTick(raw.source ?? "keyboard", raw.padTs ?? 0, q.steer);
    prev = curr;
    curr = sim.state();
    const rackNm = sim.ffbTorque();
    lastRackNm = rackNm;
    rackTrace.record(rackNm, curr.speed, q.steer);
    if (ffb && !input.kbAssist.keyboardOnly) {
      const fade = Math.min(1, Math.max(0, (curr.speed - 1.5) / 3));
      const handover = drill ? Math.min(1, ticks.length / 400) : 1;
      ffb.sample(rackNm * fade * handover, DT_MS / 1000);
    }
    telemetry.record(curr, ticks.length, q, sim, ffb, status & STATUS.LAP_COMPLETE);
    lapTrace.record(curr, q.brake / 65535, status & STATUS.LAP_COMPLETE);
    detectImpact(prev, curr); // cosmetic crash denting; no sim coupling

    if (drill) {
      // Consume every drill tick here, including finish crossings. Neither
      // lap validation nor the competitive record path may see a partial lap.
      const outcome = checkAttempt(drill, curr, ticks.length, status);
      if (outcome) { endCorner(outcome); break; }
      continue;
    }

    // Ghost runs one recorded tick per live tick — true side-by-side racing.
    if (ghost && ghostIdx < ghost.lapTicks) {
      const o = 8 * ghostIdx;
      ghostSim.step(ghost.ticks.getInt16(o, true), ghost.ticks.getUint16(o + 2, true), ghost.ticks.getUint16(o + 4, true), ghost.ticks.getUint16(o + 6, true));
      ghostPrev = ghostCurr;
      ghostCurr = ghostSim.state();
      ghostIdx++;
    }

    // Sector boundaries: new checkpoint bits appearing.
    if (curr.checkpoints & ~prevCpMask) {
      behavior.recordSector(ticks.length, performance.now());
      sectorTicks.push(ticks.length);
      prevCpMask = curr.checkpoints;
      const durations = sectorTicks.map((t, i) => t - (sectorTicks[i - 1] ?? 0));
      renderSectors(durations);
      // Two-tone sector chime, matching the bar colors: higher pair when at or
      // under the stored best (or no best yet — first completion reads as a
      // win), lower pair when over it. Same localStorage bests renderSectors
      // reads; no new sim state touched.
      const si = durations.length - 1;
      const bestSect = sectorBests;
      const faster = !(bestSect[si] > 0) || durations[si] - bestSect[si] <= 0;
      const [c1, c2] = faster ? [880, 1320] : [440, 330];
      audio.beep(c1, 90, "sine", 0.12);
      setTimeout(() => audio.beep(c2, 90, "sine", 0.12), 90);
    }

    if (status & STATUS.LAP_INVALID && !invalid) {
      invalid = true;
      $("lapLabel").textContent = "Lap invalid";
      audio.beep(220, 250, "sawtooth"); // low buzz — the "no" sound
      setStatus("lap invalidated (corner cut) — press R to restart", "bad");
      showOverlay("LAP INVALID — R to restart", { color: "var(--bad)", fontSize: "42px", hideAfterMs: 1500 });
    }
    if (invalid && prev.lapProgress > .75 && curr.lapProgress < .25) {
      frozen = true;
      showMenu("Lap invalid", "A track cut invalidated this lap.");
      break;
    }
    if (status & STATUS.LAP_COMPLETE) {
      if (!invalid) onLapComplete();
      else {
        frozen = true;
        showMenu("Lap invalid", "A track cut invalidated this lap.");
      }
      break;
    }
    if (ticks.length >= pace.limit) {
      frozen = true;
      showMenu("Time limit", practice ? "Complete the lap within five minutes." : "Complete the lap within three minutes.");
      break;
    }
    if (curr.pos[1] < fellOffY) {
      safeReset();
      setStatus("off into the void — respawned at the start line", "bad");
      break;
    }
    // Rollover recovery: on its side/roof and stationary → respawn.
    const qx = curr.quat[0], qz = curr.quat[2];
    const upY = 1 - 2 * (qx * qx + qz * qz);
    rolloverTicks = upY < 0.35 && curr.speed < 1.0 ? rolloverTicks + 1 : 0;
    if (rolloverTicks > 800) { // 2 s
      safeReset();
      setStatus("rolled over — respawned at the start line", "bad");
      break;
    }
  }
  const stepped = ticks.length - ticksBefore;
  if (!drill && stepped > 0) behavior.recordFrame(dtMs, stepped);
}

function poseGroup(group, prevS, currS, alpha) {
  const pp = prevS.pos, cp = currS.pos;
  group.position.set(lerp(pp[0], cp[0], alpha), lerp(pp[1], cp[1], alpha), lerp(pp[2], cp[2], alpha));
  const pq = prevS.quat, cq = currS.quat;
  tmpQa.set(pq[0], pq[1], pq[2], pq[3]);
  tmpQb.set(cq[0], cq[1], cq[2], cq[3]);
  group.quaternion.slerpQuaternions(tmpQa, tmpQb, alpha);
  group.translateY(SHELL_Y);
}

function renderFrame(now) {
  input.beginFrame();
  try {
    ensureCanvasSize(); // heal a 0×0 boot buffer / DPR change (see resize)
    const dtMs = Math.max(0, Math.min(now - last, 250)); // monotonic + anti-spiral clamp
    if (now > last) last = now;
    pollGamepadUI();
    if (viewer) {
      const tape = viewer.recording.tape;
      tape.advance(dtMs);
      if (!photo.active) controls.reflect();
      drawFrame(now, dtMs, tape, tape.prev, tape.curr, tape.alpha, tape.brake,
        tape.throttle, tape.steer, tape.offTrack, true);
      return;
    }
    input.tickCalibration();
    if (!started && running() && !gridBlocked()) {
      // Require a released pedal first so leaving the track never restarts a lap.
      const raw = input.sample(dtMs / 1000, curr);
      lastInputSource = raw.source ?? "keyboard";
      if (raw.throttle < 0.15) padReady = true;
      if (padReady && raw.throttle > 0.5) startFirstRun();
    }
    advance(dtMs, last);

    if (drill) {
      const tape = drill.recording.tape;
      ghostIdx = drill.start + ticks.length;
      tape.playing = false;
      tape.seek(ghostIdx + acc / DT_MS);
      tape.advance(0);
      ghostPrev = tape.prev;
      ghostCurr = tape.curr;
    }
    drawFrame(now, dtMs, sim, prev, curr, Math.min(acc / DT_MS, 1),
      lastBrake, lastThrottle, lastSteer, lastOffTrack, started);
  } finally {
    input.endFrame();
  }
}

function drawFrame(now, dtMs, sim, prev, curr, alpha, lastBrake, lastThrottle, lastSteer, lastOffTrack, started) {
  if (referenceLine) {
    referenceLine.visible = !viewer && drivingLineEl.checked;
    if (referenceLine.visible) referenceLine.userData.showAhead(curr.lapProgress);
  }
  poseGroup(car, prev, curr, alpha);
  // Hide the reference of the driver's view at overlap and
  // when it has finished. The delta remains available even with the car off.
  ghostCar.visible = !viewer && !!ghost && !!ghostCurr && !loadingGhost && ghostIdx < ghost.lapTicks &&
    showGhostEl.checked && car.position.distanceToSquared(_camA.fromArray(ghostCurr.pos)) > 9;
  if (ghostCar.visible) poseGroup(ghostCar, ghostPrev, ghostCurr, drill ? drill.recording.tape.alpha : alpha);

  car.updateMatrixWorld(true);
  for (let i = 0; i < 4; i++) {
    const wp = prev.wheels[i], wc = curr.wheels[i];
    wheelMeshes[i].position.set(
      lerp(wp.pos[0], wc.pos[0], alpha),
      lerp(wp.pos[1], wc.pos[1], alpha),
      lerp(wp.pos[2], wc.pos[2], alpha),
    );
    wheelMeshes[i].quaternion.copy(car.quaternion);
    _wheelSteer[i] = lerp(wp.steer, wc.steer, alpha);
    wheelMeshes[i].rotateY(_wheelSteer[i]);
    const diff = wc.spin - wp.spin;
    const spin = wp.spin + alpha * Math.atan2(Math.sin(diff), Math.cos(diff));
    wheelMeshes[i].rotateX(spin);
    const wheelLoad = sim.tireLoad?.(i);
    const loadRatio = !curr.tick || wheelLoad == null ? 1 : wheelLoad / (1350 * 9.81 / 4);
    wheelMeshes[i].userData.flex?.(spin, loadRatio, wc.slipAngle, wc.slipRatio, curr.speed, i, wc.compression, lighting.wetness);
    _wheelLocals[i].copy(wheelMeshes[i].position);
    car.worldToLocal(_wheelLocals[i]);
  }
  car.userData.updateSuspension?.(_wheelLocals);
  updateShadow(wheelMeshes, curr.tick === 0);

  const dtSec = dtMs * 0.001;
  const idle = viewer ? !sim.playing : frozen || countdownMs > 0 || !started || !running();
  if (goLightUntil && now > goLightUntil && countdownMs <= 0) {
    goLightUntil = 0;
    ambience.userData.setStartLights?.(0, false);
  }

  const rpmNow = sim.rpm();
  const gearNow = sim.gear() ?? 1;
  if (ffb && !viewer) {
    if (input.kbAssist.keyboardOnly || idle || document.hidden || !document.hasFocus() || curr.speed <= 1.5) ffb.release();
    else ffb.flush();
    mFfbEl.value = ffb.command;
  }
  const timeSec = photo.active ? photo.sceneTime : now * 0.001;
  // Camera seats (C cycles) — all posed from the interpolated render state
  // (car group position/quaternion) + physics-derived iRacing-grade head/neck
  // suspension motion & vestibulo-ocular horizon lock (zero physics coupling).
  const stable = viewer || cameraLockEl.checked;
  const horizonLockVal = horizonLockEl ? Number(horizonLockEl.value) / 100 : 0.65;
  const headMotionVal = headMotionEl ? Number(headMotionEl.value) / 100 : 0.65;
  const rackNow = viewer ? 0 : lastRackNm;
  const feel = cockpitFeel.step({
    dtSec,
    quat: car.quaternion,
    wheels: curr.wheels,
    speed: curr.speed,
    latG: telemetry.latG,
    lonG: telemetry.lonG,
    steer: lastSteer,
    gear: gearNow,
    rackNm: rackNow,
    offTrack: lastOffTrack,
    idle: idle || !started || photo.active,
    horizonLock: horizonLockVal,
    headMotion: headMotionVal,
    stableView: stable,
  });
  haptics.update({
    pads: input.gamepads(),
    state: curr,
    gear: gearNow,
    dtSec,
    offTrack: lastOffTrack,
    wetness: lighting.wetness,
    idle: idle || !started || photo.active || !!viewer,
    disabled: input.kbAssist.keyboardOnly || lastInputSource !== "gamepad" || document.hidden || !document.hasFocus(),
    nowMs: now,
  });
  const gLatShift = stable ? 0 : Math.max(-0.22, Math.min(0.22, -telemetry.latG * 0.065));
  const gLonShift = stable ? 0 : Math.max(-0.18, Math.min(0.18, -telemetry.lonG * 0.055));
  if (!started) {
    fov = gridCamera(camera, car, angle, orbit);
  } else if (photo.active) {
    fov = photoCamera(camera,car,photo);
  } else if (cameraMode === "chase") {
    // Dampen the change in orientation, not world translation. Filtering a
    // world position let the car shrink into the distance as speed increased.
    const desired = _camA.set(gLatShift * 1.65, 2.20 + feel.headY * 1.2, -6.40 + gLonShift * 1.55)
      .applyQuaternion(car.quaternion);
    if (snapCamera || chaseOffset.dot(desired) < 0) chaseOffset.copy(desired);
    else chaseOffset.lerp(desired, 1 - Math.exp(-10 * dtSec));
    snapCamera = false;
    camera.position.copy(chaseOffset).add(car.position);
    // Subtle look-to-apex lead so high-speed alpine sweepers feel alive & natural
    const apexLead = _camB.set(-gLatShift * 0.65, 1.00, 0).applyQuaternion(car.quaternion).add(car.position);
    camera.lookAt(apexLead);
  } else if (cameraMode === "cockpit") {
    car.userData.placeCockpitEye(camera, gLatShift, gLonShift, Number(cockpitFovEl.value), feel, horizonLockVal);
    snapCamera = false;
  } else if (cameraMode === "bumper") {
    const nose = _camA.set(0, 0.35, 2.38).applyQuaternion(car.quaternion).add(car.position);
    const ahead = _camB.set(0, 0.45, 32).applyQuaternion(car.quaternion).add(car.position);
    camera.position.copy(nose);
    camera.lookAt(ahead);
    snapCamera = false;
  } else {
    const station = Math.max(0,Math.min(track.S-1,Math.floor(curr.lapProgress*track.S)));
    const tvIdx = coverage.stations[station];
    fov = filmPass(camera, car, coverage.shots[tvIdx]);
    snapCamera = false;
  }

  // Optional speed-based widening. The default is a fixed lens.
  const fovTarget = cameraMode === "cockpit"
    ? Number(cockpitFovEl.value) + (stable ? 0 : 4 * Math.min(1, curr.speed / 65))
    : cameraMode === "tv"
      ? fov
      : 56 + (stable ? 0 : 10 * Math.min(1, curr.speed / 62));
  if (started && !photo.active) {
    fov = snapLens ? fovTarget : fov + (fovTarget - fov) * (1 - Math.exp(-3.2 * dtSec));
    snapLens = false;
  }
  if (Math.abs(camera.fov - fov) > 0.005) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }

  crumple.update();
  lighting.update(timeSec, camera, idle, !started || photo.active);
  ambience.userData.updateAmbience?.(timeSec, lighting.wetness);
  ambience.userData.focusVerge(camera);
  _effectsParams.state = curr;
  _effectsParams.dtSec = dtSec;
  _effectsParams.brake = lastBrake;
  _effectsParams.throttle = lastThrottle;
  _effectsParams.gear = gearNow;
  _effectsParams.offTrack = lastOffTrack;
  _effectsParams.wetness = lighting.wetness;
  _effectsParams.sim = sim;
  _effectsParams.frozen = idle;
  effects.update(_effectsParams);

  // Live animated cockpit OLED wheel, 15 shift LEDs, driver helmet, brake/rain lights & exhaust flash
  if (car.userData.updateTelemetry) {
    _carTelParams.sim = sim;
    _carTelParams.wheels = curr.wheels;
    _carTelParams.steerAngle = lerp(
      prev.wheels[0].steer + prev.wheels[1].steer,
      curr.wheels[0].steer + curr.wheels[1].steer,
      alpha,
    ) * 0.5;
    _carTelParams.virtualWheel = virtualWheelEl.checked;
    _carTelParams.rimAngle = lastSteer * RIM_LOCK_DEG * Math.PI / 180;
    _carTelParams.rackKick = feel.rackKick;
    _carTelParams.rpm = rpmNow ?? (900 + curr.speed * 260);
    _carTelParams.brake = lastBrake;
    _carTelParams.throttle = lastThrottle;
    _carTelParams.speed = curr.speed;
    _carTelParams.gear = gearNow;
    _carTelParams.wet = !!(sim.wet ?? wet);
    _carTelParams.wetness = lighting.wetness;
    _carTelParams.timeSec = timeSec;
    _carTelParams.unit = speedUnit.textContent;
    _carTelParams.cameraMode = started && !photo.active ? cameraMode : "chase";
    _carTelParams.backfire = effects.backfireGlow ?? 0;
    car.userData.updateTelemetry(_carTelParams);
  }

  trackGroup.userData.reflectSurface(renderer, scene, camera, curr.lapProgress, lighting.wetness, timeSec);
  const exposure = (lighting.currentExposure ?? 1.05) * photo.exposure;
  if (postFxEnabled) {
    _postFxParams.exposure = exposure;
    _postFxParams.capture = photo.capturing;
    _postFxParams.focusDistance = photo.active ? photo.focusDistance : camera.position.distanceTo(car.position);
    _postFxParams.aperture = !started ? 5 : photo.active ? photo.aperture : cameraMode === "tv" ? 3.5 : 0;
    _postFxParams.bloomStrength = lighting.bloomStrength ?? 0.40;
    _postFxParams.bloomThreshold = lighting.bloomThreshold ?? 1.05;
    _postFxParams.speedNorm = idle ? 0 : Math.min(1, curr.speed / 72);
    _postFxParams.wetness = lighting.wetness;
    _postFxParams.timeSec = timeSec;
    _postFxParams.cockpit = started && !photo.active && cameraMode === "cockpit";
    postFx.render(_postFxParams);
  } else {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = exposure;
    renderer.render(scene, camera);
  }

  photo.finishFrame();

  // Audio follows the current frame (using its physical rolling-energy brake thermal model).
  audio.setStill(!started || (!!viewer && !sim.playing));
  if (!audio.still) audio.update(curr, lastThrottle, sim, dtMs, idle, lastOffTrack, lastBrake,
    cameraMode, lighting.wetness, camera.position, viewer ? sim.rate : 1);

  // ---- HUD
  if (photo.active || (!started && !config.open)) return;
  const runningTicks = viewer ? sim.time : drill ? ticks.length : frozen ? sim.lapTimeTicks() || ticks.length : ticks.length;
  lapTimeEl.textContent = fmtMs(Math.round((runningTicks * 1000) / 400));
  const unitText = speedUnit.textContent;
  speedEl.textContent = Math.round(curr.speed * (unitText === "mph" ? 2.236936 : 3.6));
  const sectorLabel = drill ? "T" + drill.number : "S" + Math.min(sectorCount, sectorTicks.length + 1);
  if (sectorIdEl.textContent !== sectorLabel) sectorIdEl.textContent = sectorLabel;
  if (drill) {
    const remaining = Math.max(0, stationMetres(guide, drill.target) - stationMetres(guide, curr.lapProgress));
    sectorNoteEl.textContent = distanceLabel(remaining, unitText) + " to finish";
    sectorNoteEl.className = "";
  }
  const cue = cueAt && !viewer && (!idle || (drill && countdownMs > 0)) &&
    !invalid && turnCuesEl.checked ? cueAt(curr, drill) : null;
  if (cornerCueEl.hidden !== !cue) {
    cornerCueEl.hidden = !cue;
    syncTimingBottom?.();
  }
  if (cue) {
    cornerCueEl.classList.toggle("brakeNow", cue.brake);
    cornerCueEl.classList.toggle("turnLeft", !cue.right);
    updateCue(cueNameEl, "T" + cue.number + (cue.right ? " Right" : " Left"));
    updateCue(cueDistanceEl, distanceLabel(Math.round(cue.distance / 5) * 5, unitText));
    updateCue(cueActionEl, cue.brake ? "Brake" : "Apex");
    updateCue(cueSpeedEl, Math.round(cue.target * (unitText === "mph" ? 2.236936 : 3.6)) + " " + unitText);
  }
  revsEl.textContent = rpmNow == null ? "" : Math.round(rpmNow) + " RPM";
  brakingEl.style.transform = `scaleX(${lastBrake})`;
  gasEl.style.transform = `scaleX(${lastThrottle})`;
  const ref = !viewer && ghost && !idle ? referenceAt(ghost, curr.lapProgress) : null;
  refBrakeEl.hidden = refGasEl.hidden = !ref;
  if (ref) {
    refBrakeEl.style.left = `${ref.brake * 100}%`;
    refGasEl.style.left = `${ref.throttle * 100}%`;
  }
  const bestStr = bestMs ? fmtMs(bestMs) : "—";
  if (bestValEl.textContent !== bestStr) bestValEl.textContent = bestStr;
  const lastStr = lastMs ? fmtMs(lastMs) : "—";
  if (lastValEl.textContent !== lastStr) lastValEl.textContent = lastStr;
  const forward = _camA.set(0, 0, 1).applyQuaternion(car.quaternion);
  _carMinimapPos[0] = car.position.x;
  _carMinimapPos[1] = car.position.y;
  _carMinimapPos[2] = car.position.z;
  let ghostPos = null;
  if (ghostCar.visible) {
    _ghostMinimapPos[0] = ghostCar.position.x;
    _ghostMinimapPos[1] = ghostCar.position.y;
    _ghostMinimapPos[2] = ghostCar.position.z;
    ghostPos = _ghostMinimapPos;
  }
  minimap.draw(_carMinimapPos, curr.checkpoints, ghostPos, Math.atan2(forward.z, forward.x));
  if (!viewer && !drill && !frozen) {
    const i = sectorTicks.length;
    const start = track.checkpoints[i - 1] ?? 0;
    const end = track.checkpoints[i] ?? track.S;
    const fraction = (curr.lapProgress * track.S - start) / (end - start);
    const percent = Math.max(0, Math.min(100, Math.round(100 * fraction)));
    sectorEls[i]?.style.setProperty("--sectorPct", percent + "%");
  }
  if (!viewer) telemetry.draw(ffb);

  // Drivetrain readouts (ABI 1.4, DRIVETRAIN.md §6)
  if (rpmNow !== null) {
    if (!drivetrainHudOn) {
      drivetrainHudOn = true;
      gearEl.style.display = "inline";
      shiftModeEl.style.display = "inline";
      rpmBarEl.style.display = "block";
    }
    const g = sim.gear();
    const gearTxt = g === 0 ? "R" : String(g ?? 1);
    if (gearEl.textContent !== gearTxt) gearEl.textContent = gearTxt;
    const rpmFrac = Math.max(0, Math.min(1, rpmNow / RPM_BAR_MAX));
    rpmFillEl.style.transform = `scaleX(${rpmFrac.toFixed(4)})`;
    rpmBarEl.classList.toggle("high", rpmNow >= 5600 && rpmNow < 6800);
    rpmBarEl.classList.toggle("redline", rpmNow >= 6800 && rpmNow < SHIFT_LIGHT_RPM);
    rpmBarEl.classList.toggle("shift", rpmNow >= SHIFT_LIGHT_RPM);
    const mode = viewer ? "REPLAY" : shiftModeLabel();
    if (shiftModeEl.textContent !== mode) shiftModeEl.textContent = mode;
  }

  // Tire surface temps (brush-model thermal layer) drive the wheel fills of
  // the car-schematic glyph: cold blue → in-window green → overheated red.
  // Order FL FR RL RR; exact °C on hover.
  raceEl.classList.toggle("cockpit", cameraMode === "cockpit");
  contactForcesEl.classList.toggle("onboard", cameraMode === "cockpit");
  const tireData = started && telemetry.visible && sim.tireLoad(0) !== null;
  contactForcesEl.hidden = !tireData;
  if (tireData) telemetry.drawTires(contactForcesEl, curr, sim, wet);
  if (!tireData && sim.tireTemp(0) !== null) {
    if (tireTempsEl.style.display !== "block") tireTempsEl.style.display = "block";
    let tip = "";
    const corners = driverWheelIndices(curr);
    const brakingFast = !idle && lastBrake > 0 && curr.speed * 3.6 > 10;
    const isWet = !!(sim.wet ?? wet);
    const lockThresh = isWet ? -0.35 : -0.45;
    const preThresh = isWet ? -0.11 : -0.16;
    for (let i = 0; i < 4; i++) {
      const idx = corners[i];
      const t = sim.tireTemp(idx);
      const w = curr.wheels[idx];
      const loaded = brakingFast && w.compression > 0.008;
      const locked = loaded && w.slipRatio <= lockThresh;
      const prelock = loaded && !locked && w.slipRatio <= preThresh;
      tireEls[i].style.background = tireColor(t);
      tireEls[i].classList.toggle("locked", locked);
      tireEls[i].classList.toggle("prelock", prelock);
      tip += `${TIRE_LABELS[i]} ${Math.round(t)}°C  `;
    }
    tireTempsEl.title = tip.trimEnd();
  } else if (tireTempsEl.style.display !== "none") {
    tireTempsEl.style.display = "none";
  }

  // Crash damage (SOFTBODY.md Phase 2, ABI 1.3). Deterministic overall-damage
  // scalar from the kernel — the same value the referee scores. Quiet while
  // pristine; only appears past 1% and tints toward --bad as the car limps.
  const dmg = sim.damage(0);
  if (dmg !== null) {
    if (dmg > 0.01) {
      damageEl.style.display = "block";
      damageEl.textContent = `DMG ${Math.round(dmg * 100)}%`;
      // muted → --bad, crossing over as damage passes ~half (car handling hurt).
      damageEl.style.color = dmg > 0.5 ? "var(--bad)" : "var(--muted)";
      damageEl.title = `steer −${Math.round((sim.damage(1) ?? 0) * 100)}%`;
    } else if (damageEl.style.display !== "none") {
      damageEl.style.display = "none";
    }
  }

  // Live delta vs ghost: compare tick counts at equal lap progress. This is
  // the hero readout — big, centered, timing-tower convention: PURPLE when
  // ahead of the session-best reference (a downloaded leaderboard ghost),
  // GREEN when ahead of your own PB ghost, YELLOW when behind either.
  if (!viewer && ghost && !frozen && countdownMs <= 0 && curr.lapProgress > 0.01) {
    const d = deltaSeconds(ghost, curr.lapProgress, ticks.length + (drill?.start ?? 0));
    const cls = d >= 0 ? "behind" : ghost === sessionGhost ? "ahead-session" : "ahead-pb";
    deltaEl.textContent = `${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(2)}`;
    deltaEl.className = cls;
    deltaBarEl.style.display = "block";
    const frac = Math.min(1, Math.abs(d) / 2.0) * 0.5; // ±2.0 s = full half-bar
    if (d < 0) {
      deltaBarFillEl.style.transform = `translateX(${((0.5 - frac) * 100).toFixed(2)}%) scaleX(${frac.toFixed(4)})`;
      deltaBarFillEl.style.background = ghost === sessionGhost ? "var(--delta-session)" : "var(--delta-pb)";
    } else {
      deltaBarFillEl.style.transform = `translateX(50%) scaleX(${frac.toFixed(4)})`;
      deltaBarFillEl.style.background = "var(--delta-off)";
    }
  }

  if (!viewer && ghost && !frozen && curr.lapProgress <= 0.01) {
    if (deltaEl.textContent) deltaEl.textContent = "";
    if (deltaBarEl.style.display !== "none") deltaBarEl.style.display = "none";
  }

  flagFineEl.classList.toggle("on", !viewer && !idle && input.kFine);
  flagLockEl?.classList.toggle("on", !viewer && !idle && telemetry.lockup);
  // Live keyboard assist intervention badges (TC / ABS / STAB)
  if (!viewer && !idle && input.kbAssist.enabled) {
    flagTcEl?.classList.toggle("on", input.kTcEnv < 0.94);
    flagAbsEl?.classList.toggle("on", input.kAbsEnv < 0.94);
    flagStabEl?.classList.toggle("on", Math.abs(input.kCounterEnv) > 0.035);
  } else {
    flagTcEl?.classList.remove("on");
    flagAbsEl?.classList.remove("on");
    flagStabEl?.classList.remove("on");
  }

  if (config.open) {
    const raw = input.sample(dtMs / 1000, curr);
    ffbPeakEl.value = ffb?.activeSec ? ffb.peakNm.toFixed(1) + " N·m" : "—";
    ffbClipEl.value = ffb?.activeSec ? (100 * ffb.saturatedSec / ffb.activeSec).toFixed(1) + "%" : "—";
    mSteerEl.value = -raw.steer; // -1 left .. +1 right visually on HTML meter
    const angle = Math.round(raw.steer * RIM_LOCK_DEG);
    rimAngleEl.value = Math.abs(angle) + "°" + (angle > 0 ? " L" : angle < 0 ? " R" : "");
    brakePctEl.value = Math.round(100 * raw.brake) + "%";
    mThrottleEl.value = raw.throttle;
    mBrakeEl.value = raw.brake;
    mHandbrakeEl.value = raw.handbrake ? 1 : 0;
    const pads = input.gamepads();
    gpNameEl.textContent = pads.length
      ? pads.map((p) => p.id.split("(")[0].trim().slice(0, 34)).join("  ·  ") + `  —  ${input.describeDevice(pads)}`
      : "none detected — wiggle each device once";
    const diag = hidDiagnostics();
    if (diag) hidDiagEl.textContent = diag + " — move a control; its report count should climb";
    bindingsEl.textContent = "bound → " + input.bindingSummary();
  }
}

renderer.domElement.addEventListener("webglcontextlost", event => {
  event.preventDefault();
  graphicsLost = true;
  $("drive").disabled = $("resume").disabled = $("again").disabled = true;
  ffb?.neutral();
  input.releaseControls();
  if (viewer) viewer.recording.tape.playing = false;
  else if (started && !frozen && !preparing) showMenu("Paused", "Waiting for graphics to recover.");
  $("graphicsLost").hidden = false;
});
renderer.domElement.addEventListener("webglcontextrestored", () => {
  lighting.restoreContext();
  postFx.restoreContext();
  trackGroup.userData.restoreContext?.();
  car.userData.restoreContext?.();
  resize();
  graphics.reset();
  snapCamera = snapLens = true;
  last = performance.now();
  graphicsLost = false;
  $("drive").disabled = $("resume").disabled = $("again").disabled = false;
  $("graphicsLost").hidden = true;
  if (menu.open && !frozen) $("response").textContent = "Graphics restored. Resume when ready.";
  else setStatus("Graphics restored");
});

await loading(5, "Rendering the starting grid…");
renderFrame(performance.now());
$("drive").disabled = graphicsLost;
document.body.classList.remove("loading");
setStatus("");
function frame(now) {
  requestAnimationFrame(frame);
  if (graphicsLost) return;
  // The grid and pause screen don't need a full-rate render loop. Keep
  // calibration live and return to display refresh immediately when driving.
  if (!viewer && (!started || menu.open) && !config.open && now - last < 32) return;
  const active = postFxEnabled && !preparing && !config.open && !menu.open &&
    (viewer ? viewer.recording.tape.playing : started && running() && !frozen && countdownMs <= 0);
  graphics.begin(now,active);
  try { renderFrame(now); } finally { graphics.end(); }
}
requestAnimationFrame(frame);

// Debug/test hook: read-only scene inspection is always exposed; mutating
// physics/input hooks are restricted to practice mode or localhost and taint
// competitive runs so they cannot submit to /api/submit.
const allowDebugHooks = practice || location.hostname === "localhost" || location.hostname === "127.0.0.1";
const sttrHandle = {
  info: () => ({ wet, ticks: ticks.length, frozen, invalid, started, countdownMs, speed: curr.speed, pos: curr.pos, quat: curr.quat, checkpoints: curr.checkpoints, lapProgress: curr.lapProgress, ghost: ghostCar.visible, camera: cameraMode, ffbNm: sim.ffbTorque(), rpm: sim.rpm(), gear: sim.gear(), shiftMode: shiftModeLabel() }),
  track: { center: track.center, tangent: track.tangent },
  // Crash deformation (SOFTBODY.md Phase 1). Phase B can drive dents straight
  // from the kernel's deterministic damage signal via applyImpact(localDir,
  // severity): localDir = inward crush direction in car-local space (nose hit →
  // {x:0,y:0,z:-1}); severity ≈ 0..1.5. resetCrumple restores pristine.
  applyImpact: (localDir, severity) => crumple.applyImpact(localDir, severity),
  resetCrumple: () => crumple.reset(),
  setLighting: (mode) => {
    lighting.override = mode;
    lighting.update(performance.now() * 0.001, camera);
    syncOptions();
  },
  setCamera: (mode) => {
    if (CAMERA_SEATS.includes(mode)) {
      cameraMode = mode;
      snapCamera = true;
      syncOptions();
    }
  },
  setPostFx: (v) => { postFxEnabled = !!v; },
  setTelemetryVisible: (v) => { telemetry.visible = !v; telemetry.toggle(); },
  scene,
  lighting,
  postFx,
  car,
  effects,
};
if (allowDebugHooks) {
  Object.assign(sttrHandle, {
    advance: (dtMs, frameEndMs = Infinity) => {
      runTainted = true;
      return advance(dtMs, frameEndMs);
    },
    renderOnce: (stepMs = 0) => {
      if (stepMs > 0) runTainted = true;
      return renderFrame(stepMs > 0 ? Math.max(performance.now(), last + stepMs) : performance.now());
    },
    skipCountdown: () => {
      runTainted = true;
      return (countdownMs = 1);
    },
    reset: resetRun,
    setInputOverride: (fn) => {
      inputOverride = fn;
      if (fn) runTainted = true;
      return inputOverride;
    },
    input,
    FanatecFFB,
    registerHidDevice: (device) => {
      debugHidRegistered = true;
      runTainted = true;
      return registerHidDevice(device);
    },
  });
}
window.__sttr = sttrHandle;
