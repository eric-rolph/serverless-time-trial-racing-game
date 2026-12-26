import { describe, expect, it } from "vitest";
import { BoxGeometry, DoubleSide, Mesh, MeshBasicMaterial } from "../public/vendor/three.module.js";
import { batchPanelShadows } from "../public/js/panel-shadows.js";

function fixture() {
  const geometry = new BoxGeometry(2, 1, 1);
  const materials = geometry.groups.map((g, i) => new MeshBasicMaterial({ color: i }));
  const mesh = new Mesh(geometry, materials);
  mesh.castShadow = true;
  const car = { userData: { bodyMeshes: [mesh] } };
  const lights = [{}], scene = {}, camera = {};
  let inspect = () => mesh.material;
  const shadowMap = { enabled: true, autoUpdate: true, render(l, s, c) {
    expect(this).toBe(shadowMap);
    expect([l, s, c]).toEqual([lights, scene, camera]);
    return inspect();
  }};
  const renderer = { shadowMap };
  batchPanelShadows(renderer, car);
  const render = () => shadowMap.render(lights, scene, camera);
  return { car, renderer, mesh, materials, geometry, render, during(fn) { inspect = fn; } };
}

describe("the car body in shadow passes", () => {
  it("draws contiguous triangles once, preserving indexed geometry and restoring paint", () => {
    const { render, mesh, materials, geometry, car, renderer } = fixture();
    const saved = renderer.shadowMap.render;
    batchPanelShadows(renderer, car);
    expect(renderer.shadowMap.render).toBe(saved);
    expect(render()).toBe(materials[0]);
    expect(mesh.material).toBe(materials);
    expect(mesh.geometry).toBe(geometry);
    // A later paint change must use the new material array.
    const another = [...materials].reverse();
    mesh.material = another;
    expect(render()).toBe(another[0]);
    expect(mesh.material).toBe(another);
  });

  it("restores the exact array even if the shadow pass throws", () => {
    const { render, mesh, materials, during } = fixture();
    during(() => {
      expect(mesh.material).toBe(materials[0]);
      throw new Error("interrupted shadow pass");
    });
    expect(render).toThrow("interrupted shadow pass");
    expect(mesh.material).toBe(materials);
    during(() => mesh.material);
    expect(render()).toBe(materials[0]);
  });

  it.each([
    ["invisible group", f => { f.materials[2].visible = false; }],
    ["different winding", f => { f.materials[1].side = DoubleSide; }],
    ["shadow side override", f => { f.materials[3].shadowSide = DoubleSide; }],
    ["cutout", f => { f.materials[4].alphaTest = 0.5; }],
    ["glass", f => { f.materials[5].transparent = true; }],
    ["displaced panel", f => { f.materials[0].displacementMap = {}; }],
    ["custom depth", f => { f.mesh.customDepthMaterial = {}; }],
    ["shadow callback", f => { f.mesh.onBeforeShadow = () => {}; }],
    ["partial draw", f => { f.geometry.setDrawRange(0, 3); }],
    ["gap", f => { f.geometry.groups[1].start += 3; }],
    ["unassigned tail", f => { f.geometry.groups.pop(); }],
    ["hidden panel", f => { f.mesh.visible = false; }],
  ])("keeps the original groups for %s", (_, change) => {
    const f = fixture();
    expect(f.render()).toBe(f.materials[0]);
    change(f);
    expect(f.render()).toBe(f.materials);
    expect(f.mesh.material).toBe(f.materials);
  });
});
