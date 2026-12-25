import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Vector3 } from "../public/vendor/three.module.js";
import { GLTFLoader } from "../public/vendor/GLTFLoader.js";
import { SHAPES, teamBend, teamZones } from "../public/js/car-shape.js";
import { buildCar } from "../public/js/car.js";
import { HUB_F, HUB_R, HUB_X } from "../public/js/car-size.js";
import { Crumple } from "../public/js/crumple.js";
import { LIVERY_ZONES, TEAM_LIVERIES } from "../public/js/liveries.js";

// Every team has its own body, bent from the shared one. Metres in the axes of the car.

const teams = TEAM_LIVERIES.map((t) => t.id), o = [0, 0, 0];
const span = (from, to, step) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);
/** All corners of the bodywork in car space, mesh by mesh. */
const corners = (car) => car.userData.bodyMeshes.map((m) => Float32Array.from(m.geometry.attributes.position.array));
const apart = (a, b) => a.reduce((most, p, k) => p.reduce((d, v, i) => Math.max(d, Math.abs(v - b[k][i])), most), 0);

describe("the bend of each team", () => {
  it("exists for every team and for nobody else", () => {
    expect(Object.keys(SHAPES).sort()).toEqual([...teams].sort());
    expect(teamBend("nobody")).toBeNull();
  });

  it.each(teams)("%s leaves the driver, the halo, the wheels and the moving rear flap alone", (id) => {
    const f = teamBend(id), still = (x, y, z) => { f(x, y, z, o); return Math.hypot(o[0] - x, o[1] - y, o[2] - z); };
    let most = 0;
    for (const s of [-1, 1]) {
      for (const x of span(0, 0.26, 0.05)) for (const y of span(0.2, 0.95, 0.05)) for (const z of span(-0.24, 1.0, 0.05)) most = Math.max(most, still(s * x, y, z));
      for (const x of span(HUB_X - 0.16, HUB_X + 0.16, 0.04)) for (const y of span(-0.3, 0.36, 0.06)) for (const z of [HUB_F, HUB_R]) for (const d of [-0.33, -0.15, 0, 0.15, 0.33]) most = Math.max(most, still(s * x, y, z + d));
      for (const x of span(0, 0.546, 0.03)) for (const y of span(0.589, 0.7, 0.02)) for (const z of span(-1.88, -1.72, 0.04)) most = Math.max(most, still(s * x, y, z));
    }
    expect(most).toBeLessThan(0.001);
  });

  it.each(teams)("%s is the same on both sides and has no step in it", (id) => {
    const f = teamBend(id), l = [0, 0, 0], e = 0.002;
    let uneven = 0, step = 0, where = "";
    for (const z of span(-2.05, 2.46, 0.07)) for (const x of span(0.003, 0.9, 0.031)) for (const y of span(-0.139, 0.87, 0.033)) {
      f(x, y, z, o); const [a, b, c] = o;
      f(-x, y, z, l); uneven = Math.max(uneven, Math.abs(a + l[0]), Math.abs(b - l[1]), Math.abs(c - l[2]));
      for (const [i, j, k] of [[e, 0, 0], [0, e, 0], [0, 0, e]]) { f(x + i, y + j, z + k, l); const d = Math.hypot(l[0] - a - i, l[1] - b - j, l[2] - c - k); if (d > step) { step = d; where = `${x.toFixed(3)} ${y.toFixed(3)} ${z.toFixed(3)}`; } }
    }
    expect(uneven).toBeLessThan(1e-9);
    expect(step, where).toBeLessThan(0.007); // over 2 mm
  });

  it("keeps the spine on or above the lowest line the rules allow", () => {
    for (const id of teams) for (const v of SHAPES[id].fin) expect(v).toBeGreaterThanOrEqual(0);
  });

  it("keeps each long name on the flank of its pod", () => {
    for (const id of teams) {
      const T = teamZones(id, LIVERY_ZONES).side.title;
      expect(T.cap).toBeGreaterThan(0.06);
      expect(T.cap).toBeLessThanOrEqual(LIVERY_ZONES.side.title.cap);
      expect(Math.abs(T.y - LIVERY_ZONES.side.title.y)).toBeLessThan(0.08);
    }
    expect(teamZones("nobody", LIVERY_ZONES)).toBe(LIVERY_ZONES);
  });
});

describe("the cars of the teams", () => {
  let body;
  beforeAll(async () => {
    const b = fs.readFileSync(fileURLToPath(new URL("../public/models/ar01_body.glb", import.meta.url)));
    body = { ar01Body: await new Promise((done, fail) => new GLTFLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), "", done, fail)) };
  }, 60_000);
  afterEach(() => vi.unstubAllGlobals());

  it("change on the player's car, and the way back gives the same points", () => {
    const car = buildCar(teams[0], 1, false, true, body), first = corners(car), seen = [first];
    for (const id of teams.slice(1)) {
      expect(car.userData.setShape(id)).toBe(true);
      const now = corners(car);
      for (const other of seen) expect(apart(now, other)).toBeGreaterThan(0.03); // no two alike
      seen.push(now);
    }
    expect(car.userData.setShape(teams[0])).toBe(true);
    expect(apart(corners(car), first)).toBe(0);
    expect(car.userData.setShape(teams[0])).toBe(false);
  }, 60_000);

  it("are dented and repaired as the team's own body", () => {
    const car = buildCar("valenza", 1, false, true, body), shell = new Crumple(car);
    shell.reset();
    car.userData.setShape("marlin");
    shell.rebase();
    const whole = corners(car);
    shell.applyPointImpact(new Vector3(0, 0.05, 2.3), new Vector3(0, 0, -1), 30, "concrete");
    for (let i = 0; i < 30; i++) shell.update(1 / 60);
    expect(apart(corners(car), whole)).toBeGreaterThan(0.01);
    shell.reset();
    expect(apart(corners(car), whole)).toBe(0);
  }, 60_000);

  it("are the same on a rival, and one rival's body does not change another's", () => {
    const points = (car) => { const all = []; car.updateMatrixWorld(true); car.traverse((m) => { if (m.isMesh && m.name === "AR-01 / rival body batch") all.push(Float32Array.from(m.geometry.attributes.position.array)); }); return all; };
    const a = buildCar("kronos", 1, true, false, body, { rival: true }), before = points(a), b = buildCar("marlin", 1, true, false, body, { rival: true }), again = buildCar("kronos", 1, true, false, body, { rival: true });
    expect(before.length).toBeGreaterThan(0);
    expect(apart(points(a), before)).toBe(0);
    expect(apart(points(again), before)).toBe(0);
    expect(apart(points(b), before)).toBeGreaterThan(0.05);
  }, 60_000);

  it("give the ghost the shape of the player's team", () => {
    const ghost = buildCar(0xbfd9ff, 0.35, true, false, body, { shape: "marlin" }), shell = ghost.getObjectByName("AR-01 / reference shell"), depth = ghost.getObjectByName("AR-01 / reference depth");
    const at = () => [Float32Array.from(shell.geometry.attributes.position.array)], marlin = at();
    expect(shell.geometry).toBe(depth.geometry);
    ghost.userData.setShape("solara");
    expect(shell.geometry).toBe(depth.geometry);
    expect(apart(at(), marlin)).toBeGreaterThan(0.05);
    ghost.userData.setShape("marlin");
    expect(apart(at(), marlin)).toBe(0);
  }, 60_000);
});
