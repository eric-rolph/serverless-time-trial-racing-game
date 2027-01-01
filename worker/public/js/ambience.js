// Circuit environment seeded from the TRK1 bytes.
// Zero external URLs/assets; 100% Three.js r170 PBR + InstancedMesh architecture:
//   • Exact CONTRACTS §8 ground plain (groundY = minY - 1.35) with alpine turf normal map;
//   • Two-ring layered alpine horizon (wooded foothills + craggy snow-dusted alpine peaks);
//   • Pit complex with garage bays, hospitality, race control and a circuit information tower;
//   • Modern Stadium Grandstands with angled tension-cable roofs, under-roof LED stadium light bars,
//     glass terrace balustrades, instanced seated spectators & circuit sponsor barrier boards;
//   • Steel start gantry with a service walkway and a dual-sided circuit sign,
//     underside grid floodlight bar & 5 hooded start-light pods (setStartLights);
//   • 12–14 Trackside Stadium Floodlight Masts angled toward the tarmac with emissive LED banks;
//   • Condition-dependent marshal panels updated in updateAmbience(timeSec, wetness);
//   • Collision-aligned v2 barriers (ribbed tire walls, galvanized W-profile Armco with I-posts &
//     reflector chevrons, weathered precast concrete walls with catch-fence uprights) + v1 fallback;
//   • Raked gravel traps, layered pines, broadleaf trees and instanced driver reference boards.
import * as THREE from "../vendor/three.module.js";
import { applyWorldAtmosphere, atmoCacheKey, FENCE_KIT, WORLD_ATMO } from "./lighting.js";
import { balloonEnvelope, balloonFlight } from "./sky-balloons.js";
import { buildHills, landPose, meetLand } from "./nature-hills.js";
import { buildRocks, rockInBox, rockMaterial, standing } from "./nature-rocks.js";
import { buildCity } from "./street-city.js";
import { buildTruss, firstBarriers, lampLight, levelLamps, mastLights, planTruss } from "./lamp-truss.js";
import { splitByMaterial } from "./mesh-split.js";
import { buildRaceDaySections } from "./race-day-world.js";
import { boxTeams } from "./pit-lane.js";
import { STOOLS, DOOR_AT } from "./pit-room.js";
import { garageFloor, garageWalls, lampAt, lampLit, paintScreens, warmTyre, SCREEN, screenAt } from "./pit-garage.js";
import { createTimingTowerController, addPitTimingTowerToGroup } from "./info-boards.js";
import {
  COLLIDER_KIND,
  buildWorldLayout,
  computeGuardrailLayout,
  computePerimeterFencingLayout,
  perimeterMeshHeight, perimeterSubdivisions, MESH_BASE_Y, MESH_FULL_H,
  rockRing,
} from "./world-colliders.js";
import { createCrowdSystem } from "./crowd-mesh.js";
import { walkingSpace } from "./crowd-hazards.js";
import { createForest } from "./nature-trees.js";
import { adoptTown, plantForest } from "./nature-forest.js";
import { createGround, exclusions } from "./nature-ground.js";
import { TEAM_LIVERIES } from "./liveries.js";
import { boardNames } from "./corner-names.js";
import { boardDents, boardZones, circuitSigns, fenceCloth, fenceCountdowns, openView, panelPost, signHardware } from "./trackside-signs.js";
import { BARS, buildVenues } from "./trackside-stands.js";
import { flagMarshal, placeThings, planThings, wornGround } from "./trackside-things.js";
import { tracksideTexture } from "./trackside-tex.js";
import { gravelMaterial } from "./trackside-road.js";
import { RAIL_SHEET, fenceMaterial, groundTone, postGeometry, railMaterial, steelMaterial } from "./trackside-steel.js";
import {
  cullIndexedLoop,
  KERB_KAPPA,
  grassTexture,
  grassNormalMap,
  getBiomeGrassPalette,
  applyMeadowTurfShader,
} from "./track.js";

const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const REFLECT_CAR_LAYER = 28;

/** Merge an array of BufferGeometries (positions + normals, and UVs/colors if present on all). */
const FENCE_LAMP_EVERY = 30, FENCE_LAMP_H = 8.2; // metres along the lap, metres above the ground
const MAST_H = 28, MAST_TILT = 0.85; // a high mast: metres to its head, and how far the head looks down (rad)

function mergeSimpleGeos(geos) {
  const expanded = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  let totalVerts = 0;
  let hasUv = true;
  let hasColor = false;
  for (const g of expanded) {
    totalVerts += g.attributes.position.count;
    if (!g.attributes.uv) hasUv = false;
    if (g.attributes.color) hasColor = true;
  }
  const pos = new Float32Array(totalVerts * 3);
  const nrm = new Float32Array(totalVerts * 3);
  const uv = hasUv ? new Float32Array(totalVerts * 2) : null;
  const col = hasColor ? new Float32Array(totalVerts * 3) : null;
  let off = 0;
  for (const g of expanded) {
    if (!g.attributes.normal) g.computeVertexNormals();
    const count = g.attributes.position.count;
    pos.set(g.attributes.position.array, off * 3);
    nrm.set(g.attributes.normal.array, off * 3);
    if (uv) uv.set(g.attributes.uv.array, off * 2);
    if (col) {
      if (g.attributes.color) {
        col.set(g.attributes.color.array, off * 3);
      } else {
        col.fill(1.0, off * 3, (off + count) * 3);
      }
    }
    off += count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  if (uv) out.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  if (col) out.setAttribute("color", new THREE.BufferAttribute(col, 3));
  for (let i = 0; i < expanded.length; i++) {
    if (expanded[i] !== geos[i]) expanded[i].dispose();
  }
  return out;
}

/** Build a unit BoxGeometry with baked architectural height + front/back overhang vertex AO. */
function makeAoBoxGeo(aoBot = 0.66, aoTop = 1.0, aoFront = 1.0, aoBack = 0.88) {
  const g = new THREE.BoxGeometry(1, 1, 1);
  const pos = g.attributes.position;
  const nrm = g.attributes.normal;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const ty = pos.getY(i) > 0 ? 1 : 0;
    const tz = pos.getZ(i) > 0 ? 1 : 0;
    const ny = nrm.getY(i);
    let v = (aoBot + (aoTop - aoBot) * ty) * (aoFront + (aoBack - aoFront) * tz);
    // Subtle underside soffit darkening + crisp tread lift
    if (ny < -0.5) v *= 0.72;
    else if (ny > 0.5) v = Math.min(1.04, v * 1.04);
    col[i * 3] = v;
    col[i * 3 + 1] = v;
    col[i * 3 + 2] = v * 0.99;
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return g;
}

/** Apply building-local isotropic UV projection + world atmosphere to architectural concrete materials. */
function applyArchConcreteShader(mat, _cacheKey) {
  mat.customProgramCacheKey = () => "ApexArchConcrete2026_v1";
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      vec3 acScale = vec3( length( modelMatrix[ 0 ].xyz ), length( modelMatrix[ 1 ].xyz ), length( modelMatrix[ 2 ].xyz ) );
      vec3 acMeters = transformed * acScale;
      vec3 acAbsN = abs( objectNormal );
      vec2 acUv;
      if ( acAbsN.y > 0.5 ) {
        acUv = acMeters.xz * 0.22;
      } else if ( acAbsN.x > acAbsN.z ) {
        acUv = vec2( acMeters.z, acMeters.y ) * 0.22;
      } else {
        acUv = vec2( acMeters.x, acMeters.y ) * 0.22;
      }
      #ifdef USE_MAP
        vMapUv = acUv;
      #endif
      #ifdef USE_NORMALMAP
        vNormalMapUv = acUv;
      #endif`,
    );
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      wetSurface: true,
      cloudStrength: 0.62,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
  };
  return mat;
}

/** Register an emissive material with glowMaterials and record its base daytime intensity & optional daytime floor. */
function registerGlow(glowMaterials, mat, baseEmissive, dayEmissiveFloor = 0) {
  mat.userData.baseEmissive = baseEmissive;
  mat.userData.dayEmissiveFloor = dayEmissiveFloor;
  mat.emissiveIntensity = baseEmissive;
  glowMaterials.push(mat);
  return mat;
}

/** Build OpenGL/Three.js tangent-space Sobel normal canvas from tileable heightfield. */
function sobelNormalCanvas(height, W, H, strength) {
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  const img = g.createImageData(W, H);
  const d = img.data;
  const mx = W - 1, my = H - 1;
  for (let y = 0; y < H; y++) {
    const ym = ((y - 1) & my) * W;
    const y0 = y * W;
    const yp = ((y + 1) & my) * W;
    for (let x = 0; x < W; x++) {
      const xm = (x - 1) & mx;
      const xp = (x + 1) & mx;
      const gx = ((height[ym + xp] + 2 * height[y0 + xp] + height[yp + xp]) -
                  (height[ym + xm] + 2 * height[y0 + xm] + height[yp + xm])) * strength;
      const gy = ((height[yp + xm] + 2 * height[yp + x] + height[yp + xp]) -
                  (height[ym + xm] + 2 * height[ym + x] + height[ym + xp])) * strength;
      const nx = -gx, ny = gy;
      const inv = 1 / Math.hypot(nx, ny, 1);
      const o = (y0 + x) * 4;
      d[o]     = Math.max(0, Math.min(255, Math.round((nx * inv * 0.5 + 0.5) * 255)));
      d[o + 1] = Math.max(0, Math.min(255, Math.round((ny * inv * 0.5 + 0.5) * 255)));
      d[o + 2] = Math.max(0, Math.min(255, Math.round((inv * 0.5 + 0.5) * 255)));
      d[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

// ---------------------------------------------------------------------------
// Procedural circuit textures (offline canvas and typed arrays)
// ---------------------------------------------------------------------------

// Locally drawn signs use the circuit's own name. Slanted end plates and
// paired chevrons repeat the livery without fictitious commercial sponsors.
function printPanel(width, height, draw) {
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  draw(canvas.getContext("2d"), width, height);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  return map;
}

function wordmark(ctx, x, y, size, dark = false) {
  ctx.save();
  ctx.translate(x, y);
  ctx.transform(1, 0, -.41, 1, 0, 0);
  ctx.fillStyle = dark ? "#ef362c" : "#fff";
  for (const offset of [0, .22]) ctx.fillRect(offset * size, -.35 * size, .15 * size, .71 * size);
  ctx.fillStyle = "#fff";
  ctx.font = "900 " + size + "px Arial, sans-serif";
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillText("APEX", .44 * size, .36 * size, 2.72 * size);
  ctx.restore();
}

function gantryBannerTexture(venue) {
  return printPanel(2048, 224, (g,w,h) => {
    const bg = g.createLinearGradient(0, 0, 12, h);
    bg.addColorStop(0, "#2b3037");
    bg.addColorStop(1, "#10131a");
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    g.save();
    g.transform(1, 0, -.35, 1, 0, 0);
    g.fillStyle = "#e92e24";
    g.fillRect(0,0,688,h);
    g.fillRect(706,0,25,h);
    g.fillRect(1974,0,300,h);
    g.fillRect(1938,0,18,h);
    g.restore();
    wordmark(g, 85, 105, 167);
    g.fillStyle = "#f8fafb";
    g.textAlign = "center";
    g.font = "900 128px Arial, sans-serif";
    g.fillText(venue, 1292, 153, 1024);
    for (let x = 255; x < w; x+=256) {
      g.fillStyle = "#00000021";
      g.fillRect(x,0,2,h);
      for (const y of [8,h-10]) {
        g.fillStyle = "#ddd8cc81";
        g.fillRect(x-8,y,3,3);
      }
    }
  });
}

function sponsorBannerTexture(venue) {
  const tex = printPanel(2048, 112, (g,w,h) => {
    g.fillStyle = "#151821";
    g.fillRect(0,0,w,h);
    wordmark(g, 80, 53, 98, true);
    g.fillStyle="#e2e6ea";
    for(let i=0;i<9;++i){
      for(let j=0;j<4;++j){
        if((j+i)%2===0)g.fillRect(w-352+i*28,j*28,28,28);
      }
    }
    g.save();
    g.transform(1,0,-.3,1,0,0);
    g.fillStyle = "#d92b22";
    g.fillRect(522,0,1040,h);
    g.fillRect(498,0,12,h);
    g.fillRect(1574,0,12,h);
    g.restore();
    g.font = "900 81px Arial, sans-serif";
    g.textAlign = "center";
    g.fillStyle = "#f2f4f6";
    g.fillText(venue, w/2, 83, 886);

    // Subtle weathered panel seams, vertical rainwater grime streaks, lower grass/gravel splash & faint rubber rubs
    let s = 0x50112a9f;
    const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);
    for (let x=0; x<w; x+=256) {
      // Soft vertical seam grime halo + crisp dark panel joint
      const seamG = g.createLinearGradient(x - 10, 0, x + 12, 0);
      seamG.addColorStop(0, "rgba(18,16,14,0)");
      seamG.addColorStop(0.45, "rgba(18,16,14,0.22)");
      seamG.addColorStop(0.55, "rgba(18,16,14,0.18)");
      seamG.addColorStop(1, "rgba(18,16,14,0)");
      g.fillStyle = seamG;
      g.fillRect(x - 10, 0, 22, h);
      g.fillStyle="#090e1788";
      g.fillRect(x,0,2,h);
      // Faint rainwater drip below top fastener rivet
      const dripG = g.createLinearGradient(0, 6, 0, 56);
      dripG.addColorStop(0, "rgba(22,20,18,0.26)");
      dripG.addColorStop(1, "rgba(22,20,18,0)");
      g.fillStyle = dripG;
      g.fillRect(x + 4, 6, 4, 48);
      g.fillStyle="#d8dce088";
      g.fillRect(x+5,5,3,3);
      g.fillRect(x+5,h-8,3,3);
    }
    // Lower grass/gravel splash gradient & fine mud/dust flecks along bottom margin
    const splash = g.createLinearGradient(0, h - 32, 0, h);
    splash.addColorStop(0, "rgba(74,64,46,0)");
    splash.addColorStop(0.55, "rgba(68,58,40,0.18)");
    splash.addColorStop(1, "rgba(56,48,34,0.44)");
    g.fillStyle = splash;
    g.fillRect(0, h - 32, w, 32);
    for (let k = 0; k < 220; k++) {
      const sx = rnd() * w;
      const sy = h - 4 - Math.pow(rnd(), 2.1) * 34;
      const r = 1 + rnd() * 2.8;
      g.fillStyle = rnd() > 0.35
        ? `rgba(76,66,46,${0.12 + rnd() * 0.24})`
        : `rgba(54,68,42,${0.10 + rnd() * 0.20})`;
      g.fillRect(sx, sy, r * 1.4, r);
    }
    // Faint horizontal tire/rubber rub marks along bumper height
    for (let k = 0; k < 18; k++) {
      const sx = rnd() * (w - 120);
      const sy = 50 + rnd() * 44;
      const len = 42 + rnd() * 110;
      g.strokeStyle = `rgba(20,22,26,${0.10 + rnd() * 0.16})`;
      g.lineWidth = 2 + rnd() * 5;
      g.beginPath();
      g.moveTo(sx, sy);
      g.quadraticCurveTo(sx + len * 0.5, sy + (rnd() - 0.5) * 12, sx + len, sy + (rnd() - 0.5) * 8);
      g.stroke();
    }
  });
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

// Static architectural details share one vertex-colour draw per building.
// Keeping these parts local also lets the renderer cull an entire terrace.
function buildingDetails(parent) {
  const box = new THREE.BoxGeometry();
  const parts = [], tints = [];
  const up = new THREE.Vector3(0,1,0);
  const add = (geometry, color, x,y,z) => {
    parts.push(geometry.translate(x,y,z));
    tints.push(new THREE.Color(color));
  };
  return {
    block(x,y,z,w,h,d,color,tilt=0,yaw=0) {
      add(box.clone().scale(w,h,d).rotateX(tilt).rotateY(yaw),color,x,y,z);
    },
    beam(x,y,z,u,v,w,r,color,sides=6) {
      const axis = new THREE.Vector3(u-x,v-y,w-z);
      const stem = new THREE.CylinderGeometry(r,r,axis.length(),sides,1,true);
      stem.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up,axis.normalize()));
      add(stem,color,(x+u)/2,(y+v)/2,(z+w)/2);
    },
    add,
    build(name, lamp = null) {
      if (!parts.length) return;
      const geo = mergeSimpleGeos(parts);
      const posAttr = geo.attributes.position;
      const nrmAttr = geo.attributes.normal;
      const tint = new Float32Array(posAttr.count * 3), glow = lamp && new Float32Array(posAttr.count);
      let cursor = 0;
      parts.forEach((part, i) => {
        const n = part.index?.count ?? part.attributes.position.count;
        for (let j = 0; j < n; ++j) {
          const vi = cursor / 3;
          const py = posAttr.getY(vi);
          const ny = nrmAttr.getY(vi);
          // Subtle architectural ground-contact + overhang soffit AO so pit bays & trusses read with depth
          const baseAo = 0.78 + 0.22 * THREE.MathUtils.clamp(py / 4.2, 0, 1);
          const soffitAo = ny < -0.45 ? 0.78 : ny > 0.45 ? 1.04 : 0.96;
          const ao = Math.min(1.05, baseAo * soffitAo);
          if (glow) glow[vi] = lamp(posAttr.getX(vi), py, posAttr.getZ(vi), nrmAttr.getX(vi), ny, nrmAttr.getZ(vi));
          tint[cursor] = tints[i].r * ao;
          tint[cursor + 1] = tints[i].g * ao;
          tint[cursor + 2] = tints[i].b * ao;
          cursor += 3;
        }
      });
      geo.setAttribute("color", new THREE.BufferAttribute(tint, 3));
      for (const part of parts) part.dispose();
      box.dispose();
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true, metalness: 0.14, roughness: 0.61,
      });
      const bldAtmoOpts = {
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        cloudStrength: 0.60,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      };
      mat.customProgramCacheKey = () => atmoCacheKey(bldAtmoOpts);
      mat.onBeforeCompile = (shader) => {
        applyWorldAtmosphere?.(shader, bldAtmoOpts);
      };
      if (glow) { geo.setAttribute("aLamp", new THREE.BufferAttribute(glow, 1)); lampLit(mat); }
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name;
      parent.add(mesh);
    }
  };
}

function wirePaddockAtmo(mat, _key, cloudStrength = 0.60, wetSurface = true) {
  const opts = {
    cloudShadows: true,
    dualCascade: true,
    aerialPerspective: true,
    wetSurface,
    cloudStrength,
    farFadeStart: 145.0,
    farFadeEnd: 215.0,
  };
  const sharedKey = atmoCacheKey(opts);
  mat.customProgramCacheKey = () => sharedKey;
  mat.onBeforeCompile = (shader) => {
    applyWorldAtmosphere?.(shader, opts);
  };
  return mat;
}

function printedFascia(group, x,y,z,w,h,map, strength=.15) {
  const geo = new THREE.PlaneGeometry(w,h);
  const mat = wirePaddockAtmo(new THREE.MeshStandardMaterial({
    map, metalness:.08, roughness:.57, emissiveMap:map, emissive:0xffffff,
    emissiveIntensity:strength,
  }), "ApexPaddockFascia2026_v1", 0.56);
  const sign = new THREE.Mesh(geo,mat);
  sign.rotation.y = Math.PI;
  sign.position.set(x,y,z);
  group.add(sign);
  return sign;
}

// Columns, balconies, garage bays and roof supports have many repeated materials.
// Recursively bake static unnamed leaf meshes per building (including standard wirePaddockAtmo
// solid-color materials via vertex-color baking) while skipping LODs, InstancedMeshes,
// dynamic transforms, named objects, and animated glow materials.
const _archVcMatCache = new Map();
function batchArchitecture(parent) {
  const hasRealEmissive = (m) => Boolean(
    m?.emissive && (m.emissive.r > 1e-4 || m.emissive.g > 1e-4 || m.emissive.b > 1e-4) && (m.emissiveIntensity ?? 1) > 0,
  );
  const getSolidBatchMode = (m) => {
    if (!m || !m.isMeshStandardMaterial || m.isMeshPhysicalMaterial) return null;
    if (m.transparent || m.map || m.normalMap || m.roughnessMap || m.metalnessMap || m.emissiveMap || m.alphaMap) return null;
    if (hasRealEmissive(m) || m.toneMapped === false || m.userData?.baseEmissive !== undefined) return null;
    const hasOwnCompile = Object.prototype.hasOwnProperty.call(m, "onBeforeCompile");
    if (!hasOwnCompile) return "paddock";
    const ck = Object.prototype.hasOwnProperty.call(m, "customProgramCacheKey") && typeof m.customProgramCacheKey === "function"
      ? String(m.customProgramCacheKey())
      : "";
    if (ck.startsWith("ApexAtmo2026_11110_")) return "paddock";
    if (ck.startsWith("ApexAtmo2026_00110_")) return "sky";
    return null;
  };
  splitByMaterial(parent);
  parent.updateMatrixWorld(true);
  const invParent = new THREE.Matrix4().copy(parent.matrixWorld).invert();
  const relMat = new THREE.Matrix4();
  const byBucket = new Map();
  const walk = (node) => {
    if (!node || !node.visible || node.isLOD || node.isInstancedMesh || node.isLight || node.isSprite || (node !== parent && node.userData?.dynamicTransform)) return;
    if (node !== parent && node.isMesh) {
      if (node.children.length || node.name || !node.geometry?.attributes?.position) return;
      const m = node.material;
      if (!m || Array.isArray(m) || m.transparent) return;
      relMat.multiplyMatrices(invParent, node.matrixWorld);
      if (relMat.determinant() <= 1e-8) return;
      const solidMode = getSolidBatchMode(m);
      const plain = Boolean(solidMode);
      let key, targetMat;
      if (plain) {
        const rB = Math.round((m.roughness ?? 0.5) * 5) / 5;
        const mB = Math.round((m.metalness ?? 0.0) * 4) / 4;
        const eB = Math.round((m.envMapIntensity ?? 1.0) * 2) / 2;
        const vcKey = `${solidMode}|${rB}|${mB}|${eB}|${m.side ?? 0}`;
        targetMat = _archVcMatCache.get(vcKey);
        if (!targetMat) {
          const baseMat = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            roughness: rB,
            metalness: mB,
            envMapIntensity: eB,
            side: m.side ?? THREE.FrontSide,
            vertexColors: true,
          });
          if (solidMode === "sky") {
            const skyOpts = {
              cloudShadows: false,
              dualCascade: false,
              aerialPerspective: true,
              wetSurface: false,
              cloudStrength: 0.76,
              farFadeStart: 145.0,
              farFadeEnd: 215.0,
            };
            const skyKey = atmoCacheKey(skyOpts);
            baseMat.customProgramCacheKey = () => skyKey;
            baseMat.onBeforeCompile = (shader) => { applyWorldAtmosphere?.(shader, skyOpts); };
            targetMat = baseMat;
          } else {
            targetMat = wirePaddockAtmo(baseMat, "ApexArchVcBatch2026_v1");
          }
          _archVcMatCache.set(vcKey, targetMat);
        }
        key = `vc|${vcKey}|${node.castShadow ? 1 : 0}|${node.receiveShadow ? 1 : 0}|${node.userData?.skipShadowCast ? 1 : 0}|${node.layers.mask}`;
      } else {
        targetMat = m;
        key = `mat|${targetMat.uuid}|${node.castShadow ? 1 : 0}|${node.receiveShadow ? 1 : 0}|${node.userData?.skipShadowCast ? 1 : 0}|${node.layers.mask}`;
      }
      let b = byBucket.get(key);
      if (!b) {
        b = {
          material: targetMat,
          bakeColor: plain,
          cs: node.castShadow,
          rs: node.receiveShadow,
          ss: Boolean(node.userData?.skipShadowCast),
          layerMask: node.layers.mask,
          items: [],
        };
        byBucket.set(key, b);
      }
      b.items.push({ mesh: node, mat4: relMat.clone() });
      return;
    }
    const kids = node.children ? node.children.slice() : [];
    for (let i = 0; i < kids.length; i++) walk(kids[i]);
  };
  walk(parent);
  for (const b of byBucket.values()) {
    if (b.items.length < 2) continue;
    const parts = b.items.map(({ mesh, mat4 }) => {
      mesh.parent?.remove(mesh);
      const g = mesh.geometry.clone().applyMatrix4(mat4);
      if (b.bakeColor && mesh.material?.color) {
        const count = g.attributes.position.count;
        const cr = mesh.material.color.r, cg = mesh.material.color.g, cb = mesh.material.color.b;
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
      return g;
    });
    const out = new THREE.Mesh(mergeSimpleGeos(parts), b.material);
    out.castShadow = b.cs;
    out.receiveShadow = b.rs;
    out.layers.mask = b.layerMask;
    if (b.ss) out.userData.skipShadowCast = true;
    parent.add(out);
    for (const part of parts) part.dispose();
  }
}


/** Procedural recessed cast-iron slotted pit-lane drainage trench grating texture. */
function pitDrainGrateTexture() {
  const tex = printPanel(256, 64, (g, W, H) => {
    g.fillStyle = "#2c3138";
    g.fillRect(0, 0, W, H);
    // Outer steel curb flanges
    g.fillStyle = "#626a74";
    g.fillRect(0, 0, W, 7);
    g.fillRect(0, H - 7, W, 7);
    g.fillStyle = "#171a1f";
    g.fillRect(0, 7, W, 2);
    g.fillRect(0, H - 9, W, 2);
    // Repeating crisp transverse cast-iron drainage slots
    for (let x = 4; x < W; x += 12) {
      g.fillStyle = "#090b0e";
      g.fillRect(x, 11, 6, 18);
      g.fillRect(x, 35, 6, 18);
      g.fillStyle = "#525a64";
      g.fillRect(x + 6, 10, 2, H - 20);
    }
    // Center structural spine bar
    g.fillStyle = "#48505a";
    g.fillRect(0, 29, W, 6);
  });
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

// Recessed team bays have a real floor, service partitions and equipment.
// Only the rear cabinetry and the lintel numbers share printed atlases.
function paddock(pg, bays, width, height, venue, lampMaterial, glowMaterials = null, playerBoxLocalX = null, pitWallTopY = 1.15, wallSideLift = 0, windUniform = null, stalls = [], ahead = 1, wallShift = 0, apronHeight) {
  const w = width / bays;
  const detail = buildingDetails(pg);
  const { block, beam, add } = detail;
  const staff = buildingDetails(pg), staffAt = []; // on their own, so that better bodies can take their places
  const silver = 0xb8bec8, chrome = 0xd6dce4, white = 0xe8ecf0, rubber = 0x1a1d22;
  const carbon = 0x2d333d, graphite = 0x3b4350, teamJacket = 0x2e3848, red = 0xdc2620, brass = 0xc8a23e;
  const concrete = 0x9b9d99, concreteCap = 0xc8c9c4, galvSteel = 0xb0b8c2;

  // The house garage first, then the teams of the grid in their own colours, the first of them that carries white lettering
  const css = (hex) => "#" + hex.toString(16).padStart(6, "0");
  const light = (hex) => ((hex >> 16) * 0.3 + ((hex >> 8) & 255) * 0.59 + (hex & 255) * 0.11) / 255;
  const teamRoster = [{ num: "27", name: "ROSSAVEL RACING", hex: 0xdc2620, css: "#dc2620", sub: "#f4f6f9" }, ...TEAM_LIVERIES.filter((t) => t.number !== 27).map((t) => {
    const colours = [t.primaryHex, t.accentHex, t.secondaryHex], hex = colours.find((c) => light(c) > 0.12 && light(c) < 0.62) ?? t.secondaryHex;
    return { num: String(t.number).padStart(2, "0"), name: t.name.toUpperCase(), hex, css: css(hex), sub: css(colours.find((c) => c !== hex && Math.abs(light(c) - light(hex)) > 0.15) ?? t.highlightHex) };
  })];

  // Align active #27 APEX garage bay directly behind Player Box #27 (and NEVER close it!)
  const apexBay = playerBoxLocalX !== null
    ? Math.max(0, Math.min(bays - 1, Math.floor((width * 0.5 - playerBoxLocalX) / w)))
    : 0;
  // Every box has the garage of its team behind it; where no box is, tyres are kept behind a shutter
  const roster = new Map(TEAM_LIVERIES.map((t) => [t.id, teamRoster.find((r) => Number(r.num) === t.number)]));
  const spareBay = { num: "", name: "TYRE SERVICE", hex: 0x5b6672, css: "#5b6672", sub: "#c9d0d8" }, owner = new Array(bays).fill(null);
  owner[apexBay] = teamRoster[0];
  for (const st of stalls) {
    if (st.isPlayer) continue; let best = -1, most = w * 1.2;
    for (let i = 0; i < bays; i++) { const d = Math.abs(width * 0.5 - (i + 0.5) * w - st.x); if (!owner[i] && d < most) { most = d; best = i; } }
    if (best >= 0) owner[best] = roster.get(st.team) ?? null;
  }
  // The house team has the next garage as well, if it is free: there its crew waits between two stops (see pit-room.js)
  let crewBay = -1;
  if (stalls.length && playerBoxLocalX !== null) for (let i = 0; i < bays; i++) if (!owner[i] && Math.abs(ahead * (width * 0.5 - (i + 0.5) * w - playerBoxLocalX) - w * 0.5) < 0.5) { crewBay = i; owner[i] = teamRoster[0]; }
  if (!stalls.length) for (let i = 0; i < bays - 1; i++) owner[i] ??= teamRoster[1 + (i % (teamRoster.length - 1))];
  const bayTeam = (i) => owner[i] ?? spareBay, closed = (i) => !owner[i];
  // Every team fits out its garage in its own way (0 = the house team): panels, bands, where the tyres wait, a shutter left half down
  const fitOf = (i) => (i === apexBay || i === crewBay || closed(i) ? 0 : 1 + (Number(bayTeam(i).num || 0) + i) % 4);
  const wallTint = (i) => { const c = new THREE.Color(bayTeam(i).hex); return [[1, 1, 1], [1.55, 1.56, 1.60], [0.55, 0.60, 0.68], [0.45 + c.r * 1.1, 0.45 + c.g * 1.1, 0.45 + c.b * 1.1], [1.30, 1.18, 0.98]][fitOf(i)]; };

  // Shared emissive & special pit-complex geometry accumulators (batched to 1 draw call per material!)
  const telemetryQuads = [];
  const soffitQuads = [];
  const greenLensGeos = [];
  const redLensGeos = [];
  const tempDisplayGeos = [];
  const catchFenceGeos = [];
  const pushBoxTo = (arr, x, y, z, bw, bh, bd, rotX = 0, rotY = 0) => {
    const g = new THREE.BoxGeometry(bw, bh, bd);
    if (rotX) g.rotateX(rotX);
    if (rotY) g.rotateY(rotY);
    g.translate(x, y, z);
    arr.push(g);
  };
  const pushPlaneTo = (arr, x, y, z, pw, ph, rotX = 0, rotY = 0, u0 = 0, u1 = 1, v0 = 0, v1 = 1) => {
    const g = new THREE.PlaneGeometry(pw, ph);
    if (u0 !== 0 || u1 !== 1 || v0 !== 0 || v1 !== 1) {
      const uv = g.attributes.uv;
      for (let k = 0; k < uv.count; k++) {
        uv.setXY(k, u0 + uv.getX(k) * (u1 - u0), v0 + uv.getY(k) * (v1 - v0));
      }
    }
    if (rotX) g.rotateX(rotX);
    if (rotY) g.rotateY(rotY);
    g.translate(x, y, z);
    arr.push(g);
  };
  const pushDiscTo = (arr, x, y, z, r, rotX = 0, rotY = 0) => {
    const g = new THREE.CylinderGeometry(r, r, 0.025, 14);
    g.rotateX(Math.PI * 0.5);
    if (rotX) g.rotateX(rotX);
    if (rotY) g.rotateY(rotY);
    g.translate(x, y, z);
    arr.push(g);
  };

  // 1. High-Res Multi-Team Garage Header Fascia (512*bays x 96) matching Ref Photo 2
  const headers = printPanel(512 * bays, 96, (g, W, H) => {
    g.fillStyle = "#161a20";
    g.fillRect(0, 0, W, H);
    for (let i = 0; i < bays; ++i) {
      const tm = bayTeam(i);
      const isApex = i === apexBay;
      g.save();
      g.translate(i * 512, 0);
      // Carbon base with subtle diagonal 3K weave grain
      g.fillStyle = "#181d24";
      g.fillRect(0, 0, 512, H);
      g.fillStyle = "rgba(255,255,255,0.028)";
      for (let s = -H; s < 512; s += 10) {
        g.beginPath();
        g.moveTo(s, H); g.lineTo(s + H * 0.5, 0); g.lineTo(s + H * 0.5 + 3, 0); g.lineTo(s + 3, H);
        g.fill();
      }
      // Top & bottom brushed aluminum trim bars + bay joint
      g.fillStyle = "#0b0e12";
      g.fillRect(0, 0, 512, 6);
      g.fillRect(0, H - 5, 512, 5);
      g.fillRect(502, 0, 10, H);
      g.fillStyle = "#8a929c";
      g.fillRect(0, 6, 502, 2);

      if (isApex) {
        // Iconic Ref Photo 2 Box #27 bold crimson/white/carbon diagonal racing header!
        g.fillStyle = "#dc241e";
        g.beginPath();
        g.moveTo(96, 8); g.lineTo(426, 8); g.lineTo(392, H - 5); g.lineTo(62, H - 5);
        g.fill();
        // Twin crisp white speed slashes framing left & right #27 numbers
        g.fillStyle = "#f4f6fa";
        g.beginPath();
        g.moveTo(74, 8); g.lineTo(94, 8); g.lineTo(60, H - 5); g.lineTo(40, H - 5);
        g.fill();
        g.beginPath();
        g.moveTo(352, 8); g.lineTo(380, 8); g.lineTo(346, H - 5); g.lineTo(318, H - 5);
        g.fill();
        // Bold italic #27 on BOTH left and right flanks + the name of the team
        g.font = "italic 900 58px Arial, sans-serif";
        g.textAlign = "left";
        g.textBaseline = "alphabetic";
        g.lineWidth = 5;
        g.strokeStyle = "#ffffff";
        g.fillStyle = "#dc241e";
        g.strokeText("27", 72, 71, 86);
        g.fillText("27", 72, 71, 86);
        g.strokeText("27", 330, 71, 86);
        g.fillText("27", 330, 71, 86);
        g.fillStyle = "#ffffff";
        g.font = "italic 900 32px Arial, sans-serif";
        g.textAlign = "center";
        g.fillText("ROSSAVEL", 242, 48, 150);
        g.fillStyle = "#f2d2d0";
        g.font = "bold 14px Arial, sans-serif";
        g.fillText("RACING  ·  " + venue, 242, 72, 156);
      } else {
        // Authentic multi-team diagonal racing slash + bold car number + team name
        g.fillStyle = tm.css;
        g.beginPath();
        g.moveTo(0, 8); g.lineTo(148, 8); g.lineTo(114, H - 5); g.lineTo(0, H - 5);
        g.fill();
        g.fillStyle = tm.sub;
        g.beginPath();
        g.moveTo(154, 8); g.lineTo(170, 8); g.lineTo(136, H - 5); g.lineTo(120, H - 5);
        g.fill();
        g.fillStyle = "#ffffff";
        g.font = "italic 900 62px Arial, sans-serif";
        g.textAlign = "left";
        g.textBaseline = "alphabetic";
        g.fillText(tm.num, 16, 72, 96);
        g.fillStyle = "#e8edf2";
        g.font = "bold 24px Arial, sans-serif";
        g.fillText(tm.name, 178, 52, 248);
        g.fillStyle = "#929ca8";
        g.font = "bold 13px Arial, sans-serif";
        g.fillText(venue + (tm.num ? "  ·  GARAGE " + String(i + 1).padStart(2, "0") : ""), 178, 76, 248);
      }
      // Brushed aluminum ventilation louvers along right margin
      g.fillStyle = "#626b75";
      for (let j = 0; j < 6; j++) g.fillRect(444 + j * 8, 22, 4, 48);
      g.fillStyle = "#262c34";
      for (let j = 0; j < 6; j++) g.fillRect(444 + j * 8, 22, 1.5, 48);
      g.restore();
    }
  });
  printedFascia(pg, 0, height - 0.39, -0.238, width, 0.80, headers, 0.34);

  // 2. Walls of the open garages: tools, shelves, the sign of the team and its partners, all in one draw
  const open = []; for (let i = 0; i < bays; i++) if (!closed(i)) open.push({ x: width * 0.5 - (i + 0.5) * w, wide: w, tint: wallTint(i), team: TEAM_LIVERIES.findIndex((t) => t.number === Number(bayTeam(i).num)) });
  const inside = garageWalls(open), walls = new THREE.Mesh(inside.geo, wirePaddockAtmo(new THREE.MeshStandardMaterial({
    map: inside.map, emissiveMap: inside.map, emissive: 0xffffff, emissiveIntensity: 0.34, roughness: 0.62, metalness: 0.06, vertexColors: true,
  }), "PaddockGarageWalls", 0.56));
  walls.name = "Garage walls"; walls.receiveShadow = true; pg.add(walls);

  // Corrugated steel roller shutters for closed bays (with crimson base safety stripe)
  const shutterMap = printPanel(512, 256, (g, sw, sh) => {
    for (let k = 0; k < 32; k++) {
      g.fillStyle = k === 26 ? "#c42c24" : "#6c737c";
      g.fillRect(0, k * 8, sw, 8);
      g.fillStyle = "#343b44"; g.fillRect(0, k * 8, sw, 1);
      g.fillStyle = "#969da6"; g.fillRect(0, k * 8 + 1, sw, 1);
    }
    for (let k = 0; k < 6; k++) {
      g.fillStyle = "#1d232b"; g.fillRect(32 + k * 76, 86, 66, 26);
      g.fillStyle = "#6e7e92"; g.fillRect(34 + k * 76, 89, 62, 4);
    }
  });
  const doorMat = lampLit(wirePaddockAtmo(
    new THREE.MeshStandardMaterial({ map: shutterMap, roughness: 0.52, metalness: 0.30 }),
    "ApexPaddockDoor2026_v1",
    0.58,
  ));

  // Shared emissive & special materials (ZERO PointLights!)
  const soffitLedMat = wirePaddockAtmo(new THREE.MeshStandardMaterial({
    color: 0xdce6f0,
    emissive: 0xf4f8ff,
    emissiveIntensity: 2.35,
    roughness: 0.18,
    metalness: 0.05,
  }), "ApexPaddockSoffitLed2026_v1", 0.35, false);
  if (glowMaterials) registerGlow(glowMaterials, soffitLedMat, 2.35, 0.55);

  const telemetryTex = paintScreens();
  const telemetryTimeU = windUniform || { value: 0 };
  const telemetryScreenMat = new THREE.MeshStandardMaterial({
    map: telemetryTex,
    emissiveMap: telemetryTex,
    emissive: 0xffffff,
    emissiveIntensity: 0.9,
    roughness: 0.16,
    metalness: 0.12,
    envMapIntensity: 0.9,
  });
  telemetryScreenMat.customProgramCacheKey = () => "PitScreens";
  telemetryScreenMat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = telemetryTimeU;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uWindTime;")
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        #ifdef USE_EMISSIVEMAP
        {
          // a cursor runs over the curves of the car, and in the times the row of whoever crosses the line lights up
          vec2 sc = vEmissiveMapUv * 4.0, cell = floor(sc), p = sc - cell; float px = fwidth(sc.x) + 1e-4;
          if (cell == vec2(2.0, 3.0) && p.x > 0.18 && p.x < 0.967 && p.y > 0.04 && p.y < 0.865) {
            float d = p.x - mix(0.18, 0.967, fract(uWindTime * 0.09));
            totalEmissiveRadiance *= 1.0 - 0.85 * step(0.0, d) * (1.0 - smoothstep(0.05, 0.09, d));
            totalEmissiveRadiance += vec3(0.5, 0.56, 0.62) * (1.0 - smoothstep(px, 2.0 * px, abs(d)));
          }
          if (cell == vec2(0.0, 3.0)) { float row = floor((1.0 - p.y - 0.118) / 0.1007); if (row == mod(floor(uWindTime * 0.31) * 3.0, 8.0) && row >= 0.0) totalEmissiveRadiance += vec3(0.05, 0.07, 0.09) * step(fract(uWindTime * 0.31), 0.5); }
        }
        #endif`,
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
  if (glowMaterials) registerGlow(glowMaterials, telemetryScreenMat, 0.9, 0.55);

  // Static non-player pit-gantry release pods: NEVER light simultaneous GREEN + RED!
  // Keep green lenses unlit dark-tinted standby glass (0.0 emissive, excluded from glowMaterials)
  // and red lenses subtle standby dim-red (0.35) only.
  const ledGreenMat = wirePaddockAtmo(new THREE.MeshStandardMaterial({
    color: 0x0c1e12,
    emissive: 0x06140a,
    emissiveIntensity: 0.0,
    roughness: 0.18,
    metalness: 0.12,
  }), "ApexPitReleaseGreen2026_v2", 0.30, false);

  const ledRedMat = wirePaddockAtmo(new THREE.MeshStandardMaterial({
    color: 0x260c0c,
    emissive: 0xd82218,
    emissiveIntensity: 0.35,
    roughness: 0.18,
    metalness: 0.10,
  }), "ApexPitReleaseRed2026_v2", 0.30, false);
  if (glowMaterials) registerGlow(glowMaterials, ledRedMat, 0.35, 0.25);

  const tempBoxGlowMat = wirePaddockAtmo(new THREE.MeshStandardMaterial({
    color: 0x102230,
    emissive: 0x56ccff,
    emissiveIntensity: 1.75,
    roughness: 0.18,
    metalness: 0.10,
  }), "ApexPitTempBox2026_v1", 0.35, false);
  if (glowMaterials) registerGlow(glowMaterials, tempBoxGlowMat, 1.75, 0.55);

  // 3. Floor: joints, tape for the car, tyre marks and the light of the lamps above it
  const floor = garageFloor(bays), slab = new THREE.PlaneGeometry(width, 5.8, 1, 4), lie = slab.attributes.position;
  for (let i = 0; i < lie.count; i++) lie.setZ(i, lie.getY(i) < -2.8 ? 0.040 : lie.getY(i) < -1.4 ? 0.024 : 0); // the land rises behind the building
  const deck = new THREE.Mesh(
    slab,
    wirePaddockAtmo(new THREE.MeshStandardMaterial({
      map: floor, emissiveMap: floor, emissive: 0xffffff, emissiveIntensity: 0.34,
      roughness: 0.30,
      metalness: 0.12,
      envMapIntensity: 1.15,
    }), "ApexPaddockDeck2026_v2", 0.52),
  );
  deck.name = "Pit garage epoxy floor";
  deck.rotation.x = -Math.PI / 2;
  deck.position.set(0, 0.036, 2.75);
  pg.add(deck);

  // Upgraded sculpted motorsport garage engineer / pit-wall crew helper (helmets OR comm headsets!)
  function crew(x, z, uniform, yaw, opts = {}) {
    const { helmeted = false, seated = false, yBase = 0 } = opts;
    const { block, beam, add } = staff;
    staffAt.push({ x, y: yBase, z, yaw: yaw + Math.PI, seated, helmeted, color: uniform });
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    const loc = (h, v, d) => [x + h * cos + d * sin, v + yBase, z - h * sin + d * cos];
    const skin = 0xc48e72;
    const yDrop = seated ? -0.28 : 0.0;
    for (const s of [-1, 1]) {
      if (seated) {
        beam(...loc(s * 0.10, 0.62, 0.02), ...loc(s * 0.11, 0.54, -0.28), 0.068, carbon, 7);
        beam(...loc(s * 0.11, 0.54, -0.28), ...loc(s * 0.12, 0.14, -0.24), 0.056, carbon, 7);
        block(...loc(s * 0.12, 0.08, -0.30), 0.12, 0.10, 0.24, rubber, 0, yaw);
      } else {
        beam(...loc(s * 0.10, 0.88, 0), ...loc(s * 0.125, 0.48, s * 0.03), 0.074, carbon, 7);
        beam(...loc(s * 0.125, 0.48, s * 0.03), ...loc(s * 0.135, 0.11, s * 0.05), 0.060, carbon, 7);
        block(...loc(s * 0.135, 0.075, s * 0.05 - 0.04), 0.13, 0.11, 0.26, rubber, 0, yaw);
      }
      // Upper arm + bent forearm + fireproof dark glove
      beam(...loc(s * 0.21, 1.38 + yDrop, 0), ...loc(s * 0.24, 1.10 + yDrop, -0.05), 0.062, uniform, 7);
      beam(...loc(s * 0.24, 1.10 + yDrop, -0.05), ...loc(s * 0.16, 1.06 + yDrop, -0.28), 0.050, uniform, 7);
      add(new THREE.SphereGeometry(0.052, 7, 6), rubber, ...loc(s * 0.155, 1.05 + yDrop, -0.31));
    }
    // Athletic torso + broad shoulders + crisp team racing stripe
    add(new THREE.CylinderGeometry(0.22, 0.175, 0.56, 9).scale(1.04, 1, 0.66).rotateY(yaw), uniform, x, 1.16 + yDrop + yBase, z);
    add(new THREE.CylinderGeometry(0.24, 0.21, 0.14, 9).scale(1.06, 1, 0.66).rotateY(yaw), carbon, x, 1.38 + yDrop + yBase, z);
    block(...loc(0, 1.24 + yDrop, -0.142), 0.34, 0.052, 0.025, white, 0, yaw);
    block(...loc(0, 1.18 + yDrop, -0.140), 0.34, 0.036, 0.024, red, 0, yaw);
    // Neck + head + either smooth full-face pit helmet OR over-ear race communication headset + boom mic
    add(new THREE.CylinderGeometry(0.058, 0.064, 0.10, 8), skin, x, 1.48 + yDrop + yBase, z);
    if (helmeted) {
      add(new THREE.SphereGeometry(0.144, 14, 10).scale(0.94, 1.06, 1.10).rotateY(yaw), white, x, 1.62 + yDrop + yBase, z);
      // Flush curved dark iridium wrap-around visor (zero boxy brick protrusion!)
      add(new THREE.CylinderGeometry(0.142, 0.140, 0.072, 12, 1, true, Math.PI - 0.78, 1.56).rotateY(yaw), 0x101824, ...loc(0, 1.62 + yDrop, -0.015));
      for (const s of [-1, 1]) {
        add(new THREE.CylinderGeometry(0.044, 0.044, 0.032, 8).rotateZ(Math.PI * 0.5).rotateY(yaw), carbon, ...loc(s * 0.135, 1.60 + yDrop, 0));
      }
    } else {
      add(new THREE.SphereGeometry(0.122, 10, 8).scale(0.92, 1.12, 1.0).rotateY(yaw), skin, x, 1.61 + yDrop + yBase, z);
      add(new THREE.SphereGeometry(0.125, 10, 7, 0, Math.PI * 2, 0, Math.PI * 0.54).rotateY(yaw), 0x302924, x, 1.63 + yDrop + yBase, z);
      // Team over-ear radio headset (twin earcups + silver headband + boom mic)
      for (const s of [-1, 1]) {
        add(new THREE.CylinderGeometry(0.050, 0.050, 0.042, 8).rotateZ(Math.PI * 0.5).rotateY(yaw), graphite, ...loc(s * 0.124, 1.61 + yDrop, 0));
        add(new THREE.CylinderGeometry(0.034, 0.034, 0.048, 8).rotateZ(Math.PI * 0.5).rotateY(yaw), red, ...loc(s * 0.129, 1.61 + yDrop, 0));
      }
      add(new THREE.TorusGeometry(0.132, 0.013, 6, 12, Math.PI).rotateY(yaw), silver, x, 1.62 + yDrop + yBase, z);
      beam(...loc(0.12, 1.59 + yDrop, -0.02), ...loc(0.03, 1.55 + yDrop, -0.14), 0.008, silver, 5);
    }
  }

  // Helper: Stacked 3-High Slicks in Quilted Electric Tire-Blanket Warmers + Digital Temp Boxes + Floor Power Cord
  const addTireWarmerStack = (tx, tz, bandColor) => {
    // Low wheeled dolly base + 4 swivel casters
    block(tx, 0.075, tz, 0.72, 0.055, 0.72, graphite);
    for (const cx of [-0.26, 0.26]) {
      for (const cz of [-0.26, 0.26]) {
        add(new THREE.CylinderGeometry(0.032, 0.032, 0.036, 8).rotateZ(Math.PI * 0.5), rubber, tx + cx, 0.032, tz + cz);
      }
    }
    // 3 stacked quilted thermal tire blankets + crimson/team straps + digital temperature boxes
    for (let j = 0; j < 3; j++) {
      const ty = 0.255 + j * 0.308;
      const tyre = warmTyre(Math.PI + (j - 1) * 0.35), off = (j - 1) * 0.012;
      tyre.body.forEach((part, n) => add(part, n === 1 ? 0x07080a : n ? 0xa4abb5 : 0x3d444f, tx + off, ty, tz)); tyre.seams.forEach((part) => add(part, 0x6d7683, tx + off, ty, tz));
      add(tyre.band, bandColor, tx + off, ty, tz);
      // Mounted digital temperature controller box on pit-facing (-Z) face
      block(tx, ty, tz - 0.352, 0.135, 0.115, 0.044, silver);
      block(tx, ty, tz - 0.370, 0.105, 0.082, 0.018, carbon);
      pushBoxTo(tempDisplayGeos, tx, ty + 0.01, tz - 0.382, 0.078, 0.042, 0.008);
    }
    // Coiled black floor power umbilical loops tucked tightly beside dolly
    add(new THREE.TorusGeometry(0.14, 0.014, 6, 14).rotateX(Math.PI * 0.5), rubber, tx + 0.24, 0.050, tz - 0.30);
    beam(tx + 0.24, 0.052, tz - 0.22, tx + 0.34, 0.052, tz + 0.22, 0.014, rubber, 6);
  };

  // Helper: Upright Red Anodized Formula Quick-Lift Front Jack (Ref Photo 2!)
  const addQuickLiftJack = (jx, jz) => {
    // Low carbon nose-cradle scoop + rear rolling wheels
    block(jx, 0.048, jz - 0.12, 0.24, 0.028, 0.26, carbon);
    block(jx, 0.095, jz + 0.04, 0.34, 0.09, 0.12, red);
    for (const s of [-1, 1]) {
      add(new THREE.CylinderGeometry(0.082, 0.082, 0.052, 12).rotateZ(Math.PI * 0.5), rubber, jx + s * 0.21, 0.082, jz + 0.05);
      add(new THREE.CylinderGeometry(0.044, 0.044, 0.056, 10).rotateZ(Math.PI * 0.5), silver, jx + s * 0.21, 0.082, jz + 0.05);
      // Twin upright brushed-aluminum handle rails
      beam(jx + s * 0.14, 0.12, jz + 0.04, jx + s * 0.14, 1.05, jz + 0.08, 0.016, chrome, 6);
    }
    // Central anodized red hydraulic lift cylinder + top T-handle crossbar
    add(new THREE.CylinderGeometry(0.048, 0.054, 0.74, 10), red, jx, 0.48, jz + 0.05);
    block(jx, 0.78, jz + 0.06, 0.28, 0.06, 0.07, silver);
    beam(jx - 0.17, 1.05, jz + 0.08, jx + 0.17, 1.05, jz + 0.08, 0.018, chrome, 6);
  };

  // Helper: 3-Cylinder Galvanized Pressurized Nitrogen Bottle Cage (Ref Photo 2!)
  const addNitrogenCage = (nx, nz) => {
    const cw = 0.78, ch = 1.48, cd = 0.38;
    // Steel floor plate + corner stanchions + safety retention rails
    block(nx, 0.055, nz, cw, 0.05, cd, galvSteel);
    for (const sx of [-cw * 0.48, cw * 0.48]) {
      for (const sz of [-cd * 0.46, cd * 0.46]) {
        beam(nx + sx, 0.06, nz + sz, nx + sx, ch, nz + sz, 0.018, galvSteel, 6);
      }
    }
    for (const ry of [0.68, ch]) {
      beam(nx - cw * 0.48, ry, nz - cd * 0.46, nx + cw * 0.48, ry, nz - cd * 0.46, 0.015, galvSteel, 6);
      beam(nx - cw * 0.48, ry, nz + cd * 0.46, nx + cw * 0.48, ry, nz + cd * 0.46, 0.015, galvSteel, 6);
      beam(nx - cw * 0.48, ry, nz - cd * 0.46, nx - cw * 0.48, ry, nz + cd * 0.46, 0.015, galvSteel, 6);
      beam(nx + cw * 0.48, ry, nz - cd * 0.46, nx + cw * 0.48, ry, nz + cd * 0.46, 0.015, galvSteel, 6);
    }
    // 3 tall dark-grey pressurized N2 cylinders with spherical shoulders & brass regulators
    for (let c = -1; c <= 1; c++) {
      const cx = nx + c * 0.225;
      add(new THREE.CylinderGeometry(0.098, 0.098, 1.14, 12), 0x363d46, cx, 0.65, nz);
      add(new THREE.SphereGeometry(0.098, 10, 7, 0, Math.PI * 2, 0, Math.PI * 0.5), 0x454e59, cx, 1.22, nz);
      add(new THREE.CylinderGeometry(0.026, 0.032, 0.11, 8), brass, cx, 1.35, nz);
      add(new THREE.CylinderGeometry(0.036, 0.036, 0.022, 8).rotateX(Math.PI * 0.5), silver, cx + 0.04, 1.37, nz - 0.03);
    }
  };

  // Helper: Rolling Black Aluminum-Trimmed Road Flight Case (Ref Photo 1 & Ref Photo 2!)
  const addFlightCase = (fx, fz, fw = 0.86, fh = 0.72, fd = 0.56, accentCol = red, yOff = 0) => {
    block(fx, yOff + 0.08 + fh * 0.5, fz, fw, fh, fd, carbon);
    // Bright aluminum corner edge extrusions & butterfly latches
    for (const sx of [-1, 1]) {
      block(fx + sx * fw * 0.5, yOff + 0.08 + fh * 0.5, fz - fd * 0.5, 0.032, fh + 0.02, 0.032, chrome);
      block(fx + sx * fw * 0.5, yOff + 0.08 + fh * 0.5, fz + fd * 0.5, 0.032, fh + 0.02, 0.032, chrome);
      block(fx + sx * fw * 0.24, yOff + 0.08 + fh * 0.76, fz - fd * 0.51, 0.085, 0.075, 0.02, silver);
      for (const sz of [-1, 1]) {
        add(new THREE.CylinderGeometry(0.036, 0.036, 0.03, 8).rotateZ(Math.PI * 0.5), rubber, fx + sx * (fw * 0.38), yOff + 0.038, fz + sz * (fd * 0.36));
      }
    }
    block(fx, yOff + 0.08 + fh, fz, fw + 0.02, 0.028, fd + 0.02, silver);
    block(fx, yOff + 0.08 + fh * 0.76, fz - fd * 0.505, fw, 0.026, 0.012, accentCol);
  };

  // Helper: Wheeled Spare Carbon AR-01 Front-Wing Trolley inside garage mouth (Ref Photo 2!)
  const addFrontWingTrolley = (wx, wz, accentCol) => {
    // Tubular steel wheeled trolley frame + push handle
    for (const s of [-1, 1]) {
      beam(wx + s * 0.42, 0.10, wz - 0.32, wx + s * 0.42, 0.10, wz + 0.34, 0.018, chrome, 6);
      beam(wx + s * 0.28, 0.10, wz + 0.24, wx + s * 0.28, 0.96, wz + 0.28, 0.018, chrome, 6);
      beam(wx + s * 0.36, 0.10, wz - 0.18, wx + s * 0.36, 0.34, wz - 0.10, 0.016, graphite, 6);
      for (const cz of [-0.28, 0.30]) {
        add(new THREE.CylinderGeometry(0.044, 0.044, 0.03, 8).rotateZ(Math.PI * 0.5), rubber, wx + s * 0.42, 0.046, wz + cz);
      }
    }
    beam(wx - 0.42, 0.10, wz - 0.30, wx + 0.42, 0.10, wz - 0.30, 0.018, chrome, 6);
    beam(wx - 0.42, 0.10, wz + 0.32, wx + 0.42, 0.10, wz + 0.32, 0.018, chrome, 6);
    beam(wx - 0.28, 0.96, wz + 0.28, wx + 0.28, 0.96, wz + 0.28, 0.018, chrome, 6);

    // Sculpted 3D Formula Spare Front Wing resting in cradle (width ~1.72 m!)
    // Center mainplane & swept outer carbon wing halves
    block(wx, 0.36, wz - 0.14, 0.56, 0.032, 0.40, carbon);
    for (const s of [-1, 1]) {
      // Swept lower carbon mainplane
      block(wx + s * 0.54, 0.37, wz - 0.04, 0.62, 0.030, 0.36, carbon, 0.04, -s * 0.16);
      // Stacked upper dual carbon aero flaps
      block(wx + s * 0.50, 0.435, wz + 0.06, 0.58, 0.024, 0.24, 0x242a34, 0.24, -s * 0.16);
      block(wx + s * 0.48, 0.495, wz + 0.14, 0.52, 0.020, 0.16, carbon, 0.36, -s * 0.16);
      // Team-color leading pinstripe along flap edge
      block(wx + s * 0.50, 0.498, wz + 0.15, 0.52, 0.012, 0.03, accentCol, 0.36, -s * 0.16);
      // Tall curved sculpted carbon & team-color endplate + outer diveplane
      block(wx + s * 0.86, 0.49, wz + 0.04, 0.032, 0.28, 0.48, carbon);
      block(wx + s * 0.875, 0.52, wz + 0.06, 0.016, 0.21, 0.42, accentCol);
      block(wx + s * 0.90, 0.44, wz + 0.02, 0.055, 0.016, 0.26, carbon, 0.18, 0);
    }
    // Sculpted tapered nose cone stub & twin vertical aero pylons (Ref Photo 2!)
    for (const s of [-1, 1]) {
      block(wx + s * 0.08, 0.44, wz - 0.06, 0.024, 0.15, 0.24, carbon);
    }
    block(wx, 0.56, wz + 0.05, 0.18, 0.11, 0.72, accentCol, -0.34, 0);
    block(wx, 0.62, wz + 0.10, 0.12, 0.03, 0.62, white, -0.34, 0);
    block(wx, 0.45, wz - 0.28, 0.15, 0.06, 0.18, carbon, -0.14, 0);
  };

  // Helper: a rack with two rows of wheels: round shoulders, a rim in the middle, the colour of the compound as a ring on the sidewall
  const tyreRack = (rackX, rackZ, seed) => {
    for (const endZ of [-0.88, 0.88]) {
      beam(rackX - 0.30, 0.04, rackZ + endZ, rackX - 0.30, 1.76, rackZ + endZ, 0.028, silver, 6);
      beam(rackX + 0.30, 0.04, rackZ + endZ, rackX + 0.30, 1.76, rackZ + endZ, 0.028, silver, 6);
    }
    for (const tierY of [0.36, 1.16]) {
      beam(rackX - 0.22, tierY, rackZ - 0.90, rackX - 0.22, tierY, rackZ + 0.90, 0.024, graphite, 6);
      beam(rackX + 0.22, tierY, rackZ - 0.90, rackX + 0.22, tierY, rackZ + 0.90, 0.024, graphite, 6);
      const compound = [0xe42622, 0xf2c822, 0xe8ecf0, 0x2f9e4f, 0xf2c822][(seed + (tierY < 0.8 ? 0 : 2)) % 5];
      for (let t = 0; t < 4; t++) {
        const tz = rackZ - 0.58 + t * 0.39, ty = tierY + 0.275;
        // Only the outer two show a side of their own: rims and inner walls of the others would never be seen
        add(new THREE.LatheGeometry([[0.205, 0.095], [0.216, 0.135], [0.285, 0.140], [0.319, 0.112], [0.319, -0.112], [0.285, -0.140], [0.216, -0.135]].slice(0, t === 3 ? 7 : 5).map(([r, y]) => new THREE.Vector2(r, -y)), 14).rotateX(Math.PI * 0.5), rubber, rackX, ty, tz);
        if (t === 3) add(new THREE.CircleGeometry(0.22, 12), 0x3a424c, rackX, ty, tz + 0.1);
        if (t === 0) {
          add(new THREE.CircleGeometry(0.21, 12).rotateY(Math.PI), 0x3a424c, rackX, ty, tz - 0.092);
          add(new THREE.RingGeometry(0.085, 0.150, 10).rotateY(Math.PI), 0x12151a, rackX, ty, tz - 0.094); add(new THREE.CircleGeometry(0.034, 6).rotateY(Math.PI), chrome, rackX, ty, tz - 0.097);
        }
        add(new THREE.RingGeometry(0.252, 0.274, 14).rotateY(Math.PI), compound, rackX, ty, tz - 0.1425);
      }
    }
  };

  for (let i = 0; i < bays; i++) {
    const x = width * 0.5 - (i + 0.5) * w;
    const tm = bayTeam(i);
    const accent = tm.hex;
    const isApex = i === apexBay;
    const r = x + w * 0.5;
    const innerHalf = Math.max(2.2, w * 0.5 - 0.36);
    const fit = fitOf(i), mix = (hex, k) => new THREE.Color(hex).multiplyScalar(k).getHex();
    const panel = [carbon, 0xc3c9d0, 0x4c5763, mix(accent, 0.42), 0x8f98a1][fit], bands = [[2.22, 0.07, 2.98, 0.05], [0.62, 0.90, 2.98, 0.05], [2.22, 0.30, 2.84, 0.05], [1.30, 0.05, 2.98, 0.12], [0.30, 0.52, 1.18, 0.10]][fit];

    // Concrete bay dividing wall + protective front steel bumper & fire extinguisher
    block(r, 1.95, 2.75, 0.17, 3.90, 5.5, graphite);
    block(r - 0.112, 1.91, 2.8, 0.062, 3.74, 5.48, carbon);
    block(r, 1.39, -0.058, 0.29, 2.78, 0.19, silver);
    block(r, 0.55, -0.16, 0.33, 0.78, 0.055, fit ? accent : red);
    if (fit) block(r, 1.86, -0.156, 0.30, 1.80, 0.016, fit === 1 ? white : fit === 3 ? accent : graphite);
    block(x, height - 0.39, -0.076, w, 0.80, 0.30, carbon);
    block(x, 3.36, 0.04, w - 0.22, 0.092, 0.44, silver);

    // Linear recessed exterior overhang soffit LED light strips (Ref Photo 1!)
    for (const sxOff of [-w * 0.22, w * 0.22]) {
      block(x + sxOff, 4.19, -1.15, w * 0.26, 0.045, 0.16, graphite);
      pushBoxTo(soffitQuads, x + sxOff, 4.16, -1.15, w * 0.24, 0.025, 0.11);
    }

    if (closed(i)) {
      const slats = new THREE.PlaneGeometry(w - 0.39, 3.41, 1, 6), lit = slats.getAttribute("position"), glow = new Float32Array(lit.count);
      for (let k = 0; k < glow.length; k++) glow[k] = Math.min(1, 3 * lampAt(x, 1.73 + lit.getY(k), 0.1, 0, 0, -1, w, width / 2)); // the strips under the roof shine down on it
      slats.setAttribute("aLamp", new THREE.BufferAttribute(glow, 1));
      const shutter = new THREE.Mesh(slats, doorMat);
      shutter.position.set(x, 1.73, 0.176);
      shutter.rotation.y = Math.PI;
      pg.add(shutter);
      continue;
    }

    // Gloss-carbon interior modular side partition walls with crimson/team horizontal stripe (Ref Photo 2!)
    for (const side of [-1, 1]) {
      const wx = x + side * (innerHalf - 0.04);
      block(wx, 1.55, 2.72, 0.08, 3.04, 4.95, panel);
      block(wx - side * 0.046, bands[0], 2.72, 0.015, bands[1], 4.92, accent);
      block(wx - side * 0.046, bands[2], 2.72, 0.015, bands[3], 4.92, accent);
    }
    if (fit === 2 || fit === 4) { // the roller shutter hangs down a little
      const drop = fit === 2 ? 0.62 : 0.36, top = 3.33;
      block(x, top - drop / 2, 0.16, w - 0.42, drop, 0.03, 0xa3aab1); block(x, top - drop, 0.15, w - 0.42, 0.07, 0.06, accent);
      for (let k = 1; k < drop / 0.12; k++) block(x, top - k * 0.12, 0.143, w - 0.42, 0.014, 0.006, 0x676e76);
    }
    // Red emergency pit fire extinguisher tucked inside column edge
    add(new THREE.CylinderGeometry(0.072, 0.072, 0.48, 10), red, x + (innerHalf - 0.14), 0.28, 0.32);
    add(new THREE.CylinderGeometry(0.028, 0.036, 0.09, 8), carbon, x + (innerHalf - 0.14), 0.56, 0.32);

    // Suspended Backlit Overhead White LED Ceiling Light-Raft (Ref Photo 2!)
    const raftW = Math.min(w * 0.66, 4.6);
    const raftD = 2.65;
    const raftZ = 2.35;
    const raftY = 3.22;
    block(x, raftY, raftZ - raftD * 0.5, raftW, 0.14, 0.12, carbon);
    block(x, raftY, raftZ + raftD * 0.5, raftW, 0.14, 0.12, carbon);
    block(x - raftW * 0.5, raftY, raftZ, 0.12, 0.14, raftD, carbon);
    block(x + raftW * 0.5, raftY, raftZ, 0.12, 0.14, raftD, carbon);
    block(x, raftY, raftZ, raftW - 0.16, 0.09, 0.07, graphite);
    block(x, raftY, raftZ, 0.07, 0.09, raftD - 0.16, graphite);
    for (const hsx of [-raftW * 0.42, raftW * 0.42]) {
      for (const hsz of [-raftD * 0.40, raftD * 0.40]) {
        beam(x + hsx, raftY + 0.07, raftZ + hsz, x + hsx, 3.92, raftZ + hsz, 0.016, chrome, 6);
      }
    }
    // 2x2 glowing backlit white ceiling light-raft diffuser panels
    for (const lx of [-raftW * 0.24, raftW * 0.24]) {
      for (const lz of [-raftD * 0.24, raftD * 0.24]) {
        pushBoxTo(soffitQuads, x + lx, raftY - 0.03, raftZ + lz, raftW * 0.44, 0.04, raftD * 0.42);
      }
    }
    // Additional front & rear linear garage ceiling tube fixtures
    for (const lz of [0.42, 4.58]) {
      pushBoxTo(soffitQuads, x, 3.24, lz, w * 0.56, 0.045, 0.13);
      block(x, 3.31, lz, w * 0.58, 0.08, 0.17, graphite);
    }

    const rearScreens = () => { // The two wide monitors on the rear wall run as well: the line of the lap beside the times
      for (const ms of [-1, 1]) for (const half of [0, 1]) pushPlaneTo(telemetryQuads, x + ms * 2.265 + (half ? -0.535 : 0.535), 2.565, 5.262, 1.03, 0.68, 0, Math.PI, ...screenAt(ms < 0 ? [SCREEN.TIMES, SCREEN.MAP][half] : [teamScreen, SCREEN.RADAR + (i + half) % 4][half]));
    };
    const teamScreen = SCREEN.TEAM + Math.max(0, TEAM_LIVERIES.findIndex((t) => t.number === Number(tm.num)));
    if (i === crewBay) { // stools instead of desks
      rearScreens();
      for (const [g, along] of STOOLS) {
        const sx = playerBoxLocalX + ahead * along, sz = g - DOOR_AT;
        add(new THREE.CylinderGeometry(0.175, 0.165, 0.055, 12), carbon, sx, 0.47, sz); add(new THREE.CylinderGeometry(0.179, 0.179, 0.018, 12, 1, true), red, sx, 0.468, sz);
        add(new THREE.CylinderGeometry(0.026, 0.030, 0.40, 8), chrome, sx, 0.25, sz); add(new THREE.CylinderGeometry(0.19, 0.205, 0.03, 12), graphite, sx, 0.058, sz);
      }
      tyreRack(x + ahead * (innerHalf - 0.44), 3.55, i);
      continue;
    }

    // Dual-Monitor Glowing Engineering Workstation inside rear bay (z = 3.45, Ref Photo 2!)
    const wsX = x + (i % 2 ? -0.35 : 0.35);
    const wsZ = 3.48;
    block(wsX, 0.54, wsZ, 1.72, 1.00, 0.74, carbon);
    block(wsX, 1.07, wsZ, 1.78, 0.06, 0.80, silver);
    for (let dr = 0; dr < 4; dr++) {
      block(wsX - 0.44, 0.22 + dr * 0.19, wsZ - 0.38, 0.72, 0.16, 0.03, silver);
      block(wsX - 0.44, 0.25 + dr * 0.19, wsZ - 0.40, 0.56, 0.02, 0.02, graphite);
    }
    // Twin angled glowing telemetry monitors facing -Z (visible through open garage mouth!)
    for (const ms of [-0.42, 0.42]) {
      beam(wsX + ms, 1.10, wsZ + 0.14, wsX + ms, 1.54, wsZ + 0.12, 0.022, silver, 6);
      block(wsX + ms, 1.56, wsZ + 0.08, 0.76, 0.46, 0.05, carbon, 0, ms > 0 ? -0.10 : 0.10);
      pushPlaneTo(
        telemetryQuads,
        wsX + ms, 1.56, wsZ + 0.046,
        0.70, 0.40,
        0, Math.PI + (ms > 0 ? -0.10 : 0.10),
        ...screenAt(ms < 0 ? teamScreen : SCREEN.TRACES + (i * 2) % 6),
      );
    }
    rearScreens();

    // Rolling aluminum-trimmed road flight cases tucked along garage side walls (Ref Photo 1 & 2)
    const sideSign = isApex ? 1 : (i % 2 ? 1 : -1);
    addFlightCase(x - sideSign * (innerHalf - 0.52), 1.98, 0.84, 0.70, 0.54, accent);
    addFlightCase(x - sideSign * (innerHalf - 0.48), 2.72, 0.76, 0.56, 0.48, accent);

    // 2-tier tubular steel spare slick tire rack along rear side wall (z = 3.55, Ref Photo 1!)
    tyreRack(x + sideSign * (innerHalf - 0.44), 3.55, i);

    // Garage mouth equipment — STRICTLY z >= -0.58 (huge clearance behind driveable pit lane z = -0.85 .. -4.45!)
    // On active #27 APEX bay, keep mouth framing clean (zero double-stacking with race-day-world Box #27 warmers/jack/N2!)
    // and showcase the spare carbon AR-01 front-wing trolley prominently in the open garage bay!
    if (isApex) {
      addNitrogenCage(x + sideSign * (innerHalf - 0.44), 1.65);
      addFlightCase(x - sideSign * (innerHalf - 0.54), 1.18, 0.86, 0.72, 0.56, red);
    } else {
      addNitrogenCage(x + sideSign * (innerHalf - 0.44), 0.16);
      const mouth = fit % 2 ? sideSign : -sideSign, off = fit % 2 ? 1.16 : 0.52;
      addTireWarmerStack(x + mouth * (innerHalf - off), -0.22, accent);
      addQuickLiftJack(x + mouth * (innerHalf - off - 0.54), -0.22);
    }

    // Wheeled Spare Carbon AR-01 Front-Wing Trolley inside bay mouth (z = +1.25 on #27, +1.15 on alternating bays, Ref Photo 2!)
    if (isApex || i % 2 === 0) {
      addFrontWingTrolley(x + (isApex ? 0.0 : -sideSign * 0.22), isApex ? 1.25 : 1.15, accent);
    }

    // 4. Upgraded Overhead 3K Carbon Swing-Arm Gantry Booms (ALL parts strictly y >= 2.30 m!)
    // Stow booms on extreme pit-entry/pit-exit corner bays (i === 0 or i === bays - 1) so the overhead
    // PIT IN / PIT EXIT speed boards & 5-lamp traffic light tree stay 100% unobstructed, AND skip
    // legacy overhead boom/lamp/reel props across Box #27's player bay span so Box #27's bespoke animated
    // 10-person gantry, braided hoses & mutually-exclusive lamps in race-day-world.js have ZERO duplicates!
    const isEndBay = i === 0 || i === bays - 1;
    const inPlayerBaySpan = isApex
      || (bays > 4 && playerBoxLocalX !== null && Math.abs(x - playerBoxLocalX) < Math.max(4.6, w * 0.65));
    if (!isEndBay && !inPlayerBaySpan) {
      const boomX = x + (i % 2 ? -0.35 : 0.35);
      const boomEndZ = -3.48;
      // Swivel mast & column mount collar
      block(boomX, 3.44, -0.06, 0.28, 0.54, 0.28, carbon);
      add(new THREE.CylinderGeometry(0.115, 0.125, 0.48, 10), chrome, boomX, 3.44, -0.14);
      // Thick cylindrical 3K carbon-fiber boom tube extending cleanly above pit box
      beam(boomX, 3.46, -0.08, boomX, 3.32, boomEndZ, 0.085, carbon, 10);
      // Machined silver billet aluminum clamp rings along carbon boom (Ref Photo 2!)
      const clampZs = [-0.82, -1.68, -2.54, -3.36];
      const boomSpan = Math.abs(boomEndZ) - 0.08;
      for (const cz of clampZs) {
        const cy = 3.46 + (3.32 - 3.46) * ((-cz - 0.08) / boomSpan);
        add(new THREE.CylinderGeometry(0.098, 0.098, 0.115, 10).rotateX(Math.PI * 0.5), chrome, boomX, cy, cz);
      }
      // Taut steel diagonal tension tie-rod from high column bracket down to boom clamp collar
      beam(boomX, 3.94, -0.06, boomX, 3.38, -2.54, 0.022, silver, 6);
      block(boomX, 3.94, -0.06, 0.18, 0.18, 0.18, silver);

      // Angled Hanging Dual-Lens Pit-Release LED Traffic Light Pod (y = 2.68 m, bottom 2.56 m >= 2.25 m)
      // Standby state on non-player bays: unlit dark-tinted green lens + subtle dim-red standby lens only!
      const podZ = -2.48;
      const podY = 2.68;
      beam(boomX, 3.36, podZ + 0.18, boomX, podY + 0.10, podZ, 0.024, chrome, 6);
      block(boomX, podY, podZ, 0.44, 0.21, 0.18, carbon);
      for (const faceDir of [-1, 1]) {
        const fx = boomX + faceDir * 0.001;
        for (const side of [-1, 1]) {
          const lx = fx + side * 0.11;
          add(new THREE.CylinderGeometry(0.082, 0.082, 0.06, 12, 1, true).rotateX(Math.PI * 0.5), graphite, lx, podY, podZ + faceDir * 0.10);
          if (side < 0) pushDiscTo(greenLensGeos, lx, podY, podZ + faceDir * 0.092, 0.068);
          else pushDiscTo(redLensGeos, lx, podY, podZ + faceDir * 0.092, 0.068);
        }
      }
      for (const endDir of [-1, 1]) {
        add(new THREE.CylinderGeometry(0.072, 0.072, 0.05, 12, 1, true).rotateZ(Math.PI * 0.5), graphite, boomX + endDir * 0.23, podY, podZ - 0.03);
        pushDiscTo(greenLensGeos, boomX + endDir * 0.225, podY, podZ - 0.03, 0.056, 0, Math.PI * 0.5);
        pushDiscTo(redLensGeos, boomX + endDir * 0.225, podY, podZ + 0.04, 0.046, 0, Math.PI * 0.5);
      }

      // Sleek matte-charcoal overhead pneumatic hose retractor reels bolted cleanly to carbon crossbeam (y >= 2.88 m!)
      for (const dropZ of [-1.68, -3.32]) {
        const topY = dropZ < -2.5 ? 3.30 : 3.36;
        block(boomX, topY - 0.075, dropZ, 0.08, 0.14, 0.12, carbon);
        add(new THREE.CylinderGeometry(0.115, 0.115, 0.08, 14).rotateZ(Math.PI * 0.5), 0x252a33, boomX, topY - 0.16, dropZ);
        add(new THREE.CylinderGeometry(0.046, 0.046, 0.092, 10).rotateZ(Math.PI * 0.5), silver, boomX, topY - 0.16, dropZ);
        add(new THREE.CylinderGeometry(0.024, 0.020, 0.12, 8), rubber, boomX, topY - 0.28, dropZ);
        add(new THREE.CylinderGeometry(0.022, 0.018, 0.06, 8), chrome, boomX, topY - 0.36, dropZ);
      }
    }

    // Garage engineers inside bay (at glowing workstation, realistic team jacket!) & helmeted mechanics on non-Box-27 bays
    crew(wsX + 0.18, wsZ - 0.82, teamJacket, Math.PI, { helmeted: false, seated: false });
    if (!isApex && (i % 2 === 0 || i === bays - 1)) {
      crew(x + [0.35, 0.35, -0.2, 0.9, 0.1][fit], -0.44, accent, i % 2 === 0 ? 0.58 : -0.78, { helmeted: true });
    }
  }

  // 5. Concrete Pit Retaining Wall (Jersey Profile + Expansion Seams) & Recessed Pit-Lane Drainage Trench Grate
  const wallH = Math.max(1.15, pitWallTopY);
  block(0, 0.18, -6.08 + wallShift, width + 1.6, 0.36, 0.56, 0x868883);
  block(0, wallH * 0.5, -6.08 + wallShift, width + 1.6, wallH, 0.40, concrete);
  block(0, wallH + 0.04, -6.08 + wallShift, width + 1.64, 0.11, 0.48, concreteCap);
  for (let ex = -width * 0.5; ex <= width * 0.5; ex += 4.0) {
    block(ex, wallH * 0.5, -5.875 + wallShift, 0.028, wallH, 0.018, 0x4e5258);
  }

  // Follow the same terrain as the asphalt, including longitudinal grade.
  const drainZ = -4.42 + wallShift;
  const drainTex = pitDrainGrateTexture();
  drainTex.repeat.set(Math.max(8, Math.round(width * 0.85)), 1);
  const drainGeo = new THREE.PlaneGeometry(width + 1.2, 0.26, Math.ceil(width));
  drainGeo.rotateX(-Math.PI / 2);
  const grate = drainGeo.attributes.position;
  for (let i = 0; i < grate.count; ++i) {
    grate.setY(i, apronHeight(grate.getX(i), grate.getZ(i) + drainZ) + .018);
  }
  drainGeo.computeVertexNormals();
  const drainMat = wirePaddockAtmo(new THREE.MeshStandardMaterial({
    map: drainTex,
    roughness: 0.58,
    metalness: 0.66,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -5,
  }), "ApexPitDrainGrate2026_v1", 0.58);
  const drainMesh = new THREE.Mesh(drainGeo, drainMat);
  drainMesh.name = "Pit lane drainage grate";
  drainMesh.position.z = drainZ;
  pg.add(drainMesh);

  // 6. Galvanized Steel Safety Debris Catch-Fence atop concrete pit wall (z = -6.12 + wallShift, Ref Photo 1!)
  const standXs = [width * 0.31, -width * 0.185];
  const fenceStart = -(width * 0.5 + 0.72);
  const fenceEnd = width * 0.5 + 0.72;
  const fenceSpan = fenceEnd - fenceStart;
  const postCount = Math.max(8, Math.round(fenceSpan / 3.2));
  const postStep = fenceSpan / postCount;
  const fenceZ = -6.12 + wallShift;
  const fenceBotY = wallH + 0.06;
  // The board of the house team is held out through a window of its own, midway between two posts beside the nearest stand
  const boardStand = standXs.reduce((a, b) => (Math.abs(b - (playerBoxLocalX ?? 0)) < Math.abs(a - (playerBoxLocalX ?? 0)) ? b : a));
  const boardX = fenceStart + (Math.floor((boardStand - 3.1 - fenceStart) / postStep - 0.5) + 0.5) * postStep;
  const fenceTopY = fenceBotY + 2.28;
  const winTopY = fenceBotY + 1.18;
  const overhangLen = 0.68;
  const overhangAng = (25 * Math.PI) / 180;
  const ohDz = -Math.sin(overhangAng) * overhangLen;
  const ohDy = Math.cos(overhangAng) * overhangLen;
  const ohMidZ = fenceZ + ohDz * 0.5;
  const ohMidY = fenceTopY + ohDy * 0.5;

  for (let p = 0; p <= postCount; p++) {
    const px = fenceStart + p * postStep;
    // Galvanized vertical steel I-post + mounting flange on concrete coping
    block(px, fenceBotY + 0.03, fenceZ, 0.14, 0.05, 0.18, galvSteel);
    block(px, (fenceBotY + fenceTopY) * 0.5, fenceZ, 0.072, fenceTopY - fenceBotY, 0.095, galvSteel);
    // 25-degree inward angled top debris overhang arm (leaning toward track -Z, Ref Photo 1!)
    beam(px, fenceTopY, fenceZ, px, fenceTopY + ohDy, fenceZ + ohDz, 0.036, galvSteel, 6);
  }
  // Horizontal galvanized steel tension cables & top tie rail along catch-fence
  for (const [cy, xa, xb] of [[fenceBotY + 0.58, fenceStart, boardX - 0.72], [fenceBotY + 0.58, boardX + 0.72, fenceEnd], [fenceBotY + 1.38, fenceStart, fenceEnd], [fenceTopY, fenceStart, fenceEnd]]) {
    beam(xa, cy, fenceZ, xb, cy, fenceZ, 0.016, galvSteel, 6);
  }
  beam(fenceStart, fenceTopY + ohDy, fenceZ + ohDz, fenceEnd, fenceTopY + ohDy, fenceZ + ohDz, 0.024, galvSteel, 6);

  // Build wire-mesh fence panels with clean pit-signalling / sightline windows behind each engineer stand!
  const addFencePanel = (xA, xB, yA, yB, zPos, tiltX = 0) => {
    const segW = xB - xA;
    const segH = yB - yA;
    if (segW <= 0.15 || segH <= 0.15) return;
    const g = new THREE.PlaneGeometry(segW, segH);
    const uv = g.attributes.uv;
    for (let k = 0; k < uv.count; k++) {
      uv.setXY(k, (xA + uv.getX(k) * segW) / 3.75, (uv.getY(k) * segH) / 2.24); // metres, as fenceMaterial reads them
    }
    if (tiltX) g.rotateX(tiltX);
    g.translate((xA + xB) * 0.5, (yA + yB) * 0.5, zPos);
    catchFenceGeos.push(g);
  };
  // Continuous angled top overhang wire mesh along full wall (tilted -25 deg toward track -Z matching steel arms!)
  addFencePanel(fenceStart, fenceEnd, fenceTopY, fenceTopY + overhangLen, ohMidZ, -overhangAng);
  // Adjust overhang panel center Y so it meets fenceTopY cleanly
  if (catchFenceGeos.length) {
    const ohGeo = catchFenceGeos[catchFenceGeos.length - 1];
    ohGeo.translate(0, ohMidY - (fenceTopY + overhangLen * 0.5), 0);
  }
  // Split main vertical wire mesh around clean 1.45 m sightline windows at each engineer command stand
  const openings = [...standXs, boardX]
    .map((sx) => [Math.max(fenceStart + 0.5, sx - 0.72), Math.min(fenceEnd - 0.5, sx + 0.72)])
    .sort((a, b) => a[0] - b[0]);
  let curX = fenceStart;
  for (const [ox0, ox1] of openings) {
    if (ox0 > curX) addFencePanel(curX, ox0, fenceBotY, fenceTopY, fenceZ);
    // Above the pit-signalling opening keep overhead debris mesh continuous!
    addFencePanel(ox0, ox1, winTopY, fenceTopY, fenceZ);
    // Steel reinforcement frame around pit-signalling opening
    beam(ox0, fenceBotY, fenceZ, ox0, winTopY, fenceZ, 0.024, galvSteel, 6);
    beam(ox1, fenceBotY, fenceZ, ox1, winTopY, fenceZ, 0.024, galvSteel, 6);
    beam(ox0, winTopY, fenceZ, ox1, winTopY, fenceZ, 0.024, galvSteel, 6);
    curX = ox1;
  }
  if (curX < fenceEnd) addFencePanel(curX, fenceEnd, fenceBotY, fenceTopY, fenceZ);

  if (catchFenceGeos.length) {
    const pitCatchFenceMat = fenceMaterial(2.24, { bend: (s) => applyFenceRippleShader(s, null, 1.45) });
    const cfMesh = new THREE.Mesh(mergeSimpleGeos(catchFenceGeos), pitCatchFenceMat);
    cfMesh.name = "Pit wall catch fence";
    cfMesh.castShadow = false;
    cfMesh.userData.skipShadowCast = true;
    pg.add(cfMesh);
    for (const g of catchFenceGeos) g.dispose();
  }

  // 7. Galvanized Tubular Steel Pedestrian Safety Railings along pit-wall walkway (z = -4.68 + wallShift, Ref Photo 1!)
  // Seated cleanly on a flush concrete pit-wall curb lifted by wallSideLift so full 90 cm railing & base plates show!
  const railZ = -4.68 + wallShift;
  const railBaseY = wallSideLift * 0.88 + 0.04;
  // Low concrete pit-wall service sidewalk curb under railings & command stands (z = -4.60 .. -5.92 + wallShift)
  block(0, railBaseY * 0.5 - 0.08, -5.26 + wallShift, width + 1.2, railBaseY + 0.20, 1.34, 0x767a80);
  const standExclusions = standXs
    .map((sx) => [sx - 2.52, sx + 2.52])
    .sort((a, b) => a[0] - b[0]);
  const railSpans = [];
  let rxCursor = -(width * 0.5 + 0.35);
  const rxEnd = width * 0.5 + 0.35;
  for (const [ex0, ex1] of standExclusions) {
    if (ex0 - rxCursor > 1.0) railSpans.push([rxCursor, ex0]);
    rxCursor = Math.max(rxCursor, ex1);
  }
  if (rxEnd - rxCursor > 1.0) railSpans.push([rxCursor, rxEnd]);
  for (const [ra, rb] of railSpans) {
    const rLen = rb - ra;
    const segs = Math.max(1, Math.round(rLen / 2.2));
    for (let s = 0; s <= segs; s++) {
      const px = ra + (s / segs) * rLen;
      block(px, railBaseY + 0.025, railZ, 0.14, 0.03, 0.14, galvSteel);
      beam(px, railBaseY + 0.03, railZ, px, railBaseY + 0.90, railZ, 0.024, galvSteel, 8);
    }
    beam(ra, railBaseY + 0.90, railZ, rb, railBaseY + 0.90, railZ, 0.026, galvSteel, 8);
    beam(ra, railBaseY + 0.48, railZ, rb, railBaseY + 0.48, railZ, 0.020, galvSteel, 8);
  }

  // 8. Upper Mezzanine Balcony Framing, HVAC Rooftop Units & Race Control Header
  block(0, 5.03, -1.08, width + 0.88, 0.19, 3.7, graphite);
  block(0, 5.18, -2.96, width + 0.92, 0.14, 0.11, red);
  for (let j = 0; j <= bays * 3; j++) {
    const x = width / 2 - j * width / (bays * 3);
    block(x, 6.63, 0.952, 0.095, 3.54, 0.145, silver);
    for (const z of [-1.35, 1.22, 4.77, 8.03, 11.5]) block(x, 8.833, z, 0.054, 0.058, 3.58, 0x464b52);
    if (Math.abs(x) < 4.75) continue;
    // Sleek stainless glazing spider clamps & slim balcony stanchions for frameless VIP glass balustrade
    block(x, 5.63, -2.84, 0.044, 1.10, 0.048, chrome);
  }
  // Sleek stainless steel VIP balcony top handrail (broken cleanly at Race Control overhang)
  beam(-width * 0.5, 6.20, -2.84, -4.75, 6.20, -2.84, 0.032, chrome, 8);
  beam(4.75, 6.20, -2.84, width * 0.5, 6.20, -2.84, 0.032, chrome, 8);
  // Roof HVAC louver units
  for (const sign of [-1, 1]) {
    const x = sign * (width / 2 - 6.6);
    for (let j = 0; j < 3; ++j) {
      const xx = x + (j - 1) * 2.1;
      block(xx, 9.24, 8.4, 1.79, 0.86, 3.22, 0x929699);
      for (let k = 0; k < 6; ++k) block(xx, 8.95 + 0.104 * k, 6.76, 1.63, 0.037, 0.07, graphite);
      add(new THREE.CylinderGeometry(0.58, 0.58, 0.089, 12), graphite, xx, 9.69, 8.40);
    }
  }
  // Rooftop Broadcast Satellite Uplink Dish & Microwave Telemetry Masts
  {
    const dishX = 0.0, dishY = 8.98, dishZ = 6.8;
    add(new THREE.CylinderGeometry(0.14, 0.24, 0.95, 10), silver, dishX, dishY + 0.45, dishZ);
    const dishGeo = new THREE.SphereGeometry(1.15, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.34);
    dishGeo.rotateX(Math.PI * 0.72);
    add(dishGeo, white, dishX, dishY + 1.48, dishZ - 0.15);
    beam(dishX, dishY + 1.05, dishZ, dishX, dishY + 1.42, dishZ - 0.88, 0.025, graphite, 6);
    add(new THREE.CylinderGeometry(0.08, 0.06, 0.16, 8).rotateX(Math.PI * 0.5), red, dishX, dishY + 1.42, dishZ - 0.90);
    for (const mx of [-3.4, 3.4]) {
      beam(mx, dishY, dishZ - 1.2, mx, dishY + 3.2, dishZ - 1.2, 0.042, galvSteel, 8);
      add(new THREE.CylinderGeometry(0.28, 0.28, 0.18, 12).rotateX(Math.PI * 0.5), white, mx, dishY + 2.65, dishZ - 1.42);
      add(new THREE.CylinderGeometry(0.16, 0.16, 0.12, 10), red, mx, dishY + 3.24, dishZ - 1.2);
    }
  }

  block(0, 7.99, -2.88, 9.42, 0.67, 0.35, carbon);
  printedFascia(pg, 0, 8.00, -3.07, 9.31, 0.61, printPanel(1024, 68, (g, rw, rh) => {
    g.fillStyle = "#121720"; g.fillRect(0, 0, rw, rh);
    g.fillStyle = "#dc2620"; g.fillRect(0, rh - 5, rw, 5);
    wordmark(g, 44, 31, 63, true);
    g.fillStyle = "#eef2f7"; g.font = "bold 41px sans-serif"; g.fillText("R A C E   C O N T R O L", 334, 48);
  }), 0.34);
  // Glowing Race Director multi-screen telemetry wall framed cleanly between the center Race Control glass mullions!
  pushPlaneTo(telemetryQuads, 0, 6.36, -2.775, 4.25, 1.18, 0, Math.PI, 0, 1, 0.5, 1);

  const ground = wallSideLift * 0.96, step = Math.max(ground, wallH - 1.14); // high enough to reach over the wall
  staffAt.push({ x: boardX, y: step, z: -5.46 + wallShift, yaw: Math.PI, seated: false, helmeted: false, color: red, board: fenceBotY });
  if (step > ground + 0.1) {
    const h = step - ground;
    block(boardX + 0.12, step - 0.025, -5.47 + wallShift, 1.50, 0.05, 0.72, graphite);
    block(boardX + 1.04, ground + h * 0.5 - 0.02, -5.47 + wallShift, 0.32, 0.04, 0.66, graphite);
    for (const lx of [-0.58, 0.12, 0.82]) for (const lz of [-5.78 + wallShift, -5.16 + wallShift]) beam(boardX + lx, ground, lz, boardX + lx, step - 0.05, lz, 0.022, galvSteel, 6);
    for (const lz of [-5.78 + wallShift, -5.16 + wallShift]) beam(boardX + 0.86, step - 0.06, lz, boardX + 1.20, ground, lz, 0.020, galvSteel, 6);
  }

  // 9. Upgraded Gloss-Carbon 4-Screen Pit-Wall Telemetry Command Stands (Ref Photo 1 & Ref Photo 2!)
  // Elevated cleanly above the sloped pit embankment so chrome chair bases, footrests & carbon plinth sit 100% proud!
  const standLift = wallSideLift * 0.96 + 0.14;
  for (const x of standXs) {
    const z = -5.34 + wallShift;
    const y0 = standLift;
    // Heavy carbon base plinth with brushed-aluminum front kickplate (z = -6.08 .. -4.58, strictly clear of -4.45!)
    block(x, y0 + 0.10, z, 4.62, 0.18, 1.50, carbon);
    block(x, y0 + 0.19, z + 0.74, 4.64, 0.04, 0.045, chrome);
    // Gloss-carbon back shell & cantilevered aerodynamic rain canopy with crimson racing trim
    block(x, y0 + 1.34, z - 0.68, 4.56, 2.34, 0.14, carbon);
    block(x, y0 + 2.48, z + 0.04, 4.78, 0.13, 1.72, carbon, -0.075);
    block(x, y0 + 2.44, z + 0.88, 4.82, 0.11, 0.08, red);
    block(x, y0 + 2.55, z - 0.78, 4.80, 0.13, 0.08, red);
    // Recessed under-canopy white LED task-light strip
    pushBoxTo(soffitQuads, x, y0 + 2.40, z + 0.16, 3.90, 0.035, 0.09);
    // Sculpted side carbon & angled upper windscreen hoods
    for (const side of [-1, 1]) {
      const sx = x + 2.24 * side;
      block(sx, y0 + 1.32, z - 0.10, 0.10, 2.34, 1.34, carbon);
      block(sx + side * 0.055, y0 + 2.16, z - 0.10, 0.018, 0.10, 1.36, red);
      beam(sx, y0 + 0.16, z + 0.62, sx, y0 + 2.40, z + 0.66, 0.034, chrome, 6);
      // Twin rooftop black telemetry whip antennas + compact GPS dome puck
      beam(x + side * 1.65, y0 + 2.54, z - 0.25, x + side * 1.65, y0 + 3.48, z - 0.25, 0.012, rubber, 5);
      add(new THREE.CylinderGeometry(0.08, 0.10, 0.06, 10), white, x + side * 1.25, y0 + 2.58, z - 0.25);
    }

    // Dual-Row 4-Screen Glowing Live Telemetry Wall (facing +Z toward pit lane & garages!)
    for (let col = 0; col < 2; col++) {
      const mx = x + (col === 0 ? -1.04 : 1.04);
      // Upper telemetry monitor (tilted slightly downward for seated engineers)
      block(mx, y0 + 1.98, z - 0.50, 1.94, 0.56, 0.06, 0x0e1117, 0.10, 0);
      pushPlaneTo(telemetryQuads, mx, y0 + 1.98, z - 0.462, 1.84, 0.48, 0.10, 0, col * 0.5, (col + 1) * 0.5, 0.75, 1.0);
      // Lower telemetry monitor (ergonomically angled upward)
      block(mx, y0 + 1.39, z - 0.48, 1.94, 0.54, 0.06, 0x0e1117, -0.06, 0);
      pushPlaneTo(telemetryQuads, mx, y0 + 1.39, z - 0.442, 1.84, 0.46, -0.06, 0, col * 0.5, (col + 1) * 0.5, 0.5, 0.75);
    }

    // Backlit carbon switch & intercom console desk
    block(x, y0 + 1.00, z - 0.14, 4.38, 0.11, 0.64, carbon);
    block(x, y0 + 1.06, z - 0.26, 4.10, 0.025, 0.24, graphite);
    for (let sw = -3; sw <= 3; sw++) {
      pushBoxTo(tempDisplayGeos, x + sw * 0.52, y0 + 1.08, z - 0.28, 0.16, 0.014, 0.055);
    }

    // Hanging over-ear team pit headsets on left & right console pillars (Ref Photo 2!)
    for (const side of [-1, 1]) {
      const hx = x + side * 2.02;
      const hy = y0 + 1.48;
      const hz = z - 0.02;
      add(new THREE.TorusGeometry(0.088, 0.014, 6, 12, Math.PI).rotateY(Math.PI * 0.5), carbon, hx, hy + 0.06, hz);
      for (const ez of [-0.08, 0.08]) {
        add(new THREE.CylinderGeometry(0.052, 0.052, 0.044, 8).rotateX(Math.PI * 0.5), graphite, hx, hy, hz + ez);
        add(new THREE.CylinderGeometry(0.036, 0.036, 0.048, 8).rotateX(Math.PI * 0.5), red, hx, hy, hz + ez);
      }
      beam(hx, hy - 0.02, hz - 0.07, hx - side * 0.10, hy - 0.08, hz + 0.06, 0.007, silver, 5);
    }

    // 3 Swivel Black Carbon Race Stools on chrome pedestals & footrest rings inside shelter (z = -4.92!)
    for (const sxOff of [-1.30, 0.0, 1.30]) {
      const sx = x + sxOff;
      const sz = z + 0.42;
      add(new THREE.CylinderGeometry(0.22, 0.24, 0.03, 12), chrome, sx, y0 + 0.19, sz);
      add(new THREE.CylinderGeometry(0.032, 0.032, 0.56, 8), chrome, sx, y0 + 0.47, sz);
      add(new THREE.TorusGeometry(0.16, 0.012, 6, 12).rotateX(Math.PI * 0.5), chrome, sx, y0 + 0.36, sz);
      block(sx, y0 + 0.76, sz, 0.44, 0.065, 0.38, carbon);
      block(sx, y0 + 0.90, sz + 0.16, 0.42, 0.22, 0.06, carbon, 0.12, 0);
    }

    // Two headset-wearing race engineers perched inside the command stand facing the 4-screen telemetry wall!
    crew(x - 1.30, z + 0.42, teamJacket, 0.12, { helmeted: false, seated: true, yBase: y0 });
    crew(x + 1.30, z + 0.42, red, -0.14, { helmeted: false, seated: true, yBase: y0 });

    // Telemetry road flight case tucked cleanly beside command stand (z = -5.28, outside -4.45!)
    addFlightCase(x + 2.74, z + 0.06, 0.72, 0.64, 0.56, red, y0);
  }

  // Merge shared emissive screen, LED diffuser, release light & temp-display meshes (1 draw call each!)
  // Enable REFLECT_CAR_LAYER (28) so glowing pit bays cast vivid live streaks onto the hero car's clearcoat!
  if (telemetryQuads.length) {
    const m = new THREE.Mesh(mergeSimpleGeos(telemetryQuads), telemetryScreenMat);
    m.name = "Pit telemetry command screens";
    m.layers.enable(REFLECT_CAR_LAYER);
    pg.add(m);
    for (const g of telemetryQuads) g.dispose();
  }
  if (soffitQuads.length) {
    const m = new THREE.Mesh(mergeSimpleGeos(soffitQuads), soffitLedMat);
    m.name = "Pit overhead LED diffusers";
    m.userData.strips = Array.from({ length: bays }, (_, i) => [width * 0.5 - (i + 0.5) * w, 4.16, -3.6]); // where their light falls from, for the baked map of all lamps
    m.layers.enable(REFLECT_CAR_LAYER);
    pg.add(m);
    for (const g of soffitQuads) g.dispose();
  }
  if (greenLensGeos.length) {
    const m = new THREE.Mesh(mergeSimpleGeos(greenLensGeos), ledGreenMat);
    m.name = "Pit gantry release lights green";
    m.layers.enable(REFLECT_CAR_LAYER);
    pg.add(m);
    for (const g of greenLensGeos) g.dispose();
  }
  if (redLensGeos.length) {
    const m = new THREE.Mesh(mergeSimpleGeos(redLensGeos), ledRedMat);
    m.name = "Pit gantry release lights red";
    m.layers.enable(REFLECT_CAR_LAYER);
    pg.add(m);
    for (const g of redLensGeos) g.dispose();
  }
  if (tempDisplayGeos.length) {
    const m = new THREE.Mesh(mergeSimpleGeos(tempDisplayGeos), tempBoxGlowMat);
    m.name = "Pit tire warmer displays";
    m.layers.enable(REFLECT_CAR_LAYER);
    pg.add(m);
    for (const g of tempDisplayGeos) g.dispose();
  }

  // On approach a driver sees the end elevation first. Metal rainscreen
  // joints, vents and loading doors break up the service side of the block.
  const endSign = printPanel(720, 150, (g, ew, eh) => {
    g.fillStyle = "#141922"; g.fillRect(0, 0, ew, eh);
    wordmark(g, 57, 70, 124, true);
    g.fillStyle = "#eee"; g.font = "bold 39px Arial,sans-serif";
    g.fillText("PIT", 498, 63); g.fillText("LANE", 498, 107);
    g.fillStyle = "#d62d26"; g.fillRect(ew - 25, 0, 25, eh);
  });
  for (const side of [-1, 1]) {
    const x = side * width * 0.5;
    block(x, 2.08, 6.17, 0.24, 4.16, 12.37, graphite);
    block(x, 6.50, 4.64, 0.18, 3.25, 14.98, 0x4e5661);
    block(x + 0.16 * side, 7.988, 4.62, 0.15, 0.145, 15.08, red);
    for (let j = 0; j < 11; ++j) {
      block(x + 0.097 * side, 6.34, -2.84 + j * 1.48, 0.074, 2.99, 0.09, silver);
    }
    for (let j = 0; j < 13; j++) block(x + 0.147 * side, 5.2 + j * 0.194, 8.58, 0.13, 0.067, 6.66, 0x202833);
    const end = printedFascia(pg, x + 0.144 * side, 6.434, 1.02, 7.58, 1.58, endSign, 0.36);
    end.rotation.y = side * Math.PI / 2;
    for (const z of [2.13, 7.1]) {
      block(x + 0.126 * side, 1.63, z, 0.108, 3.24, 3.79, 0x6d7377);
      block(x + 0.203 * side, 3.27, z, 0.354, 0.32, 4.07, 0x262d32);
      for (let i = 0; i < 14; i++) block(x + 0.182 * side, 0.18 + i * 0.211, z, 0.063, 0.021, 3.72, 0x333b44);
      for (let i = 0; i < 4; i++) block(x + 0.189 * side, 1.69, z + (0.88 * i - 1.32), 0.074, 0.34, 0.748, rubber);
    }
    block(x + 0.16 * side, 1.25, 10.65, 0.12, 2.45, 1.48, silver);
    block(x + 0.24 * side, 1.69, 10.65, 0.10, 0.88, 1.10, 0x28323c);
    block(x + 0.32 * side, 2.72, 10.65, 0.52, 0.12, 1.6, white);
  }
  const lamp = (x, y, z, nx, ny, nz) => lampAt(x, y, z, nx, ny, nz, w, width / 2);
  detail.build("Service apron, shop equipment and team personnel", lamp);
  staff.build("Pit staff", lamp);
  if (staffAt.length) pg.children.at(-1).userData.people = staffAt;
  if (staffAt.length && crewBay >= 0) pg.children.at(-1).userData.room = { x: playerBoxLocalX, z: 0, at: [DOOR_AT, 0] };
}

/** 512×256 architectural pit-building upper hospitality glass curtain-wall texture (albedo + emissiveMap). */
function pitGlassTexture() {
  const W = 512, H = 256;
  const cMap = document.createElement("canvas");
  cMap.width = W; cMap.height = H;
  const g = cMap.getContext("2d");

  const cEm = document.createElement("canvas");
  cEm.width = W; cEm.height = H;
  const ge = cEm.getContext("2d");

  // Dark tinted reflective architectural glass base
  const glassGrad = g.createLinearGradient(0, 0, 0, H);
  glassGrad.addColorStop(0, "#0c1624");
  glassGrad.addColorStop(0.55, "#142438");
  glassGrad.addColorStop(1, "#0a111c");
  g.fillStyle = glassGrad;
  g.fillRect(0, 0, W, H);

  ge.fillStyle = "#000000";
  ge.fillRect(0, 0, W, H);

  // Subtle warm hospitality suite interior ceiling light strips + lounges behind curtain mullions
  const bays = 8;
  const bw = W / bays;
  for (let b = 0; b < bays; b++) {
    const x0 = b * bw;
    // Interior recessed ceiling light band (warm architectural white)
    const lit = b !== 2 && b !== 6;
    if (lit) {
      const wg = g.createLinearGradient(0, 18, 0, 210);
      wg.addColorStop(0, "rgba(255,228,176,0.72)");
      wg.addColorStop(0.32, "rgba(255,204,136,0.42)");
      wg.addColorStop(0.75, "rgba(255,186,112,0.20)");
      wg.addColorStop(1, "rgba(58,48,38,0.08)");
      g.fillStyle = wg;
      g.fillRect(x0 + 8, 18, bw - 16, 192);

      const eg = ge.createLinearGradient(0, 18, 0, 212);
      eg.addColorStop(0, "rgba(255,232,182,1.0)");
      eg.addColorStop(0.28, "rgba(255,206,138,0.74)");
      eg.addColorStop(0.68, "rgba(255,184,108,0.36)");
      eg.addColorStop(1, "rgba(255,164,92,0.12)");
      ge.fillStyle = eg;
      ge.fillRect(x0 + 9, 18, bw - 18, 194);
      // Warm architectural recessed hospitality pendant glow bar
      ge.fillStyle = "rgba(255,244,212,1.0)";
      ge.fillRect(x0 + 13, 22, bw - 26, 9);
    }
    // Subtle dark hospitality table silhouettes near floor
    g.fillStyle = "rgba(8,12,18,0.55)";
    g.fillRect(x0 + 14, H - 72, bw - 28, 48);

    // Anodized dark aluminum vertical mullions
    g.fillStyle = "#161c24";
    g.fillRect(x0, 0, 6, H);
    ge.fillStyle = "#000000";
    ge.fillRect(x0, 0, 6, H);
  }
  // Horizontal floor spandrel transom beams
  g.fillStyle = "#181e28";
  g.fillRect(0, 0, W, 16);
  g.fillRect(0, H - 22, W, 22);
  g.fillRect(0, H * 0.62, W, 7);
  ge.fillStyle = "#000000";
  ge.fillRect(0, 0, W, 16);
  ge.fillRect(0, H - 22, W, 22);
  ge.fillRect(0, H * 0.62, W, 7);

  const map = new THREE.CanvasTexture(cMap);
  map.wrapS = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const emissiveMap = new THREE.CanvasTexture(cEm);
  emissiveMap.wrapS = THREE.RepeatWrapping;
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  emissiveMap.anisotropy = 8;

  return { map, emissiveMap };
}

/** 256×256 procedural stadium floodlight LED diode array texture. */
function floodlightArrayTexture() {
  const W = 256, H = 128;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "#141920";
  g.fillRect(0, 0, W, H);
  const cols = 8, rows = 4;
  const cw = (W - 16) / cols, ch = (H - 16) / rows;
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      const cx = 8 + k * cw + cw * 0.5;
      const cy = 8 + r * ch + ch * 0.5;
      const rad = Math.min(cw, ch) * 0.42;
      const gr = g.createRadialGradient(cx, cy, 1, cx, cy, rad);
      gr.addColorStop(0, "#ffffff");
      gr.addColorStop(0.55, "#f4f8ff");
      gr.addColorStop(1, "#565d66");
      g.fillStyle = gr;
      g.beginPath();
      g.arc(cx, cy, rad, 0, Math.PI * 2);
      g.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 256×128 woven ripstop nylon racing flag cloth texture (multiplied by per-instance color). */
function flagClothTexture() {
  return printPanel(256, 128, (g, w, h) => {
    g.fillStyle = "#e8ecef";
    g.fillRect(0, 0, w, h);
    // Crisp motorsport horizontal racing band & hoist sleeve
    g.fillStyle = "#ffffff";
    g.fillRect(0, Math.round(h * 0.36), w, Math.round(h * 0.24));
    g.fillStyle = "rgba(18,22,28,0.22)";
    g.fillRect(0, Math.round(h * 0.32), w, 4);
    g.fillRect(0, Math.round(h * 0.60), w, 4);
    g.fillStyle = "#cfd5dc";
    g.fillRect(0, 0, 16, h);
    // Subtle ripstop fabric weave cross-hatch
    g.fillStyle = "rgba(0,0,0,0.05)";
    for (let x = 0; x < w; x += 8) g.fillRect(x, 0, 1, h);
    for (let y = 0; y < h; y += 8) g.fillRect(0, y, w, 1);
  });
}

/** 256×128 international orange-and-white 5-band pit-lane windsock fabric texture. */
function windsockTexture() {
  return printPanel(256, 128, (g, w, h) => {
    const bands = 5;
    const bw = w / bands;
    for (let i = 0; i < bands; i++) {
      g.fillStyle = (i & 1) === 0 ? "#f2581c" : "#f4f7fa";
      g.fillRect(i * bw, 0, bw + 1, h);
      g.fillStyle = "rgba(0,0,0,0.14)";
      g.fillRect(i * bw, 0, 2, h);
    }
    g.fillStyle = "rgba(0,0,0,0.06)";
    for (let y = 0; y < h; y += 6) g.fillRect(0, y, w, 1);
  });
}

/** 256×256 crisp metallic silver-steel diamond chain-link catch-fence wire texture with alpha cutout. */
/** Inject zero-alloc damped metallic vibration ripple along struck Armco rails & catch-fence mesh. */
function applyFenceRippleShader(shader, fenceRipple, ampScale = 1.0) {
  shader.uniforms.uFenceRipplePos = fenceRipple?.pos ?? { value: new THREE.Vector3(0, -9999, 0) };
  shader.uniforms.uFenceRippleState = fenceRipple?.state ?? { value: new THREE.Vector4(0, 0, 16, 0) };
  shader.vertexShader = shader.vertexShader
    .replace(
      "#include <common>",
      "#include <common>\nuniform vec3 uFenceRipplePos;\nuniform vec4 uFenceRippleState;",
    )
    .replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      if ( uFenceRippleState.x > 0.0002 ) {
        vec4 frLocal = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          frLocal = instanceMatrix * frLocal;
        #endif
        vec3 frWorld = ( modelMatrix * frLocal ).xyz;
        float frDist = length( frWorld.xz - uFenceRipplePos.xz );
        float frEnv = exp( -frDist / max( uFenceRippleState.z, 1.0 ) );
        float frWave = sin( frDist * 1.35 - uFenceRippleState.y * 36.0 ) * 0.72
                     + sin( frDist * 2.90 - uFenceRippleState.y * 58.0 ) * 0.28;
        float frHeight = clamp( ( frWorld.y - uFenceRipplePos.y + 0.85 ) * 0.45, 0.20, 1.35 );
        float frDisp = uFenceRippleState.x * ${ampScale.toFixed(2)} * frEnv * frWave * frHeight;
        vec3 frDir = length( objectNormal ) > 0.01 ? normalize( objectNormal ) : vec3( 0.0, 0.0, 1.0 );
        transformed += frDir * frDisp + vec3( 0.0, abs( frDisp ) * 0.20, 0.0 );
      }`,
    );
}

/** 128×256 flexible fluorescent orange/yellow corner-cut apex bollard texture with retro-reflective rings. */
function apexBollardTexture() {
  return printPanel(128, 256, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0.0, "#ff9b12");
    grad.addColorStop(0.55, "#ff6808");
    grad.addColorStop(0.84, "#e64e08");
    grad.addColorStop(0.85, "#1a1e24");
    grad.addColorStop(1.0, "#12151a");
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    // Twin bright white/silver retro-reflective collar bands near top
    g.fillStyle = "#f4f7fc";
    g.fillRect(0, 26, w, 26);
    g.fillRect(0, 74, w, 24);
    g.fillStyle = "rgba(180,200,220,0.45)";
    for (let x = 0; x < w; x += 8) {
      g.fillRect(x, 26, 2, 26);
      g.fillRect(x, 74, 2, 24);
    }
  });
}

/** 256×256 multi-gore striped hot-air balloon envelope texture. */
function balloonEnvelopeTexture(palette) {
  return printPanel(256, 256, (g, w, h) => {
    const gores = 12;
    const gw = w / gores;
    for (let i = 0; i < gores; i++) {
      g.fillStyle = palette[i % (palette.length - 1)];
      g.fillRect(i * gw, 0, gw + 1, h);
      g.fillStyle = "rgba(0,0,0,0.16)";
      g.fillRect(i * gw, 0, 1.5, h);
    }
    // Crisp equatorial contrast band
    g.fillStyle = palette[palette.length - 1];
    g.fillRect(0, Math.round(h * 0.36), w, Math.round(h * 0.14));
    g.fillStyle = "rgba(255,255,255,0.88)";
    g.fillRect(0, Math.round(h * 0.34), w, 5);
    g.fillRect(0, Math.round(h * 0.50), w, 5);
    g.fillStyle = "#352e32"; // reinforced throat above the burner
    g.fillRect(0, h - 8, w, 8);
  });
}

/** 256×256 weathered vulcanized charcoal-black racing tire rubber PBR suite (albedo + normal + roughness). */
function tireRubberPBRMaps() {
  const N = 256;
  const height = new Float32Array(N * N);
  const cMap = document.createElement("canvas");
  cMap.width = cMap.height = N;
  const gMap = cMap.getContext("2d");
  const imgMap = gMap.createImageData(N, N);
  const dMap = imgMap.data;

  const cRough = document.createElement("canvas");
  cRough.width = cRough.height = N;
  const gRough = cRough.getContext("2d");
  const imgRough = gRough.createImageData(N, N);
  const dRough = imgRough.data;

  let s = 0x25282fa1;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  for (let y = 0; y < N; y++) {
    const v = y / N;
    // Circumferential tread channels + sidewall shoulder ribs
    const groove = Math.pow(Math.abs(Math.sin(v * Math.PI * 10)), 0.45);
    const dustBand = Math.exp(-Math.pow((v - 0.5) / 0.28, 2));
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const sipe = Math.sin(u * Math.PI * 36 + v * Math.PI * 8) * 0.08;
      const grime = (Math.sin(u * Math.PI * 6 + v * 5.0) * 0.5 + 0.5) * 0.35;
      const grain = (rnd() - 0.5) * 0.16;
      const idx = y * N + x;
      height[idx] = 0.25 + groove * 0.55 + sipe + grain * 0.4;

      // Realistic dark vulcanized charcoal rubber (#25282f) with subtle dusty track grime in grooves
      const base = 35 + groove * 11 + grime * 14 * (1 - groove * 0.45) + dustBand * 6 + grain * 18;
      const o = idx * 4;
      dMap[o] = Math.max(18, Math.min(92, Math.round(base * 0.97)));
      dMap[o + 1] = Math.max(20, Math.min(94, Math.round(base * 1.00)));
      dMap[o + 2] = Math.max(24, Math.min(102, Math.round(base * 1.12 - grime * 4)));
      dMap[o + 3] = 255;

      const rb = Math.max(186, Math.min(246, Math.round(216 + (1 - groove) * 22 + grime * 14 + grain * 24)));
      dRough[o] = dRough[o + 1] = dRough[o + 2] = rb;
      dRough[o + 3] = 255;
    }
  }
  gMap.putImageData(imgMap, 0, 0);
  gRough.putImageData(imgRough, 0, 0);
  const cNorm = sobelNormalCanvas(height, N, N, 1.35);
  const setup = (canvas, srgb) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: setup(cMap, true), normalMap: setup(cNorm, false), roughnessMap: setup(cRough, false) };
}

/**
 * 512x256 conveyor belt in front of the tyre walls: a red length of 3.15 m with the name of the tyre walls' sponsor and
 * a white one of 1.05 m, bolted at the seams, lips above and below. No marks: they would repeat.
 */
function fiaFasciaPBRMaps() {
  const W = 512, H = 256, PANEL = 128;
  const height = new Float32Array(W * H);
  const cMap = document.createElement("canvas");
  cMap.width = W; cMap.height = H;
  const g = cMap.getContext("2d");
  const img = g.createImageData(W, H);
  const d = img.data;
  let s = 0x71f1a099;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);
  const bolts = [38, 128, 214];
  for (let y = 0; y < H; y++) {
    const lip = y < 12 || y > H - 15;
    for (let x = 0; x < W; x++) {
      const at = x % PANEL, seam = at < 2, edge = at < 12 || at > PANEL - 9, idx = y * W + x, grit = (rnd() - 0.5) * 5, joint = at < 2 && (x < PANEL || x >= PANEL * 3);
      let bolt = false;
      for (const by of bolts) for (const bx of [7, PANEL - 5]) if ((at - bx) ** 2 + (y - by) ** 2 < 9) bolt = true;
      // the belt bulges a little between its seams
      // and lies in shallow folds where it is pulled tight over the tyres
      height[idx] = 0.5 + 0.05 * Math.sin((Math.PI * at) / PANEL) + 0.035 * Math.sin((x / W) * Math.PI * 22 + 2.5 * Math.sin((y / H) * 5)) + (lip ? 0.1 : 0) - (seam ? 0.22 : 0) + (bolt ? 0.2 : 0);
      const red = x < PANEL * 3;
      let c = lip ? [35, 37, 42] : red ? [158, 37, 32] : [199, 199, 191];
      // one length of belt is lapped over the next; between its bolts it is one piece
      if (joint) c = [30, 31, 34]; else if (seam) c = c.map((v) => v * 0.8); else if (bolt) c = [142, 146, 150]; else if (edge && !lip) c = c.map((v) => v * 0.94);
      for (let k = 0; k < 3; k++) d[idx * 4 + k] = Math.max(14, Math.min(235, c[k] + grit));
      d[idx * 4 + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  g.fillStyle = "#e9e4d8"; g.font = "900 58px Arial"; g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText("BRENNMARK", PANEL * 1.5, H / 2 + 2, PANEL * 3 - 90);
  const cNorm = sobelNormalCanvas(height, W, H, 1.3);
  const setup = (canvas, srgb) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: setup(cMap, true), normalMap: setup(cNorm, false) };
}

// Weather and rubber on that belt, different on every panel (4 to a width of the picture, 1.05 m each): sun-bleached or
// newer, splashed from below, and on six of ten pairs of panels one to three streaks where a car slid along.
const FASCIA_WEAR = /* glsl */`
{
  vec2 b = vec2(vMapUv.x * 4.0, vMapUv.y), fw = fwidth(b) + 1e-5;
  #define BH(p) fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453)
  float panel = floor(b.x), own = BH(vec2(panel, 3.0)), pale = dot(diffuseColor.rgb, vec3(0.33));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(pale) * vec3(1.04, 1.0, 0.95), 0.10 + 0.26 * own) * (0.80 + 0.20 * BH(vec2(panel, 9.0)));
  vec2 n = vec2(b.x * 2.3, 0.0), f = fract(n); f = f * f * (3.0 - 2.0 * f);
  float high = 0.10 + 0.22 * mix(BH(vec2(floor(n.x), 21.0)), BH(vec2(floor(n.x) + 1.0, 21.0)), f.x);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.075, 0.055, 0.036), 0.62 * smoothstep(high, 0.0, b.y));
  float cell = floor(b.x * 0.5), x = fract(b.x * 0.5) * 2.0, rub = 0.0;
  if (BH(vec2(cell, 1.0)) > 0.4) for (int k = 0; k < 3; k++) {
    vec3 r = vec3(BH(vec2(cell, 31.0 + float(k))), BH(vec2(cell, 41.0 + float(k))), BH(vec2(cell, 51.0 + float(k))));
    if (k > 0 && r.z < 0.45) continue;
    float len = 0.18 + 0.62 * r.x * r.x, mid = len + 0.05 + (1.9 - 2.0 * len) * r.y, u = (x - mid) / len;
    if (abs(u) >= 1.0) continue;
    float y = 0.2 + 0.32 * r.z + (r.x - 0.5) * 0.10 * u + 0.012 * sin(u * 5.0 + r.y * 40.0), thick = (0.008 + 0.034 * r.y * r.y) * (1.0 - u * u * u * u);
    float edge = max(fw.y, thick * 0.35), line = smoothstep(thick + edge, max(0.0, thick - edge), abs(b.y - y)) * min(1.0, 2.0 * thick / fw.y);
    float skip = BH(vec2(floor(b.x * 41.0), floor((b.y - y) * 90.0) + float(k)));
    rub = max(rub, line * (0.35 + 0.45 * r.x) * mix(0.55 + 0.45 * skip, 0.78, smoothstep(0.01, 0.05, fw.x)) * smoothstep(1.0, 0.55, abs(u)));
  }
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012), rub);
  #undef BH
}
`;

// TRK1 stores guardrails in run order as level, yaw-only collision boxes.
// Their 15 cm expansion gaps plus the height step on a grade must not break
// the visible steel. Pass a single closed section through each box centre.
// Only bridge small gaps between matching ends, never separate runs.
function buildGuardrails(group, props, steel, zinc, groundHit = null, precomputedLayout = null, center = null) {
  const gl = precomputedLayout ?? computeGuardrailLayout(props, groundHit);
  const sections = gl.sections.map((s) => ({
    p: v3(s.p),
    dir: v3(s.dir),
    angle: s.angle,
    h: s.h,
    w: s.w,
    a: v3(s.a),
    b: v3(s.b),
    hasPrev: s.hasPrev,
    hasNext: s.hasNext,
    startTerm: s.startTerm,
    endTerm: s.endTerm,
  }));
  const smoothDirs = gl.smoothDirs.map((d) => v3(d));
  const terminals = gl.terminals.map((t) => ({
    anchor: v3(t.anchor),
    mid: v3(t.mid),
    tip: v3(t.tip),
    dir: v3(t.dir),
    w: t.w,
    h: t.h,
    len: t.len,
  }));
  // Two courses of W sheet on the side of the posts that faces the road: [height, depth, course]
  const sheet = [[-0.2, 0], [0.2, 2]].flatMap(([y0, row]) => RAIL_SHEET.map(([y, z]) => [y0 + 0.155 * y, z, (row + (1 + y) / 2) / 3]));
  const stride = sheet.length, half = RAIL_SHEET.length;
  const positions = [], uv = [], indices = [], posts = [], markers = [];
  const toRoad = (p, dir) => {
    let best = Infinity, side = 1;
    for (const c of center ?? []) {
      const dx = c[0] - p.x, dz = c[2] - p.z, d = dx * dx + dz * dz;
      if (d < best) { best = d; side = dz * dir.x - dx * dir.z < 0 ? -1 : 1; }
    }
    return side;
  };
  let lastRing;
  const ring = (p, section, u, end, hScale = 1, wScale = 1, customDir = null) => {
    const dir = customDir || section.dir;
    const { side } = section, w = section.w * wScale, base = positions.length / 3;
    for (let k = 0; k < stride; k++) {
      const [y, z, v] = sheet[k];
      positions.push(p.x - dir.z * z * w * side, p.y + y * hScale, p.z + dir.x * z * w * side);
      uv.push(u * 0.5, v);
      if (end === -1 || k % half === half - 1) continue;
      const a = side > 0 ? lastRing + k : lastRing + k + 1, b = side > 0 ? lastRing + k + 1 : lastRing + k;
      indices.push(a, b, a - lastRing + base, b, b - lastRing + base, a - lastRing + base);
    }
    lastRing = base;
    if (end) { // the cut end, below the ground
      const cap = base + stride;
      for (let k = 0; k < stride; k++) {
        const i = (base + k) * 3;
        positions.push(positions[i], positions[i + 1], positions[i + 2]);
        uv.push(0.25, 0.5);
        const a = cap + k, b = cap + (k + 1) % stride;
        indices.push(cap + stride, end < 0 ? b : a, end < 0 ? a : b);
      }
      positions.push(p.x, p.y, p.z);
      uv.push(0.25, 0.5);
    }
  };
  const turnBack = new THREE.Matrix4().makeRotationY(Math.PI);
  const upright = (p, section, marker) => {
    const {h, angle} = section;
    const m = new THREE.Matrix4().makeRotationY(angle);
    if (section.side < 0) m.multiply(turnBack);
    const hit = groundHit ? groundHit(p.x, p.z) : null;
    const postTop = p.y + h + 0.04;
    const postBot = Math.min(p.y - h - 0.45, (hit ? hit.point.y : p.y - h) - 0.38);
    const postH = Math.max(2 * h + 0.85, postTop - postBot);
    posts.push(m.clone().scale(new THREE.Vector3(1, postH, 1))
      .setPosition(p.x, (postTop + postBot) * 0.5, p.z));
    // Reflectors are bolted into the valley of the upper course
    if (marker) markers.push(m.setPosition(p.x, p.y + 0.2, p.z));
  };
  const midPt = new THREE.Vector3();
  const midDir = new THREE.Vector3();
  for (const s of sections) s.side = toRoad(s.p, s.dir);
  sections.forEach((section, i) => {
    const prev = sections[i - 1];
    const { hasPrev, hasNext, startTerm, endTerm } = section;
    const sDir = smoothDirs[i];
    const {p, a, b} = section;
    if (!hasPrev) {
      const mid = v3(startTerm.mid), tip = v3(startTerm.tip);
      ring(tip, section, i - 0.55, -1, 0.52, 0.65);
      ring(mid, section, i - 0.28, 0, 0.84, 0.88);
      ring(a, section, i, 0, 1.0, 1.0, sDir);
      upright(a.clone().lerp(p, 0.04), section, false);
    } else {
      // Cubic Hermite midpoint ring between connected sections keeps curved Armco runs silky-smooth
      const prevDir = smoothDirs[i - 1];
      const segLen = Math.hypot(p.x - prev.p.x, p.z - prev.p.z);
      midPt.set(
        0.5 * (prev.p.x + p.x) + 0.125 * segLen * (prevDir.x - sDir.x),
        0.5 * (prev.p.y + p.y),
        0.5 * (prev.p.z + p.z) + 0.125 * segLen * (prevDir.z - sDir.z),
      );
      midDir.addVectors(prevDir, sDir).setY(0);
      if (midDir.lengthSq() > 1e-6) midDir.normalize();
      else midDir.copy(sDir);
      ring(midPt, section, i, 0, 1.0, 1.0, midDir);
      upright(midPt.clone(), section, false);
    }
    ring(p, section, i + 0.5, 0, 1.0, 1.0, sDir);
    upright(p, section, true);
    if (!hasNext) {
      const mid = v3(endTerm.mid), tip = v3(endTerm.tip);
      ring(b, section, i + 1, 0, 1.0, 1.0, sDir);
      upright(b.clone().lerp(p, 0.04), section, false);
      ring(mid, section, i + 1.28, 0, 0.84, 0.88);
      ring(tip, section, i + 1.55, 1, 0.52, 0.65);
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const rail = new THREE.Mesh(geometry, zinc);
  rail.name = "Armco";
  rail.castShadow = true;
  rail.receiveShadow = true;
  const supports = new THREE.InstancedMesh(postGeometry(0.1, 0.14, 0.03), steel, posts.length);
  supports.name = "Armco posts";
  supports.castShadow = true;
  supports.receiveShadow = true;
  posts.forEach((m, i) => supports.setMatrixAt(i, m));
  supports.instanceMatrix.needsUpdate = true;
  supports.computeBoundingSphere();
  const reflectors = new THREE.InstancedMesh(new THREE.BoxGeometry(0.095, 0.044, 0.036).translate(0, 0, 0.06),
    new THREE.MeshStandardMaterial({emissive: 0x160806, roughness: 0.22, metalness: 0.18}), markers.length);
  reflectors.name = "Armco reflectors";
  const red = new THREE.Color(0xdc281e), white = new THREE.Color(0xeef2f7);
  markers.forEach((m, i) => {
    reflectors.setMatrixAt(i, m);
    reflectors.setColorAt(i, i % 2 ? white : red);
  });
  reflectors.instanceMatrix.needsUpdate = true;
  if (reflectors.instanceColor) reflectors.instanceColor.needsUpdate = true;
  reflectors.computeBoundingSphere();
  group.add(rail, supports, reflectors);
  return { rail, supports, reflectors, terminals };
}

// Limit each draw to nearby copies of a repeated prop. Otherwise one
// fence post in view submits every corrugated rail on the entire circuit,
// including in the rear mirror, the reflection and the shadow map.
// Rails run around the whole circuit in one mesh: draw only the stretch each camera sees
/**
 * Slim lamp poles on posts of the perimeter fence, one wherever no big mast lights the road, on alternating sides.
 * Nothing to collide with: the fence below them does that. They lean with their post when a car bends it.
 * The masts lend them the lamp material, so they cost two draws and no program. `userData.gaps`: where no post is free.
 */
function buildFenceLamps(group, track, layout, fence, steel) {
  const masts = group.getObjectByName("Circuit floodlights"), posts = fence.uprights, meta = fence.uprightMeta, n = track.center.length;
  if (!masts || !posts || !meta?.length || n < 8) return null;
  const step = Math.hypot(track.center[1][0] - track.center[0][0], track.center[1][2] - track.center[0][2]) || 2.5;
  const every = Math.max(2, Math.round(FENCE_LAMP_EVERY / step)), at = posts.instanceMatrix.array, tall = Math.max(...meta.map((m) => m.height)) - 0.02;
  const lit = (layout.mastSites ?? []).map((s) => [s.p[0], s.p[2], 21]), sites = [], gaps = [], cs = layout.worldColliders ?? [];
  const free = (x, z, y, tx, tz) => {
    for (const c of cs) {
      const half = c.half, dx = x - c.pos[0], dz = z - c.pos[2];
      if (!half || c.pos[1] + half[1] < y + 3.7 || Math.abs(dx) > 40 || Math.abs(dz) > 40) continue;
      const co = Math.cos(c.yaw || 0), si = Math.sin(c.yaw || 0), room = c.kind === 3 ? 2.6 : 0.5;
      for (const reach of [0, 1.1]) {
        const ex = dx + tx * reach, ez = dz + tz * reach;
        if (Math.abs(ex * co - ez * si) < half[0] + room && Math.abs(ex * si + ez * co) < half[2] + room) return false;
      }
    }
    return true;
  };
  for (let k = 0; k * every < n - every / 2; k++) {
    const i = k * every, c = track.center[i], t = track.tangent[i], half = track.width[i] / 2, prefer = k % 2 ? 1 : -1;
    if (lit.some(([x, z, r]) => Math.hypot(x - c[0], z - c[2]) < r + half * 0.6)) continue;
    let best = null;
    for (let p = 0; p < posts.count; p++) {
      if (meta[p].height < tall) continue;
      const x = at[p * 16 + 12], z = at[p * 16 + 14], dx = x - c[0], dz = z - c[2], along = dx * t[0] + dz * t[2], side = dx * t[2] - dz * t[0];
      if (Math.abs(along) > 14 || Math.abs(side) > half + 17) continue;
      const cost = Math.abs(along) + (side * prefer > 0 ? 0 : 9) + Math.abs(Math.abs(side) - half - 8) * 0.4;
      if (best && cost >= best.cost) continue;
      if (lit.some(([lx, lz]) => Math.hypot(lx - x, lz - z) < 13)) continue;
      const len = Math.hypot(dx, dz) || 1, tx = -dx / len, tz = -dz / len;
      if (free(x, z, meta[p].groundY, tx, tz)) best = { p, x, y: meta[p].groundY, z, tx, tz, cost };
    }
    if (best) { sites.push(best); lit.push([best.x, best.z, 17]); }
    else gaps.push({ x: c[0] + t[2] * prefer * (half + 8), y: c[1], z: c[2] - t[0] * prefer * (half + 8), tx: -t[2] * prefer, tz: t[0] * prefer });
  }
  if (!sites.length) return null;
  const H = FENCE_LAMP_H, TILT = 0.55;
  const pole = new THREE.CylinderGeometry(0.045, 0.075, H - 1.1, 6, 1, true).translate(0, (H + 1.1) / 2, 0);
  const arm = new THREE.BoxGeometry(0.07, 0.07, 0.95).translate(0, H - 0.04, 0.42);
  const box = new THREE.BoxGeometry(1.0, 0.42, 0.1).rotateX(TILT).translate(0, H, 0.92);
  const pane = new THREE.PlaneGeometry(0.92, 0.36).rotateX(TILT).translate(0, H - 0.032, 0.974);
  const on = new THREE.InstancedBufferAttribute(new Float32Array(sites.length).fill(1), 1).setUsage(THREE.DynamicDrawUsage);
  pane.setAttribute("aLamp", on);
  const poles = new THREE.InstancedMesh(mergeSimpleGeos([pole, arm, box]), steel, sites.length), panes = new THREE.InstancedMesh(pane, masts.material, sites.length);
  poles.name = "Fence floodlight poles";
  panes.name = "Fence floodlights";
  const m = new THREE.Matrix4(), yaw = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
  const lean = sites.map((s, k) => {
    yaw.setFromAxisAngle(up, Math.atan2(s.tx, s.tz));
    m.compose(new THREE.Vector3(s.x, s.y, s.z), yaw, one);
    poles.setMatrixAt(k, m); panes.setMatrixAt(k, m);
    return { groundY: s.y, midLocalY: 0, height: 1, turn: yaw.clone(), lamp: on };
  });
  for (const mesh of [poles, panes]) {
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.userData.perimPostMeta = lean;
    group.add(mesh);
  }
  poles.castShadow = poles.receiveShadow = true;
  panes.userData.gaps = gaps;
  panes.userData.sites = sites.map(({ x, z, tx, tz }) => ({ x: x + tx, z: z + tz, tx, tz }));
  return [poles, panes];
}

/**
 * A rail round the whole lap in two versions on the same corners: the full one near the camera, and one with a third of the
 * rings beyond mesh.userData.reach metres. Both walk the lap in the same steps, so that each needs one range.
 * faces: triangles between two rings; RING: corners of a ring.
 */
const RING = 12;
function twoStepRail(mesh, center, faces) {
  const geo = mesh.geometry, position = geo.attributes.position, pos = position.array, C = center || [], stations = Math.max(1, C.length), CUT = 8, K = Math.ceil(stations / CUT);
  geo.userData.faces = geo.index.count / 3; // the index is doubled below
  const stepOf = (v) => {
    let best = Infinity, at = 0;
    for (let i = 0; i < C.length; i += 3) { const d = (C[i][0] - pos[v * 3]) ** 2 + (C[i][2] - pos[v * 3 + 2]) ** 2; if (d < best) { best = d; at = i; } }
    return Math.floor(at / CUT);
  };
  /** Triangles sorted by step of the lap, twice in a row; starts[k] = first corner of step k. */
  const sorted = (index) => {
    const n = index.length / 3, at = new Int32Array(n), starts = new Int32Array(K + 1), known = new Map();
    for (let t = 0; t < n; t++) {
      const v = Math.min(index[t * 3], index[t * 3 + 1], index[t * 3 + 2]), key = Math.floor(v / RING);
      if (!known.has(key)) known.set(key, stepOf(key * RING)); // a whole ring of corners goes together
      starts[(at[t] = known.get(key)) + 1] += 3;
    }
    for (let k = 0; k < K; k++) starts[k + 1] += starts[k];
    const out = new Uint32Array(index.length * 2), next = starts.slice(0, K);
    for (let t = 0; t < n; t++) { for (let c = 0; c < 3; c++) out[next[at[t]] + c] = index[t * 3 + c]; next[at[t]] += 3; }
    out.copyWithin(index.length, 0, index.length);
    return { index: new THREE.BufferAttribute(out, 1), starts, all: index.length };
  };
  /** Three pieces in a row become one: the far end of the first moves to the far end of the last. */
  const thirdOf = (index) => {
    const step = faces * 3, n = index.length / step, out = [], ends = (p, most) => { let r = most ? 0 : Infinity; for (let i = p * step; i < (p + 1) * step; i++) { const q = Math.floor(index[i] / RING); r = most ? Math.max(r, q) : Math.min(r, q); } return r; };
    for (let p = 0; p < n;) {
      const end = ends(p, true);
      let last = p, to = end;
      while (last < p + 2 && last + 1 < n && ends(last + 1, false) === to) to = ends(++last, true);
      for (let i = p * step; i < (p + 1) * step; i++) out.push(Math.floor(index[i] / RING) === end ? index[i] + (to - end) * RING : index[i]);
      p = last + 1;
    }
    return out;
  };
  const fine = sorted(geo.index.array), far = sorted(thirdOf(geo.index.array));
  const boxes = Array.from({ length: K }, () => new THREE.Box3()), v = new THREE.Vector3();
  for (let k = 0; k < K; k++) { for (let i = fine.starts[k]; i < fine.starts[k + 1]; i++) boxes[k].expandByPoint(v.fromBufferAttribute(position, fine.index.array[i])); boxes[k].expandByScalar(0.3); }
  const distant = new THREE.Mesh(new THREE.BufferGeometry(), mesh.material);
  for (const name of Object.keys(geo.attributes)) distant.geometry.setAttribute(name, geo.attributes[name]);
  distant.geometry.boundingSphere = geo.boundingSphere;
  distant.name = mesh.name + " far";
  distant.receiveShadow = mesh.receiveShadow;
  distant.userData.skipProbe = distant.userData.skipShadowCast = true;
  geo.setIndex(fine.index); geo.setDrawRange(0, fine.all);
  distant.geometry.setIndex(far.index); distant.geometry.setDrawRange(0, far.all);
  mesh.userData.reach = 120;

  const seen = new Uint8Array(K), frustum = new THREE.Frustum(), clip = new THREE.Matrix4(), eye = new THREE.Vector3(), part = [0, 0];
  const show = (g, list, a, b) => { const from = a >= K ? list.all + list.starts[a - K] : list.starts[a]; g.setDrawRange(from, b <= a ? 0 : (b >= K ? list.all + list.starts[b - K] : list.starts[b]) - from); };
  /** Shortest stretch of the lap with every step marked at least `least`: part = first step, step after the last (may pass the line). */
  const stretch = (least) => {
    let first = -1, last = -1, gap = 0, open = 0;
    for (let k = 0; k < K; k++) {
      if (seen[k] < least) continue;
      if (first < 0) first = k; else if (k - last - 1 > gap) { gap = k - last - 1; open = k; }
      last = k;
    }
    if (first < 0) part[0] = part[1] = 0;
    else if (first + K - last - 1 >= gap) { part[0] = first; part[1] = last + 1; } else { part[0] = open; part[1] = open + K - gap; }
  };
  /** seen: 0 = out of the picture, 1 = in it, 2 = in it and nearer than `reach`. */
  const look = (camera, reach) => {
    frustum.setFromProjectionMatrix(clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld));
    eye.setFromMatrixPosition(camera.matrixWorld);
    for (let k = 0; k < K; k++) seen[k] = fine.starts[k] === fine.starts[k + 1] || !frustum.intersectsBox(boxes[k]) ? 0 : boxes[k].distanceToPoint(eye) < reach ? 2 : 1;
  };
  /** part = the steps that need the full rail, one more at each end. A long lens makes far things large again. */
  const near = (camera) => {
    look(camera, mesh.userData.reach * Math.max(1, camera.projectionMatrix.elements[5] / 1.7));
    stretch(2);
    if (part[1] <= part[0]) return;
    part[1] = Math.min(part[1] + 1, part[0] - 1 + K);
    if (--part[0] < 0) { part[0] += K; part[1] += K; }
  };
  const warming = (scene) => { for (let o = mesh; o; o = o.parent) if (o.userData.apexPrewarm) return true; return Boolean(scene?.userData.apexPrewarm); };
  mesh.onBeforeRender = (_renderer, scene, camera) => {
    if (warming(scene)) { geo.setDrawRange(0, fine.all); return; }
    near(camera);
    show(geo, fine, part[0], part[1]);
  };
  distant.onBeforeRender = (_renderer, scene, camera) => {
    if (warming(scene)) { distant.geometry.setDrawRange(0, far.all); return; }
    near(camera);
    if (part[1] > part[0]) {
      // The rest of the lap, and at both ends the last step of the full rail as well: no hole where one hands over to the other
      const from = part[1] - 1, to = part[0] + 1 + K;
      part[0] = part[1] = 0;
      if (to - from > 2) for (let k = from; k < to; k++) if (seen[k % K]) { if (!part[1]) part[0] = k; part[1] = k + 1; }
      if (part[0] >= K) { part[0] -= K; part[1] -= K; }
    } else stretch(1);
    show(distant.geometry, far, part[0], part[1]);
  };
  mesh.onBeforeShadow = (_renderer, _mesh, _camera, shadowCamera) => { look(shadowCamera, 0); stretch(1); show(geo, fine, part[0], part[1]); };
  mesh.add(distant);
  return mesh;
}

function cullLongMesh(mesh, center, faces) {
  if (mesh.userData.perimDeform?.isRail) return twoStepRail(mesh, center, faces);
  const geo = mesh.geometry, index = geo.index.array, pos = geo.attributes.position.array, step = faces * 3, n = Math.ceil(index.length / step);
  geo.userData.faces = geo.index.count / 3; // the index is doubled below
  // Pieces in the order of the lap: one draw range can then hold what is in view, not all three courses of every run
  const at = new Float32Array(n), C = center || [], S = C.length;
  for (let k = 0; k < n; k++) {
    const v = index[k * step] * 3; let best = Infinity;
    for (let i = 0; i < S; i += 3) { const d = (C[i][0] - pos[v]) ** 2 + (C[i][2] - pos[v + 2]) ** 2; if (d < best) { best = d; at[k] = i; } }
  }
  const order = Array.from({ length: n }, (_, k) => k).sort((a, b) => at[a] - at[b] || a - b), sorted = new index.constructor(index.length);
  let w = 0;
  for (const k of order) { const part = index.subarray(k * step, Math.min(index.length, (k + 1) * step)); sorted.set(part, w); w += part.length; }
  geo.setIndex(new THREE.BufferAttribute(sorted, 1));
  return cullIndexedLoop(mesh, faces * 10);
}

function addSpatialInstances(group, source, size) {
  const cells = new Map();
  const matrices = source.instanceMatrix.array;
  for (let i=0; i<source.count; ++i) {
    const x = Math.floor(matrices[i*16+12]/size);
    const z = Math.floor(matrices[i*16+14]/size);
    const key = x + "," + z;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(i);
  }
  const map = new Array(source.count);
  if (cells.size === 1) {
    source.instanceMatrix.needsUpdate = true;
    if (source.instanceColor) source.instanceColor.needsUpdate = true;
    source.computeBoundingSphere();
    group.add(source);
    for (let i = 0; i < source.count; i++) map[i] = { mesh: source, localIdx: i };
    return { chunks: [source], map };
  }
  const chunks = [];
  const m = new THREE.Matrix4(), color = new THREE.Color();
  for (const members of cells.values()) {
    const mesh = new THREE.InstancedMesh(source.geometry, source.material, members.length);
    mesh.name = source.name;
    mesh.receiveShadow = source.receiveShadow;
    mesh.castShadow = source.castShadow;
    mesh.renderOrder = source.renderOrder;
    if (source.userData?.skipShadowCast) mesh.userData.skipShadowCast = true;
    members.forEach((index, i) => {
      source.getMatrixAt(index, m);
      mesh.setMatrixAt(i, m);
      if (source.instanceColor) {
        source.getColorAt(index, color);
        mesh.setColorAt(i, color);
      }
      map[index] = { mesh, localIdx: i };
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
    chunks.push(mesh);
  }
  return { chunks, map };
}

/** How far a plate of the rail has been pushed back, in metres. t = 0..1 along the plate; most plates are straight. */
function railKnock(run, course, plate, t) {
  const h = (k) => { const x = Math.sin(run * 91.7 + plate * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };
  const hit = h(1); // a knock takes neighbouring courses with it, each a little less or more
  if (hit > 0.05) return 0;
  const at = 0.25 + 0.5 * h(2), wide = 0.18 + 0.2 * h(3), d = Math.min(1, Math.abs(t - at) / wide);
  return (0.010 + 0.028 * h(4)) * (0.35 + 0.65 * h(5 + course)) * (1 - d * d * (3 - 2 * d));
}

// Perimeter steel and mesh share their post heights with the solid world. Every span rests on two measured terrain elevations,
// with continuous vertex-indexed W-beam rails, catch-fence mesh & top rails
// (smooth shared subdivided vertices driven by deterministic world-colliders layout
// so crash dents bend cleanly with ZERO rectangular stair-step shearing gaps or detached posts).
const CRANK_OUT = 0.42, CRANK_UP = 0.40; // metres the top of the debris fence reaches over the road, and rises
/**
 * Stands the leaning top of the fence upright again around the given posts: a countdown board is bolted on there,
 * and neither arm nor mesh may pass in front of its numbers. Before the fence is indexed for bending.
 */
function straightenCrank(meshes, spots, reach = 4.5) {
  for (const mesh of meshes) {
    const crank = mesh?.userData.crank, pos = mesh?.geometry.attributes.position, localH = mesh?.userData.perimDeform.localH;
    if (!crank || !spots.length) continue;
    for (let i = 0; i < pos.count; i++) {
      if (!crank[i * 3 + 1]) continue;
      const x = pos.getX(i) - crank[i * 3], z = pos.getZ(i) - crank[i * 3 + 2];
      let keep = 1;
      for (const s of spots) { const t = Math.min(1, Math.max(0, (Math.hypot(s.x - x, s.z - z) / reach - 0.5) * 2)); keep = Math.min(keep, t * t * (3 - 2 * t)); }
      if (keep === 1) continue;
      pos.setXYZ(i, x + crank[i * 3] * keep, pos.getY(i) - crank[i * 3 + 1] * (1 - keep), z + crank[i * 3 + 2] * keep);
      localH[i] -= crank[i * 3 + 1] * (1 - keep);
    }
    pos.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
  }
}

function straightFencing(group, spans, steel, zinc, groundHit = null, precomputedLayout = null, fenceRipple = null, center = null, cloth = null) {
  const pf = precomputedLayout ?? computePerimeterFencingLayout(spans, groundHit);
  if (!pf || !pf.railSpans.length) return null;
  const posts = [], uprightMeta = [], railSpans = [];
  const upAxis = new THREE.Vector3(0, 1, 0), postScale = new THREE.Vector3(), postAt = new THREE.Vector3();
  const pushPost = (pt, extraH, dir, side) => {
    const topY = MESH_BASE_Y + extraH + 0.06;
    const botY = -0.62;
    const h = topY - botY;
    const midLocalY = (topY + botY) * 0.5;
    const turn = new THREE.Quaternion().setFromAxisAngle(upAxis, Math.atan2(-dir.z * side, dir.x * side));
    posts.push(new THREE.Matrix4().compose(postAt.set(pt.x, pt.y + midLocalY, pt.z), turn, postScale.set(1, h, 1)));
    uprightMeta.push({ groundY: pt.y, midLocalY, height: h, turn });
  };
  // Continuous vertex-indexed geometry buffers for:
  //   1. 3-course corrugated steel W-beam Perimeter rails
  //   2. Continuous Perimeter top rails (tubular steel rail matching tapered ends)
  //   3. Continuous subdivided Perimeter catch-fence mesh (4 vertical bands)
  const rPos = [], rUv = [], rIdx = [], rLocalH = [];
  const tRailPos = [], tRailUv = [], tRailIdx = [], tRailLocalH = [];
  const cfPos = [], cfUv = [], cfIdx = [], cfLocalH = [];

  const railCourseY = [0.26, 0.60, 0.94];
  const railCourseH = 0.155;
  const railCourseW = 0.105;
  const railStride = RAIL_SHEET.length; // 12
  // +1 where the road lies on the side of (-dir.z, dir.x)
  const roadSide = (p, q) => {
    let best = Infinity, side = 1;
    for (const c of center ?? []) {
      const dx = c[0] - p.x, dz = c[2] - p.z, d = dx * dx + dz * dz;
      if (d < best) { best = d; side = dz * (q.x - p.x) - dx * (q.z - p.z) < 0 ? -1 : 1; }
    }
    return side;
  };

  // A debris fence leans over the road at its top: what flies up is thrown back. Arm and mesh shrink with the fence
  // towards the ends of a run. crank = by how much each corner was moved for it, so that it can be taken back.
  const crankOf = (extraH) => Math.max(0, Math.min(1, (extraH - 1.0) / (MESH_FULL_H - 1.0)));
  const tRailCrank = [], cfCrank = [];
  const topHalfH = 0.0275;
  const topHalfW = 0.030;
  const topLoop = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
  const topStride = topLoop.length; // 4
  const CF_V_STEPS = 4; // 5 vertical vertices per station for smooth bend coupling

  for (let ri = 0; ri < pf.runs.length; ri++) {
    const rawRun = pf.runs[ri];
    const m = rawRun.length;
    if (!m) continue;
    const rawPts = [v3(rawRun[0][0])];
    const cumLen = new Float32Array(m + 1);
    for (let k = 0; k < m; k++) {
      const a = k === 0 ? rawPts[0] : rawPts[k];
      const b = v3(rawRun[k][1]);
      railSpans.push([a, b]);
      rawPts.push(b);
      cumLen[k + 1] = cumLen[k] + a.distanceTo(b);
    }
    for (let k = 0; k <= m; k++) rawPts[k].y = pf.railLevels[ri][k];
    const totalLen = cumLen[m];
    // Metres from each post to the nearest place without mesh: an end of the run, or a camp that looks over it
    const room = pf.meshRoom?.[ri] ?? cumLen.map((d) => Math.min(d, totalLen - d));
    const side = roadSide(rawPts[m >> 1], rawPts[(m >> 1) + 1]);
    for (let k = 0; k <= m; k++) {
      const p = rawPts[Math.max(0, k - 1)], q = rawPts[Math.min(m, k + 1)], len = Math.hypot(q.x - p.x, q.z - p.z) || 1;
      pushPost(rawPts[k], perimeterMeshHeight(room[k]), { x: (q.x - p.x) / len, z: (q.z - p.z) / len }, side);
    }

    // Subdivide bays to <= 1.5 m spacing so 3.0 m dent radius yields silky smooth curves
    const stations = [];
    let sheets = 0; // the plates are bolted to the posts: a whole number of quarters of the texture from post to post
    for (let k = 0; k < m; k++) {
      const a = rawPts[k], b = rawPts[k + 1];
      const segLen = cumLen[k + 1] - cumLen[k];
      const subCount = perimeterSubdivisions(...rawRun[k]), quarters = Math.max(1, Math.round(segLen / 2.2));
      for (let s = 0; s < subCount; s++) {
        const frac = s / subCount;
        const pt = new THREE.Vector3().lerpVectors(a, b, frac);
        const d = cumLen[k] + segLen * frac;
        stations.push({
          pt,
          dist: d,
          post: s === 0,
          u: (sheets + quarters * frac) * 0.25,
          extraH: perimeterMeshHeight(room[k] + (room[k + 1] - room[k]) * frac),
        });
      }
      sheets += quarters;
    }
    stations.push({
      pt: rawPts[m].clone(),
      dist: totalLen,
      u: sheets * 0.25,
      extraH: perimeterMeshHeight(0),
    });

    const sCount = stations.length;
    if (sCount < 2) continue;

    // Smoothed horizontal unit tangents at every station across bay joints
    const sDirs = new Array(sCount);
    for (let si = 0; si < sCount; si++) {
      const pPrev = stations[si > 0 ? si - 1 : 0].pt;
      const pNext = stations[si < sCount - 1 ? si + 1 : sCount - 1].pt;
      const dx = pNext.x - pPrev.x, dz = pNext.z - pPrev.z;
      const dLen = Math.hypot(dx, dz);
      if (dLen > 1e-5) sDirs[si] = { x: dx / dLen, z: dz / dLen };
      else sDirs[si] = si > 0 ? sDirs[si - 1] : { x: 1, z: 0 };
    }

    // 1. Three courses of W sheet on the side of the posts that faces the road
    for (let ci = 0; ci < railCourseY.length; ci++) {
      const cy0 = railCourseY[ci];
      let prevRing = -1;
      for (let si = 0; si < sCount; si++) {
        const { pt, u } = stations[si];
        const dir = sDirs[si];
        const base = rPos.length / 3;
        // Knocks from many seasons: a plate here and there stands a few centimetres back or hangs a little
        const plate = Math.floor(u * 2 + 0.001), knock = si > 0 && si < sCount - 1 ? railKnock(ri, ci, plate, u * 2 - plate) : 0;
        for (let k = 0; k < railStride; k++) {
          const [ly, lz] = RAIL_SHEET[k], out = lz * railCourseW * side - knock * side * (0.6 + 0.4 * ly);
          const locH = cy0 + railCourseH * ly - Math.abs(knock) * 0.25;
          rPos.push(pt.x - dir.z * out, pt.y + locH, pt.z + dir.x * out);
          rUv.push(u + ci * 0.5, (ci + (1 + ly) * 0.5) / 3);
          rLocalH.push(locH);
          if (prevRing >= 0 && k < railStride - 1) {
            const a = side > 0 ? k : k + 1, b = side > 0 ? k + 1 : k;
            rIdx.push(prevRing + a, prevRing + b, base + a, prevRing + b, base + b, base + a);
          }
        }
        prevRing = base;
      }
    }

    // 2. Continuous tubular steel catch-fence top rail (smoothly following tapered ends)
    {
      let prevRing = -1;
      for (let si = 0; si < sCount; si++) {
        const st = stations[si];
        const hasPrev = si > 0 && (stations[si - 1].extraH > 0.005 || st.extraH > 0.005);
        const hasNext = si < sCount - 1 && (st.extraH > 0.005 || stations[si + 1].extraH > 0.005);
        if (!hasPrev && !hasNext) {
          prevRing = -1;
          continue;
        }
        const dir = sDirs[si];
        const base = tRailPos.length / 3;
        const centerLocalH = MESH_BASE_Y + st.extraH + 0.01;
        const u = st.dist * 0.25;
        for (let k = 0; k < topStride; k++) {
          const [ly, lz] = topLoop[k];
          const locH = centerLocalH + topHalfH * ly;
          tRailPos.push(
            st.pt.x - dir.z * lz * topHalfW,
            st.pt.y + locH,
            st.pt.z + dir.x * lz * topHalfW,
          );
          tRailUv.push(u, (1 + ly) * 0.5);
          tRailLocalH.push(locH);
          tRailCrank.push(0, 0, 0);
          if (prevRing >= 0 && hasPrev) {
            const j = (k + 1) % topStride;
            tRailIdx.push(prevRing + k, prevRing + j, base + k, prevRing + j, base + j, base + k);
          }
        }
        prevRing = base;
      }
    }

    // The arm on every post: a square tube from the top rail up and out over the road, eight faces like a piece of rail
    for (let k = 0; k <= m; k++) {
      const extraH = perimeterMeshHeight(room[k]), s = crankOf(extraH);
      if (s < 0.05) continue;
      const p = rawPts[Math.max(0, k - 1)], q = rawPts[Math.min(m, k + 1)], len = Math.hypot(q.x - p.x, q.z - p.z) || 1;
      const tx = (q.x - p.x) / len, tz = (q.z - p.z) / len, nx = -tz * side, nz = tx * side, base = tRailPos.length / 3, foot = MESH_BASE_Y + extraH;
      for (const e of [0, 1]) for (const [a, b] of topLoop) {
        // across the arm in the upright plane: square to its slope
        const out = e * CRANK_OUT * s + b * 0.016, up = e * CRANK_UP * s - b * 0.016, h = foot + up;
        tRailPos.push(rawPts[k].x + tx * a * 0.019 + nx * out, rawPts[k].y + h, rawPts[k].z + tz * a * 0.019 + nz * out);
        tRailUv.push(k * 0.37 + e * 0.15, (1 + b) * 0.5);
        tRailLocalH.push(h);
        tRailCrank.push(nx * out, up, nz * out);
      }
      for (let c = 0; c < topStride; c++) {
        const j = (c + 1) % topStride;
        tRailIdx.push(base + c, base + j, base + topStride + c, base + j, base + topStride + j, base + topStride + c);
      }
      tRailIdx.push(base + 4, base + 5, base + 6, base + 4, base + 6, base + 7); // welded shut at the tip
      // The clamp that holds the top rail on the post: a collar a finger wider than the rail
      const clamp = tRailPos.length / 3;
      for (const e of [-1, 1]) for (const [ly, lz] of topLoop) {
        tRailPos.push(rawPts[k].x + tx * e * 0.05 + nx * lz * 0.041, rawPts[k].y + foot + 0.01 + ly * 0.038, rawPts[k].z + tz * e * 0.05 + nz * lz * 0.041);
        tRailUv.push(k * 0.37 + e * 0.05, (1 + ly) * 0.5);
        tRailLocalH.push(foot + 0.01 + ly * 0.038);
        tRailCrank.push(0, 0, 0);
      }
      for (let c = 0; c < topStride; c++) {
        const j = (c + 1) % topStride;
        tRailIdx.push(clamp + c, clamp + j, clamp + topStride + c, clamp + j, clamp + topStride + j, clamp + topStride + c);
      }
      tRailIdx.push(clamp, clamp + 2, clamp + 1, clamp, clamp + 3, clamp + 2, clamp + 4, clamp + 5, clamp + 6, clamp + 4, clamp + 6, clamp + 7);
    }

    // The cable the mesh is clipped to along the tips of the arms: without it the wire would end in the air
    {
      let prevRing = -1;
      for (let si = 0; si < sCount; si++) {
        const st = stations[si], lean = crankOf(st.extraH);
        if (lean < 0.05) { prevRing = -1; continue; }
        const dir = sDirs[si], base = tRailPos.length / 3, out = (0.03 + CRANK_OUT * lean) * side, h = MESH_BASE_Y + st.extraH + CRANK_UP * lean;
        for (const [ly, lz] of topLoop) {
          tRailPos.push(st.pt.x - dir.z * (out + lz * 0.011), st.pt.y + h + ly * 0.011, st.pt.z + dir.x * (out + lz * 0.011));
          tRailUv.push(st.dist * 0.25, (1 + ly) * 0.5);
          tRailLocalH.push(h + ly * 0.011);
          tRailCrank.push(-dir.z * CRANK_OUT * lean * side, CRANK_UP * lean, dir.x * CRANK_OUT * lean * side);
        }
        if (prevRing >= 0) for (let k = 0; k < topStride; k++) {
          const j = (k + 1) % topStride;
          tRailIdx.push(prevRing + k, prevRing + j, base + k, prevRing + j, base + j, base + k);
        }
        prevRing = base;
      }
    }

    cloth?.add(stations, sDirs, side, MESH_FULL_H);

    // 3. Continuous diamond chain-link catch-fence mesh (interior full height + smooth tapers)
    {
      const rows = CF_V_STEPS + 2; // the last one is the edge of the mesh on the arms
      let prevCol = -1;
      for (let si = 0; si < sCount; si++) {
        const st = stations[si];
        const hasPrev = si > 0 && (stations[si - 1].extraH > 0.005 || st.extraH > 0.005);
        const hasNext = si < sCount - 1 && (st.extraH > 0.005 || stations[si + 1].extraH > 0.005);
        if (!hasPrev && !hasNext) {
          prevCol = -1;
          continue;
        }
        const base = cfPos.length / 3;
        // Match createCatchFenceMaterial non-instanced UV scale: vFenceUv.x = uv.x * 12.0 -> 3.2 cells/m
        const u = st.dist * (3.2 / 12.0);
        const lean = crankOf(st.extraH);
        for (let r = 0; r < rows; r++) {
          const over = r > CF_V_STEPS ? lean : 0, frac = Math.min(1, r / CF_V_STEPS);
          const hAboveBase = st.extraH * frac;
          const locH = MESH_BASE_Y + hAboveBase + CRANK_UP * over, out = (0.03 + CRANK_OUT * over) * side;
          cfPos.push(st.pt.x - sDirs[si].z * out, st.pt.y + locH, st.pt.z + sDirs[si].x * out); // tied to the front of the posts
          cfUv.push(u, (hAboveBase + Math.hypot(CRANK_OUT, CRANK_UP) * over) / MESH_FULL_H);
          cfLocalH.push(locH);
          cfCrank.push(-sDirs[si].z * CRANK_OUT * over * side, CRANK_UP * over, sDirs[si].x * CRANK_OUT * over * side);
        }
        if (prevCol >= 0 && hasPrev) {
          for (let r = 0; r < rows - 1; r++) {
            const a0 = prevCol + r, a1 = prevCol + r + 1;
            const b0 = base + r, b1 = base + r + 1;
            cfIdx.push(a0, b0, b1, a0, b1, a1);
          }
        }
        prevCol = base;
      }
    }
  }

  // Where a row of advertising boards stops, a plate closes its frame back to the post
  for (const { pt, dir, side, foot, high, before } of cloth?.ends ?? []) {
    const base = tRailPos.length / 3;
    for (const out of [0, before + 0.004]) for (const h of [foot, foot + high]) {
      tRailPos.push(pt.x - dir.z * out * side, pt.y + h, pt.z + dir.x * out * side);
      tRailUv.push(out, h);
      tRailLocalH.push(h);
      tRailCrank.push(0, 0, 0);
    }
    tRailIdx.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
  }

  // The angle iron a raised row of boards stands on, from post to post
  for (const { line, side, foot, before } of cloth?.shelves ?? []) {
    let prevRing = -1;
    for (const { pt, dir } of line) {
      const base = tRailPos.length / 3;
      for (const [ly, lz] of topLoop) {
        const out = (0.5 + 0.5 * lz) * (before + 0.03) * side, h = foot - 0.02 + ly * 0.02;
        tRailPos.push(pt.x - dir.z * out, pt.y + h, pt.z + dir.x * out);
        tRailUv.push(0, (1 + ly) * 0.5);
        tRailLocalH.push(h);
        tRailCrank.push(0, 0, 0);
      }
      if (prevRing >= 0) for (let k = 0; k < topStride; k++) {
        const j = (k + 1) % topStride;
        tRailIdx.push(prevRing + k, prevRing + j, base + k, prevRing + j, base + j, base + k);
      }
      prevRing = base;
    }
  }

  let uprightsMesh = null;
  if (posts.length) {
    uprightsMesh = new THREE.InstancedMesh(postGeometry(0.066, 0.09, 0.022), steel, posts.length);
    uprightsMesh.name = "Perimeter uprights";
    uprightsMesh.castShadow = true;
    uprightsMesh.receiveShadow = true;
    posts.forEach((m, i) => uprightsMesh.setMatrixAt(i, m));
    uprightsMesh.instanceMatrix.needsUpdate = true;
    uprightsMesh.computeBoundingSphere();
    group.add(uprightsMesh);
  }

  let railsMesh = null;
  if (rPos.length && rIdx.length) {
    const railsGeo = new THREE.BufferGeometry();
    railsGeo.setAttribute("position", new THREE.Float32BufferAttribute(rPos, 3));
    railsGeo.setAttribute("uv", new THREE.Float32BufferAttribute(rUv, 2));
    railsGeo.setIndex(rIdx);
    railsGeo.computeVertexNormals();
    railsGeo.computeBoundingSphere();
    railsMesh = new THREE.Mesh(railsGeo, zinc);
    railsMesh.name = "Perimeter rails";
    railsMesh.castShadow = true;
    railsMesh.receiveShadow = true;
    railsMesh.userData.skipProbe = true;
    railsMesh.userData.perimDeform = { localH: new Float32Array(rLocalH), isRail: true };
    group.add(cullLongMesh(railsMesh, center, 22));
  }

  let topRailMesh = null;
  if (tRailPos.length && tRailIdx.length) {
    const topGeo = new THREE.BufferGeometry();
    topGeo.setAttribute("position", new THREE.Float32BufferAttribute(tRailPos, 3));
    topGeo.setAttribute("uv", new THREE.Float32BufferAttribute(tRailUv, 2));
    topGeo.setIndex(tRailIdx);
    topGeo.computeVertexNormals();
    topGeo.computeBoundingSphere();
    topRailMesh = new THREE.Mesh(topGeo, steelMaterial({ bend: (s) => applyFenceRippleShader(s, fenceRipple, 0.85) }));
    topRailMesh.name = "Perimeter top rails";
    topRailMesh.castShadow = false;
    topRailMesh.userData.skipShadowCast = true;
    topRailMesh.userData.skipProbe = true;
    topRailMesh.receiveShadow = true;
    topRailMesh.userData.perimDeform = { localH: new Float32Array(tRailLocalH), isRail: false };
    topRailMesh.userData.crank = new Float32Array(tRailCrank);
    group.add(cullLongMesh(topRailMesh, center, 8));
  }

  // Crisp metallic diamond chain-link catch-fence mesh spanning full-height + tapered runs continuously
  const cfMat = fenceMaterial(MESH_FULL_H, { tear: fenceRipple?.tear, bend: (s) => applyFenceRippleShader(s, fenceRipple, 1.45) });
  let cfMesh = null;
  if (cfPos.length && cfIdx.length) {
    const cfGeo = new THREE.BufferGeometry();
    cfGeo.setAttribute("position", new THREE.Float32BufferAttribute(cfPos, 3));
    cfGeo.setAttribute("uv", new THREE.Float32BufferAttribute(cfUv, 2));
    cfGeo.setIndex(cfIdx);
    cfGeo.computeVertexNormals();
    cfGeo.computeBoundingSphere();
    cfMesh = new THREE.Mesh(cfGeo, cfMat);
    cfMesh.name = "Perimeter catch-fence mesh";
    cfMesh.castShadow = false;
    cfMesh.userData.skipShadowCast = true;
    cfMesh.receiveShadow = true;
    cfMesh.userData.perimDeform = { localH: new Float32Array(cfLocalH), isRail: false };
    cfMesh.userData.crank = new Float32Array(cfCrank);
    group.add(cullLongMesh(cfMesh, center, 10));
  }
  const clothMesh = cloth?.build({ tear: fenceRipple?.tear, bend: (s) => applyFenceRippleShader(s, fenceRipple, 1.45) }) ?? null;
  if (clothMesh) group.add(cullLongMesh(clothMesh, center, 2));
  const clothShade = cloth?.shade() ?? null;
  if (clothShade) group.add(cullLongMesh(clothShade, center, 2));

  // Smooth 3.2m downward-sloping galvanized W-beam Armco terminal ramps dipping cleanly
  // into turf/gravel (end-cap top >= 12cm below ground) at every open start/end.
  let termMesh = null;
  const terminalSpecs = pf.terminals.map((t) => ({
    anchor: v3(t.anchor),
    mid: v3(t.mid),
    tip: v3(t.tip),
    dir: v3(t.dir),
    len: t.len,
    h: t.h,
    w: t.w,
  }));
  if (terminalSpecs.length) {
    const stride = 36, half = RAIL_SHEET.length;
    const tPos = [], tUv = [], tIdx = [];
    const tipHScale = 0.46;
    // The three courses run on from the last post and dive into the ground together
    const addTermRing = (p, dir, side, u, hScale, wScale, prevRing, cap) => {
      const base = tPos.length / 3;
      for (let k = 0; k < stride; k++) {
        const ci = Math.floor(k / half), [y, z] = RAIL_SHEET[k % half], out = z * railCourseW * wScale * side;
        tPos.push(p.x - dir.z * out, p.y + ((ci - 1) * 0.34 + railCourseH * y) * hScale, p.z + dir.x * out);
        tUv.push(u, (ci + (1 + y) / 2) / 3);
        if (prevRing >= 0 && k % half < half - 1) {
          const a = side > 0 ? k : k + 1, b = side > 0 ? k + 1 : k;
          tIdx.push(prevRing + a, prevRing + b, base + a, prevRing + b, base + b, base + a);
        }
      }
      if (cap) {
        const capBase = base + stride;
        for (let k = 0; k < stride; k++) {
          const i = (base + k) * 3;
          tPos.push(tPos[i], tPos[i + 1], tPos[i + 2]);
          tUv.push(0.25, 0.5);
          tIdx.push(capBase + stride, capBase + k, capBase + (k + 1) % stride);
        }
        tPos.push(p.x, p.y, p.z);
        tUv.push(0.25, 0.5);
      }
      return base;
    };
    for (const { anchor, mid, tip, dir } of terminalSpecs) {
      const side = roadSide(anchor, { x: anchor.x + dir.x, z: anchor.z + dir.z });
      const r0 = addTermRing(anchor, dir, side, 0.0, 1.0, 1.0, -1, false);
      const r1 = addTermRing(mid, dir, side, 0.2, 0.76, 0.84, r0, false);
      addTermRing(tip, dir, side, 0.4, tipHScale, 0.62, r1, true);
    }
    const termGeo = new THREE.BufferGeometry();
    termGeo.setAttribute("position", new THREE.Float32BufferAttribute(tPos, 3));
    termGeo.setAttribute("uv", new THREE.Float32BufferAttribute(tUv, 2));
    termGeo.setIndex(tIdx);
    termGeo.computeVertexNormals();
    termGeo.computeBoundingSphere();
    termMesh = new THREE.Mesh(termGeo, zinc);
    termMesh.name = "Perimeter Armco terminals";
    termMesh.castShadow = true;
    termMesh.receiveShadow = true;
    group.add(termMesh);
  }
  return {
    uprights: uprightsMesh,
    uprightMeta,
    railsMesh,
    topRailMesh,
    catchFenceMesh: cfMesh,
    clothMesh,
    railSpans,
    termMesh,
    terminals: terminalSpecs,
  };
}

/** Sculpted unit-scale ribbed racing tire geometry (exact radius = 1.0, height = 1.0, Y in [-0.5, 0.5]). */
/** One tyre of a stacked wall (unit radius and height): tread, shoulders, side wall and the dark hole. */
function buildWallTyreGeo() {
  const pts = [[0.95, -0.5], [1.0, -0.3], [1.0, 0.3], [0.9, 0.49], [0.57, 0.46], [0.52, 0.0]].map(([x, y]) => new THREE.Vector2(x, y));
  const geo = new THREE.LatheGeometry(pts, 12);
  shadeRubber(geo, (i) => [0.40, 0.92, 0.95, 0.62, 0.40, 0.04][i % pts.length]);
  return geo;
}

/** A column of four tyres seen from a distance. Base at y = 0, unit height. */
function buildTyreDrumGeo() {
  const pts = [], shade = [];
  for (let l = 0; l < 4; l++) {
    pts.push(new THREE.Vector2(0.93, l / 4), new THREE.Vector2(1.0, (l + 0.5) / 4));
    shade.push(0.34, 0.95);
  }
  pts.push(new THREE.Vector2(0.92, 1), new THREE.Vector2(0.0, 0.94));
  shade.push(0.62, 0.12);
  const geo = new THREE.LatheGeometry(pts, 6);
  shadeRubber(geo, (i) => shade[i % pts.length]);
  return geo;
}
/** The same drum where its ribs are smaller than a pixel. */
function buildFarDrumGeo() {
  const geo = new THREE.LatheGeometry([new THREE.Vector2(0.965, 0), new THREE.Vector2(0.965, 1), new THREE.Vector2(0, 0.95)], 6);
  shadeRubber(geo, (i) => (i % 3 === 2 ? 0.12 : 0.64));
  return geo;
}

function shadeRubber(geo, value) {
  const n = geo.attributes.position.count, c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.fill(value(i), i * 3, i * 3 + 3);
  geo.setAttribute("color", new THREE.BufferAttribute(c, 3));
}

/** Torn patch of bark on the front half of a trunk (unit radius, facing +Z): pale wood inside, dark ragged rim. */
function barkScarGeo() {
  const cols = 9, rows = 7, pos = [], col = [], idx = [];
  const c = new THREE.Color();
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      const u = i / cols - 0.5, v = j / rows - 0.5;
      const edge = Math.max(Math.abs(u), Math.abs(v)) > 0.48;
      const rag = Math.sin(i * 12.9 + j * 78.2) * 0.5 + 0.5;
      const w = 1.5 * Math.sqrt(Math.max(0.05, 1 - (v * 1.75) ** 2)) * (edge ? 0.86 + 0.28 * rag : 1); // narrower at both ends
      const a = u * w, r = edge ? 0.985 : 1.0 + 0.012 * rag;
      pos.push(Math.sin(a) * r, v + (edge ? (rag - 0.5) * 0.16 : 0), Math.cos(a) * r);
      c.setHex(edge ? 0x3b2a1d : rag > 0.8 ? 0x8a6a45 : 0xc9a676).multiplyScalar(edge ? 1 : 0.85 + 0.2 * rag);
      col.push(c.r, c.g, c.b);
    }
  }
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const a = j * (cols + 1) + i;
    idx.push(a, a + 1, a + cols + 2, a, a + cols + 2, a + cols + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Leaf about one unit long, folded along its middle. */
function fallenLeafGeo() {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, -1, 0.42, 0.12, -0.1, 0, 0, 0.9, -0.42, 0.12, -0.1], 3));
  g.setIndex([0, 2, 1, 0, 3, 2]);
  g.computeVertexNormals();
  return g;
}

// Tileable 512×512 alpine scree/strata albedo + Sobel tangent-space normal map.
function rockTexture() {
  let seed = 78819;
  const size = 512, mask = size - 1;
  const map = new Uint8Array(size * size * 4);
  const norm = new Uint8Array(size * size * 4);
  const noise = new Float32Array(size * size);
  for (let step = 64; step >= 1; step >>= 1) {
    const n = size / step;
    const cells = Float32Array.from({ length: n * n }, () =>
      ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) - .5);
    const lerp = THREE.MathUtils.lerp;
    for (let y = 0; y < size; y++) {
      const a = Math.floor(y / step) * n, b = (a + n) % cells.length;
      const fy = (y % step) / step;
      for (let x = 0; x < size; x++) {
        const i = Math.floor(x / step), j = (i + 1) % n;
        const f = (x % step) / step;
        noise[y * size + x] += lerp(lerp(cells[a + i], cells[a + j], f),
          lerp(cells[b + i], cells[b + j], f), fy);
      }
    }
  }
  for (let i = 0; i < noise.length; i++) {
    const value = THREE.MathUtils.clamp(Math.round(176 + 92 * noise[i]), 44, 255);
    map.set([value, value, value, 255], i * 4);
  }
  const strength = 2.1;
  for (let y = 0; y < size; y++) {
    const ym = ((y - 1) & mask) * size;
    const y0 = y * size;
    const yp = ((y + 1) & mask) * size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;
      const gx = ((noise[ym + xp] + 2 * noise[y0 + xp] + noise[yp + xp]) -
                  (noise[ym + xm] + 2 * noise[y0 + xm] + noise[yp + xm])) * strength;
      const gy = ((noise[yp + xm] + 2 * noise[yp + x] + noise[yp + xp]) -
                  (noise[ym + xm] + 2 * noise[ym + x] + noise[ym + xp])) * strength;
      const nx = -gx, ny = -gy;
      const inv = 1 / Math.hypot(nx, ny, 1);
      const o = (y0 + x) * 4;
      norm[o]     = THREE.MathUtils.clamp(Math.round((nx * inv * 0.5 + 0.5) * 255), 0, 255);
      norm[o + 1] = THREE.MathUtils.clamp(Math.round((ny * inv * 0.5 + 0.5) * 255), 0, 255);
      norm[o + 2] = THREE.MathUtils.clamp(Math.round((inv * 0.5 + 0.5) * 255), 0, 255);
      norm[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(map, size, size);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;

  const normalMap = new THREE.DataTexture(norm, size, size);
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.minFilter = THREE.LinearMipmapLinearFilter;
  normalMap.magFilter = THREE.LinearFilter;
  normalMap.generateMipmaps = true;
  normalMap.anisotropy = 4;
  normalMap.needsUpdate = true;
  return { map: tex, normalMap };
}


// Seeded, periodic value noise. The x coordinate is a fraction of one
// revolution. Integer frequencies keep all drainage channels continuous
// across the duplicated UV seam.
function valleyNoise(seed) {
  const rng=groveRandom(seed);
  const lookup=Float32Array.from({length:512*64},()=>2*rng()-1);
  const lerp=THREE.MathUtils.lerp;
  return (turn,depth,period) => {
    const x=turn*period;
    const i=Math.floor(x), j=Math.floor(depth);
    const u=x-i, v=depth-j;
    const tx=u*u*(3-2*u), ty=v*v*(3-2*v);
    const l=((i%period)+period)%period, r=(l+1)%period;
    const a=(j&63)*512, b=((j+1)&63)*512;
    return lerp(lerp(lookup[a+l],lookup[a+r],tx),lerp(lookup[b+l],lookup[b+r],tx),ty);
  };
}

// Three independently eroded watersheds. Broad glacial shoulders give way
// to ridges, scree and asymmetric gullies. The ground nearest the circuit
// remains the height required by the simulation.
function mountainRange(origin, radius, profile, seed, layer, rockMaps) {
  const front=layer===0, back=layer===2;
  const { limestone,treeLine,height,snow,mesa,rolling }=profile;
  const cols=front?640:back?896:1536;
  const rows=front?20:back?22:36;
  const points=new Float32Array((cols+1)*rows*3);
  const colors=new Float32Array(points.length);
  const coords=new Float32Array((cols+1)*rows*2);
  const faces=[];
  const slope=new THREE.Color(rolling?0x485837:mesa?0x5e523d:0x394638);
  const rock=new THREE.Color(limestone);
  const tmp=new THREE.Color();
  const noise=valleyNoise(seed);
  const land=groveRandom(seed+84037);
  const top=front?(rolling?57:mesa?80:73):back?height*1.29:height;
  const span=front?189:back?289:273;
  const distance=radius+(front?64:back?396:163);
  const smooth=THREE.MathUtils.smoothstep;
  const peaks=[];
  // Select local maxima, then build a broken divide rather than a
  // sinusoid. Each massif has a steep face and a long lee shoulder.
  const count=front?18:back?27:23;
  for(let p=0;p<count;p++) {
    peaks.push({
      az:(p+.83*land())/count, height:.44+.58*land(),
      left:.045+.071*land(), right:.027+.059*land(),
    });
  }
  for(let i=0;i<=cols;++i) {
    const u=(i%cols)/cols, t=2*Math.PI*u;
    const bend=u+.009*noise(u,4.5,19)+.003*noise(u,8,43);
    let divide=0;
    for(const peak of peaks) {
      let d=bend-peak.az;
      d-=Math.round(d);
      const f=Math.abs(d)/(d<0?peak.left:peak.right);
      const peakHeight=peak.height*(1-(rolling||front?f*f:mesa?f**1.5:f**.83));
      divide=Math.max(divide,peakHeight);
    }
    const mass=.24+.79*divide+.065*noise(u,3,34);
    const length=span*(.87+.18*noise(u,18,8)+.071*noise(u,17,24));
    for(let j=0;j<rows;++j) {
      const k=i*rows+j;
      const f=Math.min(1,j/(rows-2));
      const flow=u+.009*noise(u,20+f*.96,13)+.0038*noise(u,32+f*1.58,36);
      const fork=flow+.0019*noise(flow,42+f*2.23,77);
      const soil=noise(fork,8+f*6.4,116);
      const shards=noise(fork,36+f*8.3,279);
      const large=.55-Math.abs(noise(flow,14+f*1.9,41));
      const small=.42-Math.abs(noise(fork,7+f*3.3,103));
      const rubble=noise(fork,45+f*8,499);
      const crag=.16*large+.114*small+.094*soil+.047*shards+.027*rubble;
      const detail=front ? .56:rolling ? .55:mesa ? .78:1.12;
      let progress=f**(mesa?1.15:front ? .79:1.35);
      if(mesa&&!front) progress=.51*f+.49*smooth(f,.69,.92);
      const hills=noise(u,28+f*2.3,18)*Math.sin(Math.PI*f);
      let h=top*(mass*progress + .23*hills + crag*detail*smooth(f,.02,.45));
      if(mesa && !front) h+=2*Math.sin(.16*h+noise(u,3,9));
      const r=distance+f*length+54*large*Math.sin(f*Math.PI)+(j===rows-1?63:0);
      coords[k*2]=i/cols*48+.051*soil+.05*f;
      coords[k*2+1]=f*2.87+.17*large+.58*noise(u,17,7);
      points[k*3]=origin.x+Math.cos(t)*r;
      points[k*3+1]=origin.y+(j===rows-1?-9:h-3.8);
      points[k*3+2]=origin.z+Math.sin(t)*r;
      const exposed=smooth(h+17*soil+11*shards,treeLine-17,treeLine+9);
      tmp.copy(slope).lerp(rock,exposed);
      tmp.multiplyScalar(.82+.39*large+.36*soil+.22*small+.17*shards+.25*hills);
      tmp.toArray(colors,k*3);
      if(j===rows-1||i===cols) continue;
      const next=(i+1)*rows+j;
      faces.push(k,next,k+1,k+1,next,next+1);
    }
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute("position",new THREE.BufferAttribute(points,3));
  geo.setAttribute("color",new THREE.BufferAttribute(colors,3));
  geo.setAttribute("uv",new THREE.BufferAttribute(coords,2));
  geo.setIndex(faces);
  geo.computeVertexNormals();
  const normal=geo.attributes.normal;
  const v=new THREE.Vector3(), seam=new THREE.Vector3();
  for(let j=0;j<rows;j++) {
    const far=cols*rows+j;
    v.fromBufferAttribute(normal,j).add(seam.fromBufferAttribute(normal,far)).normalize();
    normal.setXYZ(j,v.x,v.y,v.z);
    normal.setXYZ(far,v.x,v.y,v.z);
  }

  // Draw distant layers after opaque scenery so hidden mountain fragments
  // fail depth testing before sampling their rock materials.
  // Keep the range in the opaque queue for depth-tested rain, fences and
  // headlights. Its alpha mixes with the actual cloud field on stormy days.
  const mat=new THREE.MeshLambertMaterial({
    vertexColors:true,
    map: rockMaps.map,
    normalMap: rockMaps.normalMap,
    normalScale: new THREE.Vector2(1.35, 1.35),
    blendSrcAlpha:THREE.OneFactor,
  });
  const cloudWeight = {value:0};
  // Use the same weather colors as the road, thinning the atmosphere
  // aloft. Snow collects on shelves while steeper faces expose granite.
  mat.customProgramCacheKey = () => `apex_proc_mountain_2026_v2_${layer}`;
  mat.onBeforeCompile = shader => {
    shader.uniforms.cloudWeight=cloudWeight;
    shader.uniforms.snowLine={value:snow};
    shader.uniforms.hazeDepth={value:front ? .89:back?1.04:.96};
    shader.uniforms.rockBands={value:mesa ? .54:rolling ? .04:.19};
    shader.vertexShader = "varying vec3 vMountain;\nuniform float hazeDepth;\n"+shader.vertexShader.replace("#include <fog_vertex>", `
      #include <fog_vertex>
      vMountain=vec3(position.y,normal.y,normal.x);
      #ifdef USE_FOG
        float altitude=smoothstep(21.,190.,position.y);
        vFogDepth=max(vFogDepth*hazeDepth*(1.0-.33*altitude),260.0);
      #endif`);
    shader.fragmentShader="uniform float cloudWeight;\nvarying vec3 vMountain;\nuniform float snowLine;\nuniform float rockBands;\n"+shader.fragmentShader.replace("#include <color_fragment>", `
      #include <color_fragment>
      float rockValue=texture2D(map, vMapUv*.46).r;
      float fissure=texture2D(map, vMapUv*vec2(2.0,1.32)).r;
      float slope=clamp(vMountain.y,0.,1.);
      float bed=sin(vMountain.x*.26+vMapUv.x*.81+rockValue*4.);
      float strata=.5+.5*sin(bed*3.+vMountain.x*.52);
      diffuseColor.rgb*=1.-rockBands*strata*strata;
      diffuseColor.rgb*=.73+.45*rockValue;
      float scratch=texture2D(map,vMapUv*vec2(4.1,1.7)).r;
      float microRock=texture2D(map,vMapUv*vec2(11.5,5.2)).r;
      float altitude=vMountain.x + vMountain.z*13. + 81.*(rockValue-.68) + 44.*(fissure-.68) + 24.*(scratch-.68);
      float snow=smoothstep(snowLine-15.,snowLine+8.,altitude)
        *smoothstep(.35,.76,slope+.36*(rockValue-.62)+.30*(fissure-.66));
      // Sharper alpine granite relief & crisp glacier snow pockets
      diffuseColor.rgb *= 0.84 + 0.32 * microRock;
      vec3 snowColor = vec3(0.76, 0.83, 0.93) * (0.72 + 0.38 * scratch);
      diffuseColor.rgb = mix(diffuseColor.rgb, snowColor, snow);
    `).replace("#include <fog_fragment>", `
      vec3 rockLight = gl_FragColor.rgb;
      #include <fog_fragment>
      #ifdef USE_FOG
        if (cloudWeight > 0.) {
          float sight = (vMountain.x - cameraPosition.y) / max(1.,length(vViewPosition));
          float high = smoothstep(.027,.216,sight);
          float bank = smoothstep(26.,161.,vMountain.x + 31. * (rockValue - .58));
          // The crest is in shadow under the ceiling. Preserve a little
          // granite contrast even beyond the normal ground-level fog range.
          vec3 mist = fogColor * (1. - .706 * high);
          vec3 dimmed = mix(rockLight * .63, mist, fogFactor * .765);
          gl_FragColor.rgb = mix(gl_FragColor.rgb,dimmed,cloudWeight);
          gl_FragColor.a = 1. - cloudWeight * (.41*high + .255*bank + .195*fogFactor);
        }
      #endif
    `);
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: false,
      aerialPerspective: true,
      cloudStrength: 0.56,
    });
  };
  const mesh=new THREE.Mesh(geo,mat);
  mesh.name=["Wooded foothills","Rock escarpment","Far divide"][layer];
  mesh.renderOrder = 12 + layer;
  mesh.userData.setCloudCover = (cover,skyOrder) => {
    const weight=THREE.MathUtils.clamp((cover-.61)/.33,0,1);
    if (weight===cloudWeight.value) return;
    cloudWeight.value = weight;
    mesh.renderOrder = weight ? skyOrder + 3 - layer : 12 + layer;
    mat.blending = weight ? THREE.CustomBlending : THREE.NormalBlending;
  };
  return cullIndexedLoop(mesh, 2 * (rows-1) * 32);
}

// Paint individual boughs. The bole, branches and crowns
// occupy different points in space and present different silhouettes in turns.
function groveRandom(seed) {
  return () => (seed = (Math.imul(seed,1664525)+1013904223) >>> 0) / 4294967296;
}


/** Sculpted angular stratified terracotta sandstone rock outcrop/boulder geometry for Moab/Sedona desert. */
function sandstoneRockGeometry(detail = 2) {
  const geo = new THREE.IcosahedronGeometry(1.0, detail);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const ox = pos.getX(i), oy = pos.getY(i), oz = pos.getZ(i);
    const len = Math.hypot(ox, oy, oz) || 1;
    const nx = ox / len, ny = oy / len, nz = oz / len;
    // Stratified horizontal Navajo sandstone bedding ledges + fractured angular facets
    const ridge1 = Math.abs(Math.sin(nx * 2.9 + nz * 2.1 + 0.4)) * 0.18;
    const ridge2 = Math.cos(nx * 4.7 - nz * 3.8 + ny * 1.9) * 0.11;
    const strata = Math.sin(ny * 13.5 + nx * 1.1) * 0.06 + Math.cos(ny * 25.0 - nz * 0.9) * 0.025;
    const rScale = 0.82 + ridge1 + ridge2 + strata;
    let vx = nx * rScale;
    let vz = nz * rScale;
    // Flattened tabletop mesa cap & grounded wide base
    let vy = ny * (0.76 + ridge2 * 0.55);
    if (ny > 0.56) vy = 0.56 * 0.76 + (ny - 0.56) * 0.34;
    if (ny < -0.35) {
      vy = -0.35 * 0.76 + (ny + 0.35) * 0.38;
      vx *= 1.08;
      vz *= 1.08;
    }
    pos.setXYZ(i, vx, vy, vz);
    uv.setXY(i, (Math.atan2(nz, nx) / (Math.PI * 2) + 0.5) * 2.0, (ny * 0.5 + 0.5) * 1.6);
    // Warm sunlit upper sandstone shelf vs cool grounded contact AO & dark bedding crevices
    const h01 = THREE.MathUtils.clamp((vy + 0.55) / 1.15, 0, 1);
    const crevice = 1.0 - Math.max(0, -strata) * 2.2;
    const ao = (0.56 + 0.48 * Math.pow(h01, 0.78)) * crevice;
    col[i * 3] = Math.min(1.08, ao * 1.04);
    col[i * 3 + 1] = Math.min(1.04, ao * 0.96);
    col[i * 3 + 2] = Math.min(1.02, ao * 0.88);
  }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/** Large terraced flat-topped Navajo sandstone butte/mesa geometry for Moab/Sedona valley floor. */
function sandstoneMesaGeometry() {
  const geo = new THREE.IcosahedronGeometry(1.0, 3);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const col = new Float32Array(pos.count * 3);
  const nyWallBot = -0.15;
  const nyWallTop = 0.54;
  const wallSpan = nyWallTop - nyWallBot;
  const capRadiusNorm = Math.sqrt(1.0 - nyWallTop * nyWallTop);
  const tStepTop = 0.58 + (Math.floor(4.5) / 4.5) * 0.42;
  const rimScale = 1.08 - 0.34 * tStepTop;
  const rimY = -0.14 + (0.82 + (Math.floor(4.5) / 4.5) * 0.18) * 0.88;
  for (let i = 0; i < pos.count; i++) {
    const ox = pos.getX(i), oy = pos.getY(i), oz = pos.getZ(i);
    const len = Math.hypot(ox, oy, oz) || 1;
    const nx = ox / len, ny = oy / len, nz = oz / len;
    const rCyl = Math.hypot(nx, nz);
    const dirX = rCyl > 1e-4 ? nx / rCyl : 0.0;
    const dirZ = rCyl > 1e-4 ? nz / rCyl : 0.0;
    const az = Math.atan2(nz, nx);
    // Angular vertical cliff buttresses + sharper periodic vertical flute ribs (zero rounded domes!)
    const buttress = 0.84
      + 0.16 * Math.cos(az * 3.0 + 0.6)
      + 0.10 * Math.sin(az * 5.0 - 0.9)
      + 0.065 * Math.cos(az * 7.0 + 0.35);
    const ribPhase = (((az / (Math.PI * 2)) + 1.0) * 7.0) % 1.0;
    const sharpRib = 1.0 - Math.abs(ribPhase * 2.0 - 1.0) * 2.0;
    const flute = 0.068 * sharpRib + 0.042 * (1.0 - Math.abs(Math.sin(az * 5.0 + 0.45)) * 2.0);
    const baseProfile = buttress + flute;
    let rHoriz;
    let vy;
    let strataDark = 1.0;
    if (ny > nyWallTop) {
      // Crisp beveled rim transitioning onto a dead-flat tabletop sandstone caprock
      const tCap = (ny - nyWallTop) / (1.0 - nyWallTop);
      const bevel = Math.min(1.0, tCap / 0.18);
      const rUnitCap = rCyl / capRadiusNorm;
      vy = rimY + 0.048 * bevel + 0.012 * Math.sin(az * 3.0 + 0.4) * (1.0 - tCap);
      rHoriz = baseProfile * rimScale * rUnitCap * (1.0 - 0.04 * bevel);
    } else if (ny >= nyWallBot) {
      // Sharp angular stepped horizontal sandstone cliff terraces (4-5 distinct benches)
      const tWall = (ny - nyWallBot) / wallSpan;
      const stepFrac = Math.floor(tWall * 4.5) / 4.5;
      const tStepped = tWall * 0.58 + stepFrac * 0.42;
      const tierWave = Math.sin(tWall * Math.PI * 9.0);
      vy = -0.14 + (tWall * 0.82 + stepFrac * 0.18) * 0.88;
      rHoriz = baseProfile * (1.08 - 0.34 * tStepped) + 0.024 * tierWave;
      strataDark = 1.0 - Math.max(0.0, -tierWave) * 0.24;
    } else {
      // Broad flared talus skirt plunging cleanly to local Y = -0.62 for 100% slope grounding
      const tBot = (nyWallBot - ny) / (1.0 + nyWallBot);
      vy = -0.14 - tBot * 0.48;
      const talusFlare = 1.08 + 0.28 * Math.sin(Math.min(1.0, tBot / 0.72) * Math.PI * 0.5);
      const botClose = tBot > 0.72 ? Math.max(0.0, 1.0 - (tBot - 0.72) / 0.28) : 1.0;
      rHoriz = (buttress + flute * (1.0 - 0.35 * tBot)) * talusFlare * botClose;
    }
    const vx = dirX * rHoriz;
    const vz = dirZ * rHoriz;
    pos.setXYZ(i, vx, vy, vz);
    uv.setXY(i, (az / (Math.PI * 2) + 0.5) * 3.0, (vy + 0.62) * 1.4);
    const h01 = THREE.MathUtils.clamp((vy + 0.62) / 1.40, 0, 1);
    const capLift = ny > nyWallTop ? 1.06 : 1.0;
    const ao = (0.46 + 0.56 * Math.pow(h01, 0.74)) * strataDark * capLift;
    col[i * 3] = Math.min(1.10, ao * 1.05);
    col[i * 3 + 1] = Math.min(1.04, ao * 0.94);
    col[i * 3 + 2] = Math.min(0.98, ao * 0.84);
  }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * What each detail step leaves out: only things a car cannot reach or hit. rails: metres of full guard rail; tyres: share
 * of the distance up to which tyre walls keep their shape. Trees and grass have their own steps (nature-trees.js,
 * nature-ground.js).
 */
const DETAIL = {
  high: { rails: 120, tyres: 1 },
  medium: { rails: 80, tyres: 0.75 },
  low: { rails: 50, tyres: 0.5 },
};

// ---------------------------------------------------------------------------
// The land beyond the verge: ground colour map, far woods, rock walls, farms
// ---------------------------------------------------------------------------

const step01 = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};
/** Fields: rectangles of 90 to 170 m in one common direction. edge = m to the nearest boundary. */
function fieldGrid(seed) {
  const turn = ((seed % 997) / 997) * Math.PI, c = Math.cos(turn), s = Math.sin(turn);
  const hash = (a, b) => {
    let h = Math.imul(a, 0x27d4eb2d) ^ Math.imul(b, 0x165667b1) ^ seed;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
  };
  const W = 168, D = 104;
  const field = (x, z) => {
    const u = x * c + z * s, v = z * c - x * s, row = Math.floor(v / D);
    const du = u + hash(row, 7) * W, col = Math.floor(du / W), fu = du - col * W, fv = v - row * D;
    const mu = u - fu + W / 2, mv = v - fv + D / 2;
    return { kind: hash(col, row), edge: Math.min(fu, W - fu, fv, D - fv), x: mu * c - mv * s, z: mu * s + mv * c };
  };
  /** Points every `gap` m along the boundaries that carry a hedge, within r of (cx, cz). */
  const hedges = (cx, cz, r, gap, share, visit) => {
    const u0 = cx * c + cz * s, v0 = cz * c - cx * s;
    for (let row = Math.floor((v0 - r) / D); row <= (v0 + r) / D; row++) {
      const slide = hash(row, 7) * W;
      for (let col = Math.floor((u0 - r + slide) / W); col <= (u0 + r + slide) / W; col++) {
        if (hash(col, row * 3 + 1) < share) for (let k = 0; k < W; k += gap) visit((col * W + k - slide) * c - row * D * s, (col * W + k - slide) * s + row * D * c);
        if (hash(col, row * 3 + 2) < share) for (let k = 0; k < D; k += gap) visit((col * W - slide) * c - (row * D + k) * s, (col * W - slide) * s + (row * D + k) * c);
      }
    }
  };
  return { field, hedges, dir: new THREE.Vector2(c, s) };
}

/**
 * Two textures over all the land: one of service roads, by distance from their edges, and one of what grows.
 * r: 0 where the valley floor ends and the land beyond takes over, along the edges of fields. Meadow countries: g mown and
 * light (over a half) or rough and dark (under), b shade and litter under trees, a flowers. Desert: g sand
 * of a dry wash, b sage and dark crust, a bare pale slickrock.
 */
function landMap(track, layout, fields, biome, worn = []) {
  const SIZE = 512, WAYS = 1536, { cx, cz, maxR, land, paths, yards, formations } = layout, rim = maxR + layout.gisRInOffset;
  const half = maxR + layout.gisRInOffset + 130, cell = (2 * half) / SIZE, x0 = cx - half, z0 = cz - half;
  const data = new Uint8Array(SIZE * SIZE * 4);
  const gap = new Float32Array(SIZE * SIZE).fill(1e4), bare = new Float32Array(SIZE * SIZE), way = new Uint8Array(WAYS * WAYS);
  const stamp = (x, z, reach, put, size = SIZE) => {
    const c = (2 * half) / size;
    const a0 = Math.max(0, Math.ceil((x - reach - x0) / c - 0.5)), a1 = Math.min(size - 1, Math.floor((x + reach - x0) / c - 0.5));
    const b0 = Math.max(0, Math.ceil((z - reach - z0) / c - 0.5)), b1 = Math.min(size - 1, Math.floor((z + reach - z0) / c - 0.5));
    for (let b = b0; b <= b1; b++) {
      const dz = z0 + (b + 0.5) * c - z;
      for (let a = a0; a <= a1; a++) {
        const dx = x0 + (a + 0.5) * c - x, d2 = dx * dx + dz * dz;
        if (d2 < reach * reach) put(b * size + a, d2);
      }
    }
  };
  for (let i = 0; i < track.S; i += 4) {
    const c = track.center[i];
    stamp(c[0], c[2], 112, (k, d2) => { if (d2 < gap[k]) gap[k] = d2; });
  }
  for (let k = 0; k < gap.length; k++) gap[k] = Math.sqrt(gap[k]);
  const { noise } = land, dry = biome === "moab";
  // Wheels round off every bend
  const eased = (line) => {
    const out = [line[0]];
    for (let j = 1; j + 1 < line.length; j++) {
      const [ax, az] = line[j - 1], [x, z, w] = line[j], [bx, bz] = line[j + 1], la = Math.hypot(ax - x, az - z), lb = Math.hypot(bx - x, bz - z);
      const a = Math.min(7, la * 0.45) / Math.max(la, 0.1), b = Math.min(7, lb * 0.45) / Math.max(lb, 0.1);
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const p = a * (1 - t) * (1 - t), q = b * t * t;
        out.push([x + (ax - x) * p + (bx - x) * q, z + (az - z) * p + (bz - z) * q, w]);
      }
    }
    out.push(line[line.length - 1]);
    return out;
  };
  for (const line of paths.map(eased)) {
    for (let j = 1; j < line.length; j++) {
      const [ax, az, w] = line[j - 1], [bx, bz] = line[j], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.7));
      for (let u = 0; u <= n; u++) {
        const x = ax + ((bx - ax) * u) / n, z = az + ((bz - az) * u) / n;
        // The way in from outside peters out among the hills
        const lost = 0.55 * step01(rim - 30, rim + 40, Math.hypot(x - cx, z - cz));
        stamp(x, z, 4.6, (k, d2) => { way[k] = Math.max(way[k], 255 * (0.5 - lost + (w - Math.sqrt(d2)) / 6)); }, WAYS);
      }
    }
  }
  // Turning places are worn into the ground, no two alike and never a circle
  for (const [x, z, r] of yards) {
    stamp(x, z, r + 2.6, (k, d2) => {
      const px = x0 + ((k % WAYS) + 0.5) * ((2 * half) / WAYS), pz = z0 + (Math.floor(k / WAYS) + 0.5) * ((2 * half) / WAYS);
      const edge = r * (0.42 + 0.62 * step01(0.2, 0.75, noise(px, pz, 6.5)));
      way[k] = Math.max(way[k], 255 * Math.min(0.57, 0.5 + (edge - Math.sqrt(d2)) / 12));
    }, WAYS);
  }
  // Nothing grows under a stand or where people work all weekend
  for (const { x, z, r: axis, w, d } of worn) {
    stamp(x, z, Math.hypot(w, d) + 2, (k, d2) => {
      const px = x0 + ((k % WAYS) + 0.5) * ((2 * half) / WAYS) - x, pz = z0 + (Math.floor(k / WAYS) + 0.5) * ((2 * half) / WAYS) - z;
      const a = Math.abs(px * axis[0] + pz * axis[1]) - w, b = Math.abs(px * -axis[1] + pz * axis[0]) - d, over = a > 0 && b > 0 ? Math.hypot(a, b) : Math.max(a, b);
      way[k] = Math.max(way[k], 255 * Math.min(0.62, 0.5 - (over + (noise(px + x, pz + z, 4.5) - 0.5) * 2.6) / 7));
    }, WAYS);
  }
  // In a town the strip between road, walls and fences is trodden and swept: gravel, with grass left where nobody goes
  if (land.street) {
    const far = new Float32Array(WAYS * WAYS).fill(99), step = (2 * half) / WAYS;
    for (let i = 0; i < track.S; i++) {
      const c = track.center[i], w = track.width[i] * 0.5;
      stamp(c[0], c[2], w + 11, (k, d2) => { far[k] = Math.min(far[k], Math.sqrt(d2) - w); }, WAYS);
    }
    for (let k = 0; k < far.length; k++) {
      if (far[k] > 11) continue;
      const x = x0 + ((k % WAYS) + 0.5) * step, z = z0 + (Math.floor(k / WAYS) + 0.5) * step;
      const v = 0.585 + (noise(x, z, 9) - 0.5) * 0.24 + (noise(x + 31, z, 2.7) - 0.5) * 0.10 - 0.16 * step01(7.5, 11, far[k]) + 0.05 * step01(2.4, 0.6, far[k]);
      way[k] = Math.max(way[k], 255 * Math.min(0.66, v));
    }
  }
  for (const f of formations) {
    const long = f.hx + f.hz;
    for (let u = -1; u <= 1; u += Math.min(1, f.hz / f.hx)) {
      const x = f.x + Math.cos(f.yaw) * u * (f.hx - f.hz * 0.5), z = f.z - Math.sin(f.yaw) * u * (f.hx - f.hz * 0.5), reach = Math.min(f.hx, f.hz) + 6 + long * 0.22;
      stamp(x, z, reach, (k, d2) => { bare[k] = Math.max(bare[k], 1 - step01(0.55, 1, Math.sqrt(d2) / reach)); });
    }
  }
  if (dry) for (let k = 0; k < bare.length; k++) if (bare[k] > 0) bare[k] *= step01(0.18, 0.62, noise(x0 + (k % SIZE) * cell, z0 + Math.floor(k / SIZE) * cell, 23));
  const above = new Float32Array(SIZE);
  for (let b = 0; b < SIZE; b++) {
    const z = z0 + (b + 0.5) * cell;
    let left = 0;
    for (let a = 0; a < SIZE; a++) {
      const k = b * SIZE + a, x = x0 + (a + 0.5) * cell, d = gap[k];
      const verge = step01(17, 42, d), fade = 1 - step01(half - 60, half - 8, Math.max(Math.abs(x - cx), Math.abs(z - cz)));
      const open = d < 100 ? land.openShare(x, z) : 1;
      let g, u, f, floor = 1;
      if (dry) {
        // washes follow a height line; where that line closes round a hillock there is no wash
        const v = noise(x, z, 330) * 0.62 + noise(x + 70, z, 120) * 0.38 - 0.5;
        const fall = Math.hypot(v - left, v - above[a]) / cell;
        left = above[a] = v;
        g = (1 - step01(0.008, 0.024, Math.abs(v))) * step01(0.05, 0.3, noise(x, z - 300, 200) + 0.1) * step01(0.0009, 0.0022, fall)
          * step01(0.36, 0.50, noise(x + 900, z - 50, 70));
        u = step01(0.42, 0.68, noise(x + 260, z - 90, 95) * 0.6 + noise(x, z, 31) * 0.4) * (0.4 + 0.6 * open);
        f = Math.max(bare[k], step01(0.60, 0.70, noise(x - 800, z, 170) * 0.7 + noise(x, z + 90, 37) * 0.3));
        g *= verge * (1 - bare[k]);
        u *= verge * (1 - f) * (1 - g);
        f *= verge;
      } else {
        const wood = land.woodShare(x, z) * open, plot = fields.field(x, z), kind = land.street ? 0.50 : plot.kind;
        const sow = land.street ? 0.85 - 1.5 * step01(0.47, 0.60, noise(x, z + 60, 105)) : kind < 0.30 ? 0.85 : kind < 0.46 ? 0.42 : kind < 0.66 ? 0.08 : kind < 0.84 ? -0.34 : -0.72;
        const ridge = plot.edge < 3 && !land.street ? 0.5 : 0; // unmown strips between the fields
        const ruffle = (noise(x, z, 58) - 0.5) * 0.5 + (noise(x + 40, z, 19) - 0.5) * 0.3;
        g = 0.5 + 0.5 * ((sow * (1 - ridge) - ridge * 0.6) * (1 - wood) + ruffle) * verge;
        u = wood * step01(12, 24, d);
        f = step01(0.52, 0.74, noise(x + 9, z + 400, 52) * 0.7 + noise(x, z, 17) * 0.3) * (1 - wood) * verge * (kind < 0.30 ? 0.1 : kind < 0.66 ? 0.6 : 1);
        g = 0.5 + (g - 0.5) * fade;
        // Whole fields belong to one side or the other, so the two never meet in a ring
        const r = Math.hypot(x - cx, z - cz) - maxR;
        floor = r < 206 ? 1 : r > 272 ? 0 : land.street ? noise(x, z, 60) > (r - 206) / 66 ? 1 : 0 : Math.hypot(plot.x - cx, plot.z - cz) - maxR < 226 ? 1 : 0;
      }
      data[k * 4] = 255 * floor;
      data[k * 4 + 1] = Math.round(255 * Math.min(1, Math.max(0, dry ? g * fade : g)));
      data[k * 4 + 2] = Math.round(255 * Math.min(1, Math.max(0, u * fade)));
      data[k * 4 + 3] = Math.round(255 * Math.min(1, Math.max(0, f * fade)));
    }
  }
  const upload = (pixels, size, format) => {
    const t = new THREE.DataTexture(pixels, size, size, format);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  };
  return {
    tex: upload(data, SIZE, THREE.RGBAFormat), ways: upload(way, WAYS, THREE.RedFormat), box: new THREE.Vector3(x0, z0, 2 * half), dir: fields.dir, biome,
    /** m to the middle of the road, 100 or more when far */
    gap: (x, z) => {
      const a = Math.floor((x - x0) / cell), b = Math.floor((z - z0) / cell);
      return a < 0 || b < 0 || a >= SIZE || b >= SIZE ? 1e2 : Math.min(1e2, gap[b * SIZE + a]);
    },
  };
}

/** Lays the map over a turf material. Both the circuit's own land and the valley floor get the same one. */
function paintLand(mat, map) {
  if (!mat || mat.userData.landMap) return;
  mat.userData.landMap = map;
  const compile = mat.onBeforeCompile, key = mat.customProgramCacheKey;
  mat.customProgramCacheKey = function () { return `${key?.call(this) ?? ""}_land3`; };
  mat.onBeforeCompile = function (shader, renderer) {
    compile?.call(this, shader, renderer);
    shader.uniforms.uLandMap = { value: map.tex };
    shader.uniforms.uLandWays = { value: map.ways };
    shader.uniforms.uLandBox = { value: map.box };
    shader.uniforms.uLandDir = { value: map.dir };
    const after = "* microGrain * wetDark;";
    shader.fragmentShader = shader.fragmentShader
      .replace("uniform vec3 uTurfLush;", "uniform vec3 uTurfLush;\nuniform sampler2D uLandMap;\nuniform sampler2D uLandWays;\nuniform vec3 uLandBox;\nuniform vec2 uLandDir;")
      .replace(after, `${after}
      {
        vec2 landUv = (vTurfWorld.xz - uLandBox.xy) / uLandBox.z;
        vec4 landM = texture2D(uLandMap, landUv);
        float landFar = smoothstep(0.03, 0.22, fwidth(vTurfWorld.x) + fwidth(vTurfWorld.z)); // small patterns end where they would repeat
        float landRough = (fieldMacro.r - 0.5) * 0.5 + (fieldDetail.g - 0.5) * 0.5;
        float landLum = 0.62 + 0.76 * fieldDetail.g;
        ${map.biome === "moab" ? `
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.150, 0.098, 0.062) * landLum, 0.62 * smoothstep(0.20, 0.85, landM.b + landRough));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.372, 0.166, 0.084) * landLum, 0.66 * smoothstep(0.25, 0.95, landM.a + landRough * 0.9));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.400, 0.196, 0.104) * landLum, 0.72 * smoothstep(0.25, 0.80, landM.g + landRough * 0.5));
        // Dry ground is pale: what is red here is only the iron in it
        diffuseColor.rgb = mix(diffuseColor.rgb, dot(diffuseColor.rgb, vec3(0.30, 0.55, 0.15)) * vec3(1.56, 1.10, 0.76), 0.66);
        vec3 landWay = vec3(0.375, 0.258, 0.176);
        ` : `
        float landTone = landM.g * 2.0 - 1.0;
        float landMown = max(landTone, 0.0), landWild = max(-landTone, 0.0);
        float landRow = dot(vTurfWorld.xz, uLandDir) * 0.84;
        float landStripe = sin(landRow) * (1.0 - smoothstep(0.35, 1.4, fwidth(landRow)));
        diffuseColor.rgb *= mix(vec3(1.0), vec3(1.95, 1.62, 1.16), landMown) * (1.0 + 0.10 * landStripe * landMown);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(1.62, 1.12, 0.66) * (0.66 + 0.62 * fieldMacro.g), landWild);
        float landBloom = smoothstep(0.60, 0.80, fieldFine.g * 0.55 + fieldBlade.r * 0.45 + 0.05) * landM.a;
        // Close by they are single heads in the grass, further off a tint over the field
        float landNear = 1.0 - smoothstep(0.004, 0.022, fwidth(vTurfWorld.x) + fwidth(vTurfWorld.z));
        vec2 landHead = fract(vTurfWorld.xz * 5.3 + fieldDetail.rb * 1.7) - 0.5;
        float landDot = 1.0 - smoothstep(0.10, 0.24, length(landHead) + 0.30 * step(0.42, fract(sin(dot(floor(vTurfWorld.xz * 5.3 + fieldDetail.rb * 1.7), vec2(12.99, 78.23))) * 437.5)));
        landBloom = mix(mix(landBloom * 0.62, landBloom * (0.18 + 1.5 * landDot), landNear), 0.16 * landM.a, landFar);
        vec3 landPetal = mix(vec3(0.62, 0.58, 0.44), vec3(0.62, 0.46, 0.07), smoothstep(0.4, 0.6, fieldMacro.b));
        diffuseColor.rgb = mix(diffuseColor.rgb, landPetal, landBloom * 0.25);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.040, 0.046, 0.022) * landLum, 0.78 * smoothstep(0.15, 0.85, landM.b + landRough * 0.5));
        vec3 landWay = vec3(0.205, 0.184, 0.148);
        `}
        float landLane = texture2D(uLandWays, landUv).r;
        float landRoad = smoothstep(0.44, 0.60, landLane + (fieldFine.r - 0.5) * 0.10 * (1.0 - landFar) + (fieldDetail.r - 0.5) * 0.12 + (fieldMacro.g - 0.5) * 0.10);
        // The strip between the wheels keeps some of what grows there
        landRoad *= 0.90 - 0.42 * smoothstep(0.76, 0.85, landLane) * smoothstep(0.30, 0.62, fieldMacro.b + (fieldDetail.g - 0.5) * 0.6);
        diffuseColor.rgb = mix(diffuseColor.rgb, landWay * (0.62 + 0.52 * fieldFine.g + 0.22 * fieldMacro.g) * (1.0 - 0.30 * clamp(uTurfWetness, 0.0, 1.0)), landRoad);
      }`);
  };
  mat.needsUpdate = true;
}

// Shapes of sandstone, bottom to top: [inset as a share of the half width, height as a share of the whole].
// The first ring is under the ground.
const ROCK_SHAPES = {
  cliff: [[0, -1], [0.01, 0.06], [0.05, 0.34], [0.055, 0.35], [0.075, 0.58], [0.15, 0.60], [0.17, 0.83], [0.20, 0.845], [0.215, 0.96], [0.32, 1.0], [0.92, 1.01]],
  finger: [[-0.05, -1], [0.02, 0.07], [0.05, 0.30], [0.085, 0.32], [0.10, 0.60], [0.17, 0.80], [0.33, 0.93], [0.62, 0.99], [0.94, 1.0]],
  talus: [[-0.04, -1], [0.0, 0.02], [0.13, 0.16], [0.28, 0.36], [0.44, 0.62], [0.60, 0.90], [0.94, 1.0]],
  bench: [[-0.03, -1], [0.01, 0.10], [0.03, 0.44], [0.10, 0.47], [0.12, 0.88], [0.20, 0.99], [0.93, 1.0]],
  whale: [[-0.06, -1], [0.0, 0.04], [0.10, 0.24], [0.24, 0.50], [0.42, 0.74], [0.66, 0.92], [0.94, 1.0]],
};
/** Sandstone fins, buttes, benches and whalebacks, their feet following the ground; merged by neighbourhood. */
function buildRockWalls(group, formations, mat, groundAt, noise) {
  const HUES = [0xd0734c, 0xc4653f, 0xd98258, 0xbd6040, 0xd47a50].map((c) => new THREE.Color(c));
  const PALE = new THREE.Color(0xdba077), DUST = new THREE.Color(0xa9583a), hue = new THREE.Color();
  const cells = new Map();
  for (const f of formations) {
    const id = `${Math.floor(f.x / 360)},${Math.floor(f.z / 360)}`;
    if (!cells.has(id)) cells.set(id, { pos: [], col: [], uv: [], ix: [] });
    const { pos, col, uv, ix } = cells.get(id);
    const cy = Math.cos(f.yaw), sy = Math.sin(f.yaw), floor = f.lo + (f.hi - f.lo) * 0.5;
    const own = HUES[f.seed % HUES.length];
    for (const body of f.bodies) {
      const { shape, u: ou, w: ow, hx, from, to, slip, jolt } = body, { ring, R, sx, sz, around, least } = rockRing(f, body, noise), N = ring.length;
      const rows = ROCK_SHAPES[shape], base = floor + from * f.h;
      // On a slope a low body would drown in the hill and leave its collider standing alone
      const crest = from > 0 ? -1e9 : Math.max(...ring.map((o) => {
        const lx = ou + o.x + o.nx * R, lz = ow + o.z + o.nz * R;
        return groundAt(f.x + cy * lx + sy * lz, f.z - sy * lx + cy * lz);
      }));
      const high = Math.max((to - from) * f.h, shape === "whale" || shape === "talus" ? 0 : crest + 1.6 - base);
      const levels = rows.map(([inset, up], l) => ring.map((o) => {
        const wall = up > 0.03 && up < 0.97 ? 1 : 0.35, bed = noise(o.x * 1.4 + l * 37 + slip, o.z * 1.4, 7) - 0.5;
        const push = o.push + o.crack * (1 - wall) * Math.min(1.5, least * 0.24) + bed * (shape === "bench" ? Math.min(2.6, least * 0.26) : Math.min(0.9, least * 0.12));
        const keep = Math.max(0.05, 1 - inset), lat = keep * R + push * Math.max(0.15, keep);
        // Long bodies draw in at the ends no faster than at the sides
        const end = sx > 0 ? Math.max(0.05, 1 - (inset * R) / hx * (inset > 0.6 ? 2 : 1)) : 1, side = sz > 0 ? keep : 1;
        const lx = ou + o.x * end + o.nx * lat, lz = ow + o.z * side + o.nz * lat;
        const x = f.x + cy * lx + sy * lz, z = f.z - sy * lx + cy * lz;
        const lift = up <= 0.02 ? 0 : up;
        const wave = up > 0.05 ? (noise(x + jolt * 400, z, 9) - 0.5) * (up > 0.9 ? 0.07 : 0.05) * high - (up > 0.8 ? o.crack * Math.min(1.1, 0.03 * high) : 0) : 0;
        const land = up < 0.7 ? groundAt(x, z) : 0;
        if (up < 0) return [x, land - 1.4, z];
        // Rounded bodies lie on the slope they stand on; walls keep their beds level
        const lying = shape === "whale" || shape === "talus" ? (land - base) * (1 - step01(0.05, 0.7, up)) : 0;
        return [x, Math.max(base + lying + lift * high + wave, up < 0.12 && land < base + high ? land + lift * high * 0.6 : -1e9), z];
      }));
      const tone = (up, crack) => {
        if (shape === "talus") hue.copy(DUST).multiplyScalar(0.92 + 0.16 * up);
        else if (shape === "whale") hue.copy(own).lerp(PALE, 0.45 + 0.35 * up);
        else hue.copy(own).lerp(PALE, step01(0.80, 1.0, up) * 0.55).lerp(DUST, (1 - step01(0.0, 0.32, up)) * 0.6);
        return hue.multiplyScalar((0.80 + 0.26 * step01(-0.05, 0.5, up)) * (1 - 0.42 * crack));
      };
      const put = (p, u, v, c) => { pos.push(p[0], p[1], p[2]); uv.push(u, v); col.push(c.r, c.g, c.b); };
      // The texture runs along the profile, not up the height, or it would smear over the flat steps
      const run = [levels[0].map((p) => p[1])];
      for (let l = 1; l < levels.length; l++) run.push(levels[l].map((p, j) => { const q = levels[l - 1][j]; return run[l - 1][j] + Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); }));
      for (let l = 0; l + 1 < levels.length; l++) {
        const first = pos.length / 3;
        for (let j = 0; j <= N; j++) {
          const o = ring[j % N];
          for (const e of [l, l + 1]) { const p = levels[e][j % N]; put(p, (j / N) * around * 0.075, run[e][j % N] * 0.075, tone(Math.max(0, rows[e][1]), rows[e][1] > 0.97 ? 0 : o.crack)); }
          if (j < N) { const v = first + j * 2; ix.push(v, v + 1, v + 2, v + 2, v + 1, v + 3); }
        }
      }
      const lid = pos.length / 3, last = levels[levels.length - 1], mid = [0, 0, 0];
      for (const p of last) for (let k = 0; k < 3; k++) mid[k] += p[k] / N;
      // Broad tops get rings of their own: a fan from the middle to a rough rim would be pleated like a shell
      const broad = last.some((p) => Math.hypot(p[0] - mid[0], p[2] - mid[2]) > 5), caps = broad ? [0.3, 0.62, 0.86, 1] : [1];
      put(mid, mid[0] * 0.075, mid[2] * 0.075, tone(1, 0));
      for (const t of caps) for (const p of last) {
        const x = mid[0] + (p[0] - mid[0]) * t, z = mid[2] + (p[2] - mid[2]) * t;
        const y = mid[1] + (p[1] - mid[1]) * t * t * t + (t < 1 ? (noise(x + jolt * 400, z, 11) - 0.5) * Math.min(1.3, (shape === "bench" ? 0.3 : 0.12) * high) : 0);
        put([x, y, z], x * 0.075, z * 0.075, tone(1, 0));
      }
      for (let j = 0; j < N; j++) ix.push(lid, lid + 1 + ((j + 1) % N), lid + 1 + j);
      for (let c = 0; c + 1 < caps.length; c++) for (let j = 0; j < N; j++) {
        const a = lid + 1 + c * N + j, b = lid + 1 + c * N + ((j + 1) % N);
        ix.push(a, b, a + N, b, b + N, a + N);
      }
    }
  }
  for (const { pos, col, uv, ix } of cells.values()) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(ix);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = "Sandstone walls";
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
}

/** Flat-shaded, vertex-coloured solids in a frame of their own: enough for barns, fences and footings far from the road. */
function solidBuilder() {
  const pos = [], nor = [], col = [], c = new THREE.Color();
  let ox = 0, oy = 0, oz = 0, cy = 1, sy = 0;
  const face = (pts, hex, shade = 1) => {
    const w = pts.map(([x, y, z]) => [ox + cy * x + sy * z, oy + y, oz - sy * x + cy * z]);
    const [a, b, d] = [w[0], w[1], w[2]], u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    let nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0];
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    c.set(hex).multiplyScalar(shade);
    for (let k = 1; k + 1 < w.length; k++) for (const p of [w[0], w[k], w[k + 1]]) { pos.push(p[0], p[1], p[2]); nor.push(nx, ny, nz); col.push(c.r, c.g, c.b); }
    return S;
  };
  const S = {
    at(x, y, z, yaw = 0) { ox = x; oy = y; oz = z; cy = Math.cos(yaw); sy = Math.sin(yaw); return S; },
    face,
    /** Box standing on y0; x, z its middle */
    box(x, y0, z, w, h, d, hex, lid = true) {
      const a = x - w / 2, b = x + w / 2, e = z - d / 2, f = z + d / 2, t = y0 + h;
      face([[a, y0, f], [b, y0, f], [b, t, f], [a, t, f]], hex);
      face([[b, y0, e], [a, y0, e], [a, t, e], [b, t, e]], hex);
      face([[b, y0, f], [b, y0, e], [b, t, e], [b, t, f]], hex);
      face([[a, y0, e], [a, y0, f], [a, t, f], [a, t, e]], hex);
      if (lid) face([[a, t, f], [b, t, f], [b, t, e], [a, t, e]], hex);
      return S;
    },
    /** Pitched roof along z over a w x d plan, eaves at y0, with overhang o; gables filled in wall colour */
    roof(x, y0, z, w, d, rise, o, hex, wall) {
      const a = x - w / 2, b = x + w / 2, e = z - d / 2, f = z + d / 2, top = y0 + rise, drop = (rise * o) / (w / 2), th = 0.22;
      face([[a, y0, f], [b, y0, f], [x, top, f]], wall);
      face([[b, y0, e], [a, y0, e], [x, top, e]], wall);
      const E = e - o, F = f + o, A = a - o, B = b + o, y1 = y0 - drop;
      face([[B, y1 + th, F], [B, y1 + th, E], [x, top + th, E], [x, top + th, F]], hex);
      face([[A, y1 + th, E], [A, y1 + th, F], [x, top + th, F], [x, top + th, E]], hex);
      face([[B, y1, E], [B, y1, F], [x, top, F], [x, top, E]], hex, 0.5);
      face([[A, y1, F], [A, y1, E], [x, top, E], [x, top, F]], hex, 0.5);
      for (const [zz, n] of [[F, 1], [E, -1]]) for (const q of [A, B]) {
        const side = [[q, y1, zz], [x, top, zz], [x, top + th, zz], [q, y1 + th, zz]];
        face((q === A) === (n > 0) ? side : side.reverse(), hex, 0.8);
      }
      face([[A, y1, E], [A, y1, F], [A, y1 + th, F], [A, y1 + th, E]], hex, 0.8);
      face([[B, y1, F], [B, y1, E], [B, y1 + th, E], [B, y1 + th, F]], hex, 0.8);
      return S;
    },
    /** Upright round body, or lying along x when `lying` */
    drum(x, y0, z, r, h, hex, n = 10, lying = false, lid = hex) {
      const ring = (t) => Array.from({ length: n }, (_, k) => {
        const a = (k / n) * Math.PI * 2, p = Math.cos(a) * r, q = Math.sin(a) * r;
        return lying ? [x + (t - 0.5) * h, y0 + r + q, z + p] : [x + p, y0 + t * h, z - q];
      });
      const lo = ring(0), hi = ring(1);
      for (let k = 0; k < n; k++) face([lo[k], lo[(k + 1) % n], hi[(k + 1) % n], hi[k]], hex);
      face(hi, lid);
      if (lying) face(lo.slice().reverse(), lid);
      return S;
    },
    count: () => pos.length / 9,
    mesh(mat, name) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, mat);
      m.name = name;
      m.castShadow = m.receiveShadow = true;
      return m;
    },
  };
  return S;
}

/** A farm in the manner of the country: chalet and barn, slate-roofed yard, or a windpump with its tank. */
function buildFarm(S, f, biome, groundAt) {
  const y = f.hi - 0.05, deep = f.hi - f.lo + 1;
  S.at(f.x, y, f.z, f.yaw);
  const windows = (x, y0, z, w, count, hex, side) => {
    for (let k = 0; k < count; k++) {
      const wx = x + ((k + 0.5) / count - 0.5) * w;
      S.box(wx, y0 - 0.08, z + side * 0.03, 1.02, 1.3, 0.1, 0xe4dfd2).box(wx, y0, z + side * 0.07, 0.8, 1.1, 0.1, hex);
    }
  };
  if (biome === "moab") {
    const post = 0x6d6a64;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      for (let k = 0; k < 6; k++) { const t = 1.35 - k * 0.19; S.box(a * t, -deep + (k ? deep + k * 1.5 : 0), b * t, 0.14, k ? 1.5 : deep + 1.5, 0.14, post); }
    }
    for (let k = 1; k < 6; k++) { const t = 2.7 - k * 0.38; for (const s of [-1, 1]) S.box(0, k * 1.5, s * t * 0.5, t, 0.08, 0.08, post).box(s * t * 0.5, k * 1.5, 0, 0.08, 0.08, t, post); }
    S.box(0, 9.0, 0.2, 0.35, 0.4, 1.4, 0x55524d);
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2, b = a + 0.34, p = (q, r) => [Math.cos(q) * r, 9.2 + Math.sin(q) * r, 0.95];
      const blade = [p(a, 0.35), p(b, 0.35), p(b, 1.75), p(a, 1.75)];
      S.face(blade, 0x9a9b98).face(blade.slice().reverse(), 0x8a8b88);
    }
    S.box(0, 9.0, -1.3, 0.06, 0.9, 1.5, 0x8c4a34);
    S.drum(5.4, -deep, 1.0, 2.3, deep + 1.3, 0x7d7a74, 14, false, 0x29424a);
    S.box(-8.5, -deep, -2, 4.6, deep + 2.5, 6.2, 0x7c5a41).roof(-8.5, 2.5, -2, 4.6, 6.2, 1.2, 0.35, 0x86786a, 0x7c5a41);
  } else if (biome === "eifel") {
    S.box(-6.5, -deep, 2, 8.4, deep + 5.0, 11, 0xd8d2c4).roof(-6.5, 5.0, 2, 8.4, 11, 3.9, 0.55, 0x3b3e45, 0xd8d2c4);
    for (const lv of [0.9, 3.4]) { windows(-6.5, lv, 7.5, 7, 3, 0x27303a, 1); windows(-6.5, lv, -3.5, 7, 2, 0x27303a, -1); }
    for (const lv of [2.85]) S.box(-6.5, lv, 2, 8.52, 0.22, 11.12, 0x55433a);
    S.box(-4.2, 5.8, 4, 0.8, 3.6, 0.8, 0x7e4a3c);
    S.box(7, -deep, -1, 9.6, deep + 4.6, 17, 0x7b4636).roof(7, 4.6, -1, 9.6, 17, 3.6, 0.6, 0x55483f, 0x6b3f33);
    S.box(7, 0, 7.55, 3.6, 3.7, 0.16, 0x37433a).box(2.15, 0, -2, 0.16, 3.2, 3.4, 0x37433a);
    S.drum(-1.6, -deep, -7.6, 2.0, deep + 8.6, 0x8f9797, 12, false, 0xa9b0b0);
  } else {
    S.box(-6.8, -deep, 1, 8.6, deep + 2.5, 10.4, 0xb9b1a2).box(-6.8, 2.5, 1, 9.0, 2.7, 10.8, 0x6d4a30).roof(-6.8, 5.2, 1, 9.0, 10.8, 2.7, 1.3, 0x4d443d, 0x6d4a30);
    windows(-6.8, 0.8, 6.2, 7, 3, 0x2a3138, 1);
    windows(-6.8, 3.3, 6.4, 7.4, 3, 0x2a3138, 1);
    S.box(-6.8, 2.75, 7.0, 9.0, 0.16, 1.2, 0x5c3f2a).box(-6.8, 3.75, 7.55, 9.0, 0.1, 0.1, 0x5c3f2a).box(-6.8, 3.0, 7.55, 9.0, 0.55, 0.06, 0x7a5638);
    S.box(-6.8, 3.3, 7.62, 7.6, 0.3, 0.26, 0xb03a34);
    S.box(-8.6, 6.4, -0.5, 0.9, 2.4, 0.9, 0xb9b1a2);
    S.box(7, -deep, -1.5, 8.4, deep + 1.3, 13.6, 0x9c9588).box(7, 1.3, -1.5, 8.2, 3.2, 13.4, 0x5a4230).roof(7, 4.5, -1.5, 8.2, 13.4, 2.9, 0.9, 0x5a5148, 0x5a4230);
    S.box(7, 0, 5.4, 3.2, 3.2, 0.2, 0x3d2c20);
    S.box(-1, 0, -4.4, 1.1, 1.25, 4.4, 0x8a6a48);
  }
  // Yard fence
  const X = 14.4, Z = 11.4;
  for (const [ax, az, bx, bz] of [[-X, -Z, X, -Z], [X, -Z, X, Z], [-X, Z, -X, -Z], [4, Z, X, Z]]) fenceLine(S, f, ax, az, bx, bz, groundAt);
}

/** Posts and two rails from a to b in the frame of o ({ x, z, yaw }), stepping with the ground. */
function fenceLine(S, o, ax, az, bx, bz, groundAt) {
  const len = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.round(len / 3.2)), c = Math.cos(o.yaw), s = Math.sin(o.yaw);
  const at = (t) => { const x = ax + (bx - ax) * t, z = az + (bz - az) * t; return [o.x + c * x + s * z, o.z - s * x + c * z]; };
  for (let k = 0; k <= n; k++) {
    const [x, z] = at(k / n), y = groundAt(x, z);
    S.at(x, y, z, o.yaw).box(0, -0.3, 0, 0.13, 1.45, 0.13, 0x6f6252);
    if (k === n) break;
    const [x2, z2] = at((k + 1) / n), y2 = groundAt(x2, z2), run = Math.hypot(x2 - x, z2 - z), yaw = Math.atan2(-(z2 - z), x2 - x);
    S.at(x, y, z, yaw);
    for (const h of [0.5, 0.95]) {
      const d = y2 - y, w = 0.035;
      S.face([[0, h, w], [run, h + d, w], [run, h + d + 0.13, w], [0, h + 0.13, w]], 0x7d6f5d);
      S.face([[run, h + d, -w], [0, h, -w], [0, h + 0.13, -w], [run, h + d + 0.13, -w]], 0x7d6f5d);
      S.face([[0, h + 0.13, w], [run, h + d + 0.13, w], [run, h + d + 0.13, -w], [0, h + 0.13, -w]], 0x8b7d69);
    }
  }
}

// ---------------------------------------------------------------------------
// Main Ambience Builder
// ---------------------------------------------------------------------------

/** @returns THREE.Group (userData.glowMaterials, userData.setStartLights, userData.updateAmbience). */
export function buildAmbience(track, hash = null, heroAssets = null) {
  const build = buildScenery(track, hash, heroAssets);
  let next;
  do next = build.next(); while (!next.done);
  return next.value;
}

/** The spectators before there is a circuit. The driver works for seconds at their two programs, so the page asks for
 * those first of all and hands the result to buildScenery(). */
export function beginCrowd() {
  const windUniform = { value: 0 }, carPosUniform = { value: new THREE.Vector3(0, 0, 0) };
  const cheerUniform = { value: 0 }, flagPhaseUniform = { value: 0.0 }, flagModeUniform = { value: 0.0 };
  const system = createCrowdSystem({ THREE, applyWorldAtmosphere, windUniform, carPosUniform, cheerUniform, flagPhaseUniform, flagModeUniform });
  return { system, windUniform, carPosUniform, cheerUniform, flagPhaseUniform, flagModeUniform };
}

/** The browser can paint progress and handle input between large construction
 * steps. Keep all draws from the circuit seed in the synchronous builder's order. */
export function* buildScenery(track, hash = null, heroAssets = null, { prepare, plannedLayout, models, crowd = beginCrowd() } = {}) {
  const group = new THREE.Group();
  const glowMaterials = [];
  group.userData.glowMaterials = glowMaterials;
  const { system: crowdSystem, windUniform, carPosUniform, flagModeUniform, cheerUniform: crowdCheerUniform, flagPhaseUniform: crowdFlagPhaseUniform } = crowd;
  const marshalPhaseUniform = { value: 0.0 };
  const crowdReaction = crowdSystem.uniforms.react;
  group.add(crowdSystem.group);
  const crowdStands = [];
  const photoSites = [];
  let explicitFlagMode = null;
  const grandstands = [];
  const fenceRipple = {
    pos: { value: new THREE.Vector3(0, -9999, 0) },
    state: { value: new THREE.Vector4(0, 0, 16, 0) },
  };
  // Stretched wire and torn fabric: at = centre and size, dir = (along the fence x, z, pattern, -)
  const fenceTear = {
    at: { value: [0, 1, 2].map(() => new THREE.Vector4(0, -9999, 0, 0)) },
    dir: { value: [0, 1, 2].map(() => new THREE.Vector4(1, 0, 0, 0)) },
  };
  fenceRipple.tear = fenceTear;
  let fenceRippleAmp = 0;
  let fenceRippleAge = 0;
  let fenceRippleLastTime = -1;
  const n = track.S;
  const props = track.props && track.props.length ? track.props : null;

  yield 0.08;
  const layout = plannedLayout ?? buildWorldLayout(track, hash);
  yield 0.20;
  const worldColliders = layout.worldColliders;
  // Everything that can be knocked over, pushed about or broken, by collider id. parts = [InstancedMesh, index]
  // pairs that move together, foot = where it stands. The rest position comes from the collider itself.
  const destructibleById = new Map();
  const colliderById = new Map(worldColliders.map((c) => [c.id, c]));
  const addMovable = (id, tag, { parts = [], object = null, verts = null, foot, info, ...more }) => {
    const c = colliderById.get(id);
    if (!c) return null;
    if (object) { object.updateMatrix(); object.matrixAutoUpdate = false; }
    const h = {
      id, tag, foot, ...more,
      info: { type: tag, tag, pos: [foot[0], foot[1], foot[2]], yaw: c.yaw, ...info },
      center: [c.pos[0], c.pos[1], c.pos[2]],
      restInv: new THREE.Quaternion().setFromAxisAngle(upY, -c.yaw),
      parts: parts.map(([mesh, index]) => ({
        mesh, index, gone: false, flat: false,
        rest: Float32Array.from(mesh.instanceMatrix.array.subarray(index * 16, index * 16 + 16)),
      })),
      object, objectRest: object ? object.matrix.clone() : null,
      // corners in merged geometry: one range or several
      verts: verts ? [].concat(verts).map(({ attr, first, count }) => ({ attr, first, rest: Float32Array.from(attr.array.subarray(first, first + count)) })) : null,
      broken: false, told: false, touched: false,
    };
    destructibleById.set(id, h);
    return h;
  };
  // Trees a car can reach, found by where their trunk collider stands
  const treeById = new Map();
  const treeAt = new Map();
  for (const c of worldColliders) if (c.kind === COLLIDER_KIND.TREE_TRUNK) treeAt.set(`${c.pos[0].toFixed(2)},${c.pos[2].toFixed(2)}`, c.id);
  const solidTrees = { at: treeAt, byId: treeById };
  let flagMarshals = null;
  const armcoDeformMeshes = [];
  const armcoDeformPosts = [];
  const armcoDeformRails = [];
  const barrierSegments = [];
  const pushBarrierSeg = (ax, ay, az, bx, by, bz, halfThick, kind, deformMesh = null) => {
    const dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.12) return;
    const tx = dx / len, tz = dz / len;
    barrierSegments.push({
      ax, ay, az, bx, by, bz,
      tx, tz,
      nx: -tz, nz: tx,
      len,
      halfThick,
      kind, // 1 = 3-course perimeter Armco, 2 = single-course guardrail Armco, 3 = concrete wall
      deformMesh,
      deformEntry: null,
      visitToken: 0,
    });
  };
  let tireFasciaMesh = null;
  const tyreBelts = []; // stacks linked by one fascia, for pedestrian route planning
  const drawnFronts = []; // the same seen from above, for whoever walks there (drawn-solids.js)
  const tireWallRecords = [];
  const tiresByProp = new Map();
  const tyreChunks = [], farDrums = [];

  const {
    circuit,
    club,
    ridge,
    biome,
    baseSeed,
    forestSeed,
    minY,
    maxCY,
    cx,
    cz,
    maxR,
    groundY,
    landscapeSeeds,
    moabFoothillEnd,
    moabValleySample,
    moabValleySurfaceY,
    groundHit,
    sampleGroundHeight,
    kappa,
    guide,
    zones,
    distToTrackXZ,
  } = layout;
  const biomePal = getBiomeGrassPalette(biome);
  groundTone(layout.city && biome !== "moab" ? "street" : biome);
  const { land, formations, farms, paths } = layout;
  const fields = fieldGrid((baseSeed ^ 0x1b873593) >>> 0);
  const work = planThings(track, layout), landTint = landMap(track, layout, fields, biome, wornGround(layout, work));
  yield 0.24;
  // The circuit's own land is drawn by track.js: it gets the same map as the valley floor as soon as both are in
  // one scene, before the first program is compiled.
  group.addEventListener("added", () => {
    for (const o of group.parent?.children ?? []) if (o.userData?.grassMat) {
      paintLand(o.userData.grassMat, landTint);
      turf.measure(o.children[0].geometry);
      turf.paint(o.userData.grassMat, { apron: true });
    }
  });

  const upY = new THREE.Vector3(0, 1, 0);
  const frame = (i) => {
    const c = v3(track.center[i]);
    const u = v3(track.up[i]).normalize();
    const t = v3(track.tangent[i]).normalize();
    const side = new THREE.Vector3().crossVectors(u, t).normalize();
    return { c, u, t, side };
  };
  const insideSign = (i) => {
    const f = frame(i);
    const t2 = v3(track.tangent[(i + 1) % n]);
    return Math.sign(t2.sub(f.t).dot(f.side)) || 1;
  };

  /** Right-handed building basis: +X along straight, +Y up, +Z away from track (-Z faces track). */
  const buildingBasis = (th, sh, out) => {
    const fwdOut = sh.clone().multiplyScalar(out).normalize();
    const rightAlong = new THREE.Vector3().crossVectors(upY, fwdOut).normalize();
    const q = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(rightAlong, upY, fwdOut),
    );
    return { rightAlong, fwdOut, q };
  };

  const smoothstep01 = (edge0, edge1, x) => {
    const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const APRON_COS = Math.cos((20 * Math.PI) / 180);
  const clearOfTrack = (p, extraMargin = 7.0) => layout.clearOfTrack(p.x, p.z, extraMargin);
  const clearOfProps = (p, margin = 2.0) => layout.clearOfProps(p.x, p.z, margin);
  const clearOfBuildings = (p, margin = 0) => layout.clearOfBuildings(p.x, p.z, margin);

  // Where people stand, sit or camp (nothing is ever made to fall among them), and where else something stands
  const peopleAt = [], placedAt = [];
  {
    const scenery = new Set(["stand_panel", "floodlight", "marshal_post", "flag_pole", "windsock", "foam_board", "flex_bollard", "pit_bollard"]);
    for (const it of layout.items || []) (scenery.has(it.tag) && it.tag !== "marshal_post" ? placedAt : peopleAt).push(it.pos[0], it.pos[2]);
    for (const d of [...(layout.standDefs || []), ...(layout.banks || []), ...(layout.railCrowds || [])]) {
      const fl = Math.hypot(d.sh[0], d.sh[2]) * d.out || 1, fx = d.sh[0] / fl, fz = d.sh[2] / fl;
      const deep = d.depth ?? (d.tiers ? d.tiers * 1.06 : 2);
      const nx = Math.ceil(d.L / 3), nz = Math.ceil(deep / 3);
      for (let i = 0; i <= nx; i++) for (let k = 0; k <= nz; k++) {
        const x = (i / nx - 0.5) * d.L, z = (k / nz) * deep;
        peopleAt.push(d.base[0] + fz * x + fx * z, d.base[2] - fx * x + fz * z);
      }
    }
  }

  const trodden = new Set();
  for (const list of [peopleAt, placedAt]) for (let i = 0; i < list.length; i += 2) {
    const gx = Math.round(list[i] / 2), gz = Math.round(list[i + 1] / 2);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) trodden.add((gx + a) * 65536 + gz + b);
  }
  const tramped = (x, z) => trodden.has(Math.round(x / 2) * 65536 + Math.round(z / 2));

  const groundTex = grassTexture(track);
  const groundNorm = grassNormalMap(track);
  const turf = createGround({
    track, kappa, kerbKappa: KERB_KAPPA, biome, seed: forestSeed, textures: heroAssets?.trees ?? null, noise: groundTex,
    atmosphere: applyWorldAtmosphere, wind: windUniform, car: carPosUniform, wet: WORLD_ATMO.uWetness,
  });
  let groundGeo;
  let drawnValleyY = null; // height of the canyon floor as it is drawn
  const canyon = biome === "moab";
  {
    // Radial disc (64 rings x 112 segs). In the desert it is sculpted with undulating canyon washes,
    // dry red-rock arroyos & terraced sandstone benches blending organically into GIS mesa foothills.
    const rings = 64, segs = 112, discR = Math.max(maxR + 460, moabFoothillEnd + 220);
    const vertCount = 1 + rings * segs;
    const gPosArr = new Float32Array(vertCount * 3);
    const gUvArr = new Float32Array(vertCount * 2);
    const gColArr = new Float32Array(vertCount * 3);
    // Everything that was placed stands on the flat plane the physics knows, so the dunes keep clear of it.
    // The margin is wider than the largest triangle, or a tall neighbour would still pull the ground up.
    const spots = new Map(), SPOT = 40;
    for (const list of [peopleAt, placedAt]) for (let i = 0; i < list.length; i += 2) {
      const key = `${Math.floor(list[i] / SPOT)},${Math.floor(list[i + 1] / SPOT)}`;
      let cell = spots.get(key);
      if (!cell) spots.set(key, cell = []);
      cell.push(list[i], list[i + 1]);
    }
    const duneShare = (wx, wz) => {
      const gx = Math.floor(wx / SPOT), gz = Math.floor(wz / SPOT);
      let best = 80 * 80;
      for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) {
        const cell = spots.get(`${gx + a},${gz + b}`);
        if (cell) for (let i = 0; i < cell.length; i += 2) best = Math.min(best, (cell[i] - wx) ** 2 + (cell[i + 1] - wz) ** 2);
      }
      return smoothstep01(36, 80, Math.sqrt(best));
    };
    const setGroundVert = (idx, lx, lz) => {
      const wx = cx + lx, wz = cz + lz;
      if (!canyon) {
        gPosArr.set([lx, 0, lz], idx * 3);
        gUvArr.set([wx * 0.065, wz * 0.065], idx * 2);
        return;
      }
      const s = moabValleySample(wx, wz);
      if (s.yOff > 0.02) s.yOff *= duneShare(wx, wz);
      gPosArr[idx * 3] = lx;
      gPosArr[idx * 3 + 1] = s.yOff;
      gPosArr[idx * 3 + 2] = lz;
      gUvArr[idx * 2] = wx * 0.065;
      gUvArr[idx * 2 + 1] = wz * 0.065;
      // Continuous warm red-ochre/terracotta ground coloring across bend basins, arroyos & sandstone foothills
      const strataBand = 0.5 + 0.5 * Math.sin(s.yOff * 0.72 + Math.sin(wx * 0.012 + wz * 0.009) * 1.4);
      // Same colour as the track's own ground where the two meet, redder as the dunes rise out of it
      const own = track.ext?.terrain, past = own ? smoothstep01(own.r1 + 5, own.r1 + 110, Math.hypot(lx, lz)) : smoothstep01(48, 130, s.dTrack);
      const rise = smoothstep01(0.0, 2.2, s.yOff) * past;
      const foothillBlend = s.foothillT * s.corridorFade * rise;
      const baseWarm = smoothstep01(12, 34, s.dTrack) * rise;
      const benchT = Math.min(1, smoothstep01(0.45, 4.8, s.yOff) * past + foothillBlend * (0.42 + 0.34 * strataBand));
      const washT = (1 - s.washMask) * s.corridorFade * (1 - foothillBlend * 0.55) * rise;
      const rC = 1.0 + 0.12 * baseWarm + 0.06 * washT + 0.24 * benchT + 0.14 * foothillBlend * strataBand;
      const gC = 1.0 - 0.06 * baseWarm - 0.02 * washT - 0.16 * benchT - 0.10 * foothillBlend;
      const bC = 1.0 - 0.14 * baseWarm - 0.08 * washT - 0.30 * benchT - 0.16 * foothillBlend;
      gColArr[idx * 3] = rC;
      gColArr[idx * 3 + 1] = gC;
      gColArr[idx * 3 + 2] = bC;
    };
    setGroundVert(0, 0, 0);
    for (let ring = 1; ring <= rings; ring++) {
      const r = Math.pow(ring / rings, 1.15) * discR;
      const base = 1 + (ring - 1) * segs;
      for (let seg = 0; seg < segs; seg++) {
        const theta = (seg / segs) * Math.PI * 2;
        setGroundVert(base + seg, Math.cos(theta) * r, Math.sin(theta) * r);
      }
    }
    const gIdx = [];
    for (let seg = 0; seg < segs; seg++) {
      const sNext = (seg + 1) % segs;
      gIdx.push(0, 1 + sNext, 1 + seg);
    }
    for (let ring = 1; ring < rings; ring++) {
      const inBase = 1 + (ring - 1) * segs;
      const outBase = 1 + ring * segs;
      for (let seg = 0; seg < segs; seg++) {
        const sNext = (seg + 1) % segs;
        const i0 = inBase + seg, i1 = inBase + sNext;
        const o0 = outBase + seg, o1 = outBase + sNext;
        gIdx.push(i0, i1, o0, i1, o1, o0);
      }
    }
    drawnValleyY = (wx, wz) => {
      const lx = wx - cx, lz = wz - cz;
      const at = Math.floor(rings * Math.pow(Math.min(1, Math.hypot(lx, lz) / discR), 1 / 1.15));
      const seg = Math.floor(((Math.atan2(lz, lx) / (Math.PI * 2) + 1) % 1) * segs) % segs, sNext = (seg + 1) % segs;
      for (const ring of [at, at + 1, at - 1]) {
        if (ring < 0 || ring >= rings) continue;
        const inB = 1 + (ring - 1) * segs, outB = 1 + ring * segs;
        const quads = ring === 0 ? [[0, 1 + sNext, 1 + seg]] : [[inB + seg, inB + sNext, outB + seg], [inB + sNext, outB + sNext, outB + seg]];
        for (const [a, b, c] of quads) {
          const ax = gPosArr[a * 3], az = gPosArr[a * 3 + 2], bx = gPosArr[b * 3] - ax, bz = gPosArr[b * 3 + 2] - az, qx = gPosArr[c * 3] - ax, qz = gPosArr[c * 3 + 2] - az;
          const det = bx * qz - bz * qx, px = lx - ax, pz = lz - az;
          const u = (px * qz - pz * qx) / det, v = (bx * pz - bz * px) / det;
          if (u < -1e-5 || v < -1e-5 || u + v > 1.00001) continue;
          const ay = gPosArr[a * 3 + 1];
          return groundY - 0.02 + ay + u * (gPosArr[b * 3 + 1] - ay) + v * (gPosArr[c * 3 + 1] - ay);
        }
      }
      return groundY - 0.02;
    };
    groundGeo = new THREE.BufferGeometry();
    groundGeo.setAttribute("position", new THREE.BufferAttribute(gPosArr, 3));
    groundGeo.setAttribute("uv", new THREE.BufferAttribute(gUvArr, 2));
    if (canyon) groundGeo.setAttribute("color", new THREE.BufferAttribute(gColArr, 3));
    groundGeo.setIndex(gIdx);
    groundGeo.computeVertexNormals();
    // A dune comes out of the level floor; lit as level at its foot it leaves no line there
    if (canyon) {
      const nor = groundGeo.attributes.normal;
      for (let i = 0; i < nor.count; i++) {
        const t = smoothstep01(0.1, 2.4, gPosArr[i * 3 + 1]);
        upY.set(nor.getX(i) * t, nor.getY(i) * t + 1 - t, nor.getZ(i) * t).normalize();
        nor.setXYZ(i, upY.x, upY.y, upY.z);
      }
      upY.set(0, 1, 0);
    }
    groundGeo.computeBoundingSphere();
  }
  const groundWetUniform = { value: 0.0 };
  const groundMat = new THREE.MeshStandardMaterial({
    color: biomePal.outerHex,
    map: groundTex,
    normalMap: groundNorm,
    normalScale: new THREE.Vector2(biome === "moab" ? 0.95 : 0.50, biome === "moab" ? 0.95 : 0.50),
    vertexColors: biome === "moab",
    roughness: 0.95,
    metalness: 0.0,
    envMapIntensity: 0.40,
  });
  applyMeadowTurfShader(groundMat, {
    biome,
    trackApron: false,
    wetnessUniform: groundWetUniform,
    cloudStrength: 0.65,
    cacheKey: `ApexValleyGround2026_v2_${biome}`,
  });
  paintLand(groundMat, landTint);
  turf.paint(groundMat);
  {
    // Here the floor ends: along the edges of fields in the meadows, in sand of the same colour in the desert
    const compile = groundMat.onBeforeCompile, key = groundMat.customProgramCacheKey;
    groundMat.customProgramCacheKey = function () { return `${key.call(this)}_edge2${heroAssets?.gis?.land ? "" : "_bare"}`; };
    groundMat.onBeforeCompile = function (shader, renderer) {
      compile.call(this, shader, renderer);
      shader.uniforms.uFloorEnd = { value: new THREE.Vector3(cx, cz, maxR) };
      shader.fragmentShader = shader.fragmentShader
        .replace("uniform vec3 uTurfLush;", "uniform vec3 uTurfLush;\nuniform vec3 uFloorEnd;")
        .replace("#include <map_fragment>", `
          float floorOut = length(vTurfWorld.xz - uFloorEnd.xy) - uFloorEnd.z;
          ${canyon ? "if (floorOut > 395.0 + 60.0 * (texture2D(map, vTurfWorld.xz * 0.011).r - 0.5)) discard;"
            : "if (floorOut > 200.0 && texture2D(uLandMap, (vTurfWorld.xz - uLandBox.xy) / uLandBox.z).r < 0.5) discard;"}
          #include <map_fragment>`);
      if (heroAssets?.gis?.land) meetLand(shader, biome, "floorOut");
    };
  }
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.name = "Valley ground";
  ground.position.set(cx, groundY - 0.02, cz);
  ground.receiveShadow = true;
  ground.renderOrder = 10;
  group.add(ground);

  yield 0.27;
  // Distinct horizons make orientation possible even away from split boards.
  const ridgeProfile = biome === "eifel"
    ? { limestone:0x748052, treeLine:64, height:106, snow:500, rolling:true }
    : biome === "moab" ? { limestone:0xb46a49, treeLine:32, height:202, snow:500, mesa:true }
    : { limestone:0x5f6571, treeLine:62, height:189, snow:118 };
  const gis = heroAssets?.gis;
  let hills = null;
  if (gis?.land) {
    hills = buildHills({ gis, cx, cz, groundY, pose: landPose(hash, biome, maxR) });
    group.add(hills);
  } else {
    for (const layer of [0,1,2]) {
      group.add(mountainRange(new THREE.Vector3(cx,groundY,cz),maxR,ridgeProfile,
        landscapeSeeds[layer],layer,rockTexture()));
    }
  }

  // Skirts (v1 ONLY — v2 uses terrain aprons per TERRAIN.md)
  if (!props) {
    const skirtMat = new THREE.MeshStandardMaterial({
      color: biomePal.outerHex, roughness: 0.94, metalness: 0.0, side: THREE.DoubleSide,
    });
    for (const row of [0, 3]) {
      const pos = new Float32Array(n * 2 * 3);
      for (let i = 0; i < n; i++) {
        const base = (i * 4 + row) * 3;
        const x = track.verts[base], y = track.verts[base + 1], z = track.verts[base + 2];
        pos.set([x, y + 0.02, z], i * 6);
        pos.set([x, groundY, z], i * 6 + 3);
      }
      const idx = [];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        idx.push(2 * i, 2 * i + 1, 2 * j, 2 * j, 2 * i + 1, 2 * j + 1);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      group.add(new THREE.Mesh(g, skirtMat));
    }
  }

  // Shared architectural PBR materials (weathered poured concrete + Sobel normal + world atmosphere)
  const wireAtmo = (mat, _key, cloudStrength = 0.60, wetSurface = false) => {
    const opts = {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      wetSurface,
      cloudStrength,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    };
    const sharedKey = atmoCacheKey(opts);
    mat.customProgramCacheKey = () => sharedKey;
    mat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere?.(shader, opts);
    };
    return mat;
  };
  const archSteelMat = wireAtmo(new THREE.MeshStandardMaterial({
    color: 0x3b3f42, roughness: 0.48, metalness: 0.35, envMapIntensity: 1.0,
  }), "ApexArchSteel2026_v1");
  const archSteelLightMat = wireAtmo(new THREE.MeshStandardMaterial({
    color: 0x9a9ea0, roughness: 0.50, metalness: 0.42, envMapIntensity: 1.0,
  }), "ApexArchSteelLight2026_v1");
  const zincMat = steelMaterial();
  const archConcMaps = { map: tracksideTexture("concrete"), normalMap: tracksideTexture("concrete_n") };
  const archConcreteMat = applyArchConcreteShader(new THREE.MeshStandardMaterial({
    color: 0xf4f2ee,
    map: archConcMaps.map,
    normalMap: archConcMaps.normalMap,
    normalScale: new THREE.Vector2(0.72, 0.72),
    roughness: 0.87,
    metalness: 0.04,
    envMapIntensity: 0.48,
  }), "ApexArchConcrete2026_v1");
  const archConcreteAoMat = applyArchConcreteShader(new THREE.MeshStandardMaterial({
    color: 0xf6f4f0,
    map: archConcMaps.map,
    normalMap: archConcMaps.normalMap,
    normalScale: new THREE.Vector2(0.76, 0.76),
    vertexColors: true,
    roughness: 0.87,
    metalness: 0.04,
    envMapIntensity: 0.48,
  }), "ApexArchConcreteAo2026_v1");
  const darkRoofMat = wireAtmo(new THREE.MeshStandardMaterial({
    color: 0x55595b, roughness: 0.62, metalness: 0.15, envMapIntensity: 0.9,
  }), "ApexDarkRoof2026_v2");
  // Pale canopy lining: carries the light that bounces up from the rows and the road.
  const grandstandSoffitMat = registerGlow(glowMaterials, wireAtmo(new THREE.MeshStandardMaterial({
    color: 0xc4c5c1,
    emissive: 0xa8a69c,
    emissiveIntensity: 0.34,
    roughness: 0.75,
    metalness: 0.05,
    envMapIntensity: 0.9,
  }), "ApexGrandstandSoffit2026_v1"), 0.12, 0.34);
  const venue = track.ext?.name ? String(track.ext.name).toUpperCase() : club ? "FALCON PARK" : ridge ? "COPPER RIDGE"
    : circuit === 0x5cfd08055b56a1e8n ? "SUMMIT CREST" : "TIME TRIAL";
  const sponsorTex = sponsorBannerTexture(venue);
  const sponsorMat = wireAtmo(new THREE.MeshStandardMaterial({
    map: sponsorTex, roughness: 0.62, metalness: 0.04, side: THREE.DoubleSide,
  }), "ApexSponsor2026_v1", 0.60, true);
  {
    const weather = sponsorMat.onBeforeCompile, key = sponsorMat.customProgramCacheKey();
    sponsorMat.customProgramCacheKey = () => key + "_dents";
    sponsorMat.onBeforeCompile = (shader) => { weather(shader); boardDents(shader); };
  }

  prepare?.(group);
  yield 0.30;
  // ------------------------------------------- Modern Stadium Grandstands + Sponsor Boards
  const flagSites = layout.flagSites;
  const pitWindsockSite = layout.pitWindsockSite;
  // One set of merged meshes draws every stand, terrace, grass bank and rail area of the circuit
  const venues = buildVenues(group, layout, {
    mats: { maps: archConcMaps, soffit: grandstandSoffitMat, sponsor: sponsorMat, sponsorTex, wire: fenceMaterial(2.24, { bend: (sh) => applyFenceRippleShader(sh, null, 1.45) }), bars: fenceMaterial(2.24, { bars: BARS, bend: (sh) => applyFenceRippleShader(sh, null, 1.45) }) },
    glowMaterials, venueName: venue, draw: { registerGlow, printedFascia, printPanel, wordmark },
    extra: (vb, ground) => placeThings(vb, work, ground),
  });
  prepare?.(group);
  yield 0.35;
  for (const pn of venues.panels) {
    if (!pn.collider) continue;
    const { fr } = pn, at = (y, z) => [fr.o[0] + fr.r[0] * pn.x + fr.f[0] * z, fr.o[1] + y, fr.o[2] + fr.r[1] * pn.x + fr.f[1] * z];
    addMovable(pn.id, "stand_panel", {
      parts: venues.parts.map((mesh) => [mesh, pn.index]), foot: at(pn.y - pn.h * 0.5, pn.z), panel: pn,
      info: { color: 0xb6bcc4, size: [pn.w, pn.h, pn.t] },
    });
  }
  for (const { id, item, corners } of venues.boards) {
    const [x, y, z] = item.pos;
    addMovable(id, "foam_board", {
      verts: corners(), foot: item.pos,
      info: { pos: [x, y + item.half[1], z], color: 0xd8dce2, size: [item.half[0] * 2, item.half[1] * 2, 0.12] },
    });
  }
  {
    const STEP_H = 0.49, STEP_D = 1.06;
    for (const sd of layout.standDefs) {
      const { base, out, L, tiers, isMain } = sd;
      const { rightAlong, fwdOut } = buildingBasis(v3(sd.th), v3(sd.sh), out);
      grandstands.push({ x: base[0], y: base[1], z: base[2], radius: Math.max(24, L * 0.55 + 14), isMain: !!isMain });
      const seated = crowdSystem.seatStand(sd, { seed: baseSeed ^ Math.round(base[0] * 200), groundAt: layout.sampleGroundHeight });
      // Read-only stand description for CrowdLife anchors and the crowd reactions
      crowdStands.push({
        id: sd.id, kind: sd.kind || (isMain ? "main" : "wing"), roof: sd.roof !== false, idx: sd.idx,
        base: [base[0], base[1], base[2]],
        right: [rightAlong.x, 0, rightAlong.z],
        fwdOut: [fwdOut.x, 0, fwdOut.z],
        L, tiers, isMain: !!isMain, columns: seated.columns, stepH: STEP_H, stepD: STEP_D, depth: tiers * STEP_D,
        aisleXs: seated.aisleXs, emptySeats: seated.emptySeats,
        group: seated.group,
      });
    }
    const onGround = { groundAt: layout.sampleGroundHeight };
    for (const bd of layout.banks || []) crowdSystem.fillBank(bd, { ...onGround, seed: baseSeed ^ Math.round(bd.base[0] * 200) });
    for (const rd of layout.railCrowds || []) crowdSystem.fillRail(rd, { ...onGround, seed: baseSeed ^ Math.round(rd.base[0] * 200) });
  }

  yield 0.38;
  // ------------------------------------------- Pit complex and timing tower
  const timingPulseMats = [];
  let timingTowerController = null;
  {
    const pitPlacement = layout.pitPlacement;
    if (pitPlacement) {
      const base = v3(pitPlacement.base);
      const th0 = v3(pitPlacement.th0);
      const sh0 = v3(pitPlacement.sh0);
      const { sideOut, pitL, pitDepth, towerX, towerZ, towerH } = pitPlacement;
      const { rightAlong, fwdOut, q } = buildingBasis(th0, sh0, sideOut);

      // Seat the entire pit garage building FLUSH with the actual pit-lane working apron terrain elevation
      // (eliminates any ~0.9 m concrete loading-dock step between garages, Box #27 crew & pit asphalt while
      //  keeping worldColliders 100% untouched!)
      // Seat the entire pit garage building cleanly flush with the uphill pit-lane working apron elevation
      // (samples -35%, 0%, +35% along straight so sloping circuits NEVER let uphill grass poke through garage floors!)
      const sampleApron = (alongFrac, zOff) => {
        const ax = base.x + th0.x * (pitL * alongFrac) + fwdOut.x * zOff;
        const az = base.z + th0.z * (pitL * alongFrac) + fwdOut.z * zOff;
        return typeof layout.sampleGroundHeight === "function"
          ? layout.sampleGroundHeight(ax, az)
          : base.y;
      };
      const sampledPitY = Math.max(
        sampleApron(-0.35, -0.35),
        sampleApron(0.0, -0.35),
        sampleApron(0.35, -0.35),
      );
      const wallShift = pitPlacement.wallShift ?? 0;
      const sampledWallY = Math.max(
        sampleApron(-0.30, -5.2 + wallShift),
        sampleApron(0.0, -5.2 + wallShift),
        sampleApron(0.30, -5.2 + wallShift),
      );
      const pitGroundY = Number.isFinite(sampledPitY) ? Math.min(base.y, sampledPitY + 0.02) : base.y;
      const wallSideLift = Number.isFinite(sampledWallY) ? Math.max(0, Math.min(0.85, sampledWallY - pitGroundY)) : 0;
      const pitWallTopY = Math.max(1.15, (base.y - pitGroundY) + 1.02);
      // The kerb under the rail is higher than the sampled apron.
      group.userData.pitWalkwayY = pitGroundY + wallSideLift * .88 + .06;

      const pg = new THREE.Group();
      pg.name = "Team garages and race control";
      pg.position.set(base.x, pitGroundY, base.z);
      pg.quaternion.copy(q);

      const boxGeo = new THREE.BoxGeometry(1, 1, 1);
      const garageH = 4.2;
      const hospH = 3.6;
      const totalH = garageH + hospH;

      // Ground-hugging concrete garage foundation slab strictly under the garage building (z >= -0.15)
      // so the driveable Pit Lane asphalt ribbon (z = -5.85 .. -0.15) stays flush with terrain with ZERO entry/exit step!
      const slab = new THREE.Mesh(makeAoBoxGeo(0.58, 0.92, 0.98, 0.70), archConcreteAoMat);
      slab.scale.set(pitL + 2.5, 2.6, pitDepth + 0.6);
      slab.position.set(0, -1.28, pitDepth * 0.5 + 0.15);
      pg.add(slab);
      // Ground-hugging pit retaining wall footing directly under z = -6.08 + wallShift
      const pitWallFoot = new THREE.Mesh(makeAoBoxGeo(0.58, 0.92, 0.98, 0.70), archConcreteAoMat);
      pitWallFoot.scale.set(pitL + 1.8, 1.8, 0.62);
      pitWallFoot.position.set(0, -0.88, -6.08 + wallShift);
      pg.add(pitWallFoot);

      // Lower Garage Level: recessed dark interior + glowing warm overhead garage LED bays
      const garageBack = new THREE.Mesh(boxGeo, new THREE.MeshStandardMaterial({
        color: 0x161a20, roughness: 0.72, metalness: 0.15,
      }));
      garageBack.scale.set(pitL - 0.6, garageH, pitDepth - 5.4);
      garageBack.position.set(0, garageH * 0.5, pitDepth * 0.5 + 2.7);
      pg.add(garageBack);

      const garageLedMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        color: 0x2e2a24,
        emissive: 0xfff2d8,
        emissiveIntensity: 2.35,
        roughness: 0.22,
      }), 2.35, 0.55);

      const bayCount = Math.max(4, Math.min(8, Math.round(pitL / 7.5)));
      const bayW = pitL / bayCount;
      const colAoGeo = makeAoBoxGeo(0.76, 1.0, 1.0, 0.88);
      for (let b = 0; b <= bayCount; b++) {
        const bx = -pitL * 0.5 + b * bayW;
        // Heavy architectural precast concrete garage bay column (Ref Photo 1 & Ref Photo 2!)
        const col = new THREE.Mesh(colAoGeo, archConcreteAoMat);
        col.scale.set(0.62, garageH + 0.2, 1.8);
        col.position.set(bx, garageH * 0.5, 0.9);
        pg.add(col);
        // Dark anodized steel lower column guard skirt
        const colGuard = new THREE.Mesh(boxGeo, archSteelMat);
        colGuard.scale.set(0.66, 0.72, 1.84);
        colGuard.position.set(bx, 0.36, 0.9);
        pg.add(colGuard);
      }
      const playerBoxLocalX = layout.pitLane?.playerBox
        ? rightAlong.dot(th0) * layout.pitLane.playerBox.along
        : null;
      const pitBoxes = layout.pitLane?.boxes ?? [], boxOf = boxTeams(pitBoxes), stalls = pitBoxes.map((b, i) => ({ x: rightAlong.dot(th0) * b.along, team: boxOf[i], isPlayer: b.isPlayer }));
      const prePaddockLen = pg.children.length;
      paddock(pg, bayCount, pitL, garageH, venue, garageLedMat, glowMaterials, playerBoxLocalX, pitWallTopY, wallSideLift, windUniform, stalls, rightAlong.dot(th0), wallShift,
        (x, z) => sampleApron(x * rightAlong.dot(th0) / pitL, z) - pitGroundY);
      // Recessed garage-bay interiors, equipment & floor decals are invisible inside 128px PaintProbe / 256px mirrors / 512px puddles;
      // outer facade, columns, mezzanine, hospitality glass, Race Control, canopy, sponsor barrier & Timing Tower stay on PROBE_LAYER!
      for (let pi = prePaddockLen; pi < pg.children.length; pi++) {
        pg.children[pi].traverse((o) => { o.userData.skipProbe = true; });
      }

      // Cantilevered brushed-aluminum & charcoal mezzanine fascia deck + crimson racing accent (Ref Photo 1!)
      const mezDeck = new THREE.Mesh(boxGeo, archSteelMat);
      mezDeck.scale.set(pitL + 1.2, 0.62, pitDepth + 0.8);
      mezDeck.position.set(0, garageH + 0.31, pitDepth * 0.5);
      pg.add(mezDeck);

      const pitAlumFasciaMat = wireAtmo(new THREE.MeshStandardMaterial({
        color: 0xd0d6de,
        roughness: 0.32,
        metalness: 0.68,
        envMapIntensity: 1.20,
      }), "ApexPitAlumFascia2026_v1");
      const mezFascia = new THREE.Mesh(boxGeo, pitAlumFasciaMat);
      mezFascia.scale.set(pitL + 1.12, 0.68, 0.22);
      mezFascia.position.set(0, garageH + 0.62, -2.86);
      pg.add(mezFascia);

      // Cantilevered concrete overhang soffit above garage mouths (houses linear recessed soffit LEDs!)
      const mezSoffit = new THREE.Mesh(makeAoBoxGeo(0.72, 0.94, 0.96, 0.82), archConcreteAoMat);
      mezSoffit.scale.set(pitL + 1.1, 0.26, 2.95);
      mezSoffit.position.set(0, garageH + 0.14, -1.42);
      pg.add(mezSoffit);

      // Frameless Tinted Glass VIP Hospitality Balcony Balustrades along 2nd floor (z = -2.84, Ref Photo 1!)
      const vipGlassMat = new THREE.MeshPhysicalMaterial({
        color: 0x7496b4,
        transparent: true,
        opacity: 0.34,
        roughness: 0.08,
        metalness: 0.20,
        clearcoat: 1.0,
        clearcoatRoughness: 0.06,
        envMapIntensity: 1.25,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      vipGlassMat.userData.allowTransparentAtmo = true;
      const vipGlassGeos = [];
      const vipHalfGap = 4.75;
      if (pitL * 0.5 - vipHalfGap > 1.0) {
        for (const s of [-1, 1]) {
          const segLen = pitL * 0.5 - vipHalfGap;
          const cx = s * (vipHalfGap + segLen * 0.5);
          const g = new THREE.PlaneGeometry(segLen, 1.08);
          g.translate(cx, 5.64, -2.84);
          vipGlassGeos.push(g);
        }
        const vipBalustrade = new THREE.Mesh(mergeSimpleGeos(vipGlassGeos), vipGlassMat);
        vipBalustrade.name = "VIP glass balcony balustrade";
        vipBalustrade.userData.skipProbe = true;
        pg.add(vipBalustrade);
        for (const g of vipGlassGeos) g.dispose();
      }

      // Upper Hospitality / Race Control Floor: dark reflective glass curtain wall
      const pitGlass = pitGlassTexture();
      const glassRep = Math.max(1, Math.round(pitL / 18));
      pitGlass.map.repeat.set(glassRep, 1);
      pitGlass.emissiveMap.repeat.set(glassRep, 1);
      const hospGlassMat = registerGlow(glowMaterials, new THREE.MeshPhysicalMaterial({
        map: pitGlass.map,
        emissiveMap: pitGlass.emissiveMap,
        emissive: 0xffd699,
        emissiveIntensity: 1.45,
        roughness: 0.12,
        metalness: 0.22,
        clearcoat: 1.0,
        clearcoatRoughness: 0.08,
        envMapIntensity: 0.85,
      }), 1.45, 0.55);
      // 2.5D Tangent-Space Ray-Box Parallax Interior Mapping + Fresnel Outer Sky Reflection (zero extra polygons!)
      hospGlassMat.customProgramCacheKey = () => "ApexHospGlassParallax2026_v1";
      hospGlassMat.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace(
            "#include <common>",
            "#include <common>\nvarying vec3 vGlassWorldPos;\nvarying vec3 vGlassWorldN;",
          )
          .replace(
            "#include <begin_vertex>",
            `#include <begin_vertex>
            vGlassWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
            vGlassWorldN = normalize(mat3(modelMatrix) * objectNormal);`,
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            "#include <common>\nvarying vec3 vGlassWorldPos;\nvarying vec3 vGlassWorldN;",
          )
          .replace(
            "#include <map_fragment>",
            `float gMullionMask = 0.0;
            float gInteriorGlowBoost = 1.0;
            vec2 gInteriorUv = vec2(0.5);
            #ifdef USE_MAP
              vec2 gSurfUv = vMapUv;
              vec2 gBayCell = vec2(gSurfUv.x * 8.0, gSurfUv.y);
              vec2 gBayIdx = floor(gBayCell);
              vec2 gBayF = fract(gBayCell);
              // Keep outer anodized curtain-wall mullions & horizontal spandrel transoms locked on front glass pane
              float gVertMul = 1.0 - smoothstep(0.065, 0.105, gBayF.x);
              float gHorizMul = max(
                max(1.0 - smoothstep(0.055, 0.095, gBayF.y), smoothstep(0.915, 0.955, gBayF.y)),
                1.0 - smoothstep(0.014, 0.032, abs(gBayF.y - 0.365))
              );
              gMullionMask = clamp(max(gVertMul, gHorizMul), 0.0, 1.0);

              vec3 gN = normalize(vGlassWorldN);
              vec3 gB = vec3(0.0, 1.0, 0.0);
              vec3 gT = normalize(cross(gB, gN) + vec3(1e-5, 0.0, 0.0));
              vec3 gDp1 = dFdx(vGlassWorldPos);
              vec3 gDp2 = dFdy(vGlassWorldPos);
              vec2 gDuv1 = dFdx(gSurfUv);
              vec2 gDuv2 = dFdy(gSurfUv);
              float gTSign = (dot(gT, gDp1) * gDuv1.x + dot(gT, gDp2) * gDuv2.x) >= 0.0 ? 1.0 : -1.0;
              gT *= gTSign;

              // Tangent-space ray-box interior mapping (room depth = 0.65)
              vec3 gRayW = normalize(vGlassWorldPos - cameraPosition);
              vec3 gRayT = vec3(dot(gRayW, gT), dot(gRayW, gB), min(dot(gRayW, gN), -0.08));
              const float gDepth = 0.65;
              float gTx = ((gRayT.x > 0.0 ? 1.0 : 0.0) - gBayF.x) / (abs(gRayT.x) > 1e-4 ? gRayT.x : 1e-4);
              float gTy = ((gRayT.y > 0.0 ? 1.0 : 0.0) - gBayF.y) / (abs(gRayT.y) > 1e-4 ? gRayT.y : 1e-4);
              float gTz = -gDepth / gRayT.z;
              float gThit = min(min(max(gTx, 0.0), max(gTy, 0.0)), max(gTz, 0.0));
              vec3 gHit = vec3(gBayF, 0.0) + gRayT * gThit;

              float gRoomDepth = clamp(-gHit.z / gDepth, 0.0, 1.0);
              float gHitCeil = step(0.985, gHit.y);
              float gHitFloor = 1.0 - step(0.015, gHit.y);
              float gHitSide = max(1.0 - step(0.015, gHit.x), step(0.985, gHit.x)) * (1.0 - max(gHitCeil, gHitFloor));

              gInteriorUv = vec2((gBayIdx.x + clamp(gHit.x, 0.08, 0.94)) / 8.0, clamp(gHit.y, 0.10, 0.90));
              vec4 gSurfCol = texture2D(map, gSurfUv);
              vec4 gBackCol = texture2D(map, gInteriorUv);
              // Recessed suite architecture: warm acoustic ceiling soffit, slate floor, divider partitions & deep lounge depth AO
              vec3 gCeilCol = vec3(0.32, 0.26, 0.19) * (0.75 + 0.45 * (1.0 - smoothstep(0.18, 0.42, abs(gHit.x - 0.5))));
              vec3 gFloorCol = vec3(0.035, 0.042, 0.055) * (0.65 + 0.35 * (1.0 - gRoomDepth));
              vec3 gSideCol = mix(vec3(0.08, 0.09, 0.11), vec3(0.16, 0.13, 0.10), gHit.y) * (0.55 + 0.45 * (1.0 - gRoomDepth));
              vec3 gRoomCol = gBackCol.rgb * (0.72 + 0.28 * (1.0 - gRoomDepth * 0.45));
              gRoomCol = mix(gRoomCol, gSideCol, gHitSide * 0.82);
              gRoomCol = mix(gRoomCol, gCeilCol, gHitCeil * 0.88);
              gRoomCol = mix(gRoomCol, gFloorCol, gHitFloor * 0.90);
              gInteriorGlowBoost = mix(1.0, 1.38, gHitCeil * (1.0 - smoothstep(0.16, 0.42, abs(gHit.x - 0.5))))
                * mix(1.0, 0.42, gHitSide) * mix(1.0, 0.18, gHitFloor);

              diffuseColor.rgb *= mix(gRoomCol, gSurfCol.rgb, gMullionMask);
            #endif`,
          )
          .replace(
            "#include <emissivemap_fragment>",
            `#ifdef USE_EMISSIVEMAP
              vec4 gEmBack = texture2D(emissiveMap, gInteriorUv);
              totalEmissiveRadiance *= gEmBack.rgb * (1.0 - gMullionMask) * gInteriorGlowBoost;
            #endif`,
          )
          .replace(
            "#include <lights_fragment_end>",
            `#include <lights_fragment_end>
            {
              float gNdv = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
              float gOuterFres = pow(1.0 - gNdv, 3.8) * (1.0 - gMullionMask);
              vec3 gSkyRefl = mix(uSkyHorizonColor, uSkyTopColor, 0.36);
              reflectedLight.indirectSpecular += gSkyRefl * (gOuterFres * (0.32 + 0.28 * uSunDisc));
            }`,
          );
        applyWorldAtmosphere?.(shader, {
          cloudShadows: true,
          dualCascade: true,
          aerialPerspective: true,
          cloudStrength: 0.60,
          farFadeStart: 145.0,
          farFadeEnd: 215.0,
        });
      };

      const hospCore = new THREE.Mesh(boxGeo, [
        archSteelMat, archSteelMat, darkRoofMat, archSteelMat, archSteelMat, hospGlassMat,
      ]);
      hospCore.scale.set(pitL - 0.4, hospH, pitDepth - 1.2);
      hospCore.position.set(0, garageH + 0.62 + hospH * 0.5, pitDepth * 0.5 + 0.4);
      hospCore.layers.enable(REFLECT_CAR_LAYER);
      pg.add(hospCore);

      // 3D VIP hospitality glass curtain-wall mullions + warm interior lounge glow panels
      const vipGlowMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        color: 0x2a1f14,
        emissive: 0xffcd88,
        emissiveIntensity: 1.45,
        roughness: 0.28,
        metalness: 0.05,
      }), 1.45, 0.55);
      const mullionCount = Math.max(8, Math.round(pitL / 2.6));
      const hospCenterY = garageH + 0.62 + hospH * 0.5;
      const hospFrontZ = pitDepth * 0.5 + 0.4 - (pitDepth - 1.2) * 0.5;
      for (let m = 0; m <= mullionCount; m++) {
        const mx = -(pitL - 0.8) * 0.5 + (m / mullionCount) * (pitL - 0.8);
        const mullion = new THREE.Mesh(boxGeo, archSteelMat);
        mullion.scale.set(0.09, hospH + 0.06, 0.22);
        mullion.position.set(mx, hospCenterY, hospFrontZ - 0.06);
        pg.add(mullion);
        if (m < mullionCount && (m % 3 !== 1)) {
          const bayCx = mx + ((pitL - 0.8) / mullionCount) * 0.5;
          const baySpan = (pitL - 0.8) / mullionCount - 0.28;
          // Recessed warm VIP hospitality ceiling cove glow strip
          const cove = new THREE.Mesh(boxGeo, vipGlowMat);
          cove.scale.set(Math.max(0.4, baySpan), 0.14, 0.12);
          cove.position.set(bayCx, garageH + 0.62 + hospH - 0.26, hospFrontZ - 0.02);
          pg.add(cove);
        }
      }
      // Horizontal anodized curtain-wall transom rails
      for (const ty of [garageH + 0.74, garageH + 0.62 + hospH * 0.38, garageH + 0.62 + hospH - 0.10]) {
        const transom = new THREE.Mesh(boxGeo, archSteelLightMat);
        transom.scale.set(pitL - 0.2, 0.10, 0.20);
        transom.position.set(0, ty, hospFrontZ - 0.07);
        pg.add(transom);
      }

      // Cantilevered Glass Race-Control Overhang Box aligned near Start/Finish line
      const rcBox = new THREE.Mesh(boxGeo, [
        hospGlassMat, hospGlassMat, darkRoofMat, archSteelMat, archSteelMat, hospGlassMat,
      ]);
      rcBox.scale.set(9.2, 2.95, 3.2);
      rcBox.position.set(0, garageH + 2.35, -1.15);
      rcBox.layers.enable(REFLECT_CAR_LAYER);
      pg.add(rcBox);
      // Race-control vertical glass fins + warm interior desk console glow
      for (let rm = -2; rm <= 2; rm++) {
        const rcFin = new THREE.Mesh(boxGeo, archSteelMat);
        rcFin.scale.set(0.08, 2.96, 0.18);
        rcFin.position.set(rm * 2.25, garageH + 2.35, -2.78);
        pg.add(rcFin);
      }
      const rcSoffitGlow = new THREE.Mesh(boxGeo, vipGlowMat);
      rcSoffitGlow.scale.set(8.6, 0.11, 0.16);
      rcSoffitGlow.position.set(0, garageH + 3.64, -2.74);
      pg.add(rcSoffitGlow);

      // Sweeping cantilevered aerodynamic roof canopy (trimmed flush at the vertical timing pylon end!)
      const canopyY = totalH + 0.82;
      let canopyMinX = -(pitL * 0.5 + 2.2);
      let canopyMaxX = +(pitL * 0.5 + 2.2);
      if (towerZ < pitDepth + 0.5) {
        if (towerX > 0) canopyMaxX = Math.min(canopyMaxX, Math.min(pitL * 0.5 + 0.15, towerX - 2.65));
        else canopyMinX = Math.max(canopyMinX, Math.max(-(pitL * 0.5 + 0.15), towerX + 2.65));
      }
      const canopyLen = Math.max(pitL - 0.2, canopyMaxX - canopyMinX);
      const canopyCx = (canopyMinX + canopyMaxX) * 0.5;
      const canopy = new THREE.Mesh(boxGeo, darkRoofMat);
      canopy.scale.set(canopyLen, 0.36, pitDepth + 4.8);
      canopy.position.set(canopyCx, canopyY, pitDepth * 0.5 - 1.4);
      pg.add(canopy);

      const canopyAccentMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        color: 0x0c2428,
        emissive: 0xee3121,
        emissiveIntensity: 0.88,
        roughness: 0.25,
      }), 0.88, 0.20);
      const canopyLed = new THREE.Mesh(boxGeo, canopyAccentMat);
      canopyLed.scale.set(canopyLen + 0.04, 0.12, 0.12);
      canopyLed.position.set(canopyCx, canopyY - 0.04, -3.835);
      canopyLed.layers.enable(REFLECT_CAR_LAYER);
      pg.add(canopyLed);

      // Low pit-wall sponsor barrier in front of garage apron (set safely back from road)
      const pwGeo = new THREE.PlaneGeometry(pitL, 0.92);
      const pwUv = pwGeo.attributes.uv;
      const pwRep = Math.max(1, Math.round(pitL / 20));
      for (let u = 0; u < pwUv.count; u++) pwUv.setX(u, pwUv.getX(u) * pwRep);
      const pwBoard = new THREE.Mesh(pwGeo, sponsorMat);
      pwBoard.position.set(0, pitWallTopY - 0.54, -6.299 + wallShift);
      pwBoard.rotation.y = Math.PI;
      pg.add(pwBoard);

      // ---- Vertical 3-sided timing / scoring pylon (track-clearance verified)
      timingTowerController = createTimingTowerController(track, guide, venue);
      const towerAluminumMat = wireAtmo(new THREE.MeshStandardMaterial({
        color: 0xc4cbd4,
        roughness: 0.32,
        metalness: 0.84,
        envMapIntensity: 1.25,
      }), "ApexTowerAluminum2026_v1");
      const towerCrownMat = wireAtmo(new THREE.MeshStandardMaterial({
        color: 0x2c2f31,
        roughness: 0.40,
        metalness: 0.72,
        envMapIntensity: 1.15,
      }), "ApexTowerCrown2026_v1");
      const towerBeaconMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        color: 0x420808,
        emissive: 0xff2218,
        emissiveIntensity: 1.85,
        roughness: 0.18,
        metalness: 0.12,
      }), 1.85, 0.20);
      timingPulseMats.push(towerBeaconMat);

      addPitTimingTowerToGroup(pg, {
        towerX,
        towerZ,
        towerH,
        archConcreteAoMat,
        archSteelMat,
        archSteelLightMat,
        towerAluminumMat,
        crownMat: towerCrownMat,
        beaconMat: towerBeaconMat,
        screenMat: timingTowerController.screenMat,
        makeAoBoxGeo,
      });

      const NO_GARAGE_SHADOW = new Set([
        "Pit garage epoxy floor",
        "Pit lane drainage grate",
        "Pit telemetry command screens",
        "Pit overhead LED diffusers",
        "Pit gantry release lights green",
        "Pit gantry release lights red",
        "Pit tire warmer displays",
        "Timing tower aviation beacons",
        "Timing tower SMD LED screens",
      ]);
      pg.traverse((o) => {
        if ((o.isMesh || o.isInstancedMesh) && NO_GARAGE_SHADOW.has(o.name)) {
          o.castShadow = false;
          o.userData.skipShadowCast = true;
        }
      });
      batchArchitecture(pg);
      group.add(pg);
    }
  }

  prepare?.(group);
  yield 0.42;
  // ------------------------------------------- Trackside Stadium Floodlight Masts (12–14 towers)
  {
    const mastSites = layout.mastSites;
    if (mastSites.length) {
      // A high mast as on a permanent night circuit: a tapered steel shaft on a plinth, a gallery under the head, and a
      // head of many small lamps on a frame that looks down at the road
      const plinthG = new THREE.CylinderGeometry(0.62, 0.80, 1.8, 8);
      plinthG.translate(0, 0.2, 0); // dips 0.7m below groundY/hitY for clean slope embed
      // In a street they stand among the slim pylons of the truss, and are as slim as a mast of their height can be
      const poleG = new THREE.CylinderGeometry(layout.city ? 0.12 : 0.20, layout.city ? 0.24 : 0.46, MAST_H - 0.6, 8);
      poleG.translate(0, 0.6 + (MAST_H - 0.6) / 2, 0);
      const galleryG = new THREE.CylinderGeometry(0.95, 0.95, 0.10, 10);
      galleryG.translate(0, MAST_H - 2.2, 0);
      const headParts = [], faceParts = [];
      const COLS = 6, ROWS = 3, PX = 0.78, PY = 0.68;
      for (let r = 0; r < ROWS; r++) {
        const y = (r - (ROWS - 1) / 2) * PY;
        headParts.push(new THREE.BoxGeometry(COLS * PX + 0.2, 0.09, 0.09).translate(0, y, -0.24));
        for (let c = 0; c < COLS; c++) {
          const x = (c - (COLS - 1) / 2) * PX;
          headParts.push(new THREE.BoxGeometry(0.62, 0.50, 0.34).translate(x, y, 0));
          faceParts.push(new THREE.PlaneGeometry(0.56, 0.44).translate(x, y, 0.175));
        }
      }
      // Every row has a visor below its lamps. Its lip stands in their light: from the side and from behind that thin bright
      // line is all that shows of them
      for (let r = 0; r < ROWS; r++) {
        const lip = new THREE.BoxGeometry(COLS * PX - 0.1, 0.03, 0.16).translate(0, (r - (ROWS - 1) / 2) * PY - 0.27, 0.23), uv = lip.getAttribute("uv");
        for (let k = 0; k < uv.count; k++) uv.setXY(k, 0.5, 0.5);
        faceParts.push(lip);
      }
      for (const x of [-1.25, 1.25]) headParts.push(new THREE.BoxGeometry(0.10, ROWS * PY + 0.3, 0.10).translate(x, 0, -0.33));
      const place = (g) => g.rotateX(MAST_TILT).translate(0, MAST_H + 0.35, 1.15);
      const armG = new THREE.BoxGeometry(0.22, 0.24, 1.5).rotateX(-0.25).translate(0, MAST_H + 0.1, 0.5);
      const mastGeo = mergeSimpleGeos([plinthG, poleG, galleryG, armG, ...headParts.map(place)]);

      // Every lamp of the head has its own lit face, all looking the same way: inward and down
      const faceGeo = mergeSimpleGeos(faceParts.map(place));

      const floodTex = floodlightArrayTexture();
      const floodLedMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        map: floodTex,
        emissiveMap: floodTex,
        emissive: 0xf4f8ff,
        emissiveIntensity: 0.90,
        roughness: 0.22,
        metalness: 0.15,
      }), 0.90);

      // Each lamp can go out on its own when its mast comes down
      const lampAttr = new THREE.InstancedBufferAttribute(new Float32Array(mastSites.length).fill(1), 1);
      lampAttr.setUsage(THREE.DynamicDrawUsage);
      faceGeo.setAttribute("aLamp", lampAttr);
      floodLedMat.customProgramCacheKey = () => "ApexFloodLamp2026_v1";
      floodLedMat.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nattribute float aLamp;\nvarying float vLamp;")
          .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLamp = aLamp;");
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nvarying float vLamp;")
          .replace("#include <map_fragment>", "#include <map_fragment>\ndiffuseColor.rgb *= 0.16 + 0.84 * vLamp;")
          .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vLamp;");
      };

      const masts = new THREE.InstancedMesh(mastGeo, zincMat, mastSites.length);
      masts.name = "Circuit floodlight masts";
      masts.castShadow = true;
      masts.receiveShadow = true;
      const faces = new THREE.InstancedMesh(faceGeo, floodLedMat, mastSites.length);
      faces.name = "Circuit floodlights";

      // Duplicate ambience volumetric cones retired (lighting.js "Floodlight cones" is sole cone batch -> saves GPU fill-rate!)
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1);
      const rightV = new THREE.Vector3();
      mastSites.forEach((st, k) => {
        const pVec = v3(st.p);
        const toTrack = v3(st.toTrack);
        rightV.crossVectors(upY, toTrack).normalize();
        q.setFromRotationMatrix(new THREE.Matrix4().makeBasis(rightV, upY, toTrack));
        m4.compose(pVec, q, one);
        masts.setMatrixAt(k, m4);
        faces.setMatrixAt(k, m4);

        const cid = st.colliderId;
        if (cid > 0) {
          addMovable(cid, "floodlight", {
            parts: [[masts, k], [faces, k]], foot: st.p, index: k, lampAttr,
            boom: [st.toTrack[0], st.toTrack[2]], onLanded: (h) => { h.lampOut = true; },
            info: { color: 0x3a4452, size: [0.90, MAST_H, 0.90], site: k },
          });
        }
      });
      masts.instanceMatrix.needsUpdate = true;
      masts.computeBoundingSphere();
      faces.instanceMatrix.needsUpdate = true;
      faces.computeBoundingSphere();
      faces.userData.fence = firstBarriers(track, layout.perimeterLayout?.railSpans ?? []); // for the light map: behind the barriers the night begins
      group.add(masts, faces);
    }
  }

  const towardTrackXZ = (px, pz, out) => {
    let bestD2 = Infinity, bx = 0, bz = 0;
    for (let i = 0; i < n; i += 2) {
      const c = track.center[i];
      const dx = c[0] - px, dz = c[2] - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; bx = dx; bz = dz; }
    }
    return out.set(bx, 0, bz);
  };

  // ------------------------------------------- Digital Digi-Flag Marshal Panels
  let marshalMaterial;
  {
    const screenGeo = new THREE.PlaneGeometry(.82,.82);
    screenGeo.rotateY(Math.PI);
    screenGeo.translate(0,2.28,-.098);

    // Live shader-driven 16×16 Digi-Flag LED panel (ZERO material.needsUpdate!)
    // uFlagMode: 0 = steady green, 1 = wet amber pulse, 2 = flashing yellow off-track, 3 = checkered wave, 4 = red flag
    marshalMaterial = new THREE.MeshStandardMaterial({
      color: 0x0a0d12,
      emissive: 0xffffff,
      emissiveIntensity: 1.0,
      roughness: 0.24,
      metalness: 0.14,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    marshalMaterial.customProgramCacheKey = () => "ApexMarshalDigiFlag2026_v1";
    marshalMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.uFlagTime = windUniform;
      shader.uniforms.uFlagMode = flagModeUniform;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vMarshalUv;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvMarshalUv = uv;");
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          "#include <common>\nuniform float uFlagTime;\nuniform float uFlagMode;\nvarying vec2 vMarshalUv;",
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          {
            vec2 mUv = vMarshalUv;
            // Outer anti-glare bezel & corner hazard ticks
            vec2 bEdge = min(mUv, 1.0 - mUv);
            float inScreen = step(0.075, bEdge.x) * step(0.075, bEdge.y);
            vec2 gUv = clamp((mUv - 0.075) / 0.85, 0.0, 0.9999);
            vec2 gCell = floor(gUv * 16.0);
            vec2 gLocal = fract(gUv * 16.0) - 0.5;
            float diode = 1.0 - smoothstep(0.20, 0.42, length(gLocal));
            float louver = 0.82 + 0.18 * smoothstep(-0.35, 0.15, gLocal.y);
            float gx = gCell.x;
            float gy = 15.0 - gCell.y; // top = 0, bottom = 15

            vec3 ledCol = vec3(0.0);
            float ledLit = 0.0;
            if (uFlagMode < 0.5) {
              // Mode 0: Steady Green clear-track waving flag
              float border = (gx < 0.5 || gx > 14.5 || gy < 0.5 || gy > 14.5) ? 1.0 : 0.0;
              float wave = sin(gx * 0.48 - uFlagTime * 2.4) * 1.15;
              float band = step(3.0 + wave, gy) * step(gy, 11.5 + wave) * step(1.5, gx) * step(gx, 13.5);
              ledLit = max(border, band) * (0.94 + 0.06 * sin(uFlagTime * 3.0 + gx * 0.4));
              ledCol = vec3(0.08, 1.95, 0.52);
            } else if (uFlagMode < 1.5) {
              // Mode 1: Wet Amber Pulse (raindrop + slick-surface warning bars)
              float dx = abs(gx - 7.5);
              float drop = step(1.5, gy) * step(gy, 9.5) * step(dx, (gy - 1.2) * 0.58) * (gy < 7.5 ? 1.0 : step(dx, 3.4));
              float bar = step(11.5, gy) * step(gy, 13.5) * step(1.5, gx) * step(gx, 13.5) * (mod(gx + gy, 2.0) < 0.5 || gy < 12.5 ? 1.0 : 0.0);
              float pulse = 0.55 + 0.45 * sin(uFlagTime * 5.2);
              ledLit = max(drop, bar) * pulse;
              ledCol = vec3(2.45, 1.28, 0.08);
            } else if (uFlagMode < 2.5) {
              // Mode 2: Flashing Yellow Off-Track (alternating double-yellow caution bars & hazard mark)
              float flashA = step(0.0, sin(uFlagTime * 11.5));
              float topHalf = step(gy, 7.5);
              float sideBar = (gx < 2.5 || gx > 12.5) ? 1.0 : 0.0;
              float exStem = step(abs(gx - 7.5), 1.1) * step(2.0, gy) * step(gy, 9.5);
              float exDot = step(abs(gx - 7.5), 1.1) * step(11.5, gy) * step(gy, 13.5);
              float altPanel = mix(topHalf, 1.0 - topHalf, flashA);
              ledLit = max(max(exStem, exDot) * (0.45 + 0.55 * flashA), sideBar * altPanel);
              ledCol = vec3(2.95, 2.28, 0.06);
            } else if (uFlagMode > 3.5) {
              // Mode 4: the race is stopped, the whole panel red and slowly flashing
              ledLit = 0.30 + 0.70 * smoothstep(-0.25, 0.25, sin(uFlagTime * 5.0));
              ledCol = vec3(2.75, 0.07, 0.05);
            } else {
              // Mode 3: Animated Checkered Wave on Lap Finish
              float wPhase = gx * 0.45 - uFlagTime * 7.5;
              float yShift = gy + sin(wPhase) * 1.4;
              float chkX = floor((gx + uFlagTime * 4.0) * 0.5);
              float chkY = floor(yShift * 0.5);
              float isWhite = mod(chkX + chkY, 2.0);
              float sheen = 0.82 + 0.28 * cos(wPhase);
              ledLit = isWhite * sheen;
              ledCol = vec3(2.45, 2.50, 2.62);
            }
            // Subtle yellow corner hazard ticks on bezel
            float cornerTick = (1.0 - inScreen) * step(bEdge.x, 0.09) * step(bEdge.y, 0.09)
              * step(0.02, bEdge.x) * step(0.02, bEdge.y);
            totalEmissiveRadiance = inScreen * diode * louver * ledLit * ledCol
              + vec3(0.02, 0.025, 0.03) * inScreen * diode
              + vec3(0.55, 0.42, 0.06) * cornerTick;
          }`,
        );
    };
    const marshalSites = layout.marshalSites;
    const posts = new THREE.InstancedMesh(panelPost(), steelMaterial({ vertexColors: true }), marshalSites.length);
    const screens = new THREE.InstancedMesh(screenGeo, marshalMaterial, marshalSites.length);
    posts.name = "Marshal posts";
    posts.castShadow = true;
    posts.receiveShadow = true;
    screens.name = "Marshal panels";
    marshalSites.forEach((site, count) => {
      const p = v3(site.p);
      const ahead = v3(site.ahead);
      const across = v3(site.across);
      const xf = new THREE.Matrix4().makeBasis(across, upY, ahead).setPosition(p);
      posts.setMatrixAt(count, xf);
      screens.setMatrixAt(count, xf);
      const mCid = site.colliderId;
      if (mCid > 0) {
        addMovable(mCid, "marshal_post", {
          parts: [[posts, count], [screens, count]], foot: site.p,
          onLanded: (h) => hidePart(h.parts[1]), // the display dies
          info: { type: "felled", color: 0x1e242e, size: [0.90, 2.75, 0.22], site: count },
        });
      }
    });
    posts.count = screens.count = marshalSites.length;
    posts.instanceMatrix.needsUpdate = true;
    posts.computeBoundingSphere();
    screens.instanceMatrix.needsUpdate = true;
    screens.computeBoundingSphere();
    group.add(posts, screens);

    // Single-draw-call Instanced Animated Hi-Vis Human Flag Marshals stationed beside every Digi-Flag Post
    // (strictly grounded behind barriers, fluttering cloth flags synced live to uFlagMode & uWindTime, 0 PointLights!)
    if (marshalSites.length > 0) {
      const mParts = [];
      const pushMPart = (geo, hex, roleCode, flagUVMode = false) => {
        const g = geo.index ? geo.toNonIndexed() : geo;
        if (!g.attributes.normal) g.computeVertexNormals();
        const cnt = g.attributes.position.count;
        const c = new THREE.Color(hex);
        const colArr = new Float32Array(cnt * 3);
        const roleArr = new Float32Array(cnt * 4);
        const uvAttr = g.attributes.uv;
        for (let i = 0; i < cnt; i++) {
          colArr[i * 3] = c.r;
          colArr[i * 3 + 1] = c.g;
          colArr[i * 3 + 2] = c.b;
          roleArr[i * 4] = roleCode;
          roleArr[i * 4 + 1] = g.attributes.position.getY(i);
          roleArr[i * 4 + 2] = flagUVMode && uvAttr ? uvAttr.getX(i) : 0;
          roleArr[i * 4 + 3] = flagUVMode && uvAttr ? uvAttr.getY(i) : 0;
        }
        g.setAttribute("color", new THREE.BufferAttribute(colArr, 3));
        g.setAttribute("aMarshalRole", new THREE.BufferAttribute(roleArr, 4));
        mParts.push(g);
        if (g !== geo) geo.dispose();
      };
      flagMarshal(pushMPart);

      // 3: Subdivided 10×5 Waving Cloth Flag pinned to top of staff (x = -0.38..-1.10, y = 2.40..2.94, role = 3)
      const mFlagGeo = new THREE.PlaneGeometry(0.74, 0.54, 10, 5);
      mFlagGeo.translate(-0.38 - 0.37, 2.66, -0.27); // hoist at x = -0.38 (uv.x = 1 -> hoist, uv.x = 0 -> fly)
      // Flip U so u=0 is hoist (pinned at staff) and u=1 is free-flying tail!
      const mfUv = mFlagGeo.attributes.uv;
      for (let i = 0; i < mfUv.count; i++) mfUv.setX(i, 1.0 - mfUv.getX(i));
      pushMPart(mFlagGeo, 0xffffff, 3, true);

      // Merge all parts preserving position, normal, uv, color & aMarshalRole
      let mVerts = 0;
      for (const g of mParts) mVerts += g.attributes.position.count;
      const mPos = new Float32Array(mVerts * 3);
      const mNrm = new Float32Array(mVerts * 3);
      const mUv = new Float32Array(mVerts * 2);
      const mCol = new Float32Array(mVerts * 3);
      const mRole = new Float32Array(mVerts * 4);
      let mOff = 0;
      for (const g of mParts) {
        const cnt = g.attributes.position.count;
        mPos.set(g.attributes.position.array, mOff * 3);
        mNrm.set(g.attributes.normal.array, mOff * 3);
        if (g.attributes.uv) mUv.set(g.attributes.uv.array, mOff * 2);
        mCol.set(g.attributes.color.array, mOff * 3);
        mRole.set(g.attributes.aMarshalRole.array, mOff * 4);
        mOff += cnt;
        g.dispose();
      }
      const humanMarshalGeo = new THREE.BufferGeometry();
      humanMarshalGeo.setAttribute("position", new THREE.BufferAttribute(mPos, 3));
      humanMarshalGeo.setAttribute("normal", new THREE.BufferAttribute(mNrm, 3));
      humanMarshalGeo.setAttribute("uv", new THREE.BufferAttribute(mUv, 2));
      humanMarshalGeo.setAttribute("color", new THREE.BufferAttribute(mCol, 3));
      humanMarshalGeo.setAttribute("aMarshalRole", new THREE.BufferAttribute(mRole, 4));
      humanMarshalGeo.computeBoundingSphere();

      const humanMarshalMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.72,
        metalness: 0.05,
        side: THREE.DoubleSide,
      });
      humanMarshalMat.customProgramCacheKey = () => "ApexFiaHumanMarshal2026_v4";
      humanMarshalMat.onBeforeCompile = (shader) => {
        shader.uniforms.uWindTime = windUniform;
        shader.uniforms.uFlagMode = flagModeUniform;
        shader.uniforms.uMarshalPhase = marshalPhaseUniform;
        shader.vertexShader = shader.vertexShader
          .replace(
            "#include <common>",
            `#include <common>
            attribute vec4 aMarshalRole;
            attribute vec4 aAct; // turn of head and shoulders, duck, stride, forward lean
            attribute vec2 aRhythm; // post seed and distance travelled in strides
            attribute vec4 aWave; // shoulder sweep, elbow, staff and yaw
            attribute vec3 aPivot; // left and right boot headings, signed lift
            // Apply the same rigid wrist transform to the glove, pole
            // and pinned edge. Blend only across the two sleeve joints.
            vec3 marshalArm(vec3 p, float y, bool dir) {
              float k = dir ? 0.0 : 1.0;
              vec2 wrist = vec2(-.380, 1.790) * k;
              vec2 elbow = vec2(-.331, 1.578) * k;
              float w = aWave.z * smoothstep(1.745, 1.790, y);
              float e = aWave.y * smoothstep(1.536, 1.622, y);
              vec2 c = cos(vec2(w, e)), s = sin(vec2(w, e));
              p.xy = wrist + mat2(c.x, s.x, -s.x, c.x) * (p.xy - wrist);
              p.xy = elbow + mat2(c.y, s.y, -s.y, c.y) * (p.xy - elbow);
              vec3 shoulder = vec3(-.175, 1.405, 0.) * k;
              p -= shoulder;
              c = cos(aWave.xw); s = sin(aWave.xw);
              p.xy = mat2(c.x, s.x, -s.x, c.x) * p.xy;
              p.xz = mat2(c.y, -s.y, s.y, c.y) * p.xz;
              return shoulder + p;
            }
            // Pose of the whole body: x turns, y crouches, z walks, w leans into a run. dir = 1 for normals.
            vec3 marshalPose(vec3 p, float y, float legs, float side, float phase, bool dir) {
              float k = dir ? 0.0 : 1.0;
              float up = smoothstep(0.80, 1.02, y);
              if (legs > 0.5) {
                float anchor = 1.0 - smoothstep(.16, .89, y);
                float angle = anchor * (side > 0.0 ? aPivot.x : aPivot.y);
                float c = cos(angle), s = sin(angle);
                p.xz = mat2(c, -s, s, c) * p.xz;
                if (!dir) {
                  float lift = aPivot.z * side > 0.0 ? abs(aPivot.z) : 0.0;
                  p.y += lift * anchor;
                  p.z -= lift * .85 * sin(3.1416 * anchor);
                  float sw = aAct.z * 0.62 * sin(phase + (side > 0.0 ? 3.1416 : 0.0));
                  float h = max(0.0, 0.92 - y);
                  p.z += sin(sw) * h - aAct.y * 0.34 * sin(clamp(y / 0.92, 0.0, 1.0) * 3.1416);
                  p.y += (1.0 - cos(sw)) * h * 0.55;
                }
              }
              p.x += k * (.025 * aWave.x - .95 * aPivot.z) * smoothstep(.16, .85, y) * (1.0 - smoothstep(1.0, 1.37, y));
              p.y -= k * 0.48 * aAct.y * min(y / 0.92, 1.0);
              float bend = 0.78 * aAct.y * up;
              float cb = cos(bend), sb = sin(bend);
              vec3 hip = vec3(0.0, 0.92 - 0.48 * aAct.y, 0.0) * k, r = p - hip;
              if (up > 0.0) p = hip + vec3(r.x, r.y * cb + r.z * sb, -r.y * sb + r.z * cb);
              // The neck finishes the turn. The flag and its whole arm turn
              // with the shoulder even above the level of the marshal's head.
              float neck = aMarshalRole.x > 1.5 ? 0.0 : smoothstep(1.49, 1.55, y);
              float tw = aAct.x * (0.42 * smoothstep(0.76, 1.18, y) + 0.58 * neck);
              float ct = cos(tw), st = sin(tw);
              p = vec3(p.x * ct + p.z * st, p.y, -p.x * st + p.z * ct);
              float cl = cos(aAct.w), sl = sin(aAct.w);
              return vec3(p.x, p.y * cl + p.z * sl, -p.y * sl + p.z * cl);
            }
            uniform float uWindTime;
            uniform float uMarshalPhase;
            varying float vMarshalIsCloth;
            varying vec2 vMFlagUv;
            varying float vMFlagFold;`,
          )
          .replace(
            "#include <beginnormal_vertex>",
            `#include <beginnormal_vertex>
            float mRole = aMarshalRole.x;
            float mSeed = aRhythm.x;
            float mClothFold = 0.5;
            if (mRole > 2.5) {
              float fu = aMarshalRole.z;
              float fv = aMarshalRole.w;
              float fFlex = fu * (0.35 + 0.65 * fu);
              float fp1 = uWindTime * 3.4 + uMarshalPhase * 0.72 - fu * 5.4 + mSeed;
              float fp2 = uWindTime * 5.6 + uMarshalPhase * 0.95 - fu * 9.8 + fv * 2.2 + mSeed * 1.4;
              float fDzDu = (-cos(fp1) * 5.4 * 0.11 - cos(fp2) * 9.8 * 0.032) * fFlex / 0.74;
              float fDzDv = (cos(fp2) * 2.2 * 0.032) * fFlex / 0.54;
              objectNormal = normalize(vec3(fDzDu, -fDzDv, 1.0));
              mClothFold = clamp(0.5 + fDzDu * 0.42, 0.0, 1.0);
            }
            if (mRole > 1.5) objectNormal = marshalArm(objectNormal, aMarshalRole.y, true);
            float mStride = aRhythm.y + mSeed;
            objectNormal = normalize(marshalPose(objectNormal, aMarshalRole.y, 1.0 - step(0.5, mRole), position.x, mStride, true));`,
          )
          .replace(
            "#include <begin_vertex>",
            `#include <begin_vertex>
            vMarshalIsCloth = step(2.5, mRole);
            vMFlagUv = aMarshalRole.zw;
            vMFlagFold = mClothFold;
            if (mRole > 2.5) {
              float fu = aMarshalRole.z;
              float fv = aMarshalRole.w;
              float fFlex = fu * (0.35 + 0.65 * fu);
              float fp1 = uWindTime * 3.4 + uMarshalPhase * 0.72 - fu * 5.4 + mSeed;
              float fp2 = uWindTime * 5.6 + uMarshalPhase * 0.95 - fu * 9.8 + fv * 2.2 + mSeed * 1.4;
              float disp = (sin(fp1) * 0.11 + sin(fp2) * 0.032) * fFlex;
              transformed.z += disp;
              transformed.y += cos(fp1 * 0.9) * 0.065 * fFlex - 0.055 * fFlex * fu;
              transformed.x += abs(disp) * 0.12 * fFlex;
            }
            if (mRole > 1.5) transformed = marshalArm(transformed, aMarshalRole.y, false);
            float breath = sin(uWindTime * (1.27 + .26 * fract(mSeed)) + mSeed);
            transformed.y += breath * .008 * smoothstep(.78, 1.21, aMarshalRole.y);
            transformed = marshalPose(transformed, aMarshalRole.y, 1.0 - step(0.5, mRole), position.x, mStride, false);`,
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            "#include <common>",
            `#include <common>
            uniform float uFlagMode;
            varying float vMarshalIsCloth;
            varying vec2 vMFlagUv;
            varying float vMFlagFold;`,
          )
          .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
            if (vMarshalIsCloth > 0.5) {
              vec3 fCol;
              if (uFlagMode < 0.5) {
                // Green clear-track flag
                fCol = vec3(0.05, 0.54, 0.18);
              } else if (uFlagMode < 1.5) {
                // Wet / Slippery Surface yellow-and-red vertical stripes
                float st = mod(floor(vMFlagUv.x * 6.0), 2.0);
                fCol = mix(vec3(0.92, 0.68, 0.04), vec3(0.78, 0.08, 0.05), st);
              } else if (uFlagMode < 2.5) {
                // Caution Yellow flag
                fCol = vec3(0.96, 0.76, 0.04);
              } else if (uFlagMode > 3.5) {
                fCol = vec3(0.70, 0.03, 0.03); // the race is stopped
              } else {
                // Checkered Finish flag (6x4 crisp checks)
                float chk = mod(floor(vMFlagUv.x * 6.0) + floor(vMFlagUv.y * 4.0), 2.0);
                fCol = mix(vec3(0.04, 0.045, 0.055), vec3(0.92, 0.94, 0.96), chk);
              }
              diffuseColor.rgb = fCol * (0.64 + 0.48 * vMFlagFold);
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

      const humanMarshals = new THREE.InstancedMesh(humanMarshalGeo, humanMarshalMat, marshalSites.length);
      humanMarshals.name = "Human flag marshals";
      humanMarshals.castShadow = true;
      humanMarshals.receiveShadow = true;
      humanMarshals.userData.skipProbe = true;
      const marshalAct = new THREE.InstancedBufferAttribute(new Float32Array(marshalSites.length * 4), 4);
      marshalAct.setUsage(THREE.DynamicDrawUsage);
      humanMarshalGeo.setAttribute("aAct", marshalAct);
      const rhythm = new THREE.InstancedBufferAttribute(new Float32Array(marshalSites.length * 2), 2);
      rhythm.setUsage(THREE.DynamicDrawUsage);
      humanMarshalGeo.setAttribute("aRhythm", rhythm);
      const wave = new THREE.InstancedBufferAttribute(new Float32Array(marshalSites.length * 4), 4);
      wave.setUsage(THREE.DynamicDrawUsage);
      humanMarshalGeo.setAttribute("aWave", wave);
      const pivot = new THREE.InstancedBufferAttribute(new Float32Array(marshalSites.length * 3), 3);
      pivot.setUsage(THREE.DynamicDrawUsage);
      humanMarshalGeo.setAttribute("aPivot", pivot);
      const marshalList = [];
      const hmPos = new THREE.Vector3();
      const hmXf = new THREE.Matrix4();
      marshalSites.forEach((site, idx) => {
        const p = v3(site.p);
        const ahead = v3(site.ahead);
        const across = v3(site.across);
        // Behind the barrier beside the light panel, a step further from the road than the panel itself
        hmPos.copy(p).addScaledVector(across, 0.45 * (site.away ?? 1)).addScaledVector(ahead, 1.5);
        const gy = typeof sampleGroundHeight === "function" ? sampleGroundHeight(hmPos.x, hmPos.z) : p.y;
        if (Number.isFinite(gy)) hmPos.y = gy - 0.02;
        hmXf.makeBasis(across, upY, ahead).setPosition(hmPos);
        humanMarshals.setMatrixAt(idx, hmXf);
        const seed = hmPos.x * 0.19 + hmPos.z * 0.23;
        rhythm.setXY(idx, seed, 0);
        marshalList.push({
          seed: seed - Math.floor(seed), strides: 0, heat: false,
          arm: 0, armV: 0, elbow: 0, pole: 0, sweep: 0, sweepV: 0,
          left: 0, right: 0, step: 0, from: 0, arc: 0, progress: 0,
          x: hmPos.x, y: hmPos.y, z: hmPos.z, ax: across.x, az: across.z, hx: ahead.x, hz: ahead.z,
          postX: p.x, postZ: p.z, dist: distToTrackXZ(hmPos.x, hmPos.z), road: towardTrackXZ(hmPos.x, hmPos.z, new THREE.Vector3()).normalize(),
          ox: 0, oz: 0, tx: 0, tz: 0, cx: 0, cz: 0, drawnX: hmPos.x, drawnZ: hmPos.z,
          yaw: 0, twist: 0, duck: 0, stride: 0, lean: 0, speed: 0, wait: 0, state: 0,
        });
      });
      flagMarshals = { mesh: humanMarshals, act: marshalAct, rhythm, wave, pivot, phase: 0, time: windUniform.value,
        list: marshalList, rest: Float32Array.from(humanMarshals.instanceMatrix.array) };
      humanMarshals.instanceMatrix.needsUpdate = true;
      humanMarshals.computeBoundingSphere();
      if (humanMarshals.boundingSphere) humanMarshals.boundingSphere.radius += 8.0;
      humanMarshals.userData.boundingSpherePad = 8.0;
      group.add(humanMarshals);
    }
  }

  // ------------------------------------------- Animated GPU-Vertex-Wave Flags, Pennants & Pit-Lane Windsock
  if (flagSites.length) {
    const poleGeo = new THREE.CylinderGeometry(0.022, 0.036, 1.0, 6);
    poleGeo.translate(0, 0.38, 0); // bottom -0.12 embeds into roof/ground; top +0.88
    const poleMesh = new THREE.InstancedMesh(poleGeo, zincMat, flagSites.length);
    poleMesh.name = "Circuit flagpoles";
    poleMesh.castShadow = false;
    poleMesh.userData.skipShadowCast = true;
    poleMesh.receiveShadow = true;

    const flagGeo = new THREE.PlaneGeometry(1.42, 0.78, 14, 6);
    flagGeo.translate(0.71, 0, 0); // hoist pinned cleanly at x = 0
    const flagMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: flagClothTexture(),
      roughness: 0.60,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    flagMat.customProgramCacheKey = () => "ApexWaveFlag2026_v1";
    flagMat.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = windUniform;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nuniform float uWindTime;\nvarying vec2 vFlagUv;\nvarying float vFlagWave;\nvarying float vFlagSlope;")
        .replace("#include <beginnormal_vertex>", `
          #include <beginnormal_vertex>
          float fPhaseN = 0.0;
          #ifdef USE_INSTANCING
            fPhaseN = instanceMatrix[3][0] * 0.17 + instanceMatrix[3][2] * 0.23;
          #endif
          float fFlexN = smoothstep(0.0, 0.95, uv.x);
          float fFlexSq = fFlexN * fFlexN;
          float dw1 = cos(uv.x * 6.4 - uWindTime * 3.1 + fPhaseN) * 6.4;
          float dw2 = cos(uv.x * 11.8 - uWindTime * 5.4 + uv.y * 2.2 + fPhaseN * 1.7) * 11.8 * 0.32;
          float dFlutDu = (dw1 + dw2) * 0.14 * fFlexSq / 1.42;
          float dFlutDv = cos(uv.x * 11.8 - uWindTime * 5.4 + uv.y * 2.2 + fPhaseN * 1.7) * 2.2 * 0.32 * 0.14 * fFlexSq / 0.78;
          objectNormal = normalize(vec3(-dFlutDu, -dFlutDv, 1.0));
        `)
        .replace("#include <begin_vertex>", `
          #include <begin_vertex>
          vFlagUv = uv;
          float w1 = sin(uv.x * 6.4 - uWindTime * 3.1 + fPhaseN);
          float w2 = sin(uv.x * 11.8 - uWindTime * 5.4 + uv.y * 2.2 + fPhaseN * 1.7) * 0.32;
          float flutter = (w1 + w2) * 0.14 * fFlexSq;
          vFlagWave = w1 * fFlexN;
          vFlagSlope = clamp(0.5 + dFlutDu * 0.38, 0.0, 1.0);
          transformed.z += flutter;
          transformed.y += (cos(uv.x * 6.4 - uWindTime * 3.1 + fPhaseN) * 0.090 + cos(uv.x * 11.8 - uWindTime * 5.4 + fPhaseN * 1.7) * 0.028) * fFlexSq - 0.11 * fFlexSq;
          transformed.x -= abs(flutter) * 0.16 * fFlexN;
        `);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vFlagUv;\nvarying float vFlagWave;\nvarying float vFlagSlope;")
        .replace("#include <color_fragment>", `
          #include <color_fragment>
          diffuseColor.rgb *= (0.62 + 0.50 * vFlagSlope);
        `)
        .replace("#include <lights_fragment_end>", `
          #include <lights_fragment_end>
          // Sunlit cloth sheen & translucent fabric fold glow
          float clothRim = pow(1.0 - abs(dot(normalize(vViewPosition), normal)), 2.2);
          float clothCrest = 0.5 + 0.5 * vFlagWave;
          float flagSun = clamp(dot(reflectedLight.directDiffuse, vec3(0.333)) * 2.4, 0.0, 1.0);
          reflectedLight.directDiffuse += material.diffuseColor * vec3(1.12, 1.04, 0.88) * (clothRim * 0.28 + clothCrest * 0.12) * flagSun;
        `);
      applyWorldAtmosphere?.(shader, {
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        wetSurface: true,
        cloudStrength: 0.55,
        farFadeStart: 155.0,
        farFadeEnd: 225.0,
      });
    };
    const flagMesh = new THREE.InstancedMesh(flagGeo, flagMat, flagSites.length);
    flagMesh.name = "Circuit waving flags";
    flagMesh.castShadow = false;
    flagMesh.userData.skipShadowCast = true;
    flagMesh.receiveShadow = true;

    const fm4 = new THREE.Matrix4(), fq = new THREE.Quaternion(), fs = new THREE.Vector3(), fp = new THREE.Vector3();
    const fc = new THREE.Color();
    // Shared prevailing cross-circuit breeze heading so all circuit flags stream coherently
    const windYaw = 0.62;
    fq.setFromAxisAngle(upY, windYaw);
    flagSites.forEach((site, idx) => {
      const siteP = v3(site.p);
      fm4.compose(siteP, fq, fs.set(1, site.poleH, 1));
      poleMesh.setMatrixAt(idx, fm4);
      fp.copy(siteP);
      fp.y += site.poleH * 0.88 - 0.44 * site.scale;
      fm4.compose(fp, fq, fs.set(site.scale, site.scale, site.scale));
      flagMesh.setMatrixAt(idx, fm4);
      flagMesh.setColorAt(idx, fc.setHex(site.colorHex));
      if (site.isGround) {
        const fCid = site.colliderId;
        if (fCid > 0) {
          addMovable(fCid, "flag_pole", {
            parts: [[poleMesh, idx], [flagMesh, idx]], foot: site.p,
            onLanded: (h) => { h.parts[1].flat = true; }, // the cloth lies down
            info: { type: "felled", color: site.colorHex, size: [0.12, site.poleH, 0.12] },
          });
        }
      }
    });
    poleMesh.instanceMatrix.needsUpdate = true;
    poleMesh.computeBoundingSphere();
    flagMesh.instanceMatrix.needsUpdate = true;
    if (flagMesh.instanceColor) flagMesh.instanceColor.needsUpdate = true;
    flagMesh.computeBoundingSphere();
    group.add(poleMesh, flagMesh);
  }

  if (pitWindsockSite) {
    const wsPos = v3(pitWindsockSite.p);
    const wsGroup = new THREE.Group();
    wsGroup.name = "Pit-lane windsock";
    wsGroup.position.copy(wsPos);
    wsGroup.rotation.y = 0.62; // aligned with prevailing circuit breeze

    // Grounded galvanized mast buried -0.35 m into terrain
    const wsPole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.032, 0.056, 6.2, 8).translate(0, 2.75, 0),
      archSteelLightMat,
    );
    wsPole.castShadow = false;
    wsPole.userData.skipShadowCast = true;
    wsPole.receiveShadow = true;
    wsGroup.add(wsPole);

    // Top swivel hoop bracket
    const wsRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.27, 0.018, 6, 14).rotateY(Math.PI / 2).translate(0.18, 5.58, 0),
      archSteelLightMat,
    );
    wsRing.castShadow = false;
    wsRing.userData.skipShadowCast = true;
    wsGroup.add(wsRing);

    // Tapered open-ended striped windsock cone animated on GPU by uWindTime
    const sockGeo = new THREE.CylinderGeometry(0.11, 0.27, 1.92, 14, 10, true);
    sockGeo.rotateZ(-Math.PI / 2); // mouth (radius 0.27) at x = -0.96, tail (0.11) at x = +0.96
    sockGeo.translate(1.14, 5.58, 0); // mouth sits cleanly at swivel hoop x = 0.18
    const sockMat = new THREE.MeshStandardMaterial({
      map: windsockTexture(),
      roughness: 0.62,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    sockMat.customProgramCacheKey = () => "ApexWindsock2026_v1";
    sockMat.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = windUniform;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nuniform float uWindTime;")
        .replace("#include <begin_vertex>", `
          #include <begin_vertex>
          float sAlong = clamp((transformed.x - 0.18) / 1.92, 0.0, 1.0);
          float sFlex = sAlong * sAlong;
          float gust = sin(uWindTime * 1.35) * 0.5 + 0.5;
          float droop = -(0.22 + 0.14 * (1.0 - gust)) * sFlex;
          float ripple = sin(sAlong * 8.2 - uWindTime * 4.2) * 0.072 * sFlex;
          float swayZ = (sin(uWindTime * 2.1 - sAlong * 4.6) * 0.12 + sin(sAlong * 11.5 - uWindTime * 5.8) * 0.036) * sFlex;
          transformed.y += droop + ripple;
          transformed.z += swayZ;
        `);
      applyWorldAtmosphere?.(shader, {
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        cloudStrength: 0.55,
        farFadeStart: 155.0,
        farFadeEnd: 225.0,
      });
    };
    const sockMesh = new THREE.Mesh(sockGeo, sockMat);
    sockMesh.castShadow = false;
    sockMesh.userData.skipShadowCast = true;
    sockMesh.receiveShadow = true;
    wsGroup.add(sockMesh);
    group.add(wsGroup);
    const wsCid = pitWindsockSite.colliderId;
    if (wsCid > 0) {
      addMovable(wsCid, "windsock", {
        object: wsGroup, foot: pitWindsockSite.p,
        info: { type: "felled", color: 0xee4c18, size: [0.35, 5.8, 0.35] },
      });
    }
  }

  prepare?.(group);
  yield 0.49;
  // ------------------------------------------- Conifers + Broadleaves + Desert Junipers & Sandstone Outcrops
  const toV3Entries = (arr) => arr.map((it) => ({ ...it, p: v3(it.p) }));
  const conifers = toV3Entries(layout.conifers);
  const broads = toV3Entries(layout.broads);
  const woodland = toV3Entries(layout.woodland);
  const woodlandBroad = toV3Entries(layout.woodlandBroad);
  const moabValleySage = toV3Entries(layout.moabValleySage);
  const boulders = toV3Entries(layout.boulders);
  const mesas = toV3Entries(layout.mesas);
  const talusBoulders = toV3Entries(layout.talusBoulders);
  // Desert plants keep their roots in the canyon floor as it is drawn
  if (canyon) {
    for (const list of [woodlandBroad, moabValleySage]) for (const b of list) {
      const hit = groundHit(b.p.x, b.p.z), under = hit ? hit.point.y : -Infinity;
      b.p.y += Math.max(under, drawnValleyY(b.p.x, b.p.z)) - Math.max(under, moabValleySurfaceY(b.p.x, b.p.z));
    }
  }

  /** The ground as it is drawn anywhere out to the ridges. */
  const drawnY = (x, z) => {
    const hit = groundHit(x, z), floor = drawnValleyY(x, z);
    return hit ? Math.max(hit.point.y, floor) : floor;
  };
  const landRand = groveRandom((baseSeed ^ 0x3ad8025f) >>> 0);

  // Moab/Sedona desert terracotta sandstone rock outcrops, canyon mesas & valley-floor talus scatter
  if (biome === "moab") {
    const kit = heroAssets?.gis?.rocks ?? null, plain = sandstoneRockGeometry(), rock = kit ? null : rockTexture();
    if (kit) plain.computeBoundingBox();
    const rockGeo = kit ? rockInBox(kit, "block", plain.boundingBox) : plain;
    const sandstone = (beds, relief) => {
    const rockMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: rock.map,
      normalMap: rock.normalMap,
      normalScale: new THREE.Vector2(relief, relief),
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.26,
    });
    rockMat.customProgramCacheKey = () => `ApexDesertSandstone2026_v6_${beds}_${groundY.toFixed(2)}`;
    rockMat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere?.(shader, {
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        cloudStrength: 0.66,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      });
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        // World-space horizontal Navajo red-rock bedding strata, ledge seams & vertical desert varnish
        #ifndef FLAT_SHADED
          vec3 rWorldN = normalize( ( vec4( normalize( vNormal ), 0.0 ) * viewMatrix ).xyz );
        #else
          vec3 rWorldN = vec3( 0.0, 0.45, 0.89 );
        #endif
        float rCliffMask = 1.0 - smoothstep( 0.42, 0.80, abs( rWorldN.y ) );
        float rTopMask = smoothstep( 0.56, 0.86, rWorldN.y );
        float rMacro = texture2D( map, vAtmoWorldPos.xz * 0.024 + vec2( 0.17, 0.43 ) ).r;
        float rMeso  = texture2D( map, vAtmoWorldPos.xz * 0.085 - vec2( 0.31, 0.19 ) ).r;
        float rRelY  = vAtmoWorldPos.y - uAtmoGroundY;
        // Beds thick and thin in no order: a slice through the noise, never a wave
        float rStrataCoord = rRelY + ( rMacro - 0.69 ) * ${(3.2 / Math.sqrt(beds)).toFixed(2)} + ( rMeso - 0.69 ) * 1.2;
        float rBed = texture2D( map, vec2( 0.37, rStrataCoord * ${(0.030 * beds).toFixed(4)} ) ).r, rThin = texture2D( map, vec2( 0.71, rStrataCoord * ${(0.115 * beds).toFixed(4)} ) ).r;
        float rStrataBand  = smoothstep( 0.60, 0.80, rBed );
        float rMarkerBed   = smoothstep( 0.80, 0.90, rThin );
        float rLedgeSeam   = 1.0 - smoothstep( 0.50, 0.60, rThin );
        vec3 rBandTint = mix( vec3( 0.62, 0.46, 0.40 ), vec3( 1.14, 0.96, 0.84 ), rStrataBand );
        rBandTint = mix( rBandTint, vec3( 1.24, 1.12, 0.92 ), rMarkerBed * 0.52 );
        rBandTint *= ( 1.0 - 0.36 * rLedgeSeam * ( 0.45 + 0.55 * rCliffMask ) );
        float rVarnishTex = texture2D( map, vec2( ( vAtmoWorldPos.x + vAtmoWorldPos.z ) * 0.16, rRelY * 0.022 ) ).r;
        float rVarnish = smoothstep( 0.58, 0.82, rVarnishTex ) * rCliffMask;
        rBandTint *= ( 1.0 - 0.44 * rVarnish );
        vec3 rCapTint = mix( vec3( 1.06, 0.96, 0.82 ), vec3( 1.18, 1.08, 0.90 ), rMeso );
        diffuseColor.rgb *= mix( rBandTint, rCapTint, rTopMask * ${beds < 1 ? "0.90" : "0.62"} );
        ${beds < 1 ? `// Tall faces: smooth stone split by upright joints; the crumbly grain of the loose blocks stays faint
        vec2 rWall = vMapUv * 13.333; // metres round the body, metres up its side
        float rGrain = texture2D( map, vMapUv ).r;
        diffuseColor.rgb *= mix( 1.0, 0.69 / max( rGrain, 0.2 ), 0.72 );
        vec2 rJointAt = vec2( rWall.x / 120.0, rWall.y / 700.0 );
        float rJoint = textureLod( map, rJointAt, 3.4 ).r, rJointNext = textureLod( map, rJointAt + vec2( 0.0055, 0.0 ), 3.4 ).r;
        float rSplit = textureLod( map, vec2( rWall.x / 31.0 + 0.37, rWall.y / 260.0 ), 3.2 ).r;
        float rWide = 0.012 + fwidth( rJoint ), rSplitWide = 0.010 + fwidth( rSplit );
        float rCrack = ( 1.0 - smoothstep( 0.0, rWide, abs( rJoint - 0.69 ) ) ) * 0.40 * 0.012 / rWide
          + ( 1.0 - smoothstep( 0.0, rSplitWide, abs( rSplit - 0.66 ) ) ) * 0.30 * 0.010 / rSplitWide;
        diffuseColor.rgb *= ( 1.0 - rCrack * rCliffMask ) * mix( 1.0, 0.72 + 0.41 * smoothstep( 0.45, 0.9, rJoint ), rCliffMask );
        vec3 rTilt = ( normalize( cross( vec3( 0.0, 1.0, 0.0 ), rWorldN ) + vec3( 1e-4 ) ) * ( rJoint - rJointNext ) * 20.0 + vec3( 0.0, ( rBed - 0.69 ) * 0.5 - rLedgeSeam * 0.35, 0.0 ) ) * rCliffMask;` : "vec3 rTilt = vec3( 0.0 );"}
        // The same stone as in the walls on the horizon: buff with a little red in it
        diffuseColor.rgb = mix( diffuseColor.rgb, dot( diffuseColor.rgb, vec3( 0.30, 0.55, 0.15 ) ) * vec3( 1.98, 1.32, 0.95 ), 0.66 );
        diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.52, 0.47, 0.44 ) * dot( diffuseColor.rgb, vec3( 0.36, 0.48, 0.16 ) ), 0.72 * uNightDarken );`,
      );
      shader.fragmentShader = shader.fragmentShader.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
        normal = normalize( normal + ( viewMatrix * vec4( rTilt, 0.0 ) ).xyz );`);
      shader.vertexShader = shader.vertexShader.replace("#include <fog_vertex>", `#include <fog_vertex>
        #ifdef USE_FOG
          vFogDepth *= 1.0 - 0.56 * smoothstep( 3.0, 34.0, vAtmoWorldPos.y - ${groundY.toFixed(2)} );
        #endif`);
    };
    return rockMat;
    };
    const rockMat = kit ? rockMaterial(kit, groundY) : sandstone(1, 1.25);
    const rockHues = (kit ? [0xffffff, 0xf0e4dc, 0xfff4e6, 0xe2d2c8, 0xfffaf2] : [0xb45232, 0x9e4228, 0xc66840, 0x8d3a24, 0xbe7a52]).map((h) => new THREE.Color(h));
    const m4r = new THREE.Matrix4(), qr = new THREE.Quaternion(), eur = new THREE.Euler();
    const sr = new THREE.Vector3(), cr = new THREE.Color();

    if (formations.length) {
      const shown = kit ? standing(formations) : formations;
      if (kit) group.add(buildRocks({ kit, formations: shown, material: rockMat, groundAt: drawnY, noise: land.noise }));
      else buildRockWalls(group, formations, sandstone(0.30, 0.34), drawnY, land.noise);
      // Fallen blocks where no car comes: coarser ones, and no collider
      const farRocks = [];
      for (const f of shown) {
        if (f.gap <= 90) continue;
        for (let j = 0, m = Math.round((f.hx + f.hz) / 3); j < m; j++) {
          const a = landRand() * Math.PI * 2, size = 0.9 + landRand() * landRand() * 3.4, u = Math.cos(a), w = Math.sin(a);
          const out = 1 / Math.max(Math.abs(u) / (f.hx + 2), Math.abs(w) / (f.hz + 2)) + size * 0.8 + landRand() * landRand() * 16;
          const x = f.x + (Math.cos(f.yaw) * u + Math.sin(f.yaw) * w) * out, z = f.z + (-Math.sin(f.yaw) * u + Math.cos(f.yaw) * w) * out;
          if (landTint.gap(x, z) < 99 || land.nearPath(x, z, 3 + size) || !layout.clearOfBuildings(x, z, size)) continue;
          const sy = size * (0.8 + landRand() * 0.5);
          farRocks.push({ x, y: drawnY(x, z) - sy * 0.08, z, size, sy, rot: landRand() * Math.PI * 2, hue: landRand() });
        }
      }
      if (farRocks.length) {
        const mesh = new THREE.InstancedMesh(kit ? rockInBox(kit, "block", plain.boundingBox, 1) : sandstoneRockGeometry(1), rockMat, farRocks.length);
        mesh.name = "Far fallen blocks";
        mesh.receiveShadow = true;
        mesh.userData.skipShadowCast = true;
        farRocks.forEach((b, i) => {
          qr.setFromEuler(eur.set(0, b.rot, 0));
          mesh.setMatrixAt(i, m4r.compose(new THREE.Vector3(b.x, b.y, b.z), qr, sr.set(b.size, b.sy, b.size * 0.9)));
          mesh.setColorAt(i, cr.copy(rockHues[Math.floor(b.hue * rockHues.length)]).multiplyScalar(0.86 + 0.26 * ((b.hue * 17) % 1)));
        });
        addSpatialInstances(group, mesh, 420);
      }
    }

    if (boulders.length) {
      const rockMesh = new THREE.InstancedMesh(rockGeo, rockMat, boulders.length);
      rockMesh.name = "Desert sandstone outcrops";
      rockMesh.castShadow = true;
      rockMesh.receiveShadow = true;
      boulders.forEach((b, idx) => {
        qr.setFromEuler(eur.set(b.tiltX, b.rot, b.tiltZ, "ZXY"));
        sr.set(b.sx, b.sy, b.sz);
        rockMesh.setMatrixAt(idx, m4r.compose(b.p, qr, sr));
        cr.copy(rockHues[Math.floor(b.hue * rockHues.length)]);
        cr.multiplyScalar(0.86 + 0.26 * ((b.hue * 17) % 1));
        rockMesh.setColorAt(idx, cr);
      });
      rockMesh.instanceMatrix.needsUpdate = true;
      if (rockMesh.instanceColor) rockMesh.instanceColor.needsUpdate = true;
      rockMesh.computeBoundingSphere();
      addSpatialInstances(group, rockMesh, 180);
    }

    if (mesas.length && kit) {
      const stones = mesas.map((b, i) => ({
        kind: ["butte", "ledge", "butte", "dome"][i % 4], x: b.p.x, z: b.p.z, yaw: b.rot, hx: b.sx * 1.06, hz: b.sz * 1.06, h: b.sy * 1.42, lo: b.p.y + b.sy * 0.2, hi: b.p.y + b.sy * 0.2,
        gap: landTint.gap(b.p.x, b.p.z) < 60 ? 121 : 400, seed: Math.floor(b.hue * 1e9), bodies: [],
      }));
      group.add(buildRocks({ kit, formations: stones, material: rockMat, groundAt: drawnY, noise: land.noise }));
    } else if (mesas.length) {
      const mesaGeo = sandstoneMesaGeometry();
      const mesaHues = [0x8e381e, 0x7b2d17, 0x9c4526, 0x6e2715, 0x924d30].map((h) => new THREE.Color(h));
      const mesaMesh = new THREE.InstancedMesh(mesaGeo, rockMat, mesas.length);
      mesaMesh.name = "Canyon mesas";
      mesaMesh.castShadow = true;
      mesaMesh.receiveShadow = true;
      mesas.forEach((b, idx) => {
        qr.setFromEuler(eur.set(b.tiltX, b.rot, b.tiltZ, "ZXY"));
        sr.set(b.sx, b.sy, b.sz);
        mesaMesh.setMatrixAt(idx, m4r.compose(b.p, qr, sr));
        cr.copy(mesaHues[Math.floor(b.hue * mesaHues.length)]);
        cr.multiplyScalar(0.88 + 0.24 * ((b.hue * 19) % 1));
        mesaMesh.setColorAt(idx, cr);
      });
      mesaMesh.instanceMatrix.needsUpdate = true;
      if (mesaMesh.instanceColor) mesaMesh.instanceColor.needsUpdate = true;
      mesaMesh.computeBoundingSphere();
      addSpatialInstances(group, mesaMesh, 440);
    }

    if (talusBoulders.length) {
      const talusMesh = new THREE.InstancedMesh(rockGeo, rockMat, talusBoulders.length);
      talusMesh.name = "Canyon talus";
      talusMesh.castShadow = true;
      talusMesh.receiveShadow = true;
      talusBoulders.forEach((b, idx) => {
        qr.setFromEuler(eur.set(b.tiltX, b.rot, b.tiltZ, "ZXY"));
        sr.set(b.sx, b.sy, b.sz);
        talusMesh.setMatrixAt(idx, m4r.compose(b.p, qr, sr));
        cr.copy(rockHues[Math.floor(b.hue * rockHues.length)]);
        cr.multiplyScalar(0.86 + 0.26 * ((b.hue * 17) % 1));
        talusMesh.setColorAt(idx, cr);
      });
      talusMesh.instanceMatrix.needsUpdate = true;
      if (talusMesh.instanceColor) talusMesh.instanceColor.needsUpdate = true;
      talusMesh.computeBoundingSphere();
      addSpatialInstances(group, talusMesh, 420);
    }
  }

  const m4t = new THREE.Matrix4();
  const forest = createForest({
    textures: heroAssets?.trees ?? null, atmosphere: applyWorldAtmosphere, wind: windUniform, wet: WORLD_ATMO.uWetness,
  });
  const woods = { spruce: [], leafy: [] };

  // Beyond the reach of cars the browser alone carries the woods on, over the land's edge and up the hills
  const landScrub = [];
  {
    const dry = biome === "moab", spruce = [], leafy = [];
    const rim = maxR + layout.gisRInOffset, rOut = maxR + (dry ? 330 : 222);
    const add = (x, z, isBroad, scale, tall) => {
      (isBroad ? leafy : spruce).push({ x, y: drawnY(x, z) - 0.12 * scale, z, scale, tall, rot: landRand() * Math.PI * 2, tint: landRand() });
    };
    const free = (x, z, r) => landTint.gap(x, z) > 87 && !land.nearPath(x, z, 5) && !land.inSight(x, z, 2) && layout.clearOfBuildings(x, z, r);
    const CELL = dry ? 15 : 11.5;
    for (let gz = cz - rOut; gz < cz + rOut; gz += CELL) {
      for (let gx = cx - rOut; gx < cx + rOut; gx += CELL) {
        const roll = landRand(), x = gx + landRand() * CELL, z = gz + landRand() * CELL, grown = landRand();
        const r = Math.hypot(x - cx, z - cz);
        if (r > rOut) continue;
        const wood = dry ? 0.26 * step01(0.36, 0.64, land.noise(x + 260, z - 90, 95)) + 0.03 : land.woodShare(x, z), share = wood;
        if (roll > 0.014 + share * 0.93 * (land.street ? 0.8 : 1) || !free(x, z, 3.5)) continue;
        const isBroad = dry || landRand() < land.broadShare(x, z, share);
        const scale = dry ? 0.42 + grown * 0.5 : 0.78 + share * 0.42 + grown * (0.55 + 0.4 * share);
        add(x, z, isBroad, scale, dry ? 0.58 + grown * 0.2 : 0.92 + landRand() * 0.28);
      }
    }
    if (!dry) {
      // Hedgerows on some field boundaries, and trees beside the service roads
      if (!land.street) {
        fields.hedges(cx, cz, rim, 6.5, 0.34, (x, z) => {
          if (Math.hypot(x - cx, z - cz) > rim || landRand() < 0.16 || land.woodShare(x, z) > 0.3 || !free(x, z, 3)) return;
          const size = landRand();
          add(x + (landRand() - 0.5) * 1.6, z + (landRand() - 0.5) * 1.6, true, size < 0.8 ? 0.34 + size * 0.34 : 0.9 + size * 0.4, 0.86);
        });
      }
      for (const line of paths) {
        let left = 0;
        for (let j = 1; j < line.length; j++) {
          const [ax, az] = line[j - 1], [bx, bz] = line[j], len = Math.hypot(bx - ax, bz - az) || 1;
          for (left += len; left > 12; left -= 12) {
            const u = 1 - left / len, x = ax + (bx - ax) * u, z = az + (bz - az) * u;
            if (u < 0 || land.noise(x, z, 150) < (land.street ? 0.40 : 0.58)) continue;
            const s = 6.4, px = x - ((bz - az) / len) * s, pz = z + ((bx - ax) / len) * s;
            if (free(px, pz, 2.5)) add(px, pz, true, 1.02 + landRand() * 0.22, 0.98);
          }
        }
      }
    }
    woods.spruce = spruce;
    woods.leafy = leafy;

    // Sage, rabbitbrush and dead bunchgrass in clumps over the desert floor
    if (dry && track.ext?.terrain) {
      for (let tries = 0; tries < 9000 && landScrub.length < 2600; tries++) {
        const c = track.center[Math.floor(landRand() * n)], a = landRand() * Math.PI * 2, reach = 12 + 150 * landRand();
        const x = c[0] + Math.cos(a) * reach, z = c[2] + Math.sin(a) * reach;
        if (landRand() > 0.10 + 0.9 * step01(0.42, 0.68, land.noise(x + 260, z - 90, 95) * 0.6 + land.noise(x, z, 31) * 0.4)) continue;
        for (let j = 0, m = 2 + Math.floor(landRand() * 4); j < m; j++) {
          const b = landRand() * Math.PI * 2, d = landRand() * 3.4, px = x + Math.cos(b) * d, pz = z + Math.sin(b) * d;
          if (!layout.clearOfTrack(px, pz, 8.8) || !layout.clearOfBuildings(px, pz, 1) || !layout.clearOfProps(px, pz, 1.3) || land.nearPath(px, pz, 3) || tramped(px, pz)) continue;
          landScrub.push(new THREE.Vector3(px, drawnY(px, pz) - 0.08, pz));
        }
      }
    }
  }

  // ------------------------------------------- Farms, field fences, hay, and the footings of what stands on a slope
  {
    const S = solidBuilder(), solidMat = wireAtmo(new THREE.MeshStandardMaterial({
      color: 0xffffff, vertexColors: true, roughness: 0.92, metalness: 0.0, envMapIntensity: 0.32,
    }), "ApexFarm2026_v1");
    for (const f of farms) buildFarm(S, f, biome, drawnY);
    const far = (x, z) => landTint.gap(x, z) > 95;
    const flat = { x: 0, z: 0, yaw: 0 };
    // Fences run beside the service roads where the land is open
    for (const line of paths) {
      for (let j = 1; j < line.length; j++) {
        const [ax, az] = line[j - 1], [bx, bz] = line[j], len = Math.hypot(bx - ax, bz - az) || 1, mx = (ax + bx) / 2, mz = (az + bz) / 2;
        if (S.count() > 26000 || !far(ax, az) || !far(bx, bz) || land.noise(mx + 700, mz, 170) < 0.5 || land.woodShare(mx, mz) > 0.6) continue;
        const ox = ((bz - az) / len) * 4.2, oz = (-(bx - ax) / len) * 4.2;
        if (layout.clearOfBuildings(mx + ox, mz + oz, 3) && !land.nearPath(mx + ox, mz + oz, 3)) fenceLine(S, flat, ax + ox, az + oz, bx + ox, bz + oz, drawnY);
      }
    }
    if (biome !== "moab" && !land.street) {
      // Round bales on the mown fields
      for (let tries = 0, bales = 0; tries < 900 && bales < 90; tries++) {
        const a = landRand() * Math.PI * 2, r = Math.sqrt(landRand()) * (maxR + 110), x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r, plot = fields.field(x, z);
        if (plot.kind > 0.15 || plot.edge < 9 || !far(x, z) || land.woodShare(x, z) > 0.02 || land.nearPath(x, z, 6) || !layout.clearOfBuildings(x, z, 4)) continue;
        S.at(x, drawnY(x, z) - 0.08, z, landRand() * 3).drum(0, 0, 0, 0.72, 1.25, 0xb59a5a, 10, true, 0xa58a4c);
        bales++;
      }
    }
    // Giant screens stand on a concrete raft that reaches the lowest ground under them
    for (const j of layout.raceDaySites?.jumbotrons ?? []) {
      let low = j.pos[1];
      const c = Math.cos(j.yaw), s = Math.sin(j.yaw);
      for (const u of [-4.6, -2.3, 0, 2.3, 4.6]) for (const w of [-1.3, 0, 1.3]) low = Math.min(low, sampleGroundHeight(j.pos[0] + c * u + s * w, j.pos[2] - s * u + c * w));
      const deep = j.pos[1] - low + 0.35;
      S.at(j.pos[0], j.pos[1] + 0.03, j.pos[2], j.yaw).box(0, -deep, 0, 9.2, deep, 2.6, 0x8d9094);
    }
    if (S.count()) group.add(S.mesh(solidMat, "Farms, fences and footings"));
  }

  // Project a soft contact patch onto each trunk's supporting triangle. This
  // persists beyond the dynamic shadow camera and keeps the tree rooted on slopes.
  const trees = conifers.concat(broads);
  if (trees.length) {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d");
    const gradient = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, "rgba(0,0,0,.70)");
    gradient.addColorStop(0.3, "rgba(0,0,0,.36)");
    gradient.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = gradient;
    g.fillRect(0, 0, 64, 64);
    const shade = new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    const patches = new THREE.InstancedMesh(new THREE.PlaneGeometry(2.6, 2.6), shade, trees.length);
    trees.forEach(({ p, slopeX, slopeZ, scale }, k) => {
      m4t.set(scale, 0, 0, p.x, scale * slopeX, -scale * slopeZ, 1, p.y + 0.012,
        0, -scale, 0, p.z, 0, 0, 0, 1);
      patches.setMatrixAt(k, m4t);
    });
    patches.instanceMatrix.needsUpdate = true;
    patches.computeBoundingSphere();
    group.add(patches);
  }

  prepare?.(group);
  yield 0.55;
  const grown = plantForest(forest, {
    track, layout: { ...layout, solidTrees: { conifers, broads, woodland, woodlandBroad, sage: moabValleySage } }, biome, seed: forestSeed,
    woods, scrub: landScrub, solid: solidTrees, y: drawnY, gap: landTint.gap, free: (x, z) => !tramped(x, z) && (!layout.city || layout.clearOfTrack(x, z, 17.5)), // the pavement of a town is clean
  });
  yield 0.63;
  turf.shade(forest.crowns(120, landTint.gap));

  yield 0.67;
  // ------------------------------------------- Collision-Aligned Barriers (v2) / Heuristics (v1)
  // Realistic vulcanized charcoal-black tire rubber PBR (zero bright plastic red/white donuts!)
  const tireMaps = tireRubberPBRMaps();
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: tireMaps.map,
    normalMap: tireMaps.normalMap,
    normalScale: new THREE.Vector2(0.72, 0.72),
    roughnessMap: tireMaps.roughnessMap,
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.03,
    envMapIntensity: 0.42,
  });
  tireMat.customProgramCacheKey = () => "ApexTireRubber2026_v1";
  tireMat.onBeforeCompile = (shader) => {
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      wetSurface: true,
      cloudStrength: 0.62,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
  };

  // Helper: find approximate vector from world point toward nearest track centerline sample

  if (props) {
    // Type 0: Ribbed Tire Wall Stacks (exact pr.pos, pr.yaw, pr.half collision bounds!)
    // + Continuous Grounded Conveyor-Belt Front Fascia Strip with weathered red/white stripes & rub marks
    const items = [];
    const walls = props.concat(layout.tyreRows ?? []); // the track's own, then the blocks before the gantry and the pits
    for (let propIdx = 0; propIdx < walls.length; propIdx++) {
      const pr = walls[propIdx];
      if (pr.type !== 0) continue;
      const [hx, hy, hz] = pr.half;
      const alongX = hx >= hz;
      const halfLong = Math.max(alongX ? hx : hz, 0.05);
      const r = Math.max(0.05, Math.min(hx, hz));
      const cols = Math.max(1, Math.min(96, Math.round(halfLong / r)));
      const rLong = halfLong / cols;
      const levels = Math.max(1, Math.min(8, Math.round((2 * hy) / 0.55)));
      const levelH = Math.max(0.1, (2 * hy) / levels);
      items.push({ propIdx, pr, alongX, halfLong, r, cols, rLong, levels, levelH });
    }
    if (items.length) {
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
      const dir = new THREE.Vector3(), sideDir = new THREE.Vector3(), p = new THREE.Vector3(), s = new THREE.Vector3();
      const toTrack = new THREE.Vector3();
      const fPos = [], fUv = [], fIdx = [];
      const stackRecords = [];
      const tyres = []; // one per drawn tyre: { propIdx, col, lev, maxLev, x, y, z, radius, height, colorHex, turn }
      const columns = [];
      const rubberTones = [0xd6d8de, 0xc3c6cd, 0xcecac4, 0xb9bdc5];

      for (const it of items) {
        const { pr } = it;
        const [hx, hy, hz] = pr.half;
        q.setFromAxisAngle(upY, pr.yaw);
        dir.set(it.alongX ? 1 : 0, 0, it.alongX ? 0 : 1).applyQuaternion(q);
        sideDir.set(-dir.z, 0, dir.x);
        const bottomY = pr.pos[1] - hy, topY = pr.pos[1] + hy;
        const colBots = new Float32Array(it.cols);
        for (let c = 0; c < it.cols; c++) {
          p.set(pr.pos[0], 0, pr.pos[2]).addScaledVector(dir, -it.halfLong + (2 * c + 1) * it.rLong);
          let lowest = bottomY;
          for (const off of [0, -it.r * 0.85, it.r * 0.85]) {
            const hit = groundHit(p.x + sideDir.x * off, p.z + sideDir.z * off);
            if (hit && hit.point.y < lowest) lowest = hit.point.y;
          }
          colBots[c] = Math.min(bottomY, lowest - 0.06);
        }

        // Real tyres (0.33 to 0.36 m radius) fill the box in columns. Each column stands on its own ground
        // and ends at the height the physics knows.
        const nx = Math.max(1, Math.floor((2 * hx + 0.12) / 0.69)), nz = Math.max(1, Math.floor((2 * hz + 0.12) / 0.69));
        const px = Math.min(0.74, (2 * hx) / nx), pz = Math.min(0.74, (2 * hz) / nz);
        const radius = Math.min(0.355, Math.max(0.33, Math.min(px, pz) * 0.5 - 0.004));
        const ca = Math.cos(pr.yaw), sa = Math.sin(pr.yaw);
        for (let ix = 0; ix < nx; ix++) {
          for (let iz = 0; iz < nz; iz++) {
            const lx = (ix + 0.5 - nx / 2) * px, lz = (iz + 0.5 - nz / 2) * pz;
            const x = pr.pos[0] + ca * lx + sa * lz, z = pr.pos[2] - sa * lx + ca * lz;
            const hit = groundHit(x, z);
            const bot = Math.min(bottomY, (hit ? hit.point.y : bottomY) - 0.05);
            const levels = Math.max(1, Math.min(9, Math.round((topY - bot) / 0.28)));
            const height = (topY - bot) / levels;
            const col = { x, z, bot, topY, radius, levels, tyres: [], chunk: null, far: null };
            columns.push(col);
            for (let lev = 0; lev < levels; lev++) {
              const k = ix * 7 + iz * 13 + lev * 5 + it.propIdx * 3;
              tyres.push({
                propIdx: it.propIdx, col, lev, maxLev: levels, radius, height,
                x: x + Math.sin(k * 12.9) * 0.014, y: bot + (lev + 0.5) * height, z: z + Math.sin(k * 7.3) * 0.014,
                colorHex: rubberTones[k & 3], turn: k * 1.37,
              });
            }
          }
        }
        const toTrk = towardTrackXZ(pr.pos[0], pr.pos[2], toTrack).clone().normalize();
        stackRecords.push({
          it,
          pr,
          x: pr.pos[0],
          z: pr.pos[2],
          r: Math.max(it.r, it.rLong),
          colBots,
          minBotY: Math.min(...colBots),
          topY,
          toTrk,
          isSquare: Math.abs(pr.half[0] - pr.half[2]) <= 0.05 && it.cols === 1,
        });
      }

      // Group contiguous square tire-wall stacks into curved corner runs so the red/white
      // TecPro / conveyor-belt front fascia wraps cleanly IN FRONT of the tire wall with ZERO overlap!
      const emitFasciaStrip = (pts, runStacks) => {
        if (pts.length < 2) return;
        // Guarantee every fascia vertex stays cleanly in front of ALL tire stacks in this run (>= r + 0.065 m)
        for (let i = 0; i < pts.length; i++) {
          const pt = pts[i];
          for (let pass = 0; pass < 2; pass++) {
            for (let si = 0; si < runStacks.length; si++) {
              const st = runStacks[si];
              const dx = pt.x - st.x;
              const dz = pt.z - st.z;
              const dist = Math.hypot(dx, dz);
              const minR = st.r + 0.075;
              if (dist < minR) {
                if (dist > 1e-4) {
                  const push = (minR - dist) / dist;
                  pt.x += dx * push;
                  pt.z += dz * push;
                } else {
                  pt.x += st.toTrk.x * minR;
                  pt.z += st.toTrk.z * minR;
                }
              }
            }
          }
        }
        const baseV = fPos.length / 3;
        let uAcc = 0, long = 0;
        const own = Math.ceil(baseV / 4); // whole pictures: every wall has weather and marks of its own
        for (let i = 1; i < pts.length; i++) long += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
        // No name is cut off at the end of a wall: the belt is whole lengths of 4.2 m, the last one with or without its
        // white end, pulled a little longer or shorter. A wall too short for the name gets the white length alone
        const panels = [3, 4].map((k) => k + 4 * Math.max(0, Math.round((long / 1.05 - k) / 4))).sort((a, b) => Math.abs(a * 1.05 - long) - Math.abs(b * 1.05 - long))[0];
        const named = long > 2.5, span = named ? panels / 4 : 0.24, lead = named ? 0 : 0.755;
        let windSum = 0;
        for (let i = 0; i < pts.length; i++) {
          const pt = pts[i];
          if (i > 0) { uAcc += Math.hypot(pt.x - pts[i - 1].x, pt.z - pts[i - 1].z); drawnFronts.push(pts[i - 1].x, pts[i - 1].z, pt.x, pt.z); }
          if (i < pts.length - 1) {
            const tx = pts[i + 1].x - pt.x;
            const tz = pts[i + 1].z - pt.z;
            // (-tz, tx) is cross(tan, up); positive dot with track-facing normal means (b0,b1,t0) faces track
            windSum += (-tz) * pt.nx + tx * pt.nz;
          }
          const fHit = groundHit(pt.x, pt.z);
          const beltBotY = Math.min(pt.botY, fHit ? fHit.point.y - 0.06 : pt.botY);
          // The belt hangs from its bolts: its upper edge is never a ruled line
          const hang = 0.03 + 0.018 * (1 + Math.sin(uAcc * 1.9 + own * 2.4)) + 0.008 * Math.sin(uAcc * 5.3 + own);
          const beltTopY = Math.max(pt.topY - hang, fHit ? fHit.point.y + 0.16 : pt.topY - hang);
          const uCoord = own + lead + (uAcc / long) * span;
          fPos.push(pt.x, beltBotY, pt.z, pt.x, beltTopY, pt.z);
          fUv.push(uCoord, 0.0, uCoord, 1.0);
        }
        const flipWinding = windSum < 0;
        // The name on the belt reads from the road: where the strip runs from right to left, so does its picture
        if (flipWinding) for (let i = baseV * 2; i < fUv.length; i += 2) fUv[i] = 2 * (own + lead) + span - fUv[i];
        for (let i = 0; i < pts.length - 1; i++) {
          const b0 = baseV + i * 2;
          const t0 = b0 + 1;
          const b1 = b0 + 2;
          const t1 = b0 + 3;
          if (!flipWinding) fIdx.push(b0, b1, t0, b1, t1, t0);
          else fIdx.push(b0, t0, b1, b1, t0, t1);
        }
      };

      // A block on its own: the belt goes round three sides, open at the back
      const wrapBelt = (rec) => {
        const { pr } = rec, [fx, fz] = pr.face, c = Math.cos(pr.yaw), si = Math.sin(pr.yaw), away = Math.abs(fx * c - fz * si) > 0.5;
        const deep = (away ? pr.half[0] : pr.half[2]) + 0.095, wide = (away ? pr.half[2] : pr.half[0]) + 0.095, sx = -fz, sz = fx;
        const strip = (ax, az, bx, bz, nx, nz) => {
          const pts = [], steps = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 1.4));
          for (let k = 0; k <= steps; k++) pts.push({ x: ax + ((bx - ax) * k) / steps, z: az + ((bz - az) * k) / steps, nx, nz, botY: rec.minBotY, topY: rec.topY });
          emitFasciaStrip(pts, []);
        };
        const at = (d, w) => [pr.pos[0] + fx * d + sx * w, pr.pos[2] + fz * d + sz * w], [l0, l1] = [at(-deep * 0.9, -wide), at(deep, -wide)], [r1, r0] = [at(deep, wide), at(-deep * 0.9, wide)];
        strip(...l0, ...l1, -sx, -sz); strip(...l1, ...r1, fx, fz); strip(...r1, ...r0, sx, sz);
      };
      const squareRuns = [];
      let curRun = [];
      for (const rec of stackRecords) {
        if (rec.pr.face) {
          if (curRun.length) { squareRuns.push(curRun); curRun = []; }
          wrapBelt(rec);
          continue;
        }
        if (!rec.isSquare) {
          if (curRun.length) { squareRuns.push(curRun); curRun = []; }
          // Non-square multi-column prop: orient front face strictly toward track
          const { it, pr } = rec;
          q.setFromAxisAngle(upY, pr.yaw);
          dir.set(it.alongX ? 1 : 0, 0, it.alongX ? 0 : 1).applyQuaternion(q);
          sideDir.set(-dir.z, 0, dir.x);
          const fSign = rec.toTrk.dot(sideDir) >= 0 ? 1 : -1;
          const nx = sideDir.x * fSign, nz = sideDir.z * fSign;
          const frontOff = it.r + 0.095;
          const steps = Math.max(2, it.cols * 2);
          const pts = [];
          for (let st = 0; st <= steps; st++) {
            const frac = st / steps;
            const dAlong = -it.halfLong + frac * (2 * it.halfLong);
            const colIdx = Math.min(it.cols - 1, Math.floor(st / 2));
            pts.push({
              x: pr.pos[0] + dir.x * dAlong + nx * frontOff,
              z: pr.pos[2] + dir.z * dAlong + nz * frontOff,
              nx, nz,
              botY: rec.colBots[colIdx],
              topY: rec.topY,
            });
          }
          emitFasciaStrip(pts, [rec]);
          continue;
        }
        if (curRun.length) {
          const prev = curRun[curRun.length - 1];
          const dXZ = Math.hypot(rec.x - prev.x, rec.z - prev.z);
          if (dXZ > 4.5 || rec.toTrk.dot(prev.toTrk) < 0.25) {
            squareRuns.push(curRun);
            curRun = [];
          }
        }
        curRun.push(rec);
      }
      if (curRun.length) squareRuns.push(curRun);

      for (const run of squareRuns) {
        const M = run.length;
        const tans = [];
        const nrms = [];
        for (let m = 0; m < M; m++) {
          let tx, tz;
          if (M === 1) {
            // Single isolated stack: tangent perpendicular to track vector
            tx = -run[0].toTrk.z;
            tz = run[0].toTrk.x;
          } else {
            const pA = run[Math.max(0, m - 1)];
            const pB = run[Math.min(M - 1, m + 1)];
            tx = pB.x - pA.x;
            tz = pB.z - pA.z;
          }
          const tLen = Math.hypot(tx, tz) || 1;
          tx /= tLen; tz /= tLen;
          let nx = -tz, nz = tx;
          if (nx * run[m].toTrk.x + nz * run[m].toTrk.z < 0) {
            nx = -nx; nz = -nz;
          }
          tans.push({ x: tx, z: tz });
          nrms.push({ x: nx, z: nz });
        }
        const pts = [];
        const frontPad = 0.095;
        // Start cap extension cleanly framing first stack front
        {
          const r0 = run[0];
          const off = r0.r + frontPad;
          const ext = r0.r * 0.45;
          pts.push({
            x: r0.x - tans[0].x * ext + nrms[0].x * off,
            z: r0.z - tans[0].z * ext + nrms[0].z * off,
            nx: nrms[0].x, nz: nrms[0].z,
            botY: r0.minBotY,
            topY: r0.topY,
          });
        }
        for (let m = 0; m < M; m++) {
          const rA = run[m];
          const offA = rA.r + frontPad;
          pts.push({
            x: rA.x + nrms[m].x * offA,
            z: rA.z + nrms[m].z * offA,
            nx: nrms[m].x, nz: nrms[m].z,
            botY: rA.minBotY,
            topY: rA.topY,
          });
          if (m < M - 1) {
            const rB = run[m + 1];
            // The recess behind a continuous cover is not a marshal post.
            // Do not link separate runs, which leave actual access gaps.
            tyreBelts.push(rA.x, rA.z, rB.x, rB.z, Math.min(rA.r, rB.r));
            const offB = rB.r + frontPad;
            const subSteps = 3;
            for (let sub = 1; sub < subSteps; sub++) {
              const t = sub / subSteps;
              let nx = nrms[m].x * (1 - t) + nrms[m + 1].x * t;
              let nz = nrms[m].z * (1 - t) + nrms[m + 1].z * t;
              const nLen = Math.hypot(nx, nz) || 1;
              nx /= nLen; nz /= nLen;
              const cxM = rA.x * (1 - t) + rB.x * t;
              const czM = rA.z * (1 - t) + rB.z * t;
              const offM = offA * (1 - t) + offB * t;
              pts.push({
                x: cxM + nx * offM,
                z: czM + nz * offM,
                nx, nz,
                botY: rA.minBotY * (1 - t) + rB.minBotY * t,
                topY: rA.topY * (1 - t) + rB.topY * t,
              });
            }
          }
        }
        // End cap extension cleanly framing last stack front
        {
          const rL = run[M - 1];
          const off = rL.r + frontPad;
          const ext = rL.r * 0.45;
          pts.push({
            x: rL.x + tans[M - 1].x * ext + nrms[M - 1].x * off,
            z: rL.z + tans[M - 1].z * ext + nrms[M - 1].z * off,
            nx: nrms[M - 1].x, nz: nrms[M - 1].z,
            botY: rL.minBotY,
            topY: rL.topY,
          });
        }
        emitFasciaStrip(pts, run);
      }

      // Close up every tyre is drawn; from about 40 m a column is a single ribbed drum
      const tone = new THREE.Color();
      const barrier = new THREE.InstancedMesh(buildWallTyreGeo(), tireMat, tyres.length);
      tyres.forEach((t, k) => {
        q.setFromAxisAngle(upY, t.turn);
        barrier.setMatrixAt(k, m4.compose(p.set(t.x, t.y, t.z), q, s.set(t.radius, t.height * 1.015, t.radius)));
        barrier.setColorAt(k, tone.setHex(t.colorHex));
      });
      barrier.name = "Tire wall";
      barrier.castShadow = barrier.receiveShadow = true;
      const near = addSpatialInstances(group, barrier, 44);
      const drums = new THREE.InstancedMesh(buildTyreDrumGeo(), tireMat, columns.length);
      columns.forEach((c, k) => {
        q.setFromAxisAngle(upY, k * 1.7);
        drums.setMatrixAt(k, m4.compose(p.set(c.x, c.bot, c.z), q, s.set(c.radius, c.topY - c.bot, c.radius)));
        drums.setColorAt(k, tone.setHex(rubberTones[k & 3]));
      });
      drums.name = "Tire wall far";
      drums.castShadow = drums.receiveShadow = true;
      const far = addSpatialInstances(group, drums, 170), plain = buildFarDrumGeo();
      farDrums.push(...far.chunks.map((mesh) => ({ mesh, ribbed: mesh.geometry, plain })));
      columns.forEach((c, k) => {
        const { mesh, localIdx } = far.map[k];
        c.far = { mesh, index: localIdx, rest: Float32Array.from(mesh.instanceMatrix.array.subarray(localIdx * 16, localIdx * 16 + 16)) };
      });
      const chunkOf = new Map();
      for (const mesh of near.chunks) {
        const b = mesh.boundingSphere;
        const chunk = { mesh, x: b.center.x, z: b.center.z, r: b.radius, columns: [], near: true, pinned: false };
        chunkOf.set(mesh, chunk);
        tyreChunks.push(chunk);
      }
      tyres.forEach((t, k) => {
        const { mesh, localIdx } = near.map[k];
        const rec = {
          ...t, mesh, localIdx,
          origMat: Float32Array.from(mesh.instanceMatrix.array.subarray(localIdx * 16, localIdx * 16 + 16)),
          state: 0, inDirty: false, visitToken: 0, moving: false,
          off: new Float64Array(5), to: new Float64Array(5), // dx, dy, dz, tilt about x, tilt about z
        };
        t.col.tyres.push(rec);
        if (!t.col.chunk) { t.col.chunk = chunkOf.get(mesh); t.col.chunk.columns.push(t.col); }
        tireWallRecords.push(rec);
        if (!tiresByProp.has(t.propIdx)) tiresByProp.set(t.propIdx, []);
        tiresByProp.get(t.propIdx).push(rec);
      });

      if (fPos.length) {
        const fGeo = new THREE.BufferGeometry();
        fGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(fPos), 3));
        fGeo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(fUv), 2));
        fGeo.setIndex(fIdx);
        fGeo.computeVertexNormals();
        const fMaps = fiaFasciaPBRMaps();
        const fasciaMat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: fMaps.map,
          normalMap: fMaps.normalMap,
          normalScale: new THREE.Vector2(0.75, 0.75),
          roughness: 0.62,
          metalness: 0.0,
          envMapIntensity: 0.52,
          side: THREE.DoubleSide,
        });
        fasciaMat.customProgramCacheKey = () => "ApexTireFascia2026_v2";
        fasciaMat.onBeforeCompile = (shader) => {
          applyWorldAtmosphere?.(shader, {
            cloudShadows: true,
            dualCascade: true,
            aerialPerspective: true,
            cloudStrength: 0.62,
            farFadeStart: 145.0,
            farFadeEnd: 215.0,
          });
          shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>${FASCIA_WEAR}`);
        };
        const fasciaMesh = new THREE.Mesh(fGeo, fasciaMat);
        fasciaMesh.name = "Tire barrier fascia";
        fasciaMesh.castShadow = true;
        fasciaMesh.receiveShadow = true;
        group.add(fasciaMesh);
        tireFasciaMesh = fasciaMesh;
      }
    }
  } else {
    const stacks = layout.v1TireStacks;
    if (stacks.length) {
      const tireGeo = buildWallTyreGeo();
      const barrier = new THREE.InstancedMesh(tireGeo, tireMat, stacks.length * 16);
      const rubberTones = [0xd6d8de, 0xc3c6cd, 0xcecac4, 0xb9bdc5].map((h) => new THREE.Color(h));
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
      const sc = new THREE.Vector3(0.335, 0.287, 0.335);
      const pos = new THREE.Vector3();
      const tireMeta = new Array(stacks.length * 16);
      stacks.forEach((st, k) => {
        const stP = v3(st.p);
        const stU = v3(st.u);
        for (let j = 0; j < 16; j++) {
          const level = j >> 2, slot = 16 * k + j;
          pos.copy(stP).addScaledVector(stU, 0.14 + level * 0.28);
          pos.x += (j & 1 ? 0.335 : -0.335) * 0.96;
          pos.z += (j & 2 ? 0.335 : -0.335) * 0.96;
          m4.compose(pos, q, sc);
          barrier.setMatrixAt(slot, m4);
          const tone = rubberTones[(k + j * 3 + level) & 3];
          barrier.setColorAt(slot, tone);
          tireMeta[slot] = {
            propIdx: -1,
            x: pos.x,
            y: pos.y,
            z: pos.z,
            lev: level,
            maxLev: 4,
            radius: 0.335,
            height: 0.28,
            colorHex: tone.getHex(),
          };
        }
      });
      barrier.name = "Tire wall";
      barrier.castShadow = true;
      barrier.receiveShadow = true;
      barrier.instanceMatrix.needsUpdate = true;
      if (barrier.instanceColor) barrier.instanceColor.needsUpdate = true;
      barrier.computeBoundingSphere();
      const tireSpatial = addSpatialInstances(group, barrier, 124);
      if (tireSpatial?.map) {
        for (let ti = 0; ti < tireMeta.length; ti++) {
          const meta = tireMeta[ti];
          const mapped = tireSpatial.map[ti];
          if (!meta || !mapped) continue;
          const matArr = mapped.mesh.instanceMatrix.array;
          const off = mapped.localIdx * 16;
          tireWallRecords.push({
            propIdx: meta.propIdx,
            mesh: mapped.mesh,
            localIdx: mapped.localIdx,
            x: meta.x,
            y: meta.y,
            z: meta.z,
            lev: meta.lev,
            maxLev: meta.maxLev,
            radius: meta.radius,
            height: meta.height,
            colorHex: meta.colorHex,
            origMat: Float32Array.from(matArr.subarray(off, off + 16)),
            state: 0,
            inDirty: false,
            visitToken: 0,
            moving: false,
            off: new Float64Array(5),
            to: new Float64Array(5),
          });
        }
      }
    }
  }

  const apexBollardPos = layout.apexBollardPos.map(v3);

  // ------------------------------------------- Raked Pebble Gravel-Trap Run-Off Beds + Trackside Undergrowth Belt
  {
    const gravel = new Set();
    // For the sound of the wheels: two values a station, left and right as the driver sees them, 1 = gravel beside the road
    const gravelMask = group.userData.gravelMask = new Uint8Array(n * 2);
    const pos = [], uvs = [], bed = [], gidx = [];
    let stationStep = 0;
    for (let i = 0; i < n; i++) { const a = track.center[i], b = track.center[(i + 1) % n]; stationStep += Math.hypot(b[0] - a[0], b[2] - a[2]) / n; }
    const G = 5; // stones spilled over the edge, inside of it, middle, and the same again
    // A circuit drawn by hand names its beds itself; trackgen/surface_map.py lays the same ones under the wheels
    for (const z of track.ext?.gravel?.map(({ i0, n: len, apex }) => ({ start: i0, len, peakIdx: apex })) ?? zones.slice(0, 4)) {
      const out = -insideSign(z.peakIdx);
      if (layout.city) { // no pebbles in a street: the wheels rumble over its cobbles
        for (let s = -2; s < Math.min(n, z.len + 6) - 4; s++) gravelMask[2 * ((z.start + s + n) % n) + Number(out < 0)] = 1;
        continue;
      }
      const rIn = out > 0 ? 2 : 1, rOut = out > 0 ? 3 : 0;
      const i0 = (z.start - 3 + n) % n;
      const len = Math.min(n, z.len + 6);
      const vbase = pos.length / 3;
      const A = new THREE.Vector3(), B = new THREE.Vector3(), u = new THREE.Vector3();
      for (let s = 0; s < len; s++) {
        const i = (i0 + s) % n;
        gravel.add(2 * i + Number(out > 0));
        if (s && s < len - 1) gravelMask[2 * i + Number(out < 0)] = 1;
        u.set(track.up[i][0], track.up[i][1], track.up[i][2]);
        A.fromArray(track.verts, (i * 4 + rIn) * 3);
        B.fromArray(track.verts, (i * 4 + rOut) * 3);
        // Match track.js's -0.04 m inner road-edge terrain depression
        A.y -= 0.04;
        const wSpan = Math.max(1.0, A.distanceTo(B));
        let nearKerb = false;
        for (let dk = -2; dk <= 2; dk++) {
          if (Math.abs(kappa[(i + dk + n) % n]) > KERB_KAPPA) { nearKerb = true; break; }
        }
        // Start gravel cleanly outside kerbs + Astroturf so it never clips through them
        let dIn = Math.min(wSpan * 0.45, nearKerb ? 2.08 : 0.50);
        let dOut = Math.max(dIn + 1.2, wSpan * 0.94);
        // Rounded at both ends like a bean: the mask in the shader follows the metres to the nearest edge
        const step = stationStep, toEnd = Math.min(s, len - 1 - s) * step - 1.5, half = Math.max(0.3, (dOut - dIn) * 0.5), middle = (dIn + dOut) * 0.5;
        const round = toEnd <= 0 ? 0 : Math.sqrt(Math.max(0, 1 - (1 - Math.min(1, toEnd / (half + 7))) ** 2));
        const inside = half * round - (toEnd < 0 ? -toEnd : 0), skirt = Math.min(0.55, middle - half - 0.05);
        const fs = [middle - half - skirt, middle - half * 0.55, middle, middle + half * 0.55, Math.min(wSpan * 0.995, middle + half + 0.55)].map((v) => v / wSpan);
        const depth = fs.map((f) => Math.min(inside, inside - Math.abs(f * wSpan - middle)));
        const endCap = s === 0 || s === len - 1;
        const lifts = endCap
          ? [0.004, 0.004, 0.004, 0.004, 0.004]
          : [0.006, 0.012, 0.012, 0.012, 0.006];
        for (let k = 0; k < G; k++) {
          const p = A.clone().lerp(B, fs[k]).addScaledVector(u, lifts[k]);
          pos.push(p.x, p.y, p.z);
          uvs.push(s * step, fs[k] * wSpan);
          bed.push(depth[k], z.start % 97);
        }
        if (s) {
          const a = vbase + (s - 1) * G, b = vbase + s * G;
          for (let k = 0; k < G - 1; k++) {
            if (out > 0) gidx.push(a + k, b + k, a + k + 1, a + k + 1, b + k, b + k + 1);
            else gidx.push(a + k, a + k + 1, b + k, a + k + 1, b + k + 1, b + k);
          }
        }
      }
    }
    if (pos.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
      g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(uvs), 2));
      g.setAttribute("aBed", new THREE.BufferAttribute(new Float32Array(bed), 2));
      g.setIndex(gidx);
      // The audio lookup follows the same rounded edges as the visible traps.
      group.userData.gravelBed = { xyz: g.attributes.position.array, depth: g.attributes.aBed.array, index: g.index.array };
      g.computeVertexNormals();
      const gravelMat = gravelMaterial(biome === "moab");
      const gravelMesh = new THREE.Mesh(g, gravelMat);
      gravelMesh.name = "Gravel traps";
      gravelMesh.receiveShadow = true;
      group.add(gravelMesh);
    }

    // Build fast XZ grass-blade exclusion footprints (1.2 m around tire walls/TecPro/barriers, 0.35 m around apex bollards)
    const grassExclusions = {
      barriers: [],
      bollards: apexBollardPos.map((bp) => ({ x: bp.x, z: bp.z, r: 0.35 })),
    };
    if (props) {
      for (let pi = 0; pi < props.length; pi++) {
        const pr = props[pi];
        if (pr.type > 2) continue;
        const pad = 1.20;
        if (pr.type === 0 && Math.abs(pr.half[0] - pr.half[2]) <= 0.05) {
          const r = Math.max(pr.half[0], pr.half[2]) + 0.12 + pad;
          grassExclusions.barriers.push({
            cx: pr.pos[0], cz: pr.pos[2], isCircle: true, r, boundR: r,
          });
        } else {
          const cosY = Math.cos(pr.yaw), sinY = Math.sin(pr.yaw);
          const hx = pr.half[0] + pad;
          const hz = pr.half[2] + pad;
          grassExclusions.barriers.push({
            cx: pr.pos[0], cz: pr.pos[2], isCircle: false,
            cosY, sinY, hx, hz, boundR: Math.hypot(hx, hz),
          });
        }
      }
    }
    // Keep verge grass tufts completely off the paved Pit Entry throat, Working Lane, & Pit Exit throat!
    if (layout.pitLane?.waypoints?.length) {
      const pl = layout.pitLane;
      for (const wp of pl.waypoints) {
        grassExclusions.barriers.push({
          cx: wp[0], cz: wp[2], isCircle: true, r: 6.4, boundR: 6.4,
        });
      }
      // Also clear the entire flared gore apron between main track edge and pit throat
      for (const arr of [pl.entryPts, pl.exitPts]) {
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const wp = arr[i];
          const gx = wp[0] - pl.fwdOut[0] * 3.8;
          const gz = wp[2] - pl.fwdOut[2] * 3.8;
          grassExclusions.barriers.push({ cx: gx, cz: gz, isCircle: true, r: 5.8, boundR: 5.8 });
        }
      }
    }

    // No lawn along a street: the strip behind the wall is gravel and paving
    const bare = layout.city ? new Set(Array.from({ length: track.S * 2 }, (_, k) => k)) : gravel;
    yield 0.69;
    turf.plant({
      gravel: bare, blocked: exclusions(grassExclusions), rails: layout.city ? [] : layout.perimeterLayout?.railSpans, meadow: grown.meadow, litter: grown.litter, props: grown.props, y: props ? drawnY : null,
      clear: (x, z) => layout.clearOfTrack(x, z, 3.4) && layout.clearOfBuildings(x, z, 0.9) && !tramped(x, z) && !layout.land.nearPath(x, z, 3.1),
    });
    group.add(turf.group);
    group.userData.focusVerge = turf.focus;
  }

  prepare?.(group);
  yield 0.71;
  // ------------------------------------------- Corrugated Galvanized Armco + I-Posts + Precast Walls + Catch-Fence
  const armcoMat = railMaterial((shader) => applyFenceRippleShader(shader, fenceRipple, 0.85));
  const postSteelMat = zincMat;

  if (props) {
    const sfRes = layout.perimeterLayout?.railSpans?.length
      ? straightFencing(group, null, postSteelMat, armcoMat, groundHit, layout.perimeterLayout, fenceRipple, track.center, fenceCloth({ share: 1, free: openView(layout), seed: track.S, zone: boardZones(track, layout) }))
      : null;
    if (sfRes) {
      if (sfRes.railsMesh) {
        sfRes.railsMesh.layers.enable(REFLECT_CAR_LAYER);
        armcoDeformMeshes.push(sfRes.railsMesh);
      }
      if (sfRes.topRailMesh) armcoDeformMeshes.push(sfRes.topRailMesh);
      if (sfRes.catchFenceMesh) armcoDeformMeshes.push(sfRes.catchFenceMesh);
      if (sfRes.clothMesh) armcoDeformMeshes.push(sfRes.clothMesh);
      if (sfRes.termMesh) armcoDeformMeshes.push(sfRes.termMesh);
      if (sfRes.uprights) {
        sfRes.uprights.userData.perimPostMeta = sfRes.uprightMeta;
        armcoDeformPosts.push(sfRes.uprights);
      }
      for (let si = 0; si < sfRes.railSpans.length; si++) {
        const [a, b] = sfRes.railSpans[si];
        pushBarrierSeg(a.x, a.y, a.z, b.x, b.y, b.z, 0.105, 1, sfRes.railsMesh);
      }
      // A street circuit is lit from a truss along the road, every other one from masts with small lamps on the fence between them.
      // The truss hangs above its own lamps: dark steel against the night sky
      const place = {
        rails: layout.perimeterLayout?.railSpans ?? [], solids: (layout.worldColliders ?? []).concat(layout.city?.colliders ?? []), free: (x, z, r) => layout.clearOfBuildings(x, z, r),
        groundAt: (x, z) => groundHit(x, z)?.point.y ?? null,
      }, high = mastLights(layout.mastSites ?? [], MAST_H + 1);
      const row = layout.city ? planTruss(track, place) : [], gaps = row.length > 40 ? levelLamps(track, row, high, place) : null;
      const truss = gaps ? buildTruss(row, steelMaterial({ color: 0x565a60 }), group.getObjectByName("Circuit floodlights")?.material, mergeSimpleGeos) : null;
      if (truss?.[1].material) {
        truss[1].userData.gaps = gaps;
        group.add(...truss);
      }
      else {
        const lamps = buildFenceLamps(group, track, layout, sfRes, zincMat);
        if (lamps) {
          armcoDeformPosts.push(...lamps);
          const { gaps, sites } = lamps[1].userData; // where even they leave the edge of the road dark
          gaps.push(...levelLamps(track, [], high.concat(sites.concat(gaps).map((s) => lampLight(s, FENCE_KIT))), { poles: false }));
        }
      }
    }

    const armco = props.filter((p) => p.type === 1);
    if (armco.length) {
      const grRes = buildGuardrails(group, armco, postSteelMat, armcoMat, groundHit, layout.guardrailLayout, track.center);
      if (grRes) {
        if (grRes.rail) {
          grRes.rail.layers.enable(REFLECT_CAR_LAYER);
          armcoDeformMeshes.push(grRes.rail);
        }
        if (grRes.supports) armcoDeformPosts.push(grRes.supports);
        if (grRes.reflectors) armcoDeformPosts.push(grRes.reflectors);
        for (let ai = 0; ai < armco.length; ai++) {
          const { pos, yaw, half } = armco[ai];
          const alongZ = half[2] > half[0];
          const angle = yaw - (alongZ ? Math.PI / 2 : 0);
          const dx = Math.cos(angle), dz = -Math.sin(angle);
          const halfLen = Math.max(half[0], half[2]);
          const halfThick = Math.min(half[0], half[2]);
          pushBarrierSeg(
            pos[0] - dx * halfLen, pos[1], pos[2] - dz * halfLen,
            pos[0] + dx * halfLen, pos[1], pos[2] + dz * halfLen,
            halfThick, 2, grRes.rail,
          );
        }
      }
    }

    // Type 2: Weathered Precast Concrete Walls (world-meter UVs, zero stretch) + Catch-Fence Uprights
    const walls = props.filter((p) => p.type === 2);
    if (walls.length) {
      const wallGeo = new THREE.BoxGeometry(2, 2, 2);
      const wallMat = new THREE.MeshStandardMaterial({
        map: tracksideTexture("wall"),
        normalMap: tracksideTexture("wall_n"),
        normalScale: new THREE.Vector2(0.9, 0.9),
        roughness: 0.86,
        metalness: 0.0,
      });
      wallMat.customProgramCacheKey = () => "ApexConcreteWall2026_v1";
      wallMat.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader.replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
          #ifdef USE_INSTANCING
            float wLenX = length( instanceMatrix[ 0 ].xyz );
            float wLenY = length( instanceMatrix[ 1 ].xyz );
            float wLenZ = length( instanceMatrix[ 2 ].xyz );
            vec3 wAbsN = abs( objectNormal );
            float wSeed = fract( sin( dot( instanceMatrix[ 3 ].xz, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
            float wDistTop = ( 1.0 - position.y ) * wLenY;
            float wV = clamp( 1.0 - wDistTop / 1.35, 0.02, 0.99 );
            vec2 wUv;
            if ( wAbsN.y > 0.5 ) {
              // Bare concrete middle band across top cap (no red/white safety stripe on top face)
              wUv = vec2( ( position.x * wLenX ) * 0.21 + wSeed, clamp( 0.44 + ( position.z * wLenZ ) * 0.08, 0.26, 0.64 ) );
            } else if ( wAbsN.z > 0.5 ) {
              wUv = vec2( ( position.x * wLenX ) * 0.21 + wSeed * 0.5, wV );
            } else {
              wUv = vec2( ( position.z * wLenZ ) * 0.21 + wSeed * 0.5, wV );
            }
            #ifdef USE_MAP
              vMapUv = wUv;
            #endif
            #ifdef USE_NORMALMAP
              vNormalMapUv = wUv;
            #endif
          #endif`,
        );
        applyWorldAtmosphere?.(shader, {
          cloudShadows: true,
          dualCascade: true,
          aerialPerspective: true,
          wetSurface: true,
          cloudStrength: 0.62,
          farFadeStart: 145.0,
          farFadeEnd: 215.0,
        });
      };
      const wallMesh = new THREE.InstancedMesh(wallGeo, wallMat, walls.length);
      wallMesh.name = "Concrete walls";
      wallMesh.castShadow = true;
      wallMesh.receiveShadow = true;
      const fencePosts = [];
      const fenceRails = [];
      const fencePanels = [];
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), q90 = new THREE.Quaternion().setFromAxisAngle(upY, Math.PI * 0.5);
      const p = new THREE.Vector3(), s = new THREE.Vector3(), dirW = new THREE.Vector3();

      walls.forEach((pr, k) => {
        q.setFromAxisAngle(upY, pr.yaw);
        const alongX = pr.half[0] >= pr.half[2];
        const halfLen = alongX ? pr.half[0] : pr.half[2];
        const topY = pr.pos[1] + pr.half[1];
        const baseBotY = pr.pos[1] - pr.half[1];
        dirW.set(alongX ? 1 : 0, 0, alongX ? 0 : 1).applyQuaternion(q);
        // Extend wall footing below lowest terrain elevation along its span while keeping topY exact
        let minTerrY = baseBotY;
        for (const frac of [-1, 0, 1]) {
          const hit = groundHit(pr.pos[0] + dirW.x * halfLen * frac, pr.pos[2] + dirW.z * halfLen * frac);
          if (hit && hit.point.y < minTerrY) minTerrY = hit.point.y;
        }
        const wallBotY = Math.min(baseBotY, minTerrY - 0.18);
        const wallHalfY = (topY - wallBotY) * 0.5;
        p.set(pr.pos[0], (topY + wallBotY) * 0.5, pr.pos[2]);
        s.set(pr.half[0], wallHalfY, pr.half[2]);
        m4.compose(p, q, s);
        wallMesh.setMatrixAt(k, m4);

        // Subtle debris catch-fence steel uprights & tension cables rising above wall top
        const fCount = Math.max(2, Math.min(20, Math.floor((halfLen * 2) / 3.4) + 1));
        for (let fi = 0; fi < fCount; fi++) {
          const frac = -1 + (2 * fi) / (fCount - 1);
          const fp = new THREE.Vector3(pr.pos[0], topY, pr.pos[2])
            .addScaledVector(dirW, frac * Math.max(0, halfLen - 0.12));
          fencePosts.push({ p: fp, q: q.clone() });
        }
        // Horizontal tension cable rails spanning the concrete wall length above wall top
        for (const cy of [0.9, 1.75, 2.55]) {
          fenceRails.push({
            p: new THREE.Vector3(pr.pos[0], topY + cy, pr.pos[2]),
            q: q.clone(),
            sx: alongX ? halfLen * 2 : 0.03,
            sz: alongX ? 0.03 : halfLen * 2,
          });
        }
        // Crisp diamond chain-link wire-mesh ribbon spanning between posts & cables
        const spanLen = Math.max(0.25, halfLen * 2 - 0.10);
        const panelQ = alongX ? q.clone() : q.clone().multiply(q90);
        fencePanels.push({
          p: new THREE.Vector3(pr.pos[0], topY + 1.32, pr.pos[2]),
          q: panelQ,
          len: spanLen,
        });
        // CrowdLife photographer hole: stand ~1.1 m behind the fence on the side away from the racing line.
        if (typeof distToTrackXZ === "function" && halfLen > 1.2) {
          const nX = -dirW.z, nZ = dirW.x;
          const dA = distToTrackXZ(pr.pos[0] + nX * 1.6, pr.pos[2] + nZ * 1.6);
          const dB = distToTrackXZ(pr.pos[0] - nX * 1.6, pr.pos[2] - nZ * 1.6);
          const side = dA >= dB ? 1 : -1;
          const off = (pr.half[alongX ? 2 : 0] || 0.2) + 1.1;
          const sx = pr.pos[0] + nX * side * off, sz = pr.pos[2] + nZ * side * off;
          const sy = typeof sampleGroundHeight === "function" ? sampleGroundHeight(sx, sz) : baseBotY;
          if (Number.isFinite(sy)) photoSites.push({ pos: [sx, sy, sz], face: [-nX * side, -nZ * side], dTrack: Math.min(dA, dB) });
        }
      });
      wallMesh.instanceMatrix.needsUpdate = true;
      wallMesh.computeBoundingSphere();
      group.add(wallMesh);

      if (fencePosts.length) {
        const upGeo = new THREE.CylinderGeometry(0.035, 0.045, 2.7, 6);
        upGeo.translate(0, 1.35, 0);
        const fMesh = new THREE.InstancedMesh(upGeo, postSteelMat, fencePosts.length);
        fMesh.name = "Catch-fence posts";
        fMesh.castShadow = true;
        fMesh.receiveShadow = true;
        const one = new THREE.Vector3(1, 1, 1);
        fencePosts.forEach((xf, idx) => {
          m4.compose(xf.p, xf.q, one);
          fMesh.setMatrixAt(idx, m4);
        });
        fMesh.instanceMatrix.needsUpdate = true;
        fMesh.computeBoundingSphere();
        group.add(fMesh);
      }
      if (fenceRails.length) {
        const wireGeo = new THREE.BoxGeometry(1, 0.028, 1);
        const wMesh = new THREE.InstancedMesh(wireGeo, postSteelMat, fenceRails.length);
        wMesh.name = "Catch-fence cables";
        const sw = new THREE.Vector3();
        fenceRails.forEach((xf, idx) => {
          sw.set(xf.sx, 1, xf.sz);
          m4.compose(xf.p, xf.q, sw);
          wMesh.setMatrixAt(idx, m4);
        });
        wMesh.instanceMatrix.needsUpdate = true;
        wMesh.computeBoundingSphere();
        group.add(wMesh);
      }
      if (fencePanels.length) {
        const panelGeo = new THREE.PlaneGeometry(1, 2.56);
        const cfMesh = new THREE.InstancedMesh(panelGeo, fenceMaterial(2.56, { tear: fenceRipple?.tear, bend: (s) => applyFenceRippleShader(s, fenceRipple, 1.45) }), fencePanels.length);
        cfMesh.name = "Catch-fence wire mesh";
        cfMesh.castShadow = false;
        cfMesh.userData.skipShadowCast = true;
        cfMesh.receiveShadow = true;
        const sp = new THREE.Vector3();
        fencePanels.forEach((xf, idx) => {
          sp.set(xf.len, 1, 1);
          m4.compose(xf.p, xf.q, sp);
          cfMesh.setMatrixAt(idx, m4);
        });
        cfMesh.instanceMatrix.needsUpdate = true;
        cfMesh.computeBoundingSphere();
        group.add(cfMesh);
      }
    }
  } else {
    // v1 heuristic Armco guardrails
    const use = layout.v1ArmcoUse;
    if (use.length) {
      const prof = [[0.78, 0.0], [0.72, 0.075], [0.655, 0.02], [0.59, 0.075], [0.53, 0.0]];
      const rp = new Float32Array(prof.length * 2 * 3);
      const ruv = new Float32Array(prof.length * 2 * 2);
      prof.forEach(([y, zz], k) => {
        rp.set([-1.275, y, zz], k * 6);
        rp.set([1.275, y, zz], k * 6 + 3);
        const vCoord = k / (prof.length - 1);
        ruv.set([0, vCoord], k * 4);
        ruv.set([1, vCoord], k * 4 + 2);
      });
      const ridx = [];
      for (let k = 0; k < prof.length - 1; k++) {
        ridx.push(2 * k, 2 * k + 1, 2 * k + 2, 2 * k + 2, 2 * k + 1, 2 * k + 3);
      }
      const railGeo = new THREE.BufferGeometry();
      railGeo.setAttribute("position", new THREE.BufferAttribute(rp, 3));
      railGeo.setAttribute("uv", new THREE.BufferAttribute(ruv, 2));
      railGeo.setIndex(ridx);
      railGeo.computeVertexNormals();
      const railMesh = new THREE.InstancedMesh(railGeo, armcoMat, use.length);
      railMesh.name = "Armco";
      railMesh.castShadow = true;
      railMesh.receiveShadow = true;
      railMesh.layers.enable(REFLECT_CAR_LAYER);
      const postGeo = new THREE.BoxGeometry(0.14, 0.95, 0.10);
      postGeo.translate(0, 0.32, 0);
      const postMesh = new THREE.InstancedMesh(postGeo, postSteelMat, use.length);
      postMesh.name = "Armco posts";
      postMesh.castShadow = true;
      postMesh.receiveShadow = true;
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1);
      const x = new THREE.Vector3(), zed = new THREE.Vector3(), po = new THREE.Vector3();
      use.forEach((st, k) => {
        const stP = v3(st.p);
        const stT = v3(st.t);
        const stU = v3(st.u);
        x.copy(stT).multiplyScalar(-st.out);
        zed.crossVectors(x, stU);
        q.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, stU, zed));
        m4.compose(stP, q, one);
        railMesh.setMatrixAt(k, m4);
        po.copy(stP).addScaledVector(zed, -0.06);
        m4.compose(po, q, one);
        postMesh.setMatrixAt(k, m4);
      });
      railMesh.instanceMatrix.needsUpdate = true;
      railMesh.computeBoundingSphere();
      postMesh.instanceMatrix.needsUpdate = true;
      postMesh.computeBoundingSphere();
      group.add(railMesh, postMesh);
      armcoDeformPosts.push(postMesh);
    }
  }

  prepare?.(group);
  yield 0.74;
  // ------------------------------------------- Open Space-Frame Start/Finish Timing Gantry
  const startLightMats = [];
  {
    const f = frame(0);
    const gantry = new THREE.Group();
    gantry.name = "Starting bridge";
    gantry.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(f.side, f.u, f.t));
    gantry.position.copy(f.c);

    const postX = track.width[0] * 0.5 + 1.85;
    const bridgeY = 6.85;
    const trussGeos = [];
    const addBeam = (ax, ay, az, bx, by, bz, radius) => {
      const a = new THREE.Vector3(ax, ay, az);
      const b = new THREE.Vector3(bx, by, bz);
      const dir = b.clone().sub(a);
      const len = dir.length();
      const g = new THREE.BoxGeometry(radius * 2, len, radius * 2);
      const q = new THREE.Quaternion().setFromUnitVectors(upY, dir.clone().normalize());
      g.applyQuaternion(q);
      g.translate((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
      trussGeos.push(g);
    };

    // Left & Right Open Space-Frame Steel Tower Columns (4 corner chords + X-bracing)
    for (const s of [-1, 1]) {
      const cxP = s * postX;
      const hw = 0.44, hd = 0.46;
      for (const dx of [-hw, hw]) {
        for (const dz of [-hd, hd]) {
          addBeam(cxP + dx, 0.3, dz, cxP + dx, bridgeY + 0.85, dz, 0.065);
        }
      }
      const tiers = 6;
      for (let t = 0; t < tiers; t++) {
        const y0 = 0.75 + (t / tiers) * (bridgeY - 0.5);
        const y1 = 0.75 + ((t + 1) / tiers) * (bridgeY - 0.5);
        // Horizontal collar & X-diagonals on front/back/side faces
        addBeam(cxP - hw, y0, -hd, cxP + hw, y0, -hd, 0.04);
        addBeam(cxP - hw, y0,  hd, cxP + hw, y0,  hd, 0.04);
        addBeam(cxP - hw, y0, -hd, cxP - hw, y0,  hd, 0.04);
        addBeam(cxP + hw, y0, -hd, cxP + hw, y0,  hd, 0.04);
        addBeam(cxP - hw, y0, -hd, cxP + hw, y1, -hd, 0.036);
        addBeam(cxP + hw, y0,  hd, cxP - hw, y1,  hd, 0.036);
        addBeam(cxP + hw, y0, -hd, cxP + hw, y1,  hd, 0.036);
        addBeam(cxP - hw, y0,  hd, cxP - hw, y1, -hd, 0.036);
      }

      // Beveled Concrete Plinth Foundation (deeply embedded to seal sloped shoulders cleanly)
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(1.32, 3.40, 1.36), archConcreteMat);
      plinth.position.set(cxP, -0.775, 0);
      gantry.add(plinth);
      const collarStripe = new THREE.Mesh(
        new THREE.BoxGeometry(1.36, 0.22, 1.40),
        new THREE.MeshStandardMaterial({ color: 0xd83226, roughness: 0.55 }),
      );
      collarStripe.position.set(cxP, 0.78, 0);
      gantry.add(collarStripe);
    }

    // Overhead Cantilevered Space-Frame Truss Span across track
    const spanHalf = postX + 0.85;
    const bBot = bridgeY - 0.22, bTop = bridgeY + 0.82;
    const bDz = 0.44;
    // 4 main horizontal chords
    for (const yC of [bBot, bTop]) {
      for (const zC of [-bDz, bDz]) {
        addBeam(-spanHalf, yC, zC, spanHalf, yC, zC, 0.07);
      }
    }
    const bays = Math.max(8, Math.round((spanHalf * 2) / 1.8));
    for (let b = 0; b < bays; b++) {
      const x0 = -spanHalf + (b / bays) * (spanHalf * 2);
      const x1 = -spanHalf + ((b + 1) / bays) * (spanHalf * 2);
      const flip = b % 2 === 0;
      addBeam(x0, bBot, -bDz, x0, bTop, -bDz, 0.04);
      addBeam(x0, bBot,  bDz, x0, bTop,  bDz, 0.04);
      addBeam(x0, bTop, -bDz, x0, bTop,  bDz, 0.04);
      addBeam(x0, bBot, -bDz, x0, bBot,  bDz, 0.04);
      if (flip) {
        addBeam(x0, bBot, -bDz, x1, bTop, -bDz, 0.036);
        addBeam(x0, bBot,  bDz, x1, bTop,  bDz, 0.036);
      } else {
        addBeam(x0, bTop, -bDz, x1, bBot, -bDz, 0.036);
        addBeam(x0, bTop,  bDz, x1, bBot,  bDz, 0.036);
      }
    }
    gantry.add(new THREE.Mesh(mergeSimpleGeos(trussGeos), zincMat));

    // Paired outward-facing signs above the timing loops.
    const bannerTex = gantryBannerTexture(venue);
    const bannerMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
      map: bannerTex,
      emissiveMap: bannerTex,
      emissive: 0xffffff,
      emissiveIntensity: 0.65,
      roughness: 0.34,
      metalness: 0.14,
    }), 0.65, 0.20);
    const bannerW = 2 * postX + 1.2;
    const bannerBox = new THREE.Mesh(
      // Both faces must sit outside the truss chords and X-bracing.
      new THREE.BoxGeometry(bannerW, 1.56, 2 * (bDz + 0.11)),
      [archSteelMat, archSteelMat, archSteelMat, archSteelMat, bannerMat, bannerMat],
    );
    bannerBox.position.set(0, bridgeY + 0.34, 0);
    gantry.add(bannerBox);

    // Recessed Underside Track Floodlight Bar illuminating Start/Finish Grid
    const stripMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
      color: 0x10141c,
      emissive: 0xfff2d2,
      emissiveIntensity: 0.78,
      roughness: 0.26,
    }), 0.78, 0.20);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(2 * postX - 0.8, 0.10, 0.24), stripMat);
    strip.position.set(0, bridgeY - 0.49, 0);
    gantry.add(strip);

    // 5 High-Contrast Hooded LED Start-Light Pods (dual stacked lenses per pod!)
    const podY = bridgeY - 0.85;
    const podBar = new THREE.Mesh(new THREE.BoxGeometry(4.1, 0.84, 0.26), archSteelMat);
    podBar.position.set(0, podY, -0.52);
    gantry.add(podBar);
    // Twin vertical drop hangers connecting light bar solidly up to raised truss bridge
    const hangerBot = podY + 0.32;
    const hangerTop = bBot + 0.12;
    const hangerH = Math.max(0.24, hangerTop - hangerBot);
    for (const hx of [-1.45, 1.45]) {
      const hanger = new THREE.Mesh(new THREE.BoxGeometry(0.10, hangerH, 0.12), archSteelMat);
      hanger.position.set(hx, (hangerBot + hangerTop) * 0.5, -0.46);
      gantry.add(hanger);
    }

    const hoodGeo = new THREE.CylinderGeometry(0.155, 0.165, 0.26, 16, 1, true);
    hoodGeo.rotateX(Math.PI / 2);
    const hoodMat = new THREE.MeshStandardMaterial({
      color: 0x0d1016, roughness: 0.55, metalness: 0.35, side: THREE.DoubleSide,
    });
    const lensGeo = new THREE.CircleGeometry(0.132, 18);

    for (let k = 0; k < 5; k++) {
      const px = (k - 2) * 0.74;
      const lm = new THREE.MeshStandardMaterial({
        color: 0x160606,
        emissive: 0x280505,
        emissiveIntensity: 0.08,
        roughness: 0.16,
        metalness: 0.08,
      });
      // Dual stacked lenses (top & bottom) inside individual sun-hood visors
      for (const py of [podY + 0.18, podY - 0.18]) {
        const hood = new THREE.Mesh(hoodGeo, hoodMat);
        hood.position.set(px, py, -0.76);
        gantry.add(hood);

        const lamp = new THREE.Mesh(lensGeo, lm);
        lamp.position.set(px, py, -0.809);
        lamp.rotation.y = Math.PI; // face approaching driver (-Z)
        gantry.add(lamp);
      }
      startLightMats.push(lm);
    }
    // Galvanized service catwalk, timing cameras and start-light carrier.
    const bridge=buildingDetails(gantry);
    const steel=0x989ea3, darkTrim=0x21252c;
    bridge.block(0,bTop+.174,0,2*spanHalf,.076,1.24,steel);
    for(const z of [-.51,.51]) {
      for(const y of [.63,1.12])bridge.beam(-spanHalf,bTop+y,z,spanHalf,bTop+y,z,.029,steel);
      for(let i=0;i<=bays;i++){
        const x=(2*i/bays-1)*spanHalf;
        bridge.beam(x,bTop+.164,z,x,bTop+1.12,z,.032,steel);
      }
    }
    for(const s of [-1,1]){
      const x=s*postX;
      const rungCount = Math.floor((bTop + 0.45 - 1.02) / 0.32);
      for(let k=0;k<=rungCount;k++)bridge.beam(x-.29,1.02+k*.32,.51,x+.29,1.02+k*.32,.51,.024,steel);
      for(const sign of [-1,1]){
        bridge.beam(x+sign*.29,.85,.51,x+sign*.29,bTop+.62,.51,.036,steel);
      }
      // Red and white guards leave the open side truss exposed.
      for (const z of [-.52,.52]) {
        bridge.block(x,2.50,z,.84,3.10,.08,darkTrim);
        bridge.block(x+s*.346,2.50,z*1.09,.098,3.11,.061,0xdd3925);
        for(let k=0;k<3;k++)bridge.block(x-.02*s,1.24+k*.27,z*1.085,.54,.114,.076,0xebebea);
      }
      bridge.block(x,1.006,0,1.25,.123,1.35,steel);
      bridge.block(x*.62,bridgeY-.68,.06,.29,.19,.58,0xc4c6c7);
      bridge.block(x*.62,bridgeY-.514,.06,.079,.252,.111,steel);
      bridge.block(x*.62,bridgeY-.68,-.24,.21,.145,.06,darkTrim);
    }
    bridge.block(0,5.413,-.51,4.22,.06,.31,steel);
    for(let k=0;k<5;k++){
      const x=(k-2)*.74;
      bridge.block(x,4.92,-.654,.585,.774,.062,0x363a41);
      for(const y of [5.10,4.74]){
        const rim=new THREE.TorusGeometry(.167,.012,4,18).rotateY(Math.PI);
        bridge.add(rim,0x74777a,x,y,-.872);
      }
    }
    bridge.build("Timing gantry service deck, camera pods and light trim");
    batchArchitecture(gantry);
    group.add(gantry);
  }

  /** Sync 5 hooded start gantry pods with countdown: high HDR bloom (4.2 red / 3.8 green). */
  group.userData.setStartLights = (litCount, isGo = false) => {
    for (let k = 0; k < startLightMats.length; k++) {
      const m = startLightMats[k];
      if (isGo) {
        m.color.setHex(0x0c381a);
        m.emissive.setHex(0x14ff6a);
        m.emissiveIntensity = 3.8;
      } else if (k < litCount) {
        m.color.setHex(0x400a08);
        m.emissive.setHex(0xff1c12);
        m.emissiveIntensity = 4.2;
      } else {
        m.color.setHex(0x631c12);
        m.emissive.setHex(0x68110a);
        m.emissiveIntensity = 0.23;
      }
    }
  };

  // A physical reference on each timing gate. Keep the distance boards
  // in their guide positions and use the free shoulder for sector markers.
  {
    const nameOf = boardNames(track, guide.turns);
    const placements = layout.signPlacements.map((pl) => {
      const p = v3(pl.p);
      const normal = v3(pl.normal);
      const right = v3(pl.right);
      const xf = new THREE.Matrix4().makeBasis(right, upY, normal)
        .scale(new THREE.Vector3(pl.width, pl.height, 1)).setPosition(p);
      // The board of a turn also shows the name of the corner
      return { ...pl, xf, p, normal, name: nameOf(pl.label) };
    });
    if (placements.length) {
      const supports = new THREE.InstancedMesh(signHardware(), steelMaterial({ vertexColors: true }), placements.length);
      supports.name = "Circuit marker supports";
      supports.castShadow = true;
      supports.receiveShadow = true;
      placements.forEach(({xf},i) => supports.setMatrixAt(i,xf));
      supports.instanceMatrix.needsUpdate = true;
      supports.computeBoundingSphere();
      const countdowns = fenceCountdowns(track, layout, group.getObjectByName("Perimeter uprights"), group.getObjectByName("Fence floodlights"));
      straightenCrank([group.getObjectByName("Perimeter top rails"), group.getObjectByName("Perimeter catch-fence mesh")], countdowns.map((c) => c.foot));
      const signsMesh = circuitSigns(placements, countdowns);
      group.add(supports, signsMesh);

      const boardCenter = new THREE.Vector3();
      placements.forEach((pl, i) => {
        boardCenter.set(0, 1.35, 0).applyMatrix4(pl.xf);
        const bCid = pl.colliderId;
        if (bCid > 0) {
          addMovable(bCid, "foam_board", {
            parts: [[supports, i]], verts: { attr: signsMesh.geometry.attributes.position, first: i * 18, count: 18 },
            foot: [pl.p.x, pl.p.y, pl.p.z],
            info: {
              pos: [boardCenter.x, boardCenter.y, boardCenter.z],
              color: pl.meters ? 0xd8dce2 : pl.sector ? 0x1f6548 : 0xe9b92e,
              accentColor: pl.meters ? 0xdc2e26 : 0x10161e,
              size: [pl.width, pl.height, 0.12], meters: pl.meters, sector: pl.sector, label: pl.label,
            },
          });
        }
      });
    }
  }

  // ------------------------------------------- Flexible Orange/Yellow Apex Corner-Cut Bollards
  {
    const bollardSites = layout.apexBollardSites;
    if (bollardSites.length) {
      const postG = new THREE.CylinderGeometry(0.046, 0.062, 0.52, 10);
      postG.translate(0, 0.26, 0); // local y in [0, 0.52] -> world top = surfaceY + 0.48 m
      const baseRingG = new THREE.CylinderGeometry(0.088, 0.098, 0.06, 10);
      baseRingG.translate(0, 0.05, 0);
      const bGeo = mergeSimpleGeos([postG, baseRingG]);
      const bMat = wireAtmo(new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: apexBollardTexture(),
        roughness: 0.38,
        metalness: 0.06,
        emissive: 0x331604,
        emissiveIntensity: 0.35,
      }), "ApexFiaBollard2026_v1", 0.55);
      const bollards = new THREE.InstancedMesh(bGeo, bMat, bollardSites.length);
      bollards.name = "Apex bollards";
      bollards.castShadow = true;
      bollards.receiveShadow = true;
      const bm4 = new THREE.Matrix4(), bq = new THREE.Quaternion(), bs = new THREE.Vector3(1, 1, 1);
      bollardSites.forEach((site, i) => {
        const bp = v3(site.p);
        bm4.compose(bp, bq, bs);
        bollards.setMatrixAt(i, bm4);
        const blCid = site.colliderId;
        if (blCid > 0) {
          addMovable(blCid, "flex_bollard", {
            parts: [[bollards, i]], foot: site.p,
            info: { type: "flex_bollard", pos: [bp.x, bp.y + 0.26, bp.z], yaw: 0, color: 0xff6210, size: [0.12, 0.52, 0.12] },
          });
        }
      });
      bollards.instanceMatrix.needsUpdate = true;
      bollards.computeBoundingSphere();
      group.add(bollards);
    }
  }

  // ------------------------------------------- Distant Living Sky Landmarks (TV Helicopter + 2 Hot-Air Balloons)
  const wireSkyLandmarkAtmo = (mat, _key) => {
    const opts = {
      cloudShadows: false,
      dualCascade: false,
      aerialPerspective: true,
    };
    const sharedKey = atmoCacheKey(opts);
    mat.customProgramCacheKey = () => sharedKey;
    mat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere?.(shader, opts);
    };
    return mat;
  };
  const heliOrbitR = Math.max(125, maxR * 0.90);
  const heliAlt = maxCY + 62;
  const heliGroup = new THREE.Group();
  heliGroup.name = "TV Helicopter";
  heliGroup.userData.dynamicTransform = true;
  const heliMainRotor = new THREE.Group();
  const heliTailRotor = new THREE.Group();
  let heliRedStrobeMat = null;
  let heliWhiteStrobeMat = null;
  {
    const heliBodyMat = wireSkyLandmarkAtmo(new THREE.MeshStandardMaterial({ color: 0xeaf0f6, roughness: 0.28, metalness: 0.35 }), "ApexSkyLandmarkAtmo2026_v1");
    const heliTrimMat = wireSkyLandmarkAtmo(new THREE.MeshStandardMaterial({ color: 0x16243a, roughness: 0.32, metalness: 0.45 }), "ApexSkyLandmarkAtmo2026_v1");
    const heliRedMat = wireSkyLandmarkAtmo(new THREE.MeshStandardMaterial({ color: 0xd82420, roughness: 0.34, metalness: 0.25 }), "ApexSkyLandmarkAtmo2026_v1");
    const heliGlassMat = wireSkyLandmarkAtmo(new THREE.MeshStandardMaterial({ color: 0x102030, roughness: 0.08, metalness: 0.85 }), "ApexSkyLandmarkAtmo2026_v1");
    const heliCarbonMat = wireSkyLandmarkAtmo(new THREE.MeshStandardMaterial({ color: 0x181c22, roughness: 0.40, metalness: 0.35 }), "ApexSkyLandmarkAtmo2026_v1");

    const fuselage = new THREE.Mesh(new THREE.SphereGeometry(1.0, 12, 10).scale(1.05, 0.92, 2.55), heliBodyMat);
    const cabin = new THREE.Mesh(new THREE.SphereGeometry(0.95, 10, 8).scale(0.98, 0.78, 1.35).translate(0, 0.14, 1.05), heliGlassMat);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.12, 0.24, 3.1).translate(0, -0.05, 0.15), heliRedMat);
    const belly = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.45, 2.8).translate(0, -0.58, 0.1), heliTrimMat);
    // Chin-mounted broadcast gyro-stabilized TV camera sphere
    const gimbal = new THREE.Mesh(new THREE.SphereGeometry(0.32, 8, 8).translate(0, -0.82, 1.95), heliCarbonMat);
    const tailBoom = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.34, 5.4, 8).rotateX(Math.PI / 2).translate(0, 0.18, -4.4), heliBodyMat);
    const tailFin = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.65, 0.88).translate(0, 0.65, -7.05), heliRedMat);
    const hStab = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.08, 0.46).translate(0, 0.24, -6.15), heliTrimMat);
    const mastHub = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.22, 0.75, 8).translate(0, 1.15, 0.1), heliCarbonMat);

    // Landing skids
    for (const sx of [-0.95, 0.95]) {
      const skid = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 3.8, 6).rotateX(Math.PI / 2).translate(sx, -1.22, 0.25), heliCarbonMat);
      const strutF = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.82, 6).rotateZ(sx * -0.25).translate(sx * 0.82, -0.86, 1.05), heliCarbonMat);
      const strutR = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.82, 6).rotateZ(sx * -0.25).translate(sx * 0.82, -0.86, -0.75), heliCarbonMat);
      heliGroup.add(skid, strutF, strutR);
    }
    heliGroup.add(fuselage, cabin, stripe, belly, gimbal, tailBoom, tailFin, hStab, mastHub);
    batchArchitecture(heliGroup);

    // Spinning 4-blade main rotor
    heliMainRotor.position.set(0, 1.54, 0.1);
    heliMainRotor.userData.dynamicTransform = true;
    const bladeGeo = new THREE.BoxGeometry(9.6, 0.045, 0.28);
    const b1 = new THREE.Mesh(bladeGeo, heliCarbonMat);
    const b2 = new THREE.Mesh(bladeGeo, heliCarbonMat);
    b2.rotation.y = Math.PI / 2;
    heliMainRotor.add(b1, b2);
    heliGroup.add(heliMainRotor);

    // Spinning 2-blade tail rotor
    heliTailRotor.position.set(0.18, 0.82, -7.12);
    heliTailRotor.userData.dynamicTransform = true;
    const tBlade = new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.48, 0.12), heliCarbonMat);
    heliTailRotor.add(tBlade);
    heliGroup.add(heliTailRotor);

    // Subtle HDR red/white anti-collision strobes (pure emissive spheres — ZERO PointLight!)
    heliRedStrobeMat = new THREE.MeshBasicMaterial({ color: 0xff2218, toneMapped: false });
    heliWhiteStrobeMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    const redStrobe = new THREE.Mesh(new THREE.SphereGeometry(0.16, 6, 6), heliRedStrobeMat);
    redStrobe.position.set(0, -0.86, -0.95);
    const whiteStrobe = new THREE.Mesh(new THREE.SphereGeometry(0.15, 6, 6), heliWhiteStrobeMat);
    whiteStrobe.position.set(0, 1.52, -7.12);
    heliGroup.add(redStrobe, whiteStrobe);

    heliGroup.traverse((o) => {
      o.userData.dynamicTransform = true;
      o.userData.skipProbe = true;
      if (o.isMesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        o.userData.skipShadowCast = true;
      }
    });
    heliGroup.position.set(cx + heliOrbitR, heliAlt, cz);
    group.add(heliGroup);
  }

  // 2 Distant Drifting Hot-Air Balloons high over valley/summit
  const balloonSpecs = [];
  {
    const envGeo = balloonEnvelope();
    const basketMat = wireSkyLandmarkAtmo(new THREE.MeshStandardMaterial({ color: 0x7c5634, roughness: 0.92, metalness: 0.0 }), "ApexSkyLandmarkAtmo2026_v1");
    const ropeMat = wireSkyLandmarkAtmo(new THREE.MeshStandardMaterial({ color: 0x3a3e44, roughness: 0.75 }), "ApexSkyLandmarkAtmo2026_v1");
    const palettes = [
      ["#d42c24", "#f4efe4", "#1b3a66", "#f4efe4", "#e49b22"],
      ["#18889a", "#f4f0e6", "#ea6c24", "#f4f0e6", "#e8b824"],
    ];
    for (let bi = 0; bi < 2; bi++) {
      const bg = new THREE.Group();
      bg.name = `Hot-air balloon ${bi + 1}`;
      bg.userData.dynamicTransform = true;
      const envMat = wireSkyLandmarkAtmo(new THREE.MeshStandardMaterial({
        map: balloonEnvelopeTexture(palettes[bi]),
        roughness: 0.72,
        metalness: 0.02,
      }), "ApexBalloonEnvAtmo2026_v1");
      const env = new THREE.Mesh(envGeo, envMat);
      env.position.y = 3.2;
      const basket = new THREE.Mesh(new THREE.BoxGeometry(1.75, 1.35, 1.75), basketMat);
      basket.position.y = 0.68;
      bg.add(env, basket);
      const corner = 1.15 / Math.SQRT2; // meet the open rim at y = 3.2
      for (const sx of [-corner, corner]) {
        for (const sz of [-corner, corner]) {
          const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.9, 4), ropeMat);
          rope.position.set(sx, 2.25, sz);
          bg.add(rope);
        }
      }
      const frame = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.08, 1.66), ropeMat);
      frame.position.y = 2.73;
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.79, 8), new THREE.MeshBasicMaterial({
        color: 0xffa838, toneMapped: false, polygonOffset: true, polygonOffsetUnits: 2,
      }));
      flame.position.y = 3.16;
      bg.add(frame, flame);
      batchArchitecture(bg);

      const angle = bi === 0 ? 0.85 : 3.65;
      const dist = maxR * 1.55 + 150 + bi * 85;
      const baseX = cx + Math.cos(angle) * dist;
      const baseZ = cz + Math.sin(angle) * dist;
      const baseY = maxCY + 84 + bi * 26;
      bg.position.set(baseX, baseY, baseZ);
      bg.traverse((o) => {
        o.userData.dynamicTransform = true;
        o.userData.skipProbe = true;
        if (o.isMesh) {
          o.castShadow = false;
          o.receiveShadow = false;
          o.userData.skipShadowCast = true;
        }
      });
      group.add(bg);
      balloonSpecs.push({ group: bg, flame, baseX, baseY, baseZ, phase: bi * 2.9 + 0.7 });
    }
  }
  const balloons = balloonFlight(balloonSpecs, WORLD_ATMO);

  // Expose live Digi-Flag mode hook (0=green, 1=wet amber, 2=flashing yellow, 3=checkered; null=auto)
  group.userData.setFlagMode = (mode) => {
    if (mode == null) {
      explicitFlagMode = null;
      return;
    }
    const clamped = Math.max(0, Math.min(4, Math.round(Number(mode) || 0)));
    explicitFlagMode = clamped;
    flagModeUniform.value = clamped;
  };

  // Expose damped visual Armco/catch-fence vibration ripple trigger (zero alloc, zero needsUpdate)
  group.userData.triggerFenceRipple = (worldPos, severity = 1.0) => {
    if (!worldPos) return;
    const wx = Array.isArray(worldPos) ? worldPos[0] : worldPos.x;
    const wy = Array.isArray(worldPos) ? worldPos[1] : worldPos.y;
    const wz = Array.isArray(worldPos) ? worldPos[2] : worldPos.z;
    if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) return;
    const sev = THREE.MathUtils.clamp(Number(severity) || 0.7, 0.15, 2.0);
    const targetAmp = Math.min(0.14, 0.024 + sev * 0.062);
    const reach = 14.0 + sev * 5.0;
    const dx = wx - fenceRipple.pos.value.x;
    const dz = wz - fenceRipple.pos.value.z;
    if (fenceRippleAge < 0.025 && dx * dx + dz * dz < 2.25) {
      fenceRippleAmp = Math.max(fenceRippleAmp, targetAmp);
    } else {
      fenceRipple.pos.value.set(wx, wy, wz);
      fenceRippleAmp = Math.max(fenceRippleAmp * 0.45, targetAmp);
      fenceRippleAge = 0;
    }
    fenceRipple.state.value.set(fenceRippleAmp, fenceRippleAge, reach, 1.0);
  };

  // ------------------------------------------- Dynamic Circuit Life Hook (zero per-frame allocations)
  // The camera of the last drawn frame (focusVerge) picks the detail levels.
  const camPos = new THREE.Vector3(0, 1e4, 0);
  group.userData.updateAmbience = (timeSec = 0, wetness = 0, carPos = null) => {
    city?.update?.(timeSec, wetness, carPos);
    const t = timeSec || 0;
    const w = wetness > 1 ? 1 : wetness < 0 ? 0 : (wetness || 0);
    windUniform.value = t;
    const rDt = fenceRippleLastTime >= 0 ? Math.max(0, Math.min(0.05, t - fenceRippleLastTime)) : 0;
    fenceRippleLastTime = t;
    if (fenceRippleAmp > 0.0002) {
      fenceRippleAge += rDt;
      fenceRippleAmp *= Math.exp(-3.4 * rDt);
      if (fenceRippleAmp <= 0.0002) {
        fenceRippleAmp = 0;
        fenceRippleAge = 0;
      }
      fenceRipple.state.value.x = fenceRippleAmp;
      fenceRipple.state.value.y = fenceRippleAge;
    }
    if (carPos) {
      const cxp = Array.isArray(carPos) ? carPos[0] : carPos.x;
      const cyp = Array.isArray(carPos) ? carPos[1] : carPos.y;
      const czp = Array.isArray(carPos) ? carPos[2] : carPos.z;
      if (Number.isFinite(cxp) && Number.isFinite(cyp) && Number.isFinite(czp)) {
        carPosUniform.value.set(cxp, cyp, czp);
      }
    }
    groundWetUniform.value = Math.max(w, WORLD_ATMO.uWetness.value);
    groundMat.roughness = 0.95 - 0.40 * w;
    groundMat.envMapIntensity = 0.42 + 0.65 * w;

    // Live shader-driven Digi-Flag panels (zero material.needsUpdate / zero texture swaps!)
    if (explicitFlagMode === null) {
      flagModeUniform.value = w > 0.35 ? 1.0 : 0.0;
    }

    // Monotonically integrate phase for crowd flags & marshals on the CPU (zero t * dRate/dt spikes!)
    const fm = flagModeUniform.value;
    const cheer = Math.max(-1, Math.min(1.2, crowdCheerUniform.value));
    const crowdRate = fm > 3.5 ? 0.55 : fm > 2.5
      ? 3.10
      : fm > 1.5
        ? 0.78
        : (cheer < 0 ? 1.15 + 0.9 * cheer : 1.15 + 1.65 * Math.min(1.0, cheer));
    crowdFlagPhaseUniform.value += rDt * crowdRate;
    const marshalRate = fm > 3.5 ? 1.70 : fm > 2.5 ? 4.05 : (fm > 1.5 ? 3.45 : (fm > 0.5 ? 2.30 : 1.40));
    marshalPhaseUniform.value += rDt * marshalRate;

    // Orbiting Broadcast TV Helicopter + spinning rotors + pulsing anti-collision strobes
    {
      const ang = t * 0.082 + 0.45;
      const cosA = Math.cos(ang), sinA = Math.sin(ang);
      const rx = heliOrbitR;
      const rz = heliOrbitR * 0.78;
      heliGroup.position.set(
        cx + cosA * rx,
        heliAlt + Math.sin(t * 0.34) * 5.2,
        cz + sinA * rz,
      );
      // Tangent heading along ellipse: (-rx * sinA, rz * cosA)
      const vx = -rx * sinA;
      const vz = rz * cosA;
      heliGroup.rotation.set(-0.065, Math.atan2(vx, vz), 0.16, "YXZ");
      heliMainRotor.rotation.y = (t * 28.0) % 6.2831853;
      heliTailRotor.rotation.x = (t * 62.0) % 6.2831853;
      const redPulse = (t % 1.35) < 0.12 ? 5.2 : 0.25;
      const whtPulse = ((t + 0.65) % 1.85) < 0.09 ? 6.0 : 0.20;
      heliRedStrobeMat.color.setRGB(redPulse, redPulse * 0.08, redPulse * 0.04);
      heliWhiteStrobeMat.color.setRGB(whtPulse, whtPulse * 0.98, whtPulse);
    }

    balloons.update(t, w);

    // Subtle timing tower accent pulse
    for (let i = 0; i < timingPulseMats.length; i++) {
      const hb = 0.74 + 0.26 * Math.sin(t * 2.2 + i);
      timingPulseMats[i].emissive.setRGB(0.95 * hb, 0.041 * hb, 0.018 * hb);
    }

    // Smooth damped Box #27 pit-stop lollipop release swing
    const breakageRate = group.userData.breakageRate ?? 1; // a replay may be slow or stand still
    raceDayWorld?.updatePitChoreography?.(t, breakageRate);
    crowdSystem.update(camPos);
    updateScenery(rDt * breakageRate);
  };

  // Register precast track concrete walls (props type 2) & world concrete/v1-Armco linear barriers
  // into barrierSegments so snapScuffToBarrier snaps scuffs strictly onto true lateral barrier faces.
  const pushBoxBarrierSeg = (pos, yaw, half, kind) => {
    const alongZ = half[2] > half[0];
    const halfLen = alongZ ? half[2] : half[0];
    const halfThick = alongZ ? half[0] : half[2];
    if (halfLen < halfThick * 1.4 || halfLen < 0.25) return; // skip square pillars/columns
    const angle = yaw - (alongZ ? Math.PI / 2 : 0);
    const dx = Math.cos(angle), dz = -Math.sin(angle);
    pushBarrierSeg(
      pos[0] - dx * halfLen, pos[1], pos[2] - dz * halfLen,
      pos[0] + dx * halfLen, pos[1], pos[2] + dz * halfLen,
      halfThick, kind, null,
    );
  };
  if (props) {
    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      if (p.type === 2) pushBoxBarrierSeg(p.pos, p.yaw, p.half, 3);
    }
  }
  for (let i = 0; i < worldColliders.length; i++) {
    const c = worldColliders[i];
    if (c.kind === COLLIDER_KIND.CONCRETE_WALL) pushBoxBarrierSeg(c.pos, c.yaw, c.half, 3);
    else if (!props && c.kind === COLLIDER_KIND.ARMCO_RAIL) pushBoxBarrierSeg(c.pos, c.yaw, c.half, 2);
  }
  // ------------------------------------------- Pre-Indexed O(1) Destructible World API (ZERO runtime allocs!)
  const DESTR_VERT_CELL = 4.0;
  const DESTR_INST_CELL = 6.0;
  const DESTR_TIRE_CELL = 5.0;
  const DESTR_SEG_CELL = 8.0;
  const cellKey = (gx, gz) => (gx + 4096) * 8192 + (gz + 4096);

  const indexDeformMesh = (mesh) => {
    const geo = mesh.geometry;
    const posAttr = geo.attributes.position;
    const normAttr = geo.attributes.normal;
    const arr = posAttr.array;
    const vCount = posAttr.count;
    const grid = new Map();
    for (let vi = 0; vi < vCount; vi++) {
      const gx = Math.floor(arr[vi * 3] / DESTR_VERT_CELL);
      const gz = Math.floor(arr[vi * 3 + 2] / DESTR_VERT_CELL);
      const key = cellKey(gx, gz);
      let bucket = grid.get(key);
      if (!bucket) { bucket = []; grid.set(key, bucket); }
      bucket.push(vi);
    }
    // Lightweight CSR vertex -> incident triangle adjacency for < 0.15 ms local-only normal updates
    const idxAttr = geo.index;
    let vertTriOffset = null;
    let vertTriData = null;
    let triVisitToken = null;
    if (idxAttr && normAttr) {
      const idxArr = idxAttr.array;
      const triCount = geo.userData.faces ?? ((idxArr.length / 3) | 0);
      const counts = new Int32Array(vCount);
      for (let i = 0; i < triCount * 3; i++) {
        const vi = idxArr[i];
        if (vi >= 0 && vi < vCount) counts[vi]++;
      }
      vertTriOffset = new Int32Array(vCount + 1);
      for (let vi = 0; vi < vCount; vi++) {
        vertTriOffset[vi + 1] = vertTriOffset[vi] + counts[vi];
      }
      vertTriData = new Int32Array(vertTriOffset[vCount]);
      const writeCursor = Int32Array.from(vertTriOffset);
      for (let t = 0; t < triCount; t++) {
        const b = t * 3;
        const a = idxArr[b], bb = idxArr[b + 1], c = idxArr[b + 2];
        if (a >= 0 && a < vCount) vertTriData[writeCursor[a]++] = t;
        if (bb >= 0 && bb < vCount) vertTriData[writeCursor[bb]++] = t;
        if (c >= 0 && c < vCount) vertTriData[writeCursor[c]++] = t;
      }
      triVisitToken = new Int32Array(triCount);
    } else if (normAttr) {
      triVisitToken = new Int32Array((vCount / 3) | 0);
    }
    const perim = mesh.userData?.perimDeform ?? null;
    return {
      mesh,
      origPos: Float32Array.from(arr),
      origNorm: normAttr ? Float32Array.from(normAttr.array) : null,
      grid,
      vertTriOffset,
      vertTriData,
      triVisitToken,
      normVisitToken: normAttr ? new Int32Array(vCount) : null,
      dirtyFlag: new Uint8Array(vCount),
      dirtyList: new Int32Array(vCount),
      dirtyCount: 0,
      dirtyNormFlag: normAttr ? new Uint8Array(vCount) : null,
      dirtyNormList: normAttr ? new Int32Array(vCount) : null,
      dirtyNormCount: 0,
      isDirty: false,
      perimLocalH: perim ? perim.localH : null,
      isPerimRail: Boolean(perim?.isRail),
      vState: perim ? new Float32Array(vCount * 4) : null,
      vCrimp: perim?.isRail ? new Float32Array(vCount * 2) : null,
    };
  };

  const armcoMeshIndices = armcoDeformMeshes.map(indexDeformMesh);
  const fasciaIndex = tireFasciaMesh ? indexDeformMesh(tireFasciaMesh) : null;
  const deformEntryByMesh = new Map();
  for (let i = 0; i < armcoMeshIndices.length; i++) {
    deformEntryByMesh.set(armcoMeshIndices[i].mesh, armcoMeshIndices[i]);
  }
  const boardEntry = deformEntryByMesh.get(group.getObjectByName("Fence cloth")) ?? null;
  const barrierSegGrid = new Map();
  for (let si = 0; si < barrierSegments.length; si++) {
    const seg = barrierSegments[si];
    if (seg.deformMesh) seg.deformEntry = deformEntryByMesh.get(seg.deformMesh) ?? null;
    const minX = Math.min(seg.ax, seg.bx) - 0.5;
    const maxX = Math.max(seg.ax, seg.bx) + 0.5;
    const minZ = Math.min(seg.az, seg.bz) - 0.5;
    const maxZ = Math.max(seg.az, seg.bz) + 0.5;
    const gx0 = Math.floor(minX / DESTR_SEG_CELL);
    const gx1 = Math.floor(maxX / DESTR_SEG_CELL);
    const gz0 = Math.floor(minZ / DESTR_SEG_CELL);
    const gz1 = Math.floor(maxZ / DESTR_SEG_CELL);
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const key = cellKey(gx, gz);
        let bucket = barrierSegGrid.get(key);
        if (!bucket) { bucket = []; barrierSegGrid.set(key, bucket); }
        bucket.push(seg);
      }
    }
  }

  let maxDeformVerts = 1;
  for (let i = 0; i < armcoMeshIndices.length; i++) {
    const c = armcoMeshIndices[i].dirtyFlag.length;
    if (c > maxDeformVerts) maxDeformVerts = c;
  }
  if (fasciaIndex && fasciaIndex.dirtyFlag.length > maxDeformVerts) {
    maxDeformVerts = fasciaIndex.dirtyFlag.length;
  }
  const _localMovedVerts = new Int32Array(maxDeformVerts);
  const _localNormVerts = new Int32Array(maxDeformVerts);
  let _localNormalToken = 1;

  const instGroups = [];
  const instGrid = new Map();
  const addInstToGrid = (groupIdx, instIdx, x, z) => {
    const key = cellKey(Math.floor(x / DESTR_INST_CELL), Math.floor(z / DESTR_INST_CELL));
    let bucket = instGrid.get(key);
    if (!bucket) { bucket = []; instGrid.set(key, bucket); }
    bucket.push(groupIdx, instIdx);
  };
  for (let pi = 0; pi < armcoDeformPosts.length; pi++) {
    const mesh = armcoDeformPosts[pi];
    const gIdx = instGroups.length;
    const origMat = Float32Array.from(mesh.instanceMatrix.array);
    const cnt = mesh.count;
    const perimPostMeta = mesh.userData?.perimPostMeta ?? null;
    instGroups.push({
      mesh,
      origMat,
      dirtyFlag: new Uint8Array(cnt),
      dirtyList: new Int32Array(cnt),
      dirtyCount: 0,
      isDirty: false,
      isRail: false,
      isPerimPost: Boolean(perimPostMeta),
      perimPostMeta,
      postState: perimPostMeta ? new Float32Array(cnt * 4) : null,
      visitTokens: new Int32Array(cnt),
    });
    for (let i = 0; i < cnt; i++) {
      addInstToGrid(gIdx, i, origMat[i * 16 + 12], origMat[i * 16 + 14]);
    }
  }
  for (let ri = 0; ri < armcoDeformRails.length; ri++) {
    const { mesh, spansByLocal } = armcoDeformRails[ri];
    const gIdx = instGroups.length;
    const origMat = Float32Array.from(mesh.instanceMatrix.array);
    const cnt = mesh.count;
    instGroups.push({
      mesh,
      origMat,
      dirtyFlag: new Uint8Array(cnt),
      dirtyList: new Int32Array(cnt),
      dirtyCount: 0,
      isDirty: false,
      isRail: true,
      isPerimPost: false,
      perimPostMeta: null,
      postState: null,
      visitTokens: new Int32Array(cnt),
    });
    for (let i = 0; i < cnt; i++) {
      const sp = spansByLocal[i];
      if (sp) {
        addInstToGrid(gIdx, i, sp[0], sp[1]);
        addInstToGrid(gIdx, i, (sp[0] + sp[2]) * 0.5, (sp[1] + sp[3]) * 0.5);
        addInstToGrid(gIdx, i, sp[2], sp[3]);
      } else {
        addInstToGrid(gIdx, i, origMat[i * 16 + 12], origMat[i * 16 + 14]);
      }
    }
  }

  const tireGrid = new Map();
  for (let ti = 0; ti < tireWallRecords.length; ti++) {
    const rec = tireWallRecords[ti];
    const key = cellKey(Math.floor(rec.x / DESTR_TIRE_CELL), Math.floor(rec.z / DESTR_TIRE_CELL));
    let bucket = tireGrid.get(key);
    if (!bucket) { bucket = []; tireGrid.set(key, bucket); }
    bucket.push(rec);
  }

  // Scratch buffers & dirty lists (ZERO per-call allocations!)
  const _dM4 = new THREE.Matrix4();
  const _dPos = new THREE.Vector3();
  const _dQuat = new THREE.Quaternion();
  const _dTiltQ = new THREE.Quaternion();
  const _dAxis = new THREE.Vector3();
  const _dUp = new THREE.Vector3(0, 1, 0);
  const _dScl = new THREE.Vector3();
  const _dZero = new THREE.Matrix4().makeScale(0, 0, 0);
  const _tireCands = [];
  const _dirtyTires = [];
  const _dirtyBroken = [];
  const _dirtyTrees = [];
  const _leafTint = new THREE.Color();
  let _instVisitToken = 1;
  let _tireVisitToken = 1;
  let _segVisitToken = 1;

  // Unified perimeter fence deformation parameters shared bit-for-bit across
  // Perimeter rails, Perimeter top rails, Perimeter catch-fence mesh & Perimeter uprights
  // so posts, mesh, top rail & W-beams stay 100% welded at every height with zero detachment!
  // (metres and slope for a hit of the given severity; 1 is about 65 km/h into the rail, 2 the worst there is).
  // A light scrape can never add up to the bend of a heavy crash.
  const bendRadius = (sev) => 2.6 + 0.9 * sev;
  const bendBase = (sev) => 0.08 + 0.21 * sev;   // foot of the post, pushed through the ground
  const bendTilt = (sev) => 0.05 + 0.18 * sev;   // lean of post, mesh and top rail
  const bendCrimp = (sev) => 0.05 + 0.08 * sev;  // extra dent of the rail between posts
  const BEND_MAX = 0.82;
  const growTo = (len, step, cap) => Math.max(len, Math.min(cap, len + step));

  const recomputeLocalNormals = (entry, movedCount) => {
    const geo = entry.mesh.geometry;
    const posAttr = geo.attributes.position;
    const arr = posAttr.array;
    posAttr.needsUpdate = true;
    const normAttr = geo.attributes.normal;
    if (normAttr && entry.origNorm) {
      const nArr = normAttr.array;
      const oNorm = entry.origNorm;
      const tok = ++_localNormalToken;
      const idxAttr = geo.index;
      if (idxAttr && entry.vertTriOffset && entry.vertTriData) {
        // Indexed geometry: accumulate & normalize exact area-weighted face normals ONLY for
        // the touched triangles + 1-ring boundary vertices (< 0.15 ms vs 40 ms full-mesh rebuild!).
        const idxArr = idxAttr.array;
        const offsets = entry.vertTriOffset;
        const triData = entry.vertTriData;
        const triTok = entry.triVisitToken;
        const nrmTok = entry.normVisitToken;
        const dNormFlag = entry.dirtyNormFlag;
        const dNormList = entry.dirtyNormList;
        let normVertCount = 0;

        for (let mi = 0; mi < movedCount; mi++) {
          const vi = _localMovedVerts[mi];
          const start = offsets[vi];
          const end = offsets[vi + 1];
          for (let p = start; p < end; p++) {
            const tri = triData[p];
            if (triTok[tri] === tok) continue;
            triTok[tri] = tok;
            const tb = tri * 3;
            for (let c = 0; c < 3; c++) {
              const u = idxArr[tb + c];
              if (nrmTok[u] !== tok) {
                nrmTok[u] = tok;
                _localNormVerts[normVertCount++] = u;
                if (!dNormFlag[u]) {
                  dNormFlag[u] = 1;
                  dNormList[entry.dirtyNormCount++] = u;
                }
              }
            }
          }
        }

        for (let ni = 0; ni < normVertCount; ni++) {
          const u = _localNormVerts[ni];
          const start = offsets[u];
          const end = offsets[u + 1];
          let sx = 0, sy = 0, sz = 0;
          for (let p = start; p < end; p++) {
            const tb = triData[p] * 3;
            const ia = idxArr[tb] * 3;
            const ib = idxArr[tb + 1] * 3;
            const ic = idxArr[tb + 2] * 3;
            const ax = arr[ia], ay = arr[ia + 1], az = arr[ia + 2];
            const e1x = arr[ib] - ax, e1y = arr[ib + 1] - ay, e1z = arr[ib + 2] - az;
            const e2x = arr[ic] - ax, e2y = arr[ic + 1] - ay, e2z = arr[ic + 2] - az;
            sx += e1y * e2z - e1z * e2y;
            sy += e1z * e2x - e1x * e2z;
            sz += e1x * e2y - e1y * e2x;
          }
          const len = Math.hypot(sx, sy, sz);
          const u3 = u * 3;
          if (len > 1e-12) {
            const inv = 1 / len;
            nArr[u3] = sx * inv;
            nArr[u3 + 1] = sy * inv;
            nArr[u3 + 2] = sz * inv;
          } else {
            nArr[u3] = oNorm[u3];
            nArr[u3 + 1] = oNorm[u3 + 1];
            nArr[u3 + 2] = oNorm[u3 + 2];
          }
        }
      } else if (entry.triVisitToken) {
        // Non-indexed geometry: each vertex vi belongs exclusively to triangle (vi / 3) | 0
        const triTok = entry.triVisitToken;
        const dNormFlag = entry.dirtyNormFlag;
        const dNormList = entry.dirtyNormList;
        for (let mi = 0; mi < movedCount; mi++) {
          const tri = (_localMovedVerts[mi] / 3) | 0;
          if (triTok[tri] === tok) continue;
          triTok[tri] = tok;
          const v0 = tri * 3;
          const ia = v0 * 3, ib = ia + 3, ic = ia + 6;
          const ax = arr[ia], ay = arr[ia + 1], az = arr[ia + 2];
          const e1x = arr[ib] - ax, e1y = arr[ib + 1] - ay, e1z = arr[ib + 2] - az;
          const e2x = arr[ic] - ax, e2y = arr[ic + 1] - ay, e2z = arr[ic + 2] - az;
          let sx = e1y * e2z - e1z * e2y;
          let sy = e1z * e2x - e1x * e2z;
          let sz = e1x * e2y - e1y * e2x;
          const len = Math.hypot(sx, sy, sz);
          if (len > 1e-12) {
            const inv = 1 / len;
            sx *= inv; sy *= inv; sz *= inv;
            nArr[ia] = sx; nArr[ia + 1] = sy; nArr[ia + 2] = sz;
            nArr[ib] = sx; nArr[ib + 1] = sy; nArr[ib + 2] = sz;
            nArr[ic] = sx; nArr[ic + 1] = sy; nArr[ic + 2] = sz;
          }
          for (let c = 0; c < 3; c++) {
            const u = v0 + c;
            if (!dNormFlag[u]) {
              dNormFlag[u] = 1;
              dNormList[entry.dirtyNormCount++] = u;
            }
          }
        }
      }
      normAttr.needsUpdate = true;
    }
    entry.isDirty = true;
  };

  const deformMeshInward = (entry, wx, wy, wz, pushX, pushY, pushZ, radius, maxDent, maxTotalDent) => {
    if (!entry) return false;
    const geo = entry.mesh.geometry;
    const posAttr = geo.attributes.position;
    const arr = posAttr.array;
    const orig = entry.origPos;
    const r2 = radius * radius;
    const gx0 = Math.floor((wx - radius) / DESTR_VERT_CELL);
    const gx1 = Math.floor((wx + radius) / DESTR_VERT_CELL);
    const gz0 = Math.floor((wz - radius) / DESTR_VERT_CELL);
    const gz1 = Math.floor((wz + radius) / DESTR_VERT_CELL);
    let movedCount = 0;
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const bucket = entry.grid.get(cellKey(gx, gz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const vi = bucket[bi];
          const o = vi * 3;
          const px = arr[o], py = arr[o + 1], pz = arr[o + 2];
          const dx = px - wx, dy = py - wy, dz = pz - wz;
          const d2 = dx * dx + dz * dz + dy * dy * 0.25;
          if (d2 >= r2) continue;
          const d = Math.sqrt(d2);
          const t = 1 - d / radius;
          const w = t * t * (3 - 2 * t);
          const crease = 0.88 + 0.12 * Math.cos(d * 5.8);
          const delta = maxDent * w * crease;
          let nx = px + pushX * delta;
          let ny = py + pushY * delta;
          let nz = pz + pushZ * delta;
          const tx = nx - orig[o], ty = ny - orig[o + 1], tz = nz - orig[o + 2];
          const tLen = Math.hypot(tx, ty, tz);
          const lim = Math.max(maxTotalDent, Math.hypot(px - orig[o], py - orig[o + 1], pz - orig[o + 2]));
          if (tLen > lim) {
            const sc = lim / tLen;
            nx = orig[o] + tx * sc;
            ny = orig[o + 1] + ty * sc;
            nz = orig[o + 2] + tz * sc;
          }
          arr[o] = nx;
          arr[o + 1] = ny;
          arr[o + 2] = nz;
          if (!entry.dirtyFlag[vi]) {
            entry.dirtyFlag[vi] = 1;
            entry.dirtyList[entry.dirtyCount++] = vi;
          }
          _localMovedVerts[movedCount++] = vi;
        }
      }
    }
    if (movedCount > 0) {
      recomputeLocalNormals(entry, movedCount);
      return true;
    }
    return false;
  };

  /** Add one hit to the bend of a rail vertex or a post: state = base x, z, lean x, z. */
  const bendState = (a, o, pushX, pushZ, sev, w) => {
    for (let k = 0; k < 4; k += 2) {
      const cap = (k ? bendTilt(sev) : bendBase(sev)) * w, step = cap * 0.9;
      const was = Math.hypot(a[o + k], a[o + k + 1]);
      const x = a[o + k] + pushX * step, z = a[o + k + 1] + pushZ * step, len = Math.hypot(x, z);
      const lim = growTo(was, step, cap), sc = len > lim ? lim / len : 1;
      a[o + k] = x * sc;
      a[o + k + 1] = z * sc;
    }
  };

  // Co-deform continuous Perimeter rails, Perimeter top rails & Perimeter catch-fence mesh
  // using the EXACT same base shift + ground-pivot lean curve as Perimeter uprights!
  const deformPerimeterMesh = (entry, wx, wz, pushX, pushZ, sev) => {
    if (!entry || !entry.perimLocalH || !entry.vState) return false;
    const geo = entry.mesh.geometry;
    const arr = geo.attributes.position.array;
    const orig = entry.origPos;
    const locH = entry.perimLocalH;
    const vState = entry.vState;
    const vCrimp = entry.vCrimp;
    const isRail = entry.isPerimRail;
    const rad = bendRadius(sev), r2 = rad * rad;
    const gx0 = Math.floor((wx - rad) / DESTR_VERT_CELL);
    const gx1 = Math.floor((wx + rad) / DESTR_VERT_CELL);
    const gz0 = Math.floor((wz - rad) / DESTR_VERT_CELL);
    const gz1 = Math.floor((wz + rad) / DESTR_VERT_CELL);
    let movedCount = 0;
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const bucket = entry.grid.get(cellKey(gx, gz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const vi = bucket[bi];
          const o = vi * 3;
          // Evaluate radial falloff from undeformed XZ so rail, fence, top rail & post stay bit-for-bit coupled!
          const dx = orig[o] - wx;
          const dz = orig[o + 2] - wz;
          const d2 = dx * dx + dz * dz;
          if (d2 >= r2) continue;
          const d = Math.sqrt(d2);
          const t = 1 - d / rad;
          const w = t * t * (3 - 2 * t);
          if (w < 0.005) continue;

          const s4 = vi * 4;
          bendState(vState, s4, pushX, pushZ, sev, w);
          const bx = vState[s4], bz = vState[s4 + 1], lx = vState[s4 + 2], lz = vState[s4 + 3];

          const invA = 1 / Math.hypot(lx, 1.0, lz);
          const ax = lx * invA;
          const ay = invA;
          const az = lz * invA;
          const h = locH[vi];
          let offX = bx + h * ax;
          let offY = h * (ay - 1.0);
          let offZ = bz + h * az;

          if (isRail && vCrimp) {
            // Subtle pressed-steel W-beam inward crease peaking at mid-rail height (tapers to 0 at fence junction)
            const cW = Math.max(0, 1 - Math.abs(h - 0.56) / 0.54);
            const crease = 0.88 + 0.12 * Math.cos(d * 5.8);
            const crimpCap = bendCrimp(sev) * w * crease * cW;
            const c2 = vi * 2;
            const was = Math.hypot(vCrimp[c2], vCrimp[c2 + 1]);
            let cx = vCrimp[c2] + pushX * crimpCap * 0.9;
            let cz = vCrimp[c2 + 1] + pushZ * crimpCap * 0.9;
            const cLen = Math.hypot(cx, cz), cMax = growTo(was, crimpCap * 0.9, crimpCap);
            if (cLen > cMax) { cx *= cMax / cLen; cz *= cMax / cLen; }
            vCrimp[c2] = cx;
            vCrimp[c2 + 1] = cz;
            offX += cx;
            offZ += cz;
            offY -= 0.035 * w * cW;
            const totXZ = Math.hypot(offX, offZ);
            if (totXZ > BEND_MAX) {
              const sc = BEND_MAX / totXZ;
              offX *= sc; offZ *= sc;
            }
          }

          arr[o] = orig[o] + offX;
          arr[o + 1] = orig[o + 1] + offY;
          arr[o + 2] = orig[o + 2] + offZ;
          if (!entry.dirtyFlag[vi]) {
            entry.dirtyFlag[vi] = 1;
            entry.dirtyList[entry.dirtyCount++] = vi;
          }
          _localMovedVerts[movedCount++] = vi;
        }
      }
    }
    if (movedCount > 0) {
      recomputeLocalNormals(entry, movedCount);
      return true;
    }
    return false;
  };

  // Zero-alloc nearest barrier segment query (rejects internal Box3D end-cap ±tangent normals!)
  let _nearSeg = null;
  let _nearCx = 0, _nearCy = 0, _nearCz = 0;
  const findNearestBarrierSeg = (wx, wz, maxDist = 2.6) => {
    _nearSeg = null;
    const rad = Math.max(3.5, maxDist + 1.0);
    const gx0 = Math.floor((wx - rad) / DESTR_SEG_CELL);
    const gx1 = Math.floor((wx + rad) / DESTR_SEG_CELL);
    const gz0 = Math.floor((wz - rad) / DESTR_SEG_CELL);
    const gz1 = Math.floor((wz + rad) / DESTR_SEG_CELL);
    const tok = ++_segVisitToken;
    let bestDist = maxDist;
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const bucket = barrierSegGrid.get(cellKey(gx, gz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const seg = bucket[bi];
          if (seg.visitToken === tok) continue;
          seg.visitToken = tok;
          const rx = wx - seg.ax, rz = wz - seg.az;
          const proj = rx * seg.tx + rz * seg.tz;
          const clamped = proj < 0 ? 0 : (proj > seg.len ? seg.len : proj);
          const cx = seg.ax + seg.tx * clamped;
          const cz = seg.az + seg.tz * clamped;
          const lat = (wx - cx) * seg.nx + (wz - cz) * seg.nz;
          const endGap = proj < 0 ? -proj : (proj > seg.len ? proj - seg.len : 0);
          const latGap = Math.max(0, Math.abs(lat) - seg.halfThick);
          const dist = Math.hypot(latGap, endGap);
          if (dist < bestDist) {
            bestDist = dist;
            _nearSeg = seg;
            _nearCx = cx;
            _nearCy = seg.ay + (seg.by - seg.ay) * (seg.len > 1e-4 ? clamped / seg.len : 0.5);
            _nearCz = cz;
          }
        }
      }
    }
    return _nearSeg;
  };

  /**
   * Snap an impact wall-scuff decal strictly onto the verified lateral face of the nearest
   * perimeter Armco, guardrail, or concrete barrier — rejecting Box3D end-cap ±tangent normals,
   * guaranteeing dot(outNorm, carPos - hitPos) > 0, and reading the live post-deformation
   * barrier surface after deformArmco() has pushed the steel inward (ZERO allocations!).
   * Returns barrier kind: 0=unmatched/rock, 1=3-course perimeter Armco, 2=guardrail, 3=concrete wall.
   */
  const snapScuffToBarrier = (worldPos, worldNormal, carPos, outPos, outNorm) => {
    if (!worldPos || !outPos || !outNorm) return 0;
    const wx = Array.isArray(worldPos) ? worldPos[0] : worldPos.x;
    const wy = Array.isArray(worldPos) ? worldPos[1] : worldPos.y;
    const wz = Array.isArray(worldPos) ? worldPos[2] : worldPos.z;
    if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) return 0;

    let inNx = worldNormal ? (Array.isArray(worldNormal) ? worldNormal[0] : worldNormal.x) : 0;
    let inNy = worldNormal ? (Array.isArray(worldNormal) ? worldNormal[1] : worldNormal.y) : 0;
    let inNz = worldNormal ? (Array.isArray(worldNormal) ? worldNormal[2] : worldNormal.z) : 1;
    const inLen = Math.hypot(inNx, inNy, inNz);
    if (inLen > 1e-5) { inNx /= inLen; inNy /= inLen; inNz /= inLen; }
    else { inNx = 0; inNy = 0; inNz = 1; }

    let hasCar = false;
    let carX = wx + inNx, carY = wy + inNy, carZ = wz + inNz;
    if (carPos) {
      const cx = Array.isArray(carPos) ? carPos[0] : carPos.x;
      const cy = Array.isArray(carPos) ? carPos[1] : carPos.y;
      const cz = Array.isArray(carPos) ? carPos[2] : carPos.z;
      if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz)) {
        hasCar = true;
        carX = cx; carY = cy; carZ = cz;
      }
    }

    const seg = findNearestBarrierSeg(wx, wz, 2.6);
    if (!seg) {
      outPos.set(wx, wy, wz);
      let fnx = inNx, fny = inNy, fnz = inNz;
      if (hasCar) {
        const dotCar = fnx * (carX - wx) + fny * (carY - wy) + fnz * (carZ - wz);
        if (dotCar < 0) { fnx = -fnx; fny = -fny; fnz = -fnz; }
      }
      outNorm.set(fnx, fny, fnz);
      return 0;
    }

    // Reject internal Box3D end-cap ±tangent normals: always use the true lateral barrier face normal
    const toCarX = carX - _nearCx;
    const toCarZ = carZ - _nearCz;
    const sideDot = hasCar
      ? (toCarX * seg.nx + toCarZ * seg.nz)
      : (inNx * seg.nx + inNz * seg.nz);
    let sideSign = 1;
    if (Math.abs(sideDot) > 1e-4) {
      sideSign = sideDot >= 0 ? 1 : -1;
    } else {
      const hitSide = (wx - _nearCx) * seg.nx + (wz - _nearCz) * seg.nz;
      sideSign = hitSide >= 0 ? 1 : -1;
    }
    const fnx = seg.nx * sideSign;
    const fnz = seg.nz * sideSign;

    let snappedLat = seg.halfThick;
    let outNx = fnx;
    let outNz = fnz;

    const entry = seg.deformEntry;
    if (entry) {
      // Sample current post-deformation outer W-beam crest vertices facing the car!
      const arr = entry.mesh.geometry.attributes.position.array;
      const orig = entry.origPos;
      const queryRad = 1.65;
      const gx0 = Math.floor((_nearCx - queryRad) / DESTR_VERT_CELL);
      const gx1 = Math.floor((_nearCx + queryRad) / DESTR_VERT_CELL);
      const gz0 = Math.floor((_nearCz - queryRad) / DESTR_VERT_CELL);
      const gz1 = Math.floor((_nearCz + queryRad) / DESTR_VERT_CELL);
      const targetY = seg.kind === 1
        ? THREE.MathUtils.clamp(wy, _nearCy + 0.34, _nearCy + 0.86)
        : _nearCy;
      const minRidgeLat = seg.halfThick * 0.50;
      const maxRidgeLat = seg.halfThick * 1.55;
      let sumLat = 0, sumW = 0;
      let maxCrestLat = -Infinity;
      let aheadLat = 0, aheadS = 0, aheadW = 0;
      let behindLat = 0, behindS = 0, behindW = 0;

      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const bucket = entry.grid.get(cellKey(gx, gz));
          if (!bucket) continue;
          for (let bi = 0; bi < bucket.length; bi++) {
            const vi = bucket[bi];
            const o = vi * 3;
            const ox = orig[o], oy = orig[o + 1], oz = orig[o + 2];
            if (Math.abs(oy - targetY) > 0.58) continue;
            const rx = ox - _nearCx, rz = oz - _nearCz;
            const dAlong = rx * seg.tx + rz * seg.tz;
            if (Math.abs(dAlong) > 1.55) continue;
            const lat = rx * fnx + rz * fnz, behind = entry.isPerimRail && lat < 0; // the fence has its sheet on one side only
            const origLat = behind ? -lat : lat;
            if (origLat < minRidgeLat || origLat > maxRidgeLat) continue;

            const curLat = (arr[o] - _nearCx) * fnx + (arr[o + 2] - _nearCz) * fnz + (behind ? 2 * origLat : 0);
            if (Math.abs(dAlong) <= 0.72 && Math.abs(oy - targetY) <= 0.42 && curLat > maxCrestLat) {
              maxCrestLat = curLat;
            }
            const w = 1 / (0.12 + dAlong * dAlong);
            sumLat += curLat * w;
            sumW += w;
            if (dAlong > 0.18) {
              aheadLat += curLat * w;
              aheadS += dAlong * w;
              aheadW += w;
            } else if (dAlong < -0.18) {
              behindLat += curLat * w;
              behindS += dAlong * w;
              behindW += w;
            }
          }
        }
      }
      if (sumW > 1e-4) {
        const avgLat = sumLat / sumW;
        snappedLat = Number.isFinite(maxCrestLat) ? Math.max(avgLat, maxCrestLat) : avgLat;
        if (aheadW > 1e-4 && behindW > 1e-4) {
          const ds = (aheadS / aheadW) - (behindS / behindW);
          if (ds > 0.25) {
            const slope = THREE.MathUtils.clamp(
              ((aheadLat / aheadW) - (behindLat / behindW)) / ds,
              -0.32,
              0.32,
            );
            const rxN = fnx - slope * seg.tx;
            const rzN = fnz - slope * seg.tz;
            const rLen = Math.hypot(rxN, rzN);
            if (rLen > 1e-4) {
              outNx = rxN / rLen;
              outNz = rzN / rLen;
            }
          }
        }
      }
      // Where advertising boards stand before the rail the mark is on the board, as far as that has been pushed back
      if (boardEntry && seg.kind === 1) {
        const at = boardEntry.mesh.geometry.attributes.position.array, was = boardEntry.origPos;
        let lat = 0, weight = 0;
        for (let gz = gz0; gz <= gz1; gz++) for (let gx = gx0; gx <= gx1; gx++) {
          const bucket = boardEntry.grid.get(cellKey(gx, gz));
          if (!bucket) continue;
          for (let bi = 0; bi < bucket.length; bi++) {
            const o = bucket[bi] * 3, rx = was[o] - _nearCx, rz = was[o + 2] - _nearCz, dAlong = rx * seg.tx + rz * seg.tz, before = rx * fnx + rz * fnz;
            if (Math.abs(dAlong) > 1.55 || before < 0.1 || before > 0.2 || Math.abs(was[o + 1] - _nearCy - 0.58) > 0.6) continue;
            const w = 1 / (0.12 + dAlong * dAlong);
            lat += ((at[o] - _nearCx) * fnx + (at[o + 2] - _nearCz) * fnz) * w;
            weight += w;
          }
        }
        if (weight > 0) snappedLat = Math.max(snappedLat, lat / weight + 0.012);
      }
    }

    outPos.set(_nearCx + fnx * snappedLat, wy, _nearCz + fnz * snappedLat);
    outNorm.set(outNx, 0, outNz);
    return seg.kind;
  };

  const deformArmco = (worldPos, worldNormal, severity = 1.0, carPos = null) => {
    if (!worldPos) return false;
    const wx = Array.isArray(worldPos) ? worldPos[0] : worldPos.x;
    const wy = Array.isArray(worldPos) ? worldPos[1] : worldPos.y;
    const wz = Array.isArray(worldPos) ? worldPos[2] : worldPos.z;
    if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) return false;

    let nx = worldNormal ? (Array.isArray(worldNormal) ? worldNormal[0] : worldNormal.x) : 0;
    let nz = worldNormal ? (Array.isArray(worldNormal) ? worldNormal[2] : worldNormal.z) : 1;
    const nLen = Math.hypot(nx, nz);
    if (nLen > 1e-4) { nx /= nLen; nz /= nLen; }
    else { nx = 0; nz = 1; }

    // Reject internal Box3D end-cap ±tangent seam normals so rails bend cleanly INWARD, never lengthwise!
    const nearSeg = findNearestBarrierSeg(wx, wz, 2.2);
    if (nearSeg && (nearSeg.kind === 1 || nearSeg.kind === 2)) {
      const tanAlign = Math.abs(nx * nearSeg.tx + nz * nearSeg.tz);
      if (tanAlign > 0.85) {
        let sideSign = 1;
        if (carPos) {
          const cx = Array.isArray(carPos) ? carPos[0] : carPos.x;
          const cz = Array.isArray(carPos) ? carPos[2] : carPos.z;
          if (Number.isFinite(cx) && Number.isFinite(cz)) {
            sideSign = ((cx - _nearCx) * nearSeg.nx + (cz - _nearCz) * nearSeg.nz) >= 0 ? 1 : -1;
          }
        } else {
          const hitDot = (wx - _nearCx) * nearSeg.nx + (wz - _nearCz) * nearSeg.nz;
          if (Math.abs(hitDot) > 1e-4) sideSign = hitDot >= 0 ? 1 : -1;
        }
        nx = nearSeg.nx * sideSign;
        nz = nearSeg.nz * sideSign;
      }
    }

    // Push inward along -worldNormal with slight downward steel crimp
    const pushX = -nx;
    const pushY = -0.07;
    const pushZ = -nz;
    const sev = THREE.MathUtils.clamp(Number(severity) || 0.5, 0.1, 2.0);
    // A low strike dents steel without tearing the advertising cloth metres above it.
    if (nearSeg?.kind === 1 && sev > 0.85 && wy >= _nearCy + MESH_BASE_Y) {
      tearFence(_nearCx, wy, _nearCz, nearSeg.tx, nearSeg.tz, 0.45 + 0.58 * sev);
    }
    const radius = 2.3 + 0.8 * sev;
    const maxDent = 0.10 + sev * 0.30;

    let anyChanged = false;
    for (let mi = 0; mi < armcoMeshIndices.length; mi++) {
      const entry = armcoMeshIndices[mi];
      if (entry.perimLocalH) {
        if (deformPerimeterMesh(entry, wx, wz, pushX, pushZ, sev)) anyChanged = true;
      } else {
        if (deformMeshInward(entry, wx, wy, wz, pushX, pushY, pushZ, radius, maxDent, Math.min(BEND_MAX, 0.12 + sev * 0.36))) {
          anyChanged = true;
        }
      }
    }

    // Bend nearby Armco steel I-posts, reflectors & ground-pivoted Perimeter uprights
    const pRad = 2.8 + 0.9 * sev;
    const pRad2 = pRad * pRad;
    const perimRad = bendRadius(sev), perimRad2 = perimRad * perimRad;
    const gx0 = Math.floor((wx - pRad) / DESTR_INST_CELL);
    const gx1 = Math.floor((wx + pRad) / DESTR_INST_CELL);
    const gz0 = Math.floor((wz - pRad) / DESTR_INST_CELL);
    const gz1 = Math.floor((wz + pRad) / DESTR_INST_CELL);
    const tok = ++_instVisitToken;
    // Bend axis = cross(UP, pushDir) = (pushZ, 0, -pushX)
    _dAxis.set(pushZ, 0, -pushX);
    if (_dAxis.lengthSq() < 1e-6) _dAxis.set(1, 0, 0);
    else _dAxis.normalize();

    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const bucket = instGrid.get(cellKey(gx, gz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi += 2) {
          const gIdx = bucket[bi];
          const instIdx = bucket[bi + 1];
          const grp = instGroups[gIdx];
          if (grp.visitTokens[instIdx] === tok) continue;
          grp.visitTokens[instIdx] = tok;
          const off = instIdx * 16;
          const ox = grp.origMat[off + 12], oy = grp.origMat[off + 13], oz = grp.origMat[off + 14];
          const dx = ox - wx, dz = oz - wz;
          const d2 = dx * dx + dz * dz;

          if (grp.isPerimPost && grp.postState && grp.perimPostMeta) {
            if (d2 >= perimRad2) continue;
            const d = Math.sqrt(d2);
            const t = 1 - d / perimRad;
            const w = t * t * (3 - 2 * t);
            if (w < 0.005) continue;

            const s4 = instIdx * 4, ps = grp.postState;
            bendState(ps, s4, pushX, pushZ, sev, w);
            const bx = ps[s4], bz = ps[s4 + 1], lx = ps[s4 + 2], lz = ps[s4 + 3];

            // Exact ground-base pivot matching deformPerimeterMesh -> ZERO top-rail/fence detachment!
            const meta = grp.perimPostMeta[instIdx];
            const invA = 1 / Math.hypot(lx, 1.0, lz);
            const ax = lx * invA, ay = invA, az = lz * invA;
            _dPos.set(
              ox + bx + meta.midLocalY * ax,
              meta.groundY + meta.midLocalY * ay,
              oz + bz + meta.midLocalY * az,
            );
            _dAxis.set(ax, ay, az);
            _dQuat.setFromUnitVectors(_dUp, _dAxis);
            meta.leanSign?.(_dQuat, bx, bz);
            if (meta.turn) _dQuat.multiply(meta.turn);
            _dScl.set(1, meta.height, 1);
            _dM4.compose(_dPos, _dQuat, _dScl);
            grp.mesh.setMatrixAt(instIdx, _dM4);
            if (meta.lamp && sev * w > 0.55 && meta.lamp.getX(instIdx) > 0) { // the lamp on it does not survive a big hit
              meta.lamp.setX(instIdx, 0);
              meta.lamp.needsUpdate = true;
            }
          } else {
            const lim2 = grp.isRail ? 36.0 : pRad2;
            if (d2 >= lim2) continue;
            const d = Math.sqrt(d2);
            const falloff = Math.max(0, 1 - d / (grp.isRail ? 6.0 : pRad));
            const w = falloff * falloff * (3 - 2 * falloff);
            if (w < 0.01) continue;

            grp.mesh.getMatrixAt(instIdx, _dM4);
            if (grp.isRail) {
              const shift = Math.min(0.45, (0.10 + sev * 0.20) * w);
              let tx = _dM4.elements[12] + pushX * shift - ox;
              let tz = _dM4.elements[14] + pushZ * shift - oz;
              const tLen = Math.hypot(tx, tz);
              if (tLen > 0.55) { tx *= 0.55 / tLen; tz *= 0.55 / tLen; }
              _dM4.elements[12] = ox + tx;
              _dM4.elements[14] = oz + tz;
              grp.mesh.setMatrixAt(instIdx, _dM4);
            } else {
              _dM4.decompose(_dPos, _dQuat, _dScl);
              _dAxis.set(pushZ, 0, -pushX);
              if (_dAxis.lengthSq() < 1e-6) _dAxis.set(1, 0, 0);
              else _dAxis.normalize();
              // Never further over than this hit can push it
              const leaned = Math.acos(THREE.MathUtils.clamp(_pV.copy(_dUp).applyQuaternion(_dQuat).y, -1, 1));
              const tiltRad = Math.max(0, Math.min((0.08 + sev * 0.16) * w, 0.12 + 0.20 * sev - leaned));
              _dTiltQ.setFromAxisAngle(_dAxis, tiltRad);
              _dQuat.premultiply(_dTiltQ).normalize();
              const was = Math.hypot(_dPos.x - ox, _dPos.z - oz), cap = (0.10 + sev * 0.27) * w;
              let tx = _dPos.x + pushX * cap * 0.9 - ox;
              let tz = _dPos.z + pushZ * cap * 0.9 - oz;
              const tLen = Math.hypot(tx, tz), lim = growTo(was, cap * 0.9, cap);
              if (tLen > lim) { tx *= lim / tLen; tz *= lim / tLen; }
              _dPos.set(ox + tx, oy - 0.04 * w, oz + tz);
              _dM4.compose(_dPos, _dQuat, _dScl);
              grp.mesh.setMatrixAt(instIdx, _dM4);
            }
          }
          if (!grp.dirtyFlag[instIdx]) {
            grp.dirtyFlag[instIdx] = 1;
            grp.dirtyList[grp.dirtyCount++] = instIdx;
          }
          grp.isDirty = true;
          grp.mesh.instanceMatrix.needsUpdate = true;
          anyChanged = true;
        }
      }
    }
    return anyChanged;
  };

  // Three recent pulls on the wire, shared with the advertising fabric it carries.
  const tearing = Array.from({ length: fenceTear.at.value.length }, () => ({ on: false, t: 0, from: 0, to: 0 }));
  let nextTear = 0;
  const tearFence = (x, y, z, tx, tz, size) => {
    let i = -1;
    for (let k = 0; k < tearing.length; k++) {
      const a = fenceTear.at.value[k];
      if (a.w > 0.01 && Math.hypot(a.x - x, a.z - z) < 2.6) i = k;
    }
    const a = fenceTear.at.value[i < 0 ? nextTear : i];
    if (i < 0) {
      i = nextTear;
      nextTear = (nextTear + 1) % tearing.length;
      a.set(x, y, z, 0.02);
      fenceTear.dir.value[i].set(tx, tz, (x * 3.1 + z * 1.7) % 6.28, 0);
    }
    const s = tearing[i];
    if (size <= s.to && s.on) return;
    s.on = true; s.t = 0; s.from = a.w; s.to = Math.max(a.w, size);
  };
  const updateTear = (dt) => {
    for (let i = 0; i < tearing.length; i++) {
      const s = tearing[i];
      if (!s.on) continue;
      s.t += dt;
      const u = Math.min(1, s.t / 0.28);
      fenceTear.at.value[i].w = s.from + (s.to - s.from) * u * (2 - u);
      if (u >= 1) s.on = false;
    }
  };
  const resetTears = () => {
    nextTear = 0;
    for (let i = 0; i < tearing.length; i++) {
      tearing[i].on = false; tearing[i].t = tearing[i].from = tearing[i].to = 0;
      fenceTear.at.value[i].set(0, -9999, 0, 0);
      fenceTear.dir.value[i].set(1, 0, 0, 0);
    }
  };

  // ------------------------------------------- Breaking, moving and restoring single objects
  const vx3 = (v, i) => (Array.isArray(v) || ArrayBuffer.isView(v) ? v[i] : i === 0 ? v.x : i === 1 ? v.y : i === 2 ? v.z : v.w);
  const _pQ = new THREE.Quaternion(), _pV = new THREE.Vector3(), _pD = new THREE.Matrix4(), _pM = new THREE.Matrix4();

  /** Put everything that draws `h` where the transform `_pD` (rest -> now) sends it. */
  const applyDelta = (h) => {
    for (let i = 0; i < h.parts.length; i++) {
      const p = h.parts[i];
      if (p.gone) continue;
      _pM.fromArray(p.rest).premultiply(_pD);
      if (p.flat) _pM.scale(_dScl.set(1, 1, 0.15));
      _pM.toArray(p.mesh.instanceMatrix.array, p.index * 16);
      p.mesh.instanceMatrix.needsUpdate = true;
    }
    if (h.object) {
      h.object.matrix.multiplyMatrices(_pD, h.objectRest);
      h.object.matrixWorldNeedsUpdate = true;
    }
    if (h.verts) for (const { attr, first, rest } of h.verts) {
      const out = attr.array;
      for (let k = 0; k < rest.length; k += 3) {
        _pV.set(rest[k], rest[k + 1], rest[k + 2]).applyMatrix4(_pD);
        out[first + k] = _pV.x; out[first + k + 1] = _pV.y; out[first + k + 2] = _pV.z;
      }
      attr.needsUpdate = true;
    }
  };
  /** Rigid move about a pivot: rest pivot (cx, cy, cz) goes to (x, y, z), turned by _pQ. */
  const placeHandle = (h, cx, cy, cz, x, y, z) => {
    _pV.set(-cx, -cy, -cz).applyQuaternion(_pQ);
    _pD.makeRotationFromQuaternion(_pQ).setPosition(_pV.x + x, _pV.y + y, _pV.z + z);
    applyDelta(h);
    touch(h);
  };
  const touch = (h) => { if (!h.touched) { h.touched = true; _dirtyBroken.push(h); } };
  const hidePart = (p) => {
    p.gone = true;
    p.mesh.setMatrixAt(p.index, _dZero);
    p.mesh.instanceMatrix.needsUpdate = true;
  };
  const hideHandle = (h) => {
    for (let i = 0; i < h.parts.length; i++) hidePart(h.parts[i]);
    if (h.object) h.object.visible = false;
    if (h.verts) for (const { attr, first, rest } of h.verts) {
      for (let k = 0; k < rest.length; k += 3) { attr.array[first + k] = 0; attr.array[first + k + 1] = -9999; attr.array[first + k + 2] = 0; }
      attr.needsUpdate = true;
    }
    touch(h);
  };

  // Posts, poles and masts that are knocked over: two points joined by a stiff bar. That is enough to tip,
  // tumble through the air, hit the ground with either end and settle along a slope.
  const FELL_STEP = 1 / 120;
  const felled = Array.from({ length: 12 }, () => ({
    h: null, on: false, pinned: false, t: 0, still: 0, acc: 0, len: 1, r: 0.05, g: 9.81, spin: 0, spinTo: 0, top: 0, thud: false,
    a: new Float64Array(3), b: new Float64Array(3), pa: new Float64Array(3), pb: new Float64Array(3), gA: 0, g1: 0, g2: 0, gB: 0,
  }));
  let nextFelled = 0;
  const seeded = (id, k) => { const s = Math.sin(id * 127.1 + k * 311.7) * 43758.5453; return s - Math.floor(s); };
  /** Turn (dx, dz) as little as possible so that nobody is within `reach` metres in that direction. Result in _clearDir. */
  const _clearDir = [0, 0];
  const clearDirection = (x, z, dx, dz, reach) => {
    let best = Infinity;
    const near = worldColliders.filter((c) => c.kind === COLLIDER_KIND.TREE_TRUNK && Math.hypot(c.pos[0] - x, c.pos[2] - z) < reach);
    for (let k = 0; k < 24; k++) {
      const a = ((k + 1) >> 1) * (k & 1 ? 1 : -1) * (Math.PI / 12), c = Math.cos(a), s = Math.sin(a);
      const ux = dx * c - dz * s, uz = dx * s + dz * c;
      let cost = Math.abs(a) * 0.8;
      for (const far of [0.4, 0.7, 1]) if (distToTrackXZ(x + ux * reach * far, z + uz * reach * far) < 8.5) cost += 5; // nor across the road
      for (let i = 0; i < peopleAt.length; i += 2) {
        const px = peopleAt[i] - x, pz = peopleAt[i + 1] - z, along = px * ux + pz * uz;
        if (along > -1 && along < reach + 3 && Math.abs(px * uz - pz * ux) < 4.2) cost += 1;
      }
      for (const c of near) if ((c.pos[0] - x) * ux + (c.pos[2] - z) * uz > 0 && Math.abs((c.pos[0] - x) * uz - (c.pos[2] - z) * ux) < 2.6) cost += 0.6; // rather past a tree than through it
      if (cost < best) { best = cost; _clearDir[0] = ux; _clearDir[1] = uz; }
    }
  };
  /** Start a fall. (vx, vz) = velocity of the car. pinned: the foot bends over instead of flying away. */
  const fell = (h, vx, vz, { len, r, pinned = false }) => {
    const f = felled[nextFelled];
    nextFelled = (nextFelled + 1) % felled.length;
    f.h = h; f.on = true; f.pinned = pinned; f.t = 0; f.still = 0; f.acc = 0; f.len = len; f.r = r; f.thud = false; f.spin = 0;
    const [bx, by, bz] = h.foot;
    f.a[0] = bx; f.a[1] = by; f.a[2] = bz;
    f.b[0] = bx; f.b[1] = by + len; f.b[2] = bz;
    let speed = Math.hypot(vx, vz);
    let dx = speed > 0.1 ? vx / speed : 1, dz = speed > 0.1 ? vz / speed : 0;
    const turn = (seeded(h.id, 1) - 0.5) * 0.5, c = Math.cos(turn), s = Math.sin(turn);
    [dx, dz] = [dx * c - dz * s, dx * s + dz * c];
    speed = Math.min(60, speed);
    clearDirection(bx, bz, dx, dz, pinned ? len + 1.5 : 4 + speed * 0.3);
    [dx, dz] = _clearDir;
    let av = 0, bv = 0, up = 0;
    if (pinned) {
      bv = (0.62 + 0.010 * speed) * len; // a 16 m mast is down after 1.3 to 1.7 s
      f.g = 14.7;                        // a bar turns about its foot faster than a point on a string
      f.spinTo = 0;
      // The lamp head sticks out on one side and is what the mast ends up lying on
      const ahead = dx * h.boom[0] + dz * h.boom[1];
      f.top = Math.max(0.5, ahead * 3.0, Math.sqrt(Math.max(0, 1 - ahead * ahead)) * 1.75);
    } else {
      // The foot is taken along by the car, the top stays behind and comes down over it
      av = Math.min(15, 1.8 + speed * 0.34);
      bv = Math.min(4, speed * 0.10);
      up = 0.6 + Math.min(2.2, speed * 0.04);
      f.g = 9.81;
      f.top = r;
      // Rolls onto its broad side: a sign or a flag ends up flat on the ground
      let roll = Math.atan2(dx, dz) - h.info.yaw; // from its own x axis to the axis it falls about
      roll -= Math.PI * Math.round(roll / Math.PI);
      f.spinTo = roll;
    }
    f.pa[0] = f.a[0] - dx * av * FELL_STEP; f.pa[1] = f.a[1] - up * FELL_STEP; f.pa[2] = f.a[2] - dz * av * FELL_STEP;
    f.pb[0] = f.b[0] - dx * bv * FELL_STEP; f.pb[1] = f.b[1] - up * 0.8 * FELL_STEP; f.pb[2] = f.b[2] - dz * bv * FELL_STEP;
    f.gA = f.g1 = f.g2 = f.gB = by;
    return f;
  };
  const groundAt = (x, z, last) => { const y = sampleGroundHeight(x, z); return Number.isFinite(y) ? y : last; };
  const stepFelled = (f) => {
    const { a, b, pa, pb, len, r } = f;
    const g = f.g * FELL_STEP * FELL_STEP;
    let moved = 0;
    for (let e = 0; e < 2; e++) {
      if (e === 0 && f.pinned) continue;
      const p = e ? b : a, q = e ? pb : pa;
      for (let k = 0; k < 3; k++) {
        const v = (p[k] - q[k]) * 0.9992;
        q[k] = p[k];
        p[k] += v - (k === 1 ? g : 0);
      }
    }
    for (let it = 0; it < 3; it++) {
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], l = Math.hypot(dx, dy, dz) || 1, e = (l - len) / l;
      const wa = f.pinned ? 0 : 0.5, wb = 1 - wa;
      a[0] += dx * e * wa; a[1] += dy * e * wa; a[2] += dz * e * wa;
      b[0] -= dx * e * wb; b[1] -= dy * e * wb; b[2] -= dz * e * wb;
      // Ground along the bar
      for (let k = f.pinned ? 1 : 0; k <= 3; k++) {
        const t = k / 3, y = a[1] + (b[1] - a[1]) * t;
        const gy = k === 0 ? f.gA : k === 1 ? f.g1 : k === 2 ? f.g2 : f.gB;
        const deep = gy + (k === 3 ? f.top : f.pinned ? 0.3 * t : r) - y;
        if (deep <= 0) continue;
        const sa = f.pinned ? 0 : 1 - t, sb = f.pinned ? Math.max(0.35, t) : t, n = sa * sa + sb * sb || 1;
        a[1] += (deep * sa) / n; b[1] += (deep * sb) / n;
        // Friction, and most of the fall is gone in the first knock
        if (!f.pinned) { const m = 0.10 * (1 - t); pa[0] += (a[0] - pa[0]) * m; pa[2] += (a[2] - pa[2]) * m; }
        const m = f.pinned ? 0.5 * t : 0.10 * t;
        pb[0] += (b[0] - pb[0]) * m; pb[2] += (b[2] - pb[2]) * m;
        if (!f.thud) {
          const down = (pb[1] - b[1] + deep) / FELL_STEP;
          if (f.pinned || t > 0.5) {
            f.thud = true;
            f.h.onLanded?.(f.h, Math.abs(down));
            if (!settling) group.userData.onSceneryLanded?.(f.h.tag, b, Math.abs(down));
          }
        }
        if (t > 0.5 && pb[1] > b[1]) pb[1] = b[1] - (pb[1] - b[1]) * 0.10;
        if (t < 0.5 && !f.pinned && pa[1] > a[1]) pa[1] = a[1] - (pa[1] - a[1]) * 0.18;
      }
    }
    for (let k = 0; k < 3; k++) moved += Math.abs(a[k] - pa[k]) + Math.abs(b[k] - pb[k]);
    f.spin += (f.spinTo - f.spin) * 3.2 * FELL_STEP;
    f.still = moved < 0.0011 && Math.abs(f.spinTo - f.spin) < 0.01 ? f.still + FELL_STEP : 0;
  };
  const updateFelled = (dt, only = null) => {
    for (let i = 0; i < felled.length; i++) {
      const f = felled[i];
      if (!f.on || (only && f.h !== only)) continue;
      f.t += dt;
      f.acc = Math.min(0.1, f.acc + dt);
      f.gA = groundAt(f.a[0], f.a[2], f.gA);
      f.gB = groundAt(f.b[0], f.b[2], f.gB);
      f.g1 = f.gA + (f.gB - f.gA) / 3;
      f.g2 = f.gB + (f.gA - f.gB) / 3;
      if (f.pinned) {
        f.g1 = groundAt(f.a[0] + (f.b[0] - f.a[0]) / 3, f.a[2] + (f.b[2] - f.a[2]) / 3, f.g1);
        f.g2 = groundAt(f.a[0] + (f.b[0] - f.a[0]) * 2 / 3, f.a[2] + (f.b[2] - f.a[2]) * 2 / 3, f.g2);
      }
      while (f.acc >= FELL_STEP) { stepFelled(f); f.acc -= FELL_STEP; }
      _dAxis.set(f.b[0] - f.a[0], f.b[1] - f.a[1], f.b[2] - f.a[2]).normalize();
      _pQ.setFromUnitVectors(_dUp, _dAxis);
      if (f.spin) _pQ.premultiply(_dTiltQ.setFromAxisAngle(_dAxis, f.spin));
      placeHandle(f.h, f.h.foot[0], f.h.foot[1], f.h.foot[2], f.a[0], f.a[1], f.a[2]);
      if (f.still > 0.35 || f.t > 9) f.on = false;
    }
  };

  // Lamps of a falling mast flicker, then go out for good when it lands. The light shafts and halos of
  // lighting.js are found by name once; they use the same order as the masts.
  let lampExtras = null;
  const dying = [];
  const findLampExtras = () => {
    if (lampExtras) return lampExtras;
    let root = group;
    while (root.parent) root = root.parent;
    const found = ["Floodlight glow", "Floodlight cones"].map((n) => root.getObjectByName(n)).filter((o) => o?.isInstancedMesh);
    if (found.length) lampExtras = found;
    return found;
  };
  const setLamp = (h, on) => {
    h.lampAttr.setX(h.index, on);
    h.lampAttr.needsUpdate = true;
  };
  const updateLamps = (dt) => {
    for (let i = dying.length - 1; i >= 0; i--) {
      const h = dying[i];
      h.lampT += dt;
      if (h.lampOut || h.lampT > 1.6) {
        setLamp(h, 0);
        dying.splice(i, 1);
      } else {
        const k = Math.floor(h.lampT * 22);
        setLamp(h, seeded(h.id, 40 + k) < h.lampT * 0.55 ? 0.05 : 1 - h.lampT * 0.35);
      }
    }
  };

  // -- Stand fronts --
  const crackPanel = (h, x, y, z, speed) => {
    if (h.broken) return;
    h.broken = true;
    touch(h);
    const severity = THREE.MathUtils.clamp(speed / 26, 0.6, 1.7);
    venues.smash(h.panel, x, y, z, severity);
    hidePart(h.parts[2]); // the glass is gone at once
    const { fr } = h.panel, [ox, oy, oz] = h.center;
    // Seats of the first rows above the hole
    crowdSystem.smashArea(x * 0.5 + ox * 0.5 + fr.f[0] * 0.8, fr.o[1] + 0.9, z * 0.5 + oz * 0.5 + fr.f[1] * 0.8, 1.5 + 0.7 * severity);
    h.brokeAt = oy;
  };

  /** Something in the world gave way. Returns what broke, for the debris in destruction.js, or null. */
  const breakObject = (colliderId, worldPos, impactVel) => {
    const h = destructibleById.get(colliderId);
    if (!h) {
      const other = raceDayWorld?.movables?.get(colliderId);
      if (!other) return null;
      othersTouched.add(other);
      return other.breakAt?.(worldPos, impactVel) ?? null;
    }
    if (h.told) return null;
    h.told = true;
    touch(h);
    const vx = impactVel ? vx3(impactVel, 0) || 0 : 0, vz = impactVel ? vx3(impactVel, 2) || 0 : 0;
    const wx = worldPos ? vx3(worldPos, 0) : h.center[0], wy = worldPos ? vx3(worldPos, 1) : h.center[1], wz = worldPos ? vx3(worldPos, 2) : h.center[2];
    if (h.tag === "stand_panel") crackPanel(h, wx, wy, wz, Math.hypot(vx, vz));
    h.broken = true;
    const { info } = h;
    if (h.tag === "floodlight") {
      fell(h, vx, vz, { len: MAST_H + 0.2, r: 0.32, pinned: true });
      h.lampT = 0;
      h.lampOut = false;
      dying.push(h);
      for (const o of findLampExtras()) hidePartOf(h, o);
    } else if (h.tag === "marshal_post" || h.tag === "flag_pole" || h.tag === "windsock") {
      fell(h, vx, vz, { len: info.size[1], r: 0.06 });
      if (h.tag === "marshal_post" && !settling) scareMarshal(h.info.site, wx, wz);
    } else if (h.tag !== "stand_panel") {
      hideHandle(h); // light things are thrown by destruction.js
    }
    return info;
  };
  /** The same for something that broke a while ago: it lies there already, and makes no noise or dust and startles nobody. */
  let settling = false;
  const settleObject = (colliderId, worldPos, impactVel) => {
    settling = true;
    try {
      const what = breakObject(colliderId, worldPos, impactVel), h = destructibleById.get(colliderId);
      if (h) {
        for (let t = 0; t < 10 && felled.some((f) => f.on && f.h === h); t += 0.1) updateFelled(0.1, h);
        const i = dying.indexOf(h);
        if (i >= 0) { dying.splice(i, 1); setLamp(h, 0); }
      } else if (what) for (let k = 0; k < 240 && raceDayWorld?.wreck?.active; k++) raceDayWorld.wreck.update(0.05);
      return what;
    } finally {
      settling = false;
    }
  };
  const hidePartOf = (h, mesh) => {
    if (h.index >= mesh.count) return;
    let p = h.parts.find((q) => q.mesh === mesh);
    if (!p) h.parts.push(p = { mesh, index: h.index, rest: mesh.instanceMatrix.array.slice(h.index * 16, h.index * 16 + 16), gone: false, extra: true });
    hidePart(p);
  };

  const _rearN = new THREE.Vector3();
  /** Move the drawn object of a MOVABLE collider to where the physics has it (centre of the box, xyzw rotation). */
  const setObjectPose = (id, pos, quat) => {
    const h = destructibleById.get(id);
    if (!h) {
      const other = raceDayWorld?.movables?.get(id);
      if (!other) return false;
      othersTouched.add(other);
      other.setPose(pos, quat);
      return true;
    }
    const x = vx3(pos, 0), y = vx3(pos, 1), z = vx3(pos, 2);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
    if (h.tag === "stand_panel" && !h.broken && Math.hypot(x - h.center[0], z - h.center[2]) > 0.02) crackPanel(h, h.center[0], h.center[1], h.center[2], 22);
    _pQ.set(vx3(quat, 0), vx3(quat, 1), vx3(quat, 2), vx3(quat, 3)).multiply(h.restInv);
    if (h.panel) {
      const { f } = h.panel.fr, half = h.panel.t * 0.5;
      _rearN.set(f[0], 0, f[1]).applyQuaternion(_pQ);
      venues.shove(h.panel, x + _rearN.x * half, y + _rearN.y * half, z + _rearN.z * half, _rearN);
    }
    placeHandle(h, h.center[0], h.center[1], h.center[2], x, y, z);
    return true;
  };
  const othersTouched = new Set();

  const restoreHandle = (h) => {
    for (let i = 0; i < h.parts.length; i++) {
      const p = h.parts[i];
      p.mesh.instanceMatrix.array.set(p.rest, p.index * 16);
      p.mesh.instanceMatrix.needsUpdate = true;
      p.gone = p.flat = false;
    }
    if (h.parts.length && h.parts[h.parts.length - 1].extra) h.parts = h.parts.filter((p) => !p.extra);
    if (h.object) {
      h.object.visible = true;
      h.object.matrix.copy(h.objectRest);
      h.object.matrixWorldNeedsUpdate = true;
    }
    if (h.verts) for (const { attr, first, rest } of h.verts) {
      attr.array.set(rest, first);
      attr.needsUpdate = true;
    }
    if (h.lampAttr) setLamp(h, 1);
    h.broken = h.told = h.touched = false;
  };
  const restoreOne = (h) => {
    for (const f of felled) if (f.h === h) { f.on = false; f.h = null; }
    const i = dying.indexOf(h);
    if (i >= 0) dying.splice(i, 1);
    if (h.panel) venues.mend(h.panel);
    restoreHandle(h);
  };

  // -- Tyre walls --
  const _movingTyres = [];
  const nudgeTyre = (rec) => {
    if (!rec.inDirty) { rec.inDirty = true; _dirtyTires.push(rec); }
    if (!rec.moving) { rec.moving = true; _movingTyres.push(rec); }
    rec.state = 1;
  };
  const hitTireStack = (propIdx, worldPos, impactDir, severity = 1.0) => {
    const ejected = [];
    if (!worldPos) return ejected;
    const wx = vx3(worldPos, 0), wy = vx3(worldPos, 1), wz = vx3(worldPos, 2);
    if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) return ejected;
    let dirX = impactDir ? vx3(impactDir, 0) : 1, dirZ = impactDir ? vx3(impactDir, 2) : 0;
    const dLen = Math.hypot(dirX, dirZ);
    if (dLen > 1e-4) { dirX /= dLen; dirZ /= dLen; } else { dirX = 1; dirZ = 0; }
    const sev = THREE.MathUtils.clamp(Number(severity) || 0.7, 0.15, 2.0);

    // Tyres near the hit, nearest first to go; the ones above it ride up and over, so they go more easily
    _tireCands.length = 0;
    const tok = ++_tireVisitToken;
    const reach = 1.5 + sev * 0.75;
    const consider = (rec) => {
      if (rec.visitToken === tok || rec.state === 2) return;
      rec.visitToken = tok;
      const dx = rec.x - wx, dz = rec.z - wz;
      const depth = dx * dirX + dz * dirZ, side = Math.abs(dx * dirZ - dz * dirX);
      if (Math.hypot(dx, dz) > reach + 1.2) return;
      const above = (rec.lev + 1) / rec.maxLev;
      rec.score = side * 1.0 + Math.max(0, depth) * 0.75 - above * 0.55 + ((rec.localIdx * 0.618) % 1) * 0.35;
      _tireCands.push(rec);
    };
    const list = propIdx >= 0 ? tiresByProp.get(propIdx) : null;
    if (list) for (let i = 0; i < list.length; i++) consider(list[i]);
    const gx0 = Math.floor((wx - 3) / DESTR_TIRE_CELL), gx1 = Math.floor((wx + 3) / DESTR_TIRE_CELL);
    const gz0 = Math.floor((wz - 3) / DESTR_TIRE_CELL), gz1 = Math.floor((wz + 3) / DESTR_TIRE_CELL);
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const bucket = tireGrid.get(cellKey(gx, gz));
        if (bucket) for (let i = 0; i < bucket.length; i++) consider(bucket[i]);
      }
    }
    _tireCands.sort(byScore);

    // A gentle nose-in shifts the stack; 60 km/h throws a handful; a flat-out hit empties the corner of it
    const count = Math.min(20, _tireCands.length, sev < 0.35 ? 0 : Math.round(1 + sev * 1.5 + sev * sev * 3.6));
    for (let i = 0; i < count; i++) {
      const rec = _tireCands[i];
      rec.state = 2;
      rec.mesh.setMatrixAt(rec.localIdx, _dZero);
      rec.mesh.instanceMatrix.needsUpdate = true;
      if (!rec.inDirty) { rec.inDirty = true; _dirtyTires.push(rec); }
      ejected.push({ pos: [rec.x + rec.off[0], rec.y + rec.off[1], rec.z + rec.off[2]], color: rec.colorHex, radius: rec.radius, height: rec.height });
    }
    // The rest is shoved back and knocked askew; what has lost its support drops
    for (let i = count; i < _tireCands.length; i++) {
      const rec = _tireCands[i];
      const d = Math.hypot(rec.x - wx, rec.z - wz), fall = Math.max(0, 1 - d / (reach + 1.2));
      const push = Math.min(0.62, (0.10 + sev * 0.40) * fall) * (0.75 + 0.5 * ((rec.localIdx * 0.37) % 1));
      const up = rec.lev / rec.maxLev;
      rec.to[0] = THREE.MathUtils.clamp(rec.to[0] + dirX * push - dirZ * push * (((rec.localIdx * 0.71) % 1) - 0.5) * 0.7, -0.8, 0.8);
      rec.to[2] = THREE.MathUtils.clamp(rec.to[2] + dirZ * push + dirX * push * (((rec.localIdx * 0.71) % 1) - 0.5) * 0.7, -0.8, 0.8);
      const tilt = 0.30 * sev * fall * (0.3 + up);
      rec.to[3] = THREE.MathUtils.clamp(rec.to[3] + dirZ * tilt * (((rec.localIdx * 0.29) % 1) * 1.4 - 0.2), -0.5, 0.5);
      rec.to[4] = THREE.MathUtils.clamp(rec.to[4] - dirX * tilt * (((rec.localIdx * 0.53) % 1) * 1.4 - 0.2), -0.5, 0.5);
      nudgeTyre(rec);
    }
    for (let i = 0; i < _tireCands.length; i++) {
      const col = _tireCands[i].col;
      if (!col) continue;
      if (col.chunk && !col.chunk.pinned) {
        col.chunk.pinned = true; // stays in single tyres until the reset
        if (!col.chunk.near) setTyreChunk(col.chunk, true);
      }
      let missing = 0;
      for (let l = 0; l < col.tyres.length; l++) {
        const rec = col.tyres[l];
        if (rec.state === 2) { missing++; continue; }
        const drop = -missing * rec.height;
        if (rec.to[1] !== drop) { rec.to[1] = drop; nudgeTyre(rec); }
      }
    }
    // Crease the conveyor-belt face over the tyres that gave way
    if (fasciaIndex) {
      const give = Math.min(0.62, 0.10 + sev * 0.30);
      deformMeshInward(fasciaIndex, wx, wy, wz, dirX, -0.05, dirZ, 2.2 + sev * 0.8, give, 0.8);
      // Where tyres flew out it has torn off its fixings: that piece drops and shows what is left behind it
      if (count > 2) deformMeshInward(fasciaIndex, wx, wy, wz, -dirX * 0.25, -1, -dirZ * 0.25, 1.3 + sev * 0.45, Math.min(0.75, 0.22 + sev * 0.32), 1.1);
    }
    return ejected;
  };
  const byScore = (a, b) => a.score - b.score;
  const updateTyres = (dt) => {
    const k = 1 - Math.exp(-dt * 13), ky = 1 - Math.exp(-dt * 9);
    for (let i = _movingTyres.length - 1; i >= 0; i--) {
      const rec = _movingTyres[i];
      let left = 0;
      if (rec.state !== 2) {
        for (let c = 0; c < 5; c++) {
          const e = rec.to[c] - rec.off[c];
          rec.off[c] = Math.abs(e) < 0.002 ? rec.to[c] : rec.off[c] + e * (c === 1 ? ky : k);
          left += Math.abs(rec.to[c] - rec.off[c]);
        }
        _dQuat.setFromAxisAngle(_dAxis.set(1, 0, 0), rec.off[3]);
        _dQuat.multiply(_dTiltQ.setFromAxisAngle(_dAxis.set(0, 0, 1), rec.off[4]));
        _dM4.fromArray(rec.origMat);
        _dM4.setPosition(0, 0, 0).premultiply(_pM.makeRotationFromQuaternion(_dQuat));
        _dM4.setPosition(rec.origMat[12] + rec.off[0], rec.origMat[13] + rec.off[1], rec.origMat[14] + rec.off[2]);
        rec.mesh.setMatrixAt(rec.localIdx, _dM4);
        rec.mesh.instanceMatrix.needsUpdate = true;
      }
      if (left === 0) {
        rec.moving = false;
        _movingTyres[i] = _movingTyres[_movingTyres.length - 1];
        _movingTyres.pop();
      }
    }
  };
  /** Swap whole blocks of the wall between single tyres and drums as the camera moves. */
  const tyreLod = (cam) => {
    for (const { mesh, ribbed, plain } of farDrums) {
      const b = mesh.boundingSphere, x = cam.x - b.center.x, z = cam.z - b.center.z;
      mesh.geometry = Math.sqrt(x * x + z * z) - b.radius > 110 * step.tyres ? plain : ribbed;
    }
    for (let i = 0; i < tyreChunks.length; i++) {
      const c = tyreChunks[i];
      const x = cam.x - c.x, z = cam.z - c.z, d = Math.sqrt(x * x + z * z) - c.r;
      const near = c.pinned || d < (c.near ? 44 : 38) * step.tyres;
      if (near !== c.near) setTyreChunk(c, near);
    }
  };
  const setTyreChunk = (c, near) => {
    c.near = near;
    c.mesh.visible = near;
    for (let i = 0; i < c.columns.length; i++) {
      const { mesh, index, rest } = c.columns[i].far;
      if (near) mesh.setMatrixAt(index, _dZero);
      else mesh.instanceMatrix.array.set(rest, index * 16);
      mesh.instanceMatrix.needsUpdate = true;
    }
  };

  // -- Trees: a hit shakes the crown, may leave the trunk leaning, scars the bark and brings leaves down --
  const SCARS = 8, LEAVES = 72;
  const scars = new THREE.InstancedMesh(barkScarGeo(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, side: THREE.DoubleSide }), SCARS);
  scars.name = "Bark scars";
  const leaves = new THREE.InstancedMesh(fallenLeafGeo(), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, side: THREE.DoubleSide }), LEAVES);
  leaves.name = "Falling leaves";
  for (const m of [scars, leaves]) {
    m.userData.skipShadowCast = true;
    m.userData.skipProbe = true;
    m.userData.boundingSpherePad = 1;
    m.frustumCulled = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < m.count; i++) { m.setMatrixAt(i, _dZero); m.setColorAt(i, _leafTint.setRGB(1, 1, 1)); }
    group.add(m);
  }
  let nextScar = 0, nextLeaf = 0;
  const _leafHue = new THREE.Color();
  const leaf = Array.from({ length: LEAVES }, () => ({ on: false, x: 0, y: 0, z: 0, vx: 0, vz: 0, vy: 0, a: 0, w: 0, ph: 0, s: 1, floor: 0, t: 0 }));
  const swaying = [];
  /** Lean about the foot of the trunk: ax and az are the angles about the two level axes. */
  const poseTree = (t, ax, az) => forest.pose(t.tree, t.baseX - az, t.baseZ + ax);
  const hitTree = (colliderId, worldPos, impactDir, severity = 1) => {
    const t = treeById.get(colliderId);
    if (!t || !worldPos) return false;
    let dx = impactDir ? vx3(impactDir, 0) : 1, dz = impactDir ? vx3(impactDir, 2) : 0;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    const sev = THREE.MathUtils.clamp(Number(severity) || 0.5, 0.1, 2);
    // Lean axis = up x direction of travel. Thin trees give more than old ones.
    const give = 1 / Math.max(0.75, t.scale);
    const lean = Math.max(0, sev - 0.7) * 0.075 * give;
    const len = Math.hypot(t.leanX + dz * lean, t.leanZ - dx * lean), cap = len > 0.16 ? 0.16 / len : 1;
    t.leanX = (t.leanX + dz * lean) * cap;
    t.leanZ = (t.leanZ - dx * lean) * cap;
    t.swX = dz * (0.03 + 0.055 * sev) * give;
    t.swZ = -dx * (0.03 + 0.055 * sev) * give;
    t.time = 0;
    if (!swaying.includes(t)) swaying.push(t);
    if (!t.dirty) { t.dirty = true; _dirtyTrees.push(t); }

    if (sev > 0.3) {
      // Fresh wood where the bark came off, facing the car
      const i = nextScar;
      nextScar = (nextScar + 1) % SCARS;
      const h = THREE.MathUtils.clamp(vx3(worldPos, 1) - t.y, 0.3, 1.0);
      const r = t.trunkR * 1.03;
      _dQuat.setFromAxisAngle(_dUp, Math.atan2(-dx, -dz));
      scars.setMatrixAt(i, _dM4.compose(_dPos.set(t.x, t.y + h, t.z), _dQuat, _dScl.set(r, 0.45 + 0.4 * sev, r)));
      scars.instanceMatrix.needsUpdate = true;
      _leafHue.setHex(t.broad ? 0x55692f : 0x3c5228);
      const n = Math.min(LEAVES, Math.round((t.broad ? 14 : 8) + sev * 16));
      for (let k = 0; k < n; k++) {
        const f = leaf[nextLeaf], id = nextLeaf;
        nextLeaf = (nextLeaf + 1) % LEAVES;
        const a = seeded(colliderId, k) * 6.283, rad = Math.sqrt(seeded(colliderId, k + 50)) * t.crownR;
        f.on = true; f.t = -seeded(colliderId, k + 90) * 1.1;
        f.x = t.x + Math.cos(a) * rad; f.z = t.z + Math.sin(a) * rad;
        f.y = t.y + t.crownLo + (t.crownHi - t.crownLo) * 0.55 * seeded(colliderId, k + 130);
        f.floor = groundAt(f.x, f.z, t.y) + 0.02;
        f.vx = dx * 0.7; f.vz = dz * 0.7; f.vy = -0.2;
        f.a = a; f.w = 2 + 3 * seeded(colliderId, k + 170); f.ph = a * 3; f.s = t.broad ? 0.10 + 0.05 * seeded(colliderId, k + 200) : 0.13;
        leaves.setColorAt(id, _leafTint.copy(_leafHue).multiplyScalar(0.8 + 0.5 * seeded(colliderId, k + 230)));
      }
      leaves.instanceColor.needsUpdate = true;
      leavesOn = true;
    }
    return true;
  };
  let leavesOn = false;
  const updateTrees = (dt) => {
    for (let i = swaying.length - 1; i >= 0; i--) {
      const t = swaying[i];
      t.time += dt;
      const env = Math.exp(-t.time * 1.5), k = Math.min(1, t.time / 0.35), ease = k * (2 - k);
      const s = Math.sin(t.time * 7.4) * env;
      t.nowX += (t.leanX - t.nowX) * Math.min(1, dt * 9) * ease;
      t.nowZ += (t.leanZ - t.nowZ) * Math.min(1, dt * 9) * ease;
      poseTree(t, t.nowX + t.swX * s, t.nowZ + t.swZ * s);
      if (t.time > 4.5) {
        t.nowX = t.leanX; t.nowZ = t.leanZ;
        poseTree(t, t.nowX, t.nowZ);
        swaying[i] = swaying[swaying.length - 1];
        swaying.pop();
      }
    }
    if (!leavesOn) return;
    let any = false;
    for (let i = 0; i < LEAVES; i++) {
      const f = leaf[i];
      if (!f.on) continue;
      any = true;
      f.t += dt;
      if (f.t < 0) continue;
      const down = f.y > f.floor;
      if (down) {
        // Side-slips from edge to edge while it sinks
        f.vy += (-1.25 - f.vy) * Math.min(1, dt * 3);
        f.y = Math.max(f.floor, f.y + f.vy * dt * (0.7 + 0.5 * Math.abs(Math.cos(f.t * f.w + f.ph))));
        f.x += (f.vx + Math.sin(f.t * f.w + f.ph) * 0.9) * dt;
        f.z += (f.vz + Math.cos(f.t * f.w * 0.8 + f.ph) * 0.9) * dt;
        f.vx *= 1 - dt * 0.8; f.vz *= 1 - dt * 0.8;
        f.a += dt * f.w * 0.5;
        f.lie = f.t;
      }
      const rock = down ? Math.sin(f.t * f.w + f.ph) * 0.9 : 0.08;
      const shrink = f.t - f.lie > 14 ? Math.max(0, 1 - (f.t - f.lie - 14)) : 1;
      _dQuat.setFromAxisAngle(_dUp, f.a);
      _dQuat.multiply(_dTiltQ.setFromAxisAngle(_dAxis.set(1, 0, 0), rock));
      leaves.setMatrixAt(i, _dM4.compose(_dPos.set(f.x, f.y, f.z), _dQuat, _dScl.setScalar(f.s * shrink)));
      if (shrink <= 0) { f.on = false; leaves.setMatrixAt(i, _dZero); }
    }
    leaves.instanceMatrix.needsUpdate = true;
    leavesOn = any;
  };

  const updateScenery = (dt) => {
    venues.update(dt);
    updateFelled(dt);
    if (dying.length) updateLamps(dt);
    if (_movingTyres.length) updateTyres(dt);
    updateTrees(dt);
    updateTear(dt);
    updateMarshals(dt);
  };

  // -- Flag marshals: they follow the cars, duck when one leaves the road towards them and get out of its way --
  const carNow = new Float32Array(20), carWas = new Float32Array(20), carV = new Float32Array(20); // 4 crowd cars + the player
  const smooth01 = (v) => { const t = v < 0 ? 0 : v > 1 ? 1 : v; return t * t * (3 - 2 * t); };
  const toward = (v, goal, step) => (v < goal ? Math.min(goal, v + step) : Math.max(goal, v - step));
  const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  let marshalSolids = null;
  group.userData.bindMarshalSolids = (solids) => {
    marshalSolids = solids;
    return () => { if (marshalSolids === solids) marshalSolids = null; };
  };
  // Test the entire path, not just the destination. A narrow tyre front
  // often has perfectly clear ground on both sides.
  const marshalRoom = (m, x, z, dx, dz, distance) => {
    let room = 0;
    for (let i = 0.25; i < distance + 0.25; i += 0.25) {
      const d = Math.min(i, distance), px = x + dx * d, pz = z + dz * d;
      if ((px - m.postX) ** 2 + (pz - m.postZ) ** 2 < 0.65 ** 2 || marshalSolids?.hit(px, pz, 0.25)) break;
      room = d;
    }
    return room;
  };
  /** Send a marshal out of the path of something at (cx, cz) that moves along (ux, uz). */
  const runFrom = (m, cx, cz, ux, uz) => {
    m.heat = false;
    let best = -Infinity;
    const px = m.x + m.ox, pz = m.z + m.oz;
    walkingSpace(marshalSolids, group);
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
      const room = marshalRoom(m, px, pz, dx, dz, 4.2);
      const ex = px + dx * room, ez = pz + dz * room;
      const side = Math.abs((ex - cx) * uz - (ez - cz) * ux);
      const back = distToTrackXZ(ex, ez) - m.dist;
      const score = Math.min(side, 6) + (back < -0.3 ? back * 4 : Math.min(back, 4) * 0.4) + 0.2 * room;
      if (score > best) { best = score; m.tx = ex - m.x; m.tz = ez - m.z; }
    }
    m.state = 2;
    m.wait = 0;
  };
  const scareMarshal = (site, x, z) => {
    const m = flagMarshals?.list[site];
    if (!m || m.state === 2) return;
    const dx = m.x - x, dz = m.z - z, l = Math.hypot(dx, dz) || 1;
    runFrom(m, x, z, dx / l, dz / l);
  };
  /** Choose a refuge behind the barrier, clear of the fire and post. */
  const leaveHazard = (m, h) => {
    const x = m.x + m.ox, z = m.z + m.oz, dx = x - h.x, dz = z - h.y;
    const safe = h.z + 1.1 + m.seed, back = Math.atan2(-m.road.x, -m.road.z);
    walkingSpace(marshalSolids, group);
    let best = -Infinity;
    for (let k = -6; k <= 6; k++) {
      const angle = back + k * Math.PI / 12;
      const ux = Math.sin(angle), uz = Math.cos(angle), b = dx * ux + dz * uz;
      if (b < -0.1) continue;
      const d = Math.sqrt(Math.max(0, b * b - dx * dx - dz * dz + safe * safe)) - b;
      const room = marshalRoom(m, x, z, ux, uz, d);
      const ex = x + room * ux, ez = z + room * uz;
      const blocked = distToTrackXZ(ex, ez) < m.dist - 0.3 ||
        (!marshalSolids && (!layout.clearOfBuildings(ex, ez, 0.4) || !layout.clearOfProps(ex, ez, 0.4)));
      const score = b + 0.2 * Math.cos(angle * 3 + m.seed * 9) - (blocked ? 20 : 0) - (d - room) * 3;
      if (score > best) { best = score; m.tx = ex - m.x; m.tz = ez - m.z; }
    }
    if (best > -Infinity) { m.state = 2; m.wait = 0; m.heat = true; }
  };
  // Flag colour and the light panel change immediately. Only the arm has
  // inertia. Drive the shoulder toward the stroke at mid-frame, then let
  // the forearm and finally the pole follow. Keep the same phase on a cut.
  const waveMarshal = (m, i, phase, amp, dt, decay, follow) => {
    const { wave, rhythm } = flagMarshals;
    const seed = rhythm.getX(i), beat = phase * (.96 + .08 * m.seed) + seed;
    const sway = Math.sin(.5 * beat + seed * 1.2);
    const stroke = Math.sin(beat + .085 * sway);
    const target = amp * (stroke + .075 * (1 - stroke * stroke));
    const before = m.arm, elbow = m.elbow;
    // Critically damped response. The alternating drive and return keep
    // the cloth open. Never restart at the peak of a new, larger stroke.
    const d = before - target, j = (m.armV + 18 * d) * dt;
    m.arm = target + (d + j) * decay;
    m.armV = (m.armV - 18 * j) * decay;
    m.elbow += follow * (.5 * (before + m.arm) - elbow);
    m.pole += follow * (.5 * (elbow + m.elbow) - m.pole);
    const yaw = .27 * amp * sway, dx = m.sweep - yaw, dj = (m.sweepV + 18 * dx) * dt;
    m.sweep = yaw + (dx + dj) * decay;
    m.sweepV = (m.sweepV - 18 * dj) * decay;
    wave.setXYZW(i, .61 * m.arm, .25 * m.elbow, .18 * m.pole, m.sweep);
  };
  // Track each planted boot in the post frame through stationary turns.
  // Move the leading toe as the upper body follows the car,
  // transfer weight and bring the other foot round. Leave escape motion alone.
  const plantMarshal = (m, i, yaw, off, looking, moving, dt) => {
    const { pivot } = flagMarshals;
    const turn = Math.abs(yaw - m.yaw) > 1e-4 ? yaw - m.yaw : 0;
    if (!m.step && !turn && !m.left && !m.right && !pivot.getZ(i)) return false;
    let lift = 0;
    if (!moving) {
      m.left -= turn; m.right -= turn;
      // Absorb small tracking corrections in the legs. Otherwise a
      // passing car provokes a string of tiny steps as it recedes.
      const slack = looking && Math.abs(off) < 1.04 ? .275 : .048;
      if (!m.step && Math.max(Math.abs(m.left), Math.abs(m.right)) > slack) {
        const rem = looking ? Math.sign(off) * Math.max(0, Math.abs(off) - .8) : off;
        const lead = THREE.MathUtils.clamp(rem, -.78, .78) - turn;
        m.step = Math.abs(m.left) > Math.abs(m.right) ? 1 :
          Math.abs(m.right) > Math.abs(m.left) ? -1 : turn > 0 ? -1 : 1;
        // Open the leading toe. The following foot comes alongside
        // without crossing the planted boot on a quick reversal.
        const support = m.step > 0 ? m.right : m.left;
        const opening = THREE.MathUtils.clamp(m.step * (lead - support), -.88, .21);
        m.from = yaw + (m.step > 0 ? m.left : m.right);
        m.arc = wrapAngle(yaw + support + m.step * opening - m.from);
        m.progress = 0;
      }
      if (m.step) {
        if (m.arc * turn < 0 && m.progress < .8) {
          // A different car may become the closest before touchdown.
          m.arc = toward(m.arc, 0, 5 * dt * (1 - smooth01(m.progress / .8)));
        }
        const length = Math.min(1, Math.abs(m.arc) / .75);
        m.progress = Math.min(1, m.progress + dt / (.135 + .055 * length));
        const u = smooth01(m.progress), foot = wrapAngle(m.from + m.arc * u - yaw);
        lift = m.step * (.010 + .030 * length) * 4 * u * (1 - u);
        if (m.step > 0) m.left = foot; else m.right = foot;
        if (m.progress === 1) m.step = 0;
      }
    } else {
      m.step = 0;
      const retain = Math.exp(-24 * dt);
      m.left *= retain; m.right *= retain; lift = pivot.getZ(i) * retain;
      if (Math.max(Math.abs(m.left), Math.abs(m.right), Math.abs(lift)) < .0001) m.left = m.right = lift = 0;
    }
    if (pivot.getX(i) === Math.fround(m.left) && pivot.getY(i) === Math.fround(m.right) && pivot.getZ(i) === Math.fround(lift)) return false;
    pivot.setXYZ(i, m.left, m.right, lift);
    return true;
  };
  const updateMarshals = (dt) => {
    if (!flagMarshals) return;
    const { list, mesh, act, rhythm, wave } = flagMarshals;
    // The cloth uses ambient time even in a slow or paused replay.
    // Only locomotion uses the replay rate. A photo freezes both clocks.
    const h = Math.min(.05, windUniform.value - flagMarshals.time);
    flagMarshals.time = windUniform.value;
    if (h > 0 && marshalPhaseUniform.value !== flagMarshals.phase) {
      const mode = flagModeUniform.value;
      const amp = mode === 4 ? .24 : mode === 3 ? .46 : mode === 2 ? .40 : mode === 1 ? .22 : .085;
      const decay = Math.exp(-18 * h), follow = 1 - Math.exp(-25 * h);
      const phase = .5 * (marshalPhaseUniform.value + flagMarshals.phase);
      for (let i = 0; i < list.length; i++) waveMarshal(list[i], i, phase, amp, h, decay, follow);
      flagMarshals.phase = marshalPhaseUniform.value;
      wave.needsUpdate = true;
    }
    if (!(dt > 0)) return;
    const U = crowdSystem.uniforms, target = U.look.value, beat = U.beat.value;
    const cars = crowdSystem.uniforms.cars.value, clear = crowdSystem.uniforms.clear.value, own = carPosUniform.value;
    for (let c = 0; c < 5; c++) {
      const s = c < 4 ? cars[c] : own, o = c * 4;
      carNow[o] = s.x; carNow[o + 1] = s.y; carNow[o + 2] = s.z;
      carNow[o + 3] = c < 4 ? (s.w >= 0 ? 1 : 0) : (cars[0].w >= 0 ? 0 : 1); // the player only when nobody reports cars
      const dx = carNow[o] - carWas[o], dz = carNow[o + 2] - carWas[o + 2], jump = Math.hypot(dx, dz) > 6 + 110 * dt || !carWas[o + 3];
      const k = Math.min(1, dt * 12);
      carV[o] = jump ? 0 : carV[o] + (dx / dt - carV[o]) * k;
      carV[o + 2] = jump ? 0 : carV[o + 2] + (dz / dt - carV[o + 2]) * k;
      carWas[o] = carNow[o]; carWas[o + 1] = carNow[o + 1]; carWas[o + 2] = carNow[o + 2]; carWas[o + 3] = carNow[o + 3];
    }
    let actDirty = false, moved = false, pivotDirty = false;
    for (let i = 0; i < list.length; i++) {
      const m = list[i], px = m.x + m.ox, pz = m.z + m.oz;
      let near = 75, look = 0, looking = false, danger = 0, blocked = false;
      for (let c = 0; c < 20; c += 4) {
        if (!carNow[c + 3]) continue;
        const rx = px - carNow[c], rz = pz - carNow[c + 2], d = Math.hypot(rx, rz);
        if (d < 9) blocked = true;
        if (d < near) { near = d; looking = true; look = Math.atan2(rx * m.ax + rz * m.az, rx * m.hx + rz * m.hz); }
        const v = Math.hypot(carV[c], carV[c + 2]);
        if (v < 6 || d > 14 + v * 1.3 || m.state === 2) continue;
        const ux = carV[c] / v, uz = carV[c + 2] / v, ahead = rx * ux + rz * uz, side = Math.abs(rx * uz - rz * ux);
        if (ahead < -1 || side > 5.5 || ahead > v * 1.35 || distToTrackXZ(carNow[c], carNow[c + 2]) < 8.5) continue;
        danger = 1;
        if (side < 3 && ahead < v * 1.0) runFrom(m, carNow[c], carNow[c + 2], ux, uz);
      }
      // Flag duty continues, but they see what the crowd saw. A car on a
      // collision course still takes priority over watching the incident.
      if (!danger && beat.z < 0 && target.w > 0) {
        const rx = px - target.x, rz = pz - target.z, d = Math.hypot(rx, rz);
        const t = beat.x - 0.05 - 0.33 * m.seed - d / 315;
        if (d < target.w && t >= 0 && t < beat.y * (0.6 + 0.4 * m.seed)) {
          looking = true;
          look = Math.atan2(rx * m.ax + rz * m.az, rx * m.hx + rz * m.hz);
        }
      }
      for (let k = 0; k < U.heatN.value; k++) {
        const h = U.heat.value[k], info = U.heatInfo.value[k];
        if (info.y < 0 || Math.abs(m.y - info.x) > 2.8) continue;
        if ((m.x - h.x) ** 2 + (m.z - h.y) ** 2 < (h.z + 1) ** 2) blocked = true;
        if ((px - h.x) ** 2 + (pz - h.y) ** 2 > (h.z + 0.6) ** 2) continue;
        danger = 1;
        if (m.state !== 2 && (m.state !== 3 || m.wait > 0.7) && info.z > 0.12 + 0.27 * m.seed) leaveHazard(m, h);
      }
      // Circles that have to be empty (a wreck, a rescue crew at work)
      let cx = 0, cz = 0;
      for (let c = 0; c < 2; c++) {
        const r = clear[c].z, amt = clear[c].w;
        if (amt < 0.004 || r < 0.05) continue;
        const dx = px + cx - clear[c].x, dz = pz + cz - clear[c].y;
        let l = Math.hypot(dx, dz);
        if (l >= r + 0.5) continue;
        // Straight out of it, but along the barrier rather than onto the road
        let ux = l > 0.1 ? dx / l : 0, uz = l > 0.1 ? dz / l : 0;
        const onto = ux * m.road.x + uz * m.road.z;
        if (onto > -0.1) { ux -= onto * m.road.x; uz -= onto * m.road.z; }
        l = Math.hypot(ux, uz);
        if (l < 0.15) { ux = -m.road.z; uz = m.road.x; } else { ux /= l; uz /= l; }
        const b = dx * ux + dz * uz, out = r + 0.7;
        const go = (Math.sqrt(Math.max(0, b * b - dx * dx - dz * dz + out * out)) - b) * smooth01(amt * 1.15);
        cx += ux * go; cz += uz * go;
        danger = 1;
      }

      let duck = 0, stride = 0, lean = 0, goYaw = null;
      if (m.state === 0 && danger) { m.state = 1; m.wait = 0; }
      if (m.state === 1) {
        duck = 1;
        m.wait = danger ? 0 : m.wait + dt;
        if (m.wait > 1.6) m.state = 0;
      } else if (m.state === 2 || m.state === 4) {
        const home = m.state === 4, gx = (home ? 0 : m.tx) - m.ox, gz = (home ? 0 : m.tz) - m.oz, left = Math.hypot(gx, gz);
        m.speed = toward(m.speed, home ? 1.35 : m.heat ? 3.8 + 1.2 * m.seed : 6.2, dt * (home ? 2.5 : m.heat ? 7 : 17));
        const step = Math.min(left, m.speed * dt);
        if (left > 1e-4) {
          m.ox += (gx / left) * step; m.oz += (gz / left) * step;
          goYaw = Math.atan2(-(gx * m.ax + gz * m.az), -(gx * m.hx + gz * m.hz));
        }
        stride = Math.min(1, m.speed / (home ? 2.6 : 5));
        lean = home ? 0.05 : 0.34;
        if (left - step < 0.02) {
          m.speed = 0; m.wait = 0;
          m.state = home ? 0 : 3;
          if (home) { m.ox = 0; m.oz = 0; }
        } else if (home && danger) { m.state = 1; m.wait = 0; }
      } else if (m.state === 3) {
        // Down behind whatever is there, then up again; back to the post once it is quiet
        m.wait += dt;
        duck = m.wait < 2.4 ? 1 : 0;
        if (m.wait > 9 && !danger && !blocked) m.state = 4;
      }

      // Turn the head and shoulders first, the feet follow when that is not enough
      const goal = goYaw !== null ? goYaw : looking ? wrapAngle(look) : 0;
      const off = wrapAngle(goal - m.yaw);
      const turn = goYaw !== null ? 9 : Math.abs(off) > 0.8 || !looking ? 2.4 : 0;
      const yaw = m.yaw + toward(0, off, turn * dt);
      const twist = toward(m.twist, goYaw !== null ? 0 : THREE.MathUtils.clamp(off, -0.95, 0.95), 5 * dt);
      const moving = goYaw !== null || m.state !== 0 || cx !== m.cx || cz !== m.cz;
      if (moving && turn && goYaw === null && Math.abs(off) > 0.05) stride = Math.max(stride, .12);
      if (plantMarshal(m, i, yaw, off, looking, moving, dt)) pivotDirty = true;
      const nd = toward(m.duck, duck, dt * 4.2), ns = toward(m.stride, stride, dt * 5), nl = toward(m.lean, lean, dt * 2.2);
      if (Math.abs(yaw - m.yaw) > 1e-4 || m.x + m.ox !== m.drawnX || m.z + m.oz !== m.drawnZ || cx !== m.cx || cz !== m.cz) {
        m.strides += Math.hypot(m.x + m.ox + cx - m.drawnX - m.cx, m.z + m.oz + cz - m.drawnZ - m.cz) * (m.state === 4 ? 4.45 : 2.7);
        m.yaw = wrapAngle(yaw);
        m.cx = cx; m.cz = cz;
        const c = Math.cos(m.yaw), s = Math.sin(m.yaw), x = m.x + m.ox + cx, z = m.z + m.oz + cz;
        m.drawnX = m.x + m.ox; m.drawnZ = m.z + m.oz;
        const away = m.ox || m.oz || cx || cz;
        const y = away ? groundAt(x, z, m.y) - 0.02 : m.y;
        const e = mesh.instanceMatrix.array, o = i * 16;
        rhythm.setY(i, m.strides);
        e[o] = m.ax * c - m.hx * s; e[o + 2] = m.az * c - m.hz * s;
        e[o + 8] = m.ax * s + m.hx * c; e[o + 10] = m.az * s + m.hz * c;
        e[o + 12] = x; e[o + 13] = y; e[o + 14] = z;
        moved = true;
      }
      if (twist !== m.twist || nd !== m.duck || ns !== m.stride || nl !== m.lean) {
        m.twist = twist; m.duck = nd; m.stride = ns; m.lean = nl;
        act.setXYZW(i, twist, smooth01(nd), ns, nl);
        actDirty = true;
      }
    }
    if (moved) { mesh.instanceMatrix.needsUpdate = true; rhythm.needsUpdate = true; }
    if (actDirty) act.needsUpdate = true;
    if (pivotDirty) flagMarshals.pivot.needsUpdate = true;
  };
  /** Position the call at the marshal's mouth, even during a run or a duck. */
  group.userData.nearestFlagMarshal = (x, z, radius, out) => {
    if (!flagMarshals?.mesh.visible || !(radius > 0) || !out) return false;
    const { mesh, list, act } = flagMarshals, e = mesh.instanceMatrix.array;
    let best = radius * radius, index = -1;
    for (let i = 0; i < mesh.count; i++) {
      const d = (e[i * 16 + 12] - x) ** 2 + (e[i * 16 + 14] - z) ** 2;
      if (d < best) { best = d; index = i; }
    }
    if (index < 0) return false;
    const m = list[index], o = index * 16, duck = act.getY(index), bend = 0.78 * duck;
    const up = 0.92 - 0.48 * duck + 0.68 * Math.cos(bend) - 0.1 * Math.sin(bend);
    const f = -0.68 * Math.sin(bend) - 0.1 * Math.cos(bend);
    const side = f * Math.sin(m.twist), front = f * Math.cos(m.twist);
    const reach = front * Math.cos(m.lean) - up * Math.sin(m.lean);
    out.x = e[o + 12] + e[o] * side + e[o + 8] * reach;
    out.y = e[o + 13] + up * Math.cos(m.lean) + front * Math.sin(m.lean);
    out.z = e[o + 14] + e[o + 2] * side + e[o + 10] * reach;
    return true;
  };
  const resetMarshals = () => {
    carWas.fill(0); carV.fill(0);
    if (!flagMarshals) return;
    const { list, mesh, act, rest, rhythm, wave } = flagMarshals;
    flagMarshals.time = windUniform.value;
    flagMarshals.phase = marshalPhaseUniform.value;
    flagMarshals.pivot.array.fill(0);
    flagMarshals.pivot.needsUpdate = true;
    wave.array.fill(0);
    wave.needsUpdate = true;
    for (const m of list) {
      m.ox = m.oz = m.tx = m.tz = m.cx = m.cz = m.yaw = m.twist = m.duck = m.stride = m.lean = m.speed = m.wait = m.state = 0;
      m.drawnX = m.x; m.drawnZ = m.z;
      m.heat = false; m.strides = 0;
      m.arm = m.armV = m.elbow = m.pole = m.sweep = m.sweepV = 0;
      m.left = m.right = m.step = 0;
    }
    for (let i = 0; i < list.length; i++) rhythm.setY(i, 0);
    rhythm.needsUpdate = true;
    mesh.instanceMatrix.array.set(rest);
    mesh.instanceMatrix.needsUpdate = true;
    act.array.fill(0);
    act.needsUpdate = true;
  };

  const restoreDeformMesh = (entry) => {
    if (!entry || !entry.isDirty) return;
    const posAttr = entry.mesh.geometry.attributes.position;
    const arr = posAttr.array;
    const orig = entry.origPos;
    for (let i = 0; i < entry.dirtyCount; i++) {
      const vi = entry.dirtyList[i];
      const o = vi * 3;
      arr[o] = orig[o];
      arr[o + 1] = orig[o + 1];
      arr[o + 2] = orig[o + 2];
      entry.dirtyFlag[vi] = 0;
      if (entry.vState) {
        const s4 = vi * 4;
        entry.vState[s4] = 0;
        entry.vState[s4 + 1] = 0;
        entry.vState[s4 + 2] = 0;
        entry.vState[s4 + 3] = 0;
      }
      if (entry.vCrimp) {
        const c2 = vi * 2;
        entry.vCrimp[c2] = 0;
        entry.vCrimp[c2 + 1] = 0;
      }
    }
    posAttr.needsUpdate = true;
    const normAttr = entry.mesh.geometry.attributes.normal;
    if (normAttr && entry.origNorm && entry.dirtyNormList) {
      const nArr = normAttr.array;
      const oNorm = entry.origNorm;
      for (let i = 0; i < entry.dirtyNormCount; i++) {
        const vi = entry.dirtyNormList[i];
        const o = vi * 3;
        nArr[o] = oNorm[o];
        nArr[o + 1] = oNorm[o + 1];
        nArr[o + 2] = oNorm[o + 2];
        entry.dirtyNormFlag[vi] = 0;
      }
      normAttr.needsUpdate = true;
    }
    entry.dirtyCount = 0;
    entry.dirtyNormCount = 0;
    entry.isDirty = false;
  };

  const resetDestructibles = () => {
    fenceRippleAmp = 0;
    fenceRippleAge = 0;
    fenceRippleLastTime = -1;
    fenceRipple.pos.value.set(0, -9999, 0);
    fenceRipple.state.value.set(0, 0, 16, 0);

    for (let mi = 0; mi < armcoMeshIndices.length; mi++) restoreDeformMesh(armcoMeshIndices[mi]);
    restoreDeformMesh(fasciaIndex);

    for (let gi = 0; gi < instGroups.length; gi++) {
      const grp = instGroups[gi];
      if (!grp.isDirty) continue;
      const dst = grp.mesh.instanceMatrix.array;
      const src = grp.origMat;
      for (let i = 0; i < grp.dirtyCount; i++) {
        const idx = grp.dirtyList[i];
        const off = idx * 16;
        for (let k = 0; k < 16; k++) dst[off + k] = src[off + k];
        grp.dirtyFlag[idx] = 0;
        grp.perimPostMeta?.[idx].leanSign?.();
        const lamp = grp.perimPostMeta?.[idx].lamp;
        if (lamp && lamp.getX(idx) < 1) { lamp.setX(idx, 1); lamp.needsUpdate = true; }
        if (grp.postState) {
          const s4 = idx * 4;
          grp.postState[s4] = 0;
          grp.postState[s4 + 1] = 0;
          grp.postState[s4 + 2] = 0;
          grp.postState[s4 + 3] = 0;
        }
      }
      grp.mesh.instanceMatrix.needsUpdate = true;
      grp.dirtyCount = 0;
      grp.isDirty = false;
    }

    // Tyre walls
    for (let i = 0; i < _dirtyTires.length; i++) {
      const rec = _dirtyTires[i];
      rec.mesh.instanceMatrix.array.set(rec.origMat, rec.localIdx * 16);
      rec.mesh.instanceMatrix.needsUpdate = true;
      rec.state = 0;
      rec.inDirty = rec.moving = false;
      rec.off.fill(0);
      rec.to.fill(0);
    }
    _dirtyTires.length = 0;
    _movingTyres.length = 0;
    // Restart from the same LOD as a new scene. Otherwise the previous
    // camera decides which mesh wins inside the 38–44 m hysteresis band.
    for (const c of tyreChunks) {
      c.pinned = false;
      if (!c.near) setTyreChunk(c, true);
    }

    // Posts, masts, panels, boards and everything race-day-world.js draws
    for (let i = 0; i < felled.length; i++) { felled[i].on = false; felled[i].h = null; }
    nextFelled = 0;
    dying.length = 0;
    for (let i = 0; i < _dirtyBroken.length; i++) restoreHandle(_dirtyBroken[i]);
    _dirtyBroken.length = 0;
    for (const other of othersTouched) other.restore?.();
    othersTouched.clear();
    raceDayWorld?.restoreLoose?.();
    venues.reset();
    crowdSystem.restore();

    // Trees, fence tears and marshals
    for (let i = 0; i < _dirtyTrees.length; i++) {
      const t = _dirtyTrees[i];
      t.leanX = t.leanZ = t.nowX = t.nowZ = t.swX = t.swZ = t.time = 0;
      poseTree(t, 0, 0);
      t.dirty = false;
    }
    _dirtyTrees.length = 0;
    swaying.length = 0;
    for (const m of [scars, leaves]) {
      m.instanceMatrix.array.fill(0);
      for (let i = 0; i < m.count; i++) m.instanceMatrix.array[i * 16 + 15] = 1;
      m.instanceMatrix.needsUpdate = true;
    }
    leaves.instanceColor.array.fill(1);
    leaves.instanceColor.needsUpdate = true;
    for (let i = 0; i < leaf.length; i++) leaf[i].on = false;
    leavesOn = false;
    nextScar = nextLeaf = 0;
    resetTears();
    resetMarshals();
  };

  prepare?.(group);
  yield 0.76;
  const raceDayWorld = yield* buildRaceDaySections(layout, windUniform, carPosUniform, crowdCheerUniform, track, venue, {
    models,
    crowdReaction,
    uCrowdCars: crowdSystem.uniforms.cars,
    uCrowdClear: crowdSystem.uniforms.clear,
    uCrowdCarVel: crowdSystem.uniforms.carVel,
    uCrowdFlagPhase: crowdFlagPhaseUniform,
    crowdGLSL: crowdSystem.glsl,
    bindCrowd: crowdSystem.bind,
  });
  if (raceDayWorld?.group) group.add(raceDayWorld.group);
  // Only one post at the pit entry. Register the high-visibility mesh itself
  // so a knockdown (and a subsequent reset) moves the entire marker.
  const entryBollard = raceDayWorld?.pitVisuals?.userData.bollard;
  if (entryBollard) {
    const { post, object } = entryBollard;
    const [x, y, z] = post.pos;
    addMovable(post.colliderId, post.tag, {
      object, foot: post.pos,
      info: { type: "flex_bollard", pos: [x, y + post.half[1], z], yaw: 0, color: 0xff5a18, size: post.half.map(h => 2 * h) },
    });
  }
  if (raceDayWorld?.jumbotronBeaconMat) {
    registerGlow(glowMaterials, raceDayWorld.jumbotronBeaconMat, 1.85, 0.20);
    timingPulseMats.push(raceDayWorld.jumbotronBeaconMat);
  }

  prepare?.(group);
  yield 0.83;
  const city = layout.city
    ? buildCity(layout.city, {
        layout, track, glowMaterials, registerGlow, addMovable, windUniform, carPosUniform, seed: forestSeed,
        walls: [...(layout.perimeterLayout?.railSpans ?? []), ...(props ?? []).filter((p) => p.type === 1 || p.type === 2).map(({ pos, yaw, half }) => {
          const alongX = half[0] >= half[2], l = alongX ? half[0] : half[2], dx = (alongX ? Math.cos(yaw) : Math.sin(yaw)) * l, dz = (alongX ? -Math.sin(yaw) : Math.cos(yaw)) * l;
          return [[pos[0] - dx, 0, pos[2] - dz], [pos[0] + dx, 0, pos[2] + dz]];
        })],
      })
    : null;
  if (city) {
    adoptTown(forest, city.group, { biome, seed: forestSeed });
    group.add(city.group);
    group.userData.city = city;
    for (const b of city.balconies ?? []) crowdSystem.fillRail(b, { groundAt: () => b.base[1], seed: (forestSeed ^ Math.round(b.base[0] * 200)) >>> 0 });
  }

  // Every collider that can move or break, with the one who draws it: { tag, setPose, breakAt, restore }
  const movables = new Map([...(raceDayWorld?.movables || []), ...(city?.movables || [])]);
  for (const [id, h] of destructibleById) {
    movables.set(id, {
      tag: h.tag,
      setPose: (pos, quat) => setObjectPose(id, pos, quat),
      breakAt: (worldPos, vel) => breakObject(id, worldPos, vel),
      restore: () => restoreOne(h),
    });
  }

  group.userData.worldColliders = worldColliders;
  group.userData.drawnFronts = drawnFronts;
  group.userData.tyreBelts = tyreBelts;
  group.userData.layout = layout;
  group.userData.grandstands = grandstands;
  group.userData.pitLane = layout.pitLane || null;
  group.userData.raceDaySites = layout.raceDaySites || null;
  group.userData.raceDayWorld = raceDayWorld;
  group.userData.venue = venue;
  group.userData.setPitBoxState = (active, servicing = false, released = false, serviceProgress = undefined) => {
    raceDayWorld?.setPitBoxState?.(active, servicing, released, serviceProgress);
  };
  group.userData.updateInfoBoards = (state, force = false) => {
    const jUpdated = raceDayWorld?.updateJumbotrons?.(state, force) || false;
    // Stagger Timing Tower upload onto a different frame unless forced (zero frame spike!)
    raceDayWorld?.tellPits?.(state);
    const tUpdated = (!jUpdated || force) ? (timingTowerController?.update?.(state, force) || false) : false;
    return jUpdated || tUpdated;
  };
  // Living-crowd reactions (zero alloc, zero material.needsUpdate). level: -1 (hushed) .. 1.5 (roar).
  // Reactions: wavePhase is 0..1 along the main stand (CPU-integrated by CrowdLife), panicPos accepts a
  // Vector3 or [x, y, z], slot 0|1 picks one of two scares that may run at the same time.
  group.userData.crowdSystem = crowdSystem;
  group.userData.crowdReaction = crowdReaction;
  group.userData.setCrowdCheer = crowdSystem.setCheer;
  group.userData.setCrowdReaction = crowdSystem.setReaction;
  group.userData.setCrowdCars = crowdSystem.setCars;
  group.userData.setCrowdClear = crowdSystem.setClear;
  group.userData.campPeople = raceDayWorld?.campPeople || null;
  {
    // CrowdLife photographers also stand behind the armco/catch fence, clear of stands and other structures.
    const spans = layout.perimeterLayout?.railSpans || [];
    let run = 0;
    for (let i = 0; i < spans.length; i++) {
      const [a, b] = spans[i];
      const ex = b[0] - a[0], ez = b[2] - a[2];
      const len = Math.hypot(ex, ez);
      run += len;
      if (len < 0.5 || run < 28) continue;
      const mx = (a[0] + b[0]) * 0.5, mz = (a[2] + b[2]) * 0.5;
      const nx = -ez / len, nz = ex / len;
      const dA = distToTrackXZ(mx + nx * 1.6, mz + nz * 1.6), dB = distToTrackXZ(mx - nx * 1.6, mz - nz * 1.6);
      const side = dA >= dB ? 1 : -1;
      const x = mx + nx * side * 1.15, z = mz + nz * side * 1.15;
      let clear = true;
      for (const st of crowdStands) {
        const dx = x - st.base[0], dz = z - st.base[2];
        const along = dx * st.right[0] + dz * st.right[2], out = dx * st.fwdOut[0] + dz * st.fwdOut[2];
        if (Math.abs(along) < st.L * 0.5 + 6 && out > -4 && out < st.depth + 4) { clear = false; break; }
      }
      if (clear) clear = layout.clearOfProps(x, z, 1.2) && layout.clearOfBuildings(x, z, 1.0);
      if (!clear) continue;
      const y = sampleGroundHeight(x, z);
      if (!Number.isFinite(y) || Math.abs(y - (a[1] + b[1]) * 0.5) > 1.2) continue;
      photoSites.push({ pos: [x, y, z], face: [-nx * side, -nz * side], dTrack: Math.min(dA, dB) });
      run = 0;
    }
  }
  group.userData.crowdStands = crowdStands;
  group.userData.standDefs = layout.standDefs || [];
  group.userData.banks = layout.banks || [];
  group.userData.railCrowds = layout.railCrowds || [];
  group.userData.photoSites = photoSites;
  group.userData.tvHelicopter = heliGroup;
  group.userData.sampleGroundHeight = sampleGroundHeight;
  group.userData.dropFence = venues.dropFence;
  group.userData.snapScuffToBarrier = snapScuffToBarrier;
  group.userData.destructibleWorld = {
    deformArmco,
    snapScuffToBarrier,
    hitTireStack,
    breakObject,
    settleObject,
    hitTree,
    setObjectPose,
    resetDestructibles,
  };
  // One entry per object: who draws it. race-day-world.js brings its own.
  group.userData.movables = movables;

  yield 0.89;
  forest.finish();
  group.add(forest.group);
  group.userData.forest = forest;
  group.userData.turf = turf;
  yield 0.93;

  group.userData.generated = true;
  let step = DETAIL.high;
  /** 'low' | 'medium' | 'high': how much of the world is drawn. Kerbs, boards, walls and all that can be hit stay as they are. */
  group.userData.setDetail = (level) => {
    if (!DETAIL[level]) return;
    step = DETAIL[level];
    group.userData.detail = level;
    balloons.setDetail(level);
    group.traverse((o) => {
      if (o.userData.reach) o.userData.reach = step.rails;
    });
    crowdSystem.setDetail(level);
    raceDayWorld?.setDetail?.(level);
    city?.setDetail?.(level);
    forest.setDetail(level);
    turf.setDetail(level);
    hills?.userData.setDetail(level);
  };
  group.userData.detail = "high";
  const verge = group.userData.focusVerge;
  group.userData.focusVerge = (camera) => {
    if (camera?.position) {
      camPos.copy(camera.position);
      venues.lod(camPos, 120 * step.tyres);
      tyreLod(camPos);
    }
    verge?.(camera);
    forest.focus(camera);
  };

  group.traverse((o) => {
    // Fences, panes and flat shadows show one side at each pixel: one pass, not two with other programs
    if (o.isMesh) for (const m of [].concat(o.material)) if (m.transparent && m.side === THREE.DoubleSide) m.forceSinglePass = true;
    if (o.isMesh && !o.userData.dynamicTransform) { o.updateMatrix(); o.matrixAutoUpdate = false; }
    if (o.isInstancedMesh) {
      o.instanceMatrix.needsUpdate = true;
      o.computeBoundingSphere();
      if (o.userData.boundingSpherePad && o.boundingSphere) {
        o.boundingSphere.radius = Math.max(0.5, o.boundingSphere.radius + o.userData.boundingSpherePad);
      }
    }
  });
  // Only now: an empty instance would spoil the bounds taken above
  for (const c of tyreChunks) setTyreChunk(c, true);

  yield 0.96;
  return group;
}
