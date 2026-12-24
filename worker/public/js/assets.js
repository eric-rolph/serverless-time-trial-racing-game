// Models and pictures the game starts with. Whatever does not arrive is null, and the world is built without it.
import * as THREE from "../vendor/three.module.js";
import { GLTFLoader } from "../vendor/GLTFLoader.js";
import { loadLand, resetLand } from "./nature-hills.js";
import { FOR_EXTRAS, LOW_PICTURES, get, picture, sized, sizedTexture, startFirst } from "./loader.js";
import { fetchPacked } from "./packed.js";

const loader = typeof window !== "undefined" ? new GLTFLoader() : null;
const texLoader = typeof window !== "undefined" ? new THREE.TextureLoader() : null;

async function loadGLB(url) {
  if (!loader) return null;
  try {
    const model = await loader.parseAsync(await fetchPacked(url, FOR_EXTRAS), url.slice(0, url.lastIndexOf("/") + 1));
    if (LOW_PICTURES) await Promise.all((await model.parser.getDependencies("texture")).map(async (t) => { if (t) { await sizedTexture(t); t.needsUpdate = true; } }));
    return model;
  } catch {
    return null;
  }
}

async function loadTex(url, { srgb = true, repeat = false, anisotropy = 8, whole = false } = {}) {
  if (!texLoader) return null;
  try {
    const tex = await picture(url, async (here) => { const t = await texLoader.loadAsync(here); return whole ? t : sizedTexture(t); });
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    tex.anisotropy = anisotropy;
    tex.needsUpdate = true;
    return tex;
  } catch {
    return null;
  }
}

let _cached = null;

/** Clear cached hero asset promise so subsequent loads can retry cleanly. */
export function resetHeroAssetsCache() {
  _cached = null;
  resetLand();
}

/** Parse compact GDM1 polar 16-bit GIS DEM heightfield produced by tools/gis_mountains.py. */
export function parseGisDem(buf) {
  if (!buf || buf.byteLength < 24) return null;
  const view = new DataView(buf);
  if (
    view.getUint8(0) !== 0x47 || view.getUint8(1) !== 0x44 ||
    view.getUint8(2) !== 0x4d || view.getUint8(3) !== 0x31
  ) return null;
  const cols = view.getUint16(4, true);
  const rows = view.getUint16(6, true);
  const minH = view.getFloat32(8, true);
  const maxH = view.getFloat32(12, true);
  const rInOffset = view.getFloat32(16, true);
  const rOutOffset = view.getFloat32(20, true);
  if (cols < 16 || rows < 4 || buf.byteLength < 24 + cols * rows * 2) return null;
  const heights = new Float32Array(cols * rows);
  const span = maxH - minH;
  for (let i = 0; i < heights.length; i++) {
    heights[i] = minH + (view.getUint16(24 + i * 2, true) / 65535) * span;
  }
  return { cols, rows, minH, maxH, rInOffset, rOutOffset, heights };
}

/** The land beyond the circuit, one landscape per country. Null where it cannot be had. */
export const loadGisMountain = (site = "alpine", trackHash = null) => loadLand(site, trackHash);

const LAYERED = new Set(["bark", "turf", "sand", "props"]); // cut into layers later, so they stay whole
const FAR_TREES = { wood: "tree_far_wood", woodN: "tree_far_wood_n", dry: "tree_far_dry", dryN: "tree_far_dry_n" };
/** Far trees start with a picture of a quarter the width; the whole one takes its place once the car can drive. */
async function sharpen(t, url) {
  if (typeof createImageBitmap !== "function") return;
  try {
    await startFirst();
    const answer = await get(url, FOR_EXTRAS);
    if (!answer.ok) return;
    const image = await sized(await createImageBitmap(await answer.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none", imageOrientation: t.flipY ? "flipY" : "none" }));
    t.dispose(); t.image = image; t.flipY = false; t.needsUpdate = true;
  } catch { /* the small one stays */ }
}
/** Boughs, bark and the pictures of far trees (nature-trees.js). null unless all of the first three are there.
 *  Nothing on a dry circuit wears the pictures of the green woods, so they wait until it is known where the circuit lies. */
async function loadTrees(land) {
  const t = Object.fromEntries(await Promise.all(Object.entries({
    leaf: ["tree_leaf", true, 4], leafN: ["tree_leaf_n", false, 2], bark: ["tree_bark", true, 4],
    wood: ["tree_far_wood_s", true, 1], woodN: ["tree_far_wood_n_s", false, 1], dry: ["tree_far_dry_s", true, 1], dryN: ["tree_far_dry_n_s", false, 1],
    turf: ["ground_turf", true, 1], sand: ["land/sand", true, 1], strip: ["ground_strip", true, 4], props: ["ground_props", true, 1],
  }).map(async ([key, [file, srgb, anisotropy]]) => [key, (await land === "dry" ? key.startsWith("wood") || key === "turf" : key === "sand") ? null : await loadTex(`/textures/${file}.webp`, { srgb, repeat: false, anisotropy, whole: LAYERED.has(key) })])));
  for (const [key, file] of Object.entries(FAR_TREES)) if (t[key]) sharpen(t[key], `/textures/${file}.webp`);
  return t.leaf && t.leafN && t.bark ? t : null;
}

/** Preload all AAA 3D hero GLBs and photographic PBR maps in parallel once. */
export function loadHeroAssets(land = "green") {
  if (_cached) return _cached;
  if (typeof window === "undefined") {
    _cached = Promise.resolve({});
    return _cached;
  }
  _cached = Promise.all([
    loadGLB("/models/ar01_body.glb"),
    loadGLB("/models/f1_wheel.glb"),
    loadGLB("/models/f1_helmet.glb"),
    loadTrees(land),
  ]).then(([ar01Body, f1Wheel, f1Helmet, trees]) => ({
    ar01Body,
    f1Wheel,
    f1Helmet,
    trees,
  }));
  return _cached;
}
