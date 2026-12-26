// Ultra-Realistic Trackside Audience Information Boards:
//   1. Outdoor SMD LED Matrix & Anti-Glare Louver Shader (distance-filtered zero-moiré RGB diodes,
//      horizontal matte-black sun louvers, modular cabinet tile seams, & day/night auto-nit curve)
//   2. Giant Trackside LED Broadcast Jumbotron (galvanized 3D lattice truss towers, poured concrete
//      footings, bolted gusset baseplates, cantilevered anti-glare visor roof, vented rear cabinets,
//      maintenance catwalk & caged access ladder, + live 1024×512 broadcast timing/map/speed-trap UI)
//   3. Vertical 3-Sided Pit-Complex Timing / Scoring Tower Pylon (chamfered concrete plinth, bolted
//      steel base flanges, brushed satin-aluminum aerodynamic side fairings, sculpted dark crown pod,
//      twin red aviation obstruction beacons + whip antenna, + live 384×1536 scoring/map UI)
//
// Zero PointLights, zero runtime material.needsUpdate, zero per-frame JS allocations during driving.

import * as THREE from "../vendor/three.module.js";
import { applyWorldAtmosphere } from "./lighting.js";
import { repainted } from "./texture-pack.js";

const REFLECT_CAR_LAYER = 28;

// ---------------------------------------------------------------------------
// Shared Canvas2D Helpers (safe in browser + headless Vitest canvas mocks)
// ---------------------------------------------------------------------------

function fillRoundRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
  ctx.fill();
}

function fmtLapShort(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "--:--.--";
  const totalSec = ms * 0.001;
  const mins = Math.floor(totalSec / 60);
  const rem = totalSec - mins * 60;
  const secStr = rem < 10 ? "0" + rem.toFixed(2) : rem.toFixed(2);
  return mins > 0 ? `${mins}:${secStr}` : `${rem.toFixed(2)}s`;
}

function toThreeLetterCode(name, fallback = "DRV") {
  const clean = String(name || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return clean.length >= 3 ? clean.slice(0, 3) : (clean || fallback).padEnd(3, " ").slice(0, 3);
}

const LEADERBOARD_ACCENTS = [
  "#e52e28", "#2d8cf0", "#f28c18", "#1db954",
  "#9b59b6", "#00b8c8", "#e8c426", "#d94b78",
];

function trackTempCForState(weatherKey, wet) {
  if (wet || weatherKey === "wet") return 18;
  switch (weatherKey) {
    case "midday": return 36;
    case "hazy": return 32;
    case "golden": return 27;
    case "overcast": return 22;
    case "night": return 16;
    default: return 31;
  }
}

// ---------------------------------------------------------------------------
// Pre-Baked Circuit Map Cache (rendered ONCE per circuit — zero per-frame spline loop)
// ---------------------------------------------------------------------------

export function buildCircuitMapProjection(track, mapW, mapH, pad = 26) {
  if (!track?.center?.length) return null;
  const pts = track.center;
  const count = track.S || pts.length;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const p = pts[i];
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[2] < minZ) minZ = p[2];
    if (p[2] > maxZ) maxZ = p[2];
  }
  const spanX = Math.max(1, maxX - minX);
  const spanZ = Math.max(1, maxZ - minZ);
  const scale = Math.min((mapW - pad * 2) / spanX, (mapH - pad * 2) / spanZ);
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const halfW = mapW * 0.5;
  const halfH = mapH * 0.5;

  const projectX = (wx) => halfW + (wx - cx) * scale;
  const projectY = (wz) => halfH + (wz - cz) * scale;

  const canvas = document.createElement("canvas");
  canvas.width = mapW;
  canvas.height = mapH;
  const g = canvas.getContext?.("2d");
  if (g) {
    // Subsampled smooth ribbon outline
    const step = Math.max(1, Math.floor(count / 240));
    const traceTrack = () => {
      g.beginPath();
      g.moveTo(projectX(pts[0][0]), projectY(pts[0][2]));
      for (let i = step; i < count; i += step) {
        g.lineTo(projectX(pts[i][0]), projectY(pts[i][2]));
      }
      g.closePath();
    };
    g.lineJoin = "round";
    g.lineCap = "round";

    // Outer subtle broadcast glow casing
    g.strokeStyle = "rgba(8, 12, 18, 0.92)";
    g.lineWidth = Math.max(9, mapW * 0.038);
    traceTrack();
    g.stroke();

    // Crisp bright track ribbon outline
    g.strokeStyle = "#e8eef6";
    g.lineWidth = Math.max(5.5, mapW * 0.024);
    traceTrack();
    g.stroke();

    // Inner dark tarmac channel (gives crisp double-edge broadcast graphic look from reference!)
    g.strokeStyle = "#222a35";
    g.lineWidth = Math.max(2.2, mapW * 0.009);
    traceTrack();
    g.stroke();

    // Sector boundary ticks (S1/S2 checkpoints)
    if (Array.isArray(track.checkpoints)) {
      g.strokeStyle = "#6c7a90";
      g.lineWidth = Math.max(2, mapW * 0.006);
      for (let k = 0; k < track.checkpoints.length; k++) {
        const ci = track.checkpoints[k] % count;
        const p0 = pts[ci];
        const p1 = pts[(ci + 2) % count];
        const dx = p1[0] - p0[0], dz = p1[2] - p0[2];
        const inv = 1 / Math.max(1e-4, Math.hypot(dx, dz));
        const nx = -dz * inv, nz = dx * inv;
        const mx = projectX(p0[0]), my = projectY(p0[2]);
        const tick = Math.max(6, mapW * 0.022);
        g.beginPath();
        g.moveTo(mx - nx * tick, my - nz * tick);
        g.lineTo(mx + nx * tick, my + nz * tick);
        g.stroke();
      }
    }

    // Start/Finish perpendicular red-white timing line
    const s0 = pts[0];
    const s1 = pts[Math.min(3, count - 1)];
    const sdx = s1[0] - s0[0], sdz = s1[2] - s0[2];
    const sinv = 1 / Math.max(1e-4, Math.hypot(sdx, sdz));
    const snx = -sdz * sinv, snz = sdx * sinv;
    const sx = projectX(s0[0]), sy = projectY(s0[2]);
    const sfHalf = Math.max(8, mapW * 0.030);
    g.strokeStyle = "#ef342a";
    g.lineWidth = Math.max(3.5, mapW * 0.012);
    g.beginPath();
    g.moveTo(sx - snx * sfHalf, sy - snz * sfHalf);
    g.lineTo(sx + snx * sfHalf, sy + snz * sfHalf);
    g.stroke();
  }

  return {
    canvas,
    width: mapW,
    height: mapH,
    projectX,
    projectY,
    startX: pts[0][0],
    startZ: pts[0][2],
  };
}

// ---------------------------------------------------------------------------
// Outdoor SMD LED Matrix, Anti-Glare Louver & Modular Cabinet Shader
// ---------------------------------------------------------------------------

/**
 * Creates a physically grounded outdoor broadcast SMD LED screen material:
 *  - Distance-filtered horizontal matte-black sun-louver slats + discrete RGB SMD diodes (zero moiré)
 *  - Modular die-cast LED cabinet tile seams (1 m × 1 m grid) + micro calibration variance & corner pins
 *  - Physical daylight high-nit vs night auto-dimmed emissive response driven by WORLD_ATMO
 *  - Aerial perspective atmospheric integration (userData.hasAtmo = true to prevent double-wrapping)
 */
export function createOutdoorLedMaterial(texture, {
  variant = "jumbotron",
  ledCols = 320,
  ledRows = 160,
  cabCols = 10,
  cabRows = 5,
  dayNit = 1.38,
  nightNit = 0.80,
} = {}) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0x20242c,
    map: texture,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: texture,
    emissiveIntensity: 1.0,
    roughness: 0.54,
    metalness: 0.12,
    envMapIntensity: 0.36,
  });
  mat.userData.hasAtmo = true;
  mat.userData.isOutdoorLed = true;
  mat.customProgramCacheKey = () => `ApexOutdoorSmdLed2026_v1_${variant}`;

  const uLedGrid = { value: new THREE.Vector2(ledCols, ledRows) };
  const uCabGrid = { value: new THREE.Vector2(cabCols, cabRows) };
  const uNitRange = { value: new THREE.Vector2(nightNit, dayNit) };

  mat.onBeforeCompile = (shader) => {
    // Apply world atmosphere FIRST so WORLD_ATMO uniforms (uSunDir, uSunDisc, uSkyTopColor, etc.)
    // are cleanly declared once and aerial perspective blends distant boards naturally into haze.
    applyWorldAtmosphere?.(shader, {
      cloudShadows: false,
      dualCascade: false,
      aerialPerspective: true,
      farFadeStart: 165.0,
      farFadeEnd: 245.0,
    });

    shader.uniforms.uLedGrid = uLedGrid;
    shader.uniforms.uCabGrid = uCabGrid;
    shader.uniforms.uNitRange = uNitRange;

    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vLedUv;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLedUv = uv;");

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform vec2 uLedGrid;
uniform vec2 uCabGrid;
uniform vec2 uNitRange;
varying vec2 vLedUv;`,
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        {
          // Matte-black outdoor horizontal anti-glare louvers & modular cabinet panel joints on diffuse substrate
          vec2 ledCoordM = vLedUv * uLedGrid;
          vec2 ledFwM = max(fwidth(ledCoordM), vec2(0.001));
          float detailM = 1.0 - smoothstep(0.26, 0.80, max(ledFwM.x, ledFwM.y));
          float cyM = fract(ledCoordM.y) - 0.5;
          float louverM = smoothstep(-0.46, -0.18, cyM) * (1.0 - smoothstep(0.18, 0.44, cyM));

          vec2 cabCoordM = vLedUv * uCabGrid;
          vec2 cabFwM = max(fwidth(cabCoordM), vec2(0.0005));
          float cabFadeM = 1.0 - smoothstep(0.18, 0.56, max(cabFwM.x, cabFwM.y));
          vec2 cabDistM = min(fract(cabCoordM), 1.0 - fract(cabCoordM));
          float seamM = mix(1.0, smoothstep(0.004, 0.016, cabDistM.x) * smoothstep(0.004, 0.016, cabDistM.y), cabFadeM * 0.90);

          // Dark matte louver slats absorb direct sun so black screen substrate stays deep charcoal in daylight
          diffuseColor.rgb *= mix(0.28, 0.16 + 0.30 * louverM, detailM) * seamM;
        }`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        {
          // 1. Modular outdoor LED cabinet seams (1m x 1m tiles) + slight tile-to-tile calibration variance + corner fasteners
          vec2 cabCoord = vLedUv * uCabGrid;
          vec2 cabF = fract(cabCoord);
          vec2 cabDist = min(cabF, 1.0 - cabF);
          vec2 cabFw = max(fwidth(cabCoord), vec2(0.0005));
          float cabFade = 1.0 - smoothstep(0.16, 0.55, max(cabFw.x, cabFw.y));
          float seamX = smoothstep(0.004, 0.017, cabDist.x);
          float seamY = smoothstep(0.004, 0.017, cabDist.y);
          float seamMask = mix(1.0, seamX * seamY, cabFade * 0.92);
          // Subtle cabinet-corner mounting pin dots when viewed close up
          float pinDot = smoothstep(0.022, 0.042, length(cabDist - vec2(0.032, 0.032)));
          float pinMask = mix(1.0, 0.52 + 0.48 * pinDot, cabFade * smoothstep(0.01, 0.25, 1.0 - max(cabFw.x, cabFw.y)));
          float tileHash = fract(sin(dot(floor(cabCoord), vec2(12.9898, 78.233))) * 43758.5453);
          float tileVar = 0.978 + 0.044 * tileHash;

          // 2. Distance-filtered horizontal black sun-louver ribs + discrete SMD LED diodes (zero moiré)
          vec2 ledCoord = vLedUv * uLedGrid;
          vec2 ledFw = max(fwidth(ledCoord), vec2(0.001));
          float detailVis = 1.0 - smoothstep(0.28, 0.84, max(ledFw.x, ledFw.y));
          vec2 cell = fract(ledCoord) - 0.5;

          // Horizontal anti-glare louver blade shades upper/lower strip between diode rows
          float louverSlot = smoothstep(-0.44, -0.16, cell.y) * (1.0 - smoothstep(0.16, 0.42, cell.y));
          // Discrete SMD LED diode capsule
          float diode = 1.0 - smoothstep(0.15, 0.43, length(cell * vec2(1.02, 1.24)));
          // Subtle horizontal RGB sub-pixel triad sheen visible only at close range
          vec3 rgbTriad = vec3(
            0.93 + 0.14 * smoothstep(-0.36, -0.06, cell.x),
            0.94 + 0.12 * (1.0 - clamp(abs(cell.x) * 2.6, 0.0, 1.0)),
            0.93 + 0.14 * smoothstep(0.06, 0.36, cell.x)
          );
          vec3 rgbMask = mix(vec3(1.0), rgbTriad, detailVis * 0.42);

          // Energy-conserving pattern modulation: crisp dots up close, rock-solid average brightness at distance
          float ledMod = mix(1.0, 0.10 + 1.62 * diode * louverSlot, detailVis);

          // 3. Physically accurate outdoor broadcast auto-brightness (high nit in midday sun, auto-dimmed at night)
          float sunAlt = clamp(uSunDir.y, 0.0, 1.0);
          float daySun = clamp(uSunDisc * smoothstep(0.02, 0.34, sunAlt), 0.0, 1.0);
          float skyLum = clamp(dot(uSkyTopColor, vec3(0.2126, 0.7152, 0.0722)) * 2.5 + daySun * 0.85, 0.0, 1.0);
          float nitScale = mix(uNitRange.x, uNitRange.y, smoothstep(0.04, 0.92, skyLum));

          // 4. Subtle off-axis louver viewing cone attenuation (real outdoor LED hoods dim gently at grazing angles)
          float viewCos = abs(dot(normalize(vNormal), normalize(vViewPosition)));
          float louverCone = 0.72 + 0.28 * smoothstep(0.10, 0.62, viewCos);

          // Prevent dark broadcast substrate from washing out gray at night (deep matte black SMD matrix!)
          float srcLum = dot(totalEmissiveRadiance, vec3(0.2126, 0.7152, 0.0722));
          float blackCrush = smoothstep(0.003, 0.024, srcLum);
          float floorMin = mix(0.08, 0.24, smoothstep(0.08, 0.85, skyLum));
          float activeFloor = mix(floorMin, 1.0, blackCrush);

          totalEmissiveRadiance *= ledMod * seamMask * pinMask * tileVar * rgbMask * nitScale * louverCone * activeFloor;
        }`,
      );
  };

  return mat;
}

// ---------------------------------------------------------------------------
// Rear Vented Modular LED Cabinet Backplane Texture (for Giant Jumbotrons)
// ---------------------------------------------------------------------------

function createRearCabinetTexture() {
  const W = 512, H = 256;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext?.("2d");
  if (g) {
    g.fillStyle = "#1c2128";
    g.fillRect(0, 0, W, H);
    const cols = 10, rows = 5;
    const cw = W / cols, ch = H / rows;
    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < cols; col++) {
        const x = col * cw, y = r * ch;
        // Cabinet die-cast aluminum back door
        g.fillStyle = (col + r) % 2 === 0 ? "#242a32" : "#212730";
        g.fillRect(x + 2, y + 2, cw - 4, ch - 4);
        // Dark seam gasket
        g.strokeStyle = "#0e1116";
        g.lineWidth = 2;
        g.strokeRect(x + 1, y + 1, cw - 2, ch - 2);
        // Horizontal cooling louver vents
        g.fillStyle = "#12161c";
        for (let vy = y + 8; vy < y + ch - 12; vy += 5) {
          g.fillRect(x + 6, vy, cw - 12, 2.2);
        }
        // Power/data junction pod & quarter-turn cabinet latch
        g.fillStyle = "#363e48";
        g.fillRect(x + cw * 0.36, y + ch - 11, cw * 0.28, 7);
        g.fillStyle = "#7a8490";
        g.fillRect(x + 5, y + 5, 3, 3);
        g.fillRect(x + cw - 8, y + 5, 3, 3);
      }
    }
    // Horizontal steel spine mounting rails across backplane
    g.fillStyle = "rgba(116, 126, 138, 0.45)";
    for (let r = 1; r < rows; r++) {
      g.fillRect(0, r * ch - 2, W, 4);
    }
    // High-voltage yellow safety diamond decal on center-right service door
    g.fillStyle = "#e8b418";
    g.fillRect(W * 0.62, H * 0.64, 18, 14);
    g.fillStyle = "#141414";
    g.fillRect(W * 0.62 + 7, H * 0.64 + 3, 4, 8);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// ---------------------------------------------------------------------------
// Live Giant Trackside LED Broadcast Jumbotron Controller (1024 × 512)
// Matches reference photograph (ref_jumbotron_real)
// ---------------------------------------------------------------------------

export function createJumbotronBoardController(track, venue = "APEX CIRCUIT") {
  const W = 1024, H = 512;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext?.("2d");

  const mapBox = { x: 492, y: 84, w: 512, h: 232 };
  const mapCache = buildCircuitMapProjection(track, mapBox.w, mapBox.h, 24);

  const texture = new THREE.CanvasTexture(canvas);
  texture.userData.live = true; // repainted while racing
  repainted(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;

  const screenMat = createOutdoorLedMaterial(texture, {
    variant: "jumbotron",
    ledCols: 320,
    ledRows: 160,
    cabCols: 10,
    cabRows: 5,
    dayNit: 1.40,
    nightNit: 0.78,
  });

  let lastDrawSec = -10;
  let lastSig = "";

  function draw(state) {
    if (!ctx) return;
    const mode = state?.mode || "grid";
    const flagMode = state?.flagMode ?? 0;
    const wet = !!state?.wet;
    const unit = state?.speedUnit === "mph" ? "mph" : "km/h";
    const lap = Math.max(1, state?.lap || 1);
    const totalLaps = Math.max(1, state?.totalLaps || 1);
    const circuitLabel = state?.venue || venue;
    const trapKmh = Math.max(0, Number(state?.speedTrapKmh) || 0);
    const liveKmh = Math.max(0, Number(state?.liveSpeedKmh) || 0);
    const dispKmh = trapKmh >= 40 ? trapKmh : (liveKmh >= 5 ? liveKmh : 298);
    const dispSpeed = Math.round(unit === "mph" ? dispKmh * 0.621371 : dispKmh);
    const trackTempC = trackTempCForState(state?.weatherKey, wet);

    // ---- 1. Broadcast Matte-Charcoal Background
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, "#171d27");
    bg.addColorStop(0.55, "#121720");
    bg.addColorStop(1, "#0d1118");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // ---- 2. Top Broadcast Header Band (y = 0 .. 76)
    const hdrG = ctx.createLinearGradient(0, 0, 0, 76);
    hdrG.addColorStop(0, "#232a36");
    hdrG.addColorStop(1, "#181e28");
    ctx.fillStyle = hdrG;
    ctx.fillRect(0, 0, W, 74);

    // Slanted geometric APEX championship emblem (left)
    ctx.save();
    ctx.translate(28, 38);
    ctx.transform(1, 0, -0.36, 1, 0, 0);
    ctx.fillStyle = "#e82c24";
    ctx.fillRect(0, -18, 12, 36);
    ctx.fillRect(17, -18, 8, 36);
    ctx.fillStyle = "#f4f7fb";
    ctx.font = "900 34px Arial, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("APEX", 32, 2);
    ctx.restore();

    // Vertical hairline divider
    ctx.fillStyle = "#485366";
    ctx.fillRect(174, 16, 2, 42);

    // Session & Lap Title
    ctx.fillStyle = "#f2f6fc";
    ctx.font = "800 31px Arial, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    let sessionText = "TIME TRIAL";
    let subText = "LIVE";
    if (mode === "ai_race") {
      sessionText = "RACE";
      subText = flagMode === 3 ? "FINISH" : `LAP ${Math.min(lap, totalLaps)}/${totalLaps}`;
    } else if (mode === "qualifying") {
      sessionText = "QUALIFYING";
      subText = "HOT LAP";
    } else if (mode === "replay") {
      sessionText = "REPLAY";
      subText = "TELEMETRY";
    } else if (mode === "grid") {
      sessionText = "GRAND PRIX";
      subText = "GRID";
    } else {
      sessionText = "TIME TRIAL";
      subText = state?.bestMs ? `PB ${fmtLapShort(state.bestMs)}` : "LIVE";
    }
    ctx.fillText(sessionText, 194, 39, 196);
    ctx.fillStyle = "#566378";
    ctx.fillRect(406, 18, 2, 38);
    ctx.fillStyle = "#cfd8e6";
    ctx.font = "700 28px Arial, system-ui, sans-serif";
    ctx.fillText(subText, 422, 39, 176);

    // Right Slanted Track Status Banner (matching reference diagonal cut!)
    let statusBg = "#1eb852";
    let statusFg = "#ffffff";
    let statusLabel = "TRACK CLEAR";
    if (flagMode === 4) {
      statusBg = "#c9161d";
      statusLabel = "RED FLAG";
    } else if (flagMode === 3) {
      statusBg = "#e8edf5";
      statusFg = "#0d1118";
      statusLabel = "CHECKERED";
    } else if (flagMode === 2) {
      statusBg = "#e8ad16";
      statusFg = "#10141a";
      statusLabel = "YELLOW FLAG";
    } else if (flagMode === 1 || wet) {
      statusBg = "#1e88e5";
      statusFg = "#ffffff";
      statusLabel = "WET TRACK";
    }
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(646, 0);
    ctx.lineTo(W, 0);
    ctx.lineTo(W, 74);
    ctx.lineTo(614, 74);
    ctx.closePath();
    ctx.fillStyle = statusBg;
    ctx.fill();
    if (flagMode === 3) {
      // Crisp checkered strip accent on left edge of finish banner
      ctx.fillStyle = "#11161e";
      for (let r = 0; r < 4; r++) {
        for (let k = 0; k < 2; k++) {
          if ((r + k) % 2 === 0) ctx.fillRect(638 + k * 16, r * 18.5, 16, 18.5);
        }
      }
    }
    ctx.fillStyle = statusFg;
    ctx.font = "900 32px Arial, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(statusLabel, 826, 39);
    ctx.restore();

    // Header bottom divider
    ctx.fillStyle = "#2b3545";
    ctx.fillRect(0, 74, W, 2);

    // ---- 3. Left Live Timing Tower (P1..P8, x = 16 .. 476, y = 84 .. 456)
    const tx = 16, ty = 84, tw = 460, rowH = 46;
    ctx.fillStyle = "#10151e";
    ctx.fillRect(tx, ty, tw, rowH * 8);

    const rows = state?.standings;
    const boardEntries = state?.boardEntries;
    const isAiRace = mode === "ai_race" && Array.isArray(rows) && rows.length > 0;

    for (let i = 0; i < 8; i++) {
      const ry = ty + i * rowH;
      let posStr = String(i + 1);
      let barCol = LEADERBOARD_ACCENTS[i % LEADERBOARD_ACCENTS.length];
      let codeStr = "---";
      let valStr = "—";
      let isHighlight = false;
      let isDim = false;

      if (isAiRace) {
        if (i < rows.length) {
          const r = rows[i];
          posStr = String(r.pos ?? (i + 1));
          barCol = r.hexCss || barCol;
          codeStr = toThreeLetterCode(r.code || r.name);
          valStr = r.out ? "OUT" : r.finished ? "FIN" : i === 0 ? "LEADER"
            : r.gapMetres != null ? (r.pos === 1 ? "TIED" : `+${r.gapMetres} m`)
              : `+${Math.max(0, Number(r.gapSec) || 0).toFixed(1)}s`;
          isHighlight = !!r.isPlayer;
        } else {
          isDim = true;
          barCol = "#2c3544";
          codeStr = "";
          valStr = "";
        }
      } else if (Array.isArray(boardEntries) && boardEntries.length > 0) {
        const p1Ms = boardEntries[0]?.ms || 0;
        const shownEntries = Math.min(7, boardEntries.length);
        if (i < shownEntries) {
          const e = boardEntries[i];
          posStr = String(i + 1);
          codeStr = toThreeLetterCode(e.name);
          valStr = i === 0
            ? fmtLapShort(e.ms)
            : `+${Math.max(0, (e.ms - p1Ms) * 0.001).toFixed(2)}s`;
          isHighlight = Boolean(state?.playerRank && state.playerRank === i + 1);
          if (isHighlight && state?.playerHexCss) barCol = state.playerHexCss;
        } else if (i === 7) {
          posStr = state?.playerRank ? String(state.playerRank) : "--";
          barCol = state?.playerHexCss || "#e83428";
          codeStr = toThreeLetterCode(state?.playerCode || "YOU");
          valStr = state?.bestMs ? fmtLapShort(state.bestMs) : "LIVE";
          isHighlight = true;
        } else {
          // Fill sparse fresh-circuit leaderboard rows with crisp live session telemetry
          const sBests = state?.sectorBests || [];
          const telemetryFill = [
            ["•", "#22d462", "BEST", state?.bestMs ? fmtLapShort(state.bestMs) : "--:--.--"],
            ["•", "#2d8cf0", "LAST", state?.lastMs ? fmtLapShort(state.lastMs) : "--:--.--"],
            ["•", "#c84bff", "OPT", state?.optimalMs ? fmtLapShort(state.optimalMs) : "--:--.--"],
            ["S1", "#22c55e", "SEC 1", sBests[0] ? fmtLapShort(sBests[0]) : "--.--"],
            ["S2", "#22c55e", "SEC 2", sBests[1] ? fmtLapShort(sBests[1]) : "--.--"],
            ["S3", "#22c55e", "SEC 3", sBests[2] ? fmtLapShort(sBests[2]) : "--.--"],
          ];
          const fillIdx = i - shownEntries;
          if (fillIdx < telemetryFill.length) {
            const f = telemetryFill[fillIdx];
            posStr = f[0];
            barCol = f[1];
            codeStr = f[2];
            valStr = f[3];
          } else {
            isDim = true;
            barCol = "#2a3342";
            codeStr = "";
            valStr = "";
          }
        }
      } else {
        // Local Practice / Clean Session Telemetry Rows (never fabricated fake driver names!)
        const pHex = state?.playerHexCss || "#e83428";
        const pCode = toThreeLetterCode(state?.playerCode || "YOU");
        const sBests = state?.sectorBests || [];
        const localSpec = [
          ["1", pHex, pCode, state?.bestMs ? fmtLapShort(state.bestMs) : "ON TRACK", true],
          ["•", "#2d8cf0", "LAST", state?.lastMs ? fmtLapShort(state.lastMs) : "--:--.--", false],
          ["•", "#c84bff", "OPT", state?.optimalMs ? fmtLapShort(state.optimalMs) : "--:--.--", false],
          ["S1", "#22c55e", "SEC 1", sBests[0] ? fmtLapShort(sBests[0]) : "--.--", false],
          ["S2", "#22c55e", "SEC 2", sBests[1] ? fmtLapShort(sBests[1]) : "--.--", false],
          ["S3", "#22c55e", "SEC 3", sBests[2] ? fmtLapShort(sBests[2]) : "--.--", false],
          ["•", "#e6a817", "TRAP", `${dispSpeed} ${unit}`, false],
          ["•", "#56647a", "SURF", wet ? "WET GRIP" : "DRY SLICK", false],
        ];
        const row = localSpec[i];
        posStr = row[0];
        barCol = row[1];
        codeStr = row[2];
        valStr = row[3];
        isHighlight = row[4];
      }

      // Row zebra background + subtle player highlight
      ctx.fillStyle = isHighlight
        ? "rgba(232, 52, 40, 0.22)"
        : (i % 2 === 0 ? "#171e29" : "#131923");
      ctx.fillRect(tx, ry, tw, rowH - 1);

      // Subtle hairline divider between rows
      ctx.fillStyle = "#263040";
      ctx.fillRect(tx, ry + rowH - 1, tw, 1);

      if (isDim) continue;

      // Position number
      ctx.fillStyle = isHighlight ? "#ffffff" : "#d4dde9";
      ctx.font = "900 30px Arial, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(posStr, tx + 32, ry + rowH * 0.52, 50);

      // Crisp full-height vertical team livery accent bar
      ctx.fillStyle = barCol;
      ctx.fillRect(tx + 64, ry + 6, 8, rowH - 13);

      // Driver 3-letter broadcast code (bold, crisp, balanced spacing matching reference)
      ctx.fillStyle = "#ffffff";
      ctx.font = "900 32px Arial, system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(codeStr, tx + 86, ry + rowH * 0.52, 160);

      // Right-aligned gap or lap time (tighter balance to code column like real broadcast)
      ctx.fillStyle = (i === 0 && isAiRace) ? "#ffffff" : (isHighlight ? "#ffe8e0" : "#dde6f2");
      ctx.font = "800 28px Consolas, monospace";
      ctx.textAlign = "right";
      ctx.fillText(valStr, tx + tw - 26, ry + rowH * 0.52, 195);
    }

    // Center vertical panel divider
    ctx.fillStyle = "#293344";
    ctx.fillRect(482, 84, 2, 372);

    // ---- 4. Right Upper: Live Circuit Outline & Moving Car Position Dots
    if (mapCache?.canvas && typeof ctx.drawImage === "function") {
      ctx.drawImage(mapCache.canvas, mapBox.x, mapBox.y, mapBox.w, mapBox.h);

      // Draw AI rival dots (live colored liveries with white halo)
      const aiDots = state?.aiDots;
      if (Array.isArray(aiDots)) {
        for (let k = 0; k < aiDots.length; k++) {
          const d = aiDots[k];
          if (!d?.pos) continue;
          const dx = mapBox.x + mapCache.projectX(d.pos[0]);
          const dy = mapBox.y + mapCache.projectY(d.pos[2]);
          ctx.beginPath();
          ctx.arc(dx, dy, 6.2, 0, Math.PI * 2);
          ctx.fillStyle = d.hexCss || "#38b6ff";
          ctx.fill();
          ctx.lineWidth = 1.8;
          ctx.strokeStyle = "#ffffff";
          ctx.stroke();
        }
      }

      // Draw Ghost dot (cyan) when chasing ghost in Time Trial
      const ghostPos = state?.ghostPos;
      if (ghostPos) {
        const gx = mapBox.x + mapCache.projectX(ghostPos[0]);
        const gy = mapBox.y + mapCache.projectY(ghostPos[2]);
        ctx.beginPath();
        ctx.arc(gx, gy, 6.2, 0, Math.PI * 2);
        ctx.fillStyle = "#38e8ff";
        ctx.fill();
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
      }

      // Draw Player dot (prominent crisp team color + bright white border)
      const pPos = state?.carPos;
      const px = mapBox.x + mapCache.projectX(pPos ? pPos[0] : mapCache.startX);
      const py = mapBox.y + mapCache.projectY(pPos ? pPos[2] : mapCache.startZ);
      ctx.beginPath();
      ctx.arc(px, py, 7.6, 0, Math.PI * 2);
      ctx.fillStyle = state?.playerHexCss || "#ef342a";
      ctx.fill();
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
    }

    // ---- 5. Right Mid: Live Speed Trap & S1 / S2 / S3 Sector Status Bars
    const rx = 506, rw = 492;
    ctx.fillStyle = "#a6b3c6";
    ctx.font = "800 22px Arial, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("SPEED TRAP", rx + 8, 336);

    ctx.fillStyle = "#f6f9ff";
    ctx.font = "900 32px Arial, system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(`${dispSpeed} ${unit}`, rx + rw - 10, 336);

    // S1 / S2 / S3 bars (states: 0=pending, 1=active, 2=yellow/done, 3=green PB, 4=purple overall best)
    const secStates = state?.sectorStates || [0, 0, 0];
    const barGap = 14;
    const barW = (rw - 16 - barGap * 2) / 3;
    for (let s = 0; s < 3; s++) {
      const bx = rx + 8 + s * (barW + barGap);
      const st = secStates[s] || 0;
      ctx.fillStyle = "#b4c0d2";
      ctx.font = "700 18px Arial, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(`S${s + 1}`, bx + barW * 0.5, 368);

      ctx.fillStyle = "#252e3c";
      fillRoundRect(ctx, bx, 381, barW, 9, 4);

      if (st > 0) {
        ctx.fillStyle = st === 4 ? "#c84bff"
          : st === 3 ? "#22d462"
            : st === 2 ? "#e8b422"
              : "#4da3ff";
        const frac = st === 1 ? 0.58 : 1.0;
        fillRoundRect(ctx, bx, 381, barW * frac, 9, 4);
      }
    }

    // ---- 6. Right Lower: Track Temperature & DRY/WET Condition Pill
    ctx.fillStyle = "#1c2432";
    fillRoundRect(ctx, rx + 4, 405, rw - 8, 48, 6);
    ctx.fillStyle = "#a4b2c4";
    ctx.font = "800 23px Arial, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("TRACK", rx + 22, 430);
    ctx.fillStyle = "#f2f6fc";
    ctx.font = "900 28px Arial, system-ui, sans-serif";
    ctx.fillText(`${trackTempC}°C`, rx + 118, 430);

    ctx.fillStyle = wet ? "#38dcff" : "#5ac2ff";
    ctx.font = "900 28px Arial, system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(wet ? "WET" : "DRY", rx + rw - 24, 430);

    // ---- 7. Bottom Official Timing Footer Strip (y = 464 .. 512)
    ctx.fillStyle = "#0e131b";
    ctx.fillRect(0, 464, W, 48);
    ctx.fillStyle = "#263042";
    ctx.fillRect(0, 464, W, 2);
    ctx.fillStyle = "#cbd5e3";
    ctx.font = "800 22px Arial, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`OFFICIAL TIMING  ·  ${circuitLabel}`, W * 0.5, 489, W - 40);

    texture.needsUpdate = true;
  }

  function update(state, force = false) {
    const t = Number(state?.timeSec) || 0;
    if (!force && t - lastDrawSec < 0.36 && t >= lastDrawSec) return false;
    // Build lightweight fingerprint so stationary/unchanged frames skip canvas redraw completely
    const rows = state?.standings;
    const pPos = state?.carPos;
    const pQuant = pPos ? `${Math.round(pPos[0] * 0.25)},${Math.round(pPos[2] * 0.25)}` : "0";
    const rowSig = Array.isArray(rows) && rows.length
      ? `${rows[0]?.code}:${rows[0]?.pos}:${rows.length}:${Math.round((rows[1]?.gapSec || 0) * 10)}`
      : `${state?.boardEntries?.length || 0}:${state?.bestMs || 0}:${state?.lastMs || 0}`;
    const secSig = state?.sectorStates ? `${state.sectorStates[0]}${state.sectorStates[1]}${state.sectorStates[2]}` : "000";
    const sig = `${state?.mode}|${state?.lap}|${state?.flagMode}|${state?.wet ? 1 : 0}|${state?.weatherKey}|${state?.speedUnit}|${Math.round(state?.speedTrapKmh || 0)}|${Math.round((state?.liveSpeedKmh || 0) * 0.5)}|${secSig}|${rowSig}|${pQuant}`;
    if (!force && sig === lastSig) return false;
    lastSig = sig;
    lastDrawSec = t;
    draw(state);
    return true;
  }

  // Paint crisp initial broadcast screen immediately at boot
  draw({ mode: "grid", venue, flagMode: 0, wet: false, weatherKey: "midday", speedUnit: "km/h", speedTrapKmh: 312 });

  return { texture, screenMat, update };
}

// ---------------------------------------------------------------------------
// Giant Trackside LED Broadcast Jumbotron 3D Hardware Assembly
// Matches ref_jumbotron_real (twin 3D galvanized lattice truss towers, poured
// concrete footings, bolted gusset baseplates, cantilevered anti-glare roof
// visor, vented modular LED cabinet backplanes, rear maintenance catwalk &
// caged vertical access ladder, + twin red aviation obstruction beacons).
// ---------------------------------------------------------------------------

function pushCylinderBeam(geos, ax, ay, az, bx, by, bz, radius, sides = 6) {
  const dir = new THREE.Vector3(bx - ax, by - ay, bz - az);
  const len = dir.length();
  if (len < 1e-4) return;
  const g = new THREE.CylinderGeometry(radius, radius, len, sides, 1, false);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  g.applyQuaternion(q);
  g.translate((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
  geos.push(g);
}

function pushBox(geos, w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  geos.push(g);
}

function mergeBufferGeos(geos) {
  let totalVerts = 0;
  let totalIdx = 0;
  const items = geos.map((g) => {
    const count = g.attributes.position.count;
    const idx = g.index ? g.index.array : null;
    totalVerts += count;
    totalIdx += idx ? idx.length : count;
    return { g, count, idx };
  });
  const pos = new Float32Array(totalVerts * 3);
  const nrm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const idxOut = totalVerts > 65535 ? new Uint32Array(totalIdx) : new Uint16Array(totalIdx);
  let vOff = 0, iOff = 0;
  for (const { g, count, idx } of items) {
    pos.set(g.attributes.position.array, vOff * 3);
    if (g.attributes.normal) nrm.set(g.attributes.normal.array, vOff * 3);
    if (g.attributes.uv) uv.set(g.attributes.uv.array, vOff * 2);
    if (idx) {
      for (let k = 0; k < idx.length; k++) idxOut[iOff + k] = idx[k] + vOff;
      iOff += idx.length;
    } else {
      for (let k = 0; k < count; k++) idxOut[iOff + k] = vOff + k;
      iOff += count;
    }
    vOff += count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  out.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idxOut, 1));
  out.computeBoundingSphere();
  return out;
}

/** Procedural weathered poured-concrete foundation texture (formwork joints, tie-holes, base soil splash). */
function createWeatheredConcreteTexture() {
  const W = 256, H = 256;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext?.("2d");
  if (g) {
    g.fillStyle = "#9da1a4";
    g.fillRect(0, 0, W, H);
    let s = 0x73c1a9f1;
    const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);
    // Subtle mottled concrete pour variation & mineral aggregate speckle
    for (let i = 0; i < 650; i++) {
      const x = rnd() * W, y = rnd() * H;
      const w = 2 + rnd() * 14, h = 2 + rnd() * 9;
      const v = 132 + Math.floor(rnd() * 42);
      g.fillStyle = `rgba(${v},${v + 1},${v - 2},${0.08 + rnd() * 0.14})`;
      g.fillRect(x, y, w, h);
    }
    // Horizontal formwork seam lines & recessed tie-rod dimples
    g.fillStyle = "rgba(48, 52, 56, 0.34)";
    g.fillRect(0, 84, W, 2);
    g.fillRect(0, 172, W, 2);
    g.fillStyle = "rgba(42, 46, 48, 0.45)";
    for (const ty of [44, 128, 212]) {
      for (const tx of [48, 128, 208]) {
        g.beginPath();
        g.arc(tx, ty, 3.2, 0, Math.PI * 2);
        g.fill();
      }
    }
    // Rainwater vertical drip streaks from top cap
    for (let i = 0; i < 28; i++) {
      const sx = rnd() * W;
      const len = 36 + rnd() * 120;
      const dg = g.createLinearGradient(0, 0, 0, len);
      dg.addColorStop(0, "rgba(44, 46, 42, 0.24)");
      dg.addColorStop(1, "rgba(44, 46, 42, 0)");
      g.fillStyle = dg;
      g.fillRect(sx, 0, 2 + rnd() * 4, len);
    }
    // Damp earth/grass moss splash gradient along lower half of concrete pier
    const moss = g.createLinearGradient(0, H * 0.52, 0, H);
    moss.addColorStop(0, "rgba(56, 58, 44, 0)");
    moss.addColorStop(0.55, "rgba(54, 56, 42, 0.22)");
    moss.addColorStop(1, "rgba(42, 46, 34, 0.56)");
    g.fillStyle = moss;
    g.fillRect(0, H * 0.52, W, H * 0.48);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

/** Build shared geometries + materials for all Giant Trackside LED Jumbotrons on a circuit. */
export function createJumbotronKit(track, venue = "APEX CIRCUIT") {
  const controller = createJumbotronBoardController(track, venue);

  const concreteTex = createWeatheredConcreteTexture();
  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0xb4b6b4,
    map: concreteTex,
    roughness: 0.92,
    metalness: 0.03,
    envMapIntensity: 0.36,
  });
  const galvSteelMat = new THREE.MeshStandardMaterial({
    color: 0x949ba2,
    roughness: 0.46,
    metalness: 0.74,
    envMapIntensity: 1.08,
  });
  const bezelMat = new THREE.MeshStandardMaterial({
    color: 0x161a20,
    roughness: 0.48,
    metalness: 0.42,
    envMapIntensity: 0.85,
  });
  const rearCabTex = createRearCabinetTexture();
  const rearCabMat = new THREE.MeshStandardMaterial({
    map: rearCabTex,
    roughness: 0.56,
    metalness: 0.52,
    envMapIntensity: 0.72,
  });
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0x450808,
    emissive: new THREE.Color(0xff2218),
    emissiveIntensity: 2.2,
    roughness: 0.18,
    metalness: 0.12,
  });
  beaconMat.userData.isAviationBeacon = true;

  // ---- 1. Poured-Concrete Foundation Plinths (deep-grounded so steep slopes never show air gaps)
  const concGeos = [];
  for (const tx of [-3.45, 3.45]) {
    // Deep buried concrete pier extending to y = -2.6m below embankment slope
    pushBox(concGeos, 2.30, 3.45, 2.00, tx, -0.88, -0.52);
    // Crisp chamfered concrete cap pad on top (y = 0.85 .. 1.00)
    pushBox(concGeos, 2.42, 0.16, 2.12, tx, 0.92, -0.52);
  }
  // 3rd concrete footing supporting cantilevered right-side rear access ladder & landing
  pushBox(concGeos, 1.55, 3.10, 1.45, 5.75, -0.82, -1.78);
  pushBox(concGeos, 1.65, 0.14, 1.55, 5.75, 0.78, -1.78);
  const concreteGeo = mergeBufferGeos(concGeos);

  // ---- 2. Galvanized 3D Lattice Truss Towers, Gusset Baseplates, Roof Canopy, Catwalk & Caged Ladder
  const galvGeos = [];
  const trussTopY = 10.75;
  const trussBaseY = 1.00;
  const halfSpanX = 0.54;
  const halfSpanZ = 0.54;
  const trussCenterZ = -0.52;
  const bayCount = 7;

  for (const tx of [-3.45, 3.45]) {
    // 4 main vertical steel chords + bolted baseplates & gusset ribs
    for (const dx of [-halfSpanX, halfSpanX]) {
      for (const dz of [-halfSpanZ, halfSpanZ]) {
        const cx = tx + dx;
        const cz = trussCenterZ + dz;
        pushBox(galvGeos, 0.15, trussTopY - trussBaseY, 0.15, cx, (trussTopY + trussBaseY) * 0.5, cz);
        // Heavy bolted baseplate + stiffening gussets
        pushBox(galvGeos, 0.36, 0.06, 0.36, cx, trussBaseY + 0.03, cz);
        pushBox(galvGeos, 0.05, 0.24, 0.28, cx, trussBaseY + 0.15, cz);
        pushBox(galvGeos, 0.28, 0.24, 0.05, cx, trussBaseY + 0.15, cz);
      }
    }
    // Horizontal girts & alternating diagonal X-bracing on all 4 faces of each lattice tower
    const stepH = (trussTopY - trussBaseY) / bayCount;
    for (let b = 0; b <= bayCount; b++) {
      const y = trussBaseY + b * stepH;
      const xL = tx - halfSpanX, xR = tx + halfSpanX;
      const zF = trussCenterZ + halfSpanZ, zB = trussCenterZ - halfSpanZ;
      pushCylinderBeam(galvGeos, xL, y, zF, xR, y, zF, 0.042, 6);
      pushCylinderBeam(galvGeos, xL, y, zB, xR, y, zB, 0.042, 6);
      pushCylinderBeam(galvGeos, xL, y, zF, xL, y, zB, 0.042, 6);
      pushCylinderBeam(galvGeos, xR, y, zF, xR, y, zB, 0.042, 6);
      if (b < bayCount) {
        const yNext = y + stepH;
        const flip = (b % 2) === 0;
        // Front & back face diagonals
        pushCylinderBeam(galvGeos, flip ? xL : xR, y, zF, flip ? xR : xL, yNext, zF, 0.034, 6);
        pushCylinderBeam(galvGeos, flip ? xR : xL, y, zB, flip ? xL : xR, yNext, zB, 0.034, 6);
        // Left & right side face X-diagonals
        pushCylinderBeam(galvGeos, xL, y, zF, xL, yNext, zB, 0.032, 6);
        pushCylinderBeam(galvGeos, xL, y, zB, xL, yNext, zF, 0.032, 6);
        pushCylinderBeam(galvGeos, xR, y, zF, xR, yNext, zB, 0.032, 6);
        pushCylinderBeam(galvGeos, xR, y, zB, xR, yNext, zF, 0.032, 6);
      }
    }
  }

  // Horizontal steel truss spine beams tying the twin towers together behind the LED cabinet
  for (const sy of [5.15, 7.65, 10.15]) {
    pushBox(galvGeos, 10.60, 0.16, 0.16, 0, sy, -0.10);
    pushBox(galvGeos, 8.20, 0.14, 0.14, 0, sy, -1.04);
  }
  // Diagonal cross-braces spanning between the twin towers behind the cabinet
  pushCylinderBeam(galvGeos, -2.90, 5.15, -1.04, 0.0, 10.15, -1.04, 0.042, 6);
  pushCylinderBeam(galvGeos, 2.90, 5.15, -1.04, 0.0, 10.15, -1.04, 0.042, 6);
  pushCylinderBeam(galvGeos, -2.90, 10.15, -1.04, 0.0, 5.15, -1.04, 0.042, 6);
  pushCylinderBeam(galvGeos, 2.90, 10.15, -1.04, 0.0, 5.15, -1.04, 0.042, 6);

  // Overhanging anti-glare metal sun-visor roof canopy (pitched gently back for rain runoff)
  pushBox(galvGeos, 11.75, 0.11, 2.25, 0, 10.88, 0.06, -0.055);
  pushBox(galvGeos, 11.78, 0.14, 0.08, 0, 10.81, 1.18); // crisp front gutter fascia lip
  // Underside roof truss brackets
  for (const bx of [-5.1, -3.45, -1.7, 0, 1.7, 3.45, 5.1]) {
    pushBox(galvGeos, 0.08, 0.14, 1.85, bx, 10.74, 0.10);
  }

  // Rear & Right-Side Galvanized Service Catwalk Platform (y = 4.65m) + Twin Safety Handrails
  const catY = 4.65;
  const catZ = -1.68;
  // Main rear walkway deck spanning behind cabinet and cantilevering out to right landing (x = -4.2 .. +6.35)
  pushBox(galvGeos, 10.55, 0.09, 1.16, 1.075, catY, catZ);
  // Support legs down to 3rd concrete footing on right landing
  for (const lx of [5.15, 6.28]) {
    for (const lz of [-1.22, -2.18]) {
      pushBox(galvGeos, 0.11, catY - 0.85, 0.11, lx, (catY + 0.85) * 0.5, lz);
    }
  }
  pushCylinderBeam(galvGeos, 5.15, 0.90, -1.22, 6.28, catY, -1.22, 0.032, 6);
  pushCylinderBeam(galvGeos, 5.15, 0.90, -2.18, 6.28, catY, -2.18, 0.032, 6);
  // Toe kick-plate along catwalk perimeter
  pushBox(galvGeos, 10.55, 0.16, 0.035, 1.075, catY + 0.12, catZ - 0.57);
  pushBox(galvGeos, 0.035, 0.16, 1.16, 6.34, catY + 0.12, catZ);
  pushBox(galvGeos, 0.035, 0.16, 1.16, -4.19, catY + 0.12, catZ);
  // Rear handrail stanchions & twin safety rails
  for (const ry of [catY + 0.56, catY + 1.08]) {
    pushCylinderBeam(galvGeos, -4.19, ry, catZ - 0.57, 6.34, ry, catZ - 0.57, 0.026, 6);
    pushCylinderBeam(galvGeos, 6.34, ry, catZ - 0.57, 6.34, ry, catZ + 0.57, 0.026, 6);
    pushCylinderBeam(galvGeos, -4.19, ry, catZ - 0.57, -4.19, ry, catZ + 0.57, 0.026, 6);
  }
  for (let px = -4.19; px <= 6.35; px += 1.50) {
    pushCylinderBeam(galvGeos, px, catY, catZ - 0.57, px, catY + 1.10, catZ - 0.57, 0.028, 6);
  }
  pushCylinderBeam(galvGeos, 6.34, catY, catZ + 0.57, 6.34, catY + 1.10, catZ + 0.57, 0.028, 6);

  // Upper rear service balcony (y = 7.75m, behind upper cabinets)
  const upCatY = 7.75;
  pushBox(galvGeos, 9.6, 0.08, 0.96, 0.5, upCatY, -1.62);
  for (const ry of [upCatY + 0.54, upCatY + 1.04]) {
    pushCylinderBeam(galvGeos, -4.3, ry, -2.08, 5.3, ry, -2.08, 0.024, 6);
  }
  for (let px = -4.3; px <= 5.35; px += 1.60) {
    pushCylinderBeam(galvGeos, px, upCatY, -2.08, px, upCatY + 1.06, -2.08, 0.026, 6);
  }

  // Caged Vertical Maintenance Access Ladder on Right Side (x = 5.75, z = -1.16)
  const ladX = 5.72;
  const ladZ = -1.16;
  const ladBotY = 1.15;
  const ladTopY = 9.55;
  pushCylinderBeam(galvGeos, ladX - 0.24, ladBotY, ladZ, ladX - 0.24, ladTopY, ladZ, 0.028, 6);
  pushCylinderBeam(galvGeos, ladX + 0.24, ladBotY, ladZ, ladX + 0.24, ladTopY, ladZ, 0.028, 6);
  for (let ly = ladBotY + 0.25; ly <= ladTopY - 0.1; ly += 0.34) {
    pushCylinderBeam(galvGeos, ladX - 0.24, ly, ladZ, ladX + 0.24, ly, ladZ, 0.016, 6);
  }
  // Safety cage hoops + 3 vertical cage straps (y = 3.2 .. 9.6m, iconic silhouette from ref!)
  const cageR = 0.44;
  const cageCz = ladZ - 0.34;
  for (let hy = 3.25; hy <= 9.55; hy += 0.90) {
    const segs = 10;
    for (let s = 0; s < segs; s++) {
      const a0 = -Math.PI * 0.15 + (s / segs) * Math.PI * 1.30;
      const a1 = -Math.PI * 0.15 + ((s + 1) / segs) * Math.PI * 1.30;
      pushCylinderBeam(
        galvGeos,
        ladX + Math.cos(a0) * cageR, hy, cageCz - Math.sin(a0) * cageR,
        ladX + Math.cos(a1) * cageR, hy, cageCz - Math.sin(a1) * cageR,
        0.018, 5,
      );
    }
  }
  for (const ang of [Math.PI * 0.18, Math.PI * 0.50, Math.PI * 0.82]) {
    const vx = ladX + Math.cos(ang) * cageR;
    const vz = cageCz - Math.sin(ang) * cageR;
    pushCylinderBeam(galvGeos, vx, 3.25, vz, vx, 9.55, vz, 0.017, 5);
  }

  // Weatherproof NEMA Fiber/Power Control Cabinet + Steel Conduit Pipes on Right Truss
  pushBox(galvGeos, 0.72, 1.05, 0.42, 4.15, 2.35, -0.95);
  pushCylinderBeam(galvGeos, 4.15, 2.85, -0.95, 4.15, 4.75, -0.35, 0.032, 6);

  // Lightning rod finial atop right roof edge
  pushCylinderBeam(galvGeos, 5.42, 10.90, 0.05, 5.42, 12.25, 0.05, 0.018, 6);

  const galvGeo = mergeBufferGeos(galvGeos);

  // ---- 3. Matte-Black Extruded Aluminum Cabinet Housing & Recessed Anti-Glare Front Bezel
  const cabGeos = [];
  const cabY = 7.62;
  const cabW = 11.24;
  const cabH = 5.96;
  const cabD = 0.86;
  const cabZ = 0.46; // forward of rear lattice truss
  // Main structural cabinet enclosure
  pushBox(cabGeos, cabW, cabH, cabD, 0, cabY, cabZ);
  // Raised extruded perimeter bezel rails protruding +0.12m proud of screen face (recessed LED cavity!)
  const bzZ = cabZ + cabD * 0.5 + 0.06;
  const rim = 0.30;
  pushBox(cabGeos, cabW, rim, 0.14, 0, cabY + cabH * 0.5 - rim * 0.5, bzZ);
  pushBox(cabGeos, cabW, rim, 0.14, 0, cabY - cabH * 0.5 + rim * 0.5, bzZ);
  pushBox(cabGeos, rim, cabH - rim * 2, 0.14, -cabW * 0.5 + rim * 0.5, cabY, bzZ);
  pushBox(cabGeos, rim, cabH - rim * 2, 0.14, cabW * 0.5 - rim * 0.5, cabY, bzZ);
  // Twin rooftop aviation beacon mounting collars sitting cleanly atop pitched canopy
  for (const bx of [-5.22, 5.22]) {
    pushBox(cabGeos, 0.22, 0.14, 0.22, bx, 11.02, 0.55);
  }
  const bezelGeo = mergeBufferGeos(cabGeos);

  // ---- 4. Front Live SMD LED Screen Face (10.64m × 5.36m, cleanly proud of cabinet core inside bezel)
  const screenGeo = new THREE.PlaneGeometry(10.64, 5.36);
  screenGeo.translate(0, cabY, cabZ + cabD * 0.5 + 0.012);

  // ---- 5. Rear Vented Modular LED Cabinet Backplane Face
  const rearGeo = new THREE.PlaneGeometry(10.64, 5.36);
  rearGeo.rotateY(Math.PI);
  rearGeo.translate(0, cabY, cabZ - cabD * 0.5 - 0.012);

  // ---- 6. Twin Rooftop Red Aviation Obstruction Beacons
  const beaconGeos = [];
  for (const bx of [-5.22, 5.22]) {
    const d = new THREE.CylinderGeometry(0.085, 0.10, 0.16, 10);
    d.translate(bx, 11.16, 0.55);
    beaconGeos.push(d);
  }
  const beaconGeo = mergeBufferGeos(beaconGeos);

  function createInstance() {
    const g = new THREE.Group();
    g.name = "Trackside LED Jumbotron";

    const concMesh = new THREE.Mesh(concreteGeo, concreteMat);
    concMesh.name = "Jumbotron concrete footings";
    concMesh.castShadow = true;
    concMesh.receiveShadow = true;
    g.add(concMesh);

    const galvMesh = new THREE.Mesh(galvGeo, galvSteelMat);
    galvMesh.name = "Jumbotron galvanized lattice truss";
    galvMesh.castShadow = true;
    galvMesh.receiveShadow = true;
    g.add(galvMesh);

    const bezelMesh = new THREE.Mesh(bezelGeo, bezelMat);
    bezelMesh.name = "Jumbotron LED housing bezel";
    bezelMesh.castShadow = true;
    bezelMesh.receiveShadow = true;
    bezelMesh.layers.enable(REFLECT_CAR_LAYER);
    g.add(bezelMesh);

    const screenMesh = new THREE.Mesh(screenGeo, controller.screenMat);
    screenMesh.name = "Jumbotron SMD LED screen";
    screenMesh.castShadow = false;
    screenMesh.receiveShadow = false;
    screenMesh.layers.enable(REFLECT_CAR_LAYER);
    g.add(screenMesh);

    const rearMesh = new THREE.Mesh(rearGeo, rearCabMat);
    rearMesh.name = "Jumbotron rear modular cabinets";
    rearMesh.castShadow = false;
    rearMesh.receiveShadow = true;
    rearMesh.layers.enable(REFLECT_CAR_LAYER);
    g.add(rearMesh);

    const beaconMesh = new THREE.Mesh(beaconGeo, beaconMat);
    beaconMesh.name = "Jumbotron aviation beacons";
    beaconMesh.castShadow = false;
    beaconMesh.layers.enable(REFLECT_CAR_LAYER);
    g.add(beaconMesh);

    return g;
  }

  return {
    createInstance,
    update: controller.update,
    screenMat: controller.screenMat,
    beaconMat,
  };
}

// ---------------------------------------------------------------------------
// Live Vertical 3-Sided Pit-Complex Timing / Scoring Tower Controller (384 × 1536)
// Matches Vertical Pylon Reference Photograph (ref_timing_tower_real)
// ---------------------------------------------------------------------------

export function createTimingTowerController(track, guide, venue = "APEX CIRCUIT") {
  const W = 384, H = 1536;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext?.("2d");

  const mapH = 264;
  const mapCache = buildCircuitMapProjection(track, W - 28, mapH - 22, 18);

  const texture = new THREE.CanvasTexture(canvas);
  texture.userData.live = true; // repainted while racing
  repainted(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;

  const screenMat = createOutdoorLedMaterial(texture, {
    variant: "timing_tower",
    ledCols: 128,
    ledRows: 448,
    cabCols: 2,
    cabRows: 11,
    dayNit: 1.44,
    nightNit: 0.78,
  });

  const kmStr = guide?.length ? (guide.length / 1000).toFixed(2) + " KM" : "4.20 KM";
  const turnsStr = guide?.turns ? `${guide.turns.length} TURNS` : "14 TURNS";

  let lastDrawSec = -10;
  let lastSig = "";

  function draw(state) {
    if (!ctx) return;
    const mode = state?.mode || "grid";
    const flagMode = state?.flagMode ?? 0;
    const wet = !!state?.wet;
    const unit = state?.speedUnit === "mph" ? "mph" : "km/h";
    const lap = Math.max(1, state?.lap || 1);
    const totalLaps = Math.max(1, state?.totalLaps || 1);
    const trapKmh = Math.max(0, Number(state?.speedTrapKmh) || 0);
    const liveKmh = Math.max(0, Number(state?.liveSpeedKmh) || 0);
    const dispKmh = trapKmh >= 40 ? trapKmh : (liveKmh >= 5 ? liveKmh : 298);
    const dispSpeed = Math.round(unit === "mph" ? dispKmh * 0.621371 : dispKmh);

    // Deep matte-black LED wall substrate
    ctx.fillStyle = "#10141b";
    ctx.fillRect(0, 0, W, H);

    // ---- 1. Top Status / Lap Banner (y = 0 .. 142) — exact green/flag header from ref!
    let hdrBg = "#1cb549";
    let hdrFg = "#ffffff";
    let hdrText = "TIME TRIAL";
    if (flagMode === 4) {
      hdrBg = "#c9161d";
      hdrText = "RED FLAG";
    } else if (flagMode === 3) {
      hdrBg = "#eef2f7";
      hdrFg = "#10141b";
      hdrText = "FINISH";
    } else if (flagMode === 2) {
      hdrBg = "#e8ad16";
      hdrFg = "#10141b";
      hdrText = "YELLOW";
    } else if (mode === "ai_race") {
      hdrBg = wet ? "#1e88e5" : "#1cb549";
      hdrText = `LAP ${Math.min(lap, totalLaps)}/${totalLaps}`;
    } else if (mode === "qualifying") {
      hdrBg = "#1cb549";
      hdrText = "QUALI";
    } else if (wet) {
      hdrBg = "#1e88e5";
      hdrText = "WET TRACK";
    } else if (mode === "grid") {
      hdrBg = "#1cb549";
      hdrText = "GRID LIVE";
    }
    ctx.fillStyle = hdrBg;
    ctx.fillRect(0, 0, W, 138);
    ctx.fillStyle = hdrFg;
    ctx.font = "900 58px Arial, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(hdrText, W * 0.5, 72, W - 26);

    // Crisp dotted bright horizontal rule under header (matches macro reference!)
    ctx.fillStyle = "#9aa7ba";
    ctx.fillRect(0, 140, W, 4);

    // ---- 2. 10 High-Legibility Vertical Scoring Rows (y = 148 .. 1228, 108px each)
    const rowStart = 148;
    const rowH = 108;
    const rows = state?.standings;
    const boardEntries = state?.boardEntries;
    const isAiRace = mode === "ai_race" && Array.isArray(rows) && rows.length > 0;
    const pHex = state?.playerHexCss || "#e83428";
    const pCode = toThreeLetterCode(state?.playerCode || "YOU");

    for (let i = 0; i < 10; i++) {
      const ry = rowStart + i * rowH;
      let leftPos = String(i + 1);
      let mainText = "";
      let barCol = LEADERBOARD_ACCENTS[i % LEADERBOARD_ACCENTS.length];
      let isHighlight = false;
      let isMetric = false;

      if (isAiRace) {
        if (i < rows.length) {
          const r = rows[i];
          leftPos = String(r.pos ?? (i + 1));
          mainText = toThreeLetterCode(r.code || r.name);
          barCol = r.hexCss || barCol;
          isHighlight = !!r.isPlayer;
        } else if (i === rows.length) {
          isMetric = true;
          leftPos = "TRAP";
          mainText = `${dispSpeed}`;
          barCol = "#38c8ff";
        } else if (i === rows.length + 1) {
          isMetric = true;
          leftPos = "BEST";
          mainText = state?.bestMs ? fmtLapShort(state.bestMs) : "--:--";
          barCol = "#c84bff";
        } else if (i === rows.length + 2) {
          isMetric = true;
          leftPos = "TEMP";
          mainText = `${trackTempCForState(state?.weatherKey, wet)}°C`;
          barCol = wet ? "#38dcff" : "#e6a817";
        } else {
          leftPos = "";
          mainText = "";
          barCol = "#232a36";
        }
      } else if (Array.isArray(boardEntries) && boardEntries.length > 0) {
        const shownEntries = Math.min(7, boardEntries.length);
        if (i < shownEntries) {
          const e = boardEntries[i];
          leftPos = String(i + 1);
          mainText = toThreeLetterCode(e.name);
          isHighlight = Boolean(state?.playerRank && state.playerRank === i + 1);
          if (isHighlight) barCol = pHex;
        } else if (i === 7) {
          isMetric = true;
          leftPos = "BEST";
          mainText = state?.bestMs ? fmtLapShort(state.bestMs) : fmtLapShort(boardEntries[0]?.ms);
          barCol = "#22d462";
        } else if (i === 8) {
          isMetric = true;
          leftPos = "TRAP";
          mainText = `${dispSpeed}`;
          barCol = "#38c8ff";
        } else if (i === 9) {
          isMetric = true;
          leftPos = "SURF";
          mainText = wet ? "WET" : "DRY";
          barCol = wet ? "#38dcff" : "#5ac2ff";
        } else {
          const sBests = state?.sectorBests || [];
          const fill = [
            ["LAST", state?.lastMs ? fmtLapShort(state.lastMs) : "--:--", "#2d8cf0"],
            ["OPT", state?.optimalMs ? fmtLapShort(state.optimalMs) : "--:--", "#c84bff"],
            ["S1", sBests[0] ? fmtLapShort(sBests[0]) : "--.--", "#22c55e"],
            ["S2", sBests[1] ? fmtLapShort(sBests[1]) : "--.--", "#22c55e"],
            ["S3", sBests[2] ? fmtLapShort(sBests[2]) : "--.--", "#22c55e"],
            ["TEMP", `${trackTempCForState(state?.weatherKey, wet)}°C`, "#e6a817"],
          ];
          const f = fill[i - shownEntries];
          if (f) {
            isMetric = true;
            leftPos = f[0];
            mainText = f[1];
            barCol = f[2];
          } else {
            leftPos = "";
            mainText = "";
            barCol = "#232a36";
          }
        }
      } else {
        // Local Practice / Time Trial Tower
        const sBests = state?.sectorBests || [];
        const spec = [
          [false, "1", pCode, pHex, true],
          [true, "BEST", state?.bestMs ? fmtLapShort(state.bestMs) : "--:--", "#22d462", false],
          [true, "LAST", state?.lastMs ? fmtLapShort(state.lastMs) : "--:--", "#2d8cf0", false],
          [true, "OPT", state?.optimalMs ? fmtLapShort(state.optimalMs) : "--:--", "#c84bff", false],
          [true, "S1", sBests[0] ? fmtLapShort(sBests[0]) : "--.--", "#22c55e", false],
          [true, "S2", sBests[1] ? fmtLapShort(sBests[1]) : "--.--", "#22c55e", false],
          [true, "S3", sBests[2] ? fmtLapShort(sBests[2]) : "--.--", "#22c55e", false],
          [true, "TRAP", `${dispSpeed}`, "#38c8ff", false],
          [true, "TEMP", `${trackTempCForState(state?.weatherKey, wet)}°C`, "#e6a817", false],
          [true, "SURF", wet ? "WET" : "DRY", wet ? "#38dcff" : "#5ac2ff", false],
        ];
        const s = spec[i];
        isMetric = s[0];
        leftPos = s[1];
        mainText = s[2];
        barCol = s[3];
        isHighlight = s[4];
      }

      // Row matte background
      ctx.fillStyle = isHighlight
        ? "rgba(232, 52, 40, 0.24)"
        : (i % 2 === 0 ? "#161b24" : "#12161e");
      ctx.fillRect(0, ry, W, rowH - 5);

      // Full-height bright left team-color vertical stripe (24px wide — matches ref_timing_tower_real!)
      if (leftPos || mainText) {
        ctx.fillStyle = barCol;
        ctx.fillRect(4, ry + 5, 22, rowH - 14);
      }

      // Text layout
      ctx.textBaseline = "middle";
      if (isMetric) {
        ctx.fillStyle = "#b0bdd0";
        ctx.font = "900 36px Arial, system-ui, sans-serif";
        ctx.textAlign = "left";
        ctx.fillText(leftPos, 40, ry + rowH * 0.52, 118);

        ctx.fillStyle = "#ffffff";
        ctx.font = "900 50px Consolas, monospace";
        ctx.textAlign = "right";
        ctx.fillText(mainText, W - 18, ry + rowH * 0.52, W - 165);
      } else if (leftPos) {
        // Iconic giant P1..P10 "1  ABC" broadcast layout!
        ctx.fillStyle = "#e8eef7";
        ctx.font = "900 62px Arial, system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(leftPos, 80, ry + rowH * 0.52, 84);

        ctx.fillStyle = "#ffffff";
        ctx.font = "900 66px Arial, system-ui, sans-serif";
        ctx.textAlign = "left";
        ctx.fillText(mainText, 138, ry + rowH * 0.52, W - 154);
      }

      // Crisp dotted luminous horizontal separator between rows (exact match to right macro panel!)
      ctx.fillStyle = "#7b8799";
      for (let dx = 4; dx < W - 4; dx += 10) {
        ctx.fillRect(dx, ry + rowH - 4, 6, 3);
      }
    }

    // ---- 3. Bottom Live Circuit Map & Circuit Stats Strip (y = 1232 .. 1536)
    ctx.fillStyle = "#0e1218";
    ctx.fillRect(0, 1232, W, H - 1232);

    if (mapCache?.canvas && typeof ctx.drawImage === "function") {
      const mx = 14, my = 1238;
      ctx.drawImage(mapCache.canvas, mx, my, mapCache.width, mapCache.height);

      // Live player/leader dot on tower track map
      const aiDots = state?.aiDots;
      if (Array.isArray(aiDots)) {
        for (let k = 0; k < aiDots.length; k++) {
          const d = aiDots[k];
          if (!d?.pos) continue;
          ctx.beginPath();
          ctx.arc(mx + mapCache.projectX(d.pos[0]), my + mapCache.projectY(d.pos[2]), 5.5, 0, Math.PI * 2);
          ctx.fillStyle = d.hexCss || "#38b6ff";
          ctx.fill();
        }
      }
      const pPos = state?.carPos;
      const px = mx + mapCache.projectX(pPos ? pPos[0] : mapCache.startX);
      const py = my + mapCache.projectY(pPos ? pPos[2] : mapCache.startZ);
      ctx.beginPath();
      ctx.arc(px, py, 7.5, 0, Math.PI * 2);
      ctx.fillStyle = pHex;
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
    }

    // Bottom circuit footer bar
    ctx.fillStyle = "#e62d24";
    ctx.fillRect(0, H - 48, W, 48);
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 24px Arial, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`${kmStr}  ·  ${turnsStr}`, W * 0.5, H - 24, W - 20);

    texture.needsUpdate = true;
  }

  function update(state, force = false) {
    const t = Number(state?.timeSec) || 0;
    // Staggered cadence (~0.48s) so tower and jumbotron never upload textures on the same frame
    if (!force && t - lastDrawSec < 0.48 && t >= lastDrawSec) return false;
    const rows = state?.standings;
    const pPos = state?.carPos;
    const pQuant = pPos ? `${Math.round(pPos[0] * 0.16)},${Math.round(pPos[2] * 0.16)}` : "0";
    const rowSig = Array.isArray(rows) && rows.length
      ? `${rows[0]?.code}:${rows[0]?.pos}:${rows[1]?.code}:${rows.length}`
      : `${state?.boardEntries?.length || 0}:${state?.bestMs || 0}:${state?.lastMs || 0}`;
    const sig = `${state?.mode}|${state?.lap}|${state?.flagMode}|${state?.wet ? 1 : 0}|${state?.weatherKey}|${Math.round(state?.speedTrapKmh || 0)}|${rowSig}|${pQuant}`;
    if (!force && sig === lastSig) return false;
    lastSig = sig;
    lastDrawSec = t;
    draw(state);
    return true;
  }

  // Paint crisp initial tower scoring display immediately at boot
  draw({ mode: "grid", venue, flagMode: 0, wet: false, weatherKey: "midday", speedUnit: "km/h", speedTrapKmh: 312 });

  return { texture, screenMat, update };
}

/**
 * Builds the true-to-life Vertical 3-Sided Timing Tower Pylon directly into `pg`
 * (compatible with batchArchitecture(pg): keeps shared archConcreteAoMat / archSteelMat /
 * archSteelLightMat + brushed aluminum curved fairings, sculpted dark crown pod, twin red
 * aviation obstruction beacons + whip antenna, and 3-sided recessed SMD LED scoring screens).
 */
export function addPitTimingTowerToGroup(pg, {
  towerX,
  towerZ,
  towerH,
  archConcreteAoMat,
  archSteelMat,
  archSteelLightMat,
  towerAluminumMat,
  crownMat,
  beaconMat,
  screenMat,
  makeAoBoxGeo,
}) {
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);

  // 1. Chamfered Poured-Concrete Plinth (deep-buried to y = -1.8m, top deck at y = +0.84m)
  const plinthMain = new THREE.Mesh(makeAoBoxGeo(0.58, 0.96, 0.96, 0.84), archConcreteAoMat);
  plinthMain.scale.set(3.40, 2.65, 2.75);
  plinthMain.position.set(towerX, -0.48, towerZ);
  pg.add(plinthMain);

  const plinthCap = new THREE.Mesh(makeAoBoxGeo(0.76, 0.98, 0.98, 0.90), archConcreteAoMat);
  plinthCap.scale.set(3.12, 0.16, 2.48);
  plinthCap.position.set(towerX, 0.92, towerZ);
  pg.add(plinthCap);

  // Subtle concrete service step & conduit curb along front face
  const stepCurb = new THREE.Mesh(makeAoBoxGeo(0.64, 0.96, 0.96, 0.84), archConcreteAoMat);
  stepCurb.scale.set(1.45, 0.36, 0.42);
  stepCurb.position.set(towerX, 0.18, towerZ - 1.52);
  pg.add(stepCurb);

  // 2. Bolted Galvanized Steel Pedestal Base Flanges & Gussets (y = 1.00 .. 1.72m, matches ref!)
  for (const fx of [-0.90, 0.90]) {
    const basePlate = new THREE.Mesh(boxGeo, archSteelLightMat);
    basePlate.scale.set(0.82, 0.08, 0.86);
    basePlate.position.set(towerX + fx, 1.04, towerZ);
    pg.add(basePlate);

    const pedCol = new THREE.Mesh(boxGeo, archSteelLightMat);
    pedCol.scale.set(0.36, 0.66, 0.42);
    pedCol.position.set(towerX + fx, 1.38, towerZ);
    pg.add(pedCol);

    // 4 triangular/stepped stiffening gussets around each pedestal foot
    for (const gx of [-0.26, 0.26]) {
      const gus = new THREE.Mesh(boxGeo, archSteelLightMat);
      gus.scale.set(0.18, 0.34, 0.07);
      gus.position.set(towerX + fx + gx, 1.24, towerZ);
      pg.add(gus);
    }
    for (const gz of [-0.28, 0.28]) {
      const gus = new THREE.Mesh(boxGeo, archSteelLightMat);
      gus.scale.set(0.07, 0.34, 0.18);
      gus.position.set(towerX + fx, 1.24, towerZ + gz);
      pg.add(gus);
    }
  }

  // 3. Recessed Matte-Black LED Cabinet Core (y = 1.72 .. towerH - 0.50m)
  // Wider depth (1.84m) keeps left/right approach scoring displays crisp & well-proportioned!
  const coreBot = 1.72;
  const coreTop = towerH - 0.50;
  const coreH = coreTop - coreBot;
  const coreCy = (coreBot + coreTop) * 0.5;

  const towerCore = new THREE.Mesh(boxGeo, archSteelMat);
  towerCore.scale.set(2.50, coreH, 1.84);
  towerCore.position.set(towerX, coreCy, towerZ);
  pg.add(towerCore);

  // 4. Sculpted Brushed Satin-Aluminum Curved Aerodynamic Corner Pillars (zero overlap with 3 LED bays!)
  const pillarGeo = new THREE.CylinderGeometry(0.22, 0.22, coreH + 0.14, 12);
  const jointRingGeo = new THREE.CylinderGeometry(0.232, 0.232, 0.04, 12);
  for (const px of [-1.30, 1.30]) {
    for (const pz of [-0.94, 0.94]) {
      const pil = new THREE.Mesh(pillarGeo, towerAluminumMat);
      pil.position.set(towerX + px, coreCy, towerZ + pz);
      pg.add(pil);
      // Architectural panel seam collars wrapped ONLY around corner aluminum pillars (never crossing screens!)
      for (let jy = coreBot + 3.4; jy < coreTop - 1.5; jy += 3.55) {
        const ring = new THREE.Mesh(jointRingGeo, archSteelMat);
        ring.position.set(towerX + px, jy, towerZ + pz);
        pg.add(ring);
      }
    }
  }
  // Brushed aluminum bottom & top horizontal collars (strictly below y=2.02 and above y=15.66, clear of LED bays)
  for (const cy of [coreBot + 0.14, coreTop - 0.06]) {
    const collar = new THREE.Mesh(boxGeo, towerAluminumMat);
    collar.scale.set(2.96, 0.24, 2.20);
    collar.position.set(towerX, cy, towerZ);
    pg.add(collar);
  }

  // 5. Recessed Shadow-Gap Neck + Sculpted Dark-Anthracite Aerodynamic Crown Pod
  const neckY = coreTop + 0.28;
  const neck = new THREE.Mesh(boxGeo, archSteelMat);
  neck.scale.set(2.26, 0.44, 1.52);
  neck.position.set(towerX, neckY, towerZ);
  pg.add(neck);

  const crownY = coreTop + 1.04;
  const crownH = 1.14;
  const crownCore = new THREE.Mesh(boxGeo, crownMat);
  crownCore.scale.set(2.24, crownH, 2.10);
  crownCore.position.set(towerX, crownY, towerZ);
  pg.add(crownCore);

  // Rounded pill-shaped aerodynamic crown end-caps (left & right half-cylinders)
  const capCyl = new THREE.CylinderGeometry(1.05, 1.05, crownH, 14);
  for (const cx of [-1.12, 1.12]) {
    const endCap = new THREE.Mesh(capCyl, crownMat);
    endCap.position.set(towerX + cx, crownY, towerZ);
    pg.add(endCap);
  }
  // Crisp brushed-aluminum lower & upper architectural crown trim collars
  for (const cy of [crownY - crownH * 0.5 + 0.04, crownY + crownH * 0.5 - 0.03]) {
    const crownTrim = new THREE.Mesh(boxGeo, towerAluminumMat);
    crownTrim.scale.set(2.98, 0.06, 2.16);
    crownTrim.position.set(towerX, cy, towerZ);
    pg.add(crownTrim);
  }

  // 6. Prominent Twin Red Aviation Obstruction Beacon Domes (visible from track level!) + Whip Antenna
  // Pre-merge twin beacon domes into 1 mesh so batchArchitecture(pg) preserves REFLECT_CAR_LAYER (28)
  const beaconBaseGeo = new THREE.CylinderGeometry(0.14, 0.17, 0.18, 10);
  const beaconDomeGeos = [];
  for (const bx of [-1.06, 1.06]) {
    const bBase = new THREE.Mesh(beaconBaseGeo, archSteelMat);
    bBase.position.set(towerX + bx, crownY + crownH * 0.5 + 0.09, towerZ - 0.36);
    pg.add(bBase);

    const dGeo = new THREE.CylinderGeometry(0.115, 0.14, 0.34, 12);
    dGeo.translate(towerX + bx, crownY + crownH * 0.5 + 0.33, towerZ - 0.36);
    beaconDomeGeos.push(dGeo);
  }
  const beaconMesh = new THREE.Mesh(mergeBufferGeos(beaconDomeGeos), beaconMat);
  beaconMesh.name = "Timing tower aviation beacons";
  beaconMesh.layers.enable(REFLECT_CAR_LAYER);
  pg.add(beaconMesh);
  const whip = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.032, 2.65, 8), archSteelLightMat);
  whip.position.set(towerX + 0.56, crownY + crownH * 0.5 + 1.30, towerZ - 0.18);
  pg.add(whip);

  // 7. 3-Sided Recessed Outdoor SMD LED Scoring Screens (front wide + wider left & right approach faces)
  // Pre-merged into a single mesh so batchArchitecture(pg) keeps REFLECT_CAR_LAYER (28) for wet reflections
  const screenH = Math.min(12.2, coreH - 1.20);
  const screenY = coreCy + 0.10;

  const frontGeo = new THREE.PlaneGeometry(2.06, screenH);
  frontGeo.rotateY(Math.PI); // face track (-Z)
  frontGeo.translate(towerX, screenY, towerZ - 0.935);

  const leftGeo = new THREE.PlaneGeometry(1.36, screenH);
  leftGeo.rotateY(-Math.PI / 2);
  leftGeo.translate(towerX - 1.265, screenY, towerZ);

  const rightGeo = new THREE.PlaneGeometry(1.36, screenH);
  rightGeo.rotateY(Math.PI / 2);
  rightGeo.translate(towerX + 1.265, screenY, towerZ);

  const towerScreenMesh = new THREE.Mesh(mergeBufferGeos([frontGeo, leftGeo, rightGeo]), screenMat);
  towerScreenMesh.name = "Timing tower SMD LED screens";
  towerScreenMesh.castShadow = false;
  towerScreenMesh.receiveShadow = false;
  towerScreenMesh.layers.enable(REFLECT_CAR_LAYER);
  pg.add(towerScreenMesh);

  // Subtle recessed matte-black louver side-flanges framing front & side LED bays cleanly between corner pillars
  for (const sx of [-1.07, 1.07]) {
    const flange = new THREE.Mesh(boxGeo, archSteelMat);
    flange.scale.set(0.07, screenH + 0.22, 0.12);
    flange.position.set(towerX + sx, screenY, towerZ - 0.94);
    pg.add(flange);
  }
  for (const sz of [-0.71, 0.71]) {
    for (const sx of [-1.27, 1.27]) {
      const sFlange = new THREE.Mesh(boxGeo, archSteelMat);
      sFlange.scale.set(0.10, screenH + 0.22, 0.06);
      sFlange.position.set(towerX + sx, screenY, towerZ + sz);
      pg.add(sFlange);
    }
  }
}
