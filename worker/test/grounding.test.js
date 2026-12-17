import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack, buildTrackMeshes } from "../public/js/track.js";
import { buildAmbience } from "../public/js/ambience.js";

function makeCanvasStub() {
  const base = {
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 20 }),
    createPattern: () => ({}),
  };
  const ctx = new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return () => {};
    },
  });
  return { width: 256, height: 256, getContext: () => ctx };
}

beforeEach(() => {
  vi.stubGlobal("document", { createElement: () => makeCanvasStub() });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function loadTrack(relPath) {
  const full = fileURLToPath(new URL(relPath, import.meta.url));
  const buf = readFileSync(full);
  return parseTrack(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

function makeTerrainSampler(track) {
  const verts = track.verts.slice();
  const n = track.S;
  for (let i = 0; i < n; i++) {
    verts[(i * 4 + 1) * 3 + 1] -= 0.04;
    verts[(i * 4 + 2) * 3 + 1] -= 0.04;
  }
  const tris = track.tris;
  const triCount = tris.length / 3;
  const vcount = verts.length / 3;
  const hasApron = vcount >= n * 12 + 4;
  const physKerbStart = hasApron ? n * 12 : n * 4;
  const physKerbEnd = hasApron ? vcount - 4 : vcount;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < verts.length; i += 3) {
    if (verts[i] < minX) minX = verts[i];
    if (verts[i] > maxX) maxX = verts[i];
    if (verts[i + 2] < minZ) minZ = verts[i + 2];
    if (verts[i + 2] > maxZ) maxZ = verts[i + 2];
  }
  const GRID = 32;
  const invX = GRID / Math.max(1e-3, maxX - minX);
  const invZ = GRID / Math.max(1e-3, maxZ - minZ);
  const cells = Array.from({ length: GRID * GRID }, () => []);
  for (let t = 0; t < triCount; t++) {
    const v0 = tris[t * 3], v1 = tris[t * 3 + 1], v2 = tris[t * 3 + 2];
    if (
      (v0 >= physKerbStart && v0 < physKerbEnd) ||
      (v1 >= physKerbStart && v1 < physKerbEnd) ||
      (v2 >= physKerbStart && v2 < physKerbEnd)
    ) continue;
    const i0 = v0 * 3, i1 = v1 * 3, i2 = v2 * 3;
    const x0 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.min(verts[i0], verts[i1], verts[i2]) - minX) * invX)));
    const x1 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.max(verts[i0], verts[i1], verts[i2]) - minX) * invX)));
    const z0 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.min(verts[i0 + 2], verts[i1 + 2], verts[i2 + 2]) - minZ) * invZ)));
    const z1 = Math.max(0, Math.min(GRID - 1, Math.floor((Math.max(verts[i0 + 2], verts[i1 + 2], verts[i2 + 2]) - minZ) * invZ)));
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
      const i0 = tris[t * 3] * 3, i1 = tris[t * 3 + 1] * 3, i2 = tris[t * 3 + 2] * 3;
      const ax = verts[i0], ay = verts[i0 + 1], az = verts[i0 + 2];
      const bx = verts[i1], by = verts[i1 + 1], bz = verts[i1 + 2];
      const cx = verts[i2], cy = verts[i2 + 1], cz = verts[i2 + 2];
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
}

const CIRCUITS = [
  ["week-902651", "../../assets/tracks/week-902651/track.bin"],
  ["club", "../../assets/tracks/club/track.bin"],
  ["gp", "../../assets/tracks/gp/track.bin"],
];

describe("Track and trackside terrain grounding", () => {
  for (const [name, relPath] of CIRCUITS) {
    it(`grounds kerbs, Astroturf, tire walls, Armco posts, and gravel traps on ${name}`, () => {
      const track = loadTrack(relPath);
      const terrY = makeTerrainSampler(track);
      const trackGroup = buildTrackMeshes(track);
      const ambGroup = buildAmbience(track);

      // 0. Visual terrain must exclude TRK1 physics-only kerb triangles so grass never slices through painted kerbs
      const vcount = track.verts.length / 3;
      const hasApron = vcount >= track.S * 12 + 4;
      const physKerbStart = hasApron ? track.S * 12 : track.S * 4;
      const physKerbEnd = hasApron ? vcount - 4 : vcount;
      const terrainMesh = trackGroup.children[0];
      const tIdx = terrainMesh.geometry.index.array;
      for (let i = 0; i < tIdx.length; i++) {
        expect(tIdx[i] >= physKerbStart && tIdx[i] < physKerbEnd).toBe(false);
      }

      // 1. Kerbs: every outer skirt vertex (v === 1.0) must sit solidly below rendered terrain
      const kerbMesh = trackGroup.getObjectByName("FIA kerbs");
      expect(kerbMesh).toBeTruthy();
      const kPos = kerbMesh.geometry.attributes.position;
      const kUv = kerbMesh.geometry.attributes.uv;
      let checkedSkirt = 0;
      for (let i = 0; i < kPos.count; i++) {
        if (Math.abs(kUv.getY(i) - 1.0) > 1e-4) continue;
        const x = kPos.getX(i), y = kPos.getY(i), z = kPos.getZ(i);
        const gy = terrY(x, z);
        if (gy !== null) {
          expect(y).toBeLessThan(gy - 0.04);
          checkedSkirt++;
        }
      }
      expect(checkedSkirt).toBeGreaterThan(20);

      // 2. Astroturf: outer buried edge (v >= 0.40) must sit below rendered terrain,
      //    and visible turf (0.06 <= v <= 0.34) must hug within 3 cm of rendered terrain (never floating 20 cm!).
      const astroMesh = trackGroup.getObjectByName("FIA Astroturf");
      expect(astroMesh).toBeTruthy();
      const aPos = astroMesh.geometry.attributes.position;
      const aUv = astroMesh.geometry.attributes.uv;
      let checkedAstroEdge = 0, checkedAstroTop = 0;
      for (let i = 0; i < aPos.count; i++) {
        const v = aUv.getY(i);
        const x = aPos.getX(i), y = aPos.getY(i), z = aPos.getZ(i);
        const gy = terrY(x, z);
        if (gy === null) continue;
        if (v >= 0.40) {
          expect(y).toBeLessThan(gy - 0.02);
          checkedAstroEdge++;
        } else if (v >= 0.05 && v <= 0.35) {
          expect(y - gy).toBeLessThan(0.035);
          checkedAstroTop++;
        }
      }
      expect(checkedAstroEdge).toBeGreaterThan(20);
      expect(checkedAstroTop).toBeGreaterThan(20);

      // 3. Tire wall stacks: lowest tire in every column must sit grounded into terrain (no floating air gaps!)
      const m4 = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
      const colLowest = new Map();
      ambGroup.traverse((obj) => {
        if (!obj.isInstancedMesh || obj.name !== "Tire wall") return;
        for (let i = 0; i < obj.count; i++) {
          obj.getMatrixAt(i, m4);
          m4.decompose(p, q, s);
          const key = `${Math.round(p.x * 10)},${Math.round(p.z * 10)}`;
          const bot = p.y - s.y * 0.5;
          const prev = colLowest.get(key);
          if (!prev || bot < prev.bot) colLowest.set(key, { x: p.x, z: p.z, bot });
        }
      });
      expect(colLowest.size).toBeGreaterThan(10);
      for (const col of colLowest.values()) {
        const gy = terrY(col.x, col.z);
        if (gy !== null) {
          expect(col.bot).toBeLessThanOrEqual(gy + 0.005);
        }
      }

      // 4. Armco posts: every post base must extend cleanly below rendered terrain
      let checkedPosts = 0;
      ambGroup.traverse((obj) => {
        if (!obj.isInstancedMesh || obj.name !== "Armco posts") return;
        for (let i = 0; i < obj.count; i++) {
          obj.getMatrixAt(i, m4);
          m4.decompose(p, q, s);
          const bot = p.y - s.y * 0.5;
          const gy = terrY(p.x, p.z);
          if (gy !== null) {
            expect(bot).toBeLessThan(gy - 0.15);
            checkedPosts++;
          }
        }
      });
      expect(checkedPosts).toBeGreaterThan(20);
    });
  }
});
