import { expect, it } from "vitest";
import { DriverScene } from "../public/js/driver-scene.js";
import { BONES } from "../public/js/driver-figure.js";

function standing(scene, slot, z = 0) {
  scene.begin(slot, {
    carIndex: slot + 1, condition: "ok",
    pos: { x: slot ? 8 : -7, y: 0.3, z: -5 }, quat: { x: 0, y: 0, z: 0, w: 1 },
  });
  const a = scene.actors[slot];
  a.it = null;
  a.m.anchor.to(0, 0);
  a.m.place(0, z, 0);
  Object.assign(a.st, { seated: false, out: true, clearOfCar: true, x: 0, z });
  return a;
}

const person = (x, z) => ({ id: 7, on: true, still: true, x, z });

// GP 41. The hips could steer clear while the next toe still
// advanced through the medic's boot. Check the foot in world space.
it.each([24, 30, 60, 90, 120])("leaves room to stop on the last stride at %i Hz", (hz) => {
  const scene = new DriverScene({ seed: 6 });
  const a = standing(scene, 0), m = a.m, medic = person(0.06, 2);
  scene.lastSpace = { bodies: [medic] };
  let closest = Infinity;
  for (let i = 0; i < 3 * hz; ++i) {
    const v = [0, 1.5];
    a.brakeForFeet(v);
    m.walk(1 / hz, v[0], v[1], 0);
    a.giveRoom(1 / hz);
    m.update(1 / hz);
    for (const toe of [BONES.toeL, BONES.toeR]) closest = Math.min(closest, medic.z - m.body.pos[toe][2]);
  }
  expect(closest).toBeGreaterThan(0.33);
  expect(m.speed).toBe(0);
  expect(m.z).toBeGreaterThan(1.35);
  const away = [0, -1.5];
  a.brakeForFeet(away);
  expect(away).toEqual([0, -1.5]);
});

it("shortens the incoming footfall without sliding a planted or landing shoe", () => {
  const scene = new DriverScene({ seed: 6 }), a = standing(scene, 0);
  const g = a.m.gait[0], planted = a.m.gait[1];
  scene.lastSpace = { bodies: [person(0, 0.55)] };
  Object.assign(g, { u: 0.47, tx: 0.1, tz: 0.29 });
  Object.assign(planted, { u: 1, tx: -0.1, tz: 0.17 });
  const before = [g.x, g.z, planted.x, planted.z, planted.tx, planted.tz];
  a.giveRoom(1 / 60);
  expect(g.tz).toBeLessThan(0.29);
  expect(g.tz).toBeGreaterThan(0.27);
  const landing = g.tz;
  g.u = 0.94;
  a.giveRoom(1 / 60);
  expect(g.tz).toBe(landing);
  expect([g.x, g.z, planted.x, planted.z, planted.tx, planted.tz]).toEqual(before);
});

// GP 77. Check the shoulder itself. Turning the wrong way may look
// clear to an arm capsule while the passing sleeve still crosses a hand.
it.each([-1, 1])("draws the near shoulder clear on side %i and unwinds", (side) => {
  const shoulder = (near) => {
    const scene = new DriverScene({ seed: 6 }), a = standing(scene, 0);
    const b = person(side * 0.65, 0.64), m = a.m;
    scene.lastSpace = { bodies: near ? [b] : [] };
    for (let i = 0; i < 30; ++i) {
      m.walk(1 / 60, 0, 1.6, 0);
      a.giveRoom(1 / 60);
      m.update(1 / 60);
    }
    const x = m.body.pos[side < 0 ? BONES.upperR : BONES.upperL][0];
    b.on = false;
    for (let i = 0; i < 32; ++i) {
      a.giveRoom(1 / 60);
      m.update(1 / 60);
    }
    expect(m.side.v).toBeCloseTo(0);
    expect(m.twist.v).toBeCloseTo(0);
    return x * side;
  };
  expect(shoulder(false) - shoulder(true)).toBeGreaterThan(0.05);
});

it("keeps the grip and finishes removing both gloves after a passer goes by", () => {
  const scene = new DriverScene({ seed: 6 }), a = standing(scene, 0), b = standing(scene, 1, 1);
  const initial = a.m.lean.b;
  b.m.speed = 1.2;
  a.it = a.gloves();
  let delay = 0;
  for (let i = 0; i < 240; ++i) {
    if (i === 44) b.m.z = b.st.z = 1.32;
    if (i === 63) b.m.z = b.st.z = -0.5;
    if (i === 154) b.m.z = b.st.z = 0.78;
    delay -= 1 / 60;
    if (a.it && delay <= 0) {
      const task = a.it.next();
      delay += task.value || 0;
      if (task.done) a.it = null;
    }
    if (a.loosening) a.drawBack();
    a.m.update(1 / 60);
    if (i === 50) expect(a.m.lean.v).toBeLessThan(-0.12);
    if (i === 110) expect(a.m.lean.v).toBeCloseTo(initial);
  }
  expect(a.m.bare).toEqual([1, 1]);
  expect(a.m.lean.v).toBeCloseTo(initial);
  expect(a.tucking).toBe(false);
  expect(a.it).toBeNull();
});

it("releases the brake when a helper leaves and ignores a new helper while stopped", () => {
  const scene = new DriverScene({ seed: 6 }), a = standing(scene, 0);
  const b = person(0, 0.6);
  scene.lastSpace = { bodies: [b] };
  const stride = () => {
    const v = [0, 1.4];
    a.brakeForFeet(v);
    return v[1];
  };
  a.m.speed = 1.4;
  expect(stride()).toBe(0);
  a.m.speed = 0;
  a.giveRoom(1 / 60);
  expect(stride()).toBe(0);
  b.on = false;
  a.giveRoom(1 / 60);
  b.on = true;
  expect(stride()).toBe(1.4);
  b.id += 1;
  expect(stride()).toBe(1.4);
});

it("leaves moving people and broad working poses to the existing route planner", () => {
  const scene = new DriverScene({ seed: 6 }), a = standing(scene, 0);
  scene.lastSpace = { bodies: [
    { ...person(0, 0.6), still: false },
    { ...person(0, 0.7), id: 8, f: 0.5 },
    { ...person(0, 0.65), id: 9, w: 0.6 },
  ] };
  a.m.speed = 1.5;
  const stride = [0, 1.5];
  a.brakeForFeet(stride);
  expect(stride).toEqual([0, 1.5]);
});

it("starts the next incident with a neutral stance after an interrupted crossing", () => {
  const scene = new DriverScene({ seed: 6 }), a = standing(scene, 0);
  Object.assign(a, { crossing: true, yielding: 7, tucking: true, loosening: true });
  a.turnShoulders(-1);
  scene.end(0);
  const b = standing(scene, 0);
  expect(b).toBe(a);
  expect(b).toMatchObject({ crossing: false, passing: 0, yielding: -1, tucking: false, loosening: false });
  expect(b.m.side.b).toBe(0);
  expect(b.m.twist.b).toBe(0);
});
