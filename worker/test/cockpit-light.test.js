import { describe, expect, it } from "vitest";
import { Group, Mesh, BufferGeometry, MeshStandardMaterial, Vector3 } from "../public/vendor/three.module.js";
import { readFileSync } from "node:fs";
import { OPENING, OVER_LAP, lightThroughOpening } from "../public/js/cockpit-light.js";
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

  it("lets the lamps of a night circuit in through the opening only, on every material alike", () => {
    // The two lines of lighting.js that add the lamps' light: this file takes them over by their text
    const lamps = ["reflectedLight.directDiffuse += atmoClIrr *", "reflectedLight.directSpecular += atmoClIrr *"];
    const lighting = readFileSync(new URL("../public/js/lighting.js", import.meta.url), "utf8");
    for (const line of lamps) expect(lighting.split(line)).toHaveLength(2);
    for (const [material] of mats) {
      const shader = { uniforms: {}, vertexShader: "", fragmentShader: "void main() {\n" + lamps.map((l) => l + " x;").join("\n") + "\n#include <aomap_fragment>\n}" };
      material.onBeforeCompile(shader, null);
      if (!shader.fragmentShader.includes("seatSky(")) continue; // a material of another kind
      for (const line of lamps) expect(shader.fragmentShader).not.toContain(line);
      expect(shader.fragmentShader).toContain("reflectedLight.directDiffuse += seatLampD * ((seatB + (1. - seatB) * seatS.x) * seatDeep)");
      // Parts of the tub know how deep they lie; arms and gloves do not carry that number
      expect(shader.fragmentShader.includes("seatDeep = vColor.a")).toBe(material.userData.apexTubDark === true);
    }
  });

  it("lets the light that throws the shadows in by its own ray, not through the nose", () => {
    const [material] = mats.keys(), shader = { uniforms: {}, vertexShader: "", fragmentShader: "#include <aomap_fragment>" };
    material.onBeforeCompile(shader, null);
    const text = shader.fragmentShader, sun = text.indexOf("reflectedLight.directDiffuse *= seatSun"), lamps = text.indexOf("reflectedLight.directDiffuse += seatLampD");
    expect(text).toContain("float seatRay(vec3 p, vec3 to)");
    // First the sun is cut, then the lamps are added: they come in by their own rule
    expect(sun).toBeGreaterThan(0); expect(lamps).toBeGreaterThan(sun);
    expect(text).not.toMatch(/NaN|undefined/);
  });

  it("counts the wheel and the forearms as standing between the sky and the lap", () => {
    expect(OVER_LAP).toHaveLength(3);
    for (const [x, y, z, r] of OVER_LAP) {
      // Under the rim, in front of the chest, inside the walls
      expect(y + r).toBeLessThan(OPENING.y + 0.06);
      expect(z).toBeGreaterThan(OPENING.back + 0.1); expect(z).toBeLessThan(OPENING.front);
      expect(Math.abs(x) + r).toBeLessThan(OPENING.x);
    }
    const [material] = mats.keys(), shader = { uniforms: {}, vertexShader: "", fragmentShader: "#include <aomap_fragment>" };
    material.onBeforeCompile(shader, null);
    expect(shader.fragmentShader.match(/seatBall\(p, n, vec3/g)).toHaveLength(3);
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
