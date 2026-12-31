/**
 * suit-folds.js: the folds of the driver's overalls. The cloth was simulated once on the seated driver's arm and legs
 * (tools/blender/suit_folds.py) and its height over the smooth limb stored in one strip of tiles, textures/suit_folds.webp
 * (tools/suit_folds_pack.py). Each tile goes once round the limb (across, it wraps) and along it (down the strip).
 * A cloth has two tiles: sleeve with the elbow bent 38 degrees (0, 1) and 67 degrees (2, 3), left leg (4, 5), right leg (6, 7).
 * A packed picture keeps brightness sharp and colour coarse, so a tile holds
 *   first tile    brightness: slope round the limb    blue-yellow: height    red-green: shade in the folds
 *   second tile   brightness: slope along the limb
 * Until the picture is there, and where it cannot be had, the cloth lies smooth.
 */
import * as THREE from "../vendor/three.module.js";
import { FOR_EXTRAS, get } from "./loader.js";

// Written out with its slash in front: build.mjs moves every such address into the folder of this release
export const FOLD_FILE = "/textures/suit_folds.webp";
const W = 256, H = 512, TILES = 8;
const LOW = -0.003, HIGH = 0.009, SLOPE = 1.2, Y_SPAN = 0.6, CB_SPAN = 0.22, CR_SPAN = 0.28;
/** Elbow angles of the two sleeve poses, rad: the ends of what the arms in the car bend. */
export const SLEEVE_POSES = [38, 67].map((deg) => deg * Math.PI / 180);
/** Way round and along that the sleeve's and the leg's tiles stand for, m. */
export const FOLD_SIZE = { sleeve: [0.270, 0.52892], leg: [0.380, 0.758] };
export const FOLD_TILE = { sleeve: 0, legLeft: 4, legRight: 6 };

// Smooth cloth lying on the limb, in the open: no slope, no height, no shade
const lie = 0.5 + ((0 - LOW) / (HIGH - LOW) - 0.5) * CB_SPAN, open = 0.5 + 0.5 * CR_SPAN;
const flat = new Uint8Array([0.5 + 1.402 * (open - 0.5), 0.5 - 0.344136 * (lie - 0.5) - 0.714136 * (open - 0.5), 0.5 + 1.772 * (lie - 0.5), 1].map((v) => Math.round(v * 255)));
const blank = new THREE.DataTexture(flat, 1, 1);
blank.needsUpdate = true;
/** Shared by the materials of sleeves and legs. */
export const SUIT_FOLDS = { uSuitFolds: { value: blank } };
let pixels = null, asked = null;

/** Fetch the strip once. Resolves when it is in place or cannot be had; never rejects. */
export function loadSuitFolds() {
  if (asked) return asked;
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return (asked = Promise.resolve(false));
  return (asked = (async () => {
    try {
      const answer = await get(FOLD_FILE, FOR_EXTRAS);
      if (!answer.ok) return false;
      const image = await createImageBitmap(await answer.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
      if (image.width !== W || image.height !== H * TILES) return false;
      const ctx = new OffscreenCanvas(W, H * TILES).getContext("2d", { willReadFrequently: true });
      ctx.drawImage(image, 0, 0);
      image.close?.();
      pixels = ctx.getImageData(0, 0, W, H * TILES).data;
      const t = new THREE.DataTexture(new Uint8Array(pixels.buffer), W, H * TILES);
      t.name = "suit folds";
      t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.ClampToEdgeWrapping;
      t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
      t.anisotropy = 4;
      t.needsUpdate = true;
      SUIT_FOLDS.uSuitFolds.value = t;
      return true;
    } catch { return false; }
  })());
}

/** Height of the cloth (m over the smooth limb) and how open the place is (0..1) at a place of a cloth's tile, for parts that are built in script. */
export function foldAt(tile, u, v, out = [0, 1]) {
  if (!pixels) { out[0] = 0; out[1] = 1; return out; }
  const x = (u - Math.floor(u)) * W - 0.5, y = Math.min(H - 1, Math.max(0, v * H - 0.5));
  const x0 = Math.floor(x), y0 = Math.min(H - 2, Math.floor(y)), tx = x - x0, ty = y - y0;
  const xa = ((x0 + W) % W) * 4, xb = ((x0 + 1) % W) * 4, row = (tile * H + y0) * W * 4, next = row + W * 4;
  const read = (c) => (pixels[row + xa + c] * (1 - tx) + pixels[row + xb + c] * tx) * (1 - ty) + (pixels[next + xa + c] * (1 - tx) + pixels[next + xb + c] * tx) * ty;
  const r = read(0) / 255, g = read(1) / 255, b = read(2) / 255, bright = 0.299 * r + 0.587 * g + 0.114 * b;
  out[0] = LOW + (0.5 + 0.564 * (b - bright) / CB_SPAN) * (HIGH - LOW);
  out[1] = Math.min(1, Math.max(0, 0.5 + 0.713 * (r - bright) / CR_SPAN));
  return out;
}

const f = (v) => v.toFixed(5);
/**
 * Shader text. apexFold(tile, st, dx, dy) gives [slope round, slope along, height in m, how open 0..1] at
 * st = (round 0..1, along 0..1) of the cloth whose first tile is `tile`; dx and dy are st's change from picture point
 * to picture point (the way round wraps, so the caller works them out).
 */
export const SUIT_FOLD_GLSL = /* glsl */ `
uniform sampler2D uSuitFolds;
vec2 apexFoldUv(float tile, vec2 st) { return vec2(st.x, (tile + clamp(st.y, 0.004, 0.996)) / ${TILES}.0); }
vec4 apexFold(float tile, vec2 st, vec2 dx, vec2 dy) {
  vec2 gx = dx * vec2(1.0, ${f(1 / TILES)}), gy = dy * vec2(1.0, ${f(1 / TILES)});
  vec3 a = textureGrad(uSuitFolds, apexFoldUv(tile, st), gx, gy).rgb, b = textureGrad(uSuitFolds, apexFoldUv(tile + 1.0, st), gx, gy).rgb;
  float ya = dot(a, vec3(0.299, 0.587, 0.114)), yb = dot(b, vec3(0.299, 0.587, 0.114));
  return vec4((vec2(ya, yb) - 0.5) * ${f(2 * SLOPE / Y_SPAN)}, ${f(LOW)} + (0.5 + (a.b - ya) * ${f(0.564 / CB_SPAN)}) * ${f(HIGH - LOW)}, clamp(0.5 + (a.r - ya) * ${f(0.713 / CR_SPAN)}, 0.0, 1.0));
}
// Height alone (m), from a coarse level: for moving the points of a mesh
float apexFoldHeight(float tile, vec2 st, float level) {
  vec3 a = textureLod(uSuitFolds, apexFoldUv(tile, st), level).rgb;
  return ${f(LOW)} + (0.5 + (a.b - dot(a, vec3(0.299, 0.587, 0.114))) * ${f(0.564 / CB_SPAN)}) * ${f(HIGH - LOW)};
}
// Where rain has soaked a cloth: uneven blots a few centimetres wide (0..1), p in units of about 3 cm.
// Stripes of sines read as a wiped film of varnish
float apexSoakHash(vec2 i) { return fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453); }
float apexSoakNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(apexSoakHash(i), apexSoakHash(i + vec2(1.0, 0.0)), f.x), mix(apexSoakHash(i + vec2(0.0, 1.0)), apexSoakHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float apexSoak(vec2 p) { return 0.62 * apexSoakNoise(p) + 0.38 * apexSoakNoise(p * 2.7 + 9.1); }
// Share of the second sleeve pose at an elbow angle
float apexSleevePose(float bend) { return clamp((bend - ${f(SLEEVE_POSES[0])}) / ${f(SLEEVE_POSES[1] - SLEEVE_POSES[0])}, 0.0, 1.0); }
`;
