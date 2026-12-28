import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdPhones, PHONES, SHARE } from "../public/js/crowd-phones.js";
import { RescueLights } from "../public/js/rescue-lights.js";

const BITS = { REC: 20, PERSON: 4, SMASHED: 32768, BANNER: 2048, CUP: 256, FLAG: 1024, UMBRELLA: 4096, KID: 512, MODE: 3 };
const crowd = (n, flags = 4) => {
  const array = new Float32Array(n * 20);
  for (let i = 0; i < n; i++) array.set([i % 40, 5 + Math.floor(i / 40), i * 0.01, 0, (i * 0.618034) % 1, 0, flags, 1], i * 20);
  return { array, count: n };
};
const V4 = () => ({ value: [new THREE.Vector4(), new THREE.Vector4()] });
const phones = (night) => new CrowdPhones({ uCrowdNight: { value: night }, uWindTime: { value: 3 }, uCrowdClear: V4(), uCrowdEvac: V4() }, BITS);

describe("phones of the crowd", () => {
  it("are not drawn by day and cost nothing then", () => {
    const p = phones(0);
    p.step(1, [crowd(3000)]);
    expect(p.points.visible).toBe(false);
    expect(p.points.geometry.drawRange.count).toBe(0);
  });

  it("are held up by about one in fifteen after dark, never by more than there is room for", () => {
    const p = phones(1);
    p.step(1, [crowd(3000)]);
    expect(p.points.visible).toBe(true);
    const n = p.points.geometry.drawRange.count;
    expect(n).toBeGreaterThan(3000 * SHARE * 0.7);
    expect(n).toBeLessThan(3000 * SHARE * 1.3);
    expect(p.pick([crowd(20000), crowd(20000)])).toBeLessThanOrEqual(PHONES);
  });

  it("leave with their owners: no phone over a wrecked or an empty seat", () => {
    const p = phones(1);
    expect(p.pick([crowd(3000, 4 | 32768)])).toBe(0);
    expect(p.pick([crowd(3000, 8)])).toBe(0);
  });

  it.each(["BANNER", "CUP", "FLAG", "UMBRELLA", "KID"])("does not add a distant flash to %s", kind => {
    const p = phones(1);
    expect(p.pick([crowd(3000, BITS.PERSON | BITS[kind])])).toBe(0);
  });

  it("stay where they are until seats are lost", () => {
    const p = phones(1), v = [crowd(600)];
    p.step(4, v);
    const { version } = p.points.geometry.attributes.position;
    p.step(4, v);
    expect(p.points.geometry.attributes.position.version).toBe(version);
    p.step(5, v);
    expect(p.points.geometry.attributes.position.version).toBeGreaterThan(version);
  });
});

describe("medical warning light", () => {
  it("flashes blue before the cockpit, twice a second", () => {
    const L = new RescueLights(THREE), car = new THREE.Matrix4().makeTranslation(10, 0, 20), at = new THREE.Vector3();
    let on = 0;
    for (let k = 0; k < 100; k++) {
      L.begin(new THREE.Vector3(10, 1, 32), new THREE.Vector3(0, 0, -1), 1, k / 100, 0.01);
      L.medical(car.elements);
      if (!L.n) continue;
      on++;
      expect(L.glows.instanceColor.getZ(0)).toBeGreaterThan(3 * L.glows.instanceColor.getX(0));
      at.setFromMatrixPosition(new THREE.Matrix4().fromArray(L.glows.instanceMatrix.array, 0));
      expect(at.distanceTo(new THREE.Vector3(10, 0.45, 21.08))).toBeLessThan(0.9);
    }
    expect(on).toBeGreaterThan(35);
    expect(on).toBeLessThan(65);
    L.dispose();
  });
});
