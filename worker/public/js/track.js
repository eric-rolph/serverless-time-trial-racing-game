// TRK1 parser (CONTRACTS §8) + 2026 AAA PBR three.js track surface & geometry + broadcast minimap.
// Features:
//   • 1024×1024 multi-scale procedural PBR asphalt suite (albedo + Sobel tangent normal + roughness)
//     with coarse basalt/granite aggregate, longitudinal paver tracks & sealed tar-crack veins;
//   • 512×512 seamless 4-channel world-space asphalt weathering and grain texture;
//   • Custom MeshPhysicalMaterial onBeforeCompile shader ('ApexAsphalt2026'): world-space macro
//     breakup (zero straightaway tiling), vertex-attribute rubbered racing line & braking streaks,
//     dynamic standing water puddles (uWetness, uTime) with darkened wet porous albedo, mirror
//     clearcoat reflections & animated raindrop/wind micro-ripples;
//   • 3D sculpted 5-profile sawtooth chamfered kerbs with 512×256 concrete/scuff PBR maps;
//   • Weathered track-limit lines, straightaway verge accents, checkered start/finish strip,
//     staggered starting grid boxes, and multi-tone mowed alpine turf + grass normal map;
//   • Crisp broadcast-style Minimap with racing stroke, checkered start bar, heading chevron & ghost.
import * as THREE from "../vendor/three.module.js";
import { edgeGeometry, edgeMaterial, EDGE_FACES, gridBoxTexture, marksGeometry, PAINT_ROWS, paintedKerbs, rimRule, SHOULDER_FALL, SLAB_ROWS, tramGeometry, TRAM_FACES } from "./trackside-edge.js";
import { STONE_GLSL, stoneTexture } from "./trackside-road.js";
import { tracksideTexture } from "./trackside-tex.js";
import { BOOK, BOOK_GLSL, roadBook, roadSurfaces, surfaceLook, wornLine } from "./surface-looks.js";
import { applyWorldAtmosphere, LAMP_WET_PARS, lampsOnWetPaving, WORLD_ATMO } from "./lighting.js";
import { nameTurns } from "./corner-names.js";
import { onlineGridSlot } from "./online-grid-layout.js";
import { KERB_KAPPA, kerbShare, makeKerbSampler, RIB_PERIOD, roadH } from "./kerb-profile.js";
import { FEATURE, kerbKinds, parseSurfaceMap } from "./surface-map.js";
import { paintRoad } from "./road-state.js";
import { roadThingsMesh } from "./road-things.js";
import { inferCircuitBiome, parseTrackExt, terrainVertexCount, trackChunk } from "./world-colliders.js";

export { inferCircuitBiome };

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
      lampPoints: false,
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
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
  if (version < 1 || version > 3) throw new Error("bad TRK1 version");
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
  if (version >= 2) {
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

  // Version 3: chunks behind the props (CONTRACTS §8). `chunks` is where they begin, for surface-map.js.
  const ext = version === 2 ? parseTrackExt(bytes, o) : version === 3 ? parseTrackExt(bytes, trackChunk(bytes, o, 0x31585254)) : null;
  return { bytes, center, up, tangent, width, checkpoints, verts, tris, spawnIndex, S, props, ext, version, chunks: version === 3 ? o : -1 };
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

export { roadH };

/** Also worn by the stand-in that the game draws while loading: one text, so the shader made then is the one the line needs. */
export const referenceLineMaterial = () => new THREE.MeshBasicMaterial({
  side:THREE.DoubleSide, forceSinglePass:true, vertexColors:true, transparent:true, opacity:.76,
  depthWrite:false, toneMapped:false, polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-3,
});

// Use the same coasting thresholds as lap advice. A standing-start lap
// needs throttle somewhere, so an empty channel cannot tell us to lift.
function pedalCues({ brake, throttle }, n) {
  const actions = new Uint8Array(n + 1);
  const valid = value => Number.isFinite(value) && value >= 0 && value <= 1;
  const hasGas = throttle?.some((t, i) => i > 0 && valid(t) && t > 0);
  let coast = false;
  for (let i = 1; i <= n; i++) {
    const b = brake?.[i], t = throttle?.[i];
    const lifted = hasGas && valid(t) && t < .08 && valid(b) && b < .05;
    if (valid(b) && b >= .05) actions[i] = 2;
    // Mark the entire lift, but ignore an isolated cut during a shift.
    else if (lifted && coast) actions[i - 1] = actions[i] = 1;
    coast = lifted;
  }
  return actions;
}

// One mesh for all the arrows. Each follows the recorded car's first
// passage through a station, projected onto the asphalt crown.
export function buildReferenceLine(track, graph, finish = 1, shapes = false) {
  const pos = [], colors = [];
  const drive = new THREE.Color(0x4fffea), lift = new THREE.Color(0xffce48);
  const hard = new THREE.Color(0xff4036);
  const n = graph.tick.length - 1;
  const actions = pedalCues(graph, n);
  const point = new THREE.Vector3(), up = new THREE.Vector3();
  const side = new THREE.Vector3(), tangent = new THREE.Vector3();
  // A chevron, one crossbar, or two wider crossbars. Keep the same four
  // triangles per station and the same shader in either display mode.
  const arrow = [[-.49,-1], [0,.28], [0,.96], [-.49,-.31], [0,.28], [.49,-1], [.49,-.31], [0,.96]];
  const single = [[-.52,-.45],[0,-.45],[0,.45],[-.52,.45], [0,-.45],[.52,-.45],[.52,.45],[0,.45]];
  const pair = [[-.76,-.98],[.76,-.98],[.76,-.36],[-.76,-.36], [-.76,.36],[.76,.36],[.76,.98],[-.76,.98]];
  const indices = [0,1,2, 2,3,0, 4,5,6, 6,7,4];
  const cues = new Uint8Array(Math.max(0, Math.ceil(track.S * finish / 2) - 1));
  for (let i = 2; i < track.S * finish; i += 2) {
    // Physics reports fractional sample index, including the closing
    // segment. Trace bin zero is the start time with no recorded position.
    const station = Math.max(1, i * n / track.S);
    const lo = Math.floor(station), hi = Math.min(n, lo + 1), a = station - lo;
    const px = THREE.MathUtils.lerp(graph.x[lo], graph.x[hi], a);
    const pz = THREE.MathUtils.lerp(graph.z[lo], graph.z[hi], a);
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
    // Interpolate positions, but keep the nearest recorded pedal action.
    const cue = actions[Math.round(station)];
    cues[i / 2 - 1] = cue;
    const color = cue === 2 ? hard : cue === 1 ? lift : drive;
    const shape = !shapes || !cue ? arrow : cue === 1 ? single : pair;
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
  const mesh = new THREE.Mesh(geometry, referenceLineMaterial());
  mesh.name = "Reference line";
  mesh.userData.cues = cues;
  mesh.userData.verticesPerMark = indices.length;
  mesh.userData.showAhead = progress => {
    const first = Math.max(0, Math.floor(progress * track.S / 2)) * indices.length;
    geometry.setDrawRange(first, Math.max(0, Math.min(26 * indices.length, geometry.attributes.position.count - first)));
  };
  return mesh;
}

export { KERB_KAPPA };
export const KERB_SMOOTH = 15;
/** Runs { start, len, sign } of the kerbs of these kinds, from kerbKinds(): sign +1 = left of the road. */
export function kerbRuns(sides, ...kinds) {
  const runs = [], n = sides[0].length;
  sides.forEach((side, k) => {
    const on = (i) => kinds.includes(side[i % n]);
    let gap = 0;
    while (gap < n && on(gap)) gap++;
    for (let i = gap + 1, from = -1; i <= gap + n; i++) {
      if (on(i) && from < 0) from = i;
      else if (!on(i) && from >= 0) { runs.push({ start: from % n, len: i - from, sign: k ? -1 : 1 }); from = -1; }
    }
  });
  return runs.sort((a, b) => a.start - b.start);
}
/** m on both sides of the line without painted kerbs: the pit lane leaves and joins the road there. */
const PAINT_CLEAR = 90;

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
  // The pilot, training laps and club drivers all consume this line. Keep
  // their wider approach and brake cues independent of the worn surface.
  return buildGuide(track, kappa, false);
}

/** The asphalt, skid marks and wet polish share road.c's sBuildLine. */
export function surfaceGuide(track, kappa = smoothedCurvature(track)) {
  return buildGuide(track, kappa, true);
}

// b3ComputeCosSin(PI * t).sine on a single positive half-wave. Box3D
// normalizes the Bhaskara sine with its rational cosine approximation.
function roadHalfSine(t) {
  const p = t * (1 - t), d = Math.min(t, 1 - t);
  const s = 16 * p / (5 - 4 * p), c = (1 - 4 * d * d) / (1 + d * d);
  return s / Math.sqrt(s * s + c * c);
}

function buildGuide(track, kappa, surface) {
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
    const wornApproach = 45 + 78 * severity;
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
      if (!surface) side[i] += direction * severity * 0.82 * Math.sin(Math.PI * phase);
      else if (back < wornApproach) side[i] += direction * severity * 0.82 * roadHalfSine(back / wornApproach);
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
      side[i] += direction * severity * 0.45 * (surface ? roadHalfSine(j / 24) : Math.sin(Math.PI * j / 24));
    }
  }
  // A triangular filter keeps the transition across the road continuous.
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = -8; j <= 8; j++) sum += (9 - Math.abs(j)) * side[(i + j + n) % n];
    lineOff[i] = Math.max(-1, Math.min(1, sum / 81)) * Math.max(0, track.width[i] / 2 - 1.55);
  }
  return { length, distance, turns: nameTurns(track, turns), boards, brake, lineOff };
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

// Build the small periodic lattice once per layer. Repeat the seam at the
// far edge so every texel uses the same four reads, even on the boundary.
// Keep doubles throughout: rounding a corner can change a final byte.
function tileValueNoise(period, seed) {
  const stride = period + 1, grid = new Float64Array(stride * stride);
  for (let y = 0; y <= period; y++) for (let x = 0; x <= period; x++) {
    grid[y * stride + x] = hash2Periodic(x, y, period, seed);
  }
  const wrap = i => i >= 0 && i < period ? i : ((i % period) + period) % period;
  return (u, v) => {
    const fx = u * period, fy = v * period;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = fx - ix, ty = fy - iy;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const at = wrap(iy) * stride + wrap(ix);
    const n00 = grid[at], n10 = grid[at + 1];
    const n01 = grid[at + stride], n11 = grid[at + stride + 1];
    const nx0 = n00 + (n10 - n00) * sx;
    const nx1 = n01 + (n11 - n01) * sx;
    return nx0 + (nx1 - nx0) * sy;
  };
}

function tileFbm(basePeriod, octaves, seed) {
  const layers = Array.from({ length: octaves }, (_, i) => tileValueNoise(basePeriod << i, seed + i * 97));
  return (u, v) => {
    let sum = 0, amp = 0.5, norm = 0;
    for (let i = 0; i < layers.length; i++) {
      sum += amp * layers[i](u, v);
      norm += amp;
      amp *= 0.5;
    }
    return sum / norm;
  };
}

/** Write OpenGL/Three.js tangent-space Sobel normal map from tileable heightfield. */
function buildSobelNormalCanvas(height, W, H, strength) {
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d");
  const img = g.createImageData(W, H);
  writeSobelNormals(img.data, height, W, H, strength);
  g.putImageData(img, 0, 0);
  return c;
}

function writeSobelNormals(d, height, W, H, strength) {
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
}

// ---------------------------------------------------------------------------
// 1024×1024 Multi-Scale Procedural PBR Asphalt Suite + 512×512 Puddle Map
// ---------------------------------------------------------------------------

/** Seamless 512×512 4-channel world-space noise map:
 *  R = broad tonal variations, G = macro resurfacing/weathering breakup,
 *  B = stretched streak/ripple modulation, A = fine aggregate porosity. */
function buildPuddleNoiseTexture() {
  const warpX = tileValueNoise(4, 17), warpY = tileValueNoise(4, 53);
  const basins = tileFbm(4, 4, 101), weather = tileFbm(4, 4, 307);
  const streaks = tileFbm(8, 3, 619), poresAt = tileFbm(16, 3, 911);
  const N = 512;
  const data = new Uint8Array(N * N * 4);
  const invN = 1 / N;
  for (let y = 0; y < N; y++) {
    const v = y * invN;
    for (let x = 0; x < N; x++) {
      const u = x * invN;
      // R: smooth multi-octave weathering, independent of standing water
      const wx = warpX(u, v) * 0.08;
      const wy = warpY(u, v) * 0.08;
      const basin = basins(u + wx, v + wy);
      // G: medium-low frequency asphalt resurfacing / macro tonal breakup
      const macro = weather(u, v);
      // B: medium-high frequency streak/wind variation
      const streak = streaks(u, v);
      // A: fine porosity & damp-rim granulation
      const pores = poresAt(u, v);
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
 *  - True 3×3 Sobel tangent-space normal map; the roughness follows the brightness of the picture in the shader. */
function* asphaltPBRMaps(biome = "alpine") {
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

  yield 0.44;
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

  yield 0.50;
  // Compose Albedo & Roughness canvases
  const cMap = document.createElement("canvas");
  cMap.width = cMap.height = N;
  const gMap = cMap.getContext("2d");
  const imgMap = gMap.createImageData(N, N);
  const dMap = imgMap.data;

  for (let y = 0; y < N; y++) {
    const rowOff = y * N;
    for (let x = 0; x < N; x++) {
      const idx = rowOff + x;
      const h = height[idx];
      const tint = chipTint[idx];
      const tar = tarMask[idx];

      // Asphalt that has lain in the sun for some years: the binder is worn off the stones and the grey is a warm one
      let baseLum = 88 + (h - 0.32) * 58 + tint * 44;
      // Hairline sealed seams stay subtly darker matte bitumen
      baseLum = baseLum * (1 - tar * 0.34) + 30 * (tar * 0.34);
      const rScale = isMoab ? 1.02 : 1.0;
      const gScale = isMoab ? 1.0 : 0.995;
      const bScale = isMoab ? 0.955 : 0.97;
      const rCol = Math.max(16, Math.min(220, baseLum * rScale + tint * 5 + (isMoab ? 1.0 : 0)));
      const gCol = Math.max(18, Math.min(225, baseLum * gScale));
      const bCol = Math.max(21, Math.min(235, baseLum * bScale - tint * 3));

      const o = idx * 4;
      dMap[o]     = rCol | 0;
      dMap[o + 1] = gCol | 0;
      dMap[o + 2] = bCol | 0;
      dMap[o + 3] = 255;

    }
  }
  gMap.putImageData(imgMap, 0, 0);

  // Subtle sparse mineral quartz glints & micro bitumen scuff patches
  for (let k = 0; k < 1200; k++) {
    const a = 0.08 + rnd() * 0.14;
    gMap.fillStyle = isMoab
      ? (rnd() > 0.30 ? `rgba(212,188,162,${a})` : `rgba(196,158,128,${a})`)
      : (rnd() > 0.25 ? `rgba(198,205,216,${a})` : `rgba(182,174,158,${a})`);
    gMap.fillRect((rnd() * N) | 0, (rnd() * N) | 0, 1 + ((rnd() * 2) | 0), 1 + ((rnd() * 2) | 0));
  }

  yield 0.57;
  // True 3×3 Sobel normal map tuned for crisp fine motorsport SMA tarmac (zero popcorn stucco)
  const cNorm = buildSobelNormalCanvas(height, N, N, 0.85);
  yield 0.66;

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
    puddleMap: buildPuddleNoiseTexture(),
  };
}

// ---------------------------------------------------------------------------
// 512×512 Lush Alpine Circuit Grass Albedo + Normal Map
// ---------------------------------------------------------------------------

// Both the apron and valley use the same deterministic pixels. Pass them
// once between builders for this circuit. Keep separate canvases, sources
// and textures so a quality toggle, UV change or disposal stays local.
const grassPixels = new WeakMap(), normalPixels = new WeakMap();

function turfLayer(track, pending, fill, srgb) {
  const N = 512, c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d");
  let img = track && pending.get(track);
  if (img) pending.delete(track);
  else {
    img = g.createImageData(N, N);
    fill(img.data, N);
    if (track) pending.set(track, img);
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export function grassTexture(track) {
  return turfLayer(track, grassPixels, fillGrass, true);
}

/** Procedural 512×512 alpine circuit turf texture with mowed striping, organic
 *  FBM mottling, directional grass blades & natural clover/dry-stalk flecks. */
function fillGrass(d, N) {
  const invN = 1 / N;
  const broad = tileFbm(4, 3, 409), clumps = tileValueNoise(24, 733);
  const grainAt = tileValueNoise(64, 977), warmth = tileValueNoise(8, 881);
  let s = 0x51a7beef;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  for (let y = 0; y < N; y++) {
    const v = y * invN;
    // Subtle mowed circuit-verge lawn stripes (gentle amplitude for organic alpine feel)
    const mowerStripe = Math.tanh(Math.sin(v * Math.PI * 8) * 3) * 1.2;
    for (let x = 0; x < N; x++) {
      const u = x * invN;
      const macro = (broad(u, v) - 0.5) * 40;
      const clump = (clumps(u, v) - 0.5) * 46;
      const micro = (grainAt(u, v) - 0.5) * 28;
      const grain = (rnd() - 0.5) * 34;
      const delta = mowerStripe + macro + clump + micro + grain;
      const warm = (warmth(u, v) - 0.5) * 18;
      const o = (y * N + x) * 4;
      d[o]     = Math.max(0, Math.min(255, Math.round(196 + delta * 0.72 + warm)));
      d[o + 1] = Math.max(0, Math.min(255, Math.round(218 + delta * 0.96 + warm * 0.3)));
      d[o + 2] = Math.max(0, Math.min(255, Math.round(182 + delta * 0.58 - warm * 0.4)));
      d[o + 3] = 255;
    }
  }
}

/** Matching 512×512 tangent-space normal map for alpine turf so golden-hour sun
 *  grazes hillside meadows and mowed circuit verges with realistic depth. */
export function grassNormalMap(track) {
  return turfLayer(track, normalPixels, fillGrassNormals, false);
}

function fillGrassNormals(d, N) {
  const height = new Float32Array(N * N);
  const invN = 1 / N;
  const clumps = tileFbm(8, 3, 521), blades = tileValueNoise(48, 947);
  let s = 0x77b4c9e1;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  for (let y = 0; y < N; y++) {
    const v = y * invN;
    const stripe = Math.sin(v * Math.PI * 8) * 0.025;
    const rowOff = y * N;
    for (let x = 0; x < N; x++) {
      const u = x * invN;
      const clump = clumps(u, v) * 0.55;
      const blade = blades(u, v) * 0.25;
      height[rowOff + x] = clump + blade + stripe + rnd() * 0.16;
    }
  }
  writeSobelNormals(d, height, N, N, 1.35);
}

// ---------------------------------------------------------------------------
// Weathered Road Markings: Edge Line, Checkered Start & Grid Paint
// ---------------------------------------------------------------------------

/** High-res 512×128 weathered checkered start/finish line with launch wheel scuffs. */
function checkerTexture() {
  const W = 512, H = 128;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  const cols = 18, rows = 3;
  const cw = W / cols, ch = H / rows;
  let s = 0x27182818;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);

  // Thin crisp white timing border bands front & rear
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
  const treadAt = tileValueNoise(12, 313), stoneAt = tileValueNoise(48, 709);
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
      const tireTread = 0.72 + 0.28 * Math.sin(x * 0.42 + treadAt(u, v) * 4.0);
      const stoneNoise = stoneAt(u, v);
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

/** Eight staggered starting places: station of the middle of the box and metres from the middle of the road. */
function gridPlaces(track) {
  const n = track.center.length;
  return Array.from({ length: 8 }, (_, slot) => {
    const s = (n - 3 - slot * 3 + n * 4) % n;
    return { s, lat: (slot % 2 === 0 ? -1 : 1) * Math.min(2.35, track.width[s] * 0.23) };
  });
}

const CHECKER_LENGTH = 2.05;

// A single instanced draw covers all formats, including live changes for
// replay or rematches. Rebuild only the matrices and their culling bounds.
export function installGridPaint(group, track, startMesh, gridMat) {
  const offline = gridPlaces(track);
  const gridGeo = new THREE.PlaneGeometry(2.55, 3.1);
  gridGeo.rotateX(-Math.PI / 2);
  gridGeo.rotateY(Math.PI); // stop bar above the front axle (+Z travel)
  const lanes = new THREE.InstancedBufferAttribute(new Float32Array(offline.length * 2), 2);
  gridGeo.setAttribute("aGridLane", lanes);
  const batch = new THREE.InstancedMesh(gridGeo, gridMat, offline.length);
  batch.name = "Starting grid";
  batch.renderOrder = 4;
  batch.receiveShadow = true;
  batch.castShadow = false;
  batch.userData.skipShadowCast = true;
  group.add(batch);

  const checker = startMesh.position.clone(), forward = v3(track.tangent[0]).normalize();
  const scale = new THREE.Vector3(1, 1, 1), transform = new THREE.Matrix4();
  let active;
  group.userData.setOnlineGrid = (count) => {
    if (count === active) return;
    if (!Number.isInteger(count) || (count !== 0 && (count < 2 || count > 8))) throw Error("Expected a grid of 0 or 2 to 8 cars.");
    const slots = count ? Array.from({ length: count }, (_, i) => onlineGridSlot(track, i, count)) : offline;
    for (let seat = 0; seat < slots.length; seat++) {
      const { s, lat } = slots[seat];
      const up = v3(track.up[s]).normalize(), tangent = v3(track.tangent[s]).normalize();
      const side = new THREE.Vector3().crossVectors(up, tangent).normalize();
      const q = new THREE.Quaternion().setFromRotationMatrix(transform.makeBasis(side, up, tangent));
      const position = v3(track.center[s]).addScaledVector(side, lat)
        .addScaledVector(up, roadH(lat / (track.width[s] * 0.5)) + 0.011);
      batch.setMatrixAt(seat, transform.compose(position, q, scale));
      lanes.setXY(seat, lat, 2 / track.width[s]);
    }
    batch.count = slots.length;
    batch.instanceMatrix.needsUpdate = true;
    lanes.needsUpdate = true;
    batch.boundingBox = null;
    batch.computeBoundingSphere();
    // The rear row straddles station zero. End the checkers at that line
    // so the white front-axle marks stay legible on asphalt.
    startMesh.position.copy(checker);
    if (count && track.spawnIndex === 0) startMesh.position.addScaledVector(forward, -CHECKER_LENGTH / 2);
    startMesh.updateMatrix();
    active = count;
  };
  group.userData.setOnlineGrid(0);
}

/** Realistic dark inlaid sector timing-loop tarmac strip with fine metallic sensor wire cut. */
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

// road.c sRoadPoolBasin / road_water_depth. The mesh steps 2.5 m along
// the road, enough to miss entire pools if we interpolate depth. Evaluate
// the two waves only on wet margins, replacing the old noise lookups.
// uRoadRain excludes cosmetic dampness on a dry, post-shower track.
const ROAD_WATER = /* glsl */ `
uniform float uRoadRain;
float roadWaterDepth(vec2 xz, float edge) {
  if (uRoadRain <= 0.0 || edge <= 0.52) return 0.0;
  vec2 waves = sin(vec2(dot(xz, vec2(0.31, 0.24)), dot(xz, vec2(-0.27, 0.63))));
  float basin = dot(waves, vec2(0.55, 0.45));
  return uRoadRain * smoothstep(0.52, 0.88, edge) * smoothstep(0.55, 0.92, basin);
}
`;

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
${ROAD_WATER}
uniform float uWetness;
uniform float uTime;
uniform float uMoabDesert;
uniform float uTrackLength;
uniform float uSeamCount;
uniform float uSeamShow;
uniform sampler2D uRoadBook;
uniform sampler2D uPuddleMap;
uniform sampler2D uStoneMap;
uniform sampler2D uTrackEvoMap;
uniform sampler2D uRoadMirror;
uniform mat4 uMirrorVP;
uniform vec4 uMirrorPlane;
uniform float uMirrorStrength;
uniform vec3 uWetSky;
${LAMP_WET_PARS}
uniform vec3 uCarWakePos;
uniform vec3 uCarWakeFwd;
uniform float uCarWakeSpeed;
uniform float uHeadlightInt;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vRoadUv;
varying vec4 vRoadData;
varying vec3 vRoadPhys;

${BOOK_GLSL}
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
// The picture of the asphalt is coarse: its own blurred copy takes the flakes out of it, as stones melt into one grey
diffuseColor.rgb = mix( diffuse * texture2D( map, vMapUv, 3.5 ).rgb, diffuseColor.rgb, mix( 0.62, 0.60, smoothstep( 2.0, 14.0, apexViewDist ) ) );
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
#ifdef APEX_ROAD_FINE
  // Two layers share the same linear sampler. Clamp to cell centres
  // across the width to avoid bleeding dust onto the other shoulder.
  float halfRow = 1.0 / float( textureSize( uTrackEvoMap, 0 ).y );
  apexEvoUv.y = 0.5 * clamp( apexEvoUv.y, halfRow, 1.0 - halfRow );
  // RGB holds three samples along the lap and A repeats the next R.
  float evoWidth = float( textureSize( uTrackEvoMap, 0 ).x );
  // Roughen the outline inside a fraction of one cell. Use world
  // coordinates so the grit stays put as the camera moves.
  vec2 soilEdge = apexFine.ar - 0.5;
  float soilCell = apexEvoUv.x * evoWidth - 1.0 / 6.0 + 0.10 * soilEdge.x;
  float soilV = clamp( apexEvoUv.y + 0.74 * halfRow * soilEdge.y, 0.5 * halfRow, 0.5 - 0.5 * halfRow );
  vec2 soilUv = vec2( ( floor( soilCell ) + 0.5 ) / evoWidth, soilV + 0.5 );
  vec4 fines = texture2D( uTrackEvoMap, soilUv );
  vec4 weights = max( vec4( 0.0 ), 1.0 - abs( fract( soilCell ) * 3.0 - vec4( 0.0, 1.0, 2.0, 3.0 ) ) );
  float apexSoil = dot( fines, weights );
#endif
vec4 apexEvo        = texture2D( uTrackEvoMap, apexEvoUv );
float apexEvoRubber = apexEvo.r;
float apexEvoDry    = apexEvo.g;
float apexEvoMarble = apexEvo.b;
float apexEvoBrake  = apexEvo.a;
// Interpolate signed distance first. A rubber mask sampled at just 11
// vertices across the road can put its darkest part in the next lane.
float apexLine      = vRoadData.w;
float polish        = 1.0 - smoothstep( 1.1, 2.0, abs( apexLine ) );
float apexGroove = 1.0 - smoothstep( 0.9, 2.2, abs( apexLine ) );
float apexBaseRubber = vRoadData.x * polish;
float apexRubber    = clamp( apexBaseRubber + apexEvoRubber * 0.58 * ( 1.0 - apexBaseRubber * 0.45 ), 0.0, 1.0 );
float apexBrake     = clamp( vRoadData.y + apexEvoBrake * 0.55, 0.0, 1.0 );
float apexMarbles   = clamp( vRoadData.z + apexEvoMarble * 0.78, 0.0, 1.0 );
float apexNear    = 1.0 - smoothstep( 20.0, 90.0, apexViewDist );
float apexBrakeRange = 1.0 - smoothstep( 58.0, 165.0, apexViewDist );

// Multi-frequency world-space asphalt breakup (eliminates straightaway tiling)
float apexPatch = ( apexMacro.g - 0.5 ) * 0.18 + ( apexMed.g - 0.5 ) * 0.10 + ( apexFine.g - 0.5 ) * 0.07;
// Smooth organic basalt/granite micro-aggregate variation + dual-scale stochastic quartz/basalt sparkle
float apexAggFade = 1.0 - smoothstep( 10.0, 52.0, apexViewDist );
float apexMicroGrain = ( ( apexMicroA.a - 0.5 ) * 0.07 + ( apexMicroB.a - 0.5 ) * 0.04 + ( apexMicroB.b - 0.5 ) * 0.03 ) * apexAggFade;
float apexFacetAA = 1.0 - smoothstep( 0.018, 0.085, apexWorldPx );
vec4 apexFacetTap = vec4( 0.5 );
if ( apexAggFade > 0.005 && apexFacetAA > 0.005 ) apexFacetTap = texture2D( uPuddleMap, APEX_ROT_B * apexWp * 11.3 + vec2( 0.59, 0.13 ) );
${STONE_GLSL}
// Dual-scale world-space stochastic cell hash (130/m quartz + 96/m basalt) with fwidth pixel-footprint AA (3-40m)
vec2 apexFwWp = fwidth( apexWp );
float apexPxGeo = sqrt( max( apexFwWp.x * apexFwWp.y, 1e-8 ) );
float apexSpFootQ = apexPxGeo * 130.0;
float apexSpFootB = apexPxGeo * 96.0;
float apexSpAAQ = ( 1.0 / ( 1.0 + apexSpFootQ * apexSpFootQ * 0.11 ) ) * ( 1.0 - smoothstep( 0.055, 0.24, apexPxGeo ) );
float apexSpAAB = ( 1.0 / ( 1.0 + apexSpFootB * apexSpFootB * 0.09 ) ) * ( 1.0 - smoothstep( 0.10, 0.38, apexPxGeo ) );
float apexSparkleRange = smoothstep( 1.2, 3.0, apexViewDist ) * ( 1.0 - smoothstep( 20.0, 42.0, apexViewDist ) );
// Turned out of the world axes, small cell numbers and a stone off the middle of its cell: no rows can form
vec2 apexQuartzAt = APEX_ROT_A * apexWp * 130.0;
vec2 apexBasaltAt = APEX_ROT_B * apexWp * 96.0;
vec2 apexQuartzCell = mod( floor( apexQuartzAt ), 487.0 );
vec2 apexBasaltCell = mod( floor( apexBasaltAt ), 463.0 );
float apexQuartzHash = apexHash21( apexQuartzCell );
float apexBasaltHash = apexHash21( apexBasaltCell + vec2( 5.7, 13.3 ) );
vec2 apexQuartzFrac = fract( apexQuartzAt ) - 0.5 - ( vec2( apexHash21( apexQuartzCell.yx + 3.1 ), apexHash21( apexQuartzCell.yx + 91.7 ) ) - 0.5 ) * 0.5;
vec2 apexBasaltFrac = fract( apexBasaltAt ) - 0.5 - ( vec2( apexHash21( apexBasaltCell.yx + 7.9 ), apexHash21( apexBasaltCell.yx + 57.3 ) ) - 0.5 ) * 0.5;
float apexQuartzShape = mix( 1.0 - smoothstep( 0.18, 0.48, length( apexQuartzFrac ) ), 0.65, smoothstep( 0.45, 2.2, apexSpFootQ ) );
float apexBasaltShape = mix( 1.0 - smoothstep( 0.22, 0.50, length( apexBasaltFrac ) ), 0.68, smoothstep( 0.45, 2.2, apexSpFootB ) );
float apexSilicaFacet = smoothstep( 0.62, 0.96, apexQuartzHash ) * apexQuartzShape * apexSpAAQ * apexSparkleRange;
float apexBasaltFacet = smoothstep( 0.48, 0.90, apexBasaltHash ) * apexBasaltShape * apexSpAAB * apexSparkleRange;
vec2 apexQuartzTilt = ( vec2( apexHash21( apexQuartzCell + vec2( 17.3, 41.9 ) ), apexHash21( apexQuartzCell + vec2( 73.1, 29.7 ) ) ) - 0.5 ) * 0.86;
vec2 apexBasaltTilt = ( vec2( apexHash21( apexBasaltCell + vec2( 31.4, 89.2 ) ), apexHash21( apexBasaltCell + vec2( 53.8, 19.6 ) ) ) - 0.5 ) * 0.66;
float apexSparkle = clamp( apexSilicaFacet * 0.88 + apexBasaltFacet * 0.58, 0.0, 1.0 );
// The piece of asphalt that lies here, and how the line on it is worn
float apexAlong = apexArcS / max( uTrackLength, 1.0 );
float lane = 3.0 * vRoadUv.y + ( apexMed.b - 0.5 ) * 0.008;
// Nobody cuts a joint quite square to the road, nor along a ruler
float apexCut;
vec4 apexLaid = bookAsphalt( apexAlong + ( apexRoadLat * 0.17 + ( apexFine.r - 0.5 ) * 0.09 ) / max( uTrackLength, 1.0 ), lane, fwidth( apexArcS ) / max( uTrackLength, 1.0 ), apexCut );
vec4 apexLineHere = bookLine( apexAlong );
// The film of rubber on the worn line: as wide as the cars spread, soft to both sides. It covers whatever asphalt lies below
float apexOff = apexLine - apexLineHere.w;
float apexQ = apexOff / max( apexLineHere.x, 0.5 );
float apexFilm = exp( -0.95 * apexQ * apexQ ) * ( 0.90 + 0.20 * ( apexMacro.r - 0.5 ) );
apexLaid = mix( apexLaid, vec4( 0.50196, 0.50196, 0.42, 0.40 ), 0.80 * smoothstep( 0.15, 0.75, apexFilm ) );
// Sharp light and dark stones; rubber and water even them out
// Only close to the eye do they stand out one by one: a few metres on they would crawl like noise in the picture
float apexStoneShow = ( 1.0 - 0.45 * apexFilm ) * ( 1.0 - 0.35 * clamp( uWetness, 0.0, 1.0 ) ) * apexLaid.b * 2.0 * mix( 0.55, 0.42, smoothstep( 2.0, 14.0, apexViewDist ) );
diffuseColor.rgb *= 1.0 + ( vec3( stoneTone ) - 1.0 ) * apexStoneShow;
diffuseColor.rgb *= 1.0 + stoneWarm * apexStoneShow * vec3( 0.55, 0.06, -0.50 );
diffuseColor.rgb *= ( 1.0 + apexPatch + apexMicroGrain );

// Longitudinal paver seams, resurfaced panels, repairs & transverse structural expansion joints (~42 m)
// Locked 1:1 to physics/src/road.c:121-127,244-275 (exact s_cum, sHashCell, and 0.04 * signed lateral skew).
float station = apexArcS;
float apexJointCount = max( 1.0, uSeamCount );
float apexJointSpan  = uTrackLength / apexJointCount;
float apexJointCell  = clamp( floor( apexArcS / apexJointSpan ), 0.0, apexJointCount - 1.0 );
vec3 apexHashRGB     = texelFetch( uRoadBook, ivec2( int( apexJointCell ), 0 ), 0 ).rgb;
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
// A living road has its joints where its file lays them (road-things.js), not every 42 m.
apexTarJoint *= uSeamShow;
apexJointBevel *= uSeamShow;
float laneSigned = fract( lane + 0.5 ) - 0.5;
float seamDist = abs( laneSigned );
float aa = max( 0.0005, fwidth( lane ) );
float seam = ( 1.0 - smoothstep( 0.0025, 0.004 + aa, seamDist ) ) * 0.004 / ( 0.004 + aa );
// Compatible with both direct updateSurface(wetness, timeSec) and legacy lighting.js roughness drive
float apexEffWet = max( uWetness, clamp( ( 0.82 - roughness ) / 0.56, 0.0, 1.0 ) );
// Everything a paver, rain and years draw on a road runs along it: tones of a lane, long pale and dark drifts
vec4 apexDrift = texture2D( uPuddleMap, vec2( station * 0.0043, apexRoadLat * 0.052 + 0.31 ) );
vec4 apexRolled = texture2D( uPuddleMap, vec2( station * 0.0021, apexRoadLat * 0.37 ) );
float patchTone = ( ( apexDrift.g - 0.5 ) * 0.40 + ( apexRolled.b - 0.5 ) * 0.34 + ( apexMacro.r - 0.5 ) * 0.20 ) * ( 1.0 - 0.5 * apexFilm ) + ( apexFine.b - 0.5 ) * 0.07;
diffuseColor.rgb *= apexLaid.r * 2.0 * ( 1.0 + vec3( 0.5, 0.0, -0.5 ) * ( apexLaid.g - 0.50196 ) );
// Through a long lens a dry circuit is a dark road with a cold grey, clearly darker than all the ground beside it
diffuseColor.rgb *= mix( mix( vec3( 0.74, 0.765, 0.80 ), vec3( 0.77, 0.77, 0.77 ), uMoabDesert ), vec3( 1.0 ), apexEffWet );
diffuseColor.rgb *= ( 1.0 + patchTone - seam * 0.44 - apexTarJoint * 0.16 ) * ( 1.0 - 0.5 * apexCut );
vec4 fibers = texture2D( uPuddleMap, vec2( station * 0.019, apexLine * 1.23 + 0.07 * apexMacro.g ) );
float thread = fibers.b;
// Swept along by the cars: streaks in the direction of travel. Two of the short tiles alone would show as a chequered road
float apexMarbleClump  = smoothstep( 0.38, 0.70, fibers.a * 0.30 + apexFine.a * 0.28 + apexMicroA.b * 0.24 + apexMicroB.a * 0.18 );
float apexMarbleSpec   = smoothstep( 0.42, 0.70, apexMicroB.a * 0.42 + apexMicroA.a * 0.30 + fibers.b * 0.28 );
float apexMarblePellet = smoothstep( 0.58, 0.80, apexFacetTap.b * 0.58 + apexFacetTap.a * 0.42 ) * apexFacetAA;
float apexGranuleMarbles = clamp( apexMarbles * ( apexMarbleClump * 0.62 + apexMarbleSpec * 0.58 + apexMarblePellet * 0.74 ), 0.0, 1.0 ) * apexAggFade;

// ---- The worn line: on the film lie the tracks of single cars. Every car leaves two, as wide as its tyres and a car's
// width apart, follows the same line a little to one side and is seen for a hundred metres before others cover it.
// Where the line opens like a fan at the exit of a corner, the tracks open with it and run out to the kerb.
float apexBraking = clamp( apexLineHere.y + apexEvoBrake * 0.55, 0.0, 1.0 ), apexPower = apexLineHere.z;
float apexTire = abs( abs( apexOff ) - 0.79 );
// A track thinner than a pixel is paler, not gone: a long lens still sees what all of them together have darkened
float apexAcross = fwidth( apexRoadLat ), apexTracks = 0.0, apexTurnLap = 6.2831853 / max( uTrackLength, 1.0 );
if ( apexFilm > 0.01 ) {
  float clean = 1.0;
  for ( int i = 0; i < 6; i++ ) {
    float k = float( i ), way = apexTurnLap * apexArcS;
    // The first car keeps to the middle and is always seen: it gives the road its direction
    float home = i == 0 ? 0.0 : ( fract( k * 0.618 + 0.21 ) - 0.5 ) * 1.7 + 0.24 * sin( way * floor( uTrackLength / ( 170.0 + 37.0 * k ) ) + k * 2.4 );
    float show = i == 0 ? 0.70 : smoothstep( -0.35, 0.95, sin( way * floor( uTrackLength / ( 118.0 + 29.0 * k ) ) + k * 4.1 ) ) * ( 0.55 + 0.45 * fract( k * 0.377 + 0.5 ) );
    float off = abs( abs( apexOff - home * apexLineHere.x * 0.62 ) - 0.78 ), wide = 0.10 + 0.08 * fract( k * 0.73 ), soft = 0.55 * wide + apexAcross;
    clean *= 1.0 - show * ( 1.0 - smoothstep( wide - soft, wide + soft, off ) ) * wide / ( wide + 0.5 * apexAcross );
  }
  apexTracks = 1.0 - clean;
}
// Along the road the rubber is drawn out into hair lines
float apexHair = ( thread - 0.5 ) * ( 1.0 - smoothstep( 0.03, 0.16, apexAcross ) );
float brakeStreaks = apexTracks * apexFilm;
float apexWear = apexFilm * ( 0.36 + 0.09 * apexBraking + 0.06 * apexPower + 0.10 * apexEvoRubber )
  + apexTracks * sqrt( apexFilm ) * ( 0.27 + 0.10 * apexBraking + 0.07 * apexPower ) * ( 1.0 + 1.7 * apexHair )
  + apexHair * apexFilm * 0.26;
apexWear = clamp( apexWear, 0.0, 0.64 ) * ( 1.0 - 0.30 * apexEffWet );
diffuseColor.rgb *= 1.0 - apexWear;
// Rubber is a neutral black: it takes the warmth out of old stone
diffuseColor.rgb = mix( diffuseColor.rgb, vec3( dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ) ), 0.65 * smoothstep( 0.05, 0.40, apexWear ) );
// Beside it nobody cleans the road: dust lies pale between the stones
float apexSwept = smoothstep( 1.1, 2.2, abs( apexQ ) ) * ( 1.0 - apexEffWet );
diffuseColor.rgb *= 1.0 + apexSwept * vec3( 0.10, 0.092, 0.075 ) * ( 0.4 + 1.2 * apexDrift.r );

// Visible darker granular rubber marbles & clags along off-line outer edges
float apexOuterMarbleEdge = smoothstep( 0.48, 0.92, apexLatEdge );
float apexMarbleDark = clamp( apexGranuleMarbles * ( 0.58 + 0.48 * apexOuterMarbleEdge ) + apexMarblePellet * apexMarbles * 0.42, 0.0, 1.0 );
diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.018, 0.019, 0.022 ), apexMarbleDark * 0.40 * ( 1.0 - apexEffWet * 0.42 ) );
float apexDust = apexMarbles * ( 0.09 + 0.10 * apexFine.g ) * ( 1.0 - apexEffWet * 0.92 );
vec3 apexDustCol = mix( vec3( 0.21, 0.22, 0.23 ), vec3( 0.30, 0.235, 0.165 ), uMoabDesert );
diffuseColor.rgb = mix( diffuseColor.rgb, apexDustCol, apexDust );

// Desert: a thin film of pale sand in wisps along the edges and off the line; it lies between the stones, not on them
float apexSandDust = 0.0;
if ( uMoabDesert > 0.01 ) {
  vec4 wisp = texture2D( uPuddleMap, vec2( apexArcS * 0.013 + apexRoadLat * 0.02, apexRoadLat * 0.15 - apexArcS * 0.0021 ) );
  float edgeCreep = smoothstep( 0.62, 1.0, apexLatEdge );
  // It comes and goes in patches, gathers in the joints and against the line, and every car that strays there clears a track
  float sandStreaks = smoothstep( 0.54, 0.76, wisp.g * 0.38 + fibers.r * 0.34 + apexMed.b * 0.18 + apexFine.r * 0.10 + 0.24 * edgeCreep ) * ( 0.70 + 0.60 * mix( 0.5, apexMicroB.a, apexAggFade ) );
  float sandRut = smoothstep( 0.02, 0.30, abs( abs( ( 1.0 - apexLatEdge ) * 6.0 - 2.0 + 0.9 * ( apexDrift.b - 0.5 ) ) - 0.79 ) );
  apexSandDust = ( sandStreaks * ( 0.10 + 0.54 * edgeCreep ) * mix( 0.35, 1.0, sandRut ) + 0.20 * seam * apexMed.b ) * ( 1.0 - 0.9 * apexFilm ) * clamp( 1.5 - 0.5 * stoneTone, 0.35, 1.0 ) * uMoabDesert * ( 1.0 - apexEffWet * 0.92 );
  diffuseColor.rgb = mix( diffuseColor.rgb, mix( vec3( 0.32, 0.245, 0.165 ), vec3( 0.42, 0.33, 0.23 ), apexFine.g ), apexSandDust );
}
#ifdef APEX_ROAD_FINE
  // Settled dust fills pores. Build the fresh trail around the two
  // peaks across the road, leaving aggregate visible between them.
  float apexDustGrain = 0.22 * fibers.a + 0.30 * apexFine.a + 0.31 * apexMicroA.b + 0.17 * apexMicroB.a;
  float apexClods = smoothstep( 0.46, 0.61, apexDustGrain + 0.17 * apexSoil );
  float apexLayer = apexSoil * ( 0.13 + 0.93 * smoothstep( 0.136, 0.209, apexSoil ) );
  float apexSoilCover = clamp( apexLayer * ( 0.23 + 2.28 * apexClods ), 0.0, 1.0 );
  // Damp grit dulls the water even beyond the fresh, opaque streak.
  float apexSilt = clamp( ( apexSoilCover + 0.47 * apexLayer ) * ( 1.19 + 0.86 * apexClods ), 0.0, 1.0 );
  vec3 apexEarth = mix( vec3( 0.216, 0.159, 0.107 ), vec3( 0.37, 0.274, 0.165 ), uMoabDesert );
  apexEarth *= ( 0.67 + 0.66 * apexDustGrain ) * ( 1.0 - 0.62 * apexEffWet );
  diffuseColor.rgb = mix( diffuseColor.rgb, apexEarth, apexSoilCover );
  apexSandDust = max( apexSandDust, apexSoilCover * ( 1.0 - apexEffWet ) );
#endif

// Traffic can streak the surface film. It cannot drain a basin or restore
// grip to the polished groove (road_wet_grip subtracts 0.10 * wet * groove).
float apexPuddle = roadWaterDepth( apexWp, apexLatEdge );
// Its shore follows the hollows of the stone: ragged, with a damp rim, never one smooth line
if ( apexPuddle > 0.0 ) apexPuddle = clamp( apexPuddle + ( apexMed.a * 0.5 + apexFine.g * 0.35 + apexMacro.b * 0.35 - 0.60 ) * 2.6 * apexPuddle * ( 1.15 - apexPuddle ), 0.0, 1.0 );
float apexWetRim = smoothstep( 0.0, 0.22, apexPuddle ) * ( 1.0 - apexPuddle );
float apexCapillaryRim = apexWetRim * apexWetRim;
float apexSpatialDry = apexEvoDry * smoothstep( 0.18, 0.34, uRoadRain )
  * ( 1.0 - max( apexGroove, smoothstep( 0.0, 0.08, apexPuddle ) ) );
float apexLineDry = uRoadRain > 0.0 ? apexSpatialDry : polish;
float apexDamp = apexEffWet * ( 0.82 + 0.18 * apexMed.a ) * ( 1.0 - apexLineDry * 0.48 );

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
  }
}

// Physical wet porous basalt darkening + capillary dark puddle meniscus + kerb-to-asphalt contact AO crease
vec3 apexPreWetAlbedo = diffuseColor.rgb;
float apexMatLum = max( max( diffuse.r, diffuse.g ), max( diffuse.b, 0.001 ) );
float apexWetTarget = mix( 1.0, 0.26, apexDamp ) * mix( 1.0, 0.65, apexPuddle );
float apexSafeWet = mix( 1.0, clamp( apexWetTarget / apexMatLum, 0.22, 1.0 ), apexEffWet );
float apexKerbCrease = smoothstep( 0.89, 0.998, apexLatEdge ) * ( 0.72 + 0.28 * apexFine.a );
diffuseColor.rgb *= apexSafeWet * ( 1.0 - apexWetRim * 0.32 - apexCapillaryRim * 0.20 ) * ( 1.0 - apexKerbCrease * 0.24 );
diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.95, 0.98, 1.02 ), apexEffWet * 0.42 );
// Water-cleared tire wake exposes darker damp basalt; carved LiveTrack spatial drying groove lifts to unmistakable lighter matte charcoal-grey
diffuseColor.rgb *= ( 1.0 - apexWakeTire * 0.24 );
vec3 dryCharcoal = max( apexPreWetAlbedo * vec3( 0.96, 0.98, 1.02 ), vec3( 0.068, 0.072, 0.078 ) * ( 0.88 + 0.24 * apexFine.g ) );
diffuseColor.rgb = mix( diffuseColor.rgb, dryCharcoal, smoothstep( 0.10, 0.60, apexSpatialDry ) * 0.48 );
diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.30, 0.35, 0.42 ), apexWakeFoam * 0.06 );
`;

const ASPHALT_FRAG_ROUGHNESS = /* glsl */ `
// The binder between the stones is rougher than their worn tops
float apexDryRough = clamp( 0.862 - ( sampledDiffuseColor.g - 0.098 ) * 0.9 - ( stoneTone - 1.0 ) * 0.05 + ( apexMed.g - 0.5 ) * 0.08 - apexMicroGrain * 0.20, 0.68, 0.96 );
// Laid rubber fills the pores of the stone: a dark satin (0.62-0.76, never a glaze). Every piece of asphalt has its own sheen
float apexGrooveFactor = clamp( apexFilm * ( 0.62 + 0.30 * apexBraking ) + brakeStreaks * apexBraking * 0.30 + apexEvoRubber * apexFilm * 0.3 + apexEvoBrake * 0.24, 0.0, 1.0 );
apexDryRough += ( 0.5 - apexLaid.a ) * 0.22;
apexDryRough = mix( apexDryRough, mix( 0.76, 0.62, clamp( apexBraking * 0.72 + apexTracks * 0.28, 0.0, 1.0 ) ), apexGrooveFactor );
apexDryRough = max( 0.54, apexDryRough - seam * 0.05 - apexTarJoint * 0.08 );
apexDryRough = mix( apexDryRough, 0.96, clamp( apexMarbles * 0.64 + apexMarbleDark * 0.42 + apexEvoMarble * 0.38 + apexSandDust * 0.55, 0.0, 1.0 ) );
// Dry bare-stone mineral micro-facet roughness contrast (suppressed when wet or rubbered)
apexDryRough = clamp( apexDryRough - apexSparkle * 0.09 * ( 1.0 - apexEffWet * 0.85 ) * ( 1.0 - apexGrooveFactor * 0.70 ), 0.54, 0.96 );
// Non-puddle wet basalt glistens with damp-satin stone-chip sheen (0.34-0.48); capillary rim wicks smooth; puddles drop to 0.055 gloss
float apexWetRough = mix( 0.48, 0.34, apexRubber ) + ( apexFine.a - 0.5 ) * 0.14;
apexWetRough = mix( apexWetRough, 0.27, uRoadRain * apexGroove );
apexWetRough = mix( apexWetRough, 0.22, apexCapillaryRim * 0.55 );
roughnessFactor = mix( mix( apexDryRough, apexWetRough, apexDamp ), 0.055, apexPuddle );
// Carved spatial drying line lifts squeegeed tire corridor cleanly to matte damp-dry satin (0.76) out of mirror-wet tarmac
roughnessFactor = mix( roughnessFactor, 0.76, smoothstep( 0.10, 0.62, apexSpatialDry ) );
// Dynamic rear-diffuser wake & tire grooves visibly roughen and break standing water film directly behind car
roughnessFactor = mix( roughnessFactor, 0.62, clamp( apexWakeClear * 0.68 + apexWakeTire * 0.30, 0.0, 0.94 ) );
#ifdef APEX_ROAD_FINE
  // Thin slurry softens the reflection, larger grains break it up.
  roughnessFactor = mix( roughnessFactor, 0.82, apexSilt * apexEffWet * ( 1.0 - 0.73 * apexPuddle ) );
#endif
`;

const ASPHALT_FRAG_NORMAL = /* glsl */ `
vec2 apexRippleSlope = vec2( 0.0 );
vec3 apexMesoViewTilt = vec3( 0.0 );
#ifdef USE_NORMALMAP_TANGENTSPACE
  // Distance-damp micro aggregate normalMap & boost wet non-puddle basalt stone relief
  float apexMicroNormKeep = ( 1.0 - smoothstep( 26.0, 105.0, apexViewDist ) * 0.55 ) * mix( 0.40, 1.0, smoothstep( 3.0, 20.0, apexViewDist ) );
  float apexWetGrainBoost = 1.0 + apexEffWet * ( 1.0 - apexPuddle ) * 0.55;
  normal = normalize( nonPerturbedNormal + ( normal - nonPerturbedNormal ) * ( apexMicroNormKeep * apexWetGrainBoost ) );

  // The stones themselves, near the camera; further away their relief is part of the roughness
  float apexStoneBump = 0.30 * mix( 1.0, 0.45, smoothstep( 2.0, 14.0, apexViewDist ) ) * ( 1.0 - 0.45 * apexRubber ) * ( 1.0 - 0.40 * apexEffWet ) * ( 1.0 - apexPuddle * 0.95 );
  normal = normalize( normal - ( viewMatrix * vec4( stoneSlope.x, 0.0, stoneSlope.y, 0.0 ) ).xyz * apexStoneBump );

  // World-space laser-scanned meso-scale undulations (0.12 - 0.38 cyc/m) breaking up grazing reflections
  float apexMesoFade = 1.0 - smoothstep( 55.0, 185.0, apexViewDist );
  if ( apexMesoFade > 0.005 ) {
    vec2 w1 = apexWp * 0.88;
    vec2 w2 = APEX_ROT_A * apexWp * 1.52;
    vec2 w3 = APEX_ROT_B * apexWp * 2.26;
    // On water these waves mirror as bars: there their crests wander, or a long lens lines them up
    vec2 apexWarp = ( apexMed.rb - 0.5 ) * ( 9.0 * apexEffWet );
    vec2 gMeso = vec2(
      cos( w1.x + w1.y * 0.35 + apexMacro.r * 2.4 + apexWarp.x ) * 0.012
      + cos( w2.x * 1.1 - w2.y * 0.6 + apexMed.g * 1.8 + apexWarp.y ) * 0.0095
      + cos( w3.x + apexFine.r * 1.5 ) * 0.0055,
      sin( w1.y - w1.x * 0.42 + apexMacro.g * 2.4 - apexWarp.y ) * 0.012
      + sin( w2.y * 0.9 + w2.x * 0.7 + apexMed.b * 1.8 - apexWarp.x ) * 0.0095
      + sin( w3.y + apexFine.g * 1.5 ) * 0.0055
    );
    // Analytic meso-undulation slope modulation reusing fetched macro/med taps (zero extra texture fetches)
    gMeso += vec2( ( apexMed.r - 0.5 ) * 0.026 + ( apexMacro.b - 0.5 ) * 0.018, ( apexMed.b - 0.5 ) * 0.026 - ( apexMacro.a - 0.5 ) * 0.018 );
    vec3 mesoWorldTilt = vec3( -gMeso.x, 0.0, -gMeso.y ) * ( apexMesoFade * ( 1.0 - apexPuddle * 0.88 ) * ( 1.0 - 0.45 * apexEffWet ) );
    apexMesoViewTilt = ( viewMatrix * vec4( mesoWorldTilt, 0.0 ) ).xyz;
    normal = normalize( normal + apexMesoViewTilt );
  }

  // Subtle beveled tar-seam / longitudinal paver-joint, transverse ~42 m expansion-joint
  // & off-line rubber-marble pellet relief + 1.35 m braking-zone washboard ripples
  float apexSeamBevel = sign( laneSigned ) * ( 1.0 - smoothstep( 0.004, 0.016, seamDist ) )
    * smoothstep( 0.0008, 0.004, seamDist ) * apexNear * ( 1.0 - apexPuddle * 0.85 );
  float apexJointNorm = apexJointBevel * 0.09 * ( 1.0 - apexPuddle * 0.85 );
  if ( abs( apexSeamBevel ) > 0.001 || abs( apexJointNorm ) > 0.001 ) {
    normal = normalize( normal + tbn[ 1 ] * ( apexSeamBevel * 0.16 ) + tbn[ 0 ] * apexJointNorm );
  }
  if ( apexWashboard > 0.02 && apexNear > 0.01 ) {
    float wbCycles = max( 1.0, floor( uTrackLength / 1.35 + 0.5 ) );
    float wbFreq = 6.2831853 * wbCycles / uTrackLength;
    float wbAA = 1.0 - smoothstep( 0.06, 0.28, fwidth( apexArcS * wbFreq * 0.15915494 ) );
    float wbLatMask = 1.0 - smoothstep( 0.65, 0.98, apexLatEdge );
    float wbPhase = fract( wbCycles * ( apexArcS / uTrackLength ) ) * 6.2831853 + 0.31 + ( apexMed.r - 0.5 ) * 5.0;
    float wbWaveSlope = cos( wbPhase ) + 0.3478 * cos( 2.0 * wbPhase + 0.5 );
    // no two waves are alike, and water lies level in them: seen flat along a wet road they would be a row of ruled bars
    float wbSlope = wbWaveSlope * apexWashboard * wbLatMask * wbAA * apexNear * ( 1.0 - apexPuddle * 0.88 ) * ( 0.35 + 1.3 * apexMed.g ) * ( 1.0 - 0.85 * apexEffWet );
    normal = normalize( normal - tbn[ 0 ] * ( wbSlope * 0.082 ) );
  }
  if ( apexMarbleDark > 0.06 && apexAggFade > 0.02 ) {
    float mRelief = apexMarbleDark * apexAggFade * ( 1.0 - apexPuddle * 0.85 );
    normal = normalize( normal + tbn[ 0 ] * ( ( apexFacetTap.r - 0.5 ) * 0.14 * mRelief ) + tbn[ 1 ] * ( ( apexFacetTap.g - 0.5 ) * 0.14 * mRelief ) );
  }

  if ( apexPuddle > 0.01 || apexWakeTurb > 0.01 || ( apexEffWet * uRoadRain > 0.05 && apexViewDist < 58.0 ) ) {
    float apexRipFade = 1.0 - smoothstep( 7.0, 58.0, apexViewDist );
    apexRippleSlope = apexRainRipples( vWorldPos.xz, uTime, apexWorldPx ) * max( apexPuddle, 0.30 * apexEffWet * uRoadRain ) * apexRipFade;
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
    #ifdef APEX_ROAD_FINE
      apexWaterFilm *= 1.0 - apexSilt * ( 0.87 - 0.60 * apexPuddle );
    #endif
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
  float spLocal = dot( reflectedLight.directDiffuse + reflectedLight.indirectDiffuse, vec3( 0.2126, 0.7152, 0.0722 ) );
  float spGlint = dot( directionalLights[ 0 ].color, vec3( 0.2126, 0.7152, 0.0722 ) ) * ( spStoneGlint * 0.05 + spBasalt * 0.03 ) * spDryMask * spSunVis;
  reflectedLight.directSpecular += directionalLights[ 0 ].color / max( max( directionalLights[ 0 ].color.r, 1e-3 ), directionalLights[ 0 ].color.g ) * min( spGlint, spLocal * 0.3 );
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
  reflectedLight.directSpecular += directionalLights[ 0 ].color * ( grSheen * 0.05 * spSunVis );
}
#endif
// Seen flat along the ground a dry road shines a little too: old stone most, new asphalt and laid rubber least.
// From a long lens this is what shows the lanes of the paver
if ( apexEffWet < 0.95 ) {
  // Dry stone is matt. The shine of the plain model lies on it like a pale veil at noon and washes out all wear below it
  float dryOnly = 1.0 - apexEffWet;
  reflectedLight.directSpecular *= 1.0 - ( 0.50 + 0.40 * apexFilm ) * dryOnly;
  float dryNdv = clamp( dot( nonPerturbedNormal, normalize( vViewPosition ) ), 0.0, 1.0 );
  float drySheen = pow( 1.0 - dryNdv, 9.0 ) * ( apexLaid.a * ( 0.55 + 0.9 * apexRolled.b ) + 0.06 * apexGrooveFactor ) * ( 1.0 - 0.6 * apexFilm );
  reflectedLight.indirectSpecular *= 1.0 - ( 0.30 + 0.25 * apexFilm ) * dryOnly;
  reflectedLight.indirectSpecular += uWetSky * ( 0.09 * drySheen * dryOnly * ( 1.0 - apexMarbles * 0.6 ) );
}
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
float apexWetFilm = 0.0, apexFilmAlong = 1.0;
float apexViewNdv = clamp(abs(dot(normalize(vViewPosition), nonPerturbedNormal)), 0.0, 1.0);
float apexWaterFresnel = 0.04 + 0.96 * pow(max(0.0, 1.0 - apexViewNdv), 3.8);
if (apexEffWet > .01) {
  float ndv = apexViewNdv;
  float waterFresnel = apexWaterFresnel;
  // Standing water: dark underfoot, a mirror further out. The film on the stones shines less and smears what it shows.
  float wetFilm = apexEffWet * (1.0 - clamp(apexWakeClear * 0.72 + apexWakeTire * 0.24, 0.0, 0.92)) * (1.0 - smoothstep(0.06, 0.48, apexSpatialDry) * 0.95);
  #ifdef APEX_ROAD_FINE
    wetFilm *= 1.0 - apexSilt * ( 0.87 - 0.60 * apexPuddle );
  #endif
  // One calm sheet: thicker in some long wide places than in others, pressed out where the tyres run
  float filmThick = smoothstep(0.30, 0.70, texture2D(uPuddleMap, vec2(station * 0.0052, apexRoadLat * 0.034)).g * 0.7 + apexMacro.r * 0.3);
  apexFilmAlong = 0.62 + 0.38 * filmThick;
  float film = mix(0.76, 1.08, filmThick) * (1.0 - 0.26 * (1.0 - smoothstep(0.10, 0.60, apexTire)));
  float reflWeight = clamp(wetFilm * mix((0.06 + 0.88 * waterFresnel) * film, 0.02 + 0.96 * pow(1.0 - ndv, 4.6), apexPuddle), 0.0, 0.94);
  float planarCov = 0.0;
  vec3 planarCol = vec3(0.0);
  vec3 around = vec3(0.0); // what a long lens sees about there, for road that lies beside the mirror
  float useAround = 0.0;
  if (uMirrorStrength > 0.01) {
    vec4 clip = uMirrorVP * vec4(vWorldPos, 1.0);
    vec2 uvR = 0.5 + 0.5 * clip.xy / max(0.001, clip.w);
    // How far away something looks depends on the lens: a television camera sees 300 m as others see 40
    float zoom = 0.5 * length(vec3(uMirrorVP[0][1], uMirrorVP[1][1], uMirrorVP[2][1]));
    // The mirror shows what the camera shows: only what a turn has brought in since its last picture lies outside
    // or, for a long lens, road that lies a little higher or lower than the mirror: there its edge has to do
    vec2 beyond = abs(uvR - 0.5) - 0.5;
    float past = max(0.0, max(beyond.x, beyond.y));
    float valid = (1.0 - smoothstep(0.0, mix(0.10, 2.5, smoothstep(1.2, 3.0, zoom)), past)) * step(0.01, clip.w);
    float lookDist = apexViewDist * min(1.0, 0.9 / zoom);
    float farFade = 1.0 - smoothstep(68.0, 195.0, lookDist);
    // Feather planar reflection smoothly over crests & camber dips before perspective warp occurs
    float planeDist = abs(dot(vWorldPos, uMirrorPlane.xyz) + uMirrorPlane.w);
    float planeHeightFade = 1.0 - smoothstep(0.40, 6.2, planeDist);
    float planeNormAlign = smoothstep(0.84, 0.985, abs(dot(normalize(vWorldNormal), uMirrorPlane.xyz)));
    float planeFade = planeHeightFade * mix(planeHeightFade, 1.0, smoothstep(1.2, 3.0, zoom)) * planeNormAlign;
    planarCov = clamp(uMirrorStrength * valid * farFade * planeFade, 0.0, 1.0);
    planarCov *= (1.0 - smoothstep(0.06, 0.48, apexSpatialDry) * 0.95);
    useAround = 0.75 * smoothstep(1.2, 2.0, zoom) * step(0.01, clip.w) * uMirrorStrength;
    if (useAround > 0.0) around = textureLod(uRoadMirror, clamp(uvR, vec2(0.06), vec2(0.94)), 5.0).rgb;
    if (planarCov > 0.004) {
      vec2 distort = (normal.xy - nonPerturbedNormal.xy) * (0.045 * (1.0 - apexPuddle * 0.72))
        + (apexMed.rg - 0.5) * vec2(0.005, 0.009) * (1.0 - apexPuddle * 0.78) + 0.030 * apexRippleSlope;
      vec2 tap = clamp(uvR + distort, vec2(0.002), vec2(0.998));
      // Smooth hardware-mipmapped trilinear lookup: eliminates damp-road Poisson fizzle & speeds wet shading ~60%
      float reflLod = clamp((1.0 - apexPuddle) * mix(1.6, 0.6, filmThick) + apexWakeTurb * 1.45 + smoothstep(22.0, 120.0, lookDist) * 0.85 + 14.0 * past, 0.9, 5.0); // finer than this the mirror picture has steps
      planarCol = textureLod(uRoadMirror, tap, reflLod).rgb;
      // Rough wet stone draws everything out into a long upright streak, folded back at the horizon, below which there is
      // nothing to reflect. Seen flat along the road only the tops of the film show, and those lie nearly level.
      if (apexPuddle < 0.98) {
        float horizon = ndv / sqrt(max(1.0 - ndv * ndv, 1e-3)) * zoom;
        // Under the lamps the night is made of a few bright things on black: boards, tail lights and lit roofs run far down the road
        float reach = zoom * (0.0018 + 0.042 * min(ndv, 0.15)) * (1.0 + 1.5 * min(1.0, uLampGlint[0].w)); // looked at from higher up, a car stays a car in it
        float smearLod = clamp(log2(reach * 230.0) + 14.0 * past, 0.6, 5.0);
        float jog = (apexFine.b - 0.5) * 0.8;
        // and a little to both sides, so that no edge in it stays a ruled line
        float lean = reach * (0.34 + 0.7 * (apexMed.r + apexFine.g - 1.0));
        vec3 smear = planarCol * 0.34;
        // It is drawn out towards the eye more than away from it: a dark tyre stands dark on the road right below itself
        for (int i = 1; i <= 4; i++) {
          float way = reach * (float(i) + jog), up = horizon - abs(horizon - way * 1.5), side = (i == 2 || i == 3 ? -lean : lean) * (0.6 + 0.4 * float(i));
          float w = i == 1 ? 0.19 : i == 2 ? 0.13 : i == 3 ? 0.085 : 0.05;
          smear += textureLod(uRoadMirror, clamp(tap + vec2(side, up), vec2(0.002), vec2(0.998)), smearLod).rgb * w
            + textureLod(uRoadMirror, clamp(tap - vec2(side, way * 0.6), vec2(0.002), vec2(0.998)), smearLod).rgb * (w * 0.45);
        }
        smear = mix(smear, uWetSky, 0.12); // the steepest stones look at the cloud overhead
        planarCol = mix(smear, planarCol, apexPuddle);
      }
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
  // By night the reflection map holds a ring of lamps that is not there: a puddle shows what stands behind it, or the dark
  vec3 skyEnvSpec = rawSkySpec / (vec3(1.0) + rawSkySpec * 0.18) * (1.0 - 0.75 * apexPuddle * uNightDarken * min(1.0, uNightLampStrength));
  vec3 skyFallback = baseDiff * (0.42 - 0.20 * apexPuddle) + min(skyEnvSpec, vec3(3.2)) * (0.84 + 0.10 * apexPuddle);
  skyFallback = mix(skyFallback, around * mix(0.58, 0.78, apexPuddle), useAround);
  vec3 planarMirror = (planarCol / (vec3(1.0) + planarCol * 0.16)) * mix(0.60, 0.82, apexPuddle);
  planarMirror = max(planarMirror, skyEnvSpec * 0.12);
  // Seen flat along the road the stones stand before each other: the film keeps a part of the light to itself
  float hidden = mix(0.54, 1.0, max(smoothstep(0.0, 0.20, ndv), apexPuddle));
  vec3 envChoice = mix(skyFallback, min(planarMirror, vec3(3.2)), planarCov) * hidden;
  // Preserve local headlights / stadium floodlights / taillights directSpecular across wet puddles
  vec3 localLampSpec = reflectedLight.directSpecular / (vec3(1.0) + reflectedLight.directSpecular * 0.30) * (1.0 - 0.7 * apexPuddle * uNightDarken * min(1.0, uNightLampStrength));
  vec3 wetLampPreserve = min(localLampSpec * (1.0 + 0.85 * apexPuddle * apexEffWet) * reflWeight * 0.85, vec3(2.8));
  outgoingLight *= mix(1.0, mix(0.70, 0.76, filmThick), apexEffWet * (1.0 - apexPuddle));
  // Where the mirror knows what stands there, the open sky must not shine through it a second time
  outgoingLight = mix(outgoingLight, baseDiff * 0.60 + reflectedLight.directSpecular * 0.5, planarCov * apexEffWet * 0.85);
  vec3 wetSoftOut = outgoingLight / (vec3(1.0) + max(outgoingLight - vec3(1.40), vec3(0.0)) * 0.35);
  outgoingLight = mix(outgoingLight, wetSoftOut, apexPuddle * apexEffWet * 0.65);
  apexWetFilm = wetFilm;
  outgoingLight = mix(outgoingLight, envChoice, reflWeight) + wetLampPreserve;
  // By night the stones between the streaks still take light from all the lamps: wet asphalt is dark grey, not a black hole
  outgoingLight += baseDiff * (0.62 * wetFilm * (1.0 - apexPuddle) * uNightDarken * min(1.0, uNightLampStrength));
}
// Each lamp near by lies on the road along the line to whoever looks. On water it is a streak: long where the look is
// flat, narrow, broken by the stones and the rings of the rain (the mirror above is too coarse to hold a lamp). Dry, the
// polished stones of the line give a wide soft sheen, which is what makes a lit road look lit. Every streak has the colour
// of its lamp and its width: few and broad under the heads of masts, many and narrow under the small lamps of a truss.
vec3 apexLamps = vec3(0.0);
if (uLampGlint[0].w > 0.003) {
  vec3 glN = normalize(inverseTransformDirection(mix(nonPerturbedNormal, normal, 0.5 - 0.4 * apexPuddle), viewMatrix) + vec3(apexRippleSlope.x, 0.0, apexRippleSlope.y) * 0.10); // the rings of the rain would lie on the road as bright rings of their own
  float glLine = 1.0 - smoothstep(0.10, 0.60, apexTire); // where the tyres polish the stones
  float glRough = mix(0.30 - 0.08 * glLine, mix(0.10, 0.07, apexPuddle), apexWetFilm);
  vec3 glSum = lampGlints(vWorldPos, glN, glRough, apexWetFilm);
  // seen flat along a dry road the stones stand before each other and hide their polished tops
  glSum *= mix(mix(0.25, 1.0, smoothstep(0.0, 0.22, apexViewNdv)), 1.0, apexWetFilm);
  vec3 glLight = mix(vec3(1.0, 0.965, 0.90), vec3(1.0), apexWetFilm) * (glSum
 * (0.45 + 0.55 * apexFine.a) * mix(0.6 * (0.5 + 0.5 * glLine), 9.0 * mix(0.5, 0.7, apexPuddle), apexWetFilm));
  apexLamps = glLight;
}
// The small lamps of a truss hang four metres apart, and on a wet road each of them is an upright column of light: long,
// soft, and broken where the film on the stones is thin.
if (apexWetFilm > 0.02 && uNightLampStrength > 0.01) {
  vec2 rowAside = normalize(vec2(vWorldPos.z - cameraPosition.z, cameraPosition.x - vWorldPos.x));
  float rowLean = (apexFine.b - 0.5) * 0.014 + (apexMed.r - 0.5) * 0.008 + (apexMicroA.a - 0.5) * 0.006 + dot(apexRippleSlope, rowAside) * 0.05;
  rowLean *= min(1.0, 2.5 * max(cameraPosition.y - vWorldPos.y, 0.0) / max(distance(cameraPosition.xz, vWorldPos.xz), 0.5)); // seen flat, the film leads it only up and down
  // The film breaks them where the look falls down on it. Seen flat, each thin place would lie across them as a bar: there
  // only the long thin places show that the tyres have pressed out, which run with them
  float rowFlat = smoothstep(0.05, 0.30, apexViewNdv);
  float rowFilm = mix(mix(apexFilmAlong, smoothstep(0.36, 0.64, 0.6 * apexFine.g + 0.4 * apexMed.b), 0.38 + 0.62 * rowFlat), 1.0, apexPuddle);
  vec3 row = lampRowOnWet(vWorldPos, rowLean, mix(0.115, 0.060, apexPuddle))
    * (apexWetFilm * (0.22 + 0.95 * rowFilm) * mix(1.05, 0.45 + 0.8 * apexFine.a + 0.4 * apexMicroA.b, 0.3 + 0.7 * rowFlat) * mix(5.4, 7.0, apexPuddle));
  apexLamps += row;
}
outgoingLight = mix(outgoingLight + apexLamps, lampSheen(outgoingLight, apexLamps, 0.54), apexWetFilm); // many lamps on one place: white, but not a hole in the picture
// Fast analytic red rear-rain-light broken puddle glint (wet) + subtle localized
// dry-night crimson taillight grazing asphalt sheen directly 0.4..3.2 m behind diffuser (0 extra lights)
if (uCarWakePos.y > -500.0 && abs(vWorldPos.y - uCarWakePos.y) < 3.5 && (apexEffWet > 0.01 || uHeadlightInt > 0.25)) {
  vec2 rlTailXZ = uCarWakePos.xz - uCarWakeFwd.xz * 2.15;
  vec2 rlDelta = apexWp - rlTailXZ;
  float rlBehind = -dot(rlDelta, uCarWakeFwd.xz);
  if (dot(rlDelta, rlDelta) < 90.0) {
    vec2 rlRight = vec2(-uCarWakeFwd.z, uCarWakeFwd.x);
    float rlLat = dot(rlDelta, rlRight);
    vec3 rearRainStreak = vec3(0.0);
    if (apexEffWet > 0.01) {
      // It lies on the line from below the lamp to whoever looks, wherever that is: longest towards a low camera
      vec2 rlWay = cameraPosition.xz - rlTailXZ;
      float rlFar = length(rlWay);
      vec2 rlTo = rlWay / max(rlFar, 0.01);
      float rlNear = dot(rlDelta, rlTo), rlOff = dot(rlDelta, vec2(-rlTo.y, rlTo.x));
      float rlSpot = rlFar * 0.42 / max(0.42 + cameraPosition.y - vWorldPos.y, 0.6);
      float rlW = 0.10 + 0.0035 * rlFar + max(rlNear, 0.0) * 0.03;
      float rlCore = exp(-(rlOff * rlOff) / (rlW * rlW));
      float rlLong = smoothstep(0.0, 0.5 * rlSpot, rlNear) * (1.0 - smoothstep(rlSpot, 3.2 * rlSpot, rlNear));
      float rlWave = 0.5 + 0.5 * sin(rlNear * 7.8 + apexMed.r * 6.2 + apexFine.g * 4.5 - uTime * 3.6);
      float rlRipple = smoothstep(0.22, 0.88, rlWave * (0.58 + 0.42 * apexFine.a) + length(apexRippleSlope) * 1.25);
      float rlStrobe = 0.72 + 0.28 * step(0.0, sin(uTime * 25.1327));
      float rlRefl = mix(0.55, 1.0, apexPuddle) * (0.35 + 0.65 * rlRipple) * (0.32 + 0.68 * apexWaterFresnel) * apexEffWet;
      float rlMask = rlCore * 0.82 * rlLong * rlStrobe * rlRefl;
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
      if (ud.bodyMeshes || ud.updateTelemetry || ud.setHeadlights || ud.setBrakeGlow || ud.flex || ud.isAICar || ud.carParts) {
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
  /** The plane of the road at one place; how high above it the camera stands. */
  const layPlane = (camera, i, j, frac) => {
    n.fromArray(track.up[i]).lerp(next.fromArray(track.up[j]), frac).normalize();
    center.fromArray(track.center[i]).lerp(next.fromArray(track.center[j]), frac);
    return delta.copy(camera.position).sub(center).dot(n);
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
    let near = seedI;
    const zoom = Math.max(1, camera.projectionMatrix.elements[5] * 0.55);
    if (zoom > 1.6) { // a long lens: the road under what stands in the middle of its picture, up to 450 m away
      // A lens on a car runs half a metre above the road there, a little beside its middle. Before the car it is higher,
      // beyond it lower: that tells the place from others that happen to lie in line.
      let least = 60;
      for (let i = 0; i < S; i++) {
        next.fromArray(track.center[i]).sub(camera.position);
        const along = next.dot(camFwd);
        if (along < 4 || along > 450) continue;
        const above = camFwd.y * along - next.y - 0.5, x = next.x - camFwd.x * along, z = next.z - camFwd.z * along;
        const off = 4 * above * above + 0.1 * (x * x + z * z) + 0.02 * along;
        if (off < least) { least = off; near = i; }
      }
      if (least < 60) lookPt.fromArray(track.center[near]);
    }
    const sample = findNearestTrackSample(lookPt.x, lookPt.z, near);
    let height = layPlane(camera, sample.i, sample.j, sample.frac);
    if (zoom > 1.6 && height < 0.3 + 0.004 * delta.length()) {
      // The car is on a rise or behind a crest and shows its road from below: take the nearest road before it that shows its top
      const own = findNearestTrackSample(camera.position.x, camera.position.z, near).i;
      const way = ((own - near + S * 1.5) % S) - S / 2;
      for (let k = 1; k <= 8 && height < 0.3 + 0.004 * delta.length(); k++) {
        const i = (((near + Math.round(way * k / 8)) % S) + S) % S;
        height = layPlane(camera, i, i, 0);
      }
    }
    if (height < .06 || delta.lengthSq() > (260 * Math.min(2, zoom)) ** 2) return;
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
    // Hide ONLY ribbonMesh (not the whole trackGroup) so red/white apex kerbs reflect vividly in wet puddles!
    const ribbonVis = ribbonMesh ? ribbonMesh.visible : true;
    const groupVis = group.visible;
    const prevMirrorTex = mirror.value;
    const prevMirrorStr = strength.value;
    const prevFastShadow = WORLD_ATMO?.uFastShadow ? WORLD_ATMO.uFastShadow.value : 0.0;
    const prevLampAim = WORLD_ATMO?.uLampAim ? WORLD_ATMO.uLampAim.value : 0.0;
    try {
      renderer.shadowMap.autoUpdate = renderer.shadowMap.needsUpdate = false;
      renderer.autoClear = true;
      if ("toneMapping" in renderer) renderer.toneMapping = THREE.NoToneMapping;
      if (WORLD_ATMO?.uFastShadow) WORLD_ATMO.uFastShadow.value = 1.0;
      if (WORLD_ATMO?.uLampAim) WORLD_ATMO.uLampAim.value = 0.0; // the blurred mirror does not show where a lamp stands: the plain light is cheaper
      scene?.userData?.setFastSky?.(true);
      mirror.value = dummyMirror;
      strength.value = 0;
      if (scene?.userData) scene.userData.apexWaterPass = true;
      if (ribbonMesh) ribbonMesh.visible = false;
      else group.visible = false;
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(scene, eye);
    } finally {
      if (scene?.userData) scene.userData.apexWaterPass = false;
      if (WORLD_ATMO?.uFastShadow) WORLD_ATMO.uFastShadow.value = prevFastShadow;
      if (WORLD_ATMO?.uLampAim) WORLD_ATMO.uLampAim.value = prevLampAim;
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

// The physics mesh omits the fine cross section of the painted asphalt.
// Query only the ribbon spans near this car. Use the same triangles the
// renderer sees, including the duplicate cross section at the lap seam.
export function ribbonHeight(geometry, spans, rows) {
  const index = geometry.index.array, pos = geometry.attributes.position.array;
  const step = 6 * (rows - 1);
  return (x, z, station) => {
    if (!Number.isInteger(station)) return;
    for (let n = 0; n < 5; n++) {
      // Current segment, then one and two segments either way.
      const offset = n & 1 ? -(n + 1) / 2 : n / 2;
      const first = ((station + offset + spans) % spans) * step;
      for (let j = first; j < first + step; j += 3) {
        const a = 3 * index[j], b = 3 * index[j+1], c = 3 * index[j+2];
        const ax = pos[a], az = pos[a+2];
        const bx = pos[b] - ax, bz = pos[b+2] - az;
        const cx = pos[c] - ax, cz = pos[c+2] - az;
        const det = bx * cz - bz * cx;
        if (Math.abs(det) < 1e-9) continue;
        const u = ((x - ax) * cz - (z - az) * cx) / det;
        if (u < -1e-6 || u > 1 + 1e-6) continue;
        const v = ((z - az) * bx - (x - ax) * bz) / det;
        if (v < -1e-6 || u + v > 1 + 1e-6) continue;
        return pos[a+1] * (1 - u - v) + pos[b+1] * u + pos[c+1] * v;
      }
    }
  };
}

// Non-browser consumers and geometry tests can still build the whole
// circuit synchronously. Both entry points execute the same sequence.
export function buildTrackMeshes(track) {
  const build = buildTrackSections(track);
  let step = build.next();
  while (!step.done) step = build.next();
  return step.value;
}

export function* buildTrackSections(track) {
  const group = new THREE.Group();
  group.userData.generated = true; // its pictures may be halved on the low step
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
  // slice through our sculpted kerbs, while keeping track.tris untouched.
  const hasApron = vcount >= n * 12 + 4;
  const physKerbStart = hasApron ? n * 12 : n * 4;
  const physKerbEnd = hasApron ? vcount - 4 - terrainVertexCount(track) : vcount;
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
  const turfTex = grassTexture(track);
  const turfNorm = grassNormalMap(track);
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
  yield 0.19;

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

  const guide = surfaceGuide(track, kappa);
  const { brake, lineOff, distance } = guide;
  group.userData.lineOff = lineOff; // Same racing groove for rubber on the road and on the tyres.
  const microSync = computeRoadMicroSync(track, kappa);
  // A circuit with a living road (feature bit 4 of its surface map): its single things come from the file.
  let surfaceMap = null;
  try { surfaceMap = parseSurfaceMap(track.bytes); } catch { surfaceMap = null; }
  const livingRoad = !!surfaceMap?.stations && (surfaceMap.features & FEATURE.relief) !== 0;
  // And one whose road changes (bit 5): rubber and marbles are read from the kernel's grid (readRoadState below).
  const changingRoad = !!surfaceMap?.stations && (surfaceMap.features & FEATURE.road) !== 0;
  const fileKerbs = livingRoad ? kerbKinds(surfaceMap) : null; // left, right
  if (livingRoad) {
    const things = roadThingsMesh(THREE, track, surfaceMap);
    if (things) group.add(things);
  }
  group.userData.microSync = microSync;
  if (!track.corners && guide.turns) track.corners = guide.turns;
  if (!Number.isFinite(track.totalLength)) track.totalLength = microSync.totalLen;

  // ---- High-res 11-row drivable PBR asphalt ribbon (matches physics parabolic crown)
  // aRoadData = (rubber strength, braking intensity, edge marbles, signed distance to groove in m).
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
    const rub = Math.min(1, 0.70 + 0.56 * effBrake);
    const brakeWidth = 1.45 * (1 + 0.42 * effBrake) * 1.18;
    for (let r = 0; r < R; r++) {
      const f = ROWS[r];
      const lat = f * half;
      const p = c.clone().addScaledVector(side, lat).addScaledVector(u, roadH(f));
      const vIdx = station * R + r;
      pos.set([p.x, p.y, p.z], vIdx * 3);
      uvs.set([uAlong, (f + 1) * 0.5], vIdx * 2);

      // The wider braking zone still carries the twin wear streaks.
      const dLine = lat - lineOff[i];
      const brk = Math.min(1, effBrake * Math.exp(-Math.pow(dLine / brakeWidth, 2)));

      // Off-line marbles accumulate near outer margins away from the racing line
      const nearEdge = Math.max(0, Math.min(1, (Math.abs(f) - 0.50) / 0.40));
      const offLine = Math.max(0, Math.min(1, (Math.abs(dLine) - 1.35) / 1.75));
      const marbles = changingRoad ? 0 : nearEdge * offLine;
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

  yield 0.31;
  const pbrMaps = yield* asphaltPBRMaps(biome);
  yield 0.78;
  const book = roadBook({
    length: microSync.totalLen, joints: microSync.seamHashBytes,
    surfaces: roadSurfaces({ length: microSync.totalLen, seed: n }),
    line: wornLine({ n, distance: microSync.sCum, turns: guide.turns, brake, lineOff, half: (s) => track.width[Math.min(n - 1, Math.floor((s / microSync.totalLen) * n))] / 2 }),
  });
  const roadBookTex = new THREE.DataTexture(book, BOOK.cells, BOOK.rows, THREE.RGBAFormat);
  roadBookTex.wrapS = THREE.ClampToEdgeWrapping;
  roadBookTex.wrapT = THREE.ClampToEdgeWrapping;
  roadBookTex.minFilter = THREE.NearestFilter;
  roadBookTex.magFilter = THREE.NearestFilter;
  roadBookTex.generateMipmaps = false;
  roadBookTex.needsUpdate = true;

  // ---- LiveTrack evolution (64 KiB RGBA8 plus 64 KiB for soil on changing roads)
  //   R: Dynamic session rubber buildup (0 green -> 1 heavily rubbered satin racing groove)
  //   G: Local spatial wet-line drying / water displacement along real player + AI tire tracks
  //   B: Dynamic off-line granular rubber marble / clag pushed laterally outward in high-slip corners
  //   A: Heavy braking-zone rubber polish / heat sheen
  const EVO_W = 512;
  const EVO_W_MASK = EVO_W - 1;
  const EVO_H = 32;
  const EVO_SIZE = EVO_W * EVO_H * 4;
  // Only dynamic roads need the extra 64 KiB. Keep the public RGBA
  // view intact and update both layers in the existing upload.
  const evoPixels = new Uint8Array(changingRoad ? 2 * EVO_SIZE : EVO_SIZE);
  const trackEvoData = evoPixels.subarray(0, EVO_SIZE);
  const roadFine = changingRoad ? evoPixels.subarray(EVO_SIZE) : null;
  const trackEvoAccum = new Float32Array(EVO_SIZE);
  const trackEvoTex = new THREE.DataTexture(evoPixels, EVO_W, changingRoad ? 2 * EVO_H : EVO_H, THREE.RGBAFormat);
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

  const splatTrackEvolution = (s, latOffset, loadNorm = 1, slipMag = 0, wetness = 0, brakeAmt = 0, dt = 0.016, halfWidth = null) => {
    if (!Number.isFinite(s) || !Number.isFinite(latOffset) || !Number.isFinite(dt) || dt <= 0) return;
    const cDt = dt > 0.1 ? 0.1 : dt;
    let u = s * evoInvTotalLen;
    u = u - Math.floor(u);
    const cx = (u * EVO_W) & EVO_W_MASK;
    const hw = halfWidth ?? evoHalfW[cx];
    const latNorm = latOffset / hw;
    if (latNorm < -1 || latNorm > 1) return;

    const v = 0.5 + 0.5 * (latNorm < -1 ? -1 : latNorm > 1 ? 1 : latNorm);
    const cy = Math.max(0, Math.min(EVO_H - 1, (v * (EVO_H - 1) + 0.5) | 0));
    const load = Number.isFinite(loadNorm) ? (loadNorm < 0 ? 0 : loadNorm > 2.0 ? 2.0 : loadNorm) : 1.0;
    const slip = Number.isFinite(slipMag) ? (slipMag < 0 ? 0 : slipMag > 2.5 ? 2.5 : slipMag) : 0.0;
    const wet = Number.isFinite(wetness) ? (wetness < 0 ? 0 : wetness > 1.0 ? 1.0 : wetness) : 0.0;
    const brk = Number.isFinite(brakeAmt) ? (brakeAmt < 0 ? 0 : brakeAmt > 1.0 ? 1.0 : brakeAmt) : 0.0;

    const dryFactor = Math.max(0.14, 1.0 - wet * 0.86);
    const dR = changingRoad ? 0 : cDt * load * (0.18 + 0.48 * slip + 0.28 * brk) * dryFactor * 255.0;
    const dG = wet > 0.08 ? cDt * (0.68 + 0.96 * load + 0.28 * slip) * Math.min(1.0, (wet - 0.05) * 2.5) * 255.0 : 0.0;
    const dA = (brk > 0.20 && wet < 0.55)
      ? cDt * load * (brk - 0.18) * (0.56 + 0.38 * slip) * (1.0 - wet * 0.85) * 255.0
      : 0.0;
    const absLatNorm = latNorm < 0 ? -latNorm : latNorm;
    const dBDirect = (!changingRoad && absLatNorm > 0.44 && slip > 0.12 && wet < 0.55)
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
    if (!changingRoad && slip > 0.14 && wet < 0.55) {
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

    // Fallback upload throttle (~4 updates at 40 Hz) if tickTrackEvolution isn't invoked by caller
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
    if (!forceUpload && evoTickFrames < 4) return; // 100 ms at the 40 Hz wear cadence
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
    evoPixels.fill(0);
    trackEvoTex.needsUpdate = true;
    evoDirty = false;
    evoHasWetOrMarble = false;
    evoTickFrames = 0;
    evoRainAccumDt = 0;
    evoLastUploadMs = 0;
    roadFresh = null;
  };

  /** Puts back the picture of a road, as `trackEvoTex.image.data` held it. */
  const restoreTrackEvolution = (pixels) => {
    if (pixels?.length !== evoPixels.length) return;
    evoPixels.set(pixels);
    trackEvoAccum.set(trackEvoData);
    evoHasWetOrMarble = true; // the next rain looks for itself
    flushTrackEvolution();
  };

  // The kernel's road (road-state.js). The worn line is drawn from the circuit's shape as ever; R adds the rubber laid
  // since the start, B holds the marbles as they lie. An eighth of the picture a call, 40 calls a second: 0.2 s
  // behind. `anew`: the road has been laid again.
  let roadFresh = null, roadPart = 0;
  const ROAD_PARTS = 8;
  const readRoadState = !changingRoad ? null : (grid, anew = false) => {
    if (!grid || grid.length !== n * 120) return;
    const first = anew || !roadFresh, from = first ? 0 : roadPart, step = first ? 1 : ROAD_PARTS;
    if (first) roadFresh = new Float32Array(EVO_W * EVO_H).fill(-1);
    roadPart = (roadPart + 1) % ROAD_PARTS;
    paintRoad(grid, n, evoHalfW, roadFresh, trackEvoData, EVO_W, EVO_H, from, step, roadFine);
    if (anew) flushTrackEvolution(); else evoDirty = true;
  };

  // Expose LiveTrack evolution hooks cleanly on track, trackGroup.userData, and trackGroup
  track.splatTrackEvolution = splatTrackEvolution;
  track.tickTrackEvolution = tickTrackEvolution;
  track.flushTrackEvolution = flushTrackEvolution;
  track.resetTrackEvolution = resetTrackEvolution;
  track.restoreTrackEvolution = restoreTrackEvolution;
  track.readRoadState = readRoadState;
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
    uRoadRain: { value: 0.0 },
    uTime: { value: 0.0 },
    uMoabDesert: { value: biome === "moab" ? 1.0 : 0.0 },
    uTrackLength: { value: Math.max(1, microSync.totalLen || 1000) },
    uSeamCount: { value: microSync.seamCount },
    uSeamShow: { value: livingRoad ? 0 : 1 },
    uRoadBook: { value: roadBookTex },
    uPuddleMap: { value: pbrMaps.puddleMap },
    uStoneMap: { value: stoneTexture() },
    uTrackEvoMap: { value: trackEvoTex },
    uCarWakePos: { value: new THREE.Vector3(0, -999, 0) },
    uCarWakeFwd: { value: new THREE.Vector3(0, 0, 1) },
    uCarWakeSpeed: { value: 0.0 },
    uHeadlightInt: WORLD_ATMO.uHeadlightInt,
    uWetSky: WORLD_ATMO.uSkyHorizonColor,
    uLampGlint: WORLD_ATMO.uLampGlint,
    uLampGlintLook: WORLD_ATMO.uLampGlintLook,
    uLampLens: WORLD_ATMO.uLampLens,
    uLampRow: WORLD_ATMO.uLampRow,
  };
  const mirror = { value: null }, mirrorVP = { value: new THREE.Matrix4() };
  const mirrorPlane = { value: new THREE.Vector4(0, 1, 0, 0) }, strength = { value: 0 };
  Object.assign(asphaltUniforms, {
    uRoadMirror: mirror,
    uMirrorVP: mirrorVP,
    uMirrorPlane: mirrorPlane,
    uMirrorStrength: strength,
  });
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
    color: 0xffffff,
    map: pbrMaps.map,
    normalMap: pbrMaps.normalMap,
    normalScale: new THREE.Vector2(0.52, 0.52),
    roughness: 0.88,
    metalness: 0.02,
    ior: 1.50,
    reflectivity: 0.36,
    clearcoat: 0.02,
    clearcoatRoughness: 0.32,
    envMapIntensity: 0.52,
    side: THREE.DoubleSide,
  });
  if (changingRoad) asphaltMat.defines = { ...asphaltMat.defines, APEX_ROAD_FINE: 1 };
  asphaltMat.customProgramCacheKey = () => "ApexAsphalt2027_v24";
  asphaltMat.onBeforeCompile = (shader) => {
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
      lampPoints: false, // water shows them as streaks, below
    });
    // The atmosphere also supplies uWetness. Keep the road's own rain
    // and dampness controls consistent across asphalt and painted sections.
    Object.assign(shader.uniforms, asphaltUniforms);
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
  group.userData.ribbonHeight = ribbonHeight(ribbonGeo, n, R);
  group.userData.reflectSurface = roadReflection(track, group, ribbonMesh, mirror, mirrorVP, strength, mirrorPlane);

  // Helper: unify standing rain puddles & planar wet reflections across all painted road markings
  // (edge lines, start/finish checkers, grid boxes, timing loops) using shared asphaltUniforms.
  const applyWetRoadMarkingShader = (shader, { edge = false } = {}) => {
    shader.uniforms.uWetness = asphaltUniforms.uWetness;
    shader.uniforms.uTime = asphaltUniforms.uTime;
    shader.uniforms.uRoadRain = asphaltUniforms.uRoadRain;
    shader.uniforms.uRoadMirror = asphaltUniforms.uRoadMirror;
    shader.uniforms.uMirrorVP = asphaltUniforms.uMirrorVP;
    shader.uniforms.uMirrorPlane = asphaltUniforms.uMirrorPlane;
    shader.uniforms.uMirrorStrength = asphaltUniforms.uMirrorStrength;
    // The atmosphere already supplies instance-aware world coordinates.
    // Interpolate the signed lateral fraction before taking its magnitude.
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
varying float vMarkFraction;
#ifdef USE_INSTANCING
  attribute vec2 aGridLane;
#else
  attribute float aRoadFraction;
#endif`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
#ifdef USE_INSTANCING
  vMarkFraction = (aGridLane.x + transformed.x) * aGridLane.y;
#else
  vMarkFraction = aRoadFraction;
#endif`);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform float uWetness;
uniform float uTime;
${ROAD_WATER}
${LAMP_WET_PARS}uniform sampler2D uRoadMirror;
uniform mat4 uMirrorVP;
uniform vec4 uMirrorPlane;
uniform float uMirrorStrength;
varying float vMarkFraction;`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        float mPuddle = 0.0;
        // Old skid marks and mended patches lie under the water: a little darker than the road, never pale. Paint stays white
        float mDrowned = ${edge ? "0.0" : "clamp(uWetness, 0.0, 1.0) * (1.0 - smoothstep(0.06, 0.22, max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b))))"};
        diffuseColor.a *= 1.0 - 0.62 * mDrowned;
        if (uWetness > 0.005) {
          mPuddle = roadWaterDepth(vAtmoWorldPos.xz, abs(vMarkFraction));
          ${edge ? "mPuddle *= 1.0 - smoothstep(0.30, 0.62, eOut);" : ""}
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
          float mReflW = clamp(mix(uWetness * (0.05 + 0.62 * mFres), 0.28 + 0.58 * mFres, mPuddle), 0.0, 0.84);
          ${edge ? "mReflW *= 1.0 - 0.94 * eSoil; // soil drinks the water: only the paving mirrors" : ""}
          vec3 mSpec = reflectedLight.directSpecular + reflectedLight.indirectSpecular;
          vec3 mReflCol = mSpec / (vec3(1.0) + mSpec * 0.18);
          if (uMirrorStrength > 0.01 && mReflW > 0.005) {
            vec4 mClip = uMirrorVP * vec4(vAtmoWorldPos, 1.0);
            vec2 mUvR = 0.5 + 0.5 * mClip.xy / max(0.001, mClip.w);
            vec2 mRim = min(mUvR, 1.0 - mUvR);
            float mValid = smoothstep(0.0, 0.06, min(mRim.x, mRim.y)) * step(0.01, mClip.w);
            float mLook = mViewDist * min(1.0, 1.8 / length(vec3(uMirrorVP[0][1], uMirrorVP[1][1], uMirrorVP[2][1])));
            float mFar = 1.0 - smoothstep(68.0, 195.0, mLook);
            float mPDist = abs(dot(vAtmoWorldPos, uMirrorPlane.xyz) + uMirrorPlane.w);
            float mPFade = 1.0 - smoothstep(0.40, 6.2, mPDist);
            float mCov = clamp(uMirrorStrength * mValid * mFar * mPFade * mPFade, 0.0, 1.0);
            if (mCov > 0.004) {
              vec2 mRip = vec2(
                sin(vAtmoWorldPos.x * 3.4 + vAtmoWorldPos.z * 1.7 + uTime * 2.6),
                cos(vAtmoWorldPos.z * 3.1 - vAtmoWorldPos.x * 1.4 + uTime * 2.2)
              ) * (0.004 * mPuddle);
              vec2 mTap = clamp(mUvR + mRip, vec2(0.002), vec2(0.998));
              float mLod = clamp((1.0 - mPuddle) * 2.4 + smoothstep(22.0, 120.0, mLook) * 0.85, 0.15, 4.0);
              vec3 mPlanar = textureLod(uRoadMirror, mTap, mLod).rgb;
              mPlanar = (mPlanar / (vec3(1.0) + mPlanar * 0.16)) * 0.88;
              mReflCol = mix(mReflCol, min(mPlanar, vec3(3.2)), mCov);
            }
          }
          mReflCol *= mix(0.54, 1.0, max(smoothstep(0.0, 0.20, mNdv), mPuddle)); // as on the asphalt beside it
          outgoingLight = mix(outgoingLight, mReflCol, mReflW) * (1.0 - 0.45 * mDrowned);
        }
        ${lampsOnWetPaving("uWetness", edge ? "(0.6 - 0.5 * eSoil)" : "0.6")}
        #include <opaque_fragment>`,
      );
  };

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

  // Flat painted kerbs where a corner is too fast for the raised ones of the physics; none by the pit entry and exit.
  // On a living road the kernel drives over them, so there they lie where the file lays them.
  const painted = fileKerbs ? kerbRuns(fileKerbs, 0, 2) : paintedKerbs({
    n, distance, kappa, turns: guide.turns, raised: (s) => Math.abs(kappa[s]) > KERB_KAPPA,
    clear: (s) => distance[s] < PAINT_CLEAR || distance[n] - distance[s] < PAINT_CLEAR,
  });

  // Two values per station (left, right), for the sound of the wheels
  track.painted = new Uint8Array(n * 2);
  for (const r of painted) for (let j = 0; j < r.len; j++) track.painted[((r.start + j) % n) * 2 + (r.sign > 0 ? 0 : 1)] = 1;

  // Line, paved margin, edging and gravel in one ribbon a side; marks, repairs and drains in one mesh
  const edgeMat = edgeMaterial(biome, applyWetRoadMarkingShader, track.ext?.character === "street");
  let marksMat = null, tramMat = null;
  {
    const half = (s) => track.width[s] * 0.5;
    const on = (s, lat, lift) => {
      const c = track.center[s], u = track.up[s], t = track.tangent[s];
      let x = u[1] * t[2] - u[2] * t[1], y = u[2] * t[0] - u[0] * t[2], z = u[0] * t[1] - u[1] * t[0];
      const l = Math.hypot(x, y, z) || 1, h = roadH(Math.max(-1, Math.min(1, lat / half(s)))) + lift;
      return [c[0] + (x * lat) / l + u[0] * h, c[1] + (y * lat) / l + u[1] * h, c[2] + (z * lat) / l + u[2] * h];
    };
    const town = track.ext?.character === "street", rim = rimRule({ n, distance, city: town, kerbAt: (s, side) => Math.abs(kappa[s]) > KERB_KAPPA || track.painted[s * 2 + (side > 0 ? 0 : 1)] === 1 });
    const kerbAt = (s, side) => track.painted[s * 2 + (side > 0 ? 0 : 1)] === 1 || [-1, 0, 1].some((j) => Math.abs(kappa[(s + j + n) % n]) > KERB_KAPPA);
    const ribbon = new THREE.Mesh(edgeGeometry({ n, distance, half, at: sampleShoulder, on, rim, kerb: kerbAt }), edgeMat);
    ribbon.name = "Road edge";
    ribbon.renderOrder = 3;
    ribbon.receiveShadow = true;
    group.add(cullIndexedLoop(ribbon, EDGE_FACES * 12));
    const flat = marksGeometry({ n, distance, half, on, rim, kerb: kerbAt, joints: !livingRoad, city: town, turns: guide.turns, grid: gridPlaces(track), lineOff: guide.lineOff, seed: n });
    if (flat) {
      marksMat = new THREE.MeshStandardMaterial({
        map: tracksideTexture("marks"), vertexColors: true, transparent: true, depthWrite: false, roughness: 0.74, metalness: 0, envMapIntensity: 0.45,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
      });
      marksMat.customProgramCacheKey = () => "ApexWetRoadMarking2026_v5";
      marksMat.onBeforeCompile = (shader) => {
        // Rubber fades out to both sides of the tyre, drawn from the blurred picture: sharp it is a ribbon with a rim and a pattern.
        // It lies in the pores of the road, so it never shines brighter than the asphalt around it
        shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>
        float mRubber = 0.0;
        #ifdef USE_COLOR_ALPHA
          float mAcross = abs(fract(vMapUv.y * 16.0) - 0.5) * 2.0, mSoft = texture2D(map, vMapUv, 3.0).a;
          mRubber = step(0.75, vMapUv.y);
          diffuseColor.a = mix(diffuseColor.a, (0.70 * mSoft + 0.30 * diffuseColor.a) * (1.0 - smoothstep(0.30, 0.95, mAcross)), mRubber);
        #endif`).replace("#include <opaque_fragment>", "outgoingLight -= totalSpecular * (0.85 * mRubber * (1.0 - clamp(uWetness, 0.0, 1.0)));\n#include <opaque_fragment>");
        applyWorldAtmosphere?.(shader, {
          lampPoints: false,
          cloudShadows: true, dualCascade: true, aerialPerspective: true,
          cloudStrength: 0.58, farFadeStart: 145.0, farFadeEnd: 215.0,
        });
        applyWetRoadMarkingShader(shader);
      };
      const marks = new THREE.Mesh(flat, marksMat);
      marks.name = "Road marks";
      marks.renderOrder = 2;
      marks.receiveShadow = true;
      group.add(cullIndexedLoop(marks, 60));
    }
    const line = town && marksMat ? tramGeometry({ n, distance, kappa, at: sampleShoulder }) : null;
    if (line) {
      tramMat = marksMat.clone();
      tramMat.map = tracksideTexture("tram");
      tramMat.vertexColors = false;
      tramMat.onBeforeCompile = marksMat.onBeforeCompile;
      tramMat.customProgramCacheKey = marksMat.customProgramCacheKey;
      const tram = new THREE.Mesh(line, tramMat);
      tram.name = "Tram line";
      tram.renderOrder = 2.4;
      tram.receiveShadow = true;
      group.add(cullIndexedLoop(tram, TRAM_FACES * 12));
    }
  }

  yield 0.84;
  // ---- 3D Sculpted Sawtooth Chamfered Kerbs + Terrain-Hugging Tapered Astroturf
  const kerbMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: tracksideTexture("kerb"),
    normalMap: tracksideTexture("kerb_n"),
    normalScale: new THREE.Vector2(0.9, 0.9),
    roughness: 0.83,
    metalness: 0.02,
    clearcoat: 0.05,
    clearcoatRoughness: 0.36,
    envMapIntensity: 0.95,
    side: THREE.DoubleSide,
  });
  kerbMat.customProgramCacheKey = () => "TracksideKerb_6";
  kerbMat.onBeforeCompile = (shader) => {
    shader.uniforms.uKerbNoise = { value: pbrMaps.puddleMap };
    shader.uniforms.uKerbWetness = asphaltUniforms.uWetness;
    shader.uniforms.uRoadRain = asphaltUniforms.uRoadRain;
    shader.uniforms.uAtmoWetness = WORLD_ATMO.uWetness;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec3 aKerb;\nvarying vec3 vKerbWorld;\nvarying vec2 vKerbUv;\nvarying vec3 vKerbKind;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvKerbWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvKerbUv = uv;\nvKerbKind = aKerb;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>\n${ROAD_WATER}\nuniform sampler2D uKerbNoise;\nuniform float uKerbWetness;\nuniform float uAtmoWetness;\nvarying vec3 vKerbWorld;\nvarying vec2 vKerbUv;\nvarying vec3 vKerbKind; // 1 teeth, 0 flat, -1 sausage; share of ribs; ribs along`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        vec2 kerbWp = vKerbWorld.xz;
        vec4 kMacro = texture2D(uKerbNoise, kerbWp * 0.048 + vec2(0.19, 0.37));
        vec4 kFine  = texture2D(uKerbNoise, kerbWp * 0.24 - vec2(0.41, 0.13));
        float kRaised = clamp(vKerbKind.x, 0.0, 1.0), kSausage = step(vKerbKind.x, -0.5);
        // The ribs of a rumble strip, at the kernel's own phase; far away they run together into a grey
        float kRibPx = fwidth(vKerbKind.z), kRibShow = vKerbKind.y * (1.0 - smoothstep(0.25, 0.60, kRibPx)) * smoothstep(0.05, 0.13, vKerbUv.y) * (1.0 - smoothstep(0.78, 0.84, vKerbUv.y));
        float kGroove = 0.5 - 0.5 * cos(6.2831853 * vKerbKind.z);
        // Painted before every race: clean blocks with a straight cut, 24 teeth to four of them, bare concrete behind
        float kBlock = vKerbUv.x * 2.0, kCut = clamp((0.25 - abs(fract(kBlock) - 0.25)) / max(fwidth(kBlock), 1e-4) + 0.5, 0.0, 1.0);
        kCut = mix(kCut, 0.5, smoothstep(0.25, 0.5, fwidth(kBlock)));
        vec3 kPaint = mix(vec3(0.60, 0.595, 0.57), vec3(0.42, 0.024, 0.020), kCut);
        float kBack = smoothstep(0.855, 0.855 + max(fwidth(vKerbUv.y), 0.008), vKerbUv.y);
        // Cast in place piece by piece: grey streaks along it and an open seam at every block
        float kSeam = 1.0 - smoothstep(0.006, 0.010 + fwidth(kBlock), abs(fract(kBlock + 0.5) - 0.5));
        kPaint = mix(kPaint, vec3(0.33, 0.315, 0.285) * (0.62 + 0.76 * texture2D(uKerbNoise, vec2(vKerbUv.x * 1.9, vKerbUv.y * 2.3 + 0.6)).a) * (1.0 - 0.55 * kSeam), kBack);
        float kStep = vKerbUv.x * 24.0, kPx = fwidth(kStep), kTooth = 0.5 + 0.5 * sin(kStep * 6.2831853), kTeethShow = 1.0 - smoothstep(0.12, 0.45, kPx);
        float kRidged = kTeethShow * smoothstep(0.04, 0.10, vKerbUv.y) * (1.0 - smoothstep(0.66, 0.74, vKerbUv.y)) * kRaised;
        // A ridge climbs slowly and drops in one short step: the step lies in shade and has a dark foot
        float kPhase = fract(kStep - 0.25), kRiser = smoothstep(0.02, 0.02 + kPx, kPhase) * (1.0 - smoothstep(0.17, 0.19 + kPx, kPhase)), kFoot = smoothstep(0.12, 0.17, kPhase) * (1.0 - smoothstep(0.18, 0.40, kPhase));
        // Concrete under the paint: grain of sand, and chips where the paint is thinnest, along the crests and at the cut of a block
        vec4 kSand = texture2D(uKerbNoise, kerbWp * 2.9 + 0.37), kGrit = texture2D(uKerbNoise, kerbWp.yx * 8.3 + 0.11);
        float kNear = 1.0 - smoothstep(0.004, 0.030, max(fwidth(kerbWp.x), fwidth(kerbWp.y)));
        float kEdge = max(kRidged * (1.0 - smoothstep(0.0, 0.10, abs(kPhase - 0.02))), 1.0 - smoothstep(0.0, 0.05, abs(fract(kBlock * 2.0 + 0.5) - 0.5)));
        float kChip = smoothstep(0.60, 0.70, kSand.b * 0.50 + kGrit.a * 0.34 + 0.16 * kEdge + 0.08 * (kMacro.r - 0.5)) * (0.25 + 0.75 * kEdge) * kNear;
        // Floors and stones have scraped it off in strokes along the kerb, in long worn stretches between fresher ones
        float kAlong = vKerbUv.x * 10.08, kStroke = texture2D(uKerbNoise, vec2(kAlong * 0.19, vKerbUv.y * 2.3 + 0.2)).a, kUsed = smoothstep(0.36, 0.60, texture2D(uKerbNoise, vec2(kAlong * 0.0231, 0.43)).r);
        kChip = max(kChip, (0.35 + 0.65 * kUsed) * smoothstep(0.53, 0.68, kStroke * 0.62 + kSand.b * 0.38) * (1.0 - smoothstep(0.66, 0.84, vKerbUv.y)));
        kPaint = mix(kPaint, vec3(0.30, 0.285, 0.26), 0.70 * kChip) * (1.0 + ((kGrit.b - 0.5) * 0.30 + (kSand.a - 0.5) * 0.22) * kNear);
        kPaint *= (1.0 - 0.34 * kRidged * kRiser) * (1.0 - 0.36 * kRidged * kFoot);
        // Cars run over it one behind the other: a few long smears of tyre width that cross several blocks and lie on the crests
        float kSmear = 0.0;
        for (int i = 0; i < 4; i++) {
          float k = float(i), slow = texture2D(uKerbNoise, vec2(kAlong * 0.0117 + 0.31 * k, 0.17 + 0.23 * k)).g, way = 0.08 + 0.15 * k + 0.60 * (texture2D(uKerbNoise, vec2(kAlong * 0.0061 + 0.5 * k, 0.71)).b - 0.5);
          kSmear = max(kSmear, (0.95 - 0.16 * k) * smoothstep(0.38, 0.60, slow) * (1.0 - smoothstep(0.045, 0.130 + fwidth(vKerbUv.y), abs(vKerbUv.y - way))));
        }
        float kCrest = mix(0.55, 1.0 - smoothstep(0.30, 0.62, min(kPhase, 1.0 - kPhase)), kRidged);
        float kRubber = clamp(kSmear * (0.30 + 0.90 * kStroke + 0.6 * (kSand.a - 0.5) * kNear) + (0.12 + 0.30 * kUsed) * kStroke * (1.0 - smoothstep(0.15, 0.75, vKerbUv.y)), 0.0, 1.0) * kCrest * (1.0 - smoothstep(0.74, 0.84, vKerbUv.y));
        diffuseColor.rgb = mix(kPaint, diffuseColor.rgb, 0.10) * (1.0 + (kMacro.g - 0.5) * 0.20 + (kFine.a - 0.5) * 0.10);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.034, 0.033, 0.033), kRubber * 0.80);
        // A groove lies in its own shade and holds rubber and dirt
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.22 + vec3(0.010, 0.009, 0.008), kRibShow * smoothstep(0.30, 0.95, kGroove * kGroove));
        diffuseColor.rgb *= 1.0 - 0.24 * vKerbKind.y * smoothstep(0.25, 0.60, kRibPx);
        // A sausage is one yellow roll: scraped to the concrete along its back, black where tyres have climbed it
        float kScrape = smoothstep(0.50, 0.66, kStroke * 0.62 + kSand.b * 0.38) * (1.0 - smoothstep(0.10, 0.34, abs(vKerbUv.y - 0.5)));
        vec3 kRoll = mix(vec3(0.78, 0.44, 0.022), vec3(0.34, 0.32, 0.29), 0.75 * kScrape) * (0.86 + 0.28 * kFine.a);
        kRoll = mix(kRoll, vec3(0.034, 0.033, 0.033), 0.55 * smoothstep(0.42, 0.62, texture2D(uKerbNoise, vec2(kAlong * 0.031, 0.61)).g) * kStroke * (1.0 - smoothstep(0.30, 0.75, vKerbUv.y)));
        diffuseColor.rgb = mix(diffuseColor.rgb, kRoll, kSausage);
        // Dust settles between the ridges and along the back
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.20, 0.165, 0.12), (1.0 - 0.6 * kSausage) * (0.22 * (1.0 - kTooth) * kTeethShow * kRaised + 0.20) * smoothstep(0.30, 0.70, kFine.g) + 0.22 * kBack * kMacro.b);
        // Phase-locked sawtooth flute trough mask (24 teeth per UV repeat) for wet pooling
        float kWet = clamp(max(uKerbWetness, uAtmoWetness), 0.0, 1.0);
        float kSawPhi = vKerbUv.x * 24.0 * 6.2831853;
        float kSawWave = 0.50 + 0.46 * sin(kSawPhi) - 0.10 * sin(2.0 * kSawPhi);
        float kFluteTrough = (1.0 - smoothstep(0.16, 0.56, kSawWave))
          * smoothstep(0.04, 0.14, vKerbUv.y) * (1.0 - smoothstep(0.68, 0.84, vKerbUv.y)) * kRaised;
        // Flutes break up reflections inside the same basins as the road.
        float kTroughPool = roadWaterDepth(kerbWp, 1.0) * (0.72 + 0.28 * kFluteTrough);
        // Wet darkening of porous concrete, painted bevels & standing water pooled inside fluted troughs
        diffuseColor.rgb *= mix(1.0, 0.58 - 0.10 * kMacro.r, kWet) * (1.0 - kTroughPool * 0.22);`,
      )
      // The picture of the slope: ridges for a kerb with teeth only, the ribs from their own shape
      .replace("#include <normal_fragment_maps>", THREE.ShaderChunk.normal_fragment_maps.replace("mapN.xy *= normalScale;", "mapN.xy *= normalScale * mix( 0.2, 1.0, kRaised );\n\tmapN.x += 0.42 * kRibShow * kGroove * sin( 6.2831853 * vKerbKind.z );"))
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        // Rubber shines a little, bare concrete not at all; water in the fluted troughs is a mirror
        roughnessFactor *= mix(0.72, 1.0, smoothstep(0.02, 0.22, dot(diffuseColor.rgb, vec3(0.333))));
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
      lampPoints: false,
      cloudShadows: true,
      dualCascade: true,
      aerialPerspective: true,
      cloudStrength: 0.62,
      farFadeStart: 145.0,
      farFadeEnd: 215.0,
    });
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${LAMP_WET_PARS}`)
      .replace("#include <opaque_fragment>", `${lampsOnWetPaving("kWet")}#include <opaque_fragment>`);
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

    // Legacy TRK1 v1 cross-section and shared UVs. The v2 profile uses
    // the same six vertices per ring, with its own banked geometry.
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
    const kerbKind = []; // per corner: what the shader has to draw on it, see vKerbKind

    const astroPos = [];
    const astroUv = [];
    const astroFade = [];
    const astroLift = [];
    const astroIdx = [];
    const A = 4; // 4-point terrain-hugging Astroturf cross-section with feathered outer edge

    // Version 3 has the kerbs of version 2 (road.c), and more on a living road
    const sampleV2 = track.bytes[4] >= 2 ? makeKerbSampler(track, kappa, pos, R, sampleExactTerrY) : null;
    const sampleLegacyKerb = (sA, frac, sign, sawAmp, wScale, hScale) => {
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
      kerbKind.push(1, 0, 0);
      for (let p = 0; p < P; p++) {
        kerbPos.push(ring[p].x, ring[p].y, ring[p].z);
        kerbUv.push(uVal, PROF_V[p]);
        kerbKind.push(1, 0, 0);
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

    // 18 sub-steps per 2.5 m station (~0.139 m) resolves 3 samples per 0.42 m sawtooth
    // tooth (6 teeth per 2.5 m sample), phase-locked to the TRK1 v2 profile in physics/src/road.c.
    const KERB_SUBDIV = 18;
    const ASTRO_SUBDIV = 4;
    const kerbTotalLen = Math.max(1, microSync.totalLen);
    const kerbCyclesLoop = Math.max(1, Math.floor(kerbTotalLen / 0.42 + 0.5));

    // Artificial turf behind a kerb, as wide as on a Grand Prix circuit: at both ends it runs out to a point against the
    // back of the kerb, before the kerb itself narrows. The physics has grass there and the grip of grass.
    const layTurf = ({ start, count, closed, sign, lip, width }) => { // lip(stations to the end) = where the back of the kerb is
      const first = Math.min(1.5, (count - 1) * 0.2), span = Math.min(4.5, (count - 1) * 0.5 - first), points = closed ? count * ASTRO_SUBDIV : count * ASTRO_SUBDIV - 1, base = astroPos.length / 3;
      const V = [0.0, 0.06, 0.28, 0.42], SHOW = [1.0, 1.0, 1.0, 0.0];
      for (let k = 0; k < points; k++) {
        const kf = k / ASTRO_SUBDIV, whole = Math.floor(kf), frac = kf - whole, s = ((start + whole) % n + n) % n, toEnd = Math.min(kf, count - 1 - kf);
        const raw = closed ? 1 : Math.min(1, Math.max(0, (toEnd - first) / Math.max(1, span)));
        const open = raw * (1.55 - 0.55 * raw), edge = lip(closed ? count : toEnd), wide = width * open;
        const lift = 0.014 * Math.min(1, raw * 12) - 0.025 * Math.max(0, 1 - raw * 12), lifts = [lift, lift + 0.002 * open, lift, -0.055], fade = Math.min(1, raw * 12);
        [Math.max(0.03, edge - 0.10), edge + Math.min(0.06, wide * 0.25), edge + wide * 0.90, edge + wide + 0.06 * (0.2 + 0.8 * open)].forEach((d, q) => {
          const p = sampleShoulderFrac(s, frac, sign, d, 0.85);
          astroPos.push(p.x, p.terrY + lifts[q], p.z);
          astroUv.push((start + kf) * 0.45, V[q]);
          astroFade.push(SHOW[q] * fade);
          astroLift.push(lifts[q]);
        });
      }
      for (let k = 0; k < (closed ? points : points - 1); k++) for (let q = 0; q < A - 1; q++) {
        const a0 = base + k * A + q, b0 = base + ((k + 1) % points) * A + q;
        if (sign > 0) astroIdx.push(a0, b0, a0 + 1, b0, b0 + 1, a0 + 1); else astroIdx.push(a0, a0 + 1, b0, b0, a0 + 1, b0 + 1);
      }
    };

    // Run by run, both sides of each: the kerbs in view then lie close together in the list of triangles
    for (const run of runs) {
      for (const sign of [-1, 1]) {
        // Add 2 lead-in and 2 lead-out stations (~5 m) on open runs.
        const pad = run.closed ? 0 : 2;
        const totalStations = run.len + pad * 2;
        const rampSpan = Math.min(2.8, (totalStations - 1) * 0.45);

        // 1. Sculpted 0.42 m sawtooth kerb mesh
        const kerbSegs = run.closed ? totalStations * KERB_SUBDIV : (totalStations - 1) * KERB_SUBDIV;
        const kerbPts = kerbSegs + 1;
        const rings = [];
        const uVals = [];
        const humps = []; // the sausage on the back of this kerb, ring by ring: null where there is none
        const kinds = fileKerbs?.[sign > 0 ? 0 : 1];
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

          let ramp = 1.0, hScale = 1.0;
          if (!run.closed) {
            const dEnd = Math.min(kFloat, totalStations - 1 - kFloat);
            // Each v2 run has two padding stations. Finish the width taper
            // in the first, before curvature can start raising the kerb.
            ramp = sampleV2 ? smooth01(dEnd) : smooth01(dEnd / Math.max(1, rampSpan));
            // Full height within 2 m: a long shallow end sinks into the setts tooth by tooth and looks torn
            hScale = smooth01(dEnd / Math.min(0.8, rampSpan));
          }
          const wScale = 0.04 + 0.96 * Math.pow(ramp, 0.78);

          // Phase-locked to the TRK1 v2 profile and to the kerb picture (red, white, red, white = 24 teeth)
          const toothCycles = kerbCyclesLoop * (sUnwrapped / kerbTotalLen);
          const sawPhi = (toothCycles % 1) * Math.PI * 2;
          const sawNorm = 0.50 + 0.46 * Math.sin(sawPhi) - 0.10 * Math.sin(2 * sawPhi);
          const saw = 0.020 * sawNorm;
          const uCoord = toothCycles / 24;

          rings.push(sampleV2 ? sampleV2(sA, frac, sign, saw, wScale)
            : sampleLegacyKerb(sA, frac, sign, saw, wScale, hScale));
          uVals.push(uCoord);
          const share = kinds && sampleV2 ? kerbShare(kinds, sA, frac, 3) : 0;
          humps.push(share > 0 ? sampleV2.hump(sA, frac, sign, saw, share) : null);
        }

        // Emit kerb strip with continuous shared rings along each run
        const kBase = kerbPos.length / 3;
        for (let k = 0; k < kerbPts; k++) {
          const ring = rings[k];
          const u = uVals[k];
          for (let p = 0; p < P; p++) {
            kerbPos.push(ring[p].x, ring[p].y, ring[p].z);
            kerbUv.push(u, PROF_V[p]);
            kerbKind.push(1, 0, 0);
          }
        }
        humps.forEach((ring, k) => {
          if (!ring) return;
          const H = ring.length, a = kerbPos.length / 3;
          ring.forEach((q, p) => { kerbPos.push(q.x, q.y, q.z); kerbUv.push(uVals[k], p / (H - 1)); kerbKind.push(-1, 0, 0); });
          if (!humps[k + 1]) return;
          for (let p = 0; p < H - 1; p++) {
            const a0 = a + p, a1 = a0 + 1, b0 = a0 + H, b1 = a1 + H;
            if (sign > 0) kerbIdx.push(a0, b0, a1, b0, b1, a1); else kerbIdx.push(a0, a1, b0, b0, a1, b1);
          }
        });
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

        // 2. The green mat tucked under its outer lip
        layTurf({ start: run.start - pad, count: totalStations, closed: run.closed, sign, lip: (end) => PROF_D[4] * (run.closed ? 1 : 0.04 + 0.96 * smooth01(sampleV2 ? end : end / Math.max(1, rampSpan)) ** 0.78), width: 1.0 });
      }
    }

    // The painted ones go into the same mesh: no draw call more
    // On a living road they keep their width to the end and sink into the ground over the last 2.5 m: so the wheel feels them
    const PAINT_SUB = fileKerbs ? 4 : 2, PROFILE = fileKerbs ? SLAB_ROWS : PAINT_ROWS, PR = PROFILE.length, paintWidth = (end) => fileKerbs ? 1 : 0.12 + 0.88 * smooth01(end / 3);
    for (const run of painted) {
      const { sign } = run, kinds = fileKerbs?.[sign > 0 ? 0 : 1], more = fileKerbs ? 1 : 0, start = (run.start - more + n) % n, len = run.len + 2 * more;
      if (track.ext?.character !== "street") layTurf({ start: run.start, count: run.len, closed: false, sign, lip: (end) => 1.08 * paintWidth(end), width: 0.92 }); // a town has setts there
      const count = (len - 1) * PAINT_SUB + 1, base = kerbPos.length / 3;
      let along = 0, before = 0, first = 0;
      for (let k = 0; k < count; k++) {
        const kf = k / PAINT_SUB, whole = Math.floor(kf), frac = kf - whole, s = (start + whole) % n, s0 = microSync.sCum[s];
        const here = s0 + frac * (microSync.sCum[s + 1] - s0);
        if (k === 0) { along = here; first = Math.floor(here / RIB_PERIOD); } else along += here - before < -kerbTotalLen / 2 ? here - before + kerbTotalLen : here - before;
        before = here;
        const wide = paintWidth(Math.min(kf, len - 1 - kf)), u = kerbCyclesLoop * (along / kerbTotalLen) / 24;
        for (const [d, h, v, stands = 1] of PROFILE) {
          const p = sampleShoulderFrac(s, frac, sign, d <= 0.07 ? d : d * wide, d < 0 ? 0.35 : 0.85), ground = d < 0 ? p.roadY : fileKerbs ? Math.max(p.terrY, p.roadY - SHOULDER_FALL * d) : Math.max(p.terrY, p.roadY * (1 - 0.5 * d) + p.terrY * 0.5 * d);
          const share = kinds ? stands * kerbShare(kinds, s, frac, 0, 2) : 1; // how far it has come out of the ground
          kerbPos.push(p.x, kinds ? p.terrY + (ground + h - p.terrY) * share - 0.012 * (1 - share) ** 4 : ground + h, p.z);
          kerbUv.push(u, v);
          if (kinds) kerbKind.push(0, kerbShare(kinds, s, frac, 2), along / RIB_PERIOD - first); else kerbKind.push(1, 0, 0);
        }
        if (k === 0) continue;
        for (let p = 0; p < PR - 1; p++) {
          const b0 = base + k * PR + p, a0 = b0 - PR, a1 = a0 + 1, b1 = b0 + 1;
          if (sign > 0) kerbIdx.push(a0, b0, a1, b0, b1, a1); else kerbIdx.push(a0, a1, b0, b0, a1, b1);
        }
      }
    }

    if (kerbPos.length) {
      const kg = new THREE.BufferGeometry();
      kg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(kerbPos), 3));
      kg.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(kerbUv), 2));
      kg.setAttribute("aKerb", new THREE.BufferAttribute(new Float32Array(kerbKind), 3));
      kg.setIndex(kerbIdx);
      kg.computeVertexNormals();
      const km = new THREE.Mesh(kg, kerbMat);
      km.name = "Kerbs";
      km.receiveShadow = true;
      group.add(cullIndexedLoop(km, 4 * KERB_SUBDIV * 2 * (P - 1)));
    }

    if (astroPos.length) {
      const ag = new THREE.BufferGeometry();
      ag.setAttribute("position", new THREE.BufferAttribute(new Float32Array(astroPos), 3));
      ag.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(astroUv), 2));
      ag.setAttribute("aFade", new THREE.BufferAttribute(new Float32Array(astroFade), 1));
      ag.setIndex(astroIdx);
      // Visual tyre pickup reads these same triangles. The skirt still
      // has a nonzero fade where it disappears under the verge.
      track.astroTurf = { xyz: ag.attributes.position.array, index: ag.index.array,
        fade: ag.attributes.aFade.array, lift: new Float32Array(astroLift) };
      ag.computeVertexNormals();
      astroMat = new THREE.MeshStandardMaterial({
        color: 0xd0dec8,
        normalMap: turfNorm,
        normalScale: new THREE.Vector2(0.3, 0.3),
        roughness: 0.92,
        metalness: 0.0,
        envMapIntensity: 0.36,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2, // over the stones of a gravel bed that begins under its rim
        polygonOffsetUnits: -4,
        side: THREE.DoubleSide,
        forceSinglePass: true,
      });
      // Feather outer & tapered Astroturf margins organically into surrounding mowed turf
      astroMat.customProgramCacheKey = () => "ApexTurfMat_6";
      astroMat.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nattribute float aFade;\nvarying float vAstroFade;\nvarying vec2 vMat;")
          .replace("#include <begin_vertex>", "#include <begin_vertex>\nvAstroFade = aFade;\nvMat = uv;");
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", `#include <common>
varying float vAstroFade;
varying vec2 vMat; // stations along the kerb x 0.45, 0..0.42 across
float matHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float matSpots(vec2 p) { vec2 i = floor(p), f = fract(p); f *= f * (3.0 - 2.0 * f); return mix(mix(matHash(i), matHash(i + vec2(1.0, 0.0)), f.x), mix(matHash(i + vec2(0.0, 1.0)), matHash(i + vec2(1.0)), f.x), f.y); }`)
          .replace(
            "#include <map_fragment>",
            `
            // One green for every mat of the circuit
            diffuseColor.rgb = vec3(${surfaceLook("artificial-turf").colour.map((v) => v.toFixed(3)).join(", ")});
            // Trodden and driven over: faded in places, dusty where stones and soil are thrown on it
            vec2 matAt = vAtmoWorldPos.xz; float matWorn = 0.6 * matSpots(matAt * 0.45) + 0.4 * matSpots(matAt * 1.9 + 7.0);
            float matM = vMat.x * 5.56, matPx = max(fwidth(matAt.x), fwidth(matAt.y)), matFine = (matSpots(matAt * 9.0) - 0.5) * (1.0 - smoothstep(0.03, 0.12, matPx)) + 1.3 * (matSpots(vec2(matM * 26.0, vMat.y * 190.0)) - 0.5) * (1.0 - smoothstep(0.012, 0.04, matPx));
            diffuseColor.rgb = mix(diffuseColor.rgb * (0.80 + 0.32 * matWorn + 0.40 * matFine), vec3(0.120, 0.128, 0.070), 0.26 * smoothstep(0.50, 0.84, matWorn));
            // It comes off a roll four metres wide: from piece to piece another green, and a joint where two meet
            float matRoll = matM / 4.0, matPiece = floor(matRoll), matJoint = min(fract(matRoll), 1.0 - fract(matRoll)) * 4.0;
            diffuseColor.rgb *= (0.93 + 0.14 * matHash(vec2(matPiece, 3.7))) * (1.0 - 0.45 * (1.0 - smoothstep(0.012, 0.022 + 0.5 * matPx, matJoint)) * 0.022 / (0.022 + 0.5 * matPx));
            // Wheels that ran wide have left two dark tracks here and there, and stones and soil gather along both rims
            float matTyre = 1.0 - smoothstep(0.022, 0.040 + fwidth(vMat.y), abs(vMat.y - 0.10 - 0.16 * matSpots(vec2(matM * 0.045, 2.0))));
            diffuseColor.rgb *= 1.0 - 0.42 * matTyre * smoothstep(0.52, 0.72, matSpots(vec2(matM * 0.07, 9.0)));
            float matRim = max(1.0 - smoothstep(0.03, 0.085, vMat.y), smoothstep(0.225, 0.285, vMat.y));
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.110, 0.092, 0.062), 0.66 * matRim * smoothstep(0.42, 0.62, matSpots(matAt * 1.3 + 3.0) * 0.35 + matSpots(matAt * 7.0) * 0.35 + matSpots(matAt * 23.0) * 0.30));
            // cut off before its skirt dips into the ground
            diffuseColor.a *= clamp((vAstroFade - 0.90) / max(fwidth(vAstroFade), 0.02) + 0.5, 0.0, 1.0);`,
          );
        applyWorldAtmosphere?.(shader, {
          lampPoints: false,
          cloudShadows: true,
          dualCascade: true,
          aerialPerspective: true,
          cloudStrength: 0.62,
          farFadeStart: 145.0,
          farFadeEnd: 215.0,
        });
      };
      const am = new THREE.Mesh(ag, astroMat);
      am.name = "Astroturf";
      am.renderOrder = 3.1; // over the edge of the road and its soil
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
    const lateral = new Float32Array(pAttr.count);
    for (let k = 0; k < pAttr.count; k++) {
      const x = pAttr.getX(k);
      const f = Math.max(-1, Math.min(1, x / Math.max(0.5, halfRoadW)));
      lateral[k] = f;
      pAttr.setY(k, roadH(f) + lift);
    }
    g.setAttribute("aRoadFraction", new THREE.BufferAttribute(lateral, 1));
    g.computeVertexNormals();
    return g;
  };

  yield 0.94;
  // ---- Checkered Start/Finish Line + Staggered Grid Boxes + Sector Strips
  let startMat = null;
  let gridMat = null;
  {
    const c0 = v3(track.center[0]), u0 = v3(track.up[0]).normalize(), t0 = v3(track.tangent[0]).normalize();
    const s0 = new THREE.Vector3().crossVectors(u0, t0).normalize();
    const basis0 = new THREE.Matrix4().makeBasis(s0, u0, t0);
    const q0 = new THREE.Quaternion().setFromRotationMatrix(basis0);

    const startGeo = buildCrownedStripGeo(track.width[0] - 0.44, CHECKER_LENGTH, track.width[0] * 0.5, 0.008);
    startMat = new THREE.MeshStandardMaterial({
      map: checkerTexture(),
      roughness: 0.62,
      metalness: 0.0,
      envMapIntensity: 0.45,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    startMat.customProgramCacheKey = () => "ApexWetRoadMarking2026_v3";
    startMat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere?.(shader, {
        lampPoints: false,
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        cloudStrength: 0.58,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      });
      applyWetRoadMarkingShader(shader);
    };
    const startMesh = new THREE.Mesh(startGeo, startMat);
    startMesh.position.copy(c0);
    startMesh.quaternion.copy(q0);
    startMesh.renderOrder = 4;
    startMesh.receiveShadow = true;
    group.add(startMesh);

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
      forceSinglePass: true,
    });
    gridMat.customProgramCacheKey = () => "ApexWetRoadMarking2026_v3";
    gridMat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere?.(shader, {
        lampPoints: false,
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        cloudStrength: 0.58,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      });
      applyWetRoadMarkingShader(shader);
    };
    installGridPaint(group, track, startMesh, gridMat);
  }

  // ---- Realistic Dark Inlaid Timing-Loop Tarmac Strips at Checkpoints (zero neon cyan glow)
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
      forceSinglePass: true,
    });
    secMat.customProgramCacheKey = () => "ApexWetRoadMarking2026_v3";
    secMat.onBeforeCompile = (shader) => {
      applyWorldAtmosphere?.(shader, {
        lampPoints: false,
        cloudShadows: true,
        dualCascade: true,
        aerialPerspective: true,
        cloudStrength: 0.58,
        farFadeStart: 145.0,
        farFadeEnd: 215.0,
      });
      applyWetRoadMarkingShader(shader);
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
  // A dry post-shower lighting preset can darken stone without adding water.
  group.userData.updateSurface = (wetness, timeSec = 0, damp = 0) => {
    const rain = Math.min(1, Math.max(0, wetness || 0));
    const w = Math.min(1, Math.max(rain, damp || 0));
    asphaltUniforms.uRoadRain.value = rain;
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
    edgeMat.userData.wet(w);
    for (const mat of [marksMat, tramMat]) {
      if (!mat) continue;
      mat.roughness = 0.74 - 0.60 * w;
      mat.envMapIntensity = 0.45 + 1.05 * w;
      mat.color.setScalar(1 - 0.45 * w);
    }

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
// 2026 Broadcast-Style Minimap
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
    // Letters 12 pixels high on the screen, however large the map is shown
    this._textSize = Math.round(Math.min(20, Math.max(13, (12.2 * 220) / (canvas.clientWidth || 142))));
    this._numberSize = Math.round(this._textSize * 1.55);
    this._numberFont = `700 ${this._numberSize}px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace`;
    this._turnNumbers = [];
    this._kx = canvas.width / this.w; // the map is square
    document.fonts?.addEventListener?.("loadingdone", () => { for (const t of this._turnNumbers) t.sheet = null; });
    this.ctx.setTransform(this._kx, 0, 0, canvas.height / this.h, 0, 0);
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

    // 3. Main 3-layer crisp broadcast track stroke: outer halo -> dark tarmac body -> clean racing line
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

    // 4. Checkered Start/Finish tick perpendicular to circuit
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

    // 5. The places of the turn numbers, outside each corner. draw() shows only that of the next turn, large enough to
    // read at a glance; the turn picker has them all.
    this._turnNumbers = [];
    const corners = Array.isArray(this.track?.corners) && this.track.corners.length
      ? this.track.corners
      : this._corners;
    if (corners && corners.length && n >= 4) {
      const size = this._numberSize;

      const stride = Math.max(1, Math.floor(n / 180));
      const minTrackClearSq = (size * 0.62) ** 2;
      // Room round a number: 1 or more is free, less touches the road or a mark, -1 is outside the map
      const room = (lx, ly) => {
        if (lx < size * 0.68 || lx > this.w - size * 0.68 || ly < size * 0.55 || ly > this.h - size * 0.55) return -1;
        let free = 1;
        for (let p = 0; p < placedLabels.length; p++) {
          const pl = placedLabels[p];
          free = Math.min(free, Math.hypot(lx - pl[0], ly - pl[1]) / pl[2]);
        }
        let near = Infinity;
        for (let i = 0; i < n; i += stride) near = Math.min(near, (lx - pts[i][0]) ** 2 + (ly - pts[i][1]) ** 2);
        return Math.min(free, Math.sqrt(near / minTrackClearSq));
      };

      const angleCandidates = [0, 0.45, -0.45, 0.92, -0.92, Math.PI, 1.5, -1.5, 2.3, -2.3];
      const radCandidates = [size * 0.95, size * 1.25, size * 0.75, size * 1.6, size * 2];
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

        let bestX = NaN, bestY = NaN, best = -1;
        for (let r = 0; r < radCandidates.length && best < 1; r++) {
          const rad = radCandidates[r];
          for (let a = 0; a < angleCandidates.length; a++) {
            const ang = angleCandidates[a];
            const cs = Math.cos(ang), sn = Math.sin(ang);
            const lx = pApex[0] + (ox * cs - oy * sn) * rad;
            const ly = pApex[1] + (ox * sn + oy * cs) * rad;
            const free = room(lx, ly);
            if (free > best) { bestX = lx; bestY = ly; best = free; }
            if (best >= 1) break;
          }
        }
        if (!Number.isFinite(bestX)) continue;
        this._turnNumbers.push({ label: String(c.label || ci + 1).replace(/^T/, ""), x: bestX, y: bestY, at: idx / n, free: best });
      }
      this._turnNumbers.sort((a, b) => a.at - b.at);
    }
  }

  /** Letters with an outline are the dearest thing on the map, so each number is drawn once, on the same pixels. */
  _bakeNumber(number) {
    const k = this._kx, half = this._numberSize * (0.7 + 0.35 * number.label.length), c = document.createElement("canvas"), ctx = c.getContext("2d", { willReadFrequently: true });
    number.left = Math.floor((number.x - half) * k); number.top = Math.floor((number.y - this._numberSize) * k);
    c.width = Math.ceil(half * 2 * k) + 1; c.height = Math.ceil(this._numberSize * 2 * k) + 1;
    ctx.setTransform(k, 0, 0, k, -number.left, -number.top);
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.font = this._numberFont;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.strokeStyle = "rgba(4, 8, 15, 0.92)";
    ctx.lineWidth = this._numberSize * 0.26;
    ctx.strokeText(number.label, number.x, number.y);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(number.label, number.x, number.y);
    return (number.sheet = c);
  }

  /** The number of the turn that comes next, for a place on the lap from 0 to 1. A turn is over just after its apex. */
  nextNumber(progress) {
    const list = this._turnNumbers;
    if (!Number.isFinite(progress) || !list.length) return null;
    for (let i = 0; i < list.length; i++) if (list[i].at + 0.004 > progress) return list[i];
    return list[0];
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

    // Active flashing amber yellow-flag sector/arc overlay (zero per-frame allocations)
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
      const size = this._textSize, txLbl = rx > this.w * 0.7 ? rx - size * 1.4 : rx + size * 1.4;
      const tyLbl = ry < size * 1.5 ? ry + size * 0.8 : ry - size * 0.6;
      ctx.font = `700 ${size}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.strokeStyle = "rgba(4, 8, 15, 0.92)";
      ctx.lineWidth = 2.4;
      ctx.strokeText("PIT", txLbl, tyLbl);
      ctx.fillStyle = "#24e8ff";
      ctx.fillText("PIT", txLbl, tyLbl);
      ctx.restore();
    }

    const number = this.nextNumber(extras?.progress);
    if (number) {
      const k = this._kx, sheet = number.sheet ?? this._bakeNumber(number);
      ctx.drawImage(sheet, number.left / k, number.top / k, sheet.width / k, sheet.height / k);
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
