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
import { applyWorldAtmosphere } from "./lighting.js";
import { broadcastPlan } from "./presentation.js";
import {
  cullIndexedLoop,
  fnv1a64,
  circuitGuide,
  smoothedCurvature,
  KERB_KAPPA,
  grassTexture,
  grassNormalMap,
  inferCircuitBiome,
  getBiomeGrassPalette,
  applyMeadowTurfShader,
} from "./track.js";

const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);

/** Merge an array of BufferGeometries (positions + normals, and UVs/colors if present on all). */
function mergeSimpleGeos(geos) {
  const expanded = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  let totalVerts = 0;
  let hasUv = true;
  let hasColor = true;
  for (const g of expanded) {
    totalVerts += g.attributes.position.count;
    if (!g.attributes.uv) hasUv = false;
    if (!g.attributes.color) hasColor = false;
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
    if (col) col.set(g.attributes.color.array, off * 3);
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
function applyArchConcreteShader(mat, cacheKey) {
  mat.customProgramCacheKey = () => cacheKey;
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
      aerialPerspective: false,
      cloudStrength: 0.62,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
  };
  return mat;
}

/** Register an emissive material with glowMaterials and record its base daytime intensity. */
function registerGlow(glowMaterials, mat, baseEmissive) {
  mat.userData.baseEmissive = baseEmissive;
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
      mat.customProgramCacheKey = () => "ApexBuildingDetail2026_v1";
      mat.onBeforeCompile = (shader) => {
        applyWorldAtmosphere?.(shader, {
          cloudShadows: true,
          dualCascade: true,
          aerialPerspective: false,
          cloudStrength: 0.60,
          farFadeStart: 145.0,
          farFadeEnd: 215.0,
        });
      };
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name;
      parent.add(mesh);
    }
  };
}

function printedFascia(group, x,y,z,w,h,map, strength=.15) {
  const geo = new THREE.PlaneGeometry(w,h);
  const mat = new THREE.MeshStandardMaterial({
    map, metalness:.08, roughness:.57, emissiveMap:map, emissive:0xffffff,
    emissiveIntensity:strength,
  });
  const sign = new THREE.Mesh(geo,mat);
  sign.rotation.y = Math.PI;
  sign.position.set(x,y,z);
  group.add(sign);
  return sign;
}

// Columns, balconies and roof supports have many repeated materials. Bake
// transforms per building, retaining one frustum test per material per stand.
function batchArchitecture(parent) {
  const byMaterial = new Map();
  for (const mesh of parent.children) {
    if (!mesh.isMesh || mesh.isInstancedMesh || Array.isArray(mesh.material) || mesh.material.transparent) continue;
    if (!byMaterial.has(mesh.material)) byMaterial.set(mesh.material, []);
    byMaterial.get(mesh.material).push(mesh);
  }
  for (const [material, meshes] of byMaterial) {
    if (meshes.length < 2) continue;
    const parts = meshes.map(mesh => {
      mesh.updateMatrix();
      parent.remove(mesh);
      return mesh.geometry.clone().applyMatrix4(mesh.matrix);
    });
    parent.add(new THREE.Mesh(mergeSimpleGeos(parts), material));
    for (const part of parts) part.dispose();
  }
}


// Recessed team bays have a real floor, service partitions and equipment.
// Only the rear cabinetry and the lintel numbers share printed atlases.
function paddock(pg, bays, width, height, venue, lampMaterial) {
  const w = width / bays;
  const detail = buildingDetails(pg);
  const {block, beam, add} = detail;
  const silver=0xa1a6ab, white=0xe0e3df, rubber=0x181a1e, graphite=0x323943, red=0xd42822;
  const teams=[0xc03124,0xd4d7d6,0x294161,0x962921,0xe16f25,0x282d34,0xb72222,0x26594d];
  const closed = i => bays >= 6 ? (i === 3 || i === bays - 1) : (i === bays - 1);
  const headers = printPanel(512*bays,72,(g,W,H)=>{
    g.fillStyle="#20262e";
    g.fillRect(0,0,W,H);
    for (let i=0; i<bays; ++i) {
      g.save();
      g.translate(i*512,0);
      g.fillStyle="#0e1115";
      g.fillRect(0,0,512,5);
      g.fillRect(501,0,11,72);
      g.fillStyle="#e13528";
      g.beginPath();
      g.moveTo(0,4);g.lineTo(134,4);g.lineTo(108,H);g.lineTo(0,H);g.fill();
      g.fillStyle="#fff";
      g.font="italic 900 57px Arial, sans-serif";
      g.fillText(String(i+1).padStart(2,"0"),14,58,83);
      g.fillStyle="#d6dbde";
      g.font="bold 18px Arial, sans-serif";
      g.fillText(i===0?"A P E X   /   2 7":venue,148,42,302);
      g.fillStyle="#58616a";
      for(let j=0;j<5;j++) g.fillRect(448+j*7,19,3,32);
      g.restore();
    }
  });
  printedFascia(pg,0,height-.37,-.238,width,.76,headers,.28);
  const interior = printPanel(448*bays,208,(g,W,H)=>{
    for (let i=0;i<bays;i++) {
      g.save();
      g.translate(448*i,0);
      const accent="#"+teams[i%teams.length].toString(16).padStart(6,"0");
      const gradient=g.createLinearGradient(0,0,0,H);
      gradient.addColorStop(0,"#505c6a");
      gradient.addColorStop(.21,"#dfe9f0");
      gradient.addColorStop(.6,"#bcc8d2");
      gradient.addColorStop(1,"#303a44");
      g.fillStyle=gradient;g.fillRect(0,0,448,H);
      g.fillStyle=accent;g.fillRect(0,96,448,14);
      g.fillStyle="#242a31";
      for(let x=5;x<440;x+=53) g.fillRect(x,0,1,H);
      for(const x of [18,303]){
        g.fillRect(x,63,126,57);
        g.fillRect(x-6,139,138,69);
        for(let n=0;n<11;n++){
          g.fillStyle=["#bfeed5","#8bb4dc","#f0d894"][(n+i)%3];
          g.fillRect(x+7,71+n*4,12,1);
          g.fillRect(x+49,71+n*4,14+n*4,1);
        }
        g.fillStyle=accent;g.fillRect(x-6,139,138,7);
        for(let n=0;n<5;n++){g.fillStyle="#87949d";g.fillRect(x,149+n*11,124,2)}
        g.fillStyle="#242a31";
      }
      g.fillStyle="#323f4b";g.fillRect(188,74,72,134);
      g.fillStyle="#121a22";g.fillRect(196,83,56,54);
      g.fillStyle="#e8eef0";g.fillRect(245,149,13,3);
      g.fillStyle="#defbff";g.fillRect(176,48,97,6);
      g.restore();
    }
  });
  printedFascia(pg,0,1.78,5.29,width,3.6,interior,.84);
  const shutterMap = printPanel(512,256,(g,w,h)=>{
    for (let k=0;k<32;k++) {
      g.fillStyle=k===25?"#b42f27":"#636971";
      g.fillRect(0,k*8,w,8);
      g.fillStyle="#333b43";g.fillRect(0,k*8,w,1);
      g.fillStyle="#8a9097";g.fillRect(0,k*8+1,w,1);
    }
    for(let k=0;k<6;k++){
      g.fillStyle="#232931";g.fillRect(32+k*76,85,66,28);
      g.fillStyle="#6d7a8b";g.fillRect(34+k*76,88,62,4);
    }
  });
  const doorMat=new THREE.MeshStandardMaterial({map:shutterMap,roughness:.54,metalness:.44});
  const whiteBar=new THREE.BoxGeometry(1,.065,.175);
  const bayBounceMat = new THREE.MeshStandardMaterial({
    color: 0x463d32,
    emissive: 0xffe8be,
    emissiveIntensity: 0.78,
    roughness: 0.42,
    metalness: 0.08,
  });
  const bayBounceGeo = new THREE.PlaneGeometry(1, 4.4);
  bayBounceGeo.rotateX(-Math.PI / 2);
  const floor=printPanel(1024,256,(g,W,H)=>{
    const pavement=g.createLinearGradient(0,0,0,H);
    pavement.addColorStop(0,"#646669");pavement.addColorStop(.5,"#98999b");pavement.addColorStop(1,"#39414b");
    g.fillStyle=pavement;g.fillRect(0,0,W,H);
    for(let i=0;i<36;i++){
      g.fillStyle="rgba(5,13,19,.035)";
      g.fillRect(0,40+i*5,W,1+i%6);
    }
    for(let x=0;x<W;x+=128){
      g.fillStyle="#31363a";g.fillRect(x,0,1,H);
      g.fillStyle="#f5f5ea";g.fillRect(x+5,142,118,3);g.fillRect(x+6,142,2,100);
    }
    g.fillStyle="#cec693";g.fillRect(0,23,W,4);
    g.fillStyle="#f5f5ea";g.fillRect(0,99,W,2);
    g.fillStyle="#aa3029";g.fillRect(0,101,W,11);
  });
  const deck=new THREE.Mesh(new THREE.PlaneGeometry(width,7.7),
    new THREE.MeshStandardMaterial({map:floor, roughness:.78}));
  deck.rotation.x=-Math.PI/2;
  deck.position.set(0,.036,-2.2);
  pg.add(deck);

  function crew(x,z,uniform,yaw) {
    const sin=Math.sin(yaw),cos=Math.cos(yaw);
    const loc=(h,v,d)=>[x+h*cos+d*sin,v,z-h*sin+d*cos];
    const skin=0xac7860;
    for (const s of [-1,1]) {
      beam(...loc(s*.105,.87,0),...loc(s*.15,.13,s*.085),.087,graphite,7);
      block(...loc(s*.15,.085,s*.085-.046),.15,.12,.28,rubber,0,yaw);
      beam(...loc(s*.205,1.37,0),...loc(s*.247,1.05,.032),.078,uniform);
      beam(...loc(s*.247,1.05,.032),...loc(s*.174,1.00,-.24),.062,graphite);
      add(new THREE.IcosahedronGeometry(.079),skin,...loc(s*.174,1.0,-.26));
    }
    add(new THREE.CylinderGeometry(.25,.195,.59,8).scale(1,1,.68).rotateY(yaw),uniform,x,1.142,z);
    block(...loc(0,1.268,-.146),.355,.053,.027,white,0,yaw);
    add(new THREE.SphereGeometry(.145,8,6).scale(.91,1.21,1),skin,x,1.61,z);
    add(new THREE.CylinderGeometry(.126,.155,.10,8),graphite,x,1.749,z);
    block(...loc(0,1.7,-.093),.214,.03,.235,graphite,0,yaw);
  }

  for(let i=0;i<bays;i++){
    const x=width*.5-(i+.5)*w;
    const accent=teams[i%teams.length];
    const r=x+w*.5;
    block(r,1.95,2.75,.17,3.90,5.5,graphite);
    block(r-.112,1.91,2.8,.062,3.74,5.48,0xa2acb6);
    block(r,1.39,-.058,.29,2.78,.19,silver);
    block(r,.55,-.16,.33,.78,.055,red);
    block(x,height-.37,-.076,w,.79,.3,graphite);
    block(x,3.36,.04,w-.22,.092,.44,silver);
    block(x,3.27,2.79,.087,.117,5.14,graphite);
    if(closed(i)){
      const shutter=new THREE.Mesh(new THREE.PlaneGeometry(w-.39,3.41),doorMat);
      shutter.position.set(x,1.73,.176);shutter.rotation.y=Math.PI;
      pg.add(shutter);
      continue;
    }
    for(const z of [.36,2.42,4.6]){
      const fixture=new THREE.Mesh(whiteBar,lampMaterial);
      fixture.position.set(x,3.17,z);fixture.scale.x=w*.69;
      pg.add(fixture);
      block(x,3.29,z,w*.71,.14,.22,graphite);
    }
    // Warm garage overhead-LED floor bounce pad inside each open service stall
    const bouncePad = new THREE.Mesh(bayBounceGeo, bayBounceMat);
    bouncePad.position.set(x, 0.044, 2.35);
    bouncePad.scale.x = w - 0.55;
    pg.add(bouncePad);
    // Tool chests with recessed handles, hose rails and stacks of slicks.
    const tx=x+(i%2?1:-1)*w*.285;
    const sx=2*x-tx;
    block(tx,.725,1.2,1.42,1.08,.78,graphite);
    block(tx,1.31,1.2,1.48,.11,.83,silver);
    for(let j=0;j<6;j++){
      block(tx,.29+j*.164,.79,1.34,.15,.048,j<4?graphite:accent);
      block(tx,.344+j*.164,.75,1.17,.022,.036,silver);
    }
    for(const side of [-1,1]){
      add(new THREE.CylinderGeometry(.103,.103,.11,10).rotateX(Math.PI/2),rubber,tx+side*.57,.14,.90);
      beam(tx+side*.56,1.1,1.47,tx+side*.56,2.0,1.47,.029,graphite);
    }
    block(tx,1.79,1.40,1.08,.57,.10,rubber);
    block(tx,1.83,1.338,1,.40,.03,0x243e54);
    for(let j=0;j<4;j++) {
      const tyre=new THREE.CylinderGeometry(.335,.335,.283,14);
      add(tyre,rubber,sx,.221+j*.307,.95);
      add(new THREE.CylinderGeometry(.338,.338,.031,14,1,true),0x45454a,sx,.19+j*.307,.95);
    }
    block(sx,.077,.95,.765,.077,.765,graphite);
    block(x,2.97,2.5,.18,.18,4.7,accent);

    // 2-tier tubular steel spare slick tire rack along rear pit stall wall with FIA compound stripes
    const rackX = sx;
    const rackZ = 3.25;
    for (const endZ of [-0.95, 0.95]) {
      beam(rackX - 0.34, 0.04, rackZ + endZ, rackX - 0.34, 1.82, rackZ + endZ, 0.032, silver);
      beam(rackX + 0.34, 0.04, rackZ + endZ, rackX + 0.34, 1.82, rackZ + endZ, 0.032, silver);
    }
    for (const tierY of [0.36, 1.18]) {
      beam(rackX - 0.24, tierY, rackZ - 0.96, rackX - 0.24, tierY, rackZ + 0.96, 0.026, graphite);
      beam(rackX + 0.24, tierY, rackZ - 0.96, rackX + 0.24, tierY, rackZ + 0.96, 0.026, graphite);
      const compColor = tierY < 0.8 ? (i % 2 === 0 ? 0xe42622 : 0xf2c822) : 0xe8ecf0;
      for (let t = 0; t < 4; t++) {
        const tz = rackZ - 0.63 + t * 0.42;
        add(new THREE.CylinderGeometry(0.32, 0.32, 0.28, 12).rotateX(Math.PI / 2), rubber, rackX, tierY + 0.26, tz);
        add(new THREE.CylinderGeometry(0.324, 0.324, 0.04, 12, 1, true).rotateX(Math.PI / 2), compColor, rackX, tierY + 0.26, tz);
      }
    }

    // Overhead F1 pit-box swing-arm air-jack boom + coiled pneumatic wheel-gun drops
    const boomX = x + (i % 2 ? -0.35 : 0.35);
    block(boomX, 3.32, -0.05, 0.22, 0.42, 0.24, graphite);
    beam(boomX, 3.42, -0.05, boomX, 3.28, -3.55, 0.055, silver);
    beam(boomX, 3.74, -0.05, boomX, 3.30, -2.55, 0.032, accent);
    block(boomX, 3.24, -1.95, 0.16, 0.12, 3.35, graphite);
    block(boomX, 3.16, -3.48, 0.56, 0.11, 0.14, accent);
    for (const dropZ of [-1.75, -3.18]) {
      beam(boomX, 3.20, dropZ, boomX, 1.72, dropZ, 0.020, 0xd8a21e);
      block(boomX, 1.66, dropZ, 0.12, 0.18, 0.22, red);
    }

    if(i%2===0 || i===bays-1)crew(x+.3,-.46,accent,i%2===0?.68:-.85);
    if(i%3===0)crew(x+1.2,-.43,graphite,-.78);
  }

  // A continuous service road with an actual concrete retaining wall.
  block(0,.535,-6.08,width+1.6,1.10,.41,0x9b9a94);
  block(0,1.12,-6.08,width+1.62,.10,.48,0xc5c5be);
  block(0,5.03,-1.08,width+.88,.19,3.7,graphite);
  block(0,5.18,-2.96,width+.92,.14,.11,red);
  for(let j=0;j<=bays*3;j++){
    const x=width/2-j*width/(bays*3);
    block(x,6.63,.952,.095,3.54,.145,silver);
    for(const z of [-1.35,1.22,4.77,8.03,11.5]) block(x,8.833,z,.054,.058,3.58,0x464b52);
    if(Math.abs(x)<4.8)continue;
    block(x,5.67,-2.82,.059,1.12,.067,silver);
  }
  for(const y of [5.43,5.77,6.18]) beam(-width/2,y,-2.82,width/2,y,-2.82,.042,silver);
  for(const sign of [-1,1]){
    const x=sign*(width/2-6.6);
    for(let j=0;j<3;++j){
      const xx=x+(j-1)*2.1;
      block(xx,9.24,8.4,1.79,.86,3.22,0x929699);
      for(let k=0;k<6;++k)block(xx,8.95+.104*k,6.76,1.63,.037,.07,graphite);
      add(new THREE.CylinderGeometry(.58,.58,.089,12),graphite,xx,9.69,8.40);
    }
  }
  block(0,7.99,-2.88,9.42,.67,.35,graphite);
  printedFascia(pg,0,8.00,-3.07,9.31,.61,printPanel(1024,68,(g,w,h)=>{
    g.fillStyle="#161d26";g.fillRect(0,0,w,h);
    wordmark(g,44,31,63,true);
    g.fillStyle="#e6e9ef";g.font="bold 41px sans-serif";g.fillText("R A C E   C O N T R O L",334,48);
  }),.31);
  // Engineer desks grouped into two bays. The desk faces the garage, under
  // a shallow inclined shade with an uninterrupted view to the circuit.
  for(const x of [width*.31,-width*.185]) {
    const z=-5.34;
    block(x,1.08,z,4.45,.135,1.19,graphite);
    block(x,2.47,z,4.79,.11,1.74,graphite,.085);
    block(x,2.54,z-.858,4.81,.165,.08,red);
    block(x,2.414,z-.86,4.77,.052,.07,silver);
    for(let i=0;i<4;i++){
      const xx=x-1.59+i*1.06;
      block(xx,1.53,z-.25,.953,.66,.102,graphite,-.17);
      block(xx,1.49,z-.34,.77,.44,.05,rubber,-.17);
      block(xx,1.29,z-.396,.34,.036,.04,silver);
      block(xx,1.4,z-.11,.044,.62,.052,silver);
    }
    for(const side of [-1,1]){
      beam(x+2.17*side,.27,z-.54,x+2.17*side,2.49,z-.54,.057,silver);
      beam(x+2.17*side,.27,z+.54,x+2.17*side,2.39,z+.54,.057,silver);
      block(x+2.153*side,1.845,z-.035,.078,1.22,1.22,graphite);
      block(x+2.156*side,2.16,z-.03,.085,.12,1.23,red);
    }
    crew(x-.68,z+.98,graphite,.24);
    crew(x+1.03,z+.99,red,-.28);
  }
  // On approach a driver sees the end elevation first. Metal rainscreen
  // joints, vents and loading doors break up the service side of the block.
  const endSign = printPanel(720,150,(g,w,h)=>{
    g.fillStyle="#141922";g.fillRect(0,0,w,h);
    wordmark(g,57,70,124,true);
    g.fillStyle="#eee";g.font="bold 39px Arial,sans-serif";
    g.fillText("PIT",498,63);g.fillText("LANE",498,107);
    g.fillStyle="#d62d26";g.fillRect(w-25,0,25,h);
  });
  for (const side of [-1,1]) {
    const x=side*width*.5;
    block(x,2.08,6.17,.24,4.16,12.37,graphite);
    block(x,6.50,4.64,.18,3.25,14.98,0x4e5661);
    block(x+.16*side,7.988,4.62,.15,.145,15.08,red);
    for(let j=0;j<11;++j){
      block(x+.097*side,6.34,-2.84+j*1.48,.074,2.99,.09,silver);
    }
    for(let j=0;j<13;j++)block(x+.147*side,5.2+j*.194,8.58,.13,.067,6.66,0x202833);
    const end=printedFascia(pg,x+.144*side,6.434,1.02,7.58,1.58,endSign,.36);
    end.rotation.y=side*Math.PI/2;
    for(const z of [2.13,7.1]){
      block(x+.126*side,1.63,z,.108,3.24,3.79,0x6d7377);
      block(x+.203*side,3.27,z,.354,.32,4.07,0x262d32);
      for(let i=0;i<14;i++)block(x+.182*side,.18+i*.211,z,.063,.021,3.72,0x333b44);
      for(let i=0;i<4;i++)block(x+.189*side,1.69,z+(.88*i-1.32),.074,.34,.748,rubber);
    }
    block(x+.16*side,1.25,10.65,.12,2.45,1.48,silver);
    block(x+.24*side,1.69,10.65,.10,.88,1.10,0x28323c);
    block(x+.32*side,2.72,10.65,.52,.12,1.6,white);
  }
  detail.build("Service apron, shop equipment and team personnel");
}

// Keep a handful of draws per terrace. The occasional empty seat, varied
// gaze, three different gestures, GPU cheering crowd bob & warm main-straight camera flashes.
function seatCrowd(stand, length, tiers, rise, depth, seed, windUniform = null, isMain = false) {
  const random = () => (seed = (Math.imul(seed,1664525)+1013904223) >>> 0) / 2**32;
  const shirts = [0xc03224,0x7694a8,0xb5bec4,0xe5e0d4,0x343539,0xd2a348,0x29435a,
    0x7c322f,0x354c46,0x485665,0xea6c42,0x963020,0x30343c,0xdee4ec];
  const skin = [0xc89d79,0x865742,0xe3bc96,0xae7657,0x724129,0x995832];
  const pick = a => a[Math.floor(random()*a.length)];
  const columns = Math.floor((length - 1.2)/.635);
  const people = [], seats = [];
  const detail = buildingDetails(stand);
  const steel = 0xa3abb1;
  // Intermediate treads and rails mark clear access to the back row.
  for(let col=5;col<columns-1;col+=18) {
    const x=(col+1-columns/2)*.635;
    for(let row=0;row<tiers;row++){
      const y=(row+1)*rise, z=row*depth;
      if(row>0) {
        detail.block(x,y-.23,z-.25,1.19,.076,.52,0x707778);
        detail.block(x,y-.21,z-.49,1.16,.039,.038,0xcbb88b);
      }
      detail.block(x,y+.015,z+.018,1.16,.035,.06,0xdbc995);
      for(const side of [-1,1])detail.beam(x+.55*side,y,z,x+.55*side,y+.93,z,.026,steel);
    }
    for(const side of [-1,1]){
      const sideX=x+.55*side;
      detail.beam(sideX,rise+.93,0,sideX,tiers*rise+.93,(tiers-1)*depth,.038,steel);
    }
  }
  for (let i = 0; i < tiers; i++) {
    for (let j = 0; j < columns; j++) {
      if (j%18===5 || j%18===6) continue;
      const x=(j+.5-columns/2)*.635, y=(i+1)*rise, z=(i+.56)*depth;
      seats.push({x,y,z,seat:i%4===0?0x943c35:0x394653});
      if (random()<.15) continue;
      const hat = random()<.39;
      const gesture = random();
      people.push({x:x+(random()-.5)*.08,y,z:z-.035+random()*.08,
        scale:.88+random()*.22, angle:(random()-.5)*.92, lean:random()*.18,
        pose:gesture<.11?1:gesture<.19?2:0,
        pants:pick([0x252934,0x2c343d,0x455969,0x8d7f6b]),shirt:pick(shirts),
        head:pick(skin), hat, cap:hat?pick(shirts):pick([0x332318,0x161622,0x473123,0x9a7042])});
    }
  }
  const mat = new THREE.MeshLambertMaterial({emissive:0x101015, emissiveIntensity:.51});
  const upperMat = new THREE.MeshLambertMaterial({emissive:0x101015, emissiveIntensity:.51});
  if (windUniform) {
    upperMat.customProgramCacheKey = () => "ApexCrowdCheer2026_v1";
    upperMat.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = windUniform;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nuniform float uWindTime;")
        .replace("#include <begin_vertex>", `
          #include <begin_vertex>
          #ifdef USE_INSTANCING
            float cSeed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
            float cRate = 2.6 + cSeed * 3.8;
            float cWave = sin(uWindTime * cRate + cSeed * 62.8318);
            float cBurst = smoothstep(0.32, 0.92, sin(uWindTime * 0.72 + cSeed * 19.3 + instanceMatrix[3].x * 0.14));
            float cLift = smoothstep(0.45, 0.98, position.y);
            transformed.y += max(0.0, cWave) * (0.016 + 0.056 * cBurst) * cLift;
            transformed.x += sin(uWindTime * (cRate * 0.5) + cSeed * 31.4) * 0.018 * cBurst * smoothstep(0.65, 1.35, position.y);
          #endif
        `);
    };
  }
  const tint = new THREE.Color();
  const pose = new THREE.Object3D();
  const near = new THREE.Group();
  function part(geometry, field, list=people, upper=false) {
    if(!list.length)return;
    const batch = new THREE.InstancedMesh(geometry, upper ? upperMat : mat, list.length);
    list.forEach((p,k) => {
      pose.position.set(p.x,p.y,p.z);
      pose.rotation.set(upper?-p.lean:0,p.angle??0,0,"YXZ");
      // Rotate at the waist, not the toes.
      if(upper)pose.position.z+=p.lean*.43;
      pose.scale.setScalar(p.scale??1);
      pose.updateMatrix();
      batch.setMatrixAt(k,pose.matrix);
      batch.setColorAt(k,tint.setHex(p[field]));
    });
    batch.instanceMatrix.needsUpdate = true;
    if (batch.instanceColor) batch.instanceColor.needsUpdate = true;
    batch.computeBoundingSphere();
    near.add(batch);
  }
  part(mergeSimpleGeos([
    new THREE.BoxGeometry(.48,.08,.39).translate(0,.39,-.04),
    new THREE.BoxGeometry(.47,.45,.07).rotateX(.12).translate(0,.59,.15),
  ]),"seat",seats);
  const limbs=(x,y,z,angle,h,r)=>new THREE.CylinderGeometry(r,r*.87,h,5,1,true)
    .rotateX(angle).translate(x,y,z);
  part(mergeSimpleGeos([-1,1].flatMap(s=>[
    limbs(s*.095,.50,-.19,Math.PI/2,.42,.105),
    limbs(s*.126,.269,-.376,-.03,.47,.078),
  ])),"pants");
  for(let variant=0;variant<3;variant++){
    const body=[new THREE.CylinderGeometry(.224,.168,.54,7).scale(1,1,.62).translate(0,.743,0)];
    for(const s of [-1,1]){
      const raised=variant===2 || (variant===1&&s===1);
      if(raised){
        body.push(limbs(s*.235,1.023,-.082,-.68,.32,.063),
          limbs(s*.235,1.29,-.17,.08,.316,.049));
      }else{
        body.push(limbs(s*.205,.782,-.069,.47,.32,.067),
          limbs(s*.189,.595,-.237,1.19,.286,.049));
      }
    }
    part(mergeSimpleGeos(body),"shirt",people.filter(p=>p.pose===variant),true);
  }
  part(new THREE.IcosahedronGeometry(.132,0).scale(.91,1.17,1).translate(0,1.125,-.038),"head",people,true);
  part(new THREE.CylinderGeometry(.088,.137,.102,6).translate(0,1.223,-.029),"cap",people,true);
  part(new THREE.BoxGeometry(.179,.021,.133).translate(0,1.183,-.169),"cap",people.filter(p=>p.hat),true);
  // At long range the same seated poses can be read from a few coloured
  // triangles. Keep the real rows and gaps so the silhouettes do not pop.
  const positions=[],tints=[];
  const crowdColour=new THREE.Color();
  function silhouette(p,lo,hi,width,top,colour,offset) {
    const x=p.x,z=p.z+offset, y=p.y+lo*p.scale,Y=p.y+hi*p.scale;
    positions.push(x-width,y,z, x-top,Y,z, x+width,y,z,
                   x-top,Y,z, x+top,Y,z, x+width,y,z);
    crowdColour.setHex(colour);
    for(let i=0;i<6;i++)tints.push(crowdColour.r,crowdColour.g,crowdColour.b);
  }
  for (const p of people) {
    silhouette(p,.08,.57,.166,.19,p.pants,-.24);
    silhouette(p,.47,1.01,.18,.242,p.shirt,-.08);
    silhouette(p,1.0,1.20,.075,.125,p.head,-.10);
    silhouette(p,1.20,1.29,.129,.085,p.cap,-.10);
  }
  const farGeo = new THREE.BufferGeometry();
  farGeo.setAttribute("position",new THREE.Float32BufferAttribute(positions,3));
  farGeo.setAttribute("color",new THREE.Float32BufferAttribute(tints,3));
  farGeo.computeVertexNormals();
  const farMat = new THREE.MeshLambertMaterial({
    vertexColors:true,side:THREE.DoubleSide,
  });
  if (windUniform) {
    farMat.customProgramCacheKey = () => "ApexCrowdFarCheer2026_v1";
    farMat.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = windUniform;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nuniform float uWindTime;")
        .replace("#include <begin_vertex>", `
          #include <begin_vertex>
          float fSeed = fract(sin(dot(floor(position.xz * 1.5), vec2(12.9898, 78.233))) * 43758.5453);
          transformed.y += max(0.0, sin(uWindTime * (3.0 + fSeed * 3.0) + fSeed * 40.0)) * 0.025;
        `);
    };
  }
  const far=new THREE.Mesh(farGeo,farMat);
  const lod=new THREE.LOD();
  lod.name="Spectators";
  lod.addLevel(near,0);
  lod.addLevel(far,74,.09);
  lod.addLevel(new THREE.Group(),285,.1);
  stand.add(lod);

  // Occasional warm HDR stadium camera flashes along the main grandstand (100% GPU driven!)
  if (isMain && windUniform && people.length > 8) {
    const flashCount = Math.min(54, Math.max(16, Math.floor(people.length / 8)));
    const flashGeo = new THREE.PlaneGeometry(0.46, 0.46);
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
            float period = 4.6 + h1 * 6.4;
            float phase = mod(uTime + h2 * period, period);
            float pulse = exp(-phase * 24.0) * smoothstep(0.0, 0.018, phase);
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
          float shape = clamp(core + star * 0.42, 0.0, 1.4) * smoothstep(1.0, 0.15, r);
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
      const sp = people[Math.floor((k + 0.5) * people.length / flashCount) % people.length];
      fp.set(sp.x, sp.y + 1.08 * sp.scale, sp.z - 0.36);
      fm.compose(fp, fq, fs);
      flashes.setMatrixAt(k, fm);
    }
    flashes.instanceMatrix.needsUpdate = true;
    flashes.computeBoundingSphere();
    stand.add(flashes);
  }
  detail.build("Terrace stair nosings and balustrades");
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

/** Show the actual configuration of this week's circuit on the pit tower. */
function timingTowerTexture(track, guide) {
  const W = 256, H = 1280;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "#101722";
  g.fillRect(0, 0, W, H);
  g.fillStyle = "#ed3b31";
  g.fillRect(0, 0, W, 140);
  g.fillStyle = "#fff";
  g.font = "italic 900 76px sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText("APEX", W / 2, 74);

  // Keep the front screen's aspect ratio close to the texture so this outline
  // reads like the driver's map. Mark the start, not a simulated field of cars.
  const xs = track.center.map(p => p[0]), zs = track.center.map(p => p[2]);
  const left = Math.min(...xs), top = Math.min(...zs);
  const width = Math.max(...xs) - left, height = Math.max(...zs) - top;
  const scale = 210 / Math.max(1, width, height);
  const x = i => W / 2 + (xs[i] - left - width / 2) * scale;
  const y = i => 316 + (zs[i] - top - height / 2) * scale;
  g.strokeStyle = "#e4ecf8";
  g.lineWidth = 7;
  g.lineJoin = "round";
  g.beginPath();
  g.moveTo(x(0), y(0));
  for (let i = 1; i < track.S; i++) g.lineTo(x(i), y(i));
  g.closePath();
  g.stroke();
  g.fillStyle = "#ed3b31";
  g.fillRect(x(0) - 10, y(0) - 10, 20, 20);

  const rows = [
    ["LAP  KM", (guide.length / 1000).toFixed(3)],
    ["TURNS", guide.turns.length],
    ["SECTORS", track.checkpoints.length + 1],
  ];
  rows.forEach(([label, value], i) => {
    const top = 495 + i * 264;
    g.fillStyle = "#202b39";
    g.fillRect(8, top, W - 16, 244);
    g.fillStyle = "#3ce4d0";
    g.font = "bold 40px sans-serif";
    g.fillText(label, W / 2, top + 52, W - 28);
    g.fillStyle = "#fff";
    g.font = "900 114px sans-serif";
    g.fillText(String(value), W / 2, top + 159, W - 30);
  });

  // Subtle LED matrix grid
  g.fillStyle = "rgba(0,0,0,0.24)";
  for (let y = 0; y < H; y += 4) g.fillRect(0, y, W, 1);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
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
  tex.anisotropy = 8;
  return tex;
}

/** Shared metallic silver-steel diamond chain-link catch-fence material with fwidth-AA lattice. */
function createCatchFenceMaterial(panelHeight = 2.56) {
  const cfTex = catchFenceTexture();
  const cfMat = new THREE.MeshStandardMaterial({
    color: 0xc4ceda,
    map: cfTex,
    metalness: 0.80,
    roughness: 0.34,
    envMapIntensity: 1.15,
    alphaTest: 0.34,
    alphaToCoverage: true,
    side: THREE.DoubleSide,
  });
  cfMat.customProgramCacheKey = () => "ApexCatchFenceMesh2026_v1";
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
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vFenceUv;")
      .replace("#include <map_fragment>", `
        #include <map_fragment>
        // Analytic fwidth-AA diamond chain-link wire weave so mesh stays crisp at all ranges
        vec2 fw = max(fwidth(vFenceUv), vec2(0.004));
        float fDiag1 = abs(fract(vFenceUv.x + vFenceUv.y) - 0.5);
        float fDiag2 = abs(fract(vFenceUv.x - vFenceUv.y) - 0.5);
        float fDist = min(fDiag1, fDiag2);
        float aaWidth = clamp(max(fw.x, fw.y) * 1.15, 0.015, 0.14);
        float wireMask = 1.0 - smoothstep(0.055, 0.055 + aaWidth, fDist);
        float farFade = 1.0 - smoothstep(95.0, 210.0, length(vViewPosition));
        diffuseColor.a = max(diffuseColor.a * 0.85, wireMask) * farFade;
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

/** 256×256 procedural raked FIA gravel-trap pebble albedo + Sobel normal map. */
function gravelTrapPBRMaps() {
  const N = 256;
  const mask = N - 1;
  const height = new Float32Array(N * N);
  const cMap = document.createElement("canvas");
  cMap.width = cMap.height = N;
  const gMap = cMap.getContext("2d");
  const img = gMap.createImageData(N, N);
  const d = img.data;
  let s = 0x6c8e9a31;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  // Base longitudinal FIA raked gravel trap grooves (parallel to V across gravel width)
  for (let y = 0; y < N; y++) {
    // 10 crisp parallel rake furrows across each tile
    const rake = Math.sin((y / N) * Math.PI * 20) * 0.10;
    for (let x = 0; x < N; x++) {
      height[y * N + x] = 0.45 + rake + (rnd() - 0.5) * 0.22;
    }
  }
  // Scatter thousands of rounded river-stone gravel pebbles into heightfield
  const stoneTint = new Float32Array(N * N);
  for (let k = 0; k < 4600; k++) {
    const cx = (rnd() * N) | 0;
    const cy = (rnd() * N) | 0;
    const r = 1 + ((rnd() * 2.4) | 0);
    const hVal = 0.26 + rnd() * 0.24;
    const tint = (rnd() - 0.5) * 0.55;
    for (let dy = -r; dy <= r; dy++) {
      const py = ((cy + dy) & mask) * N;
      for (let dx = -r; dx <= r; dx++) {
        const d2 = (dx * dx + dy * dy) / ((r + 0.4) * (r + 0.4));
        if (d2 > 1) continue;
        const idx = py + ((cx + dx) & mask);
        height[idx] += hVal * (1 - d2);
        stoneTint[idx] = tint;
      }
    }
  }
  for (let y = 0; y < N; y++) {
    const rakeShade = 1 + Math.sin((y / N) * Math.PI * 20) * 0.045;
    for (let x = 0; x < N; x++) {
      const idx = y * N + x;
      const h = height[idx];
      const t = stoneTint[idx];
      const lum = (138 + (h - 0.5) * 58 + t * 44) * rakeShade;
      const o = idx * 4;
      d[o]     = Math.max(40, Math.min(230, Math.round(lum * 1.07)));
      d[o + 1] = Math.max(38, Math.min(220, Math.round(lum * 0.99)));
      d[o + 2] = Math.max(32, Math.min(205, Math.round(lum * 0.82)));
      d[o + 3] = 255;
    }
  }
  gMap.putImageData(img, 0, 0);
  const cNorm = sobelNormalCanvas(height, N, N, 1.45);
  const setup = (canvas, srgb) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: setup(cMap, true), normalMap: setup(cNorm, false) };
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
function buildGuardrails(group, props, steel, zinc, groundHit = null) {
  const sections = props.map(({pos, yaw, half}) => {
    const alongZ = half[2] > half[0];
    const angle = yaw - (alongZ ? Math.PI / 2 : 0);
    const dir = new THREE.Vector3(Math.cos(angle), 0, -Math.sin(angle));
    const length = Math.max(half[0], half[2]);
    const p = v3(pos);
    return {
      p, dir, angle, h: half[1], w: Math.min(half[0], half[2]),
      a: p.clone().addScaledVector(dir, -length),
      b: p.clone().addScaledVector(dir, length),
    };
  });
  const connected = (a, b) => a && b && a.dir.dot(b.dir) > 0.94
    && Math.hypot(a.b.x - b.a.x, a.b.z - b.a.z) < 0.45
    && Math.abs(a.b.y - b.a.y) < 0.8;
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
  // Compute smooth 2.2m turned-down earth-anchor terminal points sloping >= 0.68m into turf (end-cap top >= 8cm below turf)
  const terminalPts = (anchor, section, dirSign) => {
    const termLen = 2.2;
    const tip = anchor.clone().addScaledVector(section.dir, dirSign * termLen);
    const tipHit = groundHit ? groundHit(tip.x, tip.z) : null;
    let minTipTerrY = tipHit ? tipHit.point.y : Infinity;
    if (groundHit && tipHit) {
      const nx = -section.dir.z * section.w * 0.65;
      const nz = section.dir.x * section.w * 0.65;
      const hL = groundHit(tip.x + nx, tip.z + nz);
      const hR = groundHit(tip.x - nx, tip.z - nz);
      if (hL && hL.point.y < minTipTerrY) minTipTerrY = hL.point.y;
      if (hR && hR.point.y < minTipTerrY) minTipTerrY = hR.point.y;
    }
    const tipY = Math.min(
      anchor.y - 0.68,
      minTipTerrY < Infinity ? minTipTerrY - section.h * 0.55 - 0.08 : anchor.y - 0.68,
    );
    const drop = anchor.y - tipY;
    const mid = anchor.clone().addScaledVector(section.dir, dirSign * (termLen * 0.5));
    mid.y = anchor.y - drop * 0.32;
    tip.y = tipY;
    return { mid, tip };
  };
  // Precompute smoothed continuous tangents across connected curved Armco runs (removes alternating yaw kinks)
  const smoothDirs = sections.map((section, i) => {
    const prev = sections[i - 1], next = sections[i + 1];
    const hasPrev = connected(prev, section);
    const hasNext = connected(section, next);
    const d = new THREE.Vector3();
    if (hasPrev && hasNext) {
      d.subVectors(next.p, prev.p).setY(0);
    } else if (hasNext) {
      d.subVectors(next.p, section.p).setY(0).normalize().add(section.dir);
    } else if (hasPrev) {
      d.subVectors(section.p, prev.p).setY(0).normalize().add(section.dir);
    } else {
      d.copy(section.dir);
    }
    return d.lengthSq() > 1e-6 ? d.normalize() : section.dir.clone();
  });
  const midPt = new THREE.Vector3();
  const midDir = new THREE.Vector3();
  sections.forEach((section, i) => {
    const prev = sections[i - 1], next = sections[i + 1];
    const hasPrev = connected(prev, section);
    const hasNext = connected(section, next);
    const sDir = smoothDirs[i];
    const {p, a, b} = section;
    if (!hasPrev) {
      if (hasNext) a.y += (p.y - next.p.y) * p.distanceTo(a) / p.distanceTo(next.p);
      const { mid, tip } = terminalPts(a, section, -1);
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
      if (hasPrev) b.y += (p.y - prev.p.y) * p.distanceTo(b) / p.distanceTo(prev.p);
      const { mid, tip } = terminalPts(b, section, 1);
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
  if (cells.size === 1) {
    source.instanceMatrix.needsUpdate = true;
    if (source.instanceColor) source.instanceColor.needsUpdate = true;
    source.computeBoundingSphere();
    group.add(source);
    return;
  }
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
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
}

// Perimeter fencing is scenery beyond the shoulder. Keep the actual on-course
// collision props separate. Every span rests on two measured terrain elevations,
// with smooth tapered catch-fence transitions at open ends (zero abrupt vertical chops).
function straightFencing(group, spans, steel, zinc, groundHit = null) {
  if (!spans.length) return;
  const posts = [], railFrames = [], fullMeshFrames = [], fullTopFrames = [];
  const taperBays = [];
  const terminals = [];
  const up = new THREE.Vector3(0, 1, 0);
  const MESH_BASE_Y = 1.08;
  const MESH_FULL_H = 2.24;

  // Group spans into contiguous runs so first/last 2 bays smoothly taper down to rail height
  const runs = [];
  let curRun = [];
  for (let idx = 0; idx < spans.length; idx++) {
    const sp = spans[idx];
    if (curRun.length && curRun[curRun.length - 1][1] !== sp[0]) {
      runs.push(curRun);
      curRun = [];
    }
    curRun.push(sp);
  }
  if (curRun.length) runs.push(curRun);

  const postHeightFromMeters = (dEndMeters) => {
    if (dEndMeters <= 0.05) return 0.0;
    if (dEndMeters >= 9.6) return MESH_FULL_H;
    const t = dEndMeters / 9.6;
    return MESH_FULL_H * (t * t * (3 - 2 * t));
  };
  const pushPost = (pt, extraH) => {
    const topY = MESH_BASE_Y + extraH + 0.06;
    const botY = -0.45;
    const h = topY - botY;
    posts.push(
      new THREE.Matrix4()
        .makeScale(1, h, 1)
        .setPosition(pt.x, pt.y + (topY + botY) * 0.5, pt.z),
    );
  };

  for (const run of runs) {
    const m = run.length;
    const cumLen = new Float32Array(m + 1);
    for (let k = 0; k < m; k++) cumLen[k + 1] = cumLen[k] + run[k][0].distanceTo(run[k][1]);
    const totalLen = cumLen[m];
    for (let k = 0; k < m; k++) {
      const [a, b] = run[k];
      const edge = b.clone().sub(a);
      const normal = edge.clone().cross(up).normalize();
      const frameM = new THREE.Matrix4().makeBasis(edge, up, normal).setPosition(a);
      railFrames.push(frameM);

      const hA = postHeightFromMeters(Math.min(cumLen[k], totalLen - cumLen[k]));
      const hB = postHeightFromMeters(Math.min(cumLen[k + 1], totalLen - cumLen[k + 1]));
      pushPost(a, hA);
      if (k === m - 1) pushPost(b, hB);

      if (hA >= MESH_FULL_H - 0.01 && hB >= MESH_FULL_H - 0.01) {
        fullMeshFrames.push(frameM);
        fullTopFrames.push(frameM);
      } else if (hA > 0.01 || hB > 0.01) {
        taperBays.push({ a, b, hA, hB, normal });
      }
      if (k === 0) {
        const outDir = a.clone().sub(b).setY(0).normalize();
        terminals.push({ anchor: a, dir: outDir });
      }
      if (k === m - 1) {
        const outDir = b.clone().sub(a).setY(0).normalize();
        terminals.push({ anchor: b, dir: outDir });
      }
    }
  }

  const batch = (name, geo, mat, matrices, castShadow = false) => {
    if (!matrices.length) return;
    const mesh = new THREE.InstancedMesh(geo, mat, matrices.length);
    mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    if (name === "Perimeter rails") addSpatialInstances(group, mesh, 184);
    else group.add(mesh);
  };
  batch("Perimeter uprights", new THREE.BoxGeometry(0.12, 1.0, 0.12), steel, posts, true);

  // Three pressed-steel lower W-beam courses along the full run
  const rails = [];
  for (const y of [0.26, 0.60, 0.94]) {
    for (const sign of [-1, 1]) {
      const strip = new THREE.BoxGeometry(1.001, 0.193, 0.10);
      strip.rotateX(-sign * 0.44);
      strip.translate(0.5, y + sign * 0.086, 0);
      rails.push(strip);
    }
  }
  // A weathered finish prevents long, continuous specular flashes at sunset.
  const weathered = zinc.clone();
  weathered.roughness = 1.0;
  weathered.metalness = 0.44;
  weathered.envMapIntensity = 0.62;
  weathered.customProgramCacheKey = () => "ApexPerimeterRail2026_v1";
  weathered.onBeforeCompile = (shader) => {
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: false,
      cloudStrength: 0.62,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
  };
  batch("Perimeter rails", mergeSimpleGeos(rails), weathered, railFrames, true);

  // Tubular catch-fence top rail for full-height interior bays
  if (fullTopFrames.length) {
    batch(
      "Perimeter top rails",
      new THREE.BoxGeometry(1, 0.055, 0.06).translate(0.5, MESH_BASE_Y + MESH_FULL_H + 0.01, 0),
      weathered,
      fullTopFrames,
      false,
    );
  }

  // Crisp metallic diamond chain-link catch-fence mesh spanning full-height bays + tapered transitions
  const cfMat = createCatchFenceMaterial(MESH_FULL_H);
  if (fullMeshFrames.length) {
    const meshGeo = new THREE.PlaneGeometry(1, MESH_FULL_H).translate(0.5, MESH_BASE_Y + MESH_FULL_H * 0.5, 0);
    const cfMesh = new THREE.InstancedMesh(meshGeo, cfMat, fullMeshFrames.length);
    cfMesh.name = "Perimeter catch-fence mesh";
    cfMesh.castShadow = false;
    cfMesh.userData.skipShadowCast = true;
    cfMesh.receiveShadow = true;
    fullMeshFrames.forEach((m, i) => cfMesh.setMatrixAt(i, m));
    cfMesh.instanceMatrix.needsUpdate = true;
    cfMesh.computeBoundingSphere();
    group.add(cfMesh);
  }
  if (taperBays.length) {
    // Tapered trapezoid wire-mesh transition panels + sloped top-rail tubes down to rail top
    const tpPos = [], tpUv = [], tpIdx = [];
    const topGeos = [];
    for (const tb of taperBays) {
      const len = tb.a.distanceTo(tb.b);
      if (len < 0.05) continue;
      const base = tpPos.length / 3;
      const yA0 = tb.a.y + MESH_BASE_Y;
      const yA1 = tb.a.y + MESH_BASE_Y + tb.hA;
      const yB0 = tb.b.y + MESH_BASE_Y;
      const yB1 = tb.b.y + MESH_BASE_Y + tb.hB;
      tpPos.push(
        tb.a.x, yA0, tb.a.z,
        tb.b.x, yB0, tb.b.z,
        tb.b.x, yB1, tb.b.z,
        tb.a.x, yA1, tb.a.z,
      );
      const uLen = len / 12.0;
      tpUv.push(0, 0, uLen, 0, uLen, tb.hB / MESH_FULL_H, 0, tb.hA / MESH_FULL_H);
      tpIdx.push(base, base + 1, base + 2, base, base + 2, base + 3);

      const p0 = new THREE.Vector3(tb.a.x, yA1 + 0.01, tb.a.z);
      const p1 = new THREE.Vector3(tb.b.x, yB1 + 0.01, tb.b.z);
      const dir = p1.clone().sub(p0);
      const dLen = dir.length();
      if (dLen > 0.05) {
        const tube = new THREE.BoxGeometry(0.055, dLen, 0.06);
        tube.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, dir.divideScalar(dLen)));
        tube.translate((p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5, (p0.z + p1.z) * 0.5);
        topGeos.push(tube);
      }
    }
    if (tpPos.length) {
      const tpGeo = new THREE.BufferGeometry();
      tpGeo.setAttribute("position", new THREE.Float32BufferAttribute(tpPos, 3));
      tpGeo.setAttribute("uv", new THREE.Float32BufferAttribute(tpUv, 2));
      tpGeo.setIndex(tpIdx);
      tpGeo.computeVertexNormals();
      tpGeo.computeBoundingSphere();
      const tpMesh = new THREE.Mesh(tpGeo, cfMat);
      tpMesh.name = "Perimeter catch-fence tapers";
      tpMesh.castShadow = false;
      tpMesh.userData.skipShadowCast = true;
      tpMesh.receiveShadow = true;
      group.add(tpMesh);
    }
    if (topGeos.length) {
      const topMesh = new THREE.Mesh(mergeSimpleGeos(topGeos), weathered);
      topMesh.name = "Perimeter sloped top rails";
      topMesh.receiveShadow = true;
      group.add(topMesh);
    }
  }

  // Smooth 3.2m downward-sloping galvanized W-beam Armco terminal ramps dipping cleanly
  // into turf/gravel (end-cap top >= 12cm below ground) at every open start/end.
  if (terminals.length) {
    const face = [[1, 0.28], [0.81, 0.35], [0.68, 0.96], [0.53, 1], [0.39, 0.96],
      [0.13, 0.36], [-0.13, 0.36], [-0.39, 0.96], [-0.53, 1], [-0.68, 0.96],
      [-0.81, 0.35], [-1, 0.28]];
    const loop = [...face, ...face.slice().reverse().map(([y, z]) => [y, -z])];
    const stride = loop.length;
    const tPos = [], tUv = [], tIdx = [];
    const termLen = 3.2, termH = 0.44, termW = 0.105, tipHScale = 0.46;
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
    for (const { anchor, dir } of terminals) {
      const anchorCenter = new THREE.Vector3(anchor.x, anchor.y + 0.60, anchor.z);
      const tip = new THREE.Vector3(anchor.x + dir.x * termLen, 0, anchor.z + dir.z * termLen);
      let minTipTerrY = Infinity;
      if (groundHit) {
        const nx = -dir.z * termW * 0.65;
        const nz = dir.x * termW * 0.65;
        for (const sOff of [0, -1, 1]) {
          const h = groundHit(tip.x + nx * sOff, tip.z + nz * sOff);
          if (h && h.point.y < minTipTerrY) minTipTerrY = h.point.y;
        }
      }
      const tipY = Math.min(
        anchorCenter.y - 0.72,
        minTipTerrY < Infinity ? minTipTerrY - termH * tipHScale - 0.12 : anchorCenter.y - 0.72,
      );
      const drop = anchorCenter.y - tipY;
      const mid = new THREE.Vector3(
        anchor.x + dir.x * (termLen * 0.52),
        anchorCenter.y - drop * 0.36,
        anchor.z + dir.z * (termLen * 0.52),
      );
      tip.y = tipY;
      const r0 = addTermRing(anchorCenter, dir, 0.0, 1.0, 1.0, -1, false);
      const r1 = addTermRing(mid, dir, 0.55, 0.76, 0.84, r0, false);
      addTermRing(tip, dir, 1.15, tipHScale, 0.62, r1, true);
    }
    const termGeo = new THREE.BufferGeometry();
    termGeo.setAttribute("position", new THREE.Float32BufferAttribute(tPos, 3));
    termGeo.setAttribute("uv", new THREE.Float32BufferAttribute(tUv, 2));
    termGeo.setIndex(tIdx);
    termGeo.computeVertexNormals();
    termGeo.computeBoundingSphere();
    const termMesh = new THREE.Mesh(termGeo, weathered);
    termMesh.name = "Perimeter Armco terminals";
    termMesh.castShadow = true;
    termMesh.receiveShadow = true;
    group.add(termMesh);
  }
}

// A trackside lens can see across the inside of a bend, including the
// backs of signs on the exit. Reserve its view of the entire width of
// each road station, not just the centre of the guide car. Include the
// next station at a cut so the last stretch of the old shot stays clear.
function broadcastClearance(track) {
  const views = broadcastPlan(track).shots.map(({pos,first,end}) => {
    const spans = [], bounds = new THREE.Box3().expandByPoint(pos);
    for (let i = first; i <= end; i++) {
      const base = 12 * (i % track.S);
      const left = new THREE.Vector3().fromArray(track.verts,base+3);
      const right = new THREE.Vector3().fromArray(track.verts,base+6);
      left.y += .4;
      right.y += .4;
      bounds.expandByPoint(left).expandByPoint(right);
      spans.push(new THREE.Triangle(pos,left,right));
    }
    return {spans,bounds};
  });
  const box = new THREE.Box3();
  return (p,width,height) => {
    const radius = width/2 + .2;
    box.min.set(p.x-radius,p.y-.15,p.z-radius);
    box.max.set(p.x+radius,p.y+height*2.24+.15,p.z+radius);
    return !views.some(view => box.intersectsBox(view.bounds) &&
      view.spans.some(span => box.intersectsTriangle(span)));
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
    envMapIntensity: 0.14,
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
        diffuseColor.rgb = col * aoFactor * shadowTint;
      `)
      .replace("#include <normal_fragment_maps>", `
        #include <normal_fragment_maps>
        // Let the real 2048x512 30m GIS ridge/gully normals lead, enhanced with distance-damped coherent cliff ribs & forest canopy relief (zero high-freq carpet stipple!)
        float camDist = length(vViewPosition);
        float distFade = smoothstep(2200.0, 420.0, camDist);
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
      aerialPerspective: false,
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
      aerialPerspective: false,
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
function plantedVerge(track, group, gravel, kappa, windUniform, biome = "alpine", undergrowthMeshes = [], grassExclusions = null) {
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
  mat.customProgramCacheKey = () => `ApexVergeGrass2026_v3_${biome}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windUniform;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uWindTime;")
      .replace("#include <begin_vertex>", `
        #include <begin_vertex>
        float range = length(cameraPosition - position);
        transformed.y -= smoothstep(47., 85., range) * 0.29;
        // Gentle breeze rustle strictly on blade tips (roots anchored at normal.y = 114/127, tips at 127/127)
        float tipMask = smoothstep(0.93, 0.985, normal.y);
        float sway = sin(uWindTime * 1.9 + position.x * 0.45 + position.z * 0.35) * 0.022;
        transformed.x += sway * tipMask;
        transformed.z += sway * 0.65 * tipMask;`);
    // Two-sided blades share the same upward leaf normal. Without this the
    // rear of every other blade is fully black under a clear sky.
    shader.fragmentShader = shader.fragmentShader.replace("#include <normal_fragment_begin>", `
      #include <normal_fragment_begin>
      normal *= faceDirection;`);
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
  const bladesPerClump = isMoab ? 12 : 9;
  const tuftCount = isMoab ? 84 : 150;
  for (let first = 0; first < n; first += 32) {
    // Pre-size normalized typed streams per 32-station section (zero dynamic array churn).
    const secStations = Math.min(n, first + 32) - first;
    const maxFloats = secStations * 2 * tuftCount * bladesPerClump * 9;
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
      const vigor = 0.84 + 0.22 * Math.sin(i * 0.43 + side * 3);
      const availSpan = width - clear - 0.26;
      const nearSpan = Math.min(availSpan, nearKerb ? 3.6 : 4.1);
      for (let tuft = 0; tuft < tuftCount; tuft++) {
        const u = rand();
        // Organic scalloped verge edge + dense near-shoulder clumping with sparse outer tail
        const edgeJitter = nearKerb ? 0 : Math.max(0, Math.sin((i + u) * 0.58 + side * 2.1) * 0.09 + rand() * 0.14);
        const dOut = clear + edgeJitter + (rand() < 0.84 ? nearSpan * (rand() ** 2.1) : availSpan * (rand() ** 1.45));
        const v = Math.min(0.99, dOut / width);
        ground.lerpVectors(a, d, u).lerp(tip.lerpVectors(b, e, u), v);
        // Never allow grass tufts or splayed blades to poke through barriers, tire walls, or FIA apex bollards
        if (pointBlocked(ground.x, ground.z, secBarriers, secBollards, 0.34)) continue;
        // Organic world-space clumping field across all biomes (patchy desert scrub on Moab, natural meadow tussocks on Alpine/Eifel)
        const clumpField = Math.sin(ground.x * 0.41 + Math.cos(ground.z * 0.33) * 1.35)
          * Math.cos(ground.z * 0.45 - Math.sin(ground.x * 0.27) * 1.15);
        if (isMoab) {
          if (clumpField < -0.04) continue;
        } else if (clumpField < -0.38 && rand() < 0.72) {
          continue;
        }
        const clumpBoost = 0.72 + 0.58 * (0.5 + 0.5 * clumpField);
        const edgeTaper = nearKerb ? 1.0 : Math.min(1.0, Math.max(0.46, (dOut - clear) / 0.85));
        const h = (isMoab ? (0.08 + rand() * 0.13) : (0.085 + rand() * 0.165)) * vigor * clumpBoost * edgeTaper;
        const dry = rand() ** (isMoab ? 1.35 : 1.85);
        const thatch = !isMoab && rand() < 0.20 ? (0.32 + 0.48 * rand()) : 0;
        let r, g, blue;
        if (isMoab) {
          // Warm golden-ochre dry bunchgrass & silvery-olive desert sagebrush tussocks
          const sage = rand() < 0.36;
          if (sage) {
            r = 0.29 + 0.09 * dry;
            g = 0.31 + 0.06 * dry;
            blue = 0.20 + 0.05 * dry;
          } else {
            r = 0.42 + 0.16 * dry;
            g = 0.31 + 0.10 * dry;
            blue = 0.14 + 0.05 * dry;
          }
        } else if (isEifel) {
          // Lush rich European clover-emerald with organic golden dry-thatch stalks
          r = 0.15 + 0.18 * dry + 0.15 * thatch;
          g = 0.25 + 0.09 * dry + 0.07 * thatch;
          blue = 0.068 + 0.036 * dry - 0.012 * thatch;
        } else {
          // Sunlit alpine meadow emerald-olive with clover & warm hay/thatch highlights
          r = 0.18 + 0.19 * dry + 0.15 * thatch;
          g = 0.27 + 0.08 * dry + 0.07 * thatch;
          blue = 0.076 + 0.038 * dry - 0.012 * thatch;
        }
        // Lock blade root vertex colors to rich biomePal turf (0.94 multiplier kills dark tick-marks!)
        const nearSoil = Math.max(0, 1 - dOut / 1.2);
        const soilMix = isMoab ? nearSoil * 0.45 : nearSoil * 0.14;
        const bgR = (richCol.r * (1 - soilMix) + vergeCol.r * soilMix) * 1.38;
        const bgG = (richCol.g * (1 - soilMix) + vergeCol.g * soilMix) * 1.38;
        const bgB = (richCol.b * (1 - soilMix) + vergeCol.b * soilMix) * 1.38;
        const rootBlend = 0.48 + 0.18 * nearSoil;
        const R = Math.min(255, Math.round(255 * (r * (1 - rootBlend) + bgR * rootBlend) * 0.94));
        const G = Math.min(255, Math.round(255 * (g * (1 - rootBlend) + bgG * rootBlend) * 0.94));
        const B = Math.min(255, Math.round(255 * (blue * (1 - rootBlend) + bgB * rootBlend) * 0.94));
        const tR = Math.min(255, Math.round(255 * (r * (1 - nearSoil * 0.14) + bgR * (nearSoil * 0.14))));
        const tG = Math.min(255, Math.round(255 * (g * (1 - nearSoil * 0.14) + bgG * (nearSoil * 0.14))));
        const tB = Math.min(255, Math.round(255 * (blue * (1 - nearSoil * 0.14) + bgB * (nearSoil * 0.14))));
        const spread = isMoab ? 0.36 : 0.44;
        for (let blade = 0; blade < bladesPerClump; blade++) {
          const angle = 6.283 * rand(), w = (isMoab ? 0.018 : 0.022) + rand() * 0.020;
          const ox = (rand() - 0.5) * spread, oz = (rand() - 0.5) * spread;
          const x = ground.x + ox, z = ground.z + oz, y = ground.y - 0.025;
          const dx = w * Math.sin(angle), dz = w * Math.cos(angle);
          const bh = h * (isMoab ? (0.40 + 0.62 * rand()) : (0.52 + 0.72 * rand()));
          // Natural radial outward splay (±0.08 m) away from clump center
          const oLen = Math.hypot(ox, oz) || 1;
          const splayAmt = (isMoab ? 0.055 : 0.045) + rand() * (isMoab ? 0.050 : 0.035);
          const splayX = (ox / oLen) * splayAmt + (rand() - 0.5) * 0.04;
          const splayZ = (oz / oLen) * splayAmt + (rand() - 0.5) * 0.04;
          xyz[cursor]     = x - dx; xyz[cursor + 1] = y;      xyz[cursor + 2] = z - dz;
          xyz[cursor + 3] = x + dx; xyz[cursor + 4] = y;      xyz[cursor + 5] = z + dz;
          xyz[cursor + 6] = x + splayX; xyz[cursor + 7] = y + bh; xyz[cursor + 8] = z + splayZ;

          rgb[cursor]     = R;  rgb[cursor + 1] = G;  rgb[cursor + 2] = B;
          rgb[cursor + 3] = R;  rgb[cursor + 4] = G;  rgb[cursor + 5] = B;
          rgb[cursor + 6] = tR; rgb[cursor + 7] = tG; rgb[cursor + 8] = tB;

          const nx = Math.max(-127, Math.min(127, Math.round(1270 * dz)));
          const nz = Math.max(-127, Math.min(127, Math.round(-1270 * dx)));
          normals[cursor]     = nx; normals[cursor + 1] = 114; normals[cursor + 2] = nz;
          normals[cursor + 3] = nx; normals[cursor + 4] = 114; normals[cursor + 5] = nz;
          normals[cursor + 6] = nx; normals[cursor + 7] = 127; normals[cursor + 8] = nz;
          cursor += 9;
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
      mesh.visible = ball.center.distanceToSquared(camera.position) < (ball.radius + 86) ** 2;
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
  const patch = distant ? 160 : 180;
  for (const tree of trees) {
    const id = Math.floor(tree.p.x / patch) * 4096 + Math.floor(tree.p.z / patch);
    if (!stands.has(id)) stands.set(id, []);
    stands.get(id).push(tree);
  }
  const hues = palette.map((c) => new THREE.Color(c));
  const barkHues = [0xe4dbd2, 0xd4cbc2, 0xcac0b6, 0xddd2c6].map((c) => new THREE.Color(c));
  for (const members of stands.values()) {
    let skipShadow = distant;
    if (distant && distToTrack) {
      let sx = 0, sz = 0;
      for (const m of members) { sx += m.p.x; sz += m.p.z; }
      // Allow mid-distance woodland stands within ~165m of track to cast shadows into Cascade 1
      skipShadow = distToTrack(sx / members.length, sz / members.length) > 165;
    }
    const canopyMesh = new THREE.InstancedMesh(foliageGeo, leafMat, members.length);
    canopyMesh.name = distant ? "Valley timber" : broad ? "Broadleaf canopy" : "Spruce canopy";
    canopyMesh.castShadow = !skipShadow;
    if (skipShadow) canopyMesh.userData.skipShadowCast = true;
    canopyMesh.receiveShadow = true;

    const trunkMesh = new THREE.InstancedMesh(barkGeo, barkMat, members.length);
    trunkMesh.name = distant ? "Valley trunks" : broad ? "Broadleaf trunks" : "Spruce trunks";
    trunkMesh.castShadow = !skipShadow;
    if (skipShadow) trunkMesh.userData.skipShadowCast = true;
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
  const n = track.S;
  const props = track.props && track.props.length ? track.props : null;

  const circuit = hash ?? fnv1a64(track.bytes);
  const club = circuit === 0x1af3d34e95b4c727n, ridge = circuit === 0xa536a86bb2ea2e20n;
  const biome = inferCircuitBiome(track, circuit);
  const biomePal = getBiomeGrassPalette(biome);
  let seed = (Number(circuit & 0xffffffffn) >>> 0) || 1;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;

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

  // ------------------------------------------------------------- ground plain + 2-ring alpine horizon
  let minY = Infinity, maxCY = -Infinity, cx = 0, cz = 0, maxR = 0;
  for (const c of track.center) {
    if (c[1] < minY) minY = c[1];
    if (c[1] > maxCY) maxCY = c[1];
    cx += c[0] / n;
    cz += c[2] / n;
  }
  for (const c of track.center) maxR = Math.max(maxR, Math.hypot(c[0] - cx, c[2] - cz));
  // CONTRACTS §8 exact ground rule — MUST stay minY - 1.35!
  const groundY = minY - 1.35;

  // Pre-packed flat typed arrays for fast track distance & clearance queries (zero GC, 5x faster boot)
  const trackHalfN = Math.ceil(n / 2);
  const trackFlatX = new Float32Array(trackHalfN);
  const trackFlatZ = new Float32Array(trackHalfN);
  const trackFlatHW = new Float32Array(trackHalfN);
  for (let k = 0; k < trackHalfN; k++) {
    const i = k * 2;
    const c = track.center[i];
    trackFlatX[k] = c[0];
    trackFlatZ[k] = c[2];
    trackFlatHW[k] = track.width[i] * 0.5;
  }
  const distToTrackXZ = (px, pz) => {
    let bestD2 = Infinity;
    for (let k = 0; k < trackHalfN; k += 2) {
      const dx = px - trackFlatX[k], dz = pz - trackFlatZ[k];
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) bestD2 = d2;
    }
    return Math.sqrt(bestD2);
  };
  const smoothstep01 = (edge0, edge1, x) => {
    const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const gisRInOffset = heroAssets?.gis?.dem?.rInOffset ?? 180;
  const moabFoothillStart = maxR + Math.max(36, gisRInOffset - 90);
  const moabFoothillEnd = maxR + gisRInOffset + 45;
  const moabValleySample = (wx, wz) => {
    const dTrack = distToTrackXZ(wx, wz);
    const corridorFade = smoothstep01(16, 46, dTrack);
    if (corridorFade <= 0.0001) return { yOff: 0, washMask: 1, corridorFade: 0, terraced: 0, foothillT: 0, dTrack };
    const rFromC = Math.hypot(wx - cx, wz - cz);
    // Keep undulating desert benches & rocky foothills continuous past maxR + rInOffset + 45m
    // (zero flat pale-grey patch under Turn-1 bend or before the GIS Sedona red-rock mesa ring!)
    const outerTaper = 1 - smoothstep01(moabFoothillEnd + 95, moabFoothillEnd + 215, rFromC);
    const foothillT = smoothstep01(moabFoothillStart, moabFoothillEnd, rFromC) * outerTaper;
    const nx = wx * 0.0068, nz = wz * 0.0068;
    // Winding dry canyon arroyo washes carved smoothly between terraced sandstone benches
    const arroyo = Math.abs(Math.sin(nx * 1.45 + Math.cos(nz * 1.15) * 1.65 + 0.4));
    const washMask = smoothstep01(0.14, 0.58, arroyo);
    const swell1 = 0.5 + 0.5 * Math.sin(nx * 2.1 - nz * 1.3 + 0.8) * Math.cos(nz * 1.7 + nx * 0.9);
    const swell2 = 0.5 + 0.5 * Math.sin(wx * 0.017 + wz * 0.013 + 1.4) * Math.cos(wx * 0.011 - wz * 0.019);
    const floorRipple = 0.16 + 0.34 * swell2 + 0.18 * (0.5 + 0.5 * Math.sin(wx * 0.041 - wz * 0.037 + 0.6));
    const rawH = (swell1 * 5.8 + swell2 * 2.6) * (washMask * (1 - foothillT * 0.45) + foothillT * 0.45);
    // Terraced sandstone bench steps (horizontal Navajo/Sedona bedding ledges) + foothill apron rise
    const stepSize = 2.15;
    const st = rawH / stepSize;
    const stFloor = Math.floor(st);
    const terraced = (stFloor + smoothstep01(0.28, 0.72, st - stFloor)) * stepSize;
    const foothillRise = foothillT * (2.4 + swell1 * 4.8 + swell2 * 2.4);
    const yOff = ((terraced + floorRipple) * outerTaper + foothillRise) * corridorFade;
    return { yOff, washMask, corridorFade, terraced, foothillT, dTrack };
  };
  const moabValleySurfaceY = (wx, wz) => groundY - 0.02 + moabValleySample(wx, wz).yOff;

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
  // Keep the eight original horizon seed draws independent of mesh detail.
  const landscapeSeeds = Array.from({length:8},()=>Math.floor(rand()*4294967296));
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

  // ---------------------------------------------- fast XZ-binned terrain height sampling (v2)
  const APRON_COS = Math.cos((20 * Math.PI) / 180);
  const groundHit = (() => {
    if (!props) return () => null;
    const verts = track.verts, tris = track.tris;
    const triCount = tris.length / 3;
    const vcount = verts.length / 3;
    const hasApron = vcount >= n * 12 + 4;
    const physKerbStart = hasApron ? n * 12 : n * 4;
    const physKerbEnd = hasApron ? vcount - 4 : vcount;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < verts.length; i += 3) {
      const vx = verts[i], vz = verts[i + 2];
      if (vx < minX) minX = vx;
      if (vx > maxX) maxX = vx;
      if (vz < minZ) minZ = vz;
      if (vz > maxZ) maxZ = vz;
    }
    const GRID = 32;
    const invSpanX = GRID / Math.max(1e-3, maxX - minX);
    const invSpanZ = GRID / Math.max(1e-3, maxZ - minZ);
    const cells = Array.from({ length: GRID * GRID }, () => []);
    for (let t = 0; t < triCount; t++) {
      const v0 = tris[t * 3], v1 = tris[t * 3 + 1], v2 = tris[t * 3 + 2];
      if (
        (v0 >= physKerbStart && v0 < physKerbEnd) ||
        (v1 >= physKerbStart && v1 < physKerbEnd) ||
        (v2 >= physKerbStart && v2 < physKerbEnd)
      ) continue;
      const i0 = v0 * 3, i1 = v1 * 3, i2 = v2 * 3;
      const ax = verts[i0], az = verts[i0 + 2];
      const bx = verts[i1], bz = verts[i1 + 2];
      const cx2 = verts[i2], cz2 = verts[i2 + 2];
      const x0 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.min(ax, bx, cx2) - minX) * invSpanX)));
      const x1 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.max(ax, bx, cx2) - minX) * invSpanX)));
      const z0 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.min(az, bz, cz2) - minZ) * invSpanZ)));
      const z1 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.max(az, bz, cz2) - minZ) * invSpanZ)));
      for (let gz = z0; gz <= z1; gz++) {
        const row = gz * GRID;
        for (let gx = x0; gx <= x1; gx++) cells[row + gx].push(t);
      }
    }
    return (x, z) => {
      const gx = Math.floor((x - minX) * invSpanX);
      const gz = Math.floor((z - minZ) * invSpanZ);
      if (gx < 0 || gx >= GRID || gz < 0 || gz >= GRID) return null;
      const list = cells[gz * GRID + gx];
      let bestY = -Infinity, bestNy = 1, slopeX = 0, slopeZ = 0;
      for (let k = 0; k < list.length; k++) {
        const t = list[k];
        const i0 = tris[t * 3] * 3, i1 = tris[t * 3 + 1] * 3, i2 = tris[t * 3 + 2] * 3;
        const ax = verts[i0], ay = verts[i0 + 1], az = verts[i0 + 2];
        const bx = verts[i1], by = verts[i1 + 1], bz = verts[i1 + 2];
        const cx2 = verts[i2], cy2 = verts[i2 + 1], cz2 = verts[i2 + 2];
        const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
        const e2x = cx2 - ax, e2y = cy2 - ay, e2z = cz2 - az;
        const det = e1x * e2z - e1z * e2x;
        if (Math.abs(det) < 1e-9) continue;
        const dx = x - ax, dz = z - az;
        const u = (dx * e2z - dz * e2x) / det;
        if (u < -1e-6 || u > 1 + 1e-6) continue;
        const v = (e1x * dz - e1z * dx) / det;
        if (v < -1e-6 || u + v > 1 + 1e-6) continue;
        const y = ay + u * e1y + v * e2y;
        if (y > bestY) {
          bestY = y;
          const nx = e1y * e2z - e1z * e2y;
          const ny = e1z * e2x - e1x * e2z;
          const nz = e1x * e2y - e1y * e2x;
          bestNy = Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1);
          slopeX = -nx / ny;
          slopeZ = -nz / ny;
        }
      }
      return bestY > -Infinity ? { point: { y: bestY }, face: { normal: { y: bestNy } }, slopeX, slopeZ } : null;
    };
  })();

  // ------------------------------------------- curvature + corner zones
  const kappa = smoothedCurvature(track);
  const guide = circuitGuide(track, kappa);
  const zones = (() => {
    let a = 0;
    while (a < n && Math.abs(kappa[a]) > KERB_KAPPA) a++;
    if (a >= n) return [];
    const out = [];
    let runStart = -1;
    for (let s = 1; s <= n; s++) {
      const inz = s < n && Math.abs(kappa[(a + s) % n]) > KERB_KAPPA;
      if (inz && runStart < 0) runStart = s;
      else if (!inz && runStart >= 0) {
        let peak = 0, peakIdx = (a + runStart) % n;
        for (let k = runStart; k < s; k++) {
          const ii = (a + k) % n;
          if (Math.abs(kappa[ii]) > peak) { peak = Math.abs(kappa[ii]); peakIdx = ii; }
        }
        out.push({ start: (a + runStart) % n, len: s - runStart, peak, peakIdx });
        runStart = -1;
      }
    }
    out.sort((p, q) => q.peak - p.peak);
    return out;
  })();

  const clearOfTrack = (p, extraMargin = 7.0) => {
    const px = p.x, pz = p.z;
    for (let k = 0; k < trackHalfN; k++) {
      const dx = px - trackFlatX[k], dz = pz - trackFlatZ[k];
      const r = trackFlatHW[k] + extraMargin;
      if (dx * dx + dz * dz < r * r) return false;
    }
    return true;
  };

  const clearOfProps = (p, margin = 2.0) => {
    if (!props) return true;
    for (let i = 0; i < props.length; i++) {
      const pr = props[i];
      const dx = p.x - pr.pos[0], dz = p.z - pr.pos[2];
      const r = Math.hypot(pr.half[0], pr.half[2]) + margin;
      if (dx * dx + dz * dz < r * r) return false;
    }
    return true;
  };

  const buildingFootprints = [];
  const clearOfBuildings = (p, margin = 0) =>
    !buildingFootprints.some((fp) => {
      const dx = p.x - fp.x, dz = p.z - fp.z;
      const rr = fp.r + margin;
      return dx * dx + dz * dz < rr * rr;
    });

  // Shared architectural PBR materials (weathered poured concrete + Sobel normal + world atmosphere)
  const wireAtmo = (mat, key, cloudStrength = 0.60) => {
    mat.customProgramCacheKey = () => key;
    mat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere?.(shader, {
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: false,
        cloudStrength,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      });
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
    color: 0x151a22, roughness: 0.42, metalness: 0.55, envMapIntensity: 1.1,
  }), "ApexDarkRoof2026_v1");
  const venue = club ? "FALCON PARK" : ridge ? "COPPER RIDGE"
    : circuit === 0x5cfd08055b56a1e8n ? "SUMMIT CREST" : "TIME TRIAL";
  const sponsorTex = sponsorBannerTexture(venue);
  const sponsorMat = wireAtmo(new THREE.MeshStandardMaterial({
    map: sponsorTex, roughness: 0.62, metalness: 0.04, side: THREE.DoubleSide,
  }), "ApexSponsor2026_v1");

  // ------------------------------------------- Modern Stadium Grandstands + Sponsor Boards
  const flagSites = [];
  let pitWindsockSite = null;
  const FLAG_PALETTE = [
    0xdc2824, 0xf2f5f8, 0x1e58b8, 0xf4a81e, 0x16a85a, 0xe85a1c, 0x18a4b8, 0xd42244,
  ];
  let mainStandOut = 1;
  let mainStraightLen = 40;
  {
    const STEP_H = 0.49, STEP_D = 1.06;
    const standDefs = [];
    const tryStand = (i0, out, L, tiers, dist, isMain = false) => {
      const f = frame(i0);
      const th = f.t.clone().setY(0).normalize();
      const sh = new THREE.Vector3().crossVectors(upY, th).normalize();
      const base = f.c.clone().addScaledVector(sh, out * dist);
      base.y = groundY;
      const depth = tiers * STEP_D + 3.2;
      for (const [dl, dd] of [
        [0, 0], [-L / 2, 0], [L / 2, 0],
        [-L / 2, depth], [L / 2, depth], [0, depth],
      ]) {
        const p = base.clone().addScaledVector(th, dl).addScaledVector(sh, out * dd);
        if (!clearOfTrack(p, 7.2)) return false;
      }
      const hit = groundHit(base.x, base.z);
      if (hit) {
        if (Math.abs(hit.face.normal.y) < APRON_COS) return false;
        base.y = hit.point.y;
      }
      if(isMain)base.y=Math.max(base.y, f.c.y-.73);
      standDefs.push({ base, th, sh, out, L, tiers, isMain });
      buildingFootprints.push({
        x: base.x + sh.x * out * depth * 0.5,
        z: base.z + sh.z * out * depth * 0.5,
        r: Math.hypot(L * 0.5, depth * 0.5) + 2.8,
      });
      return true;
    };

    let run = 1;
    while (run < 16 && Math.abs(kappa[run % n]) < 0.008 && Math.abs(kappa[(n - run) % n]) < 0.008) run++;
    mainStraightLen = Math.max(32, Math.min(72, run * 2 * 2.5 * 0.8));
    const d0 = track.width[0] * 0.5 + 11.5;
    if (tryStand(0, 1, mainStraightLen, 8, d0, true)) {
      mainStandOut = 1;
    } else if (tryStand(0, -1, mainStraightLen, 8, d0, true)) {
      mainStandOut = -1;
    }
    let small = 0;
    for (const z of zones) {
      if (small >= 3) break;
      if (z.len < 4) continue;
      if (tryStand(z.peakIdx, -insideSign(z.peakIdx), 18, 4, track.width[z.peakIdx] * 0.5 + 15.5, false)) {
        small++;
      }
    }

    if (standDefs.length) {
      const standLedMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        color: 0x161b22,
        emissive: 0xfff1d6,
        emissiveIntensity: 0.72,
        roughness: 0.25,
        metalness: 0.1,
      }), 0.72);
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

      for (const sd of standDefs) {
        const { base, th, sh, out, L, tiers, isMain } = sd;
        const { q } = buildingBasis(th, sh, out);
        const sg = new THREE.Group();
        sg.position.copy(base);
        sg.quaternion.copy(q);

        const depth = tiers * STEP_D;
        const topTierY = tiers * STEP_H;

        // Ground-hugging foundation plinth with deep slope-probed skirt & baked base contact AO
        // so grandstands on sloped terrain (especially far Moab corner stands) never appear perched/floating
        let minFootY = base.y;
        const { rightAlong: stRight, fwdOut: stOut } = buildingBasis(th, sh, out);
        for (const [dl, dd] of [
          [-L * 0.5, 0], [0, 0], [L * 0.5, 0],
          [-L * 0.5, depth + 1.0], [0, depth + 1.0], [L * 0.5, depth + 1.0],
        ]) {
          const fx = base.x + stRight.x * dl + stOut.x * dd;
          const fz = base.z + stRight.z * dl + stOut.z * dd;
          const fh = groundHit(fx, fz);
          const fy = fh ? fh.point.y : (biome === "moab" ? moabValleySurfaceY(fx, fz) : groundY);
          if (fy < minFootY) minFootY = fy;
        }
        const skirtDepth = Math.min(14.0, Math.max(3.6, base.y - minFootY + 1.5));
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

        // Solid back concourse wall (darkest tucked under rear canopy soffit) + architectural side wing-walls
        const backH = topTierY + 2.3;
        const backWall = new THREE.Mesh(makeAoBoxGeo(0.76, 0.52, 0.84, 0.96), archConcreteAoMat);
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

        seatCrowd(sg, L, tiers, STEP_H, STEP_D, seed ^ Math.round(base.x * 200), windUniform, isMain);

        // Register rooftop racing pennants atop the grandstand rear tension masts
        {
          const { rightAlong: sRight, fwdOut: sOut } = buildingBasis(th, sh, out);
          const flagStep = isMain ? 1 : Math.max(1, Math.floor(bays / 2));
          for (let b = 0; b <= bays; b += flagStep) {
            const mx = -L * 0.5 + (b / bays) * L;
            const fp = base.clone()
              .addScaledVector(sRight, mx)
              .addScaledVector(sOut, mastZ)
              .addScaledVector(upY, mastTopY - 0.15);
            flagSites.push({
              p: fp,
              poleH: 2.85,
              scale: isMain ? 1.12 : 0.92,
              colorHex: FLAG_PALETTE[(flagSites.length + (isMain ? 0 : 2)) % FLAG_PALETTE.length],
            });
          }
        }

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
  {
    const pitOut = -mainStandOut;
    const f0 = frame(0);
    const th0 = f0.t.clone().setY(0).normalize();
    const sh0 = new THREE.Vector3().crossVectors(upY, th0).normalize();
    const pitL = Math.max(30, Math.min(62, mainStraightLen * 0.92));
    const pitDepth = 12.5;
    const pitDist = track.width[0] * 0.5 + 12.2;

    const tryPit = (sideOut) => {
      const base = f0.c.clone().addScaledVector(sh0, sideOut * pitDist);
      base.y = groundY;
      for (const [dl, dd] of [
        [0, 0], [-pitL / 2, 0], [pitL / 2, 0],
        [-pitL / 2, pitDepth], [pitL / 2, pitDepth], [0, pitDepth],
      ]) {
        const p = base.clone().addScaledVector(th0, dl).addScaledVector(sh0, sideOut * dd);
        if (!clearOfTrack(p, 7.2) || !clearOfBuildings(p, 2.0)) return null;
      }
      const hit = groundHit(base.x, base.z);
      if (hit) {
        if (Math.abs(hit.face.normal.y) < APRON_COS) return null;
        base.y = hit.point.y;
      }
      // The terrain apron is lower than the straight. Keep the garage floor
      // above the shoulder and embed the plinth in the slope.
      base.y = Math.max(base.y, f0.c.y - .38);
      return { base, sideOut };
    };

    const pitPlacement = tryPit(pitOut) || tryPit(-pitOut);
    if (pitPlacement) {
      const { base, sideOut } = pitPlacement;
      const { q } = buildingBasis(th0, sh0, sideOut);
      buildingFootprints.push({
        x: base.x + sh0.x * sideOut * pitDepth * 0.5,
        z: base.z + sh0.z * sideOut * pitDepth * 0.5,
        r: Math.hypot(pitL * 0.5, pitDepth * 0.5) + 4.5,
      });

      const pg = new THREE.Group();
      pg.name = "Team garages and race control";
      pg.position.copy(base);
      pg.quaternion.copy(q);

      const boxGeo = new THREE.BoxGeometry(1, 1, 1);
      const garageH = 4.2;
      const hospH = 3.6;
      const totalH = garageH + hospH;

      // Ground-hugging concrete pit-apron foundation slab with overhang & slope contact AO
      const slab = new THREE.Mesh(makeAoBoxGeo(0.58, 0.92, 0.98, 0.70), archConcreteAoMat);
      slab.scale.set(pitL + 2.5, 2.6, pitDepth + 7.2);
      slab.position.set(0, -1.28, pitDepth * 0.5 - 2.65);
      pg.add(slab);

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
      }), 2.35);

      const bayCount = Math.max(4, Math.min(8, Math.round(pitL / 7.5)));
      const bayW = pitL / bayCount;
      for (let b = 0; b <= bayCount; b++) {
        const bx = -pitL * 0.5 + b * bayW;
        // Heavy architectural charcoal steel bay column
        const col = new THREE.Mesh(boxGeo, archSteelMat);
        col.scale.set(0.62, garageH + 0.2, 1.8);
        col.position.set(bx, garageH * 0.5, 0.9);
        pg.add(col);

      }
      paddock(pg, bayCount, pitL, garageH, venue, garageLedMat);

      // First-floor mezzanine fascia deck + sponsor strip along pit lane
      const mezDeck = new THREE.Mesh(boxGeo, archSteelMat);
      mezDeck.scale.set(pitL + 1.2, 0.62, pitDepth + 0.8);
      mezDeck.position.set(0, garageH + 0.31, pitDepth * 0.5);
      pg.add(mezDeck);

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
      }), 1.45);

      const hospCore = new THREE.Mesh(boxGeo, [
        archSteelMat, archSteelMat, darkRoofMat, archSteelMat, archSteelMat, hospGlassMat,
      ]);
      hospCore.scale.set(pitL - 0.4, hospH, pitDepth - 1.2);
      hospCore.position.set(0, garageH + 0.62 + hospH * 0.5, pitDepth * 0.5 + 0.4);
      pg.add(hospCore);

      // 3D VIP hospitality glass curtain-wall mullions + warm interior lounge glow panels
      const vipGlowMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        color: 0x2a1f14,
        emissive: 0xffcd88,
        emissiveIntensity: 1.45,
        roughness: 0.28,
        metalness: 0.05,
      }), 1.45);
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

      // Sweeping cantilevered aerodynamic roof canopy with a thin red LED architectural edge
      const canopyY = totalH + 0.82;
      const canopy = new THREE.Mesh(boxGeo, darkRoofMat);
      canopy.scale.set(pitL + 4.4, 0.36, pitDepth + 4.8);
      canopy.position.set(0, canopyY, pitDepth * 0.5 - 1.4);
      pg.add(canopy);

      const canopyAccentMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        color: 0x0c2428,
        emissive: 0xee3121,
        emissiveIntensity: 0.88,
        roughness: 0.25,
      }), 0.88);
      const canopyLed = new THREE.Mesh(boxGeo, canopyAccentMat);
      canopyLed.scale.set(pitL + 4.44, 0.12, 0.12);
      canopyLed.position.set(0, canopyY - 0.04, -3.835);
      pg.add(canopyLed);

      // Low pit-wall sponsor barrier in front of garage apron (set safely back from road)
      const pwGeo = new THREE.PlaneGeometry(pitL, 0.92);
      const pwUv = pwGeo.attributes.uv;
      const pwRep = Math.max(1, Math.round(pitL / 20));
      for (let u = 0; u < pwUv.count; u++) pwUv.setX(u, pwUv.getX(u) * pwRep);
      const pwBoard = new THREE.Mesh(pwGeo, sponsorMat);
      pwBoard.position.set(0, 0.58, -6.299);
      pwBoard.rotation.y = Math.PI;
      pg.add(pwBoard);

      // ---- Vertical timing pylon next to the pit complex (track-clearance verified)
      const { rightAlong, fwdOut } = buildingBasis(th0, sh0, sideOut);

      // Register pit-roof racing flags along the cantilevered roof canopy
      {
        const roofFlags = Math.max(5, Math.min(9, Math.round(pitL / 7.5)));
        for (let fIdx = 0; fIdx < roofFlags; fIdx++) {
          const rx = -pitL * 0.45 + (fIdx / Math.max(1, roofFlags - 1)) * pitL * 0.90;
          const fp = base.clone()
            .addScaledVector(rightAlong, rx)
            .addScaledVector(fwdOut, -3.1)
            .addScaledVector(upY, canopyY + 0.14);
          flagSites.push({
            p: fp,
            poleH: 2.55,
            scale: 0.98,
            colorHex: FLAG_PALETTE[(fIdx + 1) % FLAG_PALETTE.length],
          });
        }
        // Place pit-lane windsock near pit exit (+th0 downstream end of pit complex)
        for (const wsLat of [-2.4, 1.4, 4.0]) {
          const wp = base.clone()
            .addScaledVector(th0, pitL * 0.5 + 3.2)
            .addScaledVector(sh0, sideOut * wsLat);
          if (!clearOfTrack(wp, 5.2)) continue;
          const hit = groundHit(wp.x, wp.z);
          wp.y = hit ? hit.point.y : base.y;
          pitWindsockSite = { p: wp, yaw: Math.atan2(th0.x, th0.z) };
          break;
        }
      }
      let towerX = pitL * 0.5 + 3.0;
      let towerZ = 1.6;
      const towerWorldA = base.clone().addScaledVector(rightAlong, towerX).addScaledVector(fwdOut, towerZ);
      if (!clearOfTrack(towerWorldA, 7.2)) {
        const altX = -pitL * 0.5 - 3.0;
        const towerWorldB = base.clone().addScaledVector(rightAlong, altX).addScaledVector(fwdOut, towerZ);
        if (clearOfTrack(towerWorldB, 7.2)) {
          towerX = altX;
        } else {
          towerX = pitL * 0.32;
          towerZ = pitDepth + 2.1;
        }
      }
      const towerWorldFinal = base.clone().addScaledVector(rightAlong, towerX).addScaledVector(fwdOut, towerZ);
      buildingFootprints.push({ x: towerWorldFinal.x, z: towerWorldFinal.z, r: 3.4 });

      const towerH = 16.4;
      const towerBase = new THREE.Mesh(makeAoBoxGeo(0.60, 0.96, 0.96, 0.86), archConcreteAoMat);
      towerBase.scale.set(3.2, 2.8, 2.8);
      towerBase.position.set(towerX, 0.2, towerZ);
      pg.add(towerBase);

      const towerBody = new THREE.Mesh(boxGeo, archSteelMat);
      towerBody.scale.set(2.45, towerH, 1.45);
      towerBody.position.set(towerX, towerH * 0.5 + 0.5, towerZ);
      pg.add(towerBody);

      // Tapered architectural rooftop antenna fin + red beacon crown
      const towerCap = new THREE.Mesh(boxGeo, archSteelLightMat);
      towerCap.scale.set(2.65, 0.42, 1.65);
      towerCap.position.set(towerX, towerH + 0.65, towerZ);
      pg.add(towerCap);

      const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.10, 3.6, 8), archSteelLightMat);
      spire.position.set(towerX, towerH + 2.55, towerZ);
      pg.add(spire);

      // 3-sided luminous circuit information screens (visible from all approaches)
      const ttTex = timingTowerTexture(track, guide);
      const ttMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        map: ttTex,
        emissiveMap: ttTex,
        emissive: 0xffffff,
        emissiveIntensity: 0.78,
        roughness: 0.28,
        metalness: 0.1,
      }), 0.78);
      const screenGeo = new THREE.PlaneGeometry(2.15, 11.4);
      const screenFront = new THREE.Mesh(screenGeo, ttMat);
      screenFront.position.set(towerX, 9.6, towerZ - 0.74);
      screenFront.rotation.y = Math.PI; // face track (-Z)
      pg.add(screenFront);

      const screenSideGeo = new THREE.PlaneGeometry(1.24, 11.4);
      const screenLeft = new THREE.Mesh(screenSideGeo, ttMat);
      screenLeft.position.set(towerX - 1.24, 9.6, towerZ);
      screenLeft.rotation.y = -Math.PI / 2;
      pg.add(screenLeft);

      const screenRight = new THREE.Mesh(screenSideGeo, ttMat);
      screenRight.position.set(towerX + 1.24, 9.6, towerZ);
      screenRight.rotation.y = Math.PI / 2;
      pg.add(screenRight);

      // Pulsing telemetry LED strips framing the timing tower edges
      const ttPulseMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        color: 0x0a1c20,
        emissive: 0xe53426,
        emissiveIntensity: 0.95,
        roughness: 0.2,
      }), 0.95);
      timingPulseMats.push(ttPulseMat);
      for (const sx of [-1.24, 1.24]) {
        const edgeLed = new THREE.Mesh(boxGeo, ttPulseMat);
        edgeLed.scale.set(0.08, towerH - 1.6, 0.12);
        edgeLed.position.set(towerX + sx, towerH * 0.5 + 0.6, towerZ - 0.73);
        pg.add(edgeLed);
      }

      batchArchitecture(pg);
      group.add(pg);
    }
  }

  // ------------------------------------------- Trackside Stadium Floodlight Masts (12–14 towers)
  {
    const mastCount = Math.max(16, Math.round(n / 24));
    const mastSites = [];
    for (let k = 0; k < mastCount; k++) {
      const idx = Math.floor((n * (k + 0.25)) / mastCount) % n;
      const f = frame(idx);
      const prefSide = k % 2 === 0 ? -insideSign(idx) : insideSign(idx);
      let placed = null;
      for (const sgn of [prefSide, -prefSide]) {
        for (const extra of [12.5, 16.5]) {
          const p = f.c.clone().addScaledVector(f.side, sgn * (track.width[idx] * 0.5 + extra));
          p.y = groundY;
          if (!clearOfTrack(p, 8.2) || !clearOfBuildings(p, 3.0) || !clearOfProps(p, 2.2)) continue;
          const hit = groundHit(p.x, p.z);
          if (hit) {
            if (Math.abs(hit.face.normal.y) < APRON_COS) continue;
            p.y = hit.point.y;
          }
          // Face inward toward the track centerline
          const toTrack = f.c.clone().sub(p).setY(0).normalize();
          placed = { p, toTrack };
          break;
        }
        if (placed) break;
      }
      if (placed) {
        mastSites.push(placed);
        buildingFootprints.push({ x: placed.p.x, z: placed.p.z, r: 2.6 });
      }
    }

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
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1);
      const rightV = new THREE.Vector3();
      mastSites.forEach((st, k) => {
        rightV.crossVectors(upY, st.toTrack).normalize();
        q.setFromRotationMatrix(new THREE.Matrix4().makeBasis(rightV, upY, st.toTrack));
        m4.compose(st.p, q, one);
        masts.setMatrixAt(k, m4);
        faces.setMatrixAt(k, m4);
      });
      masts.instanceMatrix.needsUpdate = true;
      masts.computeBoundingSphere();
      faces.instanceMatrix.needsUpdate = true;
      faces.computeBoundingSphere();
      group.add(masts, faces);
    }
  }

  // ------------------------------------------- Digital FIA Grade 1 Digi-Flag Marshal Panels
  const flagModeUniform = { value: 0.0 };
  let explicitFlagMode = null;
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

    // Choose up to 8 well-spaced corners & straight sectors
    const panelIndices = [];
    for (const z of zones) {
      if (panelIndices.length >= 6) break;
      const idx = (z.start - 5 + n) % n;
      const far = panelIndices.every((pi) => {
        const d = Math.abs(idx - pi);
        return Math.min(d, n - d) > 36;
      });
      if (far) panelIndices.push(idx);
    }
    // Guarantee at least start/finish & halfway marshal posts on smooth ovals
    for (const fallback of [Math.floor(n * 0.12), Math.floor(n * 0.52), Math.floor(n * 0.78)]) {
      if (panelIndices.length >= 8) break;
      if (panelIndices.every((pi) => Math.min(Math.abs(fallback - pi), n - Math.abs(fallback - pi)) > 36)) {
        panelIndices.push(fallback);
      }
    }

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
            float diode = smoothstep(0.42, 0.20, length(gLocal));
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
    const posts = new THREE.InstancedMesh(housing,archSteelMat,panelIndices.length);
    const screens = new THREE.InstancedMesh(screenGeo,marshalMaterial,panelIndices.length);
    posts.name = "Marshal posts";
    posts.castShadow = true;
    posts.receiveShadow = true;
    screens.name = "Marshal panels";
    let count = 0;
    panelIndices.forEach(idx => {
      const f = frame(idx);
      const out = -insideSign(idx);
      const p = f.c.clone().addScaledVector(f.side, out * (track.width[idx] * 0.5 + 3.2));
      if (!clearOfProps(p, 1.2)) return;
      const hit = groundHit(p.x, p.z);
      if (props && (!hit || Math.abs(hit.face.normal.y) < APRON_COS)) return;
      if (hit) p.y = hit.point.y;
      const ahead = f.t.clone().setY(0).normalize().applyAxisAngle(upY,out*.18);
      const across = new THREE.Vector3().crossVectors(upY,ahead);
      const xf = new THREE.Matrix4().makeBasis(across,upY,ahead).setPosition(p);
      posts.setMatrixAt(count,xf);
      screens.setMatrixAt(count,xf);
      count++;

      // Place a grounded marshal-tower trackside flag pole cleanly behind the marshal post
      const fp = f.c.clone().addScaledVector(f.side, out * (track.width[idx] * 0.5 + 4.8));
      const fHit = groundHit(fp.x, fp.z);
      if (clearOfTrack(fp, 2.5) && clearOfProps(fp, 0.9) && (!props || (fHit && Math.abs(fHit.face.normal.y) >= APRON_COS))) {
        fp.y = fHit ? fHit.point.y : p.y;
        flagSites.push({
          p: fp,
          poleH: 4.35,
          scale: 0.95,
          colorHex: FLAG_PALETTE[(count + 3) % FLAG_PALETTE.length],
        });
      }
    });
    posts.count = screens.count = count;
    posts.instanceMatrix.needsUpdate = true;
    posts.computeBoundingSphere();
    screens.instanceMatrix.needsUpdate = true;
    screens.computeBoundingSphere();
    group.add(posts,screens);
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

    const flagGeo = new THREE.PlaneGeometry(1.42, 0.78, 10, 4);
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
        .replace("#include <common>", "#include <common>\nuniform float uWindTime;\nvarying vec2 vFlagUv;\nvarying float vFlagWave;")
        .replace("#include <begin_vertex>", `
          #include <begin_vertex>
          vFlagUv = uv;
          float fPhase = 0.0;
          #ifdef USE_INSTANCING
            fPhase = instanceMatrix[3][0] * 0.17 + instanceMatrix[3][2] * 0.23;
          #endif
          float fFlex = smoothstep(0.0, 0.95, uv.x);
          float w1 = sin(uv.x * 7.8 - uWindTime * 6.8 + fPhase);
          float w2 = sin(uv.x * 14.2 - uWindTime * 11.4 + uv.y * 2.6 + fPhase * 1.7) * 0.36;
          float flutter = (w1 + w2) * 0.15 * fFlex * fFlex;
          vFlagWave = w1 * fFlex;
          transformed.z += flutter;
          transformed.y += cos(uv.x * 6.4 - uWindTime * 6.8 + fPhase) * 0.048 * fFlex;
          transformed.x -= abs(flutter) * 0.16 * fFlex;
        `);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vFlagUv;\nvarying float vFlagWave;")
        .replace("#include <lights_fragment_end>", `
          #include <lights_fragment_end>
          // Sunlit cloth sheen & translucent fabric fold glow
          float clothRim = pow(1.0 - abs(dot(normalize(vViewPosition), normal)), 2.2);
          float clothCrest = 0.5 + 0.5 * vFlagWave;
          float flagSun = clamp(dot(reflectedLight.directDiffuse, vec3(0.333)) * 2.4, 0.0, 1.0);
          reflectedLight.directDiffuse += material.diffuseColor * vec3(1.12, 1.04, 0.88) * (clothRim * 0.28 + clothCrest * 0.10) * flagSun;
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
      fm4.compose(site.p, fq, fs.set(1, site.poleH, 1));
      poleMesh.setMatrixAt(idx, fm4);
      fp.copy(site.p);
      fp.y += site.poleH * 0.88 - 0.44 * site.scale;
      fm4.compose(fp, fq, fs.set(site.scale, site.scale, site.scale));
      flagMesh.setMatrixAt(idx, fm4);
      flagMesh.setColorAt(idx, fc.setHex(site.colorHex));
    });
    poleMesh.instanceMatrix.needsUpdate = true;
    poleMesh.computeBoundingSphere();
    flagMesh.instanceMatrix.needsUpdate = true;
    if (flagMesh.instanceColor) flagMesh.instanceColor.needsUpdate = true;
    flagMesh.computeBoundingSphere();
    group.add(poleMesh, flagMesh);
  }

  if (pitWindsockSite) {
    const wsGroup = new THREE.Group();
    wsGroup.name = "Pit-lane windsock";
    wsGroup.position.copy(pitWindsockSite.p);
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
          float gust = sin(uWindTime * 2.2) * 0.5 + 0.5;
          float droop = -(0.22 + 0.14 * (1.0 - gust)) * sFlex;
          float ripple = sin(sAlong * 9.5 - uWindTime * 8.4) * 0.085 * sFlex;
          float swayZ = (sin(uWindTime * 3.1 - sAlong * 5.2) * 0.14 + sin(sAlong * 13.0 - uWindTime * 11.0) * 0.045) * sFlex;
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
  }

  // ------------------------------------------- Conifers + Broadleaves + Desert Junipers & Sandstone Outcrops
  const conifers = [], broads = [], woodland = [], woodlandBroad = [];
  const moabValleySage = [];
  const tryTree = (p, scaleMin, scaleSpan, distant = false) => {
    p.y = groundY;
    if (!clearOfTrack(p, distant ? 20 : 11.8)) return;
    if (!clearOfBuildings(p, 1.5)) return;
    if (!clearOfProps(p, 2.2)) return;
    const hit = groundHit(p.x, p.z);
    if (hit) {
      if (Math.abs(hit.face.normal.y) < APRON_COS) return;
      p.y = hit.point.y;
    }
    const baseScale = scaleMin + rand() * scaleSpan;
    const isDesert = biome === "moab" || ridge;
    const entry = isDesert
      ? {
          p,
          slopeX: hit?.slopeX ?? 0, slopeZ: hit?.slopeZ ?? 0,
          scale: baseScale * (0.46 + rand() * 0.32),
          stretchY: 0.52 + rand() * 0.20,
          rot: rand() * Math.PI * 2,
          leanX: (rand() - 0.5) * 0.18,
          leanZ: (rand() - 0.5) * 0.18,
        }
      : {
          p,
          slopeX: hit?.slopeX ?? 0, slopeZ: hit?.slopeZ ?? 0,
          scale: baseScale,
          stretchY: 0.92 + rand() * 0.28,
          rot: rand() * Math.PI * 2,
          leanX: (rand() - 0.5) * 0.08,
          leanZ: (rand() - 0.5) * 0.08,
        };
    if (isDesert) {
      // Moab/Sedona: route 85% to stunted gnarled wide desert junipers/pinyons (NO tall Alpine Norway spruces!)
      const isJuniper = rand() < 0.85;
      if (distant) (isJuniper ? woodlandBroad : woodland).push(entry);
      else (isJuniper ? broads : conifers).push(entry);
    } else if (distant) {
      woodland.push(entry);
    } else {
      (rand() < (club ? .46 : .74) ? conifers : broads).push(entry);
    }
  };

  // Near-track woodland belt (double density on Eifel hillsides; 50% sparser in Moab desert)
  const nearStepMax = club ? 2 : 3;
  const nearStepBase = club ? 1 : 2;
  for (let i = 0; i < n; i += nearStepBase + ((rand() * nearStepMax) | 0)) {
    for (const s of [-1, 1]) {
      if (rand() < (club ? 0.06 : 0.12)) continue;
      if ((biome === "moab" || ridge) && rand() < 0.50) continue;
      const f = frame(i);
      const lat = track.width[i] * 0.5 + 11.5 + rand() * 19;
      const p = f.c.clone()
        .addScaledVector(f.side, s * lat)
        .addScaledVector(f.t, (rand() - 0.5) * 5.0);
      tryTree(p, .84, .97);
    }
  }
  // Secondary deeper forest clusters for lush valley & Eifel hillside depth
  const deepStep = club ? 2 : 3;
  const deepClump = club ? 8 : 4;
  for (let i = 0; i < n; i += deepStep) {
    for (const s of [-1, 1]) {
      if (rand() < (club ? 0.05 : 0.14)) continue;
      if ((biome === "moab" || ridge) && rand() < 0.50) continue;
      const f = frame(i);
      const lat = track.width[i] * 0.5 + (club ? 22 + rand() * 68 : 32 + rand() * 32);
      for (let k = 0; k < deepClump; k++) {
        if ((biome === "moab" || ridge) && rand() < 0.50) continue;
        const p = f.c.clone()
          .addScaledVector(f.side, s * (lat + k * 4.8))
          .addScaledVector(f.t, (rand() - 0.5) * 24);
        tryTree(p, 1.08, 1.65, true);
      }
    }
  }

  // Moab/Sedona desert terracotta sandstone rock outcrops, canyon mesas & valley-floor talus scatter
  if (biome === "moab" || ridge) {
    const rockRand = groveRandom((seed ^ 0x9e3779b9) >>> 0);
    const BOULDER_COS = Math.cos((25 * Math.PI) / 180);
    const boulders = [];
    const outerCorridorRocks = [];
    const tryBoulder = (px, pz, minClear, scaleMin, scaleSpan, yAspect) => {
      const scXZ = scaleMin + rockRand() * scaleSpan;
      const scY = scXZ * (yAspect + rockRand() * 0.26);
      const sx = scXZ * (0.85 + rockRand() * 0.35);
      const sz = scXZ * (0.85 + rockRand() * 0.35);
      const rMax = Math.max(sx, sz);
      const pt = new THREE.Vector3(px, groundY, pz);
      if (!clearOfTrack(pt, minClear + rMax)) return;
      if (!clearOfBuildings(pt, 3.0 + rMax)) return;
      if (!clearOfProps(pt, 2.2 + rMax)) return;
      const hit = groundHit(px, pz);
      if (!hit) {
        // Beyond track apron in outer Moab mid-ground: seat onto valley floor as talus boulder
        if (outerCorridorRocks.length < 120) {
          const cY = moabValleySurfaceY(px, pz);
          const minPerimY = Math.min(
            cY,
            moabValleySurfaceY(px + sx * 0.85, pz),
            moabValleySurfaceY(px - sx * 0.85, pz),
            moabValleySurfaceY(px, pz + sz * 0.85),
            moabValleySurfaceY(px, pz - sz * 0.85),
          );
          pt.y = Math.min(cY - scY * 0.26, minPerimY - scY * 0.12);
          outerCorridorRocks.push({
            p: pt,
            rot: rockRand() * Math.PI * 2,
            tiltX: (rockRand() - 0.5) * 0.10,
            tiltZ: (rockRand() - 0.5) * 0.10,
            sx,
            sy: scY,
            sz,
            hue: rockRand(),
          });
        }
        return;
      }
      if (Math.abs(hit.face.normal.y) < BOULDER_COS) return;
      const centerY = hit.point.y;
      let minTerrY = centerY;
      // Sample center + 4 cardinal + 4 diagonal perimeter probes so the ENTIRE boulder base perimeter is strictly buried!
      const probes = [
        [px + sx * 0.85, pz],
        [px - sx * 0.85, pz],
        [px, pz + sz * 0.85],
        [px, pz - sz * 0.85],
        [px + rMax * 0.65, pz + rMax * 0.65],
        [px - rMax * 0.65, pz + rMax * 0.65],
        [px + rMax * 0.65, pz - rMax * 0.65],
        [px - rMax * 0.65, pz - rMax * 0.65],
      ];
      for (let pi = 0; pi < probes.length; pi++) {
        const ph = groundHit(probes[pi][0], probes[pi][1]);
        if (!ph) return;
        if (ph.point.y < minTerrY) minTerrY = ph.point.y;
      }
      if (centerY - minTerrY > scY * 0.62) return;
      pt.y = Math.min(centerY - scY * 0.28, minTerrY - scY * 0.14);
      boulders.push({
        p: pt,
        rot: rockRand() * Math.PI * 2,
        tiltX: THREE.MathUtils.clamp(-hit.slopeZ * 0.38, -0.16, 0.16) + (rockRand() - 0.5) * 0.05,
        tiltZ: THREE.MathUtils.clamp(hit.slopeX * 0.38, -0.16, 0.16) + (rockRand() - 0.5) * 0.05,
        sx,
        sy: scY,
        sz,
        hue: rockRand(),
      });
    };
    for (let i = 0; i < n; i += 2) {
      for (const s of [-1, 1]) {
        if (rockRand() < 0.38) continue;
        const f = frame(i);
        const lat = track.width[i] * 0.5 + 10.2 + rockRand() * 44;
        const baseP = f.c.clone()
          .addScaledVector(f.side, s * lat)
          .addScaledVector(f.t, (rockRand() - 0.5) * 9.0);
        // Primary boulder + 1-2 smaller companion talus rocks
        tryBoulder(baseP.x, baseP.z, 9.6, 0.95, 2.05, 0.56);
        const companions = 1 + ((rockRand() * 2) | 0);
        for (let c = 0; c < companions; c++) {
          const ang = rockRand() * Math.PI * 2;
          const dist = 1.4 + rockRand() * 3.8;
          tryBoulder(baseP.x + Math.cos(ang) * dist, baseP.z + Math.sin(ang) * dist, 9.4, 0.55, 1.15, 0.52);
        }
        // Hero stratified sandstone slab outcrop on outer canyon hillsides
        if (rockRand() < 0.28) {
          const hLat = track.width[i] * 0.5 + 24 + rockRand() * 54;
          const hp = f.c.clone().addScaledVector(f.side, s * hLat).addScaledVector(f.t, (rockRand() - 0.5) * 16.0);
          tryBoulder(hp.x, hp.z, 14.5, 2.4, 3.0, 0.58);
        }
      }
    }

    // 24 sculpted multi-scale red-sandstone boulder clusters grounded cleanly along Moab near-track verges
    // (guaranteed foreground visual presence along straightaway, Turn-1 bend & full circuit lap)
    {
      const vergeStations = [
        22, 42, 64, 88, 114, 138, 162, 184, 206, 232, 258,
        340, 460, 580, 700, 820, 940, 1060, 1180, 1300, 1420, 1520, 1590, 1635,
      ];
      let placedClusters = 0;
      for (let vi = 0; vi < vergeStations.length && placedClusters < 25; vi++) {
        const stIdx = vergeStations[vi] % n;
        const f = frame(stIdx);
        const prefSide = vi % 2 === 0 ? -1 : 1;
        let clusterPlaced = false;
        for (const sgn of [prefSide, -prefSide]) {
          for (const extraLat of [5.4, 7.2, 10.6]) {
            const beforeCount = boulders.length;
            const lat = track.width[stIdx] * 0.5 + extraLat + rockRand() * 1.4;
            const bp = f.c.clone()
              .addScaledVector(f.side, sgn * lat)
              .addScaledVector(f.t, (rockRand() - 0.5) * 4.5);
            tryBoulder(bp.x, bp.z, 3.8, 0.78, 0.72, 0.54);
            if (boulders.length > beforeCount) {
              // Anchor 2-3 companion red-sandstone rocks tightly around the hero boulder
              const compCount = 2 + (vi % 2);
              for (let c = 0; c < compCount; c++) {
                const ang = (c / compCount) * Math.PI * 2 + rockRand() * 1.1;
                const dist = 0.85 + rockRand() * 1.35;
                tryBoulder(
                  bp.x + Math.cos(ang) * dist,
                  bp.z + Math.sin(ang) * dist,
                  3.5,
                  0.38,
                  0.46,
                  0.50,
                );
              }
              placedClusters++;
              clusterPlaced = true;
              break;
            }
          }
          if (clusterPlaced) break;
        }
      }
    }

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

    // Moab valley-floor mesa/butte & canyon-floor scatter pass spanning out into the GIS mesa foothills:
    // 78 large terraced flat-topped terracotta sandstone buttes/slabs + 240 companion talus boulders + valley junipers/sage!
    const valleyRand = groveRandom((seed ^ 0x7f4a7c15) >>> 0);
    const sampleMoabGround = (px, pz) => {
      const vY = moabValleySurfaceY(px, pz);
      const h = groundHit(px, pz);
      return h ? Math.min(h.point.y, vY) : vY;
    };
    const mesas = [];
    const mesaMinR = 44, mesaMaxR = Math.max(380, maxR + gisRInOffset + 25);
    for (let attempt = 0; attempt < 1350 && mesas.length < 78; attempt++) {
      const ang = valleyRand() * Math.PI * 2;
      const rad = Math.sqrt(mesaMinR * mesaMinR + valleyRand() * (mesaMaxR * mesaMaxR - mesaMinR * mesaMinR));
      const px = cx + Math.cos(ang) * rad;
      const pz = cz + Math.sin(ang) * rad;
      const scXZ = 6.0 + valleyRand() * 11.5;
      const scY = 3.5 + valleyRand() * 8.2;
      const sx = scXZ * (0.82 + valleyRand() * 0.36);
      const sz = scXZ * (0.82 + valleyRand() * 0.36);
      const rMax = Math.max(sx, sz);
      const pt = new THREE.Vector3(px, groundY, pz);
      if (!clearOfTrack(pt, 20 + rMax)) continue;
      if (!clearOfBuildings(pt, 6 + rMax)) continue;
      if (!clearOfProps(pt, 4 + rMax)) continue;
      let overlap = false;
      for (let mi = 0; mi < mesas.length; mi++) {
        const om = mesas[mi];
        const minSep = (rMax + om.rMax) * 0.85;
        const dx = px - om.p.x, dz = pz - om.p.z;
        if (dx * dx + dz * dz < minSep * minSep) { overlap = true; break; }
      }
      if (overlap) continue;
      const cY = sampleMoabGround(px, pz);
      const minPerimY = Math.min(
        cY,
        sampleMoabGround(px + sx * 0.85, pz),
        sampleMoabGround(px - sx * 0.85, pz),
        sampleMoabGround(px, pz + sz * 0.85),
        sampleMoabGround(px, pz - sz * 0.85),
      );
      pt.y = Math.min(cY - scY * 0.20, minPerimY - scY * 0.10);
      mesas.push({
        p: pt,
        rMax,
        rot: valleyRand() * Math.PI * 2,
        tiltX: (valleyRand() - 0.5) * 0.05,
        tiltZ: (valleyRand() - 0.5) * 0.05,
        sx,
        sy: scY,
        sz,
        hue: valleyRand(),
      });
    }

    const talusBoulders = outerCorridorRocks;
    for (let attempt = 0; attempt < 1100 && talusBoulders.length < 280; attempt++) {
      let px, pz;
      if (mesas.length && valleyRand() < 0.66) {
        const host = mesas[Math.floor(valleyRand() * mesas.length)];
        const ang = valleyRand() * Math.PI * 2;
        const dist = host.rMax * (0.95 + valleyRand() * 1.35) + 1.5;
        px = host.p.x + Math.cos(ang) * dist;
        pz = host.p.z + Math.sin(ang) * dist;
      } else {
        const ang = valleyRand() * Math.PI * 2;
        const rad = Math.sqrt(mesaMinR * mesaMinR + valleyRand() * (mesaMaxR * mesaMaxR - mesaMinR * mesaMinR));
        px = cx + Math.cos(ang) * rad;
        pz = cz + Math.sin(ang) * rad;
      }
      const scXZ = 1.4 + valleyRand() * 3.4;
      const scY = 0.85 + valleyRand() * 1.95;
      const sx = scXZ * (0.82 + valleyRand() * 0.36);
      const sz = scXZ * (0.82 + valleyRand() * 0.36);
      const rMax = Math.max(sx, sz);
      const pt = new THREE.Vector3(px, groundY, pz);
      if (!clearOfTrack(pt, 16 + rMax)) continue;
      if (!clearOfBuildings(pt, 4 + rMax)) continue;
      if (!clearOfProps(pt, 3 + rMax)) continue;
      const cY = sampleMoabGround(px, pz);
      const minPerimY = Math.min(
        cY,
        sampleMoabGround(px + sx * 0.85, pz),
        sampleMoabGround(px - sx * 0.85, pz),
        sampleMoabGround(px, pz + sz * 0.85),
        sampleMoabGround(px, pz - sz * 0.85),
      );
      pt.y = Math.min(cY - scY * 0.26, minPerimY - scY * 0.12);
      talusBoulders.push({
        p: pt,
        rot: valleyRand() * Math.PI * 2,
        tiltX: (valleyRand() - 0.5) * 0.10,
        tiltZ: (valleyRand() - 0.5) * 0.10,
        sx,
        sy: scY,
        sz,
        hue: valleyRand(),
      });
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

    // Valley-floor desert juniper & sagebrush clumps around mesa skirts, foothills & dry washes
    for (let attempt = 0; attempt < 720 && moabValleySage.length < 240; attempt++) {
      let px, pz;
      if (mesas.length && valleyRand() < 0.62) {
        const host = mesas[Math.floor(valleyRand() * mesas.length)];
        const ang = valleyRand() * Math.PI * 2;
        const dist = host.rMax * (1.02 + valleyRand() * 1.55) + 1.8;
        px = host.p.x + Math.cos(ang) * dist;
        pz = host.p.z + Math.sin(ang) * dist;
      } else {
        const ang = valleyRand() * Math.PI * 2;
        const rad = Math.sqrt(mesaMinR * mesaMinR + valleyRand() * (mesaMaxR * mesaMaxR - mesaMinR * mesaMinR));
        px = cx + Math.cos(ang) * rad;
        pz = cz + Math.sin(ang) * rad;
      }
      const pt = new THREE.Vector3(px, groundY, pz);
      if (!clearOfTrack(pt, 18) || !clearOfBuildings(pt, 4) || !clearOfProps(pt, 3)) continue;
      const hSurf = groundHit(px, pz);
      const surfY = hSurf ? Math.max(hSurf.point.y, moabValleySurfaceY(px, pz)) : moabValleySurfaceY(px, pz);
      if (valleyRand() < 0.44) {
        // Stunted gnarled valley-floor desert juniper tree
        pt.y = surfY - 0.18;
        woodlandBroad.push({
          p: pt,
          slopeX: 0,
          slopeZ: 0,
          scale: 0.58 + valleyRand() * 0.52,
          stretchY: 0.52 + valleyRand() * 0.24,
          rot: valleyRand() * Math.PI * 2,
          leanX: (valleyRand() - 0.5) * 0.16,
          leanZ: (valleyRand() - 0.5) * 0.16,
        });
      } else {
        // Low spreading desert sagebrush clump
        pt.y = surfY - 0.12;
        moabValleySage.push({
          p: pt,
          rot: valleyRand() * Math.PI * 2,
          scaleXZ: 1.05 + valleyRand() * 1.35,
          scaleY: 0.72 + valleyRand() * 0.95,
          tiltX: (valleyRand() - 0.5) * 0.10,
          tiltZ: (valleyRand() - 0.5) * 0.10,
          tintSeed: valleyRand(),
        });
      }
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
    alphaTest: usePhotoFoliage ? 0.34 : 0.31,
    alphaToCoverage: true,
    side: THREE.DoubleSide,
  };
  const applyFoliageShader = (mat, cacheKey, distanceFade = false) => {
    mat.customProgramCacheKey = () => cacheKey;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = windUniform;
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>\nuniform float uWindTime;${distanceFade ? "\nvarying float vUnderFade;" : ""}`,
        )
        .replace("#include <begin_vertex>", `
          #include <begin_vertex>
          #ifdef USE_INSTANCING
            float crownMask = smoothstep(0.35, 5.6, position.y);
            float phase = instanceMatrix[3][0] * 0.13 + instanceMatrix[3][2] * 0.17;
            float gust = sin(uWindTime * 1.15 + phase) * 0.075 + sin(uWindTime * 2.6 + phase * 2.1 + position.y * 0.7) * 0.025;
            transformed.x += gust * crownMask;
            transformed.z += gust * 0.55 * crownMask;
            ${distanceFade ? `
            vec3 uWorldCenter = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
            float uDist = length(cameraPosition - uWorldCenter);
            vUnderFade = 1.0 - smoothstep(155.0, 185.0, uDist);
            transformed *= mix(0.28, 1.0, vUnderFade);
            transformed.y -= (1.0 - vUnderFade) * 0.22;
            ` : ""}
          #else
            ${distanceFade ? "vUnderFade = 1.0;" : ""}
          #endif
        `);
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>${distanceFade ? "\nvarying float vUnderFade;" : ""}`,
        )
        .replace("#include <map_fragment>", `
          #include <map_fragment>
          diffuseColor.a = min(1., diffuseColor.a * (1. + .68 * smoothstep(47., 180., vViewPosition.z)));
          ${distanceFade ? "diffuseColor.a *= vUnderFade;" : ""}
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
            vec3 fSssTint = material.diffuseColor * vec3( 1.15, 1.25, 0.45 );
            // Shadow-gated & cloud-shadowed directLight.color -> warm golden backlit rim translucency
            reflectedLight.directDiffuse += material.diffuseColor * directLight.color * ( fWrapLift * RECIPROCAL_PI );
            reflectedLight.directDiffuse += fSssTint * directLight.color * ( ( 0.045 + 0.16 * fBackWrap + 0.48 * fBack ) * RECIPROCAL_PI );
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
  const leafMat = applyFoliageShader(new THREE.MeshLambertMaterial(foliageBaseOpts), "ApexFoliage2026_v3", false);
  const undergrowthMat = applyFoliageShader(new THREE.MeshLambertMaterial(foliageBaseOpts), "ApexUndergrowth2026_v1", true);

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
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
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
  plantStands(group, woodland, leafMat, barkMat, false, true, distantPalette, rand, distToTrackXZ);
  if (woodlandBroad.length) {
    plantStands(group, woodlandBroad, leafMat, barkMat, true, true, distantPalette, rand, distToTrackXZ);
  }

  // Eifel (club) dense 1,800-tree 3D hillside conifer forest carpet & skyline ridge-crest treeline
  // scattered onto the GIS DEM hill slopes (all skipShadowCast = true, packed into spatial instanced chunks)
  if (club && heroAssets?.gis?.dem) {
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
    const hRand = groveRandom((seed ^ 0x3c6ef372) >>> 0);
    const eifelHillConifers = [];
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
  plantStands(group, conifers, leafMat, barkMat, false, false, coniferPalette, rand, distToTrackXZ);
  plantStands(group, broads, leafMat, barkMat, true, false, broadPalette, rand, distToTrackXZ);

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
      aerialPerspective: false,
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
    for (const pr of props) {
      if (pr.type !== 0) continue;
      const [hx, hy, hz] = pr.half;
      const alongX = hx >= hz;
      const halfLong = Math.max(alongX ? hx : hz, 0.05);
      const r = Math.max(0.05, Math.min(hx, hz));
      const cols = Math.max(1, Math.min(96, Math.round(halfLong / r)));
      const rLong = halfLong / cols;
      const levels = Math.max(1, Math.min(8, Math.round((2 * hy) / 0.55)));
      const levelH = Math.max(0.1, (2 * hy) / levels);
      items.push({ pr, alongX, halfLong, r, cols, rLong, levels, levelH });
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
            barrier.setColorAt(k, rubberTones[(c * 3 + lev * 5) & 3]);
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
      addSpatialInstances(group, barrier, 124);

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
            aerialPerspective: false,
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
      }
    }
  } else {
    const stacks = [];
    for (let i = 0; i < n; i += 2) {
      if (Math.abs(kappa[i]) <= KERB_KAPPA) continue;
      const f = frame(i);
      const extra = 2.4 + rand() * 0.8;
      const lat = track.width[i] * 0.5 + extra;
      const p = f.c.clone().addScaledVector(f.side, -insideSign(i) * lat)
        .addScaledVector(f.t, (rand() - 0.5) * 1.2);
      p.y -= 1.2 * extra / 8; // v1 shoulders fall 1.2 m over their 8 m span.
      stacks.push({ p, u: f.u });
    }
    if (stacks.length) {
      const tireGeo = buildRibbedTireGeo();
      const barrier = new THREE.InstancedMesh(tireGeo, tireMat, stacks.length * 2);
      const rubberTones = [0xd6d8de, 0xc3c6cd, 0xcecac4, 0xb9bdc5].map((h) => new THREE.Color(h));
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
      const sc = new THREE.Vector3(0.55, 0.55, 0.55);
      const pos = new THREE.Vector3();
      stacks.forEach((st, k) => {
        for (const level of [0, 1]) {
          pos.copy(st.p).addScaledVector(st.u, 0.28 + level * 0.56);
          m4.compose(pos, q, sc);
          barrier.setMatrixAt(2 * k + level, m4);
          barrier.setColorAt(2 * k + level, rubberTones[(k + level) & 3]);
        }
      });
      barrier.name = "Tire wall";
      barrier.castShadow = true;
      barrier.receiveShadow = true;
      barrier.instanceMatrix.needsUpdate = true;
      if (barrier.instanceColor) barrier.instanceColor.needsUpdate = true;
      barrier.computeBoundingSphere();
      addSpatialInstances(group, barrier, 124);
    }
  }

  // Precompute FIA apex bollard placements so both plantedVerge exclusion & bollard mesh share exact positions
  const apexBollardPos = [];
  for (const z of zones) {
    if (z.len < 3) continue;
    const sampleIdxs = z.peak > 0.032 && z.len >= 6
      ? [(z.peakIdx - 2 + n) % n, z.peakIdx, (z.peakIdx + 2) % n]
      : [z.peakIdx];
    for (const idx of sampleIdxs) {
      const f = frame(idx);
      const inSgn = insideSign(idx);
      const bp = f.c.clone().addScaledVector(f.side, inSgn * (track.width[idx] * 0.5 + 1.24));
      if (!clearOfTrack(bp, 0.85) || !clearOfProps(bp, 0.55)) continue;
      const hit = groundHit(bp.x, bp.z);
      if (props && (!hit || Math.abs(hit.face.normal.y) < APRON_COS)) continue;
      const surfaceY = hit ? hit.point.y : bp.y;
      bp.y = surfaceY - 0.04; // buried cleanly 4 cm below terrain surface; rises 0.48 m above ground
      apexBollardPos.push(bp);
    }
  }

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
          const m = 0.92 + (rand() - 0.5) * 0.12;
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
        normalScale: new THREE.Vector2(0.48, 0.48),
        vertexColors: true,
        roughness: 0.96,
        metalness: 0.0,
        envMapIntensity: 0.35,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        side: THREE.DoubleSide,
      });
      gravelMat.customProgramCacheKey = () => "ApexGravelTrap2026_v1";
      gravelMat.onBeforeCompile = (shader) => {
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
      const uRand = groveRandom((seed ^ 0x517cc1b7) >>> 0);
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

    group.userData.focusVerge = plantedVerge(track, group, gravel, kappa, windUniform, biome, undergrowthMeshes, grassExclusions);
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
  armcoMat.customProgramCacheKey = () => "ApexArmcoGalv2026_v1";
  armcoMat.onBeforeCompile = (shader) => {
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: false,
      cloudStrength: 0.62,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
  };
  const postSteelMat = wireAtmo(new THREE.MeshStandardMaterial({
    color: 0x4c545e, metalness: 0.62, roughness: 0.48,
  }), "ApexBarrierPost2026_v1", 0.62);

  if (props) {
    // The generated shoulder ends at 8 m. Anchor perimeter catch-fencing on the apron
    // along straights & sweeping corner entries so it transitions smoothly into corner barriers
    // instead of terminating abruptly on bare dirt before Turn 1.
    const spans = [];
    for (const sign of [-1, 1]) {
      let run = [];
      const flush = () => {
        if (run.length && run[0].distanceTo(run.at(-1)) >= 44) {
          // 2-pass gentle XZ smoothing on interior points removes track-widening S-kinks entering curved bends
          for (let pass = 0; pass < 2; pass++) {
            const nextPts = run.map((pt) => pt.clone());
            for (let j = 1; j < run.length - 1; j++) {
              const sx = 0.25 * run[j - 1].x + 0.50 * run[j].x + 0.25 * run[j + 1].x;
              const sz = 0.25 * run[j - 1].z + 0.50 * run[j].z + 0.25 * run[j + 1].z;
              const cand = new THREE.Vector3(sx, run[j].y, sz);
              const hit = groundHit(sx, sz);
              if (hit && hit.face.normal.y >= APRON_COS && clearOfTrack(cand, 7.9)
                && clearOfProps(cand, 2.0) && clearOfBuildings(cand, 0.5)) {
                cand.y = hit.point.y;
                nextPts[j] = cand;
              }
            }
            run = nextPts;
          }
          for (let j = 1; j < run.length; j++) spans.push([run[j - 1], run[j]]);
        }
        run = [];
      };
      for (let i = 0; i < n; i += (Math.abs(kappa[i]) > 0.002 ? 1 : 2)) {
        if (Math.abs(kappa[i]) > 0.013 || Math.min(i, n - i) < 10) {
          flush();
          continue;
        }
        const f = frame(i);
        const p = f.c.addScaledVector(f.side, sign * (track.width[i] / 2 + 8.85));
        const hit = groundHit(p.x, p.z);
        if (!hit || hit.face.normal.y < APRON_COS || !clearOfTrack(p, 8.1)
          || !clearOfProps(p, 2.2) || !clearOfBuildings(p, 0.6)) {
          flush();
          continue;
        }
        p.y = hit.point.y;
        const prev = run.at(-1);
        if (prev) {
          const middle = prev.clone().lerp(p, 0.5);
          const ground = groundHit(middle.x, middle.z);
          if (!ground || Math.abs(ground.point.y - middle.y) > 0.14
            || Math.abs(p.y - prev.y) > 0.85 || !clearOfTrack(middle, 8.1)) flush();
        }
        run.push(p);
      }
      flush();
    }
    straightFencing(group, spans, postSteelMat, armcoMat, groundHit);

    const armco = props.filter((p) => p.type === 1);
    if (armco.length) buildGuardrails(group, armco, postSteelMat, armcoMat, groundHit);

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
          aerialPerspective: false,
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
        const cfMesh = new THREE.InstancedMesh(panelGeo, createCatchFenceMaterial(2.56), fencePanels.length);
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
    const MED_LO = 0.011;
    const med = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const ak = Math.abs(kappa[i]);
      med[i] = ak > MED_LO && ak <= KERB_KAPPA ? 1 : 0;
    }
    const clearOfOtherLoop = (p, i) => {
      for (let k = 0; k < n; k += 2) {
        const raw = Math.abs(k - i);
        if (Math.min(raw, n - raw) <= 14) continue;
        const c = track.center[k];
        const dx = p.x - c[0], dz = p.z - c[2];
        const r = track.width[k] * 0.5 + 5;
        if (dx * dx + dz * dz < r * r) return false;
      }
      return true;
    };
    const rails = [];
    for (let i = 0; i < n; i++) {
      if (!med[i]) continue;
      let runLen = 1;
      for (let d = 1; d < 6 && med[(i + d) % n]; d++) runLen++;
      for (let d = 1; d < 6 && med[(i - d + n) % n]; d++) runLen++;
      if (runLen < 5) continue;
      const out = -insideSign(i);
      const half = track.width[i] * 0.5;
      const d = Math.min(14, Math.max(10, half + 4.5));
      const f = frame(i);
      const p = f.c.clone().addScaledVector(f.side, out * d);
      p.y -= 1.2 * Math.min(1, Math.max(0, (d - half) / 8));
      if (!clearOfOtherLoop(p, i)) continue;
      rails.push({ p, t: f.t, u: f.u, out });
    }
    if (rails.length) {
      const stride = Math.max(1, Math.ceil(rails.length / 380));
      const use = stride > 1 ? rails.filter((_, k) => k % stride === 0) : rails;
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
      const postGeo = new THREE.BoxGeometry(0.14, 0.95, 0.10);
      postGeo.translate(0, 0.32, 0);
      const postMesh = new THREE.InstancedMesh(postGeo, postSteelMat, use.length);
      postMesh.name = "Armco posts";
      postMesh.castShadow = true;
      postMesh.receiveShadow = true;
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1);
      const x = new THREE.Vector3(), zed = new THREE.Vector3(), po = new THREE.Vector3();
      use.forEach((st, k) => {
        x.copy(st.t).multiplyScalar(-st.out);
        zed.crossVectors(x, st.u);
        q.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, st.u, zed));
        m4.compose(st.p, q, one);
        railMesh.setMatrixAt(k, m4);
        po.copy(st.p).addScaledVector(zed, -0.06);
        m4.compose(po, q, one);
        postMesh.setMatrixAt(k, m4);
      });
      railMesh.instanceMatrix.needsUpdate = true;
      railMesh.computeBoundingSphere();
      postMesh.instanceMatrix.needsUpdate = true;
      postMesh.computeBoundingSphere();
      group.add(railMesh, postMesh);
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
    }), 0.65);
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
    }), 0.78);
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
    const placements = [];
    const clearOfCameras = broadcastClearance(track);
    const place = (index, fraction, direction, label, meters = 0, sector = false) => {
      const f = frame(index), next = (index + 1) % n;
      f.c.lerp(v3(track.center[next]), fraction);
      f.t.lerp(v3(track.tangent[next]), fraction).normalize();
      f.u.lerp(v3(track.up[next]), fraction).normalize();
      f.side.crossVectors(f.u, f.t).normalize();
      const half = THREE.MathUtils.lerp(track.width[index], track.width[next], fraction) / 2;
      const width = meters ? 2.38 : sector ? 1.96 : 2.91;
      const height = meters ? 1.23 : sector ? 1.02 : 1.19;
      const p = new THREE.Vector3();
      const offsets = meters ? [2.9,4.2,5.5,6.5] : sector ? [3.5,5.5,6.5] : [4.1,5.5,6.5];
      for (const extra of offsets) {
        p.copy(f.c).addScaledVector(f.side, direction * (half + extra));
        if (!clearOfTrack(p, 1.6) || !clearOfProps(p, width / 2)) continue;
        if (sector && placements.some(other => p.distanceToSquared(other.p) < 16)) continue;
        const hit = groundHit(p.x, p.z);
        if (props && (!hit || hit.face.normal.y < APRON_COS)) continue;
        p.y = hit ? hit.point.y : p.y - extra * 1.2 / 8;
        if (!clearOfCameras(p,width,height)) continue;
        const normal = f.t.clone().negate().addScaledVector(f.side, -direction * (meters || sector ? .19 : .71));
        normal.y = 0;
        normal.normalize();
        const right = new THREE.Vector3().crossVectors(upY, normal);
        const xf = new THREE.Matrix4().makeBasis(right, upY, normal)
          .scale(new THREE.Vector3(width, height, 1)).setPosition(p);
        placements.push({xf, p, label, direction, meters, sector});
        return true;
      }
      return false;
    };
    for (const b of guide.boards) place(b.index, b.fraction, b.direction, String(b.meters), b.meters);
    guide.turns.forEach((turn, i) => place(turn.peakIdx, 0, turn.direction, "T" + (i+1)));
    track.checkpoints.forEach((cp,i) => {
      const label = "S" + (i+2);
      if (!place(cp,0,1,label,0,true)) place(cp,0,-1,label,0,true);
    });
    if (placements.length) {
      const supports = new THREE.InstancedMesh(hardware, postSteelMat, placements.length);
      supports.name = "Circuit marker supports";
      supports.castShadow = true;
      supports.receiveShadow = true;
      placements.forEach(({xf},i) => supports.setMatrixAt(i,xf));
      supports.instanceMatrix.needsUpdate = true;
      supports.computeBoundingSphere();
      group.add(supports, circuitSigns(face,placements));
    }
  }

  // ------------------------------------------- Flexible Orange/Yellow FIA Apex Corner-Cut Bollards
  {
    const bollardPos = apexBollardPos;
    if (bollardPos.length) {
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
      const bollards = new THREE.InstancedMesh(bGeo, bMat, bollardPos.length);
      bollards.name = "FIA apex bollards";
      bollards.castShadow = true;
      bollards.receiveShadow = true;
      const bm4 = new THREE.Matrix4(), bq = new THREE.Quaternion(), bs = new THREE.Vector3(1, 1, 1);
      bollardPos.forEach((bp, i) => {
        bm4.compose(bp, bq, bs);
        bollards.setMatrixAt(i, bm4);
      });
      bollards.instanceMatrix.needsUpdate = true;
      bollards.computeBoundingSphere();
      group.add(bollards);
    }
  }

  // ------------------------------------------- Distant Living Sky Landmarks (TV Helicopter + 2 Hot-Air Balloons)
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
    const heliBodyMat = new THREE.MeshStandardMaterial({ color: 0xeaf0f6, roughness: 0.28, metalness: 0.35 });
    const heliTrimMat = new THREE.MeshStandardMaterial({ color: 0x16243a, roughness: 0.32, metalness: 0.45 });
    const heliRedMat = new THREE.MeshStandardMaterial({ color: 0xd82420, roughness: 0.34, metalness: 0.25 });
    const heliGlassMat = new THREE.MeshStandardMaterial({ color: 0x102030, roughness: 0.08, metalness: 0.85 });
    const heliCarbonMat = new THREE.MeshStandardMaterial({ color: 0x181c22, roughness: 0.40, metalness: 0.35 });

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
    const basketMat = new THREE.MeshStandardMaterial({ color: 0x7c5634, roughness: 0.92, metalness: 0.0 });
    const ropeMat = new THREE.MeshStandardMaterial({ color: 0x3a3e44, roughness: 0.75 });
    const palettes = [
      ["#d42c24", "#f4efe4", "#1b3a66", "#f4efe4", "#e49b22"],
      ["#18889a", "#f4f0e6", "#ea6c24", "#f4f0e6", "#e8b824"],
    ];
    for (let bi = 0; bi < 2; bi++) {
      const bg = new THREE.Group();
      bg.name = `Hot-air balloon ${bi + 1}`;
      bg.userData.dynamicTransform = true;
      const envMat = new THREE.MeshStandardMaterial({
        map: balloonEnvelopeTexture(palettes[bi]),
        roughness: 0.72,
        metalness: 0.02,
      });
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

      const angle = bi === 0 ? 0.85 : 3.65;
      const dist = maxR * 1.55 + 150 + bi * 85;
      const baseX = cx + Math.cos(angle) * dist;
      const baseZ = cz + Math.sin(angle) * dist;
      const baseY = maxCY + 84 + bi * 26;
      bg.position.set(baseX, baseY, baseZ);
      bg.traverse((o) => {
        o.userData.dynamicTransform = true;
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

  // ------------------------------------------- Dynamic Circuit Life Hook (zero per-frame allocations)
  group.userData.updateAmbience = (timeSec = 0, wetness = 0) => {
    const t = timeSec || 0;
    const w = wetness > 1 ? 1 : wetness < 0 ? 0 : (wetness || 0);
    windUniform.value = t;
    groundWetUniform.value = w;
    groundMat.roughness = 0.95 - 0.18 * w;
    groundMat.envMapIntensity = 0.40 + 0.32 * w;

    // Live shader-driven FIA Digi-Flag panels (zero material.needsUpdate / zero texture swaps!)
    if (explicitFlagMode === null) {
      flagModeUniform.value = w > 0.35 ? 1.0 : 0.0;
    }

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
  };

  group.traverse((o) => {
    if (o.isMesh && !o.userData.dynamicTransform) { o.updateMatrix(); o.matrixAutoUpdate = false; }
    if (o.isInstancedMesh) {
      o.instanceMatrix.needsUpdate = true;
      o.computeBoundingSphere();
    }
  });

  return group;
}
