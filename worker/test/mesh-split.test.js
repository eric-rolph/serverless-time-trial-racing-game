import { describe, expect, it } from "vitest";
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from "../public/vendor/three.module.js";
import { splitByMaterial } from "../public/js/mesh-split.js";

const steel = new MeshStandardMaterial(), sign = new MeshStandardMaterial();
const box = (name = "") => { const m = new Mesh(new BoxGeometry(2, 1, 1), [steel, steel, steel, steel, sign, sign]); m.name = name; m.position.x = 3; m.scale.y = 2; m.castShadow = true; m.layers.enable(28); return m; };

describe("meshes with a list of materials", () => {
  it("become one mesh per material with the same corners in the same place", () => {
    const g = new Group(); g.add(box());
    expect(splitByMaterial(g)).toBe(1);
    expect(g.children.map((m) => [m.material === steel, m.geometry.index.count, m.position.x, m.scale.y, m.castShadow, m.layers.isEnabled(28)])).toEqual([[true, 24, 3, 2, true, true], [false, 12, 3, 2, true, true]]);
    expect(g.children.reduce((n, m) => n + m.geometry.index.count, 0)).toBe(36);
  });

  it("leaves named meshes and moving groups alone", () => {
    const g = new Group(), moving = new Group(); moving.userData.dynamicTransform = true; moving.add(box()); g.add(box("board"), moving);
    expect(splitByMaterial(g)).toBe(0);
  });
});
