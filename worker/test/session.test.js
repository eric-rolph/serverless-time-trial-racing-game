import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { readFileSync } from "node:fs";
import { buildReferenceLine, parseTrack } from "../public/js/track.js";
import { gridState, gridCamera, broadcastPlan, filmPass, photoCamera } from "../public/js/presentation.js";
import { HUB_R, HUB_X, WING_TIP } from "../public/js/car-size.js";
import { DistanceTrace } from "../public/js/trace.js";
import { FanatecFFB } from "../public/js/ffb.js";
import { Input } from "../public/js/input.js";
import { brakingZones, hudFrame, lineMode, scrolled, untilText, venue } from "../public/js/session.js";

afterEach(() => vi.unstubAllGlobals());

// Front wing at the road, tip of the rear wing, top of a rear tyre and its foot.
const carCorners = [[1.02,-.31,2.34], WING_TIP, [HUB_X + .2,.33,HUB_R], [HUB_X + .16,-.31,HUB_R - .3]];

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
  it("keeps every TV lens clear of the crowns of a wood beside the road", () => {
    const track = parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url))).buffer), trees = [];
    for (let i = 0; i < track.S; i += 3) for (const s of [-1, 1]) { // a row of 17 m trees, 14 m from the road edge
      const c = track.center[i], t = track.tangent[i], d = s * (track.width[i] / 2 + 14), x = c[0] + t[2] * d, z = c[2] - t[0] * d;
      if (track.center.every((p, k) => Math.hypot(p[0] - x, p[2] - z) > track.width[k] / 2 + 12)) trees.push({ x, y: c[1] - 1, z, H: 17, R: 4 });
    }
    const flights = (plan) => plan.shots.filter(s => s.archetype === "helicopter"), shut = (s) => { // share of the flight without sight of the car
      let n = 0;
      for (let i = s.first; i < s.end; i++) {
        const p = track.center[i], t = track.tangent[i], from = [p[0] + s.side[0] * s.heliSide + t[0] * 6, p[1] + s.heliHeight, p[2] + s.side[2] * s.heliSide + t[2] * 6];
        for (let k = 0.02; k < 1; k += 0.02) { const q = from.map((v, a) => v + (p[a] - v) * k); if (trees.some(r => Math.hypot(q[0] - r.x, q[2] - r.z) < r.R * 0.5 && q[1] < r.y + r.H * 0.9 && q[1] > r.y + r.H * 0.2)) { n++; break; } }
      }
      return n / (s.end - s.first);
    };
    const blind = broadcastPlan(track, null, { colliders: [] }), seeing = broadcastPlan(track, null, { colliders: [], trees });
    expect(flights(blind).some(s => shut(s) > 0.1)).toBe(true);
    for (const s of flights(seeing)) expect(shut(s)).toBe(0);
    for (const s of seeing.shots) expect(s.hidden).toBeLessThan(0.05);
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
      for (const [x,y,z] of carCorners) for (const side of [-x,x]) {
        const p = new THREE.Vector3(side,y,z).project(camera);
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
        for (const [x,y,z] of carCorners) {
          for (const side of [-x,x]) {
            const point = new THREE.Vector3(side,y,z).project(camera);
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

describe("the driving display", () => {
  // The lap time is 34 units high at rest and 28 in a race; 2.2 % of the height is the floor.
  it.each([[1280,720],[1366,768],[1920,1080],[2560,1440],[3440,1440],[3840,2160]])("grows with a window of %i x %i", (w, h) => {
    const { scale, gutter } = hudFrame(w, h);
    expect(scale * 28 / h).toBeGreaterThan(0.022);
    expect(scale).toBeGreaterThanOrEqual(1); // nothing under 12 px
    expect(w / scale - 2 * gutter).toBeGreaterThanOrEqual(1000);
    expect(gutter * scale).toBeCloseTo(Math.max(0, (w - h * 16 / 9) / 2), 5);
  });
  it("follows the player's size and width, inside the window", () => {
    expect(hudFrame(1920, 1080, { size: 120 }).scale).toBeCloseTo(hudFrame(1920, 1080).scale * 1.2);
    expect(hudFrame(1280, 720, { size: 200 }).scale).toBeLessThanOrEqual(1.3);
    expect(hudFrame(3440, 1440, { width: "full" }).gutter).toBe(0);
    expect(hudFrame(844, 390, { touch: true })).toEqual({ scale: 1, gutter: 0 });
    // The largest size on a telephone leaves the road free
    expect(hudFrame(952, 427, { touch: true, size: 200 }).scale).toBeCloseTo(1.294, 2);
    expect(hudFrame(667, 375, { touch: true, size: 200 }).scale).toBeLessThan(1.16);
    expect(hudFrame(390, 844, { touch: true, size: 200 }).scale).toBe(1);
  });
  it("takes a finger that scrolls over a slider for what it is", () => {
    expect([scrolled("pointercancel", 0, 0), scrolled("pointerup", 5, -120), scrolled("pointerup", 90, 30), scrolled("pointerup", 0, 4)]).toEqual([true, true, false, false]);
  });
  it("keeps the old racing line switch working under the new choice", () => {
    expect(lineMode(null, "true", false)).toBe("full");
    expect(lineMode(null, "false", true)).toBe("off");
    expect(lineMode(null, null, true)).toBe("zones");
    expect(lineMode(null, null, false)).toBe("off");
    expect(lineMode("zones", "true", false)).toBe("zones");
  });
  it("draws only the marks that ask for a lift or the brake", () => {
    const track = parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/club/track.bin", import.meta.url))).buffer);
    const bins = 640, at = (k) => Float32Array.from({ length: bins + 1 }, (_, i) => track.center[Math.min(track.S - 1, Math.floor(i * track.S / bins))][k]);
    const brake = new Float32Array(bins + 1).fill(1, 200, 240);
    const area = (mesh) => {
      const p = mesh.geometry.getAttribute("position"), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      let sum = 0;
      for (let i = 0; i + 2 < p.count; i += 3) sum += new THREE.Triangle(a.fromBufferAttribute(p, i), b.fromBufferAttribute(p, i + 1), c.fromBufferAttribute(p, i + 2)).getArea();
      return sum;
    };
    const graph = { x: at(0), z: at(2), brake, tick: new Uint32Array(bins + 1) };
    const all = area(buildReferenceLine(track, graph)), zones = area(brakingZones(buildReferenceLine(track, graph)));
    expect(zones).toBeGreaterThan(0);
    expect(zones).toBeLessThan(all * 0.25);
  });
  it("says when the circuit changes in days, hours or minutes", () => {
    expect([1.6 * 864e5, 3.35 * 36e5, 59000].map(untilText)).toEqual(["1 d 14 h", "3 h 21 min", "1 min"]);
  });
});
