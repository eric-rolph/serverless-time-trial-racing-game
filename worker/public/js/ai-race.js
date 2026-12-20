// Multi-Car Tactical AI Race Engine + Cloudflare Workers AI Adaptive Strategist.
//
// Features:
//   - FIA staggered 2-wide standing grid alignment (exact match to track.js grid boxes)
//   - Full 400 Hz physics-coupled AI rival fleet (AR-01 powertrain, grip envelope,
//     wet scaling, aerodynamic slipstream tow, damage deceleration & spin recovery)
//   - iRacing-plus racecraft genome per driver: skill, aggression, optimism,
//     smoothness, consistency, defensiveBias, draftingAffinity, racecraft style
//   - Two-way rigid-body car-to-car collision solver coupling AI <-> Player
//     (via sim.wasm ABI 1.7 sim_apply_car_contact) and AI <-> AI:
//       * Light racing rubs (< 4.6 m/s closing): clean bump recoil, 0 structural damage
//       * Medium shunts (4.6–10.2 m/s): realistic denting, sparks, minor aero/handling loss
//       * Heavy collisions (>= 10.2 m/s): full BeamNG damage, spin-out & yellow-flag avoidance
//   - Adaptive Skill Convergence: smooth rubber-band-free local + Cloudflare Workers AI
//     (`/api/ai/grid`, `/api/ai/adapt`) telemetry loop that never exceeds $0.00 free tier.

import * as THREE from "../vendor/three.module.js";
import { circuitGuide, smoothedCurvature } from "./track.js";
import { speedPlan } from "./guide-lap.js";
import { buildCar } from "./car.js";
import { DEFAULT_TEAM_ID, getRivalTeamLiveries, resolveTeamLivery } from "./liveries.js";

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const wrapS = (s, total) => ((s % total) + total) % total;
const signedDeltaS = (fromS, toS, total) => {
  let d = toS - fromS;
  if (d > total * 0.5) d -= total;
  if (d < -total * 0.5) d += total;
  return d;
};

// Matches vehicle.c AR-01 physical dimensions & mass
const CAR_HALF_W = 0.95;
const CAR_HALF_L = 2.20;
const CAR_MASS = 1350;
const WHEEL_RADIUS = 0.33;
const GEAR_RATIOS = [9.8, 9.8, 7.9, 6.06, 4.77, 3.75, 2.95];

// Scratch math objects (ZERO per-frame / per-tick heap allocations)
const _vU = new THREE.Vector3();
const _vT = new THREE.Vector3();
const _vS = new THREE.Vector3();
const _mBasis = new THREE.Matrix4();
const _qBase = new THREE.Quaternion();
const _qTilt = new THREE.Quaternion();
const _eTilt = new THREE.Euler(0, 0, 0, "YXZ");

export const DEFAULT_RACE_SETTINGS = Object.freeze({
  sessionMode: "trial",       // "trial" | "ai_race"
  raceFormat: "straight",     // "qualify_race" | "straight"
  placementMode: "random",    // "random" | "choose"
  chosenSlot: 4,              // 1-indexed P1..gridSize
  gridSize: 6,                // 4 | 6 | 8 total cars (player + 3..7 AI)
  laps: 3,                    // 3 | 5 | 10
  skillMode: "adaptive",      // "adaptive" | "rookie" | "club" | "pro" | "alien"
  aggressionPreset: "realistic", // "realistic" | "clean" | "balanced" | "aggressive"
});

const FALLBACK_RIVALS = [
  { id: "ai-1", teamId: "kronos", name: "Lukas Brenner", code: "BRE", number: 11, team: "Kronos Aeroworks", colorHex: 0xeef2f8, accentHex: 0x0e52c8, helmetHex: 0xf4f7fc, skill: 0.93, aggression: 0.42, optimism: 0.78, smoothness: 0.90, consistency: 0.92, defensiveBias: 0.48, draftingAffinity: 0.74, wetSkill: 0.95, style: "clean", bio: "Clinical apex precision and smooth exit traction." },
  { id: "ai-2", teamId: "solara", name: "Mateo Alvarez", code: "ALV", number: 4, team: "Solara Papaya GP", colorHex: 0xf26a10, accentHex: 0x1ce4f2, helmetHex: 0xffd230, skill: 0.91, aggression: 0.78, optimism: 0.88, smoothness: 0.68, consistency: 0.84, defensiveBias: 0.62, draftingAffinity: 0.86, wetSkill: 0.89, style: "late_braker", bio: "Deep threshold braker hunting inside gaps." },
  { id: "ai-3", teamId: "thornhill", name: "Callum Fraser", code: "FRA", number: 18, team: "Thornhill British Works", colorHex: 0x09583e, accentHex: 0xc9f227, helmetHex: 0x14b878, skill: 0.89, aggression: 0.64, optimism: 0.70, smoothness: 0.82, consistency: 0.88, defensiveBias: 0.90, draftingAffinity: 0.68, wetSkill: 0.90, style: "defensive", bio: "Single-move inside defender; rewards clean switchbacks." },
  { id: "ai-4", teamId: "kurokawa", name: "Kenji Sato", code: "SAT", number: 63, team: "Kurokawa Racing", colorHex: 0xf4f5f8, accentHex: 0xdc1c26, helmetHex: 0xf4f5f8, skill: 0.87, aggression: 0.58, optimism: 0.80, smoothness: 0.84, consistency: 0.89, defensiveBias: 0.55, draftingAffinity: 0.92, wetSkill: 0.89, style: "opportunistic", bio: "Patient slipstream predator down long straights." },
  { id: "ai-5", teamId: "nocturne", name: "Soren Lindqvist", code: "LIN", number: 77, team: "Nocturne Gold Special", colorHex: 0x0d1016, accentHex: 0xe4ba52, helmetHex: 0x161a24, skill: 0.85, aggression: 0.88, optimism: 0.91, smoothness: 0.56, consistency: 0.80, defensiveBias: 0.76, draftingAffinity: 0.82, wetSkill: 0.83, style: "charger", bio: "Relentless elbows-out charger on curbs and exits." },
  { id: "ai-6", teamId: "marlin", name: "Claire Moreau", code: "MOR", number: 14, team: "Marlin Heritage", colorHex: 0x4eb8e8, accentHex: 0xf46e18, helmetHex: 0x4eb8e8, skill: 0.83, aggression: 0.34, optimism: 0.72, smoothness: 0.92, consistency: 0.93, defensiveBias: 0.42, draftingAffinity: 0.78, wetSkill: 0.88, style: "clean", bio: "Silky trail-braker with elite wet consistency." },
  { id: "ai-7", teamId: "hyperion", name: "Marco Bellini", code: "BEL", number: 31, team: "Hyperion Brawnworks", colorHex: 0xcfd6e0, accentHex: 0xc8ff1a, helmetHex: 0xc8ff1a, skill: 0.81, aggression: 0.70, optimism: 0.84, smoothness: 0.74, consistency: 0.85, defensiveBias: 0.68, draftingAffinity: 0.88, wetSkill: 0.82, style: "opportunistic", bio: "Strikes immediately on missed apexes ahead." },
];

/** Compute exact world pose & track coordinates for FIA staggered starting grid slot 0..7 (matches track.js). */
export function computeGridSlot(track, slotIndex, trackGeom) {
  const n = track.S;
  const slot = Math.max(0, Math.min(7, slotIndex | 0));
  const idxBack = (n - 3 - slot * 3 + n * 4) % n;
  const c = track.center[idxBack];
  const u = track.up[idxBack];
  const t = track.tangent[idxBack];
  // side = normalize(up x tangent), +side = driver left
  let sx = u[1] * t[2] - u[2] * t[1];
  let sy = u[2] * t[0] - u[0] * t[2];
  let sz = u[0] * t[1] - u[1] * t[0];
  const sl = Math.hypot(sx, sy, sz) || 1;
  sx /= sl; sy /= sl; sz /= sl;

  const lat = (slot % 2 === 0 ? -1 : 1) * Math.min(2.35, track.width[idxBack] * 0.23);
  const wx = c[0] + sx * lat;
  const wy = c[1] + sy * lat + 0.90; // matches vehicle.c spawn height (+0.90 m along up)
  const wz = c[2] + sz * lat;
  const yaw = Math.atan2(t[0], t[2]);
  const sMeters = trackGeom ? trackGeom.cumS[idxBack] : idxBack * 2.5;

  return {
    slot,
    sampleIdx: idxBack,
    s: sMeters,
    lat,
    pos: [wx, wy, wz],
    groundY: c[1] + sy * lat,
    yaw,
  };
}

/** Precompute O(1) track arclength table, curvature, racing line & unit frames for fast 400 Hz AI queries. */
export function buildTrackKinematics(track) {
  const S = track.S;
  const cumS = new Float64Array(S);
  const segLen = new Float64Array(S);
  const sideX = new Float32Array(S);
  const sideY = new Float32Array(S);
  const sideZ = new Float32Array(S);
  let total = 0;
  for (let i = 0; i < S; i++) {
    cumS[i] = total;
    const a = track.center[i];
    const b = track.center[(i + 1) % S];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    segLen[i] = d > 1e-4 ? d : 2.5;
    total += segLen[i];

    const u = track.up[i];
    const t = track.tangent[i];
    let sx = u[1] * t[2] - u[2] * t[1];
    let sy = u[2] * t[0] - u[0] * t[2];
    let sz = u[0] * t[1] - u[1] * t[0];
    const sl = Math.hypot(sx, sy, sz) || 1;
    sideX[i] = sx / sl;
    sideY[i] = sy / sl;
    sideZ[i] = sz / sl;
  }
  const kappa = smoothedCurvature(track, 7);
  const { lineOff } = circuitGuide(track);
  const baseDrySpeeds = speedPlan(track, 10.6, 11.4);
  const baseWetSpeeds = speedPlan(track, 7.6, 8.2);
  // Reference benchmark lap time at 1.00 skill (seconds)
  let refDrySec = 0;
  let refWetSec = 0;
  for (let i = 0; i < S; i++) {
    refDrySec += segLen[i] / Math.max(10, baseDrySpeeds[i]);
    refWetSec += segLen[i] / Math.max(8, baseWetSpeeds[i]);
  }
  return {
    S,
    totalLen: total,
    avgStep: total / S,
    cumS,
    segLen,
    sideX,
    sideY,
    sideZ,
    kappa,
    lineOff,
    baseDrySpeeds,
    baseWetSpeeds,
    refDryMs: Math.round(refDrySec * 1000),
    refWetMs: Math.round(refWetSec * 1000),
  };
}

function sampleTrackAtS(track, geom, sRaw, out) {
  const S = geom.S;
  const s = wrapS(sRaw, geom.totalLen);
  let idx = Math.floor(s / geom.avgStep) % S;
  // Refine exact segment index around estimated station (typically 0-2 steps)
  for (let k = 0; k < 10; k++) {
    const lo = geom.cumS[idx];
    const hi = lo + geom.segLen[idx];
    if (s >= lo && s <= hi) break;
    if (s < lo) idx = (idx - 1 + S) % S;
    else idx = (idx + 1) % S;
  }
  const next = (idx + 1) % S;
  const f = clamp((s - geom.cumS[idx]) / geom.segLen[idx], 0, 1);
  const c0 = track.center[idx], c1 = track.center[next];
  const u0 = track.up[idx], u1 = track.up[next];
  const t0 = track.tangent[idx], t1 = track.tangent[next];

  out.idx = idx;
  out.cx = c0[0] + (c1[0] - c0[0]) * f;
  out.cy = c0[1] + (c1[1] - c0[1]) * f;
  out.cz = c0[2] + (c1[2] - c0[2]) * f;
  out.ux = u0[0] + (u1[0] - u0[0]) * f;
  out.uy = u0[1] + (u1[1] - u0[1]) * f;
  out.uz = u0[2] + (u1[2] - u0[2]) * f;
  out.tx = t0[0] + (t1[0] - t0[0]) * f;
  out.ty = t0[1] + (t1[1] - t0[1]) * f;
  out.tz = t0[2] + (t1[2] - t0[2]) * f;
  out.sx = geom.sideX[idx] + (geom.sideX[next] - geom.sideX[idx]) * f;
  out.sy = geom.sideY[idx] + (geom.sideY[next] - geom.sideY[idx]) * f;
  out.sz = geom.sideZ[idx] + (geom.sideZ[next] - geom.sideZ[idx]) * f;
  out.width = track.width[idx] + (track.width[next] - track.width[idx]) * f;
  out.kappa = geom.kappa[idx] + (geom.kappa[next] - geom.kappa[idx]) * f;
  out.lineOff = geom.lineOff[idx] + (geom.lineOff[next] - geom.lineOff[idx]) * f;
  return out;
}

function projectWorldToTrack(track, geom, wx, wz, hintIdx = 0) {
  const S = geom.S;
  let bestI = ((hintIdx % S) + S) % S;
  let bestD2 = Infinity;
  // Local ±24 window first; fall back to full scan if far
  for (let k = -24; k <= 24; k++) {
    const i = (bestI + k + S) % S;
    const c = track.center[i];
    const dx = wx - c[0], dz = wz - c[2];
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) { bestD2 = d2; bestI = i; }
  }
  if (bestD2 > 45 * 45) {
    for (let i = 0; i < S; i++) {
      const c = track.center[i];
      const dx = wx - c[0], dz = wz - c[2];
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; bestI = i; }
    }
  }
  const c = track.center[bestI];
  const t = track.tangent[bestI];
  const dx = wx - c[0], dz = wz - c[2];
  const lon = dx * t[0] + dz * t[2];
  const lat = dx * geom.sideX[bestI] + dz * geom.sideZ[bestI];
  return {
    idx: bestI,
    s: wrapS(geom.cumS[bestI] + lon, geom.totalLen),
    lat,
  };
}

/** Deterministic local fallback matching worker/src/ai-race.ts schema when offline. */
export function buildLocalFallbackGrid(req) {
  const rivalCount = Math.round(clamp((req.gridSize ?? 6) - 1, 3, 7));
  const mode = req.skillMode ?? "adaptive";
  const base = mode === "rookie" ? 0.76
    : mode === "club" ? 0.86
      : mode === "pro" ? 0.96
        : mode === "alien" ? 1.04
          : clamp(req.playerProfile?.recentSkill ?? 0.89, 0.72, 1.06);
  const preset = req.aggressionPreset ?? "realistic";
  const scaleAgg = (raw) =>
    preset === "clean" ? clamp(raw * 0.58, 0.14, 0.50)
      : preset === "balanced" ? clamp(0.28 + raw * 0.45, 0.28, 0.72)
        : preset === "aggressive" ? clamp(0.55 + raw * 0.42, 0.55, 0.96)
          : clamp(raw, 0.15, 0.95);
  const rivals = [];
  for (let i = 0; i < rivalCount; i++) {
    const p = FALLBACK_RIVALS[i % FALLBACK_RIVALS.length];
    const frac = rivalCount > 1 ? i / (rivalCount - 1) : 0.5;
    const skill = clamp(base + (0.5 - frac) * 0.08, 0.62, 1.08);
    rivals.push({
      ...p,
      skill: +skill.toFixed(3),
      aggression: +scaleAgg(p.aggression).toFixed(3),
      defensiveBias: +scaleAgg(p.defensiveBias).toFixed(3),
    });
  }
  rivals.sort((a, b) => b.skill - a.skill);
  return {
    source: "local-offline-fallback",
    model: "apex-local-strategist",
    trackBrief: "Multi-car AI grid active — use slipstream tow down straights and cover the inside into braking zones.",
    raceEngineerIntro: mode === "adaptive"
      ? "Adaptive AI active: rival pace converges naturally to your speed without artificial rubber-banding."
      : `${mode.toUpperCase()} AI grid locked and ready for lights out.`,
    rivals,
  };
}

/** Fetch AI rival grid from Cloudflare Workers AI (/api/ai/grid) with fast timeout & offline fallback. */
export async function fetchAIGrid(req, timeoutMs = 4500) {
  if (typeof fetch !== "function") return buildLocalFallbackGrid(req);
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const resp = await fetch("/api/ai/grid", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(req),
      signal: ctrl?.signal,
    });
    if (!resp.ok) return buildLocalFallbackGrid(req);
    const data = await resp.json();
    if (!data || !Array.isArray(data.rivals) || data.rivals.length === 0) {
      return buildLocalFallbackGrid(req);
    }
    return data;
  } catch {
    return buildLocalFallbackGrid(req);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Fetch post-lap adaptive telemetry adjustment & Race Engineer radio from Cloudflare Workers AI (/api/ai/adapt). */
export async function fetchAIAdapt(req, timeoutMs = 2200) {
  if (typeof fetch !== "function") return null;
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const resp = await fetch("/api/ai/adapt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(req),
      signal: ctrl?.signal,
    });
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Build a lightweight 2D canvas broadcast tag sprite ("P2 · BRE") for AI cars (optional / clean). */
function createRivalTagSprite(code, colorHex) {
  if (typeof document === "undefined") return null;
  const cv = document.createElement("canvas");
  cv.width = 256;
  cv.height = 64;
  const ctx = cv.getContext("2d");
  if (!ctx) return null;
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    opacity: 0.88,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(1.18, 0.30, 1);
  sprite.position.set(0, 1.42, 0);

  const hexCss = "#" + (colorHex >>> 0).toString(16).padStart(6, "0");
  let lastLabel = "";
  const redraw = (pos, tagCode) => {
    const key = `${pos}|${tagCode}`;
    if (key === lastLabel) return;
    lastLabel = key;
    ctx.clearRect(0, 0, 256, 64);
    ctx.fillStyle = "rgba(8, 13, 22, 0.82)";
    ctx.beginPath();
    ctx.roundRect(12, 10, 232, 44, 8);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = hexCss;
    ctx.fillRect(18, 16, 8, 32);
    ctx.font = "700 24px 'JetBrains Mono', monospace";
    ctx.fillStyle = "#59e1d6";
    ctx.textBaseline = "middle";
    ctx.fillText(`P${pos}`, 36, 33);
    ctx.font = "700 26px 'Titillium Web', sans-serif";
    ctx.fillStyle = "#f5f8fc";
    ctx.fillText(tagCode, 96, 33);
    tex.needsUpdate = true;
  };
  redraw(1, code);
  sprite.userData.redraw = redraw;
  return sprite;
}

/**
 * Full multi-car AI Race controller: owns rival physics, car-to-car collisions,
 * FIA grid staging, slipstream tow, adaptive pace, live classification & 3D fleet.
 */
export class AIRaceManager {
  constructor(track, { scene = null, heroAssets = null, sampleGroundHeight = null, pitLane = null, onCarContact = null, onRadio = null, onLapProgress = null } = {}) {
    this.track = track;
    this.geom = buildTrackKinematics(track);
    this.scene = scene;
    this.heroAssets = heroAssets;
    this.sampleGroundHeight = sampleGroundHeight;
    this.pitLane = pitLane || null;
    this.onCarContact = onCarContact;
    this.onRadio = onRadio;
    this.onLapProgress = onLapProgress;

    this.active = false;
    this.phase = "idle"; // "idle" | "qualifying" | "grid_lights" | "racing" | "finished"
    this.wet = false;
    this.settings = { ...DEFAULT_RACE_SETTINGS };
    this.gridMeta = null;
    this.totalLaps = 3;
    this.playerGridSlot = 0; // 0-indexed (0 = P1 Pole)
    this.playerLap = 1;
    this.playerProgress = 0;
    this.playerTotalDist = 0;
    this.playerLapStartMs = 0;
    this.playerBestLapMs = null;
    this.playerFinishTimeMs = null;
    this.playerHintIdx = 0;
    this.playerPrevProgress = 0;
    this.playerPassedHalf = false;
    this.raceElapsedMs = 0;
    this.lapOffTracks = 0;
    this.lapContacts = 0;
    this.totalContacts = 0;
    this.contactCooldowns = new Float32Array(8);
    this.adaptiveSkillOffset = 0;
    this.adaptiveBaseSkill = 0.89;
    this.lastAdaptLap = 0;
    this.playerDraftDrag = 1.0;
    this.playerDraftAero = 1.0;

    /** @type {Array<any>} */
    this.cars = [];
    this.playerTeam = resolveTeamLivery(DEFAULT_TEAM_ID);
    this._meshPool = new Map(); // teamId -> prebuilt THREE.Group
    this._sampleBuf = { idx: 0, cx: 0, cy: 0, cz: 0, ux: 0, uy: 1, uz: 0, tx: 0, ty: 0, tz: 1, sx: 1, sy: 0, sz: 0, width: 12, kappa: 0, lineOff: 0 };
    this._nearestScratch = [];
    this._minimapScratch = [];
    this._standingsScratch = [];
  }

  /** Pre-allocate distinct fictional team AI car meshes so mid-drive WebGL compiles stay strictly 0! */
  ensureFleetPool(profiles = FALLBACK_RIVALS) {
    if (!this.scene) return;
    for (let i = 0; i < profiles.length; i++) {
      const p = profiles[i];
      const team = resolveTeamLivery(p.teamId ?? p);
      const key = team.id;
      if (this._meshPool.has(key)) continue;
      const mesh = buildCar(team, 1, true, false, this.heroAssets);
      mesh.visible = false;
      const badgeHex = team.id === "nocturne" ? team.accentHex : team.primaryHex;
      const tag = createRivalTagSprite(p.code ?? team.code, badgeHex);
      if (tag) {
        mesh.add(tag);
        mesh.userData.tagSprite = tag;
      }
      this.scene.add(mesh);
      this._meshPool.set(key, mesh);
    }
  }

  /** Hide all AI cars cleanly when returning to Time Trial or Menu. */
  deactivate() {
    this.active = false;
    this.phase = "idle";
    this.playerDraftDrag = 1.0;
    this.playerDraftAero = 1.0;
    for (const mesh of this._meshPool.values()) {
      mesh.visible = false;
    }
    this.cars.length = 0;
  }

  /** Prepare an AI grid (uses Cloudflare Workers AI response or fallback) and compute standing grid poses. */
  setupRace(gridResponse, settings = {}, { wet = false, qualifyingLapMs = null, playerTeamId = DEFAULT_TEAM_ID } = {}) {
    this.settings = { ...DEFAULT_RACE_SETTINGS, ...settings };
    this.wet = !!wet;
    this.totalLaps = Math.max(1, Math.min(20, Number(this.settings.laps) || 3));
    this.playerTeam = resolveTeamLivery(playerTeamId);
    this.gridMeta = gridResponse ?? buildLocalFallbackGrid(this.settings);
    const rawRivals = this.gridMeta.rivals ?? [];
    // Guarantee every AI rival wears a unique fictional team livery distinct from the player's chosen team!
    const distinctRivalTeams = getRivalTeamLiveries(this.playerTeam.id);
    const rivals = rawRivals.map((r, idx) => {
      const t = distinctRivalTeams[idx % distinctRivalTeams.length];
      return {
        ...r,
        teamId: t.id,
        team: t.name,
        colorHex: t.primaryHex,
        accentHex: t.accentHex,
        helmetHex: t.helmetHex,
        number: t.number,
      };
    });
    const totalCars = rivals.length + 1;

    // Determine player starting grid slot (0-indexed: 0 = P1 Pole)
    if (qualifyingLapMs && qualifyingLapMs > 15_000) {
      // Seed grid slot strictly from real qualifying lap vs rival expected qualifying pace!
      const refMs = this.wet ? this.geom.refWetMs : this.geom.refDryMs;
      const playerPaceSkill = clamp(refMs / qualifyingLapMs, 0.62, 1.12);
      if (this.settings.skillMode === "adaptive") {
        // Calibrate rival grid cleanly around player's real qualifying lap!
        const avgRival = rivals.reduce((a, r) => a + r.skill, 0) / Math.max(1, rivals.length);
        const shift = clamp(playerPaceSkill - avgRival, -0.18, 0.18);
        for (const r of rivals) {
          r.skill = +clamp(r.skill + shift, 0.62, 1.09).toFixed(3);
        }
      }
      let slot = 0;
      for (const r of rivals) {
        const effSkill = this.wet ? r.wetSkill : r.skill;
        if (effSkill > playerPaceSkill) slot++;
      }
      this.playerGridSlot = clamp(slot, 0, totalCars - 1);
    } else if (this.settings.placementMode === "choose") {
      this.playerGridSlot = clamp((Number(this.settings.chosenSlot) || 1) - 1, 0, totalCars - 1);
    } else {
      // Random grid placement (P1..P_N)
      this.playerGridSlot = Math.floor(Math.random() * totalCars);
    }

    this.ensureFleetPool(rivals);
    for (const mesh of this._meshPool.values()) mesh.visible = false;

    this.cars = [];
    this.adaptiveBaseSkill = rivals.reduce((a, r) => a + r.skill, 0) / Math.max(1, rivals.length);
    this.adaptiveSkillOffset = 0;
    this.lastAdaptLap = 0;

    // Assign remaining staggered grid slots to rivals ordered by skill
    const sortedRivals = [...rivals].sort((a, b) => b.skill - a.skill);
    let rCursor = 0;
    for (let slot = 0; slot < totalCars; slot++) {
      if (slot === this.playerGridSlot) continue;
      const prof = sortedRivals[rCursor++];
      if (!prof) continue;
      const pose = computeGridSlot(this.track, slot, this.geom);
      const mesh = this._meshPool.get(prof.teamId) ?? null;
      if (mesh) mesh.visible = true;

      // Per-driver speed plan tuned by Optimism (braking depth) + Skill + Wet Skill
      const effSkill = this.wet ? (prof.wetSkill ?? prof.skill) : prof.skill;
      const latG = (this.wet ? 7.3 : 10.2) * (0.78 + 0.28 * effSkill) * (0.94 + 0.09 * prof.optimism);
      const brkG = (this.wet ? 7.8 : 11.0) * (0.80 + 0.25 * effSkill) * (0.90 + 0.16 * prof.optimism);
      const plan = speedPlan(this.track, latG, brkG);

      // Initial negative progress offset behind start/finish line so start-line crossing opens Lap 1 cleanly
      const distBehindStart = signedDeltaS(pose.s, 0, this.geom.totalLen); // positive meters behind line
      const towerHex = prof.teamId === "nocturne" ? prof.accentHex : prof.colorHex;
      const carState = {
        idx: this.cars.length,
        profile: prof,
        hexCss: "#" + (towerHex >>> 0).toString(16).padStart(6, "0"),
        mesh,
        gridSlot: slot,
        s: pose.s,
        lat: pose.lat,
        targetLat: pose.lat,
        v: 0,
        vLat: 0,
        yaw: pose.yaw,
        slipYaw: 0,
        steerRad: 0,
        spinRad: 0,
        pitch: 0,
        roll: 0,
        gear: 1,
        rpm: 3800,
        throttle: 0,
        brake: 1,
        brakeGlow: 0,
        draftLevel: 0,
        damage: 0,
        spinTimer: 0,
        spinVelYaw: 0,
        launchDelay: 0.13 + (1 - prof.optimism) * 0.18 + ((slot * 37) % 11) * 0.012,
        launchElapsed: 0,
        tactic: "hold",
        skillBonus: 0,
        aggressionBonus: 0,
        defensiveBonus: 0,
        defendTimer: 0,
        defendLat: 0,
        noisePhase: (slot + 1) * 1.93,
        lap: 1,
        totalDist: -Math.max(0, distBehindStart),
        prevS: pose.s,
        passedHalf: false,
        finished: false,
        finishTimeMs: null,
        pos: [pose.pos[0], pose.groundY, pose.pos[2]],
        vel: [0, 0, 0],
        plan,
        racePos: slot + 1,
        gapSec: 0,
        pitPhase: "track", // "track" | "entering" | "pitting" | "exiting"
        pitTimer: 0,
        pitProg: 0,
        pitBoxAlong: (() => {
          const rivalBoxes = (this.pitLane?.boxes || []).filter((b) => !b.isPlayer);
          return rivalBoxes.length ? rivalBoxes[this.cars.length % rivalBoxes.length].along : 0;
        })(),
      };
      this.cars.push(carState);
      this._syncCarVisual(carState, 0.016, false);
    }

    const playerPose = computeGridSlot(this.track, this.playerGridSlot, this.geom);
    const playerBehind = signedDeltaS(playerPose.s, 0, this.geom.totalLen);
    this.playerHintIdx = playerPose.sampleIdx;
    this.playerLap = 1;
    this.playerProgress = 0;
    this.playerTotalDist = -Math.max(0, playerBehind);
    this.playerPrevProgress = 0;
    this.playerPassedHalf = false;
    this.playerLapStartMs = 0;
    this.playerBestLapMs = null;
    this.playerFinishTimeMs = null;
    this.raceElapsedMs = 0;
    this.lapOffTracks = 0;
    this.lapContacts = 0;
    this.totalContacts = 0;
    this.contactCooldowns.fill(0);
    this.playerDraftDrag = 1.0;
    this.playerDraftAero = 1.0;
    this.active = true;
    this.phase = "grid_lights";

    return {
      playerPose,
      playerGridPos: this.playerGridSlot + 1,
      totalCars,
      rivals: sortedRivals,
    };
  }

  /** Release standing start brakes on FIA Lights Out! */
  goGreen() {
    if (!this.active) return;
    this.phase = "racing";
    this.raceElapsedMs = 0;
    this.playerLapStartMs = 0;
  }

  /** Step all AI cars + car-to-car collision solver + slipstream at 400 Hz (dt = 0.0025 s). */
  stepPhysics(dt, playerSim, playerState, isOffTrack = false) {
    if (!this.active) return;
    if (isOffTrack && this.phase === "racing") this.lapOffTracks += dt;

    for (let i = 0; i < this.contactCooldowns.length; i++) {
      if (this.contactCooldowns[i] > 0) this.contactCooldowns[i] = Math.max(0, this.contactCooldowns[i] - dt);
    }

    // Track player continuous race distance & lap crossings
    const pProj = projectWorldToTrack(this.track, this.geom, playerState.pos[0], playerState.pos[2], this.playerHintIdx);
    this.playerHintIdx = pProj.idx;
    const prevS = wrapS(this.playerTotalDist, this.geom.totalLen);
    let dsPlayer = signedDeltaS(prevS, pProj.s, this.geom.totalLen);
    if (Math.abs(dsPlayer) > 60) dsPlayer = 0;

    if (this.phase === "racing") {
      this.raceElapsedMs += dt * 1000;
      this.playerTotalDist += dsPlayer;
      const frac = wrapS(pProj.s, this.geom.totalLen) / this.geom.totalLen;
      if (frac > 0.35 && frac < 0.72) this.playerPassedHalf = true;
      if (this.playerPassedHalf && this.playerPrevProgress > 0.80 && frac < 0.20) {
        const lapMs = Math.round(this.raceElapsedMs - this.playerLapStartMs);
        if (lapMs > 12_000) {
          if (this.playerBestLapMs === null || lapMs < this.playerBestLapMs) this.playerBestLapMs = lapMs;
          const completedLap = this.playerLap;
          this.playerLapStartMs = this.raceElapsedMs;
          this.playerPassedHalf = false;
          if (completedLap >= this.totalLaps) {
            this.playerFinishTimeMs = Math.round(this.raceElapsedMs);
            this.phase = "finished";
            this.onLapProgress?.({ type: "race_finished", lap: completedLap, lapMs, standings: this.getStandings() });
          } else {
            this.playerLap = completedLap + 1;
            this._triggerAdaptiveUpdate(completedLap, lapMs);
            this.onLapProgress?.({ type: "lap_complete", lap: completedLap, nextLap: this.playerLap, lapMs });
          }
        }
      }
      this.playerPrevProgress = frac;
      this.playerProgress = frac;
    }

    // Build compact obstacle list (player + all AI cars) for racecraft spatial awareness
    const pSpeed = Math.hypot(playerState.linVel[0], playerState.linVel[2]);
    let playerDraftBest = 0;

    // Step each AI rival
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (this.phase === "grid_lights") {
        // Revving on grid before lights out
        c.rpm = 3800 + 650 * Math.sin(this.raceElapsedMs * 0.015 + i * 1.4);
        c.throttle = 0.35;
        c.brake = 1;
        continue;
      }

      if (c.launchElapsed < c.launchDelay) {
        c.launchElapsed += dt;
        c.rpm = 4600;
        c.throttle = 0.65;
        c.brake = 0.4;
        continue;
      }

      const sample = sampleTrackAtS(this.track, this.geom, c.s, this._sampleBuf);
      const halfW = sample.width * 0.5;
      const maxLat = Math.max(2.0, halfW - 1.15);
      const prof = c.profile;
      const effAgg = clamp(prof.aggression + c.aggressionBonus, 0.12, 0.98);
      const effDef = clamp(prof.defensiveBias + c.defensiveBonus, 0.10, 0.98);
      const effSkill = clamp(
        (this.wet ? prof.wetSkill : prof.skill) + this.adaptiveSkillOffset + c.skillBonus,
        0.58,
        1.10,
      );

      // 1. Spin / incident recovery dynamics
      if (c.spinTimer > 0) {
        c.spinTimer = Math.max(0, c.spinTimer - dt);
        c.v = Math.max(0, c.v - (this.wet ? 8.5 : 11.5) * dt);
        c.slipYaw += c.spinVelYaw * dt;
        c.spinVelYaw *= Math.exp(-3.4 * dt);
        c.vLat *= Math.exp(-2.8 * dt);
        c.lat = clamp(c.lat + c.vLat * dt, -(halfW + 4.5), halfW + 4.5);
        const dsSpin = c.v * Math.cos(c.slipYaw) * dt;
        c.s = wrapS(c.s + dsSpin, this.geom.totalLen);
        c.totalDist += dsSpin;
        c.throttle = 0;
        c.brake = 0.85;
        if (c.spinTimer <= 0) {
          c.slipYaw *= 0.25;
          c.spinVelYaw = 0;
        }
        this._updateCarWorldPos(c, sample);
        continue;
      }

      // Smooth yaw recovery after light bumps
      c.slipYaw *= Math.exp(-6.5 * dt);

      // 1b. Realistic AI Rival Pit Stops (heavily damaged rivals box for repairs at 80 km/h in multi-lap races!)
      if (this.pitLane && this.pitLane.waypoints?.length >= 4) {
        if (c.pitPhase === "track" && c.damage > 0.45 && c.lap < this.totalLaps) {
          const entryS = this.geom.cumS[this.pitLane.entryTrackIdx % this.geom.S];
          const dsToEntry = signedDeltaS(c.s, entryS, this.geom.totalLen);
          if (dsToEntry >= -8 && dsToEntry <= 14) {
            c.pitPhase = "entering";
            c.pitProg = 0;
            c.pitTimer = 0;
            this.onRadio?.(`${prof.name} entering pit lane for damage repairs.`, "pit-control");
          }
        }
        if (c.pitPhase !== "track") {
          const wps = this.pitLane.waypoints;
          const totalSegs = wps.length - 1;
          const pitLimit = this.pitLane.speedLimitMps; // 80 km/h
          if (c.pitPhase === "pitting") {
            c.v = Math.max(0, c.v - 18 * dt);
            c.throttle = 0;
            c.brake = 0.85;
            c.pitTimer -= dt;
            if (c.pitTimer <= 0) {
              c.damage = 0;
              c.pitPhase = "exiting";
            }
          } else {
            const targetPitV = c.pitPhase === "entering" ? pitLimit * 0.94 : pitLimit * 0.98;
            c.v = clamp(c.v + clamp((targetPitV - c.v) * 4.5, -14, 9) * dt, 4, pitLimit);
            c.throttle = c.v < targetPitV ? 0.45 : 0.15;
            c.brake = c.v > targetPitV + 1.0 ? 0.55 : 0;
            // Advance smoothly along pitLane.waypoints by meters traveled
            let segIdx = Math.min(totalSegs - 1, Math.floor(c.pitProg));
            const a = wps[segIdx], b = wps[segIdx + 1];
            const segDist = Math.max(0.5, Math.hypot(b[0] - a[0], b[2] - a[2]));
            const dsPit = c.v * dt;
            c.pitProg += dsPit / segDist;
            c.totalDist += dsPit;
            if (c.pitPhase === "entering") {
              const curP = wps[Math.min(totalSegs, Math.floor(c.pitProg))];
              const alongPit = (curP[0] - this.pitLane.base[0]) * this.pitLane.th0[0] + (curP[2] - this.pitLane.base[2]) * this.pitLane.th0[2];
              if (alongPit >= c.pitBoxAlong - 1.2) {
                c.pitPhase = "pitting";
                c.pitTimer = 3.0;
              }
            }
            if (c.pitProg >= totalSegs) {
              // Blend cleanly back onto racing track at pitLane.exitTrackIdx!
              const exitIdx = this.pitLane.exitTrackIdx % this.geom.S;
              c.pitPhase = "track";
              c.s = this.geom.cumS[exitIdx];
              c.lat = this.pitLane.sideOut * (this.track.width[exitIdx] * 0.5 - 1.6);
              c.passedHalf = false;
              if (!c.finished && c.lap < this.totalLaps) c.lap++;
            }
          }
          if (c.pitPhase !== "track") {
            const segIdx = Math.min(totalSegs - 1, Math.floor(c.pitProg));
            const fSeg = clamp(c.pitProg - segIdx, 0, 1);
            const a = wps[segIdx], b = wps[segIdx + 1];
            const wx = a[0] + (b[0] - a[0]) * fSeg;
            const wz = a[2] + (b[2] - a[2]) * fSeg;
            const gy = this.sampleGroundHeight ? this.sampleGroundHeight(wx, wz) : (a[1] + (b[1] - a[1]) * fSeg);
            const tx = b[0] - a[0], tz = b[2] - a[2];
            const tLen = Math.hypot(tx, tz) || 1;
            c.pos[0] = wx;
            c.pos[1] = Number.isFinite(gy) ? gy : a[1];
            c.pos[2] = wz;
            c.yaw = Math.atan2(tx / tLen, tz / tLen);
            c.vel[0] = (tx / tLen) * c.v;
            c.vel[1] = 0;
            c.vel[2] = (tz / tLen) * c.v;
            c.spinRad = (c.spinRad + (c.v / WHEEL_RADIUS) * dt) % (Math.PI * 2);
            c.gear = Math.max(1, Math.min(2, Math.round(c.v / 14) + 1));
            c.rpm = clamp(1800 + c.v * 210, 1200, 6200);
            continue;
          }
        }
      }

      // 2. Ideal racing line + organic human micro-variation (consistency)
      c.noisePhase += dt * (0.28 + (1 - prof.smoothness) * 0.35);
      const microVar = (1 - prof.consistency) * 0.55 * Math.sin(c.noisePhase) + (1 - prof.smoothness) * 0.22 * Math.sin(c.noisePhase * 2.7);
      let desiredLat = clamp((this.wet ? 0.30 : 0.62) * sample.lineOff + microVar, -maxLat, maxLat);

      // 3. Spatial multi-car racecraft awareness (Player + all other AI cars)
      let speedCap = Infinity;
      let slipstream = 0;
      let sideBlockedL = false;
      let sideBlockedR = false;
      let squeezeLat = desiredLat;
      let hasSqueeze = false;

      const minGapLat = 2.04 + (1 - effAgg) * 0.56; // 2.04 m (aggressive) to 2.60 m (clean!)
      const checkOther = (otherS, otherLat, otherV, otherSpinning) => {
        const ds = signedDeltaS(c.s, otherS, this.geom.totalLen); // + = other car is AHEAD
        const dLat = otherLat - c.lat; // + = other car is to our LEFT
        const absDLat = Math.abs(dLat);

        // Slipstream tow detection (3.5 m .. 30 m ahead in narrow wake)
        if (ds > 3.5 && ds < 30.0 && absDLat < 1.85 && otherV > 22) {
          const tow = (1 - (ds - 3.5) / 26.5) * (1 - absDLat / 1.85);
          if (tow > slipstream) slipstream = tow;
        }

        // Side-by-side overlap ("Leave racing room!")
        if (Math.abs(ds) < 5.1) {
          if (dLat >= 0) sideBlockedL = true;
          else sideBlockedR = true;
          if (absDLat < minGapLat) {
            const pushDir = dLat >= 0 ? -1 : 1;
            const safeLat = clamp(otherLat + pushDir * minGapLat, -maxLat, maxLat);
            squeezeLat = hasSqueeze ? 0.5 * (squeezeLat + safeLat) : safeLat;
            hasSqueeze = true;
          }
          // Slightly lift on outside of tight corner if low aggression & squeezed
          if (effAgg < 0.45 && ds > 0.5 && Math.abs(sample.kappa) > 0.015) {
            speedCap = Math.min(speedCap, otherV * 0.985);
          }
          return;
        }

        // Approaching slower or spun car ahead -> draft then pull out to overtake!
        if (ds > 4.8 && ds < 28.0) {
          const closing = c.v - otherV;
          if (otherSpinning || otherV < 14 || closing > 1.2 || (ds < 14 && absDLat < 2.1)) {
            if (absDLat < 2.25) {
              // Choose wider side, biased toward inside of upcoming corner!
              const upcomingK = this.geom.kappa[(sample.idx + 12) % this.geom.S];
              const leftRoom = maxLat - otherLat;
              const rightRoom = otherLat - (-maxLat);
              const preferLeft = upcomingK > 0.008 ? leftRoom > 2.2 : (upcomingK < -0.008 ? !(rightRoom > 2.2) : leftRoom >= rightRoom);
              const passSign = preferLeft && leftRoom > 1.9 ? 1 : (rightRoom > 1.9 ? -1 : (leftRoom >= rightRoom ? 1 : -1));
              const passLat = clamp(otherLat + passSign * (minGapLat + 0.35), -maxLat, maxLat);

              // Draft patiently if far & high draftingAffinity before pulling out
              const pullOutDist = 11.5 + prof.draftingAffinity * 7.5 + (otherSpinning ? 12 : 0);
              if (ds < pullOutDist || otherSpinning) {
                desiredLat = passLat;
              } else if (prof.draftingAffinity > 0.55) {
                desiredLat = clamp(otherLat, -maxLat, maxLat); // tuck into slipstream!
              }

              // Avoid rear-ending if boxed in right behind slower car
              if (ds < 7.2 && absDLat < 1.85 && closing > 0.5) {
                const margin = Math.max(0.1, ds - 4.7);
                const safeV = Math.max(0, otherV - 0.6 + margin * 0.85);
                speedCap = Math.min(speedCap, safeV);
              }
            }
          }
        }

        // Defensive single-move inside line cover when rival is attacking closely from behind!
        if (ds < -3.5 && ds > -13.5 && effDef > 0.52 && c.defendTimer <= 0 && Math.abs(sample.kappa) < 0.015) {
          const upcomingK = this.geom.kappa[(sample.idx + 18) % this.geom.S];
          if (Math.abs(upcomingK) > 0.012 && (otherV - c.v) > 0.8) {
            const insideSign = upcomingK > 0 ? 1 : -1;
            c.defendLat = clamp(insideSign * (maxLat * 0.68), -maxLat, maxLat);
            c.defendTimer = 2.4;
          }
        }
      };

      // Check against player
      checkOther(pProj.s, pProj.lat, pSpeed, false);
      // Also feed player's slipstream tow if player is behind THIS AI car!
      const dsPlayerBehind = signedDeltaS(pProj.s, c.s, this.geom.totalLen);
      if (dsPlayerBehind > 3.5 && dsPlayerBehind < 30.0 && c.v > 20) {
        const dLatP = Math.abs(c.lat - pProj.lat);
        if (dLatP < 1.95) {
          const towP = (1 - (dsPlayerBehind - 3.5) / 26.5) * (1 - dLatP / 1.95);
          if (towP > playerDraftBest) playerDraftBest = towP;
        }
      }

      // Check against all other AI rivals
      for (let j = 0; j < this.cars.length; j++) {
        if (j === i) continue;
        const o = this.cars[j];
        checkOther(o.s, o.lat, o.v, o.spinTimer > 0);
      }

      if (c.defendTimer > 0) {
        c.defendTimer = Math.max(0, c.defendTimer - dt);
        if (!hasSqueeze) desiredLat = c.defendLat;
      }
      if (hasSqueeze) desiredLat = squeezeLat;
      if (sideBlockedL && desiredLat > c.lat) desiredLat = c.lat;
      if (sideBlockedR && desiredLat < c.lat) desiredLat = c.lat;
      c.targetLat = clamp(desiredLat, -maxLat, maxLat);

      // 4. Longitudinal AR-01 powertrain + braking + aerodynamic slipstream + damage
      const lookIdx = (sample.idx + Math.max(2, Math.round((4 + 0.25 * c.v) / this.geom.avgStep))) % this.geom.S;
      let targetV = c.plan[lookIdx] * (0.94 + 0.14 * (effSkill - 0.85));
      if (c.tactic === "push") targetV *= 1.018;
      else if (c.tactic === "conserve") targetV *= 0.965;
      // Structural damage realistically slows the AI car (aero drag + mechanical loss)
      const dmgFactor = 1 - 0.24 * c.damage;
      targetV = Math.min(targetV * dmgFactor, speedCap);

      // Authentic AR-01 top-end acceleration (including realistic 1st-gear launch clutch traction) & braking
      const vErr = targetV - c.v;
      const towBoost = 1 + 0.085 * slipstream;
      const launchTraction = 0.72 + 0.28 * clamp(c.v / 16, 0, 1);
      const maxAccel = (this.wet ? 6.8 : 9.4) * launchTraction * (1 / (1 + 0.011 * c.v)) * dmgFactor * (0.86 + 0.16 * effSkill);
      const dragDecel = (0.42 / CAR_MASS) * (1 - 0.16 * slipstream) * c.v * c.v;
      const maxBrake = (this.wet ? 10.5 : 16.5) * (0.86 + 0.14 * prof.optimism);

      let ax = 0;
      if (vErr > 0.35) {
        c.throttle = clamp(0.25 + vErr * 0.22, 0, 1);
        c.brake = 0;
        ax = c.throttle * maxAccel * towBoost - dragDecel;
      } else if (vErr < -0.5) {
        c.throttle = 0;
        c.brake = clamp((-vErr - 0.3) * 0.26, 0, 1);
        ax = -c.brake * maxBrake - dragDecel;
      } else {
        c.throttle = 0.25;
        c.brake = 0;
        ax = 0.2 * maxAccel - dragDecel;
      }

      const maxTopSpeed = (this.wet ? 64 : 74) * (1 + 0.045 * slipstream) * dmgFactor;
      c.v = clamp(c.v + ax * dt, 0, maxTopSpeed);
      c.draftLevel = slipstream;

      // 5. Lateral steering response (Smoothness governs fluid arc vs snappy darting)
      const latErr = c.targetLat - c.lat;
      const latStiff = 3.2 + (1 - prof.smoothness) * 2.4;
      const latDamp = 3.1 + prof.smoothness * 1.4;
      const maxLatRate = clamp(2.8 + c.v * 0.11, 2.5, 6.2);
      const aLat = clamp(latErr * latStiff - c.vLat * latDamp, -14, 14);
      c.vLat = clamp(c.vLat + aLat * dt, -maxLatRate, maxLatRate);
      c.lat = clamp(c.lat + c.vLat * dt, -(halfW + 3.0), halfW + 3.0);

      // Visual steering, suspension pitch/roll, wheel spin, gear & RPM
      const yawRate = c.v * sample.kappa;
      const targetSteer = clamp(Math.atan2(c.vLat, Math.max(6, c.v)) + sample.kappa * 2.6, -0.45, 0.45);
      c.steerRad += (targetSteer - c.steerRad) * Math.min(1, 14 * dt);
      c.spinRad = (c.spinRad + (c.v / WHEEL_RADIUS) * dt) % (Math.PI * 2);
      c.pitch += (clamp(-ax * 0.0032, -0.042, 0.042) - c.pitch) * Math.min(1, 10 * dt);
      c.roll += (clamp((c.v * yawRate) * 0.0028, -0.055, 0.055) - c.roll) * Math.min(1, 10 * dt);
      c.brakeGlow = c.brake > 0.2 && c.v > 14
        ? Math.min(1, c.brakeGlow + dt * c.brake * 1.8)
        : Math.max(0, c.brakeGlow - dt * 0.7);

      // Authentic 6-speed sequential RPM tracking
      const wheelOmega = c.v / WHEEL_RADIUS;
      let g = c.gear;
      while (g < 6 && wheelOmega * GEAR_RATIOS[g] * 9.5493 > 6850) g++;
      while (g > 1 && wheelOmega * GEAR_RATIOS[g - 1] * 9.5493 < 6500 && wheelOmega * GEAR_RATIOS[g] * 9.5493 < 4600) g--;
      c.gear = g;
      c.rpm = clamp(Math.max(1150, wheelOmega * GEAR_RATIOS[g] * 9.5493), 900, 7500);

      // Advance arclength & lap counter
      const ds = c.v * dt;
      const prevCarS = c.s;
      c.s = wrapS(c.s + ds, this.geom.totalLen);
      c.totalDist += ds;
      const cFrac = c.s / this.geom.totalLen;
      if (cFrac > 0.35 && cFrac < 0.72) c.passedHalf = true;
      if (c.passedHalf && prevCarS > this.geom.totalLen * 0.80 && c.s < this.geom.totalLen * 0.20) {
        c.passedHalf = false;
        if (!c.finished && c.lap >= this.totalLaps) {
          c.finished = true;
          c.finishTimeMs = Math.round(this.raceElapsedMs);
        } else {
          c.lap++;
        }
      }

      this._updateCarWorldPos(c, sample);
    }

    // Apply aerodynamic slipstream / dirty air to the player car (ABI 1.7!)
    if (this.phase === "racing" && playerSim?.setDraftFactor) {
      const targetDrag = 1 - 0.14 * playerDraftBest;
      const targetAero = 1 - 0.08 * playerDraftBest;
      this.playerDraftDrag += (targetDrag - this.playerDraftDrag) * Math.min(1, 8 * dt);
      this.playerDraftAero += (targetAero - this.playerDraftAero) * Math.min(1, 8 * dt);
      playerSim.setDraftFactor(this.playerDraftDrag, this.playerDraftAero);
    }

    // 6. Two-way rigid-body car-to-car collision resolution (Player <-> AI & AI <-> AI)
    if (this.phase === "racing") {
      this._resolveCarCollisions(playerSim, playerState);
    }
  }

  _updateCarWorldPos(c, sample) {
    const wx = sample.cx + sample.sx * c.lat;
    const wz = sample.cz + sample.sz * c.lat;
    const gy = this.sampleGroundHeight ? this.sampleGroundHeight(wx, wz) : (sample.cy + sample.sy * c.lat);
    c.pos[0] = wx;
    c.pos[1] = Number.isFinite(gy) ? gy : (sample.cy + sample.sy * c.lat);
    c.pos[2] = wz;
    const headingYaw = Math.atan2(sample.tx, sample.tz) + Math.atan2(c.vLat, Math.max(8, c.v)) * 0.65 + c.slipYaw;
    c.yaw = headingYaw;
    c.vel[0] = sample.tx * c.v + sample.sx * c.vLat;
    c.vel[1] = 0;
    c.vel[2] = sample.tz * c.v + sample.sz * c.vLat;
  }

  _resolveCarCollisions(playerSim, playerState) {
    const px = playerState.pos[0], py = playerState.pos[1], pz = playerState.pos[2];
    const pvx = playerState.linVel[0], pvz = playerState.linVel[2];
    const q = playerState.quat;
    const pFx = 2 * (q[0] * q[2] + q[3] * q[1]);
    const pFz = 1 - 2 * (q[0] * q[0] + q[1] * q[1]);
    const pRx = 1 - 2 * (q[1] * q[1] + q[2] * q[2]);
    const pRz = 2 * (q[0] * q[2] - q[3] * q[1]);

    // Player <-> AI car contacts
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      const dx = px - c.pos[0];
      const dz = pz - c.pos[2];
      if (dx * dx + dz * dz > 26) continue; // fast broad-phase (5.1 m radius)

      // Express relative displacement in player's local XZ frame for tight OBB overlap
      const locX = dx * pRx + dz * pRz;
      const locZ = dx * pFx + dz * pFz;
      const penX = CAR_HALF_W * 2.02 - Math.abs(locX);
      const penZ = CAR_HALF_L * 1.98 - Math.abs(locZ);
      if (penX <= 0 || penZ <= 0) continue;

      // Minimum translation axis normal pointing FROM AI car INTO player car
      let nx, nz, pen;
      if (penX < penZ) {
        const sgn = locX >= 0 ? 1 : -1;
        nx = pRx * sgn;
        nz = pRz * sgn;
        pen = penX;
      } else {
        const sgn = locZ >= 0 ? 1 : -1;
        nx = pFx * sgn;
        nz = pFz * sgn;
        pen = penZ;
      }

      // Relative closing speed along separation normal (> 0 = approaching)
      const rvx = c.vel[0] - pvx;
      const rvz = c.vel[2] - pvz;
      const closing = Math.max(0, rvx * nx + rvz * nz);

      // Gentle position separation on the AI car so hulls never visually interpenetrate
      const sample = sampleTrackAtS(this.track, this.geom, c.s, this._sampleBuf);
      const sepLat = -(nx * sample.sx + nz * sample.sz) * (pen * 0.65 + 0.04);
      const sepLon = -(nx * sample.tx + nz * sample.tz) * (pen * 0.55);
      c.lat = clamp(c.lat + sepLat, -(sample.width * 0.5 + 3.5), sample.width * 0.5 + 3.5);
      c.s = wrapS(c.s + sepLon, this.geom.totalLen);
      c.totalDist += sepLon;

      if (this.contactCooldowns[i] > 0) continue;
      const effApproach = Math.max(closing, pen * 6.5);
      if (effApproach < 0.35) continue;

      // Reduced mass m_eff = m/2; light rub restitution 0.28, firmer shunt 0.38
      const mEff = CAR_MASS * 0.5;
      const restitution = effApproach < 4.6 ? 0.26 : 0.36;
      const impulseMag = clamp(mEff * (1 + restitution) * effApproach, 260, 14500);

      const hitX = 0.5 * (px + c.pos[0]);
      const hitY = Math.max(py, c.pos[1] + 0.45);
      const hitZ = 0.5 * (pz + c.pos[2]);

      // Apply symmetric real Box3D impulse + tuned wheel-to-wheel damage to PLAYER!
      playerSim?.applyCarContact?.(hitX, hitY, hitZ, nx, 0, nz, effApproach, impulseMag, i + 1);

      // Symmetric momentum reaction & tuned damage on the AI car!
      const dvAi = impulseMag / CAR_MASS;
      const dLatAi = -(nx * sample.sx + nz * sample.sz) * dvAi;
      const dLonAi = -(nx * sample.tx + nz * sample.tz) * dvAi;
      c.vLat = clamp(c.vLat + dLatAi * 0.85, -8, 8);
      c.v = Math.max(0, c.v + dLonAi * 0.82);

      // Light bumps (< 4.6 m/s) cause ZERO damage & mild wobble; real shunts cause realistic damage/spin!
      if (effApproach >= 4.6) {
        const dmgAdd = clamp((effApproach - 4.6) * 0.042, 0.03, 0.42);
        c.damage = clamp(c.damage + dmgAdd, 0, 1);
        c.slipYaw = clamp(c.slipYaw + (dLatAi >= 0 ? 0.14 : -0.14) * clamp(effApproach / 8, 0.4, 1.5), -0.65, 0.65);
        if (effApproach >= 9.6) {
          c.spinTimer = clamp(0.9 + (effApproach - 9.6) * 0.14, 0.9, 2.4);
          c.spinVelYaw = (dLatAi >= 0 ? 1 : -1) * clamp(2.8 + effApproach * 0.18, 2.5, 5.4);
        }
      } else {
        c.slipYaw = clamp(c.slipYaw + (dLatAi >= 0 ? 0.04 : -0.04), -0.16, 0.16);
      }

      this.contactCooldowns[i] = 0.14;
      this.lapContacts++;
      this.totalContacts++;
      this.onCarContact?.({
        worldPos: [hitX, hitY, hitZ],
        normal: [nx, 0, nz],
        approachSpeed: effApproach,
        impulse: impulseMag,
        rival: c.profile,
        lightRub: effApproach < 4.6,
      });
    }

    // AI <-> AI clean separation & realistic wheel-to-wheel bump exchange
    for (let i = 0; i < this.cars.length; i++) {
      const a = this.cars[i];
      for (let j = i + 1; j < this.cars.length; j++) {
        const b = this.cars[j];
        const ds = signedDeltaS(a.s, b.s, this.geom.totalLen);
        if (Math.abs(ds) > 4.5) continue;
        const dLat = b.lat - a.lat;
        if (Math.abs(dLat) > 1.98) continue;
        const penLat = 1.98 - Math.abs(dLat);
        const sgn = dLat >= 0 ? 1 : -1;
        a.lat -= sgn * penLat * 0.52;
        b.lat += sgn * penLat * 0.52;
        const avgVLat = 0.5 * (a.vLat + b.vLat);
        a.vLat = avgVLat - sgn * 0.45;
        b.vLat = avgVLat + sgn * 0.45;
        const relV = Math.abs(a.v - b.v);
        if (relV > 5.5) {
          const avgV = 0.5 * (a.v + b.v);
          a.v = avgV * 0.95;
          b.v = avgV * 0.95;
          a.damage = clamp(a.damage + 0.06, 0, 1);
          b.damage = clamp(b.damage + 0.06, 0, 1);
        }
      }
    }
  }

  /** Local + async Cloudflare Workers AI adaptive update at lap completion (zero stutter!). */
  _triggerAdaptiveUpdate(completedLap, playerLapMs) {
    if (completedLap <= this.lastAdaptLap) return;
    this.lastAdaptLap = completedLap;
    const standings = this.getStandings();
    const playerRow = standings.find((r) => r.isPlayer);
    const leaderDist = standings[0]?.totalDist ?? this.playerTotalDist;
    const playerPos = playerRow?.pos ?? 1;
    const leaderGapSec = (leaderDist - this.playerTotalDist) / 42;
    const refMs = this.wet ? this.geom.refWetMs : this.geom.refDryMs;

    // Immediate smooth local adaptation (matches iRacing Adaptive AI)
    if (this.settings.skillMode === "adaptive") {
      if (playerPos === 1 && leaderGapSec < -1.2) {
        this.adaptiveSkillOffset = clamp(this.adaptiveSkillOffset + Math.min(0.028, (-leaderGapSec - 0.8) * 0.008), -0.18, 0.18);
      } else if (playerPos >= Math.ceil((this.cars.length + 1) * 0.6) && leaderGapSec > 2.2) {
        this.adaptiveSkillOffset = clamp(this.adaptiveSkillOffset - Math.min(0.026, (leaderGapSec - 1.8) * 0.007), -0.18, 0.18);
      }
    }

    // Async Cloudflare Workers AI tactical strategist & Race Engineer radio callout!
    const payload = {
      lap: completedLap,
      totalLaps: this.totalLaps,
      skillMode: this.settings.skillMode,
      currentSkillBase: +(this.adaptiveBaseSkill + this.adaptiveSkillOffset).toFixed(3),
      playerPos,
      totalCars: this.cars.length + 1,
      playerLapMs,
      referenceLapMs: refMs,
      leaderGapSec: +leaderGapSec.toFixed(2),
      offTrackCount: Math.round(this.lapOffTracks),
      contactCount: this.lapContacts,
      wet: this.wet,
      rivals: this.cars.map((c) => ({
        id: c.profile.id,
        code: c.profile.code,
        pos: c.racePos,
        gapToPlayerSec: +((c.totalDist - this.playerTotalDist) / 42).toFixed(2),
        skill: c.profile.skill,
        aggression: c.profile.aggression,
        style: c.profile.style,
        damage: +c.damage.toFixed(2),
      })),
    };
    this.lapOffTracks = 0;
    this.lapContacts = 0;

    fetchAIAdapt(payload).then((res) => {
      if (!res || !this.active) return;
      if (this.settings.skillMode === "adaptive" && Number.isFinite(res.targetSkillDelta)) {
        this.adaptiveSkillOffset = clamp(this.adaptiveSkillOffset + res.targetSkillDelta * 0.5, -0.20, 0.20);
      }
      if (Array.isArray(res.rivalAdjustments)) {
        for (const adj of res.rivalAdjustments) {
          const car = this.cars.find((c) => c.profile.id === adj.id);
          if (!car) continue;
          car.tactic = adj.tactic || car.tactic;
          car.skillBonus = clamp(car.skillBonus + (Number(adj.skillDelta) || 0) * 0.5, -0.06, 0.06);
          car.aggressionBonus = clamp(car.aggressionBonus + (Number(adj.aggressionDelta) || 0), -0.15, 0.15);
          car.defensiveBonus = clamp(car.defensiveBonus + (Number(adj.defensiveDelta) || 0), -0.15, 0.18);
        }
      }
      if (res.radioMessage) {
        this.onRadio?.(res.radioMessage, res.source);
      }
    }).catch(() => {});
  }

  /** Sync all AI car 3D transforms, wheel rotation, telemetry lights, and return audio/minimap snapshots. */
  syncVisuals(dtSec, playerPos, playerQuat, playerVel, timeSec, headlightIntensity = 0) {
    if (!this.active) return { nearestAudio: null, minimapDots: null };

    const standings = this.getStandings();
    const posById = new Map();
    for (let i = 0; i < standings.length; i++) {
      if (!standings[i].isPlayer) posById.set(standings[i].id, standings[i].pos);
    }

    // Compute player right & forward basis for spatial rival audio panning + Doppler
    const qx = playerQuat[0], qy = playerQuat[1], qz = playerQuat[2], qw = playerQuat[3];
    const pRx = 1 - 2 * (qy * qy + qz * qz);
    const pRz = 2 * (qx * qz - qy * qw);
    const nearest = this._nearestScratch;
    nearest.length = 0;
    const dots = this._minimapScratch;
    dots.length = 0;

    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      c.racePos = posById.get(c.profile.id) ?? (i + 1);
      this._syncCarVisual(c, dtSec, timeSec, headlightIntensity);

      dots.push({ pos: c.pos, hexCss: c.hexCss, code: c.profile.code });

      const dx = c.pos[0] - playerPos[0];
      const dz = c.pos[2] - playerPos[2];
      const dist = Math.hypot(dx, dz);
      const tagSprite = c.mesh?.userData?.tagSprite;
      if (tagSprite?.material) {
        tagSprite.material.opacity = dist < 4.5 ? 0.0 : dist < 9.0 ? ((dist - 4.5) / 4.5) * 0.85 : dist > 75 ? 0.0 : 0.85;
      }
      if (dist < 48) {
        const inv = dist > 0.2 ? 1 / dist : 0;
        // Player left is +pR -> stereo pan right is -pR!
        const pan = clamp(-(dx * pRx + dz * pRz) * inv, -0.95, 0.95);
        const relClosing = ((playerVel[0] - c.vel[0]) * dx + (playerVel[2] - c.vel[2]) * dz) * inv;
        const doppler = clamp(1 + relClosing / 340, 0.82, 1.22);
        nearest.push({ dist, pan, doppler, rpm: c.rpm, throttle: c.throttle });
      }
    }
    if (nearest.length > 2) {
      nearest.sort((a, b) => a.dist - b.dist);
      nearest.length = 2;
    }
    return { nearestAudio: nearest, minimapDots: dots };
  }

  _syncCarVisual(c, dtSec, timeSec = 0, headlightIntensity = 0) {
    const mesh = c.mesh;
    if (!mesh) return;
    const sample = sampleTrackAtS(this.track, this.geom, c.s, this._sampleBuf);
    _vU.set(sample.ux, sample.uy, sample.uz).normalize();
    _vT.set(sample.tx, sample.ty, sample.tz).normalize();
    _vS.crossVectors(_vU, _vT).normalize();
    _vT.crossVectors(_vS, _vU).normalize();
    _mBasis.makeBasis(_vS, _vU, _vT);
    _qBase.setFromRotationMatrix(_mBasis);

    const extraYaw = c.slipYaw + Math.atan2(c.vLat, Math.max(8, c.v)) * 0.55;
    _eTilt.set(c.pitch, extraYaw, c.roll, "YXZ");
    _qTilt.setFromEuler(_eTilt);
    mesh.quaternion.copy(_qBase).multiply(_qTilt);
    mesh.position.set(c.pos[0], c.pos[1] + 0.30, c.pos[2]);

    mesh.userData.setWheelPose?.(c.steerRad, c.spinRad, c.brakeGlow);
    mesh.userData.updateTelemetry?.({
      rpm: c.rpm,
      gear: c.gear,
      speedKmh: c.v * 3.6,
      throttle: c.throttle,
      brake: c.brake,
      steer: clamp(c.steerRad / 0.52, -1, 1),
      wet: this.wet ? 1 : 0,
      timeSec,
    });
    mesh.userData.setHeadlights?.(headlightIntensity);
    mesh.userData.tagSprite?.userData?.redraw?.(c.racePos, c.profile.code);
  }

  /** Compute live sorted race standings (P1..P_N) with gaps in seconds. */
  getStandings(playerName = "YOU") {
    const rows = this._standingsScratch;
    rows.length = 0;
    const pTeam = this.playerTeam ?? resolveTeamLivery(DEFAULT_TEAM_ID);
    const pHex = pTeam.id === "nocturne" ? pTeam.accentHex : pTeam.primaryHex;
    rows.push({
      id: "player",
      isPlayer: true,
      name: playerName || "YOU",
      code: (playerName || "YOU").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3) || "YOU",
      number: pTeam.number,
      hexCss: "#" + (pHex >>> 0).toString(16).padStart(6, "0"),
      style: "human",
      lap: this.playerLap,
      totalDist: this.playerTotalDist,
      finished: this.phase === "finished",
      finishTimeMs: this.playerFinishTimeMs,
      damage: 0,
      pos: 1,
      gapSec: 0,
    });
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      rows.push({
        id: c.profile.id,
        isPlayer: false,
        name: c.profile.name,
        code: c.profile.code,
        number: c.profile.number,
        hexCss: c.hexCss,
        style: c.profile.style,
        tactic: c.tactic,
        lap: c.lap,
        totalDist: c.totalDist,
        finished: c.finished,
        finishTimeMs: c.finishTimeMs,
        damage: c.damage,
        pos: 1,
        gapSec: 0,
      });
    }
    rows.sort((a, b) => {
      if (a.finished && b.finished) return (a.finishTimeMs ?? 0) - (b.finishTimeMs ?? 0);
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      return b.totalDist - a.totalDist;
    });
    const leader = rows[0];
    for (let i = 0; i < rows.length; i++) {
      rows[i].pos = i + 1;
      if (i === 0) {
        rows[i].gapSec = 0;
      } else if (rows[i].finished && leader.finished) {
        rows[i].gapSec = Math.max(0, ((rows[i].finishTimeMs ?? 0) - (leader.finishTimeMs ?? 0)) / 1000);
      } else {
        rows[i].gapSec = Math.max(0, (leader.totalDist - rows[i].totalDist) / 42);
      }
    }
    return rows;
  }
}
