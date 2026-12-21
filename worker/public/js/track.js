// TRK1 parser (CONTRACTS §8) + 2026 AAA PBR three.js track surface & geometry + F1 broadcast minimap.
// Features:
//   • 1024×1024 multi-scale procedural PBR asphalt suite (albedo + Sobel tangent normal + roughness)
//     with coarse basalt/granite aggregate, longitudinal paver tracks & sealed tar-crack veins;
//   • 512×512 seamless 4-channel world-space puddle basin & macro-weathering noise texture;
//   • Custom MeshPhysicalMaterial onBeforeCompile shader ('ApexAsphalt2026'): world-space macro
//     breakup (zero straightaway tiling), vertex-attribute rubbered racing line & braking streaks,
//     dynamic standing water puddles (uWetness, uTime) with darkened wet porous albedo, mirror
//     clearcoat reflections & animated raindrop/wind micro-ripples;
//   • 3D sculpted 5-profile sawtooth chamfered FIA kerbs with 512×256 concrete/scuff PBR maps;
//   • Weathered FIA track-limit lines, straightaway verge accents, checkered start/finish strip,
//     staggered F1 starting grid boxes, and multi-tone mowed alpine turf + grass normal map;
//   • Crisp F1 broadcast-style Minimap with racing stroke, checkered start bar, heading chevron & ghost.
import * as THREE from "../vendor/three.module.js";
import { applyWorldAtmosphere, WORLD_ATMO } from "./lighting.js";

/** Deterministically infer circuit biome ("alpine" | "eifel" | "moab") from TRK1 hash. */
export function inferCircuitBiome(track, hash = null) {
  const h = hash ?? (track?.bytes ? fnv1a64(track.bytes) : 0n);
  if (h === 0x1af3d34e95b4c727n) return "eifel";
  if (h === 0xa536a86bb2ea2e20n) return "moab";
  return "alpine";
}

/** Shared biome turf & meadow color palette used by both track.js apron and ambience.js valley ground. */
export function getBiomeGrassPalette(biome = "alpine") {
  if (biome === "eifel") {
    return {
      richHex: 0x566c3d,
      deepHex: 0x3e522f,
      vergeHex: 0x625335,
      outerHex: 0x3a4c2c,
      lush: [0.68, 0.87, 0.54],
      dry: [1.14, 0.94, 0.54],
      moss: [0.46, 0.63, 0.44],
      verge: [0.88, 0.78, 0.60],
      mowAmp: 0.058,
    };
  }
  if (biome === "moab") {
    return {
      richHex: 0x925e3b,
      deepHex: 0x854c2f,
      vergeHex: 0xa6623b,
      outerHex: 0x82482c,
      lush: [0.96, 0.67, 0.44],
      dry: [1.24, 0.72, 0.42],
      moss: [0.84, 0.57, 0.38],
      verge: [1.14, 0.68, 0.44],
      mowAmp: 0.010,
    };
  }
  return {
    richHex: 0x607346,
    deepHex: 0x445635,
    vergeHex: 0x6a5a37,
    outerHex: 0x3f5031,
    lush: [0.74, 0.90, 0.62],
    dry: [1.20, 0.97, 0.57],
    moss: [0.52, 0.68, 0.48],
    verge: [0.96, 0.86, 0.68],
    mowAmp: 0.054,
  };
}

/**
 * Shared world-space meadow/scrub breakup shader + mowed verge striping + world atmosphere.
 * Used identically on track.js terrain apron (`trackApron: true`) and ambience.js valley ground
 * (`trackApron: false`) so the apron melts invisibly into the valley floor with zero seam or tiling.
 */
export function applyMeadowTurfShader(mat, opts = {}) {
  const biome = opts.biome || "alpine";
  const trackApron = Boolean(opts.trackApron);
  const cloudStrength = opts.cloudStrength ?? 0.65;
  const pal = getBiomeGrassPalette(biome);
  const wetnessUniform = opts.wetnessUniform || { value: 0.0 };
  const cacheKey = opts.cacheKey || `ApexMeadowTurf2026_v3_${biome}_${trackApron ? "apron" : "valley"}`;
  const prevCompile = mat.onBeforeCompile;

  mat.customProgramCacheKey = () => cacheKey;
  mat.userData.turfWetness = wetnessUniform;
  mat.onBeforeCompile = function (shader, renderer) {
    prevCompile?.call(this, shader, renderer);
    shader.uniforms.uTurfLush = { value: new THREE.Vector3(...pal.lush) };
    shader.uniforms.uTurfDry = { value: new THREE.Vector3(...pal.dry) };
    shader.uniforms.uTurfMoss = { value: new THREE.Vector3(...pal.moss) };
    shader.uniforms.uTurfVerge = { value: new THREE.Vector3(...pal.verge) };
    shader.uniforms.uTurfMowAmp = { value: trackApron ? pal.mowAmp : 0.0 };
    shader.uniforms.uTurfWetness = wetnessUniform;

    const vertDecl = trackApron
      ? "attribute float aMow;\nattribute float aVergeEdge;\nvarying vec3 vTurfWorld;\nvarying float vTurfMow;\nvarying float vTurfEdge;\n"
      : "varying vec3 vTurfWorld;\n";
    const vertAssign = trackApron
      ? "#include <begin_vertex>\nvTurfWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvTurfMow = aMow;\nvTurfEdge = aVergeEdge;"
      : "#include <begin_vertex>\nvTurfWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;";

    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${vertDecl}`)
      .replace("#include <begin_vertex>", vertAssign);

    const fragDecl = `
uniform vec3 uTurfLush;
uniform vec3 uTurfDry;
uniform vec3 uTurfMoss;
uniform vec3 uTurfVerge;
uniform float uTurfMowAmp;
uniform float uTurfWetness;
varying vec3 vTurfWorld;
${trackApron ? "varying float vTurfMow;\nvarying float vTurfEdge;" : ""}
`;
    const mowSnippet = trackApron
      ? `
      if (uTurfMowAmp > 0.001 && vTurfMow > 0.01) {
        float mowCoord = (turfWp.x * 0.78 + turfWp.y * 0.62) * 1.95;
        float mowAA = 1.0 - smoothstep(0.18, 0.95, fwidth(mowCoord));
        float mowBand = sin(mowCoord) * mowAA * vTurfMow * uTurfMowAmp;
        meadowTint *= (1.0 + mowBand);
      }
      `
      : "";
    const innerVergeWearSnippet = trackApron
      ? `
      // Smooth organic concrete-dust & compacted gravel shoulder transition beside the road edge
      float innerVerge = smoothstep(0.885, 0.996, vTurfEdge + (fieldFine.r - 0.5) * 0.062 + (fieldBlade.g - 0.5) * 0.028);
      float concreteLip = smoothstep(0.965, 0.999, vTurfEdge + (fieldFine.g - 0.5) * 0.018);
      vec3 wornGravel = uTurfVerge * (0.72 + 0.48 * fieldBlade.r);
      vec3 shoulderDust = mix(wornGravel, vec3(0.56, 0.55, 0.52), concreteLip * 0.42);
      meadowTint = mix(meadowTint, shoulderDust, innerVerge * (0.58 + 0.26 * fieldFine.g));
      `
      : "";
    const vergeColorSnippet = trackApron
      ? `
      #ifdef USE_COLOR
        float vergeMask = smoothstep(0.76, 1.06, vColor.r / max(vColor.g, 0.001));
        vec3 gravelVerge = uTurfVerge * (0.76 + 0.46 * fieldFine.g);
        meadowTint = mix(meadowTint, gravelVerge, vergeMask * (0.44 + 0.36 * fieldFine.r));
      #endif
      `
      : "";

      const moabStrataSnippet = biome === "moab"
      ? `
      // Continuous warm Sedona red-ochre / terracotta rocky ground strata across both bend aprons & valley floor
      float moabRock = smoothstep(0.28, 0.78, fieldMacro.r * 0.55 + fieldBroad.r * 0.45 + (fieldDetail.b - 0.5) * 0.32);
      float moabVein = smoothstep(0.45, 0.86, fieldFine.r * 0.58 + fieldBlade.r * 0.42);
      vec3 moabOchre = vec3(1.16, 0.66, 0.40);
      vec3 moabTerra = vec3(0.94, 0.48, 0.28);
      meadowTint = mix(meadowTint, mix(moabTerra, moabOchre, moabRock), 0.52 + 0.24 * moabVein);
      `
      : "";

    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${fragDecl}`)
      .replace("#include <color_fragment>", `
      #include <color_fragment>
      vec2 turfWp = vTurfWorld.xz;
      // 5 rotated non-aligned world-space octaves eliminate carpet tiling and add fine close-range blade grit
      vec3 fieldBroad  = texture2D(map, mat2(0.0102, -0.0064, 0.0064, 0.0102) * turfWp + vec2(0.13, 0.59)).rgb;
      vec3 fieldMacro  = texture2D(map, mat2(0.036, 0.021, -0.021, 0.036) * turfWp + vec2(0.47, 0.23)).rgb;
      vec3 fieldDetail = texture2D(map, mat2(0.118, 0.079, -0.079, 0.118) * turfWp + vec2(0.71, 0.19)).rgb;
      vec3 fieldFine   = texture2D(map, mat2(-0.34, 0.29, -0.29, -0.34) * turfWp + vec2(0.31, 0.77)).rgb;
      vec3 fieldBlade  = texture2D(map, mat2(1.18, -0.84, 0.84, 1.18) * turfWp + vec2(0.53, 0.17)).rgb;

      float broad = (fieldBroad.g - 0.5) * 1.15 + (fieldMacro.r - 0.5) * 0.55;
      float dry   = smoothstep(0.16, 0.92, broad * 0.68 + (fieldDetail.r - 0.46) * 0.92 + (fieldMacro.b - 0.48) * 0.48);
      float moss  = smoothstep(0.52, 0.86, fieldMacro.g * 0.65 + fieldBroad.b * 0.35 + (fieldDetail.g - 0.5) * 0.25);
      float clover = smoothstep(0.62, 0.92, fieldFine.g * 0.65 + fieldDetail.b * 0.35);

      vec3 meadowTint = mix(uTurfLush, uTurfDry, dry * 0.76);
      meadowTint = mix(meadowTint, uTurfMoss, moss * 0.46);
      meadowTint *= (0.94 + 0.14 * clover);
      ${moabStrataSnippet}
      ${mowSnippet}
      ${vergeColorSnippet}
      ${innerVergeWearSnippet}
      float turfViewDist = length(vViewPosition);
      float turfDistFade = 1.0 - smoothstep(25.0, 110.0, turfViewDist);
      float bladeDistFade = 1.0 - smoothstep(12.0, 56.0, turfViewDist);
      float microGrain = mix(1.0, 0.84 + 0.32 * fieldFine.r, turfDistFade)
        * mix(1.0, 0.82 + 0.36 * fieldBlade.g, bladeDistFade);
      float wetDark = 1.0 - 0.24 * clamp(uTurfWetness, 0.0, 1.0);
      diffuseColor.rgb *= meadowTint * (0.52 + 0.68 * fieldDetail.g) * microGrain * wetDark;
      diffuseColor.rgb *= mix(vec3(1.0), vec3(0.56, 0.62, 0.74), clamp(uNightLampStrength, 0.0, 1.0) * 0.55);
    `)
      .replace("#include <normal_fragment_maps>", `
      #ifdef USE_NORMALMAP_TANGENTSPACE
        {
          // 2-tap rotated world-space normal-map breakup so verge turf NEVER tiles under low grazing sun
          vec2 tNormWp = vTurfWorld.xz;
          vec2 tUvA = mat2(0.115, -0.082, 0.082, 0.115) * tNormWp + vec2(0.21, 0.47);
          vec2 tUvB = mat2(-0.295, 0.235, -0.235, -0.295) * tNormWp + vec2(0.63, 0.19);
          vec3 tMapA = texture2D(normalMap, tUvA).xyz * 2.0 - 1.0;
          vec3 tMapB = texture2D(normalMap, tUvB).xyz * 2.0 - 1.0;
          float tNormFade = 1.0 - smoothstep(22.0, 92.0, length(vViewPosition));
          vec3 mapN = normalize(vec3((tMapA.xy * 0.62 + tMapB.xy * 0.38) * normalScale * (0.35 + 0.65 * tNormFade), max(0.25, tMapA.z * 0.62 + tMapB.z * 0.38)));
          normal = normalize(tbn * mapN);
        }
      #else
        #include <normal_fragment_maps>
      #endif
    `)
      .replace("#include <lights_fragment_end>", `
      #include <lights_fragment_end>
      {
        // Subtle grazing damp/dew sheen across sunlit & rain-soaked meadow blades
        vec3 tView = normalize(vViewPosition);
        float tNdv = clamp(abs(dot(normal, tView)), 0.0, 1.0);
        float tFres = pow(1.0 - tNdv, 3.4);
        float tDewDist = 1.0 - smoothstep(18.0, 90.0, length(vViewPosition));
        float tDewAmt = (0.055 + 0.56 * clamp(uTurfWetness, 0.0, 1.0)) * tDewDist;
        float tSkyGate = smoothstep(0.002, 0.025, dot(reflectedLight.indirectDiffuse, vec3(0.333)));
        float tDayGate = smoothstep(-0.02, 0.16, normalize(uSunDir).y) * (1.0 - clamp(uNightLampStrength, 0.0, 1.0) * 0.80);
        reflectedLight.indirectSpecular += mix(uSkyHorizonColor, vec3(0.86, 0.93, 1.0), 0.35) * (tFres * tDewAmt * 0.42 * tSkyGate * tDayGate);
      }
    `);

    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      circuitLightScale: 0.28,
      cloudStrength,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
  };
  return mat;
}

export function parseTrack(buf) {
  const bytes = new Uint8Array(buf);
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x4b525453) throw new Error("bad TRK1 magic");
  const version = dv.getUint16(4, true);
  if (version !== 1 && version !== 2) throw new Error("bad TRK1 version");
  const checkpointCount = dv.getUint16(6, true);
  const S = dv.getUint32(16, true);
  const V = dv.getUint32(20, true);
  const T = dv.getUint32(24, true);

  const center = [], up = [], tangent = [], width = [];
  for (let i = 0; i < S; i++) {
    const o = 28 + 40 * i;
    center.push([dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)]);
    up.push([dv.getFloat32(o + 12, true), dv.getFloat32(o + 16, true), dv.getFloat32(o + 20, true)]);
    tangent.push([dv.getFloat32(o + 24, true), dv.getFloat32(o + 28, true), dv.getFloat32(o + 32, true)]);
    width.push(dv.getFloat32(o + 36, true));
  }
  let o = 28 + 40 * S;
  const checkpoints = [];
  for (let c = 0; c < checkpointCount; c++) checkpoints.push(dv.getUint32(o + 4 * c, true));
  o += 4 * checkpointCount;
  const verts = new Float32Array(buf, o, V * 3); o += 12 * V;
  const tris = new Uint32Array(buf, o, T * 3); o += 12 * T;
  const spawnIndex = dv.getUint32(o, true);
  o += 12;

  const props = [];
  if (version === 2) {
    const propCount = dv.getUint32(o, true);
    o += 4;
    if (propCount > 4096) throw new Error("bad TRK1 prop count");
    for (let p = 0; p < propCount; p++) {
      props.push({
        type: dv.getUint16(o, true),
        pos: [dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true), dv.getFloat32(o + 12, true)],
        yaw: dv.getFloat32(o + 16, true),
        half: [dv.getFloat32(o + 20, true), dv.getFloat32(o + 24, true), dv.getFloat32(o + 28, true)],
      });
      o += 36;
    }
  }

  return { bytes, center, up, tangent, width, checkpoints, verts, tris, spawnIndex, S, props };
}

export function fnv1a64(bytes) {
  let lo = 0x84222325;
  let hi = 0xcbf29ce4;
  for (let i = 0; i < bytes.length; i++) {
    lo ^= bytes[i];
    const p0 = (lo & 0xffff) * 0x1b3;
    const p1 = ((lo >>> 16) * 0x1b3) + (p0 >>> 16);
    hi = (Math.imul(hi, 0x1b3) + (lo << 8) + (p1 >>> 16)) >>> 0;
    lo = ((p0 & 0xffff) | (p1 << 16)) >>> 0;
  }
  return (BigInt(hi) << 32n) | BigInt(lo);
}

const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);

// An indexed loop such as the road or a mountain range surrounds the
// camera, so whole-object frustum culling never rejects it. Bound short spans
// using the actual faces and skip the longest run outside the current view.
// Repeating the index stream permits a draw across the seam without splitting
// a mesh or uploading new buffers as the camera turns. Vertices stay shared.
export function cullIndexedLoop(mesh, facesPerSpan) {
  const geo = mesh.geometry, position = geo.attributes.position;
  const indices = geo.index.array, count = indices.length;
  if (!Number.isInteger(facesPerSpan) || facesPerSpan < 1) throw new RangeError("Invalid span size");
  const step = 3 * facesPerSpan;
  if (count <= step) return mesh;
  const spans = [];
  const v = new THREE.Vector3();
  for (let first = 0; first < count; first += step) {
    const end = Math.min(first + step, count);
    const box = new THREE.Box3();
    for (let i = first; i < end; ++i) box.expandByPoint(v.fromBufferAttribute(position, indices[i]));
    spans.push({ first, end, box: box.expandByScalar(.05) });
  }
  const doubled = new indices.constructor(count*2);
  doubled.set(indices);
  doubled.set(indices, count);
  geo.setIndex(new THREE.BufferAttribute(doubled, 1));
  geo.setDrawRange(0, count);
  const frustum = new THREE.Frustum(), clip = new THREE.Matrix4();
  function isPrewarming(scene) {
    if (scene?.userData?.apexPrewarm) return true;
    for (let o = mesh; o; o = o.parent) {
      if (o.userData?.apexPrewarm) return true;
    }
    return false;
  }
  function select(camera, scene = null) {
    if (isPrewarming(scene)) {
      geo.setDrawRange(0, count);
      return;
    }
    clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
    frustum.setFromProjectionMatrix(clip);
    let first = -1, end = 0, gap = 0, start = 0;
    for (const span of spans) {
      if (!frustum.intersectsBox(span.box)) continue;
      if (first < 0) first = span.first;
      else if (span.first - end > gap) {
        gap = span.first - end;
        start = span.first;
      }
      end = span.end;
    }
    if (first < 0) geo.setDrawRange(0, 0);
    else if (first + count - end >= gap) geo.setDrawRange(first, end-first);
    else geo.setDrawRange(start, count-gap);
  }
  // Each pass sees its own projection, including the road reflection’s
  // oblique near plane and the off-axis view used on the starting grid.
  mesh.onBeforeRender = (_renderer, scene, camera) => select(camera, scene);
  mesh.onBeforeShadow = (_renderer, _mesh, _camera, shadowCamera) => select(shadowCamera, null);
  return mesh;
}

const roadH = f => 0.005 - 0.025 * f * f;

// One mesh for all the arrows. Each follows the recorded car's first
// passage through a station, projected onto the asphalt crown.
export function buildReferenceLine(track, graph, finish = 1) {
  const pos = [], colors = [];
  const drive = new THREE.Color(0x4fffea), lift = new THREE.Color(0xffce48);
  const hard = new THREE.Color(0xff4036);
  const n = graph.tick.length - 1;
  const point = new THREE.Vector3(), up = new THREE.Vector3();
  const side = new THREE.Vector3(), tangent = new THREE.Vector3();
  const shape = [[-.49,-1], [0,.28], [0,.96], [-.49,-.31], [0,.28], [.49,-1], [.49,-.31], [0,.96]];
  const indices = [0,1,2, 2,3,0, 4,5,6, 6,7,4];
  for (let i = 2; i < track.S * finish; i += 2) {
    // Physics reports fractional sample index, including the closing
    // segment. Trace bin zero is the start time with no recorded position.
    const station = Math.max(1, i * n / track.S);
    const lo = Math.floor(station), hi = Math.min(n, lo + 1), a = station - lo;
    const px = THREE.MathUtils.lerp(graph.x[lo], graph.x[hi], a);
    const pz = THREE.MathUtils.lerp(graph.z[lo], graph.z[hi], a);
    const brake = THREE.MathUtils.lerp(graph.brake[lo], graph.brake[hi], a);
    const c = track.center[i];
    tangent.fromArray(track.tangent[i]);
    up.fromArray(track.up[i]);
    side.crossVectors(up, tangent).normalize();
    const hw = track.width[i] / 2;
    const offset = THREE.MathUtils.clamp(side.x * (px - c[0]) + side.z * (pz - c[2]), 1 - hw, hw - 1);
    // Steer each chevron along the recorded line as it crosses the lane.
    // Use a short chord to smooth sampling jitter and reject reverse travel.
    const prev = Math.max(1, lo - 1), next = Math.min(n, hi + 1);
    const dx = graph.x[next] - graph.x[prev], dz = graph.z[next] - graph.z[prev];
    const forward = tangent.x * dx + tangent.z * dz;
    const slope = forward > .1 ? THREE.MathUtils.clamp((side.x * dx + side.z * dz) / forward, -.45, .45) : 0;
    const cos = 1 / Math.sqrt(1 + slope * slope), sin = cos * slope;
    const color = brake > .32 ? hard : brake > .04 ? lift : drive;
    for (const j of indices) {
      const [lateral, ahead] = shape[j];
      const x = offset + lateral * cos + ahead * sin;
      point.fromArray(c).addScaledVector(side,x).addScaledVector(tangent, ahead * cos - lateral * sin)
        .addScaledVector(up, roadH(x / hw) + .032);
      pos.push(point.x,point.y,point.z);
      colors.push(color.r,color.g,color.b);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos,3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors,3));
  const material = new THREE.MeshBasicMaterial({
    side:THREE.DoubleSide, vertexColors:true, transparent:true, opacity:.76,
    depthWrite:false, toneMapped:false, polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-3,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "Reference line";
  mesh.userData.showAhead = progress => {
    const first = Math.max(0, Math.floor(progress * track.S / 2)) * indices.length;
    geometry.setDrawRange(first, Math.max(0, Math.min(26 * indices.length, pos.length / 3 - first)));
  };
  return mesh;
}

export const KERB_KAPPA = 0.022;
export const KERB_SMOOTH = 15;

/** Smoothed signed curvature per centerline sample (sign = turn direction). */
export function smoothedCurvature(track, smooth = KERB_SMOOTH) {
  const n = track.S;
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = track.tangent[i];
    const t2 = track.tangent[(i + 1) % n];
    // Match the per-segment distance in road_init, including the closure.
    const a = track.center[i], b = track.center[(i + 1) % n];
    const spacing = Math.max(.001, Math.hypot(b[0]-a[0], b[1]-a[1], b[2]-a[2]));
    raw[i] = (t[0] * t2[2] - t[2] * t2[0]) / spacing;
  }
  const kappa = new Float32Array(n);
  const half = (smooth / 2) | 0;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = -half; k <= half; k++) sum += raw[(i + k + n) % n];
    kappa[i] = sum / smooth;
  }
  return kappa;
}

// Driver references are visual only. Keep the tighter, physics-matched KERB_KAPPA
// threshold for rumble strips. A fast unkerbed bend can still need braking boards.
export function circuitGuide(track, kappa = smoothedCurvature(track)) {
  const n = track.S;
  const distance = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const a = track.center[i], b = track.center[(i + 1) % n];
    distance[i + 1] = distance[i] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  const length = distance[n];
  const turns = [], boards = [];
  const brake = new Float32Array(n);
  const lineOff = new Float32Array(n);
  // A positive XZ heading change turns to the driver's right. The rendering
  // frame's lateral axis (up cross tangent) points LEFT.
  const side = Float32Array.from(kappa, k => -Math.max(-1, Math.min(1, k / 0.02)));
  const bend = k => Math.abs(k) >= 0.006 ? Math.sign(k) : 0;
  for (let start = 0; start < n; start++) {
    const direction = bend(kappa[start]);
    if (!direction || bend(kappa[(start + n - 1) % n]) === direction) continue;
    let angle = 0, peak = 0, peakIdx = start, count = 0;
    while (count < n) {
      const i = (start + count) % n;
      if (bend(kappa[i]) !== direction) break;
      const curvature = Math.abs(kappa[i]);
      if (curvature > peak) { peak = curvature; peakIdx = i; }
      angle += curvature * (distance[i + 1] - distance[i]);
      count++;
    }
    // Include sustained sweepers in route descriptions. A shallow bend is
    // not by itself a braking zone, so keep the stricter board threshold.
    if (peak < 0.007 || angle < 0.30) continue;
    turns.push({ start, end: Math.min(n, start + count), peak, peakIdx, direction });

    if (peak < 0.01) continue;

    // Walk the actual approach, including over the finish line. Stop before
    // the preceding turn so a chicane never has a countdown through its first leg.
    const severity = Math.min(1, peak / 0.026);
    const approach = 52 + 88 * severity;
    let back = 0, nextBoard = 50;
    for (let step = 1; step < n && back < 150; step++) {
      const i = (start - step + n) % n;
      if (bend(kappa[i])) break;
      const ds = distance[i + 1] - distance[i];
      back += ds;
      if (back >= nextBoard && ds > 0) {
        // Fractional stations keep the distance accurate on hills and variable spacing.
        boards.push({ start, direction, index: i, fraction: (back - nextBoard) / ds, meters: nextBoard });
        nextBoard += 50;
      }
      if (back > approach) continue;
      const phase = back / approach;
      side[i] += direction * severity * 0.82 * Math.sin(Math.PI * phase);
      const bCurve = severity * Math.sin(Math.PI * (0.22 + phase * 0.78)) ** 2;
      if (bCurve > brake[i]) brake[i] = bCurve;
    }
    // Carry fading trail-braking wear up to the apex, then open toward the exit.
    const toPeak = (peakIdx - start + n) % n;
    for (let j = 0; j < toPeak; j++) {
      brake[(start + j) % n] = severity * 0.5 * (1 - j / toPeak);
    }
    for (let j = 0; j < 24; j++) {
      const i = (start + count + j) % n;
      if (bend(kappa[i])) break;
      side[i] += direction * severity * 0.45 * Math.sin(Math.PI * j / 24);
    }
  }
  // A triangular filter keeps the transition across the road continuous.
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = -8; j <= 8; j++) sum += (9 - Math.abs(j)) * side[(i + j + n) % n];
    lineOff[i] = Math.max(-1, Math.min(1, sum / 81)) * Math.max(0, track.width[i] / 2 - 1.55);
  }
  return { length, distance, turns, boards, brake, lineOff };
}

const sRoadRamp = (lo, hi, x) => {
  const a = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
  return a * a * (3 - 2 * a);
};

/** Bit-exact 24-bit integer hash mirroring physics/src/road.c sHashCell(uint32_t c) & 0x00FFFFFFu. */
export function roadSeamCellHash24(c) {
  let h = (Math.imul((c + 1) >>> 0, 747796405) + 2891336453) >>> 0;
  h = Math.imul(((h >>> ((h >>> 28) + 4)) ^ h) >>> 0, 277803737) >>> 0;
  h = ((h >>> 22) ^ h) >>> 0;
  return h & 0x00ffffff;
}

/** Exact visual-to-physics road micro-topography sync matching physics/src/road.c:121-127,244-263,389-443. */
export function computeRoadMicroSync(track, kappa = smoothedCurvature(track)) {
  const n = track.S;
  const sCum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const a = track.center[i], b = track.center[(i + 1) % n];
    const dist = Math.max(0.001, Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
    sCum[i + 1] = sCum[i] + dist;
  }
  const totalLen = sCum[n];

  // Localized corner-entry braking-zone washboard envelope (4..58 m lookahead,
  // |kappa| in [0.013, 0.032], ±5 triangular smoothed — matches road.c:402-443).
  const rawBz = new Float32Array(n);
  const maxLook = Math.min(n, 40);
  for (let i = 0; i < n; i++) {
    const kNow = Math.abs(kappa[i]);
    let aheadM = 0;
    let peakBz = 0;
    let idx = i;
    for (let step = 1; step < maxLook && aheadM < 60.0; step++) {
      const next = idx + 1 === n ? 0 : idx + 1;
      aheadM += sCum[idx + 1] - sCum[idx];
      idx = next;
      const ka = Math.abs(kappa[idx]);
      const sev = sRoadRamp(0.013, 0.032, ka);
      if (sev > 0) {
        const wDist = sRoadRamp(4.0, 14.0, aheadM) * (1 - sRoadRamp(34.0, 58.0, aheadM));
        const riseGate = sRoadRamp(-0.002, 0.008, ka - kNow);
        const bzCand = sev * wDist * riseGate;
        if (bzCand > peakBz) peakBz = bzCand;
      }
    }
    rawBz[i] = peakBz;
  }
  const washboard = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = -5; k <= 5; k++) {
      sum += (6 - Math.abs(k)) * rawBz[(i + k + n) % n];
    }
    washboard[i] = Math.max(0, Math.min(1, sum / 36));
  }

  // Exact ~42 m expansion-joint seam centers matching road.c:121-127,244-261.
  const seamCount = Math.max(1, Math.floor(totalLen / 42.0 + 0.5));
  const seamSpan = totalLen / seamCount;
  const maxJit = Math.min(4.5, 0.12 * seamSpan);
  const seamHashBytes = new Uint8Array(seamCount * 4);
  const seamCenters = new Float32Array(seamCount);
  for (let c = 0; c < seamCount; c++) {
    const h24 = roadSeamCellHash24(c);
    seamHashBytes[c * 4] = (h24 >>> 16) & 0xff;
    seamHashBytes[c * 4 + 1] = (h24 >>> 8) & 0xff;
    seamHashBytes[c * 4 + 2] = h24 & 0xff;
    seamHashBytes[c * 4 + 3] = 255;
    const jit = (h24 / 16777216 - 0.5) * 2 * maxJit;
    seamCenters[c] = (c + 0.5) * seamSpan + jit;
  }

  return { sCum, totalLen, washboard, seamCount, seamSpan, seamHashBytes, seamCenters };
}

// ---------------------------------------------------------------------------
// Fast deterministic tileable noise & Sobel normal helpers
// ---------------------------------------------------------------------------

function hash2Periodic(ix, iy, period, seed) {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function tileValueNoise(u, v, period, seed) {
  const fx = u * period;
  const fy = v * period;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const n00 = hash2Periodic(ix, iy, period, seed);
  const n10 = hash2Periodic(ix + 1, iy, period, seed);
  const n01 = hash2Periodic(ix, iy + 1, period, seed);
  const n11 = hash2Periodic(ix + 1, iy + 1, period, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function tileFbm(u, v, basePeriod, octaves, seed) {
  let sum = 0, amp = 0.5, norm = 0, p = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += amp * tileValueNoise(u, v, p, seed + o * 97);
    norm += amp;
    amp *= 0.5;
    p <<= 1;
  }
  return sum / norm;
}

/** Write OpenGL/Three.js tangent-space Sobel normal map from tileable heightfield. */
function buildSobelNormalCanvas(height, W, H, strength) {
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d");
  const img = g.createImageData(W, H);
  const d = img.data;
  const maskX = W - 1;
  const maskY = H - 1;
  for (let y = 0; y < H; y++) {
    const ym = ((y - 1) & maskY) * W;
    const y0 = y * W;
    const yp = ((y + 1) & maskY) * W;
    for (let x = 0; x < W; x++) {
      const xm = (x - 1) & maskX;
      const xp = (x + 1) & maskX;
      const tl = height[ym + xm], tc = height[ym + x], tr = height[ym + xp];
      const ml = height[y0 + xm],                      mr = height[y0 + xp];
      const bl = height[yp + xm], bc = height[yp + x], br = height[yp + xp];
      const gx = ((tr + 2 * mr + br) - (tl + 2 * ml + bl)) * strength;
      const gy = ((bl + 2 * bc + br) - (tl + 2 * tc + tr)) * strength;
      // OpenGL/Three.js tangent-space (flipY=true): +X -> -gx, +V (-Y canvas) -> +gy
      const nx = -gx;
      const ny = gy;
      const invLen = 1 / Math.hypot(nx, ny, 1);
      const o = (y0 + x) * 4;
      d[o]     = Math.max(0, Math.min(255, Math.round((nx * invLen * 0.5 + 0.5) * 255)));
      d[o + 1] = Math.max(0, Math.min(255, Math.round((ny * invLen * 0.5 + 0.5) * 255)));
      d[o + 2] = Math.max(0, Math.min(255, Math.round((invLen * 0.5 + 0.5) * 255)));
      d[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

// ---------------------------------------------------------------------------
// 1024×1024 Multi-Scale Procedural PBR Asphalt Suite + 512×512 Puddle Map
// ---------------------------------------------------------------------------

/** Seamless 512×512 4-channel world-space noise map:
 *  R = smooth puddle basins, G = macro resurfacing/weathering breakup,
 *  B = stretched streak/ripple modulation, A = fine aggregate porosity. */
function buildPuddleNoiseTexture() {
  const N = 512;
  const data = new Uint8Array(N * N * 4);
  const invN = 1 / N;
  for (let y = 0; y < N; y++) {
    const v = y * invN;
    for (let x = 0; x < N; x++) {
      const u = x * invN;
      // R: multi-octave smooth organic puddle basins (warped slightly for natural pools)
      const wx = tileValueNoise(u, v, 4, 17) * 0.08;
      const wy = tileValueNoise(u, v, 4, 53) * 0.08;
      const basin = tileFbm(u + wx, v + wy, 4, 4, 101);
      // G: medium-low frequency asphalt resurfacing / macro tonal breakup
      const macro = tileFbm(u, v, 4, 4, 307);
      // B: medium-high frequency streak/wind variation
      const streak = tileFbm(u, v, 8, 3, 619);
      // A: fine porosity & damp-rim granulation
      const pores = tileFbm(u, v, 16, 3, 911);
      const o = (y * N + x) * 4;
      data[o]     = Math.max(0, Math.min(255, (basin * 255) | 0));
      data[o + 1] = Math.max(0, Math.min(255, (macro * 255) | 0));
      data[o + 2] = Math.max(0, Math.min(255, (streak * 255) | 0));
      data[o + 3] = Math.max(0, Math.min(255, (pores * 255) | 0));
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/** 1024×1024 Multi-Scale Procedural PBR Asphalt:
 *  - Coarse basalt & granite crushed stone aggregate + fine sand/bitumen grit
 *  - Longitudinal paver roller passes & compacted wheel-lane tonal depth
 *  - Organic sealed tar-crack veins (seamless across tile borders, lower roughness)
 *  - True 3×3 Sobel tangent-space normal map + physically calibrated roughness map. */
function asphaltPBRMaps(biome = "alpine") {
  const isMoab = biome === "moab";
  const N = 1024;
  const mask = N - 1;
  const height = new Float32Array(N * N);
  const chipTint = new Float32Array(N * N);
  const tarMask = new Float32Array(N * N);

  let s = 0x2026a5f7;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  // Layer 1: Fine micro-grit sand/bitumen bed
  for (let i = 0; i < N * N; i++) {
    const r1 = rnd();
    height[i] = 0.28 + r1 * 0.24;
    chipTint[i] = (rnd() - 0.5) * 0.14;
  }

  // Layer 2: Fine motorsport SMA crushed basalt & granite aggregate chips (1px to 2px, zero pebbledash stucco)
  const stoneCount = 128000;
  for (let k = 0; k < stoneCount; k++) {
    const cx = (rnd() * N) | 0;
    const cy = (rnd() * N) | 0;
    const rx = 1 + (rnd() > 0.68 ? 1 : 0);
    const ry = 1 + (rnd() > 0.72 ? 1 : 0);
    // Classify aggregate rock: dark basalt (52%), mid slate (36%), pale quartz/granite (12%)
    const roll = rnd();
    let hBoost, tint;
    if (roll < 0.52) {
      hBoost = 0.12 + rnd() * 0.15;
      tint = -0.20 - rnd() * 0.12;
    } else if (roll < 0.88) {
      hBoost = 0.15 + rnd() * 0.18;
      tint = 0.04 + rnd() * 0.12;
    } else {
      hBoost = 0.18 + rnd() * 0.17;
      tint = 0.22 + rnd() * 0.20;
    }
    for (let dy = -ry; dy <= ry; dy++) {
      const py = ((cy + dy) & mask) * N;
      const ny = dy / (ry + 0.35);
      for (let dx = -rx; dx <= rx; dx++) {
        const nx = dx / (rx + 0.35);
        const d2 = nx * nx + ny * ny;
        if (d2 > 1.0) continue;
        const fall = 1.0 - d2 * 0.72;
        const idx = py + ((cx + dx) & mask);
        const cand = 0.36 + hBoost * fall;
        if (cand > height[idx]) {
          height[idx] = cand;
          chipTint[idx] = tint * (0.7 + 0.3 * fall);
        }
      }
    }
  }

  // Layer 3: Subtle low-frequency paver roller ripples & macro stone compaction
  // Precompute small 64×64 periodic grid and bilinearly add (blazing fast at 1024²)
  const G = 64;
  const gMask = G - 1;
  const macroGrid = new Float32Array(G * G);
  for (let i = 0; i < G * G; i++) macroGrid[i] = rnd();
  const invStep = G / N;
  for (let y = 0; y < N; y++) {
    const gy = y * invStep;
    const iy = gy | 0;
    const ty = gy - iy;
    const sy = ty * ty * (3 - 2 * ty);
    const iy0 = (iy & gMask) * G;
    const iy1 = ((iy + 1) & gMask) * G;
    // Longitudinal paver roller micro-tracks across road width (V = y/N)
    const vNorm = y / N;
    const rollerWave = Math.sin(vNorm * Math.PI * 12) * 0.025 + Math.sin(vNorm * Math.PI * 28 + 1.1) * 0.015;
    const rowOff = y * N;
    for (let x = 0; x < N; x++) {
      const gx = x * invStep;
      const ix = gx | 0;
      const tx = gx - ix;
      const sx = tx * tx * (3 - 2 * tx);
      const ix0 = ix & gMask;
      const ix1 = (ix + 1) & gMask;
      const m0 = macroGrid[iy0 + ix0] + (macroGrid[iy0 + ix1] - macroGrid[iy0 + ix0]) * sx;
      const m1 = macroGrid[iy1 + ix0] + (macroGrid[iy1 + ix1] - macroGrid[iy1 + ix0]) * sx;
      const mVal = m0 + (m1 - m0) * sy;
      height[rowOff + x] += (mVal - 0.5) * 0.14 + rollerWave;
    }
  }

  // Layer 4: Subtle hairline bitumen repair seams (matte, never glossy contour squiggles)
  const crackCount = 12;
  for (let c = 0; c < crackCount; c++) {
    let px = rnd() * N;
    let py = rnd() * N;
    let ang = rnd() * Math.PI * 2;
    const steps = 90 + ((rnd() * 130) | 0);
    const widthR = 1;
    for (let st = 0; st < steps; st++) {
      ang += (rnd() - 0.5) * 0.36;
      px += Math.cos(ang) * 1.45;
      py += Math.sin(ang) * 1.45;
      const ix = ((px | 0) % N + N) & mask;
      const iy = ((py | 0) % N + N) & mask;
      for (let dy = -widthR; dy <= widthR; dy++) {
        const wy = ((iy + dy) & mask) * N;
        for (let dx = -widthR; dx <= widthR; dx++) {
          const dist = Math.hypot(dx, dy);
          if (dist > widthR + 0.35) continue;
          const w = 1 - dist / (widthR + 0.65);
          const idx = wy + ((ix + dx) & mask);
          if (w > tarMask[idx]) tarMask[idx] = w;
          height[idx] -= w * 0.032;
        }
      }
    }
  }

  // Compose Albedo & Roughness canvases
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

  for (let y = 0; y < N; y++) {
    const rowOff = y * N;
    for (let x = 0; x < N; x++) {
      const idx = rowOff + x;
      const h = height[idx];
      const tint = chipTint[idx];
      const tar = tarMask[idx];

      // Deep realistic charcoal race-grade basalt tarmac (warmer sun-baked desert basalt on Moab)
      let baseLum = 52 + (h - 0.32) * 50 + tint * 35;
      // Hairline sealed seams stay subtly darker matte bitumen
      baseLum = baseLum * (1 - tar * 0.24) + 22 * (tar * 0.24);
      const rScale = isMoab ? 0.97 * 1.06 : 0.97;
      const gScale = isMoab ? 1.00 * 1.02 : 1.00;
      const bScale = isMoab ? 1.06 * 0.94 : 1.06;
      const rCol = Math.max(16, Math.min(220, baseLum * rScale + tint * 5 + (isMoab ? 2.0 : 0)));
      const gCol = Math.max(18, Math.min(225, baseLum * gScale + 2));
      const bCol = Math.max(21, Math.min(235, baseLum * bScale + (isMoab ? 1.5 : 5) - tint * 3));

      const o = idx * 4;
      dMap[o]     = rCol | 0;
      dMap[o + 1] = gCol | 0;
      dMap[o + 2] = bCol | 0;
      dMap[o + 3] = 255;

      // Roughness: stone crowns ~0.78, porous binder ~0.95; tar stays >= 178/255 (0.70) so it NEVER glows white at low sun!
      let rough = 230 - (h - 0.45) * 52;
      rough = rough * (1 - tar * 0.20) + 184 * (tar * 0.20);
      const rByte = Math.max(178, Math.min(252, Math.round(rough)));
      dRough[o] = dRough[o + 1] = dRough[o + 2] = rByte;
      dRough[o + 3] = 255;
    }
  }
  gMap.putImageData(imgMap, 0, 0);
  gRough.putImageData(imgRough, 0, 0);

  // Subtle sparse mineral quartz glints & micro bitumen scuff patches
  for (let k = 0; k < 1200; k++) {
    const a = 0.08 + rnd() * 0.14;
    gMap.fillStyle = isMoab
      ? (rnd() > 0.30 ? `rgba(212,188,162,${a})` : `rgba(196,158,128,${a})`)
      : (rnd() > 0.25 ? `rgba(198,205,216,${a})` : `rgba(182,174,158,${a})`);
    gMap.fillRect((rnd() * N) | 0, (rnd() * N) | 0, 1 + ((rnd() * 2) | 0), 1 + ((rnd() * 2) | 0));
  }

  // True 3×3 Sobel normal map tuned for crisp fine motorsport SMA tarmac (zero popcorn stucco)
  const cNorm = buildSobelNormalCanvas(height, N, N, 0.85);

  const setup = (canvas, isSRGB) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    // Match 6 m longitudinal repeat to ~12 m track width for 1:1 isotropic texels
    // while preserving vRoadUv.y in [0..1] for 3 paver lanes & apexLatEdge.
    t.repeat.set(1, 2);
    t.anisotropy = 16;
    if (isSRGB) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return {
    map: setup(cMap, true),
    normalMap: setup(cNorm, false),
    roughnessMap: setup(cRough, false),
    puddleMap: buildPuddleNoiseTexture(),
  };
}

// ---------------------------------------------------------------------------
// 512×512 Lush Alpine Circuit Grass Albedo + Normal Map
// ---------------------------------------------------------------------------

/** Procedural 512×512 alpine circuit turf texture with mowed striping, organic
 *  FBM mottling, directional grass blades & natural clover/dry-stalk flecks. */
export function grassTexture() {
  const N = 512;
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d");
  const img = g.createImageData(N, N);
  const d = img.data;
  const invN = 1 / N;
  let s = 0x51a7beef;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  for (let y = 0; y < N; y++) {
    const v = y * invN;
    // Subtle mowed FIA circuit-verge lawn stripes (gentle amplitude for organic alpine feel)
    const mowerStripe = Math.tanh(Math.sin(v * Math.PI * 8) * 3) * 1.2;
    for (let x = 0; x < N; x++) {
      const u = x * invN;
      const macro = (tileFbm(u, v, 4, 3, 409) - 0.5) * 40;
      const clump = (tileValueNoise(u, v, 24, 733) - 0.5) * 46;
      const micro = (tileValueNoise(u, v, 64, 977) - 0.5) * 28;
      const grain = (rnd() - 0.5) * 34;
      const delta = mowerStripe + macro + clump + micro + grain;
      const warm = (tileValueNoise(u, v, 8, 881) - 0.5) * 18;
      const o = (y * N + x) * 4;
      d[o]     = Math.max(0, Math.min(255, Math.round(196 + delta * 0.72 + warm)));
      d[o + 1] = Math.max(0, Math.min(255, Math.round(218 + delta * 0.96 + warm * 0.3)));
      d[o + 2] = Math.max(0, Math.min(255, Math.round(182 + delta * 0.58 - warm * 0.4)));
      d[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** 256×256 woven synthetic FIA Grade 1 emerald Astroturf texture with micro-tuft grain. */
function astroTurfTexture() {
  const N = 256;
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d");
  const img = g.createImageData(N, N);
  const d = img.data;
  let s = 0x2026a570;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  for (let y = 0; y < N; y++) {
    const rowWeave = Math.sin(y * Math.PI * 0.5) * 9;
    for (let x = 0; x < N; x++) {
      const colWeave = Math.sin(x * Math.PI * 0.5 + ((y & 2) ? 1.57 : 0)) * 8;
      const tuft = (rnd() - 0.5) * 30;
      const pore = ((x & 15) === 0 && (y & 15) === 0) ? -28 : 0;
      const delta = rowWeave + colWeave + tuft + pore;
      const o = (y * N + x) * 4;
      d[o]     = Math.max(12, Math.min(255, Math.round(46 + delta * 0.65)));
      d[o + 1] = Math.max(24, Math.min(255, Math.round(118 + delta * 1.1)));
      d[o + 2] = Math.max(14, Math.min(255, Math.round(64 + delta * 0.72)));
      d[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Matching 512×512 tangent-space normal map for alpine turf so golden-hour sun
 *  grazes hillside meadows and mowed circuit verges with realistic depth. */
export function grassNormalMap() {
  const N = 512;
  const height = new Float32Array(N * N);
  const invN = 1 / N;
  let s = 0x77b4c9e1;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  for (let y = 0; y < N; y++) {
    const v = y * invN;
    const stripe = Math.sin(v * Math.PI * 8) * 0.025;
    const rowOff = y * N;
    for (let x = 0; x < N; x++) {
      const u = x * invN;
      const clump = tileFbm(u, v, 8, 3, 521) * 0.55;
      const blade = tileValueNoise(u, v, 48, 947) * 0.25;
      height[rowOff + x] = clump + blade + stripe + rnd() * 0.16;
    }
  }
  const cNorm = buildSobelNormalCanvas(height, N, N, 1.35);
  const tex = new THREE.CanvasTexture(cNorm);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

// ---------------------------------------------------------------------------
// 512×256 Weathered FIA Sawtooth Kerb PBR Texture Suite
// ---------------------------------------------------------------------------

function kerbPBRMaps() {
  const W = 512, H = 256;
  const height = new Float32Array(W * H);
  let s = 0x9e3779b9;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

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

  // U = along kerb (2 blocks: red [0..0.5), white [0.5..1.0); 12 asymmetric FIA sawtooth
  // ribs per 1.0 U = 6 teeth per 2.5 m block, exact 0.42 m wavelength matching road.c:764)
  // V = across profile (0 = inner lip, 0.15..0.75 = painted sawtooth deck, 0.75..1.0 = concrete backing)
  for (let y = 0; y < H; y++) {
    const v = 1 - y / (H - 1); // Three.js flipY=true -> bottom of canvas is V=0 (inner lip)
    const isBacking = v > 0.78;
    const backingBlend = Math.max(0, Math.min(1, (v - 0.74) / 0.08));
    // Apex rubber scuff band sits right along inner bevel & lower deck (v = 0.08..0.52)
    const scuffZone = Math.exp(-Math.pow((v - 0.28) / 0.20, 2));
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const isRed = u < 0.5;
      // Molded concrete expansion seam every 0.5 U + 12x asymmetric FIA sawtooth ribs (0.42 m pitch)
      // phase-locked 1:1 to road.c:764-774 (6 teeth per 2.5 m red/white block)
      const seamDist = Math.min(Math.abs(u - 0.5), Math.min(u, 1 - u));
      const seamGroove = seamDist < 0.010 ? (1 - seamDist / 0.010) : 0;
      const sawPhi = u * 12 * Math.PI * 2;
      const sawWave = 0.50 + 0.46 * Math.sin(sawPhi) - 0.10 * Math.sin(2 * sawPhi);
      const sawBump = !isBacking ? (sawWave - 0.5) * 0.22 * (1 - backingBlend) : 0;

      const pore = tileFbm(u, v, 8, 3, 211);
      const grit = (rnd() - 0.5) * 0.12;
      height[y * W + x] = 0.5 + sawBump + (pore - 0.5) * 0.18 + grit - seamGroove * 0.35;

      // Base FIA heritage crimson red vs warm concrete white
      let r = isRed ? 204 : 234;
      let g = isRed ? 34  : 237;
      let b = isRed ? 30  : 240;

      // Subtle concrete backing color on outer shoulder
      const concR = 136 + (pore - 0.5) * 28;
      const concG = 138 + (pore - 0.5) * 26;
      const concB = 134 + (pore - 0.5) * 24;
      r = r * (1 - backingBlend) + concR * backingBlend;
      g = g * (1 - backingBlend) + concG * backingBlend;
      b = b * (1 - backingBlend) + concB * backingBlend;

      // Subtle molded sawtooth trough/crest shading + concrete pore micro-wear & darkened block seam
      const toothShade = 1 + (sawWave - 0.5) * 0.14 * (1 - backingBlend);
      r *= toothShade; g *= toothShade; b *= toothShade;
      const wear = (pore - 0.5) * 22 + grit * 26;
      r += wear; g += wear; b += wear;
      const seamDark = 1 - seamGroove * 0.48;
      r *= seamDark; g *= seamDark; b *= seamDark;

      // Tire rubber scuff streaks along apex edge
      // Spalled paint chips cluster along expansion joints and the inside bevel.
      const damage = tileValueNoise(u, v, 48, 914) + grit * 2.7;
      const flake = Math.min(1, Math.max(0, (damage + seamGroove * .24
        + scuffZone * .11 - .91) * 7)) * (1 - backingBlend);
      r += (concR - r) * flake;
      g += (concG - g) * flake;
      b += (concB - b) * flake;
      height[y * W + x] -= flake * .09;
      const scuffNoise = tileValueNoise(u + v * .09, v * 2.8, 14, 643);
      const scuff = scuffZone * Math.max(0, scuffNoise - 0.32) * 0.92;
      r = r * (1 - scuff) + 34 * scuff;
      g = g * (1 - scuff) + 35 * scuff;
      b = b * (1 - scuff) + 39 * scuff;

      const o = (y * W + x) * 4;
      dMap[o]     = Math.max(0, Math.min(255, r | 0));
      dMap[o + 1] = Math.max(0, Math.min(255, g | 0));
      dMap[o + 2] = Math.max(0, Math.min(255, b | 0));
      dMap[o + 3] = 255;

      // Roughness: painted kerb satin-matte (0.62), rubber scuffs smoother (0.48), concrete backing rough (0.88)
      let rough = 183 + backingBlend * 43 + flake * 28 - scuff * 36 + (pore - 0.5) * 28 + seamGroove * 40;
      const rb = Math.max(95, Math.min(248, Math.round(rough)));
      dRough[o] = dRough[o + 1] = dRough[o + 2] = rb;
      dRough[o + 3] = 255;
    }
  }
  gMap.putImageData(imgMap, 0, 0);
  gRough.putImageData(imgRough, 0, 0);

  // Subtle crisp rubber skid marks curving diagonally onto the apex edge
  gMap.strokeStyle = "rgba(26,28,33,0.18)";
  for (let k = 0; k < 22; k++) {
    const sx = rnd() * W;
    gMap.lineWidth = 2 + rnd() * 5;
    gMap.beginPath();
    gMap.moveTo(sx, H);
    gMap.quadraticCurveTo(sx + 24, H * 0.72, sx + 48, H * (0.48 + rnd() * 0.28));
    gMap.stroke();
  }

  const cNorm = buildSobelNormalCanvas(height, W, H, 1.35);
  const setup = (canvas, isSRGB) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 12;
    if (isSRGB) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return {
    map: setup(cMap, true),
    normalMap: setup(cNorm, false),
    roughnessMap: setup(cRough, false),
  };
}

// ---------------------------------------------------------------------------
// Weathered Road Markings: FIA Edge Line, Checkered Start & Grid Paint
// ---------------------------------------------------------------------------

/** Weathered FIA thermoplastic white track-limit line texture (asphalt bleed + micro-scuffs). */
function roadPaintTexture() {
  const W = 512, H = 64;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  const img = g.createImageData(W, H);
  const d = img.data;
  let s = 0x31415926;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  for (let y = 0; y < H; y++) {
    const edgeV = Math.min(y, H - 1 - y) / 6;
    const edgeAlpha = Math.max(0, Math.min(1, edgeV));
    for (let x = 0; x < W; x++) {
      const wear = tileValueNoise(x / W, y / H, 16, 431);
      const chip = rnd();
      const lum = Math.round(226 + (wear - 0.5) * 26 - (chip > 0.92 ? 42 : 0));
      const a = Math.round(255 * edgeAlpha * (0.84 + 0.16 * wear) * (chip > 0.965 ? 0.55 : 1.0));
      const o = (y * W + x) * 4;
      d[o]     = Math.max(0, Math.min(255, lum));
      d[o + 1] = Math.max(0, Math.min(255, lum + 2));
      d[o + 2] = Math.max(0, Math.min(255, lum + 4));
      d[o + 3] = Math.max(0, Math.min(255, a));
    }
  }
  g.putImageData(img, 0, 0);
  // Subtle rubber tire crossing scuffs
  for (let k = 0; k < 14; k++) {
    g.fillStyle = `rgba(32,35,40,${0.12 + rnd() * 0.14})`;
    g.fillRect(rnd() * W, 0, 6 + rnd() * 14, H);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 12;
  return tex;
}

/** High-res 512×128 weathered FIA checkered start/finish line with launch wheel scuffs. */
function checkerTexture() {
  const W = 512, H = 128;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  const cols = 18, rows = 3;
  const cw = W / cols, ch = H / rows;
  let s = 0x27182818;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  // Thin crisp FIA white timing border bands front & rear
  g.fillStyle = "#11151c";
  g.fillRect(0, 0, W, H);
  const padY = 10;
  const innerH = H - padY * 2;
  const rowH = innerH / rows;
  g.fillStyle = "#ebeff5";
  g.fillRect(0, 0, W, 6);
  g.fillRect(0, H - 6, W, 6);

  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      g.fillStyle = (r + k) % 2 === 0 ? "#eef2f7" : "#12161e";
      g.fillRect(k * cw, padY + r * rowH, cw + 0.6, rowH + 0.6);
    }
  }
  // Heavy twin launch rubber burnouts + asphalt stone-bleed chips through weathered paint
  const img = g.getImageData(0, 0, W, H);
  const d = img.data;
  for (let y = 0; y < H; y++) {
    const v = y / H;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      // Twin grid-launch wheel pairs (left & right staggered racing grooves)
      const burnoutL =
        Math.exp(-Math.pow((u - 0.26) / 0.036, 2)) +
        Math.exp(-Math.pow((u - 0.37) / 0.036, 2));
      const burnoutR =
        Math.exp(-Math.pow((u - 0.63) / 0.036, 2)) +
        Math.exp(-Math.pow((u - 0.74) / 0.036, 2));
      const groove = Math.min(1.0, (burnoutL + burnoutR) * 0.85);
      const tireTread = 0.72 + 0.28 * Math.sin(x * 0.42 + tileValueNoise(u, v, 12, 313) * 4.0);
      const stoneNoise = tileValueNoise(u, v, 48, 709);
      const fineChip = rnd();
      const bleed = (fineChip > 0.885 || (stoneNoise > 0.76 && fineChip > 0.62)) ? (0.35 + 0.50 * rnd()) : 0.0;
      const grit = (rnd() - 0.5) * 24;
      const o = (y * W + x) * 4;
      const dark = 1 - groove * tireTread * 0.52;
      let rC = d[o] * dark + grit;
      let gC = d[o + 1] * dark + grit;
      let bC = d[o + 2] * dark + grit;
      if (bleed > 0) {
        // Dark charcoal basalt aggregate poking through abraded thermoplastic paint
        const chipLum = 36 + rnd() * 24;
        rC = rC * (1 - bleed) + chipLum * bleed;
        gC = gC * (1 - bleed) + (chipLum + 2) * bleed;
        bC = bC * (1 - bleed) + (chipLum + 5) * bleed;
      }
      d[o]     = Math.max(10, Math.min(255, Math.round(rC)));
      d[o + 1] = Math.max(10, Math.min(255, Math.round(gC)));
      d[o + 2] = Math.max(12, Math.min(255, Math.round(bC)));
    }
  }
  g.putImageData(img, 0, 0);
  // Extra longitudinal launch skid smears crossing the checkered strip
  for (let k = 0; k < 26; k++) {
    const laneCenter = (k % 4 === 0 ? 0.26 : k % 4 === 1 ? 0.37 : k % 4 === 2 ? 0.63 : 0.74);
    const sx = (laneCenter + (rnd() - 0.5) * 0.08) * W;
    g.fillStyle = `rgba(18,20,24,${0.14 + rnd() * 0.24})`;
    g.fillRect(sx, 0, 2 + rnd() * 7, H);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 12;
  return tex;
}

/** Weathered FIA F1 starting grid bracket texture (U-box + launch wheel burn marks). */
function gridBoxTexture() {
  const W = 256, H = 256;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  let s = 0x10293847;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  // Subtle twin dark rubber launch burnout marks inside the box
  const gradL = g.createLinearGradient(0, 56, 0, H);
  gradL.addColorStop(0, "rgba(18,20,24,0.0)");
  gradL.addColorStop(0.25, "rgba(18,20,24,0.34)");
  gradL.addColorStop(1, "rgba(18,20,24,0.08)");
  g.fillStyle = gradL;
  g.fillRect(46, 56, 32, 195);
  g.fillRect(W - 78, 56, 32, 195);

  // Crisp FIA white front stop bar + side bracket arms
  g.fillStyle = "rgba(238,243,249,0.92)";
  g.fillRect(14, 16, W - 28, 18);       // front line
  g.fillRect(14, 16, 16, 138);          // left wing
  g.fillRect(W - 30, 16, 16, 138);      // right wing
  // Subtle yellow FIA tire-alignment tick in front of box
  g.fillStyle = "rgba(242,198,42,0.88)";
  g.fillRect(W / 2 - 22, 42, 44, 7);

  // Weathering speckles (asphalt bleed-through)
  g.globalCompositeOperation = "destination-out";
  for (let k = 0; k < 650; k++) {
    g.fillStyle = `rgba(0,0,0,${0.08 + rnd() * 0.24})`;
    g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 2.5, 1 + rnd() * 2.5);
  }
  g.globalCompositeOperation = "source-over";

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Realistic dark inlaid FIA sector timing-loop tarmac strip with fine metallic sensor wire cut. */
function timingLoopTexture() {
  const W = 512, H = 64;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  const img = g.createImageData(W, H);
  const d = img.data;
  let s = 0x4f1a7723;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  for (let y = 0; y < H; y++) {
    const edgeA = Math.min(1, Math.min(y, H - 1 - y) / 5);
    const isGroove = (y >= 16 && y <= 19) || (y >= H - 20 && y <= H - 17);
    const isWire = y === 17 || y === H - 18;
    for (let x = 0; x < W; x++) {
      const grit = (rnd() - 0.5) * 16;
      let lum = 34 + grit;
      let a = 0.86 * edgeA;
      if (isGroove) {
        lum = 22 + grit * 0.5;
        a = 0.96 * edgeA;
      }
      if (isWire) {
        lum = 124 + grit * 0.8;
        a = 0.92 * edgeA;
      }
      const o = (y * W + x) * 4;
      d[o] = Math.max(12, Math.min(190, Math.round(lum * 0.96)));
      d[o + 1] = Math.max(12, Math.min(195, Math.round(lum * 0.99)));
      d[o + 2] = Math.max(14, Math.min(205, Math.round(lum * 1.04)));
      d[o + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
    }
  }
  g.putImageData(img, 0, 0);
  // Subtle saw-cut diagonal cable lead-out seam near outer verge
  g.strokeStyle = "rgba(18,20,24,0.85)";
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(14, 17);
  g.lineTo(14, H - 18);
  g.moveTo(W - 14, 17);
  g.lineTo(W - 14, H - 18);
  g.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// ---------------------------------------------------------------------------
// Custom 2026 AAA Wet Puddle + Macro Breakup + Rubber Groove PBR Shader
// ---------------------------------------------------------------------------

const ASPHALT_VERT_PARS = /* glsl */ `
attribute vec4 aRoadData;
attribute vec3 aRoadPhys;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vRoadUv;
varying vec4 vRoadData;
varying vec3 vRoadPhys;
`;

const ASPHALT_VERT_BODY = /* glsl */ `
vWorldPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vWorldNormal = normalize( mat3( modelMatrix ) * objectNormal );
vRoadUv = uv;
vRoadData = aRoadData;
vRoadPhys = aRoadPhys;
`;

const ASPHALT_FRAG_PARS = /* glsl */ `
uniform float uWetness;
uniform float uGrooveDry;
uniform float uTime;
uniform float uMoabDesert;
uniform float uTrackLength;
uniform float uSeamCount;
uniform sampler2D uSeamHashTex;
uniform sampler2D uPuddleMap;
uniform sampler2D uTrackEvoMap;
uniform sampler2D uRoadMirror;
uniform mat4 uMirrorVP;
uniform vec4 uMirrorPlane;
uniform float uMirrorStrength;
uniform vec3 uCarWakePos;
uniform vec3 uCarWakeFwd;
uniform float uCarWakeSpeed;
uniform float uHeadlightInt;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vRoadUv;
varying vec4 vRoadData;
varying vec3 vRoadPhys;

const mat2 APEX_ROT_A = mat2( 0.80, -0.60, 0.60, 0.80 );
const mat2 APEX_ROT_B = mat2( -0.45, 0.89, -0.89, -0.45 );

float apexHash21( vec2 p ) {
  p = fract( p * vec2( 234.34, 435.345 ) );
  p += dot( p, p + 34.23 );
  return fract( p.x * p.y );
}

// Physical 5-12 cm raindrop splash rings + capillary breeze shimmer with fwidth AA
vec2 apexRainRipples( vec2 wp, float t, float pxFoot ) {
  vec2 slope = vec2( 0.0 );
  for ( int layer = 0; layer < 2; layer++ ) {
    float sc = layer == 0 ? 4.6 : 7.4;
    float layerAA = 1.0 - smoothstep( 0.09, 0.42, pxFoot * sc );
    if ( layerAA < 0.005 ) continue;
    float spd = layer == 0 ? 1.15 : 1.52;
    vec2 g = wp * sc + vec2( float( layer ) * 17.3, float( layer ) * 31.7 );
    vec2 cell = floor( g );
    vec2 f = fract( g ) - 0.5;
    float h = apexHash21( cell );
    float phase = fract( t * spd + h );
    vec2 offset = ( vec2( apexHash21( cell + 11.7 ), apexHash21( cell + 43.1 ) ) - 0.5 ) * 0.42;
    vec2 d = f - offset;
    float dist = length( d );
    float rad = phase * 0.44;
    float env = pow( max( 0.0, 1.0 - phase ), 1.35 ) * smoothstep( 0.0, 0.12, phase ) * ( 1.0 - smoothstep( 0.18, 0.48, dist ) );
    float ringD = ( dist - rad ) / ( 0.085 + 0.055 * phase );
    float ring = sin( ( dist - rad ) * 18.0 ) * exp( -ringD * ringD ) * env;
    slope += ( d / ( dist + 0.002 ) ) * ( ring * 0.030 * layerAA );
  }
  float windAA = 1.0 - smoothstep( 0.12, 0.50, pxFoot * 3.2 );
  slope.x += sin( wp.x * 3.4 + wp.y * 1.7 + t * 2.6 ) * 0.006 * windAA;
  slope.y += cos( wp.y * 3.1 - wp.x * 1.4 + t * 2.2 ) * 0.006 * windAA;
  return slope;
}
`;

const ASPHALT_FRAG_COLOR = /* glsl */ `
vec2 apexWp = vWorldPos.xz;
float apexWorldPx = max( fwidth( apexWp.x ), fwidth( apexWp.y ) );
float apexViewDist = length( vViewPosition );
vec4 apexMacro = texture2D( uPuddleMap, apexWp * 0.0115 );
vec4 apexMed   = texture2D( uPuddleMap, apexWp * 0.043 + vec2( 0.37, 0.61 ) );
vec4 apexFine  = texture2D( uPuddleMap, apexWp * 0.19 - vec2( 0.19, 0.43 ) );
// Smooth bilinearly-filtered rotated micro-aggregate taps (zero floor() block artifacts!)
vec4 apexMicroA = texture2D( uPuddleMap, APEX_ROT_A * apexWp * 0.72 + vec2( 0.17, 0.41 ) );
vec4 apexMicroB = texture2D( uPuddleMap, APEX_ROT_B * apexWp * 2.15 + vec2( 0.63, 0.29 ) );

float apexArcS      = vRoadPhys.x;
float apexRoadLat   = vRoadPhys.y;
float apexWashboard = clamp( vRoadPhys.z, 0.0, 1.0 );
float apexLatEdge   = abs( vRoadUv.y - 0.5 ) * 2.0;
// LiveTrack real-time session evolution map (R=rubber, G=spatial dry line, B=off-line marbles, A=braking sheen)
vec2 apexEvoUv      = vec2( fract( apexArcS / max( uTrackLength, 1.0 ) ), clamp( vRoadUv.y, 0.0, 1.0 ) );
vec4 apexEvo        = texture2D( uTrackEvoMap, apexEvoUv );
float apexEvoRubber = apexEvo.r;
float apexEvoDry    = apexEvo.g;
float apexEvoMarble = apexEvo.b;
float apexEvoBrake  = apexEvo.a;
float apexRubber    = clamp( vRoadData.x + apexEvoRubber * 0.58 * ( 1.0 - vRoadData.x * 0.45 ), 0.0, 1.0 );
float apexBrake     = clamp( vRoadData.y + apexEvoBrake * 0.55, 0.0, 1.0 );
float apexMarbles   = clamp( vRoadData.z + apexEvoMarble * 0.78, 0.0, 1.0 );
float apexLine      = vRoadData.w;
float apexNear    = 1.0 - smoothstep( 20.0, 90.0, apexViewDist );
float apexBrakeRange = 1.0 - smoothstep( 58.0, 165.0, apexViewDist );

// Multi-frequency world-space asphalt breakup (eliminates straightaway tiling)
float apexPatch = ( apexMacro.g - 0.5 ) * 0.24 + ( apexMed.g - 0.5 ) * 0.14 + ( apexFine.g - 0.5 ) * 0.08;
// Smooth organic basalt/granite micro-aggregate variation + dual-scale stochastic quartz/basalt sparkle
float apexAggFade = 1.0 - smoothstep( 10.0, 52.0, apexViewDist );
float apexMicroGrain = ( ( apexMicroA.a - 0.5 ) * 0.18 + ( apexMicroB.a - 0.5 ) * 0.14 + ( apexMicroB.b - 0.5 ) * 0.07 ) * apexAggFade;
float apexFacetAA = 1.0 - smoothstep( 0.018, 0.085, apexWorldPx );
vec4 apexFacetTapA = vec4( 0.5 );
vec4 apexFacetTapB = vec4( 0.5 );
if ( apexAggFade > 0.005 && apexFacetAA > 0.005 ) {
  apexFacetTapA = texture2D( uPuddleMap, APEX_ROT_A * apexWp * 4.8 + vec2( 0.31, 0.77 ) );
  apexFacetTapB = texture2D( uPuddleMap, APEX_ROT_B * apexWp * 7.6 + vec2( 0.59, 0.13 ) );
}
// Dual-scale world-space stochastic cell hash (110/m quartz + 48/m basalt) with fwidth pixel-footprint AA (3-40m)
vec2 apexFwWp = fwidth( apexWp );
float apexPxGeo = sqrt( max( apexFwWp.x * apexFwWp.y, 1e-8 ) );
float apexSpFootQ = apexPxGeo * 110.0;
float apexSpFootB = apexPxGeo * 48.0;
float apexSpAAQ = ( 1.0 / ( 1.0 + apexSpFootQ * apexSpFootQ * 0.11 ) ) * ( 1.0 - smoothstep( 0.055, 0.24, apexPxGeo ) );
float apexSpAAB = ( 1.0 / ( 1.0 + apexSpFootB * apexSpFootB * 0.09 ) ) * ( 1.0 - smoothstep( 0.10, 0.38, apexPxGeo ) );
float apexSparkleRange = smoothstep( 1.2, 3.0, apexViewDist ) * ( 1.0 - smoothstep( 20.0, 42.0, apexViewDist ) );
vec2 apexQuartzCell = floor( apexWp * 110.0 );
vec2 apexBasaltCell = floor( apexWp * 48.0 );
float apexQuartzHash = apexHash21( apexQuartzCell );
float apexBasaltHash = apexHash21( apexBasaltCell + vec2( 5.7, 13.3 ) );
vec2 apexQuartzFrac = fract( apexWp * 110.0 ) - 0.5;
vec2 apexBasaltFrac = fract( apexWp * 48.0 ) - 0.5;
float apexQuartzShape = mix( 1.0 - smoothstep( 0.18, 0.48, length( apexQuartzFrac ) ), 0.65, smoothstep( 0.45, 2.2, apexSpFootQ ) );
float apexBasaltShape = mix( 1.0 - smoothstep( 0.22, 0.50, length( apexBasaltFrac ) ), 0.68, smoothstep( 0.45, 2.2, apexSpFootB ) );
float apexSilicaFacet = smoothstep( 0.62, 0.96, apexQuartzHash ) * apexQuartzShape * apexSpAAQ * apexSparkleRange;
float apexBasaltFacet = smoothstep( 0.48, 0.90, apexBasaltHash ) * apexBasaltShape * apexSpAAB * apexSparkleRange;
vec2 apexQuartzTilt = ( vec2( apexHash21( apexQuartzCell + vec2( 17.3, 41.9 ) ), apexHash21( apexQuartzCell + vec2( 73.1, 29.7 ) ) ) - 0.5 ) * 0.86;
vec2 apexBasaltTilt = ( vec2( apexHash21( apexBasaltCell + vec2( 31.4, 89.2 ) ), apexHash21( apexBasaltCell + vec2( 53.8, 19.6 ) ) ) - 0.5 ) * 0.66;
float apexSparkle = clamp( apexSilicaFacet * 0.88 + apexBasaltFacet * 0.58, 0.0, 1.0 );
// Subtle longitudinal bitumen tar-seal crack veins + sparse meandering thermal seams
float apexCrackField = abs( ( apexMed.r - 0.5 ) * 1.4 + ( apexFine.b - 0.5 ) * 0.45 );
float apexTarCrack = ( 1.0 - smoothstep( 0.0035, 0.012, apexCrackField ) ) * smoothstep( 0.68, 0.86, apexMacro.b ) * apexNear;
float apexLongCoord = vRoadUv.y * 2.35 + ( apexMed.r - 0.5 ) * 0.24 + ( apexFine.g - 0.5 ) * 0.075;
float apexLongDist = abs( fract( apexLongCoord + 0.31 ) - 0.5 );
float apexLongAA = max( 0.0012, fwidth( apexLongCoord ) );
float apexLongGate = smoothstep( 0.52, 0.80, apexMacro.r * 0.55 + apexHash21( vec2( floor( apexLongCoord ), floor( apexArcS * 0.045 ) ) ) * 0.45 );
float apexLongCrack = ( 1.0 - smoothstep( 0.004, 0.011 + apexLongAA, apexLongDist ) ) * apexLongGate * apexNear;
float apexTarVein = clamp( max( apexTarCrack, apexLongCrack * 0.88 ), 0.0, 1.0 );
diffuseColor.rgb *= ( 1.0 + apexPatch + apexMicroGrain - apexTarVein * 0.26 );

// Longitudinal paver seams, resurfaced panels, repairs & transverse structural expansion joints (~42 m)
// Locked 1:1 to physics/src/road.c:121-127,244-275 (exact s_cum, sHashCell, and 0.04 * signed lateral skew).
float station = apexArcS;
float apexJointCount = max( 1.0, uSeamCount );
float apexJointSpan  = uTrackLength / apexJointCount;
float apexJointCell  = clamp( floor( apexArcS / apexJointSpan ), 0.0, apexJointCount - 1.0 );
vec3 apexHashRGB     = texture2D( uSeamHashTex, vec2( ( apexJointCell + 0.5 ) / apexJointCount, 0.5 ) ).rgb;
float apexJointHash  = dot( floor( apexHashRGB * 255.0 + 0.5 ), vec3( 65536.0, 256.0, 1.0 ) ) / 16777216.0;
float apexJointMaxJ  = min( 4.5, 0.12 * apexJointSpan );
float apexJointJit   = ( apexJointHash - 0.5 ) * 2.0 * apexJointMaxJ;
float apexJointCtr   = ( apexJointCell + 0.5 ) * apexJointSpan + apexJointJit;
float apexJointSigned = apexArcS - apexJointCtr;
float apexJointDist  = abs( apexJointSigned + ( apexFine.b - 0.5 ) * 0.008 );
float apexJointAA    = max( 0.004, fwidth( apexArcS ) * 1.15 );
float apexTarJoint   = ( 1.0 - smoothstep( 0.008, 0.022 + apexJointAA, apexJointDist ) )
  * ( 0.022 / ( 0.022 + apexJointAA ) ) * apexNear;
float apexJointBevel = -sign( apexJointSigned )
  * ( 1.0 - smoothstep( 0.024, 0.095, abs( apexJointSigned ) ) ) * smoothstep( 0.005, 0.020, abs( apexJointSigned ) )
  * apexNear;
float lane = 3.0 * vRoadUv.y + ( apexMed.b - 0.5 ) * 0.008;
float laneSigned = fract( lane + 0.5 ) - 0.5;
float seamDist = abs( laneSigned );
float aa = max( 0.0005, fwidth( lane ) );
float seam = ( 1.0 - smoothstep( 0.0025, 0.004 + aa, seamDist ) ) * 0.004 / ( 0.004 + aa );
float stripe = apexHash21( vec2( floor( lane ), floor( station / 64.0 ) ) );
float panel = step( 0.78, stripe ) * smoothstep( 0.005, 0.03, seamDist );
float patchTone = ( apexMacro.r - 0.5 ) * 0.37 + ( apexFine.b - 0.5 ) * 0.16;
diffuseColor.rgb *= 1.0 + patchTone - panel * 0.135 - seam * 0.44 - apexTarJoint * 0.16;
float polish = 1.0 - smoothstep( 0.9, 2.2, abs( apexLine ) );
vec4 fibers = texture2D( uPuddleMap, vec2( station * 0.019, apexLine * 1.23 + 0.07 * apexMacro.g ) );
float thread = fibers.b;
// Richer worn dark racing-line marbling & pronounced off-line granular vulcanized rubber marbles/clags
float apexMarbleClump  = smoothstep( 0.36, 0.70, apexMicroA.a * 0.52 + apexMicroB.g * 0.48 );
float apexMarbleSpec   = smoothstep( 0.44, 0.72, apexMicroB.a * 0.56 + apexMicroA.b * 0.44 );
float apexMarblePellet = smoothstep( 0.58, 0.80, apexFacetTapA.b * 0.58 + apexFacetTapB.a * 0.42 ) * apexFacetAA;
float apexGrooveRim = smoothstep( 0.90, 1.75, abs( apexLine ) ) * ( 1.0 - smoothstep( 2.6, 4.6, abs( apexLine ) ) );
float apexLineMarbling = apexGrooveRim * smoothstep( 0.38, 0.74, apexFine.r * 0.55 + apexMicroA.g * 0.45 ) * apexNear;
float apexGranuleMarbles = clamp( apexMarbles * ( apexMarbleClump * 0.62 + apexMarbleSpec * 0.58 + apexMarblePellet * 0.74 ), 0.0, 1.0 ) * apexAggFade;
float chips = clamp( apexMarbles * ( apexMarbleClump * 0.88 + apexMarblePellet * 0.45 ) + apexLineMarbling * 0.58, 0.0, 1.0 ) * apexAggFade;

float apexStreakTex = clamp( fibers.a * 0.65 + apexMed.b * 0.35, 0.0, 1.0 );
// Disperse worn tire paths more in fast sections than under braking.
float drift = ( ( apexMacro.r - 0.5 ) * 1.07 + ( apexMed.b - 0.5 ) * 0.42 ) * ( 1.0 - apexBrake * 0.84 );
float apexTire = abs( abs( apexLine + drift ) - 0.78 );
float apexBands = ( 1.0 - smoothstep( 0.06, 0.48, apexTire ) )
  * ( 1.0 - smoothstep( 58.0, 165.0, apexViewDist ) );
// Compatible with both direct updateSurface(wetness, timeSec) and legacy lighting.js roughness drive
float apexEffWet = max( uWetness, clamp( ( 0.82 - roughness ) / 0.56, 0.0, 1.0 ) );
float apexRubAmt = clamp( apexRubber * 0.94 + apexBands * ( 0.30 + apexBrake * 0.78 )
  * ( 0.48 + apexStreakTex ), 0.0, 0.96 );
float apexRubDark = mix( 0.25, 0.42, apexEffWet );
diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( apexRubDark, apexRubDark + 0.005, apexRubDark + 0.010 + 0.018 * apexEffWet ), apexRubAmt );
// Pronounced dual-track braking-zone vulcanized rubber streaks & subtle twin +/-0.72m threshold lockup smears
float striation = 0.5 + 0.5 * sin( 96.0 * apexLine + apexMed.r * 2.0 + apexMacro.g * 4.0 )
  * ( 1.0 - smoothstep( 0.008, 0.035, fwidth( apexLine ) ) );
float dark = ( 0.72 + apexBrake * 0.54 ) * ( 0.48 + thread * 0.52 + striation * 0.18 );
float brakeShift = 0.40 * drift + 0.32 * ( apexMacro.b - 0.5 );
float brakingTrack = 1.0 - smoothstep( 0.05, 0.25, abs( abs( apexLine + brakeShift ) - 0.80 ) );
float brakingInner = 1.0 - smoothstep( 0.04, 0.18, abs( abs( apexLine + brakeShift * 0.65 ) - 0.64 ) );
float brakingOuter = 1.0 - smoothstep( 0.04, 0.17, abs( abs( apexLine + brakeShift * 1.15 ) - 0.96 ) );
float apexLockupZone = smoothstep( 0.25, 0.72, apexBrake );
float apexLockupTwin = 1.0 - smoothstep( 0.032, 0.145, abs( abs( apexLine + brakeShift * 0.48 ) - 0.72 ) );
float apexLockupStreak = apexLockupZone * apexLockupTwin * ( 0.46 + 0.54 * apexStreakTex ) * ( 0.62 + 0.38 * thread );
float brakeStreaks = clamp( brakingTrack + ( brakingInner * 0.72 + brakingOuter * 0.48 ) * apexBrake + apexLockupStreak * 0.55, 0.0, 1.0 );
diffuseColor.rgb *= 1.0 - apexBrakeRange * ( brakeStreaks * dark * ( 0.10 + 0.78 * apexBrake ) + apexLockupStreak * 0.24 );

// Fold dry rubber deposit, off-line marbles & paver seam darkening directly into ALBEDO
// before lighting so laid racing-line rubber keeps vivid sunlit specular highlights!
float wander = apexLine + 0.58 * ( apexMacro.b - 0.5 ) + 0.2 * ( apexMed.g - 0.5 );
float rubberPass = 1.0 - smoothstep( 0.035, 0.32, abs( abs( wander ) - 0.80 ) );
float dryDeposit = apexBrakeRange * ( 1.0 - apexEffWet ) * ( 1.0 - 0.14 * apexBrake ) * (
    0.22 * apexRubber + 0.095 * apexBands + rubberPass * ( 0.075 + 0.20 * apexBrake )
  + ( 0.40 * apexRubber + 0.20 * apexBands ) * ( thread - 0.5 )
  + 0.095 * polish * ( fibers.r - 0.5 ) );
float apexAlbedoWear = clamp( dryDeposit * 0.95 + chips * 0.64 + 0.16 * seam * apexNear, 0.0, 0.74 );
diffuseColor.rgb *= ( 1.0 - apexAlbedoWear )
  * ( 1.0 - 0.08 * ( 1.0 - apexEffWet ) * apexRubber * smoothstep( 0.20, 0.85, apexBrake ) )
  * ( 1.0 - apexEvoRubber * 0.22 * ( 1.0 - apexEffWet * 0.52 ) );

// Visible darker granular rubber marbles & clags along off-line outer edges
float apexOuterMarbleEdge = smoothstep( 0.48, 0.92, apexLatEdge );
float apexMarbleDark = clamp( apexGranuleMarbles * ( 0.58 + 0.48 * apexOuterMarbleEdge ) + apexMarblePellet * apexMarbles * 0.42, 0.0, 1.0 );
diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.018, 0.019, 0.022 ), apexMarbleDark * 0.74 * ( 1.0 - apexEffWet * 0.42 ) );
float apexDust = apexMarbles * ( 0.07 + 0.10 * apexFine.g ) * ( 1.0 - apexEffWet * 0.72 );
vec3 apexDustCol = mix( vec3( 0.21, 0.22, 0.23 ), vec3( 0.28, 0.16, 0.095 ), uMoabDesert );
diffuseColor.rgb = mix( diffuseColor.rgb, apexDustCol, apexDust );

// Biome-aware Moab windblown Sedona red-sand shoulder dust creeping along outer edgeDist margins
float apexSandDust = 0.0;
if ( uMoabDesert > 0.01 ) {
  float windDrift = ( apexMacro.r - 0.5 ) * 0.22 + ( apexMed.g - 0.5 ) * 0.14 + ( apexFine.b - 0.5 ) * 0.08;
  float edgeCreep = smoothstep( 0.62, 0.995, apexLatEdge + windDrift );
  float sandStreaks = 0.62 + 0.38 * ( apexMed.b * 0.55 + apexFine.r * 0.45 );
  apexSandDust = clamp( edgeCreep * sandStreaks * ( 1.0 - apexRubber * 0.58 ), 0.0, 0.82 ) * uMoabDesert * ( 1.0 - apexEffWet * 0.65 );
  vec3 moabSandCol = mix( vec3( 0.25, 0.125, 0.062 ), vec3( 0.34, 0.175, 0.088 ), apexFine.g );
  diffuseColor.rgb = mix( diffuseColor.rgb, moabSandCol, apexSandDust * 0.56 );
}

// Soft-feathered crowned drainage puddles: consolidated to 1 wet-only tap reusing apexMed/apexFine
// (saves 3 unconditional taps when dry and 2 when wet with identical organic pool silhouettes).
float apexEvoWetGate = smoothstep( 0.18, 0.34, apexEffWet );
float apexSpatialDry = clamp( apexEvoDry * apexEvoWetGate, 0.0, 1.0 );
float apexSpatialPuddleCut = smoothstep( 0.08, 0.50, apexSpatialDry );
float apexLineDry = clamp( max( clamp( uGrooveDry, 0.0, 1.0 ) * clamp( apexRubber * 0.85 + apexBands * 0.55, 0.0, 1.0 ), apexSpatialDry * 0.96 ), 0.0, 1.0 );
float apexPuddle = 0.0;
float apexCapillaryRim = 0.0;
float apexWetRim = 0.0;
float apexGroove = polish;
float apexDamp = clamp( apexEffWet * ( 0.82 + 0.18 * apexMed.a ) * ( 1.0 - apexLineDry * 0.48 ) * ( 1.0 - apexSpatialPuddleCut * 0.42 ), 0.0, 1.0 );
if ( apexEffWet > 0.005 ) {
  vec4 apexPudB = texture2D( uPuddleMap, apexWp * 0.088 - vec2( 0.31, 0.13 ) );
  float apexCrownDrain = smoothstep( 0.50, 0.98, apexLatEdge ) * 0.12;
  float apexMidPool    = smoothstep( 0.54, 0.86, apexMed.g * 0.55 + apexPudB.r * 0.45 ) * 0.06 * ( 1.0 - apexLatEdge * 0.5 );
  float apexBrakePool  = apexBrake * ( 0.07 + 0.04 * apexBands ) * ( 0.45 + 0.55 * apexMed.r );
  float apexGrooveSweep = ( clamp( apexRubber, 0.0, 1.0 ) * 0.18 + apexLineDry * 0.42 + apexSpatialDry * 0.34 ) * ( 1.0 - apexBrake * 0.35 );
  float apexBasinRaw = apexMed.r * 0.50 + apexPudB.r * 0.36 + apexFine.b * 0.14;
  float apexBasin = clamp( ( apexBasinRaw - 0.36 ) / 0.30, 0.0, 1.0 );
  float apexStoneFade = ( 1.0 - smoothstep( 12.0, 48.0, apexViewDist ) ) * ( 1.0 - smoothstep( 0.02, 0.14, apexWorldPx ) );
  float apexStoneEdge = ( ( apexMicroA.a - 0.5 ) * 0.042 + ( apexFine.a - 0.5 ) * 0.036 ) * apexStoneFade;
  float apexBasinEdge = apexBasin + apexCrownDrain + apexMidPool + apexBrakePool - apexGrooveSweep + apexStoneEdge;
  apexPuddle = smoothstep( 0.44, 0.86, apexBasinEdge ) * apexEffWet * ( 1.0 - apexLineDry * 0.78 );
  apexPuddle *= ( 1.0 - apexSpatialPuddleCut );
  // Capillary dark wet rim meniscus right along porous puddle shorelines
  apexCapillaryRim = smoothstep( 0.32, 0.48, apexBasinEdge ) * ( 1.0 - smoothstep( 0.50, 0.72, apexBasinEdge ) ) * apexEffWet * ( 1.0 - apexLineDry * 0.55 ) * ( 1.0 - apexSpatialPuddleCut * 0.90 );
  apexWetRim = max( smoothstep( 0.30, 0.60, apexBasinEdge ) * ( 1.0 - apexPuddle * 0.85 ) * apexEffWet, apexCapillaryRim * 1.15 ) * ( 1.0 - apexSpatialPuddleCut * 0.85 );
}

// Dynamic rear-diffuser V-wake & crisp twin tire water-clearing grooves behind the moving car
float apexWakeClear = 0.0;
float apexWakeTire = 0.0;
float apexWakeTurb = 0.0;
float apexWakeFoam = 0.0;
float apexWakeLatSign = 0.0;
if ( apexEffWet > 0.02 && uCarWakeSpeed > 4.0 ) {
  vec2 wakeDelta = apexWp - uCarWakePos.xz;
  float wakeLen = clamp( 7.0 + uCarWakeSpeed * 0.36, 7.0, 26.0 );
  float behind = -dot( wakeDelta, uCarWakeFwd.xz );
  if ( behind > -0.6 && behind < wakeLen ) {
    vec2 wakeRight = vec2( -uCarWakeFwd.z, uCarWakeFwd.x );
    float wLat = dot( wakeDelta, wakeRight );
    apexWakeLatSign = sign( wLat );
    float backFrac = clamp( ( behind + 0.6 ) / wakeLen, 0.0, 1.0 );
    float spdMask = smoothstep( 4.0, 24.0, uCarWakeSpeed );
    float halfW = 0.86 + backFrac * ( 0.92 + 0.55 * spdMask );
    float vNoise = ( apexFine.b - 0.5 ) * 0.24 + ( apexMed.r - 0.5 ) * 0.16;
    float wakeCore = 1.0 - smoothstep( halfW * 0.35, halfW + 0.26, abs( wLat ) + vNoise * 0.40 );
    float trackSpread = 0.74 + backFrac * 0.08;
    float trackW = 0.19 + backFrac * 0.16;
    float tOffL = ( wLat + trackSpread + vNoise * 0.10 ) / trackW;
    float tOffR = ( wLat - trackSpread + vNoise * 0.10 ) / trackW;
    float tireL = exp( -( tOffL * tOffL ) );
    float tireR = exp( -( tOffR * tOffR ) );
    float tirePair = clamp( tireL + tireR, 0.0, 1.0 );
    float edgeCrest = smoothstep( halfW * 0.58, halfW * 0.92, abs( wLat ) )
      * ( 1.0 - smoothstep( halfW * 0.92, halfW + 0.38, abs( wLat ) ) );
    float longEnv = smoothstep( -0.55, 0.75, behind ) * pow( max( 1.0 - backFrac, 0.0 ), 1.15 );
    // Physical water-clearing tire ribbons dominate displacement; diffuser lightly ruffles center film
    float wakeMask = clamp( wakeCore * 0.32 + tirePair * 0.96, 0.0, 1.0 ) * longEnv * spdMask;
    apexWakeTire = tirePair * longEnv * spdMask * apexEffWet;
    apexWakeClear = wakeMask * apexEffWet;
    apexWakeTurb = clamp( ( wakeCore * 0.55 + edgeCrest * 1.15 ) * longEnv * spdMask, 0.0, 1.0 ) * apexEffWet;
    apexWakeFoam = edgeCrest * longEnv * spdMask * apexEffWet * ( 0.45 + 0.55 * apexFine.a );
    apexPuddle *= ( 1.0 - clamp( apexWakeClear * 0.78 + apexWakeTire * 0.22, 0.0, 0.96 ) );
  }
}

// Physical wet porous basalt darkening + capillary dark puddle meniscus + kerb-to-asphalt contact AO crease
vec3 apexPreWetAlbedo = diffuseColor.rgb;
float apexMatLum = max( max( diffuse.r, diffuse.g ), max( diffuse.b, 0.001 ) );
float apexWetTarget = mix( 1.0, 0.26, apexDamp ) * mix( 1.0, 0.65, apexPuddle );
float apexSafeWet = mix( 1.0, clamp( apexWetTarget / apexMatLum, 0.22, 1.0 ), apexEffWet );
float apexKerbCrease = smoothstep( 0.89, 0.998, apexLatEdge ) * ( 0.72 + 0.28 * apexFine.a );
diffuseColor.rgb *= apexSafeWet * ( 1.0 - apexWetRim * 0.32 - apexCapillaryRim * 0.20 ) * ( 1.0 - apexKerbCrease * 0.24 );
diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.87, 0.93, 1.04 ), apexEffWet * 0.42 );
// Water-cleared tire wake exposes darker damp basalt; carved LiveTrack spatial drying groove lifts to unmistakable lighter matte charcoal-grey
diffuseColor.rgb *= ( 1.0 - apexWakeTire * 0.24 );
vec3 dryCharcoal = max( apexPreWetAlbedo * vec3( 0.96, 0.98, 1.02 ), vec3( 0.068, 0.072, 0.078 ) * ( 0.88 + 0.24 * apexFine.g ) );
diffuseColor.rgb = mix( diffuseColor.rgb, dryCharcoal, smoothstep( 0.10, 0.60, apexSpatialDry ) * 0.48 );
diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.30, 0.35, 0.42 ), apexWakeFoam * 0.06 );
`;

const ASPHALT_FRAG_ROUGHNESS = /* glsl */ `
#ifdef USE_ROUGHNESSMAP
  float apexDryRough = clamp( texelRoughness.g * 0.96 + ( apexMed.g - 0.5 ) * 0.08 - apexMicroGrain * 0.20, 0.68, 0.96 );
#else
  float apexDryRough = 0.88;
#endif
// Laid rubber fills stone macro-pores -> rich dark satin vulcanized rubber (0.56-0.68, clamped >= 0.54, zero icy-blue glaze!)
float apexGrooveFactor = clamp( apexRubber * 0.92 + apexBands * 0.44 + brakeStreaks * apexBrake * 0.46 + apexLockupStreak * 0.32 + apexEvoRubber * 0.34 + apexEvoBrake * 0.30, 0.0, 1.0 );
float apexRubberRoughTarget = mix( 0.68, 0.56, clamp( apexBrake * 0.72 + apexStreakTex * 0.28, 0.0, 1.0 ) );
apexDryRough = mix( apexDryRough, apexRubberRoughTarget, apexGrooveFactor );
// Heavy braking-zone satin heat polish into hairpins (LiveTrack A channel)
apexDryRough = mix( apexDryRough, 0.54, apexEvoBrake * 0.42 * ( 1.0 - apexEffWet * 0.80 ) );
apexDryRough = max( 0.54, apexDryRough - 0.04 * panel - seam * 0.05 - apexTarVein * 0.07 - apexTarJoint * 0.08 );
apexDryRough = mix( apexDryRough, 0.96, clamp( apexMarbles * 0.64 + apexMarbleDark * 0.42 + apexEvoMarble * 0.38 + apexSandDust * 0.55, 0.0, 1.0 ) );
// Dry bare-stone mineral micro-facet roughness contrast (suppressed when wet or rubbered)
apexDryRough = clamp( apexDryRough - apexSparkle * 0.09 * ( 1.0 - apexEffWet * 0.85 ) * ( 1.0 - apexGrooveFactor * 0.70 ), 0.54, 0.96 );
// Non-puddle wet basalt glistens with damp-satin stone-chip sheen (0.34-0.48); capillary rim wicks smooth; puddles drop to 0.055 gloss
float apexWetRough = mix( 0.48, 0.34, apexRubber ) + ( apexFine.a - 0.5 ) * 0.14;
apexWetRough = mix( apexWetRough, 0.22, apexCapillaryRim * 0.55 );
roughnessFactor = mix( mix( apexDryRough, apexWetRough, apexDamp ), 0.055, apexPuddle );
// Carved spatial drying line lifts squeegeed tire corridor cleanly to matte damp-dry satin (0.76) out of mirror-wet tarmac
roughnessFactor = mix( roughnessFactor, 0.76, smoothstep( 0.10, 0.62, apexSpatialDry ) );
// Dynamic rear-diffuser wake & tire grooves visibly roughen and break standing water film directly behind car
roughnessFactor = mix( roughnessFactor, 0.62, clamp( apexWakeClear * 0.68 + apexWakeTire * 0.30, 0.0, 0.94 ) );
`;

const ASPHALT_FRAG_NORMAL = /* glsl */ `
vec2 apexRippleSlope = vec2( 0.0 );
vec3 apexMesoViewTilt = vec3( 0.0 );
#ifdef USE_NORMALMAP_TANGENTSPACE
  // Distance-damp micro aggregate normalMap & boost wet non-puddle basalt stone relief
  float apexMicroNormKeep = 1.0 - smoothstep( 26.0, 105.0, apexViewDist ) * 0.55;
  float apexWetGrainBoost = 1.0 + apexEffWet * ( 1.0 - apexPuddle ) * 1.15;
  normal = normalize( nonPerturbedNormal + ( normal - nonPerturbedNormal ) * ( apexMicroNormKeep * apexWetGrainBoost ) );

  // Close-range (<14m) high-frequency basalt/silica micro-aggregate bump detail (reuses fetched facet taps, zero extra fetches!)
  float apexCloseBump = ( 1.0 - smoothstep( 2.0, 14.0, apexViewDist ) ) * apexFacetAA * ( 1.0 - apexPuddle * 0.92 );
  if ( apexCloseBump > 0.005 ) {
    vec2 microGrad = vec2(
      ( apexFacetTapA.r - apexFacetTapB.r ) * 0.55 + ( apexMicroB.a - 0.5 ) * 0.45,
      ( apexFacetTapA.g - apexFacetTapB.g ) * 0.55 + ( apexMicroA.b - 0.5 ) * 0.45
    );
    normal = normalize( normal + ( tbn[ 0 ] * microGrad.x + tbn[ 1 ] * microGrad.y ) * ( 0.24 * apexCloseBump * ( 1.0 + 0.55 * apexEffWet ) ) );
  }

  // World-space laser-scanned meso-scale undulations (0.12 - 0.38 cyc/m) breaking up grazing reflections
  float apexMesoFade = 1.0 - smoothstep( 55.0, 185.0, apexViewDist );
  if ( apexMesoFade > 0.005 ) {
    vec2 w1 = apexWp * 0.88;
    vec2 w2 = APEX_ROT_A * apexWp * 1.52;
    vec2 w3 = APEX_ROT_B * apexWp * 2.26;
    vec2 gMeso = vec2(
      cos( w1.x + w1.y * 0.35 + apexMacro.r * 2.4 ) * 0.012
      + cos( w2.x * 1.1 - w2.y * 0.6 + apexMed.g * 1.8 ) * 0.0095
      + cos( w3.x + apexFine.r * 1.5 ) * 0.0055,
      sin( w1.y - w1.x * 0.42 + apexMacro.g * 2.4 ) * 0.012
      + sin( w2.y * 0.9 + w2.x * 0.7 + apexMed.b * 1.8 ) * 0.0095
      + sin( w3.y + apexFine.g * 1.5 ) * 0.0055
    );
    // Analytic meso-undulation slope modulation reusing fetched macro/med taps (zero extra texture fetches)
    gMeso += vec2( ( apexMed.r - 0.5 ) * 0.026 + ( apexMacro.b - 0.5 ) * 0.018, ( apexMed.b - 0.5 ) * 0.026 - ( apexMacro.a - 0.5 ) * 0.018 );
    vec3 mesoWorldTilt = vec3( -gMeso.x, 0.0, -gMeso.y ) * ( apexMesoFade * ( 1.0 - apexPuddle * 0.88 ) );
    apexMesoViewTilt = ( viewMatrix * vec4( mesoWorldTilt, 0.0 ) ).xyz;
    normal = normalize( normal + apexMesoViewTilt );
  }

  // Subtle beveled tar-seam / longitudinal paver-joint, transverse ~42 m expansion-joint
  // & off-line rubber-marble pellet relief + 1.35 m braking-zone washboard ripples
  float apexSeamBevel = sign( laneSigned ) * ( 1.0 - smoothstep( 0.004, 0.016, seamDist ) )
    * smoothstep( 0.0008, 0.004, seamDist ) * apexNear * ( 1.0 - apexPuddle * 0.85 );
  float apexTarDip = apexTarVein * ( apexFine.a - 0.5 ) * 0.18 * ( 1.0 - apexPuddle * 0.85 );
  float apexJointNorm = apexJointBevel * 0.09 * ( 1.0 - apexPuddle * 0.85 );
  if ( abs( apexSeamBevel ) > 0.001 || abs( apexTarDip ) > 0.001 || abs( apexJointNorm ) > 0.001 ) {
    normal = normalize( normal + tbn[ 1 ] * ( apexSeamBevel * 0.16 + apexTarDip ) + tbn[ 0 ] * apexJointNorm );
  }
  if ( apexWashboard > 0.02 && apexNear > 0.01 ) {
    float wbCycles = max( 1.0, floor( uTrackLength / 1.35 + 0.5 ) );
    float wbFreq = 6.2831853 * wbCycles / uTrackLength;
    float wbAA = 1.0 - smoothstep( 0.06, 0.28, fwidth( apexArcS * wbFreq * 0.15915494 ) );
    float wbLatMask = 1.0 - smoothstep( 0.65, 0.98, apexLatEdge );
    float wbPhase = fract( wbCycles * ( apexArcS / uTrackLength ) ) * 6.2831853 + 0.31;
    float wbWaveSlope = cos( wbPhase ) + 0.3478 * cos( 2.0 * wbPhase + 0.5 );
    float wbSlope = wbWaveSlope * apexWashboard * wbLatMask * wbAA * apexNear * ( 1.0 - apexPuddle * 0.88 );
    normal = normalize( normal - tbn[ 0 ] * ( wbSlope * 0.082 ) );
  }
  if ( apexMarbleDark > 0.06 && apexAggFade > 0.02 ) {
    float mRelief = apexMarbleDark * apexAggFade * ( 1.0 - apexPuddle * 0.85 );
    normal = normalize( normal + tbn[ 0 ] * ( ( apexFacetTapA.r - 0.5 ) * 0.14 * mRelief ) + tbn[ 1 ] * ( ( apexFacetTapB.g - 0.5 ) * 0.14 * mRelief ) );
  }

  if ( apexPuddle > 0.01 || apexWakeTurb > 0.01 ) {
    float apexRipFade = 1.0 - smoothstep( 7.0, 58.0, apexViewDist );
    apexRippleSlope = apexRainRipples( vWorldPos.xz, uTime, apexWorldPx ) * apexPuddle * apexRipFade;
    if ( apexWakeTurb > 0.01 ) {
      // Turbulent chevron V-wake water-displacement ripples trailing the car
      float wakeWave = sin( dot( apexWp, uCarWakeFwd.xz ) * 9.5 + uTime * 22.0 + apexFine.b * 4.0 );
      apexRippleSlope += vec2( wakeWave * 0.048 * apexWakeLatSign, ( apexFine.r - 0.5 ) * 0.055 ) * apexWakeTurb;
    }
    vec3 apexWaterN = normalize( nonPerturbedNormal + tbn[ 0 ] * apexRippleSlope.x + tbn[ 1 ] * apexRippleSlope.y );
    normal = normalize( mix( normal, apexWaterN, clamp( apexPuddle * 0.97 + apexWakeTurb * 0.35, 0.0, 0.98 ) ) );
  }
#endif
`;

const ASPHALT_FRAG_CLEARCOAT_NORMAL = /* glsl */ `
#if defined( USE_CLEARCOAT ) && defined( USE_NORMALMAP_TANGENTSPACE )
  clearcoatNormal = normalize( clearcoatNormal + apexMesoViewTilt * ( 0.68 * ( 1.0 - apexPuddle * 0.94 ) ) );
  if ( apexPuddle > 0.01 ) {
    vec3 apexCcWaterN = normalize(
      nonPerturbedNormal + tbn[ 0 ] * ( apexRippleSlope.x * 0.85 ) + tbn[ 1 ] * ( apexRippleSlope.y * 0.85 )
    );
    clearcoatNormal = normalize( mix( clearcoatNormal, apexCcWaterN, apexPuddle ) );
  }
#endif
`;

const ASPHALT_FRAG_CLEARCOAT_PHYS = /* glsl */ `
// Kaplanyan derivative specular anti-aliasing: suppresses grazing wet specular fizzle & micro-shimmer cleanly
{
  vec3 kapDx = dFdx( normal );
  vec3 kapDy = dFdy( normal );
  float kapVar = clamp( max( dot( kapDx, kapDx ), dot( kapDy, kapDy ) ) * ( 0.72 + 0.65 * apexEffWet ), 0.0, 0.16 );
  material.roughness = sqrt( clamp( material.roughness * material.roughness + kapVar * ( 1.0 - apexPuddle * 0.55 ), 0.0025, 1.0 ) );
  #ifdef USE_CLEARCOAT
    // Dry asphalt has 0.0 clearcoat; rain-slicked non-puddle tarmac carries a continuous thin water-film clearcoat smoothly ramping into mirror puddles
    float apexWetGate = smoothstep( 0.02, 0.07, apexEffWet );
    float apexPuddleCoat = mix( 0.26, 1.0, smoothstep( 0.06, 0.78, apexPuddle ) );
    float apexWaterFilm = clamp( apexPuddleCoat * 0.90, 0.0, 1.0 ) * apexWetGate * ( 1.0 - apexWakeTire * 0.84 );
    apexWaterFilm *= ( 1.0 - smoothstep( 0.06, 0.48, apexSpatialDry ) * 0.96 );
    material.clearcoat = apexWaterFilm;
    float apexTargetCcR = mix( 0.26, 0.055, smoothstep( 0.06, 0.78, apexPuddle ) ) + apexWakeTire * 0.26 + smoothstep( 0.06, 0.48, apexSpatialDry ) * 0.42;
    float apexBaseCcR = clamp( apexTargetCcR + geometryRoughness * ( 1.0 - apexPuddleCoat * 0.85 ), 0.055, 1.0 );
    material.clearcoatRoughness = sqrt( clamp( apexBaseCcR * apexBaseCcR + kapVar * ( 1.0 - apexPuddleCoat * 0.72 ), 0.003, 1.0 ) );
  #endif
}
`;

// Keep damp-satin non-puddle wet charcoal basalt darker than dry overcast while retaining crisp stone glisten,
// grazing-angle golden aggregate micro-sparkle (pow(spec, 64.0) mineral glints), and mirror puddles.
const ASPHALT_FRAG_WET_IBL = /* glsl */ `
#if NUM_DIR_LIGHTS > 0
vec3 spView = normalize( vViewPosition );
vec3 spHalf = normalize( directionalLights[ 0 ].direction + spView );
float spGrazing = pow( 1.0 - clamp( dot( nonPerturbedNormal, spView ), 0.0, 1.0 ), 2.2 );
float spSunVis = clamp( dot( reflectedLight.directDiffuse, vec3( 0.333 ) ) * 4.5, 0.0, 1.0 );
// Construct true view-space road tangent (vT longitudinal) & bitangent (vB transverse)
vec3 vT;
vec3 vB;
#ifdef USE_NORMALMAP_TANGENTSPACE
  vec3 rawRoadT = tbn[ 0 ] - normal * dot( tbn[ 0 ], normal );
  float rawRoadTLen2 = dot( rawRoadT, rawRoadT );
  vT = rawRoadTLen2 > 1e-8 ? rawRoadT * inversesqrt( rawRoadTLen2 ) : normalize( cross( normal, vec3( 0.0, 0.0, 1.0 ) + vec3( 1e-4, 0.0, 0.0 ) ) );
  vB = normalize( cross( normal, vT ) );
#else
  vec3 dPdxG = dFdx( vViewPosition );
  vec3 dPdyG = dFdy( vViewPosition );
  vec2 dUdxG = dFdx( vRoadUv );
  vec2 dUdyG = dFdy( vRoadUv );
  vec3 rawRoadT = dPdxG * dUdyG.y - dPdyG * dUdxG.y;
  float rawRoadTLen2 = dot( rawRoadT, rawRoadT );
  vT = rawRoadTLen2 > 1e-8 ? normalize( rawRoadT - normal * dot( rawRoadT, normal ) ) : normalize( cross( normal, vec3( 0.0, 0.0, 1.0 ) + vec3( 1e-4, 0.0, 0.0 ) ) );
  vB = normalize( cross( normal, vT ) );
#endif
// Dual-scale world-space stochastic quartz/basalt mineral micro-glint on dry sunlit asphalt (3-40m)
float spDryMask = ( 1.0 - smoothstep( 0.05, 0.48, apexEffWet ) ) * ( 1.0 - apexPuddle * 0.90 ) * ( 1.0 - apexGrooveFactor * 0.58 );
if ( apexSparkle > 0.005 && spDryMask > 0.01 && spSunVis > 0.01 ) {
  vec3 spStoneN = normalize( normal + vT * apexQuartzTilt.x + vB * apexQuartzTilt.y );
  vec3 spFacetB = normalize( normal + vT * apexBasaltTilt.x + vB * apexBasaltTilt.y );
  float spExpQ = mix( 76.0, 22.0, smoothstep( 0.45, 4.2, apexSpFootQ ) );
  float spExpB = mix( 38.0, 14.0, smoothstep( 0.45, 4.2, apexSpFootB ) );
  float spStoneGlint = pow( max( dot( spHalf, spStoneN ), 0.0 ), spExpQ ) * apexSilicaFacet * ( 0.35 + 1.45 * spGrazing );
  float spBasalt = pow( max( dot( spFacetB, spHalf ), 0.0 ), spExpB ) * apexBasaltFacet * ( 0.28 + 1.35 * spGrazing );
  vec3 spTint = mix( vec3( 1.12, 0.98, 0.80 ), vec3( 1.28, 1.14, 0.92 ), clamp( apexSilicaFacet, 0.0, 1.0 ) );
  reflectedLight.directSpecular += directionalLights[ 0 ].color * spTint * ( ( spStoneGlint * 1.45 + spBasalt * 0.52 ) * spDryMask * spSunVis );
}
// Longitudinal anisotropic GGX rubbered racing-groove sheen (alphaT = 0.24 along track, alphaB = 0.48 across track)
if ( apexEffWet < 0.45 && apexGrooveFactor > 0.08 && spSunVis > 0.01 ) {
  float grNdh = max( dot( normal, spHalf ), 0.0 );
  float grNdl = max( dot( normal, directionalLights[ 0 ].direction ), 0.0 );
  float grNdv = max( dot( normal, spView ), 0.001 );
  float grTdh = dot( vT, spHalf );
  float grBdh = dot( vB, spHalf );
  const float alphaT = 0.24;
  const float alphaB = 0.48;
  const float at2 = alphaT * alphaT;
  const float ab2 = alphaB * alphaB;
  float anisoDen = ( grTdh * grTdh ) / at2 + ( grBdh * grBdh ) / ab2 + grNdh * grNdh;
  float dAniso = 1.0 / max( 3.14159265 * alphaT * alphaB * anisoDen * anisoDen, 1e-4 );
  float grFres = 0.04 + 0.96 * pow( 1.0 - max( dot( spHalf, spView ), 0.0 ), 5.0 );
  float grVis = 0.25 / max( grNdl * grNdv + 0.18, 0.18 );
  float grAnisoSpec = clamp( dAniso * grVis * grFres * grNdl, 0.0, 1.8 );
  float grSheen = grAnisoSpec * ( 0.35 + 0.65 * spGrazing ) * apexGrooveFactor * ( 0.48 + 0.52 * apexBrake + 0.24 * apexEvoBrake + 0.18 * apexEvoRubber ) * ( 1.0 - apexEffWet * 2.0 );
  reflectedLight.directSpecular += directionalLights[ 0 ].color * vec3( 1.04, 0.98, 0.90 ) * ( grSheen * 0.24 * spSunVis );
}
#endif
if ( apexEffWet > 0.01 ) {
  float wetIblScale = mix( 1.0, mix( 0.58, 0.82, apexPuddle ), apexEffWet );
  reflectedLight.indirectSpecular *= wetIblScale;
  reflectedLight.directSpecular *= mix( 1.0, 0.72, apexEffWet * ( 1.0 - apexPuddle ) );
  // Soft highlight shoulder on standing puddles so bright sky clouds never clip into white bloom blobs
  float pudRoll = apexPuddle * apexEffWet;
  reflectedLight.indirectSpecular = mix( reflectedLight.indirectSpecular, reflectedLight.indirectSpecular / ( vec3( 1.0 ) + reflectedLight.indirectSpecular * 0.45 ), pudRoll );
  reflectedLight.directSpecular = mix( reflectedLight.directSpecular, reflectedLight.directSpecular / ( vec3( 1.0 ) + reflectedLight.directSpecular * 0.42 ), pudRoll );
  #ifdef USE_CLEARCOAT
    clearcoatSpecularIndirect *= mix( 1.0, mix( 0.46, 0.78, apexPuddle ), apexEffWet );
    clearcoatSpecularIndirect = mix( clearcoatSpecularIndirect, clearcoatSpecularIndirect / ( vec3( 1.0 ) + clearcoatSpecularIndirect * 0.50 ), pudRoll );
    clearcoatSpecularDirect = mix( clearcoatSpecularDirect, clearcoatSpecularDirect / ( vec3( 1.0 ) + clearcoatSpecularDirect * 0.45 ), pudRoll );
  #endif
  reflectedLight.indirectDiffuse *= mix( 1.0, 0.78, apexEffWet * ( 1.0 - apexPuddle ) * ( 1.0 - smoothstep( 0.10, 0.60, apexSpatialDry ) ) );
}
`;

// ---------------------------------------------------------------------------
// A reduced-resolution pass captures nearby geometry under the local road
// tangent plane. Reproject from world space between updates and fall back to
// the sky probe beyond the flat patch. Render only when water is present.
const WATER_REFLECTION = /* glsl */ `
float apexViewNdv = clamp(abs(dot(normalize(vViewPosition), nonPerturbedNormal)), 0.0, 1.0);
float apexWaterFresnel = 0.04 + 0.96 * pow(max(0.0, 1.0 - apexViewNdv), 3.8);
if (apexEffWet > .01) {
  float ndv = apexViewNdv;
  float waterFresnel = apexWaterFresnel;
  float wetFilm = clamp(mix(0.24 + 0.16 * apexGroove, 1.0, apexPuddle) * apexEffWet * (1.0 - clamp(apexWakeClear * 0.72 + apexWakeTire * 0.24, 0.0, 0.92)) * (1.0 - smoothstep(0.06, 0.48, apexSpatialDry) * 0.95), 0.0, 1.0);
  float reflWeight = clamp(wetFilm * (0.34 + 0.56 * waterFresnel), 0.0, 0.88);
  float planarCov = 0.0;
  vec3 planarCol = vec3(0.0);
  if (uMirrorStrength > 0.01) {
    vec4 clip = uMirrorVP * vec4(vWorldPos, 1.0);
    vec2 uvR = 0.5 + 0.5 * clip.xy / max(0.001, clip.w);
    vec2 rim = min(uvR, 1.0 - uvR);
    float valid = smoothstep(0.0, 0.06, min(rim.x, rim.y)) * step(0.01, clip.w);
    float farFade = 1.0 - smoothstep(68.0, 195.0, apexViewDist);
    // Feather planar reflection smoothly over crests & camber dips before perspective warp occurs
    float planeDist = abs(dot(vWorldPos, uMirrorPlane.xyz) + uMirrorPlane.w);
    float planeHeightFade = 1.0 - smoothstep(0.40, 6.2, planeDist);
    float planeNormAlign = smoothstep(0.84, 0.985, abs(dot(normalize(vWorldNormal), uMirrorPlane.xyz)));
    float planeFade = planeHeightFade * planeHeightFade * planeNormAlign;
    planarCov = clamp(uMirrorStrength * valid * farFade * planeFade * (1.0 - clamp(apexWakeClear * 0.68 + apexWakeTire * 0.26, 0.0, 0.92)), 0.0, 1.0);
    planarCov *= (1.0 - smoothstep(0.06, 0.48, apexSpatialDry) * 0.95);
    if (planarCov > 0.004) {
      vec2 distort = (normal.xy - nonPerturbedNormal.xy) * (0.045 * (1.0 - apexPuddle * 0.72))
        + (apexMed.rg - 0.5) * vec2(0.005, 0.009) * (1.0 - apexPuddle * 0.78) + 0.030 * apexRippleSlope;
      vec2 tap = clamp(uvR + distort, vec2(0.002), vec2(0.998));
      // Smooth hardware-mipmapped trilinear lookup: eliminates damp-road Poisson fizzle & speeds wet shading ~60%
      float reflLod = clamp((1.0 - apexPuddle) * 2.65 + apexWakeTurb * 1.45 + smoothstep(22.0, 120.0, apexViewDist) * 0.85, 0.15, 4.2);
      planarCol = textureLod(uRoadMirror, tap, reflLod).rgb;
    }
  }
  vec3 baseDiff = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
  vec3 baseSpec = reflectedLight.directSpecular + reflectedLight.indirectSpecular;
  #ifdef USE_CLEARCOAT
    vec3 rawSkySpec = mix(baseSpec, clearcoatSpecularIndirect + baseSpec * 0.45, apexPuddle * 0.65);
  #else
    vec3 rawSkySpec = baseSpec;
  #endif
  // Energy-preserving vivid wet mirror reflection (un-crushed HDR so brake lights, kerbs & floodlights gleam!)
  // with matched skyFallback exposure to eliminate crest transition seams.
  vec3 skyEnvSpec = rawSkySpec / (vec3(1.0) + rawSkySpec * 0.18);
  vec3 skyFallback = baseDiff * (0.42 - 0.20 * apexPuddle) + min(skyEnvSpec, vec3(3.2)) * (0.84 + 0.10 * apexPuddle);
  vec3 planarMirror = (planarCol / (vec3(1.0) + planarCol * 0.16)) * 0.88;
  planarMirror = max(planarMirror, skyEnvSpec * (0.26 + 0.34 * waterFresnel));
  vec3 envChoice = mix(skyFallback, min(planarMirror, vec3(3.2)), planarCov);
  // Preserve local headlights / stadium floodlights / taillights directSpecular across wet puddles
  vec3 localLampSpec = reflectedLight.directSpecular / (vec3(1.0) + reflectedLight.directSpecular * 0.30);
  vec3 wetLampPreserve = min(localLampSpec * (1.0 + 0.85 * apexPuddle * apexEffWet) * reflWeight * 0.85, vec3(2.8));
  outgoingLight *= mix(1.0, 0.90, apexEffWet * (1.0 - apexPuddle));
  vec3 wetSoftOut = outgoingLight / (vec3(1.0) + max(outgoingLight - vec3(1.40), vec3(0.0)) * 0.35);
  outgoingLight = mix(outgoingLight, wetSoftOut, apexPuddle * apexEffWet * 0.65);
  outgoingLight = mix(outgoingLight, envChoice, reflWeight) + wetLampPreserve;
}
// Fast analytic red FIA rear-rain-light broken puddle glint (wet) + subtle localized
// dry-night crimson taillight grazing asphalt sheen directly 0.4..3.2 m behind diffuser (0 extra lights)
if (uCarWakePos.y > -500.0 && abs(vWorldPos.y - uCarWakePos.y) < 3.5 && (apexEffWet > 0.01 || uHeadlightInt > 0.25)) {
  vec2 rlTailXZ = uCarWakePos.xz - uCarWakeFwd.xz * 2.15;
  vec2 rlDelta = apexWp - rlTailXZ;
  float rlBehind = -dot(rlDelta, uCarWakeFwd.xz);
  if (rlBehind > -0.20 && rlBehind < 9.5) {
    vec2 rlRight = vec2(-uCarWakeFwd.z, uCarWakeFwd.x);
    float rlLat = dot(rlDelta, rlRight);
    vec3 rearRainStreak = vec3(0.0);
    if (apexEffWet > 0.01) {
      float rlW = 0.15 + max(rlBehind, 0.0) * 0.032;
      float rlCoreX = rlLat / max(rlW, 1e-4);
      float rlSideW = rlW * 0.80;
      float rlSideLX = (rlLat + 0.62) / max(rlSideW, 1e-4);
      float rlSideRX = (rlLat - 0.62) / max(rlSideW, 1e-4);
      float rlCore = exp(-(rlCoreX * rlCoreX));
      float rlSideL = exp(-(rlSideLX * rlSideLX));
      float rlSideR = exp(-(rlSideRX * rlSideRX));
      float rlLong = smoothstep(-0.20, 0.38, rlBehind) * exp(-max(rlBehind, 0.0) * (0.62 - 0.18 * apexPuddle));
      float rlWave = 0.5 + 0.5 * sin(rlBehind * 7.8 + apexMed.r * 6.2 + apexFine.g * 4.5 - uTime * 3.6);
      float rlRipple = smoothstep(0.22, 0.88, rlWave * (0.58 + 0.42 * apexFine.a) + length(apexRippleSlope) * 1.25);
      float rlStrobe = 0.72 + 0.28 * step(0.0, sin(uTime * 25.1327));
      float rlRefl = apexPuddle * (0.35 + 0.65 * rlRipple) * (0.32 + 0.68 * apexWaterFresnel) * apexEffWet;
      float rlMask = (rlCore * 0.82 + (rlSideL + rlSideR) * 0.12) * rlLong * rlStrobe * rlRefl;
      rearRainStreak += vec3(1.05, 0.055, 0.025) * min(rlMask * 0.32, 0.38);
    }
    if (uHeadlightInt > 0.25 && rlBehind > 0.25 && rlBehind < 3.40) {
      float rlNight = smoothstep(0.25, 0.75, uHeadlightInt);
      float rlDryW = 0.24 + max(rlBehind, 0.0) * 0.09;
      float rlDryCoreX = rlLat / max(rlDryW, 1e-4);
      float rlDrySideW = 0.20 + max(rlBehind, 0.0) * 0.07;
      float rlDrySideLX = (rlLat + 0.60) / max(rlDrySideW, 1e-4);
      float rlDrySideRX = (rlLat - 0.60) / max(rlDrySideW, 1e-4);
      float rlDryCore = exp(-(rlDryCoreX * rlDryCoreX));
      float rlDrySideL = exp(-(rlDrySideLX * rlDrySideLX));
      float rlDrySideR = exp(-(rlDrySideRX * rlDrySideRX));
      float rlDryLong = smoothstep(0.32, 0.62, rlBehind) * (1.0 - smoothstep(2.05, 3.25, rlBehind)) * exp(-max(rlBehind - 0.40, 0.0) * 0.75);
      float rlGrazing = 0.22 + 0.78 * pow(max(0.0, 1.0 - apexViewNdv), 2.6);
      float rlGrain = 0.62 + 0.38 * smoothstep(0.22, 0.78, apexFine.a * 0.54 + apexMicroA.g * 0.46);
      float rlDryFade = 1.0 - apexPuddle * apexEffWet * 0.85;
      float rlDryMask = (rlDryCore * 0.78 + (rlDrySideL + rlDrySideR) * 0.24) * rlDryLong * rlGrazing * rlGrain * rlNight * rlDryFade;
      rearRainStreak += vec3(1.05, 0.055, 0.025) * min(rlDryMask * 0.28, 0.11);
    }
    outgoingLight += rearRainStreak;
  }
}
`;

const REFLECT_PROBE_LAYER = 29;
const REFLECT_CAR_LAYER = 28;

function roadReflection(track, group, ribbonMesh, mirror, vp, strength, mirrorPlane) {
  let target, previous = -Infinity, prevCallT = 0, wetCadence = 0.016, wetDeferred = 0;
  // 1×1 black dummy texture swapped into uRoadMirror during reflection capture so wet road
  // markings (edge/start/grid/sector strips) never form a WebGL2 framebuffer feedback loop.
  const dummyMirror = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
  dummyMirror.needsUpdate = true;
  let lastSceneChildCount = -1;
  const taggedCarRoots = new WeakSet();
  const eye = new THREE.PerspectiveCamera();
  const n = new THREE.Vector3(), center = new THREE.Vector3(), next = new THREE.Vector3();
  const delta = new THREE.Vector3(), dir = new THREE.Vector3(), plane = new THREE.Plane();
  const camFwd = new THREE.Vector3(), lookPt = new THREE.Vector3();
  const clip = new THREE.Vector4(), q = new THREE.Vector4();
  const sourceQuat = new THREE.Quaternion();
  const tagCarReflectSubtree = (root) => {
    if (!root || taggedCarRoots.has(root)) return;
    taggedCarRoots.add(root);
    root.traverse((obj) => {
      if (obj.userData?.skipReflection || obj.isSprite) return;
      obj.layers.enable(REFLECT_CAR_LAYER);
    });
  };
  const syncReflectCarLayers = (scene) => {
    if (!scene) return;
    const kids = scene.children;
    if (kids.length === lastSceneChildCount) return;
    lastSceneChildCount = kids.length;
    for (let i = 0; i < kids.length; i++) {
      const ch = kids[i];
      if (!ch || ch === group || ch.isLight || ch.isSprite) continue;
      const ud = ch.userData;
      if (!ud || ud.updateSurface || ud.updateAmbience || ud.skipReflection) continue;
      if (ud.bodyMeshes || ud.updateTelemetry || ud.setHeadlights || ud.setBrakeGlow || ud.flex || ud.isAICar) {
        tagCarReflectSubtree(ch);
      }
    }
  };
  const findNearestTrackSample = (lx, lz, seedIdx) => {
    const S = track.S;
    let bestI = ((seedIdx % S) + S) % S;
    let cSeed = track.center[bestI];
    let bestD2 = (cSeed[0] - lx) ** 2 + (cSeed[2] - lz) ** 2;
    // Fast local window search around seed; widen to stride-4 global scan for distant TV tripods
    if (bestD2 > 45 * 45) {
      const stride = Math.max(1, (S / 180) | 0);
      for (let k = 0; k < S; k += stride) {
        const c = track.center[k];
        const d2 = (c[0] - lx) ** 2 + (c[2] - lz) ** 2;
        if (d2 < bestD2) { bestD2 = d2; bestI = k; }
      }
    }
    const win = 36;
    const startI = bestI;
    for (let d = -win; d <= win; d++) {
      const idx = ((startI + d) % S + S) % S;
      const c = track.center[idx];
      const d2 = (c[0] - lx) ** 2 + (c[2] - lz) ** 2;
      if (d2 < bestD2) { bestD2 = d2; bestI = idx; }
    }
    const iNext = (bestI + 1) % S;
    const p0 = track.center[bestI], p1 = track.center[iNext];
    const vx = p1[0] - p0[0], vz = p1[2] - p0[2];
    const vLen2 = vx * vx + vz * vz;
    const frac = vLen2 > 1e-4 ? Math.max(0, Math.min(1, ((lx - p0[0]) * vx + (lz - p0[2]) * vz) / vLen2)) : 0;
    return { i: bestI, j: iNext, frac };
  };
  group.userData.restoreContext = () => {
    target?.dispose();
    target = null;
    mirror.value = null;
    strength.value = 0;
    previous = -Infinity;
  };
  return function(renderer, scene, camera, fraction, wetness, t, force = false) {
    strength.value = 0;
    if (wetness < .1 || innerWidth < 720 || fraction < 0 || !Number.isFinite(fraction)) return;
    const S = track.S;
    const seedPos = (((fraction % 1) + 1) % 1) * S;
    const seedI = Math.floor(seedPos) % S;
    // Snap reflection plane to the track sample nearest the camera's forward look-point
    // so both cockpit/chase AND long-range broadcast TV cameras stay locked to wet tarmac!
    camFwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
    const seedC = track.center[seedI];
    const camToSeed = Math.hypot(camera.position.x - seedC[0], camera.position.z - seedC[2]);
    const lookAhead = Math.min(28, Math.max(8, camToSeed * 0.65));
    lookPt.copy(camera.position).addScaledVector(camFwd, lookAhead);
    const sample = findNearestTrackSample(lookPt.x, lookPt.z, seedI);
    n.fromArray(track.up[sample.i]).lerp(next.fromArray(track.up[sample.j]), sample.frac).normalize();
    center.fromArray(track.center[sample.i]).lerp(next.fromArray(track.center[sample.j]), sample.frac);
    delta.copy(camera.position).sub(center);
    if (delta.dot(n) < .06 || delta.lengthSq() > 260 * 260) return;
    strength.value = wetness;

    // Throttle expensive reflection render pass to <= 60 Hz (saves ~105 passes/sec at 165 FPS!)
    // while immediately refreshing on boot (!target), force = true, time rewind, or TV camera cuts.
    // CRITICAL: Keep uMirrorVP & uMirrorPlane locked to the exact captured texture until the next
    // capture pass so intermediate 120-165 FPS frames never slide/jitter wet puddle reflections!
    const camMovedSq = target && eye.userData.source ? camera.position.distanceToSquared(eye.userData.source) : Infinity;
    const callDt = t - prevCallT;
    prevCallT = t;
    if (callDt > 0 && callDt < 0.12) wetCadence += 0.08 * (callDt - wetCadence);
    // Only bypass wet reflection pacing on true camera cuts/teleports (>= 5m jump or >= 20° snap),
    // never on normal smooth cornering! 45 Hz on 120-165 Hz workstations, silky 30 Hz on 60 Hz Haswell/GTX-1080,
    // staggered 1 frame behind PaintProbe.stepLive (max 1 deferred tick so wet reflections NEVER starve!).
    const camCut = target ? (camMovedSq >= 25.0 || Math.abs(camera.quaternion.dot(sourceQuat)) < 0.94) : true;
    const minInterval = (wetness <= 0.12 || wetCadence > 0.012) ? (1 / 30) : (1 / 45);
    const elapsed = t - previous;
    if (!force && target && elapsed >= 0 && elapsed < minInterval && !camCut) return;
    if (!force && !camCut && target && scene?.userData?._probeSteppedAt === t && wetDeferred < 1) {
      wetDeferred++;
      return;
    }
    wetDeferred = 0;

    mirrorPlane.value.set(n.x, n.y, n.z, -n.dot(center));
    eye.position.copy(delta.reflect(n)).add(center);
    dir.set(0,0,-1).applyQuaternion(camera.quaternion).reflect(n);
    eye.up.set(0,1,0).applyQuaternion(camera.quaternion).reflect(n);
    eye.lookAt(dir.add(eye.position));
    eye.updateMatrixWorld();
    eye.projectionMatrix.copy(camera.projectionMatrix);
    vp.value.multiplyMatrices(eye.projectionMatrix,eye.matrixWorldInverse);

    if (!target) {
      const isWebGL2 = Boolean(renderer.capabilities?.isWebGL2);
      const useHalfFloat = Boolean(isWebGL2 &&
        (renderer.extensions?.has?.("EXT_color_buffer_half_float") ||
         renderer.extensions?.has?.("EXT_color_buffer_float")));
      target = new THREE.WebGLRenderTarget(isWebGL2 ? 512 : 384, isWebGL2 ? 288 : 216, {
        type: useHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
        colorSpace: THREE.LinearSRGBColorSpace,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: true,
        depthBuffer: true,
        stencilBuffer: false,
      });
      target.texture.name = "Water reflection";
      mirror.value = target.texture;
      eye.userData.source = new THREE.Vector3();
    }
    previous = t;
    eye.userData.source.copy(camera.position);
    sourceQuat.copy(camera.quaternion);
    // Replace the near clip plane with the road plane. This excludes terrain
    // below the reflected camera and avoids drawing the undercroft of hills.
    plane.setFromNormalAndCoplanarPoint(n,center).applyMatrix4(eye.matrixWorldInverse);
    clip.set(plane.normal.x,plane.normal.y,plane.normal.z,plane.constant);
    q.set(Math.sign(clip.x),Math.sign(clip.y),1,1).applyMatrix4(camera.projectionMatrixInverse);
    clip.multiplyScalar(2/clip.dot(q));
    const m = eye.projectionMatrix.elements;
    m[2]=clip.x; m[6]=clip.y; m[10]=clip.z+1; m[14]=clip.w;
    eye.projectionMatrixInverse.copy(eye.projectionMatrix).invert();

    // Render PROBE_LAYER (macro world, trees, buildings, kerbs, fast sky — skipping 4,800 verge grass/crowd instances)
    // plus REFLECT_CAR_LAYER (player & AI rival cars/wheels) for rich, ultra-fast mipmapped wet reflections.
    syncReflectCarLayers(scene);
    if (scene?.userData?.probeLayerReady) {
      eye.layers.set(REFLECT_PROBE_LAYER);
      eye.layers.enable(REFLECT_CAR_LAYER);
    } else {
      eye.layers.set(0);
    }

    const old = renderer.getRenderTarget();
    const shadow = renderer.shadowMap.autoUpdate;
    const pending = renderer.shadowMap.needsUpdate;
    const prevAutoClear = renderer.autoClear;
    const prevToneMapping = renderer.toneMapping;
    // Hide ONLY ribbonMesh (not the whole trackGroup) so red/white FIA apex kerbs reflect vividly in wet puddles!
    const ribbonVis = ribbonMesh ? ribbonMesh.visible : true;
    const groupVis = group.visible;
    const prevMirrorTex = mirror.value;
    const prevMirrorStr = strength.value;
    const prevFastShadow = WORLD_ATMO?.uFastShadow ? WORLD_ATMO.uFastShadow.value : 0.0;
    try {
      renderer.shadowMap.autoUpdate = renderer.shadowMap.needsUpdate = false;
      renderer.autoClear = true;
      if ("toneMapping" in renderer) renderer.toneMapping = THREE.NoToneMapping;
      if (WORLD_ATMO?.uFastShadow) WORLD_ATMO.uFastShadow.value = 1.0;
      scene?.userData?.setFastSky?.(true);
      mirror.value = dummyMirror;
      strength.value = 0;
      if (ribbonMesh) ribbonMesh.visible = false;
      else group.visible = false;
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(scene, eye);
    } finally {
      if (WORLD_ATMO?.uFastShadow) WORLD_ATMO.uFastShadow.value = prevFastShadow;
      mirror.value = prevMirrorTex || target.texture;
      strength.value = prevMirrorStr;
      if (ribbonMesh) ribbonMesh.visible = ribbonVis;
      else group.visible = groupVis;
      scene?.userData?.setFastSky?.(false);
      if ("toneMapping" in renderer) renderer.toneMapping = prevToneMapping;
      renderer.setRenderTarget(old);
      renderer.autoClear = prevAutoClear;
      renderer.shadowMap.autoUpdate = shadow;
      renderer.shadowMap.needsUpdate = pending;
    }
  };
}

// Track Mesh Builder
// ---------------------------------------------------------------------------

export function buildTrackMeshes(track) {
  const group = new THREE.Group();
  const n = track.S;
  const kappa = smoothedCurvature(track);
  const biome = inferCircuitBiome(track);
  const biomePal = getBiomeGrassPalette(biome);
  group.userData.biome = biome;

  // ---- Terrain (shoulders + v2 aprons + ground) with biome-aware turf PBR + dirt verge transition
  const terrainGeo = new THREE.BufferGeometry();
  const terrainVerts = track.verts.slice();
  for (let i = 0; i < n; i++) {
    terrainVerts[(i * 4 + 1) * 3 + 1] -= 0.04;
    terrainVerts[(i * 4 + 2) * 3 + 1] -= 0.04;
  }
  const vcount = track.verts.length / 3;
  const terrainUv = new Float32Array(vcount * 2);
  for (let v = 0; v < vcount; v++) {
    terrainUv[v * 2] = terrainVerts[v * 3] * 0.065;
    terrainUv[v * 2 + 1] = terrainVerts[v * 3 + 2] * 0.065;
  }
  terrainGeo.setAttribute("position", new THREE.BufferAttribute(terrainVerts, 3));
  terrainGeo.setAttribute("uv", new THREE.BufferAttribute(terrainUv, 2));
  // TRK1 stores 32-bit collision indices including floating physics-only kerb strips
  // at vertices [n*12 .. vcount-4) (v2) or [n*4 .. vcount) (v1) for road.c rumble
  // physics. Exclude those physics strips from the visual grass mesh so they never
  // slice through our sculpted FIA kerbs, while keeping track.tris untouched.
  const hasApron = vcount >= n * 12 + 4;
  const physKerbStart = hasApron ? n * 12 : n * 4;
  const physKerbEnd = hasApron ? vcount - 4 : vcount;
  const visTerrainTris = [];
  for (let t = 0; t < track.tris.length; t += 3) {
    const a = track.tris[t], b = track.tris[t + 1], c = track.tris[t + 2];
    if (
      (a >= physKerbStart && a < physKerbEnd) ||
      (b >= physKerbStart && b < physKerbEnd) ||
      (c >= physKerbStart && c < physKerbEnd)
    ) continue;
    visTerrainTris.push(a, b, c);
  }
  terrainGeo.setIndex(new THREE.BufferAttribute(
    vcount <= 65535 ? new Uint16Array(visTerrainTris) : new Uint32Array(visTerrainTris), 1));
  terrainGeo.computeVertexNormals();
  {
    const apronEnd = hasApron ? n * 12 : n * 4;
    const colors = new Float32Array(vcount * 3);
    const mowMask = new Float32Array(vcount);
    const vergeEdge = new Float32Array(vcount);
    let s = (Number(fnv1a64(track.bytes) & 0xffffffffn) >>> 0) || 1;
    const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const grassRich = new THREE.Color(biomePal.richHex);
    const grassDeep = new THREE.Color(biomePal.deepHex);
    const grassOuter = new THREE.Color(biomePal.outerHex);
    const vergeSoil = new THREE.Color(biomePal.vergeHex);
    const tmpC = new THREE.Color();

    for (let v = 0; v < vcount; v++) {
      const m = (rnd() - 0.5) * 0.14;
      if (v < n * 4) {
        const lane = v & 3;
        // Inner road-edge shoulder verts (1 & 2) stay lush rich turf with only subtle verge soil blend
        if (lane === 1 || lane === 2) {
          tmpC.copy(grassRich).lerp(vergeSoil, 0.12);
          mowMask[v] = 0.80;
          vergeEdge[v] = 1.0;
        } else {
          tmpC.copy(grassRich).lerp(vergeSoil, 0.06);
          mowMask[v] = 1.0;
          vergeEdge[v] = 0.0;
        }
        colors[v * 3]     = tmpC.r * (1 + m * 0.7);
        colors[v * 3 + 1] = tmpC.g * (1 + m);
        colors[v * 3 + 2] = tmpC.b * (1 + m * 0.55);
      } else if (v < apronEnd) {
        const row = (v - n * 4) & 3;
        const tRow = (row + 1) / 4;
        tmpC.copy(grassRich).lerp(grassDeep, tRow * 0.78);
        if (row === 3) tmpC.lerp(grassOuter, 0.85);
        const shade = 1 - 0.025 * (row + 1);
        const rowNoise = row === 3 ? m * 0.25 : m;
        colors[v * 3]     = tmpC.r * (1 + rowNoise * 0.7) * shade;
        colors[v * 3 + 1] = tmpC.g * (1 + rowNoise) * shade;
        colors[v * 3 + 2] = tmpC.b * (1 + rowNoise * 0.55) * shade;
        mowMask[v] = row === 0 ? 0.42 : row === 1 ? 0.12 : 0.0;
      } else {
        // Exact color lock with ambience.js valley ground so apron blends invisibly
        colors[v * 3]     = grassOuter.r;
        colors[v * 3 + 1] = grassOuter.g;
        colors[v * 3 + 2] = grassOuter.b;
        mowMask[v] = 0.0;
      }
    }
    terrainGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    terrainGeo.setAttribute("aMow", new THREE.BufferAttribute(mowMask, 1));
    terrainGeo.setAttribute("aVergeEdge", new THREE.BufferAttribute(vergeEdge, 1));
  }
  const turfTex = grassTexture();
  const turfNorm = grassNormalMap();
  const turfWetUniform = { value: 0.0 };
  const grassMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: turfTex,
    normalMap: turfNorm,
    normalScale: new THREE.Vector2(1.55, 1.55),
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.0,
    envMapIntensity: 0.42,
  });
  applyMeadowTurfShader(grassMat, {
    biome,
    trackApron: true,
    wetnessUniform: turfWetUniform,
    cloudStrength: 0.65,
    cacheKey: `ApexTrackTurf2026_v3_${biome}`,
  });
  // Let the car and asphalt populate depth before shading the turf below.
  // CRITICAL: trackGroup.children[0] MUST remain the terrain mesh (grounding.test.js).
  const terrain = new THREE.Mesh(terrainGeo, grassMat);
  terrain.renderOrder = 2;
  group.add(cullIndexedLoop(terrain, 320));
  group.userData.grassMat = grassMat;
  group.userData.grassTex = turfTex;

  // Fast exact rendered-terrain elevation sampler for 2x subdivided kerbs & Astroturf grounding
  const sampleExactTerrY = (() => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < terrainVerts.length; i += 3) {
      const vx = terrainVerts[i], vz = terrainVerts[i + 2];
      if (vx < minX) minX = vx;
      if (vx > maxX) maxX = vx;
      if (vz < minZ) minZ = vz;
      if (vz > maxZ) maxZ = vz;
    }
    const GRID = 32;
    const invX = GRID / Math.max(1e-3, maxX - minX);
    const invZ = GRID / Math.max(1e-3, maxZ - minZ);
    const cells = Array.from({ length: GRID * GRID }, () => []);
    const triCount = visTerrainTris.length / 3;
    for (let t = 0; t < triCount; t++) {
      const i0 = visTerrainTris[t * 3] * 3;
      const i1 = visTerrainTris[t * 3 + 1] * 3;
      const i2 = visTerrainTris[t * 3 + 2] * 3;
      const x0 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.min(terrainVerts[i0], terrainVerts[i1], terrainVerts[i2]) - minX) * invX)));
      const x1 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.max(terrainVerts[i0], terrainVerts[i1], terrainVerts[i2]) - minX) * invX)));
      const z0 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.min(terrainVerts[i0 + 2], terrainVerts[i1 + 2], terrainVerts[i2 + 2]) - minZ) * invZ)));
      const z1 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.max(terrainVerts[i0 + 2], terrainVerts[i1 + 2], terrainVerts[i2 + 2]) - minZ) * invZ)));
      for (let gz = z0; gz <= z1; gz++) {
        for (let gx = x0; gx <= x1; gx++) cells[gz * GRID + gx].push(t);
      }
    }
    return (x, z) => {
      const gx = Math.floor((x - minX) * invX);
      const gz = Math.floor((z - minZ) * invZ);
      if (gx < 0 || gx >= GRID || gz < 0 || gz >= GRID) return null;
      const list = cells[gz * GRID + gx];
      let bestY = -Infinity;
      for (let k = 0; k < list.length; k++) {
        const t = list[k];
        const i0 = visTerrainTris[t * 3] * 3;
        const i1 = visTerrainTris[t * 3 + 1] * 3;
        const i2 = visTerrainTris[t * 3 + 2] * 3;
        const ax = terrainVerts[i0], ay = terrainVerts[i0 + 1], az = terrainVerts[i0 + 2];
        const bx = terrainVerts[i1], by = terrainVerts[i1 + 1], bz = terrainVerts[i1 + 2];
        const cx = terrainVerts[i2], cy = terrainVerts[i2 + 1], cz = terrainVerts[i2 + 2];
        const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
        const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
        const det = e1x * e2z - e1z * e2x;
        if (Math.abs(det) < 1e-9) continue;
        const dx = x - ax, dz = z - az;
        const u = (dx * e2z - dz * e2x) / det;
        if (u < -1e-5 || u > 1 + 1e-5) continue;
        const v = (e1x * dz - e1z * dx) / det;
        if (v < -1e-5 || u + v > 1 + 1e-5) continue;
        const y = ay + u * e1y + v * e2y;
        if (y > bestY) bestY = y;
      }
      return bestY > -Infinity ? bestY : null;
    };
  })();

  const guide = circuitGuide(track, kappa);
  const { brake, lineOff, distance } = guide;
  const microSync = computeRoadMicroSync(track, kappa);
  group.userData.microSync = microSync;
  if (!track.corners && guide.turns) track.corners = guide.turns;
  if (!Number.isFinite(track.totalLength)) track.totalLength = microSync.totalLen;

  // ---- High-res 11-row drivable PBR asphalt ribbon (matches physics parabolic crown)
  // aRoadData = (rubber groove, braking intensity, edge marbles, line offset in m).
  // aRoadPhys = (exact s_cum arc-length m, signed lateral offset l m, 4..58 m washboard [0..1]).
  const ROWS = [-1, -0.86, -0.68, -0.48, -0.25, 0, 0.25, 0.48, 0.68, 0.86, 1];

  const R = ROWS.length;
  // Duplicate the first cross section at the end. Wrapping the last triangle
  // directly to UV zero compresses every texture repeat onto the finish line.
  const pos = new Float32Array((n + 1) * R * 3);
  const uvs = new Float32Array((n + 1) * R * 2);
  const roadData = new Float32Array((n + 1) * R * 4);
  const roadPhys = new Float32Array((n + 1) * R * 3);
  const repeats = Math.round(distance[n] / 6);
  for (let station = 0; station <= n; station++) {
    const i = station % n;
    const c = v3(track.center[i]), u = v3(track.up[i]), t = v3(track.tangent[i]);
    const side = new THREE.Vector3().crossVectors(u, t).normalize();
    const half = track.width[i] * 0.5;
    const uAlong = repeats * (distance[station] / distance[n]);
    const sArc = microSync.sCum[station];
    const bVal = brake[i];
    // Curvature-derivative braking pad density boost right ahead of tight corners
    const kHere = Math.abs(kappa[i]);
    let maxDk = 0;
    for (let la = 2; la <= 12; la++) {
      const dk = Math.abs(kappa[(i + la) % n]) - kHere;
      if (dk > maxDk) maxDk = dk;
    }
    const brakePad = Math.max(0, Math.min(1, (maxDk - 0.006) / 0.020)) * Math.max(0.28, bVal);
    const effBrake = Math.min(1, bVal + brakePad * 0.42);
    const wbVal = microSync.washboard[i];
    const grooveW = 1.45 * (1 + 0.42 * effBrake);
    for (let r = 0; r < R; r++) {
      const f = ROWS[r];
      const lat = f * half;
      const p = c.clone().addScaledVector(side, lat).addScaledVector(u, roadH(f));
      const vIdx = station * R + r;
      pos.set([p.x, p.y, p.z], vIdx * 3);
      uvs.set([uAlong, (f + 1) * 0.5], vIdx * 2);

      // Dual-track rubbered-in racing groove centered on lineOff[i]
      const dLine = lat - lineOff[i];
      const wheelTrack =
        0.62 * Math.exp(-Math.pow((dLine - 0.78) / (grooveW * 0.56), 2)) +
        0.62 * Math.exp(-Math.pow((dLine + 0.78) / (grooveW * 0.56), 2)) +
        0.46 * Math.exp(-Math.pow(dLine / grooveW, 2));
      const rub = Math.min(1, wheelTrack * (0.70 + 0.56 * effBrake));
      const brk = Math.min(1, effBrake * Math.exp(-Math.pow(dLine / (grooveW * 1.18), 2)));

      // Off-line marbles accumulate near outer margins away from the racing line
      const nearEdge = Math.max(0, Math.min(1, (Math.abs(f) - 0.50) / 0.40));
      const offLine = Math.max(0, Math.min(1, (Math.abs(dLine) - 1.35) / 1.75));
      const marbles = nearEdge * offLine;
      roadData.set([rub, brk, marbles, dLine], vIdx * 4);
      roadPhys.set([sArc, lat, wbVal], vIdx * 3);
    }
  }
  const idx = [];
  for (let i = 0; i < n; i++) {
    const j = i + 1;
    for (let r = 0; r < R - 1; r++) {
      const a = i * R + r, b = i * R + r + 1, c2 = j * R + r, d = j * R + r + 1;
      // CCW from +up: (c2 - a) x (b - a) = (+t) x (+side) = +up
      idx.push(a, c2, b, c2, d, b);
    }
  }
  const ribbonGeo = new THREE.BufferGeometry();
  ribbonGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  ribbonGeo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  ribbonGeo.setAttribute("aRoadData", new THREE.BufferAttribute(roadData, 4));
  ribbonGeo.setAttribute("aRoadPhys", new THREE.BufferAttribute(roadPhys, 3));
  ribbonGeo.setIndex(idx);
  ribbonGeo.computeVertexNormals();
  const normals = ribbonGeo.attributes.normal;
  for (let r = 0; r < R; r++) {
    const last = n * R + r;
    const avg = new THREE.Vector3().fromBufferAttribute(normals, r)
      .add(new THREE.Vector3().fromBufferAttribute(normals, last)).normalize();
    normals.setXYZ(r, avg.x, avg.y, avg.z);
    normals.setXYZ(last, avg.x, avg.y, avg.z);
  }

  const pbrMaps = asphaltPBRMaps(biome);
  const seamHashTex = new THREE.DataTexture(microSync.seamHashBytes, microSync.seamCount, 1, THREE.RGBAFormat);
  seamHashTex.wrapS = THREE.ClampToEdgeWrapping;
  seamHashTex.wrapT = THREE.ClampToEdgeWrapping;
  seamHashTex.minFilter = THREE.NearestFilter;
  seamHashTex.magFilter = THREE.NearestFilter;
  seamHashTex.generateMipmaps = false;
  seamHashTex.needsUpdate = true;

  // ---- LiveTrack Real-Time Session Track Evolution Texture (512 × 32 RGBA8 = 64 KB VRAM, ~6m texels, zero GC)
  //   R: Dynamic session rubber buildup (0 green -> 1 heavily rubbered satin racing groove)
  //   G: Local spatial wet-line drying / water displacement along real player + AI tire tracks
  //   B: Dynamic off-line granular rubber marble / clag pushed laterally outward in high-slip corners
  //   A: Heavy braking-zone rubber polish / heat sheen
  const EVO_W = 512;
  const EVO_W_MASK = EVO_W - 1;
  const EVO_H = 32;
  const EVO_SIZE = EVO_W * EVO_H * 4;
  const trackEvoData = new Uint8Array(EVO_SIZE);
  const trackEvoAccum = new Float32Array(EVO_SIZE);
  const trackEvoTex = new THREE.DataTexture(trackEvoData, EVO_W, EVO_H, THREE.RGBAFormat);
  trackEvoTex.wrapS = THREE.RepeatWrapping;
  trackEvoTex.wrapT = THREE.ClampToEdgeWrapping;
  trackEvoTex.minFilter = THREE.LinearFilter;
  trackEvoTex.magFilter = THREE.LinearFilter;
  trackEvoTex.generateMipmaps = false;
  trackEvoTex.flipY = false;
  trackEvoTex.colorSpace = THREE.NoColorSpace;
  trackEvoTex.needsUpdate = true;

  const evoTotalLen = Math.max(1, microSync.totalLen || distance[n] || 1000);
  const evoInvTotalLen = 1 / evoTotalLen;
  const evoHalfW = new Float32Array(EVO_W);
  {
    let stCursor = 0;
    for (let x = 0; x < EVO_W; x++) {
      const targetS = ((x + 0.5) / EVO_W) * evoTotalLen;
      while (stCursor + 1 < n && microSync.sCum[stCursor + 1] < targetS) stCursor++;
      evoHalfW[x] = Math.max(2.5, (track.width[stCursor % n] || 12) * 0.5);
    }
  }
  const EVO_KERNEL = new Float32Array([
    0.36, 0.68, 0.36,
    0.68, 1.00, 0.68,
    0.36, 0.68, 0.36,
  ]);
  let evoDirty = false;
  let evoHasWetOrMarble = false;
  let evoTickFrames = 0;
  let evoRainAccumDt = 0;
  let evoLastUploadMs = 0;

  const flushTrackEvolution = () => {
    trackEvoTex.needsUpdate = true;
    evoDirty = false;
    evoTickFrames = 0;
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
      evoLastUploadMs = performance.now();
    }
  };

  const splatTrackEvolution = (s, latOffset, loadNorm = 1, slipMag = 0, wetness = 0, brakeAmt = 0, dt = 0.016) => {
    if (!Number.isFinite(s) || !Number.isFinite(latOffset) || !Number.isFinite(dt) || dt <= 0) return;
    const cDt = dt > 0.1 ? 0.1 : dt;
    let u = s * evoInvTotalLen;
    u = u - Math.floor(u);
    const cx = (u * EVO_W) & EVO_W_MASK;
    const hw = evoHalfW[cx];
    const latNorm = latOffset / hw;
    if (latNorm < -1.08 || latNorm > 1.08) return;

    const v = 0.5 + 0.5 * (latNorm < -1 ? -1 : latNorm > 1 ? 1 : latNorm);
    const cy = Math.max(0, Math.min(EVO_H - 1, (v * (EVO_H - 1) + 0.5) | 0));
    const load = Number.isFinite(loadNorm) ? (loadNorm < 0 ? 0 : loadNorm > 2.0 ? 2.0 : loadNorm) : 1.0;
    const slip = Number.isFinite(slipMag) ? (slipMag < 0 ? 0 : slipMag > 2.5 ? 2.5 : slipMag) : 0.0;
    const wet = Number.isFinite(wetness) ? (wetness < 0 ? 0 : wetness > 1.0 ? 1.0 : wetness) : 0.0;
    const brk = Number.isFinite(brakeAmt) ? (brakeAmt < 0 ? 0 : brakeAmt > 1.0 ? 1.0 : brakeAmt) : 0.0;

    const dryFactor = Math.max(0.14, 1.0 - wet * 0.86);
    const dR = cDt * load * (0.18 + 0.48 * slip + 0.28 * brk) * dryFactor * 255.0;
    const dG = wet > 0.08 ? cDt * (0.68 + 0.96 * load + 0.28 * slip) * Math.min(1.0, (wet - 0.05) * 2.5) * 255.0 : 0.0;
    const dA = (brk > 0.20 && wet < 0.55)
      ? cDt * load * (brk - 0.18) * (0.56 + 0.38 * slip) * (1.0 - wet * 0.85) * 255.0
      : 0.0;
    const absLatNorm = latNorm < 0 ? -latNorm : latNorm;
    const dBDirect = (absLatNorm > 0.44 && slip > 0.12 && wet < 0.55)
      ? cDt * load * (slip - 0.10) * 0.30 * (1.0 - wet) * 255.0
      : 0.0;

    if (dR > 0 || dG > 0 || dA > 0 || dBDirect > 0) {
      let ki = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const y = cy + dy;
        if (y < 0 || y >= EVO_H) { ki += 3; continue; }
        const rowOff = y * EVO_W;
        for (let dx = -1; dx <= 1; dx++) {
          const w = EVO_KERNEL[ki++];
          const o = (rowOff + ((cx + dx) & EVO_W_MASK)) << 2;
          if (dR > 0) {
            const cur = trackEvoAccum[o];
            const nxt = cur + dR * w * (1.0 - cur * (1 / 255));
            const clamped = nxt > 255 ? 255 : nxt;
            trackEvoAccum[o] = clamped;
            trackEvoData[o] = (clamped + 0.5) | 0;
          }
          if (dG > 0) {
            const cur = trackEvoAccum[o + 1];
            const nxt = cur + dG * w * (1.0 - cur * (1 / 255));
            const clamped = nxt > 255 ? 255 : nxt;
            trackEvoAccum[o + 1] = clamped;
            trackEvoData[o + 1] = (clamped + 0.5) | 0;
            evoHasWetOrMarble = true;
          }
          if (dBDirect > 0) {
            const cur = trackEvoAccum[o + 2];
            const nxt = cur + dBDirect * w * (1.0 - cur * (1 / 255));
            const clamped = nxt > 255 ? 255 : nxt;
            trackEvoAccum[o + 2] = clamped;
            trackEvoData[o + 2] = (clamped + 0.5) | 0;
            evoHasWetOrMarble = true;
          }
          if (dA > 0) {
            const cur = trackEvoAccum[o + 3];
            const nxt = cur + dA * w * (1.0 - cur * (1 / 255));
            const clamped = nxt > 255 ? 255 : nxt;
            trackEvoAccum[o + 3] = clamped;
            trackEvoData[o + 3] = (clamped + 0.5) | 0;
          }
        }
      }
      evoDirty = true;
    }

    // High-slip lateral marble/clag fling pushed outward toward track edges (B channel)
    if (slip > 0.14 && wet < 0.55) {
      const outSign = latNorm >= 0 ? 1 : -1;
      const cyMarble = Math.max(0, Math.min(EVO_H - 1, cy + outSign * 3));
      const dBOut = cDt * load * (slip - 0.12) * 0.62 * (1.0 - wet) * 255.0;
      let ki = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const y = cyMarble + dy;
        if (y < 0 || y >= EVO_H) { ki += 3; continue; }
        const rowOff = y * EVO_W;
        for (let dx = -1; dx <= 1; dx++) {
          const w = EVO_KERNEL[ki++];
          const o = ((rowOff + ((cx + dx) & EVO_W_MASK)) << 2) + 2;
          const cur = trackEvoAccum[o];
          const nxt = cur + dBOut * w * (1.0 - cur * (1 / 255));
          const clamped = nxt > 255 ? 255 : nxt;
          trackEvoAccum[o] = clamped;
          trackEvoData[o] = (clamped + 0.5) | 0;
        }
      }
      evoHasWetOrMarble = true;
      evoDirty = true;
    }

    // Fallback upload throttle (~6 frames @ 60 Hz = 95 ms) if tickTrackEvolution isn't invoked by caller
    if (evoDirty && (evoTickFrames === 0 || evoLastUploadMs === 0)) {
      const nowMs = typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : 0;
      if (nowMs === 0 || evoLastUploadMs === 0 || nowMs - evoLastUploadMs >= 95) {
        trackEvoTex.needsUpdate = true;
        evoDirty = false;
        evoLastUploadMs = nowMs;
      }
    }
  };

  const tickTrackEvolution = (dt = 0.016, wetness = 0, forceUpload = false) => {
    const cDt = Number.isFinite(dt) && dt > 0 ? (dt > 0.25 ? 0.25 : dt) : 0;
    const wet = Number.isFinite(wetness) ? (wetness < 0 ? 0 : wetness > 1 ? 1 : wetness) : 0;
    evoTickFrames++;
    if (wet > 0.45 && cDt > 0 && evoHasWetOrMarble) {
      evoRainAccumDt += cDt;
    }
    if (!forceUpload && evoTickFrames < 6) return;
    evoTickFrames = 0;

    // Gentle uniform rain refill of spatial dry lines (G) & subtle marble wash-off (B) when wetness > 0.45
    if (evoRainAccumDt > 0 && wet > 0.45 && evoHasWetOrMarble) {
      const rainRate = (wet - 0.45) * evoRainAccumDt;
      const gDecay = Math.max(0, 1.0 - rainRate * 0.095);
      const bDecay = Math.max(0, 1.0 - rainRate * 0.016);
      evoRainAccumDt = 0;
      let anyLeft = false;
      for (let o = 0; o < EVO_SIZE; o += 4) {
        const gVal = trackEvoAccum[o + 1];
        if (gVal > 0.05) {
          const ng = gVal * gDecay;
          trackEvoAccum[o + 1] = ng < 0.05 ? 0 : ng;
          trackEvoData[o + 1] = (trackEvoAccum[o + 1] + 0.5) | 0;
          if (ng >= 0.05) anyLeft = true;
          evoDirty = true;
        }
        const bVal = trackEvoAccum[o + 2];
        if (bVal > 0.05) {
          const nb = bVal * bDecay;
          trackEvoAccum[o + 2] = nb < 0.05 ? 0 : nb;
          trackEvoData[o + 2] = (trackEvoAccum[o + 2] + 0.5) | 0;
          if (nb >= 0.05) anyLeft = true;
          evoDirty = true;
        }
      }
      evoHasWetOrMarble = anyLeft;
    } else {
      evoRainAccumDt = 0;
    }

    if (forceUpload || evoDirty) {
      trackEvoTex.needsUpdate = true;
      evoDirty = false;
      if (typeof performance !== "undefined" && typeof performance.now === "function") {
        evoLastUploadMs = performance.now();
      }
    }
  };

  const resetTrackEvolution = () => {
    trackEvoAccum.fill(0);
    trackEvoData.fill(0);
    trackEvoTex.needsUpdate = true;
    evoDirty = false;
    evoHasWetOrMarble = false;
    evoTickFrames = 0;
    evoRainAccumDt = 0;
    evoLastUploadMs = 0;
  };

  // Expose LiveTrack evolution hooks cleanly on track, trackGroup.userData, and trackGroup
  track.splatTrackEvolution = splatTrackEvolution;
  track.tickTrackEvolution = tickTrackEvolution;
  track.flushTrackEvolution = flushTrackEvolution;
  track.resetTrackEvolution = resetTrackEvolution;
  track.trackEvoTex = trackEvoTex;
  group.splatTrackEvolution = splatTrackEvolution;
  group.tickTrackEvolution = tickTrackEvolution;
  group.flushTrackEvolution = flushTrackEvolution;
  group.resetTrackEvolution = resetTrackEvolution;
  group.trackEvoTex = trackEvoTex;
  group.userData.splatTrackEvolution = splatTrackEvolution;
  group.userData.tickTrackEvolution = tickTrackEvolution;
  group.userData.flushTrackEvolution = flushTrackEvolution;
  group.userData.resetTrackEvolution = resetTrackEvolution;
  group.userData.trackEvoTex = trackEvoTex;
  group.userData.trackEvoData = trackEvoData;

  const asphaltUniforms = {
    uWetness: { value: 0.0 },
    uGrooveDry: { value: 0.0 },
    uTime: { value: 0.0 },
    uMoabDesert: { value: biome === "moab" ? 1.0 : 0.0 },
    uTrackLength: { value: Math.max(1, microSync.totalLen || 1000) },
    uSeamCount: { value: microSync.seamCount },
    uSeamHashTex: { value: seamHashTex },
    uPuddleMap: { value: pbrMaps.puddleMap },
    uTrackEvoMap: { value: trackEvoTex },
    uCarWakePos: { value: new THREE.Vector3(0, -999, 0) },
    uCarWakeFwd: { value: new THREE.Vector3(0, 0, 1) },
    uCarWakeSpeed: { value: 0.0 },
    uHeadlightInt: WORLD_ATMO.uHeadlightInt,
  };
  const mirror = { value: null }, mirrorVP = { value: new THREE.Matrix4() };
  const mirrorPlane = { value: new THREE.Vector4(0, 1, 0, 0) }, strength = { value: 0 };
  Object.assign(asphaltUniforms, {
    uRoadMirror: mirror,
    uMirrorVP: mirrorVP,
    uMirrorPlane: mirrorPlane,
    uMirrorStrength: strength,
  });
  group.userData.setGrooveDry = (dryness = 0) => {
    asphaltUniforms.uGrooveDry.value = Number.isFinite(dryness) ? Math.max(0, Math.min(1, dryness)) : 0;
  };
  // Zero-allocation dynamic rear-diffuser water-clearing V-wake hook
  group.userData.setCarWake = (pos, fwd, speed = 0) => {
    if (pos) {
      const px = typeof pos.x === "number" ? pos.x : pos[0];
      const py = typeof pos.y === "number" ? pos.y : pos[1];
      const pz = typeof pos.z === "number" ? pos.z : pos[2];
      if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
        asphaltUniforms.uCarWakePos.value.set(px, py, pz);
      }
    }
    if (fwd) {
      const fx = typeof fwd.x === "number" ? fwd.x : fwd[0];
      const fz = typeof fwd.z === "number" ? fwd.z : fwd[2];
      if (Number.isFinite(fx) && Number.isFinite(fz)) {
        const fLen = Math.hypot(fx, fz);
        if (fLen > 1e-4) asphaltUniforms.uCarWakeFwd.value.set(fx / fLen, 0, fz / fLen);
      }
    }
    asphaltUniforms.uCarWakeSpeed.value = speed > 0 && Number.isFinite(speed) ? speed : 0;
  };
  const asphaltMat = new THREE.MeshPhysicalMaterial({
    color: biome === "moab" ? 0xfff8f0 : 0xffffff,
    map: pbrMaps.map,
    normalMap: pbrMaps.normalMap,
    normalScale: new THREE.Vector2(0.52, 0.52),
    roughnessMap: pbrMaps.roughnessMap,
    roughness: 0.88,
    metalness: 0.02,
    ior: 1.50,
    reflectivity: 0.36,
    clearcoat: 0.02,
    clearcoatRoughness: 0.32,
    envMapIntensity: 0.52,
    side: THREE.DoubleSide,
  });
  asphaltMat.customProgramCacheKey = () => "ApexAsphalt2026_v12";
  asphaltMat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, asphaltUniforms);

    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${ASPHALT_VERT_PARS}`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>\n${ASPHALT_VERT_BODY}`);

    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${ASPHALT_FRAG_PARS}`)
      .replace("#include <color_fragment>", `#include <color_fragment>\n${ASPHALT_FRAG_COLOR}`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\n${ASPHALT_FRAG_ROUGHNESS}`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${ASPHALT_FRAG_NORMAL}`)
      .replace("#include <clearcoat_normal_fragment_maps>", `#include <clearcoat_normal_fragment_maps>\n${ASPHALT_FRAG_CLEARCOAT_NORMAL}`)
      .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>\n${ASPHALT_FRAG_WET_IBL}`)
      .replace("#include <opaque_fragment>", `${WATER_REFLECTION}\n#include <opaque_fragment>`)
      .replace("#include <lights_physical_fragment>", `#include <lights_physical_fragment>\n${ASPHALT_FRAG_CLEARCOAT_PHYS}`);

    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      cloudStrength: 0.68,
      farFadeStart: 155.0,
      farFadeEnd: 220.0,
    });
  };
  const ribbonMesh = new THREE.Mesh(ribbonGeo, asphaltMat);
  ribbonMesh.renderOrder = 1;
  ribbonMesh.receiveShadow = true;
  cullIndexedLoop(ribbonMesh, 20 * (R - 1));
  const cullRibbon = ribbonMesh.onBeforeRender;
  let savedMirrorStrength = null;
  ribbonMesh.onBeforeRender = (renderer, scene, camera, ...rest) => {
    cullRibbon(renderer, scene, camera, ...rest);
    if (scene?.userData?.apexMirrorPass) {
      savedMirrorStrength = strength.value;
      strength.value = 0;
    }
  };
  ribbonMesh.onAfterRender = () => {
    if (savedMirrorStrength !== null) {
      strength.value = savedMirrorStrength;
      savedMirrorStrength = null;
    }
  };
  group.add(ribbonMesh);
  group.userData.asphaltMat = asphaltMat;
  group.userData.reflectSurface = roadReflection(track, group, ribbonMesh, mirror, mirrorVP, strength, mirrorPlane);

  // Two-row strip index pairs (sign-aware CCW so normals always point +up)
  const stripIdxPos = [];
  const stripIdxNeg = [];
  for (let i = 0; i < n; i++) {
    const j = i + 1;
    stripIdxPos.push(2 * i, 2 * j, 2 * i + 1, 2 * j, 2 * j + 1, 2 * i + 1);
    stripIdxNeg.push(2 * i, 2 * i + 1, 2 * j, 2 * j, 2 * i + 1, 2 * j + 1);
  }

  // Helper: unify standing rain puddles & planar wet reflections across all painted road markings
  // (edge lines, start/finish checkers, grid boxes, timing loops) using shared asphaltUniforms.
  const applyWetRoadMarkingShader = (shader, edgeBias = 0.02) => {
    shader.uniforms.uWetness = asphaltUniforms.uWetness;
    shader.uniforms.uTime = asphaltUniforms.uTime;
    shader.uniforms.uPuddleMap = asphaltUniforms.uPuddleMap;
    shader.uniforms.uRoadMirror = asphaltUniforms.uRoadMirror;
    shader.uniforms.uMirrorVP = asphaltUniforms.uMirrorVP;
    shader.uniforms.uMirrorPlane = asphaltUniforms.uMirrorPlane;
    shader.uniforms.uMirrorStrength = asphaltUniforms.uMirrorStrength;
    const biasLit = Number(edgeBias).toFixed(3);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vMarkWorld;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvMarkWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform float uWetness;
uniform float uTime;
uniform sampler2D uPuddleMap;
uniform sampler2D uRoadMirror;
uniform mat4 uMirrorVP;
uniform vec4 uMirrorPlane;
uniform float uMirrorStrength;
varying vec3 vMarkWorld;`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float mPuddle = 0.0;
        if (uWetness > 0.005) {
          vec2 mWp = vMarkWorld.xz;
          vec4 mMed  = texture2D(uPuddleMap, mWp * 0.043 + vec2(0.37, 0.61));
          vec4 mFine = texture2D(uPuddleMap, mWp * 0.19 - vec2(0.19, 0.43));
          vec4 mPudB = texture2D(uPuddleMap, mWp * 0.088 - vec2(0.31, 0.13));
          float mBasinRaw = mMed.r * 0.50 + mPudB.r * 0.36 + mFine.b * 0.14;
          float mBasin = clamp((mBasinRaw - 0.36) / 0.30, 0.0, 1.0);
          mPuddle = smoothstep(0.44, 0.86, mBasin + ${biasLit}) * uWetness;
          diffuseColor.rgb *= mix(1.0, 0.64, mPuddle);
          diffuseColor.rgb *= mix(vec3(1.0), vec3(0.89, 0.94, 1.03), uWetness * 0.35);
        }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        if (uWetness > 0.005) {
          roughnessFactor = mix(roughnessFactor, 0.06, mPuddle);
        }`,
      )
      .replace(
        "#include <opaque_fragment>",
        `if (uWetness > 0.01) {
          float mViewDist = length(vViewPosition);
          float mNdv = clamp(abs(dot(normalize(vViewPosition), normalize(normal))), 0.0, 1.0);
          float mFres = 0.04 + 0.96 * pow(1.0 - mNdv, 3.8);
          float mReflW = clamp((0.06 * uWetness + 0.94 * mPuddle) * (0.28 + 0.58 * mFres), 0.0, 0.84);
          vec3 mSpec = reflectedLight.directSpecular + reflectedLight.indirectSpecular;
          vec3 mReflCol = mSpec / (vec3(1.0) + mSpec * 0.18);
          if (uMirrorStrength > 0.01 && mReflW > 0.005) {
            vec4 mClip = uMirrorVP * vec4(vMarkWorld, 1.0);
            vec2 mUvR = 0.5 + 0.5 * mClip.xy / max(0.001, mClip.w);
            vec2 mRim = min(mUvR, 1.0 - mUvR);
            float mValid = smoothstep(0.0, 0.06, min(mRim.x, mRim.y)) * step(0.01, mClip.w);
            float mFar = 1.0 - smoothstep(68.0, 195.0, mViewDist);
            float mPDist = abs(dot(vMarkWorld, uMirrorPlane.xyz) + uMirrorPlane.w);
            float mPFade = 1.0 - smoothstep(0.40, 6.2, mPDist);
            float mCov = clamp(uMirrorStrength * mValid * mFar * mPFade * mPFade, 0.0, 1.0);
            if (mCov > 0.004) {
              vec2 mRip = vec2(
                sin(vMarkWorld.x * 3.4 + vMarkWorld.z * 1.7 + uTime * 2.6),
                cos(vMarkWorld.z * 3.1 - vMarkWorld.x * 1.4 + uTime * 2.2)
              ) * (0.004 * mPuddle);
              vec2 mTap = clamp(mUvR + mRip, vec2(0.002), vec2(0.998));
              float mLod = clamp((1.0 - mPuddle) * 2.4 + smoothstep(22.0, 120.0, mViewDist) * 0.85, 0.15, 4.0);
              vec3 mPlanar = textureLod(uRoadMirror, mTap, mLod).rgb;
              mPlanar = (mPlanar / (vec3(1.0) + mPlanar * 0.16)) * 0.88;
              mReflCol = mix(mReflCol, min(mPlanar, vec3(3.2)), mCov);
            }
          }
          outgoingLight = mix(outgoingLight, mReflCol, mReflW);
        }
        #include <opaque_fragment>`,
      );
  };

  // ---- Weathered 20 cm FIA white track-limit edge lines (physically lit, world-space wear + unified wet puddles)
  const paintTex = roadPaintTexture();
  const edgeMat = new THREE.MeshStandardMaterial({
    color: 0xe8edf3,
    map: paintTex,
    transparent: true,
    depthWrite: false,
    roughness: 0.62,
    metalness: 0.0,
    envMapIntensity: 0.45,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });
  edgeMat.customProgramCacheKey = () => "ApexEdgePaint2026_v2";
  edgeMat.onBeforeCompile = (shader) => {
    shader.uniforms.uEdgeNoise = { value: pbrMaps.puddleMap };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vEdgeWorld;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvEdgeWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uEdgeNoise;\nvarying vec3 vEdgeWorld;")
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        vec2 eWp = vEdgeWorld.xz;
        vec4 eMacro = texture2D(uEdgeNoise, eWp * 0.042 + vec2(0.11, 0.43));
        vec4 eFine  = texture2D(uEdgeNoise, eWp * 0.28 - vec2(0.37, 0.19));
        // World-space tire-crossing scuffs, weathering breakup & abraded paint micro-chips
        float eScuff = smoothstep(0.56, 0.84, eMacro.r * 0.62 + eFine.b * 0.38);
        diffuseColor.rgb *= (0.86 + 0.22 * eMacro.g) * (1.0 - eScuff * 0.56);
        diffuseColor.a *= clamp(1.0 - smoothstep(0.74, 0.94, eFine.a * 0.65 + eMacro.b * 0.35) * 0.42, 0.48, 1.0);`,
      );
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      cloudStrength: 0.68,
      farFadeStart: 155.0,
      farFadeEnd: 220.0,
    });
    applyWetRoadMarkingShader(shader, 0.10);
  };
  for (const sign of [-1, 1]) {
    const ep = new Float32Array((n + 1) * 2 * 3);
    const euv = new Float32Array((n + 1) * 2 * 2);
    for (let station = 0; station <= n; station++) {
      const i = station % n;
      const c = v3(track.center[i]), u = v3(track.up[i]), t = v3(track.tangent[i]);
      const side = new THREE.Vector3().crossVectors(u, t).normalize();
      const half = track.width[i] * 0.5;
      const latA = sign * (half - 0.34);
      const latB = sign * (half - 0.14);
      const pA = c.clone().addScaledVector(side, latA).addScaledVector(u, roadH(latA / half) + 0.011);
      const pB = c.clone().addScaledVector(side, latB).addScaledVector(u, roadH(latB / half) + 0.011);
      ep.set([pA.x, pA.y, pA.z], station * 6);
      ep.set([pB.x, pB.y, pB.z], station * 6 + 3);
      const uLen = Math.round(distance[n] / 5) * distance[station] / distance[n];
      euv.set([uLen, 0], station * 4);
      euv.set([uLen, 1], station * 4 + 2);
    }
    const eg = new THREE.BufferGeometry();
    eg.setAttribute("position", new THREE.BufferAttribute(ep, 3));
    eg.setAttribute("uv", new THREE.BufferAttribute(euv, 2));
    eg.setIndex(sign > 0 ? stripIdxPos : stripIdxNeg);
    eg.computeVertexNormals();
    const em = new THREE.Mesh(eg, edgeMat);
    em.renderOrder = 3;
    em.receiveShadow = true;
    group.add(em);
  }

  // Helper: sample exact rendered asphalt edge & terrain shoulder elevation at lateral offset dOut
  // (dOut = 0 at asphalt edge, dOut > 0 outward along the terrain shoulder quad).
  const sampleShoulderXZ = (sIdx, sign, dOut) => {
    const ri = (sIdx * R + (sign > 0 ? R - 1 : 0)) * 3;
    const ei = (sIdx * 4 + (sign > 0 ? 2 : 1)) * 3;
    const oi = (sIdx * 4 + (sign > 0 ? 3 : 0)) * 3;
    const rx = pos[ri], ry = pos[ri + 1], rz = pos[ri + 2];
    const ex = terrainVerts[ei], ey = terrainVerts[ei + 1], ez = terrainVerts[ei + 2];
    const ox = terrainVerts[oi], oy = terrainVerts[oi + 1], oz = terrainVerts[oi + 2];
    const dx = ox - ex, dz = oz - ez;
    const span = Math.hypot(dx, dz) || 8.0;
    const ux = dx / span, uz = dz / span;
    const x = rx + ux * dOut;
    const z = rz + uz * dOut;
    const frac = dOut > 0 ? Math.min(1, dOut / span) : 0;
    const approxTerrY = dOut > 0 ? ey + (oy - ey) * frac : ry;
    return { x, z, roadY: ry, approxTerrY };
  };

  const sampleShoulder = (sIdx, sign, dOut) => {
    const b = sampleShoulderXZ(sIdx, sign, dOut);
    const exactY = sampleExactTerrY(b.x, b.z);
    return { x: b.x, z: b.z, roadY: b.roadY, terrY: exactY !== null ? exactY : b.approxTerrY };
  };

  // Smooth Catmull-Rom curve interpolation at fractional sub-stations for kerbs & Astroturf
  const sampleShoulderFrac = (sA, frac, sign, dOut, curveBlend = 1.0) => {
    if (frac <= 1e-4) return sampleShoulder(sA, sign, dOut);
    const sPrev = (sA - 1 + n) % n;
    const sB = (sA + 1) % n;
    const sNext = (sA + 2) % n;
    const p1 = sampleShoulderXZ(sA, sign, dOut);
    const p2 = sampleShoulderXZ(sB, sign, dOut);
    let x = p1.x + (p2.x - p1.x) * frac;
    let z = p1.z + (p2.z - p1.z) * frac;
    const roadY = p1.roadY + (p2.roadY - p1.roadY) * frac;
    if (curveBlend > 0.01) {
      const p0 = sampleShoulderXZ(sPrev, sign, dOut);
      const p3 = sampleShoulderXZ(sNext, sign, dOut);
      const t = frac, t2 = t * t, t3 = t2 * t;
      const cx = 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
      const cz = 0.5 * ((2 * p1.z) + (-p0.z + p2.z) * t + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 + (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3);
      x += (cx - x) * curveBlend;
      z += (cz - z) * curveBlend;
    }
    const exactY = sampleExactTerrY(x, z);
    const linTerrY = p1.approxTerrY + (p2.approxTerrY - p1.approxTerrY) * frac;
    return { x, z, roadY, terrY: exactY !== null ? exactY : linTerrY };
  };

  // Continuous weathered concrete-to-gravel shoulder transition sealing the -4 cm terrain
  // offset everywhere around the circuit and feathering organically into the grass verge.
  let vergeMat = null;
  {
    const vp = [], vuv = [], valpha = [], vidx = [];
    const M = 4;
    for (const sign of [-1, 1]) {
      const baseSign = vp.length / 3;
      for (let station = 0; station <= n; station++) {
        const s = station % n;
        const p0 = sampleShoulder(s, sign, -0.02);
        const p1 = sampleShoulder(s, sign, 0.18);
        const p2 = sampleShoulder(s, sign, 0.46);
        const p3 = sampleShoulder(s, sign, 0.74);
        const uLen = (distance[station] / 4.0);
        // Inner lip meets asphalt flush; mid transitions concrete -> compacted gravel; outer feathers cleanly into turf
        vp.push(
          p0.x, p0.roadY - 0.001, p0.z,
          p1.x, Math.max(p1.terrY + 0.008, (p1.roadY * 0.65 + p1.terrY * 0.35)), p1.z,
          p2.x, p2.terrY + 0.005, p2.z,
          p3.x, p3.terrY - 0.055, p3.z,
        );
        vuv.push(uLen, 0.0, uLen, 0.06, uLen, 0.14, uLen, 0.22);
        valpha.push(1.0, 0.96, 0.46, 0.0);
      }
      for (let i = 0; i < n; i++) {
        const rowA = baseSign + i * M;
        const rowB = baseSign + (i + 1) * M;
        for (let m = 0; m < M - 1; m++) {
          const a0 = rowA + m, a1 = rowA + m + 1, b0 = rowB + m, b1 = rowB + m + 1;
          if (sign > 0) vidx.push(a0, b0, a1, b0, b1, a1);
          else vidx.push(a0, a1, b0, b0, a1, b1);
        }
      }
    }
    if (vp.length) {
      const vg = new THREE.BufferGeometry();
      vg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(vp), 3));
      vg.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(vuv), 2));
      vg.setAttribute("aVergeFade", new THREE.BufferAttribute(new Float32Array(valpha), 1));
      vg.setIndex(vidx);
      vg.computeVertexNormals();
      vergeMat = new THREE.MeshStandardMaterial({
        color: 0xbcb6aa,
        map: pbrMaps.map,
        roughness: 0.88,
        metalness: 0.02,
        envMapIntensity: 0.55,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        side: THREE.DoubleSide,
      });
      vergeMat.customProgramCacheKey = () => "ApexRoadVerge2026_v3";
      vergeMat.onBeforeCompile = (shader) => {
        shader.uniforms.uVergeNoise = { value: pbrMaps.puddleMap };
        shader.uniforms.uVergeMoab = { value: biome === "moab" ? 1.0 : 0.0 };
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nattribute float aVergeFade;\nvarying vec3 vVergeWorld;\nvarying float vVergeFade;")
          .replace("#include <begin_vertex>", "#include <begin_vertex>\nvVergeWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvVergeFade = aVergeFade;");
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nuniform sampler2D uVergeNoise;\nuniform float uVergeMoab;\nvarying vec3 vVergeWorld;\nvarying float vVergeFade;")
          .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
            vec2 vgWp = vVergeWorld.xz;
            vec4 vgMacro = texture2D(uVergeNoise, vgWp * 0.09 + vec2(0.17, 0.31));
            vec4 vgFine  = texture2D(uVergeNoise, vgWp * 0.68 - vec2(0.41, 0.23));
            // Transition smoothly from weathered concrete shoulder -> warm gravelly dirt (or Sedona red sand on Moab)
            float gravelMix = 1.0 - smoothstep(0.38, 0.95, vVergeFade);
            vec3 concBase = mix(vec3(0.84, 0.85, 0.83), vec3(0.94, 0.80, 0.66), uVergeMoab * 0.55);
            vec3 gravBase = mix(vec3(0.94, 0.84, 0.68), vec3(1.16, 0.70, 0.44), uVergeMoab);
            vec3 concTint = concBase * (0.86 + 0.24 * vgFine.a);
            vec3 gravTint = gravBase * (0.72 + 0.48 * vgFine.r) * (0.88 + 0.22 * vgMacro.g);
            diffuseColor.rgb *= mix(concTint, gravTint, gravelMix);
            // Organic pebble-broken alpha feathering into adjacent turf
            float vgNoise = (vgFine.b - 0.5) * 0.34 + (vgMacro.r - 0.5) * 0.20;
            diffuseColor.a *= smoothstep(0.06, 0.78, vVergeFade + vgNoise * (1.0 - vVergeFade));`,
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
      const vm = new THREE.Mesh(vg, vergeMat);
      vm.renderOrder = 2;
      vm.receiveShadow = true;
      group.add(vm);
    }
  }

  // ---- 3D Sculpted Sawtooth Chamfered FIA Kerbs + Terrain-Hugging Tapered Astroturf
  const kerbMaps = kerbPBRMaps();
  const kerbMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: kerbMaps.map,
    normalMap: kerbMaps.normalMap,
    normalScale: new THREE.Vector2(0.88, 0.88),
    roughnessMap: kerbMaps.roughnessMap,
    roughness: 0.83,
    metalness: 0.02,
    clearcoat: 0.05,
    clearcoatRoughness: 0.36,
    envMapIntensity: 0.95,
    side: THREE.DoubleSide,
  });
  kerbMat.customProgramCacheKey = () => "ApexKerb2026_v2";
  kerbMat.onBeforeCompile = (shader) => {
    shader.uniforms.uKerbNoise = { value: pbrMaps.puddleMap };
    shader.uniforms.uKerbWetness = asphaltUniforms.uWetness;
    shader.uniforms.uAtmoWetness = WORLD_ATMO.uWetness;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vKerbWorld;\nvarying vec2 vKerbUv;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvKerbWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvKerbUv = uv;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform sampler2D uKerbNoise;\nuniform float uKerbWetness;\nuniform float uAtmoWetness;\nvarying vec3 vKerbWorld;\nvarying vec2 vKerbUv;",
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        vec2 kerbWp = vKerbWorld.xz;
        vec4 kMacro = texture2D(uKerbNoise, kerbWp * 0.048 + vec2(0.19, 0.37));
        vec4 kFine  = texture2D(uKerbNoise, kerbWp * 0.24 - vec2(0.41, 0.13));
        // World-space paint weathering & sun/dust variation so no two kerb blocks look identical
        float kWear = (kMacro.g - 0.5) * 0.24 + (kFine.a - 0.5) * 0.14;
        diffuseColor.rgb *= (1.0 + kWear);
        // Localized heavy rubber scuff patches & diagonal tire-drag streaks along inner painted apex bevel
        float kApexBand = smoothstep(0.03, 0.16, vKerbUv.y) * (1.0 - smoothstep(0.46, 0.68, vKerbUv.y));
        float kDiagStreak = 0.55 + 0.45 * sin(vKerbUv.x * 58.0 + vKerbUv.y * 14.0 + kMacro.b * 4.5);
        float kScuffPatch = smoothstep(0.42, 0.78, kMacro.r * 0.58 + kFine.b * 0.42) * kApexBand * (0.72 + 0.28 * kDiagStreak);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.060, 0.064, 0.072), kScuffPatch * 0.70);
        // Outer concrete backing dirt/turf splash along verge margin
        float kBackDust = smoothstep(0.72, 0.94, vKerbUv.y) * (0.18 + 0.30 * kFine.g);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.22, 0.18), kBackDust);
        // Phase-locked FIA sawtooth flute trough mask (12 teeth per red+white UV repeat) for wet pooling
        float kWet = clamp(max(uKerbWetness, uAtmoWetness), 0.0, 1.0);
        float kSawPhi = vKerbUv.x * 12.0 * 6.2831853;
        float kSawWave = 0.50 + 0.46 * sin(kSawPhi) - 0.10 * sin(2.0 * kSawPhi);
        float kFluteTrough = (1.0 - smoothstep(0.16, 0.56, kSawWave))
          * smoothstep(0.04, 0.14, vKerbUv.y) * (1.0 - smoothstep(0.68, 0.84, vKerbUv.y));
        float kTroughPool = kFluteTrough * kWet * (0.72 + 0.28 * kMacro.r);
        // Wet darkening of porous concrete, painted bevels & standing water pooled inside fluted troughs
        diffuseColor.rgb *= mix(1.0, 0.58 - 0.10 * kMacro.r, kWet) * (1.0 - kTroughPool * 0.22);`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        // Subtle rubber-scuff sheen on dry apexes + mirror-slick pooled water (roughness -> 0.08) in fluted troughs when wet
        roughnessFactor = mix(roughnessFactor, 0.54, kScuffPatch * 0.45 * (1.0 - kWet * 0.65));
        roughnessFactor = mix(roughnessFactor, 0.08, kTroughPool);`,
      )
      .replace(
        "#include <lights_physical_fragment>",
        `#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat = clamp(material.clearcoat + kTroughPool * 0.42, 0.0, 1.0);
          material.clearcoatRoughness = mix(material.clearcoatRoughness, 0.05, kTroughPool);
        #endif`,
      );
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      cloudStrength: 0.62,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
  };
  group.userData.kerbMat = kerbMat;

  let astroMat = null;
  {
    // Extract contiguous kerb runs (handling wrap-around across station 0) so each
    // kerb + Astroturf apron gets smooth tapered entry/exit ramps and sealed end-caps.
    const active = new Uint8Array(n);
    for (let i = 0; i < n; i++) active[i] = Math.abs(kappa[i]) > KERB_KAPPA ? 1 : 0;

    const runs = [];
    let firstGap = 0;
    while (firstGap < n && active[firstGap]) firstGap++;
    if (firstGap === n) {
      runs.push({ start: 0, len: n, closed: true });
    } else {
      let runStart = -1;
      for (let step = 0; step <= n; step++) {
        const idx = (firstGap + step) % n;
        const on = step < n && active[idx] === 1;
        if (on && runStart < 0) runStart = step;
        else if (!on && runStart >= 0) {
          const len = step - runStart;
          if (len >= 2) runs.push({ start: (firstGap + runStart) % n, len, closed: false });
          runStart = -1;
        }
      }
    }

    // 6-point sculpted FIA sawtooth concrete cross-section:
    //   p=0: flush asphalt edge (-0.06m tucked cleanly under curved ribbon margin)
    //   p=1: inner bevel rise
    //   p=2: inner sawtooth tread
    //   p=3: main sawtooth peak
    //   p=4: outer chamfered concrete back-lip (tracks actual shoulder terrain slope!)
    //   p=5: buried concrete foundation skirt (extends >=14 cm BELOW rendered terrain!)
    const PROF_D = [-0.06, 0.02, 0.18, 0.70, 1.04, 1.18];
    const PROF_V = [0.0, 0.04, 0.16, 0.58, 0.84, 1.0];
    const P = PROF_D.length;
    const kerbPos = [];
    const kerbUv = [];
    const kerbIdx = [];

    const astroPos = [];
    const astroUv = [];
    const astroFade = [];
    const astroIdx = [];
    const A = 4; // 4-point terrain-hugging Astroturf cross-section with feathered outer edge

    const sampleKerbRing = (sA, frac, sign, sawAmp, wScale, hScale) => {
      const pts = [];
      for (let p = 0; p < P; p++) {
        const dOut = p === 0 ? PROF_D[0] : PROF_D[p] * wScale;
        // Keep inner flush edge gently aligned with asphalt chord while outer bevel curves smoothly
        const curveBlend = p === 0 ? 0.35 : 0.85;
        const sh = sampleShoulderFrac(sA, frac, sign, dOut, curveBlend);
        let y;
        if (p === 0) {
          // Sealed flush with the asphalt margin (zero step or inner lip)
          y = sh.roadY + 0.002;
        } else if (p === 1) {
          y = Math.max(sh.terrY + 0.016 * hScale, sh.roadY + 0.022 * hScale);
        } else if (p === 2) {
          const base = sh.roadY * 0.80 + sh.terrY * 0.20;
          y = Math.max(sh.terrY + 0.028 * hScale, base + (0.036 + sawAmp * 0.72) * hScale);
        } else if (p === 3) {
          // Tilt smoothly with the actual shoulder slope while staying clear of terrain
          const base = sh.roadY * 0.45 + sh.terrY * 0.55;
          y = Math.max(sh.terrY + 0.044 * hScale, base + (0.064 + sawAmp) * hScale);
        } else if (p === 4) {
          // Outer concrete chamfer sits snugly on the terrain slope (zero floating shelf)
          y = sh.terrY + 0.034 * hScale + 0.004;
        } else {
          // Concrete foundation skirt plunges solidly 16 cm below rendered terrain
          y = Math.min(sh.roadY, sh.terrY) - 0.16;
        }
        pts.push(new THREE.Vector3(sh.x, y, sh.z));
      }
      return pts;
    };

    const pushKerbCap = (ring, uVal, sign, isEnd) => {
      const base = kerbPos.length / 3;
      const anchor = ring[0].clone();
      anchor.y = Math.min(ring[0].y, ring[P - 1].y) - 0.08;
      kerbPos.push(anchor.x, anchor.y, anchor.z);
      kerbUv.push(uVal, 0.5);
      for (let p = 0; p < P; p++) {
        kerbPos.push(ring[p].x, ring[p].y, ring[p].z);
        kerbUv.push(uVal, PROF_V[p]);
      }
      const flip = (sign > 0) !== isEnd;
      for (let p = 0; p < P - 1; p++) {
        const v1 = base + 1 + p;
        const v2 = base + 1 + p + 1;
        if (flip) kerbIdx.push(base, v1, v2);
        else kerbIdx.push(base, v2, v1);
      }
    };

    const smooth01 = (t) => {
      const c = Math.max(0, Math.min(1, t));
      return c * c * (3 - 2 * c);
    };

    // 18 sub-steps per 2.5 m station (~0.139 m) resolves 3 samples per 0.42 m FIA sawtooth
    // tooth (6 teeth per 2.5 m sample), phase-locked 1:1 to physics/src/road.c:764-774.
    const KERB_SUBDIV = 18;
    const ASTRO_SUBDIV = 2;
    const kerbTotalLen = Math.max(1, microSync.totalLen);
    const kerbCyclesLoop = Math.max(1, Math.floor(kerbTotalLen / 0.42 + 0.5));

    for (const sign of [-1, 1]) {
      for (const run of runs) {
        // Add 2 lead-in and 2 lead-out stations (~5 m) on open runs.
        const pad = run.closed ? 0 : 2;
        const totalStations = run.len + pad * 2;
        const rampSpan = Math.min(2.8, (totalStations - 1) * 0.45);

        // 1. Sculpted 0.42 m FIA sawtooth kerb mesh
        const kerbSegs = run.closed ? totalStations * KERB_SUBDIV : (totalStations - 1) * KERB_SUBDIV;
        const kerbPts = kerbSegs + 1;
        const rings = [];
        const uVals = [];
        let sUnwrapped = 0;
        let prevSPos = 0;

        for (let kh = 0; kh < kerbPts; kh++) {
          const kFloat = kh / KERB_SUBDIV;
          const kInt = Math.floor(kFloat);
          const frac = kFloat - kInt;
          const sA = ((run.start - pad + kInt) % n + n) % n;
          const s0 = microSync.sCum[sA];
          const segLen = microSync.sCum[sA + 1] - s0;
          const sPos = s0 + frac * segLen;
          if (kh === 0) {
            sUnwrapped = sPos;
          } else {
            let ds = sPos - prevSPos;
            if (ds < -kerbTotalLen * 0.5) ds += kerbTotalLen;
            sUnwrapped += ds;
          }
          prevSPos = sPos;

          let ramp = 1.0;
          if (!run.closed) {
            const dEnd = Math.min(kFloat, totalStations - 1 - kFloat);
            ramp = smooth01(dEnd / Math.max(1, rampSpan));
          }
          // Taper both width (0.04 -> 1.0) and height (0.0 -> 1.0) cleanly at entry & exit
          const wScale = 0.04 + 0.96 * Math.pow(ramp, 0.78);
          const hScale = ramp;

          // Phase-locked 1:1 to road.c:764-774 & kerbPBRMaps() (12 teeth per red+white UV repeat)
          const toothCycles = kerbCyclesLoop * (sUnwrapped / kerbTotalLen);
          const sawPhi = (toothCycles % 1) * Math.PI * 2;
          const sawNorm = 0.50 + 0.46 * Math.sin(sawPhi) - 0.10 * Math.sin(2 * sawPhi);
          const saw = 0.020 * sawNorm;
          const uCoord = toothCycles / 12;

          rings.push(sampleKerbRing(sA, frac, sign, saw, wScale, hScale));
          uVals.push(uCoord);
        }

        // Emit kerb strip with continuous shared rings along each run
        const kBase = kerbPos.length / 3;
        for (let k = 0; k < kerbPts; k++) {
          const ring = rings[k];
          const u = uVals[k];
          for (let p = 0; p < P; p++) {
            kerbPos.push(ring[p].x, ring[p].y, ring[p].z);
            kerbUv.push(u, PROF_V[p]);
          }
        }
        for (let k = 0; k < kerbSegs; k++) {
          const rA = kBase + k * P;
          const rB = kBase + (k + 1) * P;
          for (let p = 0; p < P - 1; p++) {
            const a0 = rA + p, a1 = rA + p + 1, b0 = rB + p, b1 = rB + p + 1;
            if (sign > 0) kerbIdx.push(a0, b0, a1, b0, b1, a1);
            else kerbIdx.push(a0, a1, b0, b0, a1, b1);
          }
        }
        if (!run.closed) {
          pushKerbCap(rings[0], uVals[0], sign, false);
          pushKerbCap(rings[kerbPts - 1], uVals[kerbPts - 1], sign, true);
        }

        // 2. Rounded, smoothly tapered FIA Astroturf pad tucked under outer kerb lip (2x smooth curve)
        const astroPts = run.closed ? totalStations * ASTRO_SUBDIV : totalStations * ASTRO_SUBDIV - 1;
        const astroSegs = run.closed ? astroPts : astroPts - 1;
        const astroRings = [];
        const astroUVs = [];
        const astroEndFades = [];

        for (let ah = 0; ah < astroPts; ah++) {
          const kFloat = ah / ASTRO_SUBDIV;
          const kInt = Math.floor(kFloat);
          const frac = kFloat - kInt;
          const sA = ((run.start - pad + kInt) % n + n) % n;
          let ramp = 1.0;
          if (!run.closed) {
            const dEnd = Math.min(kFloat, totalStations - 1 - kFloat);
            ramp = smooth01(dEnd / Math.max(1, rampSpan));
          }
          const wScale = 0.04 + 0.96 * Math.pow(ramp, 0.78);
          const astroRaw = run.closed
            ? 1.0
            : Math.min(1, Math.max(0, (Math.min(kFloat, totalStations - 1 - kFloat) - 0.5) / Math.max(1, rampSpan)));
          const astroRamp = Math.sin(astroRaw * Math.PI * 0.5);
          const outerLipD = PROF_D[4] * wScale;
          const astroW = 0.66 * astroRamp;
          const d0 = Math.max(0.03, outerLipD - 0.10);
          const d1 = outerLipD + Math.min(0.06, astroW * 0.25);
          const d2 = outerLipD + astroW * 0.72;
          const d3 = outerLipD + astroW + 0.18 * (0.2 + 0.8 * astroRamp);
          const s0 = sampleShoulderFrac(sA, frac, sign, d0, 0.85);
          const s1 = sampleShoulderFrac(sA, frac, sign, d1, 0.85);
          const s2 = sampleShoulderFrac(sA, frac, sign, d2, 0.85);
          const s3 = sampleShoulderFrac(sA, frac, sign, d3, 0.85);
          const lift = 0.014 * astroRamp - 0.025 * (1 - astroRamp);
          astroRings.push([
            new THREE.Vector3(s0.x, s0.terrY + lift, s0.z),
            new THREE.Vector3(s1.x, s1.terrY + lift + 0.002 * astroRamp, s1.z),
            new THREE.Vector3(s2.x, s2.terrY + lift, s2.z),
            new THREE.Vector3(s3.x, s3.terrY - 0.055, s3.z),
          ]);
          astroUVs.push((run.start - pad + kFloat) * 0.45);
          astroEndFades.push(smooth01(astroRaw * 1.35));
        }

        // Emit continuous terrain-hugging Astroturf apron strip with feathered alpha fade
        const aBase = astroPos.length / 3;
        const ASTRO_V = [0.0, 0.06, 0.28, 0.42];
        const ASTRO_EDGE_ALPHA = [1.0, 1.0, 0.72, 0.0];
        for (let k = 0; k < astroPts; k++) {
          const ring = astroRings[k];
          const u = astroUVs[k];
          const ef = astroEndFades[k];
          for (let q = 0; q < A; q++) {
            astroPos.push(ring[q].x, ring[q].y, ring[q].z);
            astroUv.push(u, ASTRO_V[q]);
            astroFade.push(ASTRO_EDGE_ALPHA[q] * ef);
          }
        }
        for (let k = 0; k < astroSegs; k++) {
          const rA = aBase + k * A;
          const rB = aBase + ((k + 1) % astroPts) * A;
          for (let q = 0; q < A - 1; q++) {
            const a0 = rA + q, a1 = rA + q + 1, b0 = rB + q, b1 = rB + q + 1;
            if (sign > 0) astroIdx.push(a0, b0, a1, b0, b1, a1);
            else astroIdx.push(a0, a1, b0, b0, a1, b1);
          }
        }
      }
    }

    if (kerbPos.length) {
      const kg = new THREE.BufferGeometry();
      kg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(kerbPos), 3));
      kg.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(kerbUv), 2));
      kg.setIndex(kerbIdx);
      kg.computeVertexNormals();
      const km = new THREE.Mesh(kg, kerbMat);
      km.name = "FIA kerbs";
      km.receiveShadow = true;
      group.add(km);
    }

    if (astroPos.length) {
      const ag = new THREE.BufferGeometry();
      ag.setAttribute("position", new THREE.BufferAttribute(new Float32Array(astroPos), 3));
      ag.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(astroUv), 2));
      ag.setAttribute("aFade", new THREE.BufferAttribute(new Float32Array(astroFade), 1));
      ag.setIndex(astroIdx);
      ag.computeVertexNormals();
      const astroTex = astroTurfTexture();
      astroMat = new THREE.MeshStandardMaterial({
        color: 0xd0dec8,
        map: astroTex,
        normalMap: turfNorm,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughness: 0.92,
        metalness: 0.0,
        envMapIntensity: 0.36,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
        side: THREE.DoubleSide,
      });
      // Feather outer & tapered Astroturf margins organically into surrounding mowed turf
      astroMat.customProgramCacheKey = () => "apex_astroturf_feather_2026_v2";
      astroMat.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nattribute float aFade;\nvarying float vAstroFade;")
          .replace("#include <begin_vertex>", "#include <begin_vertex>\nvAstroFade = aFade;");
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nvarying float vAstroFade;")
          .replace(
            "#include <map_fragment>",
            `#include <map_fragment>
            float edgeNoise = (diffuseColor.g - 0.28) * 0.45;
            diffuseColor.a *= smoothstep(0.05, 0.72, vAstroFade + edgeNoise * (1.0 - vAstroFade));`,
          );
        applyWorldAtmosphere?.(shader, {
          cloudShadows: true,
          dualCascade: true,
          aerialPerspective: true,
          cloudStrength: 0.62,
          farFadeStart: 145.0,
          farFadeEnd: 215.0,
        });
      };
      const am = new THREE.Mesh(ag, astroMat);
      am.name = "FIA Astroturf";
      am.renderOrder = 3;
      am.receiveShadow = true;
      group.add(am);
    }
  }

  // Helper: build a width-subdivided strip that hugs the exact parabolic road crown roadH(f)
  const buildCrownedStripGeo = (stripW, stripLen, halfRoadW, lift = 0.008) => {
    const segs = 10;
    const g = new THREE.PlaneGeometry(stripW, stripLen, segs, 1);
    g.rotateX(-Math.PI / 2);
    const pAttr = g.attributes.position;
    for (let k = 0; k < pAttr.count; k++) {
      const x = pAttr.getX(k);
      const f = Math.max(-1, Math.min(1, x / Math.max(0.5, halfRoadW)));
      pAttr.setY(k, roadH(f) + lift);
    }
    g.computeVertexNormals();
    return g;
  };

  // ---- Checkered FIA Start/Finish Line + Staggered F1 Grid Boxes + Sector Strips
  let startMat = null;
  let gridMat = null;
  {
    const c0 = v3(track.center[0]), u0 = v3(track.up[0]).normalize(), t0 = v3(track.tangent[0]).normalize();
    const s0 = new THREE.Vector3().crossVectors(u0, t0).normalize();
    const basis0 = new THREE.Matrix4().makeBasis(s0, u0, t0);
    const q0 = new THREE.Quaternion().setFromRotationMatrix(basis0);

    const startGeo = buildCrownedStripGeo(track.width[0] - 0.44, 2.05, track.width[0] * 0.5, 0.008);
    startMat = new THREE.MeshStandardMaterial({
      map: checkerTexture(),
      roughness: 0.62,
      metalness: 0.0,
      envMapIntensity: 0.45,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    startMat.customProgramCacheKey = () => "ApexWetRoadMarking2026_v1";
    startMat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere?.(shader, {
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        cloudStrength: 0.58,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      });
      applyWetRoadMarkingShader(shader, 0.02);
    };
    const startMesh = new THREE.Mesh(startGeo, startMat);
    startMesh.position.copy(c0);
    startMesh.quaternion.copy(q0);
    startMesh.renderOrder = 4;
    startMesh.receiveShadow = true;
    group.add(startMesh);

    // 8 Staggered F1 Starting Grid Boxes (weathered paint + twin launch burn marks)
    const gridTex = gridBoxTexture();
    gridMat = new THREE.MeshStandardMaterial({
      map: gridTex,
      transparent: true,
      roughness: 0.62,
      metalness: 0.0,
      envMapIntensity: 0.45,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    });
    gridMat.customProgramCacheKey = () => "ApexWetRoadMarking2026_v1";
    gridMat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere?.(shader, {
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        cloudStrength: 0.58,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      });
      applyWetRoadMarkingShader(shader, 0.02);
    };
    const gridGeo = new THREE.PlaneGeometry(2.55, 3.1);
    gridGeo.rotateX(-Math.PI / 2);
    gridGeo.rotateY(Math.PI); // aligns front stop bar (+top of canvas) to +Z travel direction
    const gridBatch = new THREE.InstancedMesh(gridGeo, gridMat, 8);
    const gridPos = new THREE.Vector3();
    const gridScale = new THREE.Vector3(1, 1, 1);
    const gridM4 = new THREE.Matrix4();
    for (let slot = 0; slot < 8; slot++) {
      const idxBack = (n - 3 - slot * 3 + n * 4) % n;
      const cs = v3(track.center[idxBack]), us = v3(track.up[idxBack]).normalize(), ts = v3(track.tangent[idxBack]).normalize();
      const ss = new THREE.Vector3().crossVectors(us, ts).normalize();
      const qs = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(ss, us, ts));
      const lat = (slot % 2 === 0 ? -1 : 1) * Math.min(2.35, track.width[idxBack] * 0.23);
      gridPos.copy(cs)
        .addScaledVector(ss, lat)
        .addScaledVector(us, roadH(lat / (track.width[idxBack] * 0.5)) + 0.011);
      gridM4.compose(gridPos, qs, gridScale);
      gridBatch.setMatrixAt(slot, gridM4);
    }
    gridBatch.instanceMatrix.needsUpdate = true;
    gridBatch.computeBoundingSphere();
    gridBatch.renderOrder = 4;
    gridBatch.receiveShadow = true;
    gridBatch.castShadow = false;
    gridBatch.userData.skipShadowCast = true;
    group.add(gridBatch);
  }

  // ---- Realistic Dark Inlaid FIA Timing-Loop Tarmac Strips at Checkpoints (zero neon cyan glow)
  let secMat = null;
  {
    secMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: timingLoopTexture(),
      transparent: true,
      opacity: 0.94,
      roughness: 0.68,
      metalness: 0.08,
      envMapIntensity: 0.60,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    });
    secMat.customProgramCacheKey = () => "ApexWetRoadMarking2026_v1";
    secMat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere?.(shader, {
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        cloudStrength: 0.58,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      });
      applyWetRoadMarkingShader(shader, 0.02);
    };
    for (const cp of track.checkpoints) {
      const c = v3(track.center[cp]), u = v3(track.up[cp]).normalize(), t = v3(track.tangent[cp]).normalize();
      const side = new THREE.Vector3().crossVectors(u, t).normalize();
      const g = buildCrownedStripGeo(track.width[cp] - 0.5, 0.36, track.width[cp] * 0.5, 0.008);
      const m = new THREE.Mesh(g, secMat);
      m.position.copy(c);
      m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, u, t));
      m.renderOrder = 4;
      m.receiveShadow = true;
      group.add(m);
    }
  }

  // ---- Dynamic Surface Wetness & Ripple Hook (zero per-frame allocations)
  group.userData.updateSurface = (wetness, timeSec = 0) => {
    const w = wetness > 1 ? 1 : wetness < 0 ? 0 : (wetness || 0);
    asphaltUniforms.uWetness.value = w;
    asphaltUniforms.uTime.value = timeSec || 0;
    turfWetUniform.value = w;

    asphaltMat.clearcoat = 0.02 + 0.98 * w;
    asphaltMat.clearcoatRoughness = 0.32 - 0.29 * w;
    asphaltMat.envMapIntensity = 0.52 + 0.36 * w;

    kerbMat.roughness = 0.83 - 0.53 * w;
    kerbMat.clearcoat = 0.05 + 0.58 * w;
    kerbMat.clearcoatRoughness = 0.36 - 0.22 * w;
    kerbMat.envMapIntensity = 0.82 + 0.38 * w;

    grassMat.roughness = 0.94 - 0.42 * w;
    grassMat.envMapIntensity = 0.42 + 0.65 * w;

    // Unified physical wetness across all track markings, verges, timing loops & Astroturf
    edgeMat.roughness = 0.62 - 0.48 * w;
    edgeMat.envMapIntensity = 0.45 + 1.15 * w;
    edgeMat.color.setRGB(0.91 * (1 - 0.52 * w), 0.93 * (1 - 0.52 * w), 0.95 * (1 - 0.50 * w));

    if (startMat) {
      startMat.roughness = 0.62 - 0.48 * w;
      startMat.envMapIntensity = 0.45 + 1.15 * w;
      startMat.color.setRGB(1 - 0.52 * w, 1 - 0.52 * w, 1 - 0.50 * w);
    }
    if (gridMat) {
      gridMat.roughness = 0.62 - 0.48 * w;
      gridMat.envMapIntensity = 0.45 + 1.15 * w;
      gridMat.color.setRGB(1 - 0.52 * w, 1 - 0.52 * w, 1 - 0.50 * w);
    }
    if (vergeMat) {
      vergeMat.roughness = 0.88 - 0.66 * w;
      vergeMat.envMapIntensity = 0.55 + 1.05 * w;
      vergeMat.color.setRGB(0.74 * (1 - 0.36 * w), 0.71 * (1 - 0.35 * w), 0.67 * (1 - 0.32 * w));
    }
    if (astroMat) {
      astroMat.roughness = 0.92 - 0.56 * w;
      astroMat.envMapIntensity = 0.36 + 0.72 * w;
      astroMat.color.setRGB(0.82 * (1 - 0.28 * w), 0.87 * (1 - 0.26 * w), 0.78 * (1 - 0.24 * w));
    }
    if (secMat) {
      secMat.roughness = 0.68 - 0.52 * w;
      secMat.envMapIntensity = 0.60 + 1.05 * w;
      secMat.color.setRGB(1 - 0.32 * w, 1 - 0.31 * w, 1 - 0.28 * w);
    }
  };

  return group;
}

// ---------------------------------------------------------------------------
// 2026 F1 Broadcast-Style Minimap
// ---------------------------------------------------------------------------

const MINIMAP_TRAIL_PALETTE = Array.from({ length: 64 }, (_, i) => {
  const age = i / 63;
  return `rgba(38, 232, 214, ${(0.62 * age * age).toFixed(3)})`;
});

export class Minimap {
  constructor(canvas, track, opts = null) {
    // Keep the small 220x220 HUD minimap on CPU Skia rasterization so Chromium
    // Skia Graphite/Dawn never triggers a ~140 ms mid-lap GPU pipeline stall on
    // CrGpuMain while the WebGL2 3D renderer is accelerating toward Turn 1.
    this.ctx = canvas.getContext("2d", { willReadFrequently: true });
    this.w = this.h = 220;
    this.ctx.setTransform(canvas.width / this.w, 0, 0, canvas.height / this.h, 0, 0);
    this.track = track;
    this._trailCap = 64;
    this._trailX = new Float32Array(64);
    this._trailY = new Float32Array(64);
    this._trailT = new Float64Array(64);
    this._trailHead = 0;
    this._trailLen = 0;
    this._tmpPt = [0, 0];

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const c of track.center) {
      if (c[0] < minX) minX = c[0];
      if (c[0] > maxX) maxX = c[0];
      if (c[2] < minZ) minZ = c[2];
      if (c[2] > maxZ) maxZ = c[2];
    }
    const pitInit = opts?.pitLane || track.pitLane || null;
    if (pitInit?.waypoints?.length) {
      for (const wp of pitInit.waypoints) {
        if (wp[0] < minX) minX = wp[0];
        if (wp[0] > maxX) maxX = wp[0];
        if (wp[2] < minZ) minZ = wp[2];
        if (wp[2] > maxZ) maxZ = wp[2];
      }
    }
    const pad = 20;
    const spanX = Math.max(1, maxX - minX);
    const spanZ = Math.max(1, maxZ - minZ);
    const scale = Math.min((this.w - 2 * pad) / spanX, (this.h - 2 * pad) / spanZ);
    const offX = (this.w - spanX * scale) * 0.5;
    const offY = (this.h - spanZ * scale) * 0.5;
    this._minX = minX;
    this._minZ = minZ;
    this._scale = scale;
    this._offX = offX;
    this._offY = offY;
    this.map = (p) => [offX + (p[0] - minX) * scale, offY + (p[2] - minZ) * scale];

    // Precompute cumulative arc-length LUT (exact mapping from s meters -> minimap XY)
    const n = track.center.length;
    const cumS = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const a = track.center[i], b = track.center[(i + 1) % n];
      cumS[i + 1] = cumS[i] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
    this._cumS = cumS;
    this._totalLen = Math.max(1, cumS[n]);

    // Precompute projected circuit points + start/finish perpendicular tick
    const pts = track.center.map((c) => this.map(c));
    this._pts = pts;
    this._cpPts = track.checkpoints.map((cp) => pts[cp]);
    const p0 = pts[0];
    const p1 = pts[1 % pts.length];
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
    const len = Math.hypot(dx, dy) || 1;
    this._sfNx = -dy / len;
    this._sfNy = dx / len;

    // Resolve major corner apexes once from track.corners (falling back to circuitGuide)
    const rawCorners = Array.isArray(track.corners) && track.corners.length
      ? track.corners
      : (circuitGuide(track)?.turns || []);
    this._corners = rawCorners;
    this._pitLane = pitInit;
    this._drsZones = Array.isArray(opts?.drsZones) ? opts.drsZones : [];
    this._drsPaths = [];

    // Rasterize the immutable road once. A weekly circuit has over a thousand
    // samples and only checkpoint states, vehicles, flags and the tail change per frame.
    this.base = document.createElement("canvas");
    this.base.width = canvas.width;
    this.base.height = canvas.height;
    this._baseCtx = this.base.getContext("2d", { willReadFrequently: true });
    this._baseCtx.setTransform(canvas.width / this.w, 0, 0, canvas.height / this.h, 0, 0);

    const bounds = [0, ...track.checkpoints, pts.length];
    this.sectors = bounds.slice(1).map((end, i) => {
      const path = new Path2D();
      path.moveTo(...pts[bounds[i]]);
      for (let j = bounds[i] + 1; j <= end; ++j) path.lineTo(...pts[j % pts.length]);
      return path;
    });

    this._bakeBase();
  }

  /** Re-bake emerald #10e888 outer DRS activation strips onto this.base ONCE when called. */
  setDrsZones(zones) {
    this._drsZones = Array.isArray(zones) ? zones : [];
    this._bakeBase();
  }

  /** Attach or update pit-lane geometry/metadata and re-bake pit spur & Box #27 indicator ONCE. */
  setPitLane(pitLane) {
    this._pitLane = pitLane || null;
    this._bakeBase();
  }

  /** Normalize a zone descriptor ({ startS, endS } | { startIdx, endIdx } | { startFrac, endFrac } | [s0, s1]) -> [idx0, idx1]. */
  _resolveZoneIndices(zone, outPair) {
    const n = this._pts.length;
    const total = this._totalLen;
    if (!zone || n < 2) return false;
    let s0 = NaN, s1 = NaN;
    if (Array.isArray(zone) && zone.length >= 2) {
      s0 = Number(zone[0]); s1 = Number(zone[1]);
    } else if (Number.isFinite(zone.startIdx) && Number.isFinite(zone.endIdx)) {
      outPair[0] = ((Math.round(zone.startIdx) % n) + n) % n;
      outPair[1] = ((Math.round(zone.endIdx) % n) + n) % n;
      return true;
    } else if (Number.isFinite(zone.startFrac) && Number.isFinite(zone.endFrac)) {
      s0 = zone.startFrac * total; s1 = zone.endFrac * total;
    } else if (Number.isFinite(zone.startS) && Number.isFinite(zone.endS)) {
      s0 = zone.startS; s1 = zone.endS;
    } else if (Number.isFinite(zone.s0) && Number.isFinite(zone.s1)) {
      s0 = zone.s0; s1 = zone.s1;
    } else if (Number.isFinite(zone.start) && Number.isFinite(zone.end)) {
      const a = zone.start, b = zone.end;
      if (a <= 1.0 && b <= 1.0 && a >= 0 && b >= 0) {
        s0 = a * total; s1 = b * total;
      } else {
        s0 = a; s1 = b;
      }
    } else if (Number.isFinite(zone.s)) {
      const half = Number.isFinite(zone.halfLen) ? zone.halfLen : 55;
      s0 = zone.s - half; s1 = zone.s + half;
    } else if (typeof zone === "number" && Number.isFinite(zone)) {
      s0 = zone - 50; s1 = zone + 50;
    }
    if (!Number.isFinite(s0) || !Number.isFinite(s1)) return false;
    outPair[0] = this._sToIndex(s0);
    outPair[1] = this._sToIndex(s1);
    return true;
  }

  _sToIndex(s) {
    const cumS = this._cumS;
    const total = this._totalLen;
    const n = this._pts.length;
    let wrapped = s % total;
    if (wrapped < 0) wrapped += total;
    let lo = 0, hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumS[mid + 1] < wrapped) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Zero-allocation arc-length s (meters) -> minimap [x, y] lookup. */
  _samplePointAtS(s, outXY) {
    const cumS = this._cumS;
    const total = this._totalLen;
    const pts = this._pts;
    const n = pts.length;
    let wrapped = s % total;
    if (wrapped < 0) wrapped += total;
    let lo = 0, hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumS[mid + 1] < wrapped) lo = mid + 1;
      else hi = mid;
    }
    const segLen = Math.max(1e-5, cumS[lo + 1] - cumS[lo]);
    const t = Math.max(0, Math.min(1, (wrapped - cumS[lo]) / segLen));
    const a = pts[lo];
    const b = pts[(lo + 1) % n];
    outXY[0] = a[0] + (b[0] - a[0]) * t;
    outXY[1] = a[1] + (b[1] - a[1]) * t;
    return outXY;
  }

  /** Trace a sub-arc from station idx0 to idx1 (wrapping across start/finish cleanly) with optional outward offset. */
  _traceArc(target, idx0, idx1, offsetPx = 0) {
    const pts = this._pts;
    const n = pts.length;
    let steps = (idx1 - idx0 + n) % n;
    if (steps === 0) steps = Math.min(n, 8);
    // Compute circuit centroid once if outward offset requested
    let cx = 110, cy = 110;
    if (offsetPx !== 0) {
      let sx = 0, sy = 0;
      const stride = Math.max(1, n >> 6);
      let cnt = 0;
      for (let i = 0; i < n; i += stride) { sx += pts[i][0]; sy += pts[i][1]; cnt++; }
      cx = sx / Math.max(1, cnt);
      cy = sy / Math.max(1, cnt);
    }
    for (let k = 0; k <= steps; k++) {
      const i = (idx0 + k) % n;
      const p = pts[i];
      let px = p[0], py = p[1];
      if (offsetPx !== 0) {
        const prev = pts[(i - 1 + n) % n];
        const next = pts[(i + 1) % n];
        const tx = next[0] - prev[0];
        const ty = next[1] - prev[1];
        const tLen = Math.hypot(tx, ty) || 1;
        let nx = -ty / tLen;
        let ny = tx / tLen;
        if (nx * (px - cx) + ny * (py - cy) < 0) { nx = -nx; ny = -ny; }
        px += nx * offsetPx;
        py += ny * offsetPx;
      }
      if (k === 0) target.moveTo(px, py);
      else target.lineTo(px, py);
    }
  }

  /** Bake static tactical circuit layer ONCE (zero per-frame CPU cost). */
  _bakeBase() {
    const ctx = this._baseCtx;
    const pts = this._pts;
    const n = pts.length;
    const nx = this._sfNx, ny = this._sfNy;
    ctx.clearRect(0, 0, this.w, this.h);
    ctx.lineCap = ctx.lineJoin = "round";

    // 1. Pit-lane spur & Box #27 tactical marker (if pit metadata is available)
    const pit = this._pitLane || this.track?.pitLane || null;
    const placedLabels = [];
    // Reserve Start/Finish area so turn labels never collide with the checkered start bar
    placedLabels.push([pts[0][0], pts[0][1], 14]);
    if (pit && Array.isArray(pit.waypoints) && pit.waypoints.length >= 2) {
      ctx.beginPath();
      for (let i = 0; i < pit.waypoints.length; i++) {
        const wp = pit.waypoints[i];
        const px = this._offX + (wp[0] - this._minX) * this._scale;
        const py = this._offY + (wp[2] - this._minZ) * this._scale;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = "rgba(4, 8, 15, 0.78)";
      ctx.lineWidth = 4.2;
      ctx.stroke();
      ctx.strokeStyle = "rgba(136, 176, 218, 0.82)";
      ctx.lineWidth = 1.65;
      ctx.stroke();

      if (pit.playerBox?.pos) {
        const bx = this._offX + (pit.playerBox.pos[0] - this._minX) * this._scale;
        const by = this._offY + (pit.playerBox.pos[2] - this._minZ) * this._scale;
        ctx.fillStyle = "#e83428";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.1;
        ctx.fillRect(bx - 2.6, by - 2.6, 5.2, 5.2);
        ctx.strokeRect(bx - 2.6, by - 2.6, 5.2, 5.2);
        placedLabels.push([bx, by, 13]);
      }
    }

    // 2. Emerald #10e888 outer DRS activation strips (baked once via setDrsZones)
    this._drsPaths = [];
    if (this._drsZones && this._drsZones.length) {
      const pair = [0, 0];
      for (let z = 0; z < this._drsZones.length; z++) {
        if (!this._resolveZoneIndices(this._drsZones[z], pair)) continue;
        const hasPath2D = typeof Path2D !== "undefined";
        const path = hasPath2D ? new Path2D() : null;
        if (path) {
          this._traceArc(path, pair[0], pair[1], 4.5);
          this._drsPaths.push(path);
          ctx.strokeStyle = "rgba(16, 232, 136, 0.28)";
          ctx.lineWidth = 5.2;
          ctx.stroke(path);
          ctx.strokeStyle = "#10e888";
          ctx.lineWidth = 2.0;
          ctx.stroke(path);
        } else {
          ctx.beginPath();
          this._traceArc(ctx, pair[0], pair[1], 4.5);
          ctx.strokeStyle = "#10e888";
          ctx.lineWidth = 2.0;
          ctx.stroke();
        }
      }
    }

    // 3. Main 3-layer crisp F1 broadcast track stroke: outer halo -> dark tarmac body -> clean racing line
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const pt = pts[i];
      if (i === 0) ctx.moveTo(pt[0], pt[1]);
      else ctx.lineTo(pt[0], pt[1]);
    }
    ctx.closePath();
    ctx.strokeStyle = "rgba(4, 8, 15, 0.78)";
    ctx.lineWidth = 7.6;
    ctx.stroke();
    ctx.strokeStyle = "rgba(24, 33, 46, 0.94)";
    ctx.lineWidth = 4.6;
    ctx.stroke();
    ctx.strokeStyle = "#d5e0ee";
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // 4. Checkered FIA Start/Finish tick perpendicular to circuit
    const s0 = pts[0];
    ctx.lineCap = "butt";
    ctx.strokeStyle = "#0b1018";
    ctx.lineWidth = 4.2;
    ctx.beginPath();
    ctx.moveTo(s0[0] - nx * 5.8, s0[1] - ny * 5.8);
    ctx.lineTo(s0[0] + nx * 5.8, s0[1] + ny * 5.8);
    ctx.stroke();
    for (let k = -2; k <= 1; k++) {
      const a = k * 2.4;
      const b = a + 2.4;
      ctx.strokeStyle = (k & 1) === 0 ? "#ffffff" : "#151c27";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(s0[0] + nx * a, s0[1] + ny * a);
      ctx.lineTo(s0[0] + nx * b, s0[1] + ny * b);
      ctx.stroke();
    }

    // 5. Crisp non-overlapping Turn numbers (T1, T2, ...) offset cleanly outside major corners
    const corners = Array.isArray(this.track?.corners) && this.track.corners.length
      ? this.track.corners
      : this._corners;
    if (corners && corners.length && n >= 4) {
      ctx.font = "600 8.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";

      const stride = Math.max(1, Math.floor(n / 180));
      const minTrackClearSq = 7.5 * 7.5;
      const isClear = (lx, ly) => {
        if (lx < 11 || lx > this.w - 11 || ly < 9 || ly > this.h - 9) return false;
        for (let p = 0; p < placedLabels.length; p++) {
          const pl = placedLabels[p];
          const d = Math.hypot(lx - pl[0], ly - pl[1]);
          if (d < pl[2]) return false;
        }
        for (let i = 0; i < n; i += stride) {
          const ddx = lx - pts[i][0];
          const ddy = ly - pts[i][1];
          if (ddx * ddx + ddy * ddy < minTrackClearSq) return false;
        }
        return true;
      };

      const angleCandidates = [0, 0.45, -0.45, 0.92, -0.92, Math.PI];
      const radCandidates = [13.5, 16.5, 11.5];
      for (let ci = 0; ci < corners.length; ci++) {
        const c = corners[ci];
        let idx = 0;
        if (Number.isFinite(c.peakIdx)) idx = ((Math.round(c.peakIdx) % n) + n) % n;
        else if (Number.isFinite(c.idx)) idx = ((Math.round(c.idx) % n) + n) % n;
        else if (Number.isFinite(c.index)) idx = ((Math.round(c.index) % n) + n) % n;
        else if (Number.isFinite(c.s)) idx = this._sToIndex(c.s);
        else continue;

        const pApex = pts[idx];
        const span = Math.max(3, Math.min(14, Number.isFinite(c.end) && Number.isFinite(c.start)
          ? Math.round(Math.abs(c.end - c.start) * 0.45)
          : 7));
        const pPrev = pts[(idx - span + n) % n];
        const pNext = pts[(idx + span) % n];
        // Vector from chord midpoint -> apex points geometrically to the OUTSIDE of the bend!
        let ox = pApex[0] - 0.5 * (pPrev[0] + pNext[0]);
        let oy = pApex[1] - 0.5 * (pPrev[1] + pNext[1]);
        const oLen = Math.hypot(ox, oy);
        if (oLen > 1e-3) {
          ox /= oLen; oy /= oLen;
        } else {
          const tx = pNext[0] - pPrev[0], ty = pNext[1] - pPrev[1];
          const tl = Math.hypot(tx, ty) || 1;
          ox = -ty / tl; oy = tx / tl;
        }

        let bestX = NaN, bestY = NaN;
        for (let r = 0; r < radCandidates.length && !Number.isFinite(bestX); r++) {
          const rad = radCandidates[r];
          for (let a = 0; a < angleCandidates.length; a++) {
            const ang = angleCandidates[a];
            const cs = Math.cos(ang), sn = Math.sin(ang);
            const lx = pApex[0] + (ox * cs - oy * sn) * rad;
            const ly = pApex[1] + (ox * sn + oy * cs) * rad;
            if (isClear(lx, ly)) {
              bestX = lx; bestY = ly;
              break;
            }
          }
        }
        if (!Number.isFinite(bestX)) continue;
        placedLabels.push([bestX, bestY, 15.5]);
        const label = c.label || `T${ci + 1}`;
        ctx.strokeStyle = "rgba(4, 8, 15, 0.90)";
        ctx.lineWidth = 2.6;
        ctx.strokeText(label, bestX, bestY);
        ctx.fillStyle = "rgba(214, 228, 245, 0.86)";
        ctx.fillText(label, bestX, bestY);
      }
    }
  }

  draw(carPos, checkpointMask, ghostPos = null, heading = 0, rivals = null, extras = null) {
    const { ctx, _cpPts } = this;
    ctx.clearRect(0, 0, this.w, this.h);
    ctx.drawImage(this.base, 0, 0, this.w, this.h);
    ctx.lineCap = ctx.lineJoin = "round";
    let sector = 0;
    while (sector < _cpPts.length && (checkpointMask & (1 << sector))) sector++;
    ctx.strokeStyle = "#ff5147";
    ctx.lineWidth = 3;
    ctx.stroke(this.sectors[sector]);

    const now = typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();

    // Active DRS emerald pulse highlight (zero per-frame allocations)
    if (extras?.drsActive && this._drsPaths.length) {
      const drsPulse = 0.65 + 0.35 * Math.sin(now * 0.014);
      ctx.save();
      ctx.globalAlpha = drsPulse;
      ctx.strokeStyle = "#36ffaa";
      ctx.lineWidth = 3.2;
      for (let z = 0; z < this._drsPaths.length; z++) {
        ctx.stroke(this._drsPaths[z]);
      }
      ctx.restore();
    }

    // Active flashing amber FIA yellow-flag sector/arc overlay (zero per-frame allocations)
    const yZones = extras?.yellowZones;
    if (yZones && yZones.length) {
      const yPulse = 0.50 + 0.50 * Math.sin(now * 0.012);
      const pair = this._tmpPt;
      ctx.save();
      for (let i = 0; i < yZones.length; i++) {
        const yz = yZones[i];
        if (yz && Number.isInteger(yz.sector) && yz.sector >= 0 && yz.sector < this.sectors.length) {
          ctx.globalAlpha = 0.38 * yPulse;
          ctx.strokeStyle = "#ffae00";
          ctx.lineWidth = 7.4;
          ctx.stroke(this.sectors[yz.sector]);
          ctx.globalAlpha = 0.70 + 0.30 * yPulse;
          ctx.strokeStyle = "#ffd626";
          ctx.lineWidth = 3.6;
          ctx.stroke(this.sectors[yz.sector]);
        } else if (this._resolveZoneIndices(yz, pair)) {
          ctx.beginPath();
          this._traceArc(ctx, pair[0], pair[1], 0);
          ctx.globalAlpha = 0.38 * yPulse;
          ctx.strokeStyle = "#ffae00";
          ctx.lineWidth = 7.4;
          ctx.stroke();
          ctx.globalAlpha = 0.70 + 0.30 * yPulse;
          ctx.strokeStyle = "#ffd626";
          ctx.lineWidth = 3.6;
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Sector checkpoint markers
    for (let k = 0; k < _cpPts.length; k++) {
      const pt = _cpPts[k];
      const hit = (checkpointMask & (1 << k)) !== 0;
      ctx.fillStyle = hit ? "#6ef2a8" : "rgba(34, 224, 208, 0.85)";
      ctx.strokeStyle = "rgba(5, 10, 18, 0.85)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], hit ? 2.8 : 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Smooth glowing motion trail (~2 s) — zero-allocation ring buffer
    const cx = this._offX + (carPos[0] - this._minX) * this._scale;
    const cy = this._offY + (carPos[2] - this._minZ) * this._scale;
    const cap = this._trailCap;
    const tx = this._trailX, ty = this._trailY, tt = this._trailT;

    if (this._trailLen > 0) {
      const lastIdx = (this._trailHead + this._trailLen - 1) & 63;
      if (Math.hypot(cx - tx[lastIdx], cy - ty[lastIdx]) > 25) {
        this._trailHead = 0;
        this._trailLen = 0;
      }
    }
    if (this._trailLen === 0 || now - tt[(this._trailHead + this._trailLen - 1) & 63] > 45) {
      if (this._trailLen === cap) {
        this._trailHead = (this._trailHead + 1) & 63;
        this._trailLen--;
      }
      const writeIdx = (this._trailHead + this._trailLen) & 63;
      tx[writeIdx] = cx;
      ty[writeIdx] = cy;
      tt[writeIdx] = now;
      this._trailLen++;
    }
    while (this._trailLen > 0 && now - tt[this._trailHead] > 2000) {
      this._trailHead = (this._trailHead + 1) & 63;
      this._trailLen--;
    }

    for (let i = 1; i < this._trailLen; i++) {
      const prevIdx = (this._trailHead + i - 1) & 63;
      const currIdx = (this._trailHead + i) & 63;
      const age = Math.max(0, Math.min(1, 1 - (now - tt[currIdx]) / 2000));
      ctx.strokeStyle = MINIMAP_TRAIL_PALETTE[(age * 63 + 0.5) | 0];
      ctx.lineWidth = 1.1 + 1.4 * age;
      ctx.beginPath();
      ctx.moveTo(tx[prevIdx], ty[prevIdx]);
      ctx.lineTo(tx[currIdx], ty[currIdx]);
      ctx.stroke();
    }

    // Ghost dot (translucent ice-blue beacon with subtle halo)
    if (ghostPos) {
      const gx = this._offX + (ghostPos[0] - this._minX) * this._scale;
      const gy = this._offY + (ghostPos[2] - this._minZ) * this._scale;
      ctx.fillStyle = "rgba(175, 215, 255, 0.25)";
      ctx.beginPath();
      ctx.arc(gx, gy, 5.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(198, 224, 255, 0.92)";
      ctx.strokeStyle = "rgba(6, 12, 22, 0.72)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(gx, gy, 3.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Pulsing cyan/amber PIT Rejoin Ghost dot when pit-window rejoin prediction is active
    if (extras && typeof extras.pitRejoinS === "number" && Number.isFinite(extras.pitRejoinS)) {
      const rp = this._samplePointAtS(extras.pitRejoinS, this._tmpPt);
      const rx = rp[0], ry = rp[1];
      const pPulse = 0.5 + 0.5 * Math.sin(now * 0.0085);
      ctx.save();
      // Expanding cyan radar pulse ring
      ctx.globalAlpha = 0.75 * (1.0 - pPulse * 0.62);
      ctx.strokeStyle = "#24e8ff";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(rx, ry, 4.4 + pPulse * 3.8, 0, Math.PI * 2);
      ctx.stroke();
      // Crisp amber/cyan dual-tone PIT rejoin beacon
      ctx.globalAlpha = 0.95;
      ctx.fillStyle = "#ffb820";
      ctx.strokeStyle = "#071120";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(rx, ry, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Subtle "PIT" tactical tag cleanly offset from beacon
      const txLbl = rx > this.w * 0.78 ? rx - 14 : rx + 14;
      const tyLbl = ry < 16 ? ry + 10 : ry - 8;
      ctx.font = "700 7.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.strokeStyle = "rgba(4, 8, 15, 0.92)";
      ctx.lineWidth = 2.4;
      ctx.strokeText("PIT", txLbl, tyLbl);
      ctx.fillStyle = "#24e8ff";
      ctx.fillText("PIT", txLbl, tyLbl);
      ctx.restore();
    }

    // AI rival colored dots on minimap during AI Race mode
    if (rivals && rivals.length) {
      for (let i = 0; i < rivals.length; i++) {
        const rv = rivals[i];
        if (!rv?.pos) continue;
        const rx = this._offX + (rv.pos[0] - this._minX) * this._scale;
        const ry = this._offY + (rv.pos[2] - this._minZ) * this._scale;
        ctx.fillStyle = rv.hexCss || "#ffd038";
        ctx.strokeStyle = "rgba(6, 12, 22, 0.90)";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(rx, ry, 4.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    // A heading chevron still indicates travel direction at a standstill
    // or immediately after a replay seek, when there is no motion trail.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(heading);
    ctx.beginPath();
    ctx.moveTo(10, 0);
    ctx.lineTo(-6, -7);
    ctx.lineTo(-3.5, 0);
    ctx.lineTo(-6, 7);
    ctx.closePath();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#071120";
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.fill();
    ctx.restore();
  }
}
