import { describe, expect, it } from "vitest";
import { Box3, Color, Group, Matrix4, MeshBasicMaterial, MeshStandardMaterial, Raycaster, Vector3 } from "../public/vendor/three.module.js";
import { buildCockpitWheel, WHEEL_GRIP } from "../public/js/cockpit-wheel.js";

const build = (level = "high") => {
  const rim = new Group();
  return { rim, wheel: buildCockpitWheel({ rim, screen: new MeshBasicMaterial(), level, lensMaterial: new MeshStandardMaterial() }) };
};
const quiet = { dt: .016, timeSec: 1, gear: 3, boost: false, wing: false, pitLimiter: false, launchMode: false, mfdPage: 0,
  ersMode: "BAL", brakeBias: 57.5, yellowFlag: false, wet: false, pullSide: 0, pull: 0 };
const named = (rim, name) => rim.getObjectByName("AR-01 / " + name);
const depth = (mesh, k) => { const m = new Matrix4(); mesh.getMatrixAt(k, m); return new Vector3().setFromMatrixPosition(m).z; };

describe("the measured steering wheel", () => {
  it("is 280 mm wide and holds its triangles at every picture level", () => {
    const size = new Box3().setFromObject(build().rim).getSize(new Vector3());
    expect(size.x).toBeGreaterThan(.278);
    expect(size.x).toBeLessThan(.282);
    expect(size.y).toBeGreaterThan(.185);
    expect(size.y).toBeLessThan(.2);
    // The gloves share the cockpit's 90,000, 45,000 and 20,000 with the wheel
    for (const [level, most] of [["high", 45000], ["medium", 24000], ["low", 11000]]) expect(build(level).wheel.triangles()).toBeLessThan(most);
  });

  it("builds the paddles from short faces that follow their bend, and finishes both ends of each grip", () => {
    const { rim } = build(), a = new Vector3(), b = new Vector3();
    for (const name of ["left paddle blade", "right paddle blade", "left clutch paddle blade", "right clutch paddle blade"]) {
      const g = named(rim, name).geometry, p = g.attributes.position;
      let longest = 0;
      for (let k = 0; k < g.index.count; k += 3) for (let e = 0; e < 3; e++) {
        a.fromBufferAttribute(p, g.index.getX(k + e)); b.fromBufferAttribute(p, g.index.getX(k + (e + 1) % 3));
        longest = Math.max(longest, a.distanceTo(b));
      }
      // A face cut across the whole blade does not bend with it and shows as a sliver
      expect(longest).toBeLessThan(.056);
      g.computeBoundingBox();
      expect(g.boundingBox.max.z - g.boundingBox.min.z).toBeGreaterThan(.008);
    }
    // No end of a grip shows: its top lies under the drum on the ear, its foot inside a clamp that stands proud of it
    const grips = named(rim, "wheel grips").geometry.attributes.position, housings = named(rim, "wheel housings").geometry.attributes.position;
    const [dx, dy, dr] = WHEEL_GRIP.thumbDrum;
    for (const [top, foot, side] of [[0, grips.count / 2 - 1, 1], [grips.count / 2, grips.count - 1, -1]]) {
      expect(Math.hypot(grips.getX(top) - side * dx, grips.getY(top) - dy)).toBeLessThan(dr);
      a.fromBufferAttribute(grips, foot);
      let near = 0, far = 0;
      for (let k = 0; k < housings.count; k++) {
        const d = b.fromBufferAttribute(housings, k).distanceTo(a);
        if (d < .022) { near++; far = Math.max(far, d); }
      }
      expect(near).toBeGreaterThan(100);
      expect(far).toBeGreaterThan(.014);
    }
  });

  it("changes its detail in place and keeps the fifteen shift lights", () => {
    const { rim, wheel } = build("high"), high = wheel.triangles(), lights = named(rim, "shift lights");
    wheel.setDetail("low");
    expect(wheel.triangles()).toBeLessThan(high / 3);
    expect(named(rim, "shift lights")).toBe(lights);
    expect(lights.count).toBe(15);
    expect(named(rim, "wheel buttons").geometry.getAttribute("aGlow").count).toBe(12);
    wheel.setDetail("high");
    expect(wheel.triangles()).toBe(high);
  });

  it("shows every shift light to the driver at each level of detail", () => {
    const { rim, wheel } = build("medium"), lights = named(rim, "shift lights"), housings = named(rim, "wheel housings");
    const matrix = new Matrix4(), place = new Vector3(), ray = new Raycaster();
    for (const level of ["medium", "low", "high", "medium"]) {
      wheel.setDetail(level);
      rim.updateMatrixWorld(true);
      lights.computeBoundingSphere();
      for (let k = 0; k < 15; k++) {
        lights.getMatrixAt(k, matrix);
        place.setFromMatrixPosition(matrix).add(new Vector3(.0004, .0003, -.2));
        ray.set(rim.localToWorld(place), new Vector3(0, 0, 1).transformDirection(rim.matrixWorld));
        expect(ray.intersectObjects([lights, housings], false)[0]?.object.name, level + " " + k).toBe(lights.name);
      }
    }
  });

  it("presses and lights the caps of functions in use and pulls the paddle that shifts", () => {
    const { rim, wheel } = build(), caps = named(rim, "wheel buttons"), glow = caps.geometry.getAttribute("aGlow");
    wheel.update(quiet);
    const boost = 1, pit = 6, wing = 7, rest = depth(caps, boost);
    expect(glow.getX(boost)).toBe(0);
    const both = { ...quiet, boost: true, wing: true };
    wheel.update(both);
    expect(depth(caps, boost)).toBeCloseTo(rest, 6); // the thumb needs a moment to get there
    expect([wheel.thumbRow(1), wheel.thumbRow(-1)]).toEqual([1, 1]);
    for (let k = 0; k < 11; k++) wheel.update(both);
    expect(depth(caps, boost) - rest).toBeCloseTo(.0015, 5); // held down, away from the driver
    expect(depth(caps, wing) - depth(caps, pit)).toBeCloseTo(.0015, 5);
    expect(glow.getX(boost)).toBeGreaterThan(1);
    wheel.update(quiet);
    expect(depth(caps, boost)).toBeCloseTo(rest, 6);
    // The limiter latches: its cap dips once and stays lit
    wheel.update({ ...quiet, pitLimiter: true });
    wheel.update({ ...quiet, pitLimiter: true, dt: .1 });
    expect(depth(caps, pit)).toBeCloseTo(rest, 6); // the thumb is still on its way
    wheel.update({ ...quiet, pitLimiter: true, dt: .1 });
    expect(depth(caps, pit)).toBeGreaterThan(rest + .001);
    wheel.update({ ...quiet, pitLimiter: true, dt: .1 });
    expect(depth(caps, pit)).toBeCloseTo(rest, 6);
    expect(glow.getX(pit)).toBeGreaterThan(1);

    const left = named(rim, "left paddle"), right = named(rim, "right paddle");
    wheel.update({ ...quiet, pullSide: -1, pull: 1 });
    expect(left.rotation.y).toBe(0);
    expect(right.rotation.y).toBeLessThan(-.05); // the right blade comes towards the driver
    wheel.update({ ...quiet, launchMode: true });
    expect(named(rim, "left clutch paddle").rotation.y).toBeGreaterThan(.05);
  });

  it("sets its dials to the car, the help, the screen and the seat, and dips a cap for every other function", () => {
    const { rim, wheel } = build(), knobs = named(rim, "wheel rotaries"), caps = named(rim, "wheel buttons"), ink = named(rim, "wheel labels").geometry.attributes.position;
    const settings = { aero: 0, ratio: 0, tc: true, abs: true, screen: 0, seat: 5, mirror: false, stop: "" }, m = new Matrix4();
    const turn = k => { knobs.getMatrixAt(k, m); return Math.atan2(m.elements[1], m.elements[0]); };
    wheel.update({ ...quiet, settings });
    const [aero, tc, labels, uploads] = [turn(0), turn(2), ink.array.slice(), knobs.instanceMatrix.version];
    expect(aero).toBeCloseTo(0);
    wheel.update({ ...quiet, settings });
    expect(knobs.instanceMatrix.version).toBe(uploads); // nothing changed, nothing uploaded
    wheel.update({ ...quiet, settings: { ...settings, aero: 2, tc: false, screen: 1 } });
    expect(turn(0)).toBeCloseTo(1.1);
    expect(Math.sign(turn(2))).toBe(-Math.sign(tc));
    const moved = [...ink.array].filter((v, k) => v !== labels[k]).length;
    expect(moved).toBeGreaterThan(6); // the numbers on the left drum turned under their index
    expect(moved).toBeLessThanOrEqual(12);
    // Reverse, a stop, a question to the engineer; the thumb gets the row of the cap that is down
    const [reverse, radio, box] = [0, 2, 9], glow = caps.geometry.getAttribute("aGlow"), rest = depth(caps, box);
    expect(wheel.thumbRow(-1)).toBe(-1);
    wheel.update({ ...quiet, gear: 0, settings: { ...settings, stop: "hard" } });
    expect(glow.getX(reverse)).toBeGreaterThan(1);
    expect(glow.getX(box)).toBeGreaterThan(1);
    expect(wheel.thumbRow(-1)).toBe(3);
    for (const dt of [.1, .09]) wheel.update({ ...quiet, dt, gear: 0, settings: { ...settings, stop: "hard" } });
    expect(depth(caps, box)).toBeGreaterThan(rest + .001);
    wheel.tap("radio");
    expect(wheel.thumbRow(1)).toBe(0); // reverse is still down
    for (const dt of [.1, .1]) wheel.update({ ...quiet, dt, gear: 0, settings: { ...settings, stop: "hard" } });
    expect(wheel.thumbRow(1)).toBe(2);
    expect(depth(caps, radio)).toBeGreaterThan(rest + .001);
    wheel.tap("nothing of the kind");
    wheel.update({ ...quiet, gear: 0, boost: true, dt: .1, settings });
    expect(wheel.thumbRow(1)).toBe(1);
  });

  it("shows the tyres on the lamp columns and a yellow flag between them", () => {
    const { rim, wheel } = build(), lamps = named(rim, "flag lights"), c = new Color();
    wheel.tireLeds[0].emissive.setRGB(1, 0, 0);
    wheel.tireLeds[0].emissiveIntensity = 6;
    wheel.update(quiet);
    lamps.getColorAt(0, c);
    expect(c.r).toBeCloseTo(6);
    lamps.getColorAt(4, c);
    expect(Math.max(c.r, c.g, c.b)).toBeLessThan(.05);
    const version = lamps.instanceColor.version;
    wheel.update(quiet);
    expect(lamps.instanceColor.version).toBe(version); // nothing changed, nothing uploaded
    wheel.update({ ...quiet, yellowFlag: true, timeSec: .05 });
    lamps.getColorAt(4, c);
    expect(c.r).toBeGreaterThan(2);
    expect(c.b).toBeLessThan(.2);
  });

  it("shines on rubber and housings while the track is wet, and dries again", () => {
    const { rim, wheel } = build(), rubber = named(rim, "wheel grips").material, housing = named(rim, "wheel housings").material;
    wheel.update(quiet);
    const dry = [rubber.roughness, housing.roughness];
    wheel.update({ ...quiet, wet: true });
    expect(rubber.roughness).toBeLessThan(dry[0] * .7);
    expect(housing.roughness).toBeLessThan(dry[1] * .7);
    wheel.update(quiet);
    expect([rubber.roughness, housing.roughness]).toEqual(dry);
  });

  it("tells the hands where the grips are", () => {
    const { rim } = build(), box = new Box3().setFromObject(named(rim, "wheel grips"));
    expect(box.max.x).toBeCloseTo(WHEEL_GRIP.x + WHEEL_GRIP.halfWidth, 2);
    expect(WHEEL_GRIP.y).toBeLessThan(.045);
    expect(WHEEL_GRIP.y).toBeGreaterThan(-.05);
  });

  it("has caps of dull moulded plastic, each still in a colour of its own", () => {
    const { rim } = build(), caps = named(rim, "wheel buttons"), c = new Color(), hsl = { h: 0, s: 0, l: 0 }, seen = new Set();
    expect(caps.material.roughness).toBeGreaterThan(.4);
    for (let k = 0; k < 12; k++) {
      caps.getColorAt(k, c);
      c.getHSL(hsl);
      expect(hsl.s).toBeLessThan(.72); // no cap as loud as a sweet
      seen.add(c.getHexString());
    }
    expect(seen.size).toBeGreaterThanOrEqual(8); // green, white and pale blue come twice
  });
});
