import { expect, test } from "vitest";
import { BoxGeometry, Group, Mesh } from "../public/vendor/three.module.js";
import { Crumple, skinNodeIndices } from "../public/js/crumple.js";

test("node indices keep all distinct references across the byte boundary", () => {
  for (const count of [256, 257, 300]) {
    const vertices = Math.ceil(count / 4);
    const indices = skinNodeIndices(vertices, count);
    const refs = Array.from({ length: vertices * 4 }, (_, i) => i % count);
    indices.set(refs);
    expect(Array.from(indices)).toEqual(refs);
    if (count === 256) expect(indices.byteLength).toBe(256);
  }
});

test("a panel keeps four bytes of node indices per vertex with the current lattice", () => {
  const group = new Group(), geo = new BoxGeometry(1.6, 1.5, 4.2);
  group.add(new Mesh(geo));
  const shell = new Crumple(group);
  const { nodeIdx } = shell.bind[0];
  // The corners reach both ends of the lattice, including indices above 127.
  expect(Math.min(...nodeIdx)).toBe(0);
  expect(Math.max(...nodeIdx)).toBe(shell.nodes.length - 1);
  expect(nodeIdx.byteLength).toBe(geo.attributes.position.count * 4);
});

test("each panel follows all four nodes while a fixed cockpit can still show strain", () => {
  const group = new Group(), geo = new BoxGeometry(1.6, 1.5, 4.2, 5, 5, 9);
  group.add(new Mesh(geo));
  const shell = new Crumple(group);
  const { position, aStrain } = geo.attributes;
  const { nodeIdx, weight, strainWeight, flake } = shell.bind[0];
  const rest = position.array.slice();
  expect(nodeIdx.length).toBe(position.count * 4);

  // Different motion and stress at every lattice point expose crossed axes,
  // repeated influences and using the motion mask for surface damage.
  for (const [i, n] of shell.nodes.entries()) {
    n.pos.x += .003 * (i % 19 - 8);
    n.pos.y -= .005 * (i % 7);
    n.pos.z += .002 * (i % 13 - 5);
    n.strain = (7 * i % 71) / 64;
  }
  shell.skin(true);

  const expected = rest.slice(), stress = new Float32Array(position.count);
  let fixed = 0, moved = 0;
  for (let i = 0; i < position.count; i++) {
    const delta = [0, 0, 0];
    let strain = 0;
    for (let j = 4 * i; j < 4 * i + 4; j++) {
      const n = shell.nodes[nodeIdx[j]];
      for (const [k, axis] of ["x", "y", "z"].entries()) {
        delta[k] += weight[j] * (n.pos[axis] - n.rest[axis]);
      }
      strain += strainWeight[j] * n.strain;
    }
    for (let k = 0; k < 3; k++) expected[3 * i + k] += delta[k];
    stress[i] = Math.min(1, strain) * flake[i];
    if (delta.some(x => x !== 0)) moved++;
    else if (stress[i] > 0) fixed++;
  }
  expect(fixed).toBeGreaterThan(0);
  expect(moved).toBeGreaterThan(0);
  expect(position.array).toEqual(expected);
  expect(aStrain.array).toEqual(stress);

  // A second movement can leave the separate strain channel unchanged.
  const version = aStrain.version;
  for (const n of shell.nodes) n.pos.y += .01;
  shell.skin(true);
  expect(position.array).not.toEqual(expected);
  expect(aStrain.version).toBe(version);
  expect(aStrain.array).toEqual(stress);
  shell.reset();
  expect(position.array).toEqual(rest);
  expect(aStrain.array.every(x => x === 0)).toBe(true);
});
