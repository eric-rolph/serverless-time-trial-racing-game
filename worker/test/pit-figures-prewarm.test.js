import { expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { PitFigures } from "../public/js/pit-figures.js";

it("warms the pit crew color and shadow passes without drawing a visible triangle", () => {
  const figures = new PitFigures({ THREE });
  const { mesh } = figures;
  try {
    expect(mesh.visible).toBe(false);
    figures.setPrewarm(true);
    expect(mesh.visible).toBe(true);
    for (const prepare of [mesh.onBeforeRender, mesh.onBeforeShadow]) {
      mesh._multiDrawCount = 0;
      prepare();
      expect(mesh._multiDrawCount).toBe(1);
      expect(mesh._multiDrawStarts[0]).toBe(0);
      expect(mesh._multiDrawCounts[0]).toBe(3);
      expect(Array.from(mesh.geometry.index.array)).toEqual([0, 1, 2]);
      expect(mesh.geometry.attributes.position.array.every(x => x === 0)).toBe(true);
    }
    expect(figures.ready).toBe(false);
    expect(figures.top).toBe(0);
    figures.setPrewarm(false);
    mesh.onBeforeRender();
    expect(mesh._multiDrawCount).toBe(0);
    expect(mesh.visible).toBe(false);
  } finally { figures.dispose(); }
});

it("never draws the first three real indices when the pit is empty", () => {
  const figures = new PitFigures({ THREE });
  try {
    figures.parts = [];
    figures.ready = true;
    figures.setPrewarm(true);
    figures.mesh.onBeforeRender();
    expect(figures.mesh._multiDrawCount).toBe(0);
    figures.mesh.onBeforeShadow();
    expect(figures.mesh._multiDrawCount).toBe(0);
  } finally { figures.dispose(); }
});
