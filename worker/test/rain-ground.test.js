import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { RaceEffects, SplashGround } from "../public/js/effects.js";
import { roadH } from "../public/js/track.js";
import { buildWorldLayout, parseTrackBytes } from "../public/js/world-colliders.js";

// Read the four neighbouring heights at a vertex as the splash shader does.
function height(tile, x, z) {
  const u = (x - tile.origin.x) / 1.25, v = (z - tile.origin.y) / 1.25;
  const i = Math.floor(u), j = Math.floor(v);
  if (i < 0 || j < 0 || i >= 21 || j >= 21) throw new Error("splash outside height grid");
  const k = j * 22 + i, h = tile.heights;
  const a = h[k] + (h[k + 1] - h[k]) * (u - i);
  const b = h[k + 22] + (h[k + 23] - h[k + 22]) * (u - i);
  return a + (b - a) * (v - j);
}

describe("road splashes", () => {
  it("uses camera terrain during rain, even when the car is airborne or out of view", () => {
    const context = new Proxy({
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
    }, { get: (target, key) => target[key] ?? (() => {}) });
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
    try {
      const scene = new THREE.Scene(), carGroup = new THREE.Group(), camera = new THREE.PerspectiveCamera();
      const effects = new RaceEffects(scene), mesh = scene.getObjectByName("Tarmac rain splashes");
      const sample = (x, z) => 3 + .03 * x + .04 * z;
      effects.setWorld({ ground: sample });
      const state = { speed: 0, wheels: Array.from({ length: 4 }, () => ({
        pos: [0, 10, 0], compression: 0, slipAngle: 0, slipRatio: 0,
      })) };
      const step = wetness => effects.update({ state, carGroup, wheelMeshes: [], camera, dtSec: 1 / 60, wetness });
      camera.position.set(200, 16, 40);
      step(1);
      const u = mesh.material.uniforms;
      const field = { origin: u.uSplashOrigin.value, heights: u.uSplashGrid.value };
      expect(mesh.count).toBe(720); // small and many, a drop is no wider than a hand
      expect(height(field, 200, 34)).toBeCloseTo(sample(200, 34), 5);
      camera.position.set(-60, 2, 10);
      step(0);
      expect(mesh.visible).toBe(false);
      expect(height(field, 200, 34)).toBeCloseTo(sample(200, 34), 5);
      step(1);
      expect(mesh.visible).toBe(true);
      expect(height(field, -60, 4)).toBeCloseTo(sample(-60, 4), 5);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("falls before the lens that draws the picture, further out and closer together for a long one", () => {
    const context = new Proxy({
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
    }, { get: (target, key) => target[key] ?? (() => {}) });
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
    try {
      const scene = new THREE.Scene(), effects = new RaceEffects(scene);
      const mesh = scene.children.find((o) => o.material?.uniforms?.uRainLens), U = mesh.material.uniforms;
      const away = (fov) => {
        const camera = new THREE.PerspectiveCamera(fov, 16 / 9, 0.1, 1000);
        camera.position.set(40, 6, -20);
        camera.lookAt(400, 2, 90);
        camera.updateMatrixWorld();
        mesh.onBeforeRender(null, scene, camera);
        const middle = U.uRainCenter.value.clone().project(camera);
        expect(Math.hypot(middle.x, middle.y)).toBeLessThan(0.01); // always in the middle of the picture
        return U.uRainCenter.value.distanceTo(camera.position);
      };
      expect(away(62)).toBeCloseTo(5.2, 1);
      expect(U.uRainLens.value).toBeCloseTo(1, 1);
      // The box of 20 m must reach past the edges of the picture and not lie as a few thick bars before the lens
      for (const fov of [30, 14, 8]) {
        const d = away(fov), wide = 2 * d * Math.tan(fov * Math.PI / 360) * 16 / 9;
        expect(wide).toBeGreaterThan(8);
        expect(wide).toBeLessThan(20);
      }
      effects.dispose?.();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("follows a bank through both directions, diagonal shifts, pauses and distant camera cuts", () => {
    const tile = new SplashGround(), storage = tile.heights;
    let reads = 0;
    const bank = (x, z) => 4 + x * .05 - z * .09;
    const sample = (x, z) => { ++reads; return bank(x, z); };
    for (const [x, z, count] of [[0, 0, 484], [1.249, .1, 0], [1.25, 0, 22], [0, 0, 22],
      [-.1, 1.25, 43], [0, 0, 43], [30, 147, 484], [30, 147, 0]]) {
      reads = 0;
      tile.update({ x, z }, sample, -51);
      expect(tile.heights).toBe(storage);
      expect(reads).toBe(count);
      // Include the four extreme corners of the fully expanded splash.
      for (const dx of [-12.134, -.51, 12.134]) for (const dz of [-12.134, .66, 12.134]) {
        expect(height(tile, x + dx, z + dz)).toBeCloseTo(bank(x + dx, z + dz), 5);
      }
    }
  });

  it("refreshes changed terrain at a fixed camera, with a finite fallback for missing terrain", () => {
    const tile = new SplashGround(), center = { x: -1, z: 4 };
    for (const [sample, expected] of [[() => 5, 5], [() => -8, -8], [() => NaN, 2], [null, 2]]) {
      tile.update(center, sample, 2);
      expect(height(tile, 0, 0)).toBe(expected);
    }
  });

  it.each(["club", "gp", "week-902651"])("stays just above the crowned %s road on climbs and descents", name => {
    const track = parseTrackBytes(readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url)));
    const { center, tangent, up, width } = track, n = center.length;
    const { sampleGroundHeight: ground } = buildWorldLayout(track);
    const tile = new SplashGround();
    let low = Infinity, high = -Infinity, missedOnFlat = 0;
    for (let i = 0; i < n; i += 5) {
      const [cx, , cz] = center[(i + 3) % n], base = ground(center[i][0], center[i][2]);
      tile.update({ x: cx, z: cz }, ground, base);
      for (let d = 1; d <= 6; ++d) {
        const j = (i + d) % n, [ox, oy, oz] = center[j];
        const [tx, ty, tz] = tangent[j], [ux, uy, uz] = up[j];
        for (const f of [-.85, -.5, 0, .5, .85]) {
          const lateral = width[j] * .5 * f, rise = roadH(f);
          const x = ox + lateral * (uy * tz - uz * ty) + ux * rise;
          const z = oz + lateral * (ux * ty - uy * tx) + uz * rise;
          const road = oy + lateral * (uz * tx - ux * tz) + uy * rise;
          const clearance = height(tile, x, z) + .018 - road;
          if (Math.abs(base + .018 - road) > .1) ++missedOnFlat;
          low = Math.min(low, clearance);
          high = Math.max(high, clearance);
        }
      }
    }
    expect(missedOnFlat).toBeGreaterThan(100);
    expect(low).toBeGreaterThan(0);
    expect(high).toBeLessThan(.05);
  }, 30_000);
});
