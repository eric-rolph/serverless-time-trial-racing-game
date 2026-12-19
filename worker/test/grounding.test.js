import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack, buildTrackMeshes } from "../public/js/track.js";
import { buildAmbience } from "../public/js/ambience.js";
import { RaceEffects } from "../public/js/effects.js";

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

      // 5. Tire barrier fascia: present and bottom skirt vertices grounded into terrain
      const fasciaMesh = ambGroup.getObjectByName("Tire barrier fascia");
      expect(fasciaMesh).toBeTruthy();
      const fPos = fasciaMesh.geometry.attributes.position;
      const fUv = fasciaMesh.geometry.attributes.uv;
      let checkedFasciaBot = 0, checkedFasciaTop = 0;
      for (let i = 0; i < fPos.count; i++) {
        const v = fUv.getY(i);
        const x = fPos.getX(i), y = fPos.getY(i), z = fPos.getZ(i);
        const gy = terrY(x, z);
        if (gy === null) continue;
        if (v < 0.01) {
          expect(y).toBeLessThanOrEqual(gy + 0.005);
          checkedFasciaBot++;
        } else if (v > 0.99) {
          expect(y).toBeGreaterThan(gy + 0.10);
          checkedFasciaTop++;
        }
      }
      expect(checkedFasciaBot).toBeGreaterThan(20);
      expect(checkedFasciaTop).toBeGreaterThan(20);

      // 5b. Tire barrier fascia must NEVER clip inside any Tire wall cylinder stack (cleanly separated in front)
      const tireStacks = [];
      for (const pr of track.props) {
        if (pr.type === 0) tireStacks.push({ x: pr.pos[0], z: pr.pos[2], r: Math.max(pr.half[0], pr.half[2]) });
      }
      let minFasciaClear = Infinity;
      for (let i = 0; i < fPos.count; i++) {
        const fx = fPos.getX(i), fz = fPos.getZ(i);
        for (let si = 0; si < tireStacks.length; si++) {
          const st = tireStacks[si];
          const clr = Math.hypot(fx - st.x, fz - st.z) - st.r;
          if (clr < minFasciaClear) minFasciaClear = clr;
        }
      }
      expect(minFasciaClear).toBeGreaterThanOrEqual(0.04);

      // 5c. Grass verge blades must NEVER poke within 1.2 m of tire-wall footprints or 0.35 m of FIA apex bollards
      const bollardsMesh = ambGroup.getObjectByName("FIA apex bollards");
      const bollardPts = [];
      if (bollardsMesh?.isInstancedMesh) {
        for (let i = 0; i < bollardsMesh.count; i++) {
          bollardsMesh.getMatrixAt(i, m4);
          m4.decompose(p, q, s);
          bollardPts.push({ x: p.x, z: p.z });
        }
      }
      let minGrassTireClear = Infinity;
      let minGrassBollardClear = Infinity;
      ambGroup.traverse((obj) => {
        if (!obj.isMesh || obj.name !== "Grass verge") return;
        const bs = obj.geometry.boundingSphere;
        const nearTires = tireStacks.filter((st) =>
          !bs || Math.hypot(bs.center.x - st.x, bs.center.z - st.z) <= bs.radius + st.r + 3.0,
        );
        const nearBollards = bollardPts.filter((bp) =>
          !bs || Math.hypot(bs.center.x - bp.x, bs.center.z - bp.z) <= bs.radius + 3.0,
        );
        if (!nearTires.length && !nearBollards.length) return;
        const arr = obj.geometry.attributes.position.array;
        for (let i = 0; i < arr.length; i += 9) {
          const gx = arr[i], gz = arr[i + 2];
          for (let si = 0; si < nearTires.length; si++) {
            const st = nearTires[si];
            const clr = Math.hypot(gx - st.x, gz - st.z) - st.r;
            if (clr < minGrassTireClear) minGrassTireClear = clr;
          }
          for (let bi = 0; bi < nearBollards.length; bi++) {
            const bp = nearBollards[bi];
            const clr = Math.hypot(gx - bp.x, gz - bp.z);
            if (clr < minGrassBollardClear) minGrassBollardClear = clr;
          }
        }
      });
      if (tireStacks.length) expect(minGrassTireClear).toBeGreaterThanOrEqual(1.19);
      if (bollardPts.length) expect(minGrassBollardClear).toBeGreaterThanOrEqual(0.34);

      // 6. Undergrowth shrubs & ferns: present, embedded root geometry (<= -0.08m), and grounded into terrain
      let checkedUndergrowth = 0;
      ambGroup.traverse((obj) => {
        if (!obj.isInstancedMesh) return;
        if (obj.name !== "Undergrowth shrubs" && obj.name !== "Undergrowth ferns") return;
        const uPos = obj.geometry.attributes.position;
        let minLocalY = Infinity;
        for (let vi = 0; vi < uPos.count; vi++) {
          if (uPos.getY(vi) < minLocalY) minLocalY = uPos.getY(vi);
        }
        expect(minLocalY).toBeLessThanOrEqual(-0.08);
        for (let i = 0; i < obj.count; i++) {
          obj.getMatrixAt(i, m4);
          m4.decompose(p, q, s);
          const gy = terrY(p.x, p.z);
          if (gy !== null) {
            expect(p.y).toBeLessThanOrEqual(gy - 0.04);
            checkedUndergrowth++;
          }
        }
      });
      expect(checkedUndergrowth).toBeGreaterThan(10);

      // 7. Circuit signs: face plane Z-clearance >= 12 mm from backing box (prevents 75m Z-fighting)
      const signSupports = ambGroup.getObjectByName("Circuit marker supports");
      const circuitSignsMesh = ambGroup.getObjectByName("Circuit signs");
      expect(signSupports).toBeTruthy();
      expect(circuitSignsMesh).toBeTruthy();
      expect(circuitSignsMesh.material.polygonOffset).toBe(true);
      const supPos = signSupports.geometry.attributes.position;
      let supportMaxZ = -Infinity;
      for (let i = 0; i < supPos.count; i++) {
        if (supPos.getZ(i) > supportMaxZ) supportMaxZ = supPos.getZ(i);
      }
      signSupports.getMatrixAt(0, m4);
      const invSignM4 = m4.clone().invert();
      const sPos = circuitSignsMesh.geometry.attributes.position;
      const tmpV = new THREE.Vector3();
      let signLocalZ = Infinity;
      for (let i = 0; i < Math.min(6, sPos.count); i++) {
        tmpV.fromBufferAttribute(sPos, i).applyMatrix4(invSignM4);
        if (tmpV.z < signLocalZ) signLocalZ = tmpV.z;
      }
      expect(signLocalZ - supportMaxZ).toBeGreaterThanOrEqual(0.012);

      // 8. Marshal panels: screen Z-clearance >= 12 mm from backing housing + grounded cleanly
      const marshalPosts = ambGroup.getObjectByName("Marshal posts");
      const marshalPanels = ambGroup.getObjectByName("Marshal panels");
      expect(marshalPosts).toBeTruthy();
      expect(marshalPanels).toBeTruthy();
      expect(marshalPanels.material.polygonOffset).toBe(true);
      const mpPos = marshalPosts.geometry.attributes.position;
      let housingFrontZ = Infinity;
      for (let i = 0; i < mpPos.count; i++) {
        const mx = mpPos.getX(i), my = mpPos.getY(i), mz = mpPos.getZ(i);
        // Isolate the 0.90x0.90x0.16 backing housing box front face behind screen (excluding side/top visors)
        if (Math.abs(Math.abs(mx) - 0.45) < 0.005 && Math.abs(my - 2.28) <= 0.455 && mz < housingFrontZ) {
          housingFrontZ = mz;
        }
      }
      const scrPos = marshalPanels.geometry.attributes.position;
      let screenMaxZ = -Infinity;
      for (let i = 0; i < scrPos.count; i++) {
        if (scrPos.getZ(i) > screenMaxZ) screenMaxZ = scrPos.getZ(i);
      }
      // Screen faces -Z, so clearance is (housingFrontZ - screenMaxZ)
      expect(housingFrontZ - screenMaxZ).toBeGreaterThanOrEqual(0.012);
      for (let i = 0; i < marshalPosts.count; i++) {
        marshalPosts.getMatrixAt(i, m4);
        m4.decompose(p, q, s);
        const gy = terrY(p.x, p.z);
        expect(gy).not.toBeNull();
        expect(Math.abs(p.y - gy)).toBeLessThan(0.05);
      }
    });
  }

  it("grounds ALL Desert sandstone outcrops base perimeters cleanly below terrain on gp (moab)", () => {
    const track = loadTrack("../../assets/tracks/gp/track.bin");
    const terrY = makeTerrainSampler(track);
    const ambGroup = buildAmbience(track);
    const m4 = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    const tmpV = new THREE.Vector3();

    let checkedOutcrops = 0, checkedMesas = 0, checkedTalus = 0;
    ambGroup.traverse((obj) => {
      if (!obj.isInstancedMesh) return;
      if (obj.name === "Canyon mesas") {
        expect(obj.boundingSphere).not.toBeNull();
        expect(Number.isFinite(obj.boundingSphere.radius) && obj.boundingSphere.radius > 0).toBe(true);
        const mPos = obj.geometry.attributes.position;
        expect(mPos.count).toBeGreaterThanOrEqual(900);
        let minMesaY = Infinity;
        for (let vi = 0; vi < mPos.count; vi++) {
          const y = mPos.getY(vi);
          if (y < minMesaY) minMesaY = y;
        }
        expect(minMesaY).toBeLessThanOrEqual(-0.55);
        checkedMesas += obj.count;
        return;
      }
      if (obj.name === "Canyon talus") {
        expect(obj.boundingSphere).not.toBeNull();
        checkedTalus += obj.count;
        return;
      }
      if (obj.name !== "Desert sandstone outcrops") return;
      expect(obj.boundingSphere).not.toBeNull();
      expect(Number.isFinite(obj.boundingSphere.radius) && obj.boundingSphere.radius > 0).toBe(true);

      const gPos = obj.geometry.attributes.position;
      const baseVertIndices = [];
      for (let vi = 0; vi < gPos.count; vi++) {
        if (gPos.getY(vi) <= -0.25) baseVertIndices.push(vi);
      }
      expect(baseVertIndices.length).toBeGreaterThan(4);

      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, m4);
        m4.decompose(p, q, s);
        // Check center + 4 cardinal perimeter probes
        const probes = [
          [p.x, p.z],
          [p.x + s.x * 0.85, p.z],
          [p.x - s.x * 0.85, p.z],
          [p.x, p.z + s.z * 0.85],
          [p.x, p.z - s.z * 0.85],
        ];
        for (const [px, pz] of probes) {
          const gy = terrY(px, pz);
          expect(gy).not.toBeNull();
          expect(p.y).toBeLessThanOrEqual(gy + 0.01);
        }
        // Check actual transformed base-skirt vertices around the boulder perimeter
        for (const vi of baseVertIndices) {
          tmpV.fromBufferAttribute(gPos, vi).applyMatrix4(m4);
          const gy = terrY(tmpV.x, tmpV.z);
          if (gy !== null) {
            expect(tmpV.y).toBeLessThanOrEqual(gy + 0.01);
          }
        }
        checkedOutcrops++;
      }
    });

    // Verify sculpted near-track Moab boulder clusters exist along trackside verges (3.5..13.5 m off road edge)
    let nearTrackBoulders = 0;
    ambGroup.traverse((obj) => {
      if (!obj.isInstancedMesh || obj.name !== "Desert sandstone outcrops") return;
      for (let i = 0; i < obj.count; i++) {
        obj.getMatrixAt(i, m4);
        m4.decompose(p, q, s);
        let minEdgeDist = Infinity;
        for (let k = 0; k < track.S; k += 2) {
          const c = track.center[k];
          const d = Math.hypot(p.x - c[0], p.z - c[2]) - track.width[k] * 0.5;
          if (d < minEdgeDist) minEdgeDist = d;
        }
        if (minEdgeDist >= 3.0 && minEdgeDist <= 13.5) nearTrackBoulders++;
      }
    });
    expect(nearTrackBoulders).toBeGreaterThanOrEqual(20);

    expect(checkedOutcrops).toBeGreaterThan(20);
    expect(checkedMesas).toBeGreaterThanOrEqual(30);
    expect(checkedTalus).toBeGreaterThanOrEqual(60);
  });

  it("buries Armco terminal end-cap top edges below terrain and computes finite InstancedMesh bounding spheres", () => {
    const checkCapFans = (mesh, terrY) => {
      const pos = mesh.geometry.attributes.position;
      const idx = mesh.geometry.index.array;
      const triTouch = new Int32Array(pos.count);
      for (let i = 0; i < idx.length; i++) triTouch[idx[i]]++;
      const capCenters = new Set();
      for (let v = 0; v < pos.count; v++) {
        if (triTouch[v] >= 12) capCenters.add(v);
      }
      let checkedVertices = 0;
      for (let t = 0; t < idx.length; t += 3) {
        const a = idx[t], b = idx[t + 1], c = idx[t + 2];
        const center = capCenters.has(a) ? a : capCenters.has(b) ? b : capCenters.has(c) ? c : -1;
        if (center < 0) continue;
        for (const rv of [a, b, c]) {
          if (rv === center) continue;
          const x = pos.getX(rv), y = pos.getY(rv), z = pos.getZ(rv);
          const gy = terrY(x, z);
          if (gy !== null) {
            expect(y).toBeLessThanOrEqual(gy);
            checkedVertices++;
          }
        }
      }
      return { capCount: capCenters.size, checkedVertices };
    };

    for (const [_name, relPath] of CIRCUITS) {
      const track = loadTrack(relPath);
      const terrY = makeTerrainSampler(track);
      const ambGroup = buildAmbience(track);

      // 1. Armco terminal end-cap top edges strictly below terrain (<= gy)
      const armcoMesh = ambGroup.getObjectByName("Armco");
      expect(armcoMesh).toBeTruthy();
      const armcoCaps = checkCapFans(armcoMesh, terrY);
      expect(armcoCaps.capCount).toBeGreaterThan(0);
      expect(armcoCaps.checkedVertices).toBeGreaterThan(20);

      const perimTermMesh = ambGroup.getObjectByName("Perimeter Armco terminals");
      if (perimTermMesh) {
        const perimCaps = checkCapFans(perimTermMesh, terrY);
        expect(perimCaps.capCount).toBeGreaterThan(0);
        expect(perimCaps.checkedVertices).toBeGreaterThan(20);
      }

      // 2. InstancedMesh bounding spheres (canopy, floodlights, and every populated InstancedMesh)
      let cx = 0, cz = 0;
      for (const c of track.center) { cx += c[0] / track.S; cz += c[2] / track.S; }
      let trackRadius = 0;
      for (const c of track.center) {
        trackRadius = Math.max(trackRadius, Math.hypot(c[0] - cx, c[2] - cz));
      }

      const canopyUnion = new THREE.Sphere();
      let canopyMeshes = 0;
      ambGroup.traverse((obj) => {
        if (!obj.isInstancedMesh || obj.count === 0) return;
        const bs = obj.boundingSphere;
        expect(bs).not.toBeNull();
        expect(Number.isFinite(bs.center.x)).toBe(true);
        expect(Number.isFinite(bs.center.y)).toBe(true);
        expect(Number.isFinite(bs.center.z)).toBe(true);
        expect(Number.isFinite(bs.radius) && bs.radius > 0).toBe(true);

        if (obj.name.includes("canopy") || obj.name === "Valley timber") {
          if (canopyMeshes === 0) canopyUnion.copy(bs);
          else canopyUnion.union(bs);
          canopyMeshes++;
        }
      });

      expect(canopyMeshes).toBeGreaterThan(0);
      expect(Number.isFinite(canopyUnion.radius)).toBe(true);
      expect(canopyUnion.radius).toBeGreaterThanOrEqual(trackRadius * 0.75);

      const floodFaces = ambGroup.getObjectByName("Circuit floodlights");
      const floodMasts = ambGroup.getObjectByName("Circuit floodlight masts");
      expect(floodFaces).toBeTruthy();
      expect(floodMasts).toBeTruthy();
      expect(floodMasts.castShadow).toBe(true);
      expect(floodFaces.boundingSphere).not.toBeNull();
      expect(floodMasts.boundingSphere).not.toBeNull();
      expect(floodFaces.boundingSphere.radius).toBeGreaterThanOrEqual(trackRadius * 0.5);
      expect(floodMasts.boundingSphere.radius).toBeGreaterThanOrEqual(trackRadius * 0.5);
    }
  });
});

describe("Dynamic circuit VFX, shader uniform & prewarm contracts", () => {
  it("updates FIA Digi-Flag uniform via setFlagMode(0/1/2/3/null) with zero material.needsUpdate mutations", () => {
    const track = loadTrack("../../assets/tracks/week-902651/track.bin");
    const ambGroup = buildAmbience(track);
    const marshalPanels = ambGroup.getObjectByName("Marshal panels");
    expect(marshalPanels).toBeTruthy();

    const mat = marshalPanels.material;
    let needsUpdateWrites = 0;
    let needsUpdateVal = false;
    Object.defineProperty(mat, "needsUpdate", {
      configurable: true,
      get: () => needsUpdateVal,
      set: (v) => {
        needsUpdateWrites++;
        needsUpdateVal = Boolean(v);
      },
    });

    const shader = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {},
    };
    mat.onBeforeCompile(shader);
    expect(shader.uniforms.uFlagMode).toBeDefined();
    expect(shader.fragmentShader).toContain("uFlagMode");
    expect(shader.fragmentShader).toContain("uFlagTime");

    for (const mode of [0, 1, 2, 3]) {
      ambGroup.userData.setFlagMode(mode);
      expect(shader.uniforms.uFlagMode.value).toBe(mode);
    }

    ambGroup.userData.setFlagMode(null);
    ambGroup.userData.updateAmbience(1.5, 0.85);
    expect(shader.uniforms.uFlagMode.value).toBe(1);
    ambGroup.userData.updateAmbience(2.5, 0.0);
    expect(shader.uniforms.uFlagMode.value).toBe(0);

    expect(needsUpdateWrites).toBe(0);
  });

  it("injects car-wake uniforms into asphaltMat and updates them with finite values only", () => {
    const track = loadTrack("../../assets/tracks/gp/track.bin");
    const trackGroup = buildTrackMeshes(track);
    const asphaltMat = trackGroup.userData.asphaltMat;
    expect(asphaltMat).toBeTruthy();

    const shader = {
      vertexShader: THREE.ShaderLib.physical.vertexShader,
      fragmentShader: THREE.ShaderLib.physical.fragmentShader,
      uniforms: {},
    };
    asphaltMat.onBeforeCompile(shader);

    expect(shader.fragmentShader).toContain("uCarWakePos");
    expect(shader.fragmentShader).toContain("uCarWakeFwd");
    expect(shader.fragmentShader).toContain("uCarWakeSpeed");
    expect(shader.uniforms.uCarWakePos).toBeDefined();
    expect(shader.uniforms.uCarWakeFwd).toBeDefined();
    expect(shader.uniforms.uCarWakeSpeed).toBeDefined();

    trackGroup.userData.setCarWake(new THREE.Vector3(12.5, 0.8, -34.2), new THREE.Vector3(3, 0, 4), 48.5);
    expect(shader.uniforms.uCarWakePos.value.toArray()).toEqual([12.5, 0.8, -34.2]);
    expect(shader.uniforms.uCarWakeFwd.value.x).toBeCloseTo(0.6, 5);
    expect(shader.uniforms.uCarWakeFwd.value.z).toBeCloseTo(0.8, 5);
    expect(shader.uniforms.uCarWakeSpeed.value).toBe(48.5);

    trackGroup.userData.setCarWake([5.0, 1.25, -10.0], [0, 0, -2], 25.0);
    expect(shader.uniforms.uCarWakePos.value.toArray()).toEqual([5.0, 1.25, -10.0]);
    expect(shader.uniforms.uCarWakeFwd.value.toArray()).toEqual([0, 0, -1]);
    expect(shader.uniforms.uCarWakeSpeed.value).toBe(25.0);

    // Degenerate / NaN inputs must never taint wake uniforms with NaNs
    trackGroup.userData.setCarWake(new THREE.Vector3(NaN, Infinity, 0), [0, 0, 0], NaN);
    expect(shader.uniforms.uCarWakePos.value.toArray().every(Number.isFinite)).toBe(true);
    expect(shader.uniforms.uCarWakeFwd.value.toArray().every(Number.isFinite)).toBe(true);
    expect(Number.isFinite(shader.uniforms.uCarWakeSpeed.value)).toBe(true);
    expect(shader.uniforms.uCarWakeSpeed.value).toBe(0);

    trackGroup.userData.setCarWake(null, [NaN, 0, NaN], -12);
    expect(shader.uniforms.uCarWakePos.value.toArray().every(Number.isFinite)).toBe(true);
    expect(shader.uniforms.uCarWakeFwd.value.toArray().every(Number.isFinite)).toBe(true);
    expect(shader.uniforms.uCarWakeSpeed.value).toBe(0);

    // Verify cullIndexedLoop bypasses draw-range truncation when scene/parent apexPrewarm is set
    const scene = new THREE.Scene();
    scene.add(trackGroup);
    const ribbonMesh = trackGroup.children.find((o) => o.material === asphaltMat);
    expect(ribbonMesh).toBeTruthy();
    const eye = new THREE.PerspectiveCamera(45, 1.6, 0.1, 1.0);
    eye.position.set(0, 500, 0);
    eye.lookAt(0, 600, 0);
    eye.updateMatrixWorld();
    ribbonMesh.onBeforeRender(null, scene, eye);
    expect(ribbonMesh.geometry.drawRange.count).toBe(0);

    scene.userData.apexPrewarm = true;
    const fullCount = ribbonMesh.geometry.index.count / 2;
    ribbonMesh.onBeforeRender(null, scene, eye);
    expect(ribbonMesh.geometry.drawRange).toEqual({ start: 0, count: fullCount });
    scene.userData.apexPrewarm = false;
  });

  it("arms non-degenerate in-frustum VFX primitives on setPrewarm(true, anchorPos) and cleanly resets on false", () => {
    const scene = new THREE.Scene();
    const fx = new RaceEffects(scene);
    expect(fx._flameLight.visible).toBe(true);
    expect(fx._flameLight.distance).toBeCloseTo(4.5, 4);
    expect(fx._flameOuterMat.uniforms.uLength.value).toBeCloseTo(0.38, 4);
    expect(fx._flameInnerMat.uniforms.uLength.value).toBeCloseTo(0.28, 4);

    const anchor = new THREE.Vector3(10.5, 2.25, -6.0);
    fx.setPrewarm(true, anchor);

    expect(fx._flameLight.visible).toBe(true);
    expect(fx._flameLight.intensity).toBe(0);

    const m4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();

    for (const im of [fx._smokeMesh, fx._sparkMesh, fx._pebbleMesh, fx._rainMesh]) {
      expect(im.visible).toBe(true);
      expect(im.count).toBe(1);
      im.getMatrixAt(0, m4);
      m4.decompose(pos, quat, scl);
      expect(pos.distanceTo(anchor)).toBeLessThan(1e-5);
      expect(scl.x).toBeCloseTo(0.025, 5);
      expect(scl.y).toBeCloseTo(0.025, 5);
      expect(scl.z).toBeCloseTo(0.025, 5);
    }

    expect(fx._flameGroup.visible).toBe(true);
    expect(fx._flameGroup.position.distanceTo(anchor)).toBeLessThan(1e-5);
    expect(fx._flameOuterMat.uniforms.uIntensity.value).toBeCloseTo(0.01, 5);
    expect(fx._flameInnerMat.uniforms.uIntensity.value).toBeCloseTo(0.01, 5);

    const triArea = (arr) => {
      const a = new THREE.Vector3(arr[0], arr[1], arr[2]);
      const b = new THREE.Vector3(arr[3], arr[4], arr[5]);
      const c = new THREE.Vector3(arr[6], arr[7], arr[8]);
      return b.sub(a).cross(c.sub(a)).length() * 0.5;
    };

    expect(fx._skidMesh.visible).toBe(true);
    expect(fx._skidGeo.drawRange).toEqual({ start: 0, count: 3 });
    expect(triArea(fx._skidPos)).toBeGreaterThan(1e-6);

    expect(fx._vortexMesh.visible).toBe(true);
    expect(fx._vortexGeo.drawRange).toEqual({ start: 0, count: 3 });
    expect(triArea(fx._vortexPos)).toBeGreaterThan(1e-6);

    fx.setPrewarm(false);
    expect(fx._flameLight.visible).toBe(true);
    expect(fx._flameLight.intensity).toBe(0);
    for (const im of [fx._smokeMesh, fx._sparkMesh, fx._pebbleMesh, fx._rainMesh]) {
      expect(im.visible).toBe(false);
      expect(im.count).toBe(0);
    }
    expect(fx._flameGroup.visible).toBe(false);
    expect(fx._flameOuterMat.uniforms.uIntensity.value).toBe(0);
    expect(fx._flameInnerMat.uniforms.uIntensity.value).toBe(0);
    expect(fx._skidMesh.visible).toBe(false);
    expect(fx._skidGeo.drawRange.count).toBe(0);
    expect(fx._vortexMesh.visible).toBe(false);
    expect(fx._vortexGeo.drawRange.count).toBe(0);
    expect(fx._rainMat.uniforms.uOpacity.value).toBe(0);
  });

  it("builds sculpted articulated Spectators LOD with car-tracking uniforms, finite bounds, and zero material.needsUpdate mutations", () => {
    const track = loadTrack("../../assets/tracks/week-902651/track.bin");
    const ambGroup = buildAmbience(track);

    const spectatorLods = [];
    ambGroup.traverse((obj) => {
      if (obj.isLOD && obj.name === "Spectators") spectatorLods.push(obj);
    });
    expect(spectatorLods.length).toBeGreaterThanOrEqual(1);

    const lod = spectatorLods[0];
    expect(lod.levels.length).toBe(3);
    const nearGroup = lod.levels[0].object;
    const farMesh = lod.levels[1].object;
    expect(nearGroup).toBeTruthy();
    expect(farMesh?.isMesh).toBe(true);

    const nearBatches = [];
    nearGroup.traverse((obj) => {
      if (obj.isInstancedMesh) nearBatches.push(obj);
    });
    expect(nearBatches.length).toBeGreaterThanOrEqual(12);

    const batchNames = new Set(nearBatches.map((b) => b.name));
    expect(batchNames.has("Crowd stadium seats")).toBe(true);
    expect(batchNames.has("Crowd lower body (seated)")).toBe(true);
    expect(batchNames.has("Crowd lower body (standing)")).toBe(true);
    expect(batchNames.has("Crowd team flags")).toBe(true);
    expect(batchNames.has("Crowd smartphones")).toBe(true);

    // Every near InstancedMesh must have finite positive boundingSphere and sculpted vertex density
    const uniqueMats = new Set();
    let articulatedCount = 0;
    let firstArticulatedMat = null;
    let shirtMat = null;
    let skinMat = null;
    let capMat = null;
    let hairMat = null;
    let flagMat = null;
    let flagBatch = null;
    let torsoGeo = null;
    let standingLowerGeo = null;
    let seatedLowerGeo = null;
    for (const batch of nearBatches) {
      expect(batch.count).toBeGreaterThan(0);
      expect(batch.boundingSphere).not.toBeNull();
      expect(Number.isFinite(batch.boundingSphere.center.x)).toBe(true);
      expect(Number.isFinite(batch.boundingSphere.center.y)).toBe(true);
      expect(Number.isFinite(batch.boundingSphere.center.z)).toBe(true);
      expect(Number.isFinite(batch.boundingSphere.radius) && batch.boundingSphere.radius > 0).toBe(true);

      const posAttr = batch.geometry.attributes.position;
      expect(posAttr.count).toBeGreaterThan(0);
      for (let i = 0; i < posAttr.array.length; i++) {
        expect(Number.isFinite(posAttr.array[i])).toBe(true);
      }

      uniqueMats.add(batch.material);
      if (batch.name !== "Crowd stadium seats") {
        // Articulated crowd geometry attributes: aAnim (vec4), aPivot (vec3), aCrowd (Instanced vec4)
        const aAnim = batch.geometry.attributes.aAnim;
        const aPivot = batch.geometry.attributes.aPivot;
        const aCrowd = batch.geometry.attributes.aCrowd;
        expect(aAnim?.itemSize).toBe(4);
        expect(aPivot?.itemSize).toBe(3);
        expect(aCrowd?.itemSize).toBe(4);
        expect(aCrowd?.isInstancedBufferAttribute).toBe(true);
        expect(aCrowd.count).toBe(batch.count);
        for (let i = 0; i < aCrowd.array.length; i++) {
          expect(Number.isFinite(aCrowd.array[i])).toBe(true);
        }
        if (batch.name.startsWith("Crowd head & hands")) {
          // Sculpted anatomical head + neck + ears + nose + hands (far denser than old 20-tri icosahedron!)
          expect(posAttr.count).toBeGreaterThanOrEqual(450);
          // Bare arms & hands (aAnim.x > 0 || aAnim.y > 0) must map strictly inside unmarked neutral-skin UV patch!
          const uvAttr = batch.geometry.attributes.uv;
          let checkedArmHandVerts = 0;
          for (let vi = 0; vi < posAttr.count; vi++) {
            if (aAnim.getX(vi) > 0.01 || aAnim.getY(vi) > 0.01) {
              const u = uvAttr.getX(vi), v = uvAttr.getY(vi);
              expect(u).toBeGreaterThanOrEqual(0.679);
              expect(u).toBeLessThanOrEqual(0.881);
              expect(v).toBeGreaterThanOrEqual(0.079);
              expect(v).toBeLessThanOrEqual(0.221);
              checkedArmHandVerts++;
            }
          }
          expect(checkedArmHandVerts).toBeGreaterThan(20);
          if (!skinMat) skinMat = batch.material;
        }
        if (batch.name.startsWith("Crowd torso pose")) {
          expect(batch.material.customProgramCacheKey?.()).toBe("ApexCrowdShirtArticulated2026_v3");
          if (!shirtMat) shirtMat = batch.material;
          if (!torsoGeo) torsoGeo = batch.geometry;
        } else if (batch.name === "Crowd team flags") {
          expect(batch.material.customProgramCacheKey?.()).toBe("ApexCrowdFlagArticulated2026_v3");
          flagMat = batch.material;
          flagBatch = batch;
        } else if (batch.name === "Crowd short hair" || batch.name === "Crowd layered hair") {
          expect(batch.material.customProgramCacheKey?.()).toBe("ApexCrowdHairArticulated2026_v3");
          hairMat = batch.material;
        } else {
          expect(batch.material.customProgramCacheKey?.()).toBe("ApexCrowdArticulated2026_v3");
          if (batch.name === "Crowd baseball caps" || batch.name === "Crowd bucket hats") {
            capMat = batch.material;
          }
          if (!firstArticulatedMat) firstArticulatedMat = batch.material;
        }
        if (batch.name === "Crowd lower body (standing)") standingLowerGeo = batch.geometry;
        if (batch.name === "Crowd lower body (seated)") seatedLowerGeo = batch.geometry;
        articulatedCount++;
      } else {
        expect(batch.material.customProgramCacheKey?.()).toBe("ApexCrowdSeat2026_v2");
      }
    }
    expect(articulatedCount).toBeGreaterThanOrEqual(11);
    expect(firstArticulatedMat).toBeTruthy();
    expect(shirtMat).toBeTruthy();
    expect(skinMat).toBeTruthy();
    expect(capMat).toBeTruthy();
    expect(hairMat).toBeTruthy();
    expect(hairMat).not.toBe(capMat);
    expect(flagMat).toBeTruthy();
    expect(flagBatch).toBeTruthy();

    // Verify 1024x512 4-variant wardrobe atlas, 512x512 facial skin texture, 256x256 anisotropic hair textures, and 512x512 2x2 flag atlas
    expect(shirtMat.map?.image?.width).toBe(1024);
    expect(shirtMat.map?.image?.height).toBe(512);
    expect(shirtMat.normalScale.x).toBeCloseTo(0.15, 4);
    expect(skinMat.map?.image?.width).toBe(512);
    expect(skinMat.map?.image?.height).toBe(512);
    expect(hairMat.map?.image?.width).toBe(256);
    expect(hairMat.map?.image?.height).toBe(256);
    expect(hairMat.normalMap?.image?.width).toBe(256);
    expect(hairMat.normalMap?.image?.height).toBe(256);
    expect(hairMat.roughness).toBeCloseTo(0.62, 4);
    expect(hairMat.normalScale.x).toBeCloseTo(0.28, 4);
    expect(flagMat.map?.image?.width).toBe(512);
    expect(flagMat.map?.image?.height).toBe(512);

    // Verify Pose 5 flaggers ALWAYS stand (aCrowd.y === 1), stay off front row (tier >= 1), clear heads (pole >= 2.20m), and span all 4 flag quadrants
    const flagCrowd = flagBatch.geometry.attributes.aCrowd;
    const flagM4 = new THREE.Matrix4(), flagPos = new THREE.Vector3(), flagQuat = new THREE.Quaternion(), flagScl = new THREE.Vector3();
    const flagQuadSet = new Set();
    for (let i = 0; i < flagBatch.count; i++) {
      expect(flagCrowd.getY(i)).toBe(1);
      flagBatch.getMatrixAt(i, flagM4);
      flagM4.decompose(flagPos, flagQuat, flagScl);
      expect(flagPos.y).toBeGreaterThanOrEqual(1.15);
      const fq = Math.min(3, Math.floor((flagCrowd.getZ(i) + 0.01 - Math.floor(flagCrowd.getZ(i) + 0.01)) * 4));
      flagQuadSet.add(fq);
    }
    expect(flagQuadSet.size).toBe(4);
    const flagVerts = flagBatch.geometry.attributes.position;
    let maxFlagLocalY = -Infinity;
    for (let i = 0; i < flagVerts.count; i++) {
      if (flagVerts.getY(i) > maxFlagLocalY) maxFlagLocalY = flagVerts.getY(i);
    }
    expect(maxFlagLocalY).toBeGreaterThanOrEqual(2.20);

    // Verify flared torso hem (y~0.50) wraps cleanly OUTSIDE both seated (y~0.56) & standing (y~0.91) pelvis top rings
    const maxRadiusNearY = (geo, yLo, yHi, minZ = -Infinity) => {
      const pa = geo.attributes.position;
      let maxX = 0, maxZ = 0;
      for (let i = 0; i < pa.count; i++) {
        const y = pa.getY(i), z = pa.getZ(i);
        if (y >= yLo && y <= yHi && z >= minZ) {
          maxX = Math.max(maxX, Math.abs(pa.getX(i)));
          maxZ = Math.max(maxZ, Math.abs(z));
        }
      }
      return { maxX, maxZ };
    };
    const hemR = maxRadiusNearY(torsoGeo, 0.495, 0.515);
    // Isolate seated pelvis ring (excluding horizontal lap thighs extending forward to z = -0.34)
    const seatedTopR = maxRadiusNearY(seatedLowerGeo, 0.555, 0.565, -0.115);
    const standTopR = maxRadiusNearY(standingLowerGeo, 0.905, 0.915);
    expect(hemR.maxX).toBeGreaterThan(seatedTopR.maxX + 0.025);
    expect(hemR.maxX).toBeGreaterThan(standTopR.maxX + 0.025);
    expect(hemR.maxZ).toBeGreaterThan(seatedTopR.maxZ + 0.015);
    expect(hemR.maxZ).toBeGreaterThan(standTopR.maxZ + 0.015);

    // Verify face texture has dark realistic eye irises on front face & clean unmarked neutral skin on arm/hand patch
    const faceData = skinMat.map.image.data;
    const facePx = (u, v) => {
      const fx = Math.round(u * 511), fy = Math.round(v * 511); // flipY=false: row 0 = v=0
      const o = (fy * 512 + fx) * 4;
      return [faceData[o] / 255, faceData[o + 1] / 255, faceData[o + 2] / 255];
    };
    const eyeIris = facePx(0.25 + 0.046, 0.6085);
    const neutralPatch = facePx(0.78, 0.15);
    expect(eyeIris[0]).toBeLessThan(0.35);
    expect(neutralPatch[0]).toBeGreaterThan(0.92);

    // Verify 2x2 flag atlas Q0 is pure un-tinted B&W checkered (alpha=0) and Q1 has both team field (alpha=255) & crisp graphic (alpha=0)
    const flagData = flagMat.map.image.data;
    const flagPx = (x, y) => {
      const o = (y * 512 + x) * 4;
      return [flagData[o], flagData[o + 1], flagData[o + 2], flagData[o + 3]];
    };
    const q0White = flagPx(12, 12);
    const q0Black = flagPx(44, 12);
    expect(q0White[3]).toBe(0);
    expect(q0Black[3]).toBe(0);
    expect(q0White[0]).toBeGreaterThan(210);
    expect(q0Black[0]).toBeLessThan(45);
    const q1Team = flagPx(256 + 128, 20);
    const q1WhiteBand = flagPx(256 + 12, 128);
    expect(q1Team[3]).toBe(255);
    expect(q1WhiteBand[3]).toBe(0);
    expect(q1WhiteBand[0]).toBeGreaterThan(215);
    // Verify Q1 "APEX 27" is mirrored horizontally in UV so 'A' sits on trackside-left (uf ~ 0.818)
    const q1ApexA = flagPx(256 + Math.round((1.0 - 0.182) * 255), Math.round(0.64 * 255));
    expect(q1ApexA[3]).toBe(0);
    expect(q1ApexA[0]).toBeLessThan(80);
    // Verify Q3 diagonal slash is framed by crisp white racing pinstripes (0.036 < slashD < 0.056)
    const q3Pinstripe = flagPx(256 + Math.round(0.34 * 255), 256 + Math.round(0.546 * 255));
    expect(q3Pinstripe[3]).toBe(0);
    expect(q3Pinstripe[0]).toBeGreaterThan(215);

    // Far LOD finite bounds + aFarMask + keyed articulated far shader
    expect(farMesh.geometry.boundingSphere).not.toBeNull();
    expect(Number.isFinite(farMesh.geometry.boundingSphere.radius) && farMesh.geometry.boundingSphere.radius > 0).toBe(true);
    expect(farMesh.geometry.attributes.aFarMask?.itemSize).toBe(1);
    expect(farMesh.material.customProgramCacheKey?.()).toBe("ApexCrowdFarArticulated2026_v2");
    uniqueMats.add(farMesh.material);

    // Guard zero material.needsUpdate mutations across ALL crowd materials during live updates
    let needsUpdateWrites = 0;
    for (const mat of uniqueMats) {
      let val = false;
      Object.defineProperty(mat, "needsUpdate", {
        configurable: true,
        get: () => val,
        set: (v) => {
          needsUpdateWrites++;
          val = Boolean(v);
        },
      });
    }

    // Verify articulated base, shirt-atlas, flag-atlas & far shader compilation hooks and live carPos uniform updates
    const compileMock = (mat) => {
      const sh = {
        vertexShader: THREE.ShaderLib.standard.vertexShader,
        fragmentShader: THREE.ShaderLib.standard.fragmentShader,
        uniforms: {},
      };
      mat.onBeforeCompile(sh);
      return sh;
    };
    const nearShader = compileMock(firstArticulatedMat);
    const shirtShader = compileMock(shirtMat);
    const hairShader = compileMock(hairMat);
    const flagShader = compileMock(flagMat);
    const farShader = compileMock(farMesh.material);

    for (const sh of [nearShader, shirtShader, hairShader, flagShader]) {
      expect(sh.uniforms.uWindTime).toBeDefined();
      expect(sh.uniforms.uCarPos).toBeDefined();
      expect(sh.vertexShader).toContain("apexEvalCrowd");
      expect(sh.vertexShader).toContain("uCarPos");
      expect(sh.vertexShader).toContain("elevPitch");
      expect(sh.vertexShader).toContain("passWave");
      expect(sh.vertexShader).toContain("aAnim");
      expect(sh.vertexShader).toContain("aPivot");
      expect(sh.vertexShader).toContain("aCrowd");
      expect(sh.vertexShader).toContain("mix(0.22, -0.19, clapPulse)");
    }
    expect(shirtShader.vertexShader).toContain("isShortSleeve");
    expect(shirtShader.vertexShader).toContain("apexShirtSlot");
    expect(shirtShader.fragmentShader).toContain("vCrowdAO");
    expect(flagShader.vertexShader).toContain("apexFlagQ");
    expect(flagShader.fragmentShader).toContain("vFlagIsCloth");

    expect(farShader.uniforms.uWindTime).toBeDefined();
    expect(farShader.uniforms.uCarPos).toBeDefined();
    expect(farShader.vertexShader).toContain("uCarPos");
    expect(farShader.vertexShader).toContain("aFarMask");

    // Verify no inverted smoothstep(a, b, x) with literal a > b in ANY crowd vertex or fragment shader
    const smoothRe = /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
    for (const sh of [nearShader, shirtShader, hairShader, flagShader, farShader]) {
      for (const src of [sh.vertexShader, sh.fragmentShader]) {
        for (const m of src.matchAll(smoothRe)) {
          expect(Number(m[1])).toBeLessThan(Number(m[2]));
        }
      }
    }

    // Drive updateAmbience with live car positions (Vector3, array, and malformed NaN guard)
    ambGroup.userData.updateAmbience(4.25, 0.35, new THREE.Vector3(18.5, 1.2, -42.0));
    expect(nearShader.uniforms.uWindTime.value).toBeCloseTo(4.25, 6);
    expect(nearShader.uniforms.uCarPos.value.toArray()).toEqual([18.5, 1.2, -42.0]);
    expect(farShader.uniforms.uCarPos.value.toArray()).toEqual([18.5, 1.2, -42.0]);

    ambGroup.userData.updateAmbience(6.5, 0.8, [-12.0, 0.5, 33.25]);
    expect(nearShader.uniforms.uWindTime.value).toBeCloseTo(6.5, 6);
    expect(nearShader.uniforms.uCarPos.value.toArray()).toEqual([-12.0, 0.5, 33.25]);

    // NaN / Infinity carPos must never poison uCarPos
    ambGroup.userData.updateAmbience(7.0, 0.1, new THREE.Vector3(NaN, Infinity, 5));
    expect(nearShader.uniforms.uCarPos.value.toArray()).toEqual([-12.0, 0.5, 33.25]);
    expect(nearShader.uniforms.uCarPos.value.toArray().every(Number.isFinite)).toBe(true);

    expect(needsUpdateWrites).toBe(0);
  });
});
