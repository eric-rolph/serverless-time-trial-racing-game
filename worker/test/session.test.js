import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { gridState, gridCamera } from "../public/js/presentation.js";
import { DistanceTrace } from "../public/js/trace.js";
import { FanatecFFB } from "../public/js/ffb.js";
import { Input } from "../public/js/input.js";

afterEach(() => vi.unstubAllGlobals());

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
