import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { DriverScene } from "../public/js/driver-scene.js";
import { AT } from "../public/js/driver-figure.js";
import { MedicalKit, PARTS } from "../public/js/medical-kit.js";
import { crashKind, loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";
import { HURT } from "../../tools/medic_clip.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Index the actual drawn triangles in bed coordinates. Only the cloth counts
// as cover, even where the buckle or webbing could conceal a break in it.
function surface(geometry, part, belt = false) {
  const { position, skinIndex, color } = geometry.attributes, index = geometry.index.array;
  const bins = new Map(), bin = x => Math.floor(x * 30);
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0)), hit = new THREE.Vector3();
  for (let i = 0; i < index.length; i += 3) {
    if (skinIndex.getX(index[i]) !== PARTS.indexOf(part)) continue;
    const roughness = color.getW(index[i]);
    if (belt ? Math.abs(roughness - .6) > .001 : roughness < .88) continue;
    const tri = [0, 1, 2].map(k => new THREE.Vector3().fromBufferAttribute(position, index[i + k]));
    const xs = tri.map(v => bin(v.x)), zs = tri.map(v => bin(v.z));
    for (let x = Math.min(...xs); x <= Math.max(...xs); x++) for (let z = Math.min(...zs); z <= Math.max(...zs); z++) {
      const key = x * 100 + z;
      if (!bins.has(key)) bins.set(key, []);
      bins.get(key).push(tri);
    }
  }
  return (x, z) => {
    ray.origin.set(x, 1, z);
    let top = -Infinity;
    for (const [a, b, c] of bins.get(bin(x) * 100 + bin(z)) ?? []) {
      if (ray.intersectTriangle(a, b, c, true, hit)) top = Math.max(top, hit.y);
    }
    return top;
  };
}

it("keeps the hip and shin restraints on the surface of the blanket", () => {
  const kit = new MedicalKit({ THREE }), top = surface(kit.geometry, "COVER");
  const { position, skinIndex, color, normal } = kit.geometry.attributes;
  const index = kit.geometry.index.array, centre = new THREE.Vector3(), p = new THREE.Vector3();
  let gap = Infinity, count = 0;
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i];
    if (skinIndex.getX(a) !== PARTS.indexOf("COVER") || Math.abs(color.getW(a) - .6) > .001 || normal.getY(a) <= 0) continue;
    centre.set(0, 0, 0);
    for (let j = i; j < i + 3; j++) centre.add(p.fromBufferAttribute(position, index[j]));
    const { x, y, z } = centre.multiplyScalar(1 / 3);
    if (z < .1 || Math.abs(x) > .28) continue; // leave out the chest and the rail anchors
    gap = Math.min(gap, y - top(x, z));
    count++;
  }
  kit.dispose();
  expect(count).toBeGreaterThan(100);
  expect(gap).toBeGreaterThan(0);
});

it.each([["trapped", "on wheels", "COVER"], ["dead", "nose up", "SHEET"]])("the stretcher %s scene has continuous cloth over the driver", async (injury, pose, part) => {
  const m = await loadModules(root), track = m.parseTrack(Uint8Array.from(readFileSync(path.join(root, "assets/tracks/gp/track.bin"))).buffer);
  const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 });
  rig.cl.figures.load = () => null;
  const kit = new MedicalKit({ THREE }), top = surface(kit.geometry, part);
  const chest = part === "COVER" ? surface(kit.geometry, part, true) : null;
  const driver = new DriverScene({ THREE, scene: new THREE.Scene(), seed: 5, doc: null }).prepare();
  const fig = driver.figures[0], { aLook } = fig.mesh.geometry.attributes;
  const watched = new Set(part === "COVER" ? ["strapped", "carried", "loaded"] : ["they stop"]);
  const point = new THREE.Vector3(), xyz = new Float64Array(3), local = new Float64Array(3);
  const kind = { ...crashKind(4), pose, level: 2, hurt: HURT[injury], fire: false, worldFire: false, two: false, player: true };
  let gap = Infinity;
  measure(rig, 115, { seconds: 86, kind, each() {
    const s = rig.rd.medical;
    if (!s?.live || s.t < .25 || !watched.delete(s.shot.name)) return;
    expect(s.bed.cover).toBe(part === "COVER");
    expect(!!s.bed.sheet).toBe(part === "SHEET");
    fig.pose(s.m);
    let count = 0, chestGap = Infinity;
    for (let i = 0; i < aLook.count; i++) {
      const piece = aLook.getX(i);
      if (piece > 4 && piece !== 9) continue; // body, suit, shoes, gloves and hair, without loose props
      fig.mesh.getVertexPosition(i, point);
      const [x, y, z] = s.m.frames[AT.OTHER].into(local, point.toArray(xyz));
      if (chest && y > .05 && z > -.408 && z < -.362) {
        const clearance = chest(x, z) - y;
        gap = Math.min(gap, clearance);
        if (Math.abs(x) < .10) chestGap = Math.min(chestGap, clearance);
      }
      if (y < .025 || (part === "COVER" && z < .035)) continue;
      gap = Math.min(gap, top(x, z) - y);
      count++;
    }
    expect(count).toBeGreaterThan(500);
    if (chest) expect(chestGap).toBeLessThan(.020);
  } });
  driver.dispose();
  kit.dispose();
  expect([...watched]).toEqual([]);
  expect(gap).toBeGreaterThan(.001);
}, 60000);
