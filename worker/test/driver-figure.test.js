import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { DriverScene } from "../public/js/driver-scene.js";
import { AT, BONES, Mover, kit, readFigure, withGloves } from "../public/js/driver-figure.js";
import { FIGURE } from "../public/js/driver-figure-mesh.js";

// The figure itself: its shape, its joints and the way it walks.

const V = (...a) => Float64Array.from(a), dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), DT = 1 / 60;
const stand = () => { const m = new Mover(); m.ground = () => 0; m.reset(3); m.place(0, 0, 0); return m; };

describe("the shape", () => {
  const g = readFigure();
  it("is a full person within its budget", () => { const tris = g.index.length / 3; expect(tris).toBeGreaterThan(6000); expect(tris).toBeLessThan(14000); });
  it("has clean corners: finite, weighted to real bones, weights that add up", () => {
    const n = g.position.length / 3; let lo = 9, hi = -9; for (const v of g.position) expect(Number.isFinite(v)).toBe(true); for (let i = 1; i < g.position.length; i += 3) { lo = Math.min(lo, g.position[i]); hi = Math.max(hi, g.position[i]); } expect(hi - lo).toBeGreaterThan(1.6); expect(hi - lo).toBeLessThan(2.1);
    const bones = Object.keys(BONES).length; for (let i = 0; i < n; i++) { let w = 0; for (let k = 0; k < 4; k++) { w += g.skinWeight[i * 4 + k]; if (g.skinIndex[i * 4 + k] >= bones) throw new Error(`corner ${i}: no such bone`); } if (Math.abs(w - 1) > 0.02) throw new Error(`corner ${i}: ${w}`); } for (const i of g.index) if (i >= n) throw new Error("corner missing");
  });
  it("comes with its plan", () => expect(FIGURE).toBeTruthy());
  it("has its gloves a second time, to hold in the hand, and is still within its budget", () => {
    const h = withGloves(g), n = g.look.length / 2, count = {}; expect(h.index.length / 3).toBeLessThan(14000); expect(h.position.length).toBe(h.normal.length); expect(h.skinIndex.length).toBe(h.look.length * 2);
    for (let i = n; i < h.look.length / 2; i++) { const b = h.skinIndex[i * 4]; count[b] = (count[b] ?? 0) + 1; expect(h.skinWeight[i * 4]).toBe(1); expect(h.position[i * 3]).toBeLessThan(0.012); expect(h.position[i * 3]).toBeGreaterThan(-0.32); } // the finger tips are the origin
    expect(Object.keys(count).map(Number).sort((a, b) => a - b)).toEqual([BONES.gloveL, BONES.gloveR]); for (const i of h.index) if (i >= h.look.length / 2) throw new Error("corner missing");
  });
  it("has a head surround of small faces: none stretches across the part", () => {
    let faces = 0, far = 0; const at = (i, d) => g.position[i * 3 + d]; for (let t = 0; t < g.index.length; t += 3) { const c = [g.index[t], g.index[t + 1], g.index[t + 2]]; if (g.skinIndex[c[0] * 4] !== BONES.headrest) continue; faces++;
      const m = [0, 1, 2].map((d) => (at(c[0], d) + at(c[1], d) + at(c[2], d)) / 3); far = Math.max(far, Math.min(...c.map((i) => Math.hypot(at(i, 0) - m[0], at(i, 1) - m[1], at(i, 2) - m[2])))); }
    expect(faces).toBeGreaterThan(200); expect(far).toBeLessThan(0.07);
  });
});

describe("the joints", () => {
  it("puts hands where they are sent, within reach, and keeps every bone its length", () => {
    const m = stand(), b = m.body, len = {}; const bones = (i) => { const l = b.limbs[i]; return [dist(l.shoulder, l.elbow), dist(l.elbow, l.wrist), dist(l.hip, l.kneeAt), dist(l.kneeAt, l.ankle)]; }; len[0] = bones(0); len[1] = bones(1);
    for (const [x, y, z] of [[0.3, 1.2, 0.4], [0.1, 1.0, 0.35], [0.5, 1.5, 0.1], [0.25, 0.9, 0.3], [0.05, 1.4, 0.3]]) for (const i of [0, 1]) { const s = i ? -1 : 1; m.hand(i, AT.WORLD, V(s * x, y, z), V(0, 0.2, 1), V(0, -1, 0.2), 0.3); for (let k = 0; k < 40; k++) m.update(DT); expect(dist(b.limbs[i].palm, V(s * x, y, z)), `${x} ${y} ${z}`).toBeLessThan(0.03); bones(i).forEach((v, k) => expect(Math.abs(v - len[i][k])).toBeLessThan(1e-3)); }
  });
  it("bends knees forward and never the wrong way", () => { const m = stand(); for (const h of [0.9, 0.7, 0.5, 0.35]) { for (let i = 0; i < 2; i++) { const g = m.gait[i]; m.foot(i, AT.WORLD, [g.x, 0, g.z], g.yaw, 0.2); } m.pelvis(AT.WORLD, [0, h, -0.1], 0, 0.3, 0, 0.4); for (let k = 0; k < 40; k++) m.update(DT); for (const l of m.body.limbs) { const z = (l.hip[2] + l.ankle[2]) / 2; expect(l.kneeAt[2]).toBeGreaterThan(z + 0.05); expect(l.legShort).toBeLessThan(0.01); } } });
  it("turns the head as far as a neck goes, not further", () => { const m = stand(); m.lookAt(AT.WORLD, 0.2, 1.6, -5, 8); for (let k = 0; k < 90; k++) m.update(DT); expect(Math.abs(m.look.yaw)).toBeLessThan(1.3); });
});

describe("walking", () => {
  const walk = (v, secs = 6, turnAt = 0) => {
    const m = stand(); let slide = 0, short = 0, air = 0, float = 0; const last = [null, null];
    for (let t = 0; t < secs + 1.5; t += DT) { const on = t > 0.3 && t < secs ? v : 0, y = turnAt && t > 2 ? turnAt : 0; m.walk(DT, Math.sin(m.yaw) * on, Math.cos(m.yaw) * on, y); m.update(DT); for (let i = 0; i < 2; i++) { const g = m.gait[i], l = m.body.limbs[i], toe = m.body.pos[i ? BONES.toeR : BONES.toeL]; if (g.u >= 1) short = Math.max(short, l.legShort); else air = Math.max(air, l.legShort); if (g.u >= 1 && g.pitch >= 0) { const p = [toe[0], toe[2]]; if (last[i]) { last[i].sum = Math.hypot(p[0] - last[i].at[0], p[1] - last[i].at[1]); slide = Math.max(slide, last[i].sum); } else last[i] = { at: p, sum: 0 }; float = Math.max(float, Math.abs(g.y)); } else last[i] = null; } }
    return { m, slide, short, air, float };
  };
  for (const v of [0.8, 1.35, 1.75, 3.3]) it(`does not slide at ${v} m/s`, () => { const r = walk(v); expect(r.slide).toBeLessThan(0.02); expect(r.short).toBeLessThan(0.015); expect(r.air).toBeLessThan(0.05); expect(r.float).toBeLessThan(1e-6); expect(r.m.z).toBeGreaterThan(v * 4.5); expect(r.m.steps).toBeGreaterThan(5); });
  it("keeps one foot down at a walk", () => { const m = stand(); for (let t = 0; t < 5; t += DT) { m.walk(DT, 0, 1.5, 0); m.update(DT); expect(m.gait[0].u < 1 && m.gait[1].u < 1).toBe(false); } });
  it("turns on the spot with small steps, the feet never far behind the hips", () => { const m = stand(); let twist = 0; for (let t = 0; t < 4; t += DT) { m.walk(DT, 0, 0, 2.5); m.update(DT); for (const g of m.gait) twist = Math.max(twist, Math.abs(Math.atan2(Math.sin(g.yaw - m.yaw), Math.cos(g.yaw - m.yaw)))); } expect(Math.abs(m.yaw - 2.5)).toBeLessThan(0.1); expect(m.steps).toBeGreaterThan(2); expect(twist).toBeLessThan(1.15); expect(Math.hypot(m.x, m.z)).toBeLessThan(0.02); });
});

it("needs nothing of three to think, and three has what the drawing needs", () => { expect(typeof kit.reach === "function" || typeof kit.mix === "function").toBe(true); expect(THREE.SkinnedMesh).toBeTruthy(); });
it("keeps the sleeves together as the driver climbs over the halo and braces", () => {
  // Read actual skinned vertices throughout the exit. Skip sub-centimetre
  // details whose edge ratios are dominated by small folds in the suit.
  const d = new DriverScene({ THREE, scene: new THREE.Scene(), seed: 5, doc: null }).prepare();
  const mesh = d.figures[0].mesh, { position, skinWeight, skinIndex } = mesh.geometry.attributes;
  const index = mesh.geometry.index.array;
  const sleeve = (i) => {
    for (let j = 0; j < 3; j++) {
      const b = skinIndex.array[4 * i + j];
      if ((b === BONES.upperL || b === BONES.upperR) && skinWeight.array[4 * i + j]) return true;
    }
    return false;
  };
  const edges = [], point = new Map();
  for (let k = 0; k < index.length; k++) {
    const i = index[k], j = index[k % 3 === 2 ? k - 2 : k + 1];
    if (!sleeve(i) && !sleeve(j)) continue;
    const a = new THREE.Vector3().fromBufferAttribute(position, i);
    const b = new THREE.Vector3().fromBufferAttribute(position, j);
    const len = a.distanceTo(b);
    if (len < .01) continue;
    edges.push([i, j, len]);
    point.set(i, a);
    point.set(j, b);
  }
  d.begin(0, { pos: { x: 0, y: .3, z: 0 }, quat: { x: 0, y: 0, z: 0, w: 1 }, severity: 1, seed: 1 });
  const phases = new Set();
  let peak = 0;
  for (let k = 0; k < 35 * 30; k++) {
    d.update(1 / 30, null, null);
    if (k % 4 || !mesh.visible) continue;
    phases.add(d.actors[0].st.phase);
    for (const [i, p] of point) mesh.getVertexPosition(i, p);
    for (const [i, j, len] of edges) peak = Math.max(peak, point.get(i).distanceTo(point.get(j)) / len);
  }
  d.dispose();
  expect(phases.has("over the halo")).toBe(true);
  expect(phases.has("holds on to the car")).toBe(true);
  expect(peak).toBeLessThan(2.5);
});
it("puts two figures in the picture and takes everything out again", () => {
  const scene = new THREE.Scene(), D = new DriverScene({ THREE, scene, seed: 1, doc: null }).prepare(); expect(scene.children.length).toBe(2);
  D.setPrewarm(true); expect(D.figures.every((f) => f.mesh.visible)).toBe(true); D.setPrewarm(false); expect(D.figures.some((f) => f.mesh.visible)).toBe(false);
  D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: { x: 0, y: 0, z: 0, w: 1 }, severity: 0.4, seed: 1 }); for (let i = 0; i < 60; i++) D.update(1 / 60, null, null);
  expect(D.figures[0].mesh.visible).toBe(true); D.dispose(); expect(scene.children.length).toBe(0); D.update(1 / 60, null, null); D.dispose(); expect(D.figures.length).toBe(0);
});
it("is gone from the picture when the car drives on after a knock, not left hanging over the road", () => {
  const scene = new THREE.Scene(), D = new DriverScene({ THREE, scene, seed: 3, doc: null }).prepare(), car = new THREE.Group(), empty = []; car.userData.setEmptySeatShowcase = (e) => empty.push(e); scene.add(car);
  const ctx = { carPos: car.position, carQuat: car.quaternion, carVel: new THREE.Vector3(0, 0, 40), racing: true, rivals: null, camPos: null }; let seen = 0;
  for (let t = 0; t < 10; t += 1 / 60) { if (t > 2 && t < 2.1) ctx.carVel.z -= 13 / 6; car.position.z += ctx.carVel.z / 60; car.updateMatrixWorld(true); D.update(1 / 60, ctx, null); seen += D.figures.some((f) => f.mesh.visible); }
  expect(seen).toBeGreaterThan(30); expect(D.actors.some((a) => a.on)).toBe(false); expect(D.figures.map((f) => f.mesh.visible)).toEqual(D.figures.map(() => false)); expect(empty).toEqual([true, false]); D.dispose();
});
it("has no triangle that joins two kinds of cloth: the seam would show every kind in between", () => {
  const D = new DriverScene({ THREE, scene: new THREE.Scene(), seed: 1, doc: null }).prepare(), g = D.figures[0].mesh.geometry, L = g.attributes.aLook, I = g.index; let mixed = 0;
  for (let i = 0; i < I.count; i += 3) mixed += L.getX(I.getX(i)) !== L.getX(I.getX(i + 1)) || L.getX(I.getX(i)) !== L.getX(I.getX(i + 2)); expect(mixed).toBe(0); D.dispose();
});
it("takes the car's own wheel out of shot with the helper and restores it on either restart", () => {
  const scene = new THREE.Scene(), D = new DriverScene({ THREE, scene, seed: 1, doc: null }).prepare();
  const car = new THREE.Group(), wheel = new THREE.Group();
  wheel.name = "AR-01 / virtual wheel";
  wheel.position.set(0, 0.365, 0.46);
  wheel.rotation.x = 0.32;
  const p = wheel.position.clone(), q = wheel.quaternion.clone();
  car.add(wheel);
  scene.add(car);
  scene.updateMatrixWorld();
  for (const out of [true, false]) {
    D.begin(0, { pos: car.position, quat: car.quaternion, model: car, severity: 0.2, seed: 1 });
    const a = D.actors[0];
    expect(a.ownWheel.w).toBe(wheel);
    a.m.props.wheel.on = true;
    a.draw();
    expect(wheel.visible).toBe(true);
    a.m.props.wheel.on = false;
    a.st.out = out;
    a.draw();
    expect(wheel.visible).toBe(false);
    if (out) a.end();
    D.reset();
    expect(wheel.visible).toBe(true);
    expect(wheel.position.equals(p)).toBe(true);
    expect(wheel.quaternion.equals(q)).toBe(true);
  }
  D.dispose();
});

it("draws whoever sits in a car where the car is drawn, also when it is moved after the pose was made", () => {
  const scene = new THREE.Scene(), D = new DriverScene({ THREE, scene, seed: 1, doc: null }).prepare(), car = new THREE.Group(); car.userData.setEmptySeatShowcase = () => {}; scene.add(car);
  const place = (x, yaw) => { car.position.set(x, 0.3, 0); car.rotation.set(0, yaw, 0); car.updateMatrixWorld(true); };
  place(5, 0); D.begin(0, { pos: { x: 5, y: 0.3, z: 0 }, quat: { x: 0, y: 0, z: 0, w: 1 }, model: car, severity: 0.4, seed: 1 }); D.update(1 / 60, null, null);
  const mesh = D.figures[0].mesh, hips = () => { mesh.onBeforeRender(); return car.worldToLocal(new THREE.Vector3().setFromMatrixPosition(mesh.skeleton.bones[BONES.pelvis].matrixWorld).applyMatrix4(mesh.matrixWorld)); };
  const seat = hips(); place(5.4, 0.2); expect(hips().distanceTo(seat)).toBeLessThan(1e-6); // the game moves the car after the drivers have been stepped
  place(5, 0); for (let i = 0; i < 60 * 60 && !D.state(0).out; i++) D.update(1 / 60, null, null); expect(D.state(0).out).toBe(true);
  D.update(1 / 60, null, null); place(9, 1); mesh.onBeforeRender(); expect(mesh.matrixWorld.equals(new THREE.Matrix4())).toBe(true); // and on his own feet he stays where he is
  D.dispose();
});
it("keeps to the seat of a car that drives on at speed", () => {
  const scene = new THREE.Scene(), D = new DriverScene({ THREE, scene, seed: 1, doc: null }).prepare(), car = new THREE.Group(); car.userData.setEmptySeatShowcase = () => {}; car.position.y = 0.3; scene.add(car); scene.updateMatrixWorld();
  D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: { x: 0, y: 0, z: 0, w: 1 }, model: car, severity: 0.2, seed: 1 }); const mesh = D.figures[0].mesh, from = mesh.geometry.attributes.position; let first = null, off = 0;
  for (let i = 0; i < 40; i++) { // as in the game: the drivers are stepped, the cars are put in place, the picture is drawn
    D.update(1 / 60, null, null); car.position.z += 60 / 60; scene.updateMatrixWorld(); mesh.onBeforeRender();
    const v = car.worldToLocal(mesh.applyBoneTransform(0, new THREE.Vector3().fromBufferAttribute(from, 0)).applyMatrix4(mesh.matrixWorld)); first ??= v.clone(); off = Math.max(off, v.distanceTo(first));
  }
  expect(D.state(0).out).toBe(false); expect(first.length()).toBeLessThan(1.5); expect(off).toBeLessThan(0.3); D.dispose();
});
it("is not seen from within by the cockpit camera that stays in the seat when he climbs out", () => {
  const scene = new THREE.Scene(), D = new DriverScene({ THREE, scene, seed: 1, doc: null }).prepare(), camPos = new THREE.Vector3(0, 0.3 + 0.579, -0.073), C = new Float64Array(16 * 7), p = new THREE.Vector3(), line = new THREE.Line3();
  D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: { x: 0, y: 0, z: 0, w: 1 }, severity: 0.4, seed: 1, byPlayer: true }); const mesh = D.figures[0].mesh, a = D.actors[0]; let hidden = 0, seated = 0, near = 9, turns = 0, was = true;
  for (let i = 0; i < 60 * 40 && !D.state(0).out; i++) {
    D.update(1 / 60, { camPos }, null); if (D._inside(a)) { seated++; expect(mesh.visible).toBe(true); continue; } // in the seat only the head is left out
    turns += mesh.visible !== was; was = mesh.visible; if (!mesh.visible) { hidden++; continue; }
    for (let k = 0; k < D.capsules(0, C); k++) { line.start.fromArray(C, k * 7); line.end.fromArray(C, k * 7 + 3); const d = line.distanceSq() > 0 ? line.closestPointToPoint(camPos, true, p).distanceTo(camPos) : line.start.distanceTo(camPos); near = Math.min(near, d - C[k * 7 + 6]); }
  }
  expect(seated).toBeGreaterThan(300); expect(hidden).toBeGreaterThan(30); expect(near).toBeGreaterThan(0.1); expect(turns).toBeLessThan(4); expect(mesh.visible).toBe(true);
  camPos.set(4, 2, 4); D.reset(); D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: { x: 0, y: 0, z: 0, w: 1 }, severity: 0.4, seed: 1 }); for (let i = 0; i < 60 * 20; i++) { D.update(1 / 60, { camPos }, null); expect(mesh.visible).toBe(true); } // and from outside he never blinks
  D.dispose();
});
it("does not stop when he changes his mind: a hand goes on from where it is, as fast as it goes", () => {
  const m = stand(), h = m.hands[0], at = []; for (let i = 0; i < 60; i++) m.update(DT);
  m.hand(0, AT.WORLD, [0.6, 1.5, 0.5], [0, 1, 0], [0, 0, 1], 0.8); // to the front and up ...
  for (let i = 0; i < 90; i++) { if (i === 24) m.hand(0, AT.WORLD, [0.6, 1.1, 0.9], [0, 1, 0], [0, 0, 1], 0.7); m.update(DT); at.push([...h.wp]); } // ... and on the way somewhere else
  const speed = at.slice(1).map((p, i) => dist(p, at[i]) / DT), before = speed[22];
  expect(before).toBeGreaterThan(0.5); for (let i = 23; i < 28; i++) expect(speed[i], `picture ${i}`).toBeGreaterThan(0.45 * before);
  expect(dist(at.at(-1), [0.6, 1.1, 0.9])).toBeLessThan(0.01);
});
it("lets the back follow the hips: behind when they set off, on ahead when they stop", () => {
  const m = stand(); for (let i = 0; i < 60; i++) m.update(DT); const rest = m.sLean.x; let back = 0, front = 0;
  for (let i = 0; i < 180; i++) { m.x = 0; const u = Math.min(1, i / 60); m._follow(DT, [0, 0.95, 0.9 * u * u * (3 - 2 * u)]); m.sLean.step(DT); back = Math.min(back, m.sLean.x - rest); front = Math.max(front, m.sLean.x - rest); }
  expect(back).toBeLessThan(-0.01); expect(front).toBeGreaterThan(0.01); expect(Math.abs(m.sLean.x)).toBeLessThan(0.02); expect(front).toBeLessThan(0.2);
});
