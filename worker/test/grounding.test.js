import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack, buildTrackMeshes } from "../public/js/track.js";
import { buildAmbience } from "../public/js/ambience.js";
import { fenceCountdowns } from "../public/js/trackside-signs.js";
import { HERB_KINDS, rowOf } from "../public/js/nature-trees.js";
import { RaceEffects } from "../public/js/effects.js";
import {
  DestructionManager,
  COLLIDER_MATERIAL,
  DETACHABLE_PARTS,
} from "../public/js/destruction.js";
import { buildWorldLayout, COLLIDER_KIND } from "../public/js/world-colliders.js";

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

const HEAVY_TEST_TIMEOUT_MS = 120000; // each builds several complete worlds

const CIRCUITS = [
  ["week-902651", "../../assets/tracks/week-902651/track.bin"],
  ["club", "../../assets/tracks/club/track.bin"],
  ["gp", "../../assets/tracks/gp/track.bin"],
];

describe("Track and trackside terrain grounding", () => {
  it("counts down to the two Caldanche hairpins on their existing catch fences, including after impact and reset", () => {
    const track = loadTrack("../../assets/tracks/rot-916937/track.bin"), group = buildAmbience(track);
    const { layout, destructibleWorld } = group.userData, { distance, turns, boards } = layout.guide;
    const posts = group.getObjectByName("Perimeter uprights"), signs = group.getObjectByName("Circuit signs");
    const lamps = group.getObjectByName("Fence floodlights"), mounts = signs.userData.countdowns;
    expect(mounts.map(({ turn, meters }) => [turn, meters])).toEqual([[8, 150], [8, 100], [8, 50], [11, 150], [11, 100], [11, 50]]);
    expect(new Set(mounts.map(({ post }) => post)).size).toBe(6);
    const { position, normal } = signs.geometry.attributes;
    const physical = layout.signPlacements.length;
    expect(group.getObjectByName("Circuit marker supports").count).toBe(physical);
    expect(layout.signPlacements.filter((p) => p.meters)).toHaveLength(12);
    expect(position.count).toBe(physical * 6 + 18 * mounts.length + 24 * mounts.length); // three faces each, then the four folded edges of every tray
    const m = new THREE.Matrix4(), v = new THREE.Vector3();
    for (const [j, { turn, meters, post }] of mounts.entries()) {
      const { start, direction } = turns[turn - 1];
      expect(boards.some((b) => b.start === start)).toBe(false);
      const station = distance[start] - meters;
      const i = distance.findIndex((d) => d > station) - 1;
      const sample = (a) => new THREE.Vector3(...a[i]).lerp(new THREE.Vector3(...a[i + 1]), (station - distance[i]) / (distance[i + 1] - distance[i]));
      const tangent = sample(track.tangent).setY(0).normalize(), c = sample(track.center);
      posts.getMatrixAt(post, m);
      const delta = v.setFromMatrixPosition(m).sub(c);
      expect(Math.abs(delta.dot(tangent))).toBeLessThan(1.5);
      expect(direction * (delta.x * tangent.z - delta.z * tangent.x)).toBeGreaterThan(track.width[i] / 2 + 3);
      const first = physical * 6 + 18 * j;
      expect(v.fromBufferAttribute(normal, first).dot(tangent)).toBeLessThan(-0.95);
      expect(position.getY(first + 1)).toBeCloseTo(m.elements[13] + m.elements[5] / 2 - 0.08, 4);
    }
    // A hard preceding corner or missing post suppresses the whole set. There
    // must be no lone 150 m marker or countdown across a chicane.
    const kappa = layout.kappa.slice();
    kappa[turns[7].start - 40] = 0.03;
    expect(fenceCountdowns(track, { ...layout, kappa }, posts, lamps).map((p) => p.turn)).toEqual([11, 11, 11]);
    const blocked = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 1);
    posts.getMatrixAt(mounts[1].post, m);
    blocked.setMatrixAt(0, m);
    expect(fenceCountdowns(track, layout, posts, blocked).map((p) => p.turn)).toEqual([11, 11, 11]);

    const original = position.array.slice(), normals = normal.array.slice(), first = physical * 6;
    posts.getMatrixAt(mounts[0].post, m);
    const hit = v.setFromMatrixPosition(m).clone();
    hit.y = posts.userData.perimPostMeta[mounts[0].post].groundY + 0.58;
    const inward = new THREE.Vector3(...track.center[turns[7].start - 60]).sub(hit).setY(0).normalize();
    expect(destructibleWorld.deformArmco(hit, inward, 1.35, hit.clone().addScaledVector(inward, 2.5))).toBe(true);
    expect(position.array.slice(0, first * 3)).toEqual(original.slice(0, first * 3));
    expect(position.array.slice(first * 3)).not.toEqual(original.slice(first * 3));
    const middle = v.fromBufferAttribute(position, first + 1).lerp(new THREE.Vector3().fromBufferAttribute(position, first + 4), 0.5);
    posts.getMatrixAt(mounts[0].post, m);
    expect(middle.distanceTo(new THREE.Vector3(0, 0.5, 0).applyMatrix4(m))).toBeCloseTo(0.10, 3);
    destructibleWorld.resetDestructibles();
    expect(position.array).toEqual(original);
    expect(normal.array).toEqual(normals);
  }, HEAVY_TEST_TIMEOUT_MS);

  it("leans the debris fence over the road, stands it upright at the countdown boards, and marks the advertising boards a car scrapes", () => {
    const track = loadTrack("../../assets/tracks/rot-916937/track.bin"), group = buildAmbience(track);
    const fence = group.getObjectByName("Perimeter catch-fence mesh"), top = group.getObjectByName("Perimeter top rails");
    const posts = group.getObjectByName("Perimeter uprights"), mounts = group.getObjectByName("Circuit signs").userData.countdowns;
    const toRoad = (x, z) => Math.min(...track.center.map((c) => Math.hypot(c[0] - x, c[2] - z)));
    const m = new THREE.Matrix4(), spots = mounts.map(({ post }) => { posts.getMatrixAt(post, m); return [m.elements[12], m.elements[14], posts.userData.perimPostMeta[post].groundY]; });
    expect(spots).toHaveLength(6);
    for (const mesh of [fence, top]) {
      const { crank, perimDeform: { localH } } = mesh.userData, p = mesh.geometry.attributes.position;
      expect(crank.length).toBe(p.count * 3);
      let leaning = 0, upright = 0;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), z = p.getZ(i), near = spots.find((s) => Math.hypot(s[0] - x, s[1] - z) < 2);
        if (near) { upright++; expect(localH[i]).toBeLessThan(1.08 + 2.24 + 0.05); expect(p.getY(i) - near[2]).toBeLessThan(1.08 + 2.24 + 0.3); continue; }
        // the full fence ends 3.32 m up; what is higher is the part that leans, and it leans towards the road
        if (localH[i] < 3.6 || leaning++ % 40) continue;
        expect(toRoad(x, z)).toBeLessThan(toRoad(x - crank[i * 3], z - crank[i * 3 + 2]) - 0.2);
      }
      expect(leaning).toBeGreaterThan(400);
      expect(upright).toBeGreaterThan(20);
    }

    // The leaning mesh ends on a cable along the tips of the arms, not in the air
    {
      const fp = fence.geometry.attributes.position, tp = top.geometry.attributes.position, fh = fence.userData.perimDeform.localH, th = top.userData.perimDeform.localH;
      const cable = []; for (let i = 0; i < tp.count; i++) if (th[i] > 3.69) cable.push([tp.getX(i), tp.getY(i), tp.getZ(i)]);
      let edges = 0;
      for (let i = 0; i < fp.count; i++) {
        if (fh[i] < 3.715 || edges++ % 60) continue;
        expect(Math.min(...cable.map((c) => Math.hypot(c[0] - fp.getX(i), c[1] - fp.getY(i), c[2] - fp.getZ(i))))).toBeLessThan(0.03);
      }
      expect(edges).toBeGreaterThan(200);
    }

    // A scrape lands on the board that stands before the rail, not on the hidden rail behind it
    const boards = group.getObjectByName("Fence cloth"), b = boards.geometry.attributes.position, h = boards.userData.perimDeform.localH;
    let at = -1;
    for (let i = 8; i < b.count - 8 && at < 0; i += 2) if ([-8, -4, 0, 4, 8].every((k) => h[i + k] < 0.1) && Math.hypot(b.getX(i + 2) - b.getX(i), b.getZ(i + 2) - b.getZ(i)) > 0.5) at = i;
    expect(at).toBeGreaterThan(0);
    const foot = new THREE.Vector3().fromBufferAttribute(b, at), along = new THREE.Vector3().fromBufferAttribute(b, at + 2).sub(foot).setY(0).normalize();
    const out = new THREE.Vector3(-along.z, 0, along.x);
    if (toRoad(foot.x + out.x, foot.z + out.z) > toRoad(foot.x - out.x, foot.z - out.z)) out.negate();
    const hit = foot.clone().setY(foot.y + 0.5), car = hit.clone().addScaledVector(out, 2.5), pos = new THREE.Vector3(), normal = new THREE.Vector3();
    expect(group.userData.snapScuffToBarrier(hit, out, car, pos, normal)).toBe(1);
    const proud = pos.clone().sub(hit).dot(out);
    expect(proud).toBeGreaterThan(0.002);
    expect(proud).toBeLessThan(0.04);
    expect(normal.dot(out)).toBeGreaterThan(0.9);
  }, HEAVY_TEST_TIMEOUT_MS);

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
      const kerbMesh = trackGroup.getObjectByName("Kerbs");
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
      const astroMesh = trackGroup.getObjectByName("Astroturf");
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
          // Tyres of one stack are a centimetre or two out of line, so neighbouring cells count as well
          const kx = Math.round(p.x * 10), kz = Math.round(p.z * 10);
          const bot = p.y - s.y * 0.5;
          let key = `${kx},${kz}`;
          for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) if (colLowest.has(`${kx + a},${kz + c}`)) key = `${kx + a},${kz + c}`;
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

      // 4b. Grass is rooted in the land beside the road, never on it: mown patches, and the tall strip under the rail
      let tufts = 0;
      // What lies farther out in the desert lies on the canyon floor where that is drawn above the strip
      const floor = ambGroup.getObjectByName("Valley ground"), ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
      floor?.updateMatrixWorld(true);
      const drawnThere = (x, z, gy) => { if (!floor) return gy; ray.ray.origin.set(x, 500, z); const hit = ray.intersectObject(floor, false)[0]; return hit ? Math.max(gy, hit.point.y) : gy; };
      for (const f of ambGroup.userData.turf.fields) {
        const out = /^(Litter|Ground )/.test(f.mesh.name);
        for (let i = 0; i < f.count; i += 7) {
          const [x, y, z] = f.at(i);
          const gy = terrY(x, z);
          if (gy !== null) expect(Math.abs(y - (out && i % 49 === 0 ? drawnThere(x, z, gy) : out ? y : gy)), f.mesh.name).toBeLessThan(out ? 0.06 : 0.03);
          let road = Infinity;
          for (let k = 0; k < track.S; k++) road = Math.min(road, Math.hypot(x - track.center[k][0], z - track.center[k][2]) - track.width[k] / 2);
          expect(road, f.mesh.name).toBeGreaterThan(f.mesh.name === "Rough grass" && !ambGroup.userData.turf.dry ? 3 : 0.1);
          tufts++;
        }
      }
      expect(tufts).toBeGreaterThan(300);

      // 4c. Stands, camps, people and parked cars stand on the ground, not under the dunes of the canyon floor
      if (ambGroup.userData.biome === "moab") {
        const floor = ambGroup.getObjectByName("Valley ground");
        ambGroup.updateMatrixWorld(true);
        const ray = new THREE.Raycaster(), down = new THREE.Vector3(0, -1, 0);
        const covered = (x, y, z) => {
          ray.set(new THREE.Vector3(x, 400, z), down);
          const hit = ray.intersectObject(floor)[0];
          return hit ? hit.point.y - y : -Infinity;
        };
        for (const c of ambGroup.userData.worldColliders) if (c.item !== undefined) expect(covered(c.pos[0], c.pos[1] - c.half[1], c.pos[2]), c.tag).toBeLessThan(0.05);
        for (const d of [...ambGroup.userData.standDefs, ...(ambGroup.userData.banks || []), ...(ambGroup.userData.railCrowds || [])]) {
          expect(covered(d.base[0], ambGroup.userData.sampleGroundHeight(d.base[0], d.base[2]), d.base[2])).toBeLessThan(0.05);
        }
      }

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

      // 5c. Grass verge blades must NEVER poke within 1.2 m of tire-wall footprints or 0.35 m of apex bollards
      const bollardsMesh = ambGroup.getObjectByName("Apex bollards");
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
      for (const f of ambGroup.userData.turf.fields.filter((q) => q.mesh.name === "Grass verge" || q.mesh.name === "Loose stones")) {
        // How far the outermost corner of a card or stone lies from the middle of its patch
        const at = f.mesh.geometry.attributes.aAt, pos = f.mesh.geometry.attributes.position;
        let reach = 0;
        if (at) for (let k = 0; k < at.count; k++) reach = Math.max(reach, Math.hypot(at.getX(k), at.getY(k)) + at.getW(k) * 0.5);
        else for (let k = 0; k < pos.count; k++) reach = Math.max(reach, Math.hypot(pos.getX(k), pos.getZ(k)));
        expect(reach).toBeGreaterThan(0.4);
        for (let i = 0; i < f.count; i++) {
          const [gx, , gz] = f.at(i);
          for (const st of tireStacks) minGrassTireClear = Math.min(minGrassTireClear, Math.hypot(gx - st.x, gz - st.z) - st.r - reach);
          for (const bp of bollardPts) minGrassBollardClear = Math.min(minGrassBollardClear, Math.hypot(gx - bp.x, gz - bp.z) - reach);
        }
      }
      if (tireStacks.length) expect(minGrassTireClear).toBeGreaterThanOrEqual(1.19);
      if (bollardPts.length) expect(minGrassBollardClear).toBeGreaterThanOrEqual(0.34);

      // 6. Trees, bushes, ferns and herbs: present, and rooted a hand deep in the terrain
      let checkedUndergrowth = 0, onHills = 0;
      const firstHerb = rowOf(HERB_KINDS[0]), hills = ambGroup.getObjectByName("Valley ground"), plumb = new THREE.Raycaster(), straightDown = new THREE.Vector3(0, -1, 0);
      ambGroup.updateMatrixWorld(true);
      for (const t of ambGroup.userData.forest.planted) {
        const gy = terrY(t.x, t.z);
        // the trunk of a tree goes on below its foot
        const root = t.y - (t.row < firstHerb ? 0.6 * t.k : 0), fits = (h) => root <= h - 0.04 && t.y > h - 1.2;
        if (gy === null || fits(gy)) { if (gy !== null) checkedUndergrowth++; continue; }
        // Further out the hills and dunes are what is seen; every fourth is enough
        if (onHills++ % 4) continue;
        plumb.set(new THREE.Vector3(t.x, 900, t.z), straightDown);
        const h = plumb.intersectObject(hills)[0]?.point.y ?? -Infinity;
        expect(root).toBeLessThanOrEqual(h - 0.04);
        expect(t.y).toBeGreaterThan(h - 1.2);
      }
      expect(checkedUndergrowth).toBeGreaterThan(10);

      // 7. Circuit signs: face plane Z-clearance >= 12 mm from backing box (prevents 75m Z-fighting)
      const signSupports = ambGroup.getObjectByName("Circuit marker supports");
      const circuitSignsMesh = ambGroup.getObjectByName("Circuit signs");
      expect(signSupports).toBeTruthy();
      expect(circuitSignsMesh).toBeTruthy();
      expect(circuitSignsMesh.userData.countdowns).toEqual([]);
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
    }, HEAVY_TEST_TIMEOUT_MS);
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
  }, HEAVY_TEST_TIMEOUT_MS);

  it("lets sandstone stand proud of the ground instead of lying in it as a slab", () => {
    const layout = buildWorldLayout(loadTrack("../../assets/tracks/gp/track.bin"));
    const stones = layout.worldColliders.filter((c) => c.kind === COLLIDER_KIND.BOULDER && !c.tag);
    const high = stones.map((c) => c.pos[1] + c.half[1] - layout.sampleGroundHeight(c.pos[0], c.pos[2]));
    expect(stones.length).toBeGreaterThan(1000);
    expect(high.filter((h) => h < 0.25).length / stones.length).toBeLessThan(0.08);
    expect(stones.filter((c, i) => high[i] < 0.4 * Math.max(c.half[0], c.half[2])).length / stones.length).toBeLessThan(0.45);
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
      });
      // The trees stand all round the circuit, not in one corner of it
      for (const t of ambGroup.userData.forest.planted) {
        const at = new THREE.Sphere(new THREE.Vector3(t.x, t.y + t.H / 2, t.z), t.H / 2);
        if (canopyMeshes === 0) canopyUnion.copy(at);
        else canopyUnion.union(at);
        canopyMeshes++;
      }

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
  }, HEAVY_TEST_TIMEOUT_MS);
});

describe("Dynamic circuit VFX, shader uniform & prewarm contracts", () => {
  it("puts Tannenhain's physical groove and basins on the asphalt, paint and kerbs", () => {
    const track = loadTrack("../../assets/tracks/rot-916938/track.bin");
    const group = buildTrackMeshes(track), road = group.userData;
    const asphalt = group.children.find(o => o.material === road.asphaltMat);
    const { aRoadData, aRoadPhys, position, uv } = asphalt.geometry.attributes;
    const rows = position.count / (track.S + 1);
    expect(rows).toBe(11);
    for (let j = 0; j < rows; j++) {
      const v = 107 * rows + j;
      expect(aRoadPhys.getY(v) - aRoadData.getW(v)).toBeCloseTo(1.04698741, 5);
      expect(aRoadData.getW(j + rows * track.S)).toBe(aRoadData.getW(j));
    }

    const compile = material => {
      const lib = material.isMeshPhysicalMaterial ? THREE.ShaderLib.physical : THREE.ShaderLib.standard;
      const shader = { vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader, uniforms: {} };
      material.onBeforeCompile(shader);
      return shader;
    };
    const { fragmentShader, uniforms } = compile(road.asphaltMat);
    expect(fragmentShader).toContain("apexPuddle = roadWaterDepth( apexWp, apexLatEdge )");
    expect(fragmentShader).toMatch(/polish\s*= 1.0 - smoothstep\( 1.1, 2.0, abs\( apexLine \) \)/);
    expect(fragmentShader).toContain("apexBaseRubber = vRoadData.x * polish");
    expect(fragmentShader).toContain("apexGroove = 1.0 - smoothstep( 0.9, 2.2, abs( apexLine ) )");
    expect(fragmentShader).toContain("uRoadRain * apexGroove");
    expect(fragmentShader).not.toMatch(/apexPuddle\s*[*+\-/]=/);
    const field = fragmentShader.match(/float roadWaterDepth\([^}]+}/)[0];
    const kerb = compile(road.kerbMat);
    expect(kerb.fragmentShader).toContain(field);
    expect(kerb.uniforms.uRoadRain).toBe(uniforms.uRoadRain);
    const painted = group.children.filter(o => {
      const key = o.material?.customProgramCacheKey?.() || "";
      return key.startsWith("ApexWetRoadMarking") || key.startsWith("TracksideEdge");
    });
    expect(painted.map(o => o.name)).toEqual(expect.arrayContaining(["Road edge", "Road marks", "Starting grid"]));
    for (const mesh of painted) {
      const shader = compile(mesh.material);
      expect(shader.uniforms.uRoadRain).toBe(uniforms.uRoadRain);
      expect(shader.fragmentShader).toContain(field);
      expect(shader.fragmentShader).toContain("roadWaterDepth(vAtmoWorldPos.xz, abs(vMarkFraction))");
      const { aGridLane, aRoadFraction, position } = mesh.geometry.attributes;
      if (mesh.isInstancedMesh) expect(aGridLane.count).toBe(mesh.count);
      else {
        expect(aRoadFraction.count).toBe(position.count);
        expect(aRoadFraction.array.every(Number.isFinite)).toBe(true);
      }
    }

    // Sample the compiled shader's wave coefficients at real ribbon vertices.
    // road_query then road_water_depth(&query, 1) at 8779a91 supplies the
    // references. GLSL sin differs slightly from normalized Box3D sine.
    const [a, b, weights] = Array.from(field.matchAll(/vec2\(([-.\d]+),\s*([-.\d]+)\)/g),
      ([, x, y]) => new THREE.Vector2(Number(x), Number(y)));
    const [margin, basin] = Array.from(field.matchAll(/smoothstep\(([.\d]+),\s*([.\d]+),/g),
      ([, lo, hi]) => x => THREE.MathUtils.smoothstep(x, Number(lo), Number(hi)));
    const depth = (i, j) => {
      const v = i * rows + j, xz = new THREE.Vector2(position.getX(v), position.getZ(v));
      const waves = new THREE.Vector2(Math.sin(xz.dot(a)), Math.sin(xz.dot(b)));
      return uniforms.uRoadRain.value * margin(Math.abs(uv.getY(v) * 2 - 1)) * basin(waves.dot(weights));
    };
    road.updateSurface(1);
    for (const [i, j, native] of [
      [12, 10, 1], [16, 0, 1], [7, 0, .28249007], [15, 1, .36721301], [24, 2, .41702044],
      [3, 8, .39648113], [3, 9, .29755563], [11, 10, .38384640],
      [2, 3, 0], [50, 5, 0], [98, 7, 0], // high basin wave inside the drained centre
    ]) expect(Math.abs(depth(i, j) - native)).toBeLessThan(.004);
    road.updateSurface(.5);
    expect(depth(12, 10)).toBeCloseTo(.5, 6);
    road.updateSurface(0, 20, .62);
    expect(uniforms.uWetness.value).toBe(.62);
    expect(depth(12, 10)).toBe(0);
  }, HEAVY_TEST_TIMEOUT_MS);

  it("updates Digi-Flag uniform via setFlagMode(0/1/2/3/null) with zero material.needsUpdate mutations", () => {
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
  }, HEAVY_TEST_TIMEOUT_MS);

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
  }, HEAVY_TEST_TIMEOUT_MS);

  it("arms non-degenerate in-frustum VFX primitives on setPrewarm(true, anchorPos) and cleanly resets on false", () => {
    const scene = new THREE.Scene();
    const fx = new RaceEffects(scene);
    expect(fx._flameLight.visible).toBe(true);
    expect(fx._flameLight.distance).toBeCloseTo(2.3, 4); // farther, and it lights the dash through the car
    expect(fx._crashLight.visible).toBe(true);
    expect(fx._crashLight.distance).toBeCloseTo(14, 4);
    expect(fx._crashLight.decay).toBeCloseTo(2, 4);
    expect(fx._crashLight.intensity).toBe(0);
    expect(fx._flameOuterMat.uniforms.uLength.value).toBeCloseTo(0.38, 4);
    expect(fx._flameInnerMat.uniforms.uLength.value).toBeCloseTo(0.28, 4);

    const anchor = new THREE.Vector3(10.5, 2.25, -6.0);
    fx.setPrewarm(true, anchor);

    expect(fx._flameLight.visible).toBe(true);
    expect(fx._flameLight.intensity).toBe(0);
    expect(fx._crashLight.visible).toBe(true);
    expect(fx._crashLight.intensity).toBe(0);

    const m4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();

    for (const im of [
      fx._smokeMesh, fx._sparkMesh, fx._pebbleMesh, fx._rainMesh,
      fx._fireMesh, fx._wallScuffMesh, fx._turfGougeMesh, fx._visorShrapnelMesh,
    ]) {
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
    expect(fx._crashLight.visible).toBe(true);
    expect(fx._crashLight.intensity).toBe(0);
    for (const im of [
      fx._smokeMesh, fx._sparkMesh, fx._pebbleMesh, fx._rainMesh,
      fx._fireMesh, fx._wallScuffMesh, fx._turfGougeMesh, fx._visorShrapnelMesh,
    ]) {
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

  it("seats people through crowd-mesh.js, passes reactions on and shares one set of merged meshes between all stands", () => {
    const track = loadTrack("../../assets/tracks/week-902651/track.bin");
    const amb = buildAmbience(track);
    const ud = amb.userData;

    // Every stand has people, seats that CrowdLife can fill, and the seat grid of the layout contract
    expect(ud.crowdStands.length).toBe(ud.standDefs.length);
    expect(ud.crowdStands.length).toBeGreaterThanOrEqual(2);
    for (const st of ud.crowdStands) {
      expect(st.columns).toBe(Math.floor((st.L - 1.2) / 0.635));
      expect(st.emptySeats.length).toBeGreaterThan(0);
      expect(st.aisleXs.length).toBeGreaterThan(0);
      for (const x of st.aisleXs) expect(Math.abs(x)).toBeLessThan(st.L * 0.5);
      expect(st.depth).toBeCloseTo(st.tiers * st.stepD, 6);
      expect(st.group.parent).toBe(ud.crowdSystem.group);
    }
    expect(ud.crowdSystem.stats.people).toBeGreaterThan(400);
    expect(ud.grandstands.length).toBe(ud.standDefs.length);

    // The structure is merged per material and map square: far fewer meshes than parts
    const venue = [];
    amb.traverse((o) => { if (/^(Venue|Stand (canopy|front))/.test(o.name)) venue.push(o); });
    const byName = new Map();
    for (const o of venue) byName.set(o.name, (byName.get(o.name) || 0) + 1);
    for (const name of ["Venue concrete", "Venue steelwork", "Venue fittings"]) expect(byName.get(name)).toBeLessThanOrEqual(ud.standDefs.length);
    for (const name of ["Stand front panels", "Stand front boards", "Stand front glass"]) expect(byName.get(name)).toBe(1);
    for (const o of venue) {
      expect(o.geometry.boundingSphere?.radius ?? 0).toBeLessThan(600);
      const p = o.geometry.attributes.position.array, nr = o.geometry.attributes.normal.array;
      for (let i = 0; i < p.length; i++) if (!Number.isFinite(p[i]) || !Number.isFinite(nr[i])) throw new Error(`${o.name}: bad vertex ${i}`);
    }
    // Triangles face the same way as their normals (a flipped one would be a hole)
    for (const o of venue) {
      if (!o.name.startsWith("Venue")) continue;
      const g = o.geometry, idx = g.index.array, pos = g.attributes.position, nrm = g.attributes.normal;
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
      let bad = 0;
      for (let i = 0; i < idx.length; i += 3) {
        a.fromBufferAttribute(pos, idx[i]); b.fromBufferAttribute(pos, idx[i + 1]); c.fromBufferAttribute(pos, idx[i + 2]);
        b.sub(a); c.sub(a); b.cross(c);
        if (b.lengthSq() < 1e-12) continue;
        n.fromBufferAttribute(nrm, idx[i]);
        if (b.normalize().dot(n) < 0.2) bad++;
      }
      expect(bad).toBe(0);
    }

    // Reactions, cheering (negative = hush) and cars reach the shared uniforms; bad numbers never do
    let writes = 0;
    amb.traverse((o) => {
      for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) {
        const desc = Object.getOwnPropertyDescriptor(m, "needsUpdate");
        if (!desc) Object.defineProperty(m, "needsUpdate", { configurable: true, get: () => false, set: () => { writes++; } });
      }
    });
    const { react, cars, clear } = ud.crowdSystem.uniforms;
    expect(ud.crowdReaction).toBe(react);
    ud.setCrowdReaction({ shock: 0.8, panicPos: new THREE.Vector3(1, 2, 3), panicRadius: 18, panicIntensity: 1, wavePhase: 0.5, waveActive: 1 });
    expect(react.uCrowdShock.value).toBeCloseTo(0.8, 6);
    ud.setCrowdReaction({ shock: NaN, panicIntensity: 0, waveActive: 0 });
    expect(react.uCrowdShock.value).toBeCloseTo(0.8, 6);
    ud.setCrowdCheer(-0.6);
    ud.updateAmbience(4.25, 0.35, new THREE.Vector3(18.5, 1.2, -42.0));
    ud.setCrowdCheer(0);
    ud.setCrowdCars(new Float32Array([5, 1, 6, 40]), 1);
    expect(cars.value[0].toArray()).toEqual([5, 1, 6, 40]);
    ud.setCrowdClear(7, 1, 8, 4, 0.5, 1);
    expect(clear.value[1].toArray()).toEqual([7, 8, 4, 0.5]);
    ud.setCrowdClear(0, 0, 0, 0, 0, 1);
    ud.updateAmbience(6.5, 0.8, [-12.0, 0.5, 33.25]);
    ud.updateAmbience(7.0, 0.1, new THREE.Vector3(NaN, Infinity, 5));
    ud.focusVerge?.(new THREE.PerspectiveCamera());
    expect(writes).toBe(0);
  }, HEAVY_TEST_TIMEOUT_MS);
});

describe("Full-world trackside colliders, destructible world, 6-DOF debris & damage VFX", () => {
  it("draws the guard rails near the camera in full, far ones plainly, and leaves no hole between the two", () => {
    const track = loadTrack("../../assets/tracks/week-902651/track.bin"), amb = buildAmbience(track), C = track.center;
    amb.updateMatrixWorld(true);
    const rail = amb.getObjectByName("Perimeter rails"), far = amb.getObjectByName("Perimeter rails far");
    const pos = rail.geometry.attributes.position.array, index = rail.geometry.index.array, whole = index.length / 2;
    expect(far.geometry.attributes.position).toBe(rail.geometry.attributes.position); // a dent shows in both
    const eye = new THREE.PerspectiveCamera(62, 16 / 9, 0.1, 3000), view = new THREE.Frustum(), p = new THREE.Vector3();
    /** First rings of the pieces drawn, 12 corners to a ring */
    const rings = (mesh) => {
      mesh.onBeforeRender(null, null, eye);
      const { drawRange: r, index: list } = mesh.geometry, set = new Set();
      expect(r.start + r.count).toBeLessThanOrEqual(list.count);
      for (let i = r.start; i < r.start + r.count; i += 3) set.add(Math.floor(Math.min(list.array[i], list.array[i + 1], list.array[i + 2]) / 12));
      return set;
    };
    let drawn = 0, plain = 0;
    for (let q = 0; q < 24; q++) {
      const at = Math.floor(q / 24 * C.length), a = C[at], b = C[(at + 4) % C.length];
      eye.fov = q % 5 === 4 ? 20 : 62;
      eye.position.set(a[0], a[1] + (q % 3 === 2 ? 14 : 2), a[2]);
      eye.lookAt(b[0], a[1] + 1.5, b[2]);
      eye.updateProjectionMatrix();
      eye.updateMatrixWorld(true);
      view.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse));
      const near = rings(rail);
      drawn += rail.geometry.drawRange.count + (far.onBeforeRender(null, null, eye), far.geometry.drawRange.count);
      const distant = rings(far), reach = 120 * Math.max(1, eye.projectionMatrix.elements[5] / 1.7), holes = [], checked = new Set();
      for (let i = 0; i < whole; i += 3) {
        const ring = Math.floor(Math.min(index[i], index[i + 1], index[i + 2]) / 12);
        if (checked.has(ring) || near.has(ring) || !view.containsPoint(p.fromArray(pos, ring * 36))) continue;
        checked.add(ring);
        plain++;
        if (p.distanceTo(eye.position) < reach || !(distant.has(ring) || distant.has(ring - 1) || distant.has(ring - 2))) holes.push(ring);
      }
      expect(holes, `place ${q}`).toEqual([]);
    }
    expect(plain).toBeGreaterThan(5000);
    expect(drawn / 24).toBeLessThan(whole * 0.2);
  }, HEAVY_TEST_TIMEOUT_MS);

  it("draws less of the world on the lower steps, never less of what a car can hit, and all of it again on the high step", () => {
    for (const path of ["../../assets/tracks/week-902651/track.bin", "../../assets/tracks/gp/track.bin"]) {
      const amb = buildAmbience(loadTrack(path)), { setDetail, worldColliders, gravelMask } = amb.userData;
      const eye = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 3000);
      const c = worldColliders.find((w) => w.kind !== undefined) ?? worldColliders[0];
      // What grows is picked for the camera, so it is counted all round the lap; the last place is where the rest is looked at
      const lap = loadTrack(path), places = [0, 1, 2, 3].map((q) => lap.center[Math.floor((q * lap.S) / 4)]).concat([c.pos]);
      const solids = JSON.stringify(worldColliders.map((w) => [w.kind, w.pos, w.half]));
      const plants = []; // patches of grass and trees picked for the camera, step by step
      const pickers = new Map(); // one entry per kind of patch or tree, compared like the meshes
      const picker = (name) => { if (!pickers.has(name)) pickers.set(name, { name, userData: {} }); return pickers.get(name); };
      const drawn = () => {
        const list = new Map(), here = [];
        for (const [x, y, z] of places) {
          eye.position.set(x, y + 2, z);
          eye.updateMatrixWorld();
          amb.userData.focusVerge?.(eye);
          const picked = [...amb.userData.turf.fields.map((f) => [f.mesh.name, f.seen]), ...Object.entries(amb.userData.forest.seen()).map(([name, k]) => [`Trees picked: ${name}`, k])];
          for (const [name, k] of picked) {
            here.push(k);
            list.set(picker(name), (list.get(picker(name)) ?? 0) + k);
          }
        }
        plants.push(here);
        amb.traverse((o) => { if (o.isMesh) list.set(o, (o.visible ? 1 : 0) * (o.isInstancedMesh ? o.count : Math.min(o.geometry.drawRange.count, o.geometry.index?.count ?? o.geometry.attributes.position.count))); });
        return list;
      };
      const high = drawn();
      let before = high;
      for (const level of ["medium", "low"]) {
        setDetail(level);
        const now = drawn();
        let fewer = 0;
        for (const [o, k] of now) {
          expect(k, `${o.name} on ${level}`).toBeLessThanOrEqual(before.get(o));
          if (k === before.get(o)) continue;
          fewer++;
          expect(o.name).toMatch(/^(Grass verge|Rough grass|Loose stones|Litter under plants|Ground (log|stump|rocks)|Trees picked|Far (spruce|broadleaf) wood|Valley (timber|trunks)|Tire wall|Crowd|Bank|Rail|Pit|Race|Camp|Town|Venue fittings)/);
          if (o.name === "Valley trunks" && k === 0) {
            // thinner than a pixel from here, not left out
            expect(o.visible || o.boundingSphere.distanceToPoint(eye.position)).not.toBeLessThan(100);
            continue;
          }
          if (o.userData.thin) expect(k === 0 && level === "low" ? o.userData.thin.keep : Math.min(k, o.userData.thin.keep)).toBe(k === 0 ? 0 : o.userData.thin.keep);
        }
        expect(fewer).toBeGreaterThan(3);
        before = now;
      }
      expect(JSON.stringify(worldColliders.map((w) => [w.kind, w.pos, w.half]))).toBe(solids);
      expect(amb.userData.worldColliders).toBe(worldColliders);
      setDetail("high");
      for (const [o, k] of drawn()) expect(k, o.name).toBe(high.get(o));

      // Whatever share of the instances is drawn, the places are all different and all taken
      amb.traverse((o) => {
        if (!o.userData.thin) return;
        const places = new Set(), m = o.instanceMatrix.array;
        for (let i = 0; i < o.userData.thin.all; i++) places.add(m.slice(i * 16 + 12, i * 16 + 15).join());
        expect(places.size, o.name).toBeGreaterThan(o.userData.thin.all * 0.98);
      });
      // Grass and near trees reach less far on every lower step and come back whole
      const [full, medium, low, again] = plants;
      expect(full.reduce((a, b) => a + b, 0)).toBeGreaterThan(20);
      full.forEach((k, i) => {
        expect(medium[i]).toBeLessThanOrEqual(k);
        expect(low[i]).toBeLessThanOrEqual(medium[i]);
        expect(again[i]).toBe(k);
      });
      expect(low.reduce((a, b) => a + b, 0)).toBeLessThan(full.reduce((a, b) => a + b, 0));
      // Gravel to the left or right of a station, for the sound of the wheels
      expect(gravelMask).toBeInstanceOf(Uint8Array);
      expect(gravelMask.some((v) => v === 1)).toBe(true);
      expect(gravelMask.every((v) => v === 0 || v === 1)).toBe(true);
    }
  });

  it("exports bounded worldColliders covering every trackside structure, destructibleWorld API & sampleGroundHeight across all circuits", () => {
    for (const [name, relPath] of CIRCUITS) {
      const track = loadTrack(relPath);
      const ambGroup = buildAmbience(track);

      const colliders = ambGroup.userData.worldColliders;
      expect(Array.isArray(colliders)).toBe(true);
      expect(colliders.length).toBeGreaterThan(80);
      expect(colliders.length).toBeLessThanOrEqual(4096);

      const byKind = new Map();
      const seenIds = new Set();
      for (const c of colliders) {
        expect(Number.isInteger(c.id) && c.id > 0 && c.id < 0x80000000).toBe(true);
        expect(seenIds.has(c.id)).toBe(false);
        seenIds.add(c.id);
        expect(c.kind).toBeGreaterThanOrEqual(0);
        expect(c.kind).toBeLessThanOrEqual(COLLIDER_KIND.MOVABLE);
        if (c.kind === COLLIDER_KIND.MOVABLE) expect(c.mass > 0 && c.breakSpeed > 0).toBe(true);
        expect(c.material).toBeGreaterThanOrEqual(0);
        expect(c.material).toBeLessThanOrEqual(6);
        expect(Number.isFinite(c.yaw)).toBe(true);
        for (let a = 0; a < 3; a++) {
          expect(Number.isFinite(c.pos[a])).toBe(true);
          expect(Number.isFinite(c.half[a])).toBe(true);
          expect(c.half[a]).toBeGreaterThanOrEqual(0.05);
          expect(c.half[a]).toBeLessThan(120);
        }
        byKind.set(c.kind, (byKind.get(c.kind) ?? 0) + 1);
      }

      // Must include concrete structures (grandstands, pit complex, gantry legs), floodlights,
      // breakable marshal/flag posts, foam brake boards, apex bollards, trees & straight guardrails
      expect(byKind.get(COLLIDER_KIND.CONCRETE_WALL)).toBeGreaterThanOrEqual(4);
      expect(byKind.get(COLLIDER_KIND.FLOODLIGHT_MAST)).toBeGreaterThanOrEqual(8);
      expect(byKind.get(COLLIDER_KIND.BREAKABLE_POST)).toBeGreaterThanOrEqual(4);
      expect(byKind.get(COLLIDER_KIND.FOAM_BOARD)).toBeGreaterThanOrEqual(6);
      expect(byKind.get(COLLIDER_KIND.FLEX_BOLLARD)).toBeGreaterThanOrEqual(1);
      expect(byKind.get(COLLIDER_KIND.ARMCO_RAIL)).toBeGreaterThanOrEqual(4);
      expect(byKind.get(COLLIDER_KIND.TREE_TRUNK)).toBeGreaterThanOrEqual(20);
      if (name === "gp") {
        expect(byKind.get(COLLIDER_KIND.BOULDER)).toBeGreaterThanOrEqual(15);
      }

      // sampleGroundHeight must return finite terrain elevations along centerline & handle NaN cleanly
      const sampleH = ambGroup.userData.sampleGroundHeight;
      expect(typeof sampleH).toBe("function");
      for (let i = 0; i < track.S; i += Math.max(1, Math.floor(track.S / 12))) {
        const c = track.center[i];
        const gy = sampleH(c[0], c[2]);
        expect(Number.isFinite(gy)).toBe(true);
        expect(Math.abs(gy - c[1])).toBeLessThan(1.5);
      }
      expect(Number.isFinite(sampleH(NaN, Infinity))).toBe(true);

      // destructibleWorld API contract
      const dw = ambGroup.userData.destructibleWorld;
      expect(typeof dw?.deformArmco).toBe("function");
      expect(typeof dw?.hitTireStack).toBe("function");
      expect(typeof dw?.breakObject).toBe("function");
      expect(typeof dw?.resetDestructibles).toBe("function");
    }
  }, HEAVY_TEST_TIMEOUT_MS);

  it("deforms Armco, ejects/compresses tire stacks, breaks boards/bollards/posts/floodlights & restores 100% cleanly with zero material.needsUpdate", () => {
    const track = loadTrack("../../assets/tracks/week-902651/track.bin");
    const ambGroup = buildAmbience(track);
    const colliders = ambGroup.userData.worldColliders;
    const dw = ambGroup.userData.destructibleWorld;

    // Guard zero material.needsUpdate writes across the entire ambience scene graph
    const mats = new Set();
    ambGroup.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      for (const m of (Array.isArray(o.material) ? o.material : [o.material])) mats.add(m);
    });
    let matNeedsUpdateWrites = 0;
    for (const m of mats) {
      let val = false;
      Object.defineProperty(m, "needsUpdate", {
        configurable: true,
        get: () => val,
        set: (v) => { matNeedsUpdateWrites++; val = Boolean(v); },
      });
    }

    // 1. Armco deformation & exact bitwise reset
    const armcoMesh = ambGroup.getObjectByName("Armco");
    expect(armcoMesh).toBeTruthy();
    const origArmcoPos = Float32Array.from(armcoMesh.geometry.attributes.position.array);
    const origArmcoNorm = Float32Array.from(armcoMesh.geometry.attributes.normal.array);
    const armcoProp = track.props.find((p) => p.type === 1);
    expect(armcoProp).toBeTruthy();
    const dented = dw.deformArmco(armcoProp.pos, [0, 0, 1], 1.2);
    expect(dented).toBe(true);
    let movedVerts = 0;
    const afterArmcoPos = armcoMesh.geometry.attributes.position.array;
    for (let i = 0; i < origArmcoPos.length; i += 3) {
      if (Math.hypot(afterArmcoPos[i] - origArmcoPos[i], afterArmcoPos[i + 1] - origArmcoPos[i + 1], afterArmcoPos[i + 2] - origArmcoPos[i + 2]) > 1e-4) {
        movedVerts++;
      }
    }
    expect(movedVerts).toBeGreaterThan(6);

    // 2. Tire stack hit -> throws a handful of road-sized tyres, more the harder the hit, & shoves the rest
    const tirePropIdx = track.props.findIndex((p) => p.type === 0);
    expect(tirePropIdx).toBeGreaterThanOrEqual(0);
    const tireProp = track.props[tirePropIdx];
    const ejectedTires = dw.hitTireStack(tirePropIdx, tireProp.pos, [1, 0, 0], 1.1);
    expect(ejectedTires.length).toBeGreaterThanOrEqual(2);
    expect(ejectedTires.length).toBeLessThanOrEqual(12);
    for (const t of ejectedTires) expect(t.radius > 0.32 && t.radius < 0.37).toBe(true);
    for (const t of ejectedTires) {
      expect(t.pos.every(Number.isFinite)).toBe(true);
      expect(Number.isFinite(t.color)).toBe(true);
    }

    // 3. Foam board break -> hides both support matrix & sign face vertices
    const boardCol = colliders.find((c) => c.kind === COLLIDER_KIND.FOAM_BOARD);
    expect(boardCol).toBeTruthy();
    const signSupports = ambGroup.getObjectByName("Circuit marker supports");
    const signsMesh = ambGroup.getObjectByName("Circuit signs");
    const origSupportArr = Float32Array.from(signSupports.instanceMatrix.array);
    const origSignVerts = Float32Array.from(signsMesh.geometry.attributes.position.array);
    const brokenBoard = dw.breakObject(boardCol.id, boardCol.pos, [20, 0, 0]);
    expect(brokenBoard?.type).toBe("foam_board");
    expect(dw.breakObject(boardCol.id, boardCol.pos, [20, 0, 0])).toBeNull(); // idempotent

    // 4. Apex bollard, marshal post & floodlight mast breaks
    const bollardCol = colliders.find((c) => c.kind === COLLIDER_KIND.FLEX_BOLLARD);
    const postCol = colliders.find((c) => c.kind === COLLIDER_KIND.BREAKABLE_POST);
    const floodCol = colliders.find((c) => c.kind === COLLIDER_KIND.FLOODLIGHT_MAST);
    expect(dw.breakObject(bollardCol.id, bollardCol.pos, [15, 0, 5])?.type).toBe("flex_bollard");
    expect(dw.breakObject(postCol.id, postCol.pos, [22, 0, 0])).toBeTruthy();
    expect(dw.breakObject(floodCol.id, floodCol.pos, [35, 0, 0])?.type).toBe("floodlight");

    // 5. Instant resetDestructibles restores 100% of pristine geometry & matrices!
    dw.resetDestructibles();
    for (let i = 0; i < origArmcoPos.length; i++) {
      expect(armcoMesh.geometry.attributes.position.array[i]).toBe(origArmcoPos[i]);
    }
    for (let i = 0; i < origArmcoNorm.length; i++) {
      expect(armcoMesh.geometry.attributes.normal.array[i]).toBe(origArmcoNorm[i]);
    }
    for (let i = 0; i < origSupportArr.length; i++) {
      expect(signSupports.instanceMatrix.array[i]).toBe(origSupportArr[i]);
    }
    for (let i = 0; i < origSignVerts.length; i++) {
      expect(signsMesh.geometry.attributes.position.array[i]).toBe(origSignVerts[i]);
    }
    expect(matNeedsUpdateWrites).toBe(0);
  }, HEAVY_TEST_TIMEOUT_MS);

  it("breaks, topples and moves every kind of object, and a reset leaves the world exactly as a fresh one", () => {
    const track = loadTrack("../../assets/tracks/week-902651/track.bin");
    const amb = buildAmbience(track);
    const ud = amb.userData, dw = ud.destructibleWorld;
    const farAway = { position: new THREE.Vector3(0, 900, 0) };

    // Everything a crash can change: matrices, vertex data, colours, visibility and the shader values behind them
    const hash = (a) => {
      let h = 2166136261;
      const v = new Uint32Array(a.buffer, a.byteOffset, a.byteLength >> 2);
      for (let i = 0; i < v.length; i++) h = Math.imul(h ^ v[i], 16777619);
      return h >>> 0;
    };
    const uniformsOf = (name, keys) => {
      const shader = { uniforms: {}, vertexShader: "", fragmentShader: "" };
      amb.getObjectByName(name).material.onBeforeCompile(shader);
      return keys.map((k) => shader.uniforms[k].value);
    };
    const uniforms = [
      ...uniformsOf("Perimeter catch-fence mesh", ["uFenceTearAt", "uFenceTearDir", "uFenceRippleState"]),
      ...uniformsOf("Venue steelwork", ["uWreckAt", "uWreckDir", "uWreckPush"]),
    ].flat();
    const snapshot = () => {
      const out = new Map();
      let n = 0;
      amb.traverse((o) => {
        const key = `${n++}:${o.name}`, parts = [o.visible];
        if (o.name.startsWith("Hot-air") || o.name === "TV helicopter") return;
        parts.push(o.matrix.elements.map((v) => Math.fround(v)).join());
        if (o.isInstancedMesh) {
          parts.push(o.count, hash(o.instanceMatrix.array));
          if (o.instanceColor) parts.push(hash(o.instanceColor.array));
        }
        if (o.isMesh) {
          for (const [k, a] of Object.entries(o.geometry.attributes)) if (a.array.byteLength % 4 === 0) parts.push(`${k}${hash(a.array)}`);
        }
        out.set(key, parts.join("|"));
      });
      out.set("uniforms", uniforms.map((u) => u.toArray().join()).join("|"));
      return out;
    };
    const changed = (a, b) => [...a].filter(([k, v]) => b.get(k) !== v).map(([k]) => k.replace(/^\d+:/, ""));

    ud.focusVerge(farAway);
    ud.updateAmbience(10, 0, [0, -500, 0]);
    const fresh = snapshot();

    // 1. Every movable is known by its collider, has a drawer and reports what it is
    const byTag = new Map();
    for (const [id, m] of ud.movables) {
      const c = ud.worldColliders[id - 1];
      expect(c.id).toBe(id);
      expect(m.tag, `collider ${id}`).toBe(c.tag);
      if (!byTag.has(m.tag)) byTag.set(m.tag, []);
      byTag.get(m.tag).push(c);
    }
    for (const tag of ["stand_panel", "floodlight", "marshal_post", "flag_pole", "windsock", "foam_board", "flex_bollard"]) {
      expect(byTag.get(tag)?.length, tag).toBeGreaterThan(0);
      const drawn = byTag.get(tag).length;
      expect(drawn, tag).toBe(ud.worldColliders.filter((c) => c.tag === tag).length);
    }

    // 2. A pushed stand panel is drawn where the physics has it, turned the same way
    const panel = byTag.get("stand_panel")[1], wall = amb.getObjectByName("Stand front panels");
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, panel.yaw + 0.3, 0.1, "YXZ"));
    const goal = [panel.pos[0] + 1.2, panel.pos[1] - 0.2, panel.pos[2] - 0.7];
    const m4 = new THREE.Matrix4(), p = new THREE.Vector3(), rot = new THREE.Quaternion(), scl = new THREE.Vector3();
    const nearest = (at) => {
      let best = null, bd = 1e9;
      for (let i = 0; i < wall.count; i++) {
        wall.getMatrixAt(i, m4);
        const d = p.setFromMatrixPosition(m4).distanceTo(new THREE.Vector3(...at));
        if (d < bd) { bd = d; best = i; }
      }
      return { i: best, d: bd };
    };
    // The box the car meets also covers the glass on top, so its middle is a little higher
    const { i: which, d: restGap } = nearest(panel.pos);
    expect(restGap).toBeLessThan(0.6);
    wall.getMatrixAt(which, m4);
    m4.decompose(p, rot, scl);
    const restYaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), panel.yaw);
    const turn = q.clone().multiply(restYaw.clone().invert());
    const wantAt = p.clone().sub(new THREE.Vector3(...panel.pos)).applyQuaternion(turn).add(new THREE.Vector3(...goal));
    const wantRot = turn.clone().multiply(rot);
    dw.breakObject(panel.id, panel.pos, [0, 0, 24]);
    expect(dw.setObjectPose(panel.id, goal, [q.x, q.y, q.z, q.w])).toBe(true);
    wall.getMatrixAt(which, m4);
    m4.decompose(p, rot, scl);
    expect(p.distanceTo(wantAt)).toBeLessThan(1e-3);
    expect(rot.angleTo(wantRot)).toBeLessThan(1e-3);
    expect(dw.setObjectPose(999999, goal, [0, 0, 0, 1])).toBe(false);

    // 3. Nothing appears broken at once: the crack, the sagging tier and the falling mast grow over time
    const wreck = uniformsOf("Venue steelwork", ["uWreckDir"])[0], hurt = wall.geometry.attributes.aHurt;
    expect(wreck[0].w).toBeLessThan(0.05);
    expect(hurt.getZ(which)).toBe(0);
    const mast = byTag.get("floodlight")[0], masts = amb.getObjectByName("Circuit floodlight masts"), lamps = amb.getObjectByName("Circuit floodlights").geometry.attributes.aLamp;
    const up = (mesh, i) => { mesh.getMatrixAt(i, m4); return new THREE.Vector3().setFromMatrixColumn(m4, 1).normalize().y; };
    expect(dw.breakObject(mast.id, mast.pos, [28, 0, 6])?.type).toBe("floodlight");
    expect(up(masts, 0)).toBe(1);
    let t = 10, down = 0;
    for (let f = 0; f < 240; f++) {
      t += 1 / 60;
      ud.updateAmbience(t, 0, [0, -500, 0]);
      if (!down && up(masts, 0) < 0.25) down = t - 10;
      if (f === 10) expect(up(masts, 0)).toBeGreaterThan(0.9);
    }
    expect(down).toBeGreaterThan(0.9);
    expect(down).toBeLessThan(1.9);
    expect(lamps.getX(0)).toBe(0);
    expect(wreck[0].w).toBeGreaterThan(0.6);
    expect(hurt.getZ(which)).toBe(1);

    // 4. The rest: every object once, every tyre stack, the rail, the trees and a crowd clearing
    for (const [id, m] of ud.movables) {
      const c = ud.worldColliders[id - 1];
      dw.breakObject(id, c.pos, [18, 0, -9]);
      if (c.kind === COLLIDER_KIND.MOVABLE) expect(dw.setObjectPose(id, [c.pos[0] + 0.8, c.pos[1], c.pos[2] - 0.6], [0, Math.sin(c.yaw / 2 + 0.2), 0, Math.cos(c.yaw / 2 + 0.2)]), m.tag).toBe(true);
    }
    let thrown = 0;
    track.props.forEach((pr, i) => {
      if (pr.type === 0) thrown += dw.hitTireStack(i, pr.pos, [0.6, 0, 0.8], 0.4 + (i % 5) * 0.35).length;
      if (pr.type === 1) dw.deformArmco(pr.pos, [0, 0, 1], 0.4 + (i % 5) * 0.4);
    });
    expect(thrown).toBeGreaterThan(20);
    const posts = amb.getObjectByName("Perimeter uprights"), footings = posts.userData.perimPostMeta;
    for (let i = 2; i < posts.count; i += 9) {
      posts.getMatrixAt(i, m4);
      dw.deformArmco([m4.elements[12], footings[i].groundY + 0.6, m4.elements[14]], [Math.cos(i), 0, Math.sin(i)], 1.8);
    }
    const trees = ud.worldColliders.filter((c) => c.kind === COLLIDER_KIND.TREE_TRUNK).slice(0, 60);
    let shaken = 0;
    for (const c of trees) if (dw.hitTree(c.id, c.pos, [1, 0, 0.3], 1.6)) shaken++;
    expect(shaken).toBe(trees.length);
    const post = byTag.get("marshal_post")[0];
    for (let f = 0; f < 200; f++) {
      t += 1 / 60;
      ud.setCrowdClear(post.pos[0], post.pos[1], post.pos[2], 6, Math.min(1, f / 60), 0);
      ud.updateAmbience(t, 0, [0, -500, 0]);
    }
    // Nobody is left standing in a circle that has to be empty
    const men = amb.getObjectByName("Human flag marshals");
    for (let i = 0; i < men.count; i++) {
      men.getMatrixAt(i, m4);
      expect(Math.hypot(m4.elements[12] - post.pos[0], m4.elements[14] - post.pos[2])).toBeGreaterThan(6);
    }
    ud.focusVerge({ position: new THREE.Vector3(post.pos[0], post.pos[1] + 2, post.pos[2]) });
    const touched = new Set(changed(fresh, snapshot()));
    for (const name of ["Circuit floodlight masts", "Marshal posts", "Marshal panels", "Circuit flagpoles", "Circuit waving flags", "Pit-lane windsock", "Circuit marker supports",
      "Circuit signs", "Apex bollards", "Stand front panels", "Stand front boards", "Stand front glass", "Tire wall", "Tire barrier fascia", "Human flag marshals", "Bark scars", "Falling leaves", "Perimeter rails", "Perimeter top rails",
      "Perimeter catch-fence mesh", "Perimeter uprights", "uniforms"]) {
      expect(touched.has(name), name).toBe(true);
    }
    const all = [];
    amb.traverse((o) => { if (o.isInstancedMesh) all.push(o.instanceMatrix.array); });
    expect(all.every((a) => a.every(Number.isFinite))).toBe(true);

    // 5. Back to the start
    ud.setCrowdClear(0, 0, 0, 0, 0, 0);
    dw.resetDestructibles();
    ud.focusVerge(farAway);
    ud.updateAmbience(10, 0, [0, -500, 0]);
    expect(changed(fresh, snapshot())).toEqual([]);
    // ... and everything can break again
    expect(dw.breakObject(mast.id, mast.pos, [28, 0, 6])?.type).toBe("floodlight");
    expect(dw.breakObject(panel.id, panel.pos, [0, 0, 24])?.type).toBe("stand_panel");
  }, HEAVY_TEST_TIMEOUT_MS);

  it("runs DestructionManager 6-DOF part/wheel detachment, world debris bounces, material VFX & clean full reset with zero material.needsUpdate", () => {
    const track = loadTrack("../../assets/tracks/week-902651/track.bin");
    const scene = new THREE.Scene();
    const ambGroup = buildAmbience(track);
    scene.add(ambGroup);
    const fx = new RaceEffects(scene);

    // Mock car with detachable part groups, mirror hook, and 4 wheel meshes
    const car = new THREE.Group();
    const c0 = track.center[0];
    car.position.set(c0[0], c0[1] + 0.55, c0[2]);
    scene.add(car);

    const detachableParts = {};
    const partOrigState = new Map();
    for (const partName of DETACHABLE_PARTS.slice(0, 10)) {
      const g = new THREE.Group();
      g.name = partName;
      const m = new THREE.Mesh(
        new THREE.BoxGeometry(0.4, 0.2, 0.4),
        new THREE.MeshStandardMaterial({ color: 0xed3b31 }),
      );
      g.add(m);
      g.position.set(0.1, 0.2, 0.3);
      car.add(g);
      detachableParts[partName] = { group: g, pivot: new THREE.Vector3(0.2, 0.3, 0.5) };
      partOrigState.set(partName, { parent: car, pos: g.position.clone(), quat: g.quaternion.clone() });
    }
    const brokenMirrors = { L: false, R: false };
    car.userData.detachableParts = detachableParts;
    car.userData.setMirrorBroken = (side, broken) => { brokenMirrors[side] = Boolean(broken); };

    const wheelMeshes = Array.from({ length: 4 }, (_, w) => {
      const wg = new THREE.Group();
      wg.position.set(c0[0] + (w % 2 ? 0.84 : -0.84), c0[1] + 0.33, c0[2] + (w < 2 ? 1.3 : -1.3));
      scene.add(wg);
      return wg;
    });

    const detachedInCrumple = [];
    const mockCrumple = { detachPart: (name) => detachedInCrumple.push(name) };
    const dm = new DestructionManager(scene, car, wheelMeshes, ambGroup, track, fx);

    // Guard zero material.needsUpdate mutations across DestructionManager + RaceEffects
    const allMats = new Set();
    dm.root.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      for (const m of (Array.isArray(o.material) ? o.material : [o.material])) allMats.add(m);
    });
    for (const m of [fx._smokeMesh.material, fx._sparkMesh.material, fx._pebbleMesh.material]) allMats.add(m);
    let matNeedsUpdateWrites = 0;
    for (const m of allMats) {
      let val = false;
      Object.defineProperty(m, "needsUpdate", {
        configurable: true,
        get: () => val,
        set: (v) => { matNeedsUpdateWrites++; val = Boolean(v); },
      });
    }

    // Verify prewarm arm & reset cycle
    dm.setPrewarm(true, [c0[0], c0[1] + 1.0, c0[2]]);
    expect(dm._shardPool.mesh.visible).toBe(true);
    expect(dm._shardPool.mesh.count).toBe(1);
    dm.setPrewarm(false);
    expect(dm._shardPool.mesh.visible).toBe(false);
    expect(dm._shardPool.mesh.count).toBe(0);

    // Detach front_wing_L (bit 0), rear_wing (bit 3), mirror_L (bit 6), wheel_0 (bit 10), wheel_2 (bit 12)
    const audioEvents = { detach: [], bounce: 0, impact: 0 };
    const audioCb = {
      onPartDetach: (n) => audioEvents.detach.push(n),
      onBounce: () => { audioEvents.bounce++; },
      onImpact: () => { audioEvents.impact++; },
    };
    const partMask = (1 << 0) | (1 << 3) | (1 << 6) | (1 << 10) | (1 << 12);
    dm.syncCarParts(partMask, car.position, car.quaternion, [18, 0.5, 22], [0.4, 1.2, -0.3], wheelMeshes, mockCrumple, audioCb);

    expect(detachedInCrumple).toEqual(["front_wing_L", "rear_wing", "mirror_L"]);
    expect(brokenMirrors.L).toBe(true);
    expect(brokenMirrors.R).toBe(false);
    expect(wheelMeshes[0].visible).toBe(false);
    expect(wheelMeshes[1].visible).toBe(true);
    expect(wheelMeshes[2].visible).toBe(false);
    expect(wheelMeshes[3].visible).toBe(true);
    expect(detachableParts.front_wing_L.group.parent).toBe(dm._carParts[0].wrapper);
    expect(audioEvents.detach).toEqual(["front_wing_L", "rear_wing", "mirror_L", "wheel_0", "wheel_2"]);

    // Fire world impacts: tire stack, Armco, brake board, apex bollard, marshal post, tree trunk
    const colliders = ambGroup.userData.worldColliders;
    const tirePropIdx = track.props.findIndex((p) => p.type === 0);
    const armcoPropIdx = track.props.findIndex((p) => p.type === 1);
    const boardCol = colliders.find((c) => c.kind === COLLIDER_KIND.FOAM_BOARD);
    const bollardCol = colliders.find((c) => c.kind === COLLIDER_KIND.FLEX_BOLLARD);
    const postCol = colliders.find((c) => c.kind === COLLIDER_KIND.BREAKABLE_POST);
    const treeCol = colliders.find((c) => c.kind === COLLIDER_KIND.TREE_TRUNK);

    dm.handleImpact({ colliderId: (0x80000000 | tirePropIdx) >>> 0, kind: COLLIDER_KIND.TIRE_STACK, pos: track.props[tirePropIdx].pos, normal: [1, 0, 0], speed: 24 }, car.position, car.quaternion, [24, 0, 0], [0, 0, 0], audioCb);
    dm.handleImpact({ colliderId: (0x80000000 | armcoPropIdx) >>> 0, kind: COLLIDER_KIND.ARMCO_RAIL, pos: track.props[armcoPropIdx].pos, normal: [0, 0, 1], speed: 26 }, car.position, car.quaternion, [0, 0, -26], [0, 0, 0], audioCb);
    dm.handleImpact({ colliderId: boardCol.id, kind: COLLIDER_KIND.FOAM_BOARD, pos: boardCol.pos, normal: [0, 0, 1], speed: 20, broken: true }, car.position, car.quaternion, [20, 0, 0], [0, 0, 0], audioCb);
    dm.handleImpact({ colliderId: bollardCol.id, kind: COLLIDER_KIND.FLEX_BOLLARD, pos: bollardCol.pos, normal: [1, 0, 0], speed: 18, broken: true }, car.position, car.quaternion, [18, 0, 0], [0, 0, 0], audioCb);
    dm.handleImpact({ colliderId: postCol.id, kind: COLLIDER_KIND.BREAKABLE_POST, pos: postCol.pos, normal: [1, 0, 0], speed: 22, broken: true }, car.position, car.quaternion, [22, 0, 0], [0, 0, 0], audioCb);
    dm.handleImpact({ colliderId: treeCol.id, kind: COLLIDER_KIND.TREE_TRUNK, pos: treeCol.pos, normal: [1, 0, 0], speed: 25 }, car.position, car.quaternion, [25, 0, 0], [0, 0, 0], audioCb);

    expect(audioEvents.impact).toBe(6);
    expect(dm.activeCount).toBeGreaterThan(30);

    // Step 6-DOF tumbling physics for 2.5 seconds (150 frames @ 60 Hz)
    for (let f = 0; f < 150; f++) {
      dm.update(1 / 60, audioCb);
    }
    expect(audioEvents.bounce).toBeGreaterThan(0);
    expect(dm._tirePool.mesh.count).toBeGreaterThanOrEqual(2);
    expect(dm._foamPool.mesh.count).toBe(14);
    expect(dm._bollardPool.mesh.count).toBe(1);
    expect(dm._postPool.mesh.count).toBe(0); // the post itself falls over, no copy of it is thrown
    expect(dm._shardPool.mesh.count).toBeGreaterThan(20);

    // Every detached part & wheel pose must stay strictly finite above ground
    for (const slot of dm._carParts) {
      if (!slot.body.active) continue;
      expect(slot.wrapper.position.toArray().every(Number.isFinite)).toBe(true);
      expect(slot.wrapper.quaternion.toArray().every(Number.isFinite)).toBe(true);
    }
    for (const dw of dm._detachedWheels) {
      if (!dw.body.active) continue;
      expect(dw.mesh.position.toArray().every(Number.isFinite)).toBe(true);
      expect(dw.mesh.quaternion.toArray().every(Number.isFinite)).toBe(true);
    }

    // Exercise RaceEffects material impacts (all 7 materials) + continuous radiator steam, engine smoke & tarmac scrape sparks
    for (let mat = 0; mat <= 6; mat++) {
      fx.emitMaterialImpact([c0[0], c0[1] + 0.5, c0[2]], [0, 1, 0], 1.1, mat);
    }
    for (let step = 0; step < 12; step++) {
      fx.updateDamagePlumes(1 / 60, car.position, car.quaternion, [28, 0, 10], {
        radiatorDmg: 0.85,
        engineDmg: 0.90,
        scrapeIntensity: 1.0,
        scrapeWorldPos: [c0[0], c0[1] + 0.05, c0[2]],
      });
    }
    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.1, 1000);
    cam.position.set(c0[0], c0[1] + 3, c0[2] - 6);
    const dummyState = {
      tick: 10,
      speed: 28,
      linVel: [28, 0, 10],
      wheels: Array.from({ length: 4 }, () => ({ pos: [c0[0], c0[1] + 0.33, c0[2]], compression: 0.05, slipAngle: 0, slipRatio: 0 })),
    };
    fx.update({ state: dummyState, carGroup: car, wheelMeshes, camera: cam, dtSec: 1 / 60 });
    expect(fx._smokeMesh.count).toBeGreaterThan(10);
    expect(fx._sparkMesh.count).toBeGreaterThan(10);
    expect(fx._pebbleMesh.count).toBeGreaterThan(10);

    // Full reset restores 100% of detached car parts, wheel visibility, debris pools & VFX!
    dm.reset();
    fx.reset();

    expect(dm.activeCount).toBe(0);
    expect(brokenMirrors.L).toBe(false);
    expect(brokenMirrors.R).toBe(false);
    for (let w = 0; w < 4; w++) {
      expect(wheelMeshes[w].visible).toBe(true);
      expect(dm._detachedWheels[w].mesh.visible).toBe(false);
    }
    for (const partName of DETACHABLE_PARTS.slice(0, 10)) {
      const g = detachableParts[partName].group;
      const orig = partOrigState.get(partName);
      expect(g.parent).toBe(orig.parent);
      expect(g.position.distanceTo(orig.pos)).toBeLessThan(1e-6);
      expect(g.quaternion.angleTo(orig.quat)).toBeLessThan(1e-6);
    }
    for (const pool of dm._allPools) {
      expect(pool.mesh.count).toBe(0);
      expect(pool.mesh.visible).toBe(false);
    }
    expect(fx._smokeMesh.count).toBe(0);
    expect(fx._sparkMesh.count).toBe(0);
    expect(fx._pebbleMesh.count).toBe(0);
    expect(matNeedsUpdateWrites).toBe(0);
  }, HEAVY_TEST_TIMEOUT_MS);

  it("registers Moab canyon talus + distant mesas, pit engineer stands & full pitL+1.6 wall, gantry/grandstand plinths, v1 tire walls, dynamic tree budget & grass car-flatten shader", () => {
    // 1. Moab gp: must register canyon talus boulders AND mesas beyond 64 m within <= 4096 slots
    const gpTrack = loadTrack("../../assets/tracks/gp/track.bin");
    const gpAmb = buildAmbience(gpTrack);
    const gpColliders = gpAmb.userData.worldColliders;
    expect(gpColliders.length).toBeLessThanOrEqual(4096);

    const m4 = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    let visualTalusCount = 0;
    let visualMesaCount = 0;
    const allTalusPts = [];
    const allFarMesaPts = [];
    const nearOutcropPts = [];
    const distToTrack = (tx, tz) => {
      let best = Infinity;
      for (let i = 0; i < gpTrack.S; i += 2) {
        const c = gpTrack.center[i];
        const d = Math.hypot(tx - c[0], tz - c[2]);
        if (d < best) best = d;
      }
      return best;
    };
    gpAmb.traverse((obj) => {
      if (!obj.isInstancedMesh) return;
      if (obj.name === "Canyon talus") {
        visualTalusCount += obj.count;
        for (let i = 0; i < obj.count; i++) {
          obj.getMatrixAt(i, m4);
          m4.decompose(p, q, s);
          allTalusPts.push([p.x, p.z]);
        }
      } else if (obj.name === "Desert sandstone outcrops") {
        for (let i = 0; i < obj.count; i++) {
          obj.getMatrixAt(i, m4);
          m4.decompose(p, q, s);
          if (distToTrack(p.x, p.z) <= 40.0) nearOutcropPts.push([p.x, p.z]);
        }
      } else if (obj.name === "Canyon mesas") {
        visualMesaCount += obj.count;
        for (let i = 0; i < obj.count; i++) {
          obj.getMatrixAt(i, m4);
          m4.decompose(p, q, s);
          if (distToTrack(p.x, p.z) > 64.0) allFarMesaPts.push([p.x, p.z]);
        }
      }
    });
    const gpBoulders = gpColliders.filter((c) => c.kind === COLLIDER_KIND.BOULDER);
    expect(visualTalusCount).toBeGreaterThanOrEqual(60);
    expect(visualMesaCount).toBeGreaterThanOrEqual(30);
    expect(allFarMesaPts.length).toBeGreaterThan(20);
    expect(gpBoulders.length).toBeGreaterThanOrEqual(visualTalusCount + visualMesaCount + nearOutcropPts.length);
    // 100% of canyon talus boulders AND 100% of far mesas (> 64 m) must have matching boulder colliders!
    for (const [tx, tz] of allTalusPts) {
      const matched = gpBoulders.some((c) => Math.hypot(c.pos[0] - tx, c.pos[2] - tz) < 0.25);
      expect(matched).toBe(true);
    }
    for (const [mx, mz] of allFarMesaPts) {
      const matched = gpBoulders.some((c) => Math.hypot(c.pos[0] - mx, c.pos[2] - mz) < 0.25);
      expect(matched).toBe(true);
    }

    // 2. Pit lane: two solid CK_CONCRETE/CM_STEEL engineer stands (half=[2.40, 1.28, 0.88])
    //    AND widened pit retaining wall covering full pitL + 1.6 m, plus gantry plinth to y = -2.475
    const wkTrack = loadTrack("../../assets/tracks/week-902651/track.bin");
    const wkAmb = buildAmbience(wkTrack);
    const wkColliders = wkAmb.userData.worldColliders;
    expect(wkColliders.length).toBeLessThanOrEqual(4096);

    const engStands = wkColliders.filter(
      (c) => c.kind === COLLIDER_KIND.CONCRETE_WALL
        && c.material === COLLIDER_MATERIAL.STEEL
        && Math.abs(c.half[0] - 2.40) < 1e-3
        && Math.abs(c.half[2] - 0.88) < 1e-3,
    );
    expect(engStands.length).toBe(2);

    const pitWall = wkColliders.find(
      (c) => c.kind === COLLIDER_KIND.CONCRETE_WALL
        && c.material === COLLIDER_MATERIAL.CONCRETE
        && Math.abs(c.half[0] - (wkAmb.userData.layout.pitPlacement.pitL + 1.6) / 2) < 1e-3
        && Math.abs(c.half[2] - 0.28) < 1e-3,
    );
    expect(pitWall).toBeTruthy();
    // The roof line stays fixed while the footing reaches the lowest point
    // below each structure. Verify both ends rather than assuming level ground.
    const { base, rightAlong, fwdOut } = wkAmb.userData.layout.pitPlacement;
    function footing(c, centreY, halfY) {
      const [x, y, z] = c.pos, [hx, hy, hz] = c.half;
      let floor = base[1] + centreY - halfY;
      for (const u of [-hx, 0, hx]) for (const v of [-hz, 0, hz]) {
        const h = wkAmb.userData.sampleGroundHeight(
          x + u * rightAlong[0] + v * fwdOut[0], z + u * rightAlong[2] + v * fwdOut[2]);
        floor = Math.min(floor, h - .08);
      }
      expect(y + hy).toBeCloseTo(base[1] + centreY + halfY, 4);
      expect(y - hy).toBeCloseTo(floor, 4);
    }
    for (const stand of engStands) footing(stand, 1.25, 1.28);
    footing(pitWall, .58, .65);
    const pitGarage = wkColliders.find(
      (c) => c.kind === COLLIDER_KIND.CONCRETE_WALL
        && c.material === COLLIDER_MATERIAL.CONCRETE
        && Math.abs(c.half[2] - 6.25) < 1e-3,
    );
    expect(pitGarage).toBeTruthy();
    // pitGarage.half[0] is pitL * 0.5 + 0.35; pitWall.half[0] must be (pitL + 1.6) * 0.5 = pitL * 0.5 + 0.80
    expect(pitWall.half[0] - (pitGarage.half[0] - 0.35)).toBeCloseTo(0.80, 3);

    // Start-gantry column colliders must cover concrete plinth skirt down to local y = -2.475
    const gantryCols = wkColliders.filter(
      (c) => c.kind === COLLIDER_KIND.CONCRETE_WALL
        && Math.abs(c.half[0] - 0.68) < 1e-3
        && Math.abs(c.half[2] - 0.70) < 1e-3,
    );
    expect(gantryCols.length).toBe(2);
    for (const gc of gantryCols) {
      expect(gc.half[1]).toBeCloseTo(4.8375, 4);
      expect(gc.pos[1] - gc.half[1]).toBeLessThanOrEqual(wkTrack.center[0][1] - 2.45);
    }

    // The front of every stand is a row of loose concrete panels that reach the ground along their whole length
    const standFronts = wkColliders.filter((c) => c.tag === "stand_panel");
    expect(standFronts.length).toBeGreaterThanOrEqual(wkAmb.userData.standDefs.length * 2);
    for (const sf of standFronts) {
      expect(sf.kind).toBe(COLLIDER_KIND.MOVABLE);
      expect(sf.material).toBe(COLLIDER_MATERIAL.CONCRETE);
      // It rests on the highest ground under it; the footing strip drawn below closes the gap at the low end
      const gaps = [];
      for (const u of [-1, 0, 1]) for (const v of [-1, 1]) {
        const c = Math.cos(sf.yaw), s = Math.sin(sf.yaw), a = sf.half[0] * u, b = sf.half[2] * v;
        gaps.push(sf.pos[1] - sf.half[1] - wkAmb.userData.sampleGroundHeight(sf.pos[0] + c * a + s * b, sf.pos[2] - s * a + c * b));
      }
      expect(Math.min(...gaps)).toBeLessThanOrEqual(0.05);
      expect(Math.max(...gaps)).toBeLessThan(0.8);
    }

    // 3. Dynamic tree budget (no 2200 hard cap on dense Eifel club circuit; stays <= 3900 <= 4096)
    const clubTrack = loadTrack("../../assets/tracks/club/track.bin");
    const clubAmb = buildAmbience(clubTrack);
    const clubColliders = clubAmb.userData.worldColliders;
    const clubTrees = clubColliders.filter((c) => c.kind === COLLIDER_KIND.TREE_TRUNK);
    expect(clubColliders.length).toBeLessThanOrEqual(4096);
    expect(clubTrees.length).toBeGreaterThan(2200);

    // 4. TRK1 v1 fallback tire walls (track with props stripped) must register CK_TIRE/CM_RUBBER colliders
    //    AND populate tireWallRecords so hitTireStack ejects loose tires & resetDestructibles restores them
    const v1Track = { ...wkTrack, props: [] };
    const v1Amb = buildAmbience(v1Track);
    const v1Tires = v1Amb.userData.worldColliders.filter((c) => c.kind === COLLIDER_KIND.TIRE_STACK);
    expect(v1Tires.length).toBeGreaterThan(10);
    for (const tc of v1Tires) {
      expect(tc.material).toBe(COLLIDER_MATERIAL.RUBBER);
      expect(tc.half).toEqual([0.60, 0.56, 0.60]);
      expect(tc.deformMax).toBeCloseTo(0.35, 4);
    }
    const v1Ejected = v1Amb.userData.destructibleWorld.hitTireStack(-1, v1Tires[0].pos, [1, 0, 0], 1.1);
    expect(v1Ejected.length).toBeGreaterThanOrEqual(2);
    for (const t of v1Ejected) {
      expect(t.pos.every(Number.isFinite)).toBe(true);
      expect(Number.isFinite(t.color)).toBe(true);
    }
    v1Amb.userData.destructibleWorld.resetDestructibles();
    const v1EjectedAgain = v1Amb.userData.destructibleWorld.hitTireStack(-1, v1Tires[0].pos, [1, 0, 0], 1.1);
    expect(v1EjectedAgain.length).toBeGreaterThanOrEqual(2);

    // 5. Grass verge shader exposes uCarPos flattening with ascending smoothstep bounds & zero material.needsUpdate
    let grassMesh = null;
    wkAmb.traverse((o) => { if (!grassMesh && o.isMesh && o.name === "Grass verge") grassMesh = o; });
    expect(grassMesh).toBeTruthy();
    const grassShader = {
      vertexShader: THREE.ShaderLib.lambert.vertexShader,
      fragmentShader: THREE.ShaderLib.lambert.fragmentShader,
      uniforms: {},
    };
    grassMesh.material.onBeforeCompile(grassShader);
    expect(grassShader.uniforms.uCarPos).toBeDefined();
    expect(grassShader.vertexShader).toContain("uCarPos");
    expect(grassShader.vertexShader).toContain("carCrush");
    const smoothRe = /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g;
    for (const m of grassShader.vertexShader.matchAll(smoothRe)) {
      expect(Number(m[1])).toBeLessThan(Number(m[2]));
    }
  }, HEAVY_TEST_TIMEOUT_MS);

  it("enforces dark rubber loose tires, textured EPS foam chunks, material-accurate shards, lay-flat settling & directional sidepod radiator steam with zero material.needsUpdate", () => {
    const track = loadTrack("../../assets/tracks/week-902651/track.bin");
    const scene = new THREE.Scene();
    const ambGroup = buildAmbience(track);
    scene.add(ambGroup);
    const fx = new RaceEffects(scene);
    const car = new THREE.Group();
    const c0 = track.center[0];
    car.position.set(c0[0], c0[1] + 0.55, c0[2]);
    scene.add(car);
    const dm = new DestructionManager(scene, car, [], ambGroup, track, fx);

    // Guard zero material.needsUpdate mutations across DestructionManager + RaceEffects
    const mats = new Set([
      dm._tirePool.mesh.material,
      dm._foamPool.mesh.material,
      dm._shardPool.mesh.material,
      fx._smokeMesh.material,
      fx._sparkMesh.material,
      fx._pebbleMesh.material,
    ]);
    let needsUpdateWrites = 0;
    for (const m of mats) {
      let val = false;
      Object.defineProperty(m, "needsUpdate", {
        configurable: true,
        get: () => val,
        set: (v) => { needsUpdateWrites++; val = Boolean(v); },
      });
    }

    // 1. Loose tire material must be dark vulcanized rubber (r < 0.25) and clamp ejected tint multipliers
    const looseTireMat = dm._tirePool.mesh.material;
    expect(looseTireMat.color.r).toBeLessThan(0.25);
    expect(looseTireMat.roughness).toBeCloseTo(0.90, 4);
    dm._spawnLooseTire({ pos: [c0[0], c0[1] + 1.0, c0[2]], color: 0xffffff, radius: 0.42, height: 0.34 }, new THREE.Vector3(1, 0, 0), 1.0);
    const spawnedTire = dm._tirePool.items[0];
    expect((spawnedTire.hex >> 16) & 0xff).toBeLessThanOrEqual(0xd0);
    expect((spawnedTire.hex >> 16) & 0xff).toBeGreaterThanOrEqual(0x8c);

    // 2. Foam material has cached 128x128 procedural EPS polystyrene DataTexture
    const foamMat = dm._foamPool.mesh.material;
    expect(foamMat.map?.isDataTexture).toBe(true);
    expect(foamMat.map.image.width).toBe(128);
    expect(foamMat.map.image.height).toBe(128);

    // 3. FOAM & PLASTIC impacts emit compact small chips (4..6) with ZERO bright cyan (0x28c8dc)
    dm.reset();
    const colliders = ambGroup.userData.worldColliders;
    const boardCol = colliders.find((c) => c.kind === COLLIDER_KIND.FOAM_BOARD);
    const bollardCol = colliders.find((c) => c.kind === COLLIDER_KIND.FLEX_BOLLARD);
    for (let k = 0; k < 10; k++) {
      dm.handleImpact({ colliderId: 0, kind: COLLIDER_KIND.FOAM_BOARD, material: COLLIDER_MATERIAL.FOAM, pos: boardCol.pos, normal: [0, 0, 1], speed: 20 }, car.position, car.quaternion, [20, 0, 0], [0, 0, 0]);
      dm.handleImpact({ colliderId: 0, kind: COLLIDER_KIND.FLEX_BOLLARD, material: COLLIDER_MATERIAL.PLASTIC, pos: bollardCol.pos, normal: [1, 0, 0], speed: 18 }, car.position, car.quaternion, [18, 0, 0], [0, 0, 0]);
    }
    const activeSoftShards = dm._shardPool.items.filter((it) => it.active);
    expect(activeSoftShards.length).toBeGreaterThanOrEqual(80);
    expect(activeSoftShards.length).toBeLessThanOrEqual(120);
    for (const sh of activeSoftShards) {
      expect(sh.hex).not.toBe(0x28c8dc);
      expect(sh.scale.y).toBeLessThanOrEqual(0.49);
    }

    // 4. Flat shards & foam chunks settle flat (Math.abs(localY.y) > 0.85) after stepping to sleep
    dm.reset();
    const shard = dm._allocPoolItem(dm._shardPool);
    const groundY = ambGroup.userData.sampleGroundHeight(c0[0], c0[2]);
    shard.pos.set(c0[0], groundY + 0.14, c0[2]);
    shard.vel.set(0.2, -0.3, -0.1);
    shard.angVel.set(0.1, 0.2, 0.1);
    shard.scale.set(0.6, 0.6, 0.6);
    shard.hx = 0.09 * 0.6;
    shard.hy = 0.012 * 0.6;
    shard.hz = 0.065 * 0.6;
    // Start shard standing vertically on its thin edge (local +Y horizontal!)
    shard.quat.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI * 0.48);

    const foamChunk = dm._allocPoolItem(dm._foamPool);
    foamChunk.pos.set(c0[0] + 1.0, groundY + 0.20, c0[2]);
    foamChunk.vel.set(0.1, -0.2, 0.1);
    foamChunk.angVel.set(0.1, 0.1, 0.1);
    foamChunk.hx = 0.18;
    foamChunk.hy = 0.13;
    foamChunk.hz = 0.036;
    // Start foam chunk standing vertically upright (local +Z horizontal!)
    foamChunk.quat.identity();

    for (let f = 0; f < 180; f++) dm.update(1 / 60);
    expect(shard.sleeping).toBe(true);
    const shardLocalY = new THREE.Vector3(0, 1, 0).applyQuaternion(shard.quat);
    expect(Math.abs(shardLocalY.y)).toBeGreaterThan(0.85);

    expect(foamChunk.sleeping).toBe(true);
    const foamLocalZ = new THREE.Vector3(0, 0, 1).applyQuaternion(foamChunk.quat);
    expect(Math.abs(foamLocalZ.y)).toBeGreaterThan(0.85);

    // 5. Slim sparks (0.0085 x 0.0085 x 0.24) & chalky white/grey MAT_FOAM dust (zero red smoke!)
    const sparkParams = fx._sparkMesh.geometry.parameters;
    expect(sparkParams.width).toBeCloseTo(0.0085, 5);
    expect(sparkParams.height).toBeCloseTo(0.0085, 5);
    expect(sparkParams.depth).toBeCloseTo(0.24, 5);

    fx.reset();
    fx.emitMaterialImpact([c0[0], c0[1] + 0.5, c0[2]], [0, 1, 0], 1.2, COLLIDER_MATERIAL.FOAM);
    const foamPuffs = fx._smokePool.filter((sp) => sp.alive);
    expect(foamPuffs.length).toBeGreaterThanOrEqual(7);
    for (const sp of foamPuffs) {
      // Chalky white/grey polystyrene dust: blue channel stays high (never bright red 0xdc3226!)
      expect(sp.b).toBeGreaterThan(0.70);
      expect(sp.g).toBeGreaterThan(0.75);
    }

    // 6. Directional sidepod radiator steam: radDmgL emits on +X side (+0.48), radDmgR on -X side (-0.48),
    //    backward compatible with radiatorDmg alone, with zero material.needsUpdate writes
    fx.reset();
    const idQuat = new THREE.Quaternion();
    const testCarPos = new THREE.Vector3(10, 1, 20);
    for (let k = 0; k < 12; k++) {
      fx.updateDamagePlumes(1 / 60, testCarPos, idQuat, [0, 0, 0], { radDmgL: 0.90, radDmgR: 0.0 });
    }
    const leftPuffs = fx._smokePool.filter((sp) => sp.alive);
    expect(leftPuffs.length).toBeGreaterThanOrEqual(4);
    for (const sp of leftPuffs) {
      expect(sp.pos.x - testCarPos.x).toBeGreaterThan(0.40);
      expect(sp.peakAlpha).toBeGreaterThan(0.65);
    }

    fx.reset();
    for (let k = 0; k < 12; k++) {
      fx.updateDamagePlumes(1 / 60, testCarPos, idQuat, [0, 0, 0], { radDmgL: 0.0, radDmgR: 0.90 });
    }
    const rightPuffs = fx._smokePool.filter((sp) => sp.alive);
    expect(rightPuffs.length).toBeGreaterThanOrEqual(4);
    for (const sp of rightPuffs) {
      expect(sp.pos.x - testCarPos.x).toBeLessThan(-0.40);
      expect(sp.peakAlpha).toBeGreaterThan(0.65);
    }

    // Backward-compatible legacy radiatorDmg-only call
    fx.reset();
    for (let k = 0; k < 12; k++) {
      fx.updateDamagePlumes(1 / 60, testCarPos, idQuat, [0, 0, 0], { radiatorDmg: 0.85 });
    }
    const legacyPuffs = fx._smokePool.filter((sp) => sp.alive);
    expect(legacyPuffs.length).toBeGreaterThanOrEqual(4);
    expect(needsUpdateWrites).toBe(0);
  }, HEAVY_TEST_TIMEOUT_MS);

  it("persists crash PointLight at boot (zero dynamic light add/remove), pools wall scuffs & turf gouges, drives engine-bay fire, material bursts, rock chunks & fence ripple with clean reset", () => {
    const track = loadTrack("../../assets/tracks/week-902651/track.bin");
    const scene = new THREE.Scene();
    const ambGroup = buildAmbience(track);
    scene.add(ambGroup);
    const fx = new RaceEffects(scene);
    const car = new THREE.Group();
    const c0 = track.center[0];
    car.position.set(c0[0], c0[1] + 0.55, c0[2]);
    scene.add(car);
    const dm = new DestructionManager(scene, car, [], ambGroup, track, fx);

    const countPointLights = () => {
      let n = 0;
      scene.traverse((o) => { if (o.isPointLight) n++; });
      return n;
    };
    const bootLightCount = countPointLights();
    expect(bootLightCount).toBe(2); // _flameLight + _crashLight permanently resident at boot
    expect(fx._crashLight.parent).toBe(scene);
    expect(fx._crashLight.visible).toBe(true);
    expect(fx._crashLight.intensity).toBe(0);

    // Guard zero material.needsUpdate mutations across new decal/fire/visor/rock/armco materials
    const armcoMesh = ambGroup.getObjectByName("Armco");
    expect(armcoMesh).toBeTruthy();
    const mats = new Set([
      fx._wallScuffMesh.material,
      fx._turfGougeMesh.material,
      fx._fireMesh.material,
      fx._visorShrapnelMesh.material,
      dm._rockPool.mesh.material,
      armcoMesh.material,
    ]);
    let matNeedsUpdateWrites = 0;
    for (const m of mats) {
      let val = false;
      Object.defineProperty(m, "needsUpdate", {
        configurable: true,
        get: () => val,
        set: (v) => { matNeedsUpdateWrites++; val = Boolean(v); },
      });
    }

    // 1. Wall-scuff decal pool: polygonOffset enabled, permanent across frames, bounded ring buffer <= 48
    expect(fx._wallScuffMesh.material.polygonOffset).toBe(true);
    for (let i = 0; i < 60; i++) {
      fx.addWallScuff([c0[0] + i * 0.5, c0[1] + 0.6, c0[2]], [0, 0, 1], 1.1, COLLIDER_MATERIAL.STEEL);
    }
    expect(fx._wallScuffMesh.visible).toBe(true);
    expect(fx._wallScuffMesh.count).toBe(48);

    // 2. Off-track plowed turf/dirt gouge decal pool: polygonOffset enabled, stamps while sliding off-track, bounded <= 96
    expect(fx._turfGougeMesh.material.polygonOffset).toBe(true);
    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.1, 1000);
    cam.position.set(c0[0], c0[1] + 2.5, c0[2] - 5.0);
    for (let step = 0; step < 30; step++) {
      const zOff = step * 0.9;
      const st = {
        tick: step + 1,
        speed: 22,
        linVel: [0, 0, 22],
        wheels: Array.from({ length: 4 }, (_, w) => ({
          pos: [c0[0] + (w % 2 ? 0.84 : -0.84), c0[1] + 0.33, c0[2] + zOff + (w < 2 ? 1.3 : -1.3)],
          compression: 0.06,
          slipAngle: 0.38,
          slipRatio: -0.25,
        })),
      };
      fx.update({ state: st, carGroup: car, wheelMeshes: [], camera: cam, dtSec: 1 / 60, offTrack: true, wetness: 0.2 });
    }
    expect(fx._turfGougeMesh.visible).toBe(true);
    expect(fx._turfGougeMesh.count).toBeGreaterThan(10);
    expect(fx._turfGougeMesh.count).toBeLessThanOrEqual(96);

    // 3. Crash PointLight spark flash (3.5..9.0) & decay over 0.18..0.32 s + zero dynamic light add/remove
    const hitPt = new THREE.Vector3(c0[0] + 3, c0[1] + 0.6, c0[2] + 4);
    fx.emitMaterialCrashBurst(hitPt, new THREE.Vector3(0, 0, -1), COLLIDER_MATERIAL.STEEL, 1.2);
    expect(countPointLights()).toBe(bootLightCount);
    expect(fx._crashLight.visible).toBe(true);
    expect(fx._crashLight.intensity).toBeGreaterThanOrEqual(3.5);
    expect(fx._crashLight.intensity).toBeLessThanOrEqual(9.0);
    const idleState = {
      tick: 50,
      speed: 24,
      linVel: [0, 0, 24],
      wheels: Array.from({ length: 4 }, () => ({ pos: [c0[0], c0[1] + 0.33, c0[2]], compression: 0.05, slipAngle: 0, slipRatio: 0 })),
    };
    for (let f = 0; f < 25; f++) {
      fx.update({ state: idleState, carGroup: car, wheelMeshes: [], camera: cam, dtSec: 1 / 60, brake: 0.9, offTrack: false });
    }
    expect(fx._crashLight.intensity).toBeLessThan(0.05);

    // 4. Catastrophic engine-bay fire (engineDmg >= 0.54): flame tongues + embers + flickering PointLight (2.0..4.4)
    for (let f = 0; f < 10; f++) {
      fx.updateDamagePlumes(1 / 60, car.position, car.quaternion, [0, 0, 18], { engineDmg: 0.88 });
      fx.update({ state: idleState, carGroup: car, wheelMeshes: [], camera: cam, dtSec: 1 / 60 });
    }
    expect(fx._fireMesh.visible).toBe(true);
    expect(fx._fireMesh.count).toBeGreaterThan(0);
    expect(fx._crashLight.visible).toBe(true);
    expect(fx._crashLight.intensity).toBeGreaterThanOrEqual(2.0);
    expect(fx._crashLight.intensity).toBeLessThanOrEqual(4.4);

    // 5. Material crash bursts (WOOD canopy, CONCRETE/ROCK dust, RUBBER), tire blowout & cockpit visor shrapnel
    fx.emitMaterialCrashBurst(hitPt, [1, 0, 0], COLLIDER_MATERIAL.WOOD, 1.1);
    fx.emitMaterialCrashBurst(hitPt, [1, 0, 0], COLLIDER_MATERIAL.CONCRETE, 1.1);
    fx.emitMaterialCrashBurst(hitPt, [1, 0, 0], COLLIDER_MATERIAL.ROCK, 1.1);
    fx.emitMaterialCrashBurst(hitPt, [1, 0, 0], COLLIDER_MATERIAL.RUBBER, 1.0);
    fx.emitTireBlowout(hitPt);
    fx.emitCockpitShrapnel(1.0);
    fx.update({ state: idleState, carGroup: car, wheelMeshes: [], camera: cam, dtSec: 1 / 60 });
    expect(fx._visorShrapnelMesh.visible).toBe(true);
    expect(fx._visorShrapnelMesh.count).toBeGreaterThanOrEqual(8);

    // 6. DestructionManager concrete/boulder heavy low-restitution rock chunks + Ambience fence ripple shader
    const armcoShader = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {},
    };
    armcoMesh.material.onBeforeCompile(armcoShader);
    expect(armcoShader.uniforms.uFenceRipplePos).toBeDefined();
    expect(armcoShader.uniforms.uFenceRippleState).toBeDefined();
    expect(armcoShader.vertexShader).toContain("uFenceRippleState");

    dm.handleImpact({ colliderId: 0, kind: COLLIDER_KIND.CONCRETE_WALL, material: COLLIDER_MATERIAL.CONCRETE, pos: c0, normal: [0, 0, 1], speed: 24 }, car.position, car.quaternion, [0, 0, -24], [0, 0, 0]);
    dm.handleImpact({ colliderId: 0, kind: COLLIDER_KIND.ARMCO_RAIL, material: COLLIDER_MATERIAL.STEEL, pos: c0, normal: [0, 0, 1], speed: 22 }, car.position, car.quaternion, [0, 0, -22], [0, 0, 0]);
    expect(armcoShader.uniforms.uFenceRippleState.value.x).toBeGreaterThan(0.02);
    const ampBefore = armcoShader.uniforms.uFenceRippleState.value.x;
    ambGroup.userData.updateAmbience(0.0, 0, car.position);
    ambGroup.userData.updateAmbience(0.05, 0, car.position);
    ambGroup.userData.updateAmbience(0.10, 0, car.position);
    expect(armcoShader.uniforms.uFenceRippleState.value.x).toBeLessThan(ampBefore);

    for (let f = 0; f < 10; f++) dm.update(1 / 60);
    expect(dm._rockPool.mesh.visible).toBe(true);
    expect(dm._rockPool.mesh.count).toBeGreaterThanOrEqual(5);
    const activeRock = dm._rockPool.items.find((r) => r.active);
    expect(activeRock.restitution).toBeLessThanOrEqual(0.20);

    // 7. Clean full reset restores every pool, decal, light & ripple with ZERO dynamic light add/remove
    dm.reset();
    fx.reset();
    expect(countPointLights()).toBe(bootLightCount);
    expect(fx._crashLight.visible).toBe(true);
    expect(fx._crashLight.intensity).toBe(0);
    expect(fx._wallScuffMesh.count).toBe(0);
    expect(fx._wallScuffMesh.visible).toBe(false);
    expect(fx._turfGougeMesh.count).toBe(0);
    expect(fx._turfGougeMesh.visible).toBe(false);
    expect(fx._fireMesh.count).toBe(0);
    expect(fx._fireMesh.visible).toBe(false);
    expect(fx._visorShrapnelMesh.count).toBe(0);
    expect(fx._visorShrapnelMesh.visible).toBe(false);
    expect(dm._rockPool.mesh.count).toBe(0);
    expect(dm._rockPool.mesh.visible).toBe(false);
    expect(armcoShader.uniforms.uFenceRippleState.value.x).toBe(0);
    expect(matNeedsUpdateWrites).toBe(0);
  }, HEAVY_TEST_TIMEOUT_MS);

  it("enforces kinetic-energy brake thermal physics, brisk aero cooling, vivid lockup smoke & engineDmg > 0.62 fire ignition", () => {
    const scene = new THREE.Scene();
    const fx = new RaceEffects(scene);
    const car = new THREE.Group();
    car.position.set(0, 0.55, 0);
    scene.add(car);
    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.1, 1000);
    cam.position.set(0, 2.4, -6.0);

    const makeState = (speed, slipRatio = 0, slipAngle = 0) => ({
      tick: 1,
      speed,
      linVel: [0, 0, speed],
      wheels: Array.from({ length: 4 }, (_, w) => ({
        pos: [w % 2 ? 0.84 : -0.84, 0.33, w < 2 ? 1.3 : -1.3],
        compression: 0.06,
        slipAngle,
        slipRatio,
      })),
    });

    // 1. Low-speed braking (7 m/s = 25 km/h) must keep all rotors cool (_brakeHeat < 0.15)
    const lowSpdState = makeState(7);
    for (let f = 0; f < 60; f++) {
      fx.update({ state: lowSpdState, carGroup: car, wheelMeshes: [], camera: cam, dtSec: 1 / 60, brake: 1.0 });
    }
    for (let i = 0; i < 4; i++) {
      expect(fx._brakeHeat[i]).toBeLessThan(0.15);
    }

    // 2. High-speed heavy braking (50 m/s = 180 km/h) rapidly ramps rotors > 0.55 with front hotter than rear
    fx.reset();
    const highSpdState = makeState(50);
    for (let f = 0; f < 10; f++) {
      fx.update({ state: highSpdState, carGroup: car, wheelMeshes: [], camera: cam, dtSec: 1 / 60, brake: 1.0 });
    }
    expect(fx._brakeHeat[0]).toBeGreaterThan(0.55);
    expect(fx._brakeHeat[1]).toBeGreaterThan(0.55);
    expect(fx._brakeHeat[0]).toBeGreaterThan(fx._brakeHeat[2]);

    for (let f = 0; f < 15; f++) {
      fx.update({ state: highSpdState, carGroup: car, wheelMeshes: [], camera: cam, dtSec: 1 / 60, brake: 1.0 });
    }
    expect(fx._brakeHeat[0]).toBeGreaterThan(0.72);
    expect(fx._brakeHeat[2]).toBeGreaterThan(0.55);

    // 3. Brisk aerodynamic cooling returns rotors below 0.15 within ~3.5 s off-brake at 25 m/s
    const cruiseState = makeState(25);
    for (let f = 0; f < 210; f++) {
      fx.update({ state: cruiseState, carGroup: car, wheelMeshes: [], camera: cam, dtSec: 1 / 60, brake: 0 });
    }
    for (let i = 0; i < 4; i++) {
      expect(fx._brakeHeat[i]).toBeLessThan(0.15);
    }

    // 4. Locked tyres smoke by the metre: many thin pale puffs, as many at 30 pictures a second as at 60
    const lockTrail = (fps) => {
      fx.reset();
      const state = makeState(38, -0.35, 0.25);
      for (let f = 0; f < fps / 5; f++) {
        for (const w of state.wheels) w.pos[2] += 38 / fps;
        fx.update({ state, carGroup: car, wheelMeshes: [], camera: cam, dtSec: 1 / fps, brake: 0.95 });
      }
      return fx._smokePool.filter((p) => p.alive && p.drag === 2.5); // without the dust off the brakes
    };
    const lockSmoke = lockTrail(60);
    expect(lockSmoke.length).toBeGreaterThanOrEqual(120);
    for (const p of lockSmoke) {
      expect(p.peakAlpha).toBeGreaterThan(0.1);
      expect(p.peakAlpha).toBeLessThan(0.26);
      expect(Math.max(p.r, p.g, p.b) - Math.min(p.r, p.g, p.b)).toBeLessThan(0.1);
    }
    expect(lockSmoke.filter((p) => p.life > 2).length).toBeGreaterThanOrEqual(30);
    expect(lockTrail(30).length / lockSmoke.length).toBeCloseTo(1, 0);
    // No holes in what hangs in the air behind the front wheel, from where it began to lock (the smoke has drifted on by up to 2 m)
    const began = makeState(38, -0.35, 0.25).wheels[0].pos[2] + 2;
    const marks = lockTrail(30).filter((p) => p.life > 2 && p.pos.x < 0 && p.pos.z > began).map((p) => p.pos.z).sort((a, b) => a - b);
    expect(marks.length).toBeGreaterThan(12);
    for (let i = 1; i < marks.length; i++) expect(marks[i] - marks[i - 1]).toBeLessThan(0.9);

    // The discs only glow late, and never for a short stop, while the heat the dash shows runs ahead
    fx.reset();
    const glow = [];
    const discs = Array.from({ length: 4 }, (_, i) => ({ userData: { setBrakeGlow: (v) => { glow[i] = v; } } }));
    for (let f = 0; f < 20; f++) fx.update({ state: highSpdState, carGroup: car, wheelMeshes: discs, camera: cam, dtSec: 1 / 60, brake: 1 });
    expect(fx._brakeHeat[0]).toBeGreaterThan(0.72);
    expect(glow[0]).toBeLessThan(0.35);
    for (let f = 0; f < 150; f++) fx.update({ state: highSpdState, carGroup: car, wheelMeshes: discs, camera: cam, dtSec: 1 / 60, brake: 1 });
    expect(glow[0]).toBeGreaterThan(0.75);

    // 5. Catastrophic engine-bay fire: NO fire at engineDmg=0.40/overallDmg=0.40;
    //    reliably ignites at engineDmg=0.58 and on 100%-totaled wrecks (overallDmg>=0.90, engineDmg>=0.45)
    fx.reset();
    for (let f = 0; f < 12; f++) {
      fx.updateDamagePlumes(1 / 60, car.position, car.quaternion, [0, 0, 12], { engineDmg: 0.40, overallDmg: 0.40 });
      fx.update({ state: cruiseState, carGroup: car, wheelMeshes: [], camera: cam, dtSec: 1 / 60 });
    }
    expect(fx._fireMesh.visible).toBe(false);
    expect(fx._fireMesh.count).toBe(0);
    expect(fx._crashLight.intensity).toBe(0);

    fx.reset();
    for (let f = 0; f < 12; f++) {
      fx.updateDamagePlumes(1 / 60, car.position, car.quaternion, [0, 0, 12], { engineDmg: 0.58 });
      fx.update({ state: cruiseState, carGroup: car, wheelMeshes: [], camera: cam, dtSec: 1 / 60 });
    }
    expect(fx._fireMesh.visible).toBe(true);
    expect(fx._fireMesh.count).toBeGreaterThan(0);
    expect(fx._smokeMesh.count).toBeGreaterThan(0);
    expect(fx._crashLight.intensity).toBeGreaterThanOrEqual(2.0);
    expect(fx._crashLight.intensity).toBeLessThanOrEqual(4.4);

    fx.reset();
    for (let f = 0; f < 12; f++) {
      fx.updateDamagePlumes(1 / 60, car.position, car.quaternion, [0, 0, 0], { engineDmg: 0.48, overallDmg: 1.0 });
      fx.update({ state: cruiseState, carGroup: car, wheelMeshes: [], camera: cam, dtSec: 1 / 60 });
    }
    expect(fx._fireMesh.visible).toBe(true);
    expect(fx._fireMesh.count).toBeGreaterThan(0);
    expect(fx._smokeMesh.count).toBeGreaterThan(0);
    expect(fx._crashLight.intensity).toBeGreaterThanOrEqual(2.0);
    expect(fx._crashLight.intensity).toBeLessThanOrEqual(4.4);
  });

  it("co-deforms continuous perimeter Armco, top rails, catch-fence & uprights with zero detachment and snaps scuffs onto deformed lateral faces (rejecting ±tangent end-cap normals)", () => {
    const track = loadTrack("../../assets/tracks/week-902651/track.bin");
    const scene = new THREE.Scene();
    const ambGroup = buildAmbience(track);
    scene.add(ambGroup);
    const fx = new RaceEffects(scene);
    const dw = ambGroup.userData.destructibleWorld;
    expect(typeof ambGroup.userData.snapScuffToBarrier).toBe("function");

    // 1. Perimeter rails, top rails & catch-fence mesh must be continuous vertex-indexed THREE.Meshes (zero 1-bay instanced boxes!)
    const perimRails = ambGroup.getObjectByName("Perimeter rails");
    const perimTopRails = ambGroup.getObjectByName("Perimeter top rails");
    const perimFence = ambGroup.getObjectByName("Perimeter catch-fence mesh");
    const perimUprights = ambGroup.getObjectByName("Perimeter uprights");
    expect(perimRails?.isMesh && !perimRails.isInstancedMesh).toBe(true);
    expect(perimTopRails?.isMesh && !perimTopRails.isInstancedMesh).toBe(true);
    expect(perimFence?.isMesh && !perimFence.isInstancedMesh).toBe(true);
    expect(perimRails.geometry.index).not.toBeNull();
    expect(perimTopRails.geometry.index).not.toBeNull();
    expect(perimFence.geometry.index).not.toBeNull();
    expect(perimUprights?.isInstancedMesh).toBe(true);

    const origRailPos = Float32Array.from(perimRails.geometry.attributes.position.array);
    const origTopPos = Float32Array.from(perimTopRails.geometry.attributes.position.array);
    const origFencePos = Float32Array.from(perimFence.geometry.attributes.position.array);
    const origPostMat = Float32Array.from(perimUprights.instanceMatrix.array);

    // Pick a full-height interior perimeter upright post (mid-run, height > 3.5 m)
    const meta = perimUprights.userData.perimPostMeta;
    expect(Array.isArray(meta) && meta.length > 4).toBe(true);
    const m4 = new THREE.Matrix4();
    const postPos = new THREE.Vector3();
    const postQuat = new THREE.Quaternion();
    const postScl = new THREE.Vector3();
    let targetIdx = -1;
    for (let i = 2; i < meta.length - 2; i++) {
      if (meta[i].height > 3.5) { targetIdx = i; break; }
    }
    expect(targetIdx).toBeGreaterThanOrEqual(0);

    perimUprights.getMatrixAt(targetIdx, m4);
    m4.decompose(postPos, postQuat, postScl);
    const prevPos = new THREE.Vector3();
    const nextPos = new THREE.Vector3();
    perimUprights.getMatrixAt(targetIdx - 1, m4);
    prevPos.setFromMatrixPosition(m4);
    perimUprights.getMatrixAt(targetIdx + 1, m4);
    nextPos.setFromMatrixPosition(m4);

    // Construct an internal Box3D end-cap ±tangent seam normal parallel to the barrier length
    const tangent = new THREE.Vector3(nextPos.x - prevPos.x, 0, nextPos.z - prevPos.z).normalize();
    const lateral = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
    const toRoad = (s) => Math.min(...track.center.map((c) => Math.hypot(c[0] - postPos.x - lateral.x * s, c[2] - postPos.z - lateral.z * s)));
    if (toRoad(-1) < toRoad(1)) lateral.negate();

    // Place car 2.5 m off the barrier on the track-facing side
    const hitBaseY = meta[targetIdx].groundY;
    const hitPos = new THREE.Vector3(postPos.x + lateral.x * 0.18, hitBaseY + 0.58, postPos.z + lateral.z * 0.18);
    const carPos = new THREE.Vector3(postPos.x + lateral.x * 2.5, hitBaseY + 0.55, postPos.z + lateral.z * 2.5);

    // Pre-deformation snap position for comparison
    const preSnapPos = new THREE.Vector3();
    const preSnapNorm = new THREE.Vector3();
    const preKind = ambGroup.userData.snapScuffToBarrier(hitPos, tangent, carPos, preSnapPos, preSnapNorm);
    expect(preKind).toBe(1); // 3-course perimeter Armco

    // Deform with a bogus ±tangent end-cap normal + carPos: must still push cleanly INWARD along -lateral!
    const dented = dw.deformArmco(hitPos, tangent, 1.35, carPos);
    expect(dented).toBe(true);

    const countMoved = (origArr, curArr) => {
      let moved = 0;
      for (let i = 0; i < origArr.length; i += 3) {
        if (Math.hypot(curArr[i] - origArr[i], curArr[i + 1] - origArr[i + 1], curArr[i + 2] - origArr[i + 2]) > 1e-3) {
          moved++;
        }
      }
      return moved;
    };
    expect(countMoved(origRailPos, perimRails.geometry.attributes.position.array)).toBeGreaterThan(20);
    expect(countMoved(origTopPos, perimTopRails.geometry.attributes.position.array)).toBeGreaterThan(6);
    expect(countMoved(origFencePos, perimFence.geometry.attributes.position.array)).toBeGreaterThan(8);

    // Verify bent upright post top stays welded to deformed Perimeter catch-fence top & top rail (ZERO detachment!)
    perimUprights.getMatrixAt(targetIdx, m4);
    m4.decompose(postPos, postQuat, postScl);
    const postAxis = new THREE.Vector3(0, 1, 0).applyQuaternion(postQuat).normalize();
    const topAboveMid = meta[targetIdx].height * 0.5 - 0.06; // exact MESH_BASE_Y + extraH height
    const bentPostFenceTop = postPos.clone().addScaledVector(postAxis, topAboveMid);
    const fenceArr = perimFence.geometry.attributes.position.array;
    let minFenceTopGap = Infinity;
    for (let i = 0; i < fenceArr.length; i += 3) {
      const d = Math.hypot(
        fenceArr[i] - bentPostFenceTop.x,
        fenceArr[i + 1] - bentPostFenceTop.y,
        fenceArr[i + 2] - bentPostFenceTop.z,
      );
      if (d < minFenceTopGap) minFenceTopGap = d;
    }
    expect(minFenceTopGap).toBeLessThan(0.05);

    // Post-deformation snapScuffToBarrier must reject ±tangent, face carPos, and snap inward onto the bent rail!
    const outPos = new THREE.Vector3();
    const outNorm = new THREE.Vector3();
    const kind = ambGroup.userData.snapScuffToBarrier(hitPos, tangent, carPos, outPos, outNorm);
    expect(kind).toBe(1);
    expect(Math.abs(outNorm.dot(tangent))).toBeLessThan(0.35);
    const toCar = carPos.clone().sub(hitPos).setY(0).normalize();
    expect(outNorm.dot(toCar)).toBeGreaterThan(0.85);
    const inwardShift = (preSnapPos.x - outPos.x) * lateral.x + (preSnapPos.z - outPos.z) * lateral.z;
    expect(inwardShift).toBeGreaterThan(0.12);
    // Seen from behind the fence the scuff follows the bent rail as well
    const behindCar = new THREE.Vector3(postPos.x - lateral.x * 2.5, hitBaseY + 0.55, postPos.z - lateral.z * 2.5), behindPos = new THREE.Vector3(), behindNorm = new THREE.Vector3();
    expect(ambGroup.userData.snapScuffToBarrier(hitPos, tangent, behindCar, behindPos, behindNorm)).toBe(1);
    expect(behindNorm.dot(lateral)).toBeLessThan(-0.85);
    expect((preSnapPos.x - behindPos.x) * lateral.x + (preSnapPos.z - behindPos.z) * lateral.z).toBeGreaterThan(0.12 + 0.1);

    // Anti-concave Z-occlusion: snapped scuff center must sit at or proud of the maximum car-facing W-beam crest
    // inside the decal footprint (|dAlong| <= 0.72 m, |oy - targetY| <= 0.42 m)
    const railArr = perimRails.geometry.attributes.position.array;
    const segTx = -preSnapNorm.z;
    const segTz = preSnapNorm.x;
    let maxFootprintCrestLat = -Infinity;
    for (let i = 0; i < origRailPos.length; i += 3) {
      const ox = origRailPos[i], oy = origRailPos[i + 1], oz = origRailPos[i + 2];
      if (Math.abs(oy - hitPos.y) > 0.42) continue;
      const rx = ox - preSnapPos.x;
      const rz = oz - preSnapPos.z;
      const dAlong = rx * segTx + rz * segTz;
      if (Math.abs(dAlong) > 0.72) continue;
      const origFaceOffset = rx * preSnapNorm.x + rz * preSnapNorm.z;
      if (origFaceOffset < -0.06 || origFaceOffset > 0.08) continue;
      const curLat = (railArr[i] - preSnapPos.x) * preSnapNorm.x + (railArr[i + 2] - preSnapPos.z) * preSnapNorm.z;
      if (curLat > maxFootprintCrestLat) maxFootprintCrestLat = curLat;
    }
    expect(Number.isFinite(maxFootprintCrestLat)).toBe(true);
    const snapLatRel = (outPos.x - preSnapPos.x) * preSnapNorm.x + (outPos.z - preSnapPos.z) * preSnapNorm.z;
    expect(snapLatRel).toBeGreaterThanOrEqual(maxFootprintCrestLat - 1e-4);

    // Scuff placed flush with THREE.FrontSide inside 3-course perimeter Armco Y bounds (0.36..0.82 m above ground)
    expect(fx._wallScuffMesh.material.side).toBe(THREE.FrontSide);
    fx.addWallScuff(outPos, outNorm, 1.2, COLLIDER_MATERIAL.STEEL, hitBaseY, kind);
    expect(fx._wallScuffMesh.count).toBe(1);
    fx._wallScuffMesh.getMatrixAt(0, m4);
    const scuffWorldPos = new THREE.Vector3().setFromMatrixPosition(m4);
    expect(scuffWorldPos.y).toBeGreaterThanOrEqual(hitBaseY + 0.36 - 1e-4);
    expect(scuffWorldPos.y).toBeLessThanOrEqual(hitBaseY + 0.82 + 1e-4);
    const distFromBentFace = scuffWorldPos.clone().sub(outPos).dot(outNorm);
    expect(distFromBentFace).toBeGreaterThan(0.02);
    expect(distFromBentFace).toBeLessThan(0.05);

    // Clean bitwise restore on resetDestructibles()
    dw.resetDestructibles();
    for (let i = 0; i < origRailPos.length; i++) expect(perimRails.geometry.attributes.position.array[i]).toBe(origRailPos[i]);
    for (let i = 0; i < origTopPos.length; i++) expect(perimTopRails.geometry.attributes.position.array[i]).toBe(origTopPos[i]);
    for (let i = 0; i < origFencePos.length; i++) expect(perimFence.geometry.attributes.position.array[i]).toBe(origFencePos[i]);
    for (let i = 0; i < origPostMat.length; i++) expect(perimUprights.instanceMatrix.array[i]).toBe(origPostMat[i]);
  }, HEAVY_TEST_TIMEOUT_MS);

  it("dispatches ONE unified impact VFX burst + fence ripple with real terrain groundY, fires front lockup smoke at brake=0.45/slip=-0.45, coats tires off-track & prevents foam tombstones/clipping", () => {
    const track = loadTrack("../../assets/tracks/week-902651/track.bin");
    const scene = new THREE.Scene();
    const ambGroup = buildAmbience(track);
    scene.add(ambGroup);
    const fx = new RaceEffects(scene);
    const car = new THREE.Group();
    const c0 = track.center[0];
    const groundY = ambGroup.userData.sampleGroundHeight(c0[0], c0[2]);
    car.position.set(c0[0], groundY + 0.55, c0[2]);
    scene.add(car);
    const dm = new DestructionManager(scene, car, [], ambGroup, track, fx);

    // 1. Unified single-dispatch impact VFX + fence ripple with real terrain groundY (no mid-air bounce!)
    const emitSpy = vi.spyOn(fx, "emitMaterialImpact");
    const rippleSpy = vi.spyOn(ambGroup.userData, "triggerFenceRipple");
    const tallImpactPos = [c0[0], groundY + 1.65, c0[2]];
    dm.handleImpact(
      { colliderId: 0, kind: COLLIDER_KIND.ARMCO_RAIL, material: COLLIDER_MATERIAL.STEEL, pos: tallImpactPos, normal: [0, 0, 1], speed: 24 },
      car.position,
      car.quaternion,
      [0, 0, -24],
      [0, 0, 0],
    );
    expect(emitSpy).toHaveBeenCalledTimes(1);
    expect(rippleSpy).toHaveBeenCalledTimes(1);
    expect(emitSpy.mock.calls[0][4]).toBeCloseTo(groundY, 3);
    const liveSparks = fx._sparkPool.filter((p) => p.alive);
    expect(liveSparks.length).toBeGreaterThanOrEqual(18);
    for (const sp of liveSparks) {
      expect(sp.groundY).toBeCloseTo(groundY, 3);
    }

    // Also verify WOOD/CONCRETE pebbles receive real terrain groundY (never py - 0.28!)
    fx.reset();
    dm.handleImpact(
      { colliderId: 0, kind: COLLIDER_KIND.TREE_TRUNK, material: COLLIDER_MATERIAL.WOOD, pos: tallImpactPos, normal: [1, 0, 0], speed: 22 },
      car.position,
      car.quaternion,
      [-22, 0, 0],
      [0, 0, 0],
    );
    const liveChips = fx._pebblePool.filter((p) => p.alive);
    expect(liveChips.length).toBeGreaterThanOrEqual(10);
    for (const ch of liveChips) {
      expect(ch.groundY).toBeCloseTo(groundY, 3);
    }

    // 2. Front lockup smoke fires cleanly at brake=0.45, slipRatio=-0.45 with forward velocity carry & brisk drag
    fx.reset();
    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.1, 1000);
    cam.position.set(c0[0], groundY + 2.4, c0[2] - 6.0);
    const modLockState = {
      tick: 2,
      speed: 34,
      linVel: [0, 0, 34],
      wheels: Array.from({ length: 4 }, (_, w) => ({
        pos: [c0[0] + (w % 2 ? 0.84 : -0.84), groundY + 0.33, c0[2] + (w < 2 ? 1.3 : -1.3)],
        compression: 0.06,
        slipAngle: 0.05,
        slipRatio: w < 2 ? -0.45 : -0.05,
      })),
    };
    for (let f = 0; f < 10; f++) {
      fx.update({ state: modLockState, carGroup: car, wheelMeshes: [], camera: cam, dtSec: 1 / 60, brake: 0.45 });
    }
    const frontLockSmoke = fx._smokePool.filter((p) => p.alive);
    expect(frontLockSmoke.length).toBeGreaterThanOrEqual(20);
    expect(frontLockSmoke.some((p) => p.vel.z > 2.5 && p.drag >= 2.5 && p.r >= p.b)).toBe(true);

    // 3. Boosted off-track tire dirt rapidly coats tires >= 0.75 within 1.0 s off-track
    fx.reset();
    const offTrackState = {
      tick: 3,
      speed: 14,
      linVel: [0, 0, 14],
      wheels: Array.from({ length: 4 }, (_, w) => ({
        pos: [c0[0] + (w % 2 ? 0.84 : -0.84), groundY + 0.33, c0[2] + (w < 2 ? 1.3 : -1.3)],
        compression: 0.06,
        slipAngle: 0.1,
        slipRatio: 0,
      })),
    };
    // The destruction manager supplied a road-edge sampler. The chassis
    // flag alone must not coat four tyres still on the grid.
    const crossing = () => fx.update({ state: offTrackState, carGroup: car, wheelMeshes: [],
      camera: cam, dtSec: 1 / 60, offTrack: true });
    crossing();
    expect(Array.from(fx._tireDirt)).toEqual([0, 0, 0, 0]);
    const [tx, , tz] = track.tangent[0];
    const offset = (track.width[0] * .5 + 3) / Math.hypot(tx, tz);
    for (const { pos } of offTrackState.wheels) {
      pos[0] += tz * offset;
      pos[2] -= tx * offset;
      pos[1] = ambGroup.userData.sampleGroundHeight(pos[0], pos[2]) + .33;
      expect(fx._roadEdge(pos[0], pos[2])).toBeGreaterThan(.15);
    }
    for (let f = 0; f < 60; f++) crossing();
    for (let i = 0; i < 4; i++) {
      expect(fx._tireDirt[i]).toBeGreaterThanOrEqual(0.75);
    }

    // 4. Foam chunk low vertical restitution (0.18), chassis AABB push-out (never clips front wishbones!) & lay-flat settling
    dm.reset();
    const plank = dm._allocPoolItem(dm._foamPool);
    plank.pos.set(car.position.x + 0.45, groundY + 0.18, car.position.z + 1.35); // directly inside front wishbone envelope!
    plank.vel.set(0, -0.5, 0);
    plank.angVel.set(0.2, 0.1, 0.2);
    plank.quat.identity(); // standing vertically upright!
    plank.hx = 0.18;
    plank.hy = 0.13;
    plank.hz = 0.036;
    expect(plank.restitution).toBeLessThanOrEqual(0.20);

    dm.update(1 / 60, null, cam, car.position, car.quaternion);
    const localAfterPush = plank.pos.clone().sub(car.position);
    expect(Math.abs(localAfterPush.x) >= 1.06 || localAfterPush.z >= 2.62 || localAfterPush.z <= -2.40).toBe(true);

    for (let f = 0; f < 140; f++) dm.update(1 / 60, null, cam, car.position, car.quaternion);
    expect(plank.sleeping).toBe(true);
    const plankNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(plank.quat);
    expect(Math.abs(plankNormal.y)).toBeGreaterThan(0.95);

    // 5. Upgraded crash VFX pools: multi-scale carbon plates + splinters, shockwave dust ring, & part/wheel detach bursts
    expect(fx._smokePool.length).toBeGreaterThanOrEqual(900);
    expect(fx._sparkPool.length).toBeGreaterThanOrEqual(480);
    expect(dm._shardPool.items.length).toBeGreaterThanOrEqual(400);

    fx.reset();
    dm.reset();
    const hitPos = new THREE.Vector3(c0[0] + 2, groundY + 0.35, c0[2] + 3);
    dm.handleImpact({
      colliderId: 0,
      kind: COLLIDER_KIND.ARMCO_RAIL,
      material: COLLIDER_MATERIAL.STEEL,
      pos: [hitPos.x, hitPos.y, hitPos.z],
      normal: [0, 0.1, -1],
      speed: 44,
      severity: 1.6,
    }, car.position, car.quaternion, [0, 0, 44], [0, 1.2, 0]);
    const steelShards = dm._shardPool.items.filter((it) => it.active);
    expect(steelShards.length).toBeGreaterThanOrEqual(50);
    expect(steelShards.some((sh) => sh.scale.x > 0.55)).toBe(true);
    expect(fx._sparkPool.filter((p) => p.alive).length).toBeGreaterThanOrEqual(60);
    expect(fx._smokePool.filter((p) => p.alive).length).toBeGreaterThanOrEqual(24);

    // Structural part & wheel shear detach burst emits glowing rotor sparks + carbon/rubber smoke with zero light add/remove
    fx.reset();
    fx.emitPartDetachBurst(hitPos, new THREE.Vector3(1, 0.4, 0), 1.3, true, groundY);
    expect(fx._sparkPool.filter((p) => p.alive).length).toBeGreaterThanOrEqual(30);
    expect(fx._smokePool.filter((p) => p.alive).length).toBeGreaterThanOrEqual(14);
  }, HEAVY_TEST_TIMEOUT_MS);
});
