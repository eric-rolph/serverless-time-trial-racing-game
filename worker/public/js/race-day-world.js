// Authentic Race-Day Trackside World Builder:
//   1. GPU-animated articulated walking spectators (climbing grandstand stairs + strolling concourses/plazas/RV camps)
//   2. Driveable iRacing-style Pit Lane visuals (asphalt ribbon, 80 km/h speed gantries, Box #27 + animated pit crew)
//   3. RV & Hillside Campgrounds (Class-A motorhomes, trailers, awnings, rooftop decks, flags, string lights, BBQ smoke)
//   4. Fan Zone Concession Plaza (APEX GRILL, PIT STOP CAFE, COLD DRINKS, TRACK MERCH, food truck, tents, restrooms, TV truck)
//   5. Trackside Ops (Giant LED Jumbotrons + FIA Medical / Safety Car & Ambulance bay)
// Zero PointLights, zero runtime material.needsUpdate, exact finite InstancedMesh boundingSpheres.

import * as THREE from "../vendor/three.module.js";
import { applyWorldAtmosphere, atmoCacheKey, WORLD_ATMO } from "./lighting.js";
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

function buildPitLaneVisuals(layout, windUniform, pitBoxUniform, track = null, pitCrewUniforms = null) {
  const pitLane = layout.pitLane;
  const pitPlacement = layout.pitPlacement;
  if (!pitLane || !pitPlacement) return null;

  const group = new THREE.Group();
  group.name = "Pit lane driveable";
  const sampleH = layout.sampleGroundHeight;
  const { base, th0, fwdOut, sideOut, pitL, limitInAlong, limitOutAlong, mouthInAlong, mouthOutAlong, boxes, playerBox } = pitLane;

  // Direct exact physics-ground sampling (sampleH) + razor-thin 6..10 mm clearance + polygonOffset
  // keeps pit entry, working lane & pit exit asphalt flush with sim.wasm tire raycasts (zero tire sinking!).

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
    return [wx, sampleH(wx, wz) + 0.008, wz];
  };

  const Z_PIT_IN = -5.78;
  const Z_PIT_OUT = 0.55;
  const CROSS_FRACS = [0.0, 0.10, 0.22, 0.36, 0.50, 0.64, 0.78, 0.90, 1.0];

  // Build an arbitrary 9-lane subdivided asphalt ribbon grounded strictly to sampleH(vx, vz) + 6..10 mm
  // (relying on polygonOffset instead of multi-probe ceiling hover so tires never sink into pit asphalt!)
  const buildSubdividedRibbon = (stations, mat, name, solidOuter = false) => {
    const nSt = stations.length;
    const cols = CROSS_FRACS.length + 2; // [innerFlushLip, 9 top lanes, outerFlushLip]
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

      // Cols 1..9: 9 cross-section paved deck vertices hugging exact physics sampleH(vx, vz) + 8..10 mm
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
        uvs.push(0.03 + s * 0.91, vCoord);
        // Smoothly feather col 1 only as the inner edge physically overlaps main track asphalt
        const trackA = c === 0 ? (1.0 - 0.38 * onTrack) : 1.0;
        edgeAttrs.push(trackA, 0.0);
      }

      // Col 10: Flush outer lip (0.12m flush bitumen crumble over grass, OR 100% opaque solid concrete tucked under pit garages!)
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
    return [wx, sampleH(wx, wz) + yOff, wz];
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
  for (const bx of boxes) {
    const p = pitPos(bx.along, 0.014, bx.zOff);
    const padGeo = new THREE.PlaneGeometry(2.65, 5.8, 4, 8);
    padGeo.rotateX(-Math.PI / 2);
    const pPos = padGeo.attributes.position;
    for (let vi = 0; vi < pPos.count; vi++) {
      const lx = pPos.getX(vi);
      const lz = pPos.getZ(vi);
      const wx = p[0] + lx * cosPitYaw + lz * sinPitYaw;
      const wz = p[2] - lx * sinPitYaw + lz * cosPitYaw;
      pPos.setY(vi, sampleH(wx, wz) + 0.014 - p[1]);
    }
    padGeo.computeVertexNormals();
    const pad = new THREE.Mesh(padGeo, bx.isPlayer ? playerBoxMat : rivalBoxMat);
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
    color: 0x1a0808,
    emissive: new THREE.Color(0x9a1c16),
    emissiveIntensity: 0.0,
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
    const bp = pitPos(playerBox.along, 0.008, playerBox.zOff);
    const boxGroup = new THREE.Group();
    boxGroup.name = "Pit box 27 crew";
    boxGroup.userData.skipProbe = true;
    boxGroup.position.set(bp[0], bp[1], bp[2]);
    boxGroup.rotation.y = pitYaw;

    // Materials for Box #27 apron equipment (tucked well back against the garage wall behind rear axle so NOTHING blocks front staging!)
    const blanketMat = new THREE.MeshStandardMaterial({ color: 0x1b1e24, roughness: 0.74, metalness: 0.10 });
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
    for (const tz of [-2.40, -3.28]) {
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
        const body = new THREE.CylinderGeometry(0.338, 0.338, 0.285, 16);
        body.translate(tx, ty, tz);
        twDarkGeos.push(body);
        const topRib = new THREE.TorusGeometry(0.336, 0.017, 6, 16);
        topRib.rotateX(Math.PI * 0.5);
        topRib.translate(tx, ty + 0.13, tz);
        twDarkGeos.push(topRib);
        const band = new THREE.CylinderGeometry(0.343, 0.343, 0.048, 16, 1, true);
        band.translate(tx, ty, tz);
        twRedGeos.push(band);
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
    // AAA Sculpted 10-Person Dual-Side F1 Pit Crew + Lollipop Controller
    // + Sculpted Bell/Stilo Helmets + Quilted FIA Nomex PBR Suits + Contact Shadows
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

    // Procedural 512x512 Quilted FIA Nomex Suit Albedo + 256x256 Fabric Normal + Roughness PBR Maps
    const makePitSuitPBRMaps = () => {
      const albedo = makeCanvasTexture(512, 512, (ctx, w, h2) => {
        // Rich team crimson FIA Nomex base cloth
        ctx.fillStyle = "#c81e1a";
        ctx.fillRect(0, 0, w, h2);
        // Subtle woven aramid micro-grain
        for (let i = 0; i < 4200; i++) {
          const px = (i * 97) % w;
          const py = (i * 193) % h2;
          ctx.fillStyle = (i & 1) ? "rgba(255,220,210,0.045)" : "rgba(28,8,8,0.065)";
          ctx.fillRect(px, py, 2, 2);
        }
        // Subtle quilted FIA diamond & horizontal fire-suit stitching channels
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
        // Dark charcoal stretch-Nomex side gussets (mapped to cylinder flanks u ~ 0.22..0.28 & 0.72..0.78)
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
        // Crisp horizontal FIA chest & back team stripe + VALENZA / APEX branding (u = 0.5 front, u = 0.0/1.0 back)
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
          ctx.fillText("VALENZA", cx, 174);
          ctx.fillStyle = "#e63228";
          ctx.font = "800 14px system-ui, sans-serif";
          ctx.fillText("APEX MOTORSPORT · 27", cx, 196);
          // Embroidered FIA chest sponsor patches
          ctx.fillStyle = "#f2f5f8";
          ctx.fillRect(cx - 56, 224, 34, 14);
          ctx.fillStyle = "#161a22";
          ctx.font = "900 10px system-ui, sans-serif";
          ctx.fillText("FIA", cx - 39, 231);
          ctx.fillStyle = "#e8c43a";
          ctx.fillRect(cx + 22, 224, 34, 14);
          ctx.fillStyle = "#12151a";
          ctx.fillText("27", cx + 39, 231);
          ctx.restore();
        };
        drawBrand(w * 0.50);
        drawBrand(w * 0.0);
        drawBrand(w * 1.0);
        // Embroidered FIA waist belt & natural crease shading near lower hem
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

    // Procedural 512x256 Bell/Stilo Open-Wheel Pit Helmet Albedo + Roughness Maps (crimson/carbon crown stripes, vents, logos)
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
        // Crisp side temple APEX 27 graphics (u = 0.0/1.0 left temple, u = 0.50 right temple) & rear VALENZA badge
        ctx.fillStyle = "#161a22";
        ctx.font = "900 17px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("APEX 27", w * 0.50, h2 * 0.44);
        ctx.fillText("APEX 27", w * 0.0, h2 * 0.44);
        ctx.fillText("APEX 27", w * 1.0, h2 * 0.44);
        ctx.fillStyle = "#f8fafc";
        ctx.font = "900 13px system-ui, sans-serif";
        ctx.fillText("VALENZA", w * 0.75, h2 * 0.48);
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

    /** Remap geometry UVs into the pure crimson quilted-Nomex cloth region of suitPBR (no torso logo/belt bands on limbs). */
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

    /** Contoured FIA high-top fireproof racing boot with rounded toe, vamp, ankle cuff & ribbed sole (planted at y = 0). */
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
      // Subtle crisp white FIA racing-boot side stripe
      const stripe = new THREE.CylinderGeometry(0.055, 0.058, 0.016, 10, 1, true);
      stripe.scale(0.95, 1.0, 1.25);
      stripe.translate(lx, 0.046, 0.024);
      whiteOut.push(stripe);
    };

    /** Articulated fireproof Nomex racing glove gripping an object cleanly (palm + curled fingers + thumb + knuckle guard). */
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
      // Team crimson Nomex knuckle-guard accent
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
        // Flared boot-cut Nomex lower leg overlapping high-top boot ankle cleanly
        suitLocal.push(makeOrganicLimbGeo(lx, 0.088, 0.0, lx, kneeY, kneeZ, 0.060, 0.068, 0.011, 12, 5));
        // Sculpted contoured protective FIA pit kneepad + rear elastic strap (not a floating sphere!)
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
      // Sculpted single-piece V-tapered athletic FIA Nomex torso & pelvis with smooth chest/waist/shoulder contour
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

      // Embroidered FIA waist belt + brushed titanium buckle + compact rear hip pit-radio transceiver pack
      const belt = new THREE.CylinderGeometry(0.168, 0.172, 0.048, 14);
      belt.scale(1.06, 1.0, 0.72);
      belt.translate(0, hipY + 0.11, torsoLeanZ * 0.22);
      trimLocal.push(belt);
      metalLocal.push(makeBoxPart(0.062, 0.044, 0.022, 0, hipY + 0.11, torsoLeanZ * 0.22 + 0.124));
      trimLocal.push(makeBoxPart(0.074, 0.115, 0.044, 0.09, hipY + 0.13, torsoLeanZ * 0.18 - 0.135));

      // Crisp white FIA shoulder/chest accent piping & dark stretch-Nomex collar/HANS neck yoke
      const chestPipe = new THREE.CylinderGeometry(0.194, 0.188, 0.020, 14, 1, true);
      chestPipe.scale(1.12, 1.0, 0.74);
      chestPipe.translate(0, hipY + 0.45, torsoLeanZ * 0.76);
      whiteLocal.push(chestPipe);
      // Layered padded Nomex balaclava neck + carbon HANS/pit collar sealing cleanly into helmet base!
      const neckSock = new THREE.CylinderGeometry(0.072, 0.088, 0.135, 12);
      neckSock.translate(0, hipY + 0.61, torsoLeanZ * 0.98);
      trimLocal.push(neckSock);
      const hansCollar = new THREE.TorusGeometry(0.112, 0.032, 8, 16);
      hansCollar.scale(1.08, 1.12, 0.85);
      hansCollar.rotateX(Math.PI * 0.5 + 0.16);
      hansCollar.translate(0, hipY + 0.585, torsoLeanZ * 0.96);
      trimLocal.push(hansCollar);

      // Sculpted organic arms: quilted red Nomex deltoid/upper-arm sleeves (ZERO naked black ball shoulders!),
      // contoured elbow pads, tapered forearms with Nomex cuff overlap, and articulated gloved hands gripping tools!
      const shY = hipY + 0.51;
      const shZ = torsoLeanZ * 0.88;
      for (const sx of [-1, 1]) {
        const shX = sx * 0.215;
        // Smooth quilted red Nomex shoulder deltoid cap blending seamlessly into torso & upper sleeve
        const deltoid = remapSuitClothUv(new THREE.SphereGeometry(0.076, 12, 9));
        deltoid.scale(0.95, 1.08, 0.96);
        deltoid.translate(shX, shY, shZ);
        suitLocal.push(deltoid);
        // Subtle dark stretch-Nomex armpit gusset inset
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
          // Both gloved hands gripping the curved outer sidewall & tread rim of the F1 Pirelli slick tire!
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

        // Tapered quilted Nomex upper arm + sculpted elbow pad + tapered Nomex forearm + cuff + articulated glove
        suitLocal.push(makeOrganicLimbGeo(shX, shY - 0.01, shZ, elbX, elbY, elbZ, 0.062, 0.050, 0.008, 12, 5));
        const elbowPad = new THREE.SphereGeometry(0.050, 10, 7);
        elbowPad.scale(0.92, 0.95, 1.05);
        elbowPad.translate(elbX, elbY, elbZ - 0.008);
        trimLocal.push(elbowPad);
        suitLocal.push(makeOrganicLimbGeo(elbX, elbY, elbZ, hndX, hndY, hndZ, 0.050, 0.041, 0.006, 12, 5));
        makeGlovedHandGeo(hndX, hndY, hndZ, gYaw, gPitch, sx, trimLocal, suitLocal);
      }

      // Sculpted Full-Face Bell/Stilo F1 Pit Helmet (aerodynamic crown, brow ridge, vented chinbar,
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
          // Real Bell HP7 / Stilo open-wheel proportions: sleek temples, aero rear ducktail, forward jawline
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
        // Compound-colored Pirelli-style sidewall rings reading shared uPitCompoundColor!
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
        const m = new THREE.Mesh(g, mat);
        m.frustumCulled = false;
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
      // Matte 3K carbon-fiber rear paddle disc with crimson ring & crisp white #27 / VALENZA team crest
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
      ctx.fillText("VALENZA", w * 0.5, h2 * 0.71);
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
    lollipopHolder.add(stickGroup);
    boxGroup.add(lollipopHolder);

    // Emit single batched meshes per material across all 11 Box #27 personnel (3x fewer draw calls!)
    const addBatchedCrewMesh = (geos, mat, meshName, renderOrder = 0) => {
      if (!geos.length) return;
      const g = mergeSimpleGeos(geos);
      if (g.boundingSphere) g.boundingSphere.radius += 2.4;
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = meshName;
      mesh.frustumCulled = false;
      if (renderOrder) {
        mesh.renderOrder = renderOrder;
        mesh.userData.skipShadowCast = true;
      }
      boxGroup.add(mesh);
    };
    addBatchedCrewMesh(allCrewSuit, crewSuitMat, "Pit crew Nomex suits");
    addBatchedCrewMesh(allCrewTrim, crewTrimMat, "Pit crew carbon trim & tires");
    addBatchedCrewMesh(allCrewWhite, crewWhiteMat, "Pit crew piping");
    addBatchedCrewMesh(allCrewHelm, crewHelmetMat, "Pit crew helmets");
    addBatchedCrewMesh(allCrewVisor, crewVisorMat, "Pit crew visors");
    addBatchedCrewMesh(allCrewMetal, crewMetalMat, "Pit crew wheel guns & hubs");
    addBatchedCrewMesh(allCrewRedAnod, crewRedAnodMat, "Pit crew anodized hardware");
    addBatchedCrewMesh(allCrewComp, crewCompoundMat, "Pit crew tire compound rings");
    addBatchedCrewMesh(allCrewLed, crewGunLedMat, "Pit crew wheel gun ready LEDs");
    addBatchedCrewMesh(allCrewShadow, crewShadowMat, "Pit crew contact shadows", 4);

    // 6. Clean Connected Overhead F1 Pit Gantry Truss (vertical stanchion strictly behind rear axle z <= -2.2!)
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

    // Compact hooded 3-lamp Overhead F1 Pit Release Traffic Light Box suspended cleanly from the overhead gantry truss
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
          // Mutually-exclusive FIA Pit Release Traffic Light state driven directly by uPitBox:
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
  bulbMesh.castShadow = false;
  bulbMesh.userData.skipShadowCast = true;
  bulbMesh.userData.skipProbe = true;
  const propMesh = new THREE.InstancedMesh(propGeo, propMat, nC);
  propMesh.name = "RV camp furniture & grills";
  propMesh.castShadow = false;
  propMesh.userData.skipShadowCast = true;
  propMesh.userData.skipProbe = true;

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
  flagPoleMesh.castShadow = false;
  flagPoleMesh.userData.skipShadowCast = true;
  flagPoleMesh.userData.skipProbe = true;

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
  clothMesh.userData.skipProbe = true;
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
  const pitCornerProgUniform = { value: new THREE.Vector4(0, 0, 0, 0) };
  const pitCompoundColorUniform = { value: new THREE.Color(0xe82420) };
  const pitCrewUniforms = {
    cornerProg: pitCornerProgUniform,
    compoundColor: pitCompoundColorUniform,
  };

  const pedestrians = buildWalkingSpectators(layout, windUniform, carPosUniform, crowdCheerUniform);
  root.add(pedestrians);

  const pitVisuals = buildPitLaneVisuals(layout, windUniform, pitBoxUniform, track, pitCrewUniforms);
  if (pitVisuals) root.add(pitVisuals);

  const rvCamps = buildRVCampgrounds(layout, windUniform);
  if (rvCamps) root.add(rvCamps);

  const fanZone = buildFanZonePlaza(layout);
  if (fanZone) root.add(fanZone);

  const ops = buildRaceDayOps(layout, track, venue);
  if (ops) root.add(ops);

  // Batch static unnamed race-day sub-meshes by shared material (before atmosphere wiring!) to collapse
  // ~120 individual fan-zone, medical-bay & pit-prop draw calls down to ~18 batched draws with 0% visual diff.
  const protectedMats = new Set();
  if (ops?.userData?.jumbotronBeaconMat) protectedMats.add(ops.userData.jumbotronBeaconMat);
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
    // so 60+ colored trackside props merge into ~3 vertex-color draws instead of 18+!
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
    targetGrp.updateMatrixWorld(true);
    const invRoot = new THREE.Matrix4().copy(targetGrp.matrixWorld).invert();
    const relMat = new THREE.Matrix4();
    const buckets = new Map();
    const SKIP_SUBTREES = new Set([
      "Pedestrians",
      "Pit lollipop arm",
      "Pit box 27 release lights",
      "Pit box 27 quick-lift jack",
      "Pit exit FIA traffic lights",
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
  // Skip Cascade-0 shadow casting on tiny sub-texel pit/camp/fan micro-props (saves ~25 shadow draws/frame;
  // macro motorhomes, tents, restrooms, gantries, Jumbotrons, Safety Car, Ambulance & Pit Crew stay shadow casters!)
  const NO_SHADOW_SUBTREES = new Set([
    "Pit box 27 tire warmers",
    "Pit box 27 nitrogen cage",
    "Pit box 27 quick-lift jack",
    "Pit entry bollard",
    "Pit exit FIA traffic lights",
    "Fan zone picnic umbrellas",
    "RV camp awnings",
    "Walking fans shirts",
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
  // Batch per spatial zone so out-of-frustum pit, RV camp, fan plaza & ops props cleanly frustum-cull!
  // Skip tiny ops props in 128px PaintProbe (Jumbotron screens already reflect via REFLECT_CAR_LAYER!).
  if (pitVisuals) batchStaticRaceDayGroup(pitVisuals, false);
  if (rvCamps) batchStaticRaceDayGroup(rvCamps, true);
  if (fanZone) batchStaticRaceDayGroup(fanZone, true);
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

  /** Zero-alloc helper resolving Box #27 wheel-gun world position & outward N2 exhaust direction for corners 0..3 (FL,FR,RL,RR). */
  const getPitCornerWorldPos = (cornerIdx, outPos = null, outDir = null) => {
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

  const setPitBoxState = (active, servicing = false, released = false, serviceProgress = undefined, cornerProg4 = null, compoundHex = null) => {
    const prog = (typeof serviceProgress === "number" && Number.isFinite(serviceProgress))
      ? THREE.MathUtils.clamp(serviceProgress, 0, 1)
      : (released ? 1.0 : (servicing ? 0.5 : 0.0));
    pitBoxUniform.value.set(active ? 1 : 0, servicing ? 1 : 0, released ? 1 : 0, prog);
    applyCornerProg(prog, cornerProg4);
    applyCompoundColor(compoundHex);

    // Smooth target pose for lollipop arm: down at 0.08 rad during service (0..0.86), raised -1.18 rad on 0.86..1.00 / release ("GO!")
    lollipopTargetRot = (released || (servicing && prog >= 0.86)) ? -1.18 : (servicing ? 0.08 : (active ? 0.0 : -0.45));
    if (lollipopArm && !lollipopInitialized) {
      lollipopArm.rotation.x = lollipopTargetRot;
      lollipopInitialized = true;
    }

    // Mutually-exclusive Overhead 3-lamp FIA Pit Release Traffic Light Box:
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
  const updatePitChoreography = (timeSec = 0) => {
    const t = Number.isFinite(timeSec) ? timeSec : 0;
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
  setPitBoxState(false, false, false, 0);

  // Expose updatePitCrewState & helpers cleanly on root.userData, pitVisuals.userData, boxGroup.userData, AND return value!
  root.userData.updatePitCrewState = updatePitCrewState;
  root.userData.setPitBoxState = setPitBoxState;
  root.userData.getPitCornerWorldPos = getPitCornerWorldPos;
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

  return {
    group: root,
    userData: root.userData,
    pedestrians,
    pitVisuals,
    rvCamps,
    fanZone,
    ops,
    setPitBoxState,
    updatePitCrewState,
    getPitCornerWorldPos,
    updatePitChoreography,
    updateJumbotrons: ops?.userData?.updateJumbotrons || null,
    jumbotronBeaconMat: ops?.userData?.jumbotronBeaconMat || null,
  };
}
