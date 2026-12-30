import { describe, expect, it } from "vitest";
import { Matrix4, PerspectiveCamera, Scene, ShaderLib } from "../public/vendor/three.module.js";
import { buildCar } from "../public/js/car.js";
import { RivalWheels } from "../public/js/rival-wheels.js";

const scene = new Scene(), fleet = new RivalWheels(scene);
const cars = [0xed3b31, 0x2255cc].map((c, i) => {
  const car = buildCar(c, 1, true, false, null, { rival: true, movingHubs: true });
  car.position.set(i * 5, 0, i * 20);
  scene.add(car); fleet.add(car);
  return car;
});
const draw = () => { scene.updateMatrixWorld(); scene.onBeforeRender(); };
const mesh = (name) => fleet.group.children.find((m) => m.name === "Rival wheels / " + name);
const single = (car, name) => { const all = []; car.traverse((o) => { if (o.name === "AR-01 / " + name) all.push(o); }); return all; };

describe("the wheels of the field", () => {
  it("are drawn together, each where its own car has it", () => {
    for (const c of cars) c.userData.setWheelPose(0.1, 2, 0.5, 0, 12);
    draw();
    expect(mesh("front tire").count).toBe(4);
    expect(mesh("rear alloy").count).toBe(4);
    const at = new Matrix4();
    single(cars[1], "carcass").slice(0, 2).forEach((tyre, i) => {
      mesh("front tire").getMatrixAt(2 + i, at);
      at.elements.forEach((v, k) => expect(v).toBeCloseTo(tyre.matrixWorld.elements[k], 4));
      expect(tyre.material.every((m) => !m.visible)).toBe(true); // not twice
    });
  });

  it("leaves out hidden cars and lost wheels", () => {
    cars[0].visible = false; draw();
    expect(mesh("front tire").count).toBe(2);
    cars[1].userData.attachedWheels[0].visible = false; draw();
    expect(mesh("front tire").count).toBe(1);
    cars[0].visible = true; cars[1].userData.attachedWheels[0].visible = true; draw();
    expect(mesh("front tire").count).toBe(4);
  });

  it("gives every wheel its own heat, dirt and compound", () => {
    const [first] = fleet.cars[0].wheels, [second] = fleet.cars[1].wheels;
    first.holder.userData.setTireDirt(0.7); second.holder.userData.setBrakeGlow(0.9); second.holder.userData.setCompound("hard");
    second.holder.userData.flex(0, 1, 0, 0, 12, 0, 0.046, 0);
    draw();
    const g = mesh("front tire").geometry.attributes;
    expect(g.aWheelB.getX(0)).toBeCloseTo(0.7);
    expect(g.aWheelB.getX(2)).toBe(0);
    expect(g.aWheelD.getX(2)).toBeCloseTo(0.9);
    expect(g.aWheelC.getW(2)).toBe(1);
  });

  it("changes to rain tyres as a set of its own and shows blurred discs only at speed", () => {
    expect(mesh("front blur").visible).toBe(false);
    for (const c of cars) c.userData.setWheelPose(0, 3, 0, 1, 60);
    draw();
    expect(mesh("front tire").visible).toBe(false);
    expect(mesh("front wet tire").count).toBe(4);
    expect(mesh("front wet blur").visible).toBe(true);
    expect(mesh("front wet spokes").visible).toBe(false);
  });

  it("leaves no uniform of a single wheel in the shaders", () => {
    for (const m of fleet.group.children) for (const material of [].concat(m.material)) {
      const shader = { uniforms: {}, vertexShader: ShaderLib.physical.vertexShader, fragmentShader: ShaderLib.physical.fragmentShader };
      material.onBeforeCompile(shader, null);
      expect(shader.fragmentShader).toMatch(/flat varying vec4 vWheel/);
      expect(shader.vertexShader).toMatch(/vWheel\w = aWheel\w;/);
      for (const name of ["uTireTemp", "uTireDirt", "uSweep", "uBrakeHeat", "uSpokeVis", "uBlurAlpha", "uSidewallAccent", "uFlatSpot"]) expect(shader.fragmentShader).not.toMatch(new RegExp(`\\b${name}\\b`));
    }
  });

  it("uploads a moment once, however often it is drawn", () => {
    draw();
    const before = mesh("front wet tire").instanceMatrix.version;
    draw(); draw();
    expect(mesh("front wet tire").instanceMatrix.version).toBe(before);
  });

  it("leaves out the finest parts of far cars, but not through a long lens", () => {
    const eye = new PerspectiveCamera(50, 1), ducts = single(cars[0], "brake duct FL"), masks = ducts.map((d) => d.layers.mask);
    expect(ducts.length).toBeGreaterThan(0);
    const seen = (z, fov) => { eye.position.set(0, 1, z); eye.fov = fov; eye.updateMatrixWorld(); fleet.thinOut(eye); return ducts.map((d) => d.layers.mask); };
    expect(seen(-30, 50)).toEqual(masks);
    expect(seen(-200, 50)).toEqual(masks.map(() => 0));
    expect(seen(-200, 8)).toEqual(masks);
  });
});
