import { afterEach, describe, expect, it, vi } from "vitest";
import { Box3, Raycaster, ShaderLib, SphereGeometry, Vector3 } from "../public/vendor/three.module.js";
import { buildCar, smoothHelmetNormals } from "../public/js/car.js";

const player = () => buildCar(0xed3b31, 1, false, true);
const named = (car, name) => car.getObjectByName("AR-01 / " + name);
const EYE = new Vector3(0, 0.579, -0.073); // placeCockpitEye

afterEach(() => vi.unstubAllGlobals());

describe("the driver's place", () => {
  it("fills a third of the driver's view with the wheel, below the lip of the cowl", () => {
    const car = player();
    car.updateMatrixWorld(true);
    const box = new Box3().setFromObject(named(car, "rim"));
    const wheel = named(car, "virtual wheel").getWorldPosition(new Vector3());
    const wide = 2 * Math.atan((box.max.x - box.min.x) / 2 / wheel.distanceTo(EYE)) * 180 / Math.PI;
    expect(wide).toBeGreaterThan(28);
    expect(wide).toBeLessThan(38);
    const top = Math.atan2(EYE.y - box.max.y, wheel.z - EYE.z) * 180 / Math.PI;
    expect(top).toBeGreaterThan(9); // degrees below the horizon: the road stays free
  });

  it("holds the wheel with bent arms, elbows clear of the thighs", () => {
    const car = player();
    for (const rimAngle of [-0.5, 0, 0.5]) {
      car.userData.updateTelemetry({ cameraMode: "cockpit", rimAngle, steerAngle: rimAngle / 13, dt: 0 });
      for (const a of car.userData.driverRig.arms) {
        const upper = a.elbowPos.clone().sub(a.shoulderPos), fore = a.wristPos.clone().sub(a.elbowPos);
        expect(180 - upper.angleTo(fore) * 180 / Math.PI).toBeLessThan(150);
        expect(a.elbowPos.y).toBeGreaterThan(0.235);
      }
    }
  });

  it("wears the belts on top of the race suit", () => {
    const car = player(), down = new Vector3(0, -1, 0), ray = new Raycaster(), p = new Vector3();
    car.updateMatrixWorld(true);
    const hips = named(car, "driver legs cloth");
    for (const name of ["harness camlock", "left lap strap", "right lap strap"]) {
      const belt = named(car, name), at = belt.geometry.attributes.position;
      let above = 0, tried = 0;
      for (let i = 0; i < at.count; i++) {
        p.fromBufferAttribute(at, i).applyMatrix4(belt.matrixWorld);
        if (Math.abs(p.x) > 0.15) continue; // the strap ends go down to the tub
        ray.set(new Vector3(p.x, 1.5, p.z), down);
        const hit = ray.intersectObject(hips, false)[0];
        if (hit) { tried++; if (p.y > hit.point.y - 0.002) above++; }
      }
      expect(tried).toBeGreaterThan(20);
      expect(above / tried, name).toBeGreaterThan(0.6);
    }
  });

  it("ends the tub wall under the sill beside the nose", () => {
    const p = named(player(), "tub skin").geometry.attributes.position;
    let top = 0;
    for (let i = 0; i < p.count; i++) if (p.getZ(i) > 0.6 && p.getZ(i) < 0.645) top = Math.max(top, p.getY(i));
    expect(top).toBeLessThan(0.4); // at .418 it stood in the picture as a black fin
  });

  it("presses a button once for a function that stays on, and the hand keeps its grip", () => {
    const rig = player().userData.driverRig, right = rig.arms.find((a) => a.s === -1), at = right.handPivot.position.clone(), seen = [];
    rig.update({ rimAngle: 0, dt: 0.02 });
    for (let t = 0; t < 3; t += 0.02) { rig.update({ rimAngle: 0, thumbRight: 1, dt: 0.02 }); seen.push(right.press); }
    const down = seen.filter((p) => p > 0.99).length * 0.02;
    expect(seen.indexOf(1) * 0.02).toBeLessThan(0.2); // there in a seventh of a second
    expect(down).toBeGreaterThan(0.06);
    expect(down).toBeLessThan(0.2);
    expect(Math.max(...seen.slice(30))).toBe(0); // and back for good
    expect(right.handPivot.position.distanceTo(at)).toBeLessThan(0.002);
    // The next function gets a press of its own
    for (let t = 0; t < 0.16; t += 0.02) rig.update({ rimAngle: 0, thumbRight: 3, dt: 0.02 });
    expect([right.press, right.pressRow]).toEqual([1, 3]);
  });

  it("lets go before a blow, one hand after the other, and takes the wheel again from below", () => {
    const car = player(), rig = car.userData.driverRig, [right, left] = rig.arms;
    const fist = (a) => { car.updateMatrixWorld(true); return car.worldToLocal(a.handPivot.getWorldPosition(new Vector3())); };
    const step = (hands, sec, each) => { for (let t = 0.01; t <= sec; t += 0.01) { rig.update({ rimAngle: 0.6, hands, dt: 0.01 }); each?.(t); } };
    step("wheel", 0.1);
    const held = [fist(right), fist(left)], turn = left.handPivot.quaternion.clone();
    step("chest", 0.1);
    expect(fist(left).distanceTo(held[1])).toBeGreaterThan(0.05);
    expect(fist(right).distanceTo(held[0])).toBeLessThan(0.03); // the second hand follows a tenth of a second later
    step("chest", 0.3);
    for (const a of rig.arms) {
      const p = fist(a);
      expect(Math.abs(p.x)).toBeLessThan(0.08); // close together, in front of the chest, in the lower half of the view
      expect(p.z).toBeLessThan(0.25);
      const below = Math.atan2(EYE.y - p.y, p.z - EYE.z) * 180 / Math.PI;
      expect(below).toBeGreaterThan(15);
      expect(below).toBeLessThan(38);
      expect(a.shoulderPos.distanceTo(a.elbowPos)).toBeCloseTo(0.308, 3); // no stretched arm
      expect(a.wristPos.distanceTo(a.elbowPos)).toBeCloseTo(0.263, 2);
    }
    expect(fist(right).distanceTo(fist(left))).toBeGreaterThan(0.075); // two fists, not one in the other
    // Back on the wheel within 0.6 s, without a jump, exactly as before
    let last = fist(left), jump = 0;
    step("wheel", 0.7, () => { const p = fist(left); jump = Math.max(jump, p.distanceTo(last)); last = p; });
    expect(jump).toBeLessThan(0.02);
    expect(fist(left).distanceTo(held[1])).toBeLessThan(1e-4);
    expect(left.handPivot.quaternion.angleTo(turn)).toBeLessThan(1e-3);
  });

  it("tucks the forearms in and moves them without a jump over the whole turn of the wheel", () => {
    const rig = player().userData.driverRig, last = [null, null];
    for (let deg = -95; deg <= 95; deg += 1) {
      rig.update({ rimAngle: (deg * Math.PI) / 180 });
      rig.arms.forEach((a, i) => {
        if (last[i]) expect(a.elbowPos.distanceTo(last[i])).toBeLessThan(Math.abs(deg) < 40 ? 0.010 : 0.018);
        last[i] = a.elbowPos.clone();
        if (deg === 0) expect(Math.abs(a.elbowPos.x)).toBeLessThan(0.155); // inside the hands: 0.155
      });
    }
  });

  it("closes the legs: thighs almost touch and the shins end inside the boots", () => {
    const thighs = named(player(), "driver legs cloth").geometry, p = thighs.attributes.position;
    let gap = 1, far = 0;
    for (let i = 0; i < p.count; i++) {
      if (p.getZ(i) < 0.22) gap = Math.min(gap, Math.abs(p.getX(i)));
      far = Math.max(far, p.getZ(i));
    }
    expect(gap * 2).toBeLessThan(0.03);
    expect(far).toBeGreaterThan(0.472); // middle of the boot cuff
  });

  it("shows few, large fields on the wheel's display and the yellow flag at once", () => {
    let said = [];
    vi.stubGlobal("document", { createElement: () => {
      const cv = { width: 0, height: 0 };
      const ctx = new Proxy({ font: "", createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }),
        fillText(text) { if (cv.width === 512 && cv.height === 256) said.push([text, Number(/([\d.]+)px/.exec(this.font)?.[1])]); } },
      { get: (o, k) => k in o ? o[k] : () => {}, set: (o, k, v) => { o[k] = v; return true; } });
      cv.getContext = () => ctx;
      return cv;
    } });
    const car = player(), base = { cameraMode: "cockpit", speed: 60, rpm: 5200, gear: 6, timeSec: 5, lapTimeMs: 61230, racePos: 3, raceGapAhead: 0.84, raceGapBehind: 1.9 };
    said = [];
    car.userData.updateTelemetry(base);
    expect(said.length).toBeGreaterThan(8);
    expect(said.length).toBeLessThan(14);
    expect(Math.min(...said.map(([, px]) => px))).toBeGreaterThanOrEqual(34);
    expect(said.find(([t]) => t === "6")[1]).toBeGreaterThan(150);
    expect(said.some(([t]) => t === "YELLOW")).toBe(false);
    said = [];
    car.userData.updateTelemetry({ ...base, yellowFlag: true });
    expect(said.some(([t]) => t === "YELLOW")).toBe(true);
  });
});

describe("the look of paint and helmet", () => {
  it("evens out dents in the helmet and keeps hard edges", () => {
    const ball = new SphereGeometry(0.13, 48, 32), n = ball.attributes.normal, p = ball.attributes.position, v = new Vector3(), q = new Vector3();
    const error = () => { let sum = 0, k = 0; for (let i = 0; i < p.count; i++) if (p.getZ(i) < 0) { sum += v.fromBufferAttribute(ball.attributes.normal, i).normalize().angleTo(q.fromBufferAttribute(p, i).normalize()); k++; } return sum / k; };
    for (let i = 0; i < p.count; i++) if (p.getZ(i) < 0) { v.fromBufferAttribute(n, i); v.x += Math.sin(i * 7.3) * 0.25; v.y += Math.sin(i * 3.1) * 0.25; v.normalize().toArray(n.array, i * 3); }
    const before = error();
    smoothHelmetNormals(ball);
    expect(error()).toBeLessThan(before * 0.6);
    const shelf = new SphereGeometry(0.13, 48, 32), sn = shelf.attributes.normal, edge = shelf.attributes.position;
    let at = -1;
    for (let i = 0; i < edge.count; i++) if (edge.getZ(i) < -0.1 && at < 0) { at = i; sn.setXYZ(i, 1, 0, 0); }
    smoothHelmetNormals(shelf);
    expect(shelf.attributes.normal.getX(at)).toBeGreaterThan(0.99);
  });

  it("soils the paint in smears along the car, not in squares", () => {
    const shader = { uniforms: {}, vertexShader: ShaderLib.physical.vertexShader, fragmentShader: ShaderLib.physical.fragmentShader };
    named(player(), "carbon").material.onBeforeCompile(shader);
    expect(shader.fragmentShader).toContain("apexRaceDirt(vCarbonPos");
    expect(shader.fragmentShader).not.toContain("floor(vCarbonPos");
  });
});
