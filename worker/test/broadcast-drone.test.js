import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as T from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { DroneCamera, courseDrones } from "../public/js/broadcast-drone.js";

function trackFor(id) {
  const file = readFileSync(new URL(`../../assets/tracks/${id}/track.bin`, import.meta.url));
  return parseTrack(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
}
function place(track, body, station) {
  body.position.fromArray(track.center[station]);
  body.position.y += .3;
  return body;
}
function frame(track, body, lens, i, stable = false, aspect = 16 / 9) {
  const cam = new T.PerspectiveCamera(48, aspect, .05, 1000);
  cam.fov = lens.film(cam, place(track, body, i), i, 67, 1 / 30, false, stable);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
  return cam;
}

describe("Aerial coverage", () => {
  for (const id of ["club", "gp", "rot-916938"]) {
    const track = trackFor(id);
    it(`keeps a full lap in view on ${id}, including the line and a vertical display`, () => {
      let worst = 0, swing = 0;
      const body = new T.Object3D();
      for (const aspect of [16 / 9, 9 / 20]) {
        const lens = new DroneCamera(track);
        let prior;
        for (let i = 0; i <= track.S; i++) {
          const cam = frame(track, body, lens, i % track.S, false, aspect);
          const v = body.position.clone().project(cam);
          worst = Math.max(worst, Math.abs(v.x), Math.abs(v.y));
          if (prior) swing = Math.max(swing, cam.quaternion.angleTo(prior));
          prior = cam.quaternion;
          if (v.z >= 1 || v.z <= -1 || cam.userData.tvFocusObj !== body) throw Error("missed station " + i);
        }
      }
      expect(worst).toBeLessThan(.58);
      expect(swing).toBeLessThan(.18);
    });
    it(`passes under the lowest row of start lights on ${id}`, () => {
      const body = new T.Object3D(), lens = new DroneCamera(track);
      let samples = 0;
      for (let i = -18; i <= 32; i++) {
        const eye = frame(track, body, lens, (track.S + i) % track.S).position;
        const d = eye.clone().sub(lens.bridge);
        if (Math.abs(d.dot(lens.bridgeForward)) < 5) {
          samples++;
          expect(d.dot(lens.bridgeUp)).toBeCloseTo(3.15);
        }
      }
      expect(samples).toBeGreaterThan(0);
    });
  }

  const track = trackFor("gp");
  it("holds the horizon with camera lock, ignores a spin, and snaps on a driver cut", () => {
    const lens = new DroneCamera(track), car = new T.Object3D(), rival = new T.Object3D();
    const a = frame(track, car, lens, 177, true);
    car.rotateY(Math.PI);
    const b = frame(track, car, lens, 177, true);
    expect(b.position.distanceTo(a.position)).toBeCloseTo(0);
    expect(b.userData.tvDidCut).toBe(false);
    expect(new T.Vector3(1, 0, 0).applyQuaternion(b.quaternion).y).toBeCloseTo(0);
    const c = frame(track, rival, lens, 180);
    expect(c.userData.tvDidCut).toBe(true);
    expect(c.position.distanceTo(frame(track, rival, new DroneCamera(track), 180).position)).toBeCloseTo(0);
    expect(frame(track, rival, lens, 440).userData.tvDidCut).toBe(true);
  });

  it("clears an obstacle, settles again and holds still on pause", () => {
    const lens = new DroneCamera(track), car = place(track, new T.Object3D(), 330);
    const cam = new T.PerspectiveCamera(48, 1.7);
    const stage = { sight: () => 1 };
    const film = dt => lens.film(cam, car, 330, 50, dt, false, false, stage);
    film(.04);
    film(.04);
    expect(cam.userData.tvDidCut).toBe(false);
    stage.sight = () => 0;
    film(.04);
    expect(cam.userData.tvDidCut).toBe(true);
    const high = cam.position.clone();
    stage.sight = () => 1;
    film(0);
    expect(cam.position.distanceTo(high)).toBeCloseTo(0);
    for (let i = 0; i < 180; i++) film(1 / 60);
    expect(high.y - cam.position.y).toBeCloseTo(6);
  });

  it("poses two camera aircraft deterministically, with distance and session culling", () => {
    const { root, update } = courseDrones(track);
    const car = new T.Vector3().fromArray(track.center[0]);
    const [grid, bend] = root.children;
    expect(root.visible).toBe(false);
    expect(grid.geometry).toBe(bend.geometry);
    expect(grid.material).toBe(bend.material);
    expect(grid.geometry.attributes.position.count / 3).toBeLessThan(1024);
    update(3, car, car, true);
    const point = grid.position.clone();
    expect(grid.visible).toBe(true);
    expect(bend.visible).toBe(false);
    update(4, car, car, true);
    expect(grid.position.distanceTo(point)).toBeGreaterThan(1);
    update(3, car, point, true);
    expect(grid.position.equals(point)).toBe(true);
    expect(grid.visible).toBe(false);
    update(3, car, car, false);
    expect(root.visible).toBe(false);
  });
});
