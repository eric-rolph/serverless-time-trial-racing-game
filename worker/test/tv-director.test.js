import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { parseTrack } from "../public/js/track.js";
import { broadcastPlan, filmPass, resetBroadcastDirector, selectBroadcastFocusCar, tvLens, tvMicDirection } from "../public/js/presentation.js";

const layout = (id) => parseTrack(Uint8Array.from(readFileSync(new URL(
  `../../assets/tracks/${id}/track.bin`, import.meta.url))).buffer);
beforeEach(resetBroadcastDirector);

describe("TV director", () => {
  it("keeps stereo with the active tripod across a station boundary and follows moving cameras", () => {
    const track = { center: [[3, 0, 4], [-3, 0, -4]] };
    const out = new THREE.Vector3(), right = new THREE.Vector3(1, 0, 0);
    const feed = { tvShot: { anchor: 0, pos: new THREE.Vector3(0, 8, 0) }, tvStation: 1 };
    const listen = () => tvMicDirection(out, right, feed, track).toArray();
    expect(listen()).toEqual([-.8, 0, .6]);
    feed.tvShot.anchor = 1;
    expect(listen()).toEqual([.8, 0, -.6]);
    delete feed.tvShot.anchor;
    expect(listen()).toEqual([.8, 0, -.6]);
    feed.tvShot.archetype = "helicopter";
    expect(listen()).toEqual(right.toArray());
    feed.tvShot = null;
    expect(listen()).toEqual(right.toArray());
  });

  it("holds the grid, leaves a stranded driver even without a cut line and respects a manual return", () => {
    const local = { speed: 0, lockup: 1, s: 0 }, field = [{ v: 0, s: 1 }, { v: 0, s: 12 }];
    const opts = { atStationBoundary: false };
    const pick = () => selectBroadcastFocusCar(local, field, -1, 0, .25, opts).focusIdx;
    for (let i = 0; i < 12; i++) expect(pick()).toBe(-1);
    field[1].v = 28;
    for (let i = 0; i < 4; i++) expect(pick()).toBe(-1);
    expect(pick()).toBe(1);
    opts.manualFocusIdx = -1;
    for (let i = 0; i < 12; i++) expect(pick()).toBe(-1);
    opts.manualFocusIdx = null;
    opts.seek = true;
    expect(pick()).toBe(1);
  });

  it("releases absent, recovered or eliminated seats even when paused", () => {
    const rivals = [null, { v: 12, wreck: 3 }, { speed: 30, mesh: { visible: false } }, { speed: 46 }];
    for (const pin of [-1, 0, 1, 2]) {
      const next = selectBroadcastFocusCar({ out: true }, rivals, pin, 0, 0, { manualFocusIdx: pin });
      expect(next.focusIdx).toBe(3);
      expect(next.didSwitch).toBe(true);
    }
  });

  it("keeps a moving driver to a shot boundary and scores a fight across the finish line", () => {
    const local = { speed: 40, s: 490 }, field = [{ v: 39, s: 995 }, { v: 40, s: 1 }];
    const choose = (hold, boundary) => selectBroadcastFocusCar(local, field, -1, hold, .1,
      { trackLength: 1000, atStationBoundary: boundary }).focusIdx;
    expect(choose(2, true)).toBe(-1);
    expect(choose(7, false)).toBe(-1);
    expect(choose(7, true)).toBe(0);
  });

  it("uses the same interpolated AI body before aiming the camera and after syncing lights", () => {
    const race = new AIRaceManager(layout("club"), { pitLane: null });
    race.setupRace(buildLocalFallbackGrid({ gridSize: 4 }), { gridSize: 4 });
    const rival = race.cars[0];
    rival.mesh = new THREE.Group();
    rival.was = [42, 0, 10];
    rival.pos = [42, 0, 10.2];
    race._pictureSec = 0;
    race._steppedSec = 0;
    const dt = race._stepSec / 2;
    race.poseField(dt);
    expect(rival.mesh.position.z).toBeCloseTo(10.1);
    race.syncVisuals(dt, [0, 0, 0], [0, 0, 0, 1], [0, 0, 0], 0, 0, null, null, null, null, true);
    expect(rival.mesh.position.z).toBeCloseTo(10.1);
  });
});

it.each([16/9, 390/844, 32/9])("frames both wings in a close pass from either side at aspect %f", aspect => {
  const track = layout("club"), { shots, stations } = broadcastPlan(track);
  const car = new THREE.Group(), rival = new THREE.Group(), v = new THREE.Vector3(), to = new THREE.Vector3();
  const tel = { speed: 72, brake: 0 };
  for (const side of [-1, 1]) {
    resetBroadcastDirector();
    const camera = new THREE.PerspectiveCamera(56, aspect, .1, 2400);
    let alongside = 0, edge = 0, totalWidth = 0;
    for (let i = 0; i < track.S; i++) {
      car.position.fromArray(track.center[i]);
      car.up.fromArray(track.up[i]);
      car.lookAt(v.fromArray(track.tangent[i]).add(car.position));
      car.translateX(1.46 * side); car.translateY(.3);
      const gap = Math.sin(i * .05) * 10;
      rival.position.set(-2.92 * side, 0, gap).applyQuaternion(car.quaternion).add(car.position);
      rival.quaternion.copy(car.quaternion);
      const dt = v.fromArray(track.center[i]).distanceTo(to.fromArray(track.center[(i+1) % track.S])) / tel.speed;
      tel.brake = i % 50 < 12 ? .99 : 0;
      const target = filmPass(camera, car, shots[stations[i]], dt, rival, tel);
      camera.fov = tvLens(camera, target, camera.fov, dt, camera.userData.tvDidCut);
      if (Math.abs(gap) >= 2) continue;
      alongside++;
      camera.updateProjectionMatrix(); camera.updateMatrixWorld();
      for (const body of [car, rival]) {
        let lo = 1, hi = -1;
        for (const x of [-1.04,1.04]) for (const z of [-2.04,2.35]) for (const y of [-.31,.9]) {
          v.set(x, y, z).applyQuaternion(body.quaternion).add(body.position).project(camera);
          edge = Math.max(edge, Math.abs(v.x), Math.abs(v.y), Math.abs(v.z));
          lo = Math.min(lo, v.x); hi = Math.max(hi, v.x);
        }
        if (body === car) totalWidth += (hi - lo) / 2;
      }
    }
    expect(alongside).toBeGreaterThan(75);
    expect(edge).toBeLessThan(1);
    expect(totalWidth / alongside).toBeGreaterThan(aspect > 2 ? .12 : .22);
  }
});

it("eases a newly visible passing car into shot while always protecting the selected one", () => {
  const camera = new THREE.PerspectiveCamera(20, 390/844);
  const shot = { pos: new THREE.Vector3(0, 2, 40), archetype: "telephoto" };
  const car = new THREE.Group(), rival = new THREE.Group(), dt = 1 / 60;
  rival.position.set(3, 0, .15);
  const before = filmPass(camera, car, shot, dt);
  const lens = camera.position.clone();
  const target = filmPass(camera, car, shot, dt, rival);
  const next = tvLens(camera, target, before, dt, false);
  expect(camera.position.distanceTo(lens)).toBeLessThan(.02);
  expect(camera.userData.tvDidCut).toBe(false);
  expect(next).toBeGreaterThan(before);
  expect(next).toBeLessThan(before * 1.07);
  expect(next).toBeGreaterThanOrEqual(camera.userData.tvMinFov);
  expect(tvLens(camera, target, before, dt, true)).toBe(target);
});

it.each([25, 30, 60, 120])("opens the lens before a fast two-car pass at %i Hz", hz => {
  const camera = new THREE.PerspectiveCamera(56, 16/9), car = new THREE.Group(), rival = new THREE.Group();
  // Opposite sides of the Copper Ridge straight, the other car a length and a half ahead.
  for (const x of [-5.25, 8.75]) {
    resetBroadcastDirector();
    const shot = { pos: new THREE.Vector3(x, 1.5, 0), archetype: "telephoto" };
    const dt = 1 / hz, speed = 72;
    let peak = 0;
    for (let i = -hz; i < hz / 4; ++i) {
      car.position.z = (i + .5) * dt * speed;
      rival.position.set(3.4, 0, car.position.z + 6.4);
      const target = filmPass(camera, car, shot, dt, rival, { speed });
      const before = camera.fov;
      camera.fov = tvLens(camera, target, before, dt, camera.userData.tvDidCut);
      expect(camera.userData.tvDidCut).toBe(i === -hz);
      expect(camera.fov).toBeGreaterThanOrEqual(camera.userData.tvMinFov);
      if (i === -hz) continue;
      // Compare optical magnification at different frame rates. A one-third
      // change in the tangent of the half angle over 40 ms is already abrupt.
      const ratio = Math.tan(camera.fov * Math.PI / 360) / Math.tan(before * Math.PI / 360);
      peak = Math.max(peak, Math.abs(Math.log(ratio)) / dt);
    }
    expect(peak).toBeLessThan(7.25);
  }
});

it("only leads an approaching car on an established telephoto shot", () => {
  const car = new THREE.Group();
  const lens = (archetype, z, speed) => {
    resetBroadcastDirector();
    const camera = new THREE.PerspectiveCamera(56, 16/9);
    const shot = { pos: new THREE.Vector3(6, 2, z), archetype };
    const frame = () => filmPass(camera, car, shot, 1/60, null, { speed });
    return [frame(), frame()]; // first picture after a cut, then the continuing shot
  };
  const [cut, following] = lens("telephoto", 24, 65);
  expect(following).toBeGreaterThan(cut);
  expect(lens("telephoto", 24, 0)).toEqual([cut, cut]);
  expect(lens("telephoto", -24, 65)).toEqual(lens("telephoto", -24, 0));
  for (const mount of ["pitwall", "crane", "helicopter", "kerbside"]) {
    expect(lens(mount, 24, 65)).toEqual(lens(mount, 24, 0));
  }
});

it.each(["week-902651", "club", "gp"])("keeps the actual moving car in a panning shot on %s", (name) => {
  const track = layout(name), { shots, stations } = broadcastPlan(track);
  const car = new THREE.Group(), rival = new THREE.Group(), v = new THREE.Vector3(), to = new THREE.Vector3();
  const tel = { speed: 72, brake: 0 };
  for (const aspect of [16/9, 390/844, 32/9]) {
    resetBroadcastDirector();
    const camera = new THREE.PerspectiveCamera(56, aspect, .1, 2400);
    let max = 0;
    for (let i = 0; i < track.S; i++) {
      const shot = shots[stations[i]], next = (i + 1) % track.S;
      car.position.fromArray(track.center[i]);
      car.up.fromArray(track.up[i]);
      car.lookAt(v.fromArray(track.tangent[i]).add(car.position));
      car.translateX(Math.sin(i * .04) * (track.width[i] / 2 - 1));
      car.translateY(.3);
      rival.position.set(-3, 0, Math.sin(i * .09) * 12).applyQuaternion(car.quaternion).add(car.position);
      const dt = v.fromArray(track.center[i]).distanceTo(to.fromArray(track.center[next])) / tel.speed;
      tel.brake = i % 50 < 12 ? .99 : 0;
      const target = filmPass(camera, car, shot, dt, rival, tel);
      camera.fov = tvLens(camera, target, camera.fov, dt, camera.userData.tvDidCut);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      for (const x of [-1.04,1.04]) for (const z of [-2.04,2.35]) for (const y of [-.31,.9]) {
        v.set(x, y, z).applyQuaternion(car.quaternion).add(car.position).project(camera);
        max = Math.max(max, Math.abs(v.x), Math.abs(v.y));
      }
    }
    expect(max).toBeLessThan(.9);
  }
});
