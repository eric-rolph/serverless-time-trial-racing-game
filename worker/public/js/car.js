// Apex AR-01 single-seater. The chassis and suspension are procedural, and
// the rear aero and lamp clusters come from the editable Blender assembly.
// All static meshes enter the same deformable body before the dynamic groups.
import * as THREE from "../vendor/three.module.js";
import { rearAero } from "./ar01-mesh.js";
import { applyWorldAtmosphere } from "./lighting.js";

const CARBON_DARK = 0x13161c;
const CYAN_HEX = 0x19e8d8;
const TITANIUM_HEX = 0xbfc8d4;
const SCARLET = 0xed3b31;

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

  // 2×2 diagonal twill carbon weave: 32 cells across 512px (16px per fiber tow)
  const cell = 16;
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
      const filaments = 0.5 + 0.5 * Math.sin(across * Math.PI * 10);
      const weaveDip = 0.85 + 0.15 * Math.sin(along * Math.PI);
      const h = (0.18 + 0.72 * arch * weaveDip + 0.08 * filaments * arch);
      heights[y * size + x] = h;

      // Warp vs weft anisotropic specular brightness shift (crisp 3K 2x2 twill contrast)
      const base = warp ? 58 + h * 46 : 34 + h * 34;
      const sheen = warp ? 1.08 : 0.92;
      const idx = (y * size + x) * 4;
      ad[idx] = Math.min(255, Math.round(base * 0.96 * sheen));
      ad[idx + 1] = Math.min(255, Math.round(base * 1.00 * sheen));
      ad[idx + 2] = Math.min(255, Math.round(base * 1.08 * sheen));
      ad[idx + 3] = 255;

      // Roughness: smoother glossy resin on tow crowns, rougher in weave valleys
      const rVal = Math.round((0.58 - 0.34 * arch + (warp ? -0.04 : 0.05)) * 255);
      rd[idx] = rd[idx + 1] = rd[idx + 2] = Math.max(40, Math.min(230, rVal));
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

  const normalMap = heightFieldToNormalTexture(heights, size, size, 3.0, true);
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

      // Subtle matte Nomex tub seam channels every 64px (low-contrast tonal charcoal stitching)
      const seamDx = Math.min(x % 64, 64 - (x % 64));
      const seamDy = Math.min(y % 128, 128 - (y % 128));
      const seamGroove = Math.max(
        seamDx < 3 ? (1 - seamDx / 3) * 0.20 : 0,
        seamDy < 3 ? (1 - seamDy / 3) * 0.14 : 0,
      );
      const stitchX = (seamDx === 3 || seamDx === 4) && ((y % 10) < 5);
      const stitchY = (seamDy === 3 || seamDy === 4) && ((x % 10) < 5);
      const isStitch = stitchX || stitchY;
      liningHeights[y * S + x] = Math.max(0.05, Math.min(1, h - seamGroove + (isStitch ? 0.08 : 0)));

      // Rich charcoal matte Alcantara/Nomex suede albedo with subtle ~10% tonal charcoal stitching
      const base = 40 + (h - 0.5) * 14 - seamGroove * 10;
      const lum = isStitch
        ? Math.max(30, Math.min(54, Math.round(base * 1.10 + (rnd() - 0.5) * 3)))
        : Math.max(26, Math.min(56, Math.round(base)));
      const idx = (y * S + x) * 4;
      ad[idx] = Math.round(lum * 0.96);
      ad[idx + 1] = Math.round(lum * 0.99);
      ad[idx + 2] = Math.min(255, Math.round(lum * 1.06));
      ad[idx + 3] = 255;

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
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, "#1c2028");
    bg.addColorStop(0.45, "#252b35");
    bg.addColorStop(1, "#171b22");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    const rng = mulberry32(0x41504558);
    for (let y = 0; y < h; y += 2) {
      const a = (0.018 + rng() * 0.032).toFixed(3);
      ctx.fillStyle = rng() > 0.5 ? `rgba(220,230,245,${a})` : `rgba(6,8,12,${a})`;
      ctx.fillRect(0, y, w, 1.5);
    }
    // Recessed CNC anodized panel border & subtle inner pinstripe
    ctx.strokeStyle = "#485262";
    ctx.lineWidth = 5;
    ctx.strokeRect(5, 5, w - 10, h - 10);
    ctx.strokeStyle = "rgba(25,232,216,0.34)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(12, 12, w - 24, h - 24);
  };

  const drawDialTicks = (ctx, cx, cy, r, count, accentHex = "#eef2f8") => {
    for (let i = 0; i < count; i++) {
      const ang = -Math.PI * 0.82 + (i / Math.max(1, count - 1)) * Math.PI * 1.64;
      const major = i === 0 || i === count - 1 || i === Math.floor(count / 2);
      const r0 = r;
      const r1 = r + (major ? 10 : 6);
      ctx.strokeStyle = i === count - 1 ? "#ff3b2f" : accentHex;
      ctx.lineWidth = major ? 2.4 : 1.5;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
      ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
      ctx.stroke();
    }
  };

  const drawHazardBar = (ctx, x, y, w, h) => {
    ctx.fillStyle = "#f2c618";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "#14161b";
    const step = 12;
    for (let sx = x - h; sx < x + w + h; sx += step) {
      ctx.beginPath();
      ctx.moveTo(Math.max(x, sx), y + h);
      ctx.lineTo(Math.min(x + w, sx + 6), y + h);
      ctx.lineTo(Math.min(x + w, sx + 6 + h * 0.7), y);
      ctx.lineTo(Math.max(x, sx + h * 0.7), y);
      ctx.closePath();
      ctx.fill();
    }
  };

  const drawRivetShadow = (ctx, cx, cy, r = 6) => {
    ctx.fillStyle = "rgba(5,7,10,0.72)";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(180,194,212,0.45)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 1.5, 0, Math.PI * 2);
    ctx.stroke();
  };

  // Helper matching exact faceplate coords (W = 0.238 m, H = 0.072 m) -> 512×256 canvas
  const toU = (lx) => (lx / 0.238 + 0.5) * 512;
  const toV = (ly) => (0.5 - ly / 0.072) * 256;

  // Shared 1:1 legend painter for diffuse (isEmissive = false) & backlit night emissive (isEmissive = true)
  const paintLeftConsole = (ctx, isEmissive) => {
    if (isEmissive) {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, 512, 256);
      // Soft illuminated inner motorsport pinstripe frame
      ctx.strokeStyle = "rgba(25,232,216,0.42)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(12, 12, 488, 232);
    } else {
      drawBrushedBase(ctx, 512, 256);
      // Subtle section divider lines
      ctx.strokeStyle = "rgba(140,156,178,0.28)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(toU(-0.062), 20); ctx.lineTo(toU(-0.062), 236);
      ctx.moveTo(toU(-0.008), 20); ctx.lineTo(toU(-0.008), 236);
      ctx.moveTo(toU(-0.008), 152); ctx.lineTo(492, 152);
      ctx.stroke();
      // Header band
      ctx.fillStyle = "rgba(12,15,20,0.75)";
      ctx.fillRect(16, 16, 480, 22);
    }

    ctx.fillStyle = "#19e8d8";
    ctx.font = "900 13px Arial,sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("CHASSIS / BAL", 24, 32);
    ctx.fillStyle = isEmissive ? "#5cc8ff" : "#cfd8e6";
    ctx.textAlign = "right";
    ctx.fillText("SYS / AUX  AR-01", 488, 32);

    // B-BAL calibration arc & label (lx = -0.090, ly = -0.003)
    const bbx = toU(-0.090), bby = toV(-0.003);
    drawDialTicks(ctx, bbx, bby, 34, 11, "#4bb8ff");
    ctx.fillStyle = isEmissive ? "#62d2ff" : "#e8eef8";
    ctx.font = "900 15px Arial,sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("B-BAL", bbx, 52);
    ctx.font = "800 11px Arial,sans-serif";
    ctx.fillStyle = "#4bb8ff";
    ctx.fillText("FWD +   - R", bbx, 230);

    // ARB rotary ticks & label (lx = -0.034, ly = -0.003)
    const arbx = toU(-0.034), arby = toV(-0.003);
    drawDialTicks(ctx, arbx, arby, 27, 9, "#f2c144");
    ctx.fillStyle = "#f2c144";
    ctx.font = "900 15px Arial,sans-serif";
    ctx.fillText("F-ARB", arbx, 52);
    ctx.fillStyle = isEmissive ? "#d4a63c" : "#cfd8e6";
    ctx.font = "800 11px Arial,sans-serif";
    ctx.fillText("SOFT    STIFF", arbx, 230);

    // Toggle legends: IGN, FUEL, RAIN (lx = +0.016, +0.052, +0.088, ly = +0.002)
    ctx.font = "900 14px Arial,sans-serif";
    ctx.fillStyle = "#ff4d42";
    ctx.fillText("IGN", toU(0.016), 52);
    if (!isEmissive) drawHazardBar(ctx, toU(0.001), 55, 60, 5);
    ctx.fillStyle = isEmissive ? "#f2c144" : "#eef2f8";
    ctx.fillText("FUEL", toU(0.052), 52);
    ctx.fillStyle = "#5cc8ff";
    ctx.fillText("RAIN", toU(0.088), 52);

    // ON/OFF micro ticks under toggles
    ctx.font = "700 10px Arial,sans-serif";
    ctx.fillStyle = isEmissive ? "#3aa6c4" : "#9aa8bc";
    for (const tx of [0.016, 0.052, 0.088]) {
      ctx.fillText("ON", toU(tx), 146);
    }

    // Pushbuttons: RADIO, DRINK (lx = +0.028, +0.072, ly = -0.0235)
    ctx.font = "900 13px Arial,sans-serif";
    ctx.fillStyle = "#19e8d8";
    ctx.fillText("RADIO", toU(0.028), 166);
    ctx.fillStyle = "#ffb830";
    ctx.fillText("DRINK", toU(0.072), 166);
    ctx.fillStyle = isEmissive ? "#3c9ab8" : "#8a96a8";
    ctx.font = "800 10px Arial,sans-serif";
    ctx.fillText("TC / ABS", toU(0.098), 212);

    if (!isEmissive) {
      for (const rx of [20, 256, 492]) {
        drawRivetShadow(ctx, rx, 20, 5);
        drawRivetShadow(ctx, rx, 236, 5);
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
      ctx.strokeStyle = "rgba(25,232,216,0.38)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(12, 12, 488, 232);
    } else {
      drawBrushedBase(ctx, 512, 256);
      // Section dividers (div1 cleanly between DIFF/LOG and START)
      ctx.strokeStyle = "rgba(140,156,178,0.28)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(toU(0.006), 20); ctx.lineTo(toU(0.006), 236);
      ctx.moveTo(toU(0.054), 20); ctx.lineTo(toU(0.054), 236);
      ctx.moveTo(18, 152); ctx.lineTo(toU(0.006), 152);
      ctx.stroke();
      // Header band
      ctx.fillStyle = "rgba(12,15,20,0.75)";
      ctx.fillRect(16, 16, 480, 22);
    }

    ctx.fillStyle = isEmissive ? "#5cc8ff" : "#cfd8e6";
    ctx.font = "900 13px Arial,sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("PU / DIFF  MAP", 24, 32);
    ctx.fillStyle = "#ff4438";
    ctx.textAlign = "right";
    ctx.fillText("MASTER  ·  FIA SAFETY", 488, 32);

    // ENG MAP rotary (lx = -0.088, ly = -0.003)
    const emx = toU(-0.088), emy = toV(-0.003);
    drawDialTicks(ctx, emx, emy, 26, 9, "#48b4ff");
    ctx.textAlign = "center";
    ctx.fillStyle = "#5cc8ff";
    ctx.font = "900 14px Arial,sans-serif";
    ctx.fillText("ENG MAP", emx, 52);

    // DIFF rotary (lx = -0.036, ly = -0.003)
    const dfx = toU(-0.036), dfy = toV(-0.003);
    drawDialTicks(ctx, dfx, dfy, 26, 9, "#ff4d42");
    ctx.fillStyle = "#ff5648";
    ctx.fillText("DIFF", dfx, 52);

    // PIT LIM & LOG toggles (lx = -0.062, -0.006, ly = -0.0235)
    ctx.font = "900 12px Arial,sans-serif";
    ctx.fillStyle = "#f2c618";
    ctx.fillText("PIT LIM", toU(-0.062), 166);
    ctx.fillStyle = isEmissive ? "#4cc8e8" : "#d8e0ec";
    ctx.fillText("LOG", toU(-0.006), 166);

    // START guarded crimson button (lx = +0.024, ly = -0.003)
    const stx = toU(0.024), sty = toV(-0.003);
    ctx.strokeStyle = "#ff3b2f";
    ctx.lineWidth = isEmissive ? 3.2 : 2.5;
    ctx.beginPath();
    ctx.arc(stx, sty, 28, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#ff4d42";
    ctx.font = "900 15px Arial,sans-serif";
    ctx.fillText("START", stx, 52);
    ctx.fillStyle = "#f2c618";
    ctx.font = "800 11px Arial,sans-serif";
    ctx.fillText("MASTER", stx, 214);
    // Compact FIA lightning bolt icon cleanly below MASTER
    ctx.fillStyle = "#f2c618";
    ctx.beginPath();
    ctx.moveTo(stx + 3, 218);
    ctx.lineTo(stx - 6, 229);
    ctx.lineTo(stx, 229);
    ctx.lineTo(stx - 3, 240);
    ctx.lineTo(stx + 7, 227);
    ctx.lineTo(stx + 1, 227);
    ctx.closePath();
    ctx.fill();

    // FIRE T-pull station (lx = +0.082, ly = -0.003)
    const frx = toU(0.082), fry = toV(-0.003);
    if (!isEmissive) {
      drawHazardBar(ctx, frx - 42, 40, 84, 7);
      drawHazardBar(ctx, frx - 42, 228, 84, 7);
      ctx.fillStyle = "#d81b16";
      ctx.beginPath();
      ctx.arc(frx, fry, 32, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = isEmissive ? "#ff4438" : "#f5f7fa";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(frx, fry, 30, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = isEmissive ? "#ff5244" : "#ffffff";
    ctx.font = "900 15px Arial,sans-serif";
    ctx.fillText("FIRE", frx, 60);
    ctx.font = "900 17px Arial,sans-serif";
    ctx.fillText("E", frx, 220);

    if (!isEmissive) {
      for (const rx of [20, 256, 492]) {
        drawRivetShadow(ctx, rx, 20, 5);
        drawRivetShadow(ctx, rx, 236, 5);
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

  // 3. RIVETED FIA CHASSIS HOMOLOGATION PLAQUE (512×192)
  let plaqueMap = null;
  const pRes = makeCanvas(512, 192);
  if (pRes) {
    const { cv, ctx } = pRes;
    const grad = ctx.createLinearGradient(0, 0, 512, 192);
    grad.addColorStop(0, "#b8c1ce");
    grad.addColorStop(0.45, "#d8dfe8");
    grad.addColorStop(1, "#9aa5b5");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 192);

    // Fine brushed aluminum grain
    const rng = mulberry32(0x27008860);
    for (let y = 0; y < 192; y += 2) {
      ctx.fillStyle = rng() > 0.5 ? "rgba(255,255,255,0.08)" : "rgba(18,24,32,0.08)";
      ctx.fillRect(0, y, 512, 1);
    }

    // Crisp etched black motorsport border + top crimson stripe
    ctx.strokeStyle = "#161b24";
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, 496, 176);
    ctx.fillStyle = "#141820";
    ctx.fillRect(14, 14, 484, 38);
    ctx.fillStyle = "#e0241d";
    ctx.fillRect(14, 52, 484, 6);

    ctx.fillStyle = "#f4f7fc";
    ctx.font = "900 20px Arial,sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("APEX MOTORSPORT  ·  MONOCOQUE", 256, 40);

    ctx.fillStyle = "#111620";
    ctx.font = "900 32px Arial,sans-serif";
    ctx.fillText("AR-01  ·  CHASSIS #027", 256, 108);

    ctx.strokeStyle = "#2b3442";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(36, 126); ctx.lineTo(476, 126);
    ctx.stroke();

    ctx.font = "800 17px Arial,sans-serif";
    ctx.fillStyle = "#1d2430";
    ctx.fillText("FIA 8860-2018  |  SURVIVAL CELL  |  2025", 256, 158);

    for (const [rx, ry] of [[24, 24], [488, 24], [24, 168], [488, 168]]) {
      drawRivetShadow(ctx, rx, ry, 7);
    }

    plaqueMap = new THREE.CanvasTexture(cv);
    plaqueMap.colorSpace = THREE.SRGBColorSpace;
    plaqueMap.anisotropy = 8;
  }

  // 4. QUILTED STITCHED MATTE ALCANTARA SUEDE (256×256)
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
        // Tactile diamond-ribbed motorsport bolster quilting + Alcantara micro-nap
        const u = ((x + y) % 64) / 64;
        const v = (((x - y) % 64) + 64) % 64 / 64;
        const du = Math.min(u, 1 - u);
        const dv = Math.min(v, 1 - v);
        const groove = Math.max(
          du < 0.055 ? (1 - du / 0.055) * 0.42 : 0,
          dv < 0.055 ? (1 - dv / 0.055) * 0.32 : 0,
        );
        const puff = Math.sin(u * Math.PI) * Math.sin(v * Math.PI);
        const nap = (rng() - 0.5) * 0.16;
        const stitchA = du >= 0.04 && du <= 0.068 && (((x - y) & 15) < 7);
        const stitchB = dv >= 0.04 && dv <= 0.068 && (((x + y) & 15) < 7);
        const isStitch = stitchA || stitchB;
        const h = Math.max(0.05, Math.min(1, 0.55 + puff * 0.24 - groove + (isStitch ? 0.14 : 0) + nap));
        heights[y * S + x] = h;

        const base = 30 + puff * 9 - groove * 16 + nap * 10;
        const idx = (y * S + x) * 4;
        if (isStitch) {
          // Subtle tonal crimson-graphite motorsport contrast stitch thread
          d[idx] = 74;
          d[idx + 1] = 44;
          d[idx + 2] = 48;
          d[idx + 3] = 255;
        } else {
          const lum = Math.max(18, Math.min(54, Math.round(base)));
          d[idx] = Math.round(lum * 0.96);
          d[idx + 1] = Math.round(lum * 0.99);
          d[idx + 2] = Math.min(255, Math.round(lum * 1.07));
          d[idx + 3] = 255;
        }
      }
    }
    aRes.ctx.putImageData(img, 0, 0);
    alcantaraMap = new THREE.CanvasTexture(aRes.cv);
    alcantaraMap.colorSpace = THREE.SRGBColorSpace;
    alcantaraMap.wrapS = alcantaraMap.wrapT = THREE.RepeatWrapping;
    alcantaraMap.repeat.set(3, 3);
    alcantaraMap.anisotropy = 6;

    alcantaraNormal = heightFieldToNormalTexture(heights, S, S, 2.3, true);
    if (alcantaraNormal) alcantaraNormal.repeat.set(3, 3);
  }

  // 5. WOVEN STAINLESS-STEEL AEROQUIP HYDRAULIC OVERBRAID (128×128)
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
        const a = Math.sin(((x + y) / 16) * Math.PI * 2);
        const b = Math.sin(((x - y) / 16) * Math.PI * 2);
        const strand = Math.max(0, a) * 0.65 + Math.max(0, b) * 0.65;
        const fine = 0.5 + 0.5 * Math.sin(((x + y) / 3.2) * Math.PI * 2);
        const h = Math.max(0.08, Math.min(1, 0.28 + strand * 0.48 + fine * 0.14));
        heights[y * S + x] = h;
        const v = Math.round(92 + h * 118);
        const idx = (y * S + x) * 4;
        d[idx] = Math.round(v * 0.96);
        d[idx + 1] = v;
        d[idx + 2] = Math.min(255, Math.round(v * 1.06));
        d[idx + 3] = 255;
      }
    }
    bRes.ctx.putImageData(img, 0, 0);
    braidMap = new THREE.CanvasTexture(bRes.cv);
    braidMap.colorSpace = THREE.SRGBColorSpace;
    braidMap.wrapS = braidMap.wrapT = THREE.RepeatWrapping;
    braidMap.repeat.set(16, 2);
    braidMap.anisotropy = 6;

    braidNormal = heightFieldToNormalTexture(heights, S, S, 2.8, true);
    if (braidNormal) braidNormal.repeat.set(16, 2);
  }

  // 6. EMBROIDERED FIA APEX SHOULDER HARNESS PAD TOP PATCH (256×512 portrait -> upright on top face!)
  let harnessPatchMap = null;
  const hRes = makeCanvas(256, 512);
  if (hRes) {
    const { cv, ctx } = hRes;
    ctx.fillStyle = "#171a22";
    ctx.fillRect(0, 0, 256, 512);
    // Crimson FIA vertical webbing edge bindings along left & right belt borders
    ctx.fillStyle = "#dc201a";
    ctx.fillRect(0, 0, 20, 512);
    ctx.fillRect(236, 0, 20, 512);
    // Subtle horizontal woven Nomex webbing ribs + inner stitch lines
    ctx.fillStyle = "rgba(255,255,255,0.055)";
    for (let y = 0; y < 512; y += 8) ctx.fillRect(20, y, 216, 2);
    ctx.strokeStyle = "rgba(218,224,234,0.34)";
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.moveTo(28, 12); ctx.lineTo(28, 500);
    ctx.moveTo(228, 12); ctx.lineTo(228, 500);
    ctx.stroke();
    ctx.setLineDash([]);
    // Upright embroidered white APEX wordmark + crimson accent bar
    ctx.fillStyle = "#f4f6fa";
    ctx.font = "italic 900 54px Arial,sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("APEX", 128, 184);
    ctx.fillStyle = "#dc201a";
    ctx.fillRect(46, 206, 164, 8);
    // Upright FIA 8853 gold homologation badge below wordmark
    ctx.fillStyle = "#f2c618";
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

  _cockpitTexCache = {
    leftMap,
    rightMap,
    leftEmissiveMap,
    rightEmissiveMap,
    plaqueMap,
    alcantaraMap,
    alcantaraNormal,
    braidMap,
    braidNormal,
    harnessPatchMap,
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

let _tireCache = null;
function getTireTextures() {
  if (_tireCache !== null) return _tireCache;
  const S = 512;
  const trAlb = makeCanvas(S, S);
  const trRgh = makeCanvas(S, S);
  const swAlb = makeCanvas(S, S);
  const swRgh = makeCanvas(S, S);
  if (!trAlb || !trRgh || !swAlb || !swRgh) {
    _tireCache = {};
    return _tireCache;
  }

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
    const scrubBand = Math.exp(-Math.pow((v - 0.5) * 2.35, 2)); // heat-cycled center contact patch
    const shoulderZone = Math.max(0, Math.min(1, (edgeDist - 0.48) / 0.52));
    const moldSeam = Math.abs(v - 0.5) < 0.005 ? 1 : 0;
    for (let x = 0; x < S; x++) {
      const grain = (rnd() - 0.5) * (0.14 + 0.20 * edgeDist);
      const streak = Math.sin(x * (Math.PI / 64) + y * 0.7) * 0.032 +
        Math.sin(y * 0.22) * 0.042 + Math.sin(y * 0.55 + Math.sin(x * Math.PI / 128)) * 0.036;
      // Subtle picked-up warm-grey rubber marble grain along outer shoulders
      const mWave = Math.sin(x * 0.19 + Math.sin(y * 0.13) * 3.1) * Math.cos(y * 0.27 + x * 0.07);
      const marble = shoulderZone * (0.5 + 0.5 * mWave) * (rnd() > 0.34 ? 1.0 : 0.32);
      // Subtle wear-indicator dimples along 3 lateral tracks
      let dimple = 0;
      if (Math.abs(v - 0.28) < 0.015 || Math.abs(v - 0.50) < 0.015 || Math.abs(v - 0.72) < 0.015) {
        const cx = ((x % 128) - 64);
        const cy = (y + 24) % 112 - 56;
        if (cx * cx + cy * cy < 18) dimple = 0.65;
      }
      const h = 0.52 + grain * 0.35 + streak + marble * 0.08 - dimple * 0.45 + moldSeam * 0.14;
      tH[y * S + x] = h;

      // True carbon-black vulcanized racing slick (cool charcoal-graphite sRGB 20-30, never warm khaki)
      const lum = Math.max(20, Math.min(28, Math.round(
        22 + scrubBand * 1.5 + shoulderZone * 2 + marble * 2.5 + grain * 7 + streak * 8 - dimple * 4,
      )));
      const idx = (y * S + x) * 4;
      tImg.data[idx] = Math.max(20, Math.min(28, lum));
      tImg.data[idx + 1] = Math.max(20, Math.min(29, lum + 1));
      tImg.data[idx + 2] = Math.max(21, Math.min(30, lum + 2));
      tImg.data[idx + 3] = 255;

      // Matte carbon-black tread roughness: scrubbed center ~0.76 smoothly transitioning to 0.92 shoulders
      const roughVal = Math.max(0.76, Math.min(0.92,
        0.80 - scrubBand * 0.04 + smoothShoulder * 0.11 + marble * 0.015 + grain * 0.04,
      ));
      const rough = Math.round(roughVal * 255);
      rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;
    }
  }
  trAlb.ctx.putImageData(tImg, 0, 0);
  trRgh.ctx.putImageData(rImg, 0, 0);

  const treadMap = new THREE.CanvasTexture(trAlb.cv);
  treadMap.colorSpace = THREE.SRGBColorSpace;
  treadMap.wrapS = treadMap.wrapT = THREE.RepeatWrapping;
  treadMap.anisotropy = 8;

  const treadRoughness = new THREE.CanvasTexture(trRgh.cv);
  treadRoughness.colorSpace = THREE.NoColorSpace;
  treadRoughness.wrapS = treadRoughness.wrapT = THREE.RepeatWrapping;
  treadRoughness.anisotropy = 4;

  const treadNormal = heightFieldToNormalTexture(tH, S, S, 1.8, true);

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
  drawCurvedText("R27 · SLICK · 305/660", 187, 0, 0.060, "700 11px 'Segoe UI', Arial, sans-serif", "#a8b6c6");
  drawCurvedText("R27 · SLICK · 305/660", 187, Math.PI, 0.060, "700 11px 'Segoe UI', Arial, sans-serif", "#a8b6c6");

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

  _tireCache = { treadMap, treadNormal, treadRoughness, sidewallMap, sidewallNormal, sidewallRoughness };
  return _tireCache;
}

let _wetTireCache = null;
/** Cached FIA Full-Wet tire suite: deep V-chevron grooves, rainwater channels & blue W27 sidewall. */
function getWetTireTextures() {
  if (_wetTireCache !== null) return _wetTireCache;
  const S = 512;
  const trAlb = makeCanvas(S, S);
  const trRgh = makeCanvas(S, S);
  const swAlb = makeCanvas(S, S);
  const swRgh = makeCanvas(S, S);
  if (!trAlb || !trRgh || !swAlb || !swRgh) {
    _wetTireCache = {};
    return _wetTireCache;
  }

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

  const treadMap = new THREE.CanvasTexture(trAlb.cv);
  treadMap.colorSpace = THREE.SRGBColorSpace;
  treadMap.wrapS = treadMap.wrapT = THREE.RepeatWrapping;
  treadMap.anisotropy = 8;

  const treadRoughness = new THREE.CanvasTexture(trRgh.cv);
  treadRoughness.colorSpace = THREE.NoColorSpace;
  treadRoughness.wrapS = treadRoughness.wrapT = THREE.RepeatWrapping;
  treadRoughness.anisotropy = 4;

  const treadNormal = heightFieldToNormalTexture(tH, S, S, 2.8, true);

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
  drawCurvedText("APEX W27 · FULL WET", 187, 0, 0.064, "700 11px 'Segoe UI', Arial, sans-serif", "#78c8ff");
  drawCurvedText("APEX W27 · FULL WET", 187, Math.PI, 0.064, "700 11px 'Segoe UI', Arial, sans-serif", "#78c8ff");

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

  _wetTireCache = { treadMap, treadNormal, treadRoughness, sidewallMap, sidewallNormal, sidewallRoughness };
  return _wetTireCache;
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

  // Base metallic carbon-ceramic disc
  actx.fillStyle = "#363b45";
  actx.fillRect(0, 0, S, S);
  rctx.fillStyle = "rgb(95,95,95)";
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

  // Concentric brushed carbon-ceramic lathe scoring rings (face band r = 118..240)
  const rnd = mulberry32(887766);
  for (let r = 118; r <= 240; r += 1.5) {
    const v = 54 + Math.round((rnd() - 0.5) * 28 + Math.sin(r * 0.4) * 8);
    actx.strokeStyle = `rgb(${v},${v + 2},${v + 6})`;
    actx.lineWidth = 1.6;
    actx.beginPath();
    actx.arc(cx, cy, r, 0, Math.PI * 2);
    actx.stroke();

    const rv = 72 + Math.round(rnd() * 44);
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

let _grilleCache = null;
function getRadiatorMeshTextures() {
  if (_grilleCache !== null) return _grilleCache;
  const S = 256;
  const res = makeCanvas(S, S);
  if (!res) {
    _grilleCache = {};
    return _grilleCache;
  }
  const { cv, ctx } = res;
  ctx.fillStyle = "#06070a";
  ctx.fillRect(0, 0, S, S);
  // Crisp titanium honeycomb radiator matrix
  const rad = 10;
  const dx = rad * 1.5;
  const dy = rad * Math.sqrt(3);
  ctx.strokeStyle = "#2b323e";
  ctx.lineWidth = 2.4;
  for (let row = -1; row < S / dy + 2; row++) {
    for (let col = -1; col < S / dx + 2; col++) {
      const x = col * dx;
      const y = row * dy + (col & 1 ? dy * 0.5 : 0);
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = (k * Math.PI) / 3;
        const px = x + Math.cos(a) * (rad - 1.2);
        const py = y + Math.sin(a) * (rad - 1.2);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }
  }
  const map = new THREE.CanvasTexture(cv);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(3, 2);
  _grilleCache = { map };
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

/** Merge an array of BufferGeometries (matching attributes: pos/normal/uv) into 1 draw call. */
function buildMergedGeometry(geos) {
  let totalVerts = 0;
  let totalIdx = 0;
  for (const geom of geos) {
    if (!geom.attributes.normal) geom.computeVertexNormals();
    const vc = geom.attributes.position.count;
    const ic = geom.index ? geom.index.count : vc;
    totalVerts += vc;
    totalIdx += ic;
  }

  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const idx = totalVerts < 65536 ? new Uint16Array(totalIdx) : new Uint32Array(totalIdx);

  let vOff = 0;
  let iOff = 0;
  for (const g of geos) {
    const pAttr = g.attributes.position;
    const nAttr = g.attributes.normal;
    const uAttr = g.attributes.uv;
    const vc = pAttr.count;
    pos.set(pAttr.array, vOff * 3);
    norm.set(nAttr.array, vOff * 3);
    if (uAttr) uv.set(uAttr.array, vOff * 2);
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

/** Build a custom X-axis-revolved racing slick tire (r = 0.33 m, w = 0.31 m)
 *  with 2 material groups: 0 = scrubbed slick tread, 1 = polar-UV sidewalls. */
function buildSlickTireGeometry(radialSegs = 36) {
  // Profile: [axialX, radius, isSidewall] from left rim bead -> left sidewall -> tread -> right sidewall -> right bead
  const prof = [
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
        uvs.push(u * 2, 0.5 + x / 0.264);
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

/** Build merged symmetric 10-spoke concave forged Y-rim spokes (both wheel faces). */
function buildForgedYSpokesGeometry() {
  const parts = [];
  for (const side of [-1,1]) {
    // Taper the section and flare the roots of each forged fork into the
    // hub and rim. The profile's local Z is radial and Y is tangential.
    const rib = stations => buildLoftedSurface(stations.map(
      ([z,x,cy,rx,w]) => ({ z, cx:x*side, cy, rx, ryTop:w, ryBot:w, nTop:3.6, nBot:3.6 })
    ), 10);
    for (let k=0; k<5; ++k) {
      const a = k * 2 * Math.PI / 5;
      parts.push(rib([
        [.046,.081,0,.016,.032],[.078,.095,0,.015,.025],
        [.106,.11,0,.013,.018],[.121,.115,0,.01,.011]
      ]).rotateX(a));
      for (const bend of [-1,1]) {
        parts.push(rib([
          [.087,.099,.012*bend,.013,.013],[.12,.116,.020*bend,.011,.010],
          [.147,.123,.034*bend,.011,.009],[.174,.126,.051*bend,.011,.011],
          [.190,.130,.060*bend,.013,.016],
        ]).rotateX(a));
      }
    }
    const center = new THREE.LatheGeometry([
      [.035,-.003],[.047,0],[.061,.003],[.065,.007],[.061,.021],
      [.049,.027],[.041,.023],[.038,.020],[.035,-.003]
    ].map(([r,x])=>new THREE.Vector2(r,.063+x)), 40);
    parts.push(center.rotateZ(-side * Math.PI / 2));
  }
  return buildMergedGeometry(parts);
}

/** Build double-sided cross-drilled carbon-ceramic brake rotor mesh geometry (centered at x = 0). */
function buildBrakeRotorGeometry() {
  const parts = [];
  const R = 0.168;
  const halfT = 0.0155;

  // +X and -X rotor faces mapped cleanly inside r = 0..240 px (UV radius 0.47) so outer rim stays separate
  for (const s of [-1, 1]) {
    const face = new THREE.CircleGeometry(R, 36);
    const fUv = face.attributes.uv;
    for (let i = 0; i < fUv.count; i++) {
      fUv.setXY(i, 0.5 + (fUv.getX(i) - 0.5) * 0.94, 0.5 + (fUv.getY(i) - 0.5) * 0.94);
    }
    face.rotateY(s > 0 ? Math.PI / 2 : -Math.PI / 2);
    face.translate(s * halfT, 0, 0);
    parts.push(face);
  }
  // Ventilated outer edge rim: 2 thickness rings (cheek -> center vent channel -> cheek)
  // mapped onto the dedicated radial cooling-vane ring (r = 244..253 px) instead of dark texture corners
  const rim = new THREE.CylinderGeometry(R, R, halfT * 2, 48, 2, true);
  rim.rotateZ(Math.PI / 2);
  const rPos = rim.attributes.position;
  const rUv = rim.attributes.uv;
  for (let i = 0; i < rPos.count; i++) {
    const x = rPos.getX(i), y = rPos.getY(i), z = rPos.getZ(i);
    const ang = Math.atan2(z, y);
    const cheek = Math.min(1, Math.abs(x) / halfT); // 0 at center cooling channel, 1 at outer cheeks
    const uvR = 0.493 - cheek * 0.015;
    rUv.setXY(i, 0.5 + Math.cos(ang) * uvR, 0.5 + Math.sin(ang) * uvR);
  }
  parts.push(rim);
  return buildMergedGeometry(parts);
}

let _sharedWheelGeos = null;
function getWheelGeometries() {
  if (_sharedWheelGeos) return _sharedWheelGeos;
  const tire = buildSlickTireGeometry(72);

  // Stepped multi-piece forged rim barrel (closed double-walled LatheGeometry revolved around X)
  // Outer wall runs -y -> +y (+R normal); inner visible dish & barrel runs +y -> -y (-R inward normal!)
  const barrelPts = [
    new THREE.Vector2(0.214, -0.146),
    new THREE.Vector2(0.214, 0.146),
    new THREE.Vector2(0.203, 0.146),
    new THREE.Vector2(0.198, 0.132),
    new THREE.Vector2(0.192, 0.114),
    new THREE.Vector2(0.190, 0.058),
    new THREE.Vector2(0.190, -0.058),
    new THREE.Vector2(0.192, -0.114),
    new THREE.Vector2(0.198, -0.132),
    new THREE.Vector2(0.203, -0.146),
    new THREE.Vector2(0.214, -0.146),
  ];
  const barrel = new THREE.LatheGeometry(barrelPts, 72);
  const trimParts = [];
  for (const side of [-1,1]) {
    const ring = (radius, tube, x) => new THREE.TorusGeometry(radius,tube,6,56)
      .rotateY(Math.PI / 2).translate(side*x,0,0);
    trimParts.push(ring(.205,.0023,.146),ring(.044,.003,.098),ring(.022,.003,.115));
    for (let k=0; k<10; ++k) {
      const a = k*Math.PI/5 + Math.PI/10;
      const boss = new THREE.CylinderGeometry(.004,.005,.007,6)
        .rotateZ(Math.PI/2).translate(side*.088,Math.cos(a)*.054,Math.sin(a)*.054);
      trimParts.push(boss);
    }
  }
  const trim = buildMergedGeometry(trimParts);
  barrel.rotateZ(Math.PI / 2);

  const spokes = buildForgedYSpokesGeometry();

  // Anodized center-lock hex nut + splined inner cap on both wheel faces
  const nutParts = [];
  for (const s of [-1, 1]) {
    const hex = new THREE.CylinderGeometry(0.036, 0.044, 0.034, 6);
    hex.rotateZ(Math.PI / 2);
    hex.translate(s * 0.088, 0, 0);
    nutParts.push(hex);
    const tip = new THREE.CylinderGeometry(0.022, 0.028, 0.018, 12);
    tip.rotateZ(Math.PI / 2);
    tip.translate(s * 0.106, 0, 0);
    nutParts.push(tip);
  }
  const centerNut = buildMergedGeometry(nutParts);

  const rotor = buildBrakeRotorGeometry();

  // Inner aluminum rotor hat + 10 floating-disc bobbins
  const hatParts = [];
  const hatCore = new THREE.CylinderGeometry(0.086, 0.086, 0.056, 20);
  hatCore.rotateZ(Math.PI / 2);
  hatParts.push(hatCore);
  for (let b = 0; b < 10; b++) {
    const a = (b / 10) * Math.PI * 2;
    const bob = new THREE.CylinderGeometry(0.007, 0.007, 0.042, 6);
    bob.rotateZ(Math.PI / 2);
    bob.translate(0, Math.cos(a) * 0.089, Math.sin(a) * 0.089);
    hatParts.push(bob);
  }
  const rotorHat = buildMergedGeometry(hatParts);

  // The forged elements spin in one frame. Bake their different finishes
  // into a single vertex tint stream. Retain the simple parts for the ghost
  // and the independently heated rotor for the player.
  const alloyParts = [
    [barrel, 0x161920], [spokes, 0x8690a0], [rotorHat, 0x242830],
    [trim, 0xd8dfe8], [centerNut, 0xe8241c],
  ];
  const alloy = buildMergedGeometry(alloyParts.map(([g]) => g.clone()));
  const tint = new Float32Array(alloy.attributes.position.count * 3);
  let offset = 0;
  for (const [geometry, hex] of alloyParts) {
    const color = new THREE.Color(hex);
    for (let i=0; i<geometry.attributes.position.count; i++,offset+=3) color.toArray(tint,offset);
  }
  alloy.setAttribute("color", new THREE.BufferAttribute(tint, 3));
  _sharedWheelGeos = { tire, barrel, spokes, centerNut, alloy, rotor };
  return _sharedWheelGeos;
}

/**
 * Build a racing slick wheel with beveled profile, forged 10-spoke
 * concave Y-rim, anodized center-lock nut, and glowing cross-drilled
 * carbon-ceramic brake rotor.
 * Exposes `holder.userData.setBrakeGlow(heat)` (heat 0..1, zero allocations).
 */
export function buildWheel(opacity = 1) {
  const translucent = opacity < 1;
  const geos = getWheelGeometries();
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
    return holder;
  }

  const tireTex = getTireTextures();
  const rotorTex = getBrakeRotorTextures();

  const physMat = (opts) => (typeof THREE.MeshPhysicalMaterial === "function")
    ? new THREE.MeshPhysicalMaterial(opts)
    : std(0xffffff, opts);

  const treadMat = physMat({
    color: 0xffffff,
    map: tireTex.treadMap ?? null,
    normalMap: tireTex.treadNormal ?? null,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap: tireTex.treadRoughness ?? null,
    roughness: 1.0,
    metalness: 0.02,
    specularIntensity: 0.28,
    envMapIntensity: 0.16,
  });
  const sidewallMat = physMat({
    color: 0xffffff,
    map: tireTex.sidewallMap ?? null,
    normalMap: tireTex.sidewallNormal ?? null,
    normalScale: new THREE.Vector2(0.45, 0.45),
    roughnessMap: tireTex.sidewallRoughness ?? null,
    roughness: 1.0,
    metalness: 0.02,
    specularIntensity: 0.28,
    envMapIntensity: 0.20,
  });

  // The contact patch is fixed to the road as the tread passes through it.
  // Keep the pristine wheel shared and deform an instance per contact.
  const tireMesh = new THREE.Mesh(geos.tire.clone(), [treadMat, sidewallMat]);
  tireMesh.name = "AR-01 / carcass";
  const base = geos.tire.attributes.position.array;
  const position = tireMesh.geometry.attributes.position;
  position.setUsage(THREE.DynamicDrawUsage);
  const shutter = { value: 0 };
  const spinBlur = { value: 0 };
  const tireDirt = { value: 0 };
  const brakeHeat = { value: 0 };
  let priorSpin, priorCamber, priorLoad, priorLateral, priorShear;

  // Circumferential spin-axis blur + normal damping + off-track ochre/grass grime pickup on tread
  treadMat.customProgramCacheKey = () => "apex_tread_spin_dirt_2026";
  treadMat.onBeforeCompile = (shader) => {
    shader.uniforms.uSpinBlur = spinBlur;
    shader.uniforms.uTireDirt = tireDirt;
    shader.fragmentShader =
      "uniform float uSpinBlur;\nuniform float uTireDirt;\n" +
      shader.fragmentShader
        .replace(
          "#include <map_fragment>",
          `#ifdef USE_MAP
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
            if (uTireDirt > 0.005) {
              float trLat = abs(vMapUv.y - 0.5) * 2.0;
              float trBand = 0.78 + 0.22 * sin(vMapUv.y * 28.0 + sin(vMapUv.x * 6.28318) * 1.4);
              float trDirtMask = clamp(uTireDirt * (0.72 + 0.42 * trLat) * trBand, 0.0, 0.92);
              vec3 trOchre = vec3(0.24, 0.18, 0.095);
              vec3 trTurf = vec3(0.11, 0.15, 0.065);
              vec3 trGrime = mix(trOchre, trTurf, 0.32 * smoothstep(0.25, 0.95, trLat));
              trSample.rgb = mix(trSample.rgb, trGrime, trDirtMask);
            }
            diffuseColor *= trSample;
          #endif`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, 0.92, clamp(uTireDirt * 0.85, 0.0, 0.85));`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#ifdef USE_NORMALMAP_TANGENTSPACE
            vec3 mapN = texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0;
            float trNormAtten = 1.0 - smoothstep(0.12, 0.75, uSpinBlur) * 0.72;
            mapN.xy *= normalScale * trNormAtten;
            normal = normalize(tbn * mapN);
          #endif`,
        );
  };

  // A finite shutter suppresses the strobing of the rotating letters AND raised sidewall normals.
  // Wheel lock sharpens them again, even when the car is still sliding.
  sidewallMat.customProgramCacheKey = () => "apex_sidewall_shutter_2026_v2";
  sidewallMat.onBeforeCompile = (shader) => {
    shader.uniforms.uSweep = shutter;
    shader.fragmentShader =
      "uniform float uSweep;\n" +
      shader.fragmentShader
        .replace(
          "#include <map_fragment>",
          `#ifdef USE_MAP
            vec4 rubber = texture2D(map, vMapUv);
            vec2 dx = dFdx(vMapUv), dy = dFdy(vMapUv);
            if (uSweep > .018) {
              vec2 spoke = vMapUv - .5;
              for (int tap = 1; tap <= 3; tap++) {
                float a = uSweep * float(tap) / 6.;
                float rot = cos(a), slope = sin(a);
                vec2 dir = vec2(-spoke.y, spoke.x);
                rubber += textureGrad(map, vec2(.5) + spoke * rot + dir * slope, dx, dy);
                rubber += textureGrad(map, vec2(.5) + spoke * rot - dir * slope, dx, dy);
              }
              rubber /= 7.;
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
          "#include <normal_fragment_maps>",
          `#ifdef USE_NORMALMAP_TANGENTSPACE
            vec3 mapN = texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0;
            mapN.xy *= normalScale * (1.0 - smoothstep(0.15, 0.55, uSweep));
            normal = normalize(tbn * mapN);
          #endif`,
        );
  };

  let isWetCompound = false;
  holder.userData.flex = (spin, loadRatio, slipAngle, slipRatio, speed, slot, compression, wetness = 0) => {
    // Water fills the coarse texture and makes the shoulder reflective.
    // Shading only. Both sessions use the same physical tire.
    const wet = THREE.MathUtils.clamp(wetness, 0, 1);
    const wantWet = wet > 0.35;
    if (wantWet !== isWetCompound) {
      isWetCompound = wantWet;
      const pack = wantWet ? getWetTireTextures() : tireTex;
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
      treadMat.normalScale.setScalar(wantWet ? 0.66 : 0.55);
    }
    treadMat.roughness = 1.0 - 0.36 * wet;
    treadMat.envMapIntensity = 0.16 + 0.55 * wet;
    if ("specularIntensity" in treadMat) treadMat.specularIntensity = 0.28 + 0.52 * wet;
    sidewallMat.roughness = 1.0 - 0.34 * wet;
    sidewallMat.envMapIntensity = 0.20 + 0.35 * wet;
    if ("specularIntensity" in sidewallMat) sidewallMat.specularIntensity = 0.28 + 0.42 * wet;
    const front = slot < 2;
    const side = slot % 2 ? 1 : -1; // +X is left
    const settle = front ? .04627 : .056898;
    // Mirror vehicle_wheel_kinematics. Apply camber in the upright frame,
    // between steering and spin, including the rear suspension.
    const bump = (compression ?? settle) - settle;
    const camber = side * ((front ? .02617994 : .01745329) + .6981317 * bump);
    holder.rotateX(-spin).rotateZ(camber).rotateX(spin);

    // Quasi-static carcass displacement from the kernel's 200 kN/m tire
    // spring. Sidewall bulge and tread shear are visual approximations.
    const load = THREE.MathUtils.clamp(loadRatio * (1350 * 9.81 / 4), 0, 9000);
    const deflection = load / 200000;
    const flat = -.33 + deflection;
    const lateral = -Math.tanh(slipAngle * 6) * deflection * .52;
    const shear = Math.tanh(slipRatio * 6) * deflection * .35;
    // The hub orientation, shutter & spin blur are live even when a paused replay,
    // locked wheel or idle grid can reuse the previous GPU vertex buffer.
    const wheelLinSpd = Math.abs(speed * (1 + slipRatio));
    shutter.value = Math.min(.87, wheelLinSpd / (.33 * 180));
    spinBlur.value = Math.min(1.0, wheelLinSpd / (.33 * 115));
    if (spin === priorSpin && camber === priorCamber && load === priorLoad &&
        lateral === priorLateral && shear === priorShear) return;
    priorSpin = spin; priorCamber = camber; priorLoad = load;
    priorLateral = lateral; priorShear = shear;
    const c = Math.cos(spin), s = Math.sin(spin);
    const dst = position.array;
    dst.set(base);
    for (let i = 0; i < base.length; i += 3) {
      const x = base[i], y = c * base[i+1] - s * base[i+2];
      if (y > -.218) continue;
      const edge = THREE.MathUtils.smoothstep(-y, .218, .31);
      const shoulder = Math.max(0, (Math.abs(x) - .112) / .044);
      const offset = load > 0 ? Math.max(0, flat - y - camber * x) : 0;
      dst[i] += edge * (Math.sign(x) * shoulder * deflection * .43 + lateral);
      dst[i+1] += c * offset + s * shear * edge;
      dst[i+2] += -s * offset + c * shear * edge;
    }
    position.needsUpdate = true;
  };

  // Forged alloy barrel + spokes with zero-light wheel-well thermal bounce from glowing rotor
  const alloyMat = std(0xffffff, {
    vertexColors: true, roughness: 0.21, metalness: 0.88, envMapIntensity: 1.55,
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
        float alHeat = clamp((uBrakeHeat - 0.12) / 0.88, 0.0, 1.0);
        if (alHeat > 0.001) {
          float alR = length(vAlloyPos.yz);
          float alDist = length(vec2(alR - 0.135, abs(vAlloyPos.x) * 1.15));
          float alProx = 1.0 - smoothstep(0.02, 0.21, alDist);
          vec2 alRadDir = vAlloyPos.yz / max(alR, 1e-4);
          vec3 alN = normalize(vAlloyObjN);
          float alInRad = clamp(-dot(alN.yz, alRadDir), 0.0, 1.0);
          float alInAx = clamp(-sign(vAlloyPos.x) * alN.x, 0.0, 1.0);
          float alMask = alProx * (0.08 + 0.92 * max(alInRad, alInAx));
          vec3 alGlow = mix(vec3(0.85, 0.03, 0.002), vec3(1.0, 0.11, 0.005), alHeat);
          totalEmissiveRadiance += alGlow * (pow(alHeat, 1.35) * 1.05 * alMask);
        }`,
      );
  };
  const alloyMesh = new THREE.Mesh(geos.alloy, alloyMat);
  alloyMesh.name = "AR-01 / machined flanges";

  // Per-wheel cloned material with per-fragment blackbody radial thermal gradient + spin blur
  const discMat = std(0xd8dde6, {
    map: rotorTex.map ?? null,
    normalMap: rotorTex.normalMap ?? null,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughnessMap: rotorTex.roughnessMap ?? null,
    roughness: 0.42,
    metalness: 0.72,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: rotorTex.emissiveMap ?? null,
    emissiveIntensity: 0.0,
    envMapIntensity: 1.0,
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
          `float rNorm = length(vRotorPos.yz) / 0.168;
          float hatMask = smoothstep(0.49, 0.58, rNorm);
          float emMask = 1.0;
          #ifdef USE_EMISSIVEMAP
            vec2 eUv = vEmissiveMapUv;
            vec2 eDx = dFdx(eUv), eDy = dFdy(eUv);
            emMask = textureGrad(emissiveMap, eUv, eDx, eDy).r;
            if (uSpinBlur > 0.04 && uBrakeHeat > 0.14) {
              vec2 eSpoke = eUv - 0.5;
              float eSweep = uSpinBlur * 0.36;
              float ca = cos(eSweep), sa = sin(eSweep);
              vec2 ePerp = vec2(-eSpoke.y, eSpoke.x);
              emMask = emMask * 0.44
                + textureGrad(emissiveMap, vec2(0.5) + eSpoke * ca + ePerp * sa, eDx, eDy).r * 0.28
                + textureGrad(emissiveMap, vec2(0.5) + eSpoke * ca - ePerp * sa, eDx, eDy).r * 0.28;
            }
          #endif
          float rDelta = (rNorm - 0.76) / 0.14;
          float radPeak = 0.48 + 0.52 * exp(-(rDelta * rDelta));
          float holeMask = smoothstep(0.16, 0.52, emMask);
          float bandTemp = clamp(uBrakeHeat * hatMask * radPeak * (0.58 + 0.42 * emMask), 0.0, 1.0);
          float tCherry = smoothstep(0.08, 0.40, bandTemp);
          float tOrange = smoothstep(0.40, 0.76, bandTemp);
          float tHot    = smoothstep(0.76, 1.00, bandTemp);
          vec3 bbCol = mix(vec3(0.55, 0.008, 0.001), vec3(0.95, 0.032, 0.002), tCherry);
          bbCol = mix(bbCol, vec3(1.0, 0.105, 0.004), tOrange);
          bbCol = mix(bbCol, vec3(1.0, 0.21, 0.010), tHot);
          float bbRad = tCherry * 0.90 + tOrange * 1.15 + tHot * 1.05;
          totalEmissiveRadiance = bbCol * (bbRad * hatMask * (0.02 + 0.98 * holeMask));`,
        );
  };
  const discMesh = new THREE.Mesh(geos.rotor, discMat);

  holder.add(tireMesh, alloyMesh, discMesh);

  // Zero-allocation incandescent blackbody thermal driver (drives disc blackbody + rim barrel bounce)
  holder.userData.setBrakeGlow = (heat) => {
    const h = heat <= 0 ? 0 : heat >= 1 ? 1 : heat;
    brakeHeat.value = h;
    discMat.emissiveIntensity = h > 0.10 ? Math.pow(h, 1.35) * 6.5 : 0;
  };
  holder.userData.setTireDirt = (dirt) => {
    tireDirt.value = dirt <= 0 ? 0 : dirt >= 1 ? 1 : dirt;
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

  let lastDrawTime = -10, previousSample = -10;
  let lastKey = "";
  const tileTemps = new Int16Array(4);

  const formatLap = (ms) => {
    if (!Number.isFinite(ms) || ms < 0) return "0:00.00";
    const totalCs = Math.floor(ms / 10);
    const cs = totalCs % 100;
    const totalSec = Math.floor(totalCs / 100);
    const sec = totalSec % 60;
    const min = Math.floor(totalSec / 60);
    return `${min}:${sec < 10 ? "0" : ""}${sec}.${cs < 10 ? "0" : ""}${cs}`;
  };

  const tireColor = (tempC) => {
    if (tempC > 115) return PAL_HOT;
    if (tempC >= 100) return PAL_WARM;
    if (tempC >= 60) return PAL_OPT;
    return PAL_COLD;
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
  ) => {
    const advancing = timeSec > previousSample;
    previousSample = timeSec;
    if (advancing && timeSec - lastDrawTime < .048) return;
    const indicated = Math.round(Math.max(0, speedMs) * (unit === "mph" ? 2.236936 : 3.6));
    const rpmRound = Math.round(rpm);
    const gearStr = gear === 0 ? "R" : gear === "N" ? "N" : String(gear ?? 1);
    const flash = rpm >= 7200 && Math.sin(timeSec * 38) > 0;
    const isWet = Boolean(wet || wetness > .35);
    const accel = Math.round(THREE.MathUtils.clamp(throttle, 0, 1) * 144);
    const stop = Math.round(THREE.MathUtils.clamp(brake, 0, 1) * 144);
    const rpmFrac = THREE.MathUtils.clamp((rpm - 1500) / 6000, 0, 1);

    const delta = extra && Number.isFinite(extra.delta) ? extra.delta : null;
    const lapTimeMs = extra && Number.isFinite(extra.lapTimeMs) ? extra.lapTimeMs : null;
    const temps = extra?.tireTemps;
    // SimStateV1 slot order: 0=FR, 1=FL, 2=RR, 3=RL
    const tFR = Math.round(Number.isFinite(temps?.[0]) ? temps[0] : 22);
    const tFL = Math.round(Number.isFinite(temps?.[1]) ? temps[1] : 22);
    const tRR = Math.round(Number.isFinite(temps?.[2]) ? temps[2] : 22);
    const tRL = Math.round(Number.isFinite(temps?.[3]) ? temps[3] : 22);
    const drsOn = Boolean(extra?.drs);
    const tcOn = Boolean(extra?.tcActive);
    const absOn = Boolean(extra?.absActive || (preLock && !lock));

    const deltaQ = delta === null ? "N" : Math.round(delta * 100);
    const lapQ = lapTimeMs === null ? -1 : Math.floor(lapTimeMs / 50);
    const key = `${gearStr}|${indicated}|${unit}|${Math.round(rpmRound / 40)}|${stop}|${accel}|${flash}|${lock}|${preLock}|${isWet}|${drsOn}|${tcOn}|${absOn}|${deltaQ}|${lapQ}|${tFL},${tFR},${tRL},${tRR}`;
    lastDrawTime = timeSec;
    if (key === lastKey) return;
    lastKey = key;

    // Deep true OLED black canvas with subtle MoTeC cockpit framing
    ctx.fillStyle = "#02060b";
    ctx.fillRect(0, 0, 512, 256);

    // 1. Top 24-segment progressive RPM LED bar unified with HUD (1500–7500 RPM + >=7200 cyan flash)
    const segs = 24;
    const litSegs = rpm < 1500 ? 0 : Math.max(1, Math.round(rpmFrac * segs));
    const segGap = 2;
    const segW = (492 - segGap * (segs - 1)) / segs;
    for (let i = 0; i < segs; i++) {
      const sx = 10 + i * (segW + segGap);
      const segRpm = 1500 + (i / (segs - 1)) * 6000;
      if (flash) {
        ctx.fillStyle = "#19e8ff";
      } else if (i < litSegs) {
        ctx.fillStyle = segRpm < 5400 ? "#18e882" : segRpm < 6400 ? "#ffcc24" : segRpm < 7200 ? "#ff2f22" : "#19e8ff";
      } else {
        ctx.fillStyle = "#0d1622";
      }
      ctx.fillRect(sx, 8, segW, 16);
    }

    // 2. Center Hero Gear Well (x = 182..330, y = 30..192)
    ctx.fillStyle = flash ? "#083d4e" : "#071019";
    ctx.fillRect(182, 30, 148, 162);
    ctx.strokeStyle = flash ? "#19e8ff" : drsOn ? "#1cf07c" : "#1f344b";
    ctx.lineWidth = 2;
    ctx.strokeRect(182, 30, 148, 162);
    ctx.fillStyle = flash ? "#9ef6ff" : "#6a8ea8";
    ctx.font = "800 13px 'Segoe UI', Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(flash ? "SHIFT" : "GEAR", 256, 44);
    ctx.fillStyle = flash ? "#19e8ff" : "#ffffff";
    ctx.font = "900 134px 'Segoe UI', Arial, sans-serif";
    ctx.fillText(gearStr, 256, 122, 134);

    // 3. Left Column: Digital Speed (top) + Lap Time & RPM Card (bottom)
    ctx.fillStyle = "#060d15";
    ctx.fillRect(10, 30, 164, 88);
    ctx.strokeStyle = "#162638";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(10.75, 30.75, 162.5, 86.5);
    ctx.fillStyle = "#7ba2bf";
    ctx.font = "800 15px 'Segoe UI', Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(unit.toUpperCase(), 92, 44);
    ctx.fillStyle = "#f5f9fd";
    ctx.font = "900 68px 'Segoe UI', Arial, sans-serif";
    ctx.fillText(String(indicated), 92, 87, 152);

    ctx.fillStyle = "#060d15";
    ctx.fillRect(10, 124, 164, 68);
    ctx.strokeStyle = "#162638";
    ctx.strokeRect(10.75, 124.75, 162.5, 66.5);
    ctx.font = "800 13px 'Segoe UI', Arial, sans-serif";
    ctx.textAlign = "left";
    ctx.fillStyle = "#6c8ea8";
    ctx.fillText("LAP", 18, 138);
    ctx.textAlign = "right";
    ctx.fillStyle = rpm >= 7200 ? "#19e8ff" : rpm >= 6400 ? "#ff6b57" : "#ffd67a";
    ctx.fillText(`${rpmRound} RPM`, 166, 138, 108);
    ctx.textAlign = "center";
    ctx.fillStyle = "#e8f3fb";
    ctx.font = "900 30px 'Segoe UI', Arial, sans-serif";
    ctx.fillText(formatLap(lapTimeMs), 92, 171, 152);

    // 4. Right Column: Live Ghost Delta (top) + 4-Corner Numeric Tire °C Tiles (bottom)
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
    ctx.font = "800 14px 'Segoe UI', Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("DELTA", 420, 44);
    ctx.fillStyle = deltaCol;
    ctx.font = "900 40px 'Segoe UI', Arial, sans-serif";
    const deltaText = hasDelta ? `${delta >= 0 ? "+" : ""}${delta.toFixed(2)}` : "--.--";
    ctx.fillText(deltaText, 420, 79, 152);

    // 2×2 Color-coded Tire °C tiles (FL | FR top row, RL | RR bottom row) — zero allocs
    tileTemps[0] = tFL;
    tileTemps[1] = tFR;
    tileTemps[2] = tRL;
    tileTemps[3] = tRR;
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
      ctx.fillText(`${val}°`, tx + OLED_TILE_W - 5, ty + 25, OLED_TILE_W - 10);
    }

    // 5. Bottom Telemetry Bar: Brake (left), 2×2 DRS/TC/ABS/LOCK Pills (center), Throttle (right)
    // Brake pressure bar
    ctx.fillStyle = "#220a0e";
    ctx.fillRect(10, 200, 150, 46);
    ctx.strokeStyle = "#3f141b";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(10.75, 200.75, 148.5, 44.5);
    ctx.fillStyle = "#ff3624";
    ctx.fillRect(13, 218, Math.min(144, stop), 25);
    ctx.textAlign = "left";
    ctx.fillStyle = "#ff8a80";
    ctx.font = "800 12px 'Segoe UI', Arial, sans-serif";
    ctx.fillText("BRK", 16, 210);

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

    // Throttle telemetry bar
    ctx.fillStyle = "#082016";
    ctx.fillRect(352, 200, 150, 46);
    ctx.strokeStyle = "#123b2b";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(352.75, 200.75, 148.5, 44.5);
    ctx.fillStyle = "#1ef08e";
    ctx.fillRect(499 - Math.min(144, accel), 218, Math.min(144, accel), 25);
    ctx.textAlign = "right";
    ctx.fillStyle = "#85f4be";
    ctx.font = "800 12px 'Segoe UI', Arial, sans-serif";
    ctx.fillText("THR", 496, 210);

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
function applyAutomotivePaintShader(mat) {
  if (!mat?.isMeshPhysicalMaterial) return mat;
  mat.customProgramCacheKey = () => "apex_auto_paint_2026_v4_atmo";
  mat.onBeforeCompile = (shader) => {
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
        vec3 apexFlakeLayer(vec2 uv) {
          vec2 i = floor(uv);
          vec2 f = fract(uv);
          vec2 w = f * f * (3.0 - 2.0 * f);
          vec3 a = apexFlakeHash3(i);
          vec3 b = apexFlakeHash3(i + vec2(1.0, 0.0));
          vec3 c = apexFlakeHash3(i + vec2(0.0, 1.0));
          vec3 d = apexFlakeHash3(i + vec2(1.0, 1.0));
          return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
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
        vec3 apexObjN = normalize(vApexObjN);
        vec3 apexTriW = pow(abs(apexObjN), vec3(6.0));
        apexTriW /= max(apexTriW.x + apexTriW.y + apexTriW.z, 1e-5);
        float apexPx = length(fwidth(vApexLocalPos));
        float apexDistFade = 1.0 - smoothstep(5.5, 16.0, length(vViewPosition));
        float apexFlkAA1 = (1.0 - smoothstep(0.0014, 0.0046, apexPx)) * apexDistFade;
        float apexFlkAA2 = (1.0 - smoothstep(0.00045, 0.0018, apexPx)) * apexDistFade;
        vec3 apexFlk1 = apexFlkAA1 > 0.005 ? apexTriFlake(vApexLocalPos, apexTriW, 920.0) : vec3(0.5);
        vec3 apexFlk2 = apexFlkAA2 > 0.005 ? apexTriFlake(vApexLocalPos + vec3(1.37, 2.71, 0.53), apexTriW, 2200.0) : vec3(0.5);
        vec2 apexFlkTilt = (apexFlk1.xy - 0.5) * (apexFlkAA1 * 0.65) + (apexFlk2.xy - 0.5) * (apexFlkAA2 * 0.55);
        float apexFlkSparkle = smoothstep(0.60, 0.88, apexFlk1.z) * (apexFlkAA1 * 0.55)
                             + smoothstep(0.62, 0.90, apexFlk2.z) * (apexFlkAA2 * 0.78);
        vec3 apexV = normalize(vViewPosition);
        vec3 apexN = normalize(vNormal);
        float apexNdv = clamp(abs(dot(apexN, apexV)), 0.0, 1.0);
        float apexGrazing = pow(1.0 - apexNdv, 1.95);
        // Deepen candy crimson on curved grazing flanks into rich ruby-garnet while keeping bright liquid crown
        diffuseColor.rgb *= mix(vec3(1.08, 0.95, 0.93), vec3(0.30, 0.028, 0.038), apexGrazing * 0.66);
        // Subtle grazing crimson/gold metallic mica sparkle under mirror-smooth clearcoat
        float apexFlopArc = smoothstep(0.05, 0.42, apexNdv) * (1.0 - smoothstep(0.38, 0.96, apexNdv));
        vec3 apexFlakeTint = mix(vec3(1.0, 0.22, 0.12), vec3(1.0, 0.78, 0.34), apexFlk1.z);
        diffuseColor.rgb += apexFlakeTint * (apexFlkSparkle * (0.05 + 0.135 * apexFlopArc));
        // Subtle lower-body undercut crevice darkening
        float apexUndercutH = 1.0 - smoothstep(-0.12, 0.16, vApexLocalPos.y);
        float apexUndercutF = 1.0 - smoothstep(-0.45, 0.28, apexObjN.y);
        float apexUndercutAO = 1.0 - apexUndercutH * (0.14 + 0.24 * apexUndercutF);
        diffuseColor.rgb *= apexUndercutAO;`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor - apexFlkSparkle * 0.055, 0.06, 1.0);`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        if (apexFlkAA1 > 0.005) {
          vec3 apexFlkPertObj =
            vec3(0.0, apexFlkTilt.y, apexFlkTilt.x) * apexTriW.x +
            vec3(apexFlkTilt.x, 0.0, apexFlkTilt.y) * apexTriW.y +
            vec3(apexFlkTilt.x, apexFlkTilt.y, 0.0) * apexTriW.z;
          vec3 apexFlkPertView = apexFlkPertObj.x * vApexAxisX + apexFlkPertObj.y * vApexAxisY + apexFlkPertObj.z * vApexAxisZ;
          normal = normalize(normal + apexFlkPertView * (0.022 * faceDirection));
        }`,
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
          material.clearcoatRoughness = min(1.0, sqrt(material.clearcoatRoughness * material.clearcoatRoughness + cAA * cAA));
        #endif`,
      )
      .replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>
        reflectedLight.directSpecular = reflectedLight.directSpecular / (1.0 + reflectedLight.directSpecular * 0.20);
        #ifdef USE_CLEARCOAT
          clearcoatSpecularDirect = clearcoatSpecularDirect / (1.0 + clearcoatSpecularDirect * 0.20);
          float ccIblPeak = max(clearcoatSpecularIndirect.r, max(clearcoatSpecularIndirect.g, clearcoatSpecularIndirect.b));
          clearcoatSpecularIndirect *= mix(0.36, 1.48, smoothstep(0.06, 0.40, ccIblPeak));
        #endif
        reflectedLight.indirectDiffuse *= (0.72 * apexUndercutAO);
        reflectedLight.indirectSpecular *= mix(0.68, 1.0, apexUndercutAO);`,
      );
    applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: false, cloudStrength: 0.55 });
  };
  return mat;
}

/**
 * Object-space triplanar 2×2 twill 3K carbon weave shader (~42 repeats/m) with
 * fwidth-attenuated normal perturbation, footprint Specular AA + direct specular
 * compression for gloss/obsidian/halo clearcoats, calibrated autoclave satin/bulkhead
 * albedo/roughness, optional inboard brake-rotor thermal bounce, and world shadows.
 */
function applyTriplanarCarbonShader(mat, tag = "carbon", brakeThermal = null, rearBounce = null) {
  if (!mat) return mat;
  const hasThermal = !!brakeThermal;
  const hasRearBounce = !!rearBounce;
  mat.customProgramCacheKey = () =>
    "apex_carbon_triplanar_2026_v4_" + tag + (hasThermal ? "_ww" : "") + (hasRearBounce ? "_rb" : "") + "_atmo";
  const isSatin = tag === "satin";
  const isBulkhead = tag === "bulkhead";
  const isHalo = tag === "halo";
  const isCockpit = tag === "cockpit";
  const isGloss = tag === "gloss";
  const isObsidian = tag === "obsidian";
  const isGlossy = isGloss || isObsidian || isHalo || isCockpit;
  const weaveFreq = isCockpit ? "52.0" : isHalo ? "38.0" : "42.0";
  mat.onBeforeCompile = (shader) => {
    if (hasThermal) {
      shader.uniforms.uBrakeHeat = brakeThermal.heatUniform;
      shader.uniforms.uSideSign = { value: brakeThermal.sideSign };
    }
    if (hasRearBounce) {
      shader.uniforms.uRearBounce = rearBounce;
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
        ${hasThermal ? "uniform float uBrakeHeat;\nuniform float uSideSign;" : ""}
        ${hasRearBounce ? "uniform float uRearBounce;" : ""}
        varying vec3 vCarbonPos;
        varying vec3 vCarbonObjN;
        varying vec3 vCarbonAxisX;
        varying vec3 vCarbonAxisY;
        varying vec3 vCarbonAxisZ;
        vec4 apexSampleCarbonTri(sampler2D tex, vec3 p, vec3 w, float scale) {
          return texture2D(tex, p.zy * scale) * w.x
               + texture2D(tex, p.xz * scale) * w.y
               + texture2D(tex, p.xy * scale) * w.z;
        }`,
      )
      .replace(
        "#include <map_fragment>",
        `vec3 cObjN = normalize(vCarbonObjN);
        vec3 cTriW = pow(abs(cObjN), vec3(6.0));
        cTriW /= max(cTriW.x + cTriW.y + cTriW.z, 1e-5);
        const float cWeaveScale = ${weaveFreq};
        float cFootprint = max(max(fwidth(vCarbonPos.x), fwidth(vCarbonPos.y)), fwidth(vCarbonPos.z)) * cWeaveScale;
        float cWeaveAA = 1.0 - smoothstep(0.32, 1.35, cFootprint);
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = apexSampleCarbonTri(map, vCarbonPos, cTriW, cWeaveScale);
          ${
            isSatin
              ? `sampledDiffuseColor.rgb = vec3(0.014, 0.016, 0.020) + sampledDiffuseColor.rgb * 0.58;
                 float cCowlLift = smoothstep(0.28, 0.38, vCarbonPos.y) * smoothstep(0.50, 0.72, vCarbonPos.z);
                 sampledDiffuseColor.rgb *= 1.0 + 0.32 * cCowlLift;`
              : isGloss || isObsidian
                ? "sampledDiffuseColor.rgb = vec3(0.016, 0.018, 0.022) + sampledDiffuseColor.rgb * 0.52;"
                : isBulkhead
                  ? "sampledDiffuseColor.rgb = vec3(0.08) + sampledDiffuseColor.rgb * 1.35;"
                  : isHalo
                    ? `float cHaloGrazing = pow(1.0 - clamp(abs(dot(normalize(vNormal), normalize(vViewPosition))), 0.0, 1.0), 2.3);
                       sampledDiffuseColor.rgb = vec3(0.032, 0.035, 0.042) + sampledDiffuseColor.rgb * (2.15 + 0.55 * cHaloGrazing);`
                    : isCockpit
                      ? "sampledDiffuseColor.rgb = vec3(0.018, 0.020, 0.025) + sampledDiffuseColor.rgb * 0.92;"
                      : ""
          }
          diffuseColor *= sampledDiffuseColor;
        #endif`,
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
              roughnessFactor = mix(0.68, mix(0.62, 0.76, bhT), 0.35 + 0.65 * cWeaveAA);
            #else
              roughnessFactor = 0.68;
            #endif`
            : isHalo
              ? `float roughnessFactor = roughness;
              #ifdef USE_ROUGHNESSMAP
                vec4 texelRoughness = apexSampleCarbonTri(roughnessMap, vCarbonPos, cTriW, cWeaveScale);
                float haloT = clamp((texelRoughness.g - 0.21) / 0.41, 0.0, 1.0);
                roughnessFactor = mix(0.42, mix(0.28, 0.56, haloT), 0.35 + 0.65 * cWeaveAA);
              #else
                roughnessFactor = 0.42;
              #endif`
              : isCockpit
                ? `float roughnessFactor = roughness;
                #ifdef USE_ROUGHNESSMAP
                  vec4 texelRoughness = apexSampleCarbonTri(roughnessMap, vCarbonPos, cTriW, cWeaveScale);
                  float ckT = clamp((texelRoughness.g - 0.21) / 0.41, 0.0, 1.0);
                  roughnessFactor = mix(0.35, mix(0.26, 0.44, ckT), 0.35 + 0.65 * cWeaveAA);
                #else
                  roughnessFactor = 0.35;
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
      );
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
          #ifdef USE_CLEARCOAT
            material.clearcoatRoughness = min(1.0, sqrt(material.clearcoatRoughness * material.clearcoatRoughness + cAA * cAA));
          #endif`,
        )
        .replace(
          "#include <lights_fragment_end>",
          `#include <lights_fragment_end>
          reflectedLight.directSpecular = reflectedLight.directSpecular / (1.0 + reflectedLight.directSpecular * 0.20);
          #ifdef USE_CLEARCOAT
            clearcoatSpecularDirect = clearcoatSpecularDirect / (1.0 + clearcoatSpecularDirect * 0.20);
          #endif`,
        );
    }
    if (hasThermal) {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        float wwH = clamp((uBrakeHeat - 0.12) / 0.88, 0.0, 1.0);
        if (wwH > 0.001) {
          float wwR = length(vCarbonPos.yz);
          float wwProx = 1.0 - smoothstep(0.05, 0.21, wwR);
          vec3 wwN = normalize(vCarbonObjN);
          float wwOut = clamp(uSideSign * wwN.x, 0.0, 1.0);
          float wwRear = clamp(-wwN.z, 0.0, 1.0);
          float wwMask = wwProx * (0.28 + 0.52 * wwOut + 0.35 * wwRear);
          vec3 wwGlow = mix(vec3(1.0, 0.08, 0.005), vec3(1.0, 0.26, 0.018), wwH);
          totalEmissiveRadiance += wwGlow * (pow(wwH, 1.3) * 2.6 * wwMask);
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
          float dmgAmt = smoothstep(0.03, 0.80, vStrain);
          vec2 dmgCoord = vDmgPos.xz * 26.0 + vec2(vDmgPos.y * 34.0, -vDmgPos.y * 19.0);
          float dmgGrain = apexDmgNoise(dmgCoord * 1.8) * 0.65 + apexDmgNoise(dmgCoord * 5.2) * 0.35;
          float warp = apexDmgNoise(vDmgPos.zy * 5.0) * 1.8;
          vec2 dmgScrapeUv = vec2((vDmgPos.x + vDmgPos.y * 1.35 + warp) * 34.0, vDmgPos.z * 5.2 + warp * 0.7);
          float rawStreak = apexDmgNoise(dmgScrapeUv) * 0.65 + apexDmgNoise(dmgScrapeUv * vec2(2.3, 1.4)) * 0.35;
          float dmgStreak = smoothstep(0.56, 0.82, dmgGrain) * smoothstep(0.78, 0.96, rawStreak);
          float dmgWeave = 0.5 + 0.5 * sin(vDmgPos.x * 260.0 + vDmgPos.z * 260.0) * sin(vDmgPos.z * 260.0 - vDmgPos.y * 260.0);
          float dmgWeaveAA = 1.0 - smoothstep(0.35, 1.35, length(fwidth(vDmgPos)) * 42.0);
          float dmgField = dmgAmt * (0.62 + 0.78 * dmgGrain);
          float dmgStreakMask = dmgStreak * smoothstep(0.05, 0.40, dmgAmt);
          ${dmgAlphamapBody}
        }`,
      )
      .replace(
        "#include <metalnessmap_fragment>",
        `#include <metalnessmap_fragment>
        if (vStrain > 0.001) {
          float dmgR = smoothstep(0.03, 0.80, vStrain);
          roughnessFactor = mix(roughnessFactor, 0.88, dmgR * 0.82);
          metalnessFactor *= (1.0 - dmgR * 0.65);
        }`,
      )
      .replace(
        "#include <lights_physical_fragment>",
        `#include <lights_physical_fragment>
        if (vStrain > 0.001) {
          float dmgC = smoothstep(0.03, 0.80, vStrain);
          #ifdef USE_CLEARCOAT
            material.clearcoat *= (1.0 - dmgC * 0.88);
            material.clearcoatRoughness = mix(material.clearcoatRoughness, 0.92, dmgC * 0.85);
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
        float lTubY = smoothstep(0.13, 0.39, vLiningPos.y);
        float lFootZ = 1.0 - smoothstep(0.36, 0.82, vLiningPos.z);
        float lCockpitAO = mix(0.46, 1.0, lTubY) * mix(0.64, 1.0, lFootZ);
        #ifdef USE_MAP
          vec4 lDiffuse = apexSampleLiningTri(map, vLiningPos, lTriW, lScale);
          diffuseColor *= lDiffuse;
        #endif
        diffuseColor.rgb *= mix(0.66, 1.0, lCockpitAO);`,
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
        reflectedLight.indirectSpecular *= lCockpitAO;`,
      );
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
    const cx = (posArr[i0 * 3] + posArr[i1 * 3] + posArr[i2 * 3]) / 3;
    const cy = (posArr[i0 * 3 + 1] + posArr[i1 * 3 + 1] + posArr[i2 * 3 + 1]) / 3;
    const cz = (posArr[i0 * 3 + 2] + posArr[i1 * 3 + 2] + posArr[i2 * 3 + 2]) / 3;
    if (pred(cx, cy, cz)) extTris.push(i0, i1, i2);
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

export function buildCar(colorHex = SCARLET, opacity = 1, withWheels = false, deformable = false, heroAssets = null) {
  const group = new THREE.Group();
  const translucent = opacity < 1;
  const useHeroBody = hasValidHeroMesh(heroAssets?.ar01Body);
  const useHeroHelmet = !translucent && hasValidHeroMesh(heroAssets?.f1Helmet);
  const useHeroWheel = !translucent && hasValidHeroMesh(heroAssets?.f1Wheel);

  // --- Procedural PBR Material Palette --------------------------------------
  const carbonTex = translucent ? {} : getCarbonTextures();
  const liveryTex = translucent ? {} : getLiveryTextures(colorHex);
  const grilleTex = translucent ? {} : getRadiatorMeshTextures();
  const nomexTex = translucent ? {} : getNomexTextures();
  const cockpitTex = translucent ? {} : getCockpitConsoleTextures();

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

  // Solid metallic clearcoat paint (GT7 liquid ruby-crimson: metallic-tinted ruby basecoat +
  // near-zero white dielectric bounce underneath razor-mirror 0.015 clearcoat)
  const paintSolid = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
    ? applyAutomotivePaintShader(new THREE.MeshPhysicalMaterial({
        color: colorHex === SCARLET ? 0xa4060b : colorHex,
        metalness: 0.24,
        roughness: 0.16,
        specularIntensity: 0.06,
        clearcoat: 1.0,
        clearcoatRoughness: 0.015,
        envMapIntensity: 1.05,
      }))
    : stdMat(colorHex, { metalness: 0.48, roughness: 0.26 });
  paintSolid.userData.dryCcRough = 0.015;
  paintSolid.userData.wetCcRough = 0.010;

  // Satin-gloss carbon-black livery contrast panels (sidepod undercut, nose spine, shark fin)
  const obsidianMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
    ? applyTriplanarCarbonShader(new THREE.MeshPhysicalMaterial({
        color: 0x3c424c,
        map: carbonTex.map ?? null,
        normalMap: carbonTex.normalMap ?? null,
        normalScale: new THREE.Vector2(0.28, 0.28),
        roughnessMap: carbonTex.roughnessMap ?? null,
        metalness: 0.16,
        roughness: 0.78,
        clearcoat: 0.62,
        clearcoatRoughness: 0.09,
        envMapIntensity: 0.74,
      }), "obsidian")
    : stdMat(0x11151d, { metalness: 0.25, roughness: 0.40 });
  obsidianMat.userData.dryCcRough = 0.09;
  obsidianMat.userData.wetCcRough = 0.04;

  // Signature APEX Electric Cyan anodized metallic aero pinstripe accent
  const cyanAccentMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
    ? new THREE.MeshPhysicalMaterial({
        color: 0x14c9bc,
        metalness: 0.58,
        roughness: 0.18,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
        emissive: new THREE.Color(0x14c9bc),
        emissiveIntensity: 0.0,
        envMapIntensity: 1.45,
      })
    : stdMat(0x14c9bc, { metalness: 0.58, roughness: 0.22 });
  cyanAccentMat.userData.dryCcRough = 0.05;
  cyanAccentMat.userData.wetCcRough = 0.02;

  // Shared car-instance uniform for subtle crimson taillight bounce on rear diffuser strakes & crash structure
  const rearTaillightBounce = { value: 0 };

  // Gloss clearcoated 2×2 twill woven carbon fiber (Halo, wings, endplates, mirrors, tub)
  const carbonGloss = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
    ? applyTriplanarCarbonShader(new THREE.MeshPhysicalMaterial({
        color: 0x424852,
        map: carbonTex.map ?? null,
        normalMap: carbonTex.normalMap ?? null,
        normalScale: new THREE.Vector2(0.28, 0.28),
        roughnessMap: carbonTex.roughnessMap ?? null,
        metalness: 0.18,
        roughness: 0.62,
        clearcoat: 0.58,
        clearcoatRoughness: 0.10,
        envMapIntensity: 0.72,
      }), "gloss", null, rearTaillightBounce)
    : stdMat(CARBON_DARK, { metalness: 0.30, roughness: 0.42 });
  carbonGloss.userData.dryCcRough = 0.10;
  carbonGloss.userData.wetCcRough = 0.045;

  // Rich fine 3K autoclave dry-satin woven carbon for the FIA Halo bow & cockpit trim
  const haloCarbonMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
    ? applyTriplanarCarbonShader(new THREE.MeshPhysicalMaterial({
        color: 0xc2cad6,
        map: carbonTex.map ?? null,
        normalMap: carbonTex.normalMap ?? null,
        normalScale: new THREE.Vector2(0.48, 0.48),
        roughnessMap: carbonTex.roughnessMap ?? null,
        metalness: 0.26,
        roughness: 0.56,
        clearcoat: 0.62,
        clearcoatRoughness: 0.16,
        envMapIntensity: 1.05,
      }), "halo")
    : stdMat(CARBON_DARK, { metalness: 0.26, roughness: 0.44 });
  haloCarbonMat.userData.dryCcRough = 0.16;
  haloCarbonMat.userData.wetCcRough = 0.065;

  // Dedicated rich dark autoclave fine-pitch 3K twill carbon for cockpit interior trim (matches wheel!)
  const cockpitCarbonTrimMat = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
    ? applyTriplanarCarbonShader(new THREE.MeshPhysicalMaterial({
        color: 0x424a56,
        map: carbonTex.map ?? null,
        normalMap: carbonTex.normalMap ?? null,
        normalScale: new THREE.Vector2(0.46, 0.46),
        roughnessMap: carbonTex.roughnessMap ?? null,
        metalness: 0.20,
        roughness: 0.48,
        clearcoat: 0.60,
        clearcoatRoughness: 0.14,
        envMapIntensity: 0.88,
      }), "cockpit")
    : stdMat(CARBON_DARK, { metalness: 0.20, roughness: 0.44 });
  cockpitCarbonTrimMat.userData.dryCcRough = 0.14;
  cockpitCarbonTrimMat.userData.wetCcRough = 0.06;

  // Dark autoclave structural woven carbon (wishbones, diffuser, Venturi floor, cockpit cowl)
  const carbonSatin = translucent
    ? stdMat(CARBON_DARK, { metalness: 0.25, roughness: 0.48 })
    : applyTriplanarCarbonShader(stdMat(0x383e48, {
        map: carbonTex.map ?? null,
        normalMap: carbonTex.normalMap ?? null,
        normalScale: new THREE.Vector2(0.42, 0.42),
        roughnessMap: carbonTex.roughnessMap ?? null,
        metalness: 0.12,
        roughness: 1.0,
        envMapIntensity: 0.38,
      }), "satin", null, rearTaillightBounce);

  // Deep charcoal survival-cell matte carbon for recessed cockpit monocoque bulkhead
  const bulkheadMat = translucent
    ? stdMat(0x101319, { metalness: 0.10, roughness: 0.72 })
    : applyTriplanarCarbonShader(stdMat(0x343a44, {
        map: carbonTex.map ?? null,
        normalMap: carbonTex.normalMap ?? null,
        normalScale: new THREE.Vector2(0.28, 0.28),
        roughnessMap: carbonTex.roughnessMap ?? null,
        metalness: 0.08,
        roughness: 1.0,
        envMapIntensity: 0.30,
      }), "bulkhead");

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

  const painted = [paintLivery, nosePaint, sidePaint, sillPaint, paintSolid, flapPaint, obsidianMat, cyanAccentMat];
  if (!translucent && typeof document !== "undefined") {
    const beads = paintBeads();
    for (const layer of painted) {
      if (layer.isMeshPhysicalMaterial) {
        layer.clearcoatNormalMap = beads;
        layer.clearcoatNormalScale.setScalar(0);
        if (layer !== paintSolid && layer !== cyanAccentMat && layer !== obsidianMat) layer.envMapIntensity = 1.15;
      }
    }
    for (const cg of [carbonGloss, haloCarbonMat]) {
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
  const heatBlueMat = stdMat(0x77788b, {
    metalness: 0.92,
    roughness: 0.22,
    envMapIntensity: 1.4,
  });
  const anodizedGoldMat = translucent ? titaniumMat : stdMat(0xd4a428, { metalness: 0.88, roughness: 0.22, envMapIntensity: 1.4 });
  const anodizedRedMat = translucent ? titaniumMat : stdMat(0xdc1d18, { metalness: 0.72, roughness: 0.24, envMapIntensity: 1.35 });
  const anodizedBlueMat = translucent ? titaniumMat : stdMat(0x1e6ce0, { metalness: 0.78, roughness: 0.22, envMapIntensity: 1.38 });
  const exhaustInnerMat = stdMat(0x0c0706, {
    metalness: 0.35,
    roughness: 0.72,
    emissive: new THREE.Color(0xff420c),
    emissiveIntensity: 0.05,
  });

  const radiatorMat = stdMat(0xffffff, {
    map: grilleTex.map ?? null,
    color: translucent ? 0x10141c : 0xd0d8e4,
    metalness: 0.55,
    roughness: 0.65,
  });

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
  const lining = translucent
    ? stdMat(0x14161c, { roughness: 0.90, metalness: 0 })
    : applyCockpitLiningShader(stdMat(nomexTex.liningMap ? 0xffffff : 0x2c3038, {
        map: nomexTex.liningMap ?? null,
        roughness: 0.90,
        metalness: 0.0,
        normalMap: nomexTex.liningNormalMap ?? nomexTex.normalMap ?? null,
        normalScale: new THREE.Vector2(0.34, 0.34),
        roughnessMap: nomexTex.roughnessMap ?? null,
        envMapIntensity: 0.22,
      }));
  const tcamMat = stdMat(translucent ? colorHex : 0xf2cf1d, { metalness: 0.16, roughness: 0.24 });

  // =========================================================================
  // 1. HERO BLENDER 5.3 2025 F1/SF BODYWORK (OR PROCEDURAL FALLBACK IN NODE)
  // =========================================================================
  let pillar = null;
  const mirrorFaces = [];
  const mirrorGlass = translucent ? titaniumMat : stdMat(0x536270, { metalness: 0.92, roughness: 0.06, envMapIntensity: 1.5 });
  const aeroMaterials = {
    scarlet: paintSolid, carbon: carbonGloss, ceramic: accentMat,
    titanium: titaniumMat, brake: brakeLightMat, rain: rainStrobeMat,
  };
  const DRS_HINGE_Y = 0.895;
  const DRS_HINGE_Z = -2.105;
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
          drsFlapParts.push({ geo: split.flap, mat: aeroMaterials[key], key });
        }
      }
      add(geo, aeroMaterials[key]).name = "AR-01 / " + key;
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
      // Replace coarse 11-point faceted FIA_Halo_Bow & 5-point crest with silky Catmull-Rom aero hoop below
      if (!isHaloPost && srcMatName === "carbon") {
        geo = stripTrianglesInRegion(geo, (_x, y, z) => y > 0.55 && z > -0.25 && z < 0.78);
      } else if (srcMatName === "scarlet") {
        geo = stripTrianglesInRegion(geo, (_x, y, z) => y > 0.68 && z > 0.30 && z < 0.78);
      } else if (srcMatName === "cyan") {
        // Re-color dorsal shark-fin razor trim behind roll-hoop airbox to autoclave carbon (eliminates stray teal/green wedge!)
        const split = partitionTrianglesInRegion(
          geo,
          (x, y, z) => Math.abs(x) < 0.06 && y > 0.34 && z < -0.45 && z > -1.92,
        );
        geo = split.kept;
        if (split.extracted) add(computeCreaseSplitNormals(split.extracted, 38), carbonGloss);
      } else if (srcMatName === "obsidian") {
        // Flow scarlet engine-cover bodywork cleanly through the dorsal shark fin behind roll-hoop airbox
        const split = partitionTrianglesInRegion(
          geo,
          (x, y, z) => Math.abs(x) < 0.05 && y > 0.20 && y < 0.82 && z < -0.50 && z > -1.88,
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
      const mat = isHaloPost ? haloCarbonMat : (heroMatMap[srcMatName] || carbonGloss);
      const m = add(geo, mat);
      if (isHaloPost) {
        m.name = "AR-01 / halo post";
        pillar = m;
      }
    });

    // Silky 64-segment Catmull-Rom FIA Halo aero hoop with constant-curvature front brow
    // (eliminates center V-pinch crease when center pillar is hidden in cockpit view)
    const heroHaloPts = [
      [-0.272, 0.492, -0.38], [-0.332, 0.605, -0.08], [-0.326, 0.692, 0.20],
      [-0.228, 0.748, 0.460], [-0.132, 0.768, 0.588], [-0.062, 0.775, 0.638],
      [0.000, 0.777, 0.652],
      [0.062, 0.775, 0.638], [0.132, 0.768, 0.588], [0.228, 0.748, 0.460],
      [0.326, 0.692, 0.20], [0.332, 0.605, -0.08], [0.272, 0.492, -0.38],
    ];
    const heroHaloRadii = [
      [0.044, 0.028], [0.040, 0.025], [0.038, 0.023],
      [0.0365, 0.0225], [0.037, 0.023], [0.0375, 0.0235],
      [0.0375, 0.0235],
      [0.0375, 0.0235], [0.037, 0.023], [0.0365, 0.0225],
      [0.038, 0.023], [0.040, 0.025], [0.044, 0.028],
    ];
    add(buildSmoothAeroTube(heroHaloPts, heroHaloRadii, translucent ? 28 : 64, translucent ? 12 : 24, true), haloCarbonMat);
    add(
      buildSmoothAeroTube(
        [
          [-0.24, 0.745, 0.43], [-0.132, 0.781, 0.592], [-0.062, 0.790, 0.642],
          [0.0, 0.793, 0.656],
          [0.062, 0.790, 0.642], [0.132, 0.781, 0.592], [0.24, 0.745, 0.43],
        ],
        [0.015, 0.008],
        translucent ? 16 : 36,
        translucent ? 8 : 14,
        true,
      ),
      paintSolid,
    );

    // Ensure pillar always exists even if GLB node naming shifts
    if (!pillar) {
      pillar = new THREE.Group();
      pillar.name = "AR-01 / halo post";
      group.add(pillar);
    }
    // Attach Blender-baked 2025 F1 rolled-tip DRS rear wing (splits upper DRS flap cleanly for articulation)
    mountRearAero();
    // Inner glowing exhaust throat sleeves inside twin titanium pipes
    for (const s of [-1, 1]) {
      const throat = new THREE.CylinderGeometry(0.026, 0.041, 0.089, 24, 1, true).rotateX(Math.PI / 2);
      exhaustInnerMat.side = THREE.BackSide;
      add(throat, exhaustInnerMat, s * 0.092, 0.215, -2.091);
      add(new THREE.CircleGeometry(0.028, 24).rotateY(Math.PI), lining, s * 0.092, 0.215, -2.045);
    }
    // Live rearview mirror lenses + twin vertical autoclave-carbon shroud stay struts (eliminates floating shrouds)
    for (const s of [-1, 1]) {
      // Twin swept vertical vortex-generator stays bridging Aero_Mirror_Shell up into Aero_Mirror_Shroud
      const innerStay = buildExtrudedAero(
        [[0.662, 0.462], [0.704, 0.462], [0.714, 0.501], [0.672, 0.501]],
        0.011, 0.002, 2,
      ).rotateY(-Math.PI / 2);
      add(innerStay, obsidianMat, s * 0.472, 0, 0);
      const outerStay = buildExtrudedAero(
        [[0.654, 0.462], [0.696, 0.462], [0.704, 0.501], [0.662, 0.501]],
        0.011, 0.002, 2,
      ).rotateY(-Math.PI / 2);
      add(outerStay, obsidianMat, s * 0.608, 0, 0);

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
      for (let i = 0; i < uv.count; i++) {
        mirrorLocal[i * 2] = lensPos.getX(i) / 0.091;
        mirrorLocal[i * 2 + 1] = lensPos.getY(i) / 0.036;
        // Natural outward toe-out stereo UV framing with subtle central overlap (~5%)
        uv.setXY(i, 0.5 + 0.242 * s - uv.getX(i) * 2.78, 0.50 + uv.getY(i) * 12.6);
      }
      lens.setAttribute("aMirrorUv", new THREE.BufferAttribute(mirrorLocal, 2));
      add(lens.clone().scale(1.10, 1.12, 1), carbonSatin, s * 0.54, 0.447, 0.624);
      const face = add(lens.translate(0, 0, -0.003), mirrorGlass, s * 0.54, 0.447, 0.624);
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

      // Cylindrical autoclave-carbon steering-column bulkhead boot aligned to colShaft axis (pitch 0.78 rad)
      const colBoot = new THREE.CylinderGeometry(0.027, 0.044, 0.072, 20);
      add(colBoot, bulkheadMat, 0, 0.232, 0.628, Math.PI / 2 + 0.78, 0, 0);

      // Machined titanium billet steering-column clamp ring, bulkhead flange & 4 hex socket bolts
      add(new THREE.TorusGeometry(0.030, 0.0048, 10, 24), titaniumMat, 0, 0.252, 0.608, 0.78, 0, 0);
      add(new THREE.TorusGeometry(0.045, 0.0038, 8, 24), titaniumMat, 0, 0.222, 0.640, 0.78, 0, 0);
      for (const sx of [-0.054, 0.054]) {
        for (const sy of [0.198, 0.264]) {
          add(
            new THREE.CylinderGeometry(0.0042, 0.0042, 0.006, 6).rotateX(Math.PI / 2),
            titaniumMat,
            sx, sy, 0.641,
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
  // 6. CURVED TEARDROP TITANIUM-CARBON HALO & AERODYNAMIC WING MIRRORS
  // =========================================================================
  const haloCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.275, 0.475, -0.36),
    new THREE.Vector3(-0.345, 0.726, 0.16),
    new THREE.Vector3(-0.215, 0.806, 0.62),
    new THREE.Vector3(0.000, 0.838, 0.80),
    new THREE.Vector3(0.215, 0.806, 0.62),
    new THREE.Vector3(0.345, 0.726, 0.16),
    new THREE.Vector3(0.275, 0.475, -0.36),
  ]);
  add(new THREE.TubeGeometry(haloCurve, translucent ? 22 : 36, 0.029, 10, false), haloCarbonMat);

  // Central front aerodynamic teardrop Halo pillar (only scale X around x=0 so Y/Z stay locked to Halo apex!)
  const pillarCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.838, 0.80),
    new THREE.Vector3(0, 0.585, 0.885),
    new THREE.Vector3(0, 0.345, 0.94),
  ]);
  const pillarGeo = new THREE.TubeGeometry(pillarCurve, 12, 0.024, 8, false);
  pillarGeo.scale(0.65, 1.0, 1.0);
  pillar = add(pillarGeo, haloCarbonMat);
  pillar.name = "AR-01 / halo post";

  // Subtle ceramic Halo crest aero trim
  const haloAccent = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.18, 0.831, 0.64),
    new THREE.Vector3(0.00, 0.865, 0.805),
    new THREE.Vector3(0.18, 0.831, 0.64),
  ]);
  add(new THREE.TubeGeometry(haloAccent, 20, .005, 8, false), flash);

  // Both mirror lenses use complementary fields of one rear camera.
  // At the apex, the left lens shows the driver's left (car space +X).
  for (const s of [-1, 1]) {
    const stay = new THREE.CatmullRomCurve3([
      new THREE.Vector3(s * .291, .32, .54),
      new THREE.Vector3(s * .447, .358, .672),
      new THREE.Vector3(s * .54, .423, .68),
    ]);
    add(new THREE.TubeGeometry(stay, 10, .010, 8), carbonGloss);
    const vane = new THREE.CatmullRomCurve3([
      new THREE.Vector3(s * .49, .245, .49),
      new THREE.Vector3(s * .54, .422, .67),
    ]);
    add(new THREE.TubeGeometry(vane, 8, .006, 6), carbonSatin);
    const shell = buildLoftedSurface([
      { z:.115, cy:0, rx:.022, ryTop:.017, ryBot:.015 },
      { z:.080, cy:0, rx:.077, ryTop:.036, ryBot:.033, nTop:2.4, nBot:2.8 },
      { z:.044, cy:0, rx:.101, ryTop:.046, ryBot:.043, nTop:3.2, nBot:3.2 },
      { z:.0, cy:0, rx:.103, ryTop:.044, ryBot:.041, nTop:3.4, nBot:3.4 },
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
    for (let i = 0; i < uv.count; i++) {
      mirrorLocal[i * 2] = lensPos.getX(i) / 0.091;
      mirrorLocal[i * 2 + 1] = lensPos.getY(i) / 0.036;
      // Natural outward toe-out stereo UV framing with subtle central overlap (~5%)
      uv.setXY(i, 0.5 + 0.242 * s - uv.getX(i) * 2.78, 0.50 + uv.getY(i) * 12.6);
    }
    lens.setAttribute("aMirrorUv", new THREE.BufferAttribute(mirrorLocal, 2));
    const place = (geo, mat) => add(geo, mat, s*.54, .447, .626, .12, s*.29, 0);
    place(shell, flash);
    place(lens.clone().scale(1.123,1.14,1), carbonSatin);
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

  // 20 machined titanium inboard suspension pickup sockets shared by BOTH hero Blender
  // and procedural bodywork paths — merged cleanly into the rigid titanium batch (0 extra draws).
  for (const hp of hardpoints) {
    for (const [x, y, z] of [hp.uF, hp.uR, hp.lF, hp.lR, hp.pr]) {
      const socket = new THREE.CylinderGeometry(0.017, 0.026, 0.125, 8);
      socket.rotateZ(-hp.side * Math.PI / 2);
      add(socket, titaniumMat, x - hp.side * 0.056, y, z);
    }
  }

  // Live Rearview Mirror Renderer (shared by Blender Hero & procedural fallback)
  let rearView = null, rearTarget = null, mirrorFeed = null;
  let nextMirror = 0, previousTime = 0, cadence = .016, lastEnvironment;
  const mirrorWetUniform = { value: 0 };
  const rearAim = new THREE.Vector3();
  const savedSkyPos = new THREE.Vector3();
  const lastMirrorPosition = new THREE.Vector3();
  const lastMirrorRotation = new THREE.Quaternion();
  const _hiddenMirrorChildren = [];
  const mirrorBroken = [false, false]; // [0] = right (-X), [1] = left (+X)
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
  };
  group.userData.restoreContext = () => {
    if (mirrorFaces.length) {
      for (const face of mirrorFaces) face.material = mirrorGlass;
    }
    rearTarget?.dispose();
    mirrorFeed?.dispose();
    rearTarget = null;
    rearView = null;
    mirrorFeed = null;
    lastEnvironment = undefined;
    nextMirror = 0;
  };
  function renderMirrors(renderer, scene, now, cockpit) {
    if (mirrorBroken[0] && mirrorBroken[1]) return;
    const live = cockpit && renderer && scene && renderer.domElement.width >= 820 &&
      renderer.domElement.width >= renderer.domElement.height * 1.16;
    if (!live) {
      for (let i = 0; i < mirrorFaces.length; i++) {
        if (mirrorFaces[i].material !== mirrorGlass) mirrorFaces[i].material = mirrorGlass;
      }
      return;
    }
    if (!rearView) {
      const useHalfFloat = !!(renderer.capabilities?.isWebGL2 &&
        (renderer.extensions?.has?.("EXT_color_buffer_half_float") ||
         renderer.extensions?.has?.("EXT_color_buffer_float")));
      rearTarget = new THREE.WebGLRenderTarget(896, 192, {
        type: useHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
        colorSpace: THREE.LinearSRGBColorSpace,
        depthBuffer: true,
        stencilBuffer: false,
      });
      rearView = new THREE.PerspectiveCamera(31, 896 / 192, 0.15, 2400);
      mirrorFeed = new THREE.MeshBasicMaterial({ color: 0xb2b8c0, map: rearTarget.texture });
      mirrorFeed.customProgramCacheKey = () => "apex_mirror_feed_2026_v2";
      mirrorFeed.onBeforeCompile = (shader) => {
        shader.uniforms.uMirrorWet = mirrorWetUniform;
        shader.vertexShader =
          "attribute vec2 aMirrorUv;\nvarying vec2 vMirrorLocal;\n" +
          shader.vertexShader.replace(
            "#include <begin_vertex>",
            "#include <begin_vertex>\nvMirrorLocal = aMirrorUv;",
          );
        shader.fragmentShader =
          "uniform float uMirrorWet;\nvarying vec2 vMirrorLocal;\n" +
          shader.fragmentShader.replace(
            "#include <map_fragment>",
            `#ifdef USE_MAP
              // Subtle automotive convex wide-angle outward stereo warp toward outer blind-spot edge
              float mSide = vMapUv.x >= 0.5 ? 1.0 : -1.0;
              float mOuter = clamp(-mSide * vMirrorLocal.x, 0.0, 1.0);
              vec2 mUv = vec2(
                clamp(vMapUv.x + mSide * (mOuter * mOuter * 0.022), 0.002, 0.998),
                clamp(vMapUv.y + vMirrorLocal.y * (mOuter * 0.014), 0.002, 0.998)
              );
              float mRing = 0.0;
              if (uMirrorWet > 0.35) {
                float wAmt = smoothstep(0.35, 0.90, uMirrorWet);
                vec2 dg = vMirrorLocal * vec2(7.5, 3.2);
                vec2 cell = floor(dg);
                vec2 f = fract(dg) - 0.5;
                float h = fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);
                if (h > 0.48) {
                  vec2 j = (vec2(fract(h * 19.3), fract(h * 43.7)) - 0.5) * 0.32;
                  vec2 d = f - j;
                  float rad = 0.11 + fract(h * 71.3) * 0.11;
                  float dist = length(d);
                  if (dist < rad) {
                    float dome = smoothstep(rad, rad * 0.2, dist);
                    mUv = clamp(mUv - d * (0.032 * dome * wAmt), vec2(0.002), vec2(0.998));
                    mRing = smoothstep(rad * 0.72, rad, dist) * 0.18 * wAmt;
                  }
                }
              }
              vec4 sampledDiffuseColor = texture2D(map, mUv);
              if (mRing > 0.0) sampledDiffuseColor.rgb *= 1.0 - mRing;
              float mR2 = dot(vMirrorLocal, vMirrorLocal);
              float mVig = 1.0 - smoothstep(0.45, 1.35, mR2) * 0.34;
              // Crisp anti-glare sapphire automotive mirror tint & subtle inner bevel shading
              sampledDiffuseColor.rgb *= vec3(0.96, 0.99, 1.03) * mVig;
              diffuseColor *= sampledDiffuseColor;
            #endif`,
          );
      };
    }
    const delta = now - previousTime;
    previousTime = now;
    if (delta > 0 && delta < .12) cadence += .08 * (delta - cadence);
    let entering = false;
    for (let i = 0; i < mirrorFaces.length; i++) {
      if (!mirrorBroken[i] && mirrorFaces[i].material !== mirrorFeed) {
        entering = true;
        break;
      }
    }
    const seek = delta < 0 || (delta === 0 &&
      (!lastMirrorPosition.equals(group.position) || !lastMirrorRotation.equals(group.quaternion)));
    if (!entering && !seek && scene.environment === lastEnvironment && now < nextMirror) return;
    if (entering) {
      for (let i = 0; i < mirrorFaces.length; i++) {
        if (!mirrorBroken[i]) mirrorFaces[i].material = mirrorFeed;
      }
    }
    lastMirrorPosition.copy(group.position);
    lastMirrorRotation.copy(group.quaternion);
    lastEnvironment = scene.environment;
    nextMirror = now + (cadence > 0.025 ? 0.25 : cadence <= 0.019 ? 1 / 24 : 1 / 12);
    rearView.position.set(0, 0.62, -2.36).applyQuaternion(group.quaternion).add(group.position);
    rearAim.set(0, 0.55, -18).applyQuaternion(group.quaternion).add(group.position);
    rearView.lookAt(rearAim);
    const old = renderer.getRenderTarget();
    const auto = renderer.shadowMap.autoUpdate;
    const pending = renderer.shadowMap.needsUpdate;
    const prevToneMapping = renderer.toneMapping;
    const prevAutoClear = renderer.autoClear;
    _hiddenMirrorChildren.length = 0;
    const sky = scene.userData?.apexSky || null;
    const prevMirrorPass = scene.userData?.apexMirrorPass;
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
      if (sky) sky.position.copy(rearView.position);
      if (scene.userData) scene.userData.apexMirrorPass = true;
      if ("toneMapping" in renderer) renderer.toneMapping = THREE.NoToneMapping;
      renderer.autoClear = true;
      renderer.shadowMap.autoUpdate = renderer.shadowMap.needsUpdate = false;
      renderer.setRenderTarget(rearTarget);
      renderer.render(scene, rearView);
    } finally {
      if (scene.userData) scene.userData.apexMirrorPass = prevMirrorPass;
      if (sky) sky.position.copy(savedSkyPos);
      if ("toneMapping" in renderer) renderer.toneMapping = prevToneMapping;
      renderer.autoClear = prevAutoClear;
      renderer.setRenderTarget(old);
      renderer.shadowMap.autoUpdate = auto;
      renderer.shadowMap.needsUpdate = pending;
      if (hasAttachedLights) {
        for (let i = 0; i < _hiddenMirrorChildren.length; i++) _hiddenMirrorChildren[i].visible = true;
      } else {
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
  const drsFlapPivot = new THREE.Group();
  drsFlapPivot.name = "AR-01 / DRS flap";
  drsFlapPivot.position.set(0, DRS_HINGE_Y, DRS_HINGE_Z);
  for (let i = 0; i < drsFlapParts.length; i++) {
    const p = drsFlapParts[i];
    const m = new THREE.Mesh(p.geo, p.mat);
    m.name = "AR-01 / DRS " + p.key;
    drsFlapPivot.add(m);
  }
  group.userData.drsFlap = drsFlapPivot;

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
      "AR-01 / scarlet", "AR-01 / carbon", "AR-01 / ceramic",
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

    // Group active DRS flap inside rear_wing so detaching rear_wing takes the flap with it
    rearWingGroup.add(drsFlapPivot);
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
    if (!translucent) {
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

      // Inboard carbon pushrod rocker bellcranks, twin front heave dampers & brake master-cylinder reservoirs
      for (const s of [-1, 1]) {
        const bellcrank = buildExtrudedAero([
          [s * 0.068, 0.128], [s * 0.142, 0.156], [s * 0.132, 0.118],
        ], 0.010, 0.0015, 1);
        bellcrank.translate(0, 0, 1.489);
        intCarbonGeos.push(bellcrank);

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
      group.add(internalGroup);
    }

    group.userData.detachableParts = detachableParts;
    group.userData.bodyMeshes = allBodyMeshes;
  } else {
    group.add(drsFlapPivot);
  }

  // =========================================================================
  // DYNAMIC SUB-GROUPS (attached AFTER Crumple bake!)
  // =========================================================================

  // --- A. Curved Tinted Polycarbonate Aero Screen + Conformal Spiderweb Crack Overlay
  let windscreenCrackMesh = null;
  {
    const segU = 18;
    const segV = 5;
    const pos = [];
    const crackPos = [];
    const uv = [];
    const idx = [];
    for (let iv = 0; iv <= segV; iv++) {
      const v = iv / segV; // 0 = cowl base -> 1 = upper lip under Halo
      for (let iu = 0; iu <= segU; iu++) {
        const u = iu / segU; // 0..1 across -X..+X
        const a = (u - 0.5) * Math.PI * 0.92; // -83°..+83° around nose front
        const rX = 0.315 - v * 0.045;
        const rZ = 0.42 + v * 0.11;
        const x = Math.sin(a) * rX;
        const z = 0.26 + Math.cos(a) * rZ;
        const y = 0.412 + v * (0.058 + 0.028 * Math.cos(a));
        pos.push(x, y, z);
        // Nested 0.002 m inside the curved polycarbonate aero screen for zero z-fighting
        crackPos.push(Math.sin(a) * (rX - 0.002), y, 0.26 + Math.cos(a) * (rZ - 0.002));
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
          color: 0x0b2234,
          metalness: 0.12,
          roughness: 0.06,
          clearcoat: 1.0,
          clearcoatRoughness: 0.04,
          transparent: true,
          opacity: 0.19,
          depthWrite: false,
          side: THREE.DoubleSide,
          envMapIntensity: 1.5,
        })
      : new THREE.MeshStandardMaterial({
          color: 0x163854,
          transparent: true,
          opacity: opacity * 0.3,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
    const screenMesh = new THREE.Mesh(screenGeo, screenMat);
    group.add(screenMesh);

    if (!translucent) {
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
  /** Zero-allocation polycarbonate spiderweb crack overlay driver (level 0..1). */
  group.userData.setWindscreenCrack = (level = 0) => {
    if (!windscreenCrackMesh) return;
    const lv = level <= 0 ? 0 : level >= 1 ? 1 : level;
    const show = lv > 0.005;
    windscreenCrackMesh.visible = show;
    windscreenCrackMesh.material.opacity = show ? (0.30 + lv * 0.65) : 0;
  };

  // --- B. Sculpted Driver, HANS Collar & Racing Helmet with Iridescent Visor
  // Automatically hidden when `cameraMode === "cockpit"` so camera never clips!
  const driverGroup = new THREE.Group();
  const helmetRig = new THREE.Group();
  helmetRig.name = "AR-01 / helmet";
  helmetRig.position.set(0,.526,-.144);
  {
    // Race suit shoulders, chest, pelvis & reclined thighs tucked in carbon bucket seat
    const suitMat = stdMat(0x1b202a, {
      roughness: 0.86,
      metalness: 0.04,
      normalMap: nomexTex.normalMap ?? null,
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughnessMap: nomexTex.roughnessMap ?? null,
    });
    const torso = new THREE.Mesh(
      buildLoftedSurface([
        { z: 0.02, cy: 0.236, rx: 0.215, ryTop: 0.066, ryBot: 0.056 },
        { z: -0.15, cy: 0.27, rx: 0.26, ryTop: 0.11, ryBot: 0.09 },
        { z: -0.32, cy: 0.32, rx: 0.21, ryTop: 0.12, ryBot: 0.08 },
      ], 14, true),
      suitMat,
    );
    const pelvis = new THREE.Mesh(
      buildLoftedSurface([
        { z: 0.14, cy: 0.214, rx: 0.172, ryTop: 0.042, ryBot: 0.026, nTop: 2.6, nBot: 2.8 },
        { z: 0.085, cy: 0.220, rx: 0.196, ryTop: 0.046, ryBot: 0.030, nTop: 2.6, nBot: 2.8 },
        { z: 0.00, cy: 0.232, rx: 0.216, ryTop: 0.066, ryBot: 0.048, nTop: 2.6, nBot: 2.8 },
      ], 16, true),
      suitMat,
    );
    pelvis.name = "AR-01 / driver pelvis";
    const kneePadMat = stdMat(0x282d38, {
      roughness: 0.80,
      metalness: 0.05,
      normalMap: cockpitTex.alcantaraNormal ?? nomexTex.normalMap ?? null,
      normalScale: new THREE.Vector2(0.42, 0.42),
    });
    const thighGeos = [];
    const kneePadGeos = [];
    for (const s of [-1, 1]) {
      // Sculpted reclined F1 driver thigh & upper shin tucked cleanly below steering column & clear of floor bottle
      thighGeos.push(
        buildLoftedSurface([
          { z: 0.46, cx: s * 0.082, cy: 0.216, rx: 0.042, ryTop: 0.034, ryBot: 0.020, nTop: 2.2, nBot: 2.4 },
          { z: 0.36, cx: s * 0.088, cy: 0.236, rx: 0.052, ryTop: 0.038, ryBot: 0.030, nTop: 2.2, nBot: 2.4 },
          { z: 0.22, cx: s * 0.088, cy: 0.230, rx: 0.056, ryTop: 0.038, ryBot: 0.032, nTop: 2.3, nBot: 2.5 },
          { z: 0.08, cx: s * 0.088, cy: 0.222, rx: 0.058, ryTop: 0.040, ryBot: 0.030, nTop: 2.4, nBot: 2.6 },
          { z: 0.00, cx: s * 0.086, cy: 0.222, rx: 0.058, ryTop: 0.040, ryBot: 0.030, nTop: 2.4, nBot: 2.6 },
        ], 14, true),
      );
      // Stitched Nomex knee reinforcement pad sitting flush atop each reclined knee
      kneePadGeos.push(
        buildLoftedSurface([
          { z: 0.405, cx: s * 0.085, cy: 0.260, rx: 0.034, ryTop: 0.009, ryBot: 0.006, nTop: 2.6, nBot: 2.6 },
          { z: 0.355, cx: s * 0.088, cy: 0.272, rx: 0.039, ryTop: 0.010, ryBot: 0.006, nTop: 2.6, nBot: 2.6 },
          { z: 0.300, cx: s * 0.088, cy: 0.268, rx: 0.036, ryTop: 0.008, ryBot: 0.005, nTop: 2.6, nBot: 2.6 },
        ], 10, true),
      );
    }
    const driverThighs = new THREE.Mesh(buildMergedGeometry(thighGeos), suitMat);
    driverThighs.name = "AR-01 / driver thighs";
    const driverKneePads = new THREE.Mesh(buildMergedGeometry(kneePadGeos), kneePadMat);
    driverKneePads.name = "AR-01 / driver knee pads";
    driverGroup.add(torso, pelvis, driverThighs, driverKneePads);

    // Flat anatomical carbon HANS neck-support collar yoke seated strictly beneath shoulder belts & pads
    const hansPts = [
      [-0.11, 0.308, 0.00],
      [-0.122, 0.366, -0.155],
      [0.00, 0.422, -0.27],
      [0.122, 0.366, -0.155],
      [0.11, 0.308, 0.00],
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
    const harnessBeltMat = stdMat(0xd52119, { roughness: 0.78 });
    const harnessSleeveMat = stdMat(0x181b22, {
      roughness: 0.88,
      metalness: 0.03,
      normalMap: nomexTex.normalMap ?? null,
      normalScale: new THREE.Vector2(0.32, 0.32),
    });
    const harnessPadMat = stdMat(cockpitTex.harnessPatchMap ? 0xffffff : 0x1b1e25, {
      map: cockpitTex.harnessPatchMap ?? null,
      roughness: 0.84,
      metalness: 0.03,
    });
    const harnessGunmetalMat = stdMat(0x525a66, { metalness: 0.72, roughness: 0.38, envMapIntensity: 0.95 });
    const harnessGoldMat = stdMat(0xd4a428, { metalness: 0.86, roughness: 0.24, envMapIntensity: 1.3 });
    const harnessCrimsonMat = stdMat(0xd81f1a, { metalness: 0.72, roughness: 0.26, envMapIntensity: 1.25 });
    const harnessTiGeos = [];
    const harnessRedGeos = [];
    const harnessGoldGeos = [];
    const harnessCamlockTiGeos = [];
    const harnessCamlockRedGeos = [];
    for (const s of [-1, 1]) {
      // Shoulder harness webbing gliding cleanly OVER HANS flanges straight into the seated camlock
      const belt = buildLoftedSurface([
        { z: 0.086, cx: s * 0.024, cy: 0.269, rx: 0.018, ryTop: 0.005, ryBot: 0.005, nTop: 5 },
        { z: 0.010, cx: s * 0.082, cy: 0.320, rx: 0.021, ryTop: 0.006, ryBot: 0.006, nTop: 5 },
        { z: -0.071, cx: s * 0.110, cy: 0.371, rx: 0.023, ryTop: 0.006, ryBot: 0.006, nTop: 5 },
        { z: -0.158, cx: s * 0.132, cy: 0.391, rx: 0.024, ryTop: 0.006, ryBot: 0.006, nTop: 5 },
        { z: -0.226, cx: s * 0.145, cy: 0.378, rx: 0.025, ryTop: 0.008, ryBot: 0.007, nTop: 5 },
      ], 12);
      driverGroup.add(new THREE.Mesh(belt, harnessBeltMat));

      // Cushioned Nomex comfort shoulder harness sleeve + upright top-face embroidered APEX / FIA 8853 patch
      const padBodyGeo = new THREE.BoxGeometry(0.052, 0.012, 0.108);
      padBodyGeo.rotateX(0.42).rotateY(s * -0.14).translate(s * 0.108, 0.376, -0.068);
      driverGroup.add(new THREE.Mesh(padBodyGeo, harnessSleeveMat));
      if (!translucent) {
        const padTopGeo = new THREE.PlaneGeometry(0.048, 0.104)
          .rotateX(-Math.PI / 2)
          .translate(0, 0.0068, 0)
          .rotateX(0.42)
          .rotateY(s * -0.14)
          .translate(s * 0.108, 0.376, -0.068);
        const padPatchMesh = new THREE.Mesh(padTopGeo, harnessPadMat);
        padPatchMesh.name = "AR-01 / " + (s > 0 ? "left" : "right") + " harness pad";
        driverGroup.add(padPatchMesh);
      }

      // Low-profile satin gunmetal billet chest tensioner cheeks + roller + crimson pull-tab tail
      harnessTiGeos.push(
        new THREE.BoxGeometry(0.050, 0.008, 0.016).rotateX(0.56).translate(s * 0.086, 0.324, -0.002),
        new THREE.CylinderGeometry(0.0034, 0.0034, 0.052, 10).rotateZ(Math.PI / 2).translate(s * 0.086, 0.326, 0.002),
      );
      harnessRedGeos.push(
        new THREE.BoxGeometry(0.020, 0.0045, 0.028).rotateX(0.58).translate(s * 0.080, 0.312, 0.018),
      );
      // Anodized gold HANS-to-belt shoulder tether clip
      harnessGoldGeos.push(
        new THREE.BoxGeometry(0.024, 0.008, 0.014).rotateX(0.18).translate(s * 0.128, 0.394, -0.145),
      );
      // True 44 mm × 10 mm flat FIA lap-belt webbing wrapping cleanly across pelvis/hips into seat bolsters
      const lapStrap = buildSmoothAeroTube([
        [s * 0.024, 0.267, 0.085],
        [s * 0.115, 0.267, 0.074],
        [s * 0.184, 0.256, 0.056],
        [s * 0.214, 0.226, 0.044],
      ], [0.022, 0.005], 14, 10, true);
      const lapStrapMesh = new THREE.Mesh(lapStrap, harnessBeltMat);
      lapStrapMesh.name = "AR-01 / " + (s > 0 ? "left" : "right") + " lap strap";
      driverGroup.add(lapStrapMesh);

      // Twin anti-submarine crotch straps exiting camlock cleanly across top of pelvis into floor anchors
      const subStrap = buildLoftedSurface([
        { z: 0.088, cx: s * 0.014, cy: 0.267, rx: 0.012, ryTop: 0.004, ryBot: 0.004, nTop: 4 },
        { z: 0.128, cx: s * 0.019, cy: 0.262, rx: 0.013, ryTop: 0.004, ryBot: 0.004, nTop: 4 },
        { z: 0.168, cx: s * 0.023, cy: 0.244, rx: 0.013, ryTop: 0.004, ryBot: 0.004, nTop: 4 },
        { z: 0.205, cx: s * 0.025, cy: 0.212, rx: 0.014, ryTop: 0.004, ryBot: 0.004, nTop: 4 },
      ], 10);
      const subStrapMesh = new THREE.Mesh(subStrap, harnessBeltMat);
      subStrapMesh.name = "AR-01 / " + (s > 0 ? "left" : "right") + " sub strap";
      driverGroup.add(subStrapMesh);
    }
    if (!translucent) {
      // Grounded 6-point FIA CNC satin-gunmetal rotary camlock buckle + crimson release dial seated directly on pelvis
      harnessCamlockTiGeos.push(
        new THREE.CylinderGeometry(0.026, 0.028, 0.013, 18).rotateX(0.42).translate(0, 0.268, 0.085),
        new THREE.BoxGeometry(0.068, 0.007, 0.018).rotateX(0.42).translate(0, 0.266, 0.083),
      );
      harnessCamlockRedGeos.push(
        new THREE.CylinderGeometry(0.017, 0.019, 0.008, 16).rotateX(0.42).translate(0, 0.273, 0.088),
        new THREE.BoxGeometry(0.038, 0.006, 0.008).rotateX(0.42).translate(0, 0.276, 0.090),
      );
      const camlockMesh = new THREE.Mesh(buildMergedGeometry(harnessCamlockTiGeos), harnessGunmetalMat);
      camlockMesh.name = "AR-01 / harness camlock";
      driverGroup.add(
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

    const collar = new THREE.Mesh(new THREE.CylinderGeometry(.086,.11,.117,20),suitMat);
    collar.position.set(0,.405,-.148);
    driverGroup.add(collar);
    const seat = new THREE.Mesh(buildLoftedSurface([
      {z:-.214,cy:.383,rx:.236,ryTop:.053,ryBot:.145},
      {z:-.301,cy:.392,rx:.255,ryTop:.103,ryBot:.16},
      {z:-.359,cy:.419,rx:.257,ryTop:.094,ryBot:.17}
    ],18),lining);
    driverGroup.add(seat);

    if (useHeroHelmet) {
      // High-detail Meshy PBR Aero Carbon/Crimson F1 Helmet with automotive clearcoat
      const heroHelmet = heroAssets.f1Helmet.scene.clone(true);
      heroHelmet.name = "AR-01 / hero helmet";
      heroHelmet.traverse((n) => {
        if (!n.isMesh) return;
        const src = n.material;
        if (src && typeof THREE.MeshPhysicalMaterial === "function") {
          const phys = new THREE.MeshPhysicalMaterial({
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
    const lacquer = translucent ? null : makeCanvas(768,384);
    if (lacquer) {
      const { ctx, cv } = lacquer;
      ctx.fillStyle = "#f6f7f1";
      ctx.fillRect(0,0,768,384);
      // The shell wraps continuously over the crown and chin. Twin cheek
      // stripes follow the visor and meet over the rear spoiler.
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

  // Steering column shaft disappearing cleanly into forward bulkhead
  const colShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.39, 10), carbonSatin);
  colShaft.rotation.x = Math.PI / 2 + .46;
  colShaft.position.set(0, -.086, .175);
  wheelRig.add(colShaft);

  let marshalBar = null;
  let lastMarshalKey = -1;
  const consoleFaceMats = [];
  let consoleGlowCyanMatRef = null;
  let consoleGlowAmberMatRef = null;
  const marshalColors = {
    idle: new THREE.Color(0x0b1016),
    drs: new THREE.Color(0x18f068),
    warn: new THREE.Color(0xffc818),
    wet: new THREE.Color(0x1888ff),
    alert: new THREE.Color(0xff2618),
  };

  if (!translucent) {
    // Shared museum-grade cockpit hardware materials (anodizedGold/Red/Blue hoisted above for reuse)
    const fiaYellowMat = stdMat(0xf0c218, { metalness: 0.14, roughness: 0.42, envMapIntensity: 0.65 });
    const loomMat = stdMat(0x161920, {
      roughness: 0.76,
      metalness: 0.10,
      normalMap: nomexTex.normalMap ?? null,
      normalScale: new THREE.Vector2(0.28, 0.28),
      envMapIntensity: 0.35,
    });
    const braidMat = stdMat(cockpitTex.braidMap ? 0xd0d8e4 : 0x9aa6b6, {
      map: cockpitTex.braidMap ?? null,
      normalMap: cockpitTex.braidNormal ?? null,
      normalScale: new THREE.Vector2(0.65, 0.65),
      metalness: 0.84,
      roughness: 0.28,
      envMapIntensity: 1.25,
    });
    const alcantaraMat = stdMat(cockpitTex.alcantaraMap ? 0xffffff : 0x20232b, {
      map: cockpitTex.alcantaraMap ?? null,
      normalMap: cockpitTex.alcantaraNormal ?? nomexTex.liningNormalMap ?? null,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughness: 0.94,
      metalness: 0.02,
      envMapIntensity: 0.22,
    });
    const consoleGlowCyanMat = stdMat(0x0d282e, {
      emissive: new THREE.Color(0x19e8d8),
      emissiveIntensity: 0.72,
      roughness: 0.22,
      metalness: 0.15,
    });
    const consoleGlowAmberMat = stdMat(0x2e210a, {
      emissive: new THREE.Color(0xffb424),
      emissiveIntensity: 0.68,
      roughness: 0.22,
      metalness: 0.15,
    });
    consoleGlowCyanMatRef = consoleGlowCyanMat;
    consoleGlowAmberMatRef = consoleGlowAmberMat;

    // Upgraded CNC billet steering-column quick-release hub, splined shaft collar & knurled crimson pull ring
    const qrShaftSleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.023, 0.072, 12), titaniumMat);
    qrShaftSleeve.rotation.x = Math.PI / 2 + 0.44;
    qrShaftSleeve.position.set(0, -0.024, 0.068);
    const qrHub = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.030, 0.036, 18), titaniumMat);
    qrHub.rotation.x = Math.PI / 2 + 0.24;
    qrHub.position.set(0, -0.010, 0.034);
    const qrPullGeos = [
      new THREE.CylinderGeometry(0.033, 0.031, 0.016, 18).rotateX(Math.PI / 2 + 0.24).translate(0, -0.008, 0.028),
    ];
    for (let rk = 0; rk < 8; rk++) {
      const ra = (rk / 8) * Math.PI * 2;
      qrPullGeos.push(
        new THREE.BoxGeometry(0.0035, 0.0035, 0.014)
          .rotateZ(ra)
          .translate(Math.cos(ra) * 0.0335, -0.008 + Math.sin(ra) * 0.0335, 0.028),
      );
    }
    const qrPullMesh = new THREE.Mesh(buildMergedGeometry(qrPullGeos), anodizedRedMat);
    const qrRing = new THREE.Mesh(new THREE.TorusGeometry(0.031, 0.0038, 8, 18), anodizedGoldMat);
    qrRing.rotation.x = 0.24;
    qrRing.position.set(0, -0.007, 0.021);
    wheelRig.add(qrShaftSleeve, qrHub, qrPullMesh, qrRing);

    // Grounded FIA crimson electrical master kill-switch on right coaming shoulder cleanly clear of aero screen
    const killGroup = new THREE.Group();
    killGroup.name = "AR-01 / kill switch";
    const killPlinth = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0185, 0.0215, 0.050, 16),
      cockpitCarbonTrimMat,
    );
    killPlinth.position.set(0, -0.005, 0);
    const killBezel = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.019, 0.009, 6), titaniumMat);
    killBezel.position.set(0, 0.023, 0);
    const killHazard = new THREE.Mesh(new THREE.TorusGeometry(0.0175, 0.0024, 6, 18), fiaYellowMat);
    killHazard.rotation.x = Math.PI / 2;
    killHazard.position.set(0, 0.027, 0);
    const killCore = new THREE.Mesh(
      new THREE.CylinderGeometry(0.012, 0.012, 0.012, 14),
      loomMat,
    );
    killCore.position.set(0, 0.024, 0);
    const killKeyGeo = buildMergedGeometry([
      new THREE.CylinderGeometry(0.0045, 0.0052, 0.016, 10).translate(0, 0.032, 0),
      new THREE.BoxGeometry(0.0055, 0.008, 0.026).translate(0, 0.039, 0),
    ]);
    const killTab = new THREE.Mesh(killKeyGeo, anodizedRedMat);
    killGroup.add(killPlinth, killBezel, killHazard, killCore, killTab);
    killGroup.position.set(-0.304, 0.404, 0.435);
    killGroup.rotation.set(0.06, 0, -0.18);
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
    const cockpitLoomGeos = [];      // Matte ribbed Raychem DR-25 wiring looms, anti-slip floor pads & umbilical cord
    const cockpitBraidGeos = [];     // Woven stainless-steel Aeroquip hydraulic lines & fire-pull cable
    const cockpitCyanGlowGeos = [];  // Illuminated RADIO ring & micro-status cyan LEDs
    const cockpitAmberGlowGeos = []; // Illuminated DRINK ring & micro-status amber LEDs

    const cockpitDetailGroup = new THREE.Group();
    cockpitDetailGroup.name = "AR-01 / cockpit details";

    // Widened inner tub wall taper curve staying strictly outside proud side consoles & inside outer coaming shell
    const wallInnerX = (z) => (z <= 0.32 ? 0.246 : 0.246 - (z - 0.32) * 0.155);

    const buildContouredTubWall = (s) => {
      const zStations = [-0.24, -0.16, -0.08, 0.0, 0.08, 0.16, 0.24, 0.32, 0.40, 0.48, 0.56, 0.636];
      const nz = zStations.length - 1;
      const ny = 6;
      const z0 = zStations[0];
      const z1 = zStations[nz];
      const y0 = 0.198;
      const y1 = 0.386;
      const cols = ny + 1;
      const pos = [];
      const uvs = [];
      const idx = [];
      for (let iz = 0; iz <= nz; iz++) {
        const z = zStations[iz];
        const tz = (z - z0) / (z1 - z0);
        const xBase = wallInnerX(z);
        // Gently rise upper rim aft of driver shoulder (z < 0) so inner tub seals completely into headrest pads
        const yTop = z < 0 ? y1 + (-z / 0.24) * 0.028 : y1;
        for (let iy = 0; iy <= ny; iy++) {
          const ty = iy / ny;
          const y = y0 + (yTop - y0) * ty;
          // Reduced upper-wall flare tucking cleanly beneath the red coaming rim without encroaching on consoles
          const upperFlare = ty > 0.68 ? Math.pow((ty - 0.68) / 0.32, 1.8) * 0.012 : 0;
          const x = s * (xBase + upperFlare);
          pos.push(x, y, z);
          uvs.push(tz * 3.6, ty * 1.4);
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

    // Helper: knurled multi-position anodized rotary knob + titanium hex collar + silver pointer
    const addRotaryEncoder = (frameMat, lx, ly, radius, height, targetGeos, flutes = 8, pointerAng = 0.35) => {
      // Machined titanium mounting collar & hex locknut
      cockpitTiGeos.push(
        inFrame(new THREE.CylinderGeometry(radius * 1.18, radius * 1.26, 0.0038, 6).rotateX(Math.PI / 2).translate(lx, ly, 0.0025), frameMat),
        inFrame(new THREE.TorusGeometry(radius * 1.06, 0.0014, 6, 16).translate(lx, ly, 0.0045), frameMat),
      );
      // Tapered anodized drum
      targetGeos.push(
        inFrame(new THREE.CylinderGeometry(radius * 0.88, radius, height, 14).rotateX(Math.PI / 2).translate(lx, ly, 0.004 + height * 0.5), frameMat),
      );
      // Tactile knurled circumferential flutes
      for (let k = 0; k < flutes; k++) {
        const a = (k / flutes) * Math.PI * 2;
        targetGeos.push(
          inFrame(
            new THREE.BoxGeometry(0.0020, 0.0020, height * 0.82)
              .rotateZ(a)
              .translate(lx + Math.cos(a) * radius * 0.94, ly + Math.sin(a) * radius * 0.94, 0.004 + height * 0.5),
            frameMat,
          ),
        );
      }
      // Crisp silver/titanium index pointer bar across knob face
      cockpitTiGeos.push(
        inFrame(
          new THREE.BoxGeometry(0.0026, radius * 1.05, 0.0022)
            .rotateZ(pointerAng)
            .translate(lx - Math.sin(pointerAng) * radius * 0.25, ly + Math.cos(pointerAng) * radius * 0.25, 0.0045 + height),
          frameMat,
        ),
      );
    };

    // Helper: motorsport bat toggle switch (optional safety flip-cover missile guard)
    const addToggleSwitch = (frameMat, lx, ly, coverGeos = null, coverTilt = 0.30, guardBrackets = true) => {
      // Hex locknut + threaded bushing + tilted chrome bat lever
      cockpitTiGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0058, 0.0064, 0.0042, 6).rotateX(Math.PI / 2).translate(lx, ly, 0.0028), frameMat),
        inFrame(new THREE.CylinderGeometry(0.0036, 0.0042, 0.0055, 10).rotateX(Math.PI / 2).translate(lx, ly, 0.006), frameMat),
        inFrame(
          new THREE.CylinderGeometry(0.0019, 0.0029, 0.0155, 8)
            .rotateX(Math.PI / 2 - 0.26)
            .translate(lx, ly + 0.0022, 0.0135),
          frameMat,
        ),
        inFrame(new THREE.SphereGeometry(0.0024, 8, 6).translate(lx, ly + 0.0042, 0.0205), frameMat),
      );
      if (coverGeos) {
        // Sleek hinged motorsport safety missile cover hood (height 0.0175 m, tilted slightly open revealing toggle)
        const cTop = new THREE.BoxGeometry(0.0135, 0.0175, 0.0028);
        const cLeft = new THREE.BoxGeometry(0.0024, 0.0175, 0.0115).translate(-0.0058, 0, -0.0048);
        const cRight = new THREE.BoxGeometry(0.0024, 0.0175, 0.0115).translate(0.0058, 0, -0.0048);
        const cEnd = new THREE.BoxGeometry(0.0135, 0.0024, 0.0115).translate(0, -0.0076, -0.0048);
        const hood = buildMergedGeometry([cTop, cLeft, cRight, cEnd]);
        hood.translate(0, -0.0080, 0.0062).rotateX(-coverTilt).translate(lx, ly + 0.0088, 0.0055);
        coverGeos.push(inFrame(hood, frameMat));
        // Machined gold hinge pin at top of safety cover
        cockpitGoldGeos.push(
          inFrame(new THREE.CylinderGeometry(0.0016, 0.0016, 0.016, 8).rotateZ(Math.PI / 2).translate(lx, ly + 0.0092, 0.0055), frameMat),
        );
      } else if (guardBrackets) {
        // Twin machined titanium switch guard ears flanking toggle
        for (const sx of [-0.0072, 0.0072]) {
          cockpitTiGeos.push(
            inFrame(new THREE.BoxGeometry(0.0018, 0.0135, 0.014).translate(lx + sx, ly, 0.0075), frameMat),
          );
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

      // Closed-cap longitudinal 3K carbon stiffening stringer ribs per side
      // Mid rib splits cleanly at console housing edges (z = 0.300 & 0.550) -> ZERO stabbing through consoles!
      const longRibSpecs = [
        [0.232, 0.0056, 0.04, 0.625, -0.001],
        [0.296, 0.0054, 0.04, 0.300, -0.001],
        [0.296, 0.0054, 0.550, 0.628, -0.001],
        [0.382, 0.0064, 0.02, 0.630, 0.011],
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

      // Recessed beveled carbon service-access panel frame cleanly between rear rib (0.12) & console rear (0.296)
      const accFrame = makeCockpitFrame(
        new THREE.Vector3(s * 0.243, 0.340, 0.205),
        new THREE.Vector3(-s * 0.96, 0.28, 0),
        new THREE.Vector3(0, 0, s),
      );
      cockpitCarbonGeos.push(
        inFrame(new THREE.BoxGeometry(0.100, 0.056, 0.012).translate(0, 0, -0.005), accFrame),
      );
      for (const ax of [-0.042, 0.042]) {
        for (const ay of [-0.020, 0.020]) {
          cockpitTiGeos.push(
            inFrame(new THREE.CylinderGeometry(0.0030, 0.0030, 0.004, 6).rotateX(Math.PI / 2).translate(ax, ay, 0.0022), accFrame),
          );
        }
      }

      // Quilted stitched matte Alcantara knee/thigh & forearm inner bolster pad (z = 0.08..0.41)
      const kneePad = buildLoftedSurface([
        { z: 0.41, cx: s * (wallInnerX(0.41) + 0.002), cy: 0.254, rx: 0.011, ryTop: 0.032, ryBot: 0.030, nTop: 2.8, nBot: 2.8 },
        { z: 0.26, cx: s * (wallInnerX(0.26) + 0.001), cy: 0.258, rx: 0.012, ryTop: 0.035, ryBot: 0.033, nTop: 2.8, nBot: 2.8 },
        { z: 0.08, cx: s * (wallInnerX(0.08) + 0.001), cy: 0.262, rx: 0.012, ryTop: 0.038, ryBot: 0.034, nTop: 2.8, nBot: 2.8 },
      ], 12, true);
      cockpitAlcantaraGeos.push(kneePad);

      // Woven 3K carbon cockpit tub rim molding rail framing left & right coaming
      const rimCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * 0.258, 0.398, 0.72),
        new THREE.Vector3(s * 0.312, 0.420, 0.46),
        new THREE.Vector3(s * 0.324, 0.438, 0.16),
        new THREE.Vector3(s * 0.300, 0.470, -0.22),
      ]);
      cockpitCarbonGeos.push(new THREE.TubeGeometry(rimCurve, 22, 0.0085, 8, false));

      // Mil-spec Raychem DR-25 ribbed wiring loom + braided stainless Aeroquip hydraulic line + Adel P-clamps
      // Hugging wallInnerX(z) - 0.008 so Adel clamps bolt flush to the widened inner tub wall
      const loomPts = [
        new THREE.Vector3(s * 0.238, 0.256, 0.08),
        new THREE.Vector3(s * 0.237, 0.266, 0.30),
        new THREE.Vector3(s * 0.213, 0.274, 0.48),
        new THREE.Vector3(s * 0.188, 0.278, 0.60),
        new THREE.Vector3(s * 0.146, 0.278, 0.634),
      ];
      const loomCurve = new THREE.CatmullRomCurve3(loomPts);
      cockpitLoomGeos.push(new THREE.TubeGeometry(loomCurve, 24, 0.0068, 7, false));

      const braidPts = [
        new THREE.Vector3(s * 0.239, 0.238, 0.08),
        new THREE.Vector3(s * 0.238, 0.246, 0.30),
        new THREE.Vector3(s * 0.214, 0.253, 0.48),
        new THREE.Vector3(s * 0.190, 0.254, 0.60),
        new THREE.Vector3(s * 0.158, 0.252, 0.634),
      ];
      const braidCurve = new THREE.CatmullRomCurve3(braidPts);
      cockpitBraidGeos.push(new THREE.TubeGeometry(braidCurve, 24, 0.0044, 7, false));

      // Yellow & crimson mil-spec heat-shrink identification bands along each Raychem loom
      for (const [bt, isRed] of [[0.24, false], [0.56, true], [0.80, false]]) {
        const bp = loomCurve.getPoint(bt);
        const band = new THREE.CylinderGeometry(0.0076, 0.0076, 0.014, 10)
          .rotateX(Math.PI / 2)
          .translate(bp.x, bp.y, bp.z);
        (isRed ? cockpitRedGeos : cockpitYellowGeos).push(band);
      }

      // 4 machined titanium Adel P-clamps per side strapping loom & braided hydraulic line to tub wall
      for (const ct of [0.16, 0.40, 0.65, 0.86]) {
        const lp = loomCurve.getPoint(ct);
        const hp = braidCurve.getPoint(ct);
        cockpitTiGeos.push(
          new THREE.TorusGeometry(0.0080, 0.0018, 6, 12).translate(lp.x, lp.y, lp.z),
          new THREE.TorusGeometry(0.0058, 0.0015, 6, 12).translate(hp.x, hp.y, hp.z),
          new THREE.BoxGeometry(0.006, 0.032, 0.008).translate(lp.x + s * 0.005, (lp.y + hp.y) * 0.5, lp.z),
          new THREE.CylinderGeometry(0.0028, 0.0028, 0.004, 6)
            .rotateZ(Math.PI / 2)
            .translate(lp.x - s * 0.001, (lp.y + hp.y) * 0.5, lp.z),
        );
      }

      // Anodized crimson & blue hex AN-6 hydraulic bulkhead fittings at forward survival-cell bulkhead
      for (const [fx, fy, targetGeos] of [
        [s * 0.146, 0.280, cockpitRedGeos],
        [s * 0.158, 0.252, cockpitBlueGeos],
      ]) {
        targetGeos.push(
          new THREE.CylinderGeometry(0.0088, 0.0088, 0.011, 6).rotateX(Math.PI / 2).translate(fx, fy, 0.632),
          new THREE.CylinderGeometry(0.0056, 0.0072, 0.009, 10).rotateX(Math.PI / 2).translate(fx, fy, 0.623),
        );
        cockpitTiGeos.push(
          new THREE.CylinderGeometry(0.0105, 0.0105, 0.004, 6).rotateX(Math.PI / 2).translate(fx, fy, 0.638),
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

      // Upgraded quilted multi-segment FIA Confor-Foam headrest collar (cheek + temple pads + carbon carrier shell)
      const fwdCheek = buildLoftedSurface([
        { z: 0.08, cx: s * 0.268, cy: 0.392, rx: 0.021, ryTop: 0.030, ryBot: 0.038, nTop: 2.8, nBot: 2.8 },
        { z: -0.07, cx: s * 0.266, cy: 0.415, rx: 0.027, ryTop: 0.042, ryBot: 0.044, nTop: 2.8, nBot: 2.8 },
      ], 14, true);
      const midTemple = buildLoftedSurface([
        { z: -0.085, cx: s * 0.264, cy: 0.420, rx: 0.029, ryTop: 0.046, ryBot: 0.046, nTop: 2.8, nBot: 2.8 },
        { z: -0.255, cx: s * 0.252, cy: 0.442, rx: 0.032, ryTop: 0.052, ryBot: 0.046, nTop: 2.8, nBot: 2.8 },
      ], 14, true);
      const rearShoulderPad = buildLoftedSurface([
        { z: -0.268, cx: s * 0.244, cy: 0.448, rx: 0.031, ryTop: 0.052, ryBot: 0.046, nTop: 2.8, nBot: 2.8 },
        { z: -0.365, cx: s * 0.214, cy: 0.464, rx: 0.034, ryTop: 0.050, ryBot: 0.042, nTop: 2.8, nBot: 2.8 },
      ], 14, true);
      cockpitAlcantaraGeos.push(fwdCheek, midTemple, rearShoulderPad);
      // Carbon outer carrier lip framing headrest pads
      const hrTrimCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * 0.285, 0.415, 0.07),
        new THREE.Vector3(s * 0.290, 0.456, -0.10),
        new THREE.Vector3(s * 0.275, 0.488, -0.28),
        new THREE.Vector3(s * 0.230, 0.506, -0.37),
      ]);
      cockpitCarbonGeos.push(new THREE.TubeGeometry(hrTrimCurve, 16, 0.007, 7, false));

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

      // Halo rear titanium structural anchor collar & twin recessed Torx bolts
      cockpitTiGeos.push(
        new THREE.TorusGeometry(0.043, 0.0045, 8, 18)
          .rotateX(0.45).rotateY(s * 0.18).translate(s * 0.278, 0.494, -0.365),
      );
      for (const dz of [-0.022, 0.022]) {
        cockpitGoldGeos.push(
          new THREE.CylinderGeometry(0.0055, 0.0055, 0.004, 6)
            .rotateZ(s * 0.32).translate(s * 0.310, 0.498, -0.365 + dz),
        );
      }
    }

    // Rear occipital FIA Confor-Foam headrest cushion arching behind driver helmet (z = -0.37)
    cockpitAlcantaraGeos.push(
      new THREE.BoxGeometry(0.36, 0.088, 0.046).rotateX(-0.18).translate(0, 0.462, -0.362),
    );

    // -------------------------------------------------------------------------
    // 2. LEFT & RIGHT MOTORSPORT SIDE-CONSOLE SWITCH PANELS (100% PROUD & BACKLIT!)
    //    Canted ~25° toward driver eye, strictly proud of inner tub wall, >=30mm clear of wheel & gloves.
    // -------------------------------------------------------------------------
    const CONSOLE_W = 0.238;
    const CONSOLE_H = 0.072;
    const leftConsoleFrame = makeCockpitFrame(
      new THREE.Vector3(0.212, 0.332, 0.425),
      new THREE.Vector3(-0.90, 0.42, -0.10),
      new THREE.Vector3(-0.155, -0.02, 0.988),
    );
    const rightConsoleFrame = makeCockpitFrame(
      new THREE.Vector3(-0.212, 0.332, 0.425),
      new THREE.Vector3(0.90, 0.42, -0.10),
      new THREE.Vector3(-0.155, 0.02, -0.988),
    );

    for (const [frameMat, sideName, mapTex, emissiveTex] of [
      [leftConsoleFrame, "left console", cockpitTex.leftMap, cockpitTex.leftEmissiveMap],
      [rightConsoleFrame, "right console", cockpitTex.rightMap, cockpitTex.rightEmissiveMap],
    ]) {
      // Solid dark matte autoclave backing wedge (bulkheadMat) plunging INTO tub wall + glossy 3K bezel strips
      cockpitWallGeos.push(
        inFrame(new THREE.BoxGeometry(CONSOLE_W + 0.016, CONSOLE_H + 0.014, 0.042).translate(0, 0, -0.021), frameMat),
      );
      cockpitCarbonGeos.push(
        inFrame(new THREE.BoxGeometry(CONSOLE_W + 0.016, 0.007, 0.006).translate(0, CONSOLE_H * 0.5 + 0.0035, 0.002), frameMat),
        inFrame(new THREE.BoxGeometry(CONSOLE_W + 0.016, 0.007, 0.006).translate(0, -CONSOLE_H * 0.5 - 0.0035, 0.002), frameMat),
        inFrame(new THREE.BoxGeometry(0.008, CONSOLE_H, 0.006).translate(-CONSOLE_W * 0.5 - 0.004, 0, 0.002), frameMat),
        inFrame(new THREE.BoxGeometry(0.008, CONSOLE_H, 0.006).translate(CONSOLE_W * 0.5 + 0.004, 0, 0.002), frameMat),
      );
      // 6 perimeter titanium hex mounting bolts
      for (const bx of [-CONSOLE_W * 0.47, 0, CONSOLE_W * 0.47]) {
        for (const by of [-CONSOLE_H * 0.44, CONSOLE_H * 0.44]) {
          cockpitTiGeos.push(
            inFrame(new THREE.CylinderGeometry(0.0030, 0.0030, 0.0035, 6).rotateX(Math.PI / 2).translate(bx, by, 0.0028), frameMat),
          );
        }
      }
      // Brushed-anodized silkscreened legend faceplate mesh with night-boostable emissive backlight
      const faceGeo = inFrame(new THREE.PlaneGeometry(CONSOLE_W, CONSOLE_H).translate(0, 0, 0.0008), frameMat);
      const faceMat = stdMat(mapTex ? 0xffffff : 0x262c36, {
        map: mapTex ?? null,
        emissiveMap: emissiveTex ?? null,
        emissive: new THREE.Color(emissiveTex ? 0xffffff : 0x000000),
        emissiveIntensity: emissiveTex ? 0.16 : 0,
        metalness: 0.44,
        roughness: 0.38,
        envMapIntensity: 0.85,
      });
      consoleFaceMats.push(faceMat);
      const faceMesh = new THREE.Mesh(faceGeo, faceMat);
      faceMesh.name = "AR-01 / " + sideName;
      cockpitDetailGroup.add(faceMesh);
    }

    // Helper: tiny recessed billet micro-status LED beside armed cockpit switchgear
    const addStatusLed = (frameMat, lx, ly, glowGeos) => {
      cockpitTiGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0026, 0.0030, 0.0024, 10).rotateX(Math.PI / 2).translate(lx, ly, 0.0018), frameMat),
      );
      glowGeos.push(
        inFrame(new THREE.SphereGeometry(0.0019, 8, 6).scale(1, 1, 0.65).translate(lx, ly, 0.0028), frameMat),
      );
    };

    // Left Console 3D Controls (s = +1): B-BAL wheel + lever, F-ARB gold rotary, IGN/FUEL/RAIN toggles, RADIO/DRINK buttons
    // B-BAL CNC billet mechanical brake-bias adjuster wheel & crank lever (lx = -0.090, ly = -0.003)
    cockpitTiGeos.push(
      inFrame(new THREE.BoxGeometry(0.014, 0.036, 0.009).translate(-0.090, -0.003, 0.0045), leftConsoleFrame),
      inFrame(new THREE.CylinderGeometry(0.0055, 0.0062, 0.018, 10).rotateX(Math.PI / 2).translate(-0.090, -0.003, 0.010), leftConsoleFrame),
      inFrame(new THREE.BoxGeometry(0.0042, 0.022, 0.0042).rotateZ(-0.42).translate(-0.084, 0.005, 0.019), leftConsoleFrame),
    );
    cockpitBlueGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0155, 0.0160, 0.0085, 18).rotateX(Math.PI / 2).translate(-0.090, -0.003, 0.013), leftConsoleFrame),
    );
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      cockpitBlueGeos.push(
        inFrame(
          new THREE.BoxGeometry(0.0022, 0.0022, 0.0082)
            .rotateZ(a)
            .translate(-0.090 + Math.cos(a) * 0.0155, -0.003 + Math.sin(a) * 0.0155, 0.013),
          leftConsoleFrame,
        ),
      );
    }
    cockpitGoldGeos.push(
      inFrame(new THREE.TorusGeometry(0.0172, 0.0016, 6, 18).translate(-0.090, -0.003, 0.006), leftConsoleFrame),
    );
    // F-ARB anodized gold multi-position rotary knob (lx = -0.034, ly = -0.003)
    addRotaryEncoder(leftConsoleFrame, -0.034, -0.003, 0.0115, 0.012, cockpitGoldGeos, 8, -0.35);
    // IGN (crimson missile cover), FUEL (carbon safety cover), RAIN (chrome bat toggle) + micro-status LEDs
    addToggleSwitch(leftConsoleFrame, 0.016, 0.002, cockpitRedGeos, 0.34, false);
    addToggleSwitch(leftConsoleFrame, 0.052, 0.002, cockpitCarbonGeos, 0.22, false);
    addToggleSwitch(leftConsoleFrame, 0.088, 0.002, null, 0, true);
    addStatusLed(leftConsoleFrame, 0.003, 0.009, cockpitAmberGlowGeos);
    addStatusLed(leftConsoleFrame, 0.039, 0.009, cockpitCyanGlowGeos);
    // RADIO (cyan halo) & DRINK (amber halo) recessed micro-pushbuttons (ly = -0.0235)
    for (const [bx, glowGeos] of [[0.028, cockpitCyanGlowGeos], [0.072, cockpitAmberGlowGeos]]) {
      cockpitTiGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0076, 0.0084, 0.0055, 14).rotateX(Math.PI / 2).translate(bx, -0.0235, 0.003), leftConsoleFrame),
      );
      cockpitLoomGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0052, 0.0056, 0.0072, 12).rotateX(Math.PI / 2).translate(bx, -0.0235, 0.0045), leftConsoleFrame),
      );
      glowGeos.push(
        inFrame(new THREE.TorusGeometry(0.0064, 0.0013, 6, 16).translate(bx, -0.0235, 0.0062), leftConsoleFrame),
      );
    }

    // Right Console 3D Controls (s = -1): ENG MAP blue rotary, DIFF crimson rotary, PIT/LOG toggles, START button, FIRE T-pull
    addRotaryEncoder(rightConsoleFrame, -0.088, -0.003, 0.0105, 0.012, cockpitBlueGeos, 8, 0.42);
    addRotaryEncoder(rightConsoleFrame, -0.036, -0.003, 0.0105, 0.012, cockpitRedGeos, 8, -0.52);
    addToggleSwitch(rightConsoleFrame, -0.062, -0.0235, null, 0, true);
    addToggleSwitch(rightConsoleFrame, -0.006, -0.0235, null, 0, true);
    addStatusLed(rightConsoleFrame, -0.105, 0.008, cockpitCyanGlowGeos);
    addStatusLed(rightConsoleFrame, -0.080, -0.0235, cockpitAmberGlowGeos);
    // Guarded recessed crimson Engine START pushbutton (lx = +0.024, ly = -0.003)
    cockpitTiGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0128, 0.0138, 0.009, 16, 1, true).rotateX(Math.PI / 2).translate(0.024, -0.003, 0.005), rightConsoleFrame),
      inFrame(new THREE.TorusGeometry(0.0130, 0.0018, 6, 18).translate(0.024, -0.003, 0.0095), rightConsoleFrame),
    );
    cockpitRedGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0092, 0.0098, 0.0075, 16).rotateX(Math.PI / 2).translate(0.024, -0.003, 0.005), rightConsoleFrame),
      inFrame(new THREE.SphereGeometry(0.0090, 12, 8).scale(1, 1, 0.42).translate(0.024, -0.003, 0.0085), rightConsoleFrame),
    );
    // FIA Red-Anodized Fire-Suppression T-Pull Handle (lx = +0.082, ly = -0.003) + braided pull cable
    cockpitTiGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0105, 0.0120, 0.006, 6).rotateX(Math.PI / 2).translate(0.082, -0.003, 0.003), rightConsoleFrame),
      inFrame(new THREE.CylinderGeometry(0.0034, 0.0034, 0.014, 10).rotateX(Math.PI / 2).translate(0.082, -0.003, 0.011), rightConsoleFrame),
    );
    cockpitYellowGeos.push(
      inFrame(new THREE.TorusGeometry(0.0135, 0.0020, 6, 18).translate(0.082, -0.003, 0.0025), rightConsoleFrame),
    );
    cockpitRedGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0052, 0.0052, 0.036, 10).rotateZ(Math.PI / 2).translate(0.082, -0.003, 0.0185), rightConsoleFrame),
      inFrame(new THREE.BoxGeometry(0.012, 0.011, 0.007).translate(0.082, -0.003, 0.016), rightConsoleFrame),
    );
    // Braided fire-suppression pull cable routing down from right console into forward bulkhead
    const fireCableCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.215, 0.312, 0.345),
      new THREE.Vector3(-0.214, 0.286, 0.455),
      new THREE.Vector3(-0.188, 0.296, 0.565),
      new THREE.Vector3(-0.152, 0.308, 0.630),
    ]);
    cockpitBraidGeos.push(new THREE.TubeGeometry(fireCableCurve, 18, 0.0034, 6, false));

    // Symmetrical grounded left-coaming auxiliary brake-bias rotary adjuster cleanly clear of aero screen
    const auxRotaryMat = new THREE.Matrix4()
      .makeRotationFromEuler(new THREE.Euler(0.06, 0, 0.18))
      .setPosition(0.304, 0.404, 0.435);
    cockpitCarbonGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0185, 0.0215, 0.050, 16).translate(0, -0.005, 0), auxRotaryMat),
    );
    cockpitTiGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0155, 0.0175, 0.009, 14).translate(0, 0.023, 0), auxRotaryMat),
      inFrame(new THREE.CylinderGeometry(0.0095, 0.0115, 0.016, 12).translate(0, 0.031, 0), auxRotaryMat),
      inFrame(new THREE.BoxGeometry(0.0026, 0.0024, 0.014).translate(0, 0.040, 0), auxRotaryMat),
    );
    cockpitBlueGeos.push(
      inFrame(new THREE.TorusGeometry(0.0135, 0.0028, 6, 16).rotateX(Math.PI / 2).translate(0, 0.029, 0), auxRotaryMat),
    );
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      cockpitBlueGeos.push(
        inFrame(
          new THREE.BoxGeometry(0.0020, 0.0065, 0.0020)
            .rotateY(a)
            .translate(Math.cos(a) * 0.0152, 0.029, Math.sin(a) * 0.0152),
          auxRotaryMat,
        ),
      );
    }

    // -------------------------------------------------------------------------
    // 3. COILED HELICAL TELEMETRY UMBILICAL -> DEUTSCH AUTOSPORT CONNECTOR
    //    & RIGHT BULKHEAD HYDRAULIC PRESSURE MANIFOLD BLOCK
    // -------------------------------------------------------------------------
    cockpitLoomGeos.push(
      buildHelicalTubeGeometry(
        new THREE.Vector3(0.026, 0.324, 0.548),
        new THREE.Vector3(0.146, 0.312, 0.618),
        -0.036,
        0.012,
        7.5,
        0.0082,
        0.0026,
        112,
        6,
      ),
    );
    // Left forward bulkhead Deutsch Autosport 8STA circular telemetry connector (+0.148, 0.312, 0.632)
    cockpitTiGeos.push(
      new THREE.CylinderGeometry(0.0132, 0.0138, 0.022, 16).rotateX(Math.PI / 2).translate(0.148, 0.312, 0.630),
      new THREE.BoxGeometry(0.034, 0.034, 0.004).translate(0.148, 0.312, 0.639),
    );
    cockpitGoldGeos.push(
      new THREE.TorusGeometry(0.0142, 0.0024, 8, 18).translate(0.148, 0.312, 0.625),
    );
    cockpitRedGeos.push(
      new THREE.CylinderGeometry(0.0072, 0.0115, 0.014, 12).rotateX(Math.PI / 2).translate(0.148, 0.312, 0.615),
    );
    for (const [dx, dy] of [[-0.012, -0.012], [0.012, -0.012], [-0.012, 0.012], [0.012, 0.012]]) {
      cockpitTiGeos.push(
        new THREE.CylinderGeometry(0.0022, 0.0022, 0.004, 6).rotateX(Math.PI / 2).translate(0.148 + dx, 0.312 + dy, 0.636),
      );
    }

    // Symmetrical right forward bulkhead CNC billet hydraulic pressure-sensor manifold block (-0.148, 0.312, 0.632)
    cockpitTiGeos.push(
      new THREE.BoxGeometry(0.038, 0.026, 0.016).translate(-0.148, 0.312, 0.632),
      new THREE.CylinderGeometry(0.0062, 0.0062, 0.014, 10).rotateX(Math.PI / 2).translate(-0.158, 0.312, 0.621),
    );
    cockpitBlueGeos.push(
      new THREE.CylinderGeometry(0.0068, 0.0068, 0.009, 6).rotateX(Math.PI / 2).translate(-0.138, 0.312, 0.622),
    );
    cockpitGoldGeos.push(
      new THREE.CylinderGeometry(0.0050, 0.0050, 0.008, 6).translate(-0.148, 0.328, 0.632),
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
    cockpitAlcantaraGeos.push(browGeo);

    // Crimson French-stitch contrast seam bead + beveled 3K carbon inner trim bezel + 6 titanium Torx screws
    const stitchPts = [];
    const trimPts = [];
    for (let k = 0; k <= 12; k++) {
      const sU = (k / 12) * 2 - 1;
      const dY = sU * sU * 0.044;
      const dZ = -sU * sU * 0.036;
      stitchPts.push(new THREE.Vector3(sU * 0.242, 0.400 - dY, 0.618 + dZ));
      trimPts.push(new THREE.Vector3(sU * 0.236, 0.386 - dY, 0.614 + dZ));
    }
    cockpitRedGeos.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(stitchPts), 22, 0.0017, 5, false));
    cockpitCarbonGeos.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(trimPts), 22, 0.0042, 6, false));
    for (const su of [-0.82, -0.52, -0.26, 0.26, 0.52, 0.82]) {
      const sx = su * 0.240;
      const sy = 0.405 - su * su * 0.044;
      const sz = 0.630 - su * su * 0.036;
      cockpitTiGeos.push(
        new THREE.CylinderGeometry(0.0030, 0.0030, 0.0032, 6)
          .rotateX(0.32)
          .rotateZ(-su * 0.32)
          .translate(sx, sy, sz),
      );
    }

    // Sleek low-profile curved aerodynamic dark-carbon FIA Marshal LED visor pod integrated into Alcantara crest
    // Rear-seated aero housing (z = 0.625..0.647) with thin upper glare-lip overhang (y = 0.415..0.418) -> 5 LEDs 100% unoccluded!
    const visorStations = [
      { z: -0.072, cx: 0.639, cy: 0.405, rx: 0.008, ryTop: 0.0030, ryBot: 0.0025, nTop: 2.2, nBot: 2.6 },
      { z: -0.056, cx: 0.638, cy: 0.409, rx: 0.010, ryTop: 0.0056, ryBot: 0.0050, nTop: 2.4, nBot: 2.8 },
      { z: -0.028, cx: 0.637, cy: 0.411, rx: 0.011, ryTop: 0.0062, ryBot: 0.0054, nTop: 2.4, nBot: 2.8 },
      { z: 0.000, cx: 0.636, cy: 0.4115, rx: 0.011, ryTop: 0.0064, ryBot: 0.0056, nTop: 2.4, nBot: 2.8 },
      { z: 0.028, cx: 0.637, cy: 0.411, rx: 0.011, ryTop: 0.0062, ryBot: 0.0054, nTop: 2.4, nBot: 2.8 },
      { z: 0.056, cx: 0.638, cy: 0.409, rx: 0.010, ryTop: 0.0056, ryBot: 0.0050, nTop: 2.4, nBot: 2.8 },
      { z: 0.072, cx: 0.639, cy: 0.405, rx: 0.008, ryTop: 0.0030, ryBot: 0.0025, nTop: 2.2, nBot: 2.6 },
    ];
    cockpitCarbonGeos.push(
      buildLoftedSurface(visorStations, 12, true).rotateY(-Math.PI / 2),
      buildSmoothAeroTube(
        [
          [-0.064, 0.4142, 0.622],
          [-0.032, 0.4162, 0.6195],
          [0.000, 0.4170, 0.6188],
          [0.032, 0.4162, 0.6195],
          [0.064, 0.4142, 0.622],
        ],
        [0.0020, 0.0026],
        12,
        8,
        true,
      ),
    );
    cockpitLoomGeos.push(
      new THREE.BoxGeometry(0.114, 0.0084, 0.006).rotateX(0.22).translate(0, 0.4095, 0.6248),
    );
    for (const mx of [-0.060, 0.060]) {
      cockpitTiGeos.push(
        new THREE.CylinderGeometry(0.0021, 0.0021, 0.0035, 6).rotateX(Math.PI / 2 + 0.22).translate(mx, 0.4085, 0.6225),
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

    // Riveted Brushed-Aluminum FIA Chassis Homologation Plaque — 100% clear below Alcantara brow & inboard of tub wall
    const plaqueFrame = makeCockpitFrame(
      new THREE.Vector3(0.150, 0.345, 0.606),
      new THREE.Vector3(-0.26, 0.28, -0.92),
      new THREE.Vector3(-0.94, 0.24, 0.26),
    );
    cockpitCarbonGeos.push(
      inFrame(new THREE.BoxGeometry(0.066, 0.026, 0.024).translate(0, 0, -0.012), plaqueFrame),
    );
    const plaqueGeo = inFrame(new THREE.PlaneGeometry(0.062, 0.022).translate(0, 0, 0.0008), plaqueFrame);
    const plaqueMat = stdMat(cockpitTex.plaqueMap ? 0xffffff : 0xc0c8d4, {
      map: cockpitTex.plaqueMap ?? null,
      metalness: 0.68,
      roughness: 0.28,
      envMapIntensity: 1.1,
    });
    const plaqueMesh = new THREE.Mesh(plaqueGeo, plaqueMat);
    plaqueMesh.name = "AR-01 / chassis plaque";
    cockpitDetailGroup.add(plaqueMesh);
    for (const [rx, ry] of [[-0.026, -0.008], [0.026, -0.008], [-0.026, 0.008], [0.026, 0.008]]) {
      cockpitTiGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0017, 0.0019, 0.0024, 8).rotateX(Math.PI / 2).translate(rx, ry, 0.0018), plaqueFrame),
      );
    }

    // Symmetrical upper-right inner bulkhead shoulder: 3K Carbon FIA GPS Transponder Pod + SMA + status LED + etched plate
    const beaconFrame = makeCockpitFrame(
      new THREE.Vector3(-0.150, 0.345, 0.606),
      new THREE.Vector3(0.26, 0.28, -0.92),
      new THREE.Vector3(-0.94, -0.24, -0.26),
    );
    cockpitCarbonGeos.push(
      inFrame(new THREE.BoxGeometry(0.064, 0.025, 0.024).translate(0, 0, -0.010), beaconFrame),
    );
    for (const sx of [-0.018, 0.018]) {
      cockpitGoldGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0038, 0.0038, 0.008, 6).rotateX(Math.PI / 2).translate(sx, 0.001, 0.005), beaconFrame),
      );
    }
    // Recessed dark status LED lens + subtle glowing telemetry lock dot + tiny etched ID plate
    cockpitLoomGeos.push(
      inFrame(new THREE.CylinderGeometry(0.0034, 0.0038, 0.0028, 12).rotateX(Math.PI / 2).translate(0, 0.0045, 0.0025), beaconFrame),
    );
    cockpitCyanGlowGeos.push(
      inFrame(new THREE.SphereGeometry(0.0020, 8, 6).scale(1, 1, 0.6).translate(0, 0.0045, 0.0038), beaconFrame),
    );
    cockpitTiGeos.push(
      inFrame(new THREE.BoxGeometry(0.022, 0.0062, 0.0018).translate(0, -0.0048, 0.0028), beaconFrame),
    );
    for (const [rx, ry] of [[-0.026, -0.008], [0.026, -0.008], [-0.026, 0.008], [0.026, 0.008]]) {
      cockpitTiGeos.push(
        inFrame(new THREE.CylinderGeometry(0.0017, 0.0019, 0.0024, 8).rotateX(Math.PI / 2).translate(rx, ry, 0.0028), beaconFrame),
      );
    }

    // -------------------------------------------------------------------------
    // 5. RICH SURVIVAL-CELL CARBON FLOOR, KEEL STIFFENERS, FIA FIRE BOTTLE,
    //    SEAT-LIP BOLSTER, ANTI-SLIP PADS & VISIBLE REARWARD CNC BILLET PEDALS
    // -------------------------------------------------------------------------
    // Autoclave 3K carbon central survival-cell floor overlay + 4 longitudinal structural keel stiffener ribs
    cockpitWallGeos.push(
      new THREE.BoxGeometry(0.45, 0.006, 0.48).translate(0, 0.201, 0.315),
    );
    for (const kx of [-0.135, -0.055, 0.055, 0.135]) {
      cockpitCarbonGeos.push(
        new THREE.BoxGeometry(0.014, 0.014, 0.456).translate(kx, 0.205, 0.312),
        new THREE.BoxGeometry(0.009, 0.004, 0.448).translate(kx, 0.213, 0.312),
      );
      if (Math.abs(kx) > 0.10) {
        for (const kz of [0.14, 0.31, 0.48]) {
          cockpitTiGeos.push(new THREE.CylinderGeometry(0.0028, 0.0028, 0.0032, 6).translate(kx, 0.2155, kz));
        }
      }
    }

    // Sculpted quilted-Alcantara front seat-lip thigh bolster (z = 0.02..0.14)
    const seatLipBolster = buildLoftedSurface([
      { z: 0.14, cx: 0, cy: 0.207, rx: 0.185, ryTop: 0.014, ryBot: 0.008, nTop: 3.2, nBot: 3.2 },
      { z: 0.08, cx: 0, cy: 0.214, rx: 0.205, ryTop: 0.022, ryBot: 0.014, nTop: 3.0, nBot: 3.2 },
      { z: 0.02, cx: 0, cy: 0.216, rx: 0.215, ryTop: 0.024, ryBot: 0.016, nTop: 3.0, nBot: 3.2 },
    ], 16, true);
    cockpitAlcantaraGeos.push(seatLipBolster);

    // Compact crimson-anodized FIA fire-extinguisher bottle with titanium mounting cradles, bands & dial pressure gauge
    // Tucked neatly along lower-right floor (x = -0.168, y = 0.224, z = 0.20..0.34)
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

    // Ribbed 3K carbon footwell heel-rest plate + 4 transverse anti-slip strips + 4 titanium bolts (shifted slightly rearward)
    cockpitCarbonGeos.push(
      new THREE.BoxGeometry(0.22, 0.007, 0.076).translate(0, 0.203, 0.556),
    );
    for (let rk = 0; rk < 4; rk++) {
      cockpitCarbonGeos.push(
        new THREE.BoxGeometry(0.195, 0.004, 0.0065).translate(0, 0.2075, 0.528 + rk * 0.018),
      );
    }
    for (const hx of [-0.096, 0.096]) {
      for (const hz of [0.526, 0.586]) {
        cockpitTiGeos.push(new THREE.CylinderGeometry(0.0032, 0.0032, 0.004, 6).translate(hx, 0.208, hz));
      }
    }
    // Floor-mounted CNC billet pedal-box pivot shaft bar
    cockpitTiGeos.push(
      new THREE.CylinderGeometry(0.0072, 0.0072, 0.205, 12).rotateZ(Math.PI / 2).translate(0, 0.212, 0.598),
    );

    // Left-Foot CNC Milled Billet Aluminum Brake Pedal (x = +0.068, z = 0.578, y = 0.220..0.304) + pushrods & anodized clevis
    cockpitTiGeos.push(
      new THREE.BoxGeometry(0.054, 0.086, 0.007).rotateX(-0.22).translate(0.068, 0.262, 0.578),
      new THREE.BoxGeometry(0.013, 0.072, 0.012).rotateX(-0.18).translate(0.068, 0.244, 0.589),
    );
    for (let bk = 0; bk < 5; bk++) {
      cockpitTiGeos.push(
        new THREE.BoxGeometry(0.048, 0.0038, 0.0045).rotateX(-0.22).translate(0.068, 0.228 + bk * 0.016, 0.574 - bk * 0.0035),
      );
    }
    // Drilled CNC lightening-hole recesses on brake pedal face + outer carbon heel stop lip
    for (const bx of [0.052, 0.084]) {
      for (const by of [0.240, 0.264, 0.288]) {
        cockpitLoomGeos.push(
          new THREE.CylinderGeometry(0.0046, 0.0046, 0.0032, 10).rotateX(Math.PI / 2 - 0.22).translate(bx, by, 0.574 - (by - 0.240) * 0.22),
        );
      }
    }
    cockpitCarbonGeos.push(
      new THREE.BoxGeometry(0.0055, 0.078, 0.018).rotateX(-0.22).translate(0.097, 0.258, 0.576),
    );
    // Visible twin hydraulic master-cylinder pushrods + anodized blue balance-bar clevis + gold jam locknuts
    for (const mcx of [0.056, 0.080]) {
      cockpitTiGeos.push(
        new THREE.CylinderGeometry(0.0038, 0.0038, 0.044, 8).rotateX(Math.PI / 2).translate(mcx, 0.248, 0.614),
      );
      cockpitGoldGeos.push(
        new THREE.CylinderGeometry(0.0058, 0.0058, 0.0055, 6).rotateX(Math.PI / 2).translate(mcx, 0.248, 0.606),
        new THREE.CylinderGeometry(0.0058, 0.0058, 0.0055, 6).rotateX(Math.PI / 2).translate(mcx, 0.248, 0.626),
      );
    }
    cockpitBlueGeos.push(
      new THREE.BoxGeometry(0.036, 0.013, 0.012).translate(0.068, 0.248, 0.596),
    );

    // Right-Foot CNC Milled Billet Aluminum Throttle Pedal (x = -0.068, z = 0.584, y = 0.220..0.308) + TPS drum
    cockpitTiGeos.push(
      new THREE.BoxGeometry(0.042, 0.092, 0.0062).rotateX(-0.24).translate(-0.068, 0.264, 0.584),
      new THREE.BoxGeometry(0.011, 0.074, 0.010).rotateX(-0.20).translate(-0.068, 0.246, 0.594),
      new THREE.BoxGeometry(0.0045, 0.082, 0.016).rotateX(-0.24).translate(-0.091, 0.262, 0.582),
      new THREE.CylinderGeometry(0.0032, 0.0032, 0.038, 8).rotateX(Math.PI / 2).translate(-0.068, 0.246, 0.616),
    );
    for (let tk = 0; tk < 5; tk++) {
      cockpitTiGeos.push(
        new THREE.BoxGeometry(0.036, 0.0034, 0.0040).rotateX(-0.24).translate(-0.068, 0.228 + tk * 0.016, 0.580 - tk * 0.0038),
      );
    }
    for (const ty of [0.244, 0.268, 0.290]) {
      cockpitLoomGeos.push(
        new THREE.CylinderGeometry(0.0042, 0.0042, 0.0032, 10).rotateX(Math.PI / 2 - 0.24).translate(-0.068, ty, 0.580 - (ty - 0.244) * 0.24),
      );
    }
    cockpitGoldGeos.push(
      new THREE.CylinderGeometry(0.0105, 0.0105, 0.018, 12).rotateZ(Math.PI / 2).translate(-0.084, 0.222, 0.598),
    );
    cockpitRedGeos.push(
      new THREE.CylinderGeometry(0.0072, 0.0072, 0.012, 10).rotateZ(Math.PI / 2).translate(-0.052, 0.222, 0.598),
    );

    // Slender F1 nose aero pitot sensor L-mast (classic broadcast cockpit sightline detail)
    cockpitCarbonGeos.push(
      new THREE.BoxGeometry(0.0038, 0.068, 0.015).translate(0, 0.412, 1.04),
    );
    cockpitTiGeos.push(
      new THREE.CylinderGeometry(0.0020, 0.0024, 0.072, 8).rotateX(Math.PI / 2).translate(0, 0.444, 1.076),
      new THREE.CylinderGeometry(0.0032, 0.0038, 0.008, 10).translate(0, 0.382, 1.04),
    );

    // Single merged draw call per material (12 static batches total -> ultra-fast, zero hitches!)
    const addCockpitBatch = (geos, mat, name) => {
      if (!geos.length) return;
      const m = new THREE.Mesh(buildMergedGeometry(geos), mat);
      if (name) m.name = "AR-01 / " + name;
      cockpitDetailGroup.add(m);
    };
    addCockpitBatch(cockpitWallGeos, bulkheadMat, "cockpit carbon tub");
    addCockpitBatch(cockpitCarbonGeos, cockpitCarbonTrimMat, "cockpit carbon trim");
    addCockpitBatch(cockpitTiGeos, titaniumMat, "cockpit titanium hardware");
    addCockpitBatch(cockpitGoldGeos, anodizedGoldMat, "cockpit gold anodized");
    addCockpitBatch(cockpitRedGeos, anodizedRedMat, "cockpit crimson anodized");
    addCockpitBatch(cockpitBlueGeos, anodizedBlueMat, "cockpit blue anodized");
    addCockpitBatch(cockpitYellowGeos, fiaYellowMat, "cockpit fia safety");
    addCockpitBatch(cockpitAlcantaraGeos, alcantaraMat, "cockpit alcantara");
    addCockpitBatch(cockpitLoomGeos, loomMat, "cockpit wiring looms");
    addCockpitBatch(cockpitBraidGeos, braidMat, "cockpit braided lines");
    addCockpitBatch(cockpitCyanGlowGeos, consoleGlowCyanMat, "cockpit cyan accents");
    addCockpitBatch(cockpitAmberGlowGeos, consoleGlowAmberMat, "cockpit amber accents");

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
  const shiftThresholds = [
    1500, 2280, 3060, 3840, 4620,
    5400, 5600, 5800, 6000, 6200,
    6400, 6560, 6720, 6880, 7040,
  ];
  let oled = null;

  {
    if (useHeroWheel) {
      // High-detail Meshy PBR Carbon & Alcantara F1 Steering Wheel
      // Front faceplate faces +Z in the GLB -> rotate Y by PI so it faces driver (-Z).
      const heroWheel = heroAssets.f1Wheel.scene.clone(true);
      heroWheel.name = "AR-01 / hero wheel";
      heroWheel.traverse((n) => {
        if (!n.isMesh) return;
        const src = n.material;
        if (src && typeof THREE.MeshPhysicalMaterial === "function") {
          const wheelPhys = new THREE.MeshPhysicalMaterial({
            color: 0xd0d4dc,
            map: src.map ?? null,
            normalMap: src.normalMap ?? null,
            normalScale: new THREE.Vector2(0.95, 0.95),
            roughnessMap: src.roughnessMap ?? null,
            metalnessMap: src.metalnessMap ?? null,
            roughness: src.roughness ?? 0.42,
            metalness: src.metalness ?? 0.28,
            clearcoat: 0.16,
            clearcoatRoughness: 0.32,
            envMapIntensity: 1.05,
          });
          // Mask clearcoat strictly to smooth carbon faceplate so Alcantara suede grips get 0.0 clearcoat
          wheelPhys.customProgramCacheKey = () => "apex_hero_wheel_suede_2026";
          wheelPhys.onBeforeCompile = (shader) => {
            shader.fragmentShader = shader.fragmentShader.replace(
              "#include <lights_physical_fragment>",
              `#include <lights_physical_fragment>
              #ifdef USE_CLEARCOAT
                material.clearcoat *= 1.0 - smoothstep(0.25, 0.55, roughnessFactor);
              #endif`,
            );
          };
          n.material = wheelPhys;
        }
      });
      heroWheel.rotation.y = Math.PI;
      heroWheel.position.set(0, -0.008, 0.004);
      heroWheel.scale.setScalar(0.96);
      steerWheel.add(heroWheel);

      // 4 Tire thermal/lock LEDs seated neatly inside the Meshy wheel's left/right LED pods
      for (let i = 0; i < 4; ++i) {
        const mat = stdMat(0x18191d, { emissive: 0x1685ff });
        const led = new THREE.Mesh(new THREE.BoxGeometry(0.0045, 0.011, 0.004), mat);
        led.name = "AR-01 / tread " + ["FR", "FL", "RR", "RL"][i];
        led.position.set(i % 2 ? 0.055 : -0.055, i < 2 ? 0.053 : 0.038, -0.0202);
        steerWheel.add(led);
        tireLeds.push(mat);
      }

      // Live 512×256 OLED Telemetry Display under recessed anti-glare cockpit glass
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

      // Articulated rear carbon rocker shift paddles + magnetic microswitch housings (right = upshift, left = downshift)
      for (const s of [-1, 1]) {
        const swBox = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.028, 0.014), cockpitCarbonTrimMat);
        swBox.position.set(s * 0.056, 0.012, 0.017);
        const swPin = new THREE.Mesh(new THREE.CylinderGeometry(0.0030, 0.0030, 0.032, 8), titaniumMat);
        swPin.position.set(s * 0.060, 0.012, 0.020);
        steerWheel.add(swBox, swPin);

        const paddlePivot = new THREE.Group();
        paddlePivot.name = "AR-01 / " + (s > 0 ? "left" : "right") + " paddle";
        paddlePivot.position.set(s * 0.060, 0.012, 0.020);
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.024, 0.0055), cockpitCarbonTrimMat);
        blade.position.set(s * 0.028, 0, 0);
        paddlePivot.add(blade);
        const baseYaw = s * 0.16;
        paddlePivot.rotation.y = baseYaw;
        steerWheel.add(paddlePivot);
        shiftPaddles.push({ side: s, pivot: paddlePivot, baseYaw });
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
      plateMat = stdMat(0xffffff, { map:texture, roughness:.57, metalness:.15 });
      const { position, uv } = swPlateGeo.attributes;
      for (let k = 0; k < position.count; ++k) {
        uv.setXY(k, x(position.getX(k))/1024, 1-y(position.getY(k))/512);
      }
    }
    steerWheel.add(new THREE.Mesh(swPlateGeo, plateMat));

    // Ergonomic sculpted left & right Alcantara/rubber hand grips + rear carbon shift paddles
    const gripMat = stdMat(0x1b1e25, { roughness: 0.94, metalness: 0.04 });
    for (const s of [-1, 1]) {
      const gCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * 0.132, 0.058, -0.003),
        new THREE.Vector3(s * 0.152, 0.012, -0.006),
        new THREE.Vector3(s * 0.144, -0.042, -0.004),
        new THREE.Vector3(s * 0.116, -0.068, -0.002),
      ]);
      steerWheel.add(new THREE.Mesh(new THREE.TubeGeometry(gCurve, 12, 0.0175, 8, false), gripMat));

      // Articulated rear carbon shift paddle + magnetic microswitch housing (hinged inboard for 110ms pull animation)
      if (!translucent) {
        const swBox = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.028, 0.014), cockpitCarbonTrimMat);
        swBox.position.set(s * 0.062, 0.015, 0.018);
        const swPin = new THREE.Mesh(new THREE.CylinderGeometry(0.0030, 0.0030, 0.032, 8), titaniumMat);
        swPin.position.set(s * 0.066, 0.015, 0.022);
        steerWheel.add(swBox, swPin);
      }
      const paddlePivot = new THREE.Group();
      paddlePivot.name = "AR-01 / " + (s > 0 ? "left" : "right") + " paddle";
      paddlePivot.position.set(s * 0.066, 0.015, 0.022);
      const paddle = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.026, 0.006), cockpitCarbonTrimMat);
      paddle.position.set(s * 0.029, 0, 0);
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
    if (!translucent) for (let i = 0; i < 4; ++i) {
      const mat = stdMat(0x18191d,{ emissive:0x1685ff });
      const led = new THREE.Mesh(new THREE.BoxGeometry(.005,.019,.006),mat);
      led.name = "AR-01 / tread " + ["FR","FL","RR","RL"][i];
      led.position.set(i%2 ? .073 : -.073, i<2 ? .013 : -.012, -.018);
      steerWheel.add(led);
      tireLeds.push(mat);
    }

    // Live 512×256 OLED Telemetry Display under recessed anti-glare cockpit glass (player car only)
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

  // The gauntlets ride squarely on the 9-and-3 ergonomic handles. Connect the
  // tapered Nomex sleeves through articulated wrist & elbow joints in chassis
  // space, independently of the helmet hidden in the cockpit camera.
  const arms = [];
  const gripX = useHeroWheel ? 0.140 : 0.146;
  const gripY = useHeroWheel ? -0.026 : -0.015;
  const gripZ = useHeroWheel ? 0.001 : -0.004;
  const wristLocalX = gripX + 0.008;
  const wristLocalY = gripY - 0.022;
  const wristLocalZ = gripZ - 0.045;
  const wrist = new THREE.Vector3(), reach = new THREE.Vector3(), pole = new THREE.Vector3();
  if (!translucent) {
    const fabric = stdMat(0x2b2d32, {
      metalness: 0,
      roughness: 0.90,
      normalMap: nomexTex.normalMap ?? null,
      normalScale: new THREE.Vector2(0.36, 0.36),
      roughnessMap: nomexTex.roughnessMap ?? null,
    });
    const palmLeather = stdMat(0x18191d, {
      metalness: 0.04,
      roughness: 0.84,
      normalMap: nomexTex.normalMap ?? null,
      normalScale: new THREE.Vector2(0.24, 0.24),
    });
    const thread = stdMat(0xf8f5ee, { roughness: 0.72, metalness: 0, emissive: 0x24221d, emissiveIntensity: 0.22 });
    // Subtle satin carbon-titanium molded FIA Kevlar/carbon dorsal knuckle-guard pads
    const knuckleAccent = stdMat(0x4a525e, {
      roughness: 0.44,
      metalness: 0.34,
      normalMap: carbonTex.normalMap ?? null,
      normalScale: new THREE.Vector2(0.22, 0.22),
      envMapIntensity: 0.78,
    });
    knuckleAccent.userData.apexRole = "gloveKnuckleGuard";
    const sleeveMat = fabric.clone();
    const textile = makeCanvas(512, 512);
    if (textile) {
      const { cv, ctx } = textile;
      const rng = mulberry32(27);
      ctx.fillStyle = "#1a191c";
      ctx.fillRect(0, 0, 512, 512);
      // Tailored Nomex side piping + wrist gauntlet cuff band
      for (const [x, w, col] of [[50, 10, "#e22622"], [72, 4, "#f0ede6"], [434, 4, "#f0ede6"], [450, 10, "#e22622"]]) {
        ctx.fillStyle = col;
        ctx.fillRect(x, 0, w, 512);
      }
      // Glove gauntlet overlap at wrist end (v near 0 -> top of canvas)
      ctx.fillStyle = "#141418";
      ctx.fillRect(0, 0, 512, 82);
      ctx.fillStyle = "#dc201a";
      ctx.fillRect(0, 10, 512, 22);
      ctx.fillStyle = "#f4f1ea";
      ctx.fillRect(0, 34, 512, 5);
      ctx.fillStyle = "#dc201a";
      ctx.fillRect(0, 72, 512, 10);
      // Subtle elbow-end crimson band
      ctx.fillStyle = "#c91c18";
      ctx.fillRect(0, 412, 512, 18);
      ctx.fillStyle = "#f2eee4";
      ctx.fillRect(0, 406, 512, 4);
      // Subtle, proportional FIA sleeve wordmark centered on dorsal forearm
      ctx.font = "italic 900 24px Arial,sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = "#c6c8ce";
      ctx.save();
      ctx.translate(256, 268);
      ctx.scale(0.76, -0.78);
      ctx.fillText("APEX", 0, 8);
      ctx.restore();
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 4]);
      for (const x of [44, 86, 178, 334, 426, 468]) {
        ctx.strokeStyle = "rgba(218,216,210,0.62)";
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 512); ctx.stroke();
      }
      for (let k = 0; k < 18000; k++) {
        ctx.fillStyle = rng() > 0.5 ? "rgba(0,0,0,.18)" : "rgba(255,255,255,.07)";
        ctx.fillRect(rng() * 512, rng() * 512, 1, 2);
      }
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      sleeveMat.color.setHex(0xffffff);
      sleeveMat.map = tex;
    }
    const piping = stdMat(colorHex === SCARLET ? 0xe8241e : colorHex, { metalness: 0.04, roughness: 0.68 });
    // Slender, athletic FIA Nomex upper-arm & forearm proportions matched to wheelRig.scale (0.86)
    const upperSleeve = buildLoftedSurface([
      { z: 0.50, cy: 0, rx: 0.036, ryTop: 0.037, ryBot: 0.036 },
      { z: 0.28, cy: 0, rx: 0.043, ryTop: 0.044, ryBot: 0.042 },
      { z: 0.00, cy: 0, rx: 0.047, ryTop: 0.048, ryBot: 0.046 },
      { z: -0.30, cy: 0, rx: 0.051, ryTop: 0.052, ryBot: 0.049 },
      { z: -0.50, cy: 0, rx: 0.038, ryTop: 0.042, ryBot: 0.042 },
    ], 16);
    const sleeve = buildLoftedSurface([
      { z: 0.50, cy: 0, rx: 0.0210, ryTop: 0.0230, ryBot: 0.0230 },
      { z: 0.36, cy: 0.001, rx: 0.0242, ryTop: 0.0265, ryBot: 0.0258 },
      { z: 0.22, cy: 0.002, rx: 0.0285, ryTop: 0.0298, ryBot: 0.0288 },
      { z: 0.04, cy: 0.002, rx: 0.0338, ryTop: 0.0352, ryBot: 0.0338 },
      { z: -0.16, cy: 0.001, rx: 0.0368, ryTop: 0.0375, ryBot: 0.0365 },
      { z: -0.34, cy: 0, rx: 0.0375, ryTop: 0.0375, ryBot: 0.0370 },
      { z: -0.50, cy: 0, rx: 0.0365, ryTop: 0.0365, ryBot: 0.0360 },
    ], 20);
    // Helper to build a smoothly tapered curved anatomical digit/thumb tube
    const buildTaperedDigit = (curve, rStart, rEnd, tubularSegs = 12, radialSegs = 8) => {
      const geo = new THREE.TubeGeometry(curve, tubularSegs, 1, radialSegs, false);
      const pos = geo.attributes.position;
      const ringSize = radialSegs + 1;
      const center = new THREE.Vector3();
      const v = new THREE.Vector3();
      for (let ti = 0; ti <= tubularSegs; ti++) {
        const t = ti / tubularSegs;
        curve.getPointAt(t, center);
        const r = rStart + (rEnd - rStart) * t;
        for (let ri = 0; ri < ringSize; ri++) {
          const idx = ti * ringSize + ri;
          v.fromBufferAttribute(pos, idx).sub(center).multiplyScalar(r).add(center);
          pos.setXYZ(idx, v.x, v.y, v.z);
        }
      }
      geo.computeVertexNormals();
      return geo;
    };

    for (const s of [-1, 1]) {
      const arm = new THREE.Mesh(sleeve, sleeveMat);
      const upper = new THREE.Mesh(upperSleeve, sleeveMat);
      const elbow = new THREE.Mesh(new THREE.SphereGeometry(0.037, 14, 10), fabric);
      const wristJoint = new THREE.Mesh(new THREE.SphereGeometry(0.0225, 14, 10), palmLeather);
      const side = s === 1 ? "left" : "right";
      arm.name = "AR-01 / " + side + " forearm";
      upper.name = "AR-01 / " + side + " upper arm";
      elbow.name = "AR-01 / " + side + " elbow";
      wristJoint.name = "AR-01 / " + side + " wrist";
      driverGroup.add(upper);
      group.add(arm, wristJoint, elbow);
      arms.push({ arm, upper, elbow, wristJoint, s, shoulder: new THREE.Vector3(s * 0.228, 0.255, -0.135) });

      // Contoured dorsal metacarpal palm wrapping cleanly along the outer flank of the 9-and-3 handle
      const hand = buildLoftedSurface([
        { z: gripZ + 0.011, cx: s * (gripX + 0.013), cy: gripY + 0.002, rx: 0.0115, ryTop: 0.035, ryBot: 0.034, nTop: 2.2, nBot: 2.4 },
        { z: gripZ - 0.006, cx: s * (gripX + 0.017), cy: gripY - 0.003, rx: 0.0155, ryTop: 0.036, ryBot: 0.034, nTop: 2.2, nBot: 2.4 },
        { z: gripZ - 0.024, cx: s * (gripX + 0.018), cy: gripY - 0.010, rx: 0.0185, ryTop: 0.031, ryBot: 0.029, nTop: 2.2, nBot: 2.4 },
        { z: wristLocalZ + 0.006, cx: s * (wristLocalX - 0.001), cy: wristLocalY + 0.003, rx: 0.0215, ryTop: 0.0255, ryBot: 0.0250 },
        { z: wristLocalZ - 0.010, cx: s * (wristLocalX + 0.001), cy: wristLocalY - 0.002, rx: 0.0235, ryTop: 0.0265, ryBot: 0.0260 },
      ], 16);

      // Inner palm leather grip wrap hugging the driver-facing surface of the handle (eliminates air gap)
      const palmWrapCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * (gripX + 0.014), gripY - 0.002, gripZ - 0.018),
        new THREE.Vector3(s * (gripX + 0.002), gripY - 0.002, gripZ - 0.021),
        new THREE.Vector3(s * (gripX - 0.010), gripY - 0.004, gripZ - 0.016),
      ]);
      const palmWrap = buildTaperedDigit(palmWrapCurve, 0.012, 0.009, 8, 8);
      palmWrap.scale(1, 2.35, 1);

      // Soft thenar muscle mound connecting palm heel to the opposable thumb base
      const thenar = new THREE.SphereGeometry(1, 12, 8);
      thenar.scale(0.015, 0.018, 0.020)
        .rotateZ(s * 0.25)
        .translate(s * (gripX + 0.006), gripY - 0.010, gripZ - 0.026);

      // Anatomical opposable thumb emerging from thenar pad and resting squarely in the ergonomic thumb ledge
      const thumbCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * (gripX + 0.007), gripY - 0.010, gripZ - 0.030),
        new THREE.Vector3(s * (gripX - 0.001), gripY + 0.010, gripZ - 0.024),
        new THREE.Vector3(s * (gripX - 0.016), gripY + 0.025, gripZ - 0.021),
        new THREE.Vector3(s * (gripX - 0.032), gripY + 0.029, gripZ - 0.019),
      ]);
      const thumb = buildTaperedDigit(thumbCurve, 0.0120, 0.0082, 12, 10);
      const thumbTip = new THREE.SphereGeometry(0.0082, 10, 8)
        .translate(s * (gripX - 0.032), gripY + 0.029, gripZ - 0.019);

      // Four individually sculpted curled fingers wrapping around the front (+Z) & inside of the handle
      const fingerSpecs = [
        [0.026, 0.0088, 0.0071, 0.016, 0.024],  // index (poised near rear shift paddle)
        [0.008, 0.0092, 0.0074, 0.018, 0.025],  // middle
        [-0.010, 0.0086, 0.0070, 0.017, 0.024], // ring
        [-0.027, 0.0076, 0.0061, 0.014, 0.021], // little
      ];
      const fingerMeshes = [];
      const knucklePads = [];
      const seams = [];
      for (let i = 0; i < fingerSpecs.length; ++i) {
        const [dy, rBase, rTip, reachIn, zFwd] = fingerSpecs[i];
        const fy = gripY + dy;
        const fCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(s * (gripX + 0.015), fy, gripZ - 0.003),
          new THREE.Vector3(s * (gripX + 0.015), fy, gripZ + zFwd * 0.62),
          new THREE.Vector3(s * (gripX + 0.004), fy - 0.002, gripZ + zFwd),
          new THREE.Vector3(s * (gripX - reachIn * 0.65), fy - 0.003, gripZ + zFwd * 0.72),
          new THREE.Vector3(s * (gripX - reachIn), fy - 0.002, gripZ + 0.004),
        ]);
        const fTube = buildTaperedDigit(fCurve, rBase, rTip, 12, 8);
        const fTip = new THREE.SphereGeometry(rTip, 8, 6)
          .translate(s * (gripX - reachIn), fy - 0.002, gripZ + 0.004);
        // Flush molded satin carbon-titanium dorsal MCP, PIP & inner-grip finger knuckle-guard pads (~35% flatter profile)
        const dorsalOutX = i === 0 ? 0.0245 : i === 3 ? 0.0265 : 0.0292;
        const knMcp = new THREE.SphereGeometry(1, 10, 8);
        knMcp.scale(0.0036, rBase * 0.84, 0.0094)
          .rotateY(s * 0.22)
          .translate(s * (gripX + dorsalOutX), fy, gripZ - 0.004);
        const knPip = new THREE.SphereGeometry(1, 8, 6);
        knPip.scale(0.0034, rBase * 0.74, 0.0072)
          .translate(s * (gripX + 0.0170), fy + 0.001, gripZ + zFwd * 0.62);
        const knInner = new THREE.SphereGeometry(1, 8, 6);
        knInner.scale(0.0028, rTip * 0.80, 0.0054)
          .translate(s * (gripX - reachIn * 0.94), fy - 0.001, gripZ + 0.002);
        const stitchCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(s * (gripX + dorsalOutX + 0.002), fy + 0.002, gripZ - 0.016),
          new THREE.Vector3(s * (gripX + dorsalOutX + 0.001), fy + 0.001, gripZ + 0.003),
          new THREE.Vector3(s * (gripX + 0.019), fy, gripZ + zFwd * 0.65),
        ]);
        const fStitch = new THREE.TubeGeometry(stitchCurve, 6, 0.0017, 4, false);

        if (i === 0) {
          // Articulate index finger cleanly around MCP knuckle for 110ms paddle-shift pull!
          const kx = s * (gripX + 0.015), ky = fy, kz = gripZ - 0.003;
          const idxPivot = new THREE.Group();
          idxPivot.name = "AR-01 / " + side + " shift finger";
          idxPivot.position.set(kx, ky, kz);
          const idxGeo = buildMergedGeometry([fTube, fTip]);
          idxGeo.translate(-kx, -ky, -kz);
          const idxKnGeo = buildMergedGeometry([knMcp, knPip, knInner]);
          idxKnGeo.translate(-kx, -ky, -kz);
          fStitch.translate(-kx, -ky, -kz);
          idxPivot.add(
            new THREE.Mesh(idxGeo, fabric),
            new THREE.Mesh(idxKnGeo, knuckleAccent),
            new THREE.Mesh(fStitch, thread),
          );
          steerWheel.add(idxPivot);
          shiftFingers.push({ side: s, pivot: idxPivot });
        } else {
          fingerMeshes.push(fTube, fTip);
          knucklePads.push(knMcp, knPip, knInner);
          seams.push(fStitch);
        }
      }

      // Dorsal FIA crimson racing accent stripe + matte-silver/carbon knuckle armor bridge + tailored gauntlet cuff
      const wristCuff = buildLoftedSurface([
        { z: wristLocalZ + 0.007, cx: s * (wristLocalX - 0.001), cy: wristLocalY + 0.003, rx: 0.0228, ryTop: 0.0268, ryBot: 0.0262 },
        { z: wristLocalZ - 0.008, cx: s * (wristLocalX + 0.001), cy: wristLocalY - 0.002, rx: 0.0246, ryTop: 0.0276, ryBot: 0.0272 },
      ], 20, false);
      const wristTrim = buildLoftedSurface([
        { z: wristLocalZ + 0.008, cx: s * (wristLocalX - 0.001), cy: wristLocalY + 0.003, rx: 0.0235, ryTop: 0.0275, ryBot: 0.0269 },
        { z: wristLocalZ + 0.001, cx: s * (wristLocalX), cy: wristLocalY + 0.001, rx: 0.0242, ryTop: 0.0278, ryBot: 0.0273 },
      ], 20, false);
      // Contoured low-profile dorsal metacarpal Kevlar/carbon knuckle shield & flush thumb knuckle guards (~35% flatter)
      const knuckleBridge = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * (gripX + 0.025), gripY + 0.027, gripZ - 0.006),
        new THREE.Vector3(s * (gripX + 0.0305), gripY + 0.002, gripZ - 0.008),
        new THREE.Vector3(s * (gripX + 0.027), gripY - 0.025, gripZ - 0.009),
      ]), 10, 0.0032, 6, false);
      const dorsalGuardPlate = buildLoftedSurface([
        { z: gripZ - 0.007, cx: s * (gripX + 0.022), cy: gripY + 0.001, rx: 0.0076, ryTop: 0.024, ryBot: 0.023, nTop: 2.6, nBot: 2.6 },
        { z: gripZ - 0.016, cx: s * (gripX + 0.025), cy: gripY - 0.003, rx: 0.0076, ryTop: 0.022, ryBot: 0.021, nTop: 2.6, nBot: 2.6 },
        { z: gripZ - 0.025, cx: s * (gripX + 0.023), cy: gripY - 0.007, rx: 0.0064, ryTop: 0.017, ryBot: 0.016, nTop: 2.4, nBot: 2.4 },
      ], 12, true);
      const thumbKnuckleMcp = new THREE.SphereGeometry(1, 10, 8);
      thumbKnuckleMcp.scale(0.0074, 0.0058, 0.0030)
        .rotateZ(-s * 0.42)
        .translate(s * (gripX - 0.002), gripY + 0.012, gripZ - 0.0308);
      const thumbKnuckleIp = new THREE.SphereGeometry(1, 10, 8);
      thumbKnuckleIp.scale(0.0068, 0.0052, 0.0028)
        .rotateZ(-s * 0.25)
        .translate(s * (gripX - 0.016), gripY + 0.027, gripZ - 0.0274);
      const thumbStitch = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * (gripX + 0.004), gripY + 0.011, gripZ - 0.029),
        new THREE.Vector3(s * (gripX - 0.014), gripY + 0.028, gripZ - 0.027),
        new THREE.Vector3(s * (gripX - 0.030), gripY + 0.031, gripZ - 0.024),
      ]), 8, 0.0018, 5, false);
      const dorsalStripe = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * (gripX + 0.031), gripY + 0.018, gripZ - 0.004),
        new THREE.Vector3(s * (gripX + 0.035), gripY - 0.001, gripZ - 0.018),
        new THREE.Vector3(s * (wristLocalX + 0.016), wristLocalY + 0.010, wristLocalZ + 0.004),
      ]), 8, 0.0040, 6, false);
      const thumbStripe = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * (gripX + 0.007), gripY + 0.006, gripZ - 0.027),
        new THREE.Vector3(s * (gripX - 0.009), gripY + 0.025, gripZ - 0.026),
        new THREE.Vector3(s * (gripX - 0.025), gripY + 0.031, gripZ - 0.022),
      ]), 8, 0.0032, 5, false);

      steerWheel.add(new THREE.Mesh(buildMergedGeometry([hand, thumb, thumbTip, ...fingerMeshes]), fabric));
      steerWheel.add(new THREE.Mesh(buildMergedGeometry([palmWrap, thenar, wristCuff]), palmLeather));
      steerWheel.add(new THREE.Mesh(
        buildMergedGeometry([knuckleBridge, dorsalGuardPlate, thumbKnuckleMcp, thumbKnuckleIp, ...knucklePads]),
        knuckleAccent,
      ));
      steerWheel.add(new THREE.Mesh(buildMergedGeometry([thumbStitch, ...seams]), thread));
      steerWheel.add(new THREE.Mesh(buildMergedGeometry([wristTrim, dorsalStripe, thumbStripe]), piping));
    }
  }

  // --- D. Articulated Double-Wishbone (True V-Triangles!) + Pushrod Carbon Suspension
  // Plus non-spinning carbon uprights, aero brake ducts & 6-piston calipers
  const suspRigs = [];
  const caliperHeats = [{ value: 0 }, { value: 0 }, { value: 0 }, { value: 0 }];
  let wishbones, pushrods;
  if (!translucent || !withWheels) {
    const suspGroup = new THREE.Group();
    // Sleek aerodynamic teardrop carbon wishbone blade (unit length along +Z)
    const wishboneGeo = new THREE.CylinderGeometry(0.013, 0.015, 1, 10);
    wishboneGeo.rotateX(Math.PI / 2);
    wishboneGeo.scale(1.85, 0.42, 1.0);

    // Circular carbon pushrod (unit length along +Z)
    const pushrodGeo = new THREE.CylinderGeometry(0.009, 0.009, 1, 8);
    pushrodGeo.rotateX(Math.PI / 2);

    // Suspension links use two GPU draws for all four corners. Keep a
    // conservative car-local bound as travel changes the instance poses.
    function links(name, geometry, material, count) {
      const batch = new THREE.InstancedMesh(geometry,material,count);
      batch.name = "AR-01 / " + name;
      batch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      batch.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2.2);
      suspGroup.add(batch);
      return batch;
    }
    wishbones = links("wishbones",wishboneGeo,carbonSatin,16);
    pushrods = links("pushrods",pushrodGeo,carbonGloss,4);

    // Sculpted 6-piston Brembo-style monobloc racing caliper + bridge ribs
    const caliperBody = buildExtrudedAero([
      [-0.140, -0.062], [-0.174, -0.046], [-0.178, 0.0],
      [-0.174, 0.046], [-0.140, 0.062], [-0.114, 0.036], [-0.114, -0.036],
    ], 0.076, 0.007, 2);
    caliperBody.rotateY(Math.PI / 2);
    const caliperGeo = caliperBody;

    // Zero-light inner caliper bridge thermal bounce (all 4 corners share one compiled shader program)
    const makeCaliperMat = (heatUniform) => {
      const m = (!translucent && typeof THREE.MeshPhysicalMaterial === "function")
        ? new THREE.MeshPhysicalMaterial({
            color: colorHex === SCARLET ? 0xdc1d18 : colorHex,
            metalness: 0.68,
            roughness: 0.20,
            clearcoat: 0.92,
            clearcoatRoughness: 0.08,
            emissive: colorHex === SCARLET ? 0x6a0908 : colorHex,
            emissiveIntensity: 0.08,
            envMapIntensity: 1.45,
          })
        : stdMat(colorHex, {
            metalness: 0.62,
            roughness: 0.24,
            emissive: colorHex,
            emissiveIntensity: 0.08,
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
              float calH = clamp((uBrakeHeat - 0.12) / 0.88, 0.0, 1.0);
              if (calH > 0.001) {
                float calBridge = 1.0 - smoothstep(0.014, 0.044, abs(vCalPos.x));
                float calInner = clamp(-normalize(vCalObjN).z, 0.0, 1.0);
                float calMask = 0.22 + 0.78 * max(calBridge, calInner);
                vec3 calBounce = mix(vec3(1.0, 0.08, 0.005), vec3(1.0, 0.26, 0.018), calH);
                totalEmissiveRadiance += calBounce * (pow(calH, 1.3) * 2.2 * calMask);
              }`,
            );
        };
      }
      return m;
    };

    // Sculpted inboard carbon wheel upright & curved F1 aero brake cooling duct scoop + deflector fence
    const uprightGeo = buildMergedGeometry([
      new THREE.CylinderGeometry(.068, .076, .048, 16).rotateZ(Math.PI/2),
      new THREE.CylinderGeometry(.019, .022, .238, 10).translate(0,.004,0),
      new THREE.CylinderGeometry(.102, .102, .016, 20, 1, true).rotateZ(Math.PI/2).translate(-.015, 0, 0),
    ]);
    const ductGeo = buildExtrudedAero([
      [-0.06, -0.072], [0.065, -0.062], [0.078, 0.025],
      [0.055, 0.082], [-0.042, 0.072], [-0.072, 0.012],
    ], 0.042, 0.006, 2);
    ductGeo.rotateY(Math.PI / 2);

    // Per-corner inboard upright & brake duct carbon materials with molten-orange rotor thermal bounce
    const makeBrakeWellMat = (heatUniform, sideSign, isGloss) => {
      if (translucent || typeof document === "undefined") return isGloss ? carbonGloss : carbonSatin;
      const base = isGloss && typeof THREE.MeshPhysicalMaterial === "function"
        ? new THREE.MeshPhysicalMaterial({
            color: 0x424852,
            map: carbonTex.map ?? null,
            normalMap: carbonTex.normalMap ?? null,
            normalScale: new THREE.Vector2(0.28, 0.28),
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
            normalScale: new THREE.Vector2(0.42, 0.42),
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

    for (let hi = 0; hi < hardpoints.length; hi++) {
      const hp = hardpoints[hi];
      // Non-spinning wheel upright + caliper sub-group centered at wheel center
      const hubNode = new THREE.Group();
      const upright = new THREE.Mesh(uprightGeo, makeBrakeWellMat(caliperHeats[hi], hp.side, false));
      upright.position.set(-hp.side * 0.165, 0, 0);
      const duct = new THREE.Mesh(ductGeo, makeBrakeWellMat(caliperHeats[hi], hp.side, true));
      duct.position.set(-hp.side * 0.184, 0.018, 0.032);
      const caliper = new THREE.Mesh(caliperGeo, makeCaliperMat(caliperHeats[hi]));
      // Mount caliper on inboard-facing side of brake rotor (rear side on fronts, front side on rears)
      if (!hp.front) caliper.rotation.y = Math.PI;
      hubNode.add(upright, duct, caliper);
      suspGroup.add(hubNode);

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
        uFx: hp.uF[0], uFy: hp.uF[1], uFz: hp.uF[2],
        uRx: hp.uR[0], uRy: hp.uR[1], uRz: hp.uR[2],
        lFx: hp.lF[0], lFy: hp.lF[1], lFz: hp.lF[2],
        lRx: hp.lR[0], lRy: hp.lR[1], lRz: hp.lR[2],
        prx: hp.pr[0], pry: hp.pr[1], prz: hp.pr[2],
      });
    }
    group.add(suspGroup);
  }
  // Two paired zero-light-cost additive wheel-well brake-heat glow washes (RR = slot 2 at -X, RL = slot 3 at +X):
  // outward caliper plane (for 3/4 & side angles) + rear-angled inboard plane (unmistakably visible from rear chase cam!).
  // Replaces PointLights whose visibility toggling caused 10+ second full-scene WebGL shader recompiles on Turn 1!
  let inCockpit = false;
  let headLevel = 0;
  const wheelDetached = [false, false, false, false]; // ABI order: FR=0, FL=1, RR=2, RL=3
  const rearBrakeGlows = [];
  const rearBrakeChaseGlows = [];
  if (!translucent) {
    const glowTex = getRadialGlowTexture();
    for (const s of [-1, 1]) {
      const gMat = new THREE.MeshBasicMaterial({
        map: glowTex,
        color: 0xff3a0c,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const glow = new THREE.Mesh(new THREE.PlaneGeometry(0.68, 0.58), gMat);
      glow.position.set(s * 0.86, -0.06, -1.30);
      glow.rotation.y = s * Math.PI * 0.5;
      glow.visible = true;
      glow.renderOrder = 6;
      glow.name = "AR-01 / " + (s < 0 ? "RR" : "RL") + " brake glow";
      group.add(glow);
      rearBrakeGlows.push(glow);

      const chaseMat = new THREE.MeshBasicMaterial({
        map: glowTex,
        color: 0xff5c18,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const chaseGlow = new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.44), chaseMat);
      chaseGlow.position.set(s * 0.68, -0.05, -1.36);
      chaseGlow.rotation.y = s * 0.42;
      chaseGlow.visible = true;
      chaseGlow.renderOrder = 6;
      chaseGlow.name = "AR-01 / " + (s < 0 ? "RR" : "RL") + " rear brake glow";
      group.add(chaseGlow);
      rearBrakeChaseGlows.push(chaseGlow);
    }
  }
  const syncRearBrakeLight = (idx) => {
    const glow = rearBrakeGlows[idx];
    if (!glow) return;
    const h = caliperHeats[idx + 2].value;
    const active = h >= 0.22 && !inCockpit && !wheelDetached[idx + 2];
    const nightScale = 0.78 + 0.22 * Math.min(1, headLevel);
    const op = active ? Math.min(0.85, Math.pow(h, 1.35) * 0.82 * nightScale) : 0;
    glow.material.opacity = op;
    const chaseGlow = rearBrakeChaseGlows[idx];
    if (chaseGlow) chaseGlow.material.opacity = active ? Math.min(0.92, op * 1.12) : 0;
  };
  const syncRearBrakeLights = () => {
    for (let i = 0; i < rearBrakeGlows.length; i++) syncRearBrakeLight(i);
  };
  /** Track cockpit camera state and immediately suppress/restore rear brake wheel-well lights. */
  group.userData.setCockpitView = (cockpit) => {
    inCockpit = !!cockpit;
    if (!translucent) syncRearBrakeLights();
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
    if (!translucent && slot >= 2) syncRearBrakeLight(slot - 2);
  };
  /** Zero-allocation inner caliper thermal bounce & rear wheel-well firelight hook (slot 0..3, heat 0..1). */
  group.userData.setCaliperGlow = (slot, heat) => {
    if (translucent || slot < 0 || slot >= caliperHeats.length) return;
    const h = heat <= 0 ? 0 : heat >= 1 ? 1 : heat;
    caliperHeats[slot].value = h;
    if (slot >= 2) syncRearBrakeLight(slot - 2);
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
    group.add(rearGlowWash);
  }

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
  function writeRod(batch, index, ax, ay, az, bx, by, bz) {
    orientRod(rod,ax,ay,az,bx,by,bz);
    rod.updateMatrix();
    batch.setMatrixAt(index,rod.matrix);
  }

  /** Update articulated double-wishbone V-arms, pushrods, uprights & calipers (zero allocs).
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

      // Track non-spinning upright + aero brake duct + 6-piston caliper position
      r.hubNode.position.set(wx, wy, wz);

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
        const uFEndY = Math.max(-0.13, r.uFy + (upY - r.uFy) * 0.46 - 0.074);
        const uREndY = Math.max(-0.13, r.uRy + (upY - r.uRy) * 0.42 - 0.058);
        const loAnchorY = Math.max(-0.13, stubY - 0.010);
        const prAnchorY = Math.max(-0.13, stubY + 0.032);
        writeRod(
          wishbones, i * 4,
          r.uFx, r.uFy, r.uFz,
          r.uFx + (jointX - r.uFx) * 0.46, uFEndY, r.uFz + (wz - r.uFz) * 0.46 + 0.020,
        );
        writeRod(
          wishbones, i * 4 + 1,
          r.uRx, r.uRy, r.uRz,
          r.uRx + (jointX - r.uRx) * 0.42, uREndY, r.uRz + (wz - r.uRz) * 0.42 - 0.022,
        );
        writeRod(
          wishbones, i * 4 + 2,
          r.lFx, r.lFy, r.lFz,
          stubX, loAnchorY, stubZ,
        );
        writeRod(
          wishbones, i * 4 + 3,
          r.lRx, r.lRy, r.lRz,
          stubX, loAnchorY, stubZ,
        );
        writeRod(
          pushrods, i,
          r.prx, r.pry, r.prz,
          stubX, prAnchorY, stubZ,
        );
      } else if (dmg > 0.25) {
        // Bent/kinked corner: deterministic wishbone sag, toe/camber kink & bent upright tilt
        r.hubNode.visible = true;
        if (r.brokenStub) r.brokenStub.visible = false;
        const bend = (dmg - 0.25) / 0.75;
        r.hubNode.rotation.z = r.side * bend * 0.14;
        const uJx = jointX - r.side * 0.045 * bend;
        const uJy = upY - 0.038 * bend;
        const uJz = wz + 0.032 * bend * (r.front ? -1 : 1);
        const lJx = jointX + r.side * 0.022 * bend;
        const lJy = loY - 0.024 * bend;
        const lJz = wz - 0.026 * bend * (r.front ? -1 : 1);
        writeRod(wishbones, i * 4, r.uFx, r.uFy, r.uFz, uJx, uJy, uJz + 0.014 * bend);
        writeRod(wishbones, i * 4 + 1, r.uRx, r.uRy, r.uRz, uJx, uJy - 0.012 * bend, uJz - 0.012 * bend);
        writeRod(wishbones, i * 4 + 2, r.lFx, r.lFy, r.lFz, lJx, lJy, lJz + 0.010 * bend);
        writeRod(wishbones, i * 4 + 3, r.lRx, r.lRy, r.lRz, lJx, lJy - 0.010 * bend, lJz - 0.014 * bend);
        writeRod(pushrods, i, r.prx, r.pry, r.prz, jointX - r.side * 0.034 * bend, loY + 0.02 - 0.030 * bend, wz + 0.022 * bend);
      } else {
        // Pristine intact suspension geometry
        r.hubNode.visible = true;
        r.hubNode.rotation.z = 0;
        if (r.brokenStub) r.brokenStub.visible = false;
        // Upper V-wishbone (front & rear legs)
        writeRod(wishbones, i * 4, r.uFx, r.uFy, r.uFz, jointX, upY, wz);
        writeRod(wishbones, i * 4 + 1, r.uRx, r.uRy, r.uRz, jointX, upY, wz);
        // Lower V-wishbone (front & rear legs)
        writeRod(wishbones, i * 4 + 2, r.lFx, r.lFy, r.lFz, jointX, loY, wz);
        writeRod(wishbones, i * 4 + 3, r.lRx, r.lRy, r.lRz, jointX, loY, wz);
        // Diagonal pushrod (chassis rocker -> lower upright clevis)
        writeRod(pushrods, i, r.prx, r.pry, r.prz, jointX, loY + 0.02, wz);
      }
    }
    if (changed) {
      wishbones.instanceMatrix.needsUpdate = true;
      pushrods.instanceMatrix.needsUpdate = true;
    }
  };

  /** Build a full-detail rolling/bouncing 3D detached wheel clone with torn inboard hub stub
   *  for boot-time pooling in destruction.js (slot 0=FR, 1=FL, 2=RR, 3=RL). */
  group.userData.buildDetachedWheelClone = (slot = 0) => {
    const w = buildWheel(1);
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
  group.userData.placeCockpitEye = (camera, lateral = 0, longitudinal = 0, fov = 62, feel = null, horizonLock = 0) => {
    const shift = feel ? feel.headX : lateral * .24;
    const eyeY = .579 + (feel ? feel.headY : 0);
    const eyeZ = -.073 + (feel ? feel.headZ : longitudinal * .22);
    const tilt = .203 - (Math.min(85, Math.max(40, fov)) - 40) * .0039;
    camera.position.set(shift, eyeY, eyeZ).applyQuaternion(group.quaternion).add(group.position);
    const gazeX = feel ? shift : shift + lateral * 1.45;
    gaze.set(gazeX, eyeY - tilt * 30, eyeZ + 30)
      .applyQuaternion(group.quaternion).add(group.position);
    if (feel) {
      const hLock = Math.max(0, Math.min(1, horizonLock));
      _chassisUp.set(0, 1, 0).applyQuaternion(group.quaternion);
      camera.up.copy(_chassisUp).lerp(_worldUp, hLock).normalize();
      camera.lookAt(gaze);
      camera.up.set(0, 1, 0);
      if (feel.lookYaw) camera.rotateY(feel.lookYaw);
      if (feel.pitchOffset) camera.rotateX(feel.pitchOffset);
      if (feel.rollOffset) camera.rotateZ(feel.rollOffset);
    } else {
      camera.up.set(0, 1, 0);
      camera.lookAt(gaze);
    }
  };

  let lastWetness = -1;
  let lastTelTime = null;
  let drsOpen = 0;
  let prevShiftGear = null;
  let shiftPullSide = 0;
  let shiftPullTimer = 0;
  let helmetPitch = 0.025;
  let helmetYaw = 0;
  let helmetRoll = 0;
  let helmetJoltY = 0;
  let helmetJoltYVel = 0;
  let helmetJoltPitch = 0;
  let helmetJoltRoll = 0;
  let helmetCompInit = false;
  const _prevHelmetComp = new Float32Array(4);
  const _oledTireTemps = new Float32Array([22, 22, 22, 22]);
  const _oledExtra = {
    delta: null,
    lapTimeMs: null,
    tireTemps: _oledTireTemps,
    drs: false,
    tcActive: false,
    absActive: false,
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
    drs,
    tcActive = false,
    absActive = false,
    latG,
    lonG,
    offTrack = false,
    yellowFlag = false,
  } = {}) => {
    if (group.userData.staticReference) return;
    const rawDt = lastTelTime === null ? 0 : timeSec - lastTelTime;
    const telDt = rawDt > 0 ? Math.min(rawDt, 0.1) : 0;
    lastTelTime = timeSec;

    const cockpit = cameraMode === "cockpit";
    if (cockpit !== inCockpit) group.userData.setCockpitView(cockpit);
    if (scene?.userData) scene.userData.apexCockpit = cockpit;
    // A single pinhole camera would mask the apex with the narrow centre
    // post. A driver looking at the road sees around it with binocular vision.
    pillar.visible = !cockpit;
    wheelRig.visible = !cockpit || virtualWheel;
    // Positive left lock rotates counterclockwise from the driver's seat.
    // Drive the rim from the logged command plus subtle physics rack micro-kick
    // in cockpit view so kerb strikes & road texture read visually on the rim.
    const visualKick = cockpit && Number.isFinite(rackKick) ? rackKick : 0;
    steerWheel.rotation.z = -(rimAngle + visualKick);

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

    for (let i = 0; i < arms.length; ++i) {
      const { arm, upper, elbow, wristJoint, s, shoulder } = arms[i];
      arm.visible = wheelRig.visible;
      wristJoint.visible = wheelRig.visible;
      elbow.visible = wheelRig.visible;
      if (!arm.visible) continue;
      wrist.set(s * wristLocalX, wristLocalY, wristLocalZ)
        .multiplyScalar(wheelRig.scale.x)
        .applyQuaternion(steerWheel.quaternion)
        .applyQuaternion(wheelRig.quaternion)
        .add(wheelRig.position);
      wristJoint.position.copy(wrist);

      // Dynamic anatomical shoulder protraction when turning past ~45 deg so
      // the reaching arm stays naturally bent instead of snapping stiff.
      const crossPull = THREE.MathUtils.clamp((wrist.y - 0.34) * 2.2 - s * wrist.x * 1.4, -0.35, 1.0);
      _shPos.copy(shoulder);
      _shPos.z += crossPull * 0.036;
      _shPos.x -= s * Math.max(0, crossPull) * 0.022;
      _shPos.y += Math.max(0, crossPull) * 0.014;

      // Solve the elbow via analytical 2-bone IK with a lower, natural outward race-driver
      // elbow pole inside the tub so forearms converge organically onto the grips.
      reach.subVectors(wrist, _shPos);
      const d = Math.max(1e-4, reach.length());
      reach.divideScalar(d);
      const a = 0.365, b = 0.324;
      const clampedD = Math.min(d, a + b - 1e-4);
      const along = (a * a - b * b + clampedD * clampedD) / (2 * clampedD);
      const h = Math.sqrt(Math.max(0, a * a - along * along));
      pole.set(s * 1.06, wrist.y < 0.27 ? -0.58 : -0.74, -0.26);
      pole.addScaledVector(reach, -pole.dot(reach));
      if (pole.lengthSq() < 1e-5) pole.set(0, -1, 0);
      pole.normalize();
      const e = elbow.position.copy(_shPos).addScaledVector(reach, along).addScaledVector(pole, h);
      e.y = Math.max(wrist.y < 0.27 ? 0.205 : 0.184, e.y);
      e.x = THREE.MathUtils.clamp(e.x, -0.312, 0.312);

      // Align forearm dorsal +Y with natural radioulnar pronation/supination from the
      // rotated steering grip blended with the anatomical cockpit vertical axis.
      _handUp.set(s * 0.34, 0.94, 0)
        .applyQuaternion(steerWheel.quaternion)
        .applyQuaternion(wheelRig.quaternion);
      _carUp.set(s * 0.24, 0.97, 0);
      _handUp.multiplyScalar(0.68).addScaledVector(_carUp, 0.32);

      orientLimb(upper, _shPos.x, _shPos.y, _shPos.z, e.x, e.y, e.z, _carUp, pole);
      orientLimb(arm, e.x, e.y, e.z, wrist.x, wrist.y, wrist.z, _handUp, _carUp);
    }

    // Steer front non-spinning brake calipers & aero ducts smoothly with front wheel lock
    for (let i = 0; i < suspRigs.length; i++) {
      suspRigs[i].hubNode.rotation.y = wheelSteer?.[i] ?? (suspRigs[i].front ? steerAngle : 0);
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

    // Hide driver helmet & shoulders in cockpit view so camera never clips
    driverGroup.visible = !cockpit;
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

    if (wetness !== lastWetness) {
      lastWetness = wetness;
      const wet = THREE.MathUtils.clamp(wetness, 0, 1);
      mirrorWetUniform.value = wet;
      for (const p of painted) {
        p.clearcoatNormalScale?.setScalar(wet * 0.14);
        if (p.userData.dryCcRough !== undefined) {
          p.clearcoatRoughness = THREE.MathUtils.lerp(p.userData.dryCcRough, p.userData.wetCcRough, wet);
        }
      }
      for (const cg of [carbonGloss, haloCarbonMat]) {
        cg.clearcoatNormalScale?.setScalar(wet * 0.12);
        cg.clearcoatRoughness = THREE.MathUtils.lerp(
          cg.userData.dryCcRough ?? 0.10,
          cg.userData.wetCcRough ?? 0.045,
          wet,
        );
      }
    }

    if (cockpit) {
      // Volume cones render outside the car. Keep the projected light on
      // the pavement without showing the cone interior through the visor.
      headlightBeamGroup.visible = false;
    }
    renderMirrors(renderer, scene, timeSec, cockpit);

    // A change in lit lamp count or the limiter flash is the only reason
    // to upload new colours. The flash is brighter than a full progress bar.
    const flash = rpm >= 7200 && Math.sin(timeSec * 38) > 0;
    let lit = 0;
    while (lit < shiftThresholds.length && rpm >= shiftThresholds[lit]) lit++;
    const mask = flash ? shiftBar.count + 1 : lit;
    if (mask !== lastShiftMask) {
      for (let k = 0; k < shiftBar.count; k++) {
        const intensity = flash ? 4.2 : k < lit ? 2.6 : 0.05;
        const baseCol = flash ? shiftFlashColor : shiftColors[Math.floor(k / 5)];
        shiftBar.setColorAt(k, _tmpColor.copy(baseCol).multiplyScalar(intensity));
      }
      shiftBar.instanceColor.needsUpdate = true;
      lastShiftMask = mask;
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

    const rearSlip = Math.max(wheels?.[2]?.slipRatio ?? 0, wheels?.[3]?.slipRatio ?? 0);
    const tcCue = Boolean(tcActive || (throttle > 0.55 && speed > 6 && rearSlip > (isWet ? 0.16 : 0.22)));
    const absCue = Boolean(absActive || (anyPreLock && !locked));
    const drsLit = Boolean(drsActive && brake < 0.05);

    // Recessed FIA dash-brow Driver Warning / Marshal LED Light Strip (zero allocs, dirty-key gated)
    if (marshalBar) {
      const mRed = locked || rpm >= 7050;
      const mRedBlink = mRed && (!locked || Math.sin(timeSec * 36) > 0);
      const mYellow = Boolean(offTrack || yellowFlag || tcCue || absCue);
      const mGreen = drsLit;
      const mBlue = isWet && !mRed && !mYellow;
      const mKey = (mRed ? 1 : 0) | (mRedBlink ? 2 : 0) | (mYellow ? 4 : 0) | (mGreen ? 8 : 0) | (mBlue ? 16 : 0);
      if (mKey !== lastMarshalKey) {
        for (let k = 0; k < marshalBar.count; k++) {
          const isOuter = k === 0 || k === 4;
          const isCenter = k >= 1 && k <= 3;
          let base = marshalColors.idle;
          let amp = 0.025;
          if (mRed && mRedBlink && (isOuter || rpm >= 7200)) {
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

    // Throttled ~20 Hz live 512×256 MoTeC OLED telemetry update (gated to cockpit/tcam/grid/closeup views)
    const oledVisible = inCockpit || cameraMode === "cockpit" || cameraMode === "tcam" || cameraMode === "grid" || cameraMode === "closeup" || !cameraMode;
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
      oled.draw(rpm, speed, gear, brake, throttle, wetness, timeSec, unit, locked, anyPreLock, isWet, _oledExtra);
    }

    // Rear brake arrays, night running lights, wet-weather rain strobe, diffuser bounce & asymmetric tarmac wash
    const runningBase = headLevel > 0.3 ? 0.95 : 0.095;
    const brakeGlow = runningBase + brake * 5.8;
    const rainPulse = wetness > 0.35 ? (Math.sin(timeSec * 20) > 0 ? 4.6 : Math.max(0.55, runningBase)) : 0.0;
    brakeLightMat.emissiveIntensity = Math.max(brakeGlow, rainPulse * 0.72);
    rainStrobeMat.emissiveIntensity = Math.max(brakeGlow, rainPulse);
    const wetAmt = THREE.MathUtils.clamp(wetness, 0, 1);
    const nightAmt = THREE.MathUtils.clamp(headLevel, 0, 1);
    if (rearGlowWash) {
      const activeRear = wetAmt > 0.35 || brake > 0.15 || nightAmt > 0.3;
      if (activeRear) {
        const envBoost = Math.max(wetAmt, nightAmt);
        const rainGlow = wetAmt > 0.35 ? (rainPulse > 1.0 ? 0.18 : 0.06) * wetAmt : 0;
        const brkGlow = brake > 0.15 ? brake * (0.095 + 0.14 * envBoost) : 0;
        const nightGlow = nightAmt > 0.3 ? 0.075 * nightAmt : 0;
        const maxCap = envBoost > 0.3 ? 0.24 : 0.10;
        rearGlowWash.material.opacity = Math.min(maxCap, Math.max(rainGlow, brkGlow, nightGlow));
      } else {
        rearGlowWash.material.opacity = 0;
      }
    }
    const bounceBrake = brake > 0.05 ? brake * (0.055 + 0.055 * Math.max(wetAmt, nightAmt)) : 0;
    const bounceRain = wetAmt > 0.35 ? (rainPulse > 1.0 ? 0.085 : 0.028) * wetAmt : 0;
    const bounceNight = nightAmt > 0.3 ? 0.025 * nightAmt : 0;
    rearTaillightBounce.value = Math.min(0.11, Math.max(bounceBrake, bounceRain, bounceNight));

    // Exhaust thermal inner throat glow + synchronized twin nozzle Mach-diamond core jets
    const hotLoad = throttle * Math.max(0, (rpm - 4200) / 3400);
    const bf = backfire <= 0 ? 0 : backfire >= 1 ? 1 : backfire;
    exhaustInnerMat.emissiveIntensity = hotLoad * hotLoad * .74 + bf * 4.2;

    if (flameCones.length > 0) {
      const showFlame = bf > 0.015;
      flameGroup.visible = showFlame;
      if (showFlame) {
        const flickA = 0.86 + 0.20 * Math.sin(timeSec * 92) + 0.10 * Math.sin(timeSec * 157);
        const flickB = 0.86 + 0.20 * Math.cos(timeSec * 105) + 0.10 * Math.sin(timeSec * 173);
        const radScale = 0.72 + bf * 0.48;
        flameCones[0].scale.set(radScale, radScale, (0.45 + bf * 0.85) * flickA);
        flameCones[1].scale.set(radScale, radScale, (0.45 + bf * 0.85) * flickB);
        flameCones[0].rotation.z = timeSec * 19;
        flameCones[1].rotation.z = -timeSec * 23;
        flameInnerMat.opacity = Math.min(0.95, bf * 1.15);
      }
    }
  };

  /** Adjust nose laser DRL blades, headlamp projectors, night rear running lights & beam cones. */
  group.userData.setHeadlights = (intensity = 0) => {
    const v = Math.max(0, Math.min(1.5, intensity));
    headLevel = v;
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
    // Night-stint console backlight & micro-status LED boost (0.16 day -> 0.65 night, zero allocations!)
    const nightFactor = Math.min(1, v);
    for (let i = 0; i < consoleFaceMats.length; i++) {
      const fm = consoleFaceMats[i];
      if (fm.emissiveMap) fm.emissiveIntensity = 0.16 + nightFactor * 0.49;
    }
    if (consoleGlowCyanMatRef) consoleGlowCyanMatRef.emissiveIntensity = 0.72 + nightFactor * 0.85;
    if (consoleGlowAmberMatRef) consoleGlowAmberMatRef.emissiveIntensity = 0.68 + nightFactor * 0.80;
    syncRearBrakeLights();
  };

  // --- G. Static Wheels for Ghost Car (`withWheels = true`)
  if (withWheels) {
    // Static settle from vehicle.c, expressed in the lowered visual frame.
    const wheelCoords = [
      [-0.84, 0.02627, 1.30],
      [0.84, 0.02627, 1.30],
      [-0.84, 0.03690, -1.30],
      [0.84, 0.03690, -1.30],
    ];
    group.userData.updateSuspension(wheelCoords.map(([x, y, z]) => ({ x, y, z })));
    for (const [wx, wy, wz] of wheelCoords) {
      const w = buildWheel(opacity);
      w.position.set(wx, wy, wz);
      group.add(w);
    }
  }

  if (!translucent) {
    batchRigidParts(steerWheel);
    batchRigidParts(helmetRig);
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

  // Position the articulated driver before the first telemetry sample.
  group.userData.updateTelemetry();
  if (withWheels && translucent) {
    bakeReference(group, opacity, paintSolid, accentMat, brakeLightMat, rainStrobeMat);
  }
  return group;
}
