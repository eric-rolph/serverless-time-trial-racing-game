import { expect, it } from "vitest";
import { CrewSpace } from "../public/js/crew-space.js";
import { DriverScene } from "../public/js/driver-scene.js";
import { AT, BONES, kit, readFigure, _test } from "../public/js/driver-figure.js";

function standing(scene, slot, z = 0) {
  scene.begin(slot, {
    carIndex: slot + 1, condition: "ok",
    pos: { x: slot ? 8 : -7, y: 0.3, z: -5 }, quat: { x: 0, y: 0, z: 0, w: 1 },
  });
  const a = scene.actors[slot];
  a.it = null;
  a.m.anchor.to(0, 0);
  a.m.tuck.to(0, 0);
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

// Compare the actual skinned boot to the same bank used by the gait.
// The head of the toe bone alone misses the dip on the first swing tick.
function soleProbe() {
  const f = readFigure(), at = kit.V(), local = kit.V(), point = kit.V();
  const boots = [0, 1].map(i => {
    const foot = i ? BONES.footR : BONES.footL, toe = i ? BONES.toeR : BONES.toeL;
    const list = [];
    for (let v = 0; v < f.position.length / 3; ++v) {
      const bone = f.skinIndex[v * 4];
      if (bone === foot || bone === toe) list.push(v);
    }
    return list;
  });
  return function bottom(m, i) {
    const b = m.body;
    let d = Infinity;
    for (const v of boots[i]) {
      kit.set(point, 0, 0, 0);
      for (let j = 0; j < 4; ++j) {
        const w = f.skinWeight[v * 4 + j];
        if (!w) continue;
        const k = f.skinIndex[v * 4 + j], pivot = _test.REST[k];
        for (let n = 0; n < 3; ++n) local[n] = (f.position[v * 3 + n] - pivot[n]) * b.size[k][n];
        kit.turn(at, b.rot[k], local);
        for (let n = 0; n < 3; ++n) point[n] += (b.pos[k][n] + at[n]) * w;
      }
      d = Math.min(d, point[1] - m.ground(point[0], point[2]));
    }
    return d;
  };
}

it.each([24, 30, 60, 90, 120])("rolls over the ball of a full-size boot on banked roads at %i Hz", hz => {
  const bottom = soleProbe();
  for (const [x, z] of [[0, 0], [0.16, -0.15], [-0.06, 0.15]]) {
    const scene = new DriverScene({ seed: 6 });
    scene.ground = (u, v) => x * u + z * v;
    const a = standing(scene, 0), m = a.m;
    a.update(1 / hz);
    for (let i = 0; i < 2; ++i) expect(Math.abs(bottom(m, i))).toBeLessThan(0.004);
    a.crossing = true;
    let low = Infinity, lift = 0, step = 0;
    for (let j = 0; j < 4 * hz; ++j) {
      a.vel[1] = j < 3 * hz ? 1.6 : 0;
      a.update(1 / hz);
      for (let i = 0; i < 2; ++i) {
        const y = bottom(m, i);
        low = Math.min(low, y);
        lift = Math.max(lift, y);
        if (m.gait[i].u === 0) step++;
      }
    }
    expect(low).toBeGreaterThan(-0.010);
    expect(lift).toBeGreaterThan(0.07);
    expect(step).toBeGreaterThan(5);
  }
});

it.each([20, 24, 25, 30, 36, 48, 50, 60, 75, 90, 120, 144])("keeps a hand on the loose glove through the transfer at %i Hz", hz => {
  const scene = new DriverScene({ seed: 6 }), a = standing(scene, 0), m = a.m;
  a.it = a.gloves();
  const delta = kit.V();
  const revealed = [false, false];
  let transfers = 0, previous = null, held = 0, covered = 0, speed = 0, gap = 0;
  for (let frame = 0; frame < 4 * hz; ++frame) {
    a.update(1 / hz);
    const b = m.body, right = m.props.gloveR;
    if (right.on) {
      if (previous) {
        if (previous.f !== right.f) transfers++;
        speed = Math.max(speed, hz * kit.len(kit.sub(delta, previous.p, right.wp)));
      }
      previous = { f: right.f, p: [...right.wp] };
    }
    for (let i = 0; i < 2; ++i) {
      const item = i ? right : m.props.gloveL;
      if (!item.on) continue;
      if (item.held <= 0.1) {
        expect(m.bare[i]).toBe(0);
        covered++;
      }
      if (m.bare[i] && !revealed[i]) {
        revealed[i] = true;
        // The loose cuff must already hang below the pinched top.
        kit.turn(delta, item.wq, kit.set(delta, 1, 0, 0));
        expect(delta[1]).toBeGreaterThan(0.68);
        const wrist = b.pos[i ? BONES.handR : BONES.handL];
        expect(kit.len(kit.sub(delta, wrist, item.wp))).toBeLessThan(0.23);
        expect(kit.len(kit.sub(delta, b.limbs[1 - i].palm, item.wp))).toBeLessThan(0.13);
      }
      if (item.held < 0.2) continue;
      held++;
      expect(m.bare[i]).toBe(1);
      let d = Infinity;
      for (const k of [BONES.index2L, BONES.index2R, BONES.finger2L, BONES.finger2R]) {
        d = Math.min(d, kit.len(kit.sub(delta, item.wp, b.pos[k])));
      }
      gap = Math.max(gap, d);
      // Once either hand has taken the weight, the material should
      // hang below its finger pads. A near-zero gap at the bone
      // would put the palm through the loose glove.
      const withRight = item.f === AT.HAND_R;
      if (item === right && withRight && item.held - a.exchange < 0.18) continue;
      const index = b.pos[withRight ? BONES.index2R : BONES.index2L];
      const thumb = b.pos[withRight ? BONES.thumb2R : BONES.thumb2L];
      const drop = (index[1] + thumb[1]) * 0.5 - item.wp[1];
      expect(drop).toBeGreaterThan(0.025);
      expect(drop).toBeLessThan(0.05);
    }
  }
  expect(covered).toBeGreaterThanOrEqual(2);
  expect(transfers).toBe(1);
  expect(revealed).toEqual([true, true]);
  expect(held).toBeGreaterThan(2 * hz);
  expect(speed).toBeLessThan(2);
  expect(gap).toBeLessThan(0.045);
  expect(m.bare).toEqual([1, 1]);
});

// GP 77 at 50.70 s. The hand turns over as the driver lowers both
// gloves. In metres relative to the index, the middle fingertip
// is already 25 mm lower, so a second full drop leaves a visible gap.
it("keeps the seam between the finger pads when the wrist rolls", () => {
  const a = standing(new DriverScene({ seed: 6 }), 0);
  const b = a.m.body, glove = a.m.props.gloveR;
  kit.set(b.pos[BONES.index2R], 0, 0, 0);
  kit.set(b.pos[BONES.finger2R], -0.03586, -0.02483, -0.01132);
  kit.set(b.pos[BONES.thumb2R], 0.05119, -0.03942, -0.00717);
  const q = [0.4544681, 0.4544681, 0.5417183, 0.5417183];
  for (let i = 0; i < 4; ++i) glove.wq[i] = q[i];
  Object.assign(glove, { f: AT.HAND_R, held: 2.4, on: true, hang: true });
  a.exchange = 0.76667;
  a.glovePose();
  expect(glove.wp[1]).toBeGreaterThan(-0.035);
  expect(glove.wp[1]).toBeLessThan(-0.017);
  expect(Math.abs(glove.wp[0])).toBeLessThan(0.015);
});

// Exercise the real path planner and the scene substeps used on screen.
// A walking driver's registered shape is still the standing envelope.
it.each([20, 30, 60, 120, 140, 144, 165, 240, 0])("gets two drivers past one another at %i Hz (zero means uneven frames)", hz => {
  const space = new CrewSpace(), scene = new DriverScene({ seed: 6 });
  scene.lastSpace = space;
  const a = standing(scene, 0, -2.4), b = standing(scene, 1, 2.4);
  b.m.place(0, 2.4, Math.PI);
  b.st.yaw = Math.PI;
  a.crossing = b.crossing = true;
  a.it = a.walkTo(0, 2.4, 1.55, 0.12);
  b.it = b.walkTo(0, -2.4, 1.55, 0.12);
  const frames = [0.016, 0.020, 0.043, 0.017, 0.025, 0.067, 0.012];
  let gap = Infinity, t = 0;
  for (let i = 0; t < 5; ++i) {
    const dt = hz ? 1 / hz : frames[i % frames.length];
    t += dt;
    scene.update(dt, null, space);
    gap = Math.min(gap, Math.hypot(a.m.x - b.m.x, a.m.z - b.m.z));
    if (a.m.z > 2.15 && b.m.z < -2.15) break;
  }
  expect(gap).toBeGreaterThan(0.60);
  expect(a.m.z).toBeGreaterThan(2.15);
  expect(b.m.z).toBeLessThan(-2.15);
});

it.each([30, 60, 120, 144])("holds the bank under both boots through a scripted stop at %i Hz", hz => {
  for (const [x, z] of [[0.16, -0.15], [-0.06, 0.15]]) {
    const scene = new DriverScene({ seed: 6 });
    scene.ground = (u, v) => x * u + z * v;
    const a = standing(scene, 0);
    scene.update(1 / hz);
    const b = a.m.body, feet = [BONES.footL, BONES.footR, BONES.toeL, BONES.toeR];
    const start = feet.map(i => [...b.rot[i]]);
    a.plant(0, 0, 0.3);
    let alignment = 1;
    for (let i = 0; i < hz; ++i) {
      if (i === hz / 2) a.m.onFeet(0.3);
      scene.update(1 / hz);
      for (let k = 0; k < feet.length; ++k) {
        const q = b.rot[feet[k]];
        alignment = Math.min(alignment, Math.abs(start[k].reduce((sum, v, j) => sum + v * q[j], 0)));
      }
    }
    expect(alignment).toBeGreaterThan(0.99996); // within one degree
  }
});

it("shares the first glove across the scene's irregular display updates", () => {
  const scene = new DriverScene({ seed: 6 }), a = standing(scene, 0);
  a.it = a.gloves();
  const frames = [1 / 24, 1 / 25, 1 / 20, 1 / 144, 0.016, 0.021, 0.061];
  const delta = kit.V(), { gloveR, gloveL } = a.m.props;
  let hand = null, last = null, changes = 0, peak = 0;
  for (let i = 0; i < 18 * frames.length; ++i) {
    const dt = frames[i % frames.length];
    scene.update(dt);
    if (!gloveR.on) continue;
    if (last) {
      if (hand !== gloveR.f) changes++;
      peak = Math.max(peak, kit.len(kit.sub(delta, gloveR.wp, last)) / dt);
    }
    hand = gloveR.f;
    last = [...gloveR.wp];
  }
  expect(changes).toBe(1);
  expect(peak).toBeLessThan(2);
  expect(gloveL.on).toBeTruthy();
  expect(a.m.bare).toEqual([1, 1]);
});

it.each([24, 30, 60, 90, 120])("plants one boot and brushes the gravel only where there is room at %i Hz", hz => {
  const bottom = soleProbe(), dt = 1 / hz;
  for (const [x, z] of [[0, 0], [0.16, -0.15], [-0.06, 0.15]]) {
    for (const obstacle of ["none", "wheel", "behind", "arrival"]) {
      const scene = new DriverScene({ seed: 6 });
      scene.ground = (u, v) => x * u + z * v;
      const a = standing(scene, 0), m = a.m, b = m.body;
      for (let i = 0; i < 30; ++i) a.update(dt);
      const g = m.gait[1], heel = b.pos[BONES.footR][2], support = [...b.pos[BONES.toeL]];
      if (obstacle === "wheel" || obstacle === "behind") {
        scene.own.cars.push({ x: g.x, z: g.z + (obstacle === "wheel" ? 0.49 : -0.48), c: 1, s: 0, w: 0.5, l: 0.25 });
      }
      const hits = [];
      scene.onDust = () => hits.push(bottom(m, 1));
      a.it = a.kick();
      a.wait = 0;
      let back = 0, front = 0, slide = 0, depth = 0, highest = 0;
      for (let i = 0; i < 2 * hz; ++i) {
        if (obstacle === "arrival" && i === Math.round(hz * 0.4)) {
          // A medic is still moving when the driver is about to kick.
          scene.lastSpace = new CrewSpace();
          Object.assign(scene.lastSpace.bodies[0], person(g.x, g.z + 0.76), { still: false, r: 0.25 });
        }
        a.update(dt);
        const travel = b.pos[BONES.footR][2] - heel;
        back = Math.min(back, travel);
        front = Math.max(front, travel);
        const left = b.pos[BONES.toeL];
        slide = Math.max(slide, Math.hypot(left[0] - support[0], left[1] - support[1], left[2] - support[2]));
        const low = bottom(m, 1);
        depth = Math.min(depth, low);
        highest = Math.max(highest, low);
      }
      expect(slide).toBeLessThan(0.004);
      expect(depth).toBeGreaterThan(-0.006);
      if (obstacle === "behind") {
        expect(back).toBeGreaterThan(-0.02);
        expect(hits).toHaveLength(0);
        continue;
      }
      expect(back).toBeLessThan(-0.11);
      expect(highest).toBeGreaterThan(obstacle === "arrival" ? 0.02 : 0.04);
      if (obstacle === "none") expect(front).toBeGreaterThan(0.25);
      else expect(front).toBeLessThan(0.05);
      if (obstacle === "arrival") expect(hits).toHaveLength(0);
      else {
        expect(hits).toHaveLength(1);
        expect(Math.abs(hits[0])).toBeLessThan(0.006);
      }
    }
  }
});
