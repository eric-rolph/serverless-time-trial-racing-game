import { describe, expect, it } from "vitest";
import { Box3, Color, Group, Matrix4, MeshBasicMaterial, MeshStandardMaterial, Vector3 } from "../public/vendor/three.module.js";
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

  it("builds the paddles from short faces that follow their bend, and runs the grips out inside the plate", () => {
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
    // First and last ring of each grip lie within the thickness of the carbon plate
    const grips = named(rim, "wheel grips").geometry.attributes.position, ends = [0, grips.count / 2 - 1, grips.count / 2, grips.count - 1];
    for (const k of ends) {
      expect(grips.getZ(k)).toBeGreaterThan(WHEEL_GRIP.plateFront - .0005);
      expect(grips.getZ(k)).toBeLessThan(WHEEL_GRIP.plateFront + .0045);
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

  it("presses and lights the caps of functions in use and pulls the paddle that shifts", () => {
    const { rim, wheel } = build(), caps = named(rim, "wheel buttons"), glow = caps.geometry.getAttribute("aGlow");
    wheel.update(quiet);
    const boost = 1, pit = 6, wing = 7, rest = depth(caps, boost);
    expect(glow.getX(boost)).toBe(0);
    wheel.update({ ...quiet, boost: true, wing: true });
    expect(depth(caps, boost) - rest).toBeCloseTo(.0015, 5); // held down, away from the driver
    expect(depth(caps, wing) - depth(caps, pit)).toBeCloseTo(.0015, 5);
    expect(glow.getX(boost)).toBeGreaterThan(1);
    wheel.update(quiet);
    expect(depth(caps, boost)).toBeCloseTo(rest, 6);
    // The limiter latches: its cap dips once and stays lit
    wheel.update({ ...quiet, pitLimiter: true });
    wheel.update({ ...quiet, pitLimiter: true, dt: .08 });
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

  it("tells the hands where the grips are", () => {
    const { rim } = build(), box = new Box3().setFromObject(named(rim, "wheel grips"));
    expect(box.max.x).toBeCloseTo(WHEEL_GRIP.x + WHEEL_GRIP.halfWidth, 2);
    expect(WHEEL_GRIP.y).toBeLessThan(.045);
    expect(WHEEL_GRIP.y).toBeGreaterThan(-.05);
  });
});
