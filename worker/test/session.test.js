import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { readFileSync } from "node:fs";
import { parseTrack } from "../public/js/track.js";
import { gridState, gridCamera, broadcastPlan, filmPass, photoCamera } from "../public/js/presentation.js";
import { DistanceTrace } from "../public/js/trace.js";
import { FanatecFFB } from "../public/js/ffb.js";
import { Input } from "../public/js/input.js";
import { venue } from "../public/js/session.js";

afterEach(() => vi.unstubAllGlobals());

describe("camera coverage", () => {
  it.each(["week-902651", "club", "gp"])("keeps the centreline car in frame throughout %s", name => {
    const track = parseTrack(Uint8Array.from(readFileSync(
      new URL("../../assets/tracks/" + name + "/track.bin", import.meta.url))).buffer);
    const {shots, stations} = broadcastPlan(track);
    expect(shots[0].first).toBe(0);
    expect(shots.at(-1).end).toBe(track.S);
    for (let i=1; i<shots.length; ++i) expect(shots[i].first).toBe(shots[i-1].end);
    const camera = new THREE.PerspectiveCamera(60, 16/9, .1, 2400);
    const car = new THREE.Group(), ahead = new THREE.Vector3(), v = new THREE.Vector3();
    for (const aspect of [16/9, 390/844, 32/9]) {
      camera.aspect = aspect;
      let maxX = 0, maxY = 0, closest = Infinity;
      for (let i=0; i<track.S; ++i) {
        const shot = shots[stations[i]];
        if (i<shot.first || i>=shot.end) throw new Error("Uncovered station " + i);
        car.position.fromArray(track.center[i]);
        car.up.fromArray(track.up[i]);
        car.lookAt(ahead.fromArray(track.tangent[i]).add(car.position));
        camera.fov = filmPass(camera,car,shot);
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld();
        closest = Math.min(closest, camera.position.distanceTo(car.position));
        for (const x of [-1.05,1.05]) for (const z of [-2.35,2.35]) for (const y of [0,1.2]) {
          v.set(x,y,z).applyQuaternion(car.quaternion).add(car.position).project(camera);
          maxX = Math.max(maxX,Math.abs(v.x));
          maxY = Math.max(maxY,Math.abs(v.y));
        }
      }
      expect(closest).toBeGreaterThan(4);
      expect(maxX).toBeLessThan(1);
      expect(maxY).toBeLessThan(1);
    }
  });
  it("keeps the showroom lens inside the gantry through an orbit", () => {
    const camera = new THREE.PerspectiveCamera(60,16/9,.1,2400);
    const car = new THREE.Group();
    vi.stubGlobal("innerWidth",1920);
    vi.stubGlobal("innerHeight",1080);
    for (const pitch of [-10,0,35,70]) for (let yaw=0;yaw<360;yaw+=10) {
      const orbit = {yaw,pitch};
      gridCamera(camera,car,0,orbit);
      expect(Math.abs(camera.position.x)).toBeLessThan(5.4);
      expect(camera.position.y).toBeLessThan(4.7);
      for (const x of [-1.02,1.02]) for (const z of [-2.18,2.34]) {
        const p = new THREE.Vector3(x,z < 0 ? .88 : -.31,z).project(camera);
        expect(Math.abs(p.x)).toBeLessThan(.98);
        expect(Math.abs(p.y)).toBeLessThan(.85);
      }
      const photo = { orbit, target:.75, focal:50 };
      const wide = photoCamera(camera,car,photo);
      expect(photo.focusDistance).toBeCloseTo(camera.position.distanceTo(new THREE.Vector3(0,.4,.75)));
      photo.focal = 125;
      expect(photoCamera(camera,car,photo)).toBeLessThan(wide);
    }
  });
});

describe("pre-race presentation", () => {
  it("places four distinct hubs in the spawn frame without stepping physics", () => {
    const state = {
      pos: [120, 2, 9], quat: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
      wheels: Array.from({ length: 4 }, () => ({ pos: [0,0,0] })),
    };
    const sim = { state: () => state, step: vi.fn() };
    const hubs = gridState(sim).wheels.map(w => w.pos);
    expect(hubs[0][0]).toBeCloseTo(121.3);
    expect(hubs[0][1]).toBeCloseTo(1.44);
    expect(hubs[0][2]).toBeCloseTo(9.84);
    expect(new Set(hubs.map(h => h.join())).size).toBe(4);
    expect(sim.step).not.toHaveBeenCalled();
  });

  it.each([[1920,1080],[3440,1440],[390,844],[1024,768]])(
    "frames each showcase angle at %i × %i", (width, height) => {
      vi.stubGlobal("innerWidth",width);
      vi.stubGlobal("innerHeight",height);
      const camera = new THREE.PerspectiveCamera(60,width/height,.1,2400);
      const car = new THREE.Group();
      for (const angle of [0,1,2]) {
        gridCamera(camera,car,angle);
        camera.updateMatrixWorld();
        for (const z of [-2.2,2.3]) {
          for (const x of [-.95,.95]) {
            const point = new THREE.Vector3(x, z < 0 ? .88 : -.1, z).project(camera);
            expect(Math.abs(point.x)).toBeLessThan(1);
            expect(Math.abs(point.y)).toBeLessThan(1);
          }
        }
      }
    });
});

describe("lap analysis", () => {
  it("retains first passage, ignores reversing and closes the wrapped finish", () => {
    const chart = new DistanceTrace();
    chart.record({lapProgress:.5, tick:80, speed:20},.85,false);
    chart.record({lapProgress:.3, tick:100, speed:12},.5,false);
    chart.record({lapProgress:0, tick:240, speed:40},0,true);
    const halfway = (chart.speed.length - 1)/2;
    expect(chart.tick[halfway]).toBe(80);
    expect(chart.speed[halfway]).toBe(20);
    expect(chart.brake[halfway]).toBeCloseTo(.85);
    expect(chart.speed.at(-1)).toBe(40);
    expect(chart.tick.at(-1)).toBe(240);
  });
});

describe("control handoff", () => {
  it("clears held keys, pedal envelopes and pending shift pulses on pause", () => {
    const input = Object.create(Input.prototype);
    input.keys = new Set(["KeyW","KeyA","KeyE"]);
    input.kSteer = input.kBrake = input.kThrottle = input.autoPulseBits = 1;
    input.releaseControls();
    expect(input.keys.size).toBe(0);
    expect([input.kSteer,input.kBrake,input.kThrottle,input.autoPulseBits]).toEqual([0,0,0,0]);
    expect(input.kTcEnv).toBe(1);
  });

  it("sends zero force immediately even after a just-sent report", () => {
    const ffb = Object.create(FanatecFFB.prototype);
    Object.assign(ffb,{ smoothed:5, gain:1, maxNm:18, lastSent:performance.now(), send:vi.fn(async () => {}) });
    ffb.neutral();
    expect(ffb.smoothed).toBe(0);
    expect(ffb.send.mock.calls[0][0].slice(2,4)).toEqual([0,128]);
  });
});

describe("venue names", () => {
  const named = (name) => venue({ ext: { name } }, 0n);

  it("uses the circuit's own name, on two lines at most", () => {
    expect(named("Harrow Moor")).toEqual(["Harrow", "Moor"]);
    expect(named("Silverbank")).toEqual(["Silverbank"]);
    expect(named("  Saint  Oda's Lake Circuit ")).toEqual(["Saint Oda's", "Lake Circuit"]);
    expect(named("x".repeat(500)).join(" ").length).toBeLessThanOrEqual(48);
  });

  it("keeps the names older circuits have always had", () => {
    for (const track of [undefined, {}, { ext: null }, { ext: { name: "" } }, { ext: { name: 7 } }]) {
      expect(venue(track, 0xa536a86bb2ea2e20n)).toEqual(["Copper", "Ridge"]);
      expect(venue(track, 0n)).toEqual(["Summit", "Vale"]);
    }
  });
});
