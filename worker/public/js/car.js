// Apex AR-01 single-seater. The chassis and suspension are procedural, and
// the rear aero and lamp clusters come from the editable Blender assembly.
// All static meshes enter the same deformable body before the dynamic groups.
import * as THREE from "../vendor/three.module.js";
import { rearAero } from "./ar01-mesh.js";
import { applyWorldAtmosphere, HERO_SHADOW_LAYER, WORLD_ATMO } from "./lighting.js";
import { createAnatomicalDriverRig } from "./driver-rig.js";
import {
  DEFAULT_TEAM_ID,
  getNeutralLiveryFallbackTexture,
  getTeamLiveryTextures,
  resolveTeamLivery,
} from "./liveries.js";

const CARBON_DARK = 0x13161c;
const CYAN_HEX = 0x19e8d8;
const TITANIUM_HEX = 0xbfc8d4;
const SCARLET = 0xed3b31;
const REFLECT_PROBE_LAYER = 29;
const REFLECT_CAR_LAYER = 28;
const HERO_SHADOW_LAYER_ID = HERO_SHADOW_LAYER ?? 27;
const _ZERO_UNIFORM = { value: 0.0 };
const _ZERO_VEC4_UNIFORM = { value: new THREE.Vector4(0, 0, 0, 0) };
const _BLACK_COLOR_UNIFORM = { value: new THREE.Color(0x000000) };
const _ZERO_SCALE_MAT = new THREE.Matrix4().makeScale(0, 0, 0);
const _TIRE_COMPOUND_COLORS = Object.freeze({
  soft: Object.freeze([0.90, 0.09, 0.08]),
  medium: Object.freeze([0.96, 0.72, 0.06]),
  hard: Object.freeze([0.92, 0.94, 0.96]),
  inter: Object.freeze([0.08, 0.76, 0.28]),
  wet: Object.freeze([0.09, 0.44, 0.92]),
});

// tools/blender/ar01.py batches by material. Give each car its own writable
// vertices and normals, since Crumple deforms the player independently.
function unpackAero([count, base64]) {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const xyz = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const index = new Uint16Array((bytes.length - count * 9) / 2);
  let offset = 0;
  for (let i = 0; i < count; ++i, offset += 9) {
    for (let k = 0; k < 3; ++k) {
      xyz[3*i+k] = view.getInt16(offset + 2*k, true) / 10000;
      normals[3*i+k] = view.getInt8(offset + 6 + k) / 127;
    }
    // Oblique projection keeps carbon weave visible on fins and planes.
    uv[2*i] = xyz[3*i] + xyz[3*i+2] * .46;
    uv[2*i+1] = xyz[3*i+1] + xyz[3*i+2] * .78;
  }
  for (let i = 0; i < index.length; ++i) index[i] = view.getUint16(offset + 2*i, true);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(xyz, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  return geo;
}

// Zero-allocation scratch math for live suspension, driver IK & telemetry updates
const _Z_AXIS = new THREE.Vector3(0, 0, 1);
const _rodDir = new THREE.Vector3();
const _limbX = new THREE.Vector3();
const _limbY = new THREE.Vector3();
const _limbZ = new THREE.Vector3();
const _limbMat = new THREE.Matrix4();
const _handUp = new THREE.Vector3();
const _carUp = new THREE.Vector3();
const _shPos = new THREE.Vector3();
const _tmpColor = new THREE.Color();

// Zero-allocation live bridge feeding player tire temperatures, cornering latG,
// compound & wheel damage from car.updateTelemetry / updateSuspension into wheel.userData.flex.
const _liveWheelBridge = {
  active: false,
  tireTemps: new Float32Array([75, 75, 75, 75]),
  wheelDamage: new Float32Array(4),
  latG: 0,
  compound: null,
  marbles: 0,
};
function resetLiveWheelBridge() {
  _liveWheelBridge.active = false;
  _liveWheelBridge.tireTemps.fill(75);
  _liveWheelBridge.wheelDamage.fill(0);
  _liveWheelBridge.latG = 0;
  _liveWheelBridge.compound = null;
  _liveWheelBridge.marbles = 0;
}

// ---------------------------------------------------------------------------
// Deterministic pseudo-random helpers (for procedural flake & weave detail)
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(w, h) {
  if (typeof document === "undefined") return null;
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext("2d");
  return ctx ? { cv, ctx } : null;
}

/** Convert a scalar Float32Array heightfield [0..1] to a wrapping tangent-space normal map. */
function heightFieldToNormalTexture(heights, w, h, strength = 2.2, repeat = true) {
  const res = makeCanvas(w, h);
  if (!res) return null;
  const { cv, ctx } = res;
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const at = (x, y) => {
    const xx = repeat ? ((x % w) + w) % w : Math.max(0, Math.min(w - 1, x));
    const yy = repeat ? ((y % h) + h) % h : Math.max(0, Math.min(h - 1, y));
    return heights[yy * w + xx];
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const inv = 1 / Math.hypot(nx, ny, nz);
      nx *= inv;
      ny *= inv;
      nz *= inv;
      const idx = (y * w + x) * 4;
      d[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      d[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      d[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  return tex;
}

// ---------------------------------------------------------------------------
// Cached Procedural PBR Textures (generated once, shared cleanly)
// ---------------------------------------------------------------------------
let _carbonCache = null;
function getCarbonTextures() {
  if (_carbonCache !== null) return _carbonCache;
  const size = 512;
  const albRes = makeCanvas(size, size);
  const rghRes = makeCanvas(size, size);
  if (!albRes || !rghRes) {
    _carbonCache = {};
    return _carbonCache;
  }
  const albImg = albRes.ctx.createImageData(size, size);
  const rghImg = rghRes.ctx.createImageData(size, size);
  const ad = albImg.data;
  const rd = rghImg.data;
  const heights = new Float32Array(size * size);

  // 2×2 diagonal twill 3K pre-preg carbon weave: 64 tow cells across 512px (8px per fiber tow -> crisp true 3K pitch!)
  const cell = 8;
  for (let y = 0; y < size; y++) {
    const ty = Math.floor(y / cell);
    const fy = (y % cell) / cell;
    for (let x = 0; x < size; x++) {
      const tx = Math.floor(x / cell);
      const fx = (x % cell) / cell;
      // 2×2 twill pattern: diagonal step shift
      const warp = ((tx + ty) & 3) < 2;
      const across = warp ? fy : fx;
      const along = warp ? fx : fy;
      // Crowned elliptical bundle cross-section + fine micro-filament striations
      const arch = Math.sin(across * Math.PI);
      const filaments = 0.5 + 0.5 * Math.sin(across * Math.PI * 6);
      const weaveDip = 0.80 + 0.20 * Math.sin(along * Math.PI);
      const h = (0.14 + 0.76 * arch * weaveDip + 0.08 * filaments * arch);
      heights[y * size + x] = h;

      // Cool neutral aerospace graphite-charcoal 3K pre-preg contrast (zero yellowish-brown golden-hour shift!)
      const base = warp ? 46 + h * 54 : 18 + h * 22;
      const sheen = warp ? 1.16 : 0.84;
      const idx = (y * size + x) * 4;
      ad[idx] = Math.min(255, Math.round(base * 0.90 * sheen));
      ad[idx + 1] = Math.min(255, Math.round(base * 0.97 * sheen));
      ad[idx + 2] = Math.min(255, Math.round(base * 1.12 * sheen));
      ad[idx + 3] = 255;

      // Roughness: crisp satin-resin glow along fiber tow crowns, deeper matte in weave valleys
      const rVal = Math.round((0.68 - 0.44 * arch + (warp ? -0.07 : 0.09)) * 255);
      rd[idx] = rd[idx + 1] = rd[idx + 2] = Math.max(36, Math.min(238, rVal));
      rd[idx + 3] = 255;
    }
  }
  albRes.ctx.putImageData(albImg, 0, 0);
  rghRes.ctx.putImageData(rghImg, 0, 0);

  const map = new THREE.CanvasTexture(albRes.cv);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(4, 4);
  map.anisotropy = 8;

  const roughnessMap = new THREE.CanvasTexture(rghRes.cv);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(4, 4);
  roughnessMap.anisotropy = 8;

  const normalMap = heightFieldToNormalTexture(heights, size, size, 3.8, true);
  if (normalMap) normalMap.repeat.set(4, 4);

  _carbonCache = { map, normalMap, roughnessMap };
  return _carbonCache;
}

// Use a single tile of rounded beads shared by the clearcoat layers.
// The underlying weave, graphics, and panel normals remain undisturbed.
let beadTexture;
function paintBeads() {
  if (beadTexture) return beadTexture;
  const size = 512, map = new Float32Array(size * size), rnd = mulberry32(2706);
  for (let i = 0; i < 3400; i++) {
    const x = rnd() * size, y = rnd() * size;
    const radius = 0.45 + Math.pow(rnd(), 4.2) * 1.65;
    const stretch = radius * (1 + 0.55 * rnd());
    for (let v = Math.floor(y - stretch); v <= y + stretch; v++) {
      for (let u = Math.floor(x - radius); u <= x + radius; u++) {
        const d = 1 - ((u - x) / radius) ** 2 - ((v - y) / stretch) ** 2;
        if (d <= 0) continue;
        const k = ((v + size) % size) * size + (u + size) % size;
        map[k] = Math.max(map[k], Math.sqrt(d) * radius * 0.28);
      }
    }
  }
  beadTexture = heightFieldToNormalTexture(map, size, size, 1.35);
  beadTexture?.repeat.set(32, 48);
  return beadTexture;
}

let _nomexCache = null;
/** Cached 256×256 fireproof Nomex/Alcantara micro-weave + stitched charcoal cockpit liner suite. */
function getNomexTextures() {
  if (_nomexCache !== null) return _nomexCache;
  const S = 256;
  const rghRes = makeCanvas(S, S);
  const albRes = makeCanvas(S, S);
  if (!rghRes || !albRes) {
    _nomexCache = {};
    return _nomexCache;
  }
  const rImg = rghRes.ctx.createImageData(S, S);
  const aImg = albRes.ctx.createImageData(S, S);
  const rd = rImg.data;
  const ad = aImg.data;
  const heights = new Float32Array(S * S);
  const liningHeights = new Float32Array(S * S);
  const rnd = mulberry32(0x703e2026);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      // Fine cross-twill Nomex knit + sueded Alcantara micro-nap grain
      const diagA = Math.sin(((x + y) / 4) * Math.PI * 2);
      const diagB = Math.sin(((x - y) / 4) * Math.PI * 2);
      const weave = 0.5 + 0.24 * diagA + 0.16 * diagB;
      const nap = (rnd() - 0.5) * 0.26;
      const h = Math.max(0, Math.min(1, weave + nap));
      heights[y * S + x] = h;

      // Subtle matte Nomex tub longitudinal seam channels (low-contrast tonal charcoal stitching, zero red plaid grid!)
      const seamDx = Math.min(x % 64, 64 - (x % 64));
      const seamGroove = seamDx < 3 ? (1 - seamDx / 3) * 0.18 : 0;
      const isStitch = seamDx === 3 && ((y % 12) < 5);
      liningHeights[y * S + x] = Math.max(0.05, Math.min(1, h - seamGroove + (isStitch ? 0.06 : 0)));

      // Stealth matte charcoal Nomex/Alcantara lining (#161920) with subtle tonal dark-charcoal seam thread
      const base = 22 + (h - 0.5) * 9 - seamGroove * 7;
      const idx = (y * S + x) * 4;
      if (isStitch) {
        ad[idx] = 32;
        ad[idx + 1] = 35;
        ad[idx + 2] = 43;
        ad[idx + 3] = 255;
      } else {
        const lum = Math.max(15, Math.min(34, Math.round(base)));
        ad[idx] = Math.round(lum * 0.92);
        ad[idx + 1] = Math.round(lum * 0.98);
        ad[idx + 2] = Math.min(255, Math.round(lum * 1.18));
        ad[idx + 3] = 255;
      }

      const rv = Math.max(216, Math.min(254, Math.round((0.91 + 0.08 * (1 - h)) * 255)));
      rd[idx] = rd[idx + 1] = rd[idx + 2] = rv;
      rd[idx + 3] = 255;
    }
  }
  rghRes.ctx.putImageData(rImg, 0, 0);
  albRes.ctx.putImageData(aImg, 0, 0);

  const liningMap = new THREE.CanvasTexture(albRes.cv);
  liningMap.colorSpace = THREE.SRGBColorSpace;
  liningMap.wrapS = liningMap.wrapT = THREE.RepeatWrapping;
  liningMap.repeat.set(6, 6);
  liningMap.anisotropy = 6;

  const roughnessMap = new THREE.CanvasTexture(rghRes.cv);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(6, 6);
  roughnessMap.anisotropy = 4;

  const normalMap = heightFieldToNormalTexture(heights, S, S, 1.4, true);
  if (normalMap) normalMap.repeat.set(6, 6);

  const liningNormalMap = heightFieldToNormalTexture(liningHeights, S, S, 1.85, true);
  if (liningNormalMap) liningNormalMap.repeat.set(6, 6);

  _nomexCache = { normalMap, roughnessMap, liningMap, liningNormalMap };
  return _nomexCache;
}

let _gloveCache = null;
/**
 * Cached 512×512 museum-grade FIA suede/Nomex racing glove PBR texture suite:
 * smooth multi-panel matte charcoal aramid knit, external French double-needle
 * seams, micro-perforated breathability zones, and suede reinforcement grain.
 */
function getGloveTextures() {
  if (_gloveCache !== null) return _gloveCache;
  const S = 512;
  const albRes = makeCanvas(S, S);
  const rghRes = makeCanvas(S, S);
  if (!albRes || !rghRes) {
    _gloveCache = {};
    return _gloveCache;
  }
  const aImg = albRes.ctx.createImageData(S, S);
  const rImg = rghRes.ctx.createImageData(S, S);
  const ad = aImg.data;
  const rd = rImg.data;
  const heights = new Float32Array(S * S);
  const rnd = mulberry32(0x6100f1a8);

  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      // Ultra-fine non-aliasing aramid twill & sueded micro-nap
      const nap = (rnd() - 0.5) * 0.14;
      const fineWeft = Math.sin(y * 0.78) * 0.04 + Math.sin(x * 0.78) * 0.03;

      // Multi-panel leather/Nomex reinforcement zones (dark charcoal vs slate-charcoal panel break)
      const isGripPanel = (u > 0.16 && u < 0.42) || (v > 0.62 && v < 0.86);
      // External French seam borders tracing panel edges
      const seamDistU = Math.min(Math.abs(u - 0.16), Math.abs(u - 0.42), Math.abs(u - 0.78));
      const seamDistV = Math.min(Math.abs(v - 0.24), Math.abs(v - 0.62), Math.abs(v - 0.86));
      const seamDist = Math.min(seamDistU, seamDistV);
      const seamChannel = seamDist < 0.008 ? (1 - seamDist / 0.008) * 0.26 : 0;
      const isStitchA = (Math.abs(seamDistU - 0.009) < 0.0022 && ((y % 12) < 6));
      const isStitchB = (Math.abs(seamDistV - 0.009) < 0.0022 && ((x % 12) < 6));
      const isStitch = isStitchA || isStitchB;

      // Micro-perforated breathability zones across dorsal panels (recessed tiny pinholes)
      let perf = 0;
      if (u > 0.46 && u < 0.74 && v > 0.28 && v < 0.58) {
        const px = ((x % 12) - 6);
        const py = ((y % 12) - 6);
        if (px * px + py * py < 4.5) perf = 0.48;
      }

      const h = Math.max(0.05, Math.min(1, 0.54 + fineWeft + nap * 0.45 - seamChannel - perf * 0.35 + (isStitch ? 0.16 : 0)));
      heights[y * S + x] = h;

      const idx = (y * S + x) * 4;
      if (isStitch) {
        // Crisp FIA external French double-needle silver-grey seam thread (matches ref_01 & ref_04!)
        ad[idx] = 154;
        ad[idx + 1] = 162;
        ad[idx + 2] = 176;
        ad[idx + 3] = 255;
      } else {
        const base = (isGripPanel ? 32 : 44) + (h - 0.5) * 14 - perf * 14;
        const lum = Math.max(18, Math.min(68, Math.round(base)));
        ad[idx] = Math.round(lum * 0.94);
        ad[idx + 1] = Math.round(lum * 0.99);
        ad[idx + 2] = Math.min(255, Math.round(lum * 1.09));
        ad[idx + 3] = 255;
      }

      const rVal = isStitch ? 0.72 : Math.max(0.82, Math.min(0.96, (isGripPanel ? 0.86 : 0.91) + perf * 0.06 - fineWeft * 0.1));
      const rv = Math.round(rVal * 255);
      rd[idx] = rd[idx + 1] = rd[idx + 2] = rv;
      rd[idx + 3] = 255;
    }
  }
  albRes.ctx.putImageData(aImg, 0, 0);
  rghRes.ctx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(albRes.cv);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(1.5, 1.5);
  map.anisotropy = 6;

  const roughnessMap = new THREE.CanvasTexture(rghRes.cv);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(1.5, 1.5);
  roughnessMap.anisotropy = 4;

  const normalMap = heightFieldToNormalTexture(heights, S, S, 2.2, true);
  if (normalMap) normalMap.repeat.set(1.5, 1.5);

  _gloveCache = { map, normalMap, roughnessMap };
  return _gloveCache;
}

let _cockpitTexCache = null;
/**
 * Cached museum-grade procedural PBR texture suite for the AR-01 cockpit interior:
 * - Left & right brushed-anodized motorsport console legend faceplates (512×256)
 * - Riveted FIA chassis homologation plaque (512×192)
 * - Quilted stitched charcoal Alcantara suede albedo + normal maps (256×256)
 * - Woven stainless-steel Aeroquip hydraulic overbraid albedo + normal maps (128×128)
 * - Embroidered FIA APEX shoulder harness pad patch (256×128)
 */
function getCockpitConsoleTextures() {
  if (_cockpitTexCache !== null) return _cockpitTexCache;
  if (typeof document === "undefined") return {};

  const drawBrushedBase = (ctx, w, h) => {
    // Deep matte autoclave carbon / bead-blasted graphite CNC billet faceplate (matches real F1 flush switchgear!)
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, "#0b0d12");
    bg.addColorStop(0.50, "#12161e");
    bg.addColorStop(1, "#0a0c11");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    // Subtle matte 2×2 carbon twill micro-weave texture across switchgear plate
    ctx.strokeStyle = "rgba(185,198,218,0.032)";
    ctx.lineWidth = 2;
    for (let d = -h; d < w + h; d += 9) {
      ctx.beginPath();
      ctx.moveTo(d, 0);
      ctx.lineTo(d + h, h);
      ctx.stroke();
    }
    const rng = mulberry32(0x41504558);
    for (let y = 0; y < h; y += 2) {
      const a = (0.010 + rng() * 0.016).toFixed(3);
      ctx.fillStyle = rng() > 0.5 ? `rgba(188,200,218,${a})` : `rgba(3,4,7,${a})`;
      ctx.fillRect(0, y, w, 1.5);
    }
    // Flush recessed dark-graphite chamfer perimeter + ultra-fine technical hairline (ZERO bright/red borders!)
    ctx.strokeStyle = "#232833";
    ctx.lineWidth = 3.5;
    ctx.strokeRect(4, 4, w - 8, h - 8);
    ctx.strokeStyle = "rgba(170,180,196,0.18)";
    ctx.lineWidth = 1.0;
    ctx.strokeRect(11, 11, w - 22, h - 22);
  };

  const drawDialTicks = (ctx, cx, cy, r, count, accentHex = "#c4ccd8") => {
    for (let i = 0; i < count; i++) {
      const ang = -Math.PI * 0.82 + (i / Math.max(1, count - 1)) * Math.PI * 1.64;
      const major = i === 0 || i === count - 1 || i === Math.floor(count / 2);
      const r0 = r;
      const r1 = r + (major ? 7.5 : 4.5);
      ctx.strokeStyle = i === count - 1 ? "#9e3430" : accentHex;
      ctx.lineWidth = major ? 1.8 : 1.1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
      ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
      ctx.stroke();
    }
  };

  const drawHazardBar = (ctx, x, y, w, h) => {
    // Understated etched dark-graphite technical warning rule
    ctx.fillStyle = "#5c201e";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#0e1117";
    const step = 12;
    for (let sx = x - h; sx < x + w + h; sx += step) {
      ctx.beginPath();
      ctx.moveTo(Math.max(x, sx), y + h);
      ctx.lineTo(Math.min(x + w, sx + 5), y + h);
      ctx.lineTo(Math.min(x + w, sx + 5 + h * 0.7), y);
      ctx.lineTo(Math.max(x, sx + h * 0.7), y);
      ctx.closePath();
      ctx.fill();
    }
  };

  const drawRivetShadow = (ctx, cx, cy, r = 5) => {
    ctx.fillStyle = "rgba(4,6,9,0.78)";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(138,148,164,0.34)";
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 1.2, 0, Math.PI * 2);
    ctx.stroke();
  };

  // Helper matching exact faceplate coords (W = 0.238 m, H = 0.072 m) -> 512×256 canvas
  const toU = (lx) => (lx / 0.238 + 0.5) * 512;
  const toV = (ly) => (0.5 - ly / 0.072) * 256;

  // Shared 1:1 laser-etched legend painter for diffuse & warm motorsport night backlight
  const paintLeftConsole = (ctx, isEmissive) => {
    if (isEmissive) {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, 512, 256);
      // Translucent warm switch halos ONLY (zero rectangular border box!)
      ctx.strokeStyle = "rgba(156,196,216,0.55)";
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(toU(0.028), toV(-0.0235), 14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = "rgba(216,156,62,0.55)";
      ctx.beginPath();
      ctx.arc(toU(0.072), toV(-0.0235), 14, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      drawBrushedBase(ctx, 512, 256);
      ctx.strokeStyle = "rgba(110,122,140,0.22)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(toU(-0.062), 38); ctx.lineTo(toU(-0.062), 236);
      ctx.moveTo(toU(-0.008), 38); ctx.lineTo(toU(-0.008), 236);
      ctx.moveTo(toU(-0.008), 154); ctx.lineTo(492, 154);
      ctx.stroke();
      ctx.fillStyle = "rgba(8,10,14,0.78)";
      ctx.fillRect(16, 16, 480, 21);
    }

    // Subtle laser-etched matte silver-white aerospace legends (restrained F1/SF monochrome clarity!)
    ctx.fillStyle = isEmissive ? "#d8a44e" : "#cfd6e0";
    ctx.font = "800 11.5px Arial,sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("BRAKE BIAS / ARB", 24, 31);
    ctx.fillStyle = isEmissive ? "#aebcc8" : "#8892a2";
    ctx.textAlign = "right";
    ctx.fillText("SYS · AUX  AR-01", 488, 31);

    // B-BAL machined barrel calibration ticks & etched legend (lx = -0.090, ly = -0.003)
    const bbx = toU(-0.090), bby = toV(-0.003);
    drawDialTicks(ctx, bbx, bby, 24, 11, isEmissive ? "#c89648" : "#adb6c4");
    ctx.fillStyle = isEmissive ? "#d4dde8" : "#d0d7e2";
    ctx.font = "800 12.5px Arial,sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("B-BAL", bbx, 54);
    ctx.font = "700 9.5px Arial,sans-serif";
    ctx.fillStyle = isEmissive ? "#c89648" : "#8c96a6";
    ctx.fillText("FWD +   - R", bbx, 224);

    // F-ARB micro-knurled rotary ticks & legend (lx = -0.034, ly = -0.003)
    const arbx = toU(-0.034), arby = toV(-0.003);
    drawDialTicks(ctx, arbx, arby, 21, 9, isEmissive ? "#d4983a" : "#b8c0cc");
    ctx.fillStyle = isEmissive ? "#d8a24a" : "#ced5e0";
    ctx.font = "800 12.5px Arial,sans-serif";
    ctx.fillText("F-ARB", arbx, 54);
    ctx.fillStyle = isEmissive ? "#b0b8c6" : "#8c96a6";
    ctx.font = "700 9.5px Arial,sans-serif";
    ctx.fillText("SOFT    STIFF", arbx, 224);

    // Toggle legends: IGN, FUEL, RAIN (lx = +0.016, +0.052, +0.088, ly = +0.002)
    ctx.font = "800 11.5px Arial,sans-serif";
    ctx.fillStyle = isEmissive ? "#cf544a" : "#c8d0dc";
    ctx.fillText("IGN", toU(0.016), 54);
    if (!isEmissive) drawHazardBar(ctx, toU(0.003), 58, 48, 3.0);
    ctx.fillStyle = isEmissive ? "#d49a3c" : "#c8d0dc";
    ctx.fillText("FUEL", toU(0.052), 54);
    ctx.fillStyle = isEmissive ? "#9cb6d4" : "#b4becb";
    ctx.fillText("RAIN", toU(0.088), 54);

    ctx.font = "700 9px Arial,sans-serif";
    ctx.fillStyle = isEmissive ? "#9aa6b8" : "#788294";
    for (const tx of [0.016, 0.052, 0.088]) {
      ctx.fillText("ON", toU(tx), 146);
    }

    // Pushbuttons: RADIO, DRINK (lx = +0.028, +0.072, ly = -0.0235)
    ctx.font = "800 11px Arial,sans-serif";
    ctx.fillStyle = isEmissive ? "#9ec4d8" : "#aeb8c6";
    ctx.fillText("RADIO", toU(0.028), 168);
    ctx.fillStyle = isEmissive ? "#d49a3c" : "#c0a066";
    ctx.fillText("DRINK", toU(0.072), 168);
    ctx.fillStyle = isEmissive ? "#8e9eb2" : "#768090";
    ctx.font = "700 9px Arial,sans-serif";
    ctx.fillText("TC / ABS", toU(0.098), 214);

    if (!isEmissive) {
      for (const rx of [20, 256, 492]) {
        drawRivetShadow(ctx, rx, 20, 4.5);
        drawRivetShadow(ctx, rx, 236, 4.5);
      }
    }
  };

  // 1. LEFT CONSOLE LEGEND FACEPLATE & NIGHT BACKLIGHT EMISSIVE MAP (512×256)
  let leftMap = null;
  let leftEmissiveMap = null;
  const lRes = makeCanvas(512, 256);
  if (lRes) {
    paintLeftConsole(lRes.ctx, false);
    leftMap = new THREE.CanvasTexture(lRes.cv);
    leftMap.colorSpace = THREE.SRGBColorSpace;
    leftMap.anisotropy = 8;
  }
  const lEmRes = makeCanvas(512, 256);
  if (lEmRes) {
    paintLeftConsole(lEmRes.ctx, true);
    leftEmissiveMap = new THREE.CanvasTexture(lEmRes.cv);
    leftEmissiveMap.colorSpace = THREE.SRGBColorSpace;
    leftEmissiveMap.anisotropy = 8;
  }

  const paintRightConsole = (ctx, isEmissive) => {
    if (isEmissive) {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, 512, 256);
    } else {
      drawBrushedBase(ctx, 512, 256);
      ctx.strokeStyle = "rgba(110,122,140,0.22)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(toU(0.006), 38); ctx.lineTo(toU(0.006), 236);
      ctx.moveTo(toU(0.054), 38); ctx.lineTo(toU(0.054), 236);
      ctx.moveTo(18, 154); ctx.lineTo(toU(0.006), 154);
      ctx.stroke();
      ctx.fillStyle = "rgba(8,10,14,0.78)";
      ctx.fillRect(16, 16, 480, 21);
    }

    ctx.fillStyle = isEmissive ? "#b6c2d2" : "#cfd6e0";
    ctx.font = "800 11.5px Arial,sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("PU / DIFF  MAP", 24, 31);
    ctx.fillStyle = isEmissive ? "#c87a6a" : "#9aa4b4";
    ctx.textAlign = "right";
    ctx.fillText("MASTER  ·  FIA SAFETY", 488, 31);

    // ENG MAP micro-knurled rotary (lx = -0.088, ly = -0.003)
    const emx = toU(-0.088), emy = toV(-0.003);
    drawDialTicks(ctx, emx, emy, 20, 9, isEmissive ? "#8cb4d8" : "#adb6c4");
    ctx.textAlign = "center";
    ctx.fillStyle = isEmissive ? "#b8cce0" : "#cfd6e0";
    ctx.font = "800 11.5px Arial,sans-serif";
    ctx.fillText("ENG MAP", emx, 54);

    // DIFF micro-knurled rotary (lx = -0.036, ly = -0.003)
    const dfx = toU(-0.036), dfy = toV(-0.003);
    drawDialTicks(ctx, dfx, dfy, 20, 9, isEmissive ? "#c89648" : "#adb6c4");
    ctx.fillStyle = isEmissive ? "#d4dde8" : "#cfd6e0";
    ctx.fillText("DIFF", dfx, 54);

    // PIT LIM & LOG toggles (lx = -0.062, -0.006, ly = -0.0235)
    ctx.font = "800 11px Arial,sans-serif";
    ctx.fillStyle = isEmissive ? "#d49a3c" : "#c4ccd8";
    ctx.fillText("PIT LIM", toU(-0.062), 168);
    ctx.fillStyle = isEmissive ? "#b6c2d2" : "#c4ccd8";
    ctx.fillText("LOG", toU(-0.006), 168);

    // START guarded crimson button (lx = +0.024, ly = -0.003)
    const stx = toU(0.024), sty = toV(-0.003);
    ctx.strokeStyle = isEmissive ? "#c83830" : "#7a2422";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(stx, sty, 21, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = isEmissive ? "#d26858" : "#cfd6e0";
    ctx.font = "800 12.5px Arial,sans-serif";
    ctx.fillText("START", stx, 54);
    ctx.fillStyle = isEmissive ? "#d49a3c" : "#9aa4b4";
    ctx.font = "700 9.5px Arial,sans-serif";
    ctx.fillText("MASTER", stx, 212);
    ctx.fillStyle = isEmissive ? "#d49a3c" : "#b89a5c";
    ctx.beginPath();
    ctx.moveTo(stx + 2, 218);
    ctx.lineTo(stx - 5, 228);
    ctx.lineTo(stx, 228);
    ctx.lineTo(stx - 2, 238);
    ctx.lineTo(stx + 6, 226);
    ctx.lineTo(stx + 1, 226);
    ctx.closePath();
    ctx.fill();

    // FIRE guarded dark-crimson actuator station (lx = +0.082, ly = -0.003)
    const frx = toU(0.082), fry = toV(-0.003);
    if (!isEmissive) {
      drawHazardBar(ctx, frx - 36, 42, 72, 3.2);
      drawHazardBar(ctx, frx - 36, 230, 72, 3.2);
      ctx.fillStyle = "#321010";
      ctx.beginPath();
      ctx.arc(frx, fry, 23, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = isEmissive ? "#c83830" : "#7e2422";
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.arc(frx, fry, 23, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = isEmissive ? "#d84c42" : "#cfd6e0";
    ctx.font = "800 13px Arial,sans-serif";
    ctx.fillText("FIRE", frx, 60);
    ctx.font = "800 14px Arial,sans-serif";
    ctx.fillText("E", frx, 218);

    if (!isEmissive) {
      for (const rx of [20, 256, 492]) {
        drawRivetShadow(ctx, rx, 20, 4.5);
        drawRivetShadow(ctx, rx, 236, 4.5);
      }
    }
  };

  // 2. RIGHT CONSOLE LEGEND FACEPLATE & NIGHT BACKLIGHT EMISSIVE MAP (512×256)
  let rightMap = null;
  let rightEmissiveMap = null;
  const rRes = makeCanvas(512, 256);
  if (rRes) {
    paintRightConsole(rRes.ctx, false);
    rightMap = new THREE.CanvasTexture(rRes.cv);
    rightMap.colorSpace = THREE.SRGBColorSpace;
    rightMap.anisotropy = 8;
  }
  const rEmRes = makeCanvas(512, 256);
  if (rEmRes) {
    paintRightConsole(rEmRes.ctx, true);
    rightEmissiveMap = new THREE.CanvasTexture(rEmRes.cv);
    rightEmissiveMap.colorSpace = THREE.SRGBColorSpace;
    rightEmissiveMap.anisotropy = 8;
  }

  // 3. RIVETED BEAD-BLASTED TITANIUM FIA CHASSIS HOMOLOGATION PLAQUE (512×192)
  let plaqueMap = null;
  const pRes = makeCanvas(512, 192);
  if (pRes) {
    const { cv, ctx } = pRes;
    const grad = ctx.createLinearGradient(0, 0, 512, 192);
    grad.addColorStop(0, "#6c7482");
    grad.addColorStop(0.45, "#848d9c");
    grad.addColorStop(1, "#5c6472");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 192);

    const rng = mulberry32(0x27008860);
    for (let y = 0; y < 192; y += 2) {
      ctx.fillStyle = rng() > 0.5 ? "rgba(255,255,255,0.05)" : "rgba(10,14,20,0.08)";
      ctx.fillRect(0, y, 512, 1);
    }

    ctx.strokeStyle = "#141820";
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, 496, 176);
    ctx.fillStyle = "#12161e";
    ctx.fillRect(14, 14, 484, 38);
    ctx.fillStyle = "#9e1b1b";
    ctx.fillRect(14, 52, 484, 6);

    ctx.fillStyle = "#dce2ec";
    ctx.font = "900 20px Arial,sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("APEX MOTORSPORT  ·  MONOCOQUE", 256, 40);

    ctx.fillStyle = "#0e121a";
    ctx.font = "900 32px Arial,sans-serif";
    ctx.fillText("AR-01  ·  CHASSIS #027", 256, 108);

    ctx.strokeStyle = "#262e3c";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(36, 126); ctx.lineTo(476, 126);
    ctx.stroke();

    ctx.font = "800 17px Arial,sans-serif";
    ctx.fillStyle = "#181e28";
    ctx.fillText("FIA 8860-2018  |  SURVIVAL CELL  |  2025", 256, 158);

    for (const [rx, ry] of [[24, 24], [488, 24], [24, 168], [488, 168]]) {
      drawRivetShadow(ctx, rx, ry, 6.5);
    }

    plaqueMap = new THREE.CanvasTexture(cv);
    plaqueMap.colorSpace = THREE.SRGBColorSpace;
    plaqueMap.anisotropy = 8;
  }

  // 4. STEALTH MATTE CHARCOAL ALCANTARA / FIA CONFOR-FOAM SUEDE (#181c24 -> #242934 tonal flutes, zero cartoon stripe) (256×256)
  let alcantaraMap = null;
  let alcantaraNormal = null;
  const aRes = makeCanvas(256, 256);
  if (aRes) {
    const S = 256;
    const img = aRes.ctx.createImageData(S, S);
    const d = img.data;
    const heights = new Float32Array(S * S);
    const rng = mulberry32(0xa1ca7a4a);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        // Organic microfiber Alcantara / Nomex suede nap with subtle molded cushion panel channels
        const fluteU = (x % 64) / 64;
        const du = Math.min(fluteU, 1 - fluteU);
        const groove = du < 0.048 ? (1 - du / 0.048) * 0.24 : 0;
        const puff = Math.sin(fluteU * Math.PI);
        const fineGrain = (rng() - 0.5) * 0.22;
        const suedePatch = Math.sin(x * 0.075 + Math.cos(y * 0.06) * 2.2) * 0.08 + Math.cos(y * 0.09 - x * 0.04) * 0.06;
        const isStitch = (x === 63 || x === 127 || x === 191) && ((y % 10) < 5);
        const h = Math.max(0.05, Math.min(1, 0.54 + puff * 0.16 - groove + suedePatch + fineGrain * 0.55 + (isStitch ? 0.10 : 0)));
        heights[y * S + x] = h;

        const idx = (y * S + x) * 4;
        if (isStitch) {
          // Subtle tonal graphite double-needle stitch catching soft raking sheen
          d[idx] = 48;
          d[idx + 1] = 52;
          d[idx + 2] = 60;
          d[idx + 3] = 255;
        } else {
          // Deep authentic charcoal FIA Alcantara/Confor-Foam suede (#151820 -> #1f242e, zero light-grey wash!)
          const tFlute = Math.max(0, Math.min(1, puff * 0.68 + suedePatch * 1.3 - groove * 1.1 + fineGrain * 0.48));
          d[idx] = Math.max(15, Math.min(38, Math.round(18 + tFlute * 11)));
          d[idx + 1] = Math.max(17, Math.min(42, Math.round(20 + tFlute * 12)));
          d[idx + 2] = Math.max(21, Math.min(48, Math.round(25 + tFlute * 14)));
          d[idx + 3] = 255;
        }
      }
    }
    aRes.ctx.putImageData(img, 0, 0);
    alcantaraMap = new THREE.CanvasTexture(aRes.cv);
    alcantaraMap.colorSpace = THREE.SRGBColorSpace;
    alcantaraMap.wrapS = alcantaraMap.wrapT = THREE.RepeatWrapping;
    alcantaraMap.repeat.set(2, 2);
    alcantaraMap.anisotropy = 6;

    alcantaraNormal = heightFieldToNormalTexture(heights, S, S, 2.35, true);
    if (alcantaraNormal) alcantaraNormal.repeat.set(2, 2);
  }

  // 5. WOVEN STAINLESS-STEEL AEROQUIP HYDRAULIC OVERBRAID (128×128, crisp metallic wire contrast)
  let braidMap = null;
  let braidNormal = null;
  const bRes = makeCanvas(128, 128);
  if (bRes) {
    const S = 128;
    const img = bRes.ctx.createImageData(S, S);
    const d = img.data;
    const heights = new Float32Array(S * S);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const a = Math.sin(((x + y) / 14) * Math.PI * 2);
        const b = Math.sin(((x - y) / 14) * Math.PI * 2);
        const over = ((Math.floor((x + y) / 7) + Math.floor((x - y + 256) / 7)) & 1) === 0;
        const primary = over ? Math.max(0, a) : Math.max(0, b);
        const secondary = over ? Math.max(0, b) * 0.45 : Math.max(0, a) * 0.45;
        const wireStrands = 0.5 + 0.5 * Math.sin(((over ? x - y : x + y) / 2.2) * Math.PI * 2);
        const h = Math.max(0.06, Math.min(1, 0.16 + primary * 0.62 + secondary * 0.14 + wireStrands * 0.12));
        heights[y * S + x] = h;
        const v = Math.round(96 + h * 144);
        const idx = (y * S + x) * 4;
        d[idx] = Math.min(255, Math.round(v * 0.96));
        d[idx + 1] = Math.min(255, v);
        d[idx + 2] = Math.min(255, Math.round(v * 1.05));
        d[idx + 3] = 255;
      }
    }
    bRes.ctx.putImageData(img, 0, 0);
    braidMap = new THREE.CanvasTexture(bRes.cv);
    braidMap.colorSpace = THREE.SRGBColorSpace;
    braidMap.wrapS = braidMap.wrapT = THREE.RepeatWrapping;
    braidMap.repeat.set(18, 2);
    braidMap.anisotropy = 6;

    braidNormal = heightFieldToNormalTexture(heights, S, S, 3.2, true);
    if (braidNormal) braidNormal.repeat.set(18, 2);
  }

  // 6. EMBROIDERED FIA APEX SHOULDER HARNESS PAD TOP PATCH (256×512 portrait -> upright on top face!)
  let harnessPatchMap = null;
  const hRes = makeCanvas(256, 512);
  if (hRes) {
    const { cv, ctx } = hRes;
    ctx.fillStyle = "#15181f";
    ctx.fillRect(0, 0, 256, 512);
    // Deep FIA crimson vertical webbing edge bindings along left & right belt borders
    ctx.fillStyle = "#941918";
    ctx.fillRect(0, 0, 18, 512);
    ctx.fillRect(238, 0, 18, 512);
    // Subtle horizontal woven Nomex webbing ribs + inner stitch lines
    ctx.fillStyle = "rgba(255,255,255,0.045)";
    for (let y = 0; y < 512; y += 8) ctx.fillRect(18, y, 220, 2);
    ctx.strokeStyle = "rgba(190,198,210,0.28)";
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.moveTo(26, 12); ctx.lineTo(26, 500);
    ctx.moveTo(230, 12); ctx.lineTo(230, 500);
    ctx.stroke();
    ctx.setLineDash([]);
    // Upright embroidered APEX wordmark + dark-crimson accent bar
    ctx.fillStyle = "#e4e8f0";
    ctx.font = "italic 900 54px Arial,sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("APEX", 128, 184);
    ctx.fillStyle = "#9e1b1b";
    ctx.fillRect(46, 206, 164, 7);
    // Upright FIA 8853 homologation badge below wordmark
    ctx.fillStyle = "#c8a228";
    ctx.fillRect(58, 256, 140, 124);
    ctx.strokeStyle = "#141820";
    ctx.lineWidth = 4;
    ctx.strokeRect(64, 262, 128, 112);
    ctx.fillStyle = "#141820";
    ctx.font = "900 42px Arial,sans-serif";
    ctx.fillText("FIA", 128, 314);
    ctx.font = "900 28px Arial,sans-serif";
    ctx.fillText("8853", 128, 356);
    ctx.fillStyle = "#8a96a8";
    ctx.font = "800 18px Arial,sans-serif";
    ctx.fillText("MOTORSPORT", 128, 434);
    harnessPatchMap = new THREE.CanvasTexture(cv);
    harnessPatchMap.colorSpace = THREE.SRGBColorSpace;
    harnessPatchMap.anisotropy = 6;
  }

  // 7. BEAD-BLASTED ANTI-GLARE MICRO-ANODIZED CONSOLE NORMAL + ROUGHNESS MAPS (128×128)
  let consoleNormal = null;
  let consoleRoughness = null;
  const cRghRes = makeCanvas(128, 128);
  if (cRghRes) {
    const S = 128;
    const rImg = cRghRes.ctx.createImageData(S, S);
    const rd = rImg.data;
    const cH = new Float32Array(S * S);
    const rng = mulberry32(0x5c04a10d);
    for (let y = 0; y < S; y++) {
      const brush = Math.sin(y * 1.45) * 0.08;
      for (let x = 0; x < S; x++) {
        const grain = (rng() - 0.5) * 0.34;
        const h = Math.max(0.05, Math.min(0.95, 0.5 + brush + grain));
        cH[y * S + x] = h;
        const rv = Math.max(180, Math.min(238, Math.round((0.76 + (1 - h) * 0.14) * 255)));
        const idx = (y * S + x) * 4;
        rd[idx] = rd[idx + 1] = rd[idx + 2] = rv;
        rd[idx + 3] = 255;
      }
    }
    cRghRes.ctx.putImageData(rImg, 0, 0);
    consoleRoughness = new THREE.CanvasTexture(cRghRes.cv);
    consoleRoughness.colorSpace = THREE.NoColorSpace;
    consoleRoughness.wrapS = consoleRoughness.wrapT = THREE.RepeatWrapping;
    consoleRoughness.repeat.set(4, 2);
    consoleRoughness.anisotropy = 4;

    consoleNormal = heightFieldToNormalTexture(cH, S, S, 1.35, true);
    if (consoleNormal) consoleNormal.repeat.set(4, 2);
  }

  // 8. CNC MILLED & BRUSHED 6061-T6 BILLET ALUMINUM PEDAL TEXTURE SUITE (256×256)
  let pedalBilletMap = null;
  let pedalBilletNormal = null;
  let pedalBilletRoughness = null;
  const pbAlbRes = makeCanvas(256, 256);
  const pbRghRes = makeCanvas(256, 256);
  if (pbAlbRes && pbRghRes) {
    const S = 256;
    const aImg = pbAlbRes.ctx.createImageData(S, S);
    const rImg = pbRghRes.ctx.createImageData(S, S);
    const ad = aImg.data;
    const rd = rImg.data;
    const pbH = new Float32Array(S * S);
    const rng = mulberry32(0x61b111e7);
    const rowShift = new Float32Array(S);
    for (let y = 0; y < S; y++) rowShift[y] = (rng() - 0.5) * 0.30 + Math.sin(y * 0.68) * 0.08;
    for (let y = 0; y < S; y++) {
      const brushRow = rowShift[y];
      for (let x = 0; x < S; x++) {
        // Fine horizontal brushed-aluminum hairline grain + subtle CNC fly-cutter toolpath scallops
        const millArc = Math.sin(Math.hypot((x - 128) * 0.14, (y % 64 - 32) * 0.22) * 3.2) * 0.06;
        const streak = Math.sin(x * 0.14 + y * 2.1) * 0.045 + brushRow * 0.55;
        const micro = (rng() - 0.5) * 0.12;
        const h = Math.max(0.06, Math.min(0.94, 0.50 + streak + millArc + micro));
        pbH[y * S + x] = h;

        const idx = (y * S + x) * 4;
        const base = Math.max(194, Math.min(252, Math.round(226 + (h - 0.5) * 52)));
        ad[idx] = Math.round(base * 0.97);
        ad[idx + 1] = base;
        ad[idx + 2] = Math.min(255, Math.round(base * 1.03));
        ad[idx + 3] = 255;

        // Directional milled billet roughness breakup (0.72..1.00 multiplier on mat roughness 0.28 -> 0.20..0.28)
        const rv = Math.max(182, Math.min(255, Math.round((0.86 - (h - 0.5) * 0.26) * 255)));
        rd[idx] = rd[idx + 1] = rd[idx + 2] = rv;
        rd[idx + 3] = 255;
      }
    }
    pbAlbRes.ctx.putImageData(aImg, 0, 0);
    pbRghRes.ctx.putImageData(rImg, 0, 0);

    pedalBilletMap = new THREE.CanvasTexture(pbAlbRes.cv);
    pedalBilletMap.colorSpace = THREE.SRGBColorSpace;
    pedalBilletMap.wrapS = pedalBilletMap.wrapT = THREE.RepeatWrapping;
    pedalBilletMap.repeat.set(2, 2);
    pedalBilletMap.anisotropy = 6;

    pedalBilletRoughness = new THREE.CanvasTexture(pbRghRes.cv);
    pedalBilletRoughness.colorSpace = THREE.NoColorSpace;
    pedalBilletRoughness.wrapS = pedalBilletRoughness.wrapT = THREE.RepeatWrapping;
    pedalBilletRoughness.repeat.set(2, 2);
    pedalBilletRoughness.anisotropy = 4;

    pedalBilletNormal = heightFieldToNormalTexture(pbH, S, S, 1.25, true);
    if (pedalBilletNormal) pedalBilletNormal.repeat.set(2, 2);
  }

  // 9. COARSE SILICON-CARBIDE SCUFFED ANTI-SLIP HEEL-REST GRIP TAPE (256×256)
  let gripTapeMap = null;
  let gripTapeNormal = null;
  const gtRes = makeCanvas(256, 256);
  if (gtRes) {
    const S = 256;
    const img = gtRes.ctx.createImageData(S, S);
    const d = img.data;
    const gH = new Float32Array(S * S);
    const rng = mulberry32(0x64197a9e);
    for (let y = 0; y < S; y++) {
      const v = y / S;
      for (let x = 0; x < S; x++) {
        const u = x / S;
        // Two worn boot-heel scuff ovals (left brake foot & right throttle heel)
        const dL = Math.hypot((u - 0.30) * 1.4, (v - 0.52) * 1.8);
        const dR = Math.hypot((u - 0.72) * 1.4, (v - 0.50) * 1.8);
        const scuff = Math.max(0, 1 - dL * 2.1) * 0.72 + Math.max(0, 1 - dR * 2.1) * 0.85;
        const grit = rng();
        const sparkle = grit > 0.94 ? 1.0 : 0.0;
        const h = Math.max(0.04, Math.min(0.98, 0.25 + grit * 0.65 - scuff * 0.22));
        gH[y * S + x] = h;
        const base = 13 + grit * 13 + scuff * 14 + sparkle * 14;
        const idx = (y * S + x) * 4;
        d[idx] = Math.min(64, Math.round(base * 0.94));
        d[idx + 1] = Math.min(68, Math.round(base * 0.98));
        d[idx + 2] = Math.min(76, Math.round(base * 1.06));
        d[idx + 3] = 255;
      }
    }
    gtRes.ctx.putImageData(img, 0, 0);
    gripTapeMap = new THREE.CanvasTexture(gtRes.cv);
    gripTapeMap.colorSpace = THREE.SRGBColorSpace;
    gripTapeMap.wrapS = gripTapeMap.wrapT = THREE.RepeatWrapping;
    gripTapeMap.anisotropy = 6;

    gripTapeNormal = heightFieldToNormalTexture(gH, S, S, 3.6, true);
  }

  // 10. WOVEN FIA CRIMSON HERRINGBONE TWILL 6-POINT HARNESS WEBBING (128×256)
  let harnessWebbingMap = null;
  let harnessWebbingNormal = null;
  const hwRes = makeCanvas(128, 256);
  if (hwRes) {
    const W = 128, H = 256;
    const img = hwRes.ctx.createImageData(W, H);
    const d = img.data;
    const hBuf = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const u = x / W;
        const edge = Math.min(u, 1 - u);
        const isSelvedge = edge < 0.065;
        // Classic motorsport 5-rib herringbone twill weave
        const panel = Math.floor(x / 24) & 1;
        const dir = panel ? (x + y) : (x - y + 512);
        const twill = 0.5 + 0.5 * Math.sin((dir / 5.5) * Math.PI * 2);
        const rib = 0.5 + 0.5 * Math.sin((y / 3.2) * Math.PI * 2);
        const h = Math.max(0.08, Math.min(0.96, 0.34 + twill * 0.36 + rib * 0.22 - (isSelvedge ? 0.14 : 0)));
        hBuf[y * W + x] = h;
        const idx = (y * W + x) * 4;
        const shade = isSelvedge ? 0.58 : (0.72 + h * 0.42);
        d[idx] = Math.min(255, Math.round(168 * shade));
        d[idx + 1] = Math.min(255, Math.round(24 * shade));
        d[idx + 2] = Math.min(255, Math.round(22 * shade));
        d[idx + 3] = 255;
      }
    }
    hwRes.ctx.putImageData(img, 0, 0);
    harnessWebbingMap = new THREE.CanvasTexture(hwRes.cv);
    harnessWebbingMap.colorSpace = THREE.SRGBColorSpace;
    harnessWebbingMap.wrapS = harnessWebbingMap.wrapT = THREE.RepeatWrapping;
    harnessWebbingMap.repeat.set(1, 4);
    harnessWebbingMap.anisotropy = 6;

    harnessWebbingNormal = heightFieldToNormalTexture(hBuf, W, H, 2.8, true);
    if (harnessWebbingNormal) harnessWebbingNormal.repeat.set(1, 4);
  }

  // 10b. WOVEN WHITE FIA 8853-2016 HOMOLOGATION STRAP LABEL (128×256)
  let harnessTagMap = null;
  const htRes = makeCanvas(128, 256);
  if (htRes) {
    const { cv, ctx } = htRes;
    ctx.fillStyle = "#e6e8ec";
    ctx.fillRect(0, 0, 128, 256);
    ctx.strokeStyle = "#1a1e26";
    ctx.lineWidth = 4;
    ctx.strokeRect(8, 8, 112, 240);
    ctx.fillStyle = "#b01e1c";
    ctx.fillRect(14, 14, 100, 38);
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 22px Arial,sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("FIA", 64, 41);
    ctx.fillStyle = "#161a22";
    ctx.font = "900 18px Arial,sans-serif";
    ctx.fillText("8853-2016", 64, 82);
    ctx.font = "800 13px Arial,sans-serif";
    ctx.fillText("SH.027.25-T-6", 64, 112);
    ctx.fillStyle = "#3a4250";
    ctx.fillRect(20, 128, 88, 3);
    ctx.font = "800 13px Arial,sans-serif";
    ctx.fillText("NOT VALID", 64, 156);
    ctx.fillText("AFTER 2030", 64, 176);
    ctx.fillStyle = "#b01e1c";
    ctx.font = "italic 900 20px Arial,sans-serif";
    ctx.fillText("SABELT", 64, 224);
    harnessTagMap = new THREE.CanvasTexture(cv);
    harnessTagMap.colorSpace = THREE.SRGBColorSpace;
    harnessTagMap.anisotropy = 4;
  }

  // 11. GOLDEN-AMBER KAPTON SPIRAL-LACED WIRE HARNESS WRAP (128×128)
  let kaptonMap = null;
  let kaptonNormal = null;
  const kpRes = makeCanvas(128, 128);
  if (kpRes) {
    const S = 128;
    const img = kpRes.ctx.createImageData(S, S);
    const d = img.data;
    const kH = new Float32Array(S * S);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        // Overlapping diagonal Kapton amber polyimide tape bands + braided wire bundle ribs beneath
        const band = ((x * 2 + y) % 32) / 32;
        const lapEdge = band < 0.14 ? (band / 0.14) : 1.0;
        const rib = 0.5 + 0.5 * Math.sin((y / 10) * Math.PI * 2);
        const lace = Math.abs(((x * 2 - y + 256) % 48) - 24) < 2.2 ? 0.25 : 0;
        const h = Math.max(0.08, Math.min(0.98, 0.34 + lapEdge * 0.36 + rib * 0.16 + lace));
        kH[y * S + x] = h;
        const idx = (y * S + x) * 4;
        if (lace > 0) {
          // Waxed cream Nomex lacing cord binding the burnt-amber Kapton bundle
          d[idx] = 186;
          d[idx + 1] = 172;
          d[idx + 2] = 140;
        } else {
          // Authentic deep burnt-amber translucent polyimide Kapton tape (matches ref_02, never neon orange!)
          const glow = 0.62 + h * 0.44;
          d[idx] = Math.min(255, Math.round(146 * glow));
          d[idx + 1] = Math.min(255, Math.round(84 * glow));
          d[idx + 2] = Math.min(255, Math.round(14 * glow));
        }
        d[idx + 3] = 255;
      }
    }
    kpRes.ctx.putImageData(img, 0, 0);
    kaptonMap = new THREE.CanvasTexture(kpRes.cv);
    kaptonMap.colorSpace = THREE.SRGBColorSpace;
    kaptonMap.wrapS = kaptonMap.wrapT = THREE.RepeatWrapping;
    kaptonMap.repeat.set(8, 2);
    kaptonMap.anisotropy = 6;

    kaptonNormal = heightFieldToNormalTexture(kH, S, S, 2.8, true);
    if (kaptonNormal) kaptonNormal.repeat.set(8, 2);
  }

  _cockpitTexCache = {
    leftMap,
    rightMap,
    leftEmissiveMap,
    rightEmissiveMap,
    consoleNormal,
    consoleRoughness,
    pedalBilletMap,
    pedalBilletNormal,
    pedalBilletRoughness,
    plaqueMap,
    alcantaraMap,
    alcantaraNormal,
    braidMap,
    braidNormal,
    harnessPatchMap,
    gripTapeMap,
    gripTapeNormal,
    harnessWebbingMap,
    harnessWebbingNormal,
    harnessTagMap,
    kaptonMap,
    kaptonNormal,
  };
  return _cockpitTexCache;
}

const _liveryCache = new Map();
function getLiveryTextures(colorHex = SCARLET) {
  const key = typeof colorHex === "number" ? colorHex : new THREE.Color(colorHex).getHex();
  if (_liveryCache.has(key)) return _liveryCache.get(key);

  const W = 1024;
  const H = 1024;
  const albRes = makeCanvas(W, H);
  const rghRes = makeCanvas(512, 512);
  if (!albRes || !rghRes) {
    const empty = {};
    _liveryCache.set(key, empty);
    return empty;
  }

  const { cv: albCv, ctx } = albRes;
  const baseCol = new THREE.Color(key);
  const darkCol = baseCol.clone().multiplyScalar(0.56);
  const hiCol = baseCol.clone().lerp(new THREE.Color(0xff9464), .072);
  const css = (c) => `#${c.getHexString()}`;

  // 1. Rich metallic basecoat gradient across circumferential U (bottom dark -> flanks vibrant -> crown highlight)
  const bg = ctx.createLinearGradient(0, 0, W, 0);
  bg.addColorStop(0.00, "#12151c");
  bg.addColorStop(0.11, css(darkCol));
  bg.addColorStop(0.28, css(baseCol));
  bg.addColorStop(0.50, css(hiCol));
  bg.addColorStop(0.72, css(baseCol));
  bg.addColorStop(0.89, css(darkCol));
  bg.addColorStop(1.00, "#12151c");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle longitudinal shading from nose (v=0, top of canvas? Note: flipY=true in Three.js -> y=0 is v=1 tail, y=H is v=0 nose)
  const longGrad = ctx.createLinearGradient(0, 0, 0, H);
  longGrad.addColorStop(0.0, "rgba(8,10,16,0.38)");
  longGrad.addColorStop(0.25, "rgba(0,0,0,0.06)");
  longGrad.addColorStop(0.65, "rgba(255,255,255,0.05)");
  longGrad.addColorStop(1.0, "rgba(0,0,0,0.14)");
  ctx.fillStyle = longGrad;
  ctx.fillRect(0, 0, W, H);

  // 2. Micro-metallic paint flake sparkle (deterministic)
  const rnd = mulberry32(20260101 ^ key);
  for (let i = 0; i < 16000; i++) {
    const fx = rnd() * W;
    const fy = rnd() * H;
    const bright = rnd() > 0.45;
    ctx.fillStyle = bright
      ? `rgba(255,248,242,${(0.04 + rnd() * 0.08).toFixed(3)})`
      : `rgba(12,6,8,${(0.04 + rnd() * 0.07).toFixed(3)})`;
    ctx.fillRect(fx, fy, 1.5, 1.5);
  }

  // 3. Exposed obsidian-carbon lower aero skirt along bottom flanks (u < 0.14 and u > 0.86)
  ctx.fillStyle = "#11141a";
  ctx.fillRect(0, 0, W * 0.135, H);
  ctx.fillRect(W * 0.865, 0, W * 0.135, H);

  // Diagonal carbon weave hatch hint inside obsidian zones
  ctx.strokeStyle = "rgba(255,255,255,0.045)";
  ctx.lineWidth = 2;
  for (let y = -W; y < H + W; y += 10) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W * 0.14, y + W * 0.14);
    ctx.moveTo(W * 0.86, y);
    ctx.lineTo(W, y + W * 0.14);
    ctx.stroke();
  }

  // 4. Symmetric livery, reflected around the crown at U = 0.5
  const drawSymStrip = (pts, fill) => {
    ctx.fillStyle = fill;
    // Left half
    ctx.beginPath();
    pts.forEach(([u, v], i) => {
      const px = u * W;
      const py = (1 - v) * H;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fill();
    // Mirrored right half
    ctx.beginPath();
    pts.forEach(([u, v], i) => {
      const px = (1 - u) * W;
      const py = (1 - v) * H;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fill();
  };

  // A dark sill flows into the exhaust shroud. Pearl white and sulphur
  // key lines follow the same profile on the nose and both cooling ducts.
  drawSymStrip([[.10,0],[.154,0],[.231,.47],[.365,.89],[.5,1],[.1,1]], "#10141c");
  drawSymStrip([[.143,0],[.158,0],[.23,.45],[.289,.698],[.36,.90],[.274,.723],[.206,.446]], "#ff3625");
  drawSymStrip([[.165,0],[.206,0],[.264,.524],[.406,.939],[.298,.716],[.207,.338]], "#f5f3ec");
  drawSymStrip([[.141,0],[.146,0],[.204,.4],[.246,.62],[.239,.609]], "#ffb226");
  drawSymStrip([[.363,.93],[.41,.96],[.5,1],[.25,1]], "#111621");

  // 6. Aerospace panel seams & Dzus fastener rivets (also mirrored into normal + roughness!)
  const seamLines = [
    // Longitudinal panel joints
    [0.14, 0.05, 0.14, 0.95],
    [0.86, 0.05, 0.86, 0.95],
    [0.37, 0.16, 0.37, 0.88],
    [0.63, 0.16, 0.63, 0.88],
    // Circumferential bulkhead joints (nose cone seam, cockpit cowl seam, engine cover hatch)
    [0.12, 0.18, 0.88, 0.18],
    [0.12, 0.36, 0.88, 0.36],
    [0.12, 0.62, 0.88, 0.62],
    [0.16, 0.82, 0.84, 0.82],
  ];

  ctx.strokeStyle = "rgba(8,10,14,0.68)";
  ctx.lineWidth = 2.2;
  for (const [u0, v0, u1, v1] of seamLines) {
    ctx.beginPath();
    ctx.moveTo(u0 * W, (1 - v0) * H);
    ctx.lineTo(u1 * W, (1 - v1) * H);
    ctx.stroke();
    // Subtle metallic highlight lip next to panel seam
    ctx.strokeStyle = "rgba(255,255,255,0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(u0 * W + 2, (1 - v0) * H + 1.5);
    ctx.lineTo(u1 * W + 2, (1 - v1) * H + 1.5);
    ctx.stroke();
    ctx.strokeStyle = "rgba(8,10,14,0.68)";
    ctx.lineWidth = 2.2;
  }

  // Tiny titanium Dzus quick-release fasteners along bulkhead seams
  ctx.fillStyle = "rgba(215,224,235,0.55)";
  for (const vSeam of [0.18, 0.36, 0.62]) {
    for (let u = 0.20; u <= 0.80; u += 0.075) {
      ctx.beginPath();
      ctx.arc(u * W, (1 - vSeam) * H - 6, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 7. Roughness & Normal map (512×512) matching paint vs carbon trim & recessed panel seams
  const rctx = rghRes.ctx;
  const R = 512;
  rctx.fillStyle = "rgb(56,56,56)"; // glossy paint ~0.22 roughness
  rctx.fillRect(0, 0, R, R);
  // Satin obsidian skirt zones (~0.42 roughness)
  rctx.fillStyle = "rgb(108,108,108)";
  rctx.fillRect(0, 0, R * 0.14, R);
  rctx.fillRect(R * 0.86, 0, R * 0.14, R);
  rctx.fillRect(R * 0.12, 0, R * 0.76, R * 0.24);
  // Matte panel seams
  rctx.strokeStyle = "rgb(200,200,200)";
  rctx.lineWidth = 2.5;
  for (const [u0, v0, u1, v1] of seamLines) {
    rctx.beginPath();
    rctx.moveTo(u0 * R, (1 - v0) * R);
    rctx.lineTo(u1 * R, (1 - v1) * R);
    rctx.stroke();
  }

  // Heightfield for subtle panel seam normal engraving + faint clearcoat micro-texture
  const heights = new Float32Array(R * R);
  heights.fill(0.8);
  const drawSeamHeight = (x0, y0, x1, y1) => {
    const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 1.5);
    for (let s = 0; s <= steps; s++) {
      const t = s / Math.max(1, steps);
      const px = Math.round(x0 + (x1 - x0) * t);
      const py = Math.round(y0 + (y1 - y0) * t);
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const xx = px + ox;
          const yy = py + oy;
          if (xx >= 0 && xx < R && yy >= 0 && yy < R) {
            const d = Math.hypot(ox, oy);
            heights[yy * R + xx] = Math.min(heights[yy * R + xx], d < 0.5 ? 0.15 : 0.45);
          }
        }
      }
    }
  };
  for (const [u0, v0, u1, v1] of seamLines) {
    drawSeamHeight(u0 * R, (1 - v0) * R, u1 * R, (1 - v1) * R);
  }
  const nRnd = mulberry32(99123 ^ key);
  for (let i = 0; i < heights.length; i++) {
    heights[i] += (nRnd() - 0.5) * 0.025;
  }

  // Put artwork in the loft UVs. Separate colour maps share the same normal
  // and roughness maps, so lettering sticks to the body even during impacts.
  const paintMap = (draw) => {
    const surface = makeCanvas(W, H);
    if (!surface) return null;
    const c = surface.ctx;
    c.drawImage(albCv, 0, 0);
    c.fillStyle = "#f9f8f3";
    c.textAlign = "center";
    c.textBaseline = "middle";
    draw(c);
    const tex = new THREE.CanvasTexture(surface.cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.anisotropy = 8;
    return tex;
  };
  const ink = "#11151c", porcelain = "#fbf9f3", amber = "#ffd348";
  const polygon = (c, color, pts) => {
    c.fillStyle = color;
    c.beginPath();
    for (const [x,y] of pts) c.lineTo(x,y);
    c.closePath();
    c.fill();
  };
  // Shared lettering plates, located on opposite lobes of the vehicle
  // loft. A negative canvas Y scale compensates the local UV handedness.
  const flanks = (c, u, v, paint) => {
    for (const side of [-1,1]) {
      c.save();
      c.translate(W*(.5 + side*u),H*v);
      c.rotate(side*Math.PI/2);
      c.scale(side, -1);
      paint(c,side);
      c.restore();
    }
  };
  const noseMap = paintMap(c => {
    c.translate(W*.5,H*.46);
    c.scale(-1,1);
    polygon(c,ink,[[-45,-535],[45,-535],[18,492],[-18,492]]);
    for (const s of [-1,1]) {
      polygon(c,porcelain,[[49*s,-535],[57*s,-535],[26*s,492],[22*s,492]]);
      polygon(c,amber,[[49*s,-175],[60*s,-175],[54*s,-105],[44*s,-105]]);
    }
    polygon(c,ink,[[-38,238],[38,238],[58,306],[46,346],[-46,346],[-58,306]]);
    polygon(c,amber,[[-28,280],[5,280],[5,266],[33,299],[4,331],[4,316],[-30,316]]);
    // The top of the oval nose falls away quickly. Keep both digits on
    // the upper face so they remain visible from a three-quarter view.
    c.transform(.71,0,-.07,1,0,0);
    c.font = "900 192px Arial, sans-serif";
    c.lineWidth = 14;
    c.fillStyle = porcelain;
    c.strokeStyle = ink;
    c.strokeText("27",0,-8);
    c.fillText("27",0,-8);
    c.font = "900 44px Arial, sans-serif";
    c.strokeText("AR-01",0,105);
    c.fillText("AR-01",0,105);
  });
  const sideMap = paintMap(c => {
    flanks(c,.215,.71,(c,side) => {
      polygon(c,ink,[[-344,-42],[-190,-83],[101,-80],[295,-77],[273,44],[-235,62]]);
      polygon(c,porcelain,[[-316,-31],[-149,-94],[118,-86],[-149,-78]]);
      polygon(c,amber,[[-310,-26],[-138,-75],[42,-71],[-129,-69]]);
      polygon(c,porcelain,[[-255,73],[273,40],[273,50],[-145,80]]);
      // Reflect the artwork independently from the lettering.
      c.scale(side,1);
      c.transform(1.13,0,-.20,1,0,0);
      c.font = "900 108px Arial, sans-serif";
      c.fillStyle = porcelain;
      c.fillText("APEX",20*side,-4);
    });
  });
  const map = paintMap(c => {
    flanks(c,.15,.693,(c,side) => {
      // Forward-swept rear bodywork flash, inset into the scarlet cowling.
      polygon(c,ink,[[-684,-43],[-247,-124],[334,29],[334,105],[-684,196]]);
      polygon(c,porcelain,[[-497,-84],[-252,-117],[244,17],[262,53],[-138,56]]);
      polygon(c,"#e92c1a",[[-345,-90],[-291,-104],[66,39],[4,55]]);
      polygon(c,amber,[[-280,-105],[-260,-110],[165,51],[121,51]]);
      polygon(c,ink,[[-475,85],[97,-4],[290,48],[121,70],[-78,90]]);
      c.scale(side,1);
      c.transform(1.01,0,-.19,1,0,0);
      c.font = "900 63px Arial,sans-serif";
      c.fillStyle = porcelain;
      c.fillText("AR-01",44*side,59);
    });
  });
  const flapMap = paintMap(c => {
    c.fillStyle = ink;
    c.fillRect(0,0,W,H);
    for (const s of [-1,1]) {
      c.save();
      c.translate(W/2,0);c.scale(s,1);
      polygon(c,"#e92719",[[105,0],[518,0],[518,H],[250,H],[123,660]]);
      polygon(c,porcelain,[[336,0],[443,0],[490,H],[415,H]]);
      polygon(c,amber,[[300,0],[320,0],[392,H],[373,H]]);
      polygon(c,ink,[[452,0],[514,0],[514,H],[498,H]]);
      c.restore();
    }
  });

  const sillMap = paintMap(c => {
    c.fillStyle=css(baseCol);
    c.fillRect(0,0,W,H);
    for(const sign of [-1,1]) {
      c.save();
      c.translate(W/2,0); c.scale(sign,1);
      polygon(c,ink,[[79,0],[177,678],[210,871],[180,1024],[520,1024],[520,0]]);
      polygon(c,porcelain,[[12,0],[56,0],[155,793],[120,746]]);
      polygon(c,amber,[[64,0],[77,0],[175,764],[161,727]]);
      // Inset quarter-turn fasteners along the cockpit reveal. Keep their
      // footprints elliptical in UV space to follow the long coaming.
      polygon(c, ink, [[39,0],[47,0],[124,658],[115,644]]);
      for (const y of [470,602,731]) {
        const x = 43 + y*.119;
        c.fillStyle = "#161922";
        c.beginPath(); c.ellipse(x,y,17,6,0,0,Math.PI*2); c.fill();
        const shade = c.createLinearGradient(x,y-5,x,y+5);
        shade.addColorStop(0,"#e9e8d8");
        shade.addColorStop(.46,"#a2a2a4");
        shade.addColorStop(.54,"#56545a");
        shade.addColorStop(1,"#68696e");
        c.fillStyle = shade;
        c.beginPath(); c.ellipse(x,y,12,4.4,0,0,Math.PI*2); c.fill();
        c.fillStyle = "#171721";
        c.fillRect(x-7,y-1,14,2);
      }
      c.restore();
    }
  });

  const roughnessMap = new THREE.CanvasTexture(rghRes.cv);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  roughnessMap.anisotropy = 4;

  const normalMap = heightFieldToNormalTexture(heights, R, R, 1.8, false);
  if (normalMap) {
    normalMap.wrapS = THREE.RepeatWrapping;
    normalMap.wrapT = THREE.ClampToEdgeWrapping;
  }

  const pack = { map, noseMap, sideMap, flapMap, sillMap, normalMap, roughnessMap };
  _liveryCache.set(key, pack);
  return pack;
}

let _tireCacheFront = null;
let _tireCacheRear = null;
function getTireTextures(isRear = false) {
  if (isRear && _tireCacheRear !== null) return _tireCacheRear;
  if (!isRear && _tireCacheFront !== null) return _tireCacheFront;
  const S = 512;
  const baseFront = isRear ? getTireTextures(false) : null;
  const trAlb = baseFront?.treadMap ? null : makeCanvas(S, S);
  const trRgh = baseFront?.treadRoughness ? null : makeCanvas(S, S);
  const swAlb = makeCanvas(S, S);
  const swRgh = makeCanvas(S, S);
  if (!swAlb || !swRgh || (!baseFront?.treadMap && (!trAlb || !trRgh))) {
    if (isRear) {
      _tireCacheRear = {};
      return _tireCacheRear;
    }
    _tireCacheFront = {};
    return _tireCacheFront;
  }

  let treadMap = baseFront?.treadMap ?? null;
  let treadRoughness = baseFront?.treadRoughness ?? null;
  let treadNormal = baseFront?.treadNormal ?? null;

  if (!treadMap) {
  // --- 1. Physically calibrated vulcanized racing slick tread:
  // Charcoal rubber sRGB 46-76 (warm-grey marble grain on shoulders), heat-cycled
  // scrubbed center contact patch (roughness 0.38-0.48) smoothly transitioning to 0.82 shoulders.
  const tImg = trAlb.ctx.createImageData(S, S);
  const rImg = trRgh.ctx.createImageData(S, S);
  const tH = new Float32Array(S * S);
  const rnd = mulberry32(424242);
  for (let y = 0; y < S; y++) {
    // y maps across tire width (0..1): 0.5 = tread center, 0/1 = outer shoulder edges
    const v = y / (S - 1);
    const edgeDist = Math.abs(v - 0.5) * 2.0; // 0 center .. 1 shoulder
    const smoothShoulder = edgeDist * edgeDist * (3 - 2 * edgeDist); // C1 smooth transition to sidewall
    const scrubBand = Math.exp(-Math.pow((v - 0.5) * 2.25, 2)); // heat-cycled satin-scrubbed center contact patch
    const shoulderZone = Math.max(0, Math.min(1, (edgeDist - 0.44) / 0.56));
    const moldSeam = Math.abs(v - 0.5) < 0.0065 ? 1 : 0;
    for (let x = 0; x < S; x++) {
      const grain = (rnd() - 0.5) * (0.24 + 0.30 * edgeDist);
      const microPore = (rnd() - 0.5) * 0.42
        + Math.sin(x * 0.72 + y * 0.31) * Math.cos(y * 0.89 - x * 0.27) * 0.18
        + Math.sin(x * 1.37 - y * 0.63) * 0.10;
      const circWear = Math.sin(y * 0.30) * 0.085 + Math.sin(y * 0.84 + Math.sin(x * Math.PI / 64) * 0.85) * 0.072 +
        Math.sin(y * 1.92 + Math.cos(x * Math.PI / 32) * 0.55) * 0.044 +
        Math.sin(x * (Math.PI / 64) + y * 0.7) * 0.042;
      // Picked-up dusty-graphite rubber marble texture along outer shoulders
      const mWave = Math.sin(x * 0.23 + Math.sin(y * 0.15) * 3.1) * Math.cos(y * 0.31 + x * 0.09);
      const marble = shoulderZone * (0.5 + 0.5 * mWave) * (rnd() > 0.28 ? 1.0 : 0.32);
      // Crisp wear-indicator dimples along 3 lateral tracks
      let dimple = 0;
      if (Math.abs(v - 0.28) < 0.017 || Math.abs(v - 0.50) < 0.017 || Math.abs(v - 0.72) < 0.017) {
        const cx = ((x % 128) - 64);
        const cy = (y + 24) % 112 - 56;
        if (cx * cx + cy * cy < 22) dimple = 0.85;
      }
      const h = 0.52 + grain * 0.52 + microPore * 0.28 + circWear * 1.45 + marble * 0.24 - dimple * 0.55 + moldSeam * 0.32;
      tH[y * S + x] = h;

      // Vulcanized carbon-black racing slick: rich tacky scrubbed center (15-21) vs grained matte-graphite shoulders (25-39)
      const lum = Math.max(9, Math.min(40, Math.round(
        19 - scrubBand * 3.5 + shoulderZone * 8.0 + marble * 6.5 + grain * 9 + microPore * 4.5 + circWear * 18 - dimple * 10 + moldSeam * 5.5,
      )));
      const idx = (y * S + x) * 4;
      tImg.data[idx] = lum;
      tImg.data[idx + 1] = Math.min(42, lum + 1);
      tImg.data[idx + 2] = Math.min(44, lum + 2);
      tImg.data[idx + 3] = 255;

      // Authentic motorsport rubber roughness contrast + micro-grain breakup: tacky center (~0.50) -> matte shoulder (~0.90)
      const roughVal = Math.max(0.48, Math.min(0.94,
        0.70 - scrubBand * 0.17 + smoothShoulder * 0.19 + marble * 0.06 + grain * 0.09 + microPore * 0.11 + circWear * 0.12 + dimple * 0.18,
      ));
      const rough = Math.round(roughVal * 255);
      rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;
    }
  }
  trAlb.ctx.putImageData(tImg, 0, 0);
  trRgh.ctx.putImageData(rImg, 0, 0);

  treadMap = new THREE.CanvasTexture(trAlb.cv);
  treadMap.colorSpace = THREE.SRGBColorSpace;
  treadMap.wrapS = treadMap.wrapT = THREE.RepeatWrapping;
  treadMap.anisotropy = 8;

  treadRoughness = new THREE.CanvasTexture(trRgh.cv);
  treadRoughness.colorSpace = THREE.NoColorSpace;
  treadRoughness.wrapS = treadRoughness.wrapT = THREE.RepeatWrapping;
  treadRoughness.anisotropy = 4;

  treadNormal = heightFieldToNormalTexture(tH, S, S, 4.2, true);
  }

  // --- 2. Polar-mapped racing slick sidewall (Pirelli/F1 compound stripe and crisp arched lettering)
  const sctx = swAlb.ctx;
  const cx = S / 2;
  const cy = S / 2;
  sctx.fillStyle = "#16181e";
  sctx.fillRect(0, 0, S, S);

  // Subtle concentric molded rubber ridges & seamless shoulder transition into carbon-black tread
  for (let r = 148; r <= 254; r += 2) {
    const shLift = r > 228 ? ((r - 228) / 26) * 4 : 0;
    const shade = Math.round(22 + shLift + Math.sin(r * 0.48) * 1.6);
    sctx.strokeStyle = `rgb(${shade},${shade + 1},${shade + 2})`;
    sctx.lineWidth = 1.6;
    sctx.beginPath();
    sctx.arc(cx, cy, r, 0, Math.PI * 2);
    sctx.stroke();
  }

  // Rim bead outer shadow ring
  sctx.strokeStyle = "#191c22";
  sctx.lineWidth = 10;
  sctx.beginPath();
  sctx.arc(cx, cy, 165, 0, Math.PI * 2);
  sctx.stroke();

  // Paired compound marks on the outer bead.
  const drawArcBand = (radius, width, startA, endA, color) => {
    sctx.strokeStyle = color;
    sctx.lineWidth = width;
    sctx.lineCap = "butt";
    sctx.beginPath();
    sctx.arc(cx, cy, radius, startA, endA);
    sctx.stroke();
  };
  for (let k = 0; k < 2; k++) {
    const off = k * Math.PI;
    drawArcBand(201, 5, off + .28, off + Math.PI - .28, "#e63320");
    drawArcBand(237, 3, off + .59, off + 1.04, "#eee6d5");
    drawArcBand(237, 3, off + 2.10, off + 2.55, "#eee6d5");
    for (let j=0; j<3; ++j) {
      const start = off-.167 + j*.112;
      drawArcBand(212, 17, start, start+.063, j === 2 ? "#ffc641" : "#f9f7e9");
    }
  }

  // Raised compound markings on the moulded sidewall.
  const drawCurvedText = (text, radius, centerAngle, spanPerChar, font, color) => {
    sctx.save();
    sctx.font = font;
    sctx.fillStyle = color;
    sctx.textAlign = "center";
    sctx.textBaseline = "middle";
    const total = (text.length - 1) * spanPerChar;
    for (let i = 0; i < text.length; i++) {
      const ang = centerAngle - total * 0.5 + i * spanPerChar;
      sctx.save();
      sctx.translate(cx + Math.cos(ang) * radius, cy + Math.sin(ang) * radius);
      sctx.rotate(ang + Math.PI / 2);
      sctx.fillText(text[i], 0, 0);
      sctx.restore();
    }
    sctx.restore();
  };
  drawCurvedText("APEX R27", 222, -Math.PI / 2, 0.107, "italic 900 28px 'Segoe UI', Arial, sans-serif", "#eef4fa");
  drawCurvedText("APEX R27", 222, Math.PI / 2, 0.107, "italic 900 28px 'Segoe UI', Arial, sans-serif", "#eef4fa");
  const sizeLabel = isRear ? "R27 · SLICK · 360/660" : "R27 · SLICK · 305/660";
  drawCurvedText(sizeLabel, 187, 0, 0.060, "700 11px 'Segoe UI', Arial, sans-serif", "#a8b6c6");
  drawCurvedText(sizeLabel, 187, Math.PI, 0.060, "700 11px 'Segoe UI', Arial, sans-serif", "#a8b6c6");

  // Sidewall normal heightfield + matching satin-logo (0.42) vs matte carcass (0.78) roughness map
  const swH = new Float32Array(S * S);
  const swData = sctx.getImageData(0, 0, S, S).data;
  const swRImg = swRgh.ctx.createImageData(S, S);
  const swRD = swRImg.data;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const r = Math.hypot(x - cx, y - cy);
      const idx = (y * S + x) * 4;
      const rC = swData[idx], gC = swData[idx + 1], bC = swData[idx + 2];
      const maxC = Math.max(rC, gC, bC);
      const minC = Math.min(rC, gC, bC);
      const lum = (rC + gC + bC) / 765;
      const paintMask = Math.max(0, Math.min(1, Math.max((maxC - 74) / 48, (maxC - minC - 16) / 36)));
      const ridge = Math.sin(r * 0.5) * 0.06;
      const bevel = r > 235 ? (256 - r) / 21 * 0.15 : 0.15;
      swH[y * S + x] = 0.45 + ridge + bevel + paintMask * 0.24 + lum * 0.06;

      // Satin painted lettering/stripes (~0.42) vs matte molded carcass (~0.78 -> 0.82 at tread shoulder)
      const shBlend = Math.max(0, Math.min(1, (r - 228) / 26));
      const baseRough = 0.78 + shBlend * 0.04 + Math.sin(r * 0.5) * 0.018;
      const rv = Math.max(96, Math.min(224, Math.round((baseRough * (1 - paintMask) + 0.42 * paintMask) * 255)));
      swRD[idx] = swRD[idx + 1] = swRD[idx + 2] = rv;
      swRD[idx + 3] = 255;
    }
  }
  swRgh.ctx.putImageData(swRImg, 0, 0);

  const sidewallMap = new THREE.CanvasTexture(swAlb.cv);
  sidewallMap.colorSpace = THREE.SRGBColorSpace;
  sidewallMap.anisotropy = 8;

  const sidewallRoughness = new THREE.CanvasTexture(swRgh.cv);
  sidewallRoughness.colorSpace = THREE.NoColorSpace;
  sidewallRoughness.anisotropy = 4;

  const sidewallNormal = heightFieldToNormalTexture(swH, S, S, 1.5, false);

  const pack = { treadMap, treadNormal, treadRoughness, sidewallMap, sidewallNormal, sidewallRoughness };
  if (isRear) _tireCacheRear = pack;
  else _tireCacheFront = pack;
  return pack;
}

let _wetTireCacheFront = null;
let _wetTireCacheRear = null;
/** Cached FIA Full-Wet tire suite: deep V-chevron grooves, rainwater channels & blue W27 sidewall. */
function getWetTireTextures(isRear = false) {
  if (isRear && _wetTireCacheRear !== null) return _wetTireCacheRear;
  if (!isRear && _wetTireCacheFront !== null) return _wetTireCacheFront;
  const S = 512;
  const baseFront = isRear ? getWetTireTextures(false) : null;
  const trAlb = baseFront?.treadMap ? null : makeCanvas(S, S);
  const trRgh = baseFront?.treadRoughness ? null : makeCanvas(S, S);
  const swAlb = makeCanvas(S, S);
  const swRgh = makeCanvas(S, S);
  if (!swAlb || !swRgh || (!baseFront?.treadMap && (!trAlb || !trRgh))) {
    if (isRear) {
      _wetTireCacheRear = {};
      return _wetTireCacheRear;
    }
    _wetTireCacheFront = {};
    return _wetTireCacheFront;
  }

  let treadMap = baseFront?.treadMap ?? null;
  let treadRoughness = baseFront?.treadRoughness ?? null;
  let treadNormal = baseFront?.treadNormal ?? null;

  if (!treadMap) {
  // --- 1. Full-Wet directional V-chevron tread + twin circumferential evacuation channels
  const tImg = trAlb.ctx.createImageData(S, S);
  const rImg = trRgh.ctx.createImageData(S, S);
  const tH = new Float32Array(S * S);
  const rnd = mulberry32(9021027);
  for (let y = 0; y < S; y++) {
    const v = y / (S - 1); // 0..1 across tread width, 0.5 = centerline
    const distC = Math.abs(v - 0.5); // 0..0.5
    // Two deep circumferential rainwater channels flanking center rib
    const chDist = Math.abs(distC - 0.145);
    const circChannel = chDist < 0.028 ? (1 - chDist / 0.028) : 0;
    const edgeDist = distC * 2.0;
    for (let x = 0; x < S; x++) {
      const u = x / S; // 0..1 around circumference (repeats 2x per rev)
      // Deep swept V-chevron grooves angling outward from center rib toward shoulders
      const sweep = (u * 14 + Math.pow(distC * 2.0, 1.15) * 1.45) % 1;
      const chevCenter = Math.abs(sweep - 0.5);
      const chevMask = distC > 0.045 ? (chevCenter < 0.13 ? (1 - chevCenter / 0.13) : 0) : 0;
      // Secondary shoulder sipes between primary chevrons
      const sipePhase = (u * 14 + 0.5 + distC * 2.6) % 1;
      const sipeMask = distC > 0.24 ? (Math.abs(sipePhase - 0.5) < 0.055 ? 0.55 : 0) : 0;
      const groove = Math.min(1, Math.max(circChannel, chevMask, sipeMask));

      const grain = (rnd() - 0.5) * 0.14;
      const h = Math.max(0.02, 0.78 - groove * 0.72 + grain * (1 - groove * 0.7));
      tH[y * S + x] = h;

      // Wet vulcanized dark carbon rubber (deep dark trenches, slightly glossy wet tread blocks)
      const lum = Math.max(18, Math.min(54, Math.round(38 - groove * 18 + (1 - edgeDist) * 7 + grain * 14)));
      const idx = (y * S + x) * 4;
      tImg.data[idx] = lum;
      tImg.data[idx + 1] = lum + 1;
      tImg.data[idx + 2] = lum + 5;
      tImg.data[idx + 3] = 255;

      // Wet tread blocks smooth/sheeny (~0.42), deep water channels rougher (~0.86)
      const rough = Math.max(96, Math.min(236, Math.round((0.44 + groove * 0.42 + edgeDist * 0.06 + grain * 0.06) * 255)));
      rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;
    }
  }
  trAlb.ctx.putImageData(tImg, 0, 0);
  trRgh.ctx.putImageData(rImg, 0, 0);

  treadMap = new THREE.CanvasTexture(trAlb.cv);
  treadMap.colorSpace = THREE.SRGBColorSpace;
  treadMap.wrapS = treadMap.wrapT = THREE.RepeatWrapping;
  treadMap.anisotropy = 8;

  treadRoughness = new THREE.CanvasTexture(trRgh.cv);
  treadRoughness.colorSpace = THREE.NoColorSpace;
  treadRoughness.wrapS = treadRoughness.wrapT = THREE.RepeatWrapping;
  treadRoughness.anisotropy = 4;

  treadNormal = heightFieldToNormalTexture(tH, S, S, 2.8, true);
  }

  // --- 2. FIA Full-Wet blue compound sidewall (#1890ff arcs + "APEX W27 · FULL WET")
  const sctx = swAlb.ctx;
  const cx = S / 2;
  const cy = S / 2;
  sctx.fillStyle = "#20242c";
  sctx.fillRect(0, 0, S, S);

  for (let r = 148; r <= 254; r += 2) {
    const shade = Math.round(33 + Math.sin(r * 0.48) * 2.5);
    sctx.strokeStyle = `rgb(${shade},${shade + 1},${shade + 4})`;
    sctx.lineWidth = 1.6;
    sctx.beginPath();
    sctx.arc(cx, cy, r, 0, Math.PI * 2);
    sctx.stroke();
  }

  sctx.strokeStyle = "#13161c";
  sctx.lineWidth = 10;
  sctx.beginPath();
  sctx.arc(cx, cy, 165, 0, Math.PI * 2);
  sctx.stroke();

  const drawArcBand = (radius, width, startA, endA, color) => {
    sctx.strokeStyle = color;
    sctx.lineWidth = width;
    sctx.lineCap = "butt";
    sctx.beginPath();
    sctx.arc(cx, cy, radius, startA, endA);
    sctx.stroke();
  };
  for (let k = 0; k < 2; k++) {
    const off = k * Math.PI;
    drawArcBand(201, 6, off + 0.26, off + Math.PI - 0.26, "#1890ff");
    drawArcBand(237, 3.5, off + 0.56, off + 1.06, "#5ec4ff");
    drawArcBand(237, 3.5, off + 2.08, off + 2.58, "#5ec4ff");
    for (let j = 0; j < 3; ++j) {
      const start = off - 0.167 + j * 0.112;
      drawArcBand(212, 17, start, start + 0.063, j === 2 ? "#1890ff" : "#e8f4ff");
    }
  }

  const drawCurvedText = (text, radius, centerAngle, spanPerChar, font, color) => {
    sctx.save();
    sctx.font = font;
    sctx.fillStyle = color;
    sctx.textAlign = "center";
    sctx.textBaseline = "middle";
    const total = (text.length - 1) * spanPerChar;
    for (let i = 0; i < text.length; i++) {
      const ang = centerAngle - total * 0.5 + i * spanPerChar;
      sctx.save();
      sctx.translate(cx + Math.cos(ang) * radius, cy + Math.sin(ang) * radius);
      sctx.rotate(ang + Math.PI / 2);
      sctx.fillText(text[i], 0, 0);
      sctx.restore();
    }
    sctx.restore();
  };
  drawCurvedText("APEX W27", 222, -Math.PI / 2, 0.107, "italic 900 28px 'Segoe UI', Arial, sans-serif", "#eef6ff");
  drawCurvedText("APEX W27", 222, Math.PI / 2, 0.107, "italic 900 28px 'Segoe UI', Arial, sans-serif", "#eef6ff");
  const wetSizeLabel = isRear ? "W27 · WET · 360/660" : "APEX W27 · FULL WET";
  drawCurvedText(wetSizeLabel, 187, 0, 0.064, "700 11px 'Segoe UI', Arial, sans-serif", "#78c8ff");
  drawCurvedText(wetSizeLabel, 187, Math.PI, 0.064, "700 11px 'Segoe UI', Arial, sans-serif", "#78c8ff");

  const swH = new Float32Array(S * S);
  const swData = sctx.getImageData(0, 0, S, S).data;
  const swRImg = swRgh.ctx.createImageData(S, S);
  const swRD = swRImg.data;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const r = Math.hypot(x - cx, y - cy);
      const idx = (y * S + x) * 4;
      const rC = swData[idx], gC = swData[idx + 1], bC = swData[idx + 2];
      const maxC = Math.max(rC, gC, bC);
      const minC = Math.min(rC, gC, bC);
      const lum = (rC + gC + bC) / 765;
      const paintMask = Math.max(0, Math.min(1, Math.max((maxC - 66) / 48, (maxC - minC - 16) / 36)));
      const ridge = Math.sin(r * 0.5) * 0.06;
      const bevel = r > 235 ? ((256 - r) / 21) * 0.15 : 0.15;
      swH[y * S + x] = 0.45 + ridge + bevel + paintMask * 0.24 + lum * 0.06;

      const baseRough = 0.78 + Math.sin(r * 0.5) * 0.018;
      const rv = Math.max(96, Math.min(220, Math.round((baseRough * (1 - paintMask) + 0.42 * paintMask) * 255)));
      swRD[idx] = swRD[idx + 1] = swRD[idx + 2] = rv;
      swRD[idx + 3] = 255;
    }
  }
  swRgh.ctx.putImageData(swRImg, 0, 0);

  const sidewallMap = new THREE.CanvasTexture(swAlb.cv);
  sidewallMap.colorSpace = THREE.SRGBColorSpace;
  sidewallMap.anisotropy = 8;

  const sidewallRoughness = new THREE.CanvasTexture(swRgh.cv);
  sidewallRoughness.colorSpace = THREE.NoColorSpace;
  sidewallRoughness.anisotropy = 4;

  const sidewallNormal = heightFieldToNormalTexture(swH, S, S, 1.5, false);

  const pack = { treadMap, treadNormal, treadRoughness, sidewallMap, sidewallNormal, sidewallRoughness };
  if (isRear) _wetTireCacheRear = pack;
  else _wetTireCacheFront = pack;
  return pack;
}

let _rotorCache = null;
function getBrakeRotorTextures() {
  if (_rotorCache !== null) return _rotorCache;
  const S = 512;
  const alb = makeCanvas(S, S);
  const rgh = makeCanvas(S, S);
  const emi = makeCanvas(S, S);
  if (!alb || !rgh || !emi) {
    _rotorCache = {};
    return _rotorCache;
  }
  const cx = S / 2;
  const cy = S / 2;
  const actx = alb.ctx;
  const rctx = rgh.ctx;
  const ectx = emi.ctx;

  // Base bright machined metallic swept iron/carbon-ceramic disc (high contrast behind dark gunmetal spokes)
  actx.fillStyle = "#a4adb9";
  actx.fillRect(0, 0, S, S);
  rctx.fillStyle = "rgb(70,70,70)";
  rctx.fillRect(0, 0, S, S);
  ectx.fillStyle = "#000000";
  ectx.fillRect(0, 0, S, S);

  // Swept friction track glow mask (face occupies r = 0..240; dedicated vented outer rim occupies r = 242..256)
  const glowGrad = ectx.createRadialGradient(cx, cy, 114, cx, cy, 240);
  glowGrad.addColorStop(0.00, "#000000");
  glowGrad.addColorStop(0.14, "#4e4e4e");
  glowGrad.addColorStop(0.48, "#ffffff");
  glowGrad.addColorStop(0.86, "#ececec");
  glowGrad.addColorStop(1.00, "#9e9e9e");
  ectx.fillStyle = glowGrad;
  ectx.beginPath();
  ectx.arc(cx, cy, 242, 0, Math.PI * 2);
  ectx.fill();

  // Concentric brushed metallic lathe scoring rings (bright 152..196 sRGB iron/ceramic band r = 118..240)
  const rnd = mulberry32(887766);
  for (let r = 118; r <= 240; r += 1.5) {
    const v = Math.max(152, Math.min(196, Math.round(174 + (rnd() - 0.5) * 32 + Math.sin(r * 0.45) * 12)));
    actx.strokeStyle = `rgb(${v},${Math.min(200, v + 2)},${Math.min(206, v + 6)})`;
    actx.lineWidth = 1.6;
    actx.beginPath();
    actx.arc(cx, cy, r, 0, Math.PI * 2);
    actx.stroke();

    const rv = 48 + Math.round(rnd() * 34);
    rctx.strokeStyle = `rgb(${rv},${rv},${rv})`;
    rctx.lineWidth = 1.4;
    rctx.beginPath();
    rctx.arc(cx, cy, r, 0, Math.PI * 2);
    rctx.stroke();
  }

  // Dedicated outer ventilated rim band (r = 242..256): solid outer cheeks + 36 radial cooling vane slots
  actx.strokeStyle = "#3a404a";
  actx.lineWidth = 14;
  actx.beginPath();
  actx.arc(cx, cy, 249, 0, Math.PI * 2);
  actx.stroke();
  rctx.strokeStyle = "rgb(112,112,112)";
  rctx.lineWidth = 14;
  rctx.beginPath();
  rctx.arc(cx, cy, 249, 0, Math.PI * 2);
  rctx.stroke();
  ectx.strokeStyle = "#b4b4b4";
  ectx.lineWidth = 14;
  ectx.beginPath();
  ectx.arc(cx, cy, 249, 0, Math.PI * 2);
  ectx.stroke();

  const ventCount = 36;
  for (let v = 0; v < ventCount; v++) {
    const a0 = (v / ventCount) * Math.PI * 2;
    const a1 = a0 + (Math.PI * 2 / ventCount) * 0.48;
    actx.strokeStyle = "#0b0d12";
    actx.lineWidth = 7.5;
    actx.beginPath();
    actx.arc(cx, cy, 252.5, a0, a1);
    actx.stroke();

    rctx.strokeStyle = "rgb(230,230,230)";
    rctx.lineWidth = 7.5;
    rctx.beginPath();
    rctx.arc(cx, cy, 252.5, a0, a1);
    rctx.stroke();

    // Recessed glowing internal vent cavity wall
    ectx.strokeStyle = "#3a3a3a";
    ectx.lineWidth = 7.0;
    ectx.beginPath();
    ectx.arc(cx, cy, 252.5, a0, a1);
    ectx.stroke();
  }

  // Inner dark oxidized rotor hat region
  actx.fillStyle = "#1b1e24";
  actx.beginPath();
  actx.arc(cx, cy, 122, 0, Math.PI * 2);
  actx.fill();
  ectx.fillStyle = "#000000";
  ectx.beginPath();
  ectx.arc(cx, cy, 120, 0, Math.PI * 2);
  ectx.fill();

  // 12 curved-arc cross-drilled cooling hole groups + curved thermal slots
  const heights = new Float32Array(S * S);
  heights.fill(0.75);
  const punchCircle = (px, py, rad) => {
    actx.fillStyle = "#08090c";
    actx.beginPath();
    actx.arc(px, py, rad, 0, Math.PI * 2);
    actx.fill();
    rctx.fillStyle = "rgb(240,240,240)";
    rctx.beginPath();
    rctx.arc(px, py, rad + 0.5, 0, Math.PI * 2);
    rctx.fill();
    // Keep cross-drilled holes dark silhouettes against blazing orange-white rotor!
    ectx.fillStyle = "#060606";
    ectx.beginPath();
    ectx.arc(px, py, rad * 0.92, 0, Math.PI * 2);
    ectx.fill();

    const rInt = Math.ceil(rad + 2);
    for (let oy = -rInt; oy <= rInt; oy++) {
      for (let ox = -rInt; ox <= rInt; ox++) {
        const xx = Math.round(px + ox);
        const yy = Math.round(py + oy);
        if (xx >= 0 && xx < S && yy >= 0 && yy < S) {
          const dist = Math.hypot(ox, oy);
          if (dist < rad + 1.5) {
            const k = Math.max(0, Math.min(1, (dist - rad * 0.65) / (rad * 0.55)));
            heights[yy * S + xx] = Math.min(heights[yy * S + xx], 0.1 + 0.65 * k);
          }
        }
      }
    }
  };

  const groups = 12;
  for (let g = 0; g < groups; g++) {
    const baseAng = (g / groups) * Math.PI * 2;
    // 4 staggered cross-drilled holes curving outward (inside r = 240 face band)
    for (let h = 0; h < 4; h++) {
      const rr = 140 + h * 25;
      const ang = baseAng + h * 0.085;
      punchCircle(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr, 5.0);
    }
    // Swept cooling slot between drill arcs
    const slotAng = baseAng + Math.PI / groups;
    actx.strokeStyle = "#101218";
    actx.lineWidth = 4.0;
    actx.lineCap = "round";
    actx.beginPath();
    actx.moveTo(cx + Math.cos(slotAng) * 138, cy + Math.sin(slotAng) * 138);
    actx.lineTo(cx + Math.cos(slotAng + 0.14) * 228, cy + Math.sin(slotAng + 0.14) * 228);
    actx.stroke();

    ectx.strokeStyle = "#1a1a1a";
    ectx.lineWidth = 3.4;
    ectx.lineCap = "round";
    ectx.beginPath();
    ectx.moveTo(cx + Math.cos(slotAng) * 138, cy + Math.sin(slotAng) * 138);
    ectx.lineTo(cx + Math.cos(slotAng + 0.14) * 228, cy + Math.sin(slotAng + 0.14) * 228);
    ectx.stroke();
  }

  // Concentric height scoring on face + outer cooling vane relief on rim band
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const r = Math.hypot(x - cx, y - cy);
      if (r > 122 && r < 240) {
        heights[y * S + x] += Math.sin(r * 1.4) * 0.035;
      } else if (r >= 247 && r <= 256) {
        const ang = (Math.atan2(y - cy, x - cx) + Math.PI * 2) % (Math.PI * 2);
        const phase = (ang / (Math.PI * 2)) * ventCount;
        const frac = phase - Math.floor(phase);
        if (frac < 0.48) heights[y * S + x] = 0.18;
      }
    }
  }

  const map = new THREE.CanvasTexture(alb.cv);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const roughnessMap = new THREE.CanvasTexture(rgh.cv);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.anisotropy = 4;

  const emissiveMap = new THREE.CanvasTexture(emi.cv);
  emissiveMap.colorSpace = THREE.NoColorSpace;
  emissiveMap.anisotropy = 4;

  const normalMap = heightFieldToNormalTexture(heights, S, S, 2.5, false);

  _rotorCache = { map, normalMap, roughnessMap, emissiveMap };
  return _rotorCache;
}

let _spokeBlurCache = null;
/** Cached 512x512 brushed-metal radial motion-blur spoke disc texture (translucent brake window lets glowing rotors shine through!). */
function getSpokeBlurTextures() {
  if (_spokeBlurCache !== null) return _spokeBlurCache;
  const S = 512;
  const res = makeCanvas(S, S);
  if (!res) {
    _spokeBlurCache = {};
    return _spokeBlurCache;
  }
  const img = res.ctx.createImageData(S, S);
  const d = img.data;
  const half = S * 0.5;
  for (let y = 0; y < S; y++) {
    const dy = (y + 0.5 - half) / half;
    for (let x = 0; x < S; x++) {
      const dx = (x + 0.5 - half) / half;
      const r = Math.hypot(dx, dy);
      const idx = (y * S + x) * 4;
      if (r < 0.27 || r > 0.995) {
        d[idx] = d[idx + 1] = d[idx + 2] = d[idx + 3] = 0;
        continue;
      }
      const ang = Math.atan2(dy, dx);
      // Radial zone weights matching our forged 5-Y / 10-spoke geometry (hub root r=0.29..0.46, open Y-arm brake window r=0.46..0.88, machined outer rim lip r=0.88..0.99)
      const inEdge = THREE.MathUtils.smoothstep(r, 0.275, 0.312);
      const outEdge = 1.0 - THREE.MathUtils.smoothstep(r, 0.958, 0.994);
      const hubRoot = 1.0 - THREE.MathUtils.smoothstep(r, 0.39, 0.48);
      const ySplitRing = Math.exp(-Math.pow((r - 0.50) / 0.042, 2));
      const outerLipPeak = Math.exp(-Math.pow((r - 0.928) / 0.036, 2));
      const outerLipRing = THREE.MathUtils.smoothstep(r, 0.88, 0.948);

      // High-contrast brushed-metallic concentric directional lathe rings + crisp 10-spoke / 5-Y rotational streak arcs
      const brushRing = Math.sin(r * 168.0) * 0.46 + Math.sin(r * 340.0) * 0.28 + Math.cos(r * 74.0) * 0.26;
      const streak10 = Math.pow(Math.max(0, 0.5 + 0.5 * Math.cos(ang * 10.0 + r * 2.8)), 1.9);
      const streak5 = Math.pow(Math.max(0, 0.5 + 0.5 * Math.cos(ang * 5.0 - r * 1.4)), 2.2);

      // Dramatic dual-lobe anisotropic machined-alloy specular sheen (crisp dark gunmetal valleys -> bright silver highlights, never flat grey!)
      const sheenA = Math.pow(Math.abs(Math.cos(ang * 2.0 + 0.52)), 2.8);
      const sheenB = Math.pow(Math.abs(Math.sin(ang * 2.0 + 0.52)), 3.6) * 0.28;
      const sheen = 0.18 + 0.82 * Math.min(1.0, sheenA + sheenB);
      const lum = 36 + 118 * sheen + brushRing * 28 + streak10 * 38 + streak5 * 14 + ySplitRing * 32 + outerLipPeak * 86 + hubRoot * 24;
      d[idx] = Math.min(255, Math.max(0, Math.round(lum * 0.93)));
      d[idx + 1] = Math.min(255, Math.max(0, Math.round(lum * 0.99)));
      d[idx + 2] = Math.min(255, Math.max(0, Math.round(lum * 1.09)));

      // Deep open alpha gaps (0.18..0.32) across the inner brake window so glowing ventilated rotors & anodized 6-piston calipers
      // punch crisply through high-RPM forged alloy streaks, framed by solid hub root & bright machined outer lip!
      const windowAlpha = 0.18 + streak10 * 0.095 + streak5 * 0.03 + ySplitRing * 0.045;
      const baseAlpha = windowAlpha + hubRoot * 0.46 + outerLipRing * 0.40;
      const a = Math.min(0.82, Math.max(0.0, baseAlpha * inEdge * outEdge));
      d[idx + 3] = Math.round(a * 255);
    }
  }
  res.ctx.putImageData(img, 0, 0);
  const map = new THREE.CanvasTexture(res.cv);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  _spokeBlurCache = { map };
  return _spokeBlurCache;
}

let _grilleCache = null;
function getRadiatorMeshTextures() {
  if (_grilleCache !== null) return _grilleCache;
  const S = 256;
  const albRes = makeCanvas(S, S);
  const rghRes = makeCanvas(S, S);
  if (!albRes || !rghRes) return {};
  const aImg = albRes.ctx.createImageData(S, S);
  const rImg = rghRes.ctx.createImageData(S, S);
  const ad = aImg.data;
  const rd = rImg.data;
  const heights = new Float32Array(S * S);

  // Deep recessed louvered + honeycomb heat-exchanger cavities (#030406 matte holes, thin dark-metallic fin edges)
  const rowPitch = 16;
  const colPitch = 16;
  for (let y = 0; y < S; y++) {
    const fy = (y % rowPitch) / rowPitch;
    const rowIdx = Math.floor(y / rowPitch);
    const isLouverEdge = fy < 0.16 || fy > 0.88;
    const isTubeBar = (y % 64) < 3;
    for (let x = 0; x < S; x++) {
      const shiftX = (x + (rowIdx & 1 ? colPitch * 0.5 : 0)) % colPitch;
      const fx = shiftX / colPitch;
      const isCellWall = fx < 0.14 || fx > 0.88;
      const isFin = isLouverEdge || isCellWall || isTubeBar;
      const edgeRelief = isTubeBar ? 0.92 : isLouverEdge ? 0.78 : isCellWall ? 0.62 : 0.08;
      heights[y * S + x] = edgeRelief;

      const idx = (y * S + x) * 4;
      if (isFin) {
        const lum = isTubeBar ? 34 : isLouverEdge ? 28 : 22;
        ad[idx] = Math.round(lum * 0.92);
        ad[idx + 1] = lum;
        ad[idx + 2] = Math.round(lum * 1.15);
        ad[idx + 3] = 255;
        const rv = isTubeBar ? 128 : 154;
        rd[idx] = rd[idx + 1] = rd[idx + 2] = rv;
        rd[idx + 3] = 255;
      } else {
        // Ultra-dark matte recessed honeycomb cavity (#030406) -> ZERO golden-hour glare!
        ad[idx] = 3;
        ad[idx + 1] = 4;
        ad[idx + 2] = 6;
        ad[idx + 3] = 255;
        rd[idx] = rd[idx + 1] = rd[idx + 2] = 250;
        rd[idx + 3] = 255;
      }
    }
  }
  albRes.ctx.putImageData(aImg, 0, 0);
  rghRes.ctx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(albRes.cv);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(3, 2);
  map.anisotropy = 8;

  const roughnessMap = new THREE.CanvasTexture(rghRes.cv);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(3, 2);
  roughnessMap.anisotropy = 4;

  const normalMap = heightFieldToNormalTexture(heights, S, S, 3.2, true);
  if (normalMap) normalMap.repeat.set(3, 2);

  _grilleCache = { map, normalMap, roughnessMap };
  return _grilleCache;
}

let _internalRadCoreCache = null;
/** Pre-baked 512×512 brushed-aluminum F1 louvered fin-row radiator core albedo & normal map (cached once at boot). */
function getInternalRadiatorCoreTexture() {
  if (_internalRadCoreCache !== null) return _internalRadCoreCache;
  const S = 512;
  const res = makeCanvas(S, S);
  if (!res) return {};
  const { cv, ctx } = res;
  const img = ctx.createImageData(S, S);
  const d = img.data;
  const heights = new Float32Array(S * S);

  // Seamless 512×512 brushed-aluminum heat exchanger:
  // - 32 precision horizontal louvered aluminum fin rows (16 px pitch) over deep #12161d cooling channels
  // - 8 vertical brushed-aluminum collector tubes (64 px pitch) with crisp weld-seam shadows
  // - 2 horizontal structural aluminum tie-bar stiffeners
  const finPitch = 16;
  const tubePitch = 64;
  for (let y = 0; y < S; y++) {
    const fy = y % finPitch;
    const isTieBar = (y >= 125 && y <= 131) || (y >= 381 && y <= 387);
    // Subtle deterministic horizontal brushed-aluminum micro-grain per scanline
    const rowBrush = Math.sin(y * 1.93 + Math.sin(y * 0.37) * 2.1) * 7.0;
    for (let x = 0; x < S; x++) {
      const fx = x % tubePitch;
      const idx = (y * S + x) * 4;
      const colBrush = Math.sin(x * 0.85 + y * 0.19) * 5.0;

      // Default deep recessed cooling channel (#12161d)
      let r = 18;
      let g = 22;
      let b = 29;
      let h = 0.06;

      if (isTieBar) {
        const tbArch = Math.sin(((y >= 381 ? y - 381 : y - 125) / 6) * Math.PI);
        const lum = 182 + tbArch * 32 + rowBrush * 0.6;
        r = lum * 0.96;
        g = lum * 1.00;
        b = lum * 1.06;
        h = 0.78 + 0.16 * tbArch;
      } else if (fx <= 9) {
        // Vertical brushed-aluminum collector tube (10 px wide, crowned cylinder profile)
        const u = (fx + 0.5) / 10.0;
        const crown = Math.sin(u * Math.PI);
        const lum = 172 + crown * 44 + colBrush * 0.8 + rowBrush * 0.5;
        r = lum * 0.96;
        g = lum * 1.00;
        b = lum * 1.06;
        h = 0.80 + 0.20 * crown;
      } else if (fx === 10 || fx === tubePitch - 1) {
        // Crisp recessed tube-to-fin brazed shadow groove
        r = 22;
        g = 27;
        b = 35;
        h = 0.12;
      } else if (fy >= 3 && fy <= 11) {
        // Horizontal brushed-aluminum louvered fin strip (#aab6c4..#d0dae6)
        const v = (fy - 3) / 8.0; // 0 = upper lit bevel, 1 = lower shadow lip
        // Stamped corrugated louver slots along fin row (every 8 px)
        const louverPhase = ((x + (Math.floor(y / finPitch) & 1) * 4) % 8) / 8.0;
        const louverRidge = Math.sin(louverPhase * Math.PI);
        const bevel = v < 0.32 ? 1.08 : v > 0.78 ? 0.80 : 0.98;
        const lum = (176 + 26 * louverRidge + rowBrush) * bevel;
        r = lum * 0.95;
        g = lum * 1.00;
        b = lum * 1.07;
        h = 0.42 + 0.34 * louverRidge * Math.sin(v * Math.PI);
      } else if (fy === 2 || fy === 12) {
        // Fine dark fin edge crease
        r = 34;
        g = 41;
        b = 52;
        h = 0.18;
      }

      d[idx] = Math.max(0, Math.min(255, Math.round(r)));
      d[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      d[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      d[idx + 3] = 255;
      heights[y * S + x] = h;
    }
  }

  ctx.putImageData(img, 0, 0);
  const map = new THREE.CanvasTexture(cv);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(3, 1.5);
  map.anisotropy = 8;

  const normalMap = heightFieldToNormalTexture(heights, S, S, 3.2, true);
  if (normalMap) {
    normalMap.repeat.set(3, 1.5);
  }

  _internalRadCoreCache = { map, normalMap };
  return _internalRadCoreCache;
}

let _beamTexCache = null;
function getBeamTexture() {
  if (_beamTexCache !== null) return _beamTexCache;
  const res = makeCanvas(128, 256);
  if (!res) return null;
  const { cv, ctx } = res;
  // Soft longitudinal + transverse volumetric falloff (y=0 tip near lamp, y=256 far fade)
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0.00, "rgba(255,246,226,0.0)");
  g.addColorStop(0.06, "rgba(255,248,232,0.88)");
  g.addColorStop(0.32, "rgba(240,248,255,0.42)");
  g.addColorStop(0.72, "rgba(220,238,255,0.12)");
  g.addColorStop(1.00, "rgba(200,225,255,0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 256);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  _beamTexCache = tex;
  return _beamTexCache;
}

let _radialGlowTexCache = null;
/** Cached 128×128 smooth circular radial glow texture fading to exact zero alpha by radius 0.88. */
function getRadialGlowTexture() {
  if (_radialGlowTexCache !== null) return _radialGlowTexCache;
  const res = makeCanvas(128, 128);
  if (!res) return null;
  const { cv, ctx } = res;
  ctx.clearRect(0, 0, 128, 128);
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64 * 0.88);
  g.addColorStop(0.00, "rgba(255,255,255,1.0)");
  g.addColorStop(0.20, "rgba(255,255,255,0.78)");
  g.addColorStop(0.45, "rgba(255,244,234,0.36)");
  g.addColorStop(0.72, "rgba(255,220,200,0.09)");
  g.addColorStop(0.90, "rgba(255,180,150,0.015)");
  g.addColorStop(1.00, "rgba(0,0,0,0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  _radialGlowTexCache = tex;
  return _radialGlowTexCache;
}

let _rearBounceTexCache = null;
/** Cached 128×128 asymmetric elongated rear-bounce canvas texture peaking near leading edge
 *  (v = 0.85..0.95 directly beneath diffuser/endplate brake strips) with inverse-square
 *  exponential rearward falloff (v -> 0) and soft Gaussian lateral taper (zero detached disc). */
function getRearBounceTexture() {
  if (_rearBounceTexCache !== null) return _rearBounceTexCache;
  const S = 128;
  const res = makeCanvas(S, S);
  if (!res) return null;
  const { cv, ctx } = res;
  const img = ctx.createImageData(S, S);
  const d = img.data;
  const smoothstep = (e0, e1, x) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  const vPeak = 0.89;
  for (let py = 0; py < S; py++) {
    // Canvas row py=0 maps to UV v=1.0 (CanvasTexture flipY=true default)
    const v = 1 - (py + 0.5) / S;
    const dRear = Math.max(0, (vPeak - v) / vPeak);
    const longVal = v > vPeak
      ? smoothstep(1.0, vPeak, v)
      : (1 / (1 + 5.0 * dRear * dRear)) * Math.exp(-1.85 * dRear) * smoothstep(0.0, 0.14, v);
    const sigma = 0.42 + 0.15 * dRear;
    const lobeDecay = 1 - 0.65 * dRear;
    for (let px = 0; px < S; px++) {
      const u = (px + 0.5) / S;
      const dx = (u - 0.5) * 2;
      const absDx = Math.abs(dx);
      const centerGauss = Math.exp(-(dx * dx) / (2 * sigma * sigma));
      const lobeL = Math.exp(-((dx + 0.56) * (dx + 0.56)) / 0.048);
      const lobeR = Math.exp(-((dx - 0.56) * (dx - 0.56)) / 0.048);
      const latVal = (centerGauss * 0.88 + 0.24 * (lobeL + lobeR) * lobeDecay) * smoothstep(1.0, 0.78, absDx);
      const edgeZero = (v >= 0.992 || v <= 0.008 || absDx >= 0.985) ? 0 : 1;
      const alpha = Math.max(0, Math.min(1, longVal * latVal * edgeZero));
      const idx = (py * S + px) * 4;
      d[idx] = 255;
      d[idx + 1] = Math.round(236 + 16 * (1 - dRear));
      d[idx + 2] = Math.round(228 + 18 * (1 - dRear));
      d[idx + 3] = Math.round(alpha * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  _rearBounceTexCache = tex;
  return _rearBounceTexCache;
}

let _contactShadowTexCache = null;
/** Cached 128×256 baked soft underbody + 4-tire-patch contact-AO shadow card texture.
 *  Mapped onto a 2.90 m × 5.60 m ground plane centered at (0, -0.286, 0.06) in car-local space. */
function getUnderbodyContactShadowTexture() {
  if (_contactShadowTexCache !== null) return _contactShadowTexCache;
  const W = 128;
  const H = 256;
  const res = makeCanvas(W, H);
  if (!res) return null;
  const { cv, ctx } = res;
  const img = ctx.createImageData(W, H);
  const d = img.data;
  const CARD_W = 2.90;
  const CARD_L = 5.60;
  const CARD_Z = 0.06;
  const smoothstep = (e0, e1, x) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  for (let py = 0; py < H; py++) {
    // Canvas row py=0 maps to UV v=1 -> PlaneGeometry y=+H/2 -> rotated -PI/2 around X gives z = CARD_Z - H/2 (rear)
    const v = 1 - (py + 0.5) / H;
    const wz = CARD_Z - (v - 0.5) * CARD_L;
    const edgeV = smoothstep(0.0, 0.09, v) * smoothstep(1.0, 0.91, v);
    for (let px = 0; px < W; px++) {
      const u = (px + 0.5) / W;
      const wx = (u - 0.5) * CARD_W;
      const absX = Math.abs(wx);
      const edgeU = smoothstep(0.0, 0.09, u) * smoothstep(1.0, 0.91, u);
      const edgeFade = edgeU * edgeV;

      // 1. Sculpted Venturi floor & sidepod underbody core shadow (widest at sidepods, tapering cleanly to nose & diffuser)
      const bodyHalfW = wz > 0.65
        ? Math.max(0.24, 0.72 - (wz - 0.65) * 0.42)
        : wz < -1.15
          ? Math.max(0.46, 0.72 - (-1.15 - wz) * 0.24)
          : 0.72;
      const bodyDz = wz < -0.15 ? (-0.15 - wz) / 1.82 : (wz + 0.15) / 1.88;
      const bodyRx = absX / bodyHalfW;
      const bodyDist2 = bodyRx * bodyRx * 0.92 + bodyDz * bodyDz * 0.88;
      const underCore = Math.exp(-bodyDist2 * 2.15) * 0.80;
      const underSoft = Math.exp(-bodyDist2 * 0.82) * 0.26;

      // 2. Low-slung front wing ground-effect shadow (z ≈ +2.02, ±0.92 m)
      const fwDx = absX / 0.92;
      const fwDz = (wz - 2.02) / 0.34;
      const fwAO = Math.exp(-(fwDx * fwDx * 1.45 + fwDz * fwDz * 1.90)) * 0.52;

      // 3. Rear diffuser & beam-wing underbody shadow (z ≈ -1.92, ±0.66 m)
      const rwDx = absX / 0.68;
      const rwDz = (wz + 1.92) / 0.38;
      const rwAO = Math.exp(-(rwDx * rwDx * 1.35 + rwDz * rwDz * 1.65)) * 0.46;

      // 4. Crisp 4-wheel tire contact patches + soft wheel-well ambient penumbras (FR/FL at ±0.84,+1.30; RR/RL at ±0.84,-1.30)
      const fDx = absX - 0.84;
      const fDz = wz - 1.30;
      const fCore = Math.exp(-((fDx * fDx) / (0.16 * 0.16) + (fDz * fDz) / (0.23 * 0.23)) * 1.35) * 0.92;
      const fSoft = Math.exp(-((fDx * fDx) / (0.31 * 0.31) + (fDz * fDz) / (0.44 * 0.44))) * 0.34;

      const rDx = absX - 0.84;
      const rDz = wz + 1.30;
      const rCore = Math.exp(-((rDx * rDx) / (0.20 * 0.20) + (rDz * rDz) / (0.25 * 0.25)) * 1.35) * 0.94;
      const rSoft = Math.exp(-((rDx * rDx) / (0.36 * 0.36) + (rDz * rDz) / (0.48 * 0.48))) * 0.38;

      // Smooth probabilistic occlusion union: 1 - prod(1 - a_i) keeps dense tire cores crisp without harsh clipping seams
      const occ = 1 - (1 - underCore) * (1 - underSoft) * (1 - fwAO) * (1 - rwAO)
        * (1 - fCore) * (1 - fSoft) * (1 - rCore) * (1 - rSoft);
      const alpha = Math.max(0, Math.min(0.96, occ * edgeFade));
      const idx = (py * W + px) * 4;
      d[idx] = 255;
      d[idx + 1] = 255;
      d[idx + 2] = 255;
      d[idx + 3] = Math.round(alpha * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  _contactShadowTexCache = tex;
  return _contactShadowTexCache;
}

let _flameTexCache = null;
function getFlameTexture() {
  if (_flameTexCache !== null) return _flameTexCache;
  const res = makeCanvas(128, 256);
  if (!res) return null;
  const { cv, ctx } = res;
  // Incandescent blue-white core transitioning to fiery amber-orange exhaust shock diamonds
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0.00, "rgba(255,255,255,0.0)");
  g.addColorStop(0.08, "rgba(210,248,255,1.0)");
  g.addColorStop(0.28, "rgba(95,195,255,0.92)");
  g.addColorStop(0.54, "rgba(255,142,36,0.82)");
  g.addColorStop(0.82, "rgba(255,64,14,0.34)");
  g.addColorStop(1.00, "rgba(255,32,0,0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 256);
  // Subtle supersonic Mach shock-diamond bright bands
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.fillRect(0, 42, 128, 12);
  ctx.fillRect(0, 88, 128, 10);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  _flameTexCache = tex;
  return _flameTexCache;
}

let _windscreenCrackTexCache = null;
/** Pre-baked 1024×192 aspect-corrected polycarbonate spiderweb crack-network texture (cached once at boot). */
function getWindscreenCrackTexture() {
  if (_windscreenCrackTexCache !== null) return _windscreenCrackTexCache;
  const W = 1024;
  const H = 192;
  const res = makeCanvas(W, H);
  if (!res) return null;
  const { cv, ctx } = res;
  const rng = mulberry32(0x5743524b);
  ctx.clearRect(0, 0, W, H);

  // Exact horizontal UV aspect compensation (5.333:1 canvas / 8.0:1 3D curved aero-screen
  // surface aspect -> 0.66) so polycarbonate shatter starbursts render 100% circular in 3D.
  const X_ASPECT = 0.66;

  // Three-pass polycarbonate fracture stroke: dark refractive shadow + ice-blue halo + crisp white core
  const strokePolyline = (pts, haloW, coreW, alpha) => {
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    ctx.strokeStyle = `rgba(15,24,36,${(alpha * 0.48).toFixed(3)})`;
    ctx.lineWidth = haloW + 1.4;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
    ctx.stroke();

    ctx.strokeStyle = `rgba(198,232,255,${(alpha * 0.44).toFixed(3)})`;
    ctx.lineWidth = haloW;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
    ctx.stroke();

    ctx.strokeStyle = `rgba(255,255,255,${alpha.toFixed(3)})`;
    ctx.lineWidth = coreW;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
    ctx.stroke();
  };

  const drawStarburst = (cx, cy, maxR, rayCount, rings) => {
    // Aspect-compensated frosted crazed polycarbonate impact bullseye
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(X_ASPECT, 1.0);
    const frost = ctx.createRadialGradient(0, 0, 1, 0, 0, maxR * 0.24);
    frost.addColorStop(0.0, "rgba(255,255,255,0.82)");
    frost.addColorStop(0.35, "rgba(218,238,255,0.36)");
    frost.addColorStop(1.0, "rgba(200,228,255,0.0)");
    ctx.fillStyle = frost;
    ctx.beginPath();
    ctx.arc(0, 0, maxR * 0.24, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Generate radial fracture ray angles + segmented crooked paths
    const rayAngles = [];
    for (let r = 0; r < rayCount; r++) {
      rayAngles.push((r / rayCount) * Math.PI * 2 + (rng() - 0.5) * (Math.PI * 1.1 / rayCount));
    }
    rayAngles.sort((a, b) => a - b);

    const rayPts = [];
    for (let r = 0; r < rayCount; r++) {
      const baseAng = rayAngles[r];
      const len = maxR * (0.50 + rng() * 0.50);
      const segs = 5;
      const pts = [{ x: cx, y: cy }];
      let ang = baseAng;
      for (let s = 1; s <= segs; s++) {
        const frac = s / segs;
        ang += (rng() - 0.5) * 0.19;
        const rad = len * frac;
        pts.push({
          x: cx + Math.cos(ang) * rad * X_ASPECT,
          y: cy + Math.sin(ang) * rad,
        });
      }
      rayPts.push(pts);
    }

    for (let r = 0; r < rayCount; r++) {
      const pts = rayPts[r];
      strokePolyline(pts, 2.1, 1.0, 0.96);
      // Secondary micro-fork off mid-ray
      if (rng() > 0.32) {
        const pMid = pts[2];
        const forkAng = rayAngles[r] + (rng() > 0.5 ? 1 : -1) * (0.28 + rng() * 0.34);
        const fLen = maxR * (0.20 + rng() * 0.24);
        strokePolyline([
          pMid,
          { x: pMid.x + Math.cos(forkAng) * fLen * 0.52 * X_ASPECT, y: pMid.y + Math.sin(forkAng) * fLen * 0.52 },
          { x: pMid.x + Math.cos(forkAng + 0.14) * fLen * X_ASPECT, y: pMid.y + Math.sin(forkAng + 0.14) * fLen },
        ], 1.4, 0.65, 0.80);
      }
    }

    // Irregular concentric polycarbonate spiderweb stress rings bridging adjacent rays
    for (let ring = 1; ring <= rings; ring++) {
      const segIdx = Math.min(4, ring);
      const alpha = Math.max(0.48, 0.94 - ring * 0.11);
      for (let r = 0; r < rayCount; r++) {
        if (ring > 2 && rng() < 0.22) continue;
        const a = rayPts[r][segIdx];
        const b = rayPts[(r + 1) % rayCount][segIdx];
        const mx = (a.x + b.x) * 0.5 + (rng() - 0.5) * 2.4 * X_ASPECT;
        const my = (a.y + b.y) * 0.5 + (rng() - 0.5) * 2.6;
        strokePolyline([a, { x: mx, y: my }, b], 1.6, 0.72, alpha);
      }
    }

    // Micro-crazing hairline stress splinters around the shatter core
    for (let c = 0; c < 14; c++) {
      const a0 = rng() * Math.PI * 2;
      const r0 = maxR * (0.06 + rng() * 0.28);
      const len = 7 + rng() * 18;
      const sx = cx + Math.cos(a0) * r0 * X_ASPECT;
      const sy = cy + Math.sin(a0) * r0;
      const a1 = a0 + (rng() - 0.5) * 1.4;
      strokePolyline(
        [{ x: sx, y: sy }, { x: sx + Math.cos(a1) * len * X_ASPECT, y: sy + Math.sin(a1) * len }],
        1.1, 0.5, 0.62,
      );
    }
  };

  // Lifted circular polycarbonate impact starbursts in upper driver windscreen sightline
  drawStarburst(415, 82, 86, 20, 4);
  drawStarburst(635, 86, 72, 14, 3);

  // Two delicate long diagonal stress-crack fissures bridging outward from the primary starburst
  // across the curved polycarbonate aero screen (with tapered hairline branches).
  const fissureRight = [
    { x: 415, y: 82 },
    { x: 472, y: 69 },
    { x: 536, y: 64 },
    { x: 592, y: 74 },
    { x: 635, y: 86 },
  ];
  strokePolyline(fissureRight, 1.55, 0.72, 0.84);
  strokePolyline([
    { x: 635, y: 86 },
    { x: 704, y: 66 },
    { x: 768, y: 44 },
    { x: 828, y: 24 },
  ], 1.15, 0.52, 0.66);
  strokePolyline([
    { x: 536, y: 64 },
    { x: 572, y: 40 },
    { x: 612, y: 22 },
  ], 1.0, 0.46, 0.56);

  const fissureLeft = [
    { x: 415, y: 82 },
    { x: 354, y: 98 },
    { x: 292, y: 118 },
    { x: 232, y: 135 },
    { x: 170, y: 154 },
    { x: 116, y: 170 },
  ];
  strokePolyline(fissureLeft, 1.5, 0.68, 0.82);
  strokePolyline([
    { x: 292, y: 118 },
    { x: 248, y: 96 },
    { x: 204, y: 78 },
  ], 1.0, 0.45, 0.58);

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.userData = {
    xAspect: X_ASPECT,
    starbursts: [
      { cx: 415, cy: 82, maxR: 86 },
      { cx: 635, cy: 86, maxR: 72 },
    ],
    fissures: 2,
  };
  _windscreenCrackTexCache = tex;
  return _windscreenCrackTexCache;
}

// ---------------------------------------------------------------------------
// Smooth Spline-Lofting & Airfoil Geometry Engine (NO BOXY PRISMS!)
// ---------------------------------------------------------------------------

/** Smoothly subdivide loft stations via Catmull-Rom interpolation along Z. */
function subdivideStations(ctrl, stepsPerSeg = 2) {
  if (ctrl.length < 2 || stepsPerSeg <= 1) return ctrl;
  const keys = ["z", "cx", "cy", "rx", "ryTop", "ryBot", "nTop", "nBot", "pinch", "skewX"];
  const defaults = { cx: 0, cy: 0, nTop: 2.4, nBot: 3.0, pinch: 0, skewX: 0 };
  const val = (st, k) => (st[k] !== undefined ? st[k] : defaults[k] ?? 0);
  const catmull = (p0, p1, p2, p3, t) => {
    const t2 = t * t;
    const t3 = t2 * t;
    return 0.5 * (
      (2 * p1) +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3
    );
  };
  const out = [];
  const last = ctrl.length - 1;
  for (let i = 0; i < last; i++) {
    const s0 = ctrl[Math.max(0, i - 1)];
    const s1 = ctrl[i];
    const s2 = ctrl[i + 1];
    const s3 = ctrl[Math.min(last, i + 2)];
    for (let s = 0; s < stepsPerSeg; s++) {
      const t = s / stepsPerSeg;
      const st = {};
      for (const k of keys) {
        let v = catmull(val(s0, k), val(s1, k), val(s2, k), val(s3, k), t);
        if (k === "rx" || k === "ryTop" || k === "ryBot") v = Math.max(0.004, v);
        if (k === "nTop" || k === "nBot") v = Math.max(1.15, Math.min(6.0, v));
        st[k] = v;
      }
      out.push(st);
    }
  }
  out.push(ctrl[last]);
  return out;
}

/**
 * Loft a smooth organic multi-station superellipse/teardrop surface along Z.
 * Produces seamless stitched vertex normals, arc-length V UVs, guaranteed
 * outward triangle winding, and optional rounded front/back endcaps.
 */
function buildLoftedSurface(stations, radialSegs = 24, closedEnds = true) {
  const nS = stations.length;
  const cols = radialSegs + 1;
  const zSpan = Math.abs(stations[nS - 1].z - stations[0].z) || 1;
  const descendingZ = stations[nS - 1].z < stations[0].z;

  // Arc-length normalized longitudinal V coordinate
  const vCoords = new Float32Array(nS);
  let accLen = 0;
  for (let i = 1; i < nS; i++) {
    const a = stations[i - 1];
    const b = stations[i];
    accLen += Math.hypot((b.cx ?? 0) - (a.cx ?? 0), (b.cy ?? 0) - (a.cy ?? 0), b.z - a.z);
    vCoords[i] = accLen;
  }
  const totalLen = accLen || zSpan;
  for (let i = 0; i < nS; i++) vCoords[i] /= totalLen;

  const positions = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i < nS; i++) {
    const st = stations[i];
    const cx = st.cx ?? 0;
    const cy = st.cy ?? 0;
    const rx = Math.max(0.002, st.rx);
    const ryTop = Math.max(0.002, st.ryTop);
    const ryBot = Math.max(0.002, st.ryBot);
    const nTop = st.nTop ?? 2.4;
    const nBot = st.nBot ?? 3.0;
    const pinch = st.pinch ?? 0;
    const skewX = st.skewX ?? 0;
    const v = st.v !== undefined ? st.v : vCoords[i];

    for (let j = 0; j <= radialSegs; j++) {
      // Seam placed cleanly at bottom center (theta = -PI/2)
      const u = j / radialSegs;
      const theta = -Math.PI * 0.5 + u * Math.PI * 2;
      const ca = Math.cos(theta);
      const sa = Math.sin(theta);
      const isTop = sa >= 0;
      const exp = 2 / (isTop ? nTop : nBot);
      const yOff = isTop
        ? ryTop * Math.pow(sa, exp)
        : -ryBot * Math.pow(-sa, exp);
      const pinchScale = isTop ? (1 - pinch * Math.pow(sa, 1.35)) : 1;
      const hNorm = yOff / Math.max(0.01, ryTop + ryBot);
      const xOff = Math.sign(ca) * rx * pinchScale * Math.pow(Math.abs(ca), exp) + skewX * hNorm;
      positions.push(cx + xOff, cy + yOff, st.z);
      uvs.push(u, v);
    }
  }

  for (let i = 0; i < nS - 1; i++) {
    const rowA = i * cols;
    const rowB = (i + 1) * cols;
    for (let j = 0; j < radialSegs; j++) {
      const a = rowA + j;
      const b = rowB + j;
      const c = rowB + j + 1;
      const d = rowA + j + 1;
      if (descendingZ) {
        indices.push(a, b, c, a, c, d);
      } else {
        indices.push(a, c, b, a, d, c);
      }
    }
  }

  const closeFront = typeof closedEnds === "boolean" ? closedEnds : !!closedEnds.front;
  const closeBack = typeof closedEnds === "boolean" ? closedEnds : !!closedEnds.back;

  if (closeFront) {
    const st = stations[0];
    const dz = descendingZ ? 0.012 : -0.012;
    const cIdx = positions.length / 3;
    positions.push(st.cx ?? 0, (st.cy ?? 0) + (st.ryTop - st.ryBot) * 0.15, st.z + dz);
    uvs.push(0.5, 0.0);
    for (let j = 0; j < radialSegs; j++) {
      if (descendingZ) indices.push(cIdx, j, j + 1);
      else indices.push(cIdx, j + 1, j);
    }
  }
  if (closeBack) {
    const st = stations[nS - 1];
    const dz = descendingZ ? -0.012 : 0.012;
    const cIdx = positions.length / 3;
    const base = (nS - 1) * cols;
    positions.push(st.cx ?? 0, (st.cy ?? 0) + (st.ryTop - st.ryBot) * 0.15, st.z + dz);
    uvs.push(0.5, 1.0);
    for (let j = 0; j < radialSegs; j++) {
      if (descendingZ) indices.push(cIdx, base + j + 1, base + j);
      else indices.push(cIdx, base + j, base + j + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  // Weld seam normals at j = 0 and j = radialSegs for mirror-smooth clearcoat sheen
  const norm = geo.attributes.normal;
  for (let i = 0; i < nS; i++) {
    const i0 = i * cols;
    const i1 = i * cols + radialSegs;
    const nx = norm.getX(i0) + norm.getX(i1);
    const ny = norm.getY(i0) + norm.getY(i1);
    const nz = norm.getZ(i0) + norm.getZ(i1);
    const len = Math.hypot(nx, ny, nz) || 1;
    norm.setXYZ(i0, nx / len, ny / len, nz / len);
    norm.setXYZ(i1, nx / len, ny / len, nz / len);
  }
  norm.needsUpdate = true;
  return geo;
}

/**
 * Build a genuine cambered NACA-style racing airfoil wing lofted along X.
 * Supports gull-wing center spoon dip, swept tips, dihedral, and spanwise twist.
 */
function buildAirfoilWing({
  span = 1.6,
  chord = 0.36,
  tipChord = null,
  thickness = 0.036,
  camber = -0.025, // negative = downforce inverted racing airfoil (arched bottom!)
  aoa = 0.12,      // positive pitches nose down (downforce on front/rear)
  sweep = 0.0,     // rearward sweep at tips (-Z)
  dihedral = 0.0,
  centerDrop = 0.0, // Front-wing central spoon dip
  twist = 0.0,
  spanSegs = 20,
  chordSegs = 16,
}) {
  const cTip = tipChord ?? chord;
  const cols = chordSegs + 1;
  const positions = [];
  const uvs = [];
  const indices = [];

  // Closed airfoil profile parameter t in [0..1]: 0=TE -> 0.5=LE -> 1=TE
  const profilePoint = (t, localChord) => {
    const phi = t * Math.PI * 2;
    const xc = 0.5 * (1 + Math.cos(phi)); // 1 at TE -> 0 at LE -> 1 at TE
    const upper = t <= 0.5;
    // NACA symmetric thickness distribution
    const halfT = (thickness / Math.max(0.05, chord)) * 5.0 * (
      0.2969 * Math.sqrt(Math.max(0, xc)) -
      0.1260 * xc -
      0.3516 * xc * xc +
      0.2843 * xc * xc * xc -
      0.1015 * xc * xc * xc * xc
    );
    const yc = camber * 4 * xc * (1 - xc);
    const y = (yc + (upper ? halfT : -halfT)) * localChord;
    const z = (0.5 - xc) * localChord; // +Z leading edge, -Z trailing edge
    return [y, z];
  };

  for (let i = 0; i <= spanSegs; i++) {
    const s = i / spanSegs; // 0..1 across span
    const uSpan = s * 2 - 1; // -1..+1
    const absU = Math.abs(uSpan);
    const x = uSpan * (span * 0.5);
    const localChord = chord + (cTip - chord) * (absU * absU);
    const localAoa = aoa + twist * absU;
    const cosA = Math.cos(localAoa);
    const sinA = Math.sin(localAoa);
    const yOffset = dihedral * absU * absU - centerDrop * Math.exp(-Math.pow(absU * 2.8, 2));
    const zOffset = -sweep * absU * absU;

    for (let j = 0; j <= chordSegs; j++) {
      const t = j / chordSegs;
      const [py, pz] = profilePoint(t, localChord);
      // Pitch around X: positive aoa drops leading edge (+Z) downward for downforce
      const ry = py * cosA - pz * sinA + yOffset;
      const rz = py * sinA + pz * cosA + zOffset;
      positions.push(x, ry, rz);
      uvs.push(s, t);
    }
  }

  for (let i = 0; i < spanSegs; i++) {
    const rA = i * cols;
    const rB = (i + 1) * cols;
    for (let j = 0; j < chordSegs; j++) {
      const a = rA + j;
      const b = rB + j;
      const c = rB + j + 1;
      const d = rA + j + 1;
      indices.push(a, c, b, a, d, c);
    }
  }

  // Close left & right airfoil wingtips
  for (const end of [0, spanSegs]) {
    const base = end * cols;
    let cy = 0;
    let cz = 0;
    for (let j = 0; j < chordSegs; j++) {
      cy += positions[(base + j) * 3 + 1];
      cz += positions[(base + j) * 3 + 2];
    }
    cy /= chordSegs;
    cz /= chordSegs;
    const cIdx = positions.length / 3;
    positions.push(positions[base * 3], cy, cz);
    uvs.push(end === 0 ? 0 : 1, 0.5);
    for (let j = 0; j < chordSegs; j++) {
      if (end === 0) indices.push(cIdx, base + j + 1, base + j);
      else indices.push(cIdx, base + j, base + j + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Smoothly beveled extruded 2D aero plate (centered on Z=0 before caller rotates/places). */
function buildExtrudedAero(pts2D, depth, bevelSize = 0.005, bevelSegs = 2) {
  const shape = new THREE.Shape();
  shape.moveTo(pts2D[0][0], pts2D[0][1]);
  for (let i = 1; i < pts2D.length; i++) {
    shape.lineTo(pts2D[i][0], pts2D[i][1]);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.004, depth),
    bevelEnabled: bevelSize > 0,
    bevelThickness: bevelSize,
    bevelSize,
    bevelSegments: bevelSegs,
    curveSegments: 8,
  });
  geo.translate(0, 0, -depth * 0.5);
  geo.computeVertexNormals();
  return geo;
}

// Shared module-level vertex-color material pool for static AI rival trim (all 5 rivals share 2 compiled programs!)
const _rivalVcMatCache = new Map();

/** Merge an array of BufferGeometries (pos/normal/uv, plus optional vertex color) into 1 draw call. */
function buildMergedGeometry(geos) {
  let totalVerts = 0;
  let totalIdx = 0;
  let hasColor = false;
  for (const geom of geos) {
    if (!geom.attributes.normal) geom.computeVertexNormals();
    if (geom.attributes.color) hasColor = true;
    const vc = geom.attributes.position.count;
    const ic = geom.index ? geom.index.count : vc;
    totalVerts += vc;
    totalIdx += ic;
  }

  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const col = hasColor ? new Float32Array(totalVerts * 3) : null;
  const idx = totalVerts < 65536 ? new Uint16Array(totalIdx) : new Uint32Array(totalIdx);

  let vOff = 0;
  let iOff = 0;
  for (const g of geos) {
    const pAttr = g.attributes.position;
    const nAttr = g.attributes.normal;
    const uAttr = g.attributes.uv;
    const cAttr = g.attributes.color;
    const vc = pAttr.count;
    pos.set(pAttr.array, vOff * 3);
    norm.set(nAttr.array, vOff * 3);
    if (uAttr) uv.set(uAttr.array, vOff * 2);
    if (col) {
      if (cAttr && cAttr.itemSize >= 3) {
        if (cAttr.itemSize === 3) {
          col.set(cAttr.array, vOff * 3);
        } else {
          for (let k = 0; k < vc; k++) {
            col[(vOff + k) * 3] = cAttr.getX(k);
            col[(vOff + k) * 3 + 1] = cAttr.getY(k);
            col[(vOff + k) * 3 + 2] = cAttr.getZ(k);
          }
        }
      } else {
        col.fill(1.0, vOff * 3, (vOff + vc) * 3);
      }
    }
    if (g.index) {
      const src = g.index.array;
      for (let k = 0; k < src.length; k++) idx[iOff + k] = src[k] + vOff;
      iOff += src.length;
    } else {
      for (let k = 0; k < vc; k++) idx[iOff + k] = k + vOff;
      iOff += vc;
    }
    vOff += vc;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(norm, 3));
  out.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  if (col) out.setAttribute("color", new THREE.BufferAttribute(col, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

/**
 * Construct a right-handed orthonormal Matrix4 placing a cockpit console or plaque
 * at `origin` with local +Z facing `normalDir` (toward driver eye) and local +X
 * aligned to screen-right (`rightDir`), guaranteeing non-mirrored upright text.
 */
function makeCockpitFrame(origin, normalDir, rightDir) {
  const zAxis = normalDir.clone().normalize();
  const xAxis = rightDir.clone().addScaledVector(zAxis, -rightDir.dot(zAxis));
  if (xAxis.lengthSq() < 1e-6) xAxis.set(1, 0, 0);
  xAxis.normalize();
  const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();
  return new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis).setPosition(origin);
}

/**
 * Build a true 3D helical coiled curly-cord TubeGeometry sagging gracefully
 * along a catenary spine between two cockpit anchor points.
 */
function buildHelicalTubeGeometry(
  pStart,
  pEnd,
  droopY = -0.034,
  sideBowX = 0.012,
  turns = 7.5,
  coilRadius = 0.0085,
  tubeRadius = 0.0026,
  tubularSegs = 112,
  radialSegs = 6,
) {
  const samples = Math.max(48, Math.round(turns * 14));
  const spinePts = [];
  const tmpP = new THREE.Vector3();
  const tmpT = new THREE.Vector3();
  const upRef = new THREE.Vector3(0, 1, 0);
  const nVec = new THREE.Vector3();
  const bVec = new THREE.Vector3();
  const spine = new THREE.CatmullRomCurve3([
    pStart.clone(),
    new THREE.Vector3(
      (pStart.x + pEnd.x) * 0.5 + sideBowX,
      (pStart.y + pEnd.y) * 0.5 + droopY,
      (pStart.z + pEnd.z) * 0.5,
    ),
    pEnd.clone(),
  ]);
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    spine.getPoint(t, tmpP);
    spine.getTangent(t, tmpT).normalize();
    if (Math.abs(tmpT.y) > 0.92) upRef.set(1, 0, 0);
    else upRef.set(0, 1, 0);
    nVec.crossVectors(tmpT, upRef).normalize();
    bVec.crossVectors(tmpT, nVec).normalize();
    const fadeIn = Math.min(1, t / 0.14);
    const fadeOut = Math.min(1, (1 - t) / 0.14);
    const env = fadeIn * fadeIn * (3 - 2 * fadeIn) * fadeOut * fadeOut * (3 - 2 * fadeOut);
    const ang = t * turns * Math.PI * 2;
    const r = coilRadius * env;
    spinePts.push(new THREE.Vector3(
      tmpP.x + (nVec.x * Math.cos(ang) + bVec.x * Math.sin(ang)) * r,
      tmpP.y + (nVec.y * Math.cos(ang) + bVec.y * Math.sin(ang)) * r,
      tmpP.z + (nVec.z * Math.cos(ang) + bVec.z * Math.sin(ang)) * r,
    ));
  }
  const helixCurve = new THREE.CatmullRomCurve3(spinePts);
  return new THREE.TubeGeometry(helixCurve, tubularSegs, tubeRadius, radialSegs, false);
}

// Bake only rigid siblings in the same local frame. A common material lets
// each batch participate in the colour, shadow and reflection passes once.
// Named pieces (Blender parts, live mirror faces, halo post) retain their
// identity and independent visibility. Never weld seams: coincident vertices
// can carry different UVs, normals and crumple bindings.
function batchRigidParts(parent, bakeAll = false) {
  const batches = new Map();
  for (const part of parent.children) {
    if (!part.isMesh || part.isInstancedMesh || part.children.length) continue;
    if (part.name || part.material.transparent || Array.isArray(part.material)) {
      if (bakeAll) bake(part);
      continue;
    }
    const material = part.material;
    if (!batches.has(material)) batches.set(material, []);
    batches.get(material).push(part);
  }
  for (const parts of batches.values()) {
    if (parts.length === 1) {
      if (bakeAll) bake(parts[0]);
      continue;
    }
    const merged = buildMergedGeometry(parts.map(bake));
    parts[0].geometry = merged;
    parent.remove(...parts.slice(1));
  }

  function bake(mesh) {
    // Clone before applying a local transform. Shared left/right originals
    // must be read in their pristine frame, even with asymmetrical offsets.
    mesh.updateMatrix();
    mesh.geometry = mesh.geometry.clone().applyMatrix4(mesh.matrix);
    mesh.position.set(0,0,0);
    mesh.rotation.set(0,0,0);
    mesh.scale.set(1,1,1);
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    return mesh.geometry;
  }
}

// ---------------------------------------------------------------------------
// High-Fidelity Racing Wheel: Beveled Slick + 10-Spoke Forged Y-Rim + Glowing Rotor
// ---------------------------------------------------------------------------

/** Build a custom X-axis-revolved racing slick tire (r = 0.33 m; SF23 staggered 0.29 m front / 0.365 m rear)
 *  with 2 material groups: 0 = scrubbed slick tread, 1 = polar-UV sidewalls. */
function buildSlickTireGeometry(radialSegs = 36, widthScale = 1.0) {
  // Profile: [axialX, radius, isSidewall] from left rim bead -> left sidewall -> tread -> right sidewall -> right bead
  const baseProf = [
    [-0.144, 0.208, 1],
    [-0.150, 0.236, 1],
    [-0.156, 0.268, 1],
    [-0.154, 0.296, 1],
    [-0.146, 0.316, 1],
    [-0.132, 0.326, 0],
    [-0.105, 0.330, 0],
    [-0.052, 0.331, 0],
    [0.000, 0.3315, 0],
    [0.052, 0.331, 0],
    [0.105, 0.330, 0],
    [0.132, 0.326, 0],
    [0.146, 0.316, 1],
    [0.154, 0.296, 1],
    [0.156, 0.268, 1],
    [0.150, 0.236, 1],
    [0.144, 0.208, 1],
  ];
  const prof = baseProf.map(([x, r, s]) => [x * widthScale, r, s]);

  // Build separate ring strips per material group so UVs don't bleed across tread/sidewall border
  const positions = [];
  const uvs = [];
  const indicesTread = [];
  const indicesSide = [];
  const cols = radialSegs + 1;

  // Split the UV islands at equal shoulder radii on both sides. Compute
  // normals from the unbroken meridian so highlights cross those seams.
  const rings = [], normals = [];
  for (let i = 0; i < prof.length; i++) {
    const [x,r,side] = prof[i];
    const a = prof[Math.max(0,i-1)], b = prof[Math.min(i+1,prof.length-1)];
    const nx = a[1] - b[1], nr = b[0] - a[0];
    const len = Math.hypot(nx, nr);
    if (!side && prof[i-1][2]) rings.push({ x,r,side:1,nx:nx/len,nr:nr/len,breakAfter:true });
    const split = !side && prof[i+1][2];
    rings.push({ x,r,side,nx:nx/len,nr:nr/len,breakAfter:split });
    if (split) rings.push({ x,r,side:1,nx:nx/len,nr:nr/len });
  }

  for (const { x, r, side, nx, nr } of rings) {
    for (let j = 0; j <= radialSegs; j++) {
      const u = j / radialSegs;
      const a = u * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      positions.push(x, ca * r, sa * r);
      normals.push(nx, ca * nr, sa * nr);
      if (side) {
        const rNorm = (r / 0.331) * 0.495;
        uvs.push(0.5 + Math.sign(x) * ca * rNorm, 0.5 + sa * rNorm);
      } else {
        uvs.push(u * 2, 0.5 + x / (0.264 * widthScale));
      }
    }
  }

  for (let i = 0; i < rings.length - 1; i++) {
    if (rings[i].breakAfter) continue;
    const isSide = rings[i].side === 1 && rings[i + 1].side === 1;
    const target = isSide ? indicesSide : indicesTread;
    const rA = i * cols;
    const rB = (i + 1) * cols;
    for (let j = 0; j < radialSegs; j++) {
      const a = rA + j;
      const b = rB + j;
      const c = rB + j + 1;
      const d = rA + j + 1;
      target.push(a, c, b, a, d, c);
    }
  }

  const allIdx = new Uint32Array(indicesTread.length + indicesSide.length);
  allIdx.set(indicesTread, 0);
  allIdx.set(indicesSide, indicesTread.length);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(allIdx, 1));
  geo.addGroup(0, indicesTread.length, 0);
  geo.addGroup(indicesTread.length, indicesSide.length, 1);
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  return geo;
}

/** Build a single razor-straight CNC-chamfered forged spoke prism from p0 -> p1. */
function buildBeveledSpoke(p0, p1, halfW0, halfW1, depth0, depth1, sideSign) {
  const dir = new THREE.Vector3().subVectors(p1, p0);
  const len = dir.length();
  if (len < 1e-5) return new THREE.BufferGeometry();
  dir.divideScalar(len);
  const outRef = new THREE.Vector3(sideSign, 0, 0);
  const tan = new THREE.Vector3().crossVectors(dir, outRef).normalize();
  const nOut = new THREE.Vector3().crossVectors(tan, dir).normalize();
  // Ensure nOut points axially outward on this wheel face
  if (nOut.x * sideSign < 0) {
    nOut.negate();
    tan.negate();
  }
  const makeRing = (origin, hw, dp) => [
    origin.clone().addScaledVector(nOut, dp * 0.50).addScaledVector(tan, hw * 0.58),
    origin.clone().addScaledVector(nOut, dp * 0.14).addScaledVector(tan, hw * 1.00),
    origin.clone().addScaledVector(nOut, -dp * 0.50).addScaledVector(tan, hw * 0.72),
    origin.clone().addScaledVector(nOut, -dp * 0.50).addScaledVector(tan, -hw * 0.72),
    origin.clone().addScaledVector(nOut, dp * 0.14).addScaledVector(tan, -hw * 1.00),
    origin.clone().addScaledVector(nOut, dp * 0.50).addScaledVector(tan, -hw * 0.58),
  ];
  const r0 = makeRing(p0, halfW0, depth0);
  const r1 = makeRing(p1, halfW1, depth1);
  const pos = [];
  const uvs = [];
  const pushTri = (a, b, c) => {
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    uvs.push(0, 0, 1, 0, 0, 1);
  };
  const mid = new THREE.Vector3().addVectors(p0, p1).multiplyScalar(0.5);
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const fn = new THREE.Vector3();
  const outCheck = new THREE.Vector3();
  const pushQuad = (a, b, c, d, refCenter) => {
    e1.subVectors(b, a);
    e2.subVectors(c, a);
    fn.crossVectors(e1, e2);
    outCheck.copy(a).add(b).add(c).add(d).multiplyScalar(0.25).sub(refCenter);
    if (fn.dot(outCheck) >= 0) {
      pushTri(a, b, c);
      pushTri(a, c, d);
    } else {
      pushTri(a, c, b);
      pushTri(a, d, c);
    }
  };
  for (let i = 0; i < 6; i++) {
    const j = (i + 1) % 6;
    pushQuad(r0[i], r0[j], r1[j], r1[i], mid);
  }
  // Closed root & tip end caps
  for (let i = 1; i < 5; i++) {
    e1.subVectors(r0[i], r0[0]);
    e2.subVectors(r0[i + 1], r0[0]);
    fn.crossVectors(e1, e2);
    if (fn.dot(dir) <= 0) pushTri(r0[0], r0[i], r0[i + 1]);
    else pushTri(r0[0], r0[i + 1], r0[i]);

    e1.subVectors(r1[i], r1[0]);
    e2.subVectors(r1[i + 1], r1[0]);
    fn.crossVectors(e1, e2);
    if (fn.dot(dir) >= 0) pushTri(r1[0], r1[i], r1[i + 1]);
    else pushTri(r1[0], r1[i + 1], r1[i]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/** Build merged symmetric 10-spoke razor-straight beveled CNC forged Y-rim spokes (both wheel faces). */
function buildForgedYSpokesGeometry(dishX = 0.126, hubX = 0.080) {
  const parts = [];
  const midX = hubX + (dishX - hubX) * 0.26;
  for (const side of [-1, 1]) {
    for (let k = 0; k < 5; ++k) {
      const a = (k * 2 * Math.PI) / 5;
      // Short sculpted CNC hub root gusset feeding the Y-split
      const stem = buildBeveledSpoke(
        new THREE.Vector3(side * hubX, 0, 0.052),
        new THREE.Vector3(side * midX, 0, 0.086),
        0.0110, 0.0086, 0.015, 0.0135, side,
      );
      parts.push(stem.rotateX(a));
      // Twin razor-straight beveled diverging forged Y-spokes with wide open brake windows
      for (const bend of [-1, 1]) {
        const arm = buildBeveledSpoke(
          new THREE.Vector3(side * (midX - 0.002), bend * 0.0055, 0.078),
          new THREE.Vector3(side * dishX, bend * 0.0585, 0.190),
          0.0064, 0.0054, 0.0145, 0.0120, side,
        );
        parts.push(arm.rotateX(a));
      }
    }
    // Crisp stepped CNC center-lock hub bowl
    const center = new THREE.LatheGeometry([
      [0.036, 0.000], [0.048, 0.002], [0.060, 0.005], [0.064, 0.010],
      [0.061, 0.022], [0.051, 0.026], [0.043, 0.023], [0.039, 0.016], [0.036, 0.000],
    ].map(([r, x]) => new THREE.Vector2(r, (hubX - 0.018) + x)), 40);
    parts.push(center.rotateZ((-side * Math.PI) / 2));
  }
  return buildMergedGeometry(parts);
}

/** Build double-sided concave brushed-metal radial motion-blur spoke annulus matching exact Y-spoke dish slope. */
function buildSpokeBlurDiscGeometry(dishX = 0.126, hubX = 0.080, radialSegs = 48) {
  const parts = [];
  const rings = [
    [0.054, hubX],
    [0.088, hubX + (dishX - hubX) * 0.25],
    [0.140, hubX + (dishX - hubX) * 0.64],
    [0.191, dishX + 0.002],
  ];
  const cols = radialSegs + 1;
  for (const side of [-1, 1]) {
    const pos = [];
    const uvs = [];
    const idx = [];
    for (let ri = 0; ri < rings.length; ri++) {
      const [r, ax] = rings[ri];
      const rNorm = (r / 0.192) * 0.495;
      for (let j = 0; j <= radialSegs; j++) {
        const a = (j / radialSegs) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        pos.push(side * ax, ca * r, sa * r);
        uvs.push(0.5 + ca * rNorm, 0.5 + sa * rNorm);
      }
    }
    for (let ri = 0; ri < rings.length - 1; ri++) {
      const rA = ri * cols;
      const rB = (ri + 1) * cols;
      for (let j = 0; j < radialSegs; j++) {
        const a = rA + j, b = rB + j, c = rB + j + 1, d = rA + j + 1;
        if (side > 0) idx.push(a, b, c, a, c, d);
        else idx.push(a, c, b, a, d, c);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    parts.push(g);
  }
  return buildMergedGeometry(parts);
}

/** Build double-sided cross-drilled carbon-ceramic brake rotor mesh geometry (centered at x = 0)
 *  with 36 physical recessed perimeter cooling-vane flutes & chamfered outer cheeks (R <= 0.170 m). */
function buildBrakeRotorGeometry() {
  const parts = [];
  const R = 0.170;
  const halfT = 0.0165;

  // +X and -X rotor faces mapped cleanly inside r = 0..240 px (UV radius 0.47) so outer rim stays separate
  for (const s of [-1, 1]) {
    const face = new THREE.CircleGeometry(R - 0.0012, 48);
    const fUv = face.attributes.uv;
    for (let i = 0; i < fUv.count; i++) {
      fUv.setXY(i, 0.5 + (fUv.getX(i) - 0.5) * 0.94, 0.5 + (fUv.getY(i) - 0.5) * 0.94);
    }
    face.rotateY(s > 0 ? Math.PI / 2 : -Math.PI / 2);
    face.translate(s * halfT, 0, 0);
    parts.push(face);
  }
  // Ventilated outer edge rim: 72 radial segments (36 physical recessed perimeter cooling-vane flutes!)
  // + chamfered outer cheeks mapped onto the dedicated radial cooling-vane ring (r = 244..253 px)
  const rim = new THREE.CylinderGeometry(R, R, halfT * 2, 72, 2, true);
  rim.rotateZ(Math.PI / 2);
  const rPos = rim.attributes.position;
  const rUv = rim.attributes.uv;
  for (let i = 0; i < rPos.count; i++) {
    const x = rPos.getX(i), y = rPos.getY(i), z = rPos.getZ(i);
    const ang = Math.atan2(z, y);
    const cheek = Math.min(1, Math.abs(x) / halfT); // 0 at center cooling channel, 1 at outer cheeks
    const rLen = Math.hypot(y, z) || R;
    // Physical recessed perimeter cooling vanes along center channel (36 alternating vane slots & pillars)
    const vaneWave = Math.cos(ang * 36.0);
    const targetR = cheek < 0.35
      ? (vaneWave < 0 ? R - 0.0045 : R)
      : (R - 0.0012);
    const sc = targetR / rLen;
    rPos.setXYZ(i, x, y * sc, z * sc);
    const uvR = 0.493 - cheek * 0.015;
    rUv.setXY(i, 0.5 + Math.cos(ang) * uvR, 0.5 + Math.sin(ang) * uvR);
  }
  rim.computeVertexNormals();
  parts.push(rim);
  return buildMergedGeometry(parts);
}

const FRONT_WHEEL_WIDTH_SCALE = 0.29 / 0.312;  // 0.290 m authentic SF23 front slick
const REAR_WHEEL_WIDTH_SCALE = 0.365 / 0.312;  // 0.365 m authentic SF23 staggered wide rear slick
let _sharedWheelGeosFront = null;
let _sharedWheelGeosRear = null;
function getWheelGeometries(isRear = false) {
  if (isRear && _sharedWheelGeosRear) return _sharedWheelGeosRear;
  if (!isRear && _sharedWheelGeosFront) return _sharedWheelGeosFront;
  const widthScale = isRear ? REAR_WHEEL_WIDTH_SCALE : FRONT_WHEEL_WIDTH_SCALE;
  const bHalf = 0.146 * widthScale; // 0.1357 m front / 0.1708 m deep-dish rear
  const dishX = isRear ? 0.156 : 0.124;
  const hubX = isRear ? 0.088 : 0.078;
  const tire = buildSlickTireGeometry(72, widthScale);

  // Stepped multi-piece forged rim barrel (closed double-walled LatheGeometry revolved around X)
  // Inner barrel clearance strictly stays 0.190 m so 6-piston Brembo calipers clear with exact tolerances!
  const barrelPts = [
    new THREE.Vector2(0.214, -bHalf),
    new THREE.Vector2(0.214, bHalf),
    new THREE.Vector2(0.203, bHalf),
    new THREE.Vector2(0.198, bHalf - 0.014),
    new THREE.Vector2(0.192, bHalf - 0.032),
    new THREE.Vector2(0.190, Math.min(0.058, bHalf - 0.058)),
    new THREE.Vector2(0.190, -Math.min(0.058, bHalf - 0.058)),
    new THREE.Vector2(0.192, -(bHalf - 0.032)),
    new THREE.Vector2(0.198, -(bHalf - 0.014)),
    new THREE.Vector2(0.203, -bHalf),
    new THREE.Vector2(0.214, -bHalf),
  ];
  const barrel = new THREE.LatheGeometry(barrelPts, 72);
  const trimParts = [];
  for (const side of [-1, 1]) {
    const ring = (radius, tube, x) => new THREE.TorusGeometry(radius, tube, 6, 56)
      .rotateY(Math.PI / 2).translate(side * x, 0, 0);
    // Crisp CNC diamond-cut outer rim lip highlight + inner center-lock flange rings
    trimParts.push(
      ring(0.2055, 0.0028, bHalf - 0.0005),
      ring(0.1975, 0.0018, bHalf - 0.013),
      ring(0.045, 0.0028, hubX + 0.013),
    );
    // 10 recessed forged hub drive-pin bosses
    for (let k = 0; k < 10; ++k) {
      const a = (k * Math.PI) / 5 + Math.PI / 10;
      const boss = new THREE.CylinderGeometry(0.0038, 0.0046, 0.007, 6)
        .rotateZ(Math.PI / 2).translate(side * (hubX + 0.007), Math.cos(a) * 0.053, Math.sin(a) * 0.053);
      trimParts.push(boss);
    }
    // P2-1: 90-degree machined billet motorsport rim valve stem seated on inner drop-center barrel
    const va = Math.PI * 0.25;
    const vCos = Math.cos(va);
    const vSin = Math.sin(va);
    const vX = bHalf - 0.042;
    const vHexBase = new THREE.CylinderGeometry(0.0052, 0.0058, 0.0045, 6)
      .rotateX(-va)
      .translate(side * vX, vCos * 0.186, vSin * 0.186);
    const vStemRad = new THREE.CylinderGeometry(0.0032, 0.0036, 0.014, 8)
      .rotateX(-va)
      .translate(side * vX, vCos * 0.179, vSin * 0.179);
    const vElbow = new THREE.SphereGeometry(0.0038, 8, 6)
      .translate(side * vX, vCos * 0.172, vSin * 0.172);
    const vBarrel = new THREE.CylinderGeometry(0.0030, 0.0034, 0.015, 8)
      .rotateZ(Math.PI / 2)
      .translate(side * (vX + 0.007), vCos * 0.172, vSin * 0.172);
    const vCap = new THREE.CylinderGeometry(0.0036, 0.0036, 0.005, 8)
      .rotateZ(Math.PI / 2)
      .translate(side * (vX + 0.015), vCos * 0.172, vSin * 0.172);
    trimParts.push(vHexBase, vStemRad, vElbow, vBarrel, vCap);
  }
  const trim = buildMergedGeometry(trimParts);
  barrel.rotateZ(Math.PI / 2);

  const spokes = buildForgedYSpokesGeometry(dishX, hubX);
  const spokeBlur = buildSpokeBlurDiscGeometry(dishX, hubX, 48);

  const stripeX = bHalf - 0.030;
  const rimStripe = buildMergedGeometry([
    new THREE.TorusGeometry(0.209, 0.0036, 8, 44).rotateY(Math.PI / 2).translate(stripeX, 0, 0),
    new THREE.TorusGeometry(0.209, 0.0036, 8, 44).rotateY(Math.PI / 2).translate(-stripeX, 0, 0),
  ]);

  // Precision CNC machined titanium 6-point center-lock hex nut + stepped splined socket bore
  const nutParts = [];
  const clipParts = [];
  for (const s of [-1, 1]) {
    // Machined titanium hex nut base collar + 6-point recessed hex flats + central spindle boss
    nutParts.push(
      new THREE.CylinderGeometry(0.040, 0.045, 0.010, 24).rotateZ(Math.PI / 2).translate(s * (hubX + 0.004), 0, 0),
      new THREE.CylinderGeometry(0.032, 0.037, 0.024, 6).rotateZ(Math.PI / 2).translate(s * (hubX + 0.017), 0, 0),
      new THREE.CylinderGeometry(0.020, 0.023, 0.012, 12).rotateZ(Math.PI / 2).translate(s * (hubX + 0.029), 0, 0),
      new THREE.TorusGeometry(0.017, 0.0022, 6, 18).rotateY(Math.PI / 2).translate(s * (hubX + 0.035), 0, 0),
    );
    // FIA anodized safety retention lock-ring collar + spring retention safety clip (red left / blue right)
    clipParts.push(
      new THREE.TorusGeometry(0.0265, 0.0030, 8, 24).rotateY(Math.PI / 2).translate(s * (hubX + 0.027), 0, 0),
      new THREE.BoxGeometry(0.005, 0.046, 0.0055).translate(s * (hubX + 0.034), 0, 0),
      new THREE.BoxGeometry(0.005, 0.009, 0.015).translate(s * (hubX + 0.033), 0.021, 0),
      new THREE.BoxGeometry(0.005, 0.009, 0.015).translate(s * (hubX + 0.033), -0.021, 0),
    );
  }
  const centerNut = buildMergedGeometry(nutParts);
  const centerLockClip = buildMergedGeometry(clipParts);

  const rotor = buildBrakeRotorGeometry();

  // Inner dark-anodized floating aluminum rotor bell/hat with 10 recessed CNC lightening scallops
  // + 10 separate bright anodized titanium-gold floating-disc bobbins (0xc8a862, zero extra draw calls!)
  const hatCoreParts = [
    new THREE.CylinderGeometry(0.088, 0.088, 0.056, 24).rotateZ(Math.PI / 2),
    new THREE.TorusGeometry(0.084, 0.0036, 6, 30).rotateY(Math.PI / 2).translate(0.027, 0, 0),
    new THREE.TorusGeometry(0.084, 0.0036, 6, 30).rotateY(Math.PI / 2).translate(-0.027, 0, 0),
  ];
  const hatScallopParts = [];
  const bobbinParts = [];
  for (let b = 0; b < 10; b++) {
    const a = (b / 10) * Math.PI * 2;
    const aMid = a + Math.PI / 10;
    // Recessed dark-cavity CNC lightening scallop pocket between bobbin bosses on both bell faces
    for (const sx of [-1, 1]) {
      hatScallopParts.push(
        new THREE.CylinderGeometry(0.0095, 0.0085, 0.0035, 10)
          .rotateZ(Math.PI / 2)
          .translate(sx * 0.0282, Math.cos(aMid) * 0.068, Math.sin(aMid) * 0.068),
      );
      hatCoreParts.push(
        new THREE.BoxGeometry(0.0045, 0.022, 0.0065)
          .rotateX(-a)
          .translate(sx * 0.028, Math.cos(a) * 0.072, Math.sin(a) * 0.072),
      );
    }
    // Bright anodized titanium-gold floating-disc bobbin collar + outer retaining washer
    bobbinParts.push(
      new THREE.CylinderGeometry(0.0072, 0.0072, 0.048, 8)
        .rotateZ(Math.PI / 2)
        .translate(0, Math.cos(a) * 0.091, Math.sin(a) * 0.091),
      new THREE.TorusGeometry(0.0070, 0.0018, 6, 12)
        .rotateY(Math.PI / 2)
        .translate(0.024, Math.cos(a) * 0.091, Math.sin(a) * 0.091),
      new THREE.TorusGeometry(0.0070, 0.0018, 6, 12)
        .rotateY(Math.PI / 2)
        .translate(-0.024, Math.cos(a) * 0.091, Math.sin(a) * 0.091),
    );
  }
  const rotorHat = buildMergedGeometry(hatCoreParts);
  const rotorScallops = buildMergedGeometry(hatScallopParts);
  const rotorBobbins = buildMergedGeometry(bobbinParts);

  // Satin forged dark gunmetal barrel + rotor hat + titanium-gold bobbins + CNC lip + center-lock nut
  // (10 forged Y-spokes kept separate in `spokes` so they smoothly cross-fade into radial blur above 15 m/s!)
  const alloyParts = [
    [barrel, 0x161920], [rotorHat, 0x22262e], [rotorScallops, 0x0b0d12],
    [rotorBobbins, 0xc8a862], [trim, 0xd4dce8], [centerNut, 0xb8c2ce],
  ];
  const alloy = buildMergedGeometry(alloyParts.map(([g]) => g.clone()));
  const tint = new Float32Array(alloy.attributes.position.count * 3);
  let offset = 0;
  for (const [geometry, hex] of alloyParts) {
    const color = new THREE.Color(hex);
    for (let i = 0; i < geometry.attributes.position.count; i++, offset += 3) color.toArray(tint, offset);
  }
  alloy.setAttribute("color", new THREE.BufferAttribute(tint, 3));
  const bundle = { tire, barrel, spokes, spokeBlur, rimStripe, centerNut, centerLockClip, alloy, rotor, widthScale };
  if (isRear) _sharedWheelGeosRear = bundle;
  else _sharedWheelGeosFront = bundle;
  return bundle;
}

/**
 * Build a racing slick wheel with beveled profile, staggered SF23 stance (0.29 m front / 0.365 m rear),
 * forged 10-spoke concave Y-rim with brushed-metal radial motion-blur crossfade above 15 m/s,
 * CNC titanium center-lock nut + FIA retention clip, and glowing cross-drilled carbon-ceramic brake rotor.
 * Exposes `holder.userData.setBrakeGlow(heat)` (heat 0..1, zero allocations).
 */
export function buildWheel(opacity = 1, rimAccentHex = null, isRear = false, isRival = false) {
  const translucent = opacity < 1;
  let rearStance = !!isRear;
  let geos = getWheelGeometries(rearStance);
  const holder = new THREE.Group();

  const std = (color, extra = {}) => new THREE.MeshStandardMaterial({
    color,
    transparent: translucent,
    opacity,
    depthWrite: !translucent,
    ...extra,
  });

  if (translucent) {
    // Lightweight translucent ghost wheel
    const tireMesh = new THREE.Mesh(geos.tire, [
      std(0x202632, { roughness: 0.85, metalness: 0.05 }),
      std(0x283242, { roughness: 0.78, metalness: 0.08 }),
    ]);
    const barrelMesh = new THREE.Mesh(geos.barrel, std(0x4b5c74, { metalness: 0.7, roughness: 0.3 }));
    const spokeMesh = new THREE.Mesh(geos.spokes, std(0x9fb8d6, { metalness: 0.82, roughness: 0.25 }));
    const nutMesh = new THREE.Mesh(geos.centerNut, std(CYAN_HEX, { metalness: 0.65, roughness: 0.25 }));
    holder.add(tireMesh, barrelMesh, spokeMesh, nutMesh);
    holder.userData.setBrakeGlow = () => {};
    holder.userData.setTireDirt = () => {};
    holder.userData.setTireMarbles = () => {};
    holder.userData.setTireTemp = () => {};
    holder.userData.setWheelDamage = () => {};
    holder.userData.setLatG = () => {};
    return holder;
  }

  let tireTex = getTireTextures(rearStance);
  const rotorTex = getBrakeRotorTextures();
  const spokeBlurTex = getSpokeBlurTextures();

  const physMat = (opts) => (typeof THREE.MeshPhysicalMaterial === "function")
    ? new THREE.MeshPhysicalMaterial(opts)
    : std(0xffffff, opts);

  const treadMat = physMat({
    color: 0xffffff,
    map: tireTex.treadMap ?? null,
    normalMap: tireTex.treadNormal ?? null,
    normalScale: new THREE.Vector2(0.86, 0.86),
    roughnessMap: tireTex.treadRoughness ?? null,
    roughness: 1.0,
    metalness: 0.02,
    specularIntensity: 0.09,
    envMapIntensity: 0.12,
  });
  const sidewallMat = physMat({
    color: 0xffffff,
    map: tireTex.sidewallMap ?? null,
    normalMap: tireTex.sidewallNormal ?? null,
    normalScale: new THREE.Vector2(0.45, 0.45),
    roughnessMap: tireTex.sidewallRoughness ?? null,
    roughness: 1.0,
    metalness: 0.02,
    specularIntensity: 0.18,
    envMapIntensity: 0.15,
  });

  // The contact patch is fixed to the road as the tread passes through it.
  // Keep the pristine wheel shared and deform an instance per contact.
  const tireMesh = new THREE.Mesh(geos.tire.clone(), [treadMat, sidewallMat]);
  tireMesh.name = "AR-01 / carcass";
  let base = geos.tire.attributes.position.array;
  let position = tireMesh.geometry.attributes.position;
  position.setUsage(THREE.DynamicDrawUsage);
  const shutter = { value: 0 };
  const spinBlur = { value: 0 };
  const spinFast = { value: 0 };
  const spokeVis = { value: 1 };
  const blurAlpha = { value: 0 };
  const tireDirt = { value: 0 };
  const tireMarbles = { value: 0 };
  const tireTemp = { value: 75 };
  const flatSpot = { value: new THREE.Vector2(0, 0) };
  const sidewallAccent = { value: new THREE.Vector4(0, 0, 0, 0) };
  const brakeHeat = { value: 0 };
  let explicitTemp = null;
  let explicitDmg = null;
  let explicitLatG = null;
  let explicitCompound = null;
  let explicitMarbles = null;
  let lastAppliedCompound = null;
  let priorSpin, priorCamber, priorLoad = 0, priorLateral = 0, priorShear = 0, priorFlatAmt = 0;

  const applyCompoundUniform = (comp) => {
    const key = comp ? String(comp).toLowerCase() : null;
    if (key === lastAppliedCompound) return;
    lastAppliedCompound = key;
    const rgb = key ? _TIRE_COMPOUND_COLORS[key] : null;
    if (rgb) sidewallAccent.value.set(rgb[0], rgb[1], rgb[2], 1.0);
    else sidewallAccent.value.set(0, 0, 0, 0);
  };

  // Circumferential spin-axis blur + vulcanized pebbled micro-grain & wear striations + non-periodic circumferential dark wet-loam fBm + thermal graining/blistering (>108C) + optimal 80-105C semi-gloss slick band + dynamic off-line rubber marble/clag pickup + rotating lockup flat-spot scuff + rubber shoulder Fresnel sheen
  treadMat.customProgramCacheKey = () => "apex_tread_spin_dirt_thermal_2026";
  treadMat.onBeforeCompile = (shader) => {
    shader.uniforms.uSpinBlur = spinBlur;
    shader.uniforms.uTireDirt = tireDirt;
    shader.uniforms.uTireMarbles = tireMarbles;
    shader.uniforms.uTireTemp = tireTemp;
    shader.uniforms.uFlatSpot = flatSpot;
    shader.fragmentShader =
      "uniform float uSpinBlur;\nuniform float uTireDirt;\nuniform float uTireMarbles;\nuniform float uTireTemp;\nuniform vec2 uFlatSpot;\n" +
      shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          float trHash21(vec2 p) {
            vec3 p3 = fract(vec3(p.xyx) * 0.1031);
            p3 += dot(p3, p3.yzx + 33.33);
            return fract((p3.x + p3.y) * p3.z);
          }
          float trPeriodicNoise(vec2 p, float perX) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            vec2 w = f * f * (3.0 - 2.0 * f);
            float ix0 = mod(i.x, perX);
            float ix1 = mod(i.x + 1.0, perX);
            float a = trHash21(vec2(ix0, i.y));
            float b = trHash21(vec2(ix1, i.y));
            float c = trHash21(vec2(ix0, i.y + 1.0));
            float d = trHash21(vec2(ix1, i.y + 1.0));
            return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
          }
          float trCircumFbm(float uWrap, float vLat, float perX, float freqY, vec2 seed) {
            float n = trPeriodicNoise(vec2(uWrap * perX, vLat * freqY) + seed, perX) * 0.54;
            n += trPeriodicNoise(vec2(uWrap * perX * 2.0, vLat * freqY * 2.15) + seed * 1.7 + vec2(3.0, 11.4), perX * 2.0) * 0.30;
            n += trPeriodicNoise(vec2(uWrap * perX * 4.0, vLat * freqY * 4.35) + seed * 2.3 + vec2(7.0, 29.1), perX * 4.0) * 0.16;
            return n;
          }`,
        )
        .replace(
          "#include <map_fragment>",
          `float trDirtMask = 0.0;
          float trMarbleMask = 0.0;
          float trFlatMask = 0.0;
          float trShoulderV = 0.0;
          float trOptWinV = 0.0;
          float trGrainMask = 0.0;
          #ifdef USE_MAP
            vec2 trDx = dFdx(vMapUv), trDy = dFdy(vMapUv);
            vec4 trSample = textureGrad(map, vMapUv, trDx, trDy);
            if (uSpinBlur > 0.04) {
              float trStreak = uSpinBlur * 0.095;
              trSample = trSample * 0.36
                + textureGrad(map, vMapUv + vec2(trStreak * 0.5, 0.0), trDx, trDy) * 0.20
                + textureGrad(map, vMapUv - vec2(trStreak * 0.5, 0.0), trDx, trDy) * 0.20
                + textureGrad(map, vMapUv + vec2(trStreak, 0.0), trDx, trDy) * 0.12
                + textureGrad(map, vMapUv - vec2(trStreak, 0.0), trDx, trDy) * 0.12;
            }
            float trLat = abs(vMapUv.y - 0.5) * 2.0;
            float trCenterBand = exp(-trLat * trLat * 2.2);
            float trShoulder = smoothstep(0.42, 0.96, trLat);
            trShoulderV = trShoulder;
            float trWarm = smoothstep(60.0, 108.0, uTireTemp);
            // Richer hot-slick optimal 80..105C semi-gloss rubber window
            float trOptWin = smoothstep(76.0, 86.0, uTireTemp) * (1.0 - smoothstep(104.0, 114.0, uTireTemp));
            trOptWinV = trOptWin;
            // Sharper high-temp graining / thermal blistering micro-band above 108C
            float trGrain = smoothstep(108.0, 124.0, uTireTemp);
            float trUvFoot = max(length(trDx), length(trDy));
            float trMicroAA = 1.0 - smoothstep(0.002, 0.014, trUvFoot);
            float angX = vMapUv.x * 6.2831853;
            // Procedural vulcanized pebbled rubber micro-grain + longitudinal heat-cycled graining micro-streaks + molding seam
            float trPebble = 0.5 + 0.5 * sin(angX * 42.0 + sin(vMapUv.y * 86.0) * 1.9) * sin(vMapUv.y * 210.0);
            float trWearStri = sin(vMapUv.y * 145.0 + sin(angX * 3.0) * 0.65) * 0.46
              + sin(vMapUv.y * 310.0 + cos(angX * 2.0) * 0.45) * 0.34
              + sin(vMapUv.y * 520.0 + sin(angX * 5.0) * 0.35) * 0.20;
            float trMoldSeam = 1.0 - smoothstep(0.0025, 0.011, abs(vMapUv.y - 0.5));
            trSample.rgb *= 1.0 + (trWearStri * 0.16 + (trPebble - 0.5) * 0.16) * trMicroAA;
            // Contrast darker tacky scrubbed center contact patch vs matte dusty-graphite outer marble shoulders
            trSample.rgb *= mix(1.0, 0.70, trCenterBand * (0.45 + 0.44 * trWarm + 0.24 * trOptWin));
            trSample.rgb += vec3(0.013, 0.0135, 0.015) * trShoulder * (0.35 + 0.65 * trPebble) * trMicroAA;
            trSample.rgb *= mix(1.0, 1.22, trMoldSeam * trMicroAA * 0.78);
            if (trGrain > 0.005) {
              float trGrainBand = smoothstep(0.08, 0.34, trLat) * (1.0 - smoothstep(0.68, 0.94, trLat));
              float trBlister = smoothstep(0.50, 0.84, trCircumFbm(vMapUv.x * 0.5, vMapUv.y, 16.0, 48.0, vec2(4.2, 19.6)));
              trGrainMask = clamp(trGrain * (0.28 + 0.72 * trGrainBand) * (0.35 + 0.65 * max(trBlister, trPebble)), 0.0, 0.85);
              vec3 trGrainCol = vec3(0.044, 0.046, 0.052) * (0.76 + 0.48 * trBlister);
              trSample.rgb = mix(trSample.rgb, trGrainCol, trGrainMask * 0.62);
            }
            // Cool vulcanized slick rubber slightly so sunlit shoulders stay pure carbon-black under warm low sun
            trSample.rgb *= vec3(0.90, 0.96, 1.06);
            // Richer dynamic off-line rubber marble / clag speckling along outer tread shoulders
            float trMarbleDrive = clamp(max(uTireMarbles, uTireDirt * 0.42), 0.0, 1.0);
            if (trMarbleDrive > 0.005) {
              float trUWrapM = vMapUv.x * 0.5;
              float trClagRaw = trCircumFbm(trUWrapM, vMapUv.y, 20.0, 62.0, vec2(11.3, 27.9));
              float trClagSpecks = smoothstep(0.52, 0.78, trClagRaw);
              float trClagZone = smoothstep(0.20, 0.86, trLat);
              trMarbleMask = clamp(trMarbleDrive * trClagSpecks * (0.30 + 0.70 * trClagZone) * 1.28, 0.0, 0.88);
              vec3 trClagCol = vec3(0.022, 0.024, 0.028) * (0.72 + 0.56 * trClagRaw);
              trSample.rgb = mix(trSample.rgb, trClagCol, trMarbleMask * 0.88);
            }
            // Rotating circumferential lockup flat-spot scuff patch (uFlatSpot = vec2(angleRad, severity 0..1))
            if (uFlatSpot.y > 0.005) {
              float fsTheta = vMapUv.x * 3.14159265;
              float fsDiff = abs(atan(sin(fsTheta - uFlatSpot.x), cos(fsTheta - uFlatSpot.x)));
              float fsPatch = (1.0 - smoothstep(0.09, 0.28, fsDiff)) * (1.0 - smoothstep(0.48, 0.86, trLat));
              if (fsPatch > 0.002) {
                float fsStreak = trCircumFbm(vMapUv.x * 0.5, vMapUv.y, 12.0, 42.0, vec2(3.1, 8.7));
                trFlatMask = clamp(fsPatch * uFlatSpot.y * (0.68 + 0.48 * fsStreak), 0.0, 0.92);
                vec3 fsScuffCol = vec3(0.052, 0.054, 0.060) * (0.74 + 0.52 * fsStreak);
                trSample.rgb = mix(trSample.rgb, fsScuffCol, trFlatMask * 0.86);
              }
            }
            if (uTireDirt > 0.005) {
              // Non-periodic 3-octave circumferential value-noise fBm wrapped seamlessly over 1 tire revolution (vMapUv.x in [0..2])
              float trUWrap = vMapUv.x * 0.5;
              float trSmear = trCircumFbm(trUWrap, vMapUv.y, 4.0, 22.0, vec2(1.0, 4.7));
              float trBlotch = trCircumFbm(trUWrap, vMapUv.y + (trSmear - 0.5) * 0.08, 6.0, 11.0, vec2(5.0, 17.3));
              float trClodRaw = trCircumFbm(trUWrap, vMapUv.y, 12.0, 26.0, vec2(9.0, 41.2));
              float trClod = smoothstep(0.56, 0.84, trClodRaw);
              float trGrassRaw = trCircumFbm(trUWrap, vMapUv.y, 16.0, 38.0, vec2(13.0, 63.8));
              float trGrass = smoothstep(0.68, 0.90, trGrassRaw) * smoothstep(0.14, 0.92, trLat);
              float trEdgeLoad = mix(0.58, 1.0, smoothstep(0.12, 0.82, trLat));
              float trBreakup = smoothstep(0.24, 0.78, trSmear * 0.55 + trBlotch * 0.45);
              float trRawMask = mix(0.18, 0.64, trBreakup * trEdgeLoad) + trClod * 0.14 * (0.45 + 0.55 * trLat);
              trDirtMask = clamp(uTireDirt * trRawMask, 0.0, 0.68);
              vec3 trEarth = vec3(0.032, 0.022, 0.013);
              vec3 trClodCol = vec3(0.052, 0.035, 0.020);
              vec3 trGrassCol = vec3(0.018, 0.048, 0.012);
              vec3 trSoil = mix(trEarth, trClodCol, trClod * 0.80);
              trSoil = mix(trSoil, trGrassCol, trGrass * 0.62);
              trSample.rgb = mix(trSample.rgb, trSoil, trDirtMask);
            }
            diffuseColor *= trSample;
          #endif`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          #ifdef USE_MAP
            float trLatR = abs(vMapUv.y - 0.5) * 2.0;
            float trCenterR = exp(-trLatR * trLatR * 2.2);
            float trShoulderR = smoothstep(0.42, 0.96, trLatR);
            float trWarmR = smoothstep(60.0, 108.0, uTireTemp);
            float trOptWinR = smoothstep(76.0, 86.0, uTireTemp) * (1.0 - smoothstep(104.0, 114.0, uTireTemp));
            float trGrainR = smoothstep(108.0, 124.0, uTireTemp);
            float trPebbleR = 0.5 + 0.5 * sin(vMapUv.x * 264.0 + sin(vMapUv.y * 86.0) * 1.9) * sin(vMapUv.y * 210.0);
            float trMicroGrainR = trCircumFbm(vMapUv.x * 0.5, vMapUv.y, 24.0, 72.0, vec2(7.3, 13.1));
            roughnessFactor = mix(roughnessFactor, mix(0.54, 0.88, trShoulderR), 0.48);
            roughnessFactor = clamp(roughnessFactor + (trMicroGrainR - 0.5) * 0.22 * (1.0 - smoothstep(0.15, 0.70, uSpinBlur) * 0.65), 0.36, 0.96);
            roughnessFactor = mix(roughnessFactor, max(0.44, roughnessFactor - 0.14), trWarmR * (0.35 + 0.65 * trCenterR));
            // Optimal 80..105C hot-slick semi-gloss rubber sheen on scrubbed center contact band
            roughnessFactor = mix(roughnessFactor, max(0.36, roughnessFactor - 0.18), trOptWinR * (0.35 + 0.65 * trCenterR));
            roughnessFactor = mix(roughnessFactor, 0.93, max(trGrainMask, trGrainR * (0.35 + 0.65 * trPebbleR) * 0.62));
          #endif
          roughnessFactor = mix(roughnessFactor, 0.95, clamp(trMarbleMask, 0.0, 0.88));
          roughnessFactor = mix(roughnessFactor, 0.95, clamp(trFlatMask, 0.0, 0.90));
          roughnessFactor = mix(roughnessFactor, 0.97, clamp(trDirtMask, 0.0, 0.82));`,
        )
        .replace(
          "#include <lights_physical_fragment>",
          `#include <lights_physical_fragment>
          float trDirtSpecAtten = 1.0 - clamp(max(trDirtMask, trMarbleMask * 0.45), 0.0, 0.82) * 0.80;
          material.specularColor *= trDirtSpecAtten;
          material.specularF90 *= trDirtSpecAtten;`,
        )
        .replace(
          "#include <lights_fragment_end>",
          `#include <lights_fragment_end>
          // Subtle vulcanized rubber shoulder grazing Fresnel sheen + optimal hot-slick semi-gloss rubber band
          // so tires keep sculpted 3D curvature and never crush to pitch-black silhouette cutouts!
          {
            float trNdv = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
            float trFres = pow(1.0 - trNdv, 2.05);
            float trClean = 1.0 - clamp(max(trDirtMask, trMarbleMask * 0.55), 0.0, 0.82) * 0.65;
            float trCrown = smoothstep(-0.10, 0.80, normal.y);
            float trOptSheen = 1.0 + 0.36 * trOptWinV * (1.0 - trShoulderV * 0.55);
            vec3 trSkyLift = mix(vec3(0.022, 0.024, 0.030), uSkyHorizonColor * 0.16 + vec3(0.016, 0.018, 0.024), 0.62);
            reflectedLight.indirectSpecular += trSkyLift * (trFres * (0.32 + 0.68 * trShoulderV) * trClean * trOptSheen)
              + uSkyHorizonColor * (0.045 * trCrown * trClean * trOptSheen);
            reflectedLight.indirectDiffuse += vec3(0.015, 0.016, 0.019) * (0.40 + 0.60 * max(trShoulderV, trCrown)) * trClean;
          }`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#ifdef USE_NORMALMAP_TANGENTSPACE
            vec3 mapN = texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0;
            float trNormAtten = 1.0 - smoothstep(0.12, 0.75, uSpinBlur) * 0.72;
            float trNormAA = 1.0 - smoothstep(0.002, 0.014, max(length(dFdx(vNormalMapUv)), length(dFdy(vNormalMapUv))));
            float trNMicroX = (trPeriodicNoise(vec2(vNormalMapUv.x * 48.0, vNormalMapUv.y * 140.0), 48.0) - 0.5) * 0.30;
            float trNMicroY = (trPeriodicNoise(vec2(vNormalMapUv.x * 48.0 + 17.0, vNormalMapUv.y * 140.0 + 23.0), 48.0) - 0.5) * 0.30;
            mapN.xy = (mapN.xy + vec2(trNMicroX, trNMicroY) * trNormAA) * normalScale * trNormAtten;
            normal = normalize(tbn * mapN);
          #endif`,
        );
    applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
  };

  // Smooth 17-tap Gaussian radial rotational motion blur above 15 m/s + vulcanized sidewall curvature sheen + compound stripe
  sidewallMat.customProgramCacheKey = () => "apex_sidewall_shutter_2026_v3";
  sidewallMat.onBeforeCompile = (shader) => {
    shader.uniforms.uSweep = shutter;
    shader.uniforms.uSidewallAccent = sidewallAccent;
    shader.fragmentShader =
      "uniform float uSweep;\nuniform vec4 uSidewallAccent;\n" +
      shader.fragmentShader
        .replace(
          "#include <map_fragment>",
          `float swRadV = 0.75;
          float swRimLipV = 0.0;
          #ifdef USE_MAP
            vec2 swP = vMapUv - 0.5;
            swRadV = length(swP) * 2.0;
            swRimLipV = 1.0 - smoothstep(0.0, 0.055, abs(swRadV - 0.60));
            vec4 rubber = texture2D(map, vMapUv);
            vec2 dx = dFdx(vMapUv), dy = dFdy(vMapUv);
            if (uSweep > 0.015) {
              vec2 spoke = swP;
              vec2 dir = vec2(-spoke.y, spoke.x);
              vec2 bDx = dx * (1.0 + uSweep * 1.35);
              vec2 bDy = dy * (1.0 + uSweep * 1.35);
              float wSum = 1.0;
              vec4 acc = rubber;
              for (int tap = 1; tap <= 8; tap++) {
                float f = float(tap) / 8.0;
                float w = exp(-f * f * 2.2);
                float a = uSweep * f * 0.65;
                float rot = cos(a), slope = sin(a);
                acc += textureGrad(map, vec2(0.5) + spoke * rot + dir * slope, bDx, bDy) * w;
                acc += textureGrad(map, vec2(0.5) + spoke * rot - dir * slope, bDx, bDy) * w;
                wSum += 2.0 * w;
              }
              rubber = acc / wSum;
            }
            // Subtle molded sidewall contour curvature & rim-bead tonal separation
            float swBelly = smoothstep(0.58, 0.78, swRadV) * (1.0 - smoothstep(0.84, 0.99, swRadV));
            rubber.rgb += vec3(0.008, 0.0085, 0.010) * swBelly + vec3(0.012, 0.013, 0.016) * swRimLipV;
            // Optional motorsport compound sidewall accent stripe (soft/medium/hard/inter/wet via uSidewallAccent)
            if (uSidewallAccent.a > 0.005) {
              float cRing = 1.0 - smoothstep(0.014, 0.025, abs(swRadV - 0.745));
              float cAng = atan(swP.y, swP.x);
              float cDash = mix(smoothstep(-0.32, 0.12, sin(cAng * 2.0)), 1.0, smoothstep(0.10, 0.45, uSweep));
              float cMask = cRing * (0.28 + 0.72 * cDash) * uSidewallAccent.a;
              rubber.rgb = mix(rubber.rgb, uSidewallAccent.rgb * 0.92, cMask * 0.88);
            }
            diffuseColor *= rubber;
          #endif`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          #ifdef USE_ROUGHNESSMAP
            roughnessFactor = mix(roughnessFactor, roughness * 0.76, smoothstep(0.15, 0.55, uSweep) * 0.65);
          #endif`,
        )
        .replace(
          "#include <lights_fragment_end>",
          `#include <lights_fragment_end>
          // Subtle vulcanized sidewall Fresnel sheen & rim-lip specular separation (eliminates pitch-black tire cutouts)
          {
            float swNdv = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
            float swFres = pow(1.0 - swNdv, 2.7);
            float swCurve = smoothstep(0.57, 0.76, swRadV) * (1.0 - smoothstep(0.86, 1.02, swRadV));
            vec3 swSkyLift = mix(vec3(0.020, 0.022, 0.028), uSkyHorizonColor * 0.125 + vec3(0.016, 0.018, 0.023), 0.62);
            reflectedLight.indirectSpecular += swSkyLift * (swFres * (0.38 + 0.62 * swCurve) + swRimLipV * 0.32);
            reflectedLight.indirectDiffuse += vec3(0.0075, 0.0082, 0.010) * (0.30 + 0.70 * swCurve);
          }`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#ifdef USE_NORMALMAP_TANGENTSPACE
            vec3 mapN = texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0;
            mapN.xy *= normalScale * (1.0 - smoothstep(0.15, 0.55, uSweep));
            normal = normalize(tbn * mapN);
          #endif`,
        );
    applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
  };

  // Forged alloy barrel + satin dark gunmetal spokes + CNC titanium center-lock nut with rotor thermal bounce
  const alloyMat = std(0xffffff, {
    vertexColors: true, roughness: 0.26, metalness: 0.88, envMapIntensity: 1.65,
  });
  alloyMat.customProgramCacheKey = () => "apex_alloy_thermal_bounce_2026";
  alloyMat.onBeforeCompile = (shader) => {
    shader.uniforms.uBrakeHeat = brakeHeat;
    shader.vertexShader =
      "varying vec3 vAlloyPos;\nvarying vec3 vAlloyObjN;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvAlloyPos = position;\nvAlloyObjN = objectNormal;",
      );
    shader.fragmentShader =
      "uniform float uBrakeHeat;\nvarying vec3 vAlloyPos;\nvarying vec3 vAlloyObjN;\n" +
      shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        float alHeat = clamp((uBrakeHeat - 0.44) / 0.56, 0.0, 1.0);
        float alBarrelH = clamp((uBrakeHeat - 0.28) / 0.72, 0.0, 1.0);
        if (alBarrelH > 0.001) {
          float alR = length(vAlloyPos.yz);
          float alDist = length(vec2(alR - 0.140, abs(vAlloyPos.x) * 1.15));
          float alProx = 1.0 - smoothstep(0.02, 0.21, alDist);
          vec2 alRadDir = vAlloyPos.yz / max(alR, 1e-4);
          vec3 alN = normalize(vAlloyObjN);
          float alInRad = clamp(-dot(alN.yz, alRadDir), 0.0, 1.0);
          float alInAx = clamp(-sign(vAlloyPos.x) * alN.x, 0.0, 1.0);
          float alMask = alProx * (0.04 + 0.96 * max(alInRad, alInAx));
          vec3 alGlow = mix(vec3(0.76, 0.025, 0.002), vec3(1.0, 0.10, 0.005), alHeat);
          totalEmissiveRadiance += alGlow * (pow(alHeat, 1.45) * 0.55 * alMask);
          // Warm rim-barrel brake-heat bounce catching concave inner alloy barrel around 900°C glowing rotor
          float alBarrelBand = smoothstep(0.142, 0.188, alR) * (1.0 - smoothstep(0.210, 0.228, alR));
          float alBarrelAxial = 1.0 - smoothstep(0.04, 0.185, abs(vAlloyPos.x));
          vec3 alBarrelCol = mix(vec3(0.92, 0.12, 0.010), vec3(1.0, 0.36, 0.045), alBarrelH);
          totalEmissiveRadiance += alBarrelCol * (pow(alBarrelH, 1.38) * 1.75 * alBarrelBand * alBarrelAxial * (0.32 + 0.68 * alInRad));
        }`,
      );
    applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
  };
  const alloyMesh = new THREE.Mesh(geos.alloy, alloyMat);
  alloyMesh.name = "AR-01 / machined flanges";

  // Dedicated forged 10-spoke concave Y-spokes mesh (rich satin forged titanium-gunmetal showroom presence
  // + smooth angular-velocity handoff into the radial spoke-blur disc at 100-260 km/h — zero checkerboard stipple!)
  const spokesMat = std(0x4e5868, {
    roughness: 0.22, metalness: 0.90, envMapIntensity: 1.85,
  });
  spokesMat.customProgramCacheKey = () => "apex_spokes_thermal_fade_2026_v2";
  spokesMat.onBeforeCompile = (shader) => {
    shader.uniforms.uBrakeHeat = brakeHeat;
    shader.uniforms.uSpokeVis = spokeVis;
    shader.vertexShader =
      "varying vec3 vSpokePos;\nvarying vec3 vSpokeObjN;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvSpokePos = position;\nvSpokeObjN = objectNormal;",
      );
    shader.fragmentShader =
      "uniform float uBrakeHeat;\nuniform float uSpokeVis;\nvarying vec3 vSpokePos;\nvarying vec3 vSpokeObjN;\n" +
      shader.fragmentShader
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          roughnessFactor = mix(0.42, roughnessFactor, clamp(uSpokeVis, 0.0, 1.0));`,
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          float spHeat = clamp((uBrakeHeat - 0.32) / 0.68, 0.0, 1.0);
          if (spHeat > 0.001) {
            float spR = length(vSpokePos.yz);
            float spDist = length(vec2(spR - 0.140, abs(vSpokePos.x) * 1.15));
            float spProx = 1.0 - smoothstep(0.02, 0.22, spDist);
            vec2 spRadDir = vSpokePos.yz / max(spR, 1e-4);
            vec3 spN = normalize(vSpokeObjN);
            float spInRad = clamp(-dot(spN.yz, spRadDir), 0.0, 1.0);
            float spInAx = clamp(-sign(vSpokePos.x) * spN.x, 0.0, 1.0);
            float spMask = spProx * (0.14 + 0.86 * max(spInRad, spInAx));
            vec3 spGlow = mix(vec3(0.90, 0.08, 0.006), vec3(1.0, 0.30, 0.025), spHeat);
            totalEmissiveRadiance += spGlow * (pow(max(0.0, spHeat), 1.38) * 1.15 * spMask);
          }`,
        );
    applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
  };
  const spokesMesh = new THREE.Mesh(geos.spokes, spokesMat);
  spokesMesh.name = "AR-01 / forged spokes";

  // High-contrast brushed-metal radial motion-blur spoke disc (eliminates 100-260 km/h wagon-wheeling strobe
  // while gleaming like machined forged alloy over glowing carbon rotors & anodized 6-piston calipers!)
  const spokeBlurMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: spokeBlurTex.map ?? null,
    roughness: 0.18,
    metalness: 0.92,
    envMapIntensity: 2.05,
    transparent: true,
    opacity: 1.0,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  spokeBlurMat.customProgramCacheKey = () => "apex_spoke_blur_disc_2026_v3";
  spokeBlurMat.onBeforeCompile = (shader) => {
    shader.uniforms.uBlurAlpha = blurAlpha;
    shader.uniforms.uSpinFast = spinFast;
    shader.uniforms.uBrakeHeat = brakeHeat;
    shader.vertexShader =
      "varying vec3 vBlurPos;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvBlurPos = position;",
      );
    shader.fragmentShader =
      "uniform float uBlurAlpha;\nuniform float uSpinFast;\nuniform float uBrakeHeat;\nvarying vec3 vBlurPos;\n" +
      shader.fragmentShader
        .replace(
          "#include <map_fragment>",
          `#ifdef USE_MAP
            vec4 sbCol = texture2D(map, vMapUv);
            if (uSpinFast > 0.02) {
              vec2 sbSpoke = vMapUv - 0.5;
              vec2 sbPerp = vec2(-sbSpoke.y, sbSpoke.x);
              float sbAng = uSpinFast * 0.14;
              float sbC = cos(sbAng), sbS = sin(sbAng);
              vec4 sbPos = texture2D(map, vec2(0.5) + sbSpoke * sbC + sbPerp * sbS);
              vec4 sbNeg = texture2D(map, vec2(0.5) + sbSpoke * sbC - sbPerp * sbS);
              sbCol = mix(sbCol, sbCol * 0.44 + (sbPos + sbNeg) * 0.28, uSpinFast);
            }
            float sbHotClear = 1.0 - clamp((uBrakeHeat - 0.34) / 0.66, 0.0, 1.0) * 0.22;
            sbCol.a *= uBlurAlpha * sbHotClear;
            diffuseColor *= sbCol;
          #else
            diffuseColor.a *= uBlurAlpha;
          #endif`,
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          float sbHeat = clamp((uBrakeHeat - 0.36) / 0.64, 0.0, 1.0);
          if (sbHeat > 0.001) {
            float sbR = length(vBlurPos.yz);
            float sbBand = smoothstep(0.085, 0.125, sbR) * (1.0 - smoothstep(0.165, 0.198, sbR));
            vec3 sbGlow = mix(vec3(0.92, 0.06, 0.004), vec3(1.0, 0.34, 0.035), sbHeat);
            totalEmissiveRadiance += sbGlow * (pow(max(0.0, sbHeat), 1.35) * 0.62 * sbBand * uBlurAlpha);
          }`,
        );
  };
  const spokeBlurMesh = new THREE.Mesh(geos.spokeBlur, spokeBlurMat);
  spokeBlurMesh.name = "AR-01 / spoke blur disc";
  spokeBlurMesh.visible = false;
  spokeBlurMesh.renderOrder = 3;

  // FIA anodized center-lock safety retention clip (Red = Left +X / Blue = Right -X per FIA thread convention)
  let clipMat = null;
  let clipMesh = null;
  if (!isRival) {
    clipMat = std(0xb81e1a, { metalness: 0.78, roughness: 0.24, envMapIntensity: 1.35 });
    clipMesh = new THREE.Mesh(geos.centerLockClip, clipMat);
    clipMesh.name = "AR-01 / centerlock clip";
  }

  // Subtle team-colored anodized rim-edge pinstripe accent ring on both wheel lips (Trading Paints SF23 accent!)
  let rimStripeMat = null;
  let rimStripeMesh = null;
  if (opacity >= 1 && rimAccentHex != null && !isRival) {
    rimStripeMat = std(rimAccentHex, { metalness: 0.45, roughness: 0.28, envMapIntensity: 1.15 });
    rimStripeMesh = new THREE.Mesh(geos.rimStripe, rimStripeMat);
    rimStripeMesh.name = "AR-01 / rim accent";
  }

  // Per-wheel cloned material with bright brushed iron/ceramic face + blackbody radial thermal gradient + spin blur
  const discMat = std(0xe4eaf2, {
    map: rotorTex.map ?? null,
    normalMap: rotorTex.normalMap ?? null,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: rotorTex.roughnessMap ?? null,
    roughness: 0.28,
    metalness: 0.68,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: rotorTex.emissiveMap ?? null,
    emissiveIntensity: 0.0,
    envMapIntensity: 1.55,
  });
  discMat.customProgramCacheKey = () => "apex_rotor_blackbody_2026";
  discMat.onBeforeCompile = (shader) => {
    shader.uniforms.uBrakeHeat = brakeHeat;
    shader.uniforms.uSpinBlur = spinBlur;
    shader.vertexShader =
      "varying vec3 vRotorPos;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvRotorPos = position;",
      );
    shader.fragmentShader =
      "uniform float uBrakeHeat;\nuniform float uSpinBlur;\nvarying vec3 vRotorPos;\n" +
      shader.fragmentShader
        .replace(
          "#include <map_fragment>",
          `#ifdef USE_MAP
            vec2 rUv = vMapUv;
            vec2 rDx = dFdx(rUv), rDy = dFdy(rUv);
            vec4 rCol = textureGrad(map, rUv, rDx, rDy);
            if (uSpinBlur > 0.04) {
              vec2 rSpoke = rUv - 0.5;
              float rSweep = uSpinBlur * 0.42;
              vec4 rAcc = rCol * 0.28;
              for (int tap = 1; tap <= 2; tap++) {
                float a = rSweep * float(tap) * 0.5;
                float ca = cos(a), sa = sin(a);
                vec2 perp = vec2(-rSpoke.y, rSpoke.x);
                float wt = tap == 1 ? 0.22 : 0.14;
                rAcc += textureGrad(map, vec2(0.5) + rSpoke * ca + perp * sa, rDx, rDy) * wt;
                rAcc += textureGrad(map, vec2(0.5) + rSpoke * ca - perp * sa, rDx, rDy) * wt;
              }
              rCol = rAcc;
            }
            diffuseColor *= rCol;
          #endif`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#ifdef USE_NORMALMAP_TANGENTSPACE
            vec3 mapN = texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0;
            mapN.xy *= normalScale * (1.0 - smoothstep(0.10, 0.65, uSpinBlur) * 0.78);
            normal = normalize(tbn * mapN);
          #endif`,
        )
        .replace(
          "#include <emissivemap_fragment>",
          `float discH = clamp((uBrakeHeat - 0.38) / 0.62, 0.0, 1.0);
          float discOnset = clamp((uBrakeHeat - 0.26) / 0.74, 0.0, 1.0);
          float emDrive = max(totalEmissiveRadiance.r, max(totalEmissiveRadiance.g, totalEmissiveRadiance.b));
          totalEmissiveRadiance = vec3(0.0);
          if (discOnset > 0.001) {
            float rNorm = length(vRotorPos.yz) / 0.170;
            // Tightly concentrate thermal emission along the swept pad contact track (rNorm 0.62..0.92),
            // keeping inner hub hat & outer ventilated metallic disc rim cool and detailed
            float padTrack = smoothstep(0.57, 0.64, rNorm) * (1.0 - smoothstep(0.90, 0.975, rNorm));
            float emMask = 1.0;
            #ifdef USE_EMISSIVEMAP
              vec2 eUv = vEmissiveMapUv;
              vec2 eDx = dFdx(eUv), eDy = dFdy(eUv);
              emMask = textureGrad(emissiveMap, eUv, eDx, eDy).r;
              if (uSpinBlur > 0.04) {
                vec2 eSpoke = eUv - 0.5;
                float eSweep = uSpinBlur * 0.36;
                float ca = cos(eSweep), sa = sin(eSweep);
                vec2 ePerp = vec2(-eSpoke.y, eSpoke.x);
                emMask = emMask * 0.44
                  + textureGrad(emissiveMap, vec2(0.5) + eSpoke * ca + ePerp * sa, eDx, eDy).r * 0.28
                  + textureGrad(emissiveMap, vec2(0.5) + eSpoke * ca - ePerp * sa, eDx, eDy).r * 0.28;
              }
            #endif
            float rDelta = (rNorm - 0.77) / 0.120;
            float radPeak = 0.34 + 0.66 * exp(-(rDelta * rDelta));
            float scoreGrain = 0.82 + 0.18 * sin(rNorm * 140.0 + emMask * 3.0);
            float holeMask = smoothstep(0.20, 0.60, emMask);
            float bandTemp = clamp(discOnset * padTrack * radPeak * (0.58 + 0.42 * emMask), 0.0, 1.0);
            float tCherry = smoothstep(0.03, 0.36, bandTemp);
            float tOrange = smoothstep(0.34, 0.70, bandTemp);
            float tHot    = smoothstep(0.68, 0.96, bandTemp);
            // Physical carbon-carbon blackbody incandescence: 600C cherry-red -> 850C vivid molten orange -> 1000C incandescent yellow-orange
            vec3 bbCol = mix(vec3(0.62, 0.016, 0.001), vec3(1.0, 0.075, 0.004), tCherry);
            bbCol = mix(bbCol, vec3(1.0, 0.34, 0.024), tOrange);
            bbCol = mix(bbCol, vec3(1.0, 0.64, 0.14), tHot);
            // Rich linear HDR radiance so glowing rotors read unmistakably through forged spokes & caliper slots down to apex speed
            float hdrGain = 1.25 + emDrive * 0.48 + discH * 1.15;
            float bbRad = (tCherry * 0.88 + tOrange * 1.60 + tHot * 2.55) * hdrGain * scoreGrain;
            float rimCoolBleed = smoothstep(0.88, 0.975, rNorm) * (1.0 - smoothstep(0.975, 1.02, rNorm)) * discOnset * (0.68 + discH * 1.25);
            totalEmissiveRadiance = bbCol * (bbRad * padTrack * holeMask) + vec3(1.0, 0.20, 0.018) * (rimCoolBleed * holeMask);
          }`,
        );
    applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
  };
  const discMesh = new THREE.Mesh(geos.rotor, discMat);
  discMesh.name = "AR-01 / brake rotor";

  // Solid tire carcass casts the complete cylindrical wheel shadow; alloy barrel, spokes, rotor,
  // center-lock clip, rim pinstripe & spin-blur disc all sit inside the tire silhouette (-24 shadow draws across 6 cars!).
  for (const noSh of [alloyMesh, spokesMesh, spokeBlurMesh, clipMesh, discMesh, rimStripeMesh]) {
    if (!noSh) continue;
    noSh.castShadow = false;
    noSh.userData.skipShadowCast = true;
  }
  for (const noRefl of [spokeBlurMesh, clipMesh, discMesh, rimStripeMesh]) {
    if (!noRefl) continue;
    noRefl.userData.skipReflection = true;
  }

  holder.add(tireMesh, alloyMesh, spokesMesh, spokeBlurMesh, discMesh);
  if (clipMesh) holder.add(clipMesh);
  if (rimStripeMesh) holder.add(rimStripeMesh);
  holder.userData.setRimAccent = (hex) => {
    if (rimStripeMat && hex != null) rimStripeMat.color.setHex(hex);
  };

  let isWetCompound = false;
  let lastClipSide = 0;
  const applyStance = (wantRear) => {
    if (wantRear === rearStance) return;
    rearStance = wantRear;
    geos = getWheelGeometries(rearStance);
    tireMesh.geometry.dispose();
    tireMesh.geometry = geos.tire.clone();
    base = geos.tire.attributes.position.array;
    position = tireMesh.geometry.attributes.position;
    position.setUsage(THREE.DynamicDrawUsage);
    alloyMesh.geometry = geos.alloy;
    spokesMesh.geometry = geos.spokes;
    spokeBlurMesh.geometry = geos.spokeBlur;
    if (clipMesh) clipMesh.geometry = geos.centerLockClip;
    if (rimStripeMesh) rimStripeMesh.geometry = geos.rimStripe;
    tireTex = getTireTextures(rearStance);
    const pack = isWetCompound ? getWetTireTextures(rearStance) : tireTex;
    if (pack.sidewallMap) {
      sidewallMat.map = pack.sidewallMap;
      sidewallMat.normalMap = pack.sidewallNormal ?? sidewallMat.normalMap;
      sidewallMat.roughnessMap = pack.sidewallRoughness ?? sidewallMat.roughnessMap;
    }
    priorSpin = undefined;
  };
  holder.userData.flex = (spin, loadRatio, slipAngle, slipRatio, speed, slot, compression, wetness = 0) => {
    const front = slot < 2;
    if (slot >= 2 && !rearStance) applyStance(true);
    // Water fills the coarse texture and makes the shoulder reflective.
    // Shading only. Both sessions use the same physical tire.
    const wet = THREE.MathUtils.clamp(wetness, 0, 1);
    const wantWet = wet > 0.35;
    if (wantWet !== isWetCompound) {
      isWetCompound = wantWet;
      const pack = wantWet ? getWetTireTextures(rearStance) : tireTex;
      if (pack.treadMap) {
        treadMat.map = pack.treadMap;
        treadMat.normalMap = pack.treadNormal ?? treadMat.normalMap;
        treadMat.roughnessMap = pack.treadRoughness ?? treadMat.roughnessMap;
      }
      if (pack.sidewallMap) {
        sidewallMat.map = pack.sidewallMap;
        sidewallMat.normalMap = pack.sidewallNormal ?? sidewallMat.normalMap;
        sidewallMat.roughnessMap = pack.sidewallRoughness ?? sidewallMat.roughnessMap;
      }
      treadMat.normalScale.setScalar(wantWet ? 0.78 : 0.86);
    }
    treadMat.roughness = 1.0 - 0.36 * wet;
    treadMat.envMapIntensity = 0.12 + 0.55 * wet;
    if ("specularIntensity" in treadMat) treadMat.specularIntensity = 0.09 + 0.66 * wet;
    sidewallMat.roughness = 1.0 - 0.34 * wet;
    sidewallMat.envMapIntensity = 0.15 + 0.38 * wet;
    if ("specularIntensity" in sidewallMat) sidewallMat.specularIntensity = 0.18 + 0.48 * wet;

    const side = slot % 2 ? 1 : -1; // +X is left
    // Bring cross-drilled rotor proudly outboard behind slim spokes (matched to caliper!) + FIA Left-Red/Right-Blue clip
    if (side !== lastClipSide) {
      lastClipSide = side;
      discMesh.position.x = side * 0.030;
      if (clipMat) clipMat.color.setHex(side > 0 ? 0xb81e1a : 0x1b56b0);
    }
    const settle = front ? .04627 : .056898;
    // Mirror vehicle_wheel_kinematics. Apply camber in the upright frame,
    // between steering and spin, including the rear suspension.
    const bump = (compression ?? settle) - settle;
    const camber = side * ((front ? .02617994 : .01745329) + .6981317 * bump);
    holder.rotateX(-spin).rotateZ(camber).rotateX(spin);

    // Sync live tire temperature, cornering latG, compound & punctured-tire damage from player telemetry bridge
    const bridgeOk = _liveWheelBridge.active && !holder.userData.isDetachedWheel && slot >= 0 && slot < 4;
    const effTemp = explicitTemp !== null ? explicitTemp : (bridgeOk ? _liveWheelBridge.tireTemps[slot] : 75);
    const effDmg = explicitDmg !== null ? explicitDmg : (bridgeOk ? _liveWheelBridge.wheelDamage[slot] : 0);
    const effLatG = explicitLatG !== null ? explicitLatG : (bridgeOk ? _liveWheelBridge.latG : 0);
    if (explicitCompound !== null) applyCompoundUniform(explicitCompound);
    else if (bridgeOk && _liveWheelBridge.compound !== null) applyCompoundUniform(_liveWheelBridge.compound);
    tireTemp.value = effTemp;
    tireMarbles.value = Math.max(explicitMarbles !== null ? explicitMarbles : 0, bridgeOk ? _liveWheelBridge.marbles : 0);

    // Quasi-static carcass displacement from the kernel's 200 kN/m tire spring + lateral roll flex + punctured flat sag
    const load = THREE.MathUtils.clamp(loadRatio * (1350 * 9.81 / 4), 0, 9000);
    const deflection = load / 200000;
    const flatAmt = effDmg > 0.60 ? THREE.MathUtils.clamp((effDmg - 0.60) / 0.40, 0, 1) : 0;
    const flatDefl = deflection + flatAmt * 0.024;
    const flat = -.33 + flatDefl;
    const latRoll = -THREE.MathUtils.clamp(effLatG, -3.5, 3.5) * 0.0036 * Math.min(1, load / 3200);
    const lateral = -Math.tanh(slipAngle * 6) * deflection * .52 + latRoll;
    const shear = Math.tanh(slipRatio * 6) * deflection * .35;
    // Buckled rim wobble when corner wheel is severely damaged/punctured
    const rimWobble = flatAmt > 0 ? Math.sin(spin + slot * 1.4) * 0.036 * flatAmt : 0;
    alloyMesh.rotation.z = rimWobble;
    spokesMesh.rotation.z = rimWobble;
    spokeBlurMesh.rotation.z = rimWobble;
    if (clipMesh) clipMesh.rotation.z = rimWobble;

    // Sidewall branding stays razor-sharp below 15 m/s (54 km/h); brushed-metal radial spoke blur ramps
    // smoothly across 54..115 km/h (15..32 m/s) with tangential rotational streak smoothing across 100..260 km/h
    // (26..68 m/s) and clean 3D-spoke hide once the radial blur disc reaches full coverage (zero alpha doubling!).
    const wheelLinSpd = Math.abs(speed * (1 + slipRatio));
    shutter.value = THREE.MathUtils.smoothstep(wheelLinSpd, 15.0, 38.0) * 0.82;
    spinBlur.value = THREE.MathUtils.smoothstep(wheelLinSpd, 6.0, 36.0);
    spinFast.value = THREE.MathUtils.smoothstep(wheelLinSpd, 26.0, 68.0);
    const blurMix = THREE.MathUtils.smoothstep(wheelLinSpd, 15.0, 32.0);
    const spokeAlpha = 1.0 - THREE.MathUtils.smoothstep(wheelLinSpd, 21.0, 31.0);
    spokeVis.value = spokeAlpha;
    spokesMesh.visible = spokeAlpha > 0.02;
    blurAlpha.value = blurMix;
    spokeBlurMesh.visible = blurMix > 0.01;

    // AI rival wheels skip per-frame CPU tire-carcass vertex deformation & GPU bufferSubData uploads (saves 20 VBO uploads/frame!)
    if (isRival) return;

    // Fast zero-upload skip when tire is completely unloaded & already pristine (e.g. AI rival rolling wheels)
    if (load === 0 && flatAmt === 0 && priorLoad === 0 && priorFlatAmt === 0) return;
    if (spin === priorSpin && camber === priorCamber && load === priorLoad &&
        lateral === priorLateral && shear === priorShear && flatAmt === priorFlatAmt) return;
    priorSpin = spin; priorCamber = camber; priorLoad = load;
    priorLateral = lateral; priorShear = shear; priorFlatAmt = flatAmt;
    const c = Math.cos(spin), s = Math.sin(spin);
    const dst = position.array;
    dst.set(base);
    const wScale = geos.widthScale;
    const shStart = 0.112 * wScale;
    const shSpan = 0.044 * wScale;
    for (let i = 0; i < base.length; i += 3) {
      const x = base[i], y = c * base[i+1] - s * base[i+2];
      if (y > -.218) continue;
      const edge = THREE.MathUtils.smoothstep(-y, .218, .31);
      const shoulder = Math.max(0, (Math.abs(x) - shStart) / shSpan);
      const wobblePinch = flatAmt > 0 ? Math.sin(spin * 2.0 + base[i+2] * 9.0) * 0.008 * flatAmt * edge : 0;
      const offset = (load > 0 || flatAmt > 0) ? Math.max(0, flat - y - camber * x) : 0;
      dst[i] += edge * (Math.sign(x) * shoulder * flatDefl * .43 + lateral) + wobblePinch;
      dst[i+1] += c * offset + s * shear * edge;
      dst[i+2] += -s * offset + c * shear * edge;
    }
    position.needsUpdate = true;
  };

  // Zero-allocation incandescent blackbody thermal driver (strictly dark metallic below 0.38!)
  holder.userData.setBrakeGlow = (heat) => {
    const h = heat <= 0 ? 0 : heat >= 1 ? 1 : heat;
    brakeHeat.value = h;
    const discH = h > 0.38 ? (h - 0.38) / 0.62 : 0;
    discMat.emissiveIntensity = discH > 0 ? Math.pow(discH, 1.35) * 4.5 : 0;
  };
  holder.userData.setTireDirt = (dirt) => {
    tireDirt.value = dirt <= 0 ? 0 : dirt >= 1 ? 1 : dirt;
  };
  holder.userData.setTireMarbles = (marbles) => {
    explicitMarbles = Number.isFinite(marbles) ? THREE.MathUtils.clamp(marbles, 0, 1) : null;
    if (explicitMarbles !== null) tireMarbles.value = explicitMarbles;
  };
  holder.userData.setTireTemp = (tempC) => {
    explicitTemp = Number.isFinite(tempC) ? tempC : null;
    if (explicitTemp !== null) tireTemp.value = explicitTemp;
  };
  holder.userData.setWheelDamage = (dmg) => {
    explicitDmg = Number.isFinite(dmg) ? THREE.MathUtils.clamp(dmg, 0, 1) : null;
  };
  holder.userData.setLatG = (g) => {
    explicitLatG = Number.isFinite(g) ? g : null;
  };
  holder.userData.setFlatSpot = (angle = 0, severity = 0) => {
    const a = Number.isFinite(angle) ? angle : 0;
    const s = Number.isFinite(severity) ? THREE.MathUtils.clamp(severity, 0, 1) : 0;
    flatSpot.value.set(a, s);
  };
  holder.userData.setCompound = (compound = null) => {
    explicitCompound = compound ? String(compound).toLowerCase() : null;
    applyCompoundUniform(explicitCompound);
  };

  return holder;
}

// ---------------------------------------------------------------------------
// Live 512×256 High-DPI Pro F1 / MoTeC OLED Steering-Wheel Telemetry (~20 Hz)
// Zero per-frame heap allocations via hoisted frozen palettes & layout table.
// ---------------------------------------------------------------------------
const PAL_HOT = Object.freeze({ bg: "#430d0c", border: "#ff3022", fg: "#ff9286" });
const PAL_WARM = Object.freeze({ bg: "#3a2506", border: "#ffb420", fg: "#ffd876" });
const PAL_OPT = Object.freeze({ bg: "#093224", border: "#22e88c", fg: "#82f8c2" });
const PAL_COLD = Object.freeze({ bg: "#0b2746", border: "#1e8eff", fg: "#82ccff" });
const OLED_TILE_W = 79;
const OLED_TILE_H = 39;
const OLED_TILE_GAP = 6;
const OLED_TILE_LAYOUT = Object.freeze([
  Object.freeze({ tag: "FL", x: 338, y: 108 }),
  Object.freeze({ tag: "FR", x: 338 + OLED_TILE_W + OLED_TILE_GAP, y: 108 }),
  Object.freeze({ tag: "RL", x: 338, y: 108 + OLED_TILE_H + OLED_TILE_GAP }),
  Object.freeze({ tag: "RR", x: 338 + OLED_TILE_W + OLED_TILE_GAP, y: 108 + OLED_TILE_H + OLED_TILE_GAP }),
]);

function createOledDisplay() {
  const res = makeCanvas(512, 256);
  if (!res) return null;
  const { cv, ctx } = res;
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;

  // Bake static MoTeC OLED bezel, card frames, dividers & static labels ONCE onto an offscreen canvas
  // so 60 Hz live redraws only blit the cached backdrop + paint dynamic telemetry digits & bars!
  const drawStaticBackdrop = (c) => {
    c.fillStyle = "#02060b";
    c.fillRect(0, 0, 512, 256);
    // Subtle top RPM track trough
    c.fillStyle = "#070e17";
    c.fillRect(8, 6, 496, 20);
    // Left top Speed card frame
    c.fillStyle = "#060d15";
    c.fillRect(10, 30, 164, 88);
    c.strokeStyle = "#162638";
    c.lineWidth = 1.5;
    c.strokeRect(10.75, 30.75, 162.5, 86.5);
    // Left bottom Lap/RPM card frame + static "LAP" label
    c.fillStyle = "#060d15";
    c.fillRect(10, 124, 164, 68);
    c.strokeStyle = "#162638";
    c.strokeRect(10.75, 124.75, 162.5, 66.5);
    c.font = "800 13px 'Segoe UI', Arial, sans-serif";
    c.textAlign = "left";
    c.textBaseline = "middle";
    c.fillStyle = "#6c8ea8";
    c.fillText("LAP", 18, 138);
    // Bottom-right Throttle card frame + static "THR" label
    c.fillStyle = "#082016";
    c.fillRect(352, 200, 150, 46);
    c.strokeStyle = "#123b2b";
    c.lineWidth = 1.5;
    c.strokeRect(352.75, 200.75, 148.5, 44.5);
    c.textAlign = "right";
    c.fillStyle = "#85f4be";
    c.font = "800 12px 'Segoe UI', Arial, sans-serif";
    c.fillText("THR", 496, 210);
    // Bottom-left Brake card base fill + static "BRK" label (dynamic border overdrawn only when >= 700°C)
    c.fillStyle = "#220a0e";
    c.fillRect(10, 200, 150, 46);
    c.strokeStyle = "#3f141b";
    c.strokeRect(10.75, 200.75, 148.5, 44.5);
    c.textAlign = "left";
    c.fillStyle = "#ff8a80";
    c.font = "800 12px 'Segoe UI', Arial, sans-serif";
    c.fillText("BRK", 16, 210);
  };
  const canBlitBg = typeof ctx.drawImage === "function";
  const bgRes = canBlitBg ? makeCanvas(512, 256) : null;
  if (bgRes) drawStaticBackdrop(bgRes.ctx);

  let lastDrawTime = -10, previousSample = -10;
  let lastUrgentKey = -1;
  let lastKey = "";
  const tileTemps = new Int16Array(4);
  const tileCore = new Int16Array(4);
  const tileGrip = new Int16Array(4);
  const tileFlat = new Int16Array(4);
  const brkCorners = new Int16Array(4);

  const formatLap = (ms) => {
    if (!Number.isFinite(ms) || ms < 0) return "0:00.00";
    const totalCs = Math.floor(ms / 10);
    const cs = totalCs % 100;
    const totalSec = Math.floor(totalCs / 100);
    const sec = totalSec % 60;
    const min = Math.floor(totalSec / 60);
    return `${min}:${sec < 10 ? "0" : ""}${sec}.${cs < 10 ? "0" : ""}${cs}`;
  };

  const formatGap = (g, prefixSign = "") => {
    if (typeof g === "string" && g.length) return g;
    if (!Number.isFinite(g)) return "--.--";
    const v = Math.abs(g);
    if (v >= 99.9) return `${prefixSign}99.9s`;
    return `${prefixSign}${v.toFixed(2)}s`;
  };

  const dmgZoneVal = (zones, key, idxFallback = -1) => {
    if (!zones) return 0;
    if (Array.isArray(zones) || ArrayBuffer.isView(zones)) {
      if (idxFallback >= 0 && idxFallback < zones.length) {
        const v = zones[idxFallback];
        return Number.isFinite(v) ? THREE.MathUtils.clamp(v, 0, 1.5) : 0;
      }
      return 0;
    }
    const raw = zones[key];
    if (raw === true || raw === "detached") return 1.2;
    return Number.isFinite(raw) ? THREE.MathUtils.clamp(raw, 0, 1.5) : 0;
  };

  const dmgColor = (v) => {
    if (v >= 0.98) return "#36404d"; // detached
    if (v >= 0.48) return "#ff2e20"; // red critical
    if (v >= 0.14) return "#ffb624"; // amber damaged
    return "#1ee886"; // green intact
  };

  const dmgStroke = (v) => {
    if (v >= 0.98) return "#ff3628";
    if (v >= 0.48) return "#ff786a";
    if (v >= 0.14) return "#ffe078";
    return "#6cf8b4";
  };

  const compBadgeMeta = (comp) => {
    switch (comp) {
      case "soft": return { lbl: "SOFT", bg: "#dc2420", fg: "#ffffff" };
      case "medium": return { lbl: "MED", bg: "#f2c21a", fg: "#0b0e12" };
      case "hard": return { lbl: "HARD", bg: "#e6ecf4", fg: "#0b0e12" };
      case "inter": return { lbl: "INT", bg: "#1ec45a", fg: "#04120a" };
      case "wet": return { lbl: "WET", bg: "#1d82e8", fg: "#ffffff" };
      default: return null;
    }
  };

  const ersModeMeta = (mode) => {
    switch (mode) {
      case "OTS": return { lbl: "OTS", bg: "#a442ff", fg: "#ffffff" };
      case "DEP": return { lbl: "DEP", bg: "#18d4ff", fg: "#030b12" };
      case "HARV": return { lbl: "HARV", bg: "#1ee886", fg: "#04120a" };
      default: return { lbl: "BAL", bg: "#203448", fg: "#b8d4ec" };
    }
  };

  const tireColor = (tempC) => {
    if (tempC > 115) return PAL_HOT;
    if (tempC >= 100) return PAL_WARM;
    if (tempC >= 60) return PAL_OPT;
    return PAL_COLD;
  };

  const brakeDotColor = (tempC) => {
    if (tempC >= 700) return "#ff4820";
    if (tempC >= 460) return "#ffb424";
    if (tempC >= 260) return "#22e88c";
    return "#3494ff";
  };

  const drawPill = (x, y, w, h, label, active, activeBg, activeFg) => {
    ctx.fillStyle = active ? activeBg : "#0c1520";
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = active ? activeBg : "#1b2c3e";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + 0.75, y + 0.75, w - 1.5, h - 1.5);
    ctx.fillStyle = active ? activeFg : "#4b647d";
    ctx.font = "900 14px 'Segoe UI', Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + w * 0.5, y + h * 0.5 + 0.5, w - 6);
  };

  const draw = (
    rpm, speedMs, gear, brake, throttle, wetness, timeSec,
    unit = "km/h", lock = false, preLock = false, wet = false, extra = null,
    minInterval = 0.016,
  ) => {
    const advancing = timeSec > previousSample;
    previousSample = timeSec;
    const gCode = gear === "N" ? 15 : ((Number(gear) || 0) + 2) & 15;
    const urgentKey = gCode
      | ((lock ? 1 : 0) << 4)
      | ((preLock ? 1 : 0) << 5)
      | (((extra?.mfdPage ?? 0) & 7) << 6)
      | ((extra?.pitLimiter ? 1 : 0) << 9)
      | ((extra?.drs ? 1 : 0) << 10);
    const urgentChange = urgentKey !== lastUrgentKey;
    if (advancing && !urgentChange && timeSec - lastDrawTime < minInterval) return;
    lastUrgentKey = urgentKey;
    const indicated = Math.round(Math.max(0, speedMs) * (unit === "mph" ? 2.236936 : 3.6));
    const rpmRound = Math.round(rpm);
    const gearStr = gear === 0 ? "R" : gear === "N" ? "N" : String(gear ?? 1);
    const cueRpm = (extra && typeof extra.shiftCueRpm === "number" && Number.isFinite(extra.shiftCueRpm) && extra.shiftCueRpm >= 3000)
      ? extra.shiftCueRpm
      : 7200;
    const pitLim = Boolean(extra?.pitLimiter);
    const lchMode = Boolean(extra?.launchMode);
    const lchOk = Boolean(lchMode && extra?.launchOk);
    const pitWave = pitLim ? (Math.floor(timeSec * 8) & 1) : 0;
    const flash = !pitLim && rpm >= cueRpm && Math.sin(timeSec * 38) > 0;
    const isWet = Boolean(wet || wetness > .35);
    const accel = Math.round(THREE.MathUtils.clamp(throttle, 0, 1) * 144);
    const stop = Math.round(THREE.MathUtils.clamp(brake, 0, 1) * 144);
    const rpmFrac = THREE.MathUtils.clamp((rpm - 1500) / Math.max(1500, cueRpm + 300 - 1500), 0, 1);

    const delta = extra && Number.isFinite(extra.delta) ? extra.delta : null;
    const lapTimeMs = extra && Number.isFinite(extra.lapTimeMs) ? extra.lapTimeMs : null;
    const temps = extra?.tireTemps;
    // SimStateV1 slot order: 0=FR, 1=FL, 2=RR, 3=RL
    const tFR = Math.round(Number.isFinite(temps?.[0]) ? temps[0] : 22);
    const tFL = Math.round(Number.isFinite(temps?.[1]) ? temps[1] : 22);
    const tRR = Math.round(Number.isFinite(temps?.[2]) ? temps[2] : 22);
    const tRL = Math.round(Number.isFinite(temps?.[3]) ? temps[3] : 22);
    const coreArr = extra?.tireCoreC;
    const hasCore = Boolean(coreArr && coreArr.length >= 4);
    if (hasCore) {
      tileCore[0] = Math.round(Number.isFinite(coreArr[1]) ? coreArr[1] : tFL);
      tileCore[1] = Math.round(Number.isFinite(coreArr[0]) ? coreArr[0] : tFR);
      tileCore[2] = Math.round(Number.isFinite(coreArr[3]) ? coreArr[3] : tRL);
      tileCore[3] = Math.round(Number.isFinite(coreArr[2]) ? coreArr[2] : tRR);
    }
    const gripArr = extra?.tireGrip;
    const hasGrip = Boolean(gripArr && gripArr.length >= 4);
    if (hasGrip) {
      // Quantize grip 0..100 in 5% steps for crisp micro-bar & clean dirty-key gating
      tileGrip[0] = Math.round(THREE.MathUtils.clamp(Number.isFinite(gripArr[1]) ? gripArr[1] : 1, 0, 1) * 20) * 5;
      tileGrip[1] = Math.round(THREE.MathUtils.clamp(Number.isFinite(gripArr[0]) ? gripArr[0] : 1, 0, 1) * 20) * 5;
      tileGrip[2] = Math.round(THREE.MathUtils.clamp(Number.isFinite(gripArr[3]) ? gripArr[3] : 1, 0, 1) * 20) * 5;
      tileGrip[3] = Math.round(THREE.MathUtils.clamp(Number.isFinite(gripArr[2]) ? gripArr[2] : 1, 0, 1) * 20) * 5;
    } else {
      tileGrip[0] = tileGrip[1] = tileGrip[2] = tileGrip[3] = 100;
    }
    const flatArr = extra?.flatSpots;
    if (flatArr && flatArr.length >= 4) {
      tileFlat[0] = Math.round(THREE.MathUtils.clamp(Number.isFinite(flatArr[1]) ? flatArr[1] : 0, 0, 1) * 100);
      tileFlat[1] = Math.round(THREE.MathUtils.clamp(Number.isFinite(flatArr[0]) ? flatArr[0] : 0, 0, 1) * 100);
      tileFlat[2] = Math.round(THREE.MathUtils.clamp(Number.isFinite(flatArr[3]) ? flatArr[3] : 0, 0, 1) * 100);
      tileFlat[3] = Math.round(THREE.MathUtils.clamp(Number.isFinite(flatArr[2]) ? flatArr[2] : 0, 0, 1) * 100);
    } else {
      tileFlat[0] = tileFlat[1] = tileFlat[2] = tileFlat[3] = 0;
    }
    const mfdPage = extra && (extra.mfdPage === 1 || extra.mfdPage === 2) ? extra.mfdPage : 0;
    const ersSoc = extra && Number.isFinite(extra.ersSoc) ? THREE.MathUtils.clamp(extra.ersSoc, 0, 1) : 0.85;
    const ersSocQ = Math.round(ersSoc * 50) * 2;
    const ersMode = extra?.ersMode || (extra?.otsActive ? "OTS" : "BAL");
    const racePos = extra?.racePos ?? null;
    const gapAhead = extra?.raceGapAhead ?? null;
    const gapBehind = extra?.raceGapBehind ?? null;
    const hasRaceGaps = racePos != null || gapAhead != null || gapBehind != null;
    const compKey = extra?.compound ? String(extra.compound).toLowerCase() : "";
    const dmgZones = extra?.damageZones ?? null;

    const drsOn = Boolean(extra?.drs);
    const tcOn = Boolean(extra?.tcActive);
    const absOn = Boolean(extra?.absActive || (preLock && !lock));
    const rawBias = extra && Number.isFinite(extra.brakeBias) ? extra.brakeBias : 57.5;
    const bbalPct = rawBias <= 1.5 ? rawBias * 100 : rawBias;
    const bbalQ = Math.round(THREE.MathUtils.clamp(bbalPct, 40, 75) * 2) * 0.5;
    const draftLvl = extra && Number.isFinite(extra.draftLevel) ? THREE.MathUtils.clamp(extra.draftLevel, 0, 1) : 0;
    const otsOn = Boolean(extra?.otsActive || draftLvl > 0.16);
    const otsLabel = extra?.otsActive ? "OTS" : "TOW";

    // Support both real per-corner brakeTempC array [FL, FR, RL, RR] and legacy scalar brakeTempC
    const rawBrkCorners = extra?.brakeTempCorners ?? (extra?.brakeTempC && typeof extra.brakeTempC.length === "number" && extra.brakeTempC.length >= 4 ? extra.brakeTempC : null);
    const hasBrkCorners = Boolean(rawBrkCorners);
    let brkTempC;
    if (hasBrkCorners) {
      let peakB = 80;
      for (let i = 0; i < 4; i++) {
        const v = Number.isFinite(rawBrkCorners[i]) ? THREE.MathUtils.clamp(rawBrkCorners[i], 80, 1150) : 140;
        const q = Math.round(v / 10) * 10;
        brkCorners[i] = q;
        if (q > peakB) peakB = q;
      }
      brkTempC = peakB;
    } else {
      brkTempC = extra && Number.isFinite(extra.brakeTempC)
        ? Math.round(THREE.MathUtils.clamp(extra.brakeTempC, 80, 1150))
        : Math.round(140 + THREE.MathUtils.clamp(brake, 0, 1) * 420);
      brkCorners[0] = brkCorners[1] = brkCorners[2] = brkCorners[3] = Math.round(brkTempC / 10) * 10;
    }
    const brkTempQ = Math.round(brkTempC / 10) * 10;
    const brkKey = hasBrkCorners ? `${brkCorners[0]},${brkCorners[1]},${brkCorners[2]},${brkCorners[3]}` : String(brkTempQ);
    const gripKey = hasGrip ? `${tileGrip[0]},${tileGrip[1]},${tileGrip[2]},${tileGrip[3]}` : hasCore ? `${tileCore[0]},${tileCore[1]},${tileCore[2]},${tileCore[3]}` : "";
    const flatKey = mfdPage === 1 ? `${tileFlat[0]},${tileFlat[1]},${tileFlat[2]},${tileFlat[3]}` : "";
    const gapKey = hasRaceGaps
      ? `${racePos ?? ""}|${typeof gapAhead === "number" ? Math.round(gapAhead * 100) : (gapAhead ?? "")}|${typeof gapBehind === "number" ? Math.round(gapBehind * 100) : (gapBehind ?? "")}`
      : "";
    let dmgKey = "";
    if (mfdPage === 2 && dmgZones) {
      const dFwL = Math.round(dmgZoneVal(dmgZones, "front_wing_L", 0) * 10);
      const dFwR = Math.round(dmgZoneVal(dmgZones, "front_wing_R", 1) * 10);
      const dNose = Math.round(dmgZoneVal(dmgZones, "nose_cone", 2) * 10);
      const dSpL = Math.round(dmgZoneVal(dmgZones, "sidepod_L", 3) * 10);
      const dSpR = Math.round(dmgZoneVal(dmgZones, "sidepod_R", 4) * 10);
      const dRw = Math.round(dmgZoneVal(dmgZones, "rear_wing", 5) * 10);
      const dEng = Math.round(dmgZoneVal(dmgZones, "engine_cover", 6) * 10);
      const dDiff = Math.round(dmgZoneVal(dmgZones, "diffuser", 7) * 10);
      const dW = `${Math.round(dmgZoneVal(dmgZones, "wheel_FL") * 10)},${Math.round(dmgZoneVal(dmgZones, "wheel_FR") * 10)},${Math.round(dmgZoneVal(dmgZones, "wheel_RL") * 10)},${Math.round(dmgZoneVal(dmgZones, "wheel_RR") * 10)}`;
      dmgKey = `${dFwL},${dFwR},${dNose},${dSpL},${dSpR},${dRw},${dEng},${dDiff}|${dW}`;
    }

    const deltaQ = delta === null ? "N" : Math.round(delta * 100);
    const lapQ = lapTimeMs === null ? -1 : Math.floor(lapTimeMs / 50);
    const key = `${mfdPage}|${gearStr}|${indicated}|${unit}|${Math.round(rpmRound / 40)}|${stop}|${accel}|${flash}|${pitLim}|${pitWave}|${lchMode}|${lchOk}|${Math.round(cueRpm / 50)}|${lock}|${preLock}|${isWet}|${drsOn}|${tcOn}|${absOn}|${otsOn}|${otsLabel}|${bbalQ}|${brkKey}|${deltaQ}|${lapQ}|${tFL},${tFR},${tRL},${tRR}|${gripKey}|${ersSocQ}|${ersMode}|${gapKey}|${compKey}|${flatKey}|${dmgKey}`;
    lastDrawTime = timeSec;
    if (key === lastKey) return;
    lastKey = key;

    // 1. Base backdrop + Top 24-segment progressive RPM LED bar (shared across all 3 MFD pages)
    if (mfdPage === 0) {
      if (bgRes) ctx.drawImage(bgRes.cv, 0, 0);
      else drawStaticBackdrop(ctx);
    } else {
      ctx.fillStyle = "#02060b";
      ctx.fillRect(0, 0, 512, 256);
      ctx.fillStyle = "#070e17";
      ctx.fillRect(8, 6, 496, 20);
    }

    const segs = 24;
    const litSegs = rpm < 1500 ? 0 : Math.max(1, Math.round(rpmFrac * segs));
    const segGap = 2;
    const segW = (492 - segGap * (segs - 1)) / segs;
    for (let i = 0; i < segs; i++) {
      const sx = 10 + i * (segW + segGap);
      const segRpm = 1500 + (i / (segs - 1)) * Math.max(1500, cueRpm + 300 - 1500);
      if (pitLim) {
        ctx.fillStyle = ((i + pitWave) & 1) === 0 ? "#ffb624" : "#19e8ff";
      } else if (flash) {
        ctx.fillStyle = "#19e8ff";
      } else if (i < litSegs) {
        ctx.fillStyle = segRpm < cueRpm * 0.75 ? "#18e882" : segRpm < cueRpm * 0.89 ? "#ffcc24" : segRpm < cueRpm ? "#ff2f22" : "#19e8ff";
      } else {
        ctx.fillStyle = "#0d1622";
      }
      ctx.fillRect(sx, 8, segW, 16);
    }

    tileTemps[0] = tFL;
    tileTemps[1] = tFR;
    tileTemps[2] = tRL;
    tileTemps[3] = tRR;

    // =========================================================================
    // MFD PAGE 1: TYRE + BRAKE THERMAL & GRIP MONITOR
    // =========================================================================
    if (mfdPage === 1) {
      // Compact top telemetry header bar (Page badge | Gear & Speed | Compound badge)
      ctx.fillStyle = "#08121d";
      ctx.fillRect(10, 30, 492, 26);
      ctx.strokeStyle = "#1a3046";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(10.75, 30.75, 490.5, 24.5);
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#18d4ff";
      ctx.font = "900 13px 'Segoe UI', Arial, sans-serif";
      ctx.fillText("P2 · TYRE+BRK", 18, 43);
      ctx.textAlign = "center";
      ctx.fillStyle = "#f2f7fc";
      ctx.font = "900 15px 'Segoe UI', Arial, sans-serif";
      ctx.fillText(`G${gearStr}   ${indicated} ${unit.toUpperCase()}   BB ${bbalQ.toFixed(1)}%`, 256, 43, 250);
      const cb = compBadgeMeta(compKey);
      if (cb) {
        ctx.fillStyle = cb.bg;
        ctx.fillRect(436, 34, 60, 18);
        ctx.fillStyle = cb.fg;
        ctx.font = "900 12px 'Segoe UI', Arial, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(cb.lbl, 466, 43.5);
      }

      // 4 expanded corner cards (2×2 grid: FL, FR top; RL, RR bottom)
      const tags = ["FL", "FR", "RL", "RR"];
      for (let i = 0; i < 4; i++) {
        const col = i & 1;
        const row = i >> 1;
        const cx = 10 + col * 249;
        const cy = 62 + row * 94;
        const cw = 243;
        const ch = 88;
        const surfC = tileTemps[i];
        const coreC = hasCore ? tileCore[i] : Math.max(20, surfC - 4);
        const gripPct = tileGrip[i];
        const fsPct = tileFlat[i];
        const rotC = brkCorners[i];
        const pal = tireColor(surfC);

        ctx.fillStyle = "#060e16";
        ctx.fillRect(cx, cy, cw, ch);
        ctx.strokeStyle = pal.border;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(cx + 0.75, cy + 0.75, cw - 1.5, ch - 1.5);

        // Corner tag + surface °C + core °C
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillStyle = pal.border;
        ctx.font = "900 15px 'Segoe UI', Arial, sans-serif";
        ctx.fillText(tags[i], cx + 8, cy + 16);
        ctx.fillStyle = pal.fg;
        ctx.font = "900 28px 'Segoe UI', Arial, sans-serif";
        ctx.fillText(`${surfC}°`, cx + 38, cy + 20, 68);
        ctx.fillStyle = "#88aac4";
        ctx.font = "800 12px 'Segoe UI', Arial, sans-serif";
        ctx.fillText(`CORE ${coreC}°C`, cx + 112, cy + 15, 122);

        // Flat-spot % readout
        ctx.fillStyle = fsPct >= 40 ? "#ff3828" : fsPct >= 15 ? "#ffb624" : "#6c8ea8";
        ctx.font = "800 12px 'Segoe UI', Arial, sans-serif";
        ctx.fillText(`FLAT ${fsPct}%`, cx + 112, cy + 32, 122);

        // Grip % bar
        ctx.fillStyle = "#7ba2bf";
        ctx.font = "800 11px 'Segoe UI', Arial, sans-serif";
        ctx.fillText("GRIP", cx + 8, cy + 51);
        ctx.fillStyle = "#0b1622";
        ctx.fillRect(cx + 44, cy + 46, 146, 10);
        ctx.fillStyle = gripPct < 45 ? "#ff3828" : gripPct < 72 ? "#ffb824" : "#22e88c";
        ctx.fillRect(cx + 44, cy + 46, Math.round(146 * (gripPct * 0.01)), 10);
        ctx.textAlign = "right";
        ctx.fillStyle = "#e6f2fb";
        ctx.fillText(`${gripPct}%`, cx + cw - 8, cy + 51);

        // Rotor °C bar
        ctx.textAlign = "left";
        ctx.fillStyle = "#ff8a80";
        ctx.fillText("BRK", cx + 8, cy + 72);
        const rFrac = THREE.MathUtils.clamp((rotC - 80) / 920, 0.04, 1);
        ctx.fillStyle = "#190c10";
        ctx.fillRect(cx + 44, cy + 67, 146, 10);
        ctx.fillStyle = brakeDotColor(rotC);
        ctx.fillRect(cx + 44, cy + 67, Math.round(146 * rFrac), 10);
        ctx.textAlign = "right";
        ctx.fillStyle = rotC >= 700 ? "#ff6838" : "#d8e6f4";
        ctx.fillText(`${rotC}°`, cx + cw - 8, cy + 72);
      }

      tex.needsUpdate = true;
      return;
    }

    // =========================================================================
    // MFD PAGE 2: TOP-DOWN AR-01 CHASSIS & AERO DAMAGE SCHEMATIC
    // =========================================================================
    if (mfdPage === 2) {
      ctx.fillStyle = "#08121d";
      ctx.fillRect(10, 30, 492, 26);
      ctx.strokeStyle = "#1a3046";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(10.75, 30.75, 490.5, 24.5);
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#ffb624";
      ctx.font = "900 13px 'Segoe UI', Arial, sans-serif";
      ctx.fillText("P3 · DAMAGE", 18, 43);
      ctx.textAlign = "center";
      ctx.fillStyle = "#f2f7fc";
      ctx.font = "900 15px 'Segoe UI', Arial, sans-serif";
      ctx.fillText(`G${gearStr}   ${indicated} ${unit.toUpperCase()}`, 256, 43);

      const dFwL = dmgZoneVal(dmgZones, "front_wing_L", 0);
      const dFwR = dmgZoneVal(dmgZones, "front_wing_R", 1);
      const dNose = dmgZoneVal(dmgZones, "nose_cone", 2);
      const dSpL = dmgZoneVal(dmgZones, "sidepod_L", 3);
      const dSpR = dmgZoneVal(dmgZones, "sidepod_R", 4);
      const dRw = dmgZoneVal(dmgZones, "rear_wing", 5);
      const dEng = dmgZoneVal(dmgZones, "engine_cover", 6);
      const dDiff = dmgZoneVal(dmgZones, "diffuser", 7);
      const dFl = dmgZoneVal(dmgZones, "floor", 8);
      const dWFL = dmgZoneVal(dmgZones, "wheel_FL");
      const dWFR = dmgZoneVal(dmgZones, "wheel_FR");
      const dWRL = dmgZoneVal(dmgZones, "wheel_RL");
      const dWRR = dmgZoneVal(dmgZones, "wheel_RR");

      const maxDmg = Math.max(dFwL, dFwR, dNose, dSpL, dSpR, dRw, dEng, dDiff, dFl, dWFL, dWFR, dWRL, dWRR);
      ctx.textAlign = "right";
      ctx.fillStyle = maxDmg >= 0.48 ? "#ff3828" : maxDmg >= 0.14 ? "#ffb624" : "#1ee886";
      ctx.font = "900 13px 'Segoe UI', Arial, sans-serif";
      ctx.fillText(maxDmg >= 0.48 ? "BOX · DAMAGE" : maxDmg >= 0.14 ? "CAUTION" : "ALL OK", 494, 43);

      // Center schematic box (x = 152..360, y = 62..246)
      ctx.fillStyle = "#050b12";
      ctx.fillRect(152, 62, 208, 184);
      ctx.strokeStyle = "#162638";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(152.75, 62.75, 206.5, 182.5);

      const drawZoneRect = (x, y, w, h, val) => {
        ctx.fillStyle = dmgColor(val);
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = dmgStroke(val);
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        if (val >= 0.98) {
          ctx.beginPath();
          ctx.moveTo(x + 2, y + 2); ctx.lineTo(x + w - 2, y + h - 2);
          ctx.moveTo(x + w - 2, y + 2); ctx.lineTo(x + 2, y + h - 2);
          ctx.stroke();
        }
      };

      const cx = 256;
      // Front wing L / R & Nose cone (top = front of AR-01)
      drawZoneRect(cx - 56, 70, 44, 16, dFwL);
      drawZoneRect(cx + 12, 70, 44, 16, dFwR);
      drawZoneRect(cx - 12, 68, 24, 34, dNose);
      // Front wheels FL / FR
      drawZoneRect(cx - 64, 96, 18, 30, dWFL);
      drawZoneRect(cx + 46, 96, 18, 30, dWFR);
      // Survival cell & floor spine
      drawZoneRect(cx - 18, 102, 36, 46, dFl);
      // Sidepods L / R
      drawZoneRect(cx - 46, 126, 26, 54, dSpL);
      drawZoneRect(cx + 20, 126, 26, 54, dSpR);
      // Engine cover
      drawZoneRect(cx - 18, 148, 36, 54, dEng);
      // Rear wheels RL / RR
      drawZoneRect(cx - 66, 184, 22, 34, dWRL);
      drawZoneRect(cx + 44, 184, 22, 34, dWRR);
      // Diffuser & Rear wing
      drawZoneRect(cx - 26, 204, 52, 16, dDiff);
      drawZoneRect(cx - 54, 222, 108, 16, dRw);

      // Left & right health summary cards
      const aeroHealth = Math.round(100 * (1 - THREE.MathUtils.clamp((dFwL + dFwR + dRw + dDiff) * 0.25, 0, 1)));
      const bodyHealth = Math.round(100 * (1 - THREE.MathUtils.clamp((dNose + dSpL + dSpR + dEng) * 0.25, 0, 1)));
      const suspHealth = Math.round(100 * (1 - THREE.MathUtils.clamp(Math.max(dWFL, dWFR, dWRL, dWRR), 0, 1)));
      const drawStatCard = (x, y, label, pct) => {
        ctx.fillStyle = "#060d15";
        ctx.fillRect(x, y, 134, 56);
        ctx.strokeStyle = pct < 55 ? "#ff3828" : pct < 85 ? "#ffb624" : "#163042";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x + 0.75, y + 0.75, 132.5, 54.5);
        ctx.textAlign = "left";
        ctx.fillStyle = "#7ba2bf";
        ctx.font = "800 12px 'Segoe UI', Arial, sans-serif";
        ctx.fillText(label, x + 10, y + 16);
        ctx.textAlign = "right";
        ctx.fillStyle = pct < 55 ? "#ff4838" : pct < 85 ? "#ffc440" : "#1ee886";
        ctx.font = "900 24px 'Segoe UI', Arial, sans-serif";
        ctx.fillText(`${pct}%`, x + 124, y + 36);
      };
      drawStatCard(10, 62, "AERO", aeroHealth);
      drawStatCard(10, 126, "BODY", bodyHealth);
      drawStatCard(10, 190, "SUSP", suspHealth);
      drawStatCard(368, 62, "F-WING", Math.round(100 * (1 - THREE.MathUtils.clamp(Math.max(dFwL, dFwR), 0, 1))));
      drawStatCard(368, 126, "R-WING", Math.round(100 * (1 - THREE.MathUtils.clamp(dRw, 0, 1))));
      drawStatCard(368, 190, "ENGINE", Math.round(100 * (1 - THREE.MathUtils.clamp(dEng, 0, 1))));

      tex.needsUpdate = true;
      return;
    }

    // =========================================================================
    // MFD PAGE 0: RACE TELEMETRY (+ ERS SOC BAR & LIVE GAP AHD/BHD!)
    // =========================================================================
    // 2. Center Hero Gear Well (x = 182..330, y = 30..192) + BBAL % / PIT 80 / LAUNCH + ERS/MGU-K SOC bar
    ctx.fillStyle = pitLim ? "#2b1d05" : lchMode ? (lchOk ? "#07281a" : "#251a06") : flash ? "#083d4e" : "#071019";
    ctx.fillRect(182, 30, 148, 162);
    ctx.strokeStyle = pitLim ? "#ffb624" : lchMode ? (lchOk ? "#1cf07c" : "#ffb624") : flash ? "#19e8ff" : drsOn ? "#1cf07c" : otsOn ? "#38d8ff" : "#1f344b";
    ctx.lineWidth = 2;
    ctx.strokeRect(182, 30, 148, 162);
    if (pitLim) {
      ctx.fillStyle = "#ffb624";
      ctx.fillRect(188, 34, 136, 20);
      ctx.fillStyle = "#080b10";
      ctx.font = "900 14px 'Segoe UI', Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("PIT 80", 256, 44.5, 130);
    } else if (lchMode) {
      ctx.fillStyle = lchOk ? "#1cf07c" : "#ffb624";
      ctx.fillRect(188, 34, 136, 20);
      ctx.fillStyle = "#050d08";
      ctx.font = "900 14px 'Segoe UI', Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(lchOk ? "REV OK" : "LAUNCH", 256, 44.5, 130);
    } else {
      ctx.fillStyle = flash ? "#9ef6ff" : "#6a8ea8";
      ctx.font = "800 12px 'Segoe UI', Arial, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(flash ? "SHIFT" : `BB ${bbalQ.toFixed(1)}%`, 190, 44, 78);
      // Compact OTS / TOW slipstream indicator pill in top-right of gear well
      ctx.fillStyle = otsOn ? (extra?.otsActive ? "#a442ff" : "#18d4ff") : "#0c1622";
      ctx.fillRect(274, 35, 48, 17);
      ctx.strokeStyle = otsOn ? "#b2f2ff" : "#1b2e42";
      ctx.lineWidth = 1;
      ctx.strokeRect(274.5, 35.5, 47, 16);
      ctx.fillStyle = otsOn ? "#030b12" : "#445e76";
      ctx.font = "900 11px 'Segoe UI', Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(otsLabel, 298, 44, 44);
    }
    ctx.textAlign = "center";
    ctx.fillStyle = pitLim ? "#ffd25a" : flash ? "#19e8ff" : "#ffffff";
    ctx.font = "900 112px 'Segoe UI', Arial, sans-serif";
    ctx.fillText(gearStr, 256, 112, 134);

    // ERS/MGU-K SOC battery bar & DEP/HARV/OTS/BAL pill along bottom of gear well (y = 171..188)
    {
      const em = ersModeMeta(ersMode);
      ctx.fillStyle = em.bg;
      ctx.fillRect(187, 171, 40, 16);
      ctx.fillStyle = em.fg;
      ctx.font = "900 10px 'Segoe UI', Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(em.lbl, 207, 179.5, 36);

      // Battery track + segmented charge fill
      ctx.fillStyle = "#0b1622";
      ctx.fillRect(231, 172, 66, 14);
      ctx.strokeStyle = "#22384e";
      ctx.lineWidth = 1;
      ctx.strokeRect(231.5, 172.5, 65, 13);
      const ersFillW = Math.round(62 * ersSoc);
      ctx.fillStyle = ersMode === "OTS" ? "#c862ff"
        : ersMode === "HARV" ? "#1ef08e"
        : ersSoc < 0.16 ? "#ff3828"
        : ersSoc < 0.35 ? "#ffb624" : "#18d4ff";
      if (ersFillW > 0) ctx.fillRect(233, 174, ersFillW, 10);
      ctx.textAlign = "right";
      ctx.fillStyle = ersSoc < 0.16 ? "#ff6858" : "#c8e4f8";
      ctx.font = "800 10px 'Segoe UI', Arial, sans-serif";
      ctx.fillText(`${ersSocQ}%`, 326, 179.5, 28);
    }

    // 3. Left Column Dynamic Digits: Speed + Live Lap Time & RPM
    ctx.fillStyle = "#7ba2bf";
    ctx.font = "800 15px 'Segoe UI', Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(unit.toUpperCase(), 92, 44);
    ctx.fillStyle = "#f5f9fd";
    ctx.font = "900 68px 'Segoe UI', Arial, sans-serif";
    ctx.fillText(String(indicated), 92, 87, 152);

    ctx.font = "800 13px 'Segoe UI', Arial, sans-serif";
    ctx.textAlign = "right";
    ctx.fillStyle = rpm >= cueRpm ? "#19e8ff" : rpm >= cueRpm * 0.89 ? "#ff6b57" : "#ffd67a";
    ctx.fillText(`${rpmRound} RPM`, 166, 138, 108);
    ctx.textAlign = "center";
    ctx.fillStyle = "#e8f3fb";
    ctx.font = "900 30px 'Segoe UI', Arial, sans-serif";
    ctx.fillText(formatLap(lapTimeMs), 92, 171, 152);

    // 4. Right Column: Live Race Gaps (AI Race) OR Ghost Delta + Progress Bar (Time Trial)
    if (hasRaceGaps) {
      const posStr = typeof racePos === "number" ? `P${racePos}` : (racePos ? String(racePos) : "RACE");
      ctx.fillStyle = "#071522";
      ctx.fillRect(338, 30, 164, 72);
      ctx.strokeStyle = "#1c628a";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(338.75, 30.75, 162.5, 70.5);
      ctx.fillStyle = "#5ad4ff";
      ctx.font = "900 13px 'Segoe UI', Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(`${posStr} · GAP AHD / BHD`, 420, 42, 154);

      // Gap Ahead row
      ctx.textAlign = "left";
      ctx.fillStyle = "#7ba2bf";
      ctx.font = "800 12px 'Segoe UI', Arial, sans-serif";
      ctx.fillText("AHD", 346, 64);
      ctx.textAlign = "right";
      const isLeader = racePos === 1 && gapAhead == null;
      ctx.fillStyle = isLeader ? "#c974ff" : "#ffb627";
      ctx.font = "900 20px 'Segoe UI', Arial, sans-serif";
      ctx.fillText(isLeader ? "LEADER" : formatGap(gapAhead, "-"), 494, 64, 112);

      // Gap Behind row
      ctx.textAlign = "left";
      ctx.fillStyle = "#7ba2bf";
      ctx.font = "800 12px 'Segoe UI', Arial, sans-serif";
      ctx.fillText("BHD", 346, 88);
      ctx.textAlign = "right";
      ctx.fillStyle = gapBehind != null ? "#22f08e" : "#4e677e";
      ctx.font = "900 20px 'Segoe UI', Arial, sans-serif";
      ctx.fillText(formatGap(gapBehind, "+"), 494, 88, 112);
    } else {
      const hasDelta = delta !== null;
      const isPurple = hasDelta && delta <= -0.35;
      const isFaster = hasDelta && delta <= 0;
      const deltaCol = !hasDelta ? "#4e677e" : isPurple ? "#c974ff" : isFaster ? "#22f08e" : "#ffb627";
      const deltaBg = !hasDelta ? "#060d15" : isPurple ? "#210e30" : isFaster ? "#07261a" : "#2b1c06";
      ctx.fillStyle = deltaBg;
      ctx.fillRect(338, 30, 164, 72);
      ctx.strokeStyle = hasDelta ? deltaCol : "#162638";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(338.75, 30.75, 162.5, 70.5);
      ctx.fillStyle = "#7ba2bf";
      ctx.font = "800 13px 'Segoe UI', Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("BEST DELTA", 420, 42);
      ctx.fillStyle = deltaCol;
      ctx.font = "900 36px 'Segoe UI', Arial, sans-serif";
      const deltaText = hasDelta ? `${delta >= 0 ? "+" : ""}${delta.toFixed(2)}` : "--.--";
      ctx.fillText(deltaText, 420, 71, 152);
      // Centered graphical best/delta bar (left = gaining time, right = losing time)
      ctx.fillStyle = "#0a1420";
      ctx.fillRect(348, 90, 144, 7);
      if (hasDelta) {
        const barMag = Math.min(70, Math.round((Math.abs(delta) / 1.5) * 70));
        ctx.fillStyle = deltaCol;
        if (delta <= 0) ctx.fillRect(420 - barMag, 90, barMag, 7);
        else ctx.fillRect(420, 90, barMag, 7);
      }
      ctx.fillStyle = "#d8e6f4";
      ctx.fillRect(419, 89, 2, 9);
    }

    // 2×2 Color-coded Tire °C tiles (FL | FR top row, RL | RR bottom row) + optional grip/core strip
    for (let i = 0; i < 4; i++) {
      const tile = OLED_TILE_LAYOUT[i];
      const val = tileTemps[i];
      const tx = tile.x;
      const ty = tile.y;
      const pal = tireColor(val);
      ctx.fillStyle = pal.bg;
      ctx.fillRect(tx, ty, OLED_TILE_W, OLED_TILE_H);
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(tx + 0.75, ty + 0.75, OLED_TILE_W - 1.5, OLED_TILE_H - 1.5);
      ctx.textAlign = "left";
      ctx.fillStyle = pal.border;
      ctx.font = "800 11px 'Segoe UI', Arial, sans-serif";
      ctx.fillText(tile.tag, tx + 5, ty + 11);
      ctx.textAlign = "right";
      ctx.fillStyle = pal.fg;
      ctx.font = "900 22px 'Segoe UI', Arial, sans-serif";
      ctx.fillText(`${val}°`, tx + OLED_TILE_W - 5, ty + 23, OLED_TILE_W - 10);
      // Optional live tire grip or carcass core-temperature micro-strip along tile bottom
      if (hasGrip) {
        const gFrac = tileGrip[i] * 0.01;
        ctx.fillStyle = "#08121c";
        ctx.fillRect(tx + 4, ty + OLED_TILE_H - 6, OLED_TILE_W - 8, 3);
        ctx.fillStyle = gFrac < 0.45 ? "#ff3828" : gFrac < 0.72 ? "#ffb824" : "#22e88c";
        ctx.fillRect(tx + 4, ty + OLED_TILE_H - 6, Math.round((OLED_TILE_W - 8) * gFrac), 3);
      } else if (hasCore) {
        const cPal = tireColor(tileCore[i]);
        const cFrac = THREE.MathUtils.clamp((tileCore[i] - 20) / 110, 0.08, 1);
        ctx.fillStyle = "#08121c";
        ctx.fillRect(tx + 4, ty + OLED_TILE_H - 6, OLED_TILE_W - 8, 3);
        ctx.fillStyle = cPal.border;
        ctx.fillRect(tx + 4, ty + OLED_TILE_H - 6, Math.round((OLED_TILE_W - 8) * cFrac), 3);
      }
    }

    // 5. Bottom Telemetry Bar: Brake + Live Per-Corner Rotor °C (left), 2×2 DRS/TC/ABS/LOCK Pills (center), Throttle (right)
    if (brkTempC >= 700) {
      ctx.strokeStyle = "#ff5228";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(10.75, 200.75, 148.5, 44.5);
    }
    ctx.fillStyle = "#ff3624";
    ctx.fillRect(13, 218, Math.min(144, stop), 25);
    // Compact 2×2 per-corner brake rotor thermal indicator (FL|FR top, RL|RR bottom) beside BRK label
    if (hasBrkCorners) {
      ctx.fillStyle = brakeDotColor(brkCorners[0]);
      ctx.fillRect(46, 204, 15, 5);
      ctx.fillStyle = brakeDotColor(brkCorners[1]);
      ctx.fillRect(63, 204, 15, 5);
      ctx.fillStyle = brakeDotColor(brkCorners[2]);
      ctx.fillRect(46, 211, 15, 5);
      ctx.fillStyle = brakeDotColor(brkCorners[3]);
      ctx.fillRect(63, 211, 15, 5);
    }
    ctx.textAlign = "right";
    ctx.font = "800 12px 'Segoe UI', Arial, sans-serif";
    ctx.fillStyle = brkTempC >= 700 ? "#ff6838" : brkTempC >= 420 ? "#ffc248" : "#8fb4cf";
    ctx.fillText(`${brkTempQ}°C`, 154, 210, 74);

    // Center 2×2 motorsport status pills: DRS | TC / ABS | LOCK (or WET)
    drawPill(168, 200, 86, 21, "DRS", drsOn, "#1cf07c", "#04120a");
    drawPill(258, 200, 86, 21, "TC", tcOn, "#ffb624", "#140d02");
    drawPill(168, 225, 86, 21, "ABS", absOn, "#ff9e1b", "#140b02");
    if (lock) {
      drawPill(258, 225, 86, 21, "LOCK", true, "#ff2d20", "#ffffff");
    } else if (isWet) {
      drawPill(258, 225, 86, 21, "WET", true, "#2eb6ff", "#03101a");
    } else {
      drawPill(258, 225, 86, 21, "LOCK", false, "#ff2d20", "#ffffff");
    }

    // Throttle telemetry bar fill
    ctx.fillStyle = "#1ef08e";
    ctx.fillRect(499 - Math.min(144, accel), 218, Math.min(144, accel), 25);

    tex.needsUpdate = true;
  };

  draw(900, 0, 1, 0, 0, 0, 0);
  return { tex, draw };
}

// The reference car has a fixed pose relative to its four wheels. Collapse it
// into one shell for both passes. A depth prepass selects the outer skin, so
// far-side wheels and interior geometry cannot stack up through tinted paint.
function bakeReference(group, opacity, paint, accent, brake, rain) {
  group.updateMatrixWorld(true);
  const batches = [], colors = [];
  group.traverseVisible(part => {
    if (!part.isMesh) return;
    const g = part.geometry.clone().applyMatrix4(part.matrixWorld);
    const material = Array.isArray(part.material) ? part.material[0] : part.material;
    const color = new THREE.Color(
      material === brake || material === rain ? 0x43f9ff :
      material === accent ? 0xe6ffff : material.color.equals(paint.color) ? 0x60d5ea : 0x224552
    );
    for (let i=0; i<g.attributes.position.count; ++i) colors.push(color.r, color.g, color.b);
    batches.push(g);
  });
  const shell = buildMergedGeometry(batches);
  shell.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));
  // Three still walks invisible subtrees on every world matrix update.
  // Retain named inspection points and their ancestry only. The combined
  // shell above already owns the complete driver, wheels and bodywork.
  function keepNamed(parent) {
    for (let i = parent.children.length-1; i >= 0; --i) {
      const child = parent.children[i];
      keepNamed(child);
      if (!child.name && !child.children.length) parent.remove(child);
      else child.visible = false;
    }
  }
  keepNamed(group);
  const depth = new THREE.Mesh(shell, new THREE.MeshBasicMaterial({
    colorWrite:false, depthWrite:true, transparent:true
  }));
  depth.renderOrder = 16;
  depth.name = "AR-01 / reference depth";
  const coat = new THREE.MeshStandardMaterial({
    roughness:.36, metalness:.12, vertexColors:true,
    transparent:true, opacity, depthWrite:false, depthFunc:THREE.LessEqualDepth
  });
  coat.customProgramCacheKey = () => "apex_ghost_reference_coat_2026";
  coat.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", `
      float rim = pow(1. - abs(dot(normalize(vViewPosition), normal)), 2.);
      outgoingLight += vec3(.06, .27, .33) * rim + diffuseColor.rgb * .28;
      diffuseColor.a = min(.85, diffuseColor.a * (1.12 + .8 * rim));
      #include <opaque_fragment>
    `);
  };
  const ref = new THREE.Mesh(shell,coat);
  ref.renderOrder = 17;
  ref.name = "AR-01 / reference shell";
  group.add(depth,ref);
  group.userData.staticReference = true;
}

// ---------------------------------------------------------------------------
// AR-01 chassis and driver
// ---------------------------------------------------------------------------

/**
 * Build an AR-01, optionally with static wheels and a deformable shell.
 *
 * Exposes live hooks on `group.userData`:
 *  • `bodyMeshes` — baked static bodywork meshes for Crumple crash deformation
 *  • `updateSuspension(wheelLocalPos)` — 4 Vector3s in car-local space (zero allocs)
 *  • `updateTelemetry({ steerAngle, rimAngle, rpm, brake, throttle, speed, gear, wetness, timeSec, cameraMode, backfire })`
 *  • `setHeadlights(intensity)` — 0..1+ drives laser nose DRLs & volumetric headlight beams
 */
/**
 * Inject fwidth-attenuated dual-frequency triplanar metallic micro-flake sparkle,
 * basecoat normal perturbation under mirror-smooth clearcoat, Ferrari-style grazing
 * crimson/gold flop, lower-body undercut crevice AO, and world cloud/cascade shadows.
 */
/**
 * Inject object-space planar Top + Dual-Strip Side Trading Paints team livery & PBR finish/spec
 * projection, fwidth-attenuated dual-frequency triplanar metallic micro-flake sparkle,
 * basecoat normal perturbation under mirror-smooth clearcoat, team-tuned grazing flop,
 * lower-body undercut crevice AO, panel-cut seams + Dzus rings, and world shadows.
 *
 * ALL 8 teams share ONE compiled WebGL program cache key via uniforms (0 mid-drive compiles!).
 */
function applyAutomotivePaintShader(mat, liveryUniforms = null, posOffset = null) {
  if (!mat?.isMeshPhysicalMaterial) return mat;
  const neutralTex = getNeutralLiveryFallbackTexture();
  const shared = liveryUniforms ?? {
    uHasLivery: { value: 0.0 },
    uLiveryTop: { value: neutralTex },
    uLiverySide: { value: neutralTex },
    uLiverySpecTop: { value: neutralTex },
    uLiverySpecSide: { value: neutralTex },
    uCarbonMap: { value: neutralTex },
    uCarbonNormal: { value: neutralTex },
    uCarbonRoughness: { value: neutralTex },
    uFlakeTint: { value: new THREE.Vector3(1.0, 0.72, 0.32) },
    uFlopTint: { value: new THREE.Vector3(0.30, 0.028, 0.038) },
    uFlopStrength: { value: 0.66 },
  };
  const offsetUniform = { value: posOffset ? posOffset.clone() : new THREE.Vector3(0, 0, 0) };
  mat.userData.liveryUniforms = shared;
  const cacheKey = posOffset ? "apex_auto_paint_2026_v6_livery_drs_atmo" : "apex_auto_paint_2026_v6_livery_atmo";
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHasLivery = shared.uHasLivery;
    shader.uniforms.uLiveryTop = shared.uLiveryTop;
    shader.uniforms.uLiverySide = shared.uLiverySide;
    shader.uniforms.uLiverySpecTop = shared.uLiverySpecTop;
    shader.uniforms.uLiverySpecSide = shared.uLiverySpecSide;
    shader.uniforms.uCarbonMap = shared.uCarbonMap;
    shader.uniforms.uCarbonNormal = shared.uCarbonNormal ?? { value: neutralTex };
    shader.uniforms.uCarbonRoughness = shared.uCarbonRoughness ?? { value: neutralTex };
    shader.uniforms.uFlakeTint = shared.uFlakeTint;
    shader.uniforms.uFlopTint = shared.uFlopTint;
    shader.uniforms.uFlopStrength = shared.uFlopStrength;
    shader.uniforms.uLiveryPosOffset = offsetUniform;
    shader.uniforms.uBeadFlow = shared.uBeadFlow ?? _ZERO_UNIFORM;
    shader.uniforms.uRaceWear = shared.uRaceWear ?? _ZERO_VEC4_UNIFORM;

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vApexLocalPos;
        varying vec3 vApexObjN;
        varying vec3 vApexAxisX;
        varying vec3 vApexAxisY;
        varying vec3 vApexAxisZ;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vApexLocalPos = position;
        vApexObjN = objectNormal;
        vApexAxisX = normalize(normalMatrix * vec3(1.0, 0.0, 0.0));
        vApexAxisY = normalize(normalMatrix * vec3(0.0, 1.0, 0.0));
        vApexAxisZ = normalize(normalMatrix * vec3(0.0, 0.0, 1.0));`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uHasLivery;
        uniform sampler2D uLiveryTop;
        uniform sampler2D uLiverySide;
        uniform sampler2D uLiverySpecTop;
        uniform sampler2D uLiverySpecSide;
        uniform sampler2D uCarbonMap;
        uniform sampler2D uCarbonNormal;
        uniform sampler2D uCarbonRoughness;
        uniform vec3 uFlakeTint;
        uniform vec3 uFlopTint;
        uniform float uFlopStrength;
        uniform vec3 uLiveryPosOffset;
        uniform float uBeadFlow;
        uniform vec4 uRaceWear;
        uniform float uWetness;
        uniform float uHeadlightInt;
        uniform float uNearestPoleInt;
        uniform vec3 uNearestPoleColor;
        varying vec3 vApexLocalPos;
        varying vec3 vApexObjN;
        varying vec3 vApexAxisX;
        varying vec3 vApexAxisY;
        varying vec3 vApexAxisZ;
        vec3 apexFlakeHash3(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
          p3 += dot(p3, p3.yxz + 33.33);
          return fract((p3.xxy + p3.yzz) * p3.zyx);
        }
        // Discrete 2x2 Voronoi micro-facet metallic crystal flakes (constant flat normal per flake!)
        vec3 apexFlakeLayer(vec2 uv) {
          vec2 cell = floor(uv);
          vec2 f = fract(uv);
          float bestD2 = 8.0;
          vec3 bestH = vec3(0.5);
          for (int dy = 0; dy <= 1; dy++) {
            for (int dx = 0; dx <= 1; dx++) {
              vec2 nb = vec2(float(dx), float(dy));
              vec2 c = cell + nb - 0.5;
              vec3 h = apexFlakeHash3(c);
              vec2 jit = (h.xy - 0.5) * 0.72;
              vec2 diff = nb - 0.5 + jit - f;
              float d2 = dot(diff, diff);
              if (d2 < bestD2) {
                bestD2 = d2;
                bestH = h;
              }
            }
          }
          return bestH;
        }
        vec3 apexTriFlake(vec3 p, vec3 w, float freq) {
          return apexFlakeLayer(p.zy * freq) * w.x
               + apexFlakeLayer(p.xz * freq) * w.y
               + apexFlakeLayer(p.xy * freq) * w.z;
        }`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        vec3 apexLivP = vApexLocalPos + uLiveryPosOffset;
        vec3 apexObjN = normalize(vApexObjN);
        vec3 apexTriW = pow(abs(apexObjN), vec3(6.0));
        apexTriW /= max(apexTriW.x + apexTriW.y + apexTriW.z, 1e-5);
        float apexPx = length(fwidth(apexLivP));
        float apexDistFade = 1.0 - smoothstep(5.5, 16.0, length(vViewPosition));
        float apexFlkAA1 = (1.0 - smoothstep(0.0018, 0.0054, apexPx)) * apexDistFade;
        float apexFlkAA2 = (1.0 - smoothstep(0.0007, 0.0024, apexPx)) * apexDistFade;
        vec3 apexFlk1 = apexFlkAA1 > 0.005 ? apexTriFlake(apexLivP, apexTriW, 340.0) : vec3(0.5);
        vec3 apexFlk2 = apexFlkAA2 > 0.005 ? apexTriFlake(apexLivP + vec3(1.37, 2.71, 0.53), apexTriW, 780.0) : vec3(0.5);
        vec2 apexFlkTilt = (apexFlk1.xy - 0.5) * (apexFlkAA1 * 0.72) + (apexFlk2.xy - 0.5) * (apexFlkAA2 * 0.58);
        float apexFlkSparkle = smoothstep(0.56, 0.88, apexFlk1.z) * (apexFlkAA1 * 0.62)
                             + smoothstep(0.60, 0.90, apexFlk2.z) * (apexFlkAA2 * 0.82);
        vec3 apexV = normalize(vViewPosition);
        float apexCarbFoot = max(max(fwidth(apexLivP.x), fwidth(apexLivP.y)), fwidth(apexLivP.z)) * 16.0;
        float apexCarbAA = (1.0 - smoothstep(0.45, 1.55, apexCarbFoot)) * apexDistFade;
        // Object-space Top (xz) + Dual-Strip Side (zy, non-mirrored decals on BOTH outer & inner flanks!)
        vec4 apexLivSpec = vec4(0.24, 0.16, 1.0, 0.0);
        if (uHasLivery > 0.5) {
          float apexRearWingMain = (1.0 - smoothstep(-1.78, -1.70, apexLivP.z)) * smoothstep(0.64, 0.76, apexLivP.y) * (1.0 - smoothstep(0.45, 0.76, abs(apexObjN.x)));
          float apexSideW = smoothstep(0.34, 0.68, abs(apexObjN.x)) * (1.0 - apexRearWingMain);
          // Flip rear-wing horizontal U on front-facing (+Z) DRS surface and lift onto the clean upper flap
          // banner (y = 0.819..0.905) strictly above the central swan-neck DRS actuator pod/clevis (y <= 0.811)
          // so ALL team names (VALENZA, KRONOS, APEX, etc.) read razor-clean with zero pillar clipping!
          float apexRwFront = step(0.0, apexObjN.z);
          float apexRwX = mix(
            apexLivP.x,
            mix(apexLivP.x, clamp(-apexLivP.x * 1.24, -0.55, 0.55), apexRwFront),
            apexRearWingMain
          );
          float apexRwZRear = -1.99 + (apexLivP.y - 0.82) * 0.95;
          float apexRwZFront = clamp(-1.99 + (apexLivP.y - 0.862) * 1.52, -2.15, -1.82);
          float apexTopZ = mix(apexLivP.z, mix(apexRwZRear, apexRwZFront, apexRwFront), apexRearWingMain);
          vec2 apexTopUv = vec2(clamp(0.5 - apexRwX * 0.5, 0.001, 0.999), clamp((apexTopZ + 2.25) / 4.70, 0.001, 0.999));
          float apexSideY = clamp((apexLivP.y + 0.18) / 1.14, 0.003, 0.997);
          // Choose side strip by outward surface normal sign (apexObjN.x >= 0) so BOTH outer & inner wing endplate faces read left-to-right!
          vec2 apexSideUv = apexObjN.x >= 0.0
            ? vec2(clamp((2.45 - apexLivP.z) / 4.70, 0.001, 0.999), 0.5 + 0.5 * apexSideY)
            : vec2(clamp((apexLivP.z + 2.25) / 4.70, 0.001, 0.999), 0.5 * apexSideY);
          vec3 livTopCol = texture2D(uLiveryTop, apexTopUv).rgb;
          vec3 livSideCol = texture2D(uLiverySide, apexSideUv).rgb;
          vec3 livCol = mix(livTopCol, livSideCol, apexSideW);
          apexLivSpec = mix(texture2D(uLiverySpecTop, apexTopUv), texture2D(uLiverySpecSide, apexSideUv), apexSideW);
          if (apexLivSpec.a > 0.04) {
            vec3 cTri = texture2D(uCarbonMap, apexLivP.zy * 16.0).rgb * apexTriW.x
                      + texture2D(uCarbonMap, apexLivP.xz * 16.0).rgb * apexTriW.y
                      + texture2D(uCarbonMap, apexLivP.xy * 16.0).rgb * apexTriW.z;
            // Directional anisotropic 2x2 twill carbon sheen on exposed livery carbon panels
            float cLivDir = abs(dot(apexV, normalize(vApexAxisZ + vApexAxisX * 0.65)));
            float cLivTow = clamp((cTri.r - 0.08) * 3.2, 0.0, 1.0);
            float cLivAniso = mix(0.86 + 0.28 * cLivDir, 1.14 - 0.28 * cLivDir, cLivTow);
            vec3 livCarbonCol = (vec3(0.015, 0.017, 0.022) + cTri * 0.50) * cLivAniso;
            // Keep bright vinyl sponsor lettering & racing numbers opaque & razor-crisp on top of exposed 3K carbon!
            float apexDecalMask = smoothstep(0.18, 0.44, max(livCol.r, max(livCol.g, livCol.b)));
            float apexCarbonAmt = apexLivSpec.a * (1.0 - apexDecalMask);
            livCol = mix(livCol, livCarbonCol, apexCarbonAmt);
            apexLivSpec.a = apexCarbonAmt;
          }
          diffuseColor.rgb = livCol;
        }
        vec3 apexN = normalize(vNormal);
        float apexNdv = clamp(abs(dot(apexN, apexV)), 0.0, 1.0);
        float apexGrazing = pow(1.0 - apexNdv, 1.95);
        float apexPaintMask = 1.0 - apexLivSpec.a;
        // Team-tuned grazing lacquer flop (suppressed on raw carbon zones & light decals)
        diffuseColor.rgb *= mix(vec3(1.04, 1.02, 1.01), mix(vec3(0.76), uFlopTint, 0.85), apexGrazing * uFlopStrength * apexPaintMask);
        // Subtle lower-body undercut crevice darkening
        float apexUndercutH = 1.0 - smoothstep(-0.12, 0.16, apexLivP.y);
        float apexUndercutF = 1.0 - smoothstep(-0.45, 0.28, apexObjN.y);
        float apexUndercutAO = 1.0 - apexUndercutH * (0.14 + 0.24 * apexUndercutF);
        diffuseColor.rgb *= apexUndercutAO;
        // Aerospace panel-cut seams (nose bulkhead z=1.50, sidepod/engine-cover hatch, cockpit collar) + titanium Dzus rings
        float apexSeamAA = max(0.0014, apexPx * 1.15);
        float apexSeamFade = (1.0 - smoothstep(0.0024, 0.010, apexPx)) * apexDistFade;
        float apexNoseSeam = (1.0 - smoothstep(apexSeamAA * 0.45, apexSeamAA * 1.65, abs(apexLivP.z - 1.50)))
          * step(abs(apexLivP.x), 0.36) * smoothstep(-0.12, -0.04, apexLivP.y) * (1.0 - smoothstep(0.32, 0.40, apexLivP.y));
        float apexHatchY = (1.0 - smoothstep(apexSeamAA * 0.45, apexSeamAA * 1.65, abs(apexLivP.y - 0.38)))
          * smoothstep(-1.86, -1.78, apexLivP.z) * (1.0 - smoothstep(-0.37, -0.31, apexLivP.z)) * step(abs(apexLivP.x), 0.42);
        float apexHatchZ = (1.0 - smoothstep(apexSeamAA * 0.45, apexSeamAA * 1.65, abs(apexLivP.z + 0.35)))
          * smoothstep(0.35, 0.40, apexLivP.y) * step(abs(apexLivP.x), 0.38);
        float apexSidepodJoint = (1.0 - smoothstep(apexSeamAA * 0.45, apexSeamAA * 1.65, abs(abs(apexLivP.x) - 0.395)))
          * smoothstep(-1.18, -1.10, apexLivP.z) * (1.0 - smoothstep(0.66, 0.74, apexLivP.z))
          * smoothstep(-0.08, 0.0, apexLivP.y) * (1.0 - smoothstep(0.38, 0.44, apexLivP.y));
        float apexCollarSeam = (1.0 - smoothstep(apexSeamAA * 0.45, apexSeamAA * 1.65, abs(apexLivP.z - 0.66)))
          * step(abs(apexLivP.x), 0.35) * smoothstep(0.26, 0.32, apexLivP.y);
        float apexPanelSeam = clamp(max(max(apexNoseSeam, max(apexHatchY, apexHatchZ)), max(apexSidepodJoint, apexCollarSeam)), 0.0, 1.0) * apexSeamFade;
        float apexDzusFade = (1.0 - smoothstep(0.0012, 0.0046, apexPx)) * apexDistFade;
        float apexDzusRing = 0.0;
        float apexDzusHole = 0.0;
        if (apexDzusFade > 0.01) {
          float axPos = abs(apexLivP.x);
          float dNose = min(length(vec2(axPos - 0.058, apexLivP.z - 1.465)), length(vec2(axPos - 0.115, apexLivP.z - 1.465)));
          float noseTopMask = smoothstep(0.10, 0.18, apexLivP.y) * smoothstep(0.62, 0.85, apexObjN.y);
          float dEng = min(
            length(vec2(apexLivP.y - 0.405, apexLivP.z + 0.58)),
            min(length(vec2(apexLivP.y - 0.405, apexLivP.z + 0.98)), length(vec2(apexLivP.y - 0.405, apexLivP.z + 1.38)))
          );
          float engSideMask = smoothstep(0.35, 0.65, abs(apexObjN.x)) * step(axPos, 0.42);
          float dDzus = min(mix(1.0, dNose, noseTopMask), mix(1.0, dEng, engSideMask));
          apexDzusRing = (1.0 - smoothstep(0.0022, 0.0036, dDzus)) * smoothstep(0.0011, 0.0020, dDzus) * apexDzusFade;
          apexDzusHole = (1.0 - smoothstep(0.0008, 0.0016, dDzus)) * apexDzusFade;
        }
        diffuseColor.rgb *= (1.0 - apexPanelSeam * 0.84);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.27, 0.32), apexDzusRing * 0.72);
        diffuseColor.rgb *= (1.0 - apexDzusHole * 0.78);
        // Stint bodywork race wear: marbles (x), brake dust (y), mud splatter (z), exhaust soot (w) — exact no-op when vec4(0)!
        float apexWearAmt = 0.0;
        if (dot(uRaceWear, vec4(1.0)) > 0.001) {
          float rwNoise = fract(sin(dot(floor(apexLivP.zy * 28.0 + apexLivP.xz * 19.0), vec2(127.1, 311.7))) * 43758.5453);
          float rwFleck = smoothstep(0.55, 0.92, rwNoise);
          float rwMarbZone = max(smoothstep(1.25, 1.95, apexLivP.z), smoothstep(0.32, 0.56, abs(apexLivP.x)) * (1.0 - smoothstep(0.18, 0.38, apexLivP.y)) * smoothstep(-0.35, 0.65, apexLivP.z));
          float rwMarb = clamp(uRaceWear.x * rwMarbZone * (0.35 + 0.65 * rwFleck) * 0.72, 0.0, 0.78);
          float rwBrkZone = smoothstep(0.34, 0.62, abs(apexLivP.x)) * (1.0 - smoothstep(0.16, 0.42, apexLivP.y))
            * max(smoothstep(0.45, 1.10, apexLivP.z) * (1.0 - smoothstep(1.25, 1.55, apexLivP.z)), smoothstep(-1.75, -1.15, apexLivP.z) * (1.0 - smoothstep(-0.95, -0.55, apexLivP.z)));
          float rwBrk = clamp(uRaceWear.y * rwBrkZone * (0.55 + 0.45 * rwNoise) * 0.76, 0.0, 0.80);
          float rwMudZone = (1.0 - smoothstep(-0.08, 0.28, apexLivP.y)) * (0.45 + 0.55 * smoothstep(0.28, 0.62, abs(apexLivP.x)));
          float rwMud = clamp(uRaceWear.z * rwMudZone * (0.40 + 0.60 * rwFleck) * 0.82, 0.0, 0.84);
          float rwSootZone = (1.0 - smoothstep(0.10, 0.34, abs(apexLivP.x))) * smoothstep(0.10, 0.24, apexLivP.y) * (1.0 - smoothstep(0.38, 0.58, apexLivP.y)) * (1.0 - smoothstep(-2.06, -1.72, apexLivP.z));
          float rwSoot = clamp(uRaceWear.w * rwSootZone * (0.65 + 0.35 * rwNoise) * 0.85, 0.0, 0.88);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.014, 0.015, 0.019), rwMarb);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.022, 0.017, 0.014), rwBrk);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.036, 0.025, 0.015), rwMud);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.008, 0.009, 0.012), rwSoot);
          apexWearAmt = clamp(max(max(rwMarb, rwBrk), max(rwMud, rwSoot)), 0.0, 1.0);
        }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        if (uHasLivery > 0.5) {
          roughnessFactor = clamp(apexLivSpec.g, 0.08, 0.90);
          if (apexLivSpec.a > 0.04) {
            float cLivR = texture2D(uCarbonRoughness, apexLivP.zy * 16.0).g * apexTriW.x
                        + texture2D(uCarbonRoughness, apexLivP.xz * 16.0).g * apexTriW.y
                        + texture2D(uCarbonRoughness, apexLivP.xy * 16.0).g * apexTriW.z;
            float cLivRT = clamp((cLivR - 0.21) / 0.41, 0.0, 1.0);
            float cLivRough = mix(0.42, mix(0.28, 0.58, cLivRT), 0.30 + 0.70 * apexCarbAA);
            roughnessFactor = mix(roughnessFactor, cLivRough, apexLivSpec.a);
          }
        }
        roughnessFactor = clamp(roughnessFactor - apexFlkSparkle * 0.055 * apexPaintMask, 0.06, 1.0);
        roughnessFactor = mix(roughnessFactor, 0.88, apexPanelSeam * 0.85);
        roughnessFactor = mix(roughnessFactor, 0.90, apexWearAmt * 0.82);`,
      )
      .replace(
        "#include <metalnessmap_fragment>",
        `#include <metalnessmap_fragment>
        if (uHasLivery > 0.5) {
          metalnessFactor = clamp(apexLivSpec.r, 0.04, 0.94);
        }`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        vec3 apexFlakeN = normal;
        if (apexFlkAA1 > 0.005) {
          vec3 apexFlkPertObj =
            vec3(0.0, apexFlkTilt.y, apexFlkTilt.x) * apexTriW.x +
            vec3(apexFlkTilt.x, 0.0, apexFlkTilt.y) * apexTriW.y +
            vec3(apexFlkTilt.x, apexFlkTilt.y, 0.0) * apexTriW.z;
          vec3 apexFlkPertView = apexFlkPertObj.x * vApexAxisX + apexFlkPertObj.y * vApexAxisY + apexFlkPertObj.z * vApexAxisZ;
          apexFlakeN = normalize(normal + apexFlkPertView * (0.16 * apexPaintMask * faceDirection));
          normal = normalize(normal + apexFlkPertView * (0.022 * apexPaintMask * faceDirection));
        }
        if (uHasLivery > 0.5 && apexLivSpec.a > 0.04 && apexCarbAA > 0.01) {
          vec3 cLivNX = texture2D(uCarbonNormal, apexLivP.zy * 16.0).xyz * 2.0 - 1.0;
          vec3 cLivNY = texture2D(uCarbonNormal, apexLivP.xz * 16.0).xyz * 2.0 - 1.0;
          vec3 cLivNZ = texture2D(uCarbonNormal, apexLivP.xy * 16.0).xyz * 2.0 - 1.0;
          vec3 cLivSign = mix(vec3(-1.0), vec3(1.0), step(vec3(0.0), apexObjN));
          vec3 cLivPertObj =
            vec3(0.0, cLivNX.y, cLivNX.x * cLivSign.x) * apexTriW.x +
            vec3(cLivNY.x, 0.0, cLivNY.y * cLivSign.y) * apexTriW.y +
            vec3(cLivNZ.x * cLivSign.z, cLivNZ.y, 0.0) * apexTriW.z;
          vec3 cLivPertView = cLivPertObj.x * vApexAxisX + cLivPertObj.y * vApexAxisY + cLivPertObj.z * vApexAxisZ;
          normal = normalize(normal + cLivPertView * (0.40 * apexLivSpec.a * apexCarbAA * faceDirection));
        }`,
      )
      .replace(
        "#include <clearcoat_normal_fragment_maps>",
        `#ifdef USE_CLEARCOAT_NORMALMAP
          if (clearcoatNormalScale.x > 0.001) {
            // Aerodynamic triplanar streaming raindrops flowing aft (-Z) along nose, sidepods & engine cover
            const float bFreq = 6.0;
            float bFlow = uBeadFlow;
            vec3 bNrmX = texture2D(clearcoatNormalMap, vec2(apexLivP.y, apexLivP.z + bFlow) * bFreq).xyz * 2.0 - 1.0;
            vec3 bNrmY = texture2D(clearcoatNormalMap, vec2(apexLivP.x, apexLivP.z + bFlow) * bFreq).xyz * 2.0 - 1.0;
            vec3 bNrmZ = texture2D(clearcoatNormalMap, vec2(apexLivP.x, apexLivP.y - bFlow * 0.45) * bFreq).xyz * 2.0 - 1.0;
            vec3 bSign = mix(vec3(-1.0), vec3(1.0), step(vec3(0.0), apexObjN));
            vec3 bPertObj =
              vec3(0.0, bNrmX.x, bNrmX.y * bSign.x) * apexTriW.x +
              vec3(bNrmY.x, 0.0, bNrmY.y * bSign.y) * apexTriW.y +
              vec3(bNrmZ.x * bSign.z, bNrmZ.y, 0.0) * apexTriW.z;
            vec3 bPertView = bPertObj.x * vApexAxisX + bPertObj.y * vApexAxisY + bPertObj.z * vApexAxisZ;
            clearcoatNormal = normalize(clearcoatNormal + bPertView * (clearcoatNormalScale.x * 1.45 * faceDirection));
          }
        #endif
        #ifdef USE_CLEARCOAT
          // Analytic dry clearcoat lacquer orange-peel normal micro-ripple (freq ~42 rad/m, amp 0.0075, fading 3->11 m),
          // blending smoothly into raindrop normals as uWetness rises.
          float opDistFade = 1.0 - smoothstep(3.0, 11.0, length(vViewPosition));
          float opDryMask = (1.0 - smoothstep(0.05, 0.65, clamp(uWetness, 0.0, 1.0))) * opDistFade * apexPaintMask;
          if (opDryMask > 0.005) {
            vec3 opP = apexLivP * 42.0;
            float opGx = cos(opP.x + sin(opP.z * 0.73)) * cos(opP.y * 0.81) + 0.5 * cos(opP.x * 1.63 - opP.z * 1.17);
            float opGy = cos(opP.y + sin(opP.x * 0.79)) * cos(opP.z * 0.85) + 0.5 * cos(opP.y * 1.57 + opP.x * 1.11);
            float opGz = cos(opP.z + sin(opP.y * 0.77)) * cos(opP.x * 0.83) + 0.5 * cos(opP.z * 1.61 - opP.y * 1.13);
            vec3 opView = opGx * vApexAxisX + opGy * vApexAxisY + opGz * vApexAxisZ;
            clearcoatNormal = normalize(clearcoatNormal + opView * (0.0075 * opDryMask * faceDirection));
          }
        #endif`,
      )
      .replace(
        "#include <lights_physical_fragment>",
        `#include <lights_physical_fragment>
        float apexSpecAA = smoothstep(0.005, 0.028, apexPx) * 0.18;
        float geomSpecAA = clamp(length(fwidth(normal)) * 0.38, 0.0, 0.18);
        float rAA = max(apexSpecAA * 0.65, geomSpecAA);
        float cAA = max(apexSpecAA, geomSpecAA);
        material.roughness = min(1.0, sqrt(material.roughness * material.roughness + rAA * rAA));
        #ifdef USE_CLEARCOAT
          if (uHasLivery > 0.5) {
            float apexCoatLvl = clamp(apexLivSpec.b, 0.04, 1.0);
            float apexSatinCcR = clamp(apexLivSpec.g * 0.72, 0.015, 0.42);
            material.clearcoat *= apexCoatLvl;
            material.clearcoatRoughness = mix(apexSatinCcR, material.clearcoatRoughness, smoothstep(0.18, 0.92, apexCoatLvl));
          }
          material.clearcoat *= (1.0 - apexPanelSeam * 0.90) * (1.0 - apexWearAmt * 0.72);
          material.clearcoatRoughness = min(1.0, sqrt(material.clearcoatRoughness * material.clearcoatRoughness + cAA * cAA));
          material.clearcoatRoughness = mix(material.clearcoatRoughness, 0.88, max(apexPanelSeam * 0.85, apexWearAmt * 0.70));
        #endif`,
      )
      .replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>
        // Physical half-vector micro-facet metallic flake specular glint (strictly sun-lit, ZERO glow in shadow!)
        #if NUM_DIR_LIGHTS > 0
          if (apexFlkAA1 > 0.005 && apexPaintMask > 0.05) {
            vec3 apexSunDir = normalize(directionalLights[0].direction);
            float apexNdotL = dot(normal, apexSunDir);
            if (apexNdotL > 0.02) {
              vec3 apexH = normalize(apexSunDir + apexV);
              float apexFlkGlint = pow(max(dot(apexH, apexFlakeN), 0.0), 40.0);
              float apexSunShadowGate = clamp(
                (reflectedLight.directDiffuse.r + reflectedLight.directDiffuse.g + reflectedLight.directDiffuse.b) * 3.0 +
                (reflectedLight.directSpecular.r + reflectedLight.directSpecular.g + reflectedLight.directSpecular.b) * 1.8,
                0.0, 1.0
              );
              float apexFlkVis = smoothstep(0.02, 0.22, apexNdotL) * apexSunShadowGate;
              float apexFlkCoatDamp = mix(0.24, 1.0, smoothstep(0.22, 0.82, apexLivSpec.b));
              vec3 apexFlkCol = mix(diffuseColor.rgb * 0.50 + uFlakeTint * 0.50, uFlakeTint, apexFlk1.z);
              vec3 apexFlkSpecAdd = apexFlkCol * directionalLights[0].color
                * (apexFlkGlint * (0.28 + 0.96 * apexFlkSparkle) * apexFlkVis * apexPaintMask * apexFlkCoatDamp * (1.0 - apexPanelSeam * 0.90));
              reflectedLight.directSpecular += apexFlkSpecAdd;
              #ifdef USE_CLEARCOAT
                clearcoatSpecularDirect += apexFlkSpecAdd * (0.30 * clamp(apexLivSpec.b, 0.04, 1.0));
              #endif
            }
          }
        #endif
        // Secondary overhead sky / night stadium floodlight micro-facet flake sparkle
        if (apexFlkAA1 > 0.005 && apexPaintMask > 0.05) {
          vec3 apexSkyKey = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
          float apexSkyNdl = dot(normal, apexSkyKey);
          if (apexSkyNdl > 0.05) {
            vec3 apexSkyH = normalize(apexSkyKey + apexV);
            float apexSkyFlk = pow(max(dot(apexSkyH, apexFlakeN), 0.0), 34.0);
            float apexSkyVis = smoothstep(0.05, 0.35, apexSkyNdl);
            float apexCoatD = mix(0.24, 1.0, smoothstep(0.22, 0.82, apexLivSpec.b));
            vec3 apexFlkSkyCol = mix(diffuseColor.rgb * 0.48 + uFlakeTint * 0.52, uFlakeTint, apexFlk1.z);
            vec3 apexOverheadKey = mix(uSkyHorizonColor, uSkyTopColor, 0.35) * 0.24
              + uNearestPoleColor * (uNearestPoleInt * 0.65)
              + vec3(0.28, 0.30, 0.36) * (uHeadlightInt * 0.45);
            vec3 apexSkyFlkAdd = apexFlkSkyCol * apexOverheadKey
              * (apexSkyFlk * (0.20 + 0.80 * apexFlkSparkle) * apexSkyVis * apexPaintMask * apexCoatD * (1.0 - apexPanelSeam * 0.90));
            reflectedLight.indirectSpecular += apexSkyFlkAdd;
          }
        }
        reflectedLight.directSpecular = reflectedLight.directSpecular / (1.0 + reflectedLight.directSpecular * 0.20);
        reflectedLight.directSpecular *= (1.0 - apexPanelSeam * 0.82);
        #ifdef USE_CLEARCOAT
          clearcoatSpecularDirect = clearcoatSpecularDirect / (1.0 + clearcoatSpecularDirect * 0.20);
          clearcoatSpecularDirect *= (1.0 - apexPanelSeam * 0.88);
          float ccIblPeak = max(clearcoatSpecularIndirect.r, max(clearcoatSpecularIndirect.g, clearcoatSpecularIndirect.b));
          clearcoatSpecularIndirect *= mix(0.72, 1.24, smoothstep(0.04, 0.55, ccIblPeak)) * (1.0 - apexPanelSeam * 0.88);
        #endif
        reflectedLight.indirectDiffuse *= (0.72 * apexUndercutAO * (1.0 - apexPanelSeam * 0.65));
        reflectedLight.indirectSpecular *= mix(0.68, 1.0, apexUndercutAO) * (1.0 - apexPanelSeam * 0.82);`,
      );
    applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
  };
  return mat;
}

/**
 * Object-space triplanar 2×2 twill 3K carbon weave shader (true 2 mm 3K pitch: 12..18 repeats/m)
 * with fwidth-attenuated normal perturbation, footprint Specular AA + direct specular
 * compression, obsidian undercut cavity shadowing, cockpit night OLED bounce fill,
 * optional inboard brake-rotor thermal bounce, and world shadows.
 */
function applyTriplanarCarbonShader(mat, tag = "carbon", brakeThermal = null, rearBounce = null, nightFill = null, beadFlow = null, shiftGlowCol = null, raceWear = null, haloGhost = null) {
  if (!mat) return mat;
  const hasThermal = !!brakeThermal;
  const hasRearBounce = !!rearBounce;
  const hasNightFill = !!nightFill;
  mat.customProgramCacheKey = () =>
    "apex_carbon_triplanar_2026_v6_" + tag + (hasThermal ? "_ww" : "") + (hasRearBounce ? "_rb" : "") + (hasNightFill ? "_nf" : "") + "_atmo";
  const isSatin = tag === "satin";
  const isBulkhead = tag === "bulkhead";
  const isHalo = tag === "halo";
  const isCockpit = tag === "cockpit";
  const isGloss = tag === "gloss";
  const isObsidian = tag === "obsidian";
  const isGlossy = isGloss || isObsidian || isHalo || isCockpit || isBulkhead;
  const weaveFreq = isHalo ? "22.0" : isCockpit ? "24.0" : isBulkhead ? "22.0" : "14.0";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uBeadFlow = beadFlow ?? _ZERO_UNIFORM;
    shader.uniforms.uRaceWear = raceWear ?? _ZERO_VEC4_UNIFORM;
    if (isHalo) {
      shader.uniforms.uHaloGhost = haloGhost ?? _ZERO_UNIFORM;
    }
    if (hasThermal) {
      shader.uniforms.uBrakeHeat = brakeThermal.heatUniform;
      shader.uniforms.uSideSign = { value: brakeThermal.sideSign };
    }
    if (hasRearBounce) {
      shader.uniforms.uRearBounce = rearBounce;
    }
    if (hasNightFill) {
      shader.uniforms.uCockpitNightFill = nightFill;
      shader.uniforms.uShiftGlowCol = shiftGlowCol ?? _BLACK_COLOR_UNIFORM;
    }
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vCarbonPos;
        varying vec3 vCarbonObjN;
        varying vec3 vCarbonAxisX;
        varying vec3 vCarbonAxisY;
        varying vec3 vCarbonAxisZ;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vCarbonPos = (instanceMatrix * vec4(position, 1.0)).xyz;
          vCarbonObjN = normalize(mat3(instanceMatrix) * objectNormal);
        #else
          vCarbonPos = position;
          vCarbonObjN = objectNormal;
        #endif
        vCarbonAxisX = normalize(normalMatrix * vec3(1.0, 0.0, 0.0));
        vCarbonAxisY = normalize(normalMatrix * vec3(0.0, 1.0, 0.0));
        vCarbonAxisZ = normalize(normalMatrix * vec3(0.0, 0.0, 1.0));`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uBeadFlow;
        uniform vec4 uRaceWear;
        uniform float uHeadlightInt;
        ${isHalo ? "uniform float uHaloGhost;" : ""}
        ${hasThermal ? "uniform float uBrakeHeat;\nuniform float uSideSign;" : ""}
        ${hasRearBounce ? "uniform float uRearBounce;" : ""}
        ${hasNightFill ? "uniform float uCockpitNightFill;\nuniform vec3 uShiftGlowCol;" : ""}
        varying vec3 vCarbonPos;
        varying vec3 vCarbonObjN;
        varying vec3 vCarbonAxisX;
        varying vec3 vCarbonAxisY;
        varying vec3 vCarbonAxisZ;
        vec4 apexSampleCarbonTri(sampler2D tex, vec3 p, vec3 w, float scale) {
          return texture2D(tex, p.zy * scale) * w.x
               + texture2D(tex, p.xz * scale) * w.y
               + texture2D(tex, p.xy * scale) * w.z;
        }
        float apexAnisoGGX(vec3 H, vec3 N, vec3 Tf, vec3 Bf, float aT, float aB) {
          float NdotH = max(dot(N, H), 0.0);
          float TdotH = dot(Tf, H) / aT;
          float BdotH = dot(Bf, H) / aB;
          float d = TdotH * TdotH + BdotH * BdotH + NdotH * NdotH;
          return 1.0 / max(3.14159265 * aT * aB * d * d, 1e-4);
        }`,
      )
      .replace(
        "#include <map_fragment>",
        `vec3 cObjN = normalize(vCarbonObjN);
        vec3 cTriW = pow(abs(cObjN), vec3(6.0));
        cTriW /= max(cTriW.x + cTriW.y + cTriW.z, 1e-5);
        const float cWeaveScale = ${weaveFreq};
        float cFootprint = max(max(fwidth(vCarbonPos.x), fwidth(vCarbonPos.y)), fwidth(vCarbonPos.z)) * cWeaveScale;
        float cWeaveAA = 1.0 - smoothstep(0.55, 1.85, cFootprint);
        cWeaveAA *= (1.0 - smoothstep(0.32, 1.15, cFootprint));
        ${
          isObsidian
            ? `float obsUndercut = (1.0 - smoothstep(0.08, 0.16, vCarbonPos.y))
               * smoothstep(0.55, 0.78, cObjN.z)
               * smoothstep(0.22, 0.30, vCarbonPos.z)
               * (1.0 - smoothstep(0.54, 0.64, vCarbonPos.z));`
            : ""
        }
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = apexSampleCarbonTri(map, vCarbonPos, cTriW, cWeaveScale);
          ${
            isHalo
              ? `// Ghosted cockpit Halo center pillar uses smooth boot-time alpha transparency (zero grainy discard stipple!)`
              : ""
          }
          ${
            isSatin
              ? `float cSatTow = clamp((sampledDiffuseColor.r - 0.08) * 3.0, 0.0, 1.0);
                 float cSatDir = abs(dot(normalize(vViewPosition), normalize(vCarbonAxisZ + vCarbonAxisX * 0.65)));
                 float cSatAniso = mix(0.88 + 0.24 * cSatDir, 1.12 - 0.24 * cSatDir, cSatTow);
                 sampledDiffuseColor.rgb = vec3(0.014, 0.016, 0.020) + sampledDiffuseColor.rgb * 0.58;
                 sampledDiffuseColor.rgb *= mix(1.0, cSatAniso, 0.40 + 0.60 * cWeaveAA);`
              : isGloss
                ? `float cGloTow = clamp((sampledDiffuseColor.r - 0.08) * 3.0, 0.0, 1.0);
                   float cGloDir = abs(dot(normalize(vViewPosition), normalize(vCarbonAxisZ + vCarbonAxisX * 0.65)));
                   float cGloAniso = mix(0.86 + 0.28 * cGloDir, 1.14 - 0.28 * cGloDir, cGloTow);
                   sampledDiffuseColor.rgb = vec3(0.016, 0.018, 0.022) + sampledDiffuseColor.rgb * 0.52;
                   sampledDiffuseColor.rgb *= mix(1.0, cGloAniso, 0.40 + 0.60 * cWeaveAA);`
                : isObsidian
                  ? "sampledDiffuseColor.rgb = (vec3(0.016, 0.018, 0.022) + sampledDiffuseColor.rgb * 0.52) * mix(1.0, 0.24, obsUndercut);"
                  : isBulkhead
                    ? `float bhY = smoothstep(0.18, 0.39, vCarbonPos.y);
                       float bhZ = 1.0 - smoothstep(0.38, 0.68, vCarbonPos.z);
                       float bhCorner = 1.0 - smoothstep(0.15, 0.245, abs(vCarbonPos.x)) * (1.0 - smoothstep(0.19, 0.275, vCarbonPos.y)) * 0.36;
                       float bhChannelAO = 1.0 - smoothstep(0.220, 0.236, vCarbonPos.y) * (1.0 - smoothstep(0.268, 0.286, vCarbonPos.y)) * smoothstep(0.232, 0.252, abs(vCarbonPos.x)) * 0.30;
                       float bhAO = clamp(mix(0.46, 1.0, bhY) * mix(0.54, 1.0, bhZ) * bhCorner * bhChannelAO, 0.32, 1.0);
                       float bhPlyLap = 0.94 + 0.06 * sin(vCarbonPos.z * 11.0 + vCarbonPos.y * 6.5);
                       float bhAniso = 0.86 + 0.24 * abs(dot(normalize(vViewPosition), vCarbonAxisZ));
                       sampledDiffuseColor.rgb = (vec3(0.018, 0.021, 0.027) + sampledDiffuseColor.rgb * 0.72 * bhAniso) * vec3(0.84, 0.91, 1.03) * bhPlyLap * mix(0.54, 1.0, bhAO);`
                    : isHalo
                      ? `float cHaloUnder = 1.0 - smoothstep(-0.55, 0.25, cObjN.y);
                         float cHaloAniso = 0.88 + 0.22 * abs(dot(normalize(vViewPosition), vCarbonAxisZ));
                         sampledDiffuseColor.rgb = mix(
                           (vec3(0.018, 0.021, 0.027) + sampledDiffuseColor.rgb * 0.68 * cHaloAniso) * vec3(0.86, 0.92, 1.03),
                           vec3(0.012, 0.014, 0.018) + sampledDiffuseColor.rgb * 0.40,
                           cHaloUnder
                         );`
                      : isCockpit
                        ? `float ckAniso = 0.86 + 0.24 * abs(dot(normalize(vViewPosition), vCarbonAxisZ));
                           float ckDepthAO = mix(0.68, 1.0, smoothstep(0.19, 0.36, vCarbonPos.y));
                           sampledDiffuseColor.rgb = (vec3(0.020, 0.023, 0.029) + sampledDiffuseColor.rgb * 0.74 * ckAniso) * vec3(0.84, 0.91, 1.04) * ckDepthAO;`
                        : ""
          }
          diffuseColor *= sampledDiffuseColor;
        #endif
        float cWearAmt = 0.0;
        if (dot(uRaceWear, vec4(1.0)) > 0.001) {
          float cwN = fract(sin(dot(floor(vCarbonPos.zy * 26.0 + vCarbonPos.xz * 18.0), vec2(127.1, 311.7))) * 43758.5453);
          float cwMarb = clamp(uRaceWear.x * smoothstep(1.15, 1.95, vCarbonPos.z) * (0.35 + 0.65 * smoothstep(0.55, 0.90, cwN)) * 0.68, 0.0, 0.72);
          float cwBrk = clamp(uRaceWear.y * smoothstep(0.32, 0.60, abs(vCarbonPos.x)) * (1.0 - smoothstep(0.18, 0.42, vCarbonPos.y)) * (0.50 + 0.50 * cwN) * 0.72, 0.0, 0.76);
          float cwMud = clamp(uRaceWear.z * (1.0 - smoothstep(-0.08, 0.26, vCarbonPos.y)) * (0.40 + 0.60 * smoothstep(0.50, 0.88, cwN)) * 0.78, 0.0, 0.80);
          float cwSoot = clamp(uRaceWear.w * (1.0 - smoothstep(0.12, 0.36, abs(vCarbonPos.x))) * (1.0 - smoothstep(-2.08, -1.70, vCarbonPos.z)) * (0.60 + 0.40 * cwN) * 0.82, 0.0, 0.84);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.014, 0.015, 0.018), cwMarb);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.022, 0.017, 0.014), cwBrk);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.036, 0.025, 0.015), cwMud);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.007, 0.008, 0.010), cwSoot);
          cWearAmt = clamp(max(max(cwMarb, cwBrk), max(cwMud, cwSoot)), 0.0, 1.0);
        }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        isSatin
          ? `float roughnessFactor = roughness;
          #ifdef USE_ROUGHNESSMAP
            vec4 texelRoughness = apexSampleCarbonTri(roughnessMap, vCarbonPos, cTriW, cWeaveScale);
            float satinT = clamp((texelRoughness.g - 0.21) / 0.41, 0.0, 1.0);
            roughnessFactor = mix(0.51, mix(0.44, 0.58, satinT), 0.35 + 0.65 * cWeaveAA);
          #else
            roughnessFactor = 0.51;
          #endif`
          : isBulkhead
            ? `float roughnessFactor = roughness;
            #ifdef USE_ROUGHNESSMAP
              vec4 texelRoughness = apexSampleCarbonTri(roughnessMap, vCarbonPos, cTriW, cWeaveScale);
              float bhT = clamp((texelRoughness.g - 0.21) / 0.41, 0.0, 1.0);
              roughnessFactor = mix(0.42, mix(0.30, 0.56, bhT), 0.35 + 0.65 * cWeaveAA);
            #else
              roughnessFactor = 0.42;
            #endif`
            : isHalo
              ? `float roughnessFactor = roughness;
              #ifdef USE_ROUGHNESSMAP
                vec4 texelRoughness = apexSampleCarbonTri(roughnessMap, vCarbonPos, cTriW, cWeaveScale);
                float haloT = clamp((texelRoughness.g - 0.21) / 0.41, 0.0, 1.0);
                roughnessFactor = mix(0.36, mix(0.26, 0.48, haloT), 0.35 + 0.65 * cWeaveAA);
              #else
                roughnessFactor = 0.36;
              #endif
              roughnessFactor = mix(roughnessFactor, 0.54, (1.0 - smoothstep(-0.55, 0.25, cObjN.y)) * 0.55);`
              : isCockpit
                ? `float roughnessFactor = roughness;
                #ifdef USE_ROUGHNESSMAP
                  vec4 texelRoughness = apexSampleCarbonTri(roughnessMap, vCarbonPos, cTriW, cWeaveScale);
                  float ckT = clamp((texelRoughness.g - 0.21) / 0.41, 0.0, 1.0);
                  roughnessFactor = mix(0.36, mix(0.26, 0.50, ckT), 0.35 + 0.65 * cWeaveAA);
                #else
                  roughnessFactor = 0.36;
                #endif`
                : `float roughnessFactor = roughness;
                #ifdef USE_ROUGHNESSMAP
                  vec4 texelRoughness = apexSampleCarbonTri(roughnessMap, vCarbonPos, cTriW, cWeaveScale);
                  roughnessFactor *= mix(0.48, texelRoughness.g, 0.35 + 0.65 * cWeaveAA);
                #endif`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#ifdef USE_NORMALMAP_TANGENTSPACE
          if (cWeaveAA > 0.01) {
            vec3 cNrmX = texture2D(normalMap, vCarbonPos.zy * cWeaveScale).xyz * 2.0 - 1.0;
            vec3 cNrmY = texture2D(normalMap, vCarbonPos.xz * cWeaveScale).xyz * 2.0 - 1.0;
            vec3 cNrmZ = texture2D(normalMap, vCarbonPos.xy * cWeaveScale).xyz * 2.0 - 1.0;
            vec3 cSign = mix(vec3(-1.0), vec3(1.0), step(vec3(0.0), cObjN));
            vec3 cPertObj =
              vec3(0.0, cNrmX.y, cNrmX.x * cSign.x) * cTriW.x +
              vec3(cNrmY.x, 0.0, cNrmY.y * cSign.y) * cTriW.y +
              vec3(cNrmZ.x * cSign.z, cNrmZ.y, 0.0) * cTriW.z;
            vec3 cPertView = cPertObj.x * vCarbonAxisX + cPertObj.y * vCarbonAxisY + cPertObj.z * vCarbonAxisZ;
            normal = normalize(normal + cPertView * (normalScale.x * cWeaveAA * faceDirection));
          }
        #endif`,
      )
      .replace(
        "#include <clearcoat_normal_fragment_maps>",
        `#ifdef USE_CLEARCOAT_NORMALMAP
          if (clearcoatNormalScale.x > 0.001) {
            // Aerodynamic triplanar streaming raindrops flowing aft (-Z) along Halo, carbon wings & sidepod sills
            const float cbFreq = 6.0;
            float cbFlow = uBeadFlow;
            vec3 cbNrmX = texture2D(clearcoatNormalMap, vec2(vCarbonPos.y, vCarbonPos.z + cbFlow) * cbFreq).xyz * 2.0 - 1.0;
            vec3 cbNrmY = texture2D(clearcoatNormalMap, vec2(vCarbonPos.x, vCarbonPos.z + cbFlow) * cbFreq).xyz * 2.0 - 1.0;
            vec3 cbNrmZ = texture2D(clearcoatNormalMap, vec2(vCarbonPos.x, vCarbonPos.y - cbFlow * 0.45) * cbFreq).xyz * 2.0 - 1.0;
            vec3 cbSign = mix(vec3(-1.0), vec3(1.0), step(vec3(0.0), cObjN));
            vec3 cbPertObj =
              vec3(0.0, cbNrmX.x, cbNrmX.y * cbSign.x) * cTriW.x +
              vec3(cbNrmY.x, 0.0, cbNrmY.y * cbSign.y) * cTriW.y +
              vec3(cbNrmZ.x * cbSign.z, cbNrmZ.y, 0.0) * cTriW.z;
            vec3 cbPertView = cbPertObj.x * vCarbonAxisX + cbPertObj.y * vCarbonAxisY + cbPertObj.z * vCarbonAxisZ;
            clearcoatNormal = normalize(clearcoatNormal + cbPertView * (clearcoatNormalScale.x * 1.45 * faceDirection));
          }
        #endif`,
      )
      .replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>
        // True orthogonal warp/weft anisotropic 2x2 twill carbon GGX micro-filament specular lobe
        // (alphaT = 0.14, alphaB = 0.46) evaluated underneath Three.js isotropic clearcoat!
        {
          float cAnisoDist = (1.0 - smoothstep(6.0, 14.0, length(vViewPosition))) * cWeaveAA;
          if (cAnisoDist > 0.005) {
            vec3 cAbsN = abs(cObjN);
            vec2 cTwUv;
            vec3 cRawT;
            if (cAbsN.x >= cAbsN.y && cAbsN.x >= cAbsN.z) {
              cTwUv = vCarbonPos.zy * cWeaveScale;
              cRawT = vCarbonAxisZ;
            } else if (cAbsN.y >= cAbsN.z) {
              cTwUv = vCarbonPos.xz * cWeaveScale;
              cRawT = vCarbonAxisX;
            } else {
              cTwUv = vCarbonPos.xy * cWeaveScale;
              cRawT = vCarbonAxisX;
            }
            vec3 cTProj = cRawT - normal * dot(cRawT, normal);
            float cTLen = length(cTProj);
            vec3 cT = cTLen > 1e-4
              ? (cTProj / cTLen)
              : normalize(cross(normal, abs(normal.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
            vec3 cB = normalize(cross(normal, cT));
            vec2 cTwCell = vec2(floor(cTwUv.x * 64.0), floor(-cTwUv.y * 64.0));
            float isWarp = step(mod(cTwCell.x + cTwCell.y, 4.0), 1.999);
            vec3 cTf = isWarp > 0.5 ? cT : cB;
            vec3 cBf = isWarp > 0.5 ? cB : -cT;
            vec3 cView = normalize(vViewPosition);
            float cNdv = max(dot(normal, cView), 0.05);
            float cFres = 0.045 + 0.955 * pow(1.0 - cNdv, 4.0);
            vec3 cSunV = normalize((viewMatrix * vec4(normalize(uSunDir), 0.0)).xyz);
            float cSunNdl = max(dot(normal, cSunV), 0.0);
            float cSunGate = clamp(
              (reflectedLight.directDiffuse.r + reflectedLight.directDiffuse.g + reflectedLight.directDiffuse.b) * 3.0 +
              (reflectedLight.directSpecular.r + reflectedLight.directSpecular.g + reflectedLight.directSpecular.b) * 1.6,
              0.0, 1.0
            );
            if (cSunNdl > 0.01 && cSunGate > 0.005) {
              vec3 cHs = normalize(cSunV + cView);
              float cDs = apexAnisoGGX(cHs, normal, cTf, cBf, 0.14, 0.46);
              float cVisS = 0.25 / max(cSunNdl + cNdv, 0.18);
              vec3 cSunTint = mix(vec3(0.92, 0.96, 1.02), uSunGlowColor, 0.35);
              reflectedLight.directSpecular += cSunTint * (cDs * cVisS * cFres * cSunNdl * cSunGate * cAnisoDist * 0.16);
            }
            vec3 cSkyV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
            float cSkyNdl = max(dot(normal, cSkyV), 0.0);
            float cIndGate = clamp(dot(reflectedLight.indirectDiffuse + reflectedLight.indirectSpecular, vec3(0.333)) * 2.4, 0.0, 1.0);
            if (cSkyNdl > 0.02 && cIndGate > 0.005) {
              vec3 cHk = normalize(cSkyV + cView);
              float cDk = apexAnisoGGX(cHk, normal, cTf, cBf, 0.14, 0.46);
              float cVisK = 0.25 / max(cSkyNdl + cNdv, 0.20);
              vec3 cSkyCol = mix(uSkyHorizonColor, uSkyTopColor, 0.35) + vec3(0.20, 0.22, 0.28) * uHeadlightInt;
              reflectedLight.indirectSpecular += cSkyCol * (cDk * cVisK * cFres * cSkyNdl * cIndGate * cAnisoDist * 0.11);
            }
          }
        }`,
      );
    if (isBulkhead) {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>
        float bhEndY = smoothstep(0.18, 0.38, vCarbonPos.y);
        float bhEndZ = 1.0 - smoothstep(0.38, 0.68, vCarbonPos.z);
        float bhEndAO = clamp(mix(0.56, 1.0, bhEndY) * mix(0.62, 1.0, bhEndZ), 0.42, 1.0);
        reflectedLight.indirectDiffuse *= mix(0.62, 1.0, bhEndAO);
        reflectedLight.indirectSpecular *= mix(0.46, 0.90, bhEndAO);
        #ifdef USE_CLEARCOAT
          clearcoatSpecularIndirect *= mix(0.38, 0.85, bhEndAO);
        #endif`,
      );
    }
    if (isGlossy) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <lights_physical_fragment>",
          `#include <lights_physical_fragment>
          float apexPx = length(fwidth(vCarbonPos));
          float apexSpecAA = smoothstep(0.005, 0.028, apexPx) * 0.18;
          float geomSpecAA = clamp(length(fwidth(normal)) * 0.38, 0.0, 0.18);
          float rAA = max(apexSpecAA * 0.65, geomSpecAA);
          float cAA = max(apexSpecAA, geomSpecAA);
          material.roughness = min(1.0, sqrt(material.roughness * material.roughness + rAA * rAA));
          ${isObsidian ? "material.roughness = mix(material.roughness, 0.92, obsUndercut);" : ""}
          #ifdef USE_CLEARCOAT
            material.clearcoatRoughness = min(1.0, sqrt(material.clearcoatRoughness * material.clearcoatRoughness + cAA * cAA));
            material.clearcoat *= (1.0 - cWearAmt * 0.70);
            material.clearcoatRoughness = mix(material.clearcoatRoughness, 0.88, cWearAmt * 0.68);
            ${isObsidian ? "material.clearcoat *= (1.0 - obsUndercut * 0.92); material.clearcoatRoughness = mix(material.clearcoatRoughness, 0.86, obsUndercut);" : ""}
          #endif`,
        )
        .replace(
          "#include <lights_fragment_end>",
          `#include <lights_fragment_end>
          reflectedLight.directSpecular = reflectedLight.directSpecular / (1.0 + reflectedLight.directSpecular * 0.20);
          #ifdef USE_CLEARCOAT
            clearcoatSpecularDirect = clearcoatSpecularDirect / (1.0 + clearcoatSpecularDirect * 0.20);
            ${isObsidian ? "clearcoatSpecularDirect *= (1.0 - obsUndercut * 0.90); clearcoatSpecularIndirect *= (1.0 - obsUndercut * 0.90);" : ""}
          #endif
          ${isObsidian ? "reflectedLight.directSpecular *= (1.0 - obsUndercut * 0.88); reflectedLight.indirectSpecular *= (1.0 - obsUndercut * 0.88); reflectedLight.indirectDiffuse *= (1.0 - obsUndercut * 0.72);" : ""}
          ${isHalo ? "if (uHaloGhost > 0.01) { float hGhostNdv = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0); float hGhostRim = pow(max(0.0, 1.0 - hGhostNdv), 1.85); float hTopBlend = smoothstep(0.62, 0.77, vCarbonPos.y); float hGhostA = mix(mix(0.08, 0.58, hGhostRim), 1.0, hTopBlend); diffuseColor.a = mix(diffuseColor.a, hGhostA, clamp(uHaloGhost, 0.0, 1.0)); reflectedLight.indirectSpecular += vec3(0.28, 0.34, 0.42) * (hGhostRim * (1.0 - hTopBlend * 0.85) * uHaloGhost); }" : ""}`,
        );
    }
    if (hasNightFill) {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        if (uCockpitNightFill > 0.001 || dot(uShiftGlowCol, uShiftGlowCol) > 1e-5) {
          float ckPanelDist = length(vCarbonPos - vec3(0.0, 0.36, 0.50));
          float ckPanelFalloff = exp(-ckPanelDist * ckPanelDist * 5.2);
          vec3 ckOledSpill = (diffuseColor.rgb * 0.68 + vec3(0.007, 0.0095, 0.0125)) * vec3(0.84, 0.94, 1.08)
            * (uCockpitNightFill * (0.42 + 0.38 * ckPanelFalloff));
          vec3 ckShiftSpill = (diffuseColor.rgb * 0.72 + vec3(0.010, 0.012, 0.015)) * uShiftGlowCol * (0.20 * ckPanelFalloff);
          totalEmissiveRadiance += ckOledSpill + ckShiftSpill;
        }`,
      );
    }
    if (hasThermal) {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        float wwH = clamp((uBrakeHeat - 0.44) / 0.56, 0.0, 1.0);
        if (wwH > 0.001) {
          float wwR = length(vCarbonPos.yz);
          float wwProx = 1.0 - smoothstep(0.05, 0.21, wwR);
          vec3 wwN = normalize(vCarbonObjN);
          float wwOut = clamp(uSideSign * wwN.x, 0.0, 1.0);
          float wwRear = clamp(-wwN.z, 0.0, 1.0);
          float wwMask = wwProx * (0.34 + 0.48 * wwOut + 0.46 * wwRear);
          vec3 wwGlow = mix(vec3(0.90, 0.07, 0.005), vec3(1.0, 0.24, 0.018), wwH);
          totalEmissiveRadiance += wwGlow * (pow(wwH, 1.35) * 0.65 * wwMask);
        }`,
      );
    }
    if (hasRearBounce) {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        if (uRearBounce > 0.001) {
          float dRain = length(vCarbonPos - vec3(0.0, 0.14, -2.14));
          float rbRain = exp(-dRain * dRain * 18.0);
          float rbEndplate = smoothstep(0.70, 0.78, abs(vCarbonPos.x))
            * smoothstep(0.42, 0.58, vCarbonPos.y)
            * smoothstep(1.80, 2.05, -vCarbonPos.z)
            * 0.35;
          vec3 rbN = normalize(vCarbonObjN);
          float rbFacing = 0.42 + 0.58 * clamp(-rbN.z * 0.72 + abs(rbN.x) * 0.46 - rbN.y * 0.32, 0.0, 1.0);
          totalEmissiveRadiance += vec3(0.95, 0.06, 0.045) * (uRearBounce * (rbRain + rbEndplate) * rbFacing);
        }`,
      );
    }
    applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
  };
  return mat;
}

/**
 * Object-space XY-projected dark louvered & honeycomb radiator core shader with
 * deep cavity ambient occlusion (#030406 matte holes, thin dark-metallic fin edges)
 * so golden-hour low sun NEVER produces mustard-tan glare in sidepod intakes.
 */
function applyRadiatorLouverShader(mat) {
  if (!mat) return mat;
  mat.customProgramCacheKey = () => "apex_radiator_louver_2026";
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vRadPos;
        varying vec3 vRadObjN;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vRadPos = position;
        vRadObjN = objectNormal;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vRadPos;
        varying vec3 vRadObjN;`,
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        vec2 radXY = vRadPos.xy * vec2(85.0, 118.0);
        float radFoot = max(length(fwidth(radXY.x)), length(fwidth(radXY.y)));
        float radAA = 1.0 - smoothstep(0.30, 1.35, radFoot);
        float radRowF = fract(radXY.y);
        float radRowIdx = floor(radXY.y);
        float radColF = fract(radXY.x + mod(radRowIdx, 2.0) * 0.5);
        float radLouver = 1.0 - smoothstep(0.10, 0.22, min(radRowF, 1.0 - radRowF));
        float radRib = 1.0 - smoothstep(0.08, 0.20, min(radColF, 1.0 - radColF));
        float radFinMask = clamp(max(radLouver, radRib * 0.72), 0.0, 1.0) * radAA;
        // Deep recessed sidepod/airbox cavity AO: dark matte #030406 cells + damped dark metallic fins
        float radRecessAO = mix(0.28, 0.82, smoothstep(0.45, 0.56, vRadPos.z));
        vec3 radCavityCol = vec3(0.0020, 0.0025, 0.0036);
        vec3 radFinCol = vec3(0.014, 0.017, 0.022);
        diffuseColor.rgb = mix(radCavityCol, radFinCol, radFinMask) * radRecessAO;`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(0.98, 0.56, radFinMask);`,
      )
      .replace(
        "#include <metalnessmap_fragment>",
        `#include <metalnessmap_fragment>
        metalnessFactor = mix(0.04, 0.24, radFinMask);`,
      )
      .replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>
        reflectedLight.directSpecular *= mix(0.06, 0.18, radFinMask);
        reflectedLight.indirectSpecular *= mix(0.05, 0.14, radFinMask);
        reflectedLight.indirectDiffuse *= 0.45;`,
      );
  };
  return mat;
}

/**
 * Longitudinal titanium thermal oxidation patina gradient on rear exhaust tips
 * (raw satin titanium -> straw-gold -> temper violet -> electric heat-blue across z = -1.94..-2.14).
 */
function applyExhaustPatinaShader(mat, exhaustGlowUniform = null) {
  if (!mat) return mat;
  const glowU = exhaustGlowUniform ?? _ZERO_UNIFORM;
  mat.customProgramCacheKey = () => "apex_exhaust_ti_patina_2026";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uExhaustGlow = glowU;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vExhPos;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vExhPos = position;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uExhaustGlow;
        varying vec3 vExhPos;`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float exhTipMask = 1.0 - smoothstep(-1.94, -1.86, vExhPos.z);
        if (exhTipMask > 0.001) {
          float exhT = clamp((-vExhPos.z - 1.94) / 0.20, 0.0, 1.0);
          float exhWave = 0.04 * sin(atan(vExhPos.y - 0.215, abs(vExhPos.x) - 0.095) * 3.0 + vExhPos.z * 22.0);
          float tPat = clamp(exhT + exhWave, 0.0, 1.0);
          // Authentic dark satin metallic heat-blued titanium/Inconel patina with carbon soot exit rim
          vec3 tiRaw    = vec3(0.32, 0.34, 0.39);
          vec3 tiStraw  = vec3(0.46, 0.36, 0.19);
          vec3 tiViolet = vec3(0.24, 0.15, 0.36);
          vec3 tiBlue   = vec3(0.12, 0.24, 0.48);
          vec3 patCol = mix(tiRaw, tiStraw, smoothstep(0.06, 0.38, tPat));
          patCol = mix(patCol, tiViolet, smoothstep(0.38, 0.68, tPat));
          patCol = mix(patCol, tiBlue, smoothstep(0.68, 0.95, tPat));
          float tipSoot = 1.0 - smoothstep(-2.142, -2.105, vExhPos.z);
          patCol = mix(patCol, vec3(0.045, 0.046, 0.055), tipSoot * 0.58);
          diffuseColor.rgb = mix(diffuseColor.rgb, patCol, exhTipMask * 0.94);
        }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        float exhRoughT = 1.0 - smoothstep(-2.14, -1.90, vExhPos.z);
        roughnessFactor = mix(roughnessFactor, 0.26, exhRoughT * 0.35);`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        // Strictly dark heat-blued titanium below sustained WOT threshold (uExhaustGlow <= 0.52);
        // subtle deep cherry-red inner collector glow ONLY under sustained high-load WOT!
        float exhWarm = clamp((uExhaustGlow - 0.52) / 0.48, 0.0, 1.0);
        if (exhWarm > 0.005) {
          float exhCore = smoothstep(-2.14, -2.01, vExhPos.z) * (1.0 - smoothstep(-1.76, -1.48, vExhPos.z));
          float exhLip = (1.0 - smoothstep(-2.12, -2.07, vExhPos.z)) * smoothstep(-2.155, -2.125, vExhPos.z) * 0.18;
          float exhWeld = 0.78 + 0.22 * sin(vExhPos.z * 36.0);
          vec3 exhCol = mix(vec3(0.54, 0.016, 0.002), vec3(0.92, 0.12, 0.008), smoothstep(0.10, 0.90, exhWarm));
          totalEmissiveRadiance += exhCol * (pow(exhWarm, 1.75) * 1.40 * max(exhCore, exhLip) * exhWeld);
        }`,
      );
    applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
  };
  return mat;
}

/**
 * Vertex-strain carbon delamination, clearcoat shatter & primer paint-scratch hook
 * for deformable player bodywork. Zero-overhead exact no-op when `aStrain == 0.0`
 * (pristine car!), keyed deterministically with `_dmg_v2_pnt` (painted) or
 * `_dmg_v2_raw` (bare carbon) — zero `material.needsUpdate`.
 */
function applyBodyDamageShader(mat, baseKey = "body", isPainted = true) {
  if (!mat || mat.userData?.hasBodyDamageShader) return mat;
  mat.userData.hasBodyDamageShader = true;
  mat.userData.damageIsPainted = Boolean(isPainted);
  const hasOwnKey = Object.prototype.hasOwnProperty.call(mat, "customProgramCacheKey")
    && typeof mat.customProgramCacheKey === "function";
  const hasOwnCompile = Object.prototype.hasOwnProperty.call(mat, "onBeforeCompile")
    && typeof mat.onBeforeCompile === "function";
  const prevKeyFn = hasOwnKey ? mat.customProgramCacheKey.bind(mat) : null;
  const prevCompile = hasOwnCompile ? mat.onBeforeCompile.bind(mat) : null;
  const baseId = prevKeyFn ? prevKeyFn() : ("apex_body_" + baseKey + "_2026");
  const dmgCacheKey = `${baseId}_dmg_v2_${isPainted ? "pnt" : "raw"}`;
  mat.customProgramCacheKey = () => dmgCacheKey;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile(shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        attribute float aStrain;
        varying float vStrain;
        varying vec3 vDmgPos;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vStrain = aStrain;
        vDmgPos = position;`,
      );
    const dmgAlphamapBody = isPainted
      ? `float dmgChip = smoothstep(0.32, 0.43, dmgField);
          float dmgPrimerRing = smoothstep(0.26, 0.32, dmgField) * (1.0 - smoothstep(0.34, 0.41, dmgField));
          vec3 dmgCarbon = vec3(0.015, 0.017, 0.022) + vec3(0.022) * dmgWeave * dmgWeaveAA;
          vec3 dmgPrimer = vec3(0.20, 0.22, 0.25);
          vec3 dmgMetalScrape = vec3(0.38, 0.41, 0.46);
          diffuseColor.rgb = mix(diffuseColor.rgb, dmgPrimer, clamp(dmgPrimerRing * 0.72, 0.0, 0.75));
          diffuseColor.rgb = mix(diffuseColor.rgb, dmgCarbon, dmgChip * 0.96);
          diffuseColor.rgb = mix(diffuseColor.rgb, dmgMetalScrape, clamp(dmgStreakMask * (0.42 + 0.26 * (1.0 - dmgChip)), 0.0, 0.58));
          diffuseColor.rgb *= (1.0 - dmgAmt * 0.14);`
      : `float dmgFray = smoothstep(0.24, 0.52, dmgField);
          vec3 dmgCarbon = vec3(0.011, 0.013, 0.017) + vec3(0.016) * dmgWeave * dmgWeaveAA;
          vec3 dmgResinScuff = vec3(0.085, 0.092, 0.105);
          diffuseColor.rgb = mix(diffuseColor.rgb, dmgCarbon, dmgFray * 0.88);
          diffuseColor.rgb = mix(diffuseColor.rgb, dmgResinScuff, clamp(dmgStreakMask * 0.28, 0.0, 0.28));
          diffuseColor.rgb *= (1.0 - dmgAmt * 0.12);`;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying float vStrain;
        varying vec3 vDmgPos;
        float apexDmgHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float apexDmgNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(apexDmgHash(i), apexDmgHash(i + vec2(1.0, 0.0)), u.x),
            mix(apexDmgHash(i + vec2(0.0, 1.0)), apexDmgHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }`,
      )
      .replace(
        "#include <alphamap_fragment>",
        `#include <alphamap_fragment>
        if (vStrain > 0.001) {
          float dmgAmt = smoothstep(0.012, 0.45, vStrain);
          vec2 dmgCoord = vDmgPos.xz * 26.0 + vec2(vDmgPos.y * 34.0, -vDmgPos.y * 19.0);
          float dmgGrain = apexDmgNoise(dmgCoord * 1.8) * 0.65 + apexDmgNoise(dmgCoord * 5.2) * 0.35;
          float warp = apexDmgNoise(vDmgPos.zy * 5.0) * 1.8;
          vec2 dmgScrapeUv = vec2((vDmgPos.x + vDmgPos.y * 1.35 + warp) * 34.0, vDmgPos.z * 5.2 + warp * 0.7);
          float rawStreak = apexDmgNoise(dmgScrapeUv) * 0.65 + apexDmgNoise(dmgScrapeUv * vec2(2.3, 1.4)) * 0.35;
          float dmgStreak = smoothstep(0.56, 0.82, dmgGrain) * smoothstep(0.72, 0.94, rawStreak);
          float dmgWeave = 0.5 + 0.5 * sin(vDmgPos.x * 260.0 + vDmgPos.z * 260.0) * sin(vDmgPos.z * 260.0 - vDmgPos.y * 260.0);
          float dmgWeaveAA = 1.0 - smoothstep(0.35, 1.35, length(fwidth(vDmgPos)) * 42.0);
          float dmgField = dmgAmt * (0.72 + 0.86 * dmgGrain);
          float dmgStreakMask = dmgStreak * smoothstep(0.03, 0.28, dmgAmt);
          ${dmgAlphamapBody}
        }`,
      )
      .replace(
        "#include <metalnessmap_fragment>",
        `#include <metalnessmap_fragment>
        if (vStrain > 0.001) {
          float dmgR = smoothstep(0.012, 0.45, vStrain);
          roughnessFactor = mix(roughnessFactor, 0.88, dmgR * 0.86);
          metalnessFactor *= (1.0 - dmgR * 0.68);
        }`,
      )
      .replace(
        "#include <lights_physical_fragment>",
        `#include <lights_physical_fragment>
        if (vStrain > 0.001) {
          float dmgC = smoothstep(0.012, 0.45, vStrain);
          #ifdef USE_CLEARCOAT
            material.clearcoat *= (1.0 - dmgC * 0.90);
            material.clearcoatRoughness = mix(material.clearcoatRoughness, 0.92, dmgC * 0.88);
          #endif
        }`,
      );
  };
  return mat;
}

/**
 * Triplanar stitched charcoal Nomex/Alcantara shader with subtle cockpit-depth
 * footwell ambient occlusion so the monocoque tub looks tactile and grounded.
 */
function applyCockpitLiningShader(mat) {
  if (typeof document === "undefined" || !mat) return mat;
  mat.customProgramCacheKey = () => "apex_cockpit_lining_2026";
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vLiningPos;
        varying vec3 vLiningObjN;
        varying vec3 vLiningAxisX;
        varying vec3 vLiningAxisY;
        varying vec3 vLiningAxisZ;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vLiningPos = position;
        vLiningObjN = objectNormal;
        vLiningAxisX = normalize(normalMatrix * vec3(1.0, 0.0, 0.0));
        vLiningAxisY = normalize(normalMatrix * vec3(0.0, 1.0, 0.0));
        vLiningAxisZ = normalize(normalMatrix * vec3(0.0, 0.0, 1.0));`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vLiningPos;
        varying vec3 vLiningObjN;
        varying vec3 vLiningAxisX;
        varying vec3 vLiningAxisY;
        varying vec3 vLiningAxisZ;
        vec4 apexSampleLiningTri(sampler2D tex, vec3 p, vec3 w, float scale) {
          return texture2D(tex, p.zy * scale) * w.x
               + texture2D(tex, p.xz * scale) * w.y
               + texture2D(tex, p.xy * scale) * w.z;
        }`,
      )
      .replace(
        "#include <map_fragment>",
        `vec3 lObjN = normalize(vLiningObjN);
        vec3 lTriW = pow(abs(lObjN), vec3(5.0));
        lTriW /= max(lTriW.x + lTriW.y + lTriW.z, 1e-5);
        const float lScale = 10.5;
        float lFootprint = max(max(fwidth(vLiningPos.x), fwidth(vLiningPos.y)), fwidth(vLiningPos.z)) * lScale;
        float lAA = 1.0 - smoothstep(0.22, 0.90, lFootprint);
        float lTubY = smoothstep(0.14, 0.39, vLiningPos.y);
        float lFootZ = 1.0 - smoothstep(0.34, 0.80, vLiningPos.z);
        float lCockpitAO = mix(0.30, 1.0, lTubY) * mix(0.46, 1.0, lFootZ);
        #ifdef USE_MAP
          vec4 lDiffuse = apexSampleLiningTri(map, vLiningPos, lTriW, lScale);
          diffuseColor *= lDiffuse;
        #endif
        diffuseColor.rgb *= mix(0.56, 1.0, lCockpitAO);`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `float roughnessFactor = roughness;
        #ifdef USE_ROUGHNESSMAP
          vec4 lRough = apexSampleLiningTri(roughnessMap, vLiningPos, lTriW, lScale);
          roughnessFactor *= mix(0.95, lRough.g, 0.45 + 0.55 * lAA);
        #endif`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#ifdef USE_NORMALMAP_TANGENTSPACE
          if (lAA > 0.01) {
            vec3 lNrmX = texture2D(normalMap, vLiningPos.zy * lScale).xyz * 2.0 - 1.0;
            vec3 lNrmY = texture2D(normalMap, vLiningPos.xz * lScale).xyz * 2.0 - 1.0;
            vec3 lNrmZ = texture2D(normalMap, vLiningPos.xy * lScale).xyz * 2.0 - 1.0;
            vec3 lSign = mix(vec3(-1.0), vec3(1.0), step(vec3(0.0), lObjN));
            vec3 lPertObj =
              vec3(0.0, lNrmX.y, lNrmX.x * lSign.x) * lTriW.x +
              vec3(lNrmY.x, 0.0, lNrmY.y * lSign.y) * lTriW.y +
              vec3(lNrmZ.x * lSign.z, lNrmZ.y, 0.0) * lTriW.z;
            vec3 lPertView = lPertObj.x * vLiningAxisX + lPertObj.y * vLiningAxisY + lPertObj.z * vLiningAxisZ;
            normal = normalize(normal + lPertView * (normalScale.x * lAA * faceDirection));
          }
        #endif`,
      )
      .replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>
        reflectedLight.indirectDiffuse *= lCockpitAO;
        reflectedLight.indirectSpecular *= lCockpitAO * 0.24;`,
      );
    applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
  };
  return mat;
}

/** Validate that a loaded GLTF/GLB asset contains at least one mesh with vertices. */
function hasValidHeroMesh(gltf) {
  if (!gltf?.scene) return false;
  let found = false;
  gltf.scene.traverse((node) => {
    if (node.isMesh && node.geometry?.attributes?.position?.count > 0) found = true;
  });
  return found;
}

/**
 * Split vertex indices strictly along sharp edges (> creaseDeg) while keeping
 * smooth curves indexed so computeVertexNormals() (including Crumple) stays razor-crisp
 * on flat aero plates (FW_Endplate, Shark_Fin, Venturi_Floor) and silky on curved bodywork.
 */
function computeCreaseSplitNormals(geo, creaseDeg = 38) {
  const posAttr = geo.attributes.position;
  if (!posAttr || posAttr.count < 3) return geo;
  const vCount = posAttr.count;
  const posArr = posAttr.array;
  const uvAttr = geo.attributes.uv;
  const uvArr = uvAttr?.array || null;
  const srcIdx = geo.index ? geo.index.array : null;
  const triCount = Math.floor((srcIdx ? srcIdx.length : vCount) / 3);
  if (triCount === 0) return geo;

  const cosThresh = Math.cos(THREE.MathUtils.degToRad(creaseDeg));
  const faceNx = new Float32Array(triCount);
  const faceNy = new Float32Array(triCount);
  const faceNz = new Float32Array(triCount);
  const triV = new Uint32Array(triCount * 3);
  const vertTris = Array.from({ length: vCount }, () => []);

  for (let t = 0; t < triCount; t++) {
    const i0 = srcIdx ? srcIdx[t * 3] : t * 3;
    const i1 = srcIdx ? srcIdx[t * 3 + 1] : t * 3 + 1;
    const i2 = srcIdx ? srcIdx[t * 3 + 2] : t * 3 + 2;
    triV[t * 3] = i0;
    triV[t * 3 + 1] = i1;
    triV[t * 3 + 2] = i2;
    vertTris[i0].push(t);
    vertTris[i1].push(t);
    vertTris[i2].push(t);

    const ax = posArr[i0 * 3], ay = posArr[i0 * 3 + 1], az = posArr[i0 * 3 + 2];
    const ex1 = posArr[i1 * 3] - ax, ey1 = posArr[i1 * 3 + 1] - ay, ez1 = posArr[i1 * 3 + 2] - az;
    const ex2 = posArr[i2 * 3] - ax, ey2 = posArr[i2 * 3 + 1] - ay, ez2 = posArr[i2 * 3 + 2] - az;
    const nx = ey1 * ez2 - ez1 * ey2;
    const ny = ez1 * ex2 - ex1 * ez2;
    const nz = ex1 * ey2 - ey1 * ex2;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-10) {
      faceNx[t] = nx / len;
      faceNy[t] = ny / len;
      faceNz[t] = nz / len;
    } else {
      faceNy[t] = 1;
    }
  }

  let needsSplit = false;
  const outPos = Array.from(posArr);
  const outUv = uvArr ? Array.from(uvArr) : null;
  const outIdx = new Uint32Array(triV);
  let nextVert = vCount;

  for (let v = 0; v < vCount; v++) {
    const list = vertTris[v];
    const m = list.length;
    if (m <= 1) continue;
    let sharp = false;
    for (let a = 0; a < m && !sharp; a++) {
      const ta = list[a];
      const nax = faceNx[ta], nay = faceNy[ta], naz = faceNz[ta];
      for (let b = a + 1; b < m; b++) {
        const tb = list[b];
        if (nax * faceNx[tb] + nay * faceNy[tb] + naz * faceNz[tb] < cosThresh) {
          sharp = true;
          break;
        }
      }
    }
    if (!sharp) continue;
    needsSplit = true;

    // Connected components of incident faces linked by dot >= cosThresh
    const visited = new Uint8Array(m);
    let compId = 0;
    for (let start = 0; start < m; start++) {
      if (visited[start]) continue;
      const queue = [start];
      visited[start] = 1;
      for (let q = 0; q < queue.length; q++) {
        const cur = list[queue[q]];
        const ncx = faceNx[cur], ncy = faceNy[cur], ncz = faceNz[cur];
        for (let nb = 0; nb < m; nb++) {
          if (visited[nb]) continue;
          const nt = list[nb];
          if (ncx * faceNx[nt] + ncy * faceNy[nt] + ncz * faceNz[nt] >= cosThresh) {
            visited[nb] = 1;
            queue.push(nb);
          }
        }
      }
      if (compId > 0) {
        const dup = nextVert++;
        outPos.push(posArr[v * 3], posArr[v * 3 + 1], posArr[v * 3 + 2]);
        if (outUv) outUv.push(uvArr[v * 2], uvArr[v * 2 + 1]);
        for (let q = 0; q < queue.length; q++) {
          const tri = list[queue[q]];
          const base = tri * 3;
          if (outIdx[base] === v) outIdx[base] = dup;
          if (outIdx[base + 1] === v) outIdx[base + 1] = dup;
          if (outIdx[base + 2] === v) outIdx[base + 2] = dup;
        }
      }
      compId++;
    }
  }

  if (!needsSplit) {
    geo.computeVertexNormals();
    return geo;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(outPos, 3));
  if (outUv) out.setAttribute("uv", new THREE.Float32BufferAttribute(outUv, 2));
  out.setIndex(new THREE.BufferAttribute(nextVert < 65536 ? new Uint16Array(outIdx) : outIdx, 1));
  out.computeVertexNormals();
  geo.dispose();
  return out;
}

/**
 * Strip indexed triangles touching a specified 3D predicate region and compact
 * remaining vertices cleanly so replaced hero components leave zero orphaned verts.
 */
function stripTrianglesInRegion(geo, pred) {
  const posAttr = geo.attributes.position;
  if (!posAttr || posAttr.count < 3) return geo;
  const posArr = posAttr.array;
  const uvAttr = geo.attributes.uv;
  const uvArr = uvAttr?.array || null;
  const srcIdx = geo.index ? geo.index.array : null;
  const triCount = Math.floor((srcIdx ? srcIdx.length : posAttr.count) / 3);
  if (triCount === 0) return geo;

  const keptTris = [];
  let removed = 0;
  for (let t = 0; t < triCount; t++) {
    const i0 = srcIdx ? srcIdx[t * 3] : t * 3;
    const i1 = srcIdx ? srcIdx[t * 3 + 1] : t * 3 + 1;
    const i2 = srcIdx ? srcIdx[t * 3 + 2] : t * 3 + 2;
    if (
      pred(posArr[i0 * 3], posArr[i0 * 3 + 1], posArr[i0 * 3 + 2]) ||
      pred(posArr[i1 * 3], posArr[i1 * 3 + 1], posArr[i1 * 3 + 2]) ||
      pred(posArr[i2 * 3], posArr[i2 * 3 + 1], posArr[i2 * 3 + 2])
    ) {
      removed++;
      continue;
    }
    keptTris.push(i0, i1, i2);
  }
  if (removed === 0) return geo;

  const remap = new Int32Array(posAttr.count).fill(-1);
  const newPos = [];
  const newUv = uvArr ? [] : null;
  const newIdx = new Uint32Array(keptTris.length);
  let nextV = 0;
  for (let k = 0; k < keptTris.length; k++) {
    const old = keptTris[k];
    let nv = remap[old];
    if (nv === -1) {
      nv = nextV++;
      remap[old] = nv;
      newPos.push(posArr[old * 3], posArr[old * 3 + 1], posArr[old * 3 + 2]);
      if (newUv) newUv.push(uvArr[old * 2], uvArr[old * 2 + 1]);
    }
    newIdx[k] = nv;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(newPos, 3));
  if (newUv) out.setAttribute("uv", new THREE.Float32BufferAttribute(newUv, 2));
  out.setIndex(new THREE.BufferAttribute(nextV < 65536 ? new Uint16Array(newIdx) : newIdx, 1));
  geo.dispose();
  return out;
}

/**
 * Exact Sutherland-Hodgman triangle-plane splitter on an indexed or non-indexed BufferGeometry.
 * Splits any triangle straddling `p[axisIndex] === planeVal` along its exact intersection edge
 * with linearly interpolated `position` (clamped on-plane), renormalized `normal`, `uv`,
 * optional `aMirrorUv`, and optional `aStrain` — producing razor-clean panel seams with zero
 * sawtooth spikes and exact area/silhouette conservation.
 */
function splitWorkTrianglesByPlane(work, triList, axisIndex, planeVal) {
  const EPS = 1e-6;
  const pos = work.pos;
  const nrm = work.nrm;
  const uv = work.uv;
  const mUv = work.mUv;
  const strain = work.strain;
  const greaterTris = [];
  const lessTris = [];
  const edgeCache = new Map();

  const splitEdge = (u, v, du, dv) => {
    const lo = u < v ? u : v;
    const hi = u < v ? v : u;
    const key = lo * 4194304 + hi;
    const hit = edgeCache.get(key);
    if (hit !== undefined) return hit;

    const dLo = u < v ? du : dv;
    const dHi = u < v ? dv : du;
    const denom = dHi - dLo;
    const t = denom !== 0 ? Math.max(0, Math.min(1, -dLo / denom)) : 0.5;
    const idx = pos.length / 3;

    const lo3 = lo * 3;
    const hi3 = hi * 3;
    let px = pos[lo3] + (pos[hi3] - pos[lo3]) * t;
    let py = pos[lo3 + 1] + (pos[hi3 + 1] - pos[lo3 + 1]) * t;
    let pz = pos[lo3 + 2] + (pos[hi3 + 2] - pos[lo3 + 2]) * t;
    if (axisIndex === 0) px = planeVal;
    else if (axisIndex === 1) py = planeVal;
    else pz = planeVal;
    pos.push(px, py, pz);

    if (nrm) {
      let nx = nrm[lo3] + (nrm[hi3] - nrm[lo3]) * t;
      let ny = nrm[lo3 + 1] + (nrm[hi3 + 1] - nrm[lo3 + 1]) * t;
      let nz = nrm[lo3 + 2] + (nrm[hi3 + 2] - nrm[lo3 + 2]) * t;
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen > 1e-8) {
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
      } else {
        nx = nrm[lo3];
        ny = nrm[lo3 + 1];
        nz = nrm[lo3 + 2];
      }
      nrm.push(nx, ny, nz);
    }
    if (uv) {
      const lo2 = lo * 2;
      const hi2 = hi * 2;
      uv.push(
        uv[lo2] + (uv[hi2] - uv[lo2]) * t,
        uv[lo2 + 1] + (uv[hi2 + 1] - uv[lo2 + 1]) * t,
      );
    }
    if (mUv) {
      const lo2 = lo * 2;
      const hi2 = hi * 2;
      mUv.push(
        mUv[lo2] + (mUv[hi2] - mUv[lo2]) * t,
        mUv[lo2 + 1] + (mUv[hi2 + 1] - mUv[lo2 + 1]) * t,
      );
    }
    if (strain) {
      strain.push(strain[lo] + (strain[hi] - strain[lo]) * t);
    }
    edgeCache.set(key, idx);
    return idx;
  };

  for (let k = 0; k < triList.length; k += 3) {
    const i0 = triList[k];
    const i1 = triList[k + 1];
    const i2 = triList[k + 2];
    const d0 = pos[i0 * 3 + axisIndex] - planeVal;
    const d1 = pos[i1 * 3 + axisIndex] - planeVal;
    const d2 = pos[i2 * 3 + axisIndex] - planeVal;
    const s0 = d0 > EPS ? 1 : (d0 < -EPS ? -1 : 0);
    const s1 = d1 > EPS ? 1 : (d1 < -EPS ? -1 : 0);
    const s2 = d2 > EPS ? 1 : (d2 < -EPS ? -1 : 0);

    if (s0 <= 0 && s1 <= 0 && s2 <= 0) {
      lessTris.push(i0, i1, i2);
    } else if (s0 >= 0 && s1 >= 0 && s2 >= 0) {
      greaterTris.push(i0, i1, i2);
    } else if (s0 === 0) {
      const m = splitEdge(i1, i2, d1, d2);
      if (s1 > 0) {
        greaterTris.push(i0, i1, m);
        lessTris.push(i0, m, i2);
      } else {
        lessTris.push(i0, i1, m);
        greaterTris.push(i0, m, i2);
      }
    } else if (s1 === 0) {
      const m = splitEdge(i2, i0, d2, d0);
      if (s2 > 0) {
        greaterTris.push(i1, i2, m);
        lessTris.push(i1, m, i0);
      } else {
        lessTris.push(i1, i2, m);
        greaterTris.push(i1, m, i0);
      }
    } else if (s2 === 0) {
      const m = splitEdge(i0, i1, d0, d1);
      if (s0 > 0) {
        greaterTris.push(i2, i0, m);
        lessTris.push(i2, m, i1);
      } else {
        lessTris.push(i2, i0, m);
        greaterTris.push(i2, m, i1);
      }
    } else {
      // Rotate cyclically so `a` is the lone vertex on one side and `(b, c)` are on the opposite side
      let a, b, c, da, db, dc, sa;
      if (s0 !== s1 && s0 !== s2) {
        a = i0; b = i1; c = i2; da = d0; db = d1; dc = d2; sa = s0;
      } else if (s1 !== s0 && s1 !== s2) {
        a = i1; b = i2; c = i0; da = d1; db = d2; dc = d0; sa = s1;
      } else {
        a = i2; b = i0; c = i1; da = d2; db = d0; dc = d1; sa = s2;
      }
      const mAB = splitEdge(a, b, da, db);
      const mAC = splitEdge(a, c, da, dc);
      if (sa > 0) {
        greaterTris.push(a, mAB, mAC);
        lessTris.push(mAB, b, c, mAB, c, mAC);
      } else {
        lessTris.push(a, mAB, mAC);
        greaterTris.push(mAB, b, c, mAB, c, mAC);
      }
    }
  }

  return { greaterTris, lessTris };
}

function compactWorkGeometry(work, tris) {
  if (!tris || tris.length === 0) return null;
  const vCount = work.pos.length / 3;
  const remap = new Int32Array(vCount).fill(-1);
  const newPos = [];
  const newNrm = work.nrm ? [] : null;
  const newUv = work.uv ? [] : null;
  const newMUv = work.mUv ? [] : null;
  const newStrain = work.strain ? [] : null;
  const newIdx = new Uint32Array(tris.length);
  let nextV = 0;

  for (let k = 0; k < tris.length; k++) {
    const old = tris[k];
    let nv = remap[old];
    if (nv === -1) {
      nv = nextV++;
      remap[old] = nv;
      const o3 = old * 3;
      newPos.push(work.pos[o3], work.pos[o3 + 1], work.pos[o3 + 2]);
      if (newNrm) newNrm.push(work.nrm[o3], work.nrm[o3 + 1], work.nrm[o3 + 2]);
      if (newUv) {
        const o2 = old * 2;
        newUv.push(work.uv[o2], work.uv[o2 + 1]);
      }
      if (newMUv) {
        const o2 = old * 2;
        newMUv.push(work.mUv[o2], work.mUv[o2 + 1]);
      }
      if (newStrain) newStrain.push(work.strain[old]);
    }
    newIdx[k] = nv;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(newPos, 3));
  if (newNrm) out.setAttribute("normal", new THREE.Float32BufferAttribute(newNrm, 3));
  if (newUv) out.setAttribute("uv", new THREE.Float32BufferAttribute(newUv, 2));
  if (newMUv) out.setAttribute("aMirrorUv", new THREE.Float32BufferAttribute(newMUv, 2));
  if (newStrain) {
    const attr = new THREE.Float32BufferAttribute(newStrain, 1);
    attr.setUsage(THREE.DynamicDrawUsage);
    out.setAttribute("aStrain", attr);
  }
  out.setIndex(new THREE.BufferAttribute(nextV < 65536 ? new Uint16Array(newIdx) : newIdx, 1));
  return out;
}

function createWorkFromGeometry(geo) {
  const posAttr = geo?.attributes?.position;
  if (!posAttr || posAttr.count < 3) return null;
  const srcIdx = geo.index ? geo.index.array : null;
  const triCount = Math.floor((srcIdx ? srcIdx.length : posAttr.count) / 3);
  if (triCount === 0) return null;
  const tris = new Array(triCount * 3);
  if (srcIdx) {
    for (let k = 0; k < tris.length; k++) tris[k] = srcIdx[k];
  } else {
    for (let k = 0; k < tris.length; k++) tris[k] = k;
  }
  return {
    pos: Array.from(posAttr.array),
    nrm: geo.attributes.normal ? Array.from(geo.attributes.normal.array) : null,
    uv: geo.attributes.uv ? Array.from(geo.attributes.uv.array) : null,
    mUv: geo.attributes.aMirrorUv ? Array.from(geo.attributes.aMirrorUv.array) : null,
    strain: geo.attributes.aStrain ? Array.from(geo.attributes.aStrain.array) : null,
    tris,
  };
}

/**
 * Sutherland-Hodgman plane clipper: returns a compacted BufferGeometry holding ONLY
 * the half-space `p[axisIndex] >= planeVal` (when `keepGreater`) or `<= planeVal`.
 * Non-destructive on input `geo`; returns `null` when empty.
 */
export function clipGeometryByPlane(geo, axisIndex, planeVal, keepGreater = true) {
  const work = createWorkFromGeometry(geo);
  if (!work) return null;
  const { greaterTris, lessTris } = splitWorkTrianglesByPlane(work, work.tris, axisIndex, planeVal);
  return compactWorkGeometry(work, keepGreater ? greaterTris : lessTris);
}

/**
 * Exact multi-box planar CSG partitioner: splits ONLY triangles overlapping a region's
 * finite boundary planes into exact complementary `kept` (outside) and `extracted` (inside)
 * halves with zero sawtooth spikes, zero extraneous cuts on unrelated panels, and 100% area
 * conservation. Disposes input `geo` when anything is extracted.
 */
function partitionGeometryByBoxes(geo, boxes) {
  const work = createWorkFromGeometry(geo);
  if (!work) return { kept: geo, extracted: null };

  const EPS = 1e-6;
  let remainingTris = work.tris;
  const extractedTris = [];

  for (let bi = 0; bi < boxes.length; bi++) {
    if (remainingTris.length === 0) break;
    const b = boxes[bi];
    const planes = [];
    if (Number.isFinite(b.minX)) planes.push([0, b.minX, true]);
    if (Number.isFinite(b.maxX)) planes.push([0, b.maxX, false]);
    if (Number.isFinite(b.minY)) planes.push([1, b.minY, true]);
    if (Number.isFinite(b.maxY)) planes.push([1, b.maxY, false]);
    if (Number.isFinite(b.minZ)) planes.push([2, b.minZ, true]);
    if (Number.isFinite(b.maxZ)) planes.push([2, b.maxZ, false]);

    const nextKept = [];
    const overlapTris = [];
    const pos = work.pos;

    for (let k = 0; k < remainingTris.length; k += 3) {
      const i0 = remainingTris[k];
      const i1 = remainingTris[k + 1];
      const i2 = remainingTris[k + 2];
      const x0 = pos[i0 * 3], y0 = pos[i0 * 3 + 1], z0 = pos[i0 * 3 + 2];
      const x1 = pos[i1 * 3], y1 = pos[i1 * 3 + 1], z1 = pos[i1 * 3 + 2];
      const x2 = pos[i2 * 3], y2 = pos[i2 * 3 + 1], z2 = pos[i2 * 3 + 2];

      const tMinX = x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2);
      const tMaxX = x0 > x1 ? (x0 > x2 ? x0 : x2) : (x1 > x2 ? x1 : x2);
      const tMinY = y0 < y1 ? (y0 < y2 ? y0 : y2) : (y1 < y2 ? y1 : y2);
      const tMaxY = y0 > y1 ? (y0 > y2 ? y0 : y2) : (y1 > y2 ? y1 : y2);
      const tMinZ = z0 < z1 ? (z0 < z2 ? z0 : z2) : (z1 < z2 ? z1 : z2);
      const tMaxZ = z0 > z1 ? (z0 > z2 ? z0 : z2) : (z1 > z2 ? z1 : z2);

      // Completely outside the box AABB -> leave 100% untouched in kept
      if (
        tMaxX <= b.minX + EPS || tMinX >= b.maxX - EPS ||
        tMaxY <= b.minY + EPS || tMinY >= b.maxY - EPS ||
        tMaxZ <= b.minZ + EPS || tMinZ >= b.maxZ - EPS
      ) {
        nextKept.push(i0, i1, i2);
        continue;
      }

      // Completely inside the box AABB -> extract whole without splitting
      if (
        tMinX >= b.minX - EPS && tMaxX <= b.maxX + EPS &&
        tMinY >= b.minY - EPS && tMaxY <= b.maxY + EPS &&
        tMinZ >= b.minZ - EPS && tMaxZ <= b.maxZ + EPS
      ) {
        extractedTris.push(i0, i1, i2);
        continue;
      }

      // Straddles one or more box planes -> exact sequential plane split
      overlapTris.push(i0, i1, i2);
    }

    if (overlapTris.length > 0) {
      let inside = overlapTris;
      for (let pi = 0; pi < planes.length && inside.length > 0; pi++) {
        const [axis, val, keepGreater] = planes[pi];
        const { greaterTris, lessTris } = splitWorkTrianglesByPlane(work, inside, axis, val);
        const outside = keepGreater ? lessTris : greaterTris;
        inside = keepGreater ? greaterTris : lessTris;
        for (let k = 0; k < outside.length; k++) nextKept.push(outside[k]);
      }
      for (let k = 0; k < inside.length; k++) extractedTris.push(inside[k]);
    }

    remainingTris = nextKept;
  }

  if (extractedTris.length === 0) return { kept: geo, extracted: null };
  const kept = compactWorkGeometry(work, remainingTris);
  const extracted = compactWorkGeometry(work, extractedTris);
  geo.dispose();
  return { kept, extracted };
}

/**
 * Partition an indexed BufferGeometry into triangles outside (`kept`) and inside (`extracted`)
 * a 3D predicate region, compacting vertex buffers cleanly with zero orphaned verts while
 * preserving baked normals, UVs, and optional mirror UVs verbatim.
 */
function partitionTrianglesInRegion(geo, pred) {
  const posAttr = geo.attributes.position;
  if (!posAttr || posAttr.count < 3) return { kept: geo, extracted: null };
  const posArr = posAttr.array;
  const nrmAttr = geo.attributes.normal;
  const nrmArr = nrmAttr?.array || null;
  const uvAttr = geo.attributes.uv;
  const uvArr = uvAttr?.array || null;
  const mUvAttr = geo.attributes.aMirrorUv;
  const mUvArr = mUvAttr?.array || null;
  const srcIdx = geo.index ? geo.index.array : null;
  const triCount = Math.floor((srcIdx ? srcIdx.length : posAttr.count) / 3);
  if (triCount === 0) return { kept: geo, extracted: null };

  const keptTris = [];
  const extTris = [];
  for (let t = 0; t < triCount; t++) {
    const i0 = srcIdx ? srcIdx[t * 3] : t * 3;
    const i1 = srcIdx ? srcIdx[t * 3 + 1] : t * 3 + 1;
    const i2 = srcIdx ? srcIdx[t * 3 + 2] : t * 3 + 2;
    const x0 = posArr[i0 * 3], y0 = posArr[i0 * 3 + 1], z0 = posArr[i0 * 3 + 2];
    const x1 = posArr[i1 * 3], y1 = posArr[i1 * 3 + 1], z1 = posArr[i1 * 3 + 2];
    const x2 = posArr[i2 * 3], y2 = posArr[i2 * 3 + 1], z2 = posArr[i2 * 3 + 2];
    const cx = (x0 + x1 + x2) / 3;
    const cy = (y0 + y1 + y2) / 3;
    const cz = (z0 + z1 + z2) / 3;
    const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
    const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-9) { nx /= nLen; ny /= nLen; nz /= nLen; }
    if (pred(cx, cy, cz, nx, ny, nz)) extTris.push(i0, i1, i2);
    else keptTris.push(i0, i1, i2);
  }
  if (extTris.length === 0) return { kept: geo, extracted: null };

  const compact = (tris) => {
    if (tris.length === 0) return null;
    const remap = new Int32Array(posAttr.count).fill(-1);
    const newPos = [];
    const newNrm = nrmArr ? [] : null;
    const newUv = uvArr ? [] : null;
    const newMUv = mUvArr ? [] : null;
    const newIdx = new Uint32Array(tris.length);
    let nextV = 0;
    for (let k = 0; k < tris.length; k++) {
      const old = tris[k];
      let nv = remap[old];
      if (nv === -1) {
        nv = nextV++;
        remap[old] = nv;
        newPos.push(posArr[old * 3], posArr[old * 3 + 1], posArr[old * 3 + 2]);
        if (newNrm) newNrm.push(nrmArr[old * 3], nrmArr[old * 3 + 1], nrmArr[old * 3 + 2]);
        if (newUv) newUv.push(uvArr[old * 2], uvArr[old * 2 + 1]);
        if (newMUv) newMUv.push(mUvArr[old * 2], mUvArr[old * 2 + 1]);
      }
      newIdx[k] = nv;
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute("position", new THREE.Float32BufferAttribute(newPos, 3));
    if (newNrm) out.setAttribute("normal", new THREE.Float32BufferAttribute(newNrm, 3));
    if (newUv) out.setAttribute("uv", new THREE.Float32BufferAttribute(newUv, 2));
    if (newMUv) out.setAttribute("aMirrorUv", new THREE.Float32BufferAttribute(newMUv, 2));
    out.setIndex(new THREE.BufferAttribute(nextV < 65536 ? new Uint16Array(newIdx) : newIdx, 1));
    return out;
  };

  const kept = compact(keptTris);
  const extracted = compact(extTris);
  geo.dispose();
  return { kept, extracted };
}

/**
 * Merge `{ geo, mat }` sub-geometries of a detachable sub-assembly into one indexed
 * multi-material BufferGeometry, keeping exact baked normals/UVs, compact draw calls,
 * and computing the car-local bounding-box center `pivot` for 6-DOF tumbling CoM.
 */
function buildMergedMultiMaterialGeometry(entries) {
  const byMat = new Map();
  for (let i = 0; i < entries.length; i++) {
    const { geo, mat } = entries[i];
    if (!geo?.attributes?.position?.count) continue;
    if (!byMat.has(mat)) byMat.set(mat, []);
    byMat.get(mat).push(geo);
  }

  let totalVerts = 0;
  let totalIdx = 0;
  for (const geos of byMat.values()) {
    for (let i = 0; i < geos.length; i++) {
      const g = geos[i];
      if (!g.attributes.normal) g.computeVertexNormals();
      const vc = g.attributes.position.count;
      totalVerts += vc;
      totalIdx += g.index ? g.index.count : vc;
    }
  }

  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const strain = new Float32Array(totalVerts);
  const idx = totalVerts < 65536 ? new Uint16Array(totalIdx) : new Uint32Array(totalIdx);

  const materials = [];
  const groups = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let vOff = 0;
  let iOff = 0;

  for (const [mat, geos] of byMat.entries()) {
    const matIndex = materials.length;
    materials.push(mat);
    const groupStart = iOff;
    for (let gi = 0; gi < geos.length; gi++) {
      const g = geos[gi];
      const pAttr = g.attributes.position;
      const pArr = pAttr.array;
      const nAttr = g.attributes.normal;
      const uAttr = g.attributes.uv;
      const vc = pAttr.count;
      pos.set(pArr, vOff * 3);
      norm.set(nAttr.array, vOff * 3);
      if (uAttr) uv.set(uAttr.array, vOff * 2);
      for (let k = 0; k < pArr.length; k += 3) {
        const px = pArr[k], py = pArr[k + 1], pz = pArr[k + 2];
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
      }
      if (g.index) {
        const src = g.index.array;
        for (let k = 0; k < src.length; k++) idx[iOff + k] = src[k] + vOff;
        iOff += src.length;
      } else {
        for (let k = 0; k < vc; k++) idx[iOff + k] = k + vOff;
        iOff += vc;
      }
      vOff += vc;
      g.dispose();
    }
    groups.push({ start: groupStart, count: iOff - groupStart, materialIndex: matIndex });
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(norm, 3));
  out.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  const strainAttr = new THREE.BufferAttribute(strain, 1);
  strainAttr.setUsage(THREE.DynamicDrawUsage);
  out.setAttribute("aStrain", strainAttr);
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  if (materials.length > 1) {
    for (let i = 0; i < groups.length; i++) {
      out.addGroup(groups[i].start, groups[i].count, groups[i].materialIndex);
    }
  }
  const pivot = Number.isFinite(minX)
    ? new THREE.Vector3((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5)
    : new THREE.Vector3();
  return {
    geometry: out,
    material: materials.length === 1 ? materials[0] : materials,
    pivot,
  };
}

/**
 * Partition an indexed rear-wing BufferGeometry cleanly into static endplates/body (`rest`)
 * and the articulating upper DRS flap (`flap`), preserving exact baked vertex normals & UVs.
 */
function splitRearWingDrsFlap(geo) {
  const posAttr = geo.attributes.position;
  const nrmAttr = geo.attributes.normal;
  const uvAttr = geo.attributes.uv;
  const srcIdx = geo.index ? geo.index.array : null;
  if (!posAttr || !srcIdx) return { rest: geo, flap: null };

  const posArr = posAttr.array;
  const nrmArr = nrmAttr?.array || null;
  const uvArr = uvAttr?.array || null;
  const triCount = Math.floor(srcIdx.length / 3);
  const restTris = [];
  const flapTris = [];

  for (let t = 0; t < triCount; t++) {
    const i0 = srcIdx[t * 3];
    const i1 = srcIdx[t * 3 + 1];
    const i2 = srcIdx[t * 3 + 2];
    const x0 = posArr[i0 * 3], y0 = posArr[i0 * 3 + 1], z0 = posArr[i0 * 3 + 2];
    const x1 = posArr[i1 * 3], y1 = posArr[i1 * 3 + 1], z1 = posArr[i1 * 3 + 2];
    const x2 = posArr[i2 * 3], y2 = posArr[i2 * 3 + 1], z2 = posArr[i2 * 3 + 2];
    const minY = Math.min(y0, y1, y2);
    const maxY = Math.max(y0, y1, y2);
    const minZ = Math.min(z0, z1, z2);
    const maxZ = Math.max(z0, z1, z2);
    const maxAx = Math.max(Math.abs(x0), Math.abs(x1), Math.abs(x2));
    if (minY > 0.695 && maxY < 0.916 && minZ > -2.128 && maxZ < -1.965 && maxAx <= 0.5815) {
      flapTris.push(i0, i1, i2);
    } else {
      restTris.push(i0, i1, i2);
    }
  }
  if (flapTris.length === 0 || restTris.length === 0) return { rest: geo, flap: null };

  const compact = (tris) => {
    const remap = new Int32Array(posAttr.count).fill(-1);
    const newPos = [];
    const newNrm = nrmArr ? [] : null;
    const newUv = uvArr ? [] : null;
    const newIdx = new Uint16Array(tris.length);
    let nextV = 0;
    for (let k = 0; k < tris.length; k++) {
      const old = tris[k];
      let nv = remap[old];
      if (nv === -1) {
        nv = nextV++;
        remap[old] = nv;
        newPos.push(posArr[old * 3], posArr[old * 3 + 1], posArr[old * 3 + 2]);
        if (newNrm) newNrm.push(nrmArr[old * 3], nrmArr[old * 3 + 1], nrmArr[old * 3 + 2]);
        if (newUv) newUv.push(uvArr[old * 2], uvArr[old * 2 + 1]);
      }
      newIdx[k] = nv;
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute("position", new THREE.Float32BufferAttribute(newPos, 3));
    if (newNrm) out.setAttribute("normal", new THREE.Float32BufferAttribute(newNrm, 3));
    if (newUv) out.setAttribute("uv", new THREE.Float32BufferAttribute(newUv, 2));
    out.setIndex(new THREE.BufferAttribute(newIdx, 1));
    return out;
  };

  const rest = compact(restTris);
  const flap = compact(flapTris);
  geo.dispose();
  return { rest, flap };
}

/**
 * Build an authentic FIA Formula 1 asymmetric NACA-airfoil carbon aero-shroud Halo bow
 * with rounded wind-facing leading edge, sharp-tapered aerodynamic trailing tail, subtle
 * cockpit underside undercut camber, and integrated rear-quarter top vortex gurney lip.
 * Outward local normal = normalize(tangent × +Y) points outward/forward all along the hoop.
 */
function buildHaloAirfoilBow(ctrlPts, ctrlProfiles, steps = 72, segs = 28, closedEnds = true) {
  const curve = new THREE.CatmullRomCurve3(
    ctrlPts.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    false,
    "centripetal",
  );
  const cols = segs + 1;
  const positions = [];
  const uvs = [];
  const indices = [];
  const p = new THREE.Vector3();
  const t = new THREE.Vector3();
  const upRef = new THREE.Vector3(0, 1, 0);
  const outward = new THREE.Vector3();
  const up = new THREE.Vector3();
  const lastP = ctrlProfiles.length - 1;

  for (let i = 0; i <= steps; i++) {
    const v = i / steps;
    curve.getPoint(v, p);
    curve.getTangent(v, t).normalize();
    if (Math.abs(t.y) < 0.94) upRef.set(0, 1, 0);
    else upRef.set(0, 0, 1);
    outward.crossVectors(t, upRef).normalize();
    up.crossVectors(outward, t).normalize();

    const f = v * lastP;
    const i0 = Math.min(lastP, Math.floor(f));
    const i1 = Math.min(lastP, i0 + 1);
    const frac = f - i0;
    const sf = frac * frac * (3 - 2 * frac);
    const p0 = ctrlProfiles[i0];
    const p1 = ctrlProfiles[i1];
    const rxLead  = p0[0] + (p1[0] - p0[0]) * sf;
    const rxTrail = p0[1] + (p1[1] - p0[1]) * sf;
    const ryTop   = p0[2] + (p1[2] - p0[2]) * sf;
    const ryBot   = p0[3] + (p1[3] - p0[3]) * sf;
    const gurney  = (p0[4] ?? 0) + ((p1[4] ?? 0) - (p0[4] ?? 0)) * sf;
    const apexMask = Math.exp(-Math.pow((v - 0.5) / 0.14, 2));

    for (let k = 0; k <= segs; k++) {
      const u = k / segs;
      const ang = u * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      let sx, sy;
      if (ca >= 0) {
        // Sleek aerodynamic NACA leading edge (wind-facing outer/front prow)
        sx = Math.pow(ca, 0.80) * rxLead;
        const ry = sa >= 0 ? ryTop : ryBot;
        sy = Math.sign(sa) * Math.pow(Math.abs(sa), 0.86) * ry;
        // Subtle crisp upper-outer F1 aero gurney/boomerang flow-conditioner lip along rear quarters
        if (gurney > 0.0001 && sa > 0.15 && ca > 0.05) {
          const ridge = Math.exp(-Math.pow((ang - 0.92) / 0.24, 2));
          sx += gurney * ridge * 0.55;
          sy += gurney * ridge * 0.92;
        }
        // Subtle forward-apex crown crease catching clean studio/golden-hour highlight
        if (apexMask > 0.05 && sa > 0.3) {
          const crest = Math.exp(-Math.pow((ang - 1.32) / 0.26, 2));
          sy += 0.0024 * apexMask * crest;
        }
      } else {
        // Streamlined NACA teardrop trailing taper (cockpit-facing inner edge)
        const absCa = -ca;
        sx = -Math.pow(absCa, 0.88) * rxTrail;
        const ry = sa >= 0 ? ryTop : ryBot;
        const tailTaper = 1.0 - 0.44 * Math.pow(absCa, 1.35);
        const undercut = sa < 0 ? 0.0022 * Math.sin(absCa * Math.PI) : 0;
        sy = Math.sign(sa) * Math.pow(Math.abs(sa), 0.92) * ry * tailTaper + undercut;
      }
      positions.push(
        p.x + outward.x * sx + up.x * sy,
        p.y + outward.y * sx + up.y * sy,
        p.z + outward.z * sx + up.z * sy,
      );
      uvs.push(u, v * 5.0);
    }
  }

  for (let i = 0; i < steps; i++) {
    const r0 = i * cols;
    const r1 = (i + 1) * cols;
    for (let k = 0; k < segs; k++) {
      const a = r0 + k, b = r0 + k + 1, c = r1 + k + 1, d = r1 + k;
      indices.push(a, d, c, a, c, b);
    }
  }

  if (closedEnds) {
    curve.getPoint(0, p);
    const cStart = positions.length / 3;
    positions.push(p.x, p.y, p.z);
    uvs.push(0.5, 0);
    for (let k = 0; k < segs; k++) indices.push(cStart, k, k + 1);
    curve.getPoint(1, p);
    const cEnd = positions.length / 3;
    const base = steps * cols;
    positions.push(p.x, p.y, p.z);
    uvs.push(0.5, 5.0);
    for (let k = 0; k < segs; k++) indices.push(cEnd, base + k + 1, base + k);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  // Weld circumferential seam normals (k=0 & k=segs) for silky continuous autoclave carbon reflections
  const nAttr = geo.attributes.normal;
  for (let i = 0; i <= steps; i++) {
    const a = i * cols;
    const b = a + segs;
    const nx = nAttr.getX(a) + nAttr.getX(b);
    const ny = nAttr.getY(a) + nAttr.getY(b);
    const nz = nAttr.getZ(a) + nAttr.getZ(b);
    const len = Math.hypot(nx, ny, nz) || 1;
    nAttr.setXYZ(a, nx / len, ny / len, nz / len);
    nAttr.setXYZ(b, nx / len, ny / len, nz / len);
  }
  return { geo, curve };
}

/**
 * Build a precision CNC-machined flush gunmetal-titanium coaxial socket bezel wrapping the
 * EXACT asymmetric NACA airfoil profile of `buildHaloAirfoilBow` along `curve` around `vCenter`,
 * guaranteeing 0.00 mm radial gap all 360° around the Halo leg where it enters the survival cell.
 */
function buildHaloRearBezelGeo(curve, vCenter, profile, halfSpanV = 0.007, radialPad = 0.0018, segs = 28) {
  const cols = segs + 1;
  const positions = [];
  const uvs = [];
  const indices = [];
  const p = new THREE.Vector3();
  const t = new THREE.Vector3();
  const upRef = new THREE.Vector3(0, 1, 0);
  const outward = new THREE.Vector3();
  const up = new THREE.Vector3();
  const [rxLead0, rxTrail0, ryTop0, ryBot0] = profile;
  // 4 longitudinal bevel rings: buried base -> chamfered shoulder -> chamfered lip -> tight inner lip
  const ringSpecs = [
    { dv: -halfSpanV * 1.15, pad: radialPad * 1.15 },
    { dv: -halfSpanV * 0.45, pad: radialPad * 1.05 },
    { dv:  halfSpanV * 0.55, pad: radialPad * 0.90 },
    { dv:  halfSpanV * 1.00, pad: radialPad * 0.25 },
  ];
  for (let ir = 0; ir < ringSpecs.length; ir++) {
    const v = THREE.MathUtils.clamp(vCenter + ringSpecs[ir].dv, 0.002, 0.998);
    const pad = ringSpecs[ir].pad;
    curve.getPoint(v, p);
    curve.getTangent(v, t).normalize();
    if (Math.abs(t.y) < 0.94) upRef.set(0, 1, 0);
    else upRef.set(0, 0, 1);
    outward.crossVectors(t, upRef).normalize();
    up.crossVectors(outward, t).normalize();

    const rxLead  = rxLead0 + pad;
    const rxTrail = rxTrail0 + pad;
    const ryTop   = ryTop0 + pad;
    const ryBot   = ryBot0 + pad;
    const tv = ir / (ringSpecs.length - 1);
    for (let k = 0; k <= segs; k++) {
      const u = k / segs;
      const ang = u * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      let sx, sy;
      if (ca >= 0) {
        sx = Math.pow(ca, 0.80) * rxLead;
        const ry = sa >= 0 ? ryTop : ryBot;
        sy = Math.sign(sa) * Math.pow(Math.abs(sa), 0.86) * ry;
      } else {
        const absCa = -ca;
        sx = -Math.pow(absCa, 0.88) * rxTrail;
        const ry = sa >= 0 ? ryTop : ryBot;
        const tailTaper = 1.0 - 0.44 * Math.pow(absCa, 1.35);
        const undercut = sa < 0 ? 0.0022 * Math.sin(absCa * Math.PI) : 0;
        sy = Math.sign(sa) * Math.pow(Math.abs(sa), 0.92) * ry * tailTaper + undercut;
      }
      positions.push(
        p.x + outward.x * sx + up.x * sy,
        p.y + outward.y * sx + up.y * sy,
        p.z + outward.z * sx + up.z * sy,
      );
      uvs.push(u, tv);
    }
  }
  for (let ir = 0; ir < ringSpecs.length - 1; ir++) {
    const r0 = ir * cols;
    const r1 = (ir + 1) * cols;
    for (let k = 0; k < segs; k++) {
      const a = r0 + k, b = r0 + k + 1, c = r1 + k + 1, d = r1 + k;
      indices.push(a, d, c, a, c, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const nAttr = geo.attributes.normal;
  for (let ir = 0; ir < ringSpecs.length; ir++) {
    const a = ir * cols;
    const b = a + segs;
    const nx = nAttr.getX(a) + nAttr.getX(b);
    const ny = nAttr.getY(a) + nAttr.getY(b);
    const nz = nAttr.getZ(a) + nAttr.getZ(b);
    const len = Math.hypot(nx, ny, nz) || 1;
    nAttr.setXYZ(a, nx / len, ny / len, nz / len);
    nAttr.setXYZ(b, nx / len, ny / len, nz / len);
  }
  return geo;
}

/**
 * Build a hyper-realistic FIA Formula 1 NACA-0018 swept teardrop-airfoil front Halo center pillar
 * with deep monocoque root penetration (zero base air gap!), subtle flared base transition boot,
 * razor-thin frontal sightline width, and organic concave Y-junction flare blending tangentially
 * into both arms of the upper Halo bow.
 */
function buildHaloFrontPillarGeo(ctrlPts, ctrlProfiles, steps = 32, segs = 26) {
  const curve = new THREE.CatmullRomCurve3(
    ctrlPts.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    false,
    "centripetal",
  );
  const cols = segs + 1;
  const positions = [];
  const uvs = [];
  const indices = [];
  const p = new THREE.Vector3();
  const t = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const lat = new THREE.Vector3(1, 0, 0);
  const lastP = ctrlProfiles.length - 1;

  for (let i = 0; i <= steps; i++) {
    const v = i / steps; // 0 = deep monocoque root -> 1 = upper Y-junction embedded in Halo bow
    curve.getPoint(v, p);
    curve.getTangent(v, t).normalize(); // points roughly up (+Y) and aft (-Z)
    // Forward normal perpendicular to pillar axis in YZ plane (points +Z / +Y)
    fwd.crossVectors(lat, t).normalize();
    if (fwd.z < 0) fwd.negate();

    const f = v * lastP;
    const i0 = Math.min(lastP, Math.floor(f));
    const i1 = Math.min(lastP, i0 + 1);
    const frac = f - i0;
    const sf = frac * frac * (3 - 2 * frac);
    const p0 = ctrlProfiles[i0];
    const p1 = ctrlProfiles[i1];
    const halfW  = p0[0] + (p1[0] - p0[0]) * sf; // lateral X half-width
    const rLead  = p0[1] + (p1[1] - p0[1]) * sf; // forward (+Z) leading radius
    const rTrail = p0[2] + (p1[2] - p0[2]) * sf; // aft (-Z) trailing teardrop tail
    const yArch  = (p0[3] ?? 0) + ((p1[3] ?? 0) - (p0[3] ?? 0)) * sf; // lateral Y-saddle wrap sweep

    for (let k = 0; k <= segs; k++) {
      const u = k / segs;
      const ang = u * Math.PI * 2;
      const ca = Math.cos(ang); // +1 = forward leading edge, -1 = aft trailing edge
      const sa = Math.sin(ang); // ±1 = lateral ±X cheeks
      let sz, sx;
      if (ca >= 0) {
        // Rounded NACA-0018 aerodynamic leading nose
        sz = Math.pow(ca, 0.82) * rLead;
        sx = Math.sign(sa) * Math.pow(Math.abs(sa), 0.88) * halfW;
      } else {
        // Crisp tapered teardrop trailing edge facing the cockpit (minimal optical bulk!)
        const absCa = -ca;
        sz = -Math.pow(absCa, 0.90) * rTrail;
        const tailPinch = 1.0 - 0.56 * Math.pow(absCa, 1.28);
        sx = Math.sign(sa) * Math.pow(Math.abs(sa), 0.92) * halfW * tailPinch;
      }
      // At top Y-junction (yArch > 0), sweep lateral flanks cleanly along the curved Halo bow radius
      // (dx -> dz = -x² * 2.8) so the compact concave fillet terminates smoothly inside the bow underside
      // with ZERO protruding corner sliver!
      const absX = Math.abs(sx);
      const bowFollowZ = yArch > 0 ? -(absX * absX) * (2.8 * Math.min(1, yArch / 0.036)) : 0;
      const bowFollowY = yArch > 0 ? -(absX * absX) * (0.45 * Math.min(1, yArch / 0.036)) : 0;
      positions.push(
        p.x + sx,
        p.y + fwd.y * sz + bowFollowY,
        p.z + fwd.z * sz + bowFollowZ,
      );
      uvs.push(u, v * 2.4);
    }
  }

  // Outward CCW winding: (a->b) along +lat (+X), (a->d) along +t (up/aft) => (b-a)x(d-a) = +fwd (OUTWARD!)
  for (let i = 0; i < steps; i++) {
    const r0 = i * cols;
    const r1 = (i + 1) * cols;
    for (let k = 0; k < segs; k++) {
      const a = r0 + k, b = r0 + k + 1, c = r1 + k + 1, d = r1 + k;
      indices.push(a, b, c, a, c, d);
    }
  }
  // Close both root & crown caps with outward normals
  curve.getPoint(0, p);
  const cBot = positions.length / 3;
  positions.push(p.x, p.y, p.z);
  uvs.push(0.5, 0);
  for (let k = 0; k < segs; k++) indices.push(cBot, k, k + 1);
  curve.getPoint(1, p);
  const cTop = positions.length / 3;
  const base = steps * cols;
  positions.push(p.x, p.y, p.z);
  uvs.push(0.5, 2.4);
  for (let k = 0; k < segs; k++) indices.push(cTop, base + k + 1, base + k);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const nAttr = geo.attributes.normal;
  for (let i = 0; i <= steps; i++) {
    const a = i * cols;
    const b = a + segs;
    const nx = nAttr.getX(a) + nAttr.getX(b);
    const ny = nAttr.getY(a) + nAttr.getY(b);
    const nz = nAttr.getZ(a) + nAttr.getZ(b);
    const len = Math.hypot(nx, ny, nz) || 1;
    nAttr.setXYZ(a, nx / len, ny / len, nz / len);
    nAttr.setXYZ(b, nx / len, ny / len, nz / len);
  }
  return geo;
}

/**
 * Build a precision CNC-milled teardrop-profile ring/plinth (used for flush front & rear
 * titanium FIA Halo clevis flanges and monocoque sockets — zero blocky mismatched cylinders!).
 */
function buildTeardropPlinthGeo(halfW, rLead, rTrail, height, topScale = 0.88, segs = 28, shearZ = 0) {
  const cols = segs + 1;
  const positions = [];
  const uvs = [];
  const indices = [];
  const rings = [
    { y: -height * 0.5, sc: 1.06 },
    { y: 0.0, sc: 1.00 },
    { y: height * 0.36, sc: topScale },
    { y: height * 0.5, sc: topScale * 0.90 },
  ];
  for (let ir = 0; ir < rings.length; ir++) {
    const { y, sc } = rings[ir];
    const zShift = y * shearZ;
    const v = ir / (rings.length - 1);
    for (let k = 0; k <= segs; k++) {
      const u = k / segs;
      const ang = u * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      let sx, sz;
      if (ca >= 0) {
        sz = Math.pow(ca, 0.84) * rLead * sc;
        sx = Math.sign(sa) * Math.pow(Math.abs(sa), 0.88) * halfW * sc;
      } else {
        const absCa = -ca;
        sz = -Math.pow(absCa, 0.90) * rTrail * sc;
        sx = Math.sign(sa) * Math.pow(Math.abs(sa), 0.90) * halfW * sc * (1.0 - 0.44 * Math.pow(absCa, 1.3));
      }
      positions.push(sx, y, sz + zShift);
      uvs.push(u, v);
    }
  }
  // Outward CCW winding: (a->b) goes +Z -> +X (tangent +X), (a->d) goes +Y => (+X)x(+Y) = +Z (OUTWARD!)
  for (let ir = 0; ir < rings.length - 1; ir++) {
    const r0 = ir * cols;
    const r1 = (ir + 1) * cols;
    for (let k = 0; k < segs; k++) {
      const a = r0 + k, b = r0 + k + 1, c = r1 + k + 1, d = r1 + k;
      indices.push(a, b, c, a, c, d);
    }
  }
  // Top deck cap (+Y normal: as k goes +Z -> +X, (k - cTop) x (k+1 - cTop) = (+Z) x (+X) = +Y!)
  const topBase = (rings.length - 1) * cols;
  const cTop = positions.length / 3;
  const yTop = rings[rings.length - 1].y;
  positions.push(0, yTop, yTop * shearZ);
  uvs.push(0.5, 1);
  for (let k = 0; k < segs; k++) indices.push(cTop, topBase + k, topBase + k + 1);
  // Bottom cap (-Y normal)
  const cBot = positions.length / 3;
  const yBot = rings[0].y;
  positions.push(0, yBot, yBot * shearZ);
  uvs.push(0.5, 0);
  for (let k = 0; k < segs; k++) indices.push(cBot, k + 1, k);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  // Weld circumferential seam normals cleanly
  const nAttr = geo.attributes.normal;
  for (let ir = 0; ir < rings.length; ir++) {
    const a = ir * cols;
    const b = a + segs;
    const nx = nAttr.getX(a) + nAttr.getX(b);
    const ny = nAttr.getY(a) + nAttr.getY(b);
    const nz = nAttr.getZ(a) + nAttr.getZ(b);
    const len = Math.hypot(nx, ny, nz) || 1;
    nAttr.setXYZ(a, nx / len, ny / len, nz / len);
    nAttr.setXYZ(b, nx / len, ny / len, nz / len);
  }
  return geo;
}

/**
 * Build a silky Catmull-Rom superellipse aero tube matching ar01_hero.py build_tube_profile
 * coordinates & profile radii, with welded seam normals and outward triangle winding.
 */
function buildSmoothAeroTube(ctrlPts, ctrlRadii, steps = 48, segs = 24, closedEnds = true) {
  const curve = new THREE.CatmullRomCurve3(
    ctrlPts.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    false,
    "centripetal",
  );
  const cols = segs + 1;
  const positions = [];
  const uvs = [];
  const indices = [];
  const p = new THREE.Vector3();
  const t = new THREE.Vector3();
  const upRef = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const singleR = !Array.isArray(ctrlRadii[0]);
  const lastR = ctrlRadii.length - 1;

  for (let i = 0; i <= steps; i++) {
    const v = i / steps;
    curve.getPoint(v, p);
    curve.getTangent(v, t).normalize();
    if (Math.abs(t.y) < 0.92) upRef.set(0, 1, 0);
    else upRef.set(0, 0, 1);
    right.crossVectors(t, upRef).normalize();
    up.crossVectors(right, t).normalize();

    let rx, ry;
    if (singleR) {
      rx = ctrlRadii[0];
      ry = ctrlRadii[1];
    } else {
      const f = v * lastR;
      const i0 = Math.min(lastR, Math.floor(f));
      const i1 = Math.min(lastR, i0 + 1);
      const frac = f - i0;
      const sFrac = frac * frac * (3 - 2 * frac);
      rx = ctrlRadii[i0][0] + (ctrlRadii[i1][0] - ctrlRadii[i0][0]) * sFrac;
      ry = ctrlRadii[i0][1] + (ctrlRadii[i1][1] - ctrlRadii[i0][1]) * sFrac;
    }

    for (let k = 0; k <= segs; k++) {
      const u = k / segs;
      const ang = u * Math.PI * 2;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const sx = Math.sign(ca) * Math.pow(Math.abs(ca), 0.78) * rx;
      const sy = Math.sign(sa) * Math.pow(Math.abs(sa), 0.85) * ry;
      positions.push(
        p.x + right.x * sx + up.x * sy,
        p.y + right.y * sx + up.y * sy,
        p.z + right.z * sx + up.z * sy,
      );
      uvs.push(u, v);
    }
  }

  for (let i = 0; i < steps; i++) {
    const r0 = i * cols;
    const r1 = (i + 1) * cols;
    for (let k = 0; k < segs; k++) {
      const a = r0 + k, b = r0 + k + 1, c = r1 + k + 1, d = r1 + k;
      indices.push(a, d, c, a, c, b);
    }
  }

  if (closedEnds) {
    curve.getPoint(0, p);
    const cStart = positions.length / 3;
    positions.push(p.x, p.y, p.z);
    uvs.push(0.5, 0);
    for (let k = 0; k < segs; k++) indices.push(cStart, k, k + 1);
    curve.getPoint(1, p);
    const cEnd = positions.length / 3;
    const base = steps * cols;
    positions.push(p.x, p.y, p.z);
    uvs.push(0.5, 1);
    for (let k = 0; k < segs; k++) indices.push(cEnd, base + k + 1, base + k);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const norm = geo.attributes.normal;
  for (let i = 0; i <= steps; i++) {
    const i0 = i * cols;
    const i1 = i * cols + segs;
    const nx = norm.getX(i0) + norm.getX(i1);
    const ny = norm.getY(i0) + norm.getY(i1);
    const nz = norm.getZ(i0) + norm.getZ(i1);
    const len = Math.hypot(nx, ny, nz) || 1;
    norm.setXYZ(i0, nx / len, ny / len, nz / len);
    norm.setXYZ(i1, nx / len, ny / len, nz / len);
  }
  norm.needsUpdate = true;
  return geo;
}

export function buildCar(colorOrLivery = SCARLET, opacity = 1, withWheels = false, deformable = false, heroAssets = null, opts = null) {
  if (deformable && opacity >= 1) resetLiveWheelBridge();
  const group = new THREE.Group();
  const translucent = opacity < 1;
  const isRival = Boolean(opts?.rival) && !deformable;
  const skipInterior = translucent || isRival;
  let activeTeam = resolveTeamLivery(colorOrLivery);
  const colorHex = typeof colorOrLivery === "number" ? colorOrLivery : activeTeam.primaryHex;
  const useHeroBody = hasValidHeroMesh(heroAssets?.ar01Body);
  const useHeroHelmet = !translucent && hasValidHeroMesh(heroAssets?.f1Helmet);
  const useHeroWheel = !skipInterior && hasValidHeroMesh(heroAssets?.f1Wheel);

  // --- Procedural PBR Material Palette --------------------------------------
  const carbonTex = translucent ? {} : getCarbonTextures();
  const teamPack = translucent ? {} : getTeamLiveryTextures(activeTeam.id);
  const liveryTex = translucent ? {} : getLiveryTextures(colorHex);
  const grilleTex = translucent ? {} : getRadiatorMeshTextures();
  const nomexTex = translucent ? {} : getNomexTextures();
  const cockpitTex = skipInterior ? {} : getCockpitConsoleTextures();

  const stdMat = (c, extra = {}) => new THREE.MeshStandardMaterial({
    color: c,
    transparent: translucent,
    opacity,
    depthWrite: !translucent,
    ...extra,
  });

  // Main clearcoat metallic livery paint (1024×1024 procedural livery + micro-flake + panel seams)
  const paintLivery = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
    ? new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: liveryTex.map ?? null,
        normalMap: liveryTex.normalMap ?? null,
        normalScale: new THREE.Vector2(0.32, 0.32),
        roughnessMap: liveryTex.roughnessMap ?? null,
        metalness: 0.32,
        roughness: 1.0, // roughnessMap stores absolute values, not a multiplier
        clearcoat: 1.0,
        clearcoatRoughness: 0.045,
        envMapIntensity: 0.85,
      })
    : stdMat(colorHex, { metalness: 0.48, roughness: 0.26 });
  paintLivery.userData.dryCcRough = 0.045;
  paintLivery.userData.wetCcRough = 0.020;

  // Shared per-car livery shader uniforms (instant zero-recompile team swap + 1 shared program across all 8 cars!)
  const neutralFallbackTex = getNeutralLiveryFallbackTexture();
  const hasCanvasLivery = Boolean(!translucent && teamPack.topMap && teamPack.sideMap);
  const beadFlow = { value: 0 };
  const exhaustGlow = { value: 0 };
  const raceWearUniform = { value: new THREE.Vector4(0, 0, 0, 0) };
  const haloGhostUniform = { value: 0 };
  const liveryUniforms = {
    uHasLivery: { value: hasCanvasLivery ? 1.0 : 0.0 },
    uLiveryTop: { value: teamPack.topMap ?? neutralFallbackTex },
    uLiverySide: { value: teamPack.sideMap ?? neutralFallbackTex },
    uLiverySpecTop: { value: teamPack.topSpecMap ?? neutralFallbackTex },
    uLiverySpecSide: { value: teamPack.sideSpecMap ?? neutralFallbackTex },
    uCarbonMap: { value: carbonTex.map ?? neutralFallbackTex },
    uCarbonNormal: { value: carbonTex.normalMap ?? neutralFallbackTex },
    uCarbonRoughness: { value: carbonTex.roughnessMap ?? neutralFallbackTex },
    uFlakeTint: { value: new THREE.Vector3(...activeTeam.flakeTint) },
    uFlopTint: { value: new THREE.Vector3(...activeTeam.flopTint) },
    uFlopStrength: { value: activeTeam.flopStrength },
    uBeadFlow: beadFlow,
    uRaceWear: raceWearUniform,
  };

  // Hero Trading Paints-grade clearcoat metallic livery paint (object-space Top + Dual-Strip Side projection)
  const paintSolid = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
    ? applyAutomotivePaintShader(new THREE.MeshPhysicalMaterial({
        color: colorHex === SCARLET ? 0xa4060b : colorHex,
        metalness: 0.24,
        roughness: 0.16,
        specularIntensity: 0.16,
        clearcoat: 1.0,
        clearcoatRoughness: 0.015,
        envMapIntensity: 1.05,
      }), liveryUniforms)
    : stdMat(colorHex, { metalness: 0.48, roughness: 0.26 });
  paintSolid.userData.dryCcRough = 0.015;
  paintSolid.userData.wetCcRough = 0.010;

  const DRS_HINGE_Y = 0.895;
  const DRS_HINGE_Z = -2.105;
  // Articulating DRS flap shares the EXACT same shader program & liveryUniforms, offset back to car-space!
  const drsFlapPaintSolid = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
    ? applyAutomotivePaintShader(new THREE.MeshPhysicalMaterial({
        color: colorHex === SCARLET ? 0xa4060b : colorHex,
        metalness: 0.24,
        roughness: 0.16,
        specularIntensity: 0.16,
        clearcoat: 1.0,
        clearcoatRoughness: 0.015,
        envMapIntensity: 1.05,
      }), liveryUniforms, new THREE.Vector3(0, DRS_HINGE_Y, DRS_HINGE_Z))
    : paintSolid;
  drsFlapPaintSolid.userData.dryCcRough = 0.015;
  drsFlapPaintSolid.userData.wetCcRough = 0.010;

  // Shared car-instance uniforms: rear taillight bounce + cockpit-only night/wet OLED & shift-LED bounce fill
  const rearTaillightBounce = { value: 0 };
  const cockpitNightFill = { value: 0 };
  const shiftGlowCol = { value: new THREE.Color(0x000000) };
  // Public live shift-LED / pit-limiter glow color (zero-alloc THREE.Color for Helmet Visor Cam reflection!)
  const liveShiftGlowCol = new THREE.Color(0x000000);
  group.userData.shiftGlowCol = liveShiftGlowCol;
  const cockpitNightMats = [];

  // Satin-gloss carbon-black livery contrast panels (sidepod undercut, nose spine, shark fin)
  const obsidianMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
    ? applyTriplanarCarbonShader(new THREE.MeshPhysicalMaterial({
        color: 0x3c424c,
        map: carbonTex.map ?? null,
        normalMap: carbonTex.normalMap ?? null,
        normalScale: new THREE.Vector2(0.38, 0.38),
        roughnessMap: carbonTex.roughnessMap ?? null,
        metalness: 0.16,
        roughness: 0.78,
        clearcoat: 0.62,
        clearcoatRoughness: 0.09,
        envMapIntensity: 0.74,
      }), "obsidian", null, null, null, beadFlow, null, raceWearUniform)
    : stdMat(0x11151d, { metalness: 0.25, roughness: 0.40 });
  obsidianMat.userData.dryCcRough = 0.09;
  obsidianMat.userData.wetCcRough = 0.04;

  // Refined muted satin titanium-graphite aero trim (replaces bright neon-cyan stubs!)
  const cyanAccentMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
    ? new THREE.MeshPhysicalMaterial({
        color: 0x5c6674,
        metalness: 0.78,
        roughness: 0.28,
        clearcoat: 0.35,
        clearcoatRoughness: 0.18,
        emissive: new THREE.Color(0x000000),
        emissiveIntensity: 0.0,
        envMapIntensity: 1.05,
      })
    : stdMat(0x5c6674, { metalness: 0.74, roughness: 0.30 });
  cyanAccentMat.userData.dryCcRough = 0.18;
  cyanAccentMat.userData.wetCcRough = 0.08;

  // Gloss clearcoated 2×2 twill woven carbon fiber (wings, endplates, mirrors, tub)
  const carbonGloss = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
    ? applyTriplanarCarbonShader(new THREE.MeshPhysicalMaterial({
        color: 0x424852,
        map: carbonTex.map ?? null,
        normalMap: carbonTex.normalMap ?? null,
        normalScale: new THREE.Vector2(0.38, 0.38),
        roughnessMap: carbonTex.roughnessMap ?? null,
        metalness: 0.18,
        roughness: 0.62,
        clearcoat: 0.58,
        clearcoatRoughness: 0.10,
        envMapIntensity: 0.72,
      }), "gloss", null, rearTaillightBounce, null, beadFlow, null, raceWearUniform)
    : stdMat(CARBON_DARK, { metalness: 0.30, roughness: 0.42 });
  carbonGloss.userData.dryCcRough = 0.10;
  carbonGloss.userData.wetCcRough = 0.045;

  // Satin-clearcoated autoclave 2×2 twill carbon for the FIA Halo bow & dedicated pre-configured transparent center pillar
  // (Pre-configuring `transparent: true` at boot on `haloPostMat` enables silky ghosted/solid/hidden transitions with ZERO material.needsUpdate!)
  // AI rivals reuse `carbonGloss`/`carbonSatin` so Halo, coaming, bulkhead & suspension collapse into 2 shared carbon batches!
  const haloCarbonMat = isRival
    ? carbonGloss
    : ((!translucent && typeof THREE.MeshPhysicalMaterial === "function")
      ? applyTriplanarCarbonShader(new THREE.MeshPhysicalMaterial({
          color: 0x424a56,
          map: carbonTex.map ?? null,
          normalMap: carbonTex.normalMap ?? null,
          normalScale: new THREE.Vector2(0.50, 0.50),
          roughnessMap: carbonTex.roughnessMap ?? null,
          metalness: 0.14,
          roughness: 0.36,
          clearcoat: 0.48,
          clearcoatRoughness: 0.22,
          envMapIntensity: 0.62,
        }), "halo", null, null, cockpitNightFill, beadFlow, shiftGlowCol, raceWearUniform, null)
      : stdMat(CARBON_DARK, { metalness: 0.12, roughness: 0.38 }));
  if (!isRival) {
    haloCarbonMat.userData.dryCcRough = 0.22;
    haloCarbonMat.userData.wetCcRough = 0.08;
  }

  const haloPostMat = isRival
    ? haloCarbonMat
    : ((!translucent && typeof THREE.MeshPhysicalMaterial === "function")
      ? applyTriplanarCarbonShader(new THREE.MeshPhysicalMaterial({
          color: 0x424a56,
          map: carbonTex.map ?? null,
          normalMap: carbonTex.normalMap ?? null,
          normalScale: new THREE.Vector2(0.50, 0.50),
          roughnessMap: carbonTex.roughnessMap ?? null,
          metalness: 0.14,
          roughness: 0.36,
          clearcoat: 0.48,
          clearcoatRoughness: 0.22,
          envMapIntensity: 0.62,
          transparent: true,
          opacity: 1.0,
          depthWrite: true,
        }), "halo", null, null, cockpitNightFill, beadFlow, shiftGlowCol, raceWearUniform, haloGhostUniform)
      : stdMat(CARBON_DARK, { metalness: 0.12, roughness: 0.38, transparent: true, opacity, depthWrite: !translucent }));
  if (!isRival) {
    haloPostMat.userData.dryCcRough = 0.22;
    haloPostMat.userData.wetCcRough = 0.08;
  }

  // Autoclave satin-gloss 2×2 twill carbon for cockpit coaming sill, bucket seat shell, ribs & console housings
  const cockpitCarbonTrimMat = isRival
    ? carbonGloss
    : ((!translucent && typeof THREE.MeshPhysicalMaterial === "function")
      ? applyTriplanarCarbonShader(new THREE.MeshPhysicalMaterial({
          color: 0x464f5c,
          map: carbonTex.map ?? null,
          normalMap: carbonTex.normalMap ?? null,
          normalScale: new THREE.Vector2(0.48, 0.48),
          roughnessMap: carbonTex.roughnessMap ?? null,
          metalness: 0.16,
          roughness: 0.36,
          clearcoat: 0.56,
          clearcoatRoughness: 0.18,
          envMapIntensity: 0.65,
        }), "cockpit", null, null, cockpitNightFill, null, shiftGlowCol)
      : stdMat(CARBON_DARK, { metalness: 0.14, roughness: 0.42 }));
  if (!isRival) {
    cockpitCarbonTrimMat.userData.dryCcRough = 0.18;
    cockpitCarbonTrimMat.userData.wetCcRough = 0.08;
  }

  // Dark autoclave structural woven carbon (wishbones, diffuser, Venturi floor, cockpit cowl)
  const carbonSatin = translucent
    ? stdMat(CARBON_DARK, { metalness: 0.25, roughness: 0.48 })
    : applyTriplanarCarbonShader(stdMat(0x383e48, {
        map: carbonTex.map ?? null,
        normalMap: carbonTex.normalMap ?? null,
        normalScale: new THREE.Vector2(0.48, 0.48),
        roughnessMap: carbonTex.roughnessMap ?? null,
        metalness: 0.12,
        roughness: 1.0,
        envMapIntensity: 0.38,
      }), "satin", null, rearTaillightBounce, null, null, null, raceWearUniform);

  // Satin-clearcoated autoclave 2×2 twill carbon for cockpit monocoque tub walls, footwell & bulkhead
  const bulkheadMat = isRival
    ? carbonSatin
    : ((!translucent && typeof THREE.MeshPhysicalMaterial === "function")
      ? applyTriplanarCarbonShader(new THREE.MeshPhysicalMaterial({
          color: 0x404855,
          map: carbonTex.map ?? null,
          normalMap: carbonTex.normalMap ?? null,
          normalScale: new THREE.Vector2(0.48, 0.48),
          roughnessMap: carbonTex.roughnessMap ?? null,
          metalness: 0.14,
          roughness: 0.42,
          clearcoat: 0.48,
          clearcoatRoughness: 0.22,
          envMapIntensity: 0.56,
        }), "bulkhead", null, null, cockpitNightFill, null, shiftGlowCol)
      : stdMat(0x282d36, { metalness: 0.12, roughness: 0.48 }));

  const accentMat = stdMat(translucent ? colorHex : 0xf8f8f6, {
    roughness: .32, metalness: .12,
    emissive: 0xffffff, emissiveIntensity: translucent ? 0 : .12,
  });
  const panel = (map) => {
    if (!map) return paintLivery;
    const material = paintLivery.clone();
    material.map = map;
    material.userData.dryCcRough = paintLivery.userData.dryCcRough;
    material.userData.wetCcRough = paintLivery.userData.wetCcRough;
    return material;
  };
  const sidePaint = panel(liveryTex.sideMap);
  const nosePaint = panel(liveryTex.noseMap);
  const sillPaint = paintSolid.clone();
  sillPaint.userData.dryCcRough = paintSolid.userData.dryCcRough;
  sillPaint.userData.wetCcRough = paintSolid.userData.wetCcRough;
  if (liveryTex.sillMap) {
    sillPaint.color.setHex(0xffffff);
    sillPaint.map=liveryTex.sillMap;
  }
  const flapPaint = paintSolid.clone();
  flapPaint.userData.dryCcRough = paintSolid.userData.dryCcRough;
  flapPaint.userData.wetCcRough = paintSolid.userData.wetCcRough;
  if (liveryTex.flapMap) {
    flapPaint.color.setHex(0xffffff);
    flapPaint.map = liveryTex.flapMap;
  }
  const flash = stdMat(translucent ? colorHex : 0xffc11e, { metalness:.28,roughness:.26 });

  // Inject vertex-strain carbon delamination & paint-scratch hook ONLY for deformable player car
  // (exact 100% no-op when aStrain == 0; ghost/static cars stay untouched with zero extra programs).
  if (deformable && !translucent) {
    applyBodyDamageShader(paintSolid, "paintSolid", true);
    if (drsFlapPaintSolid !== paintSolid) applyBodyDamageShader(drsFlapPaintSolid, "paintSolid", true);
    applyBodyDamageShader(paintLivery, "paintLivery", true);
    applyBodyDamageShader(obsidianMat, "obsidian", false);
    applyBodyDamageShader(carbonGloss, "carbonGloss", false);
    applyBodyDamageShader(carbonSatin, "carbonSatin", false);
    applyBodyDamageShader(cyanAccentMat, "cyanAccent", true);
    applyBodyDamageShader(accentMat, "accent", true);
    applyBodyDamageShader(sidePaint, "sidePaint", true);
    applyBodyDamageShader(nosePaint, "nosePaint", true);
    applyBodyDamageShader(sillPaint, "sillPaint", true);
    applyBodyDamageShader(flapPaint, "flapPaint", true);
  }

  const painted = [paintLivery, nosePaint, sidePaint, sillPaint, paintSolid, drsFlapPaintSolid, flapPaint, obsidianMat, cyanAccentMat];
  if (!translucent && typeof document !== "undefined") {
    const beads = paintBeads();
    for (const layer of painted) {
      if (layer.isMeshPhysicalMaterial) {
        layer.clearcoatNormalMap = beads;
        layer.clearcoatNormalScale.setScalar(0);
        if (layer !== paintSolid && layer !== cyanAccentMat && layer !== obsidianMat) layer.envMapIntensity = 1.15;
      }
    }
    for (const cg of [carbonGloss, haloCarbonMat, haloPostMat]) {
      if (cg.isMeshPhysicalMaterial) {
        cg.clearcoatNormalMap = beads;
        cg.clearcoatNormalScale.setScalar(0);
      }
    }
  }

  // Heat-blued machined titanium (exhaust pipes, fasteners, aero struts)
  const titaniumMat = stdMat(TITANIUM_HEX, {
    metalness: 0.94,
    roughness: 0.18,
    envMapIntensity: 1.4,
  });
  if (!translucent) {
    titaniumMat.customProgramCacheKey = () => "apex_titanium_atmo_2026";
    titaniumMat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
    };
  }
  const heatBlueMat = translucent
    ? stdMat(0x525666, { metalness: 0.88, roughness: 0.28, envMapIntensity: 1.15 })
    : applyExhaustPatinaShader(stdMat(0x565c68, {
        metalness: 0.88,
        roughness: 0.28,
        envMapIntensity: 1.18,
      }), exhaustGlow);
  const anodizedGoldMat = translucent ? titaniumMat : stdMat(0xd4a428, { metalness: 0.88, roughness: 0.22, envMapIntensity: 1.4 });
  const anodizedRedMat = translucent ? titaniumMat : stdMat(0xdc1d18, { metalness: 0.72, roughness: 0.24, envMapIntensity: 1.35 });
  const anodizedBlueMat = translucent ? titaniumMat : stdMat(0x1e6ce0, { metalness: 0.78, roughness: 0.22, envMapIntensity: 1.38 });
  const exhaustInnerMat = stdMat(0x050406, {
    metalness: 0.18,
    roughness: 0.88,
    envMapIntensity: 0.14,
    emissive: new THREE.Color(0x000000),
    emissiveIntensity: 0.0,
  });
  if (!translucent) {
    exhaustInnerMat.customProgramCacheKey = () => "apex_exhaust_inner_atmo_2026";
    exhaustInnerMat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
    };
  }

  const radiatorMat = translucent
    ? stdMat(0x10141c, { metalness: 0.14, roughness: 0.88, envMapIntensity: 0.10 })
    : applyRadiatorLouverShader(stdMat(0x161920, {
        map: grilleTex.map ?? null,
        normalMap: grilleTex.normalMap ?? null,
        normalScale: new THREE.Vector2(0.95, 0.95),
        roughnessMap: grilleTex.roughnessMap ?? null,
        metalness: 0.14,
        roughness: 0.88,
        envMapIntensity: 0.10,
      }));

  // High-contrast brushed-aluminum F1 louvered fin-row core for exposed internal sidepod heat exchangers
  const internalRadTex = translucent ? {} : getInternalRadiatorCoreTexture();
  const internalRadiatorMat = stdMat(0xffffff, {
    map: internalRadTex.map ?? null,
    normalMap: internalRadTex.normalMap ?? null,
    normalScale: new THREE.Vector2(0.85, 0.85),
    color: translucent ? 0x10141c : 0xd8e2ee,
    metalness: 0.78,
    roughness: 0.34,
    envMapIntensity: 1.35,
  });

  // Dynamic HDR emissive lighting materials (owned by this car instance!)
  const brakeLightMat = stdMat(0x5d0709, {
    emissive: new THREE.Color(0xff1418),
    emissiveIntensity: 0.9,
    roughness: 0.16,
    metalness: 0.1,
  });
  const rainStrobeMat = stdMat(0x5d0709, {
    emissive: new THREE.Color(0xff1014),
    emissiveIntensity: 0.9,
    roughness: 0.16,
    metalness: 0.1,
  });
  const drlMat = stdMat(0xeef8ff, {
    emissive: new THREE.Color(0xdcf6ff),
    emissiveIntensity: translucent ? 0.5 : 1.15,
    roughness: 0.12,
    metalness: 0.1,
  });
  const projectorMat = stdMat(0xfff6e2, {
    emissive: new THREE.Color(0xfff2d2),
    emissiveIntensity: translucent ? 0.3 : 0.45,
    roughness: 0.1,
    metalness: 0.15,
  });

  const add = (geo, material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(geo, material);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    group.add(m);
    return m;
  };

  // Wheel slots in SimStateV1 are FR, FL, RR, RL. Positive X faces left.
  const hardpoints = [
    {
      side: -1, front: true,
      uF: [-0.21, 0.155, 1.48], uR: [-0.26, 0.145, 1.12],
      lF: [-0.19, -0.105, 1.46], lR: [-0.25, -0.110, 1.10],
      pr: [-0.24, 0.205, 1.24],
    },
    {
      side: 1, front: true,
      uF: [0.21, 0.155, 1.48], uR: [0.26, 0.145, 1.12],
      lF: [0.19, -0.105, 1.46], lR: [0.25, -0.110, 1.10],
      pr: [0.24, 0.205, 1.24],
    },
    {
      side: -1, front: false,
      uF: [-0.26, 0.125, -1.06], uR: [-0.18, 0.130, -1.52],
      lF: [-0.25, -0.115, -1.08], lR: [-0.17, -0.110, -1.54],
      pr: [-0.20, 0.195, -1.24],
    },
    {
      side: 1, front: false,
      uF: [0.26, 0.125, -1.06], uR: [0.18, 0.130, -1.52],
      lF: [0.25, -0.115, -1.08], lR: [0.17, -0.110, -1.54],
      pr: [0.20, 0.195, -1.24],
    },
  ];
  const lining = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
    ? applyCockpitLiningShader(new THREE.MeshPhysicalMaterial({
        color: nomexTex.liningMap ? 0xffffff : 0x1b1f27,
        map: nomexTex.liningMap ?? null,
        roughness: 0.90,
        metalness: 0.0,
        normalMap: nomexTex.liningNormalMap ?? nomexTex.normalMap ?? null,
        normalScale: new THREE.Vector2(0.42, 0.42),
        roughnessMap: nomexTex.roughnessMap ?? null,
        sheen: 0.72,
        sheenRoughness: 0.66,
        sheenColor: new THREE.Color(0x6c7688),
        envMapIntensity: 0.24,
      }))
    : stdMat(0x161920, { roughness: 0.90, metalness: 0 });
  const tcamMat = stdMat(translucent ? colorHex : activeTeam.tcamHex, { metalness: 0.16, roughness: 0.24 });

  // =========================================================================
  // 1. HERO BLENDER 5.3 2025 F1/SF BODYWORK (OR PROCEDURAL FALLBACK IN NODE)
  // =========================================================================
  let pillar = null;
  const mirrorFaces = [];
  const mirrorGlass = translucent ? titaniumMat : stdMat(0x1e2630, { metalness: 0.96, roughness: 0.04, envMapIntensity: 1.85 });
  const aeroMaterials = {
    scarlet: paintSolid, carbon: carbonGloss, ceramic: accentMat,
    titanium: titaniumMat, brake: brakeLightMat, rain: rainStrobeMat,
  };
  const drsFlapParts = [];
  const mountRearAero = () => {
    for (const [key, packed] of Object.entries(rearAero)) {
      if (translucent && key === "titanium") continue;
      let geo = unpackAero(packed);
      if (key === "scarlet" || key === "ceramic") {
        const split = splitRearWingDrsFlap(geo);
        geo = split.rest;
        if (split.flap) {
          split.flap.translate(0, -DRS_HINGE_Y, -DRS_HINGE_Z);
          drsFlapParts.push({
            geo: split.flap,
            mat: key === "scarlet" ? drsFlapPaintSolid : aeroMaterials[key],
            key,
            hiddenForLivery: key === "ceramic" && hasCanvasLivery,
          });
        }
      } else if (key === "carbon" && hasCanvasLivery) {
        // Project bespoke team rear-wing endplate graphics, #number & wing sponsor directly onto rear wing endplates!
        const splitEp = partitionTrianglesInRegion(
          geo,
          (x, y, z) => Math.abs(x) > 0.565 && y > 0.36 && z < -1.68,
        );
        if (splitEp.kept) geo = splitEp.kept;
        if (splitEp.extracted) {
          const epMesh = add(computeCreaseSplitNormals(splitEp.extracted, 38), paintSolid);
          epMesh.name = "AR-01 / rw endplate";
        }
      }
      const mesh = add(geo, aeroMaterials[key]);
      mesh.name = "AR-01 / " + key;
      // Hide static hardcoded 3D "APEX" / "27" ceramic letters when high-res team livery textures are active
      if (key === "ceramic" && hasCanvasLivery) mesh.visible = false;
    }
  };

  if (useHeroBody) {
    const heroMatMap = {
      scarlet: paintSolid,
      obsidian: obsidianMat,
      carbon: carbonGloss,
      carbon_matte: carbonSatin,
      ceramic: accentMat,
      cyan: cyanAccentMat,
      titanium: titaniumMat,
      heat_titanium: heatBlueMat,
      lining,
      radiator: radiatorMat,
      drl: drlMat,
      tcam_accent: tcamMat,
    };
    heroAssets.ar01Body.scene.updateMatrixWorld(true);
    heroAssets.ar01Body.scene.traverse((node) => {
      if (!node.isMesh || !node.geometry?.attributes?.position?.count) return;
      let geo = node.geometry.clone();
      geo.applyMatrix4(node.matrixWorld);
      const srcMatName = node.material?.name || "carbon";
      const isHaloPost = node.name.startsWith("halopost");
      // Strip the coarse 98-vertex GLB halopost completely — replaced below by our custom swept NACA-0018
      // teardrop carbon blade with deep monocoque root, sculpted Y-junction flare, and flush titanium V-clevis!
      if (isHaloPost) return;
      // Replace coarse 11-point faceted FIA_Halo_Bow, leftover rear Halo legs/stump, boxy GLB mirror stalks/shrouds,
      // AND protruding Cockpit_Carbon_Rim forward gun-barrel horns with sleek custom autoclave 2×2 carbon geometry!
      if (srcMatName === "carbon") {
        geo = stripTrianglesInRegion(
          geo,
          (x, y, z) => (y > 0.55 && z > -0.25 && z < 0.78)
            || (Math.abs(x) > 0.16 && Math.abs(x) < 0.40 && y > 0.42 && y < 0.66 && z > -0.52 && z <= -0.20)
            || (Math.abs(x) > 0.18 && Math.abs(x) < 0.36 && y > 0.36 && y < 0.56 && z > -0.52 && z < 0.86)
            || (Math.abs(x) > 0.34 && y > 0.375 && z > 0.54 && z < 0.76),
        );
      } else if (srcMatName === "carbon_matte") {
        // Strip chunky matte-grey nose blister Cockpit_Carbon_Cowl (y > 0.20, z > 0.58) replaced by flush
        // machined autoclave-carbon damper-access vanity panel + Dzus fasteners below; preserves Venturi_Floor.
        geo = stripTrianglesInRegion(geo, (_x, y, z) => y > 0.20 && z > 0.58);
      } else if (srcMatName === "scarlet") {
        // Strip old Halo scarlet crest & boxy GLB red mirror pods (replaced by sculpted carbon/scarlet aero mirrors)
        geo = stripTrianglesInRegion(
          geo,
          (x, y, z) => (y > 0.68 && z > 0.30 && z < 0.78)
            || (Math.abs(x) > 0.42 && y > 0.38 && z > 0.55 && z < 0.76),
        );
        // Re-materialize strictly INWARD-facing cockpit-well monocoque triangles from scarlet -> autoclave 2×2 carbon
        // (normal check `nx * x < 0.02` + `z > -0.28` guarantees ZERO outer red engine-cover triangles ever turn black!)
        if (geo) {
          const splitTub = partitionTrianglesInRegion(
            geo,
            (x, y, z, nx) => Math.abs(x) < 0.285 && y > 0.16 && y < 0.425 && z > -0.28 && z < 0.58
              && (Math.abs(x) < 0.10 || nx * x < 0.02),
          );
          geo = splitTub.kept;
          if (splitTub.extracted) add(computeCreaseSplitNormals(splitTub.extracted, 38), bulkheadMat);
        }
      } else if (srcMatName === "radiator") {
        // Strip flat protruding Sidepod_Radiator front cap (z > 0.0); replaced below by deeply recessed
        // backward-raked multi-fin heat exchanger behind dark carbon intake guide vanes (preserves airbox z < 0).
        geo = stripTrianglesInRegion(geo, (_x, _y, z) => z > 0.0);
      } else if (srcMatName === "cyan") {
        // Strip ALL legacy GLB cockpit coaming rim pins (z = -0.48..0.85, incl. aft |x|=0.319 spear poking 10 cm past roll hoop!)
        geo = stripTrianglesInRegion(geo, (x, y, z) => Math.abs(x) < 0.38 && y > 0.35 && z > -0.48 && z < 0.85);
        // Re-color dorsal shark-fin, protruding Sidepod_Cyan_Flash, bright cyan front-wing endplate lips & floor-edge cyan rails to stealth carbon!
        if (geo) {
          const split = partitionTrianglesInRegion(
            geo,
            (x, y, z) => (Math.abs(x) < 0.06 && y > 0.34 && z < -0.45 && z > -1.92)
              || (Math.abs(x) > 0.32 && y > 0.0 && y < 0.16 && z > -1.40 && z < 0.50)
              || (Math.abs(x) > 0.85 && z > 1.75)
              || (Math.abs(x) > 0.58 && y < -0.08 && z > -0.92 && z < 0.60),
          );
          geo = split.kept;
          if (split.extracted) add(computeCreaseSplitNormals(split.extracted, 38), carbonGloss);
        }
      } else if (srcMatName === "obsidian") {
        // Flow full bespoke team livery cleanly across dorsal shark fin AND upper nosecone spine!
        const split = partitionTrianglesInRegion(
          geo,
          (x, y, z) => (Math.abs(x) < 0.05 && y > 0.20 && y < 0.82 && z < -0.50 && z > -1.88)
            || (Math.abs(x) < 0.12 && z > 0.68),
        );
        geo = split.kept;
        if (split.extracted) add(computeCreaseSplitNormals(split.extracted, 38), paintSolid);
      } else if (srcMatName === "ceramic") {
        // Flow bespoke team livery cleanly across nose & sidepod trim strips (eliminates fixed single-team white stripe!)
        const split = partitionTrianglesInRegion(
          geo,
          (_x, _y, z) => z > -1.25,
        );
        geo = split.kept;
        if (split.extracted) add(computeCreaseSplitNormals(split.extracted, 38), paintSolid);
      } else if (srcMatName === "lining") {
        // Strip coarse GLB inner sidewall pads (y > 0.205, z > 0.04) replaced by contoured 3K autoclave
        // carbon tub wall so side consoles sit 100% proud & unclipped; preserves floor pan (y <= 0.200).
        geo = stripTrianglesInRegion(geo, (_x, y, z) => y > 0.205 && z > 0.04);
      }
      if (!geo) return;
      geo = computeCreaseSplitNormals(geo, 38);
      const mat = heroMatMap[srcMatName] || carbonGloss;
      add(geo, mat);
    });

    // Hyper-realistic 2025/2026 FIA Formula 1 Asymmetric NACA-Airfoil Carbon-Shrouded Halo Assembly:
    //   1. Authentic Ferrari SF-25 / Red Bull RB21 / McLaren MCL39 side-profile silhouette:
    //      low predatory front apex (y = 0.716, z = 0.650) RISING smoothly aft over the driver's helmet crown
    //      (0.716 -> 0.729 -> 0.733 peak at z = 0.085), then sweeping cleanly in a G2 collinear diagonal rear leg
    //      straight into the solid red roll-hoop shoulder cheek at |x| = 0.208, y = 0.530, z = -0.358
    //      (measured red skin at (y=0.530, z=-0.358) is |x| = 0.207!) and anchored 68 mm deep inside the core!
    //   2. Sleek ~44° concave-swept NACA-0018 teardrop front center pillar plunging 4.2 cm INSIDE the nose monocoque
    //      with slim 28 mm × 56 mm lower shaft cleanly enclosed by the scarfed CNC titanium V-clevis collar!
    //   3. Sculpted carbon rear aero mounting blister pods blended flush onto the scarlet roll-hoop shoulder
    //      + visible exact-airfoil coaxial dark-gunmetal titanium socket bezels + flush countersunk Torx fasteners!
    const heroHaloPts = [
      [-0.156, 0.468, -0.440],
      [-0.196, 0.528, -0.362],
      [-0.248, 0.628, -0.242],
      [-0.296, 0.710, -0.092],
      [-0.316, 0.733,  0.085],
      [-0.268, 0.729,  0.345],
      [-0.148, 0.721,  0.562],
      [-0.062, 0.717,  0.634],
      [ 0.000, 0.716,  0.650],
      [ 0.062, 0.717,  0.634],
      [ 0.148, 0.721,  0.562],
      [ 0.268, 0.729,  0.345],
      [ 0.316, 0.733,  0.085],
      [ 0.296, 0.710, -0.092],
      [ 0.248, 0.628, -0.242],
      [ 0.196, 0.528, -0.362],
      [ 0.156, 0.468, -0.440],
    ];
    // [rxLead, rxTrail, ryTop, ryBot, gurneyLip] — sleek ~76 mm wide × 34 mm flattened F1 NACA carbon aero fairing!
    const heroHaloProfiles = [
      [0.023, 0.034, 0.0170, 0.0145, 0.000],
      [0.025, 0.039, 0.0180, 0.0155, 0.000],
      [0.027, 0.044, 0.0185, 0.0155, 0.0040],
      [0.028, 0.046, 0.0185, 0.0155, 0.0070],
      [0.029, 0.047, 0.0185, 0.0155, 0.0075],
      [0.028, 0.044, 0.0185, 0.0155, 0.0025],
      [0.027, 0.040, 0.0185, 0.0160, 0.000],
      [0.028, 0.038, 0.0190, 0.0170, 0.000],
      [0.029, 0.039, 0.0195, 0.0180, 0.000],
      [0.028, 0.038, 0.0190, 0.0170, 0.000],
      [0.027, 0.040, 0.0185, 0.0160, 0.000],
      [0.028, 0.044, 0.0185, 0.0155, 0.0025],
      [0.029, 0.047, 0.0185, 0.0155, 0.0075],
      [0.028, 0.046, 0.0185, 0.0155, 0.0070],
      [0.027, 0.044, 0.0185, 0.0155, 0.0040],
      [0.025, 0.039, 0.0180, 0.0155, 0.000],
      [0.023, 0.034, 0.0170, 0.0145, 0.000],
    ];
    const heroBowBuilt = buildHaloAirfoilBow(
      heroHaloPts,
      heroHaloProfiles,
      translucent ? 32 : 88,
      translucent ? 14 : 28,
      true,
    );
    add(heroBowBuilt.geo, haloCarbonMat);

    // Sleek ~44° concave-swept NACA-0018 teardrop front Halo center pillar:
    //   • Passes directly through measured GLB nose skin at (0, 0.3655, 0.960) with exact tangent (0, 0.096, -0.081)
    //   • Slim 28 mm × 56 mm lower shaft cleanly enclosed inside scarfed CNC titanium V-clevis (ZERO carbon poke-through!)
    //   • Concave aft-curving upper sweep into the front bow crown + tight concave inner Y-fillet (ZERO corner sliver!)
    const heroPillarPts = [
      [0.0, 0.324, 0.995],
      [0.0, 0.3655, 0.960],
      [0.0, 0.420, 0.914],
      [0.0, 0.506, 0.846],
      [0.0, 0.594, 0.777],
      [0.0, 0.658, 0.720],
      [0.0, 0.696, 0.680],
      [0.0, 0.715, 0.650],
    ];
    // [halfW, rLead, rTrail, yArchSweep]
    const heroPillarProfiles = [
      [0.0140, 0.024, 0.032, 0.000],
      [0.0140, 0.024, 0.032, 0.000],
      [0.0135, 0.024, 0.032, 0.000],
      [0.0130, 0.025, 0.033, 0.000],
      [0.0130, 0.025, 0.033, 0.000],
      [0.0145, 0.024, 0.031, 0.006],
      [0.0220, 0.020, 0.026, 0.020],
      [0.0360, 0.017, 0.022, 0.036],
    ];
    pillar = add(
      buildHaloFrontPillarGeo(heroPillarPts, heroPillarProfiles, translucent ? 16 : 40, translucent ? 12 : 28),
      haloPostMat,
    );
    pillar.name = "AR-01 / halo post";

    // Recessed FIA driver-facing biometric & onboard micro-camera tucked flush beneath the y=0.716 Y-arch
    // + sculpted carbon rear aero mounting blister pods blended flush onto the scarlet roll-hoop cheek
    // + visible exact-airfoil coaxial dark-gunmetal titanium socket bezels & flush Torx fasteners!
    if (!translucent) {
      add(
        buildLoftedSurface([
          { z: 0.638, cx: 0, cy: 0.703, rx: 0.013, ryTop: 0.008, ryBot: 0.009, nTop: 2.6, nBot: 2.6 },
          { z: 0.618, cx: 0, cy: 0.700, rx: 0.012, ryTop: 0.008, ryBot: 0.009, nTop: 2.6, nBot: 2.6 },
          { z: 0.607, cx: 0, cy: 0.699, rx: 0.008, ryTop: 0.006, ryBot: 0.007, nTop: 2.4, nBot: 2.4 },
        ], 14, true),
        haloCarbonMat,
      );
      add(
        new THREE.CylinderGeometry(0.0062, 0.0070, 0.008, 16).rotateX(Math.PI / 2),
        titaniumMat,
        0, 0.699, 0.607,
      );
      add(
        new THREE.CylinderGeometry(0.0044, 0.0044, 0.004, 16).rotateX(Math.PI / 2),
        mirrorGlass,
        0, 0.699, 0.603,
      );

      // Sleek cheek-conforming carbon rear Halo mounting pad tilted parallel to the measured scarlet roll-hoop slope
      // (dx_red/dy = -0.523 matched by skewX = -s * 0.022 -> ZERO upper fin, ZERO hanging forward lobe!)
      // + exact-airfoil coaxial dark-gunmetal CNC titanium socket bezel seated behind the z=-0.340 panel seam (vEntry=0.056)
      const rearBezelMat = stdMat(0x464e5a, {
        metalness: 0.84,
        roughness: 0.28,
        envMapIntensity: 0.86,
      });
      const rearBezelGeos = [];
      for (const [s, vEntry] of [[-1, 0.056], [1, 0.944]]) {
        const rearShroudGeo = buildLoftedSurface([
          { z: -0.356, cx: s * 0.189, cy: 0.524, rx: 0.022, ryTop: 0.019, ryBot: 0.018, nTop: 2.0, nBot: 2.0, skewX: -s * 0.019 },
          { z: -0.382, cx: s * 0.190, cy: 0.517, rx: 0.027, ryTop: 0.022, ryBot: 0.021, nTop: 2.2, nBot: 2.2, skewX: -s * 0.022 },
          { z: -0.416, cx: s * 0.184, cy: 0.510, rx: 0.024, ryTop: 0.018, ryBot: 0.017, nTop: 2.0, nBot: 2.0, skewX: -s * 0.018 },
          { z: -0.455, cx: s * 0.172, cy: 0.504, rx: 0.012, ryTop: 0.010, ryBot: 0.010, nTop: 2.0, nBot: 2.0, skewX: -s * 0.010 },
        ], 24, true);
        add(rearShroudGeo, haloCarbonMat);

        // Exact-airfoil coaxial dark-gunmetal CNC titanium socket bezel (+1.8 mm precision collar seated squarely on solid roll-hoop shoulder!)
        rearBezelGeos.push(
          buildHaloRearBezelGeo(heroBowBuilt.curve, vEntry, heroHaloProfiles[1], 0.0075, 0.0018, 32),
        );
        // 2 flush countersunk Grade-5 titanium Torx screws seated squarely on the exposed sloped carbon cheek (0% red paint overlap!)
        for (const [fx, fy, fz] of [[0.2148, 0.521, -0.378], [0.2170, 0.511, -0.388]]) {
          rearBezelGeos.push(
            new THREE.CylinderGeometry(0.0022, 0.0024, 0.0022, 6)
              .rotateZ(Math.PI / 2 + s * 0.46)
              .rotateY(-s * 0.14)
              .translate(s * fx, fy, fz),
          );
        }
      }
      add(buildMergedGeometry(rearBezelGeos), rearBezelMat);
    }
    // Attach Blender-baked 2025 F1 rolled-tip DRS rear wing (splits upper DRS flap cleanly for articulation)
    mountRearAero();
    // P0-3: Deeply recessed backward-raked sidepod multi-fin radiator cores (z = 0.46..0.52)
    // contoured to the exact superellipse intake throat behind dark matte-carbon guide vanes
    // (zero flat golden-hour cap, zero corner poke-through, 100% seals internal bay!)
    for (const s of [-1, 1]) {
      const coreGeo = buildLoftedSurface([
        { z: 0.504, cx: s * 0.506, cy: 0.244, rx: 0.200, ryTop: 0.058, ryBot: 0.056, nTop: 2.8, nBot: 2.8 },
        { z: 0.474, cx: s * 0.506, cy: 0.244, rx: 0.196, ryTop: 0.056, ryBot: 0.054, nTop: 2.8, nBot: 2.8 },
      ], 20, true);
      // Shear backward-raked slope (top deep at z~0.478, bottom at z~0.518) so direct low sun deflects cleanly!
      const cPos = coreGeo.attributes.position;
      for (let i = 0; i < cPos.count; i++) {
        cPos.setZ(i, cPos.getZ(i) - (cPos.getY(i) - 0.244) * 0.42);
      }
      coreGeo.computeVertexNormals();
      add(coreGeo, radiatorMat);
      // Recessed dark carbon intake throat perimeter liner connecting lip smoothly to recessed core
      const ductLiner = buildLoftedSurface([
        { z: 0.556, cx: s * 0.506, cy: 0.246, rx: 0.204, ryTop: 0.060, ryBot: 0.058, nTop: 2.8, nBot: 2.8 },
        { z: 0.472, cx: s * 0.506, cy: 0.244, rx: 0.198, ryTop: 0.057, ryBot: 0.055, nTop: 2.8, nBot: 2.8 },
      ], 20, { front: false, back: true });
      add(ductLiner, carbonSatin);
      // Dark carbon intake flow-conditioner horizontal splitter & dual vertical guide vanes
      add(new THREE.BoxGeometry(0.355, 0.0055, 0.050), carbonSatin, s * 0.506, 0.246, 0.534, 0.08, 0, 0);
      for (const vx of [0.425, 0.585]) {
        add(new THREE.BoxGeometry(0.0055, 0.096, 0.044), carbonSatin, s * vx, 0.246, 0.528, 0, -s * 0.06, 0);
      }
    }
    // Inner glowing exhaust throat sleeves inside twin titanium pipes
    for (const s of [-1, 1]) {
      const throat = new THREE.CylinderGeometry(0.026, 0.041, 0.089, 24, 1, true).rotateX(Math.PI / 2);
      exhaustInnerMat.side = THREE.BackSide;
      add(throat, exhaustInnerMat, s * 0.092, 0.215, -2.091);
      add(new THREE.CircleGeometry(0.028, 24).rotateY(Math.PI), lining, s * 0.092, 0.215, -2.045);
    }
    // Flush contoured autoclave-carbon nose damper-access vanity panel + 4 machined titanium Dzus fasteners
    // Calibrated to exact measured ar01_body.glb Nose_Monocoque stations (0.660..1.039) & tucked cleanly
    // UNDERNEATH the front Halo titanium V-clevis flange (zero wavy edge, zero pinched red gap!)
    {
      const noseKnots = [
        [0.660, 0.4080], [0.733, 0.4042], [0.784, 0.4000],
        [0.840, 0.3920], [0.900, 0.3797], [0.966, 0.3641], [1.039, 0.3455],
      ];
      const noseCrownY = (x, z) => {
        let yc = noseKnots[noseKnots.length - 1][1];
        if (z <= noseKnots[0][0]) yc = noseKnots[0][1];
        else {
          for (let i = 0; i < noseKnots.length - 1; i++) {
            const [za, ya] = noseKnots[i];
            const [zb, yb] = noseKnots[i + 1];
            if (z <= zb) {
              yc = ya + ((z - za) / (zb - za)) * (yb - ya);
              break;
            }
          }
        }
        const crownDrop = 0.0115 * Math.pow(Math.min(1.15, Math.abs(x) / 0.20), 3.4);
        return yc - crownDrop;
      };
      const nu = 28, nv = 24;
      const vPos = [], vUv = [], vIdx = [];
      // Flow sleekly from cockpit cowl (z=0.668) straight UNDER the front titanium Halo flange (z=0.882..1.012)!
      const z0 = 0.668, z1 = 0.946;
      for (let iv = 0; iv <= nv; iv++) {
        const tv = iv / nv;
        const z = z0 + (z1 - z0) * tv;
        // Single C2-smooth monotonic taper tucking cleanly into the titanium V-clevis footprint (zero corner kink!)
        const halfW = 0.162 - 0.072 * tv - 0.064 * Math.pow(tv, 3.0);
        const edgeFadeZ = Math.min(1, Math.min(tv / 0.08, (1 - tv) / 0.10));
        for (let iu = 0; iu <= nu; iu++) {
          const tu = iu / nu;
          const sx = tu * 2 - 1;
          const x = sx * halfW;
          const edgeFadeX = Math.min(1, (1 - Math.abs(sx)) / 0.12);
          // Crisp +4.2 mm uniform proud carbon plate tapering gently to -1.4 mm buried edge (zero polygonal sawtooth!)
          const bevel = Math.min(edgeFadeX, edgeFadeZ);
          const lift = -0.0014 + 0.0056 * bevel;
          vPos.push(x, noseCrownY(x, z) + lift, z);
          vUv.push(tu, tv);
        }
      }
      const cols = nu + 1;
      for (let iv = 0; iv < nv; iv++) {
        for (let iu = 0; iu < nu; iu++) {
          const a = iv * cols + iu;
          const b = a + 1;
          const c = a + cols + 1;
          const d = a + cols;
          vIdx.push(a, c, b, a, d, c);
        }
      }
      const vanityGeo = new THREE.BufferGeometry();
      vanityGeo.setAttribute("position", new THREE.Float32BufferAttribute(vPos, 3));
      vanityGeo.setAttribute("uv", new THREE.Float32BufferAttribute(vUv, 2));
      vanityGeo.setIndex(vIdx);
      vanityGeo.computeVertexNormals();
      add(vanityGeo, carbonGloss);

      // 4 flush machined titanium Dzus quarter-turn fasteners along damper-access panel perimeter
      if (!translucent) {
        const dzusGeos = [];
        for (const [dz, dx] of [[0.715, 0.130], [0.822, 0.104]]) {
          for (const s of [-1, 1]) {
            const dy = noseCrownY(s * dx, dz) + 0.0044;
            dzusGeos.push(
              new THREE.CylinderGeometry(0.0046, 0.0052, 0.0026, 10)
                .rotateX(0.18)
                .rotateZ(-s * 0.12)
                .translate(s * dx, dy, dz),
            );
          }
        }
        add(buildMergedGeometry(dzusGeos), titaniumMat);
      }
    }

    // Sculpted F1/F2 swept J-curved autoclave 2×2 carbon aerodynamic mirror stalks, tear-drop mirror pods & live rearview lenses
    for (const s of [-1, 1]) {
      // Swept organic J-curved carbon airfoil stalk emerging cleanly from outer monocoque cheek (|x| >= 0.362) into mirror pod
      add(
        buildSmoothAeroTube(
          [
            [s * 0.364, 0.386, 0.608],
            [s * 0.422, 0.396, 0.624],
            [s * 0.484, 0.410, 0.642],
            [s * 0.530, 0.422, 0.654],
          ],
          [
            [0.007, 0.019],
            [0.006, 0.017],
            [0.006, 0.016],
            [0.007, 0.015],
          ],
          18,
          12,
          true,
        ),
        carbonGloss,
      );
      // Slim inboard horizontal carbon aero stabilizer vane connecting mirror foot shoulder (|x| >= 0.362) to inner mirror pod cheek
      add(
        buildSmoothAeroTube(
          [
            [s * 0.366, 0.424, 0.635],
            [s * 0.416, 0.435, 0.644],
            [s * 0.456, 0.443, 0.646],
          ],
          [
            [0.0045, 0.015],
            [0.0040, 0.014],
            [0.0045, 0.013],
          ],
          12,
          10,
          true,
        ),
        carbonGloss,
      );
      // Sculpted streamlined tear-drop 2×2 twill carbon mirror housing pod wrapping cleanly around the live rearview lens
      add(
        buildLoftedSurface([
          { z: 0.720, cx: s * 0.556, cy: 0.449, rx: 0.036, ryTop: 0.014, ryBot: 0.012, nTop: 2.4, nBot: 2.4 },
          { z: 0.692, cx: s * 0.550, cy: 0.449, rx: 0.078, ryTop: 0.032, ryBot: 0.028, nTop: 2.8, nBot: 2.8 },
          { z: 0.654, cx: s * 0.544, cy: 0.448, rx: 0.100, ryTop: 0.041, ryBot: 0.038, nTop: 3.2, nBot: 3.2 },
          { z: 0.625, cx: s * 0.540, cy: 0.447, rx: 0.103, ryTop: 0.042, ryBot: 0.039, nTop: 3.4, nBot: 3.4 },
        ], 24, { front: true, back: false }),
        carbonGloss,
      );
      // Sleek forward-facing scarlet aero top-cap accent conforming to mirror crown (visible in chase & external cams)
      add(
        buildLoftedSurface([
          { z: 0.716, cx: s * 0.556, cy: 0.454, rx: 0.034, ryTop: 0.012, ryBot: 0.002, nTop: 2.6, nBot: 2.6 },
          { z: 0.682, cx: s * 0.548, cy: 0.464, rx: 0.074, ryTop: 0.021, ryBot: 0.004, nTop: 3.0, nBot: 3.0 },
          { z: 0.640, cx: s * 0.542, cy: 0.471, rx: 0.088, ryTop: 0.020, ryBot: 0.004, nTop: 3.2, nBot: 3.2 },
        ], 18, true),
        paintSolid,
      );

      const rim = new THREE.Shape();
      rim.moveTo(-0.091, 0);
      rim.bezierCurveTo(-0.091, 0.036, -0.086, 0.036, 0, 0.036);
      rim.bezierCurveTo(0.086, 0.036, 0.091, 0.036, 0.091, 0);
      rim.bezierCurveTo(0.091, -0.034, 0.086, -0.034, 0, -0.034);
      rim.bezierCurveTo(-0.086, -0.034, -0.091, -0.034, -0.091, 0);
      const lens = new THREE.ShapeGeometry(rim, 7).rotateY(Math.PI);
      const uv = lens.attributes.uv;
      const lensPos = lens.attributes.position;
      const mirrorLocal = new Float32Array(uv.count * 2);
      const uCenter = s > 0 ? 0.75 : 0.25;
      for (let i = 0; i < uv.count; i++) {
        mirrorLocal[i * 2] = lensPos.getX(i) / 0.091;
        mirrorLocal[i * 2 + 1] = lensPos.getY(i) / 0.036;
        // True dual-scissor stereo UV framing: right mirror (s=-1, mirrorFaces[0]) -> u in [0.005, 0.495],
        // left mirror (s=+1, mirrorFaces[1]) -> u in [0.505, 0.995], preserving authentic mirror horizontal flip!
        uv.setXY(i, uCenter - (uv.getX(i) / 0.091) * 0.245, 0.50 + uv.getY(i) * 12.6);
      }
      lens.setAttribute("aMirrorUv", new THREE.BufferAttribute(mirrorLocal, 2));
      // Open-back mirror pod (back: false) lets bezel (0.623) & live mirror lens (0.620) sit 100% unobstructed!
      add(lens.clone().scale(1.07, 1.09, 1), cockpitCarbonTrimMat, s * 0.54, 0.447, 0.623);
      const face = add(lens.translate(0, 0, -0.003), mirrorGlass, s * 0.54, 0.447, 0.623);
      face.name = "AR-01 / " + (s > 0 ? "left" : "right") + " mirror";
      mirrorFaces.push(face);
    }

    // Recessed dark matte-carbon F1 survival-cell bulkhead + footwell shroud + column boot & titanium clamp
    // Completely occludes the flat Nose_Monocoque back cap (z = 0.660) behind the steering wheel!
    if (!translucent) {
      // Flush sculpted dark matte-carbon bulkhead baffle (driver-facing face at z = 0.641, clear of cowl exterior)
      const bulkheadBaffle = buildExtrudedAero([
        [-0.242, 0.185], [0.242, 0.185], [0.244, 0.325], [0.214, 0.362],
        [0.145, 0.379], [0.000, 0.384], [-0.145, 0.379], [-0.214, 0.362], [-0.244, 0.325],
      ], 0.010, 0.002, 2);
      add(bulkheadBaffle, bulkheadMat, 0, 0, 0.648);

      // Recessed dark footwell cowl under-tray & side structural survival-cell gussets (creates authentic 3D shadow well)
      const underCowlLip = buildExtrudedAero([
        [-0.222, 0.348], [0.222, 0.348], [0.188, 0.374], [0.000, 0.382], [-0.188, 0.374],
      ], 0.024, 0.002, 1);
      add(underCowlLip, bulkheadMat, 0, 0, 0.638);

      for (const s of [-1, 1]) {
        const gusset = buildExtrudedAero([
          [0.575, 0.194], [0.646, 0.194], [0.646, 0.358], [0.608, 0.358], [0.575, 0.285],
        ], 0.022, 0.002, 1).rotateY(-Math.PI / 2);
        add(gusset, bulkheadMat, s * 0.210, 0, 0);
      }

      // Recessed black footwell lower apron floor step
      add(new THREE.BoxGeometry(0.41, 0.016, 0.11), bulkheadMat, 0, 0.196, 0.596);

      // Compact machined carbon steering-column bulkhead bearing housing & CNC U-joint socket (zero giant flat saucer!)
      const colBoot = new THREE.CylinderGeometry(0.022, 0.030, 0.052, 18);
      add(colBoot, cockpitCarbonTrimMat, 0, 0.236, 0.630, Math.PI / 2 + 0.78, 0, 0);

      // Machined titanium billet steering-column clamp ring, bulkhead bearing flange & 4 hex socket bolts
      add(new THREE.TorusGeometry(0.024, 0.0038, 10, 24), titaniumMat, 0, 0.252, 0.614, 0.78, 0, 0);
      add(new THREE.TorusGeometry(0.032, 0.0034, 8, 24), titaniumMat, 0, 0.228, 0.638, 0.78, 0, 0);
      for (const sx of [-0.036, 0.036]) {
        for (const sy of [0.208, 0.256]) {
          add(
            new THREE.CylinderGeometry(0.0038, 0.0038, 0.005, 6).rotateX(Math.PI / 2),
            titaniumMat,
            sx, sy, 0.640,
          );
        }
      }
    }
  } else {
  const radialSegs = translucent ? 16 : 48;

  // 1a. Forward Sculpted Droop Nosecone & Front Bulkhead (z = +2.34 -> +0.82)
  const noseCtrl = [
    { z: 2.34, cy: -0.025, rx: 0.068, ryTop: 0.036, ryBot: 0.026, nTop: 2.2, nBot: 2.6, pinch: 0.08 },
    { z: 2.12, cy: 0.005, rx: 0.128, ryTop: 0.064, ryBot: 0.044, nTop: 2.3, nBot: 2.9, pinch: 0.12 },
    { z: 1.72, cy: 0.055, rx: 0.185, ryTop: 0.108, ryBot: 0.086, nTop: 2.5, nBot: 3.1, pinch: 0.15 },
    { z: 1.28, cy: 0.105, rx: 0.245, ryTop: 0.158, ryBot: 0.152, nTop: 2.7, nBot: 3.4, pinch: 0.16 },
    { z: 0.82, cy: 0.145, rx: 0.325, ryTop: 0.245, ryBot: 0.258, nTop: 2.8, nBot: 3.6, pinch: 0.18 },
  ];
  add(
    buildLoftedSurface(subdivideStations(noseCtrl, translucent ? 1 : 3), radialSegs, { front: true, back: true }),
    nosePaint,
  );

  // Sculpted carbon nose tip aero vane + pitot sensor
  add(
    buildLoftedSurface([
      { z: 2.355, cy: -0.026, rx: 0.044, ryTop: 0.022, ryBot: 0.018, nTop: 2.2, nBot: 2.4 },
      { z: 2.22, cy: -0.010, rx: 0.102, ryTop: 0.046, ryBot: 0.032, nTop: 2.2, nBot: 2.6 },
    ], 24, true),
    carbonGloss,
  );

  // 1b. Lower Survival-Cell Carbon Monocoque Keel under cockpit (z = +0.86 -> -0.46)
  const keelCtrl = [
    { z: 0.86, cy: 0.02, rx: 0.320, ryTop: 0.18, ryBot: 0.165, nTop: 3.0, nBot: 3.8, pinch: 0.06 },
    { z: 0.30, cy: 0.01, rx: 0.365, ryTop: 0.15, ryBot: 0.160, nTop: 3.2, nBot: 4.0, pinch: 0.04 },
    { z: -0.46, cy: 0.02, rx: 0.355, ryTop: 0.22, ryBot: 0.165, nTop: 3.2, nBot: 3.8, pinch: 0.08 },
  ];
  add(buildLoftedSurface(subdivideStations(keelCtrl, 2), 18, true), carbonGloss);

  // Under the raised nose, carry the lower suspension pickups through to
  // the central keel. The upper pickups sit on the painted bulkhead.
  add(buildLoftedSurface([
    {z:1.62,cy:.012,rx:.084,ryTop:.048,ryBot:.083},
    {z:1.48,cy:-.018,rx:.168,ryTop:.096,ryBot:.117,nBot:3.8},
    {z:1.10,cy:-.012,rx:.237,ryTop:.129,ryBot:.131,nBot:3.8},
    {z:.84,cy:.007,rx:.265,ryTop:.134,ryBot:.145,nBot:3.8},
  ], 22), carbonSatin);

  // Matte interior padding suppresses reflections at the driver's feet.
  for (const side of [-1, 1]) {
    const pad = buildLoftedSurface([
      { z:.772, cx:side*.173, cy:.271, rx:.032, ryTop:.081, ryBot:.172 },
      { z:.507, cx:side*.256, cy:.276, rx:.031, ryTop:.103, ryBot:.217 },
      { z:.166, cx:side*.273, cy:.293, rx:.034, ryTop:.108, ryBot:.193 },
      { z:-.1, cx:side*.275, cy:.268, rx:.042, ryTop:.144, ryBot:.165 }
    ],18);
    add(pad,lining);
  }
  add(new THREE.BoxGeometry(.56,.064,.66),lining,0,.179,.392);
  add(buildLoftedSurface([
    {z:.827,cy:.25,rx:.21,ryTop:.126,ryBot:.142},
    {z:.662,cy:.26,rx:.195,ryTop:.12,ryBot:.12}
  ],18),lining);

  // 1c. Sculpted Left & Right Curved Cockpit Side Coaming Bolsters (leaves true open cockpit bay!)
  for (const s of [-1, 1]) {
    const coamCtrl = [
      { z: 0.86, cx: s * 0.24, cy: 0.28, rx: 0.088, ryTop: 0.105, ryBot: 0.14, nTop: 2.4, nBot: 2.8, skewX: -s * 0.03 },
      { z: 0.42, cx: s * 0.33, cy: 0.31, rx: 0.068, ryTop: 0.115, ryBot: 0.15, nTop: 2.3, nBot: 2.8, skewX: -s * 0.02 },
      { z: -0.05, cx: s * 0.34, cy: 0.33, rx: 0.066, ryTop: 0.130, ryBot: 0.15, nTop: 2.3, nBot: 2.8, skewX: -s * 0.02 },
      { z: -0.44, cx: s * 0.28, cy: 0.38, rx: 0.085, ryTop: 0.165, ryBot: 0.18, nTop: 2.4, nBot: 2.8, skewX: -s * 0.04 },
    ];
    add(buildLoftedSurface(subdivideStations(coamCtrl, 5), 48, true), sillPaint);
    const piping = new THREE.CatmullRomCurve3([
      new THREE.Vector3(s*.214,.386,.86), new THREE.Vector3(s*.309,.43,.42),
      new THREE.Vector3(s*.318,.463,-.05), new THREE.Vector3(s*.252,.545,-.44)
    ]);
    add(new THREE.TubeGeometry(piping,25,.006,8),carbonSatin);
  }

  // The cowl rolls back into the tub. Shape its return directly so the
  // specular highlight cannot fan out across a flat triangle end cap.
  const hood = buildLoftedSurface([
    {z:.92, cy:.33, rx:.28, ryTop:.075, ryBot:.060, nTop:2.6, pinch:.22},
    {z:.75, cy:.38, rx:.31, ryTop:.074, ryBot:.055, nTop:2.6, pinch:.26},
    {z:.68, cy:.39, rx:.31, ryTop:.068, ryBot:.050, nTop:2.6, pinch:.26},
    {z:.65, cy:.39, rx:.303,ryTop:.064, ryBot:.045, nTop:2.6, pinch:.24},
    {z:.64, cy:.39, rx:.291,ryTop:.051, ryBot:.032, nTop:2.6, pinch:.24},
    {z:.64, cy:.39, rx:.275,ryTop:.023, ryBot:.009, nTop:2.6, pinch:.21},
  ], 48);
  // Project a continuous weave over the return. The last two rows share
  // the same z, so the loft UVs would stretch that section into stripes.
  const { position: hp, uv: huv } = hood.attributes;
  for (let i = 0; i < hp.count; ++i) {
    huv.setXY(i, hp.getX(i)*1.8+.5, (hp.getY(i)-hp.getZ(i))*1.8+1.1);
  }
  const cowlMat = translucent
    ? carbonSatin.clone()
    : applyTriplanarCarbonShader(stdMat(0x383e48, {
        map: carbonTex.map ?? null,
        normalMap: carbonTex.normalMap ?? null,
        normalScale: new THREE.Vector2(0.18, 0.18),
        roughnessMap: carbonTex.roughnessMap ?? null,
        metalness: 0.12,
        roughness: 1.0,
        envMapIntensity: 0.38,
      }), "satin");
  add(hood, cowlMat);

  // 1d. Tall Aerodynamic Roll-Hoop Airbox Snorkel & Sweeping Tapered Engine Cover (z = -0.34 -> -2.14)
  const engineCtrl = [
    { z: -0.34, cy: 0.22, rx: 0.335, ryTop: 0.56, ryBot: 0.34, nTop: 2.1, nBot: 3.6, pinch: 0.52 },
    { z: -0.62, cy: 0.21, rx: 0.340, ryTop: 0.57, ryBot: 0.35, nTop: 2.0, nBot: 3.6, pinch: 0.54 },
    { z: -1.06, cy: 0.16, rx: 0.285, ryTop: 0.44, ryBot: 0.30, nTop: 1.9, nBot: 3.4, pinch: 0.52 },
    { z: -1.56, cy: 0.12, rx: 0.185, ryTop: 0.26, ryBot: 0.25, nTop: 2.1, nBot: 3.0, pinch: 0.40 },
    { z: -1.94, cy: 0.12, rx: 0.125, ryTop: 0.15, ryBot: 0.20, nTop: 2.3, nBot: 2.8, pinch: 0.22 },
    { z: -2.14, cy: 0.13, rx: 0.078, ryTop: 0.085, ryBot: 0.11, nTop: 2.4, nBot: 2.6, pinch: 0.10 },
  ];
  add(
    buildLoftedSurface(subdivideStations(engineCtrl, translucent ? 1 : 5), radialSegs, { front: true, back: true }),
    paintLivery,
  );

  // Recessed Overhead Airbox Intake Scoop Lip + Honeycomb Mesh Mouth (z = -0.33)
  add(
    buildLoftedSurface([
      {z:-.306,cy:.632,rx:.123,ryTop:.11,ryBot:.069,nTop:2,nBot:2.5,pinch:.27},
      {z:-.323,cy:.632,rx:.138,ryTop:.121,ryBot:.080,nTop:2,nBot:2.5,pinch:.27},
      {z:-.371,cy:.63,rx:.129,ryTop:.126,ryBot:.095,nTop:2,nBot:2.5,pinch:.27},
      {z:-.503,cy:.626,rx:.103,ryTop:.122,ryBot:.073,nTop:2,nBot:2.5,pinch:.31},
    ], 32, {front:false, back:true}),
    carbonGloss,
  );
  add(
    buildLoftedSurface([
      { z: -0.335, cy: 0.635, rx: 0.122, ryTop: 0.112, ryBot: 0.078, nTop: 1.8, nBot: 2.8, pinch: 0.34 },
      { z: -0.375, cy: 0.635, rx: 0.115, ryTop: 0.106, ryBot: 0.072, nTop: 1.8, nBot: 2.8, pinch: 0.34 },
    ], 14, true),
    radiatorMat,
  );

  // 1e. Curved Dorsal Shark-Fin Spine + Overhead Broadcast T-Cam Pod
  const finShape = [
    [-0.58, 0.77],
    [-1.12, 0.72],
    [-1.62, 0.61],
    [-1.88, 0.45],
    [-1.86, 0.25],
    [-1.20, 0.36],
    [-0.58, 0.48],
  ];
  const finGeo = buildExtrudedAero(finShape, 0.022, 0.004, 2);
  finGeo.rotateY(-Math.PI / 2);
  add(finGeo, paintSolid);

  // Ceramic dorsal razor edge along shark fin top
  const finTrim = buildExtrudedAero([
    [-0.59, 0.785],
    [-1.12, 0.735],
    [-1.63, 0.625],
    [-1.88, 0.470],
    [-1.86, 0.440],
    [-1.61, 0.595],
    [-1.11, 0.705],
    [-0.59, 0.755],
  ], 0.026, 0.003, 1);
  finTrim.rotateY(-Math.PI / 2);
  add(finTrim, carbonGloss);

  // Broadcast T-Cam stem & winglet bar atop roll hoop (y = 0.88, z = -0.56)
  const tStem = buildExtrudedAero([
    [-0.50, 0.75], [-0.62, 0.75], [-0.60, 0.88], [-0.52, 0.88],
  ], 0.036, 0.004, 1);
  tStem.rotateY(-Math.PI / 2);
  add(tStem, carbonGloss);
  add(buildAirfoilWing({
    span: 0.30, chord: 0.075, thickness: 0.024, camber: 0, aoa: 0, spanSegs: 8, chordSegs: 8,
  }), flash, 0, 0.885, -0.56);

  // =========================================================================
  // 2. SCULPTED HOURGLASS "COKE-BOTTLE" SIDEPODS + RADIATORS + LOUVERS
  // =========================================================================
  for (const s of [-1, 1]) {
    // Organic sculpted undercut sidepod body (high front lip, bold shoulder, tight Coke-bottle waist!)
    const podCtrl = [
      { z: 0.58, cx: s * 0.52, cy: 0.145, rx: 0.215, ryTop: 0.155, ryBot: 0.105, nTop: 2.6, nBot: 2.4, pinch: 0.14, skewX: -s * 0.04 },
      { z: 0.34, cx: s * 0.56, cy: 0.145, rx: 0.232, ryTop: 0.195, ryBot: 0.165, nTop: 2.5, nBot: 2.8, pinch: 0.16, skewX: -s * 0.05 },
      { z: -0.08, cx: s * 0.54, cy: 0.125, rx: 0.228, ryTop: 0.200, ryBot: 0.220, nTop: 2.4, nBot: 3.2, pinch: 0.18, skewX: -s * 0.05 },
      { z: -0.58, cx: s * 0.45, cy: 0.095, rx: 0.180, ryTop: 0.168, ryBot: 0.200, nTop: 2.3, nBot: 3.0, pinch: 0.20, skewX: -s * 0.04 },
      { z: -1.08, cx: s * 0.30, cy: 0.070, rx: 0.125, ryTop: 0.125, ryBot: 0.160, nTop: 2.2, nBot: 2.8, pinch: 0.18, skewX: -s * 0.02 },
      { z: -1.58, cx: s * 0.17, cy: 0.060, rx: 0.072, ryTop: 0.082, ryBot: 0.105, nTop: 2.2, nBot: 2.6, pinch: 0.12, skewX: 0 },
    ];
    add(
      buildLoftedSurface(subdivideStations(podCtrl, translucent ? 1 : 4), translucent ? 14 : 40, { front: false, back: true }),
      sidePaint,
    );

    // Beveled carbon air intake shroud lip + forward upper visor overbite
    add(
      buildLoftedSurface([
        { z: 0.625, cx: s * 0.52, cy: 0.165, rx: 0.212, ryTop: 0.135, ryBot: 0.078, nTop: 2.8, nBot: 2.5, skewX: -s * 0.03 },
        { z: 0.545, cx: s * 0.53, cy: 0.150, rx: 0.222, ryTop: 0.158, ryBot: 0.105, nTop: 2.6, nBot: 2.5, skewX: -s * 0.03 },
      ], 18, { front: false, back: true }),
      carbonGloss,
    );

    // Recessed honeycomb radiator core inside intake mouth
    add(
      buildLoftedSurface([
        { z: 0.575, cx: s * 0.52, cy: 0.160, rx: 0.182, ryTop: 0.106, ryBot: 0.062, nTop: 2.6, nBot: 2.5 },
        { z: 0.535, cx: s * 0.52, cy: 0.155, rx: 0.178, ryTop: 0.102, ryBot: 0.058, nTop: 2.6, nBot: 2.5 },
      ], 14, true),
      radiatorMat,
    );

    // Ceramic horizontal aero flow-conditioner blade across sidepod intake
    add(
      buildAirfoilWing({
        span: 0.36, chord: 0.12, thickness: 0.015, camber: -0.01, aoa: 0.06, spanSegs: 6, chordSegs: 8,
      }),
      accentMat,
      s * 0.52, 0.275, 0.61,
    );

    // Recessed carbon cooling louvers along sidepod top downwash deck (4 angled gills)
    for (let g = 0; g < 4; g++) {
      const gz = 0.04 - g * 0.145;
      const gx = s * (.535 - g * .026);
      const gy = .348 - g * .0135 - g * g * .0016;
      add(
        buildAirfoilWing({
          span: .222 - g * .016, chord: .076, thickness: .014, camber: .005, aoa: .24, spanSegs: 4, chordSegs: 6,
        }),
        carbonSatin,
        gx, gy, gz, 0, s * 0.16, -s * 0.12,
      );
    }

  }

  // =========================================================================
  // 3. GROUND-EFFECT VENTURI FLOOR, BARGEBOARDS & MULTI-STRAKE DIFFUSER
  // =========================================================================
  // Sculpted planar Venturi floor (wide mid-body, cleanly narrowed ahead of rear slicks!)
  const floorPts = [
    [-0.36, 0.86],
    [0.36, 0.86],
    [0.64, 0.62],
    [0.78, 0.28],
    [0.78, -0.58],
    [0.54, -0.90],
    [0.54, -1.78],
    [0.44, -2.02],
    [-0.44, -2.02],
    [-0.54, -1.78],
    [-0.54, -0.90],
    [-0.78, -0.58],
    [-0.78, 0.28],
    [-0.64, 0.62],
  ];
  const floorGeo = buildExtrudedAero(floorPts, 0.036, 0.008, 2);
  floorGeo.rotateX(Math.PI / 2); // shape (x, y) -> (x, 0, y) so +Y shape maps to +Z forward!
  add(floorGeo, carbonSatin, 0, -0.155, 0);

  // Raised Floor Edge Wings + Sculpted Bargeboard Vortex Generators (L & R)
  for (const s of [-1, 1]) {
    // Swept floor-edge aero winglet strip
    const edgeCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(s * 0.68, -0.125, 0.58),
      new THREE.Vector3(s * 0.80, -0.115, 0.18),
      new THREE.Vector3(s * 0.80, -0.115, -0.54),
      new THREE.Vector3(s * 0.58, -0.125, -0.84),
    ]);
    add(new THREE.TubeGeometry(edgeCurve, 24, .005, 8, false), flash);

    // Sculpted boomerang bargeboard fence (centered locally at z=0.47 so yaw pivots cleanly!)
    const bbShape = [
      [0.33, -0.15],
      [0.17, 0.08],
      [-0.23, 0.05],
      [-0.33, -0.15],
    ];
    const bbGeo = buildExtrudedAero(bbShape, 0.018, 0.004, 2);
    bbGeo.rotateY(-Math.PI / 2);
    add(bbGeo, carbonGloss, s * 0.735, 0, 0.47, 0, s * 0.08, 0);

    // Secondary lower bargeboard turning vane (centered locally at z=0.50)
    const vaneGeo = buildExtrudedAero([
      [0.22, -0.15], [0.06, -0.02], [-0.16, -0.04], [-0.22, -0.15],
    ], 0.014, 0.003, 1);
    vaneGeo.rotateY(-Math.PI / 2);
    add(vaneGeo, carbonSatin, s * 0.56, 0, 0.50, 0, -s * 0.12, 0);
  }

  // Swept Venturi Rear Diffuser Ramp + 4 Sculpted Carbon Diffuser Strakes
  add(
    buildAirfoilWing({
      span: 1.04, chord: 0.46, tipChord: 0.42, thickness: 0.032, camber: 0.025, aoa: 0.34, spanSegs: 12, chordSegs: 10,
    }),
    carbonSatin,
    0, -0.075, -1.94,
  );
  for (const sx of [-0.46, -0.18, 0.18, 0.46]) {
    const strakeGeo = buildExtrudedAero([
      [-1.70, -0.155],
      [-2.13, -0.135],
      [-2.14, 0.025],
      [-1.74, -0.055],
    ], 0.018, 0.004, 2);
    strakeGeo.rotateY(-Math.PI / 2);
    add(strakeGeo, carbonGloss, sx, 0, 0);
  }

  // =========================================================================
  // The diffuser floor rises to meet the strakes. A continuous carbon
  // lip closes the lower tray and avoids visible pavement through the rear.
  const exits = [];
  for (const x of [-.34, -.113, .113, .34]) {
    const funnel = buildLoftedSurface([
      { z:-1.61, cx:x*.79, cy:-.106, rx:.08, ryTop:.041, ryBot:.036,nTop:3,nBot:4 },
      { z:-1.95, cx:x*.96, cy:-.085, rx:.099, ryTop:.079, ryBot:.063,nTop:4,nBot:5 },
      { z:-2.144,cx:x,cy:-.063,rx:.111,ryTop:.109,ryBot:.084,nTop:6,nBot:6 }
    ],18,{front:true,back:false});
    exits.push(funnel);
  }
  const ventCarbon = carbonSatin.clone();
  ventCarbon.side = THREE.DoubleSide;
  if (ventCarbon.userData?.hasBodyDamageShader) delete ventCarbon.userData.hasBodyDamageShader;
  if (deformable && !translucent) applyBodyDamageShader(ventCarbon, "ventCarbon", false);
  add(buildMergedGeometry(exits),ventCarbon);
  add(buildLoftedSurface([
    {z:-1.959,cy:-.142,rx:.514,ryTop:.014,ryBot:.021,nTop:6,nBot:6},
    {z:-2.156,cy:-.137,rx:.467,ryTop:.012,ryBot:.014,nTop:6,nBot:6}
  ],28),carbonGloss);

  // 4. MULTI-ELEMENT CAMBERED AIRFOIL FRONT WING + SCULPTED ENDPLATES
  // =========================================================================
  // 4a. Gull-wing cambered Front Wing Mainplane (swept tips, central nose spoon dip!)
  add(
    buildAirfoilWing({
      span: 1.78,
      chord: 0.34,
      tipChord: 0.28,
      thickness: 0.032,
      camber: -0.032,
      aoa: 0.06,
      sweep: 0.105,
      centerDrop: 0.042,
      spanSegs: 22,
      chordSegs: 12,
    }),
    carbonGloss,
    0, -0.095, 2.10,
  );

  // 4b. Secondary Cambered Aero Flap (clearcoat painted!)
  add(
    buildAirfoilWing({
      span: 1.775,
      chord: 0.19,
      tipChord: 0.16,
      thickness: 0.022,
      camber: -0.036,
      aoa: 0.24,
      sweep: 0.105,
      centerDrop: 0.025,
      spanSegs: 20,
      chordSegs: 10,
    }),
    flapPaint,
    0, -0.041, 1.94,
  );

  // 4c. Upper Trim Aero Flap with Ceramic Trailing Accent
  add(
    buildAirfoilWing({
      span: 1.764,
      chord: 0.125,
      tipChord: 0.10,
      thickness: 0.016,
      camber: -0.030,
      aoa: 0.38,
      sweep: 0.105,
      centerDrop: 0.015,
      twist: .10, dihedral:.024,
      spanSegs: 18,
      chordSegs: 10,
    }),
    carbonGloss,
    0, 0.006, 1.845,
  );

  // 4d. Sculpted Curved Front Wing Endplates + Outboard Diveplanes + Nose Pylons
  for (const s of [-1, 1]) {
    // Centered locally around z=1.95 so slight outward cant pivots flush on wingtip!
    const fEndShape = [
      [.273,-.141],[.246,-.075],[.196,.047],[.07,.099],
      [-.044,.127],[-.174,.132],[-.242,.108],
      [-.278,.053],[-.28,-.088],[-.215,-.143],
    ];
    const fEndGeo = buildExtrudedAero(fEndShape, 0.024, 0.005, 2);
    fEndGeo.rotateY(-Math.PI / 2);
    add(fEndGeo, paintSolid, s * 0.892, 0, 1.95, 0, s * 0.04, -s * 0.05);

    // Two ceramic stripes wrap the short endplate just ahead of the canard.
    const cuts = [.072, .129].map((z, i) => {
      const width = i ? .043 : .017;
      const top = .112 - z*.35;
      const strip = buildExtrudedAero([
        [z,top], [z + width,top - width*.35],
        [z + width + .074,-.129], [z + .074,-.129],
      ], .036, .0007, 1);
      strip.rotateY(-Math.PI / 2);
      return strip;
    });
    add(cuts[0], flash, s * .892, 0, 1.95, 0, s * .04, -s * .05);
    add(cuts[1], accentMat, s * .892, 0, 1.95, 0, s * .04, -s * .05);

    // Swept outboard carbon diveplane / canard on front endplate
    add(
      buildAirfoilWing({
        span: 0.055, chord: 0.26, thickness: 0.014, camber: -0.02, aoa: 0.28, spanSegs: 4, chordSegs: 8,
      }),
      carbonGloss,
      s * 0.922, 0.014, 1.92, 0, s * 0.08, s * 0.14,
    );

    // Front wing swan-neck nose attachment pylons
    const fPylonGeo = buildExtrudedAero([
      [2.14, -0.11], [2.16, 0.02], [1.96, 0.05], [1.98, -0.10],
    ], 0.018, 0.004, 1);
    fPylonGeo.rotateY(-Math.PI / 2);
    add(fPylonGeo, carbonGloss, s * 0.115, 0, 0);
  }

  // =========================================================================
  // Carbon flap supports and flush mounting screws. Group by finish so the
  // extra fittings only cost one opaque draw per material.
  if (!translucent) {
    const brackets = [], fittings = [], serrations = [];
    for (const sign of [-1,1]) {
      for (const x of [.354,.67]) {
        const sweep = .105 * (x/.89)**2;
        const rib = buildExtrudedAero([[2.012,-.1],[1.998,-.03],[1.875,.037],
          [1.818,.046],[1.827,-.012],[1.939,-.097]],.008,.002,1);
        brackets.push(rib.rotateY(-Math.PI/2).translate(x*sign,0,-sweep));
      }
      for (const [y,z] of [[.072,1.82],[-.087,2.024],[-.044,1.765]]) {
        const nut = new THREE.CylinderGeometry(.009,.009,.01,8);
        fittings.push(nut.rotateZ(Math.PI/2).translate(sign*(.91 + (z-1.95)*.04+y*.05),y,z));
      }
      const base = new THREE.CylinderGeometry(.033,.027,.048,12).rotateZ(Math.PI/2);
      brackets.push(base.translate(.27*sign,.452,-.328));
      const bezel = new THREE.TorusGeometry(.023,.0033,6,20).scale(1.18,.81,1);
      fittings.push(bezel.translate(sign*.205,.147,1.665));
      for (let k=0; k<3; ++k) {
        const seal = new THREE.TorusGeometry(.05-k*.001,.0025,5,24);
        fittings.push(seal.translate(.095*sign,.215,-1.986-k*.028));
      }
      for (let k=0; k<5; ++k) {
        const z = .124 - .15*k;
        const vane = buildExtrudedAero([[.077,-.144],[.018,-.098],[-.024,-.087],[-.048,-.136]],.018,.003,1);
        serrations.push(vane.rotateY(-Math.PI/2).translate(.776*sign,0,z));
      }
    }
    add(buildMergedGeometry(brackets),carbonGloss);
    add(buildMergedGeometry(fittings),titaniumMat);
    add(buildMergedGeometry(serrations),carbonSatin);
  }

  // 5. Blender-built AR-01 wing, endplates, race numbers and lamp arrays
  // =========================================================================
  mountRearAero();

  // =========================================================================
  // 6. HYPER-REALISTIC NACA-AIRFOIL FIA HALO & AERODYNAMIC WING MIRRORS
  // =========================================================================
  const fbHaloPts = [
    [-0.156, 0.466, -0.440],
    [-0.196, 0.526, -0.362],
    [-0.248, 0.628, -0.242],
    [-0.296, 0.710, -0.092],
    [-0.316, 0.735,  0.085],
    [-0.268, 0.732,  0.345],
    [-0.148, 0.726,  0.568],
    [-0.062, 0.722,  0.640],
    [ 0.000, 0.721,  0.658],
    [ 0.062, 0.722,  0.640],
    [ 0.148, 0.726,  0.568],
    [ 0.268, 0.732,  0.345],
    [ 0.316, 0.735,  0.085],
    [ 0.296, 0.710, -0.092],
    [ 0.248, 0.628, -0.242],
    [ 0.196, 0.526, -0.362],
    [ 0.156, 0.466, -0.440],
  ];
  const fbHaloProfiles = [
    [0.023, 0.034, 0.0170, 0.0145, 0.000],
    [0.025, 0.039, 0.0180, 0.0155, 0.000],
    [0.027, 0.044, 0.0185, 0.0155, 0.0040],
    [0.028, 0.046, 0.0185, 0.0155, 0.0070],
    [0.029, 0.047, 0.0185, 0.0155, 0.0075],
    [0.028, 0.044, 0.0185, 0.0155, 0.0025],
    [0.027, 0.040, 0.0185, 0.0160, 0.000],
    [0.028, 0.038, 0.0190, 0.0170, 0.000],
    [0.029, 0.039, 0.0195, 0.0180, 0.000],
    [0.028, 0.038, 0.0190, 0.0170, 0.000],
    [0.027, 0.040, 0.0185, 0.0160, 0.000],
    [0.028, 0.044, 0.0185, 0.0155, 0.0025],
    [0.029, 0.047, 0.0185, 0.0155, 0.0075],
    [0.028, 0.046, 0.0185, 0.0155, 0.0070],
    [0.027, 0.044, 0.0185, 0.0155, 0.0040],
    [0.025, 0.039, 0.0180, 0.0155, 0.000],
    [0.023, 0.034, 0.0170, 0.0145, 0.000],
  ];
  const fbBowBuilt = buildHaloAirfoilBow(
    fbHaloPts,
    fbHaloProfiles,
    translucent ? 28 : 68,
    translucent ? 12 : 24,
    true,
  );
  add(fbBowBuilt.geo, haloCarbonMat);

  // Swept NACA-0018 aerodynamic teardrop front Halo pillar rooted deep into procedural nose monocoque
  pillar = add(
    buildHaloFrontPillarGeo(
      [
        [0.0, 0.305, 0.990],
        [0.0, 0.346, 0.955],
        [0.0, 0.405, 0.908],
        [0.0, 0.500, 0.840],
        [0.0, 0.594, 0.774],
        [0.0, 0.662, 0.718],
        [0.0, 0.701, 0.682],
        [0.0, 0.720, 0.658],
      ],
      [
        [0.0140, 0.024, 0.032, 0.000],
        [0.0140, 0.024, 0.032, 0.000],
        [0.0135, 0.024, 0.032, 0.000],
        [0.0130, 0.025, 0.033, 0.000],
        [0.0130, 0.025, 0.033, 0.000],
        [0.0145, 0.024, 0.031, 0.006],
        [0.0220, 0.020, 0.026, 0.020],
        [0.0360, 0.017, 0.022, 0.036],
      ],
      translucent ? 14 : 34,
      translucent ? 10 : 24,
    ),
    haloPostMat,
  );
  pillar.name = "AR-01 / halo post";

  if (!translucent) {
    const fbRearBezelMat = stdMat(0x3e4550, { metalness: 0.80, roughness: 0.32, envMapIntensity: 0.78 });
    const fbRearBezelGeos = [];
    for (const [s, vEntry] of [[-1, 0.056], [1, 0.944]]) {
      add(
        buildLoftedSurface([
          { z: -0.356, cx: s * 0.189, cy: 0.522, rx: 0.022, ryTop: 0.019, ryBot: 0.018, nTop: 2.0, nBot: 2.0, skewX: -s * 0.019 },
          { z: -0.382, cx: s * 0.190, cy: 0.515, rx: 0.027, ryTop: 0.022, ryBot: 0.021, nTop: 2.2, nBot: 2.2, skewX: -s * 0.022 },
          { z: -0.416, cx: s * 0.184, cy: 0.508, rx: 0.024, ryTop: 0.018, ryBot: 0.017, nTop: 2.0, nBot: 2.0, skewX: -s * 0.018 },
          { z: -0.455, cx: s * 0.172, cy: 0.502, rx: 0.012, ryTop: 0.010, ryBot: 0.010, nTop: 2.0, nBot: 2.0, skewX: -s * 0.010 },
        ], 18, true),
        haloCarbonMat,
      );
      fbRearBezelGeos.push(
        buildHaloRearBezelGeo(fbBowBuilt.curve, vEntry, fbHaloProfiles[1], 0.0075, 0.0018, 24),
      );
    }
    add(buildMergedGeometry(fbRearBezelGeos), fbRearBezelMat);
  }

  // Both mirror lenses use complementary fields of one rear camera.
  // At the apex, the left lens shows the driver's left (car space +X).
  for (const s of [-1, 1]) {
    // Razor-thin curved aerodynamic carbon swan-neck mirror stalks
    add(
      buildSmoothAeroTube(
        [
          [s * 0.295, 0.340, 0.555],
          [s * 0.442, 0.376, 0.658],
          [s * 0.538, 0.428, 0.672],
        ],
        [0.013, 0.0042],
        14, 10, true,
      ),
      carbonGloss,
    );
    add(
      buildSmoothAeroTube(
        [
          [s * 0.495, 0.258, 0.510],
          [s * 0.538, 0.422, 0.664],
        ],
        [0.011, 0.0038],
        10, 8, true,
      ),
      carbonSatin,
    );
    const shell = buildLoftedSurface([
      { z:.115, cy:0, rx:.022, ryTop:.016, ryBot:.014 },
      { z:.080, cy:0, rx:.077, ryTop:.034, ryBot:.032, nTop:2.6, nBot:2.8 },
      { z:.044, cy:0, rx:.100, ryTop:.044, ryBot:.041, nTop:3.4, nBot:3.4 },
      { z:.0, cy:0, rx:.102, ryTop:.042, ryBot:.039, nTop:3.6, nBot:3.6 },
    ], 32, { front:true, back:false });
    const rim = new THREE.Shape();
    rim.moveTo(-.091, 0);
    rim.bezierCurveTo(-.091, .038, -.086, .038, 0, .038);
    rim.bezierCurveTo( .086, .038, .091, .038, .091, 0);
    rim.bezierCurveTo( .091,-.036, .086,-.036, 0,-.036);
    rim.bezierCurveTo(-.086,-.036,-.091,-.036,-.091, 0);
    const lens = new THREE.ShapeGeometry(rim, 7).rotateY(Math.PI);
    const uv = lens.attributes.uv;
    const lensPos = lens.attributes.position;
    const mirrorLocal = new Float32Array(uv.count * 2);
    const uCenter = s > 0 ? 0.75 : 0.25;
    for (let i = 0; i < uv.count; i++) {
      mirrorLocal[i * 2] = lensPos.getX(i) / 0.091;
      mirrorLocal[i * 2 + 1] = lensPos.getY(i) / 0.036;
      // True dual-scissor stereo UV framing: right mirror (s=-1, mirrorFaces[0]) -> u in [0.005, 0.495],
      // left mirror (s=+1, mirrorFaces[1]) -> u in [0.505, 0.995], preserving authentic mirror horizontal flip!
      uv.setXY(i, uCenter - (uv.getX(i) / 0.091) * 0.245, 0.50 + uv.getY(i) * 12.6);
    }
    lens.setAttribute("aMirrorUv", new THREE.BufferAttribute(mirrorLocal, 2));
    const place = (geo, mat) => add(geo, mat, s*.54, .447, .626, .12, s*.29, 0);
    place(shell, carbonGloss);
    place(lens.clone().scale(1.09,1.11,1), carbonSatin);
    const face = place(lens.translate(0, 0, -.002), mirrorGlass);
    face.name = "AR-01 / " + (s > 0 ? "left" : "right") + " mirror";
    mirrorFaces.push(face);
  }

  // =========================================================================
  // 7. TWIN HEAT-BLUED TITANIUM EXHAUST PIPES
  // =========================================================================
  for (const s of [-1, 1]) {
    // Outer heat-blued titanium sleeve
    const exOuter = new THREE.CylinderGeometry(0.046, 0.052, 0.24, 16, 1, true);
    exOuter.rotateX(Math.PI / 2);
    add(exOuter, heatBlueMat, s * 0.095, 0.215, -2.02);
    // Machined metallic beveled lip ring
    const exLip = new THREE.TorusGeometry(0.046, 0.006, 8, 16);
    add(exLip, titaniumMat, s * 0.095, 0.215, -2.14);
    // A tapered, heat-tinted lining frames the dark bore. Keep a clear
    // central passage so the pipes never look like two extra brake lamps.
    const throat = new THREE.CylinderGeometry(.026, .042, .089, 24, 1, true)
      .rotateX(Math.PI/2);
    exhaustInnerMat.side = THREE.BackSide;
    add(throat, exhaustInnerMat, s*.095, .215, -2.091);
    add(new THREE.CircleGeometry(.028, 24).rotateY(Math.PI), lining, s*.095, .215, -2.045);
  }

  // =========================================================================
  // Swept angular nose laser DRL eyebrow blades + twin recessed LED projector pods
  for (const s of [-1, 1]) {
    // Sleek carbon headlight intake cheek bezel
    const pod = buildLoftedSurface([
      { z: 1.66, cx: s * 0.195, cy: 0.145, rx: 0.048, ryTop: 0.028, ryBot: 0.022 },
      { z: 1.46, cx: s * 0.228, cy: 0.165, rx: 0.056, ryTop: 0.034, ryBot: 0.026 },
    ], 12, true);
    add(pod, carbonGloss);
    // Razor-sharp laser DRL eyebrow strip
    const drlCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(s * 0.165, 0.162, 1.675),
      new THREE.Vector3(s * 0.210, 0.172, 1.620),
      new THREE.Vector3(s * 0.245, 0.184, 1.500),
    ]);
    add(new THREE.TubeGeometry(drlCurve, 10, 0.0085, 6, false), drlMat);
    // Recessed projector lamp lens
    const proj = new THREE.SphereGeometry(0.024, 10, 8);
    proj.scale(1.1, 0.75, 0.65);
    add(proj, projectorMat, s * 0.205, 0.148, 1.662);
  }
  } // end else (procedural fallback bodywork)

  // 20 machined titanium inboard suspension pickup sockets for procedural fallback bodywork ONLY
  // (ar01_body.glb already sculpts clean inboard suspension fairings without coarse duplicate cones).
  if (!useHeroBody) {
    for (const hp of hardpoints) {
      for (const [x, y, z] of [hp.uF, hp.uR, hp.lF, hp.lR, hp.pr]) {
        const socket = new THREE.CylinderGeometry(0.017, 0.026, 0.125, 8);
        socket.rotateZ(-hp.side * Math.PI / 2);
        add(socket, titaniumMat, x - hp.side * 0.056, y, z);
      }
    }
  }

  // Live Dual-Scissor Stereo Wing Mirror Renderer + Dedicated Seamless Centered Virtual Center Mirror Target
  let rearView = null, rearTarget = null, mirrorFeed = null;
  let virtualCam = null, virtualTarget = null;
  let nextRearMirror = 0, nextVirtualMirror = 0;
  let mirrorHalfToggle = 0, mirrorBothPainted = false, mirrorDeferred = 0, lastDeferredAt = -Infinity;
  let previousTime = 0, cadence = .016, lastRearEnv, lastVirtualEnv;
  const MIRROR_YAW_RAD = 11 * Math.PI / 180;
  const MIRROR_AIM_DX = 18 * Math.sin(MIRROR_YAW_RAD);
  const MIRROR_AIM_DZ = 18 * Math.cos(MIRROR_YAW_RAD);
  const mirrorWetUniform = { value: 0 };
  const mirrorTimeUniform = { value: 0 };
  const mirrorSpeedUniform = { value: 0 };
  const mirrorNightUniform = { value: 0 };
  const mirrorShakeUniform = { value: 0 };
  const mirrorAlertUniform = { value: new THREE.Vector2(0, 0) };
  const _mirrorTaggedRoots = new WeakSet();
  let _lastMirrorSceneKids = -1;
  const rearAim = new THREE.Vector3();
  const savedSkyPos = new THREE.Vector3();
  const lastMirrorPosition = new THREE.Vector3();
  const lastMirrorRotation = new THREE.Quaternion();
  const _savedMirrorViewport = new THREE.Vector4();
  const _savedMirrorScissor = new THREE.Vector4();
  const _hiddenMirrorChildren = [];
  const mirrorBroken = [false, false]; // [0] = right (-X), [1] = left (+X)
  group.userData.mirrorTexture = null;
  group.userData.virtualMirrorTexture = null;
  group.userData.mirrorStereoLayout = {
    width: 512,
    height: 128,
    rightU: [0.005, 0.495],
    leftU: [0.505, 0.995],
    flipX: true,
  };
  group.userData.setMirrorBroken = (side, broken) => {
    let idx = 0;
    if (typeof side === "number") {
      idx = side > 0 ? 1 : 0;
    } else {
      const s = String(side || "").toLowerCase();
      idx = (s === "left" || s === "l" || s === "mirror_l" || s === "fl") ? 1 : 0;
    }
    const isBroken = !!broken;
    mirrorBroken[idx] = isBroken;
    const face = mirrorFaces[idx];
    if (face) {
      face.visible = !isBroken;
      if (isBroken) face.material = mirrorGlass;
    }
    syncMirrorBsmTransforms();
  };
  group.userData.restoreContext = () => {
    if (mirrorFaces.length) {
      for (const face of mirrorFaces) face.material = mirrorGlass;
    }
    rearTarget?.dispose();
    virtualTarget?.dispose();
    mirrorFeed?.dispose();
    rearTarget = null;
    rearView = null;
    virtualTarget = null;
    virtualCam = null;
    mirrorFeed = null;
    group.userData.mirrorTexture = null;
    group.userData.virtualMirrorTexture = null;
    lastRearEnv = undefined;
    lastVirtualEnv = undefined;
    nextRearMirror = 0;
    nextVirtualMirror = 0;
    mirrorBothPainted = false;
    mirrorDeferred = 0;
    lastDeferredAt = -Infinity;
  };
  function renderMirrors(renderer, scene, now, cockpit, forceVirtual = false) {
    if (isRival) return;
    const wantVirtual = forceVirtual === true;
    const wantRear = Boolean(cockpit) && !(mirrorBroken[0] && mirrorBroken[1]);
    if (!wantRear && !wantVirtual) {
      if (!cockpit) {
        for (let i = 0; i < mirrorFaces.length; i++) {
          if (mirrorFaces[i].material !== mirrorGlass) mirrorFaces[i].material = mirrorGlass;
        }
      }
      return;
    }
    const live = renderer && scene && renderer.domElement.width >= 820 &&
      renderer.domElement.width >= renderer.domElement.height * 1.16;
    if (!live) {
      for (let i = 0; i < mirrorFaces.length; i++) {
        if (mirrorFaces[i].material !== mirrorGlass) mirrorFaces[i].material = mirrorGlass;
      }
      return;
    }
    if (!cockpit) {
      for (let i = 0; i < mirrorFaces.length; i++) {
        if (mirrorFaces[i].material !== mirrorGlass) mirrorFaces[i].material = mirrorGlass;
      }
    }
    const useHalfFloat = !!(renderer.capabilities?.isWebGL2 &&
      (renderer.extensions?.has?.("EXT_color_buffer_half_float") ||
       renderer.extensions?.has?.("EXT_color_buffer_float")));
    let allocRear = false;
    if (wantRear && !rearView) {
      allocRear = true;
      rearTarget = new THREE.WebGLRenderTarget(512, 128, {
        type: useHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
        colorSpace: THREE.LinearSRGBColorSpace,
        depthBuffer: true,
        stencilBuffer: false,
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        anisotropy: 4,
      });
      group.userData.mirrorTexture = rearTarget.texture;
      rearView = new THREE.PerspectiveCamera(36, 512 / 128, 0.15, 2000);
      mirrorFeed = new THREE.MeshBasicMaterial({ color: 0xd4dae2, map: rearTarget.texture });
      mirrorFeed.customProgramCacheKey = () => "apex_mirror_feed_2026_v4";
      mirrorFeed.onBeforeCompile = (shader) => {
        shader.uniforms.uMirrorWet = mirrorWetUniform;
        shader.uniforms.uTime = mirrorTimeUniform;
        shader.uniforms.uSpeed = mirrorSpeedUniform;
        shader.uniforms.uMirrorNight = mirrorNightUniform;
        shader.uniforms.uMirrorShake = mirrorShakeUniform;
        shader.uniforms.uMirrorAlert = mirrorAlertUniform;
        shader.uniforms.uHeadlightInt = WORLD_ATMO.uHeadlightInt;
        shader.vertexShader =
          "attribute vec2 aMirrorUv;\nvarying vec2 vMirrorLocal;\nvarying vec3 vMirrorViewN;\nvarying vec3 vMirrorViewDir;\n" +
          shader.vertexShader.replace(
            "#include <project_vertex>",
            `#include <project_vertex>
            vMirrorLocal = aMirrorUv;
            vMirrorViewN = normalize(normalMatrix * normal);
            vMirrorViewDir = -mvPosition.xyz;`,
          );
        shader.fragmentShader =
          "uniform float uMirrorWet;\nuniform float uTime;\nuniform float uSpeed;\nuniform float uMirrorNight;\nuniform float uMirrorShake;\nuniform vec2 uMirrorAlert;\nuniform float uHeadlightInt;\nvarying vec2 vMirrorLocal;\nvarying vec3 vMirrorViewN;\nvarying vec3 vMirrorViewDir;\n" +
          shader.fragmentShader.replace(
            "#include <map_fragment>",
            `#ifdef USE_MAP
              // Stereo scissor half isolation: right mirror (-1) in [0.004, 0.496], left mirror (+1) in [0.504, 0.996]
              float mSide = vMapUv.x >= 0.5 ? 1.0 : -1.0;
              float mHalfMin = mSide > 0.0 ? 0.504 : 0.004;
              float mHalfMax = mSide > 0.0 ? 0.996 : 0.496;
              // Subtle automotive convex wide-angle outward stereo warp toward outer blind-spot edge
              float mOuter = clamp(mSide * vMirrorLocal.x, 0.0, 1.0);
              vec2 mUv = vec2(
                clamp(vMapUv.x - mSide * (mOuter * mOuter * 0.018), mHalfMin, mHalfMax),
                clamp(vMapUv.y + vMirrorLocal.y * (mOuter * 0.014), 0.004, 0.996)
              );
              // Subtle high-speed aero & kerb mirror housing micro-buzz (clamped cleanly inside mirror half)
              if (uMirrorShake > 0.0001) {
                vec2 mBuzz = vec2(
                  sin(uTime * 118.0 + mSide * 2.1) + 0.45 * cos(uTime * 187.0),
                  cos(uTime * 141.0 - mSide * 1.7)
                ) * uMirrorShake;
                mUv = vec2(clamp(mUv.x + mBuzz.x, mHalfMin, mHalfMax), clamp(mUv.y + mBuzz.y, 0.004, 0.996));
              }
              float mRing = 0.0;
              float mSpec = 0.0;
              if (uMirrorWet > 0.25) {
                float wAmt = smoothstep(0.25, 0.90, uMirrorWet);
                float spdF = smoothstep(3.0, 55.0, uSpeed);
                // Animated primary vortex-creeping beads + fine mist micro-droplets
                vec2 flowDir = vec2(mSide * (0.06 + spdF * 0.52), -0.14 + spdF * 0.38);
                vec2 dg = vMirrorLocal * vec2(7.5, 3.2) - flowDir * uTime;
                vec2 cell = floor(dg);
                vec2 f = fract(dg) - 0.5;
                float h = fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);
                if (h > 0.44) {
                  float phase = fract(h * 13.7 + uTime * (0.18 + spdF * 0.55));
                  vec2 j = (vec2(fract(h * 19.3), fract(h * 43.7)) - 0.5) * 0.30 + vec2(0.0, sin(phase * 6.2831) * 0.04);
                  vec2 d = f - j;
                  float rad = 0.11 + fract(h * 71.3) * 0.11;
                  float dist = length(d);
                  if (dist < rad) {
                    float dome = 1.0 - smoothstep(rad * 0.2, rad, dist);
                    mUv = vec2(
                      clamp(mUv.x - d.x * (0.036 * dome * wAmt), mHalfMin, mHalfMax),
                      clamp(mUv.y - d.y * (0.036 * dome * wAmt), 0.004, 0.996)
                    );
                    mRing = smoothstep(rad * 0.70, rad, dist) * 0.20 * wAmt;
                    mSpec = max(mSpec, (1.0 - smoothstep(0.0, rad * 0.55, length(d - vec2(-rad * 0.26, rad * 0.28)))) * 0.24 * wAmt);
                  }
                }
                // Secondary smaller aerodynamic bead layer for tactile wet glass depth
                vec2 dg2 = vMirrorLocal * vec2(14.0, 6.2) - flowDir * (uTime * 1.45) + vec2(3.7, 1.9);
                vec2 cell2 = floor(dg2);
                vec2 f2 = fract(dg2) - 0.5;
                float h2 = fract(sin(dot(cell2, vec2(269.5, 183.3))) * 43758.5453);
                if (h2 > 0.56) {
                  vec2 j2 = (vec2(fract(h2 * 31.1), fract(h2 * 67.3)) - 0.5) * 0.34;
                  vec2 d2 = f2 - j2;
                  float rad2 = 0.09 + fract(h2 * 53.7) * 0.09;
                  float dist2 = length(d2);
                  if (dist2 < rad2) {
                    float dome2 = 1.0 - smoothstep(rad2 * 0.2, rad2, dist2);
                    mUv = vec2(
                      clamp(mUv.x - d2.x * (0.022 * dome2 * wAmt), mHalfMin, mHalfMax),
                      clamp(mUv.y - d2.y * (0.022 * dome2 * wAmt), 0.004, 0.996)
                    );
                    mSpec = max(mSpec, (1.0 - smoothstep(0.0, rad2 * 0.5, length(d2 - vec2(-rad2 * 0.24, rad2 * 0.26)))) * 0.16 * wAmt);
                  }
                }
              }
              vec4 sampledDiffuseColor = texture2D(map, mUv);
              if (mRing > 0.0) sampledDiffuseColor.rgb *= 1.0 - mRing;
              // Electrochromic sapphire night headlight auto-dimming (compresses following high-beam glare!)
              float mNight = clamp(max(uMirrorNight, uHeadlightInt), 0.0, 1.0);
              float mLum = dot(sampledDiffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
              float mDazzle = smoothstep(0.55, 2.20, mLum) * mNight;
              vec3 mElectroTint = mix(vec3(0.96, 0.99, 1.03), vec3(0.62, 0.78, 1.04), mDazzle * 0.70 + mNight * 0.18);
              sampledDiffuseColor.rgb /= (1.0 + max(0.0, mLum - 0.75) * mNight * 0.75);
              float mR2 = dot(vMirrorLocal, vMirrorLocal);
              float mVig = 1.0 - smoothstep(0.45, 1.35, mR2) * 0.34;
              // Curved optical-glass Fresnel reflection + precision chamfered mirror bezel glint
              vec3 mCurvedN = normalize(vMirrorViewN + vec3(vMirrorLocal.x * 0.14, vMirrorLocal.y * 0.12, 0.0));
              float mNdv = clamp(abs(dot(mCurvedN, normalize(vMirrorViewDir))), 0.0, 1.0);
              float mFres = pow(max(0.0, 1.0 - mNdv), 2.8);
              vec2 mAbs = abs(vMirrorLocal);
              vec2 mSq = mAbs * mAbs;
              float mEllip = sqrt(sqrt(max(mSq.x * mSq.x + mSq.y * mSq.y, 1e-6)));
              float mBezelRim = smoothstep(0.84, 0.935, mEllip) * (1.0 - smoothstep(0.955, 1.02, mEllip));
              float mBezelDark = smoothstep(0.93, 1.01, mEllip);
              float mSkyCatch = 0.42 + 0.58 * smoothstep(-0.40, 0.85, vMirrorLocal.y - mSide * vMirrorLocal.x * 0.20);
              float mBezelGlint = mBezelRim * mSkyCatch * (0.36 + 0.64 * mFres) * (1.0 - mNight * 0.55);
              sampledDiffuseColor.rgb *= mElectroTint * mVig * (1.0 - mBezelDark * 0.42);
              sampledDiffuseColor.rgb += vec3(0.14, 0.18, 0.24) * (mFres * (0.48 + 0.26 * uMirrorWet))
                + vec3(0.42, 0.50, 0.60) * mBezelGlint
                + vec3(0.85, 0.92, 1.0) * mSpec;
              // Subtle inboard bezel LED proximity alert reflection onto inboard mirror edge
              float mProx = mSide > 0.0 ? uMirrorAlert.y : uMirrorAlert.x;
              if (mProx > 0.05) {
                float mInLip = smoothstep(0.60, 1.0, -mSide * vMirrorLocal.x) * (1.0 - smoothstep(0.55, 1.05, abs(vMirrorLocal.y)));
                vec3 mAlertCol = mProx > 0.55
                  ? vec3(1.15, 0.08, 0.05) * (0.55 + 0.45 * step(-0.2, sin(uTime * 32.0)))
                  : vec3(0.95, 0.58, 0.06);
                sampledDiffuseColor.rgb += mAlertCol * (mInLip * (0.28 + 0.42 * mProx));
              }
              diffuseColor *= sampledDiffuseColor;
            #endif`,
          );
      };
    }
    let allocVirtual = false;
    if (wantVirtual && !virtualTarget) {
      allocVirtual = true;
      virtualTarget = new THREE.WebGLRenderTarget(512, 128, {
        type: useHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
        colorSpace: THREE.LinearSRGBColorSpace,
        depthBuffer: true,
        stencilBuffer: false,
        generateMipmaps: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      });
      virtualCam = new THREE.PerspectiveCamera(30, 4.0, 0.15, 2000);
      group.userData.virtualMirrorTexture = virtualTarget.texture;
    }
    let enteringRear = false;
    if (wantRear && mirrorFeed) {
      for (let i = 0; i < mirrorFaces.length; i++) {
        if (!mirrorBroken[i] && mirrorFaces[i].material !== mirrorFeed) {
          enteringRear = true;
          break;
        }
      }
    }
    const rearEnvChanged = wantRear && scene.environment !== lastRearEnv;
    const virtEnvChanged = wantVirtual && scene.environment !== lastVirtualEnv;
    const urgentInit = allocRear || allocVirtual || enteringRear || (wantRear && !mirrorBothPainted) || rearEnvChanged || virtEnvChanged;
    if (now === lastDeferredAt && !urgentInit) return;
    const delta = now - previousTime;
    const seek = delta < 0 || (delta === 0 &&
      (!lastMirrorPosition.equals(group.position) || !lastMirrorRotation.equals(group.quaternion)));
    const doRear = wantRear && (allocRear || enteringRear || seek || rearEnvChanged || now >= nextRearMirror);
    const doVirtual = wantVirtual && (allocVirtual || seek || virtEnvChanged || now >= nextVirtualMirror);
    if (!doRear && !doVirtual) {
      if (delta > 0 && delta < .12) cadence += .08 * (delta - cadence);
      previousTime = now;
      return;
    }
    // Frame-phase stagger: avoid running Wing Mirror pass on the exact same frame as PaintProbe.stepLive,
    // capped strictly at 1 consecutive deferred tick so mirrors NEVER starve even at <= 35 FPS!
    const urgentMirror = urgentInit || seek;
    if (!urgentMirror && scene.userData?._probeSteppedAt === now && mirrorDeferred < 1) {
      mirrorDeferred++;
      lastDeferredAt = now;
      return;
    }
    if (delta > 0 && delta < .12) cadence += .08 * (delta - cadence);
    previousTime = now;
    if (seek) {
      nextRearMirror = 0;
      nextVirtualMirror = 0;
    }
    mirrorDeferred = 0;
    lastDeferredAt = -Infinity;
    if (enteringRear && wantRear && mirrorFeed) {
      for (let i = 0; i < mirrorFaces.length; i++) {
        if (!mirrorBroken[i]) mirrorFaces[i].material = mirrorFeed;
      }
    }
    lastMirrorPosition.copy(group.position);
    lastMirrorRotation.copy(group.quaternion);
    // Alternating single-half stereo updates halve per-tick mirror work (~25-30 Hz per glass at 60 FPS;
    // steps smoothly to 1/20 under extreme CPU load < 40 FPS to prevent CPU spiral!).
    const stepCadence = cadence > 0.025 ? 1 / 20 : 0.016;
    if (doRear) {
      lastRearEnv = scene.environment;
      nextRearMirror = now + stepCadence;
    }
    if (doVirtual) {
      lastVirtualEnv = scene.environment;
      nextVirtualMirror = now + stepCadence;
    }
    if (scene.userData?.probeLayerReady) {
      // Ensure rival cars & detached wheels stay tagged on REFLECT_CAR_LAYER in both dry & wet sessions!
      const kids = scene.children;
      if (kids && kids.length !== _lastMirrorSceneKids) {
        _lastMirrorSceneKids = kids.length;
        for (let i = 0; i < kids.length; i++) {
          const ch = kids[i];
          if (!ch || ch === group || ch.isLight || ch.isSprite || _mirrorTaggedRoots.has(ch)) continue;
          const ud = ch.userData;
          if (!ud || ud.updateSurface || ud.updateAmbience || ud.skipReflection) continue;
          if (ud.bodyMeshes || ud.updateTelemetry || ud.setHeadlights || ud.setBrakeGlow || ud.flex || ud.isAICar) {
            _mirrorTaggedRoots.add(ch);
            ch.traverse((obj) => {
              if (obj.userData?.skipReflection || obj.isSprite) return;
              obj.layers.enable(REFLECT_CAR_LAYER);
            });
          }
        }
      }
      if (doRear && rearView) {
        rearView.layers.set(REFLECT_PROBE_LAYER);
        rearView.layers.enable(REFLECT_CAR_LAYER);
      }
      if (doVirtual && virtualCam) {
        virtualCam.layers.set(REFLECT_PROBE_LAYER);
        virtualCam.layers.enable(REFLECT_CAR_LAYER);
      }
    } else {
      if (doRear && rearView) rearView.layers.set(0);
      if (doVirtual && virtualCam) virtualCam.layers.set(0);
    }
    const old = renderer.getRenderTarget();
    const auto = renderer.shadowMap.autoUpdate;
    const pending = renderer.shadowMap.needsUpdate;
    const prevToneMapping = renderer.toneMapping;
    const prevAutoClear = renderer.autoClear;
    const canScissor = typeof renderer.setViewport === "function"
      && typeof renderer.setScissor === "function"
      && typeof renderer.setScissorTest === "function";
    const prevScissorTest = canScissor && typeof renderer.getScissorTest === "function"
      ? renderer.getScissorTest()
      : false;
    const hasSavedViewport = canScissor && typeof renderer.getViewport === "function";
    const hasSavedScissor = canScissor && typeof renderer.getScissor === "function";
    if (hasSavedViewport) renderer.getViewport(_savedMirrorViewport);
    if (hasSavedScissor) renderer.getScissor(_savedMirrorScissor);
    _hiddenMirrorChildren.length = 0;
    const sky = scene.userData?.apexSky || null;
    const prevMirrorPass = scene.userData?.apexMirrorPass;
    const prevFastShadow = WORLD_ATMO?.uFastShadow ? WORLD_ATMO.uFastShadow.value : 0.0;
    if (sky) savedSkyPos.copy(sky.position);
    let hasAttachedLights = false;
    for (let i = 0; i < group.children.length; i++) {
      const ch = group.children[i];
      if (ch.isLight || ch.userData?.isLightTarget) {
        hasAttachedLights = true;
        break;
      }
    }
    try {
      // When headlights/lights are attached to the car, keep group.visible = true and hide ONLY
      // non-light visual meshes so (NUM_POINT_LIGHTS, NUM_SPOT_LIGHTS) stays invariant — ZERO shader recompiles!
      if (hasAttachedLights) {
        for (let i = 0; i < group.children.length; i++) {
          const ch = group.children[i];
          if (ch.visible && !ch.isLight && !ch.userData?.isLightTarget) {
            ch.visible = false;
            _hiddenMirrorChildren.push(ch);
          }
        }
      } else {
        group.visible = false;
      }
      // Hide player's own wheel holders (tagged userData.isPlayerWheel = true) during the mirror pass
      // so rear tires never occlude the wide-angle rearview feed while rival AI wheels remain visible!
      const sKids = scene.children;
      if (sKids) {
        for (let i = 0; i < sKids.length; i++) {
          const ch = sKids[i];
          if (ch && ch.visible && ch.userData?.isPlayerWheel) {
            ch.visible = false;
            _hiddenMirrorChildren.push(ch);
          }
        }
      }
      if (scene.userData) scene.userData.apexMirrorPass = true;
      if (WORLD_ATMO?.uFastShadow) WORLD_ATMO.uFastShadow.value = 1.0;
      scene.userData?.setFastSky?.(true);
      if ("toneMapping" in renderer) renderer.toneMapping = THREE.NoToneMapping;
      renderer.autoClear = true;
      renderer.shadowMap.autoUpdate = renderer.shadowMap.needsUpdate = false;
      const dpr = typeof renderer.getPixelRatio === "function" ? (renderer.getPixelRatio() || 1) : 1;
      const invDpr = 1 / dpr;

      if (doRear) {
        rearView.up.set(0, 1, 0).applyQuaternion(group.quaternion);
        if (canScissor) {
          // True Dual-Scissor Stereo Wing Mirrors on a single 512x128 RT (256x128 per glass, ~1.5x supersampled):
          //   - Right half of car (-X, mirrorFaces[0] u in [0.005, 0.495]) -> viewport (0, 0, 256, 128), aft-outward -11° right
          //   - Left  half of car (+X, mirrorFaces[1] u in [0.505, 0.995]) -> viewport (256, 0, 256, 128), aft-outward +11° left
          // Paint BOTH halves on first frame / view enter / seek; alternate 1 half per tick during continuous driving (50% fewer mirror draws!).
          if (rearView.aspect !== 2.0 || rearView.fov !== 34) {
            rearView.aspect = 2.0;
            rearView.fov = 34;
            rearView.updateProjectionMatrix();
          }
          const paintBoth = allocRear || enteringRear || seek || !mirrorBothPainted || rearEnvChanged;
          const paintRight = !mirrorBroken[0] && (paintBoth || mirrorBroken[1] || mirrorHalfToggle === 0);
          const paintLeft = !mirrorBroken[1] && (paintBoth || mirrorBroken[0] || mirrorHalfToggle === 1);
          mirrorHalfToggle ^= 1;
          if (paintBoth) mirrorBothPainted = true;

          if (paintRight) {
            // Pass 0: Right mirror housing (-X) -> RT left half (0, 0, 256, 128)
            rearView.position.set(-0.62, 0.72, -0.35).applyQuaternion(group.quaternion).add(group.position);
            rearAim.set(-0.62 - MIRROR_AIM_DX, 0.56, -0.35 - MIRROR_AIM_DZ).applyQuaternion(group.quaternion).add(group.position);
            rearView.lookAt(rearAim);
            if (sky) sky.position.copy(rearView.position);
            rearTarget.viewport.set(0, 0, 256, 128);
            rearTarget.scissor.set(0, 0, 256, 128);
            rearTarget.scissorTest = true;
            renderer.setRenderTarget(rearTarget);
            renderer.setViewport(0, 0, 256 * invDpr, 128 * invDpr);
            renderer.setScissor(0, 0, 256 * invDpr, 128 * invDpr);
            renderer.setScissorTest(true);
            renderer.render(scene, rearView);
          }

          if (paintLeft) {
            // Pass 1: Left mirror housing (+X) -> RT right half (256, 0, 256, 128)
            rearView.position.set(0.62, 0.72, -0.35).applyQuaternion(group.quaternion).add(group.position);
            rearAim.set(0.62 + MIRROR_AIM_DX, 0.56, -0.35 - MIRROR_AIM_DZ).applyQuaternion(group.quaternion).add(group.position);
            rearView.lookAt(rearAim);
            if (sky) sky.position.copy(rearView.position);
            rearTarget.viewport.set(256, 0, 256, 128);
            rearTarget.scissor.set(256, 0, 256, 128);
            rearTarget.scissorTest = true;
            renderer.setRenderTarget(rearTarget);
            renderer.setViewport(256 * invDpr, 0, 256 * invDpr, 128 * invDpr);
            renderer.setScissor(256 * invDpr, 0, 256 * invDpr, 128 * invDpr);
            renderer.setScissorTest(true);
            renderer.render(scene, rearView);
          }
        } else {
          // Fallback single-pass wide-angle render for mocked/headless renderers without setScissor
          if (rearView.aspect !== 4.0 || rearView.fov !== 36) {
            rearView.aspect = 4.0;
            rearView.fov = 36;
            rearView.updateProjectionMatrix();
          }
          rearView.position.set(0, 0.78, -0.95).applyQuaternion(group.quaternion).add(group.position);
          rearAim.set(0, 0.56, -18).applyQuaternion(group.quaternion).add(group.position);
          rearView.lookAt(rearAim);
          if (sky) sky.position.copy(rearView.position);
          renderer.setRenderTarget(rearTarget);
          renderer.render(scene, rearView);
        }
      }

      if (doVirtual) {
        // Dedicated 100% seamless centered rear panoramic pass for Virtual Center Mirror (0 ms when OFF!)
        virtualCam.up.set(0, 1, 0).applyQuaternion(group.quaternion);
        virtualCam.position.set(0, 0.94, -0.58).applyQuaternion(group.quaternion).add(group.position);
        rearAim.set(0, 0.62, -40).applyQuaternion(group.quaternion).add(group.position);
        virtualCam.lookAt(rearAim);
        if (sky) sky.position.copy(virtualCam.position);
        virtualTarget.viewport.set(0, 0, 512, 128);
        virtualTarget.scissor.set(0, 0, 512, 128);
        virtualTarget.scissorTest = false;
        renderer.setRenderTarget(virtualTarget);
        if (canScissor) {
          renderer.setScissorTest(false);
          renderer.setViewport(0, 0, 512 * invDpr, 128 * invDpr);
        }
        renderer.render(scene, virtualCam);
      }
    } finally {
      if (WORLD_ATMO?.uFastShadow) WORLD_ATMO.uFastShadow.value = prevFastShadow;
      if (rearTarget) {
        rearTarget.viewport.set(0, 0, 512, 128);
        rearTarget.scissor.set(0, 0, 512, 128);
        rearTarget.scissorTest = false;
      }
      if (virtualTarget) {
        virtualTarget.viewport.set(0, 0, 512, 128);
        virtualTarget.scissor.set(0, 0, 512, 128);
        virtualTarget.scissorTest = false;
      }
      if (canScissor) {
        renderer.setScissorTest(prevScissorTest);
        if (hasSavedScissor) renderer.setScissor(_savedMirrorScissor);
        if (hasSavedViewport) renderer.setViewport(_savedMirrorViewport);
      }
      scene.userData?.setFastSky?.(false);
      if (scene.userData) scene.userData.apexMirrorPass = prevMirrorPass;
      if (sky) sky.position.copy(savedSkyPos);
      if ("toneMapping" in renderer) renderer.toneMapping = prevToneMapping;
      renderer.autoClear = prevAutoClear;
      renderer.setRenderTarget(old);
      renderer.shadowMap.autoUpdate = auto;
      renderer.shadowMap.needsUpdate = pending;
      for (let i = 0; i < _hiddenMirrorChildren.length; i++) _hiddenMirrorChildren[i].visible = true;
      if (!hasAttachedLights) {
        group.visible = true;
      }
      _hiddenMirrorChildren.length = 0;
    }
  }
  group.userData.renderMirrors = renderMirrors;

  // =========================================================================
  // CRUMPLE SOFT-BODY BAKE & BOOT-TIME DETACHABLE PART PARTITIONING
  // (MUST HAPPEN BEFORE DYNAMIC SUB-GROUPS!)
  // Guarantees every mesh in `bodyMeshes` owns a unique geometry baked in group space.
  // =========================================================================
  if (deformable || !translucent) batchRigidParts(group, deformable);

  // --- 0. Articulated Active Rear-Wing DRS Flap (pivots cleanly at top-rear hinge!)
  //        + CNC titanium hydraulic DRS actuator linkage rod, pod gland collar & flap clevis fork
  const DRS_POD_X = 0;
  const DRS_POD_Y = 0.762;
  const DRS_POD_Z = -1.948;
  const DRS_CLEVIS_LOCAL_Y = -0.110;
  const DRS_CLEVIS_LOCAL_Z = 0.095;
  const drsFlapPivot = new THREE.Group();
  drsFlapPivot.name = "AR-01 / DRS flap";
  drsFlapPivot.position.set(0, DRS_HINGE_Y, DRS_HINGE_Z);
  for (let i = 0; i < drsFlapParts.length; i++) {
    const p = drsFlapParts[i];
    const m = new THREE.Mesh(p.geo, p.mat);
    m.name = "AR-01 / DRS " + p.key;
    if (p.hiddenForLivery) m.visible = false;
    drsFlapPivot.add(m);
  }
  let drsActuatorRod = null;
  let drsPodCollar = null;
  if (!skipInterior) {
    // Twin-ear titanium clevis fork mounted flush on flap spine + transverse clevis pin + endplate hinge pins
    const clevisGeo = buildMergedGeometry([
      new THREE.BoxGeometry(0.0045, 0.018, 0.020).translate(-0.0085, DRS_CLEVIS_LOCAL_Y, DRS_CLEVIS_LOCAL_Z),
      new THREE.BoxGeometry(0.0045, 0.018, 0.020).translate(0.0085, DRS_CLEVIS_LOCAL_Y, DRS_CLEVIS_LOCAL_Z),
      new THREE.CylinderGeometry(0.0034, 0.0034, 0.024, 10).rotateZ(Math.PI / 2).translate(0, DRS_CLEVIS_LOCAL_Y, DRS_CLEVIS_LOCAL_Z),
      new THREE.CylinderGeometry(0.0042, 0.0042, 0.016, 10).rotateZ(Math.PI / 2).translate(-0.578, 0, 0),
      new THREE.CylinderGeometry(0.0042, 0.0042, 0.016, 10).rotateZ(Math.PI / 2).translate(0.578, 0, 0),
    ]);
    const drsFlapClevis = new THREE.Mesh(clevisGeo, titaniumMat);
    drsFlapClevis.name = "AR-01 / DRS flap clevis";
    drsFlapPivot.add(drsFlapClevis);

    // Hydraulic DRS pod exit gland collar anchored on RW_DRS_Pod + articulating pushrod (oriented live in updateTelemetry)
    const podCollarGeo = buildMergedGeometry([
      new THREE.CylinderGeometry(0.010, 0.012, 0.022, 12).rotateX(Math.PI / 2 + 0.42),
      new THREE.TorusGeometry(0.0095, 0.0022, 8, 16).rotateX(0.42).translate(0, 0.004, -0.009),
    ]);
    drsPodCollar = new THREE.Mesh(podCollarGeo, titaniumMat);
    drsPodCollar.position.set(DRS_POD_X, DRS_POD_Y, DRS_POD_Z);
    drsPodCollar.name = "AR-01 / DRS pod collar";

    const rodGeo = new THREE.CylinderGeometry(0.0046, 0.0046, 1.0, 10);
    rodGeo.rotateX(Math.PI / 2);
    drsActuatorRod = new THREE.Mesh(rodGeo, titaniumMat);
    drsActuatorRod.name = "AR-01 / DRS actuator rod";
  }
  group.userData.drsFlap = drsFlapPivot;

  let internalGroupRef = null;
  if (deformable) {
    // Partition the player car at boot into 10 cleanly detachable motorsport sub-assemblies
    // while keeping zero gaps, zero missing triangles, identical normals & compact draw calls.
    const PART_NAMES = [
      "front_wing_L", "front_wing_R", "nose_cone", "rear_wing",
      "sidepod_L", "sidepod_R", "mirror_L", "mirror_R",
      "engine_cover", "diffuser",
    ];
    const detachableParts = {};
    const partBuckets = {};
    for (let i = 0; i < PART_NAMES.length; i++) {
      const pname = PART_NAMES[i];
      const pg = new THREE.Group();
      pg.name = "AR-01 / detachable " + pname;
      pg.userData.partName = pname;
      pg.userData.pivot = new THREE.Vector3();
      pg.userData.bodyMeshes = [];
      pg.userData.attached = true;
      group.add(pg);
      detachableParts[pname] = pg;
      partBuckets[pname] = [];
    }

    const rearAeroNames = new Set([
      "AR-01 / scarlet", "AR-01 / carbon", "AR-01 / ceramic", "AR-01 / rw endplate",
      "AR-01 / brake", "AR-01 / rain", "AR-01 / titanium",
    ]);
    const partSpecs = [
      ["mirror_L", [
        { minX: 0.395, maxX: Infinity, minY: 0.405, maxY: Infinity, minZ: 0.44, maxZ: 0.78 },
      ]],
      ["mirror_R", [
        { minX: -Infinity, maxX: -0.395, minY: 0.405, maxY: Infinity, minZ: 0.44, maxZ: 0.78 },
      ]],
      ["front_wing_L", [
        { minX: 0.28, maxX: Infinity, minY: -Infinity, maxY: Infinity, minZ: 1.50, maxZ: Infinity },
        { minX: 0.17, maxX: 0.28, minY: -Infinity, maxY: 0.065, minZ: 1.72, maxZ: Infinity },
      ]],
      ["front_wing_R", [
        { minX: -Infinity, maxX: -0.28, minY: -Infinity, maxY: Infinity, minZ: 1.50, maxZ: Infinity },
        { minX: -0.28, maxX: -0.17, minY: -Infinity, maxY: 0.065, minZ: 1.72, maxZ: Infinity },
      ]],
      ["nose_cone", [
        { minX: -Infinity, maxX: Infinity, minY: -Infinity, maxY: Infinity, minZ: 1.50, maxZ: Infinity },
      ]],
      ["sidepod_L", [
        { minX: 0.395, maxX: Infinity, minY: -0.12, maxY: 0.43, minZ: -1.20, maxZ: 0.72 },
      ]],
      ["sidepod_R", [
        { minX: -Infinity, maxX: -0.395, minY: -0.12, maxY: 0.43, minZ: -1.20, maxZ: 0.72 },
      ]],
      ["diffuser", [
        { minX: -Infinity, maxX: Infinity, minY: -Infinity, maxY: 0.12, minZ: -Infinity, maxZ: -1.58 },
      ]],
      ["engine_cover", [
        { minX: -0.36, maxX: 0.36, minY: 0.38, maxY: Infinity, minZ: -1.85, maxZ: -0.35 },
      ]],
    ];

    const initialMeshes = group.children.filter((part) => part.isMesh);
    const chassisMeshes = [];
    const rearWingGroup = detachableParts.rear_wing;
    const rwBox = new THREE.Box3();
    const tmpBox = new THREE.Box3();

    for (let mi = 0; mi < initialMeshes.length; mi++) {
      const m = initialMeshes[mi];
      if (rearAeroNames.has(m.name)) {
        m.userData.partName = "rear_wing";
        rearWingGroup.add(m);
        rearWingGroup.userData.bodyMeshes.push(m);
        m.geometry.computeBoundingBox();
        if (m.geometry.boundingBox) rwBox.union(m.geometry.boundingBox);
        continue;
      }
      if (m.name === "AR-01 / left mirror") {
        m.userData.partName = "mirror_L";
        detachableParts.mirror_L.add(m);
        detachableParts.mirror_L.userData.bodyMeshes.push(m);
        continue;
      }
      if (m.name === "AR-01 / right mirror") {
        m.userData.partName = "mirror_R";
        detachableParts.mirror_R.add(m);
        detachableParts.mirror_R.userData.bodyMeshes.push(m);
        continue;
      }
      // Keep the FIA safety Halo bow & center post permanently bolted to the survival cell
      if (m.name === "AR-01 / halo post" || m.material === haloCarbonMat) {
        chassisMeshes.push(m);
        continue;
      }

      let curGeo = m.geometry;
      for (let pi = 0; pi < partSpecs.length; pi++) {
        if (!curGeo) break;
        const [pname, boxes] = partSpecs[pi];
        const split = partitionGeometryByBoxes(curGeo, boxes);
        curGeo = split.kept;
        if (split.extracted) {
          partBuckets[pname].push({ geo: split.extracted, mat: m.material });
        }
      }
      if (curGeo) {
        m.geometry = curGeo;
        chassisMeshes.push(m);
      } else {
        group.remove(m);
      }
    }

    // Group active DRS flap + actuator linkage inside rear_wing so detaching rear_wing takes the full mechanism with it
    rearWingGroup.add(drsFlapPivot);
    if (drsPodCollar) rearWingGroup.add(drsPodCollar);
    if (drsActuatorRod) rearWingGroup.add(drsActuatorRod);
    if (!rwBox.isEmpty()) rwBox.getCenter(rearWingGroup.userData.pivot);
    else rearWingGroup.userData.pivot.set(0, 0.58, -1.96);

    // Finalize the 9 partitioned detachable groups (1 compact merged multi-material mesh each)
    const allBodyMeshes = [...chassisMeshes, ...rearWingGroup.userData.bodyMeshes];
    for (let pi = 0; pi < partSpecs.length; pi++) {
      const pname = partSpecs[pi][0];
      const pg = detachableParts[pname];
      const entries = partBuckets[pname];
      if (entries.length > 0) {
        const merged = buildMergedMultiMaterialGeometry(entries);
        const partMesh = new THREE.Mesh(merged.geometry, merged.material);
        partMesh.name = "AR-01 / part " + pname;
        partMesh.userData.partName = pname;
        partMesh.matrixAutoUpdate = false;
        pg.add(partMesh);
        pg.userData.bodyMeshes.push(partMesh);
        pg.userData.pivot.copy(merged.pivot);
      } else if (pg.userData.bodyMeshes.length > 0) {
        tmpBox.makeEmpty();
        for (let k = 0; k < pg.userData.bodyMeshes.length; k++) {
          const bm = pg.userData.bodyMeshes[k];
          bm.geometry.computeBoundingBox();
          if (bm.geometry.boundingBox) tmpBox.union(bm.geometry.boundingBox);
        }
        if (!tmpBox.isEmpty()) tmpBox.getCenter(pg.userData.pivot);
      }
      for (let k = 0; k < pg.userData.bodyMeshes.length; k++) {
        allBodyMeshes.push(pg.userData.bodyMeshes[k]);
      }
    }

    // Preallocate zeroed `aStrain` attribute on every deformable body mesh at boot
    for (let i = 0; i < allBodyMeshes.length; i++) {
      const g = allBodyMeshes[i].geometry;
      if (!g.attributes.aStrain && g.attributes.position) {
        const attr = new THREE.BufferAttribute(new Float32Array(g.attributes.position.count), 1);
        attr.setUsage(THREE.DynamicDrawUsage);
        g.setAttribute("aStrain", attr);
      }
    }

    // Pre-built internal 3K carbon monocoque & mechanical bay reveals nested 8-14 mm strictly
    // INSIDE outer bodywork (zero bleed-through when pristine, zero runtime allocs, prewarmed at boot).
    if (!skipInterior) {
      const internalGroup = new THREE.Group();
      internalGroup.name = "AR-01 / internal reveals";
      const intBulkheadGeos = [];
      const intCarbonGeos = [];
      const intRadiatorGeos = [];
      const intMetalGeos = [];
      const intExhaustGeos = [];
      const intCoolantGeos = [];

      // 1. Closed 3K Carbon Monocoque Side Tub Walls (seals cockpit sides 100% solid when sidepods detach!)
      for (const s of [-1, 1]) {
        const tubWall = buildLoftedSurface([
          { z: 0.84, cx: s * 0.264, cy: 0.140, rx: 0.020, ryTop: 0.195, ryBot: 0.185, nTop: 3.4, nBot: 3.6 },
          { z: 0.54, cx: s * 0.292, cy: 0.145, rx: 0.020, ryTop: 0.210, ryBot: 0.220, nTop: 3.4, nBot: 3.8 },
          { z: 0.36, cx: s * 0.330, cy: 0.145, rx: 0.024, ryTop: 0.222, ryBot: 0.228, nTop: 3.4, nBot: 4.0 },
          { z: 0.02, cx: s * 0.336, cy: 0.155, rx: 0.026, ryTop: 0.232, ryBot: 0.238, nTop: 3.4, nBot: 4.0 },
          { z: -0.30, cx: s * 0.280, cy: 0.152, rx: 0.022, ryTop: 0.225, ryBot: 0.230, nTop: 3.2, nBot: 3.8 },
          { z: -0.45, cx: s * 0.262, cy: 0.135, rx: 0.020, ryTop: 0.200, ryBot: 0.210, nTop: 3.2, nBot: 3.8 },
        ], 16, true);
        intBulkheadGeos.push(tubWall);

        // 2. Internal Sidepod Mechanical Bay: forward-raked brushed-aluminum louvered radiator core,
        // titanium end-tanks, grounded carbon floor cradle brackets, monocoque gussets, ECU junction box,
        // and matte/braided coolant hoses with compact anodized-red AN coupler collars ONLY at hose ends.
        // Forward rake (-0.26 rad) follows the real F1 high-shoulder inlet & low rear downwash ramp!
        const radCore = new THREE.BoxGeometry(0.140, 0.166, 0.42);
        radCore.rotateX(-0.26);
        radCore.rotateY(-s * 0.18);
        radCore.translate(s * 0.488, 0.088, -0.15);
        intRadiatorGeos.push(radCore);

        const topTank = new THREE.BoxGeometry(0.148, 0.024, 0.432);
        topTank.translate(0, 0.094, 0);
        topTank.rotateX(-0.26);
        topTank.rotateY(-s * 0.18);
        topTank.translate(s * 0.488, 0.088, -0.15);
        intMetalGeos.push(topTank);

        const botTank = new THREE.BoxGeometry(0.148, 0.024, 0.432);
        botTank.translate(0, -0.094, 0);
        botTank.rotateX(-0.26);
        botTank.rotateY(-s * 0.18);
        botTank.translate(s * 0.488, 0.088, -0.15);
        intMetalGeos.push(botTank);

        // Machined aluminum radiator front/rear end-frame header rails framing the louvered core
        for (const ez of [-0.212, 0.212]) {
          const endRail = new THREE.BoxGeometry(0.144, 0.174, 0.012);
          endRail.translate(0, 0, ez);
          endRail.rotateX(-0.26);
          endRail.rotateY(-s * 0.18);
          endRail.translate(s * 0.488, 0.088, -0.15);
          intMetalGeos.push(endRail);
        }

        // Grounded lower carbon floor-to-radiator cradle brackets extending from y = -0.10 cleanly up into botTank
        const rearCradle = new THREE.BoxGeometry(0.062, 0.072, 0.052);
        rearCradle.translate(s * 0.492, -0.064, -0.300); // y = -0.100 .. -0.028 (grounds to floor & embeds into botTank)
        intCarbonGeos.push(rearCradle);

        const midCradle = new THREE.BoxGeometry(0.058, 0.098, 0.048);
        midCradle.translate(s * 0.500, -0.047, -0.140); // y = -0.096 .. +0.002 (embeds cleanly into mid botTank)
        intCarbonGeos.push(midCradle);

        // Longitudinal lower carbon cradle spine tying rear & mid pedestals into a rigid floor subframe
        const cradleRail = new THREE.BoxGeometry(0.032, 0.016, 0.156);
        cradleRail.rotateX(-0.025);
        cradleRail.translate(s * 0.486, -0.091, -0.220);
        intCarbonGeos.push(cradleRail);

        // Forward angled carbon cradle stay sweeping from mid cradle up into the forward botTank lip
        const fwdStay = new THREE.BoxGeometry(0.032, 0.024, 0.215);
        fwdStay.rotateX(-0.62);
        fwdStay.rotateY(-s * 0.12);
        fwdStay.translate(s * 0.510, -0.022, -0.045);
        intCarbonGeos.push(fwdStay);

        // Inboard carbon monocoque mounting gussets tying the radiator core rigidly to the survival-cell tub
        const upperGusset = new THREE.BoxGeometry(0.102, 0.034, 0.046);
        upperGusset.translate(s * 0.390, 0.184, -0.020);
        intCarbonGeos.push(upperGusset);

        const lowerGusset = new THREE.BoxGeometry(0.106, 0.036, 0.052);
        lowerGusset.translate(s * 0.372, 0.042, -0.220);
        intCarbonGeos.push(lowerGusset);

        // Compact matte carbon FIA ECU / electronics junction box bolted cleanly to the monocoque flank
        const ecuBox = new THREE.BoxGeometry(0.036, 0.086, 0.148);
        ecuBox.translate(s * 0.366, 0.130, 0.170);
        intBulkheadGeos.push(ecuBox);

        // Brushed aluminum / titanium MIL-spec autosport connector header & 3 bayonet barrels on ECU box
        const ecuHeader = new THREE.BoxGeometry(0.014, 0.054, 0.096);
        ecuHeader.translate(s * 0.386, 0.130, 0.170);
        intMetalGeos.push(ecuHeader);
        for (const cz of [0.132, 0.170, 0.208]) {
          const pinPlug = new THREE.CylinderGeometry(0.0075, 0.0075, 0.016, 10);
          pinPlug.rotateZ(-s * Math.PI / 2);
          pinPlug.translate(s * 0.395, 0.130, cz);
          intMetalGeos.push(pinPlug);
        }

        // Twin cylindrical carbon FIA Side-Impact Structure (SIS) crash spars jutting laterally
        const sisLower = new THREE.CylinderGeometry(0.018, 0.024, 0.30, 12);
        sisLower.rotateZ(-s * Math.PI / 2);
        sisLower.translate(s * 0.470, 0.030, 0.16);
        intCarbonGeos.push(sisLower);

        const sisUpper = new THREE.CylinderGeometry(0.016, 0.022, 0.27, 12);
        sisUpper.rotateZ(-s * Math.PI / 2);
        sisUpper.translate(s * 0.460, 0.232, 0.12);
        intCarbonGeos.push(sisUpper);

        // Machined titanium SIS mounting collar rings at monocoque root
        for (const [sy, sz] of [[0.030, 0.16], [0.232, 0.12]]) {
          const collar = new THREE.TorusGeometry(0.025, 0.005, 8, 16);
          collar.rotateY(Math.PI / 2);
          collar.translate(s * 0.375, sy, sz);
          intMetalGeos.push(collar);
        }

        // Matte black-charcoal silicone & dark braided metallic coolant hoses routing from radiator
        // end-tanks into the engine bay, fitted with compact machined anodized-red AN coupler collars ONLY at ends.
        const _anUp = new THREE.Vector3(0, 1, 0);
        const _anQuat = new THREE.Quaternion();
        const _anMat = new THREE.Matrix4();
        const addAnCoupler = (curve, t, r) => {
          const pt = curve.getPoint(t);
          const tan = curve.getTangent(t).normalize();
          const cGeo = new THREE.CylinderGeometry(r + 0.0045, r + 0.0045, 0.022, 10);
          _anQuat.setFromUnitVectors(_anUp, tan);
          cGeo.applyMatrix4(_anMat.makeRotationFromQuaternion(_anQuat));
          cGeo.translate(pt.x, pt.y, pt.z);
          intCoolantGeos.push(cGeo);
        };

        const feedCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(s * 0.460, 0.145, -0.30),
          new THREE.Vector3(s * 0.405, 0.148, -0.48),
          new THREE.Vector3(s * 0.240, 0.165, -0.66),
        ]);
        intCarbonGeos.push(new THREE.TubeGeometry(feedCurve, 12, 0.013, 8, false));
        addAnCoupler(feedCurve, 0.05, 0.013);
        addAnCoupler(feedCurve, 0.95, 0.013);

        const retCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(s * 0.460, 0.010, -0.34),
          new THREE.Vector3(s * 0.405, 0.025, -0.52),
          new THREE.Vector3(s * 0.220, 0.060, -0.68),
        ]);
        intExhaustGeos.push(new THREE.TubeGeometry(retCurve, 12, 0.012, 8, false));
        addAnCoupler(retCurve, 0.05, 0.012);
        addAnCoupler(retCurve, 0.95, 0.012);

        const frontFeed = new THREE.CatmullRomCurve3([
          new THREE.Vector3(s * 0.358, 0.174, 0.048),
          new THREE.Vector3(s * 0.428, 0.188, 0.012),
          new THREE.Vector3(s * 0.480, 0.194, -0.025),
        ]);
        intExhaustGeos.push(new THREE.TubeGeometry(frontFeed, 8, 0.010, 8, false));
        addAnCoupler(frontFeed, 0.08, 0.010);
        addAnCoupler(frontFeed, 0.92, 0.010);
      }

      // 3. Front Survival-Cell Nose Bulkhead Cap (z = 1.468..1.495, directly behind nose cut plane z = 1.50!)
      const frontBulkPlate = buildExtrudedAero([
        [-0.184, 0.015], [-0.140, -0.025], [0.140, -0.025], [0.184, 0.015],
        [0.184, 0.146], [0.128, 0.188], [-0.128, 0.188], [-0.184, 0.146],
      ], 0.016, 0.002, 1);
      frontBulkPlate.translate(0, 0, 1.476);
      intBulkheadGeos.push(frontBulkPlate);

      const lowerKeelCap = buildExtrudedAero([
        [-0.108, -0.096], [0.108, -0.096], [0.130, -0.020], [-0.130, -0.020],
      ], 0.014, 0.002, 1);
      lowerKeelCap.translate(0, 0, 1.474);
      intBulkheadGeos.push(lowerKeelCap);

      // Machined titanium Dzus mounting flange ring + 6 quick-release bayonet pins
      const dzusFlange = new THREE.TorusGeometry(0.112, 0.008, 8, 24);
      dzusFlange.scale(1.48, 0.86, 1.0);
      dzusFlange.translate(0, 0.082, 1.488);
      intMetalGeos.push(dzusFlange);

      for (const [bx, by] of [
        [-0.158, 0.025], [0.158, 0.025],
        [-0.158, 0.138], [0.158, 0.138],
        [-0.085, 0.175], [0.085, 0.175],
      ]) {
        const pin = new THREE.CylinderGeometry(0.0065, 0.0065, 0.014, 8);
        pin.rotateX(Math.PI / 2);
        pin.translate(bx, by, 1.490);
        intMetalGeos.push(pin);
      }

      // Inboard carbon pushrod rocker bellcranks (promoted to live animated pivots tracking front heave!),
      // twin front heave dampers & brake master-cylinder reservoirs
      const frontBellcranksRef = [];
      for (const s of [-1, 1]) {
        const bellPivotX = s * 0.112;
        const bellPivotY = 0.134;
        const bellcrankGeo = buildExtrudedAero([
          [s * 0.068 - bellPivotX, 0.128 - bellPivotY],
          [s * 0.142 - bellPivotX, 0.156 - bellPivotY],
          [s * 0.132 - bellPivotX, 0.118 - bellPivotY],
        ], 0.010, 0.0015, 1);
        if (carbonSatin?.userData?.hasBodyDamageShader && !bellcrankGeo.attributes.aStrain) {
          const sa = new THREE.BufferAttribute(new Float32Array(bellcrankGeo.attributes.position.count), 1);
          sa.setUsage(THREE.DynamicDrawUsage);
          bellcrankGeo.setAttribute("aStrain", sa);
        }
        const bellMesh = new THREE.Mesh(bellcrankGeo, carbonSatin);
        bellMesh.name = "AR-01 / front bellcrank " + (s < 0 ? "FR" : "FL");
        bellMesh.position.set(bellPivotX, bellPivotY, 1.489);
        internalGroup.add(bellMesh);
        frontBellcranksRef.push(bellMesh);

        const damperBody = new THREE.CylinderGeometry(0.013, 0.013, 0.096, 10);
        damperBody.rotateZ(Math.PI / 2);
        damperBody.translate(s * 0.062, 0.098, 1.489);
        intMetalGeos.push(damperBody);

        const damperCollar = new THREE.CylinderGeometry(0.016, 0.016, 0.028, 10);
        damperCollar.rotateZ(Math.PI / 2);
        damperCollar.translate(s * 0.056, 0.098, 1.489);
        intCoolantGeos.push(damperCollar);

        const masterCyl = new THREE.CylinderGeometry(0.013, 0.014, 0.052, 10);
        masterCyl.translate(s * 0.044, 0.022, 1.488);
        intMetalGeos.push(masterCyl);

        const masterCap = new THREE.CylinderGeometry(0.015, 0.015, 0.008, 10);
        masterCap.translate(s * 0.044, 0.050, 1.488);
        intCoolantGeos.push(masterCap);
      }

      // 4. Rear V6 Engine & Carbon Gearbox Bay tucked cleanly under engine_cover (z = -0.44..-1.68)
      const intakePlenum = buildLoftedSurface([
        { z: -0.44, cy: 0.455, rx: 0.112, ryTop: 0.088, ryBot: 0.062, nTop: 2.6, nBot: 3.0 },
        { z: -0.74, cy: 0.418, rx: 0.116, ryTop: 0.082, ryBot: 0.058, nTop: 2.6, nBot: 3.0 },
        { z: -1.04, cy: 0.348, rx: 0.088, ryTop: 0.062, ryBot: 0.052, nTop: 2.6, nBot: 3.0 },
      ], 16, true);
      intBulkheadGeos.push(intakePlenum);

      const gearboxCase = buildLoftedSurface([
        { z: -1.06, cy: 0.180, rx: 0.118, ryTop: 0.115, ryBot: 0.110, nTop: 3.2, nBot: 3.8 },
        { z: -1.38, cy: 0.168, rx: 0.102, ryTop: 0.098, ryBot: 0.098, nTop: 3.2, nBot: 3.8 },
        { z: -1.68, cy: 0.155, rx: 0.076, ryTop: 0.078, ryBot: 0.082, nTop: 3.2, nBot: 3.6 },
      ], 14, true);
      intCarbonGeos.push(gearboxCase);

      // Rear inboard damper bridge atop gearbox
      const rearBridge = new THREE.BoxGeometry(0.145, 0.026, 0.12);
      rearBridge.translate(0, 0.268, -1.24);
      intMetalGeos.push(rearBridge);

      // Twin 45°-canted V6 metallic cam covers + red fuel/injector rails + heat-blued 3-into-1 titanium exhaust headers
      for (const s of [-1, 1]) {
        const camCover = new THREE.BoxGeometry(0.062, 0.044, 0.56);
        camCover.rotateZ(-s * 0.52);
        camCover.translate(s * 0.126, 0.305, -0.76);
        intMetalGeos.push(camCover);

        const fuelRail = new THREE.CylinderGeometry(0.008, 0.008, 0.52, 8);
        fuelRail.rotateX(Math.PI / 2);
        fuelRail.translate(s * 0.104, 0.340, -0.76);
        intCoolantGeos.push(fuelRail);

        // 3 primary runners sweeping into collector pipe toward twin rear exhausts
        for (let p = 0; p < 3; p++) {
          const pz = -0.56 - p * 0.16;
          const headerCurve = new THREE.CatmullRomCurve3([
            new THREE.Vector3(s * 0.152, 0.258, pz),
            new THREE.Vector3(s * 0.172, 0.228, pz - 0.10),
            new THREE.Vector3(s * 0.125, 0.215, -1.08),
          ]);
          intExhaustGeos.push(new THREE.TubeGeometry(headerCurve, 8, 0.014, 7, false));
        }
        const collector = new THREE.CatmullRomCurve3([
          new THREE.Vector3(s * 0.125, 0.215, -1.06),
          new THREE.Vector3(s * 0.102, 0.215, -1.36),
          new THREE.Vector3(s * 0.082, 0.215, -1.64),
        ]);
        intExhaustGeos.push(new THREE.TubeGeometry(collector, 10, 0.019, 8, false));
      }

      const addInternalBatch = (geos, mat, name) => {
        if (!geos.length) return;
        const g = buildMergedGeometry(geos);
        if (mat?.userData?.hasBodyDamageShader && !g.attributes.aStrain) {
          const sa = new THREE.BufferAttribute(new Float32Array(g.attributes.position.count), 1);
          sa.setUsage(THREE.DynamicDrawUsage);
          g.setAttribute("aStrain", sa);
        }
        const mesh = new THREE.Mesh(g, mat);
        mesh.name = "AR-01 / " + name;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        internalGroup.add(mesh);
      };

      addInternalBatch(intBulkheadGeos, bulkheadMat, "internal monocoque");
      addInternalBatch(intCarbonGeos, carbonSatin, "internal carbon structure");
      addInternalBatch(intRadiatorGeos, internalRadiatorMat, "internal radiators");
      addInternalBatch(intMetalGeos, titaniumMat, "internal mechanicals");
      addInternalBatch(intExhaustGeos, heatBlueMat, "internal exhaust");
      addInternalBatch(intCoolantGeos, anodizedRedMat, "internal coolant");
      internalGroup.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = false;
          o.userData.skipShadowCast = true;
          o.userData.skipReflection = true;
        }
      });
      group.add(internalGroup);
      internalGroupRef = internalGroup;
      group.userData.frontBellcranks = frontBellcranksRef;
    }

    group.userData.detachableParts = detachableParts;
    group.userData.bodyMeshes = allBodyMeshes;
  } else {
    group.add(drsFlapPivot);
    if (drsPodCollar) group.add(drsPodCollar);
    if (drsActuatorRod) group.add(drsActuatorRod);
  }

  // =========================================================================
  // DYNAMIC SUB-GROUPS (attached AFTER Crumple bake!)
  // =========================================================================

  // 2 compact 3-LED blind-spot chevron bezels mounted inside inboard lips of Left/Right mirror housings
  // (single shared InstancedMesh of 6 micro-LEDs + 2 subtle gunmetal micro-frames, computeBoundingSphere(), 0 PointLights!)
  let mirrorBsmLeds = null;
  let mirrorBsmFrames = null;
  let lastMirrorProxKey = -1;
  const _bsmBaseMats = [];
  const _bsmFrameBaseMats = [];
  const _bsmOutM4 = new THREE.Matrix4();
  const _bsmZeroM4 = new THREE.Matrix4().makeScale(0, 0, 0);
  const _bsmSyncState = new Float64Array([1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
  function syncMirrorBsmTransforms() {
    if (!mirrorBsmLeds) return;
    const detParts = group.userData.detachableParts;
    let dirty = false;
    for (let si = 0; si < 2; si++) {
      const mGrp = detParts ? (si === 0 ? detParts.mirror_R : detParts.mirror_L) : null;
      const sideVis = !mirrorBroken[si] && (!mGrp || (mGrp.parent === group && mGrp.visible)) ? 1 : 0;
      const rx = sideVis && mGrp ? mGrp.rotation.x : 0;
      const ry = sideVis && mGrp ? mGrp.rotation.y : 0;
      const rz = sideVis && mGrp ? mGrp.rotation.z : 0;
      const px = sideVis && mGrp ? mGrp.position.x : 0;
      const py = sideVis && mGrp ? mGrp.position.y : 0;
      const pz = sideVis && mGrp ? mGrp.position.z : 0;
      const o = si * 7;
      if (
        _bsmSyncState[o] === sideVis &&
        _bsmSyncState[o + 1] === rx &&
        _bsmSyncState[o + 2] === ry &&
        _bsmSyncState[o + 3] === rz &&
        _bsmSyncState[o + 4] === px &&
        _bsmSyncState[o + 5] === py &&
        _bsmSyncState[o + 6] === pz
      ) {
        continue;
      }
      _bsmSyncState[o] = sideVis;
      _bsmSyncState[o + 1] = rx;
      _bsmSyncState[o + 2] = ry;
      _bsmSyncState[o + 3] = rz;
      _bsmSyncState[o + 4] = px;
      _bsmSyncState[o + 5] = py;
      _bsmSyncState[o + 6] = pz;
      dirty = true;
      if (!sideVis) {
        for (let li = 0; li < 3; li++) mirrorBsmLeds.setMatrixAt(si * 3 + li, _bsmZeroM4);
        if (mirrorBsmFrames) mirrorBsmFrames.setMatrixAt(si, _bsmZeroM4);
      } else if (mGrp && (rx !== 0 || ry !== 0 || rz !== 0 || px !== 0 || py !== 0 || pz !== 0)) {
        mGrp.updateMatrix();
        for (let li = 0; li < 3; li++) {
          _bsmOutM4.multiplyMatrices(mGrp.matrix, _bsmBaseMats[si * 3 + li]);
          mirrorBsmLeds.setMatrixAt(si * 3 + li, _bsmOutM4);
        }
        if (mirrorBsmFrames) {
          _bsmOutM4.multiplyMatrices(mGrp.matrix, _bsmFrameBaseMats[si]);
          mirrorBsmFrames.setMatrixAt(si, _bsmOutM4);
        }
      } else {
        for (let li = 0; li < 3; li++) mirrorBsmLeds.setMatrixAt(si * 3 + li, _bsmBaseMats[si * 3 + li]);
        if (mirrorBsmFrames) mirrorBsmFrames.setMatrixAt(si, _bsmFrameBaseMats[si]);
      }
    }
    if (dirty) {
      mirrorBsmLeds.instanceMatrix.needsUpdate = true;
      if (mirrorBsmFrames) mirrorBsmFrames.instanceMatrix.needsUpdate = true;
    }
  }
  if (!skipInterior) {
    const bsmLens = stdMat(0x12161e, { roughness: 0.16, metalness: 0.12 });
    bsmLens.customProgramCacheKey = () => "apex_mirror_bsm_led_2026";
    bsmLens.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <color_fragment>", "")
        .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance = vColor.rgb;");
    };
    const bsmGeo = new THREE.BoxGeometry(0.0042, 0.0072, 0.0032);
    mirrorBsmLeds = new THREE.InstancedMesh(bsmGeo, bsmLens, 6);
    mirrorBsmLeds.name = "AR-01 / mirror blindspot leds";
    mirrorBsmLeds.castShadow = false;
    mirrorBsmLeds.userData.skipShadowCast = true;
    const bsmFrameMat = stdMat(0x28303c, { roughness: 0.42, metalness: 0.72, envMapIntensity: 0.65 });
    const bsmFrameGeo = new THREE.BoxGeometry(0.015, 0.036, 0.0024);
    mirrorBsmFrames = new THREE.InstancedMesh(bsmFrameGeo, bsmFrameMat, 2);
    mirrorBsmFrames.name = "AR-01 / mirror blindspot frames";
    mirrorBsmFrames.castShadow = false;
    mirrorBsmFrames.userData.skipShadowCast = true;
    const bsmMirrorM4 = new THREE.Matrix4();
    const bsmLocalM4 = new THREE.Matrix4();
    const bsmEuler = new THREE.Euler();
    const bsmQuat = new THREE.Quaternion();
    const bsmPos = new THREE.Vector3();
    const bsmScale = new THREE.Vector3(1, 1, 1);
    const bsmOffCol = new THREE.Color(0x040508);
    // Slots 0..2 = right mirror (-X), slots 3..5 = left mirror (+X); chevron staggered inboard
    for (let si = 0; si < 2; si++) {
      const s = si === 0 ? -1 : 1;
      if (useHeroBody) {
        bsmPos.set(s * 0.54, 0.447, 0.623);
        bsmQuat.identity();
      } else {
        bsmPos.set(s * 0.54, 0.447, 0.626);
        bsmEuler.set(0.12, s * 0.29, 0);
        bsmQuat.setFromEuler(bsmEuler);
      }
      bsmMirrorM4.compose(bsmPos, bsmQuat, bsmScale);
      bsmLocalM4.makeTranslation(-s * 0.084, 0, -0.0040);
      const frameBase = new THREE.Matrix4().multiplyMatrices(bsmMirrorM4, bsmLocalM4);
      _bsmFrameBaseMats[si] = frameBase;
      mirrorBsmFrames.setMatrixAt(si, frameBase);
      for (let li = 0; li < 3; li++) {
        const idx = si * 3 + li;
        const dy = (li - 1) * 0.0115;
        const lx = -s * (li === 1 ? 0.087 : 0.081);
        bsmLocalM4.makeTranslation(lx, dy, -0.005);
        const ledBase = new THREE.Matrix4().multiplyMatrices(bsmMirrorM4, bsmLocalM4);
        _bsmBaseMats[idx] = ledBase;
        mirrorBsmLeds.setMatrixAt(idx, ledBase);
        mirrorBsmLeds.setColorAt(idx, bsmOffCol);
      }
    }
    mirrorBsmLeds.instanceMatrix.needsUpdate = true;
    if (mirrorBsmLeds.instanceColor) mirrorBsmLeds.instanceColor.needsUpdate = true;
    mirrorBsmLeds.computeBoundingSphere();
    mirrorBsmFrames.instanceMatrix.needsUpdate = true;
    mirrorBsmFrames.computeBoundingSphere();
    group.add(mirrorBsmFrames);
    group.add(mirrorBsmLeds);
  }

  // Precision CNC-milled Grade-5 Titanium Front Halo V-Clevis Plinth + Nose-Parallel Scarfed Coaxial Collar + Raised Shear-Pin Ears + 6 Torx Bolts
  // Exact measured ar01_body.glb nose skin (y=0.3655 at z=0.960, pitch=+0.241 rad / 13.8°):
  //   • Low-profile CNC teardrop base flange (+3.5 mm proud deck, 10.5 mm buried skirt -> zero daylight leak, zero lip!)
  //   • Scarf-sheared coaxial CNC V-clevis collar (shearZ = -1.387 parallel to swept NACA-0018 blade, rising a crisp uniform
  //     +18 mm parallel to the nose deck all 360° around the blade -> ZERO floating cuff, ZERO exposed carbon triangle!)
  //   • Twin raised billet titanium shear-pin clevis ears + 6 flush countersunk nose-aligned perimeter Torx bolts!
  // Parented to `pillar` so it hides/ghosts cleanly with the center pillar in cockpit view.
  if (!translucent && pillar) {
    const frontCollarZ = useHeroBody ? 0.960 : 0.955;
    const frontCollarY = useHeroBody ? 0.3655 : 0.346;
    const nosePitch = useHeroBody ? 0.241 : 0.235;
    const collarShearZ = -1.387; // exact pillar sweep slope in nose-local coordinates (dzL / dyL)
    const noseLocalToWorld = (geo) => geo.rotateX(nosePitch).translate(0, frontCollarY, frontCollarZ);
    const fHaloGeos = [
      // 1. Crisp low-profile CNC teardrop base mounting flange (deck +5.5 mm proud at center -> +4.2 mm at outer bolts, skirt sunk 9.5 mm inside nose!)
      noseLocalToWorld(
        buildTeardropPlinthGeo(0.036, 0.058, 0.078, 0.015, 0.95, 32, 0)
          .translate(0, -0.0010, -0.004),
      ),
      // 2. Scarf-sheared Grade-5 titanium V-clevis collar COAXIAL with swept NACA-0018 shaft from -14 mm buried root to +22 mm proud chamfered lip!
      noseLocalToWorld(
        buildTeardropPlinthGeo(0.0188, 0.0490, 0.0650, 0.036, 0.96, 32, collarShearZ)
          .translate(0, 0.004, 0.004 * collarShearZ),
      ),
    ];
    // 3. Twin lateral billet titanium shear-pin clevis ears seated cleanly on the coaxial collar flanks (+14.5 mm proud, >= 10 mm clear of flange bolts!)
    for (const s of [-1, 1]) {
      fHaloGeos.push(
        noseLocalToWorld(
          new THREE.CylinderGeometry(0.0054, 0.0064, 0.0080, 16)
            .rotateZ(Math.PI / 2)
            .translate(s * 0.0185, 0.0145, -0.022),
        ),
        noseLocalToWorld(
          new THREE.CylinderGeometry(0.0032, 0.0032, 0.0030, 6)
            .rotateZ(Math.PI / 2)
            .translate(s * 0.0228, 0.0145, -0.022),
        ),
      );
    }
    // 4. 6 flush countersunk Grade-5 titanium Torx perimeter flange bolts centered squarely on solid flat chamfered base deck (zero rim overhang!)
    for (const [bx, bz] of [
      [-0.0135,  0.038], [ 0.0135,  0.038],
      [-0.0245, -0.006], [ 0.0245, -0.006],
      [-0.0160, -0.046], [ 0.0160, -0.046],
    ]) {
      fHaloGeos.push(
        noseLocalToWorld(
          new THREE.CylinderGeometry(0.0025, 0.0029, 0.0022, 6)
            .translate(bx, 0.0066, bz),
        ),
      );
    }
    const haloCollarMat = stdMat(0x444c58, {
      metalness: 0.84,
      roughness: 0.30,
      envMapIntensity: 0.78,
    });
    const frontHaloCollar = new THREE.Mesh(buildMergedGeometry(fHaloGeos), haloCollarMat);
    frontHaloCollar.name = "AR-01 / halo front collar";
    pillar.add(frontHaloCollar);
  }

  // --- A. Curved Optical-Grade Polycarbonate Aero Windscreen Lip (tightly contoured to forward cowl brow, inside mirrors!)
  let windscreenCrackMesh = null;
  {
    const segU = 36;
    const segV = 10;
    const pos = [];
    const crackPos = [];
    const uv = [];
    const idx = [];
    const trimPts = [];
    const topLipPts = [];
    for (let iv = 0; iv <= segV; iv++) {
      const v = iv / segV; // 0 = cowl base -> 1 = upper beveled lip under Halo
      for (let iu = 0; iu <= segU; iu++) {
        const u = iu / segU; // 0..1 across -X..+X
        const a = (u - 0.5) * Math.PI * 0.68; // -61°..+61° tightly seated across forward cowl brow (never cuts past mirrors!)
        const edgeTaper = Math.pow(Math.max(0.08, Math.cos((u - 0.5) * Math.PI * 0.96)), 0.58);
        const rX = 0.262 - v * 0.032;
        const rZ = 0.420 + v * 0.058 * edgeTaper;
        const x = Math.sin(a) * rX;
        const z = 0.262 + Math.cos(a) * rZ;
        const yBase = 0.408 - Math.pow((u - 0.5) * 2, 2) * 0.014;
        const y = yBase + v * (0.018 + 0.056 * edgeTaper);
        pos.push(x, y, z);
        if (iv === 0) trimPts.push(new THREE.Vector3(x, y - 0.001, z));
        if (iv === segV) topLipPts.push(new THREE.Vector3(x, y, z));
        // Nested 0.002 m inside the curved polycarbonate aero screen for zero z-fighting
        crackPos.push(Math.sin(a) * (rX - 0.002), y, 0.262 + Math.cos(a) * (rZ - 0.002));
        uv.push(u, v);
      }
    }
    const cols = segU + 1;
    for (let iv = 0; iv < segV; iv++) {
      for (let iu = 0; iu < segU; iu++) {
        const a = iv * cols + iu;
        const b = a + 1;
        const c = a + cols + 1;
        const d = a + cols;
        idx.push(a, b, c, a, c, d);
      }
    }
    const screenGeo = new THREE.BufferGeometry();
    screenGeo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    screenGeo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    screenGeo.setIndex(idx);
    screenGeo.computeVertexNormals();

    const screenMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
      ? new THREE.MeshPhysicalMaterial({
          color: 0x070a10,
          metalness: 0.08,
          roughness: 0.045,
          clearcoat: 1.0,
          clearcoatRoughness: 0.03,
          transparent: true,
          opacity: 0.26,
          depthWrite: false,
          side: THREE.DoubleSide,
          envMapIntensity: 1.25,
        })
      : new THREE.MeshStandardMaterial({
          color: 0x163854,
          transparent: true,
          opacity: opacity * 0.3,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
    if (!translucent && screenMat.isMeshPhysicalMaterial) {
      // Crystal-clear optical polycarbonate: low incidence opacity + crisp Fresnel edge reflection
      // + lightweight uniform-driven raindrop normal perturbation & upward aero-streaking in rain
      screenMat.customProgramCacheKey = () => "apex_aero_screen_fresnel_2026_v3";
      screenMat.onBeforeCompile = (shader) => {
        shader.uniforms.uWetness = WORLD_ATMO.uWetness;
        shader.uniforms.uCarWet = mirrorWetUniform;
        shader.uniforms.uTime = mirrorTimeUniform;
        shader.uniforms.uCarSpeed = mirrorSpeedUniform;
        shader.vertexShader = shader.vertexShader
          .replace(
            "#include <common>",
            `#include <common>
            varying vec2 vScreenUv;
            varying vec3 vScreenU;
            varying vec3 vScreenV;`,
          )
          .replace(
            "#include <begin_vertex>",
            `#include <begin_vertex>
            vScreenUv = uv;
            vScreenU = normalize(normalMatrix * vec3(1.0, 0.0, 0.0));
            vScreenV = normalize(normalMatrix * vec3(0.0, 0.85, 0.52));`,
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            `#include <common>
            uniform float uWetness;
            uniform float uCarWet;
            uniform float uTime;
            uniform float uCarSpeed;
            varying vec2 vScreenUv;
            varying vec3 vScreenU;
            varying vec3 vScreenV;
            vec3 apexScreenRain(vec2 uv, float t, float spd) {
              float spdNorm = smoothstep(5.0, 48.0, spd);
              float slipStreak = 1.0 + smoothstep(10.0, 68.0, spd) * 3.4;
              // Rotate droplets gently outward along curved nose-brow slipstream streamlines
              float outBias = (uv.x - 0.5) * 0.52 * smoothstep(10.0, 68.0, spd);
              vec2 flowUv = vec2(uv.x - outBias * uv.y * 0.22, uv.y);
              // Layer 1: primary rain beads stretching upward/outward under high-speed aero slipstream
              vec2 g1 = vec2(flowUv.x * 28.0, flowUv.y * (6.5 / mix(1.0, 2.1, smoothstep(10.0, 68.0, spd))) - t * (0.22 + spdNorm * 2.55));
              vec2 c1 = floor(g1);
              vec2 f1 = fract(g1) - 0.5;
              float h1 = fract(sin(dot(c1, vec2(127.1, 311.7))) * 43758.5453);
              vec2 nOff = vec2(0.0);
              float mask = 0.0;
              if (h1 > 0.48) {
                vec2 j1 = (vec2(fract(h1 * 19.7), fract(h1 * 43.3)) - 0.5) * 0.34;
                vec2 d1 = f1 - j1;
                d1.y /= slipStreak;
                float r1 = 0.14 + fract(h1 * 71.9) * 0.12;
                float l1 = length(d1);
                if (l1 < r1) {
                  float dome1 = 1.0 - smoothstep(r1 * 0.18, r1, l1);
                  nOff += (d1 / max(r1, 1e-3)) * dome1 * 0.55;
                  mask = max(mask, dome1);
                }
              }
              // Layer 2: fast upward/outward-streaking aero rain rivulets across the curved brow
              vec2 g2 = vec2(flowUv.x * 46.0 + 3.1, flowUv.y * (10.5 / mix(1.0, 3.1, smoothstep(10.0, 68.0, spd))) - t * (0.45 + spdNorm * 4.40));
              vec2 c2 = floor(g2);
              vec2 f2 = fract(g2) - 0.5;
              float h2 = fract(sin(dot(c2, vec2(269.5, 183.3))) * 43758.5453);
              if (h2 > 0.56) {
                vec2 j2 = (vec2(fract(h2 * 31.3), fract(h2 * 67.1)) - 0.5) * 0.36;
                vec2 d2 = f2 - j2;
                d2.y /= (slipStreak * 1.15);
                float r2 = 0.11 + fract(h2 * 53.7) * 0.09;
                float l2 = length(d2);
                if (l2 < r2) {
                  float dome2 = 1.0 - smoothstep(r2 * 0.20, r2, l2);
                  nOff += (d2 / max(r2, 1e-3)) * dome2 * 0.38;
                  mask = max(mask, dome2 * 0.85);
                }
              }
              return vec3(nOff, mask);
            }`,
          )
          .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
            float scWet = max(uWetness, uCarWet);
            vec3 scRain = scWet > 0.05 ? apexScreenRain(vScreenUv, uTime, uCarSpeed) : vec3(0.0);
            float scNdv = clamp(abs(dot(normalize(vNormal), normalize(vViewPosition))), 0.0, 1.0);
            float scFres = pow(max(0.0, 1.0 - scNdv), 2.5);
            float scBaseTint = 1.0 - smoothstep(0.0, 0.32, vScreenUv.y);
            float scTopBevel = smoothstep(0.86, 0.985, vScreenUv.y);
            diffuseColor.rgb = mix(vec3(0.022, 0.028, 0.038), vec3(0.08, 0.10, 0.14), scTopBevel * (0.35 + 0.65 * scFres));
            diffuseColor.a = clamp(mix(0.22, 0.56, scFres) + scBaseTint * 0.14 + scTopBevel * 0.16 + scRain.z * scWet * 0.22, 0.18, 0.78);`,
          )
          .replace(
            "#include <normal_fragment_maps>",
            `#include <normal_fragment_maps>
            if (scWet > 0.05 && scRain.z > 0.001) {
              vec3 scT = normalize(vScreenU - normal * dot(vScreenU, normal));
              vec3 scB = normalize(cross(normal, scT));
              normal = normalize(normal + (scT * scRain.x + scB * scRain.y) * (0.48 * scWet));
            }`,
          )
          .replace(
            "#include <clearcoat_normal_fragment_maps>",
            `#include <clearcoat_normal_fragment_maps>
            #ifdef USE_CLEARCOAT
              if (scWet > 0.05 && scRain.z > 0.001) {
                vec3 scCT = normalize(vScreenU - clearcoatNormal * dot(vScreenU, clearcoatNormal));
                vec3 scCB = normalize(cross(clearcoatNormal, scCT));
                clearcoatNormal = normalize(clearcoatNormal + (scCT * scRain.x + scCB * scRain.y) * (0.58 * scWet));
              }
            #endif`,
          );
      };
    }
    if (!isRival) {
      const screenMesh = new THREE.Mesh(screenGeo, screenMat);
      screenMesh.name = "AR-01 / aero screen";
      group.add(screenMesh);
    }

    if (!skipInterior) {
      // Molded matte-black EPDM rubber base gasket seal anchoring polycarbonate windscreen flush to carbon cowl
      const screenTrimMat = stdMat(0x13161c, { roughness: 0.84, metalness: 0.04, envMapIntensity: 0.22 });
      const screenTrimGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(trimPts), 36, 0.0040, 8, false);
      const screenTrimMesh = new THREE.Mesh(screenTrimGeo, screenTrimMat);
      screenTrimMesh.name = "AR-01 / aero screen trim";
      group.add(screenTrimMesh);

      // Sleek smoked dark optical-polycarbonate chamfer bevel along upper windscreen arch (zero pale 1px wireframe!)
      const edgeHighlightMat = (typeof THREE.MeshPhysicalMaterial === "function")
        ? new THREE.MeshPhysicalMaterial({
            color: 0x181e28,
            metalness: 0.28,
            roughness: 0.08,
            clearcoat: 1.0,
            clearcoatRoughness: 0.04,
            transparent: true,
            opacity: 0.52,
            depthWrite: false,
            envMapIntensity: 1.15,
          })
        : stdMat(0x1b212c, { roughness: 0.12, transparent: true, opacity: 0.48 });
      const topLipMesh = new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(topLipPts), 36, 0.0022, 10, false),
        edgeHighlightMat,
      );
      topLipMesh.name = "AR-01 / aero screen edge";
      group.add(topLipMesh);

      // 7 tiny dark black-oxide anodized countersunk mounting bolts + flush washers along the EPDM windscreen gasket
      const darkBoltMat = stdMat(0x1c212a, { metalness: 0.82, roughness: 0.28, envMapIntensity: 0.85 });
      const wsBoltGeos = [];
      for (const bu of [0.10, 0.23, 0.365, 0.50, 0.635, 0.77, 0.90]) {
        const ba = (bu - 0.5) * Math.PI * 0.68;
        const bx = Math.sin(ba) * 0.256;
        const bz = 0.262 + Math.cos(ba) * 0.420;
        const by = 0.415 - Math.pow((bu - 0.5) * 2, 2) * 0.014;
        wsBoltGeos.push(
          new THREE.CylinderGeometry(0.0036, 0.0040, 0.0014, 12)
            .rotateX(Math.PI / 2 - 0.42)
            .rotateY(ba)
            .translate(bx, by, bz),
          new THREE.CylinderGeometry(0.0022, 0.0025, 0.0022, 6)
            .rotateX(Math.PI / 2 - 0.42)
            .rotateY(ba)
            .translate(bx, by + 0.0005, bz - 0.0007),
        );
      }
      const wsBoltsMesh = new THREE.Mesh(buildMergedGeometry(wsBoltGeos), darkBoltMat);
      wsBoltsMesh.name = "AR-01 / aero screen bolts";
      group.add(wsBoltsMesh);

      if (!skipInterior) {
        const crackGeo = new THREE.BufferGeometry();
        crackGeo.setAttribute("position", new THREE.Float32BufferAttribute(crackPos, 3));
        crackGeo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
        crackGeo.setIndex(idx);
        crackGeo.computeVertexNormals();
        const crackMat = new THREE.MeshBasicMaterial({
          map: getWindscreenCrackTexture(),
          color: 0xeef6ff,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -1,
        });
        windscreenCrackMesh = new THREE.Mesh(crackGeo, crackMat);
        windscreenCrackMesh.name = "AR-01 / windscreen cracks";
        windscreenCrackMesh.visible = false;
        windscreenCrackMesh.renderOrder = 4;
        group.add(windscreenCrackMesh);
      }
    }
  }
  /** Zero-allocation polycarbonate spiderweb crack overlay driver (level 0..1). */
  group.userData.setWindscreenCrack = (level = 0) => {
    if (!windscreenCrackMesh) return;
    const lv = level <= 0 ? 0 : level >= 1 ? 1 : level;
    const show = lv > 0.005;
    windscreenCrackMesh.visible = show;
    windscreenCrackMesh.material.opacity = show ? (0.30 + lv * 0.65) : 0;
  };

  // --- B. Exposed Carbon Bucket Seat, 6-Point FIA Harness (ALWAYS VISIBLE),
  //        Driver Legs (VISIBLE IN COCKPIT POV), and Helmet/HANS/Torso (hides in cockpit POV)
  const cockpitSeatGroup = new THREE.Group();
  cockpitSeatGroup.name = "AR-01 / cockpit seat";
  const driverLegsGroup = new THREE.Group();
  driverLegsGroup.name = "AR-01 / driver legs";
  const driverGroup = new THREE.Group();
  const helmetRig = new THREE.Group();
  helmetRig.name = "AR-01 / helmet";
  helmetRig.position.set(0,.526,-.144);
  const heroHelmetMats = [];
  let helmetUniformsRef = null;
  let procHelmetMat = null;
  let legPipingMatRef = null;
  let harnessCrimsonMatRef = null;
  let harnessAccentUniform = null;
  let sleeveMatRef = null;
  let sleeveAccentUniform = null;
  {
    // Deep charcoal FIA Nomex race suit with restrained microfiber velvet sheen (never chalky pale grey!)
    const suitMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
      ? new THREE.MeshPhysicalMaterial({
          color: 0x151820,
          roughness: 0.90,
          metalness: 0.02,
          normalMap: nomexTex.normalMap ?? null,
          normalScale: new THREE.Vector2(0.48, 0.48),
          roughnessMap: nomexTex.roughnessMap ?? null,
          sheen: 0.28,
          sheenRoughness: 0.78,
          sheenColor: new THREE.Color(0x3a4150),
          envMapIntensity: 0.22,
        })
      : stdMat(0x161920, { roughness: 0.88, metalness: 0.04 });
    const torso = new THREE.Mesh(
      buildLoftedSurface([
        { z: 0.02, cy: 0.236, rx: 0.210, ryTop: 0.064, ryBot: 0.052 },
        { z: -0.15, cy: 0.272, rx: 0.235, ryTop: 0.105, ryBot: 0.084 },
        { z: -0.31, cy: 0.322, rx: 0.195, ryTop: 0.112, ryBot: 0.075 },
      ], 16, true),
      suitMat,
    );
    if (!isRival) {
    const pelvis = new THREE.Mesh(
      buildLoftedSurface([
        { z: 0.14, cy: 0.214, rx: 0.170, ryTop: 0.040, ryBot: 0.024, nTop: 2.6, nBot: 2.8 },
        { z: 0.085, cy: 0.220, rx: 0.190, ryTop: 0.044, ryBot: 0.028, nTop: 2.6, nBot: 2.8 },
        { z: 0.00, cy: 0.232, rx: 0.205, ryTop: 0.058, ryBot: 0.042, nTop: 2.6, nBot: 2.8 },
      ], 16, true),
      suitMat,
    );
    pelvis.name = "AR-01 / driver pelvis";
    const kneePadMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
      ? new THREE.MeshPhysicalMaterial({
          color: 0x1b2029,
          roughness: 0.90,
          metalness: 0.02,
          normalMap: cockpitTex.alcantaraNormal ?? nomexTex.normalMap ?? null,
          normalScale: new THREE.Vector2(0.55, 0.55),
          sheen: 0.26,
          sheenRoughness: 0.78,
          sheenColor: new THREE.Color(0x3e4554),
          envMapIntensity: 0.22,
        })
      : stdMat(0x1b2029, { roughness: 0.86, metalness: 0.04 });
    const thighGeos = [];
    const kneePadGeos = [];
    const legPipingGeos = [];
    for (const s of [-1, 1]) {
      // Low-slung reclined F1 driver thighs lying flat on survival-cell floor (y=0.201..0.230) cleanly beneath steering sweep
      thighGeos.push(
        buildLoftedSurface([
          { z: 0.425, cx: s * 0.075, cy: 0.204, rx: 0.028, ryTop: 0.009, ryBot: 0.004, nTop: 2.2, nBot: 2.4 },
          { z: 0.325, cx: s * 0.070, cy: 0.212, rx: 0.035, ryTop: 0.018, ryBot: 0.011, nTop: 2.2, nBot: 2.4 },
          { z: 0.210, cx: s * 0.070, cy: 0.211, rx: 0.039, ryTop: 0.019, ryBot: 0.010, nTop: 2.3, nBot: 2.5 },
          { z: 0.080, cx: s * 0.070, cy: 0.211, rx: 0.040, ryTop: 0.019, ryBot: 0.010, nTop: 2.4, nBot: 2.6 },
          { z: 0.000, cx: s * 0.070, cy: 0.211, rx: 0.040, ryTop: 0.019, ryBot: 0.010, nTop: 2.4, nBot: 2.6 },
        ], 16, true),
      );
      // Stitched Nomex knee reinforcement pad sitting flush atop each low-slung reclined knee (crest y = 0.233)
      kneePadGeos.push(
        buildLoftedSurface([
          { z: 0.365, cx: s * 0.070, cy: 0.226, rx: 0.022, ryTop: 0.0035, ryBot: 0.0025, nTop: 2.6, nBot: 2.6 },
          { z: 0.320, cx: s * 0.070, cy: 0.2295, rx: 0.025, ryTop: 0.0035, ryBot: 0.0025, nTop: 2.6, nBot: 2.6 },
          { z: 0.265, cx: s * 0.070, cy: 0.229, rx: 0.023, ryTop: 0.0035, ryBot: 0.0025, nTop: 2.6, nBot: 2.6 },
        ], 12, true),
      );
      // Subtle tailored silver-white race-suit outer thigh seam piping
      legPipingGeos.push(
        new THREE.TubeGeometry(
          new THREE.CatmullRomCurve3([
            new THREE.Vector3(s * 0.107, 0.216, 0.04),
            new THREE.Vector3(s * 0.107, 0.217, 0.21),
            new THREE.Vector3(s * 0.103, 0.217, 0.32),
            new THREE.Vector3(s * 0.100, 0.207, 0.415),
          ]),
          14,
          0.0022,
          6,
          false,
        ),
      );
    }
    const driverThighs = new THREE.Mesh(buildMergedGeometry(thighGeos), suitMat);
    driverThighs.name = "AR-01 / driver thighs";
    const driverKneePads = new THREE.Mesh(buildMergedGeometry(kneePadGeos), kneePadMat);
    driverKneePads.name = "AR-01 / driver knee pads";
    const legPipingMat = stdMat(translucent ? colorHex : activeTeam.suitPipingHex, { roughness: 0.82, metalness: 0.02 });
    legPipingMatRef = legPipingMat;
    driverLegsGroup.add(pelvis, driverThighs, driverKneePads, new THREE.Mesh(buildMergedGeometry(legPipingGeos), legPipingMat));
    // Sculpted FIA low-profile Nomex racing boots pitching live with brake (left +X) & throttle (right -X) pedals
    // Parented to driverLegsGroup so they hide cleanly during setEmptySeatShowcase(true)!
    if (!translucent) {
      const applyBootFootwellAO = (mat, keySuffix) => {
        if (typeof document === "undefined" || !mat) return mat;
        mat.customProgramCacheKey = () => "apex_cockpit_boot_ao_2026_" + keySuffix;
        mat.onBeforeCompile = (shader) => {
          shader.vertexShader =
            "varying vec3 vBootPos;\n" +
            shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvBootPos = position;");
          shader.fragmentShader =
            "varying vec3 vBootPos;\n" +
            shader.fragmentShader
              .replace(
                "#include <color_fragment>",
                `#include <color_fragment>
                float btY = smoothstep(-0.01, 0.09, vBootPos.y);
                float btZ = 1.0 - smoothstep(-0.03, 0.07, vBootPos.z);
                float btAO = clamp(mix(0.32, 0.66, btY) * mix(0.62, 1.0, btZ), 0.24, 0.68);
                diffuseColor.rgb *= mix(0.55, 1.0, btAO);`,
              )
              .replace(
                "#include <lights_fragment_end>",
                `#include <lights_fragment_end>
                reflectedLight.indirectDiffuse *= btAO;
                reflectedLight.indirectSpecular *= btAO * 0.28;`,
              );
        };
        return mat;
      };
      const bootMat = applyBootFootwellAO(
        (typeof THREE.MeshPhysicalMaterial === "function")
          ? new THREE.MeshPhysicalMaterial({
              color: 0x171b23,
              roughness: 0.90,
              metalness: 0.02,
              normalMap: cockpitTex.alcantaraNormal ?? nomexTex.normalMap ?? null,
              normalScale: new THREE.Vector2(0.50, 0.50),
              sheen: 0.26,
              sheenRoughness: 0.78,
              sheenColor: new THREE.Color(0x3a4252),
              envMapIntensity: 0.20,
            })
          : stdMat(0x171b23, { roughness: 0.90, metalness: 0.03 }),
        "upper",
      );
      const soleMat = applyBootFootwellAO(stdMat(0x111318, { roughness: 0.94, metalness: 0.02 }), "sole");
      const buildBootMesh = (sideTag) => {
        const pivot = new THREE.Group();
        pivot.name = "AR-01 / driver boot " + sideTag;
        const upperGeo = buildLoftedSurface([
          { z: -0.028, cy: 0.026, rx: 0.028, ryTop: 0.024, ryBot: 0.020, nTop: 2.6, nBot: 2.8 },
          { z: 0.010, cy: 0.044, rx: 0.031, ryTop: 0.034, ryBot: 0.024, nTop: 2.6, nBot: 2.8 },
          { z: 0.046, cy: 0.072, rx: 0.030, ryTop: 0.024, ryBot: 0.018, nTop: 2.4, nBot: 2.6 },
          { z: 0.064, cy: 0.088, rx: 0.024, ryTop: 0.014, ryBot: 0.012, nTop: 2.2, nBot: 2.4 },
        ], 12, true);
        const soleGeo = new THREE.BoxGeometry(0.056, 0.010, 0.098);
        soleGeo.rotateX(-0.62);
        soleGeo.translate(0, 0.046, 0.026);
        // Open-ended 18-segment charcoal Nomex ankle cuff blending seamlessly into boot collar (ZERO flat-red drum end-cap!)
        const cuffGeo = new THREE.CylinderGeometry(0.026, 0.029, 0.046, 18, 1, true);
        cuffGeo.rotateX(Math.PI * 0.44);
        cuffGeo.translate(0, 0.021, -0.046);
        pivot.add(
          new THREE.Mesh(buildMergedGeometry([upperGeo, cuffGeo]), bootMat),
          new THREE.Mesh(soleGeo, soleMat),
        );
        return pivot;
      };
      const leftBoot = buildBootMesh("left");
      leftBoot.position.set(0.068, 0.205, 0.518);
      const rightBoot = buildBootMesh("right");
      rightBoot.position.set(-0.068, 0.205, 0.518);
      driverLegsGroup.add(leftBoot, rightBoot);
      group.userData._bootPivots = { left: leftBoot, right: rightBoot };
    }
    }
    driverGroup.add(torso);

    // Sculpted Exposed 2×2 Autoclave Carbon Monocoque Bucket Seat Shell + Charcoal Nomex Cushion Inserts (ALWAYS VISIBLE!)
    if (!isRival) {
      const seatShellGeos = [];
      // Backrest carbon shell arching seamlessly up behind shoulders & staying strictly inside narrowing rear survival cell!
      const buildSeatBackShell = () => {
        const zS = [-0.352, -0.312, -0.255, -0.185, -0.095, -0.005, 0.085, 0.155];
        const yBot = [0.228, 0.208, 0.202, 0.201, 0.201, 0.202, 0.204, 0.208];
        const yRim = [0.470, 0.456, 0.436, 0.402, 0.362, 0.312, 0.262, 0.226];
        const xHalf = [0.168, 0.188, 0.216, 0.234, 0.238, 0.238, 0.232, 0.210];
        const nu = 16;
        const pos = [], uvs = [], idx = [];
        const cols = nu + 1;
        for (let iz = 0; iz < zS.length; iz++) {
          const z = zS[iz];
          const yb = yBot[iz], yr = yRim[iz], xh = xHalf[iz];
          const tv = iz / (zS.length - 1);
          for (let iu = 0; iu <= nu; iu++) {
            const tu = iu / nu;
            const sU = tu * 2 - 1; // -1..+1
            const ax = Math.abs(sU);
            // U-bucket cross section: flat bottom cradle curving smoothly up into lateral rib bolsters
            const x = Math.sign(sU) * Math.pow(ax, 0.76) * xh;
            const bucketRise = Math.pow(ax, 2.2);
            const y = yb + (yr - yb) * bucketRise;
            pos.push(x, y, z);
            uvs.push(tu * 2.0, tv * 2.5);
          }
        }
        for (let iz = 0; iz < zS.length - 1; iz++) {
          for (let iu = 0; iu < nu; iu++) {
            const a = iz * cols + iu;
            const b = a + 1;
            const c = (iz + 1) * cols + (iu + 1);
            const d = (iz + 1) * cols + iu;
            idx.push(a, c, b, a, d, c);
          }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
        g.setIndex(idx);
        g.computeVertexNormals();
        return g;
      };
      seatShellGeos.push(buildSeatBackShell());
      // Molded 2×2 carbon seat upper perimeter rolled rim (strictly tucked inside rear survival-cell contour!)
      seatShellGeos.push(
        buildSmoothAeroTube(
          [
            [-0.218, 0.240, 0.140],
            [-0.238, 0.312, 0.00],
            [-0.226, 0.398, -0.18],
            [-0.184, 0.454, -0.312],
            [-0.132, 0.474, -0.348],
            [0.000, 0.478, -0.354],
            [0.132, 0.474, -0.348],
            [0.184, 0.454, -0.312],
            [0.226, 0.398, -0.18],
            [0.238, 0.312, 0.00],
            [0.218, 0.240, 0.140],
          ],
          [0.010, 0.013],
          36,
          10,
          true,
        ),
      );
      const seatShellMesh = new THREE.Mesh(buildMergedGeometry(seatShellGeos), cockpitCarbonTrimMat);
      seatShellMesh.name = "AR-01 / carbon bucket seat";
      cockpitSeatGroup.add(seatShellMesh);

      // Deep matte charcoal Nomex/Alcantara multi-panel ergonomic seat insert pads nested inside the exposed carbon shell
      const seatPadMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
        ? new THREE.MeshPhysicalMaterial({
            color: cockpitTex.alcantaraMap ? 0xd8dce4 : 0x161a22,
            map: cockpitTex.alcantaraMap ?? null,
            normalMap: cockpitTex.alcantaraNormal ?? nomexTex.liningNormalMap ?? null,
            normalScale: new THREE.Vector2(0.62, 0.62),
            roughness: 0.93,
            metalness: 0.0,
            sheen: 0.65,
            sheenRoughness: 0.74,
            sheenColor: new THREE.Color(0x3a404e),
            envMapIntensity: 0.20,
          })
        : lining;
      const seatPadGeos = [
        // Upper shoulder backrest insert cushion
        buildLoftedSurface([
          { z: -0.220, cx: 0, cy: 0.345, rx: 0.148, ryTop: 0.014, ryBot: 0.012, nTop: 3.2, nBot: 3.2 },
          { z: -0.338, cx: 0, cy: 0.415, rx: 0.142, ryTop: 0.016, ryBot: 0.014, nTop: 3.2, nBot: 3.2 },
        ], 14, true),
        // Lumbar & lower spine suede pad
        buildLoftedSurface([
          { z: -0.060, cx: 0, cy: 0.218, rx: 0.146, ryTop: 0.012, ryBot: 0.010, nTop: 3.2, nBot: 3.2 },
          { z: -0.205, cx: 0, cy: 0.278, rx: 0.150, ryTop: 0.015, ryBot: 0.012, nTop: 3.2, nBot: 3.2 },
        ], 14, true),
        // Sculpted seat base cushion
        buildLoftedSurface([
          { z: 0.120, cx: 0, cy: 0.211, rx: 0.158, ryTop: 0.012, ryBot: 0.008, nTop: 3.4, nBot: 3.4 },
          { z: -0.045, cx: 0, cy: 0.212, rx: 0.156, ryTop: 0.012, ryBot: 0.008, nTop: 3.4, nBot: 3.4 },
        ], 14, true),
      ];
      for (const s of [-1, 1]) {
        // Lateral rib suede cushion pad nested cleanly inside exposed carbon rib bolster
        seatPadGeos.push(
          buildLoftedSurface([
            { z: -0.02, cx: s * 0.208, cy: 0.280, rx: 0.014, ryTop: 0.040, ryBot: 0.036, nTop: 2.8, nBot: 2.8 },
            { z: -0.22, cx: s * 0.212, cy: 0.340, rx: 0.016, ryTop: 0.052, ryBot: 0.046, nTop: 2.8, nBot: 2.8 },
          ], 12, true),
        );
        // Dark recessed harness pass-through slot surround in carbon seat back
        cockpitSeatGroup.add(
          new THREE.Mesh(
            new THREE.BoxGeometry(0.068, 0.022, 0.016).rotateX(-0.32).translate(s * 0.118, 0.422, -0.325),
            stdMat(0x0c0e13, { roughness: 0.85, metalness: 0.05 }),
          ),
        );
      }
      const seatPadsMesh = new THREE.Mesh(buildMergedGeometry(seatPadGeos), seatPadMat);
      seatPadsMesh.name = "AR-01 / seat cushions";
      cockpitSeatGroup.add(seatPadsMesh);
    }

    // Flat anatomical carbon HANS neck-support collar yoke seated strictly beneath contoured shoulder belts & pads
    const hansPts = [
      [-0.106, 0.282, 0.00],
      [-0.116, 0.326, -0.155],
      [0.00, 0.394, -0.27],
      [0.116, 0.326, -0.155],
      [0.106, 0.282, 0.00],
    ];
    const hansRadii = [
      [0.020, 0.009],
      [0.022, 0.010],
      [0.016, 0.014],
      [0.022, 0.010],
      [0.020, 0.009],
    ];
    const hansCollar = new THREE.Mesh(
      buildSmoothAeroTube(hansPts, hansRadii, 24, 10, true),
      carbonGloss,
    );
    hansCollar.name = "AR-01 / hans collar";
    driverGroup.add(hansCollar);
    if (!isRival) {
    // Woven herringbone FIA 6-point harness webbing with live team-matched contrast edge stitching & velvet sheen
    harnessAccentUniform = { value: new THREE.Color(activeTeam.suitPipingHex) };
    const harnessBeltMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
      ? new THREE.MeshPhysicalMaterial({
          color: cockpitTex.harnessWebbingMap ? 0xffffff : 0x9c1a18,
          map: cockpitTex.harnessWebbingMap ?? null,
          normalMap: cockpitTex.harnessWebbingNormal ?? nomexTex.normalMap ?? null,
          normalScale: new THREE.Vector2(0.55, 0.55),
          roughness: 0.82,
          metalness: 0.02,
          sheen: 0.58,
          sheenRoughness: 0.54,
          sheenColor: new THREE.Color(0xd85852),
          envMapIntensity: 0.28,
        })
      : stdMat(0x8e1917, { roughness: 0.84, metalness: 0.02 });
    if (!translucent && harnessBeltMat.isMeshPhysicalMaterial) {
      harnessBeltMat.customProgramCacheKey = () => "apex_harness_webbing_team_2026";
      harnessBeltMat.onBeforeCompile = (shader) => {
        shader.uniforms.uHarnessAccent = harnessAccentUniform;
        shader.vertexShader =
          "varying vec2 vHarnessUv;\n" +
          shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvHarnessUv = uv;");
        shader.fragmentShader =
          "uniform vec3 uHarnessAccent;\nvarying vec2 vHarnessUv;\n" +
          shader.fragmentShader.replace(
            "#include <map_fragment>",
            `#include <map_fragment>
            float hEdge = abs(fract(vHarnessUv.x) - 0.5) * 2.0;
            float hStitchLine = smoothstep(0.70, 0.78, hEdge) * (1.0 - smoothstep(0.84, 0.90, hEdge));
            float hDash = step(0.32, fract(vHarnessUv.y * 42.0));
            float hWeaveLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            vec3 hTintWeb = mix(diffuseColor.rgb, uHarnessAccent * (0.38 + 0.92 * hWeaveLum), 0.72);
            diffuseColor.rgb = mix(hTintWeb, mix(uHarnessAccent, vec3(0.94, 0.96, 1.0), 0.42), hStitchLine * hDash * 0.85);`,
          );
      };
    }
    const harnessSleeveMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
      ? new THREE.MeshPhysicalMaterial({
          color: 0x1a1e26,
          roughness: 0.88,
          metalness: 0.02,
          normalMap: nomexTex.normalMap ?? null,
          normalScale: new THREE.Vector2(0.36, 0.36),
          sheen: 0.65,
          sheenRoughness: 0.62,
          sheenColor: new THREE.Color(0x6e7888),
        })
      : stdMat(0x181b22, { roughness: 0.88, metalness: 0.03 });
    const harnessPadMat = stdMat(cockpitTex.harnessPatchMap ? 0xffffff : 0x1b1e25, {
      map: cockpitTex.harnessPatchMap ?? null,
      roughness: 0.84,
      metalness: 0.03,
    });
    const harnessTagMat = stdMat(cockpitTex.harnessTagMap ? 0xffffff : 0xe4e6ea, {
      map: cockpitTex.harnessTagMap ?? null,
      roughness: 0.82,
      metalness: 0.0,
    });
    const harnessGunmetalMat = stdMat(0x9ca6b4, { metalness: 0.88, roughness: 0.22, envMapIntensity: 1.25 });
    const harnessGoldMat = stdMat(0xd4a428, { metalness: 0.88, roughness: 0.22, envMapIntensity: 1.35 });
    const harnessCrimsonMat = stdMat(translucent ? 0xd81f1a : activeTeam.suitPipingHex, { metalness: 0.74, roughness: 0.24, envMapIntensity: 1.25 });
    harnessCrimsonMatRef = harnessCrimsonMat;
    const harnessTiGeos = [];
    const harnessRedGeos = [];
    const harnessGoldGeos = [];
    const harnessCamlockTiGeos = [];
    const harnessCamlockRedGeos = [];
    for (const s of [-1, 1]) {
      // 6-point FIA crimson shoulder harness webbing contoured snugly along seat backrest straight into center camlock
      const belt = buildLoftedSurface([
        { z: 0.086, cx: s * 0.024, cy: 0.258, rx: 0.020, ryTop: 0.0042, ryBot: 0.0042, nTop: 5 },
        { z: 0.005, cx: s * 0.082, cy: 0.296, rx: 0.023, ryTop: 0.0048, ryBot: 0.0048, nTop: 5 },
        { z: -0.085, cx: s * 0.106, cy: 0.344, rx: 0.024, ryTop: 0.0048, ryBot: 0.0048, nTop: 5 },
        { z: -0.190, cx: s * 0.118, cy: 0.388, rx: 0.025, ryTop: 0.0048, ryBot: 0.0048, nTop: 5 },
        { z: -0.320, cx: s * 0.118, cy: 0.422, rx: 0.025, ryTop: 0.0052, ryBot: 0.0052, nTop: 5 },
      ], 12);
      cockpitSeatGroup.add(new THREE.Mesh(belt, harnessBeltMat));

      // Cushioned Nomex comfort shoulder harness sleeve + upright top-face embroidered APEX / FIA 8853 patch
      const padBodyGeo = new THREE.BoxGeometry(0.054, 0.011, 0.104);
      padBodyGeo.rotateX(0.44).rotateY(s * -0.10).translate(s * 0.106, 0.352, -0.088);
      cockpitSeatGroup.add(new THREE.Mesh(padBodyGeo, harnessSleeveMat));
      if (!translucent) {
        const padTopGeo = new THREE.PlaneGeometry(0.048, 0.098)
          .rotateX(-Math.PI / 2)
          .translate(0, 0.0062, 0)
          .rotateX(0.44)
          .rotateY(s * -0.10)
          .translate(s * 0.106, 0.352, -0.088);
        const padPatchMesh = new THREE.Mesh(padTopGeo, harnessPadMat);
        padPatchMesh.name = "AR-01 / " + (s > 0 ? "left" : "right") + " harness pad";
        cockpitSeatGroup.add(padPatchMesh);

        // Stitched white FIA 8853-2016 Sabelt homologation strap tag seated cleanly flat atop upper shoulder belt
        const fiaTagGeo = new THREE.PlaneGeometry(0.036, 0.048)
          .rotateX(-Math.PI / 2)
          .translate(0, 0.0058, 0)
          .rotateX(0.28)
          .translate(s * 0.118, 0.398, -0.222);
        cockpitSeatGroup.add(new THREE.Mesh(fiaTagGeo, harnessTagMat));
      }

      // Forged brushed-silver aluminum quick-adjuster buckle cheeks + roller bar + crimson pull-tab loop
      harnessTiGeos.push(
        new THREE.BoxGeometry(0.054, 0.0080, 0.022).rotateX(0.52).translate(s * 0.084, 0.302, -0.004),
        new THREE.CylinderGeometry(0.0036, 0.0036, 0.056, 10).rotateZ(Math.PI / 2).translate(s * 0.084, 0.305, 0.000),
      );
      harnessRedGeos.push(
        new THREE.BoxGeometry(0.022, 0.0042, 0.028).rotateX(0.54).translate(s * 0.078, 0.292, 0.014),
      );
      // Anodized gold HANS-to-belt shoulder tether clip
      harnessGoldGeos.push(
        new THREE.BoxGeometry(0.024, 0.0075, 0.014).rotateX(0.32).translate(s * 0.116, 0.382, -0.165),
      );
      // True 48 mm × 8 mm flat FIA lap-belt webbing anchoring cleanly all the way into titanium tub side brackets
      const lapStrap = buildSmoothAeroTube([
        [s * 0.024, 0.256, 0.085],
        [s * 0.118, 0.254, 0.074],
        [s * 0.194, 0.244, 0.054],
        [s * 0.236, 0.220, 0.044],
      ], [0.024, 0.0042], 14, 10, true);
      const lapStrapMesh = new THREE.Mesh(lapStrap, harnessBeltMat);
      lapStrapMesh.name = "AR-01 / " + (s > 0 ? "left" : "right") + " lap strap";
      cockpitSeatGroup.add(lapStrapMesh);
      harnessTiGeos.push(
        new THREE.BoxGeometry(0.010, 0.022, 0.032).translate(s * 0.238, 0.222, 0.044),
      );

      // Twin anti-submarine crotch straps diving smoothly downward from camlock into recessed carbon floor slots
      const subStrap = buildLoftedSurface([
        { z: 0.088, cx: s * 0.014, cy: 0.254, rx: 0.013, ryTop: 0.0038, ryBot: 0.0038, nTop: 4 },
        { z: 0.115, cx: s * 0.018, cy: 0.238, rx: 0.013, ryTop: 0.0038, ryBot: 0.0038, nTop: 4 },
        { z: 0.145, cx: s * 0.022, cy: 0.218, rx: 0.014, ryTop: 0.0038, ryBot: 0.0038, nTop: 4 },
        { z: 0.168, cx: s * 0.024, cy: 0.204, rx: 0.014, ryTop: 0.0038, ryBot: 0.0038, nTop: 4 },
      ], 10);
      const subStrapMesh = new THREE.Mesh(subStrap, harnessBeltMat);
      subStrapMesh.name = "AR-01 / " + (s > 0 ? "left" : "right") + " sub strap";
      cockpitSeatGroup.add(subStrapMesh);
    }
    if (!translucent) {
      // Grounded 6-point FIA CNC machined silver/gunmetal rotary camlock buckle + anodized crimson release star
      harnessCamlockTiGeos.push(
        new THREE.CylinderGeometry(0.028, 0.030, 0.014, 20).rotateX(0.42).translate(0, 0.258, 0.085),
        new THREE.BoxGeometry(0.072, 0.0075, 0.019).rotateX(0.42).translate(0, 0.256, 0.083),
      );
      harnessCamlockRedGeos.push(
        new THREE.CylinderGeometry(0.018, 0.020, 0.0085, 18).rotateX(0.42).translate(0, 0.264, 0.088),
        new THREE.BoxGeometry(0.042, 0.006, 0.0085).rotateX(0.42).translate(0, 0.267, 0.090),
      );
      const camlockMesh = new THREE.Mesh(buildMergedGeometry(harnessCamlockTiGeos), harnessGunmetalMat);
      camlockMesh.name = "AR-01 / harness camlock";
      cockpitSeatGroup.add(
        camlockMesh,
        new THREE.Mesh(buildMergedGeometry(harnessCamlockRedGeos), harnessCrimsonMat),
        new THREE.Mesh(buildMergedGeometry(harnessTiGeos), harnessGunmetalMat),
        new THREE.Mesh(buildMergedGeometry(harnessRedGeos), harnessCrimsonMat),
        new THREE.Mesh(buildMergedGeometry(harnessGoldGeos), harnessGoldMat),
      );
    } else {
      for (const g of harnessTiGeos) g.dispose();
      for (const g of harnessRedGeos) g.dispose();
      for (const g of harnessGoldGeos) g.dispose();
    }
    }

    const collar = new THREE.Mesh(new THREE.CylinderGeometry(.086,.11,.117,20),suitMat);
    collar.position.set(0,.405,-.148);
    driverGroup.add(collar);
    // Recessed seat, 6-point harness & enclosed footwell legs inside opaque carbon tub rely on monocoque/Halo shadow + SSAO
    cockpitSeatGroup.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.userData.skipShadowCast = true; } });
    driverLegsGroup.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.userData.skipShadowCast = true; } });
    group.add(cockpitSeatGroup, driverLegsGroup);

    const helmetUniforms = {
      uHelmetPri: { value: new THREE.Color(activeTeam.helmetHex) },
      uHelmetAcc: { value: new THREE.Color(activeTeam.accentHex) },
      uHelmetCustom: { value: activeTeam.id === DEFAULT_TEAM_ID ? 0.0 : 1.0 },
    };
    helmetUniformsRef = helmetUniforms;
    if (useHeroHelmet) {
      // High-detail Meshy PBR Aero Carbon/F1 Helmet with automotive clearcoat + live uniform-driven team shell recolor!
      const heroHelmet = heroAssets.f1Helmet.scene.clone(true);
      heroHelmet.name = "AR-01 / hero helmet";
      heroHelmet.traverse((n) => {
        if (!n.isMesh) return;
        const src = n.material;
        if (src && typeof THREE.MeshPhysicalMaterial === "function") {
          const phys = new THREE.MeshPhysicalMaterial({
            color: 0xffffff,
            map: src.map ?? null,
            normalMap: src.normalMap ?? null,
            normalScale: new THREE.Vector2(0.85, 0.85),
            roughnessMap: src.roughnessMap ?? null,
            metalnessMap: src.metalnessMap ?? null,
            roughness: src.roughness ?? 0.32,
            metalness: src.metalness ?? 0.35,
            clearcoat: 1.0,
            clearcoatRoughness: 0.045,
            envMapIntensity: 1.55,
          });
          phys.customProgramCacheKey = () => "apex_hero_helmet_team_2026";
          phys.onBeforeCompile = (shader) => {
            shader.uniforms.uHelmetPri = helmetUniforms.uHelmetPri;
            shader.uniforms.uHelmetAcc = helmetUniforms.uHelmetAcc;
            shader.uniforms.uHelmetCustom = helmetUniforms.uHelmetCustom;
            shader.vertexShader =
              "varying vec3 vHelmetPos;\nvarying vec3 vHelmetObjN;\n" +
              shader.vertexShader.replace(
                "#include <begin_vertex>",
                "#include <begin_vertex>\nvHelmetPos = position;\nvHelmetObjN = objectNormal;",
              );
            shader.fragmentShader =
              "uniform vec3 uHelmetPri;\nuniform vec3 uHelmetAcc;\nuniform float uHelmetCustom;\nvarying vec3 vHelmetPos;\nvarying vec3 vHelmetObjN;\n" +
              shader.fragmentShader
                .replace(
                  "#include <map_fragment>",
                  `#include <map_fragment>
                  vec3 hObjN = normalize(vHelmetObjN);
                  float hLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
                  // Isolate front curved visor shield (+Z aperture, dark optical glass) so team recolors never wash it out
                  float hVisorGeom = smoothstep(0.050, 0.095, vHelmetPos.z)
                    * smoothstep(-0.026, 0.002, vHelmetPos.y)
                    * (1.0 - smoothstep(0.068, 0.095, vHelmetPos.y))
                    * smoothstep(0.18, 0.48, hObjN.z);
                  float hVisorMask = hVisorGeom * (1.0 - smoothstep(0.20, 0.44, hLum));
                  if (uHelmetCustom > 0.5) {
                    float hMaxGB = max(diffuseColor.g, diffuseColor.b);
                    float hRedness = smoothstep(0.05, 0.18, diffuseColor.r - hMaxGB);
                    float hLightShell = smoothstep(0.38, 0.68, hLum) * (1.0 - hRedness);
                    vec3 recoloredPri = uHelmetPri * (0.45 + 0.95 * hLum);
                    vec3 recoloredAcc = uHelmetAcc * (0.42 + 0.90 * hLum);
                    float hDarkBase = 1.0 - smoothstep(0.08, 0.25, max(uHelmetPri.r, max(uHelmetPri.g, uHelmetPri.b)));
                    vec3 stripeCol = mix(recoloredPri, recoloredAcc, hDarkBase * 0.85);
                    float hShellMask = 1.0 - hVisorMask;
                    diffuseColor.rgb = mix(diffuseColor.rgb, stripeCol, hRedness * 0.96 * hShellMask);
                    diffuseColor.rgb = mix(diffuseColor.rgb, mix(recoloredPri, recoloredAcc, 0.48), hLightShell * 0.68 * hShellMask);
                  }
                  if (hVisorMask > 0.01) {
                    vec3 hV = normalize(vViewPosition);
                    float hNdv = clamp(abs(dot(normalize(vNormal), hV)), 0.0, 1.0);
                    float hFres = pow(1.0 - hNdv, 1.85);
                    // Dichroic iridium F1 visor coating: deep smoked center -> blazing gold/amber -> cobalt-teal grazing edge
                    vec3 hIrid = mix(vec3(0.04, 0.05, 0.08), vec3(0.96, 0.48, 0.10), smoothstep(0.06, 0.48, hFres));
                    hIrid = mix(hIrid, vec3(0.16, 0.64, 0.98), smoothstep(0.45, 0.90, hFres));
                    diffuseColor.rgb = mix(diffuseColor.rgb, hIrid, hVisorMask * 0.92);
                  }`,
                )
                .replace(
                  "#include <roughnessmap_fragment>",
                  `#include <roughnessmap_fragment>
                  roughnessFactor = mix(roughnessFactor, 0.045, hVisorMask);`,
                )
                .replace(
                  "#include <metalnessmap_fragment>",
                  `#include <metalnessmap_fragment>
                  metalnessFactor = mix(metalnessFactor, 0.92, hVisorMask);`,
                );
            applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
          };
          heroHelmetMats.push(phys);
          n.material = phys;
        }
      });
      heroHelmet.position.set(0, 0.024, 0.004);
      heroHelmet.rotation.x = 0.05;
      heroHelmet.scale.setScalar(1.06);
      helmetRig.add(heroHelmet);
    } else {
    // Sculpted Aero Racing Helmet (smooth Lathe profile + rear aero spoiler!)
    const helmetPts = [
      new THREE.Vector2(0.001, -0.135),
      new THREE.Vector2(0.095, -0.132),
      new THREE.Vector2(0.135, -0.095),
      new THREE.Vector2(0.148, -0.030),
      new THREE.Vector2(0.152, 0.032),
      new THREE.Vector2(0.140, 0.095),
      new THREE.Vector2(0.105, 0.138),
      new THREE.Vector2(0.052, 0.156),
      new THREE.Vector2(0.001, 0.160),
    ];
    const helmetGeo = new THREE.LatheGeometry(helmetPts, 40);
    helmetGeo.scale(.94, 1, 1.16);
    const outer = helmetGeo.attributes.position;
    for (let k=0;k<outer.count;k++) {
      const y = outer.getY(k), z = outer.getZ(k);
      // The chin guard projects past the dome, with a recessed neckline.
      const chin = Math.exp(-Math.pow((y+.093)/.042,2));
      outer.setZ(k,z + chin * Math.max(0,z) * .38);
    }
    helmetGeo.computeVertexNormals();
    const helmetMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
      ? new THREE.MeshPhysicalMaterial({
          color: 0xf4f7fc,
          metalness: 0.32,
          roughness: 0.16,
          clearcoat: 1.0,
          clearcoatRoughness: 0.05,
          envMapIntensity: 1.4,
        })
      : stdMat(0xe8eef6, { metalness: 0.35, roughness: 0.22 });
    if (!translucent) {
      helmetMat.customProgramCacheKey = () => "apex_proc_helmet_atmo_2026";
      helmetMat.onBeforeCompile = (shader) => {
        applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
      };
    }
    procHelmetMat = helmetMat;
    if (teamPack.helmetMap) {
      helmetMat.map = teamPack.helmetMap;
    } else {
      const lacquer = translucent ? null : makeCanvas(768,384);
      if (lacquer) {
        const { ctx, cv } = lacquer;
        ctx.fillStyle = "#f6f7f1";
        ctx.fillRect(0,0,768,384);
        for (const [y,w,col] of [[25,63,"#19202b"],[91,8,"#ef2a21"],[125,29,"#d21b16"],
          [196,20,"#181c23"],[268,6,"#ffbe15"],[299,33,"#ee2417"],[326,12,"#1c202c"],[362,22,"#11151d"]]) {
          ctx.beginPath();
          for (let x = 0; x <= 768; ++x) ctx.lineTo(x,y+23*Math.sin(x*Math.PI/192));
          ctx.strokeStyle = col;
          ctx.lineWidth = w;
          ctx.stroke();
        }
        ctx.fillStyle = "#14191f";
        ctx.font = "italic 900 37px Arial,sans-serif";
        ctx.textAlign = "center";
        for (const x of [192,576]) ctx.fillText("27",x,252);
        const tex = new THREE.CanvasTexture(cv);
        tex.colorSpace = THREE.SRGBColorSpace;
        helmetMat.map = tex;
      }
    }
    const helmet = new THREE.Mesh(helmetGeo, helmetMat);
    helmet.position.set(0, 0.548, -0.145);
    helmet.rotation.x = 0.08;
    const fixedParts = driverGroup.children.length;
    driverGroup.add(helmet);

    // Recessed visor pivots.
    for (const side of [-1, 1]) {
      const pivot = new THREE.Mesh(new THREE.CylinderGeometry(.017,.017,.011,16), titaniumMat);
      pivot.rotation.z = Math.PI/2;
      pivot.position.set(side*.148,.568,-.077);
      driverGroup.add(pivot);
    }
    const hSpoil = new THREE.Mesh(buildAirfoilWing({
      span:.216,chord:.066,tipChord:.035,camber:-.006,thickness:.011,dihedral:-.032,
    }),carbonGloss);
    hSpoil.position.set(0,.618,-.281);
    hSpoil.rotation.x = 0.28;
    driverGroup.add(hSpoil);

    // Visor seal with a wide amber tear-off strip under the brow.
    const seal = new THREE.SphereGeometry(.157,32,10,-1.32,2.64,1.004,.829);
    seal.scale(1.21,1,.991);
    const rim = new THREE.Mesh(seal,lining);
    rim.position.set(0,.55,-.135);
    rim.rotation.y=Math.PI/2;
    driverGroup.add(rim);
    const strip = new THREE.SphereGeometry(.158,32,4,-1.23,2.46,1.047,.075);
    strip.scale(1.246,1,1.01);
    const brow = new THREE.Mesh(strip,flash);
    brow.position.copy(rim.position);
    brow.rotation.y=Math.PI/2;
    driverGroup.add(brow);

    // Vent slots wrap the lower shell of the chin guard.
    const vents = [];
    for (const s of [-1,1]) {
      for (let i=0; i<3; ++i) {
        const slot = new THREE.SphereGeometry(1,12,6);
        slot.scale(.004,.017,.003).rotateZ(.34*s).rotateX(.05);
        const x = .018 + .012 * i;
        vents.push(slot.translate(s*x,.47,.046 - x*x*4.7));
      }
    }
    driverGroup.add(new THREE.Mesh(buildMergedGeometry(vents), lining));

    // Metallic Iridescent Curved Racing Visor
    const visorGeo = new THREE.SphereGeometry(
      .157,32,12,
      -1.246, 2.492,
      1.115,.675,
    );
    visorGeo.scale(1.239,1,1.001);
    const visorMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
      ? new THREE.MeshPhysicalMaterial({
          color: 0xbf6b22,
          metalness: 0.88,
          roughness: 0.06,
          clearcoat: 1.0,
          clearcoatRoughness: 0.03,
          iridescence: .54,
          iridescenceIOR: 1.38,
          emissive: 0x8a3006,
          emissiveIntensity: 0.22,
          envMapIntensity: 1.6,
        })
      : stdMat(0x0c2438, { metalness: 0.9, roughness: 0.1 });
    const visor = new THREE.Mesh(visorGeo, visorMat);
    visor.position.set(0, 0.551, -0.136);
    visor.rotation.y = Math.PI / 2; // center visor facing forward (+Z)
    driverGroup.add(visor);
    for (const obj of driverGroup.children.slice(fixedParts)) {
      obj.position.sub(helmetRig.position);
      helmetRig.add(obj);
    }
    }
    driverGroup.add(helmetRig);
  }
  group.add(driverGroup);

  // --- C. Butterfly steering wheel + 256×128 OLED + 15 RGB Shift LEDs
  const wheelRig = new THREE.Group();
  wheelRig.name = "AR-01 / virtual wheel";
  wheelRig.position.set(0, .341, .517);
  wheelRig.scale.setScalar(.86);
  // Match the screen angle to the driver, with the column facing down into the cowl.
  wheelRig.rotation.x = 0.32;

  // Precision CNC splined steel steering column shaft + intermediate U-joint yoke entering bulkhead boot
  if (!skipInterior) {
    const colShaftGeos = [
      new THREE.CylinderGeometry(0.0165, 0.0185, 0.385, 16).rotateX(Math.PI / 2 + 0.46).translate(0, -0.086, 0.175),
    ];
    // 16 precision longitudinal machined spline flutes along the steel shaft + U-joint collar yoke
    for (let sk = 0; sk < 16; sk++) {
      const sa = (sk / 16) * Math.PI * 2;
      colShaftGeos.push(
        new THREE.BoxGeometry(0.0022, 0.0024, 0.28)
          .translate(Math.cos(sa) * 0.0172, Math.sin(sa) * 0.0172, 0)
          .rotateX(0.46)
          .translate(0, -0.068, 0.140),
      );
    }
    colShaftGeos.push(
      new THREE.CylinderGeometry(0.024, 0.024, 0.028, 16).rotateX(Math.PI / 2 + 0.46).translate(0, -0.105, 0.214),
      new THREE.TorusGeometry(0.021, 0.0032, 6, 18).rotateX(0.46).translate(0, -0.092, 0.190),
    );
    const colShaftMat = translucent
      ? carbonSatin
      : stdMat(0x7c8594, { metalness: 0.90, roughness: 0.24, envMapIntensity: 0.85 });
    const colShaft = new THREE.Mesh(buildMergedGeometry(colShaftGeos), colShaftMat);
    colShaft.name = "AR-01 / splined column";
    wheelRig.add(colShaft);
  }

  let marshalBar = null;
  let lastMarshalKey = -1;
  const consoleFaceMats = [];
  let consoleGlowCyanMatRef = null;
  let consoleGlowAmberMatRef = null;
  let brakePedalPivot = null;
  let throttlePedalPivot = null;
  let leftConsoleFrame = null;
  let rightConsoleFrame = null;
  const CONSOLE_W = 0.238;
  const CONSOLE_H = 0.072;
  const marshalColors = {
    idle: new THREE.Color(0x0b1016),
    drs: new THREE.Color(0x18f068),
    warn: new THREE.Color(0xffc818),
    wet: new THREE.Color(0x1888ff),
    alert: new THREE.Color(0xff2618),
  };

  if (!skipInterior) {
    // High-craft motorsport CNC anodized & bead-blasted billet cockpit hardware palette (matches real F1 monocoque!)
    const cockpitTiMat = stdMat(0xb8c2d0, { metalness: 0.90, roughness: 0.22, envMapIntensity: 1.12 });
    const cockpitGoldMat = stdMat(0xcfa548, { metalness: 0.88, roughness: 0.22, envMapIntensity: 1.16 });
    const cockpitRedMat = stdMat(0x8e1918, { metalness: 0.68, roughness: 0.28, envMapIntensity: 0.78 });
    const cockpitBlueMat = stdMat(0x204d8c, { metalness: 0.74, roughness: 0.26, envMapIntensity: 0.82 });
    const fiaYellowMat = stdMat(0xb8962a, { metalness: 0.14, roughness: 0.50, envMapIntensity: 0.40 });
    const loomMat = stdMat(0x161a21, {
      roughness: 0.72,
      metalness: 0.10,
      normalMap: nomexTex.normalMap ?? null,
      normalScale: new THREE.Vector2(0.42, 0.42),
      envMapIntensity: 0.32,
    });
    // Golden-amber polyimide Kapton spiral-laced wire harness wrap (matches ref_02 bulkhead loom!)
    const kaptonLoomMat = (typeof THREE.MeshPhysicalMaterial === "function")
      ? new THREE.MeshPhysicalMaterial({
          color: cockpitTex.kaptonMap ? 0xffffff : 0xc47e1c,
          map: cockpitTex.kaptonMap ?? null,
          normalMap: cockpitTex.kaptonNormal ?? null,
          normalScale: new THREE.Vector2(0.55, 0.55),
          metalness: 0.22,
          roughness: 0.38,
          clearcoat: 0.40,
          clearcoatRoughness: 0.24,
          envMapIntensity: 0.72,
        })
      : stdMat(0xc47e1c, { roughness: 0.42, metalness: 0.22 });
    // Coarse scuffed silicon-carbide anti-slip grip-tape heel-rest pad (matches ref_05!)
    const gripTapeMat = stdMat(cockpitTex.gripTapeMap ? 0xffffff : 0x22262e, {
      map: cockpitTex.gripTapeMap ?? null,
      normalMap: cockpitTex.gripTapeNormal ?? null,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.92,
      metalness: 0.08,
      envMapIntensity: 0.26,
    });
    // Gleaming woven stainless-steel Aeroquip braided hydraulic hoses with gentle non-crushing footwell depth AO
    const braidMat = stdMat(0xa8b2c0, {
      map: cockpitTex.braidMap ?? null,
      normalMap: cockpitTex.braidNormal ?? null,
      normalScale: new THREE.Vector2(0.75, 0.75),
      metalness: 0.88,
      roughness: 0.28,
      envMapIntensity: 1.05,
    });
    braidMat.customProgramCacheKey = () => "apex_cockpit_braid_ao_2026_v2";
    braidMat.onBeforeCompile = (shader) => {
      shader.vertexShader =
        "varying vec3 vBraidPos;\n" +
        shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvBraidPos = position;");
      shader.fragmentShader =
        "varying vec3 vBraidPos;\n" +
        shader.fragmentShader
          .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
            float brY = smoothstep(0.19, 0.34, vBraidPos.y);
            float brZ = 1.0 - smoothstep(0.36, 0.68, vBraidPos.z);
            float brAO = clamp(mix(0.58, 1.0, brY) * mix(0.66, 1.0, brZ), 0.48, 1.0);
            diffuseColor.rgb *= mix(0.68, 1.0, brAO);`,
          )
          .replace(
            "#include <lights_fragment_end>",
            `#include <lights_fragment_end>
            reflectedLight.indirectDiffuse *= brAO;
            reflectedLight.indirectSpecular *= mix(0.58, 1.0, brAO);`,
          );
    };
    const alcantaraMat = (typeof THREE.MeshPhysicalMaterial === "function")
      ? new THREE.MeshPhysicalMaterial({
          color: cockpitTex.alcantaraMap ? 0xd8dce4 : 0x161a22,
          map: cockpitTex.alcantaraMap ?? null,
          normalMap: cockpitTex.alcantaraNormal ?? nomexTex.liningNormalMap ?? null,
          normalScale: new THREE.Vector2(0.62, 0.62),
          roughness: 0.93,
          metalness: 0.0,
          sheen: 0.65,
          sheenRoughness: 0.74,
          sheenColor: new THREE.Color(0x3a404e),
          emissive: new THREE.Color(0x5a7488),
          emissiveIntensity: 0.0,
          envMapIntensity: 0.20,
        })
      : stdMat(cockpitTex.alcantaraMap ? 0xffffff : 0x161920, {
          map: cockpitTex.alcantaraMap ?? null,
          normalMap: cockpitTex.alcantaraNormal ?? nomexTex.liningNormalMap ?? null,
          normalScale: new THREE.Vector2(0.55, 0.55),
          roughness: 0.92,
          metalness: 0.0,
          emissive: new THREE.Color(0x5a7488),
          emissiveIntensity: 0.0,
          envMapIntensity: 0.22,
        });
    alcantaraMat.customProgramCacheKey = () => "apex_alcantara_cockpit_2026_v2";
    alcantaraMat.onBeforeCompile = (shader) => {
      shader.uniforms.uShiftGlowCol = shiftGlowCol;
      shader.vertexShader =
        "varying vec3 vAlcPos;\n" +
        shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvAlcPos = position;");
      shader.fragmentShader =
        "uniform vec3 uShiftGlowCol;\nvarying vec3 vAlcPos;\n" +
        shader.fragmentShader.replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          if (dot(uShiftGlowCol, uShiftGlowCol) > 1e-5) {
            float alcD = length(vAlcPos - vec3(0.0, 0.36, 0.50));
            float alcFall = exp(-alcD * alcD * 4.8);
            totalEmissiveRadiance += (diffuseColor.rgb * 0.60 + vec3(0.008, 0.010, 0.014)) * uShiftGlowCol * (0.16 * alcFall);
          }`,
        );
      applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
    };
    cockpitNightMats.push({ mat: alcantaraMat, peak: 0.036 });
    const consoleGlowCyanMat = stdMat(0x10222a, {
      emissive: new THREE.Color(0x52c4d4),
      emissiveIntensity: 0.46,
      roughness: 0.24,
      metalness: 0.12,
    });
    const consoleGlowAmberMat = stdMat(0x281e0c, {
      emissive: new THREE.Color(0xd89a32),
      emissiveIntensity: 0.46,
      roughness: 0.24,
      metalness: 0.12,
    });
    consoleGlowCyanMatRef = consoleGlowCyanMat;
    consoleGlowAmberMatRef = consoleGlowAmberMat;

    // Precision CNC billet gold & gunmetal Krontec-style FIA quick-release hub + 12-flute knurled pull collar
    const qrGunmetalMat = stdMat(0x4e5664, { metalness: 0.88, roughness: 0.24, envMapIntensity: 0.88 });
    const qrShaftSleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.0225, 0.024, 0.074, 16), qrGunmetalMat);
    qrShaftSleeve.rotation.x = Math.PI / 2 + 0.44;
    qrShaftSleeve.position.set(0, -0.024, 0.068);
    const qrHubGeos = [
      new THREE.CylinderGeometry(0.0275, 0.0295, 0.040, 18).rotateX(Math.PI / 2 + 0.24).translate(0, -0.010, 0.034),
      new THREE.CylinderGeometry(0.0355, 0.0355, 0.0085, 6).rotateX(Math.PI / 2 + 0.24).translate(0, -0.004, 0.018),
    ];
    const qrHub = new THREE.Mesh(buildMergedGeometry(qrHubGeos), qrGunmetalMat);
    const qrPullGeos = [
      new THREE.CylinderGeometry(0.0340, 0.0325, 0.019, 20).rotateX(Math.PI / 2 + 0.24).translate(0, -0.008, 0.029),
      new THREE.TorusGeometry(0.0348, 0.0022, 6, 20).rotateX(0.24).translate(0, -0.007, 0.023),
    ];
    for (let rk = 0; rk < 12; rk++) {
      const ra = (rk / 12) * Math.PI * 2;
      qrPullGeos.push(
        new THREE.BoxGeometry(0.0028, 0.0028, 0.017)
          .rotateZ(ra)
          .translate(Math.cos(ra) * 0.0344, -0.008 + Math.sin(ra) * 0.0344, 0.029),
      );
    }
    const qrPullMesh = new THREE.Mesh(buildMergedGeometry(qrPullGeos), cockpitGoldMat);
    const qrRing = new THREE.Mesh(new THREE.TorusGeometry(0.0325, 0.0026, 8, 20), cockpitRedMat);
    qrRing.rotation.x = 0.24;
    qrRing.position.set(0, -0.007, 0.020);
    const qrFlange = new THREE.Mesh(new THREE.TorusGeometry(0.0365, 0.0018, 6, 20), cockpitTiMat);
    qrFlange.rotation.x = 0.24;
    qrFlange.position.set(0, -0.004, 0.015);
    wheelRig.add(qrShaftSleeve, qrHub, qrPullMesh, qrRing, qrFlange);

    // P1-1: Recessed FIA electrical master kill-switch seated flush in chamfered matte-carbon coaming pocket
    const killGroup = new THREE.Group();
    killGroup.name = "AR-01 / kill switch";
    const killPlinth = new THREE.Mesh(
      buildMergedGeometry([
        new THREE.CylinderGeometry(0.0175, 0.0205, 0.024, 16).translate(0, -0.004, 0),
        new THREE.TorusGeometry(0.0168, 0.0024, 6, 18).rotateX(Math.PI / 2).translate(0, 0.008, 0),
      ]),
      cockpitCarbonTrimMat,
    );
    const killCore = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0142, 0.0142, 0.006, 16).translate(0, 0.006, 0),
      loomMat,
    );
    const killBezel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0110, 0.0124, 0.0045, 6).translate(0, 0.009, 0),
      cockpitTiMat,
    );
    const killHazard = new THREE.Mesh(new THREE.TorusGeometry(0.0132, 0.0014, 6, 18), fiaYellowMat);
    killHazard.rotation.x = Math.PI / 2;
    killHazard.position.set(0, 0.0096, 0);
    const killKeyGeo = buildMergedGeometry([
      new THREE.CylinderGeometry(0.0028, 0.0034, 0.008, 10).translate(0, 0.012, 0),
      new THREE.BoxGeometry(0.0036, 0.0045, 0.015).translate(0, 0.0155, 0),
    ]);
    const killTab = new THREE.Mesh(killKeyGeo, cockpitRedMat);
    killGroup.add(killPlinth, killCore, killBezel, killHazard, killTab);
    killGroup.position.set(-0.278, 0.394, 0.415);
    killGroup.rotation.set(0.06, 0, -0.32);
    killGroup.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.userData.skipShadowCast = true; } });
    group.add(killGroup);

    // =========================================================================
    // MUSEUM-GRADE AR-01 COCKPIT INTERIOR ARCHITECTURE (MERGED BY MATERIAL!)
    // Matches the hero steering wheel's woven-carbon, anodized-billet & telemetry craft.
    // =========================================================================
    const cockpitCarbonGeos = [];    // Dark autoclave 3K twill structural ribs, console wedges, trim, visor pod, plinths
    const cockpitWallGeos = [];      // Dark autoclave structural inner tub wall shells & floor pan
    const cockpitTiGeos = [];        // Billet titanium bolts, pedals, Adel clamps, Deutsch body, toggles, mirror feet
    const cockpitGoldGeos = [];      // Anodized gold ARB rotary, Deutsch collar, Dzus rings, SMA & master-cyl nuts
    const cockpitRedGeos = [];       // Anodized crimson missile guard, fire T-pull, START, DIFF, fire bottle, brow stitch
    const cockpitBlueGeos = [];      // Anodized blue B-BAL wheel, ENG MAP rotary, AN-6 fittings, balance clevis
    const cockpitYellowGeos = [];    // High-vis FIA headrest extraction loops, loom ID bands, safety collars
    const cockpitAlcantaraGeos = []; // Quilted Alcantara glare-shield brow, knee bolsters, seat-lip & headrest
    const cockpitLoomGeos = [];      // Matte ribbed Raychem DR-25 wiring looms, boots & anti-slip pads
    const cockpitKaptonGeos = [];    // Golden-amber Kapton spiral-laced MIL-SPEC side-wall wire harnesses (ref_02!)
    const cockpitGripTapeGeos = [];  // Coarse scuffed silicon-carbide heel-rest grip-tape pad (ref_05!)
    const cockpitBraidGeos = [];     // Gleaming woven stainless-steel Aeroquip hydraulic lines & fire-pull cable
    const cockpitCyanGlowGeos = [];  // Illuminated RADIO ring & micro-status cyan LEDs
    const cockpitAmberGlowGeos = []; // Illuminated DRINK ring & micro-status amber LEDs

    const cockpitDetailGroup = new THREE.Group();
    cockpitDetailGroup.name = "AR-01 / cockpit details";

    // Widened inner tub wall taper curve staying strictly outside proud side consoles & inside outer monocoque shell
    // (tapers cleanly aft of z = -0.18 so ZERO inner carbon ever pokes through the narrowing rear red engine cover!)
    const wallInnerX = (z) => {
      if (z > 0.32) return 0.246 - (z - 0.32) * 0.155;
      if (z < -0.18) return Math.max(0.194, 0.246 - (-0.18 - z) * 0.26);
      return 0.246;
    };

    const buildContouredTubWall = (s) => {
      // Compound-curved autoclave Formula survival-cell inner sidewall:
      // smooth floor-to-wall fillet -> recessed lower Raychem/Deutsch harness channel -> sculpted mid-wall -> flared upper coaming shoulder
      const zStations = [-0.38, -0.31, -0.24, -0.16, -0.08, 0.0, 0.08, 0.16, 0.24, 0.32, 0.40, 0.48, 0.56, 0.636];
      const nz = zStations.length - 1;
      const ny = 12;
      const z0 = zStations[0];
      const z1 = zStations[nz];
      const y0 = 0.198;
      const y1 = 0.418;
      const cols = ny + 1;
      const pos = [];
      const uvs = [];
      const idx = [];
      for (let iz = 0; iz <= nz; iz++) {
        const z = zStations[iz];
        const tz = (z - z0) / (z1 - z0);
        const xBase = wallInnerX(z);
        // Rise upper carbon tub edge smoothly aft toward headrest & Halo rear clevis so ZERO exterior paint ever peeks in
        const yTop = z < 0 ? y1 + (-z / 0.38) * 0.056 : y1;
        // Fade recessed lower harness channel smoothly in across cockpit bay z = -0.04..0.60
        const chanZMask = THREE.MathUtils.smoothstep(z, -0.08, 0.04) * (1 - THREE.MathUtils.smoothstep(z, 0.56, 0.635));
        for (let iy = 0; iy <= ny; iy++) {
          const ty = iy / ny;
          const y = y0 + (yTop - y0) * ty;
          // Smooth lower floor-to-wall corner fillet curving organically into footwell floor
          const floorFillet = ty < 0.12 ? -Math.pow(1 - ty / 0.12, 2.0) * 0.010 : 0;
          // Molded recessed lower sidewall harness trough (y = 0.224..0.278) matching real F1 monocoque autoclave layup!
          const chanYMask = THREE.MathUtils.smoothstep(y, 0.218, 0.236) * (1 - THREE.MathUtils.smoothstep(y, 0.268, 0.286));
          const channelRecess = chanZMask * chanYMask * 0.010;
          // Organic compound-curved upper rim shoulder flare tucking cleanly under the rolled carbon sill & Alcantara surround
          const upperFlare = ty > 0.66 ? Math.pow((ty - 0.66) / 0.34, 1.65) * 0.017 : 0;
          const x = s * (xBase + floorFillet + channelRecess + upperFlare);
          pos.push(x, y, z);
          uvs.push(tz * 4.2, ty * 1.6);
        }
      }
      for (let iz = 0; iz < nz; iz++) {
        for (let iy = 0; iy < ny; iy++) {
          const a = iz * cols + iy;
          const b = (iz + 1) * cols + iy;
          const c = (iz + 1) * cols + (iy + 1);
          const d = iz * cols + (iy + 1);
          if (s > 0) idx.push(a, b, c, a, c, d);
          else idx.push(a, c, b, a, d, c);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      return geo;
    };

    // Helper: stamp a geometry transformed into a console/plaque local orthonormal frame
    const inFrame = (geo, mat) => geo.applyMatrix4(mat);

    // Helper: true millimeter-scale (8-12 mm) 3D stepped CNC micro-knurled rotary encoder + chamfered detent collar
    const addRotaryEncoder = (frameMat, lx, ly, radius, height, ringGeos, flutes = 12, pointerAng = 0.35) => {
      // Stepped matte-carbon recessed base shroud + titanium hex locknut + 3D stepped anodized detent ring
      cockpitCarbonGeos.push(
        inFrame(new THREE.CylinderGeometry(radius * 1.44, radius * 1.56, 0.0030, 16).rotateX(Math.PI / 2).translate(lx, ly, 0.0018), frameMat),
        inFrame(new THREE.CylinderGeometry(radius * 0.90, radius, height, 16).rotateX(Math.PI / 2).translate(lx, ly, 0.0042 + height * 0.5), frameMat),
      );
      cockpitTiGeos.push(
        inFrame(new THREE.CylinderGeometry(radius * 1.24, radius * 1.32, 0.0026, 6).rotateX(Math.PI / 2).translate(lx, ly, 0.0036), frameMat),
        inFrame(new THREE.TorusGeometry(radius * 1.36, 0.0009, 6, 18).translate(lx, ly, 0.0034), frameMat),
      );
      ringGeos.push(
        inFrame(new THREE.TorusGeometry(radius * 1.08, 0.0012, 6, 18).translate(lx, ly, 0.0048), frameMat),
        inFrame(new THREE.CylinderGeometry(radius * 1.04, radius * 1.12, 0.0022, 16).rotateX(Math.PI / 2).translate(lx, ly, 0.0044), frameMat),
      );
      for (let k = 0; k < flutes; k++) {
        const a = (k / flutes) * Math.PI * 2;
        cockpitTiGeos.push(
          inFrame(
            new THREE.BoxGeometry(0.0011, 0.0011, height * 0.78)
              .rotateZ(a)
              .translate(lx + Math.cos(a) * radius * 0.96, ly + Math.sin(a) * radius * 0.96, 0.0042 + height * 0.5),
            frameMat,
          ),
        );
      }
      // Precision laser-milled titanium index pointer bar across knob crown
      cockpitTiGeos.push(
        inFrame(
          new THREE.BoxGeometry(0.0016, radius * 1.02, 0.0014)
            .rotateZ(pointerAng)
            .translate(lx - Math.sin(pointerAng) * radius * 0.26, ly + Math.cos(pointerAng) * radius * 0.26, 0.0048 + height),
          frameMat,
        ),
      );
    };

    // Helper: true-scale FIA metallic bat toggle switch + sculpted machined titanium U-arch safety guard
    const addToggleSwitch = (frameMat, lx, ly, coverGeos = null, coverTilt = 0.28, guardBrackets = true) => {
      cockpitTiGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0044, 0.0050, 0.0032, 6).rotateX(Math.PI / 2).translate(lx, ly, 0.0022), frameMat),
        inFrame(new THREE.CylinderGeometry(0.0025, 0.0030, 0.0040, 10).rotateX(Math.PI / 2).translate(lx, ly, 0.0048), frameMat),
        inFrame(
          new THREE.CylinderGeometry(0.0012, 0.0018, 0.0115, 8)
            .rotateX(Math.PI / 2 - 0.26)
            .translate(lx, ly + 0.0016, 0.0100),
          frameMat,
        ),
        inFrame(new THREE.SphereGeometry(0.0016, 8, 6).translate(lx, ly + 0.0030, 0.0152), frameMat),
      );
      if (coverGeos) {
        // Slim machined safety flip-cover hood (8.5 × 12.5 mm)
        const cTop = new THREE.BoxGeometry(0.0086, 0.0124, 0.0016);
        const cLeft = new THREE.BoxGeometry(0.0014, 0.0124, 0.0080).translate(-0.0037, 0, -0.0034);
        const cRight = new THREE.BoxGeometry(0.0014, 0.0124, 0.0080).translate(0.0037, 0, -0.0034);
        const cEnd = new THREE.BoxGeometry(0.0086, 0.0014, 0.0080).translate(0, -0.0055, -0.0034);
        const hood = buildMergedGeometry([cTop, cLeft, cRight, cEnd]);
        hood.translate(0, -0.0058, 0.0044).rotateX(-coverTilt).translate(lx, ly + 0.0064, 0.0040);
        coverGeos.push(inFrame(hood, frameMat));
        cockpitTiGeos.push(
          inFrame(new THREE.CylinderGeometry(0.0010, 0.0010, 0.0108, 8).rotateZ(Math.PI / 2).translate(lx, ly + 0.0065, 0.0040), frameMat),
        );
      } else if (guardBrackets) {
        // Sculpted U-shaped machined titanium aircraft toggle safety arches straddling the bat lever (matches f1_monocoque_cockpit_detail_v2!)
        for (const sx of [-0.0054, 0.0054]) {
          const uCurve = new THREE.CatmullRomCurve3([
            new THREE.Vector3(lx + sx, ly - 0.0072, 0.0012),
            new THREE.Vector3(lx + sx, ly - 0.0062, 0.0128),
            new THREE.Vector3(lx + sx, ly, 0.0146),
            new THREE.Vector3(lx + sx, ly + 0.0062, 0.0128),
            new THREE.Vector3(lx + sx, ly + 0.0072, 0.0012),
          ]);
          cockpitTiGeos.push(inFrame(new THREE.TubeGeometry(uCurve, 10, 0.0011, 6, false), frameMat));
        }
      }
    };

    // -------------------------------------------------------------------------
    // 1. AUTOCLAVE 3K CARBON INNER TUB WALLS, STIFFENING RIBS, KNEE BOLSTERS,
    //    COAMING RIM, LOOMS, BRAIDED LINES, ADEL CLAMPS, MIRROR FEET & HEADREST
    // -------------------------------------------------------------------------
    for (const s of [-1, 1]) {
      // Contoured 3K autoclave carbon inner monocoque wall shell (eliminates blank grey sidewalls)
      cockpitWallGeos.push(buildContouredTubWall(s));

      // Sleek longitudinal 3K carbon stiffening stringers (cleanly clear of upper Deutsch/Kapton/Aeroquip hardware wall!)
      const longRibSpecs = [
        [0.214, 0.0050, 0.04, 0.625, -0.001],
        [0.296, 0.0052, 0.550, 0.628, -0.001],
        [0.388, 0.0062, 0.02, 0.630, 0.011],
      ];
      for (const [ry, rr, rz0, rz1, xOff] of longRibSpecs) {
        const ribPts = [];
        const steps = 4;
        for (let k = 0; k <= steps; k++) {
          const z = rz0 + ((rz1 - rz0) * k) / steps;
          const ySlope = ry > 0.35 ? ry + (0.32 - z) * 0.026 : ry;
          ribPts.push([s * (wallInnerX(z) + xOff), ySlope, z]);
        }
        cockpitCarbonGeos.push(buildSmoothAeroTube(ribPts, [rr, rr], 14, 8, true));
      }

      // Fore & aft closed-cap vertical structural bulkhead ribs (slim flush rear rib at rz = 0.12)
      for (const rz of [0.12, 0.585]) {
        const rx = wallInnerX(rz);
        const isRearRib = rz < 0.3;
        const ribPts = isRearRib
          ? [
              [s * (rx + 0.0008), 0.198, rz],
              [s * (rx + 0.0006), 0.288, rz],
              [s * (rx + 0.0095), 0.372, rz],
            ]
          : [
              [s * (rx - 0.001), 0.198, rz],
              [s * (rx - 0.002), 0.288, rz],
              [s * (rx + 0.009), 0.372, rz],
            ];
        cockpitCarbonGeos.push(
          buildSmoothAeroTube(ribPts, isRearRib ? [0.0038, 0.0042] : [0.0056, 0.0068], 10, 8, true),
        );
        for (const by of [0.232, 0.292, 0.352]) {
          const bx = rx + (by > 0.33 ? 0.005 : (isRearRib ? -0.0022 : -0.0045));
          cockpitTiGeos.push(
            new THREE.CylinderGeometry(0.0034, 0.0034, 0.004, 6)
              .rotateZ(Math.PI / 2)
              .translate(s * bx, by, rz),
          );
        }
      }

      // Flush-molded carbon inspection hatch seated cleanly inside inner sidewall behind console (zero protruding coaster!)
      const accFrame = makeCockpitFrame(
        new THREE.Vector3(s * 0.245, 0.336, 0.195),
        new THREE.Vector3(-s * 0.96, 0.24, 0),
        new THREE.Vector3(0, 0, s),
      );
      cockpitCarbonGeos.push(
        inFrame(new THREE.BoxGeometry(0.092, 0.046, 0.004).translate(0, 0, -0.0015), accFrame),
      );
      for (const ax of [-0.039, 0.039]) {
        for (const ay of [-0.017, 0.017]) {
          cockpitTiGeos.push(
            inFrame(new THREE.CylinderGeometry(0.0022, 0.0024, 0.0022, 6).rotateX(Math.PI / 2).translate(ax, ay, 0.0010), accFrame),
          );
        }
      }

      // Worn matte charcoal EVA/Nomex rear hip/thigh brace pad tucked cleanly AFT of the exposed Raychem/Deutsch channel (z = 0.00..0.18)!
      const kneePad = buildLoftedSurface([
        { z: 0.18, cx: s * (wallInnerX(0.18) + 0.003), cy: 0.222, rx: 0.008, ryTop: 0.020, ryBot: 0.018, nTop: 2.8, nBot: 2.8 },
        { z: 0.09, cx: s * (wallInnerX(0.09) + 0.002), cy: 0.226, rx: 0.009, ryTop: 0.022, ryBot: 0.020, nTop: 2.8, nBot: 2.8 },
        { z: 0.00, cx: s * (wallInnerX(0.00) + 0.002), cy: 0.230, rx: 0.009, ryTop: 0.024, ryBot: 0.020, nTop: 2.8, nBot: 2.8 },
      ], 12, true);
      cockpitAlcantaraGeos.push(kneePad);

      // Crisp beveled exposed satin 2×2 twill autoclave carbon monocoque cockpit rim sill flowing seamlessly
      // into the front cowl brow AND tapering cleanly inward inside the red survival cell aft (zero overhang past z=-0.34 seam!)
      const carbonSill = buildLoftedSurface([
        { z: 0.630, cx: s * 0.246, cy: 0.384, rx: 0.022, ryTop: 0.008, ryBot: 0.010, nTop: 3.6, nBot: 3.2 },
        { z: 0.560, cx: s * 0.272, cy: 0.402, rx: 0.036, ryTop: 0.011, ryBot: 0.014, nTop: 4.5, nBot: 3.5 },
        { z: 0.460, cx: s * 0.292, cy: 0.412, rx: 0.044, ryTop: 0.012, ryBot: 0.016, nTop: 4.5, nBot: 3.5 },
        { z: 0.240, cx: s * 0.304, cy: 0.426, rx: 0.045, ryTop: 0.013, ryBot: 0.018, nTop: 4.5, nBot: 3.5 },
        { z: 0.020, cx: s * 0.304, cy: 0.440, rx: 0.044, ryTop: 0.014, ryBot: 0.018, nTop: 4.5, nBot: 3.5 },
        { z: -0.200, cx: s * 0.278, cy: 0.456, rx: 0.026, ryTop: 0.011, ryBot: 0.015, nTop: 4.2, nBot: 3.5 },
        { z: -0.305, cx: s * 0.214, cy: 0.470, rx: 0.012, ryTop: 0.009, ryBot: 0.011, nTop: 3.4, nBot: 3.2 },
        { z: -0.350, cx: s * 0.168, cy: 0.476, rx: 0.004, ryTop: 0.005, ryBot: 0.007, nTop: 2.8, nBot: 2.8 },
      ], 16, true);
      cockpitCarbonGeos.push(carbonSill);
      // Countersunk stainless Torx monocoque sill fasteners tracing the carbon rim crest
      for (const [tz, tx, ty] of [[0.56, 0.266, 0.414], [0.42, 0.288, 0.424], [0.24, 0.298, 0.438], [0.06, 0.298, 0.449], [-0.14, 0.290, 0.466]]) {
        cockpitTiGeos.push(
          new THREE.CylinderGeometry(0.0038, 0.0042, 0.0026, 8).rotateZ(-s * 0.16).translate(s * tx, ty, tz),
        );
      }

      // Recessed lower sidewall Raychem DR-25 wiring harness + in-line MIL-DTL-38999 dark-anodized circular bayonet Deutsch connector
      // + cushioned matte P-clamps with titanium socket bolts (matches f1_monocoque_cockpit_detail_v2 — ZERO protruding orange hoses!)
      const loomPts = [
        new THREE.Vector3(s * 0.247, 0.246, 0.02),
        new THREE.Vector3(s * 0.248, 0.252, 0.20),
        new THREE.Vector3(s * 0.247, 0.256, 0.34),
        new THREE.Vector3(s * 0.228, 0.262, 0.48),
        new THREE.Vector3(s * 0.194, 0.266, 0.60),
        new THREE.Vector3(s * 0.146, 0.268, 0.634),
      ];
      const loomCurve = new THREE.CatmullRomCurve3(loomPts);
      cockpitLoomGeos.push(new THREE.TubeGeometry(loomCurve, 28, 0.0062, 8, false));

      // In-line MIL-DTL-38999 dark-anodized bayonet circular Deutsch connector seated visibly in the lower carbon channel (z = 0.34)
      const dcX = s * 0.246, dcY = 0.256, dcZ = 0.342;
      cockpitLoomGeos.push(
        new THREE.CylinderGeometry(0.0112, 0.0118, 0.036, 16).rotateX(Math.PI / 2).translate(dcX, dcY, dcZ),
        new THREE.CylinderGeometry(0.0074, 0.0104, 0.015, 12).rotateX(Math.PI / 2).translate(dcX, dcY, dcZ - 0.025),
        new THREE.CylinderGeometry(0.0098, 0.0072, 0.014, 12).rotateX(Math.PI / 2).translate(dcX, dcY, dcZ + 0.024),
      );
      cockpitTiGeos.push(
        new THREE.TorusGeometry(0.0116, 0.0014, 6, 18).translate(dcX, dcY, dcZ - 0.005),
        new THREE.TorusGeometry(0.0114, 0.0012, 6, 18).translate(dcX, dcY, dcZ + 0.008),
      );
      // Tiny authentic motorsport Tefzel micro-wire glimpse right at the rear grommet boot
      cockpitRedGeos.push(
        new THREE.CylinderGeometry(0.0012, 0.0012, 0.007, 6).rotateX(Math.PI / 2).translate(dcX - s * 0.0028, dcY + 0.0026, dcZ - 0.019),
      );
      cockpitBlueGeos.push(
        new THREE.CylinderGeometry(0.0012, 0.0012, 0.007, 6).rotateX(Math.PI / 2).translate(dcX - s * 0.0032, dcY - 0.0012, dcZ - 0.019),
      );
      cockpitGoldGeos.push(
        new THREE.CylinderGeometry(0.0012, 0.0012, 0.007, 6).rotateX(Math.PI / 2).translate(dcX - s * 0.0018, dcY - 0.0030, dcZ - 0.019),
      );

      // Subtle dark-amber Kapton spiral-laced ECU telemetry pigtail tucked neatly deep inside the lower forward bulkhead cavity (z = 0.59..0.635)
      const kaptonCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * 0.172, 0.258, 0.595),
        new THREE.Vector3(s * 0.164, 0.256, 0.616),
        new THREE.Vector3(s * 0.156, 0.254, 0.634),
      ]);
      cockpitKaptonGeos.push(new THREE.TubeGeometry(kaptonCurve, 10, 0.0034, 7, false));

      // Sleek gleaming woven stainless-steel Aeroquip braided hydraulic line tucked cleanly below the Raychem channel
      const braidPts = [
        new THREE.Vector3(s * 0.244, 0.220, 0.06),
        new THREE.Vector3(s * 0.244, 0.224, 0.28),
        new THREE.Vector3(s * 0.222, 0.232, 0.48),
        new THREE.Vector3(s * 0.194, 0.236, 0.60),
        new THREE.Vector3(s * 0.160, 0.236, 0.634),
      ];
      const braidCurve = new THREE.CatmullRomCurve3(braidPts);
      cockpitBraidGeos.push(new THREE.TubeGeometry(braidCurve, 24, 0.0034, 7, false));

      // 5 cushioned matte-black Adel P-clamps with countersunk titanium socket bolts strapping the Raychem loom & hydraulic line
      for (const ct of [0.12, 0.28, 0.46, 0.70, 0.88]) {
        const lp = loomCurve.getPoint(ct);
        const hp = braidCurve.getPoint(ct);
        cockpitLoomGeos.push(
          new THREE.TorusGeometry(0.0076, 0.0018, 6, 12).translate(lp.x, lp.y, lp.z),
          new THREE.BoxGeometry(0.004, 0.015, 0.009).translate(lp.x + s * 0.003, lp.y + 0.011, lp.z),
        );
        cockpitTiGeos.push(
          new THREE.TorusGeometry(0.0044, 0.0012, 6, 12).translate(hp.x, hp.y, hp.z),
          new THREE.CylinderGeometry(0.0024, 0.0024, 0.0036, 6)
            .rotateZ(Math.PI / 2)
            .translate(lp.x - s * 0.0005, lp.y + 0.013, lp.z),
        );
      }

      // Flush machined anodized hex AN-6 hydraulic bulkhead fittings at forward survival-cell bulkhead
      for (const [fx, fy, targetGeos] of [
        [s * 0.146, 0.268, cockpitRedGeos],
        [s * 0.160, 0.236, cockpitBlueGeos],
      ]) {
        targetGeos.push(
          new THREE.CylinderGeometry(0.0084, 0.0084, 0.010, 6).rotateX(Math.PI / 2).translate(fx, fy, 0.632),
          new THREE.CylinderGeometry(0.0054, 0.0068, 0.008, 10).rotateX(Math.PI / 2).translate(fx, fy, 0.623),
        );
        cockpitTiGeos.push(
          new THREE.CylinderGeometry(0.0100, 0.0100, 0.0038, 6).rotateX(Math.PI / 2).translate(fx, fy, 0.638),
        );
      }

      // Machined billet mirror-stalk mounting footplate, carbon collar & twin countersunk hex bolts
      const mirrorFoot = new THREE.BoxGeometry(0.022, 0.012, 0.056)
        .rotateZ(-s * 0.34)
        .rotateY(s * 0.18)
        .translate(s * 0.358, 0.386, 0.608);
      cockpitTiGeos.push(mirrorFoot);
      cockpitCarbonGeos.push(
        new THREE.CylinderGeometry(0.013, 0.016, 0.022, 10)
          .rotateZ(s * 1.18)
          .rotateY(s * 0.26)
          .translate(s * 0.370, 0.391, 0.614),
      );
      for (const bdz of [-0.017, 0.017]) {
        cockpitTiGeos.push(
          new THREE.CylinderGeometry(0.0038, 0.0038, 0.005, 6)
            .rotateZ(-s * 0.34)
            .translate(s * 0.355, 0.394, 0.608 + bdz),
        );
      }

      // Sculpted organic FIA Confor-Foam / Charcoal Alcantara removable cockpit impact surround bolsters
      // curving prominently from occipital headrest FORWARD along BOTH upper cockpit shoulders (matches formula_cockpit_pov & f1_monocoque_cockpit_detail_v2!)
      const rimBolsterFwd = buildLoftedSurface([
        { z: 0.32, cx: s * 0.278, cy: 0.422, rx: 0.024, ryTop: 0.015, ryBot: 0.016, nTop: 2.4, nBot: 2.6 },
        { z: 0.20, cx: s * 0.274, cy: 0.432, rx: 0.032, ryTop: 0.024, ryBot: 0.024, nTop: 2.4, nBot: 2.6 },
        { z: 0.08, cx: s * 0.268, cy: 0.446, rx: 0.036, ryTop: 0.036, ryBot: 0.032, nTop: 2.4, nBot: 2.6 },
      ], 14, true);
      const midTemple = buildLoftedSurface([
        { z: 0.07, cx: s * 0.266, cy: 0.448, rx: 0.037, ryTop: 0.042, ryBot: 0.038, nTop: 2.4, nBot: 2.6 },
        { z: -0.08, cx: s * 0.258, cy: 0.464, rx: 0.038, ryTop: 0.054, ryBot: 0.044, nTop: 2.4, nBot: 2.6 },
        { z: -0.24, cx: s * 0.232, cy: 0.472, rx: 0.032, ryTop: 0.052, ryBot: 0.044, nTop: 2.4, nBot: 2.6 },
      ], 14, true);
      const rearShoulderPad = buildLoftedSurface([
        { z: -0.250, cx: s * 0.214, cy: 0.466, rx: 0.026, ryTop: 0.046, ryBot: 0.040, nTop: 2.6, nBot: 2.6 },
        { z: -0.335, cx: s * 0.168, cy: 0.468, rx: 0.020, ryTop: 0.042, ryBot: 0.036, nTop: 2.6, nBot: 2.6 },
      ], 14, true);
      cockpitAlcantaraGeos.push(rimBolsterFwd, midTemple, rearShoulderPad);
      // Carbon outer carrier lip framing the removable FIA cockpit surround bolster (tucks cleanly inside survival cell aft)
      const hrTrimCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * 0.298, 0.422, 0.34),
        new THREE.Vector3(s * 0.296, 0.442, 0.08),
        new THREE.Vector3(s * 0.284, 0.466, -0.10),
        new THREE.Vector3(s * 0.234, 0.478, -0.26),
        new THREE.Vector3(s * 0.172, 0.482, -0.335),
      ]);
      cockpitCarbonGeos.push(new THREE.TubeGeometry(hrTrimCurve, 20, 0.0062, 7, false));

      // High-visibility FIA yellow/crimson emergency headrest extraction PULL webbing loop + titanium D-ring
      const pullLoopCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * 0.248, 0.436, -0.025),
        new THREE.Vector3(s * 0.236, 0.456, -0.052),
        new THREE.Vector3(s * 0.244, 0.444, -0.080),
      ]);
      cockpitYellowGeos.push(new THREE.TubeGeometry(pullLoopCurve, 10, 0.0046, 6, false));
      cockpitRedGeos.push(
        new THREE.BoxGeometry(0.011, 0.006, 0.015).rotateZ(-s * 0.25).translate(s * 0.238, 0.456, -0.052),
      );
      cockpitTiGeos.push(
        new THREE.TorusGeometry(0.0068, 0.0018, 6, 12).rotateY(Math.PI / 2).translate(s * 0.252, 0.438, -0.052),
      );

      // Flush anodized Dzus quarter-turn cockpit fasteners & recessed titanium bezels
      const dzusCoords = [
        [s * 0.285, 0.415, 0.66, 0.22, -s * 0.38],
        [s * 0.308, 0.425, 0.51, 0.14, -s * 0.34],
        [s * 0.322, 0.440, 0.24, 0.08, -s * 0.28],
        [s * 0.168, 0.404, 0.70, 0.26, -s * 0.18],
      ];
      for (const [fx, fy, fz, rx, rz] of dzusCoords) {
        cockpitGoldGeos.push(
          new THREE.TorusGeometry(0.0068, 0.0014, 6, 14)
            .rotateX(Math.PI / 2 + rx).rotateZ(rz).translate(fx, fy, fz),
        );
        cockpitTiGeos.push(
          new THREE.CylinderGeometry(0.0046, 0.0046, 0.0032, 8)
            .rotateX(rx).rotateZ(rz).translate(fx, fy + 0.0008, fz),
        );
      }

      // Rear Halo structural clevis socket bezel & flush Torx fasteners are built coaxially directly
      // on `heroBowBuilt.curve` / `fbBowBuilt.curve` above for 0.00 mm airfoil gap & zero shiny overhang!
    }

    // Rear occipital FIA Confor-Foam headrest cushion arching cleanly inside survival cell behind helmet (z = -0.345)
    cockpitAlcantaraGeos.push(
      new THREE.BoxGeometry(0.30, 0.086, 0.042).rotateX(-0.18).translate(0, 0.462, -0.345),
    );

    // -------------------------------------------------------------------------
    // 2. LEFT & RIGHT MOTORSPORT SIDE-CONSOLE SWITCH PANELS (FLUSH-TUCKED & BACKLIT!)
    //    Canted flush along inner carbon tub wall, strictly proud of wallInnerX(z)
    //    and clearing BOTH wheel rim AND driver forearms across full +/-135 deg lock.
    // -------------------------------------------------------------------------
    leftConsoleFrame = makeCockpitFrame(
      new THREE.Vector3(0.213, 0.335, 0.426),
      new THREE.Vector3(-0.92, 0.37, -0.10),
      new THREE.Vector3(-0.155, -0.02, 0.988),
    );
    rightConsoleFrame = makeCockpitFrame(
      new THREE.Vector3(-0.213, 0.335, 0.426),
      new THREE.Vector3(0.92, 0.37, -0.10),
      new THREE.Vector3(-0.155, 0.02, -0.988),
    );

    for (const [frameMat, sideName, mapTex, emissiveTex, isLeft] of [
      [leftConsoleFrame, "left console", cockpitTex.leftMap, cockpitTex.leftEmissiveMap, true],
      [rightConsoleFrame, "right console", cockpitTex.rightMap, cockpitTex.rightEmissiveMap, false],
    ]) {
      // P0-4: Sculpted multi-tiered 3D matte-carbon switchgear pod with chamfered surround bezel,
      // upper anti-glare sun-shield hood/lip, tapered side cheeks, and contoured switch-bank divider ribs!
      cockpitWallGeos.push(
        inFrame(new THREE.BoxGeometry(CONSOLE_W + 0.022, CONSOLE_H + 0.018, 0.044).translate(0, 0, -0.022), frameMat),
      );
      cockpitCarbonGeos.push(
        // Chamfered recessed carbon surround bezel frame
        inFrame(new THREE.BoxGeometry(CONSOLE_W + 0.022, 0.0085, 0.009).translate(0, CONSOLE_H * 0.5 + 0.0042, 0.003), frameMat),
        inFrame(new THREE.BoxGeometry(CONSOLE_W + 0.022, 0.0085, 0.008).translate(0, -CONSOLE_H * 0.5 - 0.0042, 0.0025), frameMat),
        inFrame(new THREE.BoxGeometry(0.0095, CONSOLE_H + 0.004, 0.009).translate(-CONSOLE_W * 0.5 - 0.0048, 0, 0.003), frameMat),
        inFrame(new THREE.BoxGeometry(0.0095, CONSOLE_H + 0.004, 0.009).translate(CONSOLE_W * 0.5 + 0.0048, 0, 0.003), frameMat),
        // Upper anti-glare matte-carbon sun-shield hood/lip overhanging faceplate to block low golden-hour sun!
        inFrame(new THREE.BoxGeometry(CONSOLE_W + 0.020, 0.0048, 0.015).rotateX(0.18).translate(0, CONSOLE_H * 0.5 + 0.0056, 0.0095), frameMat),
        // Tapered carbon sun-shield end cheeks connecting hood cleanly into side bezel
        inFrame(new THREE.BoxGeometry(0.0055, 0.026, 0.011).rotateX(0.14).translate(-CONSOLE_W * 0.5 - 0.006, CONSOLE_H * 0.34, 0.0065), frameMat),
        inFrame(new THREE.BoxGeometry(0.0055, 0.026, 0.011).rotateX(0.14).translate(CONSOLE_W * 0.5 + 0.006, CONSOLE_H * 0.34, 0.0065), frameMat),
      );
      // Contoured 3D matte-carbon divider ribs separating switch banks (stopped cleanly below top header banner: ly = -0.033..+0.022)
      if (isLeft) {
        cockpitCarbonGeos.push(
          inFrame(new THREE.BoxGeometry(0.0030, 0.055, 0.0048).translate(-0.062, -0.0055, 0.0024), frameMat),
          inFrame(new THREE.BoxGeometry(0.0030, 0.055, 0.0048).translate(-0.008, -0.0055, 0.0024), frameMat),
          inFrame(new THREE.BoxGeometry(0.118, 0.0036, 0.0048).translate(0.052, -0.011, 0.0024), frameMat),
        );
      } else {
        cockpitCarbonGeos.push(
          inFrame(new THREE.BoxGeometry(0.0030, 0.055, 0.0048).translate(0.006, -0.0055, 0.0024), frameMat),
          inFrame(new THREE.BoxGeometry(0.0030, 0.055, 0.0048).translate(0.054, -0.0055, 0.0024), frameMat),
          inFrame(new THREE.BoxGeometry(0.116, 0.0036, 0.0048).translate(-0.054, -0.011, 0.0024), frameMat),
        );
      }
      // Slim flush-recessed matte-carbon bezel trim + recessed dark-graphite shadow gasket (ZERO bright red picture-frame border!)
      cockpitLoomGeos.push(
        inFrame(new THREE.BoxGeometry(CONSOLE_W + 0.006, 0.0024, 0.0040).translate(0, CONSOLE_H * 0.5 + 0.0008, 0.0030), frameMat),
        inFrame(new THREE.BoxGeometry(CONSOLE_W + 0.006, 0.0024, 0.0040).translate(0, -CONSOLE_H * 0.5 - 0.0008, 0.0030), frameMat),
        inFrame(new THREE.BoxGeometry(0.0024, CONSOLE_H + 0.004, 0.0040).translate(-CONSOLE_W * 0.5 - 0.0008, 0, 0.0030), frameMat),
        inFrame(new THREE.BoxGeometry(0.0024, CONSOLE_H + 0.004, 0.0040).translate(CONSOLE_W * 0.5 + 0.0008, 0, 0.0030), frameMat),
      );
      // 8 flush countersunk stainless titanium hex/Torx socket screws around the recessed switchplate perimeter
      for (const bx of [-CONSOLE_W * 0.47, -CONSOLE_W * 0.16, CONSOLE_W * 0.16, CONSOLE_W * 0.47]) {
        for (const by of [-CONSOLE_H * 0.44, CONSOLE_H * 0.44]) {
          cockpitTiGeos.push(
            inFrame(new THREE.CylinderGeometry(0.0028, 0.0030, 0.0028, 6).rotateX(Math.PI / 2).translate(bx, by, 0.0022), frameMat),
          );
        }
      }
      // Bead-blasted anti-glare black anodized faceplate with warm amber dusk/night backlit legends (ref_06!)
      const faceGeo = inFrame(new THREE.PlaneGeometry(CONSOLE_W, CONSOLE_H).translate(0, 0, 0.0008), frameMat);
      const faceMat = stdMat(mapTex ? 0xffffff : 0x161a22, {
        map: mapTex ?? null,
        normalMap: cockpitTex.consoleNormal ?? null,
        normalScale: new THREE.Vector2(0.18, 0.18),
        roughnessMap: cockpitTex.consoleRoughness ?? null,
        emissiveMap: emissiveTex ?? null,
        emissive: new THREE.Color(emissiveTex ? 0xffb848 : 0x000000),
        emissiveIntensity: emissiveTex ? 0.34 : 0,
        metalness: 0.18,
        roughness: 0.74,
        envMapIntensity: 0.24,
      });
      consoleFaceMats.push(faceMat);
      const faceMesh = new THREE.Mesh(faceGeo, faceMat);
      faceMesh.name = "AR-01 / " + sideName;
      cockpitDetailGroup.add(faceMesh);
    }

    // Helper: tiny recessed billet micro-status LED beside armed cockpit switchgear
    const addStatusLed = (frameMat, lx, ly, glowGeos) => {
      cockpitTiGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0020, 0.0024, 0.0020, 10).rotateX(Math.PI / 2).translate(lx, ly, 0.0014), frameMat),
      );
      glowGeos.push(
        inFrame(new THREE.SphereGeometry(0.0014, 8, 6).scale(1, 1, 0.60).translate(lx, ly, 0.0022), frameMat),
      );
    };

    // Left Console 3D Controls (s = +1): recessed horizontal knurled B-BAL thumbwheel, stepped F-ARB encoder, guarded toggles
    // P0-4: Realistic horizontal knurled B-BAL thumbwheel seated inside a recessed chamfered carbon slot (lx = -0.090, ly = -0.003)
    cockpitCarbonGeos.push(
      // Chamfered outer recessed carbon thumbwheel bezel housing + side end-cheeks
      inFrame(new THREE.BoxGeometry(0.036, 0.017, 0.0055).translate(-0.090, -0.003, 0.0030), leftConsoleFrame),
      inFrame(new THREE.BoxGeometry(0.0045, 0.017, 0.0085).translate(-0.106, -0.003, 0.0045), leftConsoleFrame),
      inFrame(new THREE.BoxGeometry(0.0045, 0.017, 0.0085).translate(-0.074, -0.003, 0.0045), leftConsoleFrame),
      // Horizontal knurled thumbwheel drum peeking cleanly out of the horizontal slot
      inFrame(new THREE.CylinderGeometry(0.0072, 0.0072, 0.022, 18).rotateZ(Math.PI / 2).translate(-0.090, -0.003, 0.0042), leftConsoleFrame),
    );
    cockpitLoomGeos.push(
      // Dark recessed slot cavity behind thumbwheel
      inFrame(new THREE.BoxGeometry(0.027, 0.011, 0.0045).translate(-0.090, -0.003, 0.0042), leftConsoleFrame),
    );
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * Math.PI * 2;
      if (Math.sin(a) < -0.15) continue; // visible exposed knurl ridges facing driver (+Z)
      cockpitTiGeos.push(
        inFrame(
          new THREE.BoxGeometry(0.020, 0.0010, 0.0011)
            .rotateX(a)
            .translate(-0.090, -0.003 + Math.cos(a) * 0.0074, 0.0042 + Math.sin(a) * 0.0074),
          leftConsoleFrame,
        ),
      );
    }
    cockpitBlueGeos.push(
      inFrame(new THREE.TorusGeometry(0.0076, 0.0010, 6, 18).rotateY(Math.PI / 2).translate(-0.101, -0.003, 0.0042), leftConsoleFrame),
      inFrame(new THREE.TorusGeometry(0.0076, 0.0010, 6, 18).rotateY(Math.PI / 2).translate(-0.079, -0.003, 0.0042), leftConsoleFrame),
    );
    // F-ARB 11.4 mm micro-knurled gunmetal rotary encoder with stepped champagne-bronze detent ring (lx = -0.034)
    addRotaryEncoder(leftConsoleFrame, -0.034, -0.003, 0.0057, 0.0072, cockpitGoldGeos, 12, -0.35);
    // IGN, FUEL, RAIN: authentic FIA bat-toggle switches with sculpted machined titanium U-shaped safety guards!
    addToggleSwitch(leftConsoleFrame, 0.016, 0.002, null, 0, true);
    addToggleSwitch(leftConsoleFrame, 0.052, 0.002, null, 0, true);
    addToggleSwitch(leftConsoleFrame, 0.088, 0.002, null, 0, true);
    addStatusLed(leftConsoleFrame, 0.003, 0.009, cockpitAmberGlowGeos);
    addStatusLed(leftConsoleFrame, 0.039, 0.009, cockpitCyanGlowGeos);
    // RADIO & DRINK compact 8 mm recessed tactile micro-pushbuttons inside chamfered CNC shrouds (ly = -0.0235)
    for (const [bx, glowGeos] of [[0.028, cockpitCyanGlowGeos], [0.072, cockpitAmberGlowGeos]]) {
      cockpitCarbonGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0068, 0.0076, 0.0048, 16).rotateX(Math.PI / 2).translate(bx, -0.0235, 0.0028), leftConsoleFrame),
      );
      cockpitTiGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0054, 0.0060, 0.0054, 14).rotateX(Math.PI / 2).translate(bx, -0.0235, 0.0032), leftConsoleFrame),
      );
      cockpitLoomGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0036, 0.0039, 0.0060, 12).rotateX(Math.PI / 2).translate(bx, -0.0235, 0.0040), leftConsoleFrame),
      );
      glowGeos.push(
        inFrame(new THREE.TorusGeometry(0.0045, 0.0008, 6, 16).translate(bx, -0.0235, 0.0052), leftConsoleFrame),
      );
    }

    // Right Console 3D Controls (s = -1): 10.6 mm ENG MAP & DIFF encoders, toggles, recessed START & compact FIRE T-pull
    addRotaryEncoder(rightConsoleFrame, -0.088, -0.003, 0.0053, 0.0070, cockpitBlueGeos, 12, 0.42);
    addRotaryEncoder(rightConsoleFrame, -0.036, -0.003, 0.0053, 0.0070, cockpitRedGeos, 12, -0.52);
    addToggleSwitch(rightConsoleFrame, -0.062, -0.0235, null, 0, true);
    addToggleSwitch(rightConsoleFrame, -0.006, -0.0235, null, 0, true);
    addStatusLed(rightConsoleFrame, -0.105, 0.008, cockpitCyanGlowGeos);
    addStatusLed(rightConsoleFrame, -0.080, -0.0235, cockpitAmberGlowGeos);
    // Recessed CNC billet guarded crimson Engine START pushbutton (16 mm chamfered carbon shroud + titanium collar, lx = +0.024)
    cockpitCarbonGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0094, 0.0104, 0.0066, 16).rotateX(Math.PI / 2).translate(0.024, -0.003, 0.0034), rightConsoleFrame),
    );
    cockpitTiGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0076, 0.0084, 0.0072, 16, 1, true).rotateX(Math.PI / 2).translate(0.024, -0.003, 0.0042), rightConsoleFrame),
      inFrame(new THREE.TorusGeometry(0.0078, 0.0012, 6, 18).translate(0.024, -0.003, 0.0074), rightConsoleFrame),
    );
    cockpitRedGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0054, 0.0058, 0.0056, 16).rotateX(Math.PI / 2).translate(0.024, -0.003, 0.0040), rightConsoleFrame),
      inFrame(new THREE.SphereGeometry(0.0052, 12, 8).scale(1, 1, 0.40).translate(0.024, -0.003, 0.0066), rightConsoleFrame),
    );
    // True-scale compact FIA dark-crimson guarded Fire-Suppression T-Pull Handle (22 mm billet bar, lx = +0.082)
    cockpitCarbonGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0102, 0.0112, 0.0042, 16).rotateX(Math.PI / 2).translate(0.082, -0.003, 0.0022), rightConsoleFrame),
    );
    cockpitTiGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0070, 0.0082, 0.0046, 6).rotateX(Math.PI / 2).translate(0.082, -0.003, 0.0030), rightConsoleFrame),
      inFrame(new THREE.CylinderGeometry(0.0024, 0.0024, 0.0105, 10).rotateX(Math.PI / 2).translate(0.082, -0.003, 0.0088), rightConsoleFrame),
    );
    cockpitYellowGeos.push(
      inFrame(new THREE.TorusGeometry(0.0088, 0.0012, 6, 18).translate(0.082, -0.003, 0.0024), rightConsoleFrame),
    );
    cockpitRedGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0030, 0.0030, 0.022, 10).rotateZ(Math.PI / 2).translate(0.082, -0.003, 0.0138), rightConsoleFrame),
      inFrame(new THREE.BoxGeometry(0.0075, 0.0072, 0.0050).translate(0.082, -0.003, 0.0124), rightConsoleFrame),
    );
    // Braided fire-suppression pull cable tucked neatly from right console into forward bulkhead
    const fireCableCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.215, 0.310, 0.345),
      new THREE.Vector3(-0.214, 0.274, 0.455),
      new THREE.Vector3(-0.188, 0.278, 0.565),
      new THREE.Vector3(-0.156, 0.286, 0.630),
    ]);
    cockpitBraidGeos.push(new THREE.TubeGeometry(fireCableCurve, 18, 0.0028, 6, false));

    // -------------------------------------------------------------------------
    // 3. VISIBLE UPPER-RIGHT SHOULDER DEUTSCH 8STA TELEMETRY CONNECTOR & COILED
    //    HELICAL UMBILICAL (PARENTED TO wheelRig -> HIDES WHEN virtualWheel === false!)
    //    + LOWER BULKHEAD HYDRAULIC MANIFOLD BLOCK
    // -------------------------------------------------------------------------
    wheelRig.updateMatrix();
    const invWheelRigMat = wheelRig.matrix.clone().invert();
    const wheelUmbilicalGeo = buildHelicalTubeGeometry(
      new THREE.Vector3(-0.026, 0.332, 0.546),
      new THREE.Vector3(-0.144, 0.340, 0.586),
      -0.024,
      0.010,
      11.0,
      0.0102,
      0.0025,
      144,
      6,
    ).applyMatrix4(invWheelRigMat);
    const wheelUmbilicalMesh = new THREE.Mesh(wheelUmbilicalGeo, loomMat);
    wheelUmbilicalMesh.name = "AR-01 / wheel umbilical";
    wheelRig.add(wheelUmbilicalMesh);
    // P1-6: Visible upper-right bulkhead shoulder Deutsch Autosport 8STA circular telemetry connector (-0.152, 0.344, 0.598)
    const deutschFrame = makeCockpitFrame(
      new THREE.Vector3(-0.152, 0.344, 0.598),
      new THREE.Vector3(0.28, 0.34, -0.90),
      new THREE.Vector3(-0.93, -0.26, -0.24),
    );
    cockpitCarbonGeos.push(
      inFrame(new THREE.BoxGeometry(0.044, 0.036, 0.022).translate(0, 0, -0.011), deutschFrame),
    );
    cockpitTiGeos.push(
      inFrame(new THREE.BoxGeometry(0.034, 0.030, 0.004).translate(0, 0, 0.0015), deutschFrame),
      inFrame(new THREE.CylinderGeometry(0.0128, 0.0136, 0.018, 16).rotateX(Math.PI / 2).translate(0, 0, 0.010), deutschFrame),
    );
    cockpitGoldGeos.push(
      inFrame(new THREE.TorusGeometry(0.0142, 0.0026, 8, 18).translate(0, 0, 0.014), deutschFrame),
    );
    cockpitRedGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0068, 0.0112, 0.014, 12).rotateX(Math.PI / 2).translate(0, 0, 0.022), deutschFrame),
    );
    for (const [dx, dy] of [[-0.012, -0.010], [0.012, -0.010], [-0.012, 0.010], [0.012, 0.010]]) {
      cockpitTiGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0022, 0.0022, 0.004, 6).rotateX(Math.PI / 2).translate(dx, dy, 0.004), deutschFrame),
      );
    }

    // Lower-right forward bulkhead CNC billet hydraulic pressure-sensor manifold block (-0.154, 0.304, 0.626)
    cockpitTiGeos.push(
      new THREE.BoxGeometry(0.036, 0.024, 0.016).translate(-0.154, 0.304, 0.626),
      new THREE.CylinderGeometry(0.0060, 0.0060, 0.014, 10).rotateX(Math.PI / 2).translate(-0.164, 0.304, 0.616),
    );
    cockpitBlueGeos.push(
      new THREE.CylinderGeometry(0.0066, 0.0066, 0.009, 6).rotateX(Math.PI / 2).translate(-0.144, 0.304, 0.616),
    );
    cockpitGoldGeos.push(
      new THREE.CylinderGeometry(0.0048, 0.0048, 0.008, 6).translate(-0.154, 0.320, 0.626),
    );

    // -------------------------------------------------------------------------
    // 4. STITCHED MATTE ALCANTARA GLARE-SHIELD BROW, RECESSED LIVE FIA MARSHAL
    //    LED BAR, RIVETED CHASSIS PLAQUE & TELEMETRY TRANSPONDER POD
    //    Strictly below cowl crest (y <= 0.422 at center) -> ZERO sightline loss!
    // -------------------------------------------------------------------------
    const browNu = 18;
    const browNv = 5;
    const browCols = browNu + 1;
    const browPos = [];
    const browUvs = [];
    const browIdx = [];
    // Cross-section from forward cowl blend (v=0) -> driver-facing brow lip (v=0.72) -> wrap-under return (v=1)
    const browProf = [
      [0.688, 0.418, 0.258],
      [0.662, 0.416, 0.254],
      [0.638, 0.410, 0.248],
      [0.616, 0.398, 0.242],
      [0.614, 0.386, 0.236],
      [0.628, 0.380, 0.232],
    ];
    for (let iv = 0; iv <= browNv; iv++) {
      const [bz, by, bxHalf] = browProf[iv];
      const vCoord = iv / browNv;
      for (let iu = 0; iu <= browNu; iu++) {
        const uCoord = iu / browNu;
        const sU = uCoord * 2 - 1; // -1..+1
        const x = sU * bxHalf;
        const archDrop = sU * sU * 0.044;
        const zSweep = -sU * sU * 0.036;
        browPos.push(x, by - archDrop, bz + zSweep);
        browUvs.push(uCoord * 2.2, vCoord * 0.75);
      }
    }
    for (let iv = 0; iv < browNv; iv++) {
      for (let iu = 0; iu < browNu; iu++) {
        const a = iv * browCols + iu;
        const b = a + 1;
        const c = (iv + 1) * browCols + (iu + 1);
        const d = (iv + 1) * browCols + iu;
        browIdx.push(a, b, c, a, c, d);
      }
    }
    const browGeo = new THREE.BufferGeometry();
    browGeo.setAttribute("position", new THREE.Float32BufferAttribute(browPos, 3));
    browGeo.setAttribute("uv", new THREE.Float32BufferAttribute(browUvs, 2));
    browGeo.setIndex(browIdx);
    browGeo.computeVertexNormals();
    // Sleek beveled exposed satin 2×2 twill autoclave carbon glare-shield cowl lip (replaces red-stitched puffy sausage!)
    cockpitCarbonGeos.push(browGeo);

    // Precision chamfered carbon inner return bead + 6 countersunk stainless titanium Torx screws
    const trimPts = [];
    for (let k = 0; k <= 12; k++) {
      const sU = (k / 12) * 2 - 1;
      const dY = sU * sU * 0.044;
      const dZ = -sU * sU * 0.036;
      trimPts.push(new THREE.Vector3(sU * 0.236, 0.386 - dY, 0.614 + dZ));
    }
    cockpitCarbonGeos.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(trimPts), 22, 0.0044, 6, false));
    for (const su of [-0.82, -0.52, -0.26, 0.26, 0.52, 0.82]) {
      const sx = su * 0.240;
      const sy = 0.405 - su * su * 0.044;
      const sz = 0.630 - su * su * 0.036;
      cockpitTiGeos.push(
        new THREE.CylinderGeometry(0.0034, 0.0034, 0.0032, 6)
          .rotateX(0.32)
          .rotateZ(-su * 0.32)
          .translate(sx, sy, sz),
      );
    }

    // P1-6: Upgraded chamfered 3K carbon FIA Marshal LED brow pod with side cheeks, lens dividers & titanium screws
    const visorStations = [
      { z: -0.074, cx: 0.639, cy: 0.405, rx: 0.009, ryTop: 0.0036, ryBot: 0.0028, nTop: 2.6, nBot: 2.8 },
      { z: -0.056, cx: 0.638, cy: 0.409, rx: 0.011, ryTop: 0.0062, ryBot: 0.0052, nTop: 2.8, nBot: 3.0 },
      { z: -0.028, cx: 0.637, cy: 0.411, rx: 0.012, ryTop: 0.0068, ryBot: 0.0056, nTop: 2.8, nBot: 3.0 },
      { z: 0.000, cx: 0.636, cy: 0.4115, rx: 0.012, ryTop: 0.0070, ryBot: 0.0058, nTop: 2.8, nBot: 3.0 },
      { z: 0.028, cx: 0.637, cy: 0.411, rx: 0.012, ryTop: 0.0068, ryBot: 0.0056, nTop: 2.8, nBot: 3.0 },
      { z: 0.056, cx: 0.638, cy: 0.409, rx: 0.011, ryTop: 0.0062, ryBot: 0.0052, nTop: 2.8, nBot: 3.0 },
      { z: 0.074, cx: 0.639, cy: 0.405, rx: 0.009, ryTop: 0.0036, ryBot: 0.0028, nTop: 2.6, nBot: 2.8 },
    ];
    cockpitCarbonGeos.push(
      buildLoftedSurface(visorStations, 12, true).rotateY(-Math.PI / 2),
      // Crisp chamfered 3K carbon upper glare hood lip + twin side shroud cheeks
      buildSmoothAeroTube(
        [
          [-0.066, 0.4146, 0.620],
          [-0.032, 0.4166, 0.6175],
          [0.000, 0.4175, 0.6168],
          [0.032, 0.4166, 0.6175],
          [0.066, 0.4146, 0.620],
        ],
        [0.0022, 0.0030],
        14,
        8,
        true,
      ),
      new THREE.BoxGeometry(0.0055, 0.012, 0.012).rotateX(0.22).translate(-0.062, 0.410, 0.624),
      new THREE.BoxGeometry(0.0055, 0.012, 0.012).rotateX(0.22).translate(0.062, 0.410, 0.624),
    );
    cockpitLoomGeos.push(
      new THREE.BoxGeometry(0.116, 0.0090, 0.006).rotateX(0.22).translate(0, 0.4095, 0.6248),
    );
    // Recessed individual optical divider baffles between the 5 FIA Marshal LED lenses
    for (const dx of [-0.033, -0.011, 0.011, 0.033]) {
      cockpitLoomGeos.push(
        new THREE.BoxGeometry(0.0022, 0.0076, 0.0052).rotateX(0.22).translate(dx, 0.410, 0.6218),
      );
    }
    for (const mx of [-0.062, 0.062]) {
      cockpitTiGeos.push(
        new THREE.CylinderGeometry(0.0024, 0.0024, 0.0038, 6).rotateX(Math.PI / 2 + 0.22).translate(mx, 0.4088, 0.6195),
      );
    }
    const marshalLensMat = stdMat(0x10141c, { roughness: 0.14, metalness: 0.12 });
    marshalLensMat.customProgramCacheKey = () => "apex_marshal_led_lens_2026";
    marshalLensMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <color_fragment>", "")
        .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance = vColor.rgb;");
    };
    const marshalLedGeo = new THREE.BoxGeometry(0.0145, 0.0058, 0.0038);
    marshalBar = new THREE.InstancedMesh(marshalLedGeo, marshalLensMat, 5);
    marshalBar.name = "AR-01 / marshal leds";
    const marshalXform = new THREE.Matrix4();
    const marshalTilt = new THREE.Matrix4().makeRotationX(0.22);
    for (let k = 0; k < 5; k++) {
      const mNorm = (2 - k) * 0.5;
      marshalXform.makeTranslation((2 - k) * 0.0220, 0.4102 - mNorm * mNorm * 0.0014, 0.6208 + mNorm * mNorm * 0.0008).multiply(marshalTilt);
      marshalBar.setMatrixAt(k, marshalXform);
    }
    marshalBar.instanceMatrix.needsUpdate = true;
    marshalBar.computeBoundingBox();
    marshalBar.computeBoundingSphere();
    cockpitDetailGroup.add(marshalBar);

    // P1-6: Riveted Brushed-Titanium FIA Chassis #027 Homologation Plaque on visible upper-left bulkhead shoulder flanking wheel rim
    const plaqueFrame = makeCockpitFrame(
      new THREE.Vector3(0.150, 0.344, 0.594),
      new THREE.Vector3(-0.28, 0.34, -0.90),
      new THREE.Vector3(-0.93, 0.26, 0.24),
    );
    cockpitCarbonGeos.push(
      inFrame(new THREE.BoxGeometry(0.066, 0.026, 0.026).translate(0, 0, -0.013), plaqueFrame),
    );
    const plaqueGeo = inFrame(new THREE.PlaneGeometry(0.062, 0.022).translate(0, 0, 0.0008), plaqueFrame);
    const plaqueMat = stdMat(cockpitTex.plaqueMap ? 0xffffff : 0xc0c8d4, {
      map: cockpitTex.plaqueMap ?? null,
      metalness: 0.68,
      roughness: 0.28,
      envMapIntensity: 1.15,
    });
    const plaqueMesh = new THREE.Mesh(plaqueGeo, plaqueMat);
    plaqueMesh.name = "AR-01 / chassis plaque";
    cockpitDetailGroup.add(plaqueMesh);
    for (const [rx, ry] of [[-0.026, -0.008], [0.026, -0.008], [-0.026, 0.008], [0.026, 0.008]]) {
      cockpitTiGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0018, 0.0020, 0.0026, 8).rotateX(Math.PI / 2).translate(rx, ry, 0.0018), plaqueFrame),
      );
    }

    // Compact lower-left bulkhead shoulder: 3K Carbon FIA GPS Transponder Pod + SMA + status LED + etched plate
    const beaconFrame = makeCockpitFrame(
      new THREE.Vector3(0.154, 0.304, 0.616),
      new THREE.Vector3(-0.26, 0.28, -0.92),
      new THREE.Vector3(-0.94, 0.22, 0.24),
    );
    cockpitCarbonGeos.push(
      inFrame(new THREE.BoxGeometry(0.058, 0.023, 0.024).translate(0, 0, -0.010), beaconFrame),
    );
    for (const sx of [-0.016, 0.016]) {
      cockpitGoldGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0036, 0.0036, 0.008, 6).rotateX(Math.PI / 2).translate(sx, 0.001, 0.005), beaconFrame),
      );
    }
    cockpitLoomGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0032, 0.0036, 0.0028, 12).rotateX(Math.PI / 2).translate(0, 0.0042, 0.0025), beaconFrame),
    );
    cockpitCyanGlowGeos.push(
      inFrame(new THREE.SphereGeometry(0.0019, 8, 6).scale(1, 1, 0.6).translate(0, 0.0042, 0.0038), beaconFrame),
    );
    cockpitTiGeos.push(
      inFrame(new THREE.BoxGeometry(0.020, 0.0058, 0.0018).translate(0, -0.0046, 0.0028), beaconFrame),
    );
    for (const [rx, ry] of [[-0.023, -0.007], [0.023, -0.007], [-0.023, 0.007], [0.023, 0.007]]) {
      cockpitTiGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0016, 0.0018, 0.0024, 8).rotateX(Math.PI / 2).translate(rx, ry, 0.0028), beaconFrame),
      );
    }

    // -------------------------------------------------------------------------
    // 5. DEEP-AO SURVIVAL-CELL CARBON FLOOR, MOLDED BULKHEAD RIBS, BRAIDED BRAKE
    //    PLUMBING, MOUNTING BRACKETS & LIVE ANIMATED CNC BILLET PEDAL BOX
    // -------------------------------------------------------------------------
    // Smooth autoclave 2×2 twill carbon survival-cell floor pan + twin sleek outboard structural rails (matches ref_05, zero waffle grid!)
    cockpitWallGeos.push(
      new THREE.BoxGeometry(0.45, 0.006, 0.48).translate(0, 0.201, 0.315),
    );
    for (const kx of [-0.168, 0.168]) {
      cockpitCarbonGeos.push(
        new THREE.BoxGeometry(0.015, 0.012, 0.456).translate(kx, 0.2045, 0.312),
      );
      for (const kz of [0.16, 0.33, 0.48]) {
        cockpitTiGeos.push(new THREE.CylinderGeometry(0.0028, 0.0028, 0.0030, 6).translate(kx, 0.2115, kz));
      }
    }
    // Single clean beveled forward heel-stop bulkhead step at z = 0.500 (zero mid-floor waffle crossbars!)
    cockpitCarbonGeos.push(
      new THREE.BoxGeometry(0.38, 0.009, 0.012).translate(0, 0.205, 0.502),
    );
    // Braided stainless hydraulic brake-line plumbing hugging the carbon floor corner tightly up into brake master cylinders (zero floating tubes!)
    for (const bxOff of [0.056, 0.080]) {
      const brkLine = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.204, 0.209, 0.520),
        new THREE.Vector3(0.175, 0.209, 0.596),
        new THREE.Vector3(bxOff, 0.214, 0.626),
        new THREE.Vector3(bxOff, 0.248, 0.634),
      ]);
      cockpitBraidGeos.push(new THREE.TubeGeometry(brkLine, 16, 0.0032, 6, false));
    }

    // Sculpted quilted-Alcantara front seat-lip thigh bolster (z = 0.02..0.14)
    const seatLipBolster = buildLoftedSurface([
      { z: 0.14, cx: 0, cy: 0.207, rx: 0.185, ryTop: 0.014, ryBot: 0.008, nTop: 3.2, nBot: 3.2 },
      { z: 0.08, cx: 0, cy: 0.214, rx: 0.205, ryTop: 0.022, ryBot: 0.014, nTop: 3.0, nBot: 3.2 },
      { z: 0.02, cx: 0, cy: 0.216, rx: 0.215, ryTop: 0.024, ryBot: 0.016, nTop: 3.0, nBot: 3.2 },
    ], 16, true);
    cockpitAlcantaraGeos.push(seatLipBolster);

    // Compact dark-crimson FIA fire-extinguisher bottle with titanium mounting cradles, bands & pressure gauge
    cockpitRedGeos.push(
      new THREE.CylinderGeometry(0.021, 0.021, 0.120, 16).rotateX(Math.PI / 2).translate(-0.168, 0.224, 0.265),
      new THREE.SphereGeometry(0.021, 14, 10).scale(1, 1, 0.65).translate(-0.168, 0.224, 0.325),
      new THREE.SphereGeometry(0.021, 14, 10).scale(1, 1, 0.45).translate(-0.168, 0.224, 0.205),
    );
    cockpitTiGeos.push(
      new THREE.CylinderGeometry(0.0085, 0.011, 0.018, 12).rotateX(Math.PI / 2).translate(-0.168, 0.224, 0.344),
      new THREE.CylinderGeometry(0.0082, 0.0086, 0.005, 14).rotateX(-0.45).rotateZ(-0.35).translate(-0.162, 0.238, 0.344),
    );
    cockpitGoldGeos.push(
      new THREE.CylinderGeometry(0.006, 0.006, 0.008, 6).rotateX(Math.PI / 2).translate(-0.168, 0.224, 0.354),
    );
    cockpitCyanGlowGeos.push(
      new THREE.CylinderGeometry(0.0062, 0.0062, 0.002, 12).rotateX(-0.45).rotateZ(-0.35).translate(-0.161, 0.240, 0.343),
    );
    cockpitYellowGeos.push(
      new THREE.TorusGeometry(0.0055, 0.0012, 6, 12).rotateY(Math.PI / 2).translate(-0.156, 0.228, 0.348),
    );
    for (const bz of [0.232, 0.298]) {
      cockpitTiGeos.push(
        new THREE.TorusGeometry(0.0222, 0.0022, 6, 18).translate(-0.168, 0.224, bz),
        new THREE.BoxGeometry(0.046, 0.014, 0.010).translate(-0.168, 0.207, bz),
      );
    }
    const bottleLineCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.168, 0.224, 0.355),
      new THREE.Vector3(-0.175, 0.214, 0.455),
      new THREE.Vector3(-0.166, 0.220, 0.565),
      new THREE.Vector3(-0.158, 0.246, 0.628),
    ]);
    cockpitBraidGeos.push(new THREE.TubeGeometry(bottleLineCurve, 16, 0.0030, 6, false));

    // Dark rubberized anti-slip grip pads flanking the heel-rest
    for (const s of [-1, 1]) {
      cockpitLoomGeos.push(
        new THREE.BoxGeometry(0.064, 0.005, 0.115).translate(s * 0.095, 0.2045, 0.478),
      );
      for (let tr = 0; tr < 5; tr++) {
        cockpitLoomGeos.push(
          new THREE.BoxGeometry(0.056, 0.0028, 0.006).translate(s * 0.095, 0.208, 0.436 + tr * 0.021),
        );
      }
    }

    // Molded autoclave 2×2 carbon transverse footwell floor stiffening ribs & recessed dark silicon-carbide heel-grip pad
    // (eliminates bright silver bathmat frame; matches scuffed race-worn carbon floor in f1_monocoque_cockpit_detail_v2!)
    for (const rz of [0.295, 0.388, 0.478]) {
      cockpitCarbonGeos.push(
        new THREE.BoxGeometry(0.36, 0.0065, 0.012).translate(0, 0.203, rz),
      );
    }
    cockpitCarbonGeos.push(
      new THREE.BoxGeometry(0.224, 0.0048, 0.084).translate(0, 0.2028, 0.550),
    );
    cockpitGripTapeGeos.push(
      new THREE.BoxGeometry(0.212, 0.0038, 0.074).translate(0, 0.2058, 0.550),
    );
    for (const hx of [-0.098, 0.098]) {
      for (const hz of [0.518, 0.582]) {
        cockpitTiGeos.push(new THREE.CylinderGeometry(0.0032, 0.0034, 0.0034, 6).translate(hx, 0.2072, hz));
      }
    }
    // Floor-mounted CNC billet pedal-box pivot shaft bar, clevis pillow blocks & master-cylinder balance-bar rod
    cockpitTiGeos.push(
      new THREE.CylinderGeometry(0.0078, 0.0078, 0.210, 12).rotateZ(Math.PI / 2).translate(0, 0.212, 0.598),
      new THREE.BoxGeometry(0.015, 0.024, 0.024).translate(0.100, 0.212, 0.598),
      new THREE.BoxGeometry(0.015, 0.024, 0.024).translate(-0.100, 0.212, 0.598),
      new THREE.BoxGeometry(0.015, 0.024, 0.024).translate(0.0, 0.212, 0.598),
      // Machined balance-bar cross-shaft & dual billet master-cylinder barrels catching footwell specular highlights
      new THREE.CylinderGeometry(0.0048, 0.0048, 0.064, 10).rotateZ(Math.PI / 2).translate(0.068, 0.248, 0.608),
      new THREE.CylinderGeometry(0.0096, 0.0102, 0.032, 12).rotateX(Math.PI / 2).translate(0.056, 0.248, 0.634),
      new THREE.CylinderGeometry(0.0096, 0.0102, 0.032, 12).rotateX(Math.PI / 2).translate(0.080, 0.248, 0.634),
    );
    for (const mcx of [0.056, 0.080]) {
      cockpitGoldGeos.push(
        new THREE.CylinderGeometry(0.0060, 0.0060, 0.0060, 6).rotateX(Math.PI / 2).translate(mcx, 0.248, 0.622),
      );
    }
    cockpitGoldGeos.push(
      new THREE.CylinderGeometry(0.0102, 0.0102, 0.018, 12).rotateZ(Math.PI / 2).translate(-0.084, 0.222, 0.598),
    );
    cockpitRedGeos.push(
      new THREE.CylinderGeometry(0.0070, 0.0070, 0.012, 10).rotateZ(Math.PI / 2).translate(-0.052, 0.222, 0.598),
    );

    // Helper: build a single-draw-call vertex-colored CNC billet assembly (zero extra draw calls!)
    const buildTintedMesh = (entries, mat, name) => {
      const merged = buildMergedGeometry(entries.map(([g]) => g));
      const colBuf = new Float32Array(merged.attributes.position.count * 3);
      let off = 0;
      for (const [g, hex] of entries) {
        const c = new THREE.Color(hex);
        for (let k = 0; k < g.attributes.position.count; k++, off += 3) c.toArray(colBuf, off);
      }
      merged.setAttribute("color", new THREE.BufferAttribute(colBuf, 3));
      const m = new THREE.Mesh(merged, mat);
      m.name = "AR-01 / " + name;
      return m;
    };
    const pedalBilletMat = stdMat(0xdce4ee, {
      vertexColors: true,
      map: cockpitTex.pedalBilletMap ?? null,
      normalMap: cockpitTex.pedalBilletNormal ?? null,
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughnessMap: cockpitTex.pedalBilletRoughness ?? null,
      metalness: 0.90,
      roughness: 0.22,
      envMapIntensity: 1.25,
    });
    // Normalize ExtrudeGeometry world-meter UVs to match brushed billet grain density on boxes
    const scalePedalUvs = (geo, mul = 14.0) => {
      const uv = geo.attributes.uv;
      if (uv) {
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * mul, uv.getY(i) * mul);
      }
      return geo;
    };

    // LIVE ANIMATED Left-Foot CNC Milled Tilton/AP Billet Brake Pedal (pivots at 0.068, 0.212, 0.598 from params.brake!)
    brakePedalPivot = new THREE.Group();
    brakePedalPivot.name = "AR-01 / brake pedal";
    brakePedalPivot.position.set(0.068, 0.212, 0.598);
    const brakeTilt = 0.22;
    const placeBrakeFace = (geo) => geo.rotateX(-brakeTilt).translate(0, 0.052, -0.020);
    const brakePlateGeo = scalePedalUvs(
      buildExtrudedAero(
        [
          [-0.019, -0.042], [0.019, -0.042], [0.024, -0.035], [0.026, -0.006],
          [0.0245, 0.000], [0.027, 0.008], [0.027, 0.036], [0.021, 0.043],
          [-0.021, 0.043], [-0.027, 0.036], [-0.027, 0.008], [-0.0245, 0.000],
          [-0.026, -0.006], [-0.024, -0.035],
        ],
        0.0044,
        0.0012,
        2,
      ),
    );
    const brakeWebGeo = scalePedalUvs(
      buildExtrudedAero(
        [
          [-0.0155, -0.0365], [0.0155, -0.0365], [0.0205, -0.0305], [0.0220, 0.0315],
          [0.0170, 0.0375], [-0.0170, 0.0375], [-0.0220, 0.0315], [-0.0205, -0.0305],
        ],
        0.0040,
        0.0005,
        1,
      ),
    ).translate(0, 0, -0.0016);
    const brakeEntries = [
      // Contoured chamfered motorsport billet pedal faceplate + darkened recessed anodized backing web
      [placeBrakeFace(brakePlateGeo), 0xc8d2de],
      [placeBrakeFace(brakeWebGeo), 0x242932],
      // Crisp milled perimeter bevel catchlight rails framing the recessed dark anodized pocket
      [placeBrakeFace(new THREE.BoxGeometry(0.042, 0.0038, 0.0028).translate(0, 0.0405, -0.0038)), 0xdce4ee],
      [placeBrakeFace(new THREE.BoxGeometry(0.038, 0.0038, 0.0028).translate(0, -0.0395, -0.0038)), 0xdce4ee],
      [placeBrakeFace(new THREE.BoxGeometry(0.0036, 0.072, 0.0028).translate(-0.0242, 0.001, -0.0038)), 0xc8d2de],
      [placeBrakeFace(new THREE.BoxGeometry(0.0036, 0.072, 0.0028).translate(0.0242, 0.001, -0.0038)), 0xc8d2de],
      // Pocket-milled CNC I-beam pedal arm (dark anodized web pocket + brushed billet flanges + pivot boss)
      [new THREE.BoxGeometry(0.015, 0.076, 0.014).rotateX(-0.18).translate(0, 0.036, -0.009), 0xc8d2de],
      [new THREE.BoxGeometry(0.0162, 0.056, 0.0072).rotateX(-0.18).translate(0, 0.036, -0.009), 0x242932],
      [new THREE.CylinderGeometry(0.0115, 0.0115, 0.028, 12).rotateZ(Math.PI / 2), 0xc8d2de],
      // Anodized slate-cobalt balance-bar clevis & outer carbon heel stop lip
      [new THREE.BoxGeometry(0.040, 0.014, 0.013).translate(0, 0.036, -0.002), 0x4a76b0],
      [new THREE.BoxGeometry(0.0052, 0.078, 0.016).rotateX(-brakeTilt).translate(0.029, 0.049, -0.021), 0x242932],
      // Twin moving hydraulic master-cylinder pushrods + champagne-gold hex jam nuts
      [new THREE.CylinderGeometry(0.0040, 0.0040, 0.042, 8).rotateX(Math.PI / 2).translate(-0.012, 0.036, 0.016), 0xf4f8ff],
      [new THREE.CylinderGeometry(0.0040, 0.0040, 0.042, 8).rotateX(Math.PI / 2).translate(0.012, 0.036, 0.016), 0xf4f8ff],
      [new THREE.CylinderGeometry(0.0058, 0.0058, 0.0055, 6).rotateX(Math.PI / 2).translate(-0.012, 0.036, 0.008), 0xd8b866],
      [new THREE.CylinderGeometry(0.0058, 0.0058, 0.0055, 6).rotateX(Math.PI / 2).translate(0.012, 0.036, 0.008), 0xd8b866],
    ];
    // Crisp CNC serrated billet grip teeth bars standing proud of the dark anodized backing web
    for (let bk = 0; bk < 5; bk++) {
      const dy = -0.031 + bk * 0.0155;
      const barW = bk === 0 ? 0.036 : 0.042;
      brakeEntries.push(
        [placeBrakeFace(new THREE.BoxGeometry(barW, 0.0034, 0.0028).translate(0, dy, -0.0048)), 0xc8d2de],
        [placeBrakeFace(new THREE.BoxGeometry(barW - 0.004, 0.0014, 0.0016).translate(0, dy + 0.0005, -0.0061)), 0xf4f8ff],
      );
    }
    // Dark recessed perforated CNC lightening/grip holes seated inside dark anodized web between serrated bars
    for (const bx of [-0.0135, 0.0, 0.0135]) {
      for (const by of [-0.023, -0.0075, 0.008, 0.0235]) {
        brakeEntries.push([
          placeBrakeFace(
            new THREE.CylinderGeometry(0.0038, 0.0038, 0.0014, 10)
              .rotateX(Math.PI / 2)
              .translate(bx, by, -0.0043),
          ),
          0x0d1016,
        ]);
      }
    }
    brakePedalPivot.add(buildTintedMesh(brakeEntries, pedalBilletMat, "brake pedal billet"));
    cockpitDetailGroup.add(brakePedalPivot);

    // LIVE ANIMATED Right-Foot CNC Milled Tilton/AP Billet Throttle Pedal (pivots at -0.068, 0.212, 0.598 from params.throttle!)
    throttlePedalPivot = new THREE.Group();
    throttlePedalPivot.name = "AR-01 / throttle pedal";
    throttlePedalPivot.position.set(-0.068, 0.212, 0.598);
    const throtTilt = 0.24;
    const placeThrotFace = (geo) => geo.rotateX(-throtTilt).translate(0, 0.054, -0.015);
    const throtPlateGeo = scalePedalUvs(
      buildExtrudedAero(
        [
          [-0.0155, -0.045], [0.0175, -0.045], [0.0205, -0.038], [0.0195, -0.006],
          [0.0180, 0.002], [0.0195, 0.010], [0.0185, 0.040], [0.0135, 0.046],
          [-0.0135, 0.046], [-0.0185, 0.040], [-0.0195, 0.010], [-0.0180, 0.002],
          [-0.0195, -0.006], [-0.0205, -0.038],
        ],
        0.0040,
        0.0011,
        2,
      ),
    );
    const throtWebGeo = scalePedalUvs(
      buildExtrudedAero(
        [
          [-0.0125, -0.0395], [0.0145, -0.0395], [0.0165, -0.0335], [0.0155, 0.0355],
          [0.0110, 0.0405], [-0.0110, 0.0405], [-0.0155, 0.0355], [-0.0165, -0.0335],
        ],
        0.0038,
        0.0005,
        1,
      ),
    ).translate(0, 0, -0.0015);
    const throttleEntries = [
      // Contoured chamfered billet accelerator faceplate + darkened recessed anodized backing web
      [placeThrotFace(throtPlateGeo), 0xc8d2de],
      [placeThrotFace(throtWebGeo), 0x242932],
      // Crisp milled perimeter bevel catchlight rails framing recessed anodized pocket
      [placeThrotFace(new THREE.BoxGeometry(0.028, 0.0034, 0.0026).translate(0, 0.0435, -0.0036)), 0xdce4ee],
      [placeThrotFace(new THREE.BoxGeometry(0.034, 0.0034, 0.0026).translate(0.001, -0.0425, -0.0036)), 0xdce4ee],
      [placeThrotFace(new THREE.BoxGeometry(0.0032, 0.078, 0.0026).translate(-0.0176, 0.000, -0.0036)), 0xc8d2de],
      [placeThrotFace(new THREE.BoxGeometry(0.0032, 0.078, 0.0026).translate(0.0176, 0.000, -0.0036)), 0xc8d2de],
      // Pocket-milled CNC I-beam arm + pivot boss + dark anodized outer guide lip + pushrod
      [new THREE.BoxGeometry(0.012, 0.078, 0.011).rotateX(-0.20).translate(0, 0.038, -0.005), 0xc8d2de],
      [new THREE.BoxGeometry(0.0132, 0.058, 0.0058).rotateX(-0.20).translate(0, 0.038, -0.005), 0x242932],
      [new THREE.CylinderGeometry(0.010, 0.010, 0.024, 12).rotateZ(Math.PI / 2), 0xc8d2de],
      [new THREE.BoxGeometry(0.0044, 0.082, 0.015).rotateX(-throtTilt).translate(-0.022, 0.052, -0.016), 0x242932],
      [new THREE.CylinderGeometry(0.0034, 0.0034, 0.038, 8).rotateX(Math.PI / 2).translate(0, 0.034, 0.018), 0xf4f8ff],
    ];
    for (let tk = 0; tk < 5; tk++) {
      const dy = -0.033 + tk * 0.0168;
      throttleEntries.push(
        [placeThrotFace(new THREE.BoxGeometry(0.030, 0.0030, 0.0026).translate(0, dy, -0.0046)), 0xc8d2de],
        [placeThrotFace(new THREE.BoxGeometry(0.026, 0.0013, 0.0015).translate(0, dy + 0.0004, -0.0058)), 0xf4f8ff],
      );
    }
    for (const ty of [-0.0245, -0.008, 0.0085, 0.0255]) {
      throttleEntries.push([
        placeThrotFace(
          new THREE.CylinderGeometry(0.0040, 0.0040, 0.0014, 10)
            .rotateX(Math.PI / 2)
            .translate(0, ty, -0.0041),
        ),
        0x0d1016,
      ]);
    }
    throttlePedalPivot.add(buildTintedMesh(throttleEntries, pedalBilletMat, "throttle pedal billet"));
    cockpitDetailGroup.add(throttlePedalPivot);

    // P2-1: Compact sculpted F1 twin-pronged carbon/titanium aero pitot mast (y = 0.398, h = 0.044)
    // with beveled aerodynamic base footplate & twin horizontal L-tip static/sideslip probes
    cockpitCarbonGeos.push(
      // Beveled tear-drop carbon mounting footplate seated flush on nose vanity cowl
      new THREE.CylinderGeometry(0.0085, 0.0115, 0.006, 12).scale(0.68, 1.0, 1.75).translate(0, 0.376, 1.04),
      // Swept airfoil carbon mast blade (compact h = 0.044 centered at y = 0.398)
      new THREE.BoxGeometry(0.0044, 0.044, 0.018).rotateX(-0.18).translate(0, 0.398, 1.040),
      // Tapered probe hub collar at mast tip
      new THREE.CylinderGeometry(0.0036, 0.0044, 0.014, 10).rotateX(Math.PI / 2).translate(0, 0.418, 1.044),
    );
    cockpitTiGeos.push(
      // Primary horizontal L-tip total-pressure titanium pitot tube
      new THREE.CylinderGeometry(0.0018, 0.0024, 0.056, 10).rotateX(Math.PI / 2).translate(0, 0.418, 1.072),
      // Secondary stepped twin-prong sideslip sensor L-tube slightly below & forward
      new THREE.CylinderGeometry(0.0014, 0.0019, 0.042, 8).rotateX(Math.PI / 2).translate(0, 0.406, 1.064),
      new THREE.BoxGeometry(0.0030, 0.014, 0.006).translate(0, 0.412, 1.046),
      // Horizontal titanium Kiel/pitot sensor cross-bar + twin fine aerodynamic micro-vanes at x = ±0.011
      new THREE.BoxGeometry(0.022, 0.0020, 0.0026).translate(0, 0.417, 1.048),
      new THREE.CylinderGeometry(0.0010, 0.0013, 0.016, 8).rotateX(Math.PI / 2).translate(-0.011, 0.417, 1.055),
      new THREE.CylinderGeometry(0.0010, 0.0013, 0.016, 8).rotateX(Math.PI / 2).translate(0.011, 0.417, 1.055),
      new THREE.BoxGeometry(0.0012, 0.0064, 0.0072).translate(-0.011, 0.417, 1.048),
      new THREE.BoxGeometry(0.0012, 0.0064, 0.0072).translate(0.011, 0.417, 1.048),
    );
    cockpitGoldGeos.push(
      new THREE.TorusGeometry(0.0026, 0.0008, 6, 12).translate(0, 0.418, 1.052),
    );

    // Single merged draw call per material (12 static batches + 4 plaques/consoles/LEDs + 2 animated pedals = 18 total!)
    const addCockpitBatch = (geos, mat, name) => {
      if (!geos.length) return;
      const m = new THREE.Mesh(buildMergedGeometry(geos), mat);
      if (name) m.name = "AR-01 / " + name;
      cockpitDetailGroup.add(m);
    };
    addCockpitBatch(cockpitWallGeos, bulkheadMat, "cockpit carbon tub");
    addCockpitBatch(cockpitCarbonGeos, cockpitCarbonTrimMat, "cockpit carbon trim");
    addCockpitBatch(cockpitTiGeos, cockpitTiMat, "cockpit titanium hardware");
    addCockpitBatch(cockpitGoldGeos, cockpitGoldMat, "cockpit gold anodized");
    addCockpitBatch(cockpitRedGeos, cockpitRedMat, "cockpit crimson anodized");
    addCockpitBatch(cockpitBlueGeos, cockpitBlueMat, "cockpit blue anodized");
    addCockpitBatch(cockpitYellowGeos, fiaYellowMat, "cockpit fia safety");
    addCockpitBatch(cockpitAlcantaraGeos, alcantaraMat, "cockpit alcantara");
    addCockpitBatch(cockpitLoomGeos, loomMat, "cockpit wiring looms");
    addCockpitBatch(cockpitKaptonGeos, kaptonLoomMat, "cockpit kapton harness");
    addCockpitBatch(cockpitGripTapeGeos, gripTapeMat, "cockpit heel grip tape");
    addCockpitBatch(cockpitBraidGeos, braidMat, "cockpit braided lines");
    addCockpitBatch(cockpitCyanGlowGeos, consoleGlowCyanMat, "cockpit cyan accents");
    addCockpitBatch(cockpitAmberGlowGeos, consoleGlowAmberMat, "cockpit amber accents");

    // Recessed cockpit switches, wiring looms, pedals & bezels inside the carbon tub use SSAO + sun contact shadows (saves ~22 shadow-pass draw calls/frame)
    cockpitDetailGroup.traverse((o) => { if (o.isMesh || o.isInstancedMesh) { o.castShadow = false; o.userData.skipShadowCast = true; } });
    group.add(cockpitDetailGroup);
  }

  const steerWheel = new THREE.Group();
  steerWheel.name = "AR-01 / rim";
  const tireLeds = [];
  const shiftPaddles = [];
  const shiftFingers = [];
  let shiftBar, lastShiftMask = -1;
  // Unified with HUD (1500–7500 RPM): 0 LEDs at 900 RPM idle;
  // 5 Green (1500–5400) -> 5 Amber (5400–6400) -> 5 Red (6400–7200); all 15 flash cyan at >= 7200 RPM
  const shiftColors = [0x1af064, 0xffc438, 0xff3624].map(c => new THREE.Color(c));
  const shiftFlashColor = new THREE.Color(0x19e8ff);
  const shiftPitAmberColor = new THREE.Color(0xffb624);
  const shiftThresholds = [
    1500, 2280, 3060, 3840, 4620,
    5400, 5600, 5800, 6000, 6200,
    6400, 6560, 6720, 6880, 7040,
  ];
  let oled = null;

  if (!isRival) {
    if (useHeroWheel) {
      // High-detail Meshy PBR Carbon & Alcantara F1 Steering Wheel
      // Front faceplate faces +Z in the GLB -> rotate Y by PI so it faces driver (-Z).
      const heroWheel = heroAssets.f1Wheel.scene.clone(true);
      heroWheel.name = "AR-01 / hero wheel";
      const heroWheelMatCache = new Map();
      heroWheel.traverse((n) => {
        if (!n.isMesh) return;
        const src = n.material;
        if (src && typeof THREE.MeshPhysicalMaterial === "function") {
          let wheelPhys = heroWheelMatCache.get(src);
          if (!wheelPhys) {
            wheelPhys = new THREE.MeshPhysicalMaterial({
              color: 0xd8dce4,
              map: src.map ?? null,
              normalMap: src.normalMap ?? null,
              normalScale: new THREE.Vector2(1.05, 1.05),
              roughnessMap: src.roughnessMap ?? null,
              metalnessMap: src.metalnessMap ?? null,
              roughness: src.roughness ?? 0.40,
              metalness: src.metalness ?? 0.28,
              clearcoat: 0.58,
              clearcoatRoughness: 0.16,
              sheen: 0.65,
              sheenRoughness: 0.74,
              sheenColor: new THREE.Color(0x768092),
              envMapIntensity: 1.25,
            });
            // Smooth carbon faceplate gets crisp satin-gloss clearcoat & 0 sheen; Alcantara grips get 0 clearcoat & velvet sheen!
            wheelPhys.customProgramCacheKey = () => "apex_hero_wheel_suede_2026_v3";
            wheelPhys.onBeforeCompile = (shader) => {
              shader.uniforms.uCockpitNightFill = cockpitNightFill;
              shader.uniforms.uShiftGlowCol = shiftGlowCol;
              shader.vertexShader =
                "varying vec3 vWheelLocalPos;\n" +
                shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvWheelLocalPos = position;");
              shader.fragmentShader =
                "uniform float uCockpitNightFill;\nuniform vec3 uShiftGlowCol;\nvarying vec3 vWheelLocalPos;\n" +
                shader.fragmentShader
                  .replace(
                    "#include <lights_physical_fragment>",
                    `#include <lights_physical_fragment>
                    float whSuedeMask = smoothstep(0.28, 0.54, roughnessFactor);
                    #ifdef USE_CLEARCOAT
                      material.clearcoat *= (1.0 - whSuedeMask);
                    #endif
                    #ifdef USE_SHEEN
                      material.sheenColor *= whSuedeMask;
                    #endif`,
                  )
                  .replace(
                    "#include <emissivemap_fragment>",
                    `#include <emissivemap_fragment>
                    if (uCockpitNightFill > 0.001 || dot(uShiftGlowCol, uShiftGlowCol) > 1e-5) {
                      float whD = length(vWheelLocalPos - vec3(0.0, 0.04, 0.02));
                      float whFall = exp(-whD * whD * 22.0);
                      totalEmissiveRadiance += (diffuseColor.rgb * 0.55 + vec3(0.010, 0.013, 0.017)) * vec3(0.84, 0.94, 1.08) * (uCockpitNightFill * (0.45 + 0.35 * whFall));
                      totalEmissiveRadiance += (diffuseColor.rgb * 0.65 + vec3(0.012, 0.015, 0.018)) * uShiftGlowCol * (0.24 * whFall);
                    }`,
                  );
              applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
            };
            heroWheelMatCache.set(src, wheelPhys);
          }
          n.material = wheelPhys;
        }
      });
      // Merge static sub-meshes inside heroWheel sharing the same material (collapses ~20 GLB button/grip draws -> 1-2 draws!)
      heroWheel.updateMatrixWorld(true);
      const hwInv = new THREE.Matrix4().copy(heroWheel.matrixWorld).invert();
      const hwRel = new THREE.Matrix4();
      const hwBuckets = new Map();
      const hwLeaves = [];
      heroWheel.traverse((n) => {
        if (n.isMesh && !n.isInstancedMesh && !n.children.length && n.geometry?.attributes?.position && n.material && !Array.isArray(n.material) && !n.material.transparent) {
          hwLeaves.push(n);
        }
      });
      for (let i = 0; i < hwLeaves.length; i++) {
        const n = hwLeaves[i];
        hwRel.multiplyMatrices(hwInv, n.matrixWorld);
        if (hwRel.determinant() <= 1e-8) continue;
        let b = hwBuckets.get(n.material);
        if (!b) { b = []; hwBuckets.set(n.material, b); }
        b.push({ mesh: n, mat4: hwRel.clone() });
      }
      for (const [mat, items] of hwBuckets) {
        if (items.length < 2) continue;
        const geos = [];
        for (let i = 0; i < items.length; i++) {
          const g = items[i].mesh.geometry.clone();
          g.applyMatrix4(items[i].mat4);
          geos.push(g);
          items[i].mesh.parent?.remove(items[i].mesh);
        }
        const mergedHw = new THREE.Mesh(buildMergedGeometry(geos), mat);
        mergedHw.name = "AR-01 / hero wheel body";
        heroWheel.add(mergedHw);
      }
      heroWheel.rotation.y = Math.PI;
      heroWheel.position.set(0, -0.008, 0.004);
      heroWheel.scale.setScalar(0.96);
      steerWheel.add(heroWheel);

      // Precision true-scale dark-gunmetal CNC knurled rotary encoder crowns with crisp anodized accent rings (matches ref_04!)
      if (!translucent) {
        const whTiGeos = [];
        const whDarkBezelGeos = [];
        const whAnodizedSpecs = [
          [0.0365, -0.0175, -0.0266, 0x9c1e1b, 0.35],  // Upper-left anodized crimson accent ring (matches Meshy red dial!)
          [-0.0365, -0.0175, -0.0266, 0x1c78b4, -0.42], // Upper-right anodized cyan accent ring (matches Meshy cyan dial!)
          [0.0260, -0.0565, -0.0266, 0x9aa4b2, 0.18],   // Lower-left brushed titanium accent ring (matches Meshy silver dial!)
          [-0.0260, -0.0565, -0.0266, 0xc0983a, -0.25], // Lower-right champagne-gold accent ring (matches Meshy gold dial!)
        ];
        const whDialMat = stdMat(0xffffff, {
          vertexColors: true,
          metalness: 0.88,
          roughness: 0.24,
          envMapIntensity: 1.25,
        });
        const whDialEntries = [];
        for (const [dx, dy, dz, hex, pAng] of whAnodizedSpecs) {
          const r = 0.0086;
          // Dark bead-blasted gunmetal CNC barrel + sleek metallic anodized accent collar ring (zero candy-colored caps!)
          whDialEntries.push(
            [new THREE.CylinderGeometry(r * 0.90, r * 0.98, 0.0062, 20).rotateX(Math.PI / 2).translate(dx, dy, dz), 0x262c36],
            [new THREE.CylinderGeometry(r * 0.62, r * 0.64, 0.0068, 16).rotateX(Math.PI / 2).translate(dx, dy, dz - 0.0004), 0x161a22],
            [new THREE.TorusGeometry(r * 1.04, 0.0014, 6, 20).translate(dx, dy, dz + 0.0016), hex],
          );
          // 16 fine precision radial CNC knurling ridges around the gunmetal crown
          for (let fk = 0; fk < 16; fk++) {
            const fa = (fk / 16) * Math.PI * 2;
            whDialEntries.push([
              new THREE.BoxGeometry(0.0010, 0.0010, 0.0052)
                .rotateZ(fa)
                .translate(dx + Math.cos(fa) * (r * 0.94), dy + Math.sin(fa) * (r * 0.94), dz - 0.0002),
              0x4c5666,
            ]);
          }
          // Crisp razor-thin silver machined index pointer bar across crown face
          whTiGeos.push(
            new THREE.BoxGeometry(0.0014, r * 1.02, 0.0014)
              .rotateZ(pAng)
              .translate(dx - Math.sin(pAng) * (r * 0.22), dy + Math.cos(pAng) * (r * 0.22), dz - 0.0038),
          );
        }
        const mergedDials = buildMergedGeometry(whDialEntries.map(([g]) => g));
        const dColBuf = new Float32Array(mergedDials.attributes.position.count * 3);
        let dOff = 0;
        for (const [g, hex] of whDialEntries) {
          const c = new THREE.Color(hex);
          for (let k = 0; k < g.attributes.position.count; k++, dOff += 3) c.toArray(dColBuf, dOff);
        }
        mergedDials.setAttribute("color", new THREE.BufferAttribute(dColBuf, 3));
        const whDialsMesh = new THREE.Mesh(mergedDials, whDialMat);
        whDialsMesh.name = "AR-01 / wheel rotary crowns";
        steerWheel.add(whDialsMesh);

        // Live central MFD page-selector rotary encoder crown pivot (clicks visibly ±22.5° on mfdPage change!)
        const mfdDialPivot = new THREE.Group();
        mfdDialPivot.name = "AR-01 / mfd dial";
        mfdDialPivot.position.set(0, -0.036, -0.0258);
        const mfdDialEntries = [
          [new THREE.CylinderGeometry(0.0076, 0.0084, 0.0064, 18).rotateX(Math.PI / 2), 0x242a34],
          [new THREE.CylinderGeometry(0.0052, 0.0054, 0.0070, 14).rotateX(Math.PI / 2).translate(0, 0, -0.0004), 0x141820],
          [new THREE.TorusGeometry(0.0088, 0.0013, 6, 18).translate(0, 0, 0.0015), 0x19d8e8],
        ];
        const mfdDialGeo = buildMergedGeometry(mfdDialEntries.map(([g]) => g));
        const mfdColBuf = new Float32Array(mfdDialGeo.attributes.position.count * 3);
        let mfdOff = 0;
        for (const [g, hex] of mfdDialEntries) {
          const c = new THREE.Color(hex);
          for (let k = 0; k < g.attributes.position.count; k++, mfdOff += 3) c.toArray(mfdColBuf, mfdOff);
        }
        mfdDialGeo.setAttribute("color", new THREE.BufferAttribute(mfdColBuf, 3));
        mfdDialPivot.add(
          new THREE.Mesh(mfdDialGeo, whDialMat),
          new THREE.Mesh(new THREE.BoxGeometry(0.0018, 0.0092, 0.0018).translate(0, 0.0022, -0.0038), titaniumMat),
        );
        steerWheel.add(mfdDialPivot);
        group.userData.mfdDialPivot = mfdDialPivot;

        // Recessed chamfered OLED anti-glare bezel frame (0.091 × 0.047 at y = 0.037, z = -0.0176)
        whDarkBezelGeos.push(
          new THREE.BoxGeometry(0.097, 0.0032, 0.0042).translate(0, 0.037 + 0.0246, -0.0180),
          new THREE.BoxGeometry(0.097, 0.0032, 0.0042).translate(0, 0.037 - 0.0246, -0.0180),
          new THREE.BoxGeometry(0.0032, 0.052, 0.0042).translate(-0.0472, 0.037, -0.0180),
          new THREE.BoxGeometry(0.0032, 0.052, 0.0042).translate(0.0472, 0.037, -0.0180),
        );
        // 8 recessed stainless titanium faceplate Torx screws around the wheel carbon faceplate
        for (const [sx, sy, sz] of [
          [-0.068, 0.056, -0.0186], [0.068, 0.056, -0.0186],
          [-0.072, 0.012, -0.0186], [0.072, 0.012, -0.0186],
          [-0.064, -0.046, -0.0188], [0.064, -0.046, -0.0188],
          [-0.012, -0.072, -0.0188], [0.012, -0.072, -0.0188],
        ]) {
          whTiGeos.push(
            new THREE.CylinderGeometry(0.0024, 0.0026, 0.0026, 6).rotateX(Math.PI / 2).translate(sx, sy, sz),
          );
        }
        steerWheel.add(
          new THREE.Mesh(buildMergedGeometry(whTiGeos), titaniumMat),
          new THREE.Mesh(buildMergedGeometry(whDarkBezelGeos), cockpitCarbonTrimMat),
        );
      }

      // 4 Tire thermal/lock LEDs seated neatly inside the Meshy wheel's left/right LED pods
      for (let i = 0; i < 4; ++i) {
        const mat = stdMat(0x18191d, { emissive: 0x1685ff });
        const led = new THREE.Mesh(new THREE.BoxGeometry(0.0045, 0.011, 0.004), mat);
        led.name = "AR-01 / tread " + ["FR", "FL", "RR", "RL"][i];
        led.position.set(i % 2 ? 0.055 : -0.055, i < 2 ? 0.053 : 0.038, -0.0202);
        steerWheel.add(led);
        tireLeds.push(mat);
      }

      // Live 512×256 OLED Telemetry Display under recessed anti-glare optical cockpit glass
      oled = createOledDisplay();
      const oledMat = oled
        ? (typeof THREE.MeshPhysicalMaterial === "function"
            ? new THREE.MeshPhysicalMaterial({
                color: 0x05080c,
                roughness: 0.08,
                metalness: 0.05,
                clearcoat: 1.0,
                clearcoatRoughness: 0.06,
                envMapIntensity: 0.85,
                emissiveMap: oled.tex,
                emissive: new THREE.Color(0xffffff),
                emissiveIntensity: 1.18,
                toneMapped: false,
              })
            : new THREE.MeshBasicMaterial({ map: oled.tex }))
        : stdMat(0x091a26, { emissive: CYAN_HEX, emissiveIntensity: 0.45 });
      if (oled && oledMat.isMeshPhysicalMaterial) {
        oledMat.customProgramCacheKey = () => "apex_oled_antiglare_2026";
        oledMat.onBeforeCompile = (shader) => {
          shader.fragmentShader = shader.fragmentShader
            .replace(
              "#include <emissivemap_fragment>",
              `#include <emissivemap_fragment>
              #ifdef USE_EMISSIVEMAP
                // Subtle 3-line RGB OLED subpixel matrix micro-grid (fwidth-attenuated -> tactile close-up, zero moiré afar!)
                vec2 oledPx = vEmissiveMapUv * vec2(512.0, 256.0);
                float oledGridAA = 1.0 - smoothstep(0.35, 1.15, max(length(fwidth(oledPx.x)), length(fwidth(oledPx.y))));
                if (oledGridAA > 0.01) {
                  float subU = fract(oledPx.x);
                  float subV = fract(oledPx.y);
                  vec3 subMask = vec3(
                    smoothstep(0.02, 0.14, subU) * (1.0 - smoothstep(0.28, 0.36, subU)),
                    smoothstep(0.34, 0.44, subU) * (1.0 - smoothstep(0.62, 0.70, subU)),
                    smoothstep(0.66, 0.76, subU) * (1.0 - smoothstep(0.92, 0.99, subU))
                  );
                  float scanGap = 0.84 + 0.16 * smoothstep(0.06, 0.22, subV) * (1.0 - smoothstep(0.84, 0.96, subV));
                  totalEmissiveRadiance *= mix(vec3(1.0), (0.78 + 0.34 * subMask) * scanGap, oledGridAA * 0.42);
                }
              #endif`,
            )
            .replace(
              "#include <lights_fragment_end>",
              `#include <lights_fragment_end>
              float oledNdv = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
              float oledArFres = pow(1.0 - oledNdv, 3.0);
              float oledAntiGlare = mix(0.28, 1.0, oledArFres);
              reflectedLight.indirectSpecular *= oledAntiGlare;
              reflectedLight.directSpecular *= mix(0.32, 0.92, oledArFres);
              #ifdef USE_CLEARCOAT
                clearcoatSpecularIndirect *= oledAntiGlare * vec3(0.92, 1.04, 1.02);
                clearcoatSpecularDirect *= mix(0.34, 0.94, oledArFres);
              #endif`,
            );
        };
      }
      const oledScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.091, 0.047), oledMat);
      oledScreen.name = "AR-01 / oled";
      oledScreen.rotation.y = Math.PI;
      oledScreen.position.set(0, 0.037, -0.0176);
      steerWheel.add(oledScreen);

      // 15 Live RGB Shift LEDs mapped directly onto the Meshy wheel's top shift-light bar
      const lens = stdMat(0x12161e, { roughness: 0.16, metalness: 0.12 });
      const led = new THREE.CylinderGeometry(0.0029, 0.0029, 0.004, 12).rotateX(Math.PI / 2);
      lens.customProgramCacheKey = () => "apex_shift_led_lens_2026";
      lens.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <color_fragment>", "")
          .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance = vColor.rgb;");
      };
      shiftBar = new THREE.InstancedMesh(led, lens, 15);
      shiftBar.name = "AR-01 / shift lights";
      steerWheel.add(shiftBar);
      const transform = new THREE.Matrix4();
      for (let k = 0; k < 15; k++) {
        const t = k / 14 - 0.5;
        transform.makeTranslation((7 - k) * 0.0063, 0.0715 - t * t * 0.004, -0.0205);
        shiftBar.setMatrixAt(k, transform);
      }

      // Tactile contoured rear carbon rocker shift paddles + lower dual-clutch paddles & billet magnetic actuators
      for (const s of [-1, 1]) {
        const swBox = new THREE.Mesh(
          buildMergedGeometry([
            new THREE.BoxGeometry(0.022, 0.030, 0.015),
            new THREE.CylinderGeometry(0.0046, 0.0046, 0.012, 10).rotateX(Math.PI / 2).translate(s * 0.004, 0.006, 0.008),
          ]),
          cockpitCarbonTrimMat,
        );
        swBox.position.set(s * 0.056, 0.012, 0.017);
        const swPin = new THREE.Mesh(
          buildMergedGeometry([
            new THREE.CylinderGeometry(0.0030, 0.0030, 0.034, 8),
            new THREE.CylinderGeometry(0.0052, 0.0052, 0.006, 6).translate(0, 0.016, 0),
          ]),
          titaniumMat,
        );
        swPin.position.set(s * 0.060, 0.012, 0.020);
        steerWheel.add(swBox, swPin);

        const paddlePivot = new THREE.Group();
        paddlePivot.name = "AR-01 / " + (s > 0 ? "left" : "right") + " paddle";
        paddlePivot.position.set(s * 0.060, 0.012, 0.020);
        // Sculpted curved fingertip carbon rocker blade + milled rib + lower dual-clutch bite paddle
        const paddleGeo = buildMergedGeometry([
          new THREE.BoxGeometry(0.056, 0.024, 0.0045).translate(s * 0.028, 0, 0),
          new THREE.BoxGeometry(0.014, 0.028, 0.0055).rotateY(-s * 0.24).translate(s * 0.054, 0, -0.002),
          new THREE.BoxGeometry(0.042, 0.005, 0.0075).translate(s * 0.022, 0, 0.0025),
        ]);
        const blade = new THREE.Mesh(paddleGeo, cockpitCarbonTrimMat);
        paddlePivot.add(blade);
        const baseYaw = s * 0.16;
        paddlePivot.rotation.y = baseYaw;
        steerWheel.add(paddlePivot);
        shiftPaddles.push({ side: s, pivot: paddlePivot, baseYaw });

        // Lower secondary carbon dual-clutch launch paddle
        const clutchBlade = new THREE.Mesh(
          new THREE.BoxGeometry(0.044, 0.016, 0.004).rotateY(s * 0.18),
          cockpitCarbonTrimMat,
        );
        clutchBlade.position.set(s * 0.078, -0.022, 0.020);
        steerWheel.add(clutchBlade);
      }
    } else {
    // Sculpted beveled butterfly carbon steering wheel faceplate
    const swPts = [
      [-0.145, 0.062], [-0.075, 0.078], [0.075, 0.078], [0.145, 0.062],
      [0.162, 0.015], [0.155, -0.056], [0.115, -0.078], [0.062, -0.058],
      [-0.062, -0.058], [-0.115, -0.078], [-0.155, -0.056], [-0.162, 0.015],
    ];
    const swPlateGeo = buildExtrudedAero(swPts, 0.020, 0.005, 2);
    const faceprint = translucent ? null : makeCanvas(1024, 512);
    let plateMat = carbonSatin;
    if (faceprint && carbonTex.map) {
      const { ctx, cv } = faceprint;
      ctx.fillStyle = ctx.createPattern(carbonTex.map.image, "repeat");
      ctx.fillRect(0,0,1024,512);
      ctx.fillStyle = "rgba(9,12,17,.62)";
      ctx.fillRect(0,0,1024,512);
      const x = m => 512 - m * 3000;
      const y = m => 256 - m * 3000;
      ctx.strokeStyle = "#adb5be";
      ctx.lineWidth = 2;
      ctx.strokeRect(x(.105), y(.069), 630, 95);
      ctx.fillStyle = "#08090c";
      ctx.fillRect(x(.104), y(.068), 624, 89);
      ctx.fillStyle = "#edf1fa";
      ctx.textAlign = "center";
      ctx.font = "900 italic 32px Arial,sans-serif";
      ctx.fillText("APEX", 512, y(-.049));
      ctx.font = "800 21px Arial,sans-serif";
      for (const sign of [1,-1]) {
        ctx.fillText(sign > 0 ? "PIT" : "RAD", x(.094*sign), y(-.002));
        ctx.fillText(sign > 0 ? "−" : "+", x(.094*sign), y(-.046));
        for (let j = 0; j < 12; j++) {
          const a = Math.PI * j / 6;
          const nx = .056 * sign + Math.cos(a) * .017;
          const ny = -.051 + Math.sin(a) * .017;
          ctx.fillRect(x(nx)-2,y(ny)-2,4,4);
        }
      }
      const texture = new THREE.CanvasTexture(cv);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 4;
      plateMat = stdMat(0xffffff, {
        map: texture,
        roughness: 0.57,
        metalness: 0.15,
        emissive: new THREE.Color(0x5a7488),
        emissiveIntensity: 0.0,
      });
      plateMat.customProgramCacheKey = () => "apex_proc_wheel_plate_atmo_2026";
      plateMat.onBeforeCompile = (shader) => {
        shader.uniforms.uShiftGlowCol = shiftGlowCol;
        shader.vertexShader =
          "varying vec3 vPlatePos;\n" +
          shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvPlatePos = position;");
        shader.fragmentShader =
          "uniform vec3 uShiftGlowCol;\nvarying vec3 vPlatePos;\n" +
          shader.fragmentShader.replace(
            "#include <emissivemap_fragment>",
            `#include <emissivemap_fragment>
            if (dot(uShiftGlowCol, uShiftGlowCol) > 1e-5) {
              float plD = length(vPlatePos - vec3(0.0, 0.04, -0.018));
              totalEmissiveRadiance += (diffuseColor.rgb * 0.60 + vec3(0.010, 0.012, 0.016)) * uShiftGlowCol * (0.22 * exp(-plD * plD * 22.0));
            }`,
          );
        applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
      };
      cockpitNightMats.push({ mat: plateMat, peak: 0.040 });
      const { position, uv } = swPlateGeo.attributes;
      for (let k = 0; k < position.count; ++k) {
        uv.setXY(k, x(position.getX(k))/1024, 1-y(position.getY(k))/512);
      }
    }
    steerWheel.add(new THREE.Mesh(swPlateGeo, plateMat));

    // Ergonomic sculpted left & right Alcantara/rubber hand grips + rear carbon shift paddles
    const gripMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
      ? new THREE.MeshPhysicalMaterial({
          color: 0x1b1e25,
          roughness: 0.94,
          metalness: 0.04,
          sheen: 0.65,
          sheenRoughness: 0.74,
          sheenColor: new THREE.Color(0x4a5262),
          emissive: new THREE.Color(0x5a7488),
          emissiveIntensity: 0.0,
          envMapIntensity: 0.24,
        })
      : stdMat(0x1b1e25, { roughness: 0.94, metalness: 0.04 });
    if (!translucent) {
      gripMat.customProgramCacheKey = () => "apex_proc_wheel_grip_atmo_2026";
      gripMat.onBeforeCompile = (shader) => {
        shader.uniforms.uShiftGlowCol = shiftGlowCol;
        shader.vertexShader =
          "varying vec3 vGripPos;\n" +
          shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvGripPos = position;");
        shader.fragmentShader =
          "uniform vec3 uShiftGlowCol;\nvarying vec3 vGripPos;\n" +
          shader.fragmentShader.replace(
            "#include <emissivemap_fragment>",
            `#include <emissivemap_fragment>
            if (dot(uShiftGlowCol, uShiftGlowCol) > 1e-5) {
              float gpD = length(vGripPos - vec3(0.0, 0.04, -0.018));
              totalEmissiveRadiance += (diffuseColor.rgb * 0.65 + vec3(0.008, 0.010, 0.014)) * uShiftGlowCol * (0.20 * exp(-gpD * gpD * 18.0));
            }`,
          );
        applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
      };
      cockpitNightMats.push({ mat: gripMat, peak: 0.032 });
    }
    for (const s of [-1, 1]) {
      const gCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * 0.132, 0.058, -0.003),
        new THREE.Vector3(s * 0.152, 0.012, -0.006),
        new THREE.Vector3(s * 0.144, -0.042, -0.004),
        new THREE.Vector3(s * 0.116, -0.068, -0.002),
      ]);
      steerWheel.add(new THREE.Mesh(new THREE.TubeGeometry(gCurve, 12, 0.0175, 8, false), gripMat));

      // Tactile sculpted rear carbon shift paddle + billet magnetic microswitch housing + lower dual-clutch paddle
      if (!translucent) {
        const swBox = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.030, 0.015), cockpitCarbonTrimMat);
        swBox.position.set(s * 0.062, 0.015, 0.018);
        const swPin = new THREE.Mesh(new THREE.CylinderGeometry(0.0030, 0.0030, 0.034, 8), titaniumMat);
        swPin.position.set(s * 0.066, 0.015, 0.022);
        const clutchBlade = new THREE.Mesh(
          new THREE.BoxGeometry(0.044, 0.016, 0.004).rotateY(s * 0.18),
          cockpitCarbonTrimMat,
        );
        clutchBlade.position.set(s * 0.082, -0.020, 0.022);
        steerWheel.add(swBox, swPin, clutchBlade);
      }
      const paddlePivot = new THREE.Group();
      paddlePivot.name = "AR-01 / " + (s > 0 ? "left" : "right") + " paddle";
      paddlePivot.position.set(s * 0.066, 0.015, 0.022);
      const paddle = new THREE.Mesh(
        buildMergedGeometry([
          new THREE.BoxGeometry(0.058, 0.024, 0.0048).translate(s * 0.029, 0, 0),
          new THREE.BoxGeometry(0.014, 0.028, 0.0055).rotateY(-s * 0.24).translate(s * 0.055, 0, -0.002),
        ]),
        cockpitCarbonTrimMat,
      );
      paddlePivot.add(paddle);
      const baseYaw = s * 0.18;
      paddlePivot.rotation.y = baseYaw;
      steerWheel.add(paddlePivot);
      shiftPaddles.push({ side: s, pivot: paddlePivot, baseYaw });
    }

    // 6 multi-color miniature anodized rotary encoders & pushbuttons (facing driver -Z)
    const knobColors = [0x19e8d8, 0xff3228, 0xffcc22, 0xf2f6fa, 0x1de868, 0xff7a18];
    const knobPos = [
      [0.094, 0.019], [0.094, -0.022], [0.056, -0.051],
      [-0.094, 0.019], [-0.094, -0.022], [-0.056, -0.051],
    ];
    const collars = [], fasteners = [];
    const knobGeo = new THREE.CylinderGeometry(0.0105, 0.0095, 0.014, 18);
    knobGeo.rotateX(Math.PI / 2);
    for (let i = 0; i < knobPos.length; i++) {
      const km = stdMat(knobColors[i], { metalness:.18, roughness:.31, emissive:knobColors[i], emissiveIntensity:.085 });
      const knob = new THREE.Mesh(knobGeo, km);
      const [x,y] = knobPos[i];
      knob.position.set(x, y, -.022);
      collars.push(new THREE.TorusGeometry(.012, .0026, 6, 24).translate(x,y,-.018));
      fasteners.push(new THREE.TorusGeometry(.0145,.001,5,18).translate(x,y,-.017));
      if (i % 3 === 2) {
        const index = new THREE.BoxGeometry(.0025,.011,.002);
        fasteners.push(index.translate(x,y+.004,-.03));
      }
      steerWheel.add(knob);
    }

    for (const x of [-.118,.118]) {
      for (const y of [-.047,.046]) {
        const screw = new THREE.CylinderGeometry(.0045,.005,.004,6).rotateX(Math.PI/2);
        fasteners.push(screw.translate(x,y,-.017));
      }
    }
    steerWheel.add(new THREE.Mesh(buildMergedGeometry(collars), gripMat));
    steerWheel.add(new THREE.Mesh(buildMergedGeometry(fasteners), titaniumMat));
    if (!translucent && !group.userData.mfdDialPivot) {
      const mfdDialPivot = new THREE.Group();
      mfdDialPivot.name = "AR-01 / mfd dial";
      mfdDialPivot.position.set(0, -0.048, -0.022);
      const mfdCrownMat = stdMat(0x28303c, { metalness: 0.78, roughness: 0.28 });
      mfdDialPivot.add(
        new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0092, 0.011, 16).rotateX(Math.PI / 2), mfdCrownMat),
        new THREE.Mesh(new THREE.BoxGeometry(0.0020, 0.0096, 0.0020).translate(0, 0.0024, -0.0062), titaniumMat),
      );
      steerWheel.add(mfdDialPivot);
      group.userData.mfdDialPivot = mfdDialPivot;
    }
    if (!translucent) for (let i = 0; i < 4; ++i) {
      const mat = stdMat(0x18191d,{ emissive:0x1685ff });
      const led = new THREE.Mesh(new THREE.BoxGeometry(.005,.019,.006),mat);
      led.name = "AR-01 / tread " + ["FR","FL","RR","RL"][i];
      led.position.set(i%2 ? .073 : -.073, i<2 ? .013 : -.012, -.018);
      steerWheel.add(led);
      tireLeds.push(mat);
    }

    // Live 512×256 OLED Telemetry Display under recessed anti-glare optical cockpit glass (player car only)
    oled = translucent ? null : createOledDisplay();
    const oledMat = oled
      ? (typeof THREE.MeshPhysicalMaterial === "function"
          ? new THREE.MeshPhysicalMaterial({
              color: 0x05080c,
              roughness: 0.08,
              metalness: 0.05,
              clearcoat: 1.0,
              clearcoatRoughness: 0.06,
              envMapIntensity: 0.85,
              emissiveMap: oled.tex,
              emissive: new THREE.Color(0xffffff),
              emissiveIntensity: 1.18,
              toneMapped: false,
            })
          : new THREE.MeshBasicMaterial({ map: oled.tex }))
      : stdMat(0x091a26, { emissive: CYAN_HEX, emissiveIntensity: 0.45 });
    if (oled && oledMat.isMeshPhysicalMaterial) {
      oledMat.customProgramCacheKey = () => "apex_oled_antiglare_2026";
      oledMat.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <emissivemap_fragment>",
            `#include <emissivemap_fragment>
            #ifdef USE_EMISSIVEMAP
              // Subtle 3-line RGB OLED subpixel matrix micro-grid (fwidth-attenuated -> tactile close-up, zero moiré afar!)
              vec2 oledPx = vEmissiveMapUv * vec2(512.0, 256.0);
              float oledGridAA = 1.0 - smoothstep(0.35, 1.15, max(length(fwidth(oledPx.x)), length(fwidth(oledPx.y))));
              if (oledGridAA > 0.01) {
                float subU = fract(oledPx.x);
                float subV = fract(oledPx.y);
                vec3 subMask = vec3(
                  smoothstep(0.02, 0.14, subU) * (1.0 - smoothstep(0.28, 0.36, subU)),
                  smoothstep(0.34, 0.44, subU) * (1.0 - smoothstep(0.62, 0.70, subU)),
                  smoothstep(0.66, 0.76, subU) * (1.0 - smoothstep(0.92, 0.99, subU))
                );
                float scanGap = 0.84 + 0.16 * smoothstep(0.06, 0.22, subV) * (1.0 - smoothstep(0.84, 0.96, subV));
                totalEmissiveRadiance *= mix(vec3(1.0), (0.78 + 0.34 * subMask) * scanGap, oledGridAA * 0.42);
              }
            #endif`,
          )
          .replace(
            "#include <lights_fragment_end>",
            `#include <lights_fragment_end>
            float oledNdv = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
            float oledArFres = pow(1.0 - oledNdv, 3.0);
            float oledAntiGlare = mix(0.28, 1.0, oledArFres);
            reflectedLight.indirectSpecular *= oledAntiGlare;
            reflectedLight.directSpecular *= mix(0.32, 0.92, oledArFres);
            #ifdef USE_CLEARCOAT
              clearcoatSpecularIndirect *= oledAntiGlare * vec3(0.92, 1.04, 1.02);
              clearcoatSpecularDirect *= mix(0.34, 0.94, oledArFres);
            #endif`,
          );
      };
    }
    const oledScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.136, 0.068), oledMat);
    oledScreen.name = "AR-01 / oled";
    // Rotate Y by PI so normal faces -Z (driver eye) & UV u:0->1 runs screen-left -> screen-right!
    oledScreen.rotation.y = Math.PI;
    oledScreen.position.set(0, -0.002, -0.0165);
    steerWheel.add(oledScreen);

    // Subtle recessed carbon bezel around OLED
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.140, 0.074, 0.006), carbonSatin);
    bezel.position.set(0, -0.002, -0.013);
    steerWheel.add(bezel);

    // Reuse the instance colour varying for linear HDR emission, leaving
    // the dark lens albedo intact. The static ghost baker takes ordinary
    // meshes, so give it the same profile without allocating a live bar.
    const lens = stdMat(0x12161e, { roughness:.18, metalness:.1 });
    const led = new THREE.CylinderGeometry(.0059,.0059,.007,12).rotateX(Math.PI/2);
    if (!translucent) {
      lens.customProgramCacheKey = () => "apex_shift_led_lens_2026";
      lens.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <color_fragment>", "")
          .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance = vColor.rgb;");
      };
      shiftBar = new THREE.InstancedMesh(led, lens, 15);
      shiftBar.name = "AR-01 / shift lights";
      steerWheel.add(shiftBar);
    }
    const transform = new THREE.Matrix4();
    for (let k = 0; k < 15; k++) {
      const t = k/14 - .5;
      transform.makeTranslation((7-k)*.0138, .055-t*t*.011, -.0175);
      if (translucent) {
        const bulb = new THREE.Mesh(led,lens);
        bulb.applyMatrix4(transform);
        steerWheel.add(bulb);
      } else {
        shiftBar.setMatrixAt(k,transform);
      }
    }
    }
  }
  wheelRig.add(steerWheel);
  group.add(wheelRig);

  // Real anatomical human upper-limb skeleton (Clavicle -> Humerus -> Forearm + 2 pronation
  // twist bones -> Wrist), continuous SkinnedMesh Nomex sleeves & sculpted FIA gloved hands
  // gripping the exact 9-and-3 suede handles with collision-constrained 2-bone IK.
  let driverRig = null;
  const _driverRigArg = {
    visible: true,
    rimAngle: 0,
    latG: 0,
    lonG: 0,
    rackKick: 0,
    shiftPullSide: 0,
    shiftPullEnv: 0,
    dt: 0,
  };
  if (!skipInterior) {
    // Anthracite suede/Nomex FIA gloves & cloth-fold aramid sleeves with realistic microfiber sheen (ref_01 & ref_04!)
    const gloveTex = getGloveTextures();
    const fabric = (typeof THREE.MeshPhysicalMaterial === "function")
      ? new THREE.MeshPhysicalMaterial({
          color: gloveTex.map ? 0xe6eaf2 : 0x262c36,
          map: gloveTex.map ?? null,
          metalness: 0.0,
          roughness: 0.89,
          normalMap: gloveTex.normalMap ?? nomexTex.normalMap ?? null,
          normalScale: new THREE.Vector2(0.66, 0.66),
          roughnessMap: gloveTex.roughnessMap ?? nomexTex.roughnessMap ?? null,
          sheen: 0.65,
          sheenRoughness: 0.74,
          sheenColor: new THREE.Color(0x5c6678),
          emissive: new THREE.Color(0x5a7488),
          emissiveIntensity: 0.0,
          envMapIntensity: 0.28,
        })
      : stdMat(gloveTex.map ? 0xffffff : 0x282e38, {
          map: gloveTex.map ?? null,
          metalness: 0.0,
          roughness: 0.88,
          emissive: new THREE.Color(0x5a7488),
          emissiveIntensity: 0.0,
        });
    fabric.customProgramCacheKey = () => "apex_glove_fabric_atmo_2026";
    fabric.onBeforeCompile = (shader) => {
      shader.uniforms.uShiftGlowCol = shiftGlowCol;
      shader.uniforms.uCockpitNightFill = cockpitNightFill;
      shader.vertexShader =
        "varying vec3 vGlovePos;\n" +
        shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvGlovePos = position;");
      shader.fragmentShader =
        "uniform vec3 uShiftGlowCol;\nuniform float uCockpitNightFill;\nvarying vec3 vGlovePos;\n" +
        shader.fragmentShader.replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          if (uCockpitNightFill > 0.001 || dot(uShiftGlowCol, uShiftGlowCol) > 1e-5) {
            float gD = length(vGlovePos - vec3(0.0, 0.04, -0.02));
            float gFall = exp(-gD * gD * 14.0);
            totalEmissiveRadiance += (diffuseColor.rgb * 0.62 + vec3(0.009, 0.012, 0.016)) * uShiftGlowCol * (0.24 * gFall);
            totalEmissiveRadiance += (diffuseColor.rgb * 0.45 + vec3(0.008, 0.011, 0.015)) * vec3(0.84, 0.94, 1.08) * (uCockpitNightFill * 0.14 * gFall);
          }`,
        );
      applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
    };
    const palmLeather = (typeof THREE.MeshPhysicalMaterial === "function")
      ? new THREE.MeshPhysicalMaterial({
          color: gloveTex.map ? 0xcbd2dc : 0x1e232c,
          map: gloveTex.map ?? null,
          metalness: 0.02,
          roughness: 0.90,
          normalMap: gloveTex.normalMap ?? cockpitTex.alcantaraNormal ?? nomexTex.normalMap ?? null,
          normalScale: new THREE.Vector2(0.52, 0.52),
          roughnessMap: gloveTex.roughnessMap ?? nomexTex.roughnessMap ?? null,
          sheen: 0.65,
          sheenRoughness: 0.74,
          sheenColor: new THREE.Color(0x4c5566),
          emissive: new THREE.Color(0x5a7488),
          emissiveIntensity: 0.0,
          envMapIntensity: 0.24,
        })
      : stdMat(gloveTex.map ? 0xd2d6de : 0x1c2028, {
          map: gloveTex.map ?? null,
          metalness: 0.02,
          roughness: 0.90,
          emissive: new THREE.Color(0x5a7488),
          emissiveIntensity: 0.0,
        });
    palmLeather.customProgramCacheKey = () => "apex_glove_palm_atmo_2026";
    palmLeather.onBeforeCompile = (shader) => {
      shader.uniforms.uShiftGlowCol = shiftGlowCol;
      shader.uniforms.uCockpitNightFill = cockpitNightFill;
      shader.vertexShader =
        "varying vec3 vPalmPos;\n" +
        shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvPalmPos = position;");
      shader.fragmentShader =
        "uniform vec3 uShiftGlowCol;\nuniform float uCockpitNightFill;\nvarying vec3 vPalmPos;\n" +
        shader.fragmentShader.replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          if (uCockpitNightFill > 0.001 || dot(uShiftGlowCol, uShiftGlowCol) > 1e-5) {
            float pD = length(vPalmPos - vec3(0.0, 0.04, -0.02));
            float pFall = exp(-pD * pD * 14.0);
            totalEmissiveRadiance += (diffuseColor.rgb * 0.58 + vec3(0.008, 0.011, 0.015)) * uShiftGlowCol * (0.20 * pFall);
            totalEmissiveRadiance += (diffuseColor.rgb * 0.42 + vec3(0.007, 0.010, 0.014)) * vec3(0.84, 0.94, 1.08) * (uCockpitNightFill * 0.12 * pFall);
          }`,
        );
      applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
    };
    // Conformal molded autoclave 2×2 carbon FIA dorsal guard pad matching the steering wheel's physical carbon weave
    const knuckleAccent = (typeof THREE.MeshPhysicalMaterial === "function")
      ? applyTriplanarCarbonShader(new THREE.MeshPhysicalMaterial({
          color: 0x424a56,
          map: carbonTex.map ?? null,
          normalMap: carbonTex.normalMap ?? null,
          normalScale: new THREE.Vector2(0.50, 0.50),
          roughnessMap: carbonTex.roughnessMap ?? null,
          metalness: 0.16,
          roughness: 0.36,
          clearcoat: 0.48,
          clearcoatRoughness: 0.20,
          envMapIntensity: 0.60,
        }), "cockpit", null, null, cockpitNightFill, null, shiftGlowCol)
      : stdMat(0x343a44, { roughness: 0.48, metalness: 0.14, envMapIntensity: 0.36 });
    knuckleAccent.userData.apexRole = "gloveKnuckleGuard";
    sleeveAccentUniform = { value: new THREE.Color(activeTeam.suitPipingHex) };
    const makeSleeveMat = () => {
      const mat = (typeof THREE.MeshPhysicalMaterial === "function")
        ? new THREE.MeshPhysicalMaterial({
            color: 0x242a34,
            metalness: 0.0,
            roughness: 0.90,
            normalMap: nomexTex.normalMap ?? null,
            normalScale: new THREE.Vector2(0.62, 0.62),
            roughnessMap: nomexTex.roughnessMap ?? null,
            // Cohesive cool charcoal Nomex sheen matching driver thighs (zero mauve/scarlet tint!)
            sheen: 0.42,
            sheenRoughness: 0.76,
            sheenColor: new THREE.Color(0x3e4656),
            emissive: new THREE.Color(0x5a7488),
            emissiveIntensity: 0.0,
            envMapIntensity: 0.24,
          })
        : stdMat(0x262c36, {
            metalness: 0.0,
            roughness: 0.90,
            emissive: new THREE.Color(0x5a7488),
            emissiveIntensity: 0.0,
          });
      if (mat.isMeshPhysicalMaterial) {
        mat.customProgramCacheKey = () => "apex_driver_sleeve_team_2026";
        mat.onBeforeCompile = (shader) => {
          shader.uniforms.uSuitAccent = sleeveAccentUniform;
          shader.uniforms.uShiftGlowCol = shiftGlowCol;
          shader.uniforms.uCockpitNightFill = cockpitNightFill;
          shader.fragmentShader =
            "uniform vec3 uSuitAccent;\nuniform vec3 uShiftGlowCol;\nuniform float uCockpitNightFill;\n" +
            shader.fragmentShader
              .replace(
                "#include <map_fragment>",
                `#include <map_fragment>
                #ifdef USE_MAP
                  float slPipeBand = max(
                    1.0 - smoothstep(0.014, 0.030, abs(vMapUv.x - 0.5)),
                    max(1.0 - smoothstep(0.014, 0.030, vMapUv.x), smoothstep(0.970, 0.986, vMapUv.x))
                  );
                  float slRedness = smoothstep(0.08, 0.22, diffuseColor.r - max(diffuseColor.g, diffuseColor.b));
                  float slMask = clamp(slPipeBand * slRedness, 0.0, 1.0);
                  diffuseColor.rgb = mix(diffuseColor.rgb, uSuitAccent, slMask);
                #endif`,
              )
              .replace(
                "#include <emissivemap_fragment>",
                `#include <emissivemap_fragment>
                if (uCockpitNightFill > 0.001 || dot(uShiftGlowCol, uShiftGlowCol) > 1e-5) {
                  float slWrist = smoothstep(0.25, 0.92, vMapUv.y);
                  totalEmissiveRadiance += (diffuseColor.rgb * 0.55 + vec3(0.008, 0.010, 0.014)) * uShiftGlowCol * (0.14 * slWrist);
                  totalEmissiveRadiance += (diffuseColor.rgb * 0.40 + vec3(0.007, 0.009, 0.013)) * vec3(0.84, 0.94, 1.08) * (uCockpitNightFill * 0.10 * slWrist);
                }`,
              );
          applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
        };
      }
      return mat;
    };
    const makeGauntletMat = () => {
      const mat = (typeof THREE.MeshPhysicalMaterial === "function")
        ? new THREE.MeshPhysicalMaterial({
            color: 0xffffff,
            metalness: 0.0,
            roughness: 0.89,
            normalMap: gloveTex.normalMap ?? nomexTex.normalMap ?? null,
            normalScale: new THREE.Vector2(0.66, 0.66),
            roughnessMap: gloveTex.roughnessMap ?? nomexTex.roughnessMap ?? null,
            sheen: 0.65,
            sheenRoughness: 0.74,
            sheenColor: new THREE.Color(0x5c6678),
            emissive: new THREE.Color(0x5a7488),
            emissiveIntensity: 0.0,
            envMapIntensity: 0.28,
          })
        : stdMat(0x262b33, {
            metalness: 0.0,
            roughness: 0.89,
            emissive: new THREE.Color(0x5a7488),
            emissiveIntensity: 0.0,
          });
      if (mat.isMeshPhysicalMaterial) {
        mat.customProgramCacheKey = () => "apex_glove_gauntlet_atmo_2026";
        mat.onBeforeCompile = (shader) => {
          shader.uniforms.uShiftGlowCol = shiftGlowCol;
          shader.uniforms.uCockpitNightFill = cockpitNightFill;
          shader.fragmentShader =
            "uniform vec3 uShiftGlowCol;\nuniform float uCockpitNightFill;\n" +
            shader.fragmentShader.replace(
              "#include <emissivemap_fragment>",
              `#include <emissivemap_fragment>
              if (uCockpitNightFill > 0.001 || dot(uShiftGlowCol, uShiftGlowCol) > 1e-5) {
                totalEmissiveRadiance += (diffuseColor.rgb * 0.60 + vec3(0.009, 0.012, 0.016)) * uShiftGlowCol * 0.16;
                totalEmissiveRadiance += (diffuseColor.rgb * 0.44 + vec3(0.008, 0.011, 0.015)) * vec3(0.84, 0.94, 1.08) * (uCockpitNightFill * 0.11);
              }`,
            );
          applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
        };
      }
      return mat;
    };
    const sleeveMatLeft = makeSleeveMat();
    const sleeveMatRight = makeSleeveMat();
    const gauntletMatLeft = makeGauntletMat();
    const gauntletMatRight = makeGauntletMat();
    sleeveMatRef = sleeveMatLeft;
    cockpitNightMats.push(
      { mat: fabric, peak: 0.038 },
      { mat: palmLeather, peak: 0.032 },
      { mat: sleeveMatLeft, peak: 0.034 },
      { mat: sleeveMatRight, peak: 0.034 },
      { mat: gauntletMatLeft, peak: 0.036 },
      { mat: gauntletMatRight, peak: 0.036 },
    );
    // Shared procedural tailored Nomex sleeve normal map (fine longitudinal aramid weave, zero harsh horizontal banding!)
    let sleeveNrm = null;
    {
      const sH = new Float32Array(256 * 256);
      const sRnd = mulberry32(0x51ee0e27);
      for (let y = 0; y < 256; y++) {
        const cuffSoft = Math.exp(-Math.pow((y - 40) / 7, 2)) * 0.06;
        const elbowSoft = Math.exp(-Math.pow((y - 126) / 14, 2)) * 0.04;
        for (let x = 0; x < 256; x++) {
          const longDrape =
            Math.sin((x / 256) * Math.PI * 6 + Math.sin((y / 256) * Math.PI * 2) * 0.45) * 0.065 +
            Math.sin((x / 256) * Math.PI * 10 - (y / 256) * Math.PI * 2) * 0.032 +
            Math.sin((x / 256) * Math.PI * 48) * 0.022;
          const fineAramid = (sRnd() - 0.5) * 0.055;
          sH[y * 256 + x] = Math.max(0.08, Math.min(0.92, 0.52 + longDrape + fineAramid - cuffSoft - elbowSoft));
        }
      }
      sleeveNrm = heightFieldToNormalTexture(sH, 256, 256, 1.1, true);
    }
    const buildSideSleeveTex = (isLeft) => {
      const textile = makeCanvas(512, 512);
      if (!textile) return null;
      const { cv, ctx } = textile;
      const rng = mulberry32(isLeft ? 27 : 31);
      // Cool anthracite FIA Nomex suit base matching driver thighs seamlessly
      ctx.fillStyle = "#232933";
      ctx.fillRect(0, 0, 512, 512);
      // Subtle tailored longitudinal Nomex sleeve drape & fine vertical weave grain (zero circumferential dark rings!)
      for (const [fx, fw, alpha] of [
        [96, 40, 0.09], [218, 46, 0.08], [344, 42, 0.09], [420, 36, 0.08],
      ]) {
        const lg = ctx.createLinearGradient(fx, 0, fx + fw, 0);
        lg.addColorStop(0, "rgba(8,10,16,0)");
        lg.addColorStop(0.45, `rgba(8,10,16,${alpha})`);
        lg.addColorStop(0.75, "rgba(82,92,108,0.06)");
        lg.addColorStop(1, "rgba(8,10,16,0)");
        ctx.fillStyle = lg;
        ctx.fillRect(fx, 0, fw, 512);
      }
      for (let wx = 0; wx < 512; wx += 4) {
        ctx.fillStyle = (wx & 4) ? "rgba(255,255,255,0.018)" : "rgba(0,0,0,0.025)";
        ctx.fillRect(wx, 0, 1, 512);
      }
      // Single tailored lateral-outer FIA team seam piping: u=0/1 on Left arm, u=0.5 on Right arm!
      const pipeStripes = isLeft
        ? [[0, 4, "#cc1e1a"], [4, 2, "#7e8898"], [506, 2, "#7e8898"], [508, 4, "#cc1e1a"]]
        : [[250, 2, "#7e8898"], [252, 8, "#cc1e1a"], [260, 2, "#7e8898"]];
      for (const [x, w, col] of pipeStripes) {
        ctx.fillStyle = col;
        ctx.fillRect(x, 76, w, 436);
      }
      // Subtle tailored double-needle Nomex panel stitching
      ctx.lineWidth = 0.9;
      ctx.setLineDash([3, 4]);
      for (const x of [36, 62, 186, 326, 450, 476]) {
        ctx.strokeStyle = "rgba(170,180,196,0.16)";
        ctx.beginPath(); ctx.moveTo(x, 78); ctx.lineTo(x, 512); ctx.stroke();
      }
      ctx.setLineDash([]);
      // Upright left-to-right readable embroidered wordmark on symmetric dorsal-outer forearm:
      // Left: u = 0.19 (x = 96), Right: u = 0.31 (x = 160) — ZERO backwards mirroring!
      const badgeX = isLeft ? 96 : 160;
      ctx.font = "italic 900 20px Arial,sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = "#b8c2d2";
      ctx.save();
      ctx.translate(badgeX, 168);
      ctx.scale(0.76, 0.78);
      ctx.fillText("APEX · FIA", 0, 7);
      ctx.restore();
      // Delicate undercut contact shadow beneath the overlapping FIA glove gauntlet lip
      const lipAo = ctx.createLinearGradient(0, 75, 0, 86);
      lipAo.addColorStop(0, "rgba(4,6,10,0.38)");
      lipAo.addColorStop(0.45, "rgba(8,10,16,0.14)");
      lipAo.addColorStop(1, "rgba(8,10,16,0)");
      ctx.fillStyle = lipAo;
      ctx.fillRect(0, 75, 512, 11);
      for (let k = 0; k < 16000; k++) {
        ctx.fillStyle = rng() > 0.5 ? "rgba(0,0,0,.16)" : "rgba(255,255,255,.050)";
        ctx.fillRect(rng() * 512, rng() * 512, 1, 2);
      }
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 6;
      return tex;
    };
    const buildSideGauntletTex = (isLeft) => {
      const gcv = makeCanvas(512, 512);
      if (!gcv) return null;
      const { cv, ctx } = gcv;
      const rng = mulberry32(isLeft ? 91 : 97);
      // Exact deep charcoal FIA glove base matching fabricMat (gloveTex * 0xe6eaf2 -> #252931) seamlessly!
      ctx.fillStyle = "#252931";
      ctx.fillRect(0, 0, 512, 512);
      // Subtle dark elastic wrist ribbing across gauntlet zone (y = 0..86 -> texV 0.83..1.00)
      for (let rx = 0; rx < 512; rx += 10) {
        ctx.fillStyle = "rgba(14,17,22,0.22)";
        ctx.fillRect(rx, 0, 3, 96);
        ctx.fillStyle = "rgba(62,70,84,0.12)";
        ctx.fillRect(rx + 4, 0, 2, 96);
      }
      // Subtle tonal hem stitch right along gauntlet cuff lip (y = 74..82)
      ctx.fillStyle = "#1b1f27";
      ctx.fillRect(0, 78, 512, 6);
      ctx.fillStyle = "#2e3440";
      ctx.fillRect(0, 75, 512, 2);
      // Upright left-to-right readable woven white FIA 8856-2018 homologation patch:
      // Left: u = 0.19 (x = 96), Right: u = 0.31 (x = 160)
      const badgeX = isLeft ? 96 : 160;
      ctx.fillStyle = "#cfd6e0";
      ctx.fillRect(badgeX - 34, 22, 68, 36);
      ctx.strokeStyle = "#8a1c1a";
      ctx.lineWidth = 2.0;
      ctx.strokeRect(badgeX - 31, 25, 62, 30);
      ctx.fillStyle = "#181d26";
      ctx.font = "900 11px Arial,sans-serif";
      ctx.textAlign = "center";
      ctx.save();
      ctx.translate(badgeX, 41);
      ctx.fillText("FIA 8856", 0, -2);
      ctx.font = "800 7.5px Arial,sans-serif";
      ctx.fillText("2018-NOMEX", 0, 9);
      ctx.restore();
      for (let k = 0; k < 12000; k++) {
        ctx.fillStyle = rng() > 0.5 ? "rgba(0,0,0,.15)" : "rgba(255,255,255,.045)";
        ctx.fillRect(rng() * 512, rng() * 512, 1, 2);
      }
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 6;
      return tex;
    };
    const leftSlTex = buildSideSleeveTex(true);
    const rightSlTex = buildSideSleeveTex(false);
    if (leftSlTex) {
      sleeveMatLeft.color.setHex(0xffffff);
      sleeveMatLeft.map = leftSlTex;
    }
    if (rightSlTex) {
      sleeveMatRight.color.setHex(0xffffff);
      sleeveMatRight.map = rightSlTex;
    }
    if (sleeveNrm) {
      sleeveMatLeft.normalMap = sleeveNrm;
      sleeveMatLeft.normalScale.set(0.36, 0.36);
      sleeveMatRight.normalMap = sleeveNrm;
      sleeveMatRight.normalScale.set(0.36, 0.36);
    }
    const leftGnTex = buildSideGauntletTex(true);
    const rightGnTex = buildSideGauntletTex(false);
    if (leftGnTex) gauntletMatLeft.map = leftGnTex;
    if (rightGnTex) gauntletMatRight.map = rightGnTex;

    driverRig = createAnatomicalDriverRig({
      group,
      wheelRig,
      steerWheel,
      useHeroWheel,
      sleeveMat: sleeveMatLeft,
      sleeveMatLeft,
      sleeveMatRight,
      gauntletMatLeft,
      gauntletMatRight,
      fabricMat: fabric,
      palmMat: palmLeather,
      knuckleMat: knuckleAccent,
      leftConsoleFrame,
      rightConsoleFrame,
      consoleW: CONSOLE_W,
      consoleH: CONSOLE_H,
    });
    for (const sf of driverRig.shiftFingers) shiftFingers.push(sf);
    if (driverRig.stitchMat) {
      driverRig.stitchMat.color.setHex(0x646e7e).lerp(_tmpColor.setHex(activeTeam.suitPipingHex), 0.18);
    }
    driverRig.update({ visible: true });
    group.userData.driverRig = driverRig;
  }

  // --- D. Articulated Double-Wishbone (True V-Triangles!) + Pushrod + Tie-Rod Carbon Suspension
  // Plus sculpted non-spinning carbon uprights, F1 aero brake ducts & 6-piston monobloc calipers
  const suspRigs = [];
  const caliperHeats = [{ value: 0 }, { value: 0 }, { value: 0 }, { value: 0 }];
  let wishbones, pushrods, tieRods, rodEnds, halfShafts, cvBoots;
  let rivalFrontCalMat = null, rivalRearCalMat = null;
  if (!translucent || !withWheels) {
    const suspGroup = new THREE.Group();

    // Build a symmetric NACA-style teardrop aerodynamic carbon airfoil link spanning exact z = -0.5..+0.5
    const buildAeroLinkGeo = (chord, thickness) => {
      const nSec = 14;
      const ring = [];
      for (let i = 0; i < nSec; i++) {
        const t = (i / nSec) * Math.PI * 2;
        const ct = Math.cos(t);
        const st = Math.sin(t);
        // Symmetric teardrop NACA-like chord along local X (fore-aft airflow), thin along local Y
        const x = ct * (chord * 0.5);
        const taper = 0.62 + 0.38 * (ct * 0.5 + 0.5);
        const y = st * (thickness * 0.5) * taper;
        ring.push([x, y]);
      }
      const zStations = [-0.5, -0.44, 0.44, 0.5];
      const scales = [0.68, 1.0, 1.0, 0.68];
      const pos = [];
      const uvs = [];
      const idx = [];
      const cols = nSec + 1;
      for (let iz = 0; iz < zStations.length; iz++) {
        const z = zStations[iz];
        const sc = scales[iz];
        for (let ir = 0; ir <= nSec; ir++) {
          const [rx, ry] = ring[ir % nSec];
          pos.push(rx * sc, ry * sc, z);
          uvs.push(ir / nSec, z + 0.5);
        }
      }
      for (let iz = 0; iz < zStations.length - 1; iz++) {
        const rA = iz * cols;
        const rB = (iz + 1) * cols;
        for (let ir = 0; ir < nSec; ir++) {
          const a = rA + ir;
          const b = rA + ir + 1;
          const c = rB + ir + 1;
          const d = rB + ir;
          idx.push(a, c, b, a, d, c);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      return geo;
    };

    // Sculpted aerodynamic NACA-airfoil carbon wishbone blade (0.066 chord, 0.014 thickness) & aero pushrod/tie-rod
    const wishboneGeo = buildAeroLinkGeo(0.066, 0.014);
    const pushrodGeo = buildAeroLinkGeo(0.024, 0.011);
    const tieRodGeo = buildAeroLinkGeo(0.018, 0.009);

    // P1-5: Refined CNC machined titanium spherical bearing clevis fork + bearing race + hex jam nut
    const rodEndGeo = buildMergedGeometry([
      new THREE.TorusGeometry(0.0115, 0.0038, 10, 16).rotateX(Math.PI / 2),
      new THREE.CylinderGeometry(0.0068, 0.0068, 0.013, 12),
      new THREE.BoxGeometry(0.018, 0.0032, 0.016).translate(0, 0.0062, 0.006),
      new THREE.BoxGeometry(0.018, 0.0032, 0.016).translate(0, -0.0062, 0.006),
      new THREE.CylinderGeometry(0.0074, 0.0074, 0.006, 6).rotateX(Math.PI / 2).translate(0, 0, 0.014),
      new THREE.CylinderGeometry(0.0054, 0.0054, 0.014, 10).rotateX(Math.PI / 2).translate(0, 0, 0.022),
    ]);

    // Suspension links use compact InstancedMesh batches across all four corners.
    function links(name, geometry, material, count) {
      const batch = new THREE.InstancedMesh(geometry, material, count);
      batch.name = "AR-01 / " + name;
      batch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      batch.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2.2);
      suspGroup.add(batch);
      return batch;
    }
    wishbones = links("wishbones", wishboneGeo, carbonSatin, 16);
    pushrods = links("pushrods", pushrodGeo, carbonGloss, 4);
    tieRods = links("tie rods", tieRodGeo, carbonGloss, 2);
    if (!skipInterior) {
      rodEnds = links("rod ends", rodEndGeo, titaniumMat, 44);
      // Tiny 1 cm wishbone rod ends are sub-texel in the directional shadow map (~20K tris/car saved; wishbones cast crisp shadow)
      rodEnds.castShadow = false;
      rodEnds.userData.skipShadowCast = true;
    }

    // 2 articulated carbon rear drive half-shafts + 4 corrugated matte-rubber CV boots (hidden when rear wheel detaches!)
    if (!skipInterior) {
      const halfShaftGeo = new THREE.CylinderGeometry(0.0145, 0.0145, 1.0, 10).rotateX(Math.PI / 2);
      const cvBootGeo = buildMergedGeometry([
        new THREE.CylinderGeometry(0.022, 0.032, 0.024, 12).rotateX(Math.PI / 2).translate(0, 0, -0.030),
        new THREE.TorusGeometry(0.028, 0.0068, 8, 14).translate(0, 0, -0.015),
        new THREE.TorusGeometry(0.024, 0.0062, 8, 14).translate(0, 0, 0.003),
        new THREE.TorusGeometry(0.020, 0.0056, 8, 14).translate(0, 0, 0.020),
        new THREE.CylinderGeometry(0.016, 0.020, 0.020, 10).rotateX(Math.PI / 2).translate(0, 0, 0.034),
      ]);
      const cvBootMat = stdMat(0x16191f, { roughness: 0.90, metalness: 0.04, envMapIntensity: 0.22 });
      halfShafts = links("rear half shafts", halfShaftGeo, carbonSatin, 2);
      cvBoots = links("rear cv boots", cvBootGeo, cvBootMat, 4);
      cvBoots.castShadow = false;
      cvBoots.userData.skipShadowCast = true;
    }

    // P1-4: Sculpted CNC machined 6-piston Brembo/AP monobloc caliper with weight-saving pockets,
    // integrated monobloc bores, copper-bronze/crimson pad backing plate, twin titanium pad pins & banjo fitting!
    const buildMonoblocCaliperGeo = () => {
      const bodyHex = 0x5c6472;
      const pocketHex = 0x222730;
      const bridgeAccentHex = 0x7c1816;
      const padBackingHex = 0x9e3824;
      const entries = [];
      // Main curved radial monobloc caliper jaws straddling 340 mm rotor on -Z arc (clears 190 mm inner barrel!)
      const outerJaw = buildExtrudedAero([
        [-0.118, -0.064], [-0.166, -0.049], [-0.180, 0.0],
        [-0.166, 0.049], [-0.118, 0.064], [-0.112, 0.042], [-0.112, -0.042],
      ], 0.018, 0.003, 2).rotateY(-Math.PI / 2);
      const innerJaw = outerJaw.clone();
      outerJaw.translate(0.024, 0, 0);
      innerJaw.translate(-0.024, 0, 0);
      // Outer radial structural bridge spine with machined stiffening arches (max R = 0.1865 < 0.1895)
      const bridgeSpine = buildExtrudedAero([
        [-0.173, -0.048], [-0.181, -0.036], [-0.1835, 0.0],
        [-0.181, 0.036], [-0.173, 0.048], [-0.1715, 0.036], [-0.1725, 0.0], [-0.1715, -0.036],
      ], 0.060, 0.0028, 2).rotateY(-Math.PI / 2);
      // Subtle dark-crimson anodized central caliper bridge accent band
      const bridgeAccent = buildExtrudedAero([
        [-0.175, -0.017], [-0.1832, -0.012], [-0.1852, 0.0],
        [-0.1832, 0.012], [-0.175, 0.017], [-0.1735, 0.012], [-0.1745, 0.0], [-0.1735, -0.012],
      ], 0.064, 0.0014, 1).rotateY(-Math.PI / 2);
      entries.push([outerJaw, bodyHex], [innerJaw, bodyHex], [bridgeSpine, bodyHex], [bridgeAccent, bridgeAccentHex]);

      // Sculpted CNC machined weight-saving pockets & integrated monobloc stiffening ribs between piston bosses
      for (const sx of [-1, 1]) {
        for (const pAng of [-0.15, 0.15]) {
          const py = Math.sin(pAng) * 0.144;
          const pz = -Math.cos(pAng) * 0.144;
          // Recessed dark-anodized CNC weight-saving relief pocket milled into monobloc cheek
          entries.push([
            new THREE.BoxGeometry(0.0045, 0.015, 0.028).rotateX(pAng).translate(sx * 0.0325, py, pz),
            pocketHex,
          ]);
          // Machined structural web rib bridging outer & inner cheek edge around pocket
          entries.push([
            new THREE.BoxGeometry(0.0055, 0.0042, 0.034).rotateX(pAng).translate(sx * 0.034, py, pz - 0.016),
            bodyHex,
          ]);
        }
        // Sculpted monobloc piston boss housings + recessed bore collars + integrated CNC titanium piston caps
        for (const ang of [-0.30, 0.0, 0.30]) {
          const py = Math.sin(ang) * 0.144;
          const pz = -Math.cos(ang) * 0.144;
          // Integral cast monobloc boss collar blending smoothly into jaw flank
          entries.push([
            new THREE.CylinderGeometry(0.0145, 0.0162, 0.0055, 14).rotateZ(Math.PI / 2).translate(sx * 0.0335, py, pz),
            bodyHex,
          ]);
          // Dark chamfered piston bore shadow ring
          entries.push([
            new THREE.TorusGeometry(0.0122, 0.0014, 6, 16).rotateY(Math.PI / 2).translate(sx * 0.0362, py, pz),
            pocketHex,
          ]);
          // Flush integrated CNC machined silver piston cap recessed inside boss bore
          entries.push([
            new THREE.CylinderGeometry(0.0108, 0.0114, 0.0045, 12).rotateZ(Math.PI / 2).translate(sx * 0.0362, py, pz),
            0xc4cdd8,
          ]);
        }
        // Visible copper-bronze/crimson high-temp brake pad backing plate seated straddling the rotor
        entries.push([
          new THREE.BoxGeometry(0.0048, 0.086, 0.028).translate(sx * 0.0135, 0, -0.148),
          padBackingHex,
        ]);
      }
      // Twin machined titanium pad retaining pins crossing bridge window over brake pads + bridge bolts
      for (const pinAng of [-0.20, 0.20]) {
        const by = Math.sin(pinAng) * 0.164;
        const bz = -Math.cos(pinAng) * 0.164;
        entries.push([
          new THREE.CylinderGeometry(0.0032, 0.0032, 0.064, 10).rotateZ(Math.PI / 2).translate(0, by, bz),
          0xd4dce6,
        ]);
      }
      for (const bAng of [-0.18, 0.18]) {
        const by = Math.sin(bAng) * 0.1775;
        const bz = -Math.cos(bAng) * 0.1775;
        entries.push([
          new THREE.CylinderGeometry(0.0046, 0.0046, 0.066, 8).rotateZ(Math.PI / 2).translate(0, by, bz),
          0xb8c2ce,
        ]);
      }
      // Top titanium bleeder valve, crossover hydraulic bridge & titanium banjo hydraulic fitting + gold crush washer
      entries.push(
        [new THREE.CylinderGeometry(0.0036, 0.0042, 0.014, 8).translate(0.022, 0.066, -0.134), 0xb8c2ce],
        [new THREE.CylinderGeometry(0.0030, 0.0030, 0.052, 8).rotateZ(Math.PI / 2).translate(0, 0.058, -0.146), 0x8e98a6],
        [new THREE.CylinderGeometry(0.0074, 0.0074, 0.011, 6).rotateX(Math.PI / 2).translate(-0.022, 0.062, -0.136), 0xc4cdd8],
        [new THREE.TorusGeometry(0.0076, 0.0014, 6, 14).translate(-0.022, 0.062, -0.131), 0xc8a862],
        [new THREE.CylinderGeometry(0.0038, 0.0038, 0.022, 8).rotateZ(Math.PI / 2).translate(-0.032, 0.062, -0.136), 0xb8c2ce],
      );
      const merged = buildMergedGeometry(entries.map(([g]) => g));
      const cBuf = new Float32Array(merged.attributes.position.count * 3);
      let off = 0;
      for (const [g, hex] of entries) {
        const col = new THREE.Color(hex);
        for (let k = 0; k < g.attributes.position.count; k++, off += 3) col.toArray(cBuf, off);
      }
      merged.setAttribute("color", new THREE.BufferAttribute(cBuf, 3));
      return merged;
    };
    const caliperGeo = buildMonoblocCaliperGeo();

    // Zero-light inner caliper bridge thermal bounce (all 4 corners share one compiled shader program; ZERO idle self-glow!)
    const makeCaliperMat = (heatUniform) => {
      const m = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
        ? new THREE.MeshPhysicalMaterial({
            color: 0xffffff,
            vertexColors: true,
            metalness: 0.80,
            roughness: 0.24,
            clearcoat: 0.35,
            clearcoatRoughness: 0.16,
            emissive: 0x000000,
            emissiveIntensity: 0.0,
            envMapIntensity: 1.35,
          })
        : stdMat(0xffffff, {
            vertexColors: true,
            metalness: 0.76,
            roughness: 0.24,
            emissive: 0x000000,
            emissiveIntensity: 0.0,
          });
      if (!translucent && typeof document !== "undefined") {
        m.customProgramCacheKey = () => "apex_caliper_thermal_bounce_2026";
        m.onBeforeCompile = (shader) => {
          shader.uniforms.uBrakeHeat = heatUniform;
          shader.vertexShader =
            "varying vec3 vCalPos;\nvarying vec3 vCalObjN;\n" +
            shader.vertexShader.replace(
              "#include <begin_vertex>",
              "#include <begin_vertex>\nvCalPos = position;\nvCalObjN = objectNormal;",
            );
          shader.fragmentShader =
            "uniform float uBrakeHeat;\nvarying vec3 vCalPos;\nvarying vec3 vCalObjN;\n" +
            shader.fragmentShader.replace(
              "#include <emissivemap_fragment>",
              `#include <emissivemap_fragment>
              float calH = clamp((uBrakeHeat - 0.44) / 0.56, 0.0, 1.0);
              if (calH > 0.001) {
                float calBridge = 1.0 - smoothstep(0.014, 0.042, abs(vCalPos.x));
                float calInner = clamp(normalize(vCalObjN).z, 0.0, 1.0);
                float calMask = 0.12 + 0.88 * max(calBridge, calInner);
                vec3 calBounce = mix(vec3(0.82, 0.04, 0.003), vec3(1.0, 0.16, 0.008), calH);
                totalEmissiveRadiance += calBounce * (pow(calH, 1.45) * 0.65 * calMask);
              }`,
            );
          applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
        };
      }
      return m;
    };

    // Sculpted inboard carbon wheel upright & expanded 2025 F1 crescent carbon brake-cooling scoop duct + internal flow splitter
    const uprightGeo = buildMergedGeometry([
      new THREE.CylinderGeometry(0.070, 0.078, 0.052, 18).rotateZ(Math.PI / 2),
      new THREE.CylinderGeometry(0.020, 0.024, 0.238, 10).translate(0, 0.004, 0),
      new THREE.CylinderGeometry(0.118, 0.118, 0.022, 24, 1, true).rotateZ(Math.PI / 2).translate(-0.012, 0, 0),
      // Steering knuckle arm boss projecting forward/rearward for tie-rod pickup
      new THREE.BoxGeometry(0.022, 0.022, 0.105).translate(0, -0.025, 0.052),
    ]);
    const buildBrakeDuctGeo = (sideSign) => buildMergedGeometry([
      // Vertical inboard carbon aero cake-tin deflector fence
      buildExtrudedAero([
        [-0.088, -0.108], [0.102, -0.092], [0.118, 0.036],
        [0.084, 0.120], [-0.060, 0.106], [-0.100, 0.018],
      ], 0.014, 0.003, 2).rotateY(Math.PI / 2),
      // P1-4: Expanded sculpted F1 crescent carbon brake-cooling scoop intake throat (cx = -sideSign*0.045, cy = 0.036, z = 0.165, ryTop = 0.062)
      buildLoftedSurface([
        { z: 0.165, cx: -sideSign * 0.045, cy: 0.036, rx: 0.032, ryTop: 0.062, ryBot: 0.046, nTop: 3.4, nBot: 3.4 },
        { z: 0.082, cx: -sideSign * 0.026, cy: 0.022, rx: 0.034, ryTop: 0.060, ryBot: 0.048, nTop: 3.2, nBot: 3.2 },
        { z: -0.025, cx: sideSign * 0.008, cy: 0.004, rx: 0.026, ryTop: 0.052, ryBot: 0.048, nTop: 3.0, nBot: 3.0 },
      ], 18, { front: false, back: true }),
      // Internal horizontal carbon flow splitter vane bisecting the crescent scoop intake throat
      new THREE.BoxGeometry(0.058, 0.005, 0.095).rotateY(sideSign * 0.16).translate(-sideSign * 0.038, 0.034, 0.126),
      // Horizontal lower brake-duct winglet strake
      new THREE.BoxGeometry(0.052, 0.007, 0.155).translate(-sideSign * 0.028, -0.078, 0.028),
    ]);
    const ductGeoR = buildBrakeDuctGeo(-1);
    const ductGeoL = buildBrakeDuctGeo(1);

    // Per-corner inboard upright & brake duct carbon materials with molten-orange rotor thermal bounce & crisp 3K weave
    const makeBrakeWellMat = (heatUniform, sideSign, isGloss) => {
      if (translucent || isRival || typeof document === "undefined") return isGloss ? carbonGloss : carbonSatin;
      const base = isGloss && typeof THREE.MeshPhysicalMaterial === "function"
        ? new THREE.MeshPhysicalMaterial({
            color: 0x424852,
            map: carbonTex.map ?? null,
            normalMap: carbonTex.normalMap ?? null,
            normalScale: new THREE.Vector2(0.42, 0.42),
            roughnessMap: carbonTex.roughnessMap ?? null,
            metalness: 0.18,
            roughness: 0.62,
            clearcoat: 0.58,
            clearcoatRoughness: 0.10,
            envMapIntensity: 0.72,
          })
        : stdMat(0x383e48, {
            map: carbonTex.map ?? null,
            normalMap: carbonTex.normalMap ?? null,
            normalScale: new THREE.Vector2(0.48, 0.48),
            roughnessMap: carbonTex.roughnessMap ?? null,
            metalness: 0.12,
            roughness: 1.0,
            envMapIntensity: 0.38,
          });
      return applyTriplanarCarbonShader(base, isGloss ? "gloss" : "satin", { heatUniform, sideSign });
    };

    // Compact metallic broken upright/hub stub revealed when a wheel corner snaps off (pre-built, zero runtime alloc)
    const brokenStubGeo = buildMergedGeometry([
      new THREE.CylinderGeometry(0.036, 0.046, 0.068, 10).rotateZ(Math.PI / 2),
      new THREE.CylinderGeometry(0.015, 0.022, 0.115, 7).rotateZ(Math.PI / 2).translate(0.042, -0.008, 0.006),
      new THREE.BoxGeometry(0.032, 0.095, 0.052).translate(-0.014, -0.012, 0),
    ]);
    const slotNames = ["FR", "FL", "RR", "RL"];
    rivalFrontCalMat = isRival ? makeCaliperMat(caliperHeats[0]) : null;
    rivalRearCalMat = isRival ? makeCaliperMat(caliperHeats[2]) : null;

    for (let hi = 0; hi < hardpoints.length; hi++) {
      const hp = hardpoints[hi];
      // Non-spinning wheel upright + sculpted carbon brake duct + 6-piston monobloc caliper centered on wheel
      const hubNode = new THREE.Group();
      hubNode.rotation.order = "YXZ";
      const upright = new THREE.Mesh(uprightGeo, makeBrakeWellMat(caliperHeats[hi], hp.side, false));
      upright.position.set(-hp.side * 0.165, 0, 0);
      const duct = new THREE.Mesh(hp.side > 0 ? ductGeoL : ductGeoR, makeBrakeWellMat(caliperHeats[hi], hp.side, true));
      duct.name = "AR-01 / brake duct " + slotNames[hi];
      duct.position.set(-hp.side * 0.155, 0.010, 0.012);
      const calMat = isRival ? (hi < 2 ? rivalFrontCalMat : rivalRearCalMat) : makeCaliperMat(caliperHeats[hi]);
      const caliper = new THREE.Mesh(caliperGeo, calMat);
      caliper.name = "AR-01 / caliper " + slotNames[hi];
      // Caliper sits inside the alloy wheel barrel — skip redundant shadow pass (-4 shadow draws/car)
      caliper.castShadow = false;
      caliper.userData.skipShadowCast = true;
      if (isRival) {
        upright.castShadow = false;
        upright.userData.skipShadowCast = true;
        upright.userData.skipReflection = true;
        duct.castShadow = false;
        duct.userData.skipShadowCast = true;
        duct.userData.skipReflection = true;
        caliper.userData.skipReflection = true;
      }
      // Shift 30 mm outboard to straddle our exposed brake rotor cleanly right behind the forged spokes!
      caliper.position.set(hp.side * 0.030, 0, 0);
      if (!hp.front) caliper.rotation.y = Math.PI;
      if (!isRival) {
        hubNode.add(upright, duct, caliper);
      } else {
        hubNode.add(duct, caliper);
      }
      suspGroup.add(hubNode);

      if (!isRival) {
        const brokenStub = new THREE.Mesh(brokenStubGeo, titaniumMat);
        brokenStub.name = "AR-01 / broken stub " + slotNames[hi];
        brokenStub.visible = false;
        suspGroup.add(brokenStub);
        suspRigs.push({
          side: hp.side,
          front: hp.front,
          hubNode,
          brokenStub,
          lastDmg: -1,
          lastDetached: false,
          lastPosInit: false,
          lastSteerY: 0,
          uFx: hp.uF[0], uFy: hp.uF[1], uFz: hp.uF[2],
          uRx: hp.uR[0], uRy: hp.uR[1], uRz: hp.uR[2],
          lFx: hp.lF[0], lFy: hp.lF[1], lFz: hp.lF[2],
          lRx: hp.lR[0], lRy: hp.lR[1], lRz: hp.lR[2],
          prx: hp.pr[0], pry: hp.pr[1], prz: hp.pr[2],
          rackX: hp.side * 0.205, rackY: 0.024, rackZ: 1.38,
        });
      } else {
        suspRigs.push({
          side: hp.side,
          front: hp.front,
          hubNode,
          brokenStub: null,
          lastDmg: -1,
          lastDetached: false,
          lastPosInit: false,
          lastSteerY: 0,
          uFx: hp.uF[0], uFy: hp.uF[1], uFz: hp.uF[2],
          uRx: hp.uR[0], uRy: hp.uR[1], uRz: hp.uR[2],
          lFx: hp.lF[0], lFy: hp.lF[1], lFz: hp.lF[2],
          lRx: hp.lR[0], lRy: hp.lR[1], lRz: hp.lR[2],
          prx: hp.pr[0], pry: hp.pr[1], prz: hp.pr[2],
          rackX: hp.side * 0.205, rackY: 0.024, rackZ: 1.38,
        });
      }
    }
    group.add(suspGroup);
  }
  // Two paired zero-light-cost additive wheel-well brake-heat glow washes (RR = slot 2 at -X, RL = slot 3 at +X):
  // outward caliper plane (for 3/4 & side angles) + rear-angled inboard plane (unmistakably visible from rear chase cam!).
  // Replaces PointLights whose visibility toggling caused 10+ second full-scene WebGL shader recompiles on Turn 1!
  let inCockpit = false;
  let headLevel = 0;
  const wheelDetached = [false, false, false, false]; // ABI order: FR=0, FL=1, RR=2, RL=3
  const frontBrakeGlows = [];
  const frontBrakeInnerGlows = [];
  const rearBrakeGlows = [];
  const rearBrakeChaseGlows = [];
  if (!skipInterior) {
    const glowTex = getRadialGlowTexture();
    // Fade wheel-well additive glow quads cleanly at grazing angles so plane edges never flash edge-on!
    const applyBrakeGlowFade = (mat) => {
      mat.customProgramCacheKey = () => "apex_brake_glow_quad_2026";
      mat.onBeforeCompile = (shader) => {
        shader.vertexShader =
          "varying vec3 vGlowN;\nvarying vec3 vGlowView;\n" +
          shader.vertexShader.replace(
            "#include <project_vertex>",
            `#include <project_vertex>
            vGlowN = normalize(normalMatrix * normal);
            vGlowView = -mvPosition.xyz;`,
          );
        shader.fragmentShader =
          "varying vec3 vGlowN;\nvarying vec3 vGlowView;\n" +
          shader.fragmentShader.replace(
            "#include <map_fragment>",
            `#include <map_fragment>
            vec3 glowViewDir = normalize(vGlowView);
            diffuseColor.a *= pow(abs(dot(normalize(vGlowN), glowViewDir)), 1.05);`,
          );
      };
      return mat;
    };
    // Paired zero-light-cost additive front wheel-well brake-disc glow washes (FR = slot 0 at -X, FL = slot 1 at +X)
    // Parented to hubNode so they steer & follow suspension travel cleanly under 65% front brake bias!
    for (let fi = 0; fi < 2; fi++) {
      const s = fi === 0 ? -1 : 1;
      const fgMat = applyBrakeGlowFade(new THREE.MeshBasicMaterial({
        map: glowTex,
        color: 0xff440e,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }));
      const fg = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.54), fgMat);
      fg.position.set(s * 0.04, -0.05, 0);
      fg.rotation.y = s * Math.PI * 0.5;
      fg.visible = true;
      fg.renderOrder = 6;
      fg.name = "AR-01 / " + (s < 0 ? "FR" : "FL") + " brake glow";
      (suspRigs[fi]?.hubNode ?? group).add(fg);
      frontBrakeGlows.push(fg);

      const fInnerMat = applyBrakeGlowFade(new THREE.MeshBasicMaterial({
        map: glowTex,
        color: 0xff5c18,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }));
      const fInner = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.40), fInnerMat);
      fInner.position.set(-s * 0.14, -0.04, -0.06);
      fInner.rotation.y = s * 0.42;
      fInner.visible = true;
      fInner.renderOrder = 6;
      fInner.name = "AR-01 / " + (s < 0 ? "FR" : "FL") + " inner brake glow";
      (suspRigs[fi]?.hubNode ?? group).add(fInner);
      frontBrakeInnerGlows.push(fInner);
    }
    // Paired rear wheel-well brake-disc glow washes (RR = slot 2 at -X, RL = slot 3 at +X)
    // Parented directly to suspRigs[2/3].hubNode so they track kerb travel & rear camber without ever detaching!
    for (let ri = 0; ri < 2; ri++) {
      const s = ri === 0 ? -1 : 1;
      const rearHub = suspRigs[ri + 2]?.hubNode ?? group;
      const gMat = applyBrakeGlowFade(new THREE.MeshBasicMaterial({
        map: glowTex,
        color: 0xff3a0c,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }));
      const glow = new THREE.Mesh(new THREE.PlaneGeometry(0.68, 0.58), gMat);
      glow.position.set(s * 0.02, -0.05, 0);
      glow.rotation.y = s * Math.PI * 0.5;
      glow.visible = true;
      glow.renderOrder = 6;
      glow.name = "AR-01 / " + (s < 0 ? "RR" : "RL") + " brake glow";
      rearHub.add(glow);
      rearBrakeGlows.push(glow);

      const chaseMat = applyBrakeGlowFade(new THREE.MeshBasicMaterial({
        map: glowTex,
        color: 0xff5c18,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }));
      const chaseGlow = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.48), chaseMat);
      chaseGlow.position.set(-s * 0.14, -0.02, -0.08);
      chaseGlow.rotation.y = s * 0.36;
      chaseGlow.visible = true;
      chaseGlow.renderOrder = 6;
      chaseGlow.name = "AR-01 / " + (s < 0 ? "RR" : "RL") + " rear brake glow";
      rearHub.add(chaseGlow);
      rearBrakeChaseGlows.push(chaseGlow);
    }
  }
  const syncFrontBrakeLight = (idx) => {
    const glow = frontBrakeGlows[idx];
    if (!glow) return;
    const h = caliperHeats[idx].value;
    const heatActive = h > 0.44 && !wheelDetached[idx];
    const outerActive = heatActive && !inCockpit;
    const hEff = heatActive ? (h - 0.44) / 0.56 : 0;
    const nightScale = 0.78 + 0.22 * Math.min(1, headLevel);
    const op = heatActive ? Math.min(0.92, Math.pow(hEff, 1.08) * 0.92 * nightScale) : 0;
    glow.material.opacity = outerActive ? op : 0;
    const innerGlow = frontBrakeInnerGlows[idx];
    if (innerGlow) {
      // Allow restrained warm-amber rotor firelight (0.36x) inside visible front wheels from cockpit POV,
      // while keeping outer wheel-well wash & ALL rear brake glows strictly 0 in cockpit!
      innerGlow.material.opacity = heatActive ? Math.min(0.96, op * 1.18) * (inCockpit ? 0.36 : 1.0) : 0;
    }
  };
  const syncRearBrakeLight = (idx) => {
    const glow = rearBrakeGlows[idx];
    if (!glow) return;
    const h = caliperHeats[idx + 2].value;
    const active = h > 0.44 && !inCockpit && !wheelDetached[idx + 2];
    const hEff = active ? (h - 0.44) / 0.56 : 0;
    const nightScale = 0.78 + 0.22 * Math.min(1, headLevel);
    const op = active ? Math.min(0.85, Math.pow(hEff, 1.15) * 0.85 * nightScale) : 0;
    glow.material.opacity = op;
    const chaseGlow = rearBrakeChaseGlows[idx];
    if (chaseGlow) chaseGlow.material.opacity = active ? Math.min(0.95, op * 1.25) : 0;
  };
  const syncRearBrakeLights = () => {
    for (let i = 0; i < frontBrakeGlows.length; i++) syncFrontBrakeLight(i);
    for (let i = 0; i < rearBrakeGlows.length; i++) syncRearBrakeLight(i);
  };
  // Zero-cost cockpit-only night/wet OLED & instrument bounce fill (active strictly when inCockpit && (headLevel > 0.2 || wetness > 0.35)!)
  const syncCockpitNightFill = () => {
    const wetVal = Math.max(0, lastWetness);
    const nightFill = headLevel > 0.2 ? Math.min(1, (headLevel - 0.2) / 0.8) : 0;
    const wetFill = wetVal > 0.35 ? Math.min(0.68, ((wetVal - 0.35) / 0.65) * 0.68) : 0;
    const fill = inCockpit ? Math.max(nightFill, wetFill) : 0;
    cockpitNightFill.value = fill;
    if (!inCockpit) shiftGlowCol.value.setRGB(0, 0, 0);
    for (let i = 0; i < cockpitNightMats.length; i++) {
      const entry = cockpitNightMats[i];
      entry.mat.emissiveIntensity = fill * entry.peak;
    }
  };
  let haloCockpitMode = "hidden"; // "hidden" | "ghosted" | "solid" (default "hidden" preserves onboard sightline!)
  group.userData.haloCockpitMode = haloCockpitMode;
  const syncHaloCockpitState = () => {
    if (!pillar || isRival) return;
    if (!inCockpit) {
      pillar.visible = true;
      haloPostMat.opacity = translucent ? opacity : 1.0;
      haloPostMat.depthWrite = !translucent;
      haloGhostUniform.value = 0;
    } else if (haloCockpitMode === "solid") {
      pillar.visible = true;
      haloPostMat.opacity = translucent ? opacity : 1.0;
      haloPostMat.depthWrite = !translucent;
      haloGhostUniform.value = 0;
    } else if (haloCockpitMode === "ghosted") {
      pillar.visible = true;
      haloPostMat.opacity = translucent ? opacity * 0.35 : 1.0;
      haloPostMat.depthWrite = false;
      haloGhostUniform.value = 1.0;
    } else {
      pillar.visible = false;
      haloPostMat.opacity = translucent ? opacity : 1.0;
      haloPostMat.depthWrite = !translucent;
      haloGhostUniform.value = 0;
    }
  };
  /** Configure cockpit Halo center-post visibility: "hidden" (default) | "ghosted" | "solid". */
  group.userData.setHaloCockpitMode = (mode = "hidden") => {
    haloCockpitMode = (mode === "ghosted" || mode === "solid") ? mode : "hidden";
    group.userData.haloCockpitMode = haloCockpitMode;
    syncHaloCockpitState();
  };
  group.userData.getHaloCockpitMode = () => haloCockpitMode;
  /** Zero-allocation stint bodywork race wear setter: vec4(marbles, brakeDust, mudSplatter, exhaustSoot) in 0..1. */
  group.userData.setRaceWear = (marbles = 0, brakeDust = 0, mudSplatter = 0, exhaustSoot = 0) => {
    if (marbles && typeof marbles === "object") {
      if (Array.isArray(marbles) || ArrayBuffer.isView(marbles)) {
        raceWearUniform.value.set(
          THREE.MathUtils.clamp(Number.isFinite(marbles[0]) ? marbles[0] : 0, 0, 1),
          THREE.MathUtils.clamp(Number.isFinite(marbles[1]) ? marbles[1] : 0, 0, 1),
          THREE.MathUtils.clamp(Number.isFinite(marbles[2]) ? marbles[2] : 0, 0, 1),
          THREE.MathUtils.clamp(Number.isFinite(marbles[3]) ? marbles[3] : 0, 0, 1),
        );
      } else if ("x" in marbles && "y" in marbles && "z" in marbles && "w" in marbles) {
        raceWearUniform.value.set(
          THREE.MathUtils.clamp(Number.isFinite(marbles.x) ? marbles.x : 0, 0, 1),
          THREE.MathUtils.clamp(Number.isFinite(marbles.y) ? marbles.y : 0, 0, 1),
          THREE.MathUtils.clamp(Number.isFinite(marbles.z) ? marbles.z : 0, 0, 1),
          THREE.MathUtils.clamp(Number.isFinite(marbles.w) ? marbles.w : 0, 0, 1),
        );
      } else {
        raceWearUniform.value.set(
          THREE.MathUtils.clamp(Number.isFinite(marbles.marbles) ? marbles.marbles : 0, 0, 1),
          THREE.MathUtils.clamp(Number.isFinite(marbles.brakeDust) ? marbles.brakeDust : 0, 0, 1),
          THREE.MathUtils.clamp(Number.isFinite(marbles.mudSplatter) ? marbles.mudSplatter : 0, 0, 1),
          THREE.MathUtils.clamp(Number.isFinite(marbles.exhaustSoot) ? marbles.exhaustSoot : 0, 0, 1),
        );
      }
      if (deformable && !translucent) _liveWheelBridge.marbles = raceWearUniform.value.x;
      return;
    }
    raceWearUniform.value.set(
      THREE.MathUtils.clamp(Number.isFinite(marbles) ? marbles : 0, 0, 1),
      THREE.MathUtils.clamp(Number.isFinite(brakeDust) ? brakeDust : 0, 0, 1),
      THREE.MathUtils.clamp(Number.isFinite(mudSplatter) ? mudSplatter : 0, 0, 1),
      THREE.MathUtils.clamp(Number.isFinite(exhaustSoot) ? exhaustSoot : 0, 0, 1),
    );
    if (deformable && !translucent) _liveWheelBridge.marbles = raceWearUniform.value.x;
  };
  /** Track cockpit camera state and immediately suppress/restore rear brake wheel-well lights & night cockpit fill. */
  group.userData.setCockpitView = (cockpit) => {
    inCockpit = !!cockpit;
    syncHaloCockpitState();
    if (!translucent) {
      syncRearBrakeLights();
      syncCockpitNightFill();
    }
  };
  let emptySeatShowcase = false;
  /** Showcase mode for overhead open-cockpit seat inspection: hides seated driver body/legs while keeping bucket seat & 6-point harness visible. */
  group.userData.setEmptySeatShowcase = (empty) => {
    emptySeatShowcase = !!empty;
    driverLegsGroup.visible = !emptySeatShowcase;
    if (emptySeatShowcase) driverGroup.visible = false;
    if (driverRig) driverRig.armsGroup.visible = wheelRig.visible && !emptySeatShowcase;
  };
  /** Zero-allocation detached-wheel hook (slot 0=FR, 1=FL, 2=RR, 3=RL).
   *  Mutates zero materials; suppresses/restores rear brake glow washes cleanly. */
  group.userData.setWheelDetached = (slot, detached) => {
    if (slot < 0 || slot >= 4) return;
    const isDet = !!detached;
    if (wheelDetached[slot] === isDet) return;
    wheelDetached[slot] = isDet;
    const rig = suspRigs[slot];
    if (rig) {
      rig.hubNode.visible = !isDet;
      if (!isDet && rig.brokenStub) rig.brokenStub.visible = false;
    }
    if (slot >= 2 && isDet) {
      const hi = slot - 2;
      if (halfShafts) {
        halfShafts.setMatrixAt(hi, _ZERO_SCALE_MAT);
        halfShafts.instanceMatrix.needsUpdate = true;
      }
      if (cvBoots) {
        cvBoots.setMatrixAt(hi * 2, _ZERO_SCALE_MAT);
        cvBoots.setMatrixAt(hi * 2 + 1, _ZERO_SCALE_MAT);
        cvBoots.instanceMatrix.needsUpdate = true;
      }
    }
    if (!translucent) {
      if (slot < 2) syncFrontBrakeLight(slot);
      else syncRearBrakeLight(slot - 2);
    }
  };
  /** Zero-allocation inner caliper thermal bounce & front/rear wheel-well firelight hook (slot 0..3, heat 0..1). */
  group.userData.setCaliperGlow = (slot, heat) => {
    if (translucent || slot < 0 || slot >= caliperHeats.length) return;
    const h = heat <= 0 ? 0 : heat >= 1 ? 1 : heat;
    caliperHeats[slot].value = h;
    if (slot < 2) syncFrontBrakeLight(slot);
    else syncRearBrakeLight(slot - 2);
  };

  // --- E. Dynamic Dusk/Night Volumetric Headlight Beam Cones (player car only)
  const headlightBeamGroup = new THREE.Group();
  let beamMat = null;
  if (!translucent) {
    const beamTex = getBeamTexture();
    beamMat = new THREE.MeshBasicMaterial({
      map: beamTex,
      color: 0xf4f8ff,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    // Volumetric scatter is strongest looking down a beam. Fade at the
    // silhouette so rain and night do not expose the two cone outlines.
    beamMat.customProgramCacheKey = () => "apex_headlight_beam_2026";
    beamMat.onBeforeCompile = shader => {
      shader.vertexShader = "varying float vBeam;\n" + shader.vertexShader.replace(
        "#include <project_vertex>", `#include <project_vertex>
         float facing = abs(dot(normalize(normalMatrix * normal),normalize(mvPosition.xyz)));
         vBeam = smoothstep(.02,.44,facing);`);
      shader.fragmentShader = "varying float vBeam;\n" + shader.fragmentShader.replace(
        "#include <map_fragment>", "#include <map_fragment>\n diffuseColor.a *= vBeam;");
    };
    const coneLen = 11.5;
    const coneGeo = new THREE.CylinderGeometry(0.06, 1.38, coneLen, 16, 1, true);
    // Align narrow tip at z=0, flaring along +Z
    coneGeo.translate(0, -coneLen * 0.5, 0);
    coneGeo.rotateX(-Math.PI / 2);
    for (const s of [-1, 1]) {
      const cone = new THREE.Mesh(coneGeo, beamMat);
      cone.position.set(s * 0.21, 0.15, 1.66);
      cone.rotation.x = 0.045; // pitched slightly downward onto the tarmac
      cone.rotation.y = s * 0.05;
      headlightBeamGroup.add(cone);
    }
    headlightBeamGroup.visible = false;
    group.add(headlightBeamGroup);
  }

  // --- F. Twin Exhaust-Nozzle Mach-Diamond Core Jets (synchronized cleanly with effects._flameGroup!)
  // Compact blue-white nozzle cores seated inside the twin titanium pipe tips — avoids double-layered
  // overlap with effects._flameGroup's downstream HDR orange plume while anchoring fire cleanly to both pipes!
  const flameGroup = new THREE.Group();
  const flameCones = [];
  let flameInnerMat = null;
  if (!translucent) {
    const flameTex = getFlameTexture();
    flameInnerMat = new THREE.MeshBasicMaterial({
      map: flameTex,
      color: 0xd4f6ff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    // Crisp compact Mach shock-diamond core seated inside each titanium nozzle (z=0 -> z=-0.24)
    const coreGeo = new THREE.CylinderGeometry(0.032, 0.004, 0.24, 10, 1, true);
    coreGeo.translate(0, -0.12, 0);
    coreGeo.rotateX(Math.PI / 2);

    for (const s of [-1, 1]) {
      const jet = new THREE.Mesh(coreGeo, flameInnerMat);
      jet.position.set(s * 0.092, 0.215, -2.125);
      flameGroup.add(jet);
      flameCones.push(jet);
    }
    flameGroup.visible = false;
    group.add(flameGroup);
  }

  // --- F2. Zero-light-cost additive asymmetric rear crimson tarmac-bounce wash under diffuser
  // Peaks beneath diffuser/endplate brake strips with inverse-square rearward decay (zero detached spotlight disc!).
  let rearGlowWash = null;
  if (!translucent) {
    const washMat = new THREE.MeshBasicMaterial({
      map: getRearBounceTexture(),
      color: 0xe8141a,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const washGeo = new THREE.PlaneGeometry(1.90, 1.55);
    washGeo.rotateZ(Math.PI);
    rearGlowWash = new THREE.Mesh(washGeo, washMat);
    rearGlowWash.rotation.x = -Math.PI * 0.5;
    rearGlowWash.position.set(0, -0.30, -2.38);
    rearGlowWash.renderOrder = 5;
    rearGlowWash.name = "AR-01 / rear tarmac glow";
    if (isRival) rearGlowWash.visible = false;
    group.add(rearGlowWash);
  }
  // Backwards-compatible no-op (presentation.js wheel-plane createContactPatch is the sole underbody shadow)
  group.userData.setContactShadowOpacity = () => {};

  // =========================================================================
  // LIVE COSMETIC HOOKS (ZERO PER-FRAME ALLOCATIONS!)
  // =========================================================================

  /** Orient a unit-length +Z rod strictly in car-local space from A -> B (zero allocs). */
  function orientRod(mesh, ax, ay, az, bx, by, bz) {
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-5) return;
    mesh.position.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    _rodDir.set(dx / len, dy / len, dz / len);
    mesh.quaternion.setFromUnitVectors(_Z_AXIS, _rodDir);
    mesh.scale.set(1, 1, len);
  }

  /** Roll-aligned limb frame from A -> B with dorsal +Y following upHint (zero allocs). */
  function orientLimb(mesh, ax, ay, az, bx, by, bz, upHint, fallbackUp) {
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-5) return;
    mesh.position.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    _limbZ.set(dx / len, dy / len, dz / len);
    _limbY.copy(upHint).addScaledVector(_limbZ, -upHint.dot(_limbZ));
    if (_limbY.lengthSq() < 1e-4) {
      _limbY.copy(fallbackUp).addScaledVector(_limbZ, -fallbackUp.dot(_limbZ));
    }
    if (_limbY.lengthSq() < 1e-6) {
      mesh.quaternion.setFromUnitVectors(_Z_AXIS, _limbZ);
    } else {
      _limbY.normalize();
      _limbX.crossVectors(_limbY, _limbZ).normalize();
      _limbMat.makeBasis(_limbX, _limbY, _limbZ);
      mesh.quaternion.setFromRotationMatrix(_limbMat);
    }
    mesh.scale.set(1, 1, len);
  }

  const rod = new THREE.Object3D();
  const _UP_HINT = new THREE.Vector3(0, 1, 0);
  const _FALLBACK_UP = new THREE.Vector3(0, 0, 1);
  function writeAeroRod(batch, index, ax, ay, az, bx, by, bz) {
    orientLimb(rod, ax, ay, az, bx, by, bz, _UP_HINT, _FALLBACK_UP);
    rod.updateMatrix();
    batch.setMatrixAt(index, rod.matrix);
  }
  function syncDrsActuatorRod(rx) {
    if (!drsActuatorRod) return;
    const cosR = Math.cos(rx);
    const sinR = Math.sin(rx);
    const pinY = DRS_HINGE_Y + DRS_CLEVIS_LOCAL_Y * cosR - DRS_CLEVIS_LOCAL_Z * sinR;
    const pinZ = DRS_HINGE_Z + DRS_CLEVIS_LOCAL_Y * sinR + DRS_CLEVIS_LOCAL_Z * cosR;
    orientRod(drsActuatorRod, DRS_POD_X, DRS_POD_Y, DRS_POD_Z, 0, pinY, pinZ);
  }
  syncDrsActuatorRod(0);
  function writeRodEnds(baseIdx, ax, ay, az, bx, by, bz, hideOuter = false) {
    if (!rodEnds) return;
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-5) return;
    _rodDir.set(dx / len, dy / len, dz / len);
    rod.position.set(ax, ay, az);
    rod.quaternion.setFromUnitVectors(_Z_AXIS, _rodDir);
    rod.scale.set(1, 1, 1);
    rod.updateMatrix();
    rodEnds.setMatrixAt(baseIdx, rod.matrix);

    if (hideOuter) {
      rod.scale.set(0, 0, 0);
    } else {
      _rodDir.negate();
      rod.position.set(bx, by, bz);
      rod.quaternion.setFromUnitVectors(_Z_AXIS, _rodDir);
      rod.scale.set(1, 1, 1);
    }
    rod.updateMatrix();
    rodEnds.setMatrixAt(baseIdx + 1, rod.matrix);
  }
  function updateFrontTieRod(i, steerY) {
    if (!tieRods || i > 1 || i >= suspRigs.length) return;
    const r = suspRigs[i];
    if (!r.lastPosInit) return;
    const wp = r.hubNode.position;
    if (r.lastDetached) {
      const endX = r.rackX + (wp.x - r.side * 0.165 - r.rackX) * 0.42;
      const endY = Math.max(-0.13, r.rackY - 0.068);
      const endZ = r.rackZ + 0.018;
      writeAeroRod(tieRods, i, r.rackX, r.rackY, r.rackZ, endX, endY, endZ);
      writeRodEnds(40 + i * 2, r.rackX, r.rackY, r.rackZ, endX, endY, endZ, true);
    } else {
      const cs = Math.cos(steerY), sn = Math.sin(steerY);
      const lx = -r.side * 0.155, ly = -0.025, lz = 0.092;
      const armX = wp.x + lx * cs + lz * sn;
      const armY = wp.y + ly;
      const armZ = wp.z - lx * sn + lz * cs;
      writeAeroRod(tieRods, i, r.rackX, r.rackY, r.rackZ, armX, armY, armZ);
      writeRodEnds(40 + i * 2, r.rackX, r.rackY, r.rackZ, armX, armY, armZ, false);
    }
  }

  /** Update articulated double-wishbone V-arms, pushrods, tie-rods, titanium heim rod-ends, uprights & calipers (zero allocs).
   *  Optional `damageState = { wheelDamage, wheelDetached }` (ABI order FR, FL, RR, RL)
   *  visibly kinks/bends damaged arms (>0.25) and snaps detached corners to drooping broken stubs. */
  group.userData.updateSuspension = (wheelLocalPos, damageState = null) => {
    if (!wheelLocalPos || suspRigs.length === 0) return;
    const dmgArr = damageState?.wheelDamage;
    const detArr = damageState?.wheelDetached;
    let changed = false;
    for (let i = 0; i < suspRigs.length; i++) {
      const r = suspRigs[i];
      const wp = wheelLocalPos[i];
      if (!wp) continue;
      const rawDmg = dmgArr ? (dmgArr[i] || 0) : 0;
      const dmg = rawDmg <= 0 ? 0 : rawDmg >= 1 ? 1 : rawDmg;
      if (deformable && !translucent) _liveWheelBridge.wheelDamage[i] = dmg;
      const det = detArr ? !!detArr[i] : wheelDetached[i];
      if (r.lastPosInit && r.hubNode.position.equals(wp) && r.lastDmg === dmg && r.lastDetached === det) continue;
      changed = true;
      r.lastPosInit = true;
      r.lastDmg = dmg;
      r.lastDetached = det;

      const wx = wp.x;
      const wy = wp.y;
      const wz = wp.z;
      const jointX = wx - r.side * 0.165;
      const upY = wy + 0.112;
      const loY = wy - 0.105;

      // Track non-spinning upright + aero brake duct + 6-piston caliper position & exact wheel camber
      r.hubNode.position.set(wx, wy, wz);
      const suspBump = THREE.MathUtils.clamp(wy - (r.front ? 0.02627 : 0.03690), -0.12, 0.12);
      const camberZ = r.side * ((r.front ? 0.02617994 : 0.01745329) + 0.6981317 * suspBump);

      if (det) {
        // Snapped corner: clamp all outer tips cleanly above ground (y >= -0.13) and
        // converge BOTH lower wishbone legs + pushrod directly into r.brokenStub's exact anchor!
        r.hubNode.visible = false;
        const midLoX = (r.lFx + r.lRx) * 0.5;
        const stubX = midLoX + (jointX - midLoX) * 0.42;
        const stubY = Math.max(-0.125, Math.min(r.lFy - 0.005, loY - 0.020));
        const stubZ = wz + (r.front ? 0.010 : -0.010);
        if (r.brokenStub) {
          r.brokenStub.visible = true;
          r.brokenStub.position.set(stubX, stubY, stubZ);
          r.brokenStub.rotation.set(0.24, r.side < 0 ? Math.PI : 0, -r.side * 0.36);
        }
        const uFEndX = r.uFx + (jointX - r.uFx) * 0.46;
        const uFEndY = Math.max(-0.13, r.uFy + (upY - r.uFy) * 0.46 - 0.074);
        const uFEndZ = r.uFz + (wz - r.uFz) * 0.46 + 0.020;
        const uREndX = r.uRx + (jointX - r.uRx) * 0.42;
        const uREndY = Math.max(-0.13, r.uRy + (upY - r.uRy) * 0.42 - 0.058);
        const uREndZ = r.uRz + (wz - r.uRz) * 0.42 - 0.022;
        const loAnchorY = Math.max(-0.13, stubY - 0.010);
        const prAnchorY = Math.max(-0.13, stubY + 0.032);
        writeAeroRod(wishbones, i * 4, r.uFx, r.uFy, r.uFz, uFEndX, uFEndY, uFEndZ);
        writeAeroRod(wishbones, i * 4 + 1, r.uRx, r.uRy, r.uRz, uREndX, uREndY, uREndZ);
        writeAeroRod(wishbones, i * 4 + 2, r.lFx, r.lFy, r.lFz, stubX, loAnchorY, stubZ);
        writeAeroRod(wishbones, i * 4 + 3, r.lRx, r.lRy, r.lRz, stubX, loAnchorY, stubZ);
        writeAeroRod(pushrods, i, r.prx, r.pry, r.prz, stubX, prAnchorY, stubZ);
        writeRodEnds(i * 8, r.uFx, r.uFy, r.uFz, uFEndX, uFEndY, uFEndZ, true);
        writeRodEnds(i * 8 + 2, r.uRx, r.uRy, r.uRz, uREndX, uREndY, uREndZ, true);
        writeRodEnds(i * 8 + 4, r.lFx, r.lFy, r.lFz, stubX, loAnchorY, stubZ, true);
        writeRodEnds(i * 8 + 6, r.lRx, r.lRy, r.lRz, stubX, loAnchorY, stubZ, true);
        writeRodEnds(32 + i * 2, r.prx, r.pry, r.prz, stubX, prAnchorY, stubZ, true);
      } else if (dmg > 0.25) {
        // Bent/kinked corner: deterministic wishbone sag, toe/camber kink & bent upright tilt
        r.hubNode.visible = true;
        if (r.brokenStub) r.brokenStub.visible = false;
        const bend = (dmg - 0.25) / 0.75;
        r.hubNode.rotation.z = camberZ + r.side * bend * 0.14;
        const uJx = jointX - r.side * 0.045 * bend;
        const uJy = upY - 0.038 * bend;
        const uJz = wz + 0.032 * bend * (r.front ? -1 : 1);
        const lJx = jointX + r.side * 0.022 * bend;
        const lJy = loY - 0.024 * bend;
        const lJz = wz - 0.026 * bend * (r.front ? -1 : 1);
        const prJx = jointX - r.side * 0.034 * bend;
        const prJy = loY + 0.02 - 0.030 * bend;
        const prJz = wz + 0.022 * bend;
        writeAeroRod(wishbones, i * 4, r.uFx, r.uFy, r.uFz, uJx, uJy, uJz + 0.014 * bend);
        writeAeroRod(wishbones, i * 4 + 1, r.uRx, r.uRy, r.uRz, uJx, uJy - 0.012 * bend, uJz - 0.012 * bend);
        writeAeroRod(wishbones, i * 4 + 2, r.lFx, r.lFy, r.lFz, lJx, lJy, lJz + 0.010 * bend);
        writeAeroRod(wishbones, i * 4 + 3, r.lRx, r.lRy, r.lRz, lJx, lJy - 0.010 * bend, lJz - 0.014 * bend);
        writeAeroRod(pushrods, i, r.prx, r.pry, r.prz, prJx, prJy, prJz);
        writeRodEnds(i * 8, r.uFx, r.uFy, r.uFz, uJx, uJy, uJz + 0.014 * bend, false);
        writeRodEnds(i * 8 + 2, r.uRx, r.uRy, r.uRz, uJx, uJy - 0.012 * bend, uJz - 0.012 * bend, false);
        writeRodEnds(i * 8 + 4, r.lFx, r.lFy, r.lFz, lJx, lJy, lJz + 0.010 * bend, false);
        writeRodEnds(i * 8 + 6, r.lRx, r.lRy, r.lRz, lJx, lJy - 0.010 * bend, lJz - 0.014 * bend, false);
        writeRodEnds(32 + i * 2, r.prx, r.pry, r.prz, prJx, prJy, prJz, false);
      } else {
        // Pristine intact suspension geometry (NACA airfoil wishbones kept strictly horizontal in airflow!)
        r.hubNode.visible = true;
        r.hubNode.rotation.z = camberZ;
        if (r.brokenStub) r.brokenStub.visible = false;
        // Upper V-wishbone (front & rear legs)
        writeAeroRod(wishbones, i * 4, r.uFx, r.uFy, r.uFz, jointX, upY, wz);
        writeAeroRod(wishbones, i * 4 + 1, r.uRx, r.uRy, r.uRz, jointX, upY, wz);
        // Lower V-wishbone (front & rear legs)
        writeAeroRod(wishbones, i * 4 + 2, r.lFx, r.lFy, r.lFz, jointX, loY, wz);
        writeAeroRod(wishbones, i * 4 + 3, r.lRx, r.lRy, r.lRz, jointX, loY, wz);
        // Diagonal pushrod (chassis rocker -> lower upright clevis)
        writeAeroRod(pushrods, i, r.prx, r.pry, r.prz, jointX, loY + 0.02, wz);
        writeRodEnds(i * 8, r.uFx, r.uFy, r.uFz, jointX, upY, wz, false);
        writeRodEnds(i * 8 + 2, r.uRx, r.uRy, r.uRz, jointX, upY, wz, false);
        writeRodEnds(i * 8 + 4, r.lFx, r.lFy, r.lFz, jointX, loY, wz, false);
        writeRodEnds(i * 8 + 6, r.lRx, r.lRy, r.lRz, jointX, loY, wz, false);
        writeRodEnds(32 + i * 2, r.prx, r.pry, r.prz, jointX, loY + 0.02, wz, false);
      }
      if (i < 2) {
        updateFrontTieRod(i, r.lastSteerY);
        const bc = group.userData.frontBellcranks?.[i];
        if (bc) bc.rotation.z = -r.side * THREE.MathUtils.clamp(suspBump * 3.8, -0.32, 0.32);
      } else if (halfShafts || cvBoots) {
        // Articulated rear carbon half-shaft + inner/outer corrugated CV boots (hidden when rear wheel detached)
        const hi = i - 2;
        if (det) {
          if (halfShafts) halfShafts.setMatrixAt(hi, _ZERO_SCALE_MAT);
          if (cvBoots) {
            cvBoots.setMatrixAt(hi * 2, _ZERO_SCALE_MAT);
            cvBoots.setMatrixAt(hi * 2 + 1, _ZERO_SCALE_MAT);
          }
        } else {
          const gbX = r.side * 0.118, gbY = 0.068, gbZ = -1.30;
          const hubX = wx - r.side * 0.148, hubY = wy, hubZ = wz;
          if (halfShafts) writeAeroRod(halfShafts, hi, gbX, gbY, gbZ, hubX, hubY, hubZ);
          if (cvBoots) {
            const dx = hubX - gbX, dy = hubY - gbY, dz = hubZ - gbZ;
            const len = Math.hypot(dx, dy, dz);
            if (len > 1e-4) {
              _rodDir.set(dx / len, dy / len, dz / len);
              rod.quaternion.setFromUnitVectors(_Z_AXIS, _rodDir);
              rod.scale.set(1, 1, 1);
              rod.position.set(gbX + dx * 0.14, gbY + dy * 0.14, gbZ + dz * 0.14);
              rod.updateMatrix();
              cvBoots.setMatrixAt(hi * 2, rod.matrix);
              _rodDir.negate();
              rod.quaternion.setFromUnitVectors(_Z_AXIS, _rodDir);
              rod.position.set(gbX + dx * 0.86, gbY + dy * 0.86, gbZ + dz * 0.86);
              rod.updateMatrix();
              cvBoots.setMatrixAt(hi * 2 + 1, rod.matrix);
            }
          }
        }
      }
    }
    if (changed) {
      wishbones.instanceMatrix.needsUpdate = true;
      pushrods.instanceMatrix.needsUpdate = true;
      if (tieRods) tieRods.instanceMatrix.needsUpdate = true;
      if (rodEnds) rodEnds.instanceMatrix.needsUpdate = true;
      if (halfShafts) halfShafts.instanceMatrix.needsUpdate = true;
      if (cvBoots) cvBoots.instanceMatrix.needsUpdate = true;
    }
  };

  /** Build a full-detail rolling/bouncing 3D detached wheel clone with torn inboard hub stub
   *  for boot-time pooling in destruction.js (slot 0=FR, 1=FL, 2=RR, 3=RL). */
  group.userData.buildDetachedWheelClone = (slot = 0) => {
    const w = buildWheel(1, activeTeam.rimLipHex, slot >= 2);
    const side = (slot % 2) ? 1 : -1; // +X is left (FL=1, RL=3)
    const stubGeo = new THREE.CylinderGeometry(0.028, 0.038, 0.095, 10);
    stubGeo.rotateZ(Math.PI / 2);
    const stubMat = new THREE.MeshStandardMaterial({
      color: TITANIUM_HEX,
      metalness: 0.90,
      roughness: 0.24,
      envMapIntensity: 1.2,
    });
    const stub = new THREE.Mesh(stubGeo, stubMat);
    stub.position.set(-side * 0.135, 0, 0);
    stub.name = "AR-01 / detached axle stub";
    w.add(stub);
    w.name = "AR-01 / detached wheel " + slot;
    w.userData.slot = slot;
    w.userData.isDetachedWheel = true;
    return w;
  };

  // Keep the eye inside the helmet at visor height. The downward gaze is
  // defined by the useful viewport fraction so the wheel remains legible
  // across vertical FOV changes without stretching or relocating the car.
  // When `feel` (CockpitFeel output) is supplied, applies vestibulo-ocular
  // horizon lock, 2nd-order neck/suspension shock motion, and look-to-apex
  // while keeping `camera.up` clean for all other camera seats.
  const gaze = new THREE.Vector3();
  const _chassisUp = new THREE.Vector3();
  const _worldUp = new THREE.Vector3(0, 1, 0);
  group.userData.placeCockpitEye = (
    camera, lateral = 0, longitudinal = 0, fov = 62, feel = null, horizonLock = 0,
    glanceYaw = 0, gradeRoll = 0, ergo = null,
  ) => {
    const seatY = ergo && Number.isFinite(ergo.seatY) ? THREE.MathUtils.clamp(ergo.seatY, -0.055, 0.065) : 0;
    const seatZ = ergo && Number.isFinite(ergo.seatZ) ? THREE.MathUtils.clamp(ergo.seatZ, -0.095, 0.095) : 0;
    const seatPitch = ergo && Number.isFinite(ergo.seatPitch) ? THREE.MathUtils.clamp(ergo.seatPitch, -0.10, 0.10) : 0;
    const isHelmet = Boolean(ergo?.isHelmet);
    if (isHelmet && driverGroup) driverGroup.visible = false;
    const helmetForwardZ = isHelmet ? 0.015 : 0;
    const helmetGain = isHelmet ? 1.15 : 1.0;

    const shift = feel ? feel.headX : lateral * .24;
    const eyeY = .579 + seatY + (feel ? feel.headY : 0);
    const eyeZ = -.073 + seatZ + helmetForwardZ + (feel ? feel.headZ : longitudinal * .22);
    const tilt = .203 - (Math.min(85, Math.max(40, fov)) - 40) * .0039;
    camera.position.set(shift, eyeY, eyeZ).applyQuaternion(group.quaternion).add(group.position);
    const gazeX = feel ? shift : shift + lateral * 1.45;
    gaze.set(gazeX, eyeY - tilt * 30, eyeZ + 30)
      .applyQuaternion(group.quaternion).add(group.position);
    const gYaw = Number.isFinite(glanceYaw) ? glanceYaw : 0;
    const gRoll = Number.isFinite(gradeRoll) ? gradeRoll : 0;
    const gCos = gYaw ? Math.cos(gYaw) : 1;
    if (feel) {
      const hLock = Math.max(0, Math.min(1, horizonLock));
      _chassisUp.set(0, 1, 0).applyQuaternion(group.quaternion);
      camera.up.copy(_chassisUp).lerp(_worldUp, hLock).normalize();
      camera.lookAt(gaze);
      camera.up.set(0, 1, 0);
      const totalYaw = (feel.lookYaw || 0) * helmetGain + gYaw;
      if (totalYaw) camera.rotateY(totalYaw);
      const totalPitch = ((feel.pitchOffset || 0) * helmetGain + seatPitch) * gCos;
      if (totalPitch) camera.rotateX(totalPitch);
      const totalRoll = ((feel.rollOffset || 0) * helmetGain - gRoll * hLock * 0.55) * gCos;
      if (totalRoll) camera.rotateZ(totalRoll);
    } else {
      camera.up.set(0, 1, 0);
      camera.lookAt(gaze);
      if (gYaw) camera.rotateY(gYaw);
      if (seatPitch) camera.rotateX(seatPitch * gCos);
      if (gRoll) camera.rotateZ(-gRoll * 0.55 * gCos);
    }
  };

  let lastWetness = -1;
  let lastTelSpeed = 0;
  let lastTelTime = null;
  let exhaustThermal = 0;
  let drsOpen = 0;
  let prevShiftGear = null;
  let shiftPullSide = 0;
  let shiftPullTimer = 0;
  // 3 damped wing-buffet 2nd-order oscillators (> 223 km/h aero flutter & kerb ringing) + MFD rotary dial state
  let rwOsc = 0, rwOscVel = 0;
  let fwOscL = 0, fwOscLVel = 0;
  let fwOscR = 0, fwOscRVel = 0;
  let wingBuffetEnv = 0;
  let mfdDialRot = -Math.PI / 8; // Page 0 = -22.5°, Page 1 = 0°, Page 2 = +22.5°
  let lastMfdPage = 0;
  let helmetPitch = 0.025;
  let helmetYaw = 0;
  let helmetRoll = 0;
  let helmetJoltY = 0;
  let helmetJoltYVel = 0;
  let helmetJoltPitch = 0;
  let helmetJoltRoll = 0;
  let helmetCompInit = false;
  // Staggered per-car FIA rain-light phase (exact 0 for player car; deterministic hash for AI rivals so grids never flash in unison)
  let defaultRainPhase = Number.isFinite(heroAssets?.rainLightPhase) ? heroAssets.rainLightPhase : 0;
  if (!Number.isFinite(heroAssets?.rainLightPhase) && withWheels && !translucent && !deformable) {
    let h = 2166136261 >>> 0;
    const tag = String(activeTeam?.id ?? colorHex);
    for (let ci = 0; ci < tag.length; ci++) h = Math.imul(h ^ tag.charCodeAt(ci), 16777619) >>> 0;
    defaultRainPhase = ((h & 0xffff) / 65536) * Math.PI * 2;
  }
  group.userData.setRainLightPhase = (phaseRad = 0) => {
    defaultRainPhase = Number.isFinite(phaseRad) ? phaseRad : 0;
  };
  group.userData.exhaustGlow = exhaustGlow;
  const _prevHelmetComp = new Float32Array(4);
  const _oledTireTemps = new Float32Array([22, 22, 22, 22]);
  const _oledTireCoreC = new Float32Array([22, 22, 22, 22]);
  const _oledTireGrip = new Float32Array([1, 1, 1, 1]);
  const _oledFlatSpots = new Float32Array([0, 0, 0, 0]);
  const _oledBrakeCorners = new Float32Array([140, 140, 140, 140]);
  const _oledExtra = {
    delta: null,
    lapTimeMs: null,
    tireTemps: _oledTireTemps,
    tireCoreC: null,
    tireGrip: null,
    flatSpots: null,
    drs: false,
    tcActive: false,
    absActive: false,
    brakeBias: 57.5,
    draftLevel: 0,
    otsActive: false,
    brakeTempC: 140,
    brakeTempCorners: null,
    shiftCueRpm: 7200,
    pitLimiter: false,
    launchMode: false,
    launchOk: false,
    mfdPage: 0,
    ersSoc: 0.85,
    ersMode: "BAL",
    racePos: null,
    raceGapAhead: null,
    raceGapBehind: null,
    damageZones: null,
    compound: null,
  };

  /** Drive cockpit steering wheel, live OLED dash, 15 shift LEDs, active DRS, paddle shift, helmet tilt, rear lamps & exhaust. */
  group.userData.updateTelemetry = ({
    steerAngle = 0, wheelSteer,
    rimAngle = 0,
    rackKick = 0,
    virtualWheel = true,
    rpm = 1200,
    brake = 0,
    throttle = 0,
    speed = 0,
    gear = 1,
    wetness = 0,
    wet = false,
    timeSec = 0,
    unit = "km/h",
    cameraMode = "chase",
    sim, wheels, renderer, scene,
    backfire = 0,
    delta = null,
    lapTimeMs = null,
    tireTemps = null,
    tireCoreC = null,
    tireGrip = null,
    flatSpots = null,
    drs,
    tcActive = false,
    absActive = false,
    latG,
    lonG,
    offTrack = false,
    yellowFlag = false,
    brakeBias = 57.5,
    draftLevel = 0,
    otsActive = false,
    brakeTempC = null,
    rainLightPhase = null,
    shiftCueRpm = 7200,
    pitLimiter = false,
    launchMode = false,
    launchOk = false,
    racePos = null,
    raceGapAhead = null,
    raceGapBehind = null,
    damageZones = null,
    mfdPage = 0,
    ersSoc = null,
    ersMode = null,
    proxLeft = 0,
    proxRight = 0,
    compound = null,
    raceWear = null,
    virtualMirror = false,
  } = {}) => {
    if (group.userData.staticReference) return;
    lastTelSpeed = Number.isFinite(speed) ? speed : 0;
    const rawDt = lastTelTime === null ? 0 : timeSec - lastTelTime;
    const telDt = rawDt > 0 ? Math.min(rawDt, 0.1) : 0;
    lastTelTime = timeSec;

    const cockpit = cameraMode === "cockpit" || cameraMode === "helmet";
    if (cockpit !== inCockpit) group.userData.setCockpitView(cockpit);
    if (scene?.userData) scene.userData.apexCockpit = cockpit;
    // Apply cockpit Halo mode ("hidden" default preserves onboard sightline; "ghosted" / "solid" opt-in)
    syncHaloCockpitState();
    wheelRig.visible = !isRival && (!cockpit || virtualWheel);
    // Positive left lock rotates counterclockwise from the driver's seat.
    // Drive the rim from the logged command plus subtle physics rack micro-kick
    // in cockpit view so kerb strikes & road texture read visually on the rim.
    const visualKick = cockpit && Number.isFinite(rackKick) ? rackKick : 0;
    steerWheel.rotation.z = -(rimAngle + visualKick);

    // Central MFD page-selector rotary encoder clicks ±22.5° on mfdPage (0 | 1 | 2) change
    const pageIdx = (mfdPage === 1 || mfdPage === 2) ? mfdPage : 0;
    const mfdTarget = (pageIdx - 1) * (Math.PI / 8);
    if (pageIdx !== lastMfdPage) lastMfdPage = pageIdx;
    if (group.userData.mfdDialPivot) {
      if (telDt > 1e-4 && rawDt <= 0.25) {
        mfdDialRot += (mfdTarget - mfdDialRot) * (1 - Math.exp(-26 * telDt));
      } else {
        mfdDialRot = mfdTarget;
      }
      group.userData.mfdDialPivot.rotation.z = mfdDialRot;
    }

    // 110 ms mechanical paddle-shift finger pull on gear change (right = upshift, left = downshift)
    if (prevShiftGear !== null && gear != null && gear !== prevShiftGear) {
      if (gear > prevShiftGear) {
        shiftPullSide = -1; // right paddle upshift
        shiftPullTimer = 0.110;
      } else if (gear < prevShiftGear) {
        shiftPullSide = 1; // left paddle downshift
        shiftPullTimer = 0.110;
      }
    }
    prevShiftGear = gear;
    if (shiftPullTimer > 0) {
      if (rawDt < 0) shiftPullTimer = 0;
      else shiftPullTimer = Math.max(0, shiftPullTimer - (telDt > 0 ? telDt : 0));
    }
    const shiftPullEnv = shiftPullTimer > 0 ? Math.sin((shiftPullTimer / 0.110) * Math.PI) : 0;
    for (let i = 0; i < shiftPaddles.length; i++) {
      const p = shiftPaddles[i];
      const active = p.side === shiftPullSide ? shiftPullEnv : 0;
      p.pivot.rotation.y = p.baseYaw + p.side * active * 0.24;
    }
    for (let i = 0; i < shiftFingers.length; i++) {
      const f = shiftFingers[i];
      const active = f.side === shiftPullSide ? shiftPullEnv : 0;
      f.pivot.rotation.y = -f.side * active * 0.28;
    }

    if (driverRig) {
      _driverRigArg.visible = wheelRig.visible && !emptySeatShowcase;
      _driverRigArg.rimAngle = rimAngle + visualKick;
      _driverRigArg.latG = Number.isFinite(latG)
        ? THREE.MathUtils.clamp(latG, -3.2, 3.2)
        : THREE.MathUtils.clamp(steerAngle * speed * speed * 0.0028, -3.0, 3.0);
      _driverRigArg.lonG = Number.isFinite(lonG)
        ? THREE.MathUtils.clamp(lonG, -3.2, 3.2)
        : (throttle * 0.7 - brake * 2.2) * Math.min(1, speed / 20);
      _driverRigArg.rackKick = visualKick;
      _driverRigArg.shiftPullSide = shiftPullSide;
      _driverRigArg.shiftPullEnv = shiftPullEnv;
      _driverRigArg.dt = telDt;
      driverRig.update(_driverRigArg);
    }

    // Live footwell CNC billet brake & throttle pedal + driver Nomex boot articulation (zero allocations!)
    const brkClamped = THREE.MathUtils.clamp(brake, 0, 1);
    const thrClamped = THREE.MathUtils.clamp(throttle, 0, 1);
    if (brakePedalPivot) {
      brakePedalPivot.rotation.x = brkClamped * 0.24;
    }
    if (throttlePedalPivot) {
      throttlePedalPivot.rotation.x = thrClamped * 0.36;
    }
    if (group.userData._bootPivots) {
      group.userData._bootPivots.left.rotation.x = brkClamped * 0.22;
      group.userData._bootPivots.right.rotation.x = thrClamped * 0.32;
    }

    // Steer front non-spinning brake calipers, aero ducts & moving steering tie-rods smoothly with front wheel lock
    let tieRodDirty = false;
    for (let i = 0; i < suspRigs.length; i++) {
      const sy = wheelSteer?.[i] ?? (suspRigs[i].front ? steerAngle : 0);
      suspRigs[i].hubNode.rotation.y = sy;
      if (i < 2 && sy !== suspRigs[i].lastSteerY) {
        suspRigs[i].lastSteerY = sy;
        updateFrontTieRod(i, sy);
        tieRodDirty = true;
      }
    }
    if (tieRodDirty && tieRods) {
      tieRods.instanceMatrix.needsUpdate = true;
      if (rodEnds) rodEnds.instanceMatrix.needsUpdate = true;
    }

    // Active Rear-Wing DRS Articulation (~33° open on high-speed straights, instant snap shut on braking!)
    const drsAuto = throttle > 0.85 && speed > 38 && Math.abs(steerAngle) < 0.08 && brake < 0.05;
    const drsActive = typeof drs === "boolean" ? drs : drsAuto;
    if (brake >= 0.05) {
      drsOpen = 0;
    } else if (drsActive) {
      drsOpen = telDt > 0 ? drsOpen + (1 - drsOpen) * (1 - Math.exp(-12 * telDt)) : 1;
    } else {
      drsOpen = telDt > 0 ? drsOpen * Math.exp(-22 * telDt) : 0;
    }
    if (drsOpen < 1e-4) drsOpen = 0;
    drsFlapPivot.rotation.x = drsOpen > 0 ? -drsOpen * 0.58 : 0; // ~33° pitch up opening authentic F1 DRS slot gap
    syncDrsActuatorRod(drsFlapPivot.rotation.x);

    // Subtle high-speed rear & front wing aero downforce deflection + 3 damped >223 km/h buffet/kerb oscillators
    // + progressive mount droop & loose-part airflow flutter on damaged wings/mirrors (0.22..0.95 damage).
    // Strictly guarded by parent === group so detached flying parts are never touched!
    const detParts = group.userData.detachableParts;
    if (detParts) {
      const aeroQ = THREE.MathUtils.clamp((speed * speed) / (78 * 78), 0, 1.35);
      const isContinuousFrame = telDt > 1e-4 && rawDt <= 0.25;
      if (isContinuousFrame) {
        const hiSpdTarget = THREE.MathUtils.clamp((Math.abs(speed) - 62.0) / 22.0, 0, 1);
        wingBuffetEnv += (hiSpdTarget - wingBuffetEnv) * (1 - Math.exp(-4.5 * telDt));
        // Kerb shock excitation from 4-corner wheel compression deltas when available
        let kerbFrontR = 0, kerbFrontL = 0, kerbRear = 0;
        if (wheels && wheels.length === 4 && helmetCompInit) {
          const invDt = 1 / Math.max(telDt, 0.008);
          kerbFrontR = THREE.MathUtils.clamp(((wheels[0]?.compression ?? 0) - _prevHelmetComp[0]) * invDt, -2.0, 2.0);
          kerbFrontL = THREE.MathUtils.clamp(((wheels[1]?.compression ?? 0) - _prevHelmetComp[1]) * invDt, -2.0, 2.0);
          kerbRear = 0.5 * (
            THREE.MathUtils.clamp(((wheels[2]?.compression ?? 0) - _prevHelmetComp[2]) * invDt, -2.0, 2.0) +
            THREE.MathUtils.clamp(((wheels[3]?.compression ?? 0) - _prevHelmetComp[3]) * invDt, -2.0, 2.0)
          );
        }
        const bDriveRW = wingBuffetEnv * (Math.sin(timeSec * 47.0) + 0.45 * Math.cos(timeSec * 73.0)) * 0.0011 + kerbRear * 0.0045;
        const bDriveFL = wingBuffetEnv * (Math.sin(timeSec * 53.0 + 1.1) + 0.42 * Math.sin(timeSec * 81.0)) * 0.0014 + kerbFrontL * 0.0052;
        const bDriveFR = wingBuffetEnv * (Math.cos(timeSec * 51.0 - 0.8) + 0.42 * Math.cos(timeSec * 79.0)) * 0.0014 + kerbFrontR * 0.0052;
        const hOsc = Math.min(telDt, 0.025);
        // 2nd-order damped structural modes (wn ~ 42..48 rad/s, zeta ~ 0.34 -> crisp tactile carbon ringing!)
        rwOscVel += (-1764 * rwOsc - 28.5 * rwOscVel + bDriveRW * 1450) * hOsc;
        rwOsc = THREE.MathUtils.clamp(rwOsc + rwOscVel * hOsc, -0.0012, 0.0012);
        fwOscLVel += (-2116 * fwOscL - 31.0 * fwOscLVel + bDriveFL * 1650) * hOsc;
        fwOscL = THREE.MathUtils.clamp(fwOscL + fwOscLVel * hOsc, -0.0018, 0.0018);
        fwOscRVel += (-2116 * fwOscR - 31.0 * fwOscRVel + bDriveFR * 1650) * hOsc;
        fwOscR = THREE.MathUtils.clamp(fwOscR + fwOscRVel * hOsc, -0.0018, 0.0018);
      } else {
        wingBuffetEnv = 0;
        rwOsc = rwOscVel = fwOscL = fwOscLVel = fwOscR = fwOscRVel = 0;
      }

      const partDmg = (name) => {
        if (!damageZones || typeof damageZones !== "object") return 0;
        const v = damageZones[name];
        return Number.isFinite(v) ? THREE.MathUtils.clamp(v, 0, 1) : 0;
      };
      const spdFlap = THREE.MathUtils.clamp(Math.abs(speed) / 48.0, 0.12, 1.4);

      const rwGroup = detParts.rear_wing;
      if (rwGroup && rwGroup.parent === group) {
        const rwDmg = partDmg("rear_wing");
        const rwLoose = rwDmg > 0.22 && rwDmg < 0.96 ? (rwDmg - 0.22) / 0.73 : 0;
        const rwDroop = rwLoose > 0 ? -rwLoose * 0.075 : 0;
        const rwFlap = rwLoose > 0 ? Math.sin(timeSec * (17.0 + rwLoose * 15.0)) * 0.042 * rwLoose * spdFlap : 0;
        const rwAng = (aeroQ > 1e-6 ? -0.015 * aeroQ * (1 - drsOpen * 0.55) : 0) + rwOsc + rwDroop + rwFlap;
        rwGroup.rotation.x = rwAng;
        rwGroup.rotation.z = rwOsc * 1.4 + (rwLoose > 0 ? (0.045 * rwLoose + Math.cos(timeSec * 23.0) * 0.032 * rwLoose * spdFlap) : 0);
        // Pivot cleanly around rear pylon root (z = -1.75, y = 0.25) so base stays locked to crash structure
        rwGroup.position.set(0, rwAng !== 0 ? (1.75 * Math.sin(rwAng) - 0.25 * (Math.cos(rwAng) - 1)) : 0, 0);
      }
      const fwL = detParts.front_wing_L;
      const fwR = detParts.front_wing_R;
      const fwBaseAng = aeroQ > 1e-6 ? 0.015 * aeroQ : 0;
      if (fwL && fwL.parent === group) {
        const dL = partDmg("front_wing_L");
        const lLoose = dL > 0.22 && dL < 0.96 ? (dL - 0.22) / 0.73 : 0;
        const lDroop = lLoose > 0 ? lLoose * 0.085 + Math.sin(timeSec * (20.0 + lLoose * 14.0) + 0.6) * 0.048 * lLoose * spdFlap : 0;
        const angL = fwBaseAng + fwOscL + lDroop;
        fwL.rotation.z = angL !== 0 ? -angL : 0;
        fwL.rotation.x = fwOscL * 1.2 + (lLoose > 0 ? Math.cos(timeSec * 25.0) * 0.035 * lLoose * spdFlap : 0);
        fwL.position.set(0, angL !== 0 ? 0.26 * Math.sin(angL) : 0, 0);
      }
      if (fwR && fwR.parent === group) {
        const dR = partDmg("front_wing_R");
        const rLoose = dR > 0.22 && dR < 0.96 ? (dR - 0.22) / 0.73 : 0;
        const rDroop = rLoose > 0 ? rLoose * 0.085 + Math.sin(timeSec * (21.0 + rLoose * 14.0) + 1.9) * 0.048 * rLoose * spdFlap : 0;
        const angR = fwBaseAng + fwOscR + rDroop;
        fwR.rotation.z = angR;
        fwR.rotation.x = fwOscR * 1.2 + (rLoose > 0 ? Math.sin(timeSec * 27.0) * 0.035 * rLoose * spdFlap : 0);
        fwR.position.set(0, angR !== 0 ? 0.26 * Math.sin(angR) : 0, 0);
      }
      // Pre-detachment loose-part flutter & droop on damaged left/right mirror housings
      for (let mi = 0; mi < 2; mi++) {
        const mKey = mi === 0 ? "mirror_R" : "mirror_L";
        const mGrp = detParts[mKey];
        if (!mGrp || mGrp.parent !== group) continue;
        const mDmg = partDmg(mKey);
        if (mDmg > 0.22 && mDmg < 0.96) {
          const ml = (mDmg - 0.22) / 0.73;
          const ms = mi === 0 ? -1 : 1;
          mGrp.rotation.z = ms * (-ml * 0.11 + Math.sin(timeSec * (24.0 + ml * 18.0) + mi * 1.7) * 0.065 * ml * spdFlap);
          mGrp.rotation.x = Math.cos(timeSec * (29.0 + ml * 12.0) + mi) * 0.045 * ml * spdFlap;
        } else if (mGrp.rotation.z !== 0 || mGrp.rotation.x !== 0) {
          mGrp.rotation.z = 0;
          mGrp.rotation.x = 0;
        }
      }
      // Hide internal mechanical bay reveals while all 4 covering panels are intact & pristine (-8 draws/frame!)
      // Immediately re-reveals when any panel detaches, takes >=12% damage, or during boot prewarm.
      if (internalGroupRef) {
        const coveringIntact =
          !scene?.userData?.apexPrewarm &&
          (!detParts.nose_cone || (detParts.nose_cone.parent === group && detParts.nose_cone.visible)) &&
          (!detParts.sidepod_L || (detParts.sidepod_L.parent === group && detParts.sidepod_L.visible)) &&
          (!detParts.sidepod_R || (detParts.sidepod_R.parent === group && detParts.sidepod_R.visible)) &&
          (!detParts.engine_cover || (detParts.engine_cover.parent === group && detParts.engine_cover.visible)) &&
          partDmg("nose_cone") < 0.12 &&
          partDmg("sidepod_L") < 0.12 &&
          partDmg("sidepod_R") < 0.12 &&
          partDmg("engine_cover") < 0.12;
        internalGroupRef.visible = !coveringIntact;
      }
    }

    // Hide driver helmet & shoulders in cockpit view so camera never clips; keep seat, harness & legs visible in cockpit!
    driverGroup.visible = !cockpit && !emptySeatShowcase;
    driverLegsGroup.visible = !emptySeatShowcase;
    // Telemetry-G + braking + suspension-jolt external driver helmet tilt
    const effLatG = Number.isFinite(latG)
      ? THREE.MathUtils.clamp(latG, -3.2, 3.2)
      : THREE.MathUtils.clamp(steerAngle * speed * speed * 0.0028, -3.0, 3.0);
    const effLonG = Number.isFinite(lonG)
      ? THREE.MathUtils.clamp(lonG, -3.2, 3.2)
      : (throttle * 0.7 - brake * 2.2) * Math.min(1, speed / 20);
    if (wheels && wheels.length === 4 && telDt > 1e-4) {
      if (!helmetCompInit) {
        for (let i = 0; i < 4; i++) _prevHelmetComp[i] = wheels[i]?.compression ?? 0;
        helmetCompInit = true;
      } else {
        const invDt = 1 / Math.max(telDt, 0.008);
        const v0 = THREE.MathUtils.clamp(((wheels[0]?.compression ?? 0) - _prevHelmetComp[0]) * invDt, -2, 2);
        const v1 = THREE.MathUtils.clamp(((wheels[1]?.compression ?? 0) - _prevHelmetComp[1]) * invDt, -2, 2);
        const v2 = THREE.MathUtils.clamp(((wheels[2]?.compression ?? 0) - _prevHelmetComp[2]) * invDt, -2, 2);
        const v3 = THREE.MathUtils.clamp(((wheels[3]?.compression ?? 0) - _prevHelmetComp[3]) * invDt, -2, 2);
        for (let i = 0; i < 4; i++) _prevHelmetComp[i] = wheels[i]?.compression ?? 0;
        const heaveA = -(v0 + v1 + v2 + v3) * 0.25;
        const rollV = ((v1 + v3) - (v0 + v2)) * 0.5;
        const pitchV = ((v0 + v1) - (v2 + v3)) * 0.5;
        const aY = -440 * helmetJoltY - 30 * helmetJoltYVel + heaveA * 0.9;
        helmetJoltYVel += aY * telDt;
        helmetJoltY = THREE.MathUtils.clamp(helmetJoltY + helmetJoltYVel * telDt, -0.011, 0.011);
        const jDecay = Math.exp(-16 * telDt);
        helmetJoltRoll = THREE.MathUtils.clamp(helmetJoltRoll * jDecay - rollV * 0.018, -0.075, 0.075);
        helmetJoltPitch = THREE.MathUtils.clamp(helmetJoltPitch * jDecay - pitchV * 0.014, -0.055, 0.055);
      }
    } else if (rawDt < 0) {
      helmetJoltY = helmetJoltYVel = helmetJoltPitch = helmetJoltRoll = 0;
      helmetCompInit = false;
    }
    const targetYaw = THREE.MathUtils.clamp(steerAngle * 1.26 + effLatG * 0.042, -0.34, 0.34);
    const targetPitch = THREE.MathUtils.clamp(
      0.025 + brake * 0.068 - Math.max(0, effLonG) * 0.022 + helmetJoltPitch,
      -0.06, 0.16,
    );
    const targetRoll = THREE.MathUtils.clamp(
      -0.22 * targetYaw - effLatG * 0.046 + helmetJoltRoll,
      -0.22, 0.22,
    );
    if (telDt > 1e-4) {
      const hSmooth = 1 - Math.exp(-13 * telDt);
      helmetYaw += (targetYaw - helmetYaw) * hSmooth;
      helmetPitch += (targetPitch - helmetPitch) * hSmooth;
      helmetRoll += (targetRoll - helmetRoll) * hSmooth;
    } else {
      helmetYaw = targetYaw;
      helmetPitch = targetPitch;
      helmetRoll = targetRoll;
    }
    helmetRig.position.y = 0.526 + helmetJoltY;
    helmetRig.rotation.set(helmetPitch, helmetYaw, helmetRoll);

    if (translucent) return;

    mirrorTimeUniform.value = timeSec;
    mirrorSpeedUniform.value = Math.abs(lastTelSpeed);
    const pR = THREE.MathUtils.clamp(Number.isFinite(proxRight) ? proxRight : 0, 0, 1);
    const pL = THREE.MathUtils.clamp(Number.isFinite(proxLeft) ? proxLeft : 0, 0, 1);
    mirrorAlertUniform.value.set(pR, pL);
    const hiBuzz = THREE.MathUtils.clamp((Math.abs(lastTelSpeed) - 55.0) / 30.0, 0, 1);
    mirrorShakeUniform.value = hiBuzz * hiBuzz * 0.0022 + (offTrack && Math.abs(lastTelSpeed) > 6 ? 0.0024 : 0);
    if (mirrorBsmLeds) {
      syncMirrorBsmTransforms();
      const detR = detParts?.mirror_R;
      const detL = detParts?.mirror_L;
      const rGone = mirrorBroken[0] || (detR && (detR.parent !== group || !detR.visible));
      const lGone = mirrorBroken[1] || (detL && (detL.parent !== group || !detL.visible));
      const pBlink = Math.sin(timeSec * 32.0) > -0.25 ? 1 : 0;
      const rState = rGone ? 0 : (pR > 0.55 ? (3 + pBlink) : pR > 0.05 ? (pR > 0.30 ? 2 : 1) : 0);
      const lState = lGone ? 0 : (pL > 0.55 ? (3 + pBlink) : pL > 0.05 ? (pL > 0.30 ? 2 : 1) : 0);
      const pKey = rState | (lState << 4);
      if (pKey !== lastMirrorProxKey) {
        lastMirrorProxKey = pKey;
        const states = [rState, lState];
        for (let si = 0; si < 2; si++) {
          const st = states[si];
          for (let li = 0; li < 3; li++) {
            const idx = si * 3 + li;
            if (st === 0) {
              _tmpColor.setRGB(0.015, 0.018, 0.024);
            } else if (st === 1) {
              // Amber mild proximity: center + bottom pip lit
              if (li === 1) _tmpColor.setRGB(2.4, 1.45, 0.08);
              else _tmpColor.setRGB(0.45, 0.25, 0.02);
            } else if (st === 2) {
              // Amber close proximity: all 3 chevron pips lit
              _tmpColor.setRGB(2.8, 1.65, 0.08);
            } else {
              // Urgent crimson overlap (> 0.55): pulsing high-intensity crimson chevron!
              const amp = st === 4 ? 4.2 : 0.45;
              _tmpColor.setRGB(amp, 0.06 * amp, 0.04 * amp);
            }
            mirrorBsmLeds.setColorAt(idx, _tmpColor);
          }
        }
        if (mirrorBsmLeds.instanceColor) mirrorBsmLeds.instanceColor.needsUpdate = true;
      }
    }
    if (raceWear !== null) {
      group.userData.setRaceWear(raceWear);
      if (deformable && !translucent) _liveWheelBridge.marbles = raceWearUniform.value.x;
    }
    if (compound !== null) {
      if (deformable) _liveWheelBridge.compound = String(compound).toLowerCase();
      for (let i = 0; i < attachedWheelSpinners.length; i++) {
        attachedWheelSpinners[i].userData?.setCompound?.(compound);
      }
    }
    const wetClamped = THREE.MathUtils.clamp(wetness, 0, 1);
    if (wetness !== lastWetness) {
      lastWetness = wetness;
      mirrorWetUniform.value = wetClamped;
      for (const p of painted) {
        p.clearcoatNormalScale?.setScalar(wetClamped * 0.17);
        if (p.userData.dryCcRough !== undefined) {
          p.clearcoatRoughness = THREE.MathUtils.lerp(p.userData.dryCcRough, p.userData.wetCcRough, wetClamped);
        }
      }
      for (const cg of [carbonGloss, haloCarbonMat, haloPostMat]) {
        cg.clearcoatNormalScale?.setScalar(wetClamped * 0.15);
        cg.clearcoatRoughness = THREE.MathUtils.lerp(
          cg.userData.dryCcRough ?? 0.10,
          cg.userData.wetCcRough ?? 0.045,
          wetClamped,
        );
      }
      syncCockpitNightFill();
    }
    // Integrate aerodynamic water-bead flow aft along nose, halo & sidepods (wraps cleanly on exact 64 m tile period)
    if (wetClamped > 0.01 && telDt > 0) {
      const flowVel = 0.03 + Math.min(85, Math.abs(lastTelSpeed)) * 0.048;
      beadFlow.value = (beadFlow.value + flowVel * telDt * (0.35 + 0.65 * wetClamped)) % 64.0;
    } else if (rawDt < 0) {
      beadFlow.value = 0;
    }

    if (cockpit) {
      // Volume cones render outside the car. Keep the projected light on
      // the pavement without showing the cone interior through the visor.
      headlightBeamGroup.visible = false;
    }
    if (!isRival) renderMirrors(renderer, scene, timeSec, cockpit, virtualMirror === true);

    // A change in lit lamp count, pit-limiter wave, launch-ready pulse or limiter flash
    // is the only reason to upload new colours. Unified cleanly with OLED shiftCueRpm!
    const cueRpm = (typeof shiftCueRpm === "number" && Number.isFinite(shiftCueRpm) && shiftCueRpm >= 3000)
      ? shiftCueRpm
      : 7200;
    const pitLim = Boolean(pitLimiter);
    const lchMode = Boolean(launchMode);
    const lchOk = Boolean(lchMode && launchOk);
    const flash = !pitLim && rpm >= cueRpm && Math.sin(timeSec * 38) > 0;
    let lit = 0;
    while (lit < shiftThresholds.length && rpm >= shiftThresholds[lit]) lit++;
    const pitWave = pitLim ? (Math.floor(timeSec * 8) & 1) : 0;
    if (shiftBar) {
      const mask = pitLim
        ? (100 + pitWave)
        : (lchOk && Math.sin(timeSec * 22) > 0)
          ? 200
          : (flash ? shiftBar.count + 1 : lit);
      if (mask !== lastShiftMask) {
        for (let k = 0; k < shiftBar.count; k++) {
          if (pitLim) {
            const isAmber = ((k + pitWave) & 1) === 0;
            const baseCol = isAmber ? shiftPitAmberColor : shiftFlashColor;
            shiftBar.setColorAt(k, _tmpColor.copy(baseCol).multiplyScalar(3.2));
          } else if (mask === 200) {
            shiftBar.setColorAt(k, _tmpColor.copy(shiftColors[0]).multiplyScalar(3.4));
          } else {
            const intensity = flash ? 4.2 : k < lit ? 2.6 : 0.05;
            const baseCol = flash ? shiftFlashColor : shiftColors[Math.floor(k / 5)];
            shiftBar.setColorAt(k, _tmpColor.copy(baseCol).multiplyScalar(intensity));
          }
        }
        shiftBar.instanceColor.needsUpdate = true;
        lastShiftMask = mask;
      }
    }

    // Live steering-wheel 15-LED shift strip & pit-limiter glow color (zero-alloc THREE.Color):
    //   • `group.userData.shiftGlowCol` updates continuously for Helmet Visor Cam internal reflection
    //   • `shiftGlowCol.value` scales by `cockpitNightFill` strictly for night/wet cockpit carbon bounce
    let rawShiftR = 0.18, rawShiftG = 0.28, rawShiftB = 0.38;
    if (pitLim) {
      if (pitWave === 0) { rawShiftR = 0.95; rawShiftG = 0.62; rawShiftB = 0.14; }
      else { rawShiftR = 0.14; rawShiftG = 0.78; rawShiftB = 0.96; }
    } else if (flash) {
      rawShiftR = 0.14; rawShiftG = 0.88; rawShiftB = 1.0;
    } else if (lchOk) {
      rawShiftR = 0.14; rawShiftG = 0.88; rawShiftB = 0.44;
    } else if (lit > 0) {
      const ledFrac = lit / 15;
      const ledBase = shiftColors[Math.min(2, Math.floor((lit - 1) / 5))];
      const amp = 0.28 + 0.56 * ledFrac;
      rawShiftR = (0.14 + ledBase.r * 0.86) * amp;
      rawShiftG = (0.22 + ledBase.g * 0.78) * amp;
      rawShiftB = (0.32 + ledBase.b * 0.68) * amp;
    }
    const visorBoost = 0.72 + 0.42 * cockpitNightFill.value;
    if (pitLim || flash || lchOk || lit > 0) {
      liveShiftGlowCol.setRGB(rawShiftR * visorBoost, rawShiftG * visorBoost, rawShiftB * visorBoost);
    } else {
      const idleOled = 0.35 + 0.65 * cockpitNightFill.value;
      liveShiftGlowCol.setRGB(rawShiftR * idleOled, rawShiftG * idleOled, rawShiftB * idleOled);
    }
    if (inCockpit) {
      const spillGain = cockpitNightFill.value;
      if (spillGain > 0.001) {
        shiftGlowCol.value.setRGB(rawShiftR * spillGain, rawShiftG * spillGain, rawShiftB * spillGain);
      } else {
        shiftGlowCol.value.setRGB(0, 0, 0);
      }
    } else {
      shiftGlowCol.value.setRGB(0, 0, 0);
    }

    // Read surface heat from the active WASM instance or the replay tape.
    // Left column uses slots 1/3 and right 0/2. Wetness-aware thresholds on loaded wheels
    // trigger an amber SLIP pill + LED on incipient lockup and red LOCK on heavy lockup.
    const isWet = Boolean(wet || wetness > 0.35);
    const lockThresh = isWet ? -0.35 : -0.45;
    const preLockThresh = isWet ? -0.12 : -0.17;
    let locked = false;
    let anyPreLock = false;
    for (let i = 0; i < tireLeds.length; ++i) {
      const t = (tireTemps && Number.isFinite(tireTemps[i])) ? tireTemps[i] : (sim?.tireTemp?.(i) ?? 20);
      _oledTireTemps[i] = t;
      if (deformable && (tireTemps || sim)) {
        _liveWheelBridge.tireTemps[i] = t;
        _liveWheelBridge.active = true;
      }
      const w = wheels?.[i];
      const sr = w?.slipRatio ?? 0;
      const loaded = w?.compression === undefined || w.compression > 0.008;
      const brakingFast = loaded && brake > 0 && speed * 3.6 >= 10;
      const lock = brakingFast && sr <= lockThresh;
      const preLock = brakingFast && !lock && brake > 0.15 && sr <= preLockThresh;
      const led = tireLeds[i];
      led.emissive.setHex(lock || t > 118 ? 0xff2815 :
        preLock ? 0xff9a1a :
        t < 60 ? 0x1586ff : t <= 105 ? 0x2be79a : 0xffb722);
      led.emissiveIntensity = lock ? (Math.sin(timeSec * 48) > 0 ? 6 : .5) :
        preLock ? (Math.sin(timeSec * 28) > 0 ? 3.6 : .8) : .87;
      if (lock) locked = true;
      if (preLock) anyPreLock = true;
    }

    if (deformable && Number.isFinite(latG)) {
      _liveWheelBridge.latG = effLatG;
      _liveWheelBridge.active = true;
    }
    const rearSlip = Math.max(wheels?.[2]?.slipRatio ?? 0, wheels?.[3]?.slipRatio ?? 0);
    const tcCue = Boolean(tcActive || (throttle > 0.55 && speed > 6 && rearSlip > (isWet ? 0.16 : 0.22)));
    const absCue = Boolean(absActive || (anyPreLock && !locked));
    const drsLit = Boolean(drsActive && brake < 0.05);

    // Recessed FIA dash-brow Driver Warning / Marshal LED Light Strip (zero allocs, dirty-key gated)
    if (marshalBar) {
      const mRed = locked || rpm >= cueRpm - 150;
      const mRedBlink = mRed && (!locked || Math.sin(timeSec * 36) > 0);
      const mYellow = Boolean(offTrack || yellowFlag || tcCue || absCue);
      const mGreen = drsLit;
      const mBlue = isWet && !mRed && !mYellow;
      const mCue = rpm >= cueRpm;
      const mKey = (mRed ? 1 : 0) | (mRedBlink ? 2 : 0) | (mYellow ? 4 : 0) | (mGreen ? 8 : 0) | (mBlue ? 16 : 0) | (mCue ? 32 : 0);
      if (mKey !== lastMarshalKey) {
        for (let k = 0; k < marshalBar.count; k++) {
          const isOuter = k === 0 || k === 4;
          const isCenter = k >= 1 && k <= 3;
          let base = marshalColors.idle;
          let amp = 0.025;
          if (mRed && mRedBlink && (isOuter || mCue)) {
            base = marshalColors.alert;
            amp = locked ? 2.4 : 1.9;
          } else if (mYellow && isOuter) {
            base = marshalColors.warn;
            amp = 1.85;
          } else if (mGreen && isCenter) {
            base = marshalColors.drs;
            amp = 1.55;
          } else if (mBlue && isOuter) {
            base = marshalColors.wet;
            amp = 1.25;
          }
          marshalBar.setColorAt(k, _tmpColor.copy(base).multiplyScalar(amp));
        }
        marshalBar.instanceColor.needsUpdate = true;
        lastMarshalKey = mKey;
      }
    }

    // Live 512×256 MoTeC OLED telemetry update: silky 60 Hz (0.016 s) in cockpit/tcam/grid/closeup,
    // 10 Hz (0.10 s) in TV/other exterior views, and skipped in chase cam where the helmet occludes the rim!
    const isOledHeroCam = inCockpit || cameraMode === "cockpit" || cameraMode === "tcam" || cameraMode === "grid" || cameraMode === "closeup" || !cameraMode;
    const oledVisible = isOledHeroCam || cameraMode !== "chase";
    if (oled && oledVisible) {
      const simBufLapTicks = sim?._stateBufs?.[sim._stateFlip]?.lapTicks;
      const liveLapMs = Number.isFinite(lapTimeMs)
        ? lapTimeMs
        : Number.isFinite(simBufLapTicks) ? simBufLapTicks * 2.5 : null;
      _oledExtra.delta = Number.isFinite(delta) ? delta : null;
      _oledExtra.lapTimeMs = liveLapMs;
      _oledExtra.drs = drsLit;
      _oledExtra.tcActive = tcCue;
      _oledExtra.absActive = absCue;
      _oledExtra.brakeBias = Number.isFinite(brakeBias) ? brakeBias : 57.5;
      _oledExtra.draftLevel = Number.isFinite(draftLevel) ? draftLevel : 0;
      _oledExtra.otsActive = Boolean(otsActive);
      _oledExtra.shiftCueRpm = cueRpm;
      _oledExtra.pitLimiter = pitLim;
      _oledExtra.launchMode = lchMode;
      _oledExtra.launchOk = lchOk;
      _oledExtra.mfdPage = pageIdx;
      _oledExtra.ersSoc = Number.isFinite(ersSoc) ? THREE.MathUtils.clamp(ersSoc, 0, 1) : 0.85;
      _oledExtra.ersMode = ersMode ? String(ersMode).toUpperCase() : (otsActive ? "OTS" : "BAL");
      _oledExtra.racePos = racePos;
      _oledExtra.raceGapAhead = raceGapAhead;
      _oledExtra.raceGapBehind = raceGapBehind;
      _oledExtra.damageZones = damageZones;
      _oledExtra.compound = compound;
      if (flatSpots && typeof flatSpots.length === "number" && flatSpots.length >= 4) {
        for (let i = 0; i < 4; i++) _oledFlatSpots[i] = Number.isFinite(flatSpots[i]) ? flatSpots[i] : 0;
        _oledExtra.flatSpots = _oledFlatSpots;
      } else {
        _oledExtra.flatSpots = null;
      }
      // Optional per-corner tire core temp & grip arrays (SimStateV1 order [FR, FL, RR, RL])
      if (tireCoreC && typeof tireCoreC.length === "number" && tireCoreC.length >= 4) {
        for (let i = 0; i < 4; i++) _oledTireCoreC[i] = Number.isFinite(tireCoreC[i]) ? tireCoreC[i] : _oledTireTemps[i];
        _oledExtra.tireCoreC = _oledTireCoreC;
      } else {
        _oledExtra.tireCoreC = null;
      }
      if (tireGrip && typeof tireGrip.length === "number" && tireGrip.length >= 4) {
        for (let i = 0; i < 4; i++) _oledTireGrip[i] = Number.isFinite(tireGrip[i]) ? tireGrip[i] : 1;
        _oledExtra.tireGrip = _oledTireGrip;
      } else if (Number.isFinite(tireGrip)) {
        _oledTireGrip.fill(tireGrip);
        _oledExtra.tireGrip = _oledTireGrip;
      } else {
        _oledExtra.tireGrip = null;
      }
      // Real per-corner brakeTempC array [FL, FR, RL, RR] OR scalar brakeTempC OR caliperHeats fallback
      if (brakeTempC && typeof brakeTempC.length === "number" && brakeTempC.length >= 4) {
        let peakB = 80;
        for (let i = 0; i < 4; i++) {
          const bv = Number.isFinite(brakeTempC[i]) ? brakeTempC[i] : 140;
          _oledBrakeCorners[i] = bv;
          if (bv > peakB) peakB = bv;
        }
        _oledExtra.brakeTempCorners = _oledBrakeCorners;
        _oledExtra.brakeTempC = Math.round(peakB);
      } else if (Number.isFinite(brakeTempC)) {
        _oledExtra.brakeTempCorners = null;
        _oledExtra.brakeTempC = brakeTempC;
      } else {
        // Fallback per-corner temperatures mapped cleanly to [FL, FR, RL, RR] from live caliper thermal slots
        _oledBrakeCorners[0] = Math.round(140 + (caliperHeats[1]?.value ?? 0) * 840);
        _oledBrakeCorners[1] = Math.round(140 + (caliperHeats[0]?.value ?? 0) * 840);
        _oledBrakeCorners[2] = Math.round(140 + (caliperHeats[3]?.value ?? 0) * 840);
        _oledBrakeCorners[3] = Math.round(140 + (caliperHeats[2]?.value ?? 0) * 840);
        const peakBrkHeat = Math.max(caliperHeats[0]?.value ?? 0, caliperHeats[1]?.value ?? 0);
        _oledExtra.brakeTempCorners = _oledBrakeCorners;
        _oledExtra.brakeTempC = Math.round(140 + peakBrkHeat * 840);
      }
      oled.draw(
        rpm, speed, gear, brake, throttle, wetness, timeSec, unit,
        locked, anyPreLock, isWet, _oledExtra, isOledHeroCam ? 0.033 : 0.12,
      );
    }

    // Rear brake arrays, night running lights, 4 Hz FIA rain/pit/ERS-harvest strobe, diffuser bounce & asymmetric tarmac wash
    const runningBase = headLevel > 0.3 ? 0.95 : 0.095;
    const brakeGlow = runningBase + brake * 5.8;
    const strobePhase = Number.isFinite(rainLightPhase) ? rainLightPhase : defaultRainPhase;
    const ersHarvesting = typeof ersMode === "string" && ersMode.toUpperCase() === "HARV";
    const strobeActive = wetness > 0.35 || pitLim || ersHarvesting;
    // Authentic 4 Hz FIA rain / pit-limiter / MGU-K harvest cadence (sin(2*pi*4*t) = sin(8*pi*t); at t=0.075s sin=0.951 > 0!)
    const strobeHigh = strobeActive && Math.sin(timeSec * Math.PI * 8 + strobePhase) > 0;
    const rainPulse = strobeActive ? (strobeHigh ? 4.6 : Math.max(0.55, runningBase)) : 0.0;
    const wetEndplatePulse = wetness > 0.35 ? rainPulse * 0.72 : 0.0;
    brakeLightMat.emissiveIntensity = Math.max(brakeGlow, wetEndplatePulse);
    rainStrobeMat.emissiveIntensity = Math.max(brakeGlow, rainPulse);
    const wetAmt = THREE.MathUtils.clamp(wetness, 0, 1);
    const nightAmt = THREE.MathUtils.clamp(headLevel, 0, 1);
    if (rearGlowWash) {
      const activeRear = wetAmt > 0.35 || brake > 0.15 || nightAmt > 0.3;
      if (activeRear) {
        // Keep wet driving rear tarmac glow subtle (<= 0.075) so it never paints a flat red floor polygon under spray!
        const rainGlow = wetAmt > 0.35 ? (rainPulse > 1.0 ? 0.075 : 0.032) * wetAmt : 0;
        const brkGlow = brake > 0.15 ? brake * (0.075 + 0.045 * nightAmt + 0.015 * wetAmt) : 0;
        const nightGlow = nightAmt > 0.3 ? 0.065 * nightAmt : 0;
        const maxCap = (brake > 0.15 && nightAmt > 0.3) ? 0.18 : (wetAmt > 0.35 && brake <= 0.15 ? 0.075 : 0.10);
        rearGlowWash.material.opacity = Math.min(maxCap, Math.max(rainGlow, brkGlow, nightGlow));
      } else {
        rearGlowWash.material.opacity = 0;
      }
      if (isRival) rearGlowWash.visible = rearGlowWash.material.opacity > 0.002;
    }
    const bounceBrake = brake > 0.05 ? brake * (0.055 + 0.055 * Math.max(wetAmt, nightAmt)) : 0;
    const bounceRain = wetAmt > 0.35 ? (rainPulse > 1.0 ? 0.085 : 0.028) * wetAmt : 0;
    const bounceNight = nightAmt > 0.3 ? 0.025 * nightAmt : 0;
    rearTaillightBounce.value = Math.min(0.11, Math.max(bounceBrake, bounceRain, bounceNight));

    // Live 1st-order Inconel thermal exhaust integrator:
    // Strictly dark satin heat-blued metal & hollow soot-lined bores at idle/low-load (exhaustThermal < 0.50),
    // warming into subtle deep cherry-red inner core glow ONLY under sustained high-load WOT (> 0.52),
    // plus brief crisp blue-orange overrun flame flashes!
    const hotLoad = THREE.MathUtils.clamp((throttle - 0.55) / 0.45, 0, 1) * Math.max(0, (rpm - 5400) / 2200);
    const bf = backfire <= 0 ? 0 : backfire >= 1 ? 1 : backfire;
    const exhTarget = Math.min(1.0, hotLoad * hotLoad * 1.05);
    if (rawDt < 0) {
      exhaustThermal = exhTarget;
    } else if (telDt > 1e-4) {
      const exhRate = exhTarget > exhaustThermal ? 0.34 : 0.28;
      exhaustThermal += (exhTarget - exhaustThermal) * (1 - Math.exp(-exhRate * telDt));
    } else {
      exhaustThermal = Math.max(exhaustThermal, exhTarget * 0.25);
    }
    exhaustGlow.value = Math.min(1.15, exhaustThermal + (bf > 0.08 ? bf * 0.32 : 0));
    const exhNightBoost = 1.0 + nightAmt * 0.45;
    const coreHeat = exhaustThermal > 0.52 ? (exhaustThermal - 0.52) / 0.48 : 0;
    const coreGlow = coreHeat > 0 ? coreHeat * coreHeat * 1.65 * exhNightBoost : 0;
    if (bf > 0.02) {
      // Rich incandescent internal Inconel bore throat ignition flash (white-orange-blue core synchronized with effects._flameGroup)
      const boreFlick = 0.86 + 0.14 * Math.sin(timeSec * 140.0) * Math.cos(timeSec * 211.0);
      exhaustInnerMat.emissiveIntensity = coreGlow + bf * 5.8 * boreFlick * exhNightBoost;
      _tmpColor.setRGB(
        0.92 + 0.08 * bf,
        0.54 + 0.42 * bf,
        0.22 + 0.78 * bf * bf,
      );
      exhaustInnerMat.emissive.copy(_tmpColor);
    } else if (coreGlow > 0.001) {
      exhaustInnerMat.emissiveIntensity = coreGlow;
      // Subtle deep cherry-red inner core glow under sustained WOT (never salmon-pink!)
      _tmpColor.setRGB(0.84 + 0.16 * coreHeat, 0.024 + 0.088 * coreHeat, 0.002 + 0.006 * coreHeat);
      exhaustInnerMat.emissive.copy(_tmpColor);
    } else {
      exhaustInnerMat.emissiveIntensity = 0.0;
      exhaustInnerMat.emissive.setRGB(0, 0, 0);
    }

    // Legacy spinning cylinder cones permanently disabled — volumetric Mach-diamond plumes are owned solely by effects._flameGroup!
    if (flameGroup.visible) flameGroup.visible = false;
  };

  /** Adjust nose laser DRL blades, headlamp projectors, night rear running lights & beam cones. */
  group.userData.setHeadlights = (intensity = 0) => {
    const v = Math.max(0, Math.min(1.5, intensity));
    headLevel = v;
    mirrorNightUniform.value = Math.min(1, v);
    if (translucent) return;
    drlMat.emissiveIntensity = 1.05 + v * 3.2;
    projectorMat.emissiveIntensity = 0.35 + v * 4.8;
    _tmpColor.setRGB(0.86 + 0.14 * Math.min(1, v), 0.95 + 0.05 * Math.min(1, v), 1.0);
    drlMat.emissive.copy(_tmpColor);
    if (v > 0.3) {
      if (brakeLightMat.emissiveIntensity < 0.95) brakeLightMat.emissiveIntensity = 0.95;
      if (rainStrobeMat.emissiveIntensity < 0.95) rainStrobeMat.emissiveIntensity = 0.95;
      const nightBounce = 0.025 * Math.min(1, v);
      if (rearTaillightBounce.value < nightBounce) rearTaillightBounce.value = nightBounce;
    }
    if (beamMat) {
      headlightBeamGroup.visible = v > 0.03;
      beamMat.opacity = Math.min(0.11, v * 0.085);
    }
    // Dusk/Night-stint warm amber console backlight & micro-status LED boost (0.34 day/golden -> 0.98 night, zero allocations!)
    const nightFactor = Math.min(1, v);
    for (let i = 0; i < consoleFaceMats.length; i++) {
      const fm = consoleFaceMats[i];
      if (fm.emissiveMap) fm.emissiveIntensity = 0.34 + nightFactor * 0.64;
    }
    if (consoleGlowCyanMatRef) consoleGlowCyanMatRef.emissiveIntensity = 0.52 + nightFactor * 0.85;
    if (consoleGlowAmberMatRef) consoleGlowAmberMatRef.emissiveIntensity = 0.55 + nightFactor * 0.95;
    syncRearBrakeLights();
    syncCockpitNightFill();
  };

  // --- G. Attached Wheels for Ghost & AI Rival Cars (`withWheels = true`)
  const attachedWheelPivots = [];
  const attachedWheelSpinners = [];
  if (withWheels) {
    // Static settle from vehicle.c, expressed in the lowered visual frame.
    const wheelCoords = [
      [-0.84, 0.02627, 1.30], // 0 FR
      [0.84, 0.02627, 1.30],  // 1 FL
      [-0.84, 0.03690, -1.30], // 2 RR
      [0.84, 0.03690, -1.30], // 3 RL
    ];
    group.userData.updateSuspension(wheelCoords.map(([x, y, z]) => ({ x, y, z })));
  }

  // Collapse all rigid static AI rival body/wing/halo/mirror/exhaust/suspension-duct/caliper/trim meshes
  // (AI rivals don't detach panels or articulate suspension after static settle — only DRS flap, wheels & helmet move!).
  // Handles negative-determinant mirrored geometry via winding flip + vertex-color batches plain solid trim,
  // collapsing each AI car from ~61 visible draws -> ~30 draws (~155 fewer draws across 5 rivals!) with 0% visual diff.
  if (isRival && !translucent) {
    group.updateMatrixWorld(true);
    const invG = new THREE.Matrix4().copy(group.matrixWorld).invert();
    const relM = new THREE.Matrix4();
    const dynamicSubtrees = new Set([
      drsFlapPivot,
      driverGroup,
      wheelRig,
      cockpitSeatGroup,
      driverLegsGroup,
      headlightBeamGroup,
      flameGroup,
      rearGlowWash,
    ]);
    // Keep steering front wheel hubs (ducts + calipers) parented so front ducts & calipers turn cleanly in corners!
    if (suspRigs[0]?.hubNode) dynamicSubtrees.add(suspRigs[0].hubNode);
    if (suspRigs[1]?.hubNode) dynamicSubtrees.add(suspRigs[1].hubNode);
    // Keep calipers out of static batch (caliper-local vCalPos.x thermal glow shader); keep emissive,
    // team-color T-cam & mirror glass out of vertex-color pooling (still allowing exact-material merge!).
    const noBatchMats = new Set([
      ...(rivalFrontCalMat ? [rivalFrontCalMat] : []),
      ...(rivalRearCalMat ? [rivalRearCalMat] : []),
    ]);
    const noVcMats = new Set([
      brakeLightMat,
      rainStrobeMat,
      tcamMat,
      mirrorGlass,
      ...noBatchMats,
    ]);
    const flipGeoWinding = (g) => {
      if (g.index) {
        const arr = g.index.array;
        for (let k = 0; k + 2 < arr.length; k += 3) {
          const tmp = arr[k + 1];
          arr[k + 1] = arr[k + 2];
          arr[k + 2] = tmp;
        }
        g.index.needsUpdate = true;
      } else if (g.attributes?.position) {
        const count = g.attributes.position.count;
        for (const attr of Object.values(g.attributes)) {
          if (!attr?.array || !attr.itemSize) continue;
          const s = attr.itemSize;
          const a = attr.array;
          for (let k = 0; k + 2 < count; k += 3) {
            const i1 = (k + 1) * s;
            const i2 = (k + 2) * s;
            for (let c = 0; c < s; c++) {
              const tmp = a[i1 + c];
              a[i1 + c] = a[i2 + c];
              a[i2 + c] = tmp;
            }
          }
          attr.needsUpdate = true;
        }
      }
      const tan = g.attributes?.tangent;
      if (tan?.array && tan.itemSize === 4) {
        const ta = tan.array;
        for (let i = 3; i < ta.length; i += 4) ta[i] = -ta[i];
        tan.needsUpdate = true;
      }
    };
    const isPlainSolidRivalStd = (m) => (
      m && !noVcMats.has(m) && m.isMeshStandardMaterial && !m.isMeshPhysicalMaterial
      && !m.transparent && !m.map && !m.normalMap && !m.roughnessMap && !m.metalnessMap
      && !m.emissiveMap && !m.alphaMap && m.toneMapped !== false
      && !((m.emissive?.r > 1e-4 || m.emissive?.g > 1e-4 || m.emissive?.b > 1e-4) && (m.emissiveIntensity ?? 1) > 0)
      && !Object.prototype.hasOwnProperty.call(m, "onBeforeCompile")
    );
    const getRivalVcMat = (m) => {
      const met = (m.metalness ?? 0) >= 0.5 ? 0.78 : 0.12;
      const rgh = met >= 0.5 ? 0.28 : 0.54;
      const side = m.side ?? THREE.FrontSide;
      const k = `${rgh}|${met}|${side}`;
      let out = _rivalVcMatCache.get(k);
      if (!out) {
        out = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: rgh,
          metalness: met,
          envMapIntensity: met >= 0.5 ? 0.95 : 0.55,
          side,
          vertexColors: true,
        });
        out.customProgramCacheKey = () => `apex_rival_vc_atmo_2026_${k}`;
        out.onBeforeCompile = (shader) => {
          applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
        };
        _rivalVcMatCache.set(k, out);
      }
      return out;
    };
    // Un-nest static Halo collar from `pillar` so both `pillar` (carbonGloss) and collar (titanium VC) batch cleanly!
    if (pillar && pillar.children.length) {
      group.updateMatrixWorld(true);
      const pKids = pillar.children.slice();
      for (let pk = 0; pk < pKids.length; pk++) group.attach(pKids[pk]);
    }
    group.updateMatrixWorld(true);
    const rBuckets = new Map();
    const collectRivalRigid = (node) => {
      if (!node || dynamicSubtrees.has(node) || node.isInstancedMesh || node.isLight || node.isSprite) return;
      if (node.isMesh && !node.children.length && node.geometry?.attributes?.position) {
        if (!node.visible) return;
        const m = node.material;
        if (m && !Array.isArray(m) && !m.transparent && !noBatchMats.has(m)) {
          relM.multiplyMatrices(invG, node.matrixWorld);
          const det = relM.determinant();
          if (Math.abs(det) > 1e-8) {
            const plainSolid = isPlainSolidRivalStd(m);
            const targetMat = plainSolid ? getRivalVcMat(m) : m;
            const k = targetMat.uuid;
            let b = rBuckets.get(k);
            if (!b) { b = { mat: targetMat, bakeColor: plainSolid, items: [] }; rBuckets.set(k, b); }
            b.items.push({ mesh: node, srcColor: m.color, mat4: relM.clone(), flip: det < 0 });
          }
        }
        return;
      }
      const kids = node.children ? node.children.slice() : [];
      for (let i = 0; i < kids.length; i++) collectRivalRigid(kids[i]);
    };
    collectRivalRigid(group);
    // Bake static rival suspension links (wishbones, pushrods, tie rods) straight into the existing carbon batches (-15 draws!)
    const instM = new THREE.Matrix4();
    const instWorld = new THREE.Matrix4();
    for (const inst of [wishbones, pushrods, tieRods]) {
      if (!inst || !inst.isInstancedMesh || !inst.material || !inst.geometry?.attributes?.position) continue;
      const m = inst.material;
      const k = m.uuid;
      let b = rBuckets.get(k);
      if (!b) { b = { mat: m, bakeColor: false, items: [] }; rBuckets.set(k, b); }
      inst.updateMatrixWorld(true);
      for (let ii = 0; ii < inst.count; ii++) {
        inst.getMatrixAt(ii, instM);
        instWorld.multiplyMatrices(inst.matrixWorld, instM);
        relM.multiplyMatrices(invG, instWorld);
        const det = relM.determinant();
        if (Math.abs(det) > 1e-8) {
          b.items.push({ mesh: inst, srcColor: null, mat4: relM.clone(), flip: det < 0, isInst: true });
        }
      }
      inst.parent?.remove(inst);
    }
    wishbones = pushrods = tieRods = null;
    for (const b of rBuckets.values()) {
      if (b.items.length < 2) continue;
      const geos = [];
      for (let i = 0; i < b.items.length; i++) {
        const it = b.items[i];
        const g = it.mesh.geometry.clone();
        g.applyMatrix4(it.mat4);
        if (it.flip) flipGeoWinding(g);
        if (b.bakeColor && it.srcColor) {
          const count = g.attributes.position.count;
          const cr = it.srcColor.r, cg = it.srcColor.g, cb = it.srcColor.b;
          const prevC = g.attributes.color;
          const cArr = new Float32Array(count * 3);
          if (prevC) {
            for (let k = 0; k < count; k++) {
              cArr[k * 3] = prevC.getX(k) * cr;
              cArr[k * 3 + 1] = prevC.getY(k) * cg;
              cArr[k * 3 + 2] = prevC.getZ(k) * cb;
            }
          } else {
            for (let k = 0; k < count; k++) {
              cArr[k * 3] = cr;
              cArr[k * 3 + 1] = cg;
              cArr[k * 3 + 2] = cb;
            }
          }
          g.setAttribute("color", new THREE.BufferAttribute(cArr, 3));
        }
        geos.push(g);
        if (!it.isInst) it.mesh.parent?.remove(it.mesh);
      }
      const merged = new THREE.Mesh(buildMergedGeometry(geos), b.mat);
      merged.name = "AR-01 / rival body batch";
      merged.matrixAutoUpdate = false;
      merged.updateMatrix();
      group.add(merged);
    }
  }

  if (withWheels) {
    const wheelCoords = [
      [-0.84, 0.02627, 1.30], // 0 FR
      [0.84, 0.02627, 1.30],  // 1 FL
      [-0.84, 0.03690, -1.30], // 2 RR
      [0.84, 0.03690, -1.30], // 3 RL
    ];
    for (let wi = 0; wi < 4; wi++) {
      const [wx, wy, wz] = wheelCoords[wi];
      const pivot = new THREE.Group();
      pivot.position.set(wx, wy, wz);
      const w = buildWheel(opacity, translucent ? null : activeTeam.rimLipHex, wi >= 2, isRival);
      pivot.add(w);
      group.add(pivot);
      attachedWheelPivots.push(pivot);
      attachedWheelSpinners.push(w);
    }
  }
  group.userData.attachedWheels = attachedWheelPivots;
  /** Zero-allocation wheel steering, rolling, brake glow, grooved wet tires, spoke blur, camber & contact-patch load update for AI rival cars. */
  group.userData.setWheelPose = (steerRad = 0, spinRad = 0, brakeGlow = 0, wetness, speed, loadRatio = 1.0) => {
    const effWet = wetness !== undefined ? wetness : Math.max(0, lastWetness);
    const effSpd = speed !== undefined ? speed : lastTelSpeed;
    const effLoad = Number.isFinite(loadRatio) ? Math.max(0, loadRatio) : 1.0;
    for (let i = 0; i < attachedWheelPivots.length; i++) {
      attachedWheelPivots[i].rotation.y = i < 2 ? steerRad : 0;
      const w = attachedWheelSpinners[i];
      w.rotation.set(spinRad, 0, 0);
      w.userData.flex?.(spinRad, effLoad, 0, 0, effSpd, i, i < 2 ? 0.04627 : 0.056898, effWet);
      const cornerGlow = i < 2 ? brakeGlow : brakeGlow * 0.84;
      w.userData.setBrakeGlow?.(cornerGlow);
      group.userData.setCaliperGlow?.(i, cornerGlow);
    }
  };
  if (withWheels && !translucent) {
    group.userData.setWheelPose(0, 0, 0, 0, 0);
  }

  if (!translucent) {
    batchRigidParts(steerWheel);
    batchRigidParts(helmetRig);
    batchRigidParts(cockpitSeatGroup);
    batchRigidParts(wheelRig);
    if (!isRival) {
      // Only main wheel body casts shadow on cockpit legs/floor; recessed column, QR collar,
      // tiny rotary crowns, OLED plane, shift LEDs & micro-switches skip shadow passes (-30 shadow draws!)
      wheelRig.traverse((o) => {
        if (!o.isMesh && !o.isInstancedMesh) return;
        const keepShadow =
          o.name === "AR-01 / hero wheel body" ||
          o.name === "AR-01 / rim" ||
          o.parent?.name === "AR-01 / hero wheel";
        if (!keepShadow) {
          o.castShadow = false;
          o.userData.skipShadowCast = true;
        }
      });
    }
  }

  // Ensure every non-body mesh sharing a damage-enabled material (wishbones, pushrods,
  // DRS flap, HANS collar) also owns a zeroed `aStrain` attribute for spotless WebGL binding.
  if (deformable && !translucent) {
    group.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry?.attributes?.position || obj.geometry.attributes.aStrain) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (let i = 0; i < mats.length; i++) {
        if (mats[i]?.userData?.hasBodyDamageShader) {
          obj.geometry.setAttribute(
            "aStrain",
            new THREE.BufferAttribute(new Float32Array(obj.geometry.attributes.position.count), 1),
          );
          break;
        }
      }
    });
  }

  // Hero Cockpit 0.70 cm/texel Self-Shadowing:
  // Tag player car onto HERO_SHADOW_LAYER (27) alongside layer 0, guarantee Halo hoop + center pillar
  // cast crisp directional shadows (even with boot-time transparent haloPostMat), and ensure cockpit
  // dash cowl, steering wheel body, nose top, and driver forearms receive directional sun shadows.
  // AI rivals skip HERO_SHADOW_LAYER and restrict shadow-casting & reflection-probe visibility to macro
  // bodywork, wings, Halo, helmet & wheels — identical silhouette with ~85% fewer shadow & mirror draws!
  if (!translucent) {
    const isLitMat = (m) => m && (m.isMeshStandardMaterial || m.isMeshPhysicalMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial);
    if (isRival) {
      wheelRig.visible = false;
      wheelRig.traverse((o) => {
        if (o.isMesh || o.isInstancedMesh) {
          o.castShadow = false;
          o.userData.skipShadowCast = true;
          o.userData.skipReflection = true;
        }
      });
    }
    group.traverse((obj) => {
      if (!isRival) obj.layers.enable(HERO_SHADOW_LAYER_ID);
      if (!obj.isMesh && !obj.isInstancedMesh) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const isHaloObj = !isRival && (obj === pillar || obj.name === "AR-01 / halo post" || obj.name === "AR-01 / halo front collar"
        || mats.includes(haloCarbonMat) || mats.includes(haloPostMat));
      if (isHaloObj) {
        const rivalTinyPillar = isRival && (obj === pillar || obj.name === "AR-01 / halo post" || obj.name === "AR-01 / halo front collar");
        obj.castShadow = !rivalTinyPillar;
        obj.receiveShadow = true;
        obj.userData.skipShadowCast = rivalTinyPillar;
        if (rivalTinyPillar) obj.userData.skipReflection = true;
        return;
      }
      const anyLit = mats.some((m) => isLitMat(m) && !m.transparent);
      if (!anyLit) {
        if (isRival) obj.userData.skipReflection = true;
        return;
      }
      obj.receiveShadow = true;
      if (isRival) {
        const isTinyRivalPart =
          obj.isInstancedMesh ||
          (obj.name && (obj.name.includes("DRS") || obj.name.includes("hans")));
        const isMacroSilhouette =
          !isTinyRivalPart && (
            mats.includes(paintLivery) || mats.includes(paintSolid)
            || mats.includes(carbonGloss) || mats.includes(carbonSatin)
            || obj.name === "AR-01 / carcass"
          );
        if (!isMacroSilhouette || obj.userData.skipShadowCast) {
          obj.castShadow = false;
          obj.userData.skipShadowCast = true;
          // Keep macro brake/rain LEDs & driver helmet in mirrors/wet reflections; skip tiny spokes,
          // flanges, wishbones, ducts & calipers from 128px PaintProbe / 256px mirrors / 512px wet puddles!
          const keepRivalRefl =
            obj.name === "AR-01 / brake" || obj.name === "AR-01 / rain"
            || mats.includes(brakeLightMat) || mats.includes(rainStrobeMat)
            || (obj.name && obj.name.includes("helmet"))
            || (obj.parent && (obj.parent === helmetRig || obj.parent.name === "AR-01 / hero helmet"));
          if (!keepRivalRefl) obj.userData.skipReflection = true;
        } else {
          obj.castShadow = true;
        }
      } else if (!obj.userData.skipShadowCast) {
        obj.castShadow = true;
      }
    });
  }

  // Expose active team metadata + instant zero-recompile live team livery swapper
  group.userData.teamLivery = activeTeam;
  group.userData.setLivery = (nextTeamOrId) => {
    if (translucent) return activeTeam;
    const next = resolveTeamLivery(nextTeamOrId);
    activeTeam = next;
    group.userData.teamLivery = next;
    const nextPack = getTeamLiveryTextures(next.id);
    const hasTex = Boolean(nextPack.topMap && nextPack.sideMap);
    liveryUniforms.uHasLivery.value = hasTex ? 1.0 : 0.0;
    liveryUniforms.uLiveryTop.value = nextPack.topMap ?? neutralFallbackTex;
    liveryUniforms.uLiverySide.value = nextPack.sideMap ?? neutralFallbackTex;
    liveryUniforms.uLiverySpecTop.value = nextPack.topSpecMap ?? neutralFallbackTex;
    liveryUniforms.uLiverySpecSide.value = nextPack.sideSpecMap ?? neutralFallbackTex;
    liveryUniforms.uFlakeTint.value.set(...next.flakeTint);
    liveryUniforms.uFlopTint.value.set(...next.flopTint);
    liveryUniforms.uFlopStrength.value = next.flopStrength;
    paintSolid.color.setHex(next.primaryHex);
    if (drsFlapPaintSolid !== paintSolid) drsFlapPaintSolid.color.setHex(next.primaryHex);
    tcamMat.color.setHex(next.tcamHex);
    if (legPipingMatRef) legPipingMatRef.color.setHex(next.suitPipingHex);
    if (sleeveAccentUniform) sleeveAccentUniform.value.setHex(next.suitPipingHex);
    if (driverRig?.stitchMat?.color) {
      driverRig.stitchMat.color.setHex(0x646e7e).lerp(_tmpColor.setHex(next.suitPipingHex), 0.18);
    }
    if (harnessAccentUniform) harnessAccentUniform.value.setHex(next.suitPipingHex);
    if (harnessCrimsonMatRef) harnessCrimsonMatRef.color.setHex(next.suitPipingHex);
    for (let i = 0; i < attachedWheelSpinners.length; i++) {
      attachedWheelSpinners[i].userData?.setRimAccent?.(next.rimLipHex);
    }
    if (procHelmetMat && nextPack.helmetMap) {
      procHelmetMat.map = nextPack.helmetMap;
    }
    if (helmetUniformsRef) {
      helmetUniformsRef.uHelmetPri.value.setHex(next.helmetHex);
      helmetUniformsRef.uHelmetAcc.value.setHex(next.accentHex);
      helmetUniformsRef.uHelmetCustom.value = next.id === DEFAULT_TEAM_ID ? 0.0 : 1.0;
    }
    return next;
  };

  // Position the articulated driver before the first telemetry sample.
  group.userData.updateTelemetry();
  if (withWheels && translucent) {
    bakeReference(group, opacity, paintSolid, accentMat, brakeLightMat, rainStrobeMat);
  }
  return group;
}
