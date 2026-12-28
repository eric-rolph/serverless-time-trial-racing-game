import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { DynamicDrawUsage, ShaderLib, StaticDrawUsage } from "../public/vendor/three.module.js";
import { GLTFLoader } from "../public/vendor/GLTFLoader.js";
import { buildCar, buildWheel } from "../public/js/car.js";

const carcass = wheel => wheel.getObjectByName("AR-01 / carcass");
const flange = wheel => wheel.getObjectByName("AR-01 / machined flanges");
const rival = (rear = false) => buildWheel(1, null, rear, true);
const uniforms = material => {
  const shader = { uniforms: {}, vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader };
  material.onBeforeCompile(shader);
  return shader.uniforms;
};

test("the grid keeps two static tyre shapes with private materials and wheel poses", () => {
  const wheels = Array.from({ length: 28 }, (_, i) => rival((i & 2) !== 0));
  const tyres = wheels.map(carcass);
  const geometry = new Set(tyres.map(m => m.geometry));
  expect(geometry.size).toBe(2);
  expect(new Set(tyres.flatMap(m => m.material)).size).toBe(56);
  expect(tyres[0].geometry === tyres[2].geometry).toBe(false);
  for (const g of geometry) expect(g.attributes.position.usage).toBe(StaticDrawUsage);

  const [left, right] = [wheels[1], wheels[0]];
  const original = tyres[0].geometry.attributes.position.array.slice();
  const [a, b] = [left, right].map(w => {
    const [tread, wall] = carcass(w).material;
    return { tread: uniforms(tread), wall: uniforms(wall), rim: uniforms(flange(w).material) };
  });
  left.userData.setTireDirt(0.4);
  left.userData.setTireMarbles(0.7);
  left.userData.setCompound("hard");
  left.userData.setTireTemp(93);
  left.userData.setBrakeGlow(0.6);
  left.userData.flex(1, 1.1, 0.05, 0.2, 30, 1, 0.05, 1);
  right.userData.flex(-1, 0.8, 0, 0, 12, 0, 0.04, 0);
  expect(flange(left).rotation.y).toBe(0);
  expect(flange(right).rotation.y).toBe(Math.PI);
  expect(a.tread.uTireTemp.value).toBe(93);
  expect(a.tread.uTireMarbles.value).toBe(0.7);
  expect(a.tread.uTireDirt.value).toBe(0.4);
  expect(b.tread.uTireDirt.value).toBe(0);
  expect(a.rim.uBrakeHeat.value).toBe(0.6);
  expect(b.rim.uBrakeHeat.value).toBe(0);
  expect(a.wall.uSidewallAccent.value).not.toBe(b.wall.uSidewallAccent.value);
  expect(tyres[0].material[0].roughness).not.toBe(tyres[1].material[0].roughness);
  expect(tyres[0].geometry.attributes.position.array).toEqual(original);
});

test("changing an opponent axle leaves the old shell alive and the player's contact patch flexible", () => {
  const switcher = rival(), front = carcass(rival()).geometry, rear = carcass(rival(true)).geometry;
  let released = 0;
  const count = () => released++;
  front.addEventListener("dispose", count);
  try {
    switcher.userData.flex(0, 1, 0, 0, 10, 2, 0.05);
    expect(carcass(switcher).geometry === rear).toBe(true);
    expect(released).toBe(0);
  } finally {
    front.removeEventListener("dispose", count);
  }
  const player = buildWheel(), attached = carcass(player).geometry;
  const pos = attached.attributes.position, pristine = pos.array.slice();
  expect(pos.usage).toBe(DynamicDrawUsage);
  player.userData.flex(0.3, 1.8, 0.2, 0.2, 36, 0, 0.06);
  expect(pos.array.some((v, i) => v !== pristine[i])).toBe(true);
  attached.addEventListener("dispose", count);
  player.userData.flex(0, 1, 0, 0, 10, 2, 0.05);
  expect(released).toBe(1);
  expect(carcass(player).geometry === rear).toBe(false);
});

test("redrawing a pooled car in another team shape cannot bend a neighbour's tyres", async () => {
  const file = readFileSync(new URL("../public/models/ar01_body.glb", import.meta.url));
  const ar01Body = await new GLTFLoader().parseAsync(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), "");
  const car = buildCar("valenza", 1, true, false, { ar01Body }, { rival: true, movingHubs: true });
  const pivots = car.userData.attachedWheels;
  const other = carcass(rival()).geometry;
  const before = other.attributes.position.array.slice();
  expect(carcass(pivots[0]).geometry === other).toBe(true);
  const corners = pivots.map((p, i) => ({
    pos: p.position.toArray(), steer: i < 2 ? 0.52 : 0, spin: 1.1, temp: 76, load: 1, compression: 0.055,
  }));
  car.userData.setWheelPose(0, 0, 0, 0, 10, 1, corners);
  expect(car.userData.setShape("marlin")).toBe(true);
  car.userData.setWheelPose();
  expect(carcass(pivots[0]).geometry === other).toBe(true);
  expect(other.attributes.position.array).toEqual(before);
});
