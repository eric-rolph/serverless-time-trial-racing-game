import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { BufferAttribute, BufferGeometry, Triangle, Vector3 } from "../public/vendor/three.module.js";
import { GLTFLoader } from "../public/vendor/GLTFLoader.js";
import { MIRROR, MIRROR_STAYS, buildMirror, mirrorGround } from "../public/js/car-mirrors.js";
import { buildCar } from "../public/js/car.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const C = Math.cos(MIRROR.turn), S = Math.sin(MIRROR.turn);
let ground, ar01Body;

beforeAll(async () => {
  const buf = fs.readFileSync(path.resolve(here, "../public/models/ar01_body.glb"));
  ar01Body = await new Promise((done, fail) => new GLTFLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "", done, fail));
  ar01Body.scene.updateMatrixWorld(true);
  const painted = [];
  ar01Body.scene.traverse((o) => {
    if (!o.isMesh || o.name !== "near_scarlet") return;
    const p = o.geometry.attributes.position, v = new Vector3(), at = new Float32Array(p.count * 3); // the file holds small whole numbers
    for (let i = 0; i < p.count; i++) v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld).toArray(at, i * 3);
    painted.push(new BufferGeometry().setAttribute("position", new BufferAttribute(at, 3)).setIndex(o.geometry.index));
  });
  ground = mirrorGround(painted);
});

const points = (geo) => { const p = geo.attributes.position; return Array.from({ length: p.count }, (_, i) => new Vector3().fromBufferAttribute(p, i)); };
/** Own axes of the left mirror: outward along the glass, up, ahead out of the back of the glass. */
const own = (p, s) => { const x = s * p.x - MIRROR.x, z = p.z - MIRROR.z, u = x * C - z * S; return [u, p.y - MIRROR.y - 0.045 * u, x * S + z * C]; };
/** Is there painted skin straight above the point? */
function skinAbove(p) {
  const t = new Triangle(), o = new Vector3();
  for (let i = 0; i < ground.length; i += 9) {
    t.a.set(ground[i], 0, ground[i + 2]); t.b.set(ground[i + 3], 0, ground[i + 5]); t.c.set(ground[i + 6], 0, ground[i + 8]);
    if (!t.getBarycoord(o.set(Math.abs(p.x), 0, p.z), o) || Math.min(o.x, o.y, o.z) < 0) continue;
    if (ground[i + 1] * o.x + ground[i + 4] * o.y + ground[i + 7] * o.z > p.y) return true;
  }
  return false;
}

describe("door mirrors", () => {
  it("are held by stays that start inside the bodywork and end inside the housing", () => {
    for (const style of MIRROR_STAYS) for (const s of [1, -1]) for (const fine of [true, false]) {
      const m = buildMirror(ground, s, { style, fine }), segs = fine ? 14 : 8;
      expect(m.mount).toHaveLength(3); // the edge round the glass and two stays
      for (const stay of m.mount.slice(1)) {
        const all = points(stay), foot = all.at(-2), head = all.at(-1); // middle of both ends
        expect(skinAbove(foot), `${style} foot`).toBe(true);
        const root = all.slice(0, segs).filter(skinAbove).length;
        expect(root, `${style} root`).toBeGreaterThanOrEqual(segs * 0.6);
        const [u, v, w] = own(head, s);
        expect(Math.abs(u)).toBeLessThan(0.095);
        expect(Math.abs(v)).toBeLessThan(0.025);
        expect(w).toBeGreaterThan(0.015);
        // Nothing of a stay may stand between the driver and the picture in the glass
        const before = all.filter((p) => { const [a, b, c] = own(p, s); return c < -0.001 && Math.abs(a) < 0.1055 && Math.abs(b) < 0.0364; });
        expect(before, `${style} in front of the glass`).toHaveLength(0);
      }
    }
  });

  it("show the picture upright and the right way round, each half on its own side", () => {
    for (const s of [1, -1]) {
      const { glass } = buildMirror(ground, s), p = points(glass), uv = glass.attributes.uv, pane = glass.attributes.aMirrorUv;
      const half = s > 0 ? [0.504, 0.996] : [0.004, 0.496];
      let facing = 0;
      for (let i = 0; i < p.length; i++) {
        expect(uv.getX(i)).toBeGreaterThan(half[0]); expect(uv.getX(i)).toBeLessThan(half[1]);
        expect(uv.getY(i)).toBeGreaterThan(0.2); expect(uv.getY(i)).toBeLessThan(0.8);
        expect(Math.abs(pane.getX(i))).toBeLessThanOrEqual(1.001); expect(Math.abs(pane.getY(i))).toBeLessThanOrEqual(1.001);
        facing += glass.attributes.normal.getZ(i) / p.length;
      }
      expect(facing).toBeLessThan(-0.8); // towards the driver
      const by = (k) => p.map((q, i) => i).sort((a, b) => p[a][k] - p[b][k]);
      const x = by("x"), y = by("y");
      expect(uv.getX(x.at(-1))).toBeGreaterThan(uv.getX(x[0])); // the car's left (+x) shows what is behind on the left
      expect(uv.getY(y.at(-1))).toBeGreaterThan(uv.getY(y[0]));
    }
  });

  it("come off the car in one piece: housing, stays, glass and lamp", () => {
    const car = buildCar(0xed3b31, 1, false, true, { ar01Body });
    for (const [side, part] of [["left", "mirror_L"], ["right", "mirror_R"]]) {
      const own = car.userData.detachableParts[part], names = own.userData.bodyMeshes.map((m) => m.name.replace("AR-01 / ", ""));
      expect(names.sort()).toEqual([`${side} mirror`, `${side} mirror_lamp`, `${side} mirror_mount`, `${side} mirror_shell`]);
      for (const m of own.userData.bodyMeshes) expect(m.parent).toBe(own);
    }
  });
});
