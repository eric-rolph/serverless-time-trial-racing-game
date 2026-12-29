import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Matrix4, Object3D, Raycaster, Scene, Vector3 } from "../public/vendor/three.module.js";
import { GLTFLoader } from "../public/vendor/GLTFLoader.js";
import { rearAero, rearHinge, rearRod } from "../public/js/ar01-mesh.js";
import { buildCar } from "../public/js/car.js";
import { teamZones } from "../public/js/car-shape.js";
import { letteringWidth, LIVERY_ZONES, NUMERALS, TEAM_LIVERIES } from "../public/js/liveries.js";
import { HUB_F, HUB_R, HUB_X, TAIL_LAMP, TAILPIPE, WING_TIP } from "../public/js/car-size.js";
import { RaceEffects } from "../public/js/effects.js";

// The rear of the 2026 car: a low wing of three elements that carries its flaps in both positions, one tailpipe,
// a lamp in the tail, and wheels that hang on something. Metres in the axes of the car.

/** Every drawn triangle of a car as nine numbers, also those of instanced parts. */
const surface = (car, wanted = () => true) => {
  const out = [], m = new Matrix4(), v = new Vector3();
  car.updateMatrixWorld(true);
  car.traverseVisible((o) => {
    if (!o.isMesh || !wanted(o)) return;
    const p = o.geometry.attributes.position, ix = o.geometry.index;
    for (let i = 0; i < (o.isInstancedMesh ? o.count : 1); i++) {
      if (o.isInstancedMesh) { o.getMatrixAt(i, m); m.premultiply(o.matrixWorld); } else m.copy(o.matrixWorld);
      for (let k = 0; k < (ix ? ix.count : p.count); k++) { v.fromBufferAttribute(p, ix ? ix.getX(k) : k).applyMatrix4(m); out.push(v.x, v.y, v.z); }
    }
  });
  return out;
};
/** Where the line x = x0, z = z0 meets these triangles, from the bottom to the top. */
const cuts = (tris, x0, z0) => {
  const ys = [];
  for (let i = 0; i < tris.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = tris.slice(i, i + 9);
    const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(d) < 1e-12) continue;
    const a = ((bz - cz) * (x0 - cx) + (cx - bx) * (z0 - cz)) / d, b = ((cz - az) * (x0 - cx) + (ax - cx) * (z0 - cz)) / d;
    if (a >= 0 && b >= 0 && a + b <= 1) ys.push(a * ay + b * by + (1 - a - b) * cy);
  }
  return ys.sort((p, q) => p - q);
};
const box = (tris) => { const lo = [9, 9, 9], hi = [-9, -9, -9]; for (let i = 0; i < tris.length; i++) { lo[i % 3] = Math.min(lo[i % 3], tris[i]); hi[i % 3] = Math.max(hi[i % 3], tris[i]); } return { lo, hi }; };
const onWing = (car) => (o) => { for (let p = o; p; p = p.parent) if (p === car.userData.detachableParts.rear_wing) return true; return false; };

const canvas = () => ({ width: 256, height: 256, getContext: () => new Proxy({
  createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }), measureText: () => ({ width: 20 }), createPattern: () => ({}),
}, { get: (o, k) => (k in o ? o[k] : () => {}) }) });
afterEach(() => vi.unstubAllGlobals());

describe("the rear of the car", () => {
  let body, player, rival, ghost;
  beforeAll(async () => {
    const b = fs.readFileSync(fileURLToPath(new URL("../public/models/ar01_body.glb", import.meta.url)));
    const ar01Body = await new Promise((done, fail) => new GLTFLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), "", done, fail));
    body = { ar01Body };
    player = buildCar(0xed3b31, 1, false, true, body);
    rival = buildCar(0xed3b31, 1, true, false, body, { rival: true });
    ghost = buildCar(0xbfd9ff, 0.35, true, false, body);
    player.userData.updateSuspension([[-1, 1], [1, 1], [-1, -1], [1, -1]].map(([s, f]) => new Vector3(s * HUB_X, 0.03, f > 0 ? HUB_F : HUB_R)));
  }, 60_000);

  it("has a low wing of three elements with thin slots, and no beam wing under it", () => {
    const wing = surface(player, onWing(player)), { lo, hi } = box(wing);
    expect(hi[1]).toBeGreaterThan(0.69);
    expect(hi[1]).toBeLessThan(0.71);
    expect(hi[0]).toBeLessThan(0.59);
    expect(WING_TIP[1]).toBeCloseTo(hi[1], 1);
    expect(WING_TIP[2]).toBeGreaterThan(lo[2]);
    // Slots, looked at from above: the next element starts over the end of the one before it.
    const slots = [];
    for (let z = HUB_R - 0.40; z > HUB_R - 0.56; z -= 0.001) {
      const ys = cuts(wing, 0.2, z).filter((y) => y > 0.45);
      if (ys.length === 4) slots.push(ys[2] - ys[1]);
    }
    expect(slots.length).toBeGreaterThan(4);
    expect(Math.min(...slots)).toBeGreaterThan(0.003);
    expect(Math.min(...slots)).toBeLessThan(0.016);
    // Between tail and main plane there are only the two pylons.
    for (let z = HUB_R - 0.15; z > HUB_R - 0.75; z -= 0.02) for (const x of [0.12, 0.2, 0.3]) {
      expect(cuts(wing, x, z).filter((y) => y > 0.20 && y < 0.50), `${x} ${z}`).toEqual([]);
    }
  });

  it("keeps the entire tilted partner panel on both flat faces of the fin", () => {
    const car = buildCar("valenza", 1, false, true, body);
    const cover = car.getObjectByName("AR-01 / part engine_cover"), ray = new Raycaster();
    const misses = [];
    for (const { id } of TEAM_LIVERIES) {
      if (id === "solara" || id === "hyperion") continue; // No partner on the fin.
      car.userData.setShape(id);
      car.updateMatrixWorld(true);
      const { fin, number } = teamZones(id, LIVERY_ZONES).side;
      const angle = Math.atan(fin.tilt * (512 / 1.14) / (2048 / 4.70));
      const c = Math.cos(angle), s = Math.sin(angle);
      for (const flank of [-1, 1]) for (let i = -5; i <= 5; i++) for (let j = -2; j <= 2; j++) {
        const u = fin.len * .55 * i / 5, v = fin.cap * .86 * j / 2;
        const y = fin.y + u * s + v * c, z = fin.z + u * c - v * s;
        ray.ray.origin.set(flank * .34, y, z);
        ray.ray.direction.set(-flank, 0, 0);
        const hit = ray.intersectObject(cover, false)[0];
        // Side paint receives full weight at |normal.x| >= .68.
        if (!hit || flank * hit.point.x <= 0 || flank * hit.face.normal.x < .68 ||
            z > number.z - number.len / 2 - .04) misses.push({ id, flank, i, j });
      }
    }
    expect(misses).toEqual([]);
  });

  it("leaves room for the number, partner and safety mark on both rear endplates", () => {
    const car = buildCar("valenza", 1, false, true, body);
    const wing = car.userData.detachableParts.rear_wing, ray = new Raycaster();
    const hardware = wing.getObjectByName("AR-01 / titanium").geometry.attributes.position;
    const paint = wing.getObjectByName("AR-01 / scarlet"), clashes = [], margin = .004;
    for (const { id, number } of TEAM_LIVERIES) {
      car.userData.setShape(id);
      car.updateMatrixWorld(true);
      const zones = teamZones(id, LIVERY_ZONES).side;
      // The single 4 and the slanted 63 use very different widths in Pen.text.
      const style = NUMERALS[id], units = letteringWidth(String(number), style) + 6 * style.s;
      const width = units * zones.rearNumber.cap / (6 + style.w);
      expect(width, id).toBeLessThanOrEqual(zones.rearNumber.len);
      expect(zones.rearNumber.cap, id).toBeGreaterThanOrEqual(.11);
      for (const side of [-1, 1]) for (const mark of ["rearNumber", "rearPlate", "safety"]) {
        const { y, z, cap, len } = zones[mark];
        // Allow for the partner symbol and triangle beyond the letter height.
        const h = cap * (mark === "rearNumber" ? 1 : 1.35) / 2 + margin;
        const w = (mark === "rearNumber" ? width : len) / 2 + margin;
        const label = [id, side, mark].join("/");
        // Project the actual fasteners. Small bolt heads can fall between rays.
        for (let i = 0; i < hardware.count; i++) {
          if (side * hardware.getX(i) > 0 && Math.abs(hardware.getY(i) - y) < h && Math.abs(hardware.getZ(i) - z) < w) {
            clashes.push(label);
            break;
          }
        }
        // Check the shaped wall too. The edge can curl away from the side map.
        ray.ray.direction.set(-side, 0, 0);
        for (let i = -4; i <= 4; i++) for (const j of [-1, 0, 1]) {
          ray.ray.origin.set(side, y + j * h, z + i / 4 * w);
          const hit = ray.intersectObject(paint, false)[0];
          expect(hit ? hit.point.x * side : 0, label).toBeGreaterThan(.50);
          expect(hit.normal.normalize().x * side, label).toBeGreaterThan(.68);
        }
      }
    }
    expect(clashes).toEqual([]);
  }, 60_000);

  it("seats both ends of the mainplane between the two skins of each shaped plate", () => {
    const car = buildCar("valenza", 1, false, true, body);
    const wing = car.userData.detachableParts.rear_wing, wall = wing.getObjectByName("AR-01 / scarlet");
    const carbon = wing.getObjectByName("AR-01 / carbon").geometry.attributes.position;
    const ray = new Raycaster();
    for (const { id } of TEAM_LIVERIES) {
      car.userData.setShape(id);
      car.updateMatrixWorld(true);
      for (const side of [-1, 1]) {
        let closest = Infinity, overlap = Infinity, samples = 0;
        for (let i = 0; i < carbon.count; i++) {
          const x = side * carbon.getX(i), y = carbon.getY(i), z = carbon.getZ(i);
          // The outboard section ahead of the lamp rail, from leading to trailing edge.
          if (x < .555 || z < HUB_R - .50) continue;
          ray.ray.origin.set(side, y, z);
          ray.ray.direction.set(-side, 0, 0);
          const outside = ray.intersectObject(wall, false)[0];
          ray.ray.origin.x = side * .5;
          ray.ray.direction.x = side;
          const inside = ray.intersectObject(wall, false)[0];
          closest = Math.min(closest, side * outside.point.x - x);
          overlap = Math.min(overlap, x - side * inside.point.x);
          samples++;
        }
        expect(samples).toBeGreaterThan(10);
        expect(closest, id + " outside").toBeGreaterThan(.0001);
        expect(overlap, id + " inside").toBeGreaterThan(.0001);
      }
    }
  }, 60_000);

  it("holds the flaps by the same pins and the same rod, shut and open", () => {
    const car = buildCar(0xed3b31, 1, false, true, body), flap = car.userData.drsFlap;
    const rod = car.getObjectByName("AR-01 / DRS actuator rod"), pin = car.getObjectByName("AR-01 / DRS flap clevis");
    const joint = new Vector3(), end = new Vector3(), at = new Vector3();
    const lengths = [];
    for (const drs of [false, true]) {
      for (let k = 0; k < 60; k++) car.userData.updateTelemetry({ speed: 60, drs, brake: 0, timeSec: k / 60 });
      expect(flap.rotation.x).toBeCloseTo(drs ? -0.58 : 0, 2);
      // Joints in the axes of the wing, which itself bends a little at speed.
      const wing = car.userData.detachableParts.rear_wing;
      car.updateMatrixWorld(true);
      rod.updateMatrixWorld(true);
      wing.worldToLocal(joint.set(0, 0, -0.5).applyMatrix4(rod.matrixWorld));
      wing.worldToLocal(end.set(0, 0, 0.5).applyMatrix4(rod.matrixWorld));
      wing.worldToLocal(pin.getWorldPosition(at));
      expect(joint.distanceTo(at.set(0, rearRod[0], rearRod[1]))).toBeLessThan(0.001);
      wing.worldToLocal(pin.getWorldPosition(at));
      expect(end.distanceTo(at)).toBeLessThan(0.001);
      lengths.push(joint.distanceTo(end));
      expect(flap.position.y).toBeCloseTo(rearHinge[0], 4);
      expect(flap.position.z).toBeCloseTo(rearHinge[1], 4);
    }
    expect(lengths[1] - lengths[0]).toBeGreaterThan(-0.05); // it draws back into its fairing, it does not vanish
    expect(Math.min(...lengths)).toBeGreaterThan(0.02);
  });

  it("breathes out through one dark pipe on the middle line, and everything that follows it knows where", () => {
    for (const car of [player, rival, ghost]) {
      const tris = surface(car);
      let left = 0, right = 0, back = 9;
      for (let i = 0; i < tris.length; i += 3) {
        const r = Math.hypot(tris[i], tris[i + 1] - TAILPIPE[1]), d = tris[i + 2] - TAILPIPE[2];
        if (r > 0.050 && r < 0.060 && Math.abs(d) < 0.03) { back = Math.min(back, d); if (tris[i] < 0) left++; else right++; }
      }
      expect(left).toBeGreaterThan(20);
      expect(Math.abs(left - right)).toBeLessThan(0.25 * (left + right));
      expect(Math.abs(back)).toBeLessThan(0.004); // the pipe ends where car-size.js says
      // No second pair of pipes beside it: a pipe there would be cut at least twice.
      const beside = cuts(tris, 0.115, TAILPIPE[2] + 0.02).filter((y) => y > 0.20 && y < 0.50).map((y) => y.toFixed(3));
      expect(new Set(beside).size).toBeLessThan(2);
    }
    vi.stubGlobal("document", { createElement: canvas });
    const fx = new RaceEffects(new Scene()), car = new Object3D();
    car.position.set(4, 1, -7);
    car.rotation.set(0.1, 2, 0.05);
    car.updateMatrixWorld(true);
    fx.emitExhaustPop(car, 1);
    expect(fx._flameNozzles.length).toBe(1);
    expect(fx._exhaustPos.distanceTo(car.localToWorld(new Vector3(...TAILPIPE)))).toBeLessThan(1e-6);
  });

  it("keeps the lamp in the tail when the wing is gone", () => {
    const rain = player.getObjectByName("AR-01 / rain");
    expect(onWing(player)(rain)).toBe(false);
    const { lo, hi } = box(surface(player, (o) => o === rain));
    for (const k of [0, 1, 2]) expect((lo[k] + hi[k]) / 2).toBeCloseTo(TAIL_LAMP[k], 2);
    expect(Object.keys(rearAero).sort()).toEqual(["brake", "carbon", "rain", "scarlet"]);
  });

  it("drives the rear wheels of every build through a shaft", () => {
    for (const [name, car] of Object.entries({ player, rival, ghost })) {
      const tris = surface(car);
      for (const s of [-1, 1]) for (const x of [0.25, 0.40, 0.55]) {
        const ys = cuts(tris, s * x, HUB_R).filter((y) => y > -0.02 && y < 0.11);
        expect(ys.length, `${name} at ${s * x} of ${HUB_X}`).toBeGreaterThan(1);
      }
    }
  });
});
