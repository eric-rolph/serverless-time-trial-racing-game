import { describe, it, expect } from "vitest";
import { Quaternion, Vector3 } from "../public/vendor/three.module.js";
import { glovePose } from "../public/js/medical-gloves.js";
import { MedicalStage } from "../public/js/rescue-medical.js";
import { SCENES } from "../public/js/medical-scenes.js";
import { Person } from "../public/js/medical-people.js";
import { bodyCapsules } from "../public/js/crew-space.js";

it("does not put a wheel carried off camera back on the cockpit at the next cut", () => {
  const stage = new MedicalStage({ rescue: { vehicles: [] }, crowdLife: {} });
  const wheel = { on: true, p: [1, 2, 3], q: [0, 0, 0, 1] };
  stage.m = { props: { wheel } };
  stage.wheelAt = [-2.2, 1.1, -2.3];
  stage._wheelDown();
  expect(wheel.on).toBe(false);
  expect(wheel.p).toEqual([1, 2, 3]);
  stage.reset();
  stage.m = { props: { wheel } };
  stage.side = 1;
  stage._wheelDown();
  expect(wheel.on).toBe(true);
  expect(wheel.p[0]).toBeCloseTo(-0.228);
});

// Keep the moving receiver and both arms real. Replace only the scenery,
// sound, patient and other crew so a stumble at a cut is easy to isolate.
function passWheel(hz, rail, scale) {
  const p = new Person("m1"), w = { on: false, p: [0, 0, 0], q: [0, 0, 0, 1] };
  const events = [], ticks = [], noop = () => {}, put = (...v) => () => v;
  p.scale = scale;
  const S = {
    sc: {}, dLook: noop, say: noop, m: { nod: noop, props: { wheel: w }, belts: { to: noop } },
    who: id => id === "m1" ? p : new Person(id),
    every: fn => ticks.push(fn), do: (at, fn) => events.push({ at, fn }),
    dSeat: noop, kitSet: noop, prop: noop, bone: put, onCar: put, on: put, put,
    world: (...v) => v, worldYaw: yaw => yaw,
    ground: (x, z) => rail ? 0.07 * x - 0.03 * z : 0,
    stands: x => !rail || x !== -0.92,
  };
  const shot = SCENES.helped(S, { kind: "helped", hurt: "leg", first: "leg" }).find(s => s.name === "the doctor");
  shot.play(S);
  expect(S.wheelAt).toBeTruthy();
  const room = { ground: S.ground, out: noop };
  const C = new Float64Array(128);
  let peakSpeed = 0, rimError = 0, wristError = 0, progress = 0, gazeError = 0, gripSpeed = 0;
  const inverse = new Quaternion(), local = new Vector3(), grip = new Vector3();
  let last;
  events.sort((a, b) => a.at - b.at);
  for (let j = 0; j < hz * 4; j++) {
    S.t = j / hz;
    while (events[0]?.at <= S.t) events.shift().fn();
    for (const fn of ticks) fn(S.t, 1 / hz);
    p.step(1 / hz, room, !j);
    bodyCapsules(p.P, p.x, p.y, p.z, p.yaw, p.scale, C, p.balance);
    const speed = last ? Math.hypot(...w.p.map((v, i) => v - last[i])) * hz : 0;
    peakSpeed = Math.max(peakSpeed, speed);
    if (last) progress += speed / hz;
    last = [...w.p];
    if (S.t < 1.60) gazeError = Math.max(gazeError, Math.hypot(...w.p.map((v, i) => v - p.sight[i])));
    inverse.fromArray(w.q).invert();
    p.hands.forEach((h, i) => {
      // Extend the forearm capsule to the same point in the palm used by armTo.
      const o = (5 + i * 3) * 7;
      const wrist = [0, 1, 2].map(k => C[o + k] + (C[o + 3 + k] - C[o + k]) * 0.29 / 0.23);
      const gap = Math.hypot(...wrist.map((v, k) => v - h.at[k]));
      wristError = Math.max(wristError, gap);
      local.fromArray(h.at).sub(grip.fromArray(w.p)).applyQuaternion(inverse);
      grip.set(i ? 0.158 : -0.158, 0.006, 0.011);
      rimError = Math.max(rimError, local.distanceTo(grip));
      const old = h.glove.slice();
      const next = glovePose(p, i, h.shape, null, scale < 1 ? 1 : scale > 1 ? 5 : 0);
      if (j) gripSpeed = Math.max(gripSpeed, ...next.map((v, k) => Math.abs(v - old[k]) * hz));
    });
  }
  return { visible: w.on && p.shown, peakSpeed, rimError, wristError, progress, gazeError, gripSpeed };
}

describe("Steering wheel handoff", () => {
  it.each([[24, true, 0.94], [60, false, 1], [72, true, 1.04], [144, false, 0.97]])("follows the receiver through the turn at %i Hz", (hz, rail, scale) => {
    const r = passWheel(hz, rail, scale);
    expect(r.visible).toBe(true);
    expect(r.progress).toBeGreaterThan(1.5);
    expect(r.peakSpeed).toBeLessThan(2.6);
    expect(r.gazeError).toBeLessThan(0.001);
    expect(r.rimError).toBeLessThan(0.001);
    expect(r.gripSpeed).toBeGreaterThan(0.1);
    expect(r.gripSpeed).toBeLessThan(4);
    expect(r.wristError).toBeLessThan(0.003);
  });
});
