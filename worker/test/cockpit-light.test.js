import { describe, expect, it } from "vitest";
import { Group, Mesh, BufferGeometry, MeshStandardMaterial, Vector3 } from "../public/vendor/three.module.js";
import { OPENING, lightThroughOpening } from "../public/js/cockpit-light.js";
import { buildCar } from "../public/js/car.js";
import { rimHeight } from "../public/js/cockpit-interior.js";

const car = buildCar(0xed3b31, 1, false, true), mats = new Map(), lit = [];
car.traverse((o) => { for (const m of [].concat(o.material ?? [])) if (m.userData?.seatLight) { mats.set(m, o); lit.push(o.name); } });

describe("sky light in the cockpit", () => {
  it("reaches what is used only inside the tub, not the bodywork and not what shines itself", () => {
    const names = lit.join();
    for (const part of ["glove skin", "arm", "legs cloth", "tub skin", "wheel body"]) expect(names).toContain(part);
    for (const part of ["leds", "lights", "oled", "halo", "scarlet", "tyre"]) expect(names).not.toContain(part);
  });

  it("puts the opening where the rim of the tub is", () => {
    for (const z of [0, 0.2, 0.4]) expect(Math.abs(OPENING.y - rimHeight(z))).toBeLessThan(0.012);
  });

  it("knows where the car is when a material is drawn, also after it has moved", () => {
    const [material] = mats.keys(), shader = { uniforms: {}, vertexShader: "", fragmentShader: "#include <common>\nvoid main() {\n#include <aomap_fragment>\n}" };
    material.onBeforeCompile(shader, null);
    expect(shader.fragmentShader).toContain("seatSky(");
    car.position.set(120, 3, -40); car.rotation.y = 0.7; car.updateMatrixWorld(true);
    const p = new Vector3(0.1, 0.3, 0.2), back = p.clone().applyMatrix4(car.matrixWorld).applyMatrix4(shader.uniforms.uSeatFromWorld.value);
    expect(back.distanceTo(p)).toBeLessThan(1e-6);
  });

  it("lets the gloves cast shadows only while the camera sits in the car", () => {
    const glove = car.userData.driverRig.arms[0].glove.mesh;
    expect(glove.castShadow).toBe(false);
    car.userData.setCockpitView(true);
    expect(glove.castShadow).toBe(true);
    car.userData.setCockpitView(false);
    expect(glove.castShadow).toBe(false);
  });

  it("keeps materials with different hooks of their own in different programs", () => {
    const group = new Group(), a = new MeshStandardMaterial(), b = new MeshStandardMaterial(), c = new MeshStandardMaterial();
    a.onBeforeCompile = (s) => { s.first = true; }; b.onBeforeCompile = (s) => { s.second = true; };
    c.customProgramCacheKey = () => "own";
    for (const m of [a, b, c]) group.add(new Mesh(new BufferGeometry(), m));
    expect(lightThroughOpening(group, [group]).size).toBe(3);
    expect(new Set([a, b, c].map((m) => m.customProgramCacheKey())).size).toBe(3);
    expect(c.customProgramCacheKey()).toMatch(/^own/);
  });
});
