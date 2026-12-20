// Authentic Race-Day Trackside World Builder:
//   1. GPU-animated articulated walking spectators (climbing grandstand stairs + strolling concourses/plazas/RV camps)
//   2. Driveable iRacing-style Pit Lane visuals (asphalt ribbon, 80 km/h speed gantries, Box #27 + animated pit crew)
//   3. RV & Hillside Campgrounds (Class-A motorhomes, trailers, awnings, rooftop decks, flags, string lights, BBQ smoke)
//   4. Fan Zone Concession Plaza (APEX GRILL, PIT STOP CAFE, COLD DRINKS, TRACK MERCH, food truck, tents, restrooms, TV truck)
//   5. Trackside Ops (Giant LED Jumbotrons + FIA Medical / Safety Car & Ambulance bay)
// Zero PointLights, zero runtime material.needsUpdate, exact finite InstancedMesh boundingSpheres.

import * as THREE from "../vendor/three.module.js";
import { applyWorldAtmosphere, WORLD_ATMO } from "./lighting.js";
import { createJumbotronKit } from "./info-boards.js";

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

function tagWalkGeo(geo, partId, weightFn, kneeFn, pivot) {
  const pos = geo.attributes.position;
  const n = pos.count;
  const part = new Float32Array(n * 4);
  const piv = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    part[i * 4 + 0] = partId;
    part[i * 4 + 1] = weightFn ? weightFn(x, y, z) : 1.0;
    part[i * 4 + 2] = kneeFn ? kneeFn(x, y, z) : 0.0;
    part[i * 4 + 3] = Math.max(0, Math.min(1, y / 1.72));
    piv[i * 3 + 0] = pivot[0];
    piv[i * 3 + 1] = pivot[1];
    piv[i * 3 + 2] = pivot[2];
  }
  geo.setAttribute("aWalkPart", new THREE.BufferAttribute(part, 4));
  geo.setAttribute("aWalkPivot", new THREE.BufferAttribute(piv, 3));
  return geo;
}

function colorizeGeo(geo, hex) {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3 + 0] = c.r;
    arr[i * 3 + 1] = c.g;
    arr[i * 3 + 2] = c.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  return geo;
}

// =============================================================================
// 1. GPU-ANIMATED ARTICULATED WALKING SPECTATORS (Stairs, Concourses, Plazas, RV Camps)
// =============================================================================

function applyPedestrianWalkShader(mat, windUniform, carPosUniform, crowdCheerUniform, cacheKey) {
  mat.userData.hasAtmo = true;
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windUniform;
    shader.uniforms.uCarPos = carPosUniform;
    shader.uniforms.uCrowdCheer = crowdCheerUniform;

    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
varying vec3 vAtmoWorldPos;
uniform float uWindTime;
uniform vec3 uCarPos;
uniform float uCrowdCheer;
attribute vec4 aWalkPart;
attribute vec3 aWalkPivot;
attribute vec4 aWalkHalf;
attribute vec4 aWalkMeta;

vec3 apexPedRotX(vec3 v, float a) {
  float c = cos(a), s = sin(a);
  return vec3(v.x, v.y * c - v.z * s, v.y * s + v.z * c);
}
vec3 apexPedRotY(vec3 v, float a) {
  float c = cos(a), s = sin(a);
  return vec3(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}
vec3 apexPedRotZ(vec3 v, float a) {
  float c = cos(a), s = sin(a);
  return vec3(v.x * c - v.y * s, v.x * s + v.y * c, v.z);
}

void apexEvalPedestrian(in vec3 inPos, in vec3 inNrm, in mat4 instMat, out vec3 outPos, out vec3 outNrm) {
  vec3 pos = inPos;
  vec3 nrm = inNrm;

  vec3 halfVec = aWalkHalf.xyz;
  float speed = max(0.35, aWalkHalf.w);
  float seed = aWalkMeta.x;
  float isStair = aWalkMeta.y;
  float phase0 = aWalkMeta.z;
  float scale = aWalkMeta.w;

  float pathLen = max(1.2, length(halfVec) * 2.0);
  float dwell = 0.14;
  float travelTime = pathLen / speed;
  float halfPeriod = travelTime / max(0.25, 1.0 - dwell * 2.0);
  float cycle = fract((uWindTime / max(2.0, halfPeriod * 2.0)) + phase0);

  // Smooth ping-pong walk along [-halfVec, +halfVec] with natural stop/dwell at each end!
  float dirSign = cycle < 0.5 ? 1.0 : -1.0;
  float halfCyc = cycle < 0.5 ? (cycle * 2.0) : ((cycle - 0.5) * 2.0);
  float moveU = smoothstep(dwell, 1.0 - dwell, halfCyc);
  float signedU = dirSign > 0.0 ? (moveU * 2.0 - 1.0) : (1.0 - moveU * 2.0);
  float isMoving = smoothstep(dwell * 0.7, dwell + 0.05, halfCyc) * (1.0 - smoothstep(1.0 - dwell - 0.05, 1.0 - dwell * 0.7, halfCyc));

  // Stair-step quantization blend when ascending/descending grandstand aisles
  float stepRise = 0.0;
  if (isStair > 0.5) {
    float steps = max(4.0, abs(halfVec.y) * 2.0 / 0.49);
    float rawProg = (signedU + 1.0) * 0.5;
    float sProg = (floor(rawProg * steps) + smoothstep(0.18, 0.82, fract(rawProg * steps))) / steps;
    stepRise = (sProg - rawProg) * (halfVec.y * 2.0);
  }

  vec3 worldMid = (modelMatrix * instMat * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec3 curOffset = halfVec * signedU + vec3(0.0, stepRise, 0.0);
  vec3 curWorld = worldMid + curOffset;

  // Check proximity to live car — fans pause/turn their heads to watch passing cars!
  vec2 toCar = uCarPos.xz - curWorld.xz;
  float carDist = length(toCar);
  float carNear = 1.0 - smoothstep(10.0, 42.0, carDist);

  // Gait cycle driven by distance walked
  float strideFreq = speed * (isStair > 0.5 ? 4.4 : 5.4);
  float gaitPh = uWindTime * strideFreq + seed * 37.7;
  float strideSin = sin(gaitPh);
  float strideCos = cos(gaitPh);
  float walkAmp = isMoving * (1.0 - carNear * 0.35 * (1.0 - isStair));

  float partId = aWalkPart.x;
  float limbW = aWalkPart.y;
  float lowerW = aWalkPart.z;

  // Leg swing (hips & knee lift for realistic stairs + natural stride!)
  if (partId > 0.5 && partId < 2.5) {
    float legSgn = partId < 1.5 ? 1.0 : -1.0;
    float hipPitch = strideSin * legSgn * (isStair > 0.5 ? 0.58 : 0.46) * walkAmp;
    float kneeLift = max(0.0, strideCos * legSgn) * (isStair > 0.5 ? 0.52 : 0.24) * walkAmp * lowerW;
    vec3 rel = pos - aWalkPivot;
    rel = apexPedRotX(rel, hipPitch * limbW - kneeLift);
    pos = aWalkPivot + rel;
    nrm = apexPedRotX(nrm, hipPitch * limbW - kneeLift);
  }
  // Opposite-phase arm swing + celebratory fist raise when race car screams past or crowd cheers!
  else if (partId > 2.5 && partId < 4.5) {
    float armSgn = partId < 3.5 ? 1.0 : -1.0;
    float armPitch = -strideSin * armSgn * 0.38 * walkAmp;
    float cheerArm = (partId > 3.5 ? 1.0 : 0.45) * clamp(uCrowdCheer * 0.85 + carNear * 0.45 * (1.0 - isMoving), 0.0, 1.0);
    float raisePitch = -cheerArm * (1.65 + 0.28 * sin(uWindTime * (4.5 + seed * 2.0) + seed * 15.0));
    float raiseRoll = armSgn * cheerArm * 0.22;
    vec3 rel = pos - aWalkPivot;
    rel = apexPedRotX(rel, (armPitch + raisePitch) * limbW);
    rel = apexPedRotZ(rel, raiseRoll * limbW);
    pos = aWalkPivot + rel;
    nrm = apexPedRotX(nrm, (armPitch + raisePitch) * limbW);
    nrm = apexPedRotZ(nrm, raiseRoll * limbW);
  }
  // Head gaze turn toward live car when near (or gentle look-around while strolling)
  else if (partId > 4.5) {
    float headLook = sin(uWindTime * (0.9 + seed * 0.5) + seed * 21.0) * 0.18;
    vec3 rel = pos - aWalkPivot;
    rel = apexPedRotY(rel, headLook * limbW);
    pos = aWalkPivot + rel;
    nrm = apexPedRotY(nrm, headLook * limbW);
  }

  // Forward torso lean when climbing stairs + subtle vertical walking cadence bob
  float climbing = (isStair > 0.5 && (halfVec.y * dirSign) > 0.05) ? 1.0 : 0.0;
  float torsoLean = (climbing * 0.14 + walkAmp * 0.04) * smoothstep(0.75, 1.35, inPos.y);
  if (torsoLean > 0.001) {
    vec3 wRel = pos - vec3(0.0, 0.88, 0.0);
    wRel = apexPedRotX(wRel, torsoLean);
    pos = vec3(0.0, 0.88, 0.0) + wRel;
    nrm = apexPedRotX(nrm, torsoLean);
  }
  float bob = abs(strideCos) * (isStair > 0.5 ? 0.045 : 0.032) * walkAmp;
  pos.y += bob;
  pos *= scale;

  // Orient pedestrian along travel direction (or turn toward car when pausing at ends!)
  vec2 walkDirXZ = normalize(halfVec.xz * dirSign + vec2(1e-5, 0.0));
  vec2 carDirXZ = normalize(toCar + vec2(1e-5, 0.0));
  float turnToCar = (1.0 - isMoving) * (0.55 + 0.45 * carNear);
  vec2 faceDir = normalize(mix(walkDirXZ, carDirXZ, turnToCar) + vec2(1e-5, 0.0));
  float yaw = atan(faceDir.x, faceDir.y);

  pos = apexPedRotY(pos, yaw) + curOffset;
  nrm = apexPedRotY(nrm, yaw);

  outPos = pos;
  outNrm = normalize(nrm + vec3(0.0, 1e-5, 0.0));
}
`)
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
vec3 apexPedPos = position;
#ifdef USE_INSTANCING
  apexEvalPedestrian(position, objectNormal, instanceMatrix, apexPedPos, objectNormal);
#endif`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
#ifdef USE_INSTANCING
  transformed = apexPedPos;
  vAtmoWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vAtmoWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif`);
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      cloudStrength: 0.62,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
  };
  return mat;
}

function buildPedestrianTemplates() {
  // Batch 1: Shirts / jackets + sleeves + optional small backpack (tinted per-instance by team/casual color!)
  const shirtParts = [];
  const torso = new THREE.CylinderGeometry(0.185, 0.155, 0.54, 10, 2);
  torso.scale(1.12, 1.0, 0.72);
  torso.translate(0, 1.15, 0);
  shirtParts.push(tagWalkGeo(colorizeGeo(torso, 0xffffff), 0, () => 1, () => 0, [0, 0.88, 0]));

  const shoulders = new THREE.SphereGeometry(0.19, 10, 6);
  shoulders.scale(1.22, 0.50, 0.70);
  shoulders.translate(0, 1.38, 0);
  shirtParts.push(tagWalkGeo(colorizeGeo(shoulders, 0xf6f6f6), 0, () => 1, () => 0, [0, 0.88, 0]));

  for (const [sIdx, sx] of [[3, -0.235], [4, 0.235]]) {
    const sleeve = new THREE.CylinderGeometry(0.056, 0.048, 0.28, 7, 1);
    sleeve.translate(sx, 1.26, 0);
    shirtParts.push(tagWalkGeo(colorizeGeo(sleeve, 0xf2f2f2), sIdx, (_x, y) => Math.max(0.15, (1.41 - y) / 0.54), () => 0, [sx, 1.39, 0]));
  }
  const shirtGeo = mergeSimpleGeos(shirtParts);

  // Batch 2: Trousers / shorts + sneakers (tinted per-instance by denim/charcoal/khaki!)
  const pantsParts = [];
  const pelvis = new THREE.CylinderGeometry(0.16, 0.15, 0.18, 9, 1);
  pelvis.scale(1.10, 1.0, 0.74);
  pelvis.translate(0, 0.86, 0);
  pantsParts.push(tagWalkGeo(colorizeGeo(pelvis, 0xffffff), 0, () => 1, () => 0, [0, 0.88, 0]));

  for (const [lIdx, lx] of [[1, -0.095], [2, 0.095]]) {
    const leg = new THREE.CylinderGeometry(0.072, 0.052, 0.76, 8, 3);
    leg.translate(lx, 0.46, 0);
    pantsParts.push(tagWalkGeo(
      colorizeGeo(leg, 0xf4f4f4),
      lIdx,
      (_x, y) => Math.max(0.08, Math.min(1, (0.86 - y) / 0.78)),
      (_x, y) => (y < 0.48 ? Math.min(1, (0.48 - y) / 0.40) : 0),
      [lx, 0.86, 0],
    ));
    const shoe = new THREE.BoxGeometry(0.095, 0.085, 0.21);
    shoe.translate(lx, 0.044, 0.045);
    pantsParts.push(tagWalkGeo(colorizeGeo(shoe, 0x2c3036), lIdx, () => 1.0, () => 0.9, [lx, 0.86, 0]));
  }
  const pantsGeo = mergeSimpleGeos(pantsParts);

  // Batch 3: Head, neck, forearms & hands (tinted per-instance by natural skin tones!)
  const skinParts = [];
  const neck = new THREE.CylinderGeometry(0.048, 0.056, 0.10, 7, 1);
  neck.translate(0, 1.46, 0);
  skinParts.push(tagWalkGeo(colorizeGeo(neck, 0xf2e4dc), 5, () => 0.5, () => 0, [0, 1.47, 0]));

  const head = new THREE.SphereGeometry(0.115, 10, 8);
  head.scale(0.92, 1.12, 0.98);
  head.translate(0, 1.60, 0.01);
  skinParts.push(tagWalkGeo(colorizeGeo(head, 0xffffff), 5, () => 1.0, () => 0, [0, 1.47, 0]));

  for (const [sIdx, sx] of [[3, -0.235], [4, 0.235]]) {
    const forearm = new THREE.CylinderGeometry(0.044, 0.036, 0.28, 7, 1);
    forearm.translate(sx, 0.99, 0.02);
    skinParts.push(tagWalkGeo(colorizeGeo(forearm, 0xfaf2ee), sIdx, (_x, y) => Math.max(0.5, Math.min(1, (1.41 - y) / 0.55)), () => 0.6, [sx, 1.39, 0]));
  }
  const skinGeo = mergeSimpleGeos(skinParts);

  // Batch 4: Caps / Hair crowns (tinted per-instance by hair & team-cap palette!)
  const capParts = [];
  const crown = new THREE.SphereGeometry(0.122, 9, 6, 0, Math.PI * 2, 0, Math.PI * 0.58);
  crown.scale(0.94, 1.06, 1.02);
  crown.translate(0, 1.615, 0.005);
  capParts.push(tagWalkGeo(colorizeGeo(crown, 0xffffff), 5, () => 1.0, () => 0, [0, 1.47, 0]));

  const brim = new THREE.BoxGeometry(0.145, 0.018, 0.11);
  brim.translate(0, 1.635, 0.125);
  capParts.push(tagWalkGeo(colorizeGeo(brim, 0xe8e8e8), 5, () => 1.0, () => 0, [0, 1.47, 0]));
  const capGeo = mergeSimpleGeos(capParts);

  return { shirtGeo, pantsGeo, skinGeo, capGeo };
}

function buildWalkingSpectators(layout, windUniform, carPosUniform, crowdCheerUniform) {
  const rand = makePrng((layout.baseSeed ^ 0x77b1a923) >>> 0);
  const routes = [];
  const sampleH = layout.sampleGroundHeight;

  const pushRoute = (p0, p1, isStair, speedMin = 1.0, speedSpan = 0.42) => {
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    if (Math.hypot(dx, dy, dz) < 1.8) return;
    if (!Number.isFinite(p0[0]) || !Number.isFinite(p0[1]) || !Number.isFinite(p1[1])) return;
    routes.push({
      p0: [p0[0], p0[1], p0[2]],
      p1: [p1[0], p1[1], p1[2]],
      isStair: isStair ? 1 : 0,
      speed: speedMin + rand() * speedSpan,
      phase: rand(),
      seed: rand(),
      scale: 0.92 + rand() * 0.16,
    });
  };

  // A. Grandstand stair-aisle walkers (walking IN & OUT of stands along every stair aisle!)
  //    + front/rear grandstand concourse strollers!
  const STEP_H = 0.49, STEP_D = 1.06;
  for (const sd of layout.standDefs || []) {
    const { base, th, sh, out, L, tiers, isMain } = sd;
    const fx = sh[0] * out, fz = sh[2] * out;
    const fLen = Math.hypot(fx, fz) || 1;
    const fwdOut = [fx / fLen, 0, fz / fLen];
    const rx = fwdOut[2], rz = -fwdOut[0];
    const rLen = Math.hypot(rx, rz) || 1;
    const rightAlong = [rx / rLen, 0, rz / rLen];

    const toWorld = (lx, ly, lz) => [
      base[0] + rightAlong[0] * lx + fwdOut[0] * lz,
      base[1] + ly,
      base[2] + rightAlong[2] * lx + fwdOut[2] * lz,
    ];

    const columns = Math.max(8, Math.floor((L - 1.4) / 0.635));
    const depth = tiers * STEP_D;
    for (let j = 5; j < columns; j += 18) {
      const stairX = (j + 0.5 + 0.5 - columns / 2) * 0.635;
      // 3-4 staggered fans actively walking up & down each grandstand stairway!
      const walkersPerStair = isMain ? 4 : 3;
      for (let w = 0; w < walkersPerStair; w++) {
        const laneOff = (w % 2 === 0 ? -0.24 : 0.24) + (rand() - 0.5) * 0.08;
        const topTier = Math.max(2, tiers - (w % 2 === 0 ? 0.5 : 1.5));
        const pBot = toWorld(stairX + laneOff, STEP_H * 0.9, 0.28);
        const pTop = toWorld(stairX + laneOff, topTier * STEP_H + 0.05, (topTier - 0.5) * STEP_D);
        pushRoute(pBot, pTop, true, 0.85, 0.38);
      }
    }

    // Rear & side grandstand access concourse (fans walking between Fan Zone & stand entrances — safely behind stand wall!)
    const rearCount = isMain ? 30 : 10;
    for (let w = 0; w < rearCount; w++) {
      const zOff = depth + 1.8 + rand() * 3.8;
      const x0 = -L * 0.52 + rand() * L * 0.65;
      const x1 = Math.min(L * 0.56, x0 + 6.0 + rand() * 14.0);
      const aX = base[0] + rightAlong[0] * x0 + fwdOut[0] * zOff;
      const aZ = base[2] + rightAlong[2] * x0 + fwdOut[2] * zOff;
      const bX = base[0] + rightAlong[0] * x1 + fwdOut[0] * zOff;
      const bZ = base[2] + rightAlong[2] * x1 + fwdOut[2] * zOff;
      pushRoute([aX, sampleH(aX, aZ), aZ], [bX, sampleH(bX, bZ), bZ], false, 1.05, 0.45);
    }
  }

  // B. Fan Zone Concession & Merch Plaza walkers (strolling between APEX GRILL, COLD DRINKS, TRACK MERCH & picnic tables!)
  for (const fz of layout.raceDaySites?.fanZones || []) {
    const { pos, right, fwdOut } = fz;
    const count = fz.kind === "primary" ? 32 : 18;
    for (let w = 0; w < count; w++) {
      const x0 = (rand() - 0.5) * 18.0;
      const z0 = -3.8 + rand() * 5.2;
      const x1 = (rand() - 0.5) * 18.0;
      const z1 = -3.8 + rand() * 5.2;
      const aX = pos[0] + right[0] * x0 + fwdOut[0] * z0;
      const aZ = pos[2] + right[2] * x0 + fwdOut[2] * z0;
      const bX = pos[0] + right[0] * x1 + fwdOut[0] * z1;
      const bZ = pos[2] + right[2] * x1 + fwdOut[2] * z1;
      pushRoute([aX, sampleH(aX, aZ), aZ], [bX, sampleH(bX, bZ), bZ], false, 0.92, 0.46);
    }
  }

  // C. RV Campground spectators strolling between motorhomes, BBQ grills & trackside viewing edge!
  for (const camp of layout.raceDaySites?.rvCamps || []) {
    const { pos, right, toTrack } = camp;
    for (let w = 0; w < 14; w++) {
      const x0 = (rand() - 0.5) * 22.0;
      const z0 = 2.5 + rand() * 5.5;
      const x1 = x0 + (rand() - 0.5) * 11.0;
      const z1 = 2.0 + rand() * 6.0;
      const aX = pos[0] + right[0] * x0 + toTrack[0] * z0;
      const aZ = pos[2] + right[2] * x0 + toTrack[2] * z0;
      const bX = pos[0] + right[0] * x1 + toTrack[0] * z1;
      const bZ = pos[2] + right[2] * x1 + toTrack[2] * z1;
      pushRoute([aX, sampleH(aX, aZ), aZ], [bX, sampleH(bX, bZ), bZ], false, 0.85, 0.40);
    }
  }

  const group = new THREE.Group();
  group.name = "Pedestrians";
  if (!routes.length) return group;

  const { shirtGeo, pantsGeo, skinGeo, capGeo } = buildPedestrianTemplates();
  const count = routes.length;
  const walkHalfArr = new Float32Array(count * 4);
  const walkMetaArr = new Float32Array(count * 4);

  const SHIRT_PAL = [
    0x8e2420, 0x223a5c, 0xd8dce0, 0x262b34, 0x9c7228, 0x2d543c,
    0x8a4424, 0x2e586c, 0x484d58, 0xb8bec6, 0x3b4e3e, 0x6e2030,
  ];
  const PANTS_PAL = [0x263242, 0x1e2228, 0x42474f, 0x5c5244, 0x2b384c, 0x302e2c];
  const SKIN_PAL = [0xebc4ac, 0xdcaa8a, 0xc88d68, 0xa26948, 0x764830, 0xd49c78];
  const CAP_PAL = [0x22201e, 0x463426, 0x866844, 0x8a2220, 0x203858, 0xdedcd6, 0x262a32, 0x4a525c];

  const dummy = new THREE.Object3D();
  const col = new THREE.Color();

  const makePedBatch = (name, geo, mat, colorPal, padR, castShadow = true) => {
    const g = geo.clone();
    g.setAttribute("aWalkHalf", new THREE.InstancedBufferAttribute(walkHalfArr, 4));
    g.setAttribute("aWalkMeta", new THREE.InstancedBufferAttribute(walkMetaArr, 4));
    const mesh = new THREE.InstancedMesh(g, mat, count);
    mesh.name = name;
    mesh.castShadow = castShadow;
    if (!castShadow) mesh.userData.skipShadowCast = true;
    mesh.userData.skipProbe = true;
    mesh.receiveShadow = true;
    for (let i = 0; i < count; i++) {
      const r = routes[i];
      dummy.position.set(
        (r.p0[0] + r.p1[0]) * 0.5,
        (r.p0[1] + r.p1[1]) * 0.5,
        (r.p0[2] + r.p1[2]) * 0.5,
      );
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      col.setHex(colorPal[Math.floor((r.seed * 997 + i * 13) % colorPal.length)]);
      mesh.setColorAt(i, col);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    return finalizeInstanced(mesh, padR);
  };

  let maxHalfSpan = 4.0;
  for (let i = 0; i < count; i++) {
    const r = routes[i];
    const hx = (r.p1[0] - r.p0[0]) * 0.5;
    const hy = (r.p1[1] - r.p0[1]) * 0.5;
    const hz = (r.p1[2] - r.p0[2]) * 0.5;
    const span = Math.hypot(hx, hy, hz);
    if (span > maxHalfSpan) maxHalfSpan = span;
    walkHalfArr[i * 4 + 0] = hx;
    walkHalfArr[i * 4 + 1] = hy;
    walkHalfArr[i * 4 + 2] = hz;
    walkHalfArr[i * 4 + 3] = r.speed;
    walkMetaArr[i * 4 + 0] = r.seed;
    walkMetaArr[i * 4 + 1] = r.isStair;
    walkMetaArr[i * 4 + 2] = r.phase;
    walkMetaArr[i * 4 + 3] = r.scale;
  }

  const shirtMat = applyPedestrianWalkShader(
    new THREE.MeshStandardMaterial({ roughness: 0.84, metalness: 0.04, vertexColors: true }),
    windUniform, carPosUniform, crowdCheerUniform, "ApexPedestrianWalk2026_v1",
  );
  const pantsMat = applyPedestrianWalkShader(
    new THREE.MeshStandardMaterial({ roughness: 0.90, metalness: 0.02, vertexColors: true }),
    windUniform, carPosUniform, crowdCheerUniform, "ApexPedestrianWalk2026_v1",
  );
  const skinMat = applyPedestrianWalkShader(
    new THREE.MeshStandardMaterial({ roughness: 0.68, metalness: 0.02, vertexColors: true }),
    windUniform, carPosUniform, crowdCheerUniform, "ApexPedestrianWalk2026_v1",
  );
  const capMat = applyPedestrianWalkShader(
    new THREE.MeshStandardMaterial({ roughness: 0.72, metalness: 0.04, vertexColors: true }),
    windUniform, carPosUniform, crowdCheerUniform, "ApexPedestrianWalk2026_v1",
  );

  const pad = maxHalfSpan + 2.2;
  // Walking shirts cast grounded human shadows; pants/heads/caps opt out of directional shadow depth pass (~100K tris saved, zero silhouette loss)
  group.add(makePedBatch("Walking fans shirts", shirtGeo, shirtMat, SHIRT_PAL, pad, true));
  group.add(makePedBatch("Walking fans pants", pantsGeo, pantsMat, PANTS_PAL, pad, false));
  group.add(makePedBatch("Walking fans heads", skinGeo, skinMat, SKIN_PAL, pad, false));
  group.add(makePedBatch("Walking fans headwear", capGeo, capMat, CAP_PAL, pad, false));
  shirtGeo.dispose();
  pantsGeo.dispose();
  skinGeo.dispose();
  capGeo.dispose();

  group.userData.walkerCount = count;
  return group;
}

// =============================================================================
// 2. DRIVEABLE iRACING-STYLE PIT LANE VISUALS (Ribbon, Gantries, Box #27, Crew)
// =============================================================================

function buildPitLaneVisuals(layout, windUniform, pitBoxUniform, track = null) {
  const pitLane = layout.pitLane;
  const pitPlacement = layout.pitPlacement;
  if (!pitLane || !pitPlacement) return null;

  const group = new THREE.Group();
  group.name = "Pit lane driveable";
  const sampleH = layout.sampleGroundHeight;
  const { base, th0, fwdOut, sideOut, pitL, limitInAlong, limitOutAlong, mouthInAlong, mouthOutAlong, boxes, playerBox } = pitLane;

  // Multi-probe terrain ceiling catches coarse triangle ridges across hilly procedural tracks
  // so green terrain never pokes through pit entry, working lane, or pit exit asphalt.
  const terCeiling = (wx, wz) => {
    const h0 = sampleH(wx, wz);
    const h1 = sampleH(wx + 0.85, wz);
    const h2 = sampleH(wx - 0.85, wz);
    const h3 = sampleH(wx, wz + 0.85);
    const h4 = sampleH(wx, wz - 0.85);
    return Math.max(h0, h1, h2, h3, h4);
  };

  const smooth01 = (t) => {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  };
  const quintic01 = (t) => {
    const c = Math.max(0, Math.min(1, t));
    return c * c * c * (c * (c * 6 - 15) + 10);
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

  // 2a. Straight Working Pit Lane Texture (512x512, grounded in F1 Ref Photo 1!):
  //     Dark smooth asphalt fast lane (u = 0.00..0.48) + crisp solid FIA white borders +
  //     bright weathered brushed-concrete working apron (u = 0.50..1.00) with expansion joints & curved rubber burnout streaks!
  const pitTex = makeCanvasTexture(512, 512, (ctx, w, h) => {
    // Fast-lane dark weathered asphalt (left half u = 0.00 .. 0.49)
    ctx.fillStyle = "#262a31";
    ctx.fillRect(0, 0, w * 0.50, h);
    // Light weathered brushed-concrete pit working apron (right half u = 0.50 .. 1.00, Ref Photo 1!)
    const concGrad = ctx.createLinearGradient(w * 0.50, 0, w, 0);
    concGrad.addColorStop(0.0, "#7c8188");
    concGrad.addColorStop(0.18, "#8c9198");
    concGrad.addColorStop(0.76, "#969ba2");
    concGrad.addColorStop(1.0, "#838890");
    ctx.fillStyle = concGrad;
    ctx.fillRect(w * 0.50, 0, w * 0.50, h);

    // Fine aggregate micro-grain across both asphalt and poured concrete
    for (let i = 0; i < 9200; i++) {
      const x = (i * 113) % w;
      const y = (i * 197) % h;
      if (x < w * 0.50) {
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
    ctx.fillRect(w * 0.74, 0, 2, h);
    for (let y = 0; y < h; y += 128) {
      ctx.fillRect(w * 0.50, y, w * 0.50, 2);
    }

    // Dark fast-lane rubbered tire tracks
    ctx.fillStyle = "rgba(12, 14, 18, 0.28)";
    ctx.fillRect(w * 0.14, 0, w * 0.10, h);
    ctx.fillRect(w * 0.30, 0, w * 0.10, h);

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

    // Crisp FIA white fast-lane outer edge line (pit-wall side u ~ 0.055)
    ctx.fillStyle = "rgba(238, 241, 245, 0.90)";
    ctx.fillRect(w * 0.052, 0, w * 0.022, h);
    // Crisp FIA solid white fast/working lane border + dark asphalt border band (Ref Photo 1!)
    ctx.fillStyle = "rgba(32, 36, 42, 0.72)";
    ctx.fillRect(w * 0.465, 0, w * 0.048, h);
    ctx.fillStyle = "rgba(242, 245, 248, 0.92)";
    ctx.fillRect(w * 0.482, 0, w * 0.022, h);
    // Crisp thin white garage-apron safety margin line near threshold (u ~ 0.91)
    ctx.fillStyle = "rgba(240, 243, 246, 0.86)";
    ctx.fillRect(w * 0.908, 0, w * 0.014, h);
  }, 1, 1);
  pitTex.wrapS = THREE.ClampToEdgeWrapping;
  pitTex.wrapT = THREE.RepeatWrapping;

  // Dedicated FIA Pit Entry/Exit Throat Asphalt Texture:
  //   - 100% opaque weathered racing tarmac edge-to-edge (vertex aPitEdge controls exact track-merge vs grass-verge feathering!)
  //   - Clean dashed white FIA merge/diverge blend line (u ~ 0.09)
  //   - Crisp narrow white outer boundary (u ~ 0.89)
  const throatTex = makeCanvasTexture(256, 256, (ctx, w, h) => {
    ctx.fillStyle = "#25292f";
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 4600; i++) {
      const x = (i * 73) % w;
      const y = (i * 137) % h;
      const v = 31 + ((i * 29) % 21);
      ctx.fillStyle = `rgb(${v},${v + 2},${v + 4})`;
      ctx.fillRect(x, y, 2, 2);
    }
    // Subtle center rubber groove along the throat racing path
    ctx.fillStyle = "rgba(14, 16, 20, 0.20)";
    ctx.fillRect(w * 0.42, 0, w * 0.16, h);
    // Dashed FIA white pit-entry / pit-exit blend line along inner side
    ctx.fillStyle = "rgba(234, 238, 242, 0.84)";
    for (let d = 0; d < 4; d++) {
      ctx.fillRect(w * 0.082, d * (h / 4) + h * 0.03, w * 0.022, h * 0.155);
    }
    // Crisp solid white outer pit throat curb line (strictly inside top deck)
    ctx.fillStyle = "rgba(232, 236, 240, 0.82)";
    ctx.fillRect(w * 0.89, 0, w * 0.022, h);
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
    return [wx, terCeiling(wx, wz) + 0.028, wz];
  };

  const Z_PIT_IN = -5.78;
  const Z_PIT_OUT = 0.55;
  const CROSS_FRACS = [0.0, 0.14, 0.30, 0.50, 0.70, 0.86, 1.0];

  // Build an arbitrary 7-lane subdivided asphalt ribbon with flush, zero-cliff weathered edge lips
  // (no vertical -0.22 m drop skirts -> zero dark shadow slit along curving pit entry/exit edges!)
  const buildSubdividedRibbon = (stations, mat, name, solidOuter = false) => {
    const nSt = stations.length;
    const cols = CROSS_FRACS.length + 2; // [innerFlushLip, 7 top lanes, outerFlushLip]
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

      // Compute inner & outer paved deck elevations first so edge lips sit strictly flush (never a cliff!)
      const deckInSafeY = Math.max(st.inY, terCeiling(st.inX, st.inZ) + 0.028);
      const deckInLock = Math.max(flush, tipPin);
      const deckInY = deckInSafeY * (1.0 - deckInLock) + (st.trackEdgeY + 0.007) * deckInLock;

      const deckOutSafeY = Math.max(st.outY, terCeiling(st.outX, st.outZ) + 0.028);
      const deckOutY = deckOutSafeY * (1.0 - tipPin) + (st.trackEdgeY + 0.007) * tipPin;

      // Col 0: Flush inner lip (C1-continuous blend from 0.12m bitumen crumble over grass -> 0.18m alpha=0 feather onto main track!)
      const lipInDist = 0.12 * onGrassIn + 0.18 * onTrack;
      const isX = st.inX - ox * lipInDist;
      const isZ = st.inZ - oz * lipInDist;
      const grassLipY = Math.max(sampleH(isX, isZ) + 0.012, deckInY - 0.014);
      const isY = grassLipY * onGrassIn + (st.trackEdgeY + 0.005) * onTrack;
      positions.push(isX, isY, isZ);
      uvs.push(0.01, vCoord);
      edgeAttrs.push(1.0 - onTrack, onGrassIn);

      // Cols 1..7: 7 cross-section paved deck vertices (100% opaque right to the rim over grass!)
      for (let c = 0; c < CROSS_FRACS.length; c++) {
        const s = CROSS_FRACS[c];
        const vx = st.inX + dx * s;
        const vz = st.inZ + dz * s;
        const linY = st.inY + (st.outY - st.inY) * s;
        const seamPin = flush * (1.0 - smooth01(s / 0.24));
        const lock = Math.max(seamPin, tipPin);
        const minClear = solidOuter ? 0.068 : 0.028;
        const safeY = Math.max(linY, terCeiling(vx, vz) + minClear);
        const vy = safeY * (1.0 - lock) + (st.trackEdgeY + 0.007) * lock;
        positions.push(vx, vy, vz);
        uvs.push(0.03 + s * 0.91, vCoord);
        // Smoothly feather col 1 only as the inner edge physically overlaps main track asphalt
        const trackA = c === 0 ? (1.0 - 0.38 * onTrack) : 1.0;
        edgeAttrs.push(trackA, 0.0);
      }

      // Col 8: Flush outer lip (0.12m flush bitumen crumble over grass, OR 100% opaque solid concrete tucked under pit garages!)
      const outLipAmt = solidOuter ? 0.0 : smooth01(wSpan / 1.4);
      const osX = st.outX + ox * (solidOuter ? 0.14 : 0.12 * outLipAmt);
      const osZ = st.outZ + oz * (solidOuter ? 0.14 : 0.12 * outLipAmt);
      const osY = solidOuter
        ? Math.max(terCeiling(osX, osZ) + 0.072, deckOutY)
        : (outLipAmt > 0.02
          ? Math.max(sampleH(osX, osZ) + 0.012, deckOutY - 0.014)
          : st.trackEdgeY + 0.005);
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
        ? Math.max(st.inY, terCeiling(st.inX, st.inZ) + 0.028)
        : Math.max(st.outY, terCeiling(st.outX, st.outZ) + 0.028);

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
          vy = baseDeckY + 0.005;
        } else if (c === 1) {
          vy = Math.max(hTer + 0.016, baseDeckY - 0.002);
        } else if (c === 2) {
          vy = Math.max(hTer + 0.014, baseDeckY * 0.35 + (hTer + 0.014) * 0.65);
        } else {
          vy = hTer + 0.008;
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
    polygonOffsetUnits: -3,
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
    polygonOffsetUnits: -3,
    side: THREE.DoubleSide,
  }), "ApexPitThroat2026_v5");

  // Exact straight working pit lane between mouthInAlong and mouthOutAlong (dense 32 segments for zero grass poke!)
  const STRAIGHT_N = 32;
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

  // Continuous track-spline-locked Pit Entry & Pit Exit throat ribbons (zero grass wedge, zero protruding slab!)
  if (track?.center?.length && track?.width?.length && track?.tangent?.length && track?.up?.length) {
    const S = track.S;
    const sampleTrackOuterEdge = (sFloat) => {
      const sw = ((sFloat % S) + S) % S;
      const i0 = Math.floor(sw) % S;
      const i1 = (i0 + 1) % S;
      const f = sw - Math.floor(sw);
      const c0 = track.center[i0], c1 = track.center[i1];
      const t0 = track.tangent[i0], t1 = track.tangent[i1];
      const u0 = track.up[i0], u1 = track.up[i1];
      const cx = c0[0] + (c1[0] - c0[0]) * f;
      const cy = c0[1] + (c1[1] - c0[1]) * f;
      const cz = c0[2] + (c1[2] - c0[2]) * f;
      const tx = t0[0] + (t1[0] - t0[0]) * f;
      const ty = t0[1] + (t1[1] - t0[1]) * f;
      const tz = t0[2] + (t1[2] - t0[2]) * f;
      const ux = u0[0] + (u1[0] - u0[0]) * f;
      const uy = u0[1] + (u1[1] - u0[1]) * f;
      const uz = u0[2] + (u1[2] - u0[2]) * f;
      // side = up x tangent (matches world-colliders.js frame())
      let sx = uy * tz - uz * ty;
      let sz = ux * ty - uy * tx;
      const sLen = Math.hypot(sx, sz) || 1;
      sx = (sx / sLen) * sideOut;
      sz = (sz / sLen) * sideOut;
      const w = track.width[i0] + (track.width[i1] - track.width[i0]) * f;
      // Tuck 0.16 m inside road outer rim so feathered seam meets the white edge line cleanly
      const edgeOff = Math.max(1.8, w * 0.5 - 0.16);
      return {
        x: cx + sx * edgeOff,
        y: cy - 0.019, // matches track.js roadH(0.98)
        z: cz + sz * edgeOff,
        ox: sx,
        oz: sz,
      };
    };

    const findStationForPoint = (wx, wz, seedIdx) => {
      let bestI = ((seedIdx % S) + S) % S;
      let bestD2 = Infinity;
      for (let d = -48; d <= 48; d++) {
        const idx = ((seedIdx + d) % S + S) % S;
        const c = track.center[idx];
        const d2 = (c[0] - wx) ** 2 + (c[2] - wz) ** 2;
        if (d2 < bestD2) { bestD2 = d2; bestI = idx; }
      }
      const p0 = track.center[bestI];
      const pNext = track.center[(bestI + 1) % S];
      const vx = pNext[0] - p0[0], vz = pNext[2] - p0[2];
      const vLen2 = vx * vx + vz * vz || 1;
      const proj = Math.max(-0.5, Math.min(1.0, ((wx - p0[0]) * vx + (wz - p0[2]) * vz) / vLen2));
      return ((bestI + proj) % S + S) % S;
    };

    const mIn = pitWorld(mouthInAlong, Z_PIT_IN);
    const mInOut = pitWorld(mouthInAlong, Z_PIT_OUT);
    const mOut = pitWorld(mouthOutAlong, Z_PIT_IN);
    const mOutOut = pitWorld(mouthOutAlong, Z_PIT_OUT);

    const mouthInS = findStationForPoint(mIn[0], mIn[2], 0);
    const mouthOutS = findStationForPoint(mOut[0], mOut[2], 0);
    const entryStartS = ((pitLane.entryTrackIdx % S) + S) % S;
    const exitEndS = ((pitLane.exitTrackIdx % S) + S) % S;
    const entrySpanS = ((mouthInS - entryStartS) % S + S) % S;
    const exitSpanS = ((exitEndS - mouthOutS) % S + S) % S;

    const THROAT_N = 28;
    if (entrySpanS >= 2 && entrySpanS < S * 0.35) {
      const e1 = sampleTrackOuterEdge(mouthInS);
      const dInX = mIn[0] - e1.x, dInZ = mIn[2] - e1.z;
      const dOutX = mInOut[0] - e1.x, dOutZ = mInOut[2] - e1.z;
      const entryStations = [];
      for (let k = 0; k <= THROAT_N; k++) {
        const u = k / THROAT_N;
        const eu = sampleTrackOuterEdge(entryStartS + entrySpanS * u);
        // Outer edge flares smoothly with C2 zero-slope tangent from 0 width at u=0 to full pit mouth at u=1
        const flare = quintic01(Math.min(1, u * 1.04));
        // Inner edge hugs main track edge flush for u <= 0.54 (zero grass wedge!), then peels smoothly to pit-wall nose
        const peel = u <= 0.54 ? 0.0 : smooth01((u - 0.54) / 0.46);
        const inX = eu.x + dInX * peel;
        const inZ = eu.z + dInZ * peel;
        const outX = eu.x + dOutX * flare;
        const outZ = eu.z + dOutZ * flare;
        const inY = peel <= 0.001 ? eu.y + 0.007 : eu.y * (1 - peel) + mIn[1] * peel;
        const outY = eu.y * (1 - flare) + mInOut[1] * flare;
        entryStations.push({
          inX, inY, inZ, outX, outY, outZ,
          trackEdgeY: eu.y,
          flushTrack: 1.0 - peel,
          tipPin: 1.0 - smooth01(u / 0.14),
        });
      }
      group.add(buildSubdividedRibbon(entryStations, throatMat, "Pit entry throat"));
      const entryInVerge = buildVergeShoulder(entryStations, "inner", "Pit entry inner verge");
      const entryOutVerge = buildVergeShoulder(entryStations, "outer", "Pit entry outer verge");
      if (entryInVerge) group.add(entryInVerge);
      if (entryOutVerge) group.add(entryOutVerge);
    }

    if (exitSpanS >= 2 && exitSpanS < S * 0.35) {
      const e0 = sampleTrackOuterEdge(mouthOutS);
      const dInX = mOut[0] - e0.x, dInZ = mOut[2] - e0.z;
      const dOutX = mOutOut[0] - e0.x, dOutZ = mOutOut[2] - e0.z;
      const exitStations = [];
      for (let k = 0; k <= THROAT_N; k++) {
        const u = k / THROAT_N;
        const eu = sampleTrackOuterEdge(mouthOutS + exitSpanS * u);
        // Symmetric mirror: peels seamlessly from pit-wall exit nose onto main track edge, then tapers cleanly to 0 width!
        const flare = quintic01(Math.min(1, (1.0 - u) * 1.04));
        const peel = u >= 0.46 ? 0.0 : smooth01((0.46 - u) / 0.46);
        const inX = eu.x + dInX * peel;
        const inZ = eu.z + dInZ * peel;
        const outX = eu.x + dOutX * flare;
        const outZ = eu.z + dOutZ * flare;
        const inY = peel <= 0.001 ? eu.y + 0.007 : eu.y * (1 - peel) + mOut[1] * peel;
        const outY = eu.y * (1 - flare) + mOutOut[1] * flare;
        exitStations.push({
          inX, inY, inZ, outX, outY, outZ,
          trackEdgeY: eu.y,
          flushTrack: 1.0 - peel,
          tipPin: 1.0 - smooth01((1.0 - u) / 0.14),
        });
      }
      group.add(buildSubdividedRibbon(exitStations, throatMat, "Pit exit throat"));
      const exitInVerge = buildVergeShoulder(exitStations, "inner", "Pit exit inner verge");
      const exitOutVerge = buildVergeShoulder(exitStations, "outer", "Pit exit outer verge");
      if (exitInVerge) group.add(exitInVerge);
      if (exitOutVerge) group.add(exitOutVerge);
    }
  }

  // Local pit helper (along = forward along th0, zOff = outward along fwdOut)
  const pitPos = (along, yOff, zOff) => {
    const wx = base[0] + th0[0] * along + fwdOut[0] * zOff;
    const wz = base[2] + th0[2] * along + fwdOut[2] * zOff;
    return [wx, terCeiling(wx, wz) + yOff, wz];
  };
  const pitYaw = Math.atan2(th0[0], th0[2]);

  // 2b. Authentic FIA Painted Pit Box Markings + Curved Vulcanized Rubber Launch Skid Marks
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

    // Clean FIA white dashed working-lane boundary along fast-lane side (Ref Photo 1 & Ref Photo 2!)
    ctx.fillStyle = "rgba(238, 241, 244, 0.84)";
    for (let dy = 24; dy < h - 24; dy += 116) {
      ctx.fillRect(fastEdgeX - 8, dy, 16, 68);
    }
    // Crisp FIA corner L-ticks marking the pit-box stall envelope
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

    // Photorealistic FIA painted yellow T-stop front & rear wheel alignment marks (Ref Photo 1 & Ref Photo 2!)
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
      // Crisp FIA Box #27 red/white front tire stop bar + clean high-visibility #27 APEX stencil
      ctx.fillStyle = "rgba(224, 42, 34, 0.92)";
      ctx.fillRect(54, h * 0.105, w - 108, 30);
      ctx.fillStyle = "rgba(244, 247, 250, 0.92)";
      ctx.fillRect(54, h * 0.138, w - 108, 12);
      // Subtle crisp cyan/white FIA driver sighting bar right ahead of stop line (visible 150 m away without cartoon neon!)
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
      // Crisp white FIA front tire stop bar on rival boxes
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

  const boxPlaneGeo = new THREE.PlaneGeometry(2.65, 5.8);
  boxPlaneGeo.rotateX(-Math.PI / 2);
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

  for (const bx of boxes) {
    const p = pitPos(bx.along, 0.082, bx.zOff);
    const pad = new THREE.Mesh(boxPlaneGeo, bx.isPlayer ? playerBoxMat : rivalBoxMat);
    pad.name = bx.isPlayer ? "Pit box 27 pad" : "Pit box pad";
    pad.renderOrder = 3;
    pad.userData.skipShadowCast = true;
    pad.position.set(p[0], p[1], p[2]);
    pad.rotation.y = pitYaw;
    group.add(pad);
  }

  // 2c. FIA Galvanized Steel Space-Frame Lattice Portal Gantries + 5-Lamp LED Pit-Exit Traffic Light Tree
  const steelDark = new THREE.MeshStandardMaterial({ color: 0x222730, roughness: 0.44, metalness: 0.72 });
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
    color: 0x3a1010,
    emissive: new THREE.Color(0x9a1c16),
    emissiveIntensity: 0.72,
    roughness: 0.18,
    metalness: 0.08,
  });
  const exitBlueLedMat = new THREE.MeshStandardMaterial({
    color: 0x0e2854,
    emissive: new THREE.Color(0x1c94ff),
    emissiveIntensity: 2.2,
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
    const pMid = pitPos(along, 0, -2.9);
    g.position.set(pMid[0], pMid[1], pMid[2]);
    g.rotation.y = pitYaw;
    const spanW = 5.95;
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
    const bridgeBays = 10;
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

    // 3. High-Contrast Illuminated FIA SMD LED Matrix Speed-Limit Board (1024 x 256)
    const signTex = makeCanvasTexture(1024, 256, (ctx, w, h2) => {
      ctx.fillStyle = "#0b0f16";
      ctx.fillRect(0, 0, w, h2);
      // Subtle SMD LED matrix pixel scanlines
      ctx.fillStyle = "rgba(255,255,255,0.03)";
      for (let py = 0; py < h2; py += 6) ctx.fillRect(0, py, w, 1);
      // Top & bottom FIA illuminated header strips
      ctx.fillStyle = accentHex;
      ctx.fillRect(0, 0, w, 16);
      ctx.fillRect(0, h2 - 16, w, 16);
      // Left FIA Speed-Limit Roundel (Amber "80" on entry / Green checkered End-Limit on exit)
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

    // 4. Dedicated FIA Pit-Exit 5-Lamp LED Traffic Light Tree (Ref Photo 1!) OR Entry Speed-Trap Radar Pod
    if (isExit) {
      const lightHead = new THREE.Group();
      lightHead.name = "Pit exit FIA traffic lights";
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
      // 5 horizontal twin-lens FIA traffic signal pods (upper GREEN pit-open + lower RED standby)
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
      // Track-side FIA BLUE merge-warning strobe lens at outer end of 5-lamp tree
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
      // Pit Entry FIA Speed-Trap Radar & Optical Timing Camera Pods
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

    // 5. Painted FIA speed-limit line + white optical timing loop strips on tarmac under gantry
    const lineMat = new THREE.MeshStandardMaterial({
      color: accentHex,
      roughness: 0.75,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -3,
    });
    const line = new THREE.Mesh(new THREE.PlaneGeometry(5.5, 0.42), lineMat);
    line.rotation.x = -Math.PI / 2;
    line.position.set(0, 0.055, 0);
    g.add(line);
    const whiteLoopMat = new THREE.MeshStandardMaterial({
      color: 0xeaeef2,
      roughness: 0.78,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    for (const lz of [-0.36, 0.36]) {
      const strip = new THREE.Mesh(new THREE.PlaneGeometry(5.4, 0.10), whiteLoopMat);
      strip.rotation.x = -Math.PI / 2;
      strip.position.set(0, 0.056, lz);
      g.add(strip);
    }
    return g;
  };

  const inGantry = buildPitGantry(limitInAlong, "PIT IN · 80 KM/H", "SPEED LIMITER ON", "#ff9d1c", false);
  inGantry.name = "Pit entry gantry";
  group.add(inGantry);

  const outGantry = buildPitGantry(limitOutAlong + 2.2, "PIT EXIT · END 80", "MERGE CLEANLY", "#28e070", true);
  outGantry.name = "Pit exit gantry";
  group.add(outGantry);

  // High-vis PIT IN diverter bollard at pit-wall nose (helps spot pit entry from Turn N!)
  const nosePos = pitPos(-pitL * 0.5 - 1.35, 0, -6.10);
  const bollardGroup = new THREE.Group();
  bollardGroup.name = "Pit entry bollard";
  bollardGroup.position.set(nosePos[0], nosePos[1], nosePos[2]);
  const bBase = new THREE.Mesh(
    new THREE.CylinderGeometry(0.16, 0.20, 1.35, 10),
    new THREE.MeshStandardMaterial({ color: 0xff5a18, emissive: 0x3a1000, emissiveIntensity: 0.35, roughness: 0.45 }),
  );
  bBase.position.y = 0.55;
  bollardGroup.add(bBase);
  const bRing = new THREE.Mesh(
    new THREE.CylinderGeometry(0.175, 0.175, 0.24, 10),
    new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x444444, emissiveIntensity: 0.4, roughness: 0.35 }),
  );
  bRing.position.y = 0.88;
  bollardGroup.add(bRing);
  group.add(bollardGroup);

  // 2d. Box #27 Flanking Quilted Electric Tire-Blanket Warmers, Quick-Lift Jack, N2 Cage & Sculpted GPU-Animated Pit Crew!
  if (playerBox) {
    const bp = pitPos(playerBox.along, 0, playerBox.zOff);
    const boxGroup = new THREE.Group();
    boxGroup.name = "Pit box 27 crew";
    boxGroup.userData.skipProbe = true;
    boxGroup.position.set(bp[0], bp[1], bp[2]);
    boxGroup.rotation.y = pitYaw;

    // Materials for Box #27 apron equipment (strictly at x = garageSideX * 1.66..1.78 -> z_pg = -0.49..-0.37, 100% clear of driveable box!)
    const blanketMat = new THREE.MeshStandardMaterial({ color: 0x1b1e24, roughness: 0.72, metalness: 0.12 });
    const crimsonAnodMat = new THREE.MeshStandardMaterial({ color: 0xdc2620, roughness: 0.32, metalness: 0.55 });
    const brassValMat = new THREE.MeshStandardMaterial({ color: 0xc8a23e, roughness: 0.34, metalness: 0.78 });
    const cylinderTankMat = new THREE.MeshStandardMaterial({ color: 0x363d46, roughness: 0.44, metalness: 0.52 });
    const tempScreenMat = new THREE.MeshStandardMaterial({
      color: 0x102230,
      emissive: new THREE.Color(0x56ccff),
      emissiveIntensity: 1.85,
      roughness: 0.18,
    });

    // Flanking Quilted Electric Tire-Blanket Stacks on Wheeled Dollies (Ref Photo 2!)
    const twDarkGeos = [];
    const twRedGeos = [];
    const twMetalGeos = [];
    const twGlowGeos = [];
    for (const tz of [-2.35, 2.35]) {
      const tx = garageSideX * 1.68;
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
      // 3 stacked matte-black quilted thermal tire blankets + crimson bands + digital temperature boxes facing pit box
      for (let st = 0; st < 3; st++) {
        const ty = 0.255 + st * 0.305;
        const body = new THREE.CylinderGeometry(0.338, 0.338, 0.285, 16);
        body.translate(tx, ty, tz);
        twDarkGeos.push(body);
        const topRib = new THREE.TorusGeometry(0.336, 0.017, 6, 16);
        topRib.rotateX(Math.PI * 0.5);
        topRib.translate(tx, ty + 0.13, tz);
        twDarkGeos.push(topRib);
        const band = new THREE.CylinderGeometry(0.344, 0.344, 0.068, 16, 1, true);
        band.translate(tx, ty, tz);
        twRedGeos.push(band);
        // Mounted silver/carbon digital temperature controller box facing -garageSideX (toward car in Box #27!)
        const faceX = tx - garageSideX * 0.352;
        twMetalGeos.push(makeBoxPart(0.044, 0.115, 0.135, faceX, ty, tz));
        twGlowGeos.push(makeBoxPart(0.012, 0.044, 0.078, faceX - garageSideX * 0.026, ty + 0.01, tz));
      }
      // Coiled floor power umbilical ring tucked neatly beside dolly
      const cord = new THREE.TorusGeometry(0.14, 0.014, 6, 14);
      cord.rotateX(Math.PI * 0.5);
      cord.translate(tx - garageSideX * 0.22, 0.052, tz + (tz > 0 ? -0.32 : 0.32));
      twDarkGeos.push(cord);
    }
    const warmerGroup = new THREE.Group();
    warmerGroup.name = "Pit box 27 tire warmers";
    warmerGroup.add(new THREE.Mesh(mergeSimpleGeos(twDarkGeos), blanketMat));
    warmerGroup.add(new THREE.Mesh(mergeSimpleGeos(twRedGeos), crimsonAnodMat));
    warmerGroup.add(new THREE.Mesh(mergeSimpleGeos(twMetalGeos), galvSteelMat));
    warmerGroup.add(new THREE.Mesh(mergeSimpleGeos(twGlowGeos), tempScreenMat));
    boxGroup.add(warmerGroup);

    // Upright Red Anodized Formula Quick-Lift Front Jack parked cleanly beside Box #27 (Ref Photo 2!)
    {
      const jx = garageSideX * 1.72;
      const jz = 1.66;
      const jackGroup = new THREE.Group();
      jackGroup.name = "Pit box 27 quick-lift jack";
      const jRed = [
        makeBoxPart(0.12, 0.09, 0.34, jx, 0.095, jz),
        (() => { const c = new THREE.CylinderGeometry(0.048, 0.054, 0.74, 10); c.translate(jx, 0.48, jz); return c; })(),
      ];
      const jDark = [
        makeBoxPart(0.26, 0.028, 0.24, jx - garageSideX * 0.14, 0.048, jz),
      ];
      const jMetal = [
        makeBoxPart(0.07, 0.06, 0.28, jx, 0.78, jz),
        makeStrutGeo(jx, 1.05, jz - 0.17, jx, 1.05, jz + 0.17, 0.018, 6),
      ];
      for (const s of [-1, 1]) {
        const w = new THREE.CylinderGeometry(0.082, 0.082, 0.052, 12);
        w.rotateX(Math.PI * 0.5);
        w.translate(jx + garageSideX * 0.03, 0.082, jz + s * 0.21);
        jDark.push(w);
        jMetal.push(makeStrutGeo(jx, 0.12, jz + s * 0.14, jx + garageSideX * 0.04, 1.05, jz + s * 0.14, 0.016, 6));
      }
      jackGroup.add(new THREE.Mesh(mergeSimpleGeos(jRed), crimsonAnodMat));
      jackGroup.add(new THREE.Mesh(mergeSimpleGeos(jDark), blanketMat));
      jackGroup.add(new THREE.Mesh(mergeSimpleGeos(jMetal), galvSteelMat));
      boxGroup.add(jackGroup);
      group.userData.jackGroup = jackGroup;
    }

    // Pressurized 3-Cylinder Steel Nitrogen Bottle Cage tucked cleanly beside Box #27 (Ref Photo 2!)
    {
      const nx = garageSideX * 1.78;
      const nz = -1.66;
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

    // 4 Sculpted F1 Pit Crew Mechanics (Wheel Gunners, Tire Carrier & Lollipop Controller) with GPU Idle/Alert/Lunge Shader!
    // pitBoxUniform.value = Vector4(active, servicing, released, serviceProgress 0..1)
    const pitGroundYUniform = { value: bp[1] };
    const pitBoxOriginUniform = { value: new THREE.Vector3(bp[0], bp[1], bp[2]) };
    const pitInwardUniform = {
      value: new THREE.Vector3(-garageSideX, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), pitYaw).normalize(),
    };
    const pitFwdUniform = {
      value: new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), pitYaw).normalize(),
    };
    const applyPitCrewIdleShader = (mat, cacheKey) => {
      mat.userData.hasAtmo = true;
      mat.customProgramCacheKey = () => cacheKey;
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uWindTime = windUniform;
        shader.uniforms.uPitBox = pitBoxUniform;
        shader.uniforms.uPitGroundY = pitGroundYUniform;
        shader.uniforms.uPitBoxOrigin = pitBoxOriginUniform;
        shader.uniforms.uPitInward = pitInwardUniform;
        shader.uniforms.uPitFwd = pitFwdUniform;
        shader.vertexShader = shader.vertexShader
          .replace(
            "#include <common>",
            "#include <common>\nuniform float uWindTime;\nuniform vec4 uPitBox;\nuniform float uPitGroundY;\nuniform vec3 uPitBoxOrigin;\nuniform vec3 uPitInward;\nuniform vec3 uPitFwd;",
          )
          .replace(
            "#include <project_vertex>",
            `#include <project_vertex>
            vec3 pitCrewWp = (modelMatrix * vec4(transformed, 1.0)).xyz;
            vec3 pitCrewOrg = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
            float pitRelY = pitCrewWp.y - uPitGroundY;
            float pitCrewH = smoothstep(0.55, 1.62, pitRelY);
            float pitCrewPh = pitCrewOrg.x * 0.37 + pitCrewOrg.z * 0.29;
            float pitCrewAlert = 1.0 + 0.55 * max(uPitBox.x, uPitBox.y);
            float pitBreath = sin(uWindTime * (2.10 * pitCrewAlert) + pitCrewPh) * 0.013 * pitCrewH;
            float pitShift = sin(uWindTime * (0.95 * pitCrewAlert) + pitCrewPh * 1.6) * 0.022 * pitCrewH * pitCrewH;
            // Live apron crew inward lunge toward Box #27 car (-garageSideX 0.68 m), athletic crouch (-0.18 m),
            // and pneumatic wheel-gun vibration driven smoothly by servicing (uPitBox.y) & progress (uPitBox.w)
            float pitAlong = dot(pitCrewOrg - uPitBoxOrigin, uPitFwd);
            float pitApronMask = 1.0 - smoothstep(1.65, 2.35, pitAlong);
            float pitProg = clamp(uPitBox.w, 0.0, 1.0);
            float pitLungeEnv = uPitBox.y * smoothstep(0.02, 0.12, pitProg) * (1.0 - smoothstep(0.84, 0.94, pitProg));
            float pitKneeH = smoothstep(0.12, 0.78, pitRelY);
            float pitUpperH = smoothstep(0.65, 1.45, pitRelY);
            float pitGunVib = sin(uWindTime * 46.0 + pitCrewPh * 7.3) * 0.009 * pitLungeEnv * pitUpperH * pitApronMask;
            vec3 pitLungeW = uPitInward * (0.68 * pitLungeEnv * pitApronMask + pitGunVib);
            float pitCrouchY = -0.18 * pitLungeEnv * pitKneeH * pitApronMask;
            vec3 pitDeltaW = vec3(pitShift, pitBreath + pitCrouchY, pitShift * 0.45) + pitLungeW;
            mvPosition.xyz += (viewMatrix * vec4(pitDeltaW, 0.0)).xyz;
            gl_Position = projectionMatrix * mvPosition;`,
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
      return mat;
    };
    const crewSuitMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({ color: 0xd82420, roughness: 0.54, metalness: 0.08 }),
      "ApexPitCrewSuit2026_v1",
    );
    const crewTrimMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({ color: 0x1a1e26, roughness: 0.62, metalness: 0.14 }),
      "ApexPitCrewTrim2026_v1",
    );
    const crewWhiteMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({ color: 0xf0f3f7, roughness: 0.46, metalness: 0.10 }),
      "ApexPitCrewWhite2026_v1",
    );
    const crewHelmetMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({ color: 0xf4f6f8, roughness: 0.18, metalness: 0.32 }),
      "ApexPitCrewHelmet2026_v1",
    );
    const crewVisorMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({ color: 0x101824, roughness: 0.10, metalness: 0.88 }),
      "ApexPitCrewVisor2026_v1",
    );
    const crewMetalMat = applyPitCrewIdleShader(
      new THREE.MeshStandardMaterial({ color: 0xc2c8d2, roughness: 0.30, metalness: 0.80 }),
      "ApexPitCrewMetal2026_v1",
    );

    const makeMechanic = (mx, mz, faceYaw, role = "gunner") => {
      const isLollipop = role === "lollipop";
      const isCarrier = role === "carrier";
      const m = new THREE.Group();
      m.position.set(mx, 0, mz);
      m.rotation.y = faceYaw;

      const suitGeos = [];
      const trimGeos = [];
      const whiteGeos = [];
      const helmGeos = [];
      const visorGeos = [];
      const metalGeos = [];

      // Athletic crouched pit-stop ready stance: flexed knees, tapered calves/thighs, sleek racing boots & carbon knee pads
      for (const sx of [-1, 1]) {
        const lx = sx * 0.13;
        // Sleek low-profile fireproof racing boot
        trimGeos.push(makeBoxPart(0.102, 0.075, 0.23, lx, 0.042, 0.045));
        // Athletic flexed lower leg + subtle rounded carbon knee guard + angled upper thigh
        suitGeos.push(makeStrutGeo(lx, 0.075, 0.0, lx, 0.46, 0.055, 0.056, 10));
        const knee = new THREE.SphereGeometry(0.062, 10, 8);
        knee.scale(0.92, 1.05, 0.85);
        knee.translate(lx, 0.46, 0.072);
        trimGeos.push(knee);
        suitGeos.push(makeStrutGeo(lx, 0.47, 0.055, sx * 0.10, 0.84, -0.01, 0.074, 10));
      }
      // Sculpted pelvis, carbon racing belt & machined silver buckle
      const pelvis = new THREE.CylinderGeometry(0.162, 0.168, 0.16, 12);
      pelvis.scale(1.06, 1.0, 0.68);
      pelvis.translate(0, 0.87, 0);
      suitGeos.push(pelvis);
      const belt = new THREE.CylinderGeometry(0.168, 0.168, 0.048, 12);
      belt.scale(1.07, 1.0, 0.70);
      belt.translate(0, 0.94, 0);
      trimGeos.push(belt);
      metalGeos.push(makeBoxPart(0.062, 0.048, 0.022, 0, 0.94, 0.118));

      // Anatomical V-tapered Nomex race torso + sculpted dark-carbon shoulder yoke & thin angled racing piping (ZERO boxy Swiss cross!)
      const torso = new THREE.CylinderGeometry(0.205, 0.158, 0.48, 14);
      torso.scale(1.08, 1.0, 0.68);
      torso.translate(0, 1.18, 0);
      suitGeos.push(torso);
      const yoke = new THREE.CylinderGeometry(0.215, 0.205, 0.12, 14);
      yoke.scale(1.10, 1.0, 0.68);
      yoke.translate(0, 1.38, 0);
      trimGeos.push(yoke);
      // Sleek thin angled white chest sponsor piping & subtle shoulder trim
      const chestPipe = new THREE.CylinderGeometry(0.194, 0.188, 0.026, 14, 1, true);
      chestPipe.scale(1.09, 1.0, 0.70);
      chestPipe.translate(0, 1.29, 0);
      whiteGeos.push(chestPipe);
      const waistPipe = new THREE.CylinderGeometry(0.172, 0.168, 0.020, 14, 1, true);
      waistPipe.scale(1.09, 1.0, 0.70);
      waistPipe.translate(0, 1.02, 0);
      whiteGeos.push(waistPipe);
      // Protective neck / HANS collar ring
      const collar = new THREE.TorusGeometry(0.100, 0.028, 8, 14);
      collar.rotateX(Math.PI * 0.5);
      collar.translate(0, 1.44, 0);
      trimGeos.push(collar);

      // Articulated bent upper arms + elbow joints + forearms + Nomex fireproof gloves tailored by role
      for (const sx of [-1, 1]) {
        const sh = new THREE.SphereGeometry(0.066, 10, 8);
        sh.translate(sx * 0.235, 1.36, 0);
        trimGeos.push(sh);
        if (isLollipop && sx > 0) {
          // Right arm raised forward gripping lollipop release pole
          suitGeos.push(makeStrutGeo(0.235, 1.36, 0, 0.25, 1.23, 0.17, 0.050, 10));
          trimGeos.push(makeStrutGeo(0.25, 1.23, 0.17, 0.22, 1.25, 0.34, 0.042, 10));
          const glv = new THREE.SphereGeometry(0.048, 8, 7);
          glv.translate(0.22, 1.25, 0.37);
          trimGeos.push(glv);
        } else if (isCarrier) {
          // Both arms cradling mounted red-compound Formula slick tire in front of chest!
          suitGeos.push(makeStrutGeo(sx * 0.235, 1.35, 0, sx * 0.30, 1.12, 0.16, 0.050, 10));
          trimGeos.push(makeStrutGeo(sx * 0.30, 1.12, 0.16, sx * 0.23, 1.05, 0.36, 0.043, 10));
          const glv = new THREE.SphereGeometry(0.050, 8, 7);
          glv.translate(sx * 0.22, 1.05, 0.39);
          trimGeos.push(glv);
        } else if (role === "gunner") {
          // Ready wheel-gunner stance gripping L-shaped Paoli pneumatic wheel gun
          const fwdZ = sx > 0 ? 0.34 : 0.28;
          const handX = sx > 0 ? 0.07 : -0.05;
          suitGeos.push(makeStrutGeo(sx * 0.235, 1.35, 0, sx * 0.26, 1.09, 0.11, 0.050, 10));
          trimGeos.push(makeStrutGeo(sx * 0.26, 1.09, 0.11, handX, 1.01, fwdZ, 0.042, 10));
          const glv = new THREE.SphereGeometry(0.046, 8, 7);
          glv.translate(handX, 1.01, fwdZ + 0.02);
          trimGeos.push(glv);
        } else {
          // Lollipop mechanic's left stabilization arm
          suitGeos.push(makeStrutGeo(-0.235, 1.35, 0, -0.26, 1.09, 0.08, 0.050, 10));
          trimGeos.push(makeStrutGeo(-0.26, 1.09, 0.08, -0.21, 0.95, 0.18, 0.042, 10));
          const glv = new THREE.SphereGeometry(0.046, 8, 7);
          glv.translate(-0.21, 0.94, 0.20);
          trimGeos.push(glv);
        }
      }

      // Smooth Aerodynamic Snell/Bell Full-Face F1 Pit Helmet (ZERO protruding chin bricks or blocky mohawks!)
      const helmShell = new THREE.SphereGeometry(0.142, 16, 12);
      helmShell.scale(0.94, 1.05, 1.12);
      helmShell.translate(0, 1.585, 0.005);
      helmGeos.push(helmShell);
      // Smooth contoured lower chin spoiler integrated cleanly into helmet profile
      const chin = new THREE.SphereGeometry(0.105, 12, 8);
      chin.scale(1.06, 0.62, 1.12);
      chin.translate(0, 1.505, 0.052);
      helmGeos.push(chin);
      // Flush curved panoramic dark iridium visor wrapping seamlessly around helmet face
      const visor = new THREE.CylinderGeometry(0.139, 0.137, 0.070, 16, 1, true, -0.80, 1.60);
      visor.translate(0, 1.59, 0.028);
      visorGeos.push(visor);
      // Sleek matte-carbon Peltor radio earcups + slim wire boom mic
      for (const sx of [-1, 1]) {
        const cup = new THREE.CylinderGeometry(0.046, 0.046, 0.032, 10);
        cup.rotateZ(Math.PI * 0.5);
        cup.translate(sx * 0.136, 1.57, -0.01);
        trimGeos.push(cup);
      }
      metalGeos.push(makeStrutGeo(0.134, 1.54, 0.02, 0.045, 1.505, 0.155, 0.006, 6));

      // Role-specific held F1 pit equipment (merged into animated crew shaders so tools sway in lockstep!)
      if (role === "gunner") {
        // Sculpted gunmetal/carbon Paoli pneumatic wheel gun + crimson rear cap + titanium drive socket
        const barrel = new THREE.CylinderGeometry(0.044, 0.050, 0.23, 12);
        barrel.rotateX(Math.PI * 0.5);
        barrel.translate(0.02, 1.06, 0.37);
        trimGeos.push(barrel);
        const cap = new THREE.CylinderGeometry(0.047, 0.047, 0.04, 12);
        cap.rotateX(Math.PI * 0.5);
        cap.translate(0.02, 1.06, 0.25);
        suitGeos.push(cap);
        const anvil = new THREE.CylinderGeometry(0.026, 0.032, 0.11, 10);
        anvil.rotateX(Math.PI * 0.5);
        anvil.translate(0.02, 1.06, 0.53);
        metalGeos.push(anvil);
        trimGeos.push(makeBoxPart(0.042, 0.125, 0.055, 0.04, 0.98, 0.33, -0.22, 0, 0));
      } else if (isCarrier) {
        // Rounded toroidal Red-Compound Formula Slick Tire (authentic curved sidewall + forged alloy rim!)
        const tire = new THREE.TorusGeometry(0.225, 0.098, 12, 22);
        tire.scale(1.0, 1.0, 1.32);
        tire.rotateY(Math.PI * 0.5);
        tire.translate(0, 1.06, 0.42);
        trimGeos.push(tire);
        const rimHub = new THREE.CylinderGeometry(0.162, 0.162, 0.18, 14);
        rimHub.rotateZ(Math.PI * 0.5);
        rimHub.translate(0, 1.06, 0.42);
        metalGeos.push(rimHub);
        for (const sx of [-1, 1]) {
          const ring = new THREE.TorusGeometry(0.242, 0.012, 6, 20);
          ring.rotateY(Math.PI * 0.5);
          ring.translate(sx * 0.122, 1.06, 0.42);
          suitGeos.push(ring);
        }
      }

      m.add(new THREE.Mesh(mergeSimpleGeos(suitGeos), crewSuitMat));
      m.add(new THREE.Mesh(mergeSimpleGeos(trimGeos), crewTrimMat));
      m.add(new THREE.Mesh(mergeSimpleGeos(whiteGeos), crewWhiteMat));
      m.add(new THREE.Mesh(mergeSimpleGeos(helmGeos), crewHelmetMat));
      m.add(new THREE.Mesh(mergeSimpleGeos(visorGeos), crewVisorMat));
      m.add(new THREE.Mesh(mergeSimpleGeos(metalGeos), crewMetalMat));

      if (isLollipop) {
        const stickGroup = new THREE.Group();
        stickGroup.name = "Pit lollipop arm";
        stickGroup.userData.dynamicTransform = true;
        stickGroup.position.set(0.22, 1.25, 0.14);
        // Carbon-fiber pole + aluminum paddle yoke struts
        const poleGeos = [
          makeStrutGeo(0, -0.10, 0.08, 0, 0.96, 1.12, 0.022, 8),
          makeStrutGeo(0, 0.78, 0.94, -0.18, 1.04, 1.16, 0.014, 6),
          makeStrutGeo(0, 0.78, 0.94, 0.18, 1.04, 1.16, 0.014, 6),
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
        const paddleRim = new THREE.Mesh(
          new THREE.CylinderGeometry(0.285, 0.285, 0.032, 20).rotateX(Math.PI * 0.5),
          steelDark,
        );
        paddleRim.position.set(0, 1.08, 1.18);
        stickGroup.add(paddleRim);
        const signFront = new THREE.Mesh(
          new THREE.CircleGeometry(0.275, 20),
          new THREE.MeshStandardMaterial({ map: lolStopTex, emissive: 0x2a1414, emissiveIntensity: 0.42, roughness: 0.30 }),
        );
        signFront.position.set(0, 1.08, 1.198);
        stickGroup.add(signFront);
        const signBack = new THREE.Mesh(
          new THREE.CircleGeometry(0.275, 20),
          new THREE.MeshStandardMaterial({ map: lolGoTex, emissive: 0x103a20, emissiveIntensity: 0.50, roughness: 0.30 }),
        );
        signBack.rotation.y = Math.PI;
        signBack.position.set(0, 1.08, 1.162);
        stickGroup.add(signBack);
        m.add(stickGroup);
      }
      return m;
    };

    // Stand mechanics neatly on garage apron edge (+garageSideX * 1.50 -> z_pg = -0.65, clear of driveable box!) and front-box lollipop position (+2.95 m forward)
    boxGroup.add(makeMechanic(garageSideX * 1.50, -1.15, -garageSideX * Math.PI * 0.5, "gunner"));
    boxGroup.add(makeMechanic(garageSideX * 1.50, 0.95, -garageSideX * Math.PI * 0.5, "gunner"));
    boxGroup.add(makeMechanic(garageSideX * 1.50, 0.0, -garageSideX * Math.PI * 0.5, "carrier"));
    const lollipopMech = makeMechanic(garageSideX * 0.90, 2.95, Math.PI, "lollipop");
    boxGroup.add(lollipopMech);

    // Compact hooded 3-lamp Overhead F1 Pit Release Light Bar at y = 2.38 m right over the front of Box #27
    // (100% clear of the 1.12 m car & visible directly through the Halo; cantilevered from garage apron side!)
    {
      const relGroup = new THREE.Group();
      relGroup.name = "Pit box 27 release lights";
      const barY = 2.38;
      const barZ = 1.92;
      const postX = garageSideX * 1.74;
      // Slim garage-side vertical stanchion + horizontal cantilever boom + hooded 3-pod traffic light bar
      const housingGeos = [
        makeBoxPart(0.068, 2.52, 0.068, postX, 1.26, barZ),
        makeBoxPart(Math.abs(postX) + 0.16, 0.060, 0.062, postX * 0.5, barY + 0.11, barZ),
        makeStrutGeo(postX, 2.02, barZ, postX * 0.52, barY + 0.09, barZ, 0.018, 6),
        // Matte-carbon anodized 3-pod lamp housing bezel centered cleanly over car nose (x = 0)
        makeBoxPart(0.76, 0.19, 0.15, 0, barY, barZ),
      ];
      const lampOffsets = [-0.23, 0.0, 0.23];
      for (let li = 0; li < lampOffsets.length; li++) {
        const lx = lampOffsets[li];
        // Recessed cylindrical anti-glare sun-visor hood around each lamp facing -Z (toward stopped driver)
        const hood = new THREE.CylinderGeometry(0.072, 0.074, 0.11, 16, 1, true);
        hood.rotateX(Math.PI * 0.5);
        hood.translate(lx, barY, barZ - 0.105);
        housingGeos.push(hood);
      }
      relGroup.add(new THREE.Mesh(mergeSimpleGeos(housingGeos), steelDark));

      const makeReleaseLampMat = (baseHex, emHex) =>
        new THREE.MeshStandardMaterial({
          color: baseHex,
          emissive: new THREE.Color(emHex),
          emissiveIntensity: 0.05,
          roughness: 0.18,
          metalness: 0.10,
        });
      const redLampMat = makeReleaseLampMat(0x280606, 0xff2218);
      const amberLampMat = makeReleaseLampMat(0x2c1b04, 0xffb41a);
      const greenLampMat = makeReleaseLampMat(0x062814, 0x18f472);
      const lensGeo = new THREE.CircleGeometry(0.062, 18);
      lensGeo.rotateY(Math.PI); // face -Z directly into driver cockpit & Halo sightline
      const lampMats = [redLampMat, amberLampMat, greenLampMat];
      const lampNames = ["Pit release red lamp", "Pit release amber lamp", "Pit release green lamp"];
      for (let li = 0; li < 3; li++) {
        const lens = new THREE.Mesh(lensGeo, lampMats[li]);
        lens.name = lampNames[li];
        lens.position.set(lampOffsets[li], barY, barZ - 0.078);
        lens.layers.enable(REFLECT_CAR_LAYER);
        relGroup.add(lens);
      }
      boxGroup.add(relGroup);
      group.userData.releaseLights = { redMat: redLampMat, amberMat: amberLampMat, greenMat: greenLampMat };
    }

    group.userData.lollipopArm = lollipopMech.getObjectByName("Pit lollipop arm");
    group.add(boxGroup);
  }

  return group;
}

// =============================================================================
// 3. RV & HILLSIDE CAMPGROUNDS (Motorhomes, Trailers, Awnings, Decks, Flags, BBQ Smoke)
// =============================================================================

function buildRVCampgrounds(layout, windUniform) {
  const camps = layout.raceDaySites?.rvCamps || [];
  const group = new THREE.Group();
  group.name = "RV campgrounds";
  if (!camps.length) return group;

  const sampleH = layout.sampleGroundHeight;
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();

  // Flatten all coaches across all campgrounds into clean batched InstancedMeshes!
  const allCoaches = [];
  for (const camp of camps) {
    for (const c of camp.coaches) {
      allCoaches.push({ ...c, camp });
    }
  }
  const nC = allCoaches.length;
  if (!nC) return group;

  // 3a. Class-A Motorhome & Travel Trailer Coach Hull (beveled roof + deep skirt + tinted panoramic windows)
  const coachParts = [];
  // Deep foundation undercarriage plinth so uneven hillsides NEVER show air gaps!
  const skirt = new THREE.BoxGeometry(2.38, 0.95, 7.6);
  skirt.translate(0, 0.10, 0);
  coachParts.push(colorizeGeo(skirt, 0x242830));
  // Main coach cabin
  const hull = new THREE.BoxGeometry(2.50, 2.38, 8.2);
  hull.translate(0, 1.72, 0);
  coachParts.push(colorizeGeo(hull, 0xffffff));
  // Aerodynamic rounded roof cap
  const roof = new THREE.BoxGeometry(2.34, 0.24, 7.8);
  roof.translate(0, 3.00, 0);
  coachParts.push(colorizeGeo(roof, 0xeaeef2));
  // Dual rooftop AC units
  for (const az of [-1.6, 1.8]) {
    const ac = new THREE.BoxGeometry(0.92, 0.28, 1.05);
    ac.translate(0, 3.24, az);
    coachParts.push(colorizeGeo(ac, 0xd8dee4));
  }
  // 4 rubber coach wheels
  for (const wx of [-1.22, 1.22]) {
    for (const wz of [-2.45, 2.35]) {
      const wheel = new THREE.CylinderGeometry(0.46, 0.46, 0.28, 10);
      wheel.rotateZ(Math.PI * 0.5);
      wheel.translate(wx, 0.44, wz);
      coachParts.push(colorizeGeo(wheel, 0x1c1e22));
    }
  }
  const coachGeo = mergeSimpleGeos(coachParts);
  const coachTex = makeCanvasTexture(256, 128, (ctx, w, h) => {
    ctx.fillStyle = "#f4f2ec";
    ctx.fillRect(0, 0, w, h);
    // Classic motorsport motorhome side swoop stripes!
    ctx.fillStyle = "#263244";
    ctx.fillRect(0, h * 0.56, w, h * 0.14);
    ctx.fillStyle = "#d43828";
    ctx.fillRect(0, h * 0.72, w, h * 0.08);
    ctx.fillStyle = "#e6a824";
    ctx.fillRect(0, h * 0.50, w, h * 0.04);
  });
  const coachMat = new THREE.MeshStandardMaterial({
    map: coachTex,
    roughness: 0.42,
    metalness: 0.12,
    vertexColors: true,
  });

  // Sleek dark tinted panoramic windshield + coach windows with subtle warm interior glow
  const winParts = [];
  const frontWin = new THREE.BoxGeometry(2.26, 0.96, 0.10);
  frontWin.translate(0, 2.02, 4.11);
  winParts.push(frontWin);
  for (const sx of [-1.26, 1.26]) {
    for (const wz of [-2.2, 0.0, 2.0]) {
      const sw = new THREE.BoxGeometry(0.08, 0.72, 1.48);
      sw.translate(sx, 2.04, wz);
      winParts.push(sw);
    }
  }
  const winGeo = mergeSimpleGeos(winParts);
  const winTex = makeCanvasTexture(128, 64, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, "#0c1420");
    g.addColorStop(0.6, "#172434");
    g.addColorStop(1, "#2a2826");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    // Crisp dark window bezel + subtle interior warm cabin band near bottom
    ctx.strokeStyle = "#080b10";
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, w - 6, h - 6);
    ctx.fillStyle = "rgba(255, 194, 110, 0.28)";
    ctx.fillRect(10, h * 0.56, w - 20, h * 0.30);
  });
  const winMat = new THREE.MeshStandardMaterial({
    map: winTex,
    color: 0xffffff,
    emissive: new THREE.Color(0xffb454),
    emissiveMap: winTex,
    emissiveIntensity: 0.24,
    roughness: 0.09,
    metalness: 0.84,
  });

  // Striped extended fabric awning + aluminum poles on the track-facing side (with subtle GPU cloth wind-ripple!)
  const awningParts = [];
  const canopy = new THREE.BoxGeometry(2.45, 0.06, 5.2, 6, 1, 10);
  canopy.rotateZ(0.18);
  canopy.translate(2.40, 2.52, -0.2);
  awningParts.push(canopy);
  for (const pz of [-2.55, 2.15]) {
    const pole = new THREE.CylinderGeometry(0.032, 0.032, 2.75, 6);
    pole.translate(3.52, 1.05, pz);
    awningParts.push(pole);
  }
  const awningGeo = mergeSimpleGeos(awningParts);
  const awningTex = makeCanvasTexture(128, 128, (ctx, w, h) => {
    for (let s = 0; s < 8; s++) {
      ctx.fillStyle = s % 2 === 0 ? "#e6e8ec" : "#2b4a6e";
      ctx.fillRect(0, (s * h) / 8, w, h / 8 + 1);
    }
  });
  const awningMat = new THREE.MeshStandardMaterial({ map: awningTex, roughness: 0.84, side: THREE.DoubleSide });
  awningMat.userData.hasAtmo = true;
  awningMat.customProgramCacheKey = () => "ApexCampAwningWave2026_v1";
  awningMat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windUniform;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uWindTime;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
float awMask = smoothstep(2.15, 2.38, position.y) * smoothstep(1.30, 3.45, position.x);
float awPh = uWindTime * 4.2 + position.z * 1.45 + instanceMatrix[3].x * 0.19;
transformed.y += sin(awPh) * 0.035 * awMask;`);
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

  // Warm dusk/night camp string light bulbs along the awning outer rim (emissive PBR, ZERO PointLight!)
  const bulbParts = [];
  for (let b = 0; b < 7; b++) {
    const bulb = new THREE.SphereGeometry(0.07, 6, 5);
    const bz = -2.4 + (b / 6) * 4.4;
    const droop = Math.sin((b / 6) * Math.PI) * 0.12;
    bulb.translate(3.50, 2.24 - droop, bz);
    bulbParts.push(bulb);
  }
  const bulbGeo = mergeSimpleGeos(bulbParts);
  const bulbMat = new THREE.MeshStandardMaterial({
    color: 0xffe4a0,
    emissive: new THREE.Color(0xffa830),
    emissiveIntensity: 1.6,
    roughness: 0.25,
  });

  // Camp setup under awning: wooden picnic table + 2 folding camp chairs + kettle BBQ grill!
  const propParts = [];
  const tblTop = new THREE.BoxGeometry(0.95, 0.07, 1.85);
  tblTop.translate(2.45, 0.74, -0.35);
  propParts.push(colorizeGeo(tblTop, 0x8a5e3b));
  for (const bx of [1.75, 3.15]) {
    const bench = new THREE.BoxGeometry(0.32, 0.06, 1.80);
    bench.translate(bx, 0.44, -0.35);
    propParts.push(colorizeGeo(bench, 0x7a5232));
  }
  for (const lz of [-1.05, 0.35]) {
    const leg = new THREE.BoxGeometry(1.45, 0.74, 0.09);
    leg.translate(2.45, 0.36, lz);
    propParts.push(colorizeGeo(leg, 0x5c3e26));
  }
  // 2 folding camp chairs facing track
  for (const cz of [1.45, 2.25]) {
    const seat = new THREE.BoxGeometry(0.55, 0.06, 0.52);
    seat.translate(2.95, 0.44, cz);
    propParts.push(colorizeGeo(seat, 0xc82a24));
    const back = new THREE.BoxGeometry(0.06, 0.56, 0.52);
    back.translate(2.68, 0.72, cz);
    propParts.push(colorizeGeo(back, 0xc82a24));
  }
  // Kettle BBQ grill (black dome + tripod legs)
  const grillBowl = new THREE.SphereGeometry(0.32, 8, 6);
  grillBowl.translate(3.55, 0.76, -1.95);
  propParts.push(colorizeGeo(grillBowl, 0x1a1e24));
  const grillLeg = new THREE.CylinderGeometry(0.05, 0.22, 0.68, 6);
  grillLeg.translate(3.55, 0.34, -1.95);
  propParts.push(colorizeGeo(grillLeg, 0x565c66));
  const propGeo = mergeSimpleGeos(propParts);
  const propMat = new THREE.MeshStandardMaterial({ roughness: 0.78, metalness: 0.08, vertexColors: true });

  const COACH_TINTS = [0xffffff, 0xf2ece0, 0xe8eef4, 0xf6e6d8, 0xe4eee6, 0xedeaf4];
  const AWNING_TINTS = [0xffffff, 0xffe4d6, 0xd8ecff, 0xfff0cc, 0xdcf4e4, 0xf4dcdf];

  const coachMesh = new THREE.InstancedMesh(coachGeo, coachMat, nC);
  coachMesh.name = "RV motorhomes";
  coachMesh.castShadow = true;
  coachMesh.receiveShadow = true;
  const winMesh = new THREE.InstancedMesh(winGeo, winMat, nC);
  winMesh.name = "RV motorhome windows";
  const awningMesh = new THREE.InstancedMesh(awningGeo, awningMat, nC);
  awningMesh.name = "RV camp awnings";
  awningMesh.castShadow = true;
  const bulbMesh = new THREE.InstancedMesh(bulbGeo, bulbMat, nC);
  bulbMesh.name = "RV string lights";
  const propMesh = new THREE.InstancedMesh(propGeo, propMat, nC);
  propMesh.name = "RV camp furniture & grills";
  propMesh.castShadow = true;

  // Separate arrays for rooftop viewing decks, tow pickups, camp flags & BBQ smoke wisps!
  const deckCoaches = [];
  const truckCoaches = [];
  const flagCoords = [];
  const smokeCoords = [];

  for (let i = 0; i < nC; i++) {
    const c = allCoaches[i];
    // Orient coach roughly perpendicular to track so side awning (+X) faces the racing action!
    const coachYaw = c.yaw - Math.PI * 0.5;
    const lenScale = c.isClassA ? 1.0 : 0.78;
    const hScale = c.isClassA ? 1.0 : 0.88;
    const gy = sampleH(c.pos[0], c.pos[2]);
    dummy.position.set(c.pos[0], gy, c.pos[2]);
    dummy.rotation.set(0, coachYaw, 0);
    dummy.scale.set(1, hScale, lenScale);
    dummy.updateMatrix();
    coachMesh.setMatrixAt(i, dummy.matrix);
    winMesh.setMatrixAt(i, dummy.matrix);
    col.setHex(COACH_TINTS[c.paletteIdx % COACH_TINTS.length]);
    coachMesh.setColorAt(i, col);

    dummy.scale.set(1, 1, lenScale);
    dummy.updateMatrix();
    awningMesh.setMatrixAt(i, dummy.matrix);
    bulbMesh.setMatrixAt(i, dummy.matrix);
    propMesh.setMatrixAt(i, dummy.matrix);
    col.setHex(AWNING_TINTS[c.paletteIdx % AWNING_TINTS.length]);
    awningMesh.setColorAt(i, col);

    if (c.hasRoofDeck) deckCoaches.push({ x: c.pos[0], y: gy, z: c.pos[2], yaw: coachYaw });
    if (c.hasTruck) truckCoaches.push({ x: c.pos[0], y: gy, z: c.pos[2], yaw: coachYaw, paletteIdx: c.paletteIdx });

    // Tall camp flagpole & BBQ smoke emitter near awning corner
    const cosY = Math.cos(coachYaw), sinY = Math.sin(coachYaw);
    const fx = c.pos[0] + cosY * 3.85 + sinY * 2.55;
    const fz = c.pos[2] - sinY * 3.85 + cosY * 2.55;
    flagCoords.push({ x: fx, y: sampleH(fx, fz), z: fz, yaw: coachYaw, idx: i });

    const sx = c.pos[0] + cosY * 3.55 - sinY * 1.95 * lenScale;
    const sz = c.pos[2] - sinY * 3.55 - cosY * 1.95 * lenScale;
    smokeCoords.push({ x: sx, y: sampleH(sx, sz) + 1.05, z: sz, phase: (i * 0.37) % 1.0 });
  }
  if (coachMesh.instanceColor) coachMesh.instanceColor.needsUpdate = true;
  if (awningMesh.instanceColor) awningMesh.instanceColor.needsUpdate = true;
  group.add(finalizeInstanced(coachMesh, 1.5));
  group.add(finalizeInstanced(winMesh, 1.5));
  group.add(finalizeInstanced(awningMesh, 1.5));
  group.add(finalizeInstanced(bulbMesh, 1.5));
  group.add(finalizeInstanced(propMesh, 1.5));

  // 3b. Rooftop Viewing Decks with Safety Rails & Cheering Rooftop Campers!
  if (deckCoaches.length) {
    const deckParts = [];
    const railCol = 0xd8dce2;
    const deckFloor = new THREE.BoxGeometry(2.22, 0.08, 4.4);
    deckFloor.translate(0, 3.16, -0.3);
    deckParts.push(colorizeGeo(deckFloor, 0x3b424c));
    for (const rx of [-1.06, 1.06]) {
      const topRail = new THREE.BoxGeometry(0.05, 0.05, 4.35);
      topRail.translate(rx, 4.02, -0.3);
      deckParts.push(colorizeGeo(topRail, railCol));
      for (const rz of [-2.4, -0.3, 1.8]) {
        const post = new THREE.BoxGeometry(0.05, 0.88, 0.05);
        post.translate(rx, 3.60, rz);
        deckParts.push(colorizeGeo(post, railCol));
      }
    }
    // 2 anatomically proportioned race-day spectators standing on the viewing deck watching the track (+X)
    // (head, neck, tapered team jacket torso, shoulders/arms, trousers/shoes, peaked race cap — natural muted tones!)
    const roofSpecProfiles = [
      { x: 0.62, z: -1.05, jacket: 0x22334a, pants: 0x252b34, skin: 0xd9a888, cap: 0xdcdad2, raiseRight: false },
      { x: 0.56, z: 0.78, jacket: 0x862220, pants: 0x2e333c, skin: 0xc48b68, cap: 0x222934, raiseRight: true },
    ];
    for (let s = 0; s < roofSpecProfiles.length; s++) {
      const sp = roofSpecProfiles[s];
      const by = 3.20; // top surface of deck floor
      // Grounded shoes & slightly staggered natural legs (hip -> knee -> ankle)
      for (const lz of [-0.095, 0.095]) {
        const legStr = lz > 0 ? 0.03 : -0.02;
        const shoe = new THREE.BoxGeometry(0.22, 0.068, 0.095);
        shoe.translate(sp.x + 0.03 + legStr, by + 0.034, sp.z + lz);
        deckParts.push(colorizeGeo(shoe, 0x1a1d22));
        const calf = new THREE.CylinderGeometry(0.056, 0.044, 0.40, 8);
        calf.translate(sp.x + legStr, by + 0.25, sp.z + lz);
        deckParts.push(colorizeGeo(calf, sp.pants));
        const thigh = new THREE.CylinderGeometry(0.072, 0.058, 0.42, 8);
        thigh.translate(sp.x + legStr * 0.5, by + 0.64, sp.z + lz);
        deckParts.push(colorizeGeo(thigh, sp.pants));
      }
      // Pelvis / belt band
      const hips = new THREE.CylinderGeometry(0.142, 0.146, 0.15, 10);
      hips.scale(0.76, 1.0, 1.08);
      hips.translate(sp.x, by + 0.87, sp.z);
      deckParts.push(colorizeGeo(hips, sp.pants));
      // Tapered athletic torso / motorsport team jacket (broader shoulders tapering to waist)
      const torso = new THREE.CylinderGeometry(0.185, 0.138, 0.50, 10);
      torso.scale(0.68, 1.0, 1.12);
      torso.translate(sp.x, by + 1.18, sp.z);
      deckParts.push(colorizeGeo(torso, sp.jacket));
      // Subtle jacket collar & shoulders
      const collar = new THREE.CylinderGeometry(0.074, 0.092, 0.065, 8);
      collar.translate(sp.x, by + 1.44, sp.z);
      deckParts.push(colorizeGeo(collar, 0x1c222b));
      for (const side of [-1, 1]) {
        const shZ = sp.z + side * 0.21;
        const sh = new THREE.SphereGeometry(0.062, 8, 6);
        sh.translate(sp.x, by + 1.37, shZ);
        deckParts.push(colorizeGeo(sh, sp.jacket));
        if (sp.raiseRight && side > 0) {
          // One arm casually raised waving/cheering toward track
          deckParts.push(colorizeGeo(makeStrutGeo(sp.x, by + 1.36, shZ, sp.x + 0.16, by + 1.48, shZ + 0.08, 0.045, 7), sp.jacket));
          deckParts.push(colorizeGeo(makeStrutGeo(sp.x + 0.16, by + 1.48, shZ + 0.08, sp.x + 0.24, by + 1.66, shZ + 0.04, 0.036, 7), sp.jacket));
          const hand = new THREE.SphereGeometry(0.040, 7, 5);
          hand.translate(sp.x + 0.25, by + 1.69, shZ + 0.04);
          deckParts.push(colorizeGeo(hand, sp.skin));
        } else {
          // Relaxed upper arm + forearm resting forward toward deck safety rail (+X)
          deckParts.push(colorizeGeo(makeStrutGeo(sp.x, by + 1.36, shZ, sp.x + 0.14, by + 1.12, shZ + side * 0.02, 0.046, 7), sp.jacket));
          deckParts.push(colorizeGeo(makeStrutGeo(sp.x + 0.14, by + 1.12, shZ + side * 0.02, sp.x + 0.36, by + 0.90, shZ - side * 0.04, 0.036, 7), sp.jacket));
          const hand = new THREE.SphereGeometry(0.038, 7, 5);
          hand.translate(sp.x + 0.38, by + 0.88, shZ - side * 0.04);
          deckParts.push(colorizeGeo(hand, sp.skin));
        }
      }
      // Anatomical neck, sculpted oval head, and peaked race-day cap facing track (+X)
      const neck = new THREE.CylinderGeometry(0.046, 0.052, 0.085, 8);
      neck.translate(sp.x + 0.01, by + 1.49, sp.z);
      deckParts.push(colorizeGeo(neck, sp.skin));
      const hd = new THREE.SphereGeometry(0.102, 10, 8);
      hd.scale(0.92, 1.08, 0.86);
      hd.translate(sp.x + 0.02, by + 1.61, sp.z);
      deckParts.push(colorizeGeo(hd, sp.skin));
      const capCrown = new THREE.SphereGeometry(0.106, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.56);
      capCrown.scale(0.96, 0.92, 0.90);
      capCrown.translate(sp.x + 0.015, by + 1.635, sp.z);
      deckParts.push(colorizeGeo(capCrown, sp.cap));
      const capBrim = new THREE.BoxGeometry(0.11, 0.016, 0.13);
      capBrim.rotateZ(-0.10);
      capBrim.translate(sp.x + 0.105, by + 1.645, sp.z);
      deckParts.push(colorizeGeo(capBrim, sp.cap));
    }
    const deckGeo = mergeSimpleGeos(deckParts);
    const deckMat = new THREE.MeshStandardMaterial({ roughness: 0.65, metalness: 0.18, vertexColors: true });
    const deckMesh = new THREE.InstancedMesh(deckGeo, deckMat, deckCoaches.length);
    deckMesh.name = "RV rooftop viewing decks";
    deckMesh.castShadow = true;
    for (let i = 0; i < deckCoaches.length; i++) {
      const d = deckCoaches[i];
      dummy.position.set(d.x, d.y, d.z);
      dummy.rotation.set(0, d.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      deckMesh.setMatrixAt(i, dummy.matrix);
    }
    group.add(finalizeInstanced(deckMesh, 1.0));
  }

  // 3c. Tow Pickups / SUVs parked beside camp coaches!
  if (truckCoaches.length) {
    const trParts = [];
    const trBody = new THREE.BoxGeometry(1.96, 0.92, 5.15);
    trBody.translate(0, 0.86, 0);
    trParts.push(colorizeGeo(trBody, 0xffffff));
    const trCab = new THREE.BoxGeometry(1.86, 0.72, 2.25);
    trCab.translate(0, 1.64, 0.35);
    trParts.push(colorizeGeo(trCab, 0xd8e0ea));
    for (const wx of [-0.94, 0.94]) {
      for (const wz of [-1.55, 1.55]) {
        const w = new THREE.CylinderGeometry(0.40, 0.40, 0.26, 9);
        w.rotateZ(Math.PI * 0.5);
        w.translate(wx, 0.40, wz);
        trParts.push(colorizeGeo(w, 0x1c1e22));
      }
    }
    const trGeo = mergeSimpleGeos(trParts);
    const trMat = new THREE.MeshStandardMaterial({ roughness: 0.38, metalness: 0.32, vertexColors: true });
    const trMesh = new THREE.InstancedMesh(trGeo, trMat, truckCoaches.length);
    trMesh.name = "RV tow pickups";
    trMesh.castShadow = true;
    const TR_COLORS = [0x264b84, 0xb62824, 0x323842, 0xd8dce2, 0x2d5e42, 0xc87424];
    for (let i = 0; i < truckCoaches.length; i++) {
      const t = truckCoaches[i];
      const cosY = Math.cos(t.yaw), sinY = Math.sin(t.yaw);
      const px = t.x - cosY * 3.1 + sinY * 1.4;
      const pz = t.z + sinY * 3.1 + cosY * 1.4;
      dummy.position.set(px, sampleH(px, pz), pz);
      dummy.rotation.set(0, t.yaw + 0.14, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      trMesh.setMatrixAt(i, dummy.matrix);
      col.setHex(TR_COLORS[t.paletteIdx % TR_COLORS.length]);
      trMesh.setColorAt(i, col);
    }
    if (trMesh.instanceColor) trMesh.instanceColor.needsUpdate = true;
    group.add(finalizeInstanced(trMesh, 1.0));
  }

  // 3d. Tall Fluttering RV Camp Flags (crisp racing-stripe & checkered pennant texture + GPU wind wave!)
  const flagPoleGeo = new THREE.CylinderGeometry(0.032, 0.042, 6.2, 6);
  flagPoleGeo.translate(0, 2.8, 0);
  const flagPoleMat = new THREE.MeshStandardMaterial({ color: 0xc8cfd8, roughness: 0.38, metalness: 0.72 });
  const flagPoleMesh = new THREE.InstancedMesh(flagPoleGeo, flagPoleMat, flagCoords.length);
  flagPoleMesh.name = "RV camp flagpoles";

  const campFlagTex = makeCanvasTexture(256, 128, (ctx, w, h) => {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    // Bold racing chevron / horizontal motorsport stripes + checkered hoist edge
    ctx.fillStyle = "#d4d8de";
    ctx.fillRect(0, h * 0.38, w, h * 0.24);
    ctx.fillStyle = "#181c22";
    ctx.fillRect(0, h * 0.44, w, h * 0.12);
    const sq = 16;
    for (let y = 0; y < h; y += sq) {
      for (let x = 0; x < sq * 3; x += sq) {
        ctx.fillStyle = ((x / sq + y / sq) % 2 === 0) ? "#141820" : "#f4f6fa";
        ctx.fillRect(x, y, sq, sq);
      }
    }
  });
  const clothGeo = new THREE.PlaneGeometry(1.55, 0.92, 14, 5);
  clothGeo.translate(0.78, 5.42, 0);
  const clothMat = new THREE.MeshStandardMaterial({ map: campFlagTex, roughness: 0.76, side: THREE.DoubleSide });
  clothMat.userData.hasAtmo = true;
  clothMat.customProgramCacheKey = () => "ApexCampFlagWave2026_v1";
  clothMat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windUniform;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uWindTime;\nvarying float vCampFlagFold;")
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
float cfU = clamp(position.x / 1.55, 0.0, 1.0);
float cfV = clamp((position.y - 4.96) / 0.92, 0.0, 1.0);
float cfSeed = instanceMatrix[3].x * 0.21 + instanceMatrix[3].z * 0.17;
float cfPh = uWindTime * 6.8 - cfU * 6.4 + cfSeed;
float cfPh2 = uWindTime * 11.4 - cfU * 11.8 + cfV * 2.4 + cfSeed * 1.6;
float cfFlex = cfU * (0.35 + 0.65 * cfU);
float cfDzDu = (-cos(cfPh) * 6.4 * 0.21 - cos(cfPh2) * 11.8 * 0.068) * cfFlex / 1.55;
float cfDzDv = (cos(cfPh2) * 2.4 * 0.068) * cfFlex / 0.92;
objectNormal = normalize(vec3(-cfDzDu, -cfDzDv, 1.0));`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
float cfW1 = sin(cfPh) * 0.21;
float cfW2 = sin(cfPh2) * 0.068;
float cfDisp = (cfW1 + cfW2) * cfFlex;
vCampFlagFold = clamp(0.5 + cfDzDu * 0.45, 0.0, 1.0);
transformed.z += cfDisp;
transformed.y += cos(cfPh * 0.85) * 0.125 * cfFlex - 0.11 * cfFlex * cfU;
transformed.x -= abs(cfDisp) * 0.16 * cfFlex;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vCampFlagFold;")
      .replace("#include <color_fragment>", `#include <color_fragment>
diffuseColor.rgb *= (0.62 + 0.50 * vCampFlagFold);`);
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
  const clothMesh = new THREE.InstancedMesh(clothGeo, clothMat, flagCoords.length);
  clothMesh.name = "RV camp flags";
  const FLAG_COLS = [0xb62824, 0x224a84, 0xc88e24, 0x24784a, 0xe4e8ee, 0xb84c20];
  for (let i = 0; i < flagCoords.length; i++) {
    const f = flagCoords[i];
    dummy.position.set(f.x, f.y, f.z);
    dummy.rotation.set(0, 0.62, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    flagPoleMesh.setMatrixAt(i, dummy.matrix);
    clothMesh.setMatrixAt(i, dummy.matrix);
    col.setHex(FLAG_COLS[i % FLAG_COLS.length]);
    clothMesh.setColorAt(i, col);
  }
  if (clothMesh.instanceColor) clothMesh.instanceColor.needsUpdate = true;
  group.add(finalizeInstanced(flagPoleMesh, 0.5));
  group.add(finalizeInstanced(clothMesh, 1.2));

  // 3e. GPU-Animated Organic Turbulent FBM BBQ Grill Smoke Wisps (sun-lit + curly dissolve!)
  const wispCount = smokeCoords.length * 4;
  const puffA = new THREE.PlaneGeometry(1.05, 1.05);
  const puffB = new THREE.PlaneGeometry(1.05, 1.05);
  puffB.rotateY(Math.PI * 0.5);
  const wispGeo = mergeSimpleGeos([puffA, puffB]);
  const wispPhase = new Float32Array(wispCount);
  const smokeTex = makeCanvasTexture(128, 128, (ctx, w, h) => {
    const img = ctx.createImageData(w, h);
    const prng = makePrng(0x5b09c3a1);
    const G = 16;
    const grid = new Float32Array(G * G);
    for (let i = 0; i < G * G; i++) grid[i] = prng();
    const sGrid = (x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y);
      const xf = x - xi, yf = y - yi;
      const ux = xf * xf * (3 - 2 * xf), uy = yf * yf * (3 - 2 * yf);
      const x0 = ((xi % G) + G) % G, x1 = (x0 + 1) % G;
      const y0 = ((yi % G) + G) % G, y1 = (y0 + 1) % G;
      return (grid[y0 * G + x0] * (1 - ux) + grid[y0 * G + x1] * ux) * (1 - uy) +
             (grid[y1 * G + x0] * (1 - ux) + grid[y1 * G + x1] * ux) * uy;
    };
    const fbm = (x, y) => {
      let v = 0, a = 0.5, f = 2.4;
      for (let o = 0; o < 4; o++) { v += a * sGrid(x * f + o * 3.1, y * f - o * 1.9); f *= 2.02; a *= 0.5; }
      return v;
    };
    for (let y = 0; y < h; y++) {
      const ny = (y / (h - 1)) * 2 - 1;
      for (let x = 0; x < w; x++) {
        const nx = (x / (w - 1)) * 2 - 1;
        const n1 = fbm(x / w, y / h);
        const n2 = fbm(x / w + (n1 - 0.5) * 0.35, y / h - (n1 - 0.5) * 0.35);
        const r = Math.hypot(nx + (n1 - 0.5) * 0.25, ny + (n2 - 0.5) * 0.25);
        const env = Math.pow(Math.max(0, 1 - r), 1.85);
        const density = Math.min(1, env * Math.max(0, (n2 - 0.24) * 1.65));
        const lit = Math.round((0.76 + (0.5 - ny * 0.5) * 0.22) * 255);
        const o = (y * w + x) * 4;
        img.data[o] = Math.min(255, lit);
        img.data[o + 1] = Math.min(255, lit);
        img.data[o + 2] = Math.min(255, Math.round(lit * 1.03));
        img.data[o + 3] = Math.round(density * 220);
      }
    }
    ctx.putImageData(img, 0, 0);
  });
  const wispMat = new THREE.MeshBasicMaterial({
    map: smokeTex,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  wispMat.customProgramCacheKey = () => "ApexBbqSmokeRise2026_v3";
  wispMat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windUniform;
    shader.uniforms.uSunGlowColor = WORLD_ATMO.uSunGlowColor;
    shader.uniforms.uSkyHorizonColor = WORLD_ATMO.uSkyHorizonColor;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uWindTime;\nattribute float aSmokePhase;\nvarying float vSmokeFade;\nvarying float vSmokeLife;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
float life = fract(uWindTime * 0.20 + aSmokePhase);
float grow = (0.42 + life * 1.65) * (1.0 - smoothstep(0.75, 1.0, life));
vSmokeLife = life;
vSmokeFade = smoothstep(0.0, 0.14, life) * (1.0 - smoothstep(0.52, 1.0, life));
transformed *= grow;
transformed.y += life * 4.2;
transformed.x += sin(life * 5.2 + aSmokePhase * 19.0) * 0.56 * life + life * 0.95;
transformed.z += cos(life * 4.1 + aSmokePhase * 13.0) * 0.42 * life;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uSunGlowColor;\nuniform vec3 uSkyHorizonColor;\nvarying float vSmokeFade;\nvarying float vSmokeLife;")
      .replace("#include <dithering_fragment>", `
float bbqErode = smoothstep(vSmokeLife * 0.55, vSmokeLife * 0.55 + 0.32, gl_FragColor.a);
gl_FragColor.rgb *= mix(uSkyHorizonColor, uSunGlowColor, 0.35) * 0.85 + vec3(0.18);
gl_FragColor.a *= vSmokeFade * (0.35 + 0.65 * bbqErode);
#include <dithering_fragment>`);
  };
  wispGeo.setAttribute("aSmokePhase", new THREE.InstancedBufferAttribute(wispPhase, 1));
  const wispMesh = new THREE.InstancedMesh(wispGeo, wispMat, wispCount);
  wispMesh.name = "RV BBQ smoke";
  wispMesh.userData.skipShadowCast = true;
  wispMesh.userData.skipProbe = true;
  let wi = 0;
  for (let i = 0; i < smokeCoords.length; i++) {
    const sc = smokeCoords[i];
    for (let k = 0; k < 4; k++) {
      dummy.position.set(sc.x, sc.y, sc.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      wispMesh.setMatrixAt(wi, dummy.matrix);
      wispPhase[wi] = (sc.phase + k * 0.25) % 1.0;
      wi++;
    }
  }
  group.add(finalizeInstanced(wispMesh, 5.2));

  return group;
}

// =============================================================================
// 4. FAN ZONE CONCESSION STANDS, MERCH TENTS, FOOD TRUCK & TV BROADCAST TRUCK
// =============================================================================

function buildFanZonePlaza(layout) {
  const zones = layout.raceDaySites?.fanZones || [];
  const group = new THREE.Group();
  group.name = "Fan zone plaza";
  if (!zones.length) return group;

  const sampleH = layout.sampleGroundHeight;

  const VENDOR_DEFS = [
    { name: "APEX GRILL", sub: "BURGERS · FRIES · BBQ", bg: "#b8201c", accent: "#f4b41c", dx: -7.2, dz: 3.4 },
    { name: "PIT STOP CAFE", sub: "ESPRESSO · PASTRIES", bg: "#26364e", accent: "#e8a832", dx: -2.4, dz: 3.8 },
    { name: "COLD DRINKS", sub: "DRAFT · SODA · WATER", bg: "#146e98", accent: "#56e4ff", dx: 2.4, dz: 3.8 },
    { name: "TRACK MERCH", sub: "CAPS · TEES · FLAGS", bg: "#1c2028", accent: "#ef3228", dx: 7.2, dz: 3.4 },
  ];

  // Shared materials
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xe6e8ec, roughness: 0.65, metalness: 0.08 });
  const counterMat = new THREE.MeshStandardMaterial({ color: 0x9aa4b0, roughness: 0.34, metalness: 0.62 });
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x262b32, roughness: 0.45, metalness: 0.65 });
  const plazaPadMat = new THREE.MeshStandardMaterial({
    color: 0x5c6066,
    roughness: 0.90,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });

  // Pre-build the 4 crisp vendor signage materials once
  const vendorSignMats = VENDOR_DEFS.map((vd) => {
    const tex = makeCanvasTexture(512, 128, (ctx, w, h) => {
      ctx.fillStyle = vd.bg;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = vd.accent;
      ctx.fillRect(0, 0, w, 12);
      ctx.fillRect(0, h - 12, w, 12);
      ctx.fillStyle = "#ffffff";
      ctx.font = "900 46px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(vd.name, w * 0.5, h * 0.42);
      ctx.fillStyle = vd.accent;
      ctx.font = "800 22px system-ui, sans-serif";
      ctx.fillText(vd.sub, w * 0.5, h * 0.78);
    });
    return new THREE.MeshStandardMaterial({
      map: tex,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: tex,
      emissiveIntensity: 0.48,
      roughness: 0.36,
    });
  });

  // Collect umbrella picnic tables, E-Z Up merch tents & portable restrooms for instancing!
  const picnicTransforms = [];
  const tentTransforms = [];
  const pottyTransforms = [];

  for (const fz of zones) {
    const { pos, right, fwdOut, yaw } = fz;
    const pzGroup = new THREE.Group();
    const centerY = sampleH(pos[0], pos[2]);
    pzGroup.position.set(pos[0], centerY, pos[2]);
    pzGroup.rotation.y = yaw;

    // Grounded concrete plaza apron pad (with deep buried skirt)
    const pad = new THREE.Mesh(new THREE.BoxGeometry(22.0, 0.80, 12.5), plazaPadMat);
    pad.position.set(0, -0.35, 0.4);
    pad.receiveShadow = true;
    pzGroup.add(pad);

    // 4 Trackside Concession & Merch Booths facing the concourse (-Z toward track!)
    const activeVendors = fz.kind === "primary" ? VENDOR_DEFS : [VENDOR_DEFS[0], VENDOR_DEFS[2]];
    for (let vi = 0; vi < activeVendors.length; vi++) {
      const vd = activeVendors[vi];
      const vIdx = VENDOR_DEFS.indexOf(vd);
      const vx = fz.kind === "primary" ? vd.dx : (vi === 0 ? -3.4 : 3.4);
      const vz = vd.dz;
      const booth = new THREE.Group();
      const wx = pos[0] + right[0] * vx + fwdOut[0] * vz;
      const wz = pos[2] + right[2] * vx + fwdOut[2] * vz;
      booth.position.set(vx, sampleH(wx, wz) - centerY, vz);

      // Foundation skirt + kiosk shell
      const shell = new THREE.Mesh(new THREE.BoxGeometry(4.0, 3.6, 2.5), bodyMat);
      shell.position.set(0, 1.35, 0);
      shell.castShadow = true;
      shell.receiveShadow = true;
      booth.add(shell);

      // Serving window recess + stainless counter
      const opening = new THREE.Mesh(new THREE.BoxGeometry(3.1, 1.15, 0.14), darkMetal);
      opening.position.set(0, 1.65, -1.24);
      booth.add(opening);
      const counter = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.12, 0.65), counterMat);
      counter.position.set(0, 1.06, -1.48);
      booth.add(counter);

      // Angled striped vendor awning + crisp illuminated fascia menu sign
      const awMat = new THREE.MeshStandardMaterial({ color: vd.bg, roughness: 0.72 });
      const aw = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.10, 1.25), awMat);
      aw.position.set(0, 2.52, -1.65);
      aw.rotation.x = 0.24;
      booth.add(aw);

      const signBoard = new THREE.Mesh(new THREE.BoxGeometry(4.05, 0.82, 0.14), [
        darkMetal, darkMetal, darkMetal, darkMetal, vendorSignMats[vIdx], vendorSignMats[vIdx],
      ]);
      signBoard.position.set(0, 3.32, -1.28);
      booth.add(signBoard);
      pzGroup.add(booth);
    }

    // Trackside Food Truck parked on plaza flank ("TRACKSIDE BBQ & TACOS") with painted signage & serving counter
    {
      const ft = new THREE.Group();
      const fx = -9.2, fzOff = -1.6;
      const wx = pos[0] + right[0] * fx + fwdOut[0] * fzOff;
      const wz = pos[2] + right[2] * fx + fwdOut[2] * fzOff;
      ft.position.set(fx, sampleH(wx, wz) - centerY, fzOff);
      ft.rotation.y = 0.45;
      const ftTex = makeCanvasTexture(256, 128, (ctx, w, h) => {
        ctx.fillStyle = "#e25818";
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = "#1c2028";
        ctx.fillRect(0, h * 0.68, w, h * 0.32);
        ctx.fillStyle = "#f4c424";
        ctx.fillRect(0, h * 0.60, w, h * 0.08);
        ctx.fillStyle = "#ffffff";
        ctx.font = "900 26px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("TRACKSIDE BBQ", w * 0.5, h * 0.28);
        ctx.fillStyle = "#ffe680";
        ctx.font = "700 18px system-ui, sans-serif";
        ctx.fillText("TACOS · PULLED PORK", w * 0.5, h * 0.49);
      });
      const truckBody = new THREE.Mesh(
        new THREE.BoxGeometry(2.3, 2.45, 5.6),
        new THREE.MeshStandardMaterial({ map: ftTex, roughness: 0.42, metalness: 0.14 }),
      );
      truckBody.position.y = 1.55;
      truckBody.castShadow = true;
      ft.add(truckBody);
      const serveWin = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.92, 2.5), darkMetal);
      serveWin.position.set(1.16, 1.72, -0.3);
      ft.add(serveWin);
      const hatch = new THREE.Mesh(
        new THREE.BoxGeometry(0.10, 0.95, 2.8),
        new THREE.MeshStandardMaterial({ color: 0xf4c424, roughness: 0.55 }),
      );
      hatch.position.set(1.45, 2.38, -0.3);
      hatch.rotation.z = -1.1;
      ft.add(hatch);
      const fWheelGeo = new THREE.CylinderGeometry(0.38, 0.38, 0.25, 10);
      fWheelGeo.rotateZ(Math.PI * 0.5);
      for (const wx2 of [-1.1, 1.1]) {
        for (const wz2 of [-1.7, 1.7]) {
          const wh = new THREE.Mesh(fWheelGeo, darkMetal);
          wh.position.set(wx2, 0.38, wz2);
          ft.add(wh);
        }
      }
      pzGroup.add(ft);
    }

    // TV Broadcast Satellite Uplink Truck ("APEX TV LIVE") at primary Fan Zone!
    if (fz.hasBroadcastTruck) {
      const tv = new THREE.Group();
      const tx = 9.2, tz = -1.8;
      const wx = pos[0] + right[0] * tx + fwdOut[0] * tz;
      const wz = pos[2] + right[2] * tx + fwdOut[2] * tz;
      tv.position.set(tx, sampleH(wx, wz) - centerY, tz);
      tv.rotation.y = -0.32;
      const tvTex = makeCanvasTexture(256, 128, (ctx, w, h) => {
        ctx.fillStyle = "#f2f4f8";
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = "#182438";
        ctx.fillRect(0, h * 0.62, w, h * 0.38);
        ctx.fillStyle = "#ef2e24";
        ctx.fillRect(0, h * 0.56, w, h * 0.08);
        ctx.fillStyle = "#182438";
        ctx.font = "900 34px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("APEX TV LIVE", w * 0.5, h * 0.32);
      });
      const tvBody = new THREE.Mesh(
        new THREE.BoxGeometry(2.55, 2.95, 7.8),
        new THREE.MeshStandardMaterial({ map: tvTex, roughness: 0.42, metalness: 0.16 }),
      );
      tvBody.position.y = 1.85;
      tvBody.castShadow = true;
      tv.add(tvBody);
      // Raised parabolic satellite uplink dish on roof!
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.10, 0.14, 1.35, 8), darkMetal);
      mast.position.set(0, 3.9, -1.2);
      tv.add(mast);
      const dish = new THREE.Mesh(
        new THREE.SphereGeometry(0.95, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.38),
        new THREE.MeshStandardMaterial({ color: 0xf4f6fa, roughness: 0.35, metalness: 0.25, side: THREE.DoubleSide }),
      );
      dish.position.set(0, 4.75, -1.2);
      dish.rotation.x = 2.45;
      tv.add(dish);
      pzGroup.add(tv);
    }

    // Queue umbrella picnic tables, E-Z Up team tents & portable restrooms for instancing
    for (const [px, pzOff] of [[-4.2, -1.4], [0.0, -1.6], [4.2, -1.4], [-2.1, -4.1], [2.1, -4.1]]) {
      const wx = pos[0] + right[0] * px + fwdOut[0] * pzOff;
      const wz = pos[2] + right[2] * px + fwdOut[2] * pzOff;
      picnicTransforms.push({ x: wx, y: sampleH(wx, wz), z: wz, yaw });
    }
    for (const [tx, tzOff, hex] of [[-5.8, -6.2, 0xd42620], [5.8, -6.2, 0x1e56b8]]) {
      const wx = pos[0] + right[0] * tx + fwdOut[0] * tzOff;
      const wz = pos[2] + right[2] * tx + fwdOut[2] * tzOff;
      tentTransforms.push({ x: wx, y: sampleH(wx, wz), z: wz, yaw, hex });
    }
    for (let rp = 0; rp < 4; rp++) {
      const px = -2.4 + rp * 1.45;
      const pzOff = 7.4;
      const wx = pos[0] + right[0] * px + fwdOut[0] * pzOff;
      const wz = pos[2] + right[2] * px + fwdOut[2] * pzOff;
      pottyTransforms.push({ x: wx, y: sampleH(wx, wz), z: wz, yaw });
    }

    group.add(pzGroup);
  }

  const dummy = new THREE.Object3D();
  const col = new THREE.Color();

  // Instanced Umbrella Picnic Tables
  if (picnicTransforms.length) {
    const pParts = [];
    const top = new THREE.CylinderGeometry(0.85, 0.85, 0.08, 10);
    top.translate(0, 0.76, 0);
    pParts.push(colorizeGeo(top, 0x8c623d));
    const pole = new THREE.CylinderGeometry(0.035, 0.04, 2.35, 6);
    pole.translate(0, 1.18, 0);
    pParts.push(colorizeGeo(pole, 0xc8cfd8));
    const umb = new THREE.ConeGeometry(1.42, 0.48, 10);
    umb.translate(0, 2.32, 0);
    pParts.push(colorizeGeo(umb, 0xffffff));
    const geo = mergeSimpleGeos(pParts);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.78, vertexColors: true });
    const mesh = new THREE.InstancedMesh(geo, mat, picnicTransforms.length);
    mesh.name = "Fan zone picnic umbrellas";
    mesh.castShadow = true;
    const UMB_COLS = [0xdc2824, 0x1e58b8, 0xf2a61c, 0x189c5c, 0xe8e8ec];
    for (let i = 0; i < picnicTransforms.length; i++) {
      const p = picnicTransforms[i];
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      col.setHex(UMB_COLS[i % UMB_COLS.length]);
      mesh.setColorAt(i, col);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    group.add(finalizeInstanced(mesh, 1.0));
  }

  // Instanced E-Z Up Pop-Up Team Merch Canopies
  if (tentTransforms.length) {
    const tParts = [];
    const peak = new THREE.ConeGeometry(2.35, 0.95, 4);
    peak.rotateY(Math.PI * 0.25);
    peak.translate(0, 2.85, 0);
    tParts.push(colorizeGeo(peak, 0xffffff));
    const valance = new THREE.BoxGeometry(3.25, 0.32, 3.25);
    valance.translate(0, 2.26, 0);
    tParts.push(colorizeGeo(valance, 0xf0f2f6));
    for (const lx of [-1.52, 1.52]) {
      for (const lz of [-1.52, 1.52]) {
        const leg = new THREE.CylinderGeometry(0.036, 0.036, 2.55, 6);
        leg.translate(lx, 1.15, lz);
        tParts.push(colorizeGeo(leg, 0x3a404a));
      }
    }
    const geo = mergeSimpleGeos(tParts);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.72, vertexColors: true });
    const mesh = new THREE.InstancedMesh(geo, mat, tentTransforms.length);
    mesh.name = "Fan zone merch tents";
    mesh.castShadow = true;
    for (let i = 0; i < tentTransforms.length; i++) {
      const t = tentTransforms[i];
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(0, t.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      col.setHex(t.hex);
      mesh.setColorAt(i, col);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    group.add(finalizeInstanced(mesh, 1.0));
  }

  // Instanced Race-Day Portable Restrooms (classic blue/white bank behind plaza!)
  if (pottyTransforms.length) {
    const ppParts = [];
    const box = new THREE.BoxGeometry(1.12, 2.25, 1.15);
    box.translate(0, 1.05, 0);
    ppParts.push(colorizeGeo(box, 0x1e66a8));
    const roof = new THREE.BoxGeometry(1.18, 0.14, 1.22);
    roof.translate(0, 2.22, 0);
    ppParts.push(colorizeGeo(roof, 0xe8edf2));
    const geo = mergeSimpleGeos(ppParts);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.68, vertexColors: true });
    const mesh = new THREE.InstancedMesh(geo, mat, pottyTransforms.length);
    mesh.name = "Fan zone restrooms";
    for (let i = 0; i < pottyTransforms.length; i++) {
      const p = pottyTransforms[i];
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    group.add(finalizeInstanced(mesh, 0.5));
  }

  return group;
}

// =============================================================================
// 5. TRACKSIDE OPS: GIANT LED JUMBOTRONS + FIA SAFETY/MEDICAL CAR & AMBULANCE BAY
// =============================================================================

function buildRaceDayOps(layout, track = null, venue = "APEX CIRCUIT") {
  const sites = layout.raceDaySites;
  if (!sites) return null;
  const group = new THREE.Group();
  group.name = "Race day ops";
  const sampleH = layout.sampleGroundHeight;

  // 5a. Giant Trackside LED Broadcast Jumbotrons (FIA Grade-1 hardware + outdoor SMD LED shader + live canvas)
  let jumboKit = null;
  if (sites.jumbotrons?.length) {
    jumboKit = createJumbotronKit(track, venue);

    for (let i = 0; i < sites.jumbotrons.length; i++) {
      const jb = sites.jumbotrons[i];
      const g = jumboKit.createInstance();
      const jx = jb.pos[0], jz = jb.pos[2];
      const gy = sampleH(jx, jz);
      g.position.set(jx, gy, jz);
      g.rotation.y = jb.yaw;
      group.add(g);
    }
    group.userData.updateJumbotrons = jumboKit.update;
    group.userData.jumbotronBeaconMat = jumboKit.beaconMat;
  }

  // 5b. FIA Safety / Medical Car & Race Ambulance Bay near Pit Exit
  if (sites.medicalBay) {
    const mb = sites.medicalBay;
    const medGroup = new THREE.Group();
    medGroup.name = "FIA Medical & Safety Car bay";
    const gy = sampleH(mb.pos[0], mb.pos[2]);
    medGroup.position.set(mb.pos[0], gy, mb.pos[2]);
    medGroup.rotation.y = mb.yaw;

    // Grounded concrete rescue bay pad
    const pad = new THREE.Mesh(
      new THREE.BoxGeometry(7.2, 0.7, 9.6),
      new THREE.MeshStandardMaterial({ color: 0x4d535c, roughness: 0.88 }),
    );
    pad.position.set(0, -0.30, 0);
    medGroup.add(pad);

    // Shared motorsport vehicle materials (grounded cleanly on pad top y = +0.05, zero PointLights!)
    const padTopY = 0.05;
    const tireRubberMat = new THREE.MeshStandardMaterial({ color: 0x181a1e, roughness: 0.88, metalness: 0.04 });
    const alloyRimMat = new THREE.MeshStandardMaterial({ color: 0xcfd6e0, roughness: 0.24, metalness: 0.88 });
    const carbonTrimMat = new THREE.MeshStandardMaterial({ color: 0x1c2028, roughness: 0.44, metalness: 0.32 });
    const tintedGlassMat = new THREE.MeshStandardMaterial({ color: 0x101824, roughness: 0.10, metalness: 0.88 });
    const headLedMat = new THREE.MeshStandardMaterial({ color: 0xf4f9ff, emissive: 0xd8eeff, emissiveIntensity: 1.65, roughness: 0.15 });
    const tailLedMat = new THREE.MeshStandardMaterial({ color: 0xd81818, emissive: 0xff1e18, emissiveIntensity: 1.75, roughness: 0.18 });
    const addWheelSet = (parent, xOff, zFront, zRear, rTire, wTire, rRim) => {
      const tireGeo = new THREE.CylinderGeometry(rTire, rTire, wTire, 14);
      tireGeo.rotateZ(Math.PI * 0.5);
      const rimGeo = new THREE.CylinderGeometry(rRim, rRim, wTire + 0.018, 10);
      rimGeo.rotateZ(Math.PI * 0.5);
      for (const sx of [-1, 1]) {
        for (const wz of [zFront, zRear]) {
          const tire = new THREE.Mesh(tireGeo, tireRubberMat);
          tire.position.set(sx * xOff, rTire, wz);
          tire.castShadow = true;
          parent.add(tire);
          const rim = new THREE.Mesh(rimGeo, alloyRimMat);
          rim.position.set(sx * xOff, rTire, wz);
          parent.add(rim);
        }
      }
    };

    // 1. FIA Safety Car (metallic silver GT coupe, 4 alloy wheels, slanted glass, hood, rear wing & FIA LED lightbar)
    const sc = new THREE.Group();
    sc.name = "FIA Safety Car";
    sc.position.set(-1.6, padTopY, 1.4);
    addWheelSet(sc, 0.88, 1.38, -1.36, 0.34, 0.26, 0.22);
    const scPaintMat = new THREE.MeshStandardMaterial({ color: 0xd4dae2, roughness: 0.22, metalness: 0.80 });
    const scAccentMat = new THREE.MeshStandardMaterial({ color: 0xd82020, roughness: 0.34, metalness: 0.24 });
    // Carbon front splitter, side skirts & rear diffuser
    const scSplitter = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.12, 4.62), carbonTrimMat);
    scSplitter.position.set(0, 0.24, 0.0);
    sc.add(scSplitter);
    // Main sculpted lower GT chassis
    const scBody = new THREE.Mesh(new THREE.BoxGeometry(1.90, 0.54, 4.56), scPaintMat);
    scBody.position.set(0, 0.56, 0.0);
    scBody.castShadow = true;
    sc.add(scBody);
    // Sculpted sloping front hood & nose deck
    const scHood = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.16, 1.52), scPaintMat);
    scHood.position.set(0, 0.82, 1.42);
    scHood.rotation.x = 0.085;
    sc.add(scHood);
    // Crimson FIA side livery stripes
    for (const sx of [-0.955, 0.955]) {
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.12, 3.65), scAccentMat);
      stripe.position.set(sx, 0.56, -0.05);
      sc.add(stripe);
    }
    // Sculpted GT roof + slanted tinted front windshield + slanted fastback rear glass + side windows
    const scRoof = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.10, 1.42), scPaintMat);
    scRoof.position.set(0, 1.32, -0.26);
    scRoof.castShadow = true;
    sc.add(scRoof);
    const scCabCore = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.44, 1.56), tintedGlassMat);
    scCabCore.position.set(0, 1.06, -0.26);
    sc.add(scCabCore);
    const scWindshield = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.58, 0.08), tintedGlassMat);
    scWindshield.position.set(0, 1.06, 0.68);
    scWindshield.rotation.x = -0.62;
    sc.add(scWindshield);
    const scRearGlass = new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.56, 0.08), tintedGlassMat);
    scRearGlass.position.set(0, 1.06, -1.20);
    scRearGlass.rotation.x = 0.68;
    sc.add(scRearGlass);
    // Low-drag rear GT wing on twin swan-neck pylons
    const scWing = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.06, 0.28), carbonTrimMat);
    scWing.position.set(0, 1.08, -2.06);
    sc.add(scWing);
    for (const px of [-0.52, 0.52]) {
      const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.26, 0.16), carbonTrimMat);
      pylon.position.set(px, 0.94, -2.02);
      sc.add(pylon);
    }
    // Headlight & taillight clusters
    for (const lx of [-0.66, 0.66]) {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.11, 0.06), headLedMat);
      hl.position.set(lx, 0.64, 2.28);
      sc.add(hl);
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.10, 0.06), tailLedMat);
      tl.position.set(lx, 0.68, -2.28);
      sc.add(tl);
    }
    // Aerodynamic FIA roof LED lightbar (dark central bridge + glowing amber/green LED banks)
    const scBarBase = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.07, 0.24), carbonTrimMat);
    scBarBase.position.set(0, 1.40, -0.22);
    sc.add(scBarBase);
    const scAmberMat = new THREE.MeshStandardMaterial({ color: 0xffb018, emissive: 0xff9400, emissiveIntensity: 2.1, roughness: 0.16 });
    const scGreenMat = new THREE.MeshStandardMaterial({ color: 0x24e870, emissive: 0x18e060, emissiveIntensity: 2.0, roughness: 0.16 });
    for (const bx of [-0.42, 0.42]) {
      const pod = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.11, 0.22), scAmberMat);
      pod.position.set(bx, 1.47, -0.22);
      sc.add(pod);
    }
    const scMidLed = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.11, 0.22), scGreenMat);
    scMidLed.position.set(0, 1.47, -0.22);
    sc.add(scMidLed);
    medGroup.add(sc);

    // 2. Trackside Medical Ambulance ("MEDICAL · RESCUE 1", 4 heavy wheels, sculpted cab/hood, slanted glass & LED bar)
    const amb = new THREE.Group();
    amb.name = "Trackside Medical Ambulance";
    amb.position.set(1.75, padTopY, -0.8);
    addWheelSet(amb, 0.98, 1.72, -1.62, 0.40, 0.28, 0.24);
    const ambTex = makeCanvasTexture(256, 128, (ctx, w, h) => {
      ctx.fillStyle = "#f4f6fa";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#e02420";
      ctx.fillRect(0, h * 0.56, w, h * 0.18);
      // Red cross emblem
      ctx.fillStyle = "#e02420";
      ctx.fillRect(w * 0.45, h * 0.14, w * 0.10, h * 0.34);
      ctx.fillRect(w * 0.38, h * 0.25, w * 0.24, h * 0.12);
    });
    const ambWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf2f5fa, roughness: 0.36, metalness: 0.12 });
    // Dark chassis frame & front/rear rescue bumpers
    const ambFrame = new THREE.Mesh(new THREE.BoxGeometry(2.08, 0.28, 5.42), carbonTrimMat);
    ambFrame.position.set(0, 0.42, 0.0);
    amb.add(ambFrame);
    // High-roof rear medical bay box (exact livery & rear bounds)
    const ambBox = new THREE.Mesh(
      new THREE.BoxGeometry(2.14, 1.94, 3.68),
      new THREE.MeshStandardMaterial({ map: ambTex, roughness: 0.38, metalness: 0.10 }),
    );
    ambBox.position.set(0, 1.50, -0.84);
    ambBox.castShadow = true;
    amb.add(ambBox);
    // Sculpted forward cab lower body + sloped front hood + dark grille
    const ambCabLow = new THREE.Mesh(new THREE.BoxGeometry(2.02, 0.86, 1.62), ambWhiteMat);
    ambCabLow.position.set(0, 0.94, 1.80);
    ambCabLow.castShadow = true;
    amb.add(ambCabLow);
    const ambHood = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.18, 0.86), ambWhiteMat);
    ambHood.position.set(0, 1.34, 2.22);
    ambHood.rotation.x = 0.22;
    amb.add(ambHood);
    const ambGrille = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.38, 0.08), carbonTrimMat);
    ambGrille.position.set(0, 0.92, 2.62);
    amb.add(ambGrille);
    // Slanted tinted cab windshield, side cab glass & sculpted cab roof fairing
    const ambCabTop = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.68, 0.92), ambWhiteMat);
    ambCabTop.position.set(0, 1.74, 1.46);
    amb.add(ambCabTop);
    const ambWindshield = new THREE.Mesh(new THREE.BoxGeometry(1.82, 0.72, 0.08), tintedGlassMat);
    ambWindshield.position.set(0, 1.72, 1.96);
    ambWindshield.rotation.x = -0.34;
    amb.add(ambWindshield);
    for (const sx of [-0.97, 0.97]) {
      const sideWin = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.56, 0.74), tintedGlassMat);
      sideWin.position.set(sx, 1.74, 1.50);
      amb.add(sideWin);
    }
    const ambFairing = new THREE.Mesh(new THREE.BoxGeometry(1.98, 0.34, 0.78), ambWhiteMat);
    ambFairing.position.set(0, 2.24, 1.38);
    ambFairing.rotation.x = 0.24;
    amb.add(ambFairing);
    // Glowing headlights & rear crimson taillights
    for (const lx of [-0.74, 0.74]) {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.18, 0.06), headLedMat);
      hl.position.set(lx, 0.96, 2.62);
      amb.add(hl);
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.42, 0.06), tailLedMat);
      tl.position.set(lx * 1.12, 0.98, -2.69);
      amb.add(tl);
    }
    // Glowing FIA Emergency LED lightbar atop cab brow (red/white/red banks)
    const ambBarMount = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.08, 0.28), carbonTrimMat);
    ambBarMount.position.set(0, 2.48, 1.48);
    amb.add(ambBarMount);
    const ambRedLedMat = new THREE.MeshStandardMaterial({ color: 0xff2820, emissive: 0xff1c14, emissiveIntensity: 2.2, roughness: 0.16 });
    const ambWhtLedMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xdcf0ff, emissiveIntensity: 2.0, roughness: 0.16 });
    for (const bx of [-0.50, 0.50]) {
      const led = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.14, 0.24), ambRedLedMat);
      led.position.set(bx, 2.57, 1.48);
      amb.add(led);
    }
    const ambMidLed = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.14, 0.24), ambWhtLedMat);
    ambMidLed.position.set(0, 2.57, 1.48);
    amb.add(ambMidLed);
    medGroup.add(amb);

    group.add(medGroup);
  }

  return group;
}

/** Master Race-Day World Builder called from buildAmbience(). */
export function buildRaceDayWorld(layout, windUniform, carPosUniform, crowdCheerUniform, track = null, venue = "APEX CIRCUIT") {
  const root = new THREE.Group();
  root.name = "Race day world";

  const pitBoxUniform = { value: new THREE.Vector4(0, 0, 0, 0) };

  const pedestrians = buildWalkingSpectators(layout, windUniform, carPosUniform, crowdCheerUniform);
  root.add(pedestrians);

  const pitVisuals = buildPitLaneVisuals(layout, windUniform, pitBoxUniform, track);
  if (pitVisuals) root.add(pitVisuals);

  const rvCamps = buildRVCampgrounds(layout, windUniform);
  if (rvCamps) root.add(rvCamps);

  const fanZone = buildFanZonePlaza(layout);
  if (fanZone) root.add(fanZone);

  const ops = buildRaceDayOps(layout, track, venue);
  if (ops) root.add(ops);

  // Wire dual-cascade shadows, cloud shadows & directional aerial perspective across all opaque
  // race-day materials AND transparent pit-box tarmac decals (so Box #27 reacts to cloud shadows & rain!).
  const wiredAtmoMats = new Set();
  const wireOpaqueRaceDayMat = (m) => {
    if (!m || wiredAtmoMats.has(m) || m.userData?.hasAtmo || (m.transparent && !m.userData?.allowTransparentAtmo) || !m.isMeshStandardMaterial) return;
    wiredAtmoMats.add(m);
    m.userData.hasAtmo = true;
    const isPitDecal = Boolean(m.userData?.pitBoxDecal);
    const prevKey = typeof m.customProgramCacheKey === "function" ? m.customProgramCacheKey() : "";
    const prevCompile = m.onBeforeCompile;
    m.customProgramCacheKey = () => (prevKey ? `${prevKey}_atmo` : (isPitDecal ? "ApexRaceDayPitDecalAtmo2026_v1" : "ApexRaceDayAtmo2026_v1"));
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
  const jackGroup = pitVisuals?.userData?.jackGroup || null;
  const jackBaseY = jackGroup ? jackGroup.position.y : 0;
  let jackTargetY = jackBaseY;
  let lollipopTargetRot = -0.45;
  let lollipopInitialized = false;
  let lastPitChoreoTime = null;

  const setPitBoxState = (active, servicing = false, released = false, serviceProgress = undefined) => {
    const prog = (typeof serviceProgress === "number" && Number.isFinite(serviceProgress))
      ? THREE.MathUtils.clamp(serviceProgress, 0, 1)
      : (released ? 1.0 : (servicing ? 0.5 : 0.0));
    pitBoxUniform.value.set(active ? 1 : 0, servicing ? 1 : 0, released ? 1 : 0, prog);

    // Smooth target pose for lollipop arm: down at 0.08 rad during service, raised -1.18 rad on release ("GO!")
    lollipopTargetRot = released ? -1.18 : (servicing ? 0.08 : (active ? 0.0 : -0.45));
    // Subtle quick-lift jack Y-lift synced cleanly to pitBoxUniform.w (prog: lift 0.08..0.22, hold, drop 0.76..0.88)
    let jackLift = 0;
    if (servicing && !released && prog > 0.08 && prog < 0.88) {
      const up = THREE.MathUtils.smoothstep(prog, 0.08, 0.22);
      const dn = 1.0 - THREE.MathUtils.smoothstep(prog, 0.76, 0.88);
      jackLift = 0.068 * up * dn;
    }
    jackTargetY = jackBaseY + jackLift;
    if (lollipopArm && !lollipopInitialized) {
      lollipopArm.rotation.x = lollipopTargetRot;
      if (jackGroup) jackGroup.position.y = jackTargetY;
      lollipopInitialized = true;
    }

    // Overhead 3-lamp F1 Pit Release Light Bar:
    //   0.00-0.74 servicing: RED (HOLD)
    //   0.74-0.995 servicing: AMBER (1ST GEAR READY)
    //   >= 0.995 or explicit released: BRIGHT EMERALD GREEN (GO! — flips strictly at brake release)
    if (releaseLights) {
      const { redMat, amberMat, greenMat } = releaseLights;
      if (released || (servicing && prog >= 0.995)) {
        redMat.emissiveIntensity = 0.05;
        amberMat.emissiveIntensity = 0.05;
        greenMat.emissiveIntensity = 5.2;
      } else if (servicing && prog >= 0.74) {
        redMat.emissiveIntensity = 0.05;
        amberMat.emissiveIntensity = 4.2;
        greenMat.emissiveIntensity = 0.05;
      } else if (servicing) {
        redMat.emissiveIntensity = 4.2;
        amberMat.emissiveIntensity = 0.05;
        greenMat.emissiveIntensity = 0.05;
      } else if (active) {
        redMat.emissiveIntensity = 1.45;
        amberMat.emissiveIntensity = 0.05;
        greenMat.emissiveIntensity = 0.05;
      } else {
        redMat.emissiveIntensity = 0.06;
        amberMat.emissiveIntensity = 0.04;
        greenMat.emissiveIntensity = 0.04;
      }
    }
  };
  const updatePitChoreography = (timeSec = 0) => {
    const t = Number.isFinite(timeSec) ? timeSec : 0;
    if (lastPitChoreoTime === null) {
      lastPitChoreoTime = t;
      return;
    }
    const rawDt = t - lastPitChoreoTime;
    lastPitChoreoTime = t;
    if (!lollipopArm && !jackGroup) return;
    if (rawDt < -0.25 || rawDt > 2.0) {
      if (lollipopArm) lollipopArm.rotation.x = lollipopTargetRot;
      if (jackGroup) jackGroup.position.y = jackTargetY;
      return;
    }
    if (rawDt <= 0) return;
    const dt = Math.min(0.1, rawDt);
    const alpha = 1 - Math.exp(-11.5 * dt);
    if (lollipopArm) lollipopArm.rotation.x += (lollipopTargetRot - lollipopArm.rotation.x) * alpha;
    if (jackGroup) jackGroup.position.y += (jackTargetY - jackGroup.position.y) * alpha;
  };
  setPitBoxState(false, false, false, 0);

  return {
    group: root,
    pedestrians,
    pitVisuals,
    rvCamps,
    fanZone,
    ops,
    setPitBoxState,
    updatePitChoreography,
    updateJumbotrons: ops?.userData?.updateJumbotrons || null,
    jumbotronBeaconMat: ops?.userData?.jumbotronBeaconMat || null,
  };
}
