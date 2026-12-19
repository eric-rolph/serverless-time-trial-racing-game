import { describe, expect, it } from "vitest";
import { buildCar } from "../public/js/car.js";
import { Crumple } from "../public/js/crumple.js";

const player = () => buildCar(0xed3b31, 1, false, true);
const part = (car, name) => car.getObjectByName("AR-01 / " + name);

describe("AR-01 Blender assembly", () => {
  it("loads all six indexed material batches in car space and binds them to the shell", () => {
    const car = player();
    for (const key of ["scarlet", "carbon", "ceramic", "brake", "rain", "titanium"]) {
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
      expect(max.z).toBeLessThan(-1.6);
      expect(min.z).toBeGreaterThan(-2.3);
      expect(max.y).toBeLessThan(1);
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
    expect(part(car, "cockpit kapton harness")).toBeTruthy();
    expect(part(car, "cockpit heel grip tape")).toBeTruthy();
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
});
