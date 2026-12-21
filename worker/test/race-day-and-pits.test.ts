/// <reference types="node" />
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error vendored Three.js ES module without .d.ts
import * as THREE from "../public/vendor/three.module.js";
// @ts-expect-error browser ES module without .d.ts
import { buildAmbience } from "../public/js/ambience.js";
// @ts-expect-error browser ES module without .d.ts
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
// @ts-expect-error browser ES module without .d.ts
import { PitLaneManager, PIT_SERVICE_DURATION_SEC } from "../public/js/pit-lane.js";
// @ts-expect-error browser ES module without .d.ts
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
// @ts-expect-error browser ES module without .d.ts
import { Sim } from "../public/js/sim.js";

function loadAsset(relPath: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(relPath, import.meta.url)));
}

function stubCanvasDocument() {
  const base = {
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 20 }),
    createPattern: () => ({}),
  };
  const ctx = new Proxy(base, {
    get(target, prop) {
      return prop in target ? (target as Record<string | symbol, unknown>)[prop] : () => {};
    },
  });
  vi.stubGlobal("document", { createElement: () => ({ width: 256, height: 256, getContext: () => ctx }) });
}

beforeEach(() => {
  stubCanvasDocument();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const CIRCUITS: Array<[string, string]> = [
  ["week-902651", "../../assets/tracks/week-902651/track.bin"],
  ["club", "../../assets/tracks/club/track.bin"],
  ["gp", "../../assets/tracks/gp/track.bin"],
];

describe("Race-day spectators, trackside venues & driveable iRacing pit lane", () => {
  it("opens clear pit throats and populates walking spectators, RV camps, fan plaza, Jumbotrons & Medical bay on all procedural tracks", () => {
    const smoothRe = /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;

    for (const [_name, relPath] of CIRCUITS) {
      const bytes = loadAsset(relPath);
      const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      const layout = buildWorldLayout(bytes)!;
      expect(layout.pitLane).toBeTruthy();
      expect(layout.pitLane.boxes.length).toBeGreaterThanOrEqual(4);
      expect(layout.pitLane.playerBox?.number).toBe(27);

      // 1. Zero worldColliders may obstruct any pit entry, working lane, or pit exit waypoint!
      for (const wp of layout.pitLane.waypoints) {
        for (const c of layout.worldColliders) {
          const dx = wp[0] - c.pos[0];
          const dz = wp[2] - c.pos[2];
          const cy = Math.cos(c.yaw);
          const sy = Math.sin(c.yaw);
          const lx = dx * cy - dz * sy;
          const lz = dx * sy + dz * cy;
          const blocked = Math.abs(lx) < c.half[0] + 1.05 && Math.abs(lz) < c.half[2] + 1.05;
          expect(blocked).toBe(false);
        }
      }

      // 2. Full race-day venue coverage across every circuit/biome
      expect(layout.raceDaySites.fanZones.length).toBeGreaterThanOrEqual(1);
      expect(layout.raceDaySites.rvCamps.length).toBeGreaterThanOrEqual(3);
      expect(layout.raceDaySites.jumbotrons.length).toBeGreaterThanOrEqual(1);
      expect(layout.raceDaySites.medicalBay).toBeTruthy();

      // 3. Build 3D ambience & verify zero PointLights, finite InstancedMesh bounds, and shader hygiene
      const amb = buildAmbience(track);
      expect(amb.userData.pitLane).toBeTruthy();
      expect(amb.userData.raceDaySites).toBeTruthy();
      expect(typeof amb.userData.setPitBoxState).toBe("function");

      let pointLights = 0;
      amb.traverse((o: any) => {
        if (o.isPointLight) pointLights++;
        if (o.isInstancedMesh && o.count > 0) {
          expect(o.boundingSphere).not.toBeNull();
          expect(Number.isFinite(o.boundingSphere.radius) && o.boundingSphere.radius > 0).toBe(true);
        }
      });
      expect(pointLights).toBe(0);

      // Walking pedestrians exist OUTSIDE Spectators LOD and have valid ApexPedestrianWalk2026_v1 shader
      const peds = amb.getObjectByName("Pedestrians");
      expect(peds).toBeTruthy();
      expect(peds.userData.walkerCount).toBeGreaterThan(80);
      const pedShirt = peds.getObjectByName("Walking fans shirts");
      expect(pedShirt?.isInstancedMesh).toBe(true);
      expect(pedShirt.material.customProgramCacheKey?.()).toBe("ApexPedestrianWalk2026_v1");

      const pedShader: { vertexShader: string; fragmentShader: string; uniforms: Record<string, any> } = {
        vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        uniforms: {},
      };
      pedShirt.material.onBeforeCompile(pedShader);
      expect(pedShader.vertexShader).toContain("apexEvalPedestrian");
      expect(pedShader.vertexShader).toContain("stepRise");
      expect(pedShader.uniforms.uWindTime).toBeDefined();
      expect(pedShader.uniforms.uCarPos).toBeDefined();
      expect(pedShader.uniforms.uCrowdCheer).toBeDefined();
      for (const m of pedShader.vertexShader.matchAll(smoothRe)) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }

      // Upgraded in-stand spectators include organic seat-to-stand rising wave & neighbor chat
      const specLod = amb.getObjectByName("Spectators");
      const nearTorso = specLod.levels[0].object.children.find((c: any) => c.name?.startsWith("Crowd torso pose"));
      const crowdShader: { vertexShader: string; fragmentShader: string; uniforms: Record<string, any> } = {
        vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        uniforms: {},
      };
      nearTorso.material.onBeforeCompile(crowdShader);
      expect(crowdShader.vertexShader).toContain("seatRise");
      expect(crowdShader.vertexShader).toContain("chatWindow");
      expect(crowdShader.vertexShader).toContain("uCrowdFlagPhase");
      expect(crowdShader.vertexShader).toContain("flagAction");
      expect(crowdShader.uniforms.uCrowdFlagPhase).toBeDefined();
      expect(crowdShader.uniforms.uFlagMode).toBeDefined();
      for (const m of crowdShader.vertexShader.matchAll(smoothRe)) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
      // Verify CPU-integrated phase advances monotonically slower on yellow caution vs checkered celebration
      const phaseU = crowdShader.uniforms.uCrowdFlagPhase;
      amb.userData.updateAmbience(10.0, 0, [0, 0, 0]);
      amb.userData.setFlagMode(2); // yellow caution
      amb.userData.setCrowdCheer(0.1);
      const p0 = phaseU.value;
      amb.userData.updateAmbience(10.04, 0, [0, 0, 0]);
      const dYellow = phaseU.value - p0;
      amb.userData.setFlagMode(3); // checkered celebration
      amb.userData.setCrowdCheer(1.0);
      const p1 = phaseU.value;
      amb.userData.updateAmbience(10.08, 0, [0, 0, 0]);
      const dCheckered = phaseU.value - p1;
      expect(dYellow).toBeGreaterThan(0);
      expect(dCheckered).toBeGreaterThan(dYellow * 2.5);
      amb.userData.setFlagMode(0);

      // Race-day trackside venues & pit lane visuals present (including seamless spline-locked throats!)
      expect(amb.getObjectByName("Pit lane asphalt")).toBeTruthy();
      const entryThroat = amb.getObjectByName("Pit entry throat");
      const exitThroat = amb.getObjectByName("Pit exit throat");
      expect(entryThroat).toBeTruthy();
      expect(exitThroat).toBeTruthy();
      for (const throat of [amb.getObjectByName("Pit lane asphalt"), entryThroat, exitThroat]) {
        const pos = throat.geometry.getAttribute("position");
        const nrm = throat.geometry.getAttribute("normal");
        expect(pos.count).toBeGreaterThan(100);
        let avgNy = 0;
        for (let k = 0; k < pos.count; k++) {
          expect(Number.isFinite(pos.getX(k))).toBe(true);
          expect(Number.isFinite(pos.getY(k))).toBe(true);
          expect(Number.isFinite(pos.getZ(k))).toBe(true);
          avgNy += nrm.getY(k);
        }
        expect(avgNy / pos.count).toBeGreaterThan(0.5);
      }
      expect(amb.getObjectByName("Pit entry gantry")).toBeTruthy();
      expect(amb.getObjectByName("Pit exit gantry")).toBeTruthy();
      expect(amb.getObjectByName("Pit box 27 pad")).toBeTruthy();

      // Hyper-realistic F1 pit complex, FIA catch-fence, telemetry command stands, gantry traffic lights & Box #27 crew/equipment
      const pitBuilding = amb.getObjectByName("Team garages and race control");
      expect(pitBuilding).toBeTruthy();
      const pitDetailMesh = pitBuilding.getObjectByName("Service apron, shop equipment and team personnel");
      expect(pitDetailMesh?.isMesh).toBe(true);
      expect(pitDetailMesh.geometry.attributes.position.count).toBeGreaterThan(2500);
      // Mathematically verify 100% CLEAR DRIVEABLE PIT CORRIDOR (z in (-4.35, -0.95), y in (0.08, 2.24 m)):
      // ZERO ground props, booms, hanging light pods, wheel guns, or command stands may intrude into car headroom!
      const detPos = pitDetailMesh.geometry.attributes.position;
      for (let vi = 0; vi < detPos.count; vi++) {
        const py = detPos.getY(vi);
        const pz = detPos.getZ(vi);
        expect(Number.isFinite(py) && Number.isFinite(pz)).toBe(true);
        const inDriveCorridor = pz > -4.35 && pz < -0.95 && py > 0.08 && py < 2.24;
        expect(inDriveCorridor).toBe(false);
      }

      const epoxyFloor = pitBuilding.getObjectByName("Pit garage epoxy floor");
      expect(epoxyFloor?.isMesh).toBe(true);
      expect(epoxyFloor.material.roughness).toBeLessThan(0.35);

      const pitCatchFence = pitBuilding.getObjectByName("Pit wall FIA catch fence");
      expect(pitCatchFence?.isMesh).toBe(true);
      expect(pitCatchFence.material.alphaTest).toBeGreaterThan(0.2);
      expect(pitCatchFence.geometry.attributes.position.count).toBeGreaterThan(24);

      expect(pitBuilding.getObjectByName("Pit lane drainage grate")?.isMesh).toBe(true);
      expect(pitBuilding.getObjectByName("Pit telemetry command screens")?.isMesh).toBe(true);
      expect(pitBuilding.getObjectByName("Pit overhead LED diffusers")?.isMesh).toBe(true);
      expect(pitBuilding.getObjectByName("Pit gantry release lights green")?.isMesh).toBe(true);
      expect(pitBuilding.getObjectByName("Pit gantry release lights red")?.isMesh).toBe(true);
      expect(pitBuilding.getObjectByName("Pit tire warmer displays")?.isMesh).toBe(true);
      expect(pitBuilding.getObjectByName("VIP glass balcony balustrade")?.isMesh).toBe(true);

      const entryGantry = amb.getObjectByName("Pit entry gantry");
      expect(entryGantry.getObjectByName("Pit entry gantry lattice truss")?.isMesh).toBe(true);
      expect(entryGantry.getObjectByName("Pit entry speed radar")).toBeTruthy();

      const exitGantry = amb.getObjectByName("Pit exit gantry");
      expect(exitGantry.getObjectByName("Pit exit gantry lattice truss")?.isMesh).toBe(true);
      const exitLights = exitGantry.getObjectByName("Pit exit FIA traffic lights");
      expect(exitLights).toBeTruthy();
      expect(exitLights.children.length).toBeGreaterThanOrEqual(4);

      const box27Crew = amb.getObjectByName("Pit box 27 crew");
      expect(box27Crew).toBeTruthy();
      expect(box27Crew.getObjectByName("Pit box 27 tire warmers")).toBeTruthy();
      expect(box27Crew.getObjectByName("Pit box 27 quick-lift jack")).toBeTruthy();
      expect(box27Crew.getObjectByName("Pit box 27 nitrogen cage")).toBeTruthy();
      expect(box27Crew.getObjectByName("Pit lollipop arm")).toBeTruthy();

      // Verify Box #27 GPU-animated pit crew shader compiles with strict smoothstep(a < b) & zero material.needsUpdate
      let crewSuitMat: any = null;
      box27Crew.traverse((o: any) => {
        if (o.isMesh && o.material?.customProgramCacheKey?.() === "ApexPitCrewSuit2026_v1") {
          crewSuitMat = o.material;
        }
      });
      expect(crewSuitMat).toBeTruthy();
      const crewShader = {
        vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        uniforms: {},
      };
      crewSuitMat.onBeforeCompile(crewShader);
      expect(crewShader.vertexShader).toContain("uPitBox");
      for (const m of crewShader.vertexShader.matchAll(smoothRe)) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
      const crewSuitVersionBefore = crewSuitMat.version;

      expect(amb.getObjectByName("RV motorhomes")).toBeTruthy();
      expect(amb.getObjectByName("RV camp flags")).toBeTruthy();
      expect(amb.getObjectByName("RV BBQ smoke")).toBeTruthy();
      expect(amb.getObjectByName("Fan zone plaza")).toBeTruthy();
      const jumbotron = amb.getObjectByName("Trackside LED Jumbotron");
      expect(jumbotron).toBeTruthy();
      expect(jumbotron.getObjectByName("Jumbotron concrete footings")).toBeTruthy();
      expect(jumbotron.getObjectByName("Jumbotron galvanized lattice truss")).toBeTruthy();
      expect(jumbotron.getObjectByName("Jumbotron LED housing bezel")).toBeTruthy();
      const jumboScreen = jumbotron.getObjectByName("Jumbotron SMD LED screen");
      expect(jumboScreen).toBeTruthy();
      expect(jumbotron.getObjectByName("Jumbotron rear modular cabinets")).toBeTruthy();
      expect(jumbotron.getObjectByName("Jumbotron aviation beacons")).toBeTruthy();
      expect(amb.getObjectByName("FIA Medical & Safety Car bay")).toBeTruthy();

      // Outdoor SMD LED shader (Jumbotron & Timing Tower) compiles cleanly with strict smoothstep(a < b)
      expect(jumboScreen.material.customProgramCacheKey?.()).toBe("ApexOutdoorSmdLed2026_v1_jumbotron");
      const ledShader = {
        vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        uniforms: {},
      };
      jumboScreen.material.onBeforeCompile(ledShader);
      expect(ledShader.fragmentShader).toContain("uLedGrid");
      expect(ledShader.fragmentShader).toContain("uCabGrid");
      expect(ledShader.fragmentShader).toContain("uNitRange");
      for (const m of ledShader.fragmentShader.matchAll(smoothRe)) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }

      // Live info-board telemetry updates run cleanly across AI Race, Time Trial, Wet & Night with ZERO material.needsUpdate
      expect(typeof amb.userData.updateInfoBoards).toBe("function");
      const ledVersionBefore = jumboScreen.material.version;
      amb.userData.updateInfoBoards({
        mode: "ai_race",
        venue: amb.userData.venue,
        lap: 2,
        totalLaps: 3,
        flagMode: 0,
        wet: false,
        weatherKey: "midday",
        speedUnit: "km/h",
        liveSpeedKmh: 285,
        speedTrapKmh: 318,
        bestMs: 78420,
        lastMs: 79150,
        optimalMs: 77900,
        sectorBests: [24100, 28600, 25200],
        sectorStates: [4, 3, 1],
        standings: [
          { pos: 1, code: "BRE", hexCss: "#e83428", gapSec: 0, isPlayer: false },
          { pos: 2, code: "ERI", hexCss: "#2d8cf0", gapSec: 0.4, isPlayer: true },
        ],
        boardEntries: [],
        carPos: [track.center[0][0], track.center[0][1], track.center[0][2]],
        ghostPos: null,
        aiDots: [{ pos: track.center[5], hexCss: "#e83428", code: "BRE" }],
        playerCode: "ERI",
        playerHexCss: "#2d8cf0",
        playerRank: null,
        timeSec: 12.5,
      }, true);
      amb.userData.updateInfoBoards({
        mode: "trial",
        venue: amb.userData.venue,
        lap: 1,
        totalLaps: 1,
        flagMode: 1,
        wet: true,
        weatherKey: "wet",
        speedUnit: "mph",
        liveSpeedKmh: 240,
        speedTrapKmh: 295,
        bestMs: 82100,
        lastMs: 82400,
        optimalMs: 81500,
        sectorBests: [25000, 30000, 26500],
        sectorStates: [3, 2, 1],
        standings: null,
        boardEntries: [{ name: "ALEX", ms: 81200 }, { name: "ERI", ms: 82100 }],
        carPos: [track.center[10][0], track.center[10][1], track.center[10][2]],
        ghostPos: track.center[12],
        aiDots: null,
        playerCode: "ERI",
        playerHexCss: "#e83428",
        playerRank: 2,
        timeSec: 14.0,
      }, true);
      expect(jumboScreen.material.version).toBe(ledVersionBefore);

      // Pit lollipop state transition works cleanly with zero material.needsUpdate
      amb.userData.setPitBoxState(true, true, false);
      amb.userData.setPitBoxState(true, false, true);
      amb.userData.setPitBoxState(false, false, false);
      expect(crewSuitMat.version).toBe(crewSuitVersionBefore);
    }
  }, 90_000);

  it("repairs chassis damage, restores 85 C slicks, and enforces 80 km/h pit speed limiter in real sim.wasm", async () => {
    const simBytes = loadAsset("../../assets/practice/ar01.wasm");
    const trackBytes = loadAsset("../../assets/tracks/week-902651/track.bin");
    const WasmModuleCtor = WebAssembly.Module as unknown as new (bytes: Uint8Array) => WebAssembly.Module;
    const simModule = new WasmModuleCtor(simBytes);
    const layout = buildWorldLayout(trackBytes)!;
    const pitLane = layout.pitLane;
    expect(pitLane).toBeTruthy();

    const sim = await Sim.instantiate(simModule);
    sim.loadTrack(trackBytes, false);
    sim.registerColliders(layout.worldColliders);

    // 1. Apply severe collision impulse so chassis & bodywork take measurable damage
    sim.applyCarContact(12000, 0, -14000, 0.85, 0, 1.4, 24.0, 0.72);
    sim.step(0, 0, 0, 0);
    expect(sim.damage(0)).toBeGreaterThan(0.15);

    // 2. Place car cleanly inside Box #27 at rest & run PitLaneManager through 3.2s service
    let startedSvc = 0;
    let completedSvc = 0;
    const pitMgr = new PitLaneManager(pitLane, {
      serviceEnabled: true,
      onServiceStart: () => { startedSvc++; },
      onServiceComplete: () => { completedSvc++; },
    });

    const box = pitLane.playerBox;
    sim.setGridPose(box.pos[0], box.pos[1] + 0.46, box.pos[2], pitLane.yaw);
    sim.step(0, 0, 65535, 0);
    let st = sim.state();

    // First step inside Box #27 while stopped triggers servicing + smooth pit asphalt surface flag
    let snap = pitMgr.step(0.01, st, sim);
    expect(snap.state).toBe("servicing");
    expect(snap.onPitAsphalt).toBe(true);
    expect(snap.limiterActive).toBe(true);
    expect(startedSvc).toBe(1);

    // Hold inputs during service: PitLaneManager forces throttle=0, brake=1
    const rawHeld = pitMgr.filterInputs({ steer: 0, throttle: 1, brake: 0 }, st.speed);
    expect(rawHeld.throttle).toBe(0);
    expect(rawHeld.brake).toBe(1);

    // Step through full PIT_SERVICE_DURATION_SEC -> invokes sim.pitRepair()!
    for (let k = 0; k < Math.ceil(PIT_SERVICE_DURATION_SEC / 0.1) + 2; k++) {
      snap = pitMgr.step(0.1, st, sim);
    }
    expect(completedSvc).toBe(1);
    expect(snap.state).toBe("released");
    expect(snap.pitVisits).toBe(1);

    // Verify real WASM physics state: damage == 0, partFlags == 0, fresh warm 85 C slicks!
    sim.step(0, 0, 0, 0);
    expect(sim.damage(0)).toBe(0);
    expect(sim.partFlags()).toBe(0);
    for (let w = 0; w < 4; w++) {
      expect(sim.tireTemp(w)).toBeGreaterThanOrEqual(80);
      expect(sim.tireTemp(w)).toBeLessThanOrEqual(90);
      expect(sim.tireCore(w)).toBeGreaterThanOrEqual(78);
    }

    // 3. Pit speed limiter smoothly restricts throttle above 80 km/h (22.22 m/s)
    const overRaw = pitMgr.filterInputs({ steer: 0, throttle: 1.0, brake: 0 }, 26.0);
    expect(overRaw.throttle).toBe(0);
    expect(overRaw.brake).toBeGreaterThan(0.2);

    // 4. Driving back onto track past Pit Exit releases limiter & clears pit surface flag
    const cTrack = layout.pitLane.exitPts[layout.pitLane.exitPts.length - 1];
    const farTrackPos = [cTrack[0] + pitLane.th0[0] * 35, cTrack[1], cTrack[2] + pitLane.th0[2] * 35];
    snap = pitMgr.step(0.05, { pos: farTrackPos, speed: 30 }, sim);
    expect(snap.state).toBe("track");
    expect(snap.limiterActive).toBe(false);
    expect(pitMgr.lastSurfaceSent).toBe(0);
  }, 20_000);

  it("routes heavily damaged AI rivals into pitLane at <=80 km/h, repairs damage, and rejoins cleanly", () => {
    const trackBytes = loadAsset("../../assets/tracks/week-902651/track.bin");
    const track = parseTrack(trackBytes.buffer.slice(trackBytes.byteOffset, trackBytes.byteOffset + trackBytes.byteLength));
    const layout = buildWorldLayout(trackBytes)!;
    const aiRace = new AIRaceManager(track, {
      sampleGroundHeight: layout.sampleGroundHeight,
      pitLane: layout.pitLane,
    });
    const grid = buildLocalFallbackGrid({ gridSize: 6, skillMode: "pro" });
    aiRace.setupRace(
      grid,
      { gridSize: 6, laps: 3, placementMode: "choose", chosenSlot: 1 },
      { wet: false },
    );
    aiRace.goGreen();

    // Place rival #0 right ahead of pit entry with severe damage (0.65)
    const rival = aiRace.cars[0];
    const entryS = aiRace.geom.cumS[layout.pitLane.entryTrackIdx % aiRace.geom.S];
    rival.s = (entryS - 4 + aiRace.geom.totalLen) % aiRace.geom.totalLen;
    rival.v = 24;
    rival.damage = 0.65;

    const fakePlayer = { pos: [0, 0, 0], quat: [0, 0, 0, 1], linVel: [0, 0, 0], speed: 0 };
    let sawEntering = false;
    let sawPitting = false;
    let sawExiting = false;
    let rejoinedTrack = false;

    for (let step = 0; step < 900; step++) {
      aiRace.stepPhysics(0.02, null, fakePlayer, false);
      if (rival.pitPhase === "entering") sawEntering = true;
      if (rival.pitPhase === "pitting") sawPitting = true;
      if (rival.pitPhase === "exiting") {
        sawExiting = true;
        expect(rival.v).toBeLessThanOrEqual(layout.pitLane.speedLimitMps + 0.5);
      }
      if (sawExiting && rival.pitPhase === "track") {
        rejoinedTrack = true;
        break;
      }
    }

    expect(sawEntering).toBe(true);
    expect(sawPitting).toBe(true);
    expect(sawExiting).toBe(true);
    expect(rejoinedTrack).toBe(true);
    expect(rival.damage).toBe(0);
  });
});
