// Authentic Race-Day Trackside World Builder:
//   1. GPU people with jobs (cook, queue, eat, lean on the rope, climb the stands) who follow the nearest cars
//   2. Pit lane visuals (asphalt ribbon, 80 km/h speed gantries, Box #27 + animated pit crew)
//   3. Venues drawn from layout.items: camps, fan zones, car parks, medical bay. Every part can move and break
//   4. Trackside ops (LED jumbotrons, medical bay hardstanding)
// Zero PointLights, zero runtime material.needsUpdate, exact finite InstancedMesh boundingSpheres.

import * as THREE from "../vendor/three.module.js";
import { applyWorldAtmosphere, atmoCacheKey, WORLD_ATMO } from "./lighting.js";
import { createJumbotronKit } from "./info-boards.js";
import { CAR_SHEET, CARS, carShell, onSheet } from "./trackside-cars.js";
import { carSheet } from "./trackside-tex.js";
import { COLLIDER_KIND } from "./world-colliders.js";
import { roadH } from "./kerb-profile.js";
import { splitByMaterial } from "./mesh-split.js";
import { createParkedVehicle, takeVehicles, vehicleGeometry } from "./rescue-models.js";
import { nearStage } from "./people-near.js";
import { approachWindow, pickupWindow, walkRows } from "./concession-windows.js";
import { BOOTHS, TRUCKS, RETAIL, RETAIL_CELLS, retailPrint, outfitBooth, truckGalley, truckOrder } from "./trackside-retail.js";
import { CAMP_FRAG, CAMP_MAPS, CAMP_NORMAL, CAMP_VERT, campColor, campVert, loadCampMaps } from "./camp-look.js";
import { refineVenues } from "./camp-refine.js";
import { CELLS, SHEET } from "./camp-atlas.js";
import { CAMP_LAMPS, LAMPS_GLSL, setCampLamps, stepCampLamps } from "./camp-lamps.js";
import { LOW_PICTURES, startFirst } from "./loader.js";
import { PitStops } from "./pit-stops.js";
import { warmTyre } from "./pit-garage.js";
import { buildWheel } from "./car.js";

const REFLECT_CAR_LAYER = 28;

function makePrng(seed) {
  let s = (seed >>> 0) || 1;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

function finalizeInstanced(mesh, padRadius = 0) {
  mesh.userData.boundingSpherePad = padRadius;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  if (mesh.boundingSphere && Number.isFinite(mesh.boundingSphere.radius)) {
    mesh.boundingSphere.radius = Math.max(0.5, mesh.boundingSphere.radius + padRadius);
  }
  return mesh;
}

function makeCanvasTexture(w, h, drawFn, repeatX = 1, repeatY = 1) {
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext?.("2d");
  if (ctx) drawFn(ctx, w, h);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (repeatX !== 1 || repeatY !== 1) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
  }
  tex.anisotropy = 4;
  return tex;
}

/** Merge indexed or non-indexed BufferGeometries that share position/normal/uv (+ optional custom attributes). */
function mergeSimpleGeos(geos) {
  let totalVerts = 0;
  let totalIdx = 0;
  const hasColor = geos.some((g) => g.attributes.color);
  const hasPart = geos.some((g) => g.attributes.aWalkPart);
  const hasPivot = geos.some((g) => g.attributes.aWalkPivot);
  const hasCrewMeta = geos.some((g) => g.attributes.aCrewMeta);
  const hasCrewAnchor = geos.some((g) => g.attributes.aCrewAnchor);

  const normalized = geos.map((g) => {
    const pos = g.attributes.position;
    const count = pos.count;
    const idx = g.index ? g.index.array : null;
    totalVerts += count;
    totalIdx += idx ? idx.length : count;
    return { g, count, idx };
  });

  const posOut = new Float32Array(totalVerts * 3);
  const nrmOut = new Float32Array(totalVerts * 3);
  const uvOut = new Float32Array(totalVerts * 2);
  const colOut = hasColor ? new Float32Array(totalVerts * 3) : null;
  const partOut = hasPart ? new Float32Array(totalVerts * 4) : null;
  const pivOut = hasPivot ? new Float32Array(totalVerts * 3) : null;
  const crewMetaOut = hasCrewMeta ? new Float32Array(totalVerts * 4) : null;
  const crewAncOut = hasCrewAnchor ? new Float32Array(totalVerts * 3) : null;
  const idxOut = totalVerts > 65535 ? new Uint32Array(totalIdx) : new Uint16Array(totalIdx);

  let vOff = 0;
  let iOff = 0;
  for (const { g, count, idx } of normalized) {
    posOut.set(g.attributes.position.array, vOff * 3);
    if (g.attributes.normal) {
      nrmOut.set(g.attributes.normal.array, vOff * 3);
    } else {
      for (let i = 0; i < count; i++) nrmOut[(vOff + i) * 3 + 1] = 1;
    }
    if (g.attributes.uv) {
      uvOut.set(g.attributes.uv.array, vOff * 2);
    }
    if (colOut) {
      if (g.attributes.color) {
        colOut.set(g.attributes.color.array, vOff * 3);
      } else {
        colOut.fill(1, vOff * 3, (vOff + count) * 3);
      }
    }
    if (partOut && g.attributes.aWalkPart) {
      partOut.set(g.attributes.aWalkPart.array, vOff * 4);
    }
    if (pivOut && g.attributes.aWalkPivot) {
      pivOut.set(g.attributes.aWalkPivot.array, vOff * 3);
    }
    if (crewMetaOut && g.attributes.aCrewMeta) {
      crewMetaOut.set(g.attributes.aCrewMeta.array, vOff * 4);
    }
    if (crewAncOut && g.attributes.aCrewAnchor) {
      crewAncOut.set(g.attributes.aCrewAnchor.array, vOff * 3);
    }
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
  out.setAttribute("position", new THREE.BufferAttribute(posOut, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nrmOut, 3));
  out.setAttribute("uv", new THREE.BufferAttribute(uvOut, 2));
  if (colOut) out.setAttribute("color", new THREE.BufferAttribute(colOut, 3));
  if (partOut) out.setAttribute("aWalkPart", new THREE.BufferAttribute(partOut, 4));
  if (pivOut) out.setAttribute("aWalkPivot", new THREE.BufferAttribute(pivOut, 3));
  if (crewMetaOut) out.setAttribute("aCrewMeta", new THREE.BufferAttribute(crewMetaOut, 4));
  if (crewAncOut) out.setAttribute("aCrewAnchor", new THREE.BufferAttribute(crewAncOut, 3));
  out.setIndex(new THREE.BufferAttribute(idxOut, 1));
  out.computeBoundingSphere();
  return out;
}

/** Build a finite tapered cylinder strut between (x0,y0,z0) and (x1,y1,z1). */
function makeStrutGeo(x0, y0, z0, x1, y1, z1, r = 0.04, segs = 7) {
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  const len = Math.max(1e-4, Math.hypot(dx, dy, dz));
  const geo = new THREE.CylinderGeometry(r * 0.88, r, len, segs);
  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3(dx / len, dy / len, dz / len);
  const q = new THREE.Quaternion().setFromUnitVectors(up, dir);
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5),
    q,
    new THREE.Vector3(1, 1, 1)
  );
  geo.applyMatrix4(m);
  return geo;
}

const TAU = Math.PI * 2;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const clampN = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const mixN = (a, b, t) => a + (b - a) * t;

// =============================================================================
// 2. GPU PEOPLE WITH SOMETHING TO DO
//
// One instanced mesh per venue and detail level. The skeleton is the one crowd-life.js uses, and the poses are
// short looping clips in a small float texture, so a cook here bends the same joints as the live cook who takes
// over when you are close. The vertex shader adds what cannot be baked: following cars, cheering, ducking,
// walking a checked lane, and getting out of the way.
// =============================================================================

const RIG = { HIP_H: 0.05, HIP_X: 0.09, THIGH: 0.40, SHIN: 0.45, WAIST: 0.06, NECK: 0.48, SH_X: 0.19, SH_Y: 0.42, UARM: 0.28, FARM: 0.29 };
const CH = ["SB", "SR", "SY", "HP", "HY", "LR", "LA", "LE", "RR", "RA", "RE", "HL", "KL", "HR", "KR", "BOB", "RP", "HA", "LT", "RT"];
const STAND0 = { LA: 0.09, RA: 0.09, LE: 0.16, RE: 0.16, HL: 0.03, HR: 0.03, KL: 0.06, KR: 0.06 };
const SITTING = { HL: 1.45, HR: 1.45, KL: 1.50, KR: 1.50, HA: 0.10 };
const LOUNGE = { HL: 1.30, KL: 1.15, HR: 1.30, KR: 1.05, SB: -0.22, HA: 0.12, HP: 0.14 };
const HANG = { LR: 0.05, LA: 0.10, LE: 0.22, RR: 0.05, RA: 0.10, RE: 0.22 };
const HIPS = { LR: -0.59, LA: 0.27, LE: 1.67, LT: 0.14 };
const TONGS = { RR: 0.52, RA: -0.14, RE: 0.77, RT: 0.12 };
const CROSS = { LR: 0.42, LA: 0.04, LE: 1.69, LT: 1.28, RR: 0.34, RA: 0.04, RE: 1.50, RT: 1.32 }; // level forearms, the left one on top
const DRINK_DOWN = { RR: 0.25, RA: 0.12, RE: 1.35, RT: 0.25 };
const DRINK_UP = { RR: 1.45, RA: 0.30, RE: 2.15, RT: 0.75, HP: -0.10 };

const CHAT_KEYS = [
  [0, { ...HANG, ...HIPS }],
  [1.0, { ...HIPS, RR: 0.55, RE: 1.35, RT: 0.3, HP: 0.05, HY: 0.1 }],
  [1.6, { ...HIPS, RR: 0.75, RE: 1.05, RA: 0.25, HP: -0.03 }],
  [2.3, { ...HIPS, RR: 0.5, RE: 1.45, RT: 0.4, HP: 0.08 }],
  [3.4, { ...HIPS, RR: 0.1, RE: 0.3 }],
  [4.6, { ...HIPS, RR: 0.08, RE: 0.25, SR: 0.03, HY: -0.15 }],
];

// The camp host reaches down to a cooler, the server over a low table.
// At the taller food counter gesture above the worktop with the inside
// arm. Keep the outside hand clear of the live pickup clerk and till.
const INVITE = { RR: -0.14, RA: 0.09, RE: 0.18, LR: 0.12, LA: 0.10, LE: 2.22, LT: 0.49 };
const LISTEN = { LR: -0.13, LA: 0.09, LE: 0.18, RR: 0.11, RA: 0.10, RE: 2.29, RT: 0.42 };
/** Named clips: length in seconds, samples, and key poses. Everything not named stays at its rest value. */
const CLIPS = [
  ["idle", 7.0, 14, [[0, { ...HANG, SR: 0.02, HA: 0.03 }], [2.6, { ...HANG, SR: -0.03, HA: 0.02, KL: 0.14, HL: 0.08, HY: 0.1 }], [5.0, { ...HANG, SR: 0.03, KR: 0.14, HR: 0.08, HY: -0.12 }]]],
  ["cross", 8.0, 12, [[0, { ...CROSS, SB: -0.03 }], [3, { ...CROSS, SB: -0.05, SR: 0.03, HY: 0.15 }], [6, { ...CROSS, SB: -0.02, SR: -0.02, HY: -0.1 }]]],
  ["chat", 6.0, 24, CHAT_KEYS],
  ["cup", 9.0, 36, [[0, { LR: 0.05, LE: 0.25, ...DRINK_DOWN }], [3.6, { LR: 0.05, LE: 0.25, ...DRINK_DOWN, HY: 0.2 }], [4.4, { LR: 0.05, LE: 0.25, ...DRINK_UP }], [5.4, { LR: 0.05, LE: 0.25, ...DRINK_UP }], [6.2, { LR: 0.05, LE: 0.25, ...DRINK_DOWN }]]],
  ["walk", 1.0, 12, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((k) => {
    const a = (k / 12) * TAU, s = Math.sin(a), c = Math.cos(a);
    return [k / 12, { SB: 0.04, SY: s * 0.07, HL: 0.10 + s * 0.42, HR: 0.10 - s * 0.42, KL: 0.12 + 0.62 * Math.max(0, c) * (c > 0 ? 1 : 0), KR: 0.12 + 0.62 * Math.max(0, -c), LR: -s * 0.42, RR: s * 0.42, LE: 0.30 + 0.12 * -s, RE: 0.30 + 0.12 * s, LA: 0.08, RA: 0.08 }];
  })],
  ["run", 0.66, 12, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((k) => {
    const a = (k / 12) * TAU, s = Math.sin(a), c = Math.cos(a);
    return [(k / 12) * 0.66, { SB: 0.20, SY: s * 0.16, HL: 0.28 + s * 0.78, HR: 0.28 - s * 0.78, KL: 0.35 + 1.25 * Math.max(0, c), KR: 0.35 + 1.25 * Math.max(0, -c), LR: 0.10 - s * 0.85, RR: 0.10 + s * 0.85, LE: 1.45, RE: 1.45, LA: 0.14, RA: 0.14, HP: -0.10 }];
  })],
  ["grill", 24, 96, [
    [0, { ...HIPS, ...TONGS, SB: 0.10, HP: 0.42 }], [1.6, { ...HIPS, ...TONGS, RR: 0.60, RE: 0.62, SB: 0.14, HP: 0.45, SY: 0.12 }], [2.2, { ...HIPS, RR: 0.48, RE: 1.51, RT: 0.39, SB: 0.10, HP: 0.35 }], [2.7, { ...HIPS, ...TONGS, SB: 0.12, HP: 0.42 }],
    [3.6, { ...HIPS, ...TONGS, RR: 0.62, RE: 0.60, SB: 0.14, HP: 0.45, SY: -0.10 }], [4.2, { ...HIPS, RR: 0.48, RE: 1.51, RT: 0.39, SB: 0.10, HP: 0.35 }], [4.8, { ...HIPS, ...TONGS, SB: 0.12, HP: 0.42, SY: -0.15 }],
    [7, { ...HIPS, ...DRINK_DOWN, HP: 0.12, HY: -0.35 }], [11, { ...HIPS, ...DRINK_DOWN, HP: 0.10, HY: 0.30, SR: 0.03 }], [13, { ...HIPS, ...TONGS, SB: 0.10, HP: 0.40 }], [15, { LR: 0.75, LE: 0.85, LT: 0.2, RR: 0.55, RE: 0.72, SB: 0.24, HP: 0.45 }], [18, { ...HIPS, ...TONGS, SY: 0.2, SB: 0.12, HP: 0.42 }], [20, { ...HIPS, RR: 0.48, RE: 1.51, RT: 0.39, SB: 0.10, HP: 0.35 }],
  ]],
  ["chop", 8.0, 64, [...Array.from({ length: 20 }, (_, k) => [k * 0.28, { SB: 0.14, HP: 0.60, RR: 0.53, RA: 0.32, RE: 1.05 + (k % 2 ? 0.13 : -0.12), RT: 1.02, LR: 0.37, LE: 0.79, LT: 0.33, SY: k * 0.006 }]), [6.2, { SB: 0.16, HP: 0.5, RR: 0.8, RA: 0.2, RE: 0.6, LR: 0.75, LE: 0.65, SY: -0.35 }], [7.2, { SB: 0.12, HP: 0.45, RR: 0.5, RE: 0.95, LR: 0.4, LE: 0.85 }]]],
  ["serve", 12, 60, [[0, { SB: 0.12, HP: 0.45, RR: 0.51, RA: 0.03, RE: 0.86, RT: 0.38, LR: 0.27, LA: 0.06, LE: 1.21, LT: 0.35 }], [1.6, { SB: 0.18, HP: 0.5, RR: 0.75, RE: 0.6, SY: 0.25, LR: 0.27, LE: 1.21, LT: 0.35 }], [2.6, { SB: 0.12, HP: 0.45, RR: 0.45, RE: 1.1, RT: 0.4, LR: 0.27, LE: 1.21, LT: 0.35 }], [4.2, { SB: 0.18, HP: 0.45, RR: 0.8, RE: 0.55, SY: -0.2, LR: 0.27, LE: 1.21, LT: 0.35 }], [5.8, { SB: 0.12, HP: 0.40, RR: 0.4, RE: 1.1, LR: 0.4, LE: 1.0, LT: 0.3 }], [7.0, { SB: 0.12, HP: 0.05, RR: 0.4, RE: 1.0, LR: 1.05, LE: 0.25, LT: 0.4 }], [8.2, { SB: 0.10, HP: 0.0, RR: 0.4, RE: 1.0, LR: 1.05, LE: 0.25, LT: 0.4 }], [9.2, { HP: 0.02, RR: 0.35, RE: 1.0, LR: 0.35, LE: 1.0, HY: 0.2 }], [11, { HP: 0.05, RR: 0.3, RE: 0.9, LR: 0.3, LE: 0.9, HY: -0.15 }]]],
  ["host", 16, 64, [[0, { ...HANG, ...HIPS, HY: 0.2 }], [3, { ...HANG, ...HIPS, HY: -0.25 }], [5.0, { SB: 0.85, HL: 0.62, HR: 0.58, KL: 0.80, KR: 0.75, HP: 0.25, RR: 1.10, RE: 0.05, LR: 0.7, LE: 0.6 }], [6.2, { SB: 0.88, HL: 0.64, HR: 0.60, KL: 0.82, KR: 0.78, HP: 0.25, RR: 1.15, RE: 0.10, LR: 0.7, LE: 0.6 }], [7.2, { SB: 0.06, RR: 0.5, RE: 1.0, LR: 0.1, LE: 0.4 }], [8.2, { SB: 0.08, RR: 1.10, RA: -0.13, RE: 0.11, RT: 0.61 }], [9.6, { SB: 0.06, RR: 1.05, RA: -0.10, RE: 0.15, RT: 0.5 }], [11, { ...HANG, ...HIPS, HY: 0.1 }]]],
  ["queue", 11, 33, [[0, { ...HANG }], [2.4, { ...HANG, SR: -0.04, KL: 0.18, HL: 0.10, HY: 0.45 }], [4.2, { ...HANG, SR: 0.02, HY: 0.0 }], [5.4, { ...CROSS, SB: -0.03 }], [8.2, { ...CROSS, SB: -0.02, HY: -0.5 }], [9.6, { ...HANG, KR: 0.18, HR: 0.10, SR: 0.04 }]]],
  ["eatstand", 7.0, 35, [[0, { SB: 0.06, HP: 0.12, LR: 0.19, LA: -0.05, LE: 1.21, LT: 0.26, RR: 0.35, RE: 1.5, RT: 0.4 }], [2.2, { SB: 0.06, HP: 0.25, LR: 0.19, LA: -0.05, LE: 1.21, LT: 0.26, RR: 0.35, RE: 1.4, RT: 0.5 }], [3.0, { SB: 0.08, HP: 0.10, LR: 0.20, LE: 1.21, LT: 0.26, RR: 1.45, RA: 0.36, RE: 2.24, RT: 0.95 }], [4.0, { SB: 0.08, HP: 0.12, LR: 0.20, LE: 1.21, LT: 0.26, RR: 1.45, RA: 0.36, RE: 2.24, RT: 0.95 }], [5.0, { SB: 0.05, HP: 0.05, LR: 0.19, LA: -0.05, LE: 1.21, LT: 0.26, RR: 0.35, RE: 1.4, RT: 0.4 }]]],
  ["sitEat", 10, 50, [[0, { ...SITTING, SB: 0.22, HP: 0.35, LR: 0.35, LA: 0.18, LE: 1.71, LT: 0.24, RR: 0.48, RA: 0.12, RE: 1.65, RT: 0.35 }], [2.6, { ...SITTING, SB: 0.24, HP: 0.42, LR: 0.38, LA: 0.18, LE: 1.66, LT: 0.24, RR: 0.55, RA: 0.12, RE: 1.55, RT: 0.35 }], [3.4, { ...SITTING, SB: 0.26, HP: 0.18, LR: 0.46, LA: 0.20, LE: 1.70, LT: 0.30, RR: 1.40, RA: -0.06, RE: 2.25, RT: 0.70 }], [4.6, { ...SITTING, SB: 0.26, HP: 0.20, LR: 0.46, LA: 0.20, LE: 1.70, LT: 0.30, RR: 1.40, RA: -0.06, RE: 2.25, RT: 0.70 }], [5.6, { ...SITTING, SB: 0.18, HP: 0.05, HY: 0.45, LR: 0.38, LA: 0.18, LE: 1.66, LT: 0.24, RR: 0.5, RA: 0.12, RE: 1.62, RT: 0.35 }], [8.4, { ...SITTING, SB: 0.16, HP: 0.02, HY: 0.5, LR: 0.38, LA: 0.18, LE: 1.66, LT: 0.24, RR: 0.62, RA: 0.2, RE: 1.35, RT: 0.3 }]]],
  ["sitTalk", 9.0, 36, [[0, { ...SITTING, SB: 0.14, LR: 0.45, LA: 0.18, LE: 1.55, LT: 0.4, RR: 0.42, RA: 0.14, RE: 1.58, RT: 0.35, HY: -0.4 }], [2.2, { ...SITTING, SB: 0.08, LR: 0.45, LA: 0.18, LE: 1.55, LT: 0.4, RR: 0.85, RA: 0.25, RE: 1.25, RT: 0.1, HY: -0.45, HP: -0.05 }], [3.2, { ...SITTING, SB: 0.12, LR: 0.45, LA: 0.18, LE: 1.55, LT: 0.4, RR: 0.6, RA: 0.15, RE: 1.55, RT: 0.3, HY: -0.4 }], [5.2, { ...SITTING, SB: 0.16, LR: 0.45, LA: 0.18, LE: 1.55, LT: 0.4, ...DRINK_UP }], [6.2, { ...SITTING, SB: 0.14, LR: 0.45, LA: 0.18, LE: 1.55, LT: 0.4, ...DRINK_UP }], [7.4, { ...SITTING, SB: 0.14, LR: 0.45, LA: 0.18, LE: 1.55, LT: 0.4, RR: 0.42, RA: 0.14, RE: 1.58, RT: 0.35, HY: 0.2 }]]],
  ["chair", 14, 42, [[0, { ...LOUNGE, LR: -0.21, LA: 0.30, LE: 1.33, LT: 0.42, RR: -0.20, RA: 0.20, RE: 1.36, RT: 0.10 }], [5.5, { ...LOUNGE, LR: -0.21, LA: 0.30, LE: 1.33, LT: 0.42, RR: -0.20, RA: 0.20, RE: 1.36, RT: 0.10, HY: 0.25 }], [6.6, { ...LOUNGE, LR: -0.21, LA: 0.30, LE: 1.33, LT: 0.42, RR: 1.05, RA: 0.25, RE: 2.25, RT: 0.7, HP: 0.02 }], [7.8, { ...LOUNGE, LR: -0.21, LA: 0.30, LE: 1.33, LT: 0.42, RR: 1.05, RA: 0.25, RE: 2.25, RT: 0.7, HP: 0.02 }], [9, { ...LOUNGE, LR: -0.21, LA: 0.30, LE: 1.33, LT: 0.42, RR: -0.20, RA: 0.20, RE: 1.36, RT: 0.10, HY: -0.2 }]]],
  ["rope", 9.0, 27, [[0, { SB: 0.16, LR: 0.62, LA: 0.18, LE: 0.55, RR: 0.62, RA: 0.18, RE: 0.55, KL: 0.10, HL: 0.02 }], [3.4, { SB: 0.20, LR: 0.66, LA: 0.18, LE: 0.55, RR: 0.66, RA: 0.18, RE: 0.55, SR: 0.03, KR: 0.20, HR: 0.12, HY: 0.35 }], [6.4, { SB: 0.17, LR: 0.63, LA: 0.18, LE: 0.55, RR: 0.63, RA: 0.18, RE: 0.55, SR: -0.03, KL: 0.18, HL: 0.10, HY: -0.4 }]]],
  ["toss", 4.4, 44, [[0, { RR: 0.75, RE: 1.35, LR: 0.7, LE: 1.4, KL: 0.15, KR: 0.15, HL: 0.1, HR: 0.1 }], [0.6, { SY: 0.45, SB: -0.08, RR: 2.75, RA: 0.44, RE: 1.55, LR: 1.09, LE: 0.67, LT: 0.6, HR: -0.12, KR: 0.25 }], [0.85, { SY: -0.35, SB: 0.18, RR: 1.80, RA: -0.15, RE: 0.5, RT: 0.3, LR: 0.2, LE: 0.6, HL: 0.25, KL: 0.2 }], [1.3, { SY: -0.15, SB: 0.10, RR: 0.6, RE: 0.4, LR: 0.2, LE: 0.5 }], [2.9, { RR: 0.72, RE: 1.3, LR: 0.72, LE: 1.3, KL: 0.25, KR: 0.25, HL: 0.16, HR: 0.16, RT: 0.26, LT: 0.23 }], [3.95, { SB: 0.05, RR: 0.9, RE: 1.2, LR: 0.9, LE: 1.2, RT: 0.26, LT: 0.23, KL: 0.3, KR: 0.3, HL: 0.2, HR: 0.2 }], [4.18, { SB: 0.08, RR: 0.72, RE: 1.42, LR: 0.72, LE: 1.42, RT: 0.26, LT: 0.23, KL: 0.35, KR: 0.35, HL: 0.22, HR: 0.22 }]]],
  ["phone", 8.0, 16, [[0, { ...HIPS, RR: 0.62, RA: 0.05, RE: 1.55, RT: 0.45, HP: 0.42, SB: 0.05 }], [4, { ...HIPS, RR: 0.66, RA: 0.05, RE: 1.50, RT: 0.45, HP: 0.38, SB: 0.05, SR: 0.03, KL: 0.15, HL: 0.08 }]]],
  // reactions: the upper body only, laid over whatever the legs are doing
  ["rCheer", 0.9, 9, [[0, { SB: -0.08, LR: 2.55, LA: 0.40, LE: 0.55, RR: 2.60, RA: 0.40, RE: 0.55, HP: -0.12 }], [0.45, { SB: -0.02, LR: 2.80, LA: 0.30, LE: 0.20, RR: 2.85, RA: 0.30, RE: 0.20, HP: -0.15 }]]],
  ["rClap", 0.42, 6, [[0, { SB: 0.02, LR: 0.92, LA: 0.10, LE: 1.25, LT: 0.18, RR: 0.92, RA: 0.10, RE: 1.25, RT: 0.18 }], [0.21, { SB: 0.03, LR: 0.95, LA: 0.06, LE: 1.28, LT: 0.62, RR: 0.95, RA: 0.06, RE: 1.28, RT: 0.62 }]]],
  ["rPoint", 2.4, 8, [[0, { LR: 0.05, LA: 0.1, LE: 0.25, RR: 1.52, RA: 0.05, RE: 0.04, HP: -0.02 }], [1.2, { LR: 0.05, LA: 0.1, LE: 0.25, RR: 1.58, RA: 0.08, RE: 0.10, HP: -0.02 }]]],
  ["rFilm", 3.0, 8, [[0, { LR: 1.12, LA: 0.02, LE: 1.10, LT: 0.42, RR: 1.12, RA: 0.02, RE: 1.10, RT: 0.42, HP: 0.02 }], [1.5, { LR: 1.15, LA: 0.02, LE: 1.08, LT: 0.42, RR: 1.15, RA: 0.02, RE: 1.08, RT: 0.42, HP: 0.0 }]]],
  ["rFist", 0.8, 8, [[0, { LR: 0.1, LA: 0.1, LE: 0.3, RR: 2.40, RA: 0.20, RE: 1.30, SB: -0.03, HP: -0.08 }], [0.4, { LR: 0.1, LA: 0.1, LE: 0.3, RR: 2.85, RA: 0.15, RE: 0.20, SB: -0.05, HP: -0.10 }]]],
  ["rWave", 1.1, 9, [[0, { LR: 0.05, LA: 0.1, LE: 0.25, RR: 2.65, RA: 0.05, RE: 0.55, HP: -0.05 }], [0.55, { LR: 0.05, LA: 0.1, LE: 0.25, RR: 2.65, RA: 0.60, RE: 0.55, HP: -0.05 }]]],
  ["rHead", 3.0, 6, [[0, { LR: 2.05, LA: 0.55, LE: 2.25, LT: 0.6, RR: 2.05, RA: 0.55, RE: 2.25, RT: 0.6, SB: 0.05, HP: 0.05 }], [1.5, { LR: 2.0, LA: 0.55, LE: 2.25, LT: 0.6, RR: 2.0, RA: 0.55, RE: 2.25, RT: 0.6, SB: 0.08, HP: 0.12 }]]],
  ["rDuck", 1.0, 4, [[0, { SB: 0.75, HP: 0.45, HL: 1.45, HR: 1.30, KL: 2.05, KR: 1.90, LR: 2.20, LA: 0.35, LE: 2.30, LT: 0.7, RR: 2.20, RA: 0.35, RE: 2.30, RT: 0.7 }]]],
  // On the narrow deck keep the off hand down. A hip pose would
  // have to match the width of each apron to actually make contact.
  ["galley", 8.0, 24, [
    [0, { ...HANG, HP: 0.29, HY: 0.02 }],
    [0.8, { ...HANG, HP: 0.32, HY: 0.13, SB: 0.03, RR: -0.24, RE: 0.43, RT: 0.22 }],
    [1.7, { ...HANG, HP: 0.42, HY: 0.18, SB: 0.078, RR: -0.16, RE: 0.56, RT: 0.27 }],
    [2.4, { ...HANG, HP: 0.25, HY: 0.12, SB: 0.052, RR: -0.21, RE: 0.48, RT: 0.18 }],
    [3.4, { ...HANG, HP: 0.27, HY: 0.03 }],
    [5.3, { ...HANG, HP: 0.21, HY: -0.34, SR: 0.026, KR: 0.12, HR: 0.08 }],
    [6.7, { ...HANG, HP: 0.25, HY: -0.17, SB: 0.06 }],
  ]],
  ["hatch", 9.5, 22, [
    [0, { ...HANG, HP: 0.29, HY: -0.08 }], [1.7, { ...HANG, HP: 0.38, HY: -0.22, SB: 0.083 }],
    [3.1, { ...HANG, HP: 0.27, HY: -0.09, SB: 0.045 }], [3.6, { ...HANG, HP: 0.36, HY: -0.08 }],
    [4.1, { ...HANG, HP: 0.25, HY: -0.04 }], [6.1, { ...HANG, HP: 0.19, HY: 0.29, SR: 0.033 }],
    [7.3, { ...HANG, HP: 0.24, HY: 0.11, SR: 0.02, KL: 0.12, HL: 0.08 }],
  ]],
  ["deskHost", 14.7, 60, [
    [0, { ...INVITE, HY: 0.15, SY: 0.08 }], [2.5, { ...INVITE, HP: 0.12, HY: 0.25, SY: 0.11 }],
    [3.5, { ...INVITE, LR: 0.86, LE: 1.22, LT: 0.23, HY: 0.47, SB: 0.035, SY: 0.16 }],
    [4.22, { ...INVITE, LR: 0.97, LE: 1.09, LT: 0.25, HY: 0.16, SY: 0.16 }],
    [5.46, { ...INVITE, LR: 0.15, LE: 2.13, HP: 0.09 }], [6.4, { ...INVITE, HY: 0.19 }],
    [9.3, { ...INVITE, HY: -0.44, SY: -0.1 }], [11.1, { ...INVITE, HY: -0.28, HP: 0.24, SB: 0.044 }],
    [12.5, { ...INVITE, LR: 0.48, LE: 1.94, HY: -0.12 }], [13.1, { ...INVITE, LR: 0.44, LE: 1.80, HY: 0.07 }],
  ]],
  ["deskClerk", 11.4, 54, [
    [0, { ...HANG, RR: -0.15, HY: -0.12 }], [1.85, { ...HANG, RR: -0.16, HY: 0.25, HP: 0.19 }],
    [3.15, { ...HANG, RR: -0.13, HY: -0.14, HP: 0.06 }],
    [3.72, { ...LISTEN, RR: -0.76, RE: 1.42, RT: 0.18, HY: -0.22 }],
    [4.22, { ...LISTEN, RR: -0.72, RE: 2.43, RT: 0.61, HY: -0.32 }],
    [4.78, { ...LISTEN, HY: -0.34, HP: 0.08 }],
    [5.52, { ...LISTEN, RR: 0.63, RE: 1.55, HP: 0.13, HY: -0.15 }],
    [6.13, { ...LISTEN, HY: -0.43, HP: 0.036, SY: -0.08 }],
    [7.95, { ...LISTEN, HY: -0.34, RR: 0.84, RE: 1.46, RT: 0.56, SY: -0.17 }],
    [8.56, { ...LISTEN, HY: -0.21, RR: 0.79, RE: 1.31, RT: 0.47, SY: -0.12 }],
    [9.36, { ...LISTEN, HY: -0.11, HP: 0.15 }],
    [9.86, { ...LISTEN, RR: -0.72, RE: 2.43, RT: 0.61, HY: -0.14 }],
    [10.38, { ...LISTEN, RR: -0.76, RE: 1.42, RT: 0.18, HY: -0.21 }],
    [10.97, { ...HANG, RR: -0.14, HY: -0.23 }],
  ]],
];
let _clipTex = null;
const CLIP_AT = {};
/** Bake the clips: 5 texels a frame, eased between keys, looping. */
function poseTexture() {
  if (_clipTex) return _clipTex;
  let rows = 0;
  for (const c of CLIPS) { CLIP_AT[c[0]] = { row: rows, n: c[2], dur: c[1] }; rows += c[2]; }
  const d = new Float32Array(rows * 5 * 4);
  let r = 0;
  for (const [name, dur, n, keys] of CLIPS) {
    const cyc = name === "walk" || name === "run";
    for (let f = 0; f < n; f++, r++) {
      const t = (f / n) * dur;
      let i = keys.length - 1;
      while (i > 0 && keys[i][0] > t + 1e-6) i--;
      const a = keys[i], b = keys[(i + 1) % keys.length], tb = i + 1 < keys.length ? b[0] : dur;
      let u = clamp01((t - a[0]) / Math.max(1e-6, tb - a[0]));
      if (!cyc) u = u * u * (3 - 2 * u);
      CH.forEach((c, k) => { const v = (q) => q[1][c] ?? STAND0[c] ?? 0; d[r * 20 + k] = mixN(v(a), v(b), u); });
    }
  }
  _clipTex = new THREE.DataTexture(d, 5, rows, THREE.RGBAFormat, THREE.FloatType);
  _clipTex.needsUpdate = true;
  return _clipTex;
}
poseTexture();

// Vertex slots of colour and optional geometry
const G_HIPS = 0, G_TORSO = 1, G_HEAD = 2, G_ARML = 3, G_ARMR = 4, G_LEGL = 5, G_LEGR = 6;
const C_SHIRT = 0, C_PANTS = 1, C_SKIN = 2, C_HAIR = 3, C_SHOE = 4, C_HAT = 5, C_WHITE = 6, C_BLACK = 7, C_SLEEVE = 8, C_SHIN = 9, C_STEEL = 10, C_CUP = 11, C_APRON = 12;
const V_CAP = 1, V_BRIM = 2, V_LONG = 3, V_BEANIE = 4;
const P_NONE = 0, P_TONGS = 1, P_CUP = 2, P_PHONE = 3, P_PLATE = 4, P_KNIFE = 5, P_FLAG = 6, P_BALL = 7;

/** low: false = close up, true = across the road, 2 = a figure a few pixels wide, and everybody's shadow. */
function personGeometry(low) {
  const p = [], n = [], b = [], idx = [];
  const v = (x, y, z, nx, ny, nz, g, flex, col, vari = 0) => { const l = Math.hypot(nx, ny, nz) || 1; p.push(x, y, z); n.push(nx / l, ny / l, nz / l); b.push(g, flex, col, vari); return p.length / 3 - 1; };
  // rings: [y, rx, rz, cx, cz, flex, slot]
  const tube = (g, rings, sides, vari = 0, capA = true, capB = true) => {
    for (let i = 0; i + 1 < rings.length; i++) {
      const A = rings[i], B = rings[i + 1], ids = [];
      for (const R of [A, B]) for (let k = 0; k <= sides; k++) {
        const a = (k / sides) * TAU + Math.PI / sides, c = Math.cos(a), s = Math.sin(a), q = R === A ? i : i + 1;
        const P0 = rings[Math.max(0, q - 1)], P1 = rings[Math.min(rings.length - 1, q + 1)], dr = (P1[1] - P0[1]) / ((P1[0] - P0[0]) || 1e-3);
        const nx = c / Math.max(0.01, R[1]), nz = s / Math.max(0.01, R[2]), nl = Math.hypot(nx, nz) || 1; // outward, tilted only by the slope
        ids.push(v(R[3] + c * R[1], R[0], R[4] + s * R[2], nx / nl, clampN(-dr, -0.6, 0.6), nz / nl, g, R[5], B[6], vari));
      }
      const w = sides + 1, up = B[0] > A[0];
      for (let k = 0; k < sides; k++) up ? idx.push(ids[k], ids[k + w], ids[k + w + 1], ids[k], ids[k + w + 1], ids[k + 1]) : idx.push(ids[k], ids[k + w + 1], ids[k + w], ids[k], ids[k + 1], ids[k + w + 1]);
    }
    for (const [on, R, top] of [[capA, rings[0], rings[0][0] > rings[1][0]], [capB, rings[rings.length - 1], rings[rings.length - 1][0] > rings[rings.length - 2][0]]]) {
      if (!on || R[1] < 0.012) continue;
      const c0 = v(R[3], R[0], R[4], 0, top ? 1 : -1, 0, g, R[5], R[6], vari), rim = [];
      for (let k = 0; k < sides; k++) { const a = (k / sides) * TAU + Math.PI / sides; rim.push(v(R[3] + Math.cos(a) * R[1], R[0], R[4] + Math.sin(a) * R[2], 0, top ? 1 : -1, 0, g, R[5], R[6], vari)); }
      for (let k = 0; k < sides; k++) top ? idx.push(c0, rim[(k + 1) % sides], rim[k]) : idx.push(c0, rim[k], rim[(k + 1) % sides]);
    }
  };
  const box = (g, x, y, z, sx, sy, sz, flex, col, vari = 0) => {
    for (const [nx, ny, nz, ux, uy, uz, wx, wy, wz] of [[1, 0, 0, 0, 1, 0, 0, 0, 1], [-1, 0, 0, 0, 0, 1, 0, 1, 0], [0, 1, 0, 0, 0, 1, 1, 0, 0], [0, -1, 0, 1, 0, 0, 0, 0, 1], [0, 0, 1, 1, 0, 0, 0, 1, 0], [0, 0, -1, 0, 1, 0, 1, 0, 0]]) {
      const q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, c]) => v(x + (nx + ux * a + wx * c) * sx / 2, y + (ny + uy * a + wy * c) * sy / 2, z + (nz + uz * a + wz * c) * sz / 2, nx, ny, nz, g, flex, col, vari));
      idx.push(q[0], q[1], q[2], q[0], q[2], q[3]);
    }
  };
  const blob = (g, cx, cy, cz, rx, ry, rz, n1, m1, flex, col, vari = 0, t0 = 0, t1 = Math.PI) => {
    const ids = [];
    for (let j = 0; j <= m1; j++) for (let k = 0; k <= n1; k++) { const t = mixN(t0, t1, j / m1), a = (k / n1) * TAU, x = Math.sin(t) * Math.cos(a), y = Math.cos(t), z = Math.sin(t) * Math.sin(a); ids.push(v(cx + x * rx, cy + y * ry, cz + z * rz, x / rx, y / ry, z / rz, g, flex, col, vari)); }
    for (let j = 0; j < m1; j++) for (let k = 0; k < n1; k++) { const a = j * (n1 + 1) + k; if (j > 0 || t0 > 0) idx.push(ids[a], ids[a + 1], ids[a + n1 + 2]); if (j < m1 - 1 || t1 < Math.PI) idx.push(ids[a], ids[a + n1 + 2], ids[a + n1 + 1]); }
  };
  if (low === 2) {
    tube(G_HIPS, [[-0.13, 0.15, 0.115, 0, 0, 0, C_PANTS], [0.09, 0.155, 0.115, 0, 0, 0, C_PANTS]], 4, 0, false, false);
    tube(G_TORSO, [[-0.08, 0.180, 0.135, 0, 0, 0, C_SHIRT], [0.33, 0.200, 0.13, 0, 0, 0, C_SHIRT], [0.47, 0.09, 0.07, 0, 0, 0, C_SHIRT]], 4, 0, false, true);
    blob(G_HEAD, 0, 0.125, 0.008, 0.090, 0.130, 0.104, 4, 3, 0, C_SKIN); blob(G_HEAD, 0, 0.155, -0.014, 0.102, 0.118, 0.110, 4, 2, 0, C_HAIR, 0, 0, Math.PI * 0.52);
    blob(G_HEAD, 0, 0.165, 0, 0.106, 0.112, 0.118, 4, 2, 0, C_HAT, V_CAP, 0, Math.PI * 0.5); tube(G_HEAD, [[0.170, 0.20, 0.21, 0, 0, 0, C_HAT], [0.275, 0.07, 0.08, 0, 0, 0, C_HAT]], 5, V_BRIM, false, true);
    for (const s of [1, -1]) {
      tube(s > 0 ? G_ARML : G_ARMR, [[0.04, 0.054, 0.054, 0, 0, 0, C_SHIRT], [-0.28, 0.046, 0.046, 0, 0, 0.5, C_SHIRT], [-0.62, 0.036, 0.040, 0, 0, 1, C_SLEEVE]], 3, 0, false, false);
      tube(s > 0 ? G_LEGL : G_LEGR, [[0.02, 0.092, 0.092, 0, 0, 0, C_PANTS], [-0.40, 0.068, 0.068, 0, 0, 0.5, C_PANTS], [-0.79, 0.052, 0.054, 0, 0, 1, C_SHIN], [-0.845, 0.050, 0.115, 0, 0.045, 1, C_SHOE]], 3, 0, false, false);
    }
  } else if (low) {
    tube(G_HIPS, [[-0.13, 0.15, 0.11, 0, 0, 0, C_PANTS], [0.09, 0.155, 0.11, 0, 0, 0, C_PANTS]], 5, 0, false, false);
    tube(G_TORSO, [[-0.08, 0.168, 0.128, 0, 0, 0, C_SHIRT], [0.33, 0.185, 0.12, 0, 0, 0, C_SHIRT], [0.47, 0.09, 0.07, 0, 0, 0, C_SHIRT]], 5, 0, false, true);
    blob(G_HEAD, 0, 0.125, 0.008, 0.086, 0.128, 0.10, 5, 3, 0, C_SKIN); blob(G_HEAD, 0, 0.155, -0.014, 0.096, 0.115, 0.106, 5, 2, 0, C_HAIR, 0, 0, Math.PI * 0.52);
    blob(G_HEAD, 0, 0.165, 0, 0.10, 0.11, 0.115, 5, 2, 0, C_HAT, V_CAP, 0, Math.PI * 0.5); blob(G_HEAD, 0, 0.185, 0, 0.10, 0.09, 0.11, 5, 2, 0, C_HAT, V_BRIM, 0, Math.PI * 0.5); tube(G_HEAD, [[0.178, 0.19, 0.20, 0, 0, 0, C_HAT], [0.186, 0.17, 0.18, 0, 0, 0, C_HAT]], 6, V_BRIM);
    for (const s of [1, -1]) {
      const A = s > 0 ? G_ARML : G_ARMR, L = s > 0 ? G_LEGL : G_LEGR;
      tube(A, [[0.04, 0.05, 0.05, 0, 0, 0, C_SHIRT], [-0.28, 0.042, 0.042, 0, 0, 0.5, C_SHIRT], [-0.62, 0.032, 0.036, 0, 0, 1, C_SLEEVE]], 4, 0, true, true);
      tube(L, [[0.02, 0.085, 0.085, 0, 0, 0, C_PANTS], [-0.40, 0.062, 0.062, 0, 0, 0.5, C_PANTS], [-0.80, 0.048, 0.050, 0, 0, 1, C_SHIN]], 4, 0, false, false);
      box(L, 0, -0.815, 0.045, 0.09, 0.07, 0.24, 1, C_SHOE);
    }
    box(G_TORSO, 0, 0.05, 0.13, 0.24, 0.62, 0.012, 0, C_APRON, 8);
  } else {
    tube(G_HIPS, [[-0.13, 0.125, 0.094, 0, 0, 0, C_PANTS], [-0.08, 0.157, 0.117, 0, -0.005, 0, C_PANTS], [-0.05, 0.142, 0.103, 0, 0, 0, C_PANTS], [0.08, 0.112, 0.080, 0, 0, 0, C_PANTS]], 10, 0, true, false);
    tube(G_TORSO, [[-0.105, 0.172, 0.134, 0, 0, 0, C_SHIRT], [-0.03, 0.163, 0.124, 0, 0.002, 0, C_SHIRT], [0.05, 0.152, 0.116, 0, 0.004, 0, C_SHIRT], [0.17, 0.160, 0.120, 0, 0.006, 0, C_SHIRT], [0.29, 0.182, 0.124, 0, 0.004, 0, C_SHIRT], [0.38, 0.188, 0.112, 0, -0.004, 0, C_SHIRT], [0.435, 0.160, 0.088, 0, -0.010, 0, C_SHIRT], [0.468, 0.085, 0.066, 0, -0.008, 0, C_SHIRT]], 10, 0, false, false);
    tube(G_TORSO, [[0.44, 0.060, 0.060, 0, -0.006, 0, C_SKIN], [0.55, 0.050, 0.054, 0, 0.002, 0, C_SKIN]], 8, 0, false, false);
    blob(G_HEAD, 0, 0.135, 0.010, 0.080, 0.122, 0.096, 10, 6, 0, C_SKIN);
    blob(G_HEAD, 0, 0.060, 0.034, 0.052, 0.048, 0.058, 7, 3, 0, C_SKIN);
    blob(G_HEAD, 0, 0.122, 0.108, 0.013, 0.024, 0.018, 4, 2, 0, C_SKIN);
    for (const s of [1, -1]) { blob(G_HEAD, s * 0.081, 0.125, 0.0, 0.012, 0.028, 0.018, 4, 2, 0, C_SKIN); box(G_HEAD, s * 0.031, 0.143, 0.099, 0.020, 0.011, 0.010, 0, C_BLACK); box(G_HEAD, s * 0.031, 0.163, 0.099, 0.030, 0.006, 0.010, 0, C_HAIR); }
    box(G_HEAD, 0, 0.080, 0.092, 0.036, 0.006, 0.008, 0, C_SHOE);
    blob(G_HEAD, 0, 0.158, -0.012, 0.088, 0.112, 0.102, 10, 4, 0, C_HAIR, 0, 0, Math.PI * 0.53);
    blob(G_HEAD, 0, 0.085, -0.052, 0.086, 0.150, 0.062, 7, 4, 0, C_HAIR, V_LONG);
    blob(G_HEAD, 0, 0.172, -0.004, 0.093, 0.104, 0.110, 12, 4, 0, C_HAT, V_CAP, 0, Math.PI * 0.5); box(G_HEAD, 0, 0.176, 0.135, 0.13, 0.010, 0.10, 0, C_HAT, V_CAP);
    blob(G_HEAD, 0, 0.186, -0.002, 0.095, 0.097, 0.110, 12, 3, 0, C_HAT, V_BRIM, 0, Math.PI * 0.5); tube(G_HEAD, [[0.176, 0.190, 0.205, 0, 0, 0, C_HAT], [0.190, 0.150, 0.165, 0, 0, 0, C_HAT]], 12, V_BRIM);
    blob(G_HEAD, 0, 0.168, -0.004, 0.095, 0.118, 0.110, 12, 4, 0, C_HAT, V_BEANIE, 0, Math.PI * 0.52);
    for (const s of [1, -1]) {
      const A = s > 0 ? G_ARML : G_ARMR, L = s > 0 ? G_LEGL : G_LEGR;
      tube(A, [[0.055, 0.018, 0.020, -s * 0.01, 0, 0, C_SHIRT], [0.030, 0.052, 0.052, -s * 0.004, 0, 0, C_SHIRT], [-0.07, 0.054, 0.054, 0, 0, 0, C_SHIRT], [-0.17, 0.050, 0.050, 0, 0, 0.05, C_SHIRT]], 7, 0, true, true);
      tube(A, [[-0.16, 0.044, 0.044, 0, 0, 0.05, C_SLEEVE], [-0.235, 0.041, 0.041, 0, 0, 0.28, C_SLEEVE], [-0.285, 0.040, 0.040, 0, 0, 0.55, C_SLEEVE], [-0.34, 0.039, 0.039, 0, 0, 0.92, C_SLEEVE], [-0.45, 0.034, 0.034, 0, 0, 1, C_SLEEVE], [-0.545, 0.026, 0.028, 0, 0, 1, C_SLEEVE]], 7, 0, false, false);
      blob(A, 0, -0.590, 0.004, 0.024, 0.056, 0.038, 6, 4, 1, C_SKIN); box(A, -s * 0.010, -0.575, 0.042, 0.018, 0.055, 0.018, 1, C_SKIN);
      tube(L, [[0.03, 0.082, 0.090, 0, 0, 0, C_PANTS], [-0.10, 0.082, 0.088, 0, 0, 0, C_PANTS], [-0.26, 0.070, 0.074, 0, 0, 0.04, C_PANTS], [-0.345, 0.063, 0.066, 0, 0.002, 0.24, C_PANTS]], 8, 0, true, false);
      tube(L, [[-0.345, 0.063, 0.066, 0, 0.002, 0.24, C_SHIN], [-0.40, 0.060, 0.063, 0, 0.004, 0.52, C_SHIN], [-0.46, 0.057, 0.060, 0, 0.002, 0.92, C_SHIN], [-0.55, 0.056, 0.062, 0, -0.008, 1, C_SHIN], [-0.72, 0.046, 0.048, 0, -0.002, 1, C_SHIN], [-0.785, 0.044, 0.048, 0, 0, 1, C_SHIN]], 8, 0, false, true);
      blob(L, 0, -0.806, 0.045, 0.045, 0.046, 0.128, 8, 4, 1, C_SHOE, 0, 0, Math.PI * 0.5); tube(L, [[-0.848, 0.047, 0.130, 0, 0.045, 1, C_WHITE], [-0.806, 0.047, 0.130, 0, 0.045, 1, C_SHOE]], 8, 0, true, false);
    }
    // apron: a bib and skirt that follow chest and hips
    box(G_TORSO, 0, 0.20, 0.128, 0.24, 0.30, 0.010, 0, C_APRON, 8); box(G_TORSO, 0, 0.0, 0.126, 0.31, 0.14, 0.012, 0, C_APRON, 8); box(G_HIPS, 0, -0.10, 0.128, 0.32, 0.30, 0.012, 0, C_APRON, 8);
    // hand props. In hand space -Y points along the forearm and +Z is up when the forearm is level.
    const H = G_ARMR, y = -0.605;
    const bar = (g, a, c, r, col, vari) => { const m = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2, (a[2] + c[2]) / 2], ln = Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]) / 2, d = [(c[0] - a[0]) / (2 * ln), (c[1] - a[1]) / (2 * ln), (c[2] - a[2]) / (2 * ln)], u = Math.abs(d[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0], w = unit3(cross3(d, u)), uu = cross3(w, d);
      const F = [[w, uu], [uu, [-w[0], -w[1], -w[2]]], [[-w[0], -w[1], -w[2]], [-uu[0], -uu[1], -uu[2]]], [[-uu[0], -uu[1], -uu[2]], w]];
      for (const [nn, tt] of F) { const q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) => v(m[0] + d[0] * ln * s + nn[0] * r + tt[0] * r * t, m[1] + d[1] * ln * s + nn[1] * r + tt[1] * r * t, m[2] + d[2] * ln * s + nn[2] * r + tt[2] * r * t, nn[0], nn[1], nn[2], g, 1, col, vari)); idx.push(q[0], q[1], q[2], q[0], q[2], q[3], q[0], q[2], q[1], q[0], q[3], q[2]); } };
    bar(H, [0.004, y + 0.04, 0.01], [0.004, y - 0.33, -0.06], 0.006, C_STEEL, 16 + P_TONGS); box(H, 0.004, y - 0.355, -0.066, 0.07, 0.09, 0.008, 1, C_STEEL, 16 + P_TONGS);
    bar(H, [0, y + 0.02, 0.0], [0, y - 0.05, -0.01], 0.010, C_BLACK, 16 + P_KNIFE); box(H, 0, y - 0.13, -0.022, 0.004, 0.17, 0.030, 1, C_STEEL, 16 + P_KNIFE);
    { const ids = [], sd = 9; for (const [z, r] of [[-0.05, 0.028], [0.065, 0.038]]) for (let k = 0; k <= sd; k++) { const a = (k / sd) * TAU; ids.push(v(Math.cos(a) * r, y + 0.012 + Math.sin(a) * r, z + 0.02, Math.cos(a), Math.sin(a), 0, H, 1, C_CUP, 16 + P_CUP)); } for (let k = 0; k < sd; k++) idx.push(ids[k], ids[k + 1], ids[k + sd + 2], ids[k], ids[k + sd + 2], ids[k + sd + 1]); const c0 = v(0, y + 0.012, 0.075, 0, 0, 1, H, 1, C_WHITE, 16 + P_CUP); const rim = []; for (let k = 0; k < sd; k++) { const a = (k / sd) * TAU; rim.push(v(Math.cos(a) * 0.036, y + 0.012 + Math.sin(a) * 0.036, 0.075, 0, 0, 1, H, 1, C_WHITE, 16 + P_CUP)); } for (let k = 0; k < sd; k++) idx.push(c0, rim[k], rim[(k + 1) % sd]); }
    box(H, 0.012, y - 0.04, 0.03, 0.075, 0.012, 0.150, 1, C_BLACK, 16 + P_PHONE);
    { const sd = 11, pl = G_ARML, ids = []; for (const [r, z] of [[0.075, 0.012], [0.115, 0.026]]) for (let k = 0; k <= sd; k++) { const a = (k / sd) * TAU; ids.push(v(Math.cos(a) * r, y - 0.07 + Math.sin(a) * r, z, 0, 0, 1, pl, 1, C_WHITE, 16 + P_PLATE)); } for (let k = 0; k < sd; k++) idx.push(ids[k], ids[k + sd + 2], ids[k + 1], ids[k], ids[k + sd + 1], ids[k + sd + 2], ids[k], ids[k + 1], ids[k + sd + 2], ids[k], ids[k + sd + 2], ids[k + sd + 1]); blob(pl, 0, y - 0.07, 0.03, 0.05, 0.05, 0.03, 7, 4, 1, C_HAIR, 16 + P_PLATE); }
    blob(H, 0.06, y - 0.09, 0.05, 0.105, 0.105, 0.105, 10, 6, 1, C_CUP, 16 + P_BALL, 0, Math.PI);
    bar(H, [0, y, -0.16], [0, y, 0.92], 0.007, C_STEEL, 16 + P_FLAG);
    for (let k = 0; k < 5; k++) { const x0 = k * 0.13, x1 = x0 + 0.13, q = [[x0, 0.50], [x1, 0.50], [x1, 0.92], [x0, 0.92]].map(([a, z]) => v(a, y, z, 0, 1, 0, H, 1 + a, C_CUP, 16 + P_FLAG)); idx.push(q[0], q[1], q[2], q[0], q[2], q[3], q[0], q[2], q[1], q[0], q[3], q[2]); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(p), 3));
  g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(n), 3));
  g.setAttribute("aBone", new THREE.BufferAttribute(new Float32Array(b), 4));
  g.setIndex(idx);
  return g;
}

const num = (v) => { const s = String(+v.toFixed(5)); return s.includes(".") ? s : s + ".0"; };
const clipVec = (c) => `vec2(${num(CLIP_AT[c].row)}, ${num(CLIP_AT[c].n)})`;
const PATHS = 6; // stretches of ground that cars off the road have just taken or are about to take
/** Stand-ins for the shared crowd rules when the caller does not pass them (old callers, tests). */
const LOCAL_CROWD_PARS = /* glsl */ `
const vec4 uCrowdLook = vec4(0.0);
vec4 crowdResponse(vec3 at, float seed, float friends) { return vec4(0.0, 0.0, 1.0, 0.0); }
vec4 crowdNearestCar(vec3 p, float seed) { return vec4(uCarPos, distance(uCarPos, p)); }
vec3 crowdClearMove(vec3 p, float seed, out float gone) { gone = 0.0; return vec3(0.0); }
`;
const PEOPLE_GLSL = (sharedPars) => /* glsl */ `
uniform highp sampler2D uPoseTex;
uniform float uWindTime;
uniform vec3 uCarPos;
uniform float uCrowdCheer;
uniform vec4 uCrowdPanic;
uniform float uCrowdPanicAmt;
uniform vec4 uCrowdPanic2;
uniform float uCrowdPanicAmt2;
uniform vec4 uPedPass;   // pass number, start time, end time, share that also does something
uniform float uPedLive;  // 1 while the live cookout has taken over this camp
uniform float uPedClose; // 1 where people-near.js draws the bodies of those with flag bit 16
uniform vec2 uPedClearing; // the clear circles are opening | closing: people run out, stand and watch, walk back
uniform vec4 uPedWayA[${PATHS}]; // ground a car off the road takes: its front end x, z and where it is heading
uniform vec4 uPedWayB[${PATHS}]; // where it came from x, z, how far ahead people make way, how far they have (below 0: on their way back)
attribute vec4 aBone;    // group, flex, colour slot, option
attribute vec4 aPath;    // walk: dx, dz, speed, mode | flee: dx, dz, start time, 3
attribute vec4 aLane;    // ground height at 1/4, 1/2, 3/4 and the end of the lane
attribute vec4 aJob;     // clip row, frames, seconds, phase
attribute vec4 aTint;    // shirt, trousers, skin, hair as packed rgb
attribute vec4 aSpec;    // seed, kind bits, look share, flag bits
attribute vec4 aFlee;    // free run in eight directions (4 bits each, 0.6 m steps), slope of the ground x and z
varying vec4 vPedCol;
${sharedPars}
vec3 pedX(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x, v.y * c - v.z * s, v.y * s + v.z * c); }
vec3 pedY(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); }
vec3 pedZ(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x * c - v.y * s, v.x * s + v.y * c, v.z); }
float pedHash(float a, float b) { return fract(sin(a * 91.17 + b * 37.71) * 43758.5453); }
vec3 pedRgb(float c) { vec3 s = vec3(floor(c / 65536.0), floor(mod(c, 65536.0) / 256.0), mod(c, 256.0)) / 255.0; return s * s * (0.3 * s + 0.7); }
struct PedPose { vec4 a, b, c, d, e; };
PedPose pedClip(vec2 clip, float u) {
  float f = fract(u) * clip.y, i = floor(f), k = f - i;
  int r0 = int(clip.x + i + 0.5), r1 = int(clip.x + mod(i + 1.0, clip.y) + 0.5);
  PedPose p;
  p.a = mix(texelFetch(uPoseTex, ivec2(0, r0), 0), texelFetch(uPoseTex, ivec2(0, r1), 0), k);
  p.b = mix(texelFetch(uPoseTex, ivec2(1, r0), 0), texelFetch(uPoseTex, ivec2(1, r1), 0), k);
  p.c = mix(texelFetch(uPoseTex, ivec2(2, r0), 0), texelFetch(uPoseTex, ivec2(2, r1), 0), k);
  p.d = mix(texelFetch(uPoseTex, ivec2(3, r0), 0), texelFetch(uPoseTex, ivec2(3, r1), 0), k);
  p.e = mix(texelFetch(uPoseTex, ivec2(4, r0), 0), texelFetch(uPoseTex, ivec2(4, r1), 0), k);
  return p;
}
PedPose pedMix(PedPose x, PedPose y, float k) { x.a = mix(x.a, y.a, k); x.b = mix(x.b, y.b, k); x.c = mix(x.c, y.c, k); x.d = mix(x.d, y.d, k); x.e = mix(x.e, y.e, k); return x; }
float pedWrap(float a) { return a - 6.2831853 * floor(a / 6.2831853 + 0.5); }
float pedLaneY(float u) { // ground under the lane, piecewise between five samples
  float s = clamp(u, 0.0, 1.0) * 4.0;
  return s < 1.0 ? aLane.x * s : s < 2.0 ? mix(aLane.x, aLane.y, s - 1.0) : s < 3.0 ? mix(aLane.y, aLane.z, s - 2.0) : mix(aLane.z, aLane.w, s - 3.0);
}
/** The way out nearest to the wanted one that is not blocked by a table, a coach or the fence. */
vec3 pedWayOut(vec2 want) {
  float need = length(want), sum = 0.0;
  vec2 dir = want / max(need, 1e-3);
  vec3 way = vec3(0.0);
  for (int k = 0; k < 8; k++) {
    float a = float(k) * 0.7853982, bits = k < 4 ? aFlee.x : aFlee.y, run = mod(floor(bits / pow(16.0, float(k < 4 ? k : k - 4)) + 0.01), 16.0) * 0.6;
    vec2 d = vec2(sin(a), cos(a));
    float weight = exp(13.0 * (0.5 + 0.5 * dot(d, dir)) * clamp(run / 4.8, 0.0, 1.0));
    way += vec3(d * min(run, need), run) * weight; sum += weight;
  }
  way /= sum;
  return vec3(way.x, dot(way.xy, aFlee.zw), way.y);
}
float pedRun(vec2 d) { // free run in the nearest of the eight directions
  int k = int(mod(floor(atan(d.x, d.y) / 0.7853982 + 0.5) + 8.0, 8.0));
  return mod(floor((k < 4 ? aFlee.x : aFlee.y) / pow(16.0, float(k < 4 ? k : k - 4)) + 0.01), 16.0) * 0.6;
}
/** Sideways out of the path of every car that has left the road; needs no zone, so nobody is forgotten. */
vec3 pedOffPath(vec2 at, inout float run, inout float home, inout float late) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${PATHS}; i++) {
    float amt = abs(uPedWayB[i].w);
    if (amt < 0.01) continue;
    vec2 fwd = uPedWayA[i].zw, seg = uPedWayA[i].xy - uPedWayB[i].xy, d = at + sum.xz - uPedWayA[i].xy;
    float s = dot(d, fwd), l = length(seg);
    vec2 u = l > 1.0 ? normalize(mix(seg / l, fwd, smoothstep(-4.0, 2.0, s))) : fwd, side = vec2(u.y, -u.x);
    float lat = dot(d, side), taper = s > 0.0 ? 1.0 - smoothstep(2.8, uPedWayB[i].z, s) : 1.0 - smoothstep(1.0, 4.0, -dot(d, u) - l);
    float need = 2.9 * taper * amt - abs(lat);
    if (need <= 0.0) continue;
    float way = lat < 0.0 ? -1.0 : 1.0;
    if (pedRun(side * way) < need && pedRun(-side * way) > need + 2.0 * abs(lat)) { need += 2.0 * abs(lat); way = -way; }
    vec3 mv = pedWayOut(side * way * need);
    sum += mv;
    if (uPedWayB[i].w > 0.5 && s < 3.4 && s > -2.6 && abs(lat + dot(mv.xz, side)) < 1.15) late = 1.0;
    if (uPedWayB[i].w > 0.0) run = max(run, max(smoothstep(2.4, 4.0, s), 1.0 - smoothstep(0.8, 0.98, amt))); else home = 1.0;
  }
  return sum;
}
float pedUnderCar(vec2 at) {
  float hit = 0.0;
  for (int i = 0; i < ${PATHS}; i++) if (uPedWayB[i].w > 0.5) { vec2 d = at - uPedWayA[i].xy, f = uPedWayA[i].zw; if (abs(dot(d, f)) < 3.0 && abs(dot(d, vec2(f.y, -f.x))) < 1.3) hit = 1.0; }
  return hit;
}
float pedStillIn(vec2 p) { // left inside a circle that a car is about to cross: not drawn
  float hid = 0.0;
#ifdef CROWD_PARS
  for (int i = 0; i < 2; i++) if (uCrowdClear[i].w > 0.97 && uCrowdClear[i].z > 0.05) hid = max(hid, 1.0 - smoothstep(uCrowdClear[i].z * 0.72, uCrowdClear[i].z * 0.86, distance(p, uCrowdClear[i].xy)));
#endif
  return hid;
}
float pedPanic(vec3 w, vec4 at, float amt) { return amt * (1.0 - smoothstep(at.w * 0.65, max(at.w, 0.02), distance(w, at.xyz))); }

#ifdef CROWD_PARS
// A stationary hazard gives time to choose a clear ray, instead of blending
// two exits on opposite sides of a table into a route through its middle.
void pedRetreat(vec3 w, float seed, inout vec3 mv, inout float run, inout float home) {
  for (int i = 0; i < uCrowdHeatN; i++) {
    vec4 H = uCrowdHeat[i];
    vec2 from = w.xz - H.xy;
    float near = length(from);
    if (near > H.z + 1.6 || abs(w.y - uCrowdHeatInfo[i].x) > 2.8) continue;
    vec2 away = near > 0.05 ? from / near : vec2(sin(seed * 51.0), cos(seed * 51.0));
    float safe = H.z + 1.6 + seed, best = -1.0;
    vec2 escape = vec2(0.0);
    for (int k = 0; k < 8; k++) {
      float angle = float(k) * 0.7853982;
      vec2 d = vec2(sin(angle), cos(angle));
      float outwards = dot(d, away), along = dot(d, from);
      if (along < -0.3) continue;
      float need = sqrt(max(0.0, safe * safe - dot(from, from) + along * along)) - along;
      float free = min(pedRun(d), need);
      float score = length(from + d * free) + 0.9 * outwards;
      if (score > best) { best = score; escape = d * free; }
    }
    float wait = 0.05 + 0.16 * fract(seed * 37.5);
    float t = clamp((H.w - wait) / 0.74, 0.0, 1.0);
    // Fade the last step at the edge, including people exactly on it.
    escape *= 1.0 - smoothstep(H.z + 0.5, H.z + 1.6, near);
    vec2 offset = escape * (t * t * (3.0 - 2.0 * t));
    if (length(from + offset) <= length(from + mv.xz)) continue;
    mv = vec3(offset.x, dot(offset, aFlee.zw), offset.y);
    float speed = uCrowdHeatInfo[i].y * length(escape) * 6.0 * t * (1.0 - t) / 0.74;
    run = smoothstep(0.04, 1.45, speed);
    home = smoothstep(0.04, 0.85, -speed);
  }
}
#endif

void apexEvalPedestrian(in vec3 inPos, in vec3 inNrm, in mat4 instMat, out vec3 outPos, out vec3 outNrm) {
  float seed = aSpec.x, bits = floor(aSpec.y + 0.5), flags = floor(aSpec.w + 0.5);
  float hat = mod(bits, 8.0), prop = mod(floor(bits / 8.0), 8.0), apron = mod(floor(bits / 64.0), 2.0), bare = mod(floor(bits / 128.0), 4.0), react = mod(floor(bits / 512.0), 8.0);
  float live = mod(flags, 2.0), stays = mod(floor(flags / 2.0), 2.0), seated = mod(floor(flags / 4.0), 2.0), turns = mod(floor(flags / 8.0), 2.0);
  float size = length(instMat[1].xyz), T = uWindTime;
  vec3 ax = instMat[0].xyz / size, az = instMat[2].xyz / size;
  float yaw0 = atan(az.x, az.z), yaw = yaw0;
  vec3 at0 = (modelMatrix * vec4(instMat[3].xyz, 1.0)).xyz, off = vec3(0.0);
  vec3 laneStop = vec3(0.0);
  bool stopped = false;
  float mode = aPath.w, stepRise = 0.0, moving = 0.0;
  PedPose P = pedClip(aJob.xy, T / aJob.z + aJob.w);

  if (mode > 0.5) {
    float len = max(0.5, length(aPath.xy)), dirYaw = atan(aPath.x, aPath.y);
    if (mode < 2.5) {
      // there and back along a lane that was checked against every solid object
      float leg = len / max(0.35, aPath.z), rest = 3.0 + 5.0 * fract(seed * 17.3), half0 = leg + rest;
      float cyc = fract(T / (2.0 * half0) + aJob.w) * 2.0, back = step(1.0, cyc), h = fract(cyc) * half0;
      float u = clamp((h - 0.5 * rest) / leg, 0.0, 1.0), along = mix(u, 1.0 - u, back);
      moving = smoothstep(0.0, 0.35, h - 0.5 * rest) * (1.0 - smoothstep(-0.35, 0.0, h - 0.5 * rest - leg));
#ifdef CROWD_PARS
      // Stop a walker where they were when the fire started. Otherwise the
      // walking cycle carries the origin of their escape back through it.
      for (int i = 0; i < uCrowdHeatN; i++) {
        vec4 H = uCrowdHeat[i];
        float v = clamp(dot(H.xy - at0.xz, aPath.xy) / (len * len), 0.0, 1.0);
        if (distance(H.xy, at0.xz + aPath.xy * v) > H.z + 1.6 || abs(at0.y + pedLaneY(v) - uCrowdHeatInfo[i].x) > 2.8) continue;
        float was = fract((T - uCrowdHeatInfo[i].z) / (2.0 * half0) + aJob.w) * 2.0;
        float then = clamp((fract(was) * half0 - 0.5 * rest) / leg, 0.0, 1.0);
        // Keep choosing the same escape ray during recovery. Interpolate
        // the lane position separately, even for a fire put out early.
        float hold = smoothstep(0.0, 1.0, uCrowdHeatInfo[i].w);
        float stop = mix(then, 1.0 - then, step(1.0, was));
        along = mix(along, stop, hold);
        laneStop = at0 + vec3(aPath.x * stop, pedLaneY(stop), aPath.y * stop);
        stopped = true;
        moving *= 1.0 - hold;
        break;
      }
#endif
      off = vec3(aPath.x * along, pedLaneY(along), aPath.y * along);
      if (mode > 1.5) { // stairs: climb tread by tread
        // Short shared routes may span a single full tread.
        float n = max(1.0, floor(abs(aLane.w) / 0.49 + 0.5)), raw = along * n;
        stepRise = (floor(raw) + smoothstep(0.25, 0.75, fract(raw)) - raw) * aLane.w / n;
        off.y += stepRise;
      }
      float turnIn = smoothstep(0.0, 0.8, h - 0.5 * rest + 0.8), head0 = dirYaw + 3.14159 * back;
      yaw = head0 - 3.14159 * 0.55 * (1.0 - turnIn) + 3.14159 * 0.45 * smoothstep(0.2, 1.2, h - 0.5 * rest - leg);
      PedPose W = pedClip(${clipVec("walk")}, u * len / (mode > 1.5 ? 1.05 : 1.42) * (1.0 / size) + seed);
      if (mode > 1.5) { W.d *= vec4(1.35, 1.2, 1.35, 1.2); W.a.x += aLane.w * (1.0 - 2.0 * back) > 0.0 ? 0.12 : -0.02; }
      P = pedMix(P, W, moving);
    } else {
      // An individual start, push off, free run and brake. Integrate a
      // trapezoidal velocity curve so the last stride lands at the waypoint.
      float age = T - aPath.z, ready = 0.12 + 0.43 * fract(seed * 21.9) + 0.18 * seated;
      float v = (2.85 + 2.12 * fract(seed * 59.3)) * min(1.05, sqrt(size));
      float cruise = len / v, push = min(cruise, 0.38 + 0.39 * fract(seed * 31.7));
      float brake = min(cruise, 0.54 + 0.46 * fract(seed * 71.3)), end = cruise + (push + brake) * 0.5;
      float t = clamp(age - ready, 0.0, end), remaining = end - t;
      float s = (t < push ? t * t * 0.5 / push : remaining < brake ? cruise - remaining * remaining * 0.5 / brake : t - push * 0.5) / cruise;
      float start = smoothstep(-0.21, 0.16, age - ready), finish = smoothstep(0.0, brake, remaining);
      moving = start * smoothstep(0.0, 0.46 * brake, remaining);
      off = vec3(aPath.x * s, pedLaneY(s), aPath.y * s);
      float side = fract(seed * 113.1) < 0.5 ? -1.0 : 1.0;
      float faceBack = smoothstep(end - brake * 0.43, end + 0.54 + 0.41 * seed, age - ready);
      yaw += pedWrap(dirYaw - yaw0) * smoothstep(-0.24, 0.32, age - ready) + side * 3.14159 * faceBack;
      float stride = (1.96 + 0.52 * fract(seed * 47.3)) * size;
      PedPose R = pedClip(${clipVec("run")}, s * len / stride + seed);
      float drive = (v - 3.75) * 0.085, lookBack = step(0.52, fract(seed * 87.7)) * smoothstep(0.44, 0.71, s) * finish * side;
      R.a.x += 0.18 * (1.0 - smoothstep(0.0, push, t)) + drive;
      R.a.z += 0.27 * lookBack; R.b.x += 0.84 * lookBack;
      R.b.w += drive; R.c.z += drive;
      PedPose watch = pedClip(${clipVec("idle")}, T / 7.0 + seed);
      if (seed < 0.42) watch = pedMix(watch, pedClip(${clipVec("rHead")}, T / 3.0 + seed), faceBack * (1.0 - smoothstep(6.0, 9.0, age)));
      float rise = smoothstep(-0.28, 0.09, age - ready);
      P = pedMix(pedMix(P, watch, rise), R, moving);
      seated *= 1.0 - rise; react = 0.0;
      if (rise > 0.15) prop = 0.0;
    }
  }
  vec3 w = at0 + off;

  // clear circles and the paths of cars off the road: everybody in the way runs out of it before the car gets there
  float gone = 0.0;
  vec3 mv = crowdClearMove(w, seed, gone);
  float mvl = length(mv.xz);
  if (stays > 0.5) gone = max(smoothstep(0.55, 0.9, mvl), pedUnderCar(w.xz)); // on a roof deck or behind a counter: down and out of sight
  else {
    float run = 0.0, home = 0.0, late = 0.0;
    gone = 0.0;
    if (mvl > 0.02) { mv = pedWayOut(mv.xz); run = uPedClearing.x; home = uPedClearing.y; } else mv = vec3(0.0);
#ifdef CROWD_PARS
    if (uCrowdHeatN > 0) pedRetreat(stopped ? laneStop : w, seed, mv, run, home);
#endif
    if (mvl > 0.02) gone = pedStillIn(w.xz + mv.xz);
    mv += pedOffPath(w.xz + mv.xz, run, home, late);
    mvl = length(mv.xz); gone = max(gone, late);
    if (mvl > 0.02) {
      float go = smoothstep(0.02, 0.35, mvl), stride = mvl / size;
      home *= 1.0 - run;
      PedPose R = pedClip(${clipVec("idle")}, T / 7.0 + seed);
      if (seed < 0.35) R = pedMix(R, pedClip(${clipVec("rHead")}, T / 3.0), 0.9);
      R = pedMix(R, pedClip(${clipVec("walk")}, seed - stride / 1.42), home);
      R = pedMix(R, pedClip(${clipVec("run")}, stride / (1.99 + 0.49 * fract(seed * 47.3)) + seed), run);
      P = pedMix(P, R, go); yaw = mix(yaw, atan(mv.x, mv.z) + 3.14159 * (1.0 - run), go); // out with their backs to it, then they turn round
      seated *= 1.0 - go; moving = max(moving, go * max(run, home)); prop = prop == ${num(P_CUP)} && go * run > 0.5 ? 0.0 : prop;
      off += mv;
    }
  }
  float duck = max(pedPanic(w, uCrowdPanic, uCrowdPanicAmt), pedPanic(w, uCrowdPanic2, uCrowdPanicAmt2));

  // watching the race: one roll of the dice per person per pass, so somebody always misses it
  vec4 car = crowdNearestCar(w + vec3(0.0, 1.4 * size, 0.0), seed);
  vec4 response = crowdResponse(at0, seed, dot(floor(at0.xz * 0.33), vec2(0.73, 0.37)));
  float stare = response.x * (1.0 - moving);
  float roll = pedHash(seed, uPedPass.x), lag = 0.6 * fract(seed * 13.7);
  float seen = smoothstep(0.0, 0.32, T - uPedPass.y - lag) * (1.0 - smoothstep(0.0, 0.5, T - uPedPass.z - lag * 0.6)) * step(roll, aSpec.z);
  vec2 to = car.xz - w.xz - mv.xz;
  float rel = pedWrap(atan(to.x, to.y + 1e-5) - yaw), hush = max(stare, clamp(-uCrowdCheer, 0.0, 1.0));
  float pitch = -(car.y - w.y - mv.y - 1.45 * size) / max(3.0, length(to));
  if (stare > 0.0) {
    vec3 incident = uCrowdLook.xyz - w - mv;
    rel = mix(rel, pedWrap(atan(incident.x, incident.z + 1e-5) - yaw), stare);
    pitch = mix(pitch, (1.45 * size - incident.y) / max(1.5, length(incident.xz)), stare);
  }
  float body = max(turns * seen, (1.0 - stays) * (1.0 - seated) * stare) * (1.0 - moving);
  float bodyTurn = body * sign(rel) * max(0.0, abs(rel) - 0.55);
  yaw += bodyTurn; rel -= bodyTurn;
  float reach = max(stare, seen * (1.0 - moving) * (1.0 - smoothstep(2.0, 2.7, abs(rel))));
  float twist = clamp(rel * 0.35, -0.6, 0.6) * reach;
  P.a.z = P.a.z * (1.0 - 0.7 * reach) + twist;
  P.b.x = mix(P.b.x, clamp(rel - twist, -1.15, 1.15), reach);
  P.a.w = mix(P.a.w, clamp(pitch, -0.35, 0.5), reach);

  // of those who look some clap, point, film or cheer; more of them when the whole circuit is loud
  float cheer = max(uCrowdCheer * response.z, response.y);
  float mood = max(uPedPass.w * seen, clamp(cheer - 0.12, 0.0, 1.4) * 0.72) * (1.0 - hush);
  float act = react > 0.5 ? smoothstep(0.0, 0.18, mood - pedHash(seed, uPedPass.x + 3.7)) * max(seen, smoothstep(0.12, 0.35, cheer)) * (1.0 - moving) * (1.0 - hush) : 0.0;
  float kind = floor(pedHash(seed, 1.3 + floor(uPedPass.x / 2.0)) * 6.0), film = 0.0;
  if (act > 0.01) {
    vec2 clip = ${clipVec("rCheer")}; float dur = 0.9;
    if (react < 1.5) { // free hands
      if (kind < 1.0) { clip = ${clipVec("rClap")}; dur = 0.42; } else if (kind < 2.0) { clip = ${clipVec("rPoint")}; dur = 2.4; } else if (kind < 3.0) { clip = ${clipVec("rFilm")}; dur = 3.0; film = 1.0; } else if (kind < 4.0) { clip = ${clipVec("rFist")}; dur = 0.8; } else if (kind < 5.0) { clip = ${clipVec("rWave")}; dur = 1.1; }
    } else if (kind < 3.0) { clip = ${clipVec("rFist")}; dur = 0.8; } else { clip = ${clipVec("rWave")}; dur = 1.1; }
    PedPose R = pedClip(clip, T / (dur * (0.9 + 0.25 * fract(seed * 5.3))) + seed);
    P.a.x = mix(P.a.x, R.a.x + (seated > 0.5 ? 0.0 : P.a.x * 0.3), act); P.b.yzw = mix(P.b.yzw, R.b.yzw, act); P.c.xyz = mix(P.c.xyz, R.c.xyz, act); P.e.zw = mix(P.e.zw, R.e.zw, act);
    if (react < 1.5 && kind >= 5.0 && seated < 0.5) P.d.w += abs(sin(T * 3.49 + seed * 6.28)) * 0.10 * act; // a small jump
  }
  if (react > 0.5 && response.y < 0.0 && response.w < 0.58) {
    float guard = smoothstep(0.12, 0.67, -response.y) * (1.0 - moving);
    PedPose R = pedClip(${clipVec("rHead")}, T / 3.0 + seed);
    if (react < 1.5 && response.w < 0.31) P.b.yzw = mix(P.b.yzw, R.b.yzw, guard);
    P.c.xyz = mix(P.c.xyz, R.c.xyz, guard);
  }
  duck *= 1.0 - moving; // a full crouch must never replace the running legs
  if (duck > 0.01) {
    PedPose D = pedClip(${clipVec("rDuck")}, 0.0);
    if (seated > 0.5) { D.c.w = P.c.w; D.d.xyz = P.d.xyz; D.a.x = 0.95; }
    P = pedMix(P, D, smoothstep(0.0, 0.7, duck * (0.7 + 0.5 * fract(seed * 3.1))));
  }
  P.a.x += sin(T * 1.7 + seed * 40.0) * 0.012; // breathing

  // skeleton
  float grp = aBone.x, flex = aBone.y, opt = aBone.w, flag = step(21.5, opt) * step(opt, 22.5);
  vec3 staff = vec3(0.0);
  vec3 p = inPos, n = inNrm;
  if (grp < 1.5) { float build = 0.93 + 0.26 * pow(fract(seed * 7.31), 2.2); p.xz *= vec2(build, 0.5 + 0.5 * build + 0.6 * max(0.0, build - 1.05)); }
  if (grp > 1.5 && grp < 2.5 && hat > 0.5 && hat != ${num(V_LONG)} && aBone.z == ${num(C_HAIR)} && opt < 0.5 && inPos.y > 0.166) p = vec3(p.x * 0.90, 0.158 + (p.y - 0.158) * 0.72, p.z * 0.90 + 0.002); // hair lies flat under a hat
  if (grp > 1.5 && grp < 2.5 && size < 0.85) p *= 1.16; // children have larger heads
  float dL = (0.40 * cos(P.c.w) + 0.45 * cos(P.c.w - P.d.x)) * cos(P.e.y), dR = (0.40 * cos(P.d.y) + 0.45 * cos(P.d.y - P.d.z)) * cos(P.e.y);
  float pelvis = 0.05 + max(max(dL, dR), 0.1) + P.d.w;
  if (grp > 4.5) {
    float s = grp < 5.5 ? 1.0 : -1.0, hip = s > 0.0 ? P.c.w : P.d.y, knee = s > 0.0 ? P.d.x : P.d.z;
    vec3 k = vec3(0.0, -0.40, 0.0), q = k + pedX(p - k, knee);
    p = mix(p, q, flex); n = mix(n, pedX(n, knee), flex);
    p = pedZ(pedX(p, -hip), s * P.e.y); n = pedZ(pedX(n, -hip), s * P.e.y);
    p += vec3(s * 0.09, -0.05, 0.0);
  } else if (grp > 0.5) {
    if (grp > 2.5) {
      float s = grp < 3.5 ? 1.0 : -1.0, raise = s > 0.0 ? P.b.y : P.c.x, abd = s > 0.0 ? P.b.z : P.c.y, elbow = s > 0.0 ? P.b.w : P.c.z, tw = s > 0.0 ? P.e.z : P.e.w;
      if (flag > 0.5) { // the hand carries the staff, the wrist keeps it upright
        float fl = flex - 1.0; p.y += sin(T * 7.0 - fl * 9.0 + seed * 20.0) * 0.10 * fl; flex = 1.0;
        staff = pedZ(pedX(vec3(p.x, p.z, -(p.y + 0.605)), 0.22), sin(T * (1.6 + 2.2 * act) + seed * 30.0) * (0.10 + 0.38 * act));
        p = vec3(0.0, -0.605, 0.0);
      }
      vec3 e = vec3(0.0, -0.28, 0.0), q = e + pedX(p - e, -elbow);
      p = mix(p, q, flex); n = mix(n, pedX(n, -elbow), flex);
      p = pedX(pedZ(pedY(p, -s * tw), s * abd), -raise); n = pedX(pedZ(pedY(n, -s * tw), s * abd), -raise);
      p += vec3(s * 0.19, 0.42, 0.0);
    } else if (grp > 1.5) {
      p = pedY(pedX(p, P.a.w), P.b.x); n = pedY(pedX(n, P.a.w), P.b.x);
      p.y += 0.48;
    }
    p = pedY(pedX(pedZ(p, P.a.y), P.a.x), P.a.z); n = pedY(pedX(pedZ(n, P.a.y), P.a.x), P.a.z);
    p.y += 0.06;
  }
  p.y += pelvis;
  p = pedX(p, P.e.x) + staff;
  float held = 1.0;
  if (opt > 22.5) { // the ball two children throw: whoever has it draws it, and in the air it belongs to the thrower
    float tl = fract(T / aJob.z + aJob.w) * 4.4;
    if (mode > 0.5 || moving > 0.02) held = step(seed, 0.5);
    else if (tl > 0.95 && tl < 1.98) {
      float u = (tl - 0.95) / 1.03;
      vec3 way = vec3(0.0, mix(1.55, 1.02, u) + 3.4 * u * (1.0 - u) * 0.55, mix(0.62, aPath.x / size - 0.40, u));
      way.y += aPath.y / size * u;
      p = mix(p, way + inPos - vec3(0.06, -0.695, 0.05), smoothstep(0.0, 0.10, u));
    } else held = step(tl, 0.95) + step(4.18, tl);
  }

  // options this person does not have fold away to nothing
  float want = opt < 0.5 ? 1.0 : opt < 7.5 ? (opt == hat ? 1.0 : 0.0) : opt < 8.5 ? apron : (opt - 16.0 == (film > 0.5 && act > 0.5 ? ${num(P_PHONE)} : prop) ? 1.0 : 0.0);
  if (gone > 0.98 || held < 0.5 || (live > 0.5 && uPedLive > 0.5)) want = 0.0;
#ifndef PED_POSES
  if (uPedClose > 0.5 && mod(floor(flags / 16.0), 2.0) > 0.5 && opt < 15.5) want = 0.0;
#endif
  // into the frame of the instance matrix, which adds place, heading and size again
  p = pedY(p, yaw - yaw0); n = pedY(n, yaw - yaw0);
  outPos = want < 0.5 ? vec3(0.0, -40.0, 0.0) : p + vec3(dot(off, ax), off.y - gone * 1.2, dot(off, az)) / size;
  if (flag > 0.5) n = vec3(0.0, 1.0, 0.0); // thin cloth: lit from the sky on both sides
  outNrm = normalize(n + vec3(0.0, 1e-5, 0.0));

  float slot = aBone.z;
  vec3 shirt = pedRgb(aTint.x), skin = pedRgb(aTint.z);
  vec3 col = slot < 0.5 ? shirt : slot < 1.5 ? pedRgb(aTint.y) : slot < 2.5 ? skin : slot < 3.5 ? pedRgb(aTint.w)
    : slot < 4.5 ? mix(vec3(0.02), vec3(0.24, 0.22, 0.20), step(0.6, fract(seed * 23.1))) : slot < 5.5 ? mix(shirt, vec3(0.5, 0.46, 0.38), step(0.45, fract(seed * 31.7))) * (hat == 2.0 ? 1.3 : 0.9)
    : slot < 6.5 ? vec3(0.72, 0.71, 0.68) : slot < 7.5 ? vec3(0.012) : slot < 8.5 ? (mod(bare, 2.0) > 0.5 ? skin : shirt) : slot < 9.5 ? (bare > 1.5 ? skin : pedRgb(aTint.y))
    : slot < 10.5 ? vec3(0.34, 0.36, 0.38) : slot < 11.5 ? (fract(seed * 11.9) < 0.5 ? vec3(0.42, 0.03, 0.02) : vec3(0.03, 0.11, 0.30)) : vec3(0.62, 0.60, 0.55);
  // soft shade between arms and body and under the jaw keeps figures readable in flat light
  float shade = 1.0 - 0.28 * (1.0 - smoothstep(-0.10, 0.12, inPos.y)) * step(0.5, grp) * step(grp, 2.5) - 0.16 * step(4.5, grp) * smoothstep(-0.35, 0.05, inPos.y);
  vPedCol = vec4(col * shade, slot > 1.5 && slot < 2.5 ? 0.62 : 0.88);
}
`;

/** One material per venue (it has its own race-watching clock); all share one program. */
function peopleMaterial(U) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.88, metalness: 0.0, envMapIntensity: 0.75 });
  mat.name = "Trackside people";
  mat.userData.hasAtmo = true;
  mat.customProgramCacheKey = () => "ApexPedestrianWalk2026_v1";
  mat.onBeforeCompile = (shader) => {
    bindPeople(shader, U);
    shader.uniforms.uVenueLamp = U.lamp || { value: 0 };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
varying vec3 vAtmoWorldPos;
varying vec3 vAtmoWorldNormal;
varying float vAtmoSplashY;
uniform float uVenueLamp;
uniform float uNightLampStrength;
varying float vPedLamp;
${PEOPLE_GLSL(U.pars)}`)
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
vec3 apexPedPos = position;
#ifdef USE_INSTANCING
  apexEvalPedestrian(position, objectNormal, instanceMatrix, apexPedPos, objectNormal);
#endif`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
vAtmoSplashY = 1.0;
#ifdef USE_INSTANCING
  transformed = apexPedPos;
  vAtmoWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
  vAtmoWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
  vPedLamp = uVenueLamp * uNightLampStrength * (0.62 + 0.38 * vAtmoWorldNormal.y) * (mod(floor(aSpec.w / 2.0), 2.0) > 0.5 ? 0.35 : 1.0);
#else
  vAtmoWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
  vAtmoWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
#endif`);
    applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0 });
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec4 vPedCol;\nvarying float vPedLamp;")
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= vPedCol.rgb;")
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * ${LAMP_RGB} * vPedLamp;`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = roughness * vPedCol.a;");
  };
  return mat;
}
function peopleDepthMaterial(U) {
  const mat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  mat.customProgramCacheKey = () => "ApexPedestrianDepth2026_v1";
  mat.onBeforeCompile = (shader) => {
    bindPeople(shader, U);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${PEOPLE_GLSL(U.pars)}`)
      .replace("#include <begin_vertex>", "vec3 transformed = position, apexPedNrm;\n#ifdef USE_INSTANCING\n  apexEvalPedestrian(position, vec3(0.0, 1.0, 0.0), instanceMatrix, transformed, apexPedNrm);\n#endif");
  };
  return mat;
}
let _shadowOnly = null;
/** Draws nothing in the picture; exists so that the mesh is visited by the shadow pass. */
function shadowOnly() {
  if (!_shadowOnly) { _shadowOnly = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }); _shadowOnly.name = "Shadow caster only"; }
  return _shadowOnly;
}
function bindPeople(shader, U) {
  const u = shader.uniforms;
  u.uPoseTex = U.pose; u.uWindTime = U.wind; u.uCarPos = U.car; u.uCrowdCheer = U.cheer;
  u.uCrowdPanic = U.panic; u.uCrowdPanicAmt = U.panicAmt; u.uCrowdPanic2 = U.panic2; u.uCrowdPanicAmt2 = U.panicAmt2;
  u.uPedPass = U.pass; u.uPedLive = U.live; u.uPedClose = U.close || { value: 0 }; u.uPedClearing = U.clearing; u.uPedWayA = U.wayA; u.uPedWayB = U.wayB;
  if (U.bind) U.bind(shader);
  else if (U.cars) { u.uCrowdCars = U.cars; u.uCrowdClear = U.clear; if (U.carVel) u.uCrowdCarVel = U.carVel; }
}

const SHIRTS_P = [0xb23a30, 0x3b5f8c, 0xe6e2d8, 0x31363f, 0xc99a45, 0x4a7a5a, 0xa85a38, 0x4a7f90, 0x7b808a, 0xd0c8b8, 0x8c3850, 0x5d6b4a, 0xe0a8a0, 0x9fb8cc];
const PANTS_P = [0x3a4a60, 0x2c3138, 0x5c626c, 0x857a64, 0x43546e, 0x4a4540, 0xa89878];
const SKINS_P = [0xebc4ac, 0xdcaa8a, 0xc88d68, 0xa26948, 0x764830, 0xd49c78];
const HAIRS_P = [0x2a2420, 0x4a3426, 0x6b4a2c, 0x9a7440, 0x1c1a1a, 0x8a8580, 0x5a3020];
const REF_TAN = Math.tan((62 * Math.PI) / 360); // distances below are for this lens; a longer one brings people closer
let reach = 1; // share of the distances below that the chosen detail step uses
const CLOSE_UP = 14, ACROSS = 58, SHADOWED = 44, OUT_OF_SIGHT = 300; // m: full figure, simple figure, own shadow, nobody
const PEOPLE_ROWS = ["aPath", "aLane", "aJob", "aTint", "aSpec", "aFlee"];
/**
 * People of one venue: collected first, then written into one table. Three meshes (close up, simple, slim) and
 * the shadow casters draw their share of it: who gets which figure depends on how far away that person is, not
 * the venue, so only the handful next to the camera cost full detail.
 */
class PeopleBatch {
  constructor() { this.list = []; }
  /**
   * o: { pos, yaw, clip, scale, hat, prop, apron, react 0 none 1 free hands 2 one hand busy, look 0..1,
   *      live (taken over by the cookout scene), stays (cannot run), seated, turns, path: { dx, dz, speed, mode, h[4] }, dep: [objects] }
   */
  add(o) { this.list.push(o); return o; }
  build(center, U, figures, opts = {}) {
    const n = this.list.length;
    if (!n) return null;
    const att = (this.att = {});
    for (const k of PEOPLE_ROWS) att[k] = new Float32Array(n * 4);
    const M = (this.mats = new Float32Array(n * 16));
    this.level = new Uint8Array(n).fill(9); this.shaded = new Uint8Array(n).fill(9);
    this.center = center; this.stale = true; this.lastX = 1e9; this.lastY = 0; this.lastZ = 0; this.lastZoom = 0;
    let rad = 2;
    this.list.forEach((o, i) => {
      const seed = o.seed ?? hash01(i * 3.71 + center.x * 0.37), r = (k) => hash01(seed * 97.3 + k * 11.9), clip = CLIP_AT[o.clip || "idle"], P = o.path, s = o.scale ?? 0.93 + r(1) * 0.13;
      _q0.setFromAxisAngle(UP, o.yaw || 0);
      _m0.compose(_v0.set(o.pos[0] - center.x, o.pos[1] - center.y, o.pos[2] - center.z), _q0, _v1.set(s, s, s));
      _m0.toArray(M, i * 16);
      rad = Math.max(rad, Math.hypot(_v0.x, _v0.z), P ? Math.hypot(_v0.x + P.dx, _v0.z + P.dz) : 0, Math.abs(_v0.y) * 0.8, P ? Math.abs(_v0.y + P.h[3]) : 0);
      if (o.reach) att.aPath.set([o.reach[0], o.reach[1], 0, 0], i * 4); // thrown ball: how far and how much higher the other one stands
      if (P) { att.aPath.set([P.dx, P.dz, P.speed, P.mode], i * 4); att.aLane.set(P.h, i * 4); }
      att.aJob.set([clip.row, clip.n, clip.dur * (o.even ? 1 : 0.88 + r(2) * 0.24), o.phase ?? r(3)], i * 4);
      const pick = (a, k) => a[Math.floor(r(k) * a.length) % a.length];
      att.aTint.set([o.shirt ?? pick(SHIRTS_P, 4), o.pants ?? pick(PANTS_P, 5), pick(SKINS_P, 6), s < 0.85 && r(7) > 0.7 && r(7) < 0.86 ? HAIRS_P[2] : pick(HAIRS_P, 7)], i * 4);
      const hat = o.hat ?? (r(8) < 0.34 ? V_CAP : r(8) < 0.44 ? V_BRIM : r(8) < 0.70 ? V_LONG : 0), bare = o.bare ?? (r(9) < 0.72 ? 1 : 0) + (r(10) < 0.38 ? 2 : 0);
      att.aFlee.set(opts.wayOut ? opts.wayOut(o) : [65535, 65535, 0, 0], i * 4);
      att.aSpec.set([seed, hat + (o.prop || 0) * 8 + (o.apron ? 64 : 0) + bare * 128 + (o.react ?? 1) * 512, o.look ?? 0.8, (o.live ? 1 : 0) + (o.stays ? 2 : 0) + (o.seated ? 4 : 0) + (o.turns ? 8 : 0)], i * 4);
      o.i = i;
    });
    this.path0 = att.aPath.slice(); this.lane0 = att.aLane.slice(); this.rad = rad;
    this.U = U = { ...U, close: { value: 0 } };
    this.who = new Uint16Array(n); this.filled = 0; // who stands in which row of the close figures
    const mat = (this.mat = peopleMaterial(U));
    const make = (geo, name, shadow) => {
      const g = new THREE.BufferGeometry(); // the figure itself is shared by all venues
      for (const k of ["position", "normal", "aBone"]) g.setAttribute(k, geo.attributes[k]);
      g.setIndex(geo.index);
      for (const k of PEOPLE_ROWS) g.setAttribute(k, new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage));
      const m = new THREE.InstancedMesh(g, mat, n);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.name = name; m.count = 0;
      m.userData.skipProbe = true; m.receiveShadow = true;
      m.castShadow = shadow;
      if (shadow) { m.customDepthMaterial = opts.depth(U); m.receiveShadow = false; } else m.userData.skipShadowCast = true;
      // ambience recomputes instanced spheres from the matrices: the pad covers lanes, runners and jumps
      m.userData.boundingSpherePad = opts.pad ?? 12;
      m.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), rad + 12);
      m.computeBoundingSphere = function () { this.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), rad + 12); };
      return m;
    };
    this.hi = make(figures[0], "Trackside people", false);
    this.lo = make(figures[1], "Trackside people far", false);
    this.slim = make(figures[2], "Trackside people distant", false);
    // shadows come from the slim figures: same poses, a fraction of the triangles
    const cast = (this.cast = make(figures[2], "Trackside people shadows", true));
    cast.material = shadowOnly();
    cast.onBeforeRender = () => { cast.count = 0; }; // the shadow pass has had it by now; the picture has no use for it
    cast.onAfterRender = () => { cast.count = this.casting; };
    this.casting = 0;
    // everybody somewhere until a camera has asked, so that the first frame (and the warm-up) has them all
    this.level.fill(2); this.shaded.fill(1);
    this._fill(this.slim, this.level, 2); this.casting = this._fill(cast, this.shaded, 1);
    // An object the renderer asks to choose its level for every camera, like THREE.LOD
    const lod = (this.lod = new THREE.Object3D());
    lod.isLOD = true; lod.autoUpdate = true;
    lod.add(this.hi, this.lo, this.slim, cast);
    lod.levels = lod.children.map((object) => ({ distance: 0, hysteresis: 0, object }));
    lod.update = (camera) => this.choose(camera);
    nearStage.lend(this);
    return this;
  }
  /** For people-near.js: the shader that poses these people, and all it reads. */
  poses() {
    const shader = { uniforms: {} };
    bindPeople(shader, this.U);
    return { uniforms: shader.uniforms, glsl: PEOPLE_GLSL(this.U.pars) };
  }
  _fill(mesh, level, want) {
    const A = mesh.geometry.attributes, list = this.list;
    let k = 0;
    for (let i = 0; i < list.length; i++) {
      if (level[i] !== want) continue;
      if (mesh === this.hi) this.who[k] = i;
      for (let q = 0; q < 16; q++) mesh.instanceMatrix.array[k * 16 + q] = this.mats[i * 16 + q];
      for (let a = 0; a < PEOPLE_ROWS.length; a++) { const to = A[PEOPLE_ROWS[a]].array, from = this.att[PEOPLE_ROWS[a]]; for (let q = 0; q < 4; q++) to[k * 4 + q] = from[i * 4 + q]; }
      k++;
    }
    if (mesh === this.hi) { this.filled++; for (let q = 0; q < k; q++) A.aSpec.array[q * 4 + 3] += 16; }
    mesh.instanceMatrix.needsUpdate = true;
    for (let a = 0; a < PEOPLE_ROWS.length; a++) A[PEOPLE_ROWS[a]].needsUpdate = true;
    mesh.count = k; mesh.visible = k > 0;
    return k;
  }
  /** Which figure everybody gets, seen from here. Tables are rewritten only when somebody crosses a line. */
  choose(camera) {
    if ((camera.layers.mask & 1) === 0) return; // mirrors: as the driver sees them
    const e = camera.matrixWorld.elements, c = this.center, x = e[12] - c.x, y = e[13] - c.y, z = e[14] - c.z;
    const zoom = (camera.isPerspectiveCamera ? clampN(1 / camera.projectionMatrix.elements[5] / REF_TAN, 0.12, 2) : 1) / reach, shadowed = SHADOWED * reach;
    const away = Math.sqrt(x * x + y * y + z * z) - this.rad, line = away * zoom > OUT_OF_SIGHT ? OUT_OF_SIGHT / zoom : Math.max(ACROSS / zoom, shadowed) * 1.08;
    if (!this.stale && this.lastZoom === zoom && (x - this.lastX) ** 2 + (y - this.lastY) ** 2 + (z - this.lastZ) ** 2 < Math.max(0.6, (away - line) * 0.5) ** 2) return;
    this.lastX = x; this.lastY = y; this.lastZ = z; this.lastZoom = zoom;
    const hiR = Math.min(CLOSE_UP / zoom, 40), loR = ACROSS / zoom, all = away * zoom > OUT_OF_SIGHT + 12;
    let moved = this.stale ? 31 : 0;
    for (let i = 0; i < this.list.length; i++) {
      const m = i * 16, was = this.level[i], P = this.att.aPath, p = i * 4;
      let dx = x - this.mats[m + 12], dz = z - this.mats[m + 14];
      if (P[p + 3] > 0.5) { const px = P[p], pz = P[p + 1], t = clampN((dx * px + dz * pz) / (px * px + pz * pz || 1), 0, 1); dx -= px * t; dz -= pz * t; } // walkers: the nearest they can be
      const dy = y - this.mats[m + 13] - 1, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const now = all ? 3 : d < hiR * (was === 0 ? 1.12 : 1) ? 0 : d < loR * (was <= 1 ? 1.08 : 1) ? 1 : 2, shade = !all && d < shadowed * (this.shaded[i] ? 1.08 : 1) ? 1 : 0;
      if (now !== was) { if (was < 3) moved |= 1 << was; if (now < 3) moved |= 1 << now; this.level[i] = now; }
      if (shade !== this.shaded[i]) { moved |= 16; this.shaded[i] = shade; }
    }
    this.stale = false;
    if (moved & 1) this._fill(this.hi, this.level, 0);
    if (moved & 2) this._fill(this.lo, this.level, 1);
    if (moved & 4) this._fill(this.slim, this.level, 2);
    if (moved & 16) this.casting = this._fill(this.cast, this.shaded, 1);
  }
  /** Send one person to a safe place for good (until restore). */
  flee(o, dx, dz, h, t0) {
    const i = o.i * 4, A = this.att;
    if (A.aPath[i + 3] > 2.5) return;
    A.aPath[i] = dx; A.aPath[i + 1] = dz; A.aPath[i + 2] = t0; A.aPath[i + 3] = 3;
    A.aLane.set(h, i);
    this.stale = true;
  }
  back(o) {
    const i = o.i * 4, A = this.att;
    for (let k = 0; k < 4; k++) { A.aPath[i + k] = this.path0[i + k]; A.aLane[i + k] = this.lane0[i + k]; }
    this.stale = true;
  }
}

// Readable from a low cockpit. Each rectangle is [left, right, bottom, top]
// in metres as seen by the approaching driver. Stretch along the road.
const PIT_STENCIL = [
  [0, .22, 0, 8], [.22, .79, 6.5, 8], [.57, .79, 4.6, 6.5], [.22, .79, 3.3, 4.6],
  [.99, 1.22, 0, 8],
  [1.4, 2.22, 6.5, 8], [1.69, 1.93, 0, 6.5],
];

/** Two advance PIT marks on the main road, in the existing pit paint batch. */
export function addPitEntryPaint(paint, track, { pitLane, guide, kappa }) {
  if (!track || !pitLane || pitLane.entry.name === "bend") return;
  const { entryTrackIdx: tip, sideOut } = pitLane;
  const { distance, lineOff } = guide;
  const up = new THREE.Vector3(), side = new THREE.Vector3();
  // Follow the bank and crown at each actual road station. A straight plane
  // anchored to the pit garage would cut into the uphill approach at Club.
  const edgePoint = (i, x) => {
    const half = track.width[i] / 2;
    const lat = sideOut * (half - 1.55) + 1.11 - x;
    up.fromArray(track.up[i]);
    side.fromArray(track.tangent[i]).cross(up).normalize();
    return new THREE.Vector3().fromArray(track.center[i])
      .addScaledVector(side, -lat).addScaledVector(up, roadH(lat / half) + .014);
  };
  for (const lead of [7.5, 45]) {
    const start = distance[tip] - lead - 4;
    let first = tip;
    while (first > 0 && distance[first] > start) --first;
    if (first === 0) break;
    // Don't advertise a turn across a bend or cover the racing groove on
    // a narrow approach. Leave the existing throat and gantry untouched.
    for (let i = first; i <= tip; ++i) {
      if (Math.abs(kappa[i]) >= .006 || track.width[i] / 2 - sideOut * lineOff[i] < 3.6) return;
    }
    for (const [left, right, bottom, top] of PIT_STENCIL) {
      for (let i = first; distance[i] < start + top; ++i) {
        const len = distance[i + 1] - distance[i];
        if (len <= 0 || distance[i + 1] <= start + bottom) continue;
        const t0 = Math.max(0, (start + bottom - distance[i]) / len);
        const t1 = Math.min(1, (start + top - distance[i]) / len);
        const l = edgePoint(i, left), r = edgePoint(i, right);
        const ll = edgePoint(i + 1, left), rr = edgePoint(i + 1, right);
        const a = l.clone().lerp(ll, t0), b = r.clone().lerp(rr, t0);
        const c = l.lerp(ll, t1), d = r.lerp(rr, t1);
        for (const p of [a, b, d, a, d, c]) paint.push(p.x, p.y, p.z);
      }
    }
  }
}

export function buildPitLaneVisuals(layout, windUniform, pitBoxUniform, pitCrewUniforms, track) {
  const pitLane = layout.pitLane;
  const pitPlacement = layout.pitPlacement;
  if (!pitLane || !pitPlacement) return null;

  const group = new THREE.Group();
  group.name = "Pit lane driveable";
  const sampleH = layout.sampleGroundHeight;
  const { base, th0, fwdOut, pitL, limitInAlong, limitOutAlong, mouthInAlong, mouthOutAlong, boxes, playerBox } = pitLane;
  const ws = pitLane.wallShift ?? 0;
  const isWideTwoLane = ws < -1.5;

  // Direct exact physics-ground sampling (sampleH) + razor-thin 6..10 mm clearance + polygonOffset
  // keeps pit entry, working lane & pit exit asphalt flush with sim.wasm tire raycasts (zero tire sinking!).

  const smooth01 = (t) => {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  };
  const isMoab = layout.biome === "moab";

  // Wire cloud shadows + dual-cascade shadows + aerial perspective + realistic wetness sheen +
  // organic vertex-driven edge alpha onto pit asphalt so straight lane & throats melt invisibly
  // into both the main circuit asphalt AND the terrain-hugging gravel/earth verge shoulder.
  const wirePitAtmo = (mat, key) => {
    mat.userData.hasAtmo = true;
    mat.customProgramCacheKey = () => key;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uPitWetness = WORLD_ATMO.uWetness;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec2 aPitEdge;\nvarying vec3 vPitWorld;\nvarying vec2 vPitEdge;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvPitWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvPitEdge = aPitEdge;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uPitWetness;\nvarying vec3 vPitWorld;\nvarying vec2 vPitEdge;")
        .replace("#include <color_fragment>", `
          #include <color_fragment>
          vec2 pWp = vPitWorld.xz;
          float pMacA = sin(pWp.x * 0.19 + pWp.y * 0.13) * cos(pWp.y * 0.17 - pWp.x * 0.11);
          float pMacB = sin(pWp.x * 0.53 - pWp.y * 0.41 + pMacA * 1.4) * 0.5 + 0.5;
          float pFine = sin(pWp.x * 4.7 + pWp.y * 3.9) * cos(pWp.y * 5.3 - pWp.x * 4.1) * 0.5 + 0.5;
          float pPuddle = smoothstep(0.32, 0.78, (pMacA * 0.5 + 0.5) * 0.65 + pMacB * 0.35);
          float pWet = clamp(uPitWetness, 0.0, 1.0);
          diffuseColor.rgb *= (0.94 + 0.12 * pMacB) * mix(1.0, 0.44 - 0.12 * pPuddle, pWet);
          // Organic crumbled bitumen edge fade where asphalt borders grass (vPitEdge.y > 0) or merges onto track (vPitEdge.x < 1)
          float pTrackA = clamp(vPitEdge.x, 0.0, 1.0);
          float pGrassLip = clamp(vPitEdge.y, 0.0, 1.0);
          float pBitumenBreak = 1.0 - smoothstep(0.18, 0.96, pGrassLip + (pFine - 0.5) * 0.28 + (pMacB - 0.5) * 0.14);
          diffuseColor.a *= pTrackA * pBitumenBreak;
          if (diffuseColor.a < 0.025) discard;
        `)
        .replace("#include <roughnessmap_fragment>", `
          #include <roughnessmap_fragment>
          {
            float pWetR = clamp(uPitWetness, 0.0, 1.0);
            float pMacR = sin(vPitWorld.x * 0.19 + vPitWorld.z * 0.13) * cos(vPitWorld.z * 0.17 - vPitWorld.x * 0.11);
            float pPudR = smoothstep(0.30, 0.78, pMacR * 0.5 + 0.5);
            roughnessFactor = mix(roughnessFactor, mix(0.32, 0.10, pPudR), pWetR);
          }
        `)
        .replace("#include <normal_fragment_maps>", `
          #include <normal_fragment_maps>
          {
            float pWetN = clamp(uPitWetness, 0.0, 1.0);
            if (pWetN > 0.01) {
              vec3 upView = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
              normal = normalize(mix(normal, upView, pWetN * 0.72));
            }
          }
        `)
        .replace("#include <lights_fragment_end>", `
          #include <lights_fragment_end>
          {
            float pWetS = clamp(uPitWetness, 0.0, 1.0);
            if (pWetS > 0.01) {
              float pNdv = clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0);
              float pFres = pow(1.0 - pNdv, 3.6);
              reflectedLight.indirectSpecular += mix(uSkyHorizonColor, uSkyTopColor, 0.25) * (pFres * pWetS * 0.36);
            }
          }
        `);
      applyWorldAtmosphere?.(shader, {
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        wetSurface: true,
        cloudStrength: 0.72,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      });
    };
    return mat;
  };

  // Procedural 512×512 fine-aggregate pit asphalt tangent normal & roughness maps (matching main circuit tarmac grain)
  const makePitDetailMaps = (repeatY = 2) => {
    const N = 512;
    const hBuf = new Float32Array(N * N);
    const prng = makePrng(0x2026b0a7);
    for (let y = 0; y < N; y++) {
      const jointY = (y & 127) === 0 ? -0.05 : 0;
      for (let x = 0; x < N; x++) {
        const u = x / N;
        const isApron = u >= 0.60 && u <= 0.90;
        const jointX = isApron && (x & 63) === 0 ? -0.04 : 0;
        hBuf[y * N + x] = 0.5 + (prng() - 0.5) * (isApron ? 0.12 : 0.20) + (isApron ? jointY + jointX : 0);
      }
    }
    const normCv = document.createElement("canvas");
    normCv.width = normCv.height = N;
    const nCtx = normCv.getContext?.("2d");
    const roughCv = document.createElement("canvas");
    roughCv.width = roughCv.height = N;
    const rCtx = roughCv.getContext?.("2d");
    if (nCtx && rCtx) {
      const nImg = nCtx.createImageData(N, N);
      const rImg = rCtx.createImageData(N, N);
      const nd = nImg.data, rd = rImg.data;
      const mask = N - 1;
      for (let y = 0; y < N; y++) {
        const ym = ((y - 1) & mask) * N, y0 = y * N, yp = ((y + 1) & mask) * N;
        for (let x = 0; x < N; x++) {
          const xm = (x - 1) & mask, xp = (x + 1) & mask;
          const gx = ((hBuf[ym + xp] + 2 * hBuf[y0 + xp] + hBuf[yp + xp]) - (hBuf[ym + xm] + 2 * hBuf[y0 + xm] + hBuf[yp + xm])) * 0.42;
          const gy = ((hBuf[yp + xm] + 2 * hBuf[yp + x] + hBuf[yp + xp]) - (hBuf[ym + xm] + 2 * hBuf[ym + x] + hBuf[ym + xp])) * 0.42;
          const invL = 1 / Math.hypot(-gx, gy, 1);
          const o = (y0 + x) * 4;
          nd[o] = Math.max(0, Math.min(255, Math.round((-gx * invL * 0.5 + 0.5) * 255)));
          nd[o + 1] = Math.max(0, Math.min(255, Math.round((gy * invL * 0.5 + 0.5) * 255)));
          nd[o + 2] = Math.max(0, Math.min(255, Math.round((invL * 0.5 + 0.5) * 255)));
          nd[o + 3] = 255;

          const u = x / N;
          const rubberBand = (Math.abs(u - 0.225) < 0.055 || Math.abs(u - 0.395) < 0.055 || Math.abs(u - 0.72) < 0.07) ? -24 : 0;
          const rb = Math.max(156, Math.min(242, Math.round(216 - (hBuf[y0 + x] - 0.5) * 38 + rubberBand)));
          rd[o] = rd[o + 1] = rd[o + 2] = rb;
          rd[o + 3] = 255;
        }
      }
      nCtx.putImageData(nImg, 0, 0);
      rCtx.putImageData(rImg, 0, 0);
    }
    const setup = (cv) => {
      const t = new THREE.CanvasTexture(cv);
      t.wrapS = THREE.ClampToEdgeWrapping;
      t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(1, repeatY);
      t.anisotropy = 8;
      return t;
    };
    return { normalMap: setup(normCv), roughnessMap: setup(roughCv) };
  };
  // Share identical fine world-meter detail scale across straight lane & entry/exit throats (zero seam at mouths!)
  const pitDetailMaps = makePitDetailMaps(2);
  const throatDetailMaps = pitDetailMaps;

  // 2a. Straight Working Pit Lane Texture (512x512, grounded in Ref Photo 1!):
  //     Dark smooth asphalt fast lane (u = 0.00..splitU) + crisp solid white borders +
  //     bright weathered brushed-concrete working apron (u = splitU..1.00) with expansion joints & curved rubber burnout streaks!
  const splitU = isWideTwoLane ? 0.525 : 0.50;
  const fastEdgeU = isWideTwoLane ? 0.145 : 0.052;
  const pavement = (ctx, w, h, center, separation) => {
    // Worn-in rubber fades across the groove. Keep the dark core about
    // a tyre wide rather than stamping two uniform metre-wide rectangles.
    for (const s of [-1, 1]) {
      const x = w * (center + s * separation * .5);
      const tint = ctx.createLinearGradient(x - w * .072, 0, x + w * .072, 0);
      tint.addColorStop(0, "rgba(12,14,18,0)");
      tint.addColorStop(.38, "rgba(12,14,18,.21)");
      tint.addColorStop(.62, "rgba(12,14,18,.21)");
      tint.addColorStop(1, "rgba(12,14,18,0)");
      ctx.fillStyle = tint;
      ctx.fillRect(x - w * .072, 0, w * .144, h);
    }
  };
  const pitTex = makeCanvasTexture(512, 512, (ctx, w, h) => {
    // Fast-lane dark weathered asphalt (left half u = 0.00 .. splitU)
    ctx.fillStyle = "#36393d";
    ctx.fillRect(0, 0, w * splitU, h);
    // Light weathered brushed-concrete pit working apron (right half u = splitU .. 1.00, Ref Photo 1!)
    const concGrad = ctx.createLinearGradient(w * splitU, 0, w, 0);
    concGrad.addColorStop(0.0, "#7c8188");
    concGrad.addColorStop(0.18, "#8c9198");
    concGrad.addColorStop(0.76, "#969ba2");
    concGrad.addColorStop(1.0, "#838890");
    ctx.fillStyle = concGrad;
    ctx.fillRect(w * splitU, 0, w * (1 - splitU), h);

    // Fine aggregate micro-grain across both asphalt and poured concrete
    const speckle = makePrng(0x27d572);
    for (let i = 0; i < 9200; i++) {
      const x = speckle() * w, y = speckle() * h;
      if (x < w * splitU) {
        const v = 30 + ((i * 29) % 24);
        ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
      } else {
        const v = 128 + ((i * 23) % 34);
        ctx.fillStyle = `rgb(${v},${v + 1},${v + 2})`;
      }
      ctx.fillRect(x, y, 2, 2);
    }

    // Subtle concrete slab expansion joints along working apron (Ref Photo 1!)
    ctx.fillStyle = "rgba(42, 46, 52, 0.34)";
    ctx.fillRect(w * (splitU + (1 - splitU) * 0.48), 0, 2, h);
    for (let y = 0; y < h; y += 128) {
      ctx.fillRect(w * splitU, y, w * (1 - splitU), 2);
    }

    pavement(ctx, w, h, isWideTwoLane ? .306 : .245, isWideTwoLane ? .152 : .224);

    // Authentic curved dark vulcanized rubber pit-exit burnout & launch streaks curving from working apron into fast lane!
    ctx.strokeStyle = "rgba(18, 20, 24, 0.26)";
    ctx.lineCap = "round";
    for (const yOff of [0, h * 0.5]) {
      for (const tx of [w * 0.64, w * 0.75]) {
        ctx.lineWidth = 14;
        ctx.beginPath();
        ctx.moveTo(tx, yOff + h * 0.44);
        ctx.bezierCurveTo(tx - w * 0.04, yOff + h * 0.28, tx - w * 0.18, yOff + h * 0.16, tx - w * 0.36, yOff + h * 0.02);
        ctx.stroke();
      }
    }

    // Crisp white fast-lane outer edge line (pit-wall side)
    ctx.fillStyle = "rgba(238, 241, 245, 0.90)";
    ctx.fillRect(w * fastEdgeU, 0, w * 0.022, h);
    // Crisp solid white fast/working lane border + dark asphalt border band (Ref Photo 1!)
    ctx.fillStyle = "rgba(32, 36, 42, 0.72)";
    ctx.fillRect(w * (splitU - 0.035), 0, w * 0.048, h);
    ctx.fillStyle = "rgba(242, 245, 248, 0.92)";
    ctx.fillRect(w * (splitU - 0.018), 0, w * 0.022, h);
    // Crisp thin white garage-apron safety margin line near threshold (u ~ 0.91)
    ctx.fillStyle = "rgba(240, 243, 246, 0.86)";
    ctx.fillRect(w * 0.908, 0, w * 0.014, h);
  }, 1, 1);
  pitTex.wrapS = THREE.ClampToEdgeWrapping;
  pitTex.wrapT = THREE.RepeatWrapping;

  // The approach varies in width. Paint its markings in metres below.
  const throatTex = makeCanvasTexture(256, 256, (ctx, w, h) => {
    ctx.fillStyle = "#36393d";
    ctx.fillRect(0, 0, w, h);
    const speckle = makePrng(0x7e122a);
    for (let i = 0; i < 4600; i++) {
      const x = speckle() * w, y = speckle() * h;
      const v = 31 + ((i * 29) % 21);
      ctx.fillStyle = `rgb(${v},${v + 2},${v + 4})`;
      ctx.fillRect(x, y, 2, 2);
    }
    pavement(ctx, w, h, .48, .24);
  }, 1, 1);
  throatTex.wrapS = THREE.ClampToEdgeWrapping;
  throatTex.wrapT = THREE.RepeatWrapping;

  // Terrain-hugging biome-aware weathered concrete-dust & compacted gravel/earth shoulder apron material
  // (eliminates any vertical black drop-skirt or hard polygon edge where pit asphalt meets grass/desert)
  const vergeMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.92,
    metalness: 0.02,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -4,
    side: THREE.DoubleSide,
  });
  vergeMat.userData.hasAtmo = true;
  vergeMat.customProgramCacheKey = () => `ApexPitVergeShoulder2026_v1_${isMoab ? "moab" : "alpine"}`;
  vergeMat.onBeforeCompile = (shader) => {
    shader.uniforms.uVergeWetness = WORLD_ATMO.uWetness;
    shader.uniforms.uVergeMoab = { value: isMoab ? 1.0 : 0.0 };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 aVergeProfile;\nvarying vec3 vVergeWorld;\nvarying vec2 vVergeProfile;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvVergeWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvVergeProfile = aVergeProfile;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uVergeWetness;\nuniform float uVergeMoab;\nvarying vec3 vVergeWorld;\nvarying vec2 vVergeProfile;")
      .replace("#include <color_fragment>", `
        #include <color_fragment>
        vec2 vw = vVergeWorld.xz;
        float nLo = sin(vw.x * 0.31 + vw.y * 0.27) * cos(vw.y * 0.23 - vw.x * 0.19) * 0.5 + 0.5;
        float nMd = sin(vw.x * 1.45 - vw.y * 1.28 + nLo * 2.1) * cos(vw.y * 1.62 + vw.x * 1.13) * 0.5 + 0.5;
        float nHi = sin(vw.x * 7.8 + vw.y * 6.4) * cos(vw.y * 8.3 - vw.x * 7.1) * 0.5 + 0.5;
        float nGrit = nMd * 0.55 + nHi * 0.45;
        // vVergeProfile.x: 0.0 = dust on asphalt edge, 0.28 = bitumen/concrete rim, 0.60 = gravel shoulder, 1.0 = grass blend tip
        // vVergeProfile.y: station visibility weight (0..1)
        float t = clamp(vVergeProfile.x, 0.0, 1.0);
        float wgt = clamp(vVergeProfile.y, 0.0, 1.0);
        // Inner creep onto asphalt edge (soft dusty shoulder) -> peak gravel/soil at rim -> organic noisy dissolve into grass
        float aIn = smoothstep(0.0, 0.26, t + (nMd - 0.5) * 0.12);
        float aOut = 1.0 - smoothstep(0.36, 0.96, t + (nLo - 0.5) * 0.22 + (nHi - 0.5) * 0.16);
        float alpha = aIn * aOut * wgt * (0.78 + 0.22 * nGrit);
        if (alpha < 0.02) discard;
        // Biome-matched transition colors: weathered grey-brown concrete dust -> compacted earth/gravel -> root-soil edge
        vec3 alpDust = vec3(0.24, 0.24, 0.23) * (0.80 + 0.36 * nGrit);
        vec3 alpSoil = vec3(0.18, 0.165, 0.125) * (0.76 + 0.42 * nGrit);
        vec3 alpMoss = vec3(0.13, 0.175, 0.095) * (0.82 + 0.34 * nMd);
        vec3 moabDust = vec3(0.36, 0.23, 0.15) * (0.82 + 0.34 * nGrit);
        vec3 moabSoil = vec3(0.34, 0.185, 0.105) * (0.78 + 0.40 * nGrit);
        vec3 moabEdge = vec3(0.30, 0.165, 0.092) * (0.82 + 0.34 * nMd);
        vec3 dustCol = mix(alpDust, moabDust, uVergeMoab);
        vec3 soilCol = mix(alpSoil, moabSoil, uVergeMoab);
        vec3 edgeCol = mix(alpMoss, moabEdge, uVergeMoab);
        vec3 col = mix(dustCol, soilCol, smoothstep(0.18, 0.54, t));
        col = mix(col, edgeCol, smoothstep(0.56, 0.92, t));
        float wetV = clamp(uVergeWetness, 0.0, 1.0);
        col *= mix(1.0, 0.52, wetV);
        diffuseColor = vec4(col, alpha);
      `)
      .replace("#include <roughnessmap_fragment>", `
        #include <roughnessmap_fragment>
        roughnessFactor = mix(0.92, 0.52, clamp(uVergeWetness, 0.0, 1.0));
      `);
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      wetSurface: true,
      cloudStrength: 0.72,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
  };

  const pitWorld = (along, zOff) => {
    const wx = base[0] + th0[0] * along + fwdOut[0] * zOff;
    const wz = base[2] + th0[2] * along + fwdOut[2] * zOff;
    return [wx, sampleH(wx, wz) + 0.008, wz];
  };

  const Z_PIT_IN = -5.78 + ws;
  const Z_PIT_OUT = 0.55;
  // The apron changes slope at the drainage channel. A coarse ribbon
  // bridged that crease by 4 cm, hiding the grate and breaking the paint.
  const CROSS_FRACS = Array.from({ length: 33 }, (_, i) => i / 32);
  for (const z of [-4.55, -4.42, -4.29, -4.20]) {
    CROSS_FRACS.push((z + ws - Z_PIT_IN) / (Z_PIT_OUT - Z_PIT_IN));
  }
  CROSS_FRACS.sort((a, b) => a - b);
  const ribbonCols = CROSS_FRACS.length + 2; // a lip on each side of the deck

  // Sample the pavement across its full width, including the two feathered edges.
  // (relying on polygonOffset instead of multi-probe ceiling hover so tires never sink into pit asphalt!)
  const buildSubdividedRibbon = (stations, mat, name, solidOuter = false) => {
    const nSt = stations.length;
    const cols = ribbonCols;
    const positions = [];
    const uvs = [];
    const edgeAttrs = []; // vec2(trackAlpha, grassLipFade)
    const indices = [];
    let accumLen = 0;

    for (let i = 0; i < nSt; i++) {
      const st = stations[i];
      if (i > 0) {
        const prev = stations[i - 1];
        const mx0 = 0.5 * (prev.inX + prev.outX);
        const mz0 = 0.5 * (prev.inZ + prev.outZ);
        const mx1 = 0.5 * (st.inX + st.outX);
        const mz1 = 0.5 * (st.inZ + st.outZ);
        accumLen += Math.hypot(mx1 - mx0, mz1 - mz0);
      }
      const dx = st.outX - st.inX;
      const dz = st.outZ - st.inZ;
      const wSpan = Math.hypot(dx, dz);
      const ox = wSpan > 1e-4 ? dx / wSpan : fwdOut[0];
      const oz = wSpan > 1e-4 ? dz / wSpan : fwdOut[2];
      const vCoord = accumLen * 0.085;

      // Exact split between track-merge seam (only when physically flush with main track!) vs grass gore border
      const flush = st.flushTrack ?? 0;
      const onTrack = smooth01((flush - 0.86) / 0.14);
      const onGrassIn = 1.0 - onTrack;
      const tipPin = st.tipPin ?? 0;
      const minClear = solidOuter ? 0.010 : 0.008;

      // Col 0: Flush inner lip (C1-continuous blend from 0.12m bitumen crumble over grass -> 0.18m alpha=0 feather onto main track!)
      const lipInDist = 0.12 * onGrassIn + 0.18 * onTrack;
      const isX = st.inX - ox * lipInDist;
      const isZ = st.inZ - oz * lipInDist;
      const grassLipY = sampleH(isX, isZ) + 0.005;
      const isY = grassLipY * onGrassIn + (st.trackEdgeY + 0.004) * onTrack;
      positions.push(isX, isY, isZ);
      uvs.push(0.01, vCoord);
      edgeAttrs.push(1.0 - onTrack, onGrassIn);

      // Cross-section of the paved deck.
      for (let c = 0; c < CROSS_FRACS.length; c++) {
        const s = CROSS_FRACS[c];
        const vx = st.inX + dx * s;
        const vz = st.inZ + dz * s;
        // Blend flush to visual main-track road edge strictly when physically on-track (onTrack > 0)
        // and within the 0.35 m physical overlap band — NEVER lifting off-track apron vertices!
        const edgeProx = 1.0 - smooth01((s * wSpan) / 0.35);
        const lock = Math.max(onTrack, tipPin) * edgeProx;
        const safeY = sampleH(vx, vz) + minClear;
        const vy = safeY * (1.0 - lock) + (st.trackEdgeY + 0.006) * lock;
        positions.push(vx, vy, vz);
        // The first longitudinal stripe must run beside the drain, not
        // under it. Preserve the working-lane split and garage-side UVs.
        const u = .03 + s * .91;
        const gutter = solidOuter && isWideTwoLane ? .033 * (1 - Math.min(1, Math.abs(s - .15) / .23)) : 0;
        uvs.push(u - gutter, vCoord);
        // Smoothly feather col 1 only as the inner edge physically overlaps main track asphalt
        const trackA = c === 0 ? (1.0 - 0.38 * onTrack) : 1.0;
        edgeAttrs.push(trackA, 0.0);
      }

      // Flush outer lip (0.12m flush bitumen crumble over grass, OR 100% opaque solid concrete tucked under pit garages!)
      const outLipAmt = solidOuter ? 0.0 : smooth01(wSpan / 1.4);
      const osX = st.outX + ox * (solidOuter ? 0.14 : 0.12 * outLipAmt);
      const osZ = st.outZ + oz * (solidOuter ? 0.14 : 0.12 * outLipAmt);
      const osY = solidOuter
        ? sampleH(osX, osZ) + 0.010
        : (outLipAmt > 0.02
          ? sampleH(osX, osZ) + 0.005
          : st.trackEdgeY + 0.004);
      positions.push(osX, osY, osZ);
      uvs.push(0.96, vCoord);
      edgeAttrs.push(1.0, outLipAmt);

      if (i > 0) {
        const b0 = (i - 1) * cols;
        const b1 = i * cols;
        for (let c = 0; c < cols - 1; c++) {
          indices.push(b0 + c, b1 + c, b1 + c + 1);
          indices.push(b0 + c, b1 + c + 1, b0 + c + 1);
        }
      }
    }

    // Ensure consistent front-facing (+Y skyward) winding regardless of left/right procedural pit side
    if (indices.length >= 3) {
      let sumNy = 0;
      for (let t = 0; t < indices.length; t += 3) {
        const i0 = indices[t] * 3, i1 = indices[t + 1] * 3, i2 = indices[t + 2] * 3;
        const ax = positions[i1] - positions[i0], az = positions[i1 + 2] - positions[i0 + 2];
        const bx = positions[i2] - positions[i0], bz = positions[i2 + 2] - positions[i0 + 2];
        sumNy += az * bx - ax * bz;
      }
      if (sumNy < 0) {
        for (let t = 0; t < indices.length; t += 3) {
          const tmp = indices[t + 1];
          indices[t + 1] = indices[t + 2];
          indices[t + 2] = tmp;
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute("aPitEdge", new THREE.Float32BufferAttribute(edgeAttrs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    // Smooth skyward (+Y) normals across EVERY column including edge lips so zero dark bevel seams appear!
    const nAttr = geo.getAttribute("normal");
    if (nAttr) {
      for (let i = 0; i < nSt; i++) {
        for (let c = 0; c < cols; c++) {
          const vi = i * cols + c;
          const nx = nAttr.getX(vi) * 0.20;
          const ny = Math.max(0.96, nAttr.getY(vi));
          const nz = nAttr.getZ(vi) * 0.20;
          const inv = 1 / Math.hypot(nx, ny, nz);
          nAttr.setXYZ(vi, nx * inv, ny * inv, nz * inv);
        }
      }
      nAttr.needsUpdate = true;
    }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.userData.skipShadowCast = true;
    return mesh;
  };

  // Build flush terrain-hugging weathered dirt/gravel verge apron strips along grass-bordered pit edges
  const buildVergeShoulder = (stations, side, name) => {
    const nSt = stations.length;
    if (nSt < 2) return null;
    // 4-column profile: [-0.16m dusty asphalt overlap, 0.0m bitumen rim, +0.34m compacted gravel, +0.92m grass blend tip]
    const OFFSETS = [-0.16, 0.0, 0.34, 0.92];
    const PROFILES = [0.0, 0.28, 0.62, 1.0];
    const cols = OFFSETS.length;
    const positions = [];
    const normals = [];
    const profiles = [];
    const indices = [];

    for (let i = 0; i < nSt; i++) {
      const st = stations[i];
      const dx = st.outX - st.inX;
      const dz = st.outZ - st.inZ;
      const wSpan = Math.hypot(dx, dz);
      const ox = wSpan > 1e-4 ? dx / wSpan : fwdOut[0];
      const oz = wSpan > 1e-4 ? dz / wSpan : fwdOut[2];

      const isInner = side === "inner";
      const dirX = isInner ? -ox : ox;
      const dirZ = isInner ? -oz : oz;
      const baseX = isInner ? st.inX : st.outX;
      const baseZ = isInner ? st.inZ : st.outZ;
      const baseDeckY = isInner
        ? sampleH(st.inX, st.inZ) + 0.008
        : sampleH(st.outX, st.outZ) + 0.008;

      const flush = st.flushTrack ?? 0;
      const wgt = isInner
        ? (1.0 - smooth01((flush - 0.74) / 0.24)) * smooth01(wSpan / 1.1)
        : smooth01(wSpan / 1.3);

      for (let c = 0; c < cols; c++) {
        const dist = OFFSETS[c] * (c === 0 ? Math.min(1.0, wSpan * 0.25) : Math.max(0.15, wgt));
        const vx = baseX + dirX * dist;
        const vz = baseZ + dirZ * dist;
        const hTer = sampleH(vx, vz);
        let vy;
        if (c === 0) {
          vy = baseDeckY + 0.003;
        } else if (c === 1) {
          vy = Math.max(hTer + 0.006, baseDeckY - 0.001);
        } else if (c === 2) {
          vy = hTer + 0.006;
        } else {
          vy = hTer + 0.004;
        }
        positions.push(vx, vy, vz);
        normals.push(0, 1, 0);
        profiles.push(PROFILES[c], wgt);
      }

      if (i > 0) {
        const b0 = (i - 1) * cols;
        const b1 = i * cols;
        for (let c = 0; c < cols - 1; c++) {
          indices.push(b0 + c, b1 + c, b1 + c + 1);
          indices.push(b0 + c, b1 + c + 1, b0 + c + 1);
        }
      }
    }

    // Ensure +Y front-facing winding
    if (indices.length >= 3) {
      let sumNy = 0;
      for (let t = 0; t < indices.length; t += 3) {
        const i0 = indices[t] * 3, i1 = indices[t + 1] * 3, i2 = indices[t + 2] * 3;
        const ax = positions[i1] - positions[i0], az = positions[i1 + 2] - positions[i0 + 2];
        const bx = positions[i2] - positions[i0], bz = positions[i2 + 2] - positions[i0 + 2];
        sumNy += az * bx - ax * bz;
      }
      if (sumNy < 0) {
        for (let t = 0; t < indices.length; t += 3) {
          const tmp = indices[t + 1];
          indices[t + 1] = indices[t + 2];
          indices[t + 2] = tmp;
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute("aVergeProfile", new THREE.Float32BufferAttribute(profiles, 2));
    geo.setIndex(indices);
    const mesh = new THREE.Mesh(geo, vergeMat);
    mesh.name = name;
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.renderOrder = 2;
    mesh.userData.skipShadowCast = true;
    return mesh;
  };

  const straightMat = wirePitAtmo(new THREE.MeshStandardMaterial({
    map: pitTex,
    normalMap: pitDetailMaps.normalMap,
    normalScale: new THREE.Vector2(0.16, 0.16),
    roughnessMap: pitDetailMaps.roughnessMap,
    roughness: 0.86,
    metalness: 0.04,
    transparent: true,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  }), "ApexPitStraight2026_v5");

  const throatMat = wirePitAtmo(new THREE.MeshStandardMaterial({
    map: throatTex,
    normalMap: throatDetailMaps.normalMap,
    normalScale: new THREE.Vector2(0.16, 0.16),
    roughnessMap: throatDetailMaps.roughnessMap,
    roughness: 0.86,
    metalness: 0.04,
    transparent: true,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  }), "ApexPitThroat2026_v5");

  const STRAIGHT_N = Math.ceil(mouthOutAlong - mouthInAlong);
  const straightStations = [];
  for (let i = 0; i <= STRAIGHT_N; i++) {
    const a = mouthInAlong + (mouthOutAlong - mouthInAlong) * (i / STRAIGHT_N);
    const pIn = pitWorld(a, Z_PIT_IN);
    const pOut = pitWorld(a, Z_PIT_OUT);
    straightStations.push({
      inX: pIn[0], inY: pIn[1], inZ: pIn[2],
      outX: pOut[0], outY: pOut[1], outZ: pOut[2],
      trackEdgeY: pIn[1],
      flushTrack: 0.0,
      tipPin: 0.0,
    });
  }
  const straightMesh = buildSubdividedRibbon(straightStations, straightMat, "Pit lane asphalt", true);
  straightMesh.renderOrder = 1;
  group.add(straightMesh);
  const straightInVerge = buildVergeShoulder(straightStations, "inner", "Pit straight inner verge");
  if (straightInVerge) group.add(straightInVerge);

  // One batch of paint, in real metres. The dashed line at the blend
  // becomes a continuous channel before the barrier nose. At the fan-out,
  // hatching separates the working apron from the through lane.
  const paint = [];
  // A station chord can bridge a dip in the ground. Follow the two actual
  // triangles of its ribbon cell wherever the old ground clearance runs out.
  // This runs once at construction, in the pit's local along/outward frame.
  const makeStripePoint = (stations, deck) => {
    let row = 1;
    return (along, z) => {
      const p = pitWorld(along, z);
      let y = p[1] + .014;
      // Guides follow the rows in order, except at chevrons and stripe ends.
      while (row + 1 < stations.length && along > stations[row].along) row++;
      while (row > 1 && along < stations[row - 1].along) row--;
      const a = stations[row - 1], b = stations[row];
      const t = (along - a.along) / (b.along - a.along);
      const wa = a.outer - a.inner, wb = b.outer - b.inner;
      const span = (1 - t) * wa + t * wb;
      const offset = z - ((1 - t) * a.inner + t * b.inner);
      if (t >= 0 && t <= 1 && wa > 0 && wb > 0 && offset >= 0 && offset <= span) {
        let col = 0;
        while (offset > CROSS_FRACS[col + 1] * span) col++;
        const u = offset - CROSS_FRACS[col] * span;
        const width = CROSS_FRACS[col + 1] - CROSS_FRACS[col];
        const i = (row - 1) * ribbonCols + col + 1, j = i + ribbonCols; // skip the lip
        // The diagonal joins i to j+1. Walk the far row first, then the near row.
        const far = Math.min(t, u / (width * wb));
        const near = Math.max(0, (u - t * width * wb) / (width * wa));
        const top = deck.getY(i) * (1 - t - near) + deck.getY(i + 1) * near
          + deck.getY(j) * (t - far) + deck.getY(j + 1) * far;
        // The .32 m paint segments straddle creases. Allow 12 mm at
        // vertices for the rise between them, retaining the usual 14 mm on flat ground.
        y = Math.max(y, top + .012);
      }
      paint.push(p[0], y, p[2]);
    };
  };
  const stripe = (put, x0, z0, x1, z1, width) => {
    const a = x1 - x0, b = z1 - z0, len = Math.hypot(a, b) || 1, scale = .5 * width / len;
    const point = (x, z, side) => put(x - side * b * scale, z + side * a * scale);
    const n = Math.ceil(len / .32);
    for (let i = 0; i < n; i++) {
      const x = x0 + a * i / n, z = z0 + b * i / n, u = x + a / n, v = z + b / n;
      point(x, z, -1); point(u, v, -1); point(x, z, 1);
      point(x, z, 1); point(u, v, -1); point(u, v, 1);
    }
  };
  const guide = (s, side) => {
    const flare = smooth01(1 - (Math.abs(s.along) - mouthOutAlong) / 17);
    const dz = side < 0 ? -2.42 + .91 * flare : 2.35 - .20 * flare;
    return Math.max(s.inner + .25, Math.min(s.outer - .25, s.center + dz));
  };
  // Use the measured outside edge and AI route from the authoritative layout.
  // Include both boundary stations so there can be no seam at the apron.
  for (const name of ["entry", "exit"]) {
    const stations = pitLane[name].sections.map(row => {
      const a = pitWorld(row.along, row.inner), b = pitWorld(row.along, row.outer);
      return { ...row, inX: a[0], inZ: a[2], outX: b[0], outZ: b[2] };
    });
    const throat = buildSubdividedRibbon(stations, throatMat, "Pit " + name + " throat");
    group.add(throat);
    const put = makeStripePoint(stations, throat.geometry.getAttribute("position"));
    for (let i = 1; i < stations.length; i++) {
      const a = stations[i - 1], b = stations[i];
      if (Math.min(a.outer - a.inner, b.outer - b.inner) < 1.0) continue;
      stripe(put, a.along, guide(a, 1), b.along, guide(b, 1), .14);
      if (a.flushTrack < .5 || i % 2) stripe(put, a.along, guide(a, -1), b.along, guide(b, -1), .14);
      if (Math.min(a.outer - a.center, b.outer - b.center) > 3.7) {
        stripe(put, a.along, guide(a, 1) + .28, b.along, b.outer - .72, .17);
      }
      // A pair of chevrons follows the local tangent. Both point in race
      // direction even when the pits move to the other side of the circuit.
      if (i === Math.round(stations.length * .52) && b.center > b.inner + 1.5) {
        const slope = (b.center - a.center) / (b.along - a.along);
        for (const d of [-1.2, .25]) for (const side of [-1, 1]) {
          stripe(put, b.along + d - 1, b.center + slope * (d - 1) + side * .72,
            b.along + d, b.center + slope * d, .20);
        }
      }
    }
    for (const side of ["inner", "outer"]) {
      const verge = buildVergeShoulder(stations, side, "Pit " + name + " " + side + " verge");
      if (verge) group.add(verge);
    }
  }

  addPitEntryPaint(paint, track, layout);
  const paintGeo = new THREE.BufferGeometry();
  paintGeo.setAttribute("position", new THREE.Float32BufferAttribute(paint, 3));
  const guides = new THREE.Mesh(paintGeo, new THREE.MeshBasicMaterial({
    color: 0xd7dcdf, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  }));
  guides.name = "Pit entry and exit markings";
  guides.userData.skipShadowCast = true;
  guides.renderOrder = 2;
  group.add(guides);

  // Local pit helper (along = forward along th0, zOff = outward along fwdOut)
  const pitPos = (along, yOff, zOff) => {
    const wx = base[0] + th0[0] * along + fwdOut[0] * zOff;
    const wz = base[2] + th0[2] * along + fwdOut[2] * zOff;
    return [wx, sampleH(wx, wz) + yOff, wz];
  };
  const pitYaw = Math.atan2(th0[0], th0[2]);

  // 2b. Authentic Painted Pit Box Markings + Curved Vulcanized Rubber Launch Skid Marks
  const garageSideX = pitLane.sideOut;
  const drawPitBoxCanvas = (ctx, w, h, isPlayer) => {
    ctx.clearRect(0, 0, w, h);
    // 180-deg transform so text & front stop-bars read right-side-up & un-mirrored along +Z pit travel!
    ctx.save();
    ctx.translate(w, h);
    ctx.scale(-1, -1);

    // Fast-lane edge in drawn space: when garageSideX > 0, fast lane is local -X -> drawn right edge (x = w)
    const fastOnRight = garageSideX > 0;
    const fastEdgeX = fastOnRight ? w - 20 : 20;
    const dirToFast = fastOnRight ? 1 : -1;

    // Subtle dark vulcanized rubber burnout & pit-launch tire streaks arcing diagonally into fast lane (Ref Photo 1 & 2!)
    const drawSkid = (sx, sy, ex, ey, widthPx, alpha) => {
      const grad = ctx.createLinearGradient(sx, sy, ex, ey);
      grad.addColorStop(0, `rgba(12,14,18,${alpha * 0.35})`);
      grad.addColorStop(0.28, `rgba(10,12,16,${alpha})`);
      grad.addColorStop(0.75, `rgba(14,16,20,${alpha * 0.72})`);
      grad.addColorStop(1, "rgba(14,16,20,0)");
      ctx.strokeStyle = grad;
      ctx.lineWidth = widthPx;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo(sx + dirToFast * 28, (sy + ey) * 0.46, ex, ey);
      ctx.stroke();
    };
    const lWheelX = w * 0.29;
    const rWheelX = w * 0.71;
    // Heavy rear-tire launch rubber arcs + faint front-tire scrub lines
    drawSkid(lWheelX, h * 0.78, lWheelX + dirToFast * 128, h * 0.04, 46, isPlayer ? 0.42 : 0.34);
    drawSkid(rWheelX, h * 0.78, rWheelX + dirToFast * 128, h * 0.04, 46, isPlayer ? 0.42 : 0.34);
    drawSkid(lWheelX, h * 0.34, lWheelX + dirToFast * 96, h * 0.02, 32, 0.20);
    drawSkid(rWheelX, h * 0.34, rWheelX + dirToFast * 96, h * 0.02, 32, 0.20);

    // Clean white dashed working-lane boundary along fast-lane side (Ref Photo 1 & Ref Photo 2!)
    ctx.fillStyle = "rgba(238, 241, 244, 0.84)";
    for (let dy = 24; dy < h - 24; dy += 116) {
      ctx.fillRect(fastEdgeX - 8, dy, 16, 68);
    }
    // Crisp corner L-ticks marking the pit-box stall envelope
    const drawCornerL = (cx, cy, sx, sy, color) => {
      ctx.fillStyle = color;
      ctx.fillRect(cx, cy, sx * 76, sy * 14);
      ctx.fillRect(cx, cy, sx * 14, sy * 76);
    };
    const cornerCol = isPlayer ? "rgba(244, 247, 250, 0.90)" : "rgba(232, 236, 240, 0.72)";
    drawCornerL(34, 24, 1, 1, cornerCol);
    drawCornerL(w - 34, 24, -1, 1, cornerCol);
    drawCornerL(34, h - 24, 1, -1, cornerCol);
    drawCornerL(w - 34, h - 24, -1, -1, cornerCol);

    // Photorealistic painted yellow T-stop front & rear wheel alignment marks (Ref Photo 1 & Ref Photo 2!)
    const drawYellowT = (tx, ty, flipY = false) => {
      ctx.fillStyle = "rgba(238, 194, 38, 0.90)";
      // Horizontal wheel-stop crossbar
      ctx.fillRect(tx - 64, ty - 9, 128, 18);
      // Longitudinal tire-track stem
      ctx.fillRect(tx - 9, flipY ? ty - 68 : ty, 18, 68);
    };
    drawYellowT(lWheelX, h * 0.22, false);
    drawYellowT(rWheelX, h * 0.22, false);
    drawYellowT(lWheelX, h * 0.76, true);
    drawYellowT(rWheelX, h * 0.76, true);

    if (isPlayer) {
      // Crisp Box #27 red/white front tire stop bar + clean high-visibility #27 APEX stencil
      ctx.fillStyle = "rgba(224, 42, 34, 0.92)";
      ctx.fillRect(54, h * 0.105, w - 108, 30);
      ctx.fillStyle = "rgba(244, 247, 250, 0.92)";
      ctx.fillRect(54, h * 0.138, w - 108, 12);
      // Subtle crisp cyan/white driver sighting bar right ahead of stop line (visible 150 m away without cartoon neon!)
      ctx.fillStyle = "rgba(92, 224, 248, 0.82)";
      ctx.fillRect(w * 0.22, h * 0.072, w * 0.56, 12);
      // Bold stenciled "27" & "APEX" painted directly onto pit concrete
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "rgba(244, 246, 248, 0.92)";
      ctx.font = "italic 900 184px system-ui, sans-serif";
      ctx.fillText("27", w * 0.5, h * 0.44);
      ctx.fillStyle = "rgba(224, 42, 34, 0.92)";
      ctx.fillRect(w * 0.20, h * 0.545, w * 0.60, 8);
      ctx.fillStyle = "rgba(240, 244, 248, 0.88)";
      ctx.font = "800 58px system-ui, sans-serif";
      ctx.fillText("APEX PIT", w * 0.5, h * 0.605);
      ctx.fillStyle = "rgba(238, 194, 38, 0.90)";
      ctx.font = "800 34px system-ui, sans-serif";
      ctx.fillText("BOX STOP", w * 0.5, h * 0.865);
    } else {
      // Crisp white front tire stop bar on rival boxes
      ctx.fillStyle = "rgba(236, 240, 244, 0.80)";
      ctx.fillRect(68, h * 0.115, w - 136, 20);
    }

    // Subtle tarmac grain scuffing across paint so markings look authentically driven-over
    ctx.globalCompositeOperation = "destination-out";
    for (let k = 0; k < 420; k++) {
      const gx = (k * 97) % w;
      const gy = (k * 233) % h;
      ctx.fillStyle = `rgba(0,0,0,${0.08 + ((k * 17) % 10) * 0.018})`;
      ctx.fillRect(gx, gy, 3 + (k % 5), 2 + (k % 4));
    }
    ctx.restore();
  };

  const boxTexPlayer = makeCanvasTexture(512, 1024, (ctx, w, h) => drawPitBoxCanvas(ctx, w, h, true));
  const boxTexRival = makeCanvasTexture(512, 1024, (ctx, w, h) => drawPitBoxCanvas(ctx, w, h, false));

  const playerBoxMat = new THREE.MeshStandardMaterial({
    map: boxTexPlayer,
    transparent: true,
    depthWrite: false,
    roughness: 0.78,
    metalness: 0.04,
    emissive: new THREE.Color(0x162228),
    emissiveIntensity: 0.22,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -6,
  });
  playerBoxMat.userData.allowTransparentAtmo = true;
  playerBoxMat.userData.pitBoxDecal = true;
  const rivalBoxMat = new THREE.MeshStandardMaterial({
    map: boxTexRival,
    transparent: true,
    depthWrite: false,
    roughness: 0.84,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -6,
  });
  rivalBoxMat.userData.allowTransparentAtmo = true;
  rivalBoxMat.userData.pitBoxDecal = true;

  const cosPitYaw = Math.cos(pitYaw);
  const sinPitYaw = Math.sin(pitYaw);
  function groundedPaint(p, width, depth, cols, rows, offsetZ = 0) {
    const geo = new THREE.PlaneGeometry(width, depth, cols, rows);
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, 0, offsetZ);
    const pos = geo.attributes.position;
    for (let vi = 0; vi < pos.count; vi++) {
      const lx = pos.getX(vi), lz = pos.getZ(vi);
      const wx = p[0] + lx * cosPitYaw + lz * sinPitYaw;
      const wz = p[2] - lx * sinPitYaw + lz * cosPitYaw;
      pos.setY(vi, sampleH(wx, wz) + 0.016 - p[1]);
    }
    geo.computeVertexNormals();
    return geo;
  }
  for (const bx of boxes) {
    const p = pitPos(bx.along, 0.014, bx.zOff);
    const padGeo = groundedPaint(p, 2.65, 5.8, 4, 8);
    const pad = new THREE.Mesh(padGeo, bx.isPlayer ? playerBoxMat : rivalBoxMat);
    pad.name = bx.isPlayer ? "Pit box 27 pad" : "Pit box pad";
    pad.renderOrder = 3;
    pad.userData.skipShadowCast = true;
    pad.position.set(p[0], p[1], p[2]);
    pad.rotation.y = pitYaw;
    group.add(pad);
  }

  // 2c. Galvanized Steel Space-Frame Lattice Portal Gantries + 5-Lamp LED Pit-Exit Traffic Light Tree
  const steelDark = new THREE.MeshStandardMaterial({ color: 0x33363a, roughness: 0.52, metalness: 0.35 });
  const galvSteelMat = new THREE.MeshStandardMaterial({ color: 0xaeb6c0, roughness: 0.38, metalness: 0.78 });
  const plinthConcMat = new THREE.MeshStandardMaterial({ color: 0x9c9d98, roughness: 0.88, metalness: 0.04 });
  const upAxis = new THREE.Vector3(0, 1, 0);
  const makeStrutGeo = (x0, y0, z0, x1, y1, z1, r, sides = 6) => {
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const len = Math.hypot(dx, dy, dz);
    const geo = new THREE.CylinderGeometry(r, r, Math.max(0.01, len), sides);
    const dir = new THREE.Vector3(dx, dy, dz).normalize();
    geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(upAxis, dir));
    geo.translate((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5);
    return geo;
  };
  const makeBoxPart = (bw, bh, bd, x, y, z, rx = 0, ry = 0, rz = 0) => {
    const geo = new THREE.BoxGeometry(bw, bh, bd);
    if (rx) geo.rotateX(rx);
    if (ry) geo.rotateY(ry);
    if (rz) geo.rotateZ(rz);
    geo.translate(x, y, z);
    return geo;
  };

  const exitGreenLedMat = new THREE.MeshStandardMaterial({
    color: 0x10441c,
    emissive: new THREE.Color(0x22ff58),
    emissiveIntensity: 2.8,
    roughness: 0.16,
    metalness: 0.08,
  });
  const exitRedLedMat = new THREE.MeshStandardMaterial({
    color: 0x1a0808,
    emissive: new THREE.Color(0x9a1c16),
    emissiveIntensity: 0.0,
    roughness: 0.18,
    metalness: 0.08,
  });
  const exitBlueLedMat = new THREE.MeshStandardMaterial({
    color: 0x0e2854,
    emissive: new THREE.Color(0x1c94ff),
    emissiveIntensity: 0,
    roughness: 0.16,
    metalness: 0.08,
  });
  const radarAmberLedMat = new THREE.MeshStandardMaterial({
    color: 0x4a2a08,
    emissive: new THREE.Color(0xff9c1c),
    emissiveIntensity: 2.0,
    roughness: 0.18,
    metalness: 0.08,
  });

  const buildPitGantry = (along, signTitle, signSub, accentHex, isExit = false) => {
    const g = new THREE.Group();
    const pMid = pitPos(along, 0, -2.9 + ws * 0.5);
    g.position.set(pMid[0], pMid[1], pMid[2]);
    g.rotation.y = pitYaw;
    const spanW = 5.95 - ws;
    const h = 4.35;

    // 1. Weathered concrete base plinths anchored cleanly below terrain (-0.95 .. +0.42 m)
    const plinthGeos = [];
    for (const sx of [-spanW * 0.5, spanW * 0.5]) {
      plinthGeos.push(makeBoxPart(0.58, 1.38, 0.58, sx, -0.26, 0));
      plinthGeos.push(makeBoxPart(0.64, 0.08, 0.64, sx, 0.42, 0));
    }
    const plinthMesh = new THREE.Mesh(mergeSimpleGeos(plinthGeos), plinthConcMat);
    plinthMesh.castShadow = true;
    plinthMesh.receiveShadow = true;
    g.add(plinthMesh);

    // 2. Galvanized steel 4-chord box-lattice portal legs + overhead space-frame bridge truss
    const trussGeos = [];
    const legHalf = 0.17;
    const legBot = 0.46;
    const legTop = h + 0.82;
    const legBays = 6;
    for (const sx of [-spanW * 0.5, spanW * 0.5]) {
      // Base anchor flange plate
      trussGeos.push(makeBoxPart(0.46, 0.05, 0.46, sx, legBot, 0));
      // 4 vertical corner steel chords
      for (const ox of [-legHalf, legHalf]) {
        for (const oz of [-legHalf, legHalf]) {
          trussGeos.push(makeStrutGeo(sx + ox, legBot, oz, sx + ox, legTop, oz, 0.028, 6));
        }
      }
      // Horizontal rungs + alternating diagonal lattice X-bracing
      for (let b = 0; b < legBays; b++) {
        const y0 = legBot + (b / legBays) * (legTop - legBot);
        const y1 = legBot + ((b + 1) / legBays) * (legTop - legBot);
        const flip = b % 2 === 0;
        for (const oz of [-legHalf, legHalf]) {
          trussGeos.push(makeStrutGeo(sx - legHalf, y1, oz, sx + legHalf, y1, oz, 0.017, 5));
          trussGeos.push(makeStrutGeo(
            sx + (flip ? -legHalf : legHalf), y0, oz,
            sx + (flip ? legHalf : -legHalf), y1, oz,
            0.015, 5,
          ));
        }
        for (const ox of [-legHalf, legHalf]) {
          trussGeos.push(makeStrutGeo(sx + ox, y1, -legHalf, sx + ox, y1, legHalf, 0.017, 5));
          trussGeos.push(makeStrutGeo(
            sx + ox, y0, flip ? -legHalf : legHalf,
            sx + ox, y1, flip ? legHalf : -legHalf,
            0.015, 5,
          ));
        }
      }
    }
    // Overhead space-frame lattice bridge truss (cleanly ABOVE signboard at y = h + 0.26 .. h + 0.82)
    const trBot = h + 0.26;
    const trTop = h + 0.82;
    const trHalfZ = 0.18;
    const trSpanHalf = spanW * 0.5 + 0.24;
    for (const ty of [trBot, trTop]) {
      for (const oz of [-trHalfZ, trHalfZ]) {
        trussGeos.push(makeStrutGeo(-trSpanHalf, ty, oz, trSpanHalf, ty, oz, 0.028, 6));
      }
    }
    const bridgeBays = Math.max(10, Math.round(spanW * 1.7));
    for (let k = 0; k <= bridgeBays; k++) {
      const bx = -trSpanHalf + (k / bridgeBays) * (trSpanHalf * 2);
      for (const oz of [-trHalfZ, trHalfZ]) {
        trussGeos.push(makeStrutGeo(bx, trBot, oz, bx, trTop, oz, 0.016, 5));
      }
      trussGeos.push(makeStrutGeo(bx, trBot, -trHalfZ, bx, trBot, trHalfZ, 0.016, 5));
      trussGeos.push(makeStrutGeo(bx, trTop, -trHalfZ, bx, trTop, trHalfZ, 0.016, 5));
      if (k < bridgeBays) {
        const bxNext = -trSpanHalf + ((k + 1) / bridgeBays) * (trSpanHalf * 2);
        const up = k % 2 === 0;
        for (const oz of [-trHalfZ, trHalfZ]) {
          trussGeos.push(makeStrutGeo(bx, up ? trBot : trTop, oz, bxNext, up ? trTop : trBot, oz, 0.015, 5));
        }
      }
    }
    // Signboard vertical steel hanger brackets
    for (const hx of [-1.75, 1.75]) {
      trussGeos.push(makeStrutGeo(hx, h + 0.26, 0, hx, h - 0.18, 0, 0.024, 6));
    }
    const trussMesh = new THREE.Mesh(mergeSimpleGeos(trussGeos), galvSteelMat);
    trussMesh.name = isExit ? "Pit exit gantry lattice truss" : "Pit entry gantry lattice truss";
    trussMesh.castShadow = true;
    g.add(trussMesh);

    // 3. High-Contrast Illuminated SMD LED Matrix Speed-Limit Board (1024 x 256)
    const signTex = makeCanvasTexture(1024, 256, (ctx, w, h2) => {
      ctx.fillStyle = "#0b0f16";
      ctx.fillRect(0, 0, w, h2);
      // Subtle SMD LED matrix pixel scanlines
      ctx.fillStyle = "rgba(255,255,255,0.03)";
      for (let py = 0; py < h2; py += 6) ctx.fillRect(0, py, w, 1);
      // Top & bottom illuminated header strips
      ctx.fillStyle = accentHex;
      ctx.fillRect(0, 0, w, 16);
      ctx.fillRect(0, h2 - 16, w, 16);
      // Left Speed-Limit Roundel (Amber "80" on entry / Green checkered End-Limit on exit)
      const cx = 128, cy = h2 * 0.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 76, 0, Math.PI * 2);
      ctx.fillStyle = "#121822";
      ctx.fill();
      ctx.lineWidth = 14;
      ctx.strokeStyle = isExit ? "#28e070" : "#ff9d1c";
      ctx.stroke();
      if (isExit) {
        ctx.strokeStyle = "#e8f2ec";
        ctx.lineWidth = 12;
        ctx.beginPath();
        ctx.moveTo(cx - 46, cy + 46);
        ctx.lineTo(cx + 46, cy - 46);
        ctx.stroke();
        ctx.fillStyle = "#28e070";
        ctx.font = "900 44px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("80", cx, cy);
      } else {
        ctx.fillStyle = "#ffffff";
        ctx.font = "900 76px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("80", cx, cy + 2);
      }
      // Crisp LED Matrix lettering
      ctx.fillStyle = "#ffffff";
      ctx.font = "900 68px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(signTitle, w * 0.57, h2 * 0.39);
      ctx.fillStyle = accentHex;
      ctx.font = "800 38px system-ui, sans-serif";
      ctx.fillText(signSub, w * 0.57, h2 * 0.74);
    });
    const signMat = new THREE.MeshStandardMaterial({
      map: signTex,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: signTex,
      emissiveIntensity: 0.76,
      roughness: 0.32,
    });
    const board = new THREE.Mesh(new THREE.BoxGeometry(4.56, 0.94, 0.18), [
      steelDark, steelDark, steelDark, steelDark, signMat, signMat,
    ]);
    board.position.set(0, h - 0.16, 0);
    g.add(board);
    // Dark weather rain hood over LED board
    const hood = new THREE.Mesh(new THREE.BoxGeometry(4.66, 0.06, 0.32), steelDark);
    hood.position.set(0, h + 0.32, 0);
    g.add(hood);

    // 4. Dedicated Pit-Exit 5-Lamp LED Traffic Light Tree (Ref Photo 1!) OR Entry Speed-Trap Radar Pod
    if (isExit) {
      const lightHead = new THREE.Group();
      lightHead.name = "Pit exit traffic lights";
      lightHead.position.set(0, 3.44, 0);
      const bodyGeos = [
        makeBoxPart(2.26, 0.44, 0.24, 0, 0, 0),
        makeBoxPart(2.34, 0.04, 0.34, 0, 0.23, 0),
        makeStrutGeo(-0.85, 0.22, 0, -0.85, 0.46, 0, 0.022, 6),
        makeStrutGeo(0.85, 0.22, 0, 0.85, 0.46, 0, 0.022, 6),
      ];
      const greenGeos = [];
      const redGeos = [];
      const blueGeos = [];
      const pushLens = (arr, lx, ly, lz, r) => {
        const c = new THREE.CylinderGeometry(r, r, 0.024, 14);
        c.rotateX(Math.PI * 0.5);
        c.translate(lx, ly, lz);
        arr.push(c);
      };
      // 5 horizontal twin-lens traffic signal pods (upper GREEN pit-open + lower RED standby)
      for (let i = 0; i < 5; i++) {
        const lx = -0.88 + i * 0.38;
        for (const zDir of [-1, 1]) {
          // Hooded visor rings on both front (-Z oncoming!) and rear (+Z) faces
          const upperVisor = new THREE.CylinderGeometry(0.088, 0.088, 0.09, 12, 1, true);
          upperVisor.rotateX(Math.PI * 0.5);
          upperVisor.translate(lx, 0.10, zDir * 0.155);
          bodyGeos.push(upperVisor);
          const lowerVisor = new THREE.CylinderGeometry(0.088, 0.088, 0.09, 12, 1, true);
          lowerVisor.rotateX(Math.PI * 0.5);
          lowerVisor.translate(lx, -0.10, zDir * 0.155);
          bodyGeos.push(lowerVisor);
          pushLens(greenGeos, lx, 0.10, zDir * 0.125, 0.072);
          pushLens(redGeos, lx, -0.10, zDir * 0.125, 0.072);
        }
      }
      // Track-side BLUE merge-warning strobe lens at outer end of 5-lamp tree
      const blueX = 0.94;
      for (const zDir of [-1, 1]) {
        const bv = new THREE.CylinderGeometry(0.095, 0.095, 0.09, 12, 1, true);
        bv.rotateX(Math.PI * 0.5);
        bv.translate(blueX, 0.0, zDir * 0.155);
        bodyGeos.push(bv);
        pushLens(blueGeos, blueX, 0.0, zDir * 0.125, 0.078);
      }
      lightHead.add(new THREE.Mesh(mergeSimpleGeos(bodyGeos), steelDark));
      lightHead.add(new THREE.Mesh(mergeSimpleGeos(greenGeos), exitGreenLedMat));
      lightHead.add(new THREE.Mesh(mergeSimpleGeos(redGeos), exitRedLedMat));
      lightHead.add(new THREE.Mesh(mergeSimpleGeos(blueGeos), exitBlueLedMat));
      g.add(lightHead);
    } else {
      // Pit Entry Speed-Trap Radar & Optical Timing Camera Pods
      const radarGroup = new THREE.Group();
      radarGroup.name = "Pit entry speed radar";
      const rBodyGeos = [];
      const rLedGeos = [];
      for (const rx of [-1.42, 1.42]) {
        rBodyGeos.push(makeStrutGeo(rx, h - 0.62, 0, rx, h - 0.88, 0, 0.022, 6));
        rBodyGeos.push(makeBoxPart(0.24, 0.18, 0.34, rx, h - 0.94, 0, 0.32, 0, 0));
        const lens = new THREE.CylinderGeometry(0.048, 0.048, 0.04, 10);
        lens.rotateX(Math.PI * 0.5 + 0.32);
        lens.translate(rx, h - 0.98, -0.17);
        rLedGeos.push(lens);
      }
      radarGroup.add(new THREE.Mesh(mergeSimpleGeos(rBodyGeos), steelDark));
      radarGroup.add(new THREE.Mesh(mergeSimpleGeos(rLedGeos), radarAmberLedMat));
      g.add(radarGroup);
    }

    // 5. Painted speed-limit line + white optical timing loop strips on tarmac under gantry
    const lineMat = new THREE.MeshStandardMaterial({
      color: accentHex,
      roughness: 0.75,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -3,
    });
    const line = new THREE.Mesh(groundedPaint(pMid, spanW - .45, .42, 64, 2), lineMat);
    line.name = "Pit speed line";
    g.add(line);
    const whiteLoopMat = new THREE.MeshStandardMaterial({
      color: 0xeaeef2,
      roughness: 0.78,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    for (const lz of [-0.36, 0.36]) {
      const strip = new THREE.Mesh(groundedPaint(pMid, spanW - .55, .10, 64, 1, lz), whiteLoopMat);
      strip.name = "Pit timing loop";
      g.add(strip);
    }
    return g;
  };

  const inGantry = buildPitGantry(limitInAlong, "PIT IN · 80 KM/H", "SPEED LIMITER ON", "#ff9d1c", false);
  inGantry.name = "Pit entry gantry";
  group.add(inGantry);

  const outGantry = buildPitGantry(limitOutAlong, "PIT EXIT · END 80", "MERGE CLEANLY", "#28e070", true);
  outGantry.name = "Pit exit gantry";
  group.add(outGantry);
  group.userData.pitExitBlue = exitBlueLedMat;

  // The layout already accounts for the tyre stack at the wall nose and
  // samples the ground at its foot. Keep this post movable when struck.
  const post = layout.items?.find(item => item.tag === "pit_bollard");
  if (post) {
    const bollard = new THREE.Group();
    bollard.name = "Pit entry bollard";
    bollard.userData.dynamicTransform = true;
    bollard.position.fromArray(post.pos);
    const [radius, halfHeight] = post.half;
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(radius * .8, radius, 2 * halfHeight, 12),
      new THREE.MeshStandardMaterial({ color: 0xff5a18, emissive: 0x3a1000, emissiveIntensity: .35, roughness: .45 }),
    );
    body.position.y = halfHeight;
    bollard.add(body);
    const ring = new THREE.Mesh(
      new THREE.CylinderGeometry(radius * .89, radius * .93, .24, 12),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x444444, emissiveIntensity: .4, roughness: .35 }),
    );
    ring.position.y = 1.45 * halfHeight;
    bollard.add(ring);
    group.add(bollard);
    group.userData.bollard = { post, object: bollard };
  }

  // 2d. Box #27 Flanking Quilted Electric Tire-Blanket Warmers, Quick-Lift Jack, N2 Cage & Sculpted GPU-Animated Pit Crew!
  if (playerBox) {
    const bp = pitPos(playerBox.along, 0.008, playerBox.zOff);
    const boxGroup = new THREE.Group(), gunnerReels = [];
    boxGroup.name = "Pit box 27 crew";
    boxGroup.userData.skipProbe = true;
    boxGroup.position.set(bp[0], bp[1], bp[2]);
    boxGroup.rotation.y = pitYaw;

    // Materials for Box #27 apron equipment (tucked well back against the garage wall behind rear axle so NOTHING blocks front staging!)
    const blanketMat = new THREE.MeshStandardMaterial({ color: 0x3a414c, roughness: 0.82, metalness: 0.04 });
    const crimsonAnodMat = new THREE.MeshStandardMaterial({ color: 0xd8221c, roughness: 0.30, metalness: 0.58 });
    const brassValMat = new THREE.MeshStandardMaterial({ color: 0xc8a23e, roughness: 0.34, metalness: 0.78 });
    const cylinderTankMat = new THREE.MeshStandardMaterial({ color: 0x363d46, roughness: 0.44, metalness: 0.52 });
    const tempScreenMat = new THREE.MeshStandardMaterial({
      color: 0x102230,
      emissive: new THREE.Color(0x56ccff),
      emissiveIntensity: 1.85,
      roughness: 0.18,
    });

    // Procedural Soft Contact Shadow Decal Texture (grounds boots, jacks & dollies cleanly onto pit concrete)
    const contactShadowTex = makeCanvasTexture(128, 128, (ctx, w, h2) => {
      ctx.clearRect(0, 0, w, h2);
      const grad = ctx.createRadialGradient(w * 0.5, h2 * 0.5, 4, w * 0.5, h2 * 0.5, w * 0.48);
      grad.addColorStop(0.0, "rgba(4, 6, 10, 0.72)");
      grad.addColorStop(0.45, "rgba(4, 6, 10, 0.44)");
      grad.addColorStop(0.78, "rgba(4, 6, 10, 0.14)");
      grad.addColorStop(1.0, "rgba(4, 6, 10, 0.0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h2);
    });
    const staticShadowMat = new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -8,
    });
    const makeShadowOval = (sx, sz, x, z, rotY = 0) => {
      const g = new THREE.PlaneGeometry(sx, sz);
      g.rotateX(-Math.PI * 0.5);
      if (rotY) g.rotateY(rotY);
      g.translate(x, 0.013, z);
      return g;
    };

    // Quilted Electric Tire-Blanket Stack on Wheeled Dolly moved well back against garage wall (x = garageSideX * 2.55, z = -2.4)
    const twDarkGeos = [];
    const twRedGeos = [];
    const twMetalGeos = [];
    const twGlowGeos = [];
    const staticShadows = [];
    for (const tz of [-2.62, -3.42]) { // clear of the bottles beside them
      const tx = garageSideX * 2.55;
      staticShadows.push(makeShadowOval(1.05, 1.05, tx, tz));
      // Low wheeled steel dolly + 4 casters
      twMetalGeos.push(makeBoxPart(0.72, 0.055, 0.72, tx, 0.075, tz));
      for (const cx of [-0.26, 0.26]) {
        for (const cz of [-0.26, 0.26]) {
          const wh = new THREE.CylinderGeometry(0.032, 0.032, 0.035, 8);
          wh.rotateX(Math.PI * 0.5);
          wh.translate(tx + cx, 0.032, tz + cz);
          twDarkGeos.push(wh);
        }
      }
      // 3 stacked matte-black quilted thermal tire blankets + subtle team crimson bands + digital temperature boxes
      for (let st = 0; st < 3; st++) {
        const ty = 0.255 + st * 0.305;
        const tyre = warmTyre(-garageSideX * Math.PI * 0.5 + (st - 1) * 0.35), off = (st - 1) * 0.012;
        tyre.body.forEach((part, n) => (n > 1 ? twMetalGeos : twDarkGeos).push(part.translate(tx + off, ty, tz))); for (const part of tyre.seams) twMetalGeos.push(part.translate(tx + off, ty, tz));
        twRedGeos.push(tyre.band.translate(tx + off, ty, tz));
        const faceX = tx - garageSideX * 0.352;
        twMetalGeos.push(makeBoxPart(0.044, 0.115, 0.135, faceX, ty, tz));
        twGlowGeos.push(makeBoxPart(0.012, 0.044, 0.078, faceX - garageSideX * 0.026, ty + 0.01, tz));
      }
      // Coiled floor power umbilical ring tucked neatly beside dolly
      const cord = new THREE.TorusGeometry(0.14, 0.014, 6, 14);
      cord.rotateX(Math.PI * 0.5);
      cord.translate(tx - garageSideX * 0.20, 0.052, tz - 0.34);
      twDarkGeos.push(cord);
    }
    const warmerGroup = new THREE.Group();
    warmerGroup.name = "Pit box 27 tire warmers";
    warmerGroup.add(new THREE.Mesh(mergeSimpleGeos(twDarkGeos), blanketMat));
    warmerGroup.add(new THREE.Mesh(mergeSimpleGeos(twRedGeos), crimsonAnodMat));
    warmerGroup.add(new THREE.Mesh(mergeSimpleGeos(twMetalGeos), galvSteelMat));
    warmerGroup.add(new THREE.Mesh(mergeSimpleGeos(twGlowGeos), tempScreenMat));
    boxGroup.add(warmerGroup);

    // Pressurized 3-Cylinder Steel Nitrogen Bottle Cage tucked cleanly back along garage wall (behind rear crew!)
    {
      const nx = garageSideX * 2.48;
      const nz = -1.62;
      staticShadows.push(makeShadowOval(0.70, 1.12, nx, nz));
      const n2Group = new THREE.Group();
      n2Group.name = "Pit box 27 nitrogen cage";
      const cMetal = [makeBoxPart(0.38, 0.05, 0.78, nx, 0.055, nz)];
      const cTank = [];
      const cBrass = [];
      for (const ox of [-0.18, 0.18]) {
        for (const oz of [-0.37, 0.37]) {
          cMetal.push(makeStrutGeo(nx + ox, 0.06, nz + oz, nx + ox, 1.48, nz + oz, 0.018, 6));
        }
      }
      for (const ry of [0.68, 1.48]) {
        cMetal.push(makeStrutGeo(nx - 0.18, ry, nz - 0.37, nx - 0.18, ry, nz + 0.37, 0.015, 5));
        cMetal.push(makeStrutGeo(nx + 0.18, ry, nz - 0.37, nx + 0.18, ry, nz + 0.37, 0.015, 5));
        cMetal.push(makeStrutGeo(nx - 0.18, ry, nz - 0.37, nx + 0.18, ry, nz - 0.37, 0.015, 5));
        cMetal.push(makeStrutGeo(nx - 0.18, ry, nz + 0.37, nx + 0.18, ry, nz + 0.37, 0.015, 5));
      }
      for (let k = -1; k <= 1; k++) {
        const tz = nz + k * 0.225;
        const cyl = new THREE.CylinderGeometry(0.098, 0.098, 1.14, 12);
        cyl.translate(nx, 0.65, tz);
        cTank.push(cyl);
        const dome = new THREE.SphereGeometry(0.098, 10, 7, 0, Math.PI * 2, 0, Math.PI * 0.5);
        dome.translate(nx, 1.22, tz);
        cTank.push(dome);
        const reg = new THREE.CylinderGeometry(0.026, 0.032, 0.11, 8);
        reg.translate(nx, 1.35, tz);
        cBrass.push(reg);
      }
      n2Group.add(new THREE.Mesh(mergeSimpleGeos(cMetal), galvSteelMat));
      n2Group.add(new THREE.Mesh(mergeSimpleGeos(cTank), cylinderTankMat));
      n2Group.add(new THREE.Mesh(mergeSimpleGeos(cBrass), brassValMat));
      boxGroup.add(n2Group);
    }
    if (staticShadows.length) {
      const shMesh = new THREE.Mesh(mergeSimpleGeos(staticShadows), staticShadowMat);
      shMesh.name = "Pit box 27 equipment contact shadows";
      shMesh.renderOrder = 4;
      shMesh.userData.skipShadowCast = true;
      boxGroup.add(shMesh);
    }

    // -------------------------------------------------------------------------
    // AAA Sculpted 10-Person Dual-Side Pit Crew + Lollipop Controller
    // + Sculpted Helmets + Quilted fireproof PBR Suits + Contact Shadows
    // + Engaged Carbon/Red Quick-Lift Front/Rear Jacks + Sleek Braided Air Hoses!
    //   • 4 Wheel Gunners (FL=0, FR=1, RL=2, RR=3) on BOTH sides of the car
    //   • 4 Tire Carriers (FL=0, FR=1, RL=2, RR=3) holding compound-coded slicks
    //   • 1 Engaged Front Jackman (4) braced at z=+2.85 gripping sculpted Quick-Lift Front Jack
    //   • 1 Rear Jackman (5) darting behind rear diffuser z=-2.05 during service
    //   • 1 Lollipop Controller (6) staged cleanly outboard/forward at (garageSideX*1.15, z=+2.35)
    // All crew meshes share batched crew*Mat materials (zero draw-call bloat,
    // zero runtime material.needsUpdate, strict smoothstep(a < b) GLSL ES 3.00).
    // -------------------------------------------------------------------------
    const pitCornerProgUniform = pitCrewUniforms?.cornerProg || { value: new THREE.Vector4(0, 0, 0, 0) };
    const pitCompoundColorUniform = pitCrewUniforms?.compoundColor || { value: new THREE.Color(0xe82420) };
    const pitGroundYUniform = { value: bp[1] };
    const pitBoxOriginUniform = { value: new THREE.Vector3(bp[0], bp[1], bp[2]) };
    const pitInwardUniform = {
      value: new THREE.Vector3(-garageSideX, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), pitYaw).normalize(),
    };
    const pitFwdUniform = {
      value: new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), pitYaw).normalize(),
    };
    const pitGarageSideUniform = { value: garageSideX };

    // Procedural 512x512 Quilted fireproof Suit Albedo + 256x256 Fabric Normal + Roughness PBR Maps
    const makePitSuitPBRMaps = () => {
      const albedo = makeCanvasTexture(512, 512, (ctx, w, h2) => {
        // Rich team crimson fireproof base cloth
        ctx.fillStyle = "#c81e1a";
        ctx.fillRect(0, 0, w, h2);
        // Subtle woven aramid micro-grain
        for (let i = 0; i < 4200; i++) {
          const px = (i * 97) % w;
          const py = (i * 193) % h2;
          ctx.fillStyle = (i & 1) ? "rgba(255,220,210,0.045)" : "rgba(28,8,8,0.065)";
          ctx.fillRect(px, py, 2, 2);
        }
        // Subtle quilted diamond & horizontal fire-suit stitching channels
        ctx.strokeStyle = "rgba(48, 8, 8, 0.28)";
        ctx.lineWidth = 1.6;
        const step = 32;
        for (let y = 0; y < h2; y += step) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(w, y);
          ctx.stroke();
        }
        ctx.strokeStyle = "rgba(56, 10, 10, 0.22)";
        ctx.lineWidth = 1.2;
        for (let k = -h2; k < w + h2; k += step) {
          ctx.beginPath();
          ctx.moveTo(k, 0);
          ctx.lineTo(k + h2, h2);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(k + h2, 0);
          ctx.lineTo(k, h2);
          ctx.stroke();
        }
        // Soft pillowed loft highlights inside quilted cells
        ctx.fillStyle = "rgba(255, 196, 184, 0.055)";
        for (let y = 8; y < h2; y += step) {
          for (let x = 8; x < w; x += step) {
            ctx.fillRect(x, y, 12, 10);
          }
        }
        // Dark charcoal stretch-knit side gussets (mapped to cylinder flanks u ~ 0.22..0.28 & 0.72..0.78)
        const drawGusset = (cx) => {
          ctx.fillStyle = "#191d24";
          ctx.fillRect(cx - 22, 48, 44, h2 - 96);
          ctx.fillStyle = "rgba(244, 246, 250, 0.78)";
          ctx.fillRect(cx - 25, 48, 3, h2 - 96);
          ctx.fillRect(cx + 22, 48, 3, h2 - 96);
          ctx.strokeStyle = "rgba(85, 92, 104, 0.24)";
          ctx.lineWidth = 1;
          for (let ry = 54; ry < h2 - 52; ry += 6) {
            ctx.beginPath();
            ctx.moveTo(cx - 20, ry);
            ctx.lineTo(cx + 20, ry);
            ctx.stroke();
          }
        };
        drawGusset(w * 0.25);
        drawGusset(w * 0.75);
        // Dark upper shoulder yoke & waist seam shading
        const topGrad = ctx.createLinearGradient(0, 0, 0, 118);
        topGrad.addColorStop(0.0, "#15181f");
        topGrad.addColorStop(0.65, "#1c202a");
        topGrad.addColorStop(1.0, "rgba(28, 32, 42, 0)");
        ctx.fillStyle = topGrad;
        ctx.fillRect(0, 0, w, 118);
        // Crisp horizontal chest & back team stripe + team name / APEX branding (u = 0.5 front, u = 0.0/1.0 back)
        ctx.fillStyle = "rgba(18, 21, 28, 0.88)";
        ctx.fillRect(0, 154, w, 54);
        ctx.fillStyle = "#f2f5f8";
        ctx.fillRect(0, 150, w, 5);
        ctx.fillRect(0, 208, w, 4);
        const drawBrand = (cx) => {
          ctx.save();
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = "#f8fafc";
          ctx.font = "900 26px system-ui, sans-serif";
          ctx.fillText("ROSSAVEL", cx, 174);
          ctx.fillStyle = "#e63228";
          ctx.font = "800 14px system-ui, sans-serif";
          ctx.fillText("APEX MOTORSPORT · 27", cx, 196);
          // Embroidered chest sponsor patches
          ctx.fillStyle = "#f2f5f8";
          ctx.fillRect(cx - 62, 223, 78, 16);
          ctx.fillStyle = "#161a22";
          ctx.font = "900 10px system-ui, sans-serif";
          ctx.fillText("APEX SAFETY", cx - 23, 231, 74);
          ctx.fillStyle = "#e8c43a";
          ctx.fillRect(cx + 22, 223, 34, 16);
          ctx.fillStyle = "#12151a";
          ctx.fillText("27", cx + 39, 231);
          ctx.restore();
        };
        drawBrand(w * 0.50);
        drawBrand(w * 0.0);
        drawBrand(w * 1.0);
        // Embroidered waist belt & natural crease shading near lower hem
        ctx.fillStyle = "#141820";
        ctx.fillRect(0, 386, w, 34);
        ctx.fillStyle = "#d82620";
        ctx.fillRect(0, 398, w, 8);
        ctx.fillStyle = "rgba(8, 10, 14, 0.22)";
        ctx.fillRect(0, 380, w, 6);
        ctx.fillRect(0, 420, w, 10);
      });

      const N = 256;
      const normCv = document.createElement("canvas");
      normCv.width = normCv.height = N;
      const nCtx = normCv.getContext?.("2d");
      const roughCv = document.createElement("canvas");
      roughCv.width = roughCv.height = N;
      const rCtx = roughCv.getContext?.("2d");
      if (nCtx && rCtx) {
        const nImg = nCtx.createImageData(N, N);
        const rImg = rCtx.createImageData(N, N);
        const nd = nImg.data;
        const rd = rImg.data;
        const hField = new Float32Array(N * N);
        const prng = makePrng(0x501727a1);
        for (let y = 0; y < N; y++) {
          const qy = (y & 15) / 16;
          const hStitch = Math.abs(qy - 0.5) * 2.0;
          for (let x = 0; x < N; x++) {
            const d1 = Math.abs((((x + y) & 15) / 16) - 0.5) * 2.0;
            const d2 = Math.abs((((x - y + N) & 15) / 16) - 0.5) * 2.0;
            const pillow = Math.min(1.0, Math.sin(hStitch * Math.PI * 0.5) * 0.55 + Math.min(d1, d2) * 0.65);
            const weave = (((x ^ y) & 1) ? 0.035 : -0.035) + (prng() - 0.5) * 0.04;
            hField[y * N + x] = pillow * 0.65 + weave;
          }
        }
        const mask = N - 1;
        for (let y = 0; y < N; y++) {
          const ym = ((y - 1) & mask) * N;
          const y0 = y * N;
          const yp = ((y + 1) & mask) * N;
          const isStripe = y >= 76 && y <= 104;
          const isBelt = y >= 192 && y <= 212;
          for (let x = 0; x < N; x++) {
            const xm = (x - 1) & mask;
            const xp = (x + 1) & mask;
            const gx = ((hField[ym + xp] + 2 * hField[y0 + xp] + hField[yp + xp]) - (hField[ym + xm] + 2 * hField[y0 + xm] + hField[yp + xm])) * 0.85;
            const gy = ((hField[yp + xm] + 2 * hField[yp + x] + hField[yp + xp]) - (hField[ym + xm] + 2 * hField[ym + x] + hField[ym + xp])) * 0.85;
            const inv = 1 / Math.hypot(-gx, gy, 1);
            const o = (y0 + x) * 4;
            nd[o] = Math.max(0, Math.min(255, Math.round((-gx * inv * 0.5 + 0.5) * 255)));
            nd[o + 1] = Math.max(0, Math.min(255, Math.round((gy * inv * 0.5 + 0.5) * 255)));
            nd[o + 2] = Math.max(0, Math.min(255, Math.round((inv * 0.5 + 0.5) * 255)));
            nd[o + 3] = 255;

            const baseR = isBelt ? 138 : (isStripe ? 148 : 206);
            const rv = Math.max(118, Math.min(238, Math.round(baseR - hField[y0 + x] * 26)));
            rd[o] = rd[o + 1] = rd[o + 2] = rv;
            rd[o + 3] = 255;
          }
        }
        nCtx.putImageData(nImg, 0, 0);
        rCtx.putImageData(rImg, 0, 0);
      }
      const normalMap = new THREE.CanvasTexture(normCv);
      normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
      normalMap.anisotropy = 4;
      const roughnessMap = new THREE.CanvasTexture(roughCv);
      roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
      roughnessMap.anisotropy = 4;
      return { map: albedo, normalMap, roughnessMap };
    };

    // Procedural 512x256 Open-Wheel Pit Helmet Albedo + Roughness Maps (crimson/carbon crown stripes, vents, logos)
    const makePitHelmetPBRMaps = () => {
      const map = makeCanvasTexture(512, 256, (ctx, w, h2) => {
        // Pearlescent titanium-white composite motorsport shell
        const shellG = ctx.createLinearGradient(0, 0, 0, h2);
        shellG.addColorStop(0.0, "#eef1f5");
        shellG.addColorStop(0.55, "#e2e6ec");
        shellG.addColorStop(1.0, "#242934");
        ctx.fillStyle = shellG;
        ctx.fillRect(0, 0, w, h2);
        // Dark matte 3K carbon-fiber lower jawline & rear aero spoiler panel
        ctx.fillStyle = "#191d25";
        ctx.fillRect(0, h2 * 0.66, w, h2 * 0.34);
        ctx.fillStyle = "rgba(56, 62, 74, 0.32)";
        for (let py = Math.floor(h2 * 0.66); py < h2; py += 4) {
          for (let px = (py & 4) ? 2 : 0; px < w; px += 4) {
            ctx.fillRect(px, py, 2, 2);
          }
        }
        // Bold team crimson + carbon longitudinal crown racing stripe (front u=0.25 -> crown -> rear u=0.75)
        ctx.fillStyle = "#d4201c";
        ctx.fillRect(0, 0, w, h2 * 0.18);
        ctx.fillStyle = "#161a22";
        ctx.fillRect(0, h2 * 0.18, w, h2 * 0.05);
        ctx.fillStyle = "#f4f6fa";
        ctx.fillRect(0, h2 * 0.23, w, h2 * 0.02);
        // Front brow & rear ducktail centerline racing stripes (u=0.25 front, u=0.75 rear)
        for (const cx of [w * 0.25, w * 0.75]) {
          ctx.fillStyle = "#d4201c";
          ctx.fillRect(cx - 28, 0, 56, h2 * 0.66);
          ctx.fillStyle = "#161a22";
          ctx.fillRect(cx - 34, 0, 6, h2 * 0.66);
          ctx.fillRect(cx + 28, 0, 6, h2 * 0.66);
          ctx.fillStyle = "#f4f6fa";
          ctx.fillRect(cx - 37, 0, 3, h2 * 0.66);
          ctx.fillRect(cx + 34, 0, 3, h2 * 0.66);
        }
        // Cheek crimson speed-slashes sweeping along left & right temples
        ctx.fillStyle = "#d4201c";
        ctx.fillRect(0, h2 * 0.56, w, h2 * 0.075);
        ctx.fillStyle = "#141820";
        ctx.fillRect(0, h2 * 0.635, w, h2 * 0.03);
        // Subtle crown air intake vent louvers
        ctx.fillStyle = "#101319";
        for (let vx = 44; vx < w; vx += 128) {
          ctx.fillRect(vx, h2 * 0.12, 16, 10);
          ctx.fillRect(vx + 22, h2 * 0.12, 16, 10);
        }
        // Crisp side temple APEX 27 graphics (u = 0.0/1.0 left temple, u = 0.50 right temple) & rear team name badge
        ctx.fillStyle = "#161a22";
        ctx.font = "900 17px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("APEX 27", w * 0.50, h2 * 0.44);
        ctx.fillText("APEX 27", w * 0.0, h2 * 0.44);
        ctx.fillText("APEX 27", w * 1.0, h2 * 0.44);
        ctx.fillStyle = "#f8fafc";
        ctx.font = "900 13px system-ui, sans-serif";
        ctx.fillText("ROSSAVEL", w * 0.75, h2 * 0.48);
      });
      const roughCv = document.createElement("canvas");
      roughCv.width = 256;
      roughCv.height = 128;
      const rCtx = roughCv.getContext?.("2d");
      if (rCtx) {
        // High-gloss clearcoat upper shell (byte ~42 = 0.16) vs satin-matte carbon lower chin/vents (byte ~128 = 0.50)
        rCtx.fillStyle = "rgb(42,42,42)";
        rCtx.fillRect(0, 0, 256, 128);
        rCtx.fillStyle = "rgb(112,112,112)";
        rCtx.fillRect(0, 30, 256, 11);
        rCtx.fillStyle = "rgb(132,132,132)";
        rCtx.fillRect(0, 84, 256, 44);
      }
      const roughnessMap = new THREE.CanvasTexture(roughCv);
      roughnessMap.anisotropy = 4;
      return { map, roughnessMap };
    };

    // Procedural Sleek Matte-Charcoal Braided Pneumatic Hose Texture (ZERO yellow-black bee stripes!)
    const braidedHoseTex = makeCanvasTexture(128, 128, (ctx, w, h2) => {
      ctx.fillStyle = "#1c2027";
      ctx.fillRect(0, 0, w, h2);
      ctx.strokeStyle = "rgba(56, 62, 74, 0.55)";
      ctx.lineWidth = 3;
      for (let k = -h2; k < w + h2; k += 12) {
        ctx.beginPath();
        ctx.moveTo(k, 0);
        ctx.lineTo(k + h2, h2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(k + h2, 0);
        ctx.lineTo(k, h2);
        ctx.stroke();
      }
      ctx.strokeStyle = "rgba(10, 12, 16, 0.45)";
      ctx.lineWidth = 1.5;
      for (let k = -h2 + 6; k < w + h2; k += 12) {
        ctx.beginPath();
        ctx.moveTo(k, 0);
        ctx.lineTo(k + h2, h2);
        ctx.stroke();
      }
    }, 2, 14);

    const PIT_CREW_VERT_PARS = /* glsl */ `
attribute vec4 aCrewMeta;   // x=role(0 gun,1 car,2 fJack,3 rJack,4 lolli), y=corner(0..6), z=partFlag(0 body,1 wheel,2 gun,3 jackCradle,4 jackLever,5 gunLed,6 contactShadow), w=inwardSign
attribute vec3 aCrewAnchor; // local anchor/pivot in boxGroup space
uniform float uWindTime;
uniform vec4 uPitBox;        // x=active, y=servicing, z=released, w=serviceProg(0..1)
uniform vec4 uPitCornerProg; // FL, FR, RL, RR staggered corner progress (0..1)
uniform float uPitGroundY;
uniform vec3 uPitBoxOrigin;
uniform vec3 uPitInward;
uniform vec3 uPitFwd;
uniform float uPitGarageSide;
varying float vPitLedReady;
varying float vPitLedWork;
`;

    const PIT_CREW_VERT_BODY = /* glsl */ `
{
  float role = aCrewMeta.x;
  float cornerIdx = aCrewMeta.y;
  float partFlag = aCrewMeta.z;
  float inwardX = aCrewMeta.w;
  float isShadow = step(5.5, partFlag);
  float act = uPitBox.x;
  float svc = uPitBox.y;
  float rel = uPitBox.z;
  float pGlobal = clamp(uPitBox.w, 0.0, 1.0);
  float cSum = uPitCornerProg.x + uPitCornerProg.y + uPitCornerProg.z + uPitCornerProg.w;
  float rawC = cornerIdx < 0.5 ? uPitCornerProg.x
    : (cornerIdx < 1.5 ? uPitCornerProg.y
    : (cornerIdx < 2.5 ? uPitCornerProg.z : uPitCornerProg.w));
  float cProg = (cornerIdx < 3.5 && cSum > 0.0001) ? clamp(rawC, 0.0, 1.0) : pGlobal;

  float crewH = smoothstep(0.55, 1.55, transformed.y) * (1.0 - isShadow);
  float kneeH = smoothstep(0.10, 0.85, transformed.y) * (1.0 - isShadow);
  float upperH = smoothstep(0.58, 1.38, transformed.y) * (1.0 - isShadow);
  float ph = aCrewAnchor.x * 1.13 + aCrewAnchor.z * 0.79 + cornerIdx * 1.73;
  float alertMul = 1.0 + 0.55 * max(act, svc);
  float breath = sin(uWindTime * (2.10 * alertMul) + ph) * 0.011 * crewH;
  float sway = sin(uWindTime * (0.95 * alertMul) + ph * 1.5) * 0.016 * crewH * crewH;

  vec3 deltaL = vec3(sway, breath, sway * 0.35);
  vPitLedReady = 0.0;
  vPitLedWork = 0.0;

  if (role < 0.5) {
    // ---- 0: Wheel Gunner (FL, FR, RL, RR — dual-side swarm-in, nut-off recoil, torque lock, green ready LED, step clear)
    float swarmIn = smoothstep(0.00, 0.14, cProg) * (1.0 - smoothstep(0.74, 0.86, cProg)) * svc;
    float gunOff = smoothstep(0.14, 0.18, cProg) * (1.0 - smoothstep(0.28, 0.36, cProg)) * svc;
    float gunOn  = smoothstep(0.58, 0.62, cProg) * (1.0 - smoothstep(0.69, 0.74, cProg)) * svc;
    float gunFire = max(gunOff, gunOn);
    float readyWin = smoothstep(0.70, 0.74, cProg) * (1.0 - smoothstep(0.85, 0.92, cProg)) * svc;
    float isFastSide = step(0.0, -inwardX * uPitGarageSide);
    float lungeAmt = 0.36 + 0.08 * isFastSide;
    float gunPart = step(1.5, partFlag) * (1.0 - isShadow);
    float recoilOsc = sin(uWindTime * 68.0 + ph * 7.3) * 0.014 * gunFire * (0.35 + 0.65 * gunPart) * kneeH;
    float recoilKick = -0.026 * gunFire * (0.25 + 0.75 * gunPart) * upperH;
    deltaL.x += inwardX * (lungeAmt * swarmIn + recoilKick + recoilOsc);
    deltaL.y += (-0.24 * swarmIn * kneeH + 0.045 * readyWin * upperH) * (1.0 - isShadow);
    vPitLedReady = clamp(readyWin + rel * 0.55, 0.0, 1.0);
    vPitLedWork = gunFire;
  } else if (role < 1.5) {
    // ---- 1: Tire Carrier (FL, FR, RL, RR — step to axle, extract old wheel +0.52m outward, seat fresh wheel -0.52m inward, step clear)
    float swarmIn = smoothstep(0.00, 0.14, cProg) * (1.0 - smoothstep(0.74, 0.86, cProg)) * svc;
    float extractOut = smoothstep(0.14, 0.36, cProg) * (1.0 - smoothstep(0.40, 0.56, cProg)) * svc;
    float seatIn = smoothstep(0.40, 0.62, cProg) * (1.0 - smoothstep(0.72, 0.84, cProg)) * svc;
    float axleZDir = cornerIdx < 1.5 ? 1.0 : -1.0;
    float isWheel = step(0.5, partFlag) * (1.0 - step(1.5, partFlag));
    float isFastSide = step(0.0, -inwardX * uPitGarageSide);
    float bodyLunge = (0.26 + 0.08 * isFastSide) * swarmIn;
    float wheelSlide = isWheel * (0.24 * swarmIn - 0.52 * extractOut + 0.52 * seatIn);
    float bodyShift = (1.0 - isWheel) * (-0.12 * extractOut + 0.12 * seatIn) * upperH;
    deltaL.x += inwardX * (bodyLunge + wheelSlide + bodyShift);
    deltaL.z += axleZDir * (0.52 * swarmIn);
    deltaL.y += (-0.18 * swarmIn * kneeH - isWheel * (0.36 * swarmIn * (1.0 - 0.25 * extractOut))) * (1.0 - isShadow);
  } else if (role < 2.5) {
    // ---- 2: Engaged Front Jackman + Sculpted Carbon/Red Quick-Lift Front Jack (z = +2.15 beneath nose, braced at z = +2.85)
    float svcSwing = smoothstep(0.86, 0.96, pGlobal);
    float aside = act < 0.5 ? 1.0 : (rel > 0.5 ? 1.0 : (svc > 0.5 ? svcSwing : 0.0));
    float engage = smoothstep(0.00, 0.12, pGlobal) * (1.0 - smoothstep(0.84, 0.90, pGlobal)) * svc;
    float lift = smoothstep(0.04, 0.14, pGlobal) * (1.0 - smoothstep(0.86, 0.92, pGlobal)) * svc;
    if (partFlag > 3.5 && partFlag < 4.5) {
      vec3 relP = transformed - aCrewAnchor;
      float ang = -0.34 * lift;
      float cs = cos(ang);
      float sn = sin(ang);
      transformed.y = aCrewAnchor.y + relP.y * cs - relP.z * sn;
      transformed.z = aCrewAnchor.z + relP.y * sn + relP.z * cs;
    } else if (partFlag > 2.5 && partFlag < 3.5) {
      deltaL.y = 0.082 * lift;
      deltaL.x = 0.0;
      deltaL.z = 0.0;
    } else if (isShadow < 0.5) {
      deltaL.z += 0.15 * lift * upperH;
      deltaL.y += -0.10 * lift * kneeH;
    }
    deltaL.z -= 0.08 * engage;
    deltaL.x += uPitGarageSide * 1.65 * aside;
    deltaL.z += 0.24 * aside;
  } else if (role < 3.5) {
    // ---- 3: Rear Jackman + Rear Quick-Lift Jack (waits clear on garage side, darts behind diffuser z = -2.05 on service)
    float rearIn = smoothstep(0.00, 0.12, pGlobal) * (1.0 - smoothstep(0.86, 0.96, pGlobal)) * svc;
    float rearAside = 1.0 - rearIn;
    float lift = smoothstep(0.04, 0.14, pGlobal) * (1.0 - smoothstep(0.86, 0.92, pGlobal)) * svc;
    if (partFlag > 3.5 && partFlag < 4.5) {
      vec3 relP = transformed - aCrewAnchor;
      float ang = 0.34 * lift;
      float cs = cos(ang);
      float sn = sin(ang);
      transformed.y = aCrewAnchor.y + relP.y * cs - relP.z * sn;
      transformed.z = aCrewAnchor.z + relP.y * sn + relP.z * cs;
    } else if (partFlag > 2.5 && partFlag < 3.5) {
      deltaL.y = 0.082 * lift;
      deltaL.x = 0.0;
      deltaL.z = 0.0;
    } else if (isShadow < 0.5) {
      deltaL.z -= 0.14 * lift * upperH;
      deltaL.y += -0.10 * lift * kneeH;
    }
    deltaL.x += uPitGarageSide * 1.56 * rearAside;
    deltaL.z -= 0.18 * rearAside;
  }
  if (isShadow > 0.5) deltaL.y = 0.0;
  transformed += deltaL;
}
`;

    const applyPitCrewIdleShader = (mat, cacheKey, mode = "standard") => {
      mat.userData.hasAtmo = true;
      const resolvedKey = mode === "standard" && !mat.map ? "ApexPitCrewStd2026_v1" : cacheKey;
      mat.customProgramCacheKey = () => resolvedKey;
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uWindTime = windUniform;
        shader.uniforms.uPitBox = pitBoxUniform;
        shader.uniforms.uPitCornerProg = pitCornerProgUniform;
        shader.uniforms.uPitCompoundColor = pitCompoundColorUniform;
        shader.uniforms.uPitGroundY = pitGroundYUniform;
        shader.uniforms.uPitBoxOrigin = pitBoxOriginUniform;
        shader.uniforms.uPitInward = pitInwardUniform;
        shader.uniforms.uPitFwd = pitFwdUniform;
        shader.uniforms.uPitGarageSide = pitGarageSideUniform;
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", `#include <common>\n${PIT_CREW_VERT_PARS}`)
          .replace("#include <begin_vertex>", `#include <begin_vertex>\n${PIT_CREW_VERT_BODY}`);
        if (mode === "compound") {
          shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nuniform vec3 uPitCompoundColor;")
            .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= uPitCompoundColor;");
        } else if (mode === "led") {
          shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nvarying float vPitLedReady;\nvarying float vPitLedWork;")
            .replace(
              "#include <emissivemap_fragment>",
              `#include <emissivemap_fragment>
              vec3 pitLedCol = mix(vec3(0.55, 0.26, 0.02) * vPitLedWork, vec3(0.08, 3.80, 0.48), clamp(vPitLedReady, 0.0, 1.0));
              totalEmissiveRadiance += pitLedCol;`,
            );
        } else if (mode === "visor") {
          shader.fragmentShader = shader.fragmentShader
            .replace(
              "#include <lights_fragment_end>",
              `#include <lights_fragment_end>
              {
                vec3 visV = normalize(vViewPosition);
                float visFres = pow(max(0.0, 1.0 - clamp(abs(dot(normal, visV)), 0.0, 1.0)), 3.2);
                vec3 iridTint = mix(vec3(0.10, 0.22, 0.44), vec3(0.52, 0.22, 0.56), visFres);
                reflectedLight.indirectSpecular += iridTint * (0.28 + 0.72 * visFres) * 0.42;
              }`,
            );
        }
        if (mode !== "shadow") {
          applyWorldAtmosphere?.(shader, {
            cloudShadows: true,
            dualCascade: true,
            aerialPerspective: true,
            wetSurface: true,
            cloudStrength: 0.60,
            farFadeStart: 145.0,
            farFadeEnd: 215.0,
          });
        }
      };
      return mat;
    };

    const suitPBR = makePitSuitPBRMaps();
    const helmetPBR = makePitHelmetPBRMaps();

    const crewSuitMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: suitPBR.map,
        normalMap: suitPBR.normalMap,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughnessMap: suitPBR.roughnessMap,
        roughness: 1.0,
        metalness: 0.04,
      }),
      "ApexPitCrewSuit2026_v1",
    );
    const crewTrimMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({ color: 0x171b22, roughness: 0.66, metalness: 0.14 }),
      "ApexPitCrewTrim2026_v1",
    );
    const crewWhiteMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({ color: 0xf0f3f7, roughness: 0.48, metalness: 0.08 }),
      "ApexPitCrewWhite2026_v1",
    );
    const crewHelmetMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: helmetPBR.map,
        roughnessMap: helmetPBR.roughnessMap,
        roughness: 1.0,
        metalness: 0.24,
      }),
      "ApexPitCrewHelmet2026_v1",
    );
    const crewVisorMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({
        color: 0x0a1220,
        roughness: 0.06,
        metalness: 0.92,
      }),
      "ApexPitCrewVisor2026_v1",
      "visor",
    );
    const crewMetalMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({ color: 0xc2c8d2, roughness: 0.28, metalness: 0.84 }),
      "ApexPitCrewMetal2026_v1",
    );
    const crewRedAnodMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({ color: 0xdc221c, roughness: 0.28, metalness: 0.56 }),
      "ApexPitCrewRedAnod2026_v1",
    );
    const crewCompoundMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0.08 }),
      "ApexPitCrewCompound2026_v1",
      "compound",
    );
    const crewGunLedMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({ color: 0x102016, roughness: 0.22, metalness: 0.15 }),
      "ApexPitCrewGunLed2026_v1",
      "led",
    );
    const crewShadowMat = applyPitCrewIdleShader(
      new THREE.MeshBasicMaterial({
        map: contactShadowTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -8,
      }),
      "ApexPitCrewShadow2026_v1",
      "shadow",
    );

    const tagCrewGeo = (geo, roleId, cornerIdx, partFlag, inwardSign, ancX, ancY, ancZ) => {
      const nV = geo.attributes.position.count;
      const meta = new Float32Array(nV * 4);
      const anc = new Float32Array(nV * 3);
      for (let i = 0; i < nV; i++) {
        meta[i * 4 + 0] = roleId;
        meta[i * 4 + 1] = cornerIdx;
        meta[i * 4 + 2] = partFlag;
        meta[i * 4 + 3] = inwardSign;
        anc[i * 3 + 0] = ancX;
        anc[i * 3 + 1] = ancY;
        anc[i * 3 + 2] = ancZ;
      }
      geo.setAttribute("aCrewMeta", new THREE.BufferAttribute(meta, 4));
      geo.setAttribute("aCrewAnchor", new THREE.BufferAttribute(anc, 3));
      return geo;
    };

    /** Remap geometry UVs into the pure crimson quilted-fireproof cloth region of suitPBR (no torso logo/belt bands on limbs). */
    const remapSuitClothUv = (geo) => {
      const uv = geo.attributes.uv;
      if (!uv) return geo;
      for (let i = 0; i < uv.count; i++) {
        uv.setXY(i, 0.32 + uv.getX(i) * 0.36, 0.28 + uv.getY(i) * 0.22);
      }
      return geo;
    };

    /** Smoothly tapered organic anatomical limb tube (muscle bulge + flared cuffs, zero stick cylinders!). */
    const makeOrganicLimbGeo = (x0, y0, z0, x1, y1, z1, r0, r1, bulge = 0.008, segs = 12, rings = 6) => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dz = z1 - z0;
      const len = Math.max(0.02, Math.hypot(dx, dy, dz));
      const geo = new THREE.CylinderGeometry(r1, r0, len, segs, rings, false);
      const pos = geo.attributes.position;
      const halfL = len * 0.5;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        const t = Math.max(0, Math.min(1, (y + halfL) / len));
        const px = pos.getX(i);
        const pz = pos.getZ(i);
        const rCur = Math.hypot(px, pz);
        if (rCur > 1e-5) {
          const baseR = r0 + (r1 - r0) * t;
          // Organic anatomical quad/bicep/calf contour (peaks around t = 0.35..0.55)
          const contour = bulge * Math.sin(Math.pow(t, 0.82) * Math.PI);
          const scaleR = (baseR + contour) / rCur;
          pos.setX(i, px * scaleR);
          pos.setZ(i, pz * scaleR * 1.06);
        }
      }
      geo.computeVertexNormals();
      remapSuitClothUv(geo);
      const dir = new THREE.Vector3(dx / len, dy / len, dz / len);
      geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(upAxis, dir));
      geo.translate((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5);
      return geo;
    };

    /** Contoured high-top fireproof racing boot with rounded toe, vamp, ankle cuff & ribbed sole (planted at y = 0). */
    const makeSculptedBootGeo = (lx, trimOut, whiteOut) => {
      // Ribbed rubber sole planted solidly on concrete (y = 0.00..0.024)
      const sole = new THREE.CylinderGeometry(0.056, 0.060, 0.024, 12);
      sole.scale(0.92, 1.0, 2.05);
      sole.translate(lx, 0.012, 0.042);
      trimOut.push(sole);
      // Sculpted midfoot + rounded toe cap
      const vamp = new THREE.SphereGeometry(0.060, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.62);
      vamp.scale(0.88, 0.92, 1.88);
      vamp.translate(lx, 0.024, 0.052);
      trimOut.push(vamp);
      // High-top padded ankle collar + reinforced heel counter
      const ankle = new THREE.CylinderGeometry(0.052, 0.056, 0.095, 10);
      ankle.scale(0.94, 1.0, 1.15);
      ankle.translate(lx, 0.078, -0.005);
      trimOut.push(ankle);
      // Subtle crisp white racing-boot side stripe
      const stripe = new THREE.CylinderGeometry(0.055, 0.058, 0.016, 10, 1, true);
      stripe.scale(0.95, 1.0, 1.25);
      stripe.translate(lx, 0.046, 0.024);
      whiteOut.push(stripe);
    };

    /** Articulated fireproof racing glove gripping an object cleanly (palm + curled fingers + thumb + knuckle guard). */
    const makeGlovedHandGeo = (hx, hy, hz, gripYaw, gripPitch, sx, trimOut, suitOut) => {
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(hx, hy, hz),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(gripPitch, gripYaw, 0, "YXZ")),
        new THREE.Vector3(1, 1, 1),
      );
      const pushLocal = (g, arr) => { g.applyMatrix4(m); arr.push(g); };
      // Flared wrist gauntlet cuff overlapping forearm
      const cuff = new THREE.CylinderGeometry(0.036, 0.042, 0.065, 10);
      cuff.rotateX(Math.PI * 0.5);
      cuff.translate(0, 0, -0.040);
      pushLocal(cuff, trimOut);
      // Sculpted ergonomic palm
      const palm = new THREE.SphereGeometry(0.038, 10, 7);
      palm.scale(0.92, 0.72, 1.18);
      palm.translate(0, 0, 0.008);
      pushLocal(palm, trimOut);
      // Curled finger grip wrap closing around handle/sidewall
      const fingers = new THREE.TorusGeometry(0.028, 0.016, 7, 10, Math.PI * 1.18);
      fingers.rotateY(Math.PI * 0.5);
      fingers.rotateX(-0.35);
      fingers.translate(0, -0.012, 0.042);
      pushLocal(fingers, trimOut);
      // Opposing thumb
      const thumb = new THREE.CylinderGeometry(0.011, 0.013, 0.046, 7);
      thumb.rotateZ(sx * 0.65);
      thumb.rotateX(0.95);
      thumb.translate(-sx * 0.028, 0.014, 0.026);
      pushLocal(thumb, trimOut);
      // Team crimson fireproof knuckle-guard accent
      const knuckle = remapSuitClothUv(new THREE.BoxGeometry(0.056, 0.014, 0.024));
      knuckle.translate(0, 0.026, 0.020);
      pushLocal(knuckle, suitOut);
    };

    const allCrewSuit = [];
    const allCrewTrim = [];
    const allCrewWhite = [];
    const allCrewHelm = [];
    const allCrewVisor = [];
    const allCrewMetal = [];
    const allCrewRedAnod = [];
    const allCrewComp = [];
    const allCrewLed = [];
    const allCrewShadow = [];

    const addMechanicBatched = (mx, mz, faceYaw, role = "gunner", cornerIdx = 0, inwardSign = -1) => {
      const isLollipop = role === "lollipop";
      const isCarrier = role === "carrier";
      const isGunner = role === "gunner";
      const isFrontJack = role === "frontJack";
      const isRearJack = role === "rearJack";
      const roleId = isGunner ? 0 : isCarrier ? 1 : isFrontJack ? 2 : isRearJack ? 3 : 4;
      const crouchDrop = isGunner ? 0.26 : (isFrontJack || isRearJack ? 0.07 : 0.0);

      const suitLocal = [];
      const trimLocal = [];
      const whiteLocal = [];
      const helmLocal = [];
      const visorLocal = [];
      const metalLocal = [];
      const shadowLocal = [];
      const wheelTrimLocal = [];
      const wheelMetalLocal = [];
      const wheelCompLocal = [];
      const gunTrimLocal = [];
      const gunSuitLocal = [];
      const gunMetalLocal = [];
      const gunLedLocal = [];

      // Soft dark baked contact shadow disc directly beneath boots (moves in lockstep with mechanic!)
      shadowLocal.push(makeShadowOval(0.76, 0.68, 0, 0.05));

      // Athletic crouched pit-stop ready stance (contoured boots + tapered calves + sculpted kneepads + athletic quads!)
      const hipY = 0.84 - crouchDrop;
      for (const sx of [-1, 1]) {
        const lx = sx * 0.140;
        makeSculptedBootGeo(lx, trimLocal, whiteLocal);
        const kneeY = 0.44 - crouchDrop * 0.44;
        const kneeZ = 0.072 + crouchDrop * 0.36;
        // Flared boot-cut fireproof lower leg overlapping high-top boot ankle cleanly
        suitLocal.push(makeOrganicLimbGeo(lx, 0.088, 0.0, lx, kneeY, kneeZ, 0.060, 0.068, 0.011, 12, 5));
        // Sculpted contoured protective pit kneepad + rear elastic strap (not a floating sphere!)
        const padShell = new THREE.CylinderGeometry(0.069, 0.064, 0.115, 12, 2, true, -0.95, 1.90);
        padShell.translate(lx, kneeY, kneeZ + 0.008);
        trimLocal.push(padShell);
        const padCap = new THREE.SphereGeometry(0.065, 10, 7, -0.95, 1.90, 0.45, 2.05);
        padCap.scale(0.95, 1.12, 0.88);
        padCap.translate(lx, kneeY, kneeZ + 0.016);
        trimLocal.push(padCap);
        // Sculpted athletic thigh/quad connecting knee smoothly up into hip/pelvis
        suitLocal.push(makeOrganicLimbGeo(lx, kneeY - 0.01, kneeZ, sx * 0.105, hipY + 0.03, -0.015, 0.072, 0.092, 0.014, 12, 6));
      }

      const torsoLeanZ = isGunner ? 0.085 : (isFrontJack || isRearJack ? 0.055 : 0.02);
      // Sculpted single-piece V-tapered athletic fireproof torso & pelvis with smooth chest/waist/shoulder contour
      {
        const tGeo = new THREE.CylinderGeometry(0.205, 0.168, 0.62, 18, 8, false);
        const tp = tGeo.attributes.position;
        for (let i = 0; i < tp.count; i++) {
          const yRaw = tp.getY(i);
          const v = (yRaw + 0.31) / 0.62; // 0 = pelvis bottom, 1 = clavicle top
          const px = tp.getX(i);
          const pz = tp.getZ(i);
          // Natural athletic waist pinch (v ~ 0.32), broad pectoral chest (v ~ 0.78), rounded shoulder slope (v > 0.90)
          const waistPinch = 1.0 - 0.12 * Math.exp(-Math.pow((v - 0.32) / 0.18, 2));
          const chestBroad = 1.0 + 0.15 * Math.exp(-Math.pow((v - 0.78) / 0.22, 2));
          const neckTaper = v > 0.86 ? (1.0 - 0.26 * Math.pow((v - 0.86) / 0.14, 1.6)) : 1.0;
          const xScl = 1.12 * waistPinch * chestBroad * neckTaper;
          const zScl = (0.72 + 0.10 * Math.exp(-Math.pow((v - 0.74) / 0.20, 2))) * neckTaper;
          const leanShift = torsoLeanZ * v;
          const chestArch = pz > 0 ? (0.018 * Math.exp(-Math.pow((v - 0.74) / 0.20, 2))) : 0;
          tp.setXYZ(i, px * xScl, yRaw, pz * zScl + leanShift + chestArch);
        }
        tGeo.computeVertexNormals();
        tGeo.translate(0, hipY + 0.29, 0);
        suitLocal.push(tGeo);
      }

      // Embroidered waist belt + brushed titanium buckle + compact rear hip pit-radio transceiver pack
      const belt = new THREE.CylinderGeometry(0.168, 0.172, 0.048, 14);
      belt.scale(1.06, 1.0, 0.72);
      belt.translate(0, hipY + 0.11, torsoLeanZ * 0.22);
      trimLocal.push(belt);
      metalLocal.push(makeBoxPart(0.062, 0.044, 0.022, 0, hipY + 0.11, torsoLeanZ * 0.22 + 0.124));
      trimLocal.push(makeBoxPart(0.074, 0.115, 0.044, 0.09, hipY + 0.13, torsoLeanZ * 0.18 - 0.135));

      // Crisp white shoulder/chest accent piping & dark stretch-knit collar/HANS neck yoke
      const chestPipe = new THREE.CylinderGeometry(0.194, 0.188, 0.020, 14, 1, true);
      chestPipe.scale(1.12, 1.0, 0.74);
      chestPipe.translate(0, hipY + 0.45, torsoLeanZ * 0.76);
      whiteLocal.push(chestPipe);
      // Layered padded fireproof balaclava neck + carbon HANS/pit collar sealing cleanly into helmet base!
      const neckSock = new THREE.CylinderGeometry(0.072, 0.088, 0.135, 12);
      neckSock.translate(0, hipY + 0.61, torsoLeanZ * 0.98);
      trimLocal.push(neckSock);
      const hansCollar = new THREE.TorusGeometry(0.112, 0.032, 8, 16);
      hansCollar.scale(1.08, 1.12, 0.85);
      hansCollar.rotateX(Math.PI * 0.5 + 0.16);
      hansCollar.translate(0, hipY + 0.585, torsoLeanZ * 0.96);
      trimLocal.push(hansCollar);

      // Sculpted organic arms: quilted red fireproof deltoid/upper-arm sleeves (ZERO naked black ball shoulders!),
      // contoured elbow pads, tapered forearms with fireproof cuff overlap, and articulated gloved hands gripping tools!
      const shY = hipY + 0.51;
      const shZ = torsoLeanZ * 0.88;
      for (const sx of [-1, 1]) {
        const shX = sx * 0.215;
        // Smooth quilted red fireproof shoulder deltoid cap blending seamlessly into torso & upper sleeve
        const deltoid = remapSuitClothUv(new THREE.SphereGeometry(0.076, 12, 9));
        deltoid.scale(0.95, 1.08, 0.96);
        deltoid.translate(shX, shY, shZ);
        suitLocal.push(deltoid);
        // Subtle dark stretch-knit armpit gusset inset
        const gusset = new THREE.SphereGeometry(0.052, 8, 6);
        gusset.scale(0.70, 0.95, 0.85);
        gusset.translate(sx * 0.188, shY - 0.048, shZ - 0.005);
        trimLocal.push(gusset);

        let elbX, elbY, elbZ, hndX, hndY, hndZ, gYaw = 0, gPitch = 0;
        if (isLollipop) {
          const domSide = garageSideX > 0 ? 1 : -1;
          const isDom = sx === domSide;
          if (isDom) {
            // Dominant hand squarely gripping the lollipop handle shaft at local (domSide*0.18, 1.16, 0.22)
            elbX = sx * 0.255; elbY = shY - 0.15; elbZ = shZ + 0.13;
            hndX = domSide * 0.18; hndY = 1.16;   hndZ = 0.22;
            gYaw = -sx * 0.25; gPitch = 0.12;
          } else {
            // Support hand raised to brace lollipop mid-shaft cleanly along its exact shaft line
            elbX = sx * 0.215; elbY = shY - 0.17; elbZ = shZ + 0.16;
            hndX = domSide * 0.16; hndY = 1.19;   hndZ = 0.42;
            gYaw = domSide * 0.35; gPitch = 0.15;
          }
        } else if (isCarrier) {
          // Both gloved hands gripping the curved outer sidewall & tread rim of the slick tire!
          elbX = sx * 0.315; elbY = shY - 0.22; elbZ = shZ + 0.16;
          hndX = sx * 0.205; hndY = 0.90;       hndZ = 0.39;
          gYaw = -sx * 0.65; gPitch = 0.10;
        } else if (isGunner) {
          // Right hand gripping Paoli wheel-gun pistol grip; left hand bracing forward gun barrel stabilizer!
          const gunY = hipY + 0.18;
          const gunZ = torsoLeanZ + 0.39;
          elbX = sx * 0.265; elbY = shY - 0.23; elbZ = shZ + 0.14;
          hndX = sx > 0 ? 0.048 : -0.026;
          hndY = sx > 0 ? (gunY - 0.075) : (gunY - 0.025);
          hndZ = sx > 0 ? (gunZ - 0.045) : (gunZ + 0.055);
          gYaw = -sx * 0.35; gPitch = 0.25;
        } else if (isFrontJack || isRearJack) {
          // Both gloved hands gripping the ergonomic dual T-bar quick-lift jack handlebars!
          elbX = sx * 0.235; elbY = shY - 0.20; elbZ = shZ + 0.16;
          hndX = sx * 0.16;
          hndY = isFrontJack ? 0.96 : 0.96;
          hndZ = isFrontJack ? 0.33 : 0.30;
          gYaw = -sx * 0.15; gPitch = 0.45;
        } else {
          elbX = sx * 0.26; elbY = shY - 0.24; elbZ = shZ + 0.08;
          hndX = sx * 0.21; hndY = shY - 0.40; hndZ = shZ + 0.18;
        }

        // Tapered quilted fireproof upper arm + sculpted elbow pad + tapered fireproof forearm + cuff + articulated glove
        suitLocal.push(makeOrganicLimbGeo(shX, shY - 0.01, shZ, elbX, elbY, elbZ, 0.062, 0.050, 0.008, 12, 5));
        const elbowPad = new THREE.SphereGeometry(0.050, 10, 7);
        elbowPad.scale(0.92, 0.95, 1.05);
        elbowPad.translate(elbX, elbY, elbZ - 0.008);
        trimLocal.push(elbowPad);
        suitLocal.push(makeOrganicLimbGeo(elbX, elbY, elbZ, hndX, hndY, hndZ, 0.050, 0.041, 0.006, 12, 5));
        makeGlovedHandGeo(hndX, hndY, hndZ, gYaw, gPitch, sx, trimLocal, suitLocal);
      }

      // Sculpted Full-Face Pit Helmet (aerodynamic crown, brow ridge, vented chinbar,
      // wide wrap-around dark smoked iridium visor shield thetaLength=2.15, eyeport trim, pivot discs & boom mic!)
      const helmY = hipY + 0.745;
      const helmZ = torsoLeanZ + 0.010;
      {
        const shell = new THREE.SphereGeometry(0.138, 20, 14);
        const sp = shell.attributes.position;
        for (let i = 0; i < sp.count; i++) {
          let x = sp.getX(i);
          let y = sp.getY(i);
          let z = sp.getZ(i);
          // Real open-wheel proportions: sleek temples, aero rear ducktail, forward jawline
          x *= 0.90;
          y *= 1.04;
          z *= 1.14;
          if (z < -0.04) {
            // Aerodynamic rear spoiler ducktail taper
            const backF = Math.min(1, (-z - 0.04) / 0.12);
            const ridge = Math.exp(-Math.pow((y - 0.01) / 0.06, 2));
            z -= backF * ridge * 0.028;
            x *= 1.0 - backF * 0.08;
          }
          if (y < -0.025 && z > 0.0) {
            // Sculpted forward-protruding flared jawline & chinbar silhouette
            const jawF = Math.min(1, (-y - 0.025) / 0.10);
            z += jawF * 0.036 * Math.min(1, z / 0.08);
            x *= 1.0 - jawF * 0.10;
          }
          // Subtle flat crown aero crease & slight recess across front eyeport band so visor seats flush
          if (y > 0.09) y = 0.09 + (y - 0.09) * 0.82;
          if (z > 0.06 && y > -0.032 && y < 0.048) {
            z *= 0.955;
          }
          sp.setXYZ(i, x, y, z);
        }
        shell.computeVertexNormals();
        shell.translate(0, helmY, helmZ);
        helmLocal.push(shell);

        // Sculpted flared chinbar front nose & lower rubber chin spoiler lip
        const chinBar = new THREE.CylinderGeometry(0.108, 0.096, 0.066, 16, 2, false, -1.10, 2.20);
        chinBar.scale(0.98, 1.0, 1.24);
        chinBar.translate(0, helmY - 0.066, helmZ + 0.038);
        helmLocal.push(chinBar);
        // Dark matte recessed chin intake vent grille
        const chinVent = new THREE.CylinderGeometry(0.104, 0.100, 0.024, 12, 1, true, -0.45, 0.90);
        chinVent.scale(0.98, 1.0, 1.26);
        chinVent.translate(0, helmY - 0.064, helmZ + 0.046);
        trimLocal.push(chinVent);
        // Sculpted aerodynamic brow ridge / sun-peak overhang framing top of eyeport
        const browRidge = new THREE.TorusGeometry(0.132, 0.013, 7, 18, 2.20);
        browRidge.rotateX(Math.PI * 0.5);
        browRidge.rotateY(-Math.PI * 0.5 + 1.10);
        browRidge.scale(0.95, 1.0, 1.15);
        browRidge.translate(0, helmY + 0.046, helmZ + 0.012);
        trimLocal.push(browRidge);
        // Recessed eyeport rubber seal trim gasket (upper + lower visor lip)
        const gasketBot = new THREE.TorusGeometry(0.132, 0.009, 6, 18, 2.18);
        gasketBot.rotateX(Math.PI * 0.5);
        gasketBot.rotateY(-Math.PI * 0.5 + 1.09);
        gasketBot.scale(0.95, 1.0, 1.16);
        gasketBot.translate(0, helmY - 0.034, helmZ + 0.016);
        trimLocal.push(gasketBot);

        // Wide wrap-around curved dark smoked iridium visor shield (thetaLength = 2.15!)
        const visor = new THREE.CylinderGeometry(0.134, 0.137, 0.078, 22, 4, true, -1.075, 2.15);
        const vp = visor.attributes.position;
        for (let i = 0; i < vp.count; i++) {
          const vx = vp.getX(i);
          const vy = vp.getY(i);
          const vz = vp.getZ(i);
          // Smooth spherical outward bow along vertical visor profile + elongated aerodynamic front curvature
          const vNorm = vy / 0.039;
          const bow = 1.0 + 0.045 * (1.0 - vNorm * vNorm);
          vp.setXYZ(i, vx * 0.94 * bow, vy, vz * 1.12 * bow);
        }
        visor.computeVertexNormals();
        visor.translate(0, helmY + 0.006, helmZ + 0.014);
        visorLocal.push(visor);

        // Metallic anodized visor pivot discs + contoured side comms earcups + red PTT rings
        for (const sx of [-1, 1]) {
          const pivotDisc = new THREE.CylinderGeometry(0.019, 0.019, 0.012, 12);
          pivotDisc.rotateZ(Math.PI * 0.5);
          pivotDisc.translate(sx * 0.126, helmY + 0.008, helmZ + 0.036);
          metalLocal.push(pivotDisc);

          const cup = new THREE.CylinderGeometry(0.042, 0.046, 0.026, 12);
          cup.rotateZ(Math.PI * 0.5);
          cup.translate(sx * 0.128, helmY - 0.032, helmZ - 0.018);
          trimLocal.push(cup);

          const ptt = remapSuitClothUv(new THREE.TorusGeometry(0.026, 0.006, 6, 12));
          ptt.rotateY(Math.PI * 0.5);
          ptt.translate(sx * 0.141, helmY - 0.032, helmZ - 0.018);
          suitLocal.push(ptt);
        }
        // Articulated curved boom mic + foam windscreen tip + compact rear pit-comms antenna stub
        metalLocal.push(makeStrutGeo(0.128, helmY - 0.045, helmZ + 0.005, 0.088, helmY - 0.072, helmZ + 0.118, 0.005, 6));
        metalLocal.push(makeStrutGeo(0.088, helmY - 0.072, helmZ + 0.118, 0.032, helmY - 0.075, helmZ + 0.168, 0.005, 6));
        const micFoam = new THREE.SphereGeometry(0.012, 8, 6);
        micFoam.scale(1.2, 0.9, 1.3);
        micFoam.translate(0.026, helmY - 0.075, helmZ + 0.172);
        trimLocal.push(micFoam);
        trimLocal.push(makeStrutGeo(-0.085, helmY + 0.02, helmZ - 0.12, -0.095, helmY + 0.125, helmZ - 0.145, 0.0045, 5));
      }

      // Role-specific tools tagged with exact partFlag for independent articulation!
      if (isGunner) {
        const gunY = hipY + 0.18;
        const gunZ = torsoLeanZ + 0.39;
        const barrel = new THREE.CylinderGeometry(0.043, 0.049, 0.23, 12);
        barrel.rotateX(Math.PI * 0.5);
        barrel.translate(0.02, gunY, gunZ);
        gunTrimLocal.push(barrel);
        const cap = new THREE.CylinderGeometry(0.046, 0.046, 0.042, 12);
        cap.rotateX(Math.PI * 0.5);
        cap.translate(0.02, gunY, gunZ - 0.12);
        gunSuitLocal.push(cap);
        const anvil = new THREE.CylinderGeometry(0.025, 0.032, 0.13, 10);
        anvil.rotateX(Math.PI * 0.5);
        anvil.translate(0.02, gunY, gunZ + 0.165);
        gunMetalLocal.push(anvil);
        gunTrimLocal.push(makeBoxPart(0.040, 0.125, 0.052, 0.042, gunY - 0.082, gunZ - 0.042, -0.22, 0, 0));
        // Rear pneumatic swivel inlet union on gun heel (hose target!)
        const inlet = new THREE.CylinderGeometry(0.016, 0.018, 0.042, 8);
        inlet.rotateX(Math.PI * 0.5);
        inlet.translate(0.02, gunY - 0.01, gunZ - 0.155);
        gunMetalLocal.push(inlet);
        // Emerald Green Ready LED cap mounted atop Paoli wheel gun housing!
        const ledPod = new THREE.CylinderGeometry(0.024, 0.026, 0.028, 10);
        ledPod.translate(0.02, gunY + 0.056, gunZ - 0.04);
        gunLedLocal.push(ledPod);
      } else if (isCarrier) {
        const wheelY = 0.90;
        const wheelZ = 0.42;
        const tire = new THREE.TorusGeometry(0.225, 0.098, 12, 20);
        tire.scale(1.0, 1.0, 1.32);
        tire.rotateY(Math.PI * 0.5);
        tire.translate(0, wheelY, wheelZ);
        wheelTrimLocal.push(tire);
        const rimHub = new THREE.CylinderGeometry(0.160, 0.160, 0.18, 14);
        rimHub.rotateZ(Math.PI * 0.5);
        rimHub.translate(0, wheelY, wheelZ);
        wheelMetalLocal.push(rimHub);
        // Compound-colored sidewall rings reading shared uPitCompoundColor!
        for (const sx of [-1, 1]) {
          const ring = new THREE.TorusGeometry(0.242, 0.014, 6, 20);
          ring.rotateY(Math.PI * 0.5);
          ring.translate(sx * 0.124, wheelY, wheelZ);
          wheelCompLocal.push(ring);
        }
      }

      const xform = new THREE.Matrix4().compose(
        new THREE.Vector3(mx, 0, mz),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), faceYaw),
        new THREE.Vector3(1, 1, 1),
      );
      const pushTagged = (srcArr, dstArr, partFlag) => {
        for (let i = 0; i < srcArr.length; i++) {
          const g = srcArr[i];
          g.applyMatrix4(xform);
          tagCrewGeo(g, roleId, cornerIdx, partFlag, inwardSign, mx, 0, mz);
          dstArr.push(g);
        }
      };

      pushTagged(suitLocal, allCrewSuit, 0);
      pushTagged(trimLocal, allCrewTrim, 0);
      pushTagged(whiteLocal, allCrewWhite, 0);
      pushTagged(helmLocal, allCrewHelm, 0);
      pushTagged(visorLocal, allCrewVisor, 0);
      pushTagged(metalLocal, allCrewMetal, 0);
      pushTagged(shadowLocal, allCrewShadow, 6);
      pushTagged(wheelTrimLocal, allCrewTrim, 1);
      pushTagged(wheelMetalLocal, allCrewMetal, 1);
      pushTagged(wheelCompLocal, allCrewComp, 1);
      pushTagged(gunTrimLocal, allCrewTrim, 2);
      pushTagged(gunSuitLocal, allCrewRedAnod, 2);
      pushTagged(gunMetalLocal, allCrewMetal, 2);
      pushTagged(gunLedLocal, allCrewLed, 5);
    };

    // 1. Place 4 Wheel Gunners (FL=0, FR=1, RL=2, RR=3) on BOTH sides of Box #27
    const gunXLeft = garageSideX > 0 ? 1.54 : 1.62;
    const gunXRight = garageSideX < 0 ? 1.54 : 1.62;
    const carXLeft = garageSideX > 0 ? 1.60 : 1.68;
    const carXRight = garageSideX < 0 ? 1.60 : 1.68;

    const gunnerSpecs = [
      { corner: 0, x: +gunXLeft,  z: +1.30, yaw: -Math.PI * 0.5, inwardX: -1.0 }, // FL (+X left)
      { corner: 1, x: -gunXRight, z: +1.30, yaw: +Math.PI * 0.5, inwardX: +1.0 }, // FR (-X right)
      { corner: 2, x: +gunXLeft,  z: -1.30, yaw: -Math.PI * 0.5, inwardX: -1.0 }, // RL (+X left)
      { corner: 3, x: -gunXRight, z: -1.30, yaw: +Math.PI * 0.5, inwardX: +1.0 }, // RR (-X right)
    ];
    for (let i = 0; i < gunnerSpecs.length; i++) {
      const gs = gunnerSpecs[i];
      addMechanicBatched(gs.x, gs.z, gs.yaw, "gunner", gs.corner, gs.inwardX);
    }

    // 2. Place 4 Tire Carriers (FL=0, FR=1, RL=2, RR=3) on BOTH sides holding compound-coded spare wheels
    addMechanicBatched(+carXLeft,  +0.58, -Math.PI * 0.5 + 0.22, "carrier", 0, -1.0); // FL
    addMechanicBatched(-carXRight, +0.58, +Math.PI * 0.5 - 0.22, "carrier", 1, +1.0); // FR
    addMechanicBatched(+carXLeft,  -0.58, -Math.PI * 0.5 - 0.22, "carrier", 2, -1.0); // RL
    addMechanicBatched(-carXRight, -0.58, +Math.PI * 0.5 + 0.22, "carrier", 3, +1.0); // RR

    // 3. Engaged Front Jackman (cornerIdx=4) braced cleanly at z = +2.85 gripping sculpted carbon & red Quick-Lift Front Jack!
    addMechanicBatched(0, 2.85, Math.PI, "frontJack", 4, garageSideX);

    // Sculpted Carbon & Red-Anodized Formula Quick-Lift Front Jack slid squarely beneath front wing (z = +2.06..+2.28),
    // with wide caster wheels, angled lever arm, quick-drop trigger & dual T-bar grips held cleanly by Front Jackman!
    {
      const jackGroup = new THREE.Group();
      jackGroup.name = "Pit box 27 quick-lift jack";
      const pivotZ = 2.30;
      const pivotY = 0.145;
      const handleZ = 2.52;
      const handleY = 0.96;
      const fJackSuit = [];
      const fJackTrim = [];
      const fJackMetal = [];
      const fJackShadow = [];

      // Contact shadow directly beneath jack scoop & caster wheels
      fJackShadow.push(tagCrewGeo(makeShadowOval(0.76, 0.88, 0, 2.24), 2, 4, 6, garageSideX, 0, pivotY, pivotZ));

      // Wide low-profile 3K carbon-fiber front wing scoop cradle + retaining side lips (partFlag=3, lifts +0.082 m beneath front wing!)
      fJackTrim.push(tagCrewGeo(makeBoxPart(0.40, 0.026, 0.30, 0, 0.044, 2.13), 2, 4, 3, garageSideX, 0, pivotY, pivotZ));
      for (const s of [-1, 1]) {
        fJackTrim.push(tagCrewGeo(makeBoxPart(0.026, 0.044, 0.28, s * 0.19, 0.060, 2.13), 2, 4, 3, garageSideX, 0, pivotY, pivotZ));
      }
      // Red-anodized billet aluminum rocker chassis & twin pivot clevis cheek plates
      fJackSuit.push(tagCrewGeo(makeBoxPart(0.18, 0.088, 0.26, 0, 0.102, 2.25), 2, 4, 3, garageSideX, 0, pivotY, pivotZ));
      for (const s of [-1, 1]) {
        fJackSuit.push(tagCrewGeo(makeBoxPart(0.024, 0.135, 0.18, s * 0.105, 0.135, pivotZ), 2, 4, 3, garageSideX, 0, pivotY, pivotZ));
        // Wide rubberized caster wheels + red anodized alloy hubs + brushed axle caps
        const w = new THREE.CylinderGeometry(0.084, 0.084, 0.056, 16);
        w.rotateZ(Math.PI * 0.5);
        w.translate(s * 0.22, 0.084, pivotZ);
        fJackTrim.push(tagCrewGeo(w, 2, 4, 3, garageSideX, 0, pivotY, pivotZ));
        const hub = new THREE.CylinderGeometry(0.048, 0.048, 0.062, 12);
        hub.rotateZ(Math.PI * 0.5);
        hub.translate(s * 0.22, 0.084, pivotZ);
        fJackSuit.push(tagCrewGeo(hub, 2, 4, 3, garageSideX, 0, pivotY, pivotZ));
        const nut = new THREE.CylinderGeometry(0.018, 0.018, 0.072, 8);
        nut.rotateZ(Math.PI * 0.5);
        nut.translate(s * 0.22, 0.084, pivotZ);
        fJackMetal.push(tagCrewGeo(nut, 2, 4, 3, garageSideX, 0, pivotY, pivotZ));
      }
      const fAxle = new THREE.CylinderGeometry(0.024, 0.024, 0.50, 10);
      fAxle.rotateZ(Math.PI * 0.5);
      fAxle.translate(0, 0.084, pivotZ);
      fJackMetal.push(tagCrewGeo(fAxle, 2, 4, 3, garageSideX, 0, pivotY, pivotZ));

      // Angled carbon/red quick-lift lever boom + triangulated V-struts + ergonomic dual T-bar handles (partFlag=4)
      fJackSuit.push(tagCrewGeo(makeStrutGeo(0, pivotY, pivotZ, 0, handleY - 0.03, handleZ, 0.030, 10), 2, 4, 4, garageSideX, 0, pivotY, pivotZ));
      fJackTrim.push(tagCrewGeo(makeStrutGeo(0, pivotY + 0.14, pivotZ + 0.03, 0, handleY - 0.16, handleZ - 0.03, 0.034, 10), 2, 4, 4, garageSideX, 0, pivotY, pivotZ));
      fJackMetal.push(tagCrewGeo(makeStrutGeo(-0.24, handleY, handleZ, 0.24, handleY, handleZ, 0.018, 8), 2, 4, 4, garageSideX, 0, pivotY, pivotZ));
      for (const s of [-1, 1]) {
        fJackMetal.push(tagCrewGeo(makeStrutGeo(s * 0.12, 0.19, pivotZ + 0.01, s * 0.18, handleY, handleZ, 0.015, 7), 2, 4, 4, garageSideX, 0, pivotY, pivotZ));
        // Knurled matte-rubber ergonomic handle grips right inside Front Jackman's gloved hands
        const grip = new THREE.CylinderGeometry(0.023, 0.023, 0.13, 10);
        grip.rotateZ(Math.PI * 0.5);
        grip.translate(s * 0.16, handleY, handleZ);
        fJackTrim.push(tagCrewGeo(grip, 2, 4, 4, garageSideX, 0, pivotY, pivotZ));
      }
      // Brushed metal quick-drop release trigger lever beside right grip
      fJackMetal.push(tagCrewGeo(makeStrutGeo(0.10, handleY - 0.04, handleZ - 0.02, 0.18, handleY - 0.03, handleZ + 0.02, 0.008, 6), 2, 4, 4, garageSideX, 0, pivotY, pivotZ));

      const addJackMesh = (arr, mat, renderOrder = 0) => {
        const g = mergeSimpleGeos(arr);
        if (g.boundingSphere) g.boundingSphere.radius += 2.4;
        const m = new THREE.Mesh(g, mat); // the sphere has room for everything the shader moves
        if (renderOrder) {
          m.renderOrder = renderOrder;
          m.userData.skipShadowCast = true;
        }
        jackGroup.add(m);
      };
      addJackMesh(fJackSuit, crewRedAnodMat);
      addJackMesh(fJackTrim, crewTrimMat);
      addJackMesh(fJackMetal, crewMetalMat);
      addJackMesh(fJackShadow, crewShadowMat, 4);
      boxGroup.add(jackGroup);
      group.userData.jackGroup = jackGroup;
    }

    // 4. Rear Jackman (cornerIdx=5) + Articulated Rear Quick-Lift Jack behind rear diffuser (z = -2.05)
    addMechanicBatched(0, -2.68, 0, "rearJack", 5, garageSideX);
    {
      const rPivotZ = -2.18;
      const rPivotY = 0.14;
      allCrewShadow.push(tagCrewGeo(makeShadowOval(0.68, 0.78, 0, -2.14), 3, 5, 6, garageSideX, 0, rPivotY, rPivotZ));
      allCrewTrim.push(tagCrewGeo(makeBoxPart(0.30, 0.026, 0.26, 0, 0.052, -2.05), 3, 5, 3, garageSideX, 0, rPivotY, rPivotZ));
      allCrewRedAnod.push(tagCrewGeo(makeBoxPart(0.14, 0.076, 0.20, 0, 0.095, -2.15), 3, 5, 3, garageSideX, 0, rPivotY, rPivotZ));
      for (const s of [-1, 1]) {
        const rw = new THREE.CylinderGeometry(0.076, 0.076, 0.048, 12);
        rw.rotateZ(Math.PI * 0.5);
        rw.translate(s * 0.19, 0.076, rPivotZ);
        allCrewTrim.push(tagCrewGeo(rw, 3, 5, 3, garageSideX, 0, rPivotY, rPivotZ));
        allCrewMetal.push(tagCrewGeo(makeStrutGeo(s * 0.12, 0.18, rPivotZ - 0.02, s * 0.16, 0.96, -2.38, 0.015, 6), 3, 5, 4, garageSideX, 0, rPivotY, rPivotZ));
      }
      allCrewRedAnod.push(tagCrewGeo(makeStrutGeo(0, rPivotY, rPivotZ, 0, 0.90, -2.38, 0.028, 8), 3, 5, 4, garageSideX, 0, rPivotY, rPivotZ));
      allCrewMetal.push(tagCrewGeo(makeStrutGeo(-0.20, 0.96, -2.38, 0.20, 0.96, -2.38, 0.017, 6), 3, 5, 4, garageSideX, 0, rPivotY, rPivotZ));
    }

    // 5. Lollipop Controller (cornerIdx=6) staged cleanly outboard/forward at (garageSideX * 1.15, z = +2.35)
    //    so the STOP/GO paddle sits clearly in driver sightline while NEVER clipping the gantry or driver helmet!
    const lolX = garageSideX * 1.42;
    const lolZ = 2.68;
    const lolYaw = Math.PI - garageSideX * 0.38;
    addMechanicBatched(lolX, lolZ, lolYaw, "lollipop", 6, garageSideX);

    const lollipopHolder = new THREE.Group();
    lollipopHolder.position.set(lolX, 0, lolZ);
    lollipopHolder.rotation.y = lolYaw;
    const stickGroup = new THREE.Group();
    stickGroup.name = "Pit lollipop arm";
    stickGroup.userData.dynamicTransform = true;
    stickGroup.position.set(garageSideX > 0 ? 0.18 : -0.18, 1.16, 0.22);
    const poleGeos = [
      makeStrutGeo(0, -0.04, -0.02, 0, 0.18, 0.88, 0.019, 8),
      makeStrutGeo(0, 0.14, 0.72, -0.14, 0.22, 0.90, 0.013, 6),
      makeStrutGeo(0, 0.14, 0.72, 0.14, 0.22, 0.90, 0.013, 6),
    ];
    stickGroup.add(new THREE.Mesh(mergeSimpleGeos(poleGeos), steelDark));

    const lolStopTex = makeCanvasTexture(256, 256, (ctx, w, h2) => {
      ctx.fillStyle = "#11161e";
      ctx.beginPath();
      ctx.arc(w * 0.5, h2 * 0.5, w * 0.47, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#dc2620";
      ctx.lineWidth = 18;
      ctx.stroke();
      ctx.strokeStyle = "#f2f5f8";
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(w * 0.5, h2 * 0.5, w * 0.39, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.font = "italic 900 84px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("27", w * 0.5, h2 * 0.40);
      ctx.fillStyle = "#ff362c";
      ctx.font = "900 44px system-ui, sans-serif";
      ctx.fillText("STOP", w * 0.5, h2 * 0.73);
    });
    const lolGoTex = makeCanvasTexture(256, 256, (ctx, w, h2) => {
      ctx.fillStyle = "#0e2216";
      ctx.beginPath();
      ctx.arc(w * 0.5, h2 * 0.5, w * 0.47, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#22e068";
      ctx.lineWidth = 18;
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.font = "italic 900 88px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("GO!", w * 0.5, h2 * 0.50);
    });
    const lolBackTex = makeCanvasTexture(256, 256, (ctx, w, h2) => {
      // Matte 3K carbon-fiber rear paddle disc with crimson ring & crisp white #27 / team name team crest
      // (NEVER displays contradictory green GO! on the rear face while servicing!)
      ctx.save();
      ctx.beginPath();
      ctx.arc(w * 0.5, h2 * 0.5, w * 0.47, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = "#12161d";
      ctx.fillRect(0, 0, w, h2);
      ctx.fillStyle = "rgba(255, 255, 255, 0.036)";
      for (let d = -h2; d < w + h2; d += 12) {
        ctx.beginPath();
        ctx.moveTo(d, h2);
        ctx.lineTo(d + h2 * 0.65, 0);
        ctx.lineTo(d + h2 * 0.65 + 4, 0);
        ctx.lineTo(d + 4, h2);
        ctx.fill();
      }
      ctx.restore();
      ctx.beginPath();
      ctx.arc(w * 0.5, h2 * 0.5, w * 0.47, 0, Math.PI * 2);
      ctx.strokeStyle = "#dc2620";
      ctx.lineWidth = 16;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(w * 0.5, h2 * 0.5, w * 0.39, 0, Math.PI * 2);
      ctx.strokeStyle = "#edf1f6";
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.font = "italic 900 76px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("#27", w * 0.5, h2 * 0.40);
      ctx.fillStyle = "#dc2620";
      ctx.fillRect(w * 0.24, h2 * 0.56, w * 0.52, 6);
      ctx.fillStyle = "#f2f5f8";
      ctx.font = "900 30px system-ui, sans-serif";
      ctx.fillText("ROSSAVEL", w * 0.5, h2 * 0.71);
    });
    const paddleRim = new THREE.Mesh(
      new THREE.CylinderGeometry(0.255, 0.255, 0.030, 20).rotateX(Math.PI * 0.5),
      steelDark,
    );
    paddleRim.position.set(0, 0.22, 0.92);
    stickGroup.add(paddleRim);
    const signFrontMat = new THREE.MeshStandardMaterial({
      map: lolStopTex,
      emissive: 0x2a1414,
      emissiveIntensity: 0.42,
      roughness: 0.30,
      metalness: 0.10,
    });
    signFrontMat.userData.hasAtmo = true;
    signFrontMat.customProgramCacheKey = () => "ApexPitLollipopFront2026_v1";
    signFrontMat.onBeforeCompile = (shader) => {
      shader.uniforms.uPitBox = pitBoxUniform;
      shader.uniforms.uLolGoMap = { value: lolGoTex };
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform vec4 uPitBox;\nuniform sampler2D uLolGoMap;")
        .replace(
          "#include <map_fragment>",
          `#include <map_fragment>
          #ifdef USE_MAP
            if (uPitBox.z > 0.5) {
              vec4 lolGoCol = texture2D(uLolGoMap, vMapUv);
              diffuseColor.rgb = lolGoCol.rgb;
            }
          #endif`,
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          float lolRelState = step(0.5, uPitBox.z);
          totalEmissiveRadiance = mix(vec3(0.16, 0.04, 0.04), vec3(0.06, 0.42, 0.18), lolRelState);`,
        );
      applyWorldAtmosphere?.(shader, {
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        wetSurface: false,
        cloudStrength: 0.35,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      });
    };
    const signFront = new THREE.Mesh(
      new THREE.CircleGeometry(0.245, 20),
      signFrontMat,
    );
    signFront.name = "Pit lollipop front";
    signFront.position.set(0, 0.22, 0.937);
    stickGroup.add(signFront);
    const signBack = new THREE.Mesh(
      new THREE.CircleGeometry(0.245, 20),
      new THREE.MeshStandardMaterial({ map: lolBackTex, roughness: 0.36, metalness: 0.16 }),
    );
    signBack.name = "Pit lollipop back";
    signBack.rotation.y = Math.PI;
    signBack.position.set(0, 0.22, 0.903);
    stickGroup.add(signBack);
    group.userData.lollipopSigns = { front: signFront, back: signBack };
    lollipopHolder.name = "Pit lollipop holder";
    lollipopHolder.add(stickGroup);
    boxGroup.add(lollipopHolder);

    // Emit single batched meshes per material across all 11 Box #27 personnel (3x fewer draw calls!)
    const addBatchedCrewMesh = (geos, mat, meshName, renderOrder = 0) => {
      if (!geos.length) return;
      const g = mergeSimpleGeos(geos);
      if (g.boundingSphere) g.boundingSphere.radius += 2.4;
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = meshName;
      if (renderOrder) {
        mesh.renderOrder = renderOrder;
        mesh.userData.skipShadowCast = true;
      }
      boxGroup.add(mesh);
    };
    addBatchedCrewMesh(allCrewSuit, crewSuitMat, "Pit crew fireproof suits");
    addBatchedCrewMesh(allCrewTrim, crewTrimMat, "Pit crew carbon trim & tires");
    addBatchedCrewMesh(allCrewWhite, crewWhiteMat, "Pit crew piping");
    addBatchedCrewMesh(allCrewHelm, crewHelmetMat, "Pit crew helmets");
    addBatchedCrewMesh(allCrewVisor, crewVisorMat, "Pit crew visors");
    addBatchedCrewMesh(allCrewMetal, crewMetalMat, "Pit crew wheel guns & hubs");
    addBatchedCrewMesh(allCrewRedAnod, crewRedAnodMat, "Pit crew anodized hardware");
    addBatchedCrewMesh(allCrewComp, crewCompoundMat, "Pit crew tire compound rings");
    addBatchedCrewMesh(allCrewLed, crewGunLedMat, "Pit crew wheel gun ready LEDs");
    addBatchedCrewMesh(allCrewShadow, crewShadowMat, "Pit crew contact shadows", 4);

    // 6. Clean Connected Overhead Pit Gantry Truss (vertical stanchion strictly behind rear axle z <= -2.2!)
    //    + Realistic Overhead Hose Reels + 4 Sleek Matte-Charcoal Braided Catenary Air Hoses!
    {
      const hoseGroup = new THREE.Group();
      hoseGroup.name = "Pit box 27 overhead air hoses";
      const boomY = 3.28;
      const trussTopY = 3.52;
      const postX = garageSideX * 2.38;
      const postZ = -2.35; // strictly behind rear axle (z <= -2.2) so ZERO stanchions slice across hero car or Front Jackman!
      const boomGeos = [];
      const boomMetalGeos = [];
      const boomRedGeos = [];

      // Solid bolted steel baseplate + twin-chord rear gantry stanchion column + rear gusset anchor
      boomGeos.push(makeBoxPart(0.46, 0.055, 0.46, postX, 0.028, postZ));
      boomGeos.push(makeBoxPart(0.11, trussTopY + 0.04, 0.11, postX, (trussTopY + 0.04) * 0.5, postZ));
      boomGeos.push(makeStrutGeo(postX, 0.06, postZ - 0.42, postX, 1.45, postZ, 0.036, 8));
      boomMetalGeos.push(makeStrutGeo(postX, 2.35, postZ, postX, boomY, postZ + 0.85, 0.024, 6));

      // Overhead longitudinal steel space-frame truss spine running forward from rear stanchion (z = -2.40 .. +2.00)
      const spineZ0 = -2.42;
      const spineZ1 = 2.02;
      boomGeos.push(makeStrutGeo(postX, boomY, spineZ0, postX, boomY, spineZ1, 0.042, 8));
      boomGeos.push(makeStrutGeo(postX, trussTopY, spineZ0, postX, trussTopY, spineZ1, 0.036, 8));
      const spineBays = 9;
      for (let b = 0; b <= spineBays; b++) {
        const zb = spineZ0 + (b / spineBays) * (spineZ1 - spineZ0);
        boomMetalGeos.push(makeStrutGeo(postX, boomY, zb, postX, trussTopY, zb, 0.017, 6));
        if (b < spineBays) {
          const zNext = spineZ0 + ((b + 1) / spineBays) * (spineZ1 - spineZ0);
          boomMetalGeos.push(makeStrutGeo(
            postX, (b & 1) ? boomY : trussTopY, zb,
            postX, (b & 1) ? trussTopY : boomY, zNext,
            0.014, 5,
          ));
        }
      }

      // Twin high-overhead cantilevered cross-booms at front & rear axle stations (z = ±1.30, y = 3.28 m)
      // connected cleanly to longitudinal truss spine with gussets + circular hose reel drums!
      const crossEndX = -garageSideX * 1.98;
      for (const bz of [-1.30, 1.30]) {
        boomGeos.push(makeStrutGeo(postX, boomY, bz, crossEndX, boomY, bz, 0.040, 8));
        boomMetalGeos.push(makeStrutGeo(postX, trussTopY, bz, postX - garageSideX * 1.15, boomY, bz, 0.018, 6));
        // End-cap collar at outer fast-lane boom tip
        boomRedGeos.push(makeBoxPart(0.06, 0.095, 0.095, crossEndX, boomY, bz));
      }

      // Compute outboard drop point (outside each gunner's shoulders!) + attach realistic overhead pneumatic hose reels
      const hoseDropX = (gs) => gs.x - gs.inwardX * 0.30;
      for (const gs of gunnerSpecs) gunnerReels[(gs.inwardX < 0 ? 0 : 1) + (gs.z > 0 ? 0 : 2)] = [hoseDropX(gs), boomY - 0.26, gs.z];
      for (let hi = 0; hi < gunnerSpecs.length; hi++) {
        const gs = gunnerSpecs[hi];
        const rx = hoseDropX(gs);
        const rz = gs.z;
        // Mounting bracket bolted to overhead boom
        boomGeos.push(makeBoxPart(0.075, 0.14, 0.12, rx, boomY - 0.07, rz));
        // Circular spring-retractor pneumatic hose reel drum + anodized crimson hub + swivel drop union
        const drum = new THREE.CylinderGeometry(0.115, 0.115, 0.075, 16);
        drum.rotateX(Math.PI * 0.5);
        drum.translate(rx, boomY - 0.14, rz);
        boomGeos.push(drum);
        const hub = new THREE.CylinderGeometry(0.048, 0.048, 0.086, 12);
        hub.rotateX(Math.PI * 0.5);
        hub.translate(rx, boomY - 0.14, rz);
        boomRedGeos.push(hub);
        const swivel = new THREE.CylinderGeometry(0.028, 0.022, 0.085, 10);
        swivel.translate(rx, boomY - 0.24, rz);
        boomMetalGeos.push(swivel);
      }

      hoseGroup.add(new THREE.Mesh(mergeSimpleGeos(boomGeos), steelDark));
      hoseGroup.add(new THREE.Mesh(mergeSimpleGeos(boomMetalGeos), galvSteelMat));
      hoseGroup.add(new THREE.Mesh(mergeSimpleGeos(boomRedGeos), crimsonAnodMat));

      // Build 4 sleek 24-segment matte-charcoal braided pneumatic hoses curving in generous catenary arcs
      // strictly OUTSIDE gunner shoulders directly into each Paoli wheel-gun rear inlet (ZERO head clipping!)
      const SEGS = 24;
      const RAD_SEGS = 9;
      const HOSE_R = 0.0155;
      const hoseVerts = [];
      const hoseNorms = [];
      const hoseUvs = [];
      const hoseCols = [];
      const hoseMeta = [];
      const hoseIdx = [];
      let baseV = 0;

      const cCharcoal = new THREE.Color(0x282d36);
      const cRedCollar = new THREE.Color(0xd6241e);
      const cSteelFit = new THREE.Color(0x8892a0);

      for (let hi = 0; hi < gunnerSpecs.length; hi++) {
        const gs = gunnerSpecs[hi];
        const x0 = hoseDropX(gs);
        const y0 = boomY - 0.27;
        const z0 = gs.z;
        // Exact Paoli wheel-gun rear pneumatic inlet in boxGroup local space
        const x1 = gs.x + gs.inwardX * 0.28;
        const y1 = 0.76;
        const z1 = gs.z + (gs.z > 0 ? 0.03 : -0.03);
        const isFastSide = (-gs.inwardX * garageSideX) > 0 ? 1.0 : 0.0;
        const lungeDist = 0.36 + 0.08 * isFastSide;

        const centers = [];
        for (let s = 0; s <= SEGS; s++) {
          const t = s / SEGS;
          const arc = Math.sin(t * Math.PI);
          const upperOut = Math.pow(arc, 0.85);
          // Sweep generously OUTBOARD of helmet & shoulders (-gs.inwardX) and slightly fore/aft before curving smoothly into gun rear port!
          const px = x0 + (x1 - x0) * (t * t) - gs.inwardX * (0.36 * upperOut);
          const py = y0 + (y1 - y0) * Math.pow(t, 0.92) - 0.14 * arc * (1.0 - t * 0.45);
          const pz = z0 + (z1 - z0) * t + (gs.z > 0 ? 0.24 : -0.24) * arc;
          centers.push([px, py, pz]);
        }

        for (let s = 0; s <= SEGS; s++) {
          const t = s / SEGS;
          const cur = centers[s];
          const prev = centers[Math.max(0, s - 1)];
          const next = centers[Math.min(SEGS, s + 1)];
          let tx = next[0] - prev[0];
          let ty = next[1] - prev[1];
          let tz = next[2] - prev[2];
          const tl = Math.hypot(tx, ty, tz) || 1;
          tx /= tl; ty /= tl; tz /= tl;
          let bx = ty;
          let by = -tx;
          let bz = 0;
          const bl = Math.hypot(bx, by, bz) || 1;
          bx /= bl; by /= bl; bz /= bl;
          const nx = ty * bz - tz * by;
          const ny = tz * bx - tx * bz;
          const nz = tx * by - ty * bx;
          // Matte-charcoal braided hose body + subtle team-red anodized spiral coupler collar near wheel gun + steel quick-fittings
          let col = cCharcoal;
          let rRad = HOSE_R;
          if (t <= 0.05 || t >= 0.96) {
            col = cSteelFit;
            rRad = HOSE_R * 1.18;
          } else if (t >= 0.86 && t < 0.96) {
            col = (s & 1) ? cRedCollar : cCharcoal;
            rRad = HOSE_R * 1.24;
          }

          for (let r = 0; r <= RAD_SEGS; r++) {
            const ang = (r / RAD_SEGS) * Math.PI * 2;
            const ca = Math.cos(ang), sa = Math.sin(ang);
            const rnx = bx * ca + nx * sa;
            const rny = by * ca + ny * sa;
            const rnz = bz * ca + nz * sa;
            hoseVerts.push(cur[0] + rnx * rRad, cur[1] + rny * rRad, cur[2] + rnz * rRad);
            hoseNorms.push(rnx, rny, rnz);
            hoseUvs.push(r / RAD_SEGS, t * 8.0);
            hoseCols.push(col.r, col.g, col.b);
            hoseMeta.push(t, gs.corner, lungeDist, gs.inwardX);
          }
        }
        const stride = RAD_SEGS + 1;
        for (let s = 0; s < SEGS; s++) {
          for (let r = 0; r < RAD_SEGS; r++) {
            const a = baseV + s * stride + r;
            const b = a + stride;
            const c = a + 1;
            const d = b + 1;
            hoseIdx.push(a, b, c, b, d, c);
          }
        }
        baseV += (SEGS + 1) * stride;
      }

      const hoseGeo = new THREE.BufferGeometry();
      hoseGeo.setAttribute("position", new THREE.Float32BufferAttribute(hoseVerts, 3));
      hoseGeo.setAttribute("normal", new THREE.Float32BufferAttribute(hoseNorms, 3));
      hoseGeo.setAttribute("uv", new THREE.Float32BufferAttribute(hoseUvs, 2));
      hoseGeo.setAttribute("color", new THREE.Float32BufferAttribute(hoseCols, 3));
      hoseGeo.setAttribute("aHoseMeta", new THREE.Float32BufferAttribute(hoseMeta, 4));
      hoseGeo.setIndex(hoseIdx);
      hoseGeo.computeBoundingSphere();
      if (hoseGeo.boundingSphere) hoseGeo.boundingSphere.radius += 1.6;

      const hoseMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: braidedHoseTex,
        vertexColors: true,
        roughness: 0.74,
        metalness: 0.10,
      });
      hoseMat.userData.hasAtmo = true;
      hoseMat.customProgramCacheKey = () => "ApexPitAirHose2026_v1";
      hoseMat.onBeforeCompile = (shader) => {
        shader.uniforms.uWindTime = windUniform;
        shader.uniforms.uPitBox = pitBoxUniform;
        shader.uniforms.uPitCornerProg = pitCornerProgUniform;
        shader.vertexShader = shader.vertexShader
          .replace(
            "#include <common>",
            `#include <common>
attribute vec4 aHoseMeta; // x=t(0 top..1 gun), y=cornerIdx(0..3), z=lungeDist, w=inwardX
uniform float uWindTime;
uniform vec4 uPitBox;
uniform vec4 uPitCornerProg;`,
          )
          .replace(
            "#include <begin_vertex>",
            `#include <begin_vertex>
            {
              float ht = clamp(aHoseMeta.x, 0.0, 1.0);
              float hCorner = aHoseMeta.y;
              float hLunge = aHoseMeta.z;
              float hInX = aHoseMeta.w;
              float hSvc = uPitBox.y;
              float hGlob = clamp(uPitBox.w, 0.0, 1.0);
              float hSum = uPitCornerProg.x + uPitCornerProg.y + uPitCornerProg.z + uPitCornerProg.w;
              float hRaw = hCorner < 0.5 ? uPitCornerProg.x
                : (hCorner < 1.5 ? uPitCornerProg.y
                : (hCorner < 2.5 ? uPitCornerProg.z : uPitCornerProg.w));
              float hProg = hSum > 0.0001 ? clamp(hRaw, 0.0, 1.0) : hGlob;
              float hSwarm = smoothstep(0.00, 0.14, hProg) * (1.0 - smoothstep(0.74, 0.86, hProg)) * hSvc;
              float hOff = smoothstep(0.14, 0.18, hProg) * (1.0 - smoothstep(0.28, 0.36, hProg)) * hSvc;
              float hOn  = smoothstep(0.58, 0.62, hProg) * (1.0 - smoothstep(0.69, 0.74, hProg)) * hSvc;
              float hFire = max(hOff, hOn);
              float hMid = sin(ht * 3.14159265);
              float hEndW = ht * ht * (3.0 - 2.0 * ht);
              // Track wheel-gunner lunge/crouch at t=1 while pulling mid-span catenary tauter & pulsing on N2 torque burst!
              float hWave = sin(uWindTime * 44.0 + ht * 8.5 + hCorner * 2.1) * 0.018 * hFire * hMid;
              float hBreeze = sin(uWindTime * 1.45 + hCorner * 1.9 + ht * 2.4) * 0.018 * hMid;
              transformed.x += hInX * (hLunge * hSwarm * hEndW + 0.06 * hSwarm * hMid) + hWave + hBreeze;
              transformed.y += -0.22 * hSwarm * hEndW + 0.04 * hSwarm * hMid;
              transformed.z += cos(uWindTime * 38.0 + ht * 7.2 + hCorner * 1.7) * 0.014 * hFire * hMid + hBreeze * 0.40;
            }`,
          );
        applyWorldAtmosphere?.(shader, {
          cloudShadows: true,
          dualCascade: true,
          aerialPerspective: true,
          wetSurface: true,
          cloudStrength: 0.60,
          farFadeStart: 145.0,
          farFadeEnd: 215.0,
        });
      };
      const hoseMesh = new THREE.Mesh(hoseGeo, hoseMat);
      hoseMesh.name = "Pit box 27 air hoses mesh";
      hoseMesh.frustumCulled = false;
      hoseGroup.add(hoseMesh);
      boxGroup.add(hoseGroup);
    }

    group.userData.boxGroup = boxGroup;
    group.userData.boxWorldPos = bp;
    group.userData.boxYaw = pitYaw;
    group.userData.garageSideX = garageSideX;
    group.userData.lollipopArm = stickGroup;
    group.userData.hoseReels = gunnerReels;

    // Compact hooded 3-lamp Overhead Pit Release Traffic Light Box suspended cleanly from the overhead gantry truss
    // at y = 2.44 m, z = 1.92 m (ZERO vertical stanchion in front of rear axle!; strictly mutually-exclusive RED vs GREEN driven by uPitBox!)
    {
      const relGroup = new THREE.Group();
      relGroup.name = "Pit box 27 release lights";
      const barY = 2.44;
      const barZ = 1.92;
      const trussY = 3.28;
      const postX = garageSideX * 2.38;
      // Overhead cantilever boom welded directly to longitudinal gantry truss at y = 3.28 m + twin vertical drop hangers!
      const housingGeos = [
        makeStrutGeo(postX, trussY, barZ, -0.32, trussY, barZ, 0.036, 8),
        makeStrutGeo(postX, trussY + 0.24, barZ, postX - garageSideX * 0.95, trussY, barZ, 0.016, 6),
        makeStrutGeo(-0.24, trussY, barZ, -0.24, barY + 0.09, barZ, 0.020, 6),
        makeStrutGeo(0.24, trussY, barZ, 0.24, barY + 0.09, barZ, 0.020, 6),
        // Matte-carbon anodized 3-pod traffic light box bezel centered cleanly over car nose (x = 0)
        makeBoxPart(0.76, 0.20, 0.16, 0, barY, barZ),
      ];
      const lampOffsets = [-0.23, 0.0, 0.23];
      for (let li = 0; li < lampOffsets.length; li++) {
        const lx = lampOffsets[li];
        // Recessed anti-glare cylindrical sun-visor hoods on BOTH -Z (driver Halo) and +Z (front crew/broadcast) faces
        for (const zDir of [-1, 1]) {
          const hood = new THREE.CylinderGeometry(0.072, 0.074, 0.10, 16, 1, true);
          hood.rotateX(Math.PI * 0.5);
          hood.translate(lx, barY, barZ + zDir * 0.105);
          housingGeos.push(hood);
        }
      }
      relGroup.add(new THREE.Mesh(mergeSimpleGeos(housingGeos), steelDark));

      const makeReleaseLampMat = (baseHex, emHex, lampRole) => {
        const mat = new THREE.MeshStandardMaterial({
          color: baseHex,
          emissive: new THREE.Color(emHex),
          emissiveIntensity: 0.0,
          roughness: 0.18,
          metalness: 0.12,
        });
        const roleVec = lampRole === "red"
          ? new THREE.Vector3(1, 0, 0)
          : lampRole === "green"
            ? new THREE.Vector3(0, 0, 1)
            : new THREE.Vector3(0, 1, 0);
        mat.userData.hasAtmo = true;
        mat.customProgramCacheKey = () => "ApexPitReleaseLamp2026_v3";
        mat.onBeforeCompile = (shader) => {
          shader.uniforms.uPitBox = pitBoxUniform;
          shader.uniforms.uLampRole = { value: roleVec };
          // Mutually-exclusive Pit Release Traffic Light state driven directly by uPitBox:
          //   ONLY RED during servicing (uPitBox.y > 0.5 && uPitBox.z < 0.5)
          //   OR ONLY GREEN on release (uPitBox.z > 0.5) — NEVER green and red lit simultaneously!
          shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nuniform vec4 uPitBox;\nuniform vec3 uLampRole;")
            .replace(
              "#include <emissivemap_fragment>",
              `#include <emissivemap_fragment>
              {
                float lampRedG = step(0.5, uPitBox.y) * (1.0 - step(0.5, uPitBox.z)) * 4.6
                               + step(0.5, uPitBox.x) * (1.0 - step(0.5, uPitBox.y)) * (1.0 - step(0.5, uPitBox.z)) * 1.15;
                float lampGrnG = step(0.5, uPitBox.z) * 5.2;
                totalEmissiveRadiance = vec3(1.0, 0.11, 0.07) * (lampRedG * uLampRole.x)
                                      + vec3(0.08, 0.96, 0.42) * (lampGrnG * uLampRole.z);
              }`,
            );
          applyWorldAtmosphere?.(shader, {
            cloudShadows: true,
            dualCascade: true,
            aerialPerspective: true,
            wetSurface: false,
            cloudStrength: 0.35,
            farFadeStart: 145.0,
            farFadeEnd: 215.0,
          });
        };
        return mat;
      };
      const redLampMat = makeReleaseLampMat(0x120606, 0xff2218, "red");
      const amberLampMat = makeReleaseLampMat(0x140e06, 0xffb41a, "amber");
      const greenLampMat = makeReleaseLampMat(0x06140c, 0x18f472, "green");
      const lensGeoBack = new THREE.CircleGeometry(0.062, 18);
      lensGeoBack.rotateY(Math.PI); // face -Z directly into driver cockpit & Halo sightline
      const lensGeoFront = new THREE.CircleGeometry(0.062, 18); // face +Z toward Front Jackman & front-3/4 broadcast view
      const lampMats = [redLampMat, amberLampMat, greenLampMat];
      const lampNames = ["Pit release red lamp", "Pit release amber lamp", "Pit release green lamp"];
      for (let li = 0; li < 3; li++) {
        const lensB = new THREE.Mesh(lensGeoBack, lampMats[li]);
        lensB.name = lampNames[li];
        lensB.position.set(lampOffsets[li], barY, barZ - 0.084);
        lensB.layers.enable(REFLECT_CAR_LAYER);
        relGroup.add(lensB);

        const lensF = new THREE.Mesh(lensGeoFront, lampMats[li]);
        lensF.name = `${lampNames[li]} front`;
        lensF.position.set(lampOffsets[li], barY, barZ + 0.084);
        lensF.layers.enable(REFLECT_CAR_LAYER);
        relGroup.add(lensF);
      }
      boxGroup.add(relGroup);
      group.userData.releaseLights = { redMat: redLampMat, amberMat: amberLampMat, greenMat: greenLampMat };
    }

    group.add(boxGroup);
    // Eleven people in full detail: not drawn, and no shadow, once they are a few pixels high
    const hook = new THREE.Object3D();
    hook.name = "Pit box 27 distance";
    hook.isLOD = true; hook.autoUpdate = true; hook.levels = [];
    hook.update = (camera) => {
      const e = camera.matrixWorld.elements, zoom = camera.isPerspectiveCamera ? 1 / camera.projectionMatrix.elements[5] / REF_TAN : 0;
      boxGroup.visible = Math.hypot(e[12] - bp[0], e[14] - bp[2]) * zoom < (boxGroup.visible ? 270 : 260);
    };
    group.add(hook);
  }

  return group;
}

// =============================================================================
// 3. TRACKSIDE VENUES: one mesh per venue, one row of a small float texture per movable part
//
// Every object the layout lists (layout.items) is built from code into item-local triangles, and each
// venue merges its objects into a near mesh, a small-props mesh and a cheap far mesh. A vertex knows its
// part (aRow); the part's place, dents, sag and visibility live in the venue's data texture. So a shoved
// motorhome, a torn-off side panel or a collapsed tent is a few floats, and the draw count never changes.
// =============================================================================

const ROW_TEXELS = 7; // 0 pos+scale | 1 quat | 2,3 dent A point+radius, push+crinkle | 4 sag, ground, wear, night | 5,6 dent B
const RF = ROW_TEXELS * 4;
// What a vertex does in the shader (4th surface byte). For cloth and flags the 3rd byte is how loose it is.
const K_SOLID = 0, K_CLOTH = 1, K_FLAG = 2, K_GLOW = 3, K_NIGHT = 4, K_ROPE = 5;

const _hexC = new THREE.Color();
const hexLin = (hex) => { _hexC.set(hex); return [_hexC.r, _hexC.g, _hexC.b]; };

/** Signs, liveries, flags and banners share one canvas. Everything else samples its white patch. */
const ATLAS_W = 2048, ATLAS_H = 1024 + CAR_SHEET[1], CAR_AT = 1024; // the pictures of the cars lie below everything drawn here
const ATLAS = {
  white: [8, 8, 48, 48],
  grill: [64, 0, 512, 128], cafe: [576, 0, 512, 128], drinks: [1088, 0, 512, 128], merch: [64, 128, 512, 128],
  taco: [576, 128, 512, 128], tv: [1088, 128, 512, 128], ...RETAIL_CELLS,
  flagCheck: [1024, 256, 256, 160], flagStripe: [1280, 256, 256, 160], flag27: [1536, 256, 256, 160], flagSun: [1792, 256, 256, 160],
  banner0: [0, 512, 512, 96], banner1: [512, 512, 512, 96], banner2: [1024, 512, 512, 96], banner3: [1536, 512, 512, 96],
  name0: [0, 608, 256, 64], name1: [256, 608, 256, 64], name2: [512, 608, 256, 64], name3: [768, 608, 256, 64],
  toilet: [1024, 608, 128, 128], arrow: [1152, 608, 128, 128], plate0: [1280, 608, 128, 32], plate1: [1408, 608, 128, 32],
  poster: [1536, 608, 128, 192], tent0: [1600, 0, 448, 128], tent1: [1600, 128, 448, 128],
  telly: [1280, 640, 256, 144], rug0: [1664, 608, 192, 192], rug1: [1856, 608, 192, 192],
  flagGWR: [0, 800, 256, 160], flagKRG: [256, 800, 256, 160], flagDisc: [512, 800, 256, 160], flagCross: [768, 800, 256, 160],
  flagBWR: [1024, 800, 256, 160], flagApex: [1280, 800, 256, 160], flag7: [1536, 800, 256, 160], flagSash: [1792, 800, 256, 160],
  name4: [0, 960, 256, 64], name5: [256, 960, 256, 64], name6: [512, 960, 256, 64], name7: [768, 960, 256, 64], name8: [1024, 960, 256, 64], name9: [1280, 960, 256, 64],
  ginghamR: [1536, 960, 256, 64], ginghamB: [1792, 960, 256, 64],
};
let _atlasTex = null;
function venueAtlas() {
  if (_atlasTex) return _atlasTex;
  _atlasTex = makeCanvasTexture(ATLAS_W, ATLAS_H, (ctx) => {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, ATLAS_W, ATLAS_H);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const cell = (k, fn) => {
      const [x, y, w, h] = ATLAS[k];
      ctx.save();
      ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
      ctx.translate(x, y);
      fn(w, h);
      ctx.restore();
    };
    const text = (s, x, y, px, fill, maxW, weight = 900, face = "'Arial Narrow', Arial, sans-serif") => {
      ctx.font = `${weight} ${px}px ${face}`;
      ctx.fillStyle = fill;
      ctx.fillText(s, x, y, maxW);
    };
    retailPrint(ctx, cell, text);
    cell("tv", (w, h) => {
      ctx.fillStyle = "#eef0f2"; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#c8281f"; ctx.fillRect(24, 26, 128, 76);
      text("LIVE", 88, 66, 52, "#ffffff", 116);
      text("APEX TV", 330, 66, 74, "#1b2a40", 330);
    });
    const squares = (w, h, n, a, b) => {
      const s = h / n;
      for (let y = 0; y < n; y++) for (let x = 0; x * s < w; x++) { ctx.fillStyle = (x + y) & 1 ? a : b; ctx.fillRect(x * s, y * s, s + 1, s + 1); }
    };
    cell("flagCheck", (w, h) => squares(w, h, 5, "#15181d", "#f1efe8"));
    cell("flagStripe", (w, h) => { ["#ffffff", "#20262e", "#ffffff"].forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(0, (i * h) / 3, w, h / 3 + 1); }); squares(48, h, 5, "#15181d", "#f1efe8"); });
    cell("flag27", (w, h) => { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h); ctx.fillStyle = "#1c2129"; ctx.fillRect(0, h - 26, w, 26); text("27", w * 0.5, h * 0.44, 118, "#1c2129", w - 30); });
    cell("flagSun", (w, h) => {
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#20262e"; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(w * 0.42, h * 0.5); ctx.lineTo(0, h); ctx.closePath(); ctx.fill();
      ctx.fillStyle = "#e9e6dd"; ctx.fillRect(0, h * 0.44, w, h * 0.12);
    });
    const banner = (k, bg, fg, s) => cell(k, (w, h) => {
      ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = fg; ctx.lineWidth = 5; ctx.strokeRect(8, 8, w - 16, h - 16);
      text(s, w * 0.5, h * 0.54, 62, fg, w - 48, 900, "'Comic Sans MS', 'Segoe Print', Arial, sans-serif");
    });
    banner("banner0", "#f3efe4", "#a3221b", "SEND IT, 27!");
    banner("banner1", "#1f3a5a", "#f3efe4", "LATE BRAKERS CLUB");
    banner("banner2", "#e8b52e", "#22262c", "HONK IF YOU LIFTED");
    banner("banner3", "#f3efe4", "#1f5a3c", "FREE HOT DOGS*");
    const brand = (k, s, c) => cell(k, (w, h) => { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h); text(s, w * 0.5, h * 0.52, 44, c, w - 16, 700, "Georgia, serif"); });
    const bands = (k, cols, upright) => cell(k, (w, h) => cols.forEach((c, i) => { ctx.fillStyle = c; if (upright) ctx.fillRect((i * w) / 3, 0, w / 3 + 1, h); else ctx.fillRect(0, (i * h) / 3, w, h / 3 + 1); }));
    bands("flagGWR", ["#1f7a45", "#f1efe8", "#c2302a"], true); bands("flagBWR", ["#26458a", "#f1efe8", "#c2302a"], true); bands("flagKRG", ["#1b1c20", "#bf2a22", "#e6b62e"], false);
    cell("flagDisc", (w, h) => { ctx.fillStyle = "#f1efe8"; ctx.fillRect(0, 0, w, h); ctx.fillStyle = "#bf2433"; ctx.beginPath(); ctx.arc(w / 2, h / 2, h * 0.31, 0, TAU); ctx.fill(); });
    cell("flagCross", (w, h) => { ctx.fillStyle = "#24589a"; ctx.fillRect(0, 0, w, h); ctx.fillStyle = "#e8bd35"; ctx.fillRect(w * 0.30, 0, h * 0.2, h); ctx.fillRect(0, h * 0.4, w, h * 0.2); });
    cell("flagApex", (w, h) => { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h); squares(w, 32, 2, "#15181d", "#f1efe8"); text("APEX", w * 0.5, h * 0.62, 92, "#1c2129", w - 26); });
    cell("flag7", (w, h) => { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h); text("7", w * 0.5, h * 0.54, 138, "#f1efe8", w - 30); });
    cell("flagSash", (w, h) => { ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h); for (const [o, c, t] of [[-0.10, "#1c2129", 0.22], [0.12, "#f1efe8", 0.10]]) { ctx.fillStyle = c; ctx.beginPath(); ctx.moveTo(w * o, h); ctx.lineTo(w * (o + t), h); ctx.lineTo(w * (o + t + 0.62), 0); ctx.lineTo(w * (o + 0.62), 0); ctx.closePath(); ctx.fill(); } });
    for (const [k, c] of [["ginghamR", "190, 44, 34"], ["ginghamB", "42, 84, 140"]]) cell(k, (w, h) => { ctx.fillStyle = "#f3f0e8"; ctx.fillRect(0, 0, w, h); ctx.fillStyle = `rgba(${c}, 0.55)`; for (let x = 0; x < w; x += 32) ctx.fillRect(x, 0, 16, h); for (let y = 0; y < h; y += 32) ctx.fillRect(0, y, w, 16); });
    cell("rug0", (w, h) => { ctx.fillStyle = "#c9bfa8"; ctx.fillRect(0, 0, w, h); ["#7d3428", "#e6dcc4", "#2f5360", "#e6dcc4"].forEach((c, i) => { ctx.strokeStyle = c; ctx.lineWidth = i % 2 ? 4 : 12; const o = 8 + i * 13; ctx.strokeRect(o, o, w - o * 2, h - o * 2); }); ctx.fillStyle = "#7d3428"; for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) { ctx.beginPath(); ctx.moveTo(66 + x * 30, 58 + y * 30); ctx.lineTo(78 + x * 30, 70 + y * 30); ctx.lineTo(66 + x * 30, 82 + y * 30); ctx.lineTo(54 + x * 30, 70 + y * 30); ctx.closePath(); ctx.fill(); } });
    cell("rug1", (w, h) => { const c = ["#d8ceb6", "#38606a", "#d8ceb6", "#c08a3a", "#d8ceb6", "#8a3a2e", "#d8ceb6", "#38606a"]; for (let i = 0; i < 24; i++) { ctx.fillStyle = c[i % 8]; ctx.fillRect(0, (i * h) / 24, w, h / 24 + 1); } });
    cell("telly", (w, h) => { ctx.fillStyle = "#7f9fb4"; ctx.fillRect(0, 0, w, h * 0.42); ctx.fillStyle = "#3f6a35"; ctx.fillRect(0, h * 0.42, w, h * 0.58); ctx.fillStyle = "#55585c"; ctx.beginPath(); ctx.moveTo(0, h); ctx.lineTo(w * 0.8, h); ctx.lineTo(w * 0.62, h * 0.44); ctx.lineTo(w * 0.54, h * 0.44); ctx.closePath(); ctx.fill(); ctx.fillStyle = "#c8281f"; ctx.fillRect(w * 0.34, h * 0.66, 58, 20); ctx.fillStyle = "#1c2129"; ctx.fillRect(w * 0.34 + 14, h * 0.59, 28, 12); ctx.fillStyle = "#1c2129"; ctx.fillRect(10, 10, 74, 44); text("LIVE", 47, 22, 18, "#f0c24a", 66); text("LAP 27", 47, 42, 16, "#f3f1ea", 66); });
    brand("name4", "Dust Devil", "#6a3a1e"); brand("name5", "Homebound", "#3a4a2a"); brand("name6", "Longmile", "#2a3f6b"); brand("name7", "Slow Lane", "#7a2a4a"); brand("name8", "Kestrel", "#1f5a5a"); brand("name9", "Miles & Co", "#3a3f45");
    brand("name0", "Roadhawk", "#22344e"); brand("name1", "Wanderlite", "#7a2a20"); brand("name2", "Goldmile", "#8a5a14"); brand("name3", "Little Nomad", "#25543f");
    cell("toilet", (w, h) => { ctx.fillStyle = "#e9edf0"; ctx.fillRect(0, 0, w, h); text("WC", w * 0.5, h * 0.52, 66, "#1d4f80", w - 16); });
    cell("arrow", (w, h) => { ctx.fillStyle = "#e9edf0"; ctx.fillRect(0, 0, w, h); ctx.fillStyle = "#c8281f"; ctx.fillRect(18, h * 0.42, w * 0.5, h * 0.16); ctx.beginPath(); ctx.moveTo(w * 0.55, h * 0.2); ctx.lineTo(w - 16, h * 0.5); ctx.lineTo(w * 0.55, h * 0.8); ctx.closePath(); ctx.fill(); });
    cell("plate0", (w, h) => { ctx.fillStyle = "#e6e8ea"; ctx.fillRect(0, 0, w, h); text("RV 4 LIFE", w * 0.5, h * 0.55, 22, "#1b1f25", w - 8); });
    cell("plate1", (w, h) => { ctx.fillStyle = "#e6e8ea"; ctx.fillRect(0, 0, w, h); text("APX 027", w * 0.5, h * 0.55, 24, "#1b1f25", w - 8); });
    cell("poster", (w, h) => { ctx.fillStyle = "#d8392c"; ctx.fillRect(0, 0, w, h); ctx.fillStyle = "#f2d48a"; ctx.beginPath(); ctx.arc(w / 2, 70, 44, 0, TAU); ctx.fill(); text("RACE", w / 2, 138, 34, "#f6f3ea", w - 12); text("DAY", w / 2, 168, 30, "#f6f3ea", w - 12); });
    cell("tent0", (w, h) => { ctx.fillStyle = "#1c2027"; ctx.fillRect(0, 0, w, h); text("TEAM 27", w * 0.5, h * 0.53, 84, "#f3efe4", w - 30); });
    cell("tent1", (w, h) => { ctx.fillStyle = "#f3efe4"; ctx.fillRect(0, 0, w, h); text("PADDOCK CLUB", w * 0.5, h * 0.53, 64, "#1e3046", w - 30); });
    // its alpha tells paint from everything else, so nothing may shine through from below
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, CAR_AT, ...CAR_SHEET);
    carSheet.then((img) => { if (!img) return; ctx.clearRect(0, CAR_AT, ...CAR_SHEET); ctx.drawImage(img, 0, CAR_AT); _atlasTex.needsUpdate = true; });
  });
  _atlasTex.generateMipmaps = true;
  _atlasTex.minFilter = THREE.LinearMipmapLinearFilter;
  _atlasTex.anisotropy = 8;
  return _atlasTex;
}
const atlasUV = (k, inset = 2) => {
  const [x, y, w, h] = ATLAS[k];
  return [(x + inset) / ATLAS_W, 1 - (y + h - inset) / ATLAS_H, (x + w - inset) / ATLAS_W, 1 - (y + inset) / ATLAS_H]; // u0 v0 u1 v1
};
const WHITE_U = (ATLAS.white[0] + 24) / ATLAS_W, WHITE_V = 1 - (ATLAS.white[1] + 24) / ATLAS_H;

/** Triangle builder. Local space of one object: origin on the ground under its centre, +Y up. */
class VenueKit {
  constructor() {
    this.p = []; this.n = []; this.c = []; this.u = []; this.s = []; this.r = []; this.t = []; this.i = [];
    this.parts = [];
    this._small = 0;
    this.smallTris = [];
    this.paint(0xffffff);
    this._m = null;
    this.part("body", [0, 0, 0], [0.5, 0.5, 0.5]);
  }
  get verts() { return this.p.length / 3; }
  /** Start a part that can come away. pivot = its centre, half = the box it falls with. opt goes to the wreck rules. */
  part(name, pivot = [0, 0, 0], half = [0.3, 0.3, 0.3], opt = null) {
    this.row = this.parts.length;
    let h = half.slice(), o = opt;
    if (this._m) { // model turned while building: the fall box and the outward side turn with it
      const e = this._m.elements;
      h = [0, 1, 2].map((r) => Math.abs(e[r]) * half[0] + Math.abs(e[4 + r]) * half[1] + Math.abs(e[8 + r]) * half[2]);
      if (opt?.n) o = { ...opt, n: [0, 1, 2].map((r) => e[r] * opt.n[0] + e[4 + r] * opt.n[1] + e[8 + r] * opt.n[2]) };
    }
    this.parts.push({ name, pivot: this._m ? this._xf(pivot) : pivot.slice(), half: h, opt: o });
    return this;
  }
  use(name) { this.row = this.parts.findIndex((q) => q.name === name); return this; }
  /** tint 1 / 2 multiplies by the object's own two colours when it is placed. */
  paint(hex, rough = 0.7, metal = 0, { tint = 0, kind = K_SOLID, glow = 0 } = {}) {
    const [r, g, b] = hexLin(hex);
    this._col = [r, g, b]; this._surf = [rough, metal, glow, kind]; this._tint = tint;
    return this;
  }
  /** Following geometry goes to the small-props mesh: not in the shadow maps, not in the far version. */
  small(on = true) { this._small = on ? 1 : 0; return this; }
  /** Placement for the following calls, or null. */
  at(x = 0, y = 0, z = 0, ry = 0, rx = 0, rz = 0) {
    this._m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, "YXZ")), new THREE.Vector3(1, 1, 1));
    return this;
  }
  home() { this._m = null; return this; }
  _xf(a) {
    if (!this._m) return a;
    const e = this._m.elements;
    return [e[0] * a[0] + e[4] * a[1] + e[8] * a[2] + e[12], e[1] * a[0] + e[5] * a[1] + e[9] * a[2] + e[13], e[2] * a[0] + e[6] * a[1] + e[10] * a[2] + e[14]];
  }
  vert(a, n, u = WHITE_U, v = WHITE_V, loose = null) {
    let q = a, m = n;
    if (this._m) {
      q = this._xf(a);
      const e = this._m.elements;
      m = [e[0] * n[0] + e[4] * n[1] + e[8] * n[2], e[1] * n[0] + e[5] * n[1] + e[9] * n[2], e[2] * n[0] + e[6] * n[1] + e[10] * n[2]];
    }
    const pv = this.parts[this.row].pivot, k = this.p.length / 3;
    this.p.push(q[0] - pv[0], q[1] - pv[1], q[2] - pv[2]);
    this.n.push(m[0], m[1], m[2]);
    this.c.push(this._col[0], this._col[1], this._col[2]);
    this.u.push(u, v);
    this.s.push(this._surf[0], this._surf[1], loose ?? this._surf[2], this._surf[3]);
    this.r.push(this.row);
    this.t.push(this._tint);
    return k;
  }
  face(a, b, c) { this.i.push(a, b, c); this.smallTris.push(this._small); }
  tri(a, b, c) {
    const n = triNormal(a, b, c);
    this.face(this.vert(a, n), this.vert(b, n), this.vert(c, n));
  }
  /** a b c d counter-clockwise from outside; uv = atlas cell name with a lower left, b lower right. */
  quad(a, b, c, d, cell = null, loose = null) {
    const n = triNormal(a, b, c), q = cell ? atlasUV(cell) : null;
    const L = (i) => (loose ? loose[i] : null);
    const i0 = this.vert(a, n, q ? q[0] : undefined, q ? q[1] : undefined, L(0));
    const i1 = this.vert(b, n, q ? q[2] : undefined, q ? q[1] : undefined, L(1));
    const i2 = this.vert(c, n, q ? q[2] : undefined, q ? q[3] : undefined, L(2));
    const i3 = this.vert(d, n, q ? q[0] : undefined, q ? q[3] : undefined, L(3));
    this.face(i0, i1, i2); this.face(i0, i2, i3);
  }
  /** Both sides of a quad, for thin sheets. */
  sheet(a, b, c, d, cell = null, loose = null) {
    this.quad(a, b, c, d, cell, loose);
    this.quad(b, a, d, c, cell, loose ? [loose[1], loose[0], loose[3], loose[2]] : null);
  }
  box(x, y, z, sx, sy, sz, { ry = 0, rx = 0, rz = 0, tx = 1, tz = 1, dz = 0, bottom = true } = {}) {
    const a = sx / 2, b = sy / 2, c = sz / 2, ta = a * tx, tc = c * tz;
    let v = [[-a, -b, -c], [a, -b, -c], [a, -b, c], [-a, -b, c], [-ta, b, -tc + dz], [ta, b, -tc + dz], [ta, b, tc + dz], [-ta, b, tc + dz]];
    if (ry || rx || rz) {
      _kq.setFromEuler(_ke.set(rx, ry, rz, "YXZ"));
      v = v.map((q) => { _kv.set(q[0], q[1], q[2]).applyQuaternion(_kq); return [_kv.x, _kv.y, _kv.z]; });
    }
    v = v.map((q) => [q[0] + x, q[1] + y, q[2] + z]);
    const F = [[4, 7, 6, 5], [3, 2, 6, 7], [1, 0, 4, 5], [2, 1, 5, 6], [0, 3, 7, 4]];
    if (bottom) F.push([0, 1, 2, 3]);
    for (const f of F) this.quad(v[f[0]], v[f[1]], v[f[2]], v[f[3]]);
    return this;
  }
  /** Tapered round bar between two points, smooth sides. r1 = radius at the end. */
  rod(a, b, r0, r1 = r0, n = 7, { caps = true } = {}) {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(d[0], d[1], d[2]) || 1e-6;
    const w = [d[0] / l, d[1] / l, d[2] / l], h = Math.abs(w[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    let u = cross3(h, w); u = unit3(u); const v = cross3(w, u);
    const ring = [];
    for (let k = 0; k <= n; k++) {
      const t = (k / n) * TAU, cs = Math.cos(t), sn = Math.sin(t), q = [u[0] * cs + v[0] * sn, u[1] * cs + v[1] * sn, u[2] * cs + v[2] * sn];
      ring.push(this.vert([a[0] + q[0] * r0, a[1] + q[1] * r0, a[2] + q[2] * r0], q), this.vert([b[0] + q[0] * r1, b[1] + q[1] * r1, b[2] + q[2] * r1], q));
    }
    for (let k = 0; k < n; k++) { const i = k * 2; this.face(ring[i], ring[i + 2], ring[i + 3]); this.face(ring[i], ring[i + 3], ring[i + 1]); }
    if (caps) {
      const back = [-w[0], -w[1], -w[2]];
      for (const [q, rr, nn, s] of [[a, r0, back, -1], [b, r1, w, 1]]) {
        if (rr < 1e-3) continue;
        const c = this.vert(q, nn), rim = [];
        for (let k = 0; k < n; k++) { const t = (k / n) * TAU, cs = Math.cos(t) * rr, sn = Math.sin(t) * rr; rim.push(this.vert([q[0] + u[0] * cs + v[0] * sn, q[1] + u[1] * cs + v[1] * sn, q[2] + u[2] * cs + v[2] * sn], nn)); }
        for (let k = 0; k < n; k++) s > 0 ? this.face(c, rim[k], rim[(k + 1) % n]) : this.face(c, rim[(k + 1) % n], rim[k]);
      }
    }
    return this;
  }
  /** Upright cylinder standing on y. */
  can(x, y, z, r, h, n = 10, r2 = r) { return this.rod([x, y, z], [x, y + h, z], r, r2, n); }
  /** Part of a sphere, squashed by sx sy sz; t0..t1 polar range, inner adds the inside. */
  dome(x, y, z, r, { sx = 1, sy = 1, sz = 1, t0 = 0, t1 = Math.PI, n = 10, m = 5, inner = false } = {}) {
    for (const sgn of inner ? [1, -1] : [1]) {
      const id = [];
      for (let j = 0; j <= m; j++) for (let k = 0; k <= n; k++) {
        const t = mixN(t0, t1, j / m), f = (k / n) * TAU, q = [Math.sin(t) * Math.cos(f), Math.cos(t), Math.sin(t) * Math.sin(f)];
        const nn = unit3([q[0] / sx * sgn, q[1] / sy * sgn, q[2] / sz * sgn]);
        id.push(this.vert([x + q[0] * r * sx, y + q[1] * r * sy, z + q[2] * r * sz], nn));
      }
      for (let j = 0; j < m; j++) for (let k = 0; k < n; k++) {
        const e = j * (n + 1) + k, a = id[e], b = id[e + 1], c = id[e + n + 1], d = id[e + n + 2];
        if (sgn > 0) { this.face(a, b, d); this.face(a, d, c); } else { this.face(a, d, b); this.face(a, c, d); }
      }
    }
    return this;
  }
  /** Trough: part of a cylinder shell along X, angles measured from straight down. */
  trough(x, y, z, r, len, a0, a1, n = 9, ends = true) {
    const pt = (t, s) => [x + (s * len) / 2, y - Math.cos(t) * r, z + Math.sin(t) * r];
    for (const sgn of [1, -1]) {
      const id = [];
      for (let k = 0; k <= n; k++) { const t = mixN(a0, a1, k / n), nn = [0, -Math.cos(t) * sgn, Math.sin(t) * sgn]; id.push(this.vert(pt(t, -1), nn), this.vert(pt(t, 1), nn)); }
      for (let k = 0; k < n; k++) { const i = k * 2; if (sgn > 0) { this.face(id[i], id[i + 1], id[i + 3]); this.face(id[i], id[i + 3], id[i + 2]); } else { this.face(id[i], id[i + 3], id[i + 1]); this.face(id[i], id[i + 2], id[i + 3]); } }
    }
    if (ends) for (const s of [-1, 1]) for (let k = 1; k < n; k++) {
      const a = pt(a0, s), b = pt(mixN(a0, a1, k / n), s), c = pt(mixN(a0, a1, (k + 1) / n), s);
      this.tri(a, b, c); this.tri(a, c, b);
    }
    return this;
  }
  /** Solid with side outline [[z, y], ...] and half width hw(y, z), chamfered along both sides. colAt(y, z, where) may change paint. */
  hull(pts, hw, { ch = 0.05, colAt = null } = {}) {
    let S = pts.slice(), A = 0;
    for (let i = 0; i < S.length; i++) { const a = S[i], b = S[(i + 1) % S.length]; A += a[0] * b[1] - b[0] * a[1]; }
    if (A < 0) S.reverse();
    const n = S.length, w = typeof hw === "function" ? hw : () => hw, inn = [];
    for (let i = 0; i < n; i++) {
      const a = S[(i + n - 1) % n], b = S[i], c = S[(i + 1) % n];
      const e1 = unit2d(b[0] - a[0], b[1] - a[1]), e2 = unit2d(c[0] - b[0], c[1] - b[1]);
      const m = unit2d(-(e1[1] + e2[1]), e1[0] + e2[0]), k = Math.max(0.35, m[0] * -e1[1] + m[1] * e1[0]);
      inn.push([b[0] + (m[0] * ch) / k, b[1] + (m[1] * ch) / k]);
    }
    const T = THREE.ShapeUtils.triangulateShape(inn.map((q) => new THREE.Vector2(q[0], q[1])), []);
    const set = (y, z, where) => { if (colAt) colAt(y, z, where); };
    for (const s of [1, -1]) {
      const O = S.map((q) => [s * (w(q[1], q[0]) - ch), q[1], q[0]]), I = inn.map((q) => [s * w(q[1], q[0]), q[1], q[0]]);
      for (const [a, b, c] of T) {
        set((inn[a][1] + inn[b][1] + inn[c][1]) / 3, (inn[a][0] + inn[b][0] + inn[c][0]) / 3, "side");
        const cw = triNormal(I[a], I[b], I[c])[0] * s < 0;
        cw ? this.tri(I[a], I[c], I[b]) : this.tri(I[a], I[b], I[c]);
      }
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        set((S[i][1] + S[j][1]) / 2, (S[i][0] + S[j][0]) / 2, "edge");
        s > 0 ? this.quad(O[i], I[i], I[j], O[j]) : this.quad(O[j], I[j], I[i], O[i]);
      }
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, a = S[i], b = S[j], wa = w(a[1], a[0]) - ch, wb = w(b[1], b[0]) - ch;
      set((a[1] + b[1]) / 2, (a[0] + b[0]) / 2, "rim");
      this.quad([-wa, a[1], a[0]], [wa, a[1], a[0]], [wb, b[1], b[0]], [-wb, b[1], b[0]]);
    }
    return this;
  }
  /**
   * Skin over a grid of points (rows[i][j]); neighbours share smooth normals up to a crease of about 35 degrees.
   * paintAt(i, j) sets paint / part for one cell and may return false for a hole. flip turns the outside round.
   */
  loft(rows, { paintAt = null, flip = false, closed = false, cell = null, loose = null, mirror = false } = {}) {
    const R = rows.length - 1, C = rows[0].length - 1 + (closed ? 1 : 0), w = rows[0].length;
    const at = (i, j) => rows[i][j % w], fn = [], area = [];
    for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) {
      const a = at(i, j), b = at(i, j + 1), c = at(i + 1, j + 1), d = at(i + 1, j);
      const e = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], f = [d[0] - b[0], d[1] - b[1], d[2] - b[2]];
      const x = cross3(e, f), l = Math.hypot(x[0], x[1], x[2]);
      area.push(l); fn.push(l > 1e-9 ? [x[0] / l, x[1] / l, x[2] / l] : [0, 0, 0]);
    }
    const q = cell ? atlasUV(cell) : null, sg = flip ? -1 : 1;
    const norm = (i, j, own) => {
      let x = 0, y = 0, z = 0;
      for (const di of [-1, 0]) for (const dj of [-1, 0]) {
        const a = i + di; let b = j + dj;
        if (closed) b = (b + C) % C;
        if (a < 0 || b < 0 || a >= R || b >= C) continue;
        const k = a * C + b, m = fn[k];
        if (m[0] * own[0] + m[1] * own[1] + m[2] * own[2] < 0.82) continue;
        x += m[0] * area[k]; y += m[1] * area[k]; z += m[2] * area[k];
      }
      const l = Math.hypot(x, y, z) || 1;
      return [(x / l) * sg, (y / l) * sg, (z / l) * sg];
    };
    for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) {
      const k = i * C + j;
      if (area[k] < 1e-9 || (paintAt && paintAt(i, j) === false)) continue;
      const v = (a, b, m) => this.vert(at(a, b), m || norm(a, b, fn[k]), q ? mixN(q[0], q[2], mirror ? 1 - b / C : b / C) : undefined, q ? mixN(q[1], q[3], a / R) : undefined, loose ? loose(a, b) : null);
      const deg = (p1, p2) => Math.abs(p1[0] - p2[0]) + Math.abs(p1[1] - p2[1]) + Math.abs(p1[2] - p2[2]) < 1e-6;
      const N = [[i, j], [i, j + 1], [i + 1, j + 1], [i + 1, j]], own = fn[k];
      const lean = (t) => { const m = triNormal(at(...N[t[0]]), at(...N[t[1]]), at(...N[t[2]])); return m[0] * own[0] + m[1] * own[1] + m[2] * own[2]; };
      const list = (pair) => pair.filter((t) => !deg(at(...N[t[0]]), at(...N[t[1]])) && !deg(at(...N[t[1]]), at(...N[t[2]])) && !deg(at(...N[t[2]]), at(...N[t[0]])));
      // a strongly bent cell folds over along one diagonal: take the other one then
      let T = list([[0, 1, 2], [0, 2, 3]]);
      if (T.some((t) => lean(t) < 0.4)) { const O = list([[0, 1, 3], [1, 2, 3]]); if (Math.min(...O.map(lean)) > Math.min(...T.map(lean))) T = O; }
      const id = [];
      for (const t of T) {
        const bent = lean(t) < 0.4, m = bent ? triNormal(at(...N[t[0]]), at(...N[t[1]]), at(...N[t[2]])).map((x) => x * sg) : null;
        const [A, B, D] = t.map((c) => (bent ? v(N[c][0], N[c][1], m) : (id[c] ??= v(N[c][0], N[c][1]))));
        if (flip) this.face(A, D, B); else this.face(A, B, D);
      }
    }
    return this;
  }
  /**
   * Vehicle or caravan body, length along Z. top(z) / bot(z) give the side outline, hw(y, z) the half width,
   * rows the band heights (numbers or functions of z). side(sgn, zMid, rowIndex) and rim(z, y, slope) pick the
   * paint and part of each cell, or return false for a hole. ch = how far the roof edge is rounded in.
   */
  shell({ zs, top, bot, hw, rows, side, rim, ch = 0.06, under = true, inner = null }) {
    const Y = (r, z) => clampN(typeof r === "function" ? r(z) : r, bot(z), top(z) - ch * 0.8);
    for (const s of [1, -1]) {
      const g = rows.map((r) => zs.map((z) => { const y = Y(r, z); return [s * hw(y, z), y, z]; }));
      this.loft(g, { flip: s > 0, paintAt: (i, j) => side(s, (zs[j] + zs[j + 1]) / 2, i) });
      if (inner) this.loft(g, { flip: s < 0, paintAt: (i, j) => inner((zs[j] + zs[j + 1]) / 2, i, 0) });
    }
    // over the top: nose, screen, roof and tail in one skin with rounded edges
    const over = zs.map((z) => {
      const y = top(z), e = y - ch * 0.8, w = hw(e, z);
      return [[-w, e, z], [-w + ch * 0.35, y - ch * 0.22, z], [-w + ch * 1.1, y, z], [0, y + 0.012, z], [w - ch * 1.1, y, z], [w - ch * 0.35, y - ch * 0.22, z], [w, e, z]];
    });
    this.loft(over, { flip: true, paintAt: (i, j) => rim((zs[i] + zs[i + 1]) / 2, (top(zs[i]) + top(zs[i + 1])) / 2, (top(zs[i + 1]) - top(zs[i])) / Math.max(1e-6, zs[i + 1] - zs[i]), j) });
    if (inner) this.loft(over, { paintAt: (i, j) => inner((zs[i] + zs[i + 1]) / 2, -1, j) });
    // upright ends, at full width up to where the roof edge begins to round
    for (const [z, f, k] of [[zs[0], false, 0], [zs[zs.length - 1], true, zs.length - 1]]) {
      const n = this.fine ? 12 : 6, g = [0, 1, 2, 3, 4].map((q) => { const y = q === 4 ? top(z) : mixN(bot(z), top(z) - ch * 0.8, q / 3), w = hw(y, z) - (q === 4 ? ch * 0.7 : 0); return Array.from({ length: n + 1 }, (_, m) => [mixN(-w, w, m / n), y, z]); });
      if (top(z) - bot(z) > 0.02) this.loft(g, { flip: !f, paintAt: (i, j) => rim(z, g[i][0][1] * 0.5 + g[i + 1][0][1] * 0.5, f ? -99 : 99, j) });
    }
    if (under) {
      const g = zs.map((z) => { const w = hw(bot(z), z); return [[-w, bot(z), z], [w, bot(z), z]]; });
      rim(0, 0, 0, -1);
      this.loft(g, {});
    }
    return this;
  }
  /** Road wheel, axle along X, outer face at the side of s. */
  wheel(x, r, z, wd, s, { rim = 0x9aa1a8, n = 14, dual = false } = {}) {
    this.paint(0x131416, 0.9);
    this.rod([x - (s * wd) / 2, r, z], [x + (s * wd) / 2, r, z], r, r * 0.985, n);
    if (dual) this.rod([x - s * (wd * 1.75), r, z], [x - s * (wd * 0.75), r, z], r, r, n);
    this.paint(rim, 0.36, 0.7);
    this.rod([x + s * wd * 0.40, r, z], [x + s * (wd * 0.5 + 0.012), r, z], r * 0.62, r * 0.56, n);
    this.paint(0x1a1d20, 0.6, 0.3);
    this.rod([x + s * (wd * 0.5), r, z], [x + s * (wd * 0.5 + 0.02), r, z], r * 0.2, r * 0.16, 7);
    return this;
  }
  /** Straight legs that run on into the ground, so sloping sites never show air under a table. */
  legs(x, z, y0, y1, r = 0.02, deep = 0.45) {
    for (const [a, b] of [[-x, -z], [x, -z], [-x, z], [x, z]]) this.rod([a, y0 - deep, b], [a, y1, b], r, r, 5, { caps: false });
    return this;
  }
  /** Split every edge longer than max of the given parts, so that dents have something to bend. No T-junctions. */
  refine(max, names = null) {
    const want = names ? new Set(names.map((q) => this.parts.findIndex((o) => o.name === q))) : null;
    for (let pass = 0; pass < 4; pass++) {
      const I = this.i, S = this.smallTris, out = [], sm = [], mid = new Map();
      const long = (a, b) => Math.hypot(this.p[a * 3] - this.p[b * 3], this.p[a * 3 + 1] - this.p[b * 3 + 1], this.p[a * 3 + 2] - this.p[b * 3 + 2]) > max;
      const half = (a, b) => {
        const key = a < b ? a * 1e6 + b : b * 1e6 + a;
        let k = mid.get(key);
        if (k === undefined) {
          k = this.p.length / 3;
          for (const [arr, w] of [[this.p, 3], [this.n, 3], [this.c, 3], [this.u, 2]]) for (let q = 0; q < w; q++) arr.push((arr[a * w + q] + arr[b * w + q]) / 2);
          for (let q = 0; q < 4; q++) this.s.push(this.s[a * 4 + q]);
          this.r.push(this.r[a]); this.t.push(this.t[a]);
          mid.set(key, k);
        }
        return k;
      };
      let split = false;
      for (let t = 0; t < I.length; t += 3) {
        const v = [I[t], I[t + 1], I[t + 2]], small = S[t / 3];
        const cut = !want || want.has(this.r[v[0]]) ? [long(v[0], v[1]), long(v[1], v[2]), long(v[2], v[0])] : [false, false, false];
        const n = cut[0] + cut[1] + cut[2];
        const put = (a, b, c) => { out.push(a, b, c); sm.push(small); };
        if (!n) { put(v[0], v[1], v[2]); continue; }
        split = true;
        if (n === 3) {
          const a = half(v[0], v[1]), b = half(v[1], v[2]), c = half(v[2], v[0]);
          put(v[0], a, c); put(a, v[1], b); put(c, b, v[2]); put(a, b, c);
        } else {
          const k = n === 1 ? cut.indexOf(true) : (cut.indexOf(false) + 1) % 3; // first cut edge
          const a = v[k], b = v[(k + 1) % 3], c = v[(k + 2) % 3], ab = half(a, b);
          if (n === 1) { put(a, ab, c); put(ab, b, c); } else { const bc = half(b, c); put(ab, b, bc); put(a, ab, bc); put(a, bc, c); }
        }
      }
      this.i = out; this.smallTris = sm;
      if (!split) break;
    }
    return this;
  }
  /** Bring in a finished BufferGeometry (parked service vehicles). surf(k) returns [rough, metal, glow, kind]. */
  add(geo, surf) {
    const P = geo.attributes.position, N = geo.attributes.normal, C = geo.attributes.color, base = this.verts;
    for (let k = 0; k < P.count; k++) {
      this._col = C ? [C.getX(k), C.getY(k), C.getZ(k)] : [1, 1, 1];
      this._surf = surf(k); this._tint = 0;
      this.vert([P.getX(k), P.getY(k), P.getZ(k)], [N.getX(k), N.getY(k), N.getZ(k)]);
    }
    const I = geo.index;
    if (I) for (let k = 0; k < I.count; k += 3) this.face(base + I.getX(k), base + I.getX(k + 1), base + I.getX(k + 2));
    else for (let k = 0; k < P.count; k += 3) this.face(base + k, base + k + 1, base + k + 2);
    return this;
  }
  /** Faces that lie far off the smooth normals of their corners (very flat domes) get a normal of their own. */
  _level() {
    const at = (a, v) => [a[v * 3], a[v * 3 + 1], a[v * 3 + 2]], I = this.i;
    for (let t = 0; t < I.length; t += 3) {
      const m = triNormal(at(this.p, I[t]), at(this.p, I[t + 1]), at(this.p, I[t + 2]));
      let worst = 1;
      for (let k = 0; k < 3; k++) { const v = I[t + k] * 3; worst = Math.min(worst, m[0] * this.n[v] + m[1] * this.n[v + 1] + m[2] * this.n[v + 2]); }
      if (worst > 0.3 || m[0] * m[0] + m[1] * m[1] + m[2] * m[2] < 0.5) continue;
      for (let k = 0; k < 3; k++) {
        const v = I[t + k];
        I[t + k] = this.p.length / 3;
        this.n.push(m[0], m[1], m[2]);
        for (const [a, w] of [[this.p, 3], [this.c, 3], [this.u, 2], [this.s, 4], [this.r, 1], [this.t, 1]]) for (let i = 0; i < w; i++) a.push(a[v * w + i]);
      }
    }
  }
  /** Join vertices that agree in everything, so flat boxes cost 24 corners and smooth skins share theirs. */
  _weld() {
    const N = this.verts, src = [[this.p, 3, 2000], [this.n, 3, 60], [this.c, 3, 255], [this.u, 2, 4096], [this.s, 4, 255], [this.r, 1, 1], [this.t, 1, 1]], K = 17;
    const q = new Int32Array(N * K), size = 1 << Math.ceil(Math.log2(N * 2 + 2)), table = new Int32Array(size).fill(-1), to = new Int32Array(N), keep = [];
    let o = 0;
    for (const [a, w, s] of src) { for (let v = 0; v < N; v++) for (let i = 0; i < w; i++) q[v * K + o + i] = Math.round(a[v * w + i] * s); o += w; }
    for (let v = 0; v < N; v++) {
      const e = v * K;
      let h = 17;
      for (let i = 0; i < K; i++) h = Math.imul(h ^ q[e + i], 0x01000193);
      h = (h ^ (h >>> 15)) & (size - 1);
      for (;;) {
        const k = table[h];
        if (k < 0) { table[h] = keep.length; to[v] = keep.length; keep.push(v); break; }
        const f = keep[k] * K;
        let i = 0;
        while (i < K && q[e + i] === q[f + i]) i++;
        if (i === K) { to[v] = k; break; }
        h = (h + 1) & (size - 1);
      }
    }
    const out = src.map(([a, w]) => { const r = new Float32Array(keep.length * w); for (let k = 0; k < keep.length; k++) for (let i = 0; i < w; i++) r[k * w + i] = a[keep[k] * w + i]; return r; });
    [this.p, this.n, this.c, this.u, this.s, this.r, this.t] = out;
    const I = [], S = [];
    for (let t = 0; t < this.i.length; t += 3) {
      const a = to[this.i[t]], b = to[this.i[t + 1]], c = to[this.i[t + 2]];
      if (a !== b && b !== c && a !== c) { I.push(a, b, c); S.push(this.smallTris[t / 3]); }
    }
    this.i = I; this.smallTris = S;
  }
  /** Freeze into typed arrays: big and small triangle lists. */
  done() {
    this._level();
    this._weld();
    const big = [], small = [];
    for (let t = 0; t < this.i.length; t += 3) (this.smallTris[t / 3] ? small : big).push(this.i[t], this.i[t + 1], this.i[t + 2]);
    return {
      n: this.p.length / 3, parts: this.parts,
      p: this.p, nrm: this.n, c: this.c, u: this.u, s: this.s, r: this.r, t: this.t, big, small,
    };
  }
}
const _kq = new THREE.Quaternion(), _ke = new THREE.Euler(), _kv = new THREE.Vector3();
function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function unit3(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
function unit2d(x, y) { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; }
function triNormal(a, b, c) { return unit3(cross3([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]])); }

// ---------------------------------------------------------------- the one shader for all of it
const ROW_GLSL = /* glsl */ `
uniform highp sampler2D uRowTex;
uniform float uWindTime;
attribute float aRow;
vec4 rdRow(int k) { return texelFetch(uRowTex, ivec2(k, int(aRow + 0.5)), 0); }
vec3 rdTurn(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
float rdLump(vec3 p) { return sin(p.x * 5.1 + p.z * 2.3) * sin(p.z * 4.3 - p.x * 1.7) * 0.5 + 0.25 * sin(p.x * 11.0 + p.z * 9.0); }
`;
const ITEM_GLSL = /* glsl */ `
attribute vec4 aSurf;
varying vec3 vRdSurf;
varying float vRdCrush;
void rdDent(inout vec3 p, vec4 at, vec4 push) {
  if (at.w < 0.01) return;
  float k = 1.0 - smoothstep(0.0, at.w, length((p - at.xyz) * vec3(1.0, 0.8, 1.0)));
  if (k <= 0.0) return;
  float dep = length(push.xyz);
  float wr = sin(p.x * 13.0 + p.y * 7.0) * sin(p.y * 17.0 + p.z * 11.0) + 0.6 * sin(p.z * 23.0 - p.y * 5.0);
  p += push.xyz * k * (0.86 + 0.20 * wr) + vec3(wr, -abs(wr) * 0.6, -wr) * push.w * k * min(dep * 3.0, 1.0);
  vRdCrush = max(vRdCrush, k * min(dep * 5.0, 1.0));
}
void rdItem(in vec3 inP, in vec3 inN, out vec3 p, out vec3 n) {
  vec4 at = rdRow(0), q = rdRow(1), st = rdRow(4);
  int kind = int(aSurf.w * 255.0 + 0.5) & 7;
  float loose = aSurf.z * 2.0;
  p = inP; n = inN;
  vRdCrush = 0.0;
  rdDent(p, rdRow(2), rdRow(3));
  rdDent(p, rdRow(5), rdRow(6));
  float ph = at.x * 0.31 + at.z * 0.23;
  if (kind == ${K_FLAG}) {
    float a = uWindTime * 6.4 - p.x * 4.6 + ph, b = uWindTime * 11.0 - p.x * 8.4 + p.y * 2.2 + ph * 1.7;
    float f = loose * (0.35 + 0.65 * loose);
    float slope = (-cos(a) * 0.62 - cos(b) * 0.36) * f;
    p.z += (sin(a) * 0.17 + sin(b) * 0.05) * f;
    p.y += (cos(a * 0.8) * 0.07 - 0.13 * loose) * f;
    n = normalize(vec3(-slope, 0.0, 1.0)) * (n.z < 0.0 ? -1.0 : 1.0);
  } else if (kind == ${K_CLOTH}) {
    p.y += sin(uWindTime * 3.6 + p.x * 1.3 + p.z * 1.7 + ph) * 0.028 * loose * (1.0 - st.x);
    if (n.y < -0.15) n.y = -n.y; // canvas lets the light through: its underside is lit from above
  }
  p = at.xyz + rdTurn(q, p) * at.w;
  n = rdTurn(q, n);
  if (st.x > 0.001 && (kind == ${K_CLOTH} || kind == ${K_ROPE})) {
    // sag: cloth and rope end up lying on the ground, in folds
    float g = st.y + (kind == ${K_ROPE} ? 0.015 : 0.10 + 0.16 * rdLump(inP * 1.3 + ph) + 0.05 * loose);
    float s = clamp(st.x * 1.35 - 0.35 * loose, 0.0, 1.0);
    p.y = mix(p.y, min(p.y, g), s * s * (3.0 - 2.0 * s));
    p.xz += vec2(sin(inP.z * 3.0 + ph), cos(inP.x * 3.0)) * 0.10 * s;
    vRdCrush = max(vRdCrush, s);
  }
}
`;

/** Shared look of every venue object; each venue owns a copy that differs only in its row texture. */
/** Light of the bulb strings after dark: a warm fill below head height, no real lights. */
const LAMP_RGB = "vec3(1.0, 0.66, 0.34)";
function venueMaterial(rowTex, windUniform, lamp = 0) {
  const mat = new THREE.MeshStandardMaterial({ map: venueAtlas(), vertexColors: true, roughness: 1, metalness: 1, envMapIntensity: 0.9 });
  mat.name = "Trackside venue";
  mat.userData.hasAtmo = true;
  mat.customProgramCacheKey = () => "ApexVenueRows2026_v3";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRowTex = rowTex;
    shader.uniforms.uWindTime = windUniform;
    shader.uniforms.uVenueLamp = { value: lamp };
    Object.assign(shader.uniforms, CAMP_MAPS, CAMP_LAMPS);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
uniform float uVenueLamp;
varying float vRdLamp;
varying vec3 vAtmoWorldPos;
varying vec3 vAtmoWorldNormal;
varying float vAtmoSplashY;
uniform float uNightLampStrength;${CAMP_VERT}
${ROW_GLSL}${ITEM_GLSL}`)
      .replace("#include <beginnormal_vertex>", `vec3 rdP, rdN;
rdItem(position, normal, rdP, rdN);
vec3 objectNormal = rdN;`)
      .replace("#include <begin_vertex>", `vec3 transformed = rdP;
vAtmoWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vAtmoWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
vAtmoSplashY = transformed.y - rdRow(4).y;
{
  int kd = int(aSurf.w * 255.0 + 0.5) & 7;
  float glow = kd == ${K_GLOW} ? aSurf.z * 2.0 : kd == ${K_NIGHT} ? aSurf.z * 2.0 * mix(0.16, 1.0, clamp(uNightLampStrength, 0.0, 1.0)) : 0.0;
  vRdSurf = vec3(aSurf.xy, glow * (1.0 - rdRow(4).w));
  vRdLamp = uVenueLamp * uNightLampStrength * (1.0 - smoothstep(1.7, 3.3, vAtmoSplashY)) * (0.55 + 0.45 * vAtmoWorldNormal.y);
  ${campVert("position", "normal", "vAtmoSplashY", "int(aSurf.w * 255.0 + 0.5)")}
}`);
    // colours are stored as square roots so that dark paint keeps its steps
    shader.vertexShader = shader.vertexShader.replace("#include <color_vertex>", `#include <color_vertex>
vColor.rgb *= vColor.rgb;
if ((int(aSurf.w * 255.0 + 0.5) & 7) == ${K_CLOTH} && normal.y < -0.15) vColor.rgb *= 0.62;`);
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true, dualCascade: true, aerialPerspective: true, wetSurface: true,
      cloudStrength: 0.60, farFadeStart: 145.0, farFadeEnd: 215.0,
    });
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vRdSurf;\nvarying float vRdCrush;\nvarying float vRdLamp;" + CAMP_FRAG + (shader.fragmentShader.includes("varying vec3 vAtmoWorldNormal;") ? "" : "\nvarying vec3 vAtmoWorldNormal;") + (shader.fragmentShader.includes("uniform float uNightLampStrength;") ? "" : "\nuniform float uNightLampStrength;") + LAMPS_GLSL)
      .replace("#include <map_fragment>", campColor("else { sampledDiffuseColor = textureGrad(map, cpUv, cpDx, cpDy); diffuseColor *= sampledDiffuseColor; }"))
      // the pictures of the cars know which pixel is paint; everything else in the sheet is opaque and takes its colour as ever
      .replace("#include <color_fragment>", "diffuseColor.rgb *= mix(vec3(1.0), vColor.rgb, clamp(sampledDiffuseColor.a * 2.0 - 1.0, 0.0, 1.0));")
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = mix(clamp(roughness * vRdSurf.x * cpRough, 0.04, 1.0), 0.72, vRdCrush * 0.5);")
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = metalness * vRdSurf.y * cpMetal;")
      // creased metal and fallen cloth shade by their real facets
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
if (vRdCrush > 0.02) {
  vec3 facet = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
  normal = normalize(mix(normal, facet, min(vRdCrush * 0.85, 0.85)));
}${CAMP_NORMAL}`)
      // on a picture of embers only what is red hot glows, and it breathes
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
float cpBreath = 0.8 + 0.2 * sin(uCampTime * 1.9 + vCampP.x * 17.0) * sin(uCampTime * 1.3 - vCampP.z * 23.0);
vec3 cpLit = diffuseColor.rgb + 0.02; // after dark a lamp burns behind the windows and what the glass mirrored by day is gone
if (cpPhoto && !cpTv) cpLit = mix(cpLit, cpLit * vec3(1.35, 0.80, 0.38) * (0.25 + 1.9 * dot(cpLit, vec3(0.33))), clamp(uNightLampStrength, 0.0, 1.0));
totalEmissiveRadiance += ((cpCode & 8) != 0 ? mix(vec3(1.0, 0.30, 0.05), vec3(1.0, 0.62, 0.20), cpCore) * cpFire * cpBreath : cpLit) * vRdSurf.z * 5.0 + diffuseColor.rgb * ${LAMP_RGB} * vRdLamp * 0.4;
if (uNightLampStrength > 0.004) totalEmissiveRadiance += diffuseColor.rgb * uNightLampStrength * campLampLight(vAtmoWorldPos, inverseTransformDirection(normal, viewMatrix), 0.25);`);
  };
  return mat;
}
function venueDepthMaterial(rowTex, windUniform) {
  const mat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  mat.customProgramCacheKey = () => "ApexVenueRowsDepth2026_v1";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRowTex = rowTex;
    shader.uniforms.uWindTime = windUniform;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${ROW_GLSL}${ITEM_GLSL}`)
      .replace("#include <begin_vertex>", "vec3 rdP, rdN;\nrdItem(position, vec3(0.0, 1.0, 0.0), rdP, rdN);\nvec3 transformed = rdP;\nvRdSurf = aSurf.xyz;");
  };
  return mat;
}

// ---------------------------------------------------------------- the objects: model space, +Y up, front = +Z
// Paint names shared by the models. tint 1 and 2 are the two colours an owner picked.
const steelOf = (k) => k.paint(0x9aa1a7, 0.42, 0.6);
const darkOf = (k) => k.paint(0x15181b, 0.8);
const plasticOf = (k, hex) => k.paint(hex, 0.62);
const woodOf = (k) => (k.wood ? k.wood(0x9a7146) : k.paint(0x9a7146, 0.85));
const glassOf = (k) => (k.fine ? k.paint(0x1b2329, 0.06, 0.42) : k.paint(0x54636e, 0.10, 0.72)); // tinted: mostly a dim mirror of the sky
const lampOf = (k, hex = 0xffd9a0, g = 1) => k.paint(hex, 0.4, 0, { kind: K_NIGHT, glow: g });

/** z samples for a body: outline corners, wheel arches and an even fill in between. */
function bodyStations(z0, z1, marks, arches, step) {
  const all = [z0, z1, ...marks];
  for (const a of arches) for (let k = 0; k <= 8; k++) all.push(a.z - a.r * Math.cos((k / 8) * Math.PI));
  all.sort((a, b) => a - b);
  const out = [];
  for (const z of all) if (z >= z0 - 1e-6 && z <= z1 + 1e-6 && (!out.length || z - out[out.length - 1] > 0.012)) out.push(z);
  const full = [out[0]];
  for (let i = 1; i < out.length; i++) {
    const n = Math.max(1, Math.round((out[i] - out[i - 1]) / step));
    for (let q = 1; q <= n; q++) full.push(mixN(out[i - 1], out[i], q / n));
  }
  return full;
}
const outline = (pts) => (z) => {
  if (z <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (z <= pts[i][0]) return mixN(pts[i - 1][1], pts[i][1], (z - pts[i - 1][0]) / Math.max(1e-6, pts[i][0] - pts[i - 1][0]));
  return pts[pts.length - 1][1];
};
const archBottom = (base, arches) => (z) => {
  let y = base;
  for (const a of arches) { const d = Math.abs(z - a.z); if (d < a.r) y = Math.max(y, a.y + Math.sqrt(a.r * a.r - d * d)); }
  return y;
};

/** A bicycle standing on y, its wheels in the x or z direction. */
function bicycle(k, x, y, z, hex, axis = "x") {
  if (k.fine) return k.fine.bicycle(k, x, y, z, hex, axis);
  const P = (a, b, c = 0) => (axis === "x" ? [x + a, y + b, z + c] : [x + c, y + b, z + a]), r = 0.33, n = 14;
  k.paint(0x15181b, 0.85);
  for (const s of [-0.52, 0.52]) for (let q = 0; q < n; q++) { const a = (q / n) * TAU, b = ((q + 1) / n) * TAU; k.rod(P(s + Math.cos(a) * r, r + Math.sin(a) * r), P(s + Math.cos(b) * r, r + Math.sin(b) * r), 0.018, 0.018, 3, { caps: false }); }
  k.paint(hex, 0.35, 0.2);
  for (const [a, b] of [[[-0.52, r], [-0.10, 0.30]], [[-0.10, 0.30], [0.40, 0.72]], [[-0.18, 0.76], [-0.10, 0.30]], [[-0.18, 0.76], [0.38, 0.80]], [[-0.18, 0.72], [-0.52, r]], [[0.36, 0.92], [0.52, r]]]) k.rod(P(...a), P(...b), 0.018, 0.018, 4, { caps: false });
  k.paint(0x15181b, 0.7); k.rod(P(-0.32, 0.86), P(-0.06, 0.88), 0.045, 0.03, 5); k.rod(P(0.34, 0.96, -0.24), P(0.34, 0.96, 0.24), 0.014, 0.014, 4);
}

// Long ones may carry a roof deck, short ones are towed or small. The layout only knows four slots; which of
// these stands in one is decided here, so that no two camps show the same row.
const COACH_LONG = ["classA", "bus", "alcove", "trailer", "expedition"], COACH_SHORT = ["trailer", "hivan", "retro", "truckcamper", "silver"];
const MOTORED = new Set(["classA", "bus", "alcove", "expedition", "hivan", "truckcamper"]);
const COACH_LOADS = ["ac", "solar", "kayaks", "box", "hatch", "boards"];
/**
 * Motorhome or caravan. The door side faces +Z of the model. Sides are made of four panels each that can be
 * torn off; behind them is a simple furnished interior, so an opened coach shows rooms and not a hole.
 */
function modelCoach(k, w, h, d, variant, opt) {
  const kind = opt.kind || (variant % 2 ? "trailer" : "classA"), L = w, W = d, door = opt.flip ? -1 : 1, lod = opt.far;
  const camper = MOTORED.has(kind), boxed = kind === "alcove" || kind === "expedition" || kind === "truckcamper", bus = kind === "bus", hivan = kind === "hivan", silver = kind === "silver", expo = kind === "expedition", retro = kind === "retro", carrier = kind === "truckcamper";
  k.at(0, 0, 0, -door * Math.PI / 2); // built nose to +Z, then turned so that the door looks to +Z of the model
  const nose = L / 2 - (camper ? 0.06 : 0.95), tail = -L / 2 + 0.1, len = nose - tail, mid = (tail + nose) / 2;
  const roof = Math.min(h - 0.36, expo ? 2.98 : 2.94), floor = expo ? 1.08 : bus ? 0.78 : camper ? 0.62 : 0.56;
  const bodyZ1 = boxed ? nose - (expo ? 1.66 : kind === "alcove" ? 1.86 : 2.56) : nose, bz = nose - 1.22; // bz: where the bonnet of the bus begins
  const u = (t) => tail + (boxed ? bodyZ1 - tail : len) * t, axle = (z, r, y) => ({ z, r, y });
  const arches = bus ? [axle(nose - 0.78, 0.50, 0.42), axle(tail + len * 0.24, 0.50, 0.42)]
    : kind === "alcove" ? [axle(nose - 0.92, 0.42, 0.34), axle(tail + len * 0.22, 0.42, 0.34)]
      : expo ? [axle(nose - 0.98, 0.60, 0.53), axle(tail + len * 0.24, 0.60, 0.53)]
        : hivan ? [axle(nose - 0.88, 0.40, 0.34), axle(tail + len * 0.19, 0.40, 0.34)]
          : carrier ? [axle(nose - 0.94, 0.46, 0.39), axle(tail + len * 0.21, 0.46, 0.39)]
            : camper ? [axle(nose - 1.55, 0.50, 0.36), axle(tail + len * 0.24, 0.50, 0.36)]
              : [axle(tail + len * 0.43, 0.42, 0.33), ...(len > 5.2 ? [axle(tail + len * 0.43 - 0.86, 0.42, 0.33)] : [])];
  let pts, belt = 1.28, winTop = 2.12;
  if (kind === "classA") pts = [[tail, roof - 0.12], [tail + 0.14, roof], [nose - 0.55, roof], [nose - 0.24, roof - 0.18], [nose - 0.06, 1.34], [nose, 1.05]];
  else if (bus) pts = [[tail, roof - 0.22], [tail + 0.10, roof - 0.05], [tail + 0.3, roof], [bz - 0.34, roof], [bz - 0.16, roof - 0.12], [bz - 0.02, 1.62], [bz + 0.04, 1.50], [nose - 0.12, 1.36], [nose, 1.18]];
  else if (hivan) pts = [[tail, roof - 0.10], [tail + 0.07, roof], [nose - 1.86, roof], [nose - 1.56, roof - 0.16], [nose - 0.86, 1.52], [nose - 0.74, 1.40], [nose - 0.10, 1.12], [nose, 0.92]];
  else if (boxed) pts = [[tail, roof - 0.05], [tail + 0.05, roof], [bodyZ1 - 0.05, roof], [bodyZ1, roof - 0.05]];
  else if (kind === "trailer") pts = [[tail, roof - 0.1], [tail + 0.12, roof], [nose - 0.66, roof], [nose - 0.12, 1.75], [nose, 1.5]];
  else pts = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((q) => { const t = silver ? 0.5 - 0.5 * Math.cos((q / 10) * Math.PI) : q / 10; return [mixN(tail, nose, t), roof - 0.05 - Math.pow(Math.abs(t * 2 - 1), silver ? 4.2 : 3.2) * (silver ? 1.05 : 1.25)]; });
  if (retro) { belt = 1.36; winTop = 1.98; } else if (hivan) { belt = 1.32; winTop = 1.94; } else if (bus) { belt = 1.62; winTop = 2.24; } else if (expo) { belt = 1.86; winTop = 2.36; } else if (carrier) { belt = 1.44; winTop = 2.0; } else if (silver) { belt = 1.30; winTop = 1.92; }
  const top = outline(pts), bot = archBottom(expo ? 0.96 : bus ? 0.52 : camper ? 0.44 : 0.42, arches);
  // windows of the door side (first) and the far side
  let doorZ = bus ? [bz - 1.10, bz - 0.40] : hivan ? [u(0.38), u(0.38) + 1.06] : camper ? [u(0.50), u(0.50) + 0.68] : [u(0.66), u(0.66) + 0.68];
  let winD, winO = [];
  if (bus) { for (let z = tail + 0.34; z + 0.66 < bz - 0.3; z += 0.80) winO.push([z, z + 0.66]); winD = winO.filter((q) => q[1] < doorZ[0] - 0.06); }
  else if (hivan) { winD = [[u(0.10), u(0.30)], [nose - 1.94, nose - 1.52]]; winO = [[u(0.14), u(0.30)], [u(0.44), u(0.62)], [nose - 1.94, nose - 1.52]]; }
  else if (expo) { winD = [[u(0.08), u(0.24)], [u(0.76), u(0.93)]]; winO = [[u(0.12), u(0.30)], [u(0.60), u(0.80)]]; }
  else if (retro) { winD = [[u(0.17), u(0.29)], [u(0.36), u(0.55)]]; winO = [[u(0.17), u(0.31)], [u(0.42), u(0.60)], [u(0.70), u(0.83)]]; }
  else if (silver) { winD = [[u(0.16), u(0.30)], [u(0.38), u(0.56)]]; winO = [[u(0.18), u(0.34)], [u(0.44), u(0.56)], [u(0.66), u(0.80)]]; }
  else {
    winD = kind === "classA" ? [[u(0.10), u(0.24)], [u(0.33), u(0.46)], [u(0.63), u(0.78)], [u(0.86), nose - 0.30]]
      : camper ? [[u(0.10), u(0.24)], [u(0.31), u(0.45)], [u(0.70), u(0.88)]]
        : [[u(0.09), u(0.24)], [u(0.33), u(0.52)], [u(0.80), u(0.92)]];
    winO = kind === "classA" ? [[u(0.14), u(0.30)], [u(0.42), u(0.60)], [u(0.70), u(0.80)], [u(0.88), nose - 0.30]] : [[u(0.12), u(0.30)], [u(0.44), u(0.62)], [u(0.76), u(0.88)]];
  }
  if (opt.tv !== undefined && !bus) { // a television stands where the door would open: the door goes to a free piece of wall, a window takes its place
    const was = doorZ, g = was[1] - was[0], ok = (z) => z > tail + 0.35 && z + g < bodyZ1 - 0.5 && (z + g * 1.5 + 0.1 < opt.tv - 0.5 || z - 0.12 > opt.tv + 0.5) && !arches.some((a) => z < a.z + a.r + 0.06 && z + g > a.z - a.r - 0.06);
    let best = null;
    for (let z = tail + 0.35; z < bodyZ1 && !ok(was[0]); z += 0.05) if (ok(z) && (best === null || Math.abs(z - was[0]) < Math.abs(best - was[0]))) best = z;
    if (best !== null) {
      const meets = (q, a, b) => q[1] > a && q[0] < b;
      doorZ = [best, best + g]; winD = winD.filter((q) => !meets(q, best - 0.08, best + g + 0.08));
      if (!hivan && !meets(was, best - 0.1, best + g + 0.1) && !winD.some((q) => meets(q, was[0] - 0.08, was[1] + 0.08))) winD.push(was);
      winD.sort((a, b) => a[0] - b[0]);
    }
  }
  const cuts = [0, 0.26, 0.5, 0.75, 1.001].map((t) => tail + (bodyZ1 - tail) * t);
  const marks = [...cuts.slice(1, 4), ...pts.map((q) => q[0]), ...winD.flat(), ...winO.flat(), ...doorZ];
  const zs = bodyStations(tail, boxed ? bodyZ1 : nose, lod ? [...pts.map((q) => q[0]), ...winD.flat(), ...winO.flat()] : marks, lod ? [] : arches, lod ? 9 : 0.62);
  const hwBase = W / 2 - 0.06;
  const hw = (y, z) => {
    if (bus) return z > bz ? hwBase - 0.26 * clamp01((z - bz) / 0.06) - 0.10 * clamp01((z - bz) / 1.2) : hwBase - (y > 2.45 ? (y - 2.45) * 0.24 : 0);
    if (hivan) { const e = clamp01((z - (nose - 1.45)) / 1.45); return hwBase - 0.06 - 0.24 * e * e - (y > 1.95 ? (y - 1.95) * 0.16 : 0); }
    if (silver) { const e = clamp01((Math.abs(z - mid) / (len / 2) - 0.74) / 0.26); return hwBase - 0.46 * (1 - Math.sqrt(Math.max(0, 1 - e * e))) - (y > 1.95 ? (y - 1.95) * (y - 1.95) * 0.5 : 0); }
    if (carrier) return y < 1.13 ? hwBase - 0.16 : hwBase;
    return hwBase;
  };
  const panel = (s, z) => { let q = 0; while (q < 3 && z > cuts[q + 1]) q++; return (s === door ? "door" : "far") + q; };
  for (const s of [door, -door]) for (let q = 0; q < 4; q++) {
    k.part((s === door ? "door" : "far") + q, [s * hwBase, 1.75, (cuts[q] + cuts[q + 1]) / 2], [(cuts[q + 1] - cuts[q]) / 2, 1.15, 0.05], { off: 0.45 + 0.1 * (q % 2), panel: true, n: [s, 0, 0] });
  }
  // stripes: [skirt, lower, stripe, window band, upper]
  const stripe = retro ? [0.95, 1.16] : bus ? [1.34, 1.42] : expo ? [1.30, 1.42] : carrier ? [1.12, 1.15] : [0.98, 1.10];
  const rows = lod ? [0, 0.62, stripe[0], stripe[1], belt, winTop, 9] : [0, 0.62, stripe[0], stripe[1], belt, winTop, (z) => Math.max(winTop, top(z) - 0.34), 9];
  const swoosh = kind === "classA";
  const SILL = (r) => r === 4;
  const base = () => k.paint(0xffffff, 0.42, 0, { tint: 3 }), first = () => k.paint(0xffffff, expo ? 0.62 : 0.38, 0, { tint: 1 }), second = () => k.paint(0xffffff, 0.42, 0, { tint: 2 }), metal = () => k.paint(0xd3d8dc, 0.24, 0.86);
  const side = (s, z, r) => {
    k.use(lod ? "body" : panel(s, z));
    const onDoor = s === door && z > doorZ[0] && z < doorZ[1];
    const win = (s === door ? winD : winO).some((q) => z > q[0] && z < q[1]);
    if (SILL(r) && win && top(z) > winTop + 0.1) { glassOf(k); return true; }
    if (k.fine && onDoor && opt.open && r > 0 && r < 5) return false; // the open door shows the room behind
    if (onDoor && !k.fine && r > (carrier ? 1 : 0) && !hivan) { if (bus || silver) k.paint(0x9aa3a9, 0.35, 0.6); else k.paint(0xe7e4db, 0.45); if (SILL(r) && !lod) glassOf(k); return true; }
    if (bus) { if (r === 0) k.paint(0x1d2023, 0.7); else if (z < bz && r === 2) k.paint(0x1b1e21, 0.6); else if (z < bz && r === 4) k.paint(0x23272b, 0.55); else first(); return true; }
    if (silver) { if (r === 2) first(); else metal(); return true; }
    if (hivan) { if (r === 0) k.paint(0x23272b, 0.75); else if (r === 2 && opt.trim) second(); else first(); return true; }
    if (expo) { if (r === 2) second(); else first(); return true; }
    if (carrier) { if (r < 2) first(); else if (r === 6 || (r === 3 && z < u(0.4))) second(); else base(); return true; }
    if (r === 0) { k.paint(retro ? 0xffffff : 0xb9bcbd, 0.5, 0.05, { tint: retro ? 1 : 0 }); return true; }
    if (r === 2) { if (retro) k.paint(0xd9dde0, 0.35, 0.55); else first(); return true; }
    if (r === 1) { if (retro || (swoosh && z < u(0.45))) first(); else if (kind === "alcove" && z < u(0.30)) second(); else base(); return true; }
    if (r === 3 && ((swoosh && z <= u(0.3)) || (kind === "alcove" && z < u(0.16)))) { second(); return true; }
    if (kind === "trailer" && r === 6) { second(); return true; }
    base();
    return true;
  };
  const rim = (z, y, slope, j) => {
    k.use("body");
    if (slope === 0 && z === 0) { k.paint(0x1b1e21, 0.9); return true; }
    const front = slope < -0.9, inner = j === undefined || (j > 0 && j < 5);
    if (kind === "classA" && front && y > 1.30 && y < roof - 0.1) { glassOf(k); return true; }
    if (bus) { if (front && inner && z < bz + 0.02 && z > bz - 0.2 && y > 1.6 && y < roof - 0.04) glassOf(k); else if (z > bz - 0.3 || Math.abs(slope) > 2) first(); else k.paint(0xe9e6dd, 0.5); return true; }
    if (hivan) { if (front && inner && y > 1.46 && y < roof - 0.1) glassOf(k); else first(); return true; }
    if (silver) { if (inner && Math.abs(slope) > 0.75 && y > 1.52) glassOf(k); else metal(); return true; }
    if (retro && inner && Math.abs(slope) > 0.72 && y > 1.46) { glassOf(k); return true; }
    if (expo) { first(); return true; }
    if (kind === "trailer" && front && y > 1.5 && !k.fine) { glassOf(k); return true; }
    if (Math.abs(slope) > 2 && y < 1.12) { if (retro || camper) first(); else k.paint(0xb9bcbd, 0.5); return true; }
    base();
    return true;
  };
  k.shell({ zs, top, bot, hw, rows, side, rim, ch: retro ? 0.10 : silver ? 0.2 : bus ? 0.16 : boxed ? 0.05 : 0.12 });
  // a driver's cab of its own in front of the box, and the bunk that reaches out over it
  const cabHw = W / 2 - (kind === "alcove" ? 0.18 : expo ? 0.12 : 0.22);
  if (boxed) {
    k.use("body");
    const a = bodyZ1 - 0.03, cp = kind === "alcove" ? [[a, 1.96], [a + 0.42, 1.96], [a + 1.14, 1.30], [nose - 0.12, 1.10], [nose, 0.86]]
      : expo ? [[a, 2.40], [a + 0.05, 2.46], [nose - 0.34, 2.46], [nose - 0.17, 2.30], [nose - 0.05, 1.52], [nose, 1.36]]
        : [[a, 1.76], [a + 0.05, 1.80], [a + 1.02, 1.80], [a + 1.58, 1.26], [nose - 0.14, 1.14], [nose, 0.92]];
    const edge = outline(cp), ct = k.fine && !expo ? (z) => (edge(z - 0.14) + edge(z - 0.07) * 2 + edge(z) * 3 + edge(z + 0.07) * 2 + edge(z + 0.14)) / 9 : edge, wy = expo ? [1.52, 2.20] : [1.28, 1.72], wz = kind === "alcove" ? [[a + 0.16, a + 0.74]] : expo ? [[a + 0.42, nose - 0.30]] : [[a + 0.10, a + 0.54], [a + 0.62, a + 1.22]];
    k.shell({
      zs: bodyStations(a, nose, [...cp.map((q) => q[0]), ...wz.flat()], lod ? [] : arches.slice(0, 1), lod ? 9 : k.fine ? 0.14 : 0.5), top: ct, bot: archBottom(expo ? 0.72 : 0.40, arches.slice(0, 1)), rows: [0, expo ? 0.98 : 0.62, wy[0], wy[1], 9],
      hw: (y, z) => cabHw - 0.12 * clamp01((z - nose + 0.7) / 0.7) ** 2 - (y > wy[0] ? (y - wy[0]) * 0.16 : 0),
      side: (s, z, r) => { if (r === 2 && wz.some((q) => z > q[0] && z < q[1]) && ct(z) > wy[0] + 0.22) glassOf(k); else if (r === 0) k.paint(0x23272b, 0.7); else if (kind === "alcove") base(); else first(); return true; },
      rim: (z, y, sl, j) => { if (sl < -0.8 && j > 0 && j < 5 && y > wy[0] - 0.02 && y < ct(a + 0.1) - 0.03) glassOf(k); else if (kind === "alcove") base(); else first(); return true; }, ch: 0.10, under: false,
    });
    if (k.fine) k.fine.cab = { top: ct, a, wy, wz, hw: (y, z) => cabHw - 0.12 * clamp01((z - nose + 0.7) / 0.7) ** 2 - (y > wy[0] ? (y - wy[0]) * 0.16 : 0) };
    if (!expo) {
      const y0 = kind === "alcove" ? 1.98 : 1.84, z1 = nose - (kind === "alcove" ? 0.34 : 1.04);
      k.hull([[bodyZ1 - 0.03, y0], [bodyZ1 - 0.03, roof], [z1 - 0.42, roof], [z1 - 0.10, roof - 0.20], [z1, y0 + 0.24], [z1 - 0.10, y0]], hwBase, { ch: 0.05, colAt: base });
      if (!lod) for (const s of [-1, 1]) { glassOf(k).box(s * hwBase, (y0 + roof) / 2 + 0.03, (bodyZ1 + z1) / 2 - 0.05, 0.02, 0.32, 0.52); second().box(s * (hwBase + 0.002), y0 + 0.14, (bodyZ1 + z1) / 2, 0.008, 0.07, (z1 - bodyZ1) * 0.82); }
    } else if (!lod) { // roof rack with spare wheels over the cab
      const y = 2.50; steelOf(k); for (const s of [-1, 1]) k.rod([s * 0.86, y + 0.08, a + 0.2], [s * 0.86, y + 0.08, nose - 0.42], 0.02, 0.02, 5); for (const z of [a + 0.24, a + 0.62, nose - 0.46]) k.rod([-0.86, y + 0.08, z], [0.86, y + 0.08, z], 0.018, 0.018, 5);
      k.paint(0x131416, 0.92).rod([-0.36, y + 0.10, a + 0.58], [-0.36, y + 0.34, a + 0.58], 0.42, 0.42, 14); k.paint(0x5a6066, 0.5, 0.5).rod([-0.36, y + 0.335, a + 0.58], [-0.36, y + 0.352, a + 0.58], 0.23, 0.23, 10); k.paint(0x7a5a34, 0.9).box(0.46, y + 0.24, a + 0.56, 0.62, 0.28, 0.5);
    }
  }
  k.use("body");
  // chassis, wheels, hitch
  darkOf(k);
  if (lod) {
    for (const a of arches) for (const s of [-1, 1]) k.box(s * (W / 2 - 0.2), a.y, a.z, 0.24, a.y * 1.9, a.y * 1.9);
    if (opt.deck) {
      const y = opt.deck - 0.02, z0 = opt.dz0, z1 = opt.dz1, xs = W / 2 - 0.22, zm = (z0 + z1) / 2;
      woodOf(k).box(0, y - 0.02, zm, W - 0.36, 0.06, z1 - z0); steelOf(k);
      for (const s of [-1, 1]) { for (const yy of [0.5, 0.98]) k.box(s * xs, y + yy, zm, 0.045, 0.045, z1 - z0); for (const z of [z0 + 0.04, z1 - 0.04]) k.box(s * xs, y + 0.49, z, 0.045, 0.98, 0.045); }
      for (const z of [z0 + 0.04, z1 - 0.04]) k.box(0, y + 0.98, z, xs * 2, 0.045, 0.045);
    }
    return;
  }
  if (k.fine) k.fine.coach = { kind, L, W, H: h, door, nose, tail, len, mid, roof, floor, belt, winTop, hw, hwBase, top, u, panel, arches, doorZ, bodyZ1, bz, cabHw, camper, boxed, bus, hivan, silver, expo, retro, carrier, opt, base, first, second, steelOf, glassOf };
  k.box(0, 0.42, mid, W * 0.5, 0.16, len * 0.94);
  if (expo) k.box(0, 0.80, mid, W * 0.42, 0.34, len * 0.94);
  for (const a of arches) {
    const front = boxed && a.z > bodyZ1, sk = front ? cabHw : hw(0.7, a.z);
    k.paint(0x0c0d0e, 0.95).box(0, a.y + (a.r - 0.13) / 2, a.z, sk * 2 - 0.16, a.r + 0.21, a.r * 1.98);
    if (!expo || front) for (const s of [-1, 1]) for (let q = 0; q < 8; q++) { // liner from the well out to the skin, or the cabin floor shows
      const P = (e, x) => { const t = (e / 8) * Math.PI; return [s * x, a.y + Math.sin(t) * (a.r - 0.004), a.z - Math.cos(t) * (a.r - 0.004)]; }, xi = sk - 0.10, xo = sk - 0.002;
      s > 0 ? k.quad(P(q, xi), P(q, xo), P(q + 1, xo), P(q + 1, xi)) : k.quad(P(q, xo), P(q, xi), P(q + 1, xi), P(q + 1, xo));
    }
    for (const s of [-1, 1]) k.wheel(s * (sk - 0.15), a.y, a.z, expo ? 0.30 : 0.23, s, { dual: camper && a.z < 0 && !hivan && !carrier, n: 12, rim: retro ? 0xe9e6dd : expo ? 0x3a3f45 : bus ? 0xd8d4c6 : 0xa9afb4 });
  }
  if (!camper) {
    k.paint(0x24282c, 0.6, 0.4);
    for (const s of [-1, 1]) k.rod([s * 0.62, 0.46, nose - 0.1], [0, 0.46, L / 2 - 0.12], 0.045, 0.045, 5);
    k.rod([0, 0.5, L / 2 - 0.16], [0, -0.3, L / 2 - 0.16], 0.035, 0.035, 6);
    if (k.fine) k.fine.front(k);
    if (!k.fine) { k.paint(0xdfe3e6, 0.4, 0.1); k.can(-0.16, 0.5, nose + 0.22, 0.13, 0.42, 9, 0.11); k.can(0.16, 0.5, nose + 0.22, 0.13, 0.42, 9, 0.11); }
    for (const z of [tail + 0.4, nose - 0.5]) for (const s of [-1, 1]) { steelOf(k); k.rod([s * (W / 2 - 0.3), 0.45, z], [s * (W / 2 - 0.3), -0.3, z], 0.025, 0.025, 5); }
  } else {
    // half width of whatever carries the lamps, their height, and where the mirrors hang
    const fw = bus ? hwBase - 0.36 : hivan ? hwBase - 0.30 : boxed ? cabHw - 0.12 : W / 2, ly = bus ? 0.96 : expo ? 0.98 : hivan || boxed ? 0.80 : 0.84, low = hivan || (boxed && !expo);
    const mz = bus ? bz - 0.06 : hivan ? nose - 1.12 : kind === "alcove" ? bodyZ1 + 1.02 : expo ? nose - 0.24 : carrier ? bodyZ1 + 1.42 : nose - 0.32, my = bus ? 2.02 : hivan ? 1.46 : expo ? 2.05 : boxed ? 1.36 : 1.95, mw = bus ? hwBase : hivan ? hw(my, mz) : boxed ? cabHw - 0.04 : W / 2 - 0.12;
    k.paint(0x2a2e32, 0.5, 0.2).box(0, expo ? 0.66 : 0.56, nose + 0.01, fw * 1.86, 0.24, 0.14);
    if (kind === "classA") k.paint(0x1b1e21, 0.5).box(0, 0.98, nose + 0.005, 1.1, 0.2, 0.03);
    if (bus) { k.paint(0x15181b, 0.5, 0.3).box(0, 0.94, nose + 0.002, 0.86, 0.34, 0.03); steelOf(k); for (let q = 0; q < 4; q++) k.box(0, 0.83 + q * 0.075, nose + 0.018, 0.82, 0.018, 0.012); k.paint(0xffa22a, 0.4, 0, { kind: K_NIGHT, glow: 0.9 }); for (const x of [-0.62, -0.42, 0.42, 0.62]) k.box(x, roof - 0.07, bz - 0.20, 0.09, 0.06, 0.05); }
    if (hivan || boxed) k.paint(0x15181b, 0.55, 0.2).box(0, ly + 0.02, nose + 0.002, fw * 0.96, 0.17, 0.03);
    k.paint(0xdde4e8, 0.15, 0.1);
    if (k.fine) { k.fine.front(k); k.use("body"); k.fine.headlamps(k, fw, ly); } else for (const s of [-1, 1]) if (bus) k.rod([s * (fw - 0.12), ly, nose - 0.08], [s * (fw - 0.12), ly, nose + 0.03], 0.10, 0.10, 10); else k.box(s * (boxed || hivan ? fw - 0.17 : W / 2 - 0.42), ly, nose + 0.005, 0.30, 0.16, 0.06);
    k.paint(0x1b1e21, 0.5);
    for (const s of [-1, 1]) { k.rod([s * mw, my, mz], [s * (mw + 0.20), my - 0.04, mz + 0.16], 0.018, 0.018, 4); k.box(s * (mw + 0.21), my - (low ? 0.02 : 0.20), mz + 0.18, 0.06, low ? 0.24 : 0.36, low ? 0.14 : 0.2); }
    if (kind === "classA" && !k.fine) for (const s of [-0.5, 0.5]) k.rod([s * 0.3, 1.36, nose - 0.02], [s * 1.5, 1.44, nose - 0.02], 0.012, 0.012, 4); // wipers
  }
  // tail: lamps, window, ladder or spare wheel, plate, sometimes bicycles on a rack
  const tw = hw(1.0, tail);
  if (k.fine) k.fine.tail(k, tw); else for (const s of [-1, 1]) k.paint(0x8d1210, 0.3).box(s * (tw - 0.20), expo ? 1.16 : 0.98, tail - 0.012, silver ? 0.14 : 0.22, silver ? 0.14 : 0.3, 0.04);
  if (expo && !k.fine) { k.paint(0x131416, 0.92).rod([0.42, 1.62, tail + 0.02], [0.42, 1.62, tail - 0.20], 0.48, 0.48, 14); k.paint(0x3a3f45, 0.5, 0.4).rod([0.42, 1.62, tail - 0.19], [0.42, 1.62, tail - 0.215], 0.27, 0.27, 10); }
  else if (bus) { glassOf(k); for (const s of [-1, 1]) k.box(s * 0.56, 1.95, tail - 0.008, 0.72, 0.52, 0.03); } else if (!silver && !retro) { if (k.fine) k.fine.window(k, [0.62, 1.50, tail - 0.012], [-0.62, 1.50, tail - 0.012], [-0.62, 2.06, tail - 0.012], [0.62, 2.06, tail - 0.012], 1); else glassOf(k).box(0, 1.78, tail - 0.008, 1.2, 0.5, 0.03); }
  if (k.fine) k.fine.stern(k, tw); else k.paint(0x9aa0a6, 0.4, 0.5).box(0, 0.62, tail - 0.05, Math.min(W * 0.86, tw * 1.9), 0.16, 0.12);
  k.paint(0xffffff, 0.6); k.quad([0.55, 0.78, tail - 0.03], [0.15, 0.78, tail - 0.03], [0.15, 0.90, tail - 0.03], [0.55, 0.90, tail - 0.03], "plate0");
  k.part("ladder", [-0.78, 1.8, tail - 0.1], [0.2, 1.1, 0.05], { off: 0.7 }); steelOf(k);
  if (!silver && !hivan && !retro) {
    const lt = top(tail) - 0.02;
    for (const s of [-0.18, 0.18]) k.rod([-0.78 + s, 0.9, tail - 0.10], [-0.78 + s, lt + 0.14, tail - 0.10], 0.016, 0.016, 5);
    for (let y = 1.05; y < lt; y += 0.32) k.rod([-0.96, y, tail - 0.10], [-0.60, y, tail - 0.10], 0.012, 0.012, 4, { caps: false });
  } else k.rod([-0.5, 1.16, tail - 0.02], [0.5, 1.16, tail - 0.02], 0.016, 0.016, 4);
  // roof furniture
  k.part("ac", [0, roof + 0.13, u(0.28)], [0.4, 0.14, 0.5], { off: 0.62 });
  if (retro) k.paint(0xe3e6e8, 0.55).box(0, roof + 0.09, u(0.42), 0.62, 0.2, 0.7, { tx: 0.8, tz: 0.8 }); else if (opt.load === "ac" || opt.deck) k.paint(0xe3e6e8, 0.55).box(0, roof + 0.13, u(0.28), 0.74, 0.26, 0.98, { tx: 0.84, tz: 0.86 });
  k.use("body");
  if (!silver) k.paint(0xd7dadc, 0.6).box(0.55, roof + 0.05, u(0.52), 0.42, 0.10, 0.42, { tx: 0.9, tz: 0.9 });
  steelOf(k).rod([-0.7, roof - 0.04, u(0.66)], [-0.7, roof + 0.34, u(0.66)], 0.012, 0.012, 4); k.box(-0.7, roof + 0.34, u(0.66), 0.05, 0.03, 0.62);
  if (!opt.deck && !retro && opt.load !== "ac") {
    const y = roof + 0.02, z0 = u(0.10), z1 = u(0.62), zm = (z0 + z1) / 2;
    k.part("load", [0, roof + 0.18, zm], [0.7, 0.18, (z1 - z0) / 2], { off: 0.4 });
    if (opt.load === "solar") for (let q = 0; q < 3; q++) { const z = mixN(z0, z1, (q + 0.5) / 3); k.paint(0x9aa1a7, 0.4, 0.5).box(0, y + 0.03, z, 1.34, 0.03, 0.96); k.paint(0x141d33, 0.12, 0.3).box(0, y + 0.047, z, 1.27, 0.012, 0.89); }
    else if (hivan && opt.load === "hatch") { // pop-up roof: hinged in front, canvas all round
      const a = u(0.06), b = u(0.66), hi = Math.min(h - 0.05, roof + 0.36), x = 0.90;
      second(); k._surf[3] = K_CLOTH;
      for (const s of [-1, 1]) { const A = [s * x, y, a], B = [s * x, y, b], C = [s * x, hi, a]; s > 0 ? k.tri(A, C, B) : k.tri(A, B, C); }
      k.quad([x, y, a], [-x, y, a], [-x, hi, a], [x, hi, a]); first().box(0, (y + hi) / 2 + 0.03, (a + b) / 2, x * 2 + 0.08, 0.05, b - a + 0.06, { rx: Math.atan2(hi - y, b - a) });
    } else if (opt.load === "hatch") { k.paint(0xe3e6e8, 0.45).box(0, y + 0.07, u(0.40), 0.7, 0.12, 0.7, { tx: 0.88, tz: 0.88 }); k.dome(0.1, y, u(0.62), 0.34, { sy: 0.8, n: 10, m: 3, t1: Math.PI / 2 }); }
    else {
      k.paint(0x2a2e32, 0.5, 0.4); for (const t of [0.2, 0.8]) k.box(0, y + 0.05, mixN(z0, z1, t), W * 0.72, 0.03, 0.05);
      if (opt.load === "kayaks") for (const [x, c] of [[-0.42, 0xd9581f], [0.32, 0x2a7f9a]]) { k.paint(c, 0.4).dome(x, y + 0.17, zm, 1, { sx: 0.30, sy: 0.13, sz: Math.min(3.4, z1 - z0 + 0.6) / 2, n: 8, m: 6 }); darkOf(k).dome(x, y + 0.285, zm + 0.1, 1, { sx: 0.17, sy: 0.03, sz: 0.36, n: 8, m: 3 }); }
      else if (opt.load === "box") { k.paint(0x2a2e33, 0.35).box(-0.2, y + 0.22, zm, 0.86, 0.30, 2.0, { tx: 0.86, tz: 0.82 }); k.paint(0x7a5a34, 0.9).box(0.56, y + 0.16, zm, 0.44, 0.2, 0.9); }
      else for (const [x, c, r] of [[-0.34, 0xe9e2c8, 0.05], [-0.28, 0x58b0a8, 0.13], [0.40, 0xe0a13a, 0.05]]) k.paint(c, 0.3).dome(x, y + r + 0.05, zm, 1, { sx: 0.27, sy: 0.035, sz: 1.25, n: 8, m: 6 });
    }
  }
  if (opt.bikes && !expo && !silver) {
    k.part("bikes", [0, 1.35, tail - 0.16], [0.85, 0.5, 0.12], { off: 0.35 }); steelOf(k).box(0, 0.92, tail - 0.12, 1.3, 0.05, 0.18);
    bicycle(k, 0.06, 0.95, tail - 0.09, 0x2f6b46); bicycle(k, -0.06, 0.95, tail - 0.19, 0xb4281f);
  }
  k.use("body");
  // door: frame, handle, lamp, folding steps
  const dm = (doorZ[0] + doorZ[1]) / 2, fx = door * (hw(1.4, dm) + 0.015), dy0 = expo ? 1.02 : carrier ? 1.14 : 0.58, high = expo || carrier, dy1 = Math.min(expo ? 2.5 : bus ? 2.36 : 2.14, roof - 0.12);
  k.use(panel(door, dm));
  if (k.fine) k.fine.door(k, dm, dy0, dy1, fx); else {
  k.paint(hivan ? 0x15181b : 0x8b9197, 0.45, hivan ? 0 : 0.5);
  for (const z of doorZ) k.box(fx, (dy0 + dy1) / 2, z, 0.03, dy1 - dy0, hivan ? 0.014 : 0.03);
  k.box(fx, dy1, dm, 0.03, hivan ? 0.014 : 0.03, doorZ[1] - doorZ[0] + 0.02); k.paint(0x202428, 0.5); k.box(fx + door * 0.02, dy0 + 0.62, doorZ[0] + 0.1, 0.05, 0.12, 0.04);
  if (hivan) { k.paint(0x15181b, 0.5); k.box(fx, 1.18, u(0.18), 0.02, 0.03, u(0.38) - u(0.02)); glassOf(k).box(fx - door * 0.004, 1.63, dm + 0.05, 0.03, 0.56, 0.72); }
  }
  k.paint(0xffe2ae, 0.4, 0, { kind: K_NIGHT, glow: 1.1 }).box(fx + door * 0.02, dy1 + 0.10, dm, 0.05, 0.08, 0.22);
  // what makes a white box a motorhome: lockers, vents, filler flap, marker lamps
  if (!retro && !silver && !hivan) {
    const y0 = expo ? 0.99 : 0.55, y1 = expo ? 1.28 : 0.90, inset = carrier ? 0.16 : 0;
    const free = (z0, z1) => (expo || arches.every((a) => z1 < a.z - a.r - 0.05 || z0 > a.z + a.r + 0.05)) && z0 > tail + 0.12 && z1 < (bus ? bz : bodyZ1) - 0.2;
    for (const s of [door, -door]) {
      const x = s * (hwBase + 0.004 - inset);
      for (let z0 = tail + 0.16; z0 < bodyZ1 - 0.9; z0 += 0.12) {
        const z1 = z0 + 0.86;
        if (!free(z0, z1) || (s === door && z1 > doorZ[0] - 0.08 && z0 < doorZ[1] + 0.08)) continue;
        if (k.fine) { k.use(panel(s, (z0 + z1) / 2)); k.fine.locker(k, s, x, y0, y1, z0, z1); z0 = z1 + 0.02; continue; }
        k.use(panel(s, (z0 + z1) / 2)).small(); k.paint(0x5d6468, 0.6);
        for (const y of [y0, y1]) k.box(x, y, (z0 + z1) / 2, 0.008, 0.012, z1 - z0);
        for (const z of [z0, z1]) k.box(x, (y0 + y1) / 2, z, 0.008, y1 - y0, 0.012);
        k.paint(0x2a2e32, 0.5).box(x, y1 - 0.06, (z0 + z1) / 2, 0.014, 0.03, 0.10);
        z0 = z1 + 0.02;
      }
      k.paint(0xff9a2a, 0.4, 0, { kind: K_NIGHT, glow: 0.9 }); for (const t of [0.04, 0.36, 0.68, 0.96]) { const z = mixN(tail, bus ? bz - 0.4 : bodyZ1, t); if (top(z) > 2.3) { const y = Math.min(top(z) - 0.2, roof - 0.2); k.use(panel(s, z)).box(s * (hw(y, z) + 0.004), y, z, 0.02, 0.035, 0.09); } }
    }
    if (!bus && !expo) {
      const vz = u(0.36), vx = -door * (hwBase + 0.006 - inset); k.use(panel(-door, vz));
      if (k.fine) k.fine.fridge(k, -door, vx, vz); else k.paint(0xc4c8ca, 0.6).box(vx, 0.94, vz, 0.012, 0.26, 0.56); if (!k.fine) { k.paint(0x2a2e32, 0.8); for (let q = 0; q < 4; q++) k.box(vx, 0.85 + q * 0.06, vz, 0.022, 0.022, 0.48); }
    }
    k.small(false);
  }
  if (silver) { // riveted seams round the shell
    k.small(); k.paint(0x9aa1a6, 0.35, 0.8);
    for (const s of [-1, 1]) for (const y of [0.70, 1.22, 2.0]) for (let q = -4; q < 4; q++) { const z = mid + (q + 0.5) * len * 0.09; k.use(panel(s, z)).box(s * (hw(y, z) + 0.003), y, z, 0.008, 0.02, len * 0.09); }
    k.small(false);
  }
  // window frames, curtains and blinds make the glass read as a home
  const blind = [0xc9b993, 0xb7584a, 0x7f97a6, 0x8a9a6a][(opt.name | 0) % 4];
  for (const [s, W0] of [[door, winD], [-door, winO]]) for (const q of W0) {
    if (top((q[0] + q[1]) / 2) < winTop + 0.1 || (k.fine && hivan && q[1] > nose - 2)) { // only as far as the roof leaves room for it
      const g = k.fine ? zs.slice(1).map((z, i) => [zs[i], z]).filter(([a, b]) => a > q[0] - 0.01 && b < q[1] + 0.01 && top((a + b) / 2) > winTop + 0.1).flat() : [];
      if (g.length) { const P = (y, z) => [s * (hw(y, z) + 0.004), y, z]; k.use(panel(s, g[0])); k.fine.seam(k, [P(belt, g[0]), P(belt, g.at(-1)), P(winTop, g.at(-1)), P(winTop, g[0])]); }
      continue;
    }
    const zc = (q[0] + q[1]) / 2, zw = q[1] - q[0], x = s * (hw((belt + winTop) / 2, zc) + 0.01);
    k.use(panel(s, zc));
    if (k.fine && !(bus && zc > u(0.8)) && !(hivan && zc > nose - 2)) { const P = (y, z) => [s * (hw(y, z) + 0.004), y, z], a = q[s > 0 ? 1 : 0], b = q[s > 0 ? 0 : 1], e = 0.03 * s; k.fine.window(k, P(belt - 0.03, a + e), P(belt - 0.03, b - e), P(winTop + 0.03, b - e), P(winTop + 0.03, a + e), Math.floor(zc * 7 + (opt.name | 0) * 3 + s)); continue; }
    k.paint(0x3a3f44, 0.5, 0.2);
    k.box(x, belt, zc, 0.025, 0.035, zw + 0.03); k.box(x, winTop, zc, 0.025, 0.035, zw + 0.03);
    k.box(x, (belt + winTop) / 2, q[0], 0.025, winTop - belt, 0.035); k.box(x, (belt + winTop) / 2, q[1], 0.025, winTop - belt, 0.035);
    if (bus) k.box(x, belt + (winTop - belt) * 0.55, zc, 0.02, 0.022, zw);
    if ((bus && zc > u(0.55)) || (hivan && zc > nose - 2)) continue;
    k.paint(blind, 0.9, 0, { kind: K_NIGHT, glow: 0.16 });
    const cw = Math.min(0.22, zw * 0.22);
    for (const e of [q[0] + cw * 0.6, q[1] - cw * 0.6]) k.box(x - s * 0.012, (belt + winTop) / 2, e, 0.012, winTop - belt - 0.05, cw);
  }
  k.use(panel(door, u(0.18))); k.paint(0xffffff, 0.5);
  if (!hivan && !silver) { const y1 = roof - (bus ? 0.30 : 0.11), y0 = y1 - 0.24, z0 = u(0.2) - door * 0.55, z1 = u(0.2) + door * 0.55, x = door * (hw(y0, u(0.2)) + 0.012); if (y0 > winTop + 0.03 && top(u(0.2)) > y1 + 0.05) k.quad([x, y0, z1], [x, y0, z0], [x, y1, z0], [x, y1, z1], "name" + (opt.name | 0)); }
  k.part("steps", [door * (W / 2 + 0.26), 0.2, dm], [0.3, 0.22, 0.34], { off: 0.5 });
  k.paint(0x3a3f44, 0.7, 0.3);
  k.box(door * (W / 2 + 0.12), 0.42, dm, 0.30, 0.035, 0.62); k.box(door * (W / 2 + 0.36), 0.20, dm, 0.30, 0.035, 0.62); if (high) k.box(door * (W / 2 - 0.04), 0.70, dm, 0.24, 0.035, 0.62);
  for (const z of [-0.3, 0.3]) k.rod([door * (W / 2 - (high ? 0.10 : 0.02)), high ? 0.92 : 0.52, dm + z], [door * (W / 2 + 0.52), 0.02, dm + z], 0.018, 0.018, 4);
  // what a torn side shows: floor, bunk, galley, dinette, wardrobe, back wall
  k.use("body");
  const iw = W - (silver ? 0.6 : hivan ? 0.46 : carrier ? 0.66 : 0.34), wall = roof - floor - 0.16, wy = floor + wall / 2, in1 = bus ? bz - 0.2 : hivan ? nose - 1.7 : silver ? u(0.93) : bodyZ1, in0 = silver ? u(0.07) : tail, seat = [0x5d6f86, 0x8a4a3a, 0x5a7a58, 0x9a7a4a][(opt.name | 0) % 4];
  if (k.fine) { k.fine.room(k, iw, wall, wy, in0, in1); k.fine.extras(k, dm); } else {
  k.paint(0x8a6a4a, 0.8).box(0, floor, (in0 + in1) / 2, iw, 0.06, in1 - in0 - 0.2); // kept inside the wheel wells
  k.paint(0xd9d2c0, 0.8).box(0, wy, u(0.27), iw, wall, 0.05);
  k.paint(0xcfc7b4, 0.8).box(0, wy, u(hivan ? 0.70 : 0.77), iw, wall, 0.05);
  k.paint(seat, 0.95).box(0, floor + 0.36, u(0.15), iw - 0.1, 0.34, (in1 - in0) * 0.18); k.paint(0xf0ece2, 0.95).box(-door * 0.6, floor + 0.58, u(0.15), 0.5, 0.12, len * 0.13);
  k.paint(0xa77f55, 0.7).box(-door * (iw / 2 - 0.25), floor + 0.45, u(0.5), 0.5, 0.86, len * 0.20); k.paint(0xdfe2e4, 0.4).box(-door * (iw / 2 - 0.25), floor + 0.90, u(0.5), 0.54, 0.05, len * 0.21);
  if (!silver) k.paint(0xa77f55, 0.7).box(-door * (iw / 2 - 0.19), roof - 0.36, u(0.5), 0.38, 0.40, len * 0.20);
  k.paint(seat, 0.9).box(door * 0.2, floor + 0.28, u(0.34), 1.1, 0.44, 0.5); k.box(door * 0.2, floor + 0.28, u(hivan ? 0.62 : 0.70), 1.1, 0.44, 0.5); k.paint(0xcbb287, 0.6).box(door * 0.2, floor + 0.62, u(0.40), 0.9, 0.05, 0.7);
  k.paint(0xffdca6, 0.6, 0, { kind: K_NIGHT, glow: 0.8 }).box(0, roof - 0.12, u(0.5), 0.3, 0.05, 0.9);
  }
  if (opt.deck) {
    // roof deck: boards, rails, a parasol of its own
    const y = opt.deck, z0 = opt.dz0, z1 = opt.dz1, ry = y - 0.02;
    k.part("deck", [0, y + 0.45, (z0 + z1) / 2], [W / 2 - 0.2, 0.5, (z1 - z0) / 2], { off: 0.55 });
    woodOf(k).box(0, ry - 0.02, (z0 + z1) / 2, W - 0.36, 0.06, z1 - z0);
    k.paint(0x5a5f64, 0.5, 0.4);
    for (const z of [z0 + 0.12, (z0 + z1) / 2, z1 - 0.12]) for (const s of [-1, 1]) k.box(s * (W / 2 - 0.34), (roof + ry) / 2 - 0.03, z, 0.06, Math.max(0.05, ry - roof), 0.06);
    steelOf(k);
    const xs = W / 2 - 0.22, ps = [];
    for (const s of [-1, 1]) for (let q = 0; q <= 3; q++) ps.push([s * xs, mixN(z0 + 0.04, z1 - 0.04, q / 3)]);
    for (const [x, z] of ps) k.rod([x, ry, z], [x, ry + 0.98, z], 0.02, 0.02, 5, { caps: false });
    for (const yy of [0.5, 0.98]) {
      for (const s of [-1, 1]) k.rod([s * xs, ry + yy, z0 + 0.04], [s * xs, ry + yy, z1 - 0.04], 0.018, 0.018, 5, { caps: false });
      for (const z of [z0 + 0.04, z1 - 0.04]) k.rod([-xs, ry + yy, z], [xs, ry + yy, z], 0.018, 0.018, 5, { caps: false });
    }
  }
}

/** Awning: back edge on the coach rail, front bar on two poles that end exactly at the canopy corners. */
function modelAwning(k, w, h, d, variant, opt) {
  const look = opt.look || 0, own = look >= 10, style = look % 10; // own: the coach is too low or too round to carry the rail
  const hx = w / 2, hz = d / 2, yb = own ? 2.36 : 2.52, yf = Math.max(2.02, Math.min(2.2, h - 0.12)), m = opt.far ? 1 : 4;
  k.part("cloth", [0, (yb + yf) / 2, 0], [hx, 0.12, hz], { cloth: true });
  const y = (t) => mixN(yb, yf, t) - (opt.far ? 0 : Math.sin(t * Math.PI) * 0.07);
  for (let q = 0; q < 12; q++) {
    const x0 = mixN(-hx, hx, q / 12), x1 = mixN(-hx, hx, (q + 1) / 12);
    const cream = [q % 2, 0, q > 1 && q < 10, q % 4 === 1, 0][style], hue = style === 3 && q % 4 === 3 ? 2 : 1;
    if (cream) k.paint(0xf0ede3, 0.85, 0, { kind: K_CLOTH }); else k.paint(0xffffff, 0.85, 0, { tint: hue, kind: K_CLOTH });
    for (const under of [false, true]) k.loft(Array.from({ length: m + 1 }, (_, i) => { const t = i / m; return [[x0, y(t), mixN(-hz, hz, t)], [x1, y(t), mixN(-hz, hz, t)]]; }), { flip: !under, loose: (i) => 0.75 * Math.sin((i / m) * Math.PI) });
    // valance with a cut edge
    const drop = 0.17;
    if (style === 1 || style === 4) k.paint(style === 1 ? 0xf0ede3 : 0xffffff, 0.85, 0, { tint: style === 1 ? 0 : 2, kind: K_CLOTH });
    if (style === 2 && !opt.far) { const xm = (x0 + x1) / 2; for (const flip of [false, true]) k.loft([[x0, 0.07], [mixN(x0, xm, 0.45), 0.15], [xm, 0.19], [mixN(xm, x1, 0.55), 0.15], [x1, 0.07]].map(([x, e]) => [[x, yf, hz], [x, yf - e, hz + 0.012]]), { flip, loose: (i, j) => (j ? 0.6 : 0) }); } else k.sheet([x0, yf - drop, hz + 0.012], [x1, yf - drop, hz + 0.012], [x1, yf, hz], [x0, yf, hz], null, [0.6, 0.6, 0, 0]);
  }
  if (opt.far) return;
  k.part("frame", [0, 1.2, hz], [hx, 1.2, 0.1], { off: 0.25, falls: true });
  steelOf(k).rod([-hx, yf, hz], [hx, yf, hz], 0.03, 0.03, 7);
  for (const s of [-1, 1]) {
    k.rod([s * (hx - 0.02), yf, hz], [s * (hx - 0.02), -0.4, hz + 0.02], 0.02, 0.02, 6, { caps: false });
    k.paint(0x2a2e32, 0.7).box(s * (hx - 0.02), 0.012, hz + 0.02, 0.14, 0.03, 0.14); steelOf(k);
  }
  if (own) { // its own back legs instead of the coach rail
    k.part("frameB", [0, 1.2, -hz], [hx, 1.2, 0.1], { off: 0.3, falls: true }); steelOf(k).rod([-hx, yb, -hz], [hx, yb, -hz], 0.028, 0.028, 6);
    for (const s of [-1, 1]) k.rod([s * (hx - 0.02), yb, -hz], [s * (hx - 0.02), -0.4, -hz], 0.02, 0.02, 6, { caps: false });
  } else { k.use("body"); steelOf(k).rod([-hx, yb, -hz], [hx, yb, -hz], 0.045, 0.045, 7); } // the rail stays on the coach
  if (style === 3 || style === 4) for (const s of style === 3 ? [-1, 1] : [1]) { // a side curtain tied back at the rear corner
    k.part(s > 0 ? "curtR" : "curtL", [s * hx, 1.2, -hz + 0.25], [0.06, 1.1, 0.25], { cloth: true }); k.paint(0xffffff, 0.88, 0, { tint: style === 3 ? 1 : 2, kind: K_CLOTH });
    const wide = (t) => mixN(0.62, 0.16, Math.sin(Math.min(1, t * 1.35) * Math.PI) ** 0.8);
    for (const flip of [false, true]) k.loft([0, 0.25, 0.5, 0.65, 0.8, 1].map((t) => Array.from({ length: 9 }, (_, q) => [s * (hx - 0.03) + (q % 2 ? 0.035 : -0.035), mixN(y((q / 8) * wide(0) / d) - 0.04, 0.10, t), -hz + 0.03 + (q / 8) * (t > 0.7 ? 0.30 : wide(t))])), { flip, loose: (i) => i * 0.06 });
  }
  for (const s of [-1, 1]) { k.part(s > 0 ? "armR" : "armL", [s * (hx - 0.02), (yf + 1.05) / 2, 0], [0.03, (yf - 1.05) / 2, hz], { off: 0.25, falls: true }); steelOf(k).rod([s * (hx - 0.02), yf, hz], [s * (hx - 0.02), 1.05, -hz], 0.014, 0.014, 5, { caps: false }); }
  k.part("bulbs", [0, yf - 0.06, hz], [hx, 0.1, 0.05], { hang: true }).small();
  if (style === 1 || style === 4) { // pennants instead of bulbs
    const P = 16, dip = (t) => yf - 0.05 - Math.sin(((t * 2) % 1) * Math.PI) * 0.16;
    for (let q = 0; q < P; q++) {
      const a = (q + 0.12) / P, b = (q + 0.88) / P, x0 = mixN(-hx, hx, a), x1 = mixN(-hx, hx, b), A = [x0, dip(a), hz + 0.06], B = [x1, dip(b), hz + 0.06], C = [(x0 + x1) / 2, (dip(a) + dip(b)) / 2 - 0.21, hz + 0.065];
      const t = q % 3; k.paint(t === 1 ? 0xf0ede3 : 0xffffff, 0.85, 0, { tint: t === 1 ? 0 : t ? 2 : 1 }); k.tri(A, C, B); k.tri(A, B, C); k.paint(0xe9e6dd, 0.8).rod([mixN(-hx, hx, q / P), dip(q / P), hz + 0.06], [mixN(-hx, hx, (q + 1) / P), dip(Math.min((q + 1) / P, 0.9999)), hz + 0.06], 0.004, 0.004, 3, { caps: false });
    }
    k.small(false); return;
  }
  k.paint(0x1b1e21, 0.8);
  const N = 12, sag = (t) => yf - 0.06 - Math.sin(((t * 3) % 1) * Math.PI) * 0.12;
  for (let q = 0; q < N; q++) { const a = q / N, b = (q + 1) / N; k.rod([mixN(-hx, hx, a), sag(a), hz + 0.05], [mixN(-hx, hx, b), sag(b), hz + 0.05], 0.005, 0.005, 3, { caps: false }); }
  for (let q = 1; q < N; q++) { const t = q / N; lampOf(k, [0xffd08a, 0xffe6b8, 0xffb066][q % 3], 1.5).dome(mixN(-hx, hx, t), sag(t) - 0.045, hz + 0.05, 0.034, { n: 5, m: 3, sy: 1.25 }); }
  k.small(false);
}

const CAR_ORDER = ["sedan", "suv", "hatch", "van", "wagon", "truck"];
const TALL = { suv: 1, van: 1, truck: 1 };
/** Family cars and pickups, nose to +Z: made shells (trackside-cars.js). Glass, bonnet, bumpers, mirrors and wheels are parts of their own. */
function modelCar(k, w, h, d, kind, opt) {
  const C = CARS[kind], lod = opt.far, sz = d / 4.5, sx = clampN((Math.min(w, 2.0) - 0.05) / 1.79, 0.95, 1.1), sy = mixN(1, sz, 0.6);
  const [zF, zR, r0] = [-C.wheels[0] * sz, -C.wheels[1] * sz, C.wheels[2] * sy], hwB = 0.89 * sx, H = C.H * sy, belt = C.belt * sy, bed = kind === "truck";
  const at = (q) => [q[0] * sx, q[1] * sy, q[2] * sz], sheet = ([x, y]) => [x / ATLAS_W, 1 - (CAR_AT + y) / ATLAS_H], shell = carShell(kind, lod ? 1 : 0);
  // the picture says where paint is, the face how it shines
  const finish = [0.30, 0.07, 0.62].map((rough) => () => k.paint(0xffffff, rough, 0.02, { tint: 1 }));
  const loose = { glass: { glass: true }, hood: { hinge: true, off: 0.85 }, bumperF: { off: 0.3 }, bumperR: { off: 0.3 }, mirrorL: { off: 0.22 }, mirrorR: { off: 0.22 }, gate: { off: 0.35 } };
  for (const p of shell) {
    if (p.name === "body") k.use("body"); else k.part(p.name, at(p.middle), at(p.half).map((v) => Math.max(0.04, v * 0.92)), loose[p.name]);
    const id = p.corners.map((c) => { finish[c[8]](); return k.vert(at(c), [c[3], c[4], c[5]], ...sheet([c[6], c[7]])); });
    for (const f of p.faces) k.face(id[f[0]], id[f[1]], id[f[2]]);
  }
  k.use("body");
  // the wheels: a tyre round the picture of the wheel, its middle a little sunk
  const wheel = (x, z, s, n) => {
    const wd = 0.21, r = r0, o = (z > 0 ? C.wheels[0] : C.wheels[1]);
    if (!lod) k.paint(0x131416, 0.9).rod([x - (s * wd) / 2, r, z], [x + s * wd * 0.42, r, z], r, r, n, { caps: false });
    k.paint(0xffffff, 0.55, 0.1);
    const ring = (f, out) => Array.from({ length: n }, (_, q) => { const a = (q / n) * TAU, y = Math.sin(a) * f, b = Math.cos(a) * f; return k.vert([x + s * out, r + y * r, z + b * r], unit3([s, y * 0.35, b * 0.35]), ...sheet(onSheet(kind, 0, 0, C.wheels[2] * (1 + y * 0.97), -o + b * C.wheels[2] * 0.97))); });
    const rim = ring(1, wd * 0.42), lip = lod ? null : ring(0.72, wd * 0.5), hub = lod ? rim : ring(0.64, wd * 0.34), c = k.vert([x + s * wd * (lod ? 0.42 : 0.3), r, z], [s, 0, 0], ...sheet(onSheet(kind, 0, 0, C.wheels[2], -o)));
    const face = (a, b, e) => (s > 0 ? k.face(a, e, b) : k.face(a, b, e));
    for (let q = 0; q < n; q++) {
      const e = (q + 1) % n;
      if (!lod) for (const [A, B] of [[rim, lip], [lip, hub]]) { face(A[q], A[e], B[e]); face(A[q], B[e], B[q]); }
      face(hub[q], hub[e], c);
    }
  };
  // the dark of the wheel arches and below the floor
  k.paint(0x0c0d0e, 0.95).box(0, 0.33, (zF + zR) / 2, hwB * 1.72, 0.16, zF - zR + 1.1);
  if (lod) {
    for (const z of [zF, zR]) for (const s of [-1, 1]) wheel(s * (hwB - 0.12), z, s, 8);
    if (opt.look === "tent" && TALL[kind]) { const a = -C.roof[0] * sz - 0.1, b = a - 2.02; darkOf(k); k.hull([[a, H + 0.06], [a, H + 0.17], [b, H + 1.08], [b, H + 0.06]], 0.64, { ch: 0.02 }); }
    return;
  }
  for (const z of [zF, zR]) k.box(0, r0 + 0.14, z, hwB * 1.5, r0 * 1.2, r0 * 2.1);
  // engine, radiator and battery: what a sprung bonnet shows
  const e = zF, top = belt - 0.16;
  k.paint(0x5a5f64, 0.6, 0.3).box(0.04, top - 0.12, e, 0.62, 0.16, 0.42); k.paint(0x9aa1a7, 0.45, 0.6).box(0.04, top - 0.03, e, 0.30, 0.05, 0.36); k.paint(0x22262a, 0.8).box(0, top - 0.16, e + 0.36, 0.9, 0.18, 0.05); k.paint(0xb23a2a, 0.6).box(-0.42, top - 0.09, e - 0.28, 0.18, 0.12, 0.24);
  // cabin behind the glass, seats, and the lining of roof and doors: seen once the glass has gone
  const cab0 = -C.rear * sz + 0.12, cab1 = -C.cowl * sz - 0.45, seat = -C.roof[0] * sz - 0.5;
  k.paint(0x0b0d0f, 0.95).box(0, belt - 0.10, (cab0 + cab1) / 2, hwB * 1.6, 0.06, cab1 - cab0);
  k.paint(0x33373c, 0.9);
  for (const x of [-0.36, 0.36]) for (const z of bed || kind === "van" ? [seat] : [seat, seat - 0.85]) { k.box(x, belt - 0.02, z, 0.42, 0.30, 0.14); k.box(x, belt + 0.20, z, 0.22, 0.16, 0.09); }
  k.paint(0x3a3d41, 0.95);
  for (const p of shell) if (p.name === "body") for (const f of p.faces) {
    const q = f.map((i) => p.corners[i]);
    if (q.some((c) => c[1] < C.belt - 0.12 || -c[2] < C.cowl || -c[2] > C.rear + 0.15)) continue;
    const id = q.map((c) => k.vert(at([c[0] - c[3] * 0.02, c[1] - c[4] * 0.02, c[2] - c[5] * 0.02]), [-c[3], -c[4], -c[5]]));
    k.face(id[0], id[2], id[1]);
  }
  for (const z of [zF, zR]) for (const s of [-1, 1]) {
    k.part("wheel" + (z > 0 ? "F" : "R") + (s > 0 ? "L" : "R"), [s * (hwB - 0.12), r0, z], [0.12, r0, r0], { off: 0.72, round: true });
    wheel(s * (hwB - 0.12), z, s, 14);
  }
  if (bed) {
    // a weekend's cargo, between the wheel boxes
    const fl = 0.55 * sy, bz = -1.45 * sz;
    k.part("cargo", [0.1, fl + 0.26, bz + 0.2], [0.5, 0.25, 0.5], { off: 0.2 }).small();
    k.paint(0xb23a2a, 0.6).box(-0.12, fl + 0.2, bz + 0.38, 0.60, 0.36, 0.42); k.paint(0xf0ede4, 0.6).box(-0.12, fl + 0.4, bz + 0.38, 0.62, 0.07, 0.44);
    k.paint(0x2f6b3f, 0.5).box(0.33, fl + 0.19, bz + 0.42, 0.22, 0.34, 0.34); k.paint(0x6b7785, 0.9).box(0.28, fl + 0.16, bz - 0.36, 0.8, 0.26, 0.34, { ry: 0.3 });
    k.small(false);
  }
  if (opt.look === "tent" && TALL[kind]) { // roof tent: hard shell hinged in front, canvas below, a ladder down the side
    const a = -C.roof[0] * sz - 0.1, b = a - 2.02, y0 = H + 0.07, hi = 0.98, x = 0.62, deck = 1.10 * sy;
    k.part("rooftent", [0, H + 0.5, (a + b) / 2], [x, 0.5, 1.0], { off: 0.45 });
    k.paint(0x2a2e32, 0.5, 0.4); for (const z of bed ? [a - 0.3] : [a - 0.3, b + 0.4]) k.box(0, H + 0.035, z, 1.24, 0.05, 0.05);
    if (bed) for (const s of [-1, 1]) for (const z of [b + 0.18, b + 0.62]) k.rod([s * (hwB - 0.09), deck, z], [s * 0.60, y0, z], 0.022, 0.022, 5);
    k.paint(0x33383d, 0.5).box(0, y0 + 0.04, (a + b) / 2, x * 2 + 0.06, 0.10, a - b);
    k.paint([0xb9a98a, 0x6b7355, 0x8d9296][opt.seed % 3], 0.9, 0, { kind: K_CLOTH });
    for (const s of [-1, 1]) { const A = [s * x, y0 + 0.09, a - 0.04], B = [s * x, y0 + 0.09, b + 0.04], T = [s * x, y0 + hi, b + 0.04]; s > 0 ? k.tri(A, B, T) : k.tri(A, T, B); k.paint(0x2b2f35, 0.9, 0, { kind: K_CLOTH }); const M = (u, v) => [s * (x + 0.006), y0 + 0.09 + v * (hi - 0.09), mixN(b + 0.04, a - 0.04, u)]; s > 0 ? k.tri(M(0.42, 0.16), M(0.12, 0.16), M(0.12, 0.62)) : k.tri(M(0.42, 0.16), M(0.12, 0.62), M(0.12, 0.16)); k.paint([0xb9a98a, 0x6b7355, 0x8d9296][opt.seed % 3], 0.9, 0, { kind: K_CLOTH }); }
    k.quad([x, y0 + 0.09, b + 0.04], [-x, y0 + 0.09, b + 0.04], [-x, y0 + hi, b + 0.04], [x, y0 + hi, b + 0.04]); k.paint(0x2b2f35, 0.9, 0, { kind: K_CLOTH }).quad([0.40, y0 + 0.16, b + 0.034], [-0.40, y0 + 0.16, b + 0.034], [-0.40, y0 + hi - 0.14, b + 0.034], [0.40, y0 + hi - 0.14, b + 0.034]);
    k.paint(0x33383d, 0.45).box(0, y0 + (hi + 0.12) / 2 + 0.02, (a + b) / 2, x * 2 + 0.08, 0.09, Math.hypot(a - b, hi - 0.12), { rx: Math.atan2(hi - 0.12, a - b) });
    k.use("body");
  }
  if (opt.look !== "tent" && (kind === "suv" || kind === "wagon") && opt.seed % 3 === 0) { k.part("rack", [0, H + 0.2, -0.45 * sz], [0.4, 0.18, 0.7], { off: 0.3 }); k.paint(0x1d2024, 0.5).box(0, H + 0.2, -0.45 * sz, 0.78, 0.3, 1.4, { tx: 0.9, tz: 0.88 }); }
}

/** Things you eat, all small: burger, sausage on a bun, salad, bottles, cups. y = table top. */
const FOOD = {
  burger(k, x, y, z) { if (k.food) return k.food.burger(k,x,y,z);
    k.paint(0xb9793a, 0.75).dome(x, y + 0.028, z, 0.05, { n: 7, m: 2, sy: 0.7, t1: Math.PI / 2 });
    k.paint(0x4a7a2c, 0.8).rod([x, y + 0.018, z], [x, y + 0.030, z], 0.054, 0.054, 7);
    k.paint(0x4a2616, 0.8).rod([x, y + 0.002, z], [x, y + 0.018, z], 0.050, 0.050, 7);
  },
  patty(k, x, y, z, hex = 0x4a2616) { if (k.food) return k.food.patty(k,x,y,z,hex); k.paint(hex, 0.75).rod([x, y, z], [x, y + 0.022, z], 0.052, 0.047, 8); },
  sausage(k, x, y, z, ry = 0) { if (k.food) return k.food.sausage(k,x,y,z,ry); const c = Math.cos(ry) * 0.075, s = Math.sin(ry) * 0.075; k.paint(0x8a3a20, 0.6).rod([x - c, y + 0.017, z - s], [x + c, y + 0.017, z + s], 0.017, 0.017, 6); },
  dog(k, x, y, z, ry = 0) { if (k.food) return k.food.dog(k,x,y,z,ry); k.paint(0xc98f4e, 0.8).box(x, y + 0.018, z, 0.15, 0.035, 0.06, { ry: -ry }); FOOD.sausage(k, x, y + 0.02, z, ry); },
  bowl(k, x, y, z, hex) { if (k.food) return k.food.bowl(k,x,y,z,hex); k.paint(0xe9ecee, 0.5).rod([x, y, z], [x, y + 0.08, z], 0.07, 0.13, 10); k.paint(hex, 0.9).dome(x, y + 0.07, z, 0.12, { n: 9, m: 2, sy: 0.45, t1: Math.PI / 2 }); },
  bottle(k, x, y, z, hex, h = 0.17) { if (k.food) return k.food.bottle(k,x,y,z,hex,h); k.paint(hex, 0.45).can(x, y, z, 0.03, h * 0.72, 7); k.paint(0xf0ede4, 0.5).can(x, y + h * 0.72, z, 0.014, h * 0.28, 5, 0.006); },
  cup(k, x, y, z, hex = 0xc0281e) { if (k.food) return k.food.cup(k,x,y,z,hex); k.paint(hex, 0.55).can(x, y, z, 0.03, 0.11, 8, 0.04); },
  can(k, x, y, z, hex) { if (k.food) return k.food.can(k,x,y,z,hex); k.paint(hex, 0.3, 0.5).can(x, y, z, 0.033, 0.12, 8); },
  plate(k, x, y, z, what = 0, ry = 0) { if (k.food) return k.food.plate(k,x,y,z,what,ry);
    k.paint(0xf2f0ea, 0.5).rod([x, y, z], [x, y + 0.012, z], 0.085, 0.115, 11);
    if (what === 0) { FOOD.burger(k, x - 0.02, y + 0.012, z); k.paint(0xe0b24a, 0.8); for (let q = 0; q < 5; q++) k.box(x + 0.055, y + 0.022 + (q % 2) * 0.01, z - 0.03 + q * 0.015, 0.06, 0.010, 0.010, { ry: q }); }
    else if (what === 1) { FOOD.dog(k, x, y + 0.012, z, ry); k.paint(0x4a7a2c, 0.9).dome(x + 0.02, y + 0.012, z + 0.06, 0.03, { n: 6, m: 2, t1: Math.PI / 2 }); }
    else { k.paint(0xd9c08a, 0.9).dome(x, y + 0.01, z, 0.06, { n: 7, m: 2, sy: 0.5, t1: Math.PI / 2 }); }
  },
  tray(k, x, y, z, w, d, fill) { if (k.food) return k.food.tray(k,x,y,z,w,d,fill);
    k.paint(0xb4babf, 0.35, 0.7).box(x, y + 0.012, z, w, 0.02, d);
    for (const s of [-1, 1]) { k.box(x + s * w / 2, y + 0.03, z, 0.012, 0.05, d); k.box(x, y + 0.03, z + s * d / 2, w, 0.05, 0.012); }
    fill(x, y + 0.022, z);
  },
};

/** Three real grills: charcoal barrel, kettle, gas. The lid is hinged on the road side and stands open. */
function modelGrill(k, w, h, d, variant, opt) {
  const kind = variant % 3, far = opt.far;
  if (far) {
    darkOf(k).box(0, 0.78, 0, kind === 1 ? 0.6 : 1.15, 0.42, 0.52); k.paint(0x33383d, 0.6).box(0, 1.32, 0.3, kind === 1 ? 0.55 : 1.1, 0.5, 0.1); k.paint(0xff7a2a, 0.8, 0, { kind: K_GLOW, glow: 0.7 }).box(0, 1.0, 0, 0.9, 0.02, 0.36);
    return;
  }
  k.part("stand", [0, 0.4, 0], [0.55, 0.4, 0.28], { main: true, off: 0.3 });
  k.paint(0x24282c, 0.6, 0.5);
  const food = (x0, x1, z0, z1, y) => {
    k.part("food", [0, y + 0.02, 0], [0.45, 0.04, 0.2], { scatter: true }).small();
    let q = 0;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) { const x = mixN(x0, x1, (i + 0.5) / 4), z = mixN(z0, z1, (j + 0.5) / 2); if (q++ % 3 === 2) { FOOD.sausage(k, x, y, z - 0.03, 0.2); FOOD.sausage(k, x, y, z + 0.03, 0.15); } else FOOD.patty(k, x, y, z, q % 2 ? 0x5a2e1a : 0x7a4028); }
    k.small(false);
  };
  const grate = (x, z, y, gw, gd) => { k.paint(0x3a3f45, 0.5, 0.7); for (let q = 0; q <= 12; q++) k.box(mixN(x - gw / 2, x + gw / 2, q / 12), y, z, 0.010, 0.010, gd); for (const s of [-1, 0, 1]) k.box(x, y, z + s * gd * 0.46, gw, 0.012, 0.014); };
  const coals = (x, z, y, gw, gd, round) => {
    k.use("bowl"); k.paint(0xff5a14, 1, 0, { kind: K_GLOW, glow: 0.28 }); if (round) k.rod([x, y - 0.035, z], [x, y - 0.025, z], gw * 0.5, gw * 0.5, 14); else k.box(x, y - 0.03, z, gw * 0.96, 0.01, gd * 0.92); // the ash bed stays in the bowl
    k.part("coals", [x, y, z], [gw / 2, 0.05, gd / 2], { coals: true });
    for (let q = 0; q < 26; q++) {
      const a = q * 2.399, rr = Math.sqrt((q + 0.5) / 26), hot = q % 3;
      k.paint(hot ? 0xff6a1c : 0x3a2a24, 0.9, 0, { kind: K_GLOW, glow: hot ? 0.55 + 0.35 * (q % 2) : 0.05 });
      k.box(x + Math.cos(a) * rr * gw * 0.46, y + (q % 4) * 0.008, z + Math.sin(a) * rr * gd * 0.44, 0.085, 0.05, 0.07, { ry: a, rx: 0.3, bottom: false });
    }
  };
  if (kind === 0) {
    for (const x of [-0.42, 0.42]) { for (const s of [-1, 1]) k.rod([x, 0.72, s * 0.16], [x, -0.35, s * 0.30], 0.02, 0.02, 5, { caps: false }); k.rod([x, 0.24, -0.24], [x, 0.24, 0.24], 0.014, 0.014, 4); }
    k.paint(0x2c3035, 0.7, 0.3).box(0, 0.25, 0, 0.84, 0.02, 0.42);
    k.use("stand");
    k.paint(0x7a5a38, 0.85); for (let q = 0; q < 5; q++) k.rod([-0.3, 0.30 + (q > 2 ? 0.09 : 0), -0.12 + (q % 3) * 0.11 + (q > 2 ? 0.05 : 0)], [0.32, 0.30 + (q > 2 ? 0.09 : 0), -0.10 + (q % 3) * 0.11 + (q > 2 ? 0.05 : 0)], 0.04, 0.038, 6);
    k.part("bowl", [0, 0.8, 0], [0.58, 0.2, 0.3], { main: true, off: 0.45, heavy: true });
    k.paint(0x1c1f22, 0.55, 0.35).trough(0, 0.92, 0, 0.30, 1.15, -Math.PI / 2, Math.PI / 2, 12);
    k.paint(0x8a4a22, 0.8, 0.2).trough(0, 0.921, 0, 0.302, 0.30, -1.0, 0.2, 5, false);
    steelOf(k); k.rod([-0.45, 0.80, -0.315], [0.45, 0.80, -0.315], 0.014, 0.014, 6); for (const x of [-0.45, 0.45]) k.rod([x, 0.80, -0.27], [x, 0.80, -0.315], 0.010, 0.010, 4);
    k.paint(0x1c1f22, 0.6, 0.35).rod([-0.50, 0.96, 0.18], [-0.50, 1.62, 0.18], 0.05, 0.05, 9); k.rod([-0.50, 1.62, 0.18], [-0.50, 1.66, 0.18], 0.075, 0.03, 9);
    k.paint(0x9a7146, 0.8).box(0.78, 0.90, -0.02, 0.38, 0.03, 0.42); k.paint(0x24282c, 0.6, 0.5); for (const z of [-0.16, 0.14]) k.rod([0.6, 0.72, z], [0.94, 0.885, z], 0.010, 0.010, 4);
    grate(0, 0, 0.93, 1.06, 0.52);
    coals(0, 0, 0.87, 0.96, 0.42);
    food(-0.44, 0.44, -0.2, 0.2, 0.94);
    k.part("lid", [0, 0.92, 0.30], [0.58, 0.2, 0.3], { off: 0.2, heavy: true });
    // open about 95 degrees: the half shell stands up behind the grate
    k.at(0, 0.92, 0.30, 0, 1.62).paint(0x1c1f22, 0.5, 0.35).trough(0, 0, -0.30, 0.302, 1.15, Math.PI / 2, Math.PI * 1.5, 12);
    steelOf(k).rod([-0.3, 0.16, -0.63], [0.3, 0.16, -0.63], 0.014, 0.014, 6); for (const x of [-0.3, 0.3]) k.rod([x, 0.13, -0.58], [x, 0.16, -0.63], 0.009, 0.009, 4);
    k.home();
    k.part("tools", [0.80, 0.93, 0], [0.16, 0.02, 0.18], { scatter: true }).small();
    steelOf(k).rod([0.70, 0.925, -0.16], [0.74, 0.925, 0.16], 0.007, 0.007, 4); k.box(0.745, 0.925, 0.18, 0.06, 0.006, 0.08); FOOD.bottle(k, 0.88, 0.915, 0.1, 0x8d1a14);
    k.small(false);
  } else if (kind === 1) {
    for (let q = 0; q < 3; q++) { const a = q * 2.094 + 0.5; k.rod([Math.cos(a) * 0.2, 0.62, Math.sin(a) * 0.2], [Math.cos(a) * 0.32, -0.3, Math.sin(a) * 0.32], 0.014, 0.014, 5, { caps: false }); }
    k.paint(0x8f969c, 0.4, 0.6).rod([0, 0.34, 0], [0, 0.35, 0], 0.2, 0.2, 12);
    k.part("bowl", [0, 0.74, 0], [0.3, 0.16, 0.3], { main: true, off: 0.35, heavy: true });
    k.paint(0xffffff, 0.25, 0.1, { tint: 1 }).dome(0, 0.80, 0, 0.30, { t0: Math.PI / 2, t1: Math.PI, n: 16, m: 5, sy: 0.85, inner: true });
    steelOf(k); for (const s of [-1, 1]) { k.rod([s * 0.30, 0.78, -0.08], [s * 0.38, 0.78, -0.08], 0.010, 0.010, 4); k.rod([s * 0.30, 0.78, 0.08], [s * 0.38, 0.78, 0.08], 0.010, 0.010, 4); k.paint(0x7a4f2c, 0.7).rod([s * 0.38, 0.78, -0.09], [s * 0.38, 0.78, 0.09], 0.016, 0.016, 6); steelOf(k); }
    grate(0, 0, 0.81, 0.52, 0.42);
    coals(0, 0, 0.74, 0.42, 0.42, true);
    food(-0.19, 0.19, -0.15, 0.15, 0.82);
    k.part("lid", [0, 0.82, 0.30], [0.3, 0.3, 0.1], { off: 0.15, heavy: true });
    k.at(0, 0.80, 0.30, 0, 1.45).paint(0xffffff, 0.25, 0.1, { tint: 1 }).dome(0, 0, -0.30, 0.302, { t0: 0, t1: Math.PI / 2, n: 16, m: 5, sy: 0.7, inner: true });
    k.paint(0x7a4f2c, 0.7).rod([-0.06, 0.235, -0.30], [0.06, 0.235, -0.30], 0.015, 0.015, 6); steelOf(k); for (const x of [-0.06, 0.06]) k.rod([x, 0.205, -0.30], [x, 0.235, -0.30], 0.008, 0.008, 4);
    k.home();
    k.part("tools", [0.55, 0.6, 0], [0.2, 0.3, 0.2], { off: 0.2 }).small();
    woodOf(k).box(0.66, 0.60, 0, 0.42, 0.03, 0.40); for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) k.rod([0.66 + x * 0.17, 0.6, z * 0.16], [0.66 + x * 0.19, -0.3, z * 0.18], 0.012, 0.012, 4, { caps: false }); FOOD.bottle(k, 0.76, 0.615, 0.08, 0x8d1a14); FOOD.bottle(k, 0.68, 0.615, 0.11, 0xd9a51a); steelOf(k).rod([0.52, 0.625, -0.12], [0.80, 0.625, -0.06], 0.007, 0.007, 4);
    k.small(false);
  } else {
    k.use("stand"); k.paint(0x3a3f45, 0.5, 0.4).box(0, 0.40, 0, 0.74, 0.62, 0.46); k.paint(0x9aa1a7, 0.4, 0.6); k.box(-0.185, 0.41, -0.235, 0.34, 0.56, 0.012); k.box(0.185, 0.41, -0.235, 0.34, 0.56, 0.012);
    k.paint(0x1c1f22, 0.5); for (const s of [-1, 1]) k.box(s * 0.05, 0.52, -0.25, 0.014, 0.2, 0.02); darkOf(k).legs(0.33, 0.18, 0.1, 0.1, 0.03, 0.3);
    k.part("bowl", [0, 0.82, 0], [0.62, 0.12, 0.27], { main: true, off: 0.45, heavy: true });
    k.paint(0x9aa1a7, 0.35, 0.65).box(0, 0.80, 0, 0.78, 0.20, 0.52); k.paint(0x24282c, 0.5, 0.3); for (const s of [-1, 1]) k.box(s * 0.56, 0.87, 0, 0.32, 0.03, 0.44);
    k.paint(0x15181b, 0.5); for (let q = 0; q < 4; q++) k.rod([-0.27 + q * 0.18, 0.80, -0.26], [-0.27 + q * 0.18, 0.80, -0.30], 0.024, 0.02, 8);
    k.paint(0x101214, 0.9).box(0, 0.895, 0, 0.72, 0.01, 0.46);
    grate(0, 0, 0.93, 0.72, 0.46);
    coals(0, 0, 0.885, 0.6, 0.36);
    food(-0.32, 0.32, -0.18, 0.18, 0.94);
    k.part("lid", [0, 0.92, 0.26], [0.4, 0.14, 0.26], { off: 0.2, heavy: true });
    k.at(0, 0.91, 0.26, 0, 1.4).paint(0x9aa1a7, 0.32, 0.65).trough(0, 0, -0.26, 0.262, 0.78, Math.PI / 2, Math.PI * 1.5, 9);
    k.paint(0x15181b, 0.5).rod([-0.26, 0.2, -0.47], [0.26, 0.2, -0.47], 0.014, 0.014, 6); k.home();
    k.part("bottle", [0.62, 0.26, 0.05], [0.15, 0.26, 0.15], { off: 0.1, round: true });
    k.paint(0xd9d3c4, 0.45).can(0.62, 0.02, 0.05, 0.15, 0.40, 10); k.dome(0.62, 0.42, 0.05, 0.15, { n: 10, m: 2, sy: 0.5, t1: Math.PI / 2 }); k.paint(0x6a7076, 0.4, 0.6).can(0.62, 0.47, 0.05, 0.05, 0.09, 6);
    k.part("tools", [-0.56, 0.9, 0], [0.14, 0.03, 0.2], { scatter: true }).small(); steelOf(k).rod([-0.62, 0.89, -0.15], [-0.58, 0.89, 0.14], 0.007, 0.007, 4); FOOD.bottle(k, -0.48, 0.885, 0.10, 0xd9a51a); k.small(false);
  }
}

function foldingTable(k, w, d, top, cloth) {
  k.part("top", [0, top - 0.02, 0], [w / 2, 0.03, d / 2], { main: true, off: 0.2, table: true });
  k.paint(0xdfe2e3, 0.55).box(0, top - 0.02, 0, w, 0.04, d);
  k.paint(0x6a7076, 0.45, 0.5);
  for (const s of [-1, 1]) {
    for (const z of [-1, 1]) k.rod([s * (w / 2 - 0.18), top - 0.04, z * (d / 2 - 0.08)], [s * (w / 2 - 0.12), -0.42, z * (d / 2 - 0.08)], 0.015, 0.015, 5, { caps: false });
    k.rod([s * (w / 2 - 0.16), 0.32, -d / 2 + 0.08], [s * (w / 2 - 0.16), 0.32, d / 2 - 0.08], 0.011, 0.011, 4, { caps: false });
  }
  if (cloth) {
    const drop = 0.44, P = (x, z, t) => [x * (1 + t * 0.03), top + 0.004 - t * drop, z * (1 + t * 0.05)];
    k.part("cloth", [0, top - 0.1, 0], [w / 2, 0.2, d / 2], { cloth: true, drape: true });
    k.paint(cloth, 0.9, 0, { kind: K_CLOTH });
    const hx = w / 2 + 0.012, hz = d / 2 + 0.012;
    k.quad([-hx, top + 0.004, hz], [hx, top + 0.004, hz], [hx, top + 0.004, -hz], [-hx, top + 0.004, -hz]);
    for (const [ax, az, bx, bz] of [[-hx, hz, hx, hz], [hx, hz, hx, -hz], [hx, -hz, -hx, -hz], [-hx, -hz, -hx, hz]]) {
      const N = Math.abs(ax - bx) > 1 ? 10 : 5, wave = (q) => 1 + 0.10 * Math.sin(q * 2.6);
      for (const flip of [false, true]) k.loft([1, 0].map((t) => Array.from({ length: N + 1 }, (_, q) => P(mixN(ax, bx, q / N), mixN(az, bz, q / N), t * wave(q)))), { flip, loose: (i) => (i ? 0 : 0.12) });
    }
  }
}
function modelPrepTable(k, w, h, d, variant, opt) {
  const top = 0.88; w = clampN(w, 1.5, 2.1); d = clampN(d, 0.62, 0.85);
  if (opt.far) { k.paint(0xdfe2e3, 0.55).box(0, top - 0.03, 0, w, 0.06, d); k.paint(0x4a7a2c, 0.9).box(0.4, top + 0.05, 0, 0.5, 0.1, 0.3); return; }
  foldingTable(k, w, d, top, 0);
  k.part("ware0", [-0.45, top + 0.04, 0], [0.3, 0.06, 0.2], { scatter: true }).small();
  woodOf(k).box(-0.30, top + 0.014, -0.06, 0.42, 0.024, 0.30);
  k.paint(0xb8281c, 0.6); for (let q = 0; q < 5; q++) k.rod([-0.42 + q * 0.035, top + 0.026, 0.0], [-0.415 + q * 0.035, top + 0.062, 0.0], 0.034, 0.034, 8);
  k.paint(0x4a7a2c, 0.9).dome(-0.20, top + 0.026, -0.10, 0.07, { n: 7, m: 3, t1: Math.PI / 2 });
  k.paint(0xd8a01c, 0.8).box(-0.62, top + 0.03, 0.12, 0.22, 0.06, 0.16);
  k.part("ware1", [0.15, top + 0.07, 0], [0.2, 0.1, 0.2], { scatter: true }); FOOD.bowl(k, 0.13, top, 0.12, 0x4f8a34); FOOD.bowl(k, 0.16, top, -0.17, 0xd9c8a0);
  k.part("ware2", [0.6, top + 0.05, 0], [0.25, 0.06, 0.2], { scatter: true });
  FOOD.tray(k, 0.58, top, 0.02, 0.45, 0.30, (x, y, z) => { for (let q = 0; q < 6; q++) k.paint(0xc98a44, 0.8).dome(x - 0.14 + (q % 3) * 0.14, y, z - 0.07 + (q > 2 ? 0.14 : 0), 0.055, { n: 7, m: 2, sy: 0.75, t1: Math.PI / 2 }); });
  FOOD.bottle(k, 0.36, top, 0.26, 0xb8281c); FOOD.bottle(k, 0.43, top, 0.27, 0xd9a51a);
  k.paint(0xf2f0ea, 0.8).can(-0.74, top, -0.2, 0.06, 0.24, 9);
  k.small(false);
}
function modelServingTable(k, w, h, d, variant, opt) {
  const top = 0.80, red = [0xa8231c, 0x1f4a72, 0x2f6b3f, 0xa8231c][variant % 4]; w = clampN(w, 1.5, 2.1); d = clampN(d, 0.62, 0.85);
  if (opt.far) { k.paint(red, 0.9).box(0, top - 0.20, 0, w, 0.42, d); k.paint(0xc98a44, 0.8).box(0, top + 0.05, 0, w * 0.7, 0.07, 0.3); return; }
  foldingTable(k, w, d, top, red);
  const t = top + 0.006;
  [0, 1, 2].forEach((i) => {
    const x = [-0.52, -0.12, 0.28][i];
    k.part("ware" + i, [x, t + 0.04, 0.03], [0.18, 0.05, 0.14], { scatter: true }).small();
    FOOD.tray(k, x, t, 0.03, 0.34, 0.26, (a, y, z) => { for (let q = 0; q < 6; q++) { const px = a - 0.11 + (q % 3) * 0.11, pz = z - 0.06 + (q > 2 ? 0.12 : 0); if (i === 0) FOOD.burger(k, px, y, pz); else if (i === 1) FOOD.dog(k, px - 0.0, y, z - 0.09 + q * 0.036, 0); else k.paint(q % 2 ? 0xe0b24a : 0xd49a34, 0.85).dome(px, y, pz, 0.06, { n: 6, m: 2, sy: 0.6, t1: Math.PI / 2 }); } });
  });
  k.part("ware3", [0.68, t + 0.06, 0], [0.16, 0.08, 0.2], { scatter: true });
  k.paint(0xf2f0ea, 0.5); for (let q = 0; q < 5; q++) k.rod([0.66, t + q * 0.016, 0.10], [0.66, t + q * 0.016 + 0.012, 0.10], 0.09, 0.115, 11);
  k.paint(0xf4f2ec, 0.9).box(0.66, t + 0.03, -0.16, 0.16, 0.06, 0.16, { ry: 0.2 });
  FOOD.bottle(k, 0.80, t, 0.02, 0xb8281c); FOOD.bottle(k, 0.80, t, -0.06, 0xd9a51a); FOOD.bottle(k, 0.80, t, -0.14, 0xf0ede4);
  for (let q = 0; q < 4; q++) FOOD.cup(k, -0.78, t, -0.22 + q * 0.1, q % 2 ? 0xc0281e : 0x1f4a72);
  k.small(false);
}
function modelCooler(k, w, h, d, variant, opt) {
  const blue = [0x1f5f9a, 0xb8281c, 0x2f7a52, 0x1f5f9a][variant % 4];
  if (opt.far) { k.paint(blue, 0.5).box(0, 0.42, 0, 0.74, 0.40, 0.42); k.paint(0xf2f0ea, 0.5).box(0, 0.64, 0, 0.74, 0.05, 0.42); return; }
  k.part("crate", [0, 0.12, 0], [0.38, 0.12, 0.22], { main: true, off: 0.3 });
  woodOf(k); for (const y of [0.05, 0.13, 0.21]) for (const s of [-1, 1]) { k.box(0, y, s * 0.2, 0.74, 0.055, 0.018); k.box(s * 0.36, y, 0, 0.018, 0.055, 0.40); }
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) k.box(x * 0.345, 0.0, z * 0.185, 0.03, 0.5, 0.03); k.box(0, 0.245, 0, 0.74, 0.012, 0.40);
  k.part("tub", [0, 0.44, 0], [0.37, 0.19, 0.21], { main: true, off: 0.12 });
  k.paint(blue, 0.5);
  for (const s of [-1, 1]) { k.box(0, 0.43, s * 0.185, 0.74, 0.36, 0.05); k.box(s * 0.345, 0.43, 0, 0.05, 0.36, 0.34); }
  k.paint(0xf2f0ea, 0.45); for (const s of [-1, 1]) { k.box(0, 0.615, s * 0.185, 0.75, 0.02, 0.055); k.box(s * 0.345, 0.615, 0, 0.055, 0.02, 0.34); }
  k.paint(0xe9eef2, 0.35).box(0, 0.50, 0, 0.64, 0.02, 0.32); for (let q = 0; q < 12; q++) k.box(-0.27 + (q % 6) * 0.108, 0.525, -0.08 + (q > 5 ? 0.16 : 0), 0.05, 0.04, 0.05, { ry: q, rx: q * 0.7 });
  k.part("cans", [0, 0.56, 0], [0.3, 0.06, 0.14], { scatter: true }).small(); [0xb8281c, 0x1f5f9a, 0xd9dde0, 0x2f7a52, 0xd9a51a].forEach((c, q) => FOOD.can(k, -0.24 + q * 0.12, 0.505, q % 2 ? 0.07 : -0.06, c)); k.small(false);
  k.part("lid", [0, 0.63, 0.21], [0.37, 0.03, 0.21], { off: 0.05 }); k.at(0, 0.63, 0.21, 0, 1.15).paint(0xf2f0ea, 0.45).box(0, 0.025, -0.21, 0.76, 0.05, 0.43); k.home();
}
/** Picnic table, long side along X, benches at +-Z. */
function modelPicnic(k, w, h, d, variant, opt) {
  const L = clampN(w, 1.6, 2.1), dress = Math.floor(variant / 4) % 3, hex = dress === 2 ? 0xdfe2e3 : [0x9a7146, 0x8a6238, 0xa98a5c, 0x7d5a3a][variant % 4], alt = dress === 2 ? 0xd5d9da : 0x94693f;
  if (opt.far) { k.paint(hex, 0.85).box(0, 0.73, 0, L, 0.05, 0.78); for (const s of [-1, 1]) k.box(0, 0.42, s * 0.66, L, 0.05, 0.26); return; }
  k.part("table", [0, 0.6, 0], [L / 2, 0.16, 0.7], { main: true, off: 0.25, table: true, tip: true });
  for (let q = 0; q < 5; q++) k.paint([hex, alt, hex, dress === 2 ? hex : 0xa0784c, hex][q], dress === 2 ? 0.5 : 0.85).box(0, 0.735, -0.32 + q * 0.16, L, 0.035, 0.145);
  for (const s of [-1, 1]) for (const q of [0, 1]) k.paint(q ? hex : alt, dress === 2 ? 0.5 : 0.85).box(0, 0.425, s * (0.60 + q * 0.145), L, 0.035, 0.135);
  if (dress === 1) { // the cloth hangs over all four edges
    const X = L / 2 - 0.05, Zc = 0.415, c = variant % 2 ? "ginghamB" : "ginghamR", y1 = 0.7535, y0 = 0.60; k.paint(0xffffff, 0.92);
    k.quad([-X, y1, Zc], [X, y1, Zc], [X, y1, -Zc], [-X, y1, -Zc], c);
    for (const s of [-1, 1]) for (const back of [1, -1]) k.quad([-X * s * back, y0, s * (Zc + 0.02)], [X * s * back, y0, s * (Zc + 0.02)], [X * s * back, y1, s * Zc], [-X * s * back, y1, s * Zc], c);
  }
  if (dress === 2) k.paint(0x8b9197, 0.45, 0.5); else k.paint(hex, 0.88);
  for (const x of [-1, 1]) { const px = x * (L / 2 - 0.3); for (const s of [-1, 1]) k.rod([px, 0.72, s * 0.22], [px, -0.42, s * 0.80], 0.045, 0.045, 4, { caps: false }); k.box(px, 0.385, 0, 0.045, 0.09, 1.52); k.box(px, 0.69, 0, 0.045, 0.07, 0.72); k.rod([px, 0.40, 0], [px * 0.35, 0.70, 0], 0.03, 0.03, 4); }
  const t = 0.753;
  k.part("ware0", [-0.45, t + 0.03, 0], [0.3, 0.05, 0.3], { scatter: true }).small(); FOOD.plate(k, -0.5, t, 0.24, 0); FOOD.plate(k, -0.5, t, -0.24, 1, 0.6); FOOD.cup(k, -0.26, t, 0.2); FOOD.cup(k, -0.28, t, -0.18, 0x1f4a72);
  k.part("ware1", [0.45, t + 0.03, 0], [0.3, 0.05, 0.3], { scatter: true }); FOOD.plate(k, 0.5, t, 0.24, variant % 2 ? 1 : 2, 0.3); FOOD.plate(k, 0.5, t, -0.24, 0); FOOD.cup(k, 0.72, t, 0.18, 0x1f4a72); FOOD.cup(k, 0.28, t, -0.2);
  k.part("ware2", [0, t + 0.05, 0], [0.15, 0.08, 0.15], { scatter: true }); FOOD.bottle(k, 0.0, t, 0.05, 0xb8281c); FOOD.bottle(k, 0.07, t, 0.0, 0xd9a51a); FOOD.bowl(k, -0.05, t, -0.05, 0xe0b24a);
  k.small(false);
}
function modelCampChair(k, w, h, d, variant, opt) {
  if (opt.far) { k.paint(0xffffff, 0.9, 0, { tint: 1 }).box(0, 0.45, 0, 0.54, 0.05, 0.46); k.box(0, 0.75, -0.26, 0.54, 0.5, 0.05); return; }
  k.part("chair", [0, 0.45, 0], [0.3, 0.42, 0.28], { main: true, off: 0.1 });
  if (variant % 4 === 2) { // aluminium garden chair with woven straps
    k.paint(0xc4c9cd, 0.35, 0.8);
    for (const s of [-1, 1]) { k.rod([s * 0.27, -0.1, 0.25], [s * 0.27, 0.45, 0.24], 0.013, 0.013, 5); k.rod([s * 0.27, -0.1, -0.25], [s * 0.27, 0.45, -0.20], 0.013, 0.013, 5); k.rod([s * 0.27, 0.45, 0.25], [s * 0.27, 0.44, -0.21], 0.013, 0.013, 5); k.rod([s * 0.27, 0.44, -0.21], [s * 0.27, 0.98, -0.35], 0.013, 0.013, 5); k.rod([s * 0.27, 0.45, 0.22], [s * 0.27, 0.65, 0.20], 0.013, 0.013, 5); k.paint(0x8a6238, 0.7).box(s * 0.27, 0.66, -0.03, 0.05, 0.022, 0.50); k.paint(0xc4c9cd, 0.35, 0.8); }
    k.rod([-0.27, 0.98, -0.35], [0.27, 0.98, -0.35], 0.013, 0.013, 5); k.rod([-0.27, 0.02, -0.25], [0.27, 0.02, -0.25], 0.012, 0.012, 5); k.rod([-0.27, 0.45, 0.25], [0.27, 0.45, 0.25], 0.013, 0.013, 5);
    for (let q = 0; q < 9; q++) { if (q % 2) k.paint(0xf1eee4, 0.8); else k.paint(0xffffff, 0.8, 0, { tint: 1 }); if (q < 4) { const z = 0.18 - q * 0.115; k.box(0, 0.432, z, 0.53, 0.012, 0.10); } else { const t = (q - 3.5) / 5; k.box(0, mixN(0.46, 0.98, t), mixN(-0.215, -0.35, t), 0.53, 0.092, 0.012, { rx: -0.25 }); } }
    return;
  }
  if (variant % 4 === 3) { // director's chair
    k.paint(0xa9814f, 0.7);
    for (const s of [-1, 1]) { for (const z of [-0.20, 0.22]) { k.rod([s * 0.27, 0.0, z], [-s * 0.25, 0.42, z], 0.016, 0.016, 4); k.rod([s * 0.27, 0.42, z], [s * 0.27, 0.64, z], 0.016, 0.016, 4); } k.box(s * 0.27, 0.012, 0.01, 0.035, 0.03, 0.52); k.box(s * 0.27, 0.42, 0.01, 0.035, 0.035, 0.48); k.box(s * 0.27, 0.655, 0.0, 0.06, 0.022, 0.54); k.rod([s * 0.27, 0.64, -0.21], [s * 0.27, 0.98, -0.27], 0.016, 0.016, 4); }
    k.paint(0xffffff, 0.9, 0, { tint: 1 }); for (const flip of [false, true]) { k.loft([0.22, 0.0, -0.21].map((z) => [-0.26, -0.09, 0.09, 0.26].map((x) => [x, 0.435 - (Math.abs(x) < 0.1 ? 0.02 : 0), z])), { flip }); k.loft([0.72, 0.96].map((y) => [-0.275, -0.09, 0.09, 0.275].map((x) => [x, y, mixN(-0.225, -0.268, (y - 0.72) / 0.24) - (Math.abs(x) < 0.1 ? 0.02 : 0)])), { flip }); }
    return;
  }
  k.paint(0x2a2e32, 0.6, 0.3);
  const f = [[-0.27, 0.23], [0.27, 0.23], [-0.27, -0.23], [0.27, -0.23]];
  k.rod([-0.27, -0.12, 0.23], [0.25, 0.46, -0.22], 0.012, 0.012, 5); k.rod([0.27, -0.12, 0.23], [-0.25, 0.46, -0.22], 0.012, 0.012, 5);
  k.rod([-0.27, -0.12, -0.23], [0.27, 0.46, 0.22], 0.012, 0.012, 5); k.rod([0.27, -0.12, -0.23], [-0.27, 0.46, 0.22], 0.012, 0.012, 5);
  for (const s of [-1, 1]) { k.rod([s * 0.29, 0.0, 0.24], [s * 0.29, 0.66, 0.22], 0.012, 0.012, 5); k.rod([s * 0.28, 0.44, -0.20], [s * 0.27, 1.00, -0.36], 0.012, 0.012, 5); }
  void f;
  k.paint(0xffffff, 0.9, 0, { tint: 1 + (variant % 2) });
  const seat = [[0.46, 0.25], [0.425, 0.05], [0.43, -0.12], [0.47, -0.22]], back = [[0.47, -0.22], [0.66, -0.285], [0.86, -0.33], [0.98, -0.355]];
  for (const g of [seat, back]) for (const flip of [false, true]) k.loft(g.map(([y, z]) => [-0.27, -0.09, 0.09, 0.27].map((x) => [x, y - (Math.abs(x) < 0.1 ? 0.015 : 0), z])), { flip });
  k.paint(0x202428, 0.85); for (const s of [-1, 1]) k.box(s * 0.29, 0.665, -0.02, 0.07, 0.018, 0.50, { rx: -0.03 });
  k.paint(0x9aa1a7, 0.8); k.rod([0.29, 0.60, 0.17], [0.29, 0.665, 0.17], 0.036, 0.04, 7);
}
/** Poles and eaves of a canopy as two flat ends and two side bars, so that a collapsed one can lie down. */
function postFrame(k, hx, hz, eave, r, far, { hex, brace, bags }) {
  const X = hx - 0.03, Z = hz - 0.03, n = far ? 4 : 7;
  for (const z of [1, -1]) {
    k.part(z > 0 ? "frameF" : "frameB", [0, eave / 2, z * Z], [hx, eave / 2, 0.04], { off: 0.3, falls: true }); k.paint(hex, 0.4, 0.4);
    for (const x of [-1, 1]) {
      k.rod([x * X, eave, z * Z], [x * X, -0.45, z * Z], r, r, n, { caps: false });
      if (!far) k.rod([x * X, eave - brace, z * Z], [x * (X - brace), eave - 0.03, z * Z], 0.012, 0.012, 4, { caps: false });
      if (bags && !far) { k.paint(0x8a4a2a, 0.9).box(x * (hx - 0.01), 0.07, z * Z, 0.30, 0.16, 0.18); k.paint(hex, 0.4, 0.4); }
    }
    if (!far) k.rod([-hx, eave - 0.03, z * Z], [hx, eave - 0.03, z * Z], 0.016, 0.016, 5);
  }
  if (!far) for (const x of [-1, 1]) {
    k.part(x > 0 ? "barR" : "barL", [x * X, eave - 0.1, 0], [0.03, 0.1, hz], { off: 0.28, falls: true }); k.paint(hex, 0.4, 0.4);
    k.rod([x * X, eave - 0.03, -hz], [x * X, eave - 0.03, hz], 0.016, 0.016, 5);
    for (const z of [-1, 1]) k.rod([x * X, eave - brace, z * Z], [x * X, eave - 0.03, z * (Z - brace)], 0.012, 0.012, 4, { caps: false });
  }
}
function modelGazebo(k, w, h, d, variant, opt) {
  const hx = w / 2, hz = d / 2, eave = 2.16, peak = clampN(h, 2.6, 3.1), far = opt.far, style = variant % 6, striped = style === 0, gable = style === 3 || style === 5;
  const ridge = Math.max(0, hx - hz);
  const P = (x, z) => { if (gable) return mixN(eave, peak - 0.1, 1 - Math.abs(z) / hz); const t = 1 - Math.max(Math.abs(z) / hz, (Math.abs(x) - ridge) / Math.max(0.2, hx - ridge)); const s = clamp01(t); return eave + (peak - eave) * (s * 0.86 + 0.14 * s * s); };
  k.part("canopy", [0, eave + 0.25, 0], [hx, 0.3, hz], { cloth: true });
  const nx = far ? 4 : 16, nz = far ? 2 : 6;
  for (const flip of far ? [true] : [true, false]) {
    k.loft(Array.from({ length: nz + 1 }, (_, i) => Array.from({ length: nx + 1 }, (_, j) => { const x = mixN(-hx, hx, j / nx), z = mixN(-hz, hz, i / nz); return [x, P(x, z), z]; })), {
      flip,
      paintAt: (i, j) => { const edge = i === 0 || i === nz - 1 || j < 2 || j >= nx - 2, cream = !far && (striped ? Math.floor(j / 2) % 2 : style === 2 ? !edge : style === 5 && (j < 4 || j >= nx - 4)); if (cream) k.paint(0xf1eee4, 0.88, 0, { kind: K_CLOTH }); else k.paint(0xffffff, 0.88, 0, { tint: style === 4 && !far && edge ? 2 : 1, kind: K_CLOTH }); return true; },
      loose: (i, j) => (i === 0 || j === 0 || i === nz || j === nx ? 0 : 0.35),
    });
  }
  if (gable) { k.paint(style === 5 ? 0xf1eee4 : 0xffffff, 0.88, 0, { tint: style === 5 ? 0 : 2, kind: K_CLOTH }); for (const s of [-1, 1]) { const A = [s * hx, eave, hz], B = [s * hx, eave, -hz], C = [s * hx, peak - 0.1, 0]; k.tri(A, B, C); k.tri(A, C, B); } }
  if (!far) {
    if (style === 1 || style === 5) k.paint(0xffffff, 0.88, 0, { tint: 2, kind: K_CLOTH }); else if (style === 4) k.paint(0xffffff, 0.88, 0, { tint: 1, kind: K_CLOTH }); else k.paint(0xf1eee4, 0.88, 0, { kind: K_CLOTH });
    const N = 20, scal = (q) => gable ? 0.16 : 0.13 + 0.07 * Math.abs(Math.sin((q / N) * Math.PI * 10));
    for (const [ax, az, bx, bz] of [[-hx, hz, hx, hz], [hx, hz, hx, -hz], [hx, -hz, -hx, -hz], [-hx, -hz, -hx, hz]]) for (const flip of [false, true]) k.loft([1, 0].map((t) => Array.from({ length: N + 1 }, (_, q) => [mixN(ax, bx, q / N), eave - t * scal(q), mixN(az, bz, q / N)])), { flip, loose: (i) => (i ? 0 : 0.35) });
  }
  postFrame(k, hx, hz, eave, 0.026, far, { hex: 0xd9dde0, brace: 0.5, bags: true });
  if (far) return;
  k.part("bulbs", [0, eave - 0.2, 0], [hx, 0.15, hz], { hang: true }).small();
  for (const z of [-hz + 0.06, hz - 0.06]) for (let q = 0; q < 14; q++) {
    const t0 = q / 14, t1 = (q + 1) / 14, S = (t) => eave - 0.12 - Math.sin(((t * 2) % 1) * Math.PI) * 0.16;
    k.paint(0x1b1e21, 0.8).rod([mixN(-hx, hx, t0), S(t0), z], [mixN(-hx, hx, t1), S(Math.min(t1, 0.9999)), z], 0.005, 0.005, 3, { caps: false });
    lampOf(k, [0xffd08a, 0xffe6b8, 0xffb066][q % 3], 1.6).dome(mixN(-hx, hx, t0 + 0.5 / 14), S(t0 + 0.5 / 14) - 0.05, z, 0.036, { n: 5, m: 3, sy: 1.25 });
  }
  k.small(false);
}
const FLAG_CELLS = ["flagCheck", "flag27", "flagStripe", "flagSun", "flagGWR", "flagKRG", "flagDisc", "flagCross", "flagBWR", "flagApex", "flag7", "flagSash", "flagApex", "flag27", "flagSun", "flagSash"];
const FLAG_PLAIN = new Set(["flagCheck", "flagGWR", "flagKRG", "flagDisc", "flagCross", "flagBWR"]), FLAG_WORDS = new Set(["flag27", "flag7", "flagApex"]);
function modelFlagpole(k, w, h, d, variant, opt) {
  const H = clampN(h, 5, 8.5), cell = FLAG_CELLS[variant % FLAG_CELLS.length], tint = FLAG_PLAIN.has(cell) ? 0 : 1, nx = opt.far ? 3 : 14;
  k.part("pole", [0, H / 2, 0], [0.05, H / 2, 0.05], { off: 0.3 });
  k.paint(0xdfe3e6, 0.4, 0.4).rod([0, -0.4, 0], [0, H, 0], 0.045, 0.026, opt.far ? 4 : 8);
  if (!opt.far) { k.paint(0xd9a51a, 0.3, 0.6).dome(0, H + 0.04, 0, 0.055, { n: 8, m: 4 }); k.paint(0x6a7076, 0.5, 0.4).can(0, 0, 0, 0.09, 0.22, 8); }
  k.part("flag", [0.03, H - 0.62, 0], [0.9, 0.55, 0.1], { cloth: true, flag: true }).small(!opt.far);
  k.paint(0xffffff, 0.8, 0, { tint, kind: K_FLAG });
  const FL = 1.75, FH = 1.08;
  for (const flip of [false, true]) k.loft([H - 0.08 - FH, H - 0.08 - FH / 2, H - 0.08].map((y) => Array.from({ length: nx + 1 }, (_, q) => [0.03 + (q / nx) * FL, y, 0])), { flip, cell, loose: (i, j) => (j / nx), mirror: flip && FLAG_WORDS.has(cell) }); // a number reads from both sides
  k.small(false);
}
function modelBin(k, w, h, d, variant, opt) {
  k.part("bin", [0, 0.45, 0], [0.28, 0.45, 0.28], { main: true, off: 0.1, round: true });
  if (variant % 2 === 0) { k.paint(0x2f5a44, 0.7).can(0, 0, 0, 0.24, 0.84, opt.far ? 6 : 12, 0.28); if (opt.far) return; k.paint(0x22262a, 0.7).can(0, 0.80, 0, 0.295, 0.06, 12); k.paint(0x101214, 0.95).rod([0, 0.861, 0], [0, 0.865, 0], 0.24, 0.24, 12); k.paint(0xe9e6dd, 0.8).box(0.05, 0.88, 0.03, 0.16, 0.10, 0.14, { ry: 0.5, rx: 0.3 }); k.paint(0xb8281c, 0.7).can(-0.10, 0.84, -0.05, 0.035, 0.1, 7); return; }
  k.paint(0x31363b, 0.65).box(0, 0.48, 0, 0.52, 0.86, 0.56, { tx: 1.08, tz: 1.08 }); if (opt.far) return; k.paint(0xd9a51a, 0.6).box(0, 0.95, 0, 0.60, 0.07, 0.64, { tx: 0.9, tz: 0.86 }); darkOf(k); for (const s of [-1, 1]) k.rod([s * 0.2, 0.08, -0.28], [s * 0.26, 0.08, -0.28], 0.08, 0.08, 9);
}
function modelRopePost(k, w, h, d, variant, opt) {
  k.part("post", [0, 0.5, 0], [0.04, 0.5, 0.04], { off: 0.05, round: true });
  k.paint(0xe9ebec, 0.5).rod([0, -0.35, 0], [0, 1.0, 0], 0.03, 0.03, opt.far ? 4 : 8);
  if (!opt.far) { k.paint(0xb8281c, 0.5).can(0, 0.90, 0, 0.034, 0.10, 8); k.dome(0, 1.0, 0, 0.034, { n: 8, m: 2, t1: Math.PI / 2 }); }
}
/** Market tent, square plan with a pointed roof; the front (+Z) is open. */
function modelTent(k, w, h, d, variant, opt) {
  const hx = w / 2, hz = d / 2, H = clampN(h, 2.4, 4.2), eave = Math.min(2.25, H * 0.72), far = opt.far, n = far ? 1 : 6;
  k.part("canopy", [0, eave + 0.3, 0], [hx, 0.4, hz], { cloth: true });
  const faces = [[[-hx, hz], [hx, hz]], [[hx, hz], [hx, -hz]], [[hx, -hz], [-hx, -hz]], [[-hx, -hz], [-hx, hz]]];
  faces.forEach(([a, b], f) => {
    const R = [0, 0.35, 0.7, 1].slice(far ? 3 : 0).length, ts = far ? [0, 1] : [0, 0.35, 0.7, 1]; void R;
    const pt = (t, q) => { const s = 1 - t; return [mixN(a[0], b[0], q) * s, eave + (H - eave) * (t * 0.8 + t * t * 0.2), mixN(a[1], b[1], q) * s]; };
    for (const flip of far ? [false] : [false, true]) k.loft(ts.map((t) => Array.from({ length: n + 1 }, (_, q) => pt(t, q / n))), { flip, paintAt: () => { if (f % 2) k.paint(0xf1eee4, 0.88, 0, { kind: K_CLOTH }); else k.paint(0xffffff, 0.88, 0, { tint: 1, kind: K_CLOTH }); return true; }, loose: (i) => (i === 1 ? 0.3 : 0) });
    if (!far) { k.paint(f % 2 ? 0xffffff : 0xf1eee4, 0.88, 0, { tint: f % 2 ? 1 : 0, kind: K_CLOTH }); k.sheet([a[0], eave - 0.26, a[1]], [b[0], eave - 0.26, b[1]], [b[0], eave, b[1]], [a[0], eave, a[1]], null, [0.3, 0.3, 0, 0]); }
  });
  { k.paint(0xf1eee4, 0.9, 0, { kind: K_CLOTH }); k.sheet([hx - 0.02, 0.05, -hz + 0.02], [-hx + 0.02, 0.05, -hz + 0.02], [-hx + 0.02, eave, -hz + 0.02], [hx - 0.02, eave, -hz + 0.02], null, [0.25, 0.25, 0, 0]); }
  postFrame(k, hx, hz, eave, 0.028, far, { hex: 0xb9bfc4, brace: 0.35, bags: false });
  if (far) return;
  k.part("goods", [0, 0.6, -hz * 0.2], [hx * 0.7, 0.4, 0.35], { off: 0.2, table: true });
  k.paint(0x2a2e32, 0.8).box(0, 0.42, -hz * 0.2, w * 0.68, 0.84, 0.6); k.paint(0xe9e6dd, 0.6).box(0, 0.86, -hz * 0.2, w * 0.72, 0.04, 0.68);
  k.paint(0xffffff, 0.8).quad([-w * 0.3, 0.12, -hz * 0.2 + 0.305], [w * 0.3, 0.12, -hz * 0.2 + 0.305], [w * 0.3, 0.12 + w * 0.17, -hz * 0.2 + 0.305], [-w * 0.3, 0.12 + w * 0.17, -hz * 0.2 + 0.305], variant % 2 ? "tent1" : "tent0");
  k.small(); [0xb82420, 0x1e3046, 0xd9861f, 0xe8e4da, 0x24528a].forEach((c, q) => { k.paint(c, 0.9); for (let m = 0; m < 3; m++) k.box(-w * 0.27 + q * w * 0.135, 0.895 + m * 0.03, -hz * 0.2 + 0.05, 0.24, 0.028, 0.26, { ry: (m - 1) * 0.1 }); }); k.small(false);
}
/** Stall with a counter. Front (+Z) serves; menu board, sign, stock and a lit counter. */
function modelBooth(k, w, h, d, variant, opt) {
  const hx = w / 2, hz = d / 2, H = clampN(h, 2.3, 3.2), cell = BOOTHS[variant % BOOTHS.length], wall = RETAIL[cell][0];
  const height = H - 0.14;
  if (opt.far) {
    k.paint(wall, 0.7); for (const s of [-1, 1]) k.box(s * (hx - 0.03), height / 2, 0, 0.06, height, d - 0.05); k.box(0, height / 2, -hz + 0.03, w - 0.05, height, 0.05); k.box(0, 0.48, hz - 0.15, w - 0.12, 0.98, 0.30);
    k.paint(0xdfd9ca, 0.8).quad([-hx + 0.07, 0, -hz + 0.07], [hx - 0.07, 0, -hz + 0.07], [hx - 0.07, height, -hz + 0.07], [-hx + 0.07, height, -hz + 0.07]); k.paint(0xc9a26a, 0.6).box(0, 1.0, hz - 0.08, w, 0.05, 0.52);
    k.paint(0xf0ede4, 0.7).box(0, H - 0.09, 0.08, w + 0.16, 0.1, d + 0.36);
    k.paint(0xffffff, 0.5, 0, { kind: K_NIGHT, glow: 0.33 }).quad([-hx, H - 0.45, hz + 0.275], [hx, H - 0.45, hz + 0.275], [hx, H + 0.05, hz + 0.275], [-hx, H + 0.05, hz + 0.275], cell); return;
  }
  const sheet = (name, x, y, z, sx, sy, sz, hex, o) => { k.part(name, [x, y, z], [sx / 2, sy / 2, sz / 2], o); k.paint(hex, 0.7).box(x, y, z, sx, sy, sz); };
  sheet("left", -hx + 0.03, height / 2, 0, 0.05, height, d - 0.05, wall, { off: 0.3, panel: true, n: [-1, 0, 0] });
  sheet("right", hx - 0.03, height / 2, 0, 0.05, height, d - 0.05, wall, { off: 0.3, panel: true, n: [1, 0, 0] });
  sheet("back", 0, height / 2, -hz + 0.03, w - 0.05, height, 0.05, wall, { main: true, off: 0.4, panel: true, n: [0, 0, -1] });
  k.paint(cell === "merch" ? 0x4b515a : 0xd9d0be, 0.8).box(0, height / 2, -hz + 0.06, w - 0.12, height - 0.018, 0.01);
  k.part("roof", [0, H - 0.08, 0.1], [hx + 0.1, 0.1, hz + 0.2], { off: 0.35 }); k.paint(0xf0ede4, 0.7).box(0, H - 0.09, 0.08, w + 0.16, 0.1, d + 0.36, { tz: 0.96 });
  lampOf(k, 0xffe6b8, 1.0).box(0, H - 0.155, hz * 0.4, w * 0.7, 0.03, 0.08);
  k.part("sign", [0, H - 0.22, hz + 0.27], [hx, 0.25, 0.04], { off: 0.2, panel: true, n: [0, 0, 1] });
  k.paint(0x2a2e32, 0.6).box(0, H - 0.2, hz + 0.25, w + 0.1, 0.54, 0.04); k.paint(0xffffff, 0.5, 0, { kind: K_NIGHT, glow: 0.33 }).quad([-hx, H - 0.45, hz + 0.275], [hx, H - 0.45, hz + 0.275], [hx, H + 0.05, hz + 0.275], [-hx, H + 0.05, hz + 0.275], cell);
  k.part("counter", [0, 0.52, hz - 0.12], [hx, 0.52, 0.25], { main: true, off: 0.45 }); k.paint(wall, 0.65).box(0, 0.48, hz - 0.15, w - 0.12, 0.98, 0.30); k.paint(0xc9a26a, 0.6).box(0, 1.0, hz - 0.08, w, 0.05, 0.52);
  k.paint(0x292d33).box(0, 0.104, hz + 0.012, w - 0.12, 0.20, 0.032);
  k.paint(0xf0ede4).box(0, 0.835, hz + 0.011, w - 0.12, 0.047, 0.03);
  outfitBooth(k, FOOD, cell, hx, hz, H, variant, K_NIGHT);
}
/** Food truck: serving hatch on +Z, nose toward +X (or -X when mirrored). */
function modelFoodTruck(k, w, h, d, variant, opt) {
  const m = opt.flip ? -1 : 1, L = w, W = d, H = clampN(h, 2.7, 3.3), cell = TRUCKS[variant % TRUCKS.length], hexB = RETAIL[cell][0], boxZ1 = L / 2 - 1.25;
  k.at(0, 0, 0, -m * Math.PI / 2);
  // The staff stand on a 645 mm deck. Carry the opening up to their caps.
  const arches = [{ z: L / 2 - 0.95, r: 0.44, y: 0.36 }, { z: -L / 2 + 1.35, r: 0.44, y: 0.36 }], hz0 = -L / 2 + 1.1, hz1 = boxZ1 - 0.55, C0 = 1.12, C1 = 2.438;
  const pts = [[-L / 2, H - 0.1], [-L / 2 + 0.1, H], [boxZ1 - 0.1, H], [boxZ1, H - 0.12], [boxZ1 + 0.02, 2.12], [boxZ1 + 0.28, 2.06], [L / 2 - 0.38, 1.22], [L / 2 - 0.06, 1.06], [L / 2, 0.84]];
  const zs = bodyStations(-L / 2, L / 2, opt.far ? pts.map((q) => q[0]) : [...pts.map((q) => q[0]), hz0, hz1, boxZ1 + 0.36, boxZ1 + 0.85], opt.far ? [] : arches, opt.far ? 9 : 0.6), top = outline(pts), bot = archBottom(0.40, arches);
  for (const s of [m, -m]) k.part(s === m ? "serve" : "off", [s * (W / 2 - 0.05), 1.6, (hz0 + hz1) / 2], [(hz1 - hz0) / 2, 1.1, 0.05], { off: 0.5, panel: true, n: [s, 0, 0] });
  k.shell({
    zs, top, bot, hw: (y, z) => W / 2 - 0.05 - (z > boxZ1 ? 0.06 + (z - boxZ1) * 0.07 : 0), rows: opt.far ? [0, C0, C1, 9] : [0, 0.60, 0.98, C0, C1, C1 + 0.105, 9], ch: 0.1,
    side: (s, z, r) => {
      const inBox = z > hz0 && z < hz1; k.use(inBox && !opt.far ? (s === m ? "serve" : "off") : "body");
      const row = opt.far ? [0, 3, 5][r] : r;
      if (s === m && inBox && row === 3) { if (opt.far) { k.paint(0xffdfae, 0.8, 0, { kind: K_NIGHT, glow: 0.5 }); return true; } return false; }
      if (z > boxZ1 + 0.3 && z < boxZ1 + 0.95 && row === 3) { glassOf(k); return true; }
      if (row === 2) { k.paint(0xf0ede4, 0.45); return true; }
      k.paint(row >= 5 ? 0xf0ede4 : hexB, 0.42); return true;
    },
    rim: (z, y, sl, j) => { k.use("body"); if (j === -1) { darkOf(k); return true; } if (sl < -0.9 && z > boxZ1 + 0.2 && y > 1.2 && z < L / 2 - 0.3) glassOf(k); else k.paint(z > boxZ1 + 0.01 ? hexB : 0xf0ede4, 0.45); return true; },
  });
  k.use("body");
  const zc = (hz0 + hz1) / 2, a = zc + m * 1.12, b = zc - m * 1.12, face = m * 0.65;
  const sign = () => k.paint(0xffffff, 0.5, 0, { kind: K_NIGHT, glow: 0.33 })
    .quad([face, H - 0.02, a], [face, H - 0.02, b], [face, H + 0.52, b], [face, H + 0.52, a], cell);
  if (opt.far) {
    // At long range spend each axle's inner faces on the silhouette above it.
    darkOf(k); for (const axle of arches) k.box(0, 0.36, axle.z, W - 0.06, 0.7, 0.7);
    const x = m * (W / 2 + 0.92), lip = C1 + 0.101;
    k.paint(hexB, 0.85).sheet([m, C1 + 0.197, hz0], [x, lip, hz0], [x, lip, hz1], [m, C1 + 0.197, hz1]);
    k.sheet([x, C1, hz0], [x, C1, hz1], [x, lip, hz1], [x, lip, hz0]);
    k.paint(0x2a2e32, 0.6).box(m * 0.62, H + 0.25, zc, 0.05, 0.6, 2.3);
    sign();
    k.home();
    return;
  }
  for (const a of arches) { k.paint(0x0c0d0e, 0.95).box(0, 0.46, a.z, W - 0.4, 0.6, 0.84); for (const s of [-1, 1]) k.wheel(s * (W / 2 - 0.18), 0.36, a.z, 0.24, s, { n: 14, dual: a.z < 0 }); }
  k.paint(0x2a2e32, 0.6, 0.2).box(0, 0.50, L / 2 + 0.01, W * 0.86, 0.2, 0.14); k.paint(0xdfe6ea, 0.12, 0.1); for (const s of [-1, 1]) k.rod([s * (W / 2 - 0.34), 0.80, L / 2 - 0.06], [s * (W / 2 - 0.34), 0.80, L / 2 + 0.012], 0.10, 0.10, 10); k.paint(0x8d1210, 0.3); for (const s of [-1, 1]) k.box(s * (W / 2 - 0.2), 0.95, -L / 2 - 0.01, 0.14, 0.26, 0.03);
  // Clad the inside of the box. A single flat headliner meets both
  // bulkheads, hiding the open seam under the rounded outer roof.
  const inner = W / 2 - 0.05, ceiling = H - 0.10;
  k.paint(0xd6dadc, 0.5, 0.2).box(-m * (W / 2 - 0.16), (0.62 + ceiling) / 2, zc, 0.04, H - 0.72, hz1 - hz0);
  for (const z of [hz0, hz1]) k.box(0, (0.62 + ceiling) / 2, z, 2 * inner - 0.006, H - 0.72, 0.03);
  k.quad([-inner, ceiling, hz0], [inner, ceiling, hz0], [inner, ceiling, hz1], [-inner, ceiling, hz1]);
  const side = m * (inner - 0.003), front = m > 0 ? hz0 : hz1, back = m > 0 ? hz1 : hz0;
  k.quad([side, C1, front], [side, C1, back], [side, ceiling, back], [side, ceiling, front]);
  k.paint(0x8e959b, 0.35, 0.6).box(-m * (W / 2 - 0.44), 1.0, zc, 0.5, 0.8, hz1 - hz0 - 0.2);
  k.paint(0x3a3f45, 0.5, 0.5).box(-m * (W / 2 - 0.42), 2.2, zc, 0.5, 0.35, (hz1 - hz0) * 0.6, { tx: 0.6 });
  k.paint(0x6a5a48, 0.8).box(0, 0.62, zc, W - 0.24, 0.05, hz1 - hz0);
  lampOf(k, 0xffe2ae, 1.3).box(0, H - 0.12, zc, 0.16, 0.04, (hz1 - hz0) * 0.8);
  truckGalley(k, FOOD, cell, m, W);
  k.part("shelf", [m * (W / 2 + 0.14), C0 - 0.02, (hz0 + hz1) / 2], [0.2, 0.05, (hz1 - hz0) / 2], { off: 0.25 }); steelOf(k).box(m * (W / 2 + 0.13), C0 - 0.02, (hz0 + hz1) / 2, 0.38, 0.04, hz1 - hz0 + 0.1); for (const z of [hz0 + 0.2, hz1 - 0.2]) k.rod([m * (W / 2 - 0.04), C0 - 0.34, z], [m * (W / 2 + 0.28), C0 - 0.04, z], 0.014, 0.014, 4);
  k.small(); truckOrder(k, FOOD, cell, m, W, C0); k.small(false);
  k.part("flap", [m * (W / 2 + 0.35), C1 + 0.18, (hz0 + hz1) / 2], [0.45, 0.06, (hz1 - hz0) / 2], { cloth: true });
  { const n = Math.max(6, Math.round((hz1 - hz0) / 0.34)), xa = m * (W / 2 - 0.02), xb = m * (W / 2 + 0.92), ya = C1 + 0.197, yb2 = C1 + 0.101; for (let q = 0; q < n; q++) { const z0 = mixN(hz0 - 0.06, hz1 + 0.06, q / n), z1 = mixN(hz0 - 0.06, hz1 + 0.06, (q + 1) / n); k.paint(q % 2 ? 0xf1eee4 : hexB, 0.85, 0, { kind: K_CLOTH }); k.sheet([xa, ya, z0], [xb, yb2, z0], [xb, yb2, z1], [xa, ya, z1], null, [0, 0.4, 0.4, 0]); k.sheet([xb, yb2 - 0.101, z0], [xb, yb2 - 0.101, z1], [xb, yb2, z1], [xb, yb2, z0], null, [0.5, 0.5, 0.4, 0.4]); } }
  k.use("body"); steelOf(k); for (const z of [hz0, hz1]) k.rod([m * (W / 2 - 0.02), C1 - 0.3, z], [m * (W / 2 + 0.9), C1 + 0.101, z], 0.012, 0.012, 4);
  k.part("sign", [m * 0.62, H + 0.25, zc], [(hz1 - hz0) / 2, 0.26, 0.06], { off: 0.25, panel: true, n: [m, 0, 0] });
  k.paint(0x2a2e32, 0.6).box(m * 0.62, H + 0.25, zc, 0.05, 0.6, 2.3);
  sign();
  k.use("body"); { const x = m * (W / 2 - 0.045), zc = -L / 2 + 0.55, a = zc + m * 0.36, b = zc - m * 0.36; k.paint(0xffffff, 0.7, 0, { kind: K_NIGHT, glow: 0.275 }).quad([x, 1.24, a], [x, 1.24, b], [x, 1.96, b], [x, 1.96, a], cell + "Menu"); }
  k.use("serve");
  // Raised service surface over the crew's deck. The low collection
  // ledge and the moving cashier's entire end of the hatch stay open.
  const run = hz1 + 0.48;
  k.paint(hexB, 0.6).box(m * (inner - 0.071), 1.266, hz1 - run / 2, 0.142, 0.292, run);
  steelOf(k).box(m * (inner - 0.101), 1.426, hz1 - run / 2, 0.208, 0.028, run);
  k.paint(0xffffff, 0.66, 0, { kind: K_NIGHT, glow: 0.18 });
  for (const [center, tile] of [[-1.025, "collect"], [0.20, "order"]]) {
    const x = m * (W / 2 - 0.043), a = center + m * 0.212, b = center - m * 0.212;
    k.quad([x, 0.823, a], [x, 0.823, b], [x, 0.958, b], [x, 0.958, a], tile);
  }
  k.use("body");
  k.paint(0x8e959b, 0.4, 0.6).can(-m * 0.5, H, -L / 2 + 1.0, 0.14, 0.34, 9); k.can(-m * 0.5, H + 0.34, -L / 2 + 1.0, 0.2, 0.05, 9);
  k.home();
}
/** Outside broadcast truck: cab at the nose, box body, dish and a short mast on the roof. */
function modelTvTruck(k, w, h, d, variant, opt) {
  const m = opt.flip ? -1 : 1, L = w, W = d, H = clampN(h - 0.35, 2.7, 3.35), boxZ1 = L / 2 - 1.75;
  k.at(0, 0, 0, -m * Math.PI / 2);
  const arches = [{ z: L / 2 - 1.05, r: 0.50, y: 0.44 }, { z: -L / 2 + 1.7, r: 0.50, y: 0.44 }];
  k.shell({ zs: bodyStations(-L / 2, boxZ1, opt.far ? [] : [-1.2, 1.1], opt.far ? [] : arches.slice(1), opt.far ? 9 : 0.9), top: () => H, bot: archBottom(0.62, arches.slice(1)), hw: () => W / 2 - 0.04, rows: opt.far ? [0, 1.1, 9] : [0, 0.9, 1.1, 1.24, 2.2, 9], ch: 0.08,
    side: (s, z, r) => { k.use("body"); if ((opt.far ? r === 0 : r === 1)) k.paint(0xc8281f, 0.4); else k.paint(r === 0 ? 0x5a6167 : 0xe9ecee, 0.4); return true; }, rim: (z, y, sl, j) => { k.use("body"); if (j === -1) darkOf(k); else k.paint(0xdfe3e6, 0.45); return true; } });
  const ct = outline([[boxZ1 + 0.1, 2.36], [boxZ1 + 0.35, 2.44], [L / 2 - 0.62, 2.38], [L / 2 - 0.12, 1.30], [L / 2, 1.06]]);
  k.shell({ zs: bodyStations(boxZ1 + 0.1, L / 2, [boxZ1 + 0.35, L / 2 - 0.62, L / 2 - 0.12, boxZ1 + 0.5, boxZ1 + 1.12], opt.far ? [] : arches.slice(0, 1), opt.far ? 9 : 0.6), top: ct, bot: archBottom(0.46, arches.slice(0, 1)), hw: (y, z) => W / 2 - 0.10 - Math.max(0, z - L / 2 + 0.6) * 0.12, rows: [0, 1.36, 2.12, 9], ch: 0.09,
    side: (s, z, r) => { k.use("body"); if (r === 1 && z > boxZ1 + 0.5 && z < boxZ1 + 1.12) glassOf(k); else k.paint(0xe9ecee, 0.38); return true; }, rim: (z, y, sl, j) => { k.use("body"); if (j === -1) darkOf(k); else if (sl < -1.2 && y > 1.35 && y < 2.3) glassOf(k); else k.paint(0xe9ecee, 0.38); return true; } });
  k.use("body"); darkOf(k).box(0, 0.62, 0, W * 0.5, 0.2, L * 0.94);
  for (const a of arches) { if (!opt.far) k.paint(0x0c0d0e, 0.95).box(0, 0.52, a.z, W - 0.44, 0.7, 0.98); for (const s of [-1, 1]) opt.far ? darkOf(k).box(s * (W / 2 - 0.16), 0.44, a.z, 0.26, 0.86, 0.86) : k.wheel(s * (W / 2 - 0.2), 0.44, a.z, 0.27, s, { dual: a.z < 0 }); }
  for (const s of [-1, 1]) { const x = s * (W / 2 - 0.032), zc = (-L / 2 + boxZ1) / 2, a = zc + s * 1.5, b = zc - s * 1.5; k.paint(0xffffff, 0.45).quad([x, 1.42, a], [x, 1.42, b], [x, 2.16, b], [x, 2.16, a], "tv"); }
  k.part("dish", [0, H + 0.55, -L / 2 + 1.7], [0.7, 0.6, 0.6], { off: 0.35 });
  steelOf(k).can(0, H, -L / 2 + 1.7, 0.09, 0.42, 8); k.at(0, 0, 0, -m * Math.PI / 2); k._m = k._m.multiply(new THREE.Matrix4().compose(new THREE.Vector3(0, H + 0.52, -L / 2 + 1.7), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.9, 0.5, 0, "YXZ")), new THREE.Vector3(1, 1, 1)));
  k.paint(0xf0f2f3, 0.5).dome(0, 0.75, 0, 1.0, { t0: Math.PI * 0.74, t1: Math.PI, n: opt.far ? 8 : 16, m: opt.far ? 1 : 3, inner: true });
  if (!opt.far) { steelOf(k); for (let q = 0; q < 3; q++) { const a = q * 2.094; k.rod([Math.cos(a) * 0.6, 0.02, Math.sin(a) * 0.6], [0, 0.42, 0], 0.012, 0.012, 4); } k.can(0, 0.36, 0, 0.05, 0.12, 7); }
  k.at(0, 0, 0, -m * Math.PI / 2);
  k.part("mast", [0.6, H + 0.8, boxZ1 - 0.5], [0.08, 0.8, 0.08], { off: 0.3 }); steelOf(k).can(0.6, H, boxZ1 - 0.5, 0.045, 1.5, 6, 0.03); if (!opt.far) { k.paint(0x2a2e32, 0.5).box(0.6, H + 1.6, boxZ1 - 0.5, 0.2, 0.2, 0.34); k.paint(0xdfe3e6, 0.5).box(-0.4, H + 0.12, boxZ1 - 1.6, 0.9, 0.24, 1.2, { tx: 0.92, tz: 0.92 }); }
  k.use("body");
  if (!opt.far) { k.paint(0x2a2e32, 0.6, 0.2).box(0, 0.62, L / 2 + 0.01, W * 0.86, 0.24, 0.14); k.paint(0xdfe6ea, 0.12, 0.1); for (const s of [-1, 1]) k.box(s * (W / 2 - 0.36), 0.92, L / 2 - 0.02, 0.34, 0.16, 0.08); k.paint(0x8d1210, 0.3); for (const s of [-1, 1]) k.box(s * (W / 2 - 0.2), 1.0, -L / 2 - 0.01, 0.12, 0.3, 0.03); }
  k.home();
}
function modelRestroom(k, w, h, d, variant, opt) {
  const hx = clampN(w, 1.0, 1.4) / 2, hz = clampN(d, 1.0, 1.4) / 2, H = clampN(h, 2.1, 2.5), hex = variant % 2 ? 0x2a6b8f : 0x3a7a5a;
  k.part("cab", [0, H / 2, 0], [hx, H / 2, hz], { main: true, off: 0.12, tall: true });
  k.paint(hex, 0.6).box(0, H * 0.46, -0.02, hx * 2 - 0.06, H * 0.9, hz * 2 - 0.08); k.paint(0xe9edf0, 0.6).box(0, H - 0.06, 0, hx * 2 + 0.06, 0.14, hz * 2 + 0.06, { tx: 0.86, tz: 0.8 });
  if (opt.far) return;
  k.paint(0x24282c, 0.8).box(0, 0.06, 0, hx * 2, 0.12, hz * 2);
  k.paint(0xe9edf0, 0.6); for (const s of [-1, 1]) { k.box(s * (hx - 0.02), H * 0.47, hz - 0.03, 0.06, H * 0.9, 0.06); k.box(s * (hx - 0.02), H * 0.47, -hz + 0.03, 0.06, H * 0.9, 0.06); }
  for (let q = 0; q < 4; q++) for (const s of [-1, 1]) k.paint(0x1b1e21, 0.8).box(s * (hx - 0.028), H - 0.34 - q * 0.05, 0, 0.012, 0.02, 0.6);
  k.part("wcdoor", [0, H * 0.46, hz], [hx - 0.1, H * 0.4, 0.03], { off: 0.3, panel: true, n: [0, 0, 1] });
  k.paint(hex, 0.5).box(0, H * 0.47, hz - 0.035, hx * 2 - 0.16, H * 0.82, 0.04); k.paint(0xffffff, 0.6).quad([-0.18, H * 0.62, hz - 0.013], [0.18, H * 0.62, hz - 0.013], [0.18, H * 0.62 + 0.36, hz - 0.013], [-0.18, H * 0.62 + 0.36, hz - 0.013], "toilet");
  k.paint(0x24282c, 0.5).box(hx - 0.18, H * 0.45, hz, 0.05, 0.14, 0.05); k.paint(variant % 3 ? 0x2fa84f : 0xc8281f, 0.6).box(hx - 0.18, H * 0.53, hz - 0.01, 0.07, 0.04, 0.02);
}
function modelUmbrella(k, w, h, d, variant, opt) {
  const R = clampN(Math.min(w, d) / 2, 1.0, 1.5), H = clampN(h, 2.2, 2.6), n = opt.far ? 8 : 16;
  k.part("canopy", [0, H - 0.25, 0], [R, 0.3, R], { cloth: true });
  const ring = (t, y) => Array.from({ length: n }, (_, q) => { const a = (q / n) * TAU; const rr = R * t * (t > 0.9 && !opt.far ? (q % 2 ? 0.965 : 1) : 1); return [Math.cos(a) * rr, y, Math.sin(a) * rr]; });
  for (const flip of opt.far ? [true] : [true, false]) k.loft([ring(1, H - 0.46), ring(0.55, H - 0.16), ring(0.02, H)], { flip: !flip, closed: true, paintAt: (i, j) => { if ((opt.far ? j : Math.floor(j / 2)) % 2) k.paint(0xf1eee4, 0.88, 0, { kind: K_CLOTH }); else k.paint(0xffffff, 0.88, 0, { tint: 1, kind: K_CLOTH }); return true; }, loose: (i) => (i ? 0 : 0.25) });
  k.part("pole", [0, H / 2, 0], [0.04, H / 2, 0.04], { off: 0.25 }); k.paint(0xe9ebec, 0.45, 0.3).can(0, 0.05, 0, 0.025, H, opt.far ? 4 : 7);
  if (opt.far) { k.paint(0xe9e6dd, 0.6).rod([0, 0.72, 0], [0, 0.75, 0], 0.5, 0.5, 8); return; }
  k.paint(0x3a3f45, 0.7).can(0, 0, 0, 0.27, 0.09, 12, 0.24);
  k.part("table", [0, 0.6, 0], [0.55, 0.16, 0.55], { main: true, off: 0.2, table: true }); k.paint(0xe9e6dd, 0.5).rod([0, 0.725, 0], [0, 0.755, 0], 0.55, 0.55, 18); steelOf(k); for (let q = 0; q < 3; q++) { const a = q * 2.094 + 0.4; k.rod([Math.cos(a) * 0.14, 0.73, Math.sin(a) * 0.14], [Math.cos(a) * 0.42, -0.25, Math.sin(a) * 0.42], 0.016, 0.016, 5, { caps: false }); }
  k.part("ware0", [0, 0.8, 0], [0.4, 0.06, 0.4], { scatter: true }).small(); FOOD.plate(k, 0.28, 0.756, 0.10, variant % 3); FOOD.plate(k, -0.26, 0.756, -0.14, (variant + 1) % 3, 1); FOOD.cup(k, 0.05, 0.756, 0.34); FOOD.cup(k, -0.12, 0.756, 0.3, 0x1f4a72); k.small(false);
  for (let q = 0; q < 4; q++) { const a = q * 1.571 + 0.785, x = Math.cos(a) * 0.86, z = Math.sin(a) * 0.86; k.part("stool" + q, [x, 0.25, z], [0.18, 0.24, 0.18], { off: 0.1, round: true }); k.paint(0xffffff, 0.55, 0, { tint: 2 }).rod([x, 0.44, z], [x, 0.475, z], 0.17, 0.17, 10); steelOf(k).rod([x, 0.44, z], [x, -0.2, z], 0.022, 0.022, 5, { caps: false }); k.rod([x, 0.0, z], [x, 0.02, z], 0.15, 0.13, 9); }
}
/** Dome or ridge tent for sleeping in. */
function modelSmallTent(k, w, h, d, variant, opt) {
  const hx = w / 2, hz = d / 2, H = clampN(h, 1.0, 1.7), n = opt.far ? 8 : 12, m = opt.far ? 3 : 5;
  k.part("canopy", [0, H * 0.4, 0], [hx, H / 2, hz], { cloth: true });
  k.paint(0xffffff, 0.8, 0, { tint: 1, kind: K_CLOTH });
  if (variant === 2) { // tunnel: hoops along the length, ends rounded off, the awning end open
    const Lz = [-1, -0.82, -0.45, 0, 0.45, 0.86], R = [0.30, 0.78, 0.97, 1, 0.94, 0.86], a = opt.far ? 5 : 9;
    k.loft(Lz.map((z, i) => Array.from({ length: a }, (_, q) => { const t = (q / (a - 1)) * Math.PI; return [Math.cos(t) * hx * 0.94 * mixN(1, R[i], 0.6), Math.sin(t) * H * 0.98 * R[i] - (q % (a - 1) ? 0 : 0.1), z * hz]; })), { paintAt: (i) => { k.paint(0xffffff, 0.8, 0, { tint: i === 2 || i === 0 ? 2 : 1, kind: K_CLOTH }); return true; }, loose: (i, j) => (i > 0 && i < 5 && j % (a - 1) ? 0.3 : 0) });
    k.paint(0xffffff, 0.8, 0, { tint: 1, kind: K_CLOTH }); const arc = (z, r, q, y = 1) => { const t = (q / 6) * Math.PI; return [Math.cos(t) * hx * 0.94 * mixN(1, r, 0.6), Math.sin(t) * H * 0.98 * r * y - (q % 6 ? 0 : 0.1), z * hz]; };
    for (let q = 0; q < 6; q++) { k.tri([0, 0, -hz], arc(-1, 0.30, q + 1), arc(-1, 0.30, q)); k.paint(0x2b2f35, 0.9, 0, { kind: K_CLOTH }); k.tri([0, 0, hz * 0.84], arc(0.84, 0.85, q), arc(0.84, 0.85, q + 1)); k.paint(0xffffff, 0.8, 0, { tint: 1, kind: K_CLOTH }); }
  } else if (variant === 3) { // bell tent: low wall, one pole, a pointed roof
    const wall = H * 0.30, ring = (r, y) => Array.from({ length: n }, (_, q) => { const a = (q / n) * TAU; return [Math.cos(a) * hx * r, y, Math.sin(a) * hz * r]; });
    k.loft([ring(0.96, -0.1), ring(0.98, wall), ring(0.56, H * 0.60), ring(0.24, H * 0.86), ring(0.02, H * 1.0)], { closed: true, flip: true, paintAt: (i, j) => { const front = Math.abs(j + 0.5 - n * 0.25) < n * 0.09; if (front && i < 2) k.paint(0x2b2f35, 0.9, 0, { kind: K_CLOTH }); else if (i === 0) k.paint(0xffffff, 0.85, 0, { tint: 1, kind: K_CLOTH }); else k.paint(0xe6dcc2, 0.88, 0, { kind: K_CLOTH }); return true; }, loose: (i) => (i > 1 && i < 4 ? 0.3 : 0) });
    if (!opt.far) { k.part("pole", [0, H * 0.5, 0], [0.03, H / 2, 0.03], { off: 0.2, falls: true }); woodOf(k).rod([0, -0.1, 0], [0, H + 0.12, 0], 0.02, 0.02, 5); }
  } else if (variant % 2 === 0) {
    k.loft(Array.from({ length: m + 1 }, (_, i) => { const t = (i / m) * Math.PI * 0.5; return Array.from({ length: n }, (_, q) => { const a = (q / n) * TAU, c = Math.pow(Math.cos(t), 0.75); const sq = 1 / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)), 0.80); return [Math.cos(a) * c * hx * mixN(sq, 1, 0.4) * 0.92, Math.sin(t) * H - (i ? 0 : 0.12), Math.sin(a) * c * hz * mixN(sq, 1, 0.4) * 0.92]; }); }), { closed: true, flip: true, paintAt: (i, j) => { const front = Math.abs(j + 0.5 - n * 0.25) < n * 0.10; if (front && i < m - 2) k.paint(0x2b2f35, 0.9, 0, { kind: K_CLOTH }); else k.paint(0xffffff, 0.8, 0, { tint: i > m - (opt.far ? 2 : 3) ? 2 : 1, kind: K_CLOTH }); return true; }, loose: (i) => (i && i < m ? 0.35 : 0) });
  } else {
    for (const s of [-1, 1]) k.loft([0, 0.5, 1].map((t) => Array.from({ length: 5 }, (_, q) => [s * hx * (1 - t) * (1 - 0.12 * Math.sin(t * Math.PI)), H * t - (t ? 0.05 * Math.sin((q / 4) * Math.PI) : 0.1), mixN(-hz, hz, q / 4)])), { flip: s > 0, loose: (i, j) => (i === 1 && j % 4 ? 0.4 : 0) });
    k.tri([-hx, -0.1, -hz], [0, H, -hz], [hx, -0.1, -hz]); k.paint(0x2b2f35, 0.9, 0, { kind: K_CLOTH }); k.tri([-hx * 0.92, -0.1, hz - 0.02], [hx * 0.92, -0.1, hz - 0.02], [0, H - 0.08, hz - 0.02]);
  }
  if (opt.far) return;
  k.part("ropes", [0, 0.3, 0], [hx, 0.3, hz], { hang: true }).small(); k.paint(0xd9d3c4, 0.8);
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { k.rod([x * hx * 0.7, H * 0.55, z * hz * 0.7], [x * (hx + 0.45), 0.02, z * (hz + 0.35)], 0.006, 0.006, 3, { caps: false }); k.rod([x * (hx + 0.45), -0.15, z * (hz + 0.35)], [x * (hx + 0.43), 0.10, z * (hz + 0.34)], 0.010, 0.010, 4); }
  k.small(false);
}
/** Inflatable pool: fat rings one on the other, water, a toy or two. A hit lets the air out and the water with it. */
function modelPool(k, w, h, d, variant, opt) {
  const n = opt.far ? 12 : k.fine ? 36 : 22, m = opt.far ? 3 : 7, rings = 3, r = h / 2 / rings + 0.012, R = Math.min(w, d) / 2 - r;
  const skins = [[1, 0, 1], [0xf2efe6, 1, 0xf2efe6], [2, 0xf2efe6, 1]][variant % 3];
  for (let q = 0; q < rings; q++) {
    k.part("ring" + q, [0, r + q * r * 1.9, 0], [w / 2, r, d / 2], { cloth: true });
    const c = skins[q], skin = () => (c === 0 ? k.paint(0x2f8fb0, 0.28, 0, { kind: K_CLOTH }) : c < 9 ? k.paint(0xffffff, 0.28, 0, { tint: c, kind: K_CLOTH }) : k.paint(c, 0.28, 0, { kind: K_CLOTH }));
    skin();
    const y0 = r + q * r * 1.9, tube = Array.from({ length: m }, (_, i) => { const t = (i / m) * TAU, rr = R + Math.cos(t) * r * 1.12, y = y0 + Math.sin(t) * r; return Array.from({ length: n }, (_, j) => { const a = (j / n) * TAU, puff = opt.far ? 1 : k.fine ? 1 + 0.004 * Math.cos(j * Math.PI * 0.5) : 1 + 0.012 * Math.cos(j * Math.PI); return [Math.cos(a) * rr * puff, y, Math.sin(a) * rr * puff]; }); });
    k.loft([...tube, tube[0]], { closed: true, flip: true });
    // the floor, for when the water is gone
    if (q === 0 && !opt.far) k.paint(0x8fd0e0, 0.4, 0, { kind: K_CLOTH }).loft([0.001, 0.5, 1].map((t) => Array.from({ length: n }, (_, j) => { const a = (j / n) * TAU; return [Math.cos(a) * R * t, 0.035, Math.sin(a) * R * t]; })), { closed: true });
  }
  const level = h * 0.70;
  k.part("water", [0, level, 0], [R - r, 0.03, R - r], { glass: true });
  k.paint(0x5fc4d8, 0.05, 0.12, { kind: K_CLOTH });
  k.loft([0.001, 0.55, 1].map((t) => Array.from({ length: n }, (_, j) => { const a = (j / n) * TAU; return [Math.cos(a) * (R - r * 0.5) * t, level, Math.sin(a) * (R - r * 0.5) * t]; })), { closed: true, loose: (i) => (i === 1 ? 0.35 : 0.1) });
  if (opt.far) return;
  k.part("duck", [0.32, level + 0.06, -0.2], [0.09, 0.08, 0.09], { scatter: true }).small();
  k.paint(0xf2c230, 0.4).dome(0.32, level + 0.045, -0.2, 0.085, { sy: 0.75, sz: 1.2, n: 8, m: 5 }); k.dome(0.32, level + 0.135, -0.14, 0.05, { n: 7, m: 4 }); k.paint(0xd9641f, 0.5).box(0.32, level + 0.13, -0.085, 0.035, 0.015, 0.04);
  k.part("ball", [-0.35, level + 0.10, 0.25], [0.14, 0.14, 0.14], { scatter: true, round: true });
  for (let q = 0; q < 6; q++) { if (q % 2) k.paint(0xf2efe6, 0.4); else k.paint(0xffffff, 0.4, 0, { tint: 1 }); const a0 = (q / 6) * TAU, a1 = ((q + 1) / 6) * TAU; k.loft([0, 1, 2, 3, 4, 5].map((i) => { const t = (i / 5) * Math.PI; return [0, 0.5, 1].map((s) => { const a = mixN(a0, a1, s); return [-0.35 + Math.sin(t) * Math.cos(a) * 0.14, level + 0.10 + Math.cos(t) * 0.14, 0.25 + Math.sin(t) * Math.sin(a) * 0.14]; }); })); }
  // What splashes out, folded away until it bursts: drops and strings of water, each drawn out along its flight (+Y).
  for (let q = 0; q < 22; q++) {
    const a = q * 2.399, out = 0.20 + 0.4 * hash01(q * 5.3), x = Math.cos(a) * out, z = Math.sin(a) * out;
    k.part("splash" + q, [x, level, z], [0.12, 0.12, 0.12], { burst: true });
    for (let e = 0; e < 26; e++) {
      const u = (n) => hash01(q * 17.1 + e * 3.7 + n * 9.1), b = u(1) * TAU, s = 0.17 * u(2), y = level + (u(3) - 0.5) * 0.44, r = 0.0035 + 0.014 * u(4) ** 3, l = r * (2.2 + 4 * u(5));
      const px = x + Math.cos(b) * s, pz = z + Math.sin(b) * s;
      k.paint([0xeef7f8, 0xb4d0d8, 0x86abb6][Math.floor(u(6) * 3) % 3], 0.02, 0); k.rod([px, y, pz], [px, y + r * 1.2, pz], r, 0, 3, { caps: false }); k.rod([px, y - l, pz], [px, y, pz], 0, r, 3, { caps: false });
    }
  }
  k.small(false);
}
// ---- things people bring along. Rugs, beanbags and windbreaks are cloth: a car goes through them and they give way
// (see update). The heavy ones come from the layout, with a collider each.
function modelRug(k, w, h, d, variant, opt) {
  k.part("rug", [0, 0.02, 0], [w / 2, 0.02, d / 2], { off: 0.12, light: true });
  k.paint(0x5a5348, 0.95).box(0, 0.012, 0, w, 0.022, d); k.paint(0xffffff, 0.95, 0, { tint: 1 }).quad([-w / 2, 0.026, d / 2], [w / 2, 0.026, d / 2], [w / 2, 0.026, -d / 2], [-w / 2, 0.026, -d / 2], "rug" + (variant % 2));
}
function modelBike(k, w, h, d, variant, opt) {
  k.part("bike", [0, 0.48, 0], [0.85, 0.48, 0.16], { main: true });
  k.at(0, 0, 0, 0, 0.10); bicycle(k, 0, 0, 0, [0xb4281f, 0x1f4a78, 0xe0b02a, 0x2f6b46, 0xe9e6de][variant % 5]); steelOf(k).rod([-0.1, 0.28, 0], [-0.16, -0.02, 0.20], 0.01, 0.01, 4); k.home();
}
function modelTelly(k, w, h, d, variant, opt) {
  k.part("table", [0, 0.6, 0], [0.5, 0.12, 0.28], { main: true, table: true }); k.paint(0xd9dcde, 0.5).box(0, 0.70, 0, 1.0, 0.035, 0.52); k.paint(0x6a7076, 0.5, 0.4).legs(0.44, 0.22, 0, 0.69, 0.014, 0.25);
  k.part("telly", [0, 1.02, -0.05], [0.42, 0.27, 0.05], { off: 0.12 }); k.paint(0x101214, 0.4).box(0, 1.03, -0.05, 0.86, 0.52, 0.05); k.box(0, 0.73, -0.05, 0.36, 0.03, 0.2); k.box(0, 0.76, -0.05, 0.08, 0.08, 0.04);
  k.paint(0xffffff, 0.3, 0, { kind: K_GLOW, glow: 0.11 }).quad([-0.40, 0.80, -0.022], [0.40, 0.80, -0.022], [0.40, 1.26, -0.022], [-0.40, 1.26, -0.022], "telly");
  k.small(); k.paint(0x22262a, 0.7).box(0.38, 0.79, 0.08, 0.14, 0.14, 0.12); FOOD.cup(k, -0.36, 0.718, 0.14); FOOD.bowl(k, 0.12, 0.718, 0.12, 0xe0b24a); k.small(false);
}
function modelPlanter(k, w, h, d, variant, opt) {
  const gnome = variant % 2 === 1, x = gnome ? -0.13 : 0, pots = Math.floor(variant / 2);
  k.part("pot", [x, 0.28, 0], [0.24, 0.3, 0.24], { main: true, round: true }); k.paint([0xa8583a, 0x5a6b78, 0x8a7a5a][pots % 3], 0.85).can(x, 0, 0, 0.15, 0.28, 10, 0.21); k.paint(0x3a2c20, 0.95).rod([x, 0.27, 0], [x, 0.285, 0], 0.19, 0.19, 10);
  k.paint(0x3f6b32, 0.9); for (let q = 0; q < 5; q++) k.dome(x + Math.cos(q * 2.4) * 0.09, 0.40 + (q % 2) * 0.07, Math.sin(q * 2.4) * 0.09, 0.13, { n: 6, m: 4 });
  k.small(); [0xe0483a, 0xf2efe6, 0xf0b030, 0xe0483a, 0xd96a9a, 0xf0b030].forEach((c, q) => k.paint(c, 0.7).dome(x + Math.cos(q * 1.9) * 0.16, 0.50 + (q % 3) * 0.045, Math.sin(q * 1.9) * 0.16, 0.04, { n: 5, m: 3 })); k.small(false);
  if (gnome) { // he has seen every race
    const g = 0.25; k.part("gnome", [g, 0.22, 0.06], [0.09, 0.22, 0.09], { off: 0.08, round: true }); k.paint(0x2f5d8a, 0.6).can(g, 0.03, 0.06, 0.095, 0.19, 8, 0.06); k.paint(0x4a3526, 0.7).box(g, 0.02, 0.09, 0.16, 0.05, 0.14); k.paint(0xe0b090, 0.6).dome(g, 0.27, 0.06, 0.06, { n: 7, m: 4 }); k.paint(0xf2efe6, 0.8).dome(g, 0.225, 0.095, 0.055, { sy: 1.2, n: 6, m: 4 }); k.paint(0xb8281c, 0.6).can(g, 0.29, 0.06, 0.072, 0.19, 8, 0.004);
  }
}
function modelWindbreak(k, w, h, d, variant, opt) {
  const n = 5, H = h, X = (q) => mixN(-w / 2, w / 2, q / n), Z = (q) => (q % 2 ? d / 2 : -d / 2) * 0.8;
  for (let q = 0; q < n; q++) {
    k.part("panel" + q, [(X(q) + X(q + 1)) / 2, H / 2, 0], [w / n / 2, H / 2, d / 2], { cloth: true });
    const A = [X(q), 0.06, Z(q)], B = [X(q + 1), 0.06, Z(q + 1)], C = [X(q + 1), H - 0.04, Z(q + 1)], D = [X(q), H - 0.04, Z(q)], s = 3;
    for (let e = 0; e < s; e++) { const f = (a, b, t) => [mixN(a[0], b[0], t), mixN(a[1], b[1], t), mixN(a[2], b[2], t)]; if ((q * s + e) % 2) k.paint(0xf1eee4, 0.88, 0, { kind: K_CLOTH }); else k.paint(0xffffff, 0.88, 0, { tint: (q * s + e) % 4 ? 2 : 1, kind: K_CLOTH }); k.sheet(f(A, B, e / s), f(A, B, (e + 1) / s), f(D, C, (e + 1) / s), f(D, C, e / s), null, [0.1, 0.1, 0.35, 0.35]); }
  }
  k.part("posts", [0, H / 2, 0], [w / 2, H / 2, d / 2], { off: 0.2, falls: true }); k.paint(0xb88a52, 0.8); for (let q = 0; q <= n; q++) k.rod([X(q), -0.3, Z(q)], [X(q), H + 0.05, Z(q)], 0.018, 0.018, opt.far ? 3 : 6);
}
function modelBeanbags(k, w, h, d, variant, opt) {
  for (const [q, x, z] of [[0, -0.55, 0], [1, 0.55, 0.1]]) {
    k.part("bag" + q, [x, 0.25, z], [0.38, 0.28, 0.38], { off: 0.1, round: true }); k.paint(0xffffff, 0.92, 0, { tint: 1 + q });
    k.loft([[0.30, 0.0], [0.41, 0.10], [0.42, 0.22], [0.34, 0.36], [0.20, 0.47], [0.05, 0.53], [0.001, 0.54]].map(([r, y], i) => Array.from({ length: 10 }, (_, j) => { const a = (j / 10) * TAU, back = clamp01(-Math.sin(a)) * i * 0.035; return [x + Math.cos(a) * r, y + back, z + Math.sin(a) * r - i * 0.02]; })), { closed: true, flip: true });
  }
  k.part("crate", [0, 0.16, 0.5], [0.2, 0.16, 0.15], { off: 0.1 }); woodOf(k).box(0, 0.16, 0.5, 0.40, 0.31, 0.29); k.small(); FOOD.cup(k, 0.08, 0.32, 0.5); FOOD.bottle(k, -0.08, 0.32, 0.48, 0x2f5a44); k.small(false);
}
function modelMoped(k, w, h, d, variant, opt) {
  k.part("moped", [0, 0.5, 0], [0.32, 0.5, 0.85], { main: true });
  const r = 0.22, F = 0.62, B = -0.58; k.at(0, 0, 0, 0, 0, 0.09);
  k.paint(0x131416, 0.9); for (const z of [F, B]) k.rod([-0.055, r, z], [0.055, r, z], r, r, 12); steelOf(k); for (const z of [F, B]) k.rod([-0.062, r, z], [0.062, r, z], 0.12, 0.12, 9);
  k.paint(0xffffff, 0.3, 0.05, { tint: 1 }); k.hull([[-0.86, 0.50], [-0.80, 0.68], [-0.10, 0.70], [-0.02, 0.36], [0.30, 0.30], [0.30, 0.22], [-0.30, 0.22], [-0.36, 0.42], [-0.72, 0.44]], 0.15, { ch: 0.028 });
  k.hull([[0.30, 0.24], [0.38, 0.24], [0.56, 0.88], [0.48, 0.92]], 0.19, { ch: 0.028 }); k.box(0, 0.44, F, 0.13, 0.05, 0.44, { rx: 0.15 });
  k.paint(0x1b1e21, 0.8).box(0, 0.73, -0.42, 0.26, 0.09, 0.62, { tx: 0.8, tz: 0.94 }); k.rod([-0.31, 0.98, 0.44], [0.31, 0.98, 0.44], 0.016, 0.016, 5); k.paint(0xf1efe6, 0.3).rod([0, 0.86, 0.54], [0, 0.87, 0.62], 0.075, 0.07, 9); k.paint(0x8d1210, 0.3).box(0, 0.60, -0.87, 0.12, 0.06, 0.03);
  steelOf(k); for (const s of [-1, 1]) { k.rod([s * 0.31, 1.0, 0.42], [s * 0.36, 1.18, 0.38], 0.008, 0.008, 4); k.dome(s * 0.36, 1.20, 0.38, 0.055, { sz: 0.3, n: 7, m: 4 }); } k.home(); steelOf(k).rod([-0.1, 0.24, -0.1], [-0.24, -0.02, -0.12], 0.013, 0.013, 4);
}
/** Old tyres strapped into a stack: three under a round top make a table, two under a cushion a seat. */
function modelTyres(k, w, h, d, variant, opt) {
  const table = h > 0.7, n = table ? 3 : 2, top = n * 0.25 + 0.01;
  k.part("tyres", [0, h / 2, 0], [0.33, h / 2, 0.33], { main: true, round: true });
  for (let q = 0; q < n; q++) {
    const y = q * 0.25 + 0.01, o = 0.012 * Math.cos(q * 2.2 + variant), ring = (r, e) => Array.from({ length: 14 }, (_, j) => { const a = (j / 14) * TAU; return [o + Math.cos(a) * r, y + e, Math.sin(a) * r]; });
    k.paint(0x15171a, 0.92); k.loft([[0.20, 0.02], [0.30, 0.0], [0.33, 0.05], [0.33, 0.19], [0.30, 0.24], [0.20, 0.22]].map(([r, e]) => ring(r, e)), { closed: true, flip: true });
    k.paint([0xc8281f, 0xe8c22e, 0xf0eee6][Math.floor(variant / 2) % 3], 0.8); k.loft([ring(0.245, 0.238), ring(0.27, 0.238)], { closed: true });
  }
  k.small(); k.paint(0xc06a1c, 0.9); for (let q = 0; q < 4; q++) { const a = q * (Math.PI / 2) + 0.4; k.at(Math.cos(a) * 0.338, top / 2, Math.sin(a) * 0.338, -a).box(0, 0, 0, 0.006, top - 0.01, 0.045); } k.home(); k.small(false);
  if (table) {
    k.part("top", [0, top + 0.015, 0], [0.38, 0.02, 0.38], { off: 0.1, round: true }); k.paint(0xd9d2c0, 0.6).rod([0, top, 0], [0, top + 0.028, 0], 0.38, 0.38, 16); k.small(); FOOD.cup(k, 0.15, top + 0.03, 0.05); FOOD.cup(k, -0.13, top + 0.03, 0.12, 0x1f4a72); FOOD.bowl(k, 0, top + 0.03, -0.14, 0xe0b24a); k.small(false);
  } else { k.part("cushion", [0, top + 0.03, 0], [0.26, 0.03, 0.26], { off: 0.1 }); k.paint(0xffffff, 0.9, 0, { tint: 1 }).can(0, top, 0, 0.27, 0.06, 12, 0.25); }
}
function modelFirebowl(k, w, h, d, variant, opt) {
  k.part("bowl", [0, 0.27, 0], [0.36, 0.27, 0.36], { main: true, heavy: true, round: true }); k.paint(0x3a2c26, 0.8, 0.35).dome(0, 0.52, 0, 0.36, { t0: Math.PI * 0.55, t1: Math.PI * 0.9, sy: 0.9, n: 14, m: 4, inner: true }); darkOf(k).rod([0, 0.225, 0], [0, 0.24, 0], 0.13, 0.13, 10);
  for (let q = 0; q < 3; q++) { const a = q * 2.094; k.rod([Math.cos(a) * 0.2, 0.28, Math.sin(a) * 0.2], [Math.cos(a) * 0.3, -0.03, Math.sin(a) * 0.3], 0.018, 0.018, 4, { caps: false }); }
  k.part("embers", [0, 0.36, 0], [0.2, 0.05, 0.2], { coals: true }); k.paint(0x2a1c14, 0.95); for (let q = 0; q < 4; q++) { const a = q * 0.785; k.rod([-Math.cos(a) * 0.24, 0.36 + q * 0.02, -Math.sin(a) * 0.24], [Math.cos(a) * 0.24, 0.40 + q * 0.02, Math.sin(a) * 0.24], 0.035, 0.03, 6); } lampOf(k, 0xff6a1f, 1.7).rod([0, 0.335, 0], [0, 0.35, 0], 0.24, 0.2, 9);
}
/** A piece of trunk to sit on, a little thicker at one end. */
function modelLog(k, w, h, d, variant, opt) {
  const L = w / 2, r = h / 2, n = 9;
  k.part("log", [0, r, 0], [L, r, r], { main: true, heavy: true, round: true }); k.paint([0x5a4330, 0x4d3d2e, 0x6a5238][variant % 3], 0.95);
  const ring = (x, m) => Array.from({ length: n }, (_, q) => { const a = (q / n) * TAU, b = r * m * (0.95 + 0.07 * hash01(q * 3.1 + variant % 7)); return [x, r * 0.96 + Math.sin(a) * b, Math.cos(a) * b]; });
  k.loft([ring(-L, 1), ring(-L * 0.3, 0.95), ring(L * 0.4, 0.97), ring(L, 0.92)], { closed: true, flip: true });
  for (const e of [-1, 1]) { k.paint(0xc9a878, 0.9).rod([e * L * 0.99, r * 0.96, 0], [e * L * 1.004, r * 0.96, 0], r * 0.90, r * 0.90, n); k.paint(0x9a7748, 0.9).rod([e * L * 1.002, r * 0.96, 0], [e * L * 1.009, r * 0.96, 0], r * 0.30, r * 0.28, 7); }
}
function modelHammock(k, w, h, d, variant, opt) {
  const X = w / 2, H = h; k.part("stand", [0, H / 2, 0], [X, H / 2, d / 2], { main: true }); k.paint(0x3a3f45, 0.5, 0.4);
  for (const s of [-1, 1]) { k.rod([s * X, H, 0], [s * X * 0.62, 0.05, 0], 0.028, 0.028, 6); k.rod([s * X * 0.62, 0.05, -d / 2], [s * X * 0.62, 0.05, d / 2], 0.026, 0.026, 6); } k.rod([-X * 0.62, 0.05, 0], [X * 0.62, 0.05, 0], 0.028, 0.028, 6);
  k.part("cloth", [0, H * 0.5, 0], [X * 0.8, 0.2, d * 0.4], { cloth: true });
  const n = 12, P = (q, z) => { const t = q / n, x = mixN(-X * 0.82, X * 0.82, t), e = Math.sin(t * Math.PI); return [x, H * 0.90 - e * 0.52 + z * z * e * 0.30, z * d * 0.40 * (0.12 + 0.88 * Math.sqrt(e))]; };
  for (const flip of [false, true]) k.loft([-1, -0.5, 0, 0.5, 1].map((z) => Array.from({ length: n + 1 }, (_, q) => P(q, z))), { flip, paintAt: (i, j) => { if (i % 2) k.paint(0xf1eee4, 0.9, 0, { kind: K_CLOTH }); else k.paint(0xffffff, 0.9, 0, { tint: 1, kind: K_CLOTH }); return true; }, loose: (i, j) => (j && j < n ? 0.2 : 0) });
  k.paint(0xd9d3c4, 0.8, 0, { kind: K_ROPE }); for (const s of [-1, 1]) k.rod([s * X, H - 0.03, 0], [s * X * 0.82, H * 0.90, 0], 0.012, 0.012, 4, { caps: false });
}
/** Parked service vehicle: the rescue fleet's own geometry, so the car in the bay is the car that drives out. Near it is a mesh of its own. */
const FLEET_TAGS = new Set(["medical_car", "ambulance", "fire_pickup", "course_car"]);
function modelFleet(kind) {
  return (k, w, h, d, variant, opt) => {
    const geo = vehicleGeometry(kind, { far: opt.far, plain: true });
    if (!geo) { modelCar(k, w, h, d, kind === "course_car" ? "sedan" : "suv", opt); return; }
    const S = geo.attributes.aSurf;
    k.add(geo, (q) => [S ? S.getX(q) : 0.4, S ? S.getY(q) : 0, S && Math.round(S.getZ(q) * 255) >= 10 ? 0.25 : 0, S && Math.round(S.getZ(q) * 255) >= 10 ? K_NIGHT : K_SOLID]);
  };
}

const PAINTS = [0xb4281f, 0x1f4a78, 0x2f6b46, 0xd98a1e, 0x4a5560, 0x7a2f4a, 0x1d7a7a, 0xc9b48a];
const CARPAINT = [0xc4c8cc, 0x23272c, 0x7d1a18, 0x1d3f6b, 0xe6e4de, 0x5b6268, 0x2f4a3a, 0x8a6a3a, 0x9fb4c4, 0xb8651e];
// Whole-body colours by kind of coach, and the off-whites of the others
const COACH_PAINT = {
  bus: [0xd9981e, 0x2f6b46, 0x1d7a7a, 0xb4281f, 0x2c4f7c, 0xe2dcc8, 0x7a4a68], expedition: [0xc2ad82, 0x59624a, 0x8e9499, 0xd8d2c2, 0x46525e], hivan: [0x2f5d80, 0x8b9196, 0x23282d, 0xe9e6de, 0x7d2420, 0x5f7a5a, 0xd8cfb8],
  truckcamper: [0x7d1a18, 0x1d3f6b, 0x23272c, 0x2f4a3a, 0xc4c8cc, 0xb8651e], retro: [0x7fb5a8, 0xe0b04a, 0xc9553d, 0x6f9cc0, 0xd98a6a, 0xa8b86a],
};
const COACH_BASE = [0xf1eee6, 0xf4f4f2, 0xe6dfcc, 0xd9dde0, 0xf1eee6, 0xd2cab8, 0xa9b1b7];
const TOW_KINDS = ["truck", "suv", "van", "truck", "wagon"];
/** tag -> { build, wide: long axis on X, face: "track" | "away" (from its coach) | "hub" (venue middle) | "", small: far version dropped } */
const VENUE_MODELS = {
  coach: { build: modelCoach, wide: true, face: "track", tints: PAINTS, mass: 9000 },
  awning: { build: modelAwning, wide: true, face: "away", tints: PAINTS, mass: 40 },
  pickup: { build: (k, w, h, d, v, o) => modelCar(k, w, h, d, TOW_KINDS[v % 5], o), wide: false, face: "", tints: CARPAINT, mass: 2300 },
  parked_car: { build: (k, w, h, d, v, o) => modelCar(k, w, h, d, CAR_ORDER[v % 6], o), wide: false, face: "", tints: CARPAINT, mass: 1500 },
  grill: { build: modelGrill, face: "track", tints: [0x9a1f1a, 0x1c1f22, 0x1f4a3a, 0x8a3a1a], mass: 60 },
  prep_table: { build: modelPrepTable, wide: true, face: "track", mass: 40 },
  serving_table: { build: modelServingTable, wide: true, face: "track", mass: 40 },
  cooler: { build: modelCooler, wide: true, face: "track", mass: 25 },
  table: { build: modelPicnic, wide: true, face: "track", mass: 90 },
  camp_chair: { build: modelCampChair, face: "", tints: PAINTS, mass: 5 },
  gazebo: { build: modelGazebo, wide: true, face: "track", tints: PAINTS, mass: 30 },
  camp_flagpole: { build: modelFlagpole, face: "wind", tints: PAINTS, mass: 20 },
  bin: { build: modelBin, face: "", mass: 12 },
  rope_post: { build: modelRopePost, face: "", mass: 4 },
  tent: { build: modelTent, face: "hub", tints: PAINTS, mass: 60 },
  booth: { build: modelBooth, wide: true, face: "hub", mass: 700 },
  food_truck: { build: modelFoodTruck, wide: true, face: "hub", mass: 4200 },
  tv_truck: { build: modelTvTruck, wide: true, face: "hub", mass: 8000 },
  restroom: { build: modelRestroom, face: "hub", mass: 110 },
  umbrella_table: { build: modelUmbrella, face: "", tints: PAINTS, mass: 35 },
  small_tent: { build: modelSmallTent, wide: true, face: "", tints: PAINTS, mass: 8 },
  paddling_pool: { build: modelPool, face: "", tints: [0xe0483a, 0x2f8fb0, 0xf0b030, 0x4aa06a, 0xd96a9a, 0x3a6fb0], mass: 6 },
  rug: { build: modelRug, wide: true, face: "", tints: [0xf0e6d2, 0xd9a58a, 0x9fb8c4, 0xb8c49a], mass: 3 },
  bike: { build: modelBike, wide: true, face: "", mass: 12 },
  telly: { build: modelTelly, wide: true, face: "", mass: 20 },
  planter: { build: modelPlanter, face: "", mass: 14 },
  windbreak: { build: modelWindbreak, wide: true, face: "", tints: PAINTS, mass: 6 },
  beanbags: { build: modelBeanbags, wide: true, face: "track", tints: PAINTS, mass: 8 },
  moped: { build: modelMoped, wide: false, face: "", tints: [0x9fc8b8, 0xb4281f, 0xe6dfcc, 0x2f5d80, 0xe0b02a], mass: 95 },
  tyres: { build: modelTyres, face: "", tints: PAINTS, mass: 27 },
  firebowl: { build: modelFirebowl, face: "", mass: 20 },
  log: { build: modelLog, wide: true, face: "", mass: 25 },
  hammock: { build: modelHammock, wide: true, face: "", tints: PAINTS, mass: 20 },
  medical_car: { build: modelFleet("medical_car"), wide: false, face: "", mass: 2250 },
  ambulance: { build: modelFleet("ambulance"), wide: false, face: "", mass: 3400 },
  fire_pickup: { build: modelFleet("fire_pickup"), wide: false, face: "", mass: 2450 },
  course_car: { build: modelFleet("course_car"), wide: false, face: "", mass: 1850 },
};

// ---------------------------------------------------------------- placing objects and joining them per venue
const _v0 = new THREE.Vector3(), _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _q0 = new THREE.Quaternion(), _q1 = new THREE.Quaternion(), _m0 = new THREE.Matrix4();
const _eye = new THREE.Vector3(); // where the last picture was taken from
const UP = new THREE.Vector3(0, 1, 0);
const xyz = (a, out) => (Array.isArray(a) || ArrayBuffer.isView(a) ? out.set(a[0], a[1], a[2]) : out.set(a.x, a.y, a.z));
const hash01 = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

/** Templates are cached: ten motorhomes of one kind are one set of triangles. */
class TemplateStore {
  /** map: templates that a worker has made already. Whatever is not among them is made here. */
  constructor(map = new Map()) { this.map = map; }
  get(tag, w, h, d, variant, opt) {
    const M = VENUE_MODELS[tag];
    const key = [tag, w.toFixed(2), h.toFixed(2), d.toFixed(2), variant, opt.far ? 1 : 0, opt.flip ? 1 : 0, opt.deck ? opt.deck.toFixed(2) + opt.dz0.toFixed(1) + opt.dz1.toFixed(1) : "", opt.kind ? [opt.kind, opt.load, opt.bikes, opt.name, opt.trim, opt.tv ?? ""].join() : opt.look ?? "", tag === "pickup" || tag === "parked_car" ? (opt.seed | 0) % 6 : 0].join("|");
    let t = this.map.get(key);
    if (!t) {
      const k = new VenueKit();
      M.build(k, w, h, d, variant, opt);
      k.home();
      t = k.done();
      this.map.set(key, t);
    }
    return t;
  }
}

/** Quarter turns that bring a model's front (+Z) nearest to a wanted direction, keeping its long side along the item's. */
function quarterToward(it, dx, dz, wide) {
  const c = Math.cos(it.yaw), s = Math.sin(it.yaw), lx = dx * c - dz * s, lz = dx * s + dz * c; // wanted direction in item space
  const longX = it.half[0] >= it.half[2];
  if (wide === undefined || Math.abs(it.half[0] - it.half[2]) < 0.02) return Math.abs(lz) >= Math.abs(lx) ? (lz >= 0 ? 0 : 2) : lx >= 0 ? 1 : 3;
  if (wide ? longX : !longX) return lz >= 0 ? 0 : 2;
  return lx >= 0 ? 1 : 3;
}

/** Joins models into the arrays of one mesh. list: { row: first row of the object, tints, plain: the parts its rows stand for, model }. */
export function joinModels(list, which) {
  const use = [];
  let nv = 0, ni = 0;
  for (const o of list) {
    const t = o.model, idx = t?.[which];
    if (!idx?.length) continue;
    // compact: only the vertices this list uses
    const map = new Int32Array(t.n).fill(-1); let c = 0;
    for (const i of idx) if (map[i] < 0) map[i] = c++;
    use.push({ ...o, t, idx, map, base: nv }); nv += c; ni += idx.length;
  }
  if (!nv) return null;
  const P = new Float32Array(nv * 3), N = new Int8Array(nv * 4), C = new Uint8Array(nv * 4), U = new Uint16Array(nv * 2), S = new Uint8Array(nv * 4), R = new Uint16Array(nv);
  const I = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let w = 0;
  for (const { row, tints, plain, t, idx, map, base } of use) {
    // another version of a model may have its parts in another order, or centred elsewhere
    const other = t.parts !== plain, rowOf = other ? t.parts.map((p) => Math.max(0, plain.findIndex((q) => q.name === p.name))) : null;
    for (let i = 0; i < t.n; i++) {
      const k = map[i];
      if (k < 0) continue;
      const v = base + k;
      let part = t.r[i], x = t.p[i * 3], y = t.p[i * 3 + 1], z = t.p[i * 3 + 2];
      if (other) { const a = t.parts[part].pivot, b = plain[rowOf[part]].pivot; x += a[0] - b[0]; y += a[1] - b[1]; z += a[2] - b[2]; part = rowOf[part]; }
      P[v * 3] = x; P[v * 3 + 1] = y; P[v * 3 + 2] = z;
      for (let q = 0; q < 3; q++) N[v * 4 + q] = Math.round(clampN(t.nrm[i * 3 + q], -1, 1) * 127);
      const tint = t.t[i] ? tints[t.t[i] - 1] : null;
      // square root keeps dark paint free of banding; the shader squares it again
      for (let q = 0; q < 3; q++) C[v * 4 + q] = Math.round(255 * Math.sqrt(clamp01(t.c[i * 3 + q] * (tint ? tint[q] : 1))));
      C[v * 4 + 3] = 255;
      U[v * 2] = Math.round(clamp01(t.u[i * 2]) * 65535); U[v * 2 + 1] = Math.round(clamp01(t.u[i * 2 + 1]) * 65535);
      S[v * 4] = Math.round(clamp01(t.s[i * 4]) * 255); S[v * 4 + 1] = Math.round(clamp01(t.s[i * 4 + 1]) * 255);
      S[v * 4 + 2] = Math.round(clamp01(t.s[i * 4 + 2] / 2) * 255); S[v * 4 + 3] = t.s[i * 4 + 3];
      R[v] = row + part;
    }
    for (const i of idx) I[w++] = base + map[i];
  }
  return { P, N, C, U, S, R, I };
}

/**
 * Everything standing in one place: a camp, a fan zone, a car park, the medical bay. Owns the row texture,
 * the near and far meshes and the state of each object. Restore copies the untouched rows back.
 */
class Venue {
  constructor(key, owner) {
    this.key = key; this.owner = owner; this.objs = []; this.extra = []; this.people = [];
    this.center = new THREE.Vector3(); this.radius = 10; this.dirty = false; this.hiddenLive = false;
  }
  build(ctx, windUniform) {
    const { store } = ctx;
    let n = 0;
    for (const o of this.objs) { o.row = n; n += o.tpl.parts.length; }
    this.rows = Math.max(1, n);
    this.data = new Float32Array(this.rows * RF);
    this.loc = new Float32Array(this.rows * 7); // part pose inside its object: position, quaternion
    this.free = new Uint8Array(this.rows);      // 1 = flying or lying on its own
    this.obj = new Array(this.rows);
    const c = this.center.set(0, 0, 0);
    for (const o of this.objs) c.add(o.p);
    c.multiplyScalar(1 / Math.max(1, this.objs.length));
    this.radius = 4;
    for (const o of this.objs) this.radius = Math.max(this.radius, Math.hypot(o.p.x - c.x, o.p.z - c.z) + Math.max(o.it.half[0], o.it.half[2]) + 0.5);
    for (const o of this.objs) o.tpl.parts.forEach((part, i) => {
      const r = o.row + i, L = r * 7;
      this.loc.set([part.pivot[0], part.pivot[1], part.pivot[2], 0, 0, 0, 1], L);
      this.obj[r] = o;
      const f = r * RF;
      this.data[f + 3] = part.opt?.burst ? 0 : 1; this.data[f + 17] = o.ground;
      // some people keep their lights off
      this.data[f + 19] = part.opt?.hang ? 0 : hash01(o.it.seed % 977) < 0.25 ? 0.7 : 0;
      this.pose(r);
    });
    this.data0 = this.data.slice(); this.loc0 = this.loc.slice();
    const tex = (this.tex = new THREE.DataTexture(this.data, ROW_TEXELS, this.rows, THREE.RGBAFormat, THREE.FloatType));
    tex.needsUpdate = true;
    this.uTex = { value: tex };
    const mat = venueMaterial(this.uTex, windUniform, ctx.lampOf(this)), depth = venueDepthMaterial(this.uTex, windUniform);
    const lod = (this.lod = new THREE.LOD());
    lod.name = this.key;
    lod.position.copy(c);
    const near = new THREE.Group();
    const add = (parent, name, which, far) => {
      const geo = this._merge(which, far, ctx);
      if (!geo) return null;
      const m = new THREE.Mesh(geo, mat);
      m.name = name;
      m.receiveShadow = true;
      if (which === "big" && !far) { m.castShadow = true; m.customDepthMaterial = depth; } else { m.castShadow = false; m.userData.skipShadowCast = true; }
      m.userData.skipProbe = true;
      parent.add(m);
      return m;
    };
    this.big = add(near, "Venue objects", "big", false);
    this.small = add(near, "Venue small props", "small", false);
    if (this.small) this.small.receiveShadow = true;
    // service vehicles bring their own paint, glass and lettering
    this.fleet = this.objs.filter((o) => FLEET_TAGS.has(o.tag)).map((o) => {
      const m = createParkedVehicle(o.tag, { applyWorldAtmosphere, own: true });
      m.matrixAutoUpdate = false; m.userData.skipProbe = true;
      near.add(m);
      return { m, dent: m.material.userData.uDent.value, f: o.row * RF, p: o.tpl.parts[0].pivot };
    });
    this._park();
    lod.addLevel(near, 0);
    const farG = new THREE.Group();
    this.farMesh = add(farG, "Venue far version", "big", true);
    this.nearDist = this.radius + (this.key.includes("park") ? 34 : 62);
    this.farDist = this.radius + (this.key.includes("park") ? 420 : 640);
    lod.addLevel(farG, this.nearDist, 0.06);
    lod.userData.nearDist = this.nearDist;
    lod.addLevel(new THREE.Object3D(), this.farDist, 0.04);
    // Through a long replay lens a camp far away fills the picture: it counts as near as it looks, up to a limit
    const choose = lod.update;
    lod.update = (camera) => {
      const zoom = camera.zoom, driver = (camera.layers.mask & 1) !== 0 && camera.isPerspectiveCamera; // mirrors stay cheap
      if (driver) _eye.setFromMatrixPosition(camera.matrixWorld);
      if (driver) camera.zoom = 1 / clampN(1 / camera.projectionMatrix.elements[5] / REF_TAN, 0.35, 1);
      choose.call(lod, camera);
      camera.zoom = zoom;
    };
    this.near = near;
    return lod;
  }
  /** Row = object pose x model turn x part pose. */
  pose(r) {
    const o = this.obj[r], L = r * 7, f = r * RF;
    _v0.set(this.loc[L], this.loc[L + 1], this.loc[L + 2]).applyQuaternion(o.turn).applyQuaternion(o.q).add(o.p);
    _q0.set(this.loc[L + 3], this.loc[L + 4], this.loc[L + 5], this.loc[L + 6]).premultiply(o.turn).premultiply(o.q);
    this.data[f] = _v0.x - this.center.x; this.data[f + 1] = _v0.y - this.center.y; this.data[f + 2] = _v0.z - this.center.z;
    this.data[f + 4] = _q0.x; this.data[f + 5] = _q0.y; this.data[f + 6] = _q0.z; this.data[f + 7] = _q0.w;
    this.data[f + 17] = o.ground - this.center.y;
  }
  _merge(which, far, ctx) {
    const list = this.objs.map((o) => ({ row: o.row, tints: o.tints, plain: o.tpl.parts, model: far ? ctx.farOf(o) : FLEET_TAGS.has(o.tag) ? null : o.tpl }));
    return this.geometry(joinModels(list, far ? "big" : which));
  }
  /** Joined arrays as a mesh of this place. */
  geometry(a) {
    if (!a) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(a.P, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(a.N, 4, true));
    g.setAttribute("color", new THREE.BufferAttribute(a.C, 4, true));
    g.setAttribute("uv", new THREE.BufferAttribute(a.U, 2, true));
    g.setAttribute("aSurf", new THREE.BufferAttribute(a.S, 4, true));
    g.setAttribute("aRow", new THREE.BufferAttribute(a.R, 1));
    g.setIndex(new THREE.BufferAttribute(a.I, 1));
    // vertices are part-local, so the bounds come from the venue itself, with room for wreckage
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.5, 0), this.radius + 9);
    g.boundingBox = new THREE.Box3(new THREE.Vector3(-this.radius - 9, -8, -this.radius - 9), new THREE.Vector3(this.radius + 9, 14, this.radius + 9));
    return g;
  }
  touch() { this.dirty = true; }
  flush() { if (this.dirty) { this.tex.needsUpdate = true; this.dirty = false; this._park(); } }
  /** Own meshes follow their row: a parked ambulance can be hit and pushed. */
  _park() {
    const D = this.data;
    for (const { m, dent, f, p } of this.fleet) {
      m.matrix.compose(_v0.set(D[f], D[f + 1], D[f + 2]), _q0.set(D[f + 4], D[f + 5], D[f + 6], D[f + 7]), _v1.setScalar(D[f + 3])).multiply(_m0.makeTranslation(-p[0], -p[1], -p[2]));
      m.matrix.decompose(m.position, m.quaternion, m.scale); m.updateMatrix(); m.matrixWorldNeedsUpdate = true;
      for (let k = 0; k < 2; k++) { const s = f + (k ? 20 : 8); dent[k * 2].set(D[s] + p[0], D[s + 1] + p[1], D[s + 2] + p[2], D[s + 3]); dent[k * 2 + 1].set(D[s + 4], D[s + 5], D[s + 6], D[s + 7]); }
    }
  }
}

// ---------------------------------------------------------------- wrecking
const MAX_LOOSE = 110;
/**
 * Pieces that come away fly as small rigid boxes and come to rest on the ground; dents, sagging cloth and
 * hinges are short tweens. One solver for all venues, with a fixed pool, so a wreck never allocates.
 */
class VenueWrecker {
  constructor(ground) {
    this.ground = ground;
    this.pool = Array.from({ length: MAX_LOOSE }, () => ({
      on: false, venue: null, row: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), q: new THREE.Quaternion(), w: new THREE.Vector3(),
      h: [0.1, 0.1, 0.1], still: 0, age: 0, gx: 1e9, gz: 1e9, gh: 0, nx: 0, ny: 1, nz: 0, drag: 0.05, round: false, fades: false, life: 1,
    }));
    this.next = 0;
    this.tweens = [];
    for (let i = 0; i < 160; i++) this.tweens.push({ on: false, venue: null, row: 0, kind: 0, t: 0, dur: 1, a: new Float32Array(8), b: new Float32Array(8) });
    this.active = 0;
  }
  throwPart(venue, row, half, vx, vy, vz, spin, light) {
    let b = null;
    for (let i = 0; i < MAX_LOOSE; i++) { const c = this.pool[(this.next + i) % MAX_LOOSE]; if (!c.on) { b = c; this.next = (this.next + i + 1) % MAX_LOOSE; break; } }
    if (!b) { b = this.pool[this.next]; this.next = (this.next + 1) % MAX_LOOSE; }
    const f = row * RF, D = venue.data, c = venue.center;
    b.on = true; b.venue = venue; b.row = row; b.still = 0; b.age = 0; b.gx = 1e9;
    b.p.set(D[f] + c.x, D[f + 1] + c.y, D[f + 2] + c.z); b.q.set(D[f + 4], D[f + 5], D[f + 6], D[f + 7]);
    b.v.set(vx, vy, vz);
    const s = hash01(row * 3.3 + venue.rows), t = hash01(row * 7.7 + 5), u = hash01(row * 1.9 + 9);
    b.w.set((s - 0.5) * spin, (t - 0.5) * spin, (u - 0.5) * spin); b.life = 0.75 + 0.35 * u;
    b.h[0] = Math.max(0.02, half[0]); b.h[1] = Math.max(0.02, half[1]); b.h[2] = Math.max(0.02, half[2]);
    b.drag = light ? 0.9 : 0.12; b.fades = false;
    venue.free[row] = 1;
    this.active++;
    return b;
  }
  tween(venue, row, kind, dur) {
    let t = null;
    for (const q of this.tweens) if (!q.on) { t = q; break; }
    if (!t) return null;
    t.on = true; t.venue = venue; t.row = row; t.kind = kind; t.t = 0; t.dur = dur;
    this.active++;
    return t;
  }
  clear(venue, r0, r1) {
    for (const b of this.pool) if (b.on && b.venue === venue && b.row >= r0 && b.row < r1) b.on = false;
    for (const t of this.tweens) if (t.on && t.venue === venue && t.row >= r0 && t.row < r1) t.on = false;
  }
  _ground(b) {
    if ((b.p.x - b.gx) ** 2 + (b.p.z - b.gz) ** 2 < 0.16) return;
    const g = this.ground, e = 0.3, h = g(b.p.x, b.p.z), hx = g(b.p.x + e, b.p.z), hz = g(b.p.x, b.p.z + e);
    b.gx = b.p.x; b.gz = b.p.z; b.gh = h;
    const nx = -(hx - h) / e, nz = -(hz - h) / e, l = 1 / Math.hypot(nx, 1, nz);
    b.nx = nx * l; b.ny = l; b.nz = nz * l;
  }
  update(dt) {
    if (!this.active || dt <= 0) return;
    const n = Math.min(6, Math.ceil(dt / 0.0167)), h = dt / n;
    let alive = 0;
    for (const b of this.pool) {
      if (!b.on) continue;
      const f = b.row * RF, D = b.venue.data, c = b.venue.center;
      if (b.fades) { // water: flies on along its own line, spreads out, and has fallen apart before it is down
        b.age += dt; this._ground(b);
        b.v.multiplyScalar(Math.max(0, 1 - 1.3 * dt)).y -= 9.81 * dt; b.p.addScaledVector(b.v, dt);
        const t = b.age / b.life;
        b.on = t < 1 && !(b.v.y < 0 && b.p.y - b.gh < 0.04);
        D[f + 3] = b.on ? (t < 0.25 ? 0.45 + 3.2 * t : 1.25 * Math.sqrt((1 - t) / 0.75)) : 0;
        const v = b.v.length(); if (v > 0.05) b.q.setFromUnitVectors(UP, _v0.copy(b.v).multiplyScalar(1 / v));
      } else for (let s = 0; s < n && b.on; s++) this._step(b, h);
      D[f] = b.p.x - c.x; D[f + 1] = b.p.y - c.y; D[f + 2] = b.p.z - c.z; D[f + 4] = b.q.x; D[f + 5] = b.q.y; D[f + 6] = b.q.z; D[f + 7] = b.q.w; D[f + 17] = b.gh - c.y;
      b.venue.touch();
      if (b.on) alive++;
    }
    for (const t of this.tweens) {
      if (!t.on) continue;
      t.t = Math.min(1, t.t + dt / t.dur);
      const f = t.row * RF, D = t.venue.data, k = t.t, e = t.kind === 1 ? k * k * (3 - 2 * k) : 1 - (1 - k) * (1 - k);
      if (t.kind === 0) for (let i = 0; i < 8; i++) D[f + t.a[7] + i] = i < 4 ? t.b[i] : t.b[i] * (i === 7 ? 1 : e); // dent
      else if (t.kind === 1) { D[f + 16] = mixN(t.a[0], 1, e); D[f] = t.a[1] + t.b[0] * e; D[f + 2] = t.a[2] + t.b[1] * e; } // sag
      else if (t.kind === 2) { // hinge: loc pose turns about a point of the object
        const L = t.row * 7, loc = t.venue.loc, l0 = t.venue.loc0;
        _q1.setFromAxisAngle(_v1.set(t.a[0], t.a[1], t.a[2]), t.a[3] * e);
        _v2.set(l0[L] - t.b[0], l0[L + 1] - t.b[1], l0[L + 2] - t.b[2]).applyQuaternion(_q1);
        loc[L] = t.b[0] + _v2.x; loc[L + 1] = t.b[1] + _v2.y; loc[L + 2] = t.b[2] + _v2.z;
        _q0.set(l0[L + 3], l0[L + 4], l0[L + 5], l0[L + 6]).premultiply(_q1);
        loc[L + 3] = _q0.x; loc[L + 4] = _q0.y; loc[L + 5] = _q0.z; loc[L + 6] = _q0.w;
        if (!t.venue.free[t.row]) t.venue.pose(t.row);
      } else D[f + 19] = mixN(t.a[0], 1, e); // light going out
      t.venue.touch();
      if (t.t >= 1) t.on = false; else alive++;
    }
    this.active = alive;
  }
  _step(b, h) {
    b.age += h;
    this._ground(b);
    b.v.y -= 9.81 * h;
    const sp = b.v.length(), dr = Math.max(0, 1 - b.drag * (0.2 + sp * 0.06) * h);
    b.v.multiplyScalar(dr);
    b.p.addScaledVector(b.v, h);
    const wl = b.w.length();
    if (wl > 14) b.w.multiplyScalar(14 / wl);
    if (wl > 1e-4) { _q1.setFromAxisAngle(_v0.copy(b.w).multiplyScalar(1 / wl), Math.min(wl, 14) * h); b.q.premultiply(_q1).normalize(); }
    // corners against the local ground plane
    let deep = 0, hits = 0;
    const r2 = b.h[0] * b.h[0] + b.h[1] * b.h[1] + b.h[2] * b.h[2], inv = 1 / Math.max(0.02, r2 * 0.5);
    for (let c = 0; c < 8; c++) {
      _v0.set(c & 1 ? b.h[0] : -b.h[0], c & 2 ? b.h[1] : -b.h[1], c & 4 ? b.h[2] : -b.h[2]).applyQuaternion(b.q);
      const px = b.p.x + _v0.x, py = b.p.y + _v0.y, pz = b.p.z + _v0.z;
      const d = (px - b.gx) * b.nx + (py - b.gh) * b.ny + (pz - b.gz) * b.nz;
      if (d >= 0) continue;
      hits++; if (-d > deep) deep = -d;
      // contact velocity
      _v1.crossVectors(b.w, _v0).add(b.v);
      const vn = _v1.x * b.nx + _v1.y * b.ny + _v1.z * b.nz;
      if (vn < 0) {
        _v2.set(_v0.y * b.nz - _v0.z * b.ny, _v0.z * b.nx - _v0.x * b.nz, _v0.x * b.ny - _v0.y * b.nx);
        const jn = (-(1.18) * vn) / (1 + _v2.lengthSq() * inv) * 0.55;
        b.v.x += b.nx * jn; b.v.y += b.ny * jn; b.v.z += b.nz * jn;
        b.w.addScaledVector(_v2, jn * inv);
        _v1.x -= b.nx * vn; _v1.y -= b.ny * vn; _v1.z -= b.nz * vn;
        const vt = _v1.length();
        if (vt > 1e-3) {
          const mu = Math.min(0.62 * jn, vt * 0.35);
          _v1.multiplyScalar(-mu / vt);
          b.v.add(_v1);
          _v3.crossVectors(_v0, _v1); b.w.addScaledVector(_v3, inv);
        }
      }
    }
    if (hits) {
      b.p.x += b.nx * deep * 0.6; b.p.y += b.ny * deep * 0.6; b.p.z += b.nz * deep * 0.6;
      b.w.multiplyScalar(Math.max(0, 1 - 2.2 * h));
      if (b.v.lengthSq() < 0.10 && b.w.lengthSq() < 0.35) {
        // rest only lying down: a piece balanced on its edge or standing on end is tipped over
        _v0.set(b.nx, b.ny, b.nz).applyQuaternion(_q1.copy(b.q).conjugate());
        const ax = Math.abs(_v0.x), ay = Math.abs(_v0.y), az = Math.abs(_v0.z), k = ax > ay && ax > az ? 0 : ay > az ? 1 : 2;
        const m = b.h[(k + 1) % 3] > b.h[(k + 2) % 3] ? (k + 1) % 3 : (k + 2) % 3, thin = b.h[3 - k - m], up = k === 0 ? _v0.x : k === 1 ? _v0.y : _v0.z;
        if (b.h[k] > 2.2 * thin) { _v1.set(m === 0 ? 1 : 0, m === 1 ? 1 : 0, m === 2 ? 1 : 0).applyQuaternion(b.q); _q1.setFromAxisAngle(_v1, (b.row & 1 ? 1.3 : -1.3) * h); b.q.premultiply(_q1).normalize(); b.w.copy(_v1).multiplyScalar(b.row & 1 ? 0.55 : -0.55); }
        else if (Math.abs(up) < 0.985) { _v1.set(k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0).applyQuaternion(b.q).multiplyScalar(Math.sign(up)); _v2.set(b.nx, b.ny, b.nz); b.w.addScaledVector(_v3.crossVectors(_v1, _v2), 9 * h); b.still += h * 0.2; }
        else b.still += h;
      } else b.still = Math.max(0, b.still - h);
      if (b.still > 0.35 || b.age > 12) b.on = false;
    } else if (b.age > 12) b.on = false;
  }
}

const HOOD_OPEN = -0.75;
/** What happens to one object when something hits it at worldPos with velocity vel (m/s). Returns true if anything changed. */
function wreckObject(w, o, worldPos, vel, driven) {
  const V = o.venue, sp = vel.length(), power = clamp01(sp / 26), parts = o.tpl.parts;
  if (sp < 1.2) return false;
  const hits = (o.hits = (o.hits || 0) + 1);
  const soft = V.data;
  const dir = _v3.copy(vel).multiplyScalar(1 / sp);
  const dx = dir.x, dy = dir.y, dz = dir.z;
  o.broken = true;
  for (let i = 0; i < parts.length; i++) {
    const r = o.row + i, part = parts[i], opt = part.opt || null, f = r * RF;
    if (V.free[r]) { // already on the ground: kick it again
      _v0.set(soft[f] + V.center.x, soft[f + 1] + V.center.y, soft[f + 2] + V.center.z);
      if (_v0.distanceTo(worldPos) < 2.2) w.throwPart(V, r, part.half, dx * sp * 0.4, 1 + 2 * power, dz * sp * 0.4, 10 * power, false);
      continue;
    }
    // distance from the hit to this part's box, in part space
    _q0.set(soft[f + 4], soft[f + 5], soft[f + 6], soft[f + 7]).conjugate();
    _v0.set(worldPos.x - soft[f] - V.center.x, worldPos.y - soft[f + 1] - V.center.y, worldPos.z - soft[f + 2] - V.center.z).applyQuaternion(_q0);
    const h = part.half, ex = Math.max(0, Math.abs(_v0.x) - h[0]), ey = Math.max(0, Math.abs(_v0.y) - h[1]), ez = Math.max(0, Math.abs(_v0.z) - h[2]);
    const dist = Math.hypot(ex, ey * 0.6, ez), near = clamp01(1 - dist / (1.1 + 2.6 * power));
    const jitter = hash01(r * 5.1 + hits), punch = power * (0.35 + 0.65 * near) * (0.8 + 0.4 * jitter);
    if (opt?.burst) { // water: up and outward, and gone when it lands
      if (power < 0.06) continue;
      const far = i % 3 === 0 ? 1.7 : 1, x = soft[f] + V.center.x - o.p.x, z = soft[f + 2] + V.center.z - o.p.z, l = Math.hypot(x, z) || 1, out = (0.9 + 1.7 * jitter) * far * (0.5 + power);
      w.throwPart(V, r, h, (x / l) * out + dx * sp * 0.20, (1.5 + 2.8 * power) * (0.6 + 0.8 * jitter), (z / l) * out + dz * sp * 0.20, 0, false).fades = true;
      soft[f + 3] = 0.45;
      continue;
    }
    if (opt?.cloth) {
      if (soft[f + 16] > 0) continue;
      if (opt.flag || opt.drape ? near > 0.3 || power > 0.5 : near > 0.05 || power > 0.35) {
        const t = w.tween(V, r, 1, opt.flag ? 1.3 : 0.75 + 0.5 * jitter);
        if (t) { t.a[0] = 0; t.a[1] = soft[f]; t.a[2] = soft[f + 2]; const go = Math.min(2.6, sp * 0.11); t.b[0] = dx * go; t.b[1] = dz * go; V.free[r] = 1; }
      }
      continue;
    }
    if (opt?.glass) { if (dist < 1.6 && power > 0.16) { soft[f + 3] = 0; } continue; }
    if (opt?.hang) { if (near > 0.1) { const t = w.tween(V, r, 3, 0.3); if (t) t.a[0] = soft[f + 19]; w.throwPart(V, r, [h[0], 0.03, h[2]], dx * sp * 0.2, 0.8, dz * sp * 0.2, 1.2, true); } continue; }
    if (opt?.scatter || opt?.coals) {
      if (near > 0.02 || power > 0.3) w.throwPart(V, r, [h[0], opt.coals ? 0.05 : 0.04, h[2]], dx * sp * (0.25 + 0.25 * jitter), 1.4 + 2.4 * power + jitter, dz * sp * (0.25 + 0.25 * jitter), 7, !opt.coals);
      continue;
    }
    const stays = driven && opt?.main; // the physics body goes on without us otherwise, unseen
    const comesOff = !stays && opt?.off !== undefined && punch > opt.off * (opt.panel ? 1.0 : 0.9) && (near > 0.12 || punch > 0.8);
    if (comesOff || (!driven && !opt?.hinge && opt?.off !== undefined && (near > 0.02 || opt.falls))) {
      let vx = dx * sp * (0.22 + 0.2 * jitter), vy = 1.2 + 3.4 * power * (0.4 + jitter), vz = dz * sp * (0.22 + 0.2 * jitter);
      if (opt.panel && opt.n) { // panels spring outward from the wall they were on
        _v1.set(opt.n[0], opt.n[1], opt.n[2]).applyQuaternion(o.turn).applyQuaternion(o.q);
        const side = _v1.x * dx + _v1.z * dz < -0.2 ? 0.35 : 1; vx += _v1.x * (1.4 + 2.2 * power) * side; vz += _v1.z * (1.4 + 2.2 * power) * side;
      }
      if (opt.falls && near < 0.3) { vx *= 0.3; vy *= 0.25; vz *= 0.3; } // the far end only folds up
      if (opt.heavy) { vx *= 0.5; vz *= 0.5; vy *= 0.6; }
      w.throwPart(V, r, h, vx, vy, vz, (opt.panel ? 3 : 7) * (0.4 + power), false);
      if (opt.panel) dentRow(w, V, r, _v0, _q0, dx, dy, dz, 0.12 + 0.3 * power, 0.9, h);
      continue;
    }
    if (opt?.hinge && near > 0.25 && power > 0.3) {
      const L = r * 7, t = w.tween(V, r, 2, 0.22);
      if (t) { t.a[0] = 1; t.a[1] = 0; t.a[2] = 0; t.a[3] = HOOD_OPEN * (0.5 + 0.6 * power); t.b[0] = V.loc0[L]; t.b[1] = V.loc0[L + 1]; t.b[2] = V.loc0[L + 2] - h[2]; }
      continue;
    }
    if (!opt?.round && dist < 1.2 + 1.4 * power) dentRow(w, V, r, _v0, _q0, dx, dy, dz, (0.10 + 0.62 * power) * (0.4 + 0.6 * near), 0.7 + 1.1 * power, h);
  }
  V.touch();
  return true;
}
function dentRow(w, V, r, local, invQ, dx, dy, dz, depth, radius, h) {
  const f = r * RF, D = V.data, slot = D[f + 11] <= 0.01 ? 8 : D[f + 23] <= 0.01 ? 20 : (Math.abs(D[f + 12]) + Math.abs(D[f + 14]) < Math.abs(D[f + 24]) + Math.abs(D[f + 26]) ? 8 : 20);
  const t = w.tween(V, r, 0, 0.14);
  if (!t) return;
  _v1.set(dx, dy * 0.4, dz).applyQuaternion(invQ);
  t.a[7] = slot;
  t.b[0] = clampN(local.x, -h[0], h[0]); t.b[1] = clampN(local.y, -h[1], h[1]); t.b[2] = clampN(local.z, -h[2], h[2]); t.b[3] = radius;
  t.b[4] = _v1.x * depth; t.b[5] = _v1.y * depth; t.b[6] = _v1.z * depth; t.b[7] = 0.045 + 0.05 * depth;
}

// ---------------------------------------------------------------- what is solid, so that nobody stands in it
/** Hash of every solid footprint near the venues; answers "is this spot free" and "is this walk free". */
class Footprints {
  constructor(layout, items) {
    this.cell = 6; this.map = new Map();
    for (const it of items) if (!["rope_post", "gazebo", "awning", "umbrella_table", "tent", "camp_flagpole", "rug"].includes(it.tag)) this.add(it.pos[0], it.pos[2], it.yaw, it.half[0], it.half[2], it.index);
    // poles only for the things people stand under
    for (const it of items) {
      const c = Math.cos(it.yaw), s = Math.sin(it.yaw), P = (x, z, r) => this.add(it.pos[0] + x * c + z * s, it.pos[2] - x * s + z * c, it.yaw, r, r, it.index);
      if (it.tag === "gazebo" || it.tag === "tent") for (const x of [-1, 1]) for (const z of [-1, 1]) P(x * it.half[0], z * it.half[2], 0.12);
      if (it.tag === "tent") this.add(it.pos[0], it.pos[2], it.yaw, it.half[0] * 0.8, it.half[2] * 0.6, it.index);
      if (it.tag === "umbrella_table") this.add(it.pos[0], it.pos[2], it.yaw, 1.05, 1.05, it.index);
      if (it.tag === "awning") for (const x of [-1, 1]) for (const z of [-1, 1]) P(x * it.half[0], z * it.half[2], 0.08);
      if (it.tag === "camp_flagpole" || it.tag === "rope_post") P(0, 0, 0.10);
    }
    const own = new Set(items.map((q) => q.colliderId).filter(Boolean));
    (layout.worldColliders || []).forEach((c, i) => {
      if (own.has(c.id ?? i + 1) || !c.pos || !c.half) return;
      this.add(c.pos[0], c.pos[2], c.yaw || 0, c.half[0], c.half[2], -1);
    });
  }
  add(x, z, yaw, hx, hz, id) {
    const o = { x, z, c: Math.cos(yaw), s: Math.sin(yaw), hx, hz, id }, r = Math.hypot(hx, hz) + 0.7, C = this.cell;
    for (let i = Math.floor((x - r) / C); i <= Math.floor((x + r) / C); i++) for (let j = Math.floor((z - r) / C); j <= Math.floor((z + r) / C); j++) {
      const k = i * 73856093 ^ j * 19349663;
      let l = this.map.get(k); if (!l) this.map.set(k, (l = [])); l.push(o);
    }
  }
  /** Id of the thing within r of (x, z), or null. skip = an item the person belongs to. */
  hit(x, z, r = 0.3, skip = null) {
    const l = this.map.get(Math.floor(x / this.cell) * 73856093 ^ Math.floor(z / this.cell) * 19349663);
    if (!l) return null;
    for (const o of l) {
      if (skip && skip.includes(o.id)) continue;
      const dx = x - o.x, dz = z - o.z, lx = Math.abs(dx * o.c - dz * o.s) - o.hx, lz = Math.abs(dx * o.s + dz * o.c) - o.hz;
      if (Math.max(lx, 0) ** 2 + Math.max(lz, 0) ** 2 < r * r) return o;
    }
    return null;
  }
  free(x, z, r, skip) { return !this.hit(x, z, r, skip); }
  /** Shorten the eight runs (every 45 degrees from +z towards +x) where something solid is in the way. */
  rays(x, z, r, runs) {
    const C = this.cell, R = 9.5, seen = this.seen || (this.seen = new Set());
    seen.clear();
    for (let i = Math.floor((x - R) / C); i <= Math.floor((x + R) / C); i++) for (let j = Math.floor((z - R) / C); j <= Math.floor((z + R) / C); j++) {
      const l = this.map.get(i * 73856093 ^ j * 19349663);
      if (l) for (const o of l) seen.add(o);
    }
    for (const o of seen) {
      const dx = x - o.x, dz = z - o.z, lx = dx * o.c - dz * o.s, lz = dx * o.s + dz * o.c, hx = o.hx + r, hz = o.hz + r;
      if (Math.hypot(lx, lz) > R + hx + hz) continue;
      const inside = Math.abs(lx) < hx && Math.abs(lz) < hz;
      for (let k = 0; k < 8; k++) {
        const wx = Math.sin((k * Math.PI) / 4), wz = Math.cos((k * Math.PI) / 4), ux = wx * o.c - wz * o.s, uz = wx * o.s + wz * o.c;
        const ix = 1 / (Math.abs(ux) < 1e-6 ? 1e-6 : ux), iz = 1 / (Math.abs(uz) < 1e-6 ? 1e-6 : uz);
        const ax = (-hx - lx) * ix, bx = (hx - lx) * ix, az = (-hz - lz) * iz, bz = (hz - lz) * iz;
        const enter = Math.max(Math.min(ax, bx), Math.min(az, bz)), leave = Math.min(Math.max(ax, bx), Math.max(az, bz));
        if (inside) { if (leave > 1.1) runs[k] = 0; } // at a bench: away from the table, not across it
        else if (leave > enter && enter > 0 && enter < runs[k]) runs[k] = enter;
      }
    }
  }
  walk(ax, az, bx, bz, r = 0.32, skip = null) {
    const n = Math.max(2, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.3));
    for (let i = 0; i <= n; i++) if (this.hit(mixN(ax, bx, i / n), mixN(az, bz, i / n), r, skip)) return false;
    return true;
  }
}

/** Ground tilt under a footprint, limited so that nothing leans absurdly. */
function groundTilt(gy, it, hx, hz, limit) {
  const c = Math.cos(it.yaw), s = Math.sin(it.yaw), H = (x, z) => gy(it.pos[0] + x * c + z * s, it.pos[2] - x * s + z * c);
  const a = H(-hx, -hz), b = H(hx, -hz), d = H(-hx, hz), e = H(hx, hz);
  const sx = clampN((b + e - a - d) / (4 * hx), -limit, limit), sz = clampN((d + e - a - b) / (4 * hz), -limit, limit);
  _v0.set(-sx, 1, -sz).normalize(); // normal in item space
  _q1.setFromUnitVectors(UP, _v0);
  // how far the highest corner still stands above the tilted floor
  const y = (a + b + d + e) / 4, px = sx * hx, pz = sz * hz, over = Math.max(a + px + pz, b - px + pz, d + px - pz, e - px - pz) - y;
  return { q: _q1.clone(), y, over: Math.max(0, over) };
}
/**
 * Awnings and cook tents for camps whose layout found no room for theirs. They are cloth on thin poles,
 * so they have no collider of their own: a car that drives under one brings it down (see update).
 */
function missingCanopies(layout, items, gy) {
  const out = [], hard = new Footprints(layout, items), camps = layout.raceDaySites?.rvCamps || [];
  camps.forEach((camp, ci) => {
    const owner = "camp:" + ci, has = (tag) => items.some((q) => q.owner === owner && q.tag === tag);
    const add = (tag, x, z, yaw, half, variant, dz, own) => {
      const c = Math.cos(yaw), s = Math.sin(yaw), P = (lx, lz) => [x + lx * c + lz * s, z - lx * s + lz * c];
      const a = P(-half[0], dz), b = P(half[0], dz), m = P(-half[0], -dz), n = P(half[0], -dz);
      if (!hard.walk(a[0], a[1], b[0], b[1], 0.1) || (tag === "gazebo" && !hard.walk(m[0], m[1], n[0], n[1], 0.1)) || !layout.clearOfTrack(x, z, 9)) return;
      out.push({ index: 1e5 + out.length, tag, owner, colliderId: 0, pos: [x, gy(x, z), z], yaw, half, seed: (camp.seed >>> 3) + out.length * 7, variant, bare: dz, own });
    };
    if (!has("awning")) for (const co of camp.coaches || []) {
      const c = Math.cos(co.yaw), s = Math.sin(co.yaw), len = co.isClassA ? 2.6 : 2.05;
      add("awning", co.pos[0] + 0.2 * c + 2.4 * s, co.pos[2] - 0.2 * s + 2.4 * c, co.yaw, [len, 1.32, 1.23], co.paletteIdx | 0, 1.23, co.item);
    }
    const T = camp.toTrack, X = camp.right;
    if (camp.stations && !has("gazebo")) { // over the cook line, clear of the flagpole beside it
      const at = camp.stations.server.pos;
      add("gazebo", at[0] + X[0] * 0.2 + T[0] * 0.9, at[2] + X[2] * 0.2 + T[2] * 0.9, camp.yaw, [2.3, 1.45, 1.6], ci, 1.6, -1);
    }
  });
  return out;
}
/** The soft things a camp has brought: rugs, beanbags, a windbreak. Chosen and placed by seed, on ground nobody uses. */
function campExtras(layout, items, gy) {
  const out = [], hard = new Footprints(layout, items);
  (layout.raceDaySites?.rvCamps || []).forEach((camp, ci) => {
    const R = makePrng((camp.seed ^ 0x2545f491) >>> 0), S = camp.stations || {}, T = camp.toTrack, X = camp.right, used = [], owner = "camp:" + ci;
    const tellies = items.filter((q) => q.owner === owner && q.tag === "telly").map((q) => q.index); // they stand on the rug
    for (const k of ["cook", "helper", "server", "host"]) if (S[k]?.pos) used.push(S[k].pos);
    for (const k of ["queue", "chairs", "kids"]) for (const q of S[k] || []) used.push(q.pos || q);
    for (const t of S.tables || []) for (const q of t.seats || []) used.push(q.pos);
    const line = (L, x, z) => { if (!L) return 9; const dx = L.b[0] - L.a[0], dz = L.b[2] - L.a[2], t = clamp01(((x - L.a[0]) * dx + (z - L.a[2]) * dz) / (dx * dx + dz * dz || 1)); return Math.hypot(L.a[0] + dx * t - x, L.a[2] + dz * t - z); };
    const ball = S.kids?.length === 2 ? { a: S.kids[0], b: S.kids[1] } : null;
    const add = (tag, x, z, yaw, half, r) => {
      if (used.some((p) => Math.hypot(p[0] - x, p[2] - z) < r + 0.75) || line(S.lane, x, z) < r * 0.6 + 0.7 || line(S.rope, x, z) < r * 0.6 + 0.9 || !layout.clearOfTrack(x, z, 9)) return false;
      if (tag !== "rug" && (layout.land?.nearPath?.(x, z, r + 2.6) || line(ball, x, z) < r + 0.4)) return false;
      const n = Math.max(1, Math.round(half[0] / 0.4)); // the footprint must be free all along
      for (let q = -n; q <= n; q++) { const lx = (q / n) * half[0]; if (!hard.free(x + lx * Math.cos(yaw), z - lx * Math.sin(yaw), half[2] + 0.12, tag === "rug" ? tellies : null)) return false; }
      if (tag !== "rug") hard.add(x, z, yaw, half[0], half[2], -2);
      out.push({ index: 2e5 + out.length, tag, owner, colliderId: 0, pos: [x, gy(x, z), z], yaw, half, seed: Math.floor(R() * 1e6), variant: Math.floor(R() * 60), bare: half[2], own: -1 });
      return true;
    };
    let bags = 0;
    (camp.coaches || []).forEach((co) => {
      const c = Math.cos(co.yaw), s = Math.sin(co.yaw), P = (lx, lz) => [co.pos[0] + lx * c + lz * s, co.pos[2] - lx * s + lz * c];
      const put = (tag, lx, lz, half, r) => { const p = P(lx, lz); return add(tag, p[0], p[1], co.yaw, half, r); };
      if (R() < 0.7) put("rug", (R() - 0.5) * 0.8, 2.45, [1.25, 0.02, 0.8], 0.2);
      const bare = !items.some((q) => q.owner === owner && ["telly", "bike", "planter", "moped"].includes(q.tag) && Math.hypot(q.pos[0] - co.pos[0], q.pos[2] - co.pos[2]) < 5.2);
      if ((bare || R() < 0.15) && !bags) bags += put("beanbags", (R() < 0.5 ? -1 : 1) * 0.6, 2.7, [0.95, 0.27, 0.6], 0.6) ? 1 : 0;
    });
    const K = S.cook?.pos, H = S.host?.pos, kitchen = K && H ? { a: K, b: H } : null;
    for (const [tag, half, r, share] of [["windbreak", [1.7, 0.55, 0.42], 0.8, 0.6], ["beanbags", [0.95, 0.27, 0.6], 0.8, bags ? 0.15 : 0.6]]) {
      if (R() > share) continue;
      for (let k = 0; k < 26; k++) { const o = (R() - 0.5) * 29, z = k % 3 ? 4.3 + R() * 5.0 : -3.5 - R() * 5, x = camp.pos[0] + X[0] * o + T[0] * z, zz = camp.pos[2] + X[2] * o + T[2] * z; if (line(kitchen, x, zz) > r + 2 && add(tag, x, zz, camp.yaw + (R() - 0.5) * 0.9, half, r)) break; }
    }
  });
  return out;
}
const WHEELED = { coach: 0.13, pickup: 0.24, parked_car: 0.26, food_truck: 0.16, tv_truck: 0.12, medical_car: 0.2, ambulance: 0.2, fire_pickup: 0.2, course_car: 0.2 };
const LEANS = { paddling_pool: 0.12, rug: 0.35, beanbags: 0.2, tyres: 0.12, firebowl: 0.2, log: 0.3, planter: 0.12, bike: 0.15, moped: 0.2, hammock: 0.12, telly: 0.06, small_tent: 0.4, booth: 0.05, restroom: 0.04, cooler: 0.12, bin: 0.12 };

/** What camp-models.js needs from here. */
export const CAMP_KIT = { VenueKit, THREE, VENUE_MODELS, K_SOLID, K_CLOTH, K_GLOW, K_NIGHT, FLEET_TAGS, plain: { camp_chair: modelCampChair } };
const CAMP_DUST = { moab: 0x9a6a48, alpine: 0x6a5c48, other: 0x5c4c38 };
/** Build every venue. Returns the groups, the movables and the hooks the entry point hands out. */
/** In a worker: the models of everything that stands in the venues, by the key under which TemplateStore keeps them. */
export const venueTemplates = (layout, track) => buildVenues(layout, null, null, track, new Map(), true);

/** onlyModels: places everything, and gives back the models it takes instead of a world. */
function buildVenues(layout, windUniform, U0, track, templates = new Map(), onlyModels = false) {
  const root = new THREE.Group();
  root.name = "Trackside venues";
  const sites = layout.raceDaySites || {}, given = layout.items || [];
  const gy = (x, z) => { const h = layout.groundHit ? layout.groundHit(x, z) : null, y = h ? h.point.y : layout.sampleGroundHeight(x, z); return Number.isFinite(y) ? y : 0; };
  const pad = sites.medicalBay ? medicalPad(layout, gy) : null;
  const roofed = given.concat(missingCanopies(layout, given, gy)), items = roofed.concat(campExtras(layout, roofed, gy));
  const store = new TemplateStore(templates), solids = new Footprints(layout, items), wreck = new VenueWrecker(gy);
  const venues = new Map(), movables = new Map(), objOf = new Map();
  const colliderOf = new Map();
  (layout.worldColliders || []).forEach((c, i) => colliderOf.set(c.id ?? i + 1, c));
  const venueOf = (owner, park) => {
    const key = park ? owner + ":park" : owner;
    let v = venues.get(key);
    if (!v) { v = new Venue(key, owner); venues.set(key, v); }
    return v;
  };
  const campOf = (owner) => (owner && owner.startsWith("camp:") ? sites.rvCamps?.[+owner.slice(5)] : null);
  const fanOf = (owner) => (owner && owner.startsWith("fan:") ? sites.fanZones?.[+owner.slice(4)] : null);
  const tintsOf = (M, it) => { const T = M.tints || PAINTS, a = Math.floor(hash01(it.seed % 9973 + 1) * T.length) % T.length; return [hexLin(T[a]), hexLin(T[(a + 3 + (it.seed % 3)) % T.length]), hexLin(COACH_BASE[Math.floor(hash01(it.seed % 7919 + 5) * COACH_BASE.length) % COACH_BASE.length])]; };

  const coaches = items.filter((q) => q.tag === "coach");
  // Two different kinds in the long places and two in the short ones: 20 ordered pairs each. The steps share no
  // factor with 20, so a row of motorhomes only comes back after 20 camps.
  const looks = new Map();
  {
    const pair = (n, list) => { const a = n % 5; return [list[a], list[(a + 1 + (Math.floor(n / 5) % 4)) % 5]]; }, base = (layout.baseSeed >>> 0) % 20;
    (sites.rvCamps || []).forEach((camp, ci) => {
      const rows = [pair((base + ci * 7) % 20, COACH_LONG), pair((base * 3 + ci * 9) % 20, COACH_SHORT)], count = [0, 0];
      for (const c of coaches) if (c.owner === "camp:" + ci) {
        const short = c.half[0] >= 3.7 ? 0 : 1, u = (q) => hash01((c.seed % 9973) * 0.71 + q * 3.17);
        looks.set(c.index, { kind: rows[short][count[short]++ % 2], load: COACH_LOADS[Math.floor(u(1) * COACH_LOADS.length) % COACH_LOADS.length], bikes: u(2) < 0.3 ? 1 : 0, name: Math.floor(u(3) * 10) % 10, trim: u(4) < 0.5 ? 1 : 0 });
      }
    });
  }
  const nearest = (list, it) => { let b = null, d = 1e9; for (const q of list) { const e = Math.hypot(q.pos[0] - it.pos[0], q.pos[2] - it.pos[2]); if (e < d) { d = e; b = q; } } return b; };

  for (const it of items) {
    const M = VENUE_MODELS[it.tag];
    if (!M || it.tag === "jumbotron") continue;
    const V = venueOf(it.owner || "pit", it.tag === "parked_car");
    const camp = campOf(it.owner), fan = fanOf(it.owner), variant = Number.isFinite(+it.variant) ? Math.abs(Math.round(+it.variant)) : Math.floor(hash01(it.seed % 991) * 12);
    let qt = 0;
    if (M.face === "track" && camp) qt = quarterToward(it, camp.toTrack[0], camp.toTrack[2], M.wide);
    else if (M.face === "away") { const c = nearest(coaches, it); if (c) qt = quarterToward(it, it.pos[0] - c.pos[0], it.pos[2] - c.pos[2], M.wide); }
    else if (M.face === "hub") { const h = fan ? fan.pos : camp ? camp.pos : null, o = fan ? fan.fwdOut : null; if (h) { let dx = h[0] - it.pos[0], dz = h[2] - it.pos[2]; if (o) { const out = -(dx * o[0] + dz * o[2]); if (Math.abs(out) > 1.2) { dx = -o[0] * Math.sign(out); dz = -o[2] * Math.sign(out); } } if (it.tag === "tv_truck") { dx = -dx; dz = -dz; } qt = quarterToward(it, dx, dz, M.wide); } else if (M.wide && it.half[2] > it.half[0]) qt = 1; }
    else if (M.wide === false && it.half[0] > it.half[2]) qt = 1;
    const swap = qt % 2 === 1, w = 2 * (swap ? it.half[2] : it.half[0]), d = 2 * (swap ? it.half[0] : it.half[2]), h = 2 * it.half[1];
    const q = new THREE.Quaternion().setFromAxisAngle(UP, it.yaw), p = new THREE.Vector3(it.pos[0], it.pos[1], it.pos[2]);
    const turn = new THREE.Quaternion().setFromAxisAngle(UP, (qt * Math.PI) / 2);
    const lim = WHEELED[it.tag] ?? LEANS[it.tag];
    const under = pad && it.owner === "medical" ? pad.world : gy;
    if (lim) { const g = groundTilt(under, it, it.half[0] * 0.75, it.half[2] * 0.75, lim); q.multiply(g.q); p.y = g.y + (WHEELED[it.tag] ? 0.5 * g.over : 0); }
    const roll = (n, q = 1) => Math.floor(hash01((it.index % 4093) * 0.37 + (it.seed % 6151) * 0.19 + q * 5.3) * n) % n; // the layout gives most things variant 0
    const opt = { seed: it.seed % 60, flip: it.seed % 2 === 1 && (it.tag === "coach" || it.tag === "food_truck" || it.tag === "tv_truck"), far: false };
    if (it.tag === "coach") {
      Object.assign(opt, looks.get(it.index));
      const tv = nearest(items.filter((q) => q.tag === "telly" && q.owner === it.owner), it); // along the coach, in the metres of its model
      if (tv) { _v0.set(tv.pos[0] - p.x, 0, tv.pos[2] - p.z).applyQuaternion(turn.clone().premultiply(q).invert()); if (Math.abs(_v0.x) < Math.max(w, d) / 2 + 0.8 && _v0.z > 0 && _v0.z < 3) opt.tv = Math.round(_v0.x * (opt.flip ? 10 : -10)) / 10; }
      const roofs = (camp?.stations?.roofs || []).filter((r) => { const dx = r.pos[0] - it.pos[0], dz = r.pos[2] - it.pos[2], c = Math.cos(it.yaw), s = Math.sin(it.yaw); return Math.abs(dx * c - dz * s) < it.half[0] && Math.abs(dx * s + dz * c) < it.half[2]; });
      if (roofs.length && it.half[0] < 3.7) opt.kind = "trailer"; // the only short one that carries a deck
      if (roofs.length) {
        // the deck lies where the layout says people may stand
        const y = clampN(roofs.reduce((a, r) => a + r.pos[1], 0) / roofs.length - it.pos[1], 3.02, 3.62), L = Math.max(w, d);
        opt.deck = y; opt.dz0 = -L * 0.36; opt.dz1 = L * 0.18;
        const inv = turn.clone().premultiply(q).invert(), side = opt.flip ? -1 : 1;
        let a = 9, b = -9;
        for (const r of roofs) { _v0.set(r.pos[0] - p.x, r.pos[1] - p.y, r.pos[2] - p.z).applyQuaternion(inv); const z = -_v0.x * side; a = Math.min(a, z); b = Math.max(b, z); }
        opt.dz0 = clampN(a - 0.8, -L * 0.42, L * 0.1); opt.dz1 = clampN(Math.max(b + 0.8, opt.dz0 + 2.4), -L * 0.1, L * 0.30);
        opt.dz0 = Math.round(opt.dz0 * 5) / 5; opt.dz1 = Math.round(opt.dz1 * 5) / 5; opt.deck = Math.round(y * 20) / 20;
      }
    }
    if (it.tag === "camp_flagpole") { turn.setFromAxisAngle(UP, 0.62 - Math.PI / 2).premultiply(new THREE.Quaternion().setFromAxisAngle(UP, -it.yaw)); }
    // The main fan zone has its own taco counter. Give its truck the coffee
    // service and let smaller zones keep the taco van. Keep all poses fixed.
    const retail = it.tag === "food_truck" && !variant && fan?.kind === "primary" ? TRUCKS.indexOf("cafe")
      : it.tag === "booth" && variant === 1 ? variant + roll(3) * BOOTHS.length : variant;
    const vk = it.tag === "coach" ? (variant % 4) : it.tag === "camp_flagpole" ? roll(16) : it.tag === "gazebo" ? roll(6) : it.tag === "small_tent" ? (variant + 2 * roll(2)) % 4 : it.tag === "table" ? roll(12) : it.tag === "camp_chair" ? roll(4) : it.tag === "bin" ? roll(2) : it.tag === "pickup" ? roll(5) : retail;
    if (it.tag === "awning") { const c = looks.get(it.own ?? -1) || looks.get(nearest(coaches.filter((q) => q.owner === it.owner), it)?.index); opt.look = roll(5) + (c && COACH_SHORT.includes(c.kind) && c.kind !== "trailer" ? 10 : 0); } // round shoulders: the rail sits lower
    if (it.tag === "pickup" || it.tag === "parked_car") opt.look = roll(4, 2) === 0 ? "tent" : "";
    const o = { it, tag: it.tag, venue: V, p, q, turn, w, h, d, opt, variant: vk, tints: tintsOf(COACH_PAINT[opt.kind] ? { tints: COACH_PAINT[opt.kind] } : M, it), tpl: null, ground: under(it.pos[0], it.pos[2]), broken: false, links: [], people: [] };
    o.tpl = store.get(it.tag, w, h, d, vk, opt);
    o.p0 = p.clone(); o.q0 = q.clone(); o.ground0 = o.ground;
    V.objs.push(o); objOf.set(it.index, o);
  }

  // an awning belongs to its coach: when the coach goes, so does the awning
  const loose = [];
  for (const o of objOf.values()) {
    if (o.it.bare) loose.push(o);
    if (o.tag !== "awning") continue;
    const c = objOf.get(o.it.own ?? -1)?.it || nearest(coaches.filter((q) => q.owner === o.it.owner), o.it), C = c && objOf.get(c.index);
    if (C && Math.hypot(C.p.x - o.p.x, C.p.z - o.p.z) < 4) C.links.push(o);
  }

  // ropes hang between neighbouring posts, with a home-made banner here and there
  const posts = items.filter((q) => q.tag === "rope_post");
  posts.forEach((a, i) => {
    const b = posts[i + 1];
    if (!b || b.owner !== a.owner) return;
    const len = Math.hypot(b.pos[0] - a.pos[0], b.pos[2] - a.pos[2]);
    if (len < 0.8 || len > 4.2) return;
    const V = venueOf(a.owner), yaw = Math.atan2(-(b.pos[2] - a.pos[2]), b.pos[0] - a.pos[0]), dy = b.pos[1] - a.pos[1], k = new VenueKit();
    const camp = campOf(a.owner), sag = (t) => 0.955 + (t - 0.5) * dy - Math.sin(t * Math.PI) * 0.10;
    k.part("rope", [0, 0.9, 0], [len / 2, 0.05, 0.03], { cloth: true }); k.paint(0xb8281c, 0.8, 0, { kind: K_ROPE });
    for (let q = 0; q < 6; q++) k.rod([len * (q / 6 - 0.5), sag(q / 6), 0], [len * ((q + 1) / 6 - 0.5), sag((q + 1) / 6), 0], 0.014, 0.014, 5, { caps: false });
    if (camp && (a.index * 7 + a.seed) % 5 < 1) {
      k.part("banner", [0, 0.6, 0], [len * 0.42, 0.28, 0.02], { cloth: true, drape: true }); k.paint(0xffffff, 0.9, 0, { kind: K_CLOTH });
      const n = 6, W = len * 0.42, cell = "banner" + (a.index % 4);
      for (const flip of [false, true]) k.loft([0, 1].map((t) => Array.from({ length: n + 1 }, (_, q) => { const u = (flip ? 1 - q / n : q / n); return [mixN(-W, W, u), sag(mixN(0.08, 0.92, u)) - (t ? 0.02 : 0.56), 0]; })), { cell, loose: (r) => (r ? 0 : 0.3) });
    }
    const mid = new THREE.Vector3((a.pos[0] + b.pos[0]) / 2, (a.pos[1] + b.pos[1]) / 2, (a.pos[2] + b.pos[2]) / 2), q = new THREE.Quaternion().setFromAxisAngle(UP, yaw);
    const o = { it: { half: [len / 2, 0.5, 0.05], seed: a.index, tag: "rope", index: -1 }, tag: "rope", venue: V, p: mid, q, turn: new THREE.Quaternion(), tints: [], tpl: k.done(), ground: gy(mid.x, mid.z), broken: false, links: [], people: [], noFar: true };
    o.p0 = mid.clone(); o.q0 = q.clone();
    V.objs.push(o);
    objOf.get(a.index)?.links.push(o); objOf.get(b.index)?.links.push(o);
  });

  // strings of bulbs under the canopies, a lantern on every table, the fires
  const lamps = [];
  for (const o of objOf.values()) {
    if (!/^(camp|fan):\d+$/.test(o.venue.key)) continue;
    const L = o.tag === "awning" || o.tag === "gazebo" ? [0, 2.15, o.d * 0.18, 1.0] : o.tag === "booth" || o.tag === "food_truck" ? [0, 2.2, o.d / 2 + 0.7, 0.9] : o.tag === "table" ? [0, 1.12, 0, 0.5] : o.tag === "firebowl" ? [0, 0.75, 0, -1.2] : null;
    if (L) { _v0.set(L[0], L[1], L[2]).applyQuaternion(o.turn).applyQuaternion(o.q).add(o.p); lamps.push([_v0.x, _v0.y, _v0.z, L[3], o]); }
  }
  setCampLamps(lamps);

  const farOf = (o) => (o.noFar || ["camp_chair", "cooler", "bin", "rope_post", "rug", "bike", "telly", "planter", "beanbags", "tyres", "firebowl", "log"].includes(o.tag) ? null : store.get(o.tag, o.w, o.h, o.d, o.variant, { ...o.opt, far: true }));
  const lampOf = (V) => (/^camp:\d+$/.test(V.key) ? 0.19 : /^fan:\d+$/.test(V.key) ? 0.20 : 0);
  const ctx = { store, farOf, lampOf };
  if (onlyModels) { for (const o of objOf.values()) farOf(o); return store.map; }

  // ------------------------------------------------------------ people
  const figures = [personGeometry(false), personGeometry(true), personGeometry(2)], depthShared = new Map();
  const depth = (U) => { let m = depthShared.get(U); if (!m) depthShared.set(U, (m = peopleDepthMaterial(U))); return m; };
  const crowds = [];
  const lane = (ax, az, bx, bz) => { const y0 = gy(ax, az); return [0.25, 0.5, 0.75, 1].map((t) => gy(mixN(ax, bx, t), mixN(az, bz, t)) - y0); };
  const flatLane = (h, len) => { let p = 0; for (const v of h) { if (Math.abs(v - p) > len * 0.25 * 0.42) return false; p = v; } return true; };
  const spot = (x, z) => [x, gy(x, z), z];
  const faceTo = (x, z, tx, tz) => Math.atan2(tx - x, tz - z);
  const newCrowd = (key, name, center, r) => { const c = { key, name, batch: new PeopleBatch(), center: center.clone(), r, watch: null }; crowds.push(c); return c; };
  // Nobody walks through anybody: lanes keep clear of people who stay where they are, and of other lanes.
  const offSeg = (x, z, a, dx, dz) => { const t = clampN(((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz || 1), 0, 1); return Math.hypot(a[0] + dx * t - x, a[2] + dz * t - z); };
  const nearCrowds = (x, z, reach) => crowds.filter((c) => Math.hypot(c.center.x - x, c.center.z - z) < c.r + 24 + reach);
  const laneFree = (a, b, strict, self = null) => {
    const dx = b[0] - a[0], dz = b[2] - a[2], len = Math.hypot(dx, dz);
    for (const c of nearCrowds((a[0] + b[0]) / 2, (a[2] + b[2]) / 2, len / 2)) for (const q of c.batch.list) {
      if (q === self || Math.abs(q.pos[1] - a[1]) > 2) continue;
      const path = q.fled || q.path;
      if (!path) { if (offSeg(q.pos[0], q.pos[2], a, dx, dz) < (q.seated ? 0.5 : 0.46)) return false; continue; }
      if (path.mode !== 1) continue;
      const ex = q.pos[0] + path.dx, ez = q.pos[2] + path.dz, side = (x, z) => (x - a[0]) * dz - (z - a[2]) * dx, own = (x, z) => (x - q.pos[0]) * path.dz - (z - q.pos[2]) * path.dx;
      const gap = Math.min(offSeg(q.pos[0], q.pos[2], a, dx, dz), offSeg(ex, ez, a, dx, dz), offSeg(a[0], a[2], q.pos, path.dx, path.dz), offSeg(b[0], b[2], q.pos, path.dx, path.dz));
      if (gap < 0.44) return false; // side by side or end to end; a plain crossing is only a second choice
      if (strict && side(q.pos[0], q.pos[2]) * side(ex, ez) < 0 && own(a[0], a[2]) * own(b[0], b[2]) < 0) return false;
    }
    return true;
  };
  const offLanes = (x, z) => nearCrowds(x, z, 0).every((c) => c.batch.list.every((q) => q.path?.mode !== 1 || offSeg(x, z, q.pos, q.path.dx, q.path.dz) > 0.46));
  const walker = (C, a, b, o = {}, strict = true) => {
    const h = lane(a[0], a[2], b[0], b[2]), len = Math.hypot(b[0] - a[0], b[2] - a[2]);
    if (len < 2 || !flatLane(h, len) || !solids.walk(a[0], a[2], b[0], b[2]) || !laneFree(a, b, strict)) return null;
    return C.batch.add({ pos: a, yaw: faceTo(a[0], a[2], b[0], b[2]), clip: hash01(a[0] * 3.1 + b[2]) < 0.3 ? "phone" : "idle", look: 0.7, turns: true, ...o, path: { dx: b[0] - a[0], dz: b[2] - a[2], speed: 0.95 + 0.4 * hash01(a[2] + b[0]), mode: 1, h } });
  };
  /** A few people talking to each other at a free place. */
  const chatRing = (C, x, z, n, o = {}) => {
    const a0 = hash01(x * 1.7 + z) * TAU, R = 0.52 + n * 0.06; let c = 0;
    for (let i = 0; i < n; i++) {
      const a = a0 + (i / n) * TAU, px = x + Math.sin(a) * R, pz = z + Math.cos(a) * R;
      if (!solids.free(px, pz, 0.3) || !offLanes(px, pz) || C.batch.list.some((q) => Math.hypot(q.pos[0] - px, q.pos[2] - pz) < 0.55)) continue;
      const pick = hash01(px * 5.3 + pz); c++;
      C.batch.add({ pos: spot(px, pz), yaw: faceTo(px, pz, x, z) + (pick - 0.5) * 0.3, clip: pick < 0.34 ? "chat" : pick < 0.62 ? "cup" : pick < 0.8 ? "cross" : "idle", prop: pick >= 0.34 && pick < 0.62 ? P_CUP : 0, react: pick >= 0.34 && pick < 0.62 ? 2 : 1, look: 0.85, turns: true, ...o });
    }
    return c;
  };

  const seatTop = { table: 0.442, umbrella_table: 0.475, camp_chair: 0.47 };
  const rideOn = (o, person) => { if (o) { o.people.push(person); } return person; };

  (sites.rvCamps || []).forEach((camp, ci) => {
    const S = camp.stations, V = venues.get("camp:" + ci);
    if (!V) return;
    const C = newCrowd("camp:" + ci, "Camp " + ci, new THREE.Vector3(camp.pos[0], camp.pos[1], camp.pos[2]), 17), add = (o) => C.batch.add(o), R = makePrng((camp.seed ^ 0x3c6ef372) >>> 0);
    C.camp = camp; C.idx = ci;
    const T = camp.toTrack, X = camp.right, W = (o, z) => [camp.pos[0] + X[0] * o + T[0] * z, 0, camp.pos[2] + X[2] * o + T[2] * z];
    const roadYaw = Math.atan2(T[0], T[2]), g = (p) => spot(p[0], p[2]);
    if (S) {
      const grill = objOf.get(S.grill);
      if (S.cook) rideOn(grill, add({ pos: g(S.cook.pos), yaw: S.cook.yaw, clip: "grill", prop: P_TONGS, apron: 1, hat: V_CAP, react: 0, look: 0.85, live: true }));
      const near = (tag, p) => { let b = null, d = 2.6; for (const o of V.objs) if (o.tag === tag) { const e = Math.hypot(o.p.x - p[0], o.p.z - p[2]); if (e < d) { d = e; b = o; } } return b; };
      if (S.helper) rideOn(near("prep_table", S.helper.pos), add({ pos: g(S.helper.pos), yaw: S.helper.yaw, clip: "chop", prop: P_KNIFE, apron: 1, react: 0, look: 0.6, live: true }));
      if (S.server) rideOn(near("serving_table", S.server.pos), add({ pos: g(S.server.pos), yaw: S.server.yaw, clip: "serve", apron: 1, react: 0, look: 0.5, live: true }));
      if (S.host) rideOn(near("cooler", S.host.pos), add({ pos: g(S.host.pos), yaw: S.host.yaw, clip: "host", react: 2, look: 0.7, live: true }));
      (S.queue || []).forEach((q, i) => rideOn(near("serving_table", q.pos), add({ pos: g(q.pos), yaw: q.yaw + (R() - 0.5) * 0.3, clip: i === 0 ? "idle" : ["queue", "chat", "queue", "phone"][i % 4], prop: i === 3 ? P_PHONE : 0, react: 1, look: 0.9, turns: true, live: true, scale: i === 2 ? 0.78 : undefined })));
      (S.tables || []).forEach((t, ti) => { const o = objOf.get(t.item); (t.seats || []).forEach((q, i) => {
        if (R() < 0.2 && i) return;
        // bench height belongs to the table, not to the ground under one seat
        const y = (o ? o.p.y : gy(q.pos[0], q.pos[2])) + seatTop.table - 0.442, eats = (i + ti) % 3 !== 2, cs = Math.sin(q.yaw), cc = Math.cos(q.yaw);
        rideOn(o, add({ pos: [q.pos[0] - cs * 0.02, y, q.pos[2] - cc * 0.02], yaw: q.yaw, clip: eats ? "sitEat" : "sitTalk", prop: eats ? 0 : P_CUP, react: 2, look: 0.8, seated: true, live: true, scale: 0.93 + 0.1 * R() }));
      }); });
      (S.chairs || []).forEach((q, i) => { const o = near("camp_chair", q.pos); if (i === 1 && R() < 0.3) return; rideOn(o, add({ pos: [q.pos[0], o ? o.p.y : gy(q.pos[0], q.pos[2]), q.pos[2]], yaw: q.yaw, clip: "chair", prop: P_CUP, react: 2, look: 0.95, seated: true, live: true, scale: 0.98 + R() * 0.05 })); });
      if (S.kids?.length === 2) S.kids.forEach((p, i) => { const q = S.kids[1 - i]; add({ pos: g(p), yaw: faceTo(p[0], p[2], q[0], q[2]), clip: "toss", phase: i * 0.5, seed: 0.31 + i * 0.42, scale: i ? 0.70 : 0.63, prop: P_BALL, react: 0, look: 0.25, bare: 3, live: true, even: true, reach: [Math.hypot(q[0] - p[0], q[2] - p[2]), gy(q[0], q[2]) - gy(p[0], p[2])] }); });
      // the rope: the best places in the house
      if (S.rope) {
        const a = S.rope.a, b = S.rope.b, len = Math.hypot(b[0] - a[0], b[2] - a[2]), ux = (b[0] - a[0]) / len, uz = (b[2] - a[2]) / len;
        for (let s = 0.7; s < len - 0.5; s += 0.62 + R() * 1.25) {
          const x = a[0] + ux * s - T[0] * 0.36, z = a[2] + uz * s - T[2] * 0.36, m = Math.abs(s / len - 0.5) * len;
          if (R() < 0.12 || !solids.free(x, z, 0.24) || S.chairs?.some((q) => Math.hypot(q.pos[0] - x, q.pos[2] - z) < 0.95)) continue; // nobody stands on the feet, or in the view, of those in the camp chairs
          const kid = R() < 0.14, lean = !kid && R() < 0.62, flag = !lean && R() < 0.35;
          add({ pos: spot(x, z), yaw: roadYaw + (R() - 0.5) * 0.25, clip: lean ? "rope" : flag ? "cup" : R() < 0.5 ? "cross" : "idle", prop: flag ? P_FLAG : 0, react: flag ? 2 : 1, look: 0.95, live: m < 5.0, scale: kid ? 0.68 + R() * 0.1 : undefined, turns: true });
        }
      }
      // roof decks
      (S.roofs || []).forEach((q, i) => {
        const o = V.objs.filter((k) => k.tag === "coach" && k.opt.deck).sort((m, n) => Math.hypot(m.p.x - q.pos[0], m.p.z - q.pos[2]) - Math.hypot(n.p.x - q.pos[0], n.p.z - q.pos[2]))[0];
        if (!o || Math.hypot(o.p.x - q.pos[0], o.p.z - q.pos[2]) > 5) return;
        // stand on the boards as drawn, tilt and all
        const inv = o.turn.clone().premultiply(o.q).invert(); _v0.set(q.pos[0], q.pos[1], q.pos[2]).sub(o.p).applyQuaternion(inv); _v0.y = o.opt.deck + 0.01;
        const hw = (o.d / 2) - 0.45; _v0.z = clampN(_v0.z, -hw, hw); _v0.applyQuaternion(o.turn).applyQuaternion(o.q).add(o.p);
        const cup = R() < 0.4, flag = !cup && R() < 0.5;
        rideOn(o, add({ pos: [_v0.x, _v0.y, _v0.z], yaw: q.yaw + (R() - 0.5) * 0.5, clip: cup || flag ? "cup" : i % 2 ? "cross" : "idle", prop: cup ? P_CUP : flag ? P_FLAG : 0, react: cup || flag ? 2 : 1, look: 0.95, stays: true, turns: true }));
      });
      if (S.lane) {
        // people strolling between the rope line and the tables: every stretch of that gap that is really free
        const a = S.lane.a, b = S.lane.b, len = Math.hypot(b[0] - a[0], b[2] - a[2]), ux = (b[0] - a[0]) / len, uz = (b[2] - a[2]) / len, runs = [];
        const clear = (x, z) => solids.free(x, z, 0.28) && C.batch.list.every((q) => q.path || Math.hypot(q.pos[0] - x, q.pos[2] - z) > (q.seated ? 0.52 : 0.48));
        for (const inward of [0.38, 0.46, 0.30]) {
          const P = (s) => spot(a[0] + ux * s - T[0] * inward, a[2] + uz * s - T[2] * inward);
          for (let s = 0.2, from = -1; s < len + 0.3; s += 0.3) {
            const p = P(s), ok = s < len - 0.2 && clear(p[0], p[2]);
            if (ok && from < 0) from = s;
            if (!ok && from >= 0) { if (s - from > 3.2) runs.push([P(from), P(s - 0.3), s - from]); from = -1; }
          }
          if (runs.length) break;
        }
        for (const r of runs.sort((p, q) => q[2] - p[2]).slice(0, 3)) walker(C, r[0], r[1], { live: true });
      }
    }
    // on their way between coach doors and tables, and round the back
    for (let k = 0, front = 0, back = 0; k < 140 && (front < 2 || back < 2); k++) {
      const rear = k % 2 === 1; if (rear ? back > 1 : front > 1) continue;
      const o = (R() - 0.5) * 26, z = rear ? -4.5 - R() * 7 : 4.4 + R() * 2.8, a = W(o, z), b = W(o + (R() < 0.5 ? -1 : 1) * (3.2 + R() * 5), z + (R() - 0.5) * 2.4);
      if (!layout.clearOfTrack(a[0], a[2], 9) || !layout.clearOfTrack(b[0], b[2], 9)) continue;
      if (walker(C, spot(a[0], a[2]), spot(b[0], b[2]), { live: !rear })) rear ? back++ : front++;
    }
    // families talking between the coaches and behind the camp
    let made = 0;
    for (let k = 0; k < 60 && made < 5; k++) { const p = W((R() - 0.5) * 27, k % 3 === 0 ? -6 - R() * 5 : 3.6 + R() * 3.2); if (solids.free(p[0], p[2], 1.0) && layout.clearOfTrack(p[0], p[2], 9) && !C.batch.list.some((q) => Math.hypot(q.pos[0] - p[0], q.pos[2] - p[2]) < 1.9)) made += chatRing(C, p[0], p[2], 2 + Math.floor(R() * 2.4)) > 0 ? 1 : 0; }
  });

  const concessions = [];
  (sites.fanZones || []).forEach((f, fi) => {
    const windows = [];
    const V = venues.get("fan:" + fi);
    const C = newCrowd("fan:" + fi, "Fan zone " + fi, new THREE.Vector3(f.pos[0], f.pos[1], f.pos[2]), 14), R = makePrng((f.seed ^ 0x51ed270b) >>> 0), add = (o) => C.batch.add(o);
    for (const o of V?.objs || []) {
      const M = _m0.compose(o.p, _q0.copy(o.turn).premultiply(o.q), _v1.set(1, 1, 1)), at = (x, y, z) => { _v0.set(x, y, z).applyMatrix4(M); return [_v0.x, _v0.y, _v0.z]; };
      const fwd = [_v0.set(0, 0, 1).applyQuaternion(_q0).x, _v0.z], yawF = Math.atan2(fwd[0], fwd[1]);
      if (o.tag === "booth" || o.tag === "food_truck") {
        const truck = o.tag === "food_truck", cx = truck ? (o.opt.flip ? 1 : -1) * 0.05 * o.w : 0, inY = truck ? 0.645 : 0;
        const serve = pickupWindow(o, at, yawF, gy);
        if (serve) windows.push(serve);
        // The end of the galley stays clear for the moving cashier.
        const m = o.opt.flip ? -1 : 1;
        const xs = truck ? [-m * 0.56, m * 0.26] : [-o.w * 0.2, o.w * 0.22];
        // The galley crew stand well behind the hatch. Only the cashier
        // reaches out with food. Give the other two a short conversation,
        // with independent phases and speeds from PeopleBatch.
        xs.forEach((x, i) => {
          const p = at(x, inY, truck ? o.d * 0.10 : o.d / 2 - 0.69);
          const clip = truck ? (i ? "hatch" : "galley") : (i ? "deskClerk" : "deskHost");
          const yaw = yawF + (truck ? m * (i ? -0.21 : 0.21) : (i ? 0.1 : -0.1));
          rideOn(o, add({ pos: p, yaw, clip, apron: 1, react: 0, look: 0.45, stays: true, hat: V_CAP }));
        });
        // a queue that snakes sideways when there is no room straight out
        const n = 3 + Math.floor(R() * 4); let x = cx, z = o.d / 2 + (truck ? 0.78 : 0.62), side = R() < 0.5 ? -1 : 1;
        for (let i = 0; i < n; i++) {
          let p = at(x + (R() - 0.5) * 0.12, 0, z);
          if (!solids.free(p[0], p[2], 0.26, [o.it.index])) { p = at(x + side * 0.7, 0, z - 0.6); if (!solids.free(p[0], p[2], 0.26, [o.it.index])) break; x += side * 0.7; z -= 0.6; }
          rideOn(o, add({ pos: spot(p[0], p[2]), yaw: yawF + Math.PI + (R() - 0.5) * 0.35, clip: ["idle", "queue", "chat", "phone", "queue"][(i + fi) % 5], prop: (i + fi) % 5 === 3 ? P_PHONE : 0, react: 1, look: 0.75, turns: true, scale: R() < 0.15 ? 0.74 : undefined }));
          z += 0.66 + R() * 0.16;
        }
      } else if (o.tag === "umbrella_table") {
        for (let q = 0; q < 4; q++) { if (R() < 0.28) continue; const a = q * 1.571 + 0.785, p = at(Math.cos(a) * 0.86, 0.03, Math.sin(a) * 0.86); rideOn(o, add({ pos: p, yaw: faceTo(p[0], p[2], o.p.x, o.p.z), clip: q % 2 ? "sitTalk" : "sitEat", prop: q % 2 ? P_CUP : 0, react: 2, look: 0.7, seated: true })); }
      } else if (o.tag === "restroom") {
        for (let i = 0; i < 2; i++) { const p = at((R() - 0.5) * 0.3, 0, o.d / 2 + 0.7 + i * 0.75); if (solids.free(p[0], p[2], 0.28, [o.it.index]) && R() < 0.7) rideOn(o, add({ pos: spot(p[0], p[2]), yaw: yawF + Math.PI, clip: i ? "phone" : "cross", prop: i ? P_PHONE : 0, look: 0.6, turns: true })); }
      } else if (o.tag === "tent") {
        const p = at(0, 0, -o.d * 0.36); add({ pos: [p[0], gy(p[0], p[2]), p[2]], yaw: yawF, clip: "host", react: 0, look: 0.6, stays: true }); o.people.push(C.batch.list[C.batch.list.length - 1]);
        for (let i = 0; i < 3; i++) { const c = at(-0.8 + i * 0.75, 0, o.d / 2 + 0.25 + (i % 2) * 0.3); if (solids.free(c[0], c[2], 0.26, [o.it.index])) add({ pos: spot(c[0], c[2]), yaw: yawF + Math.PI + (R() - 0.5) * 0.5, clip: ["chat", "queue", "idle"][i], look: 0.7, turns: true }); }
      }
    }
    const rt = f.right, fo = f.fwdOut, W = (a, b) => [f.pos[0] + rt[0] * a + fo[0] * b, 0, f.pos[2] + rt[2] * a + fo[2] * b];
    const want = f.kind === "primary" ? 14 : 9; let n = 0;
    for (let k = 0; k < 900 && n < want; k++) { const o = (R() - 0.5) * 25, z = -7 + R() * 14, th = R() * TAU, far = k < 200 ? 6 + R() * 10 : 3 + R() * 5, a = W(o, z), b = W(clampN(o + Math.sin(th) * far, -12.5, 12.5), clampN(z + Math.cos(th) * far, -7, 7)); if (!layout.clearOfTrack(a[0], a[2], 6.5) || !layout.clearOfTrack(b[0], b[2], 6.5) || !layout.clearOfTrack((a[0] + b[0]) / 2, (a[2] + b[2]) / 2, 6.5)) continue; if (walker(C, spot(a[0], a[2]), spot(b[0], b[2]), {}, k < 600)) n++; }
    for (let k = 0, c = 0; k < 90 && c < 6; k++) { const p = W((R() - 0.5) * 26, -7 + R() * 13); if (solids.free(p[0], p[2], 1.05) && layout.clearOfTrack(p[0], p[2], 7) && !C.batch.list.some((q) => Math.hypot(q.pos[0] - p[0], q.pos[2] - p[2]) < 1.8)) c += chatRing(C, p[0], p[2], 2 + Math.floor(R() * 3)) ? 1 : 0; }
    for (const w of windows) if (approachWindow(w, gy, solids, laneFree)) concessions.push(w);
  });

  // grandstands: people on the stairs, and on the way in and out behind the stand
  (layout.standDefs || []).forEach((sd, si) => {
    const { base, sh, out, L, tiers, isMain } = sd, fl = Math.hypot(sh[0], sh[2]) || 1, fo = [(sh[0] * out) / fl, 0, (sh[2] * out) / fl], ra = [fo[2], 0, -fo[0]];
    const C = newCrowd("stand:" + si, "Walking fans shirts", new THREE.Vector3(base[0] + fo[0] * tiers * 0.6, base[1], base[2] + fo[2] * tiers * 0.6), L / 2 + 8), R = makePrng((layout.baseSeed ^ (0x77b1a923 + si * 7919)) >>> 0);
    const P = (x, y, z) => [base[0] + ra[0] * x + fo[0] * z, base[1] + y, base[2] + ra[2] * x + fo[2] * z];
    const cols = Math.floor((L - 1.2) / 0.635);
    for (let j = 5; j < cols - 1; j += 18) {
      const sx = (j + 1 - cols / 2) * 0.635;
      for (let w = 0; w < (isMain ? 3 : 2); w++) {
        const [t0, t1] = walkRows(tiers, (j - 5) / 18, isMain, w, 1 + Math.floor(R() * 2), Math.floor(R() * 3));
        const x = sx + (w % 2 ? 0.26 : -0.26), up = t1 - t0;
        const a = P(x, t0 * 0.49, (t0 - 0.5) * 1.06), b = P(x, t1 * 0.49, (t1 - 0.5) * 1.06);
        C.batch.add({ pos: a, yaw: Math.atan2(fo[0], fo[2]), clip: w === 1 ? "phone" : "idle", look: 0.85, turns: true, stays: true, path: { dx: b[0] - a[0], dz: b[2] - a[2], speed: 0.62 + R() * 0.2, mode: 2, h: [0.25, 0.5, 0.75, 1].map((t) => t * up * 0.49) } });
      }
    }
    const depthS = tiers * 1.06, want = isMain ? 20 : 9; let n = 0;
    for (let k = 0; k < 150 && n < want; k++) {
      const z = depthS + 1.6 + R() * 5.0, x0 = (R() - 0.5) * L * 1.05, x1 = clampN(x0 + (R() < 0.5 ? -1 : 1) * (6 + R() * 16), -L * 0.56, L * 0.56), a = P(x0, 0, z), b = P(x1, 0, z + (R() - 0.5) * 1.5);
      if (!layout.clearOfTrack(a[0], a[2], 8) || !layout.clearOfTrack(b[0], b[2], 8)) continue;
      if (walker(C, spot(a[0], a[2]), spot(b[0], b[2]), {}, k < 110)) n++;
    }
    for (let k = 0, c = 0; k < 60 && c < (isMain ? 7 : 3); k++) { const p = P((R() - 0.5) * L, 0, depthS + 2 + R() * 5); if (solids.free(p[0], p[2], 1.0) && layout.clearOfTrack(p[0], p[2], 9) && !C.batch.list.some((q) => Math.hypot(q.pos[0] - p[0], q.pos[2] - p[2]) < 1.7)) c += chatRing(C, p[0], p[2], 2 + Math.floor(R() * 3)) ? 1 : 0; }
  });

  // ------------------------------------------------------------ meshes
  const pedestrians = new THREE.Group();
  pedestrians.name = "Pedestrians";
  const rvCamps = new THREE.Group(), fanZone = new THREE.Group(), other = new THREE.Group();
  rvCamps.name = "RV campgrounds"; fanZone.name = "Fan zone plaza"; other.name = "Trackside parking and services";
  root.add(rvCamps, fanZone, other);
  let motorhomeNamed = false;
  for (const V of venues.values()) {
    if (!V.objs.length) continue;
    const lod = V.build(ctx, windUniform);
    if (!motorhomeNamed && V.key.startsWith("camp:") && !V.key.endsWith("park") && V.big) { // names that other code and tests look up
      motorhomeNamed = true; V.big.name = "RV motorhomes"; if (V.small) V.small.name = "RV camp flags";
    }
    const shade = groundMarks(V, pad && V.owner === "medical" ? pad.world : gy, campOf(V.owner), V.key.endsWith("park"), layout.biome === "moab");
    if (shade) V.near.add(shade);
    (V.key.startsWith("camp:") ? rvCamps : V.key.startsWith("fan:") ? fanZone : other).add(lod);
  }
  /** How far one can run from here in eight directions without meeting a solid thing or the barrier. */
  const wayRuns = new Float32Array(8);
  const wayOut = (o) => {
    const P = o.path, at = P ? [0, 0.5, 1] : [0], out = [0, 0];
    if (!o.stays) {
      wayRuns.fill(9);
      for (const u of at) {
        const x = o.pos[0] + (P ? P.dx * u : 0), z = o.pos[2] + (P ? P.dz * u : 0);
        solids.rays(x, z, 0.28, wayRuns);
        if (!layout.clearOfTrack(x, z, 18)) for (let k = 0; k < 8; k++) for (let s = 1.5; s <= wayRuns[k]; s += 1.5) if (!layout.clearOfTrack(x + Math.sin((k * Math.PI) / 4) * s, z + Math.cos((k * Math.PI) / 4) * s, 9)) { wayRuns[k] = s - 1.5; break; }
      }
      for (let k = 0; k < 8; k++) out[k >> 2] += Math.min(15, Math.floor(Math.max(0, wayRuns[k]) / 0.6)) * 16 ** (k & 3);
    }
    const x = o.pos[0], z = o.pos[2];
    return [out[0], out[1], clampN((gy(x + 2.5, z) - gy(x - 2.5, z)) / 5, -0.4, 0.4), clampN((gy(x, z + 2.5) - gy(x, z - 2.5)) / 5, -0.4, 0.4)];
  };
  let walkerCount = 0;
  for (const C of crowds) {
    C.u = { ...U0, pass: { value: new THREE.Vector4(1, -1e4, -9e3, 0.3) }, live: { value: 0 }, lamp: { value: lampOf(C) } };
    if (!C.batch.build(C.center, C.u, figures, { depth, wayOut })) continue;
    walkerCount += C.batch.list.length;
    const lod = (C.lod = C.batch.lod);
    lod.name = C.name + " people"; lod.position.copy(C.center);
    pedestrians.add(lod);
    C.watch = { on: false, pass: 1, near: 1e9, past: 0, row: 0 };
  }
  pedestrians.userData.walkerCount = walkerCount;
  const firstStand = crowds.find((c) => c.key.startsWith("stand:") && c.batch.hi) || crowds.find((c) => c.batch.hi);
  if (firstStand) firstStand.batch.hi.name = "Walking fans shirts";

  const smoke = grillSmoke(sites.rvCamps || [], objOf, windUniform);
  if (smoke) rvCamps.add(smoke.mesh);

  // ------------------------------------------------------------ people who lose their place
  let now = 0;
  const scatterPeople = (o, vel) => {
    if (!o.people.length) return;
    const skip = [o.it.index]; // the table or chair that just moved
    for (const q of o.people) {
      const C = crowds.find((c) => c.batch.list[q.i] === q);
      if (!C || !C.batch.lod || q.fled) continue;
      const [x, y, z] = q.pos, away = Math.atan2(x - o.p.x + (vel ? vel.x * 0.05 : 0), z - o.p.z + (vel ? vel.z * 0.05 : 0));
      // Reserve the whole lane. Try shorter runs inside a tight site.
      // If boxed in, keep ducking instead of accepting an unchecked last ray.
      for (let k = 0; k < 33; k++) {
        const j = k % 11, a = away + (j % 2 ? 1 : -1) * Math.ceil(j / 2) * 0.34;
        const r = (5.5 + 3 * hash01(q.i * 3.3 + k)) * (k < 11 ? 1 : k < 22 ? 0.63 : 0.34);
        const dx = Math.sin(a) * r, dz = Math.cos(a) * r;
        if (!solids.walk(x, z, x + dx, z + dz, 0.26, skip) || !solids.free(x + dx, z + dz, 0.4, skip)) continue;
        if (!layout.clearOfTrack(x + dx, z + dz, 9) || !layout.clearOfTrack(x + dx * 0.5, z + dz * 0.5, 7)) continue;
        if (!laneFree(q.pos, [x + dx, y, z + dz], true, q)) continue;
        const h = lane(x, z, x + dx, z + dz);
        if (!flatLane(h, r)) continue;
        const ground = gy(x, z) - y;
        for (let i = 0; i < 4; i++) h[i] += ground;
        q.fled = { mode: 1, dx, dz };
        C.batch.flee(q, dx, dz, h, now);
        break;
      }
    }
  };

  // ------------------------------------------------------------ movables
  const _vel = new THREE.Vector3(), _at = new THREE.Vector3(), _mid = new THREE.Vector3(), _c0q = new THREE.Quaternion();
  const wreckLink = (l, vel) => { if (!l.broken) wreckObject(wreck, l, _mid.set(l.p.x, l.p.y + 1.2, l.p.z), vel, false); };
  const poseAll = (o) => { for (let i = 0; i < o.tpl.parts.length; i++) if (!o.venue.free[o.row + i]) o.venue.pose(o.row + i); o.venue.touch(); };
  const mend = (k) => {
    const V = k.venue, a = k.row, b = k.row + k.tpl.parts.length;
    wreck.clear(V, a, b);
    V.data.set(V.data0.subarray(a * RF, b * RF), a * RF); V.loc.set(V.loc0.subarray(a * 7, b * 7), a * 7); V.free.fill(0, a, b);
    k.broken = false; k.hits = 0;
  };
  /** Things without a collider are not on the list of what the reset puts back: the reset calls this for them. */
  const restoreLoose = () => { for (const l of loose) if (l.broken) mend(l); };
  /** Canopies without a collider: a car under the cloth brings it down; it is up again once everybody is far away. */
  const pushLoose = (x, z, vx, vz) => {
    for (const l of loose) {
      const dx = x - l.p.x, dz = z - l.p.z, d2 = dx * dx + dz * dz;
      if (d2 > 25) { if (l.broken && d2 < 62500) l.alone = 0; continue; }
      l.alone = 0;
      if (l.broken || vx * vx + vz * vz < 4) continue;
      const c = Math.cos(l.it.yaw), s = Math.sin(l.it.yaw);
      if (Math.abs(dx * c - dz * s) > l.it.half[0] + 0.9 || Math.abs(dx * s + dz * c) > l.it.half[2] + 0.9) continue;
      wreckObject(wreck, l, _mid.set(l.p.x, l.p.y + 1.2, l.p.z), _vel.set(vx, 0, vz), false);
    }
  };
  for (const o of objOf.values()) {
    const it = o.it, id = it.colliderId;
    if (!id) continue;
    const col = colliderOf.get(id), driven = col ? col.kind === COLLIDER_KIND.MOVABLE : false;
    const c0 = col ? new THREE.Vector3(col.pos[0], col.pos[1], col.pos[2]) : new THREE.Vector3(it.pos[0], it.pos[1] + it.half[1], it.pos[2]);
    const y0 = new THREE.Quaternion().setFromAxisAngle(UP, col ? col.yaw || 0 : it.yaw), rel = o.p0.clone().sub(c0).applyQuaternion(y0.clone().invert()), relQ = y0.clone().invert().multiply(o.q0);
    const venue = o.venue;
    movables.set(id, {
      tag: it.tag,
      /** Follow the physics body: its centre and turn, as the kernel reports them. */
      setPose(pos, quat) {
        xyz(pos, _at);
        if (Array.isArray(quat) || ArrayBuffer.isView(quat)) _c0q.set(quat[0], quat[1], quat[2], quat[3]); else _c0q.set(quat.x, quat.y, quat.z, quat.w);
        const moved = _at.distanceToSquared(c0) > 0.09;
        o.p.copy(rel).applyQuaternion(_c0q).add(_at); o.q.copy(_c0q).multiply(relQ);
        if (Math.abs(o.p.x - (o.gx ?? 1e9)) + Math.abs(o.p.z - (o.gz ?? 0)) > 0.4) { o.gx = o.p.x; o.gz = o.p.z; o.ground = gy(o.p.x, o.p.z); }
        if (moved && !o.moved) { o.moved = true; setShade(o, false); scatterPeople(o, null); smoke?.stop(o); for (const l of o.links) wreckLink(l, _vel.set(3, 0, 0)); }
        poseAll(o);
      },
      /** Swap in the damage. Returns what debris code needs to know, or null when nothing gave way. */
      breakAt(worldPos, vel) {
        if (vel == null || typeof vel === "number") _vel.set(0, 0, vel || 8).applyQuaternion(o.q); else xyz(vel, _vel);
        if (worldPos) xyz(worldPos, _at); else _at.set(o.p.x, o.p.y + it.half[1], o.p.z);
        if (!wreckObject(wreck, o, _at, _vel, driven)) return null;
        scatterPeople(o, _vel); smoke?.stop(o);
        if (!driven && !WHEELED[it.tag]) setShade(o, false);
        for (const l of o.links) wreckLink(l, _vel);
        const t = o.tints[0] || [0.6, 0.6, 0.6];
        return { type: it.tag, tag: it.tag, pos: [o.p.x, o.p.y, o.p.z], yaw: it.yaw, color: _hexC.setRGB(t[0], t[1], t[2]).getHex(), size: [it.half[0] * 2, it.half[1] * 2, it.half[2] * 2], half: it.half.slice(), mass: VENUE_MODELS[it.tag].mass, speed: _vel.length(), owner: it.owner };
      },
      /** Put the very same rows back. */
      restore() {
        o.p.copy(o.p0); o.q.copy(o.q0); o.broken = false; o.moved = false; o.hits = 0; o.ground = o.ground0;
        mend(o); o.links.forEach(mend);
        setShade(o, true);
        for (const q of o.people) if (q.fled) { q.fled = null; crowds.find((c) => c.batch.list[q.i] === q)?.batch.back(q); }
        smoke?.start(o);
        applyLive(venue);
        venue.touch();
      },
    });
  }

  // the live cookout draws its own lid, food and plates: fold ours away while it runs
  const LIVE_PARTS = new Set(["lid", "food"]);
  const applyLive = (V) => {
    for (const o of V.objs) if (o.tag === "grill" || o.tag === "serving_table" || o.tag === "table") o.tpl.parts.forEach((p, i) => { const r = o.row + i, keep = o.tag === "grill" ? !LIVE_PARTS.has(p.name) : !(o.tag === "table" ? /^ware[01]$/ : /^ware[0-2]$/).test(p.name); if (!keep && !V.free[r]) V.data[r * RF + 3] = V.hiddenLive ? 0 : V.data0[r * RF + 3]; });
    V.touch();
  };
  const campPeople = {
    setHidden(campIndex, hidden) {
      const C = crowds.find((c) => c.key === "camp:" + campIndex), V = venues.get("camp:" + campIndex);
      if (C?.u) C.u.live.value = hidden ? 1 : 0;
      if (V && V.hiddenLive !== Boolean(hidden)) { V.hiddenLive = Boolean(hidden); applyLive(V); }
      smoke?.hide(campIndex, hidden);
    },
  };

  // ------------------------------------------------------------ every frame
  let last = null;
  const carVals = U0.cars ? U0.cars.value : null, carWas = new Float32Array((carVals ? carVals.length : 0) * 2), carP = U0.car.value;
  let prevX = 0, prevZ = 0, ownSpeed = 0;
  // ---- ground that cars off the road take. A path starts where the car left the road, follows it, and is given
  // back slowly after it has gone.
  const wayA = U0.wayA.value, wayB = U0.wayB.value;
  const paths = wayB.map((b, i) => ({ a: wayA[i], b, car: -1, amt: 0, hold: 0 })), driven = Array.from({ length: carVals ? carVals.length : 1 }, () => ({ x: 0, z: 0, hx: 0, hz: 1, path: -1, seen: false }));
  const dropPaths = () => { for (const p of paths) { p.car = -1; p.amt = 0; p.b.w = 0; } for (const c of driven) { c.path = -1; c.seen = false; } U0.clearing.value.set(0, 0); };
  dropPaths();
  const release = (c) => { if (c.path >= 0) { paths[c.path].car = -1; paths[c.path].hold = 1.6; c.path = -1; } };
  const followCars = (dt) => {
    for (let i = 0; i < driven.length; i++) {
      const c = driven[i], v = carVals ? carVals[i] : carP, on = !carVals || v.w >= 0;
      if (!on && !(i === 0 && carVals && carVals.every((q) => q.w < 0))) { release(c); c.seen = false; continue; }
      const x = on ? v.x : carP.x, z = on ? v.z : carP.z, mx = x - c.x, mz = z - c.z, m = Math.hypot(mx, mz);
      const jumped = !c.seen || m > Math.max(2.5, 100 * dt), sp = jumped ? 0 : Math.min(95, m / dt);
      if (jumped) release(c);
      c.x = x; c.z = z; c.seen = true;
      if (sp > 1.5) { const k = Math.min(1, dt * 14), hx = c.hx + (mx / m - c.hx) * k, hz = c.hz + (mz / m - c.hz) * k, l = Math.hypot(hx, hz); if (l > 0.2) { c.hx = hx / l; c.hz = hz / l; } else { c.hx = mx / m; c.hz = mz / m; } }
      let near = false;
      for (const C of crowds) if (Math.hypot(C.center.x - x, C.center.z - z) < C.r + 14 + sp) { near = true; break; }
      const off = near && (layout.clearOfTrack(x, z, 0.6) || (sp > 6 && layout.clearOfTrack(x + c.hx * sp * 0.3, z + c.hz * sp * 0.3, 0.6)));
      if (!off || jumped) { if (!off) release(c); continue; }
      let p = c.path >= 0 ? paths[c.path] : null;
      if (p) { // a bend or a long run is a new piece of the path
        const lx = x - p.b.x, lz = z - p.b.y, l = Math.hypot(lx, lz);
        if (l > 34 || (l > 4 && (lx * c.hx + lz * c.hz) / l < 0.8)) { release(c); p = null; }
      }
      if (!p) {
        if (sp < 1.2) continue;
        let k = 0;
        for (let q = 1; q < paths.length; q++) if ((paths[q].car >= 0 ? 9 : paths[q].amt) < (paths[k].car >= 0 ? 9 : paths[k].amt)) k = q;
        if (paths[k].car >= 0) continue;
        p = paths[k]; p.car = i; p.amt = 0; p.b.x = x; p.b.y = z; c.path = k;
      }
      p.a.set(x, z, c.hx, c.hz); p.b.z = 3.4 + 0.9 * Math.min(sp, 46);
      p.amt = Math.min(1, p.amt + dt / 0.2); p.b.w = p.amt;
    }
    for (const p of paths) {
      if (p.car >= 0 || p.amt <= 0) continue;
      if ((p.hold -= dt) > 0) { p.b.z += (3.4 - p.b.z) * Math.min(1, dt * 3); continue; }
      p.amt = Math.max(0, p.amt - dt / 5); p.b.w = -p.amt * p.amt * (3 - 2 * p.amt);
    }
    // are the clear circles opening or closing
    const w = U0.clearing.value;
    if (U0.clear) {
      let up = 0, down = 0;
      for (let i = 0; i < clearWas.length; i++) { const a = U0.clear.value[i].w, d = (a - clearWas[i]) / dt; clearWas[i] = a; if (d > 0.12) up = 1; else if (d < -0.04 && a > 0.01) down = 1; }
      const k = Math.min(1, dt * 7); w.x += (up - w.x) * k; w.y += (down - w.y) * k;
    }
  };
  const clearWas = new Float32Array(U0.clear ? U0.clear.value.length : 0);
  /** What a car means to the people of one venue: 0 nothing, 1 worth watching, 2 slow or stopped right beside them. */
  const carSeen = (C, x, z, sp) => {
    const d = Math.hypot(x - C.center.x, z - C.center.z) - C.r * 0.5;
    return sp > 12 ? (d < Math.max(40, Math.min(140, 2.5 * sp)) ? 1 : 0) : d < 26 ? 2 : 0;
  };
  /** breakageRate: how fast broken pieces fall. A replay may be slow or stand still. */
  const update = (t, breakageRate = 1) => {
    const dt = last === null ? 0 : t - last;
    last = t; now = t;
    if (dt < 0 || dt > 1.5) { for (const C of crowds) if (C.u) { C.u.pass.value.y = -1e4; C.u.pass.value.z = -9e3; if (C.watch) { C.watch.on = false; C.watch.still = 0; } } prevX = carP.x; prevZ = carP.z; dropPaths(); }
    else if (dt > 0) {
      const vx = clampN((carP.x - prevX) / dt, -95, 95), vz = clampN((carP.z - prevZ) / dt, -95, 95);
      ownSpeed = Math.min(95, Math.hypot(vx, vz)); prevX = carP.x; prevZ = carP.z;
      if (loose.length) {
        for (const l of loose) if (l.broken && (l.alone = (l.alone || 0) + dt) > 20) mend(l);
        pushLoose(carP.x, carP.z, vx, vz);
        for (let i = 0; i < carWas.length / 2; i++) {
          const c = carVals[i], mx = c.x - carWas[i * 2], mz = c.z - carWas[i * 2 + 1], m = Math.hypot(mx, mz);
          carWas[i * 2] = c.x; carWas[i * 2 + 1] = c.z;
          if (c.w > 2 && m > 1e-3 && m < 95 * dt) pushLoose(c.x, c.z, (mx / m) * c.w, (mz / m) * c.w); // a slot that changed cars jumps further
        }
      }
      wreck.update(Math.min(dt, 0.1) * breakageRate);
      followCars(dt);
    }
    // one watching clock per venue: starts when a quick car is on its way, ends a moment after the last has gone
    if (dt > 0) for (const C of crowds) {
      const w = C.watch;
      if (!w) continue;
      let fed = false, seen = 0;
      if (carVals) for (let i = 0; i < carVals.length; i++) if (carVals[i].w >= 0) { fed = true; const s = carSeen(C, carVals[i].x, carVals[i].z, carVals[i].w); if (s === 1 || !seen) seen = s; }
      if (!fed) seen = carSeen(C, carP.x, carP.z, ownSpeed);
      // a car that stands there is looked at for a while, then only glanced at now and again
      w.still = seen === 2 ? (w.still || 0) + Math.min(dt, 0.1) : 0;
      const hot = seen === 1 || (seen === 2 && w.still % 23 < 7);
      const p = C.u.pass.value;
      if (hot) { w.past = 0; if (!w.on) { w.on = true; if (t - w.end < 14) w.row++; else w.row = 0; w.pass = (w.pass % 997) + 1; p.x = w.pass; p.y = t; p.w = w.row > 3 ? 0.15 : 0.32; } p.z = t + 1e4; }
      else if (w.on && (w.past += dt) > 0.6) { w.on = false; w.end = t; p.z = t; }
    }
    for (const V of venues.values()) if (V.tex) V.flush();
    CAMP_MAPS.uCampTime.value = t % 3600; stepCampLamps(_eye, t);
    if (finer) finer.step(); else if (!asked && !LOW_PICTURES && globalThis.WebGL2RenderingContext) refine().catch(() => {}); // first picture is out: now is the time
  };
  // The detailed models are looked for once everything needed to start is there; without them the plain ones stay,
  // as they do on the low step of the picture: 40 MB on the graphics card
  let finer = null, asked = null;
  CAMP_MAPS.uCampDust.value.setHex(CAMP_DUST[layout.biome] ?? CAMP_DUST.other);
  const refine = () => (asked ??= startFirst().then(loadCampMaps).then(() => (finer = refineVenues(venues, _eye, FLEET_TAGS))));
  return { root, pedestrians, rvCamps, fanZone, other, venues, crowds, movables, concessions, campPeople, update, refine, objOf, solids, wreck, smoke, looks, loose, restoreLoose };
}

// where the picture of the ground lies on the sheet of the camps, a little inside its edge
const POOL_CELL = [CELLS.ground[0] + 3, CELLS.ground[1] + 3, CELLS.ground[2] - 6, CELLS.ground[3] - 6].map((v) => (v / SHEET).toFixed(6));
/** Soft shade and worn grass under everything that stands on the ground: one thin transparent mesh per venue. */
function groundMarks(V, gy, camp, park, sand) {
  const P = [], C = [], I = [], c = V.center;
  const L = []; // 1 = a pool of bulb light, there only after dark
  const patch = (x, z, yaw, hx, hz, soft, rgb, a, seg = 3, lift = 0.018, o = null, lamp = 0) => {
    const from = C.length;
    const cs = Math.cos(yaw), sn = Math.sin(yaw), ex = [-1, ...Array.from({ length: seg + 1 }, (_, k) => mixN(-1, 1, k / seg) * 0.999), 1], base = P.length / 3, n = ex.length;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const edge = i === 0 || j === 0 || i === n - 1 || j === n - 1, lx = ex[j] * hx + (j === 0 ? -soft : j === n - 1 ? soft : 0), lz = ex[i] * hz + (i === 0 ? -soft : i === n - 1 ? soft : 0), wx = x + lx * cs + lz * sn, wz = z - lx * sn + lz * cs;
      P.push(wx - c.x, gy(wx, wz) + lift - c.y, wz - c.z); C.push(rgb[0], rgb[1], rgb[2], edge ? 0 : a); L.push(lamp);
    }
    for (let i = 0; i + 1 < n; i++) for (let j = 0; j + 1 < n; j++) { const k = base + i * n + j; I.push(k, k + n, k + n + 1, k, k + n + 1, k + 1); }
    if (o) o.shade = [o.shade ? o.shade[0] : from, C.length];
  };
  /** All the lamps of a camp together, out to the rope and a little beyond: weak, almost only added light, and fading out without an edge. */
  const wash = (camp) => {
    const T = camp.toTrack, R = camp.right, hx = 25, hz = 14.5, nx = 26, nz = 15, w = nx + 1, at = [], y = [];
    const rgb = sand ? [0.42, 0.30, 0.17] : [0.20, 0.23, 0.085]; // what the light falls on
    const X = (i, j) => camp.pos[0] + R[0] * (j / nx * 2 - 1) * hx + T[0] * (3.5 + (i / nz * 2 - 1) * hz);
    const Z = (i, j) => camp.pos[2] + R[2] * (j / nx * 2 - 1) * hx + T[2] * (3.5 + (i / nz * 2 - 1) * hz);
    for (let i = 0; i <= nz; i++) for (let j = 0; j <= nx; j++) y.push(gy(X(i, j), Z(i, j)));
    const up = y.slice();
    // Where the ground rises between two corners the mesh is lifted over it, or a dark hole would show
    const over = (i, j, p, q) => { const more = gy(X(i, j), Z(i, j)) - (y[p] + y[q]) / 2; if (more > 0) for (const k of [p, q]) up[k] = Math.max(up[k], y[k] + more); };
    for (let i = 0; i <= nz; i++) for (let j = 0; j <= nx; j++) {
      const k = i * w + j;
      if (j < nx) over(i, j + 0.5, k, k + 1);
      if (i < nz) over(i + 0.5, j, k, k + w);
      if (i < nz && j < nx) over(i + 0.5, j + 0.5, k, k + w + 1);
    }
    for (let i = 0; i <= nz; i++) for (let j = 0; j <= nx; j++) {
      const u = Math.abs(j / nx * 2 - 1), v = Math.abs(i / nz * 2 - 1), d = Math.max(0, ((u ** 3 + v ** 3) ** (1 / 3) - 0.46) / 0.53);
      at.push(d < 1 ? P.length / 3 : -1);
      if (d >= 1) continue;
      P.push(X(i, j) - c.x, up[i * w + j] + 0.04 - c.y, Z(i, j) - c.z); L.push(1);
      C.push(rgb[0], rgb[1], rgb[2], 0.2 * Math.sqrt(1 - d * d * (3 - 2 * d))); // the shader squares it
    }
    for (let i = 0; i < nz; i++) for (let j = 0; j < nx; j++) {
      const k = i * w + j, q = [at[k], at[k + w], at[k + w + 1], at[k + 1]];
      if (q.every((e) => e >= 0)) I.push(q[0], q[2], q[1], q[0], q[3], q[2]);
    }
  };
  const dirt = [0.105, 0.082, 0.052], dark = [0.012, 0.012, 0.014];
  if (camp?.stations && !park) {
    const S = camp.stations, T = camp.toTrack;
    if (S.lane) { const a = S.lane.a, b = S.lane.b, yaw = Math.atan2(-(b[2] - a[2]), b[0] - a[0]); patch((a[0] + b[0]) / 2, (a[2] + b[2]) / 2, yaw, Math.hypot(b[0] - a[0], b[2] - a[2]) / 2, 0.45, 0.7, dirt, 0.42, 16, 0.012); if (S.cook && S.host) patch((S.cook.pos[0] + S.host.pos[0]) / 2 + T[0] * 0.5, (S.cook.pos[2] + S.host.pos[2]) / 2 + T[2] * 0.5, yaw, 4.0, 1.0, 1.1, dirt, 0.40, 8, 0.010); }
  }
  if (camp && !park) wash(camp); // before the shade, which then lies on it
  for (const o of V.objs) {
    const h = o.it.half, big = ["coach", "pickup", "parked_car", "food_truck", "tv_truck", "medical_car", "ambulance", "fire_pickup", "course_car", "booth", "restroom", "small_tent"].includes(o.tag);
    if (big) patch(o.p.x, o.p.z, o.it.yaw, h[0] * 0.86, h[2] * 0.86, 0.38, dark, o.tag === "small_tent" ? 0.4 : 0.66, h[0] > 2.5 || h[2] > 2.5 ? 4 : 2, 0.022, o);
    else if (["table", "prep_table", "serving_table", "grill", "cooler", "bin", "umbrella_table", "camp_chair", "paddling_pool", "beanbags", "tyres", "moped", "telly", "planter", "firebowl", "log"].includes(o.tag)) patch(o.p.x, o.p.z, o.it.yaw, h[0] * 0.6, h[2] * 0.6, 0.3, dark, o.tag === "serving_table" || o.tag === "cooler" || o.tag === "bin" ? 0.5 : 0.30, 1, 0.024, o);
  }
  if (!park && /^fan:/.test(V.key)) {
    const pool = sand ? [0.062, 0.042, 0.020] : [0.058, 0.044, 0.016], S = camp?.stations, T = camp?.toTrack;
    for (const o of V.objs) {
      if (o.tag === "awning" || o.tag === "gazebo") patch(o.p.x, o.p.z, o.it.yaw, o.it.half[0] * 0.7, o.it.half[2] * 0.7, 2.6, pool, 0.55, 4, 0.03, null, 1);
      else if (o.tag === "booth" || o.tag === "food_truck") { _v0.set(0, 0, o.d / 2 + 1.0).applyQuaternion(o.turn).applyQuaternion(o.q).add(o.p); patch(_v0.x, _v0.z, o.it.yaw, 0.9, 0.9, 2.8, pool, 0.55, 4, 0.03, null, 1); }
    }
    if (S?.cook && S.host) patch((S.cook.pos[0] + S.host.pos[0]) / 2 + T[0] * 1.2, (S.cook.pos[2] + S.host.pos[2]) / 2 + T[2] * 1.2, camp.yaw, 3.4, 0.6, 2.4, pool, 0.45, 5, 0.034, null, 1);
  }
  if (!I.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(P), 3));
  const N = new Float32Array(P.length); for (let i = 1; i < N.length; i += 3) N[i] = 1;
  g.setAttribute("normal", new THREE.BufferAttribute(N, 3));
  g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(C), 4));
  g.setAttribute("aPool", new THREE.BufferAttribute(new Uint8Array(L), 1));
  g.setIndex(P.length / 3 > 65535 ? new THREE.BufferAttribute(new Uint32Array(I), 1) : new THREE.BufferAttribute(new Uint16Array(I), 1));
  g.computeBoundingSphere();
  if (!groundMarks.mat) {
    groundMarks.mat = new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, depthWrite: false, roughness: 1, metalness: 0, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, envMapIntensity: 0.2, premultipliedAlpha: true });
    groundMarks.mat.name = "Venue ground marks"; groundMarks.mat.userData.allowTransparentAtmo = true;
    groundMarks.mat.customProgramCacheKey = () => "ApexVenueGround2026_v2";
    groundMarks.mat.onBeforeCompile = (shader) => {
      shader.uniforms.uPoolNight = WORLD_ATMO.uNightLampStrength; shader.uniforms.uCampMap = CAMP_MAPS.uCampMap; Object.assign(shader.uniforms, CAMP_LAMPS);
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute float aPool;\nuniform float uPoolNight;\nvarying float vPool;\nvarying vec3 vPoolAt;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvPool = aPool;\nvPoolAt = (modelMatrix * vec4(position, 1.0)).xyz;\nif (aPool > 0.5 && uPoolNight < 0.004) transformed = vec3(0.0); // no pool by day: nothing to fill");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>
uniform float uPoolNight;
varying float vPool;
varying vec3 vPoolAt;
uniform sampler2D uCampMap;
${LAMPS_GLSL}`)
        // the ground itself is drawn by others: here only what the lamps add to it, seen through a picture of trodden grass, laid there and back
        .replace("#include <color_fragment>", `#include <color_fragment>
vec3 poolLight = vec3(0.0);
if (vPool > 0.5) {
  vec2 q = vPoolAt.xz / 1.9, dx = dFdx(q) * ${POOL_CELL[2]}, dy = dFdy(q) * ${POOL_CELL[3]}, c = abs(fract(q * 0.5) * 2.0 - 1.0);
  vec3 g = textureGrad(uCampMap, vec2(${POOL_CELL[0]}, ${POOL_CELL[1]}) + c * vec2(${POOL_CELL[2]}, ${POOL_CELL[3]}), dx, dy).rgb;
  poolLight = diffuseColor.rgb * (0.12 + 9.0 * g * g) * uPoolNight * smoothstep(0.0, 0.16, diffuseColor.a) * (vec3(0.030, 0.020, 0.010) + campLampLight(vPoolAt, vec3(0.0, 1.0, 0.0), 0.1));
  diffuseColor.rgb = vec3(0.0);
}`)
        .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += poolLight;")
        .replace("#include <premultiplied_alpha_fragment>", "if (vPool > 0.5) gl_FragColor.a = 0.0; else gl_FragColor.rgb *= gl_FragColor.a;"); // light is added, shade covers
    };
  }
  const m = new THREE.Mesh(g, groundMarks.mat);
  m.name = "Venue ground marks"; m.renderOrder = -1; m.receiveShadow = true;
  m.userData.skipShadowCast = true; m.userData.skipProbe = true;
  V.shade = g.attributes.color; V.shade0 = V.shade.array.slice();
  return m;
}
/** The shade under a thing goes when the thing does. */
function setShade(o, on) {
  const S = o.venue.shade;
  if (!S || !o.shade || o.shaded === !on) return;
  o.shaded = !on;
  for (let i = o.shade[0] + 3; i < o.shade[1]; i += 4) S.array[i] = on ? o.venue.shade0[i] : 0;
  S.needsUpdate = true;
}

/** Grill smoke for all camps: soft puffs from the chimney that lean with the wind. One draw. */
function grillSmoke(camps, objOf, windUniform) {
  const src = [];
  camps.forEach((c, i) => { const o = objOf.get(c.stations?.grill); if (o) src.push({ i, o }); });
  if (!src.length) return null;
  const PUFFS = 16, n = src.length * PUFFS, geo = new THREE.PlaneGeometry(1, 1), phase = new Float32Array(n * 3), on = { value: Array.from({ length: 8 }, () => 1) };
  const tex = makeCanvasTexture(128, 128, (ctx, w, h) => {
    const img = ctx.createImageData(w, h), R = makePrng(0x5b09c3a1), G = 16, grid = Float32Array.from({ length: G * G }, () => R());
    const s = (x, y) => { const xi = Math.floor(x), yi = Math.floor(y), a = x - xi, b = y - yi, u = a * a * (3 - 2 * a), v = b * b * (3 - 2 * b), q = (i, j) => grid[(((yi + j) % G) + G) % G * G + (((xi + i) % G) + G) % G]; return (q(0, 0) * (1 - u) + q(1, 0) * u) * (1 - v) + (q(0, 1) * (1 - u) + q(1, 1) * u) * v; };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const u = x / w, v = y / h, f = s(u * 4, v * 4) * 0.55 + s(u * 8 + 3, v * 8) * 0.3 + s(u * 16, v * 16 + 5) * 0.15, r = Math.hypot(u * 2 - 1 + (f - 0.5) * 0.5, v * 2 - 1 + (f - 0.5) * 0.4), d = clamp01((1 - r) * 1.5) * clamp01((f - 0.18) * 1.9), l = 205 + 45 * (1 - v), o = (y * w + x) * 4;
      img.data[o] = l; img.data[o + 1] = l; img.data[o + 2] = l + 4; img.data[o + 3] = Math.round(255 * d);
    }
    ctx.putImageData(img, 0, 0);
  });
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
  mat.name = "Grill smoke";
  mat.customProgramCacheKey = () => "ApexGrillSmoke2026_v1";
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uWindTime: windUniform, uSmokeOn: on, uSunGlowColor: WORLD_ATMO.uSunGlowColor, uSkyHorizonColor: WORLD_ATMO.uSkyHorizonColor, uNightDarken: WORLD_ATMO.uNightDarken });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uWindTime;\nuniform float uSmokeOn[8];\nattribute vec3 aPuff;\nvarying vec2 vPuff;")
      .replace("#include <project_vertex>", `float life = fract(uWindTime * 0.21 + aPuff.x);
float strong = 0.72 + 0.28 * sin(uWindTime * 0.13 + aPuff.z * 2.1);
vec3 c = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
float up = life * (1.6 + 3.0 * life);
c += vec3(0.62 * up * life + 0.18 * sin(life * 7.0 + aPuff.y * 6.28) * life, up, 0.44 * up * life + 0.18 * cos(life * 6.0 + aPuff.y * 9.0) * life);
float s = 0.20 + 1.55 * pow(life, 0.8), a = aPuff.y * 6.28 + life * 1.1;
vPuff = vec2(smoothstep(0.0, 0.06, life) * pow(1.0 - life, 1.35) * strong * uSmokeOn[int(aPuff.z + 0.5)], life);
vec2 corner = vec2(position.x * cos(a) - position.y * sin(a), position.x * sin(a) + position.y * cos(a)) * s * step(0.004, vPuff.x);
vec4 mvPosition = modelViewMatrix * vec4(c, 1.0);
mvPosition.xy += corner;
gl_Position = projectionMatrix * mvPosition;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uSunGlowColor;\nuniform vec3 uSkyHorizonColor;\nuniform float uNightDarken;\nvarying vec2 vPuff;")
      .replace("#include <dithering_fragment>", `float wear = smoothstep(vPuff.y * 0.40, vPuff.y * 0.40 + 0.35, gl_FragColor.a);
gl_FragColor.rgb *= (mix(uSkyHorizonColor, uSunGlowColor, 0.35) * 0.62 + vec3(0.30)) * (1.0 - 0.82 * clamp(uNightDarken, 0.0, 1.0));
gl_FragColor.a *= vPuff.x * 0.80 * (0.25 + 0.75 * wear);
#include <dithering_fragment>`);
  };
  geo.setAttribute("aPuff", new THREE.InstancedBufferAttribute(phase, 3));
  const mesh = new THREE.InstancedMesh(geo, mat, n);
  mesh.name = "RV BBQ smoke"; mesh.renderOrder = 6;
  mesh.userData.skipShadowCast = true; mesh.userData.skipProbe = true;
  src.forEach(({ i, o }, s) => {
    const kind = o.variant % 3;
    _v0.set(kind === 0 ? -0.50 : 0, kind === 0 ? 1.62 : 1.02, kind === 0 ? 0.18 : 0).applyQuaternion(o.turn).applyQuaternion(o.q).add(o.p);
    for (let k = 0; k < PUFFS; k++) { mesh.setMatrixAt(s * PUFFS + k, _m0.makeTranslation(_v0.x, _v0.y, _v0.z)); phase.set([k / PUFFS, hash01(k * 3.7 + s), i], (s * PUFFS + k) * 3); }
  });
  finalizeInstanced(mesh, 6);
  const set = (o, v) => { const s = src.find((q) => q.o === o); if (s) on.value[s.i] = v; };
  return { mesh, stop: (o) => set(o, 0), start: (o) => set(o, 1), hide: (ci, h) => { if (ci < 8) on.value[ci] = h ? 0.25 : 1; } };
}

// =============================================================================
// 4. TRACKSIDE OPS: LED JUMBOTRONS + MEDICAL BAY HARDSTANDING
// =============================================================================
function buildRaceDayOps(layout, track = null, venue = "APEX CIRCUIT") {
  const sites = layout.raceDaySites;
  if (!sites) return null;
  const group = new THREE.Group();
  group.name = "Race day ops";
  const gy = (x, z) => { const h = layout.groundHit ? layout.groundHit(x, z) : null, y = h ? h.point.y : layout.sampleGroundHeight(x, z); return Number.isFinite(y) ? y : 0; };

  // 4a. Giant trackside LED jumbotrons (outdoor SMD LED shader + live canvas)
  const screens = [];
  if (sites.jumbotrons?.length) {
    const jumboKit = createJumbotronKit(track, venue);
    for (let i = 0; i < sites.jumbotrons.length; i++) {
      const jb = sites.jumbotrons[i];
      const g = jumboKit.createInstance();
      const jx = jb.pos[0], jz = jb.pos[2];
      g.position.set(jx, gy(jx, jz), jz);
      g.rotation.y = jb.yaw;
      g.userData.dynamicTransform = true; // a hard enough hit can push it over
      group.add(g);
      screens.push(g);
    }
    group.userData.updateJumbotrons = jumboKit.update;
    group.userData.jumbotronBeaconMat = jumboKit.beaconMat;
  }

  // 4b. Medical bay: concrete slabs laid piece by piece on the ground, lines painted on. The vehicles are layout items.
  if (sites.medicalBay) {
    const mb = sites.medicalBay, bay = new THREE.Group();
    bay.name = "Medical & Safety Car bay";
    const { x0, x1, z0, z1, local } = medicalPad(layout, gy), nx = Math.max(1, Math.round((x1 - x0) / 2.4)), nz = Math.max(1, Math.round((z1 - z0) / 2.4)), k = new VenueKit(), g = 0.02;
    const at = (x, z, dy) => [x, local(x, z) + dy, z], rect = (ax, bx, az, bz, dy) => k.quad(at(ax, bz, dy), at(bx, bz, dy), at(bx, az, dy), at(ax, az, dy));
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const ax = mixN(x0, x1, i / nx), bx = mixN(x0, x1, (i + 1) / nx), az = mixN(z0, z1, j / nz), bz = mixN(z0, z1, (j + 1) / nz), last = i === nx - 1;
      k.paint([0x7d8082, 0x747779, 0x85888a][(i * 5 + j * 3) % 3], 0.92); rect(ax, last ? bx : bx - g, az, j === nz - 1 ? bz : bz - g, 0);
      k.paint(0x5a5d5f, 0.95); // joints lie in the slab, so nothing shows through them
      if (!last) rect(bx - g, bx, az, bz, 0);
      if (j < nz - 1) rect(ax, last ? bx : bx - g, bz - g, bz, 0);
    }
    k.paint(0x55585a, 0.95);
    for (const [ax, az, bx, bz] of [[x0, z1, x1, z1], [x1, z1, x1, z0], [x1, z0, x0, z0], [x0, z0, x0, z1]]) k.quad(at(ax, az, -0.9), at(bx, bz, -0.9), at(bx, bz, 0), at(ax, az, 0));
    k.paint(0xd8dbdc, 0.8); rect(x0 + 0.14, x0 + 0.24, z0, z1, 0.012); rect(x1 - 0.24, x1 - 0.14, z0, z1, 0.012);
    const t = k.done(), geo = new THREE.BufferGeometry(), idx = t.big;
    geo.setAttribute("position", new THREE.BufferAttribute(t.p, 3)); geo.setAttribute("normal", new THREE.BufferAttribute(t.nrm, 3)); geo.setAttribute("color", new THREE.BufferAttribute(t.c, 3)); geo.setIndex(idx);
    geo.computeBoundingSphere();
    const pad = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 }));
    pad.name = "Medical bay hardstanding"; pad.receiveShadow = true; pad.userData.skipShadowCast = true; pad.userData.skipProbe = true;
    bay.position.set(mb.pos[0], mb.pos[1], mb.pos[2]); bay.rotation.y = mb.yaw;
    bay.add(pad);
    group.add(bay);
  }
  group.userData.screens = screens;
  return group;
}

/** Hardstanding for the rescue vehicles: one flat plate that follows the slope and lies just clear of the grass. */
function medicalPad(layout, gy) {
  const mb = layout.raceDaySites.medicalBay, cars = (layout.items || []).filter((q) => q.owner === "medical"), cs = Math.cos(mb.yaw), sn = Math.sin(mb.yaw);
  let x0 = -3.6, x1 = 3.6, z0 = -4.8, z1 = 4.8;
  for (const q of cars) { // it covers every parked vehicle with a metre to spare
    const dx = q.pos[0] - mb.pos[0], dz = q.pos[2] - mb.pos[2], lx = dx * cs - dz * sn, lz = dx * sn + dz * cs, r = q.half[0] + 0.8, e = q.half[2] + 0.8;
    x0 = Math.min(x0, lx - r); x1 = Math.max(x1, lx + r); z0 = Math.min(z0, lz - e); z1 = Math.max(z1, lz + e);
  }
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, n = 12, S = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) { const x = mixN(x0, x1, i / n), z = mixN(z0, z1, j / n); S.push([x - cx, z - cz, gy(mb.pos[0] + x * cs + z * sn, mb.pos[2] - x * sn + z * cs) - mb.pos[1]]); }
  let h = 0, xx = 0, zz = 0, xh = 0, zh = 0; // best plane; the samples are symmetric, so the axes separate
  for (const [x, z, y] of S) { h += y / S.length; xx += x * x; zz += z * z; xh += x * y; zh += z * y; }
  const ax = xh / xx, az = zh / zz;
  let lift = 0; for (const [x, z, y] of S) lift = Math.max(lift, y - (h + ax * x + az * z));
  const local = (x, z) => h + ax * (x - cx) + az * (z - cz) + Math.min(lift, 0.55) + 0.03;
  const world = (wx, wz) => { const dx = wx - mb.pos[0], dz = wz - mb.pos[2]; return mb.pos[1] + local(dx * cs - dz * sn, dx * sn + dz * cs); };
  return { x0, x1, z0, z1, local, world };
}

/** Jumbotrons are whole objects, not venue rows: move the group itself. */
function jumbotronMovables(layout, screens, out) {
  (layout.items || []).filter((q) => q.tag === "jumbotron").forEach((it) => {
    let g = null, best = 6;
    for (const s of screens) { const d = Math.hypot(s.position.x - it.pos[0], s.position.z - it.pos[2]); if (d < best) { best = d; g = s; } }
    if (!g || !it.colliderId) return;
    const col = (layout.worldColliders || []).find((c, i) => (c.id ?? i + 1) === it.colliderId);
    const p0 = g.position.clone(), q0 = g.quaternion.clone(), c0 = col ? new THREE.Vector3(col.pos[0], col.pos[1], col.pos[2]) : new THREE.Vector3(it.pos[0], it.pos[1] + it.half[1], it.pos[2]);
    const y0i = new THREE.Quaternion().setFromAxisAngle(UP, col ? col.yaw || 0 : it.yaw).invert(), rel = p0.clone().sub(c0).applyQuaternion(y0i), relQ = y0i.clone().multiply(q0);
    const at = new THREE.Vector3(), q = new THREE.Quaternion();
    const put = () => { g.updateMatrix(); g.updateMatrixWorld(true); };
    out.set(it.colliderId, {
      tag: "jumbotron",
      setPose(pos, quat) { xyz(pos, at); if (Array.isArray(quat) || ArrayBuffer.isView(quat)) q.set(quat[0], quat[1], quat[2], quat[3]); else q.set(quat.x, quat.y, quat.z, quat.w); g.position.copy(rel).applyQuaternion(q).add(at); g.quaternion.copy(q).multiply(relQ); put(); },
      breakAt() { return { type: "jumbotron", tag: "jumbotron", pos: [g.position.x, g.position.y, g.position.z], yaw: it.yaw, color: 0x23272c, size: [it.half[0] * 2, it.half[1] * 2, it.half[2] * 2], half: it.half.slice(), mass: 9000, owner: it.owner }; },
      restore() { g.position.copy(p0); g.quaternion.copy(q0); put(); },
    });
  });
}

/** Synchronous callers assemble exactly the same sections as the loading screen. */
export function buildRaceDayWorld(layout, windUniform, carPosUniform, crowdCheerUniform, track = null, venue = "APEX CIRCUIT", shared = null) {
  const parts = buildRaceDaySections(layout, windUniform, carPosUniform, crowdCheerUniform, track, venue, shared);
  let step;
  do step = parts.next(); while (!step.done);
  return step.value;
}

/** The race-day section occupies 76–83% of the scenery progress bar. */
export function* buildRaceDaySections(layout, windUniform, carPosUniform, crowdCheerUniform, track = null, venue = "APEX CIRCUIT", shared = null) {
  const root = new THREE.Group();
  root.name = "Race day world";

  const pitBoxUniform = { value: new THREE.Vector4(0, 0, 0, 0) };
  const pitCornerProgUniform = { value: new THREE.Vector4(0, 0, 0, 0) };
  const pitCompoundColorUniform = { value: new THREE.Color(0xe82420) };
  const pitCrewUniforms = {
    cornerProg: pitCornerProgUniform,
    compoundColor: pitCompoundColorUniform,
  };

  // uniforms every person here obeys: the grandstands' own when the caller shares them
  const react = shared?.crowdReaction || {}, zero = { value: 0 }, nowhere = { value: new THREE.Vector4(0, -9999, 0, 0.01) };
  const peopleUniforms = {
    pose: { value: poseTexture() }, wind: windUniform, car: carPosUniform, cheer: crowdCheerUniform,
    panic: react.uCrowdPanic || nowhere, panicAmt: react.uCrowdPanicAmt || zero, panic2: react.uCrowdPanic2 || nowhere, panicAmt2: react.uCrowdPanicAmt2 || zero,
    cars: shared?.uCrowdCars || null, clear: shared?.uCrowdClear || null, carVel: shared?.uCrowdCarVel || null,
    bind: shared?.bindCrowd || null, pars: shared?.crowdGLSL?.pars || LOCAL_CROWD_PARS,
    clearing: { value: new THREE.Vector2() }, wayA: { value: Array.from({ length: PATHS }, () => new THREE.Vector4()) }, wayB: { value: Array.from({ length: PATHS }, () => new THREE.Vector4()) },
  };
  const made = shared?.models && (yield { wait: shared.models() });
  if (made) takeVehicles(made.vehicles);
  const world = buildVenues(layout, windUniform, peopleUniforms, track, made?.templates);
  const { pedestrians, rvCamps, fanZone, movables, campPeople } = world;
  root.add(pedestrians, world.root);

  yield 0.79;
  const pitVisuals = buildPitLaneVisuals(layout, windUniform, pitBoxUniform, pitCrewUniforms, track);
  if (pitVisuals) root.add(pitVisuals);

  yield 0.81;
  const ops = buildRaceDayOps(layout, track, venue);
  if (ops) {
    root.add(ops);
    jumbotronMovables(layout, ops.userData.screens, movables);
  }

  // Batch static unnamed race-day sub-meshes by shared material (before atmosphere wiring!) to collapse
  // the individual pit-prop draw calls down to a few batched draws with 0% visual diff.
  const protectedMats = new Set();
  if (ops?.userData?.jumbotronBeaconMat) protectedMats.add(ops.userData.jumbotronBeaconMat);
  const exitBlue = pitVisuals?.userData.pitExitBlue;
  if (exitBlue) protectedMats.add(exitBlue); // initially dark, keep the live lens out of static batching
  if (pitVisuals?.userData?.releaseLights) {
    const rl = pitVisuals.userData.releaseLights;
    if (rl.redMat) protectedMats.add(rl.redMat);
    if (rl.amberMat) protectedMats.add(rl.amberMat);
    if (rl.greenMat) protectedMats.add(rl.greenMat);
  }
  const hasRealEmissive = (m) => Boolean(
    m?.emissive && (m.emissive.r > 1e-4 || m.emissive.g > 1e-4 || m.emissive.b > 1e-4) && (m.emissiveIntensity ?? 1) > 0,
  );
  const isPlainSolidStdMat = (m) => (
    m && !protectedMats.has(m) && m.isMeshStandardMaterial && !m.isMeshPhysicalMaterial
    && !m.transparent && !m.map && !m.normalMap && !m.roughnessMap && !m.metalnessMap
    && !m.emissiveMap && !m.alphaMap && !hasRealEmissive(m)
    && m.toneMapped !== false && !m.userData?.pitBoxDecal
    && !Object.prototype.hasOwnProperty.call(m, "onBeforeCompile")
  );
  const vcMatPool = new Map();
  const getSharedVcMat = (m) => {
    const r = m.roughness ?? 0.5;
    const met = m.metalness ?? 0.0;
    // Quantize plain non-textured props into 3 crisp PBR material classes (matte / satin / metal)
    // so the colored trackside props merge into ~3 vertex-color draws instead of 18+!
    const rB = met >= 0.55 ? 0.30 : (r >= 0.65 ? 0.80 : 0.44);
    const mB = met >= 0.55 ? 0.78 : (met >= 0.25 ? 0.30 : 0.05);
    const eB = met >= 0.55 ? 1.0 : 0.6;
    const key = `${rB}|${mB}|${eB}|${m.side ?? 0}`;
    let out = vcMatPool.get(key);
    if (!out) {
      out = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: rB,
        metalness: mB,
        envMapIntensity: eB,
        side: m.side ?? THREE.FrontSide,
        vertexColors: true,
      });
      vcMatPool.set(key, out);
    }
    return out;
  };
  const batchStaticRaceDayGroup = (targetGrp, forceSkipProbe = false) => {
    if (!targetGrp) return;
    splitByMaterial(targetGrp);
    targetGrp.updateMatrixWorld(true);
    const invRoot = new THREE.Matrix4().copy(targetGrp.matrixWorld).invert();
    const relMat = new THREE.Matrix4();
    const buckets = new Map();
    const SKIP_SUBTREES = new Set([
      "Pedestrians",
      "Pit lollipop arm",
      "Pit box 27 release lights",
      "Pit box 27 quick-lift jack",
      "Pit exit traffic lights",
    ]);
    const walk = (node) => {
      if (!node || !node.visible || node.userData?.dynamicTransform || SKIP_SUBTREES.has(node.name)) return;
      if (node.isInstancedMesh) {
        if (forceSkipProbe) node.userData.skipProbe = true;
        return;
      }
      if (node.isMesh) {
        if (forceSkipProbe) node.userData.skipProbe = true;
        if (
          !node.name &&
          !node.children.length &&
          node.geometry?.attributes?.position &&
          node.material &&
          !Array.isArray(node.material) &&
          !node.material.transparent &&
          !node.material.userData?.pitBoxDecal &&
          !protectedMats.has(node.material) &&
          !Object.prototype.hasOwnProperty.call(node.material, "onBeforeCompile")
        ) {
          relMat.multiplyMatrices(invRoot, node.matrixWorld);
          if (relMat.determinant() > 1e-8) {
            const plainSolid = isPlainSolidStdMat(node.material);
            const targetMat = plainSolid ? getSharedVcMat(node.material) : node.material;
            const cs = node.castShadow ? 1 : 0;
            const rs = node.receiveShadow ? 1 : 0;
            const ss = node.userData?.skipShadowCast ? 1 : 0;
            const sp = (forceSkipProbe || node.userData?.skipProbe) ? 1 : 0;
            // Lighting._applyShadowFlags() enables shadows on all !skipShadowCast meshes, so avoid
            // splitting identical shadow-casting vertex-color props on initial cs/rs flags (-6 draws/frame).
            const bKey = ss ? `${targetMat.uuid}|1|${rs}${sp}` : `${targetMat.uuid}|0|${sp}`;
            let b = buckets.get(bKey);
            if (!b) {
              b = { mat: targetMat, bakeColor: plainSolid, cs: Boolean(cs), rs: Boolean(rs), ss: Boolean(ss), sp: Boolean(sp), items: [] };
              buckets.set(bKey, b);
            } else {
              if (cs) b.cs = true;
              if (rs) b.rs = true;
            }
            b.items.push({ mesh: node, srcColor: node.material.color, matrix: relMat.clone() });
          }
        }
        return;
      }
      const kids = node.children ? node.children.slice() : [];
      for (let i = 0; i < kids.length; i++) walk(kids[i]);
    };
    walk(targetGrp);
    for (const b of buckets.values()) {
      if (b.items.length < 2) continue;
      const geos = [];
      for (let i = 0; i < b.items.length; i++) {
        const { mesh, srcColor, matrix } = b.items[i];
        const cloned = mesh.geometry.clone();
        cloned.applyMatrix4(matrix);
        if (b.bakeColor && srcColor) {
          const count = cloned.attributes.position.count;
          const cr = srcColor.r, cg = srcColor.g, cb = srcColor.b;
          const prevC = cloned.attributes.color;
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
          cloned.setAttribute("color", new THREE.BufferAttribute(cArr, 3));
        }
        geos.push(cloned);
        mesh.parent?.remove(mesh);
      }
      const merged = new THREE.Mesh(mergeSimpleGeos(geos), b.mat);
      merged.castShadow = b.cs;
      merged.receiveShadow = b.rs;
      if (b.ss) merged.userData.skipShadowCast = true;
      if (b.sp) merged.userData.skipProbe = true;
      merged.matrixAutoUpdate = false;
      merged.updateMatrix();
      targetGrp.add(merged);
    }
  };
  // Skip Cascade-0 shadow casting on tiny sub-texel pit micro-props (gantries, Jumbotrons & Pit Crew stay shadow casters;
  // venues set their own flags)
  const NO_SHADOW_SUBTREES = new Set([
    "Pit box 27 tire warmers",
    "Pit box 27 nitrogen cage",
    "Pit box 27 quick-lift jack",
    "Pit entry bollard",
    "Pit exit traffic lights",
    "Jumbotron SMD LED screen",
    "Jumbotron rear modular cabinets",
    "Jumbotron aviation beacons",
  ]);
  const tagNoShadow = (node, inherited = false) => {
    if (!node) return;
    const ns = inherited || NO_SHADOW_SUBTREES.has(node.name);
    if (ns && (node.isMesh || node.isInstancedMesh)) {
      node.castShadow = false;
      node.userData.skipShadowCast = true;
    }
    if (node.children) {
      for (let i = 0; i < node.children.length; i++) tagNoShadow(node.children[i], ns);
    }
  };
  tagNoShadow(root, false);
  // Batch per spatial zone so out-of-frustum pit & ops props cleanly frustum-cull!
  // Skip tiny ops props in 128px PaintProbe (Jumbotron screens already reflect via REFLECT_CAR_LAYER!).
  if (pitVisuals) batchStaticRaceDayGroup(pitVisuals, false);
  if (ops) batchStaticRaceDayGroup(ops, true);

  // Wire dual-cascade shadows, cloud shadows & directional aerial perspective across all opaque
  // race-day materials AND transparent pit-box tarmac decals (so Box #27 reacts to cloud shadows & rain!).
  const wiredAtmoMats = new Set();
  const wireOpaqueRaceDayMat = (m) => {
    if (!m || wiredAtmoMats.has(m) || m.userData?.hasAtmo || (m.transparent && !m.userData?.allowTransparentAtmo) || !m.isMeshStandardMaterial) return;
    wiredAtmoMats.add(m);
    m.userData.hasAtmo = true;
    const isPitDecal = Boolean(m.userData?.pitBoxDecal);
    const hasOwnKey = Object.prototype.hasOwnProperty.call(m, "customProgramCacheKey")
      && typeof m.customProgramCacheKey === "function";
    const prevKey = hasOwnKey ? m.customProgramCacheKey() : "";
    const prevCompile = m.onBeforeCompile;
    const raceDayAtmoOpts = {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      wetSurface: true,
      cloudStrength: 0.60,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    };
    const sharedRaceDayKey = atmoCacheKey(raceDayAtmoOpts);
    m.customProgramCacheKey = () => (prevKey ? `${prevKey}_atmo` : (isPitDecal ? "ApexRaceDayPitDecalAtmo2026_v1" : sharedRaceDayKey));
    m.onBeforeCompile = function (shader, renderer) {
      prevCompile?.call(this, shader, renderer);
      if (isPitDecal) {
        shader.uniforms.uPitDecalWet = WORLD_ATMO.uWetness;
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nuniform float uPitDecalWet;")
          .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
            float pitW = clamp(uPitDecalWet, 0.0, 1.0);
            diffuseColor.rgb *= mix(1.0, 0.64, pitW);`,
          )
          .replace(
            "#include <roughnessmap_fragment>",
            `#include <roughnessmap_fragment>
            roughnessFactor = mix(roughnessFactor, 0.16, clamp(uPitDecalWet, 0.0, 1.0));`,
          );
      }
      applyWorldAtmosphere?.(shader, {
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        wetSurface: true,
        cloudStrength: 0.60,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      });
    };
  };
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    if (Array.isArray(obj.material)) {
      for (let i = 0; i < obj.material.length; i++) wireOpaqueRaceDayMat(obj.material[i]);
    } else {
      wireOpaqueRaceDayMat(obj.material);
    }
  });

  const lollipopArm = pitVisuals?.userData?.lollipopArm || null;
  const releaseLights = pitVisuals?.userData?.releaseLights || null;
  let lollipopTargetRot = -0.45;
  let lollipopInitialized = false;
  let lastPitChoreoTime = null;

  const PIT_COMPOUND_COLORS = {
    S: 0xe82420, SOFT: 0xe82420,
    M: 0xf2c41a, MEDIUM: 0xf2c41a,
    H: 0xeef2f6, HARD: 0xeef2f6,
    I: 0x22c868, INTER: 0x22c868,
    W: 0x1e90ff, WET: 0x1e90ff,
  };

  const applyCornerProg = (prog, cornerProg4 = null) => {
    if (cornerProg4) {
      const c0 = typeof cornerProg4.x === "number" ? cornerProg4.x : cornerProg4[0];
      const c1 = typeof cornerProg4.y === "number" ? cornerProg4.y : cornerProg4[1];
      const c2 = typeof cornerProg4.z === "number" ? cornerProg4.z : cornerProg4[2];
      const c3 = typeof cornerProg4.w === "number" ? cornerProg4.w : cornerProg4[3];
      pitCornerProgUniform.value.set(
        Number.isFinite(c0) ? THREE.MathUtils.clamp(c0, 0, 1) : prog,
        Number.isFinite(c1) ? THREE.MathUtils.clamp(c1, 0, 1) : prog,
        Number.isFinite(c2) ? THREE.MathUtils.clamp(c2, 0, 1) : prog,
        Number.isFinite(c3) ? THREE.MathUtils.clamp(c3, 0, 1) : prog,
      );
      return;
    }
    if (prog <= 0.0001) {
      pitCornerProgUniform.value.set(0, 0, 0, 0);
    } else if (prog >= 0.9999) {
      pitCornerProgUniform.value.set(1, 1, 1, 1);
    } else {
      // Natural human corner stagger (FL leads slightly, FR/RL/RR trail by 0.015..0.04)
      pitCornerProgUniform.value.set(
        THREE.MathUtils.clamp(prog, 0, 1),
        THREE.MathUtils.clamp((prog - 0.024) / 0.976, 0, 1),
        THREE.MathUtils.clamp((prog - 0.014) / 0.986, 0, 1),
        THREE.MathUtils.clamp((prog - 0.038) / 0.962, 0, 1),
      );
    }
  };

  const applyCompoundColor = (compoundHex) => {
    if (compoundHex == null) return;
    if (typeof compoundHex === "number" && Number.isFinite(compoundHex)) {
      pitCompoundColorUniform.value.setHex(compoundHex);
    } else if (typeof compoundHex === "string") {
      const key = compoundHex.trim().toUpperCase();
      if (key in PIT_COMPOUND_COLORS) {
        pitCompoundColorUniform.value.setHex(PIT_COMPOUND_COLORS[key]);
      } else {
        pitCompoundColorUniform.value.set(compoundHex);
      }
    } else if (compoundHex.isColor) {
      pitCompoundColorUniform.value.copy(compoundHex);
    }
  };

  /** Zero-alloc live pit-crew choreography & compound sidewall update (0 material.needsUpdate). */
  const updatePitCrewState = (serviceProg = undefined, cornerProg4 = null, compoundHex = null) => {
    if (typeof serviceProg === "number" && Number.isFinite(serviceProg)) {
      const prog = THREE.MathUtils.clamp(serviceProg, 0, 1);
      pitBoxUniform.value.w = prog;
      applyCornerProg(prog, cornerProg4);
      if (pitBoxUniform.value.y > 0.5 && pitBoxUniform.value.z < 0.5) {
        lollipopTargetRot = prog >= 0.86 ? -1.18 : 0.08;
      }
    } else if (cornerProg4) {
      applyCornerProg(pitBoxUniform.value.w, cornerProg4);
    }
    applyCompoundColor(compoundHex);
  };

  let pitStops = null;

  /** Zero-alloc helper resolving Box #27 wheel-gun world position & outward N2 exhaust direction for corners 0..3 (FL,FR,RL,RR). */
  const getPitCornerWorldPos = (cornerIdx, outPos = null, outDir = null) => {
    if (pitStops?.nozzle(cornerIdx, outPos, outDir)) return true;
    const bpWorld = pitVisuals?.userData?.boxWorldPos;
    if (!bpWorld) return false;
    const yaw = pitVisuals.userData.boxYaw || 0;
    const cs = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const c = (cornerIdx | 0) & 3;
    const isLeft = (c === 0 || c === 2);
    const isFront = (c === 0 || c === 1);
    const lx = isLeft ? 0.98 : -0.98;
    const ly = 0.42;
    const lz = isFront ? 1.30 : -1.30;
    if (outPos) {
      const wx = bpWorld[0] + lx * cs + lz * sn;
      const wy = bpWorld[1] + ly;
      const wz = bpWorld[2] - lx * sn + lz * cs;
      if (typeof outPos.set === "function") outPos.set(wx, wy, wz);
      else { outPos[0] = wx; outPos[1] = wy; outPos[2] = wz; }
    }
    if (outDir) {
      const ox = isLeft ? 1 : -1;
      const dx = ox * cs;
      const dz = -ox * sn;
      if (typeof outDir.set === "function") outDir.set(dx, 0.28, dz).normalize();
      else {
        const inv = 1 / Math.hypot(dx, 0.28, dz);
        outDir[0] = dx * inv; outDir[1] = 0.28 * inv; outDir[2] = dz * inv;
      }
    }
    return true;
  };

  const setPitBoxState = (active, servicing = false, released = false, serviceProgress = undefined, cornerProg4 = null, compoundHex = null, job = null) => {
    const prog = (typeof serviceProgress === "number" && Number.isFinite(serviceProgress))
      ? THREE.MathUtils.clamp(serviceProgress, 0, 1)
      : (released ? 1.0 : (servicing ? 0.5 : 0.0));
    pitBoxUniform.value.set(active ? 1 : 0, servicing ? 1 : 0, released ? 1 : 0, prog);
    applyCornerProg(prog, cornerProg4);
    applyCompoundColor(compoundHex);
    pitStops?.state(active, servicing, released, prog, cornerProg4, compoundHex, job);

    // Smooth target pose for lollipop arm: down at 0.08 rad during service (0..0.86), raised -1.18 rad on 0.86..1.00 / release ("GO!")
    lollipopTargetRot = (released || (servicing && prog >= 0.86)) ? -1.18 : (servicing ? 0.08 : (active ? 0.0 : -0.45));
    if (lollipopArm && !lollipopInitialized) {
      lollipopArm.rotation.x = lollipopTargetRot;
      lollipopInitialized = true;
    }

    // Mutually-exclusive Overhead 3-lamp Pit Release Traffic Light Box:
    //   ONLY RED during servicing (uPitBox.y > 0.5 && uPitBox.z < 0.5)
    //   OR ONLY GREEN on release (uPitBox.z > 0.5) — NEVER green and red lit simultaneously!
    if (releaseLights) {
      const { redMat, amberMat, greenMat } = releaseLights;
      if (released) {
        redMat.emissiveIntensity = 0.0;
        amberMat.emissiveIntensity = 0.0;
        greenMat.emissiveIntensity = 5.2;
      } else if (servicing) {
        redMat.emissiveIntensity = 4.6;
        amberMat.emissiveIntensity = 0.0;
        greenMat.emissiveIntensity = 0.0;
      } else if (active) {
        redMat.emissiveIntensity = 1.15;
        amberMat.emissiveIntensity = 0.0;
        greenMat.emissiveIntensity = 0.0;
      } else {
        redMat.emissiveIntensity = 0.0;
        amberMat.emissiveIntensity = 0.0;
        greenMat.emissiveIntensity = 0.0;
      }
    }
  };
  const updatePitChoreography = (timeSec = 0, breakageRate = 1) => {
    const t = Number.isFinite(timeSec) ? timeSec : 0;
    world.update(t, breakageRate);
    if (pitStops) {
      pitStops.update(t);
      if (firstCrew.shown === pitStops.ready) { // the first crew stays until the second one is there
        firstCrew.shown = !pitStops.ready;
        for (const o of firstCrew.parts) o.visible = firstCrew.shown;
      }
    }
    if (lastPitChoreoTime === null) {
      lastPitChoreoTime = t;
      return;
    }
    const rawDt = t - lastPitChoreoTime;
    lastPitChoreoTime = t;
    if (!lollipopArm) return;
    if (rawDt < -0.25 || rawDt > 2.0) {
      lollipopArm.rotation.x = lollipopTargetRot;
      return;
    }
    if (rawDt <= 0) return;
    const dt = Math.min(0.1, rawDt);
    const alpha = 1 - Math.exp(-11.5 * dt);
    lollipopArm.rotation.x += (lollipopTargetRot - lollipopArm.rotation.x) * alpha;
  };
  const firstCrew = { shown: true, parts: [] }, boxOf = pitVisuals?.userData?.boxGroup;
  if (boxOf && typeof document !== "undefined") {
    const V = pitVisuals.userData, at = V.boxWorldPos;
    boxOf.traverse((o) => { if (/^Pit crew |^Pit lollipop holder|quick-lift jack$|air hoses mesh$/.test(o.name)) firstCrew.parts.push(o); });
    pitStops = new PitStops({
      THREE, buildWheel, applyWorldAtmosphere, night: WORLD_ATMO.uNightDarken, sideX: V.garageSideX, boxes: layout?.pitLane?.boxes ?? [],
      frame: { x: at[0], y: at[1], z: at[2], yaw: V.boxYaw }, reels: V.hoseReels?.length === 4 ? V.hoseReels : null,
    });
    root.add(pitStops.group);
    root.userData.pitStops = pitStops;
  }
  setPitBoxState(false, false, false, 0);

  // Expose updatePitCrewState & helpers cleanly on root.userData, pitVisuals.userData, boxGroup.userData, AND return value!
  root.userData.updatePitCrewState = updatePitCrewState;
  root.userData.setPitBoxState = setPitBoxState;
  root.userData.getPitCornerWorldPos = getPitCornerWorldPos;
  root.userData.movables = movables;
  root.userData.campPeople = campPeople;
  root.userData.pitCrewUniforms = {
    uPitBox: pitBoxUniform,
    uPitCornerProg: pitCornerProgUniform,
    uPitCompoundColor: pitCompoundColorUniform,
  };
  if (pitVisuals) {
    pitVisuals.userData.updatePitCrewState = updatePitCrewState;
    pitVisuals.userData.getPitCornerWorldPos = getPitCornerWorldPos;
    if (pitVisuals.userData.boxGroup) {
      pitVisuals.userData.boxGroup.userData.updatePitCrewState = updatePitCrewState;
      pitVisuals.userData.boxGroup.userData.getPitCornerWorldPos = getPitCornerWorldPos;
    }
  }

  /** 'low' | 'medium' | 'high': how near a camp or a person must be to be drawn in full. Nothing that can be hit goes away. */
  const setDetail = (level) => {
    reach = level === "low" ? 0.5 : level === "medium" ? 0.75 : 1;
    root.traverse((o) => { if (o.isLOD && o.userData.nearDist) o.levels[1].distance = o.userData.nearDist * reach; });
  };

  return {
    setDetail,
    group: root,
    userData: root.userData,
    pedestrians,
    pitVisuals,
    rvCamps,
    fanZone,
    ops,
    movables,
    campPeople,
    wreck: world.wreck,
    venues: world.venues,
    // The incident director checks both static footprints and walking lanes.
    crowds: world.crowds,
    solids: world.solids,
    concessions: world.concessions,
    /** Fetch the detailed camp models and swap them in, place by place. Resolves with { left } or rejects and changes nothing. Starts by itself with the first picture. */
    refineCamps: world.refine,
    coachLooks: world.looks,
    loose: world.loose,
    restoreLoose: world.restoreLoose,
    setPitBoxState,
    updatePitCrewState,
    getPitCornerWorldPos,
    updatePitChoreography,
    tellPits: (state) => pitStops?.tell(state),
    setPitExitWarning(approaching, seconds) {
      // Pulse only the blue pair, independently of the green lane-open
      // signal and the red/amber/green lamps at the service box.
      if (exitBlue) exitBlue.emissiveIntensity = approaching ? 1.35 + 1.05 * Math.cos(seconds * 3 * Math.PI) : 0;
    },
    updateJumbotrons: ops?.userData?.updateJumbotrons || null,
    jumbotronBeaconMat: ops?.userData?.jumbotronBeaconMat || null,
  };
}
