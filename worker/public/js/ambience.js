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
import { applyWorldAtmosphere, atmoCacheKey, WORLD_ATMO } from "./lighting.js";
import { buildRaceDayWorld } from "./race-day-world.js";
import { createTimingTowerController, addPitTimingTowerToGroup } from "./info-boards.js";
import {
  COLLIDER_KIND,
  buildWorldLayout,
  computeGuardrailLayout,
  computePerimeterFencingLayout,
} from "./world-colliders.js";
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
    build(name) {
      if (!parts.length) return;
      const geo = mergeSimpleGeos(parts);
      const posAttr = geo.attributes.position;
      const nrmAttr = geo.attributes.normal;
      const tint = new Float32Array(posAttr.count * 3);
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


/** Shared 1024x512 high-res 2x2 F1 live telemetry wall texture (pit-wall command stands, garage workstations & Race Control). */
function pitTelemetryWallTexture() {
  return printPanel(1024, 512, (g, W, H) => {
    g.fillStyle = "#080b10";
    g.fillRect(0, 0, W, H);
    const pad = 12;
    const sw = (W - pad * 3) * 0.5;
    const sh = (H - pad * 3) * 0.5;
    const drawFrame = (x, y, title, accent) => {
      g.fillStyle = "#0e141d";
      g.fillRect(x, y, sw, sh);
      g.strokeStyle = "#26303d";
      g.lineWidth = 2;
      g.strokeRect(x + 1, y + 1, sw - 2, sh - 2);
      g.fillStyle = "#151d29";
      g.fillRect(x + 2, y + 2, sw - 4, 24);
      g.fillStyle = accent;
      g.fillRect(x + 2, y + 2, 5, 24);
      g.fillStyle = "#d8e4f2";
      g.font = "bold 12px monospace";
      g.textAlign = "left";
      g.textBaseline = "middle";
      g.fillText(title, x + 14, y + 14);
    };

    // Q0 Top-Left: Live FIA Timing Tower & Mini-Sector Grid
    const x0 = pad, y0 = pad;
    drawFrame(x0, y0, "LIVE TIMING  ·  LAP 14 / 30  ·  TRACK 34°C", "#e12c24");
    const drivers = [
      ["01", "VER", "#2658d8", "1:18.412", "S", [2, 2, 1]],
      ["02", "APX", "#e12c24", "+0.084", "S", [2, 1, 2]],
      ["03", "VAL", "#d4a628", "+0.219", "M", [1, 1, 0]],
      ["04", "KRN", "#38b4d8", "+0.445", "S", [1, 0, 1]],
      ["05", "SOL", "#ee7624", "+0.618", "M", [0, 1, 1]],
      ["06", "THN", "#229668", "+0.892", "H", [1, 0, 0]],
      ["07", "VTX", "#4488ee", "+1.104", "M", [0, 0, 1]],
      ["08", "NOC", "#9b4ad4", "+1.388", "H", [0, 1, 0]],
    ];
    for (let r = 0; r < drivers.length; r++) {
      const ry = y0 + 32 + r * 24;
      const [pos, code, col, gap, comp, secs] = drivers[r];
      g.fillStyle = r === 1 ? "rgba(225,44,36,0.22)" : (r % 2 ? "rgba(255,255,255,0.03)" : "rgba(0,0,0,0.08)");
      g.fillRect(x0 + 6, ry, sw - 12, 21);
      g.fillStyle = col;
      g.fillRect(x0 + 8, ry + 3, 4, 15);
      g.fillStyle = "#e8eef5";
      g.font = "bold 12px monospace";
      g.fillText(pos + " " + code, x0 + 18, ry + 11);
      g.fillStyle = r === 0 ? "#c858ff" : "#b8c7d8";
      g.fillText(gap, x0 + 96, ry + 11);
      // Tire compound pill
      g.fillStyle = comp === "S" ? "#e12c24" : comp === "M" ? "#f2c622" : "#e8edf2";
      g.beginPath();
      g.arc(x0 + 186, ry + 11, 7, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "#0c1016";
      g.font = "bold 10px sans-serif";
      g.fillText(comp, x0 + 182.5, ry + 11.5);
      // Mini-sector purple/green/yellow blocks
      for (let s = 0; s < 12; s++) {
        const st = secs[Math.floor(s / 4)];
        g.fillStyle = st === 2 ? "#b844ff" : st === 1 ? "#24e064" : "#e8be24";
        g.fillRect(x0 + 210 + s * 22, ry + 5, 18, 11);
      }
    }

    // Q1 Top-Right: Circuit GPS Track Map + Live Onboard Inset
    const x1 = pad * 2 + sw, y1 = pad;
    drawFrame(x1, y1, "CIRCUIT GPS TRACKER  ·  CAR #27 TELEMETRY", "#2ad4ff");
    g.strokeStyle = "rgba(92,124,158,0.22)";
    g.lineWidth = 1;
    for (let gx = x1 + 24; gx < x1 + sw - 12; gx += 32) {
      g.beginPath(); g.moveTo(gx, y1 + 30); g.lineTo(gx, y1 + sh - 10); g.stroke();
    }
    for (let gy = y1 + 44; gy < y1 + sh - 10; gy += 32) {
      g.beginPath(); g.moveTo(x1 + 10, gy); g.lineTo(x1 + sw - 10, gy); g.stroke();
    }
    // Stylized GP circuit loop in 3 sector colors
    const drawLoop = (stroke, width, dash = []) => {
      g.save();
      g.strokeStyle = stroke;
      g.lineWidth = width;
      g.setLineDash(dash);
      g.beginPath();
      g.moveTo(x1 + 52, y1 + 178);
      g.lineTo(x1 + 195, y1 + 178);
      g.bezierCurveTo(x1 + 265, y1 + 178, x1 + 275, y1 + 118, x1 + 225, y1 + 102);
      g.bezierCurveTo(x1 + 188, y1 + 92, x1 + 195, y1 + 58, x1 + 252, y1 + 56);
      g.bezierCurveTo(x1 + 305, y1 + 54, x1 + 318, y1 + 112, x1 + 274, y1 + 132);
      g.bezierCurveTo(x1 + 215, y1 + 148, x1 + 140, y1 + 66, x1 + 78, y1 + 70);
      g.bezierCurveTo(x1 + 24, y1 + 74, x1 + 20, y1 + 178, x1 + 52, y1 + 178);
      g.stroke();
      g.restore();
    };
    drawLoop("rgba(42,212,255,0.25)", 11);
    drawLoop("#28e070", 4);
    drawLoop("#e8be24", 4, [60, 120]);
    // Live GPS transponder dots
    const dots = [[x1 + 142, y1 + 178, "#ff3628", "27"], [x1 + 256, y1 + 68, "#3898ff", "1"], [x1 + 96, y1 + 76, "#f2c622", "14"]];
    for (const [dx, dy, dc, lbl] of dots) {
      g.fillStyle = dc;
      g.beginPath(); g.arc(dx, dy, 7, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#ffffff";
      g.font = "bold 10px monospace";
      g.fillText(lbl, dx + 10, dy + 3);
    }
    // Live Pit/Onboard Camera Inset (bottom-right of Q1)
    const cx = x1 + sw - 166, cy = y1 + sh - 96;
    const camSky = g.createLinearGradient(0, cy, 0, cy + 84);
    camSky.addColorStop(0, "#4e76a6");
    camSky.addColorStop(0.45, "#8aa6be");
    camSky.addColorStop(0.46, "#2c3138");
    camSky.addColorStop(1, "#181b20");
    g.fillStyle = camSky;
    g.fillRect(cx, cy, 154, 84);
    g.fillStyle = "#e12c24";
    g.fillRect(cx + 6, cy + 6, 8, 8);
    g.fillStyle = "#ffffff";
    g.font = "bold 10px monospace";
    g.fillText("LIVE ONBOARD #27", cx + 18, cy + 10);
    g.strokeStyle = "#48586c";
    g.lineWidth = 1.5;
    g.strokeRect(cx, cy, 154, 84);

    // Q2 Bottom-Left: Real-Time Throttle / Brake / Speed / ERS Oscilloscope
    const x2 = pad, y2 = pad * 2 + sh;
    drawFrame(x2, y2, "CAR #27 TRACE  ·  THR / BRK / SPEED / ERS", "#24e064");
    g.strokeStyle = "rgba(100,130,165,0.18)";
    g.lineWidth = 1;
    for (let k = 1; k < 5; k++) {
      const gy = y2 + 28 + k * 40;
      g.beginPath(); g.moveTo(x2 + 12, gy); g.lineTo(x2 + sw - 12, gy); g.stroke();
    }
    const drawWave = (color, baseY, amp, freq, phase, square = false) => {
      g.strokeStyle = color;
      g.lineWidth = 2.4;
      g.beginPath();
      for (let i = 0; i <= 60; i++) {
        const t = i / 60;
        const px = x2 + 14 + t * (sw - 28);
        let v = Math.sin(t * Math.PI * freq + phase) * 0.65 + Math.cos(t * Math.PI * freq * 2.1 - phase) * 0.35;
        if (square) v = v > 0.1 ? 0.95 : -0.85;
        const py = baseY - v * amp;
        if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
      }
      g.stroke();
    };
    drawWave("#24e064", y2 + 84, 34, 3.2, 0.4, true);
    drawWave("#ff382c", y2 + 150, 28, 3.2, 3.5, true);
    drawWave("#32d4ff", y2 + 116, 46, 2.4, 0.8, false);
    drawWave("#f4c828", y2 + 196, 18, 5.5, 1.2, false);
    g.fillStyle = "#24e064"; g.font = "bold 11px monospace"; g.fillText("THR 98%", x2 + 16, y2 + 42);
    g.fillStyle = "#ff382c"; g.fillText("BRK 0 BAR", x2 + 94, y2 + 42);
    g.fillStyle = "#32d4ff"; g.fillText("314 KM/H", x2 + 186, y2 + 42);
    g.fillStyle = "#f4c828"; g.fillText("ERS 84%", x2 + 276, y2 + 42);

    // Q3 Bottom-Right: Tire Carcass Thermal Matrix & Aero / Pit Strategy
    const x3 = pad * 2 + sw, y3 = pad * 2 + sh;
    drawFrame(x3, y3, "TYRE THERMALS  ·  AERO & PIT WINDOW", "#f4a226");
    const tyres = [
      ["FL", "94°C", x3 + 28, y3 + 44, "#e86820"],
      ["FR", "97°C", x3 + 128, y3 + 44, "#ee4224"],
      ["RL", "91°C", x3 + 28, y3 + 132, "#d89222"],
      ["RR", "93°C", x3 + 128, y3 + 132, "#e47220"],
    ];
    for (const [id, temp, tx, ty, tc] of tyres) {
      g.fillStyle = "#161f2b";
      g.fillRect(tx, ty, 78, 72);
      const tg = g.createLinearGradient(tx, ty, tx + 78, ty);
      tg.addColorStop(0, "#24c864");
      tg.addColorStop(0.5, tc);
      tg.addColorStop(1, "#ff3820");
      g.fillStyle = tg;
      g.fillRect(tx + 8, ty + 24, 62, 38);
      g.fillStyle = "#eef4fa";
      g.font = "bold 12px monospace";
      g.fillText(id + " " + temp, tx + 8, ty + 14);
    }
    // Right-side stint & pit strategy bars
    const bx = x3 + 234;
    g.fillStyle = "#b8cadc"; g.font = "bold 11px monospace";
    g.fillText("STINT WEAR   74%", bx, y3 + 52);
    g.fillStyle = "#1e2a38"; g.fillRect(bx, y3 + 62, 224, 14);
    g.fillStyle = "#24e064"; g.fillRect(bx, y3 + 62, 166, 14);
    g.fillText("PIT WINDOW   L16 - L20", bx, y3 + 100);
    g.fillStyle = "#1e2a38"; g.fillRect(bx, y3 + 110, 224, 14);
    g.fillStyle = "#e12c24"; g.fillRect(bx, y3 + 110, 96, 14);
    g.fillStyle = "#f2c622"; g.fillRect(bx + 98, y3 + 110, 126, 14);
    g.fillStyle = "#32d4ff"; g.fillText("BOX #27 READY · 2.4s EST", bx, y3 + 158);
    g.fillStyle = "#22e068"; g.fillRect(bx, y3 + 174, 224, 24);
    g.fillStyle = "#08120c"; g.font = "900 13px sans-serif";
    g.fillText("PIT LANE OPEN  ·  GREEN", bx + 24, y3 + 186);
  });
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
function paddock(pg, bays, width, height, venue, lampMaterial, glowMaterials = null, playerBoxLocalX = null, pitWallTopY = 1.15, wallSideLift = 0, windUniform = null) {
  const w = width / bays;
  const detail = buildingDetails(pg);
  const { block, beam, add } = detail;
  const silver = 0xb8bec8, chrome = 0xd6dce4, white = 0xe8ecf0, rubber = 0x1a1d22;
  const carbon = 0x2d333d, graphite = 0x3b4350, teamJacket = 0x2e3848, red = 0xdc2620, brass = 0xc8a23e;
  const concrete = 0x9b9d99, concreteCap = 0xc8c9c4, galvSteel = 0xb0b8c2;

  const teamRoster = [
    { num: "27", name: "APEX RACING", hex: 0xdc2620, css: "#dc2620", sub: "#f4f6f9" },
    { num: "14", name: "SCUDERIA VALENZA", hex: 0xc22420, css: "#c22420", sub: "#f0c832" },
    { num: "07", name: "KRONOS RACING", hex: 0x245698, css: "#245698", sub: "#d8e0e8" },
    { num: "44", name: "SOLARA GP", hex: 0xe66e1e, css: "#e66e1e", sub: "#1b2028" },
    { num: "11", name: "THORNHILL", hex: 0x1c6e58, css: "#1c6e58", sub: "#b8e63a" },
    { num: "23", name: "VORTEX MOTORSPORT", hex: 0x2676c2, css: "#2676c2", sub: "#38d8f0" },
    { num: "03", name: "NOCTURNE GP", hex: 0x742c92, css: "#742c92", sub: "#d6dce4" },
    { num: "88", name: "ALPINE RUN", hex: 0xc42c3e, css: "#c42c3e", sub: "#eef2f6" },
  ];

  // Align active #27 APEX garage bay directly behind Player Box #27 (and NEVER close it!)
  const apexBay = playerBoxLocalX !== null
    ? Math.max(0, Math.min(bays - 1, Math.floor((width * 0.5 - playerBoxLocalX) / w)))
    : 0;
  const bayTeam = (i) => {
    if (i === apexBay) return teamRoster[0];
    const slot = i < apexBay ? i + 1 : i;
    return teamRoster[1 + ((slot - 1) % (teamRoster.length - 1))];
  };
  const closed = (i) => {
    if (i === apexBay) return false;
    if (bays >= 6) {
      const c1 = (apexBay + 2) % bays;
      const c2 = bays - 1 !== apexBay ? bays - 1 : 0;
      return i === c1 || i === c2;
    }
    return i === (apexBay === bays - 1 ? 0 : bays - 1);
  };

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

  // 1. High-Res Multi-Team F1 Garage Header Fascia (512*bays x 96) matching Ref Photo 2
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
        // Bold italic #27 on BOTH left and right flanks + central APEX RACING wordmark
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
        g.fillText("A P E X", 242, 48, 150);
        g.fillStyle = "#f2d2d0";
        g.font = "bold 14px Arial, sans-serif";
        g.fillText("GP RACING  ·  " + venue, 242, 72, 156);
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
        g.fillText(venue + "  ·  GARAGE " + String(i + 1).padStart(2, "0"), 178, 76, 248);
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

  // 2. High-Res Modular Gloss-Carbon Garage Interior Rear Wall (512*bays x 256) matching Ref Photo 2
  const interior = printPanel(512 * bays, 256, (g, W, H) => {
    for (let i = 0; i < bays; i++) {
      const tm = bayTeam(i);
      g.save();
      g.translate(512 * i, 0);
      // Gloss-carbon modular wall panels with subtle top light-raft wash
      const wallG = g.createLinearGradient(0, 0, 0, H);
      wallG.addColorStop(0, "#2d343e");
      wallG.addColorStop(0.16, "#1b2028");
      wallG.addColorStop(0.75, "#151920");
      wallG.addColorStop(1, "#0f1218");
      g.fillStyle = wallG;
      g.fillRect(0, 0, 512, H);

      // Subtle vertical carbon modular panel seams + brushed stainless trims
      for (let px = 4; px < 512; px += 64) {
        g.fillStyle = "#0a0d11";
        g.fillRect(px, 0, 2, H);
        g.fillStyle = "rgba(255,255,255,0.05)";
        g.fillRect(px + 2, 0, 1, H);
      }
      // Signature team-color horizontal racing stripe + crisp white pinstripe
      g.fillStyle = tm.css;
      g.fillRect(0, 108, 512, 14);
      g.fillStyle = "rgba(255,255,255,0.72)";
      g.fillRect(0, 106, 512, 2);

      // Recessed glowing overhead & vertical LED cove strips
      g.fillStyle = "#f0f7ff";
      g.fillRect(36, 12, 168, 7);
      g.fillRect(308, 12, 168, 7);
      g.fillStyle = "rgba(220,242,255,0.85)";
      g.fillRect(194, 40, 4, 152);
      g.fillRect(314, 40, 4, 152);

      // Left & right glowing multi-screen wall telemetry monitors + stainless rolling tool cabinetry
      for (const mx of [22, 336]) {
        // Wall telemetry monitor bezel + glowing data lines
        g.fillStyle = "#090c11";
        g.fillRect(mx, 44, 154, 56);
        g.strokeStyle = "#3a4450";
        g.lineWidth = 2;
        g.strokeRect(mx + 1, 45, 152, 54);
        for (let r = 0; r < 7; r++) {
          g.fillStyle = ["#34e070", "#38c8ff", "#f2c622", "#c858ff"][(r + i) % 4];
          g.fillRect(mx + 8, 52 + r * 6, 18 + ((r * 13 + i * 7) % 34), 3);
          g.fillStyle = "#9ab4cc";
          g.fillRect(mx + 74, 52 + r * 6, 36 + ((r * 17) % 32), 2);
        }
        // Brushed stainless steel modular roller cabinets beneath stripe
        const cabG = g.createLinearGradient(mx, 142, mx + 154, 248);
        cabG.addColorStop(0, "#6c747e");
        cabG.addColorStop(0.5, "#8e96a0");
        cabG.addColorStop(1, "#555d66");
        g.fillStyle = cabG;
        g.fillRect(mx - 4, 142, 162, 108);
        g.fillStyle = tm.css;
        g.fillRect(mx - 4, 142, 162, 8);
        for (let dr = 0; dr < 6; dr++) {
          g.fillStyle = "#2b313a";
          g.fillRect(mx, 154 + dr * 15, 154, 2);
          g.fillStyle = "#dce2e8";
          g.fillRect(mx + 14, 159 + dr * 15, 126, 3);
        }
      }

      // Central rear paddock access double-door + illuminated team bay header plate
      g.fillStyle = "#202730";
      g.fillRect(204, 48, 104, 208);
      g.fillStyle = "#0e131a";
      g.fillRect(212, 58, 88, 66);
      g.fillStyle = tm.css;
      g.fillRect(212, 128, 88, 6);
      g.fillStyle = "#d8e0e8";
      g.fillRect(284, 156, 14, 4);
      g.fillStyle = "#e6eef6";
      g.font = "italic 900 22px Arial, sans-serif";
      g.textAlign = "center";
      g.fillText("#" + tm.num, 256, 38);
      g.restore();
    }
  });
  printedFascia(pg, 0, 1.80, 5.29, width, 3.64, interior, 0.92);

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
  const doorMat = wirePaddockAtmo(
    new THREE.MeshStandardMaterial({ map: shutterMap, roughness: 0.48, metalness: 0.52 }),
    "ApexPaddockDoor2026_v1",
    0.58,
  );

  // Shared emissive & special materials (ZERO PointLights!)
  const soffitLedMat = wirePaddockAtmo(new THREE.MeshStandardMaterial({
    color: 0xdce6f0,
    emissive: 0xf4f8ff,
    emissiveIntensity: 2.35,
    roughness: 0.18,
    metalness: 0.05,
  }), "ApexPaddockSoffitLed2026_v1", 0.35, false);
  if (glowMaterials) registerGlow(glowMaterials, soffitLedMat, 2.35, 0.55);

  const telemetryTex = pitTelemetryWallTexture();
  const telemetryTimeU = windUniform || { value: 0 };
  const telemetryScreenMat = new THREE.MeshStandardMaterial({
    map: telemetryTex,
    emissiveMap: telemetryTex,
    emissive: 0xffffff,
    emissiveIntensity: 1.35,
    roughness: 0.16,
    metalness: 0.12,
    envMapIntensity: 0.9,
  });
  telemetryScreenMat.customProgramCacheKey = () => "ApexPitTelemetryScreen2026_v2";
  telemetryScreenMat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = telemetryTimeU;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uWindTime;")
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
        #ifdef USE_EMISSIVEMAP
        {
          // Zero-CPU live scrolling ECU dual-channel oscilloscope + blinking sector LEDs!
          vec2 tUv = vEmissiveMapUv;
          float tScope = step(0.08, tUv.x) * step(tUv.x, 0.92) * step(0.18, tUv.y) * step(tUv.y, 0.72);
          float sx = tUv.x * 16.0 - uWindTime * 3.8;
          float ch1 = 0.50 + 0.14 * sin(sx) * cos(sx * 0.43 + 0.7) + 0.04 * sin(sx * 2.9);
          float ch2 = 0.34 + 0.09 * sin(sx * 0.78 + 1.9) * sin(sx * 0.31);
          float line1 = (1.0 - smoothstep(0.008, 0.022, abs(tUv.y - ch1))) * tScope;
          float line2 = (1.0 - smoothstep(0.008, 0.022, abs(tUv.y - ch2))) * tScope;
          // Moving scan cursor bar across oscilloscope
          float scanX = fract(uWindTime * 0.32);
          float scanGlow = (1.0 - smoothstep(0.0, 0.035, abs(tUv.x - scanX))) * tScope * 0.35;
          // 3 blinking motorsport sector telemetry status LEDs along top bezel
          float ledRow = step(0.78, tUv.y) * step(tUv.y, 0.89);
          float led1 = ledRow * (1.0 - smoothstep(0.014, 0.024, length(tUv - vec2(0.16, 0.835)))) * (0.35 + 0.65 * step(0.0, sin(uWindTime * 5.2)));
          float led2 = ledRow * (1.0 - smoothstep(0.014, 0.024, length(tUv - vec2(0.24, 0.835)))) * (0.35 + 0.65 * step(0.0, sin(uWindTime * 5.2 + 2.1)));
          float led3 = ledRow * (1.0 - smoothstep(0.014, 0.024, length(tUv - vec2(0.32, 0.835)))) * (0.35 + 0.65 * step(0.0, sin(uWindTime * 7.8 + 4.2)));
          totalEmissiveRadiance += vec3(0.14, 0.96, 1.0) * (line1 * 0.95 + scanGlow)
            + vec3(0.16, 1.0, 0.46) * (line2 * 0.85)
            + vec3(0.78, 0.28, 1.0) * (led1 * 1.45)
            + vec3(0.14, 1.0, 0.48) * (led2 * 1.45)
            + vec3(1.0, 0.68, 0.12) * (led3 * 1.45);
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
  if (glowMaterials) registerGlow(glowMaterials, telemetryScreenMat, 1.35, 0.55);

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

  const bayBounceMat = wirePaddockAtmo(new THREE.MeshStandardMaterial({
    color: 0xbec6cf,
    emissive: 0xedf4ff,
    emissiveIntensity: 0.42,
    roughness: 0.22,
    metalness: 0.14,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  }), "ApexPaddockBayBounce2026_v1", 0.45);
  const bayBounceGeo = new THREE.PlaneGeometry(1, 3.6);
  bayBounceGeo.rotateX(-Math.PI / 2);

  // 3. High-Res Glossy Light-Grey Reflective Epoxy Garage Floor (1024 x 512) matching Ref Photo 2
  const floor = printPanel(1024, 512, (g, W, H) => {
    const epoxy = g.createLinearGradient(0, 0, 0, H);
    epoxy.addColorStop(0.0, "#969ca4");
    epoxy.addColorStop(0.06, "#b4bac2");
    epoxy.addColorStop(0.45, "#c6ccd4");
    epoxy.addColorStop(0.84, "#adb4bd");
    epoxy.addColorStop(1.0, "#7c848e");
    g.fillStyle = epoxy;
    g.fillRect(0, 0, W, H);
    // Subtle tiled epoxy expansion seams
    g.fillStyle = "rgba(42,48,56,0.20)";
    for (let x = 0; x < W; x += 64) g.fillRect(x, 0, 1.5, H);
    for (let y = 0; y < H; y += 64) g.fillRect(0, y, W, 1.5);
    // Subtle per-bay overhead light-raft specular bloom & faint twin tire roll-in tracks
    const bayPx = W / Math.max(1, bays);
    for (let b = 0; b < bays; b++) {
      const cx = (b + 0.5) * bayPx;
      const specG = g.createRadialGradient(cx, H * 0.44, 12, cx, H * 0.44, bayPx * 0.48);
      specG.addColorStop(0, "rgba(255,255,255,0.22)");
      specG.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = specG;
      g.fillRect(b * bayPx, 36, bayPx, H - 72);
      // Faint dark vulcanized tire roll-in tracks inside garage bay
      g.fillStyle = "rgba(24,28,34,0.12)";
      g.fillRect(cx - bayPx * 0.22, 34, bayPx * 0.08, H * 0.72);
      g.fillRect(cx + bayPx * 0.14, 34, bayPx * 0.08, H * 0.72);
      // Subtle yellow safety equipment-zone corner borders
      g.fillStyle = "rgba(228,192,48,0.52)";
      g.fillRect(b * bayPx + 6, 48, 3, H - 120);
      g.fillRect((b + 1) * bayPx - 9, 48, 3, H - 120);
    }
    // Crisp crimson garage threshold line at front mouth (z ~ 0.05) flanked by white borders (Ref Photo 2!)
    g.fillStyle = "#f2f4f8";
    g.fillRect(0, 15, W, 3);
    g.fillStyle = "#cf2822";
    g.fillRect(0, 18, W, 16);
    g.fillStyle = "#f2f4f8";
    g.fillRect(0, 34, W, 3);
  });
  const deck = new THREE.Mesh(
    new THREE.PlaneGeometry(width, 5.8),
    wirePaddockAtmo(new THREE.MeshStandardMaterial({
      map: floor,
      roughness: 0.24,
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
    // Neck + head + either smooth full-face F1 pit helmet OR over-ear race communication headset + boom mic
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
      add(new THREE.CylinderGeometry(0.342, 0.342, 0.285, 16), 0x1b1e24, tx, ty, tz);
      // Quilted blanket top/bottom rolled piping ribs
      add(new THREE.TorusGeometry(0.340, 0.018, 6, 16).rotateX(Math.PI * 0.5), 0x262b33, tx, ty + 0.13, tz);
      add(new THREE.TorusGeometry(0.340, 0.018, 6, 16).rotateX(Math.PI * 0.5), 0x262b33, tx, ty - 0.13, tz);
      // Bold red/team horizontal Velcro compression band
      add(new THREE.CylinderGeometry(0.348, 0.348, 0.068, 16, 1, true), bandColor, tx, ty, tz);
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

  for (let i = 0; i < bays; i++) {
    const x = width * 0.5 - (i + 0.5) * w;
    const tm = bayTeam(i);
    const accent = tm.hex;
    const isApex = i === apexBay;
    const r = x + w * 0.5;
    const innerHalf = Math.max(2.2, w * 0.5 - 0.36);

    // Concrete bay dividing wall + protective front steel bumper & fire extinguisher
    block(r, 1.95, 2.75, 0.17, 3.90, 5.5, graphite);
    block(r - 0.112, 1.91, 2.8, 0.062, 3.74, 5.48, carbon);
    block(r, 1.39, -0.058, 0.29, 2.78, 0.19, silver);
    block(r, 0.55, -0.16, 0.33, 0.78, 0.055, red);
    block(x, height - 0.39, -0.076, w, 0.80, 0.30, carbon);
    block(x, 3.36, 0.04, w - 0.22, 0.092, 0.44, silver);

    // Linear recessed exterior overhang soffit LED light strips (Ref Photo 1!)
    for (const sxOff of [-w * 0.22, w * 0.22]) {
      block(x + sxOff, 4.19, -1.15, w * 0.26, 0.045, 0.16, graphite);
      pushBoxTo(soffitQuads, x + sxOff, 4.16, -1.15, w * 0.24, 0.025, 0.11);
    }

    if (closed(i)) {
      const shutter = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.39, 3.41), doorMat);
      shutter.position.set(x, 1.73, 0.176);
      shutter.rotation.y = Math.PI;
      pg.add(shutter);
      continue;
    }

    // Gloss-carbon interior modular side partition walls with crimson/team horizontal stripe (Ref Photo 2!)
    for (const side of [-1, 1]) {
      const wx = x + side * (innerHalf - 0.04);
      block(wx, 1.55, 2.72, 0.08, 3.04, 4.95, carbon);
      block(wx - side * 0.046, 1.62, 2.72, 0.015, 0.11, 4.92, accent);
      block(wx - side * 0.046, 2.98, 2.72, 0.015, 0.05, 4.92, accent);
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

    // Subtle light-raft specular floor bounce pad on glossy epoxy deck
    const bouncePad = new THREE.Mesh(bayBounceGeo, bayBounceMat);
    bouncePad.position.set(x, 0.042, 2.35);
    bouncePad.scale.x = raftW * 0.92;
    pg.add(bouncePad);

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
        ms < 0 ? 0.0 : 0.5, ms < 0 ? 0.5 : 1.0,
        0.0, 1.0,
      );
    }

    // Rolling aluminum-trimmed road flight cases tucked along garage side walls (Ref Photo 1 & 2)
    const sideSign = isApex ? 1 : (i % 2 ? 1 : -1);
    addFlightCase(x - sideSign * (innerHalf - 0.52), 1.98, 0.84, 0.70, 0.54, accent);
    addFlightCase(x - sideSign * (innerHalf - 0.48), 2.72, 0.76, 0.56, 0.48, accent);

    // 2-tier tubular steel spare slick tire rack along rear side wall (z = 3.55, Ref Photo 1!)
    const rackX = x + sideSign * (innerHalf - 0.44);
    const rackZ = 3.55;
    for (const endZ of [-0.88, 0.88]) {
      beam(rackX - 0.30, 0.04, rackZ + endZ, rackX - 0.30, 1.76, rackZ + endZ, 0.028, silver, 6);
      beam(rackX + 0.30, 0.04, rackZ + endZ, rackX + 0.30, 1.76, rackZ + endZ, 0.028, silver, 6);
    }
    for (const tierY of [0.36, 1.16]) {
      beam(rackX - 0.22, tierY, rackZ - 0.90, rackX - 0.22, tierY, rackZ + 0.90, 0.024, graphite, 6);
      beam(rackX + 0.22, tierY, rackZ - 0.90, rackX + 0.22, tierY, rackZ + 0.90, 0.024, graphite, 6);
      const compColor = tierY < 0.8 ? (i % 2 === 0 ? 0xe42622 : 0xf2c822) : 0xe8ecf0;
      for (let t = 0; t < 4; t++) {
        const tz = rackZ - 0.58 + t * 0.39;
        add(new THREE.CylinderGeometry(0.31, 0.31, 0.27, 12).rotateX(Math.PI * 0.5), rubber, rackX, tierY + 0.25, tz);
        add(new THREE.CylinderGeometry(0.315, 0.315, 0.042, 12, 1, true).rotateX(Math.PI * 0.5), compColor, rackX, tierY + 0.25, tz);
      }
    }

    // Garage mouth equipment — STRICTLY z >= -0.58 (huge clearance behind driveable pit lane z = -0.85 .. -4.45!)
    // On active #27 APEX bay, keep mouth framing clean (zero double-stacking with race-day-world Box #27 warmers/jack/N2!)
    // and showcase the spare carbon AR-01 front-wing trolley prominently in the open garage bay!
    if (isApex) {
      addNitrogenCage(x + sideSign * (innerHalf - 0.44), 1.65);
      addFlightCase(x - sideSign * (innerHalf - 0.54), 1.18, 0.86, 0.72, 0.56, red);
    } else {
      addNitrogenCage(x + sideSign * (innerHalf - 0.44), 0.16);
      addTireWarmerStack(x + sideSign * (innerHalf - 1.16), -0.22, accent);
      addQuickLiftJack(x + sideSign * (innerHalf - 1.70), -0.22);
    }

    // Wheeled Spare Carbon AR-01 Front-Wing Trolley inside bay mouth (z = +1.25 on #27, +1.15 on alternating bays, Ref Photo 2!)
    if (isApex || i % 2 === 0) {
      addFrontWingTrolley(x + (isApex ? 0.0 : -sideSign * 0.22), isApex ? 1.25 : 1.15, accent);
    }

    // 4. Upgraded Overhead 3K Carbon Swing-Arm Gantry Booms (ALL parts strictly y >= 2.30 m!)
    // Stow booms on extreme pit-entry/pit-exit corner bays (i === 0 or i === bays - 1) so the overhead
    // PIT IN / PIT EXIT speed boards & 5-lamp FIA traffic light tree stay 100% unobstructed, AND skip
    // legacy overhead boom/lamp/reel props across Box #27's player bay span so Box #27's bespoke animated
    // 10-person gantry, braided hoses & mutually-exclusive FIA lamps in race-day-world.js have ZERO duplicates!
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

      // Angled Hanging Dual-Lens FIA Pit-Release LED Traffic Light Pod (y = 2.68 m, bottom 2.56 m >= 2.25 m)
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
      crew(x + 0.35, -0.44, accent, i % 2 === 0 ? 0.58 : -0.78, { helmeted: true });
    }
  }

  // 5. Concrete FIA Pit Retaining Wall (Jersey Profile + Expansion Seams) & Recessed Pit-Lane Drainage Trench Grate
  const wallH = Math.max(1.15, pitWallTopY);
  block(0, 0.18, -6.08, width + 1.6, 0.36, 0.56, 0x868883);
  block(0, wallH * 0.5, -6.08, width + 1.6, wallH, 0.40, concrete);
  block(0, wallH + 0.04, -6.08, width + 1.64, 0.11, 0.48, concreteCap);
  for (let ex = -width * 0.5; ex <= width * 0.5; ex += 4.0) {
    block(ex, wallH * 0.5, -5.875, 0.028, wallH, 0.018, 0x4e5258);
  }

  // Flush recessed cast-iron slotted pit-lane drainage trench grate along z = -4.42 (Ref Photo 1!)
  // Raised cleanly by wallSideLift so it stays 100% crisp & visible on sloped pit embankments!
  const drainY = wallSideLift * 0.78 + 0.085;
  const drainTex = pitDrainGrateTexture();
  drainTex.repeat.set(Math.max(8, Math.round(width * 0.85)), 1);
  const drainGeo = new THREE.PlaneGeometry(width + 1.2, 0.26);
  drainGeo.rotateX(-Math.PI / 2);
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
  drainMesh.position.set(0, drainY, -4.42);
  pg.add(drainMesh);

  // 6. FIA Galvanized Steel Safety Debris Catch-Fence atop concrete pit wall (z = -6.12, Ref Photo 1!)
  const standXs = [width * 0.31, -width * 0.185];
  const fenceStart = -(width * 0.5 + 0.72);
  const fenceEnd = width * 0.5 + 0.72;
  const fenceSpan = fenceEnd - fenceStart;
  const postCount = Math.max(8, Math.round(fenceSpan / 3.2));
  const postStep = fenceSpan / postCount;
  const fenceZ = -6.12;
  const fenceBotY = wallH + 0.06;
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
  for (const cy of [fenceBotY + 0.58, fenceBotY + 1.38, fenceTopY]) {
    beam(fenceStart, cy, fenceZ, fenceEnd, cy, fenceZ, 0.016, galvSteel, 6);
  }
  beam(fenceStart, fenceTopY + ohDy, fenceZ + ohDz, fenceEnd, fenceTopY + ohDy, fenceZ + ohDz, 0.024, galvSteel, 6);

  // Build wire-mesh fence panels with clean FIA pit-signalling / sightline windows behind each engineer stand!
  const addFencePanel = (xA, xB, yA, yB, zPos, tiltX = 0) => {
    const segW = xB - xA;
    const segH = yB - yA;
    if (segW <= 0.15 || segH <= 0.15) return;
    const g = new THREE.PlaneGeometry(segW, segH);
    const uv = g.attributes.uv;
    for (let k = 0; k < uv.count; k++) {
      uv.setXY(k, uv.getX(k) * segW * 1.15, uv.getY(k) * segH * 1.15);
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
  const openings = standXs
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
    const cfTex = catchFenceTexture();
    const pitCatchFenceMat = new THREE.MeshStandardMaterial({
      color: 0xd0d9e4,
      map: cfTex,
      metalness: 0.62,
      roughness: 0.36,
      envMapIntensity: 1.10,
      alphaTest: 0.25,
      alphaToCoverage: false,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    pitCatchFenceMat.userData.allowTransparentAtmo = true;
    pitCatchFenceMat.customProgramCacheKey = () => "ApexPitCatchFence2026_v2";
    pitCatchFenceMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <map_fragment>", `
          #include <map_fragment>
          #ifdef USE_MAP
            vec2 pcfFw = max(fwidth(vMapUv), vec2(0.002));
            float pcfNyquist = smoothstep(0.08, 0.28, max(pcfFw.x, pcfFw.y));
            float pcfSharpen = max(fwidth(diffuseColor.a), 0.06);
            float pcfCrisp = clamp((diffuseColor.a - 0.32) / pcfSharpen + 0.50, 0.0, 1.0);
            // Smoothly replace sub-pixel aliasing at range with band-limited wire coverage
            diffuseColor.a = mix(pcfCrisp, 0.34, pcfNyquist);
          #endif
        `)
        .replace("#include <alphatest_fragment>", `
          #include <alphatest_fragment>
          {
            float pcfDist = length(vViewPosition);
            float pcfFarFade = 1.0 - smoothstep(35.0, 125.0, pcfDist);
            diffuseColor.a *= mix(0.88, 0.26, smoothstep(35.0, 90.0, pcfDist)) * pcfFarFade;
          }
        `);
      applyWorldAtmosphere?.(shader, {
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        wetSurface: true,
        cloudStrength: 0.58,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      });
    };
    const cfMesh = new THREE.Mesh(mergeSimpleGeos(catchFenceGeos), pitCatchFenceMat);
    cfMesh.name = "Pit wall FIA catch fence";
    cfMesh.castShadow = false;
    cfMesh.userData.skipShadowCast = true;
    pg.add(cfMesh);
    for (const g of catchFenceGeos) g.dispose();
  }

  // 7. Galvanized Tubular Steel Pedestrian Safety Railings along pit-wall walkway (z = -4.68, Ref Photo 1!)
  // Seated cleanly on a flush concrete pit-wall curb lifted by wallSideLift so full 90 cm railing & base plates show!
  const railZ = -4.68;
  const railBaseY = wallSideLift * 0.88 + 0.04;
  // Low concrete pit-wall service sidewalk curb under railings & command stands (z = -4.60 .. -5.92)
  block(0, railBaseY * 0.5 - 0.08, -5.26, width + 1.2, railBaseY + 0.20, 1.34, 0x767a80);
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
  // Rooftop FIA Broadcast Satellite Uplink Dish & Microwave Telemetry Masts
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
  pushPlaneTo(telemetryQuads, 0, 6.36, -2.775, 4.25, 1.18, 0, Math.PI, 0, 1, 0, 1);

  // 9. Upgraded Gloss-Carbon 4-Screen FIA Pit-Wall Telemetry Command Stands (Ref Photo 1 & Ref Photo 2!)
  // Elevated cleanly above the sloped pit embankment so chrome chair bases, footrests & carbon plinth sit 100% proud!
  const standLift = wallSideLift * 0.96 + 0.14;
  for (const x of standXs) {
    const z = -5.34;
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

    // Dual-Row 4-Screen Glowing F1 Live Telemetry Wall (facing +Z toward pit lane & garages!)
    for (let col = 0; col < 2; col++) {
      const mx = x + (col === 0 ? -1.04 : 1.04);
      // Upper telemetry monitor (tilted slightly downward for seated engineers)
      block(mx, y0 + 1.98, z - 0.50, 1.94, 0.56, 0.06, 0x0e1117, 0.10, 0);
      pushPlaneTo(telemetryQuads, mx, y0 + 1.98, z - 0.462, 1.84, 0.48, 0.10, 0, col * 0.5, (col + 1) * 0.5, 0.5, 1.0);
      // Lower telemetry monitor (ergonomically angled upward)
      block(mx, y0 + 1.39, z - 0.48, 1.94, 0.54, 0.06, 0x0e1117, -0.06, 0);
      pushPlaneTo(telemetryQuads, mx, y0 + 1.39, z - 0.442, 1.84, 0.46, -0.06, 0, col * 0.5, (col + 1) * 0.5, 0.0, 0.5);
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
  detail.build("Service apron, shop equipment and team personnel");
}

// ---------------------------------------------------------------------------
// AAA Motorsport Grandstand Crowd (Sculpted Anatomy + Articulated GPU Rig)
// ---------------------------------------------------------------------------

/** Remap all vertex UVs of a BufferGeometry into a clean rectangular UV sub-patch. */
function remapGeoUvToPatch(geo, u0, u1, v0, v1) {
  const uvAttr = geo.attributes.uv;
  if (!uvAttr) return geo;
  const du = u1 - u0;
  const dv = v1 - v0;
  for (let i = 0; i < uvAttr.count; i++) {
    const u = Math.max(0, Math.min(1, uvAttr.getX(i)));
    const v = Math.max(0, Math.min(1, uvAttr.getY(i)));
    uvAttr.setXY(i, u0 + u * du, v0 + v * dv);
  }
  uvAttr.needsUpdate = true;
  return geo;
}

/** Signed distance from 2D point (px, py) to line segment (ax, ay)-(bx, by). */
function crowdSdSeg(px, py, ax, ay, bx, by) {
  const pax = px - ax, pay = py - ay;
  const bax = bx - ax, bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / Math.max(1e-8, bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

/** Deterministic 2D hash in [-1, 1] for subtle textile/skin micro-grain. */
function crowdHash2(x, y) {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return (((n ^ (n >>> 16)) >>> 0) / 2147483647.5) - 1.0;
}

/**
 * Procedural 1024x512 4-Variant Motorsport Wardrobe Atlas (albedo+tintMask, roughness, soft Sobel normal)
 * plus a clean 128x128 denim/twill normal map for trousers.
 * Slots (256px each): 0=Team Graphic Tee, 1=Open-Zip Paddock Jacket, 2=F1 Team Polo, 3=Motorsport Pullover.
 * RGB holds sRGB garment luminance/print color; Alpha holds team-color tint weight (1=full team color, 0=neutral graphic).
 */
function createCrowdFabricTextures() {
  const W = 1024, H = 512, SLOT_W = 256;
  const mapData = new Uint8Array(W * H * 4);
  const roughData = new Uint8Array(W * H * 4);
  const height = new Float32Array(W * H);

  for (let y = 0; y < H; y++) {
    const v = 1.0 - y / (H - 1); // 0 = waist hem, 1 = collar/shoulders
    const flipRow = (H - 1 - y) * W;
    for (let x = 0; x < W; x++) {
      const slot = x >> 8; // 0..3
      const lx = x & 255;
      const lu = lx / (SLOT_W - 1);
      // Front center of lofted torso is at lu = 0.25 (-Z); back center is lu = 0.75 (+Z); sides at 0/1 & 0.50
      const df = lu - 0.25;
      const absDf = Math.abs(df);
      const isFront = absDf < 0.23;
      const grain = crowdHash2(x, y) * 0.011;

      // Fine matte cotton/pique micro-weave (ZERO horizontal sin(y) ribbing!)
      const weaveA = ((x ^ y) & 3) === 0 ? 0.016 : -0.007;
      const weaveB = ((x + y) & 1) === 0 ? 0.008 : -0.008;
      // Gentle multi-axis natural vertical/diagonal cloth ease (no horizontal bands)
      const drapeSoft = Math.sin(lu * Math.PI * 6.0 + v * 1.4 + slot * 1.7) * 0.010 * (1.0 - Math.abs(v - 0.45));

      let r = 0.945 + weaveA + weaveB + grain + drapeSoft;
      let g = r;
      let b = r * 0.996;
      let tint = 1.0;
      let hVal = 0.5 + weaveA * 1.2 + weaveB * 0.8 + grain * 0.9 + drapeSoft * 0.8;
      let rough = 0.88 - weaveA * 0.4;

      // Keep outer 4 px of each slot uniform neutral seam fabric so mipmaps never bleed across slots
      const inGuard = lx < 4 || lx > 251;
      // Actual anatomical side torso seams (lu near 0.50)
      if (!inGuard && Math.abs(lu - 0.50) < 0.0055) {
        r *= 0.89; g *= 0.89; b *= 0.89;
        hVal -= 0.05;
      }
      // Tailored subtle waist hem stitch
      if (Math.abs(v - 0.048) < 0.005) {
        r *= 0.90; g *= 0.90; b *= 0.90;
        hVal -= 0.04;
      }

      if (!inGuard) {
        if (slot === 0) {
          // Slot 0: Team Graphic Tee — matte cotton jersey + narrow 2% crew-neck + diagonal racing stripe + chest team badge
          rough = 0.90 - weaveA * 0.35;
          if (v > 0.962) {
            const collarRib = Math.sin(lu * Math.PI * 72.0) * 0.018;
            r = 0.80 + collarRib; g = r; b = r * 0.99;
            tint = 0.82;
            hVal += 0.03 + collarRib;
          } else if (Math.abs(v - 0.960) < 0.005) {
            r *= 0.82; g *= 0.82; b *= 0.82;
            hVal -= 0.06;
          }
          // Subtle diagonal motorsport racing stripe across front chest
          if (isFront && v > 0.14 && v < 0.88) {
            const diag = (v - 0.48) - df * 1.15;
            if (Math.abs(diag - 0.035) < 0.032) {
              r = 0.92 + grain; g = 0.93 + grain; b = 0.95 + grain;
              tint = 0.22;
              rough = 0.83;
            } else if (Math.abs(diag + 0.018) < 0.009) {
              r = 0.19 + grain; g = 0.21 + grain; b = 0.25 + grain;
              tint = 0.12;
              rough = 0.82;
            }
          }
          // Crisp miniature left-chest team shield badge (lu ~ 0.32, v ~ 0.70)
          const bdx = (lu - 0.322) / 0.024;
          const bdy = (v - 0.705) / 0.038;
          const shieldW = bdy < 0 ? Math.max(0.05, 1.0 + bdy * 0.55) : 1.0;
          if (Math.abs(bdy) <= 1.0 && Math.abs(bdx) <= shieldW) {
            const onBorder = Math.abs(bdy) > 0.76 || Math.abs(bdx) > shieldW - 0.22;
            if (onBorder) {
              r = 0.16; g = 0.18; b = 0.22; tint = 0.05;
            } else if (Math.abs(bdx + bdy * 0.55) < 0.24) {
              r = 0.92; g = 0.92; b = 0.92; tint = 0.92;
            } else {
              r = 0.92; g = 0.93; b = 0.95; tint = 0.08;
            }
            hVal += 0.03;
            rough = 0.78;
          }
        } else if (slot === 1) {
          // Slot 1: Open-Zip Paddock Jacket / Hoodie — vertical dark center zipper + collar lapels + inner crew tee + pocket seams
          rough = 0.83 - weaveA * 0.3;
          const vOpenHalf = v > 0.71 ? (v - 0.71) * 0.25 : 0.0;
          if (v > 0.71 && absDf < vOpenHalf) {
            // Contrasting light heather-grey/off-white inner crew tee inside upper V-chest
            const edgeAo = 0.86 + 0.14 * Math.min(1, (vOpenHalf - absDf) / 0.016);
            r = (0.85 + weaveB + grain) * edgeAo;
            g = (0.86 + weaveB + grain) * edgeAo;
            b = (0.88 + weaveB + grain) * edgeAo;
            if (v > 0.945) {
              r *= 0.86; g *= 0.86; b *= 0.86;
            }
            tint = 0.08;
            rough = 0.91;
            hVal -= 0.06;
          } else if (v > 0.71 && absDf < vOpenHalf + 0.030) {
            // Subtle folded jacket collar lapels framing the V-opening
            const lapelDist = absDf - vOpenHalf;
            const edgeDark = lapelDist < 0.005 || lapelDist > 0.025 ? 0.76 : 0.93;
            r *= edgeDark; g *= edgeDark; b *= edgeDark;
            hVal += lapelDist < 0.025 ? 0.05 : -0.04;
          } else if (v >= 0.02 && v <= 0.725 && absDf < 0.0125) {
            // Crisp dark gunmetal vertical center zipper with subtle alternating teeth
            const isTeeth = absDf < 0.0042;
            if (isTeeth) {
              const tooth = ((y >> 1) & 1) === 0 ? 0.30 : 0.14;
              r = tooth; g = tooth * 1.03; b = tooth * 1.10;
              tint = 0.04;
              rough = 0.44;
              hVal += ((y >> 1) & 1) === 0 ? 0.08 : -0.03;
            } else {
              r = 0.19; g = 0.21; b = 0.25;
              tint = 0.06;
              rough = 0.76;
              hVal -= 0.03;
            }
          }
          // Subtle hood/collar back trim
          if (!isFront && v > 0.86) {
            r *= 0.86; g *= 0.86; b *= 0.86;
            hVal += 0.03;
          }
          // Faint diagonal lower hand-warmer pocket seams
          if (isFront && v > 0.14 && v < 0.38) {
            const pTarget = 0.088 + (v - 0.14) * 0.28;
            if (Math.abs(absDf - pTarget) < 0.0055) {
              r *= 0.74; g *= 0.74; b *= 0.74;
              hVal -= 0.07;
            }
          }
        } else if (slot === 2) {
          // Slot 2: F1 Team Polo Shirt — folded dark collar + short 2-button placket + shoulder color-block yoke
          const pique = (((x & 1) === 0) !== ((y & 1) === 0)) ? 0.014 : -0.010;
          r += pique; g += pique; b += pique;
          hVal += pique * 1.4;
          rough = 0.88;
          // Contrasting shoulder color-block yoke across upper chest/shoulders/back
          if (v > 0.785 && v <= 0.915) {
            r = 0.42 + pique + grain; g = 0.44 + pique + grain; b = 0.48 + pique + grain;
            tint = 0.42;
          } else if (Math.abs(v - 0.782) < 0.0065) {
            // Crisp team piping separating yoke & body
            r = 0.91; g = 0.92; b = 0.94;
            tint = 0.18;
            hVal += 0.03;
          }
          // Folded polo shirt collar
          if (v > 0.915) {
            const foldShade = v < 0.928 ? 0.72 : 1.0;
            r = (0.24 + grain) * foldShade; g = (0.26 + grain) * foldShade; b = (0.30 + grain) * foldShade;
            tint = 0.22;
            hVal += v < 0.928 ? -0.05 : 0.05;
          }
          // Short 2-button front placket (v in [0.66..0.92], centered at lu = 0.25)
          if (isFront && v >= 0.655 && v <= 0.922 && absDf < 0.016) {
            const onBorder = absDf > 0.0125 || v < 0.666;
            r = onBorder ? 0.20 : 0.34;
            g = onBorder ? 0.22 : 0.36;
            b = onBorder ? 0.25 : 0.40;
            tint = onBorder ? 0.16 : 0.34;
            hVal += onBorder ? -0.04 : 0.03;
            // Two subtle placket buttons
            for (const bv of [0.725, 0.825]) {
              const bd = Math.hypot(df / 0.0065, (v - bv) / 0.012);
              if (bd < 1.0) {
                const btnShade = bd > 0.72 ? 0.45 : 0.82;
                r = btnShade; g = btnShade; b = btnShade * 1.02;
                tint = 0.06;
                rough = 0.42;
                hVal += 0.09 * (1.0 - bd);
              }
            }
          }
        } else {
          // Slot 3: Motorsport Pullover / Windbreaker — athletic V-chevron + natural organic drape folds
          rough = 0.78 - weaveA * 0.25;
          const orgFold = Math.sin(lu * Math.PI * 10.0 + Math.cos(v * 3.8 + lu * 4.5) * 0.8) * 0.014;
          r += orgFold; g += orgFold; b += orgFold;
          hVal += orgFold * 1.1;
          // Minimal athletic mock-neck collar trim
          if (v > 0.952) {
            r = 0.21 + grain; g = 0.23 + grain; b = 0.27 + grain;
            tint = 0.22;
            hVal += 0.03;
          }
          // Clean diagonal athletic chest chevron across front
          if (isFront) {
            const chevV = 0.55 + absDf * 0.68;
            if (Math.abs(v - chevV) < 0.030) {
              r = 0.92 + grain; g = 0.93 + grain; b = 0.95 + grain;
              tint = 0.18;
              rough = 0.74;
              hVal += 0.025;
            } else if (Math.abs(v - (chevV - 0.042)) < 0.011) {
              r = 0.18 + grain; g = 0.20 + grain; b = 0.24 + grain;
              tint = 0.08;
              rough = 0.76;
              hVal -= 0.02;
            }
          }
        }
      }

      const o = (flipRow + x) * 4;
      mapData[o] = Math.max(0, Math.min(255, Math.round(r * 255)));
      mapData[o + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
      mapData[o + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
      mapData[o + 3] = Math.max(0, Math.min(255, Math.round(tint * 255)));

      const rb = Math.max(105, Math.min(242, Math.round(rough * 255)));
      roughData[o] = rb;
      roughData[o + 1] = rb;
      roughData[o + 2] = rb;
      roughData[o + 3] = 255;

      height[y * W + x] = hVal;
    }
  }

  const map = new THREE.DataTexture(mapData, W, H, THREE.RGBAFormat);
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.flipY = false;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const roughnessMap = new THREE.DataTexture(roughData, W, H, THREE.RGBAFormat);
  roughnessMap.wrapS = THREE.ClampToEdgeWrapping;
  roughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  roughnessMap.magFilter = THREE.LinearFilter;
  roughnessMap.minFilter = THREE.LinearMipmapLinearFilter;
  roughnessMap.generateMipmaps = true;
  roughnessMap.flipY = false;
  roughnessMap.anisotropy = 4;
  roughnessMap.needsUpdate = true;

  const normalMap = new THREE.CanvasTexture(sobelNormalCanvas(height, W, H, 0.85));
  normalMap.wrapS = THREE.ClampToEdgeWrapping;
  normalMap.wrapT = THREE.ClampToEdgeWrapping;
  normalMap.anisotropy = 4;

  // Clean 128x128 diagonal denim/twill normal map dedicated to pantsMat (zero shirt seams/zippers!)
  const PW = 128, PH = 128;
  const pHeight = new Float32Array(PW * PH);
  for (let y = 0; y < PH; y++) {
    for (let x = 0; x < PW; x++) {
      const twill = ((x + y * 2) & 3) === 0 ? 0.045 : -0.015;
      pHeight[y * PW + x] = 0.5 + twill + crowdHash2(x + 17, y + 31) * 0.018;
    }
  }
  const pantsNormalMap = new THREE.CanvasTexture(sobelNormalCanvas(pHeight, PW, PH, 0.72));
  pantsNormalMap.wrapS = THREE.RepeatWrapping;
  pantsNormalMap.wrapT = THREE.RepeatWrapping;
  pantsNormalMap.anisotropy = 4;

  return { map, roughnessMap, normalMap, pantsNormalMap };
}

/**
 * Procedural 512x512 realistic AAA sim Facial & Skin Texture (SRGBColorSpace).
 * Front face (-Z) is centered cleanly at u = 0.25, v in [0.25..0.85].
 * Region u in [0.68..0.88], v in [0.08..0.22] is guaranteed 100% clean unmarked matte skin for arms/hands/ears/nose.
 */
function createCrowdFaceTexture() {
  const W = 512, H = 512;
  const data = new Uint8Array(W * H * 4);
  const frontU = 0.25;

  for (let y = 0; y < H; y++) {
    const v = 1.0 - y / (H - 1); // 0 = neck base, 1 = crown
    const flipRow = (H - 1 - y) * W;
    for (let x = 0; x < W; x++) {
      const u = x / (W - 1);
      const du = u - frontU;
      const absDu = Math.abs(du);
      const pore = crowdHash2(x + 71, y + 19) * 0.011;

      // Base neutral matte skin (multiplied by diverse skinPal instanceColor!)
      let r = 0.975 + pore;
      let g = 0.962 + pore;
      let b = 0.948 + pore;

      // Only paint facial anatomy on front hemisphere (v >= 0.22 && absDu < 0.24)
      // so neutral patch u in [0.68..0.88], v in [0.08..0.22] stays 100% pure matte skin!
      if (v >= 0.22 && absDu < 0.24) {
        // Soft under-chin / jawline ambient shadow
        const chinD = Math.hypot(du / 0.135, (v - 0.255) / 0.048);
        if (chinD < 1.0) {
          const w = (1.0 - chinD) * (1.0 - chinD) * 0.15;
          r *= 1.0 - w; g *= 1.0 - w * 1.04; b *= 1.0 - w * 1.06;
        }

        // Subtle living cheek warmth (zygomatic blush)
        for (const s of [-1, 1]) {
          const chkD = Math.hypot((du - s * 0.072) / 0.044, (v - 0.505) / 0.056);
          if (chkD < 1.0) {
            const w = (1.0 - chkD * chkD) * 0.55;
            r += 0.020 * w;
            g -= 0.010 * w;
            b -= 0.016 * w;
          }
        }

        // Recessed eye-socket ambient shading + mipmap-safe realistic eyes + arched eyebrows
        for (const s of [-1, 1]) {
          const ecU = s * 0.046;
          const dx = du - ecU;

          // Soft orbital socket shading (boosted for mipmap-safe close-up readability)
          const sockD = Math.hypot(dx / 0.035, (v - 0.614) / 0.032);
          if (sockD < 1.0) {
            const w = (1.0 - sockD) * (1.0 - sockD) * 0.24;
            r *= 1.0 - w; g *= 1.0 - w * 1.06; b *= 1.0 - w * 1.08;
          }

          // Natural arched shaded eyebrows (v ~ 0.67, crisp at 10 m)
          const browSpan = (du * s - 0.015) / 0.068; // 0 = inner, 1 = outer temple
          if (browSpan >= 0.0 && browSpan <= 1.0) {
            const archV = 0.668 + Math.sin(browSpan * Math.PI * 0.92) * 0.014 - browSpan * 0.004;
            const browHalfH = 0.0125 * (1.0 - browSpan * 0.42) * Math.min(1.0, browSpan * 5.0);
            const bd = Math.abs(v - archV) / Math.max(0.001, browHalfH);
            if (bd < 1.0) {
              const bw = (1.0 - bd * bd) * 0.76;
              r = r * (1.0 - bw) + (r * 0.30) * bw;
              g = g * (1.0 - bw) + (g * 0.25) * bw;
              b = b * (1.0 - bw) + (b * 0.23) * bw;
            }
          }

          // Almond eye aperture (soft muted sclera + natural dark iris/pupil + defined upper lash line)
          const eyeHalfW = 0.021;
          if (Math.abs(dx) < eyeHalfW + 0.005) {
            const nx = Math.max(-1, Math.min(1, dx / eyeHalfW));
            const lidCurve = Math.cos(nx * Math.PI * 0.5);
            const vTop = 0.609 + 0.012 * lidCurve;
            const vBot = 0.609 - 0.012 * lidCurve;

            if (Math.abs(dx) < eyeHalfW && v >= vBot && v <= vTop) {
              // Soft muted realistic sclera with subtle upper-lid cast shadow
              const lidShadow = 0.80 + 0.20 * Math.min(1.0, (vTop - v) / 0.0075);
              const cornerShade = 0.86 + 0.14 * lidCurve;
              r = 0.94 * lidShadow * cornerShade;
              g = 0.925 * lidShadow * cornerShade;
              b = 0.91 * lidShadow * cornerShade;

              // Natural dark iris & pupil (mipmap-safe radius 0.0105)
              const irisD = Math.hypot(dx / 0.0105, (v - 0.6085) / 0.0105);
              if (irisD < 1.0) {
                const iw = Math.min(1.0, (1.0 - irisD) * 4.5);
                const pupil = irisD < 0.48 ? 0.50 : 1.0;
                r = r * (1.0 - iw) + 0.14 * pupil * iw;
                g = g * (1.0 - iw) + 0.11 * pupil * iw;
                b = b * (1.0 - iw) + 0.10 * pupil * iw;
                // Subtle realistic catchlight specular pin
                const catchD = Math.hypot((dx + 0.0028) / 0.0028, (v - 0.6120) / 0.0030);
                if (catchD < 1.0) {
                  const cw = (1.0 - catchD) * 0.65;
                  r = r * (1.0 - cw) + 0.84 * cw;
                  g = g * (1.0 - cw) + 0.84 * cw;
                  b = b * (1.0 - cw) + 0.86 * cw;
                }
              }
            }

            // Defined upper eyelid lash line (mipmap-safe width 0.0052)
            const lashD = Math.abs(v - (vTop + 0.0008)) / 0.0052;
            if (lashD < 1.0) {
              const lw = (1.0 - lashD * lashD) * (0.58 + 0.36 * lidCurve);
              r = r * (1.0 - lw) + (r * 0.18) * lw;
              g = g * (1.0 - lw) + (g * 0.15) * lw;
              b = b * (1.0 - lw) + (b * 0.14) * lw;
            }
            // Subtle upper eyelid crease & soft lower lid shadow
            const creaseD = Math.abs(v - (vTop + 0.0105)) / 0.0040;
            if (creaseD < 1.0) {
              const cw = (1.0 - creaseD) * 0.18 * lidCurve;
              r *= 1.0 - cw; g *= 1.0 - cw * 1.05; b *= 1.0 - cw * 1.08;
            }
            const lowD = Math.abs(v - (vBot - 0.0028)) / 0.0042;
            if (lowD < 1.0) {
              const lw = (1.0 - lowD) * 0.18 * lidCurve;
              r *= 1.0 - lw; g *= 1.0 - lw * 1.04; b *= 1.0 - lw * 1.06;
            }
          }
        }

        // Subtle nose-bridge highlight, side contour, nostril base shadow & philtrum (v ~ 0.42..0.61)
        if (v >= 0.48 && v <= 0.61 && absDu < 0.030) {
          const bridgeW = Math.max(0, 1.0 - absDu / 0.010) * Math.sin(((v - 0.48) / 0.13) * Math.PI);
          r += 0.030 * bridgeW; g += 0.028 * bridgeW; b += 0.025 * bridgeW;
          const sideW = Math.exp(-Math.pow((absDu - 0.016) / 0.007, 2)) * Math.sin(((v - 0.48) / 0.13) * Math.PI) * 0.115;
          r *= 1.0 - sideW; g *= 1.0 - sideW * 1.05; b *= 1.0 - sideW * 1.08;
        }
        const noseBaseD = Math.hypot(du / 0.024, (v - 0.492) / 0.0145);
        if (noseBaseD < 1.0) {
          const w = (1.0 - noseBaseD * noseBaseD) * 0.22;
          r *= 1.0 - w; g *= 1.0 - w * 1.08; b *= 1.0 - w * 1.12;
        }
        for (const s of [-1, 1]) {
          const nosD = Math.hypot((du - s * 0.0105) / 0.0062, (v - 0.496) / 0.0055);
          if (nosD < 1.0) {
            const w = (1.0 - nosD * nosD) * 0.50;
            r *= 1.0 - w; g *= 1.0 - w * 1.08; b *= 1.0 - w * 1.10;
          }
        }
        // Subtle philtrum recess & twin ridges connecting nasal septum to Cupid's bow
        if (v >= 0.412 && v <= 0.482 && absDu < 0.016) {
          const phEnv = Math.sin(((v - 0.412) / 0.070) * Math.PI);
          const phRecess = Math.max(0, 1.0 - absDu / 0.0065) * phEnv * 0.11;
          r *= 1.0 - phRecess; g *= 1.0 - phRecess * 1.05; b *= 1.0 - phRecess * 1.08;
          const phRidge = Math.exp(-Math.pow((absDu - 0.0085) / 0.0038, 2)) * phEnv * 0.018;
          r += phRidge; g += phRidge * 0.95; b += phRidge * 0.90;
        }

        // Natural muted lip/mouth tone with mipmap-safe upper-lip shadow & parting line (v ~ 0.39)
        const lipHalfW = 0.038;
        if (absDu < lipHalfW) {
          const nx = absDu / lipHalfW;
          const taper = Math.cos(nx * Math.PI * 0.5);
          const cupidsBow = 0.0024 * Math.cos(nx * Math.PI * 2.0) * taper;
          const vMid = 0.394 - 0.0022 * nx * nx;
          const vUpperTop = vMid + 0.0135 * taper + cupidsBow;
          const vLowerBot = vMid - 0.0155 * taper;
          if (v >= vLowerBot && v <= vUpperTop) {
            const isUpper = v > vMid;
            const edgeSoft = isUpper
              ? Math.min(1.0, (vUpperTop - v) / 0.0050)
              : Math.min(1.0, (v - vLowerBot) / 0.0055);
            const lw = edgeSoft * (0.56 + 0.32 * taper);
            const lr = isUpper ? 0.64 : 0.78;
            const lg = isUpper ? 0.46 : 0.60;
            const lb = isUpper ? 0.44 : 0.57;
            r = r * (1.0 - lw) + (r * lr) * lw;
            g = g * (1.0 - lw) + (g * lg) * lw;
            b = b * (1.0 - lw) + (b * lb) * lw;
          }
          // Defined mouth parting line (width 0.0052, pw = 0.64)
          const partD = Math.abs(v - vMid) / 0.0052;
          if (partD < 1.0) {
            const pw = (1.0 - partD * partD) * 0.64 * (0.45 + 0.55 * taper);
            r = r * (1.0 - pw) + (r * 0.34) * pw;
            g = g * (1.0 - pw) + (g * 0.26) * pw;
            b = b * (1.0 - pw) + (b * 0.25) * pw;
          }
          // Subtle under-lip mentolabial shadow
          const subLipD = Math.hypot(du / 0.026, (v - 0.365) / 0.011);
          if (subLipD < 1.0) {
            const w = (1.0 - subLipD * subLipD) * 0.18;
            r *= 1.0 - w; g *= 1.0 - w * 1.05; b *= 1.0 - w * 1.06;
          }
        }
      }

      const o = (flipRow + x) * 4;
      data[o] = Math.max(0, Math.min(255, Math.round(r * 255)));
      data[o + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
      data[o + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
      data[o + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.flipY = false;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;
  return map;
}

/**
 * Procedural 256x256 Anisotropic Hair-Strand Albedo + Normal DataTexture Pair.
 * Albedo modulates cleanly around 0.85..1.00 (with subtle crown sheen) so per-instance hairPal tint multiplies richly.
 * Fine vertical strand normal map gives crisp organic hair flow with zero UV seam.
 */
function createCrowdHairTextures() {
  const W = 256, H = 256;
  const albedoData = new Uint8Array(W * H * 4);
  const normalData = new Uint8Array(W * H * 4);
  const height = new Float32Array(W * H);

  for (let y = 0; y < H; y++) {
    const v = y / (H - 1); // 0 = hairline/nape, 1 = crown (flipY = false)
    const rowOff = y * W;
    // Subtle anisotropic crown sheen band across upper-mid hair curvature
    const crownSheen = Math.exp(-Math.pow((v - 0.68) / 0.16, 2)) * 0.055;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const wave = Math.sin(v * Math.PI * 2.0 + Math.sin(u * Math.PI * 6.0) * 0.8) * 0.012;
      const uW = u + wave;
      const colIdx = ((Math.floor(uW * W) % W) + W) % W;

      // Strictly periodic harmonics around u in [0..1] for 100% seamless wrap around head
      const clump = Math.sin(uW * Math.PI * 2.0 * 14.0 + Math.cos(v * Math.PI * 2.0) * 0.5);
      const lock = Math.sin(uW * Math.PI * 2.0 * 34.0 + 1.3);
      const fine = Math.sin(uW * Math.PI * 2.0 * 88.0 + Math.sin(uW * Math.PI * 2.0 * 18.0) * 1.6);
      const fiber = crowdHash2(colIdx, 41) * 0.62 + crowdHash2(colIdx, (y >> 3) + 11) * 0.38;

      const hVal = 0.5 + clump * 0.14 + lock * 0.10 + fine * 0.075 + fiber * 0.065;
      height[rowOff + x] = hVal;

      // Strand brightness variation around 0.85..1.00 + subtle crown sheen for crisp tinted hair
      const lum = Math.max(0.84, Math.min(1.0, 0.925 + clump * 0.036 + lock * 0.026 + fine * 0.020 + fiber * 0.022 + crownSheen));
      const bVal = Math.round(lum * 255);
      const o = (rowOff + x) * 4;
      albedoData[o] = bVal;
      albedoData[o + 1] = bVal;
      albedoData[o + 2] = bVal;
      albedoData[o + 3] = 255;
    }
  }

  // Tangent-space Sobel normal map directly in linear DataTexture (flipY = false: +y is +v)
  const mx = W - 1, my = H - 1;
  const strength = 1.65;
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
      const nx = -gx, ny = -gy;
      const inv = 1 / Math.hypot(nx, ny, 1);
      const o = (y0 + x) * 4;
      normalData[o] = Math.max(0, Math.min(255, Math.round((nx * inv * 0.5 + 0.5) * 255)));
      normalData[o + 1] = Math.max(0, Math.min(255, Math.round((ny * inv * 0.5 + 0.5) * 255)));
      normalData[o + 2] = Math.max(0, Math.min(255, Math.round((inv * 0.5 + 0.5) * 255)));
      normalData[o + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(albedoData, W, H, THREE.RGBAFormat);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.flipY = false;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const normalMap = new THREE.DataTexture(normalData, W, H, THREE.RGBAFormat);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.magFilter = THREE.LinearFilter;
  normalMap.minFilter = THREE.LinearMipmapLinearFilter;
  normalMap.generateMipmaps = true;
  normalMap.flipY = false;
  normalMap.anisotropy = 4;
  normalMap.needsUpdate = true;

  return { map, normalMap };
}

/**
 * Procedural 512x512 2x2 Motorsport Team Flag Texture Atlas (SRGBColorSpace).
 * Q0 (0,0): Crisp B&W FIA Checkered Flag
 * Q1 (1,0): Team Color Field + Crisp White Horizontal Band + Dark "APEX 27" Graphic (L->R trackside readable!)
 * Q2 (0,1): Sleek 2-Stripe Motorsport Diagonal Racing Pennant (Team Color + Twin White/Dark Speed Stripes)
 * Q3 (1,1): Team Field + Pinstriped Diagonal Racing Slash + Crisp White/Black Checkered Trailing Fly Edge
 * RGB holds sRGB albedo; Alpha holds team-color tint weight (1=team color, 0=pure graphic).
 */
function createCrowdFlagTexture() {
  const W = 512, H = 512, QW = 256, QH = 256;
  const data = new Uint8Array(W * H * 4);

  // Geometric italic vector strokes for centered, crisp "APEX 27" motorsport lettering in Q1
  const apex27Glyphs = [
    { u0: 0.125, w: 0.098, segs: [[0, 0, 0.5, 1], [0.5, 1, 1, 0], [0.22, 0.36, 0.78, 0.36]] }, // A
    { u0: 0.248, w: 0.092, segs: [[0, 0, 0, 1], [0, 1, 0.76, 1], [0.76, 1, 0.96, 0.78], [0.96, 0.78, 0.76, 0.52], [0.76, 0.52, 0, 0.52]] }, // P
    { u0: 0.365, w: 0.090, segs: [[0, 0, 0, 1], [0, 1, 0.94, 1], [0, 0.52, 0.78, 0.52], [0, 0, 0.94, 0]] }, // E
    { u0: 0.478, w: 0.098, segs: [[0, 0, 1, 1], [0, 1, 1, 0]] }, // X
    { u0: 0.640, w: 0.094, segs: [[0.06, 0.80, 0.32, 1], [0.32, 1, 0.78, 1], [0.78, 1, 0.96, 0.76], [0.96, 0.76, 0.02, 0], [0.02, 0, 0.98, 0]] }, // 2
    { u0: 0.760, w: 0.094, segs: [[0, 1, 0.98, 1], [0.98, 1, 0.34, 0]] }, // 7
  ];

  for (let y = 0; y < H; y++) {
    const qRow = y < QH ? 0 : 1; // 0 = bottom UV row (v in [0..0.5]), 1 = top UV row (v in [0.5..1])
    const vf = (y - qRow * QH) / (QH - 1);
    const rowOff = y * W;
    for (let x = 0; x < W; x++) {
      const qCol = x < QW ? 0 : 1;
      const uf = (x - qCol * QW) / (QW - 1);
      const q = qRow * 2 + qCol;

      // Subtle ripstop nylon weave grid
      const ripstop = ((x & 7) === 0 || (y & 7) === 0) ? -0.024 : 0.0;
      const micro = (((x + y) & 1) === 0 ? 0.010 : -0.010) + ripstop;

      let r = 0.95, g = 0.95, b = 0.95, tint = 1.0;

      if (q === 0) {
        // Q0: Crisp Black & White FIA Checkered Flag (8x5 checks, pure B&W)
        const cx = Math.min(7, Math.floor(uf * 8));
        const cy = Math.min(4, Math.floor(vf * 5));
        const isWhite = ((cx + cy) & 1) === 0;
        const base = isWhite ? 0.94 : 0.095;
        r = base + micro; g = base + micro; b = (isWhite ? 0.95 : 0.11) + micro;
        tint = 0.0;
      } else if (q === 1) {
        // Q1: Team Color Field + Crisp White Horizontal Band + Dark "APEX 27" Graphic (mirrored u so trackside reads L->R)
        if (vf >= 0.27 && vf <= 0.73) {
          r = 0.93 + micro; g = 0.94 + micro; b = 0.96 + micro;
          tint = 0.0;
          // Evaluate crisp forward-italic "APEX 27" lettering inside [0.36..0.64] using mUf = 1 - uf
          const mUf = 1.0 - uf;
          if (vf >= 0.33 && vf <= 0.67 && mUf >= 0.08 && mUf <= 0.90) {
            const ly = (vf - 0.36) / 0.28;
            let minD = 9.0;
            for (let gi = 0; gi < apex27Glyphs.length; gi++) {
              const gl = apex27Glyphs[gi];
              const lx = (mUf - gl.u0) / gl.w - (ly - 0.5) * 0.16;
              if (lx < -0.35 || lx > 1.35) continue;
              const segs = gl.segs;
              for (let si = 0; si < segs.length; si++) {
                const s = segs[si];
                const d = crowdSdSeg(lx, ly, s[0], s[1], s[2], s[3]);
                if (d < minD) minD = d;
              }
            }
            const ink = Math.max(0, Math.min(1, (0.125 - minD) / 0.045));
            if (ink > 0) {
              r = r * (1.0 - ink) + 0.09 * ink;
              g = g * (1.0 - ink) + 0.11 * ink;
              b = b * (1.0 - ink) + 0.15 * ink;
            }
          }
        } else if ((vf >= 0.235 && vf < 0.27) || (vf > 0.73 && vf <= 0.765)) {
          // Crisp dark racing pinstripes framing the white band
          r = 0.11 + micro; g = 0.13 + micro; b = 0.17 + micro;
          tint = 0.0;
        } else {
          r = 0.95 + micro; g = 0.95 + micro; b = 0.95 + micro;
          tint = 1.0;
        }
      } else if (q === 2) {
        // Q2: Sleek 2-Stripe Motorsport Diagonal Racing Pennant (team field + twin white/dark speed stripes)
        if (uf < 0.045) {
          // Crisp white hoist sleeve trim along flagpole
          r = 0.93 + micro; g = 0.94 + micro; b = 0.96 + micro;
          tint = 0.0;
        } else {
          const diag = (vf - 0.50) - (uf - 0.50) * 0.62;
          if (diag >= 0.025 && diag <= 0.135) {
            // Bold upper crisp white racing speed stripe
            r = 0.94 + micro; g = 0.95 + micro; b = 0.97 + micro;
            tint = 0.0;
          } else if (diag >= -0.105 && diag <= -0.020) {
            // Paired dark motorsport carbon speed stripe
            r = 0.11 + micro; g = 0.13 + micro; b = 0.17 + micro;
            tint = 0.0;
          } else if (diag >= -0.125 && diag < -0.105) {
            // Crisp lower white accent pinstripe
            r = 0.93 + micro; g = 0.94 + micro; b = 0.96 + micro;
            tint = 0.0;
          } else {
            r = 0.95 + micro; g = 0.95 + micro; b = 0.95 + micro;
            tint = 1.0;
          }
        }
      } else {
        // Q3: Team Field + White-Pinstriped Diagonal Racing Slash + Crisp White/Black Checkered Trailing Fly Edge
        if (uf >= 0.65) {
          const cx = Math.min(2, Math.floor(((uf - 0.65) / 0.35) * 3));
          const cy = Math.min(4, Math.floor(vf * 5));
          const isWhite = ((cx + cy) & 1) === 0;
          const base = isWhite ? 0.94 : 0.095;
          r = base + micro; g = base + micro; b = (isWhite ? 0.95 : 0.11) + micro;
          tint = 0.0;
        } else if (uf < 0.055 || Math.abs(uf - 0.635) < 0.015) {
          r = 0.93 + micro; g = 0.94 + micro; b = 0.96 + micro;
          tint = 0.0;
        } else {
          const slashD = Math.abs((vf - 0.5) - (uf - 0.34) * 0.85);
          if (slashD <= 0.036) {
            r = 0.12 + micro; g = 0.14 + micro; b = 0.18 + micro;
            tint = 0.0;
          } else if (slashD < 0.056) {
            // Crisp white racing pinstripes framing both sides of the diagonal slash
            r = 0.93 + micro; g = 0.94 + micro; b = 0.96 + micro;
            tint = 0.0;
          } else {
            r = 0.95 + micro; g = 0.95 + micro; b = 0.95 + micro;
            tint = 1.0;
          }
        }
      }

      const o = (rowOff + x) * 4;
      data[o] = Math.max(0, Math.min(255, Math.round(r * 255)));
      data[o + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
      data[o + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
      data[o + 3] = Math.max(0, Math.min(255, Math.round(tint * 255)));
    }
  }

  const map = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.flipY = false;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;
  return map;
}

/** Merge crowd sub-geometries preserving position, normal, uv, color, aAnim (vec4), and aPivot (vec3). */
function mergeCrowdGeos(parts) {
  const expanded = parts.map((p) => {
    const src = p.geo;
    const g = src.index ? src.toNonIndexed() : src;
    if (!g.attributes.normal) g.computeVertexNormals();
    return { g, src, anim: p.anim || null, pivot: p.pivot || null, color: p.color || null };
  });
  let totalVerts = 0;
  for (const item of expanded) totalVerts += item.g.attributes.position.count;

  const pos = new Float32Array(totalVerts * 3);
  const nrm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const col = new Float32Array(totalVerts * 3);
  const anim = new Float32Array(totalVerts * 4);
  const pivot = new Float32Array(totalVerts * 3);

  let off = 0;
  for (const item of expanded) {
    const { g } = item;
    const count = g.attributes.position.count;
    pos.set(g.attributes.position.array, off * 3);
    nrm.set(g.attributes.normal.array, off * 3);

    if (g.attributes.uv) {
      uv.set(g.attributes.uv.array, off * 2);
    } else {
      for (let i = 0; i < count; i++) {
        uv[(off + i) * 2] = 0.5;
        uv[(off + i) * 2 + 1] = 0.5;
      }
    }

    if (g.attributes.color) {
      col.set(g.attributes.color.array, off * 3);
    } else {
      const c = item.color || [1, 1, 1];
      for (let i = 0; i < count; i++) {
        col[(off + i) * 3] = c[0];
        col[(off + i) * 3 + 1] = c[1];
        col[(off + i) * 3 + 2] = c[2];
      }
    }

    if (g.attributes.aAnim) {
      anim.set(g.attributes.aAnim.array, off * 4);
    } else {
      const a = item.anim || [0, 0, 0, 0];
      for (let i = 0; i < count; i++) {
        anim[(off + i) * 4] = a[0];
        anim[(off + i) * 4 + 1] = a[1];
        anim[(off + i) * 4 + 2] = a[2];
        anim[(off + i) * 4 + 3] = a[3];
      }
    }

    if (g.attributes.aPivot) {
      pivot.set(g.attributes.aPivot.array, off * 3);
    } else {
      const pv = item.pivot || [0, 0, 0];
      for (let i = 0; i < count; i++) {
        pivot[(off + i) * 3] = pv[0];
        pivot[(off + i) * 3 + 1] = pv[1];
        pivot[(off + i) * 3 + 2] = pv[2];
      }
    }

    off += count;
    if (g !== item.src) g.dispose();
    item.src.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  out.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  out.setAttribute("color", new THREE.BufferAttribute(col, 3));
  out.setAttribute("aAnim", new THREE.BufferAttribute(anim, 4));
  out.setAttribute("aPivot", new THREE.BufferAttribute(pivot, 3));
  out.computeBoundingSphere();
  return out;
}

/** Smooth anatomically lofted ring surface with stitched seam normals, UVs, vertex AO, and joint attributes. */
function buildCrowdLoftGeo(rings, segs = 12, capBot = true, capTop = true, colorFn = null, animFn = null, pivot = [0, 0, 0]) {
  const rCount = rings.length;
  const cols = segs + 1;
  const sideVerts = rCount * cols;
  const extraVerts = (capBot ? 1 : 0) + (capTop ? 1 : 0);
  const total = sideVerts + extraVerts;

  const pos = new Float32Array(total * 3);
  const uv = new Float32Array(total * 2);
  const col = new Float32Array(total * 3);
  const anim = new Float32Array(total * 4);
  const piv = new Float32Array(total * 3);

  for (let r = 0; r < rCount; r++) {
    const rg = rings[r];
    const cx = rg.cx ?? 0;
    const cz = rg.cz ?? 0;
    const vCoord = rg.v ?? (r / Math.max(1, rCount - 1));
    const frontBulge = rg.front ?? 0;
    const backBulge = rg.back ?? 0;
    for (let s = 0; s <= segs; s++) {
      const idx = r * cols + s;
      const u = s / segs;
      const th = u * Math.PI * 2;
      const cosT = Math.cos(th);
      const sinT = Math.sin(th); // sinT > 0 is -Z (front toward track), sinT < 0 is +Z (back)
      const zScale = rg.rz + (sinT > 0 ? frontBulge * sinT : backBulge * (-sinT));
      const x = cx + rg.rx * cosT;
      const z = cz - zScale * sinT;
      const y = rg.y + (rg.yFront ? rg.yFront * sinT : 0);

      pos[idx * 3] = x;
      pos[idx * 3 + 1] = y;
      pos[idx * 3 + 2] = z;
      uv[idx * 2] = u;
      uv[idx * 2 + 1] = vCoord;

      const c = colorFn ? colorFn(r, vCoord, th, sinT, cosT, x, y, z) : (rg.color || [1, 1, 1]);
      col[idx * 3] = c[0];
      col[idx * 3 + 1] = c[1];
      col[idx * 3 + 2] = c[2];

      const a = animFn ? animFn(r, vCoord, th, x, y, z) : [0, 0, 0, 0];
      anim[idx * 4] = a[0];
      anim[idx * 4 + 1] = a[1];
      anim[idx * 4 + 2] = a[2];
      anim[idx * 4 + 3] = a[3];

      piv[idx * 3] = pivot[0];
      piv[idx * 3 + 1] = pivot[1];
      piv[idx * 3 + 2] = pivot[2];
    }
  }

  const indices = [];
  for (let r = 0; r < rCount - 1; r++) {
    for (let s = 0; s < segs; s++) {
      const a = r * cols + s;
      const b = a + 1;
      const c = (r + 1) * cols + s;
      const d = c + 1;
      indices.push(a, b, d, a, d, c);
    }
  }

  let capIdx = sideVerts;
  if (capBot) {
    const r0 = rings[0];
    const c = colorFn ? colorFn(0, r0.v ?? 0, 0, 0, 0, r0.cx ?? 0, r0.y, r0.cz ?? 0) : (r0.color || [0.85, 0.85, 0.85]);
    const a = animFn ? animFn(0, r0.v ?? 0, 0, r0.cx ?? 0, r0.y, r0.cz ?? 0) : [0, 0, 0, 0];
    pos[capIdx * 3] = r0.cx ?? 0; pos[capIdx * 3 + 1] = r0.y; pos[capIdx * 3 + 2] = r0.cz ?? 0;
    uv[capIdx * 2] = 0.5; uv[capIdx * 2 + 1] = r0.v ?? 0;
    col[capIdx * 3] = c[0]; col[capIdx * 3 + 1] = c[1]; col[capIdx * 3 + 2] = c[2];
    anim[capIdx * 4] = a[0]; anim[capIdx * 4 + 1] = a[1]; anim[capIdx * 4 + 2] = a[2]; anim[capIdx * 4 + 3] = a[3];
    piv[capIdx * 3] = pivot[0]; piv[capIdx * 3 + 1] = pivot[1]; piv[capIdx * 3 + 2] = pivot[2];
    for (let s = 0; s < segs; s++) indices.push(capIdx, s + 1, s);
    capIdx++;
  }
  if (capTop) {
    const rL = rings[rCount - 1];
    const base = (rCount - 1) * cols;
    const c = colorFn ? colorFn(rCount - 1, rL.v ?? 1, 0, 0, 0, rL.cx ?? 0, rL.y, rL.cz ?? 0) : (rL.color || [1, 1, 1]);
    const a = animFn ? animFn(rCount - 1, rL.v ?? 1, 0, rL.cx ?? 0, rL.y, rL.cz ?? 0) : [0, 0, 0, 0];
    pos[capIdx * 3] = rL.cx ?? 0; pos[capIdx * 3 + 1] = rL.y; pos[capIdx * 3 + 2] = rL.cz ?? 0;
    uv[capIdx * 2] = 0.5; uv[capIdx * 2 + 1] = rL.v ?? 1;
    col[capIdx * 3] = c[0]; col[capIdx * 3 + 1] = c[1]; col[capIdx * 3 + 2] = c[2];
    anim[capIdx * 4] = a[0]; anim[capIdx * 4 + 1] = a[1]; anim[capIdx * 4 + 2] = a[2]; anim[capIdx * 4 + 3] = a[3];
    piv[capIdx * 3] = pivot[0]; piv[capIdx * 3 + 1] = pivot[1]; piv[capIdx * 3 + 2] = pivot[2];
    for (let s = 0; s < segs; s++) indices.push(capIdx, base + s, base + s + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("aAnim", new THREE.BufferAttribute(anim, 4));
  geo.setAttribute("aPivot", new THREE.BufferAttribute(piv, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  // Stitch seam normals at s=0 and s=segs for 100% smooth cylindrical shading
  const nArr = geo.attributes.normal.array;
  for (let r = 0; r < rCount; r++) {
    const i0 = (r * cols) * 3;
    const i1 = (r * cols + segs) * 3;
    let nx = nArr[i0] + nArr[i1];
    let ny = nArr[i0 + 1] + nArr[i1 + 1];
    let nz = nArr[i0 + 2] + nArr[i1 + 2];
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    nArr[i0] = nArr[i1] = nx;
    nArr[i0 + 1] = nArr[i1 + 1] = ny;
    nArr[i0 + 2] = nArr[i1 + 2] = nz;
  }
  return geo;
}

/** Smooth Bishop-frame swept articulated limb with rounded hemispherical caps (zero open-ended pipes). */
function buildCrowdLimbGeo(pts, radii, segs = 8, capStart = true, capEnd = true, colorFn = null, animFn = null, pivot = [0, 0, 0]) {
  const rawPts = pts.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
  const stations = [];
  const stRadii = [];
  const stFracs = [];

  if (capStart && rawPts.length >= 2) {
    const dir0 = rawPts[1].clone().sub(rawPts[0]).normalize();
    const r0 = radii[0];
    stations.push(rawPts[0].clone().addScaledVector(dir0, -r0 * 0.45));
    stRadii.push(r0 * 0.52);
    stFracs.push(0);
  }
  for (let i = 0; i < rawPts.length; i++) {
    stations.push(rawPts[i]);
    stRadii.push(radii[i]);
    stFracs.push(i / Math.max(1, rawPts.length - 1));
  }
  if (capEnd && rawPts.length >= 2) {
    const nL = rawPts.length - 1;
    const dirL = rawPts[nL].clone().sub(rawPts[nL - 1]).normalize();
    const rL = radii[nL];
    stations.push(rawPts[nL].clone().addScaledVector(dirL, rL * 0.45));
    stRadii.push(rL * 0.52);
    stFracs.push(1);
  }

  const m = stations.length;
  const cols = segs + 1;
  const tangents = [];
  for (let i = 0; i < m; i++) {
    const t = new THREE.Vector3();
    if (i === 0) t.subVectors(stations[1], stations[0]);
    else if (i === m - 1) t.subVectors(stations[m - 1], stations[m - 2]);
    else t.subVectors(stations[i + 1], stations[i - 1]);
    if (t.lengthSq() < 1e-10) t.set(0, 1, 0);
    tangents.push(t.normalize());
  }

  // Parallel-transport (Bishop) orthonormal cross-section frames (N x B = T)
  const normals = [];
  const binormals = [];
  const ref = Math.abs(tangents[0].y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const n0 = new THREE.Vector3().crossVectors(ref, tangents[0]).normalize();
  const b0 = new THREE.Vector3().crossVectors(tangents[0], n0).normalize();
  normals.push(n0);
  binormals.push(b0);
  const qRot = new THREE.Quaternion();
  for (let i = 1; i < m; i++) {
    qRot.setFromUnitVectors(tangents[i - 1], tangents[i]);
    const ni = normals[i - 1].clone().applyQuaternion(qRot);
    ni.addScaledVector(tangents[i], -ni.dot(tangents[i])).normalize();
    const bi = new THREE.Vector3().crossVectors(tangents[i], ni).normalize();
    normals.push(ni);
    binormals.push(bi);
  }

  const sideVerts = m * cols;
  const total = sideVerts + (capStart ? 1 : 0) + (capEnd ? 1 : 0);
  const pos = new Float32Array(total * 3);
  const uv = new Float32Array(total * 2);
  const col = new Float32Array(total * 3);
  const anim = new Float32Array(total * 4);
  const piv = new Float32Array(total * 3);

  for (let i = 0; i < m; i++) {
    const cP = stations[i];
    const rad = stRadii[i];
    const frac = stFracs[i];
    const N = normals[i];
    const B = binormals[i];
    for (let s = 0; s <= segs; s++) {
      const idx = i * cols + s;
      const u = s / segs;
      const th = u * Math.PI * 2;
      const cosT = Math.cos(th), sinT = Math.sin(th);
      const vx = cP.x + rad * (cosT * N.x + sinT * B.x);
      const vy = cP.y + rad * (cosT * N.y + sinT * B.y);
      const vz = cP.z + rad * (cosT * N.z + sinT * B.z);
      pos[idx * 3] = vx; pos[idx * 3 + 1] = vy; pos[idx * 3 + 2] = vz;
      uv[idx * 2] = u; uv[idx * 2 + 1] = 0.25 + frac * 0.55;

      const c = colorFn ? colorFn(frac, th, vx, vy, vz) : [0.96, 0.96, 0.96];
      col[idx * 3] = c[0]; col[idx * 3 + 1] = c[1]; col[idx * 3 + 2] = c[2];

      const a = animFn ? animFn(frac, vx, vy, vz) : [0, 0, 0, 0];
      anim[idx * 4] = a[0]; anim[idx * 4 + 1] = a[1]; anim[idx * 4 + 2] = a[2]; anim[idx * 4 + 3] = a[3];

      piv[idx * 3] = pivot[0]; piv[idx * 3 + 1] = pivot[1]; piv[idx * 3 + 2] = pivot[2];
    }
  }

  const indices = [];
  for (let i = 0; i < m - 1; i++) {
    for (let s = 0; s < segs; s++) {
      const a = i * cols + s;
      const b = a + 1;
      const c = (i + 1) * cols + s;
      const d = c + 1;
      indices.push(a, b, d, a, d, c);
    }
  }

  let capIdx = sideVerts;
  if (capStart) {
    const p0 = stations[0];
    const c = colorFn ? colorFn(0, 0, p0.x, p0.y, p0.z) : [0.92, 0.92, 0.92];
    const a = animFn ? animFn(0, p0.x, p0.y, p0.z) : [0, 0, 0, 0];
    pos[capIdx * 3] = p0.x; pos[capIdx * 3 + 1] = p0.y; pos[capIdx * 3 + 2] = p0.z;
    uv[capIdx * 2] = 0.5; uv[capIdx * 2 + 1] = 0.25;
    col[capIdx * 3] = c[0]; col[capIdx * 3 + 1] = c[1]; col[capIdx * 3 + 2] = c[2];
    anim[capIdx * 4] = a[0]; anim[capIdx * 4 + 1] = a[1]; anim[capIdx * 4 + 2] = a[2]; anim[capIdx * 4 + 3] = a[3];
    piv[capIdx * 3] = pivot[0]; piv[capIdx * 3 + 1] = pivot[1]; piv[capIdx * 3 + 2] = pivot[2];
    for (let s = 0; s < segs; s++) indices.push(capIdx, s + 1, s);
    capIdx++;
  }
  if (capEnd) {
    const pL = stations[m - 1];
    const base = (m - 1) * cols;
    const c = colorFn ? colorFn(1, 0, pL.x, pL.y, pL.z) : [0.92, 0.92, 0.92];
    const a = animFn ? animFn(1, pL.x, pL.y, pL.z) : [0, 0, 0, 0];
    pos[capIdx * 3] = pL.x; pos[capIdx * 3 + 1] = pL.y; pos[capIdx * 3 + 2] = pL.z;
    uv[capIdx * 2] = 0.5; uv[capIdx * 2 + 1] = 0.80;
    col[capIdx * 3] = c[0]; col[capIdx * 3 + 1] = c[1]; col[capIdx * 3 + 2] = c[2];
    anim[capIdx * 4] = a[0]; anim[capIdx * 4 + 1] = a[1]; anim[capIdx * 4 + 2] = a[2]; anim[capIdx * 4 + 3] = a[3];
    piv[capIdx * 3] = pivot[0]; piv[capIdx * 3 + 1] = pivot[1]; piv[capIdx * 3 + 2] = pivot[2];
    for (let s = 0; s < segs; s++) indices.push(capIdx, base + s, base + s + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("aAnim", new THREE.BufferAttribute(anim, 4));
  geo.setAttribute("aPivot", new THREE.BufferAttribute(piv, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const nArr = geo.attributes.normal.array;
  for (let i = 0; i < m; i++) {
    const i0 = (i * cols) * 3;
    const i1 = (i * cols + segs) * 3;
    let nx = nArr[i0] + nArr[i1];
    let ny = nArr[i0 + 1] + nArr[i1 + 1];
    let nz = nArr[i0 + 2] + nArr[i1 + 2];
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    nArr[i0] = nArr[i1] = nx;
    nArr[i0 + 1] = nArr[i1 + 1] = ny;
    nArr[i0 + 2] = nArr[i1 + 2] = nz;
  }
  return geo;
}

/** Sculpted sneaker resting flat on y = 0 concrete tier deck. */
function buildCrowdSneakerGeo(cx, cz, yaw = 0) {
  const geo = buildCrowdLoftGeo([
    { y: 0.000, rx: 0.052, rz: 0.125, cx: 0, cz: -0.020, color: [0.24, 0.25, 0.28] },
    { y: 0.028, rx: 0.055, rz: 0.128, cx: 0, cz: -0.020, color: [0.36, 0.37, 0.40] },
    { y: 0.088, rx: 0.044, rz: 0.062, cx: 0, cz: 0.028, color: [0.26, 0.28, 0.32] },
  ], 5, true, true, null, () => [0, 0, 0, -1]);
  if (yaw) geo.rotateY(yaw);
  geo.translate(cx, 0, cz);
  return geo;
}

/** Sculpted rounded human hand/fist oriented along forearm direction. */
function buildCrowdHandGeo(pos, dir, anim, pivot, isFist = false) {
  const len = isFist ? 0.068 : 0.088;
  const rx = isFist ? 0.036 : 0.032;
  const rz = isFist ? 0.034 : 0.019;
  const g = new THREE.SphereGeometry(1, 4, 3);
  g.scale(rx, len * 0.52, rz);
  const d = new THREE.Vector3(dir[0], dir[1], dir[2]).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
  g.applyQuaternion(q);
  g.translate(pos[0] + d.x * len * 0.32, pos[1] + d.y * len * 0.32, pos[2] + d.z * len * 0.32);
  // Lock UVs to clean unmarked neutral-skin patch so facial features never appear on hands
  remapGeoUvToPatch(g, 0.68, 0.88, 0.08, 0.22);
  return { geo: g, anim, pivot, color: [0.94, 0.90, 0.88] };
}

/** Contoured molded stadium bucket seat + reclined ergonomic backrest + dark structural mounting brackets. */
function buildCrowdSeatGeo() {
  const parts = [];
  // Structural dark steel mounting stanchions & cross-bar bolted cleanly to tier deck (y=0)
  for (const s of [-1, 1]) {
    const leg = new THREE.BoxGeometry(0.044, 0.39, 0.072);
    leg.translate(s * 0.19, 0.195, 0.09);
    parts.push({ geo: leg, color: [0.22, 0.24, 0.27] });

    const armGusset = new THREE.BoxGeometry(0.032, 0.19, 0.25);
    armGusset.rotateX(0.14);
    armGusset.translate(s * 0.235, 0.48, 0.02);
    parts.push({ geo: armGusset, color: [0.25, 0.27, 0.30] });
  }
  const rail = new THREE.BoxGeometry(0.42, 0.045, 0.055);
  rail.translate(0, 0.365, 0.08);
  parts.push({ geo: rail, color: [0.20, 0.22, 0.25] });

  // Contoured molded bucket seat pan with raised side bolsters & waterfall front edge
  const pan = new THREE.BoxGeometry(0.46, 0.058, 0.37, 2, 1, 1);
  const pPos = pan.attributes.position;
  const pCol = new Float32Array(pPos.count * 3);
  for (let i = 0; i < pPos.count; i++) {
    const x = pPos.getX(i), y = pPos.getY(i), z = pPos.getZ(i);
    const nx = Math.abs(x) / 0.23;
    const bolsterY = nx * nx * 0.030;
    const frontDrop = z < -0.11 ? (z + 0.11) * 0.28 : 0;
    pPos.setY(i, y + bolsterY + frontDrop);
    const shade = y < 0 ? 0.68 : (0.90 + 0.10 * nx);
    pCol[i * 3] = shade; pCol[i * 3 + 1] = shade; pCol[i * 3 + 2] = shade;
  }
  pan.setAttribute("color", new THREE.BufferAttribute(pCol, 3));
  pan.translate(0, 0.415, -0.025);
  pan.computeVertexNormals();
  parts.push({ geo: pan });

  // Contoured concave reclined ergonomic backrest
  const back = new THREE.BoxGeometry(0.45, 0.44, 0.052, 2, 1, 1);
  const bPos = back.attributes.position;
  const bCol = new Float32Array(bPos.count * 3);
  for (let i = 0; i < bPos.count; i++) {
    const x = bPos.getX(i), y = bPos.getY(i), z = bPos.getZ(i);
    const nx = Math.abs(x) / 0.225;
    const ny = (y + 0.22) / 0.44;
    // Slight concave wrap forward at side bolsters + tapered rounded upper shoulders
    const wrapZ = -nx * nx * 0.048;
    const topTaper = ny > 0.72 ? 1.0 - (ny - 0.72) * 0.38 : 1.0;
    bPos.setX(i, x * topTaper);
    bPos.setZ(i, z + wrapZ);
    const shade = (z > 0 ? 0.78 : 0.94) * (0.86 + 0.16 * ny);
    bCol[i * 3] = shade; bCol[i * 3 + 1] = shade; bCol[i * 3 + 2] = shade;
  }
  back.setAttribute("color", new THREE.BufferAttribute(bCol, 3));
  back.rotateX(0.18);
  back.translate(0, 0.64, 0.175);
  back.computeVertexNormals();
  parts.push({ geo: back });

  return mergeCrowdGeos(parts);
}

/** Sculpted seated and standing lower bodies (pelvis, contoured thighs/knees/calves, and sneakers on deck). */
function buildCrowdLowerBodyGeos() {
  const lowerAnim = () => [0, 0, 0, -1];

  // Seated lower body (thighs resting naturally on bucket seat pan, top pelvis tapered cleanly inside shirt hem + belt)
  const seatedParts = [];
  seatedParts.push({
    geo: buildCrowdLoftGeo([
      { y: 0.43, rx: 0.160, rz: 0.104, cz: 0.002, color: [0.76, 0.76, 0.78] },
      { y: 0.50, rx: 0.166, rz: 0.108, cz: 0.002, color: [0.92, 0.92, 0.94] },
      { y: 0.535, rx: 0.158, rz: 0.102, cz: 0.004, color: [0.24, 0.24, 0.26] }, // dark leather belt band
      { y: 0.56, rx: 0.152, rz: 0.098, cz: 0.004, color: [0.22, 0.22, 0.24] },  // tapered cleanly inside torso hem
    ], 6, true, true, null, lowerAnim),
  });
  for (const s of [-1, 1]) {
    seatedParts.push({
      geo: buildCrowdLimbGeo(
        [
          [s * 0.092, 0.492, -0.015],
          [s * 0.106, 0.488, -0.185],
          [s * 0.112, 0.460, -0.335],
          [s * 0.114, 0.275, -0.355],
          [s * 0.114, 0.088, -0.358],
        ],
        [0.084, 0.076, 0.064, 0.056, 0.044],
        5, true, false,
        (f, _th, _x, y) => {
          const ao = 0.78 + 0.22 * Math.min(1, y / 0.52);
          return [ao, ao, ao * 1.01];
        },
        lowerAnim,
      ),
    });
    seatedParts.push({ geo: buildCrowdSneakerGeo(s * 0.114, -0.388, s * -0.06) });
  }

  // Standing lower body (athletic staggered stance, top pelvis tapered cleanly inside flared shirt hem + belt band)
  const standParts = [];
  standParts.push({
    geo: buildCrowdLoftGeo([
      { y: 0.78, rx: 0.156, rz: 0.102, cz: 0.005, color: [0.82, 0.82, 0.84] },
      { y: 0.84, rx: 0.164, rz: 0.106, cz: 0.006, color: [0.94, 0.94, 0.96] },
      { y: 0.88, rx: 0.158, rz: 0.102, cz: 0.006, color: [0.24, 0.24, 0.26] }, // dark leather belt band
      { y: 0.91, rx: 0.152, rz: 0.098, cz: 0.006, color: [0.22, 0.22, 0.24] }, // tapered cleanly inside torso hem
    ], 6, true, true, null, lowerAnim),
  });
  for (const s of [-1, 1]) {
    const zOff = s === -1 ? -0.025 : 0.025;
    standParts.push({
      geo: buildCrowdLimbGeo(
        [
          [s * 0.084, 0.825, 0.004 + zOff * 0.3],
          [s * 0.091, 0.645, -0.012 + zOff * 0.6],
          [s * 0.098, 0.460, -0.026 + zOff * 0.8],
          [s * 0.100, 0.265, 0.008 + zOff],
          [s * 0.102, 0.088, 0.016 + zOff],
        ],
        [0.092, 0.078, 0.060, 0.056, 0.044],
        5, true, false,
        (_f, _th, x, y, z) => {
          const baseAo = 0.77 + 0.23 * Math.min(1, y / 0.88);
          // Subtle inner-thigh/inseam ambient occlusion + natural knee-crease shading
          const inseam = Math.max(0, Math.min(1, (0.096 - x * s) / 0.088));
          const inseamAo = 1.0 - inseam * (0.08 + 0.10 * Math.min(1, Math.max(0, (y - 0.25) / 0.55)));
          const kneeBand = Math.exp(-Math.pow((y - 0.46) / 0.095, 2));
          const kneeShade = 1.0 + kneeBand * (z < -0.02 ? 0.045 : -0.085);
          const ao = Math.max(0.62, Math.min(1.02, baseAo * inseamAo * kneeShade));
          return [ao, ao, ao * 1.01];
        },
        lowerAnim,
      ),
    });
    standParts.push({ geo: buildCrowdSneakerGeo(s * 0.102, -0.018 + zOff, s * -0.10) });
  }

  return {
    seated: mergeCrowdGeos(seatedParts),
    standing: mergeCrowdGeos(standParts),
  };
}

/** Sculpted 11-ring anatomical upper torso (flared hem -> waist -> chest -> sloped deltoids/trapezius -> collar). */
function buildCrowdTorsoGeo(motionType) {
  const animFn = () => [0, 0, 0, motionType];
  return buildCrowdLoftGeo([
    { y: 0.500, rx: 0.188, rz: 0.124, cz: 0.006, v: 0.00 },                           // 0: flared hem outside pelvis
    { y: 0.542, rx: 0.183, rz: 0.120, cz: 0.005, v: 0.08 },                           // 1: lower hip ease
    { y: 0.585, rx: 0.178, rz: 0.117, cz: 0.004, v: 0.16 },                           // 2: waist outside belt
    { y: 0.655, rx: 0.174, rz: 0.114, cz: 0.002, front: 0.006, v: 0.29 },             // 3: natural waist taper
    { y: 0.735, rx: 0.188, rz: 0.120, cz: 0.000, front: 0.011, back: 0.004, v: 0.44 },// 4: lower ribcage
    { y: 0.815, rx: 0.205, rz: 0.124, cz: -0.003, front: 0.015, back: 0.007, v: 0.58 },// 5: mid chest
    { y: 0.890, rx: 0.218, rz: 0.122, cz: -0.004, front: 0.014, back: 0.008, v: 0.72 },// 6: upper chest / lats
    { y: 0.955, rx: 0.218, rz: 0.112, cz: -0.001, front: 0.007, back: 0.005, v: 0.83 },// 7: deltoid peak
    { y: 0.995, rx: 0.186, rz: 0.100, cz: 0.000, front: 0.003, v: 0.90 },             // 8: sloped outer trapezius
    { y: 1.032, rx: 0.132, rz: 0.084, cz: 0.001, v: 0.96 },                           // 9: upper trapezius / shoulder slope
    { y: 1.058, rx: 0.072, rz: 0.066, cz: 0.000, v: 1.00 },                           // 10: neckline collar rim
  ], 8, true, true, (r, v, _th, sinT) => {
    const ao = 0.87 + 0.12 * Math.min(1, v * 1.12) + (sinT > 0 ? 0.025 : -0.020);
    return [ao, ao, ao];
  }, animFn);
}

/** Sculpted anatomical head, tapered neck, smooth rounded nasal bridge & ears (zero D20 facets!). */
function buildCrowdHeadNeckParts(motionType) {
  const neckPivot = [0, 1.045, 0];
  const headAnim = [0, 0, 1, motionType];
  const parts = [];

  // Continuous smooth 12-segment tapered neck + oval human skull (s=3 => u=0.25 exact front center -Z!)
  parts.push({
    geo: buildCrowdLoftGeo([
      { y: 1.022, rx: 0.063, rz: 0.060, cz: 0.004, v: 0.00 },
      { y: 1.095, rx: 0.056, rz: 0.056, cz: -0.004, v: 0.18 },
      { y: 1.128, rx: 0.058, rz: 0.068, cz: -0.016, front: 0.016, v: 0.30 }, // chin & jaw
      { y: 1.168, rx: 0.072, rz: 0.084, cz: -0.016, front: 0.012, v: 0.45 }, // lower cheeks
      { y: 1.215, rx: 0.078, rz: 0.092, cz: -0.014, front: 0.008, v: 0.62 }, // brow / cheekbones
      { y: 1.268, rx: 0.078, rz: 0.094, cz: -0.008, back: 0.008, v: 0.78 }, // forehead / occiput
      { y: 1.312, rx: 0.062, rz: 0.076, cz: -0.004, v: 0.91 },               // upper cranium
      { y: 1.336, rx: 0.030, rz: 0.036, cz: -0.002, v: 1.00 },               // crown
    ], 8, true, true, (r, _v, _th, sinT) => {
      // Restrained natural head shading (facial detail is painted cleanly on createCrowdFaceTexture)
      let s = 0.97;
      if (r <= 1) s = 0.86;                                 // neck under-chin shadow
      else if (r === 2 && sinT > 0.2) s = 0.94;             // chin
      else if (sinT < -0.3 && r >= 3) s = 0.88;             // nape/back shadow
      return [s, s * 0.99, s * 0.985];
    }, (r) => [0, 0, r === 0 ? 0.25 : 1.0, motionType], neckPivot),
  });

  // Smooth natural low-profile rounded nasal bridge (zero Pinocchio cone!)
  const nose = new THREE.SphereGeometry(1, 5, 3);
  nose.scale(0.012, 0.021, 0.015);
  nose.rotateX(-0.22);
  nose.translate(0, 1.202, -0.104);
  remapGeoUvToPatch(nose, 0.68, 0.88, 0.08, 0.22);
  parts.push({ geo: nose, anim: headAnim, pivot: neckPivot, color: [0.98, 0.96, 0.94] });

  // Sculpted ears at left & right temples (UVs mapped cleanly to neutral skin patch)
  for (const s of [-1, 1]) {
    const ear = new THREE.SphereGeometry(0.022, 4, 3);
    ear.scale(0.48, 1.15, 0.72);
    ear.translate(s * 0.080, 1.208, -0.006);
    remapGeoUvToPatch(ear, 0.68, 0.88, 0.08, 0.22);
    parts.push({ geo: ear, anim: headAnim, pivot: neckPivot, color: [0.91, 0.88, 0.86] });
  }

  return parts;
}

/** Build all 6 authentic motorsport upper-body pose geometries (paired shirtGeo + skinGeo). */
function buildCrowdPoseGeos() {
  const poses = [];

  const addArm = (shirtParts, skinParts, pts, radii, side, motionType, pivot, shortSleeve, elbowBlend, isFist) => {
    const isLeft = side < 0;
    const armAnim = (frac) => {
      const w = elbowBlend ? THREE.MathUtils.smoothstep(frac, 0.49, 0.62) : 1.0;
      return [isLeft ? w : 0, isLeft ? 0 : w, 0, motionType];
    };
    const sleeveAnim = (frac) => {
      if (elbowBlend) return [0, 0, 0, motionType];
      const w = THREE.MathUtils.smoothstep(frac, 0.0, 0.18);
      return [isLeft ? w : 0, isLeft ? 0 : w, 0, motionType];
    };

    if (shortSleeve) {
      // Short-sleeve team jersey: flared sleeve hem + bare arm starting 2.5+ cm UP inside sleeve (0.55 along sh->el)
      const sh = pts[0], el = pts[1], wr = pts[2];
      const lerpPt = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      const cuffPt = lerpPt(sh, el, 0.68);
      const sleeveGeo = buildCrowdLimbGeo([sh, cuffPt], [radii[0], radii[0] * 0.93], 5, true, false, null, sleeveAnim, pivot);
      // Map sleeve UVs to clean back-fabric cloth region so front chest zippers/badges/plackets never appear on arms
      remapGeoUvToPatch(sleeveGeo, 0.58, 0.92, 0.18, 0.72);
      shirtParts.push({ geo: sleeveGeo });

      const bareStart = lerpPt(sh, el, 0.55);
      const midUpper = lerpPt(sh, el, 0.78);
      const midFore = lerpPt(el, wr, 0.30);
      // 5 stations place elbow cleanly at f = 0.50: upper arm (f<=0.49) stays 100% rigid (w=0), forearm rotates cleanly!
      const bareArmGeo = buildCrowdLimbGeo(
        [bareStart, midUpper, el, midFore, wr],
        [radii[0] * 0.76, radii[0] * 0.78, radii[1], radii[1] * 0.92 + radii[2] * 0.08, radii[2]],
        5, false, false,
        (f) => { const s = 0.88 + 0.10 * f; return [s, s * 0.985, s * 0.97]; },
        (f) => {
          if (elbowBlend) {
            const w = THREE.MathUtils.smoothstep(f, 0.49, 0.62);
            return [isLeft ? w : 0, isLeft ? 0 : w, 0, motionType];
          }
          return [isLeft ? 1 : 0, isLeft ? 0 : 1, 0, motionType];
        },
        pivot,
      );
      remapGeoUvToPatch(bareArmGeo, 0.68, 0.88, 0.08, 0.22);
      skinParts.push({ geo: bareArmGeo });
    } else {
      // Long-sleeve hoodie / motorsport jacket down to wrist cuff + sculpted skin hand
      const longSleeveGeo = buildCrowdLimbGeo(pts, radii, 5, true, false, null, armAnim, pivot);
      remapGeoUvToPatch(longSleeveGeo, 0.58, 0.92, 0.18, 0.72);
      shirtParts.push({ geo: longSleeveGeo });
    }

    const wr = pts[pts.length - 1];
    const el = pts[pts.length - 2];
    const handDir = [wr[0] - el[0], wr[1] - el[1], wr[2] - el[2]];
    const handAnim = [isLeft ? 1 : 0, isLeft ? 0 : 1, 0, motionType];
    skinParts.push(buildCrowdHandGeo(wr, handDir, handAnim, pivot, isFist));
  };

  // Pose 0 (~36%): Seated Attentive / Leaning Forward (short-sleeve team jersey, elbows near knees)
  {
    const shirtParts = [{ geo: buildCrowdTorsoGeo(0) }];
    const skinParts = buildCrowdHeadNeckParts(0);
    for (const s of [-1, 1]) {
      const shPiv = [s * 0.200, 0.938, 0.0];
      addArm(shirtParts, skinParts, [
        [s * 0.198, 0.935, 0.000],
        [s * 0.232, 0.725, -0.115],
        [s * 0.135, 0.575, -0.265],
      ], [0.056, 0.046, 0.036], s, 0, shPiv, true, false, false);
    }
    poses.push({ shirt: mergeCrowdGeos(shirtParts), skin: mergeCrowdGeos(skinParts) });
  }

  // Pose 1 (~20%): Seated Clapping (short-sleeve jersey, forearms & palms pivoting cleanly at elbows without pinching!)
  {
    const shirtParts = [{ geo: buildCrowdTorsoGeo(1) }];
    const skinParts = buildCrowdHeadNeckParts(1);
    for (const s of [-1, 1]) {
      const elPiv = [s * 0.230, 0.720, -0.060];
      addArm(shirtParts, skinParts, [
        [s * 0.198, 0.935, 0.000],
        [s * 0.230, 0.720, -0.060],
        [s * 0.056, 0.865, -0.265],
      ], [0.055, 0.045, 0.035], s, 1, elPiv, true, true, false);
    }
    poses.push({ shirt: mergeCrowdGeos(shirtParts), skin: mergeCrowdGeos(skinParts) });
  }

  // Pose 2 (~14%): Smartphone / Camera Filmer (long-sleeve jacket, hands raised gripping phone, panning toward car!)
  {
    const shirtParts = [{ geo: buildCrowdTorsoGeo(2) }];
    const skinParts = buildCrowdHeadNeckParts(2);
    const filmPiv = [0.0, 0.955, -0.015];
    for (const s of [-1, 1]) {
      const isLeft = s < 0;
      const pts = [
        [s * 0.198, 0.935, 0.000],
        [s * 0.175, 0.855, -0.205],
        [s * 0.082, 1.075, -0.325],
      ];
      const sleeveGeo = buildCrowdLimbGeo(pts, [0.056, 0.046, 0.037], 5, true, false, null, (f) => {
        const w = THREE.MathUtils.smoothstep(f, 0.06, 0.42) * 0.85;
        return [isLeft ? w : 0, isLeft ? 0 : w, 0, 2];
      }, filmPiv);
      remapGeoUvToPatch(sleeveGeo, 0.58, 0.92, 0.18, 0.72);
      shirtParts.push({ geo: sleeveGeo });
      skinParts.push(buildCrowdHandGeo(
        pts[2],
        [pts[2][0] - pts[1][0], pts[2][1] - pts[1][1], pts[2][2] - pts[1][2]],
        [isLeft ? 0.85 : 0, isLeft ? 0 : 0.85, 0, 2],
        filmPiv,
        true,
      ));
    }
    poses.push({ shirt: mergeCrowdGeos(shirtParts), skin: mergeCrowdGeos(skinParts) });
  }

  // Pose 3 (~13%): Standing Single-Arm Fist-Pump / Cheer (long-sleeve jacket, right fist raised high!)
  {
    const shirtParts = [{ geo: buildCrowdTorsoGeo(3) }];
    const skinParts = buildCrowdHeadNeckParts(3);
    // Left arm braced at hip/side
    addArm(shirtParts, skinParts, [
      [-0.198, 0.935, 0.000],
      [-0.252, 0.740, 0.018],
      [-0.202, 0.585, -0.072],
    ], [0.056, 0.046, 0.036], -1, 3, [-0.200, 0.938, 0.0], false, false, true);
    // Right arm raised high pumping fist
    addArm(shirtParts, skinParts, [
      [0.198, 0.935, 0.000],
      [0.305, 1.148, -0.078],
      [0.268, 1.375, -0.135],
    ], [0.056, 0.046, 0.036], 1, 3, [0.200, 0.938, 0.0], false, false, true);
    poses.push({ shirt: mergeCrowdGeos(shirtParts), skin: mergeCrowdGeos(skinParts) });
  }

  // Pose 4 (~11%): Standing Double-Arm Celebration V-Cheer (short-sleeve jersey, both arms waving wide!)
  {
    const shirtParts = [{ geo: buildCrowdTorsoGeo(4) }];
    const skinParts = buildCrowdHeadNeckParts(4);
    for (const s of [-1, 1]) {
      addArm(shirtParts, skinParts, [
        [s * 0.198, 0.935, 0.000],
        [s * 0.342, 1.135, -0.068],
        [s * 0.405, 1.355, -0.118],
      ], [0.055, 0.045, 0.035], s, 4, [s * 0.200, 0.938, 0.0], true, false, false);
    }
    poses.push({ shirt: mergeCrowdGeos(shirtParts), skin: mergeCrowdGeos(skinParts) });
  }

  // Pose 5 (~5.5%): Team Flag / Pennant Waver (long-sleeve jacket, right arm raised gripping waving pole!)
  {
    const shirtParts = [{ geo: buildCrowdTorsoGeo(5) }];
    const skinParts = buildCrowdHeadNeckParts(5);
    addArm(shirtParts, skinParts, [
      [-0.198, 0.935, 0.000],
      [-0.245, 0.742, -0.035],
      [-0.185, 0.595, -0.145],
    ], [0.056, 0.046, 0.036], -1, 5, [-0.200, 0.938, 0.0], false, false, false);
    addArm(shirtParts, skinParts, [
      [0.198, 0.935, 0.000],
      [0.268, 1.045, -0.118],
      [0.285, 1.238, -0.218],
    ], [0.056, 0.046, 0.036], 1, 5, [0.200, 0.938, 0.0], false, false, true);
    poses.push({ shirt: mergeCrowdGeos(shirtParts), skin: mergeCrowdGeos(skinParts) });
  }

  return poses;
}

/** 4 sculpted headwear & hairstyle geometries locked cleanly to the neck pivot (zero flat boxes!). */
function buildCrowdHeadwearGeos() {
  const neckPivot = [0, 1.045, 0];
  const headAnim = [0, 0, 1, 0];

  // Style 0: Contoured Motorsport Baseball Cap (smooth crown + cosine-rounded visor + embroidered crown badge)
  const capParts = [];
  capParts.push({
    geo: buildCrowdLoftGeo([
      { y: 1.242, rx: 0.085, rz: 0.102, cz: -0.010, color: [0.90, 0.90, 0.90] },
      { y: 1.282, rx: 0.086, rz: 0.104, cz: -0.008, color: [0.98, 0.98, 0.98] },
      { y: 1.324, rx: 0.070, rz: 0.086, cz: -0.004, color: [1.00, 1.00, 1.00] },
      { y: 1.348, rx: 0.034, rz: 0.042, cz: -0.002, color: [0.96, 0.96, 0.96] },
    ], 8, false, true, null, () => headAnim, neckPivot),
  });
  // Cosine-rounded arched cap visor (4x1 contoured brim, dark shaded underside AO!)
  const visor = new THREE.BoxGeometry(0.168, 0.013, 0.118, 4, 1, 1);
  const vPos = visor.attributes.position;
  const vCol = new Float32Array(vPos.count * 3);
  for (let i = 0; i < vPos.count; i++) {
    const x = vPos.getX(i), y = vPos.getY(i), z = vPos.getZ(i);
    const nx = x / 0.084;
    const nz = (0.059 - z) / 0.118; // 0 at brow, 1 at visor tip
    const archY = -nx * nx * 0.019 - nz * 0.014;
    const tipTaper = 1.0 - nz * nz * 0.24;
    // Cosine-rounded front visor contour pulling outer sides smoothly back toward brow
    const roundZ = -0.018 * (Math.cos(nx * Math.PI * 0.5) - 1.0) * nz;
    vPos.setX(i, x * tipTaper);
    vPos.setY(i, y + archY);
    vPos.setZ(i, z + roundZ);
    const s = y < 0 ? 0.52 : 0.96;
    vCol[i * 3] = s; vCol[i * 3 + 1] = s; vCol[i * 3 + 2] = s;
  }
  visor.setAttribute("color", new THREE.BufferAttribute(vCol, 3));
  visor.translate(0, 1.254, -0.150);
  visor.computeVertexNormals();
  capParts.push({ geo: visor, anim: headAnim, pivot: neckPivot });
  // Tiny subtle embroidered crown badge + top crown button
  const badgeRim = new THREE.BoxGeometry(0.040, 0.024, 0.004);
  badgeRim.rotateX(-0.18);
  badgeRim.translate(0, 1.287, -0.111);
  capParts.push({ geo: badgeRim, anim: headAnim, pivot: neckPivot, color: [0.36, 0.36, 0.40] });
  const badgeCore = new THREE.BoxGeometry(0.030, 0.015, 0.005);
  badgeCore.rotateX(-0.18);
  badgeCore.translate(0, 1.287, -0.112);
  capParts.push({ geo: badgeCore, anim: headAnim, pivot: neckPivot, color: [1.0, 1.0, 1.0] });
  const btn = new THREE.SphereGeometry(0.012, 4, 3);
  btn.translate(0, 1.351, -0.002);
  capParts.push({ geo: btn, anim: headAnim, pivot: neckPivot, color: [0.85, 0.85, 0.85] });

  // Style 1: Motorsport Bucket Hat (classic trackside flared sun hat with solid shaded underside brim!)
  const bucketGeo = buildCrowdLoftGeo([
    { y: 1.248, rx: 0.086, rz: 0.102, cz: -0.008, color: [0.42, 0.42, 0.42] }, // inner underside brim at head
    { y: 1.222, rx: 0.130, rz: 0.144, cz: -0.008, color: [0.46, 0.46, 0.46] }, // outer brim lip underside
    { y: 1.226, rx: 0.130, rz: 0.144, cz: -0.008, color: [0.78, 0.78, 0.78] }, // outer brim edge topside
    { y: 1.256, rx: 0.088, rz: 0.104, cz: -0.008, color: [0.90, 0.90, 0.90] }, // hatband crease
    { y: 1.318, rx: 0.079, rz: 0.092, cz: -0.006, color: [0.98, 0.98, 0.98] }, // sloped crown
    { y: 1.348, rx: 0.064, rz: 0.076, cz: -0.004, color: [1.00, 1.00, 1.00] }, // flat top crown
  ], 8, false, true, null, () => headAnim, neckPivot);

  // Style 2: Sculpted Short Cropped Hair (hugging crown, sides, and nape cleanly outside forehead!)
  const shortHairGeo = buildCrowdLoftGeo([
    { y: 1.190, rx: 0.084, rz: 0.098, cz: -0.004, front: 0.008, back: 0.010, yFront: 0.068 }, // natural angled hairline
    { y: 1.262, rx: 0.087, rz: 0.103, cz: -0.006, front: 0.008, back: 0.010, yFront: 0.020 },
    { y: 1.312, rx: 0.076, rz: 0.090, cz: -0.004, front: 0.006 },
    { y: 1.345, rx: 0.046, rz: 0.056, cz: -0.003 },
    { y: 1.356, rx: 0.016, rz: 0.020, cz: -0.002 },
  ], 8, false, true, (r, v, th) => {
    const strand = 0.88 + 0.12 * Math.sin(th * 6.0 + r * 1.4);
    const lift = 0.86 + 0.16 * v;
    return [strand * lift, strand * lift, strand * lift];
  }, () => headAnim, neckPivot);

  // Style 3: Sculpted Natural Layered Hair + Curved Ponytail Silhouette (smooth symmetrical hairline arch!)
  const longHairParts = [];
  longHairParts.push({
    geo: buildCrowdLoftGeo([
      { y: 1.206, rx: 0.090, rz: 0.102, cz: -0.004, front: 0.007, back: 0.014, yFront: 0.052 }, // smooth symmetrical hairline & nape
      { y: 1.252, rx: 0.090, rz: 0.104, cz: -0.005, front: 0.006, back: 0.012, yFront: 0.022 },
      { y: 1.296, rx: 0.087, rz: 0.102, cz: -0.005, front: 0.005, back: 0.008, yFront: 0.006 },
      { y: 1.332, rx: 0.070, rz: 0.084, cz: -0.004 },
      { y: 1.355, rx: 0.026, rz: 0.032, cz: -0.003 },
    ], 8, false, true, (r, v, th) => {
      const strand = 0.88 + 0.12 * Math.cos(th * 7.0 + r * 1.1);
      const lift = 0.86 + 0.15 * v;
      return [strand * lift, strand * lift, strand * lift];
    }, () => headAnim, neckPivot),
  });
  longHairParts.push({
    geo: buildCrowdLimbGeo(
      [
        [0.0, 1.224, 0.094],
        [0.0, 1.168, 0.125],
        [0.0, 1.088, 0.128],
      ],
      [0.026, 0.040, 0.020],
      5, true, true,
      (f) => { const s = 0.94 - 0.16 * f; return [s, s, s]; },
      () => headAnim,
      neckPivot,
    ),
  });

  return [
    mergeCrowdGeos(capParts),
    bucketGeo,
    shortHairGeo,
    mergeCrowdGeos(longHairParts),
  ];
}

/** Team racing flag / checkered pennant (dark carbon pole + 8x5 subdivided textured cloth), locked to right shoulder pivot. */
function buildCrowdFlagGeo() {
  const shPivot = [0.200, 0.938, 0.0];
  const parts = [];

  // Raised slender carbon-graphite flagpole extending cleanly above adjacent heads (y = 2.24 m!)
  const polePts = [
    [0.282, 1.180, -0.205],
    [0.297, 1.710, -0.270],
    [0.312, 2.240, -0.335],
  ];
  parts.push({
    geo: buildCrowdLimbGeo(
      polePts,
      [0.011, 0.0095, 0.008],
      6, true, true,
      () => [0.24, 0.26, 0.30],
      () => [0, 1, 0, 5],
      shPivot,
    ),
  });

  // 8x5 subdivided flag cloth mapped cleanly to 2x2 motorsport flag texture atlas!
  const cols = 8, rows = 5;
  const flagW = 0.54;
  const vCount = (cols + 1) * (rows + 1);
  const pos = new Float32Array(vCount * 3);
  const uv = new Float32Array(vCount * 2);
  const col = new Float32Array(vCount * 3);
  const anim = new Float32Array(vCount * 4);
  const piv = new Float32Array(vCount * 3);

  for (let r = 0; r <= rows; r++) {
    const vf = r / rows; // 0 = bottom edge of cloth, 1 = top edge
    // Interpolate attachment edge high along upper flagpole (t in [0.58, 0.98])
    const tPole = 0.58 + vf * 0.40;
    const ax = polePts[0][0] + (polePts[2][0] - polePts[0][0]) * tPole;
    const ay = polePts[0][1] + (polePts[2][1] - polePts[0][1]) * tPole;
    const az = polePts[0][2] + (polePts[2][2] - polePts[0][2]) * tPole;

    for (let c = 0; c <= cols; c++) {
      const uf = c / cols; // 0 = attached to pole, 1 = trailing fly edge
      const idx = r * (cols + 1) + c;
      const droop = -uf * uf * 0.048;
      pos[idx * 3] = ax + uf * flagW * 0.88;
      pos[idx * 3 + 1] = ay + droop;
      pos[idx * 3 + 2] = az + uf * flagW * 0.44;
      uv[idx * 2] = uf;
      uv[idx * 2 + 1] = vf;

      // Subtle hoist AO only (crisp checkered/APEX-27/chevron graphics come from 512x512 flag texture atlas!)
      const shade = 0.91 + 0.09 * Math.min(1, uf * 3.5);
      col[idx * 3] = shade;
      col[idx * 3 + 1] = shade;
      col[idx * 3 + 2] = shade;

      // aAnim.y = 1 (inherits right-arm pole swing), aAnim.z = uf (cloth flutter weight), aAnim.w = 6 (flag cloth)
      anim[idx * 4] = 0;
      anim[idx * 4 + 1] = 1;
      anim[idx * 4 + 2] = uf;
      anim[idx * 4 + 3] = 6;

      piv[idx * 3] = shPivot[0];
      piv[idx * 3 + 1] = shPivot[1];
      piv[idx * 3 + 2] = shPivot[2];
    }
  }
  const indices = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const b = a + 1;
      const d = (r + 1) * (cols + 1) + c;
      const e = d + 1;
      indices.push(a, b, e, a, e, d);
    }
  }
  const clothGeo = new THREE.BufferGeometry();
  clothGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  clothGeo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  clothGeo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  clothGeo.setAttribute("aAnim", new THREE.BufferAttribute(anim, 4));
  clothGeo.setAttribute("aPivot", new THREE.BufferAttribute(piv, 3));
  clothGeo.setIndex(indices);
  clothGeo.computeVertexNormals();
  parts.push({ geo: clothGeo });

  return mergeCrowdGeos(parts);
}

/** Sleek landscape smartphone (obsidian glass back + dark camera island + silver lens rings + red tally dot + LCD). */
function buildCrowdPhoneGeos() {
  const filmPiv = [0.0, 0.955, -0.015];
  const filmAnim = [0.85, 0.85, 0, 2];
  const bodyParts = [];

  const chassis = new THREE.BoxGeometry(0.148, 0.080, 0.012);
  chassis.rotateX(0.08);
  chassis.translate(0, 1.088, -0.342);
  bodyParts.push({ geo: chassis, anim: filmAnim, pivot: filmPiv, color: [0.09, 0.11, 0.15] });

  const island = new THREE.BoxGeometry(0.038, 0.028, 0.005);
  island.rotateX(0.08);
  island.translate(0.044, 1.104, -0.349);
  bodyParts.push({ geo: island, anim: filmAnim, pivot: filmPiv, color: [0.13, 0.15, 0.19] });

  for (const lx of [0.035, 0.053]) {
    const ring = new THREE.CylinderGeometry(0.0072, 0.0072, 0.003, 8);
    ring.rotateX(Math.PI * 0.5 + 0.08);
    ring.translate(lx, 1.106, -0.352);
    bodyParts.push({ geo: ring, anim: filmAnim, pivot: filmPiv, color: [0.72, 0.76, 0.82] });

    const glass = new THREE.CylinderGeometry(0.0044, 0.0044, 0.004, 6);
    glass.rotateX(Math.PI * 0.5 + 0.08);
    glass.translate(lx, 1.106, -0.3525);
    bodyParts.push({ geo: glass, anim: filmAnim, pivot: filmPiv, color: [0.04, 0.06, 0.10] });
  }

  // Tiny red recording tally indicator dot
  const tally = new THREE.BoxGeometry(0.005, 0.005, 0.004);
  tally.rotateX(0.08);
  tally.translate(0.044, 1.094, -0.352);
  bodyParts.push({ geo: tally, anim: filmAnim, pivot: filmPiv, color: [0.95, 0.14, 0.12] });

  const body = mergeCrowdGeos(bodyParts);

  // Subtle glowing LCD display facing the spectator (+Z) so side/oblique/TV views catch real phone screen light!
  const scr = new THREE.PlaneGeometry(0.134, 0.068);
  scr.rotateX(0.08);
  scr.translate(0, 1.088, -0.334);
  const screen = mergeCrowdGeos([
    { geo: scr, anim: filmAnim, pivot: filmPiv, color: [1, 1, 1] },
  ]);

  return { body, screen };
}

/** Wrap-around motorsport sunglasses (cleanly seated forward of face) & paddock ear-defender headsets locked to neck pivot. */
function buildCrowdAccessoryGeos() {
  const neckPivot = [0, 1.045, 0];
  const headAnim = [0, 0, 1, 0];

  // Motorsport wrap-around sunglasses pushed cleanly forward (-0.016 m) with zero skull clipping
  const glassParts = [];
  for (const s of [-1, 1]) {
    const lens = new THREE.BoxGeometry(0.056, 0.028, 0.012);
    lens.rotateY(s * -0.18);
    lens.translate(s * 0.035, 1.224, -0.114);
    glassParts.push({ geo: lens, anim: headAnim, pivot: neckPivot, color: [0.10, 0.12, 0.16] });

    // Temple arms spanning z = -0.110..-0.018 at x = +/-0.082
    const arm = new THREE.BoxGeometry(0.009, 0.010, 0.092);
    arm.translate(s * 0.082, 1.226, -0.064);
    glassParts.push({ geo: arm, anim: headAnim, pivot: neckPivot, color: [0.22, 0.24, 0.28] });
  }
  const bridge = new THREE.BoxGeometry(0.022, 0.009, 0.012);
  bridge.translate(0, 1.228, -0.118);
  glassParts.push({ geo: bridge, anim: headAnim, pivot: neckPivot, color: [0.24, 0.26, 0.30] });

  // Paddock ear-defender headphones (curved band over crown + twin acoustic cups)
  const hsParts = [];
  const bandPts = [];
  for (let i = 0; i <= 5; i++) {
    const th = (i / 5) * Math.PI;
    bandPts.push([Math.cos(th) * 0.090, 1.215 + Math.sin(th) * 0.144, -0.005]);
  }
  hsParts.push({
    geo: buildCrowdLimbGeo(
      bandPts,
      bandPts.map(() => 0.012),
      5, false, false,
      () => [0.20, 0.22, 0.25],
      () => headAnim,
      neckPivot,
    ),
  });
  for (const s of [-1, 1]) {
    const cup = new THREE.CylinderGeometry(0.036, 0.038, 0.032, 7);
    cup.rotateZ(Math.PI * 0.5);
    cup.translate(s * 0.092, 1.208, -0.006);
    hsParts.push({ geo: cup, anim: headAnim, pivot: neckPivot, color: [0.96, 0.96, 0.96] });
  }

  return {
    eyewear: mergeCrowdGeos(glassParts),
    headset: mergeCrowdGeos(hsParts),
  };
}

/**
 * Living-crowd reaction uniforms shared by every stand's near + far crowd shaders
 * (driven by CrowdLife via ambience.userData.setCrowdReaction):
 *   uCrowdShock    float  0..1.2  global gasp (hands toward head, lean back)
 *   uCrowdPanic    vec4   world xyz + radius of the crash panic zone (duck / shield / lean away)
 *   uCrowdPanicAmt float  0..1.5  panic intensity
 *   uCrowdWave     vec4   (crest position along main stand [m], active 0..1, stand half-length [m], crest width [m])
 *   uCrowdWaveAxis vec4   (main stand origin x, z, unit along-stand axis x, z)
 */
function clampFiniteOr(v, lo, hi, fb) {
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fb;
}

function createCrowdReactionUniforms() {
  return {
    uCrowdShock: { value: 0 },
    uCrowdPanic: { value: new THREE.Vector4(0, -9999, 0, 0.01) },
    uCrowdPanicAmt: { value: 0 },
    uCrowdWave: { value: new THREE.Vector4(0, 0, 0, 4.0) },
    uCrowdWaveAxis: { value: new THREE.Vector4(0, 0, 1, 0) },
  };
}

/** Attach true joint-pivoted articulated GPU crowd shader (natural gaze + elevPitch + phase-continuous event-driven flag waving + cheer swell + living-crowd shock/panic/Mexican-wave reactions). */
function applyCrowdArticulatedShader(mat, windUniform, carPosUniform, cacheKey = "ApexCrowdArticulated2026_v5", options = null, cheerUniform = null, flagPhaseUniform = null, flagModeUniform = null, reactionUniforms = null) {
  const atlasMode = options?.atlasMode || null;
  const uCheer = cheerUniform || { value: 0 };
  const uFlagPhase = flagPhaseUniform || windUniform;
  const uFlagModeRef = flagModeUniform || { value: 0 };
  const react = reactionUniforms || createCrowdReactionUniforms();
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      cloudStrength: 0.62,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
    shader.uniforms.uWindTime = windUniform;
    shader.uniforms.uCarPos = carPosUniform;
    shader.uniforms.uCrowdCheer = uCheer;
    shader.uniforms.uCrowdFlagPhase = uFlagPhase;
    shader.uniforms.uFlagMode = uFlagModeRef;
    shader.uniforms.uCrowdShock = react.uCrowdShock;
    shader.uniforms.uCrowdPanic = react.uCrowdPanic;
    shader.uniforms.uCrowdPanicAmt = react.uCrowdPanicAmt;
    shader.uniforms.uCrowdWave = react.uCrowdWave;
    shader.uniforms.uCrowdWaveAxis = react.uCrowdWaveAxis;

    const extraVertDecl = atlasMode === "shirt"
      ? "\nvarying float vCrowdAO;"
      : atlasMode === "flag"
        ? "\nvarying float vCrowdAO;\nvarying float vFlagIsCloth;"
        : "";

    let vert = shader.vertexShader
      .replace("#include <common>", `#include <common>
uniform float uWindTime;
uniform vec3 uCarPos;
uniform float uCrowdCheer;
uniform float uCrowdFlagPhase;
uniform float uFlagMode;
uniform float uCrowdShock;
uniform vec4 uCrowdPanic;
uniform float uCrowdPanicAmt;
uniform vec4 uCrowdWave;
uniform vec4 uCrowdWaveAxis;
attribute vec4 aAnim;
attribute vec3 aPivot;
attribute vec4 aCrowd;${extraVertDecl}

vec3 apexCrowdRotX(vec3 v, float a) {
  float c = cos(a), s = sin(a);
  return vec3(v.x, v.y * c - v.z * s, v.y * s + v.z * c);
}
vec3 apexCrowdRotY(vec3 v, float a) {
  float c = cos(a), s = sin(a);
  return vec3(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}
vec3 apexCrowdRotZ(vec3 v, float a) {
  float c = cos(a), s = sin(a);
  return vec3(v.x * c - v.y * s, v.x * s + v.y * c, v.z);
}

void apexEvalCrowd(in vec3 inPos, in vec3 inNrm, in mat4 instMat, out vec3 outPos, out vec3 outNrm) {
  vec3 pos = inPos;
  vec3 nrm = inNrm;

  float cSeed = aCrowd.x;
  float isStanding = aCrowd.y;
  float poseType = aCrowd.z;
  float phaseOff = aCrowd.w;

  // Spectator world origin & horizontal facing basis (-Z faces track, +X is spectator right)
  mat4 worldInst = modelMatrix * instMat;
  vec3 wPos = (worldInst * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec3 wRightRaw = (worldInst * vec4(1.0, 0.0, 0.0, 0.0)).xyz;
  vec3 wFwdRaw = (worldInst * vec4(0.0, 0.0, -1.0, 0.0)).xyz;
  vec2 wRightXZ = normalize(wRightRaw.xz + vec2(1e-5, 0.0));
  vec2 wFwdXZ = normalize(wFwdRaw.xz + vec2(0.0, -1e-5));

  // Signed horizontal vector to live race car
  vec2 toCarXZ = uCarPos.xz - wPos.xz;
  float carDist = length(toCarXZ);
  float fwdProj = dot(toCarXZ, wFwdXZ);
  float rightProj = dot(toCarXZ, wRightXZ);

  // Car-passing longitudinal travelling stadium wave + live ghost-beat / finish-line cheer swell!
  float carNear = 1.0 - smoothstep(10.0, 48.0, carDist);
  float baseBurst = smoothstep(0.30, 0.90, sin(uWindTime * (0.65 + cSeed * 0.25) + phaseOff * 6.28318 + instMat[3].x * 0.16));
  float waveArg = (rightProj - 1.5) / 13.0;
  float passWave = exp(-(waveArg * waveArg));
  float cheerBoost = uCrowdCheer * (0.72 + 0.45 * carNear + 0.18 * sin(uWindTime * 2.8 + instMat[3].x * 0.19));
  float cExcite = clamp(baseBurst * 0.45 + (0.35 + 0.75 * passWave) * carNear + cheerBoost, 0.0, 2.0);

  // Living-crowd reactions (CPU-driven by CrowdLife): global gasp, crash panic zone, Mexican wave crest.
  vec3 panicRel = wPos - uCrowdPanic.xyz;
  float panicR = max(uCrowdPanic.w, 0.01);
  float crowdPanic = clamp(uCrowdPanicAmt, 0.0, 1.5) * (1.0 - smoothstep(panicR * 0.35, panicR, length(panicRel)));
  crowdPanic = clamp(crowdPanic * (0.82 + 0.36 * fract(cSeed * 41.3)), 0.0, 1.0);
  float panicDuck = crowdPanic * crowdPanic;
  vec2 panicAway = panicRel.xz / max(length(panicRel.xz), 0.5);
  float panicAwayF = dot(panicAway, wFwdXZ);
  float panicAwayR = dot(panicAway, wRightXZ);
  float crowdShock = clamp(uCrowdShock, 0.0, 1.2) * (0.75 + 0.5 * fract(cSeed * 17.9)) * (1.0 - crowdPanic);
  vec2 waveRel = wPos.xz - uCrowdWaveAxis.xy;
  float waveAlong = dot(waveRel, uCrowdWaveAxis.zw);
  float waveLat = dot(waveRel, vec2(-uCrowdWaveAxis.w, uCrowdWaveAxis.z));
  float waveMask = step(abs(waveAlong), uCrowdWave.z + 1.0) * step(-2.0, waveLat) * step(waveLat, 12.0);
  float waveD = (waveAlong - uCrowdWave.x) / max(uCrowdWave.w, 0.5);
  float waveLift = clamp(uCrowdWave.y, 0.0, 1.0) * waveMask * exp(-(waveD * waveD)) * (0.85 + 0.3 * fract(cSeed * 23.7)) * (1.0 - crowdPanic);
  float reactCalm = 1.0 - crowdPanic;
  float reactBlend = clamp(waveLift + crowdShock * 0.85 + crowdPanic, 0.0, 1.0);

  // Natural per-spectator gaze variation + neighbor-chat idle turns + true vertical track-elevation pitch!
  float trackProx = (1.0 - smoothstep(42.0, 95.0, carDist)) * smoothstep(-0.25, 0.18, fwdProj / max(carDist, 0.25));
  float attn = (poseType > 1.5 && poseType < 2.5)
    ? (0.86 + 0.14 * cSeed)
    : (0.55 + 0.45 * fract(cSeed * 7.31));
  float gazeOff = (fract(cSeed * 13.7) - 0.5) * 0.22;
  float rawCarYaw = atan(-rightProj, max(fwdProj, 0.35));
  float clampedCarYaw = clamp(rawCarYaw + gazeOff, -0.64, 0.64);
  float chatDir = fract(cSeed * 29.1) > 0.5 ? 1.0 : -1.0;
  float chatWindow = smoothstep(0.58, 0.92, sin(uWindTime * (0.28 + cSeed * 0.22) + phaseOff * 23.1));
  float idleGaze = sin(uWindTime * (0.42 + cSeed * 0.35) + cSeed * 43.1) * 0.20
                 + sin(uWindTime * 0.19 + phaseOff * 17.0) * 0.10
                 + chatDir * chatWindow * 0.34;
  float trackBlend = trackProx * attn;
  float chatNod = chatWindow * (1.0 - smoothstep(0.20, 0.55, trackBlend))
                * sin(uWindTime * (3.2 + cSeed * 1.4) + cSeed * 11.3) * 0.048;
  float totalYaw = clamp(mix(idleGaze, clampedCarYaw, trackBlend) + idleGaze * (1.0 - attn * 0.65) * trackProx * 0.45, -0.68, 0.68);
  float waistYawFrac = (poseType > 1.5 && poseType < 2.5) ? 0.28 : 0.15;
  float waistYaw = totalYaw * waistYawFrac;
  float headYaw = totalYaw - waistYaw;
  float elevPitch = clamp(atan(uCarPos.y - (wPos.y + 1.22), max(carDist, 2.5)), -0.34, 0.10);
  float headPitch = sin(uWindTime * (1.4 + cSeed * 0.8) + cSeed * 19.7) * 0.030
                  + elevPitch * trackBlend - 0.028 * carNear + chatNod;
  headPitch += 0.16 * crowdShock - 0.30 * panicDuck + 0.10 * waveLift;

  float t = uWindTime;
  float motionType = aAnim.w;

  // Staggered organic seat-to-stand rising wave when race cars flash past or crowd cheers swell!
  float riseTrigger = smoothstep(0.68, 1.48, cExcite + (fract(cSeed * 19.3) - 0.5) * 0.48);
  float seatRise = (1.0 - step(0.5, isStanding)) * max(riseTrigger * (0.24 + 0.08 * fract(cSeed * 31.7)) * reactCalm, waveLift * 0.34);
  float standReactY = waveLift * 0.11 - crowdPanic * 0.20;

  // Standing cheer bounce (quadratic pulse, zero NaN risk!)
  float hopRate = 4.2 + cSeed * 2.1;
  float hopSin = max(0.0, sin(t * hopRate + phaseOff * 12.56637));
  float hopWave = hopSin * hopSin;
  float hopAmp = (0.008 + 0.026 * cExcite) * (poseType > 2.5 ? 1.0 : 0.42) * reactCalm;
  float standShiftX = sin(t * (1.2 + cSeed * 0.6) + phaseOff * 9.0) * 0.012;

  // Lower-body mode (motionType < -0.5): seated legs rise smoothly from seat on pass/cheer waves; standing legs knee-flex!
  if (motionType < -0.5) {
    if (isStanding > 0.5) {
      float kneeFlex = smoothstep(0.08, 0.86, pos.y);
      pos.y += (hopWave * hopAmp + standReactY) * kneeFlex;
      pos.x += standShiftX * kneeFlex;
    } else if (seatRise > 0.001) {
      float hipLift = smoothstep(0.18, 0.56, pos.y);
      float kneePull = smoothstep(0.24, 0.52, pos.y);
      pos.y += seatRise * hipLift;
      pos.z += seatRise * 0.24 * kneePull;
    }
    outPos = pos;
    outNrm = nrm;
    return;
  }

  // Event-driven crowd flag & cheer energy:
  //   - Calm idle when car is far and nothing is happening
  //   - Respectful lull under Yellow caution (uFlagMode == 2)
  //   - Proud wave as car approaches/passes or during overtakes/ghost-beats/PB/Checkered flag!
  // Phase is strictly CPU-integrated (uCrowdFlagPhase), NEVER t * dynamicUniform,
  // eliminating t * dRate/dt phase-windup hyper-speed glitches at any session time!
  float isYellowCalm = smoothstep(1.5, 2.0, uFlagMode) * (1.0 - smoothstep(2.5, 3.0, uFlagMode));
  float isCheckered = smoothstep(2.5, 3.0, uFlagMode);
  float flagAction = clamp((0.35 + 0.65 * passWave) * carNear * 0.72 + uCrowdCheer * 0.90 + isCheckered * 0.85, 0.0, 1.15) * (1.0 - 0.85 * isYellowCalm);
  float flagPh = uCrowdFlagPhase * (0.86 + cSeed * 0.28) + phaseOff * 17.0;

  // 1a. Flag cloth aerodynamic ripple (local space BEFORE right-arm flagpole swing!)
  // Gentle ambient breeze at idle -> proud billowing fabric when waving, zero hyper-speed blur!
  if (motionType > 5.5) {
    float clothU = aAnim.z;
    float breezePh = t * (2.5 + cSeed * 0.85) + uCrowdFlagPhase * 0.85;
    float flutter = sin(breezePh - clothU * 4.8 + cSeed * 31.4) * (0.028 + 0.044 * flagAction)
                  + sin(breezePh * 1.62 - clothU * 7.6 + phaseOff * 11.0) * (0.009 + 0.017 * flagAction);
    pos.z += flutter * clothU;
    pos.y += (cos(breezePh * 0.88 - clothU * 3.8 + cSeed * 17.2) * (0.011 + 0.014 * flagAction) - 0.032 * (1.0 - 0.65 * flagAction)) * clothU;
  }

  // 1b. Head, hair, cap & eyewear clean neck-pivoted rotation (zero vertical stretching!)
  if (aAnim.z > 0.01 && motionType < 5.5) {
    float hw = aAnim.z;
    float clapNod = (poseType > 0.5 && poseType < 1.5)
      ? sin(t * (4.5 + cSeed * 2.0) + phaseOff * 18.0) * 0.042 * (0.3 + 0.7 * cExcite)
      : 0.0;
    vec3 rel = pos - aPivot;
    rel = apexCrowdRotX(rel, (headPitch + clapNod) * hw);
    rel = apexCrowdRotY(rel, headYaw * hw);
    pos = aPivot + rel;
    nrm = apexCrowdRotX(nrm, (headPitch + clapNod) * hw);
    nrm = apexCrowdRotY(nrm, headYaw * hw);
  }

  // 1c. Joint-pivoted left & right arm / forearm / smartphone / flagpole rotations around aPivot
  if (aAnim.x > 0.01 || aAnim.y > 0.01) {
    vec3 rel = pos - aPivot;
    float pitch = 0.0;
    float yaw = 0.0;
    float roll = 0.0;

    if (poseType < 0.5) {
      // Pose 0: Seated attentive readiness + spontaneous cheering arm lift when rising out of seat
      float w = max(aAnim.x, aAnim.y);
      float sgn = aAnim.y > aAnim.x ? 1.0 : -1.0;
      pitch = (0.045 * carNear + seatRise * 5.2 + sin(t * (1.3 + cSeed * 0.7) + cSeed * 23.0 + sgn) * 0.028) * w;
      roll = sgn * (sin(t * 0.9 + phaseOff * 7.0) * 0.018 - seatRise * 0.7) * w;
    } else if (poseType < 1.5) {
      // Pose 1: Seated rhythmic clapping cleanly around elbow pivots (palms kiss without crossing!)
      float clapRate = 4.5 + cSeed * 2.0;
      float cp = 0.5 + 0.5 * sin(t * clapRate + phaseOff * 25.1327);
      float clapPulse = cp * cp;
      float clapAmp = 0.38 + 0.62 * clamp(cExcite, 0.0, 1.0);
      float clapAngle = mix(0.22, -0.19, clapPulse) * clapAmp;
      if (aAnim.x > 0.01) {
        yaw = clapAngle * aAnim.x;
        pitch = (clapPulse - 0.5) * 0.075 * clapAmp * aAnim.x;
      } else {
        yaw = -clapAngle * aAnim.y;
        pitch = (clapPulse - 0.5) * 0.075 * clapAmp * aAnim.y;
      }
    } else if (poseType < 2.5) {
      // Pose 2: Smartphone filmer — pans smoothly with car-tracking gaze!
      float w = max(aAnim.x, aAnim.y);
      yaw = (headYaw * 0.62 + sin(t * 1.1 + cSeed * 19.0) * 0.020) * w;
      pitch = (headPitch * 0.55 + sin(t * 1.7 + phaseOff * 13.0) * 0.016) * w;
    } else if (poseType < 3.5) {
      // Pose 3: Standing single-arm fist-pump — calm idle sway, pumps energetically on pass/cheer!
      float pumpPh = uCrowdFlagPhase * (1.05 + cSeed * 0.32) + phaseOff * 19.0;
      float pumpW = sin(pumpPh);
      float pumpW2 = cos(pumpPh * 0.5 + cSeed * 11.0);
      float amp = (0.14 + 0.82 * clamp(cExcite * 0.72, 0.0, 1.15)) * (1.0 - 0.72 * isYellowCalm);
      if (aAnim.y > 0.01) {
        pitch = (-0.08 * amp - 0.08 * flagAction + pumpW * 0.22 * amp) * aAnim.y;
        roll = (pumpW * 0.18 + pumpW2 * 0.10) * amp * aAnim.y;
      } else {
        pitch = (-pumpW * 0.05) * amp * aAnim.x;
        roll = (-pumpW * 0.04) * amp * aAnim.x;
      }
    } else if (poseType < 4.5) {
      // Pose 4: Standing double-arm V-cheer — relaxed at idle, rises into big cheer on racing moments!
      float cheerPh = uCrowdFlagPhase * (0.98 + cSeed * 0.30) + phaseOff * 21.0;
      float amp = (0.14 + 0.84 * clamp(cExcite * 0.72, 0.0, 1.15)) * (1.0 - 0.75 * isYellowCalm);
      if (aAnim.x > 0.01) {
        float lw = sin(cheerPh);
        roll = (lw * 0.24 + 0.05 * carNear) * amp * aAnim.x;
        pitch = cos(cheerPh * 0.85 + cSeed * 13.0) * 0.12 * amp * aAnim.x;
      } else {
        float rw = sin(cheerPh + 0.55);
        roll = (-rw * 0.24 - 0.05 * carNear) * amp * aAnim.y;
        pitch = cos(cheerPh * 0.85 + cSeed * 13.0 + 0.4) * 0.12 * amp * aAnim.y;
      }
    } else {
      // Pose 5: Event-driven team flag wave around right shoulder pivot (phase-continuous, realistic human tempo!)
      // Idle: relaxed resting sway; Passing car: steady rhythmic wave; Big cheer/checkered: proud full-arc wave; Yellow: lowered calm.
      float waveAmp = 0.14 + 0.86 * clamp(flagAction, 0.0, 1.15);
      float restDroop = -0.10 * (1.0 - clamp(flagAction, 0.0, 1.0)) - 0.16 * isYellowCalm;
      if (aAnim.y > 0.01) {
        roll = sin(flagPh) * 0.34 * waveAmp * aAnim.y;
        pitch = (restDroop + sin(flagPh * 1.0 + 1.15) * 0.10 * waveAmp) * aAnim.y;
      } else {
        pitch = sin(flagPh + cSeed * 9.0) * 0.04 * waveAmp * aAnim.x;
      }
    }

    // Living-crowd overrides: Mexican wave throws both arms overhead, a gasp brings hands toward the head,
    // and spectators inside a crash panic zone raise their forearms to shield their faces.
    // Angles are measured from a hanging arm (0) through the track side (PI/2) to overhead (PI); every pose
    // bakes its arms at a different rest angle, so rotate by the difference to a shared target.
    // The flag arm (pose 5, right: arm, pole and cloth) is left alone, and phone filmers get no roll so the
    // phone stays between their hands.
    bool rightArm = aAnim.y > aAnim.x;
    if (reactBlend > 0.001 && !(poseType > 4.5 && rightArm)) {
      float armW = max(aAnim.x, aAnim.y);
      float armSgn = rightArm ? 1.0 : -1.0;
      float armRest = poseType < 0.5 ? 0.63
        : (poseType < 1.5 ? 2.19
        : (poseType < 2.5 ? 1.94
        : (poseType < 3.5 ? (rightArm ? 2.84 : 0.20)
        : (poseType < 4.5 ? 2.87 : 0.40))));
      float reactSum = max(waveLift + crowdShock + crowdPanic, 0.001);
      float armTarget = (waveLift * 2.95 + crowdShock * 2.35 + crowdPanic * 2.10) / reactSum;
      float phonePose = step(1.5, poseType) * (1.0 - step(2.5, poseType));
      float reactArmRoll = armSgn * (-0.18 * waveLift + 0.35 * crowdShock + 0.40 * crowdPanic) * (1.0 - phonePose);
      pitch = mix(pitch, (armTarget - armRest) * armW, reactBlend);
      roll = mix(roll, reactArmRoll * armW, reactBlend);
      yaw *= 1.0 - reactBlend;
    }

    rel = apexCrowdRotX(rel, pitch);
    rel = apexCrowdRotZ(rel, roll);
    rel = apexCrowdRotY(rel, yaw);
    pos = aPivot + rel;
    nrm = apexCrowdRotX(nrm, pitch);
    nrm = apexCrowdRotZ(nrm, roll);
    nrm = apexCrowdRotY(nrm, yaw);
  }

  // 2. Parent waist-pivoted breathing, rest lean, excitement surge & rigid standing cheer hop!
  // Above y=0.62, waistW == 1.0 rigidly so torso/neck/head/arms NEVER stretch!
  float waistW = smoothstep(0.49, 0.62, inPos.y);
  vec3 waistPivot = vec3(0.0, 0.56, 0.01);
  float restLean = (poseType < 0.5 ? -0.075 : (poseType < 1.5 ? -0.035 : 0.0)) + (cSeed - 0.5) * 0.07;
  float breathPitch = sin(t * (1.35 + cSeed * 0.55) + cSeed * 29.0) * 0.016;
  float exciteLean = (poseType < 0.5 ? -0.080 : (poseType > 2.5 && poseType < 4.5 ? 0.045 : -0.035)) * carNear;
  float swayRoll = sin(t * (1.2 + cSeed * 0.6) + phaseOff * 9.0) * (0.015 + 0.020 * cExcite);
  // Gasp leans back; panic leans away from the impact (outer ring) or hunches down (inner ring).
  float reactPitch = 0.20 * crowdShock + (crowdPanic - panicDuck) * 0.42 * (-panicAwayF) - panicDuck * 0.48 + waveLift * 0.06;
  float reactRoll = -(crowdPanic - panicDuck) * 0.30 * panicAwayR;
  float waistPitch = restLean + breathPitch + exciteLean + reactPitch;
  float waistRoll = swayRoll + reactRoll;

  vec3 wRel = pos - waistPivot;
  wRel = apexCrowdRotX(wRel, waistPitch * waistW);
  wRel = apexCrowdRotZ(wRel, waistRoll * waistW);
  wRel = apexCrowdRotY(wRel, waistYaw * waistW);
  pos = waistPivot + wRel;
  nrm = apexCrowdRotX(nrm, waistPitch * waistW);
  nrm = apexCrowdRotZ(nrm, waistRoll * waistW);
  nrm = apexCrowdRotY(nrm, waistYaw * waistW);

  if (isStanding > 0.5) {
    pos.y += hopWave * hopAmp + standReactY;
    pos.x += standShiftX;
  } else if (seatRise > 0.001) {
    pos.y += seatRise;
    pos.z -= seatRise * 0.14;
  }
  pos.y -= (1.0 - step(0.5, isStanding)) * panicDuck * 0.08 * waistW;

  outPos = pos;
  outNrm = normalize(nrm + vec3(0.0, 1e-5, 0.0));
}
`)
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
vec3 apexCrowdPos = position;
#ifdef USE_INSTANCING
  apexEvalCrowd(position, objectNormal, instanceMatrix, apexCrowdPos, objectNormal);
#endif`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
#ifdef USE_INSTANCING
  transformed = apexCrowdPos;
#endif`);

    if (atlasMode === "shirt") {
      vert = vert.replace("#include <uv_vertex>", `#include <uv_vertex>
#ifdef USE_COLOR
  vCrowdAO = color.r;
#else
  vCrowdAO = 1.0;
#endif
#if defined( USE_INSTANCING ) && defined( USE_MAP )
  bool isShortSleeve = (aCrowd.z < 1.5) || (aCrowd.z > 3.5 && aCrowd.z < 4.5);
  float apexShirtSlot = isShortSleeve
    ? (fract(aCrowd.x * 11.37) < 0.55 ? 0.0 : 2.0)
    : (fract(aCrowd.x * 11.37) < 0.55 ? 1.0 : 3.0);
  vec2 apexShirtUv = vec2((apexShirtSlot + clamp(uv.x, 0.015, 0.985)) * 0.25, clamp(uv.y, 0.004, 0.996));
  vMapUv = apexShirtUv;
  #ifdef USE_NORMALMAP
    vNormalMapUv = apexShirtUv;
  #endif
  #ifdef USE_ROUGHNESSMAP
    vRoughnessMapUv = apexShirtUv;
  #endif
#endif`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vCrowdAO;")
        .replace("#include <color_fragment>", `#if defined( USE_COLOR )
  float apexTintW = clamp(diffuseColor.a, 0.0, 1.0);
  vec3 apexTinted = diffuseColor.rgb * vColor;
  vec3 apexNeutral = diffuseColor.rgb * vCrowdAO;
  diffuseColor.rgb = mix(apexNeutral, apexTinted, apexTintW);
  diffuseColor.a = 1.0;
#else
  diffuseColor.a = 1.0;
#endif`);
    } else if (atlasMode === "flag") {
      vert = vert.replace("#include <uv_vertex>", `#include <uv_vertex>
vFlagIsCloth = step(5.5, aAnim.w);
#ifdef USE_COLOR
  vCrowdAO = color.r;
#else
  vCrowdAO = 1.0;
#endif
#if defined( USE_INSTANCING ) && defined( USE_MAP )
  float apexFlagQ = min(3.0, floor(fract(aCrowd.z + 0.01) * 4.0));
  float apexFlagCol = mod(apexFlagQ, 2.0);
  float apexFlagRow = floor(apexFlagQ * 0.5);
  vec2 apexFlagUv = vec2(
    (apexFlagCol + clamp(uv.x, 0.015, 0.985)) * 0.5,
    (apexFlagRow + clamp(uv.y, 0.015, 0.985)) * 0.5
  );
  vMapUv = apexFlagUv;
#endif`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vCrowdAO;\nvarying float vFlagIsCloth;")
        .replace("#include <color_fragment>", `#if defined( USE_COLOR )
  if (vFlagIsCloth < 0.5) {
    // Sleek dark carbon-graphite flagpole (#242830 in linear sRGB), ignoring team instanceColor
    diffuseColor.rgb = vec3(0.018, 0.021, 0.030);
    diffuseColor.a = 1.0;
  } else {
    float apexFlagTint = clamp(diffuseColor.a, 0.0, 1.0);
    vec3 apexFlagTinted = diffuseColor.rgb * vColor;
    vec3 apexFlagGraphic = diffuseColor.rgb * vCrowdAO;
    diffuseColor.rgb = mix(apexFlagGraphic, apexFlagTinted, apexFlagTint);
    diffuseColor.a = 1.0;
  }
#else
  diffuseColor.a = 1.0;
#endif`);
    }

    shader.vertexShader = vert;
  };
  return mat;
}

/** Build shared crowd textures, PBR materials, and sculpted geometry templates ONCE per circuit. */
function createCrowdAssets(windUniform, carPosUniform, crowdCheerUniform = null, crowdFlagPhaseUniform = null, flagModeUniform = null, reactionUniforms = null) {
  const react = reactionUniforms || createCrowdReactionUniforms();
  const fabric = createCrowdFabricTextures();
  const faceMap = createCrowdFaceTexture();
  const hairTex = createCrowdHairTextures();
  const flagMap = createCrowdFlagTexture();
  const uTime = windUniform || { value: 0 };
  const uCar = carPosUniform || { value: new THREE.Vector3(0, 0, 0) };
  const uCheer = crowdCheerUniform || { value: 0 };
  const uFlagPhase = crowdFlagPhaseUniform || uTime;
  const uFlagMode = flagModeUniform || { value: 0 };

  const seatMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.56,
    metalness: 0.05,
    vertexColors: true,
  });
  seatMat.customProgramCacheKey = () => "ApexCrowdSeat2026_v2";
  seatMat.onBeforeCompile = (shader) => {
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      cloudStrength: 0.62,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
  };

  const shirtMat = applyCrowdArticulatedShader(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: fabric.map,
    roughnessMap: fabric.roughnessMap,
    normalMap: fabric.normalMap,
    normalScale: new THREE.Vector2(0.15, 0.15),
    roughness: 1.0,
    metalness: 0.02,
    vertexColors: true,
  }), uTime, uCar, "ApexCrowdShirtArticulated2026_v5", { atlasMode: "shirt" }, uCheer, uFlagPhase, uFlagMode, react);

  const pantsMat = applyCrowdArticulatedShader(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    normalMap: fabric.pantsNormalMap,
    normalScale: new THREE.Vector2(0.16, 0.16),
    roughness: 0.88,
    metalness: 0.02,
    vertexColors: true,
  }), uTime, uCar, "ApexCrowdArticulated2026_v5", null, uCheer, uFlagPhase, uFlagMode, react);

  const skinMat = applyCrowdArticulatedShader(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: faceMap,
    roughness: 0.72,
    metalness: 0.0,
    vertexColors: true,
  }), uTime, uCar, "ApexCrowdArticulated2026_v5", null, uCheer, uFlagPhase, uFlagMode, react);

  const capMat = applyCrowdArticulatedShader(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.80,
    metalness: 0.02,
    vertexColors: true,
  }), uTime, uCar, "ApexCrowdArticulated2026_v5", null, uCheer, uFlagPhase, uFlagMode, react);

  const hairMat = applyCrowdArticulatedShader(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: hairTex.map,
    normalMap: hairTex.normalMap,
    normalScale: new THREE.Vector2(0.28, 0.28),
    roughness: 0.62,
    metalness: 0.04,
    vertexColors: true,
  }), uTime, uCar, "ApexCrowdHairArticulated2026_v5", null, uCheer, uFlagPhase, uFlagMode, react);

  const flagMat = applyCrowdArticulatedShader(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: flagMap,
    roughness: 0.84,
    metalness: 0.02,
    side: THREE.DoubleSide,
    vertexColors: true,
  }), uTime, uCar, "ApexCrowdFlagArticulated2026_v5", { atlasMode: "flag" }, uCheer, uFlagPhase, uFlagMode, react);

  const accessoryMat = applyCrowdArticulatedShader(new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.24,
    metalness: 0.26,
    vertexColors: true,
  }), uTime, uCar, "ApexCrowdArticulated2026_v5", null, uCheer, uFlagPhase, uFlagMode, react);

  const phoneScreenMat = applyCrowdArticulatedShader(new THREE.MeshStandardMaterial({
    color: 0x182536,
    emissive: 0x7ab8f2,
    emissiveIntensity: 0.78,
    roughness: 0.16,
    metalness: 0.08,
    vertexColors: true,
  }), uTime, uCar, "ApexCrowdArticulated2026_v5", null, uCheer, uFlagPhase, uFlagMode, react);

  const farMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.88,
    metalness: 0.02,
    vertexColors: true,
    side: THREE.DoubleSide,
  });
  farMat.customProgramCacheKey = () => "ApexCrowdFarArticulated2026_v4";
  farMat.onBeforeCompile = (shader) => {
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      cloudStrength: 0.62,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
    shader.uniforms.uWindTime = uTime;
    shader.uniforms.uCarPos = uCar;
    shader.uniforms.uCrowdCheer = uCheer;
    shader.uniforms.uCrowdFlagPhase = uFlagPhase;
    shader.uniforms.uCrowdShock = react.uCrowdShock;
    shader.uniforms.uCrowdPanic = react.uCrowdPanic;
    shader.uniforms.uCrowdPanicAmt = react.uCrowdPanicAmt;
    shader.uniforms.uCrowdWave = react.uCrowdWave;
    shader.uniforms.uCrowdWaveAxis = react.uCrowdWaveAxis;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
uniform float uWindTime;
uniform vec3 uCarPos;
uniform float uCrowdCheer;
uniform float uCrowdFlagPhase;
uniform float uCrowdShock;
uniform vec4 uCrowdPanic;
uniform float uCrowdPanicAmt;
uniform vec4 uCrowdWave;
uniform vec4 uCrowdWaveAxis;
attribute float aFarMask;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
vec3 farWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
float fSeed = fract(sin(dot(floor(position.xz * 1.5), vec2(12.9898, 78.233))) * 43758.5453);
float fCarNear = 1.0 - smoothstep(14.0, 62.0, length(farWPos.xz - uCarPos.xz));
float fPhase = uCrowdFlagPhase * (0.95 + fSeed * 0.45) + fSeed * 40.0 + position.x * 0.22;
float fWave = max(0.0, sin(fPhase));
transformed.y += fWave * (0.005 + 0.036 * fCarNear + 0.058 * uCrowdCheer) * aFarMask;
transformed.x += sin(fPhase * 0.72 + fSeed * 19.0) * (0.004 + 0.018 * fCarNear + 0.028 * uCrowdCheer) * aFarMask;
// Living-crowd: Mexican wave crest lifts distant silhouettes, crash panic zone ducks them, gasp jolts them.
float fPanicR = max(uCrowdPanic.w, 0.01);
float fPanic = clamp(uCrowdPanicAmt, 0.0, 1.5) * (1.0 - smoothstep(fPanicR * 0.35, fPanicR, length(farWPos - uCrowdPanic.xyz)));
vec2 fWaveRel = farWPos.xz - uCrowdWaveAxis.xy;
float fAlong = dot(fWaveRel, uCrowdWaveAxis.zw);
float fLat = dot(fWaveRel, vec2(-uCrowdWaveAxis.w, uCrowdWaveAxis.z));
float fWaveMask = step(abs(fAlong), uCrowdWave.z + 1.0) * step(-2.0, fLat) * step(fLat, 12.0);
float fWaveD = (fAlong - uCrowdWave.x) / max(uCrowdWave.w, 0.5);
float fWaveLift = clamp(uCrowdWave.y, 0.0, 1.0) * fWaveMask * exp(-(fWaveD * fWaveD));
transformed.y += (fWaveLift * 0.34 - min(fPanic, 1.0) * 0.16 + clamp(uCrowdShock, 0.0, 1.2) * 0.02) * aFarMask;`);
  };

  return {
    mats: { seatMat, pantsMat, shirtMat, skinMat, capMat, hairMat, flagMat, accessoryMat, phoneScreenMat, farMat },
    geos: {
      seat: buildCrowdSeatGeo(),
      lower: buildCrowdLowerBodyGeos(),
      poses: buildCrowdPoseGeos(),
      headwear: buildCrowdHeadwearGeos(),
      flag: buildCrowdFlagGeo(),
      phone: buildCrowdPhoneGeos(),
      acc: buildCrowdAccessoryGeos(),
    },
  };
}

/** Share vertex attribute buffers from a sculpted crowd template and attach per-batch aCrowd InstancedBufferAttribute. */
function instantiateCrowdGeo(template, crowdData) {
  const g = new THREE.BufferGeometry();
  for (const key in template.attributes) {
    g.setAttribute(key, template.attributes[key]);
  }
  if (template.index) g.setIndex(template.index);
  if (crowdData) {
    g.setAttribute("aCrowd", new THREE.InstancedBufferAttribute(crowdData, 4));
  }
  g.computeBoundingSphere();
  return g;
}

// Sculpted, anatomically proportioned motorsport grandstand crowd with 6 authentic poses,
// textured PBR wardrobe, GPU car-tracking head rotation, passing-car stadium wave & flashes.
function seatCrowd(stand, length, tiers, rise, depth, seed, windUniform = null, isMain = false, carPosUniform = null, crowdAssets = null) {
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const pick = (a) => a[Math.floor(random() * a.length)];

  // Curated realistic motorsport crowd palette (rich team colors + paddock neutrals, zero plastic neon!)
  const shirts = [
    0xb82420, 0x8c211e, 0xd96424, 0x1e3046, 0x24528a, 0x5e7d94, 0x1f4739,
    0x255b5a, 0xc9962c, 0xdedad0, 0xb4bcc4, 0x2c3038, 0x1e222a, 0x8d8578,
  ];
  const pantsPal = [0x273549, 0x42566d, 0x242830, 0x252d3a, 0x8c7d65, 0x43493a, 0x1c1f24];
  const skinPal = [0xe8c3a3, 0xd9ad88, 0xc7956f, 0xb07855, 0x8f5b3d, 0x6f422b, 0x553220];
  const hairPal = [0x1b1817, 0x2e221b, 0x4a3324, 0x6d4b32, 0x9c7a4d, 0x7a3d24, 0x9b9994];
  const capPal = [0xb82420, 0x1e3046, 0xd96424, 0x1f4739, 0x262a32, 0xdad6cc, 0x24528a, 0xc9962c];
  const flagPal = [0xd62822, 0x1d5cb8, 0xe86c1e, 0xebb424, 0x1e8a52, 0xf0f4f8, 0x222832];
  const headsetPal = [0xd42c24, 0x1f5cb4, 0xe8701e, 0x20252d, 0xd8a822];

  const assets = crowdAssets || createCrowdAssets(windUniform, carPosUniform);
  const { mats, geos } = assets;

  const columns = Math.floor((length - 1.2) / 0.635);
  const people = [];
  const seats = [];
  const emptySeats = []; // {x, row}: where CrowdLife's late arrivals can sit
  const detail = buildingDetails(stand);
  const steel = 0xa3abb1;

  // Intermediate treads and rails mark clear access to the back row.
  for (let col = 5; col < columns - 1; col += 18) {
    const x = (col + 1 - columns / 2) * 0.635;
    for (let row = 0; row < tiers; row++) {
      const y = (row + 1) * rise, z = row * depth;
      if (row > 0) {
        detail.block(x, y - 0.23, z - 0.25, 1.19, 0.076, 0.52, 0x707778);
        detail.block(x, y - 0.21, z - 0.49, 1.16, 0.039, 0.038, 0xcbb88b);
      }
      detail.block(x, y + 0.015, z + 0.018, 1.16, 0.035, 0.06, 0xdbc995);
      for (const side of [-1, 1]) detail.beam(x + 0.55 * side, y, z, x + 0.55 * side, y + 0.93, z, 0.026, steel);
    }
    for (const side of [-1, 1]) {
      const sideX = x + 0.55 * side;
      detail.beam(sideX, rise + 0.93, 0, sideX, tiers * rise + 0.93, (tiers - 1) * depth, 0.038, steel);
    }
  }

  // Generate spectators with organic team-fan clusters & excited standing pockets!
  for (let i = 0; i < tiers; i++) {
    let prevShirt = null;
    let prevStanding = false;
    const rowSeatColor = i % 4 === 0 ? 0x962e29 : (i % 4 === 2 ? 0x42505e : 0x2e3b48);
    for (let j = 0; j < columns; j++) {
      if (j % 18 === 5 || j % 18 === 6) {
        prevShirt = null;
        prevStanding = false;
        continue;
      }
      const x = (j + 0.5 - columns / 2) * 0.635;
      const y = (i + 1) * rise;
      const z = (i + 0.56) * depth;
      seats.push({ x, y, z, seat: rowSeatColor });

      if (random() < 0.14) {
        emptySeats.push({ x, row: i });
        prevShirt = null;
        prevStanding = false;
        continue;
      }

      // 6 authentic motorsport poses (~36.5% attentive, ~20.5% clapping, ~14% filmer, ~12.5% fist-pump, ~11% V-cheer, ~5.5% flag)
      // ~24% standing overall; Pose 5 flaggers strictly stand on tiers >= 1 so front row (i === 0) stays unobstructed!
      const standBoost = prevStanding ? 0.05 : 0.0;
      const rPose = random();
      let pose;
      let standing;
      if (rPose < 0.365 - standBoost * 0.4) {
        pose = 0; standing = false;
      } else if (rPose < 0.570 - standBoost * 0.3) {
        pose = 1; standing = false;
      } else if (rPose < 0.710 - standBoost * 0.2) {
        pose = 2; standing = random() < (0.14 + standBoost);
      } else if (rPose < 0.835) {
        pose = 3; standing = random() < (0.86 + standBoost);
      } else if (rPose < 0.945 || i === 0) {
        pose = 4; standing = random() < (0.88 + standBoost);
      } else {
        pose = 5; standing = true;
      }

      // 4 headwear/hair styles: 0=forward cap (~32%), 1=bucket hat (~12%), 2=short hair (~34%), 3=layered/ponytail (~22%)
      const rHead = random();
      const headStyle = rHead < 0.32 ? 0 : rHead < 0.44 ? 1 : rHead < 0.78 ? 2 : 3;
      const hasEyewear = random() < 0.18;
      const hasHeadset = headStyle >= 2 && random() < 0.16;

      // Subtle 2-3 friend team-color clustering
      const shirt = (prevShirt !== null && random() < 0.26) ? prevShirt : pick(shirts);
      const cap = headStyle < 2
        ? (random() < 0.38 ? shirt : pick(capPal))
        : pick(hairPal);

      const scale = 0.92 + random() * 0.16;
      const px = x + (random() - 0.5) * 0.06;
      const pz = (standing ? z - 0.29 : z) + (random() - 0.5) * 0.04;
      const angle = (random() - 0.5) * (standing ? 0.38 : 0.22);

      people.push({
        x: px,
        y,
        z: pz,
        scale,
        angle,
        standing,
        upperY: standing ? 0.34 * scale : 0,
        pose,
        headStyle,
        hasEyewear,
        hasHeadset,
        seedVal: random(),
        phaseVal: random(),
        pants: pick(pantsPal),
        shirt,
        skin: pick(skinPal),
        cap,
        flagColor: pick(flagPal),
        headsetColor: pick(headsetPal),
      });

      prevShirt = shirt;
      prevStanding = standing;
    }
  }

  const tint = new THREE.Color();
  const dummy = new THREE.Object3D();
  const near = new THREE.Group();

  // Helper to instantiate an articulated crowd InstancedMesh batch with finite boundingSphere
  function addCrowdBatch(name, templateGeo, material, list, colorGetter, isUpper, skipShadow = false, poseGetter = null) {
    if (!list.length) return null;
    const crowdData = new Float32Array(list.length * 4);
    for (let k = 0; k < list.length; k++) {
      const p = list[k];
      crowdData[k * 4] = p.seedVal;
      crowdData[k * 4 + 1] = p.standing ? 1.0 : 0.0;
      crowdData[k * 4 + 2] = poseGetter ? poseGetter(p) : p.pose;
      crowdData[k * 4 + 3] = p.phaseVal;
    }
    const geo = instantiateCrowdGeo(templateGeo, crowdData);
    const batch = new THREE.InstancedMesh(geo, material, list.length);
    batch.name = name;
    batch.userData.skipProbe = true;
    if (skipShadow) {
      batch.castShadow = false;
      batch.userData.skipShadowCast = true;
    }
    batch.receiveShadow = true;

    for (let k = 0; k < list.length; k++) {
      const p = list[k];
      dummy.position.set(p.x, p.y + (isUpper ? p.upperY : 0), p.z);
      dummy.rotation.set(0, p.angle, 0);
      dummy.scale.setScalar(p.scale);
      dummy.updateMatrix();
      batch.setMatrixAt(k, dummy.matrix);
      batch.setColorAt(k, tint.setHex(colorGetter(p)));
    }
    batch.instanceMatrix.needsUpdate = true;
    if (batch.instanceColor) batch.instanceColor.needsUpdate = true;
    batch.computeBoundingSphere();
    near.add(batch);
    return batch;
  }

  // 1. Sculpted stadium bucket seats (static InstancedMesh)
  if (seats.length) {
    const seatBatch = new THREE.InstancedMesh(geos.seat, mats.seatMat, seats.length);
    seatBatch.name = "Crowd stadium seats";
    seatBatch.castShadow = false;
    seatBatch.userData.skipShadowCast = true;
    seatBatch.userData.skipProbe = true;
    seatBatch.receiveShadow = true;
    for (let k = 0; k < seats.length; k++) {
      const s = seats[k];
      dummy.position.set(s.x, s.y, s.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      seatBatch.setMatrixAt(k, dummy.matrix);
      seatBatch.setColorAt(k, tint.setHex(s.seat));
    }
    seatBatch.instanceMatrix.needsUpdate = true;
    if (seatBatch.instanceColor) seatBatch.instanceColor.needsUpdate = true;
    seatBatch.computeBoundingSphere();
    near.add(seatBatch);
  }

  // 2. Sculpted seated & standing lower bodies (trousers + knees + calves + sneakers on deck)
  addCrowdBatch("Crowd lower body (seated)", geos.lower.seated, mats.pantsMat, people.filter((p) => !p.standing), (p) => p.pants, false, true);
  addCrowdBatch("Crowd lower body (standing)", geos.lower.standing, mats.pantsMat, people.filter((p) => p.standing), (p) => p.pants, false, true);

  // 3. Sculpted upper torsos + sleeves (textured motorsport jerseys/jackets) & anatomical heads/necks/hands (skin)
  // Seated under shaded roofed grandstands — opt out of directional shadow map to save ~193K shadow tris/frame with zero visual loss.
  for (let variant = 0; variant < 6; variant++) {
    const subset = people.filter((p) => p.pose === variant);
    if (!subset.length) continue;
    addCrowdBatch(`Crowd torso pose ${variant}`, geos.poses[variant].shirt, mats.shirtMat, subset, (p) => p.shirt, true, true);
    addCrowdBatch(`Crowd head & hands pose ${variant}`, geos.poses[variant].skin, mats.skinMat, subset, (p) => p.skin, true, true);
  }

  // 4. Diverse sculpted hairstyles & headwear (caps & bucket hats use capMat; cropped & layered hair use anisotropic hairMat)
  const headwearNames = ["Crowd baseball caps", "Crowd bucket hats", "Crowd short hair", "Crowd layered hair"];
  for (let hs = 0; hs < 4; hs++) {
    const subset = people.filter((p) => p.headStyle === hs);
    addCrowdBatch(headwearNames[hs], geos.headwear[hs], hs < 2 ? mats.capMat : mats.hairMat, subset, (p) => p.cap, true, true);
  }

  // 5. Authentic motorsport props (waving team flags, tracking smartphones, sunglasses & ear-defender headsets)
  // Stratify flag atlas quadrants along grandstand X so Q0/Q1/Q2/Q3 all appear evenly in every close-up framing!
  const flaggers = people.filter((p) => p.pose === 5);
  const flagOrder = flaggers.map((_, idx) => idx).sort((a, b) => flaggers[a].x - flaggers[b].x);
  for (let rank = 0; rank < flagOrder.length; rank++) {
    flaggers[flagOrder[rank]].flagQuad = (rank * 3 + 1) & 3;
  }
  addCrowdBatch("Crowd team flags", geos.flag, mats.flagMat, flaggers, (p) => p.flagColor, true, true, (p) => 5.0 + (p.flagQuad ?? 0) * 0.25);

  const filmers = people.filter((p) => p.pose === 2);
  addCrowdBatch("Crowd smartphones", geos.phone.body, mats.accessoryMat, filmers, () => 0xffffff, true, true);
  addCrowdBatch("Crowd smartphone screens", geos.phone.screen, mats.phoneScreenMat, filmers, () => 0xffffff, true, true);

  addCrowdBatch("Crowd eyewear", geos.acc.eyewear, mats.accessoryMat, people.filter((p) => p.hasEyewear), () => 0xffffff, true, true);
  addCrowdBatch("Crowd headsets", geos.acc.headset, mats.accessoryMat, people.filter((p) => p.hasHeadset), (p) => p.headsetColor, true, true);

  // 6. Upgraded Far LOD (74..285 m): matches seated & standing silhouettes, raised cheering arms, waving flags & car wave!
  const positions = [];
  const tints = [];
  const farMasks = [];
  const crowdColour = new THREE.Color();
  function silhouette(p, lo, hi, width, top, colour, offset, maskLo, maskHi) {
    const sc = p.scale;
    const x = p.x;
    const z = p.z + offset;
    const y = p.y + lo * sc;
    const Y = p.y + hi * sc;
    const w0 = width * sc;
    const w1 = top * sc;
    positions.push(
      x - w0, y, z, x - w1, Y, z, x + w0, y, z,
      x - w1, Y, z, x + w1, Y, z, x + w0, y, z,
    );
    crowdColour.setHex(colour);
    for (let i = 0; i < 6; i++) tints.push(crowdColour.r, crowdColour.g, crowdColour.b);
    farMasks.push(maskLo, maskHi, maskLo, maskHi, maskHi, maskLo);
  }
  for (const p of people) {
    const uy = p.standing ? 0.34 : 0.0;
    silhouette(p, 0.04, 0.56 + uy, 0.165, 0.185, p.pants, p.standing ? -0.02 : -0.22, 0.0, 0.18);
    silhouette(p, 0.50 + uy, 1.05 + uy, 0.180, 0.235, p.shirt, -0.02, 0.22, 0.85);
    silhouette(p, 1.04 + uy, 1.28 + uy, 0.072, 0.082, p.skin, -0.03, 0.88, 1.0);
    silhouette(p, 1.24 + uy, 1.35 + uy, 0.095, 0.076, p.cap, -0.03, 0.95, 1.0);
    // Raised arms & waving flags remain readable even at far range so LOD transitions never pop!
    if (p.pose === 3 || p.pose === 4) {
      silhouette(p, 1.02 + uy, 1.40 + uy, 0.28, 0.36, p.shirt, -0.06, 0.90, 1.25);
    } else if (p.pose === 5) {
      silhouette(p, 1.78 + uy, 2.22 + uy, 0.26, 0.30, p.flagColor, -0.18, 1.15, 1.45);
    }
  }
  const farGeo = new THREE.BufferGeometry();
  farGeo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  farGeo.setAttribute("color", new THREE.Float32BufferAttribute(tints, 3));
  farGeo.setAttribute("aFarMask", new THREE.Float32BufferAttribute(farMasks, 1));
  farGeo.computeVertexNormals();
  farGeo.computeBoundingSphere();

  const far = new THREE.Mesh(farGeo, mats.farMat);
  far.name = "Crowd far silhouettes";
  far.castShadow = false;
  far.userData.skipShadowCast = true;
  far.receiveShadow = true;

  const lod = new THREE.LOD();
  lod.name = "Spectators";
  lod.addLevel(near, 0);
  lod.addLevel(far, 74, 0.09);
  lod.addLevel(new THREE.Group(), 285, 0.1);
  stand.add(lod);

  // 7. Occasional warm HDR stadium camera flashes along the main grandstand (100% GPU driven!)
  if (isMain && windUniform && people.length > 8) {
    const flashSources = filmers.length >= 12 ? filmers : people;
    const flashCount = Math.min(54, Math.max(16, Math.floor(people.length / 8)));
    const flashGeo = new THREE.PlaneGeometry(0.44, 0.44);
    const flashMat = new THREE.ShaderMaterial({
      uniforms: { uTime: windUniform },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying float vPulse;
        uniform float uTime;
        void main() {
          vUv = uv;
          #ifdef USE_INSTANCING
            float h1 = fract(sin(dot(instanceMatrix[3].xyz, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
            float h2 = fract(sin(dot(instanceMatrix[3].xyz, vec3(39.346, 11.135, 83.155))) * 24634.6345);
            float period = 4.8 + h1 * 6.8;
            float phase = mod(uTime + h2 * period, period);
            float pulse = exp(-phase * 26.0) * smoothstep(0.0, 0.018, phase);
            vPulse = pulse;
            vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position * (0.45 + 0.85 * pulse), 1.0);
          #else
            vPulse = 0.0;
            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          #endif
          gl_Position = projectionMatrix * mvPosition;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying float vPulse;
        void main() {
          if (vPulse < 0.03) discard;
          vec2 p = vUv * 2.0 - 1.0;
          float r = length(p);
          float core = exp(-r * r * 14.0);
          float star = exp(-abs(p.x) * 16.0 - abs(p.y) * 2.6) + exp(-abs(p.y) * 16.0 - abs(p.x) * 2.6);
          float shape = clamp(core + star * 0.42, 0.0, 1.4) * (1.0 - smoothstep(0.15, 1.0, r));
          float a = shape * vPulse;
          if (a < 0.01) discard;
          vec3 col = vec3(5.6, 4.7, 3.1) * a;
          gl_FragColor = vec4(col, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const flashes = new THREE.InstancedMesh(flashGeo, flashMat, flashCount);
    flashes.name = "Stadium camera flashes";
    flashes.castShadow = false;
    flashes.userData.skipShadowCast = true;
    const fm = new THREE.Matrix4();
    const fq = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
    const fs = new THREE.Vector3(1, 1, 1);
    const fp = new THREE.Vector3();
    for (let k = 0; k < flashCount; k++) {
      const sp = flashSources[Math.floor((k + 0.5) * flashSources.length / flashCount) % flashSources.length];
      fp.set(sp.x, sp.y + sp.upperY + 1.10 * sp.scale, sp.z - 0.38);
      fm.compose(fp, fq, fs);
      flashes.setMatrixAt(k, fm);
    }
    flashes.instanceMatrix.needsUpdate = true;
    flashes.computeBoundingSphere();
    stand.add(flashes);
  }
  detail.build("Terrace stair nosings and balustrades");
  return emptySeats;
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
      gr.addColorStop(0.55, "#fff4d8");
      gr.addColorStop(1, "#4a4338");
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
    // Crisp FIA/motorsport horizontal racing band & hoist sleeve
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

/** 256×128 FAA/FIA international orange-and-white 5-band pit-lane windsock fabric texture. */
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
function catchFenceTexture() {
  const N = 256;
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d");
  const img = g.createImageData(N, N);
  const d = img.data;
  const freq = 4; // 4 crisp diamond cells per tile
  for (let y = 0; y < N; y++) {
    const v = (y / N) * freq;
    for (let x = 0; x < N; x++) {
      const u = (x / N) * freq;
      const d1 = Math.abs(((u + v) % 1 + 1) % 1 - 0.5);
      const d2 = Math.abs(((u - v) % 1 + 1) % 1 - 0.5);
      const dist = Math.min(d1, d2);
      const wireW = 0.068;
      const edge = Math.max(0, Math.min(1, (wireW - dist) / 0.026));
      const highlight = Math.max(0, 1 - dist / 0.032);
      const twist = 0.84 + 0.16 * Math.sin((u + v) * Math.PI * 6);
      const lum = Math.round((152 + 86 * highlight) * twist);
      const o = (y * N + x) * 4;
      d[o] = Math.min(255, lum);
      d[o + 1] = Math.min(255, Math.round(lum * 1.02));
      d[o + 2] = Math.min(255, Math.round(lum * 1.06));
      d[o + 3] = Math.round(edge * 255);
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16;
  return tex;
}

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

/** Shared metallic silver-steel diamond chain-link catch-fence material with band-limited AA & clean range fade. */
function createCatchFenceMaterial(panelHeight = 2.56, fenceRipple = null) {
  const cfTex = catchFenceTexture();
  const cfMat = new THREE.MeshStandardMaterial({
    color: 0xd0d9e4,
    map: cfTex,
    metalness: 0.62,
    roughness: 0.36,
    envMapIntensity: 1.10,
    alphaTest: 0.02,
    alphaToCoverage: false,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  cfMat.userData.allowTransparentAtmo = true;
  cfMat.customProgramCacheKey = () => "ApexCatchFenceMesh2026_v3";
  cfMat.onBeforeCompile = (shader) => {
    shader.uniforms.uFenceHeight = { value: panelHeight };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uFenceHeight;\nvarying vec2 vFenceUv;")
      .replace("#include <begin_vertex>", `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          float cfLen = length(instanceMatrix[0].xyz);
          vFenceUv = vec2(uv.x * cfLen * 3.2, uv.y * uFenceHeight * 3.2);
        #else
          vFenceUv = uv * vec2(12.0, uFenceHeight * 3.2);
        #endif
        #ifdef USE_MAP
          vMapUv = vFenceUv * 0.25;
        #endif
      `);
    applyFenceRippleShader(shader, fenceRipple, 1.45);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vFenceUv;")
      .replace("#include <map_fragment>", `
        #include <map_fragment>
        // Band-limited analytic fwidth-AA diamond chain-link weave (zero A2C black-pepper moire at distance!)
        vec2 fw = max(fwidth(vFenceUv), vec2(0.004));
        float cfCellPx = max(fw.x, fw.y);
        float fDiag1 = abs(fract(vFenceUv.x + vFenceUv.y) - 0.5);
        float fDiag2 = abs(fract(vFenceUv.x - vFenceUv.y) - 0.5);
        float fDist = min(fDiag1, fDiag2);
        float aaWidth = clamp(cfCellPx * 1.15, 0.015, 0.16);
        float wireMask = 1.0 - smoothstep(0.055, 0.055 + aaWidth, fDist);
        float cfDist = length(vViewPosition);
        // Smoothly cross-fade high-frequency lattice into band-limited translucent metallic haze beyond 35 m
        float cfNyquist = smoothstep(0.09, 0.34, cfCellPx);
        float cfNearAlpha = max(diffuseColor.a * 0.85, wireMask);
        float cfBandAlpha = mix(cfNearAlpha, 0.22, cfNyquist);
        float cfFarFade = 1.0 - smoothstep(35.0, 130.0, cfDist);
        float cfDistAtten = mix(1.0, 0.32, smoothstep(35.0, 88.0, cfDist));
        diffuseColor.a = cfBandAlpha * cfDistAtten * cfFarFade;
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
  return cfMat;
}

/** 128×256 flexible fluorescent orange/yellow FIA corner-cut apex bollard texture with retro-reflective rings. */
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
      g.fillStyle = palette[i % palette.length];
      g.fillRect(i * gw, 0, gw + 1, h);
      g.fillStyle = "rgba(0,0,0,0.16)";
      g.fillRect(i * gw, 0, 1.5, h);
    }
    // Crisp equatorial contrast band
    g.fillStyle = palette[palette.length - 1];
    g.fillRect(0, Math.round(h * 0.42), w, Math.round(h * 0.14));
    g.fillStyle = "rgba(255,255,255,0.88)";
    g.fillRect(0, Math.round(h * 0.40), w, 5);
    g.fillRect(0, Math.round(h * 0.56), w, 5);
  });
}

/** 512×512 procedural raked FIA gravel-trap pebble albedo + Sobel normal + wet-reactive roughness map. */
function gravelTrapPBRMaps() {
  const N = 512;
  const mask = N - 1;
  const height = new Float32Array(N * N);
  const cMap = document.createElement("canvas");
  cMap.width = cMap.height = N;
  const gMap = cMap.getContext("2d");
  const img = gMap.createImageData(N, N);
  const d = img.data;

  const cRough = document.createElement("canvas");
  cRough.width = cRough.height = N;
  const gRough = cRough.getContext("2d");
  const imgRough = gRough.createImageData(N, N);
  const dRough = imgRough.data;

  let s = 0x6c8e9a31;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  // Base longitudinal FIA raked gravel trap ribs (12 subtle asymmetric parallel furrows per tile)
  const rakeProfile = new Float32Array(N);
  for (let y = 0; y < N; y++) {
    const phi = (y / N) * Math.PI * 24;
    const rib = Math.sin(phi) * 0.11 + Math.sin(phi * 2.0 + 0.35) * 0.028;
    rakeProfile[y] = rib;
    const row = y * N;
    for (let x = 0; x < N; x++) {
      height[row + x] = 0.44 + rib + (rnd() - 0.5) * 0.20;
    }
  }
  // Scatter multi-scale rounded river-stone gravel pebbles into 512² heightfield
  const stoneTint = new Float32Array(N * N);
  const pebbleCrown = new Float32Array(N * N);
  for (let k = 0; k < 11800; k++) {
    const cx = (rnd() * N) | 0;
    const cy = (rnd() * N) | 0;
    const r = 1 + ((rnd() * 3.1) | 0);
    const hVal = 0.24 + rnd() * 0.26;
    const tint = (rnd() - 0.5) * 0.58;
    const rInv = 1 / ((r + 0.45) * (r + 0.45));
    for (let dy = -r; dy <= r; dy++) {
      const py = ((cy + dy) & mask) * N;
      for (let dx = -r; dx <= r; dx++) {
        const d2 = (dx * dx + dy * dy) * rInv;
        if (d2 > 1) continue;
        const dome = 1 - d2;
        const idx = py + ((cx + dx) & mask);
        height[idx] += hVal * dome;
        stoneTint[idx] = tint;
        if (dome > pebbleCrown[idx]) pebbleCrown[idx] = dome;
      }
    }
  }
  for (let y = 0; y < N; y++) {
    const rib = rakeProfile[y];
    const rakeShade = 1 + rib * 0.48;
    const row = y * N;
    for (let x = 0; x < N; x++) {
      const idx = row + x;
      const h = height[idx];
      const t = stoneTint[idx];
      const crown = pebbleCrown[idx];
      const lum = (138 + (h - 0.5) * 58 + t * 44) * rakeShade;
      const o = idx * 4;
      d[o]     = Math.max(40, Math.min(232, Math.round(lum * 1.07)));
      d[o + 1] = Math.max(38, Math.min(222, Math.round(lum * 0.99)));
      d[o + 2] = Math.max(32, Math.min(206, Math.round(lum * 0.82)));
      d[o + 3] = 255;

      // Roughness map: rounded river-stone crowns ~0.81, gritty raked trough pockets ~0.97
      const rVal = 0.965 - crown * 0.145 - Math.max(0, rib) * 0.08 + (rnd() - 0.5) * 0.03;
      const rByte = Math.max(188, Math.min(252, Math.round(rVal * 255)));
      dRough[o] = dRough[o + 1] = dRough[o + 2] = rByte;
      dRough[o + 3] = 255;
    }
  }
  gMap.putImageData(img, 0, 0);
  gRough.putImageData(imgRough, 0, 0);
  const cNorm = sobelNormalCanvas(height, N, N, 1.55);
  const setup = (canvas, srgb) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return {
    map: setup(cMap, true),
    normalMap: setup(cNorm, false),
    roughnessMap: setup(cRough, false),
  };
}

/** 512×256 weathered precast FIA concrete pit/straight wall albedo + normal map. */
function concreteWallPBRMaps() {
  const W = 512, H = 256;
  const height = new Float32Array(W * H);
  const cMap = document.createElement("canvas");
  cMap.width = W; cMap.height = H;
  const g = cMap.getContext("2d");
  const img = g.createImageData(W, H);
  const d = img.data;
  let s = 0x89abcdef;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  for (let y = 0; y < H; y++) {
    const v = y / H;
    // Lower damp/dirt splash + bumper-height tire rub zone
    const dirtGrad = Math.pow(v, 2.2) * 26;
    const rubBand = Math.exp(-Math.pow((v - 0.58) / 0.14, 2));
    for (let x = 0; x < W; x++) {
      // Precast concrete panel vertical joints every 128px
      const joint = (x & 127) < 3 ? 1 : 0;
      const grain = (rnd() - 0.5) * 18;
      const streak = Math.sin(x * 0.08 + y * 0.015) * 6;
      height[y * W + x] = 0.5 + grain * 0.012 - joint * 0.35;
      let lum = 132 + grain + streak - dirtGrad - joint * 42;
      // Tire rub darkening along bumper height
      const rub = rubBand * Math.max(0, Math.sin(x * 0.045) * 0.5 + 0.35) * 24;
      lum -= rub;
      const o = (y * W + x) * 4;
      d[o]     = Math.max(24, Math.min(220, lum | 0));
      d[o + 1] = Math.max(25, Math.min(222, (lum + 2) | 0));
      d[o + 2] = Math.max(28, Math.min(226, (lum + 5) | 0));
      d[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);

  // Crisp subtle FIA top safety stripe (red & white alternating)
  for (let k = 0; k < 8; k++) {
    g.fillStyle = k % 2 === 0 ? "rgba(205,40,34,0.82)" : "rgba(232,236,242,0.82)";
    g.fillRect(k * 64, 8, 64, 16);
  }
  const cNorm = sobelNormalCanvas(height, W, H, 1.2);
  const setup = (canvas, srgb) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: setup(cMap, true), normalMap: setup(cNorm, false) };
}

/** 256×128 brushed galvanized steel PBR suite (albedo + Sobel normal + roughness) for corrugated Armco. */
function galvanizedMetalPBRMaps() {
  const W = 256, H = 128;
  const height = new Float32Array(W * H);
  const cMap = document.createElement("canvas");
  cMap.width = W; cMap.height = H;
  const gMap = cMap.getContext("2d");
  const imgMap = gMap.createImageData(W, H);
  const dMap = imgMap.data;

  const cRough = document.createElement("canvas");
  cRough.width = W; cRough.height = H;
  const gRough = cRough.getContext("2d");
  const imgRough = gRough.createImageData(W, H);
  const dRough = imgRough.data;

  // Periodic Voronoi-like zinc crystal spangle cells (32×16 grid)
  let s = 0x55aa55aa;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);
  const CW = 32, CH = 16;
  const cellVal = new Float32Array(CW * CH);
  const cellTilt = new Float32Array(CW * CH);
  for (let i = 0; i < CW * CH; i++) {
    cellVal[i] = rnd() - 0.5;
    cellTilt[i] = rnd() - 0.5;
  }

  for (let y = 0; y < H; y++) {
    const streak = (rnd() - 0.5) * 12;
    const rollWave = Math.sin((y / H) * Math.PI * 10) * 0.04;
    const cy = (y >> 3) & (CH - 1);
    for (let x = 0; x < W; x++) {
      const cx = (x >> 3) & (CW - 1);
      const cellIdx = cy * CW + cx;
      const spangle = cellVal[cellIdx];
      const spangleTilt = cellTilt[cellIdx];
      // Subtle diagonal crystal facet modulation
      const localX = ((x & 7) - 3.5) / 4;
      const localY = ((y & 7) - 3.5) / 4;
      const facetH = spangle * 0.14 + (localX * spangleTilt - localY * spangle) * 0.06;
      const micro = (rnd() - 0.5) * 0.05;
      // Lap-joint step at x = 128
      const lapStep = x < 128 ? 0.08 : -0.06;
      const lapSeam = (x === 127 || x === 128) ? -0.32 : 0;
      const idx = y * W + x;
      height[idx] = 0.5 + facetH + rollWave + micro + lapStep + lapSeam;

      const v = Math.max(112, Math.min(214, Math.round(166 + streak + spangle * 24 + (rnd() - 0.5) * 14)));
      const o = idx * 4;
      dMap[o] = v - 3; dMap[o + 1] = v; dMap[o + 2] = v + 5; dMap[o + 3] = 255;

      // Roughness: weathered galvanized zinc ([150..235], base ~186) — realistic matte-satin steel, NEVER radioactive chrome!
      const rVal = Math.max(150, Math.min(235, Math.round(186 - spangle * 28 + (lapSeam < 0 ? 36 : 0) + (rnd() - 0.5) * 16)));
      dRough[o] = dRough[o + 1] = dRough[o + 2] = rVal;
      dRough[o + 3] = 255;
    }
  }

  // Stamp raised carriage bolt heads into heightfield & roughness before Sobel normal
  const bolts = [
    [123, 26], [135, 26], [123, 102], [135, 102],
    [60, 64], [196, 64],
  ];
  for (const [bx, by] of bolts) {
    for (let dy = -6; dy <= 6; dy++) {
      const py = (by + dy + H) & (H - 1);
      for (let dx = -3; dx <= 3; dx++) {
        const px = (bx + dx + W) & (W - 1);
        const r2 = (dx * dx) / 7.5 + (dy * dy) / 26.0;
        if (r2 > 1.0) continue;
        const dome = Math.sqrt(1 - r2);
        const idx = py * W + px;
        height[idx] += dome * 0.42;
        const o = idx * 4;
        const rb = Math.max(150, Math.min(235, Math.round(174 - dome * 22)));
        dRough[o] = dRough[o + 1] = dRough[o + 2] = rb;
      }
    }
  }

  gMap.putImageData(imgMap, 0, 0);
  gRough.putImageData(imgRough, 0, 0);

  // One lap joint and two rows of fasteners per pressed steel panel.
  gMap.fillStyle = "rgba(38,44,52,0.52)";
  gMap.fillRect(128, 0, 2, H);
  gMap.fillStyle = "rgba(255,255,255,0.46)";
  gMap.fillRect(126, 0, 2, H);
  for (const [bx, by] of bolts) {
    gMap.fillStyle = "#525a65";
    gMap.beginPath(); gMap.ellipse(bx, by, 2.0, 4.6, 0, 0, Math.PI * 2); gMap.fill();
    gMap.fillStyle = "#dce1e6";
    gMap.beginPath(); gMap.ellipse(bx, by - 1.1, 1.3, 2.9, 0, 0, Math.PI * 2); gMap.fill();
  }
  const cNorm = sobelNormalCanvas(height, W, H, 1.45);
  const setup = (canvas, srgb) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: setup(cMap, true), normalMap: setup(cNorm, false), roughnessMap: setup(cRough, false) };
}

/** 512×512 procedural weathered architectural board-formed concrete (albedo + Sobel normal) for grandstands & pit complex. */
function archConcretePBRMaps() {
  const N = 512;
  const height = new Float32Array(N * N);
  const cMap = document.createElement("canvas");
  cMap.width = cMap.height = N;
  const g = cMap.getContext("2d");
  const img = g.createImageData(N, N);
  const d = img.data;
  let s = 0x3b7a91c5;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  // Coarse 32×32 periodic blotch grid for realistic concrete curing & rain weathering
  const G = 32, gMask = G - 1;
  const blotch = new Float32Array(G * G);
  for (let i = 0; i < G * G; i++) blotch[i] = rnd();
  const invStep = G / N;

  for (let y = 0; y < N; y++) {
    const gy = y * invStep, iy = gy | 0, ty = gy - iy, sy = ty * ty * (3 - 2 * ty);
    const iy0 = (iy & gMask) * G, iy1 = ((iy + 1) & gMask) * G;
    const hJoint = (y & 127) < 2 ? 1 : 0;
    const dripPhase = Math.sin((y / N) * Math.PI * 2) * 0.5 + 0.5;
    for (let x = 0; x < N; x++) {
      const gx = x * invStep, ix = gx | 0, tx = gx - ix, sx = tx * tx * (3 - 2 * tx);
      const ix0 = ix & gMask, ix1 = (ix + 1) & gMask;
      const m0 = blotch[iy0 + ix0] + (blotch[iy0 + ix1] - blotch[iy0 + ix0]) * sx;
      const m1 = blotch[iy1 + ix0] + (blotch[iy1 + ix1] - blotch[iy1 + ix0]) * sx;
      const m = m0 + (m1 - m0) * sy;

      const vJoint = (x & 255) < 2 ? 1 : 0;
      const joint = Math.max(hJoint, vJoint);
      // Tie-bolt cone recess at panel quarters
      const lx = ((x + 64) & 127) - 64;
      const ly = ((y + 64) & 127) - 64;
      const tieDist = Math.hypot(lx, ly);
      const tieHole = tieDist < 4.5 ? (1 - tieDist / 4.5) : 0;
      const rainStreak = Math.sin(x * 0.14 + m * 4.2) * 0.5 + 0.5;
      const grit = (rnd() - 0.5) * 16;

      const idx = y * N + x;
      height[idx] = 0.5 + (m - 0.5) * 0.16 + grit * 0.008 - joint * 0.28 - tieHole * 0.34;
      const lum = 148 + (m - 0.5) * 32 + grit - joint * 34 - tieHole * 48 - rainStreak * dripPhase * 10;
      const o = idx * 4;
      d[o] = Math.max(36, Math.min(220, Math.round(lum * 0.98)));
      d[o + 1] = Math.max(38, Math.min(222, Math.round(lum * 1.00)));
      d[o + 2] = Math.max(40, Math.min(226, Math.round(lum * 1.03)));
      d[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const cNorm = sobelNormalCanvas(height, N, N, 1.25);
  const setup = (canvas, srgb) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: setup(cMap, true), normalMap: setup(cNorm, false) };
}

/** 256×512 procedural fissured pine/beech bark PBR suite (albedo + Sobel normal + roughness). */
function barkPBRMaps() {
  const W = 256, H = 512;
  const height = new Float32Array(W * H);
  const cMap = document.createElement("canvas");
  cMap.width = W; cMap.height = H;
  const gMap = cMap.getContext("2d");
  const imgMap = gMap.createImageData(W, H);
  const dMap = imgMap.data;

  const cRough = document.createElement("canvas");
  cRough.width = W; cRough.height = H;
  const gRough = cRough.getContext("2d");
  const imgRough = gRough.createImageData(W, H);
  const dRough = imgRough.data;

  let s = 0x6b4c35a9;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  // Periodic multi-scale bark plate & vertical fissure grid
  const GW = 32, GH = 32;
  const gridA = new Float32Array(GW * GH);
  const gridB = new Float32Array(GW * GH);
  for (let i = 0; i < GW * GH; i++) {
    gridA[i] = rnd();
    gridB[i] = rnd();
  }
  const samplePeriodic = (grid, u, v, sx, sy) => {
    const fx = ((u * sx) % GW + GW) % GW;
    const fy = ((v * sy) % GH + GH) % GH;
    const ix = fx | 0, iy = fy | 0;
    const tx = fx - ix, ty = fy - iy;
    const ux = tx * tx * (3 - 2 * tx), uy = ty * ty * (3 - 2 * ty);
    const ix1 = (ix + 1) % GW, iy1 = (iy + 1) % GH;
    const a = grid[iy * GW + ix], b = grid[iy * GW + ix1];
    const c = grid[iy1 * GW + ix], d = grid[iy1 * GW + ix1];
    return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
  };

  for (let y = 0; y < H; y++) {
    const v = y / H;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const warp = (samplePeriodic(gridA, u, v, 8, 4) - 0.5) * 0.08;
      // Deep vertical bark furrows (14-28 ridges around circumference)
      const ridge1 = Math.sin((u + warp) * Math.PI * 2 * 14);
      const ridge2 = Math.sin((u - warp * 0.7) * Math.PI * 2 * 27 + samplePeriodic(gridB, u, v, 12, 8) * 3.0);
      const furrow = Math.pow(Math.max(0, 0.5 + 0.34 * ridge1 + 0.22 * ridge2), 1.35);
      // Horizontal bark plate cracks & fine lenticels
      const plateBreak = samplePeriodic(gridB, u, v, 16, 24);
      const lenticel = Math.sin(v * Math.PI * 2 * 44 + plateBreak * 4.0) * 0.06;
      const grit = (rnd() - 0.5) * 0.10;
      const hVal = Math.max(0, Math.min(1, 0.14 + furrow * 0.66 + (plateBreak - 0.5) * 0.22 + lenticel + grit));
      const idx = y * W + x;
      height[idx] = hVal;

      // Warm dark grey-brown fissured bark (zero green tint!)
      const lum = 38 + hVal * 78 + (plateBreak - 0.5) * 20 + grit * 26;
      const warmShift = (samplePeriodic(gridA, u, v, 6, 6) - 0.5) * 14;
      const o = idx * 4;
      dMap[o] = Math.max(18, Math.min(175, Math.round(lum * 1.12 + warmShift)));
      dMap[o + 1] = Math.max(16, Math.min(160, Math.round(lum * 0.96 + warmShift * 0.4)));
      dMap[o + 2] = Math.max(14, Math.min(148, Math.round(lum * 0.82 - warmShift * 0.3)));
      dMap[o + 3] = 255;

      // Very matte fissured bark: crevices 0.97, weathered ridges 0.85
      const rb = Math.max(204, Math.min(252, Math.round(248 - hVal * 32 + grit * 20)));
      dRough[o] = dRough[o + 1] = dRough[o + 2] = rb;
      dRough[o + 3] = 255;
    }
  }
  gMap.putImageData(imgMap, 0, 0);
  gRough.putImageData(imgRough, 0, 0);
  const cNorm = sobelNormalCanvas(height, W, H, 1.9);
  const setup = (canvas, srgb) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: setup(cMap, true), normalMap: setup(cNorm, false), roughnessMap: setup(cRough, false) };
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

/** 512×256 FIA Grade 1 conveyor-belt tire-barrier front fascia (weathered red/white stripes + tire rubs + bolts). */
function fiaFasciaPBRMaps() {
  const W = 512, H = 256;
  const height = new Float32Array(W * H);
  const cMap = document.createElement("canvas");
  cMap.width = W; cMap.height = H;
  const g = cMap.getContext("2d");
  const img = g.createImageData(W, H);
  const d = img.data;
  let s = 0x71f1a099;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  for (let y = 0; y < H; y++) {
    const v = y / H; // 0 = top of belt, 1 = ground bottom
    const topLip = y < 14 ? 1 : 0;
    const botLip = y > H - 18 ? 1 : 0;
    const isBorder = topLip || botLip;
    const rubBand = Math.exp(-Math.pow((v - 0.56) / 0.19, 2));
    const dirtSplash = Math.pow(v, 2.4);
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const isRed = ((x >> 7) & 1) === 0; // 4 crisp 128px alternating blocks per 512px tile (~2m blocks)
      const strap = (x & 127) < 5 ? 1 : 0; // vertical steel conveyor clamp seam
      const beltRipple = Math.sin(u * Math.PI * 16) * 0.06;
      const grit = (rnd() - 0.5) * 18;
      const idx = y * W + x;
      height[idx] = 0.5 + beltRipple + (isBorder ? 0.14 : 0) - strap * 0.24 + grit * 0.008;

      let r, gr, b;
      if (isBorder) {
        // Exposed dark vulcanized conveyor rubber lip top & bottom
        r = 34 + grit * 0.5; gr = 36 + grit * 0.5; b = 42 + grit * 0.5;
      } else {
        r = (isRed ? 188 : 220) + grit;
        gr = (isRed ? 36 : 222) + grit;
        b = (isRed ? 32 : 218) + grit;
      }
      // Subtle vertical clamp strap darkening
      if (strap) {
        r = r * 0.55 + 22; gr = gr * 0.55 + 24; b = b * 0.55 + 28;
      }
      // Heavy horizontal bumper-height black rubber tire rub smears + bottom mud splash
      const smearWave = Math.sin(u * Math.PI * 6 + v * 4.5) * 0.5 + Math.sin(u * Math.PI * 14 - v * 9.0) * 0.3 + 0.25;
      const rub = rubBand * Math.max(0, Math.min(1, smearWave)) * 0.72;
      r = r * (1 - rub) + 26 * rub;
      gr = gr * (1 - rub) + 27 * rub;
      b = b * (1 - rub) + 31 * rub;

      const mud = dirtSplash * (0.28 + 0.18 * (Math.sin(x * 0.09) * 0.5 + 0.5));
      r = r * (1 - mud) + 74 * mud;
      gr = gr * (1 - mud) + 64 * mud;
      b = b * (1 - mud) + 48 * mud;

      const o = idx * 4;
      d[o] = Math.max(14, Math.min(235, r | 0));
      d[o + 1] = Math.max(14, Math.min(235, gr | 0));
      d[o + 2] = Math.max(16, Math.min(235, b | 0));
      d[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  // Subtle bolted washer heads along vertical clamp straps + heavy black rubber tire arcs
  for (let bx = 2; bx < W; bx += 128) {
    for (const by of [38, 128, 214]) {
      g.fillStyle = "rgba(180,186,194,0.72)";
      g.beginPath(); g.arc(bx, by, 3.0, 0, Math.PI * 2); g.fill();
    }
  }
  g.strokeStyle = "rgba(18,20,24,0.34)";
  for (let k = 0; k < 14; k++) {
    g.lineWidth = 3 + rnd() * 7;
    const sx = rnd() * W;
    const sy = 96 + rnd() * 88;
    g.beginPath();
    g.moveTo(sx, sy);
    g.quadraticCurveTo(sx + 42, sy + (rnd() - 0.5) * 26, sx + 92, sy + (rnd() - 0.5) * 18);
    g.stroke();
  }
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

// TRK1 stores guardrails in run order as level, yaw-only collision boxes.
// Their 15 cm expansion gaps plus the height step on a grade must not break
// the visible steel. Pass a single closed section through each box centre.
// Only bridge small gaps between matching ends, never separate runs.
function buildGuardrails(group, props, steel, zinc, groundHit = null, precomputedLayout = null) {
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
  const face = [[1, 0.28], [0.81, 0.35], [0.68, 0.96], [0.53, 1], [0.39, 0.96],
    [0.13, 0.36], [-0.13, 0.36], [-0.39, 0.96], [-0.53, 1], [-0.68, 0.96],
    [-0.81, 0.35], [-1, 0.28]];
  const loop = [...face, ...face.slice().reverse().map(([y,z]) => [y, -z])];
  const stride = loop.length;
  const positions = [], uv = [], indices = [], posts = [], markers = [];
  let lastRing;
  const ring = (p, section, u, end, hScale = 1, wScale = 1, customDir = null) => {
    const dir = customDir || section.dir;
    const {h, w} = section, base = positions.length / 3;
    for (let k = 0; k < stride; k++) {
      const [y,z] = loop[k];
      positions.push(p.x - dir.z * z * w * wScale, p.y + h * y * hScale, p.z + dir.x * z * w * wScale);
      uv.push(u, (1 + y) / 2);
      if (end === -1) continue;
      const j = (k + 1) % stride;
      indices.push(lastRing + k, lastRing + j, base + k, lastRing + j, base + j, base + k);
    }
    lastRing = base;
    if (end) {
      // Separate end normals avoid rounding the cut edge into a tube.
      const cap = base + stride;
      for (let k = 0; k < stride; k++) {
        const i = (base + k) * 3, [y,z] = loop[k];
        positions.push(positions[i], positions[i + 1], positions[i + 2]);
        uv.push(0.25 + z * 0.1, (1 + y) / 2);
        const a = cap + k, b = cap + (k + 1) % stride;
        indices.push(cap + stride, end < 0 ? b : a, end < 0 ? a : b);
      }
      positions.push(p.x, p.y, p.z);
      uv.push(0.25, 0.5);
    }
  };
  const upright = (p, section, marker) => {
    const {h, angle} = section;
    const m = new THREE.Matrix4().makeRotationY(angle);
    const hit = groundHit ? groundHit(p.x, p.z) : null;
    const postTop = p.y + h;
    const postBot = Math.min(p.y - h - 0.45, (hit ? hit.point.y : p.y - h) - 0.38);
    const postH = Math.max(2 * h + 0.85, postTop - postBot);
    posts.push(m.clone().scale(new THREE.Vector3(1, postH, 1))
      .setPosition(p.x, (postTop + postBot) * 0.5, p.z));
    // Mount compact retroreflective prism delineators flush in the W-beam middle trough
    if (marker) markers.push(m.setPosition(p.x, p.y, p.z));
  };
  const midPt = new THREE.Vector3();
  const midDir = new THREE.Vector3();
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
  const supports = new THREE.InstancedMesh(new THREE.BoxGeometry(0.11, 1, 0.065), steel, posts.length);
  supports.name = "Armco posts";
  supports.castShadow = true;
  supports.receiveShadow = true;
  posts.forEach((m, i) => supports.setMatrixAt(i, m));
  supports.instanceMatrix.needsUpdate = true;
  supports.computeBoundingSphere();
  const reflectors = new THREE.InstancedMesh(new THREE.BoxGeometry(0.095, 0.044, 0.036),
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

// Perimeter fencing is scenery beyond the shoulder. Keep the actual on-course
// collision props separate. Every span rests on two measured terrain elevations,
// with continuous vertex-indexed W-beam rails, catch-fence mesh & top rails
// (smooth shared subdivided vertices driven by deterministic world-colliders layout
// so crash dents bend cleanly with ZERO rectangular stair-step shearing gaps or detached posts).
function straightFencing(group, spans, steel, zinc, groundHit = null, precomputedLayout = null, fenceRipple = null) {
  const pf = precomputedLayout ?? computePerimeterFencingLayout(spans, groundHit);
  if (!pf || !pf.railSpans.length) return null;
  const posts = [], uprightMeta = [], railSpans = [];
  const postHeightFromMeters = (dEndMeters) => {
    if (dEndMeters <= 0.05) return 0.0;
    if (dEndMeters >= 9.6) return MESH_FULL_H;
    const t = dEndMeters / 9.6;
    return MESH_FULL_H * (t * t * (3 - 2 * t));
  };
  const MESH_BASE_Y = 1.08;
  const MESH_FULL_H = 2.24;

  const pushPost = (pt, extraH) => {
    const topY = MESH_BASE_Y + extraH + 0.06;
    const botY = -0.45;
    const h = topY - botY;
    const midLocalY = (topY + botY) * 0.5;
    posts.push(
      new THREE.Matrix4()
        .makeScale(1, h, 1)
        .setPosition(pt.x, pt.y + midLocalY, pt.z),
    );
    uprightMeta.push({ groundY: pt.y, midLocalY, height: h });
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
  const railFace = [
    [1.0, 0.30], [0.58, 1.0], [0.16, 0.38],
    [-0.16, 0.38], [-0.58, 1.0], [-1.0, 0.30],
  ];
  const railLoop = [...railFace, ...railFace.slice().reverse().map(([y, z]) => [y, -z])];
  const railStride = railLoop.length; // 12

  const topHalfH = 0.0275;
  const topHalfW = 0.030;
  const topLoop = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
  const topStride = topLoop.length; // 4
  const CF_V_STEPS = 4; // 5 vertical vertices per station for smooth bend coupling

  for (const rawRun of pf.runs) {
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
    const totalLen = cumLen[m];
    for (let k = 0; k < m; k++) {
      const a = rawPts[k], b = rawPts[k + 1];
      const hA = postHeightFromMeters(Math.min(cumLen[k], totalLen - cumLen[k]));
      const hB = postHeightFromMeters(Math.min(cumLen[k + 1], totalLen - cumLen[k + 1]));
      pushPost(a, hA);
      if (k === m - 1) pushPost(b, hB);
    }

    // Subdivide bays to <= 1.5 m spacing so 3.0 m dent radius yields silky smooth curves
    const stations = [];
    for (let k = 0; k < m; k++) {
      const a = rawPts[k], b = rawPts[k + 1];
      const segLen = cumLen[k + 1] - cumLen[k];
      const subCount = Math.max(1, Math.ceil(segLen / 1.5));
      for (let s = 0; s < subCount; s++) {
        const frac = s / subCount;
        const pt = new THREE.Vector3().lerpVectors(a, b, frac);
        const d = cumLen[k] + segLen * frac;
        stations.push({
          pt,
          dist: d,
          extraH: postHeightFromMeters(Math.min(d, totalLen - d)),
        });
      }
    }
    stations.push({
      pt: rawPts[m].clone(),
      dist: totalLen,
      extraH: postHeightFromMeters(0),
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

    // 1. Continuous 3-course pressed-steel W-beam ribbon along this run
    for (let ci = 0; ci < railCourseY.length; ci++) {
      const cy0 = railCourseY[ci];
      let prevRing = -1;
      for (let si = 0; si < sCount; si++) {
        const { pt, dist } = stations[si];
        const dir = sDirs[si];
        const base = rPos.length / 3;
        const u = dist * 0.25;
        for (let k = 0; k < railStride; k++) {
          const [ly, lz] = railLoop[k];
          const locH = cy0 + railCourseH * ly;
          rPos.push(
            pt.x - dir.z * lz * railCourseW,
            pt.y + locH,
            pt.z + dir.x * lz * railCourseW,
          );
          rUv.push(u, (1 + ly) * 0.5);
          rLocalH.push(locH);
          if (prevRing >= 0) {
            const j = (k + 1) % railStride;
            rIdx.push(prevRing + k, prevRing + j, base + k, prevRing + j, base + j, base + k);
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
          if (prevRing >= 0 && hasPrev) {
            const j = (k + 1) % topStride;
            tRailIdx.push(prevRing + k, prevRing + j, base + k, prevRing + j, base + j, base + k);
          }
        }
        prevRing = base;
      }
    }

    // 3. Continuous diamond chain-link catch-fence mesh (interior full height + smooth tapers)
    {
      const rows = CF_V_STEPS + 1;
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
        for (let r = 0; r < rows; r++) {
          const frac = r / CF_V_STEPS;
          const hAboveBase = st.extraH * frac;
          const locH = MESH_BASE_Y + hAboveBase;
          cfPos.push(st.pt.x, st.pt.y + locH, st.pt.z);
          cfUv.push(u, hAboveBase / MESH_FULL_H);
          cfLocalH.push(locH);
        }
        if (prevCol >= 0 && hasPrev) {
          for (let r = 0; r < CF_V_STEPS; r++) {
            const a0 = prevCol + r, a1 = prevCol + r + 1;
            const b0 = base + r, b1 = base + r + 1;
            cfIdx.push(a0, b0, b1, a0, b1, a1);
          }
        }
        prevCol = base;
      }
    }
  }

  let uprightsMesh = null;
  if (posts.length) {
    uprightsMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 1.0, 0.12), steel, posts.length);
    uprightsMesh.name = "Perimeter uprights";
    uprightsMesh.castShadow = true;
    uprightsMesh.receiveShadow = true;
    posts.forEach((m, i) => uprightsMesh.setMatrixAt(i, m));
    uprightsMesh.instanceMatrix.needsUpdate = true;
    uprightsMesh.computeBoundingSphere();
    group.add(uprightsMesh);
  }

  // A weathered finish prevents long, continuous specular flashes at sunset.
  const weathered = zinc.clone();
  weathered.roughness = 1.0;
  weathered.metalness = 0.44;
  weathered.envMapIntensity = 0.62;
  weathered.customProgramCacheKey = () => "ApexPerimeterRail2026_v2";
  weathered.onBeforeCompile = (shader) => {
    applyFenceRippleShader(shader, fenceRipple, 0.85);
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      cloudStrength: 0.62,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
  };

  let railsMesh = null;
  if (rPos.length && rIdx.length) {
    const railsGeo = new THREE.BufferGeometry();
    railsGeo.setAttribute("position", new THREE.Float32BufferAttribute(rPos, 3));
    railsGeo.setAttribute("uv", new THREE.Float32BufferAttribute(rUv, 2));
    railsGeo.setIndex(rIdx);
    railsGeo.computeVertexNormals();
    railsGeo.computeBoundingSphere();
    railsMesh = new THREE.Mesh(railsGeo, weathered);
    railsMesh.name = "Perimeter rails";
    railsMesh.castShadow = true;
    railsMesh.receiveShadow = true;
    railsMesh.userData.skipProbe = true;
    railsMesh.userData.perimDeform = { localH: new Float32Array(rLocalH), isRail: true };
    group.add(railsMesh);
  }

  let topRailMesh = null;
  if (tRailPos.length && tRailIdx.length) {
    const topGeo = new THREE.BufferGeometry();
    topGeo.setAttribute("position", new THREE.Float32BufferAttribute(tRailPos, 3));
    topGeo.setAttribute("uv", new THREE.Float32BufferAttribute(tRailUv, 2));
    topGeo.setIndex(tRailIdx);
    topGeo.computeVertexNormals();
    topGeo.computeBoundingSphere();
    topRailMesh = new THREE.Mesh(topGeo, weathered);
    topRailMesh.name = "Perimeter top rails";
    topRailMesh.castShadow = false;
    topRailMesh.userData.skipShadowCast = true;
    topRailMesh.userData.skipProbe = true;
    topRailMesh.receiveShadow = true;
    topRailMesh.userData.perimDeform = { localH: new Float32Array(tRailLocalH), isRail: false };
    group.add(topRailMesh);
  }

  // Crisp metallic diamond chain-link catch-fence mesh spanning full-height + tapered runs continuously
  const cfMat = createCatchFenceMaterial(MESH_FULL_H, fenceRipple);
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
    group.add(cfMesh);
  }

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
    const face = [[1, 0.28], [0.81, 0.35], [0.68, 0.96], [0.53, 1], [0.39, 0.96],
      [0.13, 0.36], [-0.13, 0.36], [-0.39, 0.96], [-0.53, 1], [-0.68, 0.96],
      [-0.81, 0.35], [-1, 0.28]];
    const loop = [...face, ...face.slice().reverse().map(([y, z]) => [y, -z])];
    const stride = loop.length;
    const tPos = [], tUv = [], tIdx = [];
    const termH = 0.44, termW = 0.105, tipHScale = 0.46;
    const addTermRing = (p, dir, u, hScale, wScale, prevRing, cap) => {
      const base = tPos.length / 3;
      for (let k = 0; k < stride; k++) {
        const [y, z] = loop[k];
        tPos.push(p.x - dir.z * z * termW * wScale, p.y + termH * y * hScale, p.z + dir.x * z * termW * wScale);
        tUv.push(u, (1 + y) / 2);
        if (prevRing >= 0) {
          const j = (k + 1) % stride;
          tIdx.push(prevRing + k, prevRing + j, base + k, prevRing + j, base + j, base + k);
        }
      }
      if (cap) {
        const capBase = base + stride;
        for (let k = 0; k < stride; k++) {
          const i = (base + k) * 3, [y, z] = loop[k];
          tPos.push(tPos[i], tPos[i + 1], tPos[i + 2]);
          tUv.push(0.25 + z * 0.1, (1 + y) / 2);
          const aIdx = capBase + k, bIdx = capBase + (k + 1) % stride;
          tIdx.push(capBase + stride, aIdx, bIdx);
        }
        tPos.push(p.x, p.y, p.z);
        tUv.push(0.25, 0.5);
      }
      return base;
    };
    for (const { anchor, mid, tip, dir } of terminalSpecs) {
      const r0 = addTermRing(anchor, dir, 0.0, 1.0, 1.0, -1, false);
      const r1 = addTermRing(mid, dir, 0.55, 0.76, 0.84, r0, false);
      addTermRing(tip, dir, 1.15, tipHScale, 0.62, r1, true);
    }
    const termGeo = new THREE.BufferGeometry();
    termGeo.setAttribute("position", new THREE.Float32BufferAttribute(tPos, 3));
    termGeo.setAttribute("uv", new THREE.Float32BufferAttribute(tUv, 2));
    termGeo.setIndex(tIdx);
    termGeo.computeVertexNormals();
    termGeo.computeBoundingSphere();
    termMesh = new THREE.Mesh(termGeo, weathered);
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
    railSpans,
    termMesh,
    terminals: terminalSpecs,
  };
}

// Share one retroreflective atlas across all distance, sector and corner
// faces. The insets stop adjacent tiles bleeding into small mip levels.
function circuitSigns(face, placements) {
  const canvas = document.createElement("canvas");
  const tiles = [...new Set(placements.map(p => p.label))];
  const cols = Math.ceil(Math.sqrt(tiles.length / 2));
  const rows = Math.ceil(tiles.length / cols);
  canvas.width = cols * 320;
  canvas.height = rows * 160;
  const g = canvas.getContext("2d");
  g.textAlign = "center";
  g.textBaseline = "middle";
  tiles.forEach((label, i) => {
    const {direction, meters, sector} = placements.find(p => p.label === label);
    g.save();
    g.translate((i % cols) * 320, Math.floor(i / cols) * 160);
    g.fillStyle = "#0c1219";
    g.fillRect(0,0,320,160);
    if (meters) {
      g.fillStyle = "#d2d6dc";
      g.fillRect(8,8,304,144);
      // Subtle weathered bottom dirt/spray gradient on lower half of painted brake board
      const dirtGrad = g.createLinearGradient(0, 84, 0, 152);
      dirtGrad.addColorStop(0, "rgba(104, 90, 72, 0.0)");
      dirtGrad.addColorStop(1, "rgba(88, 76, 60, 0.24)");
      g.fillStyle = dirtGrad;
      g.fillRect(8, 84, 304, 68);
      g.fillStyle = "#080e14";
      g.font = "900 149px Arial, sans-serif";
      g.fillText(label,160,77,271);
      // Count down the red bars as well as the numerals. The final
      // board gets a full-width stripe to stand out at speed.
      const bars = meters / 50;
      const span = 296 / bars;
      g.fillStyle = "#dc2e26";
      for (let b=0; b<bars; b++) g.fillRect(17 + b*span,128,span-10,17);
    } else if (sector) {
      g.fillStyle = "#53edd4";
      g.font = "900 127px Arial, sans-serif";
      g.fillText(label,183,91,197);
      for (let j=0;j<5;j++) g.fillRect(j%2 ? 40:14,15+26*j,26,26);
    } else {
      g.fillStyle = "#ffda3e";
      g.font = "bold 113px Arial, sans-serif";
      g.fillText(label, direction > 0 ? 87 : 233, 90, 143);
      if (direction < 0) {
        g.translate(320,0);
        g.scale(-1,1);
      }
      for (const x of [167,233]) {
        g.beginPath();
        g.moveTo(x,17);
        g.lineTo(x+35,17);
        g.lineTo(x+73,80);
        g.lineTo(x+35,143);
        g.lineTo(x,143);
        g.lineTo(x+38,80);
        g.fill();
      }
    }
    g.restore();
  });
  const plates = placements.map(({xf, label}) => {
    const i = tiles.indexOf(label);
    const plate = face.clone().applyMatrix4(xf);
    const uv = plate.attributes.uv;
    for (let j=0; j<uv.count; j++) {
      uv.setXY(j, (i % cols + .014 + .972*uv.getX(j)) / cols,
        1 - (Math.floor(i/cols) + .027 + .946*(1 - uv.getY(j))) / rows);
    }
    return plate;
  });
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const signMat = new THREE.MeshStandardMaterial({
    map,
    emissiveMap: map,
    emissive: 0xffffff,
    emissiveIntensity: 0.005,
    roughness: 0.95,
    metalness: 0.0,
    envMapIntensity: 0.25,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  signMat.customProgramCacheKey = () => "apex_retro_sign_2026_v3";
  signMat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <lights_fragment_end>",
      `#include <lights_fragment_end>
      float retroFacing = pow(clamp(abs(dot(normalize(vViewPosition), normal)), 0.0, 1.0), 2.0);
      float retroDim = 1.0 - smoothstep(0.18, 0.95, dot(reflectedLight.indirectDiffuse, vec3(0.333)));
      vec3 baseDir = reflectedLight.directDiffuse;
      vec3 compressed = baseDir / (1.0 + baseDir * 2.2);
      // Matte painted trackside board: legible under night headlights without glowing like a backlit LED screen
      float nightCap = mix(0.76, 0.34, retroDim);
      reflectedLight.directDiffuse = min(compressed * (1.0 + 0.14 * retroFacing * retroDim), vec3(nightCap));
      reflectedLight.directSpecular *= 0.04;`,
    );
  };
  const mergedPlates = mergeSimpleGeos(plates);
  for (const plate of plates) plate.dispose();
  const markers = new THREE.Mesh(mergedPlates, signMat);
  markers.name = "Circuit signs";
  return markers;
}

/** Sculpted unit-scale ribbed racing tire geometry (exact radius = 1.0, height = 1.0, Y in [-0.5, 0.5]). */
function buildRibbedTireGeo() {
  const pts = [
    new THREE.Vector2(0.50, -0.48),
    new THREE.Vector2(0.56, -0.50),
    new THREE.Vector2(0.56, -0.36),
    new THREE.Vector2(0.86, -0.50),
    new THREE.Vector2(0.97, -0.44),
    new THREE.Vector2(1.00, -0.32),
    new THREE.Vector2(0.96, -0.20),
    new THREE.Vector2(1.00, -0.08),
    new THREE.Vector2(0.96,  0.00),
    new THREE.Vector2(1.00,  0.08),
    new THREE.Vector2(0.96,  0.20),
    new THREE.Vector2(1.00,  0.32),
    new THREE.Vector2(0.97,  0.44),
    new THREE.Vector2(0.86,  0.50),
    new THREE.Vector2(0.56,  0.36),
    new THREE.Vector2(0.56,  0.50),
    new THREE.Vector2(0.51,  0.48),
    new THREE.Vector2(0.50, -0.48),
  ];
  const tire = new THREE.LatheGeometry(pts, 16);
  const shade = new Float32Array(tire.attributes.position.count * 3);
  for (let i=0; i<tire.attributes.position.count; i++) {
    const p = pts[i%pts.length];
    const value = p.x < .7 ? .053 : p.x < .98 ? .51 : .97;
    shade.fill(value, i*3, i*3+3);
  }
  tire.setAttribute("color",new THREE.BufferAttribute(shade,3));
  return tire;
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

// Real 30m GIS DEM panoramic massif (Dolomites / Vosges / Sedona Red Rock)
// shaded with analytical polar GIS normals (2048x512), baked slope/concavity/AO
// geological channels, and world-space triplanar fractured rock micro-detail.
function gisMountainRange(origin, radius, gis, profile, rockMaps) {
  const { dem, normMap, geoMap, site } = gis;
  const { cols, rows, rInOffset, rOutOffset, heights } = dem;
  const rInner = radius + rInOffset;
  const rOuter = radius + rOutOffset;
  const rSpan = rOuter - rInner;

  const vertCols = cols + 1;
  const points = new Float32Array(vertCols * rows * 3);
  const coords = new Float32Array(vertCols * rows * 2);
  const faces = [];

  for (let i = 0; i <= cols; i++) {
    const ic = i % cols;
    const u = i / cols;
    const theta = u * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    for (let j = 0; j < rows; j++) {
      const k = i * rows + j;
      const v = j / (rows - 1);
      const rFrac = Math.pow(v, 1.18);
      const r = rInner + rFrac * rSpan;
      const h = heights[j * cols + ic];
      points[k * 3] = origin.x + cosT * r;
      points[k * 3 + 1] = origin.y + h;
      points[k * 3 + 2] = origin.z + sinT * r;
      coords[k * 2] = u;
      coords[k * 2 + 1] = v;
      if (j < rows - 1 && i < cols) {
        const next = (i + 1) * rows + j;
        faces.push(k, next, k + 1, k + 1, next, next + 1);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(points, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(coords, 2));
  geo.setIndex(faces);
  geo.computeVertexNormals();
  const nAttr = geo.attributes.normal;
  const nA = new THREE.Vector3(), nB = new THREE.Vector3();
  for (let j = 0; j < rows; j++) {
    const seamIdx = cols * rows + j;
    nA.fromBufferAttribute(nAttr, j).add(nB.fromBufferAttribute(nAttr, seamIdx)).normalize();
    nAttr.setXYZ(j, nA.x, nA.y, nA.z);
    nAttr.setXYZ(seamIdx, nA.x, nA.y, nA.z);
  }

  const biomeId = site === "eifel" ? 1.0 : site === "moab" ? 2.0 : 0.0;
  const cloudWeight = { value: 0 };
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.96,
    metalness: 0.0,
    envMapIntensity: 0.32,
    blendSrcAlpha: THREE.OneFactor,
  });
  mat.customProgramCacheKey = () => `apex_gis_mountain_2026_v7_${site}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uGisNorm = { value: normMap };
    shader.uniforms.uGisGeo = { value: geoMap };
    shader.uniforms.uRockMap = { value: rockMaps.map };
    shader.uniforms.uRockNorm = { value: rockMaps.normalMap };
    shader.uniforms.uOriginXZ = { value: new THREE.Vector2(origin.x, origin.z) };
    shader.uniforms.uGroundY = { value: origin.y };
    shader.uniforms.uTreeLine = { value: profile.treeLine };
    shader.uniforms.uSnowLine = { value: profile.snow };
    shader.uniforms.uBiome = { value: biomeId };
    shader.uniforms.cloudWeight = cloudWeight;

    shader.vertexShader = `
      uniform vec2 uOriginXZ;
      varying vec2 vGisUv;
      varying vec3 vMtnWorld;
      varying vec2 vPolarDir;
    ` + shader.vertexShader
      .replace("#include <begin_vertex>", `
        #include <begin_vertex>
        vGisUv = uv;
        vec4 mtnW = modelMatrix * vec4(transformed, 1.0);
        vMtnWorld = mtnW.xyz;
        vec2 relXZ = mtnW.xz - uOriginXZ;
        vPolarDir = relXZ / max(length(relXZ), 1.0);
      `)
      .replace("#include <fog_vertex>", `
        #include <fog_vertex>
        #ifdef USE_FOG
          float alt = smoothstep(22.0, 210.0, position.y);
          // Crisp sunlit alpine, Eifel conifer & Sedona red-rock contrast with zero double-fog washout
          vFogDepth = max(vFogDepth * 0.42 * (1.0 - 0.48 * alt), 95.0);
        #endif
      `);

    shader.fragmentShader = `
      uniform sampler2D uGisNorm;
      uniform sampler2D uGisGeo;
      uniform sampler2D uRockMap;
      uniform sampler2D uRockNorm;
      uniform float uGroundY;
      uniform float uTreeLine;
      uniform float uSnowLine;
      uniform float uBiome;
      uniform float cloudWeight;
      uniform float uWetness;
      varying vec2 vGisUv;
      varying vec3 vMtnWorld;
      varying vec2 vPolarDir;

      // Anisotropic triplanar geological sampler (clean multi-scale rock/forest structure, zero UV stretch)
      float sampleTriAniso(sampler2D tex, vec3 wp, vec3 wN, vec3 scale) {
        vec3 blend = pow(abs(wN), vec3(4.0));
        blend /= max(blend.x + blend.y + blend.z, 1e-4);
        vec3 sp = wp * scale;
        float tx = texture2D(tex, sp.zy).r;
        float ty = texture2D(tex, sp.xz).r;
        float tz = texture2D(tex, sp.xy).r;
        return tx * blend.x + ty * blend.y + tz * blend.z;
      }

      vec3 sampleTriNormAniso(sampler2D tex, vec3 wp, vec3 wN, vec3 scale) {
        vec3 blend = pow(abs(wN), vec3(4.0));
        blend /= max(blend.x + blend.y + blend.z, 1e-4);
        vec3 sp = wp * scale;
        vec3 nx = texture2D(tex, sp.zy).rgb * 2.0 - 1.0;
        vec3 ny = texture2D(tex, sp.xz).rgb * 2.0 - 1.0;
        vec3 nz = texture2D(tex, sp.xy).rgb * 2.0 - 1.0;
        vec3 wx = vec3(0.0, nx.y, nx.x);
        vec3 wy = vec3(ny.x, 0.0, ny.y);
        vec3 wz = vec3(nz.x, nz.y, 0.0);
        return wx * blend.x + wy * blend.y + wz * blend.z;
      }
    ` + shader.fragmentShader
      .replace("#include <color_fragment>", `
        #include <color_fragment>
        vec3 gisN_raw = texture2D(uGisNorm, vGisUv).rgb * 2.0 - 1.0;
        vec3 T_az = normalize(vec3(-vPolarDir.y, 0.0, vPolarDir.x));
        vec3 B_rad = normalize(vec3(vPolarDir.x, 0.0, vPolarDir.y));
        vec3 gisWorldN = normalize(T_az * gisN_raw.x + B_rad * gisN_raw.y + vec3(0.0, 1.0, 0.0) * gisN_raw.z);

        vec3 gisGeo = texture2D(uGisGeo, vGisUv).rgb;
        float gisSlope = gisGeo.r;      // 0 = valley floor, 1 = sheer vertical cliff
        float couloir = gisGeo.g;       // >0.5 concave snow-catching chute, <0.5 sharp rock arête
        float gisAo = gisGeo.b;         // real GIS horizon sky-view AO

        float relAlt = vMtnWorld.y - uGroundY;
        // Coherent geological macro/meso scales (360m massifs, 145m cliff ribs, 75m strata/stands — zero carpet static!)
        float macroGeo   = sampleTriAniso(uRockMap, vMtnWorld, gisWorldN, vec3(0.0026));
        float cliffFlute = sampleTriAniso(uRockMap, vMtnWorld, gisWorldN, vec3(0.0082, 0.0028, 0.0082));
        float mesoGeo    = sampleTriAniso(uRockMap, vMtnWorld, gisWorldN, vec3(0.0074));
        float canopyCell = sampleTriAniso(uRockMap, vMtnWorld, gisWorldN, vec3(0.0175));
        float ridgeCut   = 1.0 - abs(cliffFlute * 2.0 - 1.0);
        float cragShade  = mix(0.68, 1.15, macroGeo * 0.52 + ridgeCut * 0.36 + mesoGeo * 0.12);

        // Stratified geological bedding ledges (vivid horizontal Navajo bands on Sedona, subtle tilted beds on Dolomites)
        float strataCoord = relAlt * (uBiome > 1.5 ? 0.165 : 0.062) + (macroGeo - 0.5) * 2.6 + (mesoGeo - 0.5) * 0.85;
        float strataWave  = sin(strataCoord * 3.14159);
        float strataBand  = smoothstep(-0.28, 0.42, strataWave);
        float markerBed   = smoothstep(0.74, 0.94, sin(strataCoord * 1.5708 + 0.9));
        float ledgeShadow = smoothstep(0.78, 0.96, abs(sin(strataCoord * 6.28318)));

        vec3 col;
        float snowMask = 0.0;
        float forestMask = 0.0;
        if (uBiome > 1.5) {
          // Sedona & Oak Creek Red Rock Mesas: vivid Schnebly Hill terracotta cliffs, cream marker beds & Coconino caprock
          float juniperStand = smoothstep(0.38, 0.64, mesoGeo * 0.65 + canopyCell * 0.35);
          vec3 desertFloor = mix(vec3(0.50, 0.24, 0.12), vec3(0.15, 0.21, 0.10), juniperStand * 0.72);
          vec3 talus       = vec3(0.60, 0.22, 0.10) * (0.85 + 0.28 * mesoGeo);
          vec3 rustDeep    = vec3(0.42, 0.095, 0.045);
          vec3 navajoRed   = vec3(0.84, 0.22, 0.09);
          vec3 sandstone   = vec3(0.88, 0.48, 0.24);
          vec3 capCream    = vec3(0.88, 0.68, 0.44);
          vec3 cliff = mix(rustDeep, navajoRed, strataBand);
          cliff = mix(cliff, sandstone, markerBed * 0.62);
          // Pale buff Coconino sandstone rim only near highest mesa summits (>118m)
          float capRim = smoothstep(116.0, 146.0, relAlt + (macroGeo - 0.5) * 14.0);
          cliff = mix(cliff, capCream, capRim * 0.62);
          // Dark vertical manganese desert varnish down concave chutes + crisp horizontal bedding ledge shadow
          float varnish = smoothstep(0.50, 0.70, couloir) * smoothstep(0.22, 0.54, gisSlope);
          cliff *= (1.0 - 0.46 * varnish) * (1.0 - 0.34 * ledgeShadow) * cragShade;
          float rockExpose = smoothstep(0.08, 0.32, gisSlope + smoothstep(24.0, 66.0, relAlt) * 0.24 + (macroGeo - 0.5) * 0.10);
          col = mix(desertFloor * (0.82 + 0.32 * canopyCell), talus, smoothstep(0.06, 0.20, gisSlope));
          col = mix(col, cliff, rockExpose);
        } else if (uBiome > 0.5) {
          // Vosges / Eifel Highlands: coarse stand boundaries, crisp dark-spruce crown clusters, deep interstices & ridge pine mottling
          float standBound   = sampleTriAniso(uRockMap, vMtnWorld, gisWorldN, vec3(0.012));
          float crownCluster = sampleTriAniso(uRockMap, vMtnWorld, gisWorldN, vec3(0.032));
          float crownCoarse  = sampleTriAniso(uRockMap, vMtnWorld, gisWorldN, vec3(0.055));
          float crownSelfShadow = mix(0.22, 1.12, pow(max(smoothstep(0.18, 0.82, crownCoarse * 0.58 + canopyCell * 0.42), 1e-4), 1.45));
          float standPatch   = smoothstep(0.34, 0.68, macroGeo * 0.44 + standBound * 0.36 + mesoGeo * 0.20);
          float ridgeMottle  = smoothstep(0.42, 0.78, (1.0 - gisSlope) * 0.45 + smoothstep(32.0, 108.0, relAlt) * 0.55)
                             * smoothstep(0.38, 0.72, standBound * 0.58 + crownCluster * 0.42);
          float clearing     = smoothstep(0.75, 0.86, macroGeo * 0.68 + standBound * 0.32) * (1.0 - smoothstep(0.24, 0.46, gisSlope));
          vec3 darkFir       = vec3(0.018, 0.052, 0.022) * crownSelfShadow;
          vec3 beechWood     = vec3(0.095, 0.168, 0.056) * crownSelfShadow;
          vec3 sunlitPasture = vec3(0.135, 0.205, 0.082) * (0.76 + 0.38 * crownCoarse);
          vec3 slateOutcrop  = vec3(0.24, 0.25, 0.23) * cragShade * (1.0 - 0.26 * ledgeShadow);
          float sunlitAlt    = smoothstep(46.0, 114.0, relAlt + (macroGeo - 0.5) * 24.0);
          col = mix(darkFir, beechWood, standPatch * 0.62 + sunlitAlt * 0.18);
          col = mix(col, darkFir * 0.78, ridgeMottle * 0.55);
          col = mix(col, sunlitPasture, clamp(clearing * 0.42 + smoothstep(108.0, 148.0, relAlt) * (1.0 - gisSlope) * 0.12, 0.0, 0.48));
          float rockOut = smoothstep(0.40, 0.68, gisSlope + (mesoGeo - 0.5) * 0.12);
          col = mix(col, slateOutcrop, rockOut);
          forestMask = (1.0 - clearing) * (1.0 - rockOut);
        } else {
          // Italian Dolomites (Cortina): deep dark conifer flanks up to timberline -> limestone scree -> dramatic Dolomite crags & couloir snow
          float standMix = smoothstep(0.32, 0.68, macroGeo * 0.58 + mesoGeo * 0.42);
          float crownTex = 0.70 + 0.56 * smoothstep(0.20, 0.80, canopyCell * 0.65 + mesoGeo * 0.35);
          vec3 spruce   = mix(vec3(0.065, 0.140, 0.070), vec3(0.135, 0.225, 0.105), standMix) * crownTex;
          vec3 alpGrass = vec3(0.23, 0.29, 0.15) * (0.82 + 0.32 * mesoGeo);
          vec3 scree    = vec3(0.50, 0.49, 0.46) * (0.84 + 0.28 * mesoGeo);
          vec3 doloPale = vec3(0.66, 0.64, 0.60);
          vec3 doloWarm = vec3(0.54, 0.50, 0.46);
          vec3 doloDark = vec3(0.21, 0.24, 0.29);
          vec3 cliff = mix(doloDark, mix(doloWarm, doloPale, markerBed), strataBand * 0.66 + macroGeo * 0.34);
          cliff *= cragShade * (1.0 - 0.28 * ledgeShadow);

          // Authentic Cortina timberline (~88m scaled): conifers carpet lower valley flanks while sheer cliffs & upper peaks break cleanly into bare limestone
          float timberH   = uTreeLine + 26.0;
          float aboveTree = smoothstep(timberH - 22.0, timberH + 26.0, relAlt + (macroGeo - 0.5) * 28.0 + max(0.0, gisSlope - 0.34) * 58.0);
          float screeZone = smoothstep(0.47, 0.64, couloir) * smoothstep(timberH - 28.0, timberH + 18.0, relAlt) * (1.0 - smoothstep(0.48, 0.72, gisSlope));
          float rockFace  = smoothstep(0.44, 0.66, gisSlope + aboveTree * 0.32 + (mesoGeo - 0.5) * 0.10);

          col = mix(spruce, alpGrass, aboveTree);
          col = mix(col, scree, screeZone * 0.70);
          col = mix(col, cliff, rockFace);
          forestMask = (1.0 - aboveTree) * (1.0 - rockFace);

          // Real GIS curvature-driven snow: fills concave couloirs & alpine basins while sharp limestone arêtes punch cleanly through!
          float couloirLift = (couloir - 0.49) * 115.0;
          float snowAlt = relAlt + couloirLift + (macroGeo - 0.5) * 26.0 + (cliffFlute - 0.5) * 14.0;
          float altGate = smoothstep(uSnowLine - 16.0, uSnowLine + 22.0, snowAlt);
          float slopeHold = 1.0 - smoothstep(0.36, 0.62, gisSlope - (couloir - 0.5) * 0.52 + (mesoGeo - 0.5) * 0.14);
          snowMask = smoothstep(0.30, 0.58, altGate * slopeHold);
          vec3 snowCol = vec3(0.91, 0.94, 0.99) * (0.92 + 0.12 * mesoGeo);
          col = mix(col, snowCol, snowMask);
        }

        // Rich alpine shadow contrast via real GIS sky-view AO (cool blue-violet valley depth vs crisp sunlit ridges)
        float aoFactor = mix(0.30, 1.08, gisAo);
        vec3 shadowTint = mix(vec3(0.68, 0.79, 0.98), vec3(1.0), smoothstep(0.28, 0.85, gisAo));
        float mtnWet = clamp(uWetness, 0.0, 1.0);
        float mtnWetCliff = smoothstep(0.18, 0.56, gisSlope) * (1.0 - forestMask * 0.85) * (1.0 - snowMask * 0.90);
        float mtnRunoff = smoothstep(0.42, 0.72, couloir * 0.60 + cliffFlute * 0.40);
        float mtnCliffWetAmt = mtnWetCliff * (0.45 + 0.55 * mtnRunoff) * mtnWet;
        diffuseColor.rgb = col * aoFactor * shadowTint * (1.0 - 0.24 * mtnCliffWetAmt);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.45, 0.54, 0.70), clamp(uNightLampStrength, 0.0, 1.0));
      `)
      .replace("#include <roughnessmap_fragment>", `
        #include <roughnessmap_fragment>
        // Wet-weather glistening slate/limestone/sandstone cliffs & couloir runoff (forests & snow stay matte)
        roughnessFactor = mix(roughnessFactor, 0.36, mtnCliffWetAmt);
      `)
      .replace("#include <normal_fragment_maps>", `
        #include <normal_fragment_maps>
        // Let the real 2048x512 30m GIS ridge/gully normals lead, enhanced with distance-damped coherent cliff ribs & forest canopy relief (zero high-freq carpet stipple!)
        float camDist = length(vViewPosition);
        float distFade = 1.0 - smoothstep(420.0, 2200.0, camDist);
        float rockDetailAmp = mix(0.10, 0.34, gisSlope) * (1.0 - 0.72 * snowMask) * (0.45 + 0.55 * distFade);
        vec3 triRock = sampleTriNormAniso(uRockNorm, vMtnWorld, gisWorldN, vec3(0.0082, 0.0028, 0.0082)) * 0.72
                     + sampleTriNormAniso(uRockNorm, vMtnWorld, gisWorldN, vec3(0.0038)) * 0.28;
        vec3 triCanopy = (
          sampleTriNormAniso(uRockNorm, vMtnWorld, gisWorldN, vec3(0.032)) * 0.36 +
          sampleTriNormAniso(uRockNorm, vMtnWorld, gisWorldN, vec3(0.055)) * 0.40 +
          sampleTriNormAniso(uRockNorm, vMtnWorld, gisWorldN, vec3(0.14)) * 0.24
        ) * (0.64 * forestMask * (0.50 + 0.50 * distFade));
        float strataSlope = cos(strataCoord * 3.14159) * (uBiome > 1.5 ? 0.52 : 0.20) * smoothstep(0.18, 0.52, gisSlope) * (1.0 - snowMask);
        vec3 pertWorldN = normalize(gisWorldN + triRock * rockDetailAmp + triCanopy + vec3(0.0, strataSlope, 0.0));
        normal = normalize((viewMatrix * vec4(pertWorldN, 0.0)).xyz);
      `)
      .replace("#include <fog_fragment>", `
        vec3 rockLight = gl_FragColor.rgb;
        #include <fog_fragment>
        #ifdef USE_FOG
          if (cloudWeight > 0.0) {
            float sight = (vMtnWorld.y - cameraPosition.y) / max(1.0, length(vViewPosition));
            float high = smoothstep(0.027, 0.216, sight);
            float bank = smoothstep(26.0, 161.0, vMtnWorld.y + 31.0 * (macroGeo - 0.58));
            vec3 mist = fogColor * (1.0 - 0.706 * high);
            vec3 dimmed = mix(rockLight * 0.84, mist, fogFactor * 0.24);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, dimmed, cloudWeight);
            gl_FragColor.a = 1.0 - cloudWeight * (0.28 * high + 0.18 * bank + 0.12 * fogFactor);
          }
        #endif
      `);
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: false,
      aerialPerspective: true,
      cloudStrength: 0.74,
    });
  };

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = `GIS mountain range (${site})`;
  mesh.renderOrder = 12;
  mesh.userData.setCloudCover = (cover, skyOrder) => {
    const weight = THREE.MathUtils.clamp((cover - 0.61) / 0.33, 0, 1);
    if (weight === cloudWeight.value) return;
    cloudWeight.value = weight;
    mesh.renderOrder = weight ? skyOrder + 2 : 12;
    mat.blending = weight ? THREE.CustomBlending : THREE.NormalBlending;
  };
  return cullIndexedLoop(mesh, 2 * (rows - 1) * 24);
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

function woodlandAtlas() {
  const canvas = document.createElement("canvas");
  const size = 384;
  canvas.width = 5 * size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const rand = groveRandom(24355);
  ctx.lineCap = "round";
  const line = (x,y,dx,dy,w,color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(x,y);
    ctx.lineTo(x+dx,y+dy);
    ctx.stroke();
  };
  const shade = v => {
    const value = Math.min(255,Math.round(v));
    return `rgb(${value} ${value} ${Math.round(value*.91)})`;
  };
  for (let variant=0; variant<4; variant++) {
    ctx.save();
    ctx.translate(variant*size,size*.5);
    const deciduous = variant > 1;
    const phase = rand()*6;
    const spine = f => 14*Math.sin(f*7+phase);
    // Leaves overlap in the shaded core of each branch. Preserve its
    // silhouette when the tips are smaller than one mip texel.
    for (let j=0; j<76; j++) {
      const u = (j+.5)/76;
      const r = 37 * Math.sin(u*Math.PI)**.6;
      const y = spine(u) + Math.sin(25*u + phase)*r*.58;
      ctx.fillStyle = shade(89 + 27*Math.sin(u*18));
      ctx.beginPath();
      ctx.ellipse(15+322*u,y,r*.82,r*(deciduous?1.81:1.33),.6,0,Math.PI*2);
      ctx.fill();
    }
    let prev = spine(0);
    for (let branch=1; branch<=34; ++branch) {
      const f = branch/34;
      const x = 9+319*f, y = spine(f);
      line(x-9.5,prev,10,y-prev,8-6*f,"#9d744d");
      prev = y;
      const sign = branch%2 ? 1 : -1;
      const span = deciduous ? Math.sin(f*2.91+.21) : .86*Math.sin(f*2.4+.51)**.75;
      const dy = sign*(98+80*rand())*span;
      const dx = (18+69*rand())*(1-f)+6;
      line(x,y,dx,dy,deciduous?3:2.2,"#78654b");
      for (let j=0;j<15;j++) {
        const t = (j+rand())/15;
        const px = x+dx*t, py = y+dy*t;
        const tx = (14+43*rand())*(1-f*.59);
        const ty = (14+18*rand())*(rand()-.4)*sign;
        const light = (103+91*rand()+48*t+18*f)*(variant%2 ? .96:1);
        line(px,py,tx,ty,2.4,shade(light*.54));
        for (let leaf=0; leaf<11; ++leaf) {
          const r = rand();
          const sx = px + r*tx + (rand()-.5)*10;
          const sy = py + r*ty + (rand()-.5)*10;
          if (deciduous) {
            const a = 3+rand()*6;
            ctx.fillStyle = shade(light*(.72+.51*rand()));
            ctx.beginPath();
            ctx.ellipse(sx,sy,a*.8,a*1.33,4*rand(),0,Math.PI*2);
            ctx.fill();
          } else {
            line(sx,sy,3+14*rand(),(rand()-.53)*31,1.2+2.8*rand(),shade(light*(.7+.55*rand())));
          }
        }
      }
    }
    ctx.restore();
  }
  // Compact backlit silhouette between boughs. Build it from the same
  // needle sprays, so the central crown survives when the outer cards
  // become edge-on. The three layers share the original foliage draw.
  const sprays = document.createElement("canvas");
  sprays.width = 2 * size;
  sprays.height = size;
  sprays.getContext("2d").drawImage(canvas,0,0);
  ctx.save();
  ctx.translate(4*size,0);
  ctx.beginPath();
  ctx.rect(0,0,size,size);
  ctx.clip();
  for (let i=0;i<34;i++) {
    const t=i/34;
    for (const s of [-1,1]) {
      ctx.save();
      ctx.translate(192, 311-294*t+rand()*10);
      ctx.scale(s,1);
      ctx.rotate(.16+.35*rand());
      const span=(.18+.84*(1-t))*(130+66*rand());
      ctx.drawImage(sprays,(i%2)*size,0,size,size,-.14*span,-span*.24,span,span*.46);
      ctx.restore();
    }
  }
  ctx.restore();
  // A white swatch lets the colored trunk and branches share the foliage draw.
  ctx.fillStyle="#fff";
  ctx.fillRect(0,0,12,12);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

// Short tapered blades on the actual verge triangles. Biome-aware color palettes
// (emerald-olive on Alpine/Eifel; golden-ochre desert sage & dry tussocks on Sedona/GP).
// Excludes grass within 1.2 m of tire-wall/TecPro/barrier footprints and 0.35 m of FIA apex bollards.
// Cull in sections so GPU cost follows viewing distance instead of lap length.
function plantedVerge(track, group, gravel, kappa, windUniform, biome = "alpine", undergrowthMeshes = [], grassExclusions = null, carPosUniform = null) {
  const sections = [];
  let seed = 710255;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const ground = new THREE.Vector3(), tip = new THREE.Vector3();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3(), e = new THREE.Vector3();
  const barrierExcl = grassExclusions?.barriers ?? [];
  const bollardExcl = grassExclusions?.bollards ?? [];
  const pointBlocked = (px, pz, secBarriers, secBollards, extraPad = 0) => {
    for (let bi = 0; bi < secBarriers.length; bi++) {
      const fb = secBarriers[bi];
      const dx = px - fb.cx, dz = pz - fb.cz;
      if (fb.isCircle) {
        const rr = fb.r + extraPad;
        if (dx * dx + dz * dz < rr * rr) return true;
      } else {
        const lx = dx * fb.cosY - dz * fb.sinY;
        const lz = dx * fb.sinY + dz * fb.cosY;
        if (Math.abs(lx) < fb.hx + extraPad && Math.abs(lz) < fb.hz + extraPad) return true;
      }
    }
    for (let ki = 0; ki < secBollards.length; ki++) {
      const bp = secBollards[ki];
      const dx = px - bp.x, dz = pz - bp.z;
      const rr = bp.r + extraPad;
      if (dx * dx + dz * dz < rr * rr) return true;
    }
    return false;
  };
  const mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, vertexColors: true });
  const uCar = carPosUniform || { value: new THREE.Vector3(0, 0, 0) };
  mat.customProgramCacheKey = () => `ApexVergeGrass2026_v5_${biome}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windUniform;
    shader.uniforms.uCarPos = uCar;
    shader.uniforms.uGrassWetness = WORLD_ATMO.uWetness;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
uniform float uWindTime;
uniform vec3 uCarPos;
varying float vBladeH;
varying float vGrassFade;`)
      .replace("#include <begin_vertex>", `
        #include <begin_vertex>
        // Height fraction encoded along normal.y: root=104/127 (~0.819), mid=117/127 (~0.921), tip=127/127 (1.0)
        float bladeH = smoothstep(0.825, 0.992, normal.y);
        vBladeH = bladeH;
        // Smooth stochastic distance fade from 55m -> 95m (zero abrupt pop-out at 85m!)
        vec2 tuftCell = floor(position.xz * 2.2);
        float tuftHash = fract(sin(dot(tuftCell, vec2(127.1, 311.7))) * 43758.5453);
        float range = length(cameraPosition - position);
        float fadeStart = 55.0 + tuftHash * 14.0;
        float fadeEnd = 81.0 + tuftHash * 14.0;
        float farDrop = smoothstep(fadeStart, fadeEnd, range);
        vGrassFade = 1.0 - farDrop;
        transformed.y -= farDrop * (0.04 + 0.22 * bladeH);
        // Flatten verge grass cleanly within ~2.1 m around resting/wrecked car chassis
        float carActive = step(0.0001, dot(uCarPos, uCarPos));
        vec2 toCarXZ = position.xz - uCarPos.xz;
        float carDistXZ = length(toCarXZ);
        float carDistY = abs(position.y - uCarPos.y);
        float carCrush = carActive * (1.0 - smoothstep(1.85, 2.45, carDistXZ)) * (1.0 - smoothstep(1.2, 2.2, carDistY));
        vec2 pushDir = carDistXZ > 0.01 ? (toCarXZ / carDistXZ) : vec2(1.0, 0.0);
        float bendFlex = bladeH * bladeH;
        transformed.y -= carCrush * bladeH * 0.22;
        transformed.xz += pushDir * (carCrush * bladeH * 0.12);
        // Rolling 2D wind-gust noise waves + travelling macro wind-gust wave sweeping across roadside verge tufts
        vec2 wp = position.xz;
        float travelWave = 0.55 + 0.45 * sin(wp.x * 0.042 + wp.y * 0.031 - uWindTime * 1.55);
        float gustA = sin(wp.x * 0.14 + wp.y * 0.09 - uWindTime * 2.15);
        float gustB = cos(wp.x * 0.27 - wp.y * 0.21 - uWindTime * 1.45 + gustA * 1.15);
        float flutter = sin(uWindTime * 4.9 + wp.x * 1.35 + wp.y * 1.15) * 0.22;
        float gustEnv = (0.56 + 0.44 * (gustA * 0.62 + gustB * 0.38)) * travelWave;
        float sway = (gustA * 0.022 + gustB * 0.014 + flutter * 0.008) * gustEnv * (1.0 - carCrush) * vGrassFade;
        transformed.x += sway * bendFlex;
        transformed.z += sway * 0.72 * bendFlex;
        transformed.y -= abs(sway) * 0.28 * bendFlex;`);
    // Two-sided curved blades + backlit SSS translucency + grazing dew/wet sheen (respects uWetness)
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
uniform float uGrassWetness;
varying float vBladeH;
varying float vGrassFade;`)
      .replace("#include <color_fragment>", `
        #include <color_fragment>
        if (vGrassFade < 0.015) discard;
        // Deepen rain-soaked grass albedo into rich dark emerald-olive (never chalky pale)
        float gWet = clamp(uGrassWetness, 0.0, 1.0);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.56, 0.64, 0.58), gWet);`)
      .replace("#include <normal_fragment_begin>", `
        #include <normal_fragment_begin>
        normal *= faceDirection;`)
      .replace("#include <lights_fragment_end>", `
        #include <lights_fragment_end>
        {
          vec3 gView = normalize(vViewPosition);
          vec3 gSunW = normalize(uSunDir);
          vec3 gSunV = normalize((viewMatrix * vec4(gSunW, 0.0)).xyz);
          float gWet = clamp(uGrassWetness, 0.0, 1.0);
          float gNdv = clamp(abs(dot(normal, gView)), 0.0, 1.0);
          float gFres = pow(1.0 - gNdv, 3.0);
          float gSunGate = smoothstep(-0.02, 0.16, gSunW.y) * (0.20 + 0.80 * uSunDisc);
          float gSkyGate = smoothstep(0.0015, 0.014, dot(reflectedLight.indirectDiffuse, vec3(0.333)));
          // Warm backlit chlorophyll subsurface translucency along thin upper grass tips
          float gBack = pow(clamp(dot(gView, -gSunV), 0.0, 1.0), 3.4);
          vec3 gSssTint = material.diffuseColor * vec3(1.18, 1.24, 0.56);
          reflectedLight.directDiffuse += gSssTint * uSunGlowColor * (gBack * (0.24 + 0.56 * vBladeH) * gSunGate * 0.42);
          // Grazing dew & wet-blade cuticle specular sheen (roughness 0.78 dry -> 0.28 rain-slicked)
          float gBladeRough = mix(0.78, 0.28, gWet);
          float gBladeExp = mix(16.0, 56.0, 1.0 - (gBladeRough - 0.28) / 0.50);
          vec3 gHalf = normalize(gSunV + gView);
          float gSpec = pow(max(dot(normal, gHalf), 0.0), gBladeExp) * (0.04 + 0.24 * gWet) * gSunGate;
          vec3 gDewCol = mix(uSkyHorizonColor, vec3(0.76, 0.84, 0.92), 0.25);
          reflectedLight.directDiffuse += uSunGlowColor * (gSpec * (0.35 + 0.65 * vBladeH));
          reflectedLight.indirectDiffuse += gDewCol * (gFres * (0.03 + 0.16 * gWet) * (0.30 + 0.70 * vBladeH) * gSkyGate);
        }`);
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      cloudStrength: 0.65,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
  };
  const isMoab = biome === "moab";
  const isEifel = biome === "eifel";
  const pal = getBiomeGrassPalette(biome);
  const richCol = new THREE.Color(pal.richHex);
  const vergeCol = new THREE.Color(pal.vergeHex);
  const n = track.S;
  // Curved 2-segment tapered grass blades (3 triangles = 9 vertices = 27 floats per blade)
  const bladesPerClump = isMoab ? 7 : 6;
  const tuftCount = isMoab ? 52 : 90;
  for (let first = 0; first < n; first += 32) {
    // Pre-size normalized typed streams per 32-station section (zero dynamic array churn).
    const secStations = Math.min(n, first + 32) - first;
    const maxFloats = secStations * 2 * tuftCount * bladesPerClump * 27;
    const xyz = new Float32Array(maxFloats);
    const rgb = new Uint8Array(maxFloats);
    const normals = new Int8Array(maxFloats);
    let cursor = 0;

    // Pre-filter barrier & bollard exclusion zones overlapping this 32-station section
    let secMinX = Infinity, secMaxX = -Infinity, secMinZ = Infinity, secMaxZ = -Infinity;
    for (let si = first; si < Math.min(n, first + 32); si++) {
      const c = track.center[si];
      if (c[0] < secMinX) secMinX = c[0];
      if (c[0] > secMaxX) secMaxX = c[0];
      if (c[2] < secMinZ) secMinZ = c[2];
      if (c[2] > secMaxZ) secMaxZ = c[2];
    }
    const secPad = 24;
    const secBarriers = barrierExcl.filter((fb) =>
      fb.cx + fb.boundR >= secMinX - secPad && fb.cx - fb.boundR <= secMaxX + secPad &&
      fb.cz + fb.boundR >= secMinZ - secPad && fb.cz - fb.boundR <= secMaxZ + secPad,
    );
    const secBollards = bollardExcl.filter((bp) =>
      bp.x + bp.r >= secMinX - secPad && bp.x - bp.r <= secMaxX + secPad &&
      bp.z + bp.r >= secMinZ - secPad && bp.z - bp.r <= secMaxZ + secPad,
    );

    const pushVert = (vx, vy, vz, cr, cg, cb, nx, ny, nz) => {
      xyz[cursor] = vx; xyz[cursor + 1] = vy; xyz[cursor + 2] = vz;
      rgb[cursor] = cr; rgb[cursor + 1] = cg; rgb[cursor + 2] = cb;
      normals[cursor] = nx; normals[cursor + 1] = ny; normals[cursor + 2] = nz;
      cursor += 3;
    };

    for (let i = first; i < Math.min(n, first + 32); i++) for (const side of [0, 1]) {
      if (gravel.has(i * 2 + side) || gravel.has(((i + 1) % n) * 2 + side)) continue;
      const j = (i + 1) % n, edge = 1 + side, outer = side * 3;
      a.fromArray(track.verts, 3 * (4 * i + edge));
      b.fromArray(track.verts, 3 * (4 * i + outer));
      d.fromArray(track.verts, 3 * (4 * j + edge));
      e.fromArray(track.verts, 3 * (4 * j + outer));
      // Match track.js's -0.04 m inner road-edge terrain depression so blade roots sit in turf
      a.y -= 0.04;
      d.y -= 0.04;
      const width = a.distanceTo(b);
      let nearKerb = false;
      for (let dk = -3; dk <= 3; dk++) {
        if (Math.abs(kappa[(i + dk + n) % n]) > KERB_KAPPA) { nearKerb = true; break; }
      }
      // Stay cleanly outside sculpted kerbs + tapered Astroturf pads (<= 1.96 m)
      // and leave a crisp 0.72 m concrete/dirt verge shoulder on straights
      const clear = nearKerb ? 2.24 : 0.72;
      if (width <= clear + 0.45) continue;
      const vigor = 0.86 + 0.18 * Math.sin(i * 0.43 + side * 3);
      const availSpan = width - clear - 0.26;
      const nearSpan = Math.min(availSpan, nearKerb ? 3.6 : 4.1);
      for (let tuft = 0; tuft < tuftCount; tuft++) {
        const u = rand();
        // Organic scalloped verge edge + dense near-shoulder clumping with sparse outer tail
        const edgeJitter = nearKerb ? 0 : Math.max(0, Math.sin((i + u) * 0.58 + side * 2.1) * 0.09 + rand() * 0.14);
        const dOut = clear + edgeJitter + (rand() < 0.84 ? nearSpan * (rand() ** 2.1) : availSpan * (rand() ** 1.45));
        const v = Math.min(0.99, dOut / width);
        ground.lerpVectors(a, d, u).lerp(tip.lerpVectors(b, e, u), v);
        // Never allow grass tufts or splayed curved blades to poke through barriers, tire walls, or FIA apex bollards
        if (pointBlocked(ground.x, ground.z, secBarriers, secBollards, 0.36)) continue;
        // Organic world-space clumping field across all biomes
        const clumpField = Math.sin(ground.x * 0.41 + Math.cos(ground.z * 0.33) * 1.35)
          * Math.cos(ground.z * 0.45 - Math.sin(ground.x * 0.27) * 1.15);
        if (isMoab) {
          if (clumpField < -0.04) continue;
        } else if (clumpField < -0.38 && rand() < 0.72) {
          continue;
        }
        const clumpBoost = 0.78 + 0.40 * (0.5 + 0.5 * clumpField);
        const edgeTaper = nearKerb ? 1.0 : Math.min(1.0, Math.max(0.58, (dOut - clear) / 0.85));
        // Natural shorter height range (0.11 - 0.24 m), zero giant spiky triangles!
        const baseTuftH = Math.min(0.24, Math.max(0.11, (isMoab ? (0.11 + rand() * 0.09) : (0.12 + rand() * 0.10)) * vigor * clumpBoost * edgeTaper));
        const dry = rand() ** (isMoab ? 1.35 : 1.75);
        const thatch = !isMoab && rand() < 0.24 ? (0.28 + 0.44 * rand()) : 0;
        let midR, midG, midB;
        if (isMoab) {
          // Warm golden-ochre dry bunchgrass & muted silvery-olive desert sagebrush
          const sage = rand() < 0.38;
          if (sage) {
            midR = 0.25 + 0.08 * dry;
            midG = 0.27 + 0.06 * dry;
            midB = 0.18 + 0.04 * dry;
          } else {
            midR = 0.38 + 0.14 * dry;
            midG = 0.28 + 0.08 * dry;
            midB = 0.14 + 0.04 * dry;
          }
        } else if (isEifel) {
          // Desaturated realistic European olive-moss meadow with subtle straw thatch (zero neon lime!)
          midR = 0.155 + 0.135 * dry + 0.12 * thatch;
          midG = 0.215 + 0.065 * dry + 0.06 * thatch;
          midB = 0.080 + 0.032 * dry - 0.01 * thatch;
        } else {
          // Natural deep alpine olive-sage turf with sun-warmed straw tips (zero neon lime!)
          midR = 0.170 + 0.145 * dry + 0.12 * thatch;
          midG = 0.228 + 0.068 * dry + 0.06 * thatch;
          midB = 0.088 + 0.034 * dry - 0.01 * thatch;
        }
        // 3-stop organic gradient: deep-soil root AO -> realistic olive mid-stem -> sun-warmed olive-straw tip
        const nearSoil = Math.max(0, 1 - dOut / 1.2);
        const soilMix = isMoab ? nearSoil * 0.45 : nearSoil * 0.18;
        const bgR = richCol.r * (1 - soilMix) + vergeCol.r * soilMix;
        const bgG = richCol.g * (1 - soilMix) + vergeCol.g * soilMix;
        const bgB = richCol.b * (1 - soilMix) + vergeCol.b * soilMix;

        const rR = Math.min(255, Math.round(255 * (bgR * 0.56 + 0.045)));
        const rG = Math.min(255, Math.round(255 * (bgG * 0.56 + 0.048)));
        const rB = Math.min(255, Math.round(255 * (bgB * 0.52 + 0.028)));

        const mR = Math.min(255, Math.round(255 * (midR * 0.68 + bgR * 0.42)));
        const mG = Math.min(255, Math.round(255 * (midG * 0.68 + bgG * 0.42)));
        const mB = Math.min(255, Math.round(255 * (midB * 0.68 + bgB * 0.42)));

        const tR = Math.min(255, Math.round(255 * Math.min(0.68, midR * 1.28 + 0.055)));
        const tG = Math.min(255, Math.round(255 * Math.min(0.62, midG * 1.18 + 0.042)));
        const tB = Math.min(255, Math.round(255 * Math.min(0.36, midB * 0.96 + 0.018)));

        const spread = isMoab ? 0.28 : 0.32;
        for (let blade = 0; blade < bladesPerClump; blade++) {
          const angle = (blade / bladesPerClump) * 6.283 + (rand() - 0.5) * 0.95;
          // Slender natural blade half-width (1.1..1.8 cm) — zero blocky triangles
          const w = (isMoab ? 0.011 : 0.012) + rand() * 0.007;
          const ox = (rand() - 0.5) * spread, oz = (rand() - 0.5) * spread;
          const x = ground.x + ox, z = ground.z + oz, y = ground.y - 0.018;
          const dx = w * Math.sin(angle), dz = w * Math.cos(angle);
          const bh = Math.min(0.24, Math.max(0.11, baseTuftH * (0.76 + 0.42 * rand())));

          // Graceful outward parabolic arch radiating away from tuft core
          const oLen = Math.hypot(ox, oz) || 1;
          const bendAmt = bh * (0.38 + rand() * 0.34);
          const bendX = (ox / oLen) * bendAmt + Math.cos(angle) * (0.015 + rand() * 0.022);
          const bendZ = (oz / oLen) * bendAmt - Math.sin(angle) * (0.015 + rand() * 0.022);

          // Segment 1 (root -> mid-stem, width tapers to 0.58x, gentle curve 0.34x bend)
          const mx = x + bendX * 0.34, mz = z + bendZ * 0.34, my = y + bh * 0.56;
          const mdx = dx * 0.58, mdz = dz * 0.58;
          // Segment 2 (mid-stem -> gracefully drooping tapered tip at 0.95x bh)
          const tx = x + bendX, tz = z + bendZ, ty = y + bh * 0.95;

          const nx = Math.max(-127, Math.min(127, Math.round(1180 * dz)));
          const nz = Math.max(-127, Math.min(127, Math.round(-1180 * dx)));

          // Tri 1: baseL -> baseR -> midR
          pushVert(x - dx, y, z - dz, rR, rG, rB, nx, 104, nz);
          pushVert(x + dx, y, z + dz, rR, rG, rB, nx, 104, nz);
          pushVert(mx + mdx, my, mz + mdz, mR, mG, mB, nx, 117, nz);
          // Tri 2: baseL -> midR -> midL
          pushVert(x - dx, y, z - dz, rR, rG, rB, nx, 104, nz);
          pushVert(mx + mdx, my, mz + mdz, mR, mG, mB, nx, 117, nz);
          pushVert(mx - mdx, my, mz - mdz, mR, mG, mB, nx, 117, nz);
          // Tri 3: midL -> midR -> tip
          pushVert(mx - mdx, my, mz - mdz, mR, mG, mB, nx, 117, nz);
          pushVert(mx + mdx, my, mz + mdz, mR, mG, mB, nx, 117, nz);
          pushVert(tx, ty, tz, tR, tG, tB, nx, 127, nz);
        }
      }
    }
    if (!cursor) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(xyz.slice(0, cursor), 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(normals.slice(0, cursor), 3, true));
    geo.setAttribute("color", new THREE.BufferAttribute(rgb.slice(0, cursor), 3, true));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = "Grass verge";
    mesh.receiveShadow = true;
    group.add(mesh);
    sections.push(mesh);
  }
  return (camera) => {
    for (const mesh of sections) {
      const ball = mesh.geometry.boundingSphere;
      mesh.visible = ball.center.distanceToSquared(camera.position) < (ball.radius + 98) ** 2;
      mesh.castShadow = false;
    }
    for (const um of undergrowthMeshes) {
      const ball = um.boundingSphere;
      if (ball) {
        // Shader fades undergrowth seamlessly across 155-185 m; hide well past full dissolve (195 m)
        um.visible = ball.center.distanceToSquared(camera.position) < (ball.radius + 195) ** 2;
      }
    }
  };
}

// Spirals of curved, drooping 3D boughs around a separate textured 8-sided tapered
// bark trunk with root flare. Zero flat 2D spruce X-cards; radial crown-center AO baked
// into foliage vertex colors (0.42 cool interior -> 1.0 warm sunlit tips).
function woodlandGeometry(broad, distant) {
  const pos = [], uv = [], normal = [], color = [], ix = [];
  const bPos = [], bUv = [], bNorm = [], bCol = [], bIx = [];
  const rand = groveRandom(broad ? 5801 : distant ? 221 : 9127);
  const height = broad ? 5.8 : 7.4;
  const trunkHeight = broad ? height * 0.66 : height * 0.94;
  const crownCy = broad ? 3.55 : 3.65;
  const crownRx = broad ? 2.65 : 2.45;
  const crownRy = broad ? 2.45 : 3.65;

  // Multi-ring tapered 8-sided trunk with organic root flare & clean cylindrical UVs
  const buildTrunk = () => {
    const sides = distant ? 5 : 8;
    const rBase = broad ? 0.195 : 0.145;
    const rings = [
      { y: -0.45, r: rBase * 1.56, flute: 0.14, ao: 0.50 },
      { y: 0.04, r: rBase * 1.32, flute: 0.11, ao: 0.66 },
      { y: 0.55, r: rBase * 1.04, flute: 0.04, ao: 0.86 },
      { y: trunkHeight * 0.42, r: rBase * 0.72, flute: 0.0, ao: 0.84 },
      { y: trunkHeight * 0.76, r: rBase * 0.38, flute: 0.0, ao: 0.60 },
      { y: trunkHeight, r: 0.024, flute: 0.0, ao: 0.48 },
    ];
    const base = bPos.length / 3;
    const stride = sides + 1;
    for (let rIdx = 0; rIdx < rings.length; rIdx++) {
      const ring = rings[rIdx];
      const swayX = broad ? Math.sin(ring.y * 0.55) * 0.07 : 0;
      const swayZ = broad ? Math.cos(ring.y * 0.48) * 0.05 : 0;
      const vCoord = (ring.y + 0.45) * 0.45;
      for (let j = 0; j <= sides; j++) {
        const phi = (j / sides) * Math.PI * 2;
        const fluteMul = 1 + ring.flute * Math.cos(3 * phi + 0.5);
        const rad = ring.r * fluteMul;
        const cx = Math.cos(phi), cz = Math.sin(phi);
        bPos.push(swayX + cx * rad, ring.y, swayZ + cz * rad);
        bNorm.push(cx, 0.06, cz);
        bUv.push((j / sides) * 2.0, vCoord);
        bCol.push(ring.ao, ring.ao * 0.99, ring.ao * 0.97);
      }
    }
    for (let rIdx = 0; rIdx < rings.length - 1; rIdx++) {
      const rowA = base + rIdx * stride;
      const rowB = base + (rIdx + 1) * stride;
      for (let j = 0; j < sides; j++) {
        bIx.push(rowA + j, rowA + j + 1, rowB + j, rowA + j + 1, rowB + j + 1, rowB + j);
      }
    }
  };
  buildTrunk();

  // Tapered bark limb tube with seamless cylindrical UVs & interior AO
  const addBarkLimb = (a, b, r0, r1, sides = 5, ao0 = 0.74, ao1 = 0.56) => {
    const axis = b.clone().sub(a);
    const len = axis.length();
    if (len < 1e-4) return;
    const z = axis.divideScalar(len);
    const ref = Math.abs(z.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
    const x = ref.cross(z).normalize();
    const y = z.clone().cross(x);
    const radial = new THREE.Vector3();
    const base = bPos.length / 3;
    const stride = sides + 1;
    for (let j = 0; j <= sides; j++) {
      const phi = (j / sides) * Math.PI * 2;
      radial.copy(x).multiplyScalar(Math.cos(phi)).addScaledVector(y, Math.sin(phi));
      bPos.push(a.x + radial.x * r0, a.y + radial.y * r0, a.z + radial.z * r0);
      bNorm.push(radial.x, radial.y, radial.z);
      bUv.push((j / sides) * 1.4, 0.0);
      bCol.push(ao0, ao0 * 0.99, ao0 * 0.97);

      bPos.push(b.x + radial.x * r1, b.y + radial.y * r1, b.z + radial.z * r1);
      bNorm.push(radial.x, radial.y, radial.z);
      bUv.push((j / sides) * 1.4, len * 0.55);
      bCol.push(ao1, ao1 * 0.99, ao1 * 0.97);
    }
    for (let j = 0; j < sides; j++) {
      const i0 = base + j * 2;
      const i1 = base + (j + 1) * 2;
      bIx.push(i0, i1, i0 + 1, i1, i1 + 1, i0 + 1);
    }
  };

  const tmpN = new THREE.Vector3();
  const pushFoliageVert = (vx, vy, vz, uCoord, vCoord, localLight) => {
    pos.push(vx, vy, vz);
    let rShell, hNorm;
    if (broad) {
      hNorm = THREE.MathUtils.clamp((vy - 1.2) / 4.8, 0, 1);
      rShell = Math.min(1, Math.hypot(vx / crownRx, (vy - crownCy) / crownRy, vz / crownRx));
      tmpN.set(vx / crownRx, (vy - crownCy) / crownRy * 0.65 + 0.68, vz / crownRx).normalize();
    } else {
      hNorm = THREE.MathUtils.clamp((vy - 1.0) / (height - 0.8), 0, 1);
      const coneR = Math.max(0.45, 2.55 * Math.pow(Math.max(0.08, 1.04 - hNorm), 0.72));
      rShell = Math.min(1, Math.hypot(vx, vz) / coneR);
      tmpN.set((vx / Math.max(0.4, coneR)) * 0.85, 0.78 + hNorm * 0.44, (vz / Math.max(0.4, coneR)) * 0.85).normalize();
    }
    normal.push(tmpN.x, tmpN.y, tmpN.z);
    uv.push(uCoord, vCoord);
    // Volumetric radial crown-center AO: 0.42 cool interior core -> 1.0 warm sunlit outer tips
    const shell = THREE.MathUtils.clamp(0.64 * rShell + 0.36 * hNorm, 0, 1);
    const ao = (0.42 + 0.58 * Math.pow(shell, 0.82)) * localLight;
    const cR = Math.min(1.06, ao * THREE.MathUtils.lerp(0.86, 1.04, shell));
    const cG = Math.min(1.06, ao * THREE.MathUtils.lerp(0.95, 1.02, shell));
    const cB = Math.min(1.06, ao * THREE.MathUtils.lerp(1.06, 0.91, shell));
    color.push(cR, cG, cB);
  };

  const bough = (origin, phi, len, width, rise, roll, light, slot, forceSegs = 0) => {
    const start = pos.length / 3;
    const segments = forceSegs || (distant ? 1 : 2);
    const dx = Math.cos(phi), dz = Math.sin(phi);
    const cosR = Math.cos(roll);
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      for (const side of [-1, 1]) {
        const lateral = side * width * (broad ? 1 - t * 0.24 : 1 - 0.38 * t);
        const lift = t * (1 - t) * (broad ? 0.65 : 0.22) * len + lateral * Math.sin(roll + t * 0.16);
        const vx = origin.x + dx * len * t - dz * lateral * cosR;
        const vy = origin.y + rise * t + lift;
        const vz = origin.z + dz * len * t + dx * lateral * cosR;
        pushFoliageVert(vx, vy, vz, (slot + 0.014 + t * 0.972) / 5, 0.5 + side * 0.49, light);
      }
      const v = start + 2 * i;
      if (i < segments) ix.push(v, v + 1, v + 2, v + 2, v + 1, v + 3);
    }
  };

  if (broad) {
    // Forked central leader with separate textured bark limbs & clustered volumetric foliage crowns
    for (let i = 0; i < 13; ++i) {
      const h = i / 13;
      const phi = i * 2.4 + 0.49 * rand();
      const span = (1.10 + 0.71 * rand()) * (1 - 0.68 * h);
      const base = new THREE.Vector3(0, 1.13 + 2.42 * h, 0);
      const end = new THREE.Vector3(span * Math.cos(phi), 2.35 + 2.4 * h + 0.37 * rand(), span * Math.sin(phi));
      addBarkLimb(base, end, 0.092 * (1 - 0.58 * h), 0.024, distant ? 4 : 5, 0.72, 0.56);
      const count = distant ? 3 : 5;
      for (let j = 0; j < count; j++) {
        const angle = phi + 4.1 * (j / count - 0.42) + 0.32 * rand();
        const length = 1.28 + 0.49 * rand();
        bough(end, angle, length, 1.24 + rand() * 0.58,
          -0.69 + 1.76 * rand(), 2.48 * (rand() - 0.5), 0.90 + 0.16 * rand(), 2 + ((i + j) % 2));
      }
    }
  } else {
    // Pure 3D layered conifer whorls + darker interior needle clusters (ZERO flat 2D vertical X-cards!)
    if (!distant) {
      // Subtle lower woody deadwood stubs along bare lower pine bole
      for (let s = 0; s < 5; s++) {
        const sy = 1.1 + s * 0.34 + rand() * 0.18;
        const sphi = s * 2.35 + rand() * 0.7;
        const slen = 0.42 + rand() * 0.32;
        addBarkLimb(
          new THREE.Vector3(0, sy, 0),
          new THREE.Vector3(Math.cos(sphi) * slen, sy - 0.16, Math.sin(sphi) * slen),
          0.036, 0.012, 4, 0.68, 0.58,
        );
      }
    }

    const tiers = distant ? 9 : 16;
    for (let i = 0; i < tiers; i++) {
      const k = i / (tiers - 1), h = 0.19 + 0.76 * k;
      const reach = (2.52 - 0.14 * Math.sin(24 * h)) * Math.pow(1.045 - k, 0.74) + 0.08;
      const phase = i * 2.399 + rand() * 0.85;
      const count = distant ? 5 : (k < 0.62 ? 6 : 5);
      for (let j = 0; j < count; j++) {
        const phi = phase + (Math.PI * 2 * (j + rand() * 0.32)) / count;
        const start = new THREE.Vector3(0, height * h + (rand() - 0.5) * 0.32, 0);
        const len = reach * (0.84 + 0.30 * rand());
        const width = (distant ? 1.56 : 1.28) * Math.min(0.08 + len * 0.86, 1.18 + 0.26 * rand());
        const drop = -(0.40 + 0.52 * rand()) * len * 0.66 + 0.12 * k;
        bough(start, phi, len, width, drop, (j % 2 ? 1 : -1) * (0.24 + 0.44 * rand()),
          0.92 + 0.14 * rand(), (i + j) % 2);
      }
    }

    // Darker volumetric interior 3D needle-cluster sprays filling the inner crown core cleanly
    const innerClusters = distant ? 10 : 32;
    for (let c = 0; c < innerClusters; c++) {
      const k = c / Math.max(1, innerClusters - 1);
      const h = 0.22 + 0.70 * k;
      const reach = 2.35 * Math.pow(1.04 - k, 0.75) + 0.12;
      const phi = c * 2.39996 + rand() * 0.45;
      const start = new THREE.Vector3(Math.cos(phi) * 0.08, height * h + (rand() - 0.5) * 0.24, Math.sin(phi) * 0.08);
      const len = reach * (0.40 + 0.26 * rand());
      const width = Math.min(1.08, 0.46 + len * 0.72);
      const drop = -0.22 * len + (rand() - 0.5) * 0.35;
      const roll = (c % 2 ? 1 : -1) * (0.48 + 0.55 * rand());
      bough(start, phi, len, width, drop, roll, 0.84 + 0.10 * rand(), c % 2, 1);
    }

    // Pointed 3D apical spire crown tuft at top so silhouette tapers naturally from 360 degrees
    const spireCount = distant ? 4 : 6;
    for (let s = 0; s < spireCount; s++) {
      const phi = (s / spireCount) * Math.PI * 2 + rand() * 0.35;
      const start = new THREE.Vector3(0, height * (0.88 + 0.05 * rand()), 0);
      bough(start, phi, 0.58 + 0.28 * rand(), 0.46 + 0.16 * rand(),
        0.55 + 0.26 * rand(), (s % 2 ? 1 : -1) * 0.36, 0.98 + 0.06 * rand(), s % 2, 1);
    }
  }

  const foliageGeo = new THREE.BufferGeometry();
  for (const [key, values] of [["position", pos], ["normal", normal], ["uv", uv], ["color", color]]) {
    foliageGeo.setAttribute(key, new THREE.Float32BufferAttribute(values, key === "uv" ? 2 : 3));
  }
  foliageGeo.setIndex(ix);
  foliageGeo.computeBoundingSphere();

  const barkGeo = new THREE.BufferGeometry();
  for (const [key, values] of [["position", bPos], ["normal", bNorm], ["uv", bUv], ["color", bCol]]) {
    barkGeo.setAttribute(key, new THREE.Float32BufferAttribute(values, key === "uv" ? 2 : 3));
  }
  barkGeo.setIndex(bIx);
  barkGeo.computeVertexNormals();
  barkGeo.computeBoundingSphere();

  return { foliageGeo, barkGeo };
}

/** Compact 3D shrub/bramble/fern cluster geometry using existing foliage atlas slots (unit height ~1.0m). */
function undergrowthGeometry(isFern) {
  const pos = [], uv = [], normal = [], color = [], ix = [];
  const rand = groveRandom(isFern ? 44129 : 88217);
  const fronds = isFern ? 9 : 8;
  const tmpN = new THREE.Vector3();

  for (let f = 0; f < fronds; f++) {
    const phi = (f / fronds) * Math.PI * 2 + (rand() - 0.5) * 0.42;
    const dx = Math.cos(phi), dz = Math.sin(phi);
    const len = isFern ? (0.85 + rand() * 0.45) : (0.72 + rand() * 0.42);
    const width = isFern ? (0.44 + rand() * 0.18) : (0.58 + rand() * 0.26);
    const rise = isFern ? (0.48 + rand() * 0.36) : (0.64 + rand() * 0.42);
    const roll = (f % 2 ? 1 : -1) * (isFern ? (0.18 + rand() * 0.26) : (0.35 + rand() * 0.55));
    const cosR = Math.cos(roll), sinR = Math.sin(roll);
    const slot = isFern ? (f % 2) : (2 + (f % 2));
    const start = pos.length / 3;
    const segs = 2;

    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const arch = isFern ? (Math.sin(t * Math.PI) * 0.36 * len) : (t * (1 - t) * 0.42 * len);
      const yBase = -0.10 + rise * t + arch - (isFern ? t * t * 0.22 * len : 0);
      for (const side of [-1, 1]) {
        const lat = side * width * (1 - t * (isFern ? 0.48 : 0.28));
        const vx = dx * (0.06 + len * t) - dz * lat * cosR;
        const vy = Math.max(-0.14, yBase + lat * sinR);
        const vz = dz * (0.06 + len * t) + dx * lat * cosR;
        pos.push(vx, vy, vz);
        tmpN.set(vx * 0.65, 0.85 + Math.max(0, vy) * 0.4, vz * 0.65).normalize();
        normal.push(tmpN.x, tmpN.y, tmpN.z);
        uv.push((slot + 0.02 + t * 0.96) / 5, 0.5 + side * 0.48);
        // Ground-contact AO (0.42 at root core -> 1.0 at sunlit outer tips)
        const shell = THREE.MathUtils.clamp(0.55 * t + 0.45 * THREE.MathUtils.clamp((vy + 0.10) / 1.05, 0, 1), 0, 1);
        const ao = 0.42 + 0.58 * Math.pow(shell, 0.85);
        color.push(
          ao * THREE.MathUtils.lerp(0.86, 1.03, shell),
          ao * THREE.MathUtils.lerp(0.95, 1.02, shell),
          ao * THREE.MathUtils.lerp(1.04, 0.92, shell),
        );
      }
      const v = start + 2 * i;
      if (i < segs) ix.push(v, v + 1, v + 2, v + 2, v + 1, v + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  for (const [key, values] of [["position", pos], ["normal", normal], ["uv", uv], ["color", color]]) {
    geo.setAttribute(key, new THREE.Float32BufferAttribute(values, key === "uv" ? 2 : 3));
  }
  geo.setIndex(ix);
  geo.computeBoundingSphere();
  return geo;
}

/** Sculpted angular stratified terracotta sandstone rock outcrop/boulder geometry for Moab/Sedona desert. */
function sandstoneRockGeometry() {
  const geo = new THREE.IcosahedronGeometry(1.0, 2);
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

// Partition the forest into stands so the GPU can skip off-camera trees.
// Emits separate instanced foliage canopies and textured bark trunks per stand.
function plantStands(group, trees, leafMat, barkMat, broad, distant, palette, rand, distToTrack = null) {
  if (!trees.length) return;
  const { foliageGeo, barkGeo } = woodlandGeometry(broad, distant);
  const stands = new Map();
  const q = new THREE.Quaternion(), euler = new THREE.Euler();
  const scale = new THREE.Vector3(), matrix = new THREE.Matrix4(), tint = new THREE.Color();
  const barkTint = new THREE.Color();
  const patch = distant ? 340 : 260;
  for (const tree of trees) {
    // Separate mid-distance shadow-casting stands (<=115m) from far valley non-shadow stands so larger
    // spatial patches drop draw calls ~70% without losing any trackside woodland shadows!
    const nearShadowBand = (distant && distToTrack && distToTrack(tree.p.x, tree.p.z) <= 115) ? 1 : 0;
    const id = `${nearShadowBand}|${Math.floor(tree.p.x / patch)}|${Math.floor(tree.p.z / patch)}`;
    if (!stands.has(id)) stands.set(id, { nearShadow: Boolean(nearShadowBand), members: [] });
    stands.get(id).members.push(tree);
  }
  const hues = palette.map((c) => new THREE.Color(c));
  const barkHues = [0xe4dbd2, 0xd4cbc2, 0xcac0b6, 0xddd2c6].map((c) => new THREE.Color(c));
  for (const { nearShadow, members } of stands.values()) {
    const skipShadow = distant && !nearShadow;
    const canopyMesh = new THREE.InstancedMesh(foliageGeo, leafMat, members.length);
    canopyMesh.name = distant ? "Valley timber" : broad ? "Broadleaf canopy" : "Spruce canopy";
    canopyMesh.castShadow = !skipShadow;
    if (skipShadow) {
      canopyMesh.userData.skipShadowCast = true;
      // Distant outer-valley timber (>115m) is sub-pixel inside 128px PaintProbe / 256px mirrors / 512px wet puddle;
      // near/mid woodlands (<=115m) + full Alpine mountain massif stay 100% rendered (-200K tris/secondary pass!).
      canopyMesh.userData.skipProbe = true;
    }
    canopyMesh.receiveShadow = true;

    const trunkMesh = new THREE.InstancedMesh(barkGeo, barkMat, members.length);
    trunkMesh.name = distant ? "Valley trunks" : broad ? "Broadleaf trunks" : "Spruce trunks";
    // Distant valley tree trunks sit inside shaded canopies — skipping their shadow pass saves ~132K tris/frame with zero visual loss.
    const skipTrunkShadow = skipShadow || distant;
    trunkMesh.castShadow = !skipTrunkShadow;
    if (skipTrunkShadow) trunkMesh.userData.skipShadowCast = true;
    // Tree canopies carry the full green woodland silhouette in 128px paint cubemaps & 256px mirrors;
    // skipping trunks from PROBE_LAYER saves ~20 draws/pass in PaintProbe & mirrors with 0% visual diff.
    trunkMesh.userData.skipProbe = true;
    trunkMesh.receiveShadow = true;

    members.forEach((tree, i) => {
      q.setFromEuler(euler.set(tree.leanX, tree.rot, tree.leanZ));
      scale.set(tree.scale, tree.scale * tree.stretchY, tree.scale);
      matrix.compose(tree.p, q, scale);
      canopyMesh.setMatrixAt(i, matrix);
      trunkMesh.setMatrixAt(i, matrix);

      const variation = rand();
      tint.copy(hues[Math.floor(variation * hues.length)]);
      tint.multiplyScalar(0.84 + 0.30 * ((variation * 17) % 1));
      canopyMesh.setColorAt(i, tint);

      barkTint.copy(barkHues[Math.floor(((variation * 13) % 1) * barkHues.length)]);
      barkTint.multiplyScalar(0.88 + 0.22 * ((variation * 29) % 1));
      trunkMesh.setColorAt(i, barkTint);
    });
    canopyMesh.instanceMatrix.needsUpdate = true;
    if (canopyMesh.instanceColor) canopyMesh.instanceColor.needsUpdate = true;
    canopyMesh.computeBoundingSphere();
    trunkMesh.instanceMatrix.needsUpdate = true;
    if (trunkMesh.instanceColor) trunkMesh.instanceColor.needsUpdate = true;
    trunkMesh.computeBoundingSphere();
    canopyMesh.renderOrder = distant ? 5 : 4;
    trunkMesh.renderOrder = distant ? 5 : 4;
    group.add(trunkMesh, canopyMesh);
  }
}

// ---------------------------------------------------------------------------
// Main Ambience Builder
// ---------------------------------------------------------------------------

/** @returns THREE.Group (userData.glowMaterials, userData.setStartLights, userData.updateAmbience). */
export function buildAmbience(track, hash = null, heroAssets = null) {
  const group = new THREE.Group();
  const glowMaterials = [];
  group.userData.glowMaterials = glowMaterials;
  const windUniform = { value: 0 };
  const carPosUniform = { value: new THREE.Vector3(0, 0, 0) };
  const crowdCheerUniform = { value: 0 };
  const flagModeUniform = { value: 0.0 };
  const crowdFlagPhaseUniform = { value: 0.0 };
  const marshalPhaseUniform = { value: 0.0 };
  const crowdReaction = createCrowdReactionUniforms();
  const crowdStands = [];
  const photoSites = [];
  let crowdWaveHalfL = 0;
  let explicitFlagMode = null;
  const grandstands = [];
  const fenceRipple = {
    pos: { value: new THREE.Vector3(0, -9999, 0) },
    state: { value: new THREE.Vector4(0, 0, 16, 0) },
  };
  let fenceRippleAmp = 0;
  let fenceRippleAge = 0;
  let fenceRippleLastTime = -1;
  const n = track.S;
  const props = track.props && track.props.length ? track.props : null;

  const layout = buildWorldLayout(track, hash);
  const worldColliders = layout.worldColliders;
  const destructibleById = new Map();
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
  const tireWallRecords = [];
  const tiresByProp = new Map();
  const eifelHillConifers = [];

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
  const visualRand = groveRandom((forestSeed ^ 0x243f6a88) >>> 0);
  const gravelRand = groveRandom((forestSeed ^ 0x85a308d3) >>> 0);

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

  const groundTex = grassTexture();
  const groundNorm = grassNormalMap();
  let groundGeo;
  if (biome === "moab") {
    // Subdivided radial canyon disc (64 rings x 112 segs) sculpted with undulating canyon washes,
    // dry red-rock arroyos & terraced sandstone benches blending organically into GIS mesa foothills.
    const rings = 64, segs = 112, discR = Math.max(maxR + 460, moabFoothillEnd + 220);
    const vertCount = 1 + rings * segs;
    const gPosArr = new Float32Array(vertCount * 3);
    const gUvArr = new Float32Array(vertCount * 2);
    const gColArr = new Float32Array(vertCount * 3);
    const setGroundVert = (idx, lx, lz) => {
      const wx = cx + lx, wz = cz + lz;
      const s = moabValleySample(wx, wz);
      gPosArr[idx * 3] = lx;
      gPosArr[idx * 3 + 1] = s.yOff;
      gPosArr[idx * 3 + 2] = lz;
      gUvArr[idx * 2] = wx * 0.065;
      gUvArr[idx * 2 + 1] = wz * 0.065;
      // Continuous warm red-ochre/terracotta ground coloring across bend basins, arroyos & sandstone foothills
      const strataBand = 0.5 + 0.5 * Math.sin(s.yOff * 0.72 + Math.sin(wx * 0.012 + wz * 0.009) * 1.4);
      const foothillBlend = s.foothillT * s.corridorFade;
      const baseWarm = smoothstep01(12, 34, s.dTrack);
      const benchT = Math.min(1, smoothstep01(0.45, 4.8, s.yOff) + foothillBlend * (0.42 + 0.34 * strataBand));
      const washT = (1 - s.washMask) * s.corridorFade * (1 - foothillBlend * 0.55);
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
    groundGeo = new THREE.BufferGeometry();
    groundGeo.setAttribute("position", new THREE.BufferAttribute(gPosArr, 3));
    groundGeo.setAttribute("uv", new THREE.BufferAttribute(gUvArr, 2));
    groundGeo.setAttribute("color", new THREE.BufferAttribute(gColArr, 3));
    groundGeo.setIndex(gIdx);
    groundGeo.computeVertexNormals();
    groundGeo.computeBoundingSphere();
  } else {
    groundGeo = new THREE.CircleGeometry(maxR + 460, 64);
    groundGeo.rotateX(-Math.PI / 2);
    // World-space UVs matching track.js terrainGeo (0.065 cyc/m) so track apron melts invisibly into valley floor
    const gPos = groundGeo.attributes.position;
    const gUv = groundGeo.attributes.uv;
    for (let v = 0; v < gPos.count; v++) {
      gUv.setXY(v, (cx + gPos.getX(v)) * 0.065, (cz + gPos.getZ(v)) * 0.065);
    }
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
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.position.set(cx, groundY - 0.02, cz);
  ground.receiveShadow = true;
  ground.renderOrder = 10;
  group.add(ground);

  // Distinct horizons make orientation possible even away from split boards.
  const ridgeProfile = club
    ? { limestone:0x748052, treeLine:64, height:106, snow:500, rolling:true }
    : ridge ? { limestone:0xb46a49, treeLine:32, height:202, snow:500, mesa:true }
    : { limestone:0x5f6571, treeLine:62, height:189, snow:118 };
  const rock = rockTexture();
  if (heroAssets?.gis?.dem && heroAssets?.gis?.normMap && heroAssets?.gis?.geoMap) {
    group.add(gisMountainRange(new THREE.Vector3(cx, groundY, cz), maxR, heroAssets.gis, ridgeProfile, rock));
  } else {
    for (const layer of [0,1,2]) {
      group.add(mountainRange(new THREE.Vector3(cx,groundY,cz),maxR,ridgeProfile,
        landscapeSeeds[layer],layer,rock));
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
    color: 0x1e242e, roughness: 0.36, metalness: 0.78, envMapIntensity: 1.2,
  }), "ApexArchSteel2026_v1");
  const archSteelLightMat = wireAtmo(new THREE.MeshStandardMaterial({
    color: 0x5c6674, roughness: 0.44, metalness: 0.62, envMapIntensity: 1.0,
  }), "ApexArchSteelLight2026_v1");
  const archConcMaps = archConcretePBRMaps();
  const archConcreteMat = applyArchConcreteShader(new THREE.MeshStandardMaterial({
    color: 0xb2b8c0,
    map: archConcMaps.map,
    normalMap: archConcMaps.normalMap,
    normalScale: new THREE.Vector2(0.72, 0.72),
    roughness: 0.87,
    metalness: 0.04,
    envMapIntensity: 0.48,
  }), "ApexArchConcrete2026_v1");
  const archConcreteAoMat = applyArchConcreteShader(new THREE.MeshStandardMaterial({
    color: 0xb6bcc4,
    map: archConcMaps.map,
    normalMap: archConcMaps.normalMap,
    normalScale: new THREE.Vector2(0.76, 0.76),
    vertexColors: true,
    roughness: 0.87,
    metalness: 0.04,
    envMapIntensity: 0.48,
  }), "ApexArchConcreteAo2026_v1");
  const darkRoofMat = wireAtmo(new THREE.MeshStandardMaterial({
    color: 0x1b2029, roughness: 0.46, metalness: 0.42, envMapIntensity: 1.05,
  }), "ApexDarkRoof2026_v2");
  // Acoustic slate-charcoal grandstand canopy underside soffit with subtle warm dusk bounce
  // so shaded canopy overhangs retain atmospheric depth instead of crushing to #08090c.
  const grandstandSoffitMat = registerGlow(glowMaterials, wireAtmo(new THREE.MeshStandardMaterial({
    color: 0x1b2029,
    emissive: 0x2e251c,
    emissiveIntensity: 0.18,
    roughness: 0.62,
    metalness: 0.16,
    envMapIntensity: 0.85,
  }), "ApexGrandstandSoffit2026_v1"), 0.24, 0.18);
  const venue = club ? "FALCON PARK" : ridge ? "COPPER RIDGE"
    : circuit === 0x5cfd08055b56a1e8n ? "SUMMIT CREST" : "TIME TRIAL";
  const sponsorTex = sponsorBannerTexture(venue);
  const sponsorMat = wireAtmo(new THREE.MeshStandardMaterial({
    map: sponsorTex, roughness: 0.62, metalness: 0.04, side: THREE.DoubleSide,
  }), "ApexSponsor2026_v1", 0.60, true);

  // ------------------------------------------- Modern Stadium Grandstands + Sponsor Boards
  const flagSites = layout.flagSites;
  const pitWindsockSite = layout.pitWindsockSite;
  {
    const STEP_H = 0.49, STEP_D = 1.06;
    const standDefs = layout.standDefs;
    if (standDefs.length) {
      const standLedMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        color: 0x161b22,
        emissive: 0xfff1d6,
        emissiveIntensity: 0.72,
        roughness: 0.25,
        metalness: 0.1,
      }), 0.72, 0.20);
      const glassRailMat = new THREE.MeshPhysicalMaterial({
        color: 0x8bb6d8,
        roughness: 0.12,
        metalness: 0.15,
        transmission: 0.0,
        transparent: true,
        opacity: 0.36,
        clearcoat: 1.0,
        envMapIntensity: 1.6,
        side: THREE.DoubleSide,
      });
      const cableMat = new THREE.MeshStandardMaterial({
        color: 0x9aa6b4, roughness: 0.35, metalness: 0.85,
      });

      const boxGeo = new THREE.BoxGeometry(1, 1, 1);
      const crowdAssets = createCrowdAssets(windUniform, carPosUniform, crowdCheerUniform, crowdFlagPhaseUniform, flagModeUniform, crowdReaction);

      for (const sd of standDefs) {
        const base = v3(sd.base), th = v3(sd.th), sh = v3(sd.sh);
        const { out, L, tiers, isMain, skirtDepth } = sd;
        grandstands.push({ x: base.x, y: base.y, z: base.z, radius: Math.max(24, L * 0.55 + 14), isMain: !!isMain });
        const { q } = buildingBasis(th, sh, out);
        const sg = new THREE.Group();
        sg.position.copy(base);
        sg.quaternion.copy(q);

        const depth = tiers * STEP_D;
        const topTierY = tiers * STEP_H;

        {
          // Read-only stand description for CrowdLife anchors (aisles mirror seatCrowd's j % 18 === 5 gap).
          const { rightAlong: crRight, fwdOut: crOut } = buildingBasis(th, sh, out);
          const crCols = Math.floor((L - 1.2) / 0.635);
          const aisleXs = [];
          for (let col = 5; col < crCols - 1; col += 18) aisleXs.push((col + 1 - crCols / 2) * 0.635);
          crowdStands.push({
            base: [base.x, base.y, base.z],
            right: [crRight.x, 0, crRight.z],
            fwdOut: [crOut.x, 0, crOut.z],
            L, tiers, isMain: !!isMain, columns: crCols, stepH: STEP_H, stepD: STEP_D, depth,
            aisleXs,
            group: sg,
          });
          if (isMain && crowdWaveHalfL === 0) {
            crowdWaveHalfL = L * 0.5;
            crowdReaction.uCrowdWaveAxis.value.set(base.x, base.z, crRight.x, crRight.z);
            crowdReaction.uCrowdWave.value.set(0, 0, crowdWaveHalfL, 4.0); // keep equal to WAVE_WIDTH in crowd-life.js
          }
        }
        const plinth = new THREE.Mesh(makeAoBoxGeo(0.56, 0.86, 0.94, 0.80), archConcreteAoMat);
        plinth.scale.set(L + 0.8, skirtDepth, depth + 2.2);
        plinth.position.set(0, 0.04 - skirtDepth * 0.5, depth * 0.5 + 0.4);
        sg.add(plinth);

        // Stepped concrete seating tiers with baked riser-crease + cantilevered roof overhang AO
        for (let k = 0; k < tiers; k++) {
          const h = (k + 1) * STEP_H;
          const tierFrac = k / Math.max(1, tiers - 1);
          const overhangAo = 1.0 - 0.30 * Math.pow(tierFrac, 1.35);
          const stepGeo = makeAoBoxGeo(0.62 * overhangAo, 0.96 * overhangAo, 1.0, 0.84);
          const step = new THREE.Mesh(stepGeo, archConcreteAoMat);
          step.scale.set(L, h, STEP_D + 0.06);
          step.position.set(0, h * 0.5, k * STEP_D + STEP_D * 0.5);
          sg.add(step);
        }

        // Solid back concourse wall (gentle canopy-recess AO preserving warm slate depth) + architectural side wing-walls
        const backH = topTierY + 2.3;
        const backWall = new THREE.Mesh(makeAoBoxGeo(0.76, 0.62, 0.86, 0.96), archConcreteAoMat);
        backWall.scale.set(L + 0.4, backH, 0.55);
        backWall.position.set(0, backH * 0.5, depth + 0.3);
        sg.add(backWall);

        for (const sx of [-L * 0.5 - 0.16, L * 0.5 + 0.16]) {
          const sideW = new THREE.Mesh(boxGeo, archSteelMat);
          sideW.scale.set(0.32, backH * 0.82, depth + 0.8);
          sideW.position.set(sx, backH * 0.41, depth * 0.5 + 0.1);
          sg.add(sideW);
        }

        // Front terrace wall (baked base grounding AO) + translucent glass safety balustrade + brushed steel top rail
        const frontWall = new THREE.Mesh(makeAoBoxGeo(0.66, 0.98, 0.98, 0.84), archConcreteAoMat);
        frontWall.scale.set(L + 0.2, 0.75, 0.28);
        frontWall.position.set(0, 0.375, -0.14);
        sg.add(frontWall);

        const glassRail = new THREE.Mesh(boxGeo, glassRailMat);
        glassRail.scale.set(L, 0.85, 0.05);
        glassRail.position.set(0, 1.18, -0.14);
        sg.add(glassRail);

        const handRail = new THREE.Mesh(boxGeo, archSteelLightMat);
        handRail.scale.set(L + 0.1, 0.07, 0.09);
        handRail.position.set(0, 1.62, -0.14);
        sg.add(handRail);

        // Circuit sponsor barrier board along front fascia (-Z facing track)
        const sGeo = new THREE.PlaneGeometry(L, 0.88);
        const sUv = sGeo.attributes.uv;
        const sRep = Math.max(1, Math.round(L / 16));
        for (let u = 0; u < sUv.count; u++) sUv.setX(u, sUv.getX(u) * sRep);
        const sBoard = new THREE.Mesh(sGeo, sponsorMat);
        sBoard.position.set(0, 0.46, -0.30);
        sBoard.rotation.y = Math.PI; // face -Z toward track
        sg.add(sBoard);

        // Angled cantilevered roof canopy (raked upward ~9° toward track for F1 stadium look)
        const roofTilt = 0.15; // tilts front edge (-Z) upward!
        const roofH = topTierY + 3.55;
        const roofDepth = depth + 3.2;
        const roofGroup = new THREE.Group();
        roofGroup.position.set(0, roofH, depth * 0.48);
        roofGroup.rotation.x = roofTilt;

        const roofDeck = new THREE.Mesh(boxGeo, darkRoofMat);
        roofDeck.scale.set(L + 1.8, 0.24, roofDepth);
        roofGroup.add(roofDeck);

        // Acoustic underside soffit liner catching subtle warm stadium/dusk bounce
        const roofSoffit = new THREE.Mesh(boxGeo, grandstandSoffitMat);
        roofSoffit.scale.set(L + 1.6, 0.04, roofDepth - 0.12);
        roofSoffit.position.set(0, -0.135, 0);
        roofGroup.add(roofSoffit);

        // Sleek bright fascia lip + recessed under-roof stadium LED light bar
        const fascia = new THREE.Mesh(boxGeo, archSteelLightMat);
        fascia.scale.set(L + 1.9, 0.32, 0.16);
        fascia.position.set(0, 0.04, -roofDepth * 0.5);
        roofGroup.add(fascia);

        const ledBar = new THREE.Mesh(boxGeo, standLedMat);
        ledBar.scale.set(L + 0.4, 0.10, 0.22);
        ledBar.position.set(0, -0.15, -roofDepth * 0.5 + 0.65);
        roofGroup.add(ledBar);
        sg.add(roofGroup);

        // Rear raked steel tension-mast pylons + diagonal tension-stay cables supporting cantilever
        const bays = Math.max(2, Math.round(L / 10));
        const mastTopY = roofH + 3.4;
        const mastZ = depth + 0.95;
        const frontAttachZ = -0.9;
        const frontAttachY = roofH + Math.sin(roofTilt) * (roofDepth * 0.5) + 0.18;

        const fwdZ = new THREE.Vector3(0, 0, 1);
        for (let b = 0; b <= bays; b++) {
          const mx = -L * 0.5 + (b / bays) * L;
          // Rear steel column rising above canopy
          const mast = new THREE.Mesh(boxGeo, archSteelMat);
          mast.scale.set(0.32, mastTopY, 0.36);
          mast.position.set(mx, mastTopY * 0.5, mastZ);
          sg.add(mast);

          // Diagonal tension stay cable from mast top to cantilevered roof nose
          const pTop = new THREE.Vector3(mx, mastTopY - 0.15, mastZ - 0.1);
          const pFront = new THREE.Vector3(mx, frontAttachY, frontAttachZ);
          const span = pFront.clone().sub(pTop);
          const cLen = span.length();
          const cable = new THREE.Mesh(boxGeo, cableMat);
          cable.scale.set(0.055, 0.055, cLen);
          cable.position.copy(pTop).addScaledVector(span, 0.5);
          cable.quaternion.setFromUnitVectors(fwdZ, span.clone().normalize());
          sg.add(cable);

          // Under-deck steel cantilever rib beam
          const rib = new THREE.Mesh(boxGeo, archSteelMat);
          rib.scale.set(0.20, 0.36, roofDepth - 0.5);
          rib.position.set(mx, roofH - 0.24, depth * 0.48);
          rib.rotation.x = roofTilt;
          sg.add(rib);
        }

        crowdStands[crowdStands.length - 1].emptySeats = seatCrowd(sg, L, tiers, STEP_H, STEP_D, baseSeed ^ Math.round(base.x * 200), windUniform, isMain, carPosUniform, crowdAssets);

        // A folded aluminium leading edge and visible underside ribs give
        // the canopy depth in profile. Access stairways align to seats.
        sg.name = isMain?"Main grandstand":"Corner terrace";
        const finish=buildingDetails(sg);
        const steel=0x99a4b0, charcoal=0x333b45;
        const noseY=roofH+Math.sin(roofTilt)*roofDepth*.5;
        const noseZ=depth*.48-Math.cos(roofTilt)*roofDepth*.5;
        finish.block(0,noseY+.08,noseZ-.12,L+1.94,.44,.20,0xc7382c,roofTilt);
        finish.block(0,noseY+.305,noseZ-.112,L+1.96,.068,.22,0xe5ded0,roofTilt);
        for(let i=0;i<=bays;i++){
          const x=(i/bays-.5)*L;
          finish.block(x,topTierY+1.33,depth-.04,.23,2.76,.21,steel);
          if(i===bays)continue;
          const bx=x+L/bays*.5;
          finish.block(bx,topTierY+1.21,depth-.021,L/bays-.25,1.37,.135,0x1f2934);
          finish.block(bx,topTierY+1.91,depth-.115,L/bays-.21,.075,.19,0xcac5ae);
          for (const s of [-1,0,1]){
            const xx=bx+s*L/bays*.287;
            finish.block(xx,topTierY+1.23,depth-.15,.063,1.45,.12,steel);
            finish.block(xx,roofH+.146,depth*.48,.058,.09,roofDepth,0x5f6873,roofTilt);
          }
        }
        for(let i=0;i<L;i+=2.1){
          finish.block(i-L/2,1.16,-.201,.05,.93,.071,steel);
        }
        for(const s of [-1,1]){
          // Exposed edge trusses give the thin cantilever a load path.
          const x=s*(L/2+.62);
          for(let i=0;i<9;i++){
            const z0=noseZ+i*roofDepth/9,z1=z0+roofDepth/9;
            const y0=noseY-(z0-noseZ)*Math.tan(roofTilt);
            const y1=noseY-(z1-noseZ)*Math.tan(roofTilt);
            finish.beam(x,y0-.47,z0,x,y1-.47,z1,.055,steel);
            finish.beam(x,y0-(i%2?.47:.08),z0,x,y1-(i%2?.08:.47),z1,.041,steel);
          }
          const frontX=s*(L/2+.32);
          finish.block(frontX,2.25,depth*.49,.089,.28,depth+.84,0xc2382b);
          finish.block(frontX,1.03,depth*.49,.066,2.09,depth+.84,0x50575d);
          const capHeight=backH*.82;
          finish.block(frontX,capHeight-.08,depth*.5,.10,.14,depth+.81,steel);
          for (let k=0;k<9;k++){
            const z=(k+.05)*depth/9;
            finish.block(frontX+s*.04,capHeight*.5,z,.122,capHeight,.085,0x767d85);
          }
          for (let k=0;k<3;k++){
            const z=depth*.30+.52*k;
            finish.block(frontX+s*.068,(capHeight+2.42)/2,z,.084,(capHeight-2.66)*1.09,.26,k===2?0xdcdcd4:0xc53327,.32);
          }
        }
        if(isMain){
          const titleWidth=Math.min(15,L*.44);
          finish.block(0,noseY+.16,noseZ-.28,titleWidth+.28,.92,.19,charcoal);
          printedFascia(sg,0,noseY+.16,noseZ-.391,titleWidth,.824,printPanel(1536,96,(g,w,h)=>{
            g.fillStyle="#161c25";g.fillRect(0,0,w,h);
            wordmark(g,33,46,82,true);
            g.font="bold 63px Arial, sans-serif";g.fillStyle="#f1efec";
            g.fillText(venue+"   /   GRANDSTAND",372,69,1100);
          }),.23);
        }
        finish.build("Canopy framing, terrace entries and side trusses");

        batchArchitecture(sg);
        group.add(sg);
      }
    }
  }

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
      const sampledWallY = Math.max(
        sampleApron(-0.30, -5.2),
        sampleApron(0.0, -5.2),
        sampleApron(0.30, -5.2),
      );
      const pitGroundY = Number.isFinite(sampledPitY) ? Math.min(base.y, sampledPitY + 0.02) : base.y;
      const wallSideLift = Number.isFinite(sampledWallY) ? Math.max(0, Math.min(0.85, sampledWallY - pitGroundY)) : 0;
      const pitWallTopY = Math.max(1.15, (base.y - pitGroundY) + 1.02);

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
      // Ground-hugging pit retaining wall footing directly under z = -6.08
      const pitWallFoot = new THREE.Mesh(makeAoBoxGeo(0.58, 0.92, 0.98, 0.70), archConcreteAoMat);
      pitWallFoot.scale.set(pitL + 1.8, 1.8, 0.62);
      pitWallFoot.position.set(0, -0.88, -6.08);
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
      const prePaddockLen = pg.children.length;
      paddock(pg, bayCount, pitL, garageH, venue, garageLedMat, glowMaterials, playerBoxLocalX, pitWallTopY, wallSideLift, windUniform);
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
      pwBoard.position.set(0, pitWallTopY - 0.54, -6.299);
      pwBoard.rotation.y = Math.PI;
      pg.add(pwBoard);

      // ---- Vertical FIA Grade-1 3-sided timing / scoring pylon (track-clearance verified)
      timingTowerController = createTimingTowerController(track, guide, venue);
      const towerAluminumMat = wireAtmo(new THREE.MeshStandardMaterial({
        color: 0xc4cbd4,
        roughness: 0.32,
        metalness: 0.84,
        envMapIntensity: 1.25,
      }), "ApexTowerAluminum2026_v1");
      const towerCrownMat = wireAtmo(new THREE.MeshStandardMaterial({
        color: 0x222832,
        roughness: 0.34,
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

  // ------------------------------------------- Trackside Stadium Floodlight Masts (12–14 towers)
  {
    const mastSites = layout.mastSites;
    if (mastSites.length) {
      // Composite steel mast geometry (concrete plinth + beefier tapered steel shaft + angled cantilever boom + housing)
      const plinthG = new THREE.CylinderGeometry(0.55, 0.72, 1.8, 8);
      plinthG.translate(0, 0.2, 0); // dips 0.7m below groundY/hitY for clean slope embed
      const poleG = new THREE.CylinderGeometry(0.24, 0.42, 15.6, 8);
      poleG.translate(0, 8.4, 0);
      const collarG = new THREE.CylinderGeometry(0.36, 0.36, 0.36, 8);
      collarG.translate(0, 15.6, 0);
      const boomG = new THREE.BoxGeometry(0.30, 0.32, 3.2);
      boomG.rotateX(-0.22);
      boomG.translate(0, 16.15, 1.35);
      const backHeadG = new THREE.BoxGeometry(3.4, 1.45, 0.38);
      backHeadG.rotateX(0.42);
      backHeadG.translate(0, 16.25, 2.72);
      const mastGeo = mergeSimpleGeos([plinthG, poleG, collarG, boomG, backHeadG]);

      // Emissive LED floodlight panel facing inward/downward (+Z tilted down)
      const faceGeo = new THREE.PlaneGeometry(3.15, 1.24);
      faceGeo.rotateX(0.42);
      faceGeo.translate(0, 16.17, 2.94);

      const floodTex = floodlightArrayTexture();
      const floodLedMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        map: floodTex,
        emissiveMap: floodTex,
        emissive: 0xfff2d8,
        emissiveIntensity: 0.90,
        roughness: 0.22,
        metalness: 0.15,
      }), 0.90);

      const masts = new THREE.InstancedMesh(mastGeo, archSteelMat, mastSites.length);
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
          destructibleById.set(cid, {
            type: "floodlight",
            colliderId: cid,
            mastsMesh: masts,
            facesMesh: faces,
            index: k,
            pos: [st.p[0], st.p[1], st.p[2]],
            basePos: pVec.clone(),
            baseQuat: q.clone(),
            yaw: st.yaw,
            origMat: Float32Array.from(m4.elements),
            broken: false,
          });
        }
      });
      masts.instanceMatrix.needsUpdate = true;
      masts.computeBoundingSphere();
      faces.instanceMatrix.needsUpdate = true;
      faces.computeBoundingSphere();
      group.add(masts, faces);
    }
  }

  // ------------------------------------------- Digital FIA Grade 1 Digi-Flag Marshal Panels
  let marshalMaterial;
  {
    const postGeo = new THREE.CylinderGeometry(.048,.062,3.1,8).translate(0,.52,0);
    const housing = mergeSimpleGeos([
      postGeo,
      new THREE.BoxGeometry(.90,.90,.16).translate(0,2.28,0),
      // Sun-glare louvered top & side visor hood
      new THREE.BoxGeometry(.94,.055,.28).translate(0,2.75,-.08),
      new THREE.BoxGeometry(.045,.90,.22).translate(-.46,2.28,-.05),
      new THREE.BoxGeometry(.045,.90,.22).translate(.46,2.28,-.05),
      new THREE.BoxGeometry(.48,.42,.20).translate(0,2.28,.13),
    ]);
    const screenGeo = new THREE.PlaneGeometry(.82,.82);
    screenGeo.rotateY(Math.PI);
    screenGeo.translate(0,2.28,-.098);

    // Live shader-driven 16×16 EM Motorsport FIA Digi-Flag LED panel (ZERO material.needsUpdate!)
    // uFlagMode: 0 = steady green, 1 = wet amber pulse, 2 = flashing yellow off-track, 3 = checkered wave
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
            // Outer anti-glare bezel & FIA corner hazard ticks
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
              // Mode 0: Steady FIA Green clear-track waving flag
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
            // Subtle FIA yellow corner hazard ticks on bezel
            float cornerTick = (1.0 - inScreen) * step(bEdge.x, 0.09) * step(bEdge.y, 0.09)
              * step(0.02, bEdge.x) * step(0.02, bEdge.y);
            totalEmissiveRadiance = inScreen * diode * louver * ledLit * ledCol
              + vec3(0.02, 0.025, 0.03) * inScreen * diode
              + vec3(0.55, 0.42, 0.06) * cornerTick;
          }`,
        );
    };
    const marshalSites = layout.marshalSites;
    const posts = new THREE.InstancedMesh(housing, archSteelMat, marshalSites.length);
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
        destructibleById.set(mCid, {
          type: "marshal_post",
          colliderId: mCid,
          postsMesh: posts,
          screensMesh: screens,
          index: count,
          pos: [p.x, p.y + 1.4, p.z],
          yaw: site.yaw,
          origMat: Float32Array.from(xf.elements),
          broken: false,
        });
      }
    });
    posts.count = screens.count = marshalSites.length;
    posts.instanceMatrix.needsUpdate = true;
    posts.computeBoundingSphere();
    screens.instanceMatrix.needsUpdate = true;
    screens.computeBoundingSphere();
    group.add(posts, screens);

    // Single-draw-call Instanced Animated Hi-Vis FIA Human Flag Marshals stationed beside every Digi-Flag Post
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
      const mkLimb = (ax, ay, az, bx, by, bz, r, segs = 7) => {
        const dx = bx - ax, dy = by - ay, dz = bz - az;
        const len = Math.max(0.01, Math.hypot(dx, dy, dz));
        const g = new THREE.CylinderGeometry(r * 0.88, r, len, segs);
        const dir = new THREE.Vector3(dx / len, dy / len, dz / len);
        const qL = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        g.applyQuaternion(qL);
        g.translate((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
        return g;
      };
      // Facing -Z (toward oncoming track cars): +X is marshal's left, -X is marshal's right (waving arm!)
      // 0: Legs, boots & lower dark waterproof FIA marshal overalls (role = 0)
      for (const lx of [-0.105, 0.105]) {
        const boot = new THREE.BoxGeometry(0.10, 0.08, 0.22).translate(lx, 0.04, -0.02);
        pushMPart(boot, 0x181b22, 0);
        const calf = new THREE.CylinderGeometry(0.060, 0.048, 0.42, 8).translate(lx, 0.28, 0);
        pushMPart(calf, 0x1d222b, 0);
        const thigh = new THREE.CylinderGeometry(0.076, 0.062, 0.44, 8).translate(lx, 0.68, 0);
        pushMPart(thigh, 0x1d222b, 0);
      }
      const hips = new THREE.CylinderGeometry(0.150, 0.155, 0.16, 10);
      hips.scale(1.06, 1.0, 0.76);
      hips.translate(0, 0.92, 0);
      pushMPart(hips, 0x1d222b, 0);

      // 1: Hi-Vis FIA Proban Orange-Amber Marshal Jacket + silver reflective safety bands + helmet/head (role = 1)
      const torso = new THREE.CylinderGeometry(0.192, 0.148, 0.50, 10);
      torso.scale(1.08, 1.0, 0.72);
      torso.translate(0, 1.24, 0);
      pushMPart(torso, 0xe85a12, 1);
      // Crisp horizontal & shoulder retro-reflective silver FIA safety bands
      const reflBand = new THREE.CylinderGeometry(0.175, 0.166, 0.068, 10);
      reflBand.scale(1.10, 1.0, 0.75);
      reflBand.translate(0, 1.14, 0);
      pushMPart(reflBand, 0xd8dfe8, 1);
      const reflUpper = new THREE.CylinderGeometry(0.194, 0.188, 0.056, 10);
      reflUpper.scale(1.10, 1.0, 0.75);
      reflUpper.translate(0, 1.34, 0);
      pushMPart(reflUpper, 0xd8dfe8, 1);
      // Left resting/radio arm (+X side)
      pushMPart(new THREE.SphereGeometry(0.064, 8, 6).translate(0.22, 1.42, 0), 0xe85a12, 1);
      pushMPart(mkLimb(0.22, 1.41, 0, 0.25, 1.15, -0.05, 0.048), 0xe85a12, 1);
      pushMPart(mkLimb(0.25, 1.15, -0.05, 0.20, 0.94, -0.14, 0.040), 0x1c2028, 1);
      pushMPart(new THREE.SphereGeometry(0.042, 7, 5).translate(0.20, 0.92, -0.15), 0x1c2028, 1);
      // Neck, sculpted face & white FIA marshal open-face safety helmet + Peltor radio earcups
      pushMPart(new THREE.CylinderGeometry(0.048, 0.054, 0.09, 8).translate(0, 1.53, 0), 0xd8a888, 1);
      const head = new THREE.SphereGeometry(0.105, 10, 8);
      head.scale(0.88, 1.06, 0.95);
      head.translate(0, 1.65, -0.01);
      pushMPart(head, 0xd8a888, 1);
      const helm = new THREE.SphereGeometry(0.122, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.62);
      helm.translate(0, 1.67, 0.005);
      pushMPart(helm, 0xf2f4f8, 1);
      for (const sx of [-1, 1]) {
        const cup = new THREE.CylinderGeometry(0.040, 0.040, 0.030, 8).rotateZ(Math.PI * 0.5).translate(sx * 0.118, 1.65, 0);
        pushMPart(cup, 0x1a1e24, 1);
      }

      // 2: Right Waving Arm + Dark Carbon FIA Flagstaff (pivots live around right shoulder (-0.22, 1.42, 0), role = 2)
      pushMPart(new THREE.SphereGeometry(0.064, 8, 6).translate(-0.22, 1.42, 0), 0xe85a12, 2);
      pushMPart(mkLimb(-0.22, 1.42, 0, -0.34, 1.60, -0.16, 0.048), 0xe85a12, 2);
      pushMPart(mkLimb(-0.34, 1.60, -0.16, -0.38, 1.82, -0.26, 0.040), 0xe85a12, 2);
      pushMPart(new THREE.SphereGeometry(0.044, 7, 5).translate(-0.38, 1.84, -0.27), 0x1c2028, 2);
      const staff = new THREE.CylinderGeometry(0.012, 0.015, 1.24, 7).translate(-0.38, 2.34, -0.27);
      pushMPart(staff, 0x1c2028, 2);

      // 3: Subdivided 10×5 Waving FIA Cloth Flag pinned to top of staff (x = -0.38..-1.10, y = 2.40..2.94, role = 3)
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
      humanMarshalMat.customProgramCacheKey = () => "ApexFiaHumanMarshal2026_v1";
      humanMarshalMat.onBeforeCompile = (shader) => {
        shader.uniforms.uWindTime = windUniform;
        shader.uniforms.uFlagMode = flagModeUniform;
        shader.uniforms.uMarshalPhase = marshalPhaseUniform;
        shader.vertexShader = shader.vertexShader
          .replace(
            "#include <common>",
            `#include <common>
            attribute vec4 aMarshalRole;
            uniform float uWindTime;
            uniform float uFlagMode;
            uniform float uMarshalPhase;
            varying float vMarshalIsCloth;
            varying vec2 vMFlagUv;
            varying float vMFlagFold;`,
          )
          .replace(
            "#include <beginnormal_vertex>",
            `#include <beginnormal_vertex>
            float mRole = aMarshalRole.x;
            float mSeed = 0.0;
            #ifdef USE_INSTANCING
              mSeed = instanceMatrix[3][0] * 0.19 + instanceMatrix[3][2] * 0.23;
            #endif
            // Phase-continuous FIA marshal wave driven by CPU-integrated uMarshalPhase (zero mode-switch jump!)
            // 0=green calm steady hold, 1=wet deliberate sway, 2=yellow double-wave, 3=checkered proud finish
            float mWaveAmp = uFlagMode > 2.5 ? 0.46 : (uFlagMode > 1.5 ? 0.40 : (uFlagMode > 0.5 ? 0.22 : 0.085));
            float mArmAng = sin(uMarshalPhase + mSeed) * mWaveAmp;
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
            if (mRole > 1.5) {
              float ca = cos(mArmAng), sa = sin(mArmAng);
              objectNormal = vec3(objectNormal.x * ca - objectNormal.y * sa, objectNormal.x * sa + objectNormal.y * ca, objectNormal.z);
            }`,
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
            if (mRole > 1.5) {
              // Pivot waving right arm + staff + flag around right shoulder (-0.22, 1.42, 0.0)
              vec3 piv = vec3(-0.22, 1.42, 0.0);
              vec3 rel = transformed - piv;
              float ca = cos(mArmAng), sa = sin(mArmAng);
              float yawW = sin(uMarshalPhase * 0.5 + mSeed * 1.7) * (mWaveAmp * 0.30);
              float cy = cos(yawW), sy = sin(yawW);
              vec3 r1 = vec3(rel.x * ca - rel.y * sa, rel.x * sa + rel.y * ca, rel.z);
              transformed = piv + vec3(r1.x * cy + r1.z * sy, r1.y, -r1.x * sy + r1.z * cy);
            } else if (mRole > 0.5) {
              transformed.y += sin(uWindTime * 1.4 + mSeed) * 0.010;
            }`,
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
                // FIA Green clear-track flag
                fCol = vec3(0.05, 0.54, 0.18);
              } else if (uFlagMode < 1.5) {
                // FIA Wet / Slippery Surface yellow-and-red vertical stripes
                float st = mod(floor(vMFlagUv.x * 6.0), 2.0);
                fCol = mix(vec3(0.92, 0.68, 0.04), vec3(0.78, 0.08, 0.05), st);
              } else if (uFlagMode < 2.5) {
                // FIA Caution Yellow flag
                fCol = vec3(0.96, 0.76, 0.04);
              } else {
                // FIA Checkered Finish flag (6x4 crisp checks)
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
      humanMarshals.name = "FIA human flag marshals";
      humanMarshals.castShadow = true;
      humanMarshals.receiveShadow = true;
      humanMarshals.userData.skipProbe = true;
      const hmPos = new THREE.Vector3();
      const hmXf = new THREE.Matrix4();
      marshalSites.forEach((site, idx) => {
        const p = v3(site.p);
        const ahead = v3(site.ahead);
        const across = v3(site.across);
        // Position marshal strictly grounded behind barrier clearly beside the Digi-Flag post (+1.35 m across, +1.15 m ahead)
        hmPos.copy(p).addScaledVector(across, 1.35).addScaledVector(ahead, 1.15);
        const gy = typeof sampleGroundHeight === "function" ? sampleGroundHeight(hmPos.x, hmPos.z) : p.y;
        if (Number.isFinite(gy)) hmPos.y = gy - 0.02;
        hmXf.makeBasis(across, upY, ahead).setPosition(hmPos);
        humanMarshals.setMatrixAt(idx, hmXf);
      });
      humanMarshals.instanceMatrix.needsUpdate = true;
      humanMarshals.computeBoundingSphere();
      if (humanMarshals.boundingSphere) humanMarshals.boundingSphere.radius += 2.0;
      group.add(humanMarshals);
    }
  }

  // ------------------------------------------- Animated GPU-Vertex-Wave Flags, Pennants & Pit-Lane Windsock
  if (flagSites.length) {
    const poleGeo = new THREE.CylinderGeometry(0.022, 0.036, 1.0, 6);
    poleGeo.translate(0, 0.38, 0); // bottom -0.12 embeds into roof/ground; top +0.88
    const poleMesh = new THREE.InstancedMesh(poleGeo, archSteelLightMat, flagSites.length);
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
      const origPoleMat = site.isGround ? Float32Array.from(fm4.elements) : null;
      fp.copy(siteP);
      fp.y += site.poleH * 0.88 - 0.44 * site.scale;
      fm4.compose(fp, fq, fs.set(site.scale, site.scale, site.scale));
      flagMesh.setMatrixAt(idx, fm4);
      flagMesh.setColorAt(idx, fc.setHex(site.colorHex));
      if (site.isGround) {
        const fCid = site.colliderId;
        if (fCid > 0) {
          destructibleById.set(fCid, {
            type: "flag_pole",
            colliderId: fCid,
            poleMesh,
            flagMesh,
            index: idx,
            pos: [siteP.x, siteP.y + site.poleH * 0.45, siteP.z],
            yaw: windYaw,
            color: site.colorHex,
            poleH: site.poleH,
            origPoleMat,
            origFlagMat: Float32Array.from(fm4.elements),
            broken: false,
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
      destructibleById.set(wsCid, {
        type: "windsock",
        colliderId: wsCid,
        group: wsGroup,
        pos: [wsPos.x, wsPos.y + 2.8, wsPos.z],
        yaw: 0.62,
        broken: false,
      });
    }
  }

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

  // Moab/Sedona desert terracotta sandstone rock outcrops, canyon mesas & valley-floor talus scatter
  if (biome === "moab" || ridge) {
    const rockGeo = sandstoneRockGeometry();
    const rockMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: rock.map,
      normalMap: rock.normalMap,
      normalScale: new THREE.Vector2(1.25, 1.25),
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.26,
    });
    rockMat.customProgramCacheKey = () => "ApexDesertSandstone2026_v2";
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
        float rStrataCoord = rRelY * 0.92 + ( rMacro - 0.5 ) * 1.45 + ( rMeso - 0.5 ) * 0.45;
        float rStrataWave  = sin( rStrataCoord * 3.14159 );
        float rStrataBand  = smoothstep( -0.32, 0.42, rStrataWave );
        float rMarkerBed   = smoothstep( 0.72, 0.94, sin( rStrataCoord * 1.42 + 0.85 ) );
        float rFineBed     = sin( rStrataCoord * 6.28318 + rMeso * 1.6 );
        float rLedgeSeam   = smoothstep( 0.76, 0.96, abs( rFineBed ) );
        vec3 rBandTint = mix( vec3( 0.62, 0.46, 0.40 ), vec3( 1.14, 0.96, 0.84 ), rStrataBand );
        rBandTint = mix( rBandTint, vec3( 1.24, 1.12, 0.92 ), rMarkerBed * 0.52 );
        rBandTint *= ( 1.0 - 0.36 * rLedgeSeam * ( 0.45 + 0.55 * rCliffMask ) );
        float rVarnishTex = texture2D( map, vec2( ( vAtmoWorldPos.x + vAtmoWorldPos.z ) * 0.16, rRelY * 0.022 ) ).r;
        float rVarnish = smoothstep( 0.58, 0.82, rVarnishTex ) * rCliffMask;
        rBandTint *= ( 1.0 - 0.44 * rVarnish );
        vec3 rCapTint = mix( vec3( 1.06, 0.96, 0.82 ), vec3( 1.18, 1.08, 0.90 ), rMeso );
        diffuseColor.rgb *= mix( rBandTint, rCapTint, rTopMask * 0.62 );`,
      );
    };
    const rockHues = [0xb45232, 0x9e4228, 0xc66840, 0x8d3a24, 0xbe7a52].map((h) => new THREE.Color(h));
    const m4r = new THREE.Matrix4(), qr = new THREE.Quaternion(), eur = new THREE.Euler();
    const sr = new THREE.Vector3(), cr = new THREE.Color();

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

    if (mesas.length) {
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
      addSpatialInstances(group, mesaMesh, 220);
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
      addSpatialInstances(group, talusMesh, 200);
    }
  }

  // Photographic botanical foliage atlas + Sobel normal map + shadow-gated backlit translucency + wind sway
  // MeshLambertMaterial (pure diffuse + normalMap!) eliminates waxy white specular blowout against low sun!
  const usePhotoFoliage = !!(heroAssets?.foliageAtlas);
  const foliageBaseOpts = {
    color: 0xffffff,
    vertexColors: true,
    map: usePhotoFoliage ? heroAssets.foliageAtlas : woodlandAtlas(),
    normalMap: usePhotoFoliage ? (heroAssets.foliageNormal ?? null) : null,
    normalScale: new THREE.Vector2(0.82, 0.82),
    alphaTest: 0.48,
    alphaToCoverage: false,
    side: THREE.DoubleSide,
  };
  const applyFoliageShader = (mat, cacheKey, distanceFade = false) => {
    mat.customProgramCacheKey = () => cacheKey;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = windUniform;
      shader.uniforms.uLeafWetness = WORLD_ATMO.uWetness;
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>\nuniform float uWindTime;\nvarying float vBoughVar;${distanceFade ? "\nvarying float vUnderFade;" : ""}`,
        )
        .replace("#include <begin_vertex>", `
          #include <begin_vertex>
          #ifdef USE_INSTANCING
            float crownMask = smoothstep(0.35, 5.6, position.y);
            vec3 leafInstWp = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
            float travelWave = 0.55 + 0.45 * sin(leafInstWp.x * 0.042 + leafInstWp.z * 0.031 - uWindTime * 1.55);
            float phase = instanceMatrix[3][0] * 0.13 + instanceMatrix[3][2] * 0.17;
            float gust = (sin(uWindTime * 1.15 + phase) * 0.075 + sin(uWindTime * 2.6 + phase * 2.1 + position.y * 0.7) * 0.025) * travelWave;
            transformed.x += gust * crownMask;
            transformed.z += gust * 0.55 * crownMask;
            float boughHash = fract(sin(dot(floor(position * 1.35) + vec3(instanceMatrix[3][0] * 0.27, 0.0, instanceMatrix[3][2] * 0.27), vec3(127.1, 269.5, 311.7))) * 43758.5453);
            vBoughVar = boughHash * 2.0 - 1.0;
            ${distanceFade ? `
            vec3 uWorldCenter = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
            float uDist = length(cameraPosition - uWorldCenter);
            vUnderFade = 1.0 - smoothstep(155.0, 185.0, uDist);
            transformed *= mix(0.28, 1.0, vUnderFade);
            transformed.y -= (1.0 - vUnderFade) * 0.22;
            ` : ""}
          #else
            vBoughVar = 0.0;
            ${distanceFade ? "vUnderFade = 1.0;" : ""}
          #endif
        `);
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>\nuniform float uLeafWetness;\nvarying float vBoughVar;${distanceFade ? "\nvarying float vUnderFade;" : ""}`,
        )
        .replace("#include <map_fragment>", `
          #include <map_fragment>
          #ifdef USE_MAP
            // Core-gated mip alpha coverage preservation (retains lush boughs at range while suppressing
            // wispy fringe noise so night pine silhouettes against floodlight glow never speckle into 1px dots)
            vec2 leafUvFw = fwidth(vMapUv);
            float leafMip = clamp(max(leafUvFw.x, leafUvFw.y) * 14.0, 0.0, 0.34);
            float leafDistCov = 0.34 * smoothstep(55.0, 185.0, length(vViewPosition));
            float leafCore = smoothstep(0.22, 0.46, diffuseColor.a);
            float leafCov = min(1.0, diffuseColor.a * (1.0 + (leafMip + leafDistCov) * leafCore));
            ${distanceFade ? "leafCov *= vUnderFade;" : ""}
            float leafSharpen = max(fwidth(leafCov), 0.08);
            diffuseColor.a = clamp((leafCov - 0.48) / leafSharpen + 0.48, 0.0, 1.0);
          #else
            diffuseColor.a = min(1.0, diffuseColor.a * (1.0 + 0.34 * smoothstep(55.0, 185.0, length(vViewPosition))));
            ${distanceFade ? "diffuseColor.a *= vUnderFade;" : ""}
          #endif
          // Subtle per-bough chlorophyll hue variation (+/-8%: warm sunlit shoots vs cool shaded spruce)
          diffuseColor.rgb *= vec3(1.0 + vBoughVar * 0.075, 1.0 + vBoughVar * 0.040, 1.0 - vBoughVar * 0.080);
          // Rain-slicked wet foliage deepens chlorophyll saturation subtly
          diffuseColor.rgb *= mix(vec3(1.0), vec3(0.76, 0.81, 0.78), clamp(uLeafWetness, 0.0, 1.0));
        `)
        .replace("#include <normal_fragment_begin>", `
          float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;
          // Outward spherical crown normal stays un-flipped on backfaces BEFORE TBN construction
          // so foliage_normal.webp leaf/needle veins stay oriented accurately on BOTH front & back faces!
          vec3 normal = normalize( vNormal );
          #if defined( USE_NORMALMAP_TANGENTSPACE )
            #ifdef USE_TANGENT
              mat3 tbn = mat3( normalize( vTangent ), normalize( vBitangent ), normal );
            #else
              mat3 tbn = getTangentFrame( - vViewPosition, normal, vNormalMapUv );
            #endif
            #if defined( DOUBLE_SIDED ) && ! defined( FLAT_SHADED )
              tbn[0] *= faceDirection;
              tbn[1] *= faceDirection;
            #endif
          #endif
          vec3 nonPerturbedNormal = normal;
        `)
        .replace("#include <lights_fragment_end>", `
          #include <lights_fragment_end>
          // Gentle sky-bounce ambient floor gated by indirect sky irradiance (organic backlit foliage, zero night glow!)
          float fSkyFloor = smoothstep( 0.0015, 0.010, dot( reflectedLight.indirectDiffuse, vec3( 0.333 ) ) );
          reflectedLight.indirectDiffuse = max( reflectedLight.indirectDiffuse, material.diffuseColor * vec3( 0.11, 0.16, 0.14 ) * fSkyFloor );
          // Wet-cuticle sky grazing Fresnel sheen (effective roughness 0.78 dry -> 0.28 rain-slicked leaves & needles)
          float fWetSky = clamp( uLeafWetness, 0.0, 1.0 );
          if ( fWetSky > 0.01 ) {
            float fLeafRough = mix( 0.78, 0.28, fWetSky );
            float fGloss = 1.0 - ( fLeafRough - 0.28 ) / 0.50;
            float fNdv = clamp( abs( dot( normal, normalize( vViewPosition ) ) ), 0.0, 1.0 );
            float fWetRim = pow( 1.0 - fNdv, 2.8 ) * fWetSky * fSkyFloor;
            reflectedLight.indirectDiffuse += mix( uSkyHorizonColor, vec3( 0.80, 0.88, 0.96 ), 0.40 ) * ( fWetRim * ( 0.20 + 0.24 * fGloss ) );
          }
        `);

      // Apply dual-cascade shadows, drifting cloud shadows & aerial perspective FIRST so directLight.color
      // carries full shadow + cloud attenuation before our foliage SSS & canopy wrap lighting reads it!
      applyWorldAtmosphere?.(shader, {
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        cloudStrength: 0.65,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      });

      if (shader.fragmentShader.includes("#include <lights_fragment_begin>")) {
        shader.fragmentShader = shader.fragmentShader.replace(
          "#include <lights_fragment_begin>",
          THREE.ShaderChunk.lights_fragment_begin,
        );
      }
      const dirIdx = shader.fragmentShader.indexOf("NUM_DIR_LIGHTS");
      if (dirIdx !== -1) {
        const needle = "RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );";
        const hitIdx = shader.fragmentShader.indexOf(needle, dirIdx);
        if (hitIdx !== -1) {
          const sssChunk = `
          {
            float fNdl = dot( geometryNormal, directLight.direction );
            float fHalf = clamp( fNdl * 0.5 + 0.5, 0.0, 1.0 );
            float fWrapLift = max( 0.0, fHalf * fHalf - max( fNdl, 0.0 ) ) * 0.30;
            float fBack = pow( clamp( dot( geometryViewDir, -directLight.direction ), 0.0, 1.0 ), 3.0 );
            float fBackWrap = max( 0.0, -fNdl );
            vec3 fSssTint = material.diffuseColor * vec3( 1.18, 1.28, 0.48 );
            // Shadow-gated & cloud-shadowed directLight.color -> warm golden backlit rim translucency
            reflectedLight.directDiffuse += material.diffuseColor * directLight.color * ( fWrapLift * RECIPROCAL_PI );
            reflectedLight.directDiffuse += fSssTint * directLight.color * ( ( 0.055 + 0.18 * fBackWrap + 0.54 * fBack ) * RECIPROCAL_PI );
            // Wet-leaf cuticle specular glint (roughness 0.78 -> 0.28 sharpens direct specular peak in rain)
            float fWetDir = clamp( uLeafWetness, 0.0, 1.0 );
            if ( fWetDir > 0.01 ) {
              float fDirRough = mix( 0.78, 0.28, fWetDir );
              float fDirExp = mix( 14.0, 56.0, 1.0 - ( fDirRough - 0.28 ) / 0.50 );
              vec3 fHalfVec = normalize( directLight.direction + geometryViewDir );
              float fNdh = max( dot( geometryNormal, fHalfVec ), 0.0 );
              float fWetGlint = pow( fNdh, fDirExp ) * ( 0.24 + 0.28 * fWetDir ) * fWetDir * smoothstep( -0.08, 0.32, fNdl );
              reflectedLight.directDiffuse += directLight.color * ( fWetGlint * RECIPROCAL_PI );
            }
          }`;
          shader.fragmentShader =
            shader.fragmentShader.slice(0, hitIdx + needle.length) +
            sssChunk +
            shader.fragmentShader.slice(hitIdx + needle.length);
        }
      }
    };
    return mat;
  };
  const leafMat = applyFoliageShader(new THREE.MeshLambertMaterial(foliageBaseOpts), "ApexFoliage2026_v4", false);
  const undergrowthMat = applyFoliageShader(new THREE.MeshLambertMaterial(foliageBaseOpts), "ApexUndergrowth2026_v2", true);

  // Separate fissured pine/beech bark PBR material (warm dark grey-brown, zero green foliage tint!)
  const barkMaps = barkPBRMaps();
  const barkMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: barkMaps.map,
    normalMap: barkMaps.normalMap,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: barkMaps.roughnessMap,
    roughness: 0.90,
    metalness: 0.0,
    envMapIntensity: 0.30,
    vertexColors: true,
  });
  barkMat.customProgramCacheKey = () => "ApexBark2026_v1";
  barkMat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windUniform;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uWindTime;")
      .replace("#include <begin_vertex>", `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          // Cantilever trunk wind sway phase-locked 1:1 with leafMat macro gust + travelling wave so crowns never shear off trunks!
          float trunkMask = smoothstep(0.35, 5.6, position.y);
          vec3 trunkInstWp = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
          float trunkTravelWave = 0.55 + 0.45 * sin(trunkInstWp.x * 0.042 + trunkInstWp.z * 0.031 - uWindTime * 1.55);
          float tPhase = instanceMatrix[3][0] * 0.13 + instanceMatrix[3][2] * 0.17;
          float tGust = (sin(uWindTime * 1.15 + tPhase) * 0.075 + sin(uWindTime * 2.6 + tPhase * 2.1 + position.y * 0.7) * 0.012) * trunkTravelWave;
          transformed.x += tGust * trunkMask;
          transformed.z += tGust * 0.55 * trunkMask;
        #endif
      `);
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      wetSurface: true,
      cloudStrength: 0.65,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
  };

  const m4t = new THREE.Matrix4();
  const isDesertBiome = biome === "moab" || ridge;
  const desertJuniperPalette = [0x768260, 0x868c68, 0x657254, 0x928a62];
  const distantPalette = isDesertBiome
    ? desertJuniperPalette
    : usePhotoFoliage
      ? (club ? [0xc0d2b2, 0xcad6b4, 0xb8cab0] : [0xb4c8b0, 0xbeceb4, 0xacc2b6, 0xa8beae])
      : (club ? [0x66804a, 0x728a52, 0x64784a] : [0x50684a, 0x58704c, 0x547256, 0x486252]);
  plantStands(group, woodland, leafMat, barkMat, false, true, distantPalette, visualRand, distToTrackXZ);
  if (woodlandBroad.length) {
    plantStands(group, woodlandBroad, leafMat, barkMat, true, true, distantPalette, visualRand, distToTrackXZ);
  }

  // Eifel (club) dense 1,800-tree 3D hillside conifer forest carpet & skyline ridge-crest treeline
  // scattered onto the GIS DEM hill slopes (all skipShadowCast = true, packed into spatial instanced chunks)
  if (
    club &&
    heroAssets?.gis?.dem?.heights?.length &&
    heroAssets.gis.dem.cols > 0 &&
    heroAssets.gis.dem.rows > 0
  ) {
    const dem = heroAssets.gis.dem;
    const { cols, rows, rInOffset, rOutOffset, heights } = dem;
    const rInner = maxR + rInOffset;
    const rOuter = maxR + rOutOffset;
    const rSpan = Math.max(1, rOuter - rInner);
    const minHillR = rInner + 4;
    const maxHillR = Math.min(rInner + 335, rOuter - 20);
    const maxRidgeR = Math.min(rInner + 345, rOuter - 20);
    const sampleDemH = (r, theta) => {
      const rFrac = THREE.MathUtils.clamp((r - rInner) / rSpan, 0, 1);
      const v = Math.pow(rFrac, 1 / 1.18);
      const fj = v * (rows - 1);
      const j0 = Math.min(rows - 2, Math.floor(fj));
      const j1 = j0 + 1;
      const tj = fj - j0;
      let u = (theta / (Math.PI * 2)) % 1;
      if (u < 0) u += 1;
      const fi = u * cols;
      const i0 = Math.floor(fi) % cols;
      const i1 = (i0 + 1) % cols;
      const ti = fi - Math.floor(fi);
      const h00 = heights[j0 * cols + i0];
      const h10 = heights[j0 * cols + i1];
      const h01 = heights[j1 * cols + i0];
      const h11 = heights[j1 * cols + i1];
      const h0 = h00 + (h10 - h00) * ti;
      const h1 = h01 + (h11 - h01) * ti;
      return h0 + (h1 - h0) * tj;
    };
    const hRand = groveRandom((forestSeed ^ 0x3c6ef372) >>> 0);
    const targetCount = 4800;

    // Pass 1: Dedicated 360° ridge-crest treeline + cascading upper-mid sub-crest skirt
    // so every Eifel hilltop bristles with serrated pines AND zero bare light-green slopes peek below the crest.
    const ridgeSlices = 220;
    const ridgeCap = 1650;
    for (let sIdx = 0; sIdx < ridgeSlices && eifelHillConifers.length < ridgeCap; sIdx++) {
      const baseTheta = ((sIdx + (hRand() - 0.5) * 0.45) / ridgeSlices) * Math.PI * 2;
      let bestAng = -Infinity;
      let bestR = -1;
      for (let rProbe = rInner + 22; rProbe <= maxRidgeR; rProbe += 14) {
        const hProbe = sampleDemH(rProbe, baseTheta);
        if (!Number.isFinite(hProbe) || hProbe <= 24) continue;
        const elevAng = hProbe / rProbe;
        if (elevAng > bestAng) {
          bestAng = elevAng;
          bestR = rProbe;
        }
      }
      if (bestR < 0) continue;
      const crestCount = 2 + (hRand() < 0.72 ? 1 : 0);
      for (let k = 0; k < crestCount && eifelHillConifers.length < ridgeCap; k++) {
        const dr = (hRand() - 0.5) * 16;
        const dTheta = ((hRand() - 0.5) * 18) / Math.max(120, bestR);
        const r = THREE.MathUtils.clamp(bestR + dr, minHillR, maxRidgeR);
        const theta = baseTheta + dTheta;
        const hDem = sampleDemH(r, theta);
        if (!Number.isFinite(hDem) || hDem <= 24) continue;
        const slope = Math.abs(sampleDemH(Math.min(maxRidgeR, r + 6), theta) - sampleDemH(Math.max(rInner, r - 6), theta)) / 12;
        if (slope > 0.95) continue;
        const px = cx + Math.cos(theta) * r;
        const pz = cz + Math.sin(theta) * r;
        eifelHillConifers.push({
          p: new THREE.Vector3(px, groundY + hDem - 0.75, pz),
          slopeX: 0,
          slopeZ: 0,
          scale: 1.10 + hRand() * 0.88,
          stretchY: 0.98 + hRand() * 0.24,
          rot: hRand() * Math.PI * 2,
          leanX: (hRand() - 0.5) * 0.07,
          leanZ: (hRand() - 0.5) * 0.07,
        });
      }
      // Sub-crest upper-mid hillside conifer belt cascading 14..105 m below the crest pines
      const skirtCount = 4 + (hRand() < 0.65 ? 1 : 0);
      for (let k = 0; k < skirtCount && eifelHillConifers.length < ridgeCap; k++) {
        const dropR = 14 + ((k + hRand() * 0.75) / skirtCount) * 92;
        const r = THREE.MathUtils.clamp(bestR - dropR, minHillR, maxRidgeR);
        const dTheta = ((hRand() - 0.5) * 28) / Math.max(120, r);
        const theta = baseTheta + dTheta;
        const hDem = sampleDemH(r, theta);
        if (!Number.isFinite(hDem) || hDem < 6.0) continue;
        const slope = Math.abs(sampleDemH(Math.min(maxRidgeR, r + 6), theta) - sampleDemH(Math.max(rInner, r - 6), theta)) / 12;
        if (slope > 1.10) continue;
        const px = cx + Math.cos(theta) * r;
        const pz = cz + Math.sin(theta) * r;
        eifelHillConifers.push({
          p: new THREE.Vector3(px, groundY + hDem - 0.80, pz),
          slopeX: 0,
          slopeZ: 0,
          scale: 1.20 + hRand() * 0.92,
          stretchY: 1.00 + hRand() * 0.26,
          rot: hRand() * Math.PI * 2,
          leanX: (hRand() - 0.5) * 0.07,
          leanZ: (hRand() - 0.5) * 0.07,
        });
      }
    }

    // Pass 1b: Dense interlocking lower-to-mid slope Nürburgring pine forest carpet (rInner + 4 .. rInner + 215 m)
    // eliminates bare green mid-slope bands beneath the ridge-top silhouettes
    const midSlopeCap = 3550;
    const maxMidR = Math.min(rInner + 215, maxHillR);
    for (let attempt = 0; attempt < 680 && eifelHillConifers.length < midSlopeCap; attempt++) {
      const baseTheta = hRand() * Math.PI * 2;
      const baseR = minHillR + Math.pow(hRand(), 0.88) * Math.max(12, maxMidR - minHillR);
      const clusterSize = 14 + ((hRand() * 11) | 0);
      for (let k = 0; k < clusterSize && eifelHillConifers.length < midSlopeCap; k++) {
        const dr = (hRand() - 0.5) * 26;
        const dTheta = ((hRand() - 0.5) * 30) / Math.max(110, baseR);
        const r = THREE.MathUtils.clamp(baseR + dr, minHillR, maxMidR);
        const theta = baseTheta + dTheta;
        const hDem = sampleDemH(r, theta);
        if (!Number.isFinite(hDem) || hDem < 0.4) continue;
        const slope = Math.abs(sampleDemH(Math.min(maxHillR, r + 6), theta) - sampleDemH(Math.max(rInner, r - 6), theta)) / 12;
        if (slope > 1.12) continue;
        const px = cx + Math.cos(theta) * r;
        const pz = cz + Math.sin(theta) * r;
        eifelHillConifers.push({
          p: new THREE.Vector3(px, groundY + hDem - 0.80, pz),
          slopeX: 0,
          slopeZ: 0,
          scale: 1.18 + hRand() * 0.90,
          stretchY: 1.00 + hRand() * 0.26,
          rot: hRand() * Math.PI * 2,
          leanX: (hRand() - 0.5) * 0.07,
          leanZ: (hRand() - 0.5) * 0.07,
        });
      }
    }

    // Pass 2: Upper-to-mid interlocking hillside spruce stands spanning rInner + 4 m .. rInner + 260 m
    for (let attempt = 0; attempt < 720 && eifelHillConifers.length < targetCount; attempt++) {
      const baseTheta = hRand() * Math.PI * 2;
      const baseR = minHillR + hRand() * Math.max(10, maxHillR - minHillR);
      const clusterSize = 12 + ((hRand() * 10) | 0);
      for (let k = 0; k < clusterSize && eifelHillConifers.length < targetCount; k++) {
        const dr = (hRand() - 0.5) * 34;
        const dTheta = ((hRand() - 0.5) * 38) / Math.max(120, baseR);
        const r = THREE.MathUtils.clamp(baseR + dr, minHillR, maxHillR);
        const theta = baseTheta + dTheta;
        const hDem = sampleDemH(r, theta);
        if (!Number.isFinite(hDem) || hDem < 1.0) continue;
        const slope = Math.abs(sampleDemH(Math.min(maxHillR, r + 6), theta) - sampleDemH(Math.max(rInner, r - 6), theta)) / 12;
        if (slope > 1.05) continue;
        const px = cx + Math.cos(theta) * r;
        const pz = cz + Math.sin(theta) * r;
        eifelHillConifers.push({
          p: new THREE.Vector3(px, groundY + hDem - 0.78, pz),
          slopeX: 0,
          slopeZ: 0,
          scale: 1.12 + hRand() * 0.88,
          stretchY: 0.98 + hRand() * 0.26,
          rot: hRand() * Math.PI * 2,
          leanX: (hRand() - 0.5) * 0.07,
          leanZ: (hRand() - 0.5) * 0.07,
        });
      }
    }
    const eifelHillPalette = usePhotoFoliage
      ? [0x445c40, 0x384f36, 0x4f6647, 0x314631]
      : [0x243b24, 0x2c452a, 0x1d331f, 0x324c2e];
    plantStands(group, eifelHillConifers, leafMat, barkMat, false, true, eifelHillPalette, hRand, null);
  }

  // Valley-floor Moab desert sagebrush clumps around canyon mesas & washes
  if (moabValleySage.length) {
    const sageGeo = undergrowthGeometry(false);
    const sagePalette = (usePhotoFoliage
      ? [0xa8ae88, 0xc2aa72, 0x8f9c74, 0xb89a64]
      : [0x7c845c, 0xa08854, 0x6a7652, 0x987c4a]).map((h) => new THREE.Color(h));
    const sageMesh = new THREE.InstancedMesh(sageGeo, leafMat, moabValleySage.length);
    sageMesh.name = "Canyon sagebrush";
    sageMesh.castShadow = false;
    sageMesh.userData.skipShadowCast = true;
    sageMesh.receiveShadow = true;
    sageMesh.renderOrder = 4;
    const qs = new THREE.Quaternion(), eus = new THREE.Euler(), scs = new THREE.Vector3(), cs = new THREE.Color();
    moabValleySage.forEach((b, idx) => {
      qs.setFromEuler(eus.set(b.tiltX, b.rot, b.tiltZ, "ZXY"));
      scs.set(b.scaleXZ, b.scaleY, b.scaleXZ);
      sageMesh.setMatrixAt(idx, m4t.compose(b.p, qs, scs));
      cs.copy(sagePalette[Math.floor(b.tintSeed * sagePalette.length)]);
      cs.multiplyScalar(0.84 + 0.30 * ((b.tintSeed * 19) % 1));
      sageMesh.setColorAt(idx, cs);
    });
    sageMesh.instanceMatrix.needsUpdate = true;
    if (sageMesh.instanceColor) sageMesh.instanceColor.needsUpdate = true;
    sageMesh.computeBoundingSphere();
    addSpatialInstances(group, sageMesh, 180);
  }

  // Project a soft contact patch onto each trunk's supporting triangle. This
  // persists beyond the dynamic shadow camera and keeps the tree rooted on slopes.
  const trees = conifers.concat(broads);
  if (trees.length) {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d");
    const gradient = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, "rgba(0,0,0,.76)");
    gradient.addColorStop(0.3, "rgba(0,0,0,.44)");
    gradient.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = gradient;
    g.fillRect(0, 0, 64, 64);
    const shade = new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    const patches = new THREE.InstancedMesh(new THREE.PlaneGeometry(3.5, 3.5), shade, trees.length);
    trees.forEach(({ p, slopeX, slopeZ, scale }, k) => {
      m4t.set(scale, 0, 0, p.x, scale * slopeX, -scale * slopeZ, 1, p.y + 0.012,
        0, -scale, 0, p.z, 0, 0, 0, 1);
      patches.setMatrixAt(k, m4t);
    });
    patches.instanceMatrix.needsUpdate = true;
    patches.computeBoundingSphere();
    group.add(patches);
  }

  const coniferPalette = isDesertBiome
    ? desertJuniperPalette
    : usePhotoFoliage
      ? [0xd4e2c8, 0xc8dac2, 0xdfe8cf, 0xc2d4bc, 0xd8e4c8, 0xcad8c4]
      : [0x567a54, 0x648256, 0x688448, 0x487054, 0x607c4c, 0x587254];
  const broadPalette = isDesertBiome
    ? desertJuniperPalette
    : usePhotoFoliage
      ? [0xb4c89e, 0xaac096, 0xc0cc9c, 0xb8c694, 0xa4bc98, 0xb2c29a]
      : [0x547833, 0x5c7436, 0x738640, 0x758a39, 0x50753a, 0x76873c];
  plantStands(group, conifers, leafMat, barkMat, false, false, coniferPalette, visualRand, distToTrackXZ);
  plantStands(group, broads, leafMat, barkMat, true, false, broadPalette, visualRand, distToTrackXZ);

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

  if (props) {
    // Type 0: Ribbed Tire Wall Stacks (exact pr.pos, pr.yaw, pr.half collision bounds!)
    // + Continuous Grounded FIA Conveyor-Belt Front Fascia Strip with weathered red/white stripes & rub marks
    const items = [];
    for (let propIdx = 0; propIdx < props.length; propIdx++) {
      const pr = props[propIdx];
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
    const total = items.reduce((s, it) => s + it.cols * it.levels, 0);
    if (total) {
      const tireGeo = buildRibbedTireGeo();
      const barrier = new THREE.InstancedMesh(tireGeo, tireMat, total);
      const rubberTones = [0xd6d8de, 0xc3c6cd, 0xcecac4, 0xb9bdc5].map((h) => new THREE.Color(h));
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
      const dir = new THREE.Vector3(), sideDir = new THREE.Vector3(), p = new THREE.Vector3(), s = new THREE.Vector3();
      const toTrack = new THREE.Vector3();
      const fPos = [], fUv = [], fIdx = [];
      const stackRecords = [];
      const tireMeta = new Array(total);
      let k = 0;

      for (const it of items) {
        const { pr } = it;
        q.setFromAxisAngle(upY, pr.yaw);
        dir.set(it.alongX ? 1 : 0, 0, it.alongX ? 0 : 1).applyQuaternion(q);
        sideDir.set(-dir.z, 0, dir.x);
        const bottomY = pr.pos[1] - pr.half[1];
        const topY = pr.pos[1] + pr.half[1];
        const colBots = new Float32Array(it.cols);

        for (let c = 0; c < it.cols; c++) {
          p.set(pr.pos[0], 0, pr.pos[2])
            .addScaledVector(dir, -it.halfLong + (2 * c + 1) * it.rLong);
          // Ground every individual tire stack column solidly into sloping shoulders
          // while preserving exact physics collision top height (topY).
          let minTerrY = bottomY;
          for (const off of [0, -it.r * 0.85, it.r * 0.85]) {
            const hit = groundHit(p.x + sideDir.x * off, p.z + sideDir.z * off);
            if (hit && hit.point.y < minTerrY) minTerrY = hit.point.y;
          }
          const colBotY = Math.min(bottomY, minTerrY - 0.06);
          colBots[c] = colBotY;
          const colLevelH = Math.max(it.levelH, (topY - colBotY) / it.levels);
          s.set(it.alongX ? it.rLong : it.r, colLevelH, it.alongX ? it.r : it.rLong);
          for (let lev = 0; lev < it.levels; lev++) {
            p.y = colBotY + (lev + 0.5) * colLevelH;
            m4.compose(p, q, s);
            barrier.setMatrixAt(k, m4);
            const tone = rubberTones[(c * 3 + lev * 5) & 3];
            barrier.setColorAt(k, tone);
            tireMeta[k] = {
              propIdx: it.propIdx,
              x: p.x,
              y: p.y,
              z: p.z,
              lev,
              maxLev: it.levels,
              radius: Math.max(it.r, it.rLong),
              height: colLevelH,
              colorHex: tone.getHex(),
            };
            k++;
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

      // Group contiguous square tire-wall stacks into curved corner runs so the FIA red/white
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
        let uAcc = 0;
        let windSum = 0;
        for (let i = 0; i < pts.length; i++) {
          const pt = pts[i];
          if (i > 0) uAcc += Math.hypot(pt.x - pts[i - 1].x, pt.z - pts[i - 1].z);
          if (i < pts.length - 1) {
            const tx = pts[i + 1].x - pt.x;
            const tz = pts[i + 1].z - pt.z;
            // (-tz, tx) is cross(tan, up); positive dot with track-facing normal means (b0,b1,t0) faces track
            windSum += (-tz) * pt.nx + tx * pt.nz;
          }
          const fHit = groundHit(pt.x, pt.z);
          const beltBotY = Math.min(pt.botY, fHit ? fHit.point.y - 0.06 : pt.botY);
          const beltTopY = Math.max(pt.topY - 0.03, fHit ? fHit.point.y + 0.16 : pt.topY - 0.03);
          const uCoord = uAcc / 4.2;
          fPos.push(pt.x, beltBotY, pt.z, pt.x, beltTopY, pt.z);
          fUv.push(uCoord, 0.0, uCoord, 1.0);
        }
        const flipWinding = windSum < 0;
        for (let i = 0; i < pts.length - 1; i++) {
          const b0 = baseV + i * 2;
          const t0 = b0 + 1;
          const b1 = b0 + 2;
          const t1 = b0 + 3;
          if (!flipWinding) fIdx.push(b0, b1, t0, b1, t1, t0);
          else fIdx.push(b0, t0, b1, b1, t0, t1);
        }
      };

      const squareRuns = [];
      let curRun = [];
      for (const rec of stackRecords) {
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
      barrier.name = "Tire wall";
      barrier.castShadow = true;
      barrier.receiveShadow = true;
      barrier.instanceMatrix.needsUpdate = true;
      if (barrier.instanceColor) barrier.instanceColor.needsUpdate = true;
      barrier.computeBoundingSphere();
      const tireSpatial = addSpatialInstances(group, barrier, 124);
      if (tireSpatial?.map) {
        for (let ti = 0; ti < total; ti++) {
          const meta = tireMeta[ti];
          const mapped = tireSpatial.map[ti];
          if (!meta || !mapped) continue;
          const matArr = mapped.mesh.instanceMatrix.array;
          const off = mapped.localIdx * 16;
          const rec = {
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
          };
          tireWallRecords.push(rec);
          let list = tiresByProp.get(meta.propIdx);
          if (!list) {
            list = [];
            tiresByProp.set(meta.propIdx, list);
          }
          list.push(rec);
        }
      }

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
          roughness: 0.78,
          metalness: 0.04,
          envMapIntensity: 0.52,
          side: THREE.DoubleSide,
        });
        fasciaMat.customProgramCacheKey = () => "ApexTireFascia2026_v1";
        fasciaMat.onBeforeCompile = (shader) => {
          applyWorldAtmosphere?.(shader, {
            cloudShadows: true,
            dualCascade: true,
            aerialPerspective: true,
            cloudStrength: 0.62,
            farFadeStart: 145.0,
            farFadeEnd: 215.0,
          });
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
      const tireGeo = buildRibbedTireGeo();
      const barrier = new THREE.InstancedMesh(tireGeo, tireMat, stacks.length * 2);
      const rubberTones = [0xd6d8de, 0xc3c6cd, 0xcecac4, 0xb9bdc5].map((h) => new THREE.Color(h));
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
      const sc = new THREE.Vector3(0.55, 0.55, 0.55);
      const pos = new THREE.Vector3();
      const tireMeta = new Array(stacks.length * 2);
      stacks.forEach((st, k) => {
        const stP = v3(st.p);
        const stU = v3(st.u);
        for (const level of [0, 1]) {
          pos.copy(stP).addScaledVector(stU, 0.28 + level * 0.56);
          m4.compose(pos, q, sc);
          barrier.setMatrixAt(2 * k + level, m4);
          const tone = rubberTones[(k + level) & 3];
          barrier.setColorAt(2 * k + level, tone);
          tireMeta[2 * k + level] = {
            propIdx: -1,
            x: pos.x,
            y: pos.y,
            z: pos.z,
            lev: level,
            maxLev: 2,
            radius: 0.55,
            height: 0.56,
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
          });
        }
      }
    }
  }

  const apexBollardPos = layout.apexBollardPos.map(v3);

  // ------------------------------------------- Raked FIA Pebble Gravel-Trap Run-Off Beds + Trackside Undergrowth Belt
  {
    const gMaps = gravelTrapPBRMaps();
    const gravel = new Set();
    const pos = [], uvs = [], col = [], gidx = [];
    const tintBase = new THREE.Color(biome === "moab" ? 0xc89a78 : 0xd2c8b0);
    const G = 5; // inner buried lip -> inner bed -> center -> outer bed -> outer buried lip
    for (const z of zones.slice(0, 4)) {
      const out = -insideSign(z.peakIdx);
      const rIn = out > 0 ? 2 : 1, rOut = out > 0 ? 3 : 0;
      const i0 = (z.start - 3 + n) % n;
      const len = Math.min(n, z.len + 6);
      const vbase = pos.length / 3;
      const A = new THREE.Vector3(), B = new THREE.Vector3(), u = new THREE.Vector3();
      for (let s = 0; s < len; s++) {
        const i = (i0 + s) % n;
        gravel.add(2 * i + Number(out > 0));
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
        const dIn = Math.min(wSpan * 0.45, nearKerb ? 2.08 : 0.50);
        const dOut = Math.max(dIn + 1.2, wSpan * 0.94);
        const dMid = (dIn + dOut) * 0.5;
        const fs = [
          dIn / wSpan,
          Math.min(dMid, dIn + 0.35) / wSpan,
          dMid / wSpan,
          Math.max(dMid, dOut - 0.35) / wSpan,
          dOut / wSpan,
        ];
        const endCap = s === 0 || s === len - 1;
        const lifts = endCap
          ? [-0.065, -0.055, -0.055, -0.055, -0.065]
          : [-0.065, 0.014, 0.016, 0.014, -0.065];
        for (let k = 0; k < G; k++) {
          const p = A.clone().lerp(B, fs[k]).addScaledVector(u, lifts[k]);
          pos.push(p.x, p.y, p.z);
          uvs.push((s * 2.5) / 3.0, (fs[k] * wSpan) / 3.0);
          const m = 0.92 + (gravelRand() - 0.5) * 0.12;
          col.push(tintBase.r * m, tintBase.g * m, tintBase.b * m);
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
      g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(col), 3));
      g.setIndex(gidx);
      g.computeVertexNormals();
      const gravelMat = new THREE.MeshStandardMaterial({
        map: gMaps.map,
        normalMap: gMaps.normalMap,
        normalScale: new THREE.Vector2(0.62, 0.62),
        roughnessMap: gMaps.roughnessMap,
        vertexColors: true,
        roughness: 0.95,
        metalness: 0.0,
        envMapIntensity: 0.42,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        side: THREE.DoubleSide,
      });
      gravelMat.customProgramCacheKey = () => "ApexGravelTrap2026_v2";
      gravelMat.onBeforeCompile = (shader) => {
        shader.uniforms.uGravelWetness = WORLD_ATMO.uWetness;
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nvarying vec3 vGravelWorld;")
          .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGravelWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;");
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nuniform float uGravelWetness;\nvarying vec3 vGravelWorld;")
          .replace("#include <color_fragment>", `
            #include <color_fragment>
            // Rotated world-space macro pebble breakup (eliminates repetitive rake bands) + rain wetness darkening
            vec2 gWp = vGravelWorld.xz;
            vec3 gMacA = texture2D(map, mat2(0.041, -0.027, 0.027, 0.041) * gWp + vec2(0.17, 0.43)).rgb;
            vec3 gMacB = texture2D(map, mat2(-0.115, 0.088, -0.088, -0.115) * gWp + vec2(0.61, 0.29)).rgb;
            float gBreak = 0.84 + 0.24 * gMacA.r + 0.12 * (gMacB.g - 0.5);
            float gWet = clamp(uGravelWetness, 0.0, 1.0);
            float gWetPatch = smoothstep(0.32, 0.72, gMacA.g * 0.62 + gMacB.r * 0.38);
            float gWetDark = mix(1.0, 0.54 - 0.10 * gWetPatch, gWet);
            diffuseColor.rgb *= gBreak * gWetDark;
          `)
          .replace("#include <roughnessmap_fragment>", `
            #include <roughnessmap_fragment>
            // Wet-reactive gravel roughness: rain-slicked pebble crowns & damp raked furrows glisten naturally
            float gWetR = clamp(uGravelWetness, 0.0, 1.0);
            if (gWetR > 0.01) {
              #ifdef USE_ROUGHNESSMAP
                float gCrownGloss = 1.0 - smoothstep(0.78, 0.96, texelRoughness.g);
              #else
                float gCrownGloss = 0.4;
              #endif
              float gWetRough = mix(0.46, 0.26, clamp(gWetPatch * 0.62 + gCrownGloss * 0.38, 0.0, 1.0));
              roughnessFactor = mix(roughnessFactor, gWetRough, gWetR * 0.85);
            }
          `);
        applyWorldAtmosphere?.(shader, {
          cloudShadows: true,
          dualCascade: true,
          aerialPerspective: true,
          cloudStrength: 0.64,
          farFadeStart: 145.0,
          farFadeEnd: 215.0,
        });
      };
      const gravelMesh = new THREE.Mesh(g, gravelMat);
      gravelMesh.name = "Gravel traps";
      gravelMesh.receiveShadow = true;
      group.add(gravelMesh);
    }

    // Distance-culled trackside undergrowth belt (0.6-1.7m shrubs, brambles & ferns)
    // clustered around tree-line skirts & behind Armco/barriers (strictly clear of tarmac, gravel & kerbs!)
    const undergrowthMeshes = [];
    {
      const shrubs = [], ferns = [];
      const uRand = groveRandom((forestSeed ^ 0x517cc1b7) >>> 0);
      const tryBush = (px, pz, fernBias = 0.45) => {
        const pt = new THREE.Vector3(px, groundY, pz);
        // Stay cleanly outside tarmac, kerbs, Astroturf, and 8m shoulder gravel traps
        if (!clearOfTrack(pt, 8.6)) return;
        if (!clearOfBuildings(pt, 2.2)) return;
        if (!clearOfProps(pt, 1.45)) return;
        const hit = groundHit(px, pz);
        if (hit) {
          if (Math.abs(hit.face.normal.y) < APRON_COS) return;
          pt.y = hit.point.y - 0.09;
        } else {
          pt.y = groundY - 0.09;
        }
        const slopeTiltX = hit ? THREE.MathUtils.clamp(-hit.slopeZ * 0.55, -0.28, 0.28) : 0;
        const slopeTiltZ = hit ? THREE.MathUtils.clamp(hit.slopeX * 0.55, -0.28, 0.28) : 0;
        const entry = {
          p: pt,
          rot: uRand() * Math.PI * 2,
          scaleXZ: 0.65 + uRand() * 0.92,
          scaleY: 0.60 + uRand() * 1.05, // 0.6 - 1.7m height
          tiltX: slopeTiltX + (uRand() - 0.5) * 0.12,
          tiltZ: slopeTiltZ + (uRand() - 0.5) * 0.12,
          tintSeed: uRand(),
        };
        (uRand() < fernBias ? ferns : shrubs).push(entry);
      };

      // 1. Cluster natural undergrowth skirts around near-track trees
      for (let ti = 0; ti < trees.length; ti++) {
        const t = trees[ti];
        const count = biome === "moab" ? 1 : (1 + ((uRand() * 2.2) | 0));
        for (let k = 0; k < count; k++) {
          const ang = uRand() * Math.PI * 2;
          const dist = 1.6 + uRand() * 3.0;
          tryBush(t.p.x + Math.cos(ang) * dist, t.p.z + Math.sin(ang) * dist, biome === "moab" ? 0.25 : 0.48);
        }
      }
      // 2. Cluster brambles/ferns/sagebrush tucked cleanly BEHIND trackside barriers
      if (props) {
        const bDir = new THREE.Vector3(), bSide = new THREE.Vector3(), bToTrack = new THREE.Vector3();
        const bQ = new THREE.Quaternion();
        for (let pi = 0; pi < props.length; pi += 2) {
          const pr = props[pi];
          if (pr.type > 2) continue;
          bQ.setFromAxisAngle(upY, pr.yaw);
          const alongX = pr.half[0] >= pr.half[2];
          const halfLen = alongX ? pr.half[0] : pr.half[2];
          const thick = Math.min(pr.half[0], pr.half[2]);
          bDir.set(alongX ? 1 : 0, 0, alongX ? 0 : 1).applyQuaternion(bQ);
          bSide.set(-bDir.z, 0, bDir.x);
          const backSign = towardTrackXZ(pr.pos[0], pr.pos[2], bToTrack).dot(bSide) >= 0 ? -1 : 1;
          const clumps = Math.min(3, Math.max(1, Math.round(halfLen / 4.5)));
          for (let c = 0; c < clumps; c++) {
            const along = (uRand() * 2 - 1) * halfLen;
            const behind = backSign * (thick + 1.85 + uRand() * 3.4);
            tryBush(
              pr.pos[0] + bDir.x * along + bSide.x * behind,
              pr.pos[2] + bDir.z * along + bSide.z * behind,
              biome === "moab" ? 0.30 : 0.55,
            );
          }
        }
      }

      const bushPalette = usePhotoFoliage
        ? (biome === "moab"
            ? [0xa8ae88, 0xc2aa72, 0x8f9c74, 0xc89e64]
            : biome === "eifel"
              ? [0x8ea874, 0x7a9664, 0x9eb27c, 0x6e8858]
              : [0x98b07e, 0x829c6e, 0xa8ba84, 0x728c62])
        : (biome === "moab"
            ? [0x7c845c, 0xa08854, 0x6a7652, 0xa8804a]
            : biome === "eifel"
              ? [0x446636, 0x52723c, 0x5c7640, 0x3b5830]
              : [0x4a6c3e, 0x587844, 0x426038, 0x627c48]);

      const emitUndergrowth = (list, isFern) => {
        if (!list.length) return;
        const geo = undergrowthGeometry(isFern);
        const cells = new Map();
        const cellSize = 140;
        for (const item of list) {
          const key = `${Math.floor(item.p.x / cellSize)},${Math.floor(item.p.z / cellSize)}`;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(item);
        }
        const hues = bushPalette.map((h) => new THREE.Color(h));
        const q = new THREE.Quaternion(), eu = new THREE.Euler();
        const sc = new THREE.Vector3(), m = new THREE.Matrix4(), colC = new THREE.Color();
        for (const members of cells.values()) {
          const im = new THREE.InstancedMesh(geo, undergrowthMat, members.length);
          im.name = isFern ? "Undergrowth ferns" : "Undergrowth shrubs";
          im.castShadow = false;
          im.userData.skipShadowCast = true;
          im.receiveShadow = true;
          im.renderOrder = 4;
          members.forEach((b, idx) => {
            q.setFromEuler(eu.set(b.tiltX, b.rot, b.tiltZ, "ZXY"));
            sc.set(b.scaleXZ, b.scaleY, b.scaleXZ);
            im.setMatrixAt(idx, m.compose(b.p, q, sc));
            colC.copy(hues[Math.floor(b.tintSeed * hues.length)]);
            colC.multiplyScalar(0.84 + 0.30 * ((b.tintSeed * 19) % 1));
            im.setColorAt(idx, colC);
          });
          im.instanceMatrix.needsUpdate = true;
          if (im.instanceColor) im.instanceColor.needsUpdate = true;
          im.computeBoundingSphere();
          group.add(im);
          undergrowthMeshes.push(im);
        }
      };
      emitUndergrowth(shrubs, false);
      emitUndergrowth(ferns, true);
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

    group.userData.focusVerge = plantedVerge(track, group, gravel, kappa, windUniform, biome, undergrowthMeshes, grassExclusions, carPosUniform);
  }

  // ------------------------------------------- Corrugated Galvanized Armco + I-Posts + Precast Walls + Catch-Fence
  const galvMaps = galvanizedMetalPBRMaps();
  const armcoMat = new THREE.MeshStandardMaterial({
    color: 0x9aa4b0,
    map: galvMaps.map,
    normalMap: galvMaps.normalMap,
    normalScale: new THREE.Vector2(0.76, 0.76),
    roughnessMap: galvMaps.roughnessMap,
    metalness: 0.52,
    roughness: 1.0,
    envMapIntensity: 0.68,
    side: props ? THREE.FrontSide : THREE.DoubleSide,
  });
  armcoMat.customProgramCacheKey = () => "ApexArmcoGalv2026_v2";
  armcoMat.onBeforeCompile = (shader) => {
    applyFenceRippleShader(shader, fenceRipple, 0.85);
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
  const postSteelMat = wireAtmo(new THREE.MeshStandardMaterial({
    color: 0x4c545e, metalness: 0.62, roughness: 0.48,
  }), "ApexBarrierPost2026_v1", 0.62);

  if (props) {
    const sfRes = layout.perimeterLayout?.railSpans?.length
      ? straightFencing(group, null, postSteelMat, armcoMat, groundHit, layout.perimeterLayout, fenceRipple)
      : null;
    if (sfRes) {
      if (sfRes.railsMesh) {
        sfRes.railsMesh.layers.enable(REFLECT_CAR_LAYER);
        armcoDeformMeshes.push(sfRes.railsMesh);
      }
      if (sfRes.topRailMesh) armcoDeformMeshes.push(sfRes.topRailMesh);
      if (sfRes.catchFenceMesh) armcoDeformMeshes.push(sfRes.catchFenceMesh);
      if (sfRes.termMesh) armcoDeformMeshes.push(sfRes.termMesh);
      if (sfRes.uprights) {
        sfRes.uprights.userData.perimPostMeta = sfRes.uprightMeta;
        armcoDeformPosts.push(sfRes.uprights);
      }
      for (let si = 0; si < sfRes.railSpans.length; si++) {
        const [a, b] = sfRes.railSpans[si];
        pushBarrierSeg(a.x, a.y, a.z, b.x, b.y, b.z, 0.105, 1, sfRes.railsMesh);
      }
    }

    const armco = props.filter((p) => p.type === 1);
    if (armco.length) {
      const grRes = buildGuardrails(group, armco, postSteelMat, armcoMat, groundHit, layout.guardrailLayout);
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

    // Type 2: Weathered Precast FIA Concrete Walls (world-meter UVs, zero stretch) + Catch-Fence Uprights
    const walls = props.filter((p) => p.type === 2);
    if (walls.length) {
      const cMaps = concreteWallPBRMaps();
      const wallGeo = new THREE.BoxGeometry(2, 2, 2);
      const wallMat = new THREE.MeshStandardMaterial({
        map: cMaps.map,
        normalMap: cMaps.normalMap,
        normalScale: new THREE.Vector2(0.78, 0.78),
        roughness: 0.84,
        metalness: 0.06,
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

        // Subtle FIA debris catch-fence steel uprights & tension cables rising above wall top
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
        const wireMat = new THREE.MeshStandardMaterial({
          color: 0x8a95a2, metalness: 0.78, roughness: 0.35,
        });
        const wMesh = new THREE.InstancedMesh(wireGeo, wireMat, fenceRails.length);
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
        const cfMesh = new THREE.InstancedMesh(panelGeo, createCatchFenceMaterial(2.56, fenceRipple), fencePanels.length);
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

  // ------------------------------------------- Open Space-Frame FIA Start/Finish Timing Gantry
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
    gantry.add(new THREE.Mesh(mergeSimpleGeos(trussGeos), archSteelMat));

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

    // 5 High-Contrast Hooded FIA LED Start-Light Pods (dual stacked lenses per pod!)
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
      // Dual stacked FIA lenses (top & bottom) inside individual sun-hood visors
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

  /** Sync 5 hooded FIA start gantry pods with countdown: high HDR bloom (4.2 red / 3.8 green). */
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
    const hardware = mergeSimpleGeos([
      new THREE.BoxGeometry(1, 1.24, 0.095).translate(0, 1.62, 0),
      ...[-0.32, 0.32].map(x => new THREE.BoxGeometry(0.045, 1.95, 0.08).translate(x, 0.10, 0)),
    ]);
    const face = new THREE.PlaneGeometry(0.976, 1.18).translate(0, 1.62, 0.064);
    const placements = layout.signPlacements.map((pl) => {
      const p = v3(pl.p);
      const normal = v3(pl.normal);
      const right = v3(pl.right);
      const xf = new THREE.Matrix4().makeBasis(right, upY, normal)
        .scale(new THREE.Vector3(pl.width, pl.height, 1)).setPosition(p);
      return { ...pl, xf, p, normal };
    });
    if (placements.length) {
      const supports = new THREE.InstancedMesh(hardware, postSteelMat, placements.length);
      supports.name = "Circuit marker supports";
      supports.castShadow = true;
      supports.receiveShadow = true;
      placements.forEach(({xf},i) => supports.setMatrixAt(i,xf));
      supports.instanceMatrix.needsUpdate = true;
      supports.computeBoundingSphere();
      const signsMesh = circuitSigns(face, placements);
      group.add(supports, signsMesh);

      const signPosArr = signsMesh.geometry.attributes.position.array;
      const boardCenter = new THREE.Vector3();
      placements.forEach((pl, i) => {
        boardCenter.set(0, 1.35, 0).applyMatrix4(pl.xf);
        const bCid = pl.colliderId;
        if (bCid > 0) {
          destructibleById.set(bCid, {
            type: "foam_board",
            colliderId: bCid,
            supportsMesh: supports,
            signsMesh,
            index: i,
            pos: [boardCenter.x, boardCenter.y, boardCenter.z],
            yaw: pl.yaw,
            width: pl.width,
            height: pl.height,
            meters: pl.meters,
            sector: pl.sector,
            label: pl.label,
            color: pl.meters ? 0xd8dce2 : pl.sector ? 0x53edd4 : 0xffda3e,
            accentColor: pl.meters ? 0xdc2e26 : 0x10161e,
            origSupportMat: Float32Array.from(pl.xf.elements),
            origVerts: Float32Array.from(signPosArr.subarray(i * 18, i * 18 + 18)),
            broken: false,
          });
        }
      });
    }
  }

  // ------------------------------------------- Flexible Orange/Yellow FIA Apex Corner-Cut Bollards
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
      bollards.name = "FIA apex bollards";
      bollards.castShadow = true;
      bollards.receiveShadow = true;
      const bm4 = new THREE.Matrix4(), bq = new THREE.Quaternion(), bs = new THREE.Vector3(1, 1, 1);
      bollardSites.forEach((site, i) => {
        const bp = v3(site.p);
        bm4.compose(bp, bq, bs);
        bollards.setMatrixAt(i, bm4);
        const blCid = site.colliderId;
        if (blCid > 0) {
          destructibleById.set(blCid, {
            type: "flex_bollard",
            colliderId: blCid,
            mesh: bollards,
            index: i,
            pos: [bp.x, bp.y + 0.26, bp.z],
            yaw: 0,
            origMat: Float32Array.from(bm4.elements),
            broken: false,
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
    // Sculpted teardrop envelope lathe profile (~15 m tall, 11 m diameter)
    const lathePts = [];
    for (let k = 0; k <= 14; k++) {
      const t = k / 14;
      const y = t * 15.0;
      const r = t < 0.14
        ? 1.15 + (t / 0.14) * 1.35
        : Math.sin(Math.pow((t - 0.08) / 0.92, 0.72) * Math.PI) * 5.6;
      lathePts.push(new THREE.Vector2(Math.max(0.05, r), y));
    }
    const envGeo = new THREE.LatheGeometry(lathePts, 18);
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
      for (const sx of [-0.72, 0.72]) {
        for (const sz of [-0.72, 0.72]) {
          const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 2.2, 4), ropeMat);
          rope.position.set(sx, 2.25, sz);
          bg.add(rope);
        }
      }
      const burnerMat = new THREE.MeshBasicMaterial({ color: 0xffa838, toneMapped: false });
      const burner = new THREE.Mesh(new THREE.SphereGeometry(0.62, 8, 6), burnerMat);
      burner.position.set(0, 3.65, 0);
      bg.add(burner);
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
      balloonSpecs.push({ group: bg, burnerMat, baseX, baseY, baseZ, phase: bi * 2.9 + 0.7 });
    }
  }

  // Expose live FIA Digi-Flag mode hook (0=green, 1=wet amber, 2=flashing yellow, 3=checkered; null=auto)
  group.userData.setFlagMode = (mode) => {
    if (mode == null) {
      explicitFlagMode = null;
      return;
    }
    const clamped = Math.max(0, Math.min(3, Math.round(Number(mode) || 0)));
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
  group.userData.updateAmbience = (timeSec = 0, wetness = 0, carPos = null) => {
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
    groundWetUniform.value = w;
    groundMat.roughness = 0.95 - 0.40 * w;
    groundMat.envMapIntensity = 0.42 + 0.65 * w;

    // Live shader-driven FIA Digi-Flag panels (zero material.needsUpdate / zero texture swaps!)
    if (explicitFlagMode === null) {
      flagModeUniform.value = w > 0.35 ? 1.0 : 0.0;
    }

    // Monotonically integrate phase for crowd flags & FIA marshals on the CPU (zero t * dRate/dt spikes!)
    const fm = flagModeUniform.value;
    const cheerClamped = Math.max(0, Math.min(1.2, crowdCheerUniform.value));
    const crowdRate = fm > 2.5
      ? 3.10
      : fm > 1.5
        ? 0.78
        : (1.15 + 1.65 * Math.min(1.0, cheerClamped));
    crowdFlagPhaseUniform.value += rDt * crowdRate;
    const marshalRate = fm > 2.5 ? 4.05 : (fm > 1.5 ? 3.45 : (fm > 0.5 ? 2.30 : 1.40));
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

    // Gentle distant drifting hot-air balloons + intermittent propane burner glow
    for (let bi = 0; bi < balloonSpecs.length; bi++) {
      const b = balloonSpecs[bi];
      const ph = b.phase;
      b.group.position.set(
        b.baseX + Math.sin(t * 0.045 + ph) * 24.0,
        b.baseY + Math.sin(t * 0.18 + ph * 1.4) * 4.5,
        b.baseZ + Math.cos(t * 0.038 + ph * 0.8) * 18.0,
      );
      b.group.rotation.y = Math.sin(t * 0.07 + ph) * 0.65;
      const burnCycle = (t + ph * 3.1) % 9.5;
      const burn = burnCycle < 1.1 ? Math.sin((burnCycle / 1.1) * Math.PI) : 0.0;
      b.burnerMat.color.setRGB(0.28 + burn * 3.6, 0.12 + burn * 2.0, 0.04 + burn * 0.45);
    }

    // Subtle timing tower accent pulse
    for (let i = 0; i < timingPulseMats.length; i++) {
      const hb = 0.74 + 0.26 * Math.sin(t * 2.2 + i);
      timingPulseMats[i].emissive.setRGB(0.95 * hb, 0.041 * hb, 0.018 * hb);
    }

    // Smooth damped Box #27 pit-stop lollipop release swing
    raceDayWorld?.updatePitChoreography?.(t);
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
      const triCount = (idxArr.length / 3) | 0;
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
  const _touchedTireMeshes = [];
  let _instVisitToken = 1;
  let _tireVisitToken = 1;
  let _segVisitToken = 1;

  // Unified perimeter fence deformation parameters shared bit-for-bit across
  // Perimeter rails, Perimeter top rails, Perimeter catch-fence mesh & Perimeter uprights
  // so posts, mesh, top rail & W-beams stay 100% welded at every height with zero detachment!
  const PERIM_DEFORM_RAD = 3.0;
  const PERIM_MAX_BASE = 0.30;
  const PERIM_MAX_TILT = 0.14;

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
          if (tLen > maxTotalDent) {
            const sc = maxTotalDent / tLen;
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
    const r2 = PERIM_DEFORM_RAD * PERIM_DEFORM_RAD;
    const gx0 = Math.floor((wx - PERIM_DEFORM_RAD) / DESTR_VERT_CELL);
    const gx1 = Math.floor((wx + PERIM_DEFORM_RAD) / DESTR_VERT_CELL);
    const gz0 = Math.floor((wz - PERIM_DEFORM_RAD) / DESTR_VERT_CELL);
    const gz1 = Math.floor((wz + PERIM_DEFORM_RAD) / DESTR_VERT_CELL);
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
          const t = 1 - d / PERIM_DEFORM_RAD;
          const w = t * t * (3 - 2 * t);
          if (w < 0.005) continue;

          const baseStep = Math.min(0.28, (0.09 + sev * 0.14) * w);
          const tiltStep = Math.min(0.11, (0.035 + sev * 0.055) * w);
          const s4 = vi * 4;
          let bx = vState[s4] + pushX * baseStep;
          let bz = vState[s4 + 1] + pushZ * baseStep;
          const bLen = Math.hypot(bx, bz);
          if (bLen > PERIM_MAX_BASE) {
            const sc = PERIM_MAX_BASE / bLen;
            bx *= sc; bz *= sc;
          }
          let lx = vState[s4 + 2] + pushX * tiltStep;
          let lz = vState[s4 + 3] + pushZ * tiltStep;
          const lLen = Math.hypot(lx, lz);
          if (lLen > PERIM_MAX_TILT) {
            const sc = PERIM_MAX_TILT / lLen;
            lx *= sc; lz *= sc;
          }
          vState[s4] = bx;
          vState[s4 + 1] = bz;
          vState[s4 + 2] = lx;
          vState[s4 + 3] = lz;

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
            const crimpStep = Math.min(0.11, (0.035 + sev * 0.055) * w) * crease * cW;
            const c2 = vi * 2;
            let cx = vCrimp[c2] + pushX * crimpStep;
            let cz = vCrimp[c2 + 1] + pushZ * crimpStep;
            const cLen = Math.hypot(cx, cz);
            if (cLen > 0.12) { cx *= 0.12 / cLen; cz *= 0.12 / cLen; }
            vCrimp[c2] = cx;
            vCrimp[c2 + 1] = cz;
            offX += cx;
            offZ += cz;
            offY -= 0.035 * w * cW;
            const totXZ = Math.hypot(offX, offZ);
            if (totXZ > 0.42) {
              const sc = 0.42 / totXZ;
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
            const origLat = rx * fnx + rz * fnz;
            if (origLat < minRidgeLat || origLat > maxRidgeLat) continue;

            const curLat = (arr[o] - _nearCx) * fnx + (arr[o + 2] - _nearCz) * fnz;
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
    const radius = 2.6;
    const maxDent = Math.min(0.42, 0.12 + sev * 0.22);

    let anyChanged = false;
    for (let mi = 0; mi < armcoMeshIndices.length; mi++) {
      const entry = armcoMeshIndices[mi];
      if (entry.perimLocalH) {
        if (deformPerimeterMesh(entry, wx, wz, pushX, pushZ, sev)) anyChanged = true;
      } else {
        if (deformMeshInward(entry, wx, wy, wz, pushX, pushY, pushZ, radius, maxDent, 0.42)) {
          anyChanged = true;
        }
      }
    }

    // Bend nearby Armco steel I-posts, reflectors & ground-pivoted Perimeter uprights
    const pRad = 3.2;
    const pRad2 = pRad * pRad;
    const perimRad2 = PERIM_DEFORM_RAD * PERIM_DEFORM_RAD;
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
            const t = 1 - d / PERIM_DEFORM_RAD;
            const w = t * t * (3 - 2 * t);
            if (w < 0.005) continue;

            const baseStep = Math.min(0.28, (0.09 + sev * 0.14) * w);
            const tiltStep = Math.min(0.11, (0.035 + sev * 0.055) * w);
            const s4 = instIdx * 4;
            let bx = grp.postState[s4] + pushX * baseStep;
            let bz = grp.postState[s4 + 1] + pushZ * baseStep;
            const bLen = Math.hypot(bx, bz);
            if (bLen > PERIM_MAX_BASE) {
              const sc = PERIM_MAX_BASE / bLen;
              bx *= sc; bz *= sc;
            }
            let lx = grp.postState[s4 + 2] + pushX * tiltStep;
            let lz = grp.postState[s4 + 3] + pushZ * tiltStep;
            const lLen = Math.hypot(lx, lz);
            if (lLen > PERIM_MAX_TILT) {
              const sc = PERIM_MAX_TILT / lLen;
              lx *= sc; lz *= sc;
            }
            grp.postState[s4] = bx;
            grp.postState[s4 + 1] = bz;
            grp.postState[s4 + 2] = lx;
            grp.postState[s4 + 3] = lz;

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
            _dScl.set(1, meta.height, 1);
            _dM4.compose(_dPos, _dQuat, _dScl);
            grp.mesh.setMatrixAt(instIdx, _dM4);
          } else {
            const lim2 = grp.isRail ? 36.0 : pRad2;
            if (d2 >= lim2) continue;
            const d = Math.sqrt(d2);
            const falloff = Math.max(0, 1 - d / (grp.isRail ? 6.0 : pRad));
            const w = falloff * falloff * (3 - 2 * falloff);
            if (w < 0.01) continue;

            grp.mesh.getMatrixAt(instIdx, _dM4);
            if (grp.isRail) {
              const shift = Math.min(0.32, (0.10 + sev * 0.16) * w);
              let tx = _dM4.elements[12] + pushX * shift - ox;
              let tz = _dM4.elements[14] + pushZ * shift - oz;
              const tLen = Math.hypot(tx, tz);
              if (tLen > 0.34) { tx *= 0.34 / tLen; tz *= 0.34 / tLen; }
              _dM4.elements[12] = ox + tx;
              _dM4.elements[14] = oz + tz;
              grp.mesh.setMatrixAt(instIdx, _dM4);
            } else {
              _dM4.decompose(_dPos, _dQuat, _dScl);
              _dAxis.set(pushZ, 0, -pushX);
              if (_dAxis.lengthSq() < 1e-6) _dAxis.set(1, 0, 0);
              else _dAxis.normalize();
              const tiltRad = Math.min(0.28, (0.09 + sev * 0.14) * w);
              _dTiltQ.setFromAxisAngle(_dAxis, tiltRad);
              _dQuat.premultiply(_dTiltQ).normalize();
              const shift = Math.min(0.28, (0.08 + sev * 0.14) * w);
              let tx = _dPos.x + pushX * shift - ox;
              let tz = _dPos.z + pushZ * shift - oz;
              const tLen = Math.hypot(tx, tz);
              if (tLen > 0.32) { tx *= 0.32 / tLen; tz *= 0.32 / tLen; }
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

  const hitTireStack = (propIdx, worldPos, impactDir, severity = 1.0) => {
    const ejected = [];
    if (!worldPos) return ejected;
    const wx = Array.isArray(worldPos) ? worldPos[0] : worldPos.x;
    const wy = Array.isArray(worldPos) ? worldPos[1] : worldPos.y;
    const wz = Array.isArray(worldPos) ? worldPos[2] : worldPos.z;
    if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) return ejected;

    let dxDir = impactDir ? (Array.isArray(impactDir) ? impactDir[0] : impactDir.x) : 1;
    let dzDir = impactDir ? (Array.isArray(impactDir) ? impactDir[2] : impactDir.z) : 0;
    const dLen = Math.hypot(dxDir, dzDir);
    if (dLen > 1e-4) { dxDir /= dLen; dzDir /= dLen; }
    else { dxDir = 1; dzDir = 0; }
    const sev = THREE.MathUtils.clamp(Number(severity) || 0.7, 0.15, 2.0);

    _tireCands.length = 0;
    _touchedTireMeshes.length = 0;
    const tok = ++_tireVisitToken;
    const addCand = (rec) => {
      if (rec.visitToken === tok) return;
      rec.visitToken = tok;
      _tireCands.push(rec);
    };
    if (propIdx >= 0) {
      const propList = tiresByProp.get(propIdx);
      if (propList) {
        for (let i = 0; i < propList.length; i++) addCand(propList[i]);
      }
    }
    const rad = 2.8;
    const rad2 = rad * rad;
    const gx0 = Math.floor((wx - rad) / DESTR_TIRE_CELL);
    const gx1 = Math.floor((wx + rad) / DESTR_TIRE_CELL);
    const gz0 = Math.floor((wz - rad) / DESTR_TIRE_CELL);
    const gz1 = Math.floor((wz + rad) / DESTR_TIRE_CELL);
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const bucket = tireGrid.get(cellKey(gx, gz));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const rec = bucket[bi];
          const ddx = rec.x - wx, ddz = rec.z - wz;
          if (ddx * ddx + ddz * ddz <= rad2) addCand(rec);
        }
      }
    }

    // Score & pick 2..5 upper-row intact tires to eject as 6-DOF bouncing loose tires
    const ejectTarget = Math.min(5, Math.max(2, Math.round(1.5 + sev * 2.2)));
    for (let e = 0; e < ejectTarget; e++) {
      let bestIdx = -1;
      let bestScore = -Infinity;
      for (let i = 0; i < _tireCands.length; i++) {
        const rec = _tireCands[i];
        if (rec.state === 2) continue;
        const dist = Math.hypot(rec.x - wx, rec.z - wz);
        if (dist > 3.2 && rec.propIdx !== propIdx) continue;
        const topBias = rec.maxLev > 1 ? (rec.lev / (rec.maxLev - 1)) * 3.5 : 1.0;
        const score = topBias - dist * 0.75;
        if (score > bestScore) { bestScore = score; bestIdx = i; }
      }
      if (bestIdx < 0) break;
      const rec = _tireCands[bestIdx];
      rec.state = 2;
      rec.mesh.setMatrixAt(rec.localIdx, _dZero);
      if (!rec.inDirty) { rec.inDirty = true; _dirtyTires.push(rec); }
      if (!_touchedTireMeshes.includes(rec.mesh)) _touchedTireMeshes.push(rec.mesh);
      ejected.push({
        pos: [rec.x, rec.y, rec.z],
        color: rec.colorHex,
        radius: rec.radius,
        height: rec.height,
      });
    }

    // Permanently compress remaining struck lower/mid tires inward along impactDir
    _dAxis.set(dzDir, 0, -dxDir);
    if (_dAxis.lengthSq() < 1e-6) _dAxis.set(1, 0, 0);
    else _dAxis.normalize();
    for (let i = 0; i < _tireCands.length; i++) {
      const rec = _tireCands[i];
      if (rec.state === 2) continue;
      const dist = Math.hypot(rec.x - wx, rec.z - wz);
      if (dist > 2.6 && rec.propIdx !== propIdx) continue;
      const falloff = Math.max(0.2, 1 - dist / 2.8);
      const shift = Math.min(0.45, (0.15 + sev * 0.24) * falloff);
      rec.mesh.getMatrixAt(rec.localIdx, _dM4);
      _dM4.decompose(_dPos, _dQuat, _dScl);
      let tx = _dPos.x + dxDir * shift - rec.origMat[12];
      let tz = _dPos.z + dzDir * shift - rec.origMat[14];
      const tLen = Math.hypot(tx, tz);
      if (tLen > 0.45) { tx *= 0.45 / tLen; tz *= 0.45 / tLen; }
      _dPos.set(rec.origMat[12] + tx, rec.origMat[13] - 0.03 * falloff, rec.origMat[14] + tz);
      _dTiltQ.setFromAxisAngle(_dAxis, 0.12 * falloff);
      _dQuat.premultiply(_dTiltQ).normalize();
      _dM4.compose(_dPos, _dQuat, _dScl);
      rec.mesh.setMatrixAt(rec.localIdx, _dM4);
      rec.state = 1;
      if (!rec.inDirty) { rec.inDirty = true; _dirtyTires.push(rec); }
      if (!_touchedTireMeshes.includes(rec.mesh)) _touchedTireMeshes.push(rec.mesh);
    }

    for (let i = 0; i < _touchedTireMeshes.length; i++) {
      _touchedTireMeshes[i].instanceMatrix.needsUpdate = true;
    }

    // Also crease the FIA conveyor-belt fascia strip inward over the compressed tires
    if (fasciaIndex) {
      deformMeshInward(fasciaIndex, wx, wy, wz, dxDir, -0.05, dzDir, 2.7, Math.min(0.40, 0.16 + sev * 0.18), 0.44);
    }
    return ejected;
  };

  const breakObject = (colliderId, worldPos, impactVel) => {
    const handle = destructibleById.get(colliderId);
    if (!handle || handle.broken) return null;
    handle.broken = true;
    _dirtyBroken.push(handle);

    if (handle.type === "foam_board") {
      handle.supportsMesh.setMatrixAt(handle.index, _dZero);
      handle.supportsMesh.instanceMatrix.needsUpdate = true;
      const posAttr = handle.signsMesh.geometry.attributes.position;
      const arr = posAttr.array;
      const base = handle.index * 18;
      for (let k = 0; k < 18; k += 3) {
        arr[base + k] = 0;
        arr[base + k + 1] = -9999;
        arr[base + k + 2] = 0;
      }
      posAttr.needsUpdate = true;
      return {
        type: "foam_board",
        pos: handle.pos,
        yaw: handle.yaw,
        color: handle.color,
        accentColor: handle.accentColor,
        size: [handle.width, handle.height, 0.12],
        meters: handle.meters,
        sector: handle.sector,
        label: handle.label,
      };
    }

    if (handle.type === "flex_bollard") {
      handle.mesh.setMatrixAt(handle.index, _dZero);
      handle.mesh.instanceMatrix.needsUpdate = true;
      return {
        type: "flex_bollard",
        pos: handle.pos,
        yaw: handle.yaw,
        color: 0xff6210,
        size: [0.12, 0.52, 0.12],
      };
    }

    if (handle.type === "marshal_post") {
      handle.postsMesh.setMatrixAt(handle.index, _dZero);
      handle.screensMesh.setMatrixAt(handle.index, _dZero);
      handle.postsMesh.instanceMatrix.needsUpdate = true;
      handle.screensMesh.instanceMatrix.needsUpdate = true;
      return {
        type: "marshal_post",
        pos: handle.pos,
        yaw: handle.yaw,
        color: 0x1e242e,
        size: [0.90, 2.75, 0.22],
      };
    }

    if (handle.type === "flag_pole") {
      handle.poleMesh.setMatrixAt(handle.index, _dZero);
      handle.flagMesh.setMatrixAt(handle.index, _dZero);
      handle.poleMesh.instanceMatrix.needsUpdate = true;
      handle.flagMesh.instanceMatrix.needsUpdate = true;
      return {
        type: "flag_pole",
        pos: handle.pos,
        yaw: handle.yaw,
        color: handle.color,
        size: [0.12, handle.poleH, 0.12],
      };
    }

    if (handle.type === "windsock") {
      handle.group.visible = false;
      return {
        type: "windsock",
        pos: handle.pos,
        yaw: handle.yaw,
        color: 0xee4c18,
        size: [0.35, 5.8, 0.35],
      };
    }

    if (handle.type === "floodlight") {
      // Topple the heavy steel stadium mast away from impact velocity around its ground base
      let vx = impactVel ? (Array.isArray(impactVel) ? impactVel[0] : impactVel.x) : 1;
      let vz = impactVel ? (Array.isArray(impactVel) ? impactVel[2] : impactVel.z) : 0;
      const vLen = Math.hypot(vx, vz);
      if (vLen > 1e-3) { vx /= vLen; vz /= vLen; }
      else { vx = 1; vz = 0; }
      _dAxis.set(vz, 0, -vx).normalize();
      _dTiltQ.setFromAxisAngle(_dAxis, 1.36); // ~78° dramatic topple toward ground
      _dQuat.copy(handle.baseQuat).premultiply(_dTiltQ).normalize();
      _dPos.copy(handle.basePos);
      _dPos.y += 0.35;
      _dScl.set(1, 1, 1);
      _dM4.compose(_dPos, _dQuat, _dScl);
      handle.mastsMesh.setMatrixAt(handle.index, _dM4);
      handle.facesMesh.setMatrixAt(handle.index, _dM4);
      handle.mastsMesh.instanceMatrix.needsUpdate = true;
      handle.facesMesh.instanceMatrix.needsUpdate = true;
      if (handle.volConesMesh) {
        _dScl.set(0, 0, 0);
        _dM4.compose(_dPos, _dQuat, _dScl);
        handle.volConesMesh.setMatrixAt(handle.index, _dM4);
        handle.volConesMesh.instanceMatrix.needsUpdate = true;
      }
      return {
        type: "floodlight",
        pos: handle.pos,
        yaw: handle.yaw,
        color: 0x3a4452,
        size: [0.90, 16.0, 0.90],
      };
    }

    return null;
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

    if (_dirtyTires.length) {
      _touchedTireMeshes.length = 0;
      for (let i = 0; i < _dirtyTires.length; i++) {
        const rec = _dirtyTires[i];
        const dst = rec.mesh.instanceMatrix.array;
        const off = rec.localIdx * 16;
        for (let k = 0; k < 16; k++) dst[off + k] = rec.origMat[k];
        rec.state = 0;
        rec.inDirty = false;
        if (!_touchedTireMeshes.includes(rec.mesh)) _touchedTireMeshes.push(rec.mesh);
      }
      for (let i = 0; i < _touchedTireMeshes.length; i++) {
        _touchedTireMeshes[i].instanceMatrix.needsUpdate = true;
      }
      _dirtyTires.length = 0;
    }

    if (_dirtyBroken.length) {
      let signsDirtyMesh = null;
      for (let i = 0; i < _dirtyBroken.length; i++) {
        const h = _dirtyBroken[i];
        h.broken = false;
        if (h.type === "foam_board") {
          const dst = h.supportsMesh.instanceMatrix.array;
          const off = h.index * 16;
          for (let k = 0; k < 16; k++) dst[off + k] = h.origSupportMat[k];
          h.supportsMesh.instanceMatrix.needsUpdate = true;
          const arr = h.signsMesh.geometry.attributes.position.array;
          const base = h.index * 18;
          for (let k = 0; k < 18; k++) arr[base + k] = h.origVerts[k];
          signsDirtyMesh = h.signsMesh;
        } else if (h.type === "flex_bollard") {
          const dst = h.mesh.instanceMatrix.array;
          const off = h.index * 16;
          for (let k = 0; k < 16; k++) dst[off + k] = h.origMat[k];
          h.mesh.instanceMatrix.needsUpdate = true;
        } else if (h.type === "marshal_post") {
          const off = h.index * 16;
          const pDst = h.postsMesh.instanceMatrix.array;
          const sDst = h.screensMesh.instanceMatrix.array;
          for (let k = 0; k < 16; k++) { pDst[off + k] = h.origMat[k]; sDst[off + k] = h.origMat[k]; }
          h.postsMesh.instanceMatrix.needsUpdate = true;
          h.screensMesh.instanceMatrix.needsUpdate = true;
        } else if (h.type === "flag_pole") {
          const off = h.index * 16;
          const pDst = h.poleMesh.instanceMatrix.array;
          const fDst = h.flagMesh.instanceMatrix.array;
          for (let k = 0; k < 16; k++) { pDst[off + k] = h.origPoleMat[k]; fDst[off + k] = h.origFlagMat[k]; }
          h.poleMesh.instanceMatrix.needsUpdate = true;
          h.flagMesh.instanceMatrix.needsUpdate = true;
        } else if (h.type === "windsock") {
          h.group.visible = true;
        } else if (h.type === "floodlight") {
          const off = h.index * 16;
          const mDst = h.mastsMesh.instanceMatrix.array;
          const fDst = h.facesMesh.instanceMatrix.array;
          const vDst = h.volConesMesh ? h.volConesMesh.instanceMatrix.array : null;
          for (let k = 0; k < 16; k++) {
            mDst[off + k] = h.origMat[k];
            fDst[off + k] = h.origMat[k];
            if (vDst) vDst[off + k] = h.origMat[k];
          }
          h.mastsMesh.instanceMatrix.needsUpdate = true;
          h.facesMesh.instanceMatrix.needsUpdate = true;
          if (h.volConesMesh) h.volConesMesh.instanceMatrix.needsUpdate = true;
        }
      }
      if (signsDirtyMesh) signsDirtyMesh.geometry.attributes.position.needsUpdate = true;
      _dirtyBroken.length = 0;
    }
  };

  const raceDayWorld = buildRaceDayWorld(layout, windUniform, carPosUniform, crowdCheerUniform, track, venue);
  if (raceDayWorld?.group) group.add(raceDayWorld.group);
  if (raceDayWorld?.jumbotronBeaconMat) {
    registerGlow(glowMaterials, raceDayWorld.jumbotronBeaconMat, 1.85, 0.20);
    timingPulseMats.push(raceDayWorld.jumbotronBeaconMat);
  }

  group.userData.worldColliders = worldColliders;
  group.userData.grandstands = grandstands;
  group.userData.pitLane = layout.pitLane || null;
  group.userData.raceDaySites = layout.raceDaySites || null;
  group.userData.venue = venue;
  group.userData.setPitBoxState = (active, servicing = false, released = false, serviceProgress = undefined) => {
    raceDayWorld?.setPitBoxState?.(active, servicing, released, serviceProgress);
  };
  group.userData.updateInfoBoards = (state, force = false) => {
    const jUpdated = raceDayWorld?.updateJumbotrons?.(state, force) || false;
    // Stagger Timing Tower upload onto a different frame unless forced (zero frame spike!)
    const tUpdated = (!jUpdated || force) ? (timingTowerController?.update?.(state, force) || false) : false;
    return jUpdated || tUpdated;
  };
  group.userData.setCrowdCheer = (level) => {
    crowdCheerUniform.value = Math.max(0, Math.min(1.5, Number.isFinite(level) ? level : 0));
  };
  // Living-crowd GPU reactions (zero alloc, zero material.needsUpdate). wavePhase is 0..1 along the main
  // stand (CPU-integrated by CrowdLife); panicPos accepts a Vector3 or [x, y, z].
  group.userData.crowdReaction = crowdReaction;
  group.userData.setCrowdReaction = (r) => {
    if (!r) return;
    crowdReaction.uCrowdShock.value = clampFiniteOr(r.shock, 0, 1.2, crowdReaction.uCrowdShock.value);
    const pp = r.panicPos;
    if (pp) {
      const px = Array.isArray(pp) ? pp[0] : pp.x;
      const py = Array.isArray(pp) ? pp[1] : pp.y;
      const pz = Array.isArray(pp) ? pp[2] : pp.z;
      if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
        crowdReaction.uCrowdPanic.value.x = px;
        crowdReaction.uCrowdPanic.value.y = py;
        crowdReaction.uCrowdPanic.value.z = pz;
      }
    }
    crowdReaction.uCrowdPanic.value.w = clampFiniteOr(r.panicRadius, 0.01, 120, crowdReaction.uCrowdPanic.value.w);
    crowdReaction.uCrowdPanicAmt.value = clampFiniteOr(r.panicIntensity, 0, 1.5, crowdReaction.uCrowdPanicAmt.value);
    if (crowdWaveHalfL > 0) {
      const ph = clampFiniteOr(r.wavePhase, 0, 1, null);
      if (ph !== null) crowdReaction.uCrowdWave.value.x = -crowdWaveHalfL - 3 + ph * (crowdWaveHalfL * 2 + 6);
      crowdReaction.uCrowdWave.value.y = clampFiniteOr(r.waveActive, 0, 1, crowdReaction.uCrowdWave.value.y);
    } else {
      crowdReaction.uCrowdWave.value.y = 0;
    }
  };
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
  group.userData.photoSites = photoSites;
  group.userData.tvHelicopter = heliGroup;
  group.userData.sampleGroundHeight = sampleGroundHeight;
  group.userData.snapScuffToBarrier = snapScuffToBarrier;
  group.userData.destructibleWorld = {
    deformArmco,
    snapScuffToBarrier,
    hitTireStack,
    breakObject,
    resetDestructibles,
  };

  group.traverse((o) => {
    if (o.isMesh && !o.userData.dynamicTransform) { o.updateMatrix(); o.matrixAutoUpdate = false; }
    if (o.isInstancedMesh) {
      o.instanceMatrix.needsUpdate = true;
      o.computeBoundingSphere();
      if (o.userData.boundingSpherePad && o.boundingSphere) {
        o.boundingSphere.radius = Math.max(0.5, o.boundingSphere.radius + o.userData.boundingSpherePad);
      }
    }
  });

  return group;
}
