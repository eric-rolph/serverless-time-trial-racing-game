import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { Matrix4, Raycaster, Vector3 } from "../public/vendor/three.module.js";
import { GLTFLoader } from "../public/vendor/GLTFLoader.js";
import { buildCar, buildWheel } from "../public/js/car.js";
import { buildDrumGeometry, buildFrontDuctParts, buildLinkGeometry, FRONT_JOINT, FRONT_ROOTS } from "../public/js/car-corners.js";
import { HUB_F, HUB_X } from "../public/js/car-size.js";
import { LIVERY_ZONES } from "../public/js/liveries.js";

// The corners of the car: every link is a closed body that begins in the hull and ends in the drum, whatever the wheels do.

const named = (car, name) => car.getObjectByName("AR-01 / " + name);
/** Open edges and the volume of a body: a closed body that is not inside out has 0 and more than 0. */
function body(geo) {
  const p = geo.attributes.position, idx = geo.index ? geo.index.array : Array.from({ length: p.count }, (_, i) => i), edges = new Map();
  const key = (i) => [p.getX(i), p.getY(i), p.getZ(i)].map((v) => Math.round(v * 1e5) + 0).join(",");
  let volume = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const t = [idx[i], idx[i + 1], idx[i + 2]], [a, b, c] = t.map((k) => new Vector3().fromBufferAttribute(p, k)), k = t.map(key);
    volume += a.dot(b.cross(c)) / 6;
    if (new Set(k).size < 3) continue;
    for (let e = 0; e < 3; e++) {
      const from = k[e], to = k[(e + 1) % 3], back = to + "|" + from;
      if (edges.get(back) > 0) edges.set(back, edges.get(back) - 1);
      else edges.set(from + "|" + to, (edges.get(from + "|" + to) ?? 0) + 1);
    }
  }
  return { open: [...edges.values()].reduce((n, v) => n + v, 0), volume };
}
const wheelsAt = (bump) => [0, 1, 2, 3].map((i) => new Vector3(i % 2 ? HUB_X : -HUB_X, bump, i < 2 ? HUB_F : -HUB_F));
const ends = (batch, i) => { const m = new Matrix4(); batch.getMatrixAt(i, m); return [-0.5, 0.5].map((z) => new Vector3(0, 0, z).applyMatrix4(m)); };

let ar01Body, car;
beforeAll(async () => {
  const file = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public/models/ar01_body.glb"));
  ar01Body = await new Promise((ok, no) => new GLTFLoader().parse(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength), "", ok, no));
  car = buildCar(0xed3b31, 1, false, true, { ar01Body });
});

describe("shapes of the corners", () => {
  it("are closed bodies with their outside out", () => {
    const parts = { link: buildLinkGeometry(0.08, 0.023) };
    for (const side of [1, -1]) {
      parts["front drum " + side] = buildDrumGeometry(side, true); parts["rear drum " + side] = buildDrumGeometry(side, false);
      buildFrontDuctParts(side).forEach((g, i) => { parts[`duct ${i} ${side}`] = g; });
    }
    for (const [name, geo] of Object.entries(parts)) {
      const { open, volume } = body(geo);
      expect(open, name + " open edges").toBe(0);
      expect(volume, name + " volume").toBeGreaterThan(1e-6);
    }
  });

  it("have the blunt side of every link ahead, on both sides of the car", () => {
    const m = new Matrix4(), blunt = new Vector3();
    car.userData.updateSuspension(wheelsAt(0.02));
    for (const [name, n] of [["wishbones", 16], ["pushrods", 4]]) {
      for (let i = 0; i < n; i++) {
        named(car, name).getMatrixAt(i, m);
        expect(m.determinant(), `${name} ${i} is mirrored`).toBeGreaterThan(0);
        blunt.set(-1, 0, 0).transformDirection(m);
        expect(blunt.z, `${name} ${i}`).toBeGreaterThan(0.5);
      }
    }
  });
});

describe("joints of the front corners", () => {
  it("begin inside the hull and end inside the drum, from full droop to full bump", () => {
    car.updateMatrixWorld(true);
    const drum = buildDrumGeometry(1, true); drum.computeBoundingBox();
    const drumFace = -drum.boundingBox.min.x, hull = car.userData.bodyMeshes, ray = new Raycaster(), arms = named(car, "wishbones"), rods = named(car, "pushrods");
    for (const bump of [-0.06, 0.02, 0.08]) {
      car.userData.updateSuspension(wheelsAt(bump));
      for (const slot of [0, 1]) {
        const side = slot ? 1 : -1, links = [0, 1, 2, 3].map((k) => ends(arms, slot * 4 + k)).concat([ends(rods, slot)]);
        for (const [root, tip] of links) {
          // Seen from the wheel, the skin of the nose comes before the root of the link.
          const away = tip.clone().sub(root), length = away.length();
          ray.set(tip, away.clone().negate().normalize()); ray.far = length;
          const hits = ray.intersectObjects(hull, false);
          expect(hits.length, `slot ${slot} bump ${bump}: root at ${root.toArray().map((v) => v.toFixed(3))}`).toBeGreaterThan(0);
          expect(length - hits[0].distance).toBeGreaterThan(0.004);
          // The tip is behind the inner face of the drum and within its rim.
          const inX = side * (tip.x - side * HUB_X);
          expect(inX).toBeCloseTo(-FRONT_JOINT, 5);
          expect(Math.hypot(tip.y - bump, tip.z - HUB_F)).toBeLessThan(0.15);
          expect(FRONT_JOINT).toBeLessThan(drumFace - 0.005);
        }
      }
    }
    car.userData.updateSuspension(wheelsAt(0.02));
  });

  it("keep the arms out of the rim and the tyre at full lock", () => {
    const wheel = buildWheel(1), rim = wheel.getObjectByName("AR-01 / machined flanges"), tyre = wheel.getObjectByName("AR-01 / carcass");
    tyre.geometry.computeBoundingBox();
    const half = tyre.geometry.boundingBox.max.x, p = rim.geometry.attributes.position, m = new Matrix4(), v = new Vector3(), up = new Vector3(0, 1, 0);
    let inside = 9; // radius of the opening on the inner side of the rim
    for (let i = 0; i < p.count; i++) if (p.getX(i) < -0.12) inside = Math.min(inside, Math.hypot(p.getY(i), p.getZ(i)));
    expect(inside).toBeGreaterThan(0.19);
    car.userData.updateSuspension(wheelsAt(0.026));
    for (const slot of [0, 1]) for (const lock of [-0.5236, 0.5236]) {
      for (const [name, first, n] of [["wishbones", slot * 4, 4], ["pushrods", slot, 1]]) {
        const batch = named(car, name), a = batch.geometry.attributes.position;
        for (let k = first; k < first + n; k++) {
          batch.getMatrixAt(k, m);
          for (let i = 0; i < a.count; i++) for (let t = 0; t <= 1; t += 0.05) { // along each edge of the link
            v.set(a.getX(i), a.getY(i), t - 0.5).applyMatrix4(m).sub(new Vector3(slot ? HUB_X : -HUB_X, 0.026, HUB_F)).applyAxisAngle(up, -lock);
            if (Math.abs(v.x) < half) expect(Math.hypot(v.y, v.z), `${name} ${k} at ${lock}`).toBeLessThan(inside);
          }
        }
      }
    }
    car.userData.updateSuspension(wheelsAt(0.02));
  });

  it("have the same roots in the shape of the body", () => {
    const script = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tools/blender/ar01_hero.py"), "utf8");
    const block = script.slice(script.indexOf("FRONT_LINKS")), num = (v) => v.toFixed(3);
    for (const [x, y, z] of Object.values(FRONT_ROOTS)) {
      const dz = z - HUB_F, want = `${num(x)}, ${num(y)}, HUB_F ${dz < 0 ? "-" : "+"} ${num(Math.abs(dz))}`;
      expect(block, want).toContain(want);
    }
  });
});

describe("drums and wheels that steer", () => {
  it("follows four simulated hubs in a banked turn and resets the pooled mesh", () => {
    const rival = buildCar(0x2a62c8, 1, true, false, { ar01Body }, { rival: true, movingHubs: true });
    rival.position.set(83, 1, -507);
    rival.rotation.set(.05, 1.87, -.21);
    rival.updateMatrixWorld(true);
    const wheels = rival.userData.attachedWheels;
    const rest = wheels.map(p => p.position.clone());
    const pose = rest.map((v, i) => ({
      pos: v.clone().add(new Vector3(0, (i - 2) * .015, 0)).applyMatrix4(rival.matrixWorld).toArray(),
      spin: i * .82, steer: [.11, .15, .004, -.006][i], load: .8, temp: 85,
      slipRatio: i ? .1 : -1, slipAngle: .05, compression: .047,
    }));
    rival.userData.setWheelPose(0, 0, 0, 0, 32, 1, pose);
    wheels.forEach((pivot, i) => {
      const w = pose[i];
      expect(pivot.getWorldPosition(new Vector3()).distanceTo(new Vector3(...w.pos))).toBeLessThan(1e-6);
      expect(pivot.rotation.y).toBeCloseTo(w.steer);
      expect(pivot.children[0].rotation.x).toBeCloseTo(w.spin);
    });
    rival.userData.setWheelPose(.18, .57);
    wheels.forEach((pivot, i) => {
      expect(pivot.position.distanceTo(rest[i])).toBeLessThan(1e-6);
      expect(pivot.rotation.y).toBeCloseTo(i < 2 ? .18 : 0);
      expect(pivot.children[0].rotation.x).toBeCloseTo(.57);
    });
  });

  it("turn the front drums and track rods of a rival with its wheels", () => {
    const rival = buildCar(0x2a62c8, 1, true, false, { ar01Body }, { rival: true });
    for (const [slot, wheel] of [["FR", 0], ["FL", 1]]) {
      const drum = named(rival, "brake duct " + slot), rod = named(rival, "track rod " + slot);
      const tip = () => { rival.updateMatrixWorld(true); return new Vector3(0, 0, 0.5).applyMatrix4(rod.matrixWorld); };
      const yaw = () => { rival.updateMatrixWorld(true); const v = new Vector3(0, 0, 1).transformDirection(drum.matrixWorld); return Math.atan2(v.x, v.z); };
      rival.userData.setWheelPose(0);
      const straight = tip();
      rival.userData.setWheelPose(0.35);
      expect(yaw()).toBeCloseTo(rival.userData.attachedWheels[wheel].rotation.y, 2);
      expect(tip().distanceTo(straight)).toBeGreaterThan(0.02);
    }
  });

  it("leave room between the drum and the rim at any camber", () => {
    // The drum is a body of its own: nothing of it comes nearer to the rim than 5 mm.
    const drum = buildDrumGeometry(1, true).attributes.position, wheel = buildWheel(1);
    let widest = 0;
    for (let i = 0; i < drum.count; i++) if (drum.getX(i) > -0.138) widest = Math.max(widest, Math.hypot(drum.getY(i), drum.getZ(i)));
    const rim = wheel.getObjectByName("AR-01 / machined flanges").geometry.attributes.position;
    let least = 9;
    for (let i = 0; i < rim.count; i++) if (Math.abs(rim.getX(i)) < 0.05 && Math.hypot(rim.getY(i), rim.getZ(i)) > 0.16) least = Math.min(least, Math.hypot(rim.getY(i), rim.getZ(i)));
    expect(least - widest).toBeGreaterThan(0.005);
  });
});

describe("active aero and service hardware", () => {
  it("moves only the upper panels and follows a measured partial stroke in both directions", () => {
    const parts = car.userData.detachableParts;
    for (const side of ["L", "R"]) {
      const mesh = parts["front_wing_" + side].userData.bodyMeshes[0];
      const g = mesh.geometry, p = g.attributes.position, dp = g.morphAttributes.position?.[0];
      expect(dp).toBeTruthy();
      expect(g.morphTargetsRelative).toBe(true);
      const drops = [];
      for (let i = 0; i < p.count; i++) {
        if (Math.abs(dp.getY(i)) < .00001) continue;
        drops.push(dp.getY(i));
        expect(Math.abs(p.getX(i))).toBeLessThan(.62);
        expect(p.getZ(i)).toBeLessThan(2.10);
      }
      expect(drops.length).toBeGreaterThan(100);
      expect(Math.min(...drops)).toBeLessThan(-.014);
      expect(Math.min(...drops)).toBeGreaterThan(-.033);
      for (const stroke of [0, .54, 1, .21, 0]) {
        car.userData.updateTelemetry({ wingPosition: stroke, timeSec: .02 });
        expect(mesh.morphTargetInfluences[0]).toBe(stroke);
        expect(car.userData.drsFlap.rotation.x).toBeCloseTo(-.58 * stroke, 5);
      }
    }
  });
  it("keeps the hinge bearings with the detachable rear wing", () => {
    const rear = car.userData.detachableParts.rear_wing;
    const fasteners = rear.getObjectByName("AR-01 / titanium");
    expect(fasteners.parent).toBe(rear);
    const { y, z } = car.userData.drsFlap.position;
    const p = fasteners.geometry.attributes.position;
    for (const s of [-1, 1]) {
      let nearest = Infinity;
      for (let j = 0; j < p.count; j++) if (p.getX(j) * s > .565) {
        nearest = Math.min(nearest, Math.hypot(p.getY(j) - y, p.getZ(j) - z));
      }
      expect(nearest).toBeLessThan(.001);
    }
  });
});

describe("the lettering on the front wing", () => {
  it("stands on one flap and does not run over the gap to the next", () => {
    car.updateMatrixWorld(true);
    const { x, z, len, cap, tilt } = LIVERY_ZONES.top.frontWing, ray = new Raycaster(), down = new Vector3(0, -1, 0), from = new Vector3();
    for (const side of [1, -1]) {
      for (const along of [-0.5, -0.25, 0, 0.25, 0.5]) {
        let before = null;
        for (const up of [-0.5, -0.25, 0, 0.25, 0.5]) {
          const px = x + along * len;
          from.set(side * px, 1, z - tilt * along * len + up * cap);
          ray.set(from, down);
          const hit = ray.intersectObjects(car.userData.bodyMeshes, false)[0], where = `${from.x.toFixed(3)}, ${from.z.toFixed(3)}`;
          expect(hit, where).toBeTruthy();
          expect(hit.object.name, where).toMatch(/front_wing/);
          if (before !== null) expect(Math.abs(hit.point.y - before), where).toBeLessThan(0.014);
          before = hit.point.y;
        }
      }
    }
  });
});
