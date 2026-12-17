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

/** Clear cached hero asset promise so subsequent loads can retry cleanly. */
export function resetHeroAssetsCache() {
  _cached = null;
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
