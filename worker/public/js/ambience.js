// 2026 AAA Procedural Circuit World — seeded deterministically from TRK1 bytes.
// Zero external URLs/assets; 100% Three.js r170 PBR + InstancedMesh architecture:
//   • Exact CONTRACTS §8 ground plain (groundY = minY - 1.35) with alpine turf normal map;
//   • Two-ring layered alpine horizon (wooded foothills + craggy snow-dusted alpine peaks);
//   • Pit complex with garage bays, hospitality, race control and a circuit information tower;
//   • Modern Stadium Grandstands with angled tension-cable roofs, under-roof LED stadium light bars,
//     glass terrace balustrades, instanced seated spectators & FIA circuit sponsor barrier boards;
//   • Open Space-Frame FIA Start/Finish Timing Gantry with 1024×256 dual-sided LED timing banner,
//     underside grid floodlight bar & 5 hooded high-HDR FIA start-light pods (setStartLights);
//   • 12–14 Trackside Stadium Floodlight Masts angled toward the tarmac with emissive LED banks;
//   • Digital FIA LED Marshal Flag Panels animated in updateAmbience(timeSec, wetness);
//   • Collision-exact v2 barriers (ribbed tire walls, galvanized W-profile Armco with I-posts &
//     reflector chevrons, weathered precast concrete walls with catch-fence uprights) + v1 fallback;
//   • Raked gravel traps, layered pines, broadleaf trees and instanced driver reference boards.
import * as THREE from "../vendor/three.module.js";
import { fnv1a64, circuitGuide, smoothedCurvature, KERB_KAPPA, grassTexture, grassNormalMap } from "./track.js";

const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);

/** Merge an array of BufferGeometries (positions + normals, and UVs if present on all). */
function mergeSimpleGeos(geos) {
  const expanded = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  let totalVerts = 0;
  let hasUv = true;
  for (const g of expanded) {
    totalVerts += g.attributes.position.count;
    if (!g.attributes.uv) hasUv = false;
  }
  const pos = new Float32Array(totalVerts * 3);
  const nrm = new Float32Array(totalVerts * 3);
  const uv = hasUv ? new Float32Array(totalVerts * 2) : null;
  let off = 0;
  for (const g of expanded) {
    if (!g.attributes.normal) g.computeVertexNormals();
    const count = g.attributes.position.count;
    pos.set(g.attributes.position.array, off * 3);
    nrm.set(g.attributes.normal.array, off * 3);
    if (uv) uv.set(g.attributes.uv.array, off * 2);
    off += count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  if (uv) out.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return out;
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
// Procedural 2026 Circuit Textures (all 100% offline canvas/typed-array)
// ---------------------------------------------------------------------------

/** Dual-sided APEX timing gantry banner texture. */
function gantryBannerTexture() {
  const W = 1024, H = 256;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");

  // Deep obsidian LED panel background with subtle carbon gradient
  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#090d15");
  bg.addColorStop(0.5, "#0e1522");
  bg.addColorStop(1, "#070b12");
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);

  // Twin end plates and a checkerboard distinguish the timing line at speed.
  for (const x of [0, W - 144]) {
    g.fillStyle = "#ed3b31";
    g.fillRect(x, 0, 144, H);
    g.fillStyle = "#fafafa";
    for (let col = 0; col < 3; col++) {
      for (let row = 0; row < 4; row++) {
        if ((row + col) % 2 === 0) g.fillRect(x + col * 48, row * 64, 48, 64);
      }
    }
  }
  g.fillStyle = "#f2f7fd";
  g.font = "italic 900 152px sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText("APEX", W / 2, 104);
  g.font = "bold 42px sans-serif";
  g.fillText("T I M E   T R I A L", W / 2, 208);

  // Subtle LED matrix scanline micro-grid for photorealistic close-up
  g.fillStyle = "rgba(0,0,0,0.22)";
  for (let y = 0; y < H; y += 4) g.fillRect(0, y, W, 1);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 12;
  return tex;
}

/** Alternating APEX and Circuit Works pit wall fascia. */
function sponsorBannerTexture() {
  const W = 1024, H = 128;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");

  // Size the wordmarks for the physical fascia (roughly 16 m by 0.9 m).
  for (let i = 0; i < 4; i++) {
    const x = i * W / 4;
    g.fillStyle = i % 2 ? "#18202b" : "#ed3b31";
    g.fillRect(x, 0, W / 4, H);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "#f7f8fa";
    g.font = i % 2 ? "bold 68px sans-serif" : "italic 900 98px sans-serif";
    g.fillText(i % 2 ? "CIRCUIT WORKS" : "APEX", x + W / 8, H * 0.54, W / 4 - 28);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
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
  }
}


// A single horizontal atlas across the garage recess. Alternate closed
// shutters with open workshops, lit tool cabinets, monitors and bay numbers.
function garageFront(bays, width, height, accent) {
  const canvas = document.createElement("canvas");
  canvas.width = bays * 256;
  canvas.height = 128;
  const c = canvas.getContext("2d");
  const rect = (x,y,w,h,color) => {
    c.fillStyle = color;
    c.fillRect(x,y,w,h);
  };
  for (let i = 0; i < bays; i++) {
    c.save();
    c.translate(256 * i, 0);
    rect(0,0,256,128,"#141c24");
    if (i % 3 === 1) {
      for (let y = 21; y < 128; y += 5) {
        rect(0,y,256,4,"#55606a");
        rect(0,y,256,1,"#7c8894");
      }
      for (let j = 0; j < 6; j++) rect(24+36*j,60,28,14,"#192736");
      rect(0,96,256,6,accent);
    } else {
      rect(17,26,222,75,"#59656e");
      rect(17,26,222,32,"#a6b7c2");
      rect(17,56,222,4,accent);
      rect(12,106,232,22,"#55606a");
      for (const x of [28,171]) {
        rect(x,63,54,39,"#16202a");
        rect(x+1,64,51,5,"#475564");
        for (let y = 70; y < 99; y += 6) rect(x+2,y,50,3,y === 70 ? accent : "#374653");
        rect(x+6,35,42,23,"#0c1722");
        for (let y = 38; y < 54; y += 3) {
          rect(x+10,y,12,1,"#73e5d0");
          rect(x+28,y,14,1,"#e9f5ff");
        }
      }
      rect(100,33,55,72,"#24313e");
      rect(104,39,22,29,"#0d1822");
      rect(129,39,22,29,"#0d1822");
      rect(117,73,20,2,"#ced8dd");
      rect(25,27,206,3,"#f0f5fb");
    }
    rect(0,0,256,31,"#222b37");
    rect(0,28,256,3,accent);
    c.fillStyle = "#fafafa";
    c.font = "bold 16px sans-serif";
    c.fillText("BOX  " + String(i+1).padStart(2,"0"), 34,24);
    c.fillText("APEX", 173,24);
    c.restore();
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const facade = new THREE.Mesh(new THREE.PlaneGeometry(width, height),
    new THREE.MeshStandardMaterial({map, emissiveMap:map, emissive:0xffffff,
      emissiveIntensity:.22, metalness:.42, roughness:.58}));
  facade.rotation.y = Math.PI;
  facade.position.set(0, height * .5, .63);
  return facade;
}

// Seat each spectator on the actual stepped slab. Keep one instanced batch
// per component so a full stand uses the same draw count as a small terrace.
function seatCrowd(stand, length, tiers, rise, depth, seed) {
  const random = () => (seed = (Math.imul(seed,1664525)+1013904223) >>> 0) / 2**32;
  const shirts = [0xc93523,0x477ab5,0xe9eae0,0x252836,0xfcd633,0x1fb39d,0x742829,0x363c4f,0xec7d2e];
  const skin = [0xce9b7c,0x865742,0xdca885,0xae7657,0xe1b28f,0x794638];
  const pick = a => a[Math.floor(random()*a.length)];
  const columns = Math.floor((length - 1.2)/.63);
  const people = [];
  for (let i = 0; i < tiers; i++) {
    for (let j = 0; j < columns; j++) {
      if (j % 18 < 2 || random() < .19) continue;
      const x = (j + .5 - columns/2) * .63;
      const y = (i+1) * rise;
      const z = (i + .52) * depth;
      people.push({x, y, z, scale:.90+random()*.20, angle:random()-.5,
        shirt:pick(shirts), head:pick(skin), cap:random() < .43 ? pick(shirts) : pick([0x332318,0x161622,0xc8a576])});
    }
  }
  const mat = new THREE.MeshLambertMaterial();
  const tint = new THREE.Color();
  const pose = new THREE.Object3D();
  function part(geometry, field) {
    const batch = new THREE.InstancedMesh(geometry, mat, people.length);
    people.forEach((person,k) => {
      pose.position.set(person.x,person.y,person.z);
      pose.rotation.y = person.angle;
      pose.scale.setScalar(person.scale);
      pose.updateMatrix();
      batch.setMatrixAt(k,pose.matrix);
      batch.setColorAt(k, tint.setHex(person[field] ?? 0x252c38));
    });
    stand.add(batch);
  }
  part(mergeSimpleGeos([
    new THREE.BoxGeometry(.39,.20,.47).translate(0,.43,-.12),
    new THREE.BoxGeometry(.37,.42,.18).translate(0,.21,-.255),
  ]));
  part(mergeSimpleGeos([
    new THREE.CylinderGeometry(.205,.17,.49,6).scale(1,.99,.67).translate(0,.73,0),
    ...[-1,1].map(s => new THREE.CylinderGeometry(.065,.048,.38,5,1,true)
      .rotateX(.65).translate(.19*s,.785,-.078)),
  ]),"shirt");
  part(new THREE.IcosahedronGeometry(.128,0).scale(.95,1.22,1).translate(0,1.11,-.035),"head");
  part(new THREE.CylinderGeometry(.088,.133,.092,6,1,true).translate(0,1.195,-.028),"cap");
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
      const wg = g.createLinearGradient(0, 26, 0, 150);
      wg.addColorStop(0, "rgba(255,226,184,0.42)");
      wg.addColorStop(0.3, "rgba(255,214,162,0.16)");
      wg.addColorStop(1, "rgba(40,65,92,0.02)");
      g.fillStyle = wg;
      g.fillRect(x0 + 8, 22, bw - 16, 150);

      const eg = ge.createLinearGradient(0, 24, 0, 145);
      eg.addColorStop(0, "rgba(255,232,192,0.92)");
      eg.addColorStop(0.22, "rgba(255,210,152,0.42)");
      eg.addColorStop(1, "rgba(255,195,128,0.06)");
      ge.fillStyle = eg;
      ge.fillRect(x0 + 10, 22, bw - 20, 130);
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

/** 128×128 FIA Digital LED Marshal Flag Panel dot-matrix display texture. */
function marshalLedTexture() {
  const N = 128;
  const c = document.createElement("canvas");
  c.width = N; c.height = N;
  const g = c.getContext("2d");
  g.fillStyle = "#080c10";
  g.fillRect(0, 0, N, N);

  // A flag panel shows status only. A fixed arrow here could contradict the
  // actual turn direction on the yellow chevron boards.
  const step = 8;
  for (let y = 8; y < N - 8; y += step) {
    for (let x = 8; x < N - 8; x += step) {
      const nx = (x - N / 2) / (N / 2);
      const ny = (y - N / 2) / (N / 2);
      const on = Math.abs(nx) <= 0.75 && Math.abs(ny) <= 0.75;
      g.fillStyle = on ? "#eafff8" : "#121a20";
      g.beginPath();
      g.arc(x + 4, y + 4, on ? 2.8 : 1.8, 0, Math.PI * 2);
      g.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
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

/** 256×128 brushed galvanized steel texture for corrugated Armco guardrails. */
function galvanizedMetalTexture() {
  const W = 256, H = 128;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  const img = g.createImageData(W, H);
  const d = img.data;
  let s = 0x55aa55aa;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);
  for (let y = 0; y < H; y++) {
    const streak = (rnd() - 0.5) * 14;
    for (let x = 0; x < W; x++) {
      const spangle = ((x >> 2) + (y >> 2)) & 3;
      const n = (rnd() - 0.5) * 16 + streak + (spangle - 1.5) * 5;
      const v = Math.max(125, Math.min(235, Math.round(182 + n)));
      const o = (y * W + x) * 4;
      d[o] = v - 3; d[o + 1] = v; d[o + 2] = v + 6; d[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  // Subtle bolted lap seam every 128px
  g.fillStyle = "rgba(42,48,56,0.45)";
  g.fillRect(126, 0, 3, H);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// Perimeter fencing is scenery beyond the shoulder. Keep the actual on-course
// collision props separate. Every span rests on two measured terrain elevations.
function straightFencing(group, spans, steel, zinc) {
  if (!spans.length) return;
  const posts = [], frames = [];
  const up = new THREE.Vector3(0, 1, 0);
  for (const [a, b] of spans) {
    const edge = b.clone().sub(a);
    const normal = edge.clone().cross(up).normalize();
    frames.push(new THREE.Matrix4().makeBasis(edge, up, normal).setPosition(a));
    posts.push(new THREE.Matrix4().setPosition(a));
    if (spans[frames.length]?.[0] !== b) posts.push(new THREE.Matrix4().setPosition(b));
  }
  const batch = (name, geo, mat, matrices) => {
    const mesh = new THREE.InstancedMesh(geo, mat, matrices.length);
    mesh.name = name;
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    group.add(mesh);
  };
  batch("Perimeter uprights", new THREE.BoxGeometry(0.12, 3.78, 0.12).translate(0, 1.49, 0),
    steel, posts);
  // Three pressed-steel courses and a tubular top rail. In panel space X spans
  // one bay, while Y and Z stay in metres regardless of grade.
  const rails = [new THREE.BoxGeometry(1, 0.055, 0.06).translate(0.5, 3.33, 0)];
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
  weathered.roughness = 0.72;
  weathered.metalness = 0.48;
  weathered.envMapIntensity = 0.85;
  batch("Perimeter rails", mergeSimpleGeos(rails), weathered, frames);

  // Mipmapped alpha smoothly resolves the wire at distance instead of aliasing
  // thousands of sub-pixel line segments on approach.
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  g.strokeStyle = "#fff";
  g.lineWidth = 1.6;
  for (let x = -128; x <= 256; x += 32) {
    g.moveTo(x, 0); g.lineTo(x + 128, 128);
    g.moveTo(x, 0); g.lineTo(x - 128, 128);
  }
  g.stroke();
  const map = new THREE.CanvasTexture(c);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(8, 4);
  map.anisotropy = 4;
  const wire = new THREE.MeshBasicMaterial({
    map, color: 0x263139, transparent: true, opacity: 0.84,
    side: THREE.DoubleSide, depthWrite: false, forceSinglePass: true,
  });
  batch("Perimeter mesh", new THREE.PlaneGeometry(1, 2.25).translate(0.5, 2.20, 0), wire, frames);
}

/** Large condensed numerals and redundant red countdown marks. */
function brakeBoardTexture(meters) {
  const W = 512, H = 320;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "#f7f8fa";
  g.fillRect(0, 0, W, H);
  g.fillStyle = "#090e15";
  g.font = "900 296px Arial, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(String(meters), W / 2, 156, W - 44);
  g.fillStyle = "#ed3b31";
  const marks = meters / 50;
  for (let i = 0; i < marks; i++) g.fillRect(W / 2 + (i - marks / 2) * 138 + 6, H - 40, 126, 28);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// Number every visible turn from the same guide as the map and debrief.
// Atlas and merged geometry avoid a draw call per number.
function turnSigns(face, placements) {
  const canvas = document.createElement("canvas");
  const rows = Math.ceil(placements.length / 4);
  canvas.width = 1024;
  canvas.height = 128 * rows;
  const g = canvas.getContext("2d");
  const geometry = placements.map(({xf, direction, number}, i) => {
    const tileX = i % 4, tileY = Math.floor(i / 4);
    g.save();
    g.translate(tileX * 256, tileY * 128);
    g.fillStyle = "#0d141e";
    g.fillRect(0, 0, 256, 128);
    g.fillStyle = "#f8ce2a";
    g.font = "bold 90px Arial, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("T" + number, direction > 0 ? 73 : 183, 70, 121);
    if (direction < 0) {
      g.translate(256, 0);
      g.scale(-1, 1);
    }
    for (const x of [140, 190]) {
      g.beginPath();
      g.moveTo(x, 9);
      g.lineTo(x+28, 9);
      g.lineTo(x+61, 64);
      g.lineTo(x+28, 119);
      g.lineTo(x, 119);
      g.lineTo(x+33, 64);
      g.fill();
    }
    g.restore();
    const plate = face.clone().applyMatrix4(xf);
    const uv = plate.attributes.uv;
    for (let j = 0; j < uv.count; j++) {
      uv.setXY(j, (tileX + uv.getX(j)) / 4, 1 - (tileY + 1 - uv.getY(j)) / rows);
    }
    return plate;
  });
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const markers = new THREE.Mesh(mergeSimpleGeos(geometry), new THREE.MeshStandardMaterial({
    map, emissiveMap: map, emissive:0xffffff, emissiveIntensity:.52, roughness:.68,
  }));
  markers.name = "Numbered apex signs";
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

// Tileable scree and exposed strata. The same map fits both mountain meshes,
// and its mip chain filters the high frequencies on the far side of the valley.
function rockTexture() {
  let seed = 78819;
  const size = 256, map = new Uint8Array(size * size * 4);
  const noise = new Float32Array(size * size);
  for (let step = 32; step >= 1; step >>= 1) {
    const n = size / step;
    const cells = Float32Array.from({length:n*n}, () =>
      ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2**32) - .5);
    const lerp = THREE.MathUtils.lerp;
    for (let y = 0; y < size; y++) {
      const a = Math.floor(y / step) * n, b = (a + n) % cells.length;
      for (let x = 0; x < size; x++) {
        const i = Math.floor(x / step), j = (i + 1) % n;
        const f = (x % step) / step;
        noise[y*size+x] += lerp(lerp(cells[a+i], cells[a+j], f),
          lerp(cells[b+i], cells[b+j], f), (y % step) / step);
      }
    }
  }
  for (let i = 0; i < noise.length; i++) {
    const value = THREE.MathUtils.clamp(Math.round(176 + 92 * noise[i]), 44, 255);
    map.set([value, value, value, 255], i * 4);
  }
  const tex = new THREE.DataTexture(map, size, size);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}


// A ring of intersecting spurs with a continuous skyline. Near and far rings
// use independent phases, so the distant layer shows through lower saddles.
function mountainRange(origin, radius, profile, phases, near, map) {
  const [a, b, c, d] = phases;
  const { limestone, treeLine, height, snow } = profile;
  const cols = near ? 448 : 1536, rows = near ? 10 : 28;
  const points = new Float32Array((cols+1) * rows * 3);
  const colors = new Float32Array(points.length);
  const coords = new Float32Array((cols+1) * rows * 2);
  const faces = [];
  const slope = new THREE.Color(near ? 0x495440 : 0x39454b);
  const rock = new THREE.Color(limestone);
  const ice = new THREE.Color(0xe9eeee);
  const tmp = new THREE.Color();
  for (let i = 0; i <= cols; ++i) {
    const t = 2 * Math.PI * (i % cols) / cols;
    // Broad glacial valleys and spurs displace the angular coordinate before
    // adding scree detail. Avoid a regular comb of peaks along the skyline.
    const angle = t + .033*Math.sin(7*t+c) + .012*Math.cos(13*t+d);
    const range = .59 + .17*Math.sin(3*angle+a) + .16*Math.sin(6*angle+b)
      + .12*Math.cos(10*angle+c) - .12*Math.abs(Math.sin(16*angle+d));
    const ridge = .1 - .054*Math.abs(Math.sin(31*angle+b))
      - .037*Math.abs(Math.cos(58*t-c)) + .007*Math.sin(157*t+a);
    const peak = Math.max(.15, range + ridge) * (near ? 52 : height);
    const length = near ? 130 : 304;
    const start = radius + (near ? 78 : 185);
    const peakDist = length * (.8 + .13 * Math.cos(9*t + b) + .06 * Math.sin(17*t - a));
    for (let j = 0; j < rows; ++j) {
      const u = j / (rows - 2);
      const k = i * rows + j;
      const a0 = angle + .025 * (1-u)*Math.sin(18*t+c) + .003*Math.sin(39*t+7*u);
      const breaks = .54 - Math.abs(Math.sin(41*a0 + c))
        + .28*Math.sin(112*a0 - u + d) + .13*Math.cos(219*a0 + u + a);
      const crags = Math.sin(a0*182 + u*4) * Math.cos(t*407 - u*9);
      const amp = Math.sin(Math.PI * u);
      const h = peak * (u ** 1.32 + .10 * amp * breaks + .011 * u * crags);
      const dist = start + peakDist * u + 13 * amp * breaks;
      // Revolved UVs preserve the scale of the rocks through the seam.
      coords[k*2] = i / cols * 30 + .11 * Math.sin(4*u + a);
      coords[k*2+1] = u * 1.7 + .35 * Math.sin(t*5) + h * .003;
      points[k*3] = origin.x + Math.cos(t) * dist;
      points[k*3+1] = origin.y + (j === rows - 1 ? -6 : h - 3);
      points[k*3+2] = origin.z + Math.sin(t) * dist;
      const stone = THREE.MathUtils.smoothstep(h + 14 * crags, treeLine - 27, treeLine);
      // Snow lingers in gullies and clears on exposed ridges.
      const cap = THREE.MathUtils.smoothstep(h - 39*breaks + 10*crags, snow-9, snow+2);
      tmp.copy(slope).lerp(rock, stone).lerp(ice, cap);
      tmp.multiplyScalar(.98 + .34 * breaks + .28 * crags);
      tmp.toArray(colors, k*3);
      if (j === rows - 1 || i === cols) continue;
      const next = (i + 1) * rows + j;
      faces.push(k, next, k+1, k+1, next, next+1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(points, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(coords, 2));
  geo.setIndex(faces);
  geo.computeVertexNormals();
  // Match the duplicated UV seam normals so the crest has no lighting seam.
  const normal = geo.attributes.normal;
  const v = new THREE.Vector3(), seam = new THREE.Vector3();
  for (let j = 0; j < rows; j++) {
    const far = cols*rows+j;
    v.fromBufferAttribute(normal, j).add(seam.fromBufferAttribute(normal, far)).normalize();
    normal.setXYZ(j, v.x,v.y,v.z);
    normal.setXYZ(far, v.x,v.y,v.z);
  }
  const mat = new THREE.MeshLambertMaterial({vertexColors:true, map});
  // Above the valley haze, thin the fog progressively. Match normal scene
  // fog at ground level, including during wet/night weather transitions.
  mat.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace("#include <fog_vertex>", `
      #include <fog_vertex>
      #ifdef USE_FOG
        float altitude = smoothstep(0., 108., position.y);
        vFogDepth = max(vFogDepth * mix(1., .77, altitude), 385.);
      #endif`);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = near ? "Wooded foothills" : "Rock escarpment";
  return mesh;
}


// Bake branched silhouettes once per venue. Instance the same sprays at several
// angles around each trunk. The near belt and distant woods use the same atlas.
function woodlandAtlas() {
  const canvas = document.createElement("canvas");
  const W = 384, H = 640;
  canvas.width = W * 4;
  canvas.height = H;
  const c = canvas.getContext("2d");
  let seed = 24355;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const stroke = (x, y, a, b, width, color) => {
    c.beginPath();
    c.strokeStyle = color;
    c.lineWidth = width;
    c.moveTo(x, y);
    c.lineTo(a, b);
    c.stroke();
  };
  c.lineCap = "round";
  for (let species = 0; species < 4; species++) {
    c.save();
    c.translate(species * W + W / 2, 0);
    const broad = species > 1;
    const roots = H - 4;
    const trunkTop = broad ? 184 : 44;
    stroke(0, roots, 0, trunkTop, 7, "#544332");
    stroke(0, roots, 0, 380, 12, "#473929");
    stroke(-4, roots, -2, 408, 2, "#826642");
    // Branches project out of the tree, so a portion foreshorten towards
    // the center. Leave holes between whorls for natural gaps in the sky.
    const limbs = broad ? 60 : 83;
    for (let i = 0; i < limbs; i++) {
      const k = 1 - i / limbs;
      const spread = broad ? 157 * Math.sin(k * 2.76 + .11) : (150 + 25*Math.cos(k*49)) * k ** .83;
      const dir = i % 2 ? 1 : -1;
      const len = spread * (.49 + .51 * rand()) * dir;
      const top = broad ? 72 + k * 362 : 25 + k * (species ? 438 : 511);
      const base = broad ? top + 110 * rand() + 34 : top - k * (rand() * 70 - 10);
      const lum = 110 + rand() * 98 + (1 - k) * 28;
      stroke(0, base, len, top, broad ? 4 : 2.5, "#493e31");
      for (let j = 0; j < 12; j++) {
        const f = broad ? .45 + rand() * .55 : j / 12;
        const x = f * len, y = base + f * (top - base);
        const dx = (rand() - .5) * (broad ? 54 : 24) + (broad ? 0 : 9 * dir);
        const dy = (broad ? -1 : rand() - .68) * (8 + rand() * 28);
        const shade = Math.floor(lum * (.36 + f * .43));
        stroke(x, y, x + dx, y + dy, broad ? 8 : 5, `rgb(${shade} ${shade} ${shade})`);
        for (let l = 0; l < 16; l++) {
          const r = rand(), radius = broad ? 22 : 14;
          const tx = x + dx * r + (rand() - .5) * radius;
          const ty = y + dy * r + (rand() - .5) * radius;
          const value = Math.min(255, Math.round(lum * (.6 + f * .3 + rand() * .43)));
          const size = (broad ? 2.9 : 1.1 + k*.45) + rand() * 2.3;
          c.fillStyle = `rgb(${value} ${value} ${Math.round(value * .91)})`;
          c.beginPath();
          c.ellipse(tx, ty, size + 2, size * .7, (rand() - .5) * 2, 0, Math.PI * 2);
          c.fill();
        }
      }
    }
    c.restore();
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

// Short tapered blades on the actual verge triangles. Coarse clusters stay
// near the edge of the gravel and away from the driving surface and kerbs.
// Cull in sections so GPU cost follows viewing distance instead of lap length.
function plantedVerge(track, group, gravel, kappa) {
  const sections = [];
  let seed = 710255;
  const rand = () => (seed = (Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
  const ground = new THREE.Vector3(), tip = new THREE.Vector3();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3(), e = new THREE.Vector3();
  const mat = new THREE.MeshLambertMaterial({side:THREE.DoubleSide,vertexColors:true});
  mat.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace("#include <begin_vertex>", `
      #include <begin_vertex>
      float range = length(cameraPosition-position);
      transformed.y -= smoothstep(47.,85.,range)*.29;`);
    // Two-sided blades share the same upward leaf normal. Without this the
    // rear of every other blade is fully black under a clear sky.
    shader.fragmentShader = shader.fragmentShader.replace("#include <normal_fragment_begin>", `
      #include <normal_fragment_begin>
      normal *= faceDirection;`);
  };
  const n = track.S;
  for (let first=0; first<n; first+=32) {
    const xyz=[], rgb=[], normals=[];
    for (let i=first; i<Math.min(n,first+32); i++) for (const side of [0,1]) {
      if (gravel.has(i*2+side) || gravel.has(((i+1)%n)*2+side)) continue;
      const j=(i+1)%n, edge=1+side, outer=side*3;
      a.fromArray(track.verts,3*(4*i+edge));
      b.fromArray(track.verts,3*(4*i+outer));
      d.fromArray(track.verts,3*(4*j+edge));
      e.fromArray(track.verts,3*(4*j+outer));
      const width = a.distanceTo(b);
      const clear = Math.abs(kappa[i])>.016 ? 1.44 : .55;
      if (width<=clear+.55) continue;
      const vigor = .77+.23*Math.sin(i*.43+side*3);
      for (let tuft=0; tuft<27; tuft++) {
        const u=rand(), v=(clear+(width-clear-.35)*rand()**1.75)/width;
        ground.lerpVectors(a,d,u).lerp(tip.lerpVectors(b,e,u),v);
        const h=(.059+rand()*.089)*vigor;
        const dry=rand()**3;
        const r=.105+.15*dry, g=.171+.07*dry, blue=.036+.026*dry;
        for (let blade=0; blade<5; blade++) {
          const angle=6.283*rand(), w=.006+rand()*.012;
          const x=ground.x+(rand()-.5)*.42, z=ground.z+(rand()-.5)*.42, y=ground.y-.072;
          const dx=w*Math.sin(angle), dz=w*Math.cos(angle);
          xyz.push(x-dx,y,z-dz,x+dx,y,z+dz,x+3*dz+.035,y+.05+h*(.5+rand()),z-3*dx);
          rgb.push(r*.43,g*.50,blue*.41,r*.43,g*.50,blue*.41,r,g,blue);
          for (let p=0;p<3;p++) normals.push(dz*10,.96,-dx*10);
        }
      }
    }
    if (!xyz.length) continue;
    const geo = new THREE.BufferGeometry();
    for (const [key,values] of [["position",xyz],["normal",normals],["color",rgb]])
      geo.setAttribute(key,new THREE.Float32BufferAttribute(values,3));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo,mat);
    mesh.name = "Grass verge";
    mesh.receiveShadow = true;
    group.add(mesh);
    sections.push(mesh);
  }
  return camera => {
    for (const mesh of sections) {
      const ball=mesh.geometry.boundingSphere;
      mesh.visible = ball.center.distanceToSquared(camera.position)<(ball.radius+86)**2;
      mesh.castShadow=false;
    }
  };
}

function woodlandGeometry(broad, distant) {
  const sprays = [];
  const count = distant ? 3 : 5;
  for (let i = 0; i < count; i++) {
    const height = broad ? 4.8 : 7.25;
    const width = broad ? 5.2 : 4.2;
    const card = new THREE.PlaneGeometry(width, height, 2, 2);
    const { position, uv, normal } = card.attributes;
    for (let v = 0; v < position.count; v++) {
      const u = uv.getX(v), h = uv.getY(v);
      const id = (broad ? 2 : 0) + (i % 2);
      uv.setX(v, (id + .006 + u * .988) / 4);
      const side = u * 2 - 1;
      // Fold the two wings slightly and tip the crown into the sky light.
      // Offset the entire layer. Let the tips converge but keep the lower
      // boughs volumetric instead of intersecting right down the trunk.
      position.setZ(v, (1-h)*(.16+.22*Math.sin(i*3.5)+side*side*.45) + Math.sin(h*5+i)*.09);
      normal.setXYZ(v, side * .7, .46 + h * .44, .45);
    }
    card.normalizeNormals();
    card.rotateY(i * Math.PI / count + (i%2)*Math.PI);
    card.translate(0, height / 2 - .08 - .065 * i, 0);
    sprays.push(card);
  }
  return mergeSimpleGeos(sprays);
}


// ---------------------------------------------------------------------------
// Main Ambience Builder
// ---------------------------------------------------------------------------

/** @returns THREE.Group (userData.glowMaterials, userData.setStartLights, userData.updateAmbience). */
export function buildAmbience(track, hash = null) {
  const group = new THREE.Group();
  const glowMaterials = [];
  group.userData.glowMaterials = glowMaterials;
  const n = track.S;
  const props = track.props && track.props.length ? track.props : null;

  const circuit = hash ?? fnv1a64(track.bytes);
  const club = circuit === 0x1af3d34e95b4c727n, ridge = circuit === 0xa536a86bb2ea2e20n;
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

  const groundTex = grassTexture();
  groundTex.repeat.set(42, 42);
  const groundNorm = grassNormalMap();
  groundNorm.repeat.set(42, 42);
  const groundGeo = new THREE.CircleGeometry(maxR + 460, 64);
  groundGeo.rotateX(-Math.PI / 2);
  const ground = new THREE.Mesh(
    groundGeo,
    new THREE.MeshStandardMaterial({
      color: 0x2b3e2e,
      map: groundTex,
      normalMap: groundNorm,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.35,
    }),
  );
  ground.position.set(cx, groundY - 0.02, cz);
  ground.receiveShadow = true;
  group.add(ground);

  // Distinct horizons make orientation possible even away from split boards.
  const ridgeProfile = club
    ? { limestone: 0x627456, treeLine: 61, height: 102, snow: 500 }
    : ridge ? { limestone: 0xad6f50, treeLine: 34, height: 191, snow: 500 }
    : { limestone: 0x616776, treeLine: 68, height: 167, snow: 119 };
  const rock = rockTexture();
  for (const near of [true, false]) {
    group.add(mountainRange(new THREE.Vector3(cx, groundY, cz), maxR, ridgeProfile,
      Array.from({length: 4}, () => rand() * Math.PI * 2), near, rock));
  }

  // Skirts (v1 ONLY — v2 uses terrain aprons per TERRAIN.md)
  if (!props) {
    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0x2d3b31, roughness: 0.94, metalness: 0.0, side: THREE.DoubleSide,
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
      const i0 = tris[t * 3] * 3, i1 = tris[t * 3 + 1] * 3, i2 = tris[t * 3 + 2] * 3;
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
    for (let i = 0; i < n; i += 2) {
      const c = track.center[i];
      const dx = p.x - c[0], dz = p.z - c[2];
      const r = track.width[i] * 0.5 + extraMargin;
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

  // Shared architectural PBR materials
  const archSteelMat = new THREE.MeshStandardMaterial({
    color: 0x1e242e, roughness: 0.36, metalness: 0.78, envMapIntensity: 1.2,
  });
  const archSteelLightMat = new THREE.MeshStandardMaterial({
    color: 0x5c6674, roughness: 0.44, metalness: 0.62, envMapIntensity: 1.0,
  });
  const archConcreteMat = new THREE.MeshStandardMaterial({
    color: 0x565e68, roughness: 0.86, metalness: 0.05,
  });
  const darkRoofMat = new THREE.MeshStandardMaterial({
    color: 0x151a22, roughness: 0.42, metalness: 0.55, envMapIntensity: 1.1,
  });
  const sponsorTex = sponsorBannerTexture();
  const sponsorMat = new THREE.MeshStandardMaterial({
    map: sponsorTex, roughness: 0.48, metalness: 0.08, side: THREE.DoubleSide,
  });

  // ------------------------------------------- Modern Stadium Grandstands + Sponsor Boards
  let mainStandOut = 1;
  let mainStraightLen = 40;
  {
    const STEP_H = 0.58, STEP_D = 1.32;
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
    if (tryStand(0, 1, mainStraightLen, 6, d0, true)) {
      mainStandOut = 1;
    } else if (tryStand(0, -1, mainStraightLen, 6, d0, true)) {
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

        // Ground-hugging foundation plinth (extends 1.8m below base.y to seal any slight slope)
        const plinth = new THREE.Mesh(boxGeo, archConcreteMat);
        plinth.scale.set(L + 0.6, 1.8, depth + 1.8);
        plinth.position.set(0, -0.88, depth * 0.5 + 0.3);
        sg.add(plinth);

        // Stepped concrete seating tiers (local +Z goes deeper away from track)
        for (let k = 0; k < tiers; k++) {
          const h = (k + 1) * STEP_H;
          const step = new THREE.Mesh(boxGeo, archConcreteMat);
          step.scale.set(L, h, STEP_D + 0.06);
          step.position.set(0, h * 0.5, k * STEP_D + STEP_D * 0.5);
          sg.add(step);
        }

        // Solid back concourse wall + architectural side wing-walls
        const backH = topTierY + 2.3;
        const backWall = new THREE.Mesh(boxGeo, archConcreteMat);
        backWall.scale.set(L + 0.4, backH, 0.55);
        backWall.position.set(0, backH * 0.5, depth + 0.3);
        sg.add(backWall);

        for (const sx of [-L * 0.5 - 0.16, L * 0.5 + 0.16]) {
          const sideW = new THREE.Mesh(boxGeo, archSteelMat);
          sideW.scale.set(0.32, backH * 0.82, depth + 0.8);
          sideW.position.set(sx, backH * 0.41, depth * 0.5 + 0.1);
          sg.add(sideW);
        }

        // Front terrace wall + translucent glass safety balustrade + brushed steel top rail
        const frontWall = new THREE.Mesh(boxGeo, archConcreteMat);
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

        seatCrowd(sg, L, tiers, STEP_H, STEP_D, seed ^ Math.round(base.x * 200));

        // Optional FIA rooftop signage crest on main grandstand
        if (isMain) {
          const crest = new THREE.Mesh(boxGeo, archSteelMat);
          crest.scale.set(Math.min(18, L * 0.45), 1.05, 0.28);
          crest.position.set(0, frontAttachY + 0.62, -1.1);
          sg.add(crest);
        }

        batchArchitecture(sg);
        group.add(sg);
      }
    }
  }

  // ------------------------------------------- Architectural Pit Complex + FIA Timing Tower
  const timingPulseMats = [];
  {
    const pitOut = -mainStandOut;
    const f0 = frame(0);
    const th0 = f0.t.clone().setY(0).normalize();
    const sh0 = new THREE.Vector3().crossVectors(upY, th0).normalize();
    const pitL = Math.max(30, Math.min(62, mainStraightLen * 0.92));
    const pitDepth = 12.5;
    const pitDist = track.width[0] * 0.5 + 11.5;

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
      pg.position.copy(base);
      pg.quaternion.copy(q);

      const boxGeo = new THREE.BoxGeometry(1, 1, 1);
      const garageH = 4.2;
      const hospH = 3.6;
      const totalH = garageH + hospH;

      // Ground-hugging concrete pit-apron foundation slab (extends below slope)
      const slab = new THREE.Mesh(boxGeo, archConcreteMat);
      slab.scale.set(pitL + 6.0, 2.0, pitDepth + 4.0);
      slab.position.set(0, -0.98, pitDepth * 0.5 - 0.5);
      pg.add(slab);

      // Lower Garage Level: recessed dark interior + glowing warm overhead garage LED bays
      const garageBack = new THREE.Mesh(boxGeo, new THREE.MeshStandardMaterial({
        color: 0x161a20, roughness: 0.72, metalness: 0.15,
      }));
      garageBack.scale.set(pitL - 0.6, garageH, pitDepth - 2.6);
      garageBack.position.set(0, garageH * 0.5, pitDepth * 0.5 + 1.1);
      pg.add(garageBack);

      const garageLedMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        color: 0x1c1e22,
        emissive: 0xfff0d2,
        emissiveIntensity: 0.92,
        roughness: 0.25,
      }), 0.92);

      const bayCount = Math.max(4, Math.min(8, Math.round(pitL / 7.5)));
      const bayW = pitL / bayCount;
      for (let b = 0; b <= bayCount; b++) {
        const bx = -pitL * 0.5 + b * bayW;
        // Heavy architectural charcoal steel bay column
        const col = new THREE.Mesh(boxGeo, archSteelMat);
        col.scale.set(0.62, garageH + 0.2, 1.8);
        col.position.set(bx, garageH * 0.5, 0.9);
        pg.add(col);

        if (b < bayCount) {
          const midX = bx + bayW * 0.5;
          // Recessed overhead garage bay LED light panel illuminating each team box
          const bayLight = new THREE.Mesh(boxGeo, garageLedMat);
          bayLight.scale.set(bayW - 1.4, 0.12, 1.35);
          bayLight.position.set(midX, garageH - 0.24, 1.15);
          pg.add(bayLight);
        }
      }

      pg.add(garageFront(bayCount, pitL, garageH, club ? "#2eaca3" : ridge ? "#ec9a29" : "#ef4034"));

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
        emissive: 0xffe4bc,
        emissiveIntensity: 0.52,
        roughness: 0.10,
        metalness: 0.24,
        clearcoat: 1.0,
        clearcoatRoughness: 0.08,
        envMapIntensity: 1.85,
      }), 0.52);

      const hospCore = new THREE.Mesh(boxGeo, [
        archSteelMat, archSteelMat, darkRoofMat, archSteelMat, archSteelMat, hospGlassMat,
      ]);
      hospCore.scale.set(pitL - 0.4, hospH, pitDepth - 1.2);
      hospCore.position.set(0, garageH + 0.62 + hospH * 0.5, pitDepth * 0.5 + 0.4);
      pg.add(hospCore);

      // Cantilevered Glass Race-Control Overhang Box aligned near Start/Finish line
      const rcBox = new THREE.Mesh(boxGeo, [
        hospGlassMat, hospGlassMat, darkRoofMat, archSteelMat, archSteelMat, hospGlassMat,
      ]);
      rcBox.scale.set(9.2, 2.95, 3.2);
      rcBox.position.set(0, garageH + 2.35, -1.15);
      pg.add(rcBox);

      // Sweeping cantilevered aerodynamic roof canopy with thin glowing cyan LED architectural edge
      const canopyY = totalH + 0.82;
      const canopy = new THREE.Mesh(boxGeo, darkRoofMat);
      canopy.scale.set(pitL + 4.4, 0.36, pitDepth + 4.8);
      canopy.position.set(0, canopyY, pitDepth * 0.5 - 1.4);
      pg.add(canopy);

      const canopyAccentMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        color: 0x0c2428,
        emissive: 0x22ebd8,
        emissiveIntensity: 0.88,
        roughness: 0.25,
      }), 0.88);
      const canopyLed = new THREE.Mesh(boxGeo, canopyAccentMat);
      canopyLed.scale.set(pitL + 4.44, 0.12, 0.12);
      canopyLed.position.set(0, canopyY - 0.04, -2.62);
      pg.add(canopyLed);

      // Low pit-wall sponsor barrier in front of garage apron (set safely back from road)
      const pwGeo = new THREE.PlaneGeometry(pitL, 0.92);
      const pwUv = pwGeo.attributes.uv;
      const pwRep = Math.max(1, Math.round(pitL / 16));
      for (let u = 0; u < pwUv.count; u++) pwUv.setX(u, pwUv.getX(u) * pwRep);
      const pwBoard = new THREE.Mesh(pwGeo, sponsorMat);
      pwBoard.position.set(0, 0.52, -2.25);
      pwBoard.rotation.y = Math.PI;
      pg.add(pwBoard);

      // ---- Sleek Vertical FIA Timing Tower Pylon next to the pit complex (track-clearance verified)
      const { rightAlong, fwdOut } = buildingBasis(th0, sh0, sideOut);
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
      const towerBase = new THREE.Mesh(boxGeo, archConcreteMat);
      towerBase.scale.set(3.2, 2.8, 2.8);
      towerBase.position.set(towerX, 0.2, towerZ);
      pg.add(towerBase);

      const towerBody = new THREE.Mesh(boxGeo, archSteelMat);
      towerBody.scale.set(2.45, towerH, 1.45);
      towerBody.position.set(towerX, towerH * 0.5 + 0.5, towerZ);
      pg.add(towerBody);

      // Tapered architectural rooftop antenna fin + cyan beacon crown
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
        emissive: 0x22f0dc,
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
      // Composite steel mast geometry (concrete plinth + tapered steel shaft + angled cantilever boom + housing)
      const plinthG = new THREE.CylinderGeometry(0.55, 0.72, 1.8, 8);
      plinthG.translate(0, 0.2, 0); // dips 0.7m below groundY/hitY for clean slope embed
      const poleG = new THREE.CylinderGeometry(0.16, 0.36, 15.6, 8);
      poleG.translate(0, 8.4, 0);
      const collarG = new THREE.CylinderGeometry(0.32, 0.32, 0.35, 8);
      collarG.translate(0, 15.6, 0);
      const boomG = new THREE.BoxGeometry(0.24, 0.28, 3.2);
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
      group.add(masts, faces);
    }
  }

  // ------------------------------------------- Digital FIA LED Marshal Flag Panels
  const marshalAnim = [];
  {
    const ledTex = marshalLedTexture();
    const yellowFrameMat = new THREE.MeshStandardMaterial({
      color: 0xf2c822, roughness: 0.42, metalness: 0.18,
    });
    const postGeo = new THREE.CylinderGeometry(0.065, 0.085, 3.1, 8);
    postGeo.translate(0, 0.85, 0); // dips 0.7m below ground for solid slope seating
    const frameGeo = new THREE.BoxGeometry(1.16, 1.16, 0.14);
    frameGeo.translate(0, 2.52, 0);
    const screenGeo = new THREE.PlaneGeometry(0.96, 0.96);
    screenGeo.rotateY(Math.PI); // face -Z toward approaching cars
    screenGeo.translate(0, 2.52, -0.078);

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

    // 3 phase-offset marshal LED materials so corners pulse with organic live circuit rhythm
    const panelMats = [0, 1, 2].map((phaseIdx) => {
      const m = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
        color: 0x0a1412,
        map: ledTex,
        emissiveMap: ledTex,
        emissive: new THREE.Color(0x18e898),
        emissiveIntensity: 0.95,
        roughness: 0.24,
        metalness: 0.12,
      }), 0.95);
      marshalAnim.push({ mat: m, phase: phaseIdx * 2.094 });
      return m;
    });

    panelIndices.forEach((idx, k) => {
      const f = frame(idx);
      const out = -insideSign(idx);
      const p = f.c.clone().addScaledVector(f.side, out * (track.width[idx] * 0.5 + 3.2));
      if (!clearOfProps(p, 1.2)) return;
      const hit = groundHit(p.x, p.z);
      if (hit && Math.abs(hit.face.normal.y) >= APRON_COS) p.y = hit.point.y;
      const pg = new THREE.Group();
      pg.position.copy(p);
      pg.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(f.side, f.u, f.t));
      pg.rotateY(-out * 0.18); // subtle toe-in toward approaching drivers
      pg.add(
        new THREE.Mesh(postGeo, archSteelMat),
        new THREE.Mesh(frameGeo, yellowFrameMat),
        new THREE.Mesh(screenGeo, panelMats[k % panelMats.length]),
      );
      group.add(pg);
    });
  }

  // ------------------------------------------- Conifers + Broadleaves
  const conifers = [], broads = [], woodland = [];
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
    const entry = {
      p,
      slopeX: hit?.slopeX ?? 0, slopeZ: hit?.slopeZ ?? 0,
      scale: scaleMin + rand() * scaleSpan,
      stretchY: 0.92 + rand() * 0.28,
      rot: rand() * Math.PI * 2,
      leanX: (rand() - 0.5) * 0.08,
      leanZ: (rand() - 0.5) * 0.08,
    };
    (distant ? woodland : rand() < (club ? .23 : ridge ? .52 : .74) ? conifers : broads).push(entry);
  };

  // Near-track woodland belt
  for (let i = 0; i < n; i += 2 + ((rand() * 3) | 0)) {
    for (const s of [-1, 1]) {
      if (rand() < 0.12) continue;
      const f = frame(i);
      const lat = track.width[i] * 0.5 + 11.5 + rand() * 19;
      const p = f.c.clone()
        .addScaledVector(f.side, s * lat)
        .addScaledVector(f.t, (rand() - 0.5) * 5.0);
      tryTree(p, .84, .97);
    }
  }
  // Secondary deeper alpine forest clusters for lush valley depth
  for (let i = 0; i < n; i += 3) {
    for (const s of [-1, 1]) {
      if (rand() < 0.14) continue;
      const f = frame(i);
      const lat = track.width[i] * 0.5 + 32 + rand() * 32;
      for (let k = 0; k < 4; k++) {
        const p = f.c.clone()
          .addScaledVector(f.side, s * (lat + k * 4.5))
          .addScaledVector(f.t, (rand() - 0.5) * 22);
        tryTree(p, 1.08, 1.65, true);
      }
    }
  }

  const barkMat = new THREE.MeshStandardMaterial({ color: 0x3b2c22, roughness: 0.95, metalness: 0.0 });
  const leafMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: woodlandAtlas(), alphaTest: 0.44, side: THREE.DoubleSide,
    roughness: 0.89, metalness: 0.0, envMapIntensity: 0.42,
  });
  // Leaves scatter light on both faces. Keep their normal tilted toward
  // skylight on the back as well to avoid black seams at crossed branches.
  leafMat.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <normal_fragment_begin>", `
      #include <normal_fragment_begin>
      vec3 skyDirection = mat3(viewMatrix) * vec3(0., 1., 0.);
      // Soften back-facing leaf transitions while preserving a little volume.
      normal = normalize(normal + (5.4 - dot(normal, skyDirection)) * skyDirection);
    `);
  };
  const m4t = new THREE.Matrix4(), qt = new THREE.Quaternion(), eut = new THREE.Euler();
  const svt = new THREE.Vector3();

  if (woodland.length) {
    const geo = woodlandGeometry(false, true);
    const forest = new THREE.InstancedMesh(geo, leafMat, woodland.length);
    const tint = new THREE.Color();
    woodland.forEach((tr, k) => {
      qt.setFromEuler(eut.set(tr.leanX, tr.rot, tr.leanZ));
      svt.set(tr.scale, tr.scale * tr.stretchY, tr.scale);
      forest.setMatrixAt(k, m4t.compose(tr.p, qt, svt));
      forest.setColorAt(k, tint.setHex(club ? 0x72844c : 0x506940).multiplyScalar(0.58 + rand() * 0.85));
    });
    group.add(forest);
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
    group.add(patches);
  }

  if (conifers.length) {
    const trunkGeo = new THREE.CylinderGeometry(0.075, 0.145, 2.2, 7);
    trunkGeo.translate(0, 0.70, 0);
    const canopyGeo = woodlandGeometry(false, false);
    const trunks = new THREE.InstancedMesh(trunkGeo, barkMat, conifers.length);
    const canopies = new THREE.InstancedMesh(canopyGeo, leafMat, conifers.length);
    const pineCols = [0x465d40, 0x536c3f, 0x576837, 0x465f45, 0x556b38, 0x455841].map((c) => new THREE.Color(c));
    conifers.forEach((tr, k) => {
      eut.set(tr.leanX, tr.rot, tr.leanZ);
      qt.setFromEuler(eut);
      svt.set(tr.scale, tr.scale * tr.stretchY, tr.scale);
      m4t.compose(tr.p, qt, svt);
      trunks.setMatrixAt(k, m4t);
      canopies.setMatrixAt(k, m4t);
      canopies.setColorAt(k, pineCols[(rand() * pineCols.length) | 0]);
    });
    group.add(trunks, canopies);
  }

  if (broads.length) {
    const trunkGeo = new THREE.CylinderGeometry(0.10, 0.18, 2.5, 7);
    trunkGeo.translate(0, 0.85, 0);
    const crownGeo = woodlandGeometry(true, false);
    const trunks = new THREE.InstancedMesh(trunkGeo, barkMat, broads.length);
    const crowns = new THREE.InstancedMesh(crownGeo, leafMat, broads.length);
    const broadCols = (ridge
      ? [0xb66c30, 0x865328, 0xc8a039, 0x9a4720, 0x806230, 0x879439]
      : [0x567e3b, 0x678849, 0x829746, 0x929337, 0x5c8b4c, 0x86a452]).map((c) => new THREE.Color(c));
    broads.forEach((tr, k) => {
      eut.set(tr.leanX, tr.rot, tr.leanZ);
      qt.setFromEuler(eut);
      svt.set(tr.scale, tr.scale * tr.stretchY, tr.scale);
      m4t.compose(tr.p, qt, svt);
      trunks.setMatrixAt(k, m4t);
      crowns.setMatrixAt(k, m4t);
      crowns.setColorAt(k, broadCols[(rand() * broadCols.length) | 0]);
    });
    group.add(trunks, crowns);
  }

  // ------------------------------------------- Collision-Exact Barriers (v2) / Heuristics (v1)
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, vertexColors:true, roughness: 0.78, metalness: 0.05, envMapIntensity: 0.55,
  });

  if (props) {
    // Type 0: Ribbed Tire Wall Stacks (exact pr.pos, pr.yaw, pr.half collision bounds!)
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
      const red = new THREE.Color(0xb1231e), white = new THREE.Color(0xc2c3be);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
      const dir = new THREE.Vector3(), p = new THREE.Vector3(), s = new THREE.Vector3();
      let k = 0;
      for (const it of items) {
        const { pr } = it;
        q.setFromAxisAngle(upY, pr.yaw);
        dir.set(it.alongX ? 1 : 0, 0, it.alongX ? 0 : 1).applyQuaternion(q);
        s.set(it.alongX ? it.rLong : it.r, it.levelH, it.alongX ? it.r : it.rLong);
        const bottomY = pr.pos[1] - pr.half[1];
        for (let c = 0; c < it.cols; c++) {
          for (let lev = 0; lev < it.levels; lev++) {
            p.set(pr.pos[0], 0, pr.pos[2])
              .addScaledVector(dir, -it.halfLong + (2 * c + 1) * it.rLong);
            p.y = bottomY + (lev + 0.5) * it.levelH;
            m4.compose(p, q, s);
            barrier.setMatrixAt(k, m4);
            barrier.setColorAt(k, (c + lev) % 2 ? red : white);
            k++;
          }
        }
      }
      group.add(barrier);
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
      const red = new THREE.Color(0xb1231e), white = new THREE.Color(0xc2c3be);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
      const sc = new THREE.Vector3(0.55, 0.55, 0.55);
      const pos = new THREE.Vector3();
      stacks.forEach((st, k) => {
        for (const level of [0, 1]) {
          pos.copy(st.p).addScaledVector(st.u, 0.28 + level * 0.56);
          m4.compose(pos, q, sc);
          barrier.setMatrixAt(2 * k + level, m4);
          barrier.setColorAt(2 * k + level, (k + level) % 2 ? red : white);
        }
      });
      group.add(barrier);
    }
  }

  // ------------------------------------------- Raked FIA Pebble Gravel-Trap Run-Off Beds
  {
    const gMaps = gravelTrapPBRMaps();
    const gravel = new Set();
    const pos = [], uvs = [], col = [], gidx = [];
    const tintBase = new THREE.Color(0xd2c8b0);
    for (const z of zones.slice(0, 4)) {
      const out = -insideSign(z.peakIdx);
      const rIn = out > 0 ? 2 : 1, rOut = out > 0 ? 3 : 0;
      const i0 = (z.start - 3 + n) % n;
      const len = Math.min(n, z.len + 6);
      const vbase = pos.length / 3;
      const A = new THREE.Vector3(), B = new THREE.Vector3(), u = new THREE.Vector3();
      for (let s = 0; s < len; s++) {
        const i = (i0 + s) % n;
        gravel.add(2*i + Number(out>0));
        u.set(track.up[i][0], track.up[i][1], track.up[i][2]);
        A.fromArray(track.verts, (i * 4 + rIn) * 3);
        B.fromArray(track.verts, (i * 4 + rOut) * 3);
        const wSpan = A.distanceTo(B);
        for (const f of [0.05, 0.5, 0.92]) {
          const p = A.clone().lerp(B, f).addScaledVector(u, 0.048);
          pos.push(p.x, p.y, p.z);
          uvs.push((s * 2.5) / 3.0, (f * wSpan) / 3.0);
          const m = 0.92 + (rand() - 0.5) * 0.12;
          col.push(tintBase.r * m, tintBase.g * m, tintBase.b * m);
        }
        if (s) {
          const a = vbase + (s - 1) * 3, b = vbase + s * 3;
          for (let k = 0; k < 2; k++) gidx.push(a + k, b + k, a + k + 1, a + k + 1, b + k, b + k + 1);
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
      const gravelMesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
        map: gMaps.map,
        normalMap: gMaps.normalMap,
        normalScale: new THREE.Vector2(0.48, 0.48),
        vertexColors: true,
        roughness: 0.96,
        metalness: 0.0,
        envMapIntensity: 0.35,
        side: THREE.DoubleSide,
      }));
      gravelMesh.receiveShadow = true;
      group.add(gravelMesh);
    }
    group.userData.focusVerge = plantedVerge(track, group, gravel, kappa);
  }

  // ------------------------------------------- Corrugated Galvanized Armco + I-Posts + Precast Walls + Catch-Fence
  const galvTex = galvanizedMetalTexture();
  const armcoMat = new THREE.MeshStandardMaterial({
    color: 0xc4cdd8,
    map: galvTex,
    metalness: 0.84,
    roughness: 0.28,
    envMapIntensity: 1.35,
    side: THREE.DoubleSide,
  });
  const postSteelMat = new THREE.MeshStandardMaterial({
    color: 0x4c545e, metalness: 0.62, roughness: 0.48,
  });

  if (props) {
    // The generated shoulder ends at 8 m. Anchor fencing on the apron beyond
    // that boundary on long straights only, leaving turn runoffs unobstructed.
    const spans = [];
    for (const sign of [-1, 1]) {
      let run = [];
      const flush = () => {
        if (run.length >= 5) {
          for (let j = 1; j < run.length; j++) spans.push([run[j - 1], run[j]]);
        }
        run = [];
      };
      for (let i = 0; i < n; i += 2) {
        if (Math.abs(kappa[i]) > 0.003 || Math.min(i, n - i) < 16) {
          flush();
          continue;
        }
        const f = frame(i);
        const p = f.c.addScaledVector(f.side, sign * (track.width[i] / 2 + 8.85));
        const hit = groundHit(p.x, p.z);
        if (!hit || hit.face.normal.y < APRON_COS || !clearOfTrack(p, 8.1)
          || !clearOfProps(p, 3) || !clearOfBuildings(p, 0.6)) {
          flush();
          continue;
        }
        p.y = hit.point.y;
        const prev = run.at(-1);
        if (prev) {
          const middle = prev.clone().lerp(p, 0.5);
          const ground = groundHit(middle.x, middle.z);
          if (!ground || Math.abs(ground.point.y - middle.y) > 0.07
            || Math.abs(p.y - prev.y) > 0.6 || !clearOfTrack(middle, 8.1)) flush();
        }
        run.push(p);
      }
      flush();
    }
    straightFencing(group, spans, postSteelMat, armcoMat);

    // Type 1: W-Profile Galvanized Armco (exact pr.pos, pr.yaw, pr.half) + I-posts + reflector chevrons
    const armco = props.filter((p) => p.type === 1);
    if (armco.length) {
      const loop = [
        [1, 0], [0.52, 1], [0, 0.267], [-0.52, 1], [-1, 0],
        [-0.52, -1], [0, -0.267], [0.52, -1],
      ];
      const m = loop.length;
      const rp = new Float32Array(m * 2 * 3);
      const ruv = new Float32Array(m * 2 * 2);
      loop.forEach(([y, z], k) => {
        rp.set([-1, y, z], k * 6);
        rp.set([1, y, z], k * 6 + 3);
        const vCoord = k / m;
        ruv.set([0, vCoord], k * 4);
        ruv.set([2, vCoord], k * 4 + 2);
      });
      const ridx = [];
      for (let k = 0; k < m; k++) {
        const j = (k + 1) % m;
        ridx.push(2 * k, 2 * k + 1, 2 * j, 2 * j, 2 * k + 1, 2 * j + 1);
      }
      const railGeo = new THREE.BufferGeometry();
      railGeo.setAttribute("position", new THREE.BufferAttribute(rp, 3));
      railGeo.setAttribute("uv", new THREE.BufferAttribute(ruv, 2));
      railGeo.setIndex(ridx);
      railGeo.computeVertexNormals();

      const railMesh = new THREE.InstancedMesh(railGeo, armcoMat, armco.length);
      const postXfs = [];
      const chevXfs = [];
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
      const p = new THREE.Vector3(), s = new THREE.Vector3(), dirX = new THREE.Vector3();

      armco.forEach((pr, k) => {
        q.setFromAxisAngle(upY, pr.yaw);
        p.set(pr.pos[0], pr.pos[1], pr.pos[2]);
        s.set(pr.half[0], pr.half[1], pr.half[2]);
        m4.compose(p, q, s);
        railMesh.setMatrixAt(k, m4);

        // Vertical steel I-posts tucked cleanly inside Armco centerline every ~2.2m
        const alongX = pr.half[0] >= pr.half[2];
        const halfLen = alongX ? pr.half[0] : pr.half[2];
        const pCount = Math.max(1, Math.min(24, Math.floor((halfLen * 2) / 2.2) + 1));
        dirX.set(alongX ? 1 : 0, 0, alongX ? 0 : 1).applyQuaternion(q);
        for (let pi = 0; pi < pCount; pi++) {
          const frac = pCount === 1 ? 0 : -1 + (2 * pi) / (pCount - 1);
          const off = frac * Math.max(0, halfLen - 0.15);
          const postP = new THREE.Vector3(pr.pos[0], pr.pos[1] - pr.half[1] * 0.25, pr.pos[2])
            .addScaledVector(dirX, off);
          postXfs.push({ p: postP, q: q.clone(), h: pr.half[1] * 1.95 });
          // Red/white retro-reflective top delineator chevron on alternating posts
          if ((pi + k) % 2 === 0) {
            const chevP = new THREE.Vector3(pr.pos[0], pr.pos[1] + pr.half[1] + 0.09, pr.pos[2])
              .addScaledVector(dirX, off);
            chevXfs.push({ p: chevP, q: q.clone(), red: (pi % 2) === 0 });
          }
        }
      });
      group.add(railMesh);

      if (postXfs.length) {
        const iPostGeo = new THREE.BoxGeometry(0.11, 1.0, 0.11);
        const posts = new THREE.InstancedMesh(iPostGeo, postSteelMat, postXfs.length);
        const scP = new THREE.Vector3();
        postXfs.forEach((xf, idx) => {
          scP.set(1, xf.h, 1);
          m4.compose(xf.p, xf.q, scP);
          posts.setMatrixAt(idx, m4);
        });
        group.add(posts);
      }
      if (chevXfs.length) {
        const chevGeo = new THREE.BoxGeometry(0.14, 0.16, 0.06);
        const chevMat = new THREE.MeshStandardMaterial({
          color: 0xffffff, emissive: 0x382020, emissiveIntensity: 0.35, roughness: 0.32, metalness: 0.1,
        });
        const chevs = new THREE.InstancedMesh(chevGeo, chevMat, chevXfs.length);
        const cRed = new THREE.Color(0xe62c22), cWht = new THREE.Color(0xf4f7fc);
        const one = new THREE.Vector3(1, 1, 1);
        chevXfs.forEach((xf, idx) => {
          m4.compose(xf.p, xf.q, one);
          chevs.setMatrixAt(idx, m4);
          chevs.setColorAt(idx, xf.red ? cRed : cWht);
        });
        group.add(chevs);
      }
    }

    // Type 2: Weathered Precast FIA Concrete Walls (exact pr.pos, pr.yaw, pr.half) + Catch-Fence Uprights
    const walls = props.filter((p) => p.type === 2);
    if (walls.length) {
      const cMaps = concreteWallPBRMaps();
      const wallGeo = new THREE.BoxGeometry(2, 2, 2);
      const wallMat = new THREE.MeshStandardMaterial({
        map: cMaps.map,
        normalMap: cMaps.normalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughness: 0.84,
        metalness: 0.06,
      });
      const wallMesh = new THREE.InstancedMesh(wallGeo, wallMat, walls.length);
      const fencePosts = [];
      const fenceRails = [];
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
      const p = new THREE.Vector3(), s = new THREE.Vector3(), dirW = new THREE.Vector3();

      walls.forEach((pr, k) => {
        q.setFromAxisAngle(upY, pr.yaw);
        p.set(pr.pos[0], pr.pos[1], pr.pos[2]);
        s.set(pr.half[0], pr.half[1], pr.half[2]);
        m4.compose(p, q, s);
        wallMesh.setMatrixAt(k, m4);

        // Subtle FIA debris catch-fence steel uprights & tension cables rising above wall top
        const alongX = pr.half[0] >= pr.half[2];
        const halfLen = alongX ? pr.half[0] : pr.half[2];
        const topY = pr.pos[1] + pr.half[1];
        const fCount = Math.max(2, Math.min(20, Math.floor((halfLen * 2) / 3.4) + 1));
        dirW.set(alongX ? 1 : 0, 0, alongX ? 0 : 1).applyQuaternion(q);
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
      });
      group.add(wallMesh);

      if (fencePosts.length) {
        const upGeo = new THREE.CylinderGeometry(0.035, 0.045, 2.7, 6);
        upGeo.translate(0, 1.35, 0);
        const fMesh = new THREE.InstancedMesh(upGeo, postSteelMat, fencePosts.length);
        const one = new THREE.Vector3(1, 1, 1);
        fencePosts.forEach((xf, idx) => {
          m4.compose(xf.p, xf.q, one);
          fMesh.setMatrixAt(idx, m4);
        });
        group.add(fMesh);
      }
      if (fenceRails.length) {
        const wireGeo = new THREE.BoxGeometry(1, 0.028, 1);
        const wireMat = new THREE.MeshStandardMaterial({
          color: 0x8a95a2, metalness: 0.78, roughness: 0.35,
        });
        const wMesh = new THREE.InstancedMesh(wireGeo, wireMat, fenceRails.length);
        const sw = new THREE.Vector3();
        fenceRails.forEach((xf, idx) => {
          sw.set(xf.sx, 1, xf.sz);
          m4.compose(xf.p, xf.q, sw);
          wMesh.setMatrixAt(idx, m4);
        });
        group.add(wMesh);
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
      const postGeo = new THREE.BoxGeometry(0.14, 0.95, 0.10);
      postGeo.translate(0, 0.32, 0);
      const postMesh = new THREE.InstancedMesh(postGeo, postSteelMat, use.length);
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
      group.add(railMesh, postMesh);
    }
  }

  // ------------------------------------------- Open Space-Frame FIA Start/Finish Timing Gantry
  const startLightMats = [];
  {
    const f = frame(0);
    const gantry = new THREE.Group();
    gantry.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(f.side, f.u, f.t));
    gantry.position.copy(f.c);

    const postX = track.width[0] * 0.5 + 1.85;
    const bridgeY = 6.2;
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
      const tiers = 5;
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

      // Beveled Concrete Plinth Foundation
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(1.32, 1.35, 1.36), archConcreteMat);
      plinth.position.set(cxP, 0.25, 0);
      gantry.add(plinth);
      const collarStripe = new THREE.Mesh(
        new THREE.BoxGeometry(1.36, 0.22, 1.40),
        new THREE.MeshStandardMaterial({ color: 0xe6be24, roughness: 0.55 }),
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

    // Dual-Sided 1024×256 Glowing LED Timing Fascia Banner (faces BOTH -Z and +Z!)
    const bannerTex = gantryBannerTexture();
    const bannerMat = registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
      map: bannerTex,
      emissiveMap: bannerTex,
      emissive: 0xffffff,
      emissiveIntensity: 0.65,
      roughness: 0.34,
      metalness: 0.14,
    }), 0.65);
    const bannerW = Math.min(2 * postX - 1.4, 9.6);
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
    const podBar = new THREE.Mesh(new THREE.BoxGeometry(4.1, 0.84, 0.26), archSteelMat);
    podBar.position.set(0, 4.92, -0.52);
    gantry.add(podBar);
    // Twin vertical drop hangers connecting light bar to truss bridge
    for (const hx of [-1.45, 1.45]) {
      const hanger = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.82, 0.12), archSteelMat);
      hanger.position.set(hx, 5.65, -0.46);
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
      for (const py of [5.10, 4.74]) {
        const hood = new THREE.Mesh(hoodGeo, hoodMat);
        hood.position.set(px, py, -0.76);
        gantry.add(hood);

        const lamp = new THREE.Mesh(lensGeo, lm);
        lamp.position.set(px, py, -0.66);
        lamp.rotation.y = Math.PI; // face approaching driver (-Z)
        gantry.add(lamp);
      }
      startLightMats.push(lm);
    }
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
        m.color.setHex(0x160606);
        m.emissive.setHex(0x280505);
        m.emissiveIntensity = 0.08;
      }
    }
  };

  // One instanced hardware batch and at most four face batches per circuit.
  {
    const hardware = mergeSimpleGeos([
      new THREE.BoxGeometry(1, 1.24, 0.095).translate(0, 1.62, 0),
      ...[-0.32, 0.32].map(x => new THREE.BoxGeometry(0.045, 1.95, 0.08).translate(x, 0.10, 0)),
    ]);
    const face = new THREE.PlaneGeometry(0.966, 1.17).translate(0, 1.62, 0.050);
    const supports = [], turns = [], byDesign = new Map();
    const place = (index, fraction, direction, meters, number) => {
      const f = frame(index), next = (index + 1) % n;
      f.c.lerp(v3(track.center[next]), fraction);
      f.t.lerp(v3(track.tangent[next]), fraction).normalize();
      f.u.lerp(v3(track.up[next]), fraction).normalize();
      f.side.crossVectors(f.u, f.t).normalize();
      const half = THREE.MathUtils.lerp(track.width[index], track.width[next], fraction) / 2;
      const width = meters ? 1.95 : 2.45;
      const p = new THREE.Vector3();
      // Outside of a right turn is the driver's left (+side). Keep each post
      // embedded even on the sloping shoulder, clear of barriers and other loops.
      for (const extra of meters ? [2.65, 4.0] : [3.9, 5.2, 6.5]) {
        p.copy(f.c).addScaledVector(f.side, direction * (half + extra));
        if (!clearOfTrack(p, 1.6) || !clearOfProps(p, width / 2)) continue;
        const hit = groundHit(p.x, p.z);
        if (props && (!hit || hit.face.normal.y < APRON_COS)) continue;
        p.y = hit ? hit.point.y : p.y - extra * 1.2 / 8;
        // +Z is the front face. Toe toward the approaching driver's sightline.
        const normal = f.t.clone().negate().addScaledVector(f.side, -direction * (meters ? 0.20 : 0.75));
        normal.y = 0;
        normal.normalize();
        const right = new THREE.Vector3().crossVectors(upY, normal);
        const xf = new THREE.Matrix4().makeBasis(right, upY, normal)
          .scale(new THREE.Vector3(width, 1, 1)).setPosition(p);
        if (meters) {
          if (!byDesign.has(meters)) byDesign.set(meters, []);
          byDesign.get(meters).push(xf);
        } else {
          turns.push({ xf, direction, number });
        }
        supports.push(xf);
        break;
      }
    };
    for (const b of guide.boards) place(b.index, b.fraction, b.direction, b.meters);
    guide.turns.forEach((turn, i) => place(turn.peakIdx, 0, turn.direction, 0, i + 1));
    if (turns.length) group.add(turnSigns(face, turns));
    const batch = (name, geo, mat, transforms) => {
      const mesh = new THREE.InstancedMesh(geo, mat, transforms.length);
      mesh.name = name;
      transforms.forEach((xf, i) => mesh.setMatrixAt(i, xf));
      group.add(mesh);
    };
    if (supports.length) batch("Circuit marker supports", hardware, postSteelMat, supports);
    for (const [key, transforms] of byDesign) {
      const texture = brakeBoardTexture(key);
      const mat = new THREE.MeshStandardMaterial({
        map: texture, emissiveMap: texture, emissive: 0xffffff,
        emissiveIntensity: 0.38, roughness: 0.64,
      });
      batch(key + " m", face, mat, transforms);
    }
  }

  // ------------------------------------------- Dynamic Circuit Life Hook (zero per-frame allocations)
  const _colDryA = new THREE.Color(0x16e896);
  const _colDryB = new THREE.Color(0x20dcd6);
  const _colWetA = new THREE.Color(0xffb818);
  const _colWetB = new THREE.Color(0x2298ff);
  const _colMix = new THREE.Color();

  group.userData.updateAmbience = (timeSec = 0, wetness = 0) => {
    const t = timeSec || 0;
    const w = wetness > 1 ? 1 : wetness < 0 ? 0 : (wetness || 0);
    // Digital FIA LED marshal flag panels: emerald/cyan dry telemetry pulse -> amber/blue wet caution
    for (let i = 0; i < marshalAnim.length; i++) {
      const entry = marshalAnim[i];
      const pulse = 0.5 + 0.5 * Math.sin(t * 3.6 + entry.phase);
      const bright = 0.62 + 0.38 * pulse;
      if (w > 0.35) {
        const blink = 0.5 + 0.5 * Math.sin(t * 6.0 + entry.phase);
        _colMix.copy(_colWetA).lerp(_colWetB, blink * 0.45);
      } else {
        _colMix.copy(_colDryA).lerp(_colDryB, pulse * 0.55);
      }
      entry.mat.emissive.copy(_colMix).multiplyScalar(bright);
    }
    // Subtle FIA timing tower accent heartbeat
    for (let i = 0; i < timingPulseMats.length; i++) {
      const hb = 0.74 + 0.26 * Math.sin(t * 2.2 + i);
      timingPulseMats[i].emissive.setRGB(0.13 * hb, 0.94 * hb, 0.86 * hb);
    }
  };

  group.traverse((o) => {
    if (o.isInstancedMesh) {
      o.instanceMatrix.needsUpdate = true;
      o.computeBoundingSphere();
    }
  });

  return group;
}
