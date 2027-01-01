import { canPractiseHere, markApproach, verifyApproach, easeSteering } from "./practice-point.js";
import { hasTyreLife, rankedWear } from "./tyre-life.js";
// Serverless Time Trial — browser client. Same wasm physics, same referee,
// no install. Fixed 400 Hz accumulator + interpolated rendering (uncapped rAF).
import * as THREE from "../vendor/three.module.js";
import { cornerPractice, prepareCorner, primeCornerRetry, checkAttempt, cornerPlan, TurnRecords, stationMetres } from "./corner-practice.js";
import { REJECTION_DETAIL_MAP, FLAG_LABELS, claimProblem, formatRejection } from "./rejection.js";
import { motecLap, prepareRecording } from "./replay-job.js";
import { opportunities, reviewControls, orbitDrag, photoControls } from "./review-controls.js";
import { DistanceTrace, lapGraph } from "./trace.js";
import { describeTrack, practiceOption, sessionPreferences, debrief, turnSelector, cornerDebrief, distanceLabel, loadingCircuit, screens, hud, brakingZones, untilText, place as venueNow, venue as venueOf } from "./session.js";
import { gridState, gridCamera, contactPatch, createContactPatch, photoCamera, broadcastPlan, filmPass, tvLens, tvVisible, tvMicDirection, resetBroadcastDirector, selectBroadcastFocusCar, selectBroadcastInsert, applyBroadcastOnboardCamera, SHELL_Y } from "./presentation.js";
import { PaceBook, PRACTICE_TICKS, deltaSeconds, referenceAt } from "./pace.js";
import { Sim, STATUS, FLAG, DT_MS, TICK_RATE, LapWatch } from "./sim.js";
import { CAR } from "./car-data.js";
import { shownRpm } from "./rev-display.js";
import { FinishFilm } from "./finish-film.js";
import { PORTRAIT_KEY, reception } from "./finish-route.js";
import { DriverScene } from "./driver-scene.js";
import { leaveTyreMarks, RivalTyres } from "./tyre-marks.js";
import { brakeReference } from "./brake-reference.js";
import { parseTrack, buildTrackSections, buildReferenceLine, referenceLineMaterial, smoothedCurvature, Minimap, fnv1a64 } from "./track.js";
import { setupBrakePreview } from "./brake-preview.js";
import { Input, canChangeDirection, quantize, quantizeOnline, RIM_LOCK_DEG, wheelLockDeg, OPTIMAL_MANUAL_SHIFT_RPM, OPTIMAL_BOOST_SHIFT_RPM } from "./input.js";
import { DriverFeedback } from "./pedal-guard.js";
import { travelSlip, WheelContact } from "./wheel-contact.js";
import { RotorTelemetry } from "./rotor-telemetry.js";
import { bendAhead, gazeFrom, gazeTo, gearLabel, leanTaken, rimDeg, signedSpeed, steadyRim } from "./onboard-motion.js";
import { chaseFrame, stepChase } from "./chase-framing.js";
import { AIRaceManager, CAR_MASS, DEFAULT_RACE_SETTINGS, computeCircuitDrsZones, buildLocalFallbackGrid, hasDrsWings } from "./ai-race.js";
import { GhostPath, RaceReplayRecorder, WorldLog } from "./replay.js";
import { LocalRaceRecorder, incidentList, raceTime } from "./race-incidents.js";
import { RuntimeBehaviorCollector } from "./behavior.js";
import {
  buildLapLog,
  LapInputs,
  whyUnranked,
  claimDriverName,
  sanitizeClientDriverName,
  fetchLeaderboardPayload,
  fetchReplay,
  SessionManager,
  driverKey,
  fmtMs,
} from "./lap.js";
import * as lapApi from "./lap.js";
import { placeIn, worldRank } from "./next-goal.js";
import { archive } from "./archive.js";
import { ownCircuits, ownCircuitsPage } from "./own-circuits.js";
import { houseLaps, medalFor } from "./house-laps.js";
import { outbox } from "./outbox.js";
import { BoardFeed } from "./board-feed.js";
import { RotationWatch, rotationText } from "./rotation-watch.js";
import { driverPage } from "./driver-page.js";
import { useNames } from "./first-steps.js";
import { GapPill, OneMessage, besideOrBehind, flankWarning, rearWarning, raceSector, signedSplit as signed, splitClass } from "./race-display.js";
import { get, holdExtras, LOW_PICTURES, onRetry, stageSceneryWith } from "./loader.js";
import { startupQueue } from "./startup-shaders.js";
import { nearStage } from "./people-near.js";
import { guardFrames, letLostObjectsGo } from "./frame-guard.js";
import { tracksidePictures } from "./trackside-tex.js";
import { answerAtOnce, packPictures, slimShadows } from "./texture-pack.js";
import { onlineRoom } from "./online-room.js";
import { OnlineWorld } from "./online-world.js";
import { OnlineRollback, OnlineMultiRollback } from "./online-rollback.js";
import { GRID_COLOURS } from "./online-field.js";
import { STEER_SOFT, STEER_FULL } from "./online-pedals.js";
import { RaceTiming, timingProgress } from "./race-timing.js";
import { drawRival } from "./online-motion.js";
import { fleet, hideFleet, OnlineField, gridLabel } from "./online-field.js";
import { replayReview } from "./online-review.js";
import { inspector } from "./online-inspector.js";
import { testSetup, balanceName, testSuffix, recordTestLap, loadTestCar, applyTestBalance, keepTest } from "./setup-trial.js";
import { STOCK, validSetup } from "./car-setup.js";
import { brakedLater, matchedGearReference } from "./lap-advice.js";
import { buildWorldLayout, inferCircuitBiome, TOWN_WALL_AT, WORLD_LAYOUT_VERSION } from "./world-colliders.js";
import { EngineAudio, RIVAL_HEAR_M } from "./audio.js";
import { voiceClips } from "./voice-clips.js";
import { setupSound } from "./sound-setup.js";
import { weatherSound } from "./weather-sound.js";
import { SessionScore } from "./session-score.js";
import { weatherChoice, weatherLink, weatherPage } from "./session-weather.js";
import { buildCar, buildWheel, setStaticWheelLoad } from "./car.js";
import { TAILPIPE } from "./car-size.js";
import { DEFAULT_TEAM_ID, getTeamLiveryTextures, resolveTeamLivery, TEAM_LIVERIES } from "./liveries.js";
import { clipControls } from "./replay-clip.js";
import { loadHeroAssets, loadGisMountain } from "./assets.js";
import { cleanPaint, paintTeam, randomPaint, PAINT_COLOURS, PAINT_DESIGNS, PAINT_FINISHES } from "./paint-designs.js";
import { Crumple } from "./crumple.js";
import { DestructionManager } from "./destruction.js";
import { beginCrowd, buildScenery } from "./ambience.js";
import { modelsAhead } from "./models-ahead.js";
import { DroneCamera, courseDrones } from "./broadcast-drone.js";
import { ChaseDrone } from "./chase-drone.js";
import { PitExitTraffic } from "./pit-traffic.js";
import { PitLaneManager, PIT_SERVICE_DURATION_SEC, pitRepairs } from "./pit-lane.js";
import { WheelWork, wheelImpulse } from "./pit-work-timing.js";
import { HostedServiceVisit, JACK_DROP_LEAD } from "./service-visit.js";
import { playerPitRejoin, playerPitWindowSec, playerStopWindow } from "./pit-strategy.js";
import { isLong, longTime } from "./race-length.js";
import { canKeep, gridOf, keepRace, RaceKeeper, resumeRace, wayOn } from "./race-save.js";
import { DutyRadio, firstChoice, fromShelf, laneWords, showDuty, showOwed, showSets, tyreTable, wheelPenalty } from "./race-pits-view.js";
import { endHere, lineUp, placeCar } from "./race-restart.js";
import { RestartPage, restartTyres } from "./race-restart-view.js";
import { readSet, writeSet } from "./tyre-sets.js";
import { syncRaceSetup, wireRaceSetup } from "./race-setup-page.js";
import { Lighting, WORLD_ATMO, applyWorldAtmosphere, askForSkyMap } from "./lighting.js";
import { SEASON_ROUNDS, SEASON_TRIES, Season, fastestFinisher, periodOf } from "./season.js";
import { careerRaceResult, raceResultRows } from "./career.js";
import { career } from "./session.js";
import { SAFETY_CAR_LAPS } from "./safety-car.js";
import { SafetyCarView } from "./safety-car-view.js";
import { LEVELS, nearestLevel } from "./rival-pace.js";
import { moodFor, sunAheadShare } from "./track-moods.js";
import { circuitNorth, dayWeather, lookOf, planWeather, runningWeather, situation, situationsFor, weatherAt } from "./weather-state.js";
import { graphicsControls } from "./graphics.js";
import { firstLevel, handheld } from "./graphics-levels.js";
import { cardOf, keepWay, pictureArrives, plainer, MOST_TEXTURES, refused, texturesOf, wayFor } from "./picture-check.js";
import { PostProcessPipeline, tvBlur } from "./postprocess.js";
import { RaceEffects } from "./effects.js";
import { CrowdLife } from "./crowd-life.js";
import {
  buildCrowdZones, makeStandHit, makeCrashGrade, probeCrowd, gradeCrash, fireChance, GRADE,
  EscalatingCooldown, HeldValue, NearMissWatch, LeaderStands, finishReaction, lapReaction, leadChange,
} from "./crowd-react.js";
import { WreckWatch, HELP, giveUpAfter, rolloverWait } from "./incidents.js";
import { Aftermath, SESSION_OVER, heatAt, keepAway } from "./aftermath.js";
import { NarrowEar, keepSolemn } from "./aftermath-audio.js";
import { injuriesShown, seedOf } from "./injury.js";
import { VehicleContacts } from "./vehicle-contact.js";
import { isPanelRub } from "./contact-motion.js";
import { RescueDirector } from "./rescue.js";
import { setFleetLook } from "./rescue-models.js";
import { groundOutline } from "./crew-space.js";
import { CampLife } from "./camp-life.js";
import { RackTrace, TelemetryHUD, driverWheelIndices } from "./telemetry.js";
import { RaceReport } from "./race-report.js";
import { launchTrigger, reacted, reactionRating, standingStartSummary } from "./standing-start.js";
import { FanatecFFB } from "./ffb.js";
import { CockpitFeel, extractChassisAttitude } from "./cockpit-feel.js";
import { DISPLAY_PAGES } from "./cockpit-display.js";
import { GamepadHaptics, DualSenseHaptics, RoadSample, roadContactMask, triggerGrip, signal } from "./haptics.js";
import { parseSurfaceMap } from "./surface-map.js";
import { RoadWatch, kerbBelow } from "./road-things.js";
import { recordedCaption, recordedSpeaker, radioRole, gridBriefing } from "./radio-recordings.js";
import { RaceEngineerDirector, ENGINEER_PRIORITY, readRaceGaps } from "./race-engineer.js";
import { isHandheldPad, padGlyphs } from "./gamepad-profiles.js";
import { PadMenu } from "./pad-menu.js";
import { loadMeter } from "./load-meter.js";
import { resultView } from "./result-view.js";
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
  } else if (cls === "bad") loadMeter.stop();
}

// ---------------------------------------------------------------- bootstrap
function loading(step, text) {
  setStatus(text);
  return loadMeter.start(step); // resolves once the page shows it: the step itself may block
}
loading("data", "Loading simulation and circuit…");
const letExtrasCome = holdExtras();
onRetry((turn, of) => setStatus(`The connection is slow. Trying again, ${turn} of ${of}…`));
addEventListener("unhandledrejection", (e) => {
  // Later on the parts that use the network say themselves what did not work
  if (document.body.classList.contains("loading")) setStatus(`The game could not start: ${e.reason?.message ?? e.reason}. Reload to try again.`, "bad");
});
let sim, trackBuf, track, trackHash, practice, localServer, wet = false, selectedCircuit = "current";
let pastCircuit = null; // what archive.open() returned, when the page was opened for a circuit of the past
let ownFault = null; // why a circuit from a file (own-circuits.js, which answers like archive.open()) cannot be driven
const circuitStyles = { club: "Club", current: "National", gp: "Grand Prix" };
async function practiceCircuit(id) {
  const url = id === "current" ? globalThis.apexCircuit?.track ?? "/api/track/current" : "/api/practice/" + id;
  const res = await get(url);
  if (!res.ok || res.headers.get("X-Apex-Practice") !== "1") throw new Error("Practice circuit unavailable");
  return res.arrayBuffer();
}
let tellLand;
const heroAssetsPromise = loadHeroAssets(new Promise((r) => { tellLand = r; }));
const pastCircuitsReady = archive.index(); // empty where the site has no archive yet
async function fetchCircuit() {
  const query = new URLSearchParams(location.search), own = query.get("own"), past = own ?? query.get("archive");
  const circuit = globalThis.apexCircuit;
  const [simLoaded, trackResp] = await Promise.all([Sim.load(), past ? null : get(circuit?.track ?? "/api/track/current")]);
  if (trackResp && !trackResp.ok) throw new Error(`the server answered ${trackResp.status}`);
  localServer = trackResp?.headers.get("X-Apex-Practice") === "1";
  practice = localServer || query.get("surface") === "wet";
  if (localServer && Object.hasOwn(circuitStyles, query.get("layout"))) selectedCircuit = query.get("layout");
  if (own) {
    try {
      pastCircuit = await ownCircuits.open(own);
      simLoaded.loadTrack(new Uint8Array(pastCircuit.trackBuffer)); // refused here, it can still be told
    } catch (error) { ownFault = error.message === "track load failed" ? "The game can no longer read this circuit. Build it again." : error.message; return false; }
  } else if (past) pastCircuit = await archive.open(past, { sim: Sim.build });
  if (past && !pastCircuit.trackBuffer) return false;
  trackBuf = pastCircuit ? pastCircuit.trackBuffer
    : selectedCircuit === "current" ? await trackResp.arrayBuffer() : await practiceCircuit(selectedCircuit);
  track = parseTrack(trackBuf);
  trackHash = fnv1a64(track.bytes);
  if (past && trackHash.toString(16).padStart(16, "0") !== past) throw Error("Archived circuit does not match its ID.");
  if (!pastCircuit && selectedCircuit === "current" && circuit?.trackHash && trackHash.toString(16).padStart(16, "0") !== circuit.trackHash) {
    throw new Error("The downloaded circuit does not match the page");
  }
  wet = practice && query.get("surface") === "wet";
  sim = simLoaded;
  sim.loadTrack(new Uint8Array(trackBuf), wet);
  loadingCircuit(track, trackHash);
  return true;
}
for (;;) {
  try {
    if (await fetchCircuit()) break;
    await loadMeter.ask(ownFault ?? "This circuit can no longer be driven.", "Drive the current one");
    location.assign(location.pathname);
    await new Promise(() => {});
  } catch (err) {
    console.error(err);
    // An old tab may outlive its static files. Reload both together instead of
    // mixing versions or sending everyone to the referee when the CDN recovers.
    if (globalThis.apexCircuit) {
      await loadMeter.ask("The circuit did not arrive. Check your connection and reload.", "Reload");
      location.reload();
      await new Promise(() => {});
    }
    await loadMeter.ask("The circuit did not arrive. Check your connection. If it works, the server may be busy for a moment.");
    setStatus("Loading simulation and circuit…");
  }
}
const trackHashHex = trackHash.toString(16).padStart(16, "0");
const gisSite = inferCircuitBiome(track, trackHash);
const gisPromise = loadGisMountain(gisSite, trackHash);
tellLand(gisSite === "moab" ? "dry" : "green");
setFleetLook(gisSite, venueOf(track, trackHash).join(" ")); // whose vehicles come to the rescue here

let claimInFlight = false;
let handleHeaderNameClaim = null;
$("name").value = storageGet("sttr-name") ?? "";
$("name").addEventListener("change", () => {
  const clean = sanitizeClientDriverName($("name").value);
  if ($("name").value !== clean) $("name").value = clean;
  storageSet("sttr-name", clean);
  if (clean && typeof handleHeaderNameClaim === "function") handleHeaderNameClaim(clean);
});
$("name").addEventListener("keydown", (e) => { if (e.key === "Enter") e.target.blur(); });

// ---------------------------------------------------------------- three.js
const resolution = $("resolution");
const storedScale = Number(storageGet("sttr-resolution"));
if (storedScale >= 50 && storedScale <= 150) resolution.value = storedScale;
const dotsPerPixel = () => Math.min(devicePixelRatio, 2) * Number(resolution.value) / 100;
// A card with nothing to do draws finer than the screen shows (graphics-levels.js), unless the player has chosen a resolution
let fineness = 1;
const pixelRatio = () => dotsPerPixel() * (storageGet("sttr-resolution") ? 1 : Math.max(1, Math.min(fineness, Math.sqrt(19e6 / Math.max(1, innerWidth * innerHeight)) / dotsPerPixel())));
$("scaleText").textContent = resolution.value + "%";
resolution.oninput = () => { $("scaleText").textContent = resolution.value + "%"; };
resolution.onchange = () => {
  storageSet("sttr-resolution", resolution.value);
  resize();
};
let renderer;
try {
  // On a telephone the picture effects smooth the edges; a canvas that does it too would only cost memory and power
  renderer = new THREE.WebGLRenderer({ canvas: $("gl"), antialias: !handheld(), powerPreference: "high-performance" });
} catch (err) {
  setStatus("Your browser cannot show 3D graphics. Turn on hardware acceleration in its settings, or update the graphics driver.", "bad");
  throw err;
}
const asked = new URLSearchParams(location.search); // ?way=light or plain, ?report
let lostEarly = false; // the graphics can go while the circuit is still being built, before anybody below listens
renderer.domElement.addEventListener("webglcontextlost", () => { lostEarly = true; }, { once: true });
const packedPictures = packPictures(renderer.getContext(), LOW_PICTURES);
slimShadows(renderer.getContext());
answerAtOnce(renderer.getContext());
/** three.js counts the pictures of both shader stages together, but warns at the limit of one: for every picture drawn. */
function countBothStages() { renderer.capabilities.maxTextures = renderer.getContext().getParameter(renderer.getContext().MAX_COMBINED_TEXTURE_IMAGE_UNITS); }
countBothStages();
// Each first question waits until the driver has done everything asked of it before. Ask now, before it has a queue of shaders.
renderer.extensions.has("WEBGL_multi_draw");
renderer.capabilities.getMaxAnisotropy();
renderer.debug.checkShaderErrors = false; // three.js would ask the driver about each program and wait for the answer; buildShaders() looks itself
renderer.setPixelRatio(pixelRatio());
if (innerWidth && innerHeight) renderer.setSize(innerWidth, innerHeight, false); // later it would wait behind the shaders
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1; // per-condition, driven by Lighting.update
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap; // single 2048² map (Lighting)
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0e1420); // Lighting owns bg/fog from frame 0
scene.fog = new THREE.Fog(0x0e1420, 150, 480);
const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 2400);

const postFx = new PostProcessPipeline(renderer, scene, camera);
const pictureStore = { get: storageGet, set: storageSet }, graphicsCard = cardOf(renderer.getContext());
if (handheld()) postFx.limitSamples(0); // its dots are too small to need it, and its memory too slow
postFx.setWay(asked.get("way") ?? wayFor(pictureStore, graphicsCard));
let postFxEnabled = storageGet("sttr-postfx") !== "false";
const early = !handheld() && postFxEnabled && postFx.enabled
  ? startupQueue(renderer, camera, scene, postFx, () => !lostEarly) : null;

// Keep the boot barrier: hand control to the browser between CPU-heavy
// stages, then finish every part before adding the finished scene.
function loadingBreak(share) {
  loadMeter.progress(share);
  if (!document.hidden) return globalThis.scheduler?.yield?.() ?? new Promise(resolve => setTimeout(resolve, 0));
}
async function buildDuringLoad(build) {
  for (let answer; ;) {
    const step = build.next(answer);
    if (step.done) return step.value;
    answer = await (step.value.wait ?? loadingBreak(step.value)); // it waits for a worker, or only lets the page breathe
  }
}

await loading("track", "Laying the track surface…");
const models = handheld() ? undefined : modelsAhead(trackBuf);
const spectators = early ? beginCrowd() : undefined;
if (early) { early.roots(...spectators.system.slow); askForSkyMap(renderer, postFx._sceneRT); await loadingBreak(0.02); }
const trackGroup = await buildDuringLoad(buildTrackSections(track));
scene.add(trackGroup);
// A living road (track feature bit 4, docs/ROAD-SURFACE.md section 8): the single things of the file, for the sound of a
// wheel that reaches one, and the grain of the ground for wheel and pad. The picture is in the track group already.
const roadMap = (() => { try { return parseSurfaceMap(track.bytes); } catch { return null; } })();
const livingRoad = !!roadMap?.stations && (roadMap.features & 16) !== 0;
const roadWatch = livingRoad ? new RoadWatch(track, roadMap) : null;
const roadThingCue = (thing, wheel, left, speed) =>
  audio.detail?.thing?.(thing.kind, Math.min(1, Math.abs(thing.height) / 0.014) * Math.min(1, speed / 35), left);
let roadGrain = 0; // mean of the two front tyres, from the last tick
early?.roots(trackGroup);
// Plan the circuit while its pictures are arriving and before the car's
// shader batch competes with this calculation. Reuse the same layout below.
if (early) await loadingBreak(0.97);
const plannedLayout = early ? buildWorldLayout(track, trackHash) : null;
// Trackside dressing — trees, tire barriers, gantry, brake boards — all
// seeded from the track hash so placement is deterministic per track.
await loading("assets", "Fetching the car and the mountains…");
const [heroAssets, gisMountain] = await Promise.all([heroAssetsPromise, gisPromise, tracksidePictures]);
const plainWorld = !gisMountain || Object.values(heroAssets).some((part) => !part);
await loading("car", "Preparing the AR-01…");
setStaticWheelLoad(CAR.weightN / 4); // the tyres sit on the road as deep as in the kernel
let carPaint = cleanPaint(null); // the player's own paint: "team" three times is the paint of the team
try { carPaint = cleanPaint(JSON.parse(storageGet("sttr-paint") || "null")); } catch {}
let activeTeamLivery = paintTeam(resolveTeamLivery(storageGet("sttr-team-livery") || DEFAULT_TEAM_ID), carPaint);
// The steering wheel is built once for the picture level the game starts with
const wheelDetail = ["low", "medium", "high"].includes(storageGet("sttr-picture")) ? storageGet("sttr-picture") : firstLevel();
const car = buildCar(activeTeamLivery, 1, false, true, heroAssets, { wheelDetail }); // deformable body for crash denting
early?.roots(car);
await loading("land", "Building the paddock and landscape…");
const ambience = await buildDuringLoad(buildScenery(track, trackHash, { ...heroAssets, gis: gisMountain },
  { prepare: early?.scenery, plannedLayout, models, crowd: spectators }));
if (early) performance.mark("startup:early-programs", { detail: renderer.info.programs.length });
scene.add(ambience);
const drones = courseDrones(track), aerial = new DroneCamera(track);
scene.add(drones.root);
// Now and then a racing drone chases a fight or the leader for television. In races only, and nothing in the race knows of it.
const chaser = new ChaseDrone(track, (Date.now() & 0xffffff) | 1), _chaseRows = [], _chaseRace = { on: false, calm: false };
let chaserOnAir = false;
scene.add(chaser.mesh);
function flyChaser(dt, inPits) {
  if (cameraMode !== "tv") chaserOnAir = false; // seen from another seat it is outside, and heard
  const live = started && !viewer && !raceReplayViewer && !online?.race && isLiveAiRace(), cars = aiRace.cars;
  _chaseRace.on = live && (aiRace.phase === "racing" || aiRace.phase === "cooldown");
  _chaseRace.calm = _chaseRace.on && aiRace.phase === "racing" && !aiRace.vsc?.active && !aiRace.sc?.on && !(rescue?.caution?.level > 0) && !carGivenUp && lighting.wetness < 0.55;
  if (_chaseRace.on) {
    const n = cars.length;
    while (_chaseRows.length < n + 1) _chaseRows.push({ total: 0, speed: 0, s: 0, lateral: 0, out: true, player: false });
    _chaseRows.length = n + 1;
    for (let i = 0; i < n; i++) {
      const c = cars[i], r = _chaseRows[i];
      r.out = !c.mesh || c.retired || c.finished || c.pitPhase !== "track"; r.player = false; r.total = c.totalDist; r.speed = c.v;
      if (!r.out) chaser.place(r, c.s, c.mesh.position);
    }
    const me = _chaseRows[n];
    me.out = !car.visible || aiRace.playerFinishTimeMs !== null || inPits; me.player = true; me.total = aiRace.playerTotalDist || 0; me.speed = curr.speed;
    chaser.place(me, (curr.lapProgress || 0) * chaser.length, car.position);
  }
  chaser.update(dt, _chaseRows, _chaseRace);
}
track.resetTrackEvolution?.();
track.readRoadState?.(sim.roadState(), true); // the marbles of a road that changes, before anybody drives
const raceDayWorldGroup = ambience.children.find(
  (c) => c?.userData?.getPitCornerWorldPos || c?.userData?.updatePitCrewState,
) || null;
function syncPitBox3D(active, servicing = false, released = false, prog = 0, cornerProg = null, compound = null, job = null) {
  if (raceDayWorldGroup?.userData?.setPitBoxState) {
    raceDayWorldGroup.userData.setPitBoxState(active, servicing, released, prog, cornerProg, compound, job);
  } else {
    ambience.userData.setPitBoxState?.(active, servicing, released, prog);
  }
}
const _infoBoardSectorBestsMs = [0, 0, 0];
const _infoBoardSectorStates = [0, 0, 0];
const _infoBoardCarPos = [0, 0, 0];
const _infoBoardGhostPos = [0, 0, 0];
let raceTiming = null;
const trialTiming = {
  peak: 0,
  get best() { return bestMs; },
  get last() { return lastMs; },
  get sectors() { return sectorBests; },
};
function runTiming() { return balanceTest ?? raceTiming ?? trialTiming; }
let _infoBoardLastRawName = null;
let _infoBoardCachedCode = "YOU";
const _infoBoardState = {
  mode: "grid",
  venue: ambience.userData.venue || "APEX CIRCUIT",
  lap: 1,
  totalLaps: 1,
  flagMode: 0,
  wet: false,
  weatherKey: "midday",
  speedUnit: "km/h",
  liveSpeedKmh: 0,
  speedTrapKmh: 0,
  bestMs: null,
  lastMs: null,
  optimalMs: null,
  sectorBests: _infoBoardSectorBestsMs,
  sectorStates: _infoBoardSectorStates,
  standings: null,
  boardEntries: null,
  carPos: _infoBoardCarPos,
  ghostPos: null,
  aiDots: null,
  playerCode: "YOU",
  playerHexCss: "#e83428",
  playerRank: null,
  timeSec: 0,
};
// Register every visible trackside structure as a deterministic Box3D / frangible
// collider inside sim.wasm (0 impact on clean-lap replay hashes; 100% real-world collisions!).
if (ambience.userData.worldColliders?.length) {
  sim.registerColliders?.(ambience.userData.worldColliders);
}

scene.add(car);
// Cosmetic crash deformation (SOFTBODY.md Phase 1). Only the player car owns a
// Crumple; the ghost keeps its own pristine geometries and gets none.
await loadingBreak(0.97);
const crumple = new Crumple(car);
const ghostCar = buildCar(0xbfd9ff, 0.35, true, false, heroAssets, { shape: activeTeamLivery.id }); // translucent, with static wheels
ghostCar.visible = false;
ghostCar.userData.ghost = true; // nobody sits in it
scene.add(ghostCar);
// Cache ghost translucent paint materials & depth-prepass meshes once for smooth proximity fade (zero per-frame alloc/needsUpdate)
const ghostFadeMats = [];
const ghostDepthMeshes = [];
ghostCar.traverse((obj) => {
  if (!obj.isMesh || !obj.material) return;
  const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
  let isDepthPrepass = obj.name === "AR-01 / reference depth";
  for (const m of mats) {
    if (m && m.colorWrite === false) isDepthPrepass = true;
    if (m && m.transparent && m.colorWrite !== false) {
      ghostFadeMats.push({ mat: m, base: m.opacity ?? 0.35 });
    }
  }
  if (isDepthPrepass) ghostDepthMeshes.push(obj);
});

// Precompute O(1) per-station trackside wall / pit-wall / gantry acoustic proximity lookup (zero per-frame alloc)
const wallProximity = (() => {
  const S = track.S;
  const leftDist = new Float32Array(S).fill(99);
  const rightDist = new Float32Array(S).fill(99);
  const sideX = new Float32Array(S);
  const sideZ = new Float32Array(S);
  for (let i = 0; i < S; i++) {
    const u = track.up[i], t = track.tangent[i];
    let sx = u[1] * t[2] - u[2] * t[1];
    let sz = u[0] * t[1] - u[1] * t[0];
    const len = Math.hypot(sx, sz) || 1;
    sideX[i] = sx / len;
    sideZ[i] = sz / len;
    // Start/finish straight pit wall & grandstand corridor
    if (i < 18 || i > S - 18) {
      const pitWall = track.width[i] * 0.5 + 2.4;
      leftDist[i] = Math.min(leftDist[i], pitWall);
      rightDist[i] = Math.min(rightDist[i], pitWall);
    }
  }
  const projectBarrier = (px, pz, halfX, halfZ, span = 2) => {
    const step = S > 200 ? 4 : 1;
    let bestS = 0, bestD2 = Infinity;
    for (let i = 0; i < S; i += step) {
      const c = track.center[i];
      const d2 = (px - c[0]) * (px - c[0]) + (pz - c[2]) * (pz - c[2]);
      if (d2 < bestD2) { bestD2 = d2; bestS = i; }
    }
    if (step > 1) {
      const base = bestS;
      for (let k = -step; k <= step; k++) {
        const i = (base + k + S) % S;
        const c = track.center[i];
        const d2 = (px - c[0]) * (px - c[0]) + (pz - c[2]) * (pz - c[2]);
        if (d2 < bestD2) { bestD2 = d2; bestS = i; }
      }
    }
    if (bestD2 > 26 * 26) return;
    const c = track.center[bestS];
    const lat = (px - c[0]) * sideX[bestS] + (pz - c[2]) * sideZ[bestS];
    const thickness = Math.min(halfX || 0.5, halfZ || 0.5);
    const wallOff = Math.max(track.width[bestS] * 0.5 + 0.4, Math.abs(lat) - thickness);
    const arr = lat >= 0 ? leftDist : rightDist;
    for (let k = -span; k <= span; k++) {
      const idx = (bestS + k + S) % S;
      if (wallOff < arr[idx]) arr[idx] = wallOff;
    }
  };
  if (Array.isArray(track.props) && track.props.length) {
    for (let p = 0; p < track.props.length; p++) {
      const prop = track.props[p];
      projectBarrier(prop.pos[0], prop.pos[2], prop.half[0], prop.half[2], 2);
    }
  }
  const wCols = ambience.userData.worldColliders;
  if (Array.isArray(wCols) && wCols.length) {
    for (let i = 0; i < wCols.length; i++) {
      const col = wCols[i];
      // Concrete walls (1), Armco guardrails (2), tire walls / pit structures (4)
      if (col.kind !== 1 && col.kind !== 2 && col.kind !== 4) continue;
      const hx = col.half?.[0] ?? 0.6, hz = col.half?.[2] ?? 0.6;
      const span = Math.min(6, Math.max(2, Math.round(Math.max(hx, hz) * 0.35)));
      projectBarrier(col.pos[0], col.pos[2], hx, hz, span);
    }
  }
  const stands = ambience.userData.grandstands;
  if (Array.isArray(stands) && stands.length) {
    for (let i = 0; i < stands.length; i++) {
      const st = stands[i];
      projectBarrier(st.x, st.z, Math.min(4, (st.radius || 10) * 0.25), Math.min(4, (st.radius || 10) * 0.25), 4);
    }
  }
  return { leftDist, rightDist, sideX, sideZ, gantryX: track.center[0][0], gantryZ: track.center[0][2] };
})();

const wheelMeshes = [];
for (let i = 0; i < 4; i++) {
  const holder = buildWheel(1, activeTeamLivery.rimLipHex, i >= 2); // racing slicks, wider at the back, and rim
  holder.userData.setSide?.(i % 2 ? 1 : -1); // the face looks away from the car
  holder.userData.isPlayerWheel = true;
  scene.add(holder);
  wheelMeshes.push(holder);
}
await loadingBreak(0.98);
const wheelRoad = {
  kappa: ambience.userData.layout?.kappa, lineOff: trackGroup.userData.lineOff,
  paveAt: ambience.userData.city?.paveAt,
};
const effects = new RaceEffects(scene, track, wheelRoad);
// 6-DOF tumbling detached car parts, rolling wheels, and destructible environment debris
// (preallocated at boot and prewarmed below — zero mid-drive WebGL compiles or allocs).
const destruction = new DestructionManager(scene, car, wheelMeshes, ambience, track, effects, buildWheel);
destruction.setTeamPalette?.(activeTeamLivery.primaryHex, activeTeamLivery.accentHex);

// Living crowd: hero spectators, race-day vignettes and race reactions in the stands, concourses,
// fan zones and pit lane. Presentation only (zero colliders, zero sim.wasm impact). Constructed
// before Lighting so its one-time shadow traversal and prewarmScene() both see the crowd meshes.
await loadingBreak(0.985);
const _displaced = new Map(); // id -> was it still moving when last drawn
ambience.userData.displacedObjects = _displaced;
let crowdLife = null;
try {
  // A new seed every visit (presentation only: nothing here reaches the sim or lap verification)
  crowdLife = new CrowdLife({ scene, ambience, THREE, effects, applyWorldAtmosphere, layout: ambience.userData.layout, track, seed: (Date.now() >>> 0) || 1 });
  if (crowdLife?.root && !crowdLife.root.parent) scene.add(crowdLife.root);
} catch (err) {
  console.warn("[crowd-life] disabled:", err);
  crowdLife = null;
}
// The families at the RV camps and the emergency services. Both borrow their people from crowdLife, follow
// its rules (presentation only, before Lighting so prewarm sees them) and may fail without taking the game down.
const worldLayout = ambience.userData.layout ?? null;
let campLife = null, rescue = null;
if (crowdLife && worldLayout) {
  const shared = { THREE, scene, ambience, layout: worldLayout, track, effects, crowdLife, applyWorldAtmosphere, seed: (Date.now() >>> 0) || 1 };
  try {
    campLife = new CampLife(shared);
    if (campLife.root && !campLife.root.parent) scene.add(campLife.root);
    crowdLife.relay = campLife; // the camps hear whatever the stands are told, also by the rescue crews
  } catch (err) {
    console.warn("[camp-life] disabled:", err);
    campLife = null;
  }
  await loadingBreak(0.99);
  try {
    rescue = new RescueDirector(shared);
    if (rescue.drivers) {
      // What a driver and his pit wall say after a crash; only for the player's own car
      rescue.drivers.playerPortrait = () => Math.max(reception({ previous: storageGet(PORTRAIT_KEY) }).portrait, career?.licence?.().level ?? 0);
      rescue.drivers.onRadio = (e) => { if (e.byPlayer) showRaceRadio(e.text, e.who === "pit" ? "pit-wall" : "driver", { code: "crash", priority: 2 }); };
    }
    if (rescue.medical) rescue.medical.onSay = (e) => sayAtWreck(e);
    if (rescue.root && !rescue.root.parent) scene.add(rescue.root);
    rescue.prepare?.();
    rescue.onCarFireOut = (index) => { if (index < 0) effects.suppressEngineFire?.(1); };
  } catch (err) {
    console.warn("[rescue] disabled:", err);
    rescue = null;
  }
}
destruction.setColliders?.(ambience.userData.worldColliders ?? [], worldLayout);
const _landVel = new THREE.Vector3();
ambience.userData.onSceneryLanded = (tag, pos, speed) => {
  const k = Math.min(1, (speed || 0) / 14);
  audio.structureCrash?.(tag, 0.25 + 0.6 * k, pos);
  effects.emitDustCloud?.(pos, _landVel, 0.3 + 0.7 * k);
};

// APEX lighting core (cosmetic; auto = local clock; L cycles the five
// conditions). Owns sky dome + sun disc, PMREM sky IBL, dynamic wet tarmac,
// shadow-casting key light, hemisphere fill and exposure.
// Constructed AFTER every scene mesh (car, wheels, track, ambience) so its
// one-time shadow cast/receive traversal sees them all.
await loading("light", "Setting up lighting and reflections…");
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
const rivalGround = (x, z, station) => trackGroup.userData.ribbonHeight(x, z, station)
  ?? ambience.userData.sampleGroundHeight(x, z);
const updateShadow = contactPatch(scene, rivalGround, _stationFromXZ);
if (rescue) rescue.floorAt = (x, z) => rivalGround(x, z, _stationFromXZ(x, z)); // the road as it is drawn, with its kerbs: for what the crews lay on it
// Pre-allocated AI rival contact shadows (zero runtime geometry/material allocs; layer 0 only).
const aiContactPatches = Array.from({ length: 8 }, () => {
  const patch = createContactPatch(scene, rivalGround);
  patch.setVisible(false);
  return patch;
});
const rivalFootprint = (i, mesh, station) => aiContactPatches[i]?.followRival(mesh, lighting.wetness, station);
// Pre-filtered chase-camera obstruction lists (trees + tall walls/grandstands/boulders + concrete pit walls).
const chaseTreeColliders = [];
const chaseSolidColliders = [];
/** Movable solids by collider id, and every world collider by id (to know what was hit). */
const _movableSolids = new Map();
const _worldColliderById = new Map();
{
  const allCol = ambience.userData.worldColliders;
  if (allCol && allCol.length) {
    for (let i = 0; i < allCol.length; i++) {
      const c = allCol[i];
      _worldColliderById.set((c.id ?? i) >>> 0, c);
      if (c.kind === 10 && (c.half?.[1] ?? 0) >= 1.25) {
        const solid = { pos: [c.pos[0], c.pos[1], c.pos[2]], yaw: c.yaw, half: c.half, home: c };
        _movableSolids.set((c.id ?? i) >>> 0, solid);
        chaseSolidColliders.push(solid);
      } else if (c.kind === 3) {
        chaseTreeColliders.push(c);
      } else if (c.kind === 2) {
        const hy = c.half?.[1] ?? 0;
        const maxPlan = Math.max(c.half?.[0] ?? 0, c.half?.[2] ?? 0);
        if (hy >= 1.25 && String(c.owner ?? "").startsWith("stand:")) {
          // The rigid steps begin behind the front wall and its glass; the camera has to stay in front of those
          const f = 1.1, sy = Math.sin(c.yaw || 0), cy = Math.cos(c.yaw || 0);
          chaseSolidColliders.push({
            pos: [c.pos[0] - sy * f, c.pos[1], c.pos[2] - cy * f], yaw: c.yaw, half: [c.half[0], c.half[1], c.half[2] + f],
          });
        } else if (hy >= 1.25) {
          chaseSolidColliders.push(c);
        } else if (hy >= 0.45 && maxPlan >= 6.0) {
          // Concrete pit wall + debris catch-fence (~3.6 m visual occlusion height):
          // shallow wrapper for camera pullback ONLY — NEVER mutates ambience.userData.worldColliders!
          const py = c.pos?.[1] ?? 0;
          chaseSolidColliders.push({
            pos: c.pos,
            yaw: c.yaw,
            half: c.half,
            camTopY: Math.max(py + hy, py - hy + 3.6),
          });
        }
      } else if (c.kind === 4 && (c.half?.[1] ?? 0) >= 1.25) {
        chaseSolidColliders.push(c);
      }
    }
  }
}
let angle = 0;
const orbit = {yaw:0, pitch:0};
function syncCamPips() {
  const pips = $("camPips")?.children;
  if (!pips) return;
  for (let i = 0; i < pips.length; i++) pips[i].classList.toggle("on", i === angle);
}
function turnGrid(step) {
  angle = (angle + step + 3) % 3;
  orbit.yaw = orbit.pitch = 0;
  syncCamPips();
}
syncCamPips();
orbitDrag($("grid"),orbit,()=>!started && !gridBlocked());
lighting.setMood(moodFor(trackHash, track)); // every circuit has its own light, until the player chooses another
lighting.override = "today";
// Light and weather are looks: the road is as dry or as wet as the session was started. "day" is what the circuit
// brings; otherwise a situation of weather-state.js, or one of the plain lights of lighting.js.
const weatherNorth = circuitNorth(trackHashHex, az => sunAheadShare(track, az));
let lightChoice = "day", weatherPlan = null, weatherBeat = -1, weatherHeld = null, weatherShift = 0;
// The weather is worked out on a slow beat and the light glides from one beat to the next; the map of reflections is
// drawn again every few beats, because that costs about a picture's worth of work
const WEATHER_BEAT = 4, WEATHER_BAKE = 5;
const weatherLook = seconds => lookOf(weatherAt(weatherPlan, seconds), { wet, north: weatherNorth });
function showWeather(key) {
  // Time runs in the weather: the sun moves, clouds and rain come and go. A ranked lap is driven in one light
  const plan = (rankSelected || rankThisRun ? planWeather : runningWeather)(key, gisSite, trackHashHex);
  if (!plan || plan.wet !== wet) return false;
  weatherPlan = plan;
  weatherBeat = -1;
  weatherHeld = null;
  weatherShift = 0;
  lighting.setWeather(weatherLook(0), plan.name);
  lighting.clouds?.redrawNow(true); // a chosen sky is there at once; only running weather fades from picture to picture
  lighting.skyTime = plan.pace || plan.fronts.length ? 0 : null;
  lighting.override = "weather";
  return true;
}
/**
 * Seconds of the session that its weather goes by: the ticks of the run, which a recording of it counts again, and
 * the clock of a race. Never the clock of the PC: the same second shows the same sky to everybody.
 */
const weatherSeconds = () => raceReplayViewer ? raceReplayViewer.timeSec
  : viewer ? viewer.recording.tape.time * DT_MS * 0.001
  : isLiveAiRace() ? aiRace.raceElapsedMs * 0.001 : ticks.length * DT_MS * 0.001;
/** Once a picture, before the light is set. */
function runWeather() {
  if (lighting.override !== "weather" || lighting.skyTime === null || weatherHeld !== null) return;
  const seconds = Math.max(0, weatherSeconds() + weatherShift), beat = Math.floor(seconds / WEATHER_BEAT);
  if (beat !== weatherBeat) {
    const on = beat === weatherBeat + 1 && lighting.weatherNext; // the end of the last beat is the begin of this one
    lighting.setWeather(on || weatherLook(beat * WEATHER_BEAT), weatherPlan.name, weatherLook((beat + 1) * WEATHER_BEAT), !on || beat % WEATHER_BAKE === 0);
    weatherBeat = beat;
  }
  lighting.weatherShare = seconds / WEATHER_BEAT - beat;
  lighting.skyTime = seconds;
}
function setLight(choice) {
  if (situation(choice) && showWeather(choice)) lightChoice = choice;
  else if (!wet && choice !== "wet" && choice !== "today" && Object.hasOwn(lightNames, choice)) {
    lighting.override = choice === "auto" ? null : choice;
    lightChoice = choice;
  } else {
    lightChoice = "day";
    if (wet) showWeather(dayWeather(trackHashHex, gisSite, true).key);
    else lighting.override = "today";
  }
}
const lightChoices = () => ["day", ...situationsFor(gisSite, wet).map(s => s.key), ...(wet ? [] : ["auto"])];
const lightLabel = () => lighting.override === "weather" ? weatherPlan.name : lighting.override === "today" ? lighting.mood.name : lightNames[lighting.override ?? "auto"];
const LIGHT_KEPT = () => wet ? "sttr-rain-look" : "sttr-condition";
// Distance thresholds only. Changing the mirror layout reallocates its target.
function setPeopleDetail(level) {
  crowdLife?.setDetail(level);
  campLife?.setDetail(level);
}
/** How much the picture shows: "low", "medium" or "high". Builds no shaders; low halves pictures, so it is a matter for the menu. */
function setPictureQuality(level) {
  lighting.setQuality(level);
  postFx.setQuality(level);
  ambience.userData.setDetail(level);
  setPeopleDetail(level);
  car.userData.setLiveryDetail?.(level !== "low");
  car.userData.setWheelDetail?.(level);
  car.userData.mirrorEconomy = level === "low";
}
const ownPicture = () => (["low", "medium", "high"].includes(storageGet("sttr-picture")) ? storageGet("sttr-picture") : null);
let graphics = null;
const pictureQuality = () => ownPicture() ?? graphics?.level ?? firstLevel();
setPictureQuality(pictureQuality());
$("graphicsLevel")?.addEventListener("click", (e) => {
  const asked = e.target.closest("button")?.dataset.quality;
  if (!asked) return;
  storageSet("sttr-picture", asked);
  graphics?.choose(asked);
  setPictureQuality(pictureQuality());
});
let syncTimingBottom = null;
const _vmRect = { x: 0, y: 0, w: 0, h: 0, valid: false };

function resize(always = true) {
  if (!innerWidth || !innerHeight) return; // mid-layout; the frame guard retries
  const pr = pixelRatio(), cv = renderer.domElement;
  if (always || renderer.getPixelRatio() !== pr || cv.width !== Math.floor(innerWidth * pr) || cv.height !== Math.floor(innerHeight * pr)) {
    renderer.setPixelRatio(pr); // scaling can change at runtime
    renderer.setSize(innerWidth, innerHeight, false);
  }
  postFx.setSize(innerWidth, innerHeight, pr);
  camera.aspect = innerWidth / innerHeight; // aspect-native: 32:9 just works
  camera.updateProjectionMatrix();
  syncTimingBottom?.();
  refreshVirtualMirrorRect();
}
addEventListener("resize", resize);
resize(false); // the canvas had its size before the driver was busy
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

// Sliders describe the next start. The current settings stay fixed through
// pauses and crossing the line, even if another tab changes local storage.
const carKey = "sttr-car-setup-v2";
let nextCar = STOCK, runCar = STOCK;
try {
  const saved = JSON.parse(localStorage.getItem(carKey));
  if (validSetup(saved)) nextCar = saved;
} catch { /* private browsing still allows a session setup */ }
for (const [key, id, label] of [
  ["wing", "carWing", n => n > 0 ? "+" + n : String(n)],
  ["bias", "carBias", n => (58 + n) + "%"],
  ["gearing", "carGearing", n => (100 + n * 2) + "%"],
]) {
  const field = $(id), value = $(id + "Val");
  field.value = nextCar[key];
  value.textContent = field.ariaValueText = label(nextCar[key]);
  field.addEventListener("input", () => {
    const n = field.valueAsNumber;
    nextCar = { ...nextCar, [key]: n };
    value.textContent = field.ariaValueText = label(n);
    try { localStorage.setItem(carKey, JSON.stringify(nextCar)); } catch {}
  });
}

function startCarSetup() {
  runCar = balanceTest?.setup.car ?? nextCar;
  sim.setSetup(runCar);
  if (balanceTest) applyTestBalance(sim, balanceTest.setup);
  input.setCarSetup(runCar);
}

// ---------------------------------------------------------------- ghost (PB)
// Different handling builds must never share records or stale sectors.
const eventKey = `${trackHashHex}-${Sim.build}-w${WORLD_LAYOUT_VERSION}${wet ? "-wet" : ""}`;
const BEST_KEY = `sttr-best-${eventKey}`;
const SECT_KEY = `sttr-sectors-${eventKey}`;
let ghostPath = null; // where the ghost is at each tick, worked out before the lap: no second kernel runs along
let ghost = null; // {lapTicks, ticks: DataView-able bytes, progress: Float32Array}
let ghostIdx = 0;
let guideRecording = null; // One validated tape, scoped to this track, surface and WASM build.
let ghostPrev = null;
let ghostCurr = null;
const _ghostA = { pos: [0, 0, 0], quat: [0, 0, 0, 1], speed: 0, tick: 0 };
const _ghostB = { pos: [0, 0, 0], quat: [0, 0, 0, 1], speed: 0, tick: 0 };
const pace = new PaceBook(BEST_KEY, trackBuf, practice, wet);
pace.onStoreFailure = (text) => setStatus(text, "warn");
await pace.restore(trackHash);

// The laps the game brings along: fixed medals, and a ghost for whoever has no lap of their own yet.
let house = null, houseGhost = null;
const houseReady = wet || (!pastCircuit && globalThis.apexNoHouse) ? Promise.resolve() : (async () => {
  house = pastCircuit ? pastCircuit.house : await houseLaps.load(trackHashHex, Sim.build);
  const lap = pace.best ? null : houseLaps.ghostFor(house);
  if (!lap) return;
  const reference = await pace.ghostOf(await lap.log(), trackHash);
  houseGhost = Object.assign(reference, { driver: lap.name, medal: lap.medal });
})().catch(() => { /* then there is no ghost, as before */ });
houseReady.then(() => setTimeout(() => syncRaceConfigUI?.(), 0)); // the field goes by the author's lap, and so does the estimate

/** Null when this run counts for the standings, otherwise why it does not. */
let runChanged = false; // the next circuit was live already when this lap began
let lapLimits = false;
const lapWatch = new LapWatch(track);
function unranked() {
  return whyUnranked({
    localTools: localServer, free: freeRun, own: !!pastCircuit?.own, archive: !!pastCircuit, wet, corner: !!drill, race: isLiveAiRace(),
    circuitChanged: runChanged, limits: lapLimits, rescue: rescueTouched, tainted: runTainted,
  });
}

/** One of the house laps as a ghost, or null when this circuit has none. */
async function houseRival(level) {
  const lap = house?.laps.find((l) => l.medal === level);
  if (!lap) return null;
  if (houseGhost?.medal === level) return houseGhost;
  return Object.assign(await pace.ghostOf(await lap.log(), trackHash), { driver: lap.name, medal: level });
}
const MEDAL_NAMES = { bronze: "Bronze", silver: "Silver", gold: "Gold", author: "Apex" };
function takeRival(rival, name, rank = null, key = null) {
  sessionGhost = rival;
  sessionGhostName = name;
  sessionGhostRank = rank;
  sessionGhostPubkey = key;
  syncOptions();
}
/** Fetch a lap as the ghost of the next run, without starting one. No entry and no level give the own ghost back. */
async function armGhost(entry, rank = null, level = null) {
  const request = ++replayId;
  if (!entry && !level) return takeRival(null, null);
  try {
    const rival = level ? await houseRival(level)
      : await pace.ghostOf(await fetchReplay(entry.pubkey.slice(0, 16), trackHashHex, entry.ms, eventKey), trackHash);
    if (!rival || request !== replayId || (started && !frozen)) return;
    takeRival(rival, level ? `${MEDAL_NAMES[level]} house lap` : entry.name, level ? null : rank, level ? "house " + level : entry.pubkey);
  } catch { /* The own ghost stays. */ }
}
/** The run against a house lap, straight from the standings or the result page. */
async function raceHouse(level) {
  const request = ++replayId;
  try {
    setStatus("Loading the lap…");
    const rival = await houseRival(level);
    if (!rival || request !== replayId || (started && !frozen)) return;
    if (!(await readyToStart()) || request !== replayId || (started && !frozen)) return;
    takeRival(rival, `${MEDAL_NAMES[level]} house lap`, null, "house " + level);
    await resetRun({ countdownMs: 3000 });
    setStatus(`Beat ${fmtMs(Math.round(rival.lapTicks * DT_MS))}. Restart keeps this rival.`, "ok");
  } catch (err) {
    if (request === replayId) setStatus(`That lap could not be loaded. ${err.message}`, "bad");
  }
}
/** Download a leaderboard lap and race it as the ghost. */
async function raceReplay(entry, rank = null) {
  const request = ++replayId;
  try {
    setStatus(`Loading the lap of ${entry.name}…`);
    const buf = await fetchReplay(entry.pubkey.slice(0, 16), trackHashHex, entry.ms, eventKey);
    const rival = await pace.ghostOf(buf, trackHash);
    if (request !== replayId || (started && !frozen)) return;
    if (!(await readyToStart()) || request !== replayId || (started && !frozen)) return;
    takeRival(rival, entry.name, rank, entry.pubkey);
    await resetRun({ countdownMs: 3000 });
    setStatus(`Beat ${entry.name}: ${fmtMs(entry.ms)}. Restart keeps this rival.`, "ok");
  } catch (err) {
    if (request === replayId) setStatus(`That lap could not be loaded. ${err.message}`, "bad");
  }
}

// ---------------------------------------------------------------- game state
const input = new Input();
const behavior = new RuntimeBehaviorCollector();
input.onBehaviorKey = (code, down, isTrusted, atMs) => behavior.recordKeyEvent(code, down, isTrusted, atMs);
input.onLevel = (level) => { behavior.setAssist(level); syncOptions(); };
input.canOfferHelp = () => started && !hold && !frozen && !viewer && !raceReplayViewer
  && !online?.race && !isLiveAiRace() && !photo.active && !carGivenUp;
useNames(input.bindings);
const ranked = !practice && !pastCircuit; // eligibility, independent of a driver's opt-in
const rotation = new RotationWatch({ track: trackHashHex, sim: Sim.build, event: ranked ? eventKey : null });
let rankSelected = false, rankThisRun = false, resumedOutbox = false;
function selectRanked(on) {
  const was = rankSelected;
  rankSelected = on && ranked && !rotation.changed;
  // A ranked lap is driven in the light the day brings, the same for everybody
  if (was !== rankSelected) setLight(rankSelected ? "day" : storageGet(LIGHT_KEPT()));
  $("btnRanked").setAttribute("aria-checked", String(rankSelected));
  $("rankTag").textContent = rankSelected ? "On" : "Off";
}
$("btnRanked").onclick = () => { selectRanked(!rankSelected); syncOptions(); };
const sessionMgr = new SessionManager({
  fetchFn: async () => {
    const answer = await lapApi.fetchSession(AbortSignal.timeout(1200));
    rotation.see(answer);
    if (answer?.event !== eventKey || answer.track !== trackHashHex || answer.sim !== Sim.build) return null;
    return answer;
  },
});
input.setVirtualPads(hidVirtualPads);
input.attachSim(sim); // auto-gearbox reads sim.rpm()/sim.gear() thresholds (DRIVETRAIN §6)
input.brakeHelp.load(track, wet);
// Reopen previously-granted WebHID input devices (permission persists).
autoReconnectHid().then((n) => {
  if (n) $("calMsg").textContent = `${n} WebHID device(s) reconnected — bindings ready`;
});
const minimap = new Minimap($("minimap"), track);
minimap.setPitLane?.(ambience.userData.pitLane);
let telemetry = new TelemetryHUD($("telemetryCanvas"));
const audio = new EngineAudio();
audio.setSurroundings(track, ambience.userData.worldColliders, {
  gravelMask: ambience.userData.gravelMask,
  runoff: {
    ...wheelRoad, biome: worldLayout?.biome,
    sCum: trackGroup.userData.microSync?.sCum,
    gravel: ambience.userData.gravelBed,
  },
  roofs: [{ x: wallProximity.gantryX, z: wallProximity.gantryZ }],
});
const cockpitFeel = new CockpitFeel();
const haptics = new GamepadHaptics();

// Blit the live, continuous rear panorama inside the HUD bezel.
const _vmCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const _vmScene = new THREE.Scene();
const _vmUniforms = {
  uMirrorTex: { value: null },
  uMirrorSpan: { value: 1 },
  uWarnL: { value: 0 },
  uWarnR: { value: 0 },
  uExposure: { value: 1.05 },
};
const _vmMat = new THREE.ShaderMaterial({
  uniforms: _vmUniforms,
  depthTest: false,
  depthWrite: false,
  toneMapped: false,
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D uMirrorTex;
    uniform float uMirrorSpan;
    uniform float uWarnL;
    uniform float uWarnR;
    uniform float uExposure;
    varying vec2 vUv;
    vec3 acesFilmic(vec3 x) {
      x = max(x, vec3(0.0));
      const float a = 2.51;
      const float b = 0.03;
      const float c = 2.43;
      const float d = 0.59;
      const float e = 0.14;
      return clamp((x * (a * x + b)) / max(x * (c * x + d) + e, vec3(1e-5)), 0.0, 1.0);
    }
    vec3 linearToSRGB(vec3 c) {
      vec3 safe = max(c, vec3(0.0));
      vec3 lo = safe * 12.92;
      vec3 hi = 1.055 * pow(max(safe, vec3(1e-6)), vec3(1.0 / 2.4)) - 0.055;
      return mix(lo, hi, step(vec3(0.0031308), safe));
    }
    void main() {
      // Seamless single-camera wide rearview horizontally mirrored like an automotive center mirror.
      // The HUD is wider than the camera. Crop sky instead of stretching cars.
      vec2 uv = vec2(mix(0.996, 0.004, vUv.x), mix(0.004, 0.996, vUv.y * uMirrorSpan));
      vec3 col = texture2D(uMirrorTex, uv).rgb;
      col = acesFilmic(max(col, vec3(0.0)) * max(uExposure, 0.1));
      col = linearToSRGB(col);
      float edgeV = smoothstep(0.0, 0.08, vUv.y) * (1.0 - smoothstep(0.92, 1.0, vUv.y));
      col *= (0.90 + 0.10 * edgeV);
      float leftGlow = (1.0 - smoothstep(0.0, 0.11, vUv.x)) * clamp(uWarnL, 0.0, 1.0);
      float rightGlow = smoothstep(0.89, 1.0, vUv.x) * clamp(uWarnR, 0.0, 1.0);
      vec3 warnColL = uWarnL > 0.55 ? vec3(1.0, 0.22, 0.18) : vec3(1.0, 0.72, 0.18);
      vec3 warnColR = uWarnR > 0.55 ? vec3(1.0, 0.22, 0.18) : vec3(1.0, 0.72, 0.18);
      col = mix(col, warnColL, leftGlow * 0.72);
      col = mix(col, warnColR, rightGlow * 0.72);
      gl_FragColor = vec4(col, 1.0);
    }
  `,
});
const _vmGeo = new THREE.PlaneGeometry(2, 2);
const _vmQuad = new THREE.Mesh(_vmGeo, _vmMat);
_vmQuad.frustumCulled = false;
_vmScene.add(_vmQuad);
const _vmSavedVp = new THREE.Vector4();
const _vmSavedSc = new THREE.Vector4();
function refreshVirtualMirrorRect() {
  const el = $("virtualMirror");
  if (!el || el.hidden || !innerWidth || !innerHeight) {
    _vmRect.valid = false;
    return;
  }
  const r = el.getBoundingClientRect();
  if (r.width < 16 || r.height < 12) {
    _vmRect.valid = false;
    return;
  }
  _vmRect.x = Math.round(r.left + 1);
  _vmRect.y = Math.round(innerHeight - r.bottom + 1);
  _vmRect.w = Math.max(2, Math.round(r.width - 2));
  _vmRect.h = Math.max(2, Math.round(r.height - 2));
  _vmRect.valid = true;
}
function blitVirtualMirror() {
  if (!wantsVirtualMirror()) return;
  const tex = car.userData.virtualMirrorTexture;
  if (!tex || !_vmRect.valid) return;
  if (typeof renderer.setViewport !== "function" || typeof renderer.setScissor !== "function") return;
  _vmUniforms.uMirrorTex.value = tex;
  _vmUniforms.uMirrorSpan.value = Math.min(1, 4 * _vmRect.h / _vmRect.w);
  _vmUniforms.uWarnL.value = _warnLeft;
  _vmUniforms.uWarnR.value = _warnRight;
  _vmUniforms.uExposure.value = lighting.currentExposure ?? 1.05;
  const prevAutoClear = renderer.autoClear;
  const prevScissorTest = typeof renderer.getScissorTest === "function" ? renderer.getScissorTest() : false;
  const hasVp = typeof renderer.getViewport === "function";
  const hasSc = typeof renderer.getScissor === "function";
  if (hasVp) renderer.getViewport(_vmSavedVp);
  if (hasSc) renderer.getScissor(_vmSavedSc);
  try {
    renderer.setRenderTarget(null);
    renderer.autoClear = false;
    renderer.setViewport(_vmRect.x, _vmRect.y, _vmRect.w, _vmRect.h);
    renderer.setScissor(_vmRect.x, _vmRect.y, _vmRect.w, _vmRect.h);
    renderer.setScissorTest(true);
    renderer.render(_vmScene, _vmCam);
  } finally {
    renderer.autoClear = prevAutoClear;
    renderer.setScissorTest(prevScissorTest);
    if (hasSc) renderer.setScissor(_vmSavedSc);
    if (hasVp) renderer.setViewport(_vmSavedVp);
  }
}

// Tire glyph: the four wheel rects of the car schematic, order FL FR RL RR.
const TIRE_LABELS = ["FL", "FR", "RL", "RR"];
const tireEls = ["fl", "fr", "rl", "rr"].map((p) => document.querySelector(`#tireTemps .wheel.${p}`));
const tireNumEls = tireEls.map((el) => el?.querySelector(".tNum") ?? null);
const discEls = tireEls.map(el => el?.querySelector(".disc"));
const tireBrkGlowEls = tireEls.map((el) => el?.querySelector(".brkGlow") ?? null);
const tireRingEls = tireEls.map((el) => el?.querySelector(".tRing") ?? null);
const tireCoreEls = tireEls.map((el) => el?.querySelector(".tCore") ?? null);
const tireCompoundEl = $("tireCompound");
const mDmgFwEl = $("mDmgFw"), mDmgEngEl = $("mDmgEng"), mDmgRwEl = $("mDmgRw");
const hudArcFillEl = $("hudArcFill"), hudArcTowEl = $("hudArcTow"), hudArcDrsEl = $("hudArcDrs");
const flankLeftEl = $("flankLeft"), flankRightEl = $("flankRight"), flankRearEl = $("flankRear");
const tvCamPillEl = $("tvCamPill"), tvCamTextEl = $("tvCamText"), reviewDirectorEl = $("reviewDirector");
const _lastTireNumTxt = ["", "", "", ""];
const _lastTireBrkOp = [-1, -1, -1, -1];
const _lastTireState = new Int32Array(4);
const _lastTireUtilDeg = new Int32Array(4);
const _lastTireUtilCol = ["", "", "", ""];
const _lastTireCoreBg = ["", "", "", ""];
let _lastMiniDmgHash = -1;
let _lastTireComp = "";
let _lastArcStep = -1, _lastArcCls = "", _lastArcTow = -1, _lastArcDrs = -1;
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
const hudEl = $("hud");
const comparisonEl = $("comparison");
const gearEl = $("gear"), shiftModeEl = $("shiftMode"), rpmBarEl = $("rpmBar"), rpmFillEl = $("rpmFill");
/** Writes into the text that is there. With a new text the element is empty for a moment, and the browser works out every
 *  style rule again that asks for an empty element somewhere below the page. */
function setText(el, text) {
  const now = el.firstChild;
  if (text && now?.nodeType === 3 && now === el.lastChild) { if (now.data !== text) now.data = text; } else if (el.textContent !== text) el.textContent = text;
}
const lapTimeEl = $("lapTime"), speedEl = $("speed"), sectorIdEl = $("sectorId"), sectorNoteEl = $("sectorNote");
const cornerCueEl = $("cornerCue"), cueNameEl = $("cueName"), cueDistanceEl = $("cueDistance");
const cueActionEl = $("cueAction"), cueSpeedEl = $("cueSpeed"), revsEl = $("revs");
const brakingEl = $("braking"), gasEl = $("gas"), refBrakeEl = $("refBrake"), brakeBiteEl = $("brakeBite"), refGasEl = $("refGas");
const bestValEl = $("bestVal"), lastValEl = $("lastVal"), raceEl = $("race");
const contactForcesEl = $("contactForces"), tireTempsEl = $("tireTemps"), damageEl = $("damage");
const damageDiagramEl = $("damageDiagram"), dmgDiagramPctEl = $("dmgDiagramPct");
const dmgSvgEls = damageDiagramEl ? {
  fwl: $("dmgFwl"), fwr: $("dmgFwr"), nose: $("dmgNose"),
  wfl: $("dmgWfl"), wfr: $("dmgWfr"), tub: $("dmgTub"),
  spl: $("dmgSpl"), spr: $("dmgSpr"), rql: $("dmgRql"), rqr: $("dmgRqr"),
  eng: $("dmgEng"), wrl: $("dmgWrl"), wrr: $("dmgWrr"),
  rw: $("dmgRw"), diff: $("dmgDiff"),
} : null;
const dmgSvgList = dmgSvgEls ? Object.values(dmgSvgEls) : null;
const DMG_SVG_CLASSES = ["dmg-part", "dmg-part warn", "dmg-part crit", "dmg-part off"];
function dmgCode(v, off) {
  return off ? 3 : v >= 0.55 ? 2 : v >= 0.18 ? 1 : 0;
}
function setDmgSvgCls(el, code) {
  if (!el) return;
  const cls = DMG_SVG_CLASSES[code] ?? "dmg-part";
  if (el.className && typeof el.className === "object" && "baseVal" in el.className) {
    el.className.baseVal = cls;
  } else {
    el.setAttribute("class", cls);
  }
}
const _lastWheelDetached = [false, false, false, false];
const _lastTireBg = ["", "", "", ""];
const _impactVisAfter = new Map();
const _impactVisSpeed = new Map();

// ---------------------------------------------------------------- Living crowd reactions (zero GC)
// Reused crowd-life ctx + notify payloads, crash/stand probes and reaction cooldowns.
const _crowdLifeCtx = {
  timeSec: 0, carPos: new THREE.Vector3(), carSpeed: 0, camPos: new THREE.Vector3(), camFwd: new THREE.Vector3(0, 0, -1),
  cockpit: false, racing: false, paused: false, playerPos: 0, totalCars: 0, cheer: 0,
  flagMode: 0, caution: false, leaderIsPlayer: false, rivals: null,
};
const MAX_CROWD_CARS = 4;
const _crowdCars = new Float32Array(MAX_CROWD_CARS * 4); // [x, y, z, speed] of the nearest cars, for the turning heads
const _crowdLifeRivals = Array.from({ length: 4 }, () => ({ pos: new THREE.Vector3(), speed: 0, d2: Infinity }));
const _crowdLifeRivalsOut = [];
const _clCrash = {
  pos: new THREE.Vector3(), severity: 0, colliderKind: -1, nearStand: false, devastating: false, byPlayer: true,
  level: GRADE.TAP, into: "", camp: -1, heldBarrier: false,
};
const _clWreck = { pos: new THREE.Vector3(), level: 0, heldBarrier: false };
const _clFire = { id: 0, pos: new THREE.Vector3(), radius: 3, durationSec: 30 };
const _clOvertake = { pos: new THREE.Vector3(), gained: 1, toP1: false };
const _clPosLost = { pos: new THREE.Vector3(), lost: 1 };
const _clLead = { playerLeads: false, playerLost: false };
const _clNearMiss = { pos: new THREE.Vector3() };
const _clCheck = { win: false, pos: 0 };
const _clPit = { grade: "good" };
const _clCaution = { on: false };
const _clFirePos = new THREE.Vector3();
const _clAiPos = new THREE.Vector3();
const _clUp = new THREE.Vector3(0, 1, 0);
const _contactPos = new THREE.Vector3();
const _contactNrm = new THREE.Vector3();
const _contactDent = new THREE.Vector3();
const _aiPrevSpin = new Float32Array(32);
const _aiPrevDmg = new Float32Array(32);
const _crowdZones = buildCrowdZones(track, ambience.userData.crowdStands, ambience.userData.raceDaySites?.fanZones, {
  camps: ambience.userData.raceDaySites?.rvCamps, banks: worldLayout?.banks, rails: worldLayout?.railCrowds,
});
audio.setCrowdZones?.(_crowdZones, worldLayout?.marshalSites, crowdLife, ambience.userData.nearestFlagMarshal);
const _standHit = makeStandHit();
const _crashGrade = makeCrashGrade();
const _struck = { owner: "", tag: "", mass: 0, broken: false, approach: 0, heldBarrier: false };
const SMASH_STAND_OPTS = { stand: null };
const SMASH_FANZONE_OPTS = Object.freeze({ seats: false, board: true, rail: true });
const _crowdReact = {
  gaspAfter: 0, lastGaspSev: 0, fireAfter: 0, engineFireParkedSec: 0, engineFireLit: false,
  smashCd: new EscalatingCooldown(0.6), crashCd: new EscalatingCooldown(0.35),
  stands: new LeaderStands(), position: new HeldValue(0.5), leader: new HeldValue(0.8), nearMiss: new NearMissWatch(),
  leadCheerAfter: 0, dismayAfter: 0, prevCaution: false, cautionEdgeAt: -99,
  fastPass: false, finalLap: false, flag: false, realYellow: false, prevOffTrack: false, offTrackGaspAfter: 0, standPos: 0, standTotal: 0, lastVisual: 0, thanks: 0, glad: 0,
};

function resetCrowdReactions() {
  const r = _crowdReact;
  r.gaspAfter = r.lastGaspSev = r.fireAfter = r.engineFireParkedSec = 0;
  r.engineFireLit = false;
  r.smashCd.reset();
  r.crashCd.reset();
  r.position.reset(0);
  r.stands.reset();
  r.leader.reset("");
  r.nearMiss.reset();
  r.leadCheerAfter = r.dismayAfter = 0;
  r.prevCaution = false;
  r.cautionEdgeAt = -99;
  r.fastPass = r.finalLap = r.flag = r.realYellow = r.prevOffTrack = false;
  r.offTrackGaspAfter = 0;
  r.standPos = r.standTotal = 0;
  r.lastVisual = r.thanks = r.glad = 0;
  _aiPrevSpin.fill(0);
  _aiPrevDmg.fill(0);
}

// After a reset or a replay jump the stands are re-staffed within a few pictures, once the camera has reached its new
// place and the timeline has been still for a moment (never while driving).
let _crowdSettleAt = Infinity, _crowdSettleSteps = 0;
function resetCrowd(delayMs = 0) {
  rescue?.reset(); // gives its people back before the crowd is cleared
  campLife?.reset();
  crowdLife?.reset?.();
  wreckWatch.reset();
  _wreckSeen.clear();
  vehicleContacts.reset();
  takeBackCar();
  resetCrowdReactions();
  _crowdSettleAt = performance.now() + delayMs;
  _crowdSettleSteps = 0;
}

/** Advance the living crowd, the camps and the rescue crews from the filled _crowdLifeCtx. */
function stepCrowdLife(dtSec, paused, finish = false) {
  const c = _crowdLifeCtx;
  c.paused = paused;
  if (performance.now() >= _crowdSettleAt) {
    _crowdSettleAt = Infinity;
    _crowdSettleSteps = 600;
  }
  if (_crowdSettleSteps > 0) { // over thirty pictures: all at once they made one of 90 ms at every start
    crowdLife.settle?.(c, 20);
    _crowdSettleSteps -= 20;
  }
  const dt = paused ? 0 : dtSec;
  crowdLife.update?.(dt, c);
  campLife?.update(dt, c); // after crowdLife: what people hold follows the pose they have this frame
  if (!finish) stepRescue(dt, c);

  const ud = ambience.userData;
  if (ud.setCrowdCars) {
    c.carPos.toArray(_crowdCars, 0);
    _crowdCars[3] = c.carSpeed;
    let n = 1;
    for (let i = 0; c.rivals && i < c.rivals.length && n < MAX_CROWD_CARS; i++, n++) {
      c.rivals[i].pos.toArray(_crowdCars, 4 * n);
      _crowdCars[4 * n + 3] = c.rivals[i].speed;
    }
    ud.setCrowdCars(_crowdCars, n);
  }
  const slots = crowdLife.clearSlots;
  if (slots && ud.setCrowdClear) {
    for (let k = 0; k < slots.length; k++) { const q = slots[k]; ud.setCrowdClear(q.x, q.y, q.z, q.r, q.amt, k); }
  }
  if (audio.setWorldEmitters) {
    let n = 0;
    n = gatherEmitters(rescue?.emitters, n);
    n = gatherEmitters(campLife?.emitters, n);
    n = gatherFires(n);
    if (chaser.emitter.active && !chaserOnAir) _worldEmitters[n++] = chaser.emitter;
    _worldEmitters.length = n;
    audio.setWorldEmitters(_worldEmitters, camera.position);
  }
}
const _worldEmitters = [];
const _fireEmitters = Array.from({ length: 3 }, () => ({ active: false, kind: "fire", x: 0, y: 0, z: 0, level: 0, rate: 0 }));
/** Fires that no crew's scene gives a sound to yet. */
function gatherFires(n) {
  const fires = effects.getWorldFires?.();
  for (let i = 0, k = 0; fires && i < fires.length && k < _fireEmitters.length; i++) {
    const f = fires[i];
    if (!f.active) continue;
    let told = false;
    for (let j = 0; j < n && !told; j++) {
      const e = _worldEmitters[j];
      told = e.kind === "fire" && Math.hypot(e.x - f.pos.x, e.z - f.pos.z) < 8;
    }
    if (told) continue;
    const e = _fireEmitters[k++];
    e.active = true;
    e.x = f.pos.x; e.y = f.pos.y + 0.6; e.z = f.pos.z;
    e.level = Math.min(1, f.intensity ?? 1);
    _worldEmitters[n++] = e;
  }
  return n;
}
function gatherEmitters(list, n) {
  for (let i = 0; list && i < list.length; i++) if (list[i].active) _worldEmitters[n++] = list[i];
  return n;
}

// ---------------------------------------------------------------- Wrecks and the emergency services
const wreckWatch = new WreckWatch();
const vehicleContacts = new VehicleContacts(8);
const _dayHemi = new THREE.Color();
const _rescueCtx = {
  dayLight: new THREE.Color(1, 1, 1),
  timeSec: 0, camPos: new THREE.Vector3(), camFwd: new THREE.Vector3(0, 0, -1), camFovDeg: 60, camAspect: 16 / 9,
  carPos: new THREE.Vector3(), carQuat: new THREE.Quaternion(), carVel: new THREE.Vector3(), carUpY: 1, rivals: null,
  racing: false, runOver: false, paused: false, isRace: false, fires: null, partFlags: 0, loose: null,
  car: null, burning: false, condition: undefined, // the player's: the model, its engine fire, and what the crash did to him
};
const _rsWreck = {
  pos: new THREE.Vector3(), normal: new THREE.Vector3(), severity: 0, level: 1,
  fire: false, overturned: false, byPlayer: true, carIndex: -1, quat: new THREE.Quaternion(),
};
const _rsMoved = { byPlayer: true, carIndex: -1 };
// Who ran into whom a moment before a wreck: the drivers have something to say about it
const _touchedAt = new Float64Array(32).fill(-1e9);
let _touchedBy = -1;
const justTouched = (i) => i >= 0 && aiRace.raceElapsedMs - _touchedAt[i] >= 0 && aiRace.raceElapsedMs - _touchedAt[i] < 5000;
const _wreckSeen = new Map(), _rsPushed = { pos: null, yaw: 0, carIndex: -1, byPlayer: false };
const _rsFire = { pos: new THREE.Vector3() };
const _rsTouch = { pos: new THREE.Vector3(), normal: new THREE.Vector3(), severity: 0 };
/** The player's entry in rescue.wreckPose while the crew has its hands, or its crane, on the car. */
function heldPlayerCar() {
  const list = rescue?.wreckPose;
  for (let i = 0; list && i < list.length; i++) if (list[i].byPlayer && (list[i].active || list[i].removed)) return list[i];
  return null;
}
/** The crane has it, or has driven off with it: where the simulation left it there is nothing to run into any more. */
function playerCarTaken() {
  const w = carGivenUp ? heldPlayerCar() : null;
  return w !== null && (w.removed || Math.hypot(w.pos.x - curr.pos[0], w.pos.y - curr.pos[1], w.pos.z - curr.pos[2]) > 2);
}
const rescueHoldsCar = () => Boolean(rescue?.holdRespawn) || heldPlayerCar() !== null;
function playerCarAbandoned() {
  const list = rescue?.wreckPose;
  for (let i = 0; list && i < list.length; i++) if (list[i].byPlayer && (list[i].driverOut || list[i].removed)) return true;
  return false;
}

// Wrecks are drawn where the crew is holding them. Everything else (camera, sound, the crowd) keeps to the place
// where the simulation left the car, so this comes last, just before the picture is drawn.
let _carTaken = false;
function showCar(on, review = false) {
  if (_carTaken === !on) return;
  _carTaken = !on;
  // Its lamps must not disappear with it: another number of lights would recompile every material
  if (!review && !on && !carGivenUp) { _wreckCam.at.copy(car.position); lightWreck(); }
  car.visible = on;
  for (const w of wheelMeshes) w.visible = on;
  if (!review && on && !carGivenUp) lighting.setWorkLight?.();
}
const _emptySeats = new Set();
/** The driver has climbed out of this car (or is back in it). */
function emptySeat(model, empty) {
  if (!model || _emptySeats.has(model) === empty) return;
  if (empty) _emptySeats.add(model); else _emptySeats.delete(model);
  model.userData.setEmptySeatShowcase?.(empty);
  if (!empty) model.userData.setCockpitView?.(model === car && cameraMode === "cockpit");
}
/** Where the car is drawn: in the hands of the crew, or where it stands. Whatever hangs on it by a cable lets go first. */
const _heldCar = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), active: false };
function followHeldCar() {
  _heldCar.position.copy(car.position);
  _heldCar.quaternion.copy(car.quaternion);
  const held = !viewer && !!heldPlayerCar()?.active && !!rescue.applyWreckPose?.(_heldCar);
  if (held && !_heldCar.active) destruction.letGo?.();
  _heldCar.active = held;
}
function poseHeldWrecks() {
  const list = rescue?.wreckPose;
  if (!list || viewer || raceReplayViewer) { showCar(true); return; }
  const mine = heldPlayerCar();
  showCar(!mine?.removed);
  let out = false;
  for (let i = 0; i < list.length; i++) if (list[i].driverOut && list[i].byPlayer) out = true;
  const left = rescue.drivers?.left; // whoever has climbed out does not sit there again, whatever the crews do next
  if (left?.has(car)) out = true;
  emptySeat(car, out);
  // In a race the others drive on: the view leaves the empty seat and watches the crews
  if (out && !carGivenUp && !frozen && isLiveAiRace()) giveUpCar(false);
  if (mine?.active && !mine.removed && rescue.applyWreckPose?.(car)) {
    for (const w of wheelMeshes) rescue.applyWreckPose(w, true);
    updateShadow(wheelMeshes, true, lighting.wetness, mine.lift || 0); // on the ground under it, and gone when it hangs high
  }
  if (mine?.removed) updateShadow.setVisible(false); // the car has gone, and so has the dark ground under it
  if (!isLiveAiRace()) return;
  if (left?.size) for (const model of left.keys()) emptySeat(model, true);
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    if (w.byPlayer || w.carIndex < 0) continue;
    if (w.driverOut) emptySeat(aiRace.cars[w.carIndex]?.mesh, true);
    if (w.removed) aiRace.removeWreck(w.carIndex);
    else if (w.active) aiRace.setWreckPose(w.carIndex, w.pos, w.quat);
  }
}

// ---- A car beyond driving: on your own the run is over, the recovery crew may have the car and the camera steps
// back to watch them. R starts again at any time.
let carGivenUp = false, _seatBeforeWreck = null;
const _wreckCam = { yaw: 0, t: 0, r: 11.5, at: new THREE.Vector3(), look: new THREE.Vector3() };
function giveUpCar(stop = true) { // stop = false: the race around it goes on
  carGivenUp = true;
  if (aiRace) aiRace.playerCarLeft = true;
  if (stop) frozen = invalid = true;
  _seatBeforeWreck = cameraMode;
  // A TV spectator can stay with the race while the crew handles their car.
  if (stop || cameraMode !== "tv") cameraMode = document.body.dataset.cam = "chase";
  snapCamera = snapLens = true;
  syncVirtualMirrorVisibility();
  syncOptions();
  _crewsElsewhere = null;
  _afterLook = 0;
  aimWreckCamera();
  lightWreck();
  document.body.classList.add("carLeft");
  setStatus(`The marshals are with you. ${pressReset()} to start again`, "warn");
}
/** How to start again on the device that drives now. */
function pressReset() {
  const pad = input.device === "pad", key = input.device === "touch" ? "" : input.bindings.label("reset", { device: pad ? "pad" : "keyboard" });
  return key ? `Press ${key}` : "Open the menu";
}
function takeBackCar() {
  rescue?.drivers?.bringBack?.(car);
  showCar(true);
  for (const model of [..._emptySeats]) emptySeat(model, false);
  lighting.setWorkLight?.();
  if (!carGivenUp) return;
  carGivenUp = false;
  if (aiRace) aiRace.playerCarLeft = aiRace.playerCarTaken = false;
  document.body.classList.remove("carLeft");
  $("status").hidden = true;
  cameraMode = document.body.dataset.cam = _seatBeforeWreck ?? cameraMode;
  _seatBeforeWreck = null;
  snapCamera = snapLens = true;
  syncVirtualMirrorVisibility();
  syncOptions();
}
/** How far the camera stands off: farther when somebody is badly hurt. */
const wreckCamR = () => (after.out.wide === 2 ? 27 : after.out.wide === 1 ? 17 : 11.5);
/** The side with a clear view of the car, if possible from the road and near where the camera was looking from. */
function aimWreckCamera(place = car.position) {
  const solids = ambience.userData.worldColliders ?? [], ground = ambience.userData.sampleGroundHeight;
  const at = _wreckCam.at.copy(place), R = _wreckCam.r = wreckCamR();
  _wreckCam.look.copy(at);
  const from = Math.atan2(camera.position.x - at.x, camera.position.z - at.z);
  let road = Infinity, roadYaw = from;
  for (const c of track.center) {
    const dx = c[0] - at.x, dz = c[2] - at.z, d = dx * dx + dz * dz;
    if (d < road) { road = d; roadYaw = d > 9 ? Math.atan2(dx, dz) : from; }
  }
  // Crowns hang before the lens too, also of the trees behind the fence that no car can hit
  const crowns = (ambience.userData.forest?.planted ?? []).filter((q) => q.H > 1.2 && Math.hypot(q.x - at.x, q.z - at.z) < R + q.R + 2);
  let best = -Infinity;
  for (let k = 0; k < 24; k++) {
    const yaw = from + (k * Math.PI) / 12, sx = Math.sin(yaw), sz = Math.cos(yaw);
    let clear = 0;
    for (let r = 3; r <= R + 1; r += 0.8) {
      const x = at.x + sx * r, z = at.z + sz * r, y = at.y + 0.6 + (r / R) * (2 + 0.11 * R);
      if ((ground?.(x, z) ?? -Infinity) > y - 0.5) break;
      if (crowns.some((q) => { const h = (y - q.y) / q.H; return h > 0.08 && h < 0.97 && Math.hypot(q.x - x, q.z - z) < q.R * 0.9 + (r > R - 1 ? 0.6 : 0); })) break;
      if (solids.some((c) => {
        const dx = x - c.pos[0], dz = z - c.pos[2], reach = c.half[0] + c.half[2] + 1;
        if (Math.abs(dx) > reach || Math.abs(dz) > reach || y > (c.camTopY ?? c.pos[1] + c.half[1]) + 0.4) return false;
        const cy = Math.cos(c.yaw || 0), sy = Math.sin(c.yaw || 0);
        return Math.abs(dx * cy - dz * sy) < c.half[0] + 0.5 && Math.abs(dx * sy + dz * cy) < c.half[2] + 0.5;
      })) break;
      clear++;
    }
    const score = clear + 2.2 * Math.cos(yaw - roadYaw) + 0.8 * Math.cos(yaw - from);
    if (score > best) { best = score; _wreckCam.yaw = yaw; }
  }
  _wreckCam.t = 0;
}
/** The crew's floodlight: up on a mast, a little to one side of where the camera looks from. */
function lightWreck() {
  const at = _wreckCam.at, yaw = _wreckCam.yaw + 0.75;
  _camA.set(at.x + Math.sin(yaw) * 12, at.y + 7, at.z + Math.cos(yaw) * 12);
  _camB.copy(at);
  _camB.y += 0.6;
  lighting.setWorkLight?.(_camA, _camB);
}
function placeWreckCamera(dtSec) {
  _wreckCam.t += dtSec;
  const yaw = _wreckCam.yaw + 0.16 * Math.sin(_wreckCam.t * 0.11), at = _wreckCam.at;
  camera.position.set(at.x + Math.sin(yaw) * _wreckCam.r, at.y + 2.3 + 0.11 * _wreckCam.r, at.z + Math.cos(yaw) * _wreckCam.r);
  const floor = ambience.userData.sampleGroundHeight?.(camera.position.x, camera.position.z);
  if (Number.isFinite(floor)) camera.position.y = Math.max(camera.position.y, floor + 1.7);
  camera.position.y = Math.max(camera.position.y, rescue?.drivers?.headroom?.(camera.position.x, camera.position.z) ?? -Infinity); // over the driver when he walks by, not through him
  camera.up.copy(_worldUp);
  // Look after the car when the truck drives off with it, then back to the place
  const away = _heldCar.active && !_carTaken ? _heldCar.position.distanceTo(at) : Infinity;
  _wreckCam.look.lerp(away > 5 && away < 55 ? _heldCar.position : at, 1 - Math.exp(-1.6 * dtSec));
  _camB.copy(_wreckCam.look);
  _camB.y += 0.9;
  camera.lookAt(_camB);
}

const _rsLoose = Array.from({ length: 24 }, () => ({ on: false, x: 0, y: 0, z: 0, yaw: 0, halfL: 0.3, halfW: 0.3, height: 0.3 }));
/** Wings, panels and wheels of the player's car, and whatever it has knocked over, where they have come to rest: outlines on the ground, for the rescue crews. */
function looseCarParts() {
  for (let i = 0; i < 14; i++) {
    const o = _rsLoose[i], b = (i < 10 ? destruction?._carParts?.[i] : destruction?._detachedWheels?.[i - 10])?.body;
    o.on = Boolean(b?.active) && b.vel.lengthSq() < 0.25;
    if (o.on) groundOutline(o, b.pos.x, b.pos.y, b.pos.z, b.quat, b.hx, b.hy, b.hz);
  }
  let n = 14;
  if (_displaced.size && sim.movedObjects) for (const m of sim.movedObjects()) {
    const h = _worldColliderById.get(m.id)?.half;
    if (n >= _rsLoose.length || !h || Math.max(h[0], h[1], h[2]) < 0.3 || Math.hypot(m.vel[0], m.vel[1], m.vel[2]) > 0.5) continue;
    if (Math.hypot(m.pos[0] - curr.pos[0], m.pos[2] - curr.pos[2]) > 18) continue;
    const o = groundOutline(_rsLoose[n++], m.pos[0], m.pos[1], m.pos[2], m.quat, h[0], h[1], h[2]);
    o.on = o.height > 0.12;
  }
  for (; n < _rsLoose.length; n++) _rsLoose[n].on = false;
  return _rsLoose;
}

const _rescueCars = Array.from({ length: 8 }, () => ({ pos: new THREE.Vector3(), speed: 0, yaw: 0, d2: Infinity })), _rescueCarsOut = [];
/** The rivals nearest to where the crews work. The crowd's list holds those nearest to the camera, which may be half a lap away from them. */
function carsNearScenes() {
  if (!isLiveAiRace() || !rescue.active) return null;
  for (const q of _rescueCars) q.d2 = Infinity;
  for (const c of aiRace.cars) {
    if (c.wreck === 3 || c.retired && c.v < 1) continue; // rescue looks after those itself
    let d2 = Infinity;
    for (const s of rescue.scenes) if (s.on) d2 = Math.min(d2, (c.pos[0] - s.pos.x) ** 2 + (c.pos[2] - s.pos.z) ** 2);
    const last = _rescueCars[_rescueCars.length - 1];
    if (d2 >= last.d2) continue;
    last.pos.set(c.pos[0], c.pos[1], c.pos[2]); last.speed = c.v; last.yaw = c.yaw; last.d2 = d2;
    for (let k = _rescueCars.length - 1; k > 0 && _rescueCars[k].d2 < _rescueCars[k - 1].d2; k--) { const t = _rescueCars[k]; _rescueCars[k] = _rescueCars[k - 1]; _rescueCars[k - 1] = t; }
  }
  _rescueCarsOut.length = 0;
  for (const q of _rescueCars) if (q.d2 < Infinity) _rescueCarsOut.push(q);
  return _rescueCarsOut;
}

function stepRescue(dt, c) {
  if (!rescue) return;
  const r = _rescueCtx;
  r.timeSec = c.timeSec;
  r.camPos.copy(c.camPos);
  r.camFwd.copy(c.camFwd);
  r.camFovDeg = camera.fov;
  r.camAspect = camera.aspect;
  r.rivals = carsNearScenes() ?? c.rivals;
  r.carPos.copy(c.carPos);
  r.carQuat.copy(car.quaternion);
  // What a white sheet on the ground sends back: for things the crew spreads out that no lamp model lights
  r.dayLight.copy(lighting.sun.color).multiplyScalar(lighting.sun.intensity * Math.max(0, WORLD_ATMO.uSunDir.value.y) * (1 - 0.64 * WORLD_ATMO.uNightDarken.value));
  _dayHemi.copy(lighting.hemi.color).multiplyScalar(lighting.hemi.intensity * (1 - 0.7 * WORLD_ATMO.uNightDarken.value));
  r.dayLight.add(_dayHemi).multiplyScalar(1 / Math.PI);
  if (viewer || raceReplayViewer || !curr?.linVel) { r.carVel.set(0, 0, 0); r.carUpY = 1; }
  else {
    r.carVel.set(curr.linVel[0], curr.linVel[1], curr.linVel[2]);
    r.carUpY = 1 - 2 * (curr.quat[0] * curr.quat[0] + curr.quat[2] * curr.quat[2]);
  }
  r.racing = c.racing;
  r.runOver = Boolean(started && (frozen || carGivenUp) && !viewer && !raceReplayViewer);
  r.paused = c.paused;
  r.isRace = isLiveAiRace();
  r.fires = effects.getWorldFires?.() ?? null;
  r.car = viewer || raceReplayViewer ? null : car;
  r.burning = r.car !== null && Boolean(effects.isEngineFireActive?.());
  r.condition = r.car !== null && after.you.blows ? after.condition : undefined;
  r.partFlags = viewer || raceReplayViewer ? 0 : sim.partFlags?.() ?? 0;
  r.loose = rescue.active ? looseCarParts() : null; // they walk round what lies about
  if (r.car && r.carVel.lengthSq() > 4) ambience.userData.dropFence?.(r.carPos.x, r.carPos.z, 1.7, r.carVel.x, r.carVel.z); // a rope does not stop a car
  rescue.update(dt, r);
  if (isLiveAiRace() && dt > 0) {
    aiRace.setRescueCaution?.(rescue.caution);
    aiRace.playerCarTaken = playerCarTaken();
    aiRace.setObstacles?.(rescue.obstacles, dt);
    aiRace.setClosures?.(rescue.closures);
    // A wreck that somebody pushed further along: the crew must come to where it is now
    for (let i = 0; i < aiRace.cars.length; i++) {
      const c = aiRace.cars[i];
      if (c.wreck !== 2 || c.wreckPosed || c.v > 0.3) continue;
      const seen = _wreckSeen.get(c);
      if (seen && Math.hypot(c.pos[0] - seen.x, c.pos[2] - seen.z) < 0.5) continue;
      const at = seen ?? new THREE.Vector3();
      at.set(c.pos[0], c.pos[1], c.pos[2]);
      _wreckSeen.set(c, at);
      if (!seen) continue;
      _rsPushed.pos = at; _rsPushed.yaw = c.yaw; _rsPushed.carIndex = i;
      rescue.notify("wreckMoved", _rsPushed);
    }
  }
}

const isFireSound = (e) => e.active && e.kind === "fire";

/** Follow the player's car after a crash and call, step up or stand down the help it needs. */
function stepWreckWatch(dt) {
  if (viewer || drill || (pitMgr.state ?? "track") !== "track") return;
  const upY = 1 - 2 * (curr.quat[0] * curr.quat[0] + curr.quat[2] * curr.quat[2]);
  const crippled = (((sim.partFlags?.() ?? 0) >>> 10) & 0xf) !== 0 || (sim.damage(0) ?? 0) >= 0.7; // a wheel gone, or as good as destroyed
  const what = wreckWatch.update(dt, curr.speed || 0, upY, crippled, Boolean(effects.isEngineFireActive?.()), lastThrottle > 0.1);
  if (rescue && !carGivenUp && wreckWatch.stuck > giveUpAfter(wreckWatch.overturned, wreckWatch.fire)) giveUpCar(!isLiveAiRace());
  if (!what) return;
  if (what === "moved") { rescue?.notify("carMoved", _rsMoved); return; }
  const w = _rsWreck;
  if (what === "sweep") w.pos.set(wreckWatch.pos[0], wreckWatch.pos[1], wreckWatch.pos[2]);
  else w.pos.copy(car.position);
  w.normal.set(wreckWatch.normal[0], wreckWatch.normal[1], wreckWatch.normal[2]);
  w.severity = wreckWatch.severity;
  w.level = what === "sweep" ? HELP.SWEEP : wreckWatch.level;
  w.fire = wreckWatch.fire;
  w.overturned = wreckWatch.overturned;
  w.byPlayer = w.hasCar = what !== "sweep"; // for a sweep there is only litter, the car has driven on
  w.carIndex = -1;
  w.model = car;
  w.team = activeTeamLivery.id;
  w.partFlags = sim.partFlags?.() ?? 0;
  w.hitBy = isLiveAiRace() && justTouched(_touchedBy) ? _touchedBy + 1 : undefined;
  w.quat.copy(car.quaternion);
  w.condition = what !== "sweep" && after.you.blows ? after.condition : undefined;
  if (w.condition?.carry) w.level = HELP.EMERGENCY; // the ambulance as well
  rescue?.notify("wreck", w);
  if (what === "sweep") return;
  _clWreck.pos.copy(w.pos);
  _clWreck.level = w.level;
  _clWreck.heldBarrier = wreckWatch.heldBarrier && !w.fire &&
    Math.hypot(w.pos.x - wreckWatch.pos[0], w.pos.z - wreckWatch.pos[2]) < 5;
  crowdLife?.notify?.("wreck", _clWreck);
  if (what === "wreck" && rescue) {
    setStatus(isLiveAiRace() ? "Help is on the way" : `Help is on the way. ${pressReset()} to start again`, "warn"); // whether he is all right, the pit wall asks through rescue.drivers
  }
}

/** The car has been put back on the road: whoever came for it can go home. */
function endPlayerWreck() {
  if (wreckWatch.active) rescue?.notify("carMoved", _rsMoved);
  wreckWatch.reset();
  vehicleContacts.reset();
  takeBackCar();
}

// Only the local AI race can put an overturned car back on its wheels mid-stint.
function recoverRaceCar() {
  const fell = curr.pos[1] < fellOffY;
  let helped = false;
  if (!fell) {
    const qx = curr.quat[0], qz = curr.quat[2];
    const upY = 1 - 2 * (qx * qx + qz * qz);
    rolloverTicks = upY < 0.35 && curr.speed < 1.0 ? rolloverTicks + 1 : 0;
    if (!rolloverTicks) return;
    helped = rescueHoldsCar();
    if (rolloverTicks <= rolloverWait(helped, true) * 400) return;
  }
  if (playerCarAbandoned()) return;
  // Try the nearer edge first. Hold the wreck and its crew in place if
  // both sides are occupied. Never repair or reset clocks while waiting.
  let opposite = false;
  let pose = sim.rejoinPose(false);
  if (pose && !aiRace.rejoinClear(pose, rescue?.obstacles)) {
    opposite = true;
    pose = sim.rejoinPose(true);
    if (!pose || !aiRace.rejoinClear(pose, rescue?.obstacles)) return;
  }
  const restored = sim.rejoin(opposite);
  if (restored === false) return;
  if (restored === null) {
    // Historical modules support only the original grid reset. Preserve
    // horizontal station here too, including just before the finish line.
    const i = aiRace.playerHintIdx;
    const ctr = track.center[i], t = track.tangent[i];
    const d = ((curr.pos[0] - ctr[0]) * t[0] + (curr.pos[2] - ctr[2]) * t[2]) / (t[0] ** 2 + t[2] ** 2);
    pose = [ctr[0] + d * t[0], ctr[1] + d * t[1] + 0.86, ctr[2] + d * t[2], Math.atan2(t[0], t[2])];
    if (!aiRace.rejoinClear(pose, rescue?.obstacles)) return;
    sim.setGridPose(...pose);
    sim.setSetup(runCar);
  }
  prev = curr = restored ? sim.state() : gridState(sim);
  rolloverTicks = 0;
  lastOffTrack = false;
  // No suspension velocity, gear change or pending lock spans the lift.
  audioRotors.reset();
  roadSample.reset();
  wheelContact.reset();
  prevSubGear = sim.gear();
  lastKerbDelta = lastRackNm = _lastSubBumpstop = 0;
  _feelShock.maxVel = _feelShock.bumpstop = _feelShock.asymVel = 0;
  endPlayerWreck();
  setStatus(fell ? "You are back on the track" : helped ? "The marshals have you back on your wheels" : "Back on your wheels", "warn");
}

/** The car ran into a rescue vehicle. The push itself has already gone to the simulation. */
function onRescueVehicleHit(hit) {
  const t = _rsTouch;
  t.pos.set(hit.x, hit.y, hit.z);
  t.normal.set(hit.nx, 0, hit.nz);
  t.severity = Math.min(1.5, hit.approach / 22);
  rescue?.nudge?.(hit.index, hit.nx * -hit.approach, hit.nz * -hit.approach);
  if (t.severity >= 0.16) effects.emitImpactBurst?.(t.pos, t.normal, t.severity, 1);
  reactCrowdToCrash(t.pos, t.normal, t.severity, 9, true, null);
}

const _dentAt = new THREE.Vector3(), _dentDir = new THREE.Vector3(), _dentVel = new THREE.Vector3(), _dentQuat = new THREE.Quaternion();
const _dentOpts = { vel: _dentVel, wheels: false };
const _dentAfter = new Float64Array(32);
/** Dent a rival. `n` points from what it hit towards the car, `along` is how far ahead of its middle it was struck. */
function dentRival(index, severity, n, along, wreck) {
  const c = aiRace.cars[index], now = performance.now() * 0.001;
  if (!c?.mesh || !destruction.damageCar || severity < 0.35 || (!wreck && now < _dentAfter[index])) return;
  _dentAfter[index] = now + 0.8;
  _dentDir.set(n.x, 0, n.z).applyQuaternion(_dentQuat.copy(c.mesh.quaternion).invert());
  if (_dentDir.lengthSq() < 1e-4) return;
  _dentDir.normalize();
  _dentAt.set(-Math.sign(_dentDir.x || 1) * 0.85, 0.25, Math.max(-2.2, Math.min(2.2, along - 2 * _dentDir.z)));
  _dentVel.set(Math.sin(c.yaw || 0), 0, Math.cos(c.yaw || 0)).multiplyScalar(c.v || 0);
  _dentOpts.wheels = wreck;
  if (_raceDents.length < MAX_RACE_DENTS) _raceDents.push({ tick: raceTick(), index, severity, wreck, at: _dentAt.clone(), dir: _dentDir.clone(), vel: _dentVel.clone() });
  destruction.damageCar(c.mesh, severity, _dentAt, _dentDir, _dentOpts);
}

/** A rival's race has ended against the scenery (`ai_retired`), or its wreck has come to rest (`ai_stopped`). */
function onAiIncident(ev) {
  _contactPos.set(ev.pos[0], ev.pos[1] + 0.4, ev.pos[2]);
  _contactNrm.set(ev.normal[0], ev.normal[1], ev.normal[2]);
  if (ev.type === "ai_retired") {
    const rival = aiRace.cars[ev.index];
    raceReplayRec.retirement(aiRace.raceElapsedMs * 0.001, rival?.lap, rival?.code || "Rival", ev.index, ev.cause === "engine");
    if (ev.cause === "engine") return; // no crash: it only rolls out, smoking
    effects.emitImpactBurst?.(_contactPos, _contactNrm, ev.severity, 1.4);
    const d = camera.position.distanceTo(_contactPos);
    if (d < 400) audio.worldCrash?.("armco", ev.severity, _contactPos, 18);
    dentRival(ev.index, ev.severity, _contactNrm, 1.5, true);
    const c = aiRace.cars[ev.index], blow = after.rival(ev.index, {
      v: Math.max(0, (ev.severity - 0.55) / 0.024), nx: ev.normal[0], nz: ev.normal[2], yaw: c?.yaw ?? 0, tick: ticks.length, name: c?.profile?.name ?? "",
    });
    if (blow.rank >= 3) aiRace.markHurt?.(ev.index, { level: blow.rank });
    if (blow.fire >= 2) startCrowdFire(_contactPos, 0.9, 45, _contactNrm);
    reactCrowdToCrash(_contactPos, _contactNrm, Math.min(1.3, ev.severity), 9, false, null);
    return;
  }
  if (ev.type !== "ai_stopped") return;
  const w = _rsWreck;
  w.pos.set(ev.pos[0], ev.pos[1], ev.pos[2]);
  w.normal.copy(_contactNrm);
  w.severity = ev.severity;
  w.level = HELP.STOPPED;
  w.fire = w.overturned = w.byPlayer = false;
  w.hasCar = true;
  w.carIndex = ev.index;
  w.quat.setFromAxisAngle(_worldUp, aiRace.cars[ev.index]?.yaw ?? 0);
  w.model = aiRace.cars[ev.index]?.mesh ?? undefined;
  w.team = aiRace.cars[ev.index]?.profile?.teamId;
  w.partFlags = undefined; // read from the wreck
  w.hitBy = justTouched(ev.index) ? 0 : undefined;
  w.condition = after.rivalCondition(ev.index);
  if (w.condition?.carry) w.level = HELP.EMERGENCY;
  rescue?.notify("wreck", w);
  _clWreck.pos.copy(w.pos);
  _clWreck.level = w.level;
  _clWreck.heldBarrier = false;
  crowdLife?.notify?.("wreck", _clWreck);
}

// Objects the simulation has knocked out of place: the drawing follows them, and goes back when they do.
const _stillDisplaced = new Set();
const _movedPos = new THREE.Vector3(), _movedQuat = new THREE.Quaternion();
const _clMoved = { id: 0, pos: new THREE.Vector3() };
function syncMovedObjects(list = sim.movedObjects?.()) {
  destruction.syncMoved?.(list);
  const n = list ? (list.count ?? list.length) : 0;
  if (!n && !_displaced.size) return;
  _stillDisplaced.clear();
  for (let i = 0; i < n; i++) {
    const m = list[i];
    _stillDisplaced.add(m.id);
    if (!m.awake && _displaced.get(m.id) === false) continue; // at rest where it was last drawn
    const known = _displaced.has(m.id);
    _displaced.set(m.id, !!m.awake);
    _movedPos.set(m.pos[0], m.pos[1], m.pos[2]);
    _movedQuat.set(m.quat[0], m.quat[1], m.quat[2], m.quat[3]);
    ambience.userData.destructibleWorld?.setObjectPose?.(m.id, _movedPos, _movedQuat);
    if (!known) { _clMoved.id = m.id; _clMoved.pos.copy(_movedPos); crowdLife?.notify?.("object_moved", _clMoved); }
    const solid = _movableSolids.get(m.id);
    if (solid) {
      solid.pos[0] = m.pos[0]; solid.pos[1] = m.pos[1]; solid.pos[2] = m.pos[2];
      solid.yaw = Math.atan2(2 * (m.quat[0] * m.quat[2] + m.quat[3] * m.quat[1]), 1 - 2 * (m.quat[0] * m.quat[0] + m.quat[1] * m.quat[1]));
    }
  }
  if (_stillDisplaced.size === _displaced.size) return;
  for (const id of _displaced.keys()) {
    if (_stillDisplaced.has(id)) continue;
    _displaced.delete(id);
    ambience.userData.movables?.get(id)?.restore?.();
    restoreSolid(id);
  }
}
function restoreSolid(id) {
  const solid = _movableSolids.get(id);
  if (!solid) return;
  solid.pos[0] = solid.home.pos[0]; solid.pos[1] = solid.home.pos[1]; solid.pos[2] = solid.home.pos[2];
  solid.yaw = solid.home.yaw;
}
/** After destruction.reset(), which puts every drawn object back itself. */
function forgetMovedObjects() {
  for (const id of _displaced.keys()) restoreSolid(id);
  _displaced.clear();
  _nextReplayHit = _replayParts = 0;
  _replayCaughtUp = false;
  audio.contacts.clear();
}

// A lap replay does to the world beside the road, and to the car, what the lap did: blow by blow, with the code of the
// live car. After a jump everything is whole again and the earlier blows are put in place without noise or debris.
let _nextReplayHit = 0, _replayParts = 0, _replayCaughtUp = false;
const _replayHit = WorldLog.blankHit(), _replayState = Sim._blankState();
function showReplayWorld(tape, dtSec) {
  const log = tape.world, quiet = !_replayCaughtUp;
  _replayCaughtUp = true;
  while (log.hitTick(_nextReplayHit) <= tape.time) showReplayHit(log, _nextReplayHit++, tape, quiet);
  syncMovedObjects(log.moved(tape.time));
  destruction.update(tape.playing ? dtSec * tape.rate : 0, _impAudioCb, camera, car.position, car.quaternion);
}
function showReplayHit(log, i, tape, quiet) {
  const tick = log.hitTick(i), ev = log.hit(i, _replayHit), s = tape.stateAt(tick, _replayState);
  _impCarQuat.set(s.quat[0], s.quat[1], s.quat[2], s.quat[3]);
  _impCarPos.set(0, SHELL_Y, 0).applyQuaternion(_impCarQuat);
  _impCarPos.x += s.pos[0]; _impCarPos.y += s.pos[1]; _impCarPos.z += s.pos[2];
  _impLinVel.set(s.linVel[0], s.linVel[1], s.linVel[2]);
  _impAngVel.set(s.angVel?.[0] ?? 0, s.angVel?.[1] ?? 0, s.angVel?.[2] ?? 0);
  if (ev.colliderKind < 0) {
    // WorldLog records the complete mask. A cleared bit means the crew
    // restored bodywork. Refit this car without resetting track damage.
    if (_replayParts & ~ev.flags) {
      crumple.reset();
      destruction.repairCarParts();
      // Keep any continuing losses silent when the next sample also
      // contains a fresh impact. The seek path settles the whole mask.
      const stillOff = _replayParts & ev.flags;
      if (!quiet && stillOff) destruction.settleCarParts(stillOff, crumple);
    }
    if (quiet) destruction.settleCarParts(ev.flags, crumple);
    else {
      notifyDetachedWheels(_replayParts, ev.flags, s);
      destruction.syncCarParts(ev.flags, _impCarPos, _impCarQuat, _impLinVel, _impAngVel, wheelMeshes, crumple, _impAudioCb, camera);
    }
    _replayParts = ev.flags;
    return;
  }
  const struck = describeStruck(ev), remote = (ev.flags & 0x10) !== 0;
  _impWorldPos.set(ev.worldPos[0], ev.worldPos[1], ev.worldPos[2]);
  _impWorldNormal.set(ev.worldNormal[0], ev.worldNormal[1], ev.worldNormal[2]);
  if (remote) { _impCarPos.copy(_impWorldPos); _impLinVel.copy(_impWorldNormal).multiplyScalar(-ev.approachSpeed); }
  const rub = isPanelRub(ev);
  if (!rub) {
    if (quiet) destruction.settleImpact(ev, _impCarPos, _impLinVel);
    else {
      destruction.handleImpact(ev, _impCarPos, _impCarQuat, _impLinVel, _impAngVel, remote ? null : _impAudioCb);
      if (struck.tag) audio.structureCrash?.(struck.tag, Math.min(1.5, ev.approachSpeed / 22), _impWorldPos);
    }
  }
  if (remote) return;
  const soft = ev.colliderKind === 5 || ev.colliderKind === 6;
  const give = ev.colliderKind === 10 && struck.mass > 0 ? Math.min(1, (2 * struck.mass) / (struck.mass + CAR_MASS)) : 1;
  const sev = Math.min(1.5, Math.max(0.16, (ev.approachSpeed / 22) * give));
  if (!quiet && tape.playing) {
    const other = ev.colliderKind === 9 && tape === _raceTape ? _raceReplaySamplePool[ev.colliderId & 0x0fffffff] : null;
    audio.vehicleImpact(ev, sev, s, other, struck.tag, tick / TICK_RATE);
  }
  if (rub) return;
  _impLocalNormal.copy(_impWorldNormal).applyQuaternion(_iq.copy(_impCarQuat).invert());
  if (_impLocalNormal.lengthSq() > 1e-6) _impLocalNormal.normalize();
  else _impLocalNormal.set(0, 0, -1);
  if (!soft || ev.approachSpeed > 8) crumple.applyPointImpact(ev.localPos, _impLocalNormal, ev.approachSpeed * (soft ? 0.18 : give), ev.material);
}
// A replay borrows the car and the barriers of the run it interrupts: the damage to give back afterwards
const _liveBlows = [], MAX_LIVE_BLOWS = 200;
let _liveCar = null;
function keepLiveBlow(ev) {
  if (_liveBlows.length >= MAX_LIVE_BLOWS) return;
  _liveBlows.push({
    colliderId: ev.colliderId, colliderKind: ev.colliderKind, material: ev.material, flags: ev.flags, approachSpeed: ev.approachSpeed,
    worldPos: [...ev.worldPos], worldNormal: [...ev.worldNormal], carPos: _impCarPos.clone(), carVel: _impLinVel.clone(),
  });
}
/** Back from a replay to a run that goes on: what it had broken is broken again, on the car too. */
function showLiveBreakage() {
  crumple.restore(started ? _liveCar : null);
  _liveCar = null;
  lastPartFlags = started ? sim.partFlags?.() ?? 0 : 0;
  destruction.settleCarParts(lastPartFlags);
  if (!started || !sim.colliderBroken) return;
  syncMovedObjects(sim.movedObjects?.());
  for (const b of _liveBlows) destruction.settleImpact(b, b.carPos, b.carVel);
  for (const id of ambience.userData.movables?.keys() ?? []) {
    if (sim.colliderBroken(id)) ambience.userData.destructibleWorld?.settleObject?.(id, null, null);
  }
}

/** What the physics says was struck, in the terms the crowd understands. */
function describeStruck(ev) {
  const c = _worldColliderById.get(ev.colliderId);
  _struck.owner = c?.owner ?? "";
  _struck.tag = c?.tag ?? "";
  _struck.mass = c?.mass ?? 0;
  _struck.broken = (ev.flags & 1) !== 0;
  _struck.approach = ev.approachSpeed;
  // A stand front has its own collider owner. An unowned perimeter
  // rail is a catch, even within the stand probe's geometric radius.
  _struck.heldBarrier = !_struck.owner && !_struck.broken &&
    (ev.colliderKind === 0 || ev.colliderKind === 1 || ev.colliderKind === 2);
  return _struck;
}

function beginCrowdRivals() {
  for (let k = 0; k < _crowdLifeRivals.length; k++) _crowdLifeRivals[k].d2 = Infinity;
}
/** Keep the 4 cars nearest to the camera. */
function offerCrowdRival(x, y, z, speed, yaw = NaN) {
  const dx = x - camera.position.x, dy = y - camera.position.y, dz = z - camera.position.z;
  const d2 = dx * dx + dy * dy + dz * dz;
  let slot = -1;
  for (let k = 0; k < _crowdLifeRivals.length; k++) {
    if (d2 < _crowdLifeRivals[k].d2) { slot = k; break; }
  }
  if (slot < 0) return;
  const last = _crowdLifeRivals[_crowdLifeRivals.length - 1];
  for (let k = _crowdLifeRivals.length - 1; k > slot; k--) _crowdLifeRivals[k] = _crowdLifeRivals[k - 1];
  _crowdLifeRivals[slot] = last;
  last.d2 = d2;
  last.pos.set(x, y, z);
  last.speed = speed || 0;
  last.yaw = yaw;
}
function endCrowdRivals() {
  let nr = 0;
  while (nr < _crowdLifeRivals.length && _crowdLifeRivals[nr].d2 !== Infinity) {
    _crowdLifeRivalsOut[nr] = _crowdLifeRivals[nr];
    nr++;
  }
  _crowdLifeRivalsOut.length = nr;
}

/** Stereo pan (-0.9..0.9) of a world position relative to the active camera's right vector. */
function crowdWorldPan(pos) {
  const e = camera.matrixWorld.elements;
  let rx = e[0], rz = e[2];
  const rl = Math.hypot(rx, rz) || 1;
  rx /= rl; rz /= rl;
  const dx = pos.x - camera.position.x, dz = pos.z - camera.position.z;
  const d = Math.hypot(dx, dz);
  if (!(d > 0.5)) return 0;
  return Math.max(-0.9, Math.min(0.9, (dx * rx + dz * rz) / d));
}

/** Is `pos` in front of a grandstand / terrace or fan zone, off the tarmac? Fills _standHit (zero GC). */
const crowdStandProbe = (pos) => probeCrowd(_crowdZones, pos, _standHit);

/** Ignite a trackside world fire and tell the living crowd (marshals, evacuation). */
function startCrowdFire(pos, intensity, durationSec, wallNormal = null) {
  const id = effects.emitWorldFire?.(pos, intensity, durationSec, wallNormal) ?? 0;
  if (!id) return 0;
  let radius = 1.4 + 2.2 * intensity;
  const fires = effects.getWorldFires?.();
  if (fires) {
    for (let i = 0; i < fires.length; i++) if (fires[i].id === id) { radius = fires[i].radius; break; }
  }
  _clFire.id = id;
  _clFire.pos.copy(pos);
  _clFire.radius = radius;
  _clFire.durationSec = durationSec;
  crowdLife?.notify?.("fire", _clFire);
  audio.trackside.event("panic", pos, Math.min(1, intensity));
  audio.trackside.event("evacuate", pos);
  _rsFire.pos.copy(pos);
  rescue?.notify("fire", _rsFire);
  return id;
}

/**
 * One crash → stand smashing (presentation only), possible fire, crowd gasp/panic audio panned from
 * the crash's world position, and crowd-life notify. Cooldowns collapse multi-event shunts into one
 * reaction but let a clearly bigger follow-up hit escalate it. See crowd-react.js for the rules.
 * colliderKind: 0 tyres, 1 Armco/catch fence, 2 concrete wall, 5-7 breakable furniture, 9 car contact.
 */
function reactCrowdToCrash(pos, normal, sev, colliderKind, byPlayer, impVel, struck = null) {
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(sev)) return;
  const tNow = performance.now() * 0.001;
  const near = crowdStandProbe(pos);
  const g = gradeCrash(_standHit, normal, sev, colliderKind, byPlayer, _crashGrade, struck);
  if (byPlayer) wreckWatch.hit(pos, normal, sev, g.level, g.into, struck?.heldBarrier);
  if (g.ignore) return; // scrapes, light taps and clipped signs: nobody in the stands notices
  if (byPlayer) _crowdReact.nearMiss.crash();
  const camD = camera.position.distanceTo(pos);
  if (!byPlayer && !near && camD > 120) return; // unseen AI incident: nobody reacts

  // 1. Smash the spectator area: seats, cups, railing, sponsor board, catch-fence ripple
  if (g.smash && _crowdReact.smashCd.allow(tNow, sev)) {
    SMASH_STAND_OPTS.stand = _standHit.stand;
    destruction.smashSpectatorArea?.(pos, normal, impVel, sev, _standHit.fanZone ? SMASH_FANZONE_OPTS : SMASH_STAND_OPTS);
    ambience.userData.triggerFenceRipple?.(pos, Math.min(1.5, sev * 1.2));
    effects.emitImpactBurst?.(pos, normal, sev, 1.5);
  }

  // 2. Crowd audio from the driver's perspective
  const crashSev = byPlayer ? sev : sev * 0.75;
  if (crashSev >= 0.42 && (tNow >= _crowdReact.gaspAfter || crashSev > _crowdReact.lastGaspSev * 1.35)) {
    audio.crowdIncident?.(byPlayer ? g.level : Math.min(g.level, GRADE.SERIOUS), pos, crowdWorldPan(pos));
    _crowdReact.gaspAfter = tNow + 1.6;
    _crowdReact.lastGaspSev = crashSev;
  }

  // 3. Living crowd (flinch / duck / flee near the stand, gasp everywhere)
  if (_crowdReact.crashCd.allow(tNow, sev)) {
    _clCrash.pos.copy(pos);
    _clCrash.severity = sev;
    _clCrash.colliderKind = colliderKind;
    _clCrash.nearStand = g.standCrash;
    _clCrash.devastating = g.devastating;
    _clCrash.byPlayer = !!byPlayer;
    _clCrash.level = g.level;
    _clCrash.into = g.into;
    _clCrash.heldBarrier = !!struck?.heldBarrier;
    _clCrash.camp = _standHit.camp;
    crowdLife?.notify?.("crash", _clCrash);
  }

  // 4. Sometimes a fire: spilled fuel after a devastating hit, or a grill knocked over
  const burns = tNow >= _crowdReact.fireAfter ? fireChance(g.level, sev, struck?.tag ?? "", !!struck?.broken, 0) : 0; // the tank is up to aftermath.js
  if (burns > 0) _crowdReact.fireAfter = tNow + 8; // one roll per crash, not one per contact
  if (burns > 0 && Math.random() < burns) {
    _clFirePos.copy(pos);
    if (normal) _clFirePos.addScaledVector(normal, 0.6);
    const st = _standHit.stand;
    if (st) {
      // In front of the stand, never among the seats, however deep the car went in
      const inside = (_clFirePos.x - st.x) * st.fx + (_clFirePos.z - st.z) * st.fz + 0.9;
      if (inside > 0) { _clFirePos.x -= st.fx * inside; _clFirePos.z -= st.fz * inside; }
    }
    const groundY = ambience.userData.sampleGroundHeight?.(_clFirePos.x, _clFirePos.z);
    if (Number.isFinite(groundY) && groundY < _clFirePos.y && _clFirePos.y - groundY < 3) _clFirePos.y = groundY;
    startCrowdFire(_clFirePos, Math.min(1.3, 0.55 + 0.45 * sev), 24 + 14 * Math.min(1.5, sev), normal);
  }
}

/** A car left burning in front of spectators sets the stand front alight (once per engine fire). */
function stepParkedCarFire(dtSec, speed) {
  const r = _crowdReact;
  if (!effects.isEngineFireActive?.()) { r.engineFireParkedSec = 0; r.engineFireLit = false; return; }
  if (r.engineFireLit) return;
  r.engineFireParkedSec = speed < 3 && (pitMgr.state ?? "track") === "track" ? r.engineFireParkedSec + dtSec : 0;
  if (r.engineFireParkedSec < 1.5 || !effects.getEngineFirePos?.(_clFirePos) || !crowdStandProbe(_clFirePos)) return;
  r.engineFireLit = true;
  const st = _standHit.stand;
  if (st) {
    // Towards the stand, but not through its front wall
    const step = Math.min(1.6, Math.max(0, -0.9 - _standHit.lat));
    _clFirePos.x += st.fx * step;
    _clFirePos.z += st.fz * step;
  }
  const groundY = ambience.userData.sampleGroundHeight?.(_clFirePos.x, _clFirePos.z);
  if (Number.isFinite(groundY) && Math.abs(_clFirePos.y - groundY) < 3) _clFirePos.y = groundY;
  startCrowdFire(_clFirePos, 0.75, 30);
  audio.triggerCrowdCheer?.("panic", 0.75, crowdWorldPan(_clFirePos));
}
let _lastDmgHash = -1;
let _lastDmgPct = -1;
let _lastSteerDmgPct = -1;
let _lastLapMs = -1;
let _lastSpeedInt = -1;
let _lastRpmInt = -2;
let _lastBrakeHud = -1;
let _lastBite = -1;
let _brakeHelpAt = -1e9; // when the braking help was last on the pedal
let _lastThrottleHud = -1;
let _lastRpmClip = -1;
const deltaEl = $("delta"), deltaBarEl = $("deltaBar"), deltaBarFillEl = $("deltaBarFill");
const deltaRowEl = $("deltaRow"), deltaTrendEl = $("deltaTrend"), deltaPredEl = $("deltaPred");
const towBarEl = $("towBar"), towFillEl = $("towFill");
const proxRadarEl = $("proxRadar"), proxRadarCanvas = $("proxRadarCanvas");
const proxRadarCtx = proxRadarCanvas?.getContext?.("2d") ?? null;
const startGantryWrapEl = $("startGantryWrap");
const startGantryEl = $("startGantry");
if (startGantryEl) { startGantryEl.hidden = false; startGantryEl.classList.add("is-hidden"); }
const gantryPods = startGantryEl ? [...startGantryEl.querySelectorAll(".gantryPod")] : [];
const raceTowerEl = $("raceTower");
const rtPosBigEl = $("rtPosBig");
const rtLapEl = $("rtLap");
const orderSwitchEl = $("orderSwitch"), quickGaps = $("quickGaps");
const rtAiTagEl = $("rtAiTag");
const rtListEl = $("rtList");
const raceRadioEl = $("raceRadio");
const rrDirEl = $("rrDir");
const rrTextEl = $("rrText");
const launchPillEl = $("launchPill");
const lpRtEl = $("lpRt");
const lpSplitEl = $("lpSplit");
const launchRaceBtnEl = $("launchRaceBtn");
const flagErsEl = $("flagErs");
const virtualMirrorEl = $("virtualMirror");
if (virtualMirrorEl && typeof ResizeObserver !== "undefined") {
  new ResizeObserver(refreshVirtualMirrorRect).observe(virtualMirrorEl);
}
const vmEdgeLEl = $("vmEdgeL");
const vmEdgeREl = $("vmEdgeR");
const vscBannerEl = $("vscBanner");
const vscTagEl = $("vscTag");
const vscDeltaEl = $("vscDelta");
const vscLimitEl = $("vscLimit");
const relativeBoxEl = $("relativeBox");
const relListEl = $("relList");
const pitMfdEl = $("pitMfd");
const pmBoxBtnEl = $("pmBoxBtn");
const pmCompPillsEl = $("pmCompPills");
const pmRepairEl = $("pmRepair");
const plannedWork = { repairSec: 0, wingSwapActive: false };
const pmLimPillsEl = $("pmLimPills"), pmPowerPillsEl = $("pmPowerPills");
const pmWindowEl = $("pmWindow");
const pmRejoinEl = $("pmRejoin");
const pmRejoinLossEl = $("pmRejoinLoss");
const pmRejoinPosEl = $("pmRejoinPos");
const pmRadioPillsEl = $("pmRadioPills");
const watchRaceReplayEl = $("watchRaceReplay");
const reviewGhostEl = $("reviewGhost");
const reviewFocusEl = $("reviewFocus");

// Cockpit ergonomics, Halo mode, HUD layout, Virtual Mirror, ERS, VSC, Relative Box, Pit MFD & Multi-Car Replay state
const isCockpitLike = (m) => m === "cockpit" || m === "helmet";
const isLiveAiRace = () => aiRace.active && aiRace.phase !== "qualifying";
const isQualifyingTower = () => qualifyingForRace && aiRace.active && aiRace.phase === "qualifying";

let haloMode = (() => {
  const s = storageGet("sttr-halo-mode");
  return (s === "solid" || s === "ghosted" || s === "hidden") ? s : "hidden";
})();
let hudMode = (() => {
  const s = storageGet("sttr-hud-mode");
  return (s === "full" || s === "diegetic" || s === "broadcast") ? s : "full";
})();
let virtualMirrorOn = storageGet("sttr-virtual-mirror") === "true";
const seatErgo = (() => {
  try {
    const raw = JSON.parse(storageGet("sttr-seat-ergo") || "null");
    if (raw && typeof raw === "object") {
      return {
        seatY: Math.max(-0.055, Math.min(0.065, Number(raw.seatY) || 0)),
        seatZ: Math.max(-0.095, Math.min(0.095, Number(raw.seatZ) || 0)),
        seatPitch: Math.max(-0.10, Math.min(0.10, Number(raw.seatPitch) || 0)),
      };
    }
  } catch {}
  return { seatY: 0, seatZ: 0, seatPitch: 0 };
})();
const _cockpitErgo = { seatY: seatErgo.seatY, seatZ: seatErgo.seatZ, seatPitch: seatErgo.seatPitch, isHelmet: false, calibrated: false };
const _helmetLagVec = new THREE.Vector3();
let _impactChroma = 0;

let _ersUserMode = "BALANCED"; // "BALANCED" | "OVERTAKE" | "HARVEST" (AI Race only)
let _lastErsBadgeKey = "";
let _vscDeltaSec = 0;
let _lastVscKey = "";
let _wasVscActive = false;

let relativeBoxOn = false;
let _lastRelUpdateMs = 0;
const _relPool = Array.from({ length: 9 }, () => ({
  isPlayer: false, pos: 1, code: "", hexCss: "#fff", relS: 0, relSec: 0, lapDiff: 0, inPit: false, compound: "S",
}));
const _relDomRows = [];
if (relListEl) {
  for (let i = 0; i < 7; i++) {
    const li = document.createElement("li");
    li.hidden = true;
    const posEl = document.createElement("span"); posEl.className = "rlPos";
    const barEl = document.createElement("i"); barEl.className = "rlBar";
    const codeEl = document.createElement("span"); codeEl.className = "rlCode";
    const gapEl = document.createElement("span"); gapEl.className = "rlGap";
    const compEl = document.createElement("span"); compEl.className = "rlComp";
    li.append(posEl, barEl, codeEl, gapEl, compEl);
    relListEl.appendChild(li);
    _relDomRows.push({ li, posEl, barEl, codeEl, gapEl, compEl });
  }
}

let pitMfdOpen = false;
let _lastPitRejoinMs = 0;
let _lastPitRejoinS = null;
let _lastPitRejoinText = "";
let _lastPitLossSec = 0;
let _lastRejoinPos = 1;
let _lastRejoinAheadCode = "";
let _lastRejoinAheadGapSec = Infinity;
let _lastRejoinBehindCode = "";
let _lastRejoinBehindGapSec = Infinity;
let _prevInPitZone = false;
const wheelWork = new WheelWork();
const hostedService = new HostedServiceVisit();
const _pitGunPos = new THREE.Vector3();
const _pitGunDir = new THREE.Vector3();

const _minimapYellowPool = Array.from({ length: 8 }, () => ({ startS: 0, endS: 0 }));
const _minimapYellowZones = [];
const _minimapExtras = { yellowZones: _minimapYellowZones, pitRejoinS: null, drsActive: false, progress: NaN };
const _traceExtra = { lockupMask: 0, frontLockTick: -1, steer: 0, gear: 1, latG: 0, lonG: 0, latOffset: 0, wet: false, contacts: 0 };

const RADIO_TOPICS = ["gap", "pit", "tires", "box"];
let _radioCycleIdx = 0;
const _radioQueryCtx = {
  playerPos: 0, aheadCode: "", behindCode: "", gapAheadSec: Infinity, gapBehindSec: Infinity,
  drsEligible: false, drsActive: false, frontTireTemp: 80, rearTireTemp: 80,
  flatSpots: null, partFlags: 0,
  compound: "S", nextCompound: "M", wet: false, pitLossSec: 0, rejoinPos: 1,
  rejoinAheadCode: "", rejoinAheadGapSec: Infinity, rejoinBehindCode: "", rejoinBehindGapSec: Infinity,
  repairSec: 0, wingSwapActive: false, canRepair: false, inPit: false, neutral: false, lapsRemaining: 1, box: undefined,
};

// Event-Scored Broadcast Director Focus Target state (AI Race TV + Multi-Car Race Replay)
let tvManualFocusIdx = null; // null = Auto-Director, -1 = Player, 0..N-1 = AI rival index
// Default to the driver in the live aerial view. An explicit tower pick or
// Tab press persists between cameras, whereas this default belongs to Drone.
let dronePlayerDefault = false;
function followsField(mode) {
  return mode === "tv" || mode === "drone";
}
let tvFocusIdx = -1;
let tvFocusHoldSec = 0;
let tvPrevFocusStation = -1;
const _tvFocusPlayerSnap = {
  s: 0, lapProgress: 0, pos: [0, 0, 0], speed: 0, brake: 0, lonG: 0, latG: 0,
  offTrack: false, pitState: "track", lockup: 0, trackLength: 0,
};
const _tvFocusOpts = { manualFocusIdx: null, trackLength: 0, atStationBoundary: false, seek: false };

// Multi-car AI Race Replay recorder + playback state
const raceReplayRec = new LocalRaceRecorder();
raceReplayRec.roadPicture = track.trackEvoTex?.image.data ?? null;
const raceReport = new RaceReport();
const _raceReplaySamplePool = RaceReplayRecorder.createSamplePool(9);
const _raceReplayPlayerSnap = {
  pos: [0, 0, 0], quat: [0, 0, 0, 1], speed: 0, steer: 0, rpm: 900, gear: 1,
  drs: 0, damage: 0, wSpin: 0, compound: "S", flags: 0, pickup: effects.pickup,
};
// Rest positions for body-only recordings without a wheel channel.
const _raceReplayWheelOffs = [
  new THREE.Vector3(-0.84, 0.024, 1.3),
  new THREE.Vector3(0.84, 0.024, 1.3),
  new THREE.Vector3(-0.84, 0.024, -1.3),
  new THREE.Vector3(0.84, 0.024, -1.3),
];
let raceReplayViewer = null;

// What a race did to the world beside the road and to the cars, for its replay. Unlike the picture frames, which keep
// two minutes, this is the whole race: a stand that fell in lap one is still down in the last.
let raceWorld = new WorldLog(), _raceDentNext = 0;
const _raceBlowAt = [], _raceDents = [], MAX_RACE_DENTS = 240;
const raceTick = () => Math.round(aiRace.raceElapsedMs / DT_MS);
function resetRaceWorld() {
  raceWorld = new WorldLog();
  _raceBlowAt.length = _raceDents.length = 0;
}
function captureRaceWorld() {
  const tick = raceTick();
  raceWorld.capture(sim, tick, tick % 4 === 0);
  while (_raceBlowAt.length < raceWorld.hits.n) {
    raceReplayRec.impact(aiRace.raceElapsedMs * 0.001, aiRace.playerLap, raceWorld.hit(_raceBlowAt.length, _replayHit));
    _raceBlowAt.push({ pos: [...curr.pos], quat: [...curr.quat], linVel: [...prev.linVel], angVel: [...prev.angVel] });
  }
}
/** The race replay in the form showReplayWorld() knows from the replay of a lap. */
const _raceTape = {
  get world() { return raceWorld; }, time: 0, playing: false, rate: 1,
  stateAt(tick, out) {
    let i = Math.min(_raceBlowAt.length, raceWorld.hits.n) - 1;
    while (i > 0 && raceWorld.hitTick(i) > tick) i--;
    return i < 0 ? out : Object.assign(out, _raceBlowAt[i]);
  },
};
/** Everything whole again; the next frame puts the earlier blows in place without noise. */
function rewindRaceWorld() {
  _raceTape.time = 0;
  effects.reset();
  destruction.reset();
  if (_displaced.size) campLife?.reset();
  forgetMovedObjects();
  resetCrowd(150);
  crumple.reset();
  _raceDentNext = 0;
}
function showRaceDents(tick) {
  for (; _raceDentNext < _raceDents.length && _raceDents[_raceDentNext].tick <= tick; _raceDentNext++) {
    const d = _raceDents[_raceDentNext], mesh = aiRace.cars[d.index]?.mesh;
    if (!mesh) continue;
    _dentAt.copy(d.at); _dentDir.copy(d.dir); _dentVel.copy(d.vel);
    _dentOpts.wheels = d.wreck;
    destruction.damageCar(mesh, d.severity, _dentAt, _dentDir, _dentOpts);
  }
}

// Dual-Car Ghost Replay toggle in Time Trial watch() (G key)
let replayGhostOn = false;
let replayGhostRef = null;
let replayGhostSim = null;
let replayGhostTick = 0;
let replayGhostPrev = null;
let replayGhostCurr = null;
let replayGhostLoading = false;
let raceRadioTimer = 0;
let raceRadioHideTimer = 0;
let raceRadioPriority = 0;
let raceRadioUntilMs = 0;
let lastTowerUpdateMs = 0;
let rtGapMode = "int"; // "int" (interval to car ahead) | "ldr" (gap to leader)
const towerRowsByKey = new Map();
let prevFlHolderKey = null;
let radarLastDrawMs = 0;
let radarVisibleNow = false;
let _lastTowPct = -1;
let _lastBattleKey = "";
let gearPopUntilMs = 0;
let ffbClipHoldSec = 0;
let launchPillTimer = 0;
let launchPillHideTimer = 0;
let checkeredCooldownTimer = 0;
let checkeredPendingOpen = null;
let lightsOutTick = 0;
let launchArmed = false;
let launchReactionMs = null;
let gridTrigger = null;
let gridHeldBrakeDuringBuild = false;
let aiJumpStartFlagged = false;
let aiPitSpeedingCount = 0;
let lapTopSpeedMps = 0;
let currentCountdownLit = 0;
let lastPreLimThrottle = 0;
let _ffbShiftDir = 0;
let _prevDrsActive = false;
let _mfdPage = 0;
let _mfdPageDirty = false;
let _prevCarTelTimeSec = 0;
let _ersSoc = 0.85;
let _ersMode = "BAL", _ersRest = 0, _boostHeld = false;
let _warnLeft = 0;
let _warnRight = 0;
let _warnRear = 0;
let _lastFlankL = 0;
let _lastFlankR = 0;
let _lastFlankB = 0;
let _visorSpray = 0;
let _visorGrime = 0;
let _tearOffActive = false;
let _tearOffProgress = 0;
let straightFor = 0; // s of full speed on a straight with clear air: when a driver has a hand free
/** The outer film comes off the visor. */
function pullTearOff() {
  _tearOffActive = true;
  _tearOffProgress = 0;
  audio.playVisorTear();
}
let _playerActiveCompound = "S";
let _lastBoxKeyMs = -Infinity;
let prevChaseSlipMag = 0;
let chaseSlipSwing = 0;
let tvDirectorMode = storageGet("sttr-tv-director") !== "false";
let _lastTvCamLabel = "";
let _lastTvCamOnboard = false;
let dualSense = null;
const wheelContact = new WheelContact();
const _flatSpotSev = wheelContact.flat;
const _wheelSpinArr = new Float32Array(4);
const _raceWear = new Float32Array(4);
const _damageZones = {
  front_wing_L: 0, front_wing_R: 0, nose_cone: 0,
  sidepod_L: 0, sidepod_R: 0, rear_wing: 0,
  engine_cover: 0, engine: null, diffuser: 0, floor: 0,
  wheel_FL: 0, wheel_FR: 0, wheel_RL: 0, wheel_RR: 0,
  mirror_L: 0, mirror_R: 0,
};
const _engTel = {
  speed: 0, inPit: false, inRace: false, wet: false,
  frontLockEvent: false, brakedLater: false,
  tireTempFL: 80, tireTempFR: 80, tireTempRL: 80, tireTempRR: 80,
  unsafeReleaseHold: false, frontWingDamage: 0, damage: 0, partFlags: 0,
  gapAheadSec: Infinity, gapBehindSec: Infinity, aheadCode: "", behindCode: "",
  playerPos: 0, drsEligible: false, raceElapsedSec: 0,
  neutral: false, rivalLockupAhead: false, rivalLockupCode: "",
};
const _tvOnboardOpts = { cornerTag: "", didCut: false, reverse: false };
const _tvInsertOpts = { allowOnboard: true, dynamicBrakingInsert: true };
let qualifyingForRace = false;
let lastQualifyingLapMs = null;
let raceSettings = (() => {
  try {
    const saved = JSON.parse(storageGet("sttr-race-settings") || "null");
    if (saved && typeof saved === "object") return { ...DEFAULT_RACE_SETTINGS, ...saved };
  } catch {}
  return { ...DEFAULT_RACE_SETTINGS };
})();
// A weather link returns to the selected grid even if browser storage is unavailable.
const returnPage = weatherPage(asked);
if (returnPage) raceSettings.sessionMode = returnPage === "race" ? "ai_race" : "trial";
const saveRaceSettings = () => storageSet("sttr-race-settings", JSON.stringify(raceSettings));

// The pause selector also works with the controller's normal menu navigation.
function nameOrderView() {
  quickGaps.value = relativeBoxOn ? "near" : rtGapMode;
  const mode = quickGaps.selectedOptions[0];
  orderSwitchEl.textContent = mode.dataset.short;
  orderSwitchEl.parentElement.dataset.gaps = mode.dataset.short;
  orderSwitchEl.title = `Race gaps · ${mode.text}. Change view (F2 for nearby cars)`;
  orderSwitchEl.setAttribute("aria-label", orderSwitchEl.title);
}
function setOrderView(mode) {
  if (!isLiveAiRace()) return;
  if (mode !== "near") rtGapMode = mode;
  toggleRelativeBox(mode === "near");
  renderRaceTower(true);
}
nameOrderView();
quickGaps.addEventListener("change", () => setOrderView(quickGaps.value));
orderSwitchEl.addEventListener("click", (event) => {
  setOrderView(quickGaps.options[(quickGaps.selectedIndex + 1) % quickGaps.length].value);
  if (event.detail) orderSwitchEl.blur();
});

// ---- One message at a time (race-display.js). The answer stands on <body data-note>, session.css does the rest.
const MESSAGES = ["wrong", "pit", "overlay", "status", "radio", "off", "hint", "launch", "sector"];
const oneMessage = new OneMessage(MESSAGES, ["wrong", "pit", "off"]), _ranks = Object.fromEntries(MESSAGES.map((id) => [id, 0]));
const gapPill = new GapPill(), statusEl = $("status"), statusTextEl = $("statusText"), bigTextEl = $("countdown"), hintEl = $("hint");
let _noteShown = null, _radioRank = 3, _pitAskedMs = 0, _upsetMs = -1e9, _upsetShown = false, _hurtShown = false, _lastGapMs = 0, _radarSeenMs = -1e9;
function syncMessages(now) {
  let note = null;
  if (started && !viewer && !raceReplayViewer && !photo.active) {
    const r = _ranks, calm = !_hurtShown, bad = statusTextEl.className === "bad";
    if (wreckWatch.active || wreckWatch.justHit || curr.speed > 6 && Math.abs(slipAngle()) > 0.75) _upsetMs = now;
    r.wrong = calm && _wrongShown ? 9 : 0;
    // Planned stop, limiter pressed by hand: said once. In the pit lane the sign stands all the time.
    const inPit = pitMgr.state !== "track" || pitMgr.onPitAsphalt;
    if (pitHudEl.hidden || inPit) _pitAskedMs = now;
    r.pit = !calm || pitHudEl.hidden ? 0 : inPit ? 8 : now - _pitAskedMs < 5000 ? 4.7 : 0;
    r.overlay = (calm || after.out.end) && bigTextEl.style.display !== "none" && !bigTextEl.classList.contains("launch") && !startGantryWrapEl.classList.contains("faded") ? 7 : 0;
    r.status = statusEl.hidden ? 0 : carGivenUp ? 6.3 : bad ? 6 : statusTextEl.className === "warn" ? 5.7 : 3.2;
    // At the wreck the line about him stands still: a call that is being read is finished, later ones are only heard
    r.radio = raceRadioEl.hidden ? 0 : carGivenUp && _radioRank > 6 && oneMessage.shown === "radio" ? 6.4 : _radioRank;
    r.off = calm && _offShown ? 5 : 0;
    r.hint = calm && !hintEl.hidden && now - _upsetMs > 1000 ? 4 : 0;
    r.launch = calm && !launchPillEl.hidden ? (launchPillEl.classList.contains("penalty") ? 6.5 : 3.5) : 0;
    r.sector = calm && !sectorBannerEl.hidden ? 2 : 0;
    if (carGivenUp || bad) oneMessage.fresh("status"); // what he may do next is still true after a word in between
    note = oneMessage.pick(r, now) || "none";
  }
  const upset = Boolean(note) && now - _upsetMs <= 1000;
  if (upset !== _upsetShown) document.body.classList.toggle("upset", _upsetShown = upset);
  if (note === _noteShown) return;
  _noteShown = note;
  if (note) document.body.dataset.note = note; else delete document.body.dataset.note;
}

function hideLaunchPill() {
  clearTimeout(launchPillTimer);
  clearTimeout(launchPillHideTimer);
  if (!launchPillEl) return;
  launchPillEl.classList.remove("show", "slow", "penalty", "below-comparison", "below-banner");
  launchPillEl.hidden = true;
  if (lpRtEl) lpRtEl.textContent = "";
  if (lpSplitEl) lpSplitEl.textContent = "";
}

// Use the first matching input tick after green. Wall-clock stalls, pause
// time and frame batching should not change the rating of a recorded input.
function observeLaunch(raw, speed) {
  const elapsed = (ticks.length - lightsOutTick) * DT_MS;
  if (elapsed > 10000) { launchArmed = false; return; }
  const first = launchReactionMs == null && !aiJumpStartFlagged && reacted(gridTrigger, raw);
  if (first) launchReactionMs = elapsed;
  const reached = speed * 3.6 >= 100;
  if (!first && !reached) return;
  const split = reached ? 'Green to 100 km/h ' + (elapsed / 1000).toFixed(2) + ' s' : '';
  if (aiJumpStartFlagged) {
    showLaunchPill("Jump start, 5 seconds added", split, true, true);
  } else if (launchReactionMs != null) {
    const time = (launchReactionMs / 1000).toFixed(3);
    showLaunchPill("Reaction " + time + " s, " + reactionRating(launchReactionMs), split, launchReactionMs >= 420);
  } else {
    showLaunchPill("Start", split);
  }
  if (reached) launchArmed = false;
}

function showLaunchPill(rtText, splitText = "", isSlow = false, isPenalty = false) {
  if (!launchPillEl || !lpRtEl) return;
  clearTimeout(launchPillTimer);
  clearTimeout(launchPillHideTimer);
  oneMessage.fresh("launch");
  lpRtEl.textContent = rtText;
  if (lpSplitEl) lpSplitEl.textContent = splitText;
  const hasBanner = Boolean(sectorBannerEl && !sectorBannerEl.hidden);
  const hasComp = Boolean(
    (deltaBarEl && deltaBarEl.style.display === "block")
    || (comparisonEl && comparisonEl.classList.contains("battle-pill") && deltaEl?.textContent)
    || (pitHudEl && !pitHudEl.hidden),
  );
  launchPillEl.classList.toggle("slow", !!isSlow && !isPenalty);
  launchPillEl.classList.toggle("penalty", !!isPenalty);
  launchPillEl.classList.toggle("below-banner", hasBanner);
  launchPillEl.classList.toggle("below-comparison", !hasBanner && hasComp);
  const wasHidden = launchPillEl.hidden;
  launchPillEl.hidden = false;
  if (wasHidden) requestAnimationFrame(() => launchPillEl.classList.add("show"));
  else launchPillEl.classList.add("show");
  launchPillTimer = setTimeout(() => {
    launchPillEl.classList.remove("show");
    launchPillHideTimer = setTimeout(() => { launchPillEl.hidden = true; }, 200);
  }, isPenalty ? 3400 : 2200);
}

function hideRaceRadio() {
  clearTimeout(raceRadioTimer);
  clearTimeout(raceRadioHideTimer);
  raceRadioPriority = 0;
  raceRadioUntilMs = 0;
  if (!engineer.speaking) audio.setRadioDuck?.(false);
  if (!raceRadioEl) return;
  raceRadioEl.classList.remove("show", "spotter", "urgent", "purple", "go");
  raceRadioEl.hidden = true;
  if (rrDirEl) { rrDirEl.hidden = true; rrDirEl.textContent = ""; }
}

function showRaceRadio(text, source = "", opts = null) {
  if (!engineerOn && !opts?.forceShow) return;
  if (!raceRadioEl || !rrTextEl || !text) return;
  const now = performance.now();
  const code = opts?.code || "";
  const isSpotter = source === "spotter" || opts?.source === "spotter";
  const isUrgent = opts?.urgency === "urgent"
    || code === "three_wide" || code === "yellow_ahead" || code === "yellow_flag"
    || code === "blue_flag" || code === "blue_flag_player" || code === "red_flag"
    || code === "damage" || code === "damage_box" || code === "wheel_lost"
    || code === "pit_speeding" || code === "unsafe_hold" || code === "jump_start";
  const isPurple = opts?.urgency === "purple" || code === "fastest_lap" || code === "purple"
    || code === "purple_sector" || code === "track_record";
  const isGo = opts?.urgency === "go" || code === "pit_go" || code === "pit_complete" || code === "go";
  const priority = opts?.priority ?? (isUrgent ? 3 : isSpotter ? 2 : source === "pit-crew" ? 2 : 1);
  // Urgent spotter calls preempt routine engineer notes; routine chatter never cuts off an active spotter call.
  if (priority < raceRadioPriority && now < raceRadioUntilMs && !opts?.interrupt && code !== "unsafe_hold" && code !== "red_flag") return;
  clearTimeout(raceRadioTimer);
  clearTimeout(raceRadioHideTimer);
  raceRadioPriority = priority;
  _radioRank = code === "red_flag" || code === "crash" ? 6.2 : isUrgent ? 5.5 : isSpotter ? 4.5 : 3;
  oneMessage.fresh("radio");
  const holdMs = isSpotter ? 2600 : Math.max(4200, Math.min(7600, (opts?.spokenSec || 0) * 1000 + 600));
  raceRadioUntilMs = now + (isSpotter ? 1800 : 1200);
  rrTextEl.textContent = text;
  const tagEl = raceRadioEl.querySelector(".rrTag");
  if (tagEl) {
    tagEl.textContent = opts?.speaker ?? (isSpotter ? "Spotter"
      : source === "driver" ? "You"
        : source === "pit-crew" || source === "pit-wall" ? "Pit wall"
          : source === "cloudflare-ai" || source === "local" || source === "engineer" ? "Engineer"
            : "Race control");
  }
  if (rrDirEl) {
    const dirTxt = (code === "car_left" || code === "left") ? "◀"
      : (code === "car_right" || code === "right") ? "▶"
        : (code === "three_wide" || code === "both") ? "◀ ▶"
          : "";
    rrDirEl.textContent = dirTxt;
    rrDirEl.hidden = !dirTxt;
  }
  raceRadioEl.classList.toggle("spotter", !isUrgent && (opts?.speaker ? opts.speaker === "Spotter" : isSpotter));
  raceRadioEl.classList.toggle("urgent", isUrgent);
  raceRadioEl.classList.toggle("purple", !isUrgent && isPurple);
  raceRadioEl.classList.toggle("go", !isUrgent && !isPurple && isGo);
  const wasHidden = raceRadioEl.hidden;
  raceRadioEl.hidden = false;
  if (wasHidden) requestAnimationFrame(() => raceRadioEl.classList.add("show"));
  else raceRadioEl.classList.add("show");
  const cueArg = code || (isSpotter ? "spotter" : source || "engineer");
  if (!opts?.suppressAudioClick) {
    if (audio.playRadioClick) audio.playRadioClick(true, { code: cueArg, source: source || (isSpotter ? "spotter" : "engineer"), pan: opts?.pan });
    else audio.beep(1040, 55, "sine", 0.08);
  }
  raceRadioTimer = setTimeout(() => {
    raceRadioEl.classList.remove("show");
    raceRadioPriority = 0;
    if (!opts?.suppressAudioClick) audio.playRadioClick?.(false);
    raceRadioHideTimer = setTimeout(() => { raceRadioEl.hidden = true; }, 200);
  }, holdMs);
}

let engineerOn = false; // set by the radio choice on the Sound page
const engineer = new RaceEngineerDirector({
  enabled: engineerOn,
  voiceEnabled: engineerOn,
  ttsEndpoint: "", // Only the bundled race crew may speak on this radio.
  onRadio: (msg, src, ev) => {
    if (!engineerOn) return;
    let caption, spokenSec, speaker;
    // The director owns one transmission (recording or tone). The
    // caption must never trigger a second click or queue another warning.
    if (!audio.muted && !viewer && !raceReplayViewer && (!engineer.still || ev.preview)) {
      if (engineer.voiceEnabled) {
        engineer.speakCue(msg, ev.priority, ev, (id, seconds) => {
          caption = recordedCaption(id);
          speaker = recordedSpeaker(id);
          spokenSec = seconds;
        });
      } else if (voiceClips.mode === "text") {
        const cue = voiceClips.select(ev);
        if (cue?.tone) voiceClips.play(cue.tone, ev.pan);
      }
    }
    showRaceRadio(caption?.text ?? msg, caption?.source ?? src, {
      code: ev.code, spokenSec, speaker: speaker ?? radioRole(ev), interrupt: ev.interrupt,
      priority: ev.priority,
      pan: ev.pan,
      suppressAudioClick: true,
    });
    return true;
  },
  onRadioClick: (opening, opts) => audio.playRadioClick?.(opening, opts),
  onRadioDuck: (active) => audio.setRadioDuck?.(active),
});
engineer.setAudio?.(audio);
engineer.setVoiceClips(voiceClips);

// ---- What a hard blow does to people (aftermath.js): who is hurt, who steers no more, how far the camera stands off, when a
// race stops. It reads the simulation and never writes to it; inputs that are let go are recorded as they were given.
const after = new Aftermath(), narrowEar = new NarrowEar(audio);
const score = new SessionScore();
keepSolemn(after, { audio, engineer });
const _heat = { flames: 0, smoke: 0 }, _seat = new THREE.Vector3(), _afterIn = { speed: 0, flames: 0, smoke: 0, out: false, care: 0 }, _earIn = { alive: true, awake: true };
const _loose = Array.from({ length: 14 }, () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, r: 0.3, mass: 8, hard: 0.8 }));
const _blackEdge = document.body.appendChild(document.createElement("div"));
_blackEdge.id = "blackEdge";
_blackEdge.setAttribute("aria-hidden", "true");
_blackEdge.style.cssText = "position:fixed;inset:0;pointer-events:none;opacity:0;z-index:1;background:radial-gradient(ellipse at center,#0000 12%,#000 82%)";
let _afterLine = "", _afterLook = 0, _afterWait = 0, _afterWide = 0, _afterRed = false, _afterBlack = 0, _afterCut = false, _afterMenu = false;
const injuriesOn = () => { const on = injuriesShown(); after.setShown(on); crowdLife?.casualties?.setShown(on); };
injuriesOn();
$("injuries")?.addEventListener("input", (e) => setTimeout(injuriesOn, 0));
if (crowdLife?.casualties) {
  crowdLife.casualties.trackId = seedOf(trackHashHex);
  crowdLife.casualties.onHurt = (info) => after.people(info);
  crowdLife.casualties.onCall = (x, y, z) => audio.places?.event("shout", 0.75, { x, y, z }, 30); // somebody calls for help
}
function resetAftermath(race) {
  after.start({ track: trackHashHex, race });
  score.reset();
  _afterLine = ""; _afterLook = _afterWait = _afterWide = _saidUntil = 0; _afterRed = _afterMenu = _helped = false;
}
/** Wheels, wings and panels in the air: what they hit is up to casualties.js. */
function flyingParts() {
  for (let i = 0; i < 14; i++) {
    const o = _loose[i], b = (i < 10 ? destruction._carParts?.[i] : destruction._detachedWheels?.[i - 10])?.body;
    if (!b?.active) { o.vx = o.vy = o.vz = 0; continue; }
    o.x = b.pos.x; o.y = b.pos.y; o.z = b.pos.z; o.vx = b.vel.x; o.vy = b.vel.y; o.vz = b.vel.z;
    o.r = i < 10 ? 0.7 * Math.max(b.hx, b.hy, b.hz) : 0.33; o.mass = i < 10 ? 8 : 20; o.hard = i < 10 ? 0.75 : 0.95;
  }
  return _loose;
}
const headingOf = (q) => Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
const looseMass = (ev) => describeStruck(ev).mass;
/** Hands off the wheel: the steering runs back to the middle by itself, no foot on anything. */
function letGo(raw) {
  if (raw.onlineAids) raw.onlineAids &= ~(STEER_SOFT | STEER_FULL);
  raw.steer = lastSteer * 0.985;
  raw.throttle = 0;
  raw.brake = after.out.end ? 0.7 : 0; // the session is over: the marshals have cut the engine
  raw.handbrake = raw.shiftUp = raw.shiftDown = false;
}
let _crewsElsewhere = null, _said = "", _saidUntil = 0, _helped = false;
const SPEAKERS = { doctor: "Doctor", marshal: "Marshal", driver: "You", pit: "Pit wall" };
/** Words at the wreck: they stand in the one line at the bottom for as long as it takes to read them. */
function sayAtWreck({ who, text, byPlayer }) {
  if (!byPlayer || !carGivenUp) return;
  _said = `${SPEAKERS[who] ?? "Marshal"}: \u201c${text}\u201d`;
  _saidUntil = performance.now() + Math.max(2400, 1300 + 60 * text.length);
  _afterLook = 0;
}
/** The scene of another car nearby that keeps the crews from coming to the player's, or null. */
function crewsElsewhere() {
  let other = null;
  for (const s of rescue?.scenes ?? []) {
    if (!s.on || !s.hasCar) continue;
    if (s.byPlayer) return null;
    if (s.pos.distanceToSquared(car.position) < 70 * 70) other = s;
  }
  return other;
}
function stepAftermath(dt) {
  const s = _afterIn, race = isLiveAiRace(), o = after.out;
  _seat.set(0, 0.35, 0.1).applyQuaternion(car.quaternion).add(car.position);
  heatAt(_seat.x, _seat.y, _seat.z, effects.isEngineFireActive?.() ? effects._engineFireLevel ?? 0.6 : 0, effects.getWorldFires?.(), _heat);
  s.speed = curr.speed || 0; s.flames = _heat.flames; s.smoke = _heat.smoke; s.out = playerCarAbandoned();
  s.care = after.you.blows ? crowdLife?.careNear?.(car.position.x, car.position.z) ?? 0 : 0;
  after.frame(dt, s);
  _earIn.alive = after.you.rank < 5 || !after.shown; _earIn.awake = after.condition.awake !== false;
  narrowEar.update(o.narrow, dt, _earIn);
  if (o.fire) {
    _clFirePos.set(0, -0.3, -1.6).applyQuaternion(car.quaternion).add(car.position);
    if (o.fire >= 2) startCrowdFire(_clFirePos, o.fire === 3 ? 1.3 : 0.9, 45, null);
    else effects.emitGrillSmoke(_clFirePos, 1, 1);
  }
  if (o.say) engineer.emitExternal?.(o.say, "race-control", ENGINEER_PRIORITY.CRITICAL, performance.now() * 0.001, { code: "crash" });
  if (o.red && !_afterRed) { _afterRed = true; if (race) aiRace.redFlag?.({ reason: o.red }); }
  // The camera leaves the cockpit and stands off; a run on one's own ends here
  wreckWatch.out = o.over && !o.end;
  if (o.over && !carGivenUp && !drill && (o.end ? after.endT > 1.3 : s.speed < 1.2 && (wreckWatch.active || (_afterWait += dt) > 3))) { // help has been called first: nothing moves on afterwards
    giveUpCar(!race);
    if (o.end) showOverlay(SESSION_OVER.title, { color: "#ffffff", fontSize: "42px" });
  }
  if (o.end && !race && after.endT > 5 && !menu.open && !_afterMenu && !rescue?.medical?.quiet) { _afterMenu = true; showMenu(SESSION_OVER.title); }
  if (carGivenUp && o.wide !== _afterWide) { _afterWide = o.wide; aimWreckCamera(_crewsElsewhere?.pos); }
  const black = o.black * (cameraMode === "chase" && !o.end ? 0 : 1);
  if (Math.abs(black - _afterBlack) > 0.004) { _afterBlack = black; _blackEdge.style.opacity = black.toFixed(3); }
  const helpless = after.out.cut || carGivenUp || wreckWatch.stuck > 0; // no driving hints for somebody who cannot drive
  if (helpless !== _afterCut) document.body.classList.toggle("driverOut", _afterCut = helpless);
  const hurt = o.wide > 0 || Boolean(o.end) || carGivenUp && rescue?.medical?.quiet === true; // nothing stands on the screen but one line about him
  if (hurt !== _hurtShown) {
    document.body.classList.toggle("hurt", _hurtShown = hurt);
    if (hurt) {
      hideLaunchPill(); hideSectorBanner();
      if (!carGivenUp && !wreckWatch.active) setStatus(""); // the lap no longer matters
    }
  }
  if (carGivenUp && (_afterLook -= dt) <= 0) {
    _afterLook = 0.5;
    // Two wrecks close together are cleared one after the other: until it is his turn the player watches the first
    const other = crewsElsewhere();
    if (other !== _crewsElsewhere) {
      _crewsElsewhere = other;
      aimWreckCamera(other?.pos);
      lightWreck();
    }
    const said = performance.now() < _saidUntil ? _said : "", known = rescue?.medical?.word(after);
    if (!_helped) _helped = rescue?.scenes?.some((s) => s.on && s.byPlayer) ?? true;
    const text = other ? "The marshals are at the other car first" : said || known || !_helped && "Help is on the way" || after.lines().join(". ") || "The marshals are with you"; // stays for as long as one watches
    if (text !== _afterLine || $("status").hidden) { _afterLine = text; setStatus(`${text}${/[.?!\u201d]$/.test(text) ? "" : "."} ${pressReset()} to start again`, "warn"); clearTimeout(statusTimer); }
  }
}
// Natural rotating radio variants (zero-GC: index counters into frozen arrays)
const JUMP_START_LINES = Object.freeze([
  "Ah, we jumped it — that's a five-second penalty. Head down, we can win it back.",
  "Jump start, mate. Five seconds added at the flag. Plenty of race left, just drive.",
  "Stewards have us for a jump start, five seconds. Forget it — build the gap.",
]);
let _jumpStartLineIdx = 0;
function nextJumpStartLine() {
  const line = JUMP_START_LINES[_jumpStartLineIdx];
  _jumpStartLineIdx = (_jumpStartLineIdx + 1) % JUMP_START_LINES.length;
  return line;
}
const PIT_IN_LINES = Object.freeze([
  "Box, box — hold the brakes for service.",
  "In the box, foot on the brake. Boys are on it.",
  "Stop on the marks, hold it there.",
]);
let _pitInLineIdx = 0;
const PIT_GO_LINES = Object.freeze({
  S: Object.freeze(["Softs are on — go, go, go!", "Fresh softs, clear to go — go, go!"]),
  M: Object.freeze(["Mediums on — go, go, go!", "Fresh mediums, you're clear — go!"]),
  H: Object.freeze(["Hards are on — go, go, go!", "Fresh hards, clear to go — go!"]),
  W: Object.freeze(["Wets are on — go, go, go!", "Full wets fitted, careful on the exit — go!"]),
});
let _pitGoLineIdx = 0;
engineer.onBoxToggle = (confirmed) => {
  if (pitMgr.boxRequested !== confirmed) pitMgr.setBoxRequested?.(confirmed);
  syncPitMfdUI();
};
const season = new Season({ playerTeamId: activeTeamLivery.id });
const _smokeAt = new THREE.Vector3();
let _engineSmokeSec = 0;
let safetyCarView = null; // made with the first race that is long enough for one
const dutyRadio = new DutyRadio((text, urgent) => {
  engineer.emitExternal(text, "engineer", urgent ? ENGINEER_PRIORITY.PIT : ENGINEER_PRIORITY.STRATEGY, performance.now() * 0.001,
    { code: "pit_rules", category: "pit_rules", bypassCooldown: true });
  if (urgent && !_hurtShown) setStatus(text, "warn");
});
const aiRace = new AIRaceManager(track, {
  scene,
  heroAssets,
  sampleGroundHeight: ambience.userData.sampleGroundHeight,
  pitLane: ambience.userData.pitLane,
  canCoachPass: () => pitMgr.state === "track" && !pitMgr.onPitAsphalt && !lastOffTrack && !carGivenUp &&
    !after.out.cut && !after.out.red && !after.out.solemn && !after.out.over && !(rescue?.caution?.level > 0),
  onCarContact: (ev) => {
    if (!ev?.worldPos) return;
    if (!ev.lightRub) {
      raceReplayRec.contact(aiRace.raceElapsedMs * 0.001, aiRace.playerLap, ev.rival?.code || "rival", ev.approachSpeed);
      _touchedAt[ev.index] = aiRace.raceElapsedMs;
      _touchedBy = ev.index;
    }
    _contactPos.set(ev.worldPos[0], ev.worldPos[1], ev.worldPos[2]);
    _contactNrm.set(ev.normal[0], ev.normal[1], ev.normal[2]);
    const sev = Math.min(1.4, Math.max(0.18, ev.approachSpeed / 16));
    effects.emitImpactBurst?.(_contactPos, _contactNrm, ev.lightRub ? sev * 0.45 : sev, 1);
    // Wheel-to-wheel shunt with the player: the stands gasp (rubs are ignored)
    if (!ev.lightRub) {
      reactCrowdToCrash(_contactPos, _contactNrm, sev * 0.8, 9, true, null);
      if (sev < .85) audio.trackside.event("contact", _contactPos);
      dentRival(ev.index, sev * 0.8, _contactDent.copy(_contactNrm).negate(), 0, false);
    }
  },
  onIncident: onAiIncident,
  onPlayerFlag: onRaceFlag,
  onSteward: (d) => {
    raceReplayRec.decision(d, aiRace.cars);
    if (d.who !== "player") return;
    if (d.seconds) showOverlay(d.serve === "through" ? "Drive-through" : d.serve === "stopgo" ? "Stop and go" : `${d.serve ? "" : "+"}${d.seconds} s`, { color: "var(--bad)", fontSize: "44px", hideAfterMs: 1800 });
    if (!_hurtShown) setStatus(d.text, d.seconds ? "bad" : "warn"); // it stands on the result page as well
    engineer.notifySteward(d);
    if (d.serve && d.reason !== "jump_start" && d.reason !== "pit_speed") dutyRadio.penalties(aiRace, { told: true }); // those two are said after the lap
  },
  onRedFlag: () => {
    raceReport.redFlag(aiRace);
    engineer.takeFlag(0, performance.now() * .001);
    audio.stopCelebration();
    showOverlay("Red flag", { color: "var(--bad)", hideAfterMs: 4000 });
  },
  onRadio: (msg, src, code) => {
    if (code && src === "race-control") {
      engineer.raceControl(code, aiRace, msg, performance.now() * 0.001);
      return;
    }
    if (carGivenUp && src !== "race-control") return; // no blue flags for somebody who stands beside his car
    if (engineer.emitExternal) engineer.emitExternal(msg, src);
    else showRaceRadio(msg, src);
  },
  onLapProgress: (ev) => {
    if (ev.type === "lap_complete") {
      raceReport.lap(aiRace, sim, curr, ev.lap, ev.lapMs);
      if (ev.lapMs > 0) {
        raceTiming.lap(ev.lapMs);
        recordLastRaceSector(ev.lapMs);
      }
      sectorTicks = [];
      prevCpMask = 0;
      raceLapStartTicks = ticks.length;
      resetLiveMiniSectors();
      renderSectors([]);
      const lastLap = ev.nextLap >= aiRace.totalLaps;
      $("lapLabel").textContent = "Race";
      showOverlay(lastLap ? "Last lap" : `Lap ${ev.nextLap} / ${aiRace.totalLaps}`, {
        color: lastLap ? "var(--accent)" : "#ffffff",
        inTiming: true,
        hideAfterMs: 1450,
      });
      // Final-lap radio is emitted once authoritatively via aiRace.pollSpotterEvent() -> engineer.submitSpotterEvent()!
      const sRowsLap = aiRace.getStandings(sanitizeClientDriverName($("name").value) || "YOU");
      dutyRadio.check(aiRace);
      const gaps = readRaceGaps(sRowsLap);
      engineer.recordLapGap?.(ev.lap ?? Math.max(1, (ev.nextLap ?? 2) - 1),
        gaps.gapAheadSec, gaps.gapBehindSec, gaps.aheadId, gaps.behindId);
      if (gaps.playerPos > 0 && gaps.playerPos <= 3) audio.triggerCrowdCheer?.("sector", gaps.playerPos === 1 ? 0.95 : 0.72, 0);
      keepLongRace();
    } else if (ev.type === "last_call" && !carGivenUp) {
      if (!_hurtShown) setStatus(`${ev.home ? "The winner is home" : "The others are out"}. Your race ends in ${ev.seconds} s unless you drive on`, "warn");
    } else if (ev.type === "race_suspended") {
      void askForRestart(ev);
    } else if (ev.type === "race_finished") {
      onAIRaceFinished(ev.standings, ev.red);
    }
  },
});
aiRace.setWet?.(wet);
const circuitDrsZones = computeCircuitDrsZones(track, aiRace.geom);
minimap.setDrsZones?.(circuitDrsZones);

const pitHudEl = $("pitHud");
const pitBadgeEl = $("pitBadge");
const pitLimitEl = $("pitLimit");
const pitMsgEl = $("pitMsg");
const pitAlignEl = $("pitAlign");
const pitSteerCueEl = $("pitSteerCue");
const pitDistMarkerEl = $("pitDistMarker");
const pitBarEl = $("pitBar");
const pitBarFillEl = $("pitBarFill");
let lastPitHudKey = "";

const _pitJackQuat = new THREE.Quaternion();
const _pitJackEuler = new THREE.Euler(0, 0, 0, "YXZ");
let _pitDropFired = false;
let _pitCamBlend = 0;
const _pitCamPos = new THREE.Vector3();
const _pitCamLook = new THREE.Vector3();
const _pitSavedPos = new THREE.Vector3();
const _pitSavedLook = new THREE.Vector3();
let _prevPitLimiter = false;

aiRace.setWorldColliders?.(ambience.userData.worldColliders ?? []); // where a wreck can and cannot come to rest
const pitExit = aiRace.pitLane ? new PitExitTraffic(track, aiRace.geom, aiRace.pitLane) : null;
function penaltyDone() {
  aiRace._standingsDirty = true;
  setStatus("Penalty served", "ok");
  dutyRadio.penalties(aiRace);
  syncPitMfdUI();
}
let _oldSet = null; // the tyres that come off at a stop
const restartPage = new RestartPage();
const KIND_WORD = { S: "soft", M: "medium", H: "hard", W: "wet" };
/** The cars have slowed down after a red flag, and the race goes on (race-restart.js). */
async function askForRestart(ev) {
  if (carGivenUp || after.out.cut || after.out.over) return endHere(aiRace);
  holdSession();
  hideLaunchPill();
  hideSectorBanner();
  togglePitMfd(false);
  const wear = Math.max(...[0, 1, 2, 3].map((i) => sim.tireWear(i)));
  const kind = await restartPage.ask({ ...ev, wet }, restartTyres(aiRace, wear), wear < 0.15 ? "" : wet ? "W" : fromShelf(aiRace, plannedPitCompound()));
  if (kind === null) { endHere(aiRace); releaseSession(); return; }
  effects.reset();
  destruction.reset();
  forgetMovedObjects();
  resetAftermath(true);
  resetCrowd(150);
  audioRotors.reset();
  mendCar();
  pitMgr.reset();
  pitMgr.setServiceEnabled(pitServiceAllowed());
  const at = lineUp(aiRace), on = placeCar(aiRace, sim, at, kind);
  if (!wet) _playerActiveCompound = on;
  for (const wheel of wheelMeshes) wheel.userData.setCompound?.(KIND_WORD[wet ? "W" : on]);
  startCarSetup();
  prev = curr = gridState(sim);
  raceLapStartTicks = ticks.length;
  sectorTicks = [];
  prevCpMask = 0;
  renderSectors([]);
  launchArmed = gridHeldBrakeDuringBuild = aiJumpStartFlagged = gantryFadedForLap = false;
  countdownLitN = 0;
  countdownMs = countdownTotalMs = 3950 + Math.round(Math.random() * 1450);
  snapCamera = true;
  raceReport.resume(at.lap);
  engineer.goOn();
  dutyRadio.check(aiRace);
  syncPitMfdUI();
  releaseSession();
  setStatus(`New start in lap ${at.lap} of ${aiRace.totalLaps}. You are in place ${at.slot}`, "ok");
}
/** The pictures of a car that has been repaired and has other tyres. */
function mendCar() {
  audioRotors.service();
  crumple.reset();
  destruction.repairCarParts?.();
  car.userData.setWindscreenCrack?.(0);
  wheelContact.reset();
  effects.resetTires();
  for (let i = 0; i < wheelMeshes.length; i++) wheelMeshes[i].userData.setFlatSpot?.(0, 0);
  _raceWear.fill(0);
  car.userData.setRaceWear?.(0, 0, 0, 0);
  _visorGrime = 0;
  _tearOffActive = false;
  _tearOffProgress = 0;
  lastPartFlags = 0;
  lastCrackLevel = 0;
  audio.setDamageState?.(0, 0, 0, 0, 0);
}
const pitMgr = new PitLaneManager(ambience.userData.pitLane, {
  serviceEnabled: practice,
  onLaneEntry: () => {
    if (!isLiveAiRace()) return;
    aiRace.stewards.intoLane(aiRace);
    dutyRadio.penalties(aiRace, { boxing: true });
  },
  penaltyAtBox: () => isLiveAiRace() && aiRace.phase === "racing" ? aiRace.stewards.atBox() : null,
  onPenaltyServed: (stop) => {
    aiRace.stewards.stood(stop);
    penaltyDone();
  },
  onLanePassed: () => { if (isLiveAiRace() && aiRace.stewards.wentThrough()) penaltyDone(); },
  onPitSpeeding: (_snap, speedKmh) => {
    audio.playTelemetryChime?.("pit_speeding");
    const pitLimitKmh = (ambience.userData.pitLane?.speedLimitMps ?? 22.2222) * 3.6;
    engineer.notifyPitSpeeding(speedKmh, performance.now() * 0.001, pitLimitKmh);
    if (isLiveAiRace() && aiRace.phase === "racing") {
      aiPitSpeedingCount++;
      aiRace.stewards.add(aiRace, { reason: "pit_speed", what: "Too fast in the pit lane", seconds: 5 });
      showLaunchPill("Too fast in the pit lane", `${Math.round(speedKmh)} km/h, 5 seconds penalty`, true, true);
    } else {
      showLaunchPill("Too fast in the pit lane", `${Math.round(speedKmh)} km/h`, true, true);
    }
  },
  onServiceStart: (snap) => {
    if (isLiveAiRace()) raceReport.box(aiRace, sim, curr);
    _oldSet = isLiveAiRace() && aiRace.playerShelf ? readSet(sim, aiRace.playerCompound) : null;
    wheelWork.reset();
    _pitDropFired = false;
    // Immediately dismiss any lingering launch gantry / LIGHTS OUT banner during Box #27 servicing
    clearTimeout(countdownHideTimer);
    countdownHideTimer = 0;
    gantryFadedForLap = true;
    syncStartGantry(0, false, false);
    startGantryWrapEl?.classList.add("faded");
    const cdPitStart = $("countdown");
    if (cdPitStart) cdPitStart.style.display = "none";
    document.body.classList.add("pit-servicing");
    camera.userData.tvLabel = "Pit lane, your box";
    camera.userData.tvArchetype = "trackside";
    if (tvCamTextEl) {
      _lastTvCamLabel = "Live · Pit lane, your box";
      tvCamTextEl.textContent = _lastTvCamLabel;
    }
    if (tvCamPillEl) {
      _lastTvCamOnboard = false;
      tvCamPillEl.classList.toggle("onboard", false);
    }
    const dur = snap?.serviceDuration ?? PIT_SERVICE_DURATION_SEC;
    audio.playPitService?.(dur, isCockpitLike(cameraMode), /* skipWheelGuns */ true, /* deferDrop */ true);
    const pitComp = snap.nextCompound;
    syncPitBox3D(true, true, false, 0, pitMgr.getCornerProgress?.(), pitComp, snap);
    const pitInMsg = PIT_IN_LINES[_pitInLineIdx];
    _pitInLineIdx = (_pitInLineIdx + 1) % PIT_IN_LINES.length;
    engineer.emitExternal?.(pitInMsg, "pit-crew", ENGINEER_PRIORITY.PIT, performance.now() * 0.001, {
      code: "pit_in", bypassCooldown: true, words: snap.wingSwapActive ? ["v_chief_nose"] : null,
    });
    crowdLife?.notify?.("pit_stop_start");
  },
  onServiceComplete: (snap) => {
    // A long frame can skip the last quarter second of the animation.
    if (!_pitDropFired) audio.playPitDrop?.(isCockpitLike(cameraMode));
    mendCar();
    audio.triggerCrowdCheer?.("sector", 0.65, 0);
    const nextComp = snap.nextCompound;
    if (nextComp !== "W") _playerActiveCompound = nextComp;
    syncPitBox3D(true, false, true, 1, pitMgr.getCornerProgress?.(), nextComp);
    const nextCompFull = nextComp === "W" ? "wet" : nextComp === "H" ? "hard" : nextComp === "M" ? "medium" : "soft";
    for (let i = 0; i < wheelMeshes.length; i++) wheelMeshes[i].userData.setCompound?.(nextCompFull);
    if (isLiveAiRace() && (aiRace.phase === "racing" || aiRace.phase === "red")) {
      const set = aiRace.takePlayerSet(nextComp, _oldSet);
      writeSet(sim, set);
      aiRace.recordPlayerPitStop?.(nextComp, set?.wear > 0);
      raceReport.release(aiRace, sim, curr, snap, set?.wear);
      dutyRadio.check(aiRace);
    }
    syncPitMfdUI();
    const busyExit = !!(pitExit && isLiveAiRace() && pitExit.live(curr, true, aiRace.cars));
    const engEv = engineer.notifyPitComplete(snap, performance.now() * 0.001, busyExit);
    if (!engEv && !snap.unsafeReleaseHold && snap.state === "released") {
      const goSet = PIT_GO_LINES[nextComp] || PIT_GO_LINES.M;
      const goMsg = goSet[_pitGoLineIdx % goSet.length];
      _pitGoLineIdx = (_pitGoLineIdx + 1) % 2;
      engineer.emitExternal?.(goMsg, "pit-crew", ENGINEER_PRIORITY.PIT, performance.now() * 0.001, { code: "pit_go", bypassCooldown: true });
    }
    _clPit.grade = snap?.stopPrecisionGrade === "pinpoint" ? "perfect" : snap?.stopPrecisionGrade === "long" ? "slow" : "good";
    crowdLife?.notify?.("pit_stop_complete", _clPit);
  },
  onPitStateChange: (state) => {
    if (pitMfdOpen) syncPitMfdUI();
    const pitComp = plannedPitCompound();
    if (state === "in_pit_lane" || state === "in_box") {
      syncPitBox3D(true, false, false, 0, pitMgr.getCornerProgress?.(), pitComp);
    } else if (state === "track") {
      syncPitBox3D(false, false, false, 0, pitMgr.getCornerProgress?.(), pitComp);
    }
  },
});

function renderPitHud(snap) {
  if (!pitHudEl) return;
  const visible = started && !viewer && !photo.active && Boolean(
    snap && (snap.state !== "track" || snap.limiterActive || snap.boxRequested),
  );
  if (!visible) {
    if (!pitHudEl.hidden) {
      pitHudEl.hidden = true;
      lastPitHudKey = "";
    }
    return;
  }
  let badge = "Pit limiter";
  let limitTxt = `${snap.speedLimitKmh} km/h`;
  let msg = "Press K to release";
  let cls = "";
  let barPct = -1;
  let showAlign = false;
  let steerTxt = "● In line";
  let steerOff = false;
  let distPct = 0;

  const penalty = laneWords(snap, isLiveAiRace() ? aiRace.stewards.player : null);
  if (penalty) {
    ({ badge, msg } = penalty);
    limitTxt = penalty.limit || limitTxt;
    cls = "amber";
    if (snap.state === "penalty") barPct = Math.round(100 * (1 - snap.penaltyLeft / snap.penaltySec));
  } else if (snap.state === "servicing") {
    const gradeLbl = snap.stopPrecisionGrade === "pinpoint" ? "Perfect stop"
      : snap.stopPrecisionGrade === "long" ? "A little long" : "Good stop";
    if (snap.unsafeReleaseHold) {
      badge = "Wait";
      limitTxt = "Traffic";
      msg = "A car is passing";
      cls = "warn";
    } else {
      badge = "Your box";
      limitTxt = `${snap.serviceRemaining.toFixed(1)} s`;
      msg = gradeLbl;
    }
    barPct = Math.round(snap.serviceProgress * 100);
  } else if (snap.state === "released") {
    badge = "Go";
    limitTxt = snap.limiterActive ? `${snap.speedLimitKmh} km/h` : "Pit exit";
    msg = snap.stopPrecisionGrade ? `Stopped for ${(snap.stoppedSeconds || snap.serviceDuration || PIT_SERVICE_DURATION_SEC).toFixed(1)} s` : "Watch the cars at the pit exit";
    cls = "go";
  } else if (snap.state === "in_box") {
    badge = "Your box";
    limitTxt = snap.serviceEnabled ? "Stop" : "Open";
    msg = snap.serviceEnabled ? "Stop here" : "No stop planned";
    if (snap.serviceEnabled) {
      cls = "go";
      showAlign = true;
      const latLeft = (snap.boxDeltaZ || 0) * (snap.sideOut || 1);
      if (latLeft > 0.35) { steerTxt = "◄ Left"; steerOff = true; }
      else if (latLeft < -0.35) { steerTxt = "Right ►"; steerOff = true; }
      distPct = Math.round(Math.max(0, Math.min(1, 1 - Math.max(0, snap.boxDeltaAlong) / 30)) * 100);
    }
  } else if (snap.state === "in_pit_lane") {
    badge = snap.speedingWarn ? "Slow down" : "Pit lane";
    limitTxt = `${snap.speedLimitKmh} km/h`;
    const dAlong = snap.boxDeltaAlong ?? 0;
    const dM = Math.round(dAlong);
    const overshot = snap.serviceEnabled && !snap.servicedThisVisit && dAlong < -2.2 && dAlong > -14;
    if (overshot) {
      badge = "Your box";
      msg = "Too far, reverse";
      cls = snap.speedingWarn ? "warn" : "amber";
    } else {
      msg = dM > 2 ? `Your box in ${dM} m` : (dM < -4 ? "Pit exit" : "Approaching box");
      if (snap.speedingWarn) cls = "warn";
    }
    if (snap.serviceEnabled && !snap.servicedThisVisit && dAlong <= 32 && dAlong >= -6) {
      showAlign = true;
      const latLeft = (snap.boxDeltaZ || 0) * (snap.sideOut || 1);
      if (latLeft > 0.35) { steerTxt = "◄ Left"; steerOff = true; }
      else if (latLeft < -0.35) { steerTxt = "Right ►"; steerOff = true; }
      distPct = Math.round(Math.max(0, Math.min(1, 1 - Math.max(0, dAlong) / 30)) * 100);
    }
  } else if (snap.state === "approaching") {
    badge = "Pit entry";
    limitTxt = `${snap.speedLimitKmh} km/h`;
    const dLim = Math.round(snap.distToLimitIn || 0);
    msg = dLim > 1 ? `Speed limit in ${dLim} m` : "Keep to the pit lane";
  } else if (snap.boxRequested && !snap.limiterActive) {
    badge = "Stop this lap";
    const cLabel = BOX_COMP_NAMES[plannedPitCompound()];
    limitTxt = cLabel;
    msg = "The crew is ready";
    cls = "amber";
  }

  const belowComp = Boolean(
    (deltaBarEl && deltaBarEl.style.display === "block")
    || (comparisonEl && comparisonEl.classList.contains("battle-pill") && deltaEl?.textContent),
  );
  const key = `${badge}|${limitTxt}|${msg}|${cls}|${barPct}|${showAlign ? 1 : 0}|${steerTxt}|${distPct}|${belowComp ? 1 : 0}`;
  if (key === lastPitHudKey && !pitHudEl.hidden) return;
  lastPitHudKey = key;
  pitHudEl.hidden = false;
  pitHudEl.classList.toggle("below-comparison", belowComp);
  pitHudEl.classList.toggle("warn", cls === "warn");
  pitHudEl.classList.toggle("amber", cls === "amber");
  pitHudEl.classList.toggle("go", cls === "go");
  if (pitBadgeEl) pitBadgeEl.textContent = badge;
  if (pitLimitEl) pitLimitEl.textContent = limitTxt;
  if (pitMsgEl) pitMsgEl.textContent = msg;
  if (pitAlignEl) {
    pitAlignEl.hidden = !showAlign;
    if (showAlign) {
      if (pitSteerCueEl) {
        pitSteerCueEl.textContent = steerTxt;
        pitSteerCueEl.classList.toggle("steer-off", steerOff);
      }
      if (pitDistMarkerEl) pitDistMarkerEl.style.left = `${distPct}%`;
    }
  }
  if (pitBarEl) {
    pitBarEl.hidden = barPct < 0;
    if (barPct >= 0 && pitBarFillEl) pitBarFillEl.style.width = `${barPct}%`;
  }
}

function renderRaceTower(force = false) {
  const showQuali = isQualifyingTower();
  const showRace = isLiveAiRace();
  if (!raceTowerEl || (!showRace && !showQuali)) {
    if (raceTowerEl) raceTowerEl.hidden = true;
    return;
  }
  const now = performance.now();
  if (!force && now - lastTowerUpdateMs < 140) return;
  lastTowerUpdateMs = now;
  raceTowerEl.hidden = false;
  const pName = sanitizeClientDriverName($("name").value) || "YOU";
  const rows = aiRace.getStandings(pName);
  let myRow = rows[0];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].isPlayer) { myRow = rows[i]; break; }
  }
  if (rtPosBigEl && myRow) setText(rtPosBigEl, `P${myRow.pos}`);
  if (rtLapEl) {
    setText(rtLapEl, showQuali
      ? "Qualifying"
      : `Lap ${Math.min(aiRace.playerLap, aiRace.totalLaps)} / ${aiRace.totalLaps}`);
  }
  if (rtAiTagEl && !rtAiTagEl.hidden) rtAiTagEl.hidden = true;
  if (!rtListEl) return;

  // Identify fastest-lap holder across ALL standings rows (player + AI) using r.bestLapMs & r.id
  let flKey = null;
  let flCode = "";
  let flIsPlayer = false;
  let flBest = Infinity;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.bestLapMs > 0 && r.bestLapMs < flBest) {
      flBest = r.bestLapMs;
      flKey = r.isPlayer ? "__player__" : (r.id ?? `${r.code}_${r.hexCss}`);
      flCode = r.code;
      flIsPlayer = !!r.isPlayer;
    }
  }
  if (flKey && flKey !== prevFlHolderKey) {
    const prevHolder = prevFlHolderKey;
    prevFlHolderKey = flKey;
    if (prevHolder && !flIsPlayer && aiRace.phase === "racing") {
      engineer.emitExternal?.(`${flCode} just took fastest lap.`, "engineer", ENGINEER_PRIORITY.STRATEGY, performance.now() * 0.001, { code: "fastest_lap" });
    }
  }

  const activeFocusId = (followsField(cameraMode) && showRace && tvFocusIdx >= 0 && aiRace.cars[tvFocusIdx])
    ? aiRace.cars[tvFocusIdx].profile?.id
    : (followsField(cameraMode) && showRace && tvFocusIdx === -1 && tvManualFocusIdx === -1 ? "__player__" : null);
  const startGridSlot = (aiRace.playerGridSlot ?? 0) + 1;
  let orderChanged = rtListEl.children.length !== rows.length;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const key = r.isPlayer ? "__player__" : (r.id ?? `${r.code}_${r.hexCss}`);
    let entry = towerRowsByKey.get(key);
    if (!entry) {
      const li = document.createElement("li");
      li.dataset.key = key;
      const pEl = document.createElement("span"); pEl.className = "rtP";
      const barEl = document.createElement("i"); barEl.className = "rtBar";
      const codeEl = document.createElement("span"); codeEl.className = "rtCode";
      const secWrap = document.createElement("span"); secWrap.className = "rtSectors";
      const s0 = document.createElement("i");
      const s1 = document.createElement("i");
      const s2 = document.createElement("i");
      secWrap.append(s0, s1, s2);
      const tyreEl = document.createElement("span"); tyreEl.className = "rtTyre";
      const badgeEl = document.createElement("span"); badgeEl.className = "rtBadge"; badgeEl.hidden = true;
      const gapEl = document.createElement("span"); gapEl.className = "rtGap";
      const deltaSpan = document.createElement("span"); deltaSpan.className = "rtDelta";
      li.append(pEl, barEl, codeEl, secWrap, tyreEl, badgeEl, gapEl, deltaSpan);
      entry = { li, pEl, barEl, codeEl, secDots: [s0, s1, s2], tyreEl, badgeEl, gapEl, deltaSpan, prevPos: 0, flashUntil: 0 };
      towerRowsByKey.set(key, entry);
      orderChanged = true;
    }
    // A restart can draw the new grid while the previous race's rows still exist.
    if (aiRace.phase === "grid_lights") entry.flashUntil = 0;
    else if (r.pos !== entry.prevPos) entry.flashUntil = !force && r.pos < entry.prevPos ? now + 350 : 0;
    entry.prevPos = r.pos;
    entry.li.classList.toggle("you", !!r.isPlayer);
    entry.li.classList.toggle("ov-flash", now < entry.flashUntil);
    entry.li.classList.toggle("tv-focus", Boolean(activeFocusId && key === activeFocusId));
    setText(entry.pEl, String(r.pos));
    if (entry.barHex !== r.hexCss) entry.barEl.style.background = entry.barHex = r.hexCss;
    setText(entry.codeEl, sanitizeName(r.code));

    // 3x 4px micro-sector dots (3=purple, 2=green, 1=yellow, 0=idle)
    const stArr = r.sectorStates;
    for (let s = 0; s < 3; s++) {
      const sv = stArr ? stArr[s] : 0;
      const cls = sv === 3 ? "p" : sv === 2 ? "g" : sv === 1 ? "y" : "";
      if (entry.secDots[s].className !== cls) entry.secDots[s].className = cls;
    }

    // 1-letter compound ring (S/M/H/W) — unified with visual wet sidewalls
    const towerWet = !!(sim.wet ?? wet) || lighting.wetness > 0.35;
    const comp = towerWet ? "W" : (r.compound === "W" || r.compound === "H" || r.compound === "M" ? r.compound : "S");
    if (entry.tyreEl.textContent !== comp) {
      entry.tyreEl.textContent = comp;
      entry.tyreEl.className = `rtTyre ${comp}`;
    }

    const inPit = r.isPlayer ? pitMgr.onPitAsphalt : Boolean(r.inPit), isOut = r.retired || (r.isPlayer && carGivenUp);
    if (isOut) {
      entry.badgeEl.hidden = false;
      entry.badgeEl.className = "rtBadge out";
      entry.badgeEl.textContent = "OUT";
    } else if (inPit) {
      entry.badgeEl.hidden = false;
      entry.badgeEl.className = "rtBadge pit";
      entry.badgeEl.textContent = "PIT";
    } else if (flKey && key === flKey) {
      entry.badgeEl.hidden = false;
      entry.badgeEl.className = "rtBadge fl";
      entry.badgeEl.textContent = "FL";
    } else if (r.outLap) {
      entry.badgeEl.hidden = false;
      entry.badgeEl.className = "rtBadge out";
      entry.badgeEl.textContent = "OUT";
    } else if (!entry.badgeEl.hidden) {
      entry.badgeEl.hidden = true;
    }

    if (showQuali) {
      if (r.bestLapMs > 0) {
        setText(entry.gapEl, i === 0 ? fmtMs(r.bestLapMs) : `+${r.gapSec.toFixed(3)}`);
      } else {
        setText(entry.gapEl, "OUT");
      }
      setText(entry.deltaSpan, "");
      entry.deltaSpan.className = "rtDelta";
    } else {
      const prevGap = i > 0 ? rows[i - 1].gapSec : 0;
      const valSec = rtGapMode === "int" ? Math.max(0, r.gapSec - prevGap) : r.gapSec;
      setText(entry.gapEl, isOut ? "\u2014" : i === 0 ? "LEAD" : `+${valSec.toFixed(1)}s`);

      const gridPos = r.isPlayer ? startGridSlot : (r.gridSlot != null ? r.gridSlot + 1 : null);
      const gain = gridPos != null && !r.retired ? gridPos - r.pos : 0;
      if (gain > 0) {
        setText(entry.deltaSpan, `▲${gain}`);
        entry.deltaSpan.className = "rtDelta up";
      } else if (gain < 0) {
        setText(entry.deltaSpan, `▼${-gain}`);
        entry.deltaSpan.className = "rtDelta dn";
      } else {
        setText(entry.deltaSpan, "");
        entry.deltaSpan.className = "rtDelta";
      }
    }

    if (rtListEl.children[i] !== entry.li) orderChanged = true;
  }

  if (orderChanged) {
    // Swap ranks together. Sliding through another row obscures both drivers'
    // intervals and TV targets. The gain highlight fades in place.
    const frag = document.createDocumentFragment();
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const key = r.isPlayer ? "__player__" : (r.id ?? `${r.code}_${r.hexCss}`);
      frag.appendChild(towerRowsByKey.get(key).li);
    }
    rtListEl.replaceChildren(frag);
  }
}

// Click any #raceTower row to focus that car in TV Broadcast mode (clicking again returns to Auto-Director)
rtListEl?.addEventListener("click", (e) => {
  const li = e.target.closest("li[data-key]");
  if (!li || !isLiveAiRace() || !followsField(cameraMode)) return;
  const key = li.dataset.key;
  let targetIdx = -1;
  if (key !== "__player__") {
    targetIdx = aiRace.cars.findIndex((c) => c.profile?.id === key || `${c.profile?.code}_${c.hexCss}` === key);
    if (targetIdx < 0 || !tvVisible(aiRace.cars[targetIdx])) return;
  }
  dronePlayerDefault = false;
  if (tvManualFocusIdx === targetIdx) {
    tvManualFocusIdx = null;
    snapCamera = snapLens = true;
    setStatus("The TV director picks the cars");
  } else {
    tvManualFocusIdx = targetIdx;
    tvFocusIdx = targetIdx;
    tvFocusHoldSec = 0;
    snapCamera = snapLens = true;
    const code = targetIdx === -1 ? "YOU" : (aiRace.cars[targetIdx]?.profile?.code || `CAR ${targetIdx + 1}`);
    if (tvCamPillEl?.hidden) setStatus(`${cameraMode === "drone" ? "Drone" : "TV"} camera on ${code}`);
  }
  renderRaceTower(true);
});

// ---- Cockpit Halo Mode, HUD Layout, Seat Ergonomics, True-FOV, Virtual Mirror, ERS, Relative Box, Pit MFD & Radio Queries ----
function setHaloMode(mode, announce = false) {
  haloMode = (mode === "solid" || mode === "ghosted") ? mode : "hidden";
  storageSet("sttr-halo-mode", haloMode);
  car.userData.setHaloCockpitMode?.(haloMode);
  if ($("haloMode")) $("haloMode").value = haloMode;
  if (announce) {
    setStatus(`Halo ${haloMode === "solid" ? "solid" : haloMode === "ghosted" ? "see-through" : "hidden"}`);
  }
  return haloMode;
}
function cycleHaloMode() {
  const order = ["hidden", "ghosted", "solid"];
  return setHaloMode(order[(order.indexOf(haloMode) + 1) % order.length], true);
}

function setHudMode(mode, announce = false) {
  hudMode = (mode === "diegetic" || mode === "broadcast") ? mode : "full";
  storageSet("sttr-hud-mode", hudMode);
  document.body.dataset.hudMode = hudMode;
  if ($("hudMode")) $("hudMode").value = hudMode;
  syncVirtualMirrorVisibility();
  if (announce) {
    setStatus(`Display: ${hudMode === "diegetic" ? "cockpit wheel only" : hudMode === "broadcast" ? "television" : "full"}`);
  }
  return hudMode;
}
function cycleHudMode() {
  const order = ["full", "diegetic", "broadcast"];
  return setHudMode(order[(order.indexOf(hudMode) + 1) % order.length], true);
}

function wantsVirtualMirror() {
  // The TV director may be following someone else. Never show the player's
  // rear camera over a spectator, recovery, photo or replay shot.
  return virtualMirrorOn && started && !photo.active && !viewer && !raceReplayViewer &&
    !carGivenUp && !_hurtShown && !followsField(cameraMode) && hudMode !== "broadcast";
}
function syncVirtualMirrorVisibility() {
  const show = wantsVirtualMirror();
  if (virtualMirrorEl) {
    const changed = virtualMirrorEl.hidden !== !show;
    virtualMirrorEl.hidden = !show;
    if (changed || show) refreshVirtualMirrorRect();
  }
  document.body.classList.toggle("vmirror-on", show);
}
function setVirtualMirror(on, announce = false) {
  virtualMirrorOn = Boolean(on);
  storageSet("sttr-virtual-mirror", String(virtualMirrorOn));
  if ($("virtualMirrorToggle")) $("virtualMirrorToggle").checked = virtualMirrorOn;
  syncVirtualMirrorVisibility();
  if (announce) setStatus(virtualMirrorOn ? "Mirror on" : "Mirror off");
  return virtualMirrorOn;
}

function syncSeatErgoUI() {
  if ($("seatY")) $("seatY").value = String(Math.round(seatErgo.seatY * 1000));
  if ($("seatYVal")) $("seatYVal").textContent = `${seatErgo.seatY >= 0 ? "+" : ""}${Math.round(seatErgo.seatY * 1000)} mm`;
  if ($("seatZ")) $("seatZ").value = String(Math.round(seatErgo.seatZ * 1000));
  if ($("seatZVal")) $("seatZVal").textContent = `${seatErgo.seatZ >= 0 ? "+" : ""}${Math.round(seatErgo.seatZ * 1000)} mm`;
  const pitchDeg = seatErgo.seatPitch * 180 / Math.PI;
  if ($("seatPitch")) $("seatPitch").value = pitchDeg.toFixed(1);
  if ($("seatPitchVal")) $("seatPitchVal").textContent = `${pitchDeg >= 0 ? "+" : ""}${pitchDeg.toFixed(1)}°`;
}
function setSeatErgo(partial, announce = false) {
  if (partial && typeof partial === "object") {
    if (Number.isFinite(partial.seatY)) seatErgo.seatY = Math.max(-0.055, Math.min(0.065, partial.seatY));
    if (Number.isFinite(partial.seatZ)) seatErgo.seatZ = Math.max(-0.095, Math.min(0.095, partial.seatZ));
    if (Number.isFinite(partial.seatPitch)) seatErgo.seatPitch = Math.max(-0.10, Math.min(0.10, partial.seatPitch));
  }
  storageSet("sttr-seat-ergo", JSON.stringify(seatErgo));
  syncSeatErgoUI();
  if (announce) {
    const yMm = Math.round(seatErgo.seatY * 1000);
    const zMm = Math.round(seatErgo.seatZ * 1000);
    const pDeg = (seatErgo.seatPitch * 180 / Math.PI).toFixed(1);
    setStatus(`Seat: height ${yMm >= 0 ? "+" : ""}${yMm} mm, forward ${zMm >= 0 ? "+" : ""}${zMm} mm, view ${Number(pDeg) >= 0 ? "+" : ""}${pDeg}°`);
  }
  return { ...seatErgo };
}

function setErsMode(mode, announce = false) {
  const norm = String(mode || "BALANCED").toUpperCase();
  _ersUserMode = (norm === "OVERTAKE" || norm === "OTS") ? "OVERTAKE"
    : (norm === "HARVEST" || norm === "HARV") ? "HARVEST"
      : "BALANCED";
  if (announce && isLiveAiRace()) {
    const msg = _ersUserMode === "OVERTAKE"
      ? "Battery: attack. It pushes whenever you are on the throttle"
      : _ersUserMode === "HARVEST"
        ? "Battery: save. It charges and does not push"
        : "Battery: balanced";
    setStatus(msg);
  }
  return _ersUserMode;
}

function pitCommitted() {
  return pitMgr.onPitAsphalt || pitMgr.state === "servicing" || (isLiveAiRace() && aiRace.playerInPits);
}

function canPlanStop() {
  return started && !viewer && !raceReplayViewer && !drill && pitServiceAllowed() && Boolean(pitMgr.pitLane);
}

function canSelectCompound() {
  return isLiveAiRace() && aiRace.totalLaps >= 5 && !wet && lighting.wetness <= 0.35;
}

function plannedPitCompound() {
  if (pitMgr.state === "servicing" && pitMgr.serviceCompound) return pitMgr.serviceCompound;
  if (wet || lighting.wetness > 0.35) return "W";
  return canSelectCompound() ? fromShelf(aiRace, pitMgr.nextCompound) : _playerActiveCompound;
}

function syncPitRepairs() {
  const work = pitMgr.state === "servicing" ? pitMgr : pitRepairs(plannedWork, sim);
  if (pmRepairEl) {
    const seconds = work.repairSec;
    const job = work.wingSwapActive ? "Front wing" : "Bodywork";
    const label = seconds > 0 ? job + " +" + seconds + " s" : "No extra time";
    if (pmRepairEl.textContent !== label) {
      pmRepairEl.textContent = label;
      pmRepairEl.classList.toggle("required", seconds > 0);
    }
  }
  return work;
}

function syncPitMfdUI() {
  const committed = pitCommitted();
  if (pmBoxBtnEl) {
    pmBoxBtnEl.disabled = committed;
    pmBoxBtnEl.setAttribute("aria-pressed", String(Boolean(pitMgr.boxRequested)));
    pmBoxBtnEl.textContent = committed ? "In pit lane" : pitMgr.boxRequested ? "Stopping this lap. Cancel?" : "Stop this lap";
  }
  if (pmCompPillsEl) {
    const curComp = plannedPitCompound();
    pmCompPillsEl.parentElement.hidden = !canSelectCompound();
    for (const b of pmCompPillsEl.querySelectorAll("button[data-comp]")) {
      b.disabled = committed;
      showSets(b, isLiveAiRace() ? aiRace : null);
      b.setAttribute("aria-pressed", String(b.dataset.comp === curComp));
    }
  }
  syncPitRepairs();
  showDuty($("pmDuty"), isLiveAiRace() ? aiRace : null, plannedPitCompound());
  showOwed($("pmOwed"), isLiveAiRace() ? aiRace : null);
  if (pmPowerPillsEl) {
    pmPowerPillsEl.parentElement.hidden = !isLiveAiRace();
    for (const b of pmPowerPillsEl.querySelectorAll("button[data-power]")) b.setAttribute("aria-pressed", String(b.dataset.power === _ersUserMode));
  }
  if (pmLimPillsEl) {
    const lm = pitMgr.manualLimiter ? "manual" : "auto";
    for (const b of pmLimPillsEl.querySelectorAll("button[data-lim]")) {
      b.setAttribute("aria-pressed", String(b.dataset.lim === lm));
    }
  }
}

function setPitStrategy(opts = null) {
  if (opts && typeof opts === "object") {
    if (opts.compound != null && canSelectCompound() && !pitCommitted()) {
      pitMgr.setNextCompound(opts.compound);
    }
    if (typeof opts.manualLimiter === "boolean") pitMgr.setManualLimiterMode?.(opts.manualLimiter);
    if (typeof opts.boxRequested === "boolean" && canPlanStop() && !pitCommitted()) {
      pitMgr.setBoxRequested?.(opts.boxRequested);
      engineer.setBoxConfirmed?.(opts.boxRequested);
    }
  }
  syncPitMfdUI();
  return {
    nextCompound: plannedPitCompound(),
    repairWing: pitMgr.state === "servicing" ? pitMgr.wingSwapActive : plannedWork.wingSwapActive,
    manualLimiter: pitMgr.manualLimiter,
    boxRequested: pitMgr.boxRequested,
  };
}

// Keep a test on the same timed medium-tyre rules on either host.
// A stop would silently repair damage and reset tyre state mid-comparison.
function pitServiceAllowed() {
  return !balanceTest && !online?.race && (practice || isLiveAiRace());
}

function togglePitMfd(force = undefined) {
  const allowed = canPlanStop();
  pitMfdOpen = force === undefined ? (allowed ? !pitMfdOpen : false) : (allowed && Boolean(force));
  if (pitMfdEl) pitMfdEl.hidden = !pitMfdOpen;
  document.body.classList.toggle("pit-mfd-open", pitMfdOpen);
  if (pitMfdOpen) {
    syncPitMfdUI();
    updatePitRejoinEstimate(performance.now(), true);
  }
  return pitMfdOpen;
}

function setPitRejoinDisplay(lossTxt, posTxt, windowTxt = "") {
  const key = `${lossTxt}|${posTxt}|${windowTxt}`;
  if (key === _lastPitRejoinText) return;
  _lastPitRejoinText = key;
  if (pmWindowEl) {
    pmWindowEl.hidden = !windowTxt;
    pmWindowEl.textContent = windowTxt;
  }
  if (pmRejoinLossEl && pmRejoinPosEl) {
    pmRejoinLossEl.textContent = lossTxt;
    pmRejoinPosEl.textContent = posTxt;
  } else if (pmRejoinEl) {
    pmRejoinEl.textContent = `${lossTxt} · ${posTxt}`;
  }
}

function updatePitRejoinEstimate(nowMs, force = false) {
  if (!force && nowMs - _lastPitRejoinMs < 200) return; // 5 Hz while the drawer is visible
  _lastPitRejoinMs = nowMs;
  const work = syncPitRepairs();
  const committed = pitCommitted();
  if (pitMfdOpen) { showDuty($("pmDuty"), isLiveAiRace() ? aiRace : null, plannedPitCompound()); showOwed($("pmOwed"), isLiveAiRace() ? aiRace : null); }
  if (pitMfdOpen && pmBoxBtnEl && pmBoxBtnEl.disabled !== committed) syncPitMfdUI();
  if (committed) {
    _lastPitRejoinS = null;
    _lastPitLossSec = 0;
    const serving = pitMgr.state === "servicing";
    const status = pitMgr.unsafeReleaseHold ? "Hold for traffic" : serving
      ? pitMgr.serviceRemaining.toFixed(1) + " s remaining" : "Watch the pit exit";
    setPitRejoinDisplay("In pit lane", status);
    return;
  }
  if (!isLiveAiRace() || !pitMgr.pitLane) {
    _lastPitRejoinS = null;
    _lastPitLossSec = 0;
    setPitRejoinDisplay("Practice", "Your box is open");
    return;
  }
  const totalLen = aiRace.geom.totalLen || 1000;
  const refSec = (wet || lighting.wetness > 0.35) ? aiRace.geom.refWetSec : aiRace.geom.refDrySec;
  const avgSpd = Math.max(25, totalLen / Math.max(15, refSec));
  const rej = playerPitRejoin(pitMgr, aiRace, avgSpd, work.repairSec, curr.speed);
  if (!rej) { _lastPitLossSec = 0; return; }
  _lastPitLossSec = rej.pitLossSec;
  _lastRejoinBehindCode = rej.behindRival?.code || "";
  _lastRejoinBehindGapSec = rej.behindRival?.gapSec ?? Infinity;
  _lastRejoinPos = rej.rejoinPos;
  _lastRejoinAheadCode = rej.aheadRival?.code || "";
  _lastRejoinAheadGapSec = rej.aheadRival ? rej.aheadRival.gapSec : Infinity;
  _lastPitRejoinS = rej.rejoinS;
  const ahead = _lastRejoinAheadGapSec <= _lastRejoinBehindGapSec;
  const near = ahead ? rej.aheadRival : rej.behindRival;
  const side = ahead ? "behind" : "ahead of";
  const gapTxt = near ? ` · ${near.gapSec.toFixed(1)} s ${side} ${near.code}` : " · clear track";
  const pos = aiRace.getStandings().find(r => r.isPlayer)?.pos ?? rej.rejoinPos;
  const delta = pos - rej.rejoinPos;
  const change = delta ? (delta > 0 ? "+" : "−") + Math.abs(delta) : "±0";
  const wear = Math.max(sim.tireWear(0), sim.tireWear(1), sim.tireWear(2), sim.tireWear(3));
  const next = plannedPitCompound();
  const plan = playerStopWindow(aiRace, wear, next === "W" ? "W" : _playerActiveCompound, next);
  const advice = pitMgr.boxRequested ? "Stopping this lap"
    : !plan ? "" : plan.closed ? "Last stop window passed" : plan.finish ? "Tyres to finish"
    : `Pit L${plan.start}${plan.end > plan.start ? "–" + plan.end : ""}${plan.another ? " · 2+ stops likely" : " · tyre estimate"}`;
  setPitRejoinDisplay(`Stop +${rej.pitLossSec.toFixed(1)} s`, `Rejoin P${rej.rejoinPos} (${change})${gapTxt}`, advice);
}

function toggleRelativeBox(force = undefined) {
  const canShow = isLiveAiRace() && started && !viewer && !raceReplayViewer;
  relativeBoxOn = force === undefined ? !relativeBoxOn : Boolean(force);
  nameOrderView();
  const vis = relativeBoxOn && canShow;
  if (relativeBoxEl) relativeBoxEl.hidden = !vis;
  document.body.classList.toggle("rel-open", vis);
  if (vis) renderRelativeBox(performance.now(), curr, true);
  return relativeBoxOn;
}

function renderRelativeBox(nowMs, currState, force = false) {
  if (!relativeBoxEl || !_relDomRows.length) return;
  const show = relativeBoxOn && isLiveAiRace() && started && !viewer && !raceReplayViewer && !photo.active;
  if (!show) {
    if (!relativeBoxEl.hidden) {
      relativeBoxEl.hidden = true;
      document.body.classList.remove("rel-open");
    }
    return;
  }
  if (relativeBoxEl.hidden) {
    relativeBoxEl.hidden = false;
    document.body.classList.add("rel-open");
  }
  if (!force && nowMs - _lastRelUpdateMs < 100) return; // 10 Hz crisp update
  _lastRelUpdateMs = nowMs;

  const totalLen = aiRace.geom.totalLen || 1000;
  const halfLen = totalLen * 0.5;
  const refSec = (wet || lighting.wetness > 0.35) ? aiRace.geom.refWetSec : aiRace.geom.refDrySec;
  const avgSpd = Math.max(24, totalLen / Math.max(15, refSec));
  const playerTotal = aiRace.playerTotalDist || 0;
  let playerS = playerTotal % totalLen;
  if (playerS < 0) playerS += totalLen;
  const visualWet = !!(sim.wet ?? wet) || lighting.wetness > 0.35;

  const rows = aiRace.getStandings(sanitizeClientDriverName($("name").value) || "YOU");
  let playerPos = 1;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].isPlayer) { playerPos = rows[i].pos; break; }
  }

  let count = 0;
  // Slot 0: Player
  const pSlot = _relPool[count++];
  pSlot.isPlayer = true;
  pSlot.pos = playerPos;
  pSlot.code = _infoBoardCachedCode || "YOU";
  pSlot.hexCss = _infoBoardState.playerHexCss || "#e83428";
  pSlot.relS = 0;
  pSlot.relSec = 0;
  pSlot.lapDiff = 0;
  pSlot.inPit = pitMgr.onPitAsphalt;
  pSlot.compound = visualWet ? "W" : _playerActiveCompound;

  const cars = aiRace.cars;
  for (let i = 0; i < cars.length && count < _relPool.length; i++) {
    const c = cars[i];
    if (c.retired) continue;
    let dS = c.s - playerS;
    if (dS > halfLen) dS -= totalLen;
    else if (dS < -halfLen) dS += totalLen;
    const slot = _relPool[count++];
    slot.isPlayer = false;
    slot.pos = c.racePos || (i + 1);
    slot.code = c.profile?.code || `AI${i + 1}`;
    slot.hexCss = c.hexCss || "#9ab";
    slot.relS = dS;
    slot.relSec = aiRace.getRelativeTimeSec
      ? aiRace.getRelativeTimeSec(c.s, playerS)
      : (dS / avgSpd);
    const cTotal = c.totalDist || 0;
    slot.lapDiff = (cTotal - playerTotal) >= totalLen * 0.85
      ? 1
      : (playerTotal - cTotal) >= totalLen * 0.85
        ? -1
        : 0;
    slot.inPit = c.pitPhase !== "track";
    slot.compound = visualWet ? "W" : (c.compound || "S");
  }

  // Zero-alloc insertion sort descending by relS (ahead at top, behind at bottom)
  for (let i = 1; i < count; i++) {
    const cur = _relPool[i];
    let j = i - 1;
    while (j >= 0 && _relPool[j].relS < cur.relS) {
      _relPool[j + 1] = _relPool[j];
      j--;
    }
    _relPool[j + 1] = cur;
  }

  let pIdx = 0;
  for (let i = 0; i < count; i++) {
    if (_relPool[i].isPlayer) { pIdx = i; break; }
  }
  // Window of up to 7 rows centered on player (3 ahead + player + 3 behind)
  let start = Math.max(0, pIdx - 3);
  let end = Math.min(count, start + 7);
  if (end - start < 7) start = Math.max(0, end - 7);

  for (let r = 0; r < _relDomRows.length; r++) {
    const dom = _relDomRows[r];
    const idx = start + r;
    if (idx >= end) {
      dom.li.hidden = true;
      continue;
    }
    const s = _relPool[idx];
    dom.li.hidden = false;
    const cls = s.isPlayer ? "you"
      : s.inPit ? "inpit"
        : s.lapDiff > 0 ? "lapping"
          : s.lapDiff < 0 ? "lapped" : "";
    if (dom.li.className !== cls) dom.li.className = cls;
    dom.posEl.textContent = `P${s.pos}`;
    dom.barEl.style.background = s.hexCss;
    dom.codeEl.textContent = s.code;
    dom.gapEl.textContent = s.isPlayer
      ? "0.0s"
      : `${s.relSec >= 0 ? "+" : "−"}${Math.abs(s.relSec).toFixed(1)}s`;
    dom.compEl.textContent = s.compound;
    dom.compEl.className = `rlComp ${s.compound}`;
  }
}

function queryEngineer(topic = "gap", boxOverride = undefined) {
  if (!engineer.query) return null;
  const normTopic = String(topic || "gap").trim().toLowerCase();
  if (normTopic === "gap" || normTopic === "gaps") {
    // Only this standings feed supplies live race intervals. F3 also works in practice.
    if (!started || viewer || raceReplayViewer || frozen || carGivenUp || hold || photo.active || drill) return null;
    const live = !online?.race && isLiveAiRace() && aiRace.phase === "racing";
    const gaps = readRaceGaps(live ? aiRace.getStandings() : null, _radioQueryCtx);
    const green = live && !aiRace.vsc?.active && !aiRace.sc?.on && !aiRace.spotterState?.yellowAhead;
    gaps.drsEligible = Boolean(green && aiRace.playerDrsEligible);
    gaps.drsActive = Boolean(green && aiRace.playerDrsOpen);
    return engineer.query(topic, gaps, performance.now() * 0.001);
  }
  updatePitRejoinEstimate(performance.now(), true);
  const fAvg = 0.5 * (_carTireTemps[0] + _carTireTemps[1]);
  const rAvg = 0.5 * (_carTireTemps[2] + _carTireTemps[3]);
  _radioQueryCtx.playerPos = _engTel.playerPos;
  _radioQueryCtx.frontTireTemp = fAvg;
  _radioQueryCtx.rearTireTemp = rAvg;
  // Simulation order is FR, FL, RR, RL.
  _radioQueryCtx.tireTempFL = _carTireTemps[1];
  _radioQueryCtx.tireTempFR = _carTireTemps[0];
  _radioQueryCtx.tireTempRL = _carTireTemps[3];
  _radioQueryCtx.tireTempRR = _carTireTemps[2];
  // Fitted tyre wear persists when the car stops and its vibration falls silent.
  _radioQueryCtx.flatSpots = started && !viewer && !raceReplayViewer && wheelContact.tick === curr.tick
    ? wheelContact.flat : null;
  _radioQueryCtx.partFlags = _radioQueryCtx.flatSpots ? sim.partFlags?.() ?? 0 : 0;
  _radioQueryCtx.compound = (wet || lighting.wetness > 0.35) ? "W" : _playerActiveCompound;
  _radioQueryCtx.nextCompound = plannedPitCompound();
  _radioQueryCtx.canRepair = canPlanStop();
  _radioQueryCtx.inPit = pitCommitted();
  _radioQueryCtx.neutral = Boolean(isLiveAiRace() && aiRace.vsc?.active);
  _radioQueryCtx.wet = Boolean(wet || lighting.wetness > 0.35);
  const work = syncPitRepairs();
  _radioQueryCtx.repairSec = work.repairSec;
  _radioQueryCtx.wingSwapActive = work.wingSwapActive;
  _radioQueryCtx.pitLossSec = _lastPitLossSec;
  _radioQueryCtx.rejoinBehindCode = _lastRejoinBehindCode;
  _radioQueryCtx.rejoinBehindGapSec = _lastRejoinBehindGapSec;
  _radioQueryCtx.rejoinPos = _lastRejoinPos;
  _radioQueryCtx.rejoinAheadCode = _lastRejoinAheadCode;
  _radioQueryCtx.rejoinAheadGapSec = _lastRejoinAheadGapSec;
  _radioQueryCtx.totalLaps = isLiveAiRace() ? aiRace.totalLaps : 0;
  _radioQueryCtx.tireWear = isLiveAiRace() && sim.tireWear ? Math.max(sim.tireWear(0), sim.tireWear(1), sim.tireWear(2), sim.tireWear(3)) : NaN;
  // Lapped cars see the flag on the next crossing once the winner is home.
  _radioQueryCtx.lapsRemaining = isLiveAiRace() && !aiRace._leaderHome
    ? Math.max(0, aiRace.totalLaps - aiRace.playerLap + 1) : 1;
  _radioQueryCtx.box = typeof boxOverride === "boolean" ? boxOverride : undefined;
  return engineer.query(topic, _radioQueryCtx, performance.now() * 0.001);
}

// Wire Pit Strategy MFD interactive controls
$("pitMfdClose")?.addEventListener("click", () => togglePitMfd(false));
pmBoxBtnEl?.addEventListener("click", () => {
  orderStop(!pitMgr.boxRequested);
  pmBoxBtnEl.blur();
});
pmCompPillsEl?.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-comp]");
  if (!btn) return;
  if (!canSelectCompound() || pitCommitted()) return;
  setPitStrategy({ compound: btn.dataset.comp });
  if (pitMgr.boxRequested) orderStop(true);
  setStatus(`${BOX_COMP_NAMES[btn.dataset.comp] || btn.dataset.comp} at the next stop`);
  btn.blur();
});
pmPowerPillsEl?.addEventListener("click", (e) => {
  const mode = e.target.closest("button[data-power]")?.dataset.power;
  if (!mode) return;
  setErsMode(mode, true);
  syncPitMfdUI();
});
pmLimPillsEl?.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-lim]");
  if (!btn) return;
  const manual = btn.dataset.lim === "manual";
  setPitStrategy({ manualLimiter: manual });
  setStatus(manual ? `Pit limiter by hand: press ${input.bindings.label("limiter") || "its key"} at the pit entry` : "Pit limiter by itself");
  btn.blur();
});
pmRadioPillsEl?.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-topic]");
  if (!btn) return;
  queryEngineer(btn.dataset.topic);
  btn.blur();
});
syncPitMfdUI();

// Cycle Broadcast TV / Race Replay focus car (Tab / Shift+Tab): Auto -> Player (-1) -> Rival 0..N-1 -> Auto
function cycleBroadcastFocus(dir = 1) {
  const nRivals = raceReplayViewer
    ? Math.max(0, (raceReplayViewer.carCount || 1) - 1)
    : liveTvRivals()?.length ?? 0;
  if (nRivals <= 0) return null;
  // Order: [null (Auto), -1 (Player), 0, 1, ..., nRivals-1]
  const totalStates = nRivals + 2;
  const curPos = tvManualFocusIdx === null ? 0 : (tvManualFocusIdx + 2);
  let nextPos = (curPos + dir + totalStates) % totalStates;
  // A car the truck has taken away is nothing to look at
  const gone = (i) => raceReplayViewer ? ((_raceReplaySamplePool[i + 1]?.flags | 0) & 64) !== 0
    : i === -1 ? netField?.board.player.out : !tvVisible(liveTvRivals()[i]);
  for (let n = 0; n < totalStates && nextPos > 0 && gone(nextPos - 2); n++) {
    nextPos = (nextPos + dir + totalStates) % totalStates;
  }
  dronePlayerDefault = false;
  tvManualFocusIdx = nextPos === 0 ? null : (nextPos - 2);
  // Only the local player model has a full eye rig. A change to a rival or
  // the director should select and label an actual camera for that model.
  if (raceReplayViewer && !raceReplayViewer.review && tvManualFocusIdx !== -1 && isCockpitLike(cameraMode)) selectCamera("tcam");
  if (tvManualFocusIdx !== null) {
    tvFocusIdx = tvManualFocusIdx;
    tvFocusHoldSec = 0;
  }
  snapCamera = snapLens = true;
  let label = "Auto-Director";
  if (tvManualFocusIdx === -1) label = raceReplayViewer?.review ? gridLabel(raceReplayViewer.review.log.seat, raceReplayViewer.review.practice) : "YOU";
  else if (tvManualFocusIdx !== null) {
    const rMeta = raceReplayViewer?.rivalMeta?.[tvManualFocusIdx];
    const rc = liveTvRivals()?.[tvManualFocusIdx];
    label = rMeta?.code || rc?.code || rc?.profile?.code || `CAR ${tvManualFocusIdx + 1}`;
  }
  if (reviewFocusEl) reviewFocusEl.textContent = tvManualFocusIdx === null ? "Auto Cam" : `Cam: ${label}`;
  if (tvManualFocusIdx === null || tvCamPillEl?.hidden) setStatus(`Camera on ${label}`);
  if (!raceReplayViewer && isLiveAiRace()) renderRaceTower(true);
  return tvManualFocusIdx;
}
tvCamPillEl?.addEventListener("click", () => {
  cycleBroadcastFocus(1);
  tvCamPillEl.blur();
});
reviewFocusEl?.addEventListener("click", () => {
  cycleBroadcastFocus(1);
  reviewFocusEl.blur();
});

function syncFlankChevrons() {
  const show = started && !viewer && !photo.active && !frozen;
  const lvL = show ? (_warnLeft > 0.55 ? 2 : _warnLeft > 0.08 ? 1 : 0) : 0;
  const lvR = show ? (_warnRight > 0.55 ? 2 : _warnRight > 0.08 ? 1 : 0) : 0;
  const lvB = show ? (_warnRear > 0.55 ? 2 : _warnRear > 0.12 ? 1 : 0) : 0;
  if (flankLeftEl && lvL !== _lastFlankL) {
    _lastFlankL = lvL;
    flankLeftEl.classList.toggle("amber", lvL === 1);
    flankLeftEl.classList.toggle("crit", lvL === 2);
  }
  if (flankRightEl && lvR !== _lastFlankR) {
    _lastFlankR = lvR;
    flankRightEl.classList.toggle("amber", lvR === 1);
    flankRightEl.classList.toggle("crit", lvR === 2);
  }
  if (flankRearEl && lvB !== _lastFlankB) {
    _lastFlankB = lvB;
    flankRearEl.classList.toggle("amber", lvB === 1);
    flankRearEl.classList.toggle("crit", lvB === 2);
  }
  if (vmEdgeLEl) {
    vmEdgeLEl.classList.toggle("amber", lvL === 1);
    vmEdgeLEl.classList.toggle("crit", lvL === 2);
  }
  if (vmEdgeREl) {
    vmEdgeREl.classList.toggle("amber", lvR === 1);
    vmEdgeREl.classList.toggle("crit", lvR === 2);
  }
}

function applyMiniDmgCls(el, baseCls, code) {
  el.className = code === 3 ? `${baseCls} off` : code === 2 ? `${baseCls} crit` : code === 1 ? `${baseCls} warn` : baseCls;
}

function _evalProxTarget(tx, tz, cpx, cpz, ufx, ufz, urx, urz, maxR2, left, right, rear) {
  const dx = tx - cpx, dz = tz - cpz;
  const dSq = dx * dx + dz * dz;
  if (dSq > maxR2 || dSq < 0.04) return;
  const localZ = dx * ufx + dz * ufz; // + ahead, - behind
  const localX = dx * urx + dz * urz; // + right, - left
  const side = flankWarning(localX, localZ, localX < 0 ? -left : right);
  if (side < 0) _warnLeft = Math.max(_warnLeft, -side);
  else _warnRight = Math.max(_warnRight, side);
  _warnRear = Math.max(_warnRear, rearWarning(localX, localZ, rear));
}

/** Zero-GC hoisted proximity evaluator feeding cockpit mirror BSM LEDs, flank chevrons, and radar. */
function proximityCars() {
  if (netField) return online?.race?.phase === "live" ? netField.nearby : null;
  return isLiveAiRace() ? aiRace.cars : null;
}

function computeProximityState(currState) {
  const left = _warnLeft, right = _warnRight, rear = _warnRear;
  _warnLeft = 0;
  _warnRight = 0;
  _warnRear = 0;
  if (!started || viewer || photo.active || frozen || !currState?.quat || !currState?.pos) return;
  const cq = currState.quat, cp = currState.pos;
  const fx = 2 * (cq[0] * cq[2] + cq[3] * cq[1]);
  const fz = 1 - 2 * (cq[0] * cq[0] + cq[1] * cq[1]);
  const fLen = Math.hypot(fx, fz) || 1;
  const ufx = fx / fLen, ufz = fz / fLen;
  const urx = -ufz, urz = ufx; // +right, -left
  const maxR2 = 15.0 * 15.0;
  const cars = proximityCars();
  if (cars) {
    for (let i = 0; i < cars.length; i++) {
      if (cars[i].wreck === 3) continue; // taken away
      _evalProxTarget(cars[i].pos[0], cars[i].pos[2], cp[0], cp[2], ufx, ufz, urx, urz, maxR2, left, right, rear);
    }
  }
}

function _drawOpenWheelSilhouette(ctx, w, l, fill, stroke = null) {
  const hw = w * 0.5, hl = l * 0.5;
  ctx.fillStyle = fill;
  // Front wing
  ctx.fillRect(-hw * 0.96, -hl, w * 0.96, l * 0.12);
  // Rear wing
  ctx.fillRect(-hw * 0.88, hl - l * 0.13, w * 0.88, l * 0.13);
  // 4 exposed slick wheels
  const ww = w * 0.24, wl = l * 0.21;
  ctx.fillRect(-hw, -hl * 0.72, ww, wl);
  ctx.fillRect(hw - ww, -hl * 0.72, ww, wl);
  ctx.fillRect(-hw, hl * 0.34, ww, wl * 1.15);
  ctx.fillRect(hw - ww, hl * 0.34, ww, wl * 1.15);
  // Tapered nose + sidepod monocoque
  ctx.beginPath();
  ctx.moveTo(0, -hl * 0.96);
  ctx.lineTo(hw * 0.42, -hl * 0.35);
  ctx.lineTo(hw * 0.62, hl * 0.32);
  ctx.lineTo(hw * 0.30, hl * 0.86);
  ctx.lineTo(-hw * 0.30, hl * 0.86);
  ctx.lineTo(-hw * 0.62, hl * 0.32);
  ctx.lineTo(-hw * 0.42, -hl * 0.35);
  ctx.closePath();
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.0;
    ctx.stroke();
  }
}

function drawProxRadar(nowMs, currState) {
  syncFlankChevrons();
  if (!proxRadarEl || !proxRadarCtx) return;
  const cars = proximityCars();
  const hasRivals = !!cars?.length;
  const active = started && !viewer && !raceReplayViewer && !photo.active && !frozen && hasRivals && countdownMs <= 0;
  if (!active) {
    if (radarVisibleNow || !proxRadarEl.hidden) {
      radarVisibleNow = false;
      proxRadarEl.classList.remove("active");
      proxRadarEl.hidden = true;
    }
    return;
  }
  if (nowMs - radarLastDrawMs < 32) return; // 30 Hz crisp ACC-style radar updates
  radarLastDrawMs = nowMs;

  const cq = currState.quat, cp = currState.pos;
  const fx = 2 * (cq[0] * cq[2] + cq[3] * cq[1]);
  const fz = 1 - 2 * (cq[0] * cq[0] + cq[1] * cq[1]);
  const fLen = Math.hypot(fx, fz) || 1;
  const ufx = fx / fLen, ufz = fz / fLen;
  const playerYaw = Math.atan2(ufx, ufz);
  const urx = -ufz, urz = ufx; // +right, -left

  if (besideOrBehind(cp, ufx, ufz, cars)) _radarSeenMs = nowMs;
  if (nowMs - _radarSeenMs > 1000) {
    if (radarVisibleNow) {
      radarVisibleNow = false;
      proxRadarEl.classList.remove("active");
    }
    return;
  }
  if (proxRadarEl.hidden) proxRadarEl.hidden = false;
  if (!radarVisibleNow) {
    radarVisibleNow = true;
    proxRadarEl.classList.add("active");
  }

  const ctx = proxRadarCtx;
  const W = proxRadarCanvas.width, H = proxRadarCanvas.height;
  const cx = W * 0.5, cy = H * 0.50;
  const pxPerLatM = (W * 0.90) / 18; // 12 m along the road reach the rim; cars are drawn a little wide
  const pxPerLonM = (H * 0.90) / 24;
  const carW = 2.0 * pxPerLatM;
  const carL = 5.0 * pxPerLonM;
  ctx.clearRect(0, 0, W, H);

  // Clean dark ACC-style radar disc + 4 m & 8 m rings + axle reference crosshair
  ctx.fillStyle = "rgba(6, 11, 20, 0.64)";
  ctx.beginPath();
  ctx.arc(cx, cy, W * 0.47, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(cx, cy, 4.0 * pxPerLonM, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
  ctx.beginPath();
  ctx.arc(cx, cy, 7.5 * pxPerLonM, 0, Math.PI * 2);
  ctx.stroke();
  // Subtle front/rear axle guide lines spanning player car length (5.0 m)
  ctx.strokeStyle = "rgba(89, 225, 214, 0.20)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - W * 0.36, cy - carL * 0.5);
  ctx.lineTo(cx + W * 0.36, cy - carL * 0.5);
  ctx.moveTo(cx - W * 0.36, cy + carL * 0.5);
  ctx.lineTo(cx + W * 0.36, cy + carL * 0.5);
  ctx.stroke();

  let leftOverlapSev = 0;
  let rightOverlapSev = 0;
  let leftOverlapTop = cy - carL * 0.5;
  let leftOverlapBot = cy + carL * 0.5;
  let rightOverlapTop = cy - carL * 0.5;
  let rightOverlapBot = cy + carL * 0.5;

  const pvx = currState.linVel?.[0] ?? 0;
  const pvz = currState.linVel?.[2] ?? 0;

  // Clip car footprints cleanly inside circular radar frame
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, W * 0.46, 0, Math.PI * 2);
  ctx.clip();

  // Rival car silhouettes + proximity halo arcs + exact bumper axle-overlap detection
  if (hasRivals) {
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (c.wreck === 3) continue; // taken away
      const dx = c.pos[0] - cp[0], dz = c.pos[2] - cp[2];
      const dSq = dx * dx + dz * dz;
      if (dSq > 196) continue; // 14 m
      const dist = Math.sqrt(dSq);
      const lx = dx * urx + dz * urz; // Δlat (+right, -left)
      const lz = dx * ufx + dz * ufz; // Δlong (+ahead, -behind)
      const rx = cx + lx * pxPerLatM;
      const ry = cy - lz * pxPerLonM;
      const rYaw = Number.isFinite(c.yaw) ? c.yaw : playerYaw;
      const rSpd = Number.isFinite(c.v) ? c.v : 0;
      const velocity = netField && c.state.linVel;
      const rvx = velocity ? velocity[0] : rSpd * Math.sin(rYaw);
      const rvz = velocity ? velocity[2] : rSpd * Math.cos(rYaw);
      const closingSpd = dist > 0.2 ? -((dx * (rvx - pvx) + dz * (rvz - pvz)) / dist) : 0;
      const isCrit = dist < 4.4 || (Math.abs(lz) < 5.0 && Math.abs(lx) < 2.8) || (dist < 7.4 && closingSpd > 5.0);
      const isWarn = dist < 8.4 || (Math.abs(lz) < 5.2 && Math.abs(lx) < 4.4) || (dist < 12.2 && closingSpd > 5.5);

      // Green -> Amber -> Red proximity halo arc pointing toward rival
      const ang = Math.atan2(ry - cy, rx - cx);
      const haloCol = isCrit ? "rgba(255, 56, 48, 0.90)"
        : isWarn ? "rgba(255, 184, 48, 0.78)"
          : "rgba(52, 224, 130, 0.45)";
      ctx.strokeStyle = haloCol;
      ctx.lineWidth = isCrit ? 4.2 : isWarn ? 3.2 : 2.2;
      ctx.beginPath();
      ctx.arc(cx, cy, W * 0.43, ang - 0.34, ang + 0.34);
      ctx.stroke();

      // Exact axle-overlap check (rival bumper overlaps player car 5.0 m length)
      if (Math.abs(lz) < 5.0 && Math.abs(lx) < 4.8) {
        const sev = Math.abs(lx) < 2.7 ? 2 : 1;
        const ovTop = Math.max(cy - carL * 0.5, ry - carL * 0.5);
        const ovBot = Math.min(cy + carL * 0.5, ry + carL * 0.5);
        if (lx < 0) {
          if (sev > leftOverlapSev) { leftOverlapSev = sev; leftOverlapTop = ovTop; leftOverlapBot = ovBot; }
        } else {
          if (sev > rightOverlapSev) { rightOverlapSev = sev; rightOverlapTop = ovTop; rightOverlapBot = ovBot; }
        }
      }

      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(-(rYaw - playerYaw));
      const fill = isCrit ? "#ff3b30" : isWarn ? "#ffb830" : "#dbe7f7";
      _drawOpenWheelSilhouette(ctx, carW * 0.94, carL * 0.94, fill, "rgba(5,10,18,0.65)");
      ctx.restore();
    }
  }

  // Crisp left/right axle-overlap bars immediately beside player car flank
  if (leftOverlapSev > 0) {
    ctx.fillStyle = leftOverlapSev >= 2 ? "#ff3b30" : "#ffb830";
    ctx.fillRect(cx - carW * 0.5 - 6.5, leftOverlapTop, 3.5, Math.max(8, leftOverlapBot - leftOverlapTop));
  }
  if (rightOverlapSev > 0) {
    ctx.fillStyle = rightOverlapSev >= 2 ? "#ff3b30" : "#ffb830";
    ctx.fillRect(cx + carW * 0.5 + 3.0, rightOverlapTop, 3.5, Math.max(8, rightOverlapBot - rightOverlapTop));
  }

  // Centered player 2.0 m x 5.0 m open-wheel silhouette
  ctx.save();
  ctx.translate(cx, cy);
  _drawOpenWheelSilhouette(ctx, carW, carL, "#59e1d6", "rgba(5,10,18,0.75)");
  ctx.restore();
  ctx.restore();
}

// Results are already final by the time a finish film can start.
// The camera and pit actors run on a presentation clock independent of 400 Hz.
let finishFilm = null, finishFallback = null;
const finishControls = $("finishFilm"), toPits = $("toPits");
function keepPortrait(event) {
  const result = reception({ ...event, previous: storageGet(PORTRAIT_KEY) });
  storageSet(PORTRAIT_KEY, String(result.portrait));
  return result;
}
function finishCheer(cue, at, result) {
  crowdLife?.finishPass(at, result.level);
  if (cue !== "pass") audio.triggerCrowdCheer?.(result.level >= 3 ? "record" : "finish",
    result.joy * (cue === "reveal" ? 1.12 : .8), 0);
}
function closeFinishFilm() {
  const film = finishFilm;
  if (!film) return;
  finishFilm = checkeredPendingOpen = null;
  finishControls.hidden = true;
  document.body.classList.remove("finishFilm");
  ambience.userData.setCrowdCheer?.(0);
  ambience.userData.setCrowdReaction?.({ waveActive: 0 });
  try { film.close(); } catch (e) { console.warn("Closing the finish camera", e); }
  camera.up.set(0, 1, 0);
  camera.userData.tvDidCut = true;
  snapCamera = snapLens = true;
  syncSoundScene();
}
function playFinishFilm(result, label, openResults) {
  const pit = ambience.userData.pitLane;
  if (!pit || graphicsLost || carGivenUp || after.out.end || after.out.solemn || photo.active ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  try {
    const drivers = rescue?.drivers ?? (finishFallback ??= new DriverScene({ THREE, scene, ambience, track, applyWorldAtmosphere }));
    finishFilm = new FinishFilm({ track, pit, state: curr, drivers, result, cheer: finishCheer,
      stops: raceDayWorldGroup?.userData?.pitStops, stands: ambience.userData.crowdStands,
      ground: ambience.userData.sampleGroundHeight });
    checkeredPendingOpen = () => { closeFinishFilm(); openResults(); };
    clearTimeout(checkeredCooldownTimer);
    checkeredCooldownTimer = 0;
    finishControls.querySelector("bdi").textContent = label;
    toPits.hidden = finishControls.hidden = false;
    document.body.classList.add("finishFilm");
    $("countdown").style.display = "none";
    if (netField) hideFleet(netField.rows);
    for (const patch of aiContactPatches) patch.setVisible(false);
    if (referenceLine) referenceLine.visible = false;
    ghostCar.visible = false;
    car.userData.renderMirrors?.(renderer, scene, 0, false);
    syncPitBox3D(false);
    ambience.userData.setFlagMode?.(3);
    input.releaseControls();
    ffb?.stopHighRatePump?.();
    ffb?.neutral();
    haptics.stop();
    dualSense?.stop();
    engineer.setStill(true);
    audio.updateRivals?.(null, "tv");
    return true;
  } catch (e) {
    console.warn("Finish camera unavailable", e);
    closeFinishFilm();
    return false;
  }
}
toPits.onclick = () => { finishFilm?.toPits(); toPits.hidden = true; };
$("toResults").onclick = skipCheckeredBanner;

function drawFinishFilm(now, dtMs) {
  const film = finishFilm, dt = Math.min(.1, dtMs * .001), time = now * .001;
  const state = film.advance(dt), t = film.telemetry, r = film.route;
  toPits.hidden = film.inPits;
  poseGroup(car, state, state, 0);
  poseWheels(state, state, 0, null, r.latG);
  updateShadow(wheelMeshes, false, lighting.wetness);
  if (!film.driver) {
    t.timeSec = time;
    t.wetness = lighting.wetness;
    t.darkness = lighting.darkness;
    t.virtualWheel = virtualWheelEl.checked;
    t.unit = speedUnit.textContent;
    car.userData.updateTelemetry?.(t);
  }
  film.frame(dt, car, camera);
  scene.userData.apexCockpit = false;
  lighting.update(time, camera, false, false);
  trackGroup.userData.setCarWake?.(car.position, r.forward, t.speed);
  ambience.userData.updateAmbience?.(time, lighting.wetness, car.position);
  ambience.userData.focusVerge(camera);
  _camRightVec.setFromMatrixColumn(camera.matrixWorld, 0);
  _camUp.setFromMatrixColumn(camera.matrixWorld, 1);
  _camForwardVec.setFromMatrixColumn(camera.matrixWorld, 2).negate();
  audio.setListenerPose?.(camera.position.x, camera.position.y, camera.position.z,
    _camForwardVec.x, _camForwardVec.y, _camForwardVec.z, _camUp.x, _camUp.y, _camUp.z);
  if (crowdLife) {
    const c = _crowdLifeCtx;
    c.carPos.copy(car.position);
    c.camPos.copy(camera.position);
    c.camFwd.copy(_camForwardVec);
    c.timeSec = time;
    c.carSpeed = t.speed;
    c.carYaw = headingOf(car.quaternion);
    c.cheer = film.result.joy;
    c.flagMode = 3;
    c.rivals = c.loose = null;
    c.caution = c.cockpit = c.racing = c.offTrack = false;
    c.throttle = t.throttle;
    c.tick = state.tick;
    stepCrowdLife(dt, false, true);
  }
  // The seated audience is animated on the GPU separately from the
  // mobile spectators. Only the two highest results start a Mexican wave.
  const reveal = film.welcome.reveal, dtReveal = film.welcome.clock - reveal;
  const wave = reveal >= 0 && dtReveal < 4 && film.result.level >= 3;
  const pulse = reveal < 0 ? .82 : .95 + .13 * Math.sin(2.8 * dtReveal);
  ambience.userData.setCrowdCheer?.(film.result.joy * pulse);
  ambience.userData.setCrowdReaction?.({ waveActive: wave ? film.result.joy : 0,
    wavePhase: wave ? .27 + .205 * dtReveal : 0 });
  syncSoundScene("replay", true);
  audio.setStill(!t.rpm);
  if (!audio.muted && t.rpm) {
    _rrAudioRpm = t.rpm;
    _rrAudioGear = t.gear;
    _rrAudioExtras.weather = weatherSound(lighting, _camRightVec, _soundWeather);
    _rrAudioExtras.pitLimiter = t.pitLimiter ? .8 : 0;
    _rrAudioExtras.pitAsphalt = !!t.pitLimiter;
    _rrAudioExtras.drs = 0;
    _rrAudioExtras.camRight = _camRightVec;
    _rrAudioExtras.camVel = null;
    _rrAudioExtras.contactTime = undefined;
    _rrAudioExtras.contactState = null;
    audio.update(state, t.throttle, _rrAudioSim, dtMs, false, false, t.brake, "tv",
      lighting.wetness, camera.position, 1, null, 0, null, _rrAudioExtras);
  }
  audio.updateCrowd?.({ excite: film.result.joy, applause: film.driver ? film.result.joy : 0,
    proximity: film.driver ? .93 : .58, pan: 0, doppler: 1, silent: false, cockpit: 0 }, dt);
  trackGroup.userData.reflectSurface(renderer, scene, camera, r.fraction, lighting.wetness, time);
  const exposure = lighting.currentExposure ?? 1.05;
  if (postFxEnabled) {
    postFx.setVisorState?.(0, 0, 0);
    postFx.render(Object.assign(_postFxParams, {
      exposure, capture: false, focusDistance: film.focus, aperture: film.driver ? 4 : 3.5,
      telephotoChroma: 0, bloomStrength: lighting.bloomStrength ?? .4, bloomThreshold: lighting.bloomThreshold ?? 1.05,
      speedNorm: t.speed / 82, wetness: lighting.wetness, timeSec: time, cockpit: false,
      helmetCam: 0, impactChroma: 0, latG: 0, dtSec: dt, cameraCut: film.cut,
      heatPlume0: _heatPlume0.set(0, 0, 0, 0), heatPlume1: _heatPlume1.set(0, 0, 0, 0), heatPlume1Shear: -1,
    }));
  } else {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = exposure;
    renderer.render(scene, camera);
  }
  if (clip.recording) clipFrame();
  if (film.done) skipCheckeredBanner();
}

function skipCheckeredBanner() {
  if (!checkeredPendingOpen) return false;
  const openFn = checkeredPendingOpen;
  checkeredPendingOpen = null;
  clearTimeout(checkeredCooldownTimer);
  checkeredCooldownTimer = 0;
  openFn();
  return true;
}

let flagShown = false, leftAtPlayerFlag = false, _stoodTicks = 0;
/** The last sector of a race lap: his own split, and the one that is measured for everybody. */
function recordLastRaceSector(lapMs) {
  const lapTicks = Math.round(lapMs / DT_MS);
  finishRaceMinis(lapTicks);
  const i = sectorCount - 1, own = lapTicks - (sectorTicks[sectorTicks.length - 1] ?? 0);
  if (own * DT_MS <= 1000 || sectorTicks.length < i) return;
  const faster = !(raceTiming.sectors[i] > 0) || own < raceTiming.sectors[i], shared = Math.min(i, 2);
  raceTiming.split(i, own);
  aiRace.recordPlayerSector?.(shared, lapMs - Math.round((sectorTicks[shared - 1] ?? 0) * DT_MS), faster);
}
// Cheer at the flag. Classification can be minutes later and several
// kilometres away. A time penalty can also change the order in between.
function greetFinisher(place) {
  finishReaction(audio, car.position, place);
  _clCheck.win = place === 1;
  _clCheck.pos = place;
  crowdLife?.notify?.("checkered", _clCheck);
}

function onRaceFlag({ place, lapsDown, lapMs, lap, standings }) {
  void raceKeeper.drop();
  leftAtPlayerFlag = carGivenUp;
  raceReport.lap(aiRace, sim, curr, lap, lapMs, true);
  const quiet = score.observe(after, rescue?.medical) || carGivenUp;
  const row = standings.find(r => r.isPlayer);
  const pending = place === 1 && row?.penaltySec > 0;
  engineer.takeFlag(quiet || !row || row.retired || row.disqualified || row.penaltySec > 0 ? 0 : place, performance.now() * .001);
  if (!quiet) {
    if (!_crowdReact.flag) audio.trackside.event("flag", car.position);
    if (pending) audio.triggerCrowdCheer?.("finish", .72, 0, car.position);
    else greetFinisher(place);
  }
  _crowdReact.flag = true;
  _crowdReact.stands.flag(aiRace.raceElapsedMs * .001);
  const victory = !quiet && !pending && place === 1 && aiRace.startVictoryLap();
  raceTiming.lap(lapMs);
  if (lapMs > 0) recordLastRaceSector(lapMs);
  flagShown = true;
  _stoodTicks = 0;
  const banner = leftAtPlayerFlag ? "Not finished" : row?.disqualified ? "Disqualified" : pending ? "First across the line" : place === 1 && !quiet ? "You win" : `Finished P${place}`;
  showOverlay(banner, { color: victory ? "#ffd038" : "#ffffff", hideAfterMs: victory ? 5400 : 3500, inTiming: true });
  if (victory) {
    const hint = document.createElement("span");
    hint.className = "victoryHint";
    hint.textContent = matchMedia("(pointer: coarse)").matches ? "Victory lap · Tap for results" : "Victory lap · Enter for results";
    $("countdown").append(hint);
  } else if (row?.ruling) setStatus(`${row.ruling} Enter for the result`, "bad");
  else setStatus(pending ? "Time penalty pending · Enter for results" : "Race over. Press Enter for the result", "ok");
  lastFlagMode = 3;
  ambience.userData.setFlagMode?.(3);
  checkeredPendingOpen = () => aiRace.endCooldown();
}
function liveSeasonPeriod() {
  return rotation.changed ? null : periodOf({ nextRotationMs: nextRotationMs() });
}
function onAIRaceFinished(standings, red = false) {
  void raceKeeper.drop();
  frozen = true;
  hideSectorBanner();
  hideLaunchPill();
  if (proxRadarEl) { proxRadarEl.classList.remove("active"); proxRadarEl.hidden = true; radarVisibleNow = false; }
  if (vscBannerEl) vscBannerEl.hidden = true;
  document.body.classList.remove("vsc-active");
  togglePitMfd(false);
  if (relativeBoxEl) { relativeBoxEl.hidden = true; document.body.classList.remove("rel-open"); }
  lastFlagMode = 3;
  ambience.userData.setFlagMode?.(3);
  ffb?.stopHighRatePump?.();
  ffb?.neutral();
  const pName = sanitizeClientDriverName($("name").value) || "YOU";
  const rows = raceResultRows(standings ?? aiRace.getStandings(pName), carGivenUp, leftAtPlayerFlag);
  // The time penalties of the stewards and of the pit rules are in the classification already.
  const myRow = rows.find((r) => r.isPlayer);
  const penSec = myRow?.penaltySec ?? 0;
  const myPos = myRow?.pos ?? 1, out = Boolean(myRow?.retired);
  const solemn = score.observe(after, rescue?.medical) || red;
  if (myRow && !solemn) score.finish(myRow.pos === 1, out);
  if (out) setStatus("");
  if (!solemn && !out && myRow && (!flagShown || (penSec > 0 && myPos === 1))) greetFinisher(myPos);

  // The page keeps its loaded circuit even if the rotation changes during a race.
  const seasonResult = !ranked ? null
    : season.record({ playerTeamId: aiRace.playerTeam?.id, rows, contacts: aiRace.totalContacts,
      fights: aiRace.story.playerFights(), livePeriod: liveSeasonPeriod() });

  const fastest = fastestFinisher(rows);

  const thrownOut = Boolean(myRow?.disqualified);
  const ruling = (myRow?.ruling ?? "").replace(/^Disqualified: ./, (s) => s.at(-1).toUpperCase()); // the headline says it
  const headline = thrownOut ? "Disqualified" : out ? "Not finished" : myPos === 1 ? "You win" : `Finished P${myPos}`;
  const bannerText = solemn ? "Race stopped" : headline;

  const report = raceReport.finish(aiRace, rows, eventKey, red, seasonResult);
  const winningTime = longTime(report.stoppedAtMs ?? report.classification[0]?.classifiedTimeMs ?? aiRace.raceElapsedMs);
  const openClassification = () => {
    checkeredPendingOpen = null;
    clearTimeout(checkeredCooldownTimer);
    checkeredCooldownTimer = 0;
    const cdEl = $("countdown");
    if (cdEl) {
      cdEl.classList.remove("checkered", "launch", "go");
      cdEl.style.display = "none";
    }
    showMenu(solemn ? "Race stopped" : !out && myPos > 1 && myPos <= 3 ? `On the podium, P${myPos}` : headline,
      thrownOut ? ruling : out ? "Your car did not reach the flag." : red ? `The race was stopped. This is the order at that moment${ruling ? ", with the time added" : ""}. ${ruling}`.trim()
        : [ruling || (penSec && !myRow.served ? `With ${penSec} seconds of penalties.` : ""), myRow?.served].filter(Boolean).join(" "));
    if (launchRaceBtnEl) launchRaceBtnEl.hidden = true;
    if (watchRaceReplayEl) {
      watchRaceReplayEl.hidden = raceReplayRec.getFrameCount() < 10;
      watchRaceReplayEl.textContent = raceReplayRec.getStartTime() > 1
        ? "Watch last " + raceTime(Math.round(raceReplayRec.getDuration())) : "Watch the race";
    }
    $("again").textContent = "Race again";

    const startSlot = (aiRace.playerGridSlot ?? 0) + 1;
    screens.race(careerRaceResult(myRow, startSlot), { quiet: solemn });
    // Top-3 Broadcast Podium Cards (team stripe + grid delta + FL pip)
    const podiumWrap = document.createElement("div");
    podiumWrap.className = "podiumCards";
    const top3 = rows.slice(0, 3);
    for (let i = 0; i < top3.length; i++) {
      const r = top3[i];
      const card = document.createElement("div");
      card.className = `podiumCard p${i + 1}${r.isPlayer ? " you" : ""}`;
      card.style.setProperty("--team", r.hexCss || "#59e1d6");
      const gPos = r.isPlayer ? startSlot : (r.gridSlot != null ? r.gridSlot + 1 : r.pos);
      const gDelta = gPos - r.pos;
      const dCls = gDelta > 0 ? "up" : gDelta < 0 ? "dn" : "";
      const dTxt = gDelta > 0 ? `▲${gDelta}` : gDelta < 0 ? `▼${-gDelta}` : "—";
      const isFl = r === fastest;
      const gTxt = r.disqualified ? "Disqualified" : r.retired ? "Out" : i === 0 ? winningTime : r.gapLabel || `+${r.gapSec.toFixed(2)}s`;
      card.innerHTML = `<div class="pcTop"><span class="pcPos">P${r.pos}</span><span class="pcDelta ${dCls}">${dTxt}</span>${isFl ? '<span class="pcFl">Fastest lap</span>' : ""}</div><span class="pcName">${sanitizeName(r.name)}</span><span class="pcGap">${gTxt}</span>`;
      podiumWrap.appendChild(card);
    }

    // Authentic Classification Table: POS | DRIVER | GRID | BEST LAP | GAP
    const tbl = document.createElement("table");
    tbl.className = "raceResultsTable";
    let tbody = `<thead><tr><th>Place</th><th>Driver</th><th>Start</th><th>Best lap</th><th style="text-align:right">Gap</th></tr></thead><tbody>`;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const gPos = r.isPlayer ? startSlot : (r.gridSlot != null ? r.gridSlot + 1 : r.pos);
      const gDelta = gPos - r.pos;
      const dHtml = gDelta > 0
        ? `<span class="gridUp">▲${gDelta}</span>`
        : gDelta < 0
          ? `<span class="gridDn">▼${-gDelta}</span>`
          : `<span class="gridEq">—</span>`;
      const isFl = r === fastest;
      const bestTxt = r.bestLapMs ? fmtMs(r.bestLapMs) : "—";
      const penTag = r.penaltySec > 0 ? `<span class="penTag">+${r.penaltySec} s</span>` : "";
      const gapTxt = r.disqualified ? "DSQ" : r.retired ? "Out" : i === 0 ? winningTime : r.gapLabel || `+${r.gapSec.toFixed(2)}s`;
      tbody += `<tr${r.isPlayer ? ' class="you"' : ""}><td>P${r.pos}</td><td><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${r.hexCss};margin-right:6px"></span>${sanitizeName(r.name)}${isFl ? '<span class="flTag">Fastest lap</span>' : ""}${penTag}</td><td>P${gPos}${dHtml}</td><td${isFl ? ' class="flCell"' : ""}>${bestTxt}</td><td style="text-align:right">${gapTxt}</td></tr>`;
    }
    tbody += `</tbody>`;
    tbl.innerHTML = tbody;

    const playerGridDelta = startSlot - myPos;
    const gdStr = out ? "—" : playerGridDelta > 0 ? `+${playerGridDelta}` : String(playerGridDelta);
    const gdCls = out ? "" : playerGridDelta > 0 ? "up" : playerGridDelta < 0 ? "dn" : "";
    const strip = document.createElement("div");
    strip.className = "raceSummaryStrip";
    const rtVal = aiJumpStartFlagged
      ? "Too early"
      : (launchReactionMs != null && launchReactionMs > 0 ? `${(launchReactionMs / 1000).toFixed(3)} s` : "—");
    const penCell = penSec > 0
      ? `<div class="rsCell"><span class="rsLbl">Penalties</span><span class="rsVal dn">+${penSec} s</span></div>`
      : `<div class="rsCell"><span class="rsLbl">Contacts</span><span class="rsVal">${aiRace.totalContacts}</span></div>`;
    strip.innerHTML =
      `<div class="rsCell"><span class="rsLbl">Best lap</span><span class="rsVal">${aiRace.playerBestLapMs ? fmtMs(aiRace.playerBestLapMs) : "—"}</span></div>` +
      `<div class="rsCell"><span class="rsLbl">Reaction</span><span class="rsVal${aiJumpStartFlagged ? " dn" : ""}">${rtVal}</span></div>` +
      `<div class="rsCell"><span class="rsLbl">Places won</span><span class="rsVal ${gdCls}">${gdStr}</span></div>` +
      penCell;
    if (!solemn) $("result").append(podiumWrap);
    const story = document.createElement("section"), told = solemn ? [] : aiRace.story.report(rows);
    story.className = "raceStory";
    if (told.length) story.append(Object.assign(document.createElement("h3"), { textContent: "The race" }), ...told.map((s) => Object.assign(document.createElement("p"), { textContent: s })));
    if (told.length && aiRace.story.chart.length > 4) story.insertAdjacentHTML("beforeend", aiRace.story.svg(rows, (r) => r.hexCss || "#59e1d6"));
    $("result").append(tbl, strip);
    if (rows.some((r) => r.sets?.length > 1 || r.ruling || r.served)) $("result").append(tyreTable(rows));
    const start = solemn ? null : standingStartSummary(report.start);
    if (start) {
      const detail = document.createElement("details");
      detail.className = "standingStart";
      const title = document.createElement("summary"), times = document.createElement("p");
      title.textContent = start.heading;
      times.textContent = start.detail;
      const criteria = document.createElement("small");
      criteria.textContent = start.criteria;
      detail.append(title, times, criteria);
      $("result").append(detail);
    }
    const incidents = raceReplayRec.results(aiRace.stewards.list(), aiRace.cars);
    if (incidents.length) $("result").append(incidentList(incidents, (row) => openRaceReplay(null, row)));
    if (told.length) $("result").append(story);
    const advice = out || solemn ? null : aiRace.levelAdvice();
    if (advice) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "levelAdvice";
      // A step may end inside the same level: then its name says nothing
      const step = nearestLevel(advice.level).id !== raceSettings.skillMode ? "" : advice.harder ? "A little harder" : "A little easier";
      b.textContent = `${advice.harder ? "Too easy?" : "Too hard?"} ${step || `Try ${advice.name}`}`;
      b.onclick = () => {
        raceSettings.level = advice.level;
        raceSettings.skillMode = nearestLevel(advice.level).id;
        saveRaceSettings();
        syncRaceConfigUI();
        b.disabled = true;
        b.textContent = `${step || advice.name} from the next race on`;
      };
      $("result").append(b);
    }
    if (seasonResult || (ranked && season.stale())) {
      const line = document.createElement("p"), r = seasonResult;
      line.className = "seasonLine";
      line.textContent = !r ? season.view().notice
        : !r.counted ? `Season: your ${SEASON_TRIES} tries on this circuit are used up.`
        : `Season round ${r.round} of ${SEASON_ROUNDS}: ${r.points} points${r.improved ? "" : " from your best try"}, P${r.view.place} overall. ${r.triesLeft ? `${r.triesLeft} ${r.triesLeft === 1 ? "try" : "tries"} left here.` : "No tries left here."}${r.goal ? ` Goal ${r.goal.done ? "reached" : "missed"}: ${r.goal.text.toLowerCase()}.` : ""}${r.rival ? ` Your rival ${r.rival.name}: ${r.rival.ahead} to ${r.rival.behind}.` : ""}`;
      if (r?.goalNotice) line.append(" " + r.goalNotice);
      if (r?.view.notice) line.append(" " + r.view.notice);
      syncGoals();
      $("result").append(line);
    }
    const download = document.createElement("button");
    download.type = "button";
    download.className = "raceDownload";
    download.textContent = "Save race report";
    download.title = "Download laps, tyre life, pit stops and classification as JSON";
    download.onclick = async () => {
      try {
        const { save } = await import("./challenge.js");
        const blob = new Blob([JSON.stringify(report, null, 2) + "\n"], { type: "application/json" });
        save(blob, `apex-race-${trackHashHex.slice(0, 8)}-${report.wet ? "wet" : "dry"}.json`);
      } catch { download.textContent = "Download failed. Try again"; }
    };
    $("result").append(download);
  };

  clearTimeout(checkeredCooldownTimer);
  if (flagShown) { // the flag has been waved, and the others are home
    flagShown = false;
    return openClassification();
  }
  checkeredPendingOpen = openClassification;
  showOverlay(bannerText, { color: myPos === 1 && !out && !solemn ? "#ffd038" : "#ffffff", hideAfterMs: 0 });
  $("countdown")?.classList.add("checkered");
  const latest = performance.now() + 90_000, open = () => { // not in the middle of a rescue; any key opens it at once
    if (rescue?.medical?.quiet && performance.now() < latest) checkeredCooldownTimer = setTimeout(open, 400); else openClassification();
  };
  checkeredCooldownTimer = setTimeout(open, 1300);
}
const sectorBannerEl = $("sectorBanner"), sbBadgeEl = $("sbBadge"), sbStatusEl = $("sbStatus");
const sbTrapEl = $("sbTrap"), sbTimeEl = $("sbTime"), sbDeltaEl = $("sbDelta");
const flagDrsEl = $("flagDrs"), flagFineEl = $("flagFine"), flagTcEl = $("flagTc"), flagAbsEl = $("flagAbs");
const flagStabEl = $("flagStab"), flagLockEl = $("flagLock"), flagClipEl = $("flagClip"), timingEl = $("timing");
const drivingLineEl = $("drivingLine"), showGhostEl = $("showGhost"), cameraLockEl = $("cameraLock");
const cockpitFovEl = $("cockpitFov"), virtualWheelEl = $("virtualWheel"), turnCuesEl = $("turnCues");
const fixedCockpitFovEl = $("fixedCockpitFov");
const horizonLockEl = $("horizonLock"), visorEdgeEl = $("visorEdge"), headMotionEl = $("headMotion"), chaseMotionEl = $("chaseMotion");
const mFfbEl = $("mFfb"), ffbPeakEl = $("ffbPeak"), ffbClipEl = $("ffbClip"), mSteerEl = $("mSteer");
const rimAngleEl = $("rimAngle"), brakePctEl = $("brakePct"), mThrottleEl = $("mThrottle");
const mBrakeEl = $("mBrake"), mHandbrakeEl = $("mHandbrake"), gpNameEl = $("gpName");
const hidDiagEl = $("hidDiag"), bindingsEl = $("bindings");

const SHIFT_LIGHT_RPM = 7200; // cyan pulse threshold (DRIVETRAIN.md §6); redline (fuel cut) is 7500
const RPM_BAR_MIN = 1500;     // unified with steering wheel shift LED strip (0 LEDs lit at 900 RPM idle)
const RPM_BAR_MAX = 7500;     // bar full scale — shift tick sits at (7200-1500)/(7500-1500) = 95% (CSS)
let drivetrainHudOn = false;
/** AUTO/MANUAL per the shift-mode contract (DRIVETRAIN.md §6.6): prefer the
 *  input module's live `.shiftMode` ("auto"|"manual") when it exposes one,
 *  else the persisted localStorage key "sttr-shift-mode" that the input side
 *  keeps in sync. A missing key means "auto" — the spec's default-ON. */
const shiftModeLabel = () =>
  (input.shiftMode ?? storageGet("sttr-shift-mode") ?? "auto") === "manual" ? "Manual" : "Auto";

function directionHint(reverse) {
  const device = input.device, action = reverse ? "shiftUp" : "shiftDown";
  const target = reverse ? "1" : "R";
  const held = reverse ? input.blockFirst : input.blockReverse;
  if (device === "touch") return held ? "Lift finger" : "Tap " + target;
  const button = device === "wheel" && input.cal?.[action] ? (reverse ? "+" : "−")
    : input.bindings.label(action, { device }) || input.bindings.label(action);
  if (held) return button ? "Release " + button : "Release";
  return button ? button + " → " + target : reverse ? "Gear up" : "Gear down";
}

const fellOffY = Math.min(...track.center.map((c) => c[1])) - 25;
let prev = gridState(sim);
let curr = prev;
const ticks = new LapInputs(PRACTICE_TICKS);
let rackTrace = new RackTrace(PRACTICE_TICKS);
const command = {};
let lapTrace = new DistanceTrace();
let manualLap = false;
let frozen = false;
let invalid = false;
let acc = 0;
let last = performance.now();
let bestMs = pace.bestMs;
let lastMs = null;
let inputOverride = null; // test hook: (state) => RawInput
let online = null, netField = null, savedDuelVoice;
let runTainted = false;   // true if inputOverride or external debug advance touched this run
let slowLap = false; // past the three minutes of a counted lap: the drive goes on, the lap does not count
let rescueTouched = false; // the car ran into a rescue vehicle, which the referee cannot reproduce
let debugHidRegistered = false; // true if debug __sttr.registerHidDevice was called
let countdownMs = 0; // > 0 → standing start in progress
let countdownTotalMs = 0; // initial countdown duration for synchronized 5-pod lights
let referenceLine = null;
let drill = null;
let practicePoint = null, pointBlocked = false;
let started = false; // live grid until Drive / Enter / throttle
let countdownHideTimer = 0; // pending auto-hide for the #countdown overlay
let countdownLitN = 0; // last start-gantry pod count beeped (0 = none yet this run)
let gantryFadedForLap = false; // simulation-time guard so start gantry & LIGHTS OUT always fade cleanly
// Camera seats (APEX "pick your seat"): C cycles chase → cockpit → helmet → tcam → bumper → TV → rear wing.
const CAMERA_SEATS = ["chase", "cockpit", "helmet", "tcam", "bumper", "tv", "rearwing", "drone"];
const CAMERA_LABELS = { chase: "Chase", cockpit: "Cockpit", helmet: "Helmet", tcam: "T-Cam", bumper: "Bumper", tv: "Trackside", rearwing: "Rear Wing", drone: "Drone" };
let cameraMode = "chase";
document.body.dataset.cam = cameraMode;
let snapCamera = true;
// Zero-alloc damped 2nd-order chase-camera impact shake (strictly 0 when pristine/idle/reset)
let chaseShakeX = 0, chaseShakeVx = 0;
let chaseShakeY = 0, chaseShakeVy = 0;
let chaseShakeRoll = 0, chaseShakeVr = 0;
function triggerChaseShake(localX, localY, localZ, sev) {
  const s = Math.max(0, Math.min(1.5, Number(sev) || 0));
  if (s <= 0.08) return;
  const amp = Math.pow(s, 0.85);
  const dx = Number.isFinite(localX) ? localX : 0;
  const dy = Number.isFinite(localY) ? localY : 0;
  const dz = Number.isFinite(localZ) ? localZ : -1;
  chaseShakeVx = Math.max(-2.4, Math.min(2.4, chaseShakeVx + (dx * 1.45 + (dz < 0 ? 0.45 : -0.45)) * amp));
  chaseShakeVy = Math.max(-1.8, Math.min(1.8, chaseShakeVy + (0.65 - dy * 0.75 + Math.abs(dz) * 0.55) * amp));
  chaseShakeVr = Math.max(-0.55, Math.min(0.55, chaseShakeVr + (dx * 0.34 + (dz < 0 ? 0.14 : -0.14)) * amp));
}
function resetChaseShake() {
  chaseShakeX = chaseShakeVx = chaseShakeY = chaseShakeVy = chaseShakeRoll = chaseShakeVr = 0;
}
let ffb = null;
let lastThrottle = 0;
let lastBrake = 0;
const _driverFeedback = new DriverFeedback();
const audioRotors = new RotorTelemetry();
let lastSteer = 0;
let lastRackNm = 0;
let lastOffTrack = false;
let lastInputSource = "keyboard";
let goLightUntil = 0;
let lastFlagMode = -1;
let sectorTicks = []; // ticks at S1/S2/S3 boundaries this run
let prevCpMask = 0;
let rolloverTicks = 0;
let sessionGhost = null; // downloaded leaderboard lap (replay viewer)
let sessionGhostName = null;
let sessionGhostRank = null; // leaderboard rank of the downloaded lap (1 = P1)
/** Purple and "fastest of all" are true only against the leader's lap, not against a house lap or another rival. */
const againstLeader = () => ghost !== null && ghost === sessionGhost && sessionGhostRank === 1;
let sessionGhostPubkey = null; // pubkey of armed leaderboard rival ghost
let ghostSectorTicks = null; // the same for whichever ghost drives along, a house lap too: something to measure the very first lap by
let rivalSectorTicks = null; // exact per-sector tick durations of sessionGhost (for purple logic)
let prevDeltaSec = 0;
let deltaRate = 0;
let hasPrevDelta = false;
let deltaTrendState = 0; // -1 gaining, 0 neutral, +1 losing (Schmitt hysteresis)
let sectorBannerTimer = 0;
let sectorBannerHideTimer = 0;

function ghostSectorDurations(g) {
  if (!g?.progress?.length || !g.lapTicks) return null;
  const count = track.checkpoints.length + 1;
  const out = new Array(count);
  let prevTick = 0;
  for (let i = 0; i < count; i++) {
    const endTick = i < track.checkpoints.length
      ? referenceAt(g, track.checkpoints[i] / track.S).tick
      : g.lapTicks;
    out[i] = Math.max(0, endTick - prevTick);
    prevTick = endTick;
  }
  return out;
}

function syncStartGantry(litCount, isGo = false, visible = false) {
  if (!startGantryEl) return;
  if (visible && startGantryWrapEl) startGantryWrapEl.classList.remove("faded");
  startGantryEl.classList.toggle("is-hidden", !visible);
  startGantryEl.classList.toggle("go", !!isGo);
  for (let k = 0; k < gantryPods.length; k++) {
    gantryPods[k].classList.toggle("lit", visible && !isGo && k < litCount);
  }
}

function fadeStartGantryForLap() {
  if (gantryFadedForLap) return;
  gantryFadedForLap = true;
  clearTimeout(countdownHideTimer);
  countdownHideTimer = 0;
  const cdEl = $("countdown");
  // Only hide when the launch gantry / LIGHTS OUT pill is active — never clobber
  // mid-lap showOverlay() banners (final lap, lost lap, best lap, flag).
  const launchVisible = Boolean(
    cdEl?.classList.contains("launch")
    || (startGantryEl && !startGantryEl.classList.contains("is-hidden"))
  );
  if (!launchVisible) return;
  // Pure GPU-compositor transform hide ONLY — never strip .launch/.go or
  // toggle #startGantry children mid-fade (keeps zero Skia rasterization at T=700ms).
  if (startGantryWrapEl) startGantryWrapEl.classList.add("faded");
}

function hideSectorBanner() {
  clearTimeout(sectorBannerTimer);
  clearTimeout(sectorBannerHideTimer);
  if (!sectorBannerEl) return;
  sectorBannerEl.classList.remove("show");
  sectorBannerEl.hidden = true;
}

function showSectorBanner(sectorIdx, durationTicks, bestTicks, trapSpeedMps, rivalTicks = 0, forcePurple = false) {
  if (!sectorBannerEl || viewer || drill) return;
  clearTimeout(sectorBannerTimer);
  clearTimeout(sectorBannerHideTimer);
  const isSessionBest = Boolean(forcePurple || (againstLeader() && rivalTicks > 0 && durationTicks < rivalTicks));
  let cls, statusTxt, diff;
  if (isSessionBest) {
    cls = "purple";
    statusTxt = "Fastest sector";
    const refTicks = rivalTicks > 0 ? rivalTicks : (bestTicks > 0 ? bestTicks : 0);
    diff = refTicks > 0 ? (durationTicks - refTicks) / 400 : null;
  } else if (bestTicks > 0 && durationTicks < bestTicks) {
    cls = "green";
    statusTxt = "Your best sector";
    diff = (durationTicks - bestTicks) / 400;
  } else if (!(bestTicks > 0)) {
    diff = ghost && ghostSectorTicks?.[sectorIdx] > 0 ? (durationTicks - ghostSectorTicks[sectorIdx]) / 400 : null;
    cls = !diff ? "neutral" : diff < 0 ? "green" : "amber";
    statusTxt = diff === null ? "Sector time" : !diff ? "Even with ghost" : diff < 0 ? "Faster than the ghost" : "Behind the ghost";
  } else {
    cls = durationTicks === bestTicks ? "neutral" : "amber";
    statusTxt = durationTicks === bestTicks ? "Matched best" : "Slower";
    diff = (durationTicks - bestTicks) / 400;
  }
  sbBadgeEl.textContent = `S${sectorIdx + 1}`;
  sbStatusEl.textContent = statusTxt;
  // What a driver wants to know at the line: how the whole lap stands, not how fast the car was there
  const lapGap = ghost && !isLiveAiRace() ? deltaSeconds(ghost, curr.lapProgress, ticks.length) : null;
  sbTrapEl.textContent = lapGap === null ? "" : `Lap ${signed(lapGap)}`;
  sbTimeEl.textContent = fmtMs(Math.round(durationTicks * DT_MS)).replace(/^0:/, "");
  sbDeltaEl.textContent = diff !== null ? signed(diff) : "";
  const hasPit = Boolean(pitHudEl && !pitHudEl.hidden);
  const hasComp = Boolean(ghost && deltaBarEl && deltaBarEl.style.display === "block");
  sectorBannerEl.className = `hud ${cls}${hasPit ? " below-pit" : hasComp ? " below-comparison" : ""}`;
  sectorBannerEl.hidden = false;
  // Trigger clean CSS slide/fade-in on next frame
  requestAnimationFrame(() => sectorBannerEl.classList.add("show"));
  sectorBannerTimer = setTimeout(() => {
    sectorBannerEl.classList.remove("show");
    sectorBannerHideTimer = setTimeout(() => { sectorBannerEl.hidden = true; }, 240);
  }, 2200);
}

/** Text overlay in the reused #countdown element — client theater only (never
 *  touches the sim, the input quantiser, or the lap log). Big countdown type
 *  by default; inline color/fontSize override per message, cleared on the next
 *  resetRun. hideAfterMs > 0 auto-hides. Unboxed, per APEX. */
function showOverlay(text, { color = "", fontSize = "", hideAfterMs = 0, head = "", inTiming = false } = {}) {
  const el = $("countdown");
  clearTimeout(countdownHideTimer);
  gantryFadedForLap = true;
  syncStartGantry(0, false, false);
  startGantryWrapEl?.classList.remove("faded");
  el.classList.remove("launch", "go");
  el.textContent = text;
  el.dataset.head = head;
  el.style.color = color;
  el.style.fontSize = fontSize;
  // A lap change often coincides with braking for T1. Use the message
  // slot above the turn cue, and return the countdown for the next grid.
  const host = inTiming ? $("dockTC") : startGantryWrapEl;
  if (el.parentNode !== host) host.append(el);
  el.style.display = inTiming ? "flex" : "block";
  if (hideAfterMs) countdownHideTimer = setTimeout(() => {
    el.style.display = "none";
    if (inTiming) startGantryWrapEl.append(el);
  }, hideAfterMs);
}

// Own the car and its recordings together. A test has no serializable lap,
// no access to a ranked session and no influence on the driver's Auto FFB.
let balanceTest = null, balanceLoading = false, balanceEpoch = 0;
let stagingGrid = false;
const setupNote = $("testNote").textContent;
function trialFilename() {
  return balanceTest ? testSuffix(balanceTest.setup, wet) : "";
}
function leaveBalanceTest() {
  balanceEpoch++;
  if (!balanceTest) return;
  const normal = balanceTest.normal;
  balanceTest = null;
  freeRun = false;
  sim = normal.sim;
  input.attachSim(sim);
  normal.telemetry.visible = telemetry.visible;
  telemetry = normal.telemetry;
  rackTrace = normal.rackTrace;
  $("practiceTag").textContent = normal.tag;
  $("exportTest").hidden = true;
  $("ffbAutoBtn").disabled = normal.auto;
}
function canTestBalance() {
  return (!started || !!balanceTest) && raceSettings.sessionMode === "trial" && !stagingGrid
    && !viewer && !preparing && !raceReplayViewer && !online?.open && !online?.race
    && !isLiveAiRace() && !qualifyingForRace && !drill && !graphicsLost && !input.calibrating
    && !menu.open && !loadingGhost && !turnsDialog.open && $("practicePage").hidden
    && !document.body.classList.contains("loading");
}
function testDescription({ car }) {
  const wing = car.wing > 0 ? "+" + car.wing : car.wing;
  return `Wing ${wing} · ${58 + car.bias}% front · ${100 + car.gearing * 2}% gears`;
}

function showBalanceTest() {
  const allowed = canTestBalance();
  $("balanceSetup").hidden = !allowed;
  $("testBalance").disabled = !allowed || balanceLoading;
  for (const id of ["rollBars", "coastLock"]) $(id).disabled = !allowed || balanceLoading;
  $("testNote").textContent = balanceLoading ? "Preparing car…" : balanceTest
    ? testDescription(balanceTest.setup) + " · " + balanceName(balanceTest.setup) + ". Restart keeps these. Test drive starts fresh." : setupNote;
}
$("testBalance").onclick = async () => {
  if (!config.open || !canTestBalance() || balanceLoading) return;
  const ticket = ++balanceEpoch, run = runId, replay = replayId;
  const current = () => balanceEpoch === ticket && config.open && runId === run && replayId === replay
    && !document.hidden && document.hasFocus() && canTestBalance();
  let installed = false, problem = "";
  balanceLoading = true;
  showBalanceTest();
  try {
    audio.start();
    if (!await readyToStart() || !current()) return;
    const experiment = balanceTest?.sim ?? await loadTestCar(trackBuf, wet, ambience.userData.worldColliders, current);
    if (!experiment || !current()) return;
    const setup = testSetup(nextCar, Number($("rollBars").value), Number($("coastLock").value));
    const normal = balanceTest?.normal ?? {
      sim, telemetry, rackTrace, tag: $("practiceTag").textContent, auto: $("ffbAutoBtn").disabled,
    };
    const fresh = new TelemetryHUD($("telemetryCanvas")), trace = new RackTrace(PRACTICE_TICKS);
    fresh.visible = telemetry.visible;
    balanceTest = { normal, sim: experiment, setup, best: null, peak: 0, last: null, sectors: [], minis: [] };
    installed = true;
    sim = experiment;
    telemetry = fresh;
    rackTrace = trace;
    input.attachSim(sim);
    $("ffbAutoBtn").disabled = true;
    $("practiceTag").textContent = "Setup test · no scores";
    boardView(false);
    await resetRun({ countdownMs: 3000, trial: balanceTest });
    config.close("driving");
    setStatus(balanceName(setup), "ok");
  } catch (error) {
    if (installed) {
      leaveBalanceTest();
      await safeReset({ grid: true });
    }
    if (installed || ticket === balanceEpoch) {
      problem = "Test car unavailable. Try again or drive normally.";
      console.warn("Setup test", error);
    }
  } finally {
    balanceLoading = false;
    if (config.open) {
      showBalanceTest();
      if (problem) $("testNote").textContent = problem;
    }
  }
};

async function resetRun({ countdownMs: startCountdownMs = 400, grid = false, exercise = null, keepAiRace = false, trial = null } = {}) {
  closeFinishFilm();
  if (trial && trial !== balanceTest) return;
  balanceEpoch++;
  if (balanceTest) {
    if (keepTest(balanceTest, trial, { grid, race: keepAiRace, drill: exercise, online: online?.race, qualifying: qualifyingForRace })) {
      freeRun = true;
    } else leaveBalanceTest();
  }
  if (!grid) graphics?.resetDrive();
  input.dismissHelp?.();
  input.spins.reset();
  if (countInTimer) { stopCountIn(); releaseSession(); }
  clearTimeout(checkeredCooldownTimer);
  checkeredCooldownTimer = 0;
  checkeredPendingOpen = null;
  flagShown = false;
  leftAtPlayerFlag = false;
  hideLaunchPill();
  hideRaceRadio();
  if (!keepAiRace) {
    aiRace.deactivate();
    sim.setDraftFactor?.(1.0, 1.0);
    if (raceTowerEl) raceTowerEl.hidden = true;
    if (proxRadarEl) { proxRadarEl.classList.remove("active"); proxRadarEl.hidden = true; radarVisibleNow = false; }
    towerRowsByKey.clear();
    if (grid) qualifyingForRace = false;
  }
  const inAiRace = !grid && (keepAiRace || isLiveAiRace());
  raceTiming = inAiRace || (!grid && online?.race) ? new RaceTiming() : null;
  document.body.classList.toggle("ai-race-active", inAiRace);
  if (!keepAiRace) {
    track.resetTrackEvolution?.();
  }
  _impactChroma = 0;
  _prevInPitZone = false;
  wheelWork.reset();
  hostedService.reset();
  _ersUserMode = "BALANCED";
  _lastErsBadgeKey = "";
  _vscDeltaSec = 0;
  _lastVscKey = "";
  _wasVscActive = false;
  if (vscBannerEl) vscBannerEl.hidden = true;
  document.body.classList.remove("vsc-active");
  if (flagErsEl) flagErsEl.hidden = true;
  pitMfdOpen = false;
  if (pitMfdEl) pitMfdEl.hidden = true;
  document.body.classList.remove("pit-mfd-open", "pit-servicing");
  if (grid && tvCamPillEl) tvCamPillEl.hidden = true;
  _lastPitRejoinS = null;
  _lastPitRejoinText = "";
  if (relativeBoxEl) {
    const showRel = relativeBoxOn && inAiRace;
    relativeBoxEl.hidden = !showRel;
    document.body.classList.toggle("rel-open", showRel);
  }
  dronePlayerDefault = cameraMode === "drone";
  tvManualFocusIdx = dronePlayerDefault ? -1 : null;
  tvFocusIdx = -1;
  tvFocusHoldSec = 0;
  tvPrevFocusStation = -1;
  prevFlHolderKey = null;
  raceLapStartTicks = 0;
  currentCountdownLit = 0;
  lightsOutTick = 0;
  launchArmed = false;
  launchReactionMs = null;
  gridTrigger = null;
  gridHeldBrakeDuringBuild = false;
  aiJumpStartFlagged = false;
  aiPitSpeedingCount = 0;
  lapTopSpeedMps = 0;
  lastPreLimThrottle = 0;
  ffbClipHoldSec = 0;
  _ffbShiftDir = 0;
  _prevDrsActive = false;
  _ersSoc = 0.85;
  _ersMode = "BAL"; _ersRest = 0; _boostHeld = false;
  _warnLeft = _warnRight = _warnRear = 0;
  syncFlankChevrons();
  _visorSpray = 0;
  _visorGrime = 0;
  _tearOffActive = false;
  _tearOffProgress = 0;
  postFx.setVisorState?.(0, 0, 0);
  wheelContact.reset();
  _wheelSpinArr.fill(0);
  for (let i = 0; i < wheelMeshes.length; i++) wheelMeshes[i].userData.setFlatSpot?.(0, 0);
  _raceWear.fill(0);
  car.userData.setRaceWear?.(0, 0, 0, 0);
  _playerActiveCompound = keepAiRace ? "S" : "M"; // the referee repeats a timed lap on medium tyres
  const initCompName = (wet || lighting.wetness > 0.35) ? "wet" : keepAiRace ? "soft" : "medium";
  for (let i = 0; i < wheelMeshes.length; i++) wheelMeshes[i].userData.setCompound?.(initCompName);
  prevChaseSlipMag = 0;
  chaseSlipSwing = 0;
  engineer.reset();
  voiceClips.session(keepAiRace);
  audio.trackside.race = inAiRace;
  dualSense?.stop();
  gearPopUntilMs = 0;
  _lastBattleKey = "";
  _pitDropFired = false;
  _pitCamBlend = 0;
  _prevPitLimiter = false;
  comparisonEl?.classList.remove("battle-pill");
  raceEl?.classList.remove("pb-pulse", "record-pulse");
  hudEl?.classList.remove("drs-on", "shift-now", "lock-warn");
  gearEl?.classList.remove("pop");
  brakingEl?.classList.remove("lock-fill");
  flagClipEl?.classList.remove("on");
  rpmBarEl?.classList.remove("launch-zone", "in-window");
  if (towBarEl) towBarEl.hidden = true;
  _lastTowPct = -1;
  _lastArcStep = -1;
  _lastArcCls = "";
  _lastArcTow = -1;
  _lastArcDrs = -1;
  _lastTireNumTxt.fill("");
  _lastTireBrkOp.fill(-1);
  _lastTireState.fill(-1);
  _lastTireUtilDeg.fill(-1);
  _lastTireUtilCol.fill("");
  _lastTireCoreBg.fill("");
  _lastMiniDmgHash = -1;
  _lastTireComp = "";
  if (deltaPredEl) deltaPredEl.textContent = "";
  if (launchRaceBtnEl) launchRaceBtnEl.hidden = true;
  ffb?.release();
  if (!grid) {
    ffb?.resetStats();
    rackTrace.clear();
  }
  drill = exercise;
  pointBlocked = false;
  if (grid || keepAiRace || !freeRun || balanceTest || online?.race || qualifyingForRace ||
      (exercise && !exercise.mark) || practicePoint?.recording.wet !== !!sim.wet) practicePoint = null;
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
  clearTimeout(countdownHideTimer);
  if (bigTextEl.parentNode !== startGantryWrapEl) startGantryWrapEl.append(bigTextEl);
  gantryFadedForLap = false;
  startGantryWrapEl?.classList.remove("faded");
  $("countdown").classList.remove("launch", "go", "checkered", "pb-banner", "record-banner", "finish-banner");
  $("countdown").style.display = "none";
  setStatus("");
  $("lapLabel").textContent = drill ? `Turn ${drill.number}` : "Lap time";
  if (!drill?.mark) {
    sim.setCompound?.(1); // ranked laps: medium tyres that do not wear; real tyre life on a circuit that has it
    sim.setWear?.(rankedWear(sim));
  }
  if (!drill) {
    sim.reset();
    track.readRoadState?.(sim.roadState(), true);
    if (online?.race) {
      runCar = STOCK;
      input.setCarSetup(runCar);
    } else startCarSetup();
  } else {
    runCar = drill.recording.setup ?? STOCK; // continue with the car used for the recorded entry
    input.setCarSetup(runCar);
  }
  pitMgr.reset();
  _lastBoxKeyMs = -Infinity;
  pitMgr.setNextCompound("M");
  pitMgr.setServiceEnabled(pitServiceAllowed());
  syncPitMfdUI();
  if (!drill?.mark) sim.setPitSurface?.(0);
  syncPitBox3D(false, false, false, 0);
  renderPitHud(null);
  syncVirtualMirrorVisibility();
  prev = curr = drill && drill.start ? sim.state() : gridState(sim);
  audioRotors.reset();
  if (drill) drill.previous = curr.lapProgress;
  _liveBlows.length = 0;
  crumple.reset(); // restore the player car to pristine (undented)
  destruction.reset(); // reattach parts, restore barriers/boards/bollards, clear debris
  forgetMovedObjects();
  car.userData.setWindscreenCrack?.(0);
  effects.reset();
  resetAftermath(keepAiRace);
  resetCrowd();
  cockpitFeel.reset();
  haptics.stop();
  audio.resetMotion?.();
  audio.setDamageState?.(0, 0, 0, 0, 0);
  lastPartFlags = 0;
  lastCrackLevel = 0;
  _lastDmgHash = -1;
  _lastDmgPct = -1;
  _lastSteerDmgPct = -1;
  _lastLapMs = -1;
  _lastSpeedInt = -1;
  _lastRpmInt = -2;
  _lastBrakeHud = -1;
  _lastBite = -1;
  _lastThrottleHud = -1;
  _lastRpmClip = -1;
  _impactVisAfter.clear();
  _impactVisSpeed.clear();
  _lastWheelDetached.fill(false);
  _lastTireBg.fill("");
  for (let w = 0; w < 4; w++) car.userData.setWheelDetached?.(w, false);
  if (damageEl) {
    damageEl.style.display = "none";
    damageEl.textContent = "";
    damageEl.style.color = "";
  }
  if (damageDiagramEl) damageDiagramEl.hidden = true;
  if (dmgDiagramPctEl) dmgDiagramPctEl.textContent = "0%";
  if (dmgSvgList) {
    for (let i = 0; i < dmgSvgList.length; i++) setDmgSvgCls(dmgSvgList[i], 0);
  }
  for (let i = 0; i < tireEls.length; i++) {
    if (!tireEls[i]) continue;
    tireEls[i].style.background = "";
    tireEls[i].classList.remove("detached", "locked", "prelock", "grip-peak", "slip-warn");
  }
  for (let i = 0; i < 4; i++) {
    _suspDamageState.wheelDamage[i] = 0;
    _suspDamageState.wheelDetached[i] = false;
  }
  telemetry.resetLap(curr, !!balanceTest, !!raceTiming);
  lastBrake = 0;
  lastSteer = 0;
  lastRackNm = 0;
  lastOffTrack = false;
  lapWatch.reset();
  snapCamera = true;
  resetBroadcastDirector();
  chaseCanopyPull = 0;
  chaseCanopyLift = 0;
  gridLaunchRpm = 950;
  lastHandbrake = false;
  prevSubGear = 1;
  lastKerbDelta = 0;
  roadSample.reset();
  _feelShock.maxVel = _feelShock.bumpstop = _feelShock.asymVel = 0;
  _lastSubBumpstop = 0;
  glanceYawSmooth = 0;
  glanceKeys.left = glanceKeys.right = glanceKeys.back = false;
  if (!keepAiRace) {
    for (let i = 0; i < aiContactPatches.length; i++) aiContactPatches[i].setVisible(false);
  }
  goLightUntil = 0;
  lastFlagMode = -1;
  prevDeltaSec = 0;
  deltaRate = 0;
  hasPrevDelta = false;
  deltaTrendState = 0;
  syncStartGantry(0, false, false);
  hideSectorBanner();
  ambience.userData.setStartLights?.(0, false);
  ambience.userData.setFlagMode?.(wet ? 1 : 0);
  impactCooldown = 0;
  prevDamage = sim.damage(0) ?? 0;  // warm starts can include earlier impacts
  ticks.clear();
  runTainted = !!online?.race || !!inputOverride || debugHidRegistered;
  rescueTouched = lapLimits = slowLap = false;
  runChanged = rotation.changed;
  if (grid) freeRun = false;
  offTrackAt = [];
  document.body.classList.toggle("drilling", Boolean(drill));
  document.body.classList.toggle("practising", !grid && !drill && (freeRun || (practice && !localServer)));
  sessionMgr.clearLap();
  rankThisRun = !balanceTest && rankSelected && ranked && !runChanged && !grid && !exercise && !freeRun
    && !online?.race && !keepAiRace && !qualifyingForRace && !isLiveAiRace() && !runTainted;
  behavior.reset();
  lapTrace = new DistanceTrace();
  manualLap = !input.gearAuto;
  frozen = false;
  invalid = false;
  // Re-arm after an automatic lap restart, once the old freeze has cleared.
  syncFfbHighRatePump();
  acc = 0;
  sectorTicks = [];
  prevCpMask = 0;
  deltaEl.textContent = "";
  deltaEl.className = "";
  if (deltaTrendEl) deltaTrendEl.textContent = "";
  deltaRowEl?.classList.remove("gaining", "losing");
  deltaBarFillEl.classList.remove("gaining", "losing");
  deltaBarEl.style.display = "none";
  renderSectors([]);
  // Countdown length is client theater: the lap starts at tick 0 from rest
  // either way (no ticks are stepped or logged until it hits zero). Restarts
  // get one quick 5-pod red beat (400 ms); standing starts illuminate pods 1->5.
  countdownMs = grid ? 0 : startCountdownMs;
  if (countdownMs > 0) syncSoundScene();
  countdownTotalMs = countdownMs;
  countdownLitN = 0; // re-arm the per-pod start tones
  clearTimeout(countdownHideTimer);
  $("countdown").classList.remove("launch", "go", "checkered", "pb-banner", "record-banner", "finish-banner");
  $("countdown").style.color = "";
  $("countdown").style.fontSize = "";

  rolloverTicks = 0;
  audio.stopCrowdCheer?.();
  ambience.userData.setCrowdCheer?.(0);
  // Live Bug #1 fix: NEVER spawn a translucent Time Trial ghost car during AI Races!
  ghost = (drill?.mark || balanceTest || online?.race || grid || keepAiRace || isLiveAiRace()) ? null : drill?.recording ?? sessionGhost ?? pace.best ?? houseGhost;
  rivalSectorTicks = ghost && ghost === sessionGhost ? ghostSectorDurations(ghost) : null;
  rivalMiniSectorTicks = ghost && ghost === sessionGhost ? ghostMiniSectorDurations(ghost) : null;
  ghostSectorTicks = ghost ? ghostSectorDurations(ghost) : null;
  pbMiniSectorTicks = !balanceTest && (pace.best || ghost) ? ghostMiniSectorDurations(pace.best ?? ghost) : null;
  resetLiveMiniSectors();
  drawLine();
  ghostCar.visible = false;
  ghostIdx = 0;
  if (drill) {
    ghostIdx = drill.start;
    $("deltaLabel").textContent = drill.mark ? "Practice" : "vs reference";
    syncTimingBottom?.();
    return;
  }
  if (rankThisRun) {
    rotation.look();
    loadingGhost = true;
    const challenge = await sessionMgr.forStart({ force: rotation.due });
    if (currentRun !== runId) return;
    loadingGhost = false;
    runChanged ||= rotation.changed;
    rankThisRun = !!challenge && !runChanged;
    if (rankThisRun) {
      behavior.reset(challenge.sid);
      if (!resumedOutbox) {
        resumedOutbox = true;
        void outbox.resume(trackHashHex, eventKey);
      }
    } else {
      selectRanked(false);
      syncOptions();
      setStatus("Ranked unavailable. Driving locally.", "warn");
    }
  }
  if (ghost) {
    ghostPath = new GhostPath(ghost.path, ghost.lapTicks);
    ghostPrev = ghostPath.at(0, _ghostA);
    ghostCurr = ghostPath.at(0, _ghostB);
    ghostCar.visible = showGhostEl.checked;
  } else {
    ghostCurr = null;
    ghostPrev = null;
    ghostCar.visible = false;
  }
  // Annotate what the hero delta compares against (ghost identity):
  // leaderboard ghost → "vs P1 name" (session-best reference, purple when
  // ahead); own PB ghost → "vs best lap" (green when ahead).
  $("deltaLabel").textContent = ghost
    ? (sessionGhostName ? (sessionGhostRank ? `vs P${sessionGhostRank} ${sessionGhostName}` : `vs ${sessionGhostName}`)
      : ghost === houseGhost ? `vs ${houseGhost.driver}, ${houseGhost.medal}` : "vs best lap")
    : "";
  syncTimingBottom?.();
}
/** Braking zones or the whole line, from the armed ghost, else from the guide lap. */
function drawLine() {
  if (referenceLine) {
    scene.remove(referenceLine);
    referenceLine.geometry.dispose();
    referenceLine.material.dispose();
    referenceLine = null;
  }
  // Leave a requested guide visible. Test laps use only a stock reference line.
  const from = balanceTest ? houseGhost ?? guideRecording :
    (drill?.mark ? null : drill?.recording) ?? (isLiveAiRace() ? null : ghost) ?? houseGhost ?? pace.best ?? guideRecording;
  if (!from) {
    if (balanceTest && drivingLineEl.checked) ensureGuide();
    return;
  }
  referenceLine = buildReferenceLine(track, from.graph, drill?.target ?? 1, $("lineShapes").checked);
  referenceLine.material.opacity = $("lineOpacity").valueAsNumber / 100;
  if ($("lineMode").value === "zones") brakingZones(referenceLine);
  scene.add(referenceLine);
}
$("lineMode").addEventListener("input", e => {
  const mode = e.target.value;
  if (started && mode !== "off" && (!referenceLine || Boolean(referenceLine.userData.zonesOnly) !== (mode === "zones"))) drawLine();
});
$("lineShapes").addEventListener("input", () => { if (started) drawLine(); });
$("lineOpacity").addEventListener("input", e => {
  if (referenceLine) referenceLine.material.opacity = e.target.valueAsNumber / 100;
});
function safeReset(opts) {
  return resetRun(opts).catch((err) => setStatus(`The car could not be put back. ${err?.message ?? err}`, "bad"));
}

// Session controls. Only deliberate driving input launches a lap. Opening a
// dialog freezes the accumulator without adding blank ticks to a recording.
const menu = $("menu"), config = $("config"), gridPause = $("gridPause");
const lightNames = { today: "Today's light", golden: "Golden hour", midday: "Midday", hazy: "Hazy", overcast: "Overcast", wet: "Rain", night: "Night", auto: "Local time" };
const turnsDialog = $("turnsDialog");
const gridBlocked = () => online?.open || turnsDialog.open || $("circuits").open || config.open || menu.open || $("keysDialog").open || $("driverDialog").open || !$("practicePage").hidden || !$("board").hidden || document.activeElement === $("name");
let padReady = false;
let runId = 0;
let replayId = 0;
let loadingGhost = false;
let hold = false;
let graphicsLost = false;
const running = () => !hold && !loadingGhost;
const speedUnit = document.querySelector(".unit"), myDashEl = $("myDash");
let syncArmedBoardRow = null;
function syncOptions() {
  $("envTag").textContent = lightLabel();
  if ($("lightPick").value !== lightChoice) $("lightPick").value = lightChoices().includes(lightChoice) ? lightChoice : "";
  $("lightPick").disabled = rankSelected;
  $("camTag").textContent = CAMERA_LABELS[cameraMode] ?? (cameraMode[0].toUpperCase() + cameraMode.slice(1));
  document.body.dataset.cam = cameraMode;
  $("gearTag").textContent = input.gearAuto ? "Auto" : "Manual";
  document.body.classList.toggle("gear-auto", input.gearAuto);
  const rcGear = $("rcGearQuick");
  if (rcGear) {
    for (const b of rcGear.querySelectorAll("button")) {
      b.setAttribute("aria-pressed", String(b.dataset.val === (input.gearAuto ? "auto" : "manual")));
    }
  }
  const rcShiftHint = $("rcShiftHint");
  if (rcShiftHint) rcShiftHint.textContent = "";
  const isAiTab = raceSettings.sessionMode === "ai_race" && $("board").hidden;
  document.body.classList.toggle("ai-race-mode", isAiTab && $("board").hidden);
  if ($("raceConfig")) $("raceConfig").hidden = !isAiTab;
  const choice = weatherChoice({ wet, race: isAiTab, rankSelected, board: !$("board").hidden });
  $("surfaceTag").textContent = choice.label;
  $("btnSurface").title = choice.title;
  $("btnSurface").setAttribute("aria-description", choice.title);
  $("btnSurface").setAttribute("aria-disabled", String(!!choice.reason));
  if ($("drive")) {
    $("btnRanked").hidden = !ranked || rotation.changed || isAiTab;
    $("drive").childNodes[0].nodeValue = !isAiTab
      ? rankSelected ? "Drive ranked" : $("board").hidden ? "Drive" : "Drive this circuit"
      : (raceSettings.raceFormat === "qualify_race" ? "Start qualifying" : "Start race");
  }
  $("gridBest").textContent = bestMs == null ? "—" : fmtMs(bestMs);
  $("pbLine").classList.toggle("none", bestMs == null);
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
  const isAi = !visible && raceSettings.sessionMode === "ai_race";
  $("trialTab").setAttribute("aria-pressed", String(!visible && !isAi));
  $("raceTab")?.setAttribute("aria-pressed", String(isAi));
  document.body.classList.toggle("ai-race-mode", isAi);
  syncOptions();
}
function selectSessionMode(mode) {
  raceSettings.sessionMode = mode === "ai_race" ? "ai_race" : "trial";
  saveRaceSettings();
  boardView(false);
  syncOptions();
}
let goalsReady = false; // the season is made further down
function syncRaceConfigUI() {
  const setPills = (id, val) => {
    const el = $(id);
    if (!el) return;
    for (const b of el.querySelectorAll("button")) {
      b.setAttribute("aria-pressed", String(b.dataset.val === String(val)));
    }
  };
  setPills("rcFormat", raceSettings.raceFormat);
  setPills("rcPlacement", raceSettings.placementMode);
  setPills("rcSkill", raceSettings.skillMode);
  setPills("rcAggression", raceSettings.aggressionPreset);
  setPills("rcGridSize", raceSettings.gridSize);
  syncRaceSetup(raceSettings, { lapM: aiRace.geom.totalLen, lapMs: aiRace.fieldLapMs(raceSettings, wet ? null : bestMs, house?.author ?? null, wet), wet });
  setPills("rcOrder", raceSettings.gridOrder);
  setPills("rcStewards", raceSettings.stewards ?? "auto");
  const slotRow = $("rcPlacementRow");
  const isStraight = raceSettings.raceFormat !== "qualify_race";
  if (slotRow) slotRow.hidden = !isStraight;
  const slotPickRow = $("rcSlotRow");
  const slotPills = $("rcSlotPills");
  const maxS = Number(raceSettings.gridSize) || 6;
  if (raceSettings.chosenSlot > maxS) raceSettings.chosenSlot = maxS;
  if (goalsReady) syncGoals();
  if (slotPickRow) slotPickRow.hidden = !isStraight || raceSettings.placementMode !== "choose";
  if (slotPills) {
    for (const btn of slotPills.querySelectorAll("button[data-val]")) {
      const n = Number(btn.dataset.val);
      btn.hidden = n > maxS;
      btn.setAttribute("aria-pressed", String(n === Number(raceSettings.chosenSlot)));
    }
  }
  const moreSummaryEl = $("rcMoreSummary");
  if (moreSummaryEl) {
    const startLbl = !isStraight
      ? "Qualify"
      : raceSettings.placementMode === "choose"
        ? `P${raceSettings.chosenSlot}`
        : "Random";
    const styleLbl = { realistic: "Mixed", clean: "Clean", balanced: "Balanced", aggressive: "Hard" }[raceSettings.aggressionPreset] || "Mixed";
    moreSummaryEl.textContent = `${startLbl} · ${styleLbl}`;
  }
  syncOptions();
}
/** The settings of the next race, without the rivals who are still hurt. Qualifying and race need the same field. */
const raceSetup = () => ({ ...raceSettings, out: season.absent() });
function startAIQualifying() {
  if (!qualifyingForRace) return;
  aiRace.startQualifying?.(null, raceSetup(), { wet, playerTeamId: activeTeamLivery.id });
  const notice = syncGoals(aiRace.cars);
  if (notice) setStatus(notice, "bad");
  towerRowsByKey.clear();
  renderRaceTower(true);
}
function gridRadioMs() {
  return countdownMs > 0 && started && isLiveAiRace() && running() && !document.hidden &&
    !viewer && !raceReplayViewer && !frozen && !photo.active && !drill && !carGivenUp
    ? countdownMs : 0;
}

// A long race is kept on this device after every lap and on a pause (race-save.js), and can be driven on after a reload.
const raceKeeper = new RaceKeeper();
function keepLongRace() {
  if (!isLiveAiRace() || !isLong(aiRace.settings.laps) || carGivenUp || pitMgr.state !== "track" || !canKeep(aiRace)) return null;
  return raceKeeper.save(() => keepRace(aiRace, sim, raceReport, {
    key: eventKey, circuit: track.ext?.name ?? "", road: track.trackEvoTex?.image.data, place: aiRace.getStandings().find((r) => r.isPlayer)?.pos, ticks: ticks.length, lapStart: raceLapStartTicks, sectorTicks, mask: prevCpMask,
    compound: _playerActiveCompound, next: pitMgr.nextCompound, duty: { ...dutyRadio.duty }, penalty: { ...dutyRadio.penalty }, timing: { ...raceTiming }, reaction: launchReactionMs, early: aiJumpStartFlagged,
  }));
}
async function keepPausedRace() {
  await raceKeeper.busy; // the copy of the last lap is still being written
  if (!menu.open || frozen || !await keepLongRace()) return;
  if (menu.open && !frozen && !$("response").textContent) $("response").textContent = "Your race is saved. You can close this page and go on later.";
}
const keptWay = async (kept) => wayOn(kept, { key: eventKey, today: globalThis.apexCircuit?.trackHash ?? (pastCircuit ? "" : trackHashHex), past: await archive.index(), own: await ownCircuits.list() });
async function showKeptRace() {
  const kept = await raceKeeper.look(), way = kept && await keptWay(kept);
  $("rcKept").hidden = !kept;
  if (!kept) return;
  const circuit = way.here ? "" : way.circuit || kept.page.circuit;
  $("rcKeptText").textContent = `Unfinished race${circuit ? ` on ${circuit}` : ""}: lap ${kept.race.playerLap} of ${kept.race.totalLaps}${kept.page.place ? `, P${kept.page.place}` : ""}` +
    (way.why ? `. It cannot go on. ${way.why}` : (way.here ? pastCircuit : /(archive|own)=/.test(way.go)) ? ". It no longer counts for the season." : "");
  $("rcKeptGo").hidden = Boolean(way.why);
}
$("rcKeptGo").onclick = async () => {
  const kept = await raceKeeper.look(), way = kept && await keptWay(kept);
  if (!kept || way.why) return showKeptRace();
  if (!way.here) return location.assign(location.pathname + way.go);
  if (!await readyToStart()) return;
  qualifyingForRace = false;
  try { await startAIRace({ kept: await raceKeeper.open(kept) }); } catch (e) { setStatus(`The race could not go on. ${e.message}`, "bad"); }
};
$("rcKeptDrop").onclick = async () => { await raceKeeper.drop(); await showKeptRace(); };
void showKeptRace();
/** Back to the saved moment, with the pause menu open: the player says when. */
function putRaceBack(kept) {
  const { page } = kept;
  track.readRoadState?.(sim.roadState(), true); // the road before the race: rubber shows from there on
  resumeRace(kept, aiRace, sim, raceReport);
  track.restoreTrackEvolution?.(page.road);
  prev = sim.state(); curr = sim.state();
  ticks.length = page.ticks;
  raceLapStartTicks = page.lapStart;
  sectorTicks = page.sectorTicks;
  prevCpMask = page.mask;
  Object.assign(raceTiming, page.timing);
  Object.assign(dutyRadio.duty, page.duty);
  Object.assign(dutyRadio.penalty, page.penalty);
  launchReactionMs = page.reaction;
  aiJumpStartFlagged = page.early;
  launchArmed = false;
  _playerActiveCompound = page.compound;
  if (!wet) for (const wheel of wheelMeshes) wheel.userData.setCompound?.(page.compound === "H" ? "hard" : page.compound === "M" ? "medium" : "soft");
  pitMgr.setNextCompound(page.next);
  countdownMs = 0;
  ambience.userData.setStartLights?.(0, false);
  syncStartGantry(0, true, true);
  fadeStartGantryForLap();
  $("countdown").style.display = "none";
  renderRaceTower(true);
  showMenu("Race restored", `Lap ${aiRace.playerLap} of ${aiRace.totalLaps}. Choose Resume to drive on.`);
}

async function startAIRace({ qualifyingLapMs = null, kept = null } = {}) {
  if (graphicsLost || config.open || stagingGrid || balanceTest) return;
  if (menu.open) menu.close();
  audio.start();
  setStatus("The cars are lining up…");
  const aiGridReq = {
    trackHash: trackHashHex,
    trackName: $("trackName")?.textContent || "Apex Circuit",
    circuitTurns: guide.turns.length,
    circuitLengthM: Math.round(aiRace.geom.totalLen),
    wet,
    gridSize: raceSettings.gridSize,
    skillMode: raceSettings.skillMode,
    aggressionPreset: raceSettings.aggressionPreset,
    playerTeamId: activeTeamLivery.id,
    out: season.absent(),
    playerProfile: {
      bestLapMs: qualifyingLapMs ?? bestMs,
      referenceLapMs: wet ? aiRace.geom.refWetMs : aiRace.geom.refDryMs,
      preferredTransmission: input.gearAuto ? "auto" : "manual",
    },
  };
  // Opponents are always available, even if the referee is at its daily limit.
  const gridResp = kept ? { rivals: kept.grid.rivals } : buildLocalFallbackGrid(aiGridReq);
  // Whoever is faster than the start screen waits for the cars that are still missing
  stagingGrid = true;
  try {
    for (let have = 0, all = gridResp?.rivals?.length ?? 0; have < all;) {
      aiRace.ensureFleetPool(gridResp.rivals, ++have);
      // The shader can compile without uploading its four paint maps. Send
      // the cached sheets one car per turn, before it first comes into view.
      if (!graphicsLost) {
        const paint = getTeamLiveryTextures(gridResp.rivals[have - 1].teamId);
        for (const t of [paint.topMap, paint.sideMap, paint.topSpecMap, paint.sideSpecMap]) {
          if (t && renderer.properties.get(t).__version !== t.version) renderer.initTexture(t);
        }
      }
      setStatus(`Preparing the other cars, ${have} of ${all}`);
      await new Promise((r) => setTimeout(r, 0));
    }
  } finally { stagingGrid = false; }
  // Authentic 5-pod sequence (700 ms/pod = 3500 ms) + unpredictable 450–1900 ms lights-out hold!
  const raceStartMs = kept ? 600_000 : 3500 + 450 + Math.round(Math.random() * 1450);
  await resetRun({ countdownMs: raceStartMs, grid: false, keepAiRace: true });
  ghost = null;
  ghostCurr = null;
  ghostPrev = null;
  ghostCar.visible = false;
  raceReplayRec.reset();
  raceReport.reset();
  dutyRadio.reset();
  resetRaceWorld();
  track.resetTrackEvolution?.();
  dronePlayerDefault = cameraMode === "drone";
  tvManualFocusIdx = dronePlayerDefault ? -1 : null;
  tvFocusIdx = -1;
  tvFocusHoldSec = 0;
  tvPrevFocusStation = -1;
  aiRace.setWet?.(wet);
  _touchedAt.fill(-1e9);
  _touchedBy = -1;
  const setup = aiRace.setupRace(gridResp, kept?.settings ?? raceSetup(), { wet, grid: kept && gridOf(kept), qualifyingLapMs, playerTeamId: activeTeamLivery.id, playerBestMs: wet ? null : bestMs, referenceMs: kept ? kept.referenceMs ?? null : house?.author ?? null, tyreLife: hasTyreLife(sim) });
  if (ranked) season.checkRotation(liveSeasonPeriod());
  const goalNotice = syncGoals(aiRace.cars, setup.playerGridPos);
  const firstSet = aiRace.playerCompound;
  sim.setCompound?.(wet || firstSet === "M" ? 1 : firstSet === "H" ? 2 : 0);
  if (!wet) {
    _playerActiveCompound = firstSet;
    for (const wheel of wheelMeshes) wheel.userData.setCompound?.(firstSet === "H" ? "hard" : firstSet === "M" ? "medium" : "soft");
    pitMgr.setNextCompound(firstChoice(aiRace));
  }
  sim.setWear?.(aiRace.tyreWearRate);
  // Place player cleanly in their staggered starting grid slot (ABI 1.7!)
  sim.setGridPose?.(setup.playerPose.pos[0], setup.playerPose.pos[1], setup.playerPose.pos[2], setup.playerPose.yaw);
  startCarSetup();
  prev = curr = gridState(sim);
  // Register AI car meshes into live PaintProbe before compile -> rich reflections & zero mid-drive WebGL hitches!
  // Compile with postFx._sceneRT + NoToneMapping (never bare ACESFilmic srgb compile which doubles shader count!)
  for (const m of aiRace._meshPool.values()) lighting.registerProbeReceivers?.(m);
  if (aiRace.totalLaps >= SAFETY_CAR_LAPS) safetyCarView ??= new SafetyCarView(scene, { applyWorldAtmosphere });
  await buildShaders([...aiRace._meshPool.values(), ...(safetyCarView ? [safetyCarView.mesh] : [])], undefined, "rest"); // what only a parked car shows is for photo mode
  $("lapLabel").textContent = "Race";
  $("again").textContent = "Restart race";
  towerRowsByKey.clear();
  document.body.classList.add("ai-race-active");
  if (relativeBoxEl) {
    relativeBoxEl.hidden = !relativeBoxOn;
    document.body.classList.toggle("rel-open", relativeBoxOn);
  }
  syncPitMfdUI();
  syncFfbHighRatePump();
  syncTimingBottom?.();
  renderRaceTower(true);
  if (kept) return putRaceBack(kept);
  const briefing = gridBriefing(setup.playerGridPos);
  const gridCallout = briefing?.text || aiRace.getGridRadioCallout?.(setup.playerGridPos)
    || `Alright, starting P${setup.playerGridPos} on the grid — keep your eye on the lights and get a clean launch.`;
  engineer.briefGrid(`${gridCallout} ${season.rivalLine(aiRace.cars.map((c) => c.profile))}`.trim(),
    briefing?.code, gridRadioMs(), performance.now() * 0.001);
  if (goalNotice) setStatus(goalNotice, "bad");
  else setStatus(`You start in place ${setup.playerGridPos}. ${aiRace.totalLaps} laps`, "ok");
}
function selectCamera(seat) {
  if (!CAMERA_SEATS.includes(seat)) return;
  if (raceReplayViewer && !raceReplayViewer.review && isCockpitLike(seat)) {
    tvManualFocusIdx = tvFocusIdx = -1;
    tvFocusHoldSec = 0;
    if (reviewFocusEl) reviewFocusEl.textContent = "Cam: YOU";
  }
  if (carGivenUp && !viewer && !raceReplayViewer && isLiveAiRace() && (seat === "tv" || seat === "chase")) {
    _seatBeforeWreck = seat;
  } else if (carGivenUp && !viewer && !raceReplayViewer) {
    // The crew has the car: only a view from outside shows what is really there. The choice counts from the restart.
    _seatBeforeWreck = seat;
    storageSet("sttr-seat", seat);
    setStatus(`${CAMERA_LABELS[seat]} camera after the restart. ${pressReset()} to start again`);
    return;
  }
  if (!viewer && !raceReplayViewer) {
    if (dronePlayerDefault && seat !== "drone") {
      tvManualFocusIdx = null;
      dronePlayerDefault = false;
    }
    if (seat === "drone" && !followsField(cameraMode) && tvManualFocusIdx === null) {
      dronePlayerDefault = true;
      tvManualFocusIdx = tvFocusIdx = -1;
    }
  }
  cameraMode = seat;
  document.body.dataset.cam = cameraMode;
  if (!viewer && !raceReplayViewer) storageSet("sttr-seat", cameraMode);
  snapCamera = true;
  resetBroadcastDirector();
  cockpitFeel.reset();
  syncVirtualMirrorVisibility();
  syncOptions();
  snapLens = true;
  if (started && !viewer && !raceReplayViewer) setStatus("Camera · " + $("camTag").textContent);
}
function cycleCamera() {
  const seat = carGivenUp && !viewer && !raceReplayViewer ? _seatBeforeWreck ?? cameraMode : cameraMode;
  selectCamera(CAMERA_SEATS[(CAMERA_SEATS.indexOf(seat) + 1) % CAMERA_SEATS.length]);
}
function chooseLight(choice) {
  if ((rankSelected || rankThisRun) && !viewer && !raceReplayViewer) return setStatus("A ranked lap is driven in the light of the day");
  setLight(choice);
  storageSet(LIGHT_KEPT(), lightChoice);
  lighting.update(performance.now() * 0.001, camera);
  syncOptions();
  if (started) setStatus("Light · " + $("envTag").textContent);
}
function cycleLight() {
  const list = lightChoices();
  chooseLight(list[(list.indexOf(lightChoice) + 1) % list.length]);
}
for (const key of lightChoices()) {
  $("lightPick").append(new Option(key === "day" ? "As the day brings it" : key === "auto" ? lightNames.auto : situation(key).name, key));
}
$("lightPick").onchange = () => chooseLight($("lightPick").value);
const toggleSound = setupSound(audio, () => cameraMode, syncOptions, {
  score, wet,
  radioMode: { true: "full", false: "off" }[storageGet("sttr-engineer-enabled")] ?? "full",
  silence: (silent) => engineer.setMuted(silent),
  radio(mode, speaks, writes) {
    const spoke = engineer.voiceEnabled;
    if (spoke) engineer.cancelSpeech();
    engineerOn = writes;
    engineer.setEnabled(writes);
    engineer.setVoiceEnabled(speaks);
    if (!writes) hideRaceRadio();
    else if (mode === "full" && !spoke && started && !viewer && !raceReplayViewer) engineer.notifyEnabled?.(performance.now() * 0.001);
  },
});
function mute() {
  audio.start();
  toggleSound();
  setStatus(audio.muted ? "Sound off" : "Sound on");
}
function toggleTelemetry() {
  const vis = telemetry.toggle();
  $("showTelemetry").checked = vis;
  document.body.classList.toggle("show-telem", vis);
  document.body.classList.toggle("tel-open", vis);
  $("reviewTelemetry")?.setAttribute("aria-pressed", String(vis));
  storageSet("sttr-telemetry", String(vis));
  setStatus(vis ? "Traces on" : "Traces off");
}
// Keep instruments compact on a first run. Recording continues even when
// the detailed tire and control plots are hidden.
if (storageGet("sttr-telemetry") !== "true") telemetry.toggle();
$("showTelemetry").checked = telemetry.visible;
document.body.classList.toggle("show-telem", telemetry.visible);
document.body.classList.toggle("tel-open", telemetry.visible);
$("reviewTelemetry")?.setAttribute("aria-pressed", String(telemetry.visible));
$("showTelemetry").onchange = toggleTelemetry;
function syncFfbHighRatePump() {
  if (!ffb) return;
  const activeDrive = !input.kbAssist.keyboardOnly
    && started && !viewer && !raceReplayViewer && !frozen && !hold
    && !config.open && !menu.open && !document.hidden;
  if (activeDrive) ffb.startHighRatePump?.(5);
  else ffb.stopHighRatePump?.();
}
function syncSoundScene(scene = soundScene(), isFinish = false) {
  const cinema = scene === "replay" && audio.replayMusic &&
    score.cinematic(raceReplayViewer, followsField(cameraMode), tvDirectorMode && tvManualFocusIdx === null);
  const countingDown = countdownMs > 0 || countInTimer !== 0;
  let cue = score.cue(scene, after, rescue?.medical, carGivenUp, countingDown, isFinish, cinema);
  if (!started && (cue === "menu" || cue === "pause")) {
    if (turnsDialog.open) cue = "briefing";
    else if ($("circuits").open) cue = "circuits";
    else if (config.open) cue = "setup";
    else cue = "menu";
  }
  audio.setScene(scene, cue);
}
function soundScene() {
  if (viewer || raceReplayViewer) return "replay";
  if (hold) return frozen && !carGivenUp ? "results" : "pause";
  if (!started) return "menu";
  if (carGivenUp) return "drive"; // the crash goes on, nothing plays over it
  return frozen ? "results" : countdownMs > 0 || !running() ? "grid" : "drive";
}
function holdSession() {
  input.dismissHelp?.();
  stopCountIn();
  hold = true;
  behavior.onPauseStart(performance.now());
  input.releaseControls();
  ffb?.stopHighRatePump?.();
  ffb?.neutral();
  haptics.stop();
  dualSense?.stop();
  engineer.setStill(true);
  syncSoundScene();
}
function releaseSession() {
  // A dialog's close event can arrive after the next dialog has opened.
  // Never re-arm steering torque or advance the car underneath a pause.
  if (config.open || menu.open || restartPage.open || gridPause.open || turnsDialog.open || $("circuits").open || $("fault").open) return;
  if (online?.race?.practice) online.race.resume();
  hold = false;
  last = performance.now();
  behavior.onPauseEnd(last);
  // holdSession already cleared held keys. Dialog close fires asynchronously,
  // so a new press after dismissal can already be waiting for the next tick.
  input.resetSmoothing();
  audio.resume();
  syncSoundScene();
  syncFfbHighRatePump();
  padReady = false;
}
function showSetup() {
  if (online?.race) return;
  if (config.open) return config.close();
  if (menu.open) return;
  holdSession();
  showBalanceTest();
  config.showModal();
  const {seconds,scale} = rackTrace.plot($("rackTrace"));
  $("saveRack").disabled = !rackTrace.length;
  $("rackSummary").textContent = rackTrace.length
    ? "Last " + seconds.toFixed(2) + " s · Scale ±" + scale.toFixed(1) + " N·m · Simulated peak " +
      rackTrace.peak.toFixed(1) + " N·m · CSV includes estimated steering angle"
    : "Drive to record simulated steering torque. A wheel connection is optional.";
}
let countInTimer = 0;
/** After a pause at speed nobody is thrown back into a bend: the car stands still while the page counts to go. */
function countIn(left = 3) {
  clearTimeout(countInTimer);
  countInTimer = 0;
  if (left === 3 && !(started && !frozen && !drill && countdownMs <= 0 && curr.speed > 5 && !inputOverride && !graphicsLost)) return releaseSession();
  $("countdown").style.display = "none";
  if (!left) return releaseSession();
  showOverlay(String(left));
  countInTimer = setTimeout(countIn, 500, left - 1);
  if (left === 3) syncSoundScene(); // close the pause score before the next animation frame
}
function stopCountIn() {
  if (!countInTimer) return;
  clearTimeout(countInTimer);
  countInTimer = 0;
  $("countdown").style.display = "none";
}
config.addEventListener("close", () => { balanceEpoch++; releaseSession(); });
function showGridPause() {
  if (gridPause.open) return;
  holdSession();
  gridPause.showModal();
}
function showMenu(reason = "Paused", message = "") {
  if (online?.race?.practice) {
    if (online.race.phase === "paused") showGridPause(); // interrupted count-in
    else online.race.pause();
    return;
  }
  if (online?.race) return setStatus("Online races cannot pause. Choose Retire to stop.", "warn");
  if (config.open || menu.open || !started || restartPage.open) return;
  holdSession();
  document.body.classList.remove("cleanView");
  $("resume").hidden = frozen && !carGivenUp || Boolean(after.out.end); // the crew works on: one can go back to watching them
  $("watchLast").hidden = $("exportMotec").hidden = true;
  if (watchRaceReplayEl) watchRaceReplayEl.hidden = true;
  $("advanceTurn").hidden = true;
  $("openTurns").hidden = !!balanceTest || !aids || (!drill && !frozen && !invalid);
  syncPointPanel();
  const hasTrace = telemetry.lapRowCount || (!raceTiming && telemetry.completedRowCount);
  $("export").textContent = raceTiming ? "Save race telemetry as CSV" : "Save lap as CSV";
  $("export").hidden = !!drill || !hasTrace || !!balanceTest;
  $("exportTest").hidden = !balanceTest || !hasTrace;
  $("verdict").textContent = reason;
  $("pauseContext").textContent = balanceTest ? balanceName(balanceTest.setup) + " · Practice only" : sessionContext;
  $("sessionClock").hidden = frozen;
  $("sessionClock").querySelector("span").textContent = drill
    ? "Turn " + drill.number : "Sector " + Math.min(sectorCount,sectorTicks.length+1) + " / " + sectorCount;
  $("sessionClock").querySelector("time").textContent = fmtMs(Math.round(ticks.length * DT_MS));
  const latest = raceTiming?.lastSplit;
  const split = $("pausedSplit");
  split.hidden = !latest;
  if (latest) {
    const { index, ticks: duration, difference } = latest;
    split.textContent = "S" + (index + 1) + "  " + fmtMs(Math.round(duration * DT_MS))
      + (difference == null ? "" : "   " + signed(difference / 400) + " vs best");
  }
  $("result").replaceChildren();
  // Nobody mentions a knock he drove on from
  resultView.drivers(after.you.rank > 1 || after.out.solemn || playerCarAbandoned() ? rescue?.medical?.known?.(after) ?? after.lines() : []);
  $("response").textContent = message;
  $("response").className = "";
  $("response").title = "";
  menu.showModal();
  void keepPausedRace();
}
function leaveTrack() {
  replayId++;
  safeReset({ grid: true });
  boardView(false);
  syncOptions();
  void showKeptRace();
}
function startFirstRun() {
  if (online?.open || online?.race) return;
  if (document.body.classList.contains("loading") || graphicsLost || started || config.open || menu.open) return;
  audio.start(); // at once: browsers allow sound only from the click itself
  if (!warmed) return void readyToStart().then((go) => { if (go) startFirstRun(); });
  if (raceSettings.sessionMode === "ai_race" && $("board").hidden) {
    if (raceSettings.raceFormat === "qualify_race") {
      qualifyingForRace = true;
      lastQualifyingLapMs = null;
      safeReset({ countdownMs: 3000 }).then(startAIQualifying);
      setStatus("Qualifying: this lap decides your place on the grid.", "ok");
      return;
    }
    qualifyingForRace = false;
    startAIRace().catch((e) => setStatus(`The race could not start. ${e.message}`, "bad"));
    return;
  }
  qualifyingForRace = false;
  safeReset({ countdownMs: 3000 });
}
$("boardTab").onclick = () => { boardView(true); void refreshBoard(); };
$("trialTab").onclick = () => selectSessionMode("trial");
$("raceTab")?.addEventListener("click", () => selectSessionMode("ai_race"));
if ($("rcFormat")) {
  $("rcFormat").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-val]");
    if (!btn) return;
    raceSettings.raceFormat = btn.dataset.val;
    saveRaceSettings();
    syncRaceConfigUI();
  });
}
if ($("rcPlacement")) {
  $("rcPlacement").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-val]");
    if (!btn) return;
    raceSettings.placementMode = btn.dataset.val;
    saveRaceSettings();
    syncRaceConfigUI();
  });
}
if ($("rcSlotPills")) {
  $("rcSlotPills").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-val]");
    if (!btn) return;
    raceSettings.chosenSlot = Number(btn.dataset.val) || 1;
    saveRaceSettings();
    syncRaceConfigUI();
  });
}
if ($("rcSkill")) {
  $("rcSkill").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-val]");
    if (!btn) return;
    raceSettings.skillMode = btn.dataset.val;
    raceSettings.level = LEVELS.find((l) => l.id === btn.dataset.val)?.at ?? null;
    saveRaceSettings();
    syncRaceConfigUI();
  });
}
for (const [id, key] of [["rcOrder", "gridOrder"], ["rcStewards", "stewards"]]) {
  $(id)?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-val]");
    if (!btn) return;
    raceSettings[key] = btn.dataset.val === "auto" ? null : btn.dataset.val;
    saveRaceSettings();
    syncRaceConfigUI();
  });
}
if ($("rcAggression")) {
  $("rcAggression").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-val]");
    if (!btn) return;
    raceSettings.aggressionPreset = btn.dataset.val;
    saveRaceSettings();
    syncRaceConfigUI();
  });
}
if ($("rcGridSize")) {
  $("rcGridSize").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-val]");
    if (!btn) return;
    raceSettings.gridSize = Number(btn.dataset.val) || 6;
    saveRaceSettings();
    syncRaceConfigUI();
  });
}
wireRaceSetup(raceSettings, () => { saveRaceSettings(); syncRaceConfigUI(); });
if ($("rcGearQuick")) {
  $("rcGearQuick").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-val]");
    if (!btn) return;
    input.setGearMode(btn.dataset.val === "auto");
  });
}
if (launchRaceBtnEl) {
  launchRaceBtnEl.addEventListener("click", () => {
    qualifyingForRace = false;
    startAIRace({ qualifyingLapMs: lastQualifyingLapMs }).catch((e) => setStatus(`The race could not start. ${e.message}`, "bad"));
  });
}
syncRaceConfigUI();

const rcGoalNotice = document.createElement("small");
rcGoalNotice.id = "rcGoalNotice";
rcGoalNotice.className = "rcShiftHint";
rcGoalNotice.setAttribute("role", "status");
rcGoalNotice.hidden = true;
$("rcGoalRow")?.after(rcGoalNotice);

/** Preview the configured field, then check the actual qualifying and race entries. */
function syncGoals(cars = null, gridPlace = null) {
  if (!goalsReady) return "";
  const rivals = (cars ?? buildLocalFallbackGrid({ ...raceSetup(), playerTeamId: activeTeamLivery.id }).rivals).map(r => r.id);
  const notice = season.checkGoal(rivals);
  rcGoalNotice.hidden = !notice;
  rcGoalNotice.textContent = notice;
  const place = gridPlace ?? (raceSettings.raceFormat !== "qualify_race" && raceSettings.placementMode === "choose" ? Number(raceSettings.chosenSlot) : null);
  const goals = season.goals(place, rivals);
  if (season.goal?.type === "gain") season.setGoal(goals.find(g => g.type === "gain"));
  $("rcGoalRow").hidden = false;
  $("rcGoal").replaceChildren(...goals.map((goal) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = goal.type === "beat" ? goal.text.replace("Finish ahead of", "Beat") : goal.type === "clean" ? "No contact" : goal.text === "Win from first place" ? "Win" : "Gain a place";
    b.title = goal.text;
    b.setAttribute("aria-pressed", String(season.goal?.type === goal.type));
    b.onclick = () => { season.setGoal(season.goal?.type === goal.type ? null : goal); syncGoals(); };
    return b;
  }));
  return notice;
}

function syncLiveryPickerUI() {
  const nameEl = $("liveryName");
  const tagEl = $("liveryTagline");
  if (nameEl) nameEl.textContent = `${activeTeamLivery.name} #${activeTeamLivery.number}`;
  if (tagEl) tagEl.textContent = activeTeamLivery.shortName;
  if ($("carNumBadge")) $("carNumBadge").textContent = String(activeTeamLivery.number);
  if ($("carTeamBadge")) $("carTeamBadge").textContent = activeTeamLivery.name;
  const accentHex = activeTeamLivery.id === "nocturne" ? activeTeamLivery.accentHex : activeTeamLivery.primaryHex;
  const accentCss = "#" + (accentHex >>> 0).toString(16).padStart(6, "0");
  $("grid")?.style.setProperty("--team-accent", accentCss);
  const wrap = $("liverySwatches");
  if (wrap) {
    for (const btn of wrap.querySelectorAll("button[data-team]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.team === activeTeamLivery.id));
    }
  }
  for (const k of ["design", "colours", "finish"]) if ($("paint-" + k)) $("paint-" + k).value = carPaint[k];
  if ($("paintTeam")) $("paintTeam").hidden = !activeTeamLivery.custom;
}

/** The player's own paint, kept for whichever team is chosen. */
function choosePaint(next) {
  carPaint = cleanPaint({ ...carPaint, ...next });
  storageSet("sttr-paint", JSON.stringify(carPaint));
  return selectTeamLivery(activeTeamLivery.id);
}
if ($("paintRow")) {
  for (const [k, list, own] of [["design", PAINT_DESIGNS, "Team design"], ["colours", PAINT_COLOURS, "Team colours"], ["finish", PAINT_FINISHES, "Team finish"]]) {
    const box = $("paint-" + k);
    box.replaceChildren(...[{ id: "team", name: own }, ...list].map((x) => new Option(x.name, x.id)));
    box.onchange = () => { choosePaint({ [k]: box.value }); box.blur(); };
  }
  $("paintRandom").onclick = () => { choosePaint(randomPaint(carPaint)); $("paintRandom").blur(); };
  $("paintTeam").onclick = () => { choosePaint({ design: "team", colours: "team", finish: "team" }); $("paintTeam").blur(); };
}

function selectTeamLivery(teamId) {
  activeTeamLivery = paintTeam(resolveTeamLivery(teamId), carPaint);
  season.playerTeamId = activeTeamLivery.id;
  syncGoals();
  storageSet("sttr-team-livery", activeTeamLivery.id);
  car.userData.setLivery?.(activeTeamLivery);
  if (car.userData.shape && car.userData.shape !== activeTeamLivery.id) { // each team has its own body: bend the undamaged one, then dents start from there
    crumple.reset();
    car.userData.setShape(activeTeamLivery.id);
    crumple.rebase();
    ghostCar.userData.setShape(activeTeamLivery.id);
  }
  destruction.setTeamPalette?.(activeTeamLivery.primaryHex, activeTeamLivery.accentHex);
  for (let i = 0; i < wheelMeshes.length; i++) {
    wheelMeshes[i].userData.setRimAccent?.(activeTeamLivery.rimLipHex);
  }
  syncLiveryPickerUI();
  const teamHex = activeTeamLivery.id === "nocturne" ? activeTeamLivery.accentHex : activeTeamLivery.primaryHex;
  _infoBoardState.playerHexCss = "#" + (teamHex >>> 0).toString(16).padStart(6, "0");
  ambience?.userData?.updateInfoBoards?.(_infoBoardState, true);
  return activeTeamLivery;
}

if ($("liverySwatches")) {
  const wrap = $("liverySwatches");
  wrap.innerHTML = "";
  for (const t of TEAM_LIVERIES) {
    const btn = document.createElement("button");
    btn.type = "button";
    const r = ((t.primaryHex >> 16) & 255) / 255;
    const g = ((t.primaryHex >> 8) & 255) / 255;
    const b = (t.primaryHex & 255) / 255;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    btn.className = luma > 0.72 ? "lvSwatch light" : "lvSwatch";
    btn.dataset.team = t.id;
    btn.title = `${t.name} #${t.number} — ${t.tagline}`;
    btn.setAttribute("aria-label", `${t.name} #${t.number}`);
    btn.style.background = t.swatch;
    btn.innerHTML = `<span>#${t.number}</span>`;
    btn.addEventListener("click", () => {
      selectTeamLivery(t.id);
      btn.blur();
    });
    wrap.appendChild(btn);
  }
  syncLiveryPickerUI();
}
function clearRivalGhost() {
  replayId++;
  sessionGhost = sessionGhostName = sessionGhostRank = sessionGhostPubkey = null;
  screens.picked(false);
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
$("onlineTab").hidden = wet;
async function onlineSims(count, ownSeat = -1) {
  if (ownSeat >= 0 && balanceTest) throw new Error("Leave the setup test before racing online.");
  return Promise.all(Array.from({ length: count }, async (_, seat) => {
    if (seat === ownSeat) return sim;
    const other = await Sim.instantiate();
    other.loadTrack(new Uint8Array(trackBuf), false);
    if (ambience.userData.worldColliders?.length) other.registerColliders(ambience.userData.worldColliders);
    return other;
  }));
}
async function rebuildReview(log, options) {
  options.signal.throwIfAborted();
  const sims = await onlineSims(log.cars);
  options.signal.throwIfAborted();
  return replayReview(log, new OnlineWorld(sims, track, log.v), options);
}
online = onlineRoom({
  async watch(log, options) {
    await warmUp();
    const tape = await rebuildReview(log, options);
    tape.practice = !!options.practice;
    options.signal.throwIfAborted();
    if (!openRaceReplay(tape)) throw Error("This race cannot be opened.");
  },
  event: eventKey, archive, replayOnly: !!pastCircuit,
  pausePractice: showGridPause,
  observeHardware: () => input.observeOnlineHardware(),
  advanceVerified(r, now) {
    if (r !== online?.race || r.practice || document.hidden || countdownMs > 0 || frozen ||
        graphicsLost || !frames.running || finishFilm || !running()) return;
    try {
      // Keep the wheel neutral until there is a picture to drive from.
      ffb?.release();
      advance(0, now, true);
    } catch (error) {
      console.error(error);
      r.fail("Driving stopped. Race void.");
    }
  },
  enabled: () => !started && !wet && !graphicsLost && !document.body.classList.contains("loading"),
  async prepare(r) {
    if (r.isMulti && finishFilm) closeFinishFilm();
    if (pastCircuit) throw Error("Replay only on past circuits.");
    audio.start();
    await warmUp();
    if (online.race !== r || r.phase === "void") throw Error("Race cancelled.");
    const confirmedSims = r.practice ? null : await onlineSims(r.cars);
    if (online.race !== r || r.phase === "void") throw Error("Race cancelled.");
    const sims = await onlineSims(r.cars, r.seat);
    if (online.race !== r || r.phase === "void") throw Error("Race cancelled.");
    holdSession();
    savedDuelVoice ??= engineer.voiceEnabled;
    engineer.setVoiceEnabled(false);
    qualifyingForRace = freeRun = false;
    await resetRun({ countdownMs: 3200 });
    if (online.race !== r || r.phase === "void") throw Error("Race cancelled.");
    const lane = r.isMulti ? ambience.userData.pitLane : null;
    const world = new OnlineWorld(confirmedSims ?? sims, track, r.revision, lane);
    let fieldWorld = world;
    if (confirmedSims) {
      const predictWorld = new OnlineWorld(sims, track, r.revision, lane);
      const Rollback = r.isMulti ? OnlineMultiRollback : OnlineRollback;
      r.rollback = new Rollback(world, predictWorld, r.seat);
      fieldWorld = predictWorld;
      prev = r.rollback.prevStates[r.seat];
      curr = r.rollback.currStates[r.seat];
    } else {
      r.rollback = null;
      prev = curr = world.states[r.seat];
    }
    netField = new OnlineField(aiRace, fieldWorld, r.seat, track, r.practice, !!r.isMulti);
    if (r.isMulti && r.names?.length) netField.setNames(r.names);
    if (r.rollback) netField.sync(r.rollback.prevStates, r.rollback.currStates);
    netField.trails = new RivalTyres(effects, camera.position, r.seat);
    trackGroup.userData.setOnlineGrid(r.cars);
    return world;
  },
  start(r) {
    if (r.rollback) {
      r.rollback.reset();
      prev = r.rollback.prevStates[r.seat];
      curr = r.rollback.currStates[r.seat];
      netField?.sync(r.rollback.prevStates, r.rollback.currStates);
    }
    if (r.isMulti && r.names?.length) netField?.setNames(r.names);
    input.setOnlineDriving(true);
    document.body.classList.add("onlineRace");
    document.body.classList.toggle("practiceGrid", !!r.practice);
    countdownMs = countdownTotalMs = Math.max(1, r.remaining);
    $("lapLabel").textContent = r.practice ? "AI practice" : r.cars > 2 ? "Online race" : "Online duel";
    releaseSession();
  },
  finish(r, openResults) {
    if (r?.rollback) {
      r.rollback.reconcileFinal();
      prev = r.rollback.prevStates[r.seat];
      curr = r.rollback.currStates[r.seat];
      netField?.sync(r.rollback.prevStates, r.rollback.currStates);
    }
    input.setOnlineDriving(false);
    gridPause.close();
    if (!started) return;
    frozen = true;
    score.classify(r);
    const won = score.outcome === "victory" && !score.observe(after, rescue?.medical);
    holdSession();
    $("countdown").style.display = "none";
    if (won && !r.practice) return playFinishFilm(keepPortrait({ won }), "P1", openResults);
    return false;
  },
  exit() {
    closeFinishFilm();
    input.setOnlineDriving(false);
    if (netField) hideFleet(netField.rows);
    netField = null;
    trackGroup.userData.setOnlineGrid(0);
    gridPause.close();
    document.body.classList.remove("onlineRace", "practiceGrid");
    if (savedDuelVoice !== undefined) engineer.setVoiceEnabled(savedDuelVoice);
    savedDuelVoice = undefined;
    if (started) leaveTrack();
    releaseSession();
  },
  sample(dt, at, latest) {
    const raw = input.sampleOnline(dt, curr, at, latest);
    if (after.out.cut || carGivenUp) letGo(raw);
    lastInputSource = raw.source ?? "keyboard";
    return quantizeOnline(raw);
  },
});
$("drive").onclick = startFirstRun;
$("pause").onclick = () => showMenu();
$("gridContinue").onclick = () => {
  if (!gridPause.open || online?.race?.phase !== "paused" || document.hidden || graphicsLost) return;
  gridPause.close();
  countIn();
};
$("gridLeave").onclick = () => online?.leavePractice();
gridPause.oncancel = e => { e.preventDefault(); $("gridContinue").click(); };
$("restart").onclick = $("again").onclick = restartSession;
let resuming = false; // the menu closes to drive on, not to restart or to leave
$("resume").onclick = () => { resuming = true; menu.close(); };
$("returnGrid").onclick = leaveTrack;
$("exportTest").onclick = $("export").onclick = () => telemetry.exportCSV(trackHashHex, trialFilename());
$("dismiss").onclick = $("closeConfig").onclick = () => config.close();
menu.addEventListener("cancel", e => {
  if (graphicsLost) return e.preventDefault();
  if (frozen && !carGivenUp) { e.preventDefault(); leaveTrack(); } else resuming = true;
});
menu.addEventListener("close", () => {
  const drive = resuming;
  resuming = false;
  if (viewer || preparing) return;
  if (drive) countIn(); else releaseSession();
});
const glanceKeys = { left: false, right: false, back: false };
let glancePadYaw = 0;
let glanceYawSmooth = 0;
addEventListener("blur", () => {
  balanceEpoch++;
  glanceKeys.left = glanceKeys.right = glanceKeys.back = false;
  glancePadYaw = 0;
  behavior.onFocusLoss();
  input.releaseControls();
  haptics.stop();
  dualSense?.stop();
  engineer.setStill(true);
  if (viewer) viewer.recording.tape.playing = false;
  else if (started && !frozen) showMenu();
});
addEventListener("keyup", (e) => {
  if (e.code === "BracketLeft" || e.code === "Numpad4") glanceKeys.left = false;
  else if (e.code === "BracketRight" || e.code === "Numpad6") glanceKeys.right = false;
  else if (input.bindings.actionFor(e) === "lookBack") glanceKeys.back = false;
});
const teardownHardwareOnExit = () => {
  ffb?.stopHighRatePump?.();
  ffb?.neutral();
  haptics.stop();
  dualSense?.stop?.();
  dualSense?.disconnect?.().catch(() => {});
  engineer.cancelSpeech();
};
addEventListener("pagehide", teardownHardwareOnExit);
addEventListener("beforeunload", teardownHardwareOnExit);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    balanceEpoch++;
    if (!online?.race?.practice && ["lights", "live"].includes(online?.race?.phase)) online.race.fail("Race tab hidden. Race void.");
    behavior.onFocusLoss();
    ffb?.stopHighRatePump?.();
    ffb?.release();
    haptics.stop();
    dualSense?.stop();
    engineer.setStill(true);
    if (started && !frozen && !viewer && !raceReplayViewer) showMenu();
    audio.sleep(); // after the menu, which chooses another sound
  } else {
    audio.resume();
    if ((viewer && !config.open) || (raceReplayViewer && !config.open) || (!hold && started)) syncFfbHighRatePump();
  }
});
const toggleView = () => document.body.classList.toggle("cleanView");
$("cleanReplay").onclick = toggleView;
$("gl").addEventListener("pointerdown", () => {
  if (skipCheckeredBanner()) return;
  document.body.classList.remove("cleanView");
});
$("race").addEventListener("pointerdown", () => { skipCheckeredBanner(); });
function cycleMfdPage() {
  _mfdPage = (_mfdPage + 1) % DISPLAY_PAGES.length;
  _mfdPageDirty = true;
  const name = DISPLAY_PAGES[_mfdPage];
  setStatus(`Wheel display: ${name[0] + name.slice(1).toLowerCase()}`);
}
/** For what no value of the car tells: a cap of the drawn wheel goes down and its display confirms it for a second. */
function tellWheel(cap, label, value, tone) { car.userData.tellDriver?.({ cap, label, value, tone }); }
/** What the dials of the drawn wheel stand at. A change is confirmed on its display (cockpit-display.js). */
const _wheelSettings = { aero: 0, ratio: 0, tc: true, abs: true, gears: true, screen: 0, seat: 5, seatMm: 0, mirror: false, stop: "", penalty: "" };
const HUD_MODES = ["full", "diegetic", "broadcast"], STOP_TYRES = { S: "soft", M: "medium", H: "hard", W: "wet" };
function readWheelSettings(setup) {
  const s = _wheelSettings, help = input.aidsFor(input.device);
  s.aero = setup?.wing ?? 0;
  s.ratio = setup?.gearing ?? 0;
  s.tc = help.enabled !== false && !!help.traction;
  s.abs = help.enabled !== false && !!help.abs;
  s.gears = input.gearAuto;
  s.screen = HUD_MODES.indexOf(hudMode);
  s.seatMm = Math.round(seatErgo.seatY * 1000);
  s.seat = Math.round((seatErgo.seatY + .055) / .12 * 11);
  s.mirror = virtualMirrorOn;
  s.stop = pitMgr.boxRequested && canPlanStop() ? STOP_TYRES[plannedPitCompound()] ?? "" : "";
  s.penalty = wheelPenalty(aiRace);
  return s;
}
const BOX_COMP_NAMES = { S: "Softs", M: "Mediums", H: "Hards", W: "Wets" };
function orderStop(box) {
  if (!canPlanStop() || pitCommitted()) return;
  // The crew still needs the order when the radio is switched off.
  if (!queryEngineer("box", box)) setPitStrategy({ boxRequested: box });
}

function handlePitAction(action) {
  if (!started || online?.race || drill || !ambience.userData.pitLane) return;
  if (action === "pitRequest") return handleBoxRequestPress();
  if (action === "limiter") {
    const on = pitMgr.toggleManualLimiter();
    setStatus(on ? `Pit limiter on (${pitMgr.pitLane.speedLimitKmh ?? 80} km/h)`
      : pitMgr.limiterActive ? "Automatic pit limiter active" : "Pit limiter off");
  }
}

function handleBoxRequestPress() {
  if (!canPlanStop() || pitCommitted()) return false;
  const now = performance.now();
  const cycle = pitMgr.boxRequested && canSelectCompound() && now - _lastBoxKeyMs < 3500;
  if (cycle) {
    const c = pitMgr.nextCompound;
    setPitStrategy({ compound: c === "S" ? "M" : c === "M" ? "H" : "S" });
  }
  const box = cycle || !pitMgr.boxRequested;
  _lastBoxKeyMs = box ? now : -Infinity;
  orderStop(box);
  setStatus(box ? "Stop this lap. Tyres: " + BOX_COMP_NAMES[plannedPitCompound()].toLowerCase() : "No stop. Stay out");
  return true;
}
addEventListener("keydown", e => {
  if (finishFilm) {
    if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.code === "Tab") return;
    if (e.code === "Escape" || e.code === "KeyR" || e.code === "Enter" || e.code === "Space") {
      e.preventDefault();
      if (e.target === toPits && (e.code === "Enter" || e.code === "Space")) toPits.click();
      else skipCheckeredBanner();
    } else if (e.code === "KeyP") { e.preventDefault(); toPits.click(); }
    return;
  }
  if (online?.open || gridPause.open || restartPage.open) return;
  if (document.body.classList.contains("loading")) return; // nothing to drive or set up yet
  // Live Cockpit Seat Ergonomics: Alt+ArrowUp/Down (seatY), Alt+ArrowLeft/Right (seatZ), Alt+BracketLeft/Right (seatPitch)
  if (e.altKey && !e.ctrlKey && !e.metaKey && started && !viewer && !raceReplayViewer && !config.open && !menu.open && !e.target.closest?.("input,textarea,select")) {
    if (e.code === "ArrowUp") { e.preventDefault(); setSeatErgo({ seatY: seatErgo.seatY + 0.005 }, true); return; }
    if (e.code === "ArrowDown") { e.preventDefault(); setSeatErgo({ seatY: seatErgo.seatY - 0.005 }, true); return; }
    if (e.code === "ArrowRight") { e.preventDefault(); setSeatErgo({ seatZ: seatErgo.seatZ + 0.008 }, true); return; }
    if (e.code === "ArrowLeft") { e.preventDefault(); setSeatErgo({ seatZ: seatErgo.seatZ - 0.008 }, true); return; }
    if (e.code === "BracketLeft") { e.preventDefault(); setSeatErgo({ seatPitch: seatErgo.seatPitch - 0.010 }, true); return; }
    if (e.code === "BracketRight") { e.preventDefault(); setSeatErgo({ seatPitch: seatErgo.seatPitch + 0.010 }, true); return; }
  }
  if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
  if (graphicsLost || preparing || turnsDialog.open || $("circuits").open) return;
  if (checkeredPendingOpen && (e.code === "Enter" || e.code === "Space" || e.code === "Escape" || e.code === "KeyR")) {
    e.preventDefault();
    skipCheckeredBanner();
    return;
  }
  if (raceReplayViewer) {
    if (e.target.closest?.("#onlineInspector select") && e.code !== "Escape") return;
    if (e.code === "Escape") { e.preventDefault(); return exitRaceReplay(); }
    if (e.code === "KeyJ" && raceReplayViewer.incident) { e.preventDefault(); return $("reviewIncident").click(); }
    if (e.code === "Space") { e.preventDefault(); toggleRaceReplay(); return; }
    if (e.code === "Tab") { e.preventDefault(); return cycleBroadcastFocus(e.shiftKey ? -1 : 1); }
    if (e.code === "KeyH") return toggleView();
    if (e.code === "KeyC") return cycleCamera();
    if (e.code >= "Digit1" && e.code <= "Digit8") return selectCamera(CAMERA_SEATS[e.code.charCodeAt(5) - 49]);
    if (e.code === "KeyL") return cycleLight();
    if (e.code === "KeyM") return mute();
    if (e.code === "ArrowLeft" || e.code === "ArrowRight") {
      e.preventDefault();
      const step = e.code === "ArrowLeft" ? -3.0 : 3.0;
      raceReplayViewer.timeSec = Math.max(raceReplayViewer.startTime, Math.min(raceReplayViewer.endTime, raceReplayViewer.timeSec + step));
      snapCamera = snapLens = true;
      syncRaceReplayTransport();
      return;
    }
    if (e.code === "Comma" || e.code === "Period") {
      e.preventDefault();
      raceReplayViewer.playing = false;
      const step = e.code === "Comma" ? -(1 / 30) : (1 / 30);
      raceReplayViewer.timeSec = Math.max(raceReplayViewer.startTime, Math.min(raceReplayViewer.endTime, raceReplayViewer.timeSec + step));
      syncRaceReplayTransport();
      return;
    }
    return;
  }
  if (viewer) {
    if (photo.active) return photo.key(e);
    if (e.code === "KeyH") return toggleView();
    if (e.code === "KeyP") return $("takePhoto").click();
    if (e.code === "KeyT") return toggleTelemetry();
    if (e.code === "KeyG") { e.preventDefault(); return toggleReplayGhost(); }
    if (input.bindings.actionFor(e) === "page") return cycleMfdPage();
    if (e.code === "KeyC") return cycleCamera();
    if (e.code >= "Digit1" && e.code <= "Digit8") return selectCamera(CAMERA_SEATS[e.code.charCodeAt(5) - 49]);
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
    if (!drill && e.code === "KeyX") telemetry.exportCSV(trackHashHex, trialFilename());
    return;
  }
  if (e.target.closest?.("input,textarea,select")) return;
  const act = input.bindings.actionFor(e);
  if (e.code === "Escape") {
    if (pitMfdOpen) { e.preventDefault(); togglePitMfd(false); return; }
    if (started) { e.preventDefault(); showMenu(); }
    else boardView(false);
    return;
  }
  if (e.code === "Tab" && started && followsField(cameraMode) && liveTvRivals()?.length) {
    e.preventDefault();
    return cycleBroadcastFocus(e.shiftKey ? -1 : 1);
  }
  const page = act && act !== "gears" ? null : e.code; // a key given to the car has no other job
  if (act === "markPoint" || act === "runPoint") {
    e.preventDefault();
    if (!e.repeat) pointAction(act);
    return;
  }
  if (act === "limiter" || act === "pitRequest") {
    e.preventDefault();
    return handlePitAction(act);
  }
  if (started && page === "KeyH") return cycleHaloMode();
  if (started && page === "KeyU") return cycleHudMode();
  if (started && e.code === "F2" && isLiveAiRace()) {
    e.preventDefault();
    const on = toggleRelativeBox();
    return setStatus(on ? "Showing the cars around you" : "Showing all cars");
  }
  if (started && e.code === "F3") {
    e.preventDefault();
    const topic = RADIO_TOPICS[_radioCycleIdx % RADIO_TOPICS.length];
    _radioCycleIdx = (_radioCycleIdx + 1) % RADIO_TOPICS.length;
    if (queryEngineer(topic)) tellWheel("radio", "RADIO", { gap: "GAPS", pit: "STOP", tires: "TYRES", box: "BOX" }[topic], "info");
    return;
  }
  if (started && e.code === "Space" && e.target.closest?.("button")) e.preventDefault();
  if (page === "KeyI") return showSetup();
  if (act === "camera") return cycleCamera();
  if (!act && e.code >= "Digit1" && e.code <= "Digit8") return selectCamera(CAMERA_SEATS[e.code.charCodeAt(5) - 49]);
  if (page === "KeyM") return mute();
  if (page === "KeyL") return cycleLight();
  if (page === "KeyT") return toggleTelemetry();
  if (started && act === "page") return cycleMfdPage();
  if (started && page === "KeyO" && isCockpitLike(cameraMode)) {
    if (e.repeat || _tearOffActive || frozen || carGivenUp || countdownMs > 0 || !running()) return;
    pullTearOff();
    setStatus("Visor clean");
    return;
  }
  if (!act && started && !drill && page === "KeyP" && pitServiceAllowed() && ambience.userData.pitLane) {
    togglePitMfd();
    return;
  }
  if (started && !e.target.closest?.("input,textarea,select")) {
    if (page === "BracketLeft" || page === "Numpad4") { glanceKeys.left = true; return; }
    if (page === "BracketRight" || page === "Numpad6") { glanceKeys.right = true; return; }
    if (act === "lookBack") { glanceKeys.back = true; return; }
  }
  if (page === "KeyV") {
    if (e.shiftKey) {
      $("drivingLine").click();
      return setStatus($("drivingLine").checked ? "Racing line on" : "Racing line off");
    }
    return setVirtualMirror(!virtualMirrorOn, true);
  }
  if (!started) {
    if (gridBlocked()) return;
    if (act === "gas" || (e.code === "Enter" && !e.target.closest?.("button"))) startFirstRun();
  } else {
    audio.start();
    if (act === "reset") restartSession();
  }
});

// Wire Display panel Halo Mode, HUD Layout, Virtual Mirror and seat ergonomics
setHaloMode(haloMode, false);
setHudMode(hudMode, false);
setVirtualMirror(virtualMirrorOn, false);
syncSeatErgoUI();
$("haloMode")?.addEventListener("change", () => setHaloMode($("haloMode").value, false));
$("hudMode")?.addEventListener("change", () => setHudMode($("hudMode").value, false));
$("virtualMirrorToggle")?.addEventListener("change", () => setVirtualMirror($("virtualMirrorToggle").checked, false));
$("seatY")?.addEventListener("input", () => setSeatErgo({ seatY: Number($("seatY").value) / 1000 }, false));
$("seatZ")?.addEventListener("input", () => setSeatErgo({ seatZ: Number($("seatZ").value) / 1000 }, false));
$("seatPitch")?.addEventListener("input", () => setSeatErgo({ seatPitch: Number($("seatPitch").value) * Math.PI / 180 }, false));
$("resetSeatErgo")?.addEventListener("click", () => setSeatErgo({ seatY: 0, seatZ: 0, seatPitch: 0 }, true));
const seat = storageGet("sttr-seat");
if (CAMERA_SEATS.includes(seat)) cameraMode = seat;
document.body.dataset.cam = cameraMode;
setLight(storageGet(LIGHT_KEPT()));
function changeWeather(rain, page) {
  location.assign(weatherLink(location.href, page, rain));
}
if (sim.e.sim_set_wetness) {
  const surface = $("btnSurface");
  // The grid also samples the pedals. Let Space activate a focused weather
  // or Ranked button before the window treats it as a handbrake press.
  for (const button of [surface, $("btnRanked")]) {
    button.addEventListener("keydown", e => { if (!started && e.code === "Space") e.stopPropagation(); });
  }
  surface.hidden = false;
  surface.setAttribute("aria-pressed", String(wet));
  surface.onclick = () => {
    if (surface.getAttribute("aria-disabled") === "true") return setStatus(surface.title);
    changeWeather(!wet, raceSettings.sessionMode === "ai_race" ? "race" : "trial");
  };
  $("btnLight").title = wet ? "Rain and light (L)" : "Light and weather (L)";
  $("conditionNote").textContent = wet ? "Wet surface" : "";
}
const guide = describeTrack(track, trackHash, practice);
const sessionContext = [...$("trackName").children].map(node => node.textContent).join(" ") +
  "  ·  " + (wet ? "Wet" : "Dry") + "  ·  " + $("distance").textContent;
const aids = guide.turns.length > 0;
if (pastCircuit) $("series").textContent = pastCircuit.own ? "Your circuit, not ranked" : "Past circuit, not ranked";
else if (wet) $("series").textContent = "Rain · unranked · no season points";
if (wet) $("practiceTag").textContent = "Rain · unranked";
const cueAt = aids ? cornerPlan(track, guide, wet) : null;
function updateCue(element, label) {
  if (element.textContent !== label) element.textContent = label;
}
const turnRecords = aids ? new TurnRecords(eventKey, guide.turns.length) : null;
$("cueSetting").hidden = !cueAt;
$("drivingLine").checked = aids;
sessionPreferences(input);
boardView(!$("board").hidden);
$("closeCircuits").onclick = () => $("circuits").close();
$("circuits").addEventListener("close", releaseSession);
/** A line for a circuit of the past or from a file: everything in it is set as text. */
function circuitLine(c, open, when, go) {
  const row = $("circuitRow").content.firstElementChild.cloneNode(true);
  row.classList.add("past");
  row.querySelector("img").remove();
  row.querySelector(".profile").remove();
  row.querySelector("em").textContent = new Date(when).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  row.querySelector("b").textContent = c.name;
  row.querySelector("small").textContent = `${(c.lengthM / 1000).toFixed(2)} km · ${c.turns} turns${c.bestMs ? ` · best ${fmtMs(c.bestMs)}` : ""}`;
  row.querySelector(".plan").setAttribute("viewBox", "-6 -6 112 112");
  row.querySelector(".plan path").setAttribute("d", "M" + c.outline.map(([x, z]) => `${x} ${z}`).join("L") + "Z");
  if (open) { row.setAttribute("aria-current", "true"); row.querySelector("strong").textContent = "Open"; }
  row.onclick = () => (open ? $("circuits").close() : go(c.id));
  return row;
}
const openOwnCircuit = (id) => location.assign(`${location.pathname}?own=${id}`);
const showOwnCircuits = ownCircuitsPage($, { current: pastCircuit?.own ? pastCircuit.id : null, open: openOwnCircuit, row: (c, open) => circuitLine(c, open, c.at, openOwnCircuit) });
/** Circuits of the past with their final times. They can be driven, but nothing there is ranked. */
async function showPastCircuits() {
  holdSession();
  $("circuitTitle").textContent = "Circuits";
  $("circuits").showModal();
  void showOwnCircuits();
  const rows = (await archive.index()).map((c) => {
    const row = circuitLine(c, pastCircuit?.id === c.id, c.endsAt, openPastCircuit);
    row.disabled = !c.drivable;
    return row;
  });
  if (pastCircuit) {
    const back = document.createElement("button");
    back.className = "route past";
    back.textContent = "Back to the circuit of today";
    back.onclick = () => location.assign(location.pathname);
    rows.unshift(back);
  }
  $("circuitList").replaceChildren(...rows);
}
const openPastCircuit = (id) => location.assign(`${location.pathname}?archive=${id}`);
if (localServer) {
  $("pickCircuit").hidden = false;
  $("pickCircuit").onclick = async () => {
    holdSession();
    $("circuitTitle").textContent = "Circuits";
    $("circuits").showModal();
    void showOwnCircuits();
    const list = $("circuitList");
    if (list.querySelector(".route:not(.past)")) return;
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
const clip = clipControls($("gl"), () => ({ circuit: venueNow.name, driver: $("name").value.trim(), sound: audio.ctx && !audio.muted ? audio.masterOut : null, play: () => { if (viewer && !viewer.recording.tape.playing) $("playRecording").click(); } }));
const _clipState = { lapMs: 0, speed: 0, unit: "km/h", gear: "", throttle: 0, brake: 0 };
function clipFrame() {
  const s = _clipState, mph = speedUnit.textContent === "mph";
  s.lapMs = viewer ? Math.round(viewer.recording.tape.time * DT_MS) : null;
  const tape = viewer?.recording.tape, state = tape?.curr ?? curr, gear = (tape ?? sim).gear();
  s.speed = signedSpeed(state.speed, gear, state.linVel, state.quat) * (mph ? 2.236936 : 3.6);
  s.unit = mph ? "mph" : "km/h";
  s.gear = gearLabel(gear); s.throttle = tape?.throttle ?? lastThrottle; s.brake = tape?.brake ?? lastBrake;
  clip.frame(s);
  if (viewer && !viewer.recording.tape.playing && clip.now() - clip.began > 1500) clip.stop(true); // paused, or the lap is over
}
const controls = reviewControls(track, guide, {
  seek(jumpTicks = Infinity) {
    if (!document.hidden) audio.start();
    audio.resetMotion();
    cockpitFeel.reset();
    resetChaseShake();
    wheelContact.reset();
    _raceWear.fill(0);
    car.userData.setRaceWear?.(0, 0, 0, 0);
    _visorSpray = _visorGrime = _tearOffProgress = 0;
    _tearOffActive = false;
    postFx.setVisorState?.(0, 0, 0);
    snapCamera = snapLens = true;
    resetBroadcastDirector();
    effects.reset();
    destruction.reset();
    if (_displaced.size) campLife?.reset(); // its tables stand again
    forgetMovedObjects();
    // Frame steps and short scrubs keep the people in the stands; longer jumps re-staff them
    if (jumpTicks < 1.5 * 400 && !crowdLife?.stats?.fires) resetCrowdReactions();
    else resetCrowd(150);
    crumple.reset();
    car.userData.setWindscreenCrack?.(0);
    lastCrackLevel = 0;
    last = performance.now();
  },
  toggle() {
    if (!document.hidden) audio.start();
  },
  camera: cycleCamera,
  telemetry: toggleTelemetry,
  race: () => exitReplay(true),
  close: () => exitReplay(false),
});

const photo = photoControls($("gl"), () => {
  snapCamera = snapLens = true;
  last = performance.now();
  controls.reflect();
});
$("takePhoto").onclick = () => { if (viewer) { photo.open(viewer.recording,postFxEnabled && postFx.enabled); } };
function syncReviewDirectorBtn() {
  if (!reviewDirectorEl) return;
  reviewDirectorEl.setAttribute("aria-pressed", String(tvDirectorMode));
  reviewDirectorEl.textContent = tvDirectorMode ? "Director" : "Trackside";
}
if (reviewDirectorEl) {
  syncReviewDirectorBtn();
  reviewDirectorEl.addEventListener("click", () => {
    tvDirectorMode = !tvDirectorMode;
    storageSet("sttr-tv-director", String(tvDirectorMode));
    syncReviewDirectorBtn();
    resetBroadcastDirector();
    snapLens = true;
    reviewDirectorEl.blur();
  });
}

function exitReplay(race) {
  photo.close();
  document.body.classList.remove("cleanView");
  if (raceReplayViewer) {
    exitRaceReplay();
    return;
  }
  if (!viewer) return;
  const { recording, title, fromMenu, seat, rival } = viewer;
  viewer = null;
  telemetry.closeReplay();
  replayGhostOn = false;
  replayGhostRef = null;
  replayGhostPrev = replayGhostCurr = null;
  replayGhostTick = 0;
  ghostCar.visible = false;
  if (reviewGhostEl) {
    reviewGhostEl.hidden = true;
    reviewGhostEl.setAttribute("aria-pressed", "false");
  }
  if (reviewFocusEl) reviewFocusEl.hidden = true;
  controls.hide();
  clip.stop();
  if (tvCamPillEl) tvCamPillEl.hidden = true;
  _lastTvCamLabel = "";
  document.body.classList.remove("reviewing");
  document.body.classList.toggle("racing", started);
  cameraMode = seat;
  effects.reset();
  destruction.reset();
  forgetMovedObjects();
  resetCrowd();
  showLiveBreakage(); // after the crowd: the camps hear here what is missing
  car.userData.setWindscreenCrack?.(0);
  wheelContact.reset();
  _raceWear.fill(0);
  car.userData.setRaceWear?.(0, 0, 0, 0);
  _visorSpray = _visorGrime = _tearOffProgress = 0;
  _tearOffActive = false;
  _impactChroma = 0;
  postFx.setVisorState?.(0, 0, 0);
  lastCrackLevel = 0;
  cockpitFeel.reset();
  snapCamera = snapLens = true;
  resetBroadcastDirector();
  input.releaseControls();
  syncVirtualMirrorVisibility();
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
    $("resume").hidden = frozen && !carGivenUp; // the replay ended the crew's work: nothing to go back to
    menu.showModal();
  } else {
    releaseSession();
  }
  syncOptions();
}

// ---- Dual-Car Ghost Replay in Time Trial watch() (G key) ----
function resolveReplayGhostRef() {
  if (!viewer) return null;
  if (sessionGhost?.ticks && sessionGhost.lapTicks > 0 && viewer.title !== (sessionGhostName || "")) return sessionGhost;
  if (pace.best?.ticks && pace.best.lapTicks > 0) return pace.best;
  if (sessionGhost?.ticks && sessionGhost.lapTicks > 0) return sessionGhost;
  return null;
}
async function ensureReplayGhostSim() {
  if (replayGhostSim || replayGhostLoading) return replayGhostSim;
  replayGhostLoading = true;
  try {
    const s = await Sim.instantiate();
    s.loadTrack(new Uint8Array(trackBuf), wet);
    if (ambience.userData.worldColliders?.length) s.registerColliders?.(ambience.userData.worldColliders);
    replayGhostSim = s;
    return s;
  } catch {
    return null;
  } finally {
    replayGhostLoading = false;
  }
}
function syncReplayGhostToTick(targetTick) {
  if (!replayGhostOn || !replayGhostRef || !replayGhostSim) return;
  const maxTick = replayGhostRef.lapTicks;
  const clamped = Math.max(0, Math.min(maxTick, targetTick | 0));
  if (clamped < replayGhostTick || replayGhostCurr === null) {
    replayGhostSim.reset();
    if (replayGhostRef.setup) replayGhostSim.setSetup(replayGhostRef.setup);
    replayGhostPrev = replayGhostCurr = gridState(replayGhostSim);
    replayGhostTick = 0;
  }
  const ticksView = replayGhostRef.ticks;
  while (replayGhostTick < clamped) {
    const o = 8 * replayGhostTick;
    replayGhostSim.step(
      ticksView.getInt16(o, true),
      ticksView.getUint16(o + 2, true),
      ticksView.getUint16(o + 4, true),
      ticksView.getUint16(o + 6, true),
    );
    replayGhostTick++;
    if (replayGhostTick === clamped - 1) replayGhostPrev = replayGhostSim.state();
  }
  if (clamped === 0) {
    replayGhostPrev = replayGhostCurr;
  } else {
    replayGhostCurr = replayGhostSim.state();
    if (!replayGhostPrev) replayGhostPrev = replayGhostCurr;
  }
}
function toggleReplayGhost() {
  if (!viewer || photo.active) return false;
  const ref = resolveReplayGhostRef();
  if (!ref) {
    setStatus("There is no other lap to compare with yet");
    return false;
  }
  replayGhostOn = !replayGhostOn;
  replayGhostRef = ref;
  if (reviewGhostEl) reviewGhostEl.setAttribute("aria-pressed", String(replayGhostOn));
  if (replayGhostOn) {
    ensureReplayGhostSim().then((s) => {
      if (s && viewer && replayGhostOn) syncReplayGhostToTick(Math.round(viewer.recording.tape.time));
    });
    setStatus("Second car on");
  } else {
    ghostCar.visible = false;
    setStatus("Second car off");
  }
  return replayGhostOn;
}
reviewGhostEl?.addEventListener("click", () => {
  toggleReplayGhost();
  reviewGhostEl.blur();
});

// ---- Multi-Car AI Race Replay Player (RaceReplayRecorder playback) ----
function syncRaceReplayTransport() {
  if (!raceReplayViewer) return;
  const rel = Math.max(0, raceReplayViewer.timeSec - raceReplayViewer.startTime);
  const dur = Math.max(0.05, raceReplayViewer.duration);
  $("playhead").textContent = fmtMs(Math.round(rel * 1000));
  const seekBar = $("replaySeek");
  const maxVal = Math.max(1, Math.round(dur * 30));
  if (Number(seekBar.max) !== maxVal) seekBar.max = String(maxVal);
  const posVal = Math.max(0, Math.min(maxVal, Math.round(rel * 30)));
  seekBar.value = String(posVal);
  seekBar.style.setProperty("--played", `${(100 * posVal / maxVal).toFixed(2)}%`);
  const label = raceReplayViewer.playing ? "Pause replay" : "Play replay";
  if ($("playRecording").getAttribute("aria-label") !== label || !$("playGlyph").hasAttribute("d")) { // the page starts without a symbol
    $("playRecording").setAttribute("aria-label", label);
    $("playGlyph").setAttribute("d", raceReplayViewer.playing ? "M3 1h4v14H3zM10 1h4v14h-4z" : "M2 1v14l12-7z");
  }
  const seatLbl = $("reviewCamera")?.querySelector("span");
  if (seatLbl && seatLbl.textContent !== $("camTag").textContent) seatLbl.textContent = $("camTag").textContent;
}

function playerTireName() {
  return (sim.wet ?? wet) || lighting.wetness > 0.35 ? "wet"
    : _playerActiveCompound === "H" ? "hard" : _playerActiveCompound === "M" ? "medium" : "soft";
}

function openRaceReplay(review = null, incident = null) {
  if (viewer || raceReplayViewer || preparing || config.open) return;
  const recording = review ?? incident?.clip.recording ?? raceReplayRec;
  if (recording.getFrameCount() < 2) {
    setStatus("Nothing of this race has been recorded yet");
    return;
  }
  const fromMenu = menu.open;
  const returnFocus = !review && fromMenu ? document.activeElement : null;
  if (fromMenu) menu.close();
  holdSession();
  const startTime = incident?.clip.startTime ?? recording.getStartTime();
  const endTime = incident?.clip.endTime ?? recording.getEndTime();
  const duration = Math.max(0.1, endTime - startTime);
  const rivalMeta = review ? fleet(aiRace, review.log.cars, review.log.seat, review.practice) : aiRace.cars.map((c, i) => ({
    i: i + 1,
    id: c.profile?.id || "",
    code: c.profile?.code || "AI",
    hexCss: c.hexCss || "#fff",
    mesh: c.mesh || null,
  }));
  const sampleCount = recording.sampleAt(startTime, _raceReplaySamplePool);
  _liveCar = crumple.save();
  $("saveClip").hidden = true; // the clip follows the lap replay; a race has no such recording
  raceReplayViewer = {
    recording, review, incident,
    liveTyres: {
      tread: effects.pickup.tread.slice(), dirt: effects.pickup.dirt.slice(),
      compound: playerTireName(),
    },
    replayCompound: null,
    localTelemetry: review ? null : { virtualWheel: virtualWheelEl.checked, unit: speedUnit.textContent },
    localSeat: review ? null : { ...seatErgo, calibrated: Boolean($("fixedCockpitFov")?.checked) },
    playing: true,
    timeSec: startTime,
    startTime,
    endTime,
    duration,
    rate: 1,
    crowdTimeSec: startTime,
    road: review || !raceReplayRec.roadPicture ? null : { at: aiRace.raceElapsedMs * 0.001, picture: raceReplayRec.roadPicture.slice() },
    roadAt: NaN,
    fromMenu, returnFocus,
    seat: cameraMode,
    carCount: Math.max(1, sampleCount),
    rivalMeta,
  };
  tvManualFocusIdx = null;
  tvFocusIdx = -1;
  tvFocusHoldSec = 0;
  tvPrevFocusStation = -1;
  cameraMode = "tv";
  document.body.dataset.cam = cameraMode;
  // Race review uses its own draw path and can follow a different car.
  // Release the live driver's panorama and wing feeds before the first cut.
  car.userData.renderMirrors?.(renderer, scene, 0, false);
  syncVirtualMirrorVisibility();
  resetBroadcastDirector();
  snapCamera = snapLens = true;
  rewindRaceWorld();
  document.body.classList.add("reviewing", "racing");
  if (!review) {
    document.body.classList.add("localReview");
    document.body.classList.toggle("localPedals", !!recording.motion);
    $("review").setAttribute("aria-label", "Race replay");
    showCar(true, true);
  }
  camera.clearViewOffset();
  $("replayName").textContent = review ? (review.practice ? "AI practice" : "Online review") : "Race replay";
  $("duration").textContent = "/ " + fmtMs(Math.round(duration * 1000));
  $("reviewRate").value = "1";
  $("reviewTurn").hidden = true;
  $("practiceTurn").hidden = true;
  $("raceRecording").hidden = true;
  $("takePhoto").hidden = true;
  $("replayGates").replaceChildren();
  if (reviewGhostEl) reviewGhostEl.hidden = true;
  if (reviewFocusEl) {
    reviewFocusEl.hidden = false;
    reviewFocusEl.textContent = "Auto Cam";
  }
  if (incident) {
    tvManualFocusIdx = tvFocusIdx = incident.focus;
    if (reviewFocusEl) reviewFocusEl.textContent = "Cam: " + (rivalMeta[incident.focus]?.code || "YOU");
    $("replayName").textContent = incident.lap > 0 ? "Lap " + incident.lap : "Race start";
    const marker = document.createElement("i");
    marker.className = "incident";
    marker.style.left = 100 * Math.max(0, Math.min(1, (incident.at - startTime) / duration)) + "%";
    $("replayGates").append(marker);
    const jump = $("reviewIncident");
    jump.hidden = false;
    jump.textContent = (incident.kind === "decision" ? "Decision " : "Incident ") + raceTime(incident.at);
    jump.title = "Jump to " + jump.textContent.toLowerCase() + " (J) · " + incident.description;
    jump.setAttribute("aria-label", jump.title);
  }
  $("review").hidden = false;
  syncOptions();
  syncRaceReplayTransport();
  if (!document.hidden) audio.start();
  if (review) {
    trackGroup.userData.setOnlineGrid(review.log.cars);
    document.body.classList.add("netReview");
    const view = raceReplayViewer;
    const ownSeat = review.log.seat;
    view.inspector = inspector(view, {
      rebuildReview,
      jump(time, play) {
        view.playing = play;
        view.timeSec = time;
        rewindRaceWorld();
        snapCamera = snapLens = true;
        syncRaceReplayTransport();
      },
      focus(i) {
        tvManualFocusIdx = tvFocusIdx = i;
        tvFocusHoldSec = 0;
        snapCamera = snapLens = true;
        if (reviewFocusEl) reviewFocusEl.textContent = i < 0 ? gridLabel(ownSeat, review.practice) : rivalMeta[i].code;
      },
      close: exitRaceReplay,
    });
    setStatus("");
    return true;
  }
  setStatus(incident?.description ?? `Race replay. Tab: next car. ${input.bindings.label("camera") || "C"}: camera`);
}

function exitRaceReplay() {
  if (!raceReplayViewer) return;
  const { fromMenu, returnFocus, seat, inspector: panel, rivalMeta, liveTyres, road } = raceReplayViewer;
  if (road) { raceReplayRec.roadPicture.set(road.picture); track.trackEvoTex.needsUpdate = true; }
  if (panel) {
    trackGroup.userData.setOnlineGrid(netField?.world.sims.length ?? 0);
    document.body.classList.remove("netReview");
    panel.hide();
    showCar(true, true);
    hideFleet(rivalMeta);
    if (netField) for (const { mesh } of netField.rows) {
      if (mesh.userData.tagSprite) mesh.userData.tagSprite.visible = false;
    }
    for (const patch of aiContactPatches) patch.setVisible(false);
  }
  $("saveClip").hidden = !clip.able;
  raceReplayViewer = null;
  if (!panel) {
    document.body.classList.remove("localReview", "localPedals");
    $("review").setAttribute("aria-label", "Lap replay");
    $("reviewIncident").hidden = $("reviewBrake").hidden = true;
    $("replayGates").replaceChildren();
  }
  $("review").hidden = true;
  $("reviewTurn").hidden = false;
  $("practiceTurn").hidden = !aids;
  $("raceRecording").hidden = false;
  $("takePhoto").hidden = false;
  if (reviewFocusEl) reviewFocusEl.hidden = true;
  if (tvCamPillEl) tvCamPillEl.hidden = true;
  _lastTvCamLabel = "";
  tvManualFocusIdx = null;
  tvFocusIdx = -1;
  tvFocusHoldSec = 0;
  document.body.classList.remove("reviewing", "cleanView");
  document.body.classList.toggle("racing", started);
  cameraMode = seat;
  document.body.dataset.cam = cameraMode;
  for (const c of aiRace.cars) if (c.wreck === 3 && c.mesh) c.mesh.visible = false; // taken away since
  audio.updateRivals?.(null);
  snapCamera = snapLens = true;
  resetBroadcastDirector();
  destruction.reset();
  forgetMovedObjects();
  resetCrowd();
  showLiveBreakage();
  _raceDentNext = 0;
  if (!panel) showRaceDents(Infinity);
  effects.pickup.tread.set(liveTyres.tread);
  effects.pickup.dirt.set(liveTyres.dirt);
  for (let i = 0; i < wheelMeshes.length; ++i) {
    const ud = wheelMeshes[i].userData;
    ud.setCompound?.(liveTyres.compound);
    ud.setTireDirt?.(liveTyres.dirt[i]);
    ud.setTireMarbles?.(liveTyres.tread[i]);
  }
  syncVirtualMirrorVisibility();
  syncOptions();
  if (panel) {
    online.resume();
  } else if (fromMenu) {
    holdSession();
    menu.showModal();
    if (menu.contains(returnFocus)) returnFocus.focus();
  } else {
    releaseSession();
  }
}

watchRaceReplayEl?.addEventListener("click", () => openRaceReplay());
$("reviewIncident").addEventListener("click", () => {
  const view = raceReplayViewer;
  if (!view?.incident) return;
  view.playing = false;
  view.timeSec = Math.max(view.startTime, Math.min(view.endTime, view.incident.at));
  rewindRaceWorld();
  snapCamera = snapLens = true;
  syncRaceReplayTransport();
});
function toggleRaceReplay(restartAtEnd = !raceReplayViewer.review) {
  if (restartAtEnd && raceReplayViewer.timeSec >= raceReplayViewer.endTime - 0.02) {
    raceReplayViewer.timeSec = raceReplayViewer.startTime;
    rewindRaceWorld();
    snapCamera = snapLens = true;
  }
  raceReplayViewer.playing = !raceReplayViewer.playing;
  syncRaceReplayTransport();
}
// Intercept review transport controls cleanly when multi-car Race Replay is active
$("playRecording")?.addEventListener("click", (e) => {
  if (!raceReplayViewer) return;
  e.stopImmediatePropagation();
  toggleRaceReplay(true);
}, true);
$("stepBack")?.addEventListener("click", (e) => {
  if (!raceReplayViewer) return;
  e.stopImmediatePropagation();
  raceReplayViewer.playing = false;
  raceReplayViewer.timeSec = Math.max(raceReplayViewer.startTime, raceReplayViewer.timeSec - 1 / 30);
  rewindRaceWorld();
  syncRaceReplayTransport();
}, true);
$("stepFwd")?.addEventListener("click", (e) => {
  if (!raceReplayViewer) return;
  e.stopImmediatePropagation();
  raceReplayViewer.playing = false;
  raceReplayViewer.timeSec = Math.min(raceReplayViewer.endTime, raceReplayViewer.timeSec + 1 / 30);
  syncRaceReplayTransport();
}, true);
$("reviewRate")?.addEventListener("change", (e) => {
  if (!raceReplayViewer) return;
  e.stopImmediatePropagation();
  raceReplayViewer.rate = Number(e.target.value) || 1;
}, true);
$("replaySeek")?.addEventListener("input", (e) => {
  if (!raceReplayViewer) return;
  e.stopImmediatePropagation();
  const val = Number(e.target.value) || 0;
  raceReplayViewer.timeSec = Math.max(raceReplayViewer.startTime, Math.min(raceReplayViewer.endTime, raceReplayViewer.startTime + val / 30));
  rewindRaceWorld();
  snapCamera = snapLens = true;
  syncRaceReplayTransport();
}, true);
$("leaveReview")?.addEventListener("click", (e) => {
  if (!raceReplayViewer) return;
  e.stopImmediatePropagation();
  exitRaceReplay();
}, true);

$("cancelReplay").onclick = () => preparing?.abort();
$("preparing").addEventListener("cancel", e => { e.preventDefault(); preparing?.abort(); });
let freeRun = false; // laps that are timed but never kept or sent
let offTrackAt = [];  // where the road was left, as shares of the lap
let guideJob = null;
/** Drives the guide lap in its worker while the start screen is up. Nothing depends on it. */
function ensureGuide() {
  // A saved time trial may be on a different setup. Draw the stock
  // guide for a test even if the driver has a personal recording.
  if (guideRecording || guideJob || !aids || (!balanceTest && pace.best) || houseGhost) return;
  guideJob = new AbortController();
  prepareRecording({ source: "guide", module: Sim.module, trackBuffer: trackBuf, practice: true, wet, best: null, log: null }, () => {}, guideJob.signal)
    .then((rec) => { guideRecording ??= rec; if (started && !frozen) drawLine(); }, () => {})
    .finally(() => { guideJob = null; });
}
async function watch(source, start = 0, { pick = false, pinned = -1, rival = null } = {}) {
  if (viewer || preparing || config.open || warming) return;
  if (!warmed) await warmUp();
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
      log = await fetchReplay(rival.entry.pubkey.slice(0, 16), trackHashHex, rival.entry.ms, eventKey);
      signal.throwIfAborted();
      $("preparingTitle").textContent = "Preparing replay";
    }
    const guideMode = source === "guide";
    const best = source === "best" && pace.best ? {
      ticks:pace.best.ticks, lapTicks:pace.best.lapTicks, finalHash:pace.best.finalHash, setup:pace.best.setup,
    } : null;
    const recording = (guideMode && guideRecording) || await prepareRecording({
      source: source === "rival" ? "last" : source,
      module: Sim.module, trackBuffer: trackBuf, practice: true, wet, best,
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
    takeBackCar(); // so the replay does not take the camera of the abandoned car for the driver's choice
    _liveCar = crumple.save();
    viewer = { recording, title, fromMenu, seat: cameraMode, rival: rivalMeta };
    // Start replays in FOM Broadcast TV mode for dramatic telemetry-linked review (restores viewer.seat on exit)
    cameraMode = "tv";
    resetBroadcastDirector();
    snapCamera = snapLens = true;
    $("preparing").close();
    if (fromMenu) menu.close();
    document.body.classList.add("reviewing", "racing");
    document.body.classList.toggle("show-telem", telemetry.visible);
    document.body.classList.toggle("tel-open", telemetry.visible);
    $("reviewTelemetry")?.setAttribute("aria-pressed", String(telemetry.visible));
    replayGhostOn = false;
    replayGhostRef = resolveReplayGhostRef();
    replayGhostPrev = replayGhostCurr = null;
    replayGhostTick = 0;
    if (reviewGhostEl) {
      reviewGhostEl.hidden = !replayGhostRef;
      reviewGhostEl.setAttribute("aria-pressed", "false");
    }
    if (reviewFocusEl) reviewFocusEl.hidden = true;
    camera.clearViewOffset();
    controls.open(recording, title, start, pinned);
    syncVirtualMirrorVisibility();
    syncOptions();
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
  if (drill?.mark) return resumeFreeRun();
  if (drill && !preparing) startCorner(cornerPractice(guide, drill.recording, drill.number % guide.turns.length));
};
$("watchGuide").hidden = $("pickTurn").hidden = !localServer; // the Practice page has both for everybody
$("studyCircuit").onclick = $("watchGuide").onclick = () => watch("guide");
$("watchBest").onclick = $("watchRecord").onclick = () => watch("best");
$("watchLast").onclick = () => watch("last");
$("exportMotec").onclick = async ({ currentTarget: button }) => {
  const log = lastLog, name = button.textContent, circuit = $("trackName").textContent.trim();
  if (!log || button.disabled) return;
  button.disabled = true;
  button.textContent = "Driving the lap again…";
  try {
    const bytes = await motecLap({ module: Sim.module, trackBuffer: trackBuf, practice: true, wet, log, facts: {
      vehicle: "AR-01", venue: circuit, session: wet ? "Time trial, wet" : "Time trial", comment: "Apex lap, driven again by the referee's physics", date: new Date(),
    } });
    const a = document.createElement("a"), url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    a.href = url;
    a.download = `apex-${trackHashHex.slice(0, 8)}${trialFilename()}.ld`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    button.textContent = name;
  } catch {
    button.textContent = "This lap could not be saved";
    setTimeout(() => { button.textContent = name; }, 4000);
  } finally { button.disabled = false; }
};

// Dedicated practice sessions never submit, save a PB or change sector records.
$("practiceTurn").hidden = !aids;
$("practiceTurn").onclick = () => {
  if (!viewer || !aids) return;
  const index = Number($("practiceTurn").dataset.turn);
  startCorner(cornerPractice(guide, viewer.recording, index));
};

async function practiceCornerByIndex(turnIdx) {
  if (preparing || !aids || warming) return;
  if (!warmed) await warmUp();
  const idx = Math.max(0, Math.min(guide.turns.length - 1, turnIdx | 0));
  if (guideRecording) {
    return startCorner(cornerPractice(guide, guideRecording, idx));
  }
  const task = preparing = new AbortController();
  const fromMenu = menu.open;
  holdSession();
  $("preparingTitle").textContent = "Driving guide lap";
  $("replayProgress").value = 0;
  $("preparing").showModal();
  try {
    const rec = await prepareRecording({
      source: "guide",
      module: Sim.module, trackBuffer: trackBuf, practice: true, wet, best: null, log: null,
    }, progress => {
      if (progress >= 0.5) $("preparingTitle").textContent = "Checking replay";
      $("replayProgress").value = progress;
    }, task.signal);
    task.signal.throwIfAborted();
    guideRecording = rec;
    $("preparing").close();
    preparing = null;
    if (fromMenu) menu.close();
    await startCorner(cornerPractice(guide, rec, idx));
  } catch (err) {
    if (!task.signal.aborted) {
      if (fromMenu) $("response").textContent = err.message;
      else setStatus(err.message, "bad");
    }
    preparing = null;
    $("preparing").close();
    if (!fromMenu) releaseSession();
  }
}

// Save only a clean input prefix. No online, race or timed session enters here.
function pointsAvailable() {
  return aids && canPractiseHere({
    started, free: freeRun, ranked: rankThisRun, online: !!online?.race,
    race: isLiveAiRace(), qualifying: qualifyingForRace, setupTest: !!balanceTest,
    replay: !!viewer || !!raceReplayViewer, otherDrill: !!drill && !drill.mark,
  });
}

function pointKey(action) {
  const device = input.device === "pad" ? "pad" : "keyboard";
  return input.device === "touch" ? "" : input.bindings.label(action, { device }) || "";
}

function syncPointPanel(error = "") {
  const panel = $("pointPanel");
  panel.hidden = !pointsAvailable();
  if (panel.hidden) return;
  $("markPoint").hidden = !!drill;
  $("runPoint").hidden = !practicePoint || !!drill;
  $("exitPoint").hidden = !drill;
  for (const [id, label] of [["markPoint", practicePoint ? "Replace point" : "Save point"], ["runPoint", "Return to point"]]) {
    const key = pointKey(id);
    $(id).textContent = label + (key ? " · " + key : "");
  }
  if (!practicePoint) {
    $("pointNote").textContent = error || "Save your speed and car state on the approach to a turn.";
    return;
  }
  const mph = speedUnit.textContent === "mph";
  const speed = Math.round(practicePoint.mark.speed * (mph ? 2.236936 : 3.6));
  $("pointNote").textContent = error || "Turn " + practicePoint.number + " · " + speed + (mph ? " mph" : " km/h") +
    " · " + fmtMs(practicePoint.start * DT_MS) + " into the lap";
}

function pointAction(id) {
  if (preparing || !pointsAvailable() || config.open || photo.active || graphicsLost || document.hidden) return;
  if (id === "runPoint" && practicePoint) {
    if (input.calibrating || pitMfdOpen) return;
    return startCorner(practicePoint);
  }
  let text;
  if (id === "runPoint") text = "Save a practice point before returning.";
  else if (drill) text = "Return to free running to save a different point.";
  else if (frozen || invalid || carGivenUp || lapLimits || rescueTouched || pointBlocked || lastOffTrack ||
      after.out.cut || after.out.end || sim.partFlags?.() || sim.damage(0) > 0) {
    text = "Restart the lap to save a clean approach." + (practicePoint ? " Your previous point is still available." : "");
  } else if (countdownMs > 0 || pitMgr.onPitAsphalt || pitMgr.state !== "track" || input.calibrating) {
    text = "Save while driving outside the pits.";
  } else {
    try {
      practicePoint = markApproach(guide, track, sim, ticks, runCar, curr);
      if (menu.open) return syncPointPanel();
      const key = pointKey("runPoint");
      tellWheel("mark", "TURN " + practicePoint.number, "SAVED", "on");
      setStatus("Turn " + practicePoint.number + " saved · " + (key ? key + " to return" : "Return from pause"), "ok");
      return;
    } catch (error) { text = error.message; }
  }
  if (menu.open) syncPointPanel(text);
  else setStatus(text, "warn");
}

function resumeFreeRun() {
  if (!drill?.mark || !pointsAvailable() || preparing) return;
  safeReset({ countdownMs: 3000 });
}

$("markPoint").onclick = () => pointAction("markPoint");
$("runPoint").onclick = () => pointAction("runPoint");
$("exitPoint").onclick = resumeFreeRun;

async function startCorner(exercise) {
  if (!aids || preparing) return;
  if (exercise.mark && (!pointsAvailable() || practicePoint !== exercise)) return;
  const task = preparing = new AbortController();
  if (viewer) viewer.recording.tape.playing = false;
  const paused = menu.open;
  holdSession();
  let installing = false;
  $("preparingTitle").textContent = "Setting up turn " + exercise.number;
  $("replayProgress").value = 0;
  $("preparing").showModal();
  try {
    const warmed = await prepareCorner(
      track,
      exercise,
      task.signal,
      p => { $("replayProgress").value = p; },
      ambience.userData.worldColliders,
    );
    task.signal.throwIfAborted();
    if (exercise.mark) {
      if (!pointsAvailable() || practicePoint !== exercise) throw new Error("Practice session changed.");
      verifyApproach(exercise, warmed, track);
    }
    if (viewer) {
      cameraMode = viewer.seat;
      viewer = null;
      telemetry.closeReplay();
      controls.hide();
      clip.stop();
      document.body.classList.remove("reviewing");
    }
    if (turnsDialog.open) turnsDialog.close();
    if (exercise.recording === guideRecording) exercise.best = turnRecords.best[exercise.number-1];
    leaveBalanceTest();
    installing = !!exercise.mark;
    sim = warmed;
    input.attachSim(sim);
    boardView(false);
    await resetRun({ countdownMs: 3000, exercise });
    verifyApproach(exercise, sim, track, curr);
    installing = false;
    $("preparing").close();
    releaseSession();
    syncOptions();
    if (document.hidden || !document.hasFocus()) showMenu();
  } catch (error) {
    if (installing) {
      // A post-reset mismatch cannot be resumed, even from a paused retry.
      practicePoint = null;
      holdSession();
      await resetRun({ countdownMs: 3000 });
      $("preparing").close();
      showMenu("Practice point unavailable", "A fresh practice lap is ready. Save a new point.");
      return;
    }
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
  if (online?.race) return;
  if (drill) startCorner(drill);
  else if (freeRun) safeReset({ countdownMs: 900, trial: balanceTest });
  else if (isLiveAiRace()) startAIRace({ qualifyingLapMs: lastQualifyingLapMs }).catch(() => safeReset());
  else if (isQualifyingTower()) {
    safeReset().then(startAIQualifying);
  } else safeReset();
}

function endCorner(result) {
  frozen = true;
  ffb?.neutral();
  primeCornerRetry(drill);
  const clean = result === "Complete";
  const target = drill.mark ? drill.best : drill.finish - drill.start;
  const time = ticks.length;
  drill.attempts++;
  const improvement = clean && (drill.best === null || time < drill.best);
  if (improvement) {
    drill.best = time;
    if (drill.recording === guideRecording) turnRecords.record(drill.number-1, time);
  }
  const clock = t => fmtMs(Math.round(t * DT_MS));
  showMenu("Turn " + drill.number + (clean ? " complete" : " · Retry"),
    clean ? `Practice only. ${pressReset()} to repeat the same approach.` : result + ". " + pressReset() + " to retry.");
  const times = document.createElement("div");
  times.className = "turnTimes";
  function addTime(label, value, tone = "") {
    const group = document.createElement("div");
    const caption = document.createElement("span"), amount = document.createElement("strong");
    caption.textContent = label;
    amount.textContent = value;
    if (tone) amount.className = tone;
    group.append(caption, amount);
    times.append(group);
  }
  addTime("Attempt " + drill.attempts, clean ? clock(time) : "No time");
  if (target != null) {
    addTime(drill.mark ? "Previous best" : "Reference", clock(target));
    if (clean) {
      // Use the displayed milliseconds. A tick can land exactly on half a ms.
    const delta = (Math.round(time * DT_MS) - Math.round(target * DT_MS)) / 1000;
      addTime("Difference", delta === 0 ? "Even" : (delta > 0 ? "+" : "−") + Math.abs(delta).toFixed(3) + " s",
        delta === 0 ? "" : delta < 0 ? "faster" : "slower");
    }
  }
  $("result").append(times);
  cornerDebrief(drill, speedUnit.textContent);
  if (improvement) drill.bestBrakes = drill.brakes;
  const note = document.createElement("p");
  if (drill.mark) {
    note.textContent = clean && target == null ? "First clean run. Retry to compare your speed at each gate."
      : improvement ? "New best from this point." : clean ? "Same starting point and car state."
      : "Only clean runs count toward your best from this point.";
    if (improvement) for (const gate of drill.gates) gate.speed = gate.actual;
  } else {
    note.textContent = "Best " + (drill.best ? clock(drill.best) : "—") + (improvement ? " · New best" : "");
    if (improvement) screens.turn();
  }
  $("result").append(note);
  $("advanceTurn").hidden = !drill.mark && (!clean || guide.turns.length < 2);
  $("advanceTurn").textContent = drill.mark ? "Free running" : "Practise T" + (drill.number % guide.turns.length + 1);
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
  finishDetection("Your wheel setup is cleared. Detect steering and pedals again.");
});
const updateBrakePreview = setupBrakePreview($("brakePreview"));
const range = $("wheelRange"), carLock = $("carLock");
range.value = String(input.steerSettings.range);
carLock.value = input.steerSettings.classicLock ? "classic" : "car";
function explainRange() {
  const s = input.steerSettings;
  $("rangeHint").textContent = s.range ? wheelLockDeg(s) + "° each way" : "Uses steering strength";
  $("lockRow").hidden = s.range <= 2 * RIM_LOCK_DEG;
}
explainRange();
range.onchange = () => {
  input.setSteerSettings({ range: Number(range.value) });
  explainRange();
};
carLock.onchange = () => {
  input.setSteerSettings({ classicLock: carLock.value === "classic" });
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
  if (keys) {
    ffb?.stopHighRatePump?.();
    ffb?.release();
  } else {
    syncFfbHighRatePump();
  }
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
  ["kbBrakes", "brakes"],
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
    input.levelButtons?.show();
    syncKbAssistDisabled();
  });
}
syncKbAssistDisabled();

// Controller assists
const padAssistPairs = [
  ["padTraction", "traction"],
  ["padAbs", "abs"],
  ["padStability", "stability"],
  ["padBrakes", "brakes"],
];
for (const [id, key] of padAssistPairs) {
  const el = $(id);
  if (!el) continue;
  el.checked = Boolean(input.padAssist?.[key]);
  el.addEventListener("change", () => {
    input.setPadAssist?.({ [key]: el.checked });
    input.levelButtons?.show();
  });
}

if ($("postFx")) {
  $("postFx").checked = postFxEnabled;
  $("postFx").addEventListener("change", async () => {
    const on = $("postFx").checked;
    storageSet("sttr-postfx", String(on));
    // Each way of drawing has its own shaders. The picture stays as it is until they are built
    if (on !== postFxEnabled) await buildShaders(undefined, on && postFx.enabled).catch(() => {});
    if ($("postFx").checked !== on) return; // changed back meanwhile
    postFxEnabled = on;
    setStatus(on ? "Light effects on" : "Light effects off");
  });
}

graphics = graphicsControls(renderer, postFx, {
  automatic: () => !ownPicture(), apply: setPictureQuality, people: setPeopleDetail,
  size: () => `${Math.floor(innerWidth * dotsPerPixel())}x${Math.floor(innerHeight * dotsPerPixel())}`,
  finer(times) { if (times !== fineness) { fineness = times; resize(); } },
});
if (!ownPicture() && graphics.fine > 1) { fineness = graphics.fine; resize(); }
if (!ownPicture()) setPictureQuality(graphics.level);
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
  link.download = "apex-rack-" + trackHashHex.slice(0,8) + (trialFilename() || (wet ? "-wet" : "-dry")) + ".csv";
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
};

// FFB UI (WebHID multi-vendor Direct Drive: Fanatec, Moza, Simagic, Logitech, Thrustmaster, USB PID)
navigator.hid?.addEventListener?.("disconnect", event => {
  if (dualSense && dualSense.device === event.device) {
    const lostDs = dualSense;
    dualSense = null;
    lostDs.disconnect?.().catch(() => {});
    if ($("dualSenseConnect")) $("dualSenseConnect").textContent = "Connect DualSense";
    if ($("dualSenseMsg")) $("dualSenseMsg").textContent = "DualSense disconnected";
  }
  if (!ffb || ffb.device !== event.device) return;
  const lost = ffb;
  ffb = null;
  lost.stop();
  $("mFfb").value = 0;
  $("ffbConnect").textContent = "Connect DD wheel";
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
      $("ffbConnect").textContent = "Connect DD wheel";
      $("ffbMsg").textContent = "Disconnected";
      return;
    }
    ffb = await FanatecFFB.connect();
    syncForceSettings();
    syncFfbHighRatePump();
    // Same open connection also feeds the input binder (raw HID axes).
    await registerHidDevice(ffb.device, { allowMock: practice });
    $("ffbConnect").textContent = "Disconnect wheel";
    const protoTag = ffb.protocol ? ` (${String(ffb.protocol).toUpperCase()})` : "";
    $("ffbMsg").textContent = `${ffb.device.productName || "Direct Drive base"}${protoTag} connected. Check steering under Controller & wheel.`;
  } catch (err) {
    await ffb?.stop();
    ffb = null;
    $("ffbMsg").textContent = `Force feedback: ${err.message}`;
  } finally {
    syncKeyboardMode();
  }
});
// Opt-in PS5 DualSense WebHID Adaptive Triggers & RGB Lightbar
if ($("dualSenseRow") && DualSenseHaptics.supported()) {
  $("dualSenseRow").hidden = false;
  $("dualSenseConnect")?.addEventListener("click", async () => {
    const btn = $("dualSenseConnect");
    const msg = $("dualSenseMsg");
    if (btn) btn.disabled = true;
    try {
      if (dualSense) {
        await dualSense.disconnect();
        dualSense = null;
        if (btn) btn.textContent = "Connect DualSense";
        if (msg) msg.textContent = "Disconnected";
        return;
      }
      dualSense = await DualSenseHaptics.connect();
      const hPct = $("hapticsGain") ? Math.max(0, Math.min(100, Number($("hapticsGain").value) || 0)) : 100;
      dualSense.setIntensity(hPct / 100);
      if (btn) btn.textContent = "Disconnect DualSense";
      if (msg) msg.textContent = `${dualSense.device?.productName || "DualSense"} active (${dualSense.transport.toUpperCase()})`;
    } catch (err) {
      await dualSense?.disconnect?.().catch(() => {});
      dualSense = null;
      if (msg) msg.textContent = `DualSense: ${err.message}`;
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}
const FFB_KEY = "sttr-ffb-v1";
function loadForceSettings() {
  let saved = null;
  try { saved = JSON.parse(storageGet(FFB_KEY)); } catch {}
  const gain = Number.isFinite(saved?.gain) && saved.gain >= 0 && saved.gain <= 1.5 ? saved.gain : 0.3;
  const maxNm = Number.isFinite(saved?.maxNm) && saved.maxNm >= 5 && saved.maxNm <= 50 ? Math.round(saved.maxNm * 10) / 10 : 18;
  const invert = typeof saved?.invert === "boolean" ? saved.invert : false;
  const minForce = Number.isFinite(saved?.minForce) ? Math.max(0, Math.min(20, Math.round(saved.minForce))) : 0;
  const damping = Number.isFinite(saved?.damping) ? Math.max(0, Math.min(200, Math.round(saved.damping))) : 100;
  const gyro = Number.isFinite(saved?.gyro) ? Math.max(0, Math.min(200, Math.round(saved.gyro))) : 100;
  const hapticsPct = Number.isFinite(saved?.hapticsPct) ? Math.max(0, Math.min(100, Math.round(saved.hapticsPct))) : 100;
  $("ffbGain").value = String(gain);
  $("ffbScale").value = String(maxNm);
  $("ffbInvert").checked = invert;
  $("ffbPure").checked = saved?.pureRack === true;
  if ($("ffbMinForce")) $("ffbMinForce").value = String(minForce);
  if ($("ffbDamping")) $("ffbDamping").value = String(damping);
  if ($("ffbGyro")) $("ffbGyro").value = String(gyro);
  if ($("hapticsGain")) $("hapticsGain").value = String(hapticsPct);
}
function syncForceSettings(persist = true) {
  const rawGain = Number($("ffbGain").value);
  const rawMax = Number($("ffbScale").value);
  const gain = Number.isFinite(rawGain) ? Math.max(0, Math.min(1.5, rawGain)) : 0.3;
  const maxNm = Number.isFinite(rawMax) ? Math.max(5, Math.min(50, Math.round(rawMax * 10) / 10)) : 18;
  const invert = $("ffbInvert").checked;
  const pureRack = $("ffbPure").checked;
  $("ffbGyro").disabled = pureRack;
  const minForce = $("ffbMinForce") ? Math.max(0, Math.min(20, Number($("ffbMinForce").value) || 0)) : 0;
  const damping = $("ffbDamping") ? Math.max(0, Math.min(200, Number($("ffbDamping").value) || 0)) : 100;
  const gyro = $("ffbGyro") ? Math.max(0, Math.min(200, Number($("ffbGyro").value) || 0)) : 100;
  const hapticsPct = $("hapticsGain") ? Math.max(0, Math.min(100, Number($("hapticsGain").value) || 0)) : 100;
  $("gainPct").value = Math.round(100 * gain) + "%";
  $("scaleNm").value = `${Number.isInteger(maxNm) ? maxNm : maxNm.toFixed(1)} N·m`;
  if ($("ffbMinForceVal")) $("ffbMinForceVal").value = minForce + "%";
  if ($("ffbDampingVal")) $("ffbDampingVal").value = damping + "%";
  if ($("ffbGyroVal")) $("ffbGyroVal").value = pureRack ? "Off" : gyro + "%";
  if ($("hapticsGainVal")) $("hapticsGainVal").value = hapticsPct + "%";
  haptics.setIntensity?.(hapticsPct / 100);
  dualSense?.setIntensity?.(hapticsPct / 100);
  if (persist) storageSet(FFB_KEY, JSON.stringify({ gain, maxNm, invert, minForce, damping, gyro, pureRack, hapticsPct }));
  if (!ffb) return;
  ffb.gain = gain;
  ffb.maxNm = maxNm;
  ffb.invert = invert;
  ffb.minForce = minForce / 100;
  ffb.dampingGain = damping / 100;
  ffb.gyroGain = gyro / 100;
  ffb.pureRack = pureRack;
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
$("ffbAutoBtn").addEventListener("click", () => {
  if (balanceTest) return;
  const scale = $("ffbScale");
  const current = Number(scale.value);
  const estimate = rackTrace.computeAutoFfbMaxNm(current, Number($("ffbGain").value));
  if (!Number.isFinite(estimate)) {
    const msg = "Drive a few clean turns both ways above 54 km/h.";
    $("ffbMsg").textContent = msg;
    setStatus(msg, "warn");
    return;
  }
  if (estimate > current) {
    scale.value = String(estimate);
    syncForceSettings(true);
  }
  const msg = estimate > current
    ? `Scale raised to ${estimate.toFixed(1)} N·m. Strength unchanged.`
    : `Scale kept at ${current.toFixed(1)} N·m.`;
  $("ffbMsg").textContent = msg;
  setStatus(msg, "ok");
});
$("ffbGain").addEventListener("input", () => syncForceSettings());
$("ffbScale").addEventListener("input", () => syncForceSettings());
$("ffbInvert").addEventListener("change", () => syncForceSettings());
$("ffbPure").addEventListener("change", () => syncForceSettings());
$("ffbMinForce")?.addEventListener("input", () => syncForceSettings());
$("ffbDamping")?.addEventListener("input", () => syncForceSettings());
$("ffbGyro")?.addEventListener("input", () => syncForceSettings());
$("hapticsGain")?.addEventListener("input", () => syncForceSettings());

// ---------------------------------------------------------------- leaderboard
// The whole list stays in memory; next-goal.js draws it, session.js decides what goes with it.
let boardEntries = [];
let boardShown = { from: 0, entries: boardEntries }; // the page that is open: a hundred drivers, the first hundred as a rule
const boardFeed = new BoardFeed(eventKey, {
  live: async fresh => {
    const data = await fetchLeaderboardPayload({ fresh, track: trackHashHex });
    rotation.see(data);
    return data;
  },
});
$("boardLive").onclick = () => refreshBoard(true);
async function raceChallenge(prefix) {
  setStatus("Finding the lap…");
  await refreshBoard(true);
  if (started || online?.open || online?.race) return;
  const index = boardEntries.findIndex(row => row.pubkey.startsWith(prefix));
  if (index >= 0) return raceReplay(boardEntries[index], index + 1);
  setStatus("That lap is unavailable. You can still drive.", "warn");
}
let medalTargets = null; // { gold, silver, bronze } ms: fixed for the circuit, or from the leader where there are no house laps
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

syncArmedBoardRow = () => {
  for (const li of $("entries").querySelectorAll("li[data-i]")) {
    const entry = boardShown.entries[Number(li.dataset.i)];
    li.classList.toggle("armed", Boolean(entry && sessionGhost && sessionGhostPubkey && entry.pubkey === sessionGhostPubkey));
  }
};

/** The house laps the way the page wants them: medal times, and the laps by their medal. */
const boardHouse = () => house && { author: house.author, gold: house.gold, silver: house.silver, bronze: house.bronze,
  laps: Object.fromEntries(house.laps.map((lap) => [lap.medal, lap])) };

let boardWait;
function boardPosted() {
  boardFeed.posted();
  if (!$("board").hidden) void refreshBoard(true);
}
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
      ? "Complete a clean lap to save a ghost."
      : "Records are saved locally in this browser.";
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
  if (pastCircuit) {
    const medals = { gold: "Gold", silver: "Silver", bronze: "Bronze" };
    $("board").querySelector(".caps").textContent = pastCircuit.own ? "Your times" : "Final standings";
    resetEl.textContent = pastCircuit.note;
    if (pastCircuit.own) pastCircuit.standings = pace.bestMs ? [{ rank: 1, ms: pace.bestMs, medal: null }] : [];
    $("entries").replaceChildren(...pastCircuit.standings.map((s) => {
      const row = document.createElement("li");
      for (const [cls, text] of [["rank", s.rank], ["driver", medals[s.medal] ?? ""], ["t", fmtMs(s.ms)]]) {
        const cell = document.createElement("span");
        cell.className = cls;
        cell.textContent = text;
        row.append(cell);
      }
      return row;
    }));
    medalTargets = pastCircuit.sameCar ? pastCircuit.times : null;
    return;
  }
  clearTimeout(boardWait);
  $("boardLive").disabled = $("boardRetry").disabled = true;
  const payload = await boardFeed.read(fresh);
  const { entries, offline, snapshot, stale, generatedAtMs } = payload, total = Math.max(payload.total ?? 0, entries.length);
  boardEntries = entries;
  boardShown = { from: 0, entries };
  if (!offline && !snapshot) {
    serverRotationSeed = payload.rotation?.seed ?? null;
    updateResetLabel();
  }
  if (myKeyHex === null) myKeyHex = await myPubkeyHex().catch(() => null);
  // Stale results are never used by the referee for validation or a claim.
  const ownAt = placeIn(entries, myKeyHex, total);
  screens.board({ entries, total, ownAt, view: null, page: 1, house: boardHouse(), ownKey: myKeyHex, bestMs, offline: !!offline });
  // Beyond the first hundred, or level with its last, only the referee knows the place
  if (!ownAt && myKeyHex && total > entries.length && !offline && !snapshot) {
    lapApi.fetchPlace(myKeyHex.slice(0, 16)).then(({ event, place }) => {
      if (place && event === eventKey && boardEntries === entries) screens.board({ ownAt: place });
    }).catch(() => { /* the standings are there without it */ });
  }
  const stamp = generatedAtMs ? new Date(generatedAtMs).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : "";
  boardNote.textContent = offline ? (stamp ? "Last available times · " + stamp : "")
    : snapshot || stale ? "Snapshot · " + stamp : "";
  $("boardLive").hidden = !!offline;
  $("boardLive").textContent = payload.empty ? "Show live times" : "Refresh times";
  const remaining = boardFeed.nextRead - Date.now();
  const ready = () => { $("boardLive").disabled = $("boardRetry").disabled = false; };
  if (remaining > 0) boardWait = setTimeout(ready, remaining);
  else ready();
  const p1 = entries[0]?.ms;
  medalTargets = house ?? (p1
    ? { gold: Math.round(p1 * 1.02), silver: Math.round(p1 * 1.08), bronze: Math.round(p1 * 1.20) }
    : null);
  syncUnclaimedUi();
  _infoBoardState.boardEntries = entries;
  ambience?.userData?.updateInfoBoards?.(_infoBoardState, true);
}
/** Another hundred drivers. Everything else goes on with the first hundred: the next rival, the ghost, the info boards. */
async function openBoardPage(page) {
  const bar = $("boardBar"), first = boardEntries;
  bar.inert = true;
  try {
    if (page > 1) {
      const data = await fetchLeaderboardPayload({ track: trackHashHex, page });
      rotation.see(data);
      if (!boardFeed.valid(data)) throw new Error("Different event");
      if (boardEntries !== first) return; // refreshed meanwhile
      if (!data.entries.length) return refreshBoard(true); // fewer drivers than the first page said
      boardShown = { from: (page - 1) * 100, entries: data.entries };
      screens.board({ view: boardShown, page, total: data.total });
    } else {
      boardShown = { from: 0, entries: boardEntries };
      screens.board({ view: null, page: 1 });
    }
    $("entries").scrollTop = $("board").scrollTop = 0;
  } catch { boardNote.textContent = "These drivers could not be loaded. Try again."; }
  finally { bar.inert = false; }
}
// Row races that ghost; secondary Watch button opens it in the replay viewer.
$("entries").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-i]");
  if (!li) return;
  const idx = Number(li.dataset.i), entry = boardShown.entries[idx], rank = boardShown.from + idx + 1;
  if (!entry) return;
  audio.start();
  if (!e.target.closest("button.watchEntry")) screens.picked(true);
  if (e.target.closest("button.watchEntry")) {
    watch("rival", 0, { rival: { entry, rank } });
  } else {
    raceReplay(entry, rank);
  }
});

// Sector small multiples + live 9–12 TV mini-sectors (3–4 sub-splits per sector)
const sectorCount = track.checkpoints.length + 1;
const MINI_PER_SECTOR = sectorCount <= 3 ? 4 : 3;
const totalMiniCount = sectorCount * MINI_PER_SECTOR;
const MINI_SECT_KEY = `${SECT_KEY}-mini-${MINI_PER_SECTOR}`;
const miniBoundaries = new Float32Array(totalMiniCount);
{
  let mIdx = 0;
  for (let i = 0; i < sectorCount; i++) {
    const sStart = (track.checkpoints[i - 1] ?? 0) / track.S;
    const sEnd = (track.checkpoints[i] ?? track.S) / track.S;
    for (let k = 1; k <= MINI_PER_SECTOR; k++) {
      miniBoundaries[mIdx++] = sStart + ((sEnd - sStart) * k) / MINI_PER_SECTOR;
    }
  }
  miniBoundaries[totalMiniCount - 1] = 1.0;
}
let sectorBests = [];
try {
  const saved = JSON.parse(storageGet(SECT_KEY) ?? "[]");
  if (Array.isArray(saved) && saved.length === sectorCount &&
      saved.every(t => Number.isInteger(t) && t > 0 && t < pace.limit)) sectorBests = saved;
} catch { /* Ignore corrupt and pre-fix sector records. */ }
let miniSectorBests = new Array(totalMiniCount).fill(0);
try {
  const savedMini = JSON.parse(storageGet(MINI_SECT_KEY) ?? "[]");
  if (Array.isArray(savedMini) && savedMini.length === totalMiniCount &&
      savedMini.every(t => Number.isInteger(t) && t >= 0 && t < pace.limit)) miniSectorBests = savedMini;
} catch { /* Ignore corrupt mini-sector records. */ }
let rivalMiniSectorTicks = null;
let pbMiniSectorTicks = null;
const liveMiniTicks = new Int32Array(totalMiniCount);
let liveMiniCursor = 0;
let liveMiniPrevTick = 0;

function ghostMiniSectorDurations(g) {
  if (!g?.progress?.length || !g.lapTicks) return null;
  const out = new Float32Array(totalMiniCount);
  let prevTick = 0;
  for (let m = 0; m < totalMiniCount; m++) {
    const endTick = m < totalMiniCount - 1 ? referenceAt(g, miniBoundaries[m]).tick : g.lapTicks;
    out[m] = Math.max(1, endTick - prevTick);
    prevTick = endTick;
  }
  return out;
}

const sectorEls = [], sectorTimeEls = [];
const miniSectorEls = [];
{
  const wrap = $("sectors");
  for (let i = 0; i < sectorCount; i++) {
    const el = document.createElement("span");
    el.className = "sector";
    for (let k = 0; k < MINI_PER_SECTOR; k++) {
      const mEl = document.createElement("i");
      mEl.className = "miniSec";
      el.appendChild(mEl);
      miniSectorEls.push(mEl);
    }
    wrap.appendChild(el);
    sectorEls.push(el);
    const time = document.createElement("span");
    $("sectorTimes").append(time);
    sectorTimeEls.push(time);
  }
}

function resetLiveMiniSectors() {
  liveMiniTicks.fill(0);
  liveMiniCursor = 0;
  liveMiniPrevTick = 0;
  for (let m = 0; m < totalMiniCount; m++) {
    const mEl = miniSectorEls[m];
    if (!mEl) continue;
    mEl.className = m === 0 && !drill ? "miniSec current" : "miniSec";
    mEl.style.removeProperty("--miniPct");
  }
}

function finishRaceMinis(lapTicks) {
  // Only the last mini-sector is still open on a complete lap. Never
  // manufacture one-tick bests when an AI race skipped a checkpoint.
  if (liveMiniCursor === totalMiniCount - 1 && lapTicks > liveMiniPrevTick) {
    advanceMiniSectors(1, lapTicks, true);
  }
}

function advanceMiniSectors(lapProg, elapsedLapTicks, forceFinish = false) {
  if (drill || viewer) return;
  while (liveMiniCursor < totalMiniCount && (forceFinish || (liveMiniCursor < totalMiniCount - 1 && lapProg >= miniBoundaries[liveMiniCursor]))) {
    const m = liveMiniCursor++;
    const dur = Math.max(1, elapsedLapTicks - liveMiniPrevTick);
    liveMiniTicks[m] = dur;
    liveMiniPrevTick = elapsedLapTicks;
    const mEl = miniSectorEls[m];
    if (mEl) {
      let cls = "done";
      if (raceTiming) {
        cls = raceTiming.mini(m, dur);
      } else {
        const rRef = againstLeader() && rivalMiniSectorTicks ? rivalMiniSectorTicks[m] : 0;
        const pRef = balanceTest ? balanceTest.minis[m] : miniSectorBests[m] > 0 ? miniSectorBests[m] : (pbMiniSectorTicks ? pbMiniSectorTicks[m] : 0);
        if (rRef > 0 && dur < rRef) cls = "purple";
        else if (pRef > 0) cls = splitClass(dur - pRef);
        else cls = "done";
      }
      mEl.className = `miniSec ${cls} pop`;
      mEl.style.removeProperty("--miniPct");
    }
    if (liveMiniCursor < totalMiniCount && miniSectorEls[liveMiniCursor]) {
      miniSectorEls[liveMiniCursor].className = "miniSec current";
    }
  }
}

function commitMiniSectorBests(lapTicks) {
  advanceMiniSectors(1.0, lapTicks, true);
  let changed = false;
  for (let m = 0; m < totalMiniCount; m++) {
    const d = liveMiniTicks[m];
    if (d > 0 && (!(miniSectorBests[m] > 0) || d < miniSectorBests[m])) {
      miniSectorBests[m] = d;
      changed = true;
    }
  }
  if (changed) storageSet(MINI_SECT_KEY, JSON.stringify(miniSectorBests));
}

function renderSectors(durations) {
  if (!durations.length) raceTiming?.startLap();
  const best = raceTiming?.prior ?? runTiming().sectors;
  const known = sectorEls.map((_, i) => best[i] ?? durations[i] ?? null);
  const filled = known.filter((k) => k !== null);
  const avg = filled.length ? filled.reduce((a, b) => a + b, 0) / filled.length : 1;
  const widths = known.map((k) => k ?? avg);
  const total = widths.reduce((a, b) => a + b, 0);
  let note = "", noteCls = "";
  for (let i = 0; i < sectorCount; i++) {
    const el = sectorEls[i];
    el.style.flexGrow = (widths[i] / total).toFixed(4);
    sectorTimeEls[i].style.flexGrow = el.style.flexGrow;
    if (i < durations.length) {
      const fastest = raceTiming?.purple[i];
      const rivalTicks = fastest ?? (againstLeader() && rivalSectorTicks ? rivalSectorTicks[i] : 0);
      const isPurple = fastest != null || (rivalTicks > 0 && durations[i] < rivalTicks);
      const diff = best[i] ? (durations[i] - best[i]) / 400 : null;
      const shownDiff = isPurple && rivalTicks > 0 ? (durations[i] - rivalTicks) / 400 : diff;
      const cls = isPurple ? "purple" : splitClass(diff);
      const gap = shownDiff ?? (ghostSectorTicks?.[i] > 0 ? (durations[i] - ghostSectorTicks[i]) / 400 : null);
      el.className = `sector ${cls}`;
      // The sign says it without the colour. Without anything to measure by, the time itself.
      sectorTimeEls[i].textContent = gap === null ? fmtMs(Math.round((durations[i] * 1000) / 400)).replace(/^0:/, "").slice(0, -1) : signed(gap);
      sectorTimeEls[i].className = gap === null || isPurple ? cls : splitClass(gap);
      el.title = `S${i + 1} ${fmtMs(Math.round((durations[i] * 1000) / 400))}${shownDiff !== null ? ` (${signed(shownDiff)})` : ""}`;
      if (i === durations.length - 1 && shownDiff !== null) {
        note = `S${i + 1} ${signed(shownDiff)}`;
        noteCls = isPurple ? "purple" : splitClass(shownDiff);
      }
    } else {
      el.className = i === durations.length && !drill ? "sector current" : "sector";
      el.title = `S${i + 1}`;
      sectorTimeEls[i].textContent = "";
    }
  }
  $("sectorNote").textContent = note;
  $("sectorNote").className = noteCls;
}

// ---------------------------------------------------- goals & board context
/** Tier a lap of `ms` earns against the current targets, or null. */
function earnedTier(ms) {
  return ms === null ? null : medalFor(ms, medalTargets)?.toUpperCase() ?? null;
}
// 3-day procedural circuit rotation countdown under the board caption.
// Synced from the Worker's exact 3-day UTC epoch (falls back to local clock math).
const ROTATION_PERIOD_MS = 3 * 86_400_000;
const resetEl = document.createElement("div");
resetEl.className = "reset";
document.querySelector("#board .caps").insertAdjacentElement("afterend", resetEl);
const boardNote = document.createElement("div");
boardNote.id = "sessionStatus";
boardNote.className = "sessionStatus";
boardNote.setAttribute("role", "status");
resetEl.insertAdjacentElement("afterend", boardNote);
function nextRotationMs(nowMs = Date.now()) {
  if (rotation.leftMs > 0) return nowMs + rotation.leftMs; // by the referee's clock
  return (Math.floor(nowMs / ROTATION_PERIOD_MS) + 1) * ROTATION_PERIOD_MS;
}
let serverRotationSeed = null; // the period the clock says it is; the circuit carries the one it was made for
for (const event of ["closing", "tooLate", "changed"]) {
  if (ranked) rotation.on(event, ({ leftMs }) => { setStatus(rotationText(event, leftMs), "warn"); updateResetLabel(); });
}
if (ranked) rotation.on("changed", () => { $("newCircuit").hidden = false; selectRanked(false); syncOptions(); });
$("newCircuit").onclick = () => location.reload();
function updateResetLabel() {
  if (pastCircuit) return;
  if (ranked && rotation.changed) {
    resetEl.textContent = "A new circuit is live. Reload the page to drive it.";
    return;
  }
  if (!practice && serverRotationSeed !== null && track.ext?.seed !== undefined && track.ext.seed < serverRotationSeed) {
    resetEl.textContent = "The new circuit arrives any minute.";
    return;
  }
  const left = Math.max(0, nextRotationMs() - Date.now());
  resetEl.textContent = `New circuit in ${untilText(left)}`;
}

// Cryptographically verified unclaimed hot-lap staging (deferred driver name claim).
const UNCLAIMED_KEY = `sttr-unclaimed-v1:${eventKey}`;
function loadUnclaimedLap() {
  if (practice) return null;
  try {
    const raw = storageGet(UNCLAIMED_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj.claimId !== "string" || typeof obj.claimMac !== "string" || obj.eventKey !== eventKey) return null;
    if (!Number.isFinite(obj.expiresAt) || obj.expiresAt <= Date.now()) {
      storageSet(UNCLAIMED_KEY, "");
      return null;
    }
    return obj;
  } catch {
    return null;
  }
}
function saveUnclaimedLap(obj) {
  if (practice || !obj) return;
  storageSet(UNCLAIMED_KEY, JSON.stringify(obj));
}
function keepUnclaimed(lap, result) {
  saveUnclaimedLap({
    eventKey: result.eventKey,
    claimId: result.claimId,
    claimMac: result.claimMac,
    lapTimeMs: result.lapTimeMs ?? lap.facts.ms,
    projectedRank: result.projectedRank,
    expiresAt: result.claimExpiresAt ?? (Date.now() + 7 * 86_400_000),
  });
  syncUnclaimedUi();
}
function clearUnclaimedLap() {
  storageSet(UNCLAIMED_KEY, "");
}
function syncUnclaimedUi() {
  const pending = loadUnclaimedLap();
  const boardBox = $("boardClaimBox");
  const menuBox = $("claimPrompt");
  if (!pending) {
    if (boardBox) boardBox.hidden = true;
    if (menuBox) menuBox.hidden = true;
    return;
  }
  const timeStr = Number.isFinite(pending.lapTimeMs) ? fmtMs(pending.lapTimeMs) : "";
  const rankStr = Number.isFinite(pending.projectedRank) ? ` would be in place ${pending.projectedRank}` : " counts";
  if (boardBox) {
    boardBox.hidden = false;
    const msg = $("boardClaimMsg");
    if (msg) msg.textContent = `Your lap of ${timeStr}${rankStr}. Add your name to post it.`;
  }
}
async function performDeferredClaim(rawName, statusEl = null) {
  if (practice || claimInFlight) return false;
  const pending = loadUnclaimedLap();
  if (!pending) return false;
  const cleanName = sanitizeClientDriverName(rawName);
  if (!cleanName || cleanName.toLowerCase() === "anon" || cleanName.toLowerCase() === "anonymous") {
    if (statusEl) {
      statusEl.textContent = "Enter a driver name of up to 24 characters.";
      statusEl.className = "warn";
    }
    return false;
  }
  claimInFlight = true;
  if ($("claimNameBtn")) $("claimNameBtn").disabled = true;
  if ($("boardClaimBtn")) $("boardClaimBtn").disabled = true;
    if (statusEl) {
      statusEl.textContent = "Posting to standings…";
      statusEl.className = "";
    }
  try {
    const res = await claimDriverName({
      eventKey: pending.eventKey,
      claimId: pending.claimId,
      claimMac: pending.claimMac,
      name: cleanName,
    });
    clearUnclaimedLap();
    $("name").value = res.name || cleanName;
    storageSet("sttr-name", $("name").value);
    if ($("claimPrompt")) $("claimPrompt").hidden = true;
    if ($("boardClaimBox")) $("boardClaimBox").hidden = true;
    const msg = `Posted to standings as ${res.name} · ${worldRank(res)}${res.trust === "verified" ? " · Verified" : ""}`;
    if (statusEl) {
      statusEl.textContent = msg;
      statusEl.className = "ok";
    } else {
      setStatus(msg, "ok");
    }
    if (res.rank === 1) audio.triggerCrowdCheer?.("record", 1.15, 0);
    else if (res.rank <= 3) audio.triggerCrowdCheer?.("beat_ghost", 0.95, 0);
    boardPosted();
    return true;
  } catch (err) {
    const code = err?.code || "";
    if (code === "no_unclaimed_lap" || code === "claim_expired" || code === "event_mismatch" || code === "claim_id_mismatch") {
      clearUnclaimedLap();
      syncUnclaimedUi();
    }
    const errMsg = claimProblem(err);
    if (statusEl) {
      statusEl.textContent = errMsg;
      statusEl.className = "bad";
    } else {
      setStatus(errMsg, "bad");
    }
    return false;
  } finally {
    claimInFlight = false;
    if ($("claimNameBtn")) $("claimNameBtn").disabled = false;
    if ($("boardClaimBtn")) $("boardClaimBtn").disabled = false;
  }
}
handleHeaderNameClaim = (cleanName) => {
  if (loadUnclaimedLap()) performDeferredClaim(cleanName, $("menu")?.open ? $("response") : null);
};
$("claimNameBtn")?.addEventListener("click", () => performDeferredClaim($("claimNameInput")?.value ?? "", $("response")));
$("claimNameInput")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    performDeferredClaim($("claimNameInput").value, $("response"));
  }
});
$("boardClaimBtn")?.addEventListener("click", () => performDeferredClaim($("boardClaimName")?.value ?? "", null));
$("boardClaimName")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    performDeferredClaim($("boardClaimName").value, null);
  }
});

const pastCircuits = await Promise.race([pastCircuitsReady, new Promise((r) => setTimeout(r, 1500, []))]);
screens.install({
  wet, returnPage,
  start: () => { boardView(false); $("trialTab").click(); },
  state: () => ({
    driving: !online?.race && started && !hold && !viewer && !raceReplayViewer && !(followsField(cameraMode) && tvFocusIdx >= 0),
    waiting: countdownMs > 0, inPit: pitMgr.state !== "track", over: frozen, invalid, practice: Boolean(drill) || freeRun, race: isLiveAiRace(), paused: menu.open || config.open,
    speed: curr.speed, throttle: lastThrottle, progress: curr.lapProgress, offTrack: lastOffTrack, sector: sectorTicks.length,
    spin: curr.speed > 3 && Math.abs(slipAngle()) > 1.4, line: Boolean(referenceLine?.visible),
    busy: Boolean(_noteShown) && _noteShown !== "none", toTurnM: cueAt?.(curr, drill)?.distance ?? null, ghostNear: Boolean(ghostCar.visible && sessionGhost),
  }),
  race: (entry, rank) => { audio.start(); raceReplay(entry, rank); },
  raceHouse: (level) => { audio.start(); screens.picked(true); raceHouse(level); },
  // A saved board is a list of times, never a reason to download a live replay.
  arm: (entry, rank, level) => {
    if ((started && !frozen) || (entry && (!rankSelected || boardFeed.value?.offline || boardFeed.value?.snapshot))) return false;
    void armGhost(entry, rank, level);
    return true;
  },
  raceChallenge,
  armed: () => sessionGhostPubkey,
  restart: restartSession,
  reload: () => refreshBoard(true),
  boardPage: openBoardPage,
  guide: () => watch("guide"),
  turns: () => watch("guide", 0, { pick: true }),
  practise: aids ? (index) => { audio.start(); void practiceCornerByIndex(index); } : null,
  turnBest: (index) => turnRecords?.best[index] ?? null,
  leftMs: () => (ranked && !pastCircuit ? nextRotationMs() - Date.now() : 0),
  free: async () => { audio.start(); if (!warmed && (!(await readyToStart()) || started)) return; freeRun = true; safeReset({ countdownMs: 3000 }); },
  surface: (rain) => changeWeather(rain, "practice"),
  circuits: showPastCircuits, own: !!pastCircuit?.own,
  archive: { has: (hash) => pastCircuits.some((c) => c.id === hash), open: openPastCircuit },
});
if (pastCircuit?.own) ownCircuits.ready(pastCircuit.id);
if (ranked) {
  season.open({ period: periodOf({ nextRotationMs: nextRotationMs() }), circuit: $("trackName").textContent });
  goalsReady = true;
  syncGoals();
}
/** What real drivers did with ranked laps, for the driver page: asked for when it opens. */
const rankedFacts = practice ? null : {
  results: async () => (await lapApi.fetchRanked("driver", (await myPubkeyHex()).slice(0, 16))).results,
  cup: async () => {
    const [data, key, past] = await Promise.all([lapApi.fetchRanked("cup"), myPubkeyHex(), archive.index()]);
    const names = new Map(past.map((c) => [c.id, c.name]));
    if (!pastCircuit) names.set(trackHashHex, track.ext?.name ?? "");
    return { data, player: key.slice(0, 16), nameOf: (id) => names.get(id) ?? "" };
  },
};
driverPage.provide({ ranked: rankedFacts, season, driverKey: { export: async () => (await driverKey.export()).file, import: (text) => driverKey.import(text) } });
/** Angle between where the car points and where it goes, in radians. */
function slipAngle() {
  const [x, y, z, w] = curr.quat, v = curr.linVel, fx = 2 * (x * z + y * w), fz = 1 - 2 * (x * x + y * y);
  return Math.atan2(v[0] * fz - v[2] * fx, v[0] * fx + v[2] * fz);
}
updateResetLabel();
syncUnclaimedUi();
if (!ranked) refreshBoard();
houseReady.then(() => {
  if (house) medalTargets = house;
  if (ranked) screens.board({ entries: boardEntries, house: boardHouse(), bestMs });
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => ensureGuide(), { timeout: 4000 });
  else setTimeout(ensureGuide, 1500);
});
// Update the countdown locally, even on a tab left open all day.
setInterval(() => { if (ranked && !document.hidden && !started) updateResetLabel(); }, 60_000);
if (ranked) {
  outbox.on("result", ({ lap, result }) => {
    if (result.status === "accepted") boardPosted();
    if (result.status === "unclaimed" && result.claimId && result.claimMac && result.eventKey) keepUnclaimed(lap, result);
    if (!lap.earlier && lap.facts.run === runId) return; // the result page tells it
    const time = lap.facts.ms ? ` of ${fmtMs(lap.facts.ms)}` : "";
    setStatus(result.status === "accepted" ? `Your lap${time} has arrived. ${worldRank(result)}.`
      : result.status === "unclaimed" ? `Your lap${time} has arrived. Enter a driver name to post it.`
        : `Your lap${time} was not accepted. ${formatRejection(result.reason, result.detail, "")}`, result.status === "rejected" ? "bad" : "ok");
  });
  outbox.on("over", () => setStatus("A lap from your last visit could not be sent before its circuit ended. The time is kept on this device.", "warn"));
}

async function onLapComplete() {
  frozen = true;
  hideSectorBanner();
  lastFlagMode = 3;
  ambience.userData.setFlagMode?.(3);
  telemetry.finishLap();
  ffb?.stopHighRatePump?.();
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
  const clean = !rescueTouched && !lapLimits && !slowLap;
  if (balanceTest) {
    if (!clean) {
      const reason = rescueTouched ? "Rescue vehicle contact" : lapLimits ? "Track limits" : "Time limit";
      showMenu("Test lap not counted", reason);
      return;
    }
    balanceTest.last = Math.round(lapTicks * DT_MS);
    advanceMiniSectors(1, lapTicks, true);
    recordTestLap(balanceTest, balanceTest.last, sectors, liveMiniTicks);
    // Keep the wheel trace and telemetry on this lap until the driver
    // has saved them, changed setup or explicitly chosen to restart.
    showMenu("Test lap · " + fmtMs(balanceTest.last), "Best on this setup " + fmtMs(balanceTest.best));
    return;
  }
  if (freeRun) { // the time, and straight on from the grid
    const ms = Math.round(lapTicks * DT_MS);
    lastMs = ms;
    setTimeout(() => {
      if (runId === lapId && !balanceTest) {
        safeReset({ countdownMs: 900 }).then(() => setStatus(`Last lap ${fmtMs(ms)}`, "ok"));
      }
    }, 900);
    return;
  }
  const cleanDriver = sanitizeClientDriverName($("name").value);
  const notCounted = unranked();
  const counts = !notCounted && !slowLap && rankThisRun && !!sessionMgr.activeLapSession;
  const deferredClaim = counts && (!cleanDriver || cleanDriver.toLowerCase() === "anon" || cleanDriver.toLowerCase() === "anonymous");
  const driver = deferredClaim ? "" : (cleanDriver || "anon");
  const log = lastLog = buildLapLog(track.bytes, ticks, sim.stateHash(), lapTicks, runCar);
  const activeSession = counts ? sessionMgr.consume() : null;
  const submissionProof = counts
    ? {
        sessionToken: activeSession?.token,
        sessionId: activeSession?.sid,
        behavior: behavior.finalize(log, lapTicks, performance.now()),
      }
    : null;
  const priorBestMs = bestMs;
  lastMs = Math.round(lapTicks * DT_MS);
  // A clean local lap can set a personal best without a ranked proof.
  const isPB = clean && (bestMs === null || lastMs < bestMs);
  if (isPB) bestMs = lastMs;
  if (isQualifyingTower()) {
    aiRace.stepQualifyingTower?.(0, 1.0, lastMs);
    renderRaceTower(true);
  }
  const finishCheerKind = lapReaction(clean, lapTicks, sessionGhost, sessionGhostRank, ghost, isPB);
  const beatOwnGhost = !sessionGhost && finishCheerKind === "beat_ghost";
  const beatRivalGhost = !!sessionGhost && (finishCheerKind === "beat_ghost" || finishCheerKind === "record");
  const celebrate = clean && !score.observe(after, rescue?.medical) && !carGivenUp;
  if (celebrate && finishCheerKind) audio.triggerCrowdCheer?.(finishCheerKind, finishCheerKind === "record" ? 1.15
    : finishCheerKind === "beat_ghost" ? 1.05 : finishCheerKind === "pb" ? .9 : .6, 0, car.position);
  const tier = earnedTier(lastMs);
  const welcome = celebrate && !qualifyingForRace && !freeRun && !drill
    ? keepPortrait({ tier, ms: lastMs, gold: medalTargets?.gold, improved: isPB && priorBestMs !== null,
      rival: beatRivalGhost, record: beatRivalGhost && sessionGhostRank === 1 }) : null;
  if (celebrate && !drill && !qualifyingForRace) score.finish(welcome?.level === 4);
  if (welcome) crowdLife?.finishPass(car.position, welcome.level);
  else if (celebrate) {
    _clCheck.win = finishCheerKind !== "finish";
    _clCheck.pos = 0;
    crowdLife?.notify?.("checkered", _clCheck);
  }
  const prior = sectorBests;
  if (clean) commitMiniSectorBests(lapTicks);
  renderSectors(sectors);
  if (clean) {
    sectorBests = sectors.map((t, i) => Math.min(t, prior[i] ?? Infinity));
    storageSet(SECT_KEY, JSON.stringify(sectorBests));
  }
  syncOptions();
  screens.data.bestMs = bestMs;
  const optimalTicks = sectorBests.length === sectorCount ? sectorBests.reduce((a, b) => a + b, 0) : 0;
  const vsPbMs = priorBestMs !== null ? (lastMs - priorBestMs) : null;
  const vsRivalMs = sessionGhost?.lapTicks > 0 ? (lastMs - Math.round(sessionGhost.lapTicks * DT_MS)) : null;

  let debriefOpened = false;
  let pendingReport = { message: counts ? "Validating lap…" : "Saving the lap…", cls: "", title: "" };
  let pendingClaim = null;
  const applyClaim = (claimInfo) => {
    const claimPrompt = $("claimPrompt");
    if (!claimPrompt || runId !== lapId) return;
    claimPrompt.hidden = false;
    const msg = $("claimPromptMsg");
    if (msg) msg.textContent = `${/^#/.test(claimInfo.projRank) ? `Place ${claimInfo.projRank.slice(1)}` : "Your lap counts"}: ${fmtMs(claimInfo.lapTimeMs)}. Enter a driver name to post it.`;
    const inp = $("claimNameInput");
    if (inp) {
      inp.value = "";
      inp.focus();
    }
  };
  const openDebrief = () => {
    if (debriefOpened || runId !== lapId) return;
    debriefOpened = true;
    checkeredPendingOpen = null;
    clearTimeout(checkeredCooldownTimer);
    checkeredCooldownTimer = 0;
    raceEl?.classList.remove("pb-pulse", "record-pulse");
    const cdEl = $("countdown");
    if (cdEl) {
      cdEl.classList.remove("pb-banner", "record-banner", "finish-banner", "checkered", "launch", "go");
      cdEl.style.display = "none";
      cdEl.dataset.head = "";
    }
    showMenu(qualifyingForRace ? "Qualifying complete" : "Lap complete", pendingReport.message);
    if (pendingReport.cls || pendingReport.title) {
      const el = $("response");
      el.className = pendingReport.cls;
      el.title = pendingReport.title;
    }
    if (qualifyingForRace && launchRaceBtnEl) {
      lastQualifyingLapMs = lastMs;
      launchRaceBtnEl.textContent = "Start the race";
      launchRaceBtnEl.hidden = false;
    }
    const against = sessionGhostName || (ghost && ghost === houseGhost ? houseGhost.driver : null); // whose lap this one is compared with, null: the player's own
    debrief(lastMs, isPB, sectors, prior, rivalSectorTicks, {
      vsPbMs,
      vsRivalMs,
      rivalLabel: against,
      optimalMs: optimalTicks > 0 ? Math.round(optimalTicks * DT_MS) : null,
      topSpeedMps: lapTopSpeedMps,
      unit: speedUnit.textContent === "mph" ? "mph" : "km/h",
      medal: tier,
      ghostSectors: ghostSectorTicks,
      counts: clean,
      wet,
    });
    $("watchLast").hidden = $("exportMotec").hidden = false;
    $("result").append(lapGraph(lapTrace, ghost?.graph, against ?? "Previous best",
      guide, track.checkpoints, speedUnit.textContent));
    if (guide?.turns?.length) {
      opportunities(
        lapTrace,
        ghost?.graph ?? null,
        guide,
        (tick, turnIdx) => watch("last", tick, { pinned: turnIdx ?? -1 }),
        {
          unit: speedUnit.textContent === "mph" ? "mph" : "km/h",
          practice: aids ? (idx) => practiceCornerByIndex(idx) : null,
          wet, track, offTrack: offTrackAt, reference: (houseGhost ?? guideRecording)?.graph ?? null,
          compareGears: matchedGearReference(clean && manualLap, runCar, wet, ghost?.graph ? ghost : houseGhost ?? guideRecording),
        },
      );
    }
    if (pendingClaim) applyClaim(pendingClaim);
  };

  // Explicit skips still go straight to the results, even during the banner.
  const afterBanner = () => {
    if (debriefOpened || runId !== lapId) return;
    if (!welcome || !playFinishFilm(welcome, fmtMs(lastMs), openDebrief)) openDebrief();
  };
  const celebratePb = Boolean((isPB && priorBestMs !== null) || beatRivalGhost || beatOwnGhost);
  if (celebratePb) {
    const isRecordBeat = beatRivalGhost && sessionGhostRank === 1;
    const refDiffMs = beatRivalGhost && vsRivalMs !== null ? vsRivalMs : vsPbMs;
    const diffTag = refDiffMs !== null && refDiffMs < 0 ? `  −${(Math.abs(refDiffMs) / 1000).toFixed(3)}` : "";
    const head = beatRivalGhost ? "Rival beaten" : isPB ? "New personal best" : "Ghost beaten";
    clearTimeout(checkeredCooldownTimer);
    checkeredPendingOpen = openDebrief;
    showOverlay(fmtMs(lastMs) + diffTag, { head });
    $("countdown")?.classList.add(isRecordBeat || beatRivalGhost ? "record-banner" : "pb-banner");
    raceEl?.classList.add(isRecordBeat || beatRivalGhost ? "record-pulse" : "pb-pulse");
    checkeredCooldownTimer = setTimeout(afterBanner, 1300);
  } else {
    clearTimeout(checkeredCooldownTimer);
    checkeredPendingOpen = openDebrief;
    const behind = vsPbMs ?? vsRivalMs;
    showOverlay(fmtMs(lastMs) + (behind > 0 ? `  +${(behind / 1000).toFixed(3)}` : ""), { head: clean ? "Lap complete" : "Lap does not count" });
    $("countdown")?.classList.add("finish-banner");
    checkeredCooldownTimer = setTimeout(afterBanner, 1000);
  }

  const report = (message, cls = "", title = "") => {
    if (runId !== lapId) return;
    pendingReport = { message, cls, title };
    if (!debriefOpened) return;
    const el = $("response");
    el.textContent = message;
    el.className = cls;
    el.title = title;
  };
  // Capture timing and log before yielding. A restart or return to the grid
  // during validation must never change the data sent or overwrite a new run.
  const thisMs = lastMs, persisted = !isPB || await pace.save(log, trackHash, {
    name: track.ext?.name ?? "", character: track.ext?.character ?? "", medal: tier ? tier.toLowerCase() : null,
  });
  const faster = !persisted && pace.bestMs !== null && pace.bestMs < thisMs; // driven in another tab
  syncOptions();
  if (rescueTouched) {
    report("You touched a rescue vehicle, so this lap does not count.", "warn");
    return;
  }
  if (practice) {
    report(persisted && isPB ? "Ghost saved on this device." : persisted || faster ? "Your faster ghost is still selected."
      : "Ghost could not be saved to browser storage.", persisted || faster ? "ok" : "warn");
    refreshBoard();
    return;
  }
  if (notCounted || slowLap) {
    report(notCounted ?? "Over three minutes, so this lap does not count.", "warn");
    return;
  }
  if (!counts) {
    report(persisted ? (isPB ? "Personal best saved on this device." : "Local lap.") : "Could not save this lap on this device.", persisted ? "ok" : "warn");
    return;
  }
  if ($("claimPrompt")) $("claimPrompt").hidden = true;
  // Store the signed lap before transmission. Retry only during ranked visits.
  const mine = ({ lap }) => lap.facts.run === lapId && !lap.earlier;
  const deaf = [
    outbox.on("stage", (e) => { if (mine(e)) report("Referee · " + e.stage); }),
    outbox.on("waiting", (e) => {
      if (!mine(e)) return;
      report(e.checking ? "The referee is still checking your lap." : e.online
        ? `The referee did not answer. Your lap is safe and goes out again in ${e.seconds} s.`
        : "No connection. Your lap is safe and goes out when you are back online.", "warn");
    }),
  ];
  try {
    const result = await outbox.send({
      log, name: driver, proof: submissionProof, claimMode: deferredClaim ? "deferred" : "immediate",
      facts: { run: lapId, ms: lastMs, eventKey },
    });
    if (result.status === "deferred") {
      report(result.kept ? "Lap saved. Try Ranked on your next visit." : "Ranked unavailable. Lap not posted.", "warn");
    } else if (result.status === "unclaimed") {
      const projRank = Number.isFinite(result.projectedRank) ? `#${result.projectedRank}` : "the standings";
      report(
        `Verified qualifying lap (projected ${projRank}${tier ? " · " + tier : ""}) — enter your driver name below to post it to the standings.`,
        "ok",
      );
      pendingClaim = { projRank, lapTimeMs: result.lapTimeMs ?? lastMs };
      if (debriefOpened) applyClaim(pendingClaim);
    } else if (result.status === "accepted") {
      clearUnclaimedLap();
      syncUnclaimedUi();
      let trustTag = "";
      let trustTitle = "";
      if (result.trust === "verified") {
        trustTag = " · Verified";
      } else if (result.trust === "flagged") {
        const flags = Array.isArray(result.flags) ? result.flags.filter(Boolean) : [];
        if (flags.length) {
          const summary = flags.map((f) => FLAG_LABELS[f] || f.replace(/_/g, " ")).join(", ");
          trustTag = ` · Flagged for review (${summary})`;
          trustTitle = flags.map((f) => REJECTION_DETAIL_MAP[f] ?? "").filter(Boolean).join("\n");
        } else {
          trustTag = " · Flagged for review";
        }
      } else if (result.trust === "legacy") {
        trustTag = " · Legacy (no live session)";
      } else if (submissionProof?.sessionToken) {
        trustTag = " · Verified";
      }
      report(`Accepted · ${worldRank(result)}${tier ? " · " + tier : ""}${trustTag}`,
        result.trust === "flagged" ? "warn" : "ok", trustTitle);
      screens.ranked(result.rank);
      if (result.rank === 1 && result.trust !== "flagged") {
        if (finishCheerKind !== "record") audio.triggerCrowdCheer?.("record", 1.15, 0);
        engineer.notifyTrackRecord(performance.now() * 0.001);
      }
    } else if (result.status === "pending") {
      report("Queued for validation. Check the standings in 30 minutes.", "warn");
    } else {
      if (result.reason === "track_mismatch" || result.detail === "session_event_mismatch") rotation.over();
      report(formatRejection(result.reason, result.detail), "bad", result.detail ? String(result.detail) : "");
    }
  } catch (err) {
    report("The lap could not be signed: " + err.message, "bad");
  } finally {
    for (const stop of deaf) stop();
  }
}

// ---------------------------------------------------------------- main loop
const tmpQa = new THREE.Quaternion(), tmpQb = new THREE.Quaternion();
const chaseOffset = new THREE.Vector3();
const _camA = new THREE.Vector3(), _camB = new THREE.Vector3(), _camC = new THREE.Vector3(); // per-frame camera scratch
const _camFwd = new THREE.Vector3(), _camSide = new THREE.Vector3(), _camUp = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);
const _chaseDir = new THREE.Vector3(0, 0, 1);
const _carWakeFwd = new THREE.Vector3();
const _wallProx = { left: 0, right: 0, overhead: 0, overheadDoppler: 1 };
const _crowdParams = {
  excite: 0, applause: 0, proximity: 0.5, pan: 0, cockpit: 0, doppler: 1, silent: true, chant: 0,
};
const _carTireTemps = new Float32Array(4);
const _carTireCoreC = new Float32Array(4);
const _carTireGrip = new Float32Array(4);
const _carTireWear = new Float32Array(4);
const _carBrakeTempC = new Float32Array(4).fill(140);
const _subtickLoads = new Float32Array(4);
const _wheelDmgArr = new Float32Array(4);
const _feelShock = { maxVel: 0, bumpstop: 0, asymVel: 0 };
const bendOfTrack = smoothedCurvature(track); // for the kerbs of a circuit without a surface map
const TRACK_AVG_DS = Math.max(0.5, (aiRace.geom?.totalLen || guide?.distance?.[guide.distance.length - 1] || (track.S * 3)) / Math.max(1, track.S));
const _ffbHints = {
  kerbDelta: 0, frontUndersteer: 0, speedMps: 0, steer: 0, yawRate: 0,
  frontLock: 0, rawSteer: null, rimTimeMs: 0, frontUtil: 0, shiftDir: 0,
  wheelDamage: _wheelDmgArr, flatSpotSev: _flatSpotSev, bumpstop: 0, wheelContact,
};
const _tvTel = { speed: 0, brake: 0, lonG: 0, steer: 0 };
/** Shutter of the television cameras: 1 = 1/100 s, on a floodlit night. Daylight takes 1/250 s: the background streaks, the car stays sharp. */
const tvShutter = () => cameraMode === "tv" ? 0.4 + 0.6 * lighting.darkness : 1;
const _heatPlume0 = new THREE.Vector4();
const _heatPlume1 = new THREE.Vector4();
const _heatWorld = new THREE.Vector3();
const _heatProj = new THREE.Vector3();
const _camForwardVec = new THREE.Vector3(0, 0, -1);
let _lastQualityTier = 0;
let _lastQualityTierChangeAt = -Infinity;
let _lastSubBumpstop = 0;
let raceLapStartTicks = 0;
const chase = chaseFrame();
let chaseRoll = 0, chasePitch = 0, chaseBuffetPhase = 0;
let chaseCanopyPull = 0, chaseCanopyLift = 0;
const _wheelSteer = new Float32Array(4);
const _wheelLocals = [
  new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(),
];
const _carMinimapPos = [0, 0, 0];
const _ghostMinimapPos = [0, 0, 0];
const _feelParams = {
  dtSec: 0, quat: car.quaternion, wheels: null, speed: 0,
  latG: 0, lonG: 0, steer: 0, gear: 1, rackNm: 0, offTrack: false,
  idle: true, horizonLock: 0.65, headMotion: 0.65, stableView: false,
  rpm: 900, draftLevel: 0, velSlip: 0,
  subtickShock: _feelShock, scrapeIntensity: 0, wheelDamage: new Float32Array(4), engineDamage: 0,
  flatSpotSev: wheelContact.activeFlat, wheelSpin: _wheelSpinArr, apexCurv: 0, gazeCurv: 0, kerbs: new Uint8Array(4), tired: 0, strapped: true,
};
const _audioTireUtil = new Float32Array(4);
const _audioTireLoad = new Float32Array(4);
const _hapticsParams = {
  pads: null, state: null, gear: 1, dtSec: 0, offTrack: false,
  wetness: 0, brake: 0, throttle: 0, absActive: false,
  idle: true, disabled: true, nowMs: 0,
  rpm: 900, draftLevel: 0, frontUndersteer: 0,
  tireLoads: _subtickLoads, partFlags: 0, tireUtil: _audioTireUtil,
  pitLimiter: false, manualShift: false, shiftCueRpm: SHIFT_LIGHT_RPM,
  scrapeIntensity: 0, wheelDamage: _wheelDmgArr, bumpstop: 0, gridRpm: 0,
};
const _dsParams = {
  brake: 0, throttle: 0, speed: 0, rpm: 900, shiftCueRpm: SHIFT_LIGHT_RPM,
  frontLock: 0, frontUtil: 0, rearUtil: 0, rearSpin: 0, absActive: false, tcActive: false,
  drs: false, yellowFlag: false, flagMode: 0, pitLimiter: false,
  launchMode: false, launchOk: false, gridRpm: 0, dtSec: 1 / 60,
  idle: true, disabled: true, nowMs: 0,
};
const _effectsParams = {
  state: null, carGroup: car, wheelMeshes, camera, dtSec: 0,
  brake: 0, throttle: 0, gear: 1, offTrack: false, wetness: 0, sim: null, frozen: true,
  rpm: 900, flatSpots: _flatSpotSev,
};
/** Place, lap and distances of an online race, in metres as its board has them. */
function readOnlineRace(board, out) {
  const own = board.player, at = board.rows.indexOf(own), ahead = board.rows[at - 1], behind = board.rows[at + 1];
  out.gapUnit = "m";
  out.racePos = own.out ? null : own.pos ?? null;
  out.raceGapAhead = ahead ? own.gapMetres - ahead.gapMetres : null;
  out.raceGapBehind = behind && !behind.out ? behind.gapMetres - own.gapMetres : null;
  out.aheadCode = ahead?.code ?? "";
  out.behindCode = behind?.code ?? "";
}
const _carTelParams = {
  renderer, scene, mirrorCamera: camera, sim: null, wheels: null, wheelSteer: _wheelSteer,
  steerAngle: 0, virtualWheel: true, rimAngle: 0, rackKick: 0, rimHum: 0, rpm: 900,
  brake: 0, throttle: 0, speed: 0, gear: 1, wet: false, wetness: 0, darkness: 0, timeSec: 0,
  unit: "km/h", cameraMode: "chase", backfire: 0,
  delta: null, lapTimeMs: 0, tireTemps: _carTireTemps, tireCoreC: _carTireCoreC, tireGrip: _carTireGrip, tireWear: _carTireWear,
  flatSpots: _flatSpotSev,
  drs: false, latG: 0, lonG: 0,
  offTrack: false, yellowFlag: false,
  tcActive: false, absActive: false, brakeBias: 57.5, draftLevel: 0, otsActive: false, brakeTempC: _carBrakeTempC,
  shiftCueRpm: SHIFT_LIGHT_RPM, pitLimiter: false, launchMode: false, launchOk: false,
  racePos: null, raceGapAhead: null, raceGapBehind: null, aheadCode: "", behindCode: "", gapUnit: "s", lap: null, laps: null, lastMs: null, bestMs: null,
  damageZones: _damageZones, mfdPage: 0, ersSoc: 0.85, ersMode: "BAL", ersFlow: null, harvestedJ: null, wheelSettings: _wheelSettings,
  proxLeft: 0, proxRight: 0, compound: "soft", raceWear: _raceWear,
  virtualMirror: false,
};
const _postFxParams = {
  exposure: 1, capture: false, focusDistance: 10, aperture: 0,
  bloomStrength: 0.4, bloomThreshold: 1.05, speedNorm: 0, shutter: 1, panning: false, lensTurns: false, wetness: 0, timeSec: 0, cockpit: false,
  latG: 0, dtSec: 0.016, cameraCut: false, heatPlume0: _heatPlume0, heatPlume1: _heatPlume1, heatPlume1Shear: -1, seat: new THREE.Vector4(),
};
const _audioExtras = {
  wheelContact: null,
  tireUtil: _audioTireUtil,
  tireLoad: _audioTireLoad,
  latOffset: 0,
  trackHalfWidth: 6.0,
  brakeHeat: null,
  absEnabled: false,
  absActive: false,
  handbrake: false,
  draftLevel: 0,
  draftPan: 0,
  pitLimiter: 0,
  allowRevOnGrid: false,
  gridRpm: 950,
  drs: 0,
  shiftCueRpm: SHIFT_LIGHT_RPM,
  manualShift: false,
  camVel: null,
  camRight: null,
};
// Pre-allocated zero-GC spatial audio scratch state for multi-car AI Race Replay playback
const _rrAudioWheels = [
  { slipAngle: 0, slipRatio: 0, compression: 0.045, pos: null },
  { slipAngle: 0, slipRatio: 0, compression: 0.045, pos: null },
  { slipAngle: 0, slipRatio: 0, compression: 0.052, pos: null },
  { slipAngle: 0, slipRatio: 0, compression: 0.052, pos: null },
];
const _rrAudioState = {
  tick: 0,
  speed: 0,
  pos: [0, 0, 0],
  linVel: [0, 0, 0],
  quat: [0, 0, 0, 1],
  wheels: _rrAudioWheels,
};
let _rrAudioRpm = 900;
let _rrAudioGear = 1;
const _rrAudioSim = {
  rpm: () => _rrAudioRpm,
  gear: () => _rrAudioGear,
};
const _reviewAudioSim = {
  ..._rrAudioSim,
  tireLoad: i => _rrAudioState.wheels[i].load * (CAR.weightN / 4),
  tireTemp: i => _rrAudioState.wheels[i].temp,
  tireSurface: i => _rrAudioState.wheels[i].surface ?? null,
};
const _rrAudioExtras = {
  latOffset: 0,
  trackHalfWidth: 6.0,
  brakeHeat: null,
  absEnabled: false,
  absActive: false,
  handbrake: false,
  draftLevel: 0,
  draftPan: 0,
  pitLimiter: 0,
  allowRevOnGrid: false,
  gridRpm: 950,
  drs: 0,
  shiftCueRpm: SHIFT_LIGHT_RPM,
  manualShift: false,
  camVel: null,
  camRight: null,
};
const _rrRivalAudioPool = Array.from({ length: 8 }, () => ({
  id: "",
  dist: 999,
  pan: 0,
  doppler: 1,
  rpm: 3000,
  throttle: 0.5,
  brake: 0,
  speed: 0,
  gear: 1,
  lockup: 0,
  pop: 0,
  x: 0,
  y: 0,
  z: 0,
}));
const _rrRivalAudioActive = [];
const _rrMicPrev = new THREE.Vector3(), _rrMicVel = new THREE.Vector3();
const _camPrevPos = new THREE.Vector3();
const _camVel = new THREE.Vector3();
const _camRightVec = new THREE.Vector3(1, 0, 0);
const _soundWeather = {};
const _tvMicRight = new THREE.Vector3(1, 0, 0);
let _hasCamPrev = false;
let gridLaunchRpm = 950;
let lastHandbrake = false;
let prevSubGear = 1;
const roadSample = new RoadSample();
let lastKerbDelta = 0;
const _prevPad = {
  south: false, east: false, west: false, north: false,
  lb: false, rb: false, view: false, menu: false,
  up: false, down: false, left: false, right: false,
  stickDirX: 0, stickDirY: 0, stickRepeatAt: 0,
};
function resetPrevPad() {
  _prevPad.south = _prevPad.east = _prevPad.west = _prevPad.north = false;
  _prevPad.lb = _prevPad.rb = _prevPad.view = _prevPad.menu = false;
  _prevPad.up = _prevPad.down = _prevPad.left = _prevPad.right = false;
  _prevPad.stickDirX = _prevPad.stickDirY = 0;
}
function syncPadLegend(pad) {
  const el = $("padLegend"), text = pad ? input.bindings.padLegend() : "";
  if (el && text && el.textContent !== text) el.textContent = text;
}
addEventListener("gamepadconnected", (e) => {
  const gp = e.gamepad;
  if (!gp || input.kbAssist.keyboardOnly || !isHandheldPad(gp)) return;
  syncPadLegend(gp);
  const label = (gp.id || padGlyphs(gp).label).split("(")[0].trim().slice(0, 34), b = (id) => input.bindings.label(id, { device: "pad" });
  setStatus(`${label} connected. ${b("gas")} is the gas, ${b("brake")} the brake.`, "ok");
});
addEventListener("gamepaddisconnected", (e) => {
  haptics.stop();
  const remaining = input.activeHandheldPad();
  if (started && !frozen && !menu.open && !config.open && lastInputSource === "gamepad" && !remaining) {
    showMenu("Paused", "Controller disconnected. Reconnect it or resume with keyboard.");
  } else if (!remaining && e.gamepad && isHandheldPad(e.gamepad)) {
    setStatus("Controller disconnected");
  }
});
const padMenu = new PadMenu(), padPages = ["shareDialog", "keysDialog", "driverDialog", "circuits", "fault"].map($), isOpen = (d) => d.open;
function cycleGridTab(dir) {
  const tabs = ["trialTab", "raceTab", "practiceTab", "boardTab"].map($).filter((b) => !b.hidden);
  const cur = Math.max(0, tabs.findIndex((b) => b.getAttribute("aria-pressed") === "true"));
  tabs[(cur + dir + tabs.length) % tabs.length].click();
  document.activeElement?.blur?.(); // the new page starts with its own first button
}
function moveMenuFocus(dir) {
  const btns = [...document.querySelectorAll("#menu .actions button")].filter((b) => !b.hidden && !b.disabled);
  if (!btns.length) return;
  const idx = btns.indexOf(document.activeElement);
  const next = idx < 0 ? (dir > 0 ? 0 : btns.length - 1) : (idx + dir + btns.length) % btns.length;
  btns[next].focus({ preventScroll: true });
}
function activateMenuButton() {
  const btns = [...document.querySelectorAll("#menu .actions button")].filter((b) => !b.hidden && !b.disabled);
  if (!btns.length) return;
  const active = btns.includes(document.activeElement)
    ? document.activeElement
    : btns.find((b) => b.classList.contains("primary")) ?? btns[0];
  active.click();
}
function cycleSetupTab(dir) {
  const tabs = [...document.querySelectorAll('#settingsTabs [role="tab"]')];
  if (!tabs.length) return;
  const cur = Math.max(0, tabs.findIndex((t) => t.getAttribute("aria-selected") === "true"));
  tabs[(cur + dir + tabs.length) % tabs.length].click();
}
function pollGamepadUI(dtMs = 16.67) {
  glancePadYaw = 0;
  if (input.kbAssist.keyboardOnly || graphicsLost || preparing) {
    resetPrevPad();
    return;
  }
  const pad = input.activeHandheldPad();
  if (!pad) {
    resetPrevPad();
    return;
  }
  syncPadLegend(pad);
  const np = input.readHandheldUI();
  if (!np) {
    resetPrevPad();
    return;
  }
  const now = performance.now();
  const southEdge = np.south && !_prevPad.south;
  const eastEdge = np.east && !_prevPad.east;
  const westEdge = np.west && !_prevPad.west;
  const northEdge = np.north && !_prevPad.north;
  const lbEdge = np.lb && !_prevPad.lb;
  const rbEdge = np.rb && !_prevPad.rb;
  const viewEdge = np.view && !_prevPad.view;
  const menuEdge = np.menu && !_prevPad.menu;
  const upEdge = np.dpadUp && !_prevPad.up;
  const downEdge = np.dpadDown && !_prevPad.down;
  const leftEdge = np.dpadLeft && !_prevPad.left;
  const rightEdge = np.dpadRight && !_prevPad.right;
  _prevPad.south = np.south;
  _prevPad.east = np.east;
  _prevPad.west = np.west;
  _prevPad.north = np.north;
  _prevPad.lb = np.lb;
  _prevPad.rb = np.rb;
  _prevPad.view = np.view;
  _prevPad.menu = np.menu;
  _prevPad.up = np.dpadUp;
  _prevPad.down = np.dpadDown;
  _prevPad.left = np.dpadLeft;
  _prevPad.right = np.dpadRight;
  if (finishFilm) {
    if (southEdge || eastEdge || menuEdge) skipCheckeredBanner();
    else if (westEdge) toPits.click();
    return;
  }
  if (online?.open || document.body.classList.contains("loading")) return; // nothing is operated behind the loading picture

  // Left-stick menu navigation with comfortable 220 ms repeat
  const stickX = np.steerX < -0.58 ? -1 : np.steerX > 0.58 ? 1 : 0;
  const stickY = np.steerY < -0.58 ? -1 : np.steerY > 0.58 ? 1 : 0;
  let navX = (rightEdge ? 1 : 0) - (leftEdge ? 1 : 0);
  let navY = (downEdge ? 1 : 0) - (upEdge ? 1 : 0);
  const page = padPages.find(isOpen);
  if (menu.open || turnsDialog.open || config.open || page || !started) {
    if (stickX !== 0 && (stickX !== _prevPad.stickDirX || now >= _prevPad.stickRepeatAt)) {
      navX ||= stickX;
      _prevPad.stickRepeatAt = now + 220;
    }
    if (stickY !== 0 && (stickY !== _prevPad.stickDirY || now >= _prevPad.stickRepeatAt)) {
      navY ||= stickY;
      _prevPad.stickRepeatAt = now + 220;
    }
  }
  _prevPad.stickDirX = stickX;
  _prevPad.stickDirY = stickY;

  const typing = !!document.activeElement?.closest?.("input[type='text'],textarea");

  // 1. Setup modal open
  if (config.open) {
    if (lbEdge) cycleSetupTab(-1);
    else if (rbEdge) cycleSetupTab(1);
    else if (eastEdge || menuEdge) config.close();
    else if (navX || navY) padMenu.move($("setupBody"), navX, navX ? 0 : navY);
    else if (southEdge) padMenu.press($("setupBody"));
    return;
  }

  // 2. Corner Practice or Circuit Picker modal open
  if (turnsDialog.open) {
    if (eastEdge || menuEdge) turnsDialog.close();
    else if (navX < 0) $("prevTurn")?.click();
    else if (navX > 0) $("nextTurn")?.click();
    else if (southEdge) $("driveTurn")?.click();
    else if (westEdge) $("watchTurn")?.click();
    return;
  }
  if (page) {
    if (navX || navY) padMenu.move(page, navX, navX ? 0 : navY);
    else if (southEdge) padMenu.press(page, page.querySelector(".primary"));
    else if ((eastEdge || menuEdge) && page.id !== "fault") page.close();
    return;
  }

  // 3. Replay / Photo mode
  if (raceReplayViewer) {
    if (menuEdge || eastEdge) exitRaceReplay();
    else if (southEdge) toggleRaceReplay();
    else if (northEdge) cycleCamera();
    else if (westEdge) cycleBroadcastFocus(1);
    else if (lbEdge || leftEdge) {
      raceReplayViewer.timeSec = Math.max(raceReplayViewer.startTime, raceReplayViewer.timeSec - 3.0);
      snapCamera = snapLens = true;
      syncRaceReplayTransport();
    } else if (rbEdge || rightEdge) {
      raceReplayViewer.timeSec = Math.min(raceReplayViewer.endTime, raceReplayViewer.timeSec + 3.0);
      snapCamera = snapLens = true;
      syncRaceReplayTransport();
    }
    return;
  }
  if (viewer) {
    if (menuEdge || eastEdge) {
      if (photo.active) photo.close();
      else exitReplay(false);
    } else if (!photo.active) {
      if (southEdge) $("playRecording")?.click();
      else if (northEdge) $("reviewCamera")?.click();
      else if (lbEdge || leftEdge) controls.key({ code: "ArrowLeft", target: document.body, preventDefault() {} });
      else if (rbEdge || rightEdge) controls.key({ code: "ArrowRight", target: document.body, preventDefault() {} });
    }
    return;
  }

  if (restartPage.open) {
    if (navX || navY) padMenu.move(restartPage.dialog, navX, navX ? 0 : navY);
    else if (southEdge) padMenu.press(restartPage.dialog, restartPage.dialog.querySelector(".primary"));
    return;
  }
  if (gridPause.open) {
    if (navY) padMenu.move(gridPause, 0, navY, $("gridContinue"));
    else if (southEdge && padMenu.at(gridPause) === $("gridLeave")) $("gridLeave").click();
    else if (southEdge || eastEdge || menuEdge) $("gridContinue").click();
    return;
  }

  // 4. Pause / Lap-Complete / Race-Finish menu
  if (menu.open) {
    if (typing) {
      if (eastEdge || menuEdge) document.activeElement.blur();
      return;
    }
    const at = padMenu.at(menu);
    if (navY) padMenu.move(menu, 0, navY, menu.querySelector(".actions .primary:not([hidden])"));
    else if (navX && at && !at.closest(".actions")) padMenu.move(menu, navX, 0);
    else if (navX) moveMenuFocus(navX);
    else if (southEdge) { if (!padMenu.press(menu)) activateMenuButton(); }
    else if (eastEdge || menuEdge) {
      if (frozen) leaveTrack();
      else { resuming = true; menu.close(); }
    } else if (viewEdge) {
      restartSession();
    }
    return;
  }

  // 5. Title screen / Starting Grid (full controller navigation + right-stick showroom orbit)
  if (!started) {
    if (typing) {
      if (eastEdge || menuEdge) document.activeElement.blur();
      return;
    }
    if (lbEdge) { cycleGridTab(-1); return; }
    if (rbEdge) { cycleGridTab(1); return; }
    const practicePage = !$("practicePage").hidden, raceSetup = raceSettings.sessionMode === "ai_race";
    if (practicePage || raceSetup || !$("board").hidden) {
      const go = practicePage ? null : $("drive"), first = document.querySelector(practicePage ? "#pcGuide" : $("board").hidden ? '#rcSkill [aria-pressed="true"]' : "#entries button");
      if (eastEdge) { if (!$("board").hidden) boardView(false); else $("trialTab").click(); }
      else if (menuEdge && go) go.click();
      else if (navX || navY) padMenu.move($("grid"), navX, navX ? 0 : navY, first);
      else if (southEdge) padMenu.press($("grid"), go ?? first);
      else if (northEdge) cycleCamera();
      else if (viewEdge) showSetup();
      return;
    }
    if (!gridBlocked()) {
      const dtSec = Math.min(0.05, Math.max(0, dtMs / 1000));
      if (Math.abs(np.rightX) > 0.12 || Math.abs(np.rightY) > 0.12) {
        orbit.yaw -= np.rightX * 115 * dtSec;
        orbit.pitch = Math.max(-10, Math.min(72, orbit.pitch + np.rightY * 55 * dtSec));
      }
      if (southEdge || menuEdge) {
        startFirstRun();
      } else if (leftEdge || rightEdge) {
        const idx = TEAM_LIVERIES.findIndex((t) => t.id === activeTeamLivery.id);
        const dir = rightEdge ? 1 : -1;
        const next = TEAM_LIVERIES[(Math.max(0, idx) + dir + TEAM_LIVERIES.length) % TEAM_LIVERIES.length];
        if (next) selectTeamLivery(next.id);
      } else if (upEdge || downEdge) {
        cycleLight();
      } else if (northEdge) {
        cycleCamera();
      } else if (westEdge) {
        input.setGearMode(!input.gearAuto);
      } else if (viewEdge) {
        showSetup();
      }
    }
    return;
  }

  // 6. Live On-Track Driving shortcuts (steer/pedals/handbrake/shift run at 400 Hz in input.js)
  // Read the choice after updating _prevPad so a held button cannot also change
  // the lighting or telemetry when the suggestion disappears.
  if (input.answerHelp?.(upEdge, leftEdge)) return;
  // Right-stick glance left / right / rear-view while racing
  if (np.rightY > 0.58 && Math.abs(np.rightX) < 0.45) {
    glancePadYaw = Math.PI;
  } else if (Math.abs(np.rightX) > 0.20) {
    const mag = (Math.abs(np.rightX) - 0.20) / 0.80;
    glancePadYaw = -Math.sign(np.rightX) * mag * 1.24; // +left, -right (chassis +Y yaw)
  }
  if (menuEdge) {
    showMenu();
  } else if (viewEdge) {
    restartSession();
  } else if (northEdge) {
    cycleCamera();
  } else if (np.pitAction) {
    handlePitAction(np.pitAction);
  } else if (np.pageAction) {
    cycleMfdPage();
  } else if (np.practiceAction) {
    pointAction(np.practiceAction);
  } else if (eastEdge) {
    input.setGearMode(!input.gearAuto);
  } else if (leftEdge) {
    $("drivingLine")?.click();
    setStatus($("drivingLine")?.checked ? "Racing line on" : "Racing line off");
  } else if (upEdge) {
    cycleLight();
  }
}
let snapLens = true;
let fov = 62; // per-seat FOV, smoothed toward its target each frame
let fovBase = 62;
let fovDyn = 0;

const coverage = broadcastPlan(track, guide, {
  ...(ambience.userData.city ? { heliHeight: 22, wallAt: TOWN_WALL_AT } : null),
  colliders: ambience.userData.worldColliders, // a camera stands where it can see the car
  trees: ambience.userData.forest?.planted,
});

function setTvMicRight(mode) {
  const onAir = mode === "tv" && !photo.active && (raceReplayViewer || !_pitCamBlend);
  return tvMicDirection(_tvMicRight, _camRightVec, onAir ? camera.userData : null, track);
}

function liveTvRivals() {
  if (viewer || raceReplayViewer) return null;
  return netField?.rows ?? (isLiveAiRace() ? aiRace.cars : null);
}

// Use the same driver selection, lens and framing for the live feed and
// race review. The array keeps its seat order even if a driver disappears.
function chooseTvDriver(rivals, dt) {
  const player = _tvFocusPlayerSnap;
  if (tvManualFocusIdx !== null && !tvVisible(tvManualFocusIdx === -1 ? player : rivals[tvManualFocusIdx])) {
    tvManualFocusIdx = null;
    dronePlayerDefault = false;
    if (reviewFocusEl) reviewFocusEl.textContent = "Auto Cam";
  }
  const current = rivals[tvFocusIdx];
  const station = current ? current.station ?? aiRace.idxAt(current.s) : player.station;
  const shot = coverage.stations[station];
  _tvFocusOpts.atStationBoundary = snapCamera || shot !== tvPrevFocusStation;
  _tvFocusOpts.manualFocusIdx = tvManualFocusIdx;
  _tvFocusOpts.trackLength = player.trackLength;
  _tvFocusOpts.seek = snapCamera;
  tvPrevFocusStation = shot;
  const next = selectBroadcastFocusCar(player, rivals, tvFocusIdx, tvFocusHoldSec, dt, _tvFocusOpts);
  if (next.didSwitch) snapCamera = snapLens = true;
  tvFocusIdx = next.focusIdx;
  tvFocusHoldSec = next.holdTimerSec;
  return rivals[tvFocusIdx];
}

// The live AI reports a spin timer. The recording keeps its spin bit.
// A slow launch or a normal stop in pit lane needs no rescue camera.
function incidentView(focus, speed, station, driver, seconds) {
  if (driver.spinning || driver.spinTimer > 0 || driver.wreck) return true;
  const pit = driver.pitPhase ?? driver.pitState ?? netField?.world.pits?.[driver.i]?.state;
  if (driver.inPit || (pit && pit !== "track" && pit !== "approaching")) return false;
  if (Math.abs(speed) < 4 && seconds > 1) return true;
  // Measure across the road. The station can lag a moving car along it.
  const c = track.center[station], t = track.tangent[station], p = focus.position;
  const across = (p.x - c[0]) * t[2] - (p.z - c[2]) * t[0];
  return Math.abs(across) > (track.width[station] * .5 + 1) * Math.hypot(t[0], t[2]);
}

function filmDriver(focus, code, station, dt, rivals, inserts, seconds) {
  if (snapCamera || camera.userData.tvFocusObj !== focus) resetBroadcastDirector();
  camera.userData.tvFocusObj = focus;
  camera.userData.tvFocusCode = code;
  camera.userData.tvStation = station;
  const shot = coverage.shots[coverage.stations[station]];
  _tvInsertOpts.allowOnboard = inserts && tvDirectorMode;
  const insert = selectBroadcastInsert(shot, _tvTel, _tvInsertOpts);
  if (insert.mode !== "trackside") {
    _tvOnboardOpts.cornerTag = insert.cornerTag;
    _tvOnboardOpts.didCut = snapCamera || insert.didSwitch;
    _tvOnboardOpts.reverse = false;
    camera.userData.tvShot = null;
    if (_tvOnboardOpts.didCut) snapLens = true;
    return applyBroadcastOnboardCamera(camera, focus, insert.mode, _tvTel, _tvOnboardOpts);
  }
  let near = null, bestSq = 18 * 18;
  if (rivals) for (let i = -1; i < rivals.length; i++) {
    if (i === tvFocusIdx) continue;
    const other = i < 0 ? _tvFocusPlayerSnap : rivals[i];
    if (!tvVisible(other) || Math.abs(other.speed ?? other.v) < 1) continue;
    const body = i < 0 ? car : other.mesh;
    if (!body || Math.abs(body.position.y - focus.position.y) > 3) continue;
    const d2 = body.position.distanceToSquared(focus.position);
    if (d2 < bestSq) { bestSq = d2; near = body; }
  }
  // Only replace a blocked tripod. Keep seat selection, onboard inserts,
  // shot hysteresis and two-car framing with the broadcast director.
  const view = rescue?.medical?.incident;
  const incident = view && incidentView(focus, _tvTel.speed, station, rivals?.[tvFocusIdx] ?? _tvFocusPlayerSnap, seconds);
  const tripod = view && (incident || view.had)
    ? view.trackside(shot, focus, dt, incident, rivals, car, snapCamera || insert.didSwitch, station)
    : shot;
  const target = filmPass(camera, focus, tripod, dt, near, _tvTel);
  if (camera.userData.tvDidCut || insert.didSwitch) snapLens = true;
  return target;
}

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
const _impCarPos = new THREE.Vector3();
const _impCarQuat = new THREE.Quaternion();
const _impLinVel = new THREE.Vector3();
const _impAngVel = new THREE.Vector3();
const _impLocalNormal = new THREE.Vector3();
const _impWorldPos = new THREE.Vector3();
const _impWorldNormal = new THREE.Vector3();
const _scuffSnapPos = new THREE.Vector3();
const _scuffSnapNorm = new THREE.Vector3();
const _wheelBlowoutPos = new THREE.Vector3();
const _carLinVelVec = new THREE.Vector3();
const _scrapeWorldPos = new THREE.Vector3();
const _damagePlumes = { radiatorDmg: 0, radDmgL: 0, radDmgR: 0, engineDmg: 0, overallDmg: 0, scrapeIntensity: 0, scrapeWorldPos: _scrapeWorldPos };
const _suspDamageState = { wheelDamage: new Float32Array(4), wheelDetached: [false, false, false, false] };
let lastPartFlags = 0;
let lastCrackLevel = 0;

const _impAudioCb = {
  onBounce: (intensity, material, pan, wing) => audio.debrisBounce?.(intensity, material, pan, wing),
  onPartDetach: (partName, pan) => audio.partDetach?.(partName, pan),
};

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

/** Trigger stereo tire-blowout audio & rubber blowout VFX for any newly-sheared wheel bits (10..13). */
function notifyDetachedWheels(prevMask, nextMask, currS) {
  const newWheelBits = ((nextMask & ~prevMask) >>> 0) & (0xf << 10);
  if (newWheelBits === 0) return;
  if (started && !viewer && !raceReplayViewer && !carGivenUp && !after.out.red && currS.speed > 3)
    engineer.notifyWheelLoss(newWheelBits, performance.now() * .001);
  for (let w = 0; w < 4; w++) {
    if ((newWheelBits & (1 << (10 + w))) === 0) continue;
    const wm = wheelMeshes[w];
    if (wm) {
      _wheelBlowoutPos.copy(wm.position);
    } else if (currS?.wheels?.[w]?.pos) {
      const wp = currS.wheels[w].pos;
      _wheelBlowoutPos.set(wp[0], wp[1], wp[2]);
    } else {
      _wheelBlowoutPos.copy(_impCarPos);
    }
    // 0=FR (-X -> right ear +), 1=FL (+X -> left ear -), 2=RR (+), 3=RL (-)
    const wheelPan = (w === 0 || w === 2) ? 0.72 : -0.72;
    audio.playTireBlowout?.(wheelPan, 1.0);
    const blowoutGroundY = ambience.userData.sampleGroundHeight?.(_wheelBlowoutPos.x, _wheelBlowoutPos.z) ?? null;
    effects.emitTireBlowout?.(_wheelBlowoutPos, blowoutGroundY);
  }
}

const _kncPos = new THREE.Vector3(), _kncQuat = new THREE.Quaternion(), _kncVel = new THREE.Vector3(), _kncSpin = new THREE.Vector3();
/** A coach that is shoved into a sign breaks the sign: seen and heard, but the car feels nothing of it. */
function showKnockOns() {
  const list = sim.secondaryImpacts?.();
  for (let i = 0; list && i < list.length; i++) {
    const ev = list[i], struck = describeStruck(ev);
    _kncPos.set(ev.worldPos[0], ev.worldPos[1], ev.worldPos[2]);
    _kncVel.set(-ev.worldNormal[0], -ev.worldNormal[1], -ev.worldNormal[2]).multiplyScalar(ev.approachSpeed);
    destruction.handleImpact(ev, _kncPos, _kncQuat, _kncVel, _kncSpin, null);
    if (struck.tag) audio.structureCrash?.(struck.tag, Math.min(1, ev.approachSpeed / 22), _kncPos);
  }
}

/** Process authoritative ABI 1.6 impact events + part detachments + JBeam crush. */
function detectImpact(prevS, currS) {
  showKnockOns();
  const impacts = sim.impacts?.();
  if (impacts && impacts.length > 0) {
    // World pose matching poseGroup() (+SHELL_Y along car up) for seamless part handoff
    _impCarQuat.set(currS.quat[0], currS.quat[1], currS.quat[2], currS.quat[3]);
    _impCarPos.set(currS.pos[0], currS.pos[1], currS.pos[2]);
    _dv.set(0, SHELL_Y, 0).applyQuaternion(_impCarQuat);
    _impCarPos.add(_dv);
    _impLinVel.set(prevS.linVel[0], prevS.linVel[1], prevS.linVel[2]);
    if (prevS.angVel) _impAngVel.set(prevS.angVel[0], prevS.angVel[1], prevS.angVel[2]);
    else _impAngVel.set(0, 0, 0);
    _iq.copy(_impCarQuat).invert();
    const nowMs = performance.now();

    for (let i = 0; i < impacts.length; i++) {
      const ev = impacts[i];
      const isBreakable = ev.colliderKind === 5 || ev.colliderKind === 6 || ev.colliderKind === 7;
      const isFrangible = ev.colliderKind === 5 || ev.colliderKind === 6;
      const struck = describeStruck(ev);
      // Something loose is felt by its weight: a folding table is a knock, a motorhome is a wall
      const give = ev.colliderKind === 10 && struck.mass > 0 ? Math.min(1, (2 * struck.mass) / (struck.mass + CAR_MASS)) : 1;

      const cid = ev.colliderId ?? -1;
      const sev = Math.min(1.5, Math.max(0.16, (ev.approachSpeed / 22) * give));
      // The other car's world velocity is needed to distinguish a rub
      // from equal-speed running. Its sim contact ID uses one-based seats.
      const seat = (cid & 0x0fffffff) - 1;
      const other = ev.colliderKind === 9 ? (netField ? netField.world.states[seat] : aiRace.cars[seat]) : null;
      audio.vehicleImpact(ev, sev, prevS, other, struck.tag);
      if (ev.colliderKind === 9 && ev.approachSpeed < 0.5) continue;
      const afterMs = _impactVisAfter.get(cid) ?? 0;
      const prevSpd = _impactVisSpeed.get(cid) ?? 0;
      if (!isBreakable && nowMs < afterMs && ev.approachSpeed <= prevSpd * 1.35) {
        continue;
      }
      _impactVisAfter.set(cid, nowMs + 28);
      _impactVisSpeed.set(cid, ev.approachSpeed);

      _impWorldPos.set(ev.worldPos[0], ev.worldPos[1], ev.worldPos[2]);
      _impWorldNormal.set(ev.worldNormal[0], ev.worldNormal[1], ev.worldNormal[2]);
      if (_impWorldNormal.lengthSq() > 1e-6) _impWorldNormal.normalize();
      else _impWorldNormal.set(0, 1, 0);

      _impLocalNormal.copy(_impWorldNormal).applyQuaternion(_iq);
      if (_impLocalNormal.lengthSq() > 1e-6) _impLocalNormal.normalize();
      else _impLocalNormal.set(0, 0, -1);

      const feelSev = isFrangible ? sev * 0.25 : sev;
      cockpitFeel.triggerImpact?.(_impLocalNormal.x, _impLocalNormal.y, _impLocalNormal.z, feelSev);
      triggerChaseShake(_impLocalNormal.x, _impLocalNormal.y, _impLocalNormal.z, feelSev);
      if (!isFrangible && feelSev > 0.22) {
        _impactChroma = Math.min(1, Math.max(_impactChroma, feelSev * 0.72));
      }

      const rub = isPanelRub(ev);
      if ((!isFrangible || ev.approachSpeed > 8.0) && !rub) {
        crumple.applyPointImpact(ev.localPos, _impLocalNormal, ev.approachSpeed * (isFrangible ? 0.18 : give), ev.material);
      }
      if (ev.colliderKind !== 9) keepLiveBlow(ev);
      if (!rub) {
        destruction.handleImpact(ev, _impCarPos, _impCarQuat, _impLinVel, _impAngVel, _impAudioCb);
      }
      // Crowd: stand smashing / fire near grandstands + gasp/panic (car contact handled in onCarContact)
      if (ev.colliderKind !== 9) {
        reactCrowdToCrash(_impWorldPos, _impWorldNormal, sev, ev.colliderKind, true, _impLinVel, struck);
        if (struck.tag) audio.structureCrash?.(struck.tag, Math.min(1.5, ev.approachSpeed / 22), _impWorldPos);
      }
      if ((ev.colliderKind === 1 || ev.colliderKind === 2 || ev.colliderKind === 4) && !struck.broken) {
        let barrierKind = 0;
        let scuffPos = _impWorldPos;
        let scuffNorm = _impWorldNormal;
        if (ambience.userData.snapScuffToBarrier) {
          barrierKind = ambience.userData.snapScuffToBarrier(
            _impWorldPos,
            _impWorldNormal,
            _impCarPos,
            _scuffSnapPos,
            _scuffSnapNorm,
          );
          scuffPos = _scuffSnapPos;
          scuffNorm = _scuffSnapNorm;
        }
        const scuffGroundY = ambience.userData.sampleGroundHeight?.(scuffPos.x, scuffPos.z) ?? null;
        effects.addWallScuff?.(scuffPos, scuffNorm, sev, ev.material, scuffGroundY, barrierKind);
      }
      if (isCockpitLike(cameraMode) && !isFrangible && sev > 0.35) {
        effects.emitCockpitShrapnel?.(sev);
      }
      haptics.impact(isFrangible ? sev * 0.30 : sev);
    }

    const partFlags = sim.partFlags?.() ?? 0;
    if (partFlags !== lastPartFlags) {
      const prevPartFlags = lastPartFlags;
      lastPartFlags = partFlags;
      notifyDetachedWheels(prevPartFlags, partFlags, currS);
      destruction.syncCarParts(partFlags, _impCarPos, _impCarQuat, _impLinVel, _impAngVel, wheelMeshes, crumple, _impAudioCb, camera);
    }
    const dmgNow = sim.damage(0);
    if (dmgNow !== null) prevDamage = dmgNow;
    return;
  }

  // Sync any part detachments triggered without a fresh impact event (e.g. direct debug)
  const partFlags = sim.partFlags?.() ?? 0;
  if (partFlags !== lastPartFlags) {
    const prevPartFlags = lastPartFlags;
    lastPartFlags = partFlags;
    _impCarQuat.set(currS.quat[0], currS.quat[1], currS.quat[2], currS.quat[3]);
    _impCarPos.set(currS.pos[0], currS.pos[1], currS.pos[2]);
    _dv.set(0, SHELL_Y, 0).applyQuaternion(_impCarQuat);
    _impCarPos.add(_dv);
    _impLinVel.set(currS.linVel[0], currS.linVel[1], currS.linVel[2]);
    if (currS.angVel) _impAngVel.set(currS.angVel[0], currS.angVel[1], currS.angVel[2]);
    else _impAngVel.set(0, 0, 0);
    notifyDetachedWheels(prevPartFlags, partFlags, currS);
    destruction.syncCarParts(partFlags, _impCarPos, _impCarQuat, _impLinVel, _impAngVel, wheelMeshes, crumple, _impAudioCb, camera);
  }

  const dmg = sim.damage(0); // authoritative overall damage, or null on old binaries

  if (dmg !== null) {
    // --- fallback authoritative delta path (pre-1.6 binaries without impact ring) ---
    const delta = dmg - prevDamage;
    prevDamage = dmg;
    if (delta <= DAMAGE_DELTA_MIN) return;
    const severity = Math.min(1.5, delta * DAMAGE_SEV_SCALE);
    if (localCrushDir(prevS, currS) <= 1e-4) {
      const front = sim.damage(2) ?? 0, rear = sim.damage(3) ?? 0;
      _dv.set(0, 0, front >= rear ? -1 : 1);
    }
    cockpitFeel.triggerImpact?.(_dv.x, _dv.y, _dv.z, severity);
    triggerChaseShake(_dv.x, _dv.y, _dv.z, severity);
    if (severity > 0.22) _impactChroma = Math.min(1, Math.max(_impactChroma, severity * 0.65));
    crumple.applyImpact(_dv, severity);
    audio.impact(severity);
    haptics.impact(severity);
    effects.emitImpactSparks(car.position, severity);
    if (isCockpitLike(cameraMode) && severity > 0.35) effects.emitCockpitShrapnel?.(severity);
    return;
  }

  // --- fallback path (pre-1.3 binaries): Phase-1 Δvelocity trigger ---
  if (impactCooldown > 0) { impactCooldown--; return; }
  const dv = localCrushDir(prevS, currS);
  if (dv < IMPACT_DV) return;
  const severity = Math.min(1.5, (dv - IMPACT_DV) / IMPACT_SEV_SCALE + 0.25);
  cockpitFeel.triggerImpact?.(_dv.x, _dv.y, _dv.z, severity);
  triggerChaseShake(_dv.x, _dv.y, _dv.z, severity);
  if (severity > 0.22) _impactChroma = Math.min(1, Math.max(_impactChroma, severity * 0.65));
  crumple.applyImpact(_dv, severity);
  audio.impact(severity);
  haptics.impact(severity);
  effects.emitImpactSparks(car.position, severity);
  if (isCockpitLike(cameraMode) && severity > 0.35) effects.emitCockpitShrapnel?.(severity);
  impactCooldown = IMPACT_COOLDOWN;
}

/** Says why a lap is lost, and warns before it is. In a race the stewards speak about the limits of the track. */
function tellLap(told) {
  if (told.cause !== "wrong_way" && isLiveAiRace()) return;
  if (told.cause !== "wrong_way") signal("limit");
  const lost = told === lapWatch.lost;
  if (_hurtShown) return; // nobody asks about his lap now
  setStatus(lost ? `${told.text} ${pressReset()} to restart, or drive on to practise.` : told.text, lost ? "bad" : "warn");
  if (!lost) return;
  showOverlay(told.text.split(":")[0], { color: "var(--bad)", fontSize: "28px", hideAfterMs: 1800 }); // the line below says why, right after it
  if (audio.playTelemetryChime) audio.playTelemetryChime("invalid");
  else audio.beep(220, 250, "sawtooth");
}
let _offShown = "", _wrongShown = false, _treadShown = null, _judgedShown = 0;
/** The two signs of the lap watch. They are written only when something about them changes. */
function drawLapSigns() {
  const live = started && !viewer && !raceReplayViewer && !drill && !frozen && !carGivenUp;
  const off = live && lapWatch.offTrack ? (isLiveAiRace() ? "" : lapWatch.hint) || "Off track" : "", wrong = live && lapWatch.wrongWay;
  if (off !== _offShown) {
    _offShown = off;
    $("offTrack").hidden = !off;
    if (off) $("offTrack").textContent = off;
  }
  if (wrong !== _wrongShown) $("wrongWay").hidden = !(_wrongShown = wrong);
  // A race in numbers under the pedals: the tread left on the worst tyre and the warnings for leaving the track
  const race = live && isLiveAiRace(), judged = race && aiRace.stewards.mode !== "off" ? aiRace.stewards.player.times : 0;
  const tread = race && aiRace.tyreWearRate > 0 ? Math.round(100 - 100 * Math.max(sim.tireWear(0), sim.tireWear(1), sim.tireWear(2), sim.tireWear(3))) : null;
  if (tread !== _treadShown || judged !== _judgedShown) {
    _treadShown = tread; _judgedShown = judged;
    screens.slots({ wear: tread, limits: judged ? { text: `Off the track: ${judged} of 3`, warn: judged > 1 } : null });
  }
}

/** What a race allows, and how the driver wants the battery used: straight mode is available to every car in a dry zone. */
function raceFlags(flags, raw) {
  if (!aiRace.playerDrsEligible || aiRace.vsc?.active) flags &= ~FLAG.DRS;
  if (_ersUserMode === "HARVEST" || aiRace.vsc?.active) flags &= ~FLAG.BOOST;
  else if (_ersUserMode === "OVERTAKE" && raw.throttle > 0.5 && !(raw.brake > 0.02) && curr.speed > 12
    && Math.max(curr.wheels[2].slipRatio, curr.wheels[3].slipRatio) < 0.1) flags |= FLAG.BOOST;
  return flags;
}
/** Step physics by dtMs of wall time. Apart from the frame, so that tests can step it when frames are throttled. */
function advance(dtMs, frameEndMs = Infinity, betweenFrames = false) {
  if (graphicsLost || viewer || raceReplayViewer || preparing || !started || !running()) return;
  const match = online?.race;
  if (match && match.phase !== "lights" && match.phase !== "live") return;
  if (countdownMs > 0) {
    if (match) countdownMs = dtMs + Math.max(0, match.remaining);
    // Skip-on-input: an eager driver cuts the theater short. Pure client-side
    // presentation — the lap still starts at tick 0 from rest.
    let raw;
    if (inputOverride) {
      runTainted = true;
      raw = inputOverride(curr);
    } else if (match?.phase === "live" && match.latest) {
      // The first live frame may already have consumed several control
      // deadlines. Sampling again would drain keys from the next group.
      const q = match.latest;
      raw = { throttle: q.throttle / 65535, brake: q.brake / 65535, handbrake: !!(q.flags & FLAG.HANDBRAKE),
        steer: q.steer / 32767, source: lastInputSource };
    } else {
      raw = input.sample(dtMs / 1000, curr, frameEndMs);
    }
    lastInputSource = raw.source ?? "keyboard";
    const nextCountdownMs = countdownMs - dtMs;
    let lit = 0;
    if (nextCountdownMs > 0) {
      if (countdownTotalMs >= 2000) {
        const elapsed = Math.max(0, countdownTotalMs - nextCountdownMs);
        const lightBuildMs = isLiveAiRace() ? Math.min(3500, countdownTotalMs) : countdownTotalMs;
        lit = Math.min(5, Math.max(1, Math.floor((elapsed / lightBuildMs) * 5) + 1));
      } else {
        lit = 5;
      }
    }
    const holdingClutch = raw.brake > 0.15 || Boolean(raw.handbrake);
    if (isLiveAiRace()) {
      // Standing start: the player builds clutch launch revs on the grid
      // while all 5 red lights build (700 ms/pod) and hold unpredictably before Lights Out!
      // Calibrated so Shift+W (LAUNCH_FINE_THROTTLE = 0.58) lands squarely at ~4,900 RPM inside 4,200–5,600!
      lastThrottle = raw.throttle;
      lastBrake = raw.brake;
      lastHandbrake = Boolean(raw.handbrake);
      const dtS = Math.min(0.05, dtMs * 0.001);
      const revTarget = Math.min(7350, 950 + raw.throttle * 6810) + (raw.throttle > 0.72 ? Math.sin(performance.now() * 0.055) * 140 : 0);
      gridLaunchRpm += (revTarget - gridLaunchRpm) * Math.min(1, dtS * (revTarget > gridLaunchRpm ? 9.5 : 5.5));
      // The game holds the clutch on the grid, so the gas alone only raises the revs: no offence. Who holds the car on the
      // brake himself and lets go of it on the gas while the lights are on has jumped the start.
      if (holdingClutch) gridHeldBrakeDuringBuild = true;
      else if (lit >= 3 && gridHeldBrakeDuringBuild && raw.throttle > 0.35) aiJumpStartFlagged = true;
      aiRace.stepPhysics(dtS, sim, curr, false, lit);
    } else if (!drill) {
      lastThrottle = raw.throttle;
      lastBrake = raw.brake;
      lastHandbrake = Boolean(raw.handbrake);
      if (holdingClutch) {
        // Clutch-launch practice on Time Trial grid (pure client theater — LAPLOG tick 0 unchanged!)
        const dtS = Math.min(0.05, dtMs * 0.001);
        const revTarget = Math.min(7350, 950 + raw.throttle * 6810) + (raw.throttle > 0.72 ? Math.sin(performance.now() * 0.055) * 140 : 0);
        gridLaunchRpm += (revTarget - gridLaunchRpm) * Math.min(1, dtS * (revTarget > gridLaunchRpm ? 9.5 : 5.5));
      } else if (!match && (raw.throttle >= 0.5 || Math.abs(raw.steer) > 0.5)) {
        countdownMs = Math.min(countdownMs, 1);
      }
    }
    countdownMs -= dtMs;
    const cdEl = $("countdown");
    cdEl.classList.add("launch");
    cdEl.style.display = "block";
    // Synchronized 5-pod start lights gantry (700 ms/pod = 3.5 s + random 450–1900 ms hold on AI standing start;
    // instant 5 red pods on quick 400 ms R-restarts; authentic lights-out on GO!).
    if (countdownMs > 0) {
      currentCountdownLit = lit;
      cdEl.classList.remove("go");
      cdEl.textContent = !isLiveAiRace() ? "Get ready" : lit < 5 ? "Wait" : "Ready";
      ambience.userData.setStartLights?.(lit, false);
      syncStartGantry(lit, false, true);
      if (lit !== countdownLitN) {
        countdownLitN = lit;
        if (audio.playStartLight) audio.playStartLight(lit, false);
        else audio.beep(680, 90, "sine", 0.14);
        haptics.triggerPulse?.(0.18 + lit * 0.04, 0.10, 35);
      }
    } else {
      currentCountdownLit = 0;
      cdEl.classList.add("go");
      cdEl.textContent = isLiveAiRace() ? "Lights out" : "Go";
      const launchInWindow = gridLaunchRpm >= 4200 && gridLaunchRpm <= 5600;
      const launchQuality = !isLiveAiRace() && !holdingClutch ? 1.0
        : launchInWindow ? 1.25
          : (gridLaunchRpm >= 3200 && gridLaunchRpm <= 6500 ? 0.92 : 0.65);
      if (!drill) {
        lightsOutTick = ticks.length;
        launchArmed = true;
        launchReactionMs = null;
        gridTrigger = launchTrigger(lastThrottle, lastBrake, lastHandbrake);
      }
      if (isLiveAiRace()) {
        aiRace.goGreen();
        if (aiJumpStartFlagged) {
          aiRace.stewards.add(aiRace, { reason: "jump_start", what: "Jump start", seconds: 5 });
          audio.playTelemetryChime?.("pit_speeding");
          showLaunchPill("Jump start", "5 seconds penalty", true, true);
          engineer.emit("jump_start", nextJumpStartLine(), ENGINEER_PRIORITY.CRITICAL, performance.now() * 0.001);
        }
      }
      if (audio.playStartLight) audio.playStartLight(5, true);
      else audio.beep(880, 260, "sine", 0.16);
      if (!drill) crowdLife?.notify?.("lights_out");
      if (isLiveAiRace()) audio.trackside.event("start", car.position);
      cockpitFeel.triggerLaunch?.(launchQuality);
      haptics.triggerPulse?.(0.55, 0.35, 95);
      ambience.userData.setStartLights?.(0, false);
      syncStartGantry(0, true, true);
      goLightUntil = performance.now() + 1400;
      setStatus("");
      gantryFadedForLap = false;
      clearTimeout(countdownHideTimer);
      countdownHideTimer = setTimeout(() => {
        // Wall-clock fallback (paired with deterministic sim-time guard in advance()/drawFrame()).
        fadeStartGantryForLap();
      }, 700);
    }
    // The local grid has already sampled all due commands on the GO
    // paint. Use its budget now, so a slow second paint cannot erase
    // the launch. Duels still follow the peer clock.
    if ((!match?.practice && !match?.rollback) || match.phase !== "live" || countdownMs > 0) return;
  }
  if (frozen) return;
  if (match?.rollback) {
    const rb = match.rollback;
    // 1. Drain verified inputs on the authoritative confirmed world first.
    while (match.budget >= DT_MS && match.phase === "live") {
      const pair = match.step(graphics.control);
      if (!pair) break;
      const verifiedState = match.world.states[match.seat];
      if (match.world.lastLapTick[match.seat] === match.world.tick) {
        const lapTicks = match.world.tick - raceLapStartTicks;
        finishRaceMinis(lapTicks);
        raceTiming.crossing(lapTicks, sectorTicks, sectorCount, DT_MS);
        if (!match.world.result) {
          raceLapStartTicks = match.world.tick;
          prevCpMask = 0;
          sectorTicks = [];
          resetLiveMiniSectors();
          renderSectors([]);
        }
      } else if (verifiedState.checkpoints & ~prevCpMask) {
        prevCpMask = verifiedState.checkpoints;
        sectorTicks.push(match.world.tick - raceLapStartTicks);
        const durations = sectorTicks.map((t, i) => t - (sectorTicks[i - 1] ?? 0));
        renderSectors(durations);
        raceTiming.split(durations.length - 1, durations.at(-1));
      }
    }
    if (match.phase !== "live") {
      rb.reconcileFinal();
      prev = rb.prevStates[match.seat];
      curr = rb.currStates[match.seat];
      netField?.sync(rb.prevStates, rb.currStates);
      acc = 0;
      return;
    }
    // 2. Sync on any misprediction and step predicted display world immediately.
    if (!betweenFrames) {
      const ticksBeforeRb = ticks.length;
      rb.syncAndPredict(match, match.now(), (pw) => {
        const own = pw.inputs[match.seat];
        const status = pw.status[match.seat];
        const raw = {
          throttle: own.throttle / 65535,
          brake: own.brake / 65535,
          handbrake: !!(own.flags & FLAG.HANDBRAKE),
          steer: own.steer / 32767,
          source: lastInputSource,
        };
        lastPreLimThrottle = raw.throttle;
        lastThrottle = raw.throttle;
        lastBrake = raw.brake;
        lastHandbrake = raw.handbrake;
        const wasOff = lastOffTrack;
        lastOffTrack = (status & STATUS.OFF_TRACK) !== 0;
        lastSteer = own.steer / 32767;
        _boostHeld = (own.flags & FLAG.BOOST) !== 0;
        prev = rb.prevStates[match.seat];
        curr = pw.states[match.seat];
        if (lastOffTrack && !wasOff && offTrackAt.length < 40) offTrackAt.push(curr.lapProgress);
        if (status & STATUS.LIMITS) lapLimits = true;
        ticks.push(own);
        audioRotors.observe(curr, sim, own, DT_MS * .001, (sim.wet ?? wet) ? 1 : 0, runCar?.bias ?? 0);
        if (curr.speed > lapTopSpeedMps) lapTopSpeedMps = curr.speed;
        if (launchArmed) observeLaunch(raw, curr.speed);
        let subBumpstopNow = 0;
        {
          const gNow = sim.gear?.() ?? prevSubGear;
          const shiftPulse = gNow !== prevSubGear ? 1 : 0;
          if (gNow !== prevSubGear) _ffbShiftDir = gNow > prevSubGear ? 1 : -1;
          prevSubGear = gNow;
          roadSample.sample(curr, sim, haptics, shiftPulse);
          if (roadWatch) { roadWatch.tick(curr, roadSample.loads, roadThingCue); roadGrain = .5 * (sim.tireTexture(0) + sim.tireTexture(1)); }
          const rates = roadSample.rate;
          const dFR = rates[0], dFL = rates[1], dRR = rates[2], dRL = rates[3];
          const bumpstopNow = roadSample.stop;
          subBumpstopNow = bumpstopNow;
          if (bumpstopNow > _lastSubBumpstop) _lastSubBumpstop = bumpstopNow;
          const maxVelNow = Math.max(Math.abs(dFR), Math.abs(dFL), Math.abs(dRR), Math.abs(dRL));
          if (maxVelNow > _feelShock.maxVel) _feelShock.maxVel = maxVelNow;
          if (bumpstopNow > _feelShock.bumpstop) _feelShock.bumpstop = bumpstopNow;
          const asymNow = 0.5 * (dFL + dRL) - 0.5 * (dFR + dRR);
          if (Math.abs(asymNow) > Math.abs(_feelShock.asymVel)) _feelShock.asymVel = asymNow;
          const sr0 = roadSample.ratio[0], sr1 = roadSample.ratio[1];
          lastKerbDelta += (Math.max(-1, Math.min(1, (dFL - dFR) * 0.14)) - lastKerbDelta) * 0.25;
          _ffbHints.frontLock = (lastBrake > 0.20 && curr.speed > 6)
            ? Math.max(0, Math.min(1, (-Math.min(sr0, sr1) - 0.13) / 0.24)) : 0;
        }
        leaveTyreMarks(track, aiRace, false, pw, curr, sim, lastBrake,
          (pw.pits?.[match.seat]?.onPitAsphalt ?? pitMgr.onPitAsphalt) || playerCarTaken(), lighting.wetness, netField?.trails);
        const rackNm = sim.ffbTorque();
        lastRackNm = rackNm;
        const lockDeg = input.rimActive ? wheelLockDeg(input.steerSettings) : RIM_LOCK_DEG;
        const excludeFromAuto = lastOffTrack || pitMgr.onPitAsphalt || after.out.cut || carGivenUp ||
          sim.impacts?.().length > 0 || sim.damage(0) > DAMAGE_DELTA_MIN || Math.abs(curr.speed - prev.speed) > IMPACT_DV;
        rackTrace.record(rackNm, curr.speed, own.steer, excludeFromAuto, lockDeg);
        const drivingWheel = ffb && !input.kbAssist.keyboardOnly;
        if (drivingWheel) for (let wi = 0; wi < 4; wi++) _wheelDmgArr[wi] = sim.wheelDamage?.(wi) ?? 0;
        wheelContact.sample(curr, sim, _wheelDmgArr);
        if (drivingWheel) {
          const fade = Math.min(1, Math.max(0, (curr.speed - 1.5) / 3));
          _ffbHints.kerbDelta = lastKerbDelta * fade;
          _ffbHints.frontUndersteer = roadSample.frontUndersteer * fade;
          _ffbHints.speedMps = curr.speed;
          _ffbHints.steer = lastSteer;
          _ffbHints.yawRate = curr.angVel?.[1] ?? 0;
          _ffbHints.rawSteer = after.out.cut || carGivenUp || !input.rimActive ? null : input.onlineRimSteer();
          _ffbHints.rimTimeMs = frameEndMs;
          _ffbHints.frontUtil = roadSample.frontUtil;
          _ffbHints.shiftDir = _ffbShiftDir;
          _ffbHints.wheelDamage = _wheelDmgArr;
          _ffbHints.flatSpotSev = _flatSpotSev;
          _ffbHints.bumpstop = subBumpstopNow;
          _ffbShiftDir = 0;
          ffb.livingRoad = livingRoad; ffb.ground(sim, roadSample.loads);
          ffb.sample(rackNm * fade, DT_MS / 1000, _ffbHints);
        }
        telemetry.record(curr, ticks.length, own, sim, ffb, false, null, null, lockDeg);
        {
          const stIdxT = ((Math.floor((Number.isFinite(curr.lapProgress) ? curr.lapProgress : 0) * track.S) % track.S) + track.S) % track.S;
          const ctrT = track.center[stIdxT];
          const latOffT = (curr.pos[0] - ctrT[0]) * wallProximity.sideX[stIdxT] + (curr.pos[2] - ctrT[2]) * wallProximity.sideZ[stIdxT];
          _traceExtra.steer = lastSteer;
          _traceExtra.gear = prevSubGear;
          _traceExtra.latG = telemetry.latG;
          _traceExtra.lonG = telemetry.lonG;
          _traceExtra.latOffset = latOffT;
          _traceExtra.wet = wet;
          _traceExtra.contacts = roadSample.mask;
          _traceExtra.lockupMask = audioRotors.fullLockMask;
          _traceExtra.frontLockTick = audioRotors.frontLockTick;
        }
        lapTrace.record(curr, own.brake / 65535, false, own.throttle / 65535, _traceExtra);
        if (!invalid) {
          const lapElapsedTicks = match.laps > 1 ? Math.max(1, ticks.length - raceLapStartTicks) : ticks.length;
          advanceMiniSectors(timingProgress(curr.lapProgress, liveMiniCursor, false), lapElapsedTicks);
        }
        detectImpact(prev, curr);
        after.tick(ticks.length, prev, curr, sim.impacts?.(), null, looseMass);
      });
      prev = rb.prevStates[match.seat];
      curr = rb.currStates[match.seat];
      netField?.sync(rb.prevStates, rb.currStates);
      const pwOwn = rb.world.inputs[match.seat];
      lastPreLimThrottle = lastThrottle = pwOwn.throttle / 65535;
      lastBrake = pwOwn.brake / 65535;
      lastHandbrake = !!(pwOwn.flags & FLAG.HANDBRAKE);
      lastSteer = pwOwn.steer / 32767;
      _boostHeld = (pwOwn.flags & FLAG.BOOST) !== 0;
      lastOffTrack = (rb.world.status[match.seat] & STATUS.OFF_TRACK) !== 0;
      if (ticks.length > ticksBeforeRb) acc = 0;
    }
    acc = 0;
    return;
  }
  // Recover a dropped render frame without dropping 400 Hz inputs. A long
  // suspension contributes at most 100 ticks, plus any fractional remainder.
  acc = match ? match.budget : acc + Math.min(250,Math.max(0,dtMs));
  const ticksBefore = ticks.length;
  while (acc >= DT_MS) {
    acc -= DT_MS;
    if (!match && !drill && ticks.length === 0) {
      const activeSession = rankThisRun && !runChanged ? sessionMgr.snapshotForLap() : null;
      if (rankThisRun && !activeSession) {
        rankThisRun = false;
        setStatus("Ranked expired. Driving locally.", "warn");
      }
      behavior.setAssist(input.level);
      behavior.beginLap(activeSession?.sid, performance.now());
    }
    const pair = match?.step(graphics.control);
    if (match && !pair) { acc = 0; break; }
    let raw;
    if (match) {
      const own = match.world.inputs[match.seat];
      raw = { throttle: own.throttle / 65535, brake: own.brake / 65535, handbrake: !!(own.flags & FLAG.HANDBRAKE),
        steer: own.steer / 32767, source: lastInputSource };
      netField.advance();
    } else if (inputOverride) {
      runTainted = true;
      raw = inputOverride(curr);
    } else {
      raw = input.sample(DT_MS / 1000, curr, frameEndMs - acc);
    }
    if (drill?.mark) easeSteering(drill.mark, raw, ticks.length);
    lastPreLimThrottle = raw.throttle;
    if (!match && !drill && pitMgr.pitLane) {
      pitMgr.setServiceEnabled(pitServiceAllowed());
      pitMgr.setLocalCarAhead(isLiveAiRace() ? aiRace.pitCarAhead() : null, sim.wet);
      pitMgr.filterInputs(raw, curr.speed);
    }
    if (!match && (after.out.cut || carGivenUp)) letGo(raw); // recorded like any other input, so the referee sees the same lap
    lastThrottle = raw.throttle;
    lastBrake = raw.brake;
    lastHandbrake = !!raw.handbrake;
    lastInputSource = raw.source ?? "keyboard";
    const q = match ? match.world.inputs[match.seat] : quantize(raw,command);
    if (isLiveAiRace()) q.flags = raceFlags(q.flags, raw);
    _boostHeld = match ? (q.flags & FLAG.BOOST) !== 0 : Boolean(raw.boost);
    lastSteer = q.steer / 32767;
    const status = match ? match.world.status[match.seat] : sim.step(q.steer, q.throttle, q.brake, q.flags);
    const wasOff = lastOffTrack;
    lastOffTrack = (status & STATUS.OFF_TRACK) !== 0;
    if (lastOffTrack && !wasOff && offTrackAt.length < 40) offTrackAt.push(curr.lapProgress);
    if (status & STATUS.LIMITS && !drill) lapLimits = true; // the kernel counts excursions, and the referee counts with the same kernel
    ticks.push(q);
    if (!match && !drill) behavior.recordTick(raw.source ?? "keyboard", raw.padTs ?? 0, q.steer);
    prev = curr;
    curr = match ? match.world.states[match.seat] : sim.state();
    audioRotors.observe(curr, sim, q, DT_MS * .001, (sim.wet ?? wet) ? 1 : 0, runCar?.bias ?? 0);
    const told = match || drill ? null : lapWatch.step(sim, status, curr);
    if (told) tellLap(told);
    if (curr.speed > lapTopSpeedMps) lapTopSpeedMps = curr.speed;
    if (launchArmed && !drill) {
      if (isLiveAiRace() && aiRace.phase === "racing") raceReport.start.step(sim, curr, q);
      observeLaunch(raw, curr.speed);
    }
    // 400 Hz peak-captured kerb/slip/bumpstop subtick accumulation (kernel wheel order: 0=FR, 1=FL, 2=RR, 3=RL)
    let subBumpstopNow = 0;
    {
      const gNow = sim.gear?.() ?? prevSubGear;
      const shiftPulse = gNow !== prevSubGear ? 1 : 0;
      if (gNow !== prevSubGear) _ffbShiftDir = gNow > prevSubGear ? 1 : -1;
      prevSubGear = gNow;
      roadSample.sample(curr, sim, haptics, shiftPulse);
      if (roadWatch) { roadWatch.tick(curr, roadSample.loads, roadThingCue); roadGrain = .5 * (sim.tireTexture(0) + sim.tireTexture(1)); }
      const rates = roadSample.rate;
      const dFR = rates[0], dFL = rates[1], dRR = rates[2], dRL = rates[3];
      const dCompL = 0.5 * (dFL + dRL);
      const dCompR = 0.5 * (dFR + dRR);
      const bumpstopNow = roadSample.stop;
      subBumpstopNow = bumpstopNow;
      if (bumpstopNow > _lastSubBumpstop) _lastSubBumpstop = bumpstopNow;
      const maxVelNow = Math.max(Math.abs(dFR), Math.abs(dFL), Math.abs(dRR), Math.abs(dRL));
      if (maxVelNow > _feelShock.maxVel) _feelShock.maxVel = maxVelNow;
      if (bumpstopNow > _feelShock.bumpstop) _feelShock.bumpstop = bumpstopNow;
      const asymNow = dCompL - dCompR;
      if (Math.abs(asymNow) > Math.abs(_feelShock.asymVel)) _feelShock.asymVel = asymNow;

      const sr0 = roadSample.ratio[0], sr1 = roadSample.ratio[1];
      // Front-axle bump-steer (FL - FR) so hitting a left kerb kicks the rack properly without rear contamination
      const kDiff = (dFL - dFR) * 0.14;
      lastKerbDelta += (Math.max(-1, Math.min(1, kDiff)) - lastKerbDelta) * 0.25;
      const frontMinSr = Math.min(sr0, sr1);
      const frontLock = (lastBrake > 0.20 && curr.speed > 6)
        ? Math.max(0, Math.min(1, (-frontMinSr - 0.13) / 0.24))
        : 0;
      _ffbHints.frontLock = frontLock;
    }
    if (!match && !drill && pitMgr.pitLane) {
      const fastLaneBlocked = isLiveAiRace() ? aiRace.isPitFastLaneBlocked(pitMgr.along) : false;
      pitMgr.step(DT_MS / 1000, curr, sim, fastLaneBlocked, plannedPitCompound());
    }
    if (isLiveAiRace()) {
      raceReplayRec.stepWheels(curr);
      aiRace.setPlayerDrs(sim.drsOpen() > .5);
      aiRace.stepPhysics(DT_MS / 1000, sim, curr, lastOffTrack, 0);
      raceReplayRec.road.field(sim, curr.tick, aiRace); // the rivals rubber the road in too
      if (aiRace.phase === "racing" && sim.setDraftFactor) {
        const dirtyAir = aiRace.getPlayerDirtyAir?.(curr.speed) ?? aiRace.getPlayerAeroContext?.(null, curr.speed)?.dirtyAirAmt ?? 0;
        const dragScale = Math.max(0.75, Math.min(1.0, aiRace.playerDraftDrag ?? 1.0));
        const dirtyFrontScale = 1.0 - dirtyAir * 0.14;
        const frontAeroScale = Math.max(0.76, Math.min(1.0, Math.min(aiRace.playerDraftAero ?? 1.0, dirtyFrontScale)));
        sim.setDraftFactor(dragScale, frontAeroScale);
      }
    }
    leaveTyreMarks(track, aiRace, isLiveAiRace(), match?.world, curr, sim, lastBrake,
      pitMgr.onPitAsphalt || playerCarTaken(), lighting.wetness, netField?.trails);
    const rackNm = sim.ffbTorque();
    lastRackNm = rackNm;
    const lockDeg = input.rimActive ? wheelLockDeg(input.steerSettings) : RIM_LOCK_DEG;
    const excludeFromAuto = lastOffTrack || pitMgr.onPitAsphalt || after.out.cut || carGivenUp ||
      sim.impacts?.().length > 0 || sim.damage(0) > DAMAGE_DELTA_MIN || Math.abs(curr.speed - prev.speed) > IMPACT_DV;
    if (freeRun && !drill && excludeFromAuto) pointBlocked = true;
    rackTrace.record(rackNm, curr.speed, q.steer, excludeFromAuto, lockDeg);
    const drivingWheel = !betweenFrames && ffb && !input.kbAssist.keyboardOnly;
    if (drivingWheel) {
      for (let wi = 0; wi < 4; wi++) _wheelDmgArr[wi] = sim.wheelDamage?.(wi) ?? 0;
    }
    wheelContact.sample(curr, sim, _wheelDmgArr);
    if (drivingWheel) {
      const fade = Math.min(1, Math.max(0, (curr.speed - 1.5) / 3));
      const handover = drill ? Math.min(1, ticks.length / 400) : 1;
      _ffbHints.kerbDelta = lastKerbDelta * fade;
      _ffbHints.frontUndersteer = roadSample.frontUndersteer * fade;
      _ffbHints.speedMps = curr.speed;
      _ffbHints.steer = lastSteer;
      _ffbHints.yawRate = curr.angVel?.[1] ?? 0;
      _ffbHints.rawSteer = after.out.cut || carGivenUp || !input.rimActive
        ? null : match ? input.onlineRimSteer() : raw.rawSteer;
      _ffbHints.rimTimeMs = frameEndMs;
      _ffbHints.frontUtil = roadSample.frontUtil;
      _ffbHints.shiftDir = _ffbShiftDir;
      _ffbHints.wheelDamage = _wheelDmgArr;
      _ffbHints.flatSpotSev = _flatSpotSev;
      _ffbHints.bumpstop = subBumpstopNow;
      _ffbShiftDir = 0;
      ffb.livingRoad = livingRoad; ffb.ground(sim, roadSample.loads);
      ffb.sample(rackNm * fade * handover, DT_MS / 1000, _ffbHints);
    }
    const isLapDone = (status & STATUS.LAP_COMPLETE) !== 0;
    const refPedal = (!drill && !isLiveAiRace() && ghost && ((ticks.length % 4 === 0) || isLapDone))
      ? referenceAt(ghost, curr.lapProgress)
      : null;
    telemetry.record(curr, ticks.length, q, sim, ffb, isLapDone, refPedal?.brake, refPedal?.throttle, lockDeg,
      isLiveAiRace() ? aiRace : null);
    {
      const stIdxT = ((Math.floor((Number.isFinite(curr.lapProgress) ? curr.lapProgress : 0) * track.S) % track.S) + track.S) % track.S;
      const ctrT = track.center[stIdxT];
      const latOffT = (curr.pos[0] - ctrT[0]) * wallProximity.sideX[stIdxT] + (curr.pos[2] - ctrT[2]) * wallProximity.sideZ[stIdxT];
      _traceExtra.steer = lastSteer;
      _traceExtra.gear = prevSubGear;
      _traceExtra.latG = telemetry.latG;
      _traceExtra.lonG = telemetry.lonG;
      _traceExtra.latOffset = latOffT;
      _traceExtra.wet = wet;
      _traceExtra.contacts = roadSample.mask;
      _traceExtra.lockupMask = audioRotors.fullLockMask;
      _traceExtra.frontLockTick = audioRotors.frontLockTick;
    }
    lapTrace.record(curr, q.brake / 65535, isLapDone, q.throttle / 65535, _traceExtra);
    manualLap &&= !input.gearAuto;
    if (!drill && !invalid) {
      const lapElapsedTicks = isLiveAiRace() || match?.laps > 1 ? Math.max(1, ticks.length - raceLapStartTicks) : ticks.length;
      const effLapProg = timingProgress(curr.lapProgress, liveMiniCursor, isLiveAiRace() && aiRace.playerTotalDist < 0);
      advanceMiniSectors(effLapProg, lapElapsedTicks);
    }
    // Rescue vehicles are not in the simulation's world, so touching one makes this run local only
    if (!match && rescue?.active && !playerCarTaken() && vehicleContacts.step(DT_MS / 1000, rescue.obstacles, curr, sim, onRescueVehicleHit)) {
      if (!rescueTouched && !isLiveAiRace() && !carGivenUp) {
        setStatus(`You touched a rescue vehicle, so this lap will not count. ${pressReset()} to restart`, "warn");
        showOverlay("You hit a rescue vehicle. This lap does not count.", { color: "var(--bad)", fontSize: "42px", hideAfterMs: 2000 });
      }
      runTainted = rescueTouched = true;
    }
    detectImpact(prev, curr); // cosmetic crash denting; no sim coupling
    after.tick(ticks.length, prev, curr, sim.impacts?.(), null, looseMass);
    // Only OnlineWorld adjudicates a duel. No solo result, recording, rescue impulse or reset.
    if (match) {
      if (match.world.lastLapTick[match.seat] === match.world.tick) {
        const lapTicks = match.world.tick - raceLapStartTicks;
        finishRaceMinis(lapTicks);
        raceTiming.crossing(lapTicks, sectorTicks, sectorCount, DT_MS);
        if (!match.world.result) {
          raceLapStartTicks = match.world.tick;
          prevCpMask = 0;
          sectorTicks = [];
          resetLiveMiniSectors();
          renderSectors([]);
        }
      } else if (curr.checkpoints & ~prevCpMask) {
        prevCpMask = curr.checkpoints;
        sectorTicks.push(match.world.tick - raceLapStartTicks);
        const durations = sectorTicks.map((t, i) => t - (sectorTicks[i - 1] ?? 0));
        renderSectors(durations);
        raceTiming.split(durations.length - 1, durations.at(-1));
      }
      if (match.phase !== "live") { acc = 0; break; }
      continue;
    }

    if (isLiveAiRace()) {
      captureRaceWorld();
      // The cooldown is untimed. Keep recovery live without awarding new sectors.
      if (aiRace.phase === "racing" && (curr.checkpoints & ~prevCpMask)) {
        const relTick = Math.max(1, ticks.length - raceLapStartTicks);
        sectorTicks.push(relTick);
        prevCpMask = curr.checkpoints;
        const durations = sectorTicks.map((t, i) => t - (sectorTicks[i - 1] ?? 0));
        const si = durations.length - 1;
        const bestSect = raceTiming.sectors;
        const faster = !(bestSect[si] > 0) || durations[si] < bestSect[si];
        const shared = raceSector(si, sectorCount);
        const prevSessMs = aiRace.sessionSectorBestsMs?.[shared];
        const prevSessTicks = (Number.isFinite(prevSessMs) && prevSessMs > 0 && prevSessMs < 1e7) ? Math.round(prevSessMs / DT_MS) : 0;
        const aiSectState = aiRace.recordPlayerSector?.(shared, Math.round(durations[si] * DT_MS), faster) ?? (faster ? 2 : 1);
        const isAiPurple = aiSectState === 3;
        showSectorBanner(si, durations[si], bestSect[si] ?? 0, curr.speed, prevSessTicks, isAiPurple);
        raceTiming.split(si, durations[si], isAiPurple ? prevSessTicks : null);
        renderSectors(durations);
        if (isAiPurple) engineer.notifySector(si, 3, performance.now() * 0.001);
        if (faster || isAiPurple) {
          audio.triggerCrowdCheer?.("sector", isAiPurple ? 0.85 : 0.58, 0, car.position);
        }
        const chimeKind = isAiPurple ? "purple" : faster ? "green" : "slow";
        if (audio.playTelemetryChime) audio.playTelemetryChime(chimeKind);
        else audio.beep(faster ? 880 : 440, 80, "sine", 0.10);
      }
      recoverRaceCar();
      if (aiRace.phase === "finished") break;
      if (aiRace.phase === "cooldown") {
        _stoodTicks = curr.speed < 1 ? _stoodTicks + 1 : 0;
        if (_stoodTicks > 600) { skipCheckeredBanner(); break; } // parked: nothing more to see
      }
      continue;
    }

    if (drill) {
      // Consume every drill tick here, including finish crossings. Neither
      // lap validation nor the competitive record path may see a partial lap.
      drill.brakes.sample(ticks.length, q.brake, audioRotors.fullLockMask);
      const outcome = checkAttempt(drill, curr, ticks.length, status);
      if (outcome) { endCorner(outcome); break; }
      continue;
    }

    // Ghost runs one recorded tick per live tick — true side-by-side racing.
    if (ghost && ghostIdx < ghost.lapTicks) {
      const spare = ghostPrev;
      ghostPrev = ghostCurr;
      ghostCurr = ghostPath.at(++ghostIdx, spare);
    }

    // Sector boundaries: new checkpoint bits appearing.
    if (curr.checkpoints & ~prevCpMask) {
      behavior.recordSector(ticks.length, performance.now());
      sectorTicks.push(ticks.length);
      prevCpMask = curr.checkpoints;
      const durations = sectorTicks.map((t, i) => t - (sectorTicks[i - 1] ?? 0));
      renderSectors(durations);
      // Sample-accurate Web Audio sector chime matching the bar colors (purple / green / slow).
      const si = durations.length - 1;
      const bestSect = runTiming().sectors;
      const rivalTicks = againstLeader() && rivalSectorTicks ? rivalSectorTicks[si] : 0;
      const isPurple = rivalTicks > 0 && durations[si] < rivalTicks;
      const faster = isPurple || !(bestSect[si] > 0) || durations[si] < bestSect[si];
      if (isQualifyingTower()) {
        aiRace.recordPlayerSector?.(raceSector(si, sectorCount), Math.round(durations[si] * DT_MS), faster);
      }
      showSectorBanner(si, durations[si], bestSect[si] ?? 0, curr.speed, rivalTicks);
      if (isPurple) engineer.notifySector(si, 3, performance.now() * 0.001);
      if (!drill && !viewer && (isPurple || (ghost && bestSect[si] > 0 && durations[si] < bestSect[si] - 12))) {
        audio.triggerCrowdCheer?.("sector", isPurple ? 0.92 : 0.62, 0, car.position);
      }
      const chimeKind = isPurple ? "purple" : faster ? "green" : "slow";
      if (audio.playTelemetryChime) audio.playTelemetryChime(chimeKind);
      else audio.beep(faster ? 880 : 440, 90, "sine", 0.12);
    }

    if (status & STATUS.LAP_INVALID && !invalid) {
      invalid = true;
      $("lapLabel").textContent = "Not counted";
    }
    if (invalid && prev.lapProgress > .75 && curr.lapProgress < .25) {
      frozen = true;
      showMenu("Lap not counted", lapWatch.lost?.text ?? "You left the track at a sector line.");
      break;
    }
    if (status & STATUS.LAP_COMPLETE) {
      if (!invalid) onLapComplete();
      else {
        frozen = true;
        showMenu("Lap not counted", lapWatch.lost?.text ?? "You left the track at a sector line.");
      }
      break;
    }
    if (!slowLap && ticks.length >= pace.limit && !practice && !freeRun) {
      slowLap = true;
      setStatus("Over three minutes: this lap no longer counts. Drive on as long as you like.", "warn");
    }
    if (ticks.length >= PRACTICE_TICKS) {
      frozen = true;
      showMenu("Time limit", "Complete the lap within five minutes.");
      break;
    }
    if (curr.pos[1] < fellOffY) {
      safeReset({ trial: balanceTest });
      setStatus("Left the circuit. Back at the start line.", "bad");
      break;
    }
    // Rollover recovery: on its side/roof and stationary → respawn.
    const qx = curr.quat[0], qz = curr.quat[2];
    const upY = 1 - 2 * (qx * qx + qz * qz);
    rolloverTicks = upY < 0.35 && curr.speed < 1.0 ? rolloverTicks + 1 : 0;
    if (rolloverTicks > rolloverWait(rescueHoldsCar(), false) * 400) {
      safeReset({ trial: balanceTest });
      setStatus("Car rolled over. Back at the start line.", "bad");
      break;
    }
  }
  const stepped = ticks.length - ticksBefore;
  if (!match && !drill && stepped > 0) behavior.recordFrame(dtMs, stepped);
  if (!gantryFadedForLap && countdownMs <= 0) {
    const simElapsedMs = (drill ? ticks.length : Math.max(ticks.length, curr?.lapTicks || 0)) * DT_MS;
    if (simElapsedMs >= 700 || (curr?.lapTime >= 0.70)) fadeStartGantryForLap();
  }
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

const _carTilt = { pitch: 0, roll: 0 };
/**
 * In the cockpit the drawn car leans on its springs by a quarter of what it does (leanTaken): the driver does not perceive it.
 * Only the picture from the seat; wheels, physics, recordings and every other camera keep the true car. Returns the lean left.
 */
function calmLean(station) {
  const u = track.up[station], c = track.center[station], t = track.tangent[station];
  const on = Math.max(-1, Math.min(1, ((car.position.x - c[0]) * t[0] + (car.position.y - c[1]) * t[1] + (car.position.z - c[2]) * t[2]) / TRACK_AVG_DS));
  _camB.fromArray(u).lerp(_camC.fromArray(track.up[(station + (on < 0 ? track.S - 1 : 1)) % track.S]), Math.abs(on)).normalize();
  const side = _camA.set(1, 0, 0).applyQuaternion(car.quaternion).dot(_camB), up = _camA.set(0, 1, 0).applyQuaternion(car.quaternion).dot(_camB);
  const lean = Math.atan2(side, up), bank = extractChassisAttitude(car.quaternion, _carTilt).roll - lean;
  const taken = leanTaken(lean, bank, Number(horizonLockEl.value) / 100);
  car.rotateZ(-taken);
  return lean - taken;
}

function poseWheels(prevS, currS, alpha, simRef = null, latGNow = 0) {
  car.updateMatrixWorld(true);
  const pf = simRef?.partFlags?.() ?? 0;
  let anyWheelDmg = false;
  for (let i = 0; i < 4; i++) {
    const wp = prevS.wheels[i], wc = currS.wheels[i];
    const wDmg = simRef?.wheelDamage?.(i) ?? 0;
    const wDet = (pf & (1 << (10 + i))) !== 0;
    if (wDet !== _lastWheelDetached[i]) {
      _lastWheelDetached[i] = wDet;
      car.userData.setWheelDetached?.(i, wDet);
    }
    _suspDamageState.wheelDamage[i] = wDmg;
    _suspDamageState.wheelDetached[i] = wDet;
    if (wDmg > 0.01 || wDet) anyWheelDmg = true;
    wheelMeshes[i].position.set(
      lerp(wp.pos[0], wc.pos[0], alpha),
      lerp(wp.pos[1], wc.pos[1], alpha),
      lerp(wp.pos[2], wc.pos[2], alpha),
    );
    wheelMeshes[i].quaternion.copy(car.quaternion);
    _wheelSteer[i] = lerp(wp.steer ?? 0, wc.steer ?? 0, alpha);
    wheelMeshes[i].rotateY(_wheelSteer[i]);
    if (wDmg > 0.01 && !wDet) {
      const camberBend = simRef?.wheelCamber?.(i) ?? 0;
      if (camberBend !== 0) wheelMeshes[i].rotateZ(-camberBend);
    }
    const diff = (wc.spin ?? 0) - (wp.spin ?? 0);
    const spin = (wp.spin ?? 0) + alpha * Math.atan2(Math.sin(diff), Math.cos(diff));
    _wheelSpinArr[i] = spin;
    wheelMeshes[i].rotateX(spin);
    const wheelLoad = simRef?.tireLoad?.(i);
    const loadRatio = !currS.tick || wheelLoad == null ? 1 : wheelLoad / (CAR.weightN / 4);
    // Zero-lag wheel telemetry bridge: push live tireTemp, latG, and flatSpot BEFORE flex() + interpolate compression!
    const tTemp = simRef?.tireTemp?.(i);
    if (tTemp != null) wheelMeshes[i].userData.setTireTemp?.(tTemp);
    wheelMeshes[i].userData.setLatG?.(latGNow);
    // Tread UV starts at the top. At spin zero the kernel's worn patch
    // is against the road, half a turn from the seam.
    wheelMeshes[i].userData.setFlatSpot?.(Math.PI, wDet ? 0 : simRef?.tireFlat?.(i) ?? 0);
    const comp = lerp(wp.compression ?? 0, wc.compression ?? 0, alpha);
    wheelMeshes[i].userData.flex?.(spin, loadRatio, wc.slipAngle ?? 0, wc.slipRatio ?? 0, currS.speed ?? 0,
      i, comp, lighting.wetness, travelSlip(currS, wc));
    _wheelLocals[i].copy(wheelMeshes[i].position);
    car.worldToLocal(_wheelLocals[i]);
  }
  car.userData.updateSuspension?.(_wheelLocals, anyWheelDmg ? _suspDamageState : null);
}

const _rrRivalFocusSnaps = Array.from({ length: 8 }, () => ({
  s: 0, pos: [0, 0, 0], speed: 0, brake: 0, lonG: 0, latG: 0, offTrack: false, pitState: "track", lockup: 0, spinning: false,
}));
const _rrRivalFocusView = [];
const _rrMinimapDots = Array.from({ length: 8 }, () => ({ pos: [0, 0, 0], hexCss: "#fff", code: "" }));
const _rrDotsActive = [];

function _stationFromXZ(x, z) {
  let best = 0, bestD2 = Infinity;
  const step = track.S > 200 ? 4 : 1;
  for (let i = 0; i < track.S; i += step) {
    const c = track.center[i];
    const d2 = (x - c[0]) * (x - c[0]) + (z - c[2]) * (z - c[2]);
    if (d2 < bestD2) { bestD2 = d2; best = i; }
  }
  if (step > 1) {
    const base = best;
    for (let k = -step; k <= step; k++) {
      const i = (base + k + track.S) % track.S;
      const c = track.center[i];
      const d2 = (x - c[0]) * (x - c[0]) + (z - c[2]) * (z - c[2]);
      if (d2 < bestD2) { bestD2 = d2; best = i; }
    }
  }
  return best;
}

const _rrFxState = { tick: 1, speed: 0, pos: [0, 0, 0], quat: [0, 0, 0, 1], linVel: [0, 0, 0], wheels: Array.from({ length: 4 }, () => ({ pos: [0, 0, 0], compression: 0.05, slipAngle: 0, slipRatio: 0 })) }; // the player's car, whoever the camera follows
const _rrFwd = new THREE.Vector3();
const _rrFx = { state: _rrFxState, carGroup: car, wheelMeshes, camera, dtSec: 0, worldDtSec: 0, frozen: true, wetness: 0, sim: null };
// A replay follows the selected driver. Never leave the previous driver's
// rev lights or pedals on screen when changing seats or rewinding.
function refreshPedals(rpmNow, lastBrake, lastThrottle, speed, wetTrack, source = null, bias = 0) {
  const rpmInt = rpmNow == null ? -1 : Math.round(rpmNow);
  if (rpmInt !== _lastRpmInt) {
    _lastRpmInt = rpmInt;
    setText(revsEl, rpmInt < 0 ? "" : shownRpm(rpmInt) + " RPM");
  }
  if (lastBrake !== _lastBrakeHud) {
    _lastBrakeHud = lastBrake;
    brakingEl.style.transform = `scaleX(${lastBrake})`;
  }
  const bite = Math.round(100 * brakeReference(speed, wetTrack, bias, source));
  if (bite !== _lastBite) {
    _lastBite = bite;
    brakeBiteEl.style.left = `${bite}%`;
  }
  if (lastThrottle !== _lastThrottleHud) {
    _lastThrottleHud = lastThrottle;
    gasEl.style.transform = `scaleX(${lastThrottle})`;
  }
}

function refreshRevLights(rpmNow, shiftCueRpm, manualShiftNow, gridRevNow, gridLaunchRpm) {
  const rpmFrac = Math.max(0, Math.min(1, (rpmNow - RPM_BAR_MIN) / (RPM_BAR_MAX - RPM_BAR_MIN)));
  const ledLit = Math.round(rpmFrac * 15);
  if (ledLit !== _lastRpmClip) {
    _lastRpmClip = ledLit;
    const rightInset = ((1 - ledLit / 15) * 100).toFixed(2);
    rpmFillEl.style.clipPath = `inset(0 ${rightInset}% 0 0)`;
  }
  rpmBarEl.classList.toggle("manual-opt", manualShiftNow);
  rpmBarEl.classList.toggle("launch-zone", gridRevNow);
  rpmBarEl.classList.toggle("in-window", gridRevNow && gridLaunchRpm >= 4200 && gridLaunchRpm <= 5600);
  const arcHigh = !gridRevNow && rpmNow >= 5400 && rpmNow < 6400;
  const arcRed = !gridRevNow && rpmNow >= 6400 && rpmNow < shiftCueRpm;
  const arcShift = !gridRevNow && rpmNow >= shiftCueRpm;
  rpmBarEl.classList.toggle("high", arcHigh);
  rpmBarEl.classList.toggle("redline", arcRed);
  rpmBarEl.classList.toggle("shift", arcShift);
  // Sleek TV curved SVG RPM / DRS / Slipstream-TOW arc (integer-cached zero-churn updates)
  if (hudArcFillEl) {
    const arcStep = Math.round(rpmFrac * 100);
    if (arcStep !== _lastArcStep) {
      _lastArcStep = arcStep;
      hudArcFillEl.style.strokeDashoffset = String(100 - arcStep);
    }
    const nextArcCls = arcShift ? "arcFill shift" : arcRed ? "arcFill redline" : arcHigh ? "arcFill high" : "arcFill";
    if (nextArcCls !== _lastArcCls) {
      _lastArcCls = nextArcCls;
      hudArcFillEl.setAttribute("class", nextArcCls);
    }
  }
}

// A coarse replay flag can only establish slip. It may come from a
// version that recorded the earlier pressure warning as a lock.
function brakeBadge(on, label = "Slip") {
  if (!flagLockEl) return;
  flagLockEl.classList.toggle("on", !!on);
  if (!on || flagLockEl.textContent === label) return;
  flagLockEl.textContent = label;
  flagLockEl.title = label === "Lock" ? "A wheel is locked"
    : label === "Ease" ? "Ease the brake pressure" : "Brake slip in replay";
}

function reviewGauges(m, name) {
  refreshPedals(m.rpm, m.brake, m.throttle, m.speed, false);
  refreshRevLights(m.rpm, SHIFT_LIGHT_RPM, false, false, 0);
  setText(shiftModeEl, name);
  gearEl.classList.remove("pop");
  const lock = m.lockup > 0;
  hudEl?.classList.toggle("lock-warn", lock);
  brakingEl.classList.toggle("lock-fill", lock);
  brakeBadge(lock);
  flagDrsEl?.classList.toggle("on", m.drs);
  for (const flag of [flagTcEl, flagAbsEl, flagStabEl, flagClipEl, flagFineEl]) flag?.classList.remove("on");
  const soc = Math.round(m.ersSoc * 100);
  if (flagErsEl && _lastErsBadgeKey !== "review" + soc) {
    _lastErsBadgeKey = "review" + soc;
    flagErsEl.hidden = false;
    flagErsEl.className = "aflag on ers-bal";
    flagErsEl.textContent = `Battery ${soc}%`;
    flagErsEl.title = "Battery charge";
  }
}

const _replayRim = [0, 0, -1], _handRim = [0, 0, -1];
// The hands of a recorded lap turn the wheel as hands do, also where the recording steers in steps
function steadyReplayRim(t, timeSec) {
  if (t && Number.isFinite(t.rimAngle)) t.rimAngle = steadyRim(_replayRim, t.rimAngle, timeSec);
}
function drawRaceReplayFrame(now, dtMs) {
  const rv = raceReplayViewer;
  if (!rv) return;
  const dtSec = dtMs * 0.001;
  if (rv.playing) {
    rv.timeSec += dtSec * rv.rate;
    if (rv.timeSec >= rv.endTime) {
      rv.timeSec = rv.endTime;
      rv.playing = false;
    }
  }
  syncRaceReplayTransport();
  if (rv.road && !(Math.abs(rv.timeSec - rv.roadAt) < 0.25)) { // the road as it was then
    rv.roadAt = rv.timeSec;
    if (raceReplayRec.roadTape.show(rv.timeSec, raceReplayRec.roadPicture, rv.road)) track.trackEvoTex.needsUpdate = true;
  }

  const count = rv.recording.sampleAt(rv.timeSec, _raceReplaySamplePool);
  // Slot zero drives the full local car model. The saved evidence remains
  // in grid order regardless of which browser recorded it.
  if (rv.review?.log.seat === 1) {
    const host = _raceReplaySamplePool[0];
    _raceReplaySamplePool[0] = _raceReplaySamplePool[1];
    _raceReplaySamplePool[1] = host;
  }
  if (count < 1) return;
  rv.carCount = count;
  const p = _raceReplaySamplePool[0];
  const poses = rv.recording.motion;
  const motion = poses?.[rv.review?.log.seat ?? 0];
  const localEye = !rv.review && isCockpitLike(cameraMode);
  if (!rv.review && motion?.compound && rv.replayCompound !== motion.compound) {
    rv.replayCompound = motion.compound;
    for (const wheel of wheelMeshes) wheel.userData.setCompound?.(motion.compound);
  }
  const playerGone = !!rv.review && !!(p.flags & 64);
  if (rv.review) showCar(!playerGone, true);
  car.position.set(p.x, p.y, p.z);
  car.quaternion.set(p.qx, p.qy, p.qz, p.qw);
  car.translateY(SHELL_Y);
  const pSt = _stationFromXZ(p.x, p.z);
  if (localEye) calmLean(pSt);
  car.updateMatrixWorld(true);
  const tyreWetness = Number(motion?.wet ?? lighting.wetness);
  for (let i = 0; i < 4; i++) {
    const wm = wheelMeshes[i];
    const corner = motion?.wheels[i];
    if (corner) wm.position.fromArray(corner.pos);
    else wm.position.copy(_raceReplayWheelOffs[i]).applyQuaternion(car.quaternion).add(car.position);
    wm.quaternion.copy(car.quaternion);
    if (corner || i < 2) wm.rotateY(corner?.steer ?? p.steer * 0.42);
    wm.rotateX(corner?.spin ?? p.wSpin);
    if (corner) {
      // Like the live wheels, flex applies camber to the steered, spinning hub.
      wm.userData.setTireTemp?.(corner.temp);
      wm.userData.flex?.(corner.spin, corner.load, corner.slipAngle, corner.slipRatio, p.speed,
        i, corner.compression, tyreWetness, travelSlip(motion, corner));
    }
    const tyre = _rrFxState.wheels[i];
    wm.position.toArray(tyre.pos);
    tyre.compression = corner?.compression ?? 0;
    tyre.load = corner?.load ?? 0;
    tyre.slipAngle = corner?.slipAngle ?? 0;
    tyre.slipRatio = corner?.slipRatio ?? 0;
    tyre.backwards = corner?.backwards;
    tyre.contact = corner?.contact;
    tyre.surface = corner?.surface ?? null;
    _wheelLocals[i].copy(wm.position);
    car.worldToLocal(_wheelLocals[i]);
  }
  car.userData.updateSuspension?.(_wheelLocals, null);
  if (rv.review) {
    steadyReplayRim(motion, rv.timeSec);
    car.userData.updateTelemetry?.(motion);
  }
  else if (rv.localTelemetry) {
    // Use the recorded inputs to pose the rim and instruments, and let the
    // full player rig switch the halo and helmet with the selected camera.
    // No extra mirror render or reads from the parked live simulation.
    const t = motion ?? rv.localTelemetry;
    t.virtualWheel = rv.localTelemetry.virtualWheel;
    t.unit = rv.localTelemetry.unit;
    t.timeSec = rv.timeSec;
    t.cameraMode = cameraMode;
    t.speed = p.speed;
    t.gear = p.gear;
    t.rpm = p.rpm;
    if (!motion) {
      t.steerAngle = p.steer * 0.42;
      t.rimAngle = rimDeg(p.steer) * Math.PI / 180;
      t.brake = p.flags & 2 ? 0.85 : 0;
      t.drs = Boolean(p.drs);
    }
    t.wetness = lighting.wetness;
    t.darkness = lighting.darkness;
    steadyReplayRim(t, rv.timeSec);
    car.userData.updateTelemetry?.(t);
  }
  if (playerGone) updateShadow.setVisible(false);
  else updateShadow(wheelMeshes, false, lighting.wetness);
  const replayTick = Math.round((rv.timeSec * 1000) / DT_MS);
  if (!rv.review && replayTick < _raceTape.time) rewindRaceWorld();
  _raceTape.time = replayTick;
  _raceTape.playing = rv.playing;
  _raceTape.rate = rv.rate;
  ambience.userData.breakageRate = rv.playing ? rv.rate : 0;
  crumple.setSpeed?.(p.speed);
  crumple.update(rv.playing ? dtSec * rv.rate : 0);
  if (!rv.review) {
    showReplayWorld(_raceTape, dtSec);
    showRaceDents(_raceTape.time);
  }
  _rrFxState.tick = replayTick;
  _rrFxState.speed = playerGone ? 0 : p.speed;
  car.position.toArray(_rrFxState.pos);
  car.quaternion.toArray(_rrFxState.quat);
  if (motion?.linVel) _rrFwd.fromArray(motion.linVel);
  else _rrFwd.set(0, 0, p.speed).applyQuaternion(car.quaternion);
  _rrFwd.toArray(_rrFxState.linVel);
  _rrFx.frozen = playerGone || !rv.playing; // rain, spray, smoke, sparks and exhaust play live in race replays
  _rrFx.dtSec = _rrFx.frozen ? dtSec : dtSec * rv.rate;
  _rrFx.worldDtSec = rv.playing ? dtSec * rv.rate : 0;
  _rrFx.wetness = lighting.wetness;
  _rrFx.rain = lighting.rain;
  _rrFx.rainWind = lighting.wind;
  _rrFx.onPit = (p.flags & 1) !== 0;
  _rrFx.partFlags = motion?.partFlags ?? 0;
  _rrFx.gear = p.gear;
  _rrFx.brake = motion?.brake ?? 0;
  _rrFx.throttle = motion?.throttle ?? 0;
  _rrFx.sim = _rrAudioSim;
  _rrFx.recordedPickup = motion?.pickup ?? null;
  effects.update(_rrFx);

  const nRivals = Math.min(count - 1, rv.rivalMeta.length, _rrRivalFocusSnaps.length);
  _rrDotsActive.length = 0;
  _rrRivalFocusView.length = 0;
  let pitTraffic = false;
  for (let i = 0; i < nRivals; i++) {
    const s = _raceReplaySamplePool[i + 1];
    const meta = rv.rivalMeta[i];
    const mesh = meta?.mesh;
    const pose = poses?.[meta.i];
    const gone = ((s.flags | 0) & 64) !== 0; // the crew has it, or has taken it away
    const station = _stationFromXZ(s.x, s.z);
    if (mesh) {
      mesh.visible = !gone;
      // Local AI records the road height. Online slots record the WASM
      // centre of mass, so apply the same body offset as the live car.
      mesh.position.set(s.x, rv.review ? s.y : s.y + 0.30, s.z);
      mesh.quaternion.set(s.qx, s.qy, s.qz, s.qw);
      if (rv.review) mesh.translateY(SHELL_Y);
      const road = rivalFootprint(i, mesh, station);
      if (rv.review) drawRival(mesh, pose);
      else {
        // Local AI records heading only. Preserve any complete recorded pose.
        const support = (s.flags & 1) ? null : road;
        if (support && s.qx === 0 && s.qz === 0) mesh.quaternion.copy(support.quat);
        mesh.userData.setWheelPose?.(s.steer, pose?.spin ?? s.wSpin, (s.flags & 2) ? 0.7 : 0,
          lighting.wetness, s.speed, 1, null, support);
        if (pose && !gone && i === tvFocusIdx) {
          pose.wetness = lighting.wetness;
          mesh.userData.updateTelemetry?.(pose);
        }
      }
    } else aiContactPatches[i]?.setVisible(false);
    const fSnap = _rrRivalFocusSnaps[i];
    fSnap.pos[0] = s.x; fSnap.pos[1] = s.y; fSnap.pos[2] = s.z;
    fSnap.station = station;
    fSnap.mesh = mesh;
    fSnap.s = aiRace.geom.cumS[station];
    if (pitExit && !pitTraffic) pitTraffic = pitExit.replay(s, station);
    fSnap.speed = s.speed;
    fSnap.brake = pose?.brake ?? ((s.flags & 2) ? 0.85 : 0);
    fSnap.lockup = pose?.lockup ?? ((s.flags & 4) ? 0.85 : 0);
    fSnap.spinning = (s.flags & 8) !== 0;
    fSnap.pitState = (s.flags & 1) ? "in_pit_lane" : "track";
    fSnap.retired = s.speed < 1;
    _rrRivalFocusView.push(gone ? null : fSnap);

    const dot = _rrMinimapDots[i];
    dot.pos[0] = s.x; dot.pos[1] = s.y; dot.pos[2] = s.z;
    dot.hexCss = meta?.hexCss || "#fff";
    dot.code = meta?.code || `AI${i + 1}`;
    if (!gone) _rrDotsActive.push(dot);
  }
  for (let i = nRivals; i < aiContactPatches.length; i++) aiContactPatches[i].setVisible(false);

  // Select focus car via Event-Scored Auto-Director or manual Tab override
  const totalLen = aiRace.geom.totalLen || 1000;
  if (pitExit) ambience.userData.raceDayWorld?.setPitExitWarning(pitTraffic || pitExit.replay(p, pSt), rv.timeSec);
  _tvFocusPlayerSnap.pos[0] = p.x; _tvFocusPlayerSnap.pos[1] = p.y; _tvFocusPlayerSnap.pos[2] = p.z;
  _tvFocusPlayerSnap.station = pSt;
  _tvFocusPlayerSnap.s = aiRace.geom.cumS[pSt];
  _tvFocusPlayerSnap.out = playerGone;
  _tvFocusPlayerSnap.finished = false;
  _tvFocusPlayerSnap.offTrack = false;
  _tvFocusPlayerSnap.lonG = _tvFocusPlayerSnap.latG = 0;
  _tvFocusPlayerSnap.lapProgress = pSt / track.S;
  _tvFocusPlayerSnap.speed = p.speed;
  _tvFocusPlayerSnap.brake = motion ? motion.brake : (p.flags & 2) ? 0.85 : 0;
  _tvFocusPlayerSnap.lockup = motion ? motion.lockup : (p.flags & 4) ? 0.85 : 0;
  _tvFocusPlayerSnap.pitState = (p.flags & 1) ? "in_pit_lane" : "track";
  _tvFocusPlayerSnap.trackLength = totalLen;

  chooseTvDriver(_rrRivalFocusView, rv.playing ? dtSec * rv.rate : 0);

  rv.inspector?.update(tvFocusIdx);
  const focusSlot = (tvFocusIdx >= 0 && tvFocusIdx < nRivals) ? _raceReplaySamplePool[tvFocusIdx + 1] : p;
  const focusMotion = tvFocusIdx >= 0 && tvFocusIdx < nRivals ? poses?.[rv.rivalMeta[tvFocusIdx].i] : motion;
  const focusBrake = focusMotion?.brake ?? ((focusSlot.flags & 2) ? 0.85 : 0);
  const focusObj = (tvFocusIdx >= 0 && tvFocusIdx < nRivals && rv.rivalMeta[tvFocusIdx]?.mesh)
    ? rv.rivalMeta[tvFocusIdx].mesh
    : car;
  const focusCode = (tvFocusIdx >= 0 && tvFocusIdx < nRivals)
    ? (rv.rivalMeta[tvFocusIdx]?.code || `AI${tvFocusIdx + 1}`)
    : (rv.review ? gridLabel(rv.review.log.seat, rv.review.practice) : _infoBoardCachedCode || "YOU");
  const displayed = focusMotion?.backwards === false ? focusSlot.speed
    : signedSpeed(focusSlot.speed, focusSlot.gear, focusMotion?.linVel, focusMotion?.quat);
  const kmh = Math.round(displayed * (speedUnit.textContent === "mph" ? 2.236936 : 3.6)), gearShown = gearLabel(focusSlot.gear);
  if (kmh !== _lastSpeedInt) { _lastSpeedInt = kmh; setText(speedEl, String(kmh)); }
  if (gearEl && gearEl.textContent !== gearShown) gearEl.textContent = gearShown;
  gearEl?.classList.toggle("reverse", focusSlot.gear === 0);
  if (rv.review) reviewGauges(focusMotion, focusCode);
  else {
    refreshRevLights(focusSlot.rpm, SHIFT_LIGHT_RPM, false, false, 0);
    refreshPedals(focusSlot.rpm, focusBrake, focusMotion?.throttle ?? 0, focusSlot.speed, lighting.wetness > .35);
    gearEl.classList.remove("pop");
    setText(shiftModeEl, focusCode);
    const brake = $("reviewBrake"), released = focusBrake <= .2;
    if (brake.hidden !== released) brake.hidden = released;
    brakeBadge(focusMotion ? focusMotion.lockup > 0 : Boolean(focusSlot.flags & 4));
    flagDrsEl?.classList.toggle("on", Boolean(focusSlot.drs));
  }

  let tvTargetFov = 56;
  const wasSnapFrame = snapCamera;
  if (cameraMode === "tv") {
    const station = (_rrRivalFocusView[tvFocusIdx] ?? _tvFocusPlayerSnap).station;
    _tvTel.speed = focusSlot.speed;
    _tvTel.brake = focusBrake;
    _tvTel.lonG = (focusSlot.flags & 2) ? -2.2 : 0.4;
    _tvTel.steer = focusMotion?.steer ?? focusSlot.steer;
    tvTargetFov = filmDriver(focusObj, focusCode, station, dtSec, _rrRivalFocusView, true, rv.timeSec);
    fov = tvLens(camera, tvTargetFov, fov, dtSec, snapLens);
  } else if (cameraMode === "drone") {
    const at = (_rrRivalFocusView[tvFocusIdx] ?? _tvFocusPlayerSnap).station;
    camera.userData.tvFocusCode = focusCode;
    fov = aerial.film(camera, focusObj, at, focusSlot.speed, rv.playing ? dtSec * rv.rate : 0,
      snapCamera, cameraLockEl.checked, rescue?.medical);
  } else if (localEye) {
    rv.localSeat.isHelmet = cameraMode === "helmet";
    fov = Number(cockpitFovEl.value);
    car.userData.placeCockpitEye(camera, 0, 0, fov, null, 0, 0, 0, rv.localSeat);
  } else if (cameraMode === "tcam" || cameraMode === "rearwing" || cameraMode === "cockpit" || cameraMode === "helmet") {
    _tvTel.speed = focusSlot.speed;
    _tvTel.brake = focusBrake;
    _tvTel.lonG = 0;
    _tvTel.steer = focusMotion?.steer ?? focusSlot.steer;
    _tvOnboardOpts.cornerTag = "";
    _tvOnboardOpts.didCut = snapCamera;
    _tvOnboardOpts.reverse = false;
    const onbMode = cameraMode === "rearwing" ? "rearwing" : "tcam";
    tvTargetFov = applyBroadcastOnboardCamera(camera, focusObj, onbMode, _tvTel, _tvOnboardOpts);
    fov = cameraMode === "cockpit" || cameraMode === "helmet" ? Number(cockpitFovEl.value) : tvTargetFov;
  } else {
    // Chase / Bumper follow on focused car
    _camFwd.set(0, 0, 1).applyQuaternion(focusObj.quaternion).normalize();
    const distBack = cameraMode === "bumper" ? -2.35 : 6.2;
    const liftY = cameraMode === "bumper" ? 0.42 : 2.15;
    camera.position.copy(focusObj.position).addScaledVector(_camFwd, -distBack).addScaledVector(_worldUp, liftY);
    _camB.copy(focusObj.position).addScaledVector(_camFwd, cameraMode === "bumper" ? 24 : 1.5);
    _camB.y += cameraMode === "bumper" ? 0.42 : 0.95;
    const view = rescue?.medical?.incident;
    if (cameraMode === "chase" && view) {
      const driver = _rrRivalFocusView[tvFocusIdx] ?? _tvFocusPlayerSnap;
      const incident = incidentView(focusObj, focusSlot.speed, driver.station, driver, rv.timeSec);
      view.chase(camera.position, _camB, focusObj, dtSec, _rrRivalFocusView, car, snapCamera, incident);
    }
    camera.up.copy(_worldUp);
    camera.lookAt(_camB);
    fov = cameraMode === "bumper" ? 58 : 56;
  }
  snapCamera = false;
  snapLens = false;
  if (Math.abs(camera.fov - fov) > 0.005) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }

  if (tvCamPillEl) {
    if (!myDashEl.hidden) myDashEl.hidden = true; // Replay telemetry follows the selected car.
    const showPill = followsField(cameraMode) || tvManualFocusIdx !== null;
    tvCamPillEl.hidden = !showPill;
    tvCamPillEl.disabled = true;
    if (showPill) {
      const baseLbl = cameraMode === "tv" ? (camera.userData.tvLabel || "Trackside") : (CAMERA_LABELS[cameraMode] || "On board");
      const lbl = `${baseLbl} · ${focusCode}`;
      const isOnb = !followsField(cameraMode) || camera.userData.tvArchetype === "onboard" || camera.userData.tvArchetype === "tcam" || camera.userData.tvArchetype === "rearwing";
      if (lbl !== _lastTvCamLabel) {
        _lastTvCamLabel = lbl;
        if (tvCamTextEl) tvCamTextEl.textContent = lbl;
      }
      if (isOnb !== _lastTvCamOnboard) {
        _lastTvCamOnboard = isOnb;
        tvCamPillEl.classList.toggle("onboard", isOnb);
      }
    }
  }

  const timeSec = now * 0.001;
  if (crowdLife?.casualties) keepAway(camera.position, crowdLife.casualties.scene); // no close-ups of people who are hurt
  scene.userData.apexCockpit = localEye;
  runWeather();
  lighting.update(timeSec, camera, !rv.playing, false);
  ambience.userData.updateAmbience?.(timeSec, lighting.wetness, focusObj.position);
  drones.update(rv.timeSec, focusObj.position, camera.position, true);
  ambience.userData.focusVerge(camera);
  camera.updateMatrixWorld();
  _camRightVec.set(camera.matrixWorld.elements[0], camera.matrixWorld.elements[1], camera.matrixWorld.elements[2]).normalize();
  _camForwardVec.set(-camera.matrixWorld.elements[8], -camera.matrixWorld.elements[9], -camera.matrixWorld.elements[10]).normalize();
  _camUp.set(camera.matrixWorld.elements[4], camera.matrixWorld.elements[5], camera.matrixWorld.elements[6]).normalize();
  audio.setListenerPose?.(
    camera.position.x, camera.position.y, camera.position.z,
    _camForwardVec.x, _camForwardVec.y, _camForwardVec.z,
    _camUp.x, _camUp.y, _camUp.z,
  );
  if (crowdLife) {
    // The crowd lives in replay time: slow motion slows it, a jump re-staffs the stands
    const crowdDt = rv.timeSec - rv.crowdTimeSec;
    rv.crowdTimeSec = rv.timeSec;
    if (crowdDt < -0.05 || crowdDt > 1.5) resetCrowd(150);
    const c = _crowdLifeCtx;
    c.timeSec = timeSec;
    c.carPos.copy(focusObj.position);
    c.carSpeed = (tvFocusIdx >= 0 && tvFocusIdx < nRivals ? _raceReplaySamplePool[tvFocusIdx + 1].speed : p.speed) || 0;
    c.camPos.copy(camera.position);
    c.camFwd.copy(_camForwardVec);
    c.cockpit = false;
    c.racing = false;
    c.flagMode = 0;
    c.caution = false;
    beginCrowdRivals();
    for (let i = 0; i <= nRivals; i++) {
      if (i === (tvFocusIdx >= 0 && tvFocusIdx < nRivals ? tvFocusIdx + 1 : 0)) continue;
      const o = _raceReplaySamplePool[i];
      if (rv.review && (o.flags & 64)) continue;
      offerCrowdRival(o.x, o.y, o.z, o.speed, Math.atan2(2 * (o.qx * o.qz + o.qw * o.qy), 1 - 2 * (o.qx * o.qx + o.qy * o.qy)));
    }
    endCrowdRivals();
    c.rivals = _crowdLifeRivalsOut.length ? _crowdLifeRivalsOut : null;
    c.tick = Math.round((rv.timeSec * 1000) / DT_MS); // the same people are hurt at the same moment, nobody else
    c.carYaw = headingOf(focusObj.quaternion);
    c.loose = null;
    if (crowdLife.casualties) crowdLife.casualties.replaying = true;
    stepCrowdLife(Math.min(0.05, Math.max(0, crowdDt)), !rv.playing);
  }
  syncSoundScene("replay");
  if (rv.playing && !audio.muted) {
    audio.setStill(false);
    const focusInPit = (focusSlot.flags & 1) !== 0;
    const focusRpm = focusSlot.rpm > 800 ? focusSlot.rpm : (950 + focusSlot.speed * 185);
    const focusGear = focusSlot.gear ?? 1;
    const focusThr = focusMotion?.throttle ?? (focusBrake > 0.2 ? 0 : Math.max(0.08, Math.min(1, (focusRpm - 1800) / 5200)));
    _rrAudioRpm = focusRpm;
    _rrAudioGear = focusGear;
    _rrAudioState.tick = Math.max(1, Math.round(rv.timeSec * 400));
    _rrAudioState.speed = focusSlot.speed;
    _rrAudioState.pos[0] = focusSlot.x;
    _rrAudioState.pos[1] = focusSlot.y;
    _rrAudioState.pos[2] = focusSlot.z;
    const fqx = focusSlot.qx, fqy = focusSlot.qy, fqz = focusSlot.qz, fqw = focusSlot.qw;
    _rrAudioState.linVel[0] = focusMotion?.linVel?.[0] ?? 2 * (fqx * fqz + fqw * fqy) * focusSlot.speed;
    _rrAudioState.linVel[1] = focusMotion?.linVel?.[1] ?? 2 * (fqy * fqz - fqw * fqx) * focusSlot.speed;
    _rrAudioState.linVel[2] = focusMotion?.linVel?.[2] ?? (1 - 2 * (fqx * fqx + fqy * fqy)) * focusSlot.speed;
    _rrAudioState.quat[0] = fqx;
    _rrAudioState.quat[1] = fqy;
    _rrAudioState.quat[2] = fqz;
    _rrAudioState.quat[3] = fqw;
    _rrAudioState.wheels = focusMotion?.wheels ?? _rrAudioWheels;
    if (!focusMotion?.wheels) {
      const focusLock = (focusSlot.flags & 4) ? -0.45 : 0;
      const latSlipEst = Math.max(-0.22, Math.min(0.22, (focusMotion?.steer ?? focusSlot.steer) * Math.min(1, focusSlot.speed / 35) * 0.16));
      for (let w = 0; w < 4; w++) {
        _rrAudioWheels[w].slipAngle = latSlipEst;
        _rrAudioWheels[w].slipRatio = w < 2 ? focusLock : 0;
      }
    }
    _rrAudioExtras.weather = weatherSound(lighting, _camRightVec, _soundWeather);
    _rrAudioExtras.pitLimiter = focusInPit ? 0.8 : 0;
    _rrAudioExtras.pitAsphalt = focusInPit;
    _rrAudioExtras.drs = focusMotion?.wingPosition ?? ((focusSlot.drs > 0.5) ? 1 : 0);
    // Measure camera velocity in recording seconds. A cut or a seek
    // changes the listener, without a high-speed trip between the two.
    const heardDt = rv.timeSec - rv.micTime;
    const continuous = heardDt > .0005 && heardDt < .25 && Math.abs(heardDt - dtSec * rv.rate) < .01;
    if (continuous) _rrMicVel.subVectors(camera.position, _rrMicPrev).multiplyScalar(1 / heardDt);
    if (wasSnapFrame || camera.userData.tvDidCut || !continuous || _rrMicVel.lengthSq() > 150 * 150) {
      _rrMicVel.set(0, 0, 0);
      audio.trackside.clear();
      audio.contacts.clear();
      audio.surfaces.clear();
    }
    rv.micTime = rv.timeSec;
    _rrMicPrev.copy(camera.position);
    _rrAudioExtras.camVel = _rrMicVel;
    const audioCamMode = cameraMode === "drone" ? "tv" : cameraMode === "tv" && (
      camera.userData.tvArchetype === "onboard"
      || camera.userData.tvArchetype === "tcam"
      || camera.userData.tvArchetype === "rearwing"
    ) ? "tcam" : cameraMode;
    const right = typeof setTvMicRight === "function" ? setTvMicRight(audioCamMode) : _camRightVec;
    _rrAudioExtras.camRight = right;
    _rrAudioExtras.contactState = playerGone ? null : _rrFxState;
    _rrAudioExtras.contactTime = rv.review ? undefined : replayTick / TICK_RATE;
    audio.update(
      _rrAudioState, focusThr, focusMotion?.wheels ? _reviewAudioSim : _rrAudioSim, dtMs, false, false, focusBrake,
      audioCamMode, lighting.wetness, camera.position, rv.rate, null, 0, null, _rrAudioExtras,
    );

    const focusPoolIdx = (tvFocusIdx >= 0 && tvFocusIdx < nRivals) ? (tvFocusIdx + 1) : 0;
    _rrRivalAudioActive.length = 0;
    const camX = camera.position.x, camY = camera.position.y, camZ = camera.position.z;
    const rx = right.x, ry = right.y, rz = right.z;
    for (let i = 0; i < count; i++) {
      if (i === focusPoolIdx) continue;
      const s = _raceReplaySamplePool[i];
      if (rv.review && (s.flags & 64)) continue;
      const dx = s.x - camX, dy = (s.y + 0.45) - camY, dz = s.z - camZ;
      const dist = Math.hypot(dx, dy, dz);
      if (!Number.isFinite(dist) || dist > RIVAL_HEAR_M) continue;
      let insertAt = _rrRivalAudioActive.length;
      if (insertAt >= _rrRivalAudioPool.length) {
        if (dist >= _rrRivalAudioActive[_rrRivalAudioPool.length - 1].dist) continue;
        insertAt = _rrRivalAudioPool.length - 1;
      }
      const slot = insertAt < _rrRivalAudioActive.length
        ? _rrRivalAudioActive[insertAt]
        : _rrRivalAudioPool[insertAt];
      const invD = 1 / Math.max(1.0, dist);
      const sqx = s.qx, sqy = s.qy, sqz = s.qz, sqw = s.qw;
      const rivalMotion = i ? poses?.[rv.rivalMeta[i - 1].i] : motion;
      const svx = rivalMotion?.linVel?.[0] ?? 2 * (sqx * sqz + sqw * sqy) * s.speed;
      const svy = rivalMotion?.linVel?.[1] ?? 2 * (sqy * sqz - sqw * sqx) * s.speed;
      const svz = rivalMotion?.linVel?.[2] ?? (1 - 2 * (sqx * sqx + sqy * sqy)) * s.speed;
      const toward = (dx * (_rrMicVel.x - svx) + dy * (_rrMicVel.y - svy) + dz * (_rrMicVel.z - svz)) * invD;
      const doppler = Math.max(0.72, Math.min(1.32, 343 / (343 - Math.max(-95, Math.min(95, toward)))));
      const pan = Math.max(-0.92, Math.min(0.92, (dx * rx + dy * ry + dz * rz) / Math.max(3.0, dist)));
      if (s.rpm < 500 && s.speed < 0.5) continue; // a wreck: its engine is off, or the car is gone
      const sBrake = rivalMotion?.brake ?? ((s.flags & 2) ? 0.85 : 0);
      const sRpm = s.rpm > 800 ? s.rpm : (1100 + s.speed * 185);
      slot.id = i === 0 ? "__player__" : (rv.rivalMeta[i - 1]?.id || rv.rivalMeta[i - 1]?.code || `rr_${i}`);
      slot.dist = dist;
      slot.pan = pan;
      slot.doppler = doppler;
      slot.rate = rv.rate;
      slot.rpm = sRpm;
      slot.throttle = rivalMotion?.throttle ?? (sBrake > 0.2 ? 0.08 : Math.max(0.12, Math.min(1, (sRpm - 1600) / 5200)));
      slot.brake = sBrake;
      slot.speed = s.speed;
      slot.gear = s.gear ?? 1;
      slot.lockup = rivalMotion?.lockup ?? ((s.flags & 4) ? 0.85 : 0);
      slot.pop = (s.flags & 16) ? 0.75 : 0;
      slot.x = s.x;
      slot.y = s.y + 0.45;
      slot.z = s.z;
      if (_rrRivalAudioActive.length < _rrRivalAudioPool.length) {
        _rrRivalAudioActive.push(slot);
      }
      let k = _rrRivalAudioActive.length - 1;
      while (k > 0 && _rrRivalAudioActive[k].dist < _rrRivalAudioActive[k - 1].dist) {
        const tmp = _rrRivalAudioActive[k - 1];
        _rrRivalAudioActive[k - 1] = _rrRivalAudioActive[k];
        _rrRivalAudioActive[k] = tmp;
        k--;
      }
    }
    audio.updateRivals?.(_rrRivalAudioActive, audioCamMode);
  } else {
    rv.micTime = NaN;
    audio.setStill(true);
    audio.updateRivals?.(null, cameraMode);
  }

  trackGroup.userData.reflectSurface(renderer, scene, camera, pSt / track.S, lighting.wetness, timeSec);
  const exposure = lighting.currentExposure ?? 1.05;
  if (postFxEnabled) {
    const tvAp = cameraMode === "tv" && Number.isFinite(camera.userData.tvDofAperture) ? camera.userData.tvDofAperture : (cameraMode === "tv" ? 3.5 : 0);
    const tvCh = cameraMode === "tv" && Number.isFinite(camera.userData.tvChroma) ? camera.userData.tvChroma : 0;
    _postFxParams.exposure = exposure;
    _postFxParams.capture = false;
    _postFxParams.focusDistance = camera.position.distanceTo(focusObj.position);
    _postFxParams.aperture = Math.min(tvAp, tvBlur(camera.fov, _postFxParams.focusDistance));
    _postFxParams.shutter = tvShutter();
    _postFxParams.panning = cameraMode === "tv" && lighting.darkness < 0.5;
    _postFxParams.lensTurns = cameraMode === "tv" || cameraMode === "drone";
    _postFxParams.telephotoChroma = tvCh;
    _postFxParams.bloomStrength = lighting.bloomStrength ?? 0.40;
    _postFxParams.bloomThreshold = lighting.bloomThreshold ?? 1.05;
    _postFxParams.speedNorm = Math.min(1.1, focusSlot.speed / 82);
    _postFxParams.wetness = lighting.wetness;
    _postFxParams.timeSec = timeSec;
    _postFxParams.cockpit = localEye;
    _postFxParams.helmetCam = localEye && cameraMode === "helmet" ? 1 : 0;
    _postFxParams.impactChroma = 0;
    _postFxParams.latG = 0;
    _postFxParams.dtSec = dtSec;
    _postFxParams.cameraCut = Boolean(wasSnapFrame || camera.userData.tvDidCut);
    camera.userData.tvDidCut = false; // it counts for one picture, also when the viewer leaves television in that very one
    _postFxParams.heatPlume0 = _heatPlume0.set(0, 0, 0, 0);
    _postFxParams.heatPlume1 = _heatPlume1.set(0, 0, 0, 0);
    _postFxParams.heatPlume1Shear = -1;
    postFx.render(_postFxParams);
  } else {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = exposure;
    renderer.render(scene, camera);
  }

  const arrow = playerGone ? focusSlot : p;
  _carMinimapPos[0] = arrow.x; _carMinimapPos[1] = arrow.y; _carMinimapPos[2] = arrow.z;
  _camA.set(0, 0, 1).applyQuaternion(playerGone ? focusObj.quaternion : car.quaternion);
  _minimapYellowZones.length = 0;
  _minimapExtras.pitRejoinS = null;
  _minimapExtras.drsActive = false;
  minimap.draw(_carMinimapPos, 0, null, Math.atan2(_camA.z, _camA.x), _rrDotsActive, _minimapExtras);
}

function renderFrame(now) {
  input.beginFrame();
  try {
    ensureCanvasSize(); // heal a 0×0 boot buffer / DPR change (see resize)
    const dtMs = Math.max(0, Math.min(now - last, 250)); // monotonic + anti-spiral clamp
    if (now > last) last = now;
    pollGamepadUI(dtMs);
    if (input.wheelPagePressed()) cycleMfdPage();
    if (finishFilm) {
      online?.pump();
      try { drawFinishFilm(now, dtMs); }
      catch (e) { console.warn("Returning to the results", e); skipCheckeredBanner(); }
      return;
    }
    if (raceReplayViewer) {
      drawRaceReplayFrame(now, dtMs);
      return;
    }
    if (viewer) {
      const tape = viewer.recording.tape;
      tape.advance(dtMs);
      if (replayGhostOn && replayGhostRef && replayGhostSim) {
        syncReplayGhostToTick(Math.round(tape.time));
      }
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
    online?.pump();
    advance(dtMs, last);

    if (drill && !drill.mark) {
      const tape = drill.recording.tape;
      ghostIdx = drill.start + ticks.length;
      tape.playing = false;
      tape.seek(ghostIdx + acc / DT_MS);
      tape.advance(0);
      ghostPrev = tape.prev;
      ghostCurr = tape.curr;
    }
    // Direct steering previews immediately. For assisted sticks the packet
    // carries stick demand, so show the angle actually applied to the car.
    const race = online?.race?.phase === "live" ? online.race : null;
    const live = race?.latest;
    const fraction = Math.min(acc / DT_MS, 1);
    const alpha = race?.rollback ? race.rollback.alpha : (race && !race.practice ? race.viewAlpha(fraction) : fraction);
    race?.rollback?.decayOffsets(dtMs);
    drawFrame(now, dtMs, sim, prev, curr, alpha,
      live ? live.brake / 65535 : lastBrake, live ? live.throttle / 65535 : lastThrottle,
      live && !(live.flags & (STEER_SOFT | STEER_FULL)) ? live.steer / 32767 : lastSteer, lastOffTrack, started);
  } finally {
    input.endFrame();
  }
}

let justLooking = false; // a frame that only finds out what will be seen
function drawFrame(now, dtMs, sim, prev, curr, alpha, lastBrake, lastThrottle, lastSteer, lastOffTrack, started) {
  if (referenceLine) {
    referenceLine.visible = !viewer && !_hurtShown && !carGivenUp && drivingLineEl.checked;
    if (referenceLine.visible) referenceLine.userData.showAhead(curr.lapProgress);
  }
  const drivingPit = online?.race?.rollback?.world.pits?.[online.race.seat] ?? pitMgr;
  const pitSnap = drivingPit.snapshot();
  poseGroup(car, prev, curr, alpha);
  if (online?.race?.rollback && online.race.phase === "live") {
    online.race.rollback.applyOffset(car, online.race.seat);
  }

  // Render-only Pit-Stop Theater: hydraulic quick-jack lift (0.095 m),
  // A service can include body repairs or a hold for traffic. Neither
  // should slow or delay the wheel work.
  let pitJackLift = 0;
  if (!viewer && started && pitSnap && pitSnap.state === "servicing") {
    const pitDur = Math.max(1.8, pitSnap.serviceDuration || PIT_SERVICE_DURATION_SEC);
    const pitScale = pitDur / 3.2;
    const el = pitSnap.serviceElapsed;
    const liftEnd = 0.24 * pitScale;
    const dropStart = Math.max(liftEnd + 0.2, pitDur - JACK_DROP_LEAD);
    let rollImp = 0, pitchImp = 0;
    if (el >= 0.05 * pitScale && el < liftEnd) {
      const u = (el - 0.05 * pitScale) / Math.max(0.05, liftEnd - 0.05 * pitScale);
      pitJackLift = 0.095 * (u * u * (3 - 2 * u));
      pitchImp = -0.008 * Math.sin(u * Math.PI);
    } else if (el >= liftEnd && el < dropStart) {
      pitJackLift = 0.095;
    } else if (el >= dropStart && el <= pitDur + 0.05) {
      const u = Math.min(1, (el - dropStart) / 0.23);
      if (u < 0.45) {
        const d = u / 0.45;
        pitJackLift = 0.095 * (1 - d * d);
      } else {
        const b = (u - 0.45) / 0.55;
        pitJackLift = -0.019 * Math.sin(b * Math.PI * 1.5) * Math.exp(-b * 2.8);
      }
      if (drivingPit === pitMgr && !_pitDropFired) {
        _pitDropFired = true;
        audio.playPitDrop?.(isCockpitLike(cameraMode));
        haptics.triggerPulse?.(0.72, 0.30, 85);
      }
    }
    for (let g = 0; g < 4; g++)
      rollImp += wheelImpulse(pitSnap.cornerProg[g], drivingPit.cornerSeconds(g), g);
    car.position.y += pitJackLift;
    if (Math.abs(rollImp) > 1e-5 || Math.abs(pitchImp) > 1e-5) {
      _pitJackEuler.set(pitchImp, 0, rollImp, "YXZ");
      _pitJackQuat.setFromEuler(_pitJackEuler);
      car.quaternion.multiply(_pitJackQuat);
    }
  }
  // Smooth interpolated ghost proximity fade (10.0m -> 4.5m onboard, 7.5m -> 3.2m chase)
  // and depth-prepass cutoff so nearly-invisible ghosts never punch a Z-buffer hole.
  // Also supports Dual-Car Ghost Replay in Time Trial watch() (G key)!
  if (netField) {
    const rbDraw = online?.race?.rollback && online.race.phase === "live" ? online.race.rollback : null;
    netField.draw(now, alpha, rbDraw ? (mesh, a, b, t, seat) => {
      poseGroup(mesh, a, b, t);
      rbDraw.applyOffset(mesh, seat);
    } : poseGroup, camera.position, _camForwardVec);
    online.showStandings(netField.board, now);
  }
  const replayGhostEligible = Boolean(viewer && replayGhostOn && replayGhostRef && replayGhostCurr && replayGhostTick < replayGhostRef.lapTicks);
  const liveGhostEligible = !viewer && !isLiveAiRace() && !!ghost && !!ghostCurr && !loadingGhost && ghostIdx < ghost.lapTicks && showGhostEl.checked;
  const ghostEligible = liveGhostEligible || replayGhostEligible;
  let ghostAlpha = 0;
  if (ghostEligible) {
    if (replayGhostEligible) {
      poseGroup(ghostCar, replayGhostPrev ?? replayGhostCurr, replayGhostCurr, alpha);
    } else {
      poseGroup(ghostCar, ghostPrev ?? ghostCurr, ghostCurr, drill?.recording.tape?.alpha ?? alpha);
    }
    const onboard = isCockpitLike(cameraMode) || cameraMode === "tcam" || cameraMode === "bumper" || cameraMode === "rearwing";
    const nearD = onboard ? 4.5 : 3.2;
    const farD = onboard ? 10.0 : 7.5;
    const dSq = car.position.distanceToSquared(ghostCar.position);
    if (dSq > nearD * nearD) {
      const f = dSq >= farD * farD ? 1 : Math.max(0, Math.min(1, (Math.sqrt(dSq) - nearD) / (farD - nearD)));
      ghostAlpha = f * f * (3 - 2 * f);
    }
  }
  if (carGivenUp) ghostAlpha = 0; // nothing of an earlier lap beside the wreck
  ghostCar.visible = ghostAlpha > 0.005;
  if (ghostCar.visible) {
    const showDepth = ghostAlpha > 0.18;
    for (let i = 0; i < ghostDepthMeshes.length; i++) {
      ghostDepthMeshes[i].visible = showDepth;
    }
    for (let i = 0; i < ghostFadeMats.length; i++) {
      ghostFadeMats[i].mat.opacity = ghostFadeMats[i].base * ghostAlpha;
    }
  }

  const dtSec = dtMs * 0.001;
  // Use the same 100 Hz history in both views. Camera motion keeps
  // its comfort limit even when the measured acceleration goes higher.
  const telemetryPanel = viewer ? telemetry.replayPanel(sim, !!(sim.wet ?? wet), telemetry.visible) : telemetry;
  const liveLatG = telemetryPanel.viewLatG;
  const liveLonG = telemetryPanel.viewLonG;
  const inSeat = started && !photo.active && (cameraMode === "cockpit" || cameraMode === "helmet");
  _feelParams.lean = inSeat ? calmLean(((Math.floor((Number.isFinite(curr.lapProgress) ? curr.lapProgress : 0) * track.S) % track.S) + track.S) % track.S) : 0;
  poseWheels(prev, curr, alpha, sim, liveLatG);
  if (pitJackLift > 0.001) {
    for (let i = 0; i < 4; i++) {
      wheelMeshes[i].position.y += pitJackLift * 0.72;
      _wheelLocals[i].copy(wheelMeshes[i].position);
      car.worldToLocal(_wheelLocals[i]);
    }
    car.userData.updateSuspension?.(_wheelLocals, null);
  }
  updateShadow(wheelMeshes, curr.tick === 0 || heldPlayerCar() !== null, lighting.wetness);

  // Pit-entry warning klaxon on rising edge of drivingPit.inPitZone + 10-person pit crew 4-corner sync, stereo air guns & N2 puffs!
  const inPitZoneNow = started && !viewer && Boolean(drivingPit.inPitZone);
  if (inPitZoneNow && !_prevInPitZone) {
    audio.playPitKlaxon?.();
  }
  _prevInPitZone = inPitZoneNow;
  audio.service.approach(inPitZoneNow && drivingPit.serviceEnabled);

  const inCockpitAudio = isCockpitLike(cameraMode);
  let activeWheelWork = drivingPit === pitMgr ? wheelWork : null;
  if (drivingPit !== pitMgr && started && !viewer && !justLooking && online.race.phase === "live") {
    activeWheelWork = hostedService.present(drivingPit, pitSnap, inCockpitAudio, audio, haptics);
    if (hostedService.leftLane) syncPitBox3D(false);
  }
  if (started && !viewer && pitSnap && pitSnap.state !== "track") {
    const isServ = pitSnap.state === "servicing";
    const isRel = pitSnap.state === "released" && pitSnap.penaltyWork !== false; // after a stop and go nobody has touched the car
    const isAct = isServ || isRel || pitSnap.state === "penalty" || pitSnap.state === "in_pit_lane" || pitSnap.state === "in_box";
    const servProg = isServ ? Math.max(0, Math.min(1, pitSnap.serviceProgress ?? 0)) : (isRel ? 1 : 0);
    const cornerProg = drivingPit.getCornerProgress();
    const pitComp = drivingPit === pitMgr ? plannedPitCompound() : "M";
    const job = isServ ? pitSnap : isAct && !isRel && drivingPit.serviceEnabled ? pitRepairs(plannedWork, sim) : null;
    syncPitBox3D(isAct, isServ, isRel, servProg, cornerProg, pitComp, job);
    if (isServ && cornerProg && activeWheelWork) {
      for (let c = 0; c < 4; c++) {
        const nozzle = raceDayWorldGroup?.userData?.getPitCornerWorldPos?.(c, _pitGunPos, _pitGunDir);
        if (activeWheelWork.step(c, cornerProg[c], drivingPit.cornerSeconds(c), audio, inCockpitAudio, nozzle ? _pitGunPos : null)) {
          haptics.triggerPulse?.(0.24, 0.56, 50);
          if (nozzle) {
            effects.emitPitAirPuff?.(_pitGunPos, _pitGunDir);
          }
        }
      }
    } else if (drivingPit === pitMgr) wheelWork.reset();
  }
  const limActiveNow = started && !viewer && Boolean(drivingPit.limiterActive);
  if (limActiveNow !== _prevPitLimiter) {
    _prevPitLimiter = limActiveNow;
    audio.playTelemetryChime?.("pit_limiter");
    haptics.triggerPulse?.(0.24, 0.42, 45);
  }

  const idle = viewer ? !sim.playing : frozen || countdownMs > 0 || !started || !running();
  const gridRevNow = !viewer && started && countdownMs > 0 && !frozen && running()
    && (isLiveAiRace() || (!drill && (lastBrake > 0.15 || lastHandbrake)));
  // Smoothly decay impact chromatic dispersion & spike on heavy kerb bumpstop slams
  if (!started || photo.active) {
    _impactChroma = 0;
  } else {
    if (!idle && _lastSubBumpstop > 0.45) {
      _impactChroma = Math.min(1, Math.max(_impactChroma, (_lastSubBumpstop - 0.35) * 0.55));
    }
    if (_impactChroma > 0.001) {
      _impactChroma = Math.max(0, _impactChroma * Math.exp(-5.5 * dtSec) - 0.01 * dtSec);
    } else {
      _impactChroma = 0;
    }
  }
  // Live Qualifying Tower simulation tick during qualify_race
  if (isQualifyingTower() && !viewer && started) {
    aiRace.stepQualifyingTower?.(idle ? 0 : dtSec, curr.lapProgress, bestMs);
  }
  if (goLightUntil && now > goLightUntil && countdownMs <= 0) {
    goLightUntil = 0;
    ambience.userData.setStartLights?.(0, false);
  }
  if (!gantryFadedForLap && started && (viewer || countdownMs <= 0)) {
    const simElapsedMs = (viewer ? (sim.time || 0) : (drill ? ticks.length : Math.max(ticks.length, curr?.lapTicks || 0))) * DT_MS;
    if (simElapsedMs >= 700 || (curr?.lapTime >= 0.70)) fadeStartGantryForLap();
  }

  const rpmNow = gridRevNow ? gridLaunchRpm : sim.rpm();
  const gearNow = sim.gear() ?? 1;
  const manualShiftNow = !viewer && !input.gearAuto;
  const shiftCueRpm = !manualShiftNow ? SHIFT_LIGHT_RPM :
    sim.boost() > 0.05 ? OPTIMAL_BOOST_SHIFT_RPM : OPTIMAL_MANUAL_SHIFT_RPM;
  if (ffb && !viewer) {
    if (input.kbAssist.keyboardOnly || idle || document.hidden || !document.hasFocus() || curr.speed <= 1.5) ffb.release();
    else ffb.flush();
    mFfbEl.value = ffb.command;
    if (!idle && !input.kbAssist.keyboardOnly && ffb.saturated) {
      ffbClipHoldSec = Math.min(2, ffbClipHoldSec + dtSec);
    } else {
      ffbClipHoldSec = Math.max(0, ffbClipHoldSec - dtSec * 3);
    }
  } else {
    ffbClipHoldSec = 0;
  }
  const timeSec = photo.active ? photo.sceneTime : now * 0.001;
  const matchForAudio=!viewer && online?.race?.phase==="live" ? online.race : null;
  const pedals=_driverFeedback.read(matchForAudio?.rollback?.world ?? matchForAudio?.world,matchForAudio?.seat,viewer ? null : input,
    lastThrottle,lastBrake,idle,dtMs);
  const tcActiveNow=pedals.tc;
  const absActiveNow=pedals.active;
  const stabActiveNow = !viewer && !idle && (
    Math.abs(input.kCounterEnv) > 0.035 || Math.abs(input.padCounterEnv) > 0.035
  );

  // Camera seats (C cycles) — all posed from the interpolated render state
  // (car group position/quaternion) + physics-derived simulator-grade head/neck
  // suspension motion & vestibulo-ocular horizon lock (zero physics coupling).
  const stable = cameraLockEl.checked;
  const chaseAmount = stable ? 0 : chaseMotionEl.valueAsNumber / 100;
  const horizonLockVal = horizonLockEl ? Number(horizonLockEl.value) / 100 : 0.65;
  const headMotionVal = headMotionEl ? Number(headMotionEl.value) / 100 : 0.65;
  const viewerRack = viewer ? sim.ffbTorque?.() : 0;
  const rackNow = viewer ? (Number.isFinite(viewerRack) ? viewerRack : 0) : lastRackNm;
  const draftLevelNow = isLiveAiRace() && !idle && !viewer ? (aiRace.playerDraftBest ?? 0) : 0;
  // Compute car lateral velocity slip angle (rad) for countersteer-aware look-to-apex
  let velSlipNow = 0;
  if (curr.speed > 6 && curr.linVel && curr.quat) {
    const cq = curr.quat;
    const fx = 2 * (cq[0] * cq[2] + cq[3] * cq[1]);
    const fz = 1 - 2 * (cq[0] * cq[0] + cq[1] * cq[1]);
    const rx = 1 - 2 * (cq[1] * cq[1] + cq[2] * cq[2]);
    const rz = 2 * (cq[0] * cq[2] - cq[3] * cq[1]);
    const vFwd = curr.linVel[0] * fx + curr.linVel[2] * fz;
    const vLat = curr.linVel[0] * rx + curr.linVel[2] * rz;
    if (vFwd > 3) velSlipNow = Math.max(-0.45, Math.min(0.45, Math.atan2(vLat, vFwd))) * Math.min(1, (vFwd - 3) / 3); // fades out before the car stands
  }
  const radDmgL = sim.zoneDamage?.(3) ?? 0;
  const radDmgR = sim.zoneDamage?.(4) ?? 0;
  const radDmg = Math.max(radDmgL, radDmgR);
  const engineDamage = sim.engineDamage?.();
  const engDmg = engineDamage ?? 0;
  const overallDmgNow = sim.damage?.(0) ?? 0;
  const scrapeInt = sim.scrapeIntensity?.() ?? 0;
  for (let i = 0; i < 4; i++) {
    const loadI = sim.tireLoad?.(i);
    _subtickLoads[i] = loadI ?? NaN;
    _audioTireLoad[i] = loadI ?? 0;
    _audioTireUtil[i] = sim.tireUtilization?.(i) ?? 0;
    _wheelDmgArr[i] = sim.wheelDamage?.(i) ?? 0;
    _feelParams.wheelDamage[i] = viewer ? 0 : _wheelDmgArr[i] * wheelContact.roll[i];
  }
  flyChaser(idle || photo.active ? 0 : dtSec, drivingPit.onPitAsphalt);
  // Predictive upcoming track curvature (rad/m, +left / -right) over 25 to 72 m, about 0.9 s ahead
  let apexCurvNow = 0, gazeCurvNow = 0;
  if (track.tangent && track.S > 4 && curr.speed > 5) {
    const progNow = Number.isFinite(curr.lapProgress) ? curr.lapProgress : 0;
    const stIdx = ((Math.floor(progNow * track.S) % track.S) + track.S) % track.S;
    const lookM = Math.max(25, Math.min(72, curr.speed * 0.9)); // the head of a racing driver leads the turn by about a second
    const t0 = track.tangent[stIdx];
    _camFwd.set(0, 0, 1).applyQuaternion(car.quaternion);
    if (_camFwd.x * t0[0] + _camFwd.z * t0[2] > 0.3) {
      apexCurvNow = bendAhead(track, TRACK_AVG_DS, stIdx, 0, lookM);
      gazeCurvNow = bendAhead(track, TRACK_AVG_DS, stIdx, gazeFrom(curr.speed), gazeTo(curr.speed));
    }
    for (let i = 0; i < 4; i++) {
      const at = curr.wheels?.[i]?.pos;
      _feelParams.kerbs[i] = at && !drivingPit.onPitAsphalt ? kerbBelow(track, roadMap, bendOfTrack, at, stIdx) : 0;
    }
  } else _feelParams.kerbs.fill(0);
  _feelParams.dtSec = dtSec;
  _feelParams.quat = car.quaternion;
  _feelParams.wheels = curr.wheels;
  _feelParams.wheelState = curr;
  const replayContacts = viewer ? sim.currentWheelContacts() : null;
  _feelParams.tireLoads = replayContacts?.tireLoads ?? _subtickLoads;
  _feelParams.partFlags = replayContacts?.partFlags ?? sim.partFlags?.() ?? 0;
  _feelParams.brake = pedals.brake;
  _feelParams.wet = !!(sim.wet ?? wet);
  _feelParams.subtickShock = viewer ? 0 : _feelShock;
  _feelParams.speed = curr.speed;
  _feelParams.latG = liveLatG;
  _feelParams.lonG = liveLonG;
  _feelParams.steer = lastSteer;
  _feelParams.gear = gearNow;
  _feelParams.rackNm = rackNow;
  const visualOffTrack = lastOffTrack && !drivingPit.onPitAsphalt;
  _feelParams.offTrack = visualOffTrack;
  const waiting = !viewer && countdownMs > 0 && !frozen && running(); // on the grid the driver pulls his belts tight
  _feelParams.idle = (idle && !waiting) || !started || photo.active;
  _feelParams.horizonLock = horizonLockVal;
  _feelParams.headMotion = headMotionVal;
  _feelParams.stableView = stable;
  _feelParams.rpm = rpmNow ?? 900;
  _feelParams.draftLevel = draftLevelNow;
  _feelParams.velSlip = velSlipNow;
  _feelParams.scrapeIntensity = idle ? 0 : scrapeInt;
  _feelParams.engineDamage = engDmg;
  _feelParams.flatSpotSev = viewer ? null : wheelContact.activeFlat;
  _feelParams.wheelSpin = _wheelSpinArr;
  _feelParams.apexCurv = apexCurvNow;
  _feelParams.gazeCurv = gazeCurvNow;
  _feelParams.tired = Math.min(1, curr.tick / TICK_RATE / 2400); // forty minutes at the wheel
  _feelParams.strapped = viewer || countdownMs < 2300;
  const feel = cockpitFeel.step(_feelParams);
  // Drain 400 Hz subtick shock peak-hold after cockpitFeel consumes it
  _feelShock.maxVel = 0;
  _feelShock.bumpstop = 0;
  _feelShock.asymVel = 0;

  // Both live and recorded laps carry the actuator position. The threshold
  // drives the indicator only. Applying a second servo here would lag the car.
  const wingPosition = viewer ? viewer.recording.tape.drsOpen?.() : started ? sim.drsOpen() : 0;
  const pfTel = sim.partFlags?.() ?? 0;
  const drsActive = wingPosition > .5 && hasDrsWings(pfTel);
  if (isLiveAiRace() && !viewer) {
    aiRace.setPlayerDrs(drsActive);
    if (drsActive !== _prevDrsActive && started && !idle) {
      _prevDrsActive = drsActive;
      audio.playTelemetryChime?.(drsActive ? "drs_open" : "drs_close");
    }
  } else {
    _prevDrsActive = drsActive;
  }

  const aiYellowNow = Boolean(isLiveAiRace() && (aiRace.spotterState?.yellowAhead || aiRace.vsc?.active))
    || (rescue?.caution?.level ?? 0) > 0;
  const flagMode = after.out.red ? 4 // the session is stopped after a serious accident
    : (frozen && !invalid && !drill) ? 3
    : (lastOffTrack || invalid || aiYellowNow) ? 2
      : (lighting.wetness > 0.35 || wet) ? 1 : 0;

  const hasHandheldPad = Boolean(input.activeHandheldPad());
  _hapticsParams.partFlags = _feelParams.partFlags;
  _hapticsParams.tireLoads = _feelParams.tireLoads;
  _hapticsParams.pads = input.gamepads();
  _hapticsParams.state = curr;
  _hapticsParams.gear = gearNow;
  _hapticsParams.dtSec = dtSec;
  _hapticsParams.offTrack = visualOffTrack;
  _hapticsParams.wetness = lighting.wetness;
  // HUD pedals preview the next packet. Feel the pressure applied to this seat.
  // Expire held inputs with DriverFeedback's ABS cue so a stalled tick can't
  // turn its last pressure release into a fresh unassisted lock.
  _hapticsParams.brake = pedals.fresh ? pedals.brake : 0;
  _hapticsParams.throttle = pedals.fresh ? pedals.gas : 0;
  _hapticsParams.absActive = absActiveNow;
  _hapticsParams.idle = (idle && !gridRevNow) || !started || photo.active || !!viewer;
  _hapticsParams.disabled = input.kbAssist.keyboardOnly || (!hasHandheldPad && lastInputSource !== "gamepad") || document.hidden || !document.hasFocus();
  _hapticsParams.nowMs = now;
  _hapticsParams.rpm = rpmNow ?? 900;
  _hapticsParams.draftLevel = draftLevelNow;
  _hapticsParams.frontUndersteer = roadSample.frontUndersteer;
  _hapticsParams.tireUtil = _audioTireUtil;
  _hapticsParams.pitLimiter = !!drivingPit.limiterActive;
  _hapticsParams.manualShift = manualShiftNow;
  _hapticsParams.shiftCueRpm = shiftCueRpm;
  _hapticsParams.scrapeIntensity = idle ? 0 : scrapeInt;
  _hapticsParams.bumpstop = _lastSubBumpstop;
  _hapticsParams.texture = livingRoad && !idle ? roadGrain : 0;
  _hapticsParams.gridRpm = gridRevNow ? gridLaunchRpm : 0;
  _lastSubBumpstop = 0;
  haptics.update(_hapticsParams);

  if (dualSense?.connected) {
    const contacts = roadContactMask(curr.wheels, _feelParams.tireLoads, _hapticsParams.partFlags);
    triggerGrip(_dsParams, curr.wheels, contacts, _audioTireUtil, _hapticsParams.brake, curr.speed, curr);
    _dsParams.wetness = lighting.wetness ?? 0;
    _dsParams.brake = _hapticsParams.brake;
    _dsParams.throttle = _hapticsParams.throttle;
    _dsParams.speed = curr.speed;
    _dsParams.rpm = rpmNow ?? 900;
    _dsParams.shiftCueRpm = shiftCueRpm;
    _dsParams.absActive = !!(contacts & 3) && absActiveNow;
    _dsParams.tcActive = !!(contacts & 12) && tcActiveNow;
    _dsParams.drs = drsActive;
    _dsParams.yellowFlag = aiYellowNow || flagMode === 2;
    _dsParams.flagMode = flagMode === 2 ? 1 : 0;
    _dsParams.pitLimiter = !!drivingPit.limiterActive;
    _dsParams.launchMode = gridRevNow;
    _dsParams.launchOk = gridRevNow && gridLaunchRpm >= 4200 && gridLaunchRpm <= 5600;
    _dsParams.gridRpm = gridRevNow ? gridLaunchRpm : 0;
    _dsParams.dtSec = dtSec;
    _dsParams.idle = (idle && !gridRevNow) || !started || photo.active || !!viewer;
    _dsParams.disabled = input.kbAssist.keyboardOnly || document.hidden || !document.hasFocus();
    _dsParams.nowMs = now;
    dualSense.update(_dsParams);
  }

  // Driver Glance Left / Right / Rear-View (keys [ / ] / B + Gamepad Right Stick)
  const glanceTarget = (!started || photo.active || viewer || menu.open || config.open) ? 0
    : (glanceKeys.back ? Math.PI
      : glanceKeys.left ? 1.18
        : glanceKeys.right ? -1.18
          : glancePadYaw);
  const wasSnapFrame = snapCamera;
  // A broadcast lens can follow a rival. Pose the field before framing the driver.
  const fieldPosed = followsField(cameraMode) && isLiveAiRace() && !viewer;
  if (fieldPosed) aiRace.poseField(dtSec);
  let sceneCut = false; // the film of the rescue has gone to its next picture
  const glanceSnapped = Math.abs(glanceTarget - glanceYawSmooth) > 2.4;
  if (snapCamera || glanceSnapped) {
    glanceYawSmooth = glanceTarget;
  } else {
    const gRate = Math.abs(glanceTarget) > 0.01 ? 16 : 12;
    glanceYawSmooth += (glanceTarget - glanceYawSmooth) * (1 - Math.exp(-gRate * dtSec));
    if (Math.abs(glanceTarget) < 1e-3 && Math.abs(glanceYawSmooth) < 1e-3) glanceYawSmooth = 0;
  }
  const gLatShift = stable ? 0 : Math.max(-0.22, Math.min(0.22, -liveLatG * 0.065));
  const gLonShift = stable ? 0 : Math.max(-0.18, Math.min(0.18, -liveLonG * 0.055));
  let tvTargetFov = fov;
  if (!started) {
    fov = gridCamera(camera, car, angle, orbit);
    fovBase = fov;
    fovDyn = 0;
  } else if (photo.active) {
    fov = photoCamera(camera,car,photo);
    fovBase = fov;
    fovDyn = 0;
  } else if (cameraMode === "chase") {
    // Slip-Adaptive Chase Camera:
    //  • Dynamically scales velocity-alignment blend 0.38 -> 0.72 across 0.05..0.22 rad slip
    //    and softens yaw tracking 9.5 -> 4.8/s (snapping 12/s when straightening) + ±0.40 m outside swing.
    //  • Follow yaw and slip separately from the filtered longitudinal load.
    _camFwd.set(0, 0, 1).applyQuaternion(car.quaternion);
    const fx = _camFwd.x, fz = _camFwd.z;
    const fLen = Math.hypot(fx, fz);
    const plv = prev.linVel, clv = curr.linVel;
    const vx = plv && clv ? lerp(plv[0], clv[0], alpha) : 0;
    const vz = plv && clv ? lerp(plv[2], clv[2], alpha) : 0;
    const vHoriz = Math.hypot(vx, vz);
    const fwdDot = fLen > 1e-4 && vHoriz > 1e-4 ? (fx * vx + fz * vz) / (fLen * vHoriz) : 1;
    const rearSlipAvg = feel.rearSlipAvg;
    const slipMag = Math.max(Math.abs(velSlipNow), Math.abs(rearSlipAvg));
    const slipRamp = Math.max(0, Math.min(1, (slipMag - 0.05) / 0.17));
    const velBlendTarget = 0.38 + 0.34 * slipRamp;
    const velBlend = (!stable && vHoriz > 8 && fwdDot > 0.35)
      ? Math.min(1, (vHoriz - 8) / 14) * velBlendTarget : 0;
    if (fLen > 1e-4) {
      const ufx = fx / fLen, ufz = fz / fLen;
      let hx = ufx, hz = ufz;
      if (velBlend > 1e-4 && vHoriz > 1e-4) {
        const uvx = vx / vHoriz, uvz = vz / vHoriz;
        hx = ufx + (uvx - ufx) * velBlend;
        hz = ufz + (uvz - ufz) * velBlend;
        const hLen = Math.hypot(hx, hz) || 1;
        hx /= hLen;
        hz /= hLen;
      }
      const rawPitch = Math.max(-0.32, Math.min(0.32, _camFwd.y));
      chasePitch = snapCamera ? rawPitch : chasePitch + (rawPitch - chasePitch) * (1 - Math.exp(-5.5 * dtSec));
      const cosP = Math.sqrt(Math.max(0.01, 1 - chasePitch * chasePitch));
      _camC.set(hx * cosP, chasePitch, hz * cosP);
    } else {
      _camC.copy(_camFwd);
    }
    const straightening = !stable && prevChaseSlipMag > 0.06 && slipMag < prevChaseSlipMag - 0.002;
    const yawTrackRate = stable ? 9.5 : (straightening ? 12.0 : (9.5 - 4.7 * slipRamp));
    if (snapCamera) {
      _chaseDir.copy(_camC);
      chaseRoll = 0;
      prevChaseSlipMag = 0;
      chaseSlipSwing = 0;
    } else {
      prevChaseSlipMag += (slipMag - prevChaseSlipMag) * (1 - Math.exp(-8.0 * dtSec));
      const dirDot = Math.max(-1, Math.min(1, _chaseDir.dot(_camC)));
      if (dirDot < 0) {
        // Smooth high-rate spherical spin recovery (never 1-frame teleporting!)
        _camSide.crossVectors(_chaseDir, _camC);
        if (_camSide.lengthSq() < 1e-6) _camSide.copy(_worldUp);
        else _camSide.normalize();
        const theta = Math.acos(dirDot);
        tmpQa.setFromAxisAngle(_camSide, theta * (1 - Math.exp(-14 * dtSec)));
        _chaseDir.applyQuaternion(tmpQa).normalize();
      } else {
        _chaseDir.lerp(_camC, 1 - Math.exp(-yawTrackRate * dtSec)).normalize();
      }
    }
    _camSide.crossVectors(_worldUp, _chaseDir);
    if (_camSide.lengthSq() < 1e-6) _camSide.set(1, 0, 0);
    else _camSide.normalize();

    const signedSlip = Math.abs(velSlipNow) >= Math.abs(rearSlipAvg) ? velSlipNow : -rearSlipAvg;
    const slipSwingTarget = (!stable && !idle && slipRamp > 0.01)
      ? Math.max(-0.40, Math.min(0.40, Math.sign(signedSlip) * slipRamp * 0.40))
      : 0;
    chaseSlipSwing = snapCamera ? slipSwingTarget : chaseSlipSwing + (slipSwingTarget - chaseSlipSwing) * (1 - Math.exp(-9.0 * dtSec));

    stepChase(chase, dtSec, curr.speed, liveLonG, chaseAmount, snapCamera || snapLens);
    const baseDist = chase.distance;

    let buffetX = 0, buffetY = 0, microPitch = 0, microRoll = 0;
    const speedEnv = curr.speed > 54 ? Math.min(1, (curr.speed - 54) / 26.0) : 0;
    const wakeEnv = draftLevelNow * Math.min(1, curr.speed / 36);
    const bEnv = Math.min(1.25, Math.max(speedEnv, wakeEnv * 0.92));
    const hiAeroEnv = curr.speed > 66.67 ? Math.min(1, (curr.speed - 66.67) / 22.0) : 0; // > 240 km/h
    const lockBuzzEnv = feel.lockBuzzEnv;
    const kerbBuzzEnv = cockpitFeel.kerbBuzzEnv || 0;
    const microAmp = (!stable && !idle)
      ? chaseAmount * Math.min(.006, .0025 * hiAeroEnv + .003 * lockBuzzEnv + .003 * kerbBuzzEnv)
      : 0;
    if (!stable && !idle && (bEnv > 0.01 || microAmp > 0.0004)) {
      chaseBuffetPhase = (chaseBuffetPhase + dtSec * (34 + curr.speed * 0.28 + draftLevelNow * 14)) % (Math.PI * 200);
      const bAmp = chaseAmount * .009 * bEnv * bEnv;
      buffetX = (Math.sin(chaseBuffetPhase * 1.13) * 0.65 + Math.sin(chaseBuffetPhase * 2.41) * 0.35) * bAmp;
      buffetY = (Math.cos(chaseBuffetPhase * 1.71) * 0.70 + Math.sin(chaseBuffetPhase * 3.07) * 0.30) * bAmp * 0.85;
      if (microAmp > 0) {
        microPitch = (Math.sin(chaseBuffetPhase * 2.31) * 0.72 + Math.cos(chaseBuffetPhase * 3.83) * 0.28) * microAmp;
        microRoll = (Math.cos(chaseBuffetPhase * 1.87) * 0.72 + Math.sin(chaseBuffetPhase * 3.19) * 0.28) * microAmp * 0.85;
      }
    }

    const bankTarget = stable ? 0 : Math.max(-0.044, Math.min(0.044, -liveLatG * 0.014));
    chaseRoll = snapCamera ? bankTarget : chaseRoll + (bankTarget - chaseRoll) * (1 - Math.exp(-5.0 * dtSec));
    const wasSnap = snapCamera;
    snapCamera = false;

    const latOff = gLatShift * 1.55 + chaseSlipSwing + buffetX;
    const baseLift = chase.height + chaseAmount * feel.headY * .6 + buffetY;
    const minDist = 2.65;
    const solidMinDist = 1.55;
    // Pre-filtered tree-canopy & solid wall/pit-wall/grandstand OBB pullback: keeps chase camera
    // clear of wooded canopies AND never clips behind concrete pit walls or inside grandstands!
    chaseOffset.copy(_chaseDir).multiplyScalar(-baseDist)
      .addScaledVector(_camSide, latOff)
      .addScaledVector(_worldUp, baseLift);
    _camA.copy(chaseOffset).add(car.position);
    let targetPull = 0;
    if (chaseTreeColliders.length || chaseSolidColliders.length) {
      const carX = car.position.x, carZ = car.position.z;
      const rx = _camA.x - carX, rz = _camA.z - carZ;
      const segLenSq = rx * rx + rz * rz;
      if (segLenSq > 0.25) {
        const segLen = Math.sqrt(segLenSq);
        const invLen = 1 / segLen;
        const ux = rx * invLen, uz = rz * invLen;
        const nomY = _camA.y;
        let clampedDist = baseDist;
        for (let i = 0; i < chaseTreeColliders.length; i++) {
          const c = chaseTreeColliders[i];
          const cp = c.pos;
          const dx = cp[0] - carX;
          if (dx > 12 || dx < -12) continue;
          const dz = cp[2] - carZ;
          if (dz > 12 || dz < -12) continue;
          const d2 = dx * dx + dz * dz;
          if (d2 > 144) continue;
          const ch = c.half;
          if (nomY > cp[1] + (ch[1] || 4) + 1.5) continue;
          const canopyR = Math.max(2.1, (ch[0] || 0.5) * 3.0);
          const canopyRSq = canopyR * canopyR;
          const proj = dx * ux + dz * uz;
          const perpSq = d2 - proj * proj;
          if (perpSq >= canopyRSq) continue;
          const chord = Math.sqrt(canopyRSq - perpSq);
          const sEnter = proj - chord;
          const sExit = proj + chord;
          if (sExit <= 1.6 || sEnter >= segLen + 0.35) continue;
          const clearDist = Math.max(minDist, sEnter - 0.35);
          if (clearDist < clampedDist) clampedDist = clearDist;
        }
        // Oriented 2D OBB ray-slab intersection against concrete pit walls, tall walls, grandstands & boulders
        for (let i = 0; i < chaseSolidColliders.length; i++) {
          const c = chaseSolidColliders[i];
          const cp = c.pos, ch = c.half;
          const maxR = (ch[0] || 1) + (ch[2] || 1) + segLen + 2.0;
          const dx0 = carX - cp[0], dz0 = carZ - cp[2];
          if (Math.abs(dx0) > maxR || Math.abs(dz0) > maxR) continue;
          const topY = c.camTopY !== undefined ? c.camTopY : (cp[1] + (ch[1] || 2));
          if (nomY > topY + 1.6) continue;
          const cy = Math.cos(c.yaw || 0), sy = Math.sin(c.yaw || 0); // local +X = (cos yaw, 0, -sin yaw)
          const ox = dx0 * cy - dz0 * sy;
          const oz = dx0 * sy + dz0 * cy;
          const rlx = ux * cy - uz * sy;
          const rlz = ux * sy + uz * cy;
          const hx = (ch[0] || 0.5) + 0.55;
          const hz = (ch[2] || 0.5) + 0.55;
          let tMin = 0.0, tMax = segLen + 0.35;
          if (Math.abs(rlx) < 1e-6) {
            if (ox < -hx || ox > hx) continue;
          } else {
            let t1 = (-hx - ox) / rlx, t2 = (hx - ox) / rlx;
            if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
            if (t1 > tMin) tMin = t1;
            if (t2 < tMax) tMax = t2;
            if (tMin > tMax) continue;
          }
          if (Math.abs(rlz) < 1e-6) {
            if (oz < -hz || oz > hz) continue;
          } else {
            let t1 = (-hz - oz) / rlz, t2 = (hz - oz) / rlz;
            if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
            if (t1 > tMin) tMin = t1;
            if (t2 < tMax) tMax = t2;
            if (tMin > tMax) continue;
          }
          if (tMax <= 1.2) continue;
          const clearDist = Math.max(solidMinDist, tMin - 0.35);
          if (clearDist < clampedDist) clampedDist = clearDist;
        }
        targetPull = Math.max(0, baseDist - clampedDist);
      }
    }
    const maxPull = Math.max(0.01, baseDist - solidMinDist);
    const pullShare = Math.min(1, targetPull / maxPull);
    // With something solid right behind the car (backed into a stand or a wall) the camera looks down over it
    const targetLift = pullShare * 0.55 + Math.max(0, pullShare - 0.5) ** 2 * 4;
    if (wasSnap) {
      chaseCanopyPull = targetPull;
      chaseCanopyLift = targetLift;
    } else {
      const pullRate = targetPull > chaseCanopyPull ? 18 : 5.5;
      const pullAlpha = 1 - Math.exp(-pullRate * dtSec);
      chaseCanopyPull += (targetPull - chaseCanopyPull) * pullAlpha;
      chaseCanopyLift += (targetLift - chaseCanopyLift) * pullAlpha;
    }

    // Critically damped 2nd-order chase impact shake (zero when pristine/idle/stable)
    if (wasSnap || idle || stable) {
      resetChaseShake();
    } else if (
      Math.abs(chaseShakeX) + Math.abs(chaseShakeVx) +
      Math.abs(chaseShakeY) + Math.abs(chaseShakeVy) +
      Math.abs(chaseShakeRoll) + Math.abs(chaseShakeVr) > 1e-5
    ) {
      const kSp = 210, cDamp = 22;
      chaseShakeVx += (-kSp * chaseShakeX - cDamp * chaseShakeVx) * dtSec;
      chaseShakeX = Math.max(-0.24, Math.min(0.24, chaseShakeX + chaseShakeVx * dtSec));
      chaseShakeVy += (-kSp * chaseShakeY - cDamp * chaseShakeVy) * dtSec;
      chaseShakeY = Math.max(-0.18, Math.min(0.18, chaseShakeY + chaseShakeVy * dtSec));
      chaseShakeVr += (-240 * chaseShakeRoll - 24 * chaseShakeVr) * dtSec;
      chaseShakeRoll = Math.max(-0.042, Math.min(0.042, chaseShakeRoll + chaseShakeVr * dtSec));
    }

    const distBack = Math.max(solidMinDist, baseDist - chaseCanopyPull);
    chaseOffset.copy(_chaseDir).multiplyScalar(-distBack)
      .addScaledVector(_camSide, latOff + chaseShakeX)
      .addScaledVector(_worldUp, baseLift + chaseCanopyLift + chaseShakeY);
    camera.position.copy(chaseOffset).add(car.position);
    const camGroundY = ambience.userData.sampleGroundHeight?.(camera.position.x, camera.position.z);
    if (Number.isFinite(camGroundY) && camera.position.y < camGroundY + 1.05) {
      camera.position.y = camGroundY + 1.05;
    }
    _camB.copy(car.position)
      .addScaledVector(_chaseDir, 1.35)
      .addScaledVector(_camSide, -gLatShift * 0.62 + chaseShakeX * 0.35);
    _camB.y += 0.98 + chaseShakeY * 0.35;
    camera.up.copy(_worldUp);
    camera.lookAt(_camB);
    const chaseYaw = (stable ? 0 : (feel.lookYaw || 0) * 0.25) + glanceYawSmooth;
    if (Math.abs(chaseYaw) > 1e-4) camera.rotateY(chaseYaw);
    const chasePitchKick = chase.pitch + chaseAmount * (feel.pitchOffset || 0) * .15 + microPitch;
    if (Math.abs(chasePitchKick) > 1e-5) camera.rotateX(chasePitchKick);
    const totalChaseRoll = chaseRoll + chaseShakeRoll + (stable ? 0 : -(feel.kerbRollShock || 0) * 0.22 + microRoll);
    if (Math.abs(totalChaseRoll) > 1e-4) camera.rotateZ(totalChaseRoll);
    if (carGivenUp) {
      if (!rescue?.medical?.camera(camera, dtSec, _crewsElsewhere?.pos ?? null)) placeWreckCamera(dtSec);
      const cut = rescue?.medical?.lampMoved(), l = rescue?.medical?.lamp;
      sceneCut = Boolean(cut);
      if (cut === 1) lighting.setWorkLight?.(_camA.set(l.x, l.y, l.z), _camB.set(l.lx, l.ly, l.lz)); else if (cut === 2) lightWreck();
    }
  } else if (cameraMode === "cockpit" || cameraMode === "helmet") {
    _cockpitErgo.seatY = seatErgo.seatY;
    _cockpitErgo.seatZ = seatErgo.seatZ;
    _cockpitErgo.seatPitch = seatErgo.seatPitch;
    _cockpitErgo.isHelmet = cameraMode === "helmet";
    _cockpitErgo.calibrated = fixedCockpitFovEl.checked;
    car.userData.placeCockpitEye(
      camera, gLatShift, gLonShift, Number(cockpitFovEl.value), feel,
      feel.eyeSteady, glanceYawSmooth, feel.eyeBank, _cockpitErgo,
    );
    snapCamera = false;
  } else if (cameraMode === "tcam") {
    // Broadcast Roll-Hoop T-Cam framing helmet crown/visor brow, full carbon Halo bow,
    // top of OLED steering wheel + hands, working front wishbones, nose #27, and front slicks.
    let tcBuzzX = 0, tcBuzzY = 0;
    if (!stable && !idle && (curr.speed > 42 || draftLevelNow > 0.1)) {
      const tbEnv = Math.min(1.2, Math.max((curr.speed - 42) / 42, draftLevelNow * 0.88));
      chaseBuffetPhase = (chaseBuffetPhase + dtSec * (46 + curr.speed * 0.35)) % (Math.PI * 200);
      const tbAmp = 0.0042 * tbEnv * tbEnv;
      tcBuzzX = Math.sin(chaseBuffetPhase * 1.37) * tbAmp;
      tcBuzzY = Math.cos(chaseBuffetPhase * 2.13) * tbAmp * 0.85;
    }
    const tcX = 0.03 + (stable ? 0 : feel.headX * 0.42 + tcBuzzX);
    const tcY = 1.23 + feel.headY * 1.10 + tcBuzzY;
    const tcZ = -0.68 + feel.headZ * 0.85;
    _camA.set(tcX, tcY, tcZ).applyQuaternion(car.quaternion).add(car.position);
    _camB.set(tcX * 0.4, tcY - 4.35, tcZ + 26.0).applyQuaternion(car.quaternion).add(car.position);
    camera.position.copy(_camA);
    _camUp.set(0, 1, 0).applyQuaternion(car.quaternion).lerp(_worldUp, horizonLockVal * 0.72).normalize();
    camera.up.copy(_camUp);
    camera.lookAt(_camB);
    camera.up.set(0, 1, 0);
    const totalYaw = (stable ? 0 : (feel.lookYaw || 0) * 0.45) + glanceYawSmooth;
    if (Math.abs(totalYaw) > 1e-4) camera.rotateY(totalYaw);
    const tcPitch = (feel.pitchOffset || 0) * 0.45 + (stable ? 0 : Math.max(-0.028, Math.min(0.018, liveLonG * 0.011)));
    if (Math.abs(tcPitch) > 1e-4) camera.rotateX(tcPitch);
    const tcRoll = (feel.rollOffset || 0) * 0.38
      - (feel.gradeRoll || 0) * (horizonLockVal * 0.72) * 0.45
      + (stable ? 0 : Math.max(-0.024, Math.min(0.024, -liveLatG * 0.008)));
    if (Math.abs(tcRoll) > 1e-4) camera.rotateZ(tcRoll);
    snapCamera = false;
  } else if (cameraMode === "bumper") {
    // Horizon-stabilized & kerb-damped low nose/bumper cam with headZ surge, tarmac buzz & banking
    let bmpBuzzY = 0;
    if (!stable && !idle && curr.speed > 18) {
      const bmEnv = Math.min(1, (curr.speed - 18) / 55);
      chaseBuffetPhase = (chaseBuffetPhase + dtSec * (58 + curr.speed * 0.55)) % (Math.PI * 200);
      bmpBuzzY = (Math.sin(chaseBuffetPhase * 1.9) * 0.6 + Math.sin(chaseBuffetPhase * 3.7) * 0.4) * 0.0038 * bmEnv;
    }
    const bmpZ = 2.38 + (stable ? 0 : (feel.headZ || 0) * 1.45);
    const nose = _camA.set(0, 0.36 + (stable ? 0 : feel.headY * 0.55 + bmpBuzzY), bmpZ).applyQuaternion(car.quaternion).add(car.position);
    const ahead = _camB.set(0, 0.45, 32).applyQuaternion(car.quaternion).add(car.position);
    camera.position.copy(nose);
    _camUp.set(0, 1, 0).applyQuaternion(car.quaternion).lerp(_worldUp, horizonLockVal * 0.82).normalize();
    camera.up.copy(_camUp);
    camera.lookAt(ahead);
    camera.up.set(0, 1, 0);
    const bmpYaw = (stable ? 0 : (feel.lookYaw || 0) * 0.28) + glanceYawSmooth;
    if (Math.abs(bmpYaw) > 1e-4) camera.rotateY(bmpYaw);
    const bmpPitch = (stable ? 0 : (feel.pitchOffset || 0) * 0.36 + Math.max(-0.026, Math.min(0.014, liveLonG * 0.010)));
    if (Math.abs(bmpPitch) > 1e-4) camera.rotateX(bmpPitch);
    const bmpRoll = -(feel.gradeRoll || 0) * (horizonLockVal * 0.40) + (stable ? 0 : -(feel.kerbRollShock || 0) * 0.28);
    if (Math.abs(bmpRoll) > 1e-4) camera.rotateZ(bmpRoll);
    snapCamera = false;
  } else if (cameraMode === "rearwing") {
    // Digit6: TV Rear-Wing / Airbox Shoulder Cam (reverse view when holding B / Glance Back!)
    _tvTel.speed = curr.speed;
    _tvTel.brake = lastBrake;
    _tvTel.lonG = liveLonG;
    _tvTel.steer = lastSteer;
    _tvOnboardOpts.cornerTag = "";
    _tvOnboardOpts.didCut = snapCamera;
    _tvOnboardOpts.reverse = Boolean(glanceKeys.back);
    applyBroadcastOnboardCamera(camera, car, "rearwing", _tvTel, _tvOnboardOpts);
    camera.up.set(0, 1, 0);
    if (!glanceKeys.back && Math.abs(glanceYawSmooth) > 1e-4) camera.rotateY(glanceYawSmooth);
    if (!stable) {
      const rwPitch = (feel.pitchOffset || 0) * 0.26 + Math.max(-0.020, Math.min(0.014, liveLonG * 0.008));
      const rwRoll = (feel.rollOffset || 0) * 0.24 - (feel.kerbRollShock || 0) * 0.16;
      if (Math.abs(rwPitch) > 1e-5) camera.rotateX(rwPitch);
      if (Math.abs(rwRoll) > 1e-5) camera.rotateZ(rwRoll);
    }
    snapCamera = false;
  } else {
    const rivals = liveTvRivals();
    const player = _tvFocusPlayerSnap;
    player.pitState = viewer ? "track" : pitSnap?.state || "track";
    const station = Math.max(0, Math.min(track.S - 1, Math.floor((curr.lapProgress || 0) * track.S)));
    let driver = null;
    if (rivals?.length) {
      player.station = station;
      player.s = aiRace.geom.cumS[station];
      car.position.toArray(player.pos);
      player.speed = curr.speed;
      player.brake = lastBrake;
      player.lonG = liveLonG;
      player.latG = liveLatG;
      player.offTrack = visualOffTrack;
      player.lockup = telemetry.fullLock ? 0.85 : 0;
      player.trackLength = aiRace.geom.totalLen;
      player.out = netField?.board.player.out ?? !car.visible;
      player.finished = netField?.board.player.finished ?? false;
      if (netField) for (const row of rivals) {
        row.station = Math.max(0, Math.min(track.S - 1, Math.floor((row.state.lapProgress || 0) * track.S)));
        row.s = aiRace.geom.cumS[row.station];
        row.speed = row.state.speed;
        row.brake = (netField.world.inputs?.[row.i]?.brake ?? 0) / 65535;
        row.steerRad = row.state.wheels?.[0]?.steer ?? 0;
      }
      driver = chooseTvDriver(rivals, idle ? 0 : dtSec);
    }
    // Trackside television takes the drone's picture while it chases, unless the viewer has chosen a driver himself
    const byDrone = cameraMode === "tv" && !viewer && chaser.onAir && tvManualFocusIdx === null && rivals === aiRace.cars;
    if (byDrone) { tvFocusIdx = _chaseRows[chaser.subject]?.player ? -1 : chaser.subject; tvFocusHoldSec = 0; driver = rivals[tvFocusIdx] ?? null; }
    if (byDrone !== chaserOnAir) { chaserOnAir = byDrone; snapCamera = snapLens = true; }
    const body = driver?.mesh ?? car;
    const code = driver ? driver.profile?.code || driver.code || `CAR ${tvFocusIdx + 1}`
      : rivals?.length ? _infoBoardCachedCode || "YOU" : "";
    _tvTel.speed = driver?.speed ?? driver?.v ?? curr.speed;
    _tvTel.brake = driver?.brake ?? lastBrake;
    _tvTel.lonG = driver ? -2 * _tvTel.brake : liveLonG;
    _tvTel.steer = driver?.steerRad ?? lastSteer;
    const focusStation = driver ? driver.station ?? aiRace.idxAt(driver.s) : station;
    const inserts = !!viewer || (rivals?.length && hudMode === "broadcast");
    if (cameraMode === "drone") {
      camera.userData.tvFocusCode = code;
      tvTargetFov = aerial.film(camera, body, focusStation, _tvTel.speed, idle ? 0 : dtSec, snapCamera, stable, rescue?.medical);
    } else if (byDrone) {
      camera.userData.tvFocusCode = code;
      tvTargetFov = chaser.film(camera, body, focusStation, snapCamera);
    } else {
      tvTargetFov = filmDriver(body, code, focusStation, dtSec, rivals, inserts, curr.tick / TICK_RATE);
    }
    snapCamera = false;
  }

  if (document.body.dataset.cam !== cameraMode) document.body.dataset.cam = cameraMode;

  // Smooth unobstructed Fast-Lane 3/4 Box #27 Hero Pit Cam when servicing (and hide any launch gantry / LIGHTS OUT!)
  const isPitServicingNow = started && !viewer && !photo.active && Boolean(
    (!followsField(cameraMode) || camera.userData.tvFocusObj === car) &&
    (pitSnap?.state === "servicing" || drivingPit.state === "servicing"),
  );
  const wantPitCam = isPitServicingNow && Boolean(drivingPit.pitLane && (cameraMode === "chase" || cameraMode === "tv"));
  document.body.classList.toggle("pit-servicing", isPitServicingNow);
  if (isPitServicingNow) {
    if (startGantryWrapEl && !startGantryWrapEl.classList.contains("faded")) {
      startGantryWrapEl.classList.add("faded");
    }
    if (startGantryEl && !startGantryEl.classList.contains("is-hidden")) {
      syncStartGantry(0, false, false);
    }
    const cdPitNow = $("countdown");
    if (cdPitNow && cdPitNow.style.display !== "none") {
      cdPitNow.style.display = "none";
    }
  }
  const pitCamTau = wantPitCam ? 0.24 : 0.34;
  _pitCamBlend += ((wantPitCam ? 1 : 0) - _pitCamBlend) * (1 - Math.exp(-dtSec / pitCamTau));
  if (_pitCamBlend < 0.002 && !wantPitCam) _pitCamBlend = 0;
  if (cameraMode === "tv" && _pitCamBlend !== Number(wantPitCam)) { // television cuts to the box: its cameras stand far apart, with walls between them
    _pitCamBlend = Number(wantPitCam);
    sceneCut = snapLens = true;
  }
  if (_pitCamBlend > 0.002 && drivingPit.pitLane && (cameraMode === "chase" || cameraMode === "tv")) {
    const pl = drivingPit.pitLane;
    const bp = pl.playerBox?.pos;
    const boxCenterX = bp ? bp[0] : car.position.x;
    const boxCenterY = bp ? bp[1] : (car.position.y - SHELL_Y);
    const boxCenterZ = bp ? bp[2] : car.position.z;
    const thX = pl.th0?.[0] ?? 0;
    const thZ = pl.th0?.[2] ?? 1;
    const foX = pl.fwdOut?.[0] ?? 1;
    const foZ = pl.fwdOut?.[2] ?? 0;
    // Open fast-lane side (-pl.fwdOut: strictly inside paved fast lane at pg.z = -4.00, 0.68 m clear
    // in front of pedestrian railing -4.68, 2.08 m clear of pit wall -6.08, 4.00 m clear of garage 0.0)
    // looking IN toward Box #27 & garage (+5.85 m forward, y = 1.82 m) so car, 10 crew, lollipop & release lamps all frame cleanly!
    _pitCamPos.set(
      boxCenterX - foX * 1.85 + thX * 5.85,
      boxCenterY + 1.82,
      boxCenterZ - foZ * 1.85 + thZ * 5.85,
    );
    _pitCamLook.set(
      boxCenterX + foX * 0.20 + thX * 0.30,
      boxCenterY + 0.90,
      boxCenterZ + foZ * 0.20 + thZ * 0.30,
    );
    const s = _pitCamBlend * _pitCamBlend * (3 - 2 * _pitCamBlend);
    camera.getWorldDirection(_pitSavedLook).multiplyScalar(6.0).add(camera.position);
    _pitSavedPos.copy(camera.position).lerp(_pitCamPos, s);
    _pitSavedLook.lerp(_pitCamLook, s);
    camera.position.copy(_pitSavedPos);
    camera.up.copy(_worldUp);
    camera.lookAt(_pitSavedLook);
    if (cameraMode === "tv") {
      tvTargetFov = lerp(tvTargetFov, 45, s);
      camera.userData.tvMinFov = 0;
    }
  }

  const isPitCamLabelActive = wantPitCam || document.body.classList.contains("pit-servicing");
  if (isPitCamLabelActive) {
    camera.userData.tvLabel = "Pit lane, your box";
    camera.userData.tvArchetype = "trackside";
  }

  // Update TV Broadcast Director camera feed bug in Replay TV, live TV camera mode, live Broadcast HUD mode, or Box #27 Pit Cam
  if (tvCamPillEl) {
    const showTvPill = Boolean(
      !photo.active && ( // at a stop of one's own the pit sign says where one is
        (viewer && followsField(cameraMode))
        || (started && !viewer && (followsField(cameraMode) || hudMode === "broadcast"))
      ),
    );
    if (tvCamPillEl.hidden !== !showTvPill) tvCamPillEl.hidden = !showTvPill;
    const canPick = showTvPill && followsField(cameraMode) && !!liveTvRivals()?.length;
    // Drivers still control their own car while watching a rival.
    const watchingRival = canPick && tvFocusIdx >= 0;
    if (myDashEl.hidden === watchingRival) myDashEl.hidden = !watchingRival;
    if (tvCamPillEl.disabled === canPick) tvCamPillEl.disabled = !canPick;
    if (showTvPill || isPitCamLabelActive) {
      let lbl = "";
      let isOnb = false;
      if (isPitCamLabelActive) {
        isOnb = false;
        lbl = viewer ? "Pit lane, your box" : "Live · Pit lane, your box";
      } else if (followsField(cameraMode)) {
        isOnb = camera.userData.tvArchetype === "onboard"
          || camera.userData.tvArchetype === "tcam"
          || camera.userData.tvArchetype === "rearwing";
        const rawLbl = camera.userData.tvLabel || (isOnb ? "On board" : "Trackside");
        const baseLbl = viewer ? rawLbl : `Live · ${rawLbl}`;
        const fCode = camera.userData.tvFocusCode;
        lbl = fCode ? `${fCode} · ${baseLbl}` : baseLbl;
      } else {
        isOnb = true;
        lbl = `Live · ${CAMERA_LABELS[cameraMode] || cameraMode}`;
      }
      if (lbl !== _lastTvCamLabel) {
        _lastTvCamLabel = lbl;
        if (tvCamTextEl) tvCamTextEl.textContent = lbl;
      }
      if (isOnb !== _lastTvCamOnboard) {
        _lastTvCamOnboard = isOnb;
        tvCamPillEl.classList.toggle("onboard", isOnb);
      }
    }
  }

  // Dual-Pole Dynamic FOV + Live Broadcast TV Optical Lens Servo:
  //   - TV mode: instant cut snap on tvDidCut, else smooth optical zoom servo (5.8 rad/s)
  //   - Chase is already filtered. The garage camera uses its own framing.
  //   - Cockpit and helmet open slowly with speed; the cameras on the car keep their tow, braking and shift cues.
  if (started && !photo.active) {
    if (cameraMode === "tv") {
      fov = tvLens(camera, tvTargetFov, fov, dtSec, snapLens);
    } else if (cameraMode === "drone") {
      fovBase = fov = tvTargetFov;
      fovDyn = 0;
    } else if (cameraMode === "chase") {
      fovBase = fov = lerp(chase.fov, 45, _pitCamBlend);
      fovDyn = 0;
    } else if (isCockpitLike(cameraMode) && (fixedCockpitFovEl.checked || stable)) {
      // A physical lens stays fixed through shifts, acceleration, braking and pit camera transitions.
      fov = fovBase = cockpitFovEl.valueAsNumber;
      fovDyn = 0;
    } else {
      const seated = isCockpitLike(cameraMode); // brakes, gears and the tow move the driver in his seat, not the lens of his eye
      const speedKmh = curr.speed * 3.6;
      const vNorm = Math.max(0, Math.min(1, speedKmh / 295));
      const vCurve = vNorm * vNorm * (1.35 - 0.35 * vNorm);
      const aeroBoost = seated ? 0 : (drsActive ? 1.8 : 0) + 2.2 * draftLevelNow;
      const brakePull = Math.max(-4.8, Math.min(0, liveLonG * 2.15));
      const accelPush = Math.max(0, Math.min(2.6, liveLonG * 1.85));
      const shiftKick = feel.shiftFovKick || 0;
      const gridZoom = (!stable && !seated && countdownMs > 0 && currentCountdownLit > 0)
        ? (-0.65 * currentCountdownLit)
        : 0;
      const seatBase = seated
        ? Number(cockpitFovEl.value)
        : cameraMode === "tcam"
          ? 66
          : 58;
      const speedSpan = seated
        ? 7 * Math.min(1, headMotionVal / 0.65)
        : cameraMode === "tcam"
          ? 7.5
          : cameraMode === "rearwing"
            ? 8.5
            : 10.5;
      const dynScale = seated
        ? 0
        : cameraMode === "tcam"
          ? 0.85
          : cameraMode === "rearwing"
            ? 0.72
            : 0.95;
      const rawBase = seatBase + (stable ? 0 : (speedSpan * vCurve + aeroBoost + gridZoom));
      const targetBase = rawBase - (_pitCamBlend * 8.0);
      const targetDyn = stable ? 0 : (brakePull + accelPush + shiftKick) * dynScale;
      if (snapLens) {
        fovBase = targetBase;
        fovDyn = targetDyn;
      } else {
        fovBase += (targetBase - fovBase) * (1 - Math.exp(-dtSec / (seated ? 0.8 : 0.22)));
        const dynTau = (Math.abs(targetDyn) > Math.abs(fovDyn) || targetDyn < fovDyn) ? 0.065 : 0.17;
        fovDyn += (targetDyn - fovDyn) * (1 - Math.exp(-dtSec / dynTau));
      }
      fov = Math.max(seated && seatBase < 34 ? 10 : 34, Math.min(98, fovBase + fovDyn));
    }
    snapLens = false;
  }
  if (carGivenUp && cameraMode === "chase" && !viewer && !raceReplayViewer && rescue?.medical?.camOn) fov = rescue.medical.eye.fov;
  if (Math.abs(camera.fov - fov) > 0.005) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }

  // Cross-module circuit life hooks (flag marshals, aero wake on track foliage/water)
  if (flagMode !== lastFlagMode) {
    lastFlagMode = flagMode;
    ambience.userData.setFlagMode?.(flagMode);
  }
  // The panel can already be yellow for an invalid solo lap. Listen for
  // the actual race or rescue caution starting, regardless of that panel.
  const realYellow = started && !viewer && flagMode === 2 && aiYellowNow;
  if (realYellow && !_crowdReact.realYellow) audio.trackside.event("yellow", car.position);
  _crowdReact.realYellow = realYellow;
  _carWakeFwd.set(0, 0, 1).applyQuaternion(car.quaternion);
  trackGroup.userData.setCarWake?.(car.position, _carWakeFwd, idle ? 0 : curr.speed);

  crumple.setSpeed?.(idle ? 0 : curr.speed);
  crumple.update(dtSec);
  // The run may be over, but what is still in the air comes down and the wreck goes on smoking
  const aftermath = carGivenUp && !viewer && running();
  followHeldCar();
  const tape = viewer?.recording.tape;
  ambience.userData.breakageRate = !tape ? 1 : tape.playing ? tape.rate : 0;
  if (tape) showReplayWorld(tape, dtSec);
  else syncMovedObjects();
  if (!viewer) destruction.update(idle && !aftermath ? 0 : dtSec, _impAudioCb, camera, _heldCar.position, _heldCar.quaternion);
  const zFront = sim.zoneDamage?.(0) ?? 0;
  const zHalo = sim.zoneDamage?.(9) ?? 0;
  const crackTarget = Math.min(1, Math.max(0, (Math.max(zFront, zHalo * 1.18) - 0.28) / 0.52));
  if (Math.abs(crackTarget - lastCrackLevel) > 0.02 || (crackTarget === 0 && lastCrackLevel !== 0)) {
    lastCrackLevel = crackTarget;
    car.userData.setWindscreenCrack?.(crackTarget);
  }
  // Map FrameBudget dynamic scale to Lighting & PostProcess quality tier (0=ultra, 1=fastSky+2xMSAA, 2=perf)
  // with hysteresis + 5.5s promotion cooldown so GTX-1080-class GPUs never oscillate Tier 0 <-> Tier 1 FBOs!
  let nextQTier = _lastQualityTier;
  if (!postFxEnabled) {
    nextQTier = 0;
  } else {
    const s = postFx.scale;
    const lighter = s <= 0.72 || postFx.processorBound === true;
    if (lighter) nextQTier = 2;
    else if (s <= 0.84) nextQTier = Math.max(_lastQualityTier, 1);
    const elapsedTier = timeSec - _lastQualityTierChangeAt;
    const canPromote = elapsedTier < 0 || elapsedTier >= 5.5;
    if (canPromote && !lighter) {
      if (_lastQualityTier >= 2 && s >= 0.82) nextQTier = 1;
      if (_lastQualityTier === 1 && s >= 0.98) nextQTier = 0;
    }
  }
  if (nextQTier !== _lastQualityTier) {
    _lastQualityTier = nextQTier;
    _lastQualityTierChangeAt = timeSec;
    lighting.setQualityTier?.(nextQTier);
    postFx.setQualityTier?.(nextQTier);
  }
  scene.userData.apexCockpit = started && !photo.active && isCockpitLike(cameraMode);
  runWeather();
  lighting.update(timeSec, camera, idle, !started || photo.active);
  ambience.userData.updateAmbience?.(timeSec, lighting.wetness, car.position);
  drones.update(curr.tick / TICK_RATE, car.position, camera.position, started && !carGivenUp);
  chaser.mesh.visible = chaser.flying && chaser.p.distanceToSquared(camera.position) > 0.36; // not from inside its own camera
  ambience.userData.focusVerge(camera);
  renderPitHud(pitSnap);
  // Active camera world velocity & viewer-right/forward/up basis for 3D HRTF audio, Doppler & AI LOD (zero GC)
  camera.updateMatrixWorld();
  _camRightVec.set(camera.matrixWorld.elements[0], camera.matrixWorld.elements[1], camera.matrixWorld.elements[2]).normalize();
  _camUp.set(camera.matrixWorld.elements[4], camera.matrixWorld.elements[5], camera.matrixWorld.elements[6]).normalize();
  _camForwardVec.set(-camera.matrixWorld.elements[8], -camera.matrixWorld.elements[9], -camera.matrixWorld.elements[10]).normalize();
  audio.setListenerPose?.(
    camera.position.x, camera.position.y, camera.position.z,
    _camForwardVec.x, _camForwardVec.y, _camForwardVec.z,
    _camUp.x, _camUp.y, _camUp.z,
  );
  // Footfalls need this frame's crew pose and the current camera basis.
  if (started && !viewer && activeWheelWork && pitSnap.state === "servicing" && pitSnap.repairSec > 0) {
    const stop = raceDayWorldGroup?.userData?.pitStops;
    const at = pitSnap.wingSwapActive ?
      _pitGunPos.set(0, -.12, 2.1).applyQuaternion(car.quaternion).add(car.position) : car.position;
    activeWheelWork.repair(pitSnap, audio, inCockpitAudio, at, !!(sim.partFlags?.() & 4),
      stop?.crews?.[0], stop?.frame);
  }
  // Living crowd: hero spectators, vignettes & race reactions (zero GC, reused ctx). It celebrates on behind
  // the results screen after a finish, but stops with a mid-lap pause, photo mode or a paused replay.
  const crowdPaused = photo.active || (viewer ? !sim.playing : !running() && !frozen);
  if (crowdLife) {
    const c = _crowdLifeCtx;
    c.timeSec = timeSec;
    c.carPos.copy(car.position);
    c.carSpeed = idle ? 0 : (curr.speed || 0);
    c.camPos.copy(camera.position);
    c.camFwd.copy(_camForwardVec);
    c.cockpit = Boolean(scene.userData.apexCockpit);
    c.racing = Boolean(started && !frozen && countdownMs <= 0 && !viewer);
    c.playerPos = _crowdReact.standPos;
    c.totalCars = _crowdReact.standTotal;
    c.cheer = _crowdReact.lastVisual;
    c.flagMode = flagMode;
    c.caution = _crowdReact.prevCaution;
    if (netField) {
      beginCrowdRivals();
      for (const { state } of netField.dots) {
        const { pos, speed, quat: q } = state;
        offerCrowdRival(pos[0], pos[1], pos[2], speed,
          Math.atan2(2 * (q[0]*q[2] + q[3]*q[1]), 1 - 2 * (q[0]*q[0] + q[1]*q[1])));
      }
      endCrowdRivals();
    }
    c.leaderIsPlayer = _crowdReact.standPos === 1 && (!!netField || isLiveAiRace());
    c.rivals = (netField || isLiveAiRace()) && _crowdLifeRivalsOut.length ? _crowdLifeRivalsOut : null;
    c.tick = netField ? netField.world.tick : isLiveAiRace() ? Math.round(aiRace.raceElapsedMs / DT_MS) : ticks.length;
    c.carYaw = headingOf(car.quaternion); // which way it points: a car that slides sideways sweeps more ground
    c.throttle = after.out.cut ? 0 : lastThrottle;
    c.offTrack = lastOffTrack;
    c.loose = viewer ? null : flyingParts();
    if (crowdLife.casualties) crowdLife.casualties.replaying = Boolean(viewer);
    stepCrowdLife(dtSec, crowdPaused);
    if (started && !viewer) stepAftermath(crowdPaused ? 0 : dtSec);
  }
  if (!idle && !viewer) {
    stepParkedCarFire(dtSec, curr.speed || 0);
    stepWreckWatch(dtSec);
  }
  const micCut = wasSnapFrame || camera.userData.tvDidCut || glanceSnapped || sceneCut;
  if (!micCut && _hasCamPrev && dtSec > 0.0005 && dtSec < 0.25) {
    const invDt = 1 / dtSec;
    const vx = (camera.position.x - _camPrevPos.x) * invDt;
    const vy = (camera.position.y - _camPrevPos.y) * invDt;
    const vz = (camera.position.z - _camPrevPos.z) * invDt;
    if (vx * vx + vy * vy + vz * vz < 150 * 150) _camVel.set(vx, vy, vz);
    else _camVel.set(0, 0, 0);
  } else {
    _camVel.set(0, 0, 0);
  }
  if (micCut) audio.trackside.rivals.resetApproach();
  audio.trackside.listenerVelocity = _camVel;
  _camPrevPos.copy(camera.position);
  _hasCamPrev = true;
  const audioMode = cameraMode === "drone" ? "tv" : cameraMode;
  const audioCamRight = setTvMicRight(audioMode);

  const aiFrame = isLiveAiRace()
    ? aiRace.syncVisuals(
      dtSec, curr.pos, curr.quat, curr.linVel, timeSec, 0, // no lights in the dry, not even at night: the circuit is floodlit
      camera.position, audioCamRight, _camVel, _camForwardVec, fieldPosed, rivalFootprint,
    )
    : null;
  if (aiFrame && !idle && (_engineSmokeSec -= dtSec) <= 0) {
    _engineSmokeSec = 0.06;
    for (const c of aiRace.cars) {
      if (!c.smoking || !c.mesh?.visible || c.wreckPosed) continue; // until the truck has it
      effects.emitEngineSmoke(_smokeAt.set(c.shown[0] - Math.sin(c.yaw) * 1.7, c.shown[1] + 0.6, c.shown[2] - Math.cos(c.yaw) * 1.7), c.v > 3 ? 1 : 0.25);
    }
  }
  safetyCarView?.update(dtSec, aiFrame && !viewer ? aiRace.sc : null, aiRace.sc.on ? aiRace.safetyCarAt() : null, lighting.conditionKey === "night" ? 1 : 0);
  // Stamp exact world (x, y, z) coordinates onto AI audio snapshots for true 3D HRTF PannerNode positioning (zero GC)
  if (aiFrame?.nearestAudio?.length && aiRace.cars.length) {
    const na = aiFrame.nearestAudio;
    const cars = aiRace.cars;
    for (let i = 0; i < na.length; i++) {
      const slot = na[i];
      for (let j = 0; j < cars.length; j++) {
        const rc = cars[j];
        if (rc.profile?.id === slot.id) {
          slot.x = rc.pos[0];
          slot.y = rc.pos[1] + 0.45;
          slot.z = rc.pos[2];
          break;
        }
      }
    }
  }
  const timing = runTiming();
  const lastLap = timing.last;
  if (pitExit) {
    const traffic = started && !viewer && pitExit.live(curr, drivingPit.onPitAsphalt, aiFrame ? aiRace.cars : null, netField?.world);
    ambience.userData.raceDayWorld?.setPitExitWarning(traffic, curr.tick / TICK_RATE);
  }
  // Live trackside audience information boards (Giant Broadcast Jumbotrons + 3-Sided Pit Timing Tower)
  if (ambience.userData.updateInfoBoards) {
    const liveKmh = curr.speed * 3.6;
    if (!idle && !viewer && !raceReplayViewer && !drill && liveKmh > timing.peak) timing.peak = liveKmh;
    const rawName = $("name")?.value ?? "";
    if (rawName !== _infoBoardLastRawName) {
      _infoBoardLastRawName = rawName;
      const clean = sanitizeClientDriverName(rawName) || "YOU";
      _infoBoardCachedCode = clean.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3) || "YOU";
    }
    const pTeam = activeTeamLivery;
    const pHex = pTeam ? (pTeam.id === "nocturne" ? pTeam.accentHex : pTeam.primaryHex) : 0xe83428;
    const pHexCss = "#" + (pHex >>> 0).toString(16).padStart(6, "0");

    _infoBoardState.mode = viewer ? "replay"
      : !started ? "grid"
        : (netField || isLiveAiRace()) ? "ai_race"
          : qualifyingForRace ? "qualifying" : "trial";
    _infoBoardState.lap = isLiveAiRace() ? Math.min(aiRace.playerLap, aiRace.totalLaps) : netField?.board.player.lap ?? 1;
    _infoBoardState.totalLaps = isLiveAiRace() ? aiRace.totalLaps : netField?.world.laps ?? 1;
    _infoBoardState.flagMode = flagMode;
    _infoBoardState.wet = !!(sim.wet ?? wet) || lighting.wetness > 0.35;
    _infoBoardState.weatherKey = lighting.conditionKey;
    _infoBoardState.speedUnit = speedUnit.textContent === "mph" ? "mph" : "km/h";
    _infoBoardState.liveSpeedKmh = liveKmh;
    _infoBoardState.speedTrapKmh = timing.peak;
    _infoBoardState.bestMs = timing.best;
    _infoBoardState.lastMs = lastLap;

    let optSum = 0;
    let optFull = timing.sectors.length === sectorCount && sectorCount > 0;
    for (let si = 0; si < 3; si++) {
      const sb = timing.sectors[si];
      _infoBoardSectorBestsMs[si] = sb ? Math.round(sb * DT_MS) : 0;
      const cls = sectorEls[si]?.className || "";
      _infoBoardSectorStates[si] = cls.includes("purple") ? 4
        : cls.includes("faster") ? 3
          : (cls.includes("slower") || cls.includes("done")) ? 2
            : cls.includes("current") ? 1 : 0;
    }
    // Circuits can have more timing lines than the board's three slots.
    for (let i = 0; i < sectorCount && optFull; i++) {
      const t = timing.sectors[i];
      if (t > 0) optSum += t;
      else optFull = false;
    }
    _infoBoardState.optimalMs = optFull && optSum > 0 ? Math.round(optSum * DT_MS) : null;
    _infoBoardState.standings = netField ? netField.board.rows : aiRace.active ? aiRace.getStandings(sanitizeClientDriverName(rawName) || "YOU") : null;
    _infoBoardState.boardEntries = boardEntries;
    _infoBoardCarPos[0] = car.position.x;
    _infoBoardCarPos[1] = car.position.y;
    _infoBoardCarPos[2] = car.position.z;
    if (ghostCar.visible) {
      _infoBoardGhostPos[0] = ghostCar.position.x;
      _infoBoardGhostPos[1] = ghostCar.position.y;
      _infoBoardGhostPos[2] = ghostCar.position.z;
      _infoBoardState.ghostPos = _infoBoardGhostPos;
    } else {
      _infoBoardState.ghostPos = null;
    }
    _infoBoardState.aiDots = netField?.dots ?? aiFrame?.minimapDots ?? null;
    _infoBoardState.playerCode = _infoBoardCachedCode;
    _infoBoardState.playerHexCss = pHexCss;
    let pRank = null;
    if (myKeyHex && boardEntries.length) {
      for (let bi = 0; bi < boardEntries.length; bi++) {
        if (boardEntries[bi].pubkey === myKeyHex) { pRank = bi + 1; break; }
      }
    }
    _infoBoardState.playerRank = pRank;
    _infoBoardState.timeSec = timeSec;
    _infoBoardState.boxCalled = Boolean(started && !viewer && drivingPit.boxRequested && (curr.lapProgress > 0.62 || drivingPit.onPitAsphalt)); // the crew comes out for the last third of the lap
    ambience.userData.updateInfoBoards(_infoBoardState, false);
  }

  // Pooled AI rival ground contact shadows + zero-draw-call AI wet rooster-tails, smoke, sparks & flames
  if (isLiveAiRace() && aiRace.cars.length) {
    const rivalSnaps = aiRace.getRivalVfxSnapshot?.();
    if (rivalSnaps) effects.updateRivals?.(idle ? 0 : dtSec, rivalSnaps, lighting.wetness, timeSec, camera.position);
    // AI spins/heavy incidents near the camera make the stands gasp; also collect the nearest
    // rivals for the living crowd (phones up / photographers pan as they pass). Zero GC.
    {
      beginCrowdRivals();
      const nCars = Math.min(aiRace.cars.length, _aiPrevSpin.length);
      const racingAi = !idle && aiRace.phase === "racing";
      for (let i = 0; i < nCars; i++) {
        const rc = aiRace.cars[i];
        if (!rc?.pos) continue;
        const sp = rc.spinTimer || 0;
        const dmg = rc.damage || 0;
        const spinStart = sp > 0.05 && _aiPrevSpin[i] <= 0.05;
        const heavyHit = dmg - _aiPrevDmg[i] >= 0.05; // AI-AI shunts add damage without spinning
        if (racingAi && (spinStart || heavyHit)) {
          _clAiPos.set(rc.pos[0], rc.pos[1], rc.pos[2]);
          if (camera.position.distanceToSquared(_clAiPos) < 120 * 120) {
            reactCrowdToCrash(_clAiPos, _clUp, (spinStart ? 0.7 : 0.6) + 0.25 * Math.min(1, dmg), 9, false, null);
          }
        }
        _aiPrevSpin[i] = sp;
        _aiPrevDmg[i] = dmg;
        if (rc.pitPhase && rc.pitPhase !== "track") continue;
        if (rc.retired && rc.v < 1) continue; // a wreck at rest: rescue looks after it
        offerCrowdRival(rc.pos[0], rc.pos[1], rc.pos[2], rc.v, rc.yaw);
      }
      endCrowdRivals();
    }
    for (let i = aiRace.cars.length; i < aiContactPatches.length; i++) aiContactPatches[i].setVisible(false);
    if (!idle && !viewer && !raceReplayViewer && !hold && !frozen && !photo.active &&
        !pitSnap?.unsafeReleaseHold && started && aiRace.phase === "racing") {
      engineer.checkTraffic(aiRace.spotterState);
      const spotEv = aiRace.pollSpotterEvent?.(timeSec);
      if (spotEv?.message) engineer.submitSpotterEvent(spotEv, timeSec);
    }
  } else {
    for (let i = 0; i < aiContactPatches.length; i++) aiContactPatches[i].setVisible(false);
  }
  // Car centre for wall and gantry proximity and the unmapped audio fallback.
  let trackLatOffNow = 0;
  let trackHalfWNow = 6.0;
  {
    const prog = Number.isFinite(curr.lapProgress) ? curr.lapProgress : 0;
    const stIdx = ((Math.floor(prog * track.S) % track.S) + track.S) % track.S;
    const ctr = track.center[stIdx];
    const latOff = (car.position.x - ctr[0]) * wallProximity.sideX[stIdx] +
      (car.position.z - ctr[2]) * wallProximity.sideZ[stIdx];
    trackLatOffNow = latOff;
    trackHalfWNow = Math.max(3.5, (track.width?.[stIdx] ?? 12) * 0.5);
    const dl = wallProximity.leftDist[stIdx];
    const dr = wallProximity.rightDist[stIdx];
    const rawL = dl < 90 ? Math.max(0, Math.min(1, 1 - (Math.max(0.5, dl - latOff) - 1.5) / 8.5)) : 0;
    const rawR = dr < 90 ? Math.max(0, Math.min(1, 1 - (Math.max(0.5, dr + latOff) - 1.5) / 8.5)) : 0;
    const tang = track.tangent[stIdx];
    const sameDir = (_carWakeFwd.x * tang[0] + _carWakeFwd.z * tang[2]) >= 0;
    _wallProx.left = sameDir ? rawL : rawR;
    _wallProx.right = sameDir ? rawR : rawL;
    const gdx = wallProximity.gantryX - car.position.x;
    const gdz = wallProximity.gantryZ - car.position.z;
    const dGantry = Math.hypot(gdx, gdz);
    _wallProx.overhead = Math.max(0, Math.min(1, 1 - (dGantry - 2.0) / 14.0));
    const gApproach = dGantry > 0.5 && curr.linVel
      ? (curr.linVel[0] * gdx + curr.linVel[2] * gdz) / dGantry
      : 0;
    _wallProx.overheadDoppler = 1 + Math.max(-0.22, Math.min(0.22, gApproach / 343));
  }

  _effectsParams.state = curr;
  _effectsParams.dtSec = dtSec;
  _effectsParams.brake = lastBrake;
  _effectsParams.throttle = lastThrottle;
  _effectsParams.gear = gearNow;
  _effectsParams.offTrack = visualOffTrack;
  _effectsParams.onPit = drivingPit.onPitAsphalt;
  _effectsParams.wetness = lighting.wetness;
  _effectsParams.rain = lighting.rain;
  _effectsParams.rainWind = lighting.wind;
  _effectsParams.sim = sim;
  _effectsParams.tireLoads = _feelParams.tireLoads;
  _effectsParams.partFlags = _feelParams.partFlags;
  _effectsParams.frozen = idle;
  // After the finish the car is frozen but trackside fires, smoke and marshals' spray carry on with the crowd
  _effectsParams.worldDtSec = idle && !viewer && frozen && !crowdPaused ? dtSec : null;
  _effectsParams.rpm = rpmNow ?? 900;
  _effectsParams.flatSpots = viewer ? null : _flatSpotSev;
  effects.update(_effectsParams);
  if (!viewer && (radDmg > 0.30 || engDmg > 0.40 || overallDmgNow >= 0.90 || scrapeInt > 0.04)) {
    _carLinVelVec.set(curr.linVel[0], curr.linVel[1], curr.linVel[2]);
    _damagePlumes.radDmgL = radDmgL;
    _damagePlumes.radDmgR = radDmgR;
    _damagePlumes.radiatorDmg = radDmg;
    _damagePlumes.engineDmg = engDmg;
    _damagePlumes.overallDmg = overallDmgNow;
    _damagePlumes.scrapeIntensity = idle ? 0 : scrapeInt;
    // Locate scrape spark source at the detached wheel corner (or car underside)
    const pfNow = sim.partFlags?.() ?? 0;
    let foundCorner = false;
    for (let w = 0; w < 4; w++) {
      if ((pfNow & (1 << (10 + w))) !== 0) {
        _scrapeWorldPos.copy(wheelMeshes[w].position);
        _scrapeWorldPos.y -= 0.18;
        foundCorner = true;
        break;
      }
    }
    if (!foundCorner) {
      _scrapeWorldPos.copy(car.position);
      _scrapeWorldPos.y -= 0.22;
    }
    _damagePlumes.scrapeWorldPos = _scrapeWorldPos;
    effects.updateDamagePlumes?.(idle && !aftermath ? 0 : dtSec, _heldCar.position, _heldCar.quaternion, _carLinVelVec, _damagePlumes);
  }

  const runningTicks = viewer ? sim.time : netField?.world.laps > 1 ? ticks.length - raceLapStartTicks
    : drill ? ticks.length : frozen ? sim.lapTimeTicks() || ticks.length : ticks.length;
  // The race clock runs on for the rest of the field. At the flag keep
  // the driver's actual crossing time on the wheel and the HUD.
  const crossedAt = isLiveAiRace() ? aiRace.playerFinishTimeMs : null;
  const liveLapMs = isLiveAiRace()
    ? crossedAt ?? Math.max(0, Math.round(aiRace.raceElapsedMs - aiRace.playerLapStartMs))
    : Math.round((runningTicks * 1000) / 400);
  drawLapSigns();
  const hasLiveDelta = !viewer && !isLiveAiRace() && !idle && !!ghost && !frozen && countdownMs <= 0 && curr.lapProgress > 0.01;
  const liveDeltaSec = hasLiveDelta ? deltaSeconds(ghost, curr.lapProgress, ticks.length + (drill?.start ?? 0)) : null;

  // Hoist proximity & damage zones BEFORE hero car updateTelemetry & RaceEngineerDirector (zero 1-frame lag!)
  computeProximityState(curr);
  const noseOffTel = (pfTel & 4) !== 0;
  _damageZones.nose_cone = noseOffTel ? 1 : (sim.zoneDamage?.(0) ?? 0);
  _damageZones.front_wing_L = ((pfTel & 1) || noseOffTel) ? 1 : (sim.zoneDamage?.(1) ?? 0);
  _damageZones.front_wing_R = ((pfTel & 2) || noseOffTel) ? 1 : (sim.zoneDamage?.(2) ?? 0);
  _damageZones.sidepod_L = (pfTel & 16) ? 1 : (sim.zoneDamage?.(3) ?? 0);
  _damageZones.sidepod_R = (pfTel & 32) ? 1 : (sim.zoneDamage?.(4) ?? 0);
  _damageZones.mirror_L = ((pfTel & 64) || (pfTel & 16)) ? 1 : (_damageZones.sidepod_L * 0.85);
  _damageZones.mirror_R = ((pfTel & 128) || (pfTel & 32)) ? 1 : (_damageZones.sidepod_R * 0.85);
  _damageZones.rear_wing = (pfTel & 8) ? 1 : (sim.zoneDamage?.(7) ?? 0);
  _damageZones.engine_cover = (pfTel & 256) ? 1 : Math.max(sim.zoneDamage?.(7) ?? 0, engDmg);
  // Losing the cover is a bodywork fault. The engine may still be running.
  _damageZones.engine = engineDamage;
  _damageZones.diffuser = (pfTel & 512) ? 1 : (sim.zoneDamage?.(8) ?? 0);
  _damageZones.floor = Math.min(1, Math.max(_damageZones.diffuser * 0.7, (sim.zoneDamage?.(9) ?? 0) * 0.5, scrapeInt));
  _damageZones.wheel_FR = (pfTel & 1024) ? 1 : _wheelDmgArr[0];
  _damageZones.wheel_FL = (pfTel & 2048) ? 1 : _wheelDmgArr[1];
  _damageZones.wheel_RR = (pfTel & 4096) ? 1 : _wheelDmgArr[2];
  _damageZones.wheel_RL = (pfTel & 8192) ? 1 : _wheelDmgArr[3];

  // Zero-GC race standings lookup for OLED dash & RaceEngineerDirector
  let racePosNow = null;
  let raceGapAheadNow = null;
  let raceGapBehindNow = null;
  let aheadCodeNow = "";
  let behindCodeNow = "";
  if (isLiveAiRace() && !viewer && started) {
    const sRows = aiRace.getStandings();
    let myIdx = -1;
    for (let i = 0; i < sRows.length; i++) {
      if (sRows[i].isPlayer) { myIdx = i; break; }
    }
    if (myIdx >= 0) {
      const myR = sRows[myIdx];
      racePosNow = myR.pos;
      if (myIdx > 0) {
        const aR = sRows[myIdx - 1];
        raceGapAheadNow = Math.max(0, myR.gapSec - aR.gapSec);
        aheadCodeNow = aR.code || "";
      }
      if (myIdx + 1 < sRows.length && !sRows[myIdx + 1].retired) {
        const bR = sRows[myIdx + 1];
        raceGapBehindNow = Math.max(0, bR.gapSec - myR.gapSec);
        behindCodeNow = bR.code || "";
      }
    }
  }

  // Read only from the active driving tick. Replays have their own badge.
  const rotors = !viewer && !raceReplayViewer && !idle && started && audioRotors.tick === curr.tick ? audioRotors : null;
  const measured = rotors?.measured ? rotors : null;
  const flow = rotors ? sim.boost() - rotors.recovery : 0;
  if (!idle && !viewer && started) {
    // The battery rests at every gear change and when the gas is cut for a moment: the word on the display stays
    const ersNow = flow > .01 ? "OTS" : flow < -.01 ? "HARV" : "BAL";
    _ersRest = ersNow === "BAL" && _ersMode !== "BAL" ? _ersRest + dtSec : 0;
    if (ersNow !== "BAL" || _ersRest > .3) _ersMode = ersNow;
    _ersSoc = sim.energy();
    // Stint bodywork wear accumulator [marbles, brakeDust, mudSplatter, exhaustSoot] (starts 0 on boot/reset/pit)
    if (curr.speed > 5) {
      _raceWear[0] = Math.min(0.85, _raceWear[0] + effects.pickup.body * 0.0032 * curr.speed * dtSec * 0.03);
      _raceWear[1] = Math.min(0.90, _raceWear[1] + lastBrake * Math.min(1, curr.speed / 45) * 0.018 * dtSec);
      const mudRate = visualOffTrack ? 0.14 : (lighting.wetness > 0.25 ? lighting.wetness * (0.012 + 0.035 * draftLevelNow) : 0);
      _raceWear[2] = Math.min(0.90, _raceWear[2] + mudRate * dtSec);
      const backfireW = Math.max(effects.backfireGlow ?? 0, Math.min(1, (audio.lastPopIntensity ?? 0) * 0.85));
      _raceWear[3] = Math.min(0.85, _raceWear[3] + (((rpmNow ?? 900) > 5800 ? 0.006 : 0.001) + backfireW * 0.04) * dtSec);
    }
  }

  // Record 30 Hz multi-car replay frame during active AI Race (zero GC)
  // Live animated cockpit OLED wheel, 15 shift LEDs, driver helmet, brake/rain lights & exhaust flash
  const liveBrakeHeat = measured?.heat ?? effects.getBrakeHeat?.() ?? effects._brakeHeat ?? null;
  const backfireNow = Math.max(effects.backfireGlow ?? 0, Math.min(1, (audio.lastPopIntensity ?? 0) * 0.85));

  if (isLiveAiRace() && (aiRace.phase === "racing" || aiRace.phase === "cooldown") && !idle && !viewer && started) {
    _raceReplayPlayerSnap.pos[0] = curr.pos[0];
    _raceReplayPlayerSnap.pos[1] = curr.pos[1];
    _raceReplayPlayerSnap.pos[2] = curr.pos[2];
    _raceReplayPlayerSnap.quat[0] = curr.quat[0];
    _raceReplayPlayerSnap.quat[1] = curr.quat[1];
    _raceReplayPlayerSnap.quat[2] = curr.quat[2];
    _raceReplayPlayerSnap.quat[3] = curr.quat[3];
    _raceReplayPlayerSnap.speed = curr.speed;
    _raceReplayPlayerSnap.steer = lastSteer;
    _raceReplayPlayerSnap.rpm = rpmNow ?? 900;
    _raceReplayPlayerSnap.gear = gearNow;
    _raceReplayPlayerSnap.drs = drsActive ? 1 : 0;
    _raceReplayPlayerSnap.damage = overallDmgNow;
    _raceReplayPlayerSnap.wSpin = _wheelSpinArr[0];
    _raceReplayPlayerSnap.compound = (wet || lighting.wetness > 0.35) ? "W" : _playerActiveCompound;
    let pFlags = 32;
    if (drivingPit.onPitAsphalt) pFlags |= 1;
    if (lastBrake > 0.2) pFlags |= 2;
    if (rotors ? rotors.fullLockMask : telemetry.fullLock) pFlags |= 4;
    if (backfireNow > 0.2) pFlags |= 16;
    _raceReplayPlayerSnap.flags = pFlags;
    const rim = rimDeg(lastSteer, input.rimActive ? "wheel" : null, wheelLockDeg(input.steerSettings)) * Math.PI / 180;
    raceReplayRec.recordFrame(aiRace.raceElapsedMs * 0.001, _raceReplayPlayerSnap, aiRace.cars, curr, sim, command, rim);
  }

  const activeCompWord = playerTireName();
  const showMirror = wantsVirtualMirror();
  if (virtualMirrorEl && virtualMirrorEl.hidden === showMirror) syncVirtualMirrorVisibility();
  const wantVirtualMirrorNow = showMirror && _vmRect.valid;
  if (car.userData.updateTelemetry) {
    const cornersTel = driverWheelIndices(curr);
    for (let i = 0; i < 4; i++) {
      _carTireTemps[i] = sim.tireTemp?.(i) ?? 80;
      _carTireCoreC[i] = sim.tireCore?.(i) ?? _carTireTemps[i];
      _carTireGrip[i] = sim.tireGrip?.(i) ?? NaN;
      _carTireWear[i] = sim.tireWear?.(i) ?? NaN;
      const kIdx = cornersTel[i];
      _carBrakeTempC[i] = measured ? measured.celsius[kIdx] : NaN; // a recording holds no disc temperatures: the display shows a dash
    }
    _carTelParams.sim = sim;
    _carTelParams.wheels = curr.wheels;
    _carTelParams.wheelState = curr;
    _carTelParams.tireLoads = _feelParams.tireLoads;
    _carTelParams.partFlags = _feelParams.partFlags;
    _carTelParams.steerAngle = lerp(
      prev.wheels[0].steer + prev.wheels[1].steer,
      curr.wheels[0].steer + curr.wheels[1].steer,
      alpha,
    ) * 0.5;
    _carTelParams.virtualWheel = virtualWheelEl.checked;
    _carTelParams.rimAngle = rimDeg(lastSteer, input.rimActive ? "wheel" : null, wheelLockDeg(input.steerSettings)) * Math.PI / 180;
    // A lap that is watched, not driven: its tape steers in steps (see steadyRim)
    if (viewer) {
      // (its time already counts parts of a tick)
      _carTelParams.rimAngle = steadyRim(_replayRim, _carTelParams.rimAngle, viewer.recording.tape.time * DT_MS * 0.001);
    } else if (!input.rimActive) {
      // A thumb on a stick or a key moves faster than hands on a wheel, and trembles. A real wheel is shown as it stands.
      _carTelParams.rimAngle = steadyRim(_handRim, _carTelParams.rimAngle, timeSec);
    }
    _carTelParams.rackKick = headMotionVal > 0 ? feel.rackKick : 0; // calm: not even the drawn wheel shudders
    _carTelParams.rimHum = feel.rimHum;
    _carTelParams.rpm = rpmNow ?? (900 + curr.speed * 260);
    _carTelParams.brake = lastBrake;
    _carTelParams.throttle = lastThrottle;
    _carTelParams.speed = curr.speed;
    _carTelParams.gear = gearNow;
    _carTelParams.wet = !!(sim.wet ?? wet);
    _carTelParams.wetness = lighting.wetness;
    _carTelParams.darkness = lighting.darkness;
    const carTelTimeSec = (_mfdPageDirty && _prevCarTelTimeSec > 0) ? _prevCarTelTimeSec : timeSec;
    _mfdPageDirty = false;
    _prevCarTelTimeSec = timeSec;
    _carTelParams.timeSec = carTelTimeSec;
    _carTelParams.unit = speedUnit.textContent;
    _carTelParams.cameraMode = !started ? "grid" : photo.active ? "closeup" : cameraMode;
    _carTelParams.backfire = backfireNow;
    _carTelParams.delta = liveDeltaSec;
    _carTelParams.lapTimeMs = liveLapMs;
    _carTelParams.tireTemps = _carTireTemps;
    _carTelParams.tireCoreC = _carTireCoreC;
    _carTelParams.tireGrip = _carTireGrip;
    _carTelParams.flatSpots = viewer ? null : _flatSpotSev;
    _carTelParams.drs = drsActive;
    _carTelParams.wingPosition = wingPosition;
    _carTelParams.latG = liveLatG;
    _carTelParams.lonG = liveLonG;
    _carTelParams.offTrack = visualOffTrack;
    _carTelParams.yellowFlag = aiYellowNow;
    _carTelParams.tcActive = tcActiveNow;
    _carTelParams.absActive = absActiveNow;
    const setupNow = viewer ? viewer.recording.setup : started ? runCar : nextCar;
    _carTelParams.brakeBias = 58 + (setupNow?.bias ?? 0);
    _carTelParams.wheelSettings = readWheelSettings(setupNow);
    _carTelParams.draftLevel = draftLevelNow;
    _carTelParams.boostHeld = !viewer && !idle && _boostHeld; // a thumb goes to the cap for the button alone, not for the car's own map
    _carTelParams.otsActive = _ersMode === "OTS"; // the tow of a car ahead is no button: draftLevel tells it
    _carTelParams.brakeTempC = _carBrakeTempC;
    _carTelParams.shiftCueRpm = shiftCueRpm;
    _carTelParams.pitLimiter = !!drivingPit.limiterActive;
    _carTelParams.launchMode = gridRevNow;
    _carTelParams.launchOk = gridRevNow && gridLaunchRpm >= 4200 && gridLaunchRpm <= 5600;
    _carTelParams.racePos = racePosNow;
    _carTelParams.raceGapAhead = raceGapAheadNow;
    _carTelParams.raceGapBehind = raceGapBehindNow;
    _carTelParams.aheadCode = aheadCodeNow;
    _carTelParams.behindCode = behindCodeNow;
    _carTelParams.gapUnit = "s";
    if (netField && !viewer) readOnlineRace(netField.board, _carTelParams);
    _carTelParams.lap = netField ? netField.board.player.lap : isLiveAiRace() ? Math.min(aiRace.playerLap, aiRace.totalLaps) : null;
    _carTelParams.laps = netField ? netField.world.laps : isLiveAiRace() ? aiRace.totalLaps : null;
    _carTelParams.lastMs = timing.last || null;
    _carTelParams.bestMs = timing.best || null;
    _carTelParams.damageZones = _damageZones;
    _carTelParams.mfdPage = _mfdPage;
    // A recording holds no charge either
    _carTelParams.ersSoc = viewer ? null : sim.energy?.() ?? null;
    _carTelParams.ersFlow = rotors ? flow : null;
    _carTelParams.harvestedJ = rotors ? sim.harvested() : null;
    _carTelParams.ersMode = _ersMode;
    _carTelParams.proxLeft = _warnLeft;
    _carTelParams.proxRight = _warnRight;
    _carTelParams.compound = activeCompWord;
    _carTelParams.raceWear = _raceWear;
    _carTelParams.virtualMirror = wantVirtualMirrorNow;
    car.userData.updateTelemetry(_carTelParams);
  } else if (wantVirtualMirrorNow) {
    car.userData.renderMirrors?.(renderer, scene, timeSec, isCockpitLike(cameraMode), true, camera);
  }
  car.userData.setRaceWear?.(_raceWear);

  // RaceEngineerDirector live tactical & thermal telemetry update (zero-GC)
  const engStill = idle || !started || !!viewer || !!raceReplayViewer || frozen || photo.active || hold || !!drill || carGivenUp;
  engineer.setStill(engStill, gridRadioMs() > 0);
  // Drain on pause as well, so resuming cannot trigger an old message.
  const frontLock = audioRotors.takeFrontLock();
  if (!engStill) {
    _engTel.speed = curr.speed;
    _engTel.inPit = drivingPit.onPitAsphalt;
    _engTel.inRace = isLiveAiRace();
    _engTel.finishUnsafe = score.serious || after.out.solemn || after.out.cut || after.out.red ||
      after.out.over || aiRace.phase === "red" || (pfTel & 0x3c00) !== 0;
    _engTel.wet = !!(sim.wet ?? wet);
    _engTel.frontLockEvent = frontLock && audioRotors.tick === curr.tick;
    _engTel.brakedLater = _engTel.frontLockEvent && !!(audioRotors.fullLockMask & 3) &&
      !online?.race && !_engTel.inRace && !balanceTest && !invalid && !lastOffTrack && !lapLimits && !input.brakeHelping &&
      brakedLater(lapTrace, pace.best, curr.tick, runCar, _engTel.wet);
    _engTel.tireTempFL = _carTireTemps[1];
    _engTel.tireTempFR = _carTireTemps[0];
    _engTel.tireTempRL = _carTireTemps[3];
    _engTel.tireTempRR = _carTireTemps[2];
    _engTel.unsafeReleaseHold = Boolean(pitSnap?.unsafeReleaseHold);
    _engTel.frontWingDamage = Math.max(_damageZones.front_wing_L, _damageZones.front_wing_R);
    _engTel.rearWingDamage = _damageZones.rear_wing;
    _engTel.damage = overallDmgNow;
    _engTel.partFlags = pfTel;
    _engTel.canRepair = canPlanStop() && !pitCommitted();
    _engTel.gapAheadSec = raceGapAheadNow ?? Infinity;
    _engTel.gapBehindSec = raceGapBehindNow ?? Infinity;
    _engTel.aheadCode = aheadCodeNow;
    _engTel.behindCode = behindCodeNow;
    _engTel.playerPos = racePosNow ?? 0;
    _engTel.drsEligible = Boolean(isLiveAiRace() && aiRace.playerDrsEligible);
    _engTel.drsActive = drsActive;
    _engTel.nextDrsM = isLiveAiRace() ? aiRace.playerNextDrsM : 0;
    _engTel.totalLaps = isLiveAiRace() ? aiRace.totalLaps : 0;
    _engTel.raceElapsedSec = isLiveAiRace() ? (aiRace.raceElapsedMs * 0.001) : (ticks.length * DT_MS * 0.001);
    _engTel.neutral = isLiveAiRace() && (aiRace.vsc.active || aiRace.spotterState.yellowAhead || aiRace.phase === "red");
    _engTel.vscActive = isLiveAiRace() && Boolean(aiRace.vsc?.active && !aiRace.vsc?.ending);
    _engTel.scActive = isLiveAiRace() && Boolean(aiRace.sc?.on && !aiRace.sc?.going);
    _engTel.ersSoc = sim.energy ? sim.energy() : -1;
    _engTel.tireWear = sim.tireWear ? Math.max(sim.tireWear(0), sim.tireWear(1), sim.tireWear(2), sim.tireWear(3)) : 0;
    _engTel.lapsRemaining = isLiveAiRace() ? Math.max(0, aiRace.totalLaps - (aiRace.playerLap ?? 1) + 1) : 0;
    _engTel.pitWindowSec = _engTel.canRepair && (_engTel.vscActive || _engTel.scActive)
      ? playerPitWindowSec(pitMgr, aiRace, curr.speed) : 0;
    _engTel.rivalLockupCode = _engTel.inRace && !_engTel.inPit && drivingPit.state === "track" && !aiYellowNow && !after.out.red
      ? aiRace.getRivalLockupAhead(curr) : "";
    _engTel.rivalLockupAhead = !!_engTel.rivalLockupCode;
    engineer.update(timeSec, _engTel);
  }

  // Dynamic Cockpit & Helmet Visor Spray, Grime & Interactive 220 ms Tear-Off Wipe (forced 0 when still or non-cockpit)
  const visorActive = started && !photo.active && isCockpitLike(cameraMode) && visorEdgeEl.checked;
  // Finish an accepted pull even if the driver changes seats midway.
  if (_tearOffActive) {
    _tearOffProgress += dtSec / 0.22;
    _visorGrime = Math.max(0, _visorGrime * (1 - Math.min(1, _tearOffProgress * 1.15)));
    _visorSpray = Math.max(0, _visorSpray * Math.max(0.15, 1 - _tearOffProgress * 0.85));
    if (_tearOffProgress >= 1) {
      _tearOffActive = false;
      _tearOffProgress = 0;
      _visorGrime = 0;
    }
  }
  if (!visorActive) {
    postFx.setVisorState?.(0, 0, 0, visorEdgeEl.checked ? 1 : 0);
  } else {
    if (!idle) {
      const wakeSpray = (isLiveAiRace() && draftLevelNow > 0.15) ? Math.min(1, (draftLevelNow - 0.10) * 1.45) : 0;
      const targetSpray = lighting.wetness > 0.15
        ? Math.min(1, lighting.wetness * (0.28 * Math.min(1, curr.speed / 55) + 0.78 * wakeSpray))
        : 0;
      const sRate = targetSpray > _visorSpray ? 6.5 : 1.8;
      _visorSpray += (targetSpray - _visorSpray) * (1 - Math.exp(-sRate * dtSec));
      if (!viewer) {
        const distGrime = curr.speed > 6 ? 0.00022 * curr.speed * dtSec * 0.06 : 0;
        const draftGrime = draftLevelNow * 0.012 * dtSec;
        const offGrime = (visualOffTrack && curr.speed > 8) ? 0.075 * dtSec : 0;
        const smokeGrime = (radDmg > 0.35 || engDmg > 0.45) ? 0.04 * dtSec : 0;
        _visorGrime = Math.min(1, _visorGrime + distGrime + draftGrime + offGrime + smokeGrime);
        // A visor that has got really dirty is cleaned where a driver does it: on a straight with nobody close ahead, by himself
        straightFor = curr.speed > 55 && Math.abs(liveLatG) < 0.4 && lastBrake < 0.05 ? straightFor + dtSec : 0;
        if (_visorGrime > 0.7 && straightFor > 1 && draftLevelNow < 0.05 && !_tearOffActive && !carGivenUp) pullTearOff();
      }
    } else {
      _visorSpray *= Math.exp(-2.5 * dtSec);
    }
    postFx.setVisorState?.(_visorSpray, _visorGrime, _tearOffActive ? _tearOffProgress : 0);
  }

  poseHeldWrecks();
  if (justLooking) return;
  trackGroup.userData.reflectSurface(renderer, scene, camera, curr.lapProgress, lighting.wetness, timeSec);
  scene.userData.apexLatG = liveLatG;
  const exposure = (lighting.currentExposure ?? 1.05) * photo.exposure;
  if (postFxEnabled) {
    // Sync camera world/inverse matrices before projecting exhaust plumes so shimmer never lags 1 frame
    camera.updateMatrixWorld();
    // Zero-alloc exhaust thermal plume projection anchored just behind the mouth of the tailpipe
    // with exponential aerodynamic slipstream dissipation & wet cooling (player -> _heatPlume0, ahead rival -> _heatPlume1)
    const wetCoolExh = 1.0 - Math.min(0.70, (lighting.wetness || 0) * 0.70);
    if (started && !photo.active && (isCockpitLike(cameraMode) || cameraMode === "bumper")) {
      _heatPlume0.set(0, 0, 0, 0);
    } else {
      car.localToWorld(_heatWorld.set(0, TAILPIPE[1], TAILPIPE[2] - 0.05));
      _heatProj.copy(_heatWorld).applyMatrix4(camera.matrixWorldInverse);
      const linZ0 = -_heatProj.z;
      _heatProj.copy(_heatWorld).project(camera);
      if (linZ0 > 0.4 && _heatProj.z > -1 && _heatProj.z < 1 && Math.abs(_heatProj.x) <= 1.25 && Math.abs(_heatProj.y) <= 1.25) {
        const speedMs = Math.max(0, curr.speed || 0);
        const rpmF0 = Math.max(0, Math.min(1.15, (rpmNow ?? 900) / 7500));
        // Standing/low-speed convective column shears smoothly while staying subtly visible at 250 km/h
        const spdAtten0 = Math.exp(-speedMs / 32.0) * 0.72 + 0.26;
        const distAtten0 = linZ0 > 40 ? Math.max(0, 1 - (linZ0 - 40) / 35) : 1.0;
        const inten0 = Math.max(0, Math.min(1.0, ((0.22 + 0.56 * rpmF0) * spdAtten0 + backfireNow * 0.42) * wetCoolExh * distAtten0));
        _heatPlume0.set(_heatProj.x * 0.5 + 0.5, _heatProj.y * 0.5 + 0.5, linZ0, inten0);
      } else {
        _heatPlume0.set(0, 0, 0, 0);
      }
    }
    _heatPlume1.set(0, 0, 0, 0);
    let rivalShear1 = -1;
    if (isLiveAiRace() && aiRace.cars.length) {
      let bestDistSq = 35 * 35;
      let bestRival = null;
      for (let i = 0; i < aiRace.cars.length; i++) {
        const rc = aiRace.cars[i];
        if (!rc.mesh?.visible) continue;
        const dx = rc.pos[0] - camera.position.x;
        const dy = rc.pos[1] - camera.position.y;
        const dz = rc.pos[2] - camera.position.z;
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq >= bestDistSq || dSq < 1.0) continue;
        const dotFwd = dx * _camForwardVec.x + dy * _camForwardVec.y + dz * _camForwardVec.z;
        if (dotFwd <= 0.35 * Math.sqrt(dSq)) continue;
        bestDistSq = dSq;
        bestRival = rc;
      }
      if (bestRival?.mesh) {
        bestRival.mesh.localToWorld(_heatWorld.set(0, TAILPIPE[1], TAILPIPE[2] - 0.05));
        _heatProj.copy(_heatWorld).applyMatrix4(camera.matrixWorldInverse);
        const linZ1 = -_heatProj.z;
        _heatProj.copy(_heatWorld).project(camera);
        if (linZ1 > 0.5 && linZ1 <= 36 && _heatProj.z > -1 && _heatProj.z < 1 && Math.abs(_heatProj.x) <= 1.2 && Math.abs(_heatProj.y) <= 1.2) {
          const rivalSpeedMs = Math.max(0, bestRival.v || 0);
          const rpmF1 = Math.max(0, Math.min(1.15, (bestRival.rpm || 1200) / 7500));
          const spdAtten1 = Math.exp(-rivalSpeedMs / 32.0) * 0.72 + 0.26;
          const inten1 = Math.max(0, Math.min(1.0, ((0.22 + 0.56 * rpmF1) * spdAtten1 + (bestRival.overrunPop || 0) * 0.42) * wetCoolExh));
          rivalShear1 = Math.max(0, Math.min(1, (rivalSpeedMs - 4.5) / 46.0));
          _heatPlume1.set(_heatProj.x * 0.5 + 0.5, _heatProj.y * 0.5 + 0.5, linZ1, inten1);
        }
      }
    }
    const focusTargetObj = (followsField(cameraMode) && camera.userData.tvFocusObj) ? camera.userData.tvFocusObj : car;
    const tvDofAp = (cameraMode === "tv" && Number.isFinite(camera.userData.tvDofAperture))
      ? camera.userData.tvDofAperture
      : 3.5;
    const tvTeleChroma = (started && !photo.active && cameraMode === "tv" && Number.isFinite(camera.userData.tvChroma))
      ? camera.userData.tvChroma
      : 0;
    const isHelmetNow = started && !photo.active && cameraMode === "helmet";
    const body = cockpitFeel.body; // the helmet slides on the head by a part of what the body moves
    _helmetLagVec.set(-0.0006 * body.out.x, -0.0009 * body.out.z, 0);
    _postFxParams.exposure = exposure;
    _postFxParams.capture = photo.capturing;
    _postFxParams.focusDistance = photo.active ? photo.focusDistance : camera.position.distanceTo(focusTargetObj.position);
    _postFxParams.aperture = !started ? 5 : photo.active ? photo.aperture : cameraMode === "tv" && !chaserOnAir ? Math.min(tvDofAp, tvBlur(camera.fov, _postFxParams.focusDistance)) : 0;
    _postFxParams.telephotoChroma = tvTeleChroma;
    _postFxParams.bloomStrength = lighting.bloomStrength ?? 0.40;
    _postFxParams.bloomThreshold = lighting.bloomThreshold ?? 1.05;
    const inChase = started && !photo.active && cameraMode === "chase";
    _postFxParams.shutter = inChase ? chaseAmount : started && !photo.active ? tvShutter() : 1;
    _postFxParams.panning = started && !photo.active && cameraMode === "tv" && lighting.darkness < 0.5;
    _postFxParams.lensTurns = cameraMode === "tv" || cameraMode === "drone";
    const filmed = started && !photo.active && cameraMode === "tv" ? _tvTel.speed : curr.speed; // the camera pans with a rival while the own car stands
    _postFxParams.speedNorm = (!started || filmed < 1.0)
      ? 0
      : Math.min(1.15, filmed / 82 + (inChase ? 0 : (drsActive ? 0.08 : 0) + draftLevelNow * 0.10));
    _postFxParams.wetness = lighting.wetness;
    _postFxParams.timeSec = timeSec;
    _postFxParams.cockpit = started && !photo.active && isCockpitLike(cameraMode);
    _postFxParams.helmetCam = isHelmetNow ? 1 : 0;
    _postFxParams.helmetLag = _helmetLagVec;
    _postFxParams.seat.set(visorEdgeEl.checked && cameraMode === "cockpit" ? 0.4 + 0.6 * body.visor : 0, body.focus, _helmetLagVec.x, _helmetLagVec.y);
    _postFxParams.shiftGlowCol = car.userData.shiftGlowCol ?? null;
    _postFxParams.impactChroma = (!started || photo.active) ? 0 : _impactChroma;
    _postFxParams.latG = liveLatG;
    _postFxParams.dtSec = dtSec;
    _postFxParams.cameraCut = Boolean(wasSnapFrame || camera.userData.tvDidCut || glanceSnapped || sceneCut);
    camera.userData.tvDidCut = false;
    _postFxParams.heatPlume0 = _heatPlume0;
    _postFxParams.heatPlume1 = _heatPlume1;
    _postFxParams.heatPlume1Shear = rivalShear1;
    postFx.render(_postFxParams);
  } else {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = exposure;
    renderer.render(scene, camera);
  }
  blitVirtualMirror();

  photo.finishFrame();
  if (clip.recording) clipFrame();

  // Audio follows the current frame with full physics-coupled tires, brakes, marbles, DRS, slipstream & pit-limiter.
  syncSoundScene();
  audio.setStill(!started || (!!viewer && !sim.playing));
  if (!audio.still) {
    const preLimThr = viewer ? lastThrottle : lastPreLimThrottle;
    _audioExtras.weather = weatherSound(lighting, _camRightVec, _soundWeather);
    _audioExtras.latOffset = trackLatOffNow;
    _audioExtras.trackHalfWidth = trackHalfWNow;
    _audioExtras.pitAsphalt = !viewer && !drill && drivingPit.onPitAsphalt;
    _audioExtras.wheelContact = !viewer && !idle && wheelContact.tick === curr.tick ? wheelContact : null;
    _audioExtras.rotors = rotors;
    _audioExtras.tireLoad = replayContacts?.tireLoads ?? _audioTireLoad;
    _audioExtras.partFlags = _feelParams.partFlags;
    _audioExtras.gearing = rotors ? runCar?.gearing ?? 0 : 0;
    _audioExtras.brakeHeat = _audioExtras.rotors?.heat ?? liveBrakeHeat;
    _audioExtras.absEnabled=pedals.enabled;
    _audioExtras.absActive=pedals.active;
    _audioExtras.absStroke=pedals.stroke;
    _audioExtras.absRelief=pedals.relief;
    _audioExtras.absAxle=pedals.axle;
    _audioExtras.handbrake = lastHandbrake;
    _audioExtras.draftLevel = draftLevelNow;
    _audioExtras.draftPan = isLiveAiRace() ? (aiRace.playerDraftPan ?? 0) : 0;
    _audioExtras.pitLimiter = drivingPit.limiterActive
      ? (preLimThr > 0.10 && curr.speed > 17 ? 1.0 : preLimThr > 0.10 ? 0.55 : 0.0)
      : 0;
    _audioExtras.allowRevOnGrid = gridRevNow;
    _audioExtras.gridRpm = gridLaunchRpm;
    _audioExtras.drs = drsActive ? 1 : 0;
    _audioExtras.rimAngle = _carTelParams.rimAngle;
    _audioExtras.redlineRpm = RPM_BAR_MAX;
    _audioExtras.shiftCueRpm = shiftCueRpm;
    _audioExtras.manualShift = manualShiftNow;
    _audioExtras.camVel = _camVel;
    _audioExtras.camRight = audioCamRight;
    _audioExtras.contactTime = tape ? tape.time / TICK_RATE : undefined;
    // Its driver has climbed out, or the truck has taken it away: no engine and no steam from an empty spot
    const carDead = !viewer && curr.speed < 1 && playerCarAbandoned();
    audio.carDead = carDead;
    // Steam lasts as long as the coolant, fire noise as long as the flames; at a rescue the scene itself plays the fire
    const steam = carDead ? 0 : viewer ? radDmg : effects.steamLeft(radDmgL, radDmgR);
    const burning = viewer || (effects.isEngineFireActive() && !(carGivenUp && rescue?.emitters.some(isFireSound)));
    audio.setDamageState?.(
      idle || carDead ? 0 : scrapeInt, steam, burning ? engDmg : Math.min(engDmg, 0.7), idle ? 0 : curr.speed,
      isCockpitLike(cameraMode) ? 1 : cameraMode === "tcam" ? 0.35 : 0
    );
    audio.update(curr, pedals.gas, sim, dtMs, idle, visualOffTrack, pedals.brake,
      audioMode, lighting.wetness, camera.position, viewer ? sim.rate : 1, _audioExtras.brakeHeat, _wallProx, undefined, _audioExtras);
    audio.updateRivals?.(netField && !idle ? netField.audio(camera.position, _camVel, audioCamRight) : aiFrame?.nearestAudio ?? null, audioMode);
  }
  // Live grandstand stadium crowd cheer: signed flyby Doppler, overtake/P1 cheers, and finish triumphs.
  {
    const stands = ambience.userData.grandstands;
    let bestProx = 0, bestStand = -1;
    let bestPan = 0;
    let bestApproachV = 0;
    let mainProx = 0;
    const camRightX = camera.matrixWorld.elements[0];
    const camRightZ = camera.matrixWorld.elements[2];
    const rLen = Math.hypot(camRightX, camRightZ) || 1;
    const rx = camRightX / rLen, rz = camRightZ / rLen;
    if (stands && stands.length) {
      for (let i = 0; i < stands.length; i++) {
        const st = stands[i];
        const dx = st.x - car.position.x, dz = st.z - car.position.z;
        const dist = Math.hypot(dx, dz);
        const p = Math.max(0, Math.min(1, 1 - (dist - st.radius * 0.45) / (st.radius + 95)));
        if (st.isMain && p > mainProx) mainProx = p;
        if (p > bestProx) {
          bestProx = p;
          bestStand = i;
          bestPan = dist > 0.5 ? Math.max(-1, Math.min(1, (dx * rx + dz * rz) / dist)) : 0;
          bestApproachV = dist > 0.5 && curr.linVel ? (curr.linVel[0] * dx + curr.linVel[2] * dz) / dist : 0;
        }
      }
    }
    const activeLap = started && !viewer && !drill && !frozen && !invalid && countdownMs <= 0 && curr.speed > 6;
    const fastPass = activeLap && curr.speed > 62 && bestProx > .8;
    if (fastPass && !_crowdReact.fastPass && !aiYellowNow) audio.trackside.event("quick", car.position);
    _crowdReact.fastPass = fastPass;
    const aheadSec = (activeLap && hasLiveDelta && liveDeltaSec < -0.04) ? -liveDeltaSec : 0;
    const aheadNorm = Math.min(1, aheadSec / 1.15);
    const rivalBonus = ghost === sessionGhost ? 1.25 : 1.0;
    const prog = Number.isFinite(curr.lapProgress) ? curr.lapProgress : 0;
    const finalSprint = prog > 0.76 ? Math.min(1, (prog - 0.76) / 0.22) : 0;
    const speedNormC = Math.min(1, curr.speed / 55);
    let liveExcite = 0;
    let liveApplause = 0;
    let crowdChant = 0;
    const liveAi = isLiveAiRace();
    const tReact = performance.now() * 0.001;
    // Standings once per frame (cached rows inside AIRaceManager): position, field size, leader
    let myPos = 0;
    let totalCars = 0;
    let leaderKey = "";
    if (netField || liveAi) {
      const sRows = netField ? netField.board.rows : aiRace.getStandings();
      totalCars = sRows.length;
      for (let si = 0; si < sRows.length; si++) {
        if (sRows[si].isPlayer) { myPos = netField && sRows[si].out ? 0 : sRows[si].pos; break; }
      }
      const r0 = sRows[0];
      if (r0 && !r0.finished && !r0.retired && !r0.inPit) leaderKey = r0.isPlayer ? "__player__" : (r0.id ?? r0.code ?? "");
      // The PA follows the leader across the line, even when the listener
      // is a lap down. The driver's own last-lap notice stays on the radio.
      if (r0 && !r0.retired && liveAi && !viewer && started && aiRace.phase === "racing") {
        if (r0.finished && !_crowdReact.flag && r0.lapsDone === aiRace.totalLaps) {
          audio.trackside.event("flag", car.position);
          _crowdReact.flag = true;
        } else if (!r0.finished && !_crowdReact.finalLap && aiRace.totalLaps > 1 && r0.lap === aiRace.totalLaps) {
          audio.trackside.event("last", car.position);
          _crowdReact.finalLap = true;
        }
      }
    }
    _crowdReact.standPos = myPos;
    _crowdReact.standTotal = totalCars;
    const racingNow = (netField ? online?.race?.phase === "live" : liveAi && aiRace.phase === "racing") && started && !viewer;
    const pitCycle = Boolean(drivingPit.state && drivingPit.state !== "track");
    const posFactor = totalCars > 1 && myPos > 0 ? 1 - (myPos - 1) / (totalCars - 1) : 0.5;
    const standingLightsNow = !viewer && started && countdownMs > 0 && !frozen && running()
      && !drill && (isLiveAiRace() || countdownTotalMs >= 2000);
    if (standingLightsNow) {
      // 5-red-lights standing-grid stadium anticipation swell (builds with each illuminated pod!)
      liveExcite = (0.14 + 0.065 * currentCountdownLit) * (0.45 + 0.55 * mainProx);
      liveApplause = 0.08 + 0.04 * currentCountdownLit;
    } else if (activeLap) {
      // Audible grandstand flyby crowd energy at racing speed
      liveExcite = bestProx * 0.34 * speedNormC;
      if ((netField || liveAi) && myPos > 0) {
        const heldPos = _crowdReact.position;
        if (!racingNow || !heldPos.value) heldPos.reset(myPos);
        // Side-by-side swaps only count once they hold; places traded around a pit stop pass without comment
        else if (heldPos.update(myPos, tReact, pitCycle) && !heldPos.quiet) {
          const was = heldPos.prev;
          if (myPos < was) {
            // Places gained: the stand you're passing erupts; taking the lead is the biggest roar
            const gained = was - myPos;
            if (myPos === 1) audio.triggerCrowdCheer?.("lead", 1.1, bestPan, car.position);
            else audio.triggerCrowdCheer?.("overtake", Math.min(1.1, 0.66 + 0.08 * gained + 0.18 * posFactor), bestPan, car.position);
            _clOvertake.pos.copy(car.position);
            _clOvertake.gained = gained;
            _clOvertake.toP1 = myPos === 1;
            crowdLife?.notify?.("overtake", _clOvertake);
          } else if (tReact >= _crowdReact.dismayAfter) {
            // Places lost: a groan, bigger when the lead or a podium slips away
            const lost = myPos - was;
            const k = Math.min(1.2, 0.42 + 0.12 * lost + (was === 1 ? 0.4 : was <= 3 ? 0.18 : 0));
            audio.triggerCrowdCheer?.("dismay", k, bestPan, car.position);
            _crowdReact.dismayAfter = tReact + 3.5;
            _clPosLost.pos.copy(car.position);
            _clPosLost.lost = lost;
            crowdLife?.notify?.("position_lost", _clPosLost);
          }
        }
        const nearRival = aiFrame?.nearestAudio?.length ? aiFrame.nearestAudio[0].dist : Infinity;
        const battleBoost = nearRival < 18 ? 0.38 * (1 - 0.45 * Math.max(0, nearRival - 6) / 12) : 0;
        const sideBySideBoost = (aiRace.spotterState?.carLeft || aiRace.spotterState?.carRight) ? 0.22 : 0;
        const podiumBoost = myPos <= 3 ? (4 - myPos) * 0.14 : 0;
        const finalLap = netField ? netField.board.player.lap >= netField.world.laps : aiRace.playerLap >= aiRace.totalLaps;
        const finalLapCrescendo = (finalLap && myPos <= 3 && (prog > 0.78 || mainProx > 0.45)) ? 0.30 : 0;
        // Base excitement follows the player's running position (the crowd backs a front-runner)
        const positionBed = 0.14 * posFactor;
        liveExcite += (battleBoost + sideBySideBoost + podiumBoost + finalLapCrescendo + positionBed) * (0.45 + 0.55 * bestProx);
        liveApplause += (battleBoost * 0.65 + sideBySideBoost * 0.55 + podiumBoost * 0.5 + finalLapCrescendo * 0.85 + positionBed * 0.6) * (0.35 + 0.65 * bestProx);
        // Leading the final lap: the stands clap and chant you home
        if (finalLap && myPos === 1 && racingNow) crowdChant = 0.5 + 0.4 * Math.max(mainProx, bestProx);
      }
      if (aheadNorm > 0) {
        const stageGain = 0.24 + 0.50 * Math.max(bestProx, finalSprint * 0.85) + 0.26 * mainProx * finalSprint;
        liveExcite += aheadNorm * stageGain * rivalBonus;
        liveApplause += aheadNorm * (0.16 + 0.52 * Math.max(bestProx, finalSprint)) * rivalBonus;
        if (!liveAi && aheadNorm > 0.6 && finalSprint > 0.4) crowdChant = Math.max(crowdChant, 0.3 * aheadNorm * (0.5 + 0.5 * mainProx));
      }
    }
    // A caution or pit stop during the pass suppresses the entire call.
    const quietLead = Boolean(!activeLap || !myPos || idle || hold || photo.active || raceReplayViewer || carGivenUp ||
      pitCycle || drivingPit.onPitAsphalt || aiYellowNow || (liveAi && (aiRace.sc?.on || aiRace.playerInPits)) ||
      after.out.solemn || after.out.cut || after.out.over || after.out.red || _crowdReact.flag);
    const change = leadChange(_crowdReact.leader, racingNow ? leaderKey : "", tReact, quietLead);
    if (change && tReact >= _crowdReact.leadCheerAfter) {
      _crowdReact.leadCheerAfter = tReact + 4;
      if (change === "rivals") {
        _clLead.playerLeads = _clLead.playerLost = false;
        crowdLife?.notify?.("lead_change", _clLead);
        audio.triggerCrowdCheer?.("overtake", 0.55, 0);
      }
      audio.trackside.event("change", car.position);
    }
    // Caution / VSC edges: the crowd gasps, murmurs while it's neutralised, then applauds the green
    const raceCaution = Boolean(liveAi && (aiRace.vsc?.active || aiRace.spotterState?.yellowAhead));
    // A leader can hold P1 all race without ever causing a lead-change event.
    // Use the nearest grandstand, the race clock and a distinct victory lap.
    const honours = liveAi && aiRace.victoryLap && aiRace.phase === "cooldown";
    if (liveAi && (racingNow || honours) && myPos === 1 && activeLap && !idle && !hold && !carGivenUp &&
        !photo.active && !raceReplayViewer && !score.serious && !after.out.solemn && !after.out.cut && !after.out.over &&
        !after.out.red && !raceCaution && !aiRace.sc?.on && !visualOffTrack && !pitCycle &&
        !drivingPit.onPitAsphalt && !aiRace.playerInPits && aiRace.raceElapsedMs > 8500) {
      const last = aiRace.playerLap >= aiRace.totalLaps;
      if (honours) {
        liveExcite += .4 * bestProx;
        liveApplause += .64 * bestProx;
      }
      if (_crowdReact.stands.visit(bestStand, bestProx, aiRace.raceElapsedMs * .001, aiRace.playerLap, honours))
        audio.triggerCrowdCheer?.("salute", honours ? 1.1 : last ? .95 : .73, bestPan, car.position);
    }
    if (raceCaution !== _crowdReact.prevCaution && (tReact - _crowdReact.cautionEdgeAt) > 2.0) {
      _crowdReact.prevCaution = raceCaution;
      _crowdReact.cautionEdgeAt = tReact;
      _clCaution.on = raceCaution;
      crowdLife?.notify?.("caution", _clCaution);
      if (racingNow) {
        if (raceCaution) {
          if (tReact >= _crowdReact.gaspAfter) audio.triggerCrowdCheer?.("gasp", 0.4, 0);
        } else {
          audio.triggerCrowdCheer?.("sector", 0.4, 0);
        }
      }
    }
    // Player runs wide near a stand at speed: a short "ooh"
    if (visualOffTrack && !_crowdReact.prevOffTrack && activeLap && curr.speed > 25 && bestProx > 0.25
      && tReact >= _crowdReact.offTrackGaspAfter && tReact >= _crowdReact.gaspAfter) {
      audio.triggerCrowdCheer?.("gasp", 0.3 + 0.25 * bestProx, bestPan, car.position);
      _crowdReact.offTrackGaspAfter = tReact + 8;
      _clNearMiss.pos.copy(car.position);
      crowdLife?.notify?.("near_miss", _clNearMiss);
    }
    // A big slide or a brushed wall in front of the crowd that ends well
    {
      const risky = activeLap && curr.speed > 25 && (Math.abs(velSlipNow) > 0.35 || Math.max(_wallProx.left, _wallProx.right) > 0.97);
      const watch = _crowdReact.nearMiss;
      if (watch.update(tReact, risky, risky && !watch.was && crowdStandProbe(car.position))) {
        _clNearMiss.pos.copy(car.position);
        crowdLife?.notify?.("near_miss", _clNearMiss);
        audio.triggerCrowdCheer?.("gasp", 0.35, bestPan, car.position);
      }
    }
    _crowdReact.prevOffTrack = Boolean(visualOffTrack);
    crowdLife?.keepQuiet?.(after.out.solemn, car.position.x, car.position.z); // flags down, nobody waves
    const hush = Math.max(crowdLife?.hush ?? 0, after.out.silent); // a bad wreck: people stop cheering, stand still and watch
    const cautionCalm = visualOffTrack || raceCaution;
    // Caution never silences the stands: they murmur, then settle (gasps/groans ride on top)
    _crowdParams.excite = cautionCalm
      ? Math.min(0.32, 0.05 * Math.min(1, bestProx * 4) + liveExcite * 0.4)
      : Math.min(1.05, liveExcite);
    _crowdParams.applause = cautionCalm ? Math.min(0.12, liveApplause * 0.25) : Math.min(0.95, liveApplause);
    _crowdParams.chant = cautionCalm ? 0 : crowdChant;
    if (hush > 0) {
      _crowdParams.excite *= 1 - hush;
      _crowdParams.applause *= 1 - hush;
      _crowdParams.chant *= 1 - hush;
    }
    _crowdParams.hush = hush;
    const thanks = after.out.solemn ? 0 : crowdLife?.applause ?? 0; // the driver has climbed out
    if (thanks > 0) _crowdParams.applause = Math.max(_crowdParams.applause, thanks);
    const glad = after.out.solemn ? 0 : crowdLife?.joy ?? 0; // and nothing is wrong with him: they cheer
    if (glad > 0.05 && !(_crowdReact.glad > 0.05)) audio.crowdRelief?.(1, bestPan, crowdLife.joyAt, glad);
    else if (thanks > 0.05 && !(_crowdReact.thanks > 0.05)) audio.crowdRelief?.(1, bestPan);
    _crowdReact.thanks = thanks; _crowdReact.glad = glad;
    _crowdParams.proximity = Math.max(bestProx, frozen && started && !carGivenUp ? 0.94 : 0.25);
    _crowdParams.pan = bestPan;
    _crowdParams.cockpit = started && !photo.active && isCockpitLike(cameraMode) ? 1 : 0;
    // True signed physical Doppler shift when screaming past packed grandstands
    _crowdParams.doppler = 1 + Math.max(-0.08, Math.min(0.08, (bestApproachV / 343) * (0.35 + 0.65 * bestProx)));
    _crowdParams.silent = !started || !!viewer || (audio.still && !frozen);
    const crowdVisual = audio.updateCrowd?.(_crowdParams, dtSec) ?? 0;
    _crowdReact.lastVisual = crowdVisual;
    const cheer = cautionCalm ? crowdVisual * 0.45 : crowdVisual;
    ambience.userData.setCrowdCheer?.(cheer + (-0.9 - cheer) * hush);
  }

  // ---- HUD
  syncMessages(now);
  if (photo.active || (!started && !config.open)) return;
  if (liveLapMs !== _lastLapMs) {
    _lastLapMs = liveLapMs;
    setText(lapTimeEl, fmtMs(liveLapMs));
  }
  const unitText = speedUnit.textContent;
  const displaySpeed = signedSpeed(curr.speed, gearNow, curr.linVel, curr.quat);
  const speedInt = Math.round(displaySpeed * (unitText === "mph" ? 2.236936 : 3.6));
  if (speedInt !== _lastSpeedInt) {
    _lastSpeedInt = speedInt;
    setText(speedEl, String(speedInt));
  }
  const sectorLabel = drill ? "T" + drill.number : crossedAt != null ? "FLAG" : "S" + Math.min(sectorCount, sectorTicks.length + 1);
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
  if (!viewer && !idle && input.brakeHelping) _brakeHelpAt = now;
  const brakeHelped = now - _brakeHelpAt < 600;
  brakingEl.classList.toggle("help-fill", brakeHelped);
  if (cue) {
    cornerCueEl.classList.toggle("brakeNow", cue.brake || brakeHelped);
    cornerCueEl.classList.toggle("turnLeft", !cue.right);
    updateCue(cueNameEl, "T" + cue.number + (cue.right ? " Right" : " Left"));
    const away = distanceLabel(Math.round(cue.distance / 5) * 5, unitText);
    if (cueDistanceEl.textContent !== away) {
      cueDistanceEl.textContent = away;
      cornerCueEl.style.setProperty("--near", `${Math.round(Math.max(0, 100 - cue.distance))}%`);
    }
    updateCue(cueActionEl, brakeHelped ? "Braking for you" : cue.brake ? "Brake" : "Apex");
    updateCue(cueSpeedEl, Math.round(cue.target * (unitText === "mph" ? 2.236936 : 3.6)) + " " + unitText);
  }
  refreshPedals(rpmNow, lastBrake, lastThrottle, curr.speed, !!(sim.wet ?? wet),
    online?.race ? null : sim, (viewer ? viewer.recording.setup : runCar)?.bias);
  const ref = !viewer && ghost && !idle ? referenceAt(ghost, curr.lapProgress) : null;
  if (refBrakeEl.hidden !== !ref) refBrakeEl.hidden = refGasEl.hidden = !ref;
  if (ref) {
    refBrakeEl.style.left = `${ref.brake * 100}%`;
    refGasEl.style.left = `${ref.throttle * 100}%`;
  }
  const bestStr = timing.best ? fmtMs(timing.best) : "—";
  if (bestValEl.textContent !== bestStr) { bestValEl.textContent = bestStr; bestValEl.parentElement.classList.remove("none"); }
  const lastStr = lastLap ? fmtMs(lastLap) : "—";
  if (lastValEl.textContent !== lastStr) { lastValEl.textContent = lastStr; lastValEl.parentElement.classList.remove("none"); }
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
  // Populate zero-alloc Tactical Minimap extras (yellowZones, pitRejoinS, drsActive) + 5 Hz Pit Rejoin predictor
  if (pitMfdOpen || (isLiveAiRace() && (pitMgr.boxRequested || pitMgr.onPitAsphalt))) {
    updatePitRejoinEstimate(now);
  }
  _minimapYellowZones.length = 0;
  if (isLiveAiRace()) {
    const totalLen = aiRace.geom.totalLen || 1000;
    if (aiRace.vsc?.active) {
      for (let s = 0; s < Math.min(sectorCount, _minimapYellowPool.length); s++) {
        const yz = _minimapYellowPool[s];
        yz.sector = s;
        _minimapYellowZones.push(yz);
      }
    } else if (aiRace.cars.length) {
      let yCnt = 0;
      for (let i = 0; i < aiRace.cars.length && yCnt < _minimapYellowPool.length; i++) {
        const rc = aiRace.cars[i];
        if (rc.retired && rc.v < 1) continue;
        if (rc.spinTimer > 0.05 || (rc.pitPhase === "track" && rc.v < 8 && aiRace.phase === "racing" && aiRace.raceElapsedMs > 4000)) {
          const yz = _minimapYellowPool[yCnt++];
          delete yz.sector;
          yz.startS = ((rc.s - 35) % totalLen + totalLen) % totalLen;
          yz.endS = ((rc.s + 35) % totalLen + totalLen) % totalLen;
          _minimapYellowZones.push(yz);
        }
      }
    }
  }
  _minimapExtras.pitRejoinS = (isLiveAiRace() && (pitMgr.boxRequested || pitMfdOpen || pitMgr.onPitAsphalt))
    ? _lastPitRejoinS
    : null;
  _minimapExtras.drsActive = Boolean(drsActive);
  _minimapExtras.progress = curr.lapProgress;
  minimap.draw(_carMinimapPos, curr.checkpoints, ghostPos, Math.atan2(forward.z, forward.x), netField?.dots ?? aiFrame?.minimapDots ?? null, _minimapExtras);

  // Virtual Safety Car (VSC) top-center delta bar
  if (vscBannerEl) {
    const vscOn = isLiveAiRace() && !viewer && !photo.active && Boolean(aiRace.vsc?.active);
    if (vscOn !== _wasVscActive) {
      _wasVscActive = vscOn;
      _vscDeltaSec = 0;
      vscBannerEl.hidden = !vscOn;
      document.body.classList.toggle("vsc-active", vscOn);
    }
    if (vscOn) {
      const targetV = aiRace.vsc.targetSpeedMps || 36;
      const spdDiff = targetV - curr.speed; // positive = safely under target (gaining +delta), negative = speeding!
      if (!idle) _vscDeltaSec = Math.max(-5, Math.min(5, _vscDeltaSec + (spdDiff / Math.max(18, targetV)) * dtSec));
      const ending = Boolean(aiRace.vsc.ending);
      const over = _vscDeltaSec < -0.05 || curr.speed > targetV + 2.5;
      const dStr = `${_vscDeltaSec >= 0 ? "+" : "−"}${Math.abs(_vscDeltaSec).toFixed(2)}s`;
      const limVal = Math.round(targetV * (unitText === "mph" ? 2.236936 : 3.6));
      const limStr = `${limVal} ${unitText.toUpperCase()}`;
      const tagStr = !aiRace.sc.on ? (ending ? "Safety car ends" : "Virtual safety car") : aiRace.sc.inLane ? "Restart at the line" : ending ? "Safety car in this lap" : "Safety car";
      const vKey = `${tagStr}|${dStr}|${limStr}|${ending ? 1 : 0}|${over ? 1 : 0}`;
      if (vKey !== _lastVscKey) {
        _lastVscKey = vKey;
        vscBannerEl.classList.toggle("ending", ending);
        vscBannerEl.classList.toggle("over", over && !ending);
        if (vscTagEl) vscTagEl.textContent = tagStr;
        if (vscDeltaEl) vscDeltaEl.textContent = dStr;
        if (vscLimitEl) vscLimitEl.textContent = limStr;
      }
    }
  }

  if (isLiveAiRace()) {
    renderRaceTower();
    renderRelativeBox(now, curr);
    drawProxRadar(now, curr);
  } else if (isQualifyingTower()) {
    renderRaceTower();
    if (relativeBoxEl && !relativeBoxEl.hidden) { relativeBoxEl.hidden = true; document.body.classList.remove("rel-open"); }
    if (netField || radarVisibleNow || _lastFlankL || _lastFlankR || _lastFlankB) {
      drawProxRadar(now, curr);
    }
  } else {
    if (relativeBoxEl && !relativeBoxEl.hidden) { relativeBoxEl.hidden = true; document.body.classList.remove("rel-open"); }
    if (netField || radarVisibleNow || _lastFlankL || _lastFlankR || _lastFlankB) {
      drawProxRadar(now, curr);
    }
  }
  if (!viewer && !drill && !frozen) {
    const effLapProg = timingProgress(curr.lapProgress, liveMiniCursor, isLiveAiRace() && aiRace.playerTotalDist < 0);
    const i = sectorTicks.length;
    const start = track.checkpoints[i - 1] ?? 0;
    const end = track.checkpoints[i] ?? track.S;
    const fraction = (effLapProg * track.S - start) / (end - start);
    const percent = Math.max(0, Math.min(100, Math.round(100 * fraction)));
    sectorEls[i]?.style.setProperty("--sectorPct", percent + "%");
    if (liveMiniCursor < totalMiniCount && miniSectorEls[liveMiniCursor]) {
      const mStart = liveMiniCursor > 0 ? miniBoundaries[liveMiniCursor - 1] : 0;
      const mEnd = miniBoundaries[liveMiniCursor];
      const mPct = Math.max(0, Math.min(100, Math.round(100 * (effLapProg - mStart) / Math.max(1e-4, mEnd - mStart))));
      miniSectorEls[liveMiniCursor].style.setProperty("--miniPct", mPct + "%");
    }
  }
  if (telemetry.visible) telemetryPanel.draw(viewer ? null : ffb, now);

  // Slipstream TOW micro-bar (visible only when drafting an AI rival)
  if (towBarEl && towFillEl) {
    const towShow = !viewer && !idle && isLiveAiRace() && draftLevelNow > 0.06;
    if (towBarEl.hidden !== !towShow) towBarEl.hidden = !towShow;
    if (towShow) {
      const pct = Math.round(Math.min(1, draftLevelNow) * 100);
      if (pct !== _lastTowPct) {
        _lastTowPct = pct;
        towFillEl.style.transform = `scaleX(${(pct * 0.01).toFixed(2)})`;
      }
    }
  }

  // Drivetrain readouts (15 discrete quantized shift LEDs + launch window + gear pop)
  if (rpmNow !== null) {
    if (!drivetrainHudOn) {
      drivetrainHudOn = true;
      gearEl.style.display = "inline";
      shiftModeEl.style.display = "inline";
      rpmBarEl.style.display = "block";
    }
    const reverse = gearNow === 0;
    const ready = !viewer && !idle && canChangeDirection(gearNow, curr.speed, lastThrottle);
    if (!viewer) input.touch.direction(reverse, ready);
    gearEl.classList.toggle("reverse", reverse);
    const gearTxt = gearLabel(gearNow);
    if (gearEl.textContent !== gearTxt) {
      const hadGear = gearEl.textContent !== "";
      gearEl.textContent = gearTxt;
      if (hadGear && !idle) gearPopUntilMs = now + 110;
    }
    gearEl.classList.toggle("pop", now < gearPopUntilMs);
    refreshRevLights(rpmNow, shiftCueRpm, manualShiftNow, gridRevNow, gridLaunchRpm);
    if (hudArcTowEl) {
      const towStep = (!viewer && !idle && isLiveAiRace() && draftLevelNow > 0.04) ? Math.round(Math.min(1, draftLevelNow) * 100) : 0;
      if (towStep !== _lastArcTow) {
        _lastArcTow = towStep;
        hudArcTowEl.style.strokeDashoffset = String(100 - towStep);
      }
    }
    if (hudArcDrsEl) {
      const drsStep = (viewer || !idle) && drsActive ? 100 : (isLiveAiRace() && aiRace.playerDrsEligible ? 40 : 0);
      if (drsStep !== _lastArcDrs) {
        _lastArcDrs = drsStep;
        hudArcDrsEl.style.strokeDashoffset = String(100 - drsStep);
      }
    }
    const mode = viewer ? "Replay" : ready ? directionHint(reverse)
      : reverse ? (curr.speed >= 1 ? "Brake first" : "Lift gas") : shiftModeLabel();
    if (shiftModeEl.textContent !== mode) shiftModeEl.textContent = mode;
  }

  // Unified Tire + Grip-Ring + Core-Temp + Brake-Heat + Aero-Damage Micro-Widget:
  // Cleanly hidden whenever TIRE FORCES telemetry panel is open (ZERO HUD overlap!).
  const pfHud = pfTel;
  raceEl.classList.toggle("cockpit", isCockpitLike(cameraMode));
  contactForcesEl.classList.toggle("onboard", isCockpitLike(cameraMode));
  const tireData = started && telemetry.visible && sim.tireLoad(0) !== null;
  if (contactForcesEl.hidden !== !tireData) contactForcesEl.hidden = !tireData;
  if (tireData) telemetryPanel.drawTires(contactForcesEl, curr, sim, sim.wet ?? wet);
  const showUnifiedTires = sim.tireTemp(0) !== null && !telemetry.visible && !viewer;
  if (showUnifiedTires) {
    if (tireTempsEl.style.display !== "block") tireTempsEl.style.display = "block";
    let tip = "Tyre numbers show tread temperature. The bars below show core temperature. Grey shows wear.\n";
    const corners = driverWheelIndices(curr);
    const isWet = !!(sim.wet ?? wet);
    const visualWetComp = isWet || lighting.wetness > 0.35;
    const compTxt = visualWetComp ? "W" : _playerActiveCompound;
    if (tireCompoundEl && compTxt !== _lastTireComp) {
      _lastTireComp = compTxt;
      tireCompoundEl.textContent = compTxt;
      tireCompoundEl.className = visualWetComp ? "tComp wet"
        : compTxt === "H" ? "tComp hard" : compTxt === "M" ? "tComp med" : "tComp dry";
    }
    // Inline front-wing / engine / rear-wing micro-damage strips on #tireTemps chassis
    if (mDmgFwEl && mDmgEngEl && mDmgRwEl) {
      const fwD = Math.max(_damageZones.front_wing_L, _damageZones.front_wing_R, _damageZones.nose_cone);
      const fwOff = ((pfHud & 4) !== 0) || ((pfHud & 3) === 3);
      const fwC = dmgCode(fwD, fwOff);
      const engC = dmgCode(_damageZones.engine, false);
      const rwC = dmgCode(_damageZones.rear_wing, (pfHud & 8) !== 0);
      const mHash = fwC | (engC << 2) | (rwC << 4);
      if (mHash !== _lastMiniDmgHash) {
        _lastMiniDmgHash = mHash;
        applyMiniDmgCls(mDmgFwEl, "mDmg mFw", fwC);
        applyMiniDmgCls(mDmgEngEl, "mDmg mEng", engC);
        applyMiniDmgCls(mDmgRwEl, "mDmg mRw", rwC);
      }
    }
    for (let i = 0; i < 4; i++) {
      const idx = corners[i];
      const el = tireEls[i];
      const detached = (pfHud & (1 << (10 + idx))) !== 0;
      const warning = rotors?.warning[idx] ?? 0;
      const celsius = detached ? null : measured?.celsius[idx];
      const disc = discEls[i];
      if (disc) {
        const label = detached ? "" : warning === 2 ? "LOCK" : celsius == null ? "" : Math.round(celsius) + "°";
        const band = celsius == null ? "" : celsius < 180 ? "cold" : celsius > 850 ? "fade" : celsius > 650 ? "hot" : "normal";
        if (disc.textContent !== label) disc.textContent = label;
        if (disc.dataset.band !== band) disc.dataset.band = band;
      }
      if (detached) {
        if (el) {
          if (_lastTireBg[i] !== "") {
            _lastTireBg[i] = "";
            el.style.background = "";
          }
          if (_lastTireState[i] !== 1) {
            _lastTireState[i] = 1;
            el.classList.add("detached");
            el.classList.remove("locked", "prelock", "grip-peak", "slip-warn");
          }
        }
        if (tireNumEls[i] && _lastTireNumTxt[i] !== "×") {
          _lastTireNumTxt[i] = "×";
          tireNumEls[i].textContent = "×";
        }
        if (tireBrkGlowEls[i] && _lastTireBrkOp[i] !== 0) {
          _lastTireBrkOp[i] = 0;
          tireBrkGlowEls[i].style.opacity = "0";
        }
        tip += `${TIRE_LABELS[i]} OFF\n`;
      } else {
        const t = sim.tireTemp(idx);
        const tCore = sim.tireCore?.(idx) ?? t;
        const locked = warning === 2;
        const prelock = warning === 1;
        const util = !idle && curr.speed > 5 ? _audioTireUtil[idx] : 0;
        const gripPeak = !locked && !prelock && util >= 0.88 && util <= 1.04;
        const slipWarn = !locked && util > 1.06;
        const stMask = (locked ? 2 : 0) | (prelock ? 4 : 0) | (gripPeak ? 8 : 0) | (slipWarn ? 16 : 0);
        if (el) {
          const worn = Math.round(sim.tireWear(idx) * 25) * 4; // the grey part is the tread that is gone
          const bg = worn ? `linear-gradient(0deg, ${tireColor(t)} ${100 - worn}%, #8995a6 0)` : tireColor(t);
          if (bg !== _lastTireBg[i]) {
            _lastTireBg[i] = bg;
            el.style.background = bg;
          }
          if (stMask !== _lastTireState[i]) {
            _lastTireState[i] = stMask;
            el.classList.remove("detached");
            el.classList.toggle("locked", locked);
            el.classList.toggle("prelock", prelock);
            el.classList.toggle("grip-peak", gripPeak);
            el.classList.toggle("slip-warn", slipWarn);
          }
        }
        if (tireRingEls[i]) {
          const uDeg = Math.round(Math.max(0, Math.min(1, util / 1.12)) * 36) * 10;
          const uCol = locked || util > 1.05 ? "#ff3b2e" : util > 0.90 ? "#38e8ff" : util > 0.65 ? "#ffb32c" : "#34e082";
          if (uDeg !== _lastTireUtilDeg[i]) {
            _lastTireUtilDeg[i] = uDeg;
            tireRingEls[i].style.setProperty("--utilDeg", `${uDeg}deg`);
          }
          if (uCol !== _lastTireUtilCol[i]) {
            _lastTireUtilCol[i] = uCol;
            tireRingEls[i].style.setProperty("--utilCol", uCol);
          }
        }
        if (tireCoreEls[i]) {
          const cBg = tireColor(tCore);
          if (cBg !== _lastTireCoreBg[i]) {
            _lastTireCoreBg[i] = cBg;
            tireCoreEls[i].style.background = cBg;
          }
        }
        const tStr = String(Math.round(t));
        if (tireNumEls[i] && _lastTireNumTxt[i] !== tStr) {
          _lastTireNumTxt[i] = tStr;
          setText(tireNumEls[i], tStr);
        }
        if (tireBrkGlowEls[i]) {
          // Live Bug #3 fix: index liveBrakeHeat by kernel wheel idx (not driver loop index i)!
          const bh = liveBrakeHeat ? Math.max(0, Math.min(1, ((liveBrakeHeat[idx] ?? 0) - 0.18) / 0.72)) : 0;
          const bStep = Math.round(bh * 20);
          if (bStep !== _lastTireBrkOp[i]) {
            _lastTireBrkOp[i] = bStep;
            tireBrkGlowEls[i].style.opacity = (bStep * 0.05).toFixed(2);
          }
        }
        const worn = Math.round(sim.tireWear(idx) * 100);
        if (celsius != null) tip += `${TIRE_LABELS[i]} brake ${Math.round(celsius)}°C · `;
        tip += `${TIRE_LABELS[i]} ${Math.round(t)}°C (core ${Math.round(tCore)}°C)${worn ? `, ${worn}% worn` : ""}\n`;
      }
    }
    const nextTip = tip.trimEnd();
    if (tireTempsEl.title !== nextTip) tireTempsEl.title = nextTip;
  } else if (tireTempsEl.style.display !== "none") {
    tireTempsEl.style.display = "none";
  }

  // Crash damage (ABI 1.3 + 1.6 all 10 zones + diffuser + detached parts).
  // Progressive disclosure: stay hidden during pristine driving or trivial rubs (< 6% and no warn/crit/off zones).
  const dmg = sim.damage(0);
  if (dmg !== null) {
    const z0 = sim.zoneDamage?.(0) ?? dmg, z1 = sim.zoneDamage?.(1) ?? 0, z2 = sim.zoneDamage?.(2) ?? 0;
    const z3 = sim.zoneDamage?.(3) ?? 0, z4 = sim.zoneDamage?.(4) ?? 0, z5 = sim.zoneDamage?.(5) ?? 0;
    const z6 = sim.zoneDamage?.(6) ?? 0, z7 = sim.zoneDamage?.(7) ?? 0, z8 = sim.zoneDamage?.(8) ?? 0, z9 = sim.zoneDamage?.(9) ?? 0;
    const w0 = sim.wheelDamage?.(0) ?? 0, w1 = sim.wheelDamage?.(1) ?? 0;
    const w2 = sim.wheelDamage?.(2) ?? 0, w3 = sim.wheelDamage?.(3) ?? 0;
    const eng = sim.engineDamage?.() ?? 0;
    const maxZone = Math.max(z0, z1, z2, z3, z4, z5, z6, z7, z8, z9, w0, w1, w2, w3, eng);
    if (dmg >= 0.06 || maxZone >= 0.25 || pfHud !== 0) {
      const pct = Math.round(dmg * 100);
      if (damageDiagramEl && dmgSvgEls) {
        if (damageEl.style.display !== "none") {
          damageEl.style.display = "none";
          damageEl.textContent = "";
        }
        if (damageDiagramEl.hidden) damageDiagramEl.hidden = false;
        const noseOff = (pfHud & 4) !== 0;
        const cFwl = dmgCode(z1, ((pfHud & 1) !== 0) || noseOff);
        const cFwr = dmgCode(z2, ((pfHud & 2) !== 0) || noseOff);
        const cNose = dmgCode(z0, noseOff), cRw = dmgCode(z7, (pfHud & 8) !== 0);
        const cSpl = dmgCode(z3, (pfHud & 16) !== 0), cSpr = dmgCode(z4, (pfHud & 32) !== 0);
        const cRql = dmgCode(z5, false), cRqr = dmgCode(z6, false);
        const cTub = dmgCode(z9, false), cEng = dmgCode(Math.max(z7, eng), (pfHud & 256) !== 0);
        const cDiff = dmgCode(z8, (pfHud & 512) !== 0);
        const cWfr = dmgCode(w0, (pfHud & 1024) !== 0), cWfl = dmgCode(w1, (pfHud & 2048) !== 0);
        const cWrr = dmgCode(w2, (pfHud & 4096) !== 0), cWrl = dmgCode(w3, (pfHud & 8192) !== 0);
        const dmgHash = cFwl | (cFwr << 2) | (cNose << 4) | (cRw << 6)
          | (cSpl << 8) | (cSpr << 10) | (cRql << 12) | (cRqr << 14)
          | (cTub << 16) | (cEng << 18) | (cDiff << 20)
          | (cWfl << 22) | (cWfr << 24) | (cWrl << 26) | (cWrr << 28);
        if (pct !== _lastDmgPct) {
          _lastDmgPct = pct;
          if (dmgDiagramPctEl) dmgDiagramPctEl.textContent = `${pct}%`;
        }
        if (dmgHash !== _lastDmgHash) {
          _lastDmgHash = dmgHash;
          setDmgSvgCls(dmgSvgEls.fwl, cFwl); setDmgSvgCls(dmgSvgEls.fwr, cFwr);
          setDmgSvgCls(dmgSvgEls.nose, cNose); setDmgSvgCls(dmgSvgEls.rw, cRw);
          setDmgSvgCls(dmgSvgEls.spl, cSpl); setDmgSvgCls(dmgSvgEls.spr, cSpr);
          setDmgSvgCls(dmgSvgEls.rql, cRql); setDmgSvgCls(dmgSvgEls.rqr, cRqr);
          setDmgSvgCls(dmgSvgEls.tub, cTub); setDmgSvgCls(dmgSvgEls.eng, cEng);
          setDmgSvgCls(dmgSvgEls.diff, cDiff);
          setDmgSvgCls(dmgSvgEls.wfl, cWfl); setDmgSvgCls(dmgSvgEls.wfr, cWfr);
          setDmgSvgCls(dmgSvgEls.wrl, cWrl); setDmgSvgCls(dmgSvgEls.wrr, cWrr);
        }
      } else {
        if (damageEl.style.display !== "block") damageEl.style.display = "block";
        const steerPct = Math.round((sim.damage(1) ?? 0) * 100);
        if (pct !== _lastDmgPct) {
          _lastDmgPct = pct;
          damageEl.textContent = `Damage ${pct}%`;
          damageEl.style.color = dmg > 0.5 ? "var(--bad)" : "var(--muted)";
        }
        if (steerPct !== _lastSteerDmgPct) {
          _lastSteerDmgPct = steerPct;
          damageEl.title = `steer −${steerPct}%`;
        }
      }
    } else {
      if (damageEl.style.display !== "none") {
        damageEl.style.display = "none";
        damageEl.textContent = "";
      }
      if (damageDiagramEl && !damageDiagramEl.hidden) damageDiagramEl.hidden = true;
      _lastDmgHash = -1;
      _lastDmgPct = -1;
      _lastSteerDmgPct = -1;
    }
  }

  // Live delta vs ghost (Time Trial) OR crisp 1-line Battle / Gap Pill (AI Race, <= 2.5 s)
  if (!viewer && isLiveAiRace()) {
    let battleTxt = "";
    let battleCls = "";
    const racing = started && !frozen && countdownMs <= 0 && aiRace.phase === "racing";
    const look = !racing || now - _lastGapMs >= 200; // five times a second: nobody reads faster
    if (racing && look) {
      _lastGapMs = now;
      const near = gapPill.pick(aiRace.getStandings(), now);
      if (near) {
        battleTxt = `${near.ahead ? "▲" : "▼"} P${near.row.pos} ${near.row.code} ${near.ahead ? "−" : "+"}${near.gap.toFixed(1)} s`;
        battleCls = near.ahead ? "battle-ahead" : "battle-behind";
      }
    } else if (!racing) gapPill.reset();
    const battleKey = look ? `${battleCls}|${battleTxt}` : _lastBattleKey;
    if (battleKey !== _lastBattleKey) {
      _lastBattleKey = battleKey;
      comparisonEl?.classList.toggle("battle-pill", Boolean(battleTxt));
      deltaEl.textContent = battleTxt;
      deltaEl.className = battleCls;
      if (deltaTrendEl && deltaTrendEl.textContent) deltaTrendEl.textContent = "";
      if (deltaBarEl.style.display !== "none") deltaBarEl.style.display = "none";
      if ($("deltaLabel").textContent) $("deltaLabel").textContent = "";
      if (deltaPredEl && deltaPredEl.textContent) deltaPredEl.textContent = "";
    }
  } else if (hasLiveDelta) {
    comparisonEl?.classList.remove("battle-pill");
    const d = liveDeltaSec;
    if (hasPrevDelta && dtSec > 0.001) {
      const rawRate = Math.max(-2, Math.min(2, (d - prevDeltaSec) / dtSec));
      deltaRate += (rawRate - deltaRate) * (1 - Math.exp(-6.5 * dtSec));
    } else {
      deltaRate = 0;
      hasPrevDelta = true;
    }
    prevDeltaSec = d;
    // Schmitt hysteresis (0.05 on / 0.025 off) keeps the trend arrow crisp without chatter
    if (deltaTrendState === -1) {
      if (deltaRate > 0.05) deltaTrendState = 1;
      else if (deltaRate > -0.025) deltaTrendState = 0;
    } else if (deltaTrendState === 1) {
      if (deltaRate < -0.05) deltaTrendState = -1;
      else if (deltaRate < 0.025) deltaTrendState = 0;
    } else {
      if (deltaRate < -0.05) deltaTrendState = -1;
      else if (deltaRate > 0.05) deltaTrendState = 1;
    }
    const gaining = deltaTrendState === -1;
    const losing = deltaTrendState === 1;
    const cls = d >= 0 ? "behind" : ghost === sessionGhost ? "ahead-session" : "ahead-pb";
    deltaEl.textContent = `${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(2)}`;
    deltaEl.className = cls;
    if (deltaTrendEl) deltaTrendEl.textContent = gaining ? "▲" : losing ? "▼" : "";
    deltaRowEl?.classList.toggle("gaining", gaining);
    deltaRowEl?.classList.toggle("losing", losing);
    deltaBarFillEl.classList.toggle("gaining", gaining);
    deltaBarFillEl.classList.toggle("losing", losing);
    deltaBarEl.style.display = "block";
    // Non-linear hyperbolic sensitivity: ultra-readable ±0.05..±0.40s precision, soft saturation past ±1.5s
    const frac = Math.tanh(Math.abs(d) / 0.55) * 0.5;
    if (d < 0) {
      deltaBarFillEl.style.transform = `translateX(${((0.5 - frac) * 100).toFixed(2)}%) scaleX(${frac.toFixed(4)})`;
      deltaBarFillEl.style.background = ghost === sessionGhost ? "var(--delta-session)" : "var(--delta-pb)";
    } else {
      deltaBarFillEl.style.transform = `translateX(50%) scaleX(${frac.toFixed(4)})`;
      deltaBarFillEl.style.background = "var(--delta-off)";
    }
    if (deltaPredEl) {
      if (ghost?.lapTicks > 0 && curr.lapProgress > 0.08 && !drill) {
        const estMs = Math.max(1000, Math.round(ghost.lapTicks * DT_MS + d * 1000));
        deltaPredEl.textContent = `Expected ${fmtMs(estMs)}`;
      } else if (deltaPredEl.textContent) {
        deltaPredEl.textContent = "";
      }
    }
  } else if (!viewer && ghost && idle && deltaTrendEl) {
    hasPrevDelta = false;
    deltaRate = 0;
    deltaTrendState = 0;
    if (deltaTrendEl.textContent) deltaTrendEl.textContent = "";
    deltaRowEl?.classList.remove("gaining", "losing");
    deltaBarFillEl.classList.remove("gaining", "losing");
  }

  if (!viewer && !isLiveAiRace() && ghost && !frozen && curr.lapProgress <= 0.01) {
    hasPrevDelta = false;
    deltaRate = 0;
    deltaTrendState = 0;
    if (deltaEl.textContent) deltaEl.textContent = "";
    if (deltaTrendEl && deltaTrendEl.textContent) deltaTrendEl.textContent = "";
    deltaRowEl?.classList.remove("gaining", "losing");
    deltaBarFillEl.classList.remove("gaining", "losing");
    if (deltaBarEl.style.display !== "none") deltaBarEl.style.display = "none";
    if (deltaPredEl && deltaPredEl.textContent) deltaPredEl.textContent = "";
  }

  const lockNow = !viewer && !idle && !!(rotors ? rotors.fullLockMask : telemetry.fullLock);
  const easeNow = !viewer && !idle && !!(rotors ? rotors.easeMask : telemetry.lockup);
  const drsHudOn = (viewer || !idle) && drsActive;
  const shiftHudOn = !idle && !gridRevNow && rpmNow !== null && rpmNow >= shiftCueRpm;
  hudEl?.classList.toggle("drs-on", drsHudOn);
  hudEl?.classList.toggle("shift-now", shiftHudOn);
  hudEl?.classList.toggle("lock-warn", easeNow);
  brakingEl?.classList.toggle("lock-fill", easeNow);
  flagDrsEl?.classList.toggle("on", drsHudOn);
  if (flagErsEl) {
    const showErs = !viewer && started;
    if (flagErsEl.hidden !== !showErs) flagErsEl.hidden = !showErs;
    if (showErs) {
      const socPct = Math.round(_ersSoc * 100);
      const pushing = _ersMode === "OTS";
      const verb = pushing ? "Deploy" : _ersMode === "HARV" ? "Harvest" : "Battery";
      const word = _ersUserMode === "OVERTAKE" ? "Attack" : _ersUserMode === "HARVEST" ? "Save" : verb;
      const cls = "aflag on flow " + (pushing ? "ers-ots" : _ersMode === "HARV" ? "ers-harv" : "ers-bal");
      const power = Math.round(Math.abs(flow) * 350);
      const eKey = `${word}|${socPct}|${cls}|${power}`;
      if (eKey !== _lastErsBadgeKey) {
        _lastErsBadgeKey = eKey;
        flagErsEl.textContent = `${word} ${socPct}%`;
        flagErsEl.title = `Battery ${socPct}%. ${verb} ${power} kW. Green to the left recovers energy. Purple to the right drives the car.`;
        flagErsEl.style.setProperty("--power", (power / 350 * 44).toFixed(1) + "%");
        flagErsEl.className = cls;
      }
    }
  }
  flagFineEl.classList.toggle("on", !viewer && !idle && input.kFine);
  brakeBadge(easeNow, lockNow ? "Lock" : "Ease");
  flagClipEl?.classList.toggle("on", !viewer && !idle && ffbClipHoldSec > 0.12);
  // Live keyboard + controller assist intervention badges (TC / ABS / STAB)
  flagTcEl?.classList.toggle("on", tcActiveNow);
  flagAbsEl?.classList.toggle("on", absActiveNow);
  flagStabEl?.classList.toggle("on", stabActiveNow);

  if (config.open) {
    const raw = input.sample(dtMs / 1000, null);
    ffbPeakEl.value = ffb?.activeSec ? ffb.peakNm.toFixed(1) + " N·m" : "—";
    ffbClipEl.value = ffb?.activeSec ? (100 * ffb.saturatedSec / ffb.activeSec).toFixed(1) + "%" : "—";
    mSteerEl.value = -raw.steer; // -1 left .. +1 right visually on HTML meter
    const angle = Math.round(rimDeg(raw.steer, input.rimActive ? "wheel" : null, wheelLockDeg(input.steerSettings)));
    rimAngleEl.value = Math.abs(angle) + "°" + (angle > 0 ? " L" : angle < 0 ? " R" : "");
    brakePctEl.value = Math.round(100 * raw.brake) + "%";
    updateBrakePreview(input.steerSettings, input.setupBrake);
    mThrottleEl.value = raw.throttle;
    mBrakeEl.value = raw.brake;
    mHandbrakeEl.value = raw.handbrake ? 1 : 0;
    const pads = input.gamepads();
    gpNameEl.textContent = pads.length
      ? pads.map((p) => p.id.split("(")[0].trim().slice(0, 34)).join("  ·  ") + `  ·  ${input.describeDevice(pads)}`
      : "Nothing found yet. Move the wheel or press a button.";
    const diag = hidDiagnostics();
    if (diag) hidDiagEl.textContent = diag;
    const wheelKeys = input.cal ? input.bindingSummary() : "";
    if (bindingsEl.textContent !== wheelKeys) bindingsEl.textContent = wheelKeys;
  }
}

/**
 * three.js keeps the handles of everything it has sent to the card that is gone, and would hand them to the new one as soon as something is
 * thrown away: an error each time. While the graphics are away throwing away costs nothing, and all that is still in use is sent again.
 */
function forgetUploads() {
  const seen = new Set();
  const drop = (x) => { if (x?.dispose && !seen.has(x)) { seen.add(x); x.dispose(); } };
  scene.traverse((o) => {
    if (o.geometry) { drop(o.geometry); if (o.isInstancedMesh) o.dispatchEvent({ type: "dispose" }); drop(o.skeleton?.boneTexture); }
    for (const m of [].concat(o.material ?? [])) {
      if (seen.has(m)) continue;
      for (const value of Object.values(m)) if (value?.isTexture && !value.isRenderTargetTexture) drop(value);
      drop(m);
    }
  });
}
let warmed = false, goneWhileBuilding = false; // warmed: all shaders are there and everything has been drawn once
/** For ?report, and for whoever sees no picture at all: what the graphics card is and what it would not do. */
function graphicsReport(seen) {
  const gl = renderer.getContext(), ask = (k) => gl.getParameter(gl[k]), no = refused(gl, renderer.info.programs), text = [
    `Picture: ${seen} (${postFx.way ?? "full"}, ${pictureQuality()}, effects ${postFx.enabled ? "on" : "off"})`, graphicsCard,
    `Canvas ${gl.drawingBufferWidth} x ${gl.drawingBufferHeight}, error ${gl.getError()}, lost ${gl.isContextLost()}`,
    `Units ${ask("MAX_TEXTURE_IMAGE_UNITS")}/${ask("MAX_COMBINED_TEXTURE_IMAGE_UNITS")}, varyings ${ask("MAX_VARYING_VECTORS")}, uniforms ${ask("MAX_VERTEX_UNIFORM_VECTORS")}/${ask("MAX_FRAGMENT_UNIFORM_VECTORS")}, samples ${ask("MAX_SAMPLES")}`,
    `Shaders ${renderer.info.programs?.length ?? 0}, refused ${no.length}`, ...no, String(sttrFault ?? "")].join("\n");
  const box = $("graphicsReport") ?? document.body.appendChild(Object.assign(document.createElement("pre"), { id: "graphicsReport", title: "Tap to close" }));
  box.textContent = "Tap here to close\n" + text;
  box.onclick = () => box.remove();
  return text;
}
/** A material whose shader the driver refuses leaves a hole in the world. A simple one takes its place. Gives back how many. */
function fillHoles() {
  const gl = renderer.getContext(), known = new Map();
  let holes = 0;
  const own = (m) => {
    if (known.has(m)) return known.get(m);
    const program = m.isMeshStandardMaterial && renderer.properties.get(m).currentProgram?.program;
    let use = m;
    if (program && !gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const { color, map, alphaMap, alphaTest, transparent, opacity, side, depthWrite, vertexColors, emissive, emissiveMap, emissiveIntensity } = m;
      use = new THREE.MeshLambertMaterial({ name: `${m.name || m.type}, simple`, color, map, alphaMap, alphaTest, transparent, opacity, side, depthWrite, vertexColors, emissive, emissiveMap, emissiveIntensity });
      holes++;
    }
    known.set(m, use);
    return use;
  };
  scene.traverse((o) => { if (o.material) o.material = Array.isArray(o.material) ? o.material.map(own) : own(o.material); });
  return holes;
}
/** Draws, and looks whether anything has reached the screen. If not, the next plainer way of drawing is built and tried. */
async function seePicture(part) {
  const began = postFx.way;
  let seen = "unknown";
  for (;;) {
    renderFrame(performance.now());
    renderFrame(performance.now());
    seen = pictureArrives(renderer.getContext());
    if (seen !== "empty" && seen !== "black") break;
    const next = plainer(postFx.way ?? "full");
    console.warn(`[picture] ${seen} with "${postFx.way}" on ${graphicsCard}`, refused(renderer.getContext(), renderer.info.programs).slice(0, 4));
    if (!next) break;
    setStatus("Trying a simpler picture…");
    postFx.setWay(next);
    await buildShaders(undefined, undefined, part).catch(() => {});
  }
  if ((handheld() || postFx.way !== "full") && !renderer.getContext().isContextLost() && fillHoles()) {
    await buildShaders(undefined, undefined, part).catch(() => {});
    renderFrame(performance.now());
  }
  if (seen === "ok" && postFx.way !== began) { keepWay(pictureStore, graphicsCard, postFx.way); graphics.reset(); }
  if (asked.has("report") || seen === "empty") graphicsReport(seen);
}
const graphicsGone = (event) => {
  event?.preventDefault();
  graphicsLost = true;
  if (online?.race && online.race.phase !== "done") online.race.fail("Graphics lost. Race void.");
  letLostObjectsGo(renderer.getContext());
  forgetUploads();
  $("drive").disabled = $("resume").disabled = $("again").disabled = true;
  ffb?.neutral();
  input.releaseControls();
  if (viewer) viewer.recording.tape.playing = false;
  else if (started && !frozen && !preparing) showMenu("Paused", "Waiting for graphics to recover.");
  $("graphicsLost").hidden = false;
  audio.sleep(); // nothing steers the sounds while no frame is drawn
  if (!warmed && !document.hidden) goneWhileBuilding = true;
  setTimeout(() => {
    if (!graphicsLost) return;
    $("graphicsLost").textContent = "The graphics did not come back. Tap to load the game again.";
    $("graphicsLost").onclick = () => location.reload();
  }, 12000);
};
const graphicsBack = () => {
  countBothStages();
  if (goneWhileBuilding) { // the driver gave up over the shaders: ask it for less
    goneWhileBuilding = false;
    const next = plainer(postFx.way ?? "full");
    if (next) postFx.setWay(next);
  }
  lighting.restoreContext();
  postFx.restoreContext();
  trackGroup.userData.restoreContext?.();
  car.userData.restoreContext?.();
  // Three.js r170 onRenderTargetDispose closures still invoke gl.delete* with
  // pre-loss handles when old targets are disposed during restoreContext();
  // drain those stale-handle errors before live rendering resumes so any real
  // post-restore WebGL error remains observable via gl.getError().
  const gl = renderer.getContext();
  if (gl && !gl.isContextLost()) {
    for (let i = 0; i < 64 && gl.getError() !== gl.NO_ERROR; i++);
  }
  if (!warmed) shadersMissing = true;
  resize();
  graphics.reset();
  snapCamera = snapLens = true;
  last = performance.now();
  graphicsLost = false;
  $("drive").disabled = $("resume").disabled = $("again").disabled = false;
  $("graphicsLost").hidden = true;
  if (!document.hidden) audio.resume();
  if (menu.open && !frozen) $("response").textContent = "Graphics restored. Resume when ready.";
  else setStatus("Graphics restored");
};
renderer.domElement.addEventListener("webglcontextlost", graphicsGone);
renderer.domElement.addEventListener("webglcontextrestored", graphicsBack);
if (lostEarly) { graphicsGone(); if (!renderer.getContext().isContextLost()) graphicsBack(); }

await loading("shaders", "Preparing the picture…");
// BEFORE the shaders are built: what this camera sees is built first.
poseForWarmUp();

// Comprehensive GPU pre-warm: temporarily expose every initially-hidden VFX/LOD/car/verge
// mesh (including BOTH near & far LOD levels, Turn-1 indexed loops, wet planar reflection,
// dummy reference line, motion blur & wet cockpit visor passes) and drain the GPU pipeline
// synchronously once at boot BEFORE dismissing #splash (eliminates Run-1 & Turn-1 stalls!).
const looked = new WeakSet();
/** On the practice page: says which shader has a mistake. */
function lookForMistakes(gl) {
  for (const p of renderer.info.programs) {
    if (looked.has(p.program)) continue;
    looked.add(p.program);
    if (!gl.getProgramParameter(p.program, gl.LINK_STATUS)) console.error(`Shader of ${p.name || p.type}:`, gl.getProgramInfoLog(p.program), gl.getShaderInfoLog(p.vertexShader), gl.getShaderInfoLog(p.fragmentShader));
    else { const n = texturesOf(gl, p.program, gl.getShaderSource(p.fragmentShader)); if (n > MOST_TEXTURES) console.error(`Shader of ${p.name || p.type} reads ${n} pictures, some telephones take ${MOST_TEXTURES}`); }
  }
}
/** Hands the shaders to the driver a few per frame, then waits until it has built them all. The page stays alive. */
let shadersMissing = false; // the graphics were lost while loading, or the warm-up failed
async function buildShaders(roots, post = postFxEnabled && postFx.enabled, part = "", tell = (share) => loadMeter.progress(share)) {
  const gl = renderer.getContext(), asking = lighting.queuePrograms?.(camera, roots, !post, part), until = performance.now() + 180000;
  const programs = () => renderer.info.programs; // a new list after the graphics were lost
  // Some browsers do not say when a program is ready, only wait until it is: ask that of a few at a time
  const telling = renderer.extensions.has("KHR_parallel_shader_compile");
  // The initial desktop batches can overlap when the driver reports completion.
  // Keep the GPU fences on mobile, on synchronous drivers and for later rebuilds.
  const overlap = telling && !handheld() && !roots && (part === "first" || part === "rest");
  let waitedFor = 0;
  const count = () => {
    const all = programs();
    if (telling) { // they become ready about in the order they were asked for, and each question to the driver takes its time
      let n = 0, open = 0;
      for (const p of all) if (open < 5) p.isReady() ? n++ : open++;
      return n;
    }
    for (const t = performance.now(); waitedFor < all.length && performance.now() - t < 12;) gl.getProgramParameter(all[waitedFor++].program, gl.LINK_STATUS);
    return Math.min(waitedFor, all.length);
  };
  while (asking && !asking.next().done) {
    if (telling) tell(0.9 * count() / Math.max(programs().length, part === "first" ? 150 : 250));
    if (document.hidden) continue; // nobody is watching, and pauses are long in the background
    if (overlap) {
      gl.flush();
      await new Promise((resolve) => setTimeout(resolve, 4));
      continue;
    }
    // Not before the driver has read this batch: it does so on the thread that also shows the page
    const read = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), late = performance.now() + 500;
    gl.flush();
    do await new Promise((r) => setTimeout(r, 4)); while (read && performance.now() < late && gl.getSyncParameter(read, gl.SYNC_STATUS) !== gl.SIGNALED);
    gl.deleteSync(read);
  }
  if (post) postFx.queuePrograms?.();
  const uploads = overlap && part === "first" ? pendingPictures() : null;
  if (part !== "first") {
    const target = renderer.getRenderTarget();
    renderer.setRenderTarget(null);
    renderer.compile(_vmScene, _vmCam); // the mirror above the picture, which can be switched on at any time
    renderer.setRenderTarget(target);
  }
  for (;;) {
    const ready = count(), all = programs().length;
    if (ready >= all || performance.now() > until) return practice && lookForMistakes(gl);
    if (part !== "rest") setStatus(`Preparing the picture: ${ready} of ${all}`);
    tell(ready / all);
    // A texture upload can itself take longer than the slice. Check the clock
    // between images. Anything left when the shaders finish uses the normal draw.
    if (uploads && !graphicsLost && !document.hidden) {
      for (const start = performance.now(); performance.now() - start < 10;) {
        const next = uploads.next();
        if (next.done) break;
        renderer.initTexture(next.value);
      }
    }
    await new Promise((r) => setTimeout(r, telling ? 60 : 4));
  }
}
/** The other cars of a race are built one at a time while the start screen is up, so that the first race starts at once. */
function buildFleetWhenIdle() {
  const later = (f, ms) => setTimeout(() => (globalThis.requestIdleCallback ? requestIdleCallback(f, { timeout: 2000 }) : f()), ms);
  const step = () => {
    if (started || document.hidden || graphicsLost || config.open || menu.open || preparing || viewer || warming) return void later(step, 1500);
    const mesh = aiRace.addFleetCar();
    if (!mesh) return;
    lighting.registerProbeReceivers?.(mesh);
    // Drawn once below the road, where nobody sees it: the first drawing is what sends its pictures and corners to the graphics card
    mesh.position.set(car.position.x, car.position.y - 6, car.position.z);
    const tag = mesh.userData.tagSprite;
    if (tag) tag.visible = false; // a name shows through the ground
    mesh.visible = true;
    setTimeout(() => {
      if (tag) tag.visible = true;
      if (!aiRace.cars.some((c) => c.mesh === mesh)) mesh.visible = false;
      later(step, 120);
    }, 140);
  };
  if (pictureQuality() !== "low") later(step, 800);
}
/** The same image can serve many materials. Collect only pending uploads, once per texture. */
function pendingPictures() {
  const all = new Set(), known = renderer.properties;
  const look = (v) => { if (v?.isTexture && v.image && v.image.complete !== false && !v.isRenderTargetTexture && !v.isVideoTexture && v.version > 0 && known.get(v).__version !== v.version) all.add(v); };
  scene.traverse((o) => {
    for (const m of o.material ? [o.material].flat() : []) {
      for (const k in m) look(m[k]);
      const own = known.get(m).uniforms;
      for (const k in own) { const v = own[k]?.value; if (Array.isArray(v)) v.forEach(look); else look(v); }
    }
  });
  return all.values();
}
/** Keep sending pictures while the player reads the start screen. */
function sendPicturesWhenIdle() {
  const list = pendingPictures(), step = () => {
    if (warmth || graphicsLost) return;
    if (!document.hidden && !config.open && !menu.open) for (const t0 = performance.now(); performance.now() - t0 < 6;) {
      const { value, done } = list.next();
      if (done) return;
      renderer.initTexture(value);
    }
    setTimeout(step, 40);
  };
  step();
}
/** One corner of a reference line, so that its shader is there before the first ghost lap is. */
const lineSpeck = new THREE.Mesh(new THREE.BufferGeometry(), referenceLineMaterial());
lineSpeck.geometry.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0.02, 0, 0, 0, 0.02, 0], 3));
lineSpeck.geometry.setAttribute("color", new THREE.Float32BufferAttribute([0.31, 1, 0.92, 0.31, 1, 0.92, 0.31, 1, 0.92], 3));
lineSpeck.visible = lineSpeck.frustumCulled = false;
let sttrFault = null;
// The start screen comes as soon as its own shaders are there. The others are built behind it, and before the first drive everything
// is drawn once behind the loading picture, so that nothing stutters later. Whoever is quicker than that sees the bar once more.
let warming = false, warmth = null, restBuilt = null, restShare = 0;
function buildRest() {
  return restBuilt ??= (async () => {
    // One rival car, so that the first race need not stop for its shaders
    aiRace.ensureFleetPool(undefined, 1);
    for (const m of aiRace._meshPool.values()) lighting.registerProbeReceivers?.(m);
    try { nearStage.current?.prewarm(renderer); } catch (error) { console.warn("[people-near]", error); }
    rescue?._dress(); // the driver who climbs out of a wreck brings materials of his own
    lighting.pinBackground();
    scene.add(lineSpeck);
    const nothing = new THREE.Scene();
    car.userData.renderMirrors?.(renderer, nothing, 0, true, 0); // the glass that shows what is behind the car is there only from the cockpit
    const built = buildShaders(undefined, undefined, "rest", (share) => {
      restShare = Math.max(restShare, share);
      if (warmth) loadMeter.cover(0.04 + 0.7 * restShare);
    });
    car.userData.renderMirrors?.(renderer, nothing, 0, false, 0); // now it is noted, and the start screen need not wait for it
    await built;
  })().catch((err) => { sttrFault ??= err; });
}
/** Resolves when nothing is left to prepare. The caller goes on from where the player clicked. */
function warmUp() {
  return warmth ??= (async () => {
    document.body.classList.add("loading");
    loadMeter.cover(0);
    setStatus("Warming up the circuit…");
    warming = true; // the picture stands still while everything that is hidden is drawn once
    const dashboard = rehearseDashboard();
    await buildRest();
    while (graphicsLost) await new Promise((r) => setTimeout(r, 100));
    await prewarmScene();
    await dashboard;
    while (graphicsLost) await new Promise((r) => setTimeout(r, 100));
    if (shadersMissing) {
      shadersMissing = false;
      await buildShaders(undefined, undefined, "rest").catch(() => {});
    }
    car.userData.setHaloCockpitMode?.(haloMode);
    snapCamera = snapLens = true;
    warmed = true;
    warming = false;
    loadMeter.cover(1, 80);
    await seePicture("rest");
    document.body.classList.remove("loading");
    setStatus("");
  })();
}
/** Before every first start. False if the player has gone to another window meanwhile: then the start screen waits for the next click. */
async function readyToStart() {
  if (warmed) return true;
  await warmUp();
  return !document.hidden && document.hasFocus();
}
/** The start grid as the chase camera sees it, facing +X down the straight towards turn 1. */
function poseForWarmUp() {
  poseGroup(car, prev, curr, 0);
  poseWheels(prev, curr, 0, sim);
  _camFwd.set(0, 0, 1).applyQuaternion(car.quaternion);
  if (_camFwd.lengthSq() < 1e-6) _camFwd.set(1, 0, 0);
  else _camFwd.normalize();
  camera.position.copy(car.position).addScaledVector(_camFwd, -6.38).addScaledVector(_worldUp, 2.18);
  _camB.copy(car.position).addScaledVector(_camFwd, 1.35);
  _camB.y += 0.98;
  camera.up.copy(_worldUp);
  camera.lookAt(_camB);
  camera.updateMatrixWorld(true);
}
/** What the start screen shows. A frame without drawing first: it puts everything in place, and so decides which programs are asked for. */
async function buildFirst() {
  try {
    lighting.holdProbe = justLooking = true; // drawing the reflections needs programs that do not exist yet
    updateShadow(wheelMeshes, false);
    try { for (let k = 0; k < 3; k++) renderFrame(performance.now() + 40 * k); } finally { justLooking = false; } // the crowd takes its places one frame late
    scene.updateMatrixWorld();
    camera.updateMatrixWorld(true);
    await buildShaders(undefined, undefined, "first");
  } catch (err) {
    sttrFault = err; // the game runs without it: what is missing is built when it is first drawn
  } finally {
    lighting.holdProbe = false;
    snapCamera = snapLens = true;
  }
}
async function prewarmScene() {
  poseForWarmUp();
  const t0 = performance.now() * 0.001;
  const saved = [];
  const savedCulled = [];
  const savedLodAuto = [];
  const anchorPos = _camA.copy(_camB).sub(camera.position).normalize().multiplyScalar(4.5).add(camera.position);
  scene.userData.apexPrewarm = true;
  effects.setPrewarm?.(true, anchorPos);
  destruction.setPrewarm?.(true, anchorPos);
  crowdLife?.setPrewarm?.(true, anchorPos);
  try { nearStage.current?.prewarm(renderer); } catch (error) { console.warn("[people-near]", error); }
  campLife?.setPrewarm(true, anchorPos);
  rescue?.setPrewarm(true, anchorPos);

  scene.add(lineSpeck);
  lineSpeck.position.copy(anchorPos);
  lineSpeck.visible = true;

  let savedWetness = lighting.wetness;
  try {
    // 1. FIRST: run all state, pose, probe, telemetry & ambience updates BEFORE forcing visibility
    // so none of their internal visibility toggles re-hide meshes prior to compileAsync!
    // The first one leaves the reflections alone: drawing them needs programs that do not exist yet.
    lighting.holdProbe = true;
    lighting.update(t0, camera, false, false);
    savedWetness = lighting.wetness;
    // Temporarily warm wet-compound tire procedural textures & upload them during boot,
    // then restore the session's real wetness & wheel pose cleanly.
    lighting.wetness = 1.0;
    poseWheels(prev, curr, 0, sim);
    for (let i = 0; i < wheelMeshes.length; i++) {
      wheelMeshes[i].traverse((o) => {
        if (!o.isMesh || !o.material) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (let j = 0; j < mats.length; j++) {
          const m = mats[j];
          if (m?.map) renderer.initTexture?.(m.map);
          if (m?.normalMap) renderer.initTexture?.(m.normalMap);
          if (m?.roughnessMap) renderer.initTexture?.(m.roughnessMap);
        }
      });
    }
    lighting.wetness = savedWetness;
    poseWheels(prev, curr, 0, sim);
    updateShadow(wheelMeshes, false);

    if (car.userData.updateTelemetry) {
      for (let i = 0; i < 4; i++) _carTireTemps[i] = sim.tireTemp?.(i) ?? 80;
      _carTelParams.sim = sim;
      _carTelParams.wheels = curr.wheels;
      _carTelParams.wheelState = curr;
      _carTelParams.tireLoads = null;
      _carTelParams.partFlags = sim.partFlags?.() ?? 0;
      _carTelParams.steerAngle = 0;
      _carTelParams.virtualWheel = virtualWheelEl.checked;
      _carTelParams.rimAngle = 0;
      _carTelParams.rackKick = _carTelParams.rimHum = 0;
      _carTelParams.rpm = 6800;
      _carTelParams.brake = 1;
      _carTelParams.throttle = 0.85;
      _carTelParams.speed = 55;
      _carTelParams.gear = 4;
      _carTelParams.wet = !!(sim.wet ?? wet);
      _carTelParams.wetness = lighting.wetness;
      _carTelParams.darkness = lighting.darkness;
      _carTelParams.timeSec = 0;
      _carTelParams.unit = speedUnit.textContent;
      _carTelParams.backfire = 0.5;
      _carTelParams.delta = -0.12;
      _carTelParams.lapTimeMs = 12345;
      _carTelParams.tireTemps = _carTireTemps;
      _carTelParams.drs = true;
      _carTelParams.latG = 0.8;
      _carTelParams.lonG = -1.2;
      _carTelParams.tcActive = true;
      _carTelParams.absActive = true;
      // Paint OLED CanvasTexture once via "grid", then prime active driving "chase" state
      _carTelParams.cameraMode = "grid";
      car.userData.updateTelemetry(_carTelParams);
      _carTelParams.cameraMode = "chase";
      car.userData.updateTelemetry(_carTelParams);
    }
    ambience.userData.updateAmbience?.(t0, lighting.wetness, car.position);
    ambience.userData.focusVerge?.(camera);
    ambience.userData.setStartLights?.(5, false);
    ambience.userData.setFlagMode?.(2);

    car.userData.setWindscreenCrack?.(0.8);
    lighting.holdProbe = false;
    for (let f = 1; f < 7; f++) {
      lighting.update(t0 + f * 0.016, camera, false, false);
      loadMeter.cover(0.74 + f * 0.01, 60);
      if (f % 2) await new Promise((r) => setTimeout(r, 0));
    }

    // 2. SECOND: force EVERY hidden visual object visible AFTER all state/probe updates
    // so brokenStub, internal reveals, headlightBeamGroup, windscreenCrack, destruction &
    // effects pools, lighting.halos, sunDisc, and sunHalo ALL compile during boot!
    scene.traverse((obj) => {
      if (obj.isLOD) {
        savedLodAuto.push({ obj, autoUpdate: obj.autoUpdate });
        obj.autoUpdate = false;
        if (Array.isArray(obj.levels)) {
          for (let i = 0; i < obj.levels.length; i++) {
            const lvlObj = obj.levels[i]?.object;
            if (lvlObj && !lvlObj.visible) {
              saved.push(lvlObj);
              lvlObj.visible = true;
            }
          }
        }
      }
      if (!obj.visible && !obj.isLight && !obj.isCamera) {
        saved.push(obj);
        obj.visible = true;
      }
      if ((obj.isMesh || obj.isInstancedMesh || obj.isPoints || obj.isSprite || obj.isLine) && obj.frustumCulled) {
        savedCulled.push(obj);
        obj.frustumCulled = false;
      }
    });

    // 3. THIRD: parallel HDR-target compileAsync (matching postFx._sceneRT + NoToneMapping!) +
    // BOTH mirror materials (mirrorGlass & mirrorFeed) + planar wet-road reflection +
    // BOTH postFx passes (cockpit: false & cockpit: true).
    car.userData.renderMirrors?.(renderer, scene, 0, false, 0);
    if (postFxEnabled && postFx.enabled && typeof postFx.compileSceneAsync === "function") {
      await postFx.compileSceneAsync(scene, camera);
    } else if (typeof renderer.compileAsync === "function") {
      await renderer.compileAsync(scene, camera);
    } else {
      renderer.compile(scene, camera);
    }
    trackGroup.userData.reflectSurface?.(renderer, scene, camera, 0, 1, 0, true);
    loadMeter.cover(0.88);
    await new Promise((r) => setTimeout(r, 0));
    const exp = lighting.currentExposure ?? 1.05;
    const focusDist = camera.position.distanceTo(car.position);
    if (postFxEnabled && postFx.enabled) {
      postFx.render({
        exposure: exp,
        focusDistance: focusDist,
        aperture: 0,
        bloomStrength: lighting.bloomStrength ?? 0.30,
        bloomThreshold: lighting.bloomThreshold ?? 1.05,
        speedNorm: 0.55,
        wetness: lighting.wetness,
        timeSec: 0,
        cockpit: false,
      });
    } else {
      renderer.render(scene, camera);
    }
    car.userData.renderMirrors?.(renderer, scene, 0, true, 0);
    if (postFxEnabled && postFx.enabled && typeof postFx.compileSceneAsync === "function") {
      await postFx.compileSceneAsync(scene, camera);
    } else if (typeof renderer.compileAsync === "function") {
      await renderer.compileAsync(scene, camera);
    } else {
      renderer.compile(scene, camera);
    }
    if (postFxEnabled && postFx.enabled) {
      postFx.setVisorState?.(0.55, 0.38, 0.45);
      postFx.render({
        exposure: exp,
        focusDistance: focusDist,
        aperture: 0,
        bloomStrength: lighting.bloomStrength ?? 0.30,
        bloomThreshold: lighting.bloomThreshold ?? 1.05,
        speedNorm: 0.65,
        wetness: 1.0,
        timeSec: 0.016,
        cockpit: true,
      });
      postFx.setVisorState?.(0, 0, 0);
    } else {
      renderer.render(scene, camera);
    }
    car.userData.renderMirrors?.(renderer, scene, 0, false, 0);
    // Synchronously drain GPU shader/PSO builds & buffer uploads ONCE at boot before dismissing #splash.
    renderer.getContext()?.finish?.();
  } catch (err) {
    // The game runs without the warm-up. Kept for diagnosis (never emit console.warn in headless regression suites)
    sttrFault = err;
    shadersMissing = true;
  } finally {
    lighting.holdProbe = false;
    scene.remove(lineSpeck);
    lineSpeck.geometry.dispose(); // not the material: its programs would go with it, just before the first lap needs them
    for (let i = 0; i < savedLodAuto.length; i++) savedLodAuto[i].obj.autoUpdate = savedLodAuto[i].autoUpdate;
    for (let i = 0; i < savedCulled.length; i++) savedCulled[i].frustumCulled = true;
    for (let i = 0; i < saved.length; i++) saved[i].visible = false;
    delete scene.userData.apexPrewarm;
    effects.setPrewarm?.(false);
    destruction.setPrewarm?.(false);
    crumple.rehearse?.();
    crowdLife?.setPrewarm?.(false);
    campLife?.setPrewarm(false);
    rescue?.setPrewarm(false);
    car.userData.setWindscreenCrack?.(0);
    car.userData.setRaceWear?.(0, 0, 0, 0);
    postFx.setVisorState?.(0, 0, 0);
    car.userData.renderMirrors?.(renderer, scene, 0, false);
    ambience.userData.setStartLights?.(0, false);
    ambience.userData.setFlagMode?.(0);
    lighting.wetness = savedWetness;
    // Restore clean parked grid state & surface reflection wetness before presenting frame 0
    lighting.update(t0 + 0.12, camera, true, true);
    poseWheels(prev, curr, 0, sim);
    updateShadow(wheelMeshes, true);
    trackGroup.userData.reflectSurface?.(renderer, scene, camera, 0, lighting.wetness, 0, true);
  }
}
/** The dashboard in all its states, behind the loading picture. It runs beside the building of the shaders. */
async function rehearseDashboard() {
  const towHidden = towBarEl?.hidden;
  const towTransform = towFillEl?.style.transform;
  try {
    // Pre-warm Chrome Skia Graphite (Dawn) 2D HUD compositor pipelines while #splash covers
    // the viewport (z-index: 20, opacity: 0.999 to prevent Viz occlusion culling) so
    // #startGantry, #countdown.launch.go, #sectorBanner, #sectors, #minimap, #rpmBar (all 4
    // states + shift-flash keyframe), #tireTemps lock/detached rings, #damageDiagram (backdrop-filter
    // + all SVG solid/dashed states), #damage, #cornerCue, #assistFlags, and #deltaBar never trigger
    // Dawn shader compiles on Run 1 launch or first crash!
    if (typeof document !== "undefined" && typeof requestAnimationFrame === "function") {
      await new Promise((r) => { requestAnimationFrame(r); setTimeout(r, 90); });
      document.body.classList.add("racing");
      // Pass 1: plain default green #rpmBar (no class), populated #hud text, #tireTemps
      // detached/prelock/locked rings, #damageDiagram + #damage, #cornerCue.brakeNow.turnLeft,
      // 5-pod red #startGantry + HOLD, green #sectorBanner, #deltaBar gaining, #sectors, & #minimap.
      syncStartGantry(5, false, true);
      const cdEl = $("countdown");
      if (cdEl) {
        cdEl.classList.add("launch");
        cdEl.classList.remove("go");
        cdEl.textContent = "Wait";
        cdEl.style.display = "block";
      }
      if (sectorBannerEl) {
        sbBadgeEl.textContent = "S1";
        sbStatusEl.textContent = "Your best sector";
        sbTrapEl.textContent = "142 km/h";
        sbTimeEl.textContent = "0:18.420";
        sbDeltaEl.textContent = "-0.120";
        sectorBannerEl.className = "hud green show";
        sectorBannerEl.hidden = false;
      }
      for (const id of ["flagTc", "flagStab", "flagAbs", "flagLock", "flagDrs", "flagFine", "flagClip"]) {
        $(id)?.classList.add("on");
      }
      hudEl?.classList.add("drs-on");
      if (raceRadioEl && rrTextEl) {
        rrTextEl.textContent = "Car left — hold your line.";
        if (rrDirEl) { rrDirEl.textContent = "◀"; rrDirEl.hidden = false; }
        raceRadioEl.classList.add("spotter", "show");
        raceRadioEl.hidden = false;
      }
      if (pitHudEl) {
        pitHudEl.hidden = false;
        pitHudEl.classList.add("go");
        if (pitAlignEl) pitAlignEl.hidden = false;
        if (pitDistMarkerEl) pitDistMarkerEl.style.left = "65%";
      }
      if (launchPillEl && lpRtEl) {
        lpRtEl.textContent = "RT 0.214s · LIGHTNING";
        if (lpSplitEl) lpSplitEl.textContent = "0–100 · 2.48s";
        launchPillEl.hidden = false;
        launchPillEl.classList.add("show");
      }
      if (damageDiagramEl) {
        damageDiagramEl.hidden = false;
        if (dmgDiagramPctEl) dmgDiagramPctEl.textContent = "42%";
        if (dmgSvgEls) {
          setDmgSvgCls(dmgSvgEls.fwl, 3);
          setDmgSvgCls(dmgSvgEls.fwr, 2);
          setDmgSvgCls(dmgSvgEls.nose, 2);
          setDmgSvgCls(dmgSvgEls.spl, 1);
          setDmgSvgCls(dmgSvgEls.spr, 1);
          setDmgSvgCls(dmgSvgEls.rql, 1);
          setDmgSvgCls(dmgSvgEls.rqr, 2);
          setDmgSvgCls(dmgSvgEls.tub, 0);
          setDmgSvgCls(dmgSvgEls.eng, 2);
          setDmgSvgCls(dmgSvgEls.rw, 3);
          setDmgSvgCls(dmgSvgEls.diff, 3);
          setDmgSvgCls(dmgSvgEls.wfl, 3);
          setDmgSvgCls(dmgSvgEls.wfr, 2);
          setDmgSvgCls(dmgSvgEls.wrl, 1);
          setDmgSvgCls(dmgSvgEls.wrr, 0);
        }
      }
      if (damageEl) {
        damageEl.style.display = "block";
        damageEl.textContent = "Damage 42%";
      }
      if (rpmBarEl && rpmFillEl) {
        rpmBarEl.classList.remove("high", "redline", "shift");
        rpmBarEl.style.display = "block";
        rpmFillEl.style.clipPath = "inset(0 45% 0 0)";
      }
      if (hudArcFillEl) {
        hudArcFillEl.style.strokeDashoffset = "45";
        hudArcFillEl.setAttribute("class", "arcFill");
      }
      if (hudArcTowEl) hudArcTowEl.style.strokeDashoffset = "35";
      // Draw the clipped gradient and glow behind the splash before the first slipstream.
      if (towBarEl && towFillEl) {
        towFillEl.style.transform = "scaleX(0.07)";
        towBarEl.hidden = false;
      }
      if (hudArcDrsEl) hudArcDrsEl.style.strokeDashoffset = "0";
      flankLeftEl?.classList.add("amber");
      flankRightEl?.classList.add("crit");
      flankRearEl?.classList.add("amber");
      if (gearEl) {
        gearEl.style.display = "inline";
        gearEl.textContent = "1";
      }
      if (shiftModeEl) {
        shiftModeEl.style.display = "inline";
        shiftModeEl.textContent = "AUTO";
      }
      if (speedEl) speedEl.textContent = "128";
      if (revsEl) revsEl.textContent = shownRpm(4800) + " RPM";
      if (gasEl) gasEl.style.transform = "scaleX(1)";
      if (brakingEl) brakingEl.style.transform = "scaleX(1)";
      if (tireTempsEl) tireTempsEl.style.display = "block";
      if (mDmgFwEl) mDmgFwEl.className = "mDmg mFw warn";
      if (mDmgEngEl) mDmgEngEl.className = "mDmg mEng crit";
      if (mDmgRwEl) mDmgRwEl.className = "mDmg mRw off";
      for (let i = 0; i < tireEls.length; i++) {
        if (!tireEls[i]) continue;
        tireEls[i].style.background = i === 0 ? "" : tireColor(i < 2 ? 82 : 112);
        tireEls[i].classList.toggle("detached", i === 0);
        tireEls[i].classList.toggle("grip-peak", i === 1);
        tireEls[i].classList.toggle("slip-warn", i === 2);
        tireEls[i].classList.toggle("locked", i === 3);
        if (tireRingEls[i]) {
          tireRingEls[i].style.setProperty("--utilDeg", `${(i + 1) * 80}deg`);
          tireRingEls[i].style.setProperty("--utilCol", i === 3 ? "#ff3b2e" : "#34e082");
        }
        if (tireCoreEls[i]) tireCoreEls[i].style.background = tireColor(85);
      }
      const cueEl = $("cornerCue");
      if (cueEl) {
        $("cueName").textContent = "T1 Right";
        $("cueDistance").textContent = "120 m";
        $("cueAction").textContent = "Brake";
        $("cueSpeed").textContent = "51 km/h";
        cueEl.classList.add("brakeNow", "turnLeft");
        cueEl.hidden = false;
      }
      if (deltaEl) {
        deltaEl.textContent = "−0.12";
        deltaEl.className = "ahead-pb";
      }
      if (deltaTrendEl) deltaTrendEl.textContent = "▲";
      if (deltaBarEl) {
        deltaBarEl.style.display = "block";
        deltaRowEl?.classList.add("gaining");
        deltaBarFillEl?.classList.add("gaining");
        if (deltaBarFillEl) {
          deltaBarFillEl.style.transform = "translateX(35%) scaleX(0.15)";
          deltaBarFillEl.style.background = "var(--delta-pb)";
        }
      }
      renderSectors([]);
      sectorEls[0]?.style.setProperty("--sectorPct", "42%");
      minimap.draw([car.position.x, car.position.y, car.position.z], 0, [car.position.x + 15, car.position.y, car.position.z], 0);
      if (minimap._trailT) minimap._trailT[0] = performance.now() - 100;
      minimap.draw([car.position.x + 12, car.position.y, car.position.z], 0, [car.position.x + 25, car.position.y, car.position.z], 0.2);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      // Pass 2: #rpmBar.high + launch-zone.in-window, lights-out + "LIGHTS OUT", purple #sectorBanner,
      // .done/.faster/.purple sector badges, non-brake turnLeft cue, & losing delta state.
      if (rpmBarEl && rpmFillEl) {
        rpmBarEl.classList.remove("redline", "shift");
        rpmBarEl.classList.add("high", "launch-zone", "in-window");
        rpmFillEl.style.clipPath = "inset(0 25% 0 0)";
      }
      hudEl?.classList.remove("drs-on");
      hudEl?.classList.add("lock-warn");
      brakingEl?.classList.add("lock-fill");
      gearEl?.classList.add("pop");
      if (raceRadioEl) {
        raceRadioEl.classList.remove("spotter");
        raceRadioEl.classList.add("urgent", "show");
      }
      if (pitHudEl) {
        pitHudEl.classList.remove("go");
        pitHudEl.classList.add("amber");
      }
      syncStartGantry(0, true, true);
      if (cdEl) {
        cdEl.classList.add("launch", "go");
        cdEl.textContent = isLiveAiRace() ? "Lights out" : "Go";
        cdEl.style.display = "block";
      }
      if (sectorBannerEl) sectorBannerEl.className = "hud purple show";
      if (sectorEls[0]) sectorEls[0].className = "sector done";
      if (sectorEls[1]) sectorEls[1].className = "sector faster";
      if (sectorEls[2]) sectorEls[2].className = "sector purple";
      if (miniSectorEls[0]) miniSectorEls[0].className = "miniSec purple pop";
      if (miniSectorEls[1]) miniSectorEls[1].className = "miniSec faster";
      if (miniSectorEls[2]) miniSectorEls[2].className = "miniSec slower";
      if (miniSectorEls[3]) {
        miniSectorEls[3].className = "miniSec current";
        miniSectorEls[3].style.setProperty("--miniPct", "55%");
      }
      if (hudArcFillEl) {
        hudArcFillEl.style.strokeDashoffset = "22";
        hudArcFillEl.setAttribute("class", "arcFill redline");
      }
      if (cueEl) cueEl.classList.remove("brakeNow");
      if (deltaEl) {
        deltaEl.textContent = "+0.24";
        deltaEl.className = "behind";
      }
      if (deltaTrendEl) deltaTrendEl.textContent = "▼";
      if (deltaBarEl) {
        deltaRowEl?.classList.remove("gaining");
        deltaRowEl?.classList.add("losing");
        deltaBarFillEl?.classList.remove("gaining");
        deltaBarFillEl?.classList.add("losing");
        if (deltaBarFillEl) {
          deltaBarFillEl.style.transform = "translateX(50%) scaleX(0.20)";
          deltaBarFillEl.style.background = "var(--delta-off)";
        }
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      // Pass 3: #rpmBar.redline + exact T=700ms compositor-only gantry fade (keeping cdEl in .launch.go).
      if (rpmBarEl && rpmFillEl) {
        rpmBarEl.classList.remove("high", "shift", "launch-zone", "in-window");
        rpmBarEl.classList.add("redline");
        rpmFillEl.style.clipPath = "inset(0 10% 0 0)";
      }
      hudEl?.classList.remove("lock-warn");
      hudEl?.classList.add("shift-now");
      if (raceRadioEl) {
        raceRadioEl.classList.remove("urgent");
        raceRadioEl.classList.add("purple", "go", "show");
      }
      comparisonEl?.classList.add("battle-pill");
      startGantryWrapEl?.classList.add("faded");
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      // Pass 4: #rpmBar.shift — wait 90 ms + 1 rAF for 70 ms 50% shift-flash keyframe, then shift 1->2 transition.
      if (rpmBarEl && rpmFillEl) {
        rpmBarEl.classList.remove("high", "redline");
        rpmBarEl.classList.add("shift");
        rpmFillEl.style.clipPath = "inset(0 0% 0 0)";
      }
      await new Promise((r) => setTimeout(r, 90));
      await new Promise((r) => requestAnimationFrame(r));
      if (rpmBarEl) rpmBarEl.classList.remove("shift");
      if (gearEl) gearEl.textContent = "2";
      await new Promise((r) => requestAnimationFrame(r));
    }
  } catch (err) {
    sttrFault ??= err;
  } finally {
    if (typeof document !== "undefined") {
      if (towBarEl && towFillEl) {
        towBarEl.hidden = towHidden;
        towFillEl.style.transform = towTransform;
      }
      document.body.classList.remove("racing");
      startGantryWrapEl?.classList.remove("faded");
      syncStartGantry(0, false, false);
      const cdEl = $("countdown");
      if (cdEl) {
        cdEl.classList.remove("launch", "go", "pb-banner", "record-banner", "finish-banner");
        cdEl.textContent = "";
        cdEl.style.display = "none";
      }
      raceEl?.classList.remove("pb-pulse", "record-pulse");
      hideSectorBanner();
      for (const id of ["flagTc", "flagStab", "flagAbs", "flagLock", "flagDrs", "flagFine", "flagClip"]) {
        $(id)?.classList.remove("on");
      }
      hudEl?.classList.remove("drs-on", "shift-now", "lock-warn");
      brakingEl?.classList.remove("lock-fill");
      gearEl?.classList.remove("pop");
      comparisonEl?.classList.remove("battle-pill");
      hideRaceRadio();
      hideLaunchPill();
      flankLeftEl?.classList.remove("amber", "crit");
      flankRightEl?.classList.remove("amber", "crit");
      flankRearEl?.classList.remove("amber", "crit");
      _lastFlankL = 0;
      _lastFlankR = 0;
      _lastFlankB = 0;
      if (hudArcFillEl) {
        hudArcFillEl.style.strokeDashoffset = "100";
        hudArcFillEl.setAttribute("class", "arcFill");
      }
      if (hudArcTowEl) hudArcTowEl.style.strokeDashoffset = "100";
      if (hudArcDrsEl) hudArcDrsEl.style.strokeDashoffset = "100";
      _lastArcStep = -1;
      _lastArcCls = "";
      _lastArcTow = -1;
      _lastArcDrs = -1;
      if (pitHudEl) {
        pitHudEl.hidden = true;
        pitHudEl.classList.remove("go", "amber", "warn", "below-comparison");
        if (pitAlignEl) pitAlignEl.hidden = true;
      }
      if (damageDiagramEl) damageDiagramEl.hidden = true;
      if (dmgDiagramPctEl) dmgDiagramPctEl.textContent = "0%";
      if (dmgSvgList) {
        for (let i = 0; i < dmgSvgList.length; i++) setDmgSvgCls(dmgSvgList[i], 0);
      }
      if (damageEl) {
        damageEl.style.display = "none";
        damageEl.textContent = "";
        damageEl.style.color = "";
      }
      if (gearEl) {
        gearEl.textContent = "";
        gearEl.style.display = "";
      }
      if (shiftModeEl) {
        shiftModeEl.textContent = "";
        shiftModeEl.style.display = "";
      }
      if (speedEl) speedEl.textContent = "0";
      if (revsEl) revsEl.textContent = "";
      if (rpmBarEl && rpmFillEl) {
        rpmBarEl.style.display = "";
        rpmFillEl.style.clipPath = "inset(0 100% 0 0)";
        rpmBarEl.classList.remove("high", "redline", "shift", "launch-zone", "in-window");
      }
      if (gasEl) gasEl.style.transform = "scaleX(0)";
      if (brakingEl) brakingEl.style.transform = "scaleX(0)";
      if (tireTempsEl) {
        tireTempsEl.style.display = "none";
        tireTempsEl.title = "";
      }
      for (let i = 0; i < tireEls.length; i++) {
        if (!tireEls[i]) continue;
        tireEls[i].style.background = "";
        tireEls[i].classList.remove("prelock", "locked", "detached", "grip-peak", "slip-warn");
        if (tireRingEls[i]) {
          tireRingEls[i].style.setProperty("--utilDeg", "0deg");
          tireRingEls[i].style.removeProperty("--utilCol");
        }
        if (tireCoreEls[i]) tireCoreEls[i].style.background = "";
      }
      if (mDmgFwEl) mDmgFwEl.className = "mDmg mFw";
      if (mDmgEngEl) mDmgEngEl.className = "mDmg mEng";
      if (mDmgRwEl) mDmgRwEl.className = "mDmg mRw";
      _lastTireState.fill(-1);
      _lastTireUtilDeg.fill(-1);
      _lastTireUtilCol.fill("");
      _lastTireCoreBg.fill("");
      _lastMiniDmgHash = -1;
      _lastTireComp = "";
      _lastBattleKey = "";
      const cueEl = $("cornerCue");
      if (cueEl) {
        cueEl.hidden = true;
        cueEl.classList.remove("brakeNow", "turnLeft");
        if (cueNameEl) cueNameEl.textContent = "";
        if (cueDistanceEl) cueDistanceEl.textContent = "";
        if (cueActionEl) cueActionEl.textContent = "";
        if (cueSpeedEl) cueSpeedEl.textContent = "";
      }
      for (let i = 0; i < sectorEls.length; i++) {
        sectorEls[i].style.removeProperty("--sectorPct");
      }
      renderSectors([]);
      resetLiveMiniSectors();
      if (deltaEl) {
        deltaEl.textContent = "";
        deltaEl.className = "";
      }
      if (deltaTrendEl) deltaTrendEl.textContent = "";
      if (deltaBarEl) {
        deltaBarEl.style.display = "none";
        deltaRowEl?.classList.remove("gaining", "losing");
        if (deltaBarFillEl) {
          deltaBarFillEl.classList.remove("gaining", "losing");
          deltaBarFillEl.style.transform = "";
          deltaBarFillEl.style.background = "";
        }
      }
      minimap._trailHead = 0;
      minimap._trailLen = 0;
      _lastDmgHash = -1;
      _lastDmgPct = -1;
      _lastSteerDmgPct = -1;
      _lastLapMs = -1;
      _lastSpeedInt = -1;
      _lastRpmInt = -2;
      _lastBrakeHud = -1;
      _lastBite = -1;
      _lastThrottleHud = -1;
      _lastRpmClip = -1;
      _lastTireBg.fill("");
    }
  }
}
await buildFirst();
await loading("grid", "Rolling onto the grid…");
while (graphicsLost) await new Promise((r) => setTimeout(r, 100));
if (shadersMissing) {
  setStatus("Preparing the picture again…");
  shadersMissing = false;
  await buildShaders(undefined, undefined, "first").catch(() => {});
}
car.userData.setHaloCockpitMode?.(haloMode);
while (graphicsLost) await new Promise((r) => setTimeout(r, 100));
// A compile alone can leave the pit crew's first draw to the driver mid-race.
const pitFigures = raceDayWorldGroup?.userData?.pitStops?.figures;
pitFigures?.setPrewarm(true);
try { await seePicture("first"); } finally { pitFigures?.setPrewarm(false); }
onRetry(null);
await loadMeter.done();
$("drive").disabled = graphicsLost;
document.body.classList.remove("loading");
setStatus(plainWorld ? "Some of the scenery did not arrive. The game works without it." : "");
if (!wet && new URLSearchParams(location.search).get("review") === "1") {
  const path = new URL(location.href);
  path.searchParams.delete("review");
  history.replaceState(history.state, "", path);
  online.openTransfer();
} else if (!wet) {
  online.openInvitation();
}
buildRest().then(() => { // what comes now needs shaders of its own, and would wait behind all the others
  stageSceneryWith(async texture => {
    await new Promise(requestAnimationFrame);
    if (!graphicsLost) renderer.initTexture(texture);
  });
  letExtrasCome();
  sendPicturesWhenIdle();
  buildFleetWhenIdle();
});
function frame(now) {
  if (graphicsLost || warming) return;
  // The grid and pause screen don't need a full-rate render loop. Keep
  // calibration live and return to display refresh immediately when driving.
  if (!viewer && !raceReplayViewer && (!started || menu.open) && !config.open && now - last < 32) return;
  const active = postFxEnabled && !preparing && !config.open && !menu.open &&
    (raceReplayViewer ? raceReplayViewer.playing : viewer ? viewer.recording.tape.playing : started && running() && !frozen && countdownMs <= 0);
  const driving = started && !frozen && !viewer && !raceReplayViewer && !photo.active && !preparing &&
    !config.open && !menu.open && !online?.open && (!online?.race || online.race.phase === "live") && running() && countdownMs <= 0;
  const mode = !driving ? null : online?.race?.practice ? (online.race.cars === 4 ? "practice4" : "practice2")
    : online?.race ? online.race.cars === 4 ? "mixed" : "online" : isLiveAiRace() ? "ai" : "solo";
  graphics.begin(now, active, mode);
  scene.userData.paintProbeStep = 0;
  try { renderFrame(now); } finally { graphics.end(scene.userData.paintProbeStep); }
}
const frames = guardFrames(frame, () => {
  try { holdSession(); } catch { ffb?.neutral(); } // whatever broke, the wheel must not keep pulling
  if (menu.open) menu.close();
  if (online?.race) online.race.fail("Driving stopped. Race void.");
  $("fault").showModal();
});
function afterFault(next) {
  $("fault").close();
  frames.go();
  next();
}
$("fault").addEventListener("cancel", (e) => e.preventDefault());
$("fault").addEventListener("close", releaseSession);
$("faultRestart").onclick = () => afterFault(started ? restartSession : leaveTrack);
$("faultMenu").onclick = () => afterFault(leaveTrack);
$("faultReload").onclick = () => location.reload();

// Debug/test hook: read-only scene inspection is always exposed; mutating
// physics/input hooks are restricted to practice mode or localhost and taint
// competitive runs so they cannot submit to /api/submit.
const allowDebugHooks = practice || location.hostname === "localhost" || location.hostname === "127.0.0.1";
const sttrHandle = {
  drivePerformance: () => graphics.driveReport(),
  onlinePhase: () => online?.race?.phase,
  online: () => {
    const r = online?.race;
    return r ? { phase: r.phase, seat: r.seat, tick: r.world?.tick ?? 0, stamp: r.world?.stamp(), peerVisible: !!netField?.rows[0]?.mesh.visible,
      cars: r.cars, rtt: r.rtt, delay: r.delay, stalls: r.stalls, worstWait: r.worstWait, reserve: r.reserve,
      predictTick: r.rollback?.world.tick ?? null, rollbacks: r.rollback?.rollbacks ?? 0,
      selectiveRollbacks: r.rollback?.selectiveRollbacks ?? 0, fullRollbacks: r.rollback?.fullRollbacks ?? 0,
      predictionHits: r.rollback?.predictionHits ?? 0, maxRollbackTicks: r.rollback?.maxRollbackTicks ?? 0,
      isMulti: !!r.isMulti, inputLeadMs: r.inputLeadMs ?? 0, jitterMs: r.jitterMs ?? 0,
      sealWaitMs: r.sealWaitMs ?? 0, ghostedMask: r.staleMask ?? 0,
      botVisible: netField?.dots.filter(row => row.i >= 2).length ?? 0 } : null;
  },
  chaser, // the racing drone of television
  get fault() { return sttrFault; }, // what went wrong while the shaders were being warmed up
  info: () => ({ wet, ranked: rankThisRun && !!sessionMgr.activeLapSession, ticks: ticks.length, frozen, invalid, started, countdownMs, speed: curr.speed, pos: curr.pos, quat: curr.quat, checkpoints: curr.checkpoints, lapProgress: curr.lapProgress, ghost: ghostCar.visible, camera: cameraMode, ffbNm: sim.ffbTorque(), rpm: sim.rpm(), gear: sim.gear(), shiftMode: shiftModeLabel() }),
  track: { center: track.center, tangent: track.tangent },
  // Crash deformation (SOFTBODY.md Phase 1). Phase B can drive dents straight
  // from the kernel's deterministic damage signal via applyImpact(localDir,
  // severity): localDir = inward crush direction in car-local space (nose hit →
  // {x:0,y:0,z:-1}); severity ≈ 0..1.5. resetCrumple restores pristine.
  applyImpact: (localDir, severity) => crumple.applyImpact(localDir, severity),
  applyPointImpact: (localPos, localNormal, speed, mat = 2) => crumple.applyPointImpact(localPos, localNormal, speed, mat),
  resetCrumple: () => crumple.reset(),
  damageSnapshot: () => ({
    overall: sim.damage(0) ?? 0,
    steer: sim.damage(1) ?? 0,
    zones: Array.from({ length: 10 }, (_, z) => +(sim.zoneDamage?.(z) ?? 0).toFixed(3)),
    partFlags: sim.partFlags?.() ?? 0,
    wheels: Array.from({ length: 4 }, (_, w) => ({
      damage: +(sim.wheelDamage?.(w) ?? 0).toFixed(3),
      toe: +(sim.wheelToe?.(w) ?? 0).toFixed(4),
      camber: +(sim.wheelCamber?.(w) ?? 0).toFixed(4),
    })),
    engine: +(sim.engineDamage?.() ?? 0).toFixed(3),
    scrape: +(sim.scrapeIntensity?.() ?? 0).toFixed(3),
    worldColliderCount: ambience.userData.worldColliders?.length ?? 0,
    trackPropCount: track.props?.length ?? 0,
  }),
  /** The situations of weather-state.js that this circuit and this road know, and showing one of them by name. */
  weather: () => ({ place: gisSite, wet, keys: situationsFor(gisSite, wet).map(s => s.key), choice: lightChoice }),
  setWeather: (key) => {
    const shown = showWeather(key);
    if (shown) { lightChoice = key; sttrHandle.setLighting("weather"); }
    return shown;
  },
  /**
   * For pictures: the weather as it is `seconds` into the session, whatever the session's clock says; null lets it run
   * again. `run`: the session's clock is only put to that second and the weather goes on from there by itself.
   */
  weatherTime: (seconds, run = false) => {
    weatherShift = run && seconds !== null ? seconds - weatherSeconds() : 0;
    weatherHeld = run ? null : seconds;
    if (seconds === null || !weatherPlan || lighting.override !== "weather") return null;
    if (run) return weatherAt(weatherPlan, seconds);
    weatherBeat = -1;
    lighting.setWeather(weatherLook(seconds), weatherPlan.name);
    lighting.skyTime = seconds;
    lighting.clouds.redrawNow();
    return weatherAt(weatherPlan, seconds);
  },
  setLighting: (mode) => {
    lighting.override = mode;
    lighting.update(performance.now() * 0.001, camera);
    _infoBoardState.weatherKey = lighting.conditionKey;
    _infoBoardState.wet = !!(sim.wet ?? wet) || lighting.wetness > 0.35;
    ambience.userData.updateInfoBoards?.(_infoBoardState, true);
    syncOptions();
  },
  setCamera: (mode) => {
    if (CAMERA_SEATS.includes(mode)) {
      cameraMode = mode;
      document.body.dataset.cam = cameraMode;
      snapCamera = snapLens = true;
      syncOptions();
    }
  },
  setLivery: (teamId) => selectTeamLivery(teamId),
  setPaint: (paint) => choosePaint(paint),
  teamLiveries: TEAM_LIVERIES,
  setPostFx: (v) => { postFxEnabled = !!v; },
  setTelemetryVisible: (v) => {
    const want = Boolean(v);
    if (telemetry.visible !== want) toggleTelemetry();
    else {
      document.body.classList.toggle("show-telem", want);
      document.body.classList.toggle("tel-open", want);
    }
  },
  setHaloMode: (mode) => setHaloMode(mode, false),
  setHudMode: (mode) => setHudMode(mode, false),
  setErsMode: (mode) => setErsMode(mode, false),
  queryEngineer: (topic, boxOverride) => queryEngineer(topic, boxOverride),
  setPitStrategy: (opts) => setPitStrategy(opts),
  setSeatErgo: (ergo) => setSeatErgo(ergo, false),
  toggleRelativeBox: (force) => toggleRelativeBox(force),
  setVirtualMirror: (on) => setVirtualMirror(on, false),
  raceReplay: raceReplayRec,
  get replayTape() { return viewer?.recording.tape ?? null; },
  circuitDrsZones,
  scene,
  lighting,
  postFx,
  car,
  effects,
  get sim() { return sim; },
  crumple,
  destruction,
  ambience,
  packedPictures,
  crowdLife,
  campLife,
  rescue,
  drivers: rescue?.drivers ?? null,
  aftermath: after,
  wreckWatch,
  // Stage a crowd crash reaction without driving into the stand (dev/regression hook).
  crowdCrash: (pos, normal, sev = 1.2) => reactCrowdToCrash(pos, normal, sev, 1, true, null),
  aiRace,
  pitMgr,
  engineer,
  get dualSense() { return dualSense; },
  get mfdPage() { return _mfdPage; },
  startAIRace,
};
if (allowDebugHooks) {
  Object.assign(sttrHandle, {
    canAdvance: () => started && !graphicsLost && !viewer && !raceReplayViewer && !preparing && !frozen && running(),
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
