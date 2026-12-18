// Unified offline/edge 3D hero asset & PBR texture preloader.
// Loads vendored GLB hero models (Blender 5.3 AR-01 F1/SF chassis + Meshy
// sculpted F1 cockpit wheel & aero helmet) and high-res photographic foliage
// atlases from worker/public/models/ and worker/public/textures/.
// In Node/Vitest or if any file is absent, degrades cleanly without throwing.
import * as THREE from "../vendor/three.module.js";
import { GLTFLoader } from "../vendor/GLTFLoader.js";

const loader = typeof window !== "undefined" ? new GLTFLoader() : null;
const texLoader = typeof window !== "undefined" ? new THREE.TextureLoader() : null;

async function loadGLB(url) {
  if (!loader) return null;
  try {
    return await loader.loadAsync(url);
  } catch {
    return null;
  }
}

async function loadTex(url, { srgb = true, repeat = false, anisotropy = 8 } = {}) {
  if (!texLoader) return null;
  try {
    const tex = await texLoader.loadAsync(url);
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
const _gisCache = new Map();

/** Clear cached hero asset promise so subsequent loads can retry cleanly. */
export function resetHeroAssetsCache() {
  _cached = null;
  _gisCache.clear();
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

/** Load real 30m GIS DEM mesh + 2048x512 geological normal & slope/concavity/AO maps for a circuit. */
export function loadGisMountain(site = "alpine") {
  if (_gisCache.has(site)) return _gisCache.get(site);
  if (typeof window === "undefined") {
    const p = Promise.resolve(null);
    _gisCache.set(site, p);
    return p;
  }
  const loadPolarTex = async (url) => {
    if (!texLoader) return null;
    try {
      const tex = await texLoader.loadAsync(url);
      tex.colorSpace = THREE.NoColorSpace;
      tex.flipY = false; // row 0 = inner valley (v=0), row H-1 = distant summits (v=1)
      tex.wrapS = THREE.RepeatWrapping; // seamless 360-degree periodic azimuth
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.anisotropy = 8;
      tex.needsUpdate = true;
      return tex;
    } catch {
      return null;
    }
  };
  const p = Promise.all([
    fetch(`/textures/gis/${site}_dem.bin`)
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((buf) => parseGisDem(buf))
      .catch(() => null),
    loadPolarTex(`/textures/gis/${site}_norm.webp`),
    loadPolarTex(`/textures/gis/${site}_geo.webp`),
  ]).then(([dem, normMap, geoMap]) => (dem && normMap && geoMap ? { site, dem, normMap, geoMap } : null));
  _gisCache.set(site, p);
  return p;
}

/** Preload all AAA 3D hero GLBs and photographic PBR maps in parallel once. */
export function loadHeroAssets() {
  if (_cached) return _cached;
  if (typeof window === "undefined") {
    _cached = Promise.resolve({});
    return _cached;
  }
  _cached = Promise.all([
    loadGLB("/models/ar01_body.glb"),
    loadGLB("/models/f1_wheel.glb"),
    loadGLB("/models/f1_helmet.glb"),
    loadTex("/textures/foliage_atlas.webp", { srgb: true, repeat: false, anisotropy: 8 }),
    loadTex("/textures/foliage_normal.webp", { srgb: false, repeat: false, anisotropy: 4 }),
  ]).then(([ar01Body, f1Wheel, f1Helmet, foliageAtlas, foliageNormal]) => ({
    ar01Body,
    f1Wheel,
    f1Helmet,
    foliageAtlas,
    foliageNormal,
  }));
  return _cached;
}
