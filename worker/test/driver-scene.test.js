import { describe, expect, it } from "vitest";
import { AT, BONES, kit, PALM_BACK, PALM_THICK } from "../public/js/driver-figure.js";
import { DRIVER_SLOTS, DriverScene, RADIO, _test } from "../public/js/driver-scene.js";
import { Matrix4, Quaternion, Vector3 } from "../public/vendor/three.module.js";
import { boardWay } from "../public/js/rescue-boarding.js";
import * as models from "../public/js/rescue-models.js";
import { DOOR_OPEN, _test as rescue } from "../public/js/rescue.js";
import { capsulesInVehicle } from "../../tools/crew_solid.mjs";

// The driver after a crash, without a picture: what happens, in which order, and where the body is meanwhile.

const DT = 1 / 60, TURN = (yaw = 0, roll = 0) => { // the car's heading, then rolled over
  const a = yaw / 2, b = roll / 2;
  return { x: Math.sin(a) * Math.sin(b), y: Math.sin(a) * Math.cos(b), z: Math.cos(a) * Math.sin(b), w: Math.cos(a) * Math.cos(b) };
};
/** A straight road along z whose middle lies at x = -7.5: the car stands beside it, on the left verge. */
function road(boxes = [], ground = () => 0) {
  const track = { S: 60, center: [], tangent: [], up: [], width: [], props: [] };
  for (let i = 0; i < 60; i++) { track.center.push([-7.5, 0, -150 + i * 5]); track.tangent.push([0, 0, 1]); track.up.push([0, 1, 0]); track.width.push(12); }
  return { track, layout: { worldColliders: boxes }, ambience: { userData: { sampleGroundHeight: ground } } };
}
const RAIL = (x, half = 14) => ({ pos: [x, 0.4, 0], half: [0.16, 0.4, half], yaw: 0 });
function play(info = {}, { boxes = [], until = 120, ride = null, each = null, seed = 5, ctx = null, ground } = {}) {
  const D = new DriverScene({ ...road(boxes, ground), seed });
  D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: TURN(), severity: 0.4, seed: 1, ...info });
  const a = D.actors[0]; let t = 0;
  for (; t < until; t += DT) {
    if (ride && t > ride.at && !a.ride) D.offerRide(0, ride);
    D.update(DT, ctx, null); each?.(a, t, D);
    if (a.st.done) break;
  }
  return { D, a, t, steps: a.log.map((e) => e.step), at: (s) => a.log.find((e) => e.step === s)?.t ?? NaN };
}
const USUAL = ["switch off", "belts", "wheel off", "wheel on the nose", "head surround", "hands on the halo", "stands on the seat", "over the halo", "on the side of the car", "leans in", "wheel on", "jump", "on the ground"];
const inOrder = (steps, want) => { let i = -1; for (const w of want) { const k = steps.indexOf(w, i + 1); if (k < 0) return `${w} missing after ${steps[i]}`; i = k; } return "ok"; };
const clearOf = (a) => { const f = a.m.frames[AT.CAR], h = a.carYaw, x = a.st.x - f.p[0], z = a.st.z - f.p[2]; return Math.max(Math.abs(x * Math.cos(h) - z * Math.sin(h)) - 1.03, Math.abs(x * Math.sin(h) + z * Math.cos(h)) - 2.75); }; // metres to the outline of the car on the ground

describe("the usual ending", () => {
  it("takes load through real glove and boot contacts while crossing a tilted cockpit", () => {
    for (const [hz, pitch, roll, bare, fire, side] of [
      [24, 0.454, 0, true, true, 1], [30, -0.454, 0.04, false, true, -1],
      [36, 0.454, 0, true, false, 1], [48, -0.45, 0.1, true, false, -1],
      [60, 0, -0.40, false, false, 1], [120, -0.34, -0.23, false, false, -1],
    ]) {
      const world = road();
      for (const p of world.track.center) p[0] *= side;
      const d = new DriverScene({ ...world, seed: 5 });
      const quat = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch)
        .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), roll));
      d.begin(0, { pos: { x: 0, y: 2.59, z: 0 }, quat, severity: 1, condition: "ok", seed: 5, fire, partFlags: bare ? 48 : 0 });
      const a = d.actors[0], m = a.m, b = m.body;
      let onlyOne = 0, crossing = 0, missed = 0, lift = 0, reach = 0, air = 0, gap = 0;
      for (let tick = 0; tick < 35 * hz && !a.st.out; tick++) {
        d.update(1 / hz, null, null);
        const f = m.flight;
        if (f) {
          // World gravity is vertical, regardless of which way the car pitched.
          air++;
          expect(m.hips.wp[1]).toBeCloseTo(f.y + f.up * f.t - 4.905 * f.t ** 2, 5);
          expect(m.hands.every(h => h.f !== AT.CAR)).toBe(true);
        }
        if (a.st.phase !== "over the halo" && a.st.phase !== "on the side of the car") continue;
        crossing++;
        let shoes = 0, hands = 0;
        for (let k = 0; k < 2; k++) {
          const l = b.limbs[k];
          if (m.feet[k].done && m.feet[k].f === AT.CAR) {
            lift = Math.max(lift, l.legShort);
            if (l.legShort < 0.01) shoes++;
          }
          if (!m.hands[k].done || m.hands[k].f !== AT.CAR) continue;
          // Measure from the final skinning transforms. A target alone can
          // be on the bar even when the wrist solver ran out of reach.
          const q = new Quaternion(...b.rot[l.b.hand]);
          const palm = new Vector3(...l.wrist)
            .addScaledVector(new Vector3(...l.arm0).applyQuaternion(q), PALM_BACK)
            .addScaledVector(new Vector3(...l.palm0).applyQuaternion(q), PALM_THICK);
          const [x, y, z] = m.frames[AT.CAR].into(kit.V(), palm.toArray());
          const [hx, hy] = _test.haloAt(z);
          const error = Math.abs(Math.hypot(Math.abs(x) - hx, y - hy) - 0.019);
          reach = Math.max(reach, l.short);
          gap = Math.max(gap, error);
          if (error < 0.008 && l.short < 0.012) hands++;
        }
        if (shoes === 1) onlyOne++;
        if (shoes < 2 && (!shoes || !hands)) missed++;
      }
      const detail = JSON.stringify({ hz, pitch, roll, bare, fire, crossing, missed, lift, gap, reach, air });
      expect(onlyOne, detail).toBeGreaterThan(hz * 0.5);
      expect(missed, detail).toBe(0);
      expect(a.side, detail).toBe(side);
      expect(reach, detail).toBeLessThan(0.012);
      expect(gap, detail).toBeLessThan(0.008);
      expect(lift, detail).toBeLessThan(0.01);
      expect(air, detail).toBeGreaterThan(hz * 0.35);
      expect(a.st.out, detail).toBe(true);
    }
  });

  it("braces on the hoop above planted boots before leaving a steep sidepod or the exposed bar", () => {
    for (const [side, hz, pitch, bare] of [[-1, 36, 0.454, true], [1, 24, 0.45, false], [-1, 60, -0.45, false], [1, 48, -0.45, true]]) {
      const world = road();
      for (const p of world.track.center) p[0] *= side;
      const d = new DriverScene({ ...world, seed: 5 });
      const quat = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch);
      d.begin(0, { pos: { x: 0, y: 2.59, z: 0 }, quat, severity: 1, condition: "ok", seed: 5, partFlags: bare ? 48 : 0 });
      const a = d.actors[0], m = a.m, b = m.body;
      let hold = 0, gap = 0, offset = 0, lean = 0, lift = 0, released = false;
      for (let i = 0; i < hz * 35; i++) {
        d.update(1 / hz, null, null);
        if (a.st.out) break;
        if (a.st.phase === "jump") released = m.hands.every(h => h.f !== AT.CAR);
        if (a.st.phase !== "ready to jump") continue;
        const k = m.hands.findIndex(h => h.done && h.f === AT.CAR);
        if (k < 0) continue;
        hold++;
        const l = b.limbs[k], q = new Quaternion(...b.rot[l.b.hand]);
        const palm = new Vector3(...l.wrist)
          .addScaledVector(new Vector3(...l.arm0).applyQuaternion(q), PALM_BACK)
          .addScaledVector(new Vector3(...l.palm0).applyQuaternion(q), PALM_THICK);
        const [x, y, z] = m.frames[AT.CAR].into(kit.V(), palm.toArray());
        const [hx, hy] = _test.haloAt(z);
        gap = Math.max(gap, Math.abs(Math.hypot(x - side * hx, y - hy) - 0.019));
        const [L, R] = b.limbs, [px, py, pz] = b.pelvis, head = b.pos[BONES.head];
        offset = Math.max(offset, Math.hypot(px - (L.sole[0] + R.sole[0]) / 2, pz - (L.sole[2] + R.sole[2]) / 2));
        lean = Math.max(lean, Math.atan2(Math.hypot(head[0] - px, head[2] - pz), head[1] - py));
        lift = Math.max(lift, L.legShort, R.legShort);
        expect(m.feet.every(f => f.done && f.f === AT.CAR)).toBe(true);
      }
      expect(a.side).toBe(side);
      expect(hold / hz).toBeGreaterThan(0.2);
      expect(gap).toBeLessThan(0.012);
      expect(offset).toBeLessThan(0.1);
      expect(lean).toBeLessThan(0.25);
      expect(lift).toBeLessThan(0.01);
      expect(released && a.st.out).toBe(true);
    }
  });
  it("braces both hands against the sidepod without crossing the elbows or lifting a boot", () => {
    for (const [side, hz, rise, roll] of [[1, 30, 0, 0], [-1, 60, 0, 0], [1, 60, -0.08, 0], [-1, 30, 0, 0.12]]) {
      const world = road();
      for (const p of world.track.center) p[0] *= side;
      const d = new DriverScene({ ...world, seed: 5 });
      d.begin(0, { pos: { x: 0, y: 0.30 + rise, z: 0 }, quat: TURN(0, roll), severity: 1, seed: side > 0 ? 1 : 2, condition: "ok" });
      const a = d.actors[0], m = a.m, limbs = m.body.limbs;
      const down = new Vector3(Math.sin(roll), -Math.cos(roll), 0);
      let held = 0, gap = Infinity, miss = 0, lift = 0, bend = 0, tilt = 0;
      for (let k = 0; k < 45 * hz; k++) {
        d.update(1 / hz, null, null);
        if (a.st.phase !== "holds on to the car") {
          if (held) break;
          continue;
        }
        if (!m.hands.every((h) => h.f === AT.CAR && h.done)) continue;
        held++;
        gap = Math.min(gap, side * (limbs[0].elbow[2] - limbs[1].elbow[2]));
        for (const l of limbs) {
          // Measure the posed glove. A target alone can lie outside the arm's reach.
          const q = new Quaternion(...m.body.rot[l.b.hand]);
          const fingers = new Vector3(...l.arm0).applyQuaternion(q);
          const normal = new Vector3(...l.palm0).applyQuaternion(q);
          const palm = new Vector3(...l.wrist).addScaledVector(fingers, PALM_BACK).addScaledVector(normal, PALM_THICK);
          tilt = Math.max(tilt, normal.angleTo(down));
          const local = m.frames[AT.CAR].into(new Float64Array(3), palm.toArray());
          const forward = side * l.s;
          miss = Math.max(miss, Math.hypot(local[0] - side * .60, local[1] - (forward > 0 ? .36 : .334), local[2] - (.16 + forward * .24)));
          bend = Math.max(bend, fingers.angleTo(new Vector3(...l.wrist).sub(new Vector3(...l.elbow))));
          lift = Math.max(lift, Math.abs(l.sole[1]));
        }
      }
      expect(held / hz).toBeGreaterThan(2.6);
      expect(gap).toBeGreaterThan(.38);
      expect(miss).toBeLessThan(.012);
      expect(bend).toBeLessThan(1.45);
      expect(tilt).toBeLessThan(.15);
      expect(lift).toBeLessThan(.01);
    }
  });
  it("does everything a driver does, in that order, and puts the wheel back", () => {
    for (let seed = 1; seed <= 8; seed++) {
      const r = play({ seed }, { until: 60 });
      expect(inOrder(r.steps, USUAL), `seed ${seed}`).toBe("ok"); expect(r.a.wheelBack).toBe(true); expect(r.a.m.props.wheel.f).toBe(AT.CAR);
      const p = r.a.m.props.wheel.p; expect(Math.hypot(p[0], p[1] - 0.341, p[2] - 0.517)).toBeLessThan(0.002);
      expect(r.at("on the ground")).toBeGreaterThan(12); expect(r.at("on the ground")).toBeLessThan(33); expect(r.a.st.clearOfCar).toBe(true);
    }
  });
  it("never touches the car and the ground at once", () => {
    for (const info of [{ seed: 1 }, { seed: 2 }, { seed: 3, fire: true }, { seed: 4, condition: "winded" }, { seed: 5, condition: "limp" }]) {
      let both = 0, air = 0; play(info, { until: 45, each: (a) => { if (a.touch.car && a.touch.ground) both++; if (a.m.flight) air++; } });
      expect(both).toBe(0); expect(air * DT).toBeGreaterThan(0.2);
    }
  });
  it("is out of a burning car in under nine seconds and runs well clear", () => {
    for (let seed = 1; seed <= 8; seed++) {
      const r = play({ seed, fire: true, severity: 0.6 }, { until: 30 }); expect(r.at("on the ground")).toBeLessThan(9); expect(r.steps).not.toContain("wheel on"); expect(r.steps).toContain("waves the marshals in"); expect(clearOf(r.a)).toBeGreaterThan(5);
    }
  });
  it("walks off the road to the barrier, climbs over it and only then takes the helmet off", () => {
    const r = play({ seed: 1 }, { boxes: [RAIL(4.6)], until: 90 }); expect(inOrder(r.steps, ["on the ground", "looks for traffic", "walks to the barrier", "over the barrier", "safe"])).toBe("ok"); expect(r.a.st.x).toBeGreaterThan(4.8);
    for (let seed = 1; seed <= 8; seed++) { const k = play({ seed }, { boxes: [RAIL(4.6)], until: 90 }); if (k.steps.includes("helmet off")) expect(k.at("helmet off")).toBeGreaterThan(k.at("safe")); expect(k.steps.slice(-1)[0]).toMatch(/arms|hips|leans|paces|waves|claps/); }
  });
  it("moves like a body: no joint snaps from one picture to the next, no foot folds into the hip", () => {
    const J = ["shinL", "shinR", "footL", "footR", "foreL", "foreR", "handL", "handR", "chest", "head"].map((n) => BONES[n]);
    for (let seed = 1; seed <= 4; seed++) {
      const a1 = new Float64Array(30), a2 = new Float64Array(30); let k = 0, worst = 0, where = "", fold = 9;
      play({ seed }, { boxes: [RAIL(4.6)], until: 70, each: (o, t) => {
        const b = o.m.body, step = o.log.at(-1)?.step;
        J.forEach((j, n) => { let e = 0; for (let c = 0; c < 3; c++) { const i = n * 3 + c, p = b.pos[j][c]; e += (p - 2 * a1[i] + a2[i]) ** 2; a2[i] = a1[i]; a1[i] = p; } e = Math.sqrt(e); if (k > 2 && e > worst) { worst = e; where = `bone ${j} at ${t.toFixed(1)} s, ${step}`; } }); k++;
        if (step === "over the halo") for (const l of b.limbs) fold = Math.min(fold, Math.hypot(...l.ankle.map((v, c) => v - l.hip[c])));
      } });
      expect(worst, `seed ${seed}: ${where}`).toBeLessThan(0.09); expect(fold, `seed ${seed}`).toBeGreaterThan(0.22);
    }
  });
  it("does not tremble on a slow computer", () => {
    const D = new DriverScene({ ...road(), seed: 2 }), dt = 1 / 30, P = []; D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: TURN(), severity: 0.4, seed: 2 }); let n = 0;
    for (let t = 0; t < 60; t += dt) {
      D.update(dt, null, null); P.push(D.actors[0].m.body.limbs.flatMap((l) => [Array.from(l.elbow), Array.from(l.kneeAt)])); if (P.length < 4) continue; if (P.length > 4) P.shift();
      for (let i = 0; i < 4; i++) { const d = [0, 1, 2].map((k) => P[k + 1][i].map((v, c) => v - P[k][i][c])), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; if (d.every((v) => Math.hypot(...v) > 0.03) && dot(d[0], d[1]) < 0 && dot(d[1], d[2]) < 0) n++; }
    }
    expect(n).toBe(0);
  });
  it("puts the helmet down on the barrier, not in the air beside it, and never reaches through it", () => {
    let down = 0; for (const half of [0.35, 0.4, 0.5]) for (const seed of [1, 2, 4]) {
      const box = { pos: [4.6, half, 0], half: [0.16, half, 14], yaw: 0 }; let since = 0, near = 9;
      const { a } = play({ seed, severity: 0.4 }, { boxes: [box], until: 80, each: (o) => { const h = o.m.props.helmet; if (h.on && h.f === AT.WORLD && !h.fall) { since += DT; if (since > 1.5) for (const l of o.m.body.limbs.slice(0, 2)) near = Math.min(near, Math.hypot(l.wrist[0] - h.wp[0], l.wrist[1] - h.wp[1], l.wrist[2] - h.wp[2])); } } });
      const h = a.m.props.helmet; if (!since) continue; down++; expect(Math.abs(h.wp[1] - 2 * half - 0.135)).toBeLessThan(0.005); expect(Math.abs(h.wp[0] - 4.6)).toBeLessThan(0.05); expect(near).toBeGreaterThan(0.14);
    }
    expect(down).toBeGreaterThan(5);
  });
  it("takes the helmet along again, with his hand really on it", () => {
    let took = 0; for (const half of [0.4, 0.5]) for (const seed of [1, 3, 4]) {
      let was = AT.HAND_L, short = 0; const box = { pos: [4.6, half, 0], half: [0.16, half, 14], yaw: 0 }, ride = { at: 80, vehicle: { x: 1.2, y: 0, z: 9, yaw: 0.4 }, side: 1, door: [1.25, 0.1], seat: [0.42, 0.44, -0.12], floor: 0.14 };
      play({ seed, severity: 0.4 }, { boxes: [box], until: 85, ride, each: (o) => { const f = o.m.props.helmet.f; if (o.ride && was === AT.WORLD && f === AT.HAND_L) { took++; short = Math.max(short, o.m.body.limbs[0].short); } was = f; } }); expect(short, `seed ${seed}`).toBeLessThan(0.02);
    }
    expect(took).toBeGreaterThan(4);
  });
  it("never sets foot on the road", () => {
    for (let seed = 1; seed <= 6; seed++) { let low = 9; play({ seed }, { until: 80, each: (a) => { if (a.st.out) low = Math.min(low, a.st.x); } }); expect(low).toBeGreaterThan(-1.5); }
  });
  it("gets into the medical car and stays seated there", () => {
    const vehicle = { x: 6, y: 0.4, z: 9, yaw: 0.4 }, r = play({ seed: 2 }, { until: 140, ride: { at: 45, vehicle, door: [1.25, 0.1], seat: [0.42, 0.44, -0.12], floor: 0.14, side: 1 } });
    expect(r.a.st.done).toBe(true); expect(r.a.st.phase).toBe("in the car"); const f = r.a.m.frames[AT.OTHER], p = new Float64Array(3); f.into(p, r.a.m.body.pelvis); expect(Math.hypot(p[0] - 0.42, p[2] + 0.12)).toBeLessThan(0.05); expect(p[1]).toBeGreaterThan(0.44); expect(p[1]).toBeLessThan(0.62);
    vehicle.x += 4; r.D.update(DT, null, null); f.into(p, r.a.m.body.pelvis); expect(Math.hypot(p[0] - 0.42, p[2] + 0.12)).toBeLessThan(0.06); // drives off with the car
  });
  it.each([-1, 1])("raises the free hand over the roof edge on side %s before sitting", (side) => {
    const door = side < 0 ? 3 : 2, pivots = models.vehicleBones("medicalCar"), z = pivots[5 + door][2];
    const body = new Matrix4().makeTranslation(6, 0, 9);
    const bones = pivots.map((p, index) => {
      const matrixWorld = body.clone();
      if (index === 5 + door) {
        matrixWorld.multiply(new Matrix4().makeTranslation(...p)).multiply(new Matrix4().makeRotationY(-side * DOOR_OPEN))
          .multiply(new Matrix4().makeTranslation(-p[0], -p[1], -p[2]));
      }
      return { matrixWorld };
    });
    const vehicle = { kind: "medicalCar", x: 6, y: 0, z: 9, yaw: 0, body, bones, pivots };
    const ride = { at: 45, vehicle, door: [side * 1.47, z - 0.80], seat: [side * 0.42, 0.62, z - 0.74],
      side, floor: 0.32, way: boardWay("medicalCar", door), roof: rescue.ROOF_HAND };
    const C = new Float64Array(32 * 7);
    let samples = 0, overlap = 0, high = 0;
    const r = play({ seed: 2 }, { ride, until: 100, each: (a, t, D) => {
      if (a.st.phase !== "gets in" || D.capsules(0, C) < 13) return;
      samples++;
      for (const part of [5, 11]) { // forearm followed by hand
        high = Math.max(high, C[(part + 1) * 7 + 1]);
        const hit = capsulesInVehicle(models, C.subarray(part * 7), 2, vehicle);
        overlap = Math.max(overlap, hit.deep);
      }
    } });
    expect(r.a.st.done).toBe(true);
    expect(samples).toBeGreaterThan(60);
    expect(high).toBeGreaterThan(1.68);
    expect(overlap).toBeLessThan(0.04);
  });
  it("waits beside a shut door, and goes in only when it stands open", () => {
    const doors = [0, 0, 0, 0], pivots = []; pivots[7] = [0.97, 0.9, 0.9]; const vehicle = { x: 6, y: 0.1, z: 9, yaw: 0.4, doors, pivots }, ride = { at: 45, vehicle, door: [1.45, 0.1], seat: [0.42, 0.44, -0.12], floor: 0.14, side: 1 };
    let near = 9, open = 0; const r = play({ seed: 2 }, { until: 140, ride, each: (a, t) => { if (t > 60) { doors[2] = Math.min(1, doors[2] + DT); open ||= t; } if (doors[2] < 0.9 && a.ride) { const p = new Float64Array(3); a.m.frames[AT.OTHER].into(p, a.m.body.pelvis); if (p[2] > -0.9) near = Math.min(near, p[0]); } } });
    expect(near).toBeGreaterThan(1.75); expect(r.at("gets in")).toBeGreaterThan(open + 0.9); expect(r.a.st.phase).toBe("in the car");
    doors[2] = 0; const shut = play({ seed: 2 }, { until: 140, ride, each: () => { doors[2] = 0; } }); expect(shut.steps).not.toContain("gets in"); expect(shut.a.st.noWay).toBeGreaterThan(0); expect(shut.steps.filter((s) => s === "goes to the medical car").length).toBeGreaterThan(0); // he says so and goes on waiting
  });
  it("gets over a barrier whose far side lies lower, there and back", () => {
    for (const drop of [0.18, 0.3]) for (let seed = 1; seed <= 3; seed++) {
      let low = 9, deep = 0, over = 0; const top = 0.8, r = play({ seed }, { boxes: [RAIL(4.6)], ground: (x) => (x > 4.6 ? -drop : 0), until: 130, ride: { at: 66, vehicle: { x: 1.2, y: 0, z: 14, yaw: 0.4 }, side: 1, door: [1.25, 0.1], seat: [0.42, 0.44, -0.12], floor: 0.14 }, each: (a) => {
        if (a.log.at(-1)?.step !== "over the barrier") return; const b = a.m.body; if (Math.abs(b.pelvis[0] - 4.6) < 0.10) { over++; low = Math.min(low, b.pelvis[1] - top); }
        for (const l of b.limbs) for (const p of [l.wrist, l.elbow, l.ankle, l.kneeAt]) if (Math.abs(p[0] - 4.6) < 0.16) deep = Math.max(deep, top - p[1]);
      } });
      expect(r.steps.filter((s) => s === "over the barrier").length, `seed ${seed}`).toBe(2); expect(over).toBeGreaterThan(20); expect(low, `seed ${seed}`).toBeGreaterThan(0.06); expect(deep, `seed ${seed}`).toBeLessThan(0.03); expect(r.a.st.phase).toBe("in the car");
    }
  });
  it("does not jump down onto somebody behind the barrier", () => {
    const D = new DriverScene({ ...road([RAIL(4.6)]), seed: 1 }), own = D.own, space = { clear: (x, z, r = 0.3, me) => own.clear(x, z, r, me) && (!who || Math.hypot(x - who[0], z - who[1]) > r + 0.3), path: (...v) => own.path(...v), steer: (...v) => own.steer(...v), body: (...v) => own.body(...v), drop: (v) => own.drop(v) }; D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: TURN(), severity: 0.4, seed: 1 }); const a = D.actors[0]; let who = null, close = 9;
    for (let t = 0; t < 80; t += DT) { if (!who && a.st.out && a.st.x > 3.6) who = [5.2, a.st.z]; if (who) { if (a.st.x > 4.6) close = Math.min(close, Math.hypot(a.st.x - who[0], a.st.z - who[1])); } D.update(DT, null, space); }
    expect(who).toBeTruthy(); expect(a.log.map((e) => e.step)).toContain("safe"); expect(close).toBeGreaterThan(0.5);
  });
});

describe("whatever the car lies like", () => {
  const cases = { upright: [{}, []], "on its left side": [{ quat: TURN(0, Math.PI / 2), pos: { x: 0, y: 0.95, z: 0 } }, []], "on its right side": [{ quat: TURN(0, -Math.PI / 2), pos: { x: 0, y: 0.95, z: 0 } }, []], "on its roof": [{ quat: TURN(0, Math.PI), pos: { x: 0, y: 0.8, z: 0 } }, []], "against a rail on the left": [{}, [RAIL(1.25)]], "against a rail on the right": [{}, [RAIL(-1.25)]], "between two rails": [{}, [RAIL(1.25), RAIL(-1.25)]], "turned round": [{ quat: TURN(2.5) }, []] };
  for (const [name, [info, boxes]] of Object.entries(cases)) it(`${name}: ends on the feet, clear of the car`, () => {
    for (let seed = 1; seed <= 4; seed++) { const r = play({ seed, ...info }, { boxes, until: 110, each: (a) => { for (const v of a.m.body.pelvis) if (!Number.isFinite(v)) throw new Error("lost"); } }); for (let k = 0; k < 600 && r.a.quiet; k++) r.D.update(DT, null, null); /* a kick at the gravel may just have begun */ expect(r.a.st.out, `seed ${seed}`).toBe(true); expect(r.a.m.hipsAuto || r.a.leaning || r.a.sitting, `seed ${seed}`).toBeTruthy(); expect(clearOf(r.a), `seed ${seed} ${r.steps.at(-1)}`).toBeGreaterThan(0.15); }
  });
  it("jumps to the side that is free", () => {
    expect(play({ seed: 1 }, { boxes: [RAIL(1.25)], until: 40 }).a.side).toBe(-1); expect(play({ seed: 1 }, { boxes: [RAIL(-1.25)], until: 40 }).a.side).toBe(1); expect(play({ seed: 1 }, { until: 1 }).a.side).toBe(1); expect(play({ seed: 1, quat: TURN(Math.PI) }, { until: 1 }).a.side).toBe(-1); // away from the traffic
  });
});

describe("states from outside", () => {
  it("steps out over the side box that is still on the car", () => {
    for (const [lost, side] of [[16, -1], [32, 1]]) for (let seed = 1; seed <= 3; seed++) { const r = play({ seed, partFlags: lost }, { until: 3 }); expect(r.a.side).toBe(side); expect(r.a.bare).toBe(false); }
    const s = new DriverScene({ ...road(), seed: 5 }); s.own.wrecks = [{ on: true, x: 0, z: 0, flags: 16 }]; s.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: TURN(), severity: 0.4, seed: 1 }); expect(s.actors[0].side).toBe(-1); // the crews' book knows it as well
    expect(play({ seed: 1, partFlags: 16 }, { until: 3, boxes: [RAIL(-1.55)] }).a.bare).toBe(true); // no room on that side
  });
  it("stands on the cooler and the crash bar when both side boxes are gone, not in the air above them", () => {
    for (let seed = 1; seed <= 4; seed++) {
      let n = 0, off = 0; const r = play({ seed, partFlags: 48 }, { until: 50, each: (a) => { if (a.log.at(-1)?.step !== "ready to jump") return; n++; for (const f of a.m.feet) { const y = f.wp[1] - 0.3, z = f.wp[2]; off = Math.max(off, Math.abs(y - (z > 0.06 ? 0.252 : 0.235 + 0.25 * z))); expect(z).toBeLessThan(0.2); } } });
      expect(inOrder(r.steps, ["over the halo", "on the side of the car", "jump", "on the ground"]), `seed ${seed}`).toBe("ok"); expect(r.steps).not.toContain("wheel on"); expect(n).toBeGreaterThan(5); expect(off, `seed ${seed}`).toBeLessThan(0.02);
    }
  });
  it("waits quite still when not awake, and asks for the rescue team", () => {
    const pose = []; const r = play({ seed: 1, condition: "unconscious" }, { until: 40, each: (a, t) => { if (t > 6 && pose.length < 1500) pose.push(a.m.body.pos[BONES.handL][1]); } });
    expect(r.a.st.out).toBe(false); expect(r.D.state(0).wants).toBe("extrication"); expect(Math.max(...pose) - Math.min(...pose)).toBeLessThan(0.02); expect(r.D.events.every((e) => e.who === "pit")).toBe(true);
  });
  it("waits when trapped, and comes out once the way is free", () => {
    const r = play({ seed: 1, condition: "trapped" }, { until: 90, each: (a, t, D) => { if (t > 20) D.free(0); if (t < 20) expect(a.st.out).toBe(false); } }); expect(r.a.st.out).toBe(true);
  });
  it("asks for a doctor when winded and sits down first", () => { const r = play({ seed: 4, condition: "winded" }, { until: 90 }); expect(inOrder(r.steps, ["on the ground", "sits down", "gets up"])).toBe("ok"); });
  it("cannot walk: stays in the car and asks for a doctor", () => { const r = play({ seed: 4, condition: { name: "hurt", walk: false, leg: 1 } }, { until: 30 }); expect(r.a.st.out).toBe(false); expect(r.a.st.wants).toBe("medic"); });
});

describe("people, not puppets", () => {
  const print = (seed) => { const r = play({ seed, severity: 0.35 + seed * 0.05 }, { until: 75, boxes: [RAIL(4.6)] }); return r.a.log.map((e) => `${e.step}@${e.t}`).join("|"); };
  it("plays the same crash the same way", () => { expect(print(3)).toBe(print(3)); });
  it("makes ten crashes look like ten people", () => {
    const all = Array.from({ length: 10 }, (_, i) => print(i + 1)); expect(new Set(all).size).toBe(10); const acts = new Set(all.map((s) => s.split("|").map((e) => e.split("@")[0]).join("|"))); expect(acts.size).toBeGreaterThanOrEqual(8);
  });
  it("has something to say, short and different every time", () => {
    for (const [k, L] of Object.entries(RADIO)) { expect(L.length, k).toBeGreaterThanOrEqual(12); expect(new Set(L).size).toBe(L.length); for (const s of L) { expect(s.length).toBeLessThan(48); expect(s).toMatch(/^[A-Z][A-Za-z0-9 ,.'!?]*[.!?]$/); } }
    const heard = []; const D = new DriverScene({ ...road(), seed: 2 }); D.onRadio = (e) => heard.push(e); D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: TURN(), severity: 0.4, byPlayer: true }); for (let t = 0; t < 12; t += DT) D.update(DT, null, null); expect(heard.map((e) => e.who).slice(0, 3)).toEqual(["pit", "driver", "pit"]); expect(heard[0].byPlayer).toBe(true);
  });
  it("shows what it thinks of being pushed off, once, when the player comes by", () => {
    const ctx = { carPos: { x: -7, y: 0.3, z: 0 }, carVel: { x: 0, y: 0, z: 40 }, rivals: null }; let n = 0; const r = play({ seed: 1, hitBy: 0, severity: 0.4 }, { until: 110, boxes: [RAIL(4.6)], ctx, each: (a, t) => { ctx.carPos.z = ((t * 40) % 600) - 300; } }); n = r.steps.filter((s) => s === "gesture").length; expect(n).toBe(1);
  });
});

/** The shape he must not pass through, in the car's axes: the bars of the halo as thin tubes, tub, side boxes and seat back. */
const { HALO, POD } = _test, INSIDE = (x, y, z) => (Math.abs(x) < 0.27 && y > -0.06 && z > -0.33 && z < 0.6) || (Math.abs(x) < 0.235 && y > 0 && y < 0.56 && z >= 0.55 && z < 1.35);
const box = (x, y, z, cx, cy, cz, hx, hy, hz) => { const a = Math.abs(x - cx) - hx, b = Math.abs(y - cy) - hy, c = Math.abs(z - cz) - hz; return Math.hypot(Math.max(a, 0), Math.max(b, 0), Math.max(c, 0)) + Math.min(Math.max(a, b, c), 0); };
function toCar(X, y, z) {
  const x = Math.abs(X); let d = 9;
  if (x > 1.2 || y > 1.1 || Math.abs(z) > 1.6) return d;
  for (let i = 1; i < HALO.length; i++) {
    const [z0, x0, y0] = HALO[i - 1], [z1, x1, y1] = HALO[i], dx = x1 - x0, dy = y1 - y0, dz = z1 - z0, t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy + (z - z0) * dz) / (dx * dx + dy * dy + dz * dz)));
    d = Math.min(d, Math.hypot(Math.max(0, Math.hypot(x - x0 - dx * t, z - z0 - dz * t) - 0.019), y - y0 - dy * t) - 0.018); // twice as wide as tall
  }
  if (INSIDE(X, y, z)) return d;
  let i = 0; while (i < POD.length - 2 && POD[i + 1][0] < z) i++;
  const top = POD[i][1] + (POD[i + 1][1] - POD[i][1]) * Math.max(0, Math.min(1, (z - POD[i][0]) / (POD[i + 1][0] - POD[i][0])));
  return Math.min(d, box(x, y, z, 0, 0.12, 0.22, 0.345, 0.31, 0.76), box(x, y, z, 0.545, top / 2 - 0.08, 0, 0.185, top / 2 + 0.08, 0.68), box(x, y, z, 0, 0.2, -0.36, 0.33, 0.24, 0.27));
}
/** The longest time any one part of the body is deeper than 4 cm in the car or in the ground. */
function clash(info, until) {
  const C = new Float64Array(7 * 20), run = new Float64Array(20), q = info.quat ?? TURN(), th = -2 * Math.atan2(q.z, q.w), c = Math.cos(th), s = Math.sin(th), h = info.pos?.y ?? 0.3; let worst = 0, where = "";
  play(info, { until, each: (a, t, D) => {
    const n = D.capsules(0, C); for (const v of C) if (!Number.isFinite(v)) throw new Error(`lost at ${t.toFixed(1)} s`);
    for (let p = 0; p < n; p++) {
      const o = p * 7, l = Math.hypot(C[o + 3] - C[o], C[o + 4] - C[o + 1], C[o + 5] - C[o + 2]), k = Math.max(1, Math.ceil(l / 0.06)); let d = 9;
      for (let i = 0; i <= k; i++) { const u = i / k, x = C[o] + (C[o + 3] - C[o]) * u, y = C[o + 1] + (C[o + 4] - C[o + 1]) * u, z = C[o + 2] + (C[o + 5] - C[o + 2]) * u; d = Math.min(d, y - C[o + 6], toCar(x * c - (y - h) * s, x * s + (y - h) * c, z) - C[o + 6]); }
      run[p] = d < -0.04 ? run[p] + DT : 0; if (run[p] > worst) { worst = run[p]; where = `part ${p} at ${t.toFixed(1)} s, ${a.log.at(-1)?.step}`; }
    }
  } });
  return [worst, where];
}
describe("no limb through the car", () => {
  const LIES = { "on its wheels": {}, "in flames": { fire: true }, "on its roof": { pos: { x: 0, y: 0.8, z: 0 }, quat: TURN(0, Math.PI) }, "on its left side": { pos: { x: 0, y: 0.95, z: 0 }, quat: TURN(0, Math.PI / 2) }, "on its right side": { pos: { x: 0, y: 0.95, z: 0 }, quat: TURN(0, -Math.PI / 2) } };
  for (const [name, info] of Object.entries(LIES)) it(name, () => { for (const seed of [1, 2, 3]) { const [t, where] = clash({ ...info, seed }, info.fire ? 10 : name === "on its roof" ? 36 : 28); expect(t, `seed ${seed}: ${where}`).toBeLessThan(0.1 + DT); } });
});

describe("arms like a person's", () => {
  const LIES = { "on its wheels": [{}, [RAIL(4.6)]], "in flames": [{ fire: true }], "on its roof": [{ pos: { x: 0, y: 0.8, z: 0 }, quat: TURN(0, Math.PI) }], "on its side": [{ pos: { x: 0, y: 0.95, z: 0 }, quat: TURN(0, Math.PI / 2) }], "winded": [{ condition: "winded" }] };
  const apart = (a, b, c, d) => { let m = 9; for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) m = Math.min(m, Math.hypot(a[0] + (b[0] - a[0]) * i / 8 - c[0] - (d[0] - c[0]) * j / 8, a[1] + (b[1] - a[1]) * i / 8 - c[1] - (d[1] - c[1]) * j / 8, a[2] + (b[2] - a[2]) * i / 8 - c[2] - (d[2] - c[2]) * j / 8)); return m; };
  const A = new Float64Array(3), T = new Float64Array(3), deg = 180 / Math.PI;
  const off = (p, a, b) => { const d = [0, 1, 2].map((k) => b[k] - a[k]), f = Math.max(0, Math.min(1, [0, 1, 2].reduce((n, k) => n + (p[k] - a[k]) * d[k], 0) / d.reduce((n, v) => n + v * v, 0))); return Math.hypot(...[0, 1, 2].map((k) => p[k] - a[k] - d[k] * f)); };
  for (const [name, [info, boxes = []]] of Object.entries(LIES)) it(`${name}: the hands lie on his legs and his chest, never in them`, () => {
    for (const seed of [1, 2]) { let inside = 0, most = [0]; play({ ...info, seed }, { boxes, until: 60, each: (a, t) => {
      const b = a.m.body; let near = false; for (const { palm } of b.limbs) near ||= off(palm, b.pos[BONES.pelvis], b.pos[BONES.neck]) < 0.090 || ["L", "R"].some((s) => off(palm, b.pos[BONES[`thigh${s}`]], b.pos[BONES[`shin${s}`]]) < 0.075 || off(palm, b.pos[BONES[`shin${s}`]], b.pos[BONES[`foot${s}`]]) < 0.055);
      inside = near ? inside + DT : 0; if (inside > most[0]) most = [inside, `${t.toFixed(1)} s, ${a.log.at(-1)?.step}`];
    } }); expect(most[0], `seed ${seed}: ${most[1]}`).toBeLessThan(0.3); }
  });
  for (const [name, [info, boxes = []]] of Object.entries(LIES)) it(`${name}: no wrist bends or twists too far, no forearm goes through the other`, () => {
    for (const seed of info.fire ? [1, 2, 3, 4, 7, 9, 12] : [1, 2]) { const w = { bend: [0], side: [0], roll: [0] }; let cross = 0, most = [0]; play({ ...info, seed }, { boxes, until: 60, each: (a, t) => {
      const b = a.m.body, step = a.log.at(-1)?.step; for (let i = 0; i < 2; i++) { const l = b.limbs[i], h = a.m.hands[i]; if (h.t < h.d) continue;
        const f = [0, 1, 2].map((k) => l.wrist[k] - l.elbow[k]), n = Math.hypot(...f), dot = (u) => Math.max(-1, Math.min(1, (f[0] * u[0] + f[1] * u[1] + f[2] * u[2]) / n)); kit.turn(A, b.rot[l.b.hand], l.arm0); kit.turn(T, b.rot[l.b.hand], l.thumb0);
        const v = { bend: Math.acos(dot(A)) * deg, side: Math.abs(Math.asin(dot(T))) * deg, roll: Math.abs(l.roll) * deg }; for (const k in v) if (v[k] > w[k][0]) w[k] = [v[k], `${t.toFixed(1)} s, ${step}`]; }
      const [l, r] = b.limbs; cross = apart(l.elbow, l.wrist, r.elbow, r.wrist) < 0.060 ? cross + DT : 0; if (cross > most[0]) most = [cross, `${t.toFixed(1)} s, ${step}`];
    } }); expect(w.bend[0], `bend, seed ${seed}: ${w.bend[1]}`).toBeLessThan(112); expect(w.side[0], `sideways, seed ${seed}: ${w.side[1]}`).toBeLessThan(52); expect(w.roll[0], `twist, seed ${seed}: ${w.roll[1]}`).toBeLessThan(140); expect(most[0], `forearms, seed ${seed}: ${most[1]}`).toBeLessThan(0.1 + DT); }
  });
});

describe("on his own two feet", () => {
  const RIDE = { at: 45, vehicle: { x: 6, y: 0.4, z: 9, yaw: 0.4 }, door: [1.25, 0.1], seat: [0.42, 0.44, -0.12], floor: 0.14, side: 1 };
  const CASES = { "to the barrier and waiting": [{}, { boxes: [RAIL(4.6)], until: 75 }], "to the medical car": [{}, { ride: RIDE, until: 80 }], "back over the barrier to it": [{}, { boxes: [RAIL(4.6)], ride: { ...RIDE, at: 62 }, until: 110 }], "limping": [{ condition: "limp" }, { until: 50 }], "running from a fire": [{ fire: true }, { until: 20 }], "after sitting": [{ condition: "winded" }, { until: 70 }] };
  for (const [name, [info, o]] of Object.entries(CASES)) it(`${name}: the feet stay under him`, () => {
    for (const seed of [2, 5]) { let low = 2, far = 0, when = "", up = 0; play({ ...info, seed }, { ...o, each: (a, t) => {
      const m = a.m, B = m.body; if (!m.hipsAuto || !a.st.out || m.flight) up = 0; else up += DT; if (up < 1.6) return; // landing, crouching and getting up go deep into the knees
       const hx = B.pelvis[0], hz = B.pelvis[2], f = m.gait; const d = Math.hypot((f[0].x + f[1].x) / 2 - hx, (f[0].z + f[1].z) / 2 - hz); if (d > far) { far = d; when = `${t.toFixed(1)} s, ${a.log.at(-1)?.step}`; } low = Math.min(low, B.pelvis[1] - m.y);
    } }); expect(far, `seed ${seed}: ${when}`).toBeLessThan(0.5); expect(low, `seed ${seed}`).toBeGreaterThan(0.74); }
  });
});

describe("over the barrier", () => {
  const inside = (p, b, r = 0.02) => Math.abs(p[0] - b.pos[0]) < b.half[0] + r && Math.abs(p[2] - b.pos[2]) < b.half[2] + r && p[1] < b.pos[1] + b.half[1];
  const LEGS = ["shinL", "shinR", "footL", "footR", "toeL", "toeR"].map((n) => BONES[n]);
  it("climbs where his legs have room, not against the end of a taller wall", () => {
    const wall = (z) => ({ pos: [4.6, 0.8, z], half: [0.2, 0.8, 1.5], yaw: 0 }); let over = 0;
    for (let seed = 1; seed <= 8; seed++) { const z0 = seed % 2 ? 2.6 : -2.6, low = { ...RAIL(4.6, 2), pos: [4.6, 0.4, z0] }, tall = [wall(z0 + 3.52), wall(z0 - 3.52)]; let hit = ""; const r = play({ seed }, { boxes: [low, ...tall], until: 60, each: (a, t) => { for (const j of LEGS) for (const b of tall) if (inside(a.m.body.pos[j], b)) hit ||= `${t.toFixed(1)} s, ${a.log.at(-1)?.step}`; } }); expect(hit, `seed ${seed}`).toBe(""); over += r.steps.includes("over the barrier"); }
    expect(over).toBeGreaterThan(2);
  });
  it("climbs over walls and rails, not over a table, a hammock or a foam board", () => {
    for (const tag of ["table", "hammock", "foam_board", "bench"]) {
      const r = play({ seed: 1 }, { until: 60, boxes: [{ ...RAIL(4.6, 2), tag }] });
      expect(r.steps, tag).not.toContain("over the barrier"); expect(inOrder(r.steps, ["on the ground", "safe"]), tag).toBe("ok");
    }
    expect(play({ seed: 1 }, { until: 60, boxes: [{ ...RAIL(4.6, 2), tag: "road_block" }] }).steps).toContain("over the barrier");
  });
  it("stays in front of a wall that carries a fence", () => {
    const fence = { pos: [4.6, 1.9, 0], half: [0.06, 1.1, 14], yaw: 0 }; let hit = "";
    const r = play({ seed: 1 }, { until: 70, boxes: [RAIL(4.6), fence], each: (a, t) => { for (const j of [...LEGS, BONES.pelvis, BONES.head]) if (inside(a.m.body.pos[j], fence, 0)) hit ||= `${t.toFixed(1)} s, ${a.log.at(-1)?.step}`; } });
    expect(r.steps).not.toContain("over the barrier"); expect(inOrder(r.steps, ["on the ground", "safe"])).toBe("ok"); expect(hit).toBe("");
  });
  it("does not climb a barrier that he never reached", () => {
    let at = null, far = 0; const r = play({ seed: 1 }, { until: 90, boxes: [RAIL(4.6)], each: (a, t, D) => {
      if (at) { far = Math.max(far, Math.hypot(a.m.hips.wp[0] - at[0], a.m.hips.wp[2] - at[1])); return; }
      if (a.log.at(-1)?.step === "walks to the barrier" && a.m.x > 2.4) { at = [a.m.hips.wp[0], a.m.hips.wp[2]]; D.own.steer = (id, vx, vz, dt, out) => { out[0] = out[1] = 0; return out; }; } // held up by a crowd of helpers
    } });
    expect(at).toBeTruthy(); expect(r.steps).not.toContain("over the barrier"); expect(far).toBeLessThan(0.6);
  });
  it("does not reach for the car through a block that stands between", () => {
    const D = new DriverScene(road([{ pos: [2, 0.35, 0], half: [0.2, 0.35, 0.5], yaw: 0 }])); expect(D.open(2.6, 0, 1.4, 0)).toBe(false); expect(D.open(2.6, 1.2, 1.4, 1.2)).toBe(true);
  });
  it("comes back further along when a wreck has been put down where he went over", () => {
    const RIDE = { at: 62, vehicle: { x: 2, y: 0.4, z: 11, yaw: 0 }, door: [1.25, 0.1], seat: [0.42, 0.44, -0.12], floor: 0.14, side: 1 }; let back = 0;
    for (let seed = 1; seed <= 4; seed++) {
      let put = null, hit = ""; const r = play({ seed }, { boxes: [RAIL(4.6)], ride: RIDE, until: 125, each: (a, t) => {
        if (!put && a.behind && a.wall) { put = { pos: [a.wall.x + a.wall.nx * 1.3, 0.5, a.wall.z], half: [1.0, 0.5, 1.5] }; a.o.solids.push([...put.pos, 0, ...put.half]); a.o._nx = undefined; }
        if (put) for (const j of [...LEGS, BONES.pelvis]) if (inside(a.m.body.pos[j], put, 0)) hit ||= `${t.toFixed(1)} s, ${a.log.at(-1)?.step}`;
      } });
      expect(put, `seed ${seed}`).toBeTruthy(); expect(hit, `seed ${seed}`).toBe(""); back += r.steps.includes("gets in");
    }
    expect(back).toBe(4);
  });
  it("runs from a fire only as far as there is room to stop", () => {
    for (let seed = 1; seed <= 4; seed++) { const box = [RAIL(6), { pos: [-6, 0.4, 0], half: [0.16, 0.4, 14], yaw: 0 }]; let hit = ""; const r = play({ seed, fire: true }, { boxes: box, until: 18, each: (a, t) => { for (const j of LEGS) for (const b of box) if (inside(a.m.body.pos[j], b)) hit ||= `${t.toFixed(1)} s, ${a.log.at(-1)?.step}`; } }); expect(hit, `seed ${seed}`).toBe(""); expect(clearOf(r.a), `seed ${seed}`).toBeGreaterThan(2.5); }
  });
});

describe("while he waits", () => {
  it("never stands like a statue: something one can see moves every few seconds", () => {
    const longest = (boxes, seed) => {
      let P = null, at = null, look = [0, 0, 1], t = 0, since = 0, worst = 0, seen = 0;
      play({ seed }, { boxes, until: 110, each: (a) => {
        t += DT; const b = a.m.body; P ??= ["head", "handL", "handR", "footL", "footR", "chest"].map((k) => b.pos[BONES[k]]); at ??= P.map((p) => Array.from(p)); const q = b.rot[BONES.head], f = [2 * (q[0] * q[2] + q[3] * q[1]), 2 * (q[1] * q[2] - q[3] * q[0]), 1 - 2 * (q[0] * q[0] + q[1] * q[1])], waits = a.st.wants === "ride"; if (waits) seen++;
        if (!waits || P.some((p, i) => Math.hypot(p[0] - at[i][0], p[1] - at[i][1], p[2] - at[i][2]) > (i ? 0.05 : 0.035)) || f[0] * look[0] + f[1] * look[1] + f[2] * look[2] < Math.cos(0.2)) { since = t; P.forEach((p, i) => { at[i] = Array.from(p); }); look = f; } else worst = Math.max(worst, t - since);
      } });
      expect(seen, `seed ${seed} waits`).toBeGreaterThan(600); return worst;
    };
    for (const boxes of [[], [RAIL(4.6)]]) for (let seed = 1; seed <= 6; seed++) expect(longest(boxes, seed), `seed ${seed}, ${boxes.length ? "behind the barrier" : "in the open"}`).toBeLessThan(4.6);
  });
});

describe("vehicles that drive about", () => {
  const run = (seed, tell) => { // every twelve seconds a truck comes by between him and the medical car, and it never brakes
    const D = new DriverScene({ ...road(), seed: 5 }), truck = { x: 8, z: -40, yaw: 0, spec: { W: 2.4, L: 6 } }, RIDE = { vehicle: { x: 14, y: 0.4, z: 4, yaw: 0 }, door: [-1.25, 0.1], seat: [-0.42, 0.44, -0.12], floor: 0.14, side: -1 }; if (tell) D.vehicles = [truck];
    D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: TURN(), severity: 0.4, seed }); const a = D.actors[0]; let hit = 0, waited = 0;
    for (let t = 0; t < 120 && !a.st.done; t += DT) { const p = (t + seed * 1.3) % 12; truck.z = -30 + 5 * p; if (t > 45 && !a.ride) D.offerRide(0, RIDE); D.update(DT, null, null); const m = a.m; if (Math.abs(m.x - 8) < 1.2 + 0.15 && Math.abs(m.z - truck.z) < 3 + 0.15) hit += DT; if (a.waitsFor) waited += DT; }
    return { hit, waited, steps: a.log.map((e) => e.step) };
  };
  it("has him wait until they have gone by, and then go on", () => {
    let blind = 0, waited = 0; for (let seed = 1; seed <= 8; seed++) { const r = run(seed, true); expect(r.hit, `seed ${seed}`).toBe(0); expect(r.steps, `seed ${seed}`).toContain("gets in"); waited += r.waited; blind += run(seed, false).hit; }
    expect(blind).toBeGreaterThan(0); expect(waited).toBeGreaterThan(0.5); // without looking some of them would have been run over
  });
});

describe("a second car", () => {
  const rival = (x, extra = {}) => ({ pos: { x, y: 0, z: 0 }, quat: TURN(), severity: 0.4, level: 2, carIndex: 3, byPlayer: false, ...extra });
  it("does not keep its driver waiting while the crews are busy with the first", () => {
    const D = new DriverScene({ ...road(), seed: 5 }); D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: TURN(), byPlayer: true, carIndex: -1 }); D.second(rival(9)); for (let t = 0; t < 40; t += DT) D.update(DT, null, null);
    expect(D.state(1).clearOfCar).toBe(true);
    const x = D.state(1).x, steps = D.actors[1].log.length; expect(D.begin(1, { ...rival(9), pos: { x: 9, y: 0.3, z: 0 } })).toBe(true); D.update(DT, null, null); // the crews turn to it at last: he is where he is
    expect(Math.abs(D.state(1).x - x)).toBeLessThan(0.05); expect(D.actors[1].log.length).toBeGreaterThanOrEqual(steps);
  });
  it("is left to the crews when they come at once", () => { const D = new DriverScene({ ...road(), seed: 5 }); D.second(rival(9)); D.begin(0, { ...rival(9), pos: { x: 9, y: 0.3, z: 0 } }); for (let t = 0; t < 6; t += DT) D.update(DT, null, null); expect(D.actors.filter((a) => a.on).length).toBe(1); });
  it("moves with the driver when the crews count the car differently", () => {
    const D = new DriverScene({ ...road(), seed: 5 }); D.second(rival(9)); for (let t = 0; t < 30; t += DT) D.update(DT, null, null); expect(D.state(0).phase).not.toBe("none"); const { x, z } = D.state(0);
    D.begin(1, { ...rival(9), pos: { x: 9, y: 0.3, z: 0 } }); expect(D.state(0).phase).toBe("none"); expect(Math.hypot(D.state(1).x - x, D.state(1).z - z)).toBeLessThan(0.05);
  });
  it("goes over to the other driver and asks, once, and not too close", () => {
    let asked = 0;
    for (const seed of [1, 2, 3, 4]) {
      const D = new DriverScene({ ...road(), seed }); D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: TURN(), severity: 0.35, seed }); D.begin(1, { pos: { x: 7, y: 0.3, z: 3 }, quat: TURN(1), severity: 0.35, seed: seed + 9, carIndex: 2 }); let near = 9;
      for (let t = 0; t < 60; t += DT) { D.update(DT, null, null); const a = D.state(0), b = D.state(1); if (a.clearOfCar && b.clearOfCar) near = Math.min(near, Math.hypot(a.x - b.x, a.z - b.z)); }
      const n = D.actors.reduce((k, a) => k + a.log.filter((e) => e.step === "goes to ask").length, 0); expect(n).toBeLessThan(2); asked += n; expect(near, `seed ${seed}`).toBeGreaterThan(0.55);
    }
    expect(asked).toBeGreaterThan(1);
  });
  it("keeps both drivers out of each other: on the ground, at the barrier and over it", () => {
    for (const [dx, dz, wait, boxes] of [[3.4, 1, 14, []], [3.2, -2, 18, [RAIL(6.4)]], [0, 6.5, 10, [RAIL(2.2)]]]) for (let seed = 1; seed <= 4; seed++) {
      const D = new DriverScene({ ...road(boxes), seed: 5 }); D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: TURN(), severity: 0.4, seed }); let near = 9, both = 0, second = false;
      for (let t = 0; t < 110; t += DT) {
        if (!second && t >= wait) { second = true; D.begin(1, { pos: { x: dx, y: 0.3, z: dz }, quat: TURN(), severity: 0.4, seed: seed + 20, carIndex: 2 }); } D.update(DT, null, null); const [p, q] = D.actors;
        if (second && p.st.out && q.st.out) { near = Math.min(near, Math.hypot(p.m.x - q.m.x, p.m.z - q.m.z)); both++; }
      }
      expect(both).toBeGreaterThan(600); expect(near, `${dx}, ${dz}, seed ${seed}`).toBeGreaterThan(0.75);
    }
  });
});

describe("the blow", () => {
  const drive = (after, call) => {
    const D = new DriverScene({ ...road(), seed: 3 }), car = { x: 0, y: 0.3, z: 0 }, ctx = { carPos: car, carQuat: TURN(), carVel: { x: 0, y: 0, z: 40 }, racing: true, rivals: null, camPos: null }, seen = [];
    for (let t = 0; t < 14; t += DT) { if (t > 2 && t < 2.1) ctx.carVel.z -= (40 - after) * DT / 0.1; else if (t > 2.1 && after < 12) ctx.carVel.z = Math.max(0, ctx.carVel.z - 9 * DT); car.z += ctx.carVel.z * DT; if (call && t > call && !D.actors.some((a) => a.on && !a.knocked)) D.begin(1, { pos: car, quat: ctx.carQuat, severity: 0.5 }); D.update(DT, ctx, null); const a = D.actors.find((b) => b.on); seen.push(a ? { t, k: a.knocked, off: a.m.hands[0].f !== AT.WHEEL, nod: a.m.sNod.x, neck: a.m.neckOff[2], hips: a.m.body.pelvis[2] - car.z, p: [...a.m.body.pos[BONES.head]].map((v, i) => v - [car.x, car.y, car.z][i]) } : { t, k: false, off: false }); }
    return { D, seen };
  };
  it("takes the hands off the wheel at once and throws the head forward, held by the belts", () => {
    const { seen } = drive(9, 0), first = seen.find((s) => s.k); expect(first.t).toBeLessThan(2.12); expect(first.off).toBe(true); const later = seen.filter((s) => s.k && s.t < 3); expect(Math.max(...later.map((s) => s.neck))).toBeGreaterThan(0.06); expect(Math.max(...later.map((s) => s.neck))).toBeLessThan(0.10); const hips = later.map((s) => s.hips); expect(Math.max(...hips) - Math.min(...hips)).toBeLessThan(0.035); // the shoulders go into the belts, the hips stay expect(Math.max(...later.map((s) => s.nod))).toBeGreaterThan(0.1);
  });
  it("goes on driving after a knock: hands back, the usual driver in the seat again", () => { const { D, seen } = drive(27, 0); expect(seen.some((s) => s.k)).toBe(true); expect(D.actors.some((a) => a.on)).toBe(false); });
  it("carries on in one piece when the crew is called, in whatever place", () => {
    const { D, seen } = drive(9, 5); expect(D.actors[1].on).toBe(true); expect(D.actors[1].knocked).toBe(false); const run = seen.filter((s) => s.p); let jump = 0; for (let i = 1; i < run.length; i++) jump = Math.max(jump, Math.hypot(...run[i].p.map((v, k) => v - run[i - 1].p[k]))); expect(jump).toBeLessThan(0.03); // no pop
  });
  it("stays the one who was hit while the wreck slides and then stands, until the crew lets him out", () => {
    const D = new DriverScene({ ...road(), seed: 3 }), car = { x: 0, y: 0.3, z: 0 }, ctx = { carPos: car, carQuat: TURN(), carVel: { x: 0, y: 0, z: 80 }, racing: true, rivals: null, camPos: null }; let hit = 0, stood = 0, gaps = 0;
    for (let t = 0; t < 30 && stood < 11; t += DT) { const v = ctx.carVel; if (t > 2 && t < 2.1) v.z -= 50 * DT / 0.1; else if (t > 2.1) v.z = Math.max(0, v.z - 9 * DT); car.z += v.z * DT; D.update(DT, ctx, null); const on = D.actors.some((a) => a.on); hit ||= on; if (hit && !on) gaps++; if (hit && v.z < 0.1) stood += DT; }
    expect(hit).toBe(true); expect(stood).toBeGreaterThan(10.9); expect(gaps).toBe(0);
  });
  it("leaves hard braking alone", () => { const D = new DriverScene({ ...road(), seed: 3 }), car = { x: 0, y: 0.3, z: 0 }, ctx = { carPos: car, carQuat: TURN(), carVel: { x: 0, y: 0, z: 85 }, racing: true }; for (let t = 0; t < 5; t += DT) { if (t > 1) ctx.carVel.z = Math.max(20, ctx.carVel.z - 58 * DT); car.z += ctx.carVel.z * DT; D.update(DT, ctx, null); expect(D.actors.some((a) => a.on)).toBe(false); } });
});

describe("out of an overturned car", () => {
  const ROOF = { pos: { x: 0, y: 0.8, z: 0 }, quat: TURN(0, Math.PI), overturned: true };
  it("crawls where there is room to get up, and never ends in a barrier", () => {
    const block = (x, z, half) => ({ pos: [x, 0.5, z], half, yaw: 0 }), WALLS = { "a barrier on one side": [block(2.6, 0, [0.22, 0.5, 9])], "a barrier on the other": [block(-2.6, 0, [0.22, 0.5, 9])], "a block straight ahead on both sides": [block(2.7, 0, [0.5, 0.5, 0.5]), block(-2.7, 0, [0.5, 0.5, 0.5])] };
    for (const [name, boxes] of Object.entries(WALLS)) for (let seed = 1; seed <= 6; seed++) {
      let up = 0, inside = 0; play({ ...ROOF, seed }, { boxes, until: 60, each: (a) => { if (!a.onGround || a.log.some((e) => e.step === "walks to the barrier")) return; up += DT; for (const b of boxes) if (Math.abs(a.st.x - b.pos[0]) < b.half[0] + 0.08 && Math.abs(a.st.z - b.pos[2]) < b.half[2] + 0.08) inside += DT; } });
      expect(up, `${name}, seed ${seed}`).toBeGreaterThan(1); expect(inside, `${name}, seed ${seed}`).toBe(0);
    }
  });
});

describe("how he is", () => {
  it("is what the injury model says and nothing else: no word from it, no injury, however hard the blow", () => {
    for (let seed = 1; seed <= 30; seed++) { const D = new DriverScene({ ...road(), seed: 5 }); D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: TURN(), severity: 0.95, seed }); expect(D.actors[0].cond).toBe("ok"); expect(D.actors[0].badLeg).toBe(0); }
  });
  it("follows the level when that is all there is, and the side of the leg as given", () => {
    const as = (condition) => { const D = new DriverScene({ ...road(), seed: 5 }); D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: TURN(), severity: 0.4, seed: 1, condition }); return D.actors[0]; };
    expect(["unhurt", "bruised", "hurt", "serious", "critical", "dead"].map((level) => as({ level }).cond)).toEqual(["ok", "winded", "dizzy", "hurt", "unconscious", "dead"]); expect(as({ level: "dead" }).awake).toBe(false); expect(as({ level: "hurt", name: "limp", leg: 2 }).badLeg).toBe(2);
  });
});

describe("out of gloves, helmet and balaclava", () => {
  it("draws the gloves off by the finger tips, keeps both in one hand and puts them into the helmet", () => {
    let off = 0, stowed = 0, kept = 0;
    for (let seed = 1; seed <= 12; seed++) {
      let was = [0, 0], last = null, both = false, shown = 0; const r = play({ seed }, { boxes: [RAIL(9)], until: 110, each: (a) => {
        const m = a.m, L = m.props.gloveL, R = m.props.gloveR;
        for (const i of [0, 1]) if (m.bare[i] && !was[i]) { const g = i ? R : L; expect(g.on, `seed ${seed}: hand ${i} is bare and there is no glove`).toBe(true); const tip = m.body.pos[i ? BONES.handR : BONES.handL]; expect(Math.hypot(...tip.map((v, k) => v - g.wp[k]))).toBeLessThan(0.23); expect(Math.hypot(...m.body.limbs[1 - i].palm.map((v, k) => v - g.wp[k])), "the other hand is there").toBeLessThan(0.13); }
        was = [...m.bare]; const n = (L.on ? 1 : 0) + (R.on ? 1 : 0); if (n === 2 && L.f === AT.HAND_R && R.f === AT.HAND_R) both = true;
        for (const g of [L, R]) if (g.on && g.held > 1.5) { const down = kit.turn(kit.V(), g.wq, kit.V(-1, 0, 0)); expect(down[1], "it hangs").toBeLessThan(-0.8); shown += DT; }
        if (last && last > n) { expect(m.props.helmet.f, "into the helmet").toBe(AT.HAND_L); stowed++; } last = n;
      } });
      if (r.a.m.bare[0]) { off++; expect(r.a.m.bare[1]).toBe(1); expect(both, `seed ${seed}`).toBe(true); expect(shown).toBeGreaterThan(1); if (r.a.m.props.gloveL.on) kept++; }
    }
    expect(off).toBeGreaterThan(4); expect(stowed).toBeGreaterThan(2); expect(stowed + kept).toBe(off);
  });
  it("wipes the visor and hangs his head while he sits", () => {
    let near = 0, low = 9, high = -9; play({ seed: 4, condition: "winded" }, { until: 60, each: (a) => { if (!a.sitting) return; const H = a.m.frames[AT.HEAD]; for (const h of a.m.hands) if (Math.hypot(...h.wp.map((v, k) => v - H.p[k])) < 0.24) near += DT; const f = kit.turn(kit.V(), H.q, kit.V(0, 0, 1)); low = Math.min(low, f[1]); high = Math.max(high, f[1]); } });
    expect(near).toBeGreaterThan(0.5); expect(low).toBeLessThan(-0.35); expect(high).toBeGreaterThan(-0.15);
  });
});

describe("the book", () => {
  it("never sits like a doll: something moves every few seconds", () => {
    let was = null, still = 0, most = 0, sat = 0; play({ condition: "winded", seed: 4 }, { until: 60, each: (a) => { if (!a.sitting) { was = null; return; } sat += DT; const p = [...a.m.frames[AT.HEAD].p, ...a.m.hands[0].wp, ...a.m.hands[1].wp]; if (was && p.every((v, i) => Math.abs(v - was[i]) < 0.012)) still += DT; else { still = 0; was = p; } most = Math.max(most, still); } });
    expect(sat).toBeGreaterThan(6); expect(most).toBeLessThan(4);
  });
  it("asks the crew to keep the place free where he will come out, and gives it back", () => {
    const D = new DriverScene({ ...road(), seed: 2 }), kept = new Map(); let most = 0; const own = D.own, sp = { clear: (...a) => own.clear(...a), path: (...a) => own.path(...a), steer: (id, vx, vz, dt, out) => { out[0] = vx; out[1] = vz; return out; }, body: () => {}, rank: () => {}, drop: () => {}, keep: (id, ...a) => kept.set(id, a), unkeep: (id) => kept.delete(id), bodies: [] };
    D.begin(0, { pos: { x: 0, y: 0.8, z: 0 }, quat: TURN(0, Math.PI), overturned: true, severity: 0.4 }); for (let t = 0; t < 60; t += DT) { D.update(DT, null, sp); most = Math.max(most, kept.size); } expect(most).toBe(1); expect(kept.size).toBe(0);
  });
  it("answers for an empty place and clears everything at a restart", () => { const D = new DriverScene({ ...road() }); expect(D.state(0).phase).toBe("none"); for (let i = 0; i < DRIVER_SLOTS; i++) D.begin(i, { pos: { x: i * 8, y: 0.3, z: 0 } }); expect(D.begin(DRIVER_SLOTS, { pos: { x: 0, y: 0, z: 0 } })).toBe(false); for (let i = 0; i < 90; i++) D.update(DT, null, null); D.reset(); for (let i = 0; i < DRIVER_SLOTS; i++) expect(D.state(i).phase).toBe("none"); expect(D.events.length).toBe(0); });
  it("says where to stand and what is needed", () => { const D = new DriverScene({ ...road() }); D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: TURN(), severity: 0.3 }); const d = D.door(0); expect(Math.abs(d.x)).toBeGreaterThan(2); for (let t = 0; t < 40; t += DT) { D.update(DT, null, null); expect(["nothing", "marshal", "medic", "extrication", "ride"]).toContain(D.state(0).wants); } });
  it("keeps to the space the crew hands over", () => { const seen = new Set(), D = new DriverScene({ ...road(), seed: 2 }); const sp = D.own, book = { clear: (...a) => sp.clear(...a), path: (...a) => sp.path(...a), steer: (id, vx, vz, dt, out) => { out[0] = vx; out[1] = vz; return out; }, body: (id) => seen.add(id), rank: () => {}, drop: (id) => seen.delete(id), bodies: [] }; D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: TURN(), severity: 0.3 }); for (let t = 0; t < 40; t += DT) D.update(DT, null, book); expect(seen.size).toBe(1); D.end(0); expect(seen.size).toBe(0); });
});
