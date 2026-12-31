// Loose and bound stone seen from near: the chippings of the road and the gravel of the run-off beds, drawn once while loading.
import * as THREE from "../vendor/three.module.js";
import { applyWorldAtmosphere, WORLD_ATMO } from "./lighting.js";
import { surfaceLook } from "./surface-looks.js";
import { tracksideTexture } from "./trackside-tex.js";

export const STONE_TILE = 0.64; // metres one tile covers

/**
 * Chippings of 5 to 11 mm pressed into bitumen, tileable. RGBA8: brightness (128 = the colour of the road), slope along
 * x and y (128 = flat), warm (above 128) or cold stone. The mean of the first channel is 128: from afar the tile vanishes.
 */
export function stoneTile(N = 512, seed = 77) {
  const G = Math.round((STONE_TILE * 1000) / 7.4), size = N / G, count = G * G;
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);
  const px = new Float32Array(count), py = new Float32Array(count), big = new Float32Array(count), tone = new Float32Array(count), warm = new Float32Array(count), top = new Float32Array(count), sx = new Float32Array(count), sy = new Float32Array(count);
  for (let c = 0; c < count; c++) {
    px[c] = ((c % G) + 0.5 + (rnd() - 0.5) * 0.92) * size; py[c] = (Math.floor(c / G) + 0.5 + (rnd() - 0.5) * 0.92) * size;
    big[c] = (rnd() - 0.35) * 0.55 * size;
    const kind = rnd(), v = rnd();
    // dark basalt, grey, pale quartz and granite, brown; what is left is bare bitumen between them
    if (kind < 0.30) { tone[c] = 0.58 + 0.22 * v; warm[c] = -0.10; top[c] = 1; }
    else if (kind < 0.62) { tone[c] = 0.92 + 0.30 * v; warm[c] = 0.06 * (rnd() - 0.5); top[c] = 1; }
    else if (kind < 0.76) { tone[c] = 1.42 + 0.62 * v * v; warm[c] = 0.10 * (rnd() - 0.3); top[c] = 1; }
    else if (kind < 0.85) { tone[c] = 0.95 + 0.35 * v; warm[c] = 0.30 + 0.25 * v; top[c] = 1; }
    else { tone[c] = 0.52 + 0.14 * v; top[c] = 0; }
    top[c] *= 0.6 + 0.4 * rnd(); sx[c] = (rnd() - 0.5) * 0.34; sy[c] = (rnd() - 0.5) * 0.34;
  }
  const height = new Float32Array(N * N), shade = new Float32Array(N * N), hue = new Float32Array(N * N), out = new Uint8Array(N * N * 4);
  let sum = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const gx = Math.floor((x + 0.5) / size), gy = Math.floor((y + 0.5) / size);
    let one = 1e9, two = 1e9, at = 0, dx1 = 0, dy1 = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const cx = gx + i, cy = gy + j, wx = ((cx % G) + G) % G, wy = ((cy % G) + G) % G, c = wy * G + wx;
      const dx = x + 0.5 - (px[c] + (cx - wx) * size), dy = y + 0.5 - (py[c] + (cy - wy) * size), d = Math.sqrt(dx * dx + dy * dy) - big[c];
      if (d < one) { two = one; one = d; at = c; dx1 = dx; dy1 = dy; } else if (d < two) two = d;
    }
    const edge = Math.min(1, Math.max(0, (two - one) * 0.42 - 0.10)), in1 = edge * edge * (3 - 2 * edge), k = y * N + x, sand = rnd();
    const stone = top[at] > 0 ? in1 : 0;
    height[k] = stone * (0.95 * top[at] + (sx[at] * dx1 + sy[at] * dy1) * 0.5) + sand * (0.30 - 0.22 * stone);
    shade[k] = (0.56 + 0.26 * sand) * (1 - stone) + tone[at] * (0.94 + 0.12 * sand) * stone;
    hue[k] = warm[at] * stone;
    sum += shade[k];
  }
  const even = (N * N) / sum, byte = (v) => Math.max(0, Math.min(255, Math.round(v)));
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const k = y * N + x, l = y * N + ((x + N - 1) % N), r = y * N + ((x + 1) % N), d = ((y + N - 1) % N) * N + x, u = ((y + 1) % N) * N + x;
    out[k * 4] = byte(shade[k] * even * 128); out[k * 4 + 1] = byte(128 + (height[r] - height[l]) * 63); out[k * 4 + 2] = byte(128 + (height[u] - height[d]) * 63); out[k * 4 + 3] = byte(128 + hue[k] * 127);
  }
  return out;
}

let tile = null;
export function stoneTexture() {
  if (tile) return tile;
  tile = new THREE.DataTexture(stoneTile(), 512, 512, THREE.RGBAFormat);
  tile.name = "road stones";
  tile.wrapS = tile.wrapT = THREE.RepeatWrapping;
  tile.magFilter = THREE.LinearFilter; tile.minFilter = THREE.LinearMipmapLinearFilter;
  tile.generateMipmaps = true; tile.anisotropy = 16; tile.needsUpdate = true;
  return tile;
}

/** Needs uniform sampler2D uStoneMap, the two turned axes and vWorldPos; declares stoneTone, stoneWarm and stoneSlope (world x, z). */
export const STONE_GLSL = /* glsl */ `
float stoneTone = 1.0, stoneWarm = 0.0;
vec2 stoneSlope = vec2( 0.0 );
vec2 stoneDx = dFdx( apexWp ), stoneDy = dFdy( apexWp );
if ( apexViewDist < 34.0 ) {
  // Two turned copies take turns in patches: no tile shows
  const float stoneA = 1.0 / ${STONE_TILE.toFixed(2)}, stoneB = 0.87 / ${STONE_TILE.toFixed(2)};
  vec4 stA = textureGrad( uStoneMap, APEX_ROT_A * apexWp * stoneA, APEX_ROT_A * stoneDx * stoneA, APEX_ROT_A * stoneDy * stoneA );
  vec4 stB = textureGrad( uStoneMap, APEX_ROT_B * apexWp * stoneB + 0.37, APEX_ROT_B * stoneDx * stoneB, APEX_ROT_B * stoneDy * stoneB );
  float stMix = smoothstep( 0.44, 0.56, apexFine.r ), stKeep = 1.0 - smoothstep( 22.0, 34.0, apexViewDist );
  stoneTone = mix( 1.0, mix( stA.r, stB.r, stMix ) * 1.9922, stKeep );
  stoneWarm = ( mix( stA.a, stB.a, stMix ) - 0.502 ) * stKeep;
  stoneSlope = ( mix( ( stA.gb - 0.502 ) * APEX_ROT_A, ( stB.gb - 0.502 ) * APEX_ROT_B, stMix ) ) * 2.0 * stKeep;
}
`;

export const PEBBLE_TILE = 1.0; // metres
/**
 * Washed river gravel, 5 to 16 mm, round and of every grey and tan, tileable. RGBA8 as above, but
 * the alpha channel holds the height (0 = the gap between the stones): a thin scatter keeps the highest stones first.
 */
export function pebbleTile(N = 512, seed = 41) {
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 4294967296);
  const height = new Float32Array(N * N), shade = new Float32Array(N * N).fill(0.42), out = new Uint8Array(N * N * 4), mask = N - 1;
  // Three layers, the largest stones last: they lie on top where rakes and wheels leave them
  for (const [count, small, large, lift] of [[15000, 1.2, 1.9, 0], [6500, 1.8, 2.9, 0.35], [1500, 2.8, 4.2, 0.8]]) {
    for (let k = 0; k < count; k++) {
      const cx = rnd() * N, cy = rnd() * N, r = small + (large - small) * rnd(), flat = 0.66 + 0.34 * rnd(), turn = rnd() * Math.PI, c = Math.cos(turn), z = Math.sin(turn), v = rnd(), kind = rnd();
      const tone = kind < 0.24 ? 0.55 + 0.25 * v : kind < 0.80 ? 0.86 + 0.34 * v : 1.30 + 0.38 * v, reach = Math.ceil(r);
      for (let j = -reach; j <= reach; j++) for (let i = -reach; i <= reach; i++) {
        const x = Math.floor(cx) + i, y = Math.floor(cy) + j, dx = x + 0.5 - cx, dy = y + 0.5 - cy, a = (dx * c + dy * z) / r, b = (dy * c - dx * z) / (r * flat), d = a * a + b * b;
        if (d >= 1) continue;
        const q = (y & mask) * N + (x & mask), h = lift + Math.sqrt(1 - d) * r * 0.5;
        if (h <= height[q]) continue;
        height[q] = h; shade[q] = tone * (0.66 + 0.34 * Math.sqrt(1 - d)) * (0.95 + 0.1 * rnd());
      }
    }
  }
  let sum = 0;
  for (let k = 0; k < N * N; k++) sum += shade[k];
  const even = (N * N) / sum, byte = (v) => Math.max(0, Math.min(255, Math.round(v)));
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const k = y * N + x, l = y * N + ((x + N - 1) & mask), r = y * N + ((x + 1) & mask), d = ((y + N - 1) & mask) * N + x, u = ((y + 1) & mask) * N + x;
    out[k * 4] = byte(shade[k] * even * 128); out[k * 4 + 1] = byte(128 + (height[r] - height[l]) * 52); out[k * 4 + 2] = byte(128 + (height[u] - height[d]) * 52); out[k * 4 + 3] = byte(height[k] * 88);
  }
  return out;
}

/** Gravel of a run-off bed. uv = metres along and across; aBed = [metres inside the edge (negative: stones spilled over it), number of the bed]. */
export function gravelMaterial(dry) {
  const tile = new THREE.DataTexture(pebbleTile(), 512, 512, THREE.RGBAFormat);
  tile.name = "gravel"; tile.wrapS = tile.wrapT = THREE.RepeatWrapping; tile.magFilter = THREE.LinearFilter; tile.minFilter = THREE.LinearMipmapLinearFilter;
  tile.generateMipmaps = true; tile.anisotropy = 12; tile.needsUpdate = true;
  // Warm river stones; those of the desert have bleached in the sun
  const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(...surfaceLook("gravel").colour.map((v, i) => v * (dry ? [1.12, 1.14, 1.16][i] : 1))), roughness: 0.94, metalness: 0, envMapIntensity: 0.42, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, side: THREE.DoubleSide });
  mat.customProgramCacheKey = () => "TracksideGravel_6";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPebbles = { value: tile };
    shader.uniforms.uGravelWet = WORLD_ATMO.uWetness;
    shader.uniforms.uGravelNoise = { value: tracksideTexture("zinc") };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 aBed;\nvarying vec4 vBed;\nvarying vec3 vBedAt;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBed = vec4( uv, aBed );\nvBedAt = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uPebbles;\nuniform sampler2D uGravelNoise;\nuniform float uGravelWet;\nvarying vec4 vBed;\nvarying vec3 vBedAt;")
      .replace("#include <color_fragment>", /* glsl */ `#include <color_fragment>
        vec2 gAt = vBedAt.xz;
        const mat2 gTurn = mat2( 0.743, -0.669, 0.669, 0.743 );
        vec4 gOne = texture2D( uPebbles, gAt * ${(1 / PEBBLE_TILE).toFixed(2)} ), gTwo = texture2D( uPebbles, gTurn * gAt * 0.81 + 0.31 );
        vec4 gBig = texture2D( uGravelNoise, gAt * 0.071 ), gSoft = texture2D( uGravelNoise, gAt.yx * 0.37 + 0.2 );
        float gPick = smoothstep( 0.42, 0.58, gBig.g * 0.5 + gSoft.r * 0.5 + 0.14 );
        vec4 gStone = mix( gOne, gTwo, gPick );
        vec2 gTilt = mix( gOne.gb - 0.502, ( gTwo.gb - 0.502 ) * gTurn, gPick ) * 2.0;
        // The bed ends in a clear border, with single stones scattered beyond it
        float gPx = max( fwidth( gAt.x ), fwidth( gAt.y ) ), gIn = vBed.z + ( gBig.g - 0.38 ) * 0.30 + ( gSoft.g - 0.38 ) * 0.22;
        // Here and there coarser stones, three times the size, half sunk into the rest
        vec4 gBoul = texture2D( uPebbles, ( gAt * gTurn ).yx * 0.29 + 0.63 );
        float gCoarse = smoothstep( 0.60, 0.72, gBoul.a ) * smoothstep( 0.40, 0.62, gSoft.b * 0.55 + gBig.r * 0.45 + 0.05 );
        gStone.r = mix( gStone.r, gBoul.r * 1.06, gCoarse ); gTilt = mix( gTilt, ( gBoul.gb - 0.502 ) * 2.0, gCoarse );
        float gCover = smoothstep( -0.42, 0.12, gIn ), gHigh = mix( gStone.a, 0.5, smoothstep( 0.004, 0.02, gPx ) );
        if ( gHigh < 1.0 - gCover || gCover < 0.02 ) discard;
        // Rake: shallow lines along the road, gone where wheels have ploughed through
        // The number of the bed is the same at every corner, but not to the last digit in between: the hash below would make
        // ruts and prints come and go with every millimetre the camera moves
        float gBed = floor( vBed.w + 0.5 );
        float gCross = vBed.y + 0.09 * ( gSoft.g - 0.4 ) + 0.16 * ( gBig.b - 0.4 ), gRun = vBed.x / 41.0 + gBed * 0.37, gLeg = floor( gRun );
        float gDrift = fract( sin( gLeg * 91.7 + gBed * 17.3 ) * 437.5 ), gPath = vBed.y - 1.2 - 5.0 * gDrift - ( fract( gRun ) - 0.5 ) * 9.0 * ( gDrift - 0.35 );
        float gWheel = abs( abs( gPath ) - 0.80 ), gRut = exp( - gWheel * gWheel / 0.022 ) * step( 0.42, gDrift ), gLip = exp( - ( gWheel - 0.24 ) * ( gWheel - 0.24 ) / 0.006 ) * step( 0.42, gDrift );
        // Somebody walked here: prints one step apart, left and right of a wandering path
        float gWay = vBed.y - 2.6 - 3.6 * fract( gDrift * 7.31 ) - 0.9 * sin( vBed.x * 0.19 + gBed ), gStep = vBed.x / 0.74, gFoot = floor( gStep ), gSide = mod( gFoot, 2.0 ) * 2.0 - 1.0;
        vec2 gSole = vec2( ( fract( gStep ) - 0.5 ) * 0.74 / 0.17, ( gWay - gSide * 0.13 - 0.05 * sin( gFoot * 5.3 ) ) / 0.085 );
        float gPrint = ( 1.0 - smoothstep( 0.55, 1.25, length( gSole ) ) ) * step( 0.36, fract( gDrift * 3.7 ) ) * ( 1.0 - smoothstep( 0.03, 0.10, gPx ) );
        float gFlat = ( 1.0 - gRut ) * ( 1.0 - gPrint ) * smoothstep( 0.2, 0.7, gIn ), gFine = ( 1.0 - smoothstep( 0.012, 0.05, fwidth( gCross ) ) ) * smoothstep( 0.30, 0.62, gBig.r * 0.6 + gSoft.b * 0.4 + 0.06 );
        float gRake = sin( gCross * 62.0 ) * gFine * gFlat, gSwell = sin( gCross * 8.3 + 2.4 * gBig.b + 0.9 * sin( vBed.x * 0.11 ) ) * gFlat;
        // The furrows of the harrow, half a metre apart: what a long lens still sees of the raking
        float gFurrowShow = ( 1.0 - smoothstep( 0.10, 0.34, fwidth( gCross ) ) ) * gFlat * ( 0.55 + 0.45 * smoothstep( 0.30, 0.60, gBig.b ) ), gFurrow = sin( gCross * 11.5 ) * gFurrowShow;
        float gLight = gStone.r * 1.9922; gLight = gLight * mix( 1.0, gLight, 0.55 );
        diffuseColor.rgb *= gLight * ( 1.0 + vec3( 0.13, 0.0, -0.17 ) * ( gStone.r * 2.0 - 0.95 + ( gSoft.b - 0.4 ) * 1.8 ) );
        // Fine dust and damp gather in the hollows, the ridges are washed pale
        float gTone = 0.62 + 0.62 * gBig.g + 0.34 * ( gSoft.r - 0.4 );
        diffuseColor.rgb *= mix( vec3( 0.86, 0.80, 0.70 ), vec3( 1.0 ), smoothstep( 0.62, 0.92, gTone ) ) * gTone * ( 1.0 - 0.36 * gRut + 0.14 * gLip - 0.30 * gPrint + 0.09 * gRake + 0.05 * gSwell + 0.17 * gFurrow );
        // It lies a little lower than what surrounds it: earth and shade under a rounded rim, then the first ridge of the rake
        float gShelf = smoothstep( -0.10, 0.10, gIn ) * ( 1.0 - smoothstep( 0.10, 0.46, gIn ) );
        diffuseColor.rgb *= mix( vec3( 0.84, 0.80, 0.74 ), vec3( 1.0 ), smoothstep( -0.10, 0.16, gIn ) ) * ( 1.0 - 0.20 * gShelf );
        float gWet = clamp( uGravelWet, 0.0, 1.0 );
        diffuseColor.rgb *= 1.0 - 0.46 * gWet;`)
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix( roughnessFactor, 0.44, gWet * 0.8 );")
      .replace("#include <normal_fragment_maps>", /* glsl */ `#include <normal_fragment_maps>
        {
          vec3 gAlong = normalize( dFdx( vBedAt ) * dFdy( vBed.y ) - dFdy( vBedAt ) * dFdx( vBed.y ) + 1e-7 ), gAcross = normalize( cross( gAlong, vec3( 0.0, 1.0, 0.0 ) ) );
          vec3 gBend = vec3( gTilt.x, 0.0, gTilt.y ) * 0.62 + gAcross * ( cos( gCross * 62.0 ) * 0.17 * gFine * gFlat + cos( gCross * 11.5 ) * 0.30 * gFurrowShow + 0.55 * gShelf + cos( gCross * 8.3 + 2.4 * gBig.b + 0.9 * sin( vBed.x * 0.11 ) ) * 0.10 * gFlat - sign( gPath ) * sign( abs( gPath ) - 0.80 ) * gRut * gWheel * 2.6 );
          normal = normalize( normal - ( viewMatrix * vec4( gBend, 0.0 ) ).xyz );
        }`);
    applyWorldAtmosphere?.(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.64, farFadeStart: 145.0, farFadeEnd: 215.0 });
  };
  return mat;
}
