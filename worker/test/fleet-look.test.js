import { afterAll, describe, expect, it } from "vitest";
import { LOOK, chooseLook } from "../public/js/fleet-look.js";
import { VEHICLE_KINDS, setFleetLook, vehicleGeometry, vehicleSpec } from "../public/js/rescue-models.js";

/** Triangles that are letters, by the place of their middle. */
function letters(kind, where) {
  const g = vehicleGeometry(kind, { skinned: true }), P = g.attributes.position, F = g.attributes.aFleet, ix = g.index.array; let n = 0;
  for (let i = 0; i < ix.length; i += 3) if (F.getY(ix[i]) === 4) { const c = [0, 1, 2].map((k) => (P.array[ix[i] * 3 + k] + P.array[ix[i + 1] * 3 + k] + P.array[ix[i + 2] * 3 + k]) / 3); if (where(...c)) n++; }
  return n;
}
/** Mean colour of the lacquered triangles. */
function body(kind) {
  const g = vehicleGeometry(kind, { skinned: true }), S = g.attributes.aSurf, C = g.attributes.color, sum = [0, 0, 0]; let n = 0;
  for (let i = 0; i < S.count; i++) if (Math.abs(S.getW(i) - 0.5) < 0.1) { n++; for (let k = 0; k < 3; k++) sum[k] += C.getComponent(i, k); }
  return sum.map((v) => v / n);
}

describe("light bars", () => {
  it.each(["firePickup", "medicalCar", "ambulance", "rescueTruck", "craneFlatbed", "courseCar"])("%s: every lamp of the bar can be seen from the front, the back and the sides, and the lid is closed", (kind) => {
    const g = vehicleGeometry(kind, { skinned: true }), P = g.attributes.position, S = g.attributes.aSurf, ix = g.index.array, H = kind === "rescueTruck" ? 2.35 : vehicleSpec(kind).H - 0.16, ways = new Set(); let lid = 0, below = 0;
    for (let i = 0; i < ix.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => [P.getX(ix[i + k]), P.getY(ix[i + k]), P.getZ(ix[i + k])]); if (a[1] < H || kind === "rescueTruck" && (a[1] > 2.55 || a[2] < 1.1)) continue;
      const u = b.map((v, k) => v - a[k]), w = c.map((v, k) => v - a[k]), n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n) || 1;
      if (Math.round(S.getZ(ix[i]) * 255) >= 10) { if (n[2] / l > 0.9) ways.add("front"); if (n[2] / l < -0.9) ways.add("back"); if (n[0] / l > 0.35) ways.add("left"); if (n[0] / l < -0.35) ways.add("right"); }
      else if (Math.abs(a[0]) + Math.abs(b[0]) + Math.abs(c[0]) > 0.5 && l > 0.004) { if (n[1] / l > 0.95) lid++; else if (n[1] / l < -0.95) below++; }
    }
    expect([...ways].sort()).toEqual(["back", "front", "left", "right"]); expect(lid).toBeGreaterThan(3); expect(below).toBeLessThan(lid);
  });
});

describe("whose vehicles they are", () => {
  afterAll(() => setFleetLook("eifel", ""));

  it("keeps only letters the vehicles can carry, and never a name without end", () => {
    expect(chooseLook("alpine", "Überlingen  Höhe <b>7</b>").circuit).toBe("UBERLINGEN HOHE B7/B");
    expect(chooseLook("moab", "x".repeat(200)).circuit.length).toBeLessThanOrEqual(28);
    expect(chooseLook("nowhere", null)).toMatchObject({ place: "eifel", circuit: "" });
  });

  it("three places, three services", () => {
    const seen = ["eifel", "alpine", "moab"].map((p) => { setFleetLook(p, "RAVEN BLUFF"); return { service: LOOK.service, fire: body("firePickup"), crane: body("craneFlatbed"), dust: LOOK.dust.join() }; });
    expect(new Set(seen.map((s) => s.service)).size).toBe(3); expect(new Set(seen.map((s) => s.dust)).size).toBe(3);
    for (const k of ["fire", "crane"]) for (const [a, b] of [[0, 1], [1, 2], [0, 2]]) expect(Math.hypot(...seen[a][k].map((v, i) => v - seen[b][k][i])), k).toBeGreaterThan(0.1);
  });

  it("the name of the circuit fits on every vehicle, long or short, and a number can be read from the helicopter", () => {
    const side = (x) => Math.abs(x) > 0.62; setFleetLook("eifel", ""); const bare = Object.fromEntries(VEHICLE_KINDS.map((k) => [k, letters(k, side)]));
    for (const name of ["AS", "THE VERY LONG RACEWAY PARK"]) {
      setFleetLook("eifel", name);
      for (const kind of VEHICLE_KINDS) {
        const S = vehicleSpec(kind), g = vehicleGeometry(kind, { skinned: true }), box = g.boundingBox;
        expect(box.max.x - box.min.x).toBeLessThan(S.W + 0.75); expect(box.max.z - box.min.z).toBeLessThan(S.L + 0.7);
        if (kind !== "telehandler") expect(letters(kind, side)).toBeGreaterThan(bare[kind]);
      }
    }
    for (const kind of ["firePickup", "medicalCar", "ambulance", "rescueTruck", "courseCar"]) expect(letters(kind, (x, y) => y > vehicleSpec(kind).H * 0.80 && Math.abs(x) < 0.6), kind).toBeGreaterThan(3);
  });
});
