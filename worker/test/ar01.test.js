import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ShaderLib } from "../public/vendor/three.module.js";
import { GLTFLoader } from "../public/vendor/GLTFLoader.js";
import { buildCar } from "../public/js/car.js";
import { PLATE_LIFT } from "../public/js/liveries.js";
import { Crumple } from "../public/js/crumple.js";
import { HUB_R } from "../public/js/car-size.js";

const player = () => buildCar(0xed3b31, 1, false, true);
const part = (car, name) => car.getObjectByName("AR-01 / " + name);
const bodyFile = fileURLToPath(new URL("../public/models/ar01_body.glb", import.meta.url));
const loadBody = () => {
  const b = fs.readFileSync(bodyFile);
  return new Promise((done, fail) => new GLTFLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), "", done, fail));
};
const triangles = (mesh) => {
  const g = mesh.geometry;
  return Math.round((g.index ? g.index.count : g.attributes.position.count) / 3) * (mesh.isInstancedMesh ? mesh.count : 1);
};
const seen = (car) => {
  let meshes = 0, tris = 0;
  car.traverseVisible((o) => {
    if (!o.isMesh) return;
    meshes++;
    tris += triangles(o);
  });
  return { meshes, tris };
};

describe("AR-01 Blender assembly", () => {
  it("loads the indexed material batches of the rear in car space and binds them to the shell", () => {
    const car = player();
    for (const key of ["scarlet", "carbon", "brake", "rain"]) {
      const mesh = part(car, key);
      expect(car.userData.bodyMeshes.includes(mesh)).toBe(true);
      const { index, attributes: { position, normal, uv } } = mesh.geometry;
      expect(position.count).toBeGreaterThan(0);
      expect(position.count).toBe(normal.count);
      expect(position.count).toBe(uv.count);
      expect(position.array.every(Number.isFinite)).toBe(true);
      expect(normal.array.every(Number.isFinite)).toBe(true);
      expect(index.count % 3).toBe(0);
      expect(index.array.every(i => i < position.count)).toBe(true);
      mesh.geometry.computeBoundingBox();
      const { min, max } = mesh.geometry.boundingBox;
      expect(max.z).toBeLessThan(HUB_R - 0.12);
      expect(min.z).toBeGreaterThan(HUB_R - 0.80);
      expect(max.y).toBeLessThan(0.72);
      expect(min.y).toBeGreaterThan(0);
    }
  });

  it("drives the rim independently of front toe and hides it only in the cockpit", () => {
    const car = player();
    const wheel = part(car, "virtual wheel");
    const rim = part(car, "rim");
    car.userData.updateTelemetry({ steerAngle: .002, cameraMode: "cockpit" });
    expect(rim.rotation.z).toBeCloseTo(0);
    const lock = 390 * Math.PI / 180;
    car.userData.updateTelemetry({ steerAngle: .52, rimAngle: lock, cameraMode: "cockpit" });
    expect(rim.rotation.z).toBeCloseTo(-lock);
    car.userData.updateTelemetry({ cameraMode: "cockpit", virtualWheel: false });
    expect(wheel.visible).toBe(false);
    car.userData.updateTelemetry({ cameraMode: "chase", virtualWheel: false });
    expect(wheel.visible).toBe(true);
  });

  it("keeps the carbon bucket seat and 6-point harness visible in cockpit mode while hiding helmet", () => {
    const car = player();
    const seat = part(car, "cockpit seat");
    const legs = part(car, "driver legs");
    const helmet = part(car, "helmet");
    expect(seat).toBeTruthy();
    expect(legs).toBeTruthy();
    expect(part(car, "carbon bucket seat")).toBeTruthy();
    expect(part(car, "tub skin")).toBeTruthy();
    expect(part(car, "tub padding")).toBeTruthy();
    expect(part(car, "aero screen bolts")).toBeTruthy();
    car.userData.updateTelemetry({ cameraMode: "cockpit" });
    expect(seat.visible).toBe(true);
    expect(legs.visible).toBe(true);
    expect(helmet.parent.visible).toBe(false);
    car.userData.setEmptySeatShowcase(true);
    expect(seat.visible).toBe(true);
    expect(legs.visible).toBe(false);
    car.userData.setEmptySeatShowcase(false);
    expect(legs.visible).toBe(true);
  });

  it("controls the brake arrays and pulsed wet lamp separately", () => {
    const car = player();
    const brake = part(car, "brake").material;
    const rain = part(car, "rain").material;
    car.userData.updateTelemetry({ brake: 0, wetness: 1, timeSec: .075 });
    const coast = brake.emissiveIntensity;
    expect(rain.emissiveIntensity).toBeGreaterThan(coast);
    car.userData.updateTelemetry({ brake: 1 });
    expect(brake.emissiveIntensity).toBeGreaterThan(coast);
    expect(rain.emissiveIntensity).toBe(brake.emissiveIntensity);
  });

  it("deforms and resets the painted flap without changing the ghost", () => {
    const car = player();
    const ghost = buildCar(0xbfd9ff, .35, true);
    const body = part(car, "scarlet").geometry.attributes.position.array;
    const other = part(ghost, "scarlet").geometry.attributes.position.array;
    const initial = body.slice();
    expect(other).toEqual(initial);
    const crumple = new Crumple(car);
    crumple.applyImpact([0, 0, 1], 1);
    crumple.update();
    expect(body).not.toEqual(initial);
    expect(other).toEqual(initial);
    crumple.reset();
    expect(body).toEqual(initial);
  });

  it("holds the body in two levels of detail with the same outline and a small file", async () => {
    const { scene } = await loadBody();
    scene.updateMatrixWorld(true);
    const level = { near_: 0, far_: 0 }, box = { near_: [9, -9], far_: [9, -9] };
    scene.traverse((node) => {
      const key = Object.keys(level).find((k) => node.isMesh && node.name.startsWith(k));
      if (!key) return;
      level[key] += triangles(node);
      node.geometry.computeBoundingBox();
      const b = node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld);
      box[key] = [Math.min(box[key][0], b.min.z), Math.max(box[key][1], b.max.z)];
    });
    expect(scene.getObjectByName("helmet_far")?.isMesh).toBe(true);
    expect(level.near_).toBeGreaterThan(40000);
    expect(level.near_).toBeLessThan(52000);
    expect(level.far_ / level.near_).toBeLessThan(0.4);
    expect(box.far_[0]).toBeCloseTo(box.near_[0], 2);
    expect(box.far_[1]).toBeCloseTo(box.near_[1], 2);
    // 650,628 bytes was the size of the body before it had rounded parts.
    expect(fs.statSync(bodyFile).size).toBeLessThan(650628 + 300 * 1024);
  });

  it("keeps all that the driver's eye sees of the cockpit inside its triangles at every picture level", () => {
    // Wheel, hands, arms, seat, belts, legs, pedals and the inside of the tub together: 134,000 / 73,000 / 42,000 today
    const car = player(), count = {};
    for (const [level, most] of [["high", 260000], ["medium", 120000], ["low", 55000]]) {
      car.userData.setWheelDetail(level);
      count[level] = 0;
      for (const name of ["cockpit details", "cockpit seat", "driver legs", "virtual wheel", "driver arms", "kill switch"]) {
        part(car, name).traverse((o) => { if (o.isMesh) count[level] += triangles(o); });
      }
      expect(count[level], level).toBeLessThanOrEqual(most);
    }
  });

  it("gives rivals the lighter car under both names of the option", async () => {
    const assets = { ar01Body: await loadBody() };
    const own = seen(buildCar("solara", 1, false, true, assets)); // its wheels are built on their own
    const rival = seen(buildCar("solara", 1, true, false, assets, { detail: "rival" }));
    expect(seen(buildCar("solara", 1, true, false, assets, { rival: true }))).toEqual(rival);
    expect(seen(buildCar("solara", 1, false, true, assets, { detail: "player" }))).toEqual(own);
    const withWheels = seen(buildCar("solara", 1, true, true, assets));
    expect(own.meshes).toBeLessThanOrEqual(176);
    // The steering wheel built from measured parts has 38,000 triangles on High, the two gloved hands
    // on their bones 44,000 (the old tube hands had 11,000)
    // and the inside of the tub with the leg tunnel, the legs and the boots 35,000 (the parts they replace had 12,000)
    // the third pass of the car shapes and the photographed seat met here: 237,002
    expect(own.tris).toBeLessThanOrEqual(238000);
    expect(rival.tris / withWheels.tris).toBeLessThanOrEqual(0.4);
  }, 60000);

  it("folds the sleeves with the bend of each elbow", () => {
    const car = player();
    const { arms } = car.userData.driverRig;
    const pose = (rimAngle) => {
      car.userData.updateTelemetry({ cameraMode: "cockpit", rimAngle, steerAngle: rimAngle / 13 });
      return arms.map(({ sleeveBend: b, shoulderPos, elbowPos, wristPos }) => {
        const upper = elbowPos.clone().sub(shoulderPos), fore = wristPos.clone().sub(elbowPos);
        expect(b.z).toBeGreaterThan(0.2);
        expect(Math.hypot(b.x, b.y)).toBeCloseTo(upper.angleTo(fore), 3);
        return Math.hypot(b.x, b.y);
      });
    };
    const straight = pose(0), turned = pose(1.4);
    expect(arms[0].sleeveBend).not.toBe(arms[1].sleeveBend);
    expect(Math.min(...straight)).toBeGreaterThan(0.2);
    expect(Math.abs(turned[0] - straight[0]) + Math.abs(turned[1] - straight[1])).toBeGreaterThan(0.05);
  });

  it("reads the front endplates from the field where the livery paints them", () => {
    let source = "";
    player().traverse((o) => {
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (source || !m?.customProgramCacheKey?.().includes("auto_paint")) return;
      const shader = { uniforms: {}, vertexShader: ShaderLib.physical.vertexShader, fragmentShader: ShaderLib.physical.fragmentShader };
      m.onBeforeCompile(shader);
      source = shader.fragmentShader;
    });
    expect(source).toContain(`${PLATE_LIFT.toFixed(2)} * apexFrontPlate`);
  });
});
