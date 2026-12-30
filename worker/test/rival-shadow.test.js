import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { BufferGeometry, Float32BufferAttribute, Group, Scene, Vector2, Vector3 } from "../public/vendor/three.module.js";
import { HUB_F, HUB_R, HUB_X } from "../public/js/car-size.js";
import { carSkyShade, createContactPatch, SKY_SHEET } from "../public/js/presentation.js";
import { ribbonHeight } from "../public/js/track.js";

const marks = [];
beforeAll(() => {
  // Record the painted ellipse centres without a browser. Use the real
  // geometry and Three's texture transform to locate each one on the car.
  const ctx = {
    save() {}, restore() {}, fillRect() {},
    translate(x, y) { marks.push({ x, y }); },
    scale(w, h) { Object.assign(marks.at(-1), { w, h }); },
    createRadialGradient: () => ({ addColorStop() {} }),
  };
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ctx }) });
});
afterAll(() => vi.unstubAllGlobals());

it("puts the wide, shallow front-wing shadow ahead of the front tyres on both cars", () => {
  const scene = new Scene();
  const player = createContactPatch(scene), rival = createContactPatch(scene);
  expect(rival.mesh.geometry).toBe(player.mesh.geometry);
  const tex = player.mesh.material.map;
  expect(rival.mesh.material.map).toBe(tex);
  const { uv, position } = player.mesh.geometry.attributes;
  const pixelY = i => tex.transformUv(new Vector2().fromBufferAttribute(uv, i)).y * tex.image.height;
  const z = mark => position.getZ(0) + (position.getZ(2) - position.getZ(0)) *
    (mark.y - pixelY(0)) / (pixelY(2) - pixelY(0));
  const front = marks.find(m => m.w === 1.04 * 80 && m.h === .30 * 96);
  const rear = marks.find(m => m.w === .78 * 80 && m.h === .48 * 96);
  expect(z(front)).toBeCloseTo(2.22, 5); // middle of the front wing, which reaches from 1.90 to 2.54 m
  expect(z(rear)).toBeCloseTo(HUB_R - .22, 5);
});

it("samples both triangles across the lap seam without extending the crown off the ribbon", () => {
  const positions = [], indices = [];
  const spans = 12, rows = 3;
  for (let i = 0; i <= spans; i++) {
    const t = (i % spans) * 2 * Math.PI / spans;
    for (const r of [27, 30, 33]) {
      const height = .4 * Math.cos(t) + (r === 30 ? .005 : -.020);
      positions.push(r * Math.cos(t), height, r * Math.sin(t));
    }
    if (i === spans) continue;
    for (let row = 0; row < rows - 1; row++) {
      const a = i * rows + row, b = a + rows;
      indices.push(a, b, a+1, b, b+1, a+1);
    }
  }
  const ribbon = new BufferGeometry();
  ribbon.setAttribute("position", new Float32BufferAttribute(positions, 3));
  ribbon.setIndex(indices);
  const at = ribbonHeight(ribbon, spans, rows);
  for (const i of [0, 1, spans-1]) for (let face = 0; face < 4; face++) {
    const p = new Vector3();
    for (let j = 0; j < 3; j++) {
      const v = indices[i*12 + face*3 + j];
      p.add(new Vector3().fromArray(positions, v * 3).multiplyScalar((j+1) / 6));
    }
    expect(at(p.x, p.z, 0)).toBeCloseTo(p.y, 5);
  }
  expect(at(33.01, 0, 0)).toBeUndefined();
  expect(at(30, 0, 6)).toBeUndefined();
});

const contact = (node, x, z) => new Vector3(x, 0, z).applyQuaternion(node.quaternion).add(node.position);

it.each([0, .97, -2.1])("aligns both axles with the road at yaw %s while the chassis dives and leans", yaw => {
  const road = (x, z) => 8 + .063 * x - .11 * z;
  const scene = new Scene(), shell = new Group(), patch = createContactPatch(scene, road);
  shell.position.set(30, road(30, 20) + .30, 20);
  shell.rotation.set(.041, yaw, -.053, "YXZ");
  const pose = shell.matrix.compose(shell.position, shell.quaternion, shell.scale).clone();
  patch.followRival(shell, 0);
  const mesh = patch.mesh;
  expect(mesh.visible).toBe(true);
  expect(mesh.material.opacity).toBeCloseTo(1, 5);
  for (const x of [-HUB_X, HUB_X]) for (const z of [HUB_F, HUB_R]) {
    const p = contact(mesh, x, z);
    expect(p.y - road(p.x, p.z)).toBeGreaterThan(.003);
    expect(p.y - road(p.x, p.z)).toBeLessThan(.02);
  }
  const forward = new Vector3(0, 0, 1).applyQuaternion(mesh.quaternion);
  expect(Math.atan2(forward.x, forward.z)).toBeCloseTo(yaw, 3);
  shell.updateMatrix();
  expect(shell.matrix.elements).toEqual(pose.elements);
});

it("retains the height difference between diagonals as a bank changes", () => {
  const shell = new Group();
  shell.position.y = .30;
  const patch = createContactPatch(new Scene(), (x, z) => .03*x + .02*z - .005*x*z/(HUB_X * HUB_F));
  expect(patch.followRival(shell, 0).twist).toBeCloseTo(.005, 6);
  shell.rotation.y = Math.PI / 2;
  expect(patch.followRival(shell, 0).twist).toBeCloseTo(-.005, 6);
});

it("keeps a raised or hidden car from leaving a floating dark patch, including after slot reuse", () => {
  const shell = new Group(), patch = createContactPatch(new Scene(), () => 7);
  shell.position.set(-1, 7.82, 4);
  patch.followRival(shell, 0);
  expect(patch.mesh.position.y).toBeCloseTo(7.01, 2);
  expect(patch.mesh.material.opacity).toBeLessThan(.4);
  shell.position.y += 1;
  patch.followRival(shell, 0);
  expect(patch.mesh.visible).toBe(false);
  shell.position.set(-10, 7.30, 30);
  patch.followRival(shell, 1);
  expect(patch.mesh.visible).toBe(true);
  expect(patch.mesh.material.opacity).toBeCloseTo(.75, 4); // a wet road is as dark below a car as a dry one, or it floats
  expect(patch.mesh.position.distanceTo(shell.position)).toBeLessThan(.40);
  shell.visible = false;
  patch.followRival(shell, 0);
  expect(patch.mesh.visible).toBe(false);
  patch.followRival(null, 0);
  expect(patch.mesh.visible).toBe(false);
});

it("takes from the road the light of the sky that the car hides: all of it below the floor, little half a car away", () => {
  const { data, width, height } = carSkyShade().image;
  const at = (x, z) => data[Math.floor((z / SKY_SHEET[1] + .5) * height) * width + Math.floor((x / SKY_SHEET[0] + .5) * width)] / 255;
  expect(at(0, 0)).toBeGreaterThan(.9);
  expect(at(0, 2.2)).toBeGreaterThan(.7); // under the front wing
  expect(at(HUB_X, HUB_R)).toBeGreaterThan(.9); // a tyre stands here
  const beside = [1.05, 1.25, 1.45, 1.65].map(x => at(x, 0));
  for (let i = 1; i < beside.length; i++) expect(beside[i]).toBeLessThan(beside[i - 1]);
  expect(beside[0]).toBeGreaterThan(.12);
  expect(beside[3]).toBeLessThan(.1);
  for (let x = .05; x < 1.9; x += .1) for (let z = -3.55; z < 3.6; z += .3) expect(at(x, z)).toBe(at(-x, z));
  for (let i = 0; i < width; i++) expect(data[i]).toBeLessThan(12); // no edge where the sheet ends
});

it("keeps the shade of the player's own car on the drawn road, which lies above the one the kernel rolls on", () => {
  // In a corner the drawn asphalt stood up to 3 cm above the old place of the sheet and hid all of it
  const wheels = [[-HUB_X, HUB_F], [HUB_X, HUB_F], [-HUB_X, HUB_R], [HUB_X, HUB_R]].map(([x, z]) => ({ position: new Vector3(x, .33, z) }));
  const asked = [], drawn = (x, z, station) => { asked.push(station); return .05 + .002 * x; };
  const patch = createContactPatch(new Scene(), drawn, () => 7);
  patch(wheels, false, 0);
  expect(asked.every(s => s === 7)).toBe(true);
  for (const w of wheels) {
    const p = contact(patch.mesh, w.position.x, w.position.z), above = p.y - drawn(p.x, p.z);
    expect(above).toBeGreaterThan(.005);
    expect(above).toBeLessThan(.02);
  }
  // Low ground beside a kerb does not pull it down, a wall of ground does not lift it
  for (const height of [-.4, .5]) {
    const other = createContactPatch(new Scene(), () => height, () => 0);
    other(wheels, false, 0);
    expect(other.mesh.position.y).toBeCloseTo(.022, 5);
  }
});
