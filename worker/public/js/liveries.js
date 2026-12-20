// Bespoke Fictional Motorsport Teams & Trading Paints Showroom-Inspired Liveries.
//
// Generates cached, high-resolution object-space Top (1024×2048) + Dual-Strip Side
// (2048×1024, non-mirrored text on BOTH flanks!) albedo & PBR finish/spec maps for 8
// distinct made-up Formula racing teams. Every team shares ONE WebGL shader program
// via uniforms in car.js (0 mid-drive shader compiles, instant live team swapping!).

import * as THREE from "../vendor/three.module.js";

/**
 * 8 iconic original Formula racing teams inspired by standout Trading Paints Showroom
 * open-wheel designs (Works Italian Metallic, M-Shards Alpine, Stealth Papaya Carbon,
 * Heritage Powder-Blue/Tangerine, British Emerald Works, Japanese White-Bull Pearl,
 * Piano-Black & Gold-Leaf Architectural, and Liquid Titanium Chrome + Chartreuse).
 */
export const TEAM_LIVERIES = Object.freeze([
  Object.freeze({
    id: "valenza",
    name: "Scuderia Valenza",
    shortName: "Valenza Works",
    code: "VAL",
    number: 27,
    driver: "Lorenzo Conti",
    titleSponsor: "VALENZA",
    secondarySponsor: "SOLARIS OIL",
    wingSponsor: "VELOCE",
    partners: ["AERO-27", "MAGNETI", "CORSA-X", "BREMBA"],
    primaryHex: 0xb80d14,
    secondaryHex: 0x14171e,
    accentHex: 0xdfb44c,
    highlightHex: 0xf4f6fa,
    tcamHex: 0xf2cf1d,
    rimLipHex: 0xdfb44c,
    helmetHex: 0xb80d14,
    suitPipingHex: 0x9e1b18,
    flakeTint: [1.0, 0.72, 0.32],
    flopTint: [0.34, 0.03, 0.04],
    flopStrength: 0.62,
    finish: "gloss_metallic",
    swatch: "linear-gradient(135deg, #c81018 0%, #86060c 58%, #dfb44c 60%, #151820 100%)",
    tagline: "Liquid Rosso Corsa · Exposed carbon wedge · Champagne gold",
  }),
  Object.freeze({
    id: "kronos",
    name: "Kronos Aeroworks",
    shortName: "Kronos M-Tech",
    code: "KRO",
    number: 11,
    driver: "Lukas Brenner",
    titleSponsor: "KRONOS",
    secondarySponsor: "VORTEX LABS",
    wingSponsor: "HYBRID-V",
    partners: ["KINETIK", "BAVARIA", "TITAN-9", "AEROX"],
    primaryHex: 0xeef2f8,
    secondaryHex: 0x11151d,
    accentHex: 0x0e52c8,
    highlightHex: 0xe21e36,
    tricolorMidHex: 0x382086,
    tcamHex: 0x18b8ff,
    rimLipHex: 0x1e74f0,
    helmetHex: 0xf4f7fc,
    suitPipingHex: 0x1e66d8,
    flakeTint: [0.82, 0.90, 1.0],
    flopTint: [0.76, 0.80, 0.88],
    flopStrength: 0.24,
    finish: "gloss_pearl",
    swatch: "linear-gradient(135deg, #eef2f8 0%, #eef2f8 46%, #0e52c8 48%, #382086 64%, #e21e36 80%, #12161e 100%)",
    tagline: "Alpine White · Tricolor geometric shards · Carbon louvers",
  }),
  Object.freeze({
    id: "solara",
    name: "Solara Papaya GP",
    shortName: "Solara Stealth",
    code: "SOL",
    number: 4,
    driver: "Mateo Alvarez",
    titleSponsor: "SOLARA",
    secondarySponsor: "NEXUS-X",
    wingSponsor: "HELIO",
    partners: ["OPTIK", "VECTRA", "CYBER-4", "PULSE"],
    primaryHex: 0xf26a10,
    secondaryHex: 0x14171e,
    accentHex: 0x1ce4f2,
    highlightHex: 0xffffff,
    tcamHex: 0xff6e14,
    rimLipHex: 0xf26a10,
    helmetHex: 0xffd230,
    suitPipingHex: 0xf26a10,
    flakeTint: [1.0, 0.62, 0.24],
    flopTint: [0.64, 0.22, 0.04],
    flopStrength: 0.36,
    finish: "satin_carbon_split",
    swatch: "linear-gradient(135deg, #151820 0%, #151820 48%, #f26a10 50%, #ff8224 84%, #1ce4f2 100%)",
    tagline: "Stealth matte carbon · Electric papaya split · Cyan micro-grid",
  }),
  Object.freeze({
    id: "marlin",
    name: "Marlin Heritage",
    shortName: "Marlin Gulf",
    code: "MAR",
    number: 14,
    driver: "Claire Moreau",
    titleSponsor: "MARLIN",
    secondarySponsor: "CALYPSO",
    wingSponsor: "ATLANTIS",
    partners: ["TIDE-GP", "NAUTIK", "PACIFIC", "AERO-14"],
    primaryHex: 0x4eb8e8,
    secondaryHex: 0xf46e18,
    accentHex: 0x0d2240,
    highlightHex: 0xffffff,
    tcamHex: 0xf46e18,
    rimLipHex: 0x4eb8e8,
    helmetHex: 0x4eb8e8,
    suitPipingHex: 0xf46e18,
    flakeTint: [0.78, 0.94, 1.0],
    flopTint: [0.16, 0.42, 0.62],
    flopStrength: 0.32,
    finish: "heritage_gloss",
    swatch: "linear-gradient(135deg, #4eb8e8 0%, #4eb8e8 54%, #0d2240 56%, #f46e18 60%, #f46e18 100%)",
    tagline: "Heritage Powder Blue · Marigold center stripe · Navy keylines",
  }),
  Object.freeze({
    id: "thornhill",
    name: "Thornhill British Works",
    shortName: "Thornhill Works",
    code: "THO",
    number: 18,
    driver: "Callum Fraser",
    titleSponsor: "THORNHILL",
    secondarySponsor: "ALBION TECH",
    wingSponsor: "VANGUARD",
    partners: ["APEXIUM", "STERLING", "CROWN-18", "MERIDIAN"],
    primaryHex: 0x09583e,
    secondaryHex: 0x0d1514,
    accentHex: 0xc9f227,
    highlightHex: 0xd8b254,
    tcamHex: 0xc9f227,
    rimLipHex: 0xc9f227,
    helmetHex: 0x14b878,
    suitPipingHex: 0xc9f227,
    flakeTint: [0.45, 0.96, 0.64],
    flopTint: [0.02, 0.16, 0.12],
    flopStrength: 0.56,
    finish: "deep_metallic",
    swatch: "linear-gradient(135deg, #0b6e4e 0%, #053826 62%, #c9f227 65%, #d8b254 100%)",
    tagline: "Metallic Emerald Green · Acid lime aero ribbons · Champagne gold",
  }),
  Object.freeze({
    id: "kurokawa",
    name: "Kurokawa Racing",
    shortName: "Kurokawa White",
    code: "KUR",
    number: 63,
    driver: "Kenji Sato",
    titleSponsor: "KUROKAWA",
    secondarySponsor: "TAKUMI",
    wingSponsor: "SHINKANSEN",
    partners: ["FUJI-9", "HAYABUSA", "KAZE", "MUGEN-X"],
    primaryHex: 0xf4f5f8,
    secondaryHex: 0x14171f,
    accentHex: 0xdc1c26,
    highlightHex: 0xf4b816,
    tcamHex: 0xdc1c26,
    rimLipHex: 0xdc1c26,
    helmetHex: 0xf4f5f8,
    suitPipingHex: 0xdc1c26,
    flakeTint: [1.0, 0.94, 0.92],
    flopTint: [0.76, 0.78, 0.84],
    flopStrength: 0.22,
    finish: "satin_pearl",
    swatch: "linear-gradient(135deg, #f4f5f8 0%, #f4f5f8 56%, #dc1c26 58%, #dc1c26 84%, #f4b816 100%)",
    tagline: "Championship Pearl White · Rising-sun crimson · Gold emblem",
  }),
  Object.freeze({
    id: "nocturne",
    name: "Nocturne Gold Special",
    shortName: "Nocturne Gold",
    code: "NOC",
    number: 77,
    driver: "Soren Lindqvist",
    titleSponsor: "NOCTURNE",
    secondarySponsor: "AURELIA",
    wingSponsor: "CHRONO",
    partners: ["VELOUR", "OBSIDIAN", "LOTUS-77", "IMPALA"],
    primaryHex: 0x0d1016,
    secondaryHex: 0x080a0e,
    accentHex: 0xe4ba52,
    highlightHex: 0xf8e096,
    tcamHex: 0xe4ba52,
    rimLipHex: 0xe4ba52,
    helmetHex: 0x161a24,
    suitPipingHex: 0xe4ba52,
    flakeTint: [1.0, 0.86, 0.44],
    flopTint: [0.02, 0.03, 0.05],
    flopStrength: 0.48,
    finish: "piano_gold",
    swatch: "linear-gradient(135deg, #0b0e14 0%, #161b24 58%, #e4ba52 60%, #e4ba52 72%, #0b0e14 74%)",
    tagline: "Mirror Piano Black · Double gold-leaf architectural pinstripes",
  }),
  Object.freeze({
    id: "hyperion",
    name: "Hyperion Brawnworks",
    shortName: "Hyperion Chrome",
    code: "HYP",
    number: 31,
    driver: "Marco Bellini",
    titleSponsor: "HYPERION",
    secondarySponsor: "QUANTUM",
    wingSponsor: "STRATOS",
    partners: ["PULSE-01", "ARGENT", "KINETIC", "ZERO-G"],
    primaryHex: 0xcfd6e0,
    secondaryHex: 0x10141c,
    accentHex: 0xc8ff1a,
    highlightHex: 0xffffff,
    tcamHex: 0xc8ff1a,
    rimLipHex: 0xc8ff1a,
    helmetHex: 0xc8ff1a,
    suitPipingHex: 0xc8ff1a,
    flakeTint: [0.94, 0.98, 1.0],
    flopTint: [0.46, 0.52, 0.62],
    flopStrength: 0.44,
    finish: "liquid_chrome",
    swatch: "linear-gradient(135deg, #e2e8f0 0%, #98a4b6 54%, #10141c 56%, #c8ff1a 62%, #c8ff1a 100%)",
    tagline: "Liquid Titanium Silver · Neon chartreuse double aero ribbons",
  }),
]);

export const DEFAULT_TEAM_ID = TEAM_LIVERIES[0].id;
const TEAM_BY_ID = new Map(TEAM_LIVERIES.map((t) => [t.id, t]));

/** Resolve a team spec from an id string, spec object, or legacy numeric colorHex. */
export function resolveTeamLivery(input) {
  if (!input) return TEAM_LIVERIES[0];
  if (typeof input === "string") {
    const key = input.trim().toLowerCase();
    if (TEAM_BY_ID.has(key)) return TEAM_BY_ID.get(key);
    for (const t of TEAM_LIVERIES) {
      if (t.name.toLowerCase() === key || t.code.toLowerCase() === key) return t;
    }
    return TEAM_LIVERIES[0];
  }
  if (typeof input === "object") {
    if (input.teamId && TEAM_BY_ID.has(input.teamId)) return TEAM_BY_ID.get(input.teamId);
    if (input.id && TEAM_BY_ID.has(input.id)) return TEAM_BY_ID.get(input.id);
    if (typeof input.team === "string") {
      const low = input.team.toLowerCase();
      for (const t of TEAM_LIVERIES) {
        if (low.includes(t.id) || low.includes(t.name.toLowerCase().split(" ")[0])) return t;
      }
    }
    if (typeof input.colorHex === "number") return resolveTeamByHex(input.colorHex);
    return TEAM_LIVERIES[0];
  }
  if (typeof input === "number") return resolveTeamByHex(input);
  return TEAM_LIVERIES[0];
}

function resolveTeamByHex(hex) {
  // Exact match first, then nearest perceptual RGB match across the 8 teams
  if (hex === 0xed3b31 || hex === 0xb80d14 || hex === 0xa4060b) return TEAM_LIVERIES[0];
  let best = TEAM_LIVERIES[0];
  let bestD = Infinity;
  const r = (hex >> 16) & 255;
  const g = (hex >> 8) & 255;
  const b = hex & 255;
  for (const t of TEAM_LIVERIES) {
    const tr = (t.primaryHex >> 16) & 255;
    const tg = (t.primaryHex >> 8) & 255;
    const tb = t.primaryHex & 255;
    const d = (r - tr) ** 2 + (g - tg) ** 2 + (b - tb) ** 2;
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  return best;
}

/** Return the 7 rival teams excluding the player's currently selected team so every grid car is unique. */
export function getRivalTeamLiveries(playerTeamId = DEFAULT_TEAM_ID) {
  const pid = resolveTeamLivery(playerTeamId).id;
  return TEAM_LIVERIES.filter((t) => t.id !== pid);
}

// ---------------------------------------------------------------------------
// High-Resolution Procedural Vector Livery Canvas Renderer (Cached per team)
// ---------------------------------------------------------------------------

const hexCss = (hex) => `#${(hex >>> 0).toString(16).padStart(6, "0")}`;

function makeCanvas(w, h) {
  if (typeof document === "undefined") return null;
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext("2d");
  return ctx ? { cv, ctx } : null;
}

// Exact object-space <-> canvas coordinate transforms locked to ar01_body.glb & rearAero:
//   x in [-1.00, +1.00], z in [-2.25, +2.45], y in [-0.18, +0.96]
const TOP_W = 1024;
const TOP_H = 2048;
const SIDE_W = 2048;
const SIDE_H = 1024; // 2 strips: top 0..512 = left flank (+X), bottom 512..1024 = right flank (-X)

const topX = (x) => (0.5 - x / 2.0) * TOP_W;
const topY = (z) => (1 - (z + 2.25) / 4.70) * TOP_H;
const sideXL = (z) => ((2.45 - z) / 4.70) * SIDE_W;
const sideY = (y) => ((0.96 - y) / 1.14) * 512;

/** Draw bespoke geometric vector crest/emblem for each fictional racing team. */
function drawTeamEmblem(ctx, team, cx, cy, r, invert = false) {
  ctx.save();
  ctx.translate(cx, cy);
  const acc = hexCss(team.accentHex);
  const hi = hexCss(team.highlightHex);
  const pri = hexCss(team.primaryHex);
  const sec = hexCss(team.secondaryHex);

  if (team.id === "valenza") {
    // Italian Shield + Winged V crest
    ctx.fillStyle = "#dfb44c";
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.lineTo(r * 0.86, -r * 0.68);
    ctx.lineTo(r * 0.72, r * 0.35);
    ctx.lineTo(0, r);
    ctx.lineTo(-r * 0.72, r * 0.35);
    ctx.lineTo(-r * 0.86, -r * 0.68);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#14171e";
    ctx.fillRect(-r * 0.64, -r * 0.56, r * 1.28, r * 0.24);
    // Green-white-red micro tricolor bar
    ctx.fillStyle = "#0e8e44"; ctx.fillRect(-r * 0.64, -r * 0.56, r * 0.42, r * 0.16);
    ctx.fillStyle = "#f4f6fa"; ctx.fillRect(-r * 0.22, -r * 0.56, r * 0.44, r * 0.16);
    ctx.fillStyle = "#cf1920"; ctx.fillRect(r * 0.22, -r * 0.56, r * 0.42, r * 0.16);
    // Bold V chevron
    ctx.fillStyle = "#10131a";
    ctx.beginPath();
    ctx.moveTo(-r * 0.52, -r * 0.18);
    ctx.lineTo(-r * 0.22, -r * 0.18);
    ctx.lineTo(0, r * 0.42);
    ctx.lineTo(r * 0.22, -r * 0.18);
    ctx.lineTo(r * 0.52, -r * 0.18);
    ctx.lineTo(0, r * 0.76);
    ctx.closePath();
    ctx.fill();
  } else if (team.id === "kronos") {
    // Precision German tricolor turbine roundel + fractured K
    ctx.fillStyle = "#11151d";
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#e8eef6";
    ctx.lineWidth = r * 0.12;
    ctx.stroke();
    // 3 diagonal M-inspired power slashes inside roundel
    const cols = ["#1e94f5", "#382086", "#e21e36"];
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = cols[i];
      ctx.beginPath();
      const ox = (i - 1) * r * 0.34;
      ctx.moveTo(ox - r * 0.22, r * 0.46);
      ctx.lineTo(ox + r * 0.04, -r * 0.48);
      ctx.lineTo(ox + r * 0.24, -r * 0.48);
      ctx.lineTo(ox - r * 0.02, r * 0.46);
      ctx.closePath();
      ctx.fill();
    }
  } else if (team.id === "solara") {
    // Sweeping aerodynamic solar crescent boomerang
    ctx.fillStyle = invert ? "#ffffff" : "#f26a10";
    ctx.beginPath();
    ctx.moveTo(-r * 0.95, r * 0.32);
    ctx.quadraticCurveTo(0, -r * 0.98, r * 0.98, -r * 0.22);
    ctx.quadraticCurveTo(r * 0.18, -r * 0.32, -r * 0.95, r * 0.32);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#1ce4f2";
    ctx.beginPath();
    ctx.moveTo(-r * 0.45, r * 0.48);
    ctx.lineTo(r * 0.68, r * 0.08);
    ctx.lineTo(r * 0.46, r * 0.36);
    ctx.closePath();
    ctx.fill();
  } else if (team.id === "marlin") {
    // Heritage Gulf-inspired circular crest with horizon split & winged marlin arrow
    ctx.fillStyle = "#f46e18";
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#4eb8e8";
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.86, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#0d2240";
    ctx.lineWidth = r * 0.14;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.92, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#0d2240";
    ctx.font = `900 ${Math.round(r * 0.72)}px Arial,sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("M", 0, r * 0.10);
  } else if (team.id === "thornhill") {
    // Sleek British winged emblem in chartreuse-lime & gold
    ctx.fillStyle = acc;
    for (let k = 0; k < 3; k++) {
      const y = -r * 0.38 + k * r * 0.34;
      const w = r * (1.28 - k * 0.26);
      ctx.fillRect(-w, y, w * 2, r * 0.16);
    }
    ctx.fillStyle = "#09583e";
    ctx.strokeStyle = hi;
    ctx.lineWidth = r * 0.10;
    ctx.beginPath();
    ctx.moveTo(0, -r * 0.62);
    ctx.lineTo(r * 0.46, 0);
    ctx.lineTo(0, r * 0.62);
    ctx.lineTo(-r * 0.46, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (team.id === "kurokawa") {
    // Japanese Crimson Sun Disc + twin geometric hawk-blade chevrons
    ctx.fillStyle = "#dc1c26";
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.88, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f4f5f8";
    ctx.beginPath();
    ctx.moveTo(-r * 0.72, -r * 0.14);
    ctx.lineTo(r * 0.16, -r * 0.46);
    ctx.lineTo(r * 0.78, -r * 0.08);
    ctx.lineTo(r * 0.12, -r * 0.18);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#f4b816";
    ctx.beginPath();
    ctx.moveTo(-r * 0.56, r * 0.34);
    ctx.lineTo(r * 0.54, r * 0.08);
    ctx.lineTo(r * 0.32, r * 0.46);
    ctx.closePath();
    ctx.fill();
  } else if (team.id === "nocturne") {
    // Ornate JPS-inspired interlocked gold-leaf N·G·S monogram inside double gold octagon
    ctx.strokeStyle = acc;
    ctx.lineWidth = r * 0.10;
    ctx.strokeRect(-r * 0.84, -r * 0.84, r * 1.68, r * 1.68);
    ctx.lineWidth = r * 0.04;
    ctx.strokeRect(-r * 0.66, -r * 0.66, r * 1.32, r * 1.32);
    ctx.fillStyle = acc;
    ctx.font = `900 ${Math.round(r * 0.92)}px Georgia,serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("NG", 0, r * 0.06);
  } else {
    // Hyperion Brawnworks atomic lightning-chevron badge
    ctx.fillStyle = sec;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.94, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = acc;
    ctx.lineWidth = r * 0.12;
    ctx.stroke();
    ctx.fillStyle = acc;
    ctx.beginPath();
    ctx.moveTo(-r * 0.52, -r * 0.44);
    ctx.lineTo(r * 0.56, -r * 0.12);
    ctx.lineTo(-r * 0.06, r * 0.08);
    ctx.lineTo(r * 0.48, r * 0.46);
    ctx.lineTo(-r * 0.56, r * 0.12);
    ctx.lineTo(r * 0.06, -r * 0.08);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** Paint base finish preset into RGBA spec canvas: R=metalness, G=roughness, B=clearcoat, A=exposedCarbonMask. */
function specRgba(metalness, roughness, clearcoat, carbonMask = 0) {
  const r = Math.max(0, Math.min(255, Math.round(metalness * 255)));
  const g = Math.max(0, Math.min(255, Math.round(roughness * 255)));
  const b = Math.max(0, Math.min(255, Math.round(clearcoat * 255)));
  const a = Math.max(0, Math.min(255, Math.round(carbonMask * 255)));
  return `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`;
}

function getBaseSpec(team) {
  switch (team.finish) {
    case "gloss_metallic": return [0.28, 0.15, 1.00, 0.0];
    case "gloss_pearl": return [0.16, 0.17, 0.96, 0.0];
    case "satin_carbon_split": return [0.20, 0.28, 0.72, 0.0];
    case "heritage_gloss": return [0.22, 0.14, 1.00, 0.0];
    case "deep_metallic": return [0.56, 0.17, 1.00, 0.0];
    case "satin_pearl": return [0.14, 0.24, 0.78, 0.0];
    case "piano_gold": return [0.32, 0.11, 1.00, 0.0];
    case "liquid_chrome": return [0.88, 0.11, 1.00, 0.0];
    default: return [0.24, 0.16, 1.00, 0.0];
  }
}

/** Helper: paint both albedo & spec polygons cleanly (spec scaled to 0.25x resolution). */
function fillSpecRect(sCtx, x, y, w, h, metal, rough, coat, carb = 0) {
  if (!sCtx) return;
  sCtx.save();
  sCtx.globalCompositeOperation = "copy";
  sCtx.fillStyle = specRgba(metal, rough, coat, carb);
  sCtx.fillRect(x * 0.25, y * 0.25, w * 0.25, h * 0.25);
  sCtx.restore();
}

function fillSpecPoly(sCtx, pts, metal, rough, coat, carb = 0) {
  if (!sCtx || !pts.length) return;
  sCtx.save();
  sCtx.globalCompositeOperation = "source-over";
  // Clear alpha channel in target region then write exact RGBA spec values
  sCtx.beginPath();
  sCtx.moveTo(pts[0][0] * 0.25, pts[0][1] * 0.25);
  for (let i = 1; i < pts.length; i++) sCtx.lineTo(pts[i][0] * 0.25, pts[i][1] * 0.25);
  sCtx.closePath();
  sCtx.clip();
  sCtx.globalCompositeOperation = "copy";
  sCtx.fillStyle = specRgba(metal, rough, coat, carb);
  sCtx.fillRect(0, 0, sCtx.canvas.width, sCtx.canvas.height);
  sCtx.restore();
}

function strokePoly(ctx, pts, color, width) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
  ctx.restore();
}

function fillPoly(ctx, pts, color) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Paint Top-Down plan-view livery artwork (`1024×2048`) + spec finish map (`256×512`). */
function paintTopLivery(ctx, sCtx, team) {
  const W = TOP_W;
  const H = TOP_H;
  const pri = hexCss(team.primaryHex);
  const sec = hexCss(team.secondaryHex);
  const acc = hexCss(team.accentHex);
  const hi = hexCss(team.highlightHex);

  // 1. Base coat + spec base
  ctx.fillStyle = pri;
  ctx.fillRect(0, 0, W, H);
  const [bm, br, bc, bcb] = getBaseSpec(team);
  fillSpecRect(sCtx, 0, 0, W, H, bm, br, bc, bcb);

  // Helper: symmetric top-down polygon mirroring around centerline X = 512
  const symTopPoly = (ptsRightSide, color, spec = null) => {
    const L = ptsRightSide.map(([x, z]) => [topX(x), topY(z)]);
    const R = ptsRightSide.map(([x, z]) => [topX(-x), topY(z)]);
    fillPoly(ctx, L, color);
    fillPoly(ctx, R, color);
    if (spec) {
      fillSpecPoly(sCtx, L, spec[0], spec[1], spec[2], spec[3]);
      fillSpecPoly(sCtx, R, spec[0], spec[1], spec[2], spec[3]);
    }
  };
  const symTopStroke = (ptsRightSide, color, w) => {
    strokePoly(ctx, ptsRightSide.map(([x, z]) => [topX(x), topY(z)]), color, w);
    strokePoly(ctx, ptsRightSide.map(([x, z]) => [topX(-x), topY(z)]), color, w);
  };

  // Exposed raw carbon lower aero margin & front-wing trailing edge spec contrast
  const carbonSpec = [0.16, 0.42, 0.34, 0.94];
  const matteSpec = [0.10, 0.56, 0.24, 0.0];
  const goldSpec = [0.88, 0.18, 0.92, 0.0];

  // 2. Team-specific hero plan-view graphic architecture
  if (team.id === "valenza") {
    // Scuderia Valenza: exposed carbon sculpted sidepod outer shelves + dual champagne-gold & white nose spears
    symTopPoly([[0.58, 0.48], [0.96, 0.44], [0.96, -1.52], [0.46, -1.62], [0.54, -0.78], [0.64, -0.05]], "#12151c", carbonSpec);
    // Carbon rear engine deck louver spine
    fillPoly(ctx, [[topX(0.18), topY(-0.62)], [topX(-0.18), topY(-0.62)], [topX(-0.08), topY(-1.82)], [topX(0.08), topY(-1.82)]], "#14171f");
    fillSpecPoly(sCtx, [[topX(0.18), topY(-0.62)], [topX(-0.18), topY(-0.62)], [topX(-0.08), topY(-1.82)], [topX(0.08), topY(-1.82)]], ...carbonSpec);
    // Dual golden & pearl-white sweeping aerodynamic nose-to-sidepod spears
    symTopStroke([[0.04, 2.34], [0.14, 1.56], [0.24, 0.72], [0.56, 0.34], [0.58, -0.58], [0.34, -1.55]], hi, 10);
    symTopStroke([[0.06, 2.30], [0.17, 1.54], [0.28, 0.70], [0.60, 0.32], [0.62, -0.56], [0.38, -1.52]], acc, 6);
    // Front wing crimson-and-gold tip accents
    symTopPoly([[0.48, 2.05], [0.95, 1.92], [0.95, 1.56], [0.42, 1.68]], "#12151c", carbonSpec);
    symTopStroke([[0.22, 1.98], [0.92, 1.80]], acc, 9);
    // Rear wing mainplane dark carbon band + gold trim
    fillPoly(ctx, [[topX(0.56), topY(-1.76)], [topX(-0.56), topY(-1.76)], [topX(-0.56), topY(-2.20)], [topX(0.56), topY(-2.20)]], "#12151c");
    fillSpecPoly(sCtx, [[topX(0.56), topY(-1.76)], [topX(-0.56), topY(-1.76)], [topX(-0.56), topY(-2.20)], [topX(0.56), topY(-2.20)]], ...carbonSpec);
    strokePoly(ctx, [[topX(0.54), topY(-1.79)], [topX(-0.54), topY(-1.79)]], acc, 10);
  } else if (team.id === "kronos") {
    // Kronos Aeroworks: Alpine White + asymmetric BMW M-inspired fractured tricolor polygon shards!
    // Carbon front nose underside & sidepod outer skirt
    symTopPoly([[0.58, 0.56], [0.96, 0.52], [0.96, -1.58], [0.44, -1.58], [0.54, -0.52]], "#11151d", carbonSpec);
    // Dark nose tip mask + front wing carbon
    fillPoly(ctx, [[topX(0.95), topY(2.42)], [topX(-0.95), topY(2.42)], [topX(-0.95), topY(1.60)], [topX(0.95), topY(1.60)]], "#11151d");
    fillSpecPoly(sCtx, [[topX(0.95), topY(2.42)], [topX(-0.95), topY(2.42)], [topX(-0.95), topY(1.60)], [topX(0.95), topY(1.60)]], ...carbonSpec);
    // Asymmetric diagonal M-Power tricolor shards sweeping across nose, cockpit shoulders & engine cover!
    fillPoly(ctx, [[topX(0.28), topY(1.96)], [topX(-0.08), topY(1.42)], [topX(0.18), topY(0.84)], [topX(0.46), topY(1.22)]], "#1888f0");
    fillPoly(ctx, [[topX(0.08), topY(1.48)], [topX(-0.22), topY(0.96)], [topX(0.02), topY(0.54)], [topX(0.26), topY(0.92)]], "#382086");
    fillPoly(ctx, [[topX(-0.10), topY(1.16)], [topX(-0.36), topY(0.68)], [topX(-0.12), topY(0.32)], [topX(0.08), topY(0.72)]], "#e21e36");
    // Rear deck explosive geometric shards
    fillPoly(ctx, [[topX(0.64), topY(-0.22)], [topX(0.12), topY(-0.56)], [topX(0.36), topY(-1.42)], [topX(0.68), topY(-1.05)]], "#0e52c8");
    fillPoly(ctx, [[topX(0.22), topY(-0.48)], [topX(-0.38), topY(-0.88)], [topX(-0.10), topY(-1.66)], [topX(0.38), topY(-1.26)]], "#382086");
    fillPoly(ctx, [[topX(-0.18), topY(-0.32)], [topX(-0.68), topY(-0.72)], [topX(-0.46), topY(-1.48)], [topX(-0.04), topY(-1.02)]], "#e21e36");
    // Crisp louvered white/black vent slits along cockpit shoulders
    for (let k = 0; k < 6; k++) {
      const z0 = 0.44 - k * 0.11;
      symTopStroke([[0.30, z0], [0.46, z0 - 0.05]], "#11151d", 8);
    }
    // Rear wing carbon with tricolor leading stripes
    fillPoly(ctx, [[topX(0.56), topY(-1.76)], [topX(-0.56), topY(-1.76)], [topX(-0.56), topY(-2.22)], [topX(0.56), topY(-2.22)]], "#11151d");
    strokePoly(ctx, [[topX(0.54), topY(-1.82)], [topX(0.18), topY(-1.82)]], "#1888f0", 12);
    strokePoly(ctx, [[topX(0.18), topY(-1.82)], [topX(-0.18), topY(-1.82)]], "#382086", 12);
    strokePoly(ctx, [[topX(-0.18), topY(-1.82)], [topX(-0.54), topY(-1.82)]], "#e21e36", 12);
  } else if (team.id === "solara") {
    // Solara Papaya GP: Stealth matte exposed carbon front & outer pods + blazing diagonal papaya mid/rear!
    // Entire forward half & nose in exposed stealth carbon
    fillPoly(ctx, [[topX(0.98), topY(2.44)], [topX(-0.98), topY(2.44)], [topX(-0.98), topY(0.18)], [topX(-0.22), topY(0.62)], [topX(0.22), topY(0.62)], [topX(0.98), topY(0.18)]], "#14171e");
    fillSpecPoly(sCtx, [[topX(0.98), topY(2.44)], [topX(-0.98), topY(2.44)], [topX(-0.98), topY(0.18)], [topX(-0.22), topY(0.62)], [topX(0.22), topY(0.62)], [topX(0.98), topY(0.18)]], ...carbonSpec);
    // Razor-sharp papaya nose spear & front wing tips
    fillPoly(ctx, [[topX(0.12), topY(2.38)], [topX(-0.12), topY(2.38)], [topX(-0.18), topY(1.18)], [topX(0.18), topY(1.18)]], pri);
    symTopPoly([[0.58, 2.02], [0.95, 1.88], [0.95, 1.56], [0.56, 1.66]], pri, [0.22, 0.24, 0.86, 0.0]);
    // Rear sidepod exposed carbon undercut wedges + glacier cyan micro-checker speed strip
    symTopPoly([[0.52, -0.45], [0.95, -0.22], [0.95, -1.65], [0.36, -1.70]], "#14171e", carbonSpec);
    symTopStroke([[0.22, 0.62], [0.76, 0.14], [0.52, -0.46]], acc, 7);
    // Micro cyan/white checker blocks along diagonal break
    for (let k = 0; k < 7; k++) {
      const t = k / 6;
      const cx = 0.34 + t * 0.36;
      const cz = 0.42 - t * 0.44;
      symTopPoly([[cx, cz], [cx + 0.04, cz], [cx + 0.04, cz - 0.045], [cx, cz - 0.045]], k % 2 === 0 ? acc : hi);
    }
    // Blazing papaya rear wing
    fillPoly(ctx, [[topX(0.56), topY(-1.76)], [topX(-0.56), topY(-1.76)], [topX(-0.56), topY(-2.22)], [topX(0.56), topY(-2.22)]], pri);
  } else if (team.id === "marlin") {
    // Marlin Heritage (Gulf-inspired): Powder Sky Blue base + iconic centered Tangerine Orange stripe bordered by Deep Navy!
    // Exposed carbon outer floor skirt & wing tips
    symTopPoly([[0.64, 0.42], [0.96, 0.36], [0.96, -1.60], [0.46, -1.64]], "#12151c", carbonSpec);
    // Centered Heritage Tangerine racing stripe from nose tip straight over airbox to rear wing!
    fillPoly(ctx, [[topX(0.125), topY(2.42)], [topX(-0.125), topY(2.42)], [topX(-0.145), topY(-2.20)], [topX(0.145), topY(-2.20)]], sec);
    // Crisp deep navy double-keylines flanking the center stripe
    symTopStroke([[0.132, 2.42], [0.152, -2.20]], acc, 8);
    symTopStroke([[0.165, 2.38], [0.185, -1.80]], hi, 4);
    // Sweeping asymmetric tangerine sidepod flashes & front wing nose cap
    symTopPoly([[0.40, 0.46], [0.68, 0.18], [0.62, -0.78], [0.36, -0.32]], sec);
    symTopStroke([[0.40, 0.46], [0.68, 0.18], [0.62, -0.78]], acc, 6);
    symTopPoly([[0.22, 1.98], [0.92, 1.82], [0.92, 1.66], [0.22, 1.82]], sec);
    symTopStroke([[0.22, 1.82], [0.92, 1.66]], acc, 6);
    // Rear wing sky blue with centered orange stripe
    fillPoly(ctx, [[topX(0.56), topY(-1.76)], [topX(-0.56), topY(-1.76)], [topX(-0.56), topY(-2.22)], [topX(0.56), topY(-2.22)]], pri);
    fillPoly(ctx, [[topX(0.15), topY(-1.76)], [topX(-0.15), topY(-1.76)], [topX(-0.15), topY(-2.22)], [topX(0.15), topY(-2.22)]], sec);
  } else if (team.id === "thornhill") {
    // Thornhill British Works: Deep Metallic Emerald Racing Green + sweeping Acid Chartreuse-Lime & Champagne Gold ribbons!
    symTopPoly([[0.62, 0.44], [0.96, 0.36], [0.96, -1.62], [0.46, -1.65]], "#0d1312", carbonSpec);
    // Twin lime & gold aero ribbons flowing along nose shoulders and sidepod ridges
    symTopStroke([[0.05, 2.34], [0.18, 1.48], [0.30, 0.64], [0.62, 0.24], [0.58, -0.68], [0.34, -1.65]], acc, 14);
    symTopStroke([[0.08, 2.28], [0.22, 1.44], [0.34, 0.62], [0.66, 0.20], [0.62, -0.68], [0.38, -1.65]], hi, 5);
    // Front wing emerald with razor-sharp chartreuse leading edge
    symTopStroke([[0.12, 2.04], [0.94, 1.86]], acc, 12);
    // Rear wing deep emerald with lime border
    fillPoly(ctx, [[topX(0.56), topY(-1.76)], [topX(-0.56), topY(-1.76)], [topX(-0.56), topY(-2.22)], [topX(0.56), topY(-2.22)]], "#063a28");
    strokePoly(ctx, [[topX(0.54), topY(-1.79)], [topX(-0.54), topY(-1.79)]], acc, 12);
    strokePoly(ctx, [[topX(0.54), topY(-2.16)], [topX(-0.54), topY(-2.16)]], hi, 6);
  } else if (team.id === "kurokawa") {
    // Kurokawa White Bull: Championship Pearl White + Crimson Red nose chevron, rising-sun engine cover & carbon skirts!
    symTopPoly([[0.62, 0.42], [0.96, 0.36], [0.96, -1.62], [0.46, -1.64]], "#14171f", carbonSpec);
    // Iconic MP4/6 / RB16B crimson V-chevron pointing forward across the white nose & front wing
    fillPoly(ctx, [[topX(0.00), topY(2.38)], [topX(0.26), topY(1.56)], [topX(0.14), topY(1.56)], [topX(0.00), topY(2.04)], [topX(-0.14), topY(1.56)], [topX(-0.26), topY(1.56)]], acc);
    symTopPoly([[0.32, 2.02], [0.94, 1.86], [0.94, 1.62], [0.32, 1.76]], acc);
    // Bold crimson dorsal sweep & sunburst gold halo ring on engine cover
    fillPoly(ctx, [[topX(0.32), topY(-0.36)], [topX(-0.32), topY(-0.36)], [topX(-0.16), topY(-1.82)], [topX(0.16), topY(-1.82)]], acc);
    ctx.fillStyle = hi;
    ctx.beginPath();
    ctx.arc(topX(0), topY(-0.92), 68, 0, Math.PI * 2);
    ctx.fill();
    // Crisp crimson spear pinstripe tracing upper monocoque shoulder
    symTopStroke([[0.18, 1.56], [0.30, 0.66], [0.56, 0.24], [0.52, -0.82], [0.22, -1.72]], acc, 10);
    // Matte carbon rear wing with bold white Japanese-works typography
    fillPoly(ctx, [[topX(0.56), topY(-1.76)], [topX(-0.56), topY(-1.76)], [topX(-0.56), topY(-2.22)], [topX(0.56), topY(-2.22)]], "#14171f");
    fillSpecPoly(sCtx, [[topX(0.56), topY(-1.76)], [topX(-0.56), topY(-1.76)], [topX(-0.56), topY(-2.22)], [topX(0.56), topY(-2.22)]], ...carbonSpec);
    strokePoly(ctx, [[topX(0.54), topY(-1.79)], [topX(-0.54), topY(-1.79)]], acc, 10);
  } else if (team.id === "nocturne") {
    // Nocturne Gold Special (1984 JPS-inspired): Mirror Piano Black + double architectural Metallic Gold Leaf pinstripes!
    // Outer double gold hairline framing nose taper, cockpit rim, sidepod shoulder & engine cover
    symTopStroke([[0.03, 2.36], [0.16, 1.56], [0.28, 0.72], [0.32, -0.34], [0.22, -1.74]], acc, 8);
    symTopStroke([[0.05, 2.30], [0.19, 1.54], [0.32, 0.70], [0.36, -0.34], [0.26, -1.72]], hi, 3);
    // Sidepod perimeter architectural double-gold border
    symTopStroke([[0.40, 0.48], [0.76, 0.34], [0.74, -0.78], [0.44, -1.52], [0.36, -0.40]], acc, 7);
    symTopStroke([[0.44, 0.44], [0.72, 0.32], [0.70, -0.74], [0.46, -1.42]], hi, 2.5);
    // Front & rear wing architectural double-gold edge piping (with real metallic gold spec!)
    symTopStroke([[0.12, 2.02], [0.92, 1.84]], acc, 8);
    symTopStroke([[0.14, 1.70], [0.92, 1.58]], acc, 5);
    strokePoly(ctx, [[topX(0.54), topY(-1.79)], [topX(-0.54), topY(-1.79)]], acc, 9);
    strokePoly(ctx, [[topX(0.54), topY(-2.16)], [topX(-0.54), topY(-2.16)]], acc, 7);
    fillSpecRect(sCtx, topX(0.32), topY(1.88), topX(-0.32) - topX(0.32), topY(1.22) - topY(1.88), ...goldSpec);
  } else {
    // Hyperion Brawnworks: Liquid Mirror Silver-Chrome + surgical Fluorescent Neon Chartreuse & Jet Black double aero ribbons!
    symTopPoly([[0.64, 0.42], [0.96, 0.34], [0.96, -1.62], [0.46, -1.64]], "#10141c", carbonSpec);
    // Twin bold fluorescent chartreuse ribbons bordered by crisp jet-black keylines
    symTopStroke([[0.04, 2.36], [0.16, 1.50], [0.29, 0.68], [0.58, 0.28], [0.56, -0.72], [0.28, -1.68]], "#10141c", 24);
    symTopStroke([[0.04, 2.36], [0.16, 1.50], [0.29, 0.68], [0.58, 0.28], [0.56, -0.72], [0.28, -1.68]], acc, 14);
    // Front wing jet-black edge + neon chartreuse leading spear
    symTopStroke([[0.10, 2.04], [0.94, 1.86]], "#10141c", 18);
    symTopStroke([[0.10, 2.04], [0.94, 1.86]], acc, 10);
    // Rear wing glossy black mainplane + glowing neon chartreuse trim bar
    fillPoly(ctx, [[topX(0.56), topY(-1.76)], [topX(-0.56), topY(-1.76)], [topX(-0.56), topY(-2.22)], [topX(0.56), topY(-2.22)]], "#10141c");
    strokePoly(ctx, [[topX(0.54), topY(-1.81)], [topX(-0.54), topY(-1.81)]], acc, 14);
  }

  // 3. Nose Crest, Front-Facing Racing Numeral, Nose Sponsor, Sidepod Deck Graphics & Rear Wing Banner
  const isLightBase = team.id === "kronos" || team.id === "kurokawa" || team.id === "hyperion" || team.id === "marlin";
  const noseTextCol = team.id === "nocturne" ? acc : (team.id === "solara" ? "#ffffff" : (isLightBase ? "#10141c" : "#ffffff"));

  // Nose tip emblem (front-facing, rotated 180° so readable from front 3/4 view!)
  ctx.save();
  ctx.translate(topX(0), topY(2.04));
  ctx.rotate(Math.PI);
  drawTeamEmblem(ctx, team, 0, 0, 30);
  ctx.restore();

  // Crisp front-facing nose racing number (with optional classic roundel on Kurokawa / Marlin / Valenza)
  ctx.save();
  ctx.translate(topX(0), topY(1.48));
  ctx.rotate(Math.PI);
  if (team.id === "kurokawa" || team.id === "marlin") {
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.ellipse(0, 0, 56, 48, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = team.id === "kurokawa" ? acc : "#0d2240";
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.fillStyle = team.id === "kurokawa" ? acc : "#0d2240";
  } else if (team.id === "valenza") {
    ctx.fillStyle = "#12151c";
    ctx.beginPath();
    ctx.moveTo(-54, -36); ctx.lineTo(54, -36); ctx.lineTo(44, 38); ctx.lineTo(-44, 38);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = acc;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
  } else {
    ctx.fillStyle = team.id === "nocturne" ? acc : (team.id === "solara" ? "#ffffff" : noseTextCol);
  }
  ctx.font = team.id === "nocturne" ? "900 72px Georgia,serif" : "italic 900 76px Arial,sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(team.number), 0, 3);
  ctx.restore();

  // Upper nose technical sponsor wordmark (front-facing above front bulkhead)
  ctx.save();
  ctx.translate(topX(0), topY(1.04));
  ctx.rotate(Math.PI);
  ctx.fillStyle = team.id === "solara" ? acc : (team.id === "nocturne" ? acc : noseTextCol);
  ctx.font = "900 26px Arial,sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(team.secondarySponsor, 0, 0, 175);
  ctx.restore();

  // Symmetrical upper sidepod deck partner logos (readable from T-cam & high 3/4!)
  for (const s of [-1, 1]) {
    ctx.save();
    ctx.translate(topX(s * 0.50), topY(-0.08));
    ctx.rotate(s * Math.PI * 0.5);
    ctx.fillStyle = team.id === "nocturne" ? acc : (team.id === "solara" || team.id === "valenza" || team.id === "thornhill" ? "#ffffff" : "#10141c");
    ctx.font = "900 32px Arial,sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(team.titleSponsor, 0, 0, 260);
    ctx.restore();
  }

  // Front wing flap twin partner marks
  for (const s of [-1, 1]) {
    ctx.save();
    ctx.translate(topX(s * 0.62), topY(1.80));
    ctx.rotate(Math.PI);
    ctx.fillStyle = team.id === "nocturne" ? acc : (team.id === "marlin" ? "#0d2240" : "#ffffff");
    ctx.font = "900 22px Arial,sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(team.partners[0], 0, 0, 128);
    ctx.restore();
  }

  // Rear Wing Mainplane / DRS Flap HERO TITLE SPONSOR (upright facing chase cam!)
  ctx.save();
  ctx.translate(topX(0), topY(-1.99));
  const rwTextCol =
    team.id === "solara" ? "#11141c" :
    team.id === "marlin" ? "#0d2240" :
    team.id === "nocturne" ? acc :
    team.id === "hyperion" ? acc :
    "#ffffff";
  ctx.fillStyle = rwTextCol;
  ctx.font = team.id === "nocturne" ? "900 54px Georgia,serif" : "italic 900 58px Arial,sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(team.titleSponsor, 0, 0, 440);
  ctx.restore();
}

/** Paint ONE side-profile graphic backdrop (`2048×512`, nose at X=0, tail at X=2048) + spec map. */
function paintSideBackground(ctx, sCtx, team, yOff) {
  const W = SIDE_W;
  const H = 512;
  const pri = hexCss(team.primaryHex);
  const sec = hexCss(team.secondaryHex);
  const acc = hexCss(team.accentHex);
  const hi = hexCss(team.highlightHex);
  const carbonSpec = [0.16, 0.42, 0.34, 0.94];
  const goldSpec = [0.88, 0.18, 0.92, 0.0];

  const pt = (z, y) => [sideXL(z), yOff + sideY(y)];
  const poly = (coords, col, spec = null) => {
    const p = coords.map(([z, y]) => pt(z, y));
    fillPoly(ctx, p, col);
    if (spec && sCtx) fillSpecPoly(sCtx, p, spec[0], spec[1], spec[2], spec[3]);
  };
  const line = (coords, col, w) => strokePoly(ctx, coords.map(([z, y]) => pt(z, y)), col, w);

  // Base fill
  ctx.fillStyle = pri;
  ctx.fillRect(0, yOff, W, H);
  const [bm, br, bc, bcb] = getBaseSpec(team);
  fillSpecRect(sCtx, 0, yOff, W, H, bm, br, bc, bcb);

  // Subtle floor/undercut raw carbon aero skirt along bottom of every modern Formula chassis
  poly([[2.45, -0.18], [-2.25, -0.18], [-2.25, -0.02], [0.55, -0.04], [2.45, -0.06]], "#11141c", carbonSpec);

  if (team.id === "valenza") {
    // Scuderia Valenza: sleek exposed-carbon lower sidepod undercut skirt + sweeping gold/white aero spears + Italian fin flash
    // Keep upper/mid sidepod flank (y > 0.08) pure Liquid Rosso Corsa so bold white VALENZA wordmark pops crisply!
    poly([[0.58, 0.06], [-0.45, 0.08], [-1.72, 0.14], [-1.92, -0.16], [0.68, -0.16]], "#12151c", carbonSpec);
    line([[2.32, 0.02], [1.45, 0.22], [0.56, 0.34], [-0.42, 0.34], [-1.45, 0.44], [-1.82, 0.54]], hi, 10);
    line([[2.28, -0.01], [1.42, 0.18], [0.54, 0.29], [-0.44, 0.29], [-1.46, 0.39], [-1.84, 0.49]], acc, 6);
    // Sleek Italian tricolor ribbon near shark-fin trailing edge
    poly([[-1.52, 0.64], [-1.64, 0.60], [-1.64, 0.28], [-1.52, 0.32]], "#0e8e44");
    poly([[-1.64, 0.60], [-1.74, 0.56], [-1.74, 0.26], [-1.64, 0.28]], "#f4f6fa");
    poly([[-1.74, 0.56], [-1.85, 0.52], [-1.85, 0.24], [-1.74, 0.26]], "#cf1920");
    // Rear wing endplate satin carbon with crimson/gold top rail
    poly([[-1.68, 0.94], [-2.22, 0.94], [-2.22, 0.36], [-1.68, 0.36]], "#12151c", carbonSpec);
    poly([[-1.68, 0.94], [-2.22, 0.94], [-2.22, 0.80], [-1.68, 0.84]], pri);
    line([[-1.70, 0.82], [-2.20, 0.80]], acc, 8);
  } else if (team.id === "kronos") {
    // Kronos Aeroworks: Alpine White + bold BMW M-Hybrid geometric tricolor shards exploding across sidepod & engine cover!
    poly([[2.42, 0.18], [1.22, 0.16], [0.62, -0.16], [2.42, -0.16]], "#11151d", carbonSpec);
    poly([[0.64, 0.08], [-0.55, 0.04], [-1.45, 0.18], [-1.95, -0.16], [0.64, -0.16]], "#11151d", carbonSpec);
    // Fractured tricolor geometric shards across engine cover & dorsal fin
    poly([[-0.22, 0.78], [-0.72, 0.82], [-1.18, 0.16], [-0.62, 0.14]], "#1888f0");
    poly([[-0.62, 0.80], [-1.06, 0.76], [-1.48, 0.18], [-1.04, 0.16]], "#382086");
    poly([[-1.04, 0.74], [-1.46, 0.64], [-1.76, 0.22], [-1.38, 0.18]], "#e21e36");
    // Forward diagonal accent shard behind cockpit
    poly([[0.48, 0.42], [0.10, 0.40], [-0.24, 0.06], [0.16, 0.06]], "#1888f0");
    poly([[0.12, 0.40], [-0.14, 0.38], [-0.46, 0.06], [-0.22, 0.06]], "#e21e36");
    // Rear wing endplate carbon with crisp tricolor corner slash
    poly([[-1.70, 0.94], [-2.22, 0.94], [-2.22, 0.36], [-1.70, 0.36]], "#11151d", carbonSpec);
    poly([[-1.70, 0.94], [-1.96, 0.94], [-1.70, 0.66]], "#e21e36");
  } else if (team.id === "solara") {
    // Solara Papaya GP: Stealth exposed carbon forward & rear undercut + blazing diagonal papaya core + cyan micro-checker!
    poly([[2.44, 0.96], [0.36, 0.96], [0.84, -0.18], [2.44, -0.18]], "#14171e", carbonSpec);
    poly([[-0.88, 0.28], [-1.96, 0.42], [-2.10, -0.18], [-0.36, -0.18]], "#14171e", carbonSpec);
    // Papaya nose blade & forward wing endplate tip
    poly([[2.34, 0.14], [1.62, 0.24], [1.46, 0.14], [2.28, 0.02]], pri);
    // Razor cyan/white micro-checker accent strip slicing the rear sidepod
    line([[0.42, 0.44], [0.76, 0.04]], acc, 8);
    for (let k = 0; k < 8; k++) {
      const z = -0.52 - k * 0.08;
      const y = 0.08 + k * 0.026;
      poly([[z, y], [z - 0.055, y + 0.014], [z - 0.055, y - 0.032], [z, y - 0.044]], k % 2 === 0 ? acc : hi);
    }
    // Rear wing endplate matte carbon with blazing papaya top corner
    poly([[-1.70, 0.94], [-2.22, 0.94], [-2.22, 0.36], [-1.70, 0.36]], "#14171e", carbonSpec);
    poly([[-1.70, 0.94], [-2.22, 0.94], [-2.22, 0.72], [-1.70, 0.78]], pri);
  } else if (team.id === "marlin") {
    // Marlin Heritage (Gulf): Powder Sky-Blue flanks + sweeping Tangerine Orange aero band bordered by Deep Navy!
    poly([[0.64, 0.04], [-1.76, 0.08], [-1.90, -0.18], [0.72, -0.18]], "#12151c", carbonSpec);
    poly([[2.36, 0.06], [1.20, 0.24], [0.34, 0.24], [-0.72, 0.34], [-1.84, 0.56], [-1.84, 0.34], [-0.70, 0.14], [0.40, 0.06], [1.35, 0.08], [2.36, -0.02]], sec);
    line([[2.36, 0.06], [1.20, 0.24], [0.34, 0.24], [-0.72, 0.34], [-1.84, 0.56]], acc, 8);
    line([[2.36, -0.02], [1.35, 0.08], [0.40, 0.06], [-0.70, 0.14], [-1.84, 0.34]], acc, 8);
    // Rear wing endplate powder blue + tangerine lower diagonal
    poly([[-1.70, 0.94], [-2.22, 0.94], [-2.22, 0.36], [-1.70, 0.36]], pri);
    poly([[-1.70, 0.58], [-2.22, 0.44], [-2.22, 0.36], [-1.70, 0.36]], sec);
  } else if (team.id === "thornhill") {
    // Thornhill British Works: Deep Metallic Emerald + flowing Acid Chartreuse-Lime & Champagne Gold aero ribbons!
    poly([[0.64, 0.04], [-1.78, 0.08], [-1.90, -0.18], [0.72, -0.18]], "#0b1210", carbonSpec);
    line([[2.36, 0.02], [1.35, 0.20], [0.42, 0.34], [-0.46, 0.30], [-1.18, 0.42], [-1.84, 0.64]], acc, 16);
    line([[2.34, -0.02], [1.35, 0.15], [0.42, 0.28], [-0.46, 0.24], [-1.18, 0.36], [-1.84, 0.58]], hi, 6);
    // Lower sidepod lime aero edge stripe
    line([[0.64, 0.04], [-0.55, 0.02], [-1.58, 0.10]], acc, 9);
    // Rear wing endplate emerald with lime border
    poly([[-1.70, 0.94], [-2.22, 0.94], [-2.22, 0.36], [-1.70, 0.36]], "#063a28");
    line([[-1.72, 0.90], [-2.20, 0.90], [-2.20, 0.40]], acc, 9);
  } else if (team.id === "kurokawa") {
    // Kurokawa White Bull: Championship Pearl White + Crimson Rising-Sun & sweeping hawk-spear!
    poly([[0.66, 0.06], [-1.80, 0.08], [-1.92, -0.18], [0.74, -0.18]], "#14171f", carbonSpec);
    // Crimson sunburst disc on engine cover/shark fin
    ctx.fillStyle = acc;
    ctx.beginPath();
    ctx.arc(sideXL(-1.02), yOff + sideY(0.56), 92, 0, Math.PI * 2);
    ctx.fill();
    // Sunburst gold inner accent arc
    ctx.strokeStyle = hi;
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(sideXL(-1.02), yOff + sideY(0.56), 68, -0.7, 1.4);
    ctx.stroke();
    // Sweeping crimson speed spear from nose tip across sidepod top
    poly([[2.36, 0.06], [1.30, 0.26], [0.42, 0.34], [-0.55, 0.26], [-1.62, 0.36], [-1.62, 0.26], [-0.55, 0.18], [0.46, 0.24], [1.34, 0.18], [2.36, 0.00]], acc);
    // Rear wing endplate matte carbon with crimson diagonal flash
    poly([[-1.70, 0.94], [-2.22, 0.94], [-2.22, 0.36], [-1.70, 0.36]], "#14171f", carbonSpec);
    poly([[-1.70, 0.94], [-1.92, 0.94], [-2.22, 0.64], [-2.22, 0.48]], acc);
  } else if (team.id === "nocturne") {
    // Nocturne Gold Special (1984 JPS): Mirror Piano Black + double architectural Metallic Gold Leaf pinstripes!
    line([[2.36, 0.04], [1.45, 0.22], [0.55, 0.36], [-0.45, 0.40], [-1.52, 0.64], [-1.85, 0.60]], acc, 8);
    line([[2.32, 0.00], [1.44, 0.18], [0.54, 0.32], [-0.46, 0.36], [-1.52, 0.59], [-1.84, 0.55]], hi, 3);
    // Sidepod architectural double gold perimeter rectangle
    line([[0.58, 0.30], [-1.24, 0.30], [-1.42, 0.06], [0.60, 0.06], [0.58, 0.30]], acc, 7);
    line([[0.52, 0.26], [-1.18, 0.26], [-1.34, 0.10], [0.54, 0.10], [0.52, 0.26]], hi, 2.5);
    // Front & rear wing endplates framed in double gold leaf
    line([[2.08, 0.18], [1.56, 0.22], [1.56, -0.06], [2.08, -0.06], [2.08, 0.18]], acc, 6);
    line([[-1.72, 0.92], [-2.20, 0.92], [-2.20, 0.40], [-1.72, 0.40], [-1.72, 0.92]], acc, 7);
    fillSpecRect(sCtx, sideXL(0.55), yOff + sideY(0.32), sideXL(-1.30) - sideXL(0.55), sideY(0.06) - sideY(0.32), ...goldSpec);
  } else {
    // Hyperion Brawnworks: Liquid Chrome Silver + sweeping Neon Chartreuse & Jet Black double aero ribbons!
    poly([[0.66, 0.04], [-1.80, 0.08], [-1.92, -0.18], [0.74, -0.18]], "#10141c", carbonSpec);
    line([[2.36, 0.02], [1.38, 0.20], [0.46, 0.34], [-0.36, 0.20], [-1.05, 0.34], [-1.82, 0.64]], "#10141c", 24);
    line([[2.36, 0.02], [1.38, 0.20], [0.46, 0.34], [-0.36, 0.20], [-1.05, 0.34], [-1.82, 0.64]], acc, 14);
    line([[0.64, 0.06], [-0.55, 0.04], [-1.62, 0.12]], acc, 10);
    poly([[-1.70, 0.94], [-2.22, 0.94], [-2.22, 0.36], [-1.70, 0.36]], "#10141c");
    line([[-1.72, 0.90], [-2.20, 0.90]], acc, 12);
  }
}

/** Paint crisp, NEVER-BACKWARDS side logos, title sponsor, partner decals & racing numbers on one strip! */
function paintSideDecals(ctx, team, yOff, mirrorX) {
  const sx = (z) => (mirrorX ? SIDE_W - sideXL(z) : sideXL(z));
  const sy = (y) => yOff + sideY(y);
  const acc = hexCss(team.accentHex);

  const sidepodTextCol =
    team.id === "nocturne" ? acc :
    team.id === "kronos" || team.id === "kurokawa" || team.id === "hyperion" ? "#10141c" :
    team.id === "marlin" ? "#0d2240" :
    "#ffffff";

  const finNumCol =
    team.id === "nocturne" ? acc :
    team.id === "hyperion" ? "#10141c" :
    team.id === "solara" ? "#11141c" :
    "#ffffff";

  // 1. HERO SIDEPOD TITLE SPONSOR WORDMARK + TEAM EMBLEM (z = +0.24..-0.86, y = +0.19)
  ctx.save();
  ctx.translate(sx(-0.22), sy(0.19));
  ctx.fillStyle = sidepodTextCol;
  ctx.font = team.id === "nocturne" ? "900 54px Georgia,serif" : "italic 900 62px Arial,sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (team.id === "valenza" || team.id === "solara" || team.id === "thornhill") {
    ctx.strokeStyle = "rgba(8,10,14,0.68)";
    ctx.lineWidth = 5;
    ctx.strokeText(team.titleSponsor, 0, 0, 390);
  }
  ctx.fillText(team.titleSponsor, 0, 0, 390);
  // Subtle subtitle / secondary sponsor line directly below
  ctx.fillStyle = team.id === "valenza" || team.id === "thornhill" || team.id === "nocturne" ? acc : sidepodTextCol;
  ctx.font = "800 18px Arial,sans-serif";
  ctx.fillText(team.secondarySponsor, 0, 36, 280);
  ctx.restore();

  // Emblem ahead of sidepod title wordmark
  drawTeamEmblem(ctx, team, sx(0.32), sy(0.20), 28);

  // 2. ENGINE COVER / SHARK FIN BOLD RACING NUMERAL + WING SPONSOR (z = -0.98, y = +0.57)
  ctx.save();
  ctx.translate(sx(-0.98), sy(0.57));
  ctx.fillStyle = finNumCol;
  ctx.font = team.id === "nocturne" ? "900 84px Georgia,serif" : "italic 900 90px Arial,sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (team.id === "kronos" || team.id === "kurokawa" || team.id === "marlin") {
    ctx.strokeStyle = "#10141c";
    ctx.lineWidth = 7;
    ctx.strokeText(String(team.number), 0, 0);
  }
  ctx.fillText(String(team.number), 0, 0);
  ctx.restore();

  // 3. COCKPIT SHOULDER DRIVER CODE & PARTNER MARK (z = +0.20, y = +0.36)
  ctx.save();
  ctx.translate(sx(0.22), sy(0.36));
  ctx.fillStyle = team.id === "nocturne" ? acc : (team.id === "solara" || team.id === "valenza" || team.id === "thornhill" ? "#ffffff" : "#10141c");
  ctx.font = "900 22px Arial,sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(`${team.code}  ·  ${team.partners[1]}`, 0, 0, 210);
  ctx.restore();

  // 4. NOSE FLANK STACKED TECHNICAL PARTNER DECALS (z = +1.18..+1.65, y = +0.16)
  ctx.save();
  ctx.translate(sx(1.24), sy(0.18));
  ctx.fillStyle = team.id === "nocturne" ? acc : (team.id === "solara" || team.id === "valenza" || team.id === "thornhill" ? "#ffffff" : "#10141c");
  ctx.font = "900 20px Arial,sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(team.partners[2], 0, -14, 150);
  ctx.font = "800 17px Arial,sans-serif";
  ctx.fillText(team.partners[3], 0, 12, 150);
  ctx.restore();

  // 5. FRONT WING ENDPLATE PARTNER BADGE (z = +1.82, y = +0.06)
  ctx.save();
  ctx.translate(sx(1.82), sy(0.06));
  ctx.fillStyle = team.id === "nocturne" ? acc : "#ffffff";
  ctx.font = "900 20px Arial,sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(team.partners[0], 0, 0, 118);
  ctx.restore();

  // 6. REAR WING ENDPLATE RACING NUMBER & PARTNER LOGO (z = -1.94, y = +0.62)
  ctx.save();
  ctx.translate(sx(-1.94), sy(0.62));
  ctx.fillStyle = team.id === "nocturne" ? acc : (team.id === "marlin" ? "#0d2240" : (team.id === "hyperion" ? acc : "#ffffff"));
  ctx.font = team.id === "nocturne" ? "900 58px Georgia,serif" : "italic 900 64px Arial,sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(team.number), 0, -14);
  ctx.font = "900 20px Arial,sans-serif";
  ctx.fillText(team.wingSponsor, 0, 36, 148);
  ctx.restore();
}

/** Paint a bespoke team-matched driver helmet shell lacquer texture (`768×384`). */
function createTeamHelmetTexture(team) {
  const res = makeCanvas(768, 384);
  if (!res) return null;
  const { cv, ctx } = res;
  const pri = hexCss(team.helmetHex);
  const acc = hexCss(team.accentHex);
  const sec = hexCss(team.secondaryHex);
  const hi = hexCss(team.highlightHex);

  ctx.fillStyle = pri;
  ctx.fillRect(0, 0, 768, 384);
  for (const [y, w, col] of [
    [26, 56, sec],
    [90, 10, acc],
    [126, 26, hi],
    [196, 18, sec],
    [266, 9, acc],
    [300, 30, acc],
    [332, 14, sec],
    [362, 22, "#11151d"],
  ]) {
    ctx.beginPath();
    for (let x = 0; x <= 768; x += 6) ctx.lineTo(x, y + 22 * Math.sin((x * Math.PI) / 192));
    ctx.strokeStyle = col;
    ctx.lineWidth = w;
    ctx.stroke();
  }
  ctx.fillStyle = team.id === "nocturne" || team.id === "valenza" || team.id === "thornhill" ? "#ffffff" : "#12161e";
  ctx.font = "italic 900 38px Arial,sans-serif";
  ctx.textAlign = "center";
  for (const x of [192, 576]) ctx.fillText(String(team.number), x, 250);

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 6;
  return tex;
}

const _teamTexCache = new Map();
let _fallbackNeutralSpecTex = null;

/** 1×1 neutral linear spec fallback texture so the single shared shader never binds null samplers. */
export function getNeutralLiveryFallbackTexture() {
  if (_fallbackNeutralSpecTex) return _fallbackNeutralSpecTex;
  const data = new Uint8Array([61, 41, 255, 0]); // metal=0.24, rough=0.16, clearcoat=1.0, carbonMask=0
  const tex = new THREE.DataTexture(data, 1, 1);
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  _fallbackNeutralSpecTex = tex;
  return tex;
}

/**
 * Return cached high-res Top + Dual-Strip Side albedo, PBR spec, and helmet textures
 * for any of the 8 fictional teams. Safe in Node/Vitest (returns null textures cleanly).
 */
export function getTeamLiveryTextures(teamInput) {
  const team = resolveTeamLivery(teamInput);
  if (_teamTexCache.has(team.id)) return _teamTexCache.get(team.id);

  const topRes = makeCanvas(TOP_W, TOP_H);
  const sideRes = makeCanvas(SIDE_W, SIDE_H);
  const topSpecRes = makeCanvas(TOP_W / 4, TOP_H / 4);
  const sideSpecRes = makeCanvas(SIDE_W / 4, SIDE_H / 4);

  if (!topRes || !sideRes || !topSpecRes || !sideSpecRes) {
    const empty = { team, topMap: null, sideMap: null, topSpecMap: null, sideSpecMap: null, helmetMap: null };
    _teamTexCache.set(team.id, empty);
    return empty;
  }

  // 1. Top Plan View (albedo + spec)
  paintTopLivery(topRes.ctx, topSpecRes.ctx, team);

  // 2. Dual-Strip Side View:
  //    Upper half (0..512) = Left Flank (+X, nose left, tail right)
  paintSideBackground(sideRes.ctx, sideSpecRes.ctx, team, 0);
  paintSideDecals(sideRes.ctx, team, 0, false);

  //    Lower half (512..1024) = Right Flank (-X, tail left, nose right -> graphics mirrored, text NEVER backwards!)
  sideRes.ctx.save();
  sideRes.ctx.translate(SIDE_W, 512);
  sideRes.ctx.scale(-1, 1);
  paintSideBackground(sideRes.ctx, null, team, 0);
  sideRes.ctx.restore();

  sideSpecRes.ctx.save();
  sideSpecRes.ctx.translate(SIDE_W / 4, 128);
  sideSpecRes.ctx.scale(-1, 1);
  sideSpecRes.ctx.drawImage(sideSpecRes.cv, 0, 0, SIDE_W / 4, 128, 0, 0, SIDE_W / 4, 128);
  sideSpecRes.ctx.restore();

  paintSideDecals(sideRes.ctx, team, 512, true);

  const mkTex = (cv, srgb) => {
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  };

  const pack = {
    team,
    topMap: mkTex(topRes.cv, true),
    sideMap: mkTex(sideRes.cv, true),
    topSpecMap: mkTex(topSpecRes.cv, false),
    sideSpecMap: mkTex(sideSpecRes.cv, false),
    helmetMap: createTeamHelmetTexture(team),
  };
  _teamTexCache.set(team.id, pack);
  return pack;
}
