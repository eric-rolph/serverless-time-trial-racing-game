import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import * as THREE from "../public/vendor/three.module.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PitBoard } from "../public/js/pit-board.js";
import { garageWalls } from "../public/js/pit-garage.js";
import { PitCrew } from "../public/js/pit-crew.js";
import { PitStops } from "../public/js/pit-stops.js";
import { WheelWork } from "../public/js/pit-work-timing.js";
import { Body, GRIP } from "../public/js/pit-body.js";
import { PitStaff } from "../public/js/pit-staff.js";
import { PitRoom, STACKS, STOOLS } from "../public/js/pit-room.js";
import { BODY, BONE, standingFrames, unfold } from "../public/js/pit-figures.js";

const DT = 1 / 60, STOP = 2.45, START = [0.18, 0.3, 0.22, 0.34];

const kit = unfold(new Uint8Array(gunzipSync(readFileSync(new URL("../public/models/pit.bin", import.meta.url)))).buffer);
const ARM = [...new Set(kit.index.subarray(kit.parts[15].start, kit.parts[15].start + kit.parts[15].count))].map((v) => [0, 1, 2].map((k) => kit.position[v * 4 + k] / 4096).concat(kit.skin[v * 4]));
const JACK = ARM.filter((p) => p[1] < 0.15);

/** A whole stop: the car rolls in, stands `at` metres past the mark, is served and leaves. */
function stop({ side = 1, at = 0.1, out = 0, yaw = 0, last = STOP, hurt = false, missingNose = false, dec = 9, each }) {
  const crew = new PitCrew(1, side, hurt), c = Math.cos(yaw), s = Math.sin(yaw);
  const car = { near: false, x: out, z: hurt ? -75 : -50, y: 0.3, yaw, v: 20, lift: 0, hurt, coming: false, serving: false, released: false, unseen: false, prog: 0, corner: [0, 0, 0, 0], wheels: [0, 1, 2, 3].map(() => [0, 0, 0]) };
  let t = 0, served = -1, gone = -1;
  for (let n = 0; n < 60 * (hurt ? 13 : 9); n++, t += DT) {
    car.coming = t > 0.5 && gone < 0;
    if (served < 0 && gone < 0) { car.v = Math.min(20, Math.sqrt(Math.max(0, 2 * dec * (at - car.z))) + 0.05); car.z += car.v * DT; if (car.v < 1.35) served = 0; }
    else if (gone < 0) {
      served += DT; car.v = Math.max(0, car.v - dec * DT); car.z += car.v * DT; car.serving = served < last; car.prog = Math.min(1, served / last); car.lift = served > 0.15 && served < last - 0.2 ? 0.095 : 0;
      for (let k = 0; k < 4; k++) car.corner[k] = Math.min(1, Math.max(0, (served - START[k]) / 1.75));
      if (served >= last) { gone = 0; car.released = true; }
    } else { gone += DT; car.v += 9 * DT; car.z += car.v * DT; }
    car.near = Math.abs(car.z) < 16;
    if (missingNose) {
      car.missingNose = !car.released;
      car.wingSwap = true;
      car.serviceDuration = last;
    }
    car.wheels.forEach((w, k) => { const g = k % 2 ? -1 : 1, e = k < 2 ? 1 : -1; w[0] = car.x + c * g * 0.84 + s * e * 1.3; w[1] = 0.335 + car.lift; w[2] = car.z - s * g * 0.84 + c * e * 1.3; });
    crew.update(DT, car); for (const b of crew.people) if (!b.f.every(Number.isFinite)) throw new Error("a body without a place");
    each(crew, car, t, served);
  }
}

const wrist = (body, k) => { const o = (BONE.ARM + k * BONE.SIDE + 4) * 12; return [body.f[o + 9], body.f[o + 10], body.f[o + 11]]; };
const held = (h) => [0, 1, 2].map((i) => h.now[i] - h.now[6 + i] * 0.078 - h.now[3 + i] * 0.030);
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe("pit crew movement", () => {
  it("puts the air puff at the posed wheel nut even when the car stops past the box", () => {
    const p = new THREE.Vector3(), dir = new THREE.Vector3();
    const player = new THREE.Object3D();
    player.rotation.y = -.8;
    const origin = new THREE.Vector3(128, 9.32, -945);
    const playerWheels = [0, 1, 2, 3].map(k => ({
      position: new THREE.Vector3(k & 1 ? .84 : -.84, 0, k < 2 ? 1.3 : -1.3)
        .applyQuaternion(player.quaternion).add(origin),
    }));
    const stop = { player, playerWheels, _order: [1, 0, 3, 2], box: { serving: true } };
    for (let k = 0; k < 4; k++) {
      expect(PitStops.prototype.nozzle.call(stop, k, p, dir)).toBe(true);
      const u = p.clone().sub(origin).applyQuaternion(player.quaternion.clone().invert());
      expect(u.x).toBeCloseTo((k & 1 ? -1 : 1) * .958, 5);
      expect(u.z).toBeCloseTo(k < 2 ? 1.3 : -1.3, 5);
      expect(dir.length()).toBeCloseTo(1, 6);
      expect(dir.dot(p.clone().sub(playerWheels[k ^ 1].position))).toBeGreaterThan(.11);
    }
    stop.box.serving = false;
    expect(PitStops.prototype.nozzle.call(stop, 0, p, dir)).toBe(false);
  });

  it("starts the gun sound with the socket on the nut, on each side of the car", () => {
    for (const side of [-1, 1]) {
      const work = new WheelWork(), hits = [];
      stop({ side, at: .14, yaw: .04, each: (crew, car) => {
        if (!car.serving) return;
        for (let k = 0; k < 4; ++k) {
          if (!work.step(k, car.corner[k], 1.75, {}, true)) continue;
          const q = crew.corners[k];
          hits.push([k, q.fire, Math.hypot(q.gun[9] - q.x - q.ox * .118, q.gun[10] - q.y, q.gun[11] - q.z - q.oz * .118)]);
        }
      }});
      expect(hits).toHaveLength(8);
      for (const [, firing, miss] of hits) {
        expect(firing).toBe(1);
        expect(miss).toBeLessThan(.015);
      }
    }
  });

  const stance = { hip: 0.875, back: 0, lean: 0.03, left: [0.12, 0.13, 0.16, 0], right: [-0.12, 0.09, -0.16, 0] };
  it("spawns away from the origin with both resting hands on a valid rig", () => {
    const body = new Body();
    body.place(4, 6, 0.4, stance);
    body.rest(0); body.rest(1, "knee");
    const f = body.solve(DT);
    expect(Math.hypot(f[9] - 4, f[11] - 6)).toBeLessThan(0.001);
    expect(f[10]).toBeGreaterThan(0.85);
    for (const side of [0, 1]) {
      const wrist = (BONE.ARM + side * BONE.SIDE + 4) * 12;
      for (const axis of [0, 3, 6]) expect(Math.hypot(...f.slice(wrist + axis, wrist + axis + 3))).toBeCloseTo(1, 6);
    }
  });
  it("turns the palm over without collapsing the glove and closes the fingers on contact", () => {
    const body = new Body(), hand = body.hands[0], w = (BONE.ARM + 4) * 12;
    body.place(0, 0, 0, stance);
    for (let tick = 0; tick <= 24; tick++) {
      const prev = body.f.slice(w, w + 3), roll = hand.roll;
      body.hold(0, tick ? "gun" : "ready", 0.24, 1.12, tick ? 0.30 : 0.18, tick ? 1 : -1, 0, 0, 0, 0, 1, tick ? GRIP.TUBE : GRIP.OPEN, 0.4);
      body.rest(1);
      const f = body.solve(DT);
      for (const axis of [0, 3, 6]) expect(Math.hypot(...f.slice(w + axis, w + axis + 3))).toBeCloseTo(1, 6);
      if (tick) {
        expect(far(prev, f.slice(w, w + 3))).toBeLessThan(0.22);
        expect(Math.abs(hand.roll - roll)).toBeLessThan(0.151);
      }
      expect(far(wrist(body, 0), held(hand))).toBeLessThan(0.001);
      if (tick === 12) expect(Math.max(...hand.curl)).toBeLessThan(0.1);
      if (tick === 16) expect(hand.curl[0]).toBeGreaterThan(hand.curl[2]);
    }
    expect(Array.from(hand.curl)).toEqual(GRIP.TUBE);
    expect(Array.from(hand.now)).toEqual(Array.from(hand.to));
  });
  it("swings the opposite wrist and shoulder with each stride", () => {
    const body = new Body();
    let left = 0, right = 0;
    for (let tick = 0; tick < 180; tick++) {
      body.place(0, 1.3 * tick * DT, 0, stance);
      body.rest(0); body.rest(1);
      const f = body.solve(DT), lead = body.feet[1].z - body.feet[0].z;
      if (tick < 60 || Math.abs(lead) < 0.35) continue;
      const direction = Math.sign(lead);
      if (lead > 0) left++; else right++;
      expect(direction * (wrist(body, 0)[2] - wrist(body, 1)[2])).toBeGreaterThan(0);
      expect(direction * f[BONE.TORSO * 12 + 2]).toBeGreaterThan(0);
    }
    expect(Math.min(left, right)).toBeGreaterThan(10);
  });
  for (const hz of [30, 60]) for (const speed of [0, 1.3, 1.75, 2.6]) {
    it(`keeps the rig in reach at ${speed} m/s and ${hz} Hz, with flight only at a run`, () => {
      const body = new Body();
      if (speed === 0) body.floor = 0.37; // turn on a raised support
      let low = Infinity, high = -Infinity, lag = 0, steps = 0, flight = 0;
      for (let frame = 0; frame <= hz * 4; frame++) {
        const yaw = frame / hz * (speed ? 0.4 : 1), x = speed / 0.4 * (1 - Math.cos(yaw)), z = speed / 0.4 * Math.sin(yaw);
        body.place(x, z, yaw, stance);
        body.rest(0); body.rest(1);
        const f = body.solve(1 / hz);
        if (frame < hz) continue; // three seconds at a steady pace
        lag = Math.max(lag, Math.hypot(f[9] - x, f[11] - z));
        let ground = Infinity;
        for (let k = 0; k < 2; k++) {
          if (body.feet[k].t === 0) steps++;
          // Use the actual ankle transform, undo its bind angle, then measure heel, ball and toe.
          const o = (BONE.LEG + k * BONE.SIDE + 4) * 12, angle = (k ? -1 : 1) * BODY.LEG_OUT;
          const up = Math.sin(angle) * f[o + 1] + Math.cos(angle) * f[o + 4], ahead = f[o + 7];
          const sole = f[o + 10] - body.floor + Math.min(-0.09 * up - 0.07 * ahead, -0.09 * up + 0.11 * ahead, -0.072 * up + 0.172 * ahead);
          ground = Math.min(ground, sole);
        }
        low = Math.min(low, ground); high = Math.max(high, ground);
        if (ground > 0.001) flight++;
      }
      expect(low).toBeGreaterThan(-0.001);
      expect(lag).toBeLessThan(0.09);
      expect(steps).toBeGreaterThan(3);
      if (speed < 2) expect(high).toBeLessThan(0.001);
      else {
        expect(flight).toBeGreaterThan(0);
        expect(flight).toBeLessThan(hz * 1.5);
        expect(steps).toBeLessThan(15);
      }
    });
  }
});

describe("a pit stop", () => {
  for (const [name, how] of Object.entries({ "on the mark": {}, "garages on the right": { side: -1, at: -0.4 }, "two metres long and crooked": { at: 2.0, out: 0.3, yaw: -0.08 } })) {
    it(`${name}: hands stay on wheels and guns while the car is served`, () => {
      let most = 0, frames = 0;
      stop({ ...how, each: (crew, car, t, served) => {
        if (served < 0.25 || !car.serving) return; frames++;
        for (let i = 0; i < 12; i++) for (let k = 0; k < 2; k++) { const b = crew.people[i], h = b.hands[k]; if (!h.free && (h.key === "wheel" || h.key === "gun")) most = Math.max(most, far(wrist(b, k), held(h))); }
      } });
      expect(frames).toBeGreaterThan(100); expect(most).toBeLessThan(0.02);
    });
  }

  // nobody knows where and how hard he will stop: whatever he does, people and tools walk, they do not jump
  for (const side of [1, -1]) for (const [name, how] of Object.entries({ "a normal stop": {}, "a soft one": { dec: 4 }, "a hard one": { dec: 13 }, "one too short": { at: -1.5 }, "one too long and crooked": { at: 2.0, out: 0.3, yaw: -0.08 } })) for (const hurt of [false, true]) {
    it(`${name}${hurt ? " with a bent nose" : ""}, garages on the ${side > 0 ? "left" : "right"}: nothing moves more than 4 cm in a tick while the car comes to a stop`, () => {
      let was = null, most = 0, what = "", ticks = 0;
      stop({ side, hurt, last: hurt ? 4.7 : STOP, ...how, each: (crew, car, t, served) => {
        const now = [], add = (n, f, x, y, z) => now.push([n, f[9] + f[0] * x + f[3] * y + f[6] * z, f[10] + f[1] * x + f[4] * y + f[7] * z, f[11] + f[2] * x + f[5] * y + f[8] * z]);
        crew.people.forEach((b, i) => { for (const [n, o] of [["hip", BONE.PELVIS], ["chest", BONE.TORSO], ["head", BONE.HEAD], ["left hand", BONE.ARM + 4], ["right hand", BONE.ARM + BONE.SIDE + 4]]) add(`${n} of ${i}`, b.f.subarray(o * 12, o * 12 + 12), 0, 0, 0); });
        crew.corners.forEach((q, k) => { add(`gun ${k}`, q.gun, 0, 0, 0); now.push([`new wheel ${k}`, q.fresh.x, q.fresh.y, q.fresh.z]); }); crew.jack.forEach((f, k) => { add(`jack ${k}`, f, 0, 0, 0); add(`handle ${k}`, f, 0, 0.985, -0.686); });
        if (hurt) now.push(["new nose", crew.wing.neu.x, crew.wing.neu.y, crew.wing.neu.z]);
        if (was && car.near && car.v < 3 && served < 0.5) { ticks++; now.forEach((p, i) => { const d = far(p.slice(1), was[i].slice(1)); if (!(d <= most)) { most = d; what = `${p[0]} at ${served.toFixed(2)}`; } }); }
        was = now;
      } });
      expect(ticks).toBeGreaterThan(30); expect(most, what).toBeLessThan(0.0405);
    });
  }

  it("the jacks stay above the ground, and their handles in front of those who pull them", () => {
    for (const side of [1, -1]) for (const hurt of [false, true]) {
      let low = 9, bar = 9;
      stop({ side, hurt, last: hurt ? 4.7 : STOP, each: (crew, car) => {
        if (!car.near) return;
        crew.jack.forEach((f, k) => {
          for (const [x, y, z, arm] of JACK) { const m = arm ? crew.pads[k] : f; low = Math.min(low, m[10] + m[1] * x + m[4] * y + m[7] * z); }
          const h = crew.people[12 + k].f; bar = Math.min(bar, (f[9] + f[3] * 0.985 - f[6] * 0.686 - h[9]) * Math.sin(crew.people[12 + k].yaw) + (f[11] + f[5] * 0.985 - f[8] * 0.686 - h[11]) * Math.cos(crew.people[12 + k].yaw));
        });
      } });
      expect(low).toBeGreaterThan(-0.002); expect(bar).toBeGreaterThan(0.18);
    }
  });

  it("the rear jack carries the tail: its arm ends at the underside, while the car stands and while it hangs", () => {
    const rest = new Map();
    stop({ each: (crew, car) => {
      if (!car.near || car.v > 0.01 || !car.serving) return;
      let top = -9;
      for (const [x, y, z, arm] of ARM) if (arm) top = Math.max(top, crew.pads[1][10] + crew.pads[1][1] * x + crew.pads[1][4] * y + crew.pads[1][7] * z);
      if (crew.pull[1] > 0.99 && car.lift > 0.09) rest.set("up", top - (car.y + car.lift));
    } });
    expect(rest.get("up")).toBeGreaterThan(0.03); // the tail is 0.05 above the car's origin there
    expect(rest.get("up")).toBeLessThan(0.07);
  });

  it("a foot on the ground does not slide", () => {
    let was = null, most = 0;
    stop({ each: (crew) => {
      const now = crew.people.flatMap((b) => b.feet.map((f) => [f.x, f.z, f.t < 1]));
      if (was) now.forEach((f, i) => { if (!f[2] && !was[i][2]) most = Math.max(most, Math.hypot(f[0] - was[i][0], f[1] - was[i][1])); });
      was = now;
    } });
    expect(most).toBeLessThan(1e-9);
  });

  it("wheels do not pass through each other, the car or the guns, and the new ones end on their hubs", () => {
    let last = null;
    stop({ each: (crew, car) => {
      if (!car.serving) return; last = crew;
      for (const q of crew.corners) {
        const apart = Math.hypot(q.old.x - q.fresh.x, q.old.z - q.fresh.z);
        if (q.p > 0.3 && !q.fresh.on) expect(apart).toBeGreaterThan(0.40);
        if (q.old.away > 0.5) expect((q.old.x - q.x) * q.g).toBeGreaterThan(0.33);
        const tip = Math.abs(q.gun[9] - q.x) - 0.118; // how far the gun is from the nut
        if (q.p > 0.42 && q.p < 0.6) expect(tip).toBeGreaterThan(0.35);
        if ((q.p > 0.12 && q.p < 0.28) || (q.p > 0.75 && q.p < 0.89)) expect(tip).toBeLessThan(0.02);
      }
    } });
    for (const q of last.corners) { expect(q.fresh.on).toBe(true); expect(Math.hypot(q.fresh.x - q.x, q.fresh.y - q.y, q.fresh.z - q.z)).toBeLessThan(1e-6); }
  });

  it("nobody stands in the way of the car when it is let go, and nobody inside a colleague", () => {
    let close = 9, road = 9;
    stop({ each: (crew, car, t) => {
      const at = crew.people.map((b) => [b.f[24 + 9] + b.f[24 + 3] * 0.2, b.f[24 + 10] + b.f[24 + 4] * 0.2, b.f[24 + 11] + b.f[24 + 5] * 0.2]);
      if (t > 1) for (let i = 0; i < at.length; i++) for (let j = 0; j < i; j++) close = Math.min(close, far(at[i], at[j]));
      if (car.released) for (const p of at) if (p[2] > car.z - 2 && p[2] < car.z + 2.6) road = Math.min(road, Math.abs(p[0] - car.x));
    } });
    expect(close).toBeGreaterThan(0.34); expect(road).toBeGreaterThan(1.05);
  });
});

describe("a stop with a bent nose", () => {
  it("counts a lifted sole against its floor and ignores absent carriers", () => {
    const work = new WheelWork(), audio = { playRepair: vi.fn() };
    const crew = new PitCrew(1, 1, true);
    crew.wing.on = crew.wing.side = true;
    const body = crew.people[15], shoe = body.feet[0], outgoing = crew.people[17].feet[0];
    body.floor = .12;
    const pose = (t, height) => {
      shoe.y = body.floor + height;
      shoe.t = outgoing.t = height > 0 ? .5 : 1;
      outgoing.y = height * 4;
      work.repair({ state: "servicing", serviceDuration: 5.05, serviceElapsed: t,
        repairSec: 2.5, wingSwapActive: true }, audio, true, null, true, crew);
    };
    pose(1.5, .008); // a small shuffle on the raised lip
    pose(1.7, 0);
    expect(audio.playRepair).not.toHaveBeenCalled();
    pose(2.1, .05);
    pose(2.3, 0);
    expect(audio.playRepair).toHaveBeenCalledExactlyOnceWith("step", true, { x: shoe.x, y: body.floor, z: shoe.z }, 0);
  });

  it.each([1, -1])("keeps the outgoing pair clear when the whole nose was lost on side %i", side => {
    const work = new WheelWork(), actions = [];
    const frame = { x: 318, y: 6.1, z: -14, c: Math.cos(-1.1), s: Math.sin(-1.1) };
    const origin = new THREE.Vector3(frame.x, frame.y, frame.z);
    let posed, steps = 0, carried = 0, miss = 0, closest = Infinity;
    const audio = { playRepair(name, cockpit, position, index) {
      if (name !== "step") { actions.push(name); return; }
      expect(index).toBeLessThan(2);
      const at = new THREE.Vector3().copy(position).sub(origin)
        .applyAxisAngle(new THREE.Vector3(0, 1, 0), 1.1);
      const body = posed.people[15 + index];
      const landing = body.feet.find(f => at.distanceTo(f) < .001);
      expect(landing).toBeDefined();
      expect(landing.y).toBeCloseTo(body.floor, 6);
      ++steps;
    } };
    const last = 4.7;
    stop({ side, hurt: true, missingNose: true, last, each(crew, car, t, elapsed) {
      if (!(car.serving || car.released)) return;
      posed = crew;
      for (const i of [17, 18]) {
        const b = crew.people[i];
        for (const hand of b.hands) expect(hand.key).not.toBe("wing");
        for (let j = 0; j < i; ++j) closest = Math.min(closest, far(b.hip, crew.people[j].hip));
      }
      if (!car.serving) return;
      work.repair({ state: "servicing", repairSec: 2.5, serviceElapsed: elapsed,
        serviceDuration: last, wingSwapActive: true }, audio, false, origin, true, crew, frame);
      if (crew.wing.w > .42 && crew.wing.w < .88) {
        for (const b of crew.people.slice(15, 17)) for (let k = 0; k < 2; ++k) {
          expect(b.hands[k].key).toBe("wing");
          miss = Math.max(miss, far(wrist(b, k), held(b.hands[k])));
          ++carried;
        }
      }
    } });
    expect(actions).toEqual(["seat", "fasten"]);
    expect(steps).toBeGreaterThan(0);
    expect(carried).toBeGreaterThan(400);
    expect(miss).toBeLessThan(.05);
    expect(closest).toBeGreaterThan(.3);
  });

  const ends = (U, half) => [1, -1].map((g) => [U.x + Math.cos(U.yaw) * g * half, U.y, U.z - Math.sin(U.yaw) * g * half]);
  for (const side of [1, -1]) it(`garages on the ${side > 0 ? "left" : "right"}: the old one goes, the new one comes, and both are in somebody's hands all the time`, () => {
    let miss = 0, close = 9, noses = 9, home = 9, road = 9, moved = 0;
    stop({ side, last: 4.7, hurt: true, each: (crew, car, t, served) => {
      const W = crew.wing, at = crew.people.map((b) => [b.f[24 + 9] + b.f[24 + 3] * 0.2, b.f[24 + 10] + b.f[24 + 4] * 0.2, b.f[24 + 11] + b.f[24 + 5] * 0.2]);
      if (served > 0) for (let i = 0; i < at.length; i++) for (let j = 0; j < i; j++) close = Math.min(close, far(at[i], at[j]));
      if (car.released) { for (const p of at) if (p[2] > car.z - 2 && p[2] < car.z + 2.6) road = Math.min(road, Math.abs(p[0] - car.x)); return; }
      if (!car.serving || !W.on) return;
      const carried = [...(W.w > 0.27 ? [[crew.people[17], W.old], [crew.people[18], W.old]] : []), ...(W.w > 0.42 && W.w < 0.88 ? [[crew.people[15], W.neu], [crew.people[16], W.neu]] : [])];
      for (const [b] of carried) for (let k = 0; k < 2; k++) { expect(b.hands[k].key).toBe("wing"); miss = Math.max(miss, far(wrist(b, k), held(b.hands[k]))); }
      if (W.w > 0.2) { moved = Math.max(moved, Math.abs(W.old.x)); for (const a of ends(W.old, 0.95)) for (const b of ends(W.neu, 0.95)) noses = Math.min(noses, far(a, b)); }
      if (W.w > 0.88) home = Math.hypot(W.neu.x - car.x - Math.sin(car.yaw) * W.pivot[2], W.neu.z - car.z - Math.cos(car.yaw) * W.pivot[2]);
    } });
    expect(miss).toBeLessThan(0.05); expect(moved).toBeGreaterThan(1.5); expect(home).toBeLessThan(1e-3);
    expect(noses).toBeGreaterThan(0.5); expect(close).toBeGreaterThan(0.3); expect(road).toBeGreaterThan(1.05);
  });

  it("without a bent nose the two beside the spare one stay where they are", () => {
    let most = 0, from = null;
    stop({ hurt: false, each: (crew) => { expect(crew.people).toHaveLength(15); most = Math.max(most, crew.wing.w); from ??= crew; } });
    expect(most).toBe(0);
  });
});

describe("the board at the wall", () => {
  beforeAll(() => vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ fillRect() {}, fillText() {}, measureText: () => ({ width: 100 }) }) }) }));
  afterAll(() => vi.unstubAllGlobals());
  for (const side of [1, -1]) it(`garages on the ${side > 0 ? "left" : "right"}: it goes out over the wall and back without leaving his hands`, () => {
    const at = { x: -side * 3.3, y: 0.6, z: -16, wall: 1.8 }, board = new PitBoard({ THREE, sideX: side, at }), staff = new PitStaff([{ ...at, yaw: -side * Math.PI / 2, board: 1.8 }]), man = staff.people[0];
    staff.give(board); man.row = 0; let miss = 0, out = 0, low = 9;
    for (let n = 0; n < 480; n++) {
      board.update(DT, n > 90 && n < 300 ? [at.x - side * 12, at.z - 60] : null); staff.update(DT, { body() {} }, [at.x, at.z + 5], null);
      if (n > 40) for (let k = 0; k < 2; k++) miss = Math.max(miss, far(wrist(man.body, k), held(man.body.hands[k])));
      const over = (board.mesh.position.x - at.x) * -side; out = Math.max(out, over); if (over > 0.6) low = Math.min(low, board.mesh.position.y - 0.46);
    }
    expect(miss).toBeLessThan(0.03); expect(out).toBeGreaterThan(1.1); expect(low).toBeGreaterThan(1.8); expect(board.out).toBe(0);
  });
});

describe("the file of the bodies", () => {
  it("holds six kinds in three steps, each smaller than the one before", () => {
    expect(kit.parts).toHaveLength(18);
    for (let k = 0; k < 6; k++) { const n = kit.parts.slice(k * 3, k * 3 + 3).map((p) => p.count / 3); expect(n[0]).toBeGreaterThan(n[1] * 2); expect(n[1]).toBeGreaterThan(n[2] * 2); }
    expect(kit.index.reduce((a, b) => Math.max(a, b), 0)).toBeLessThan(kit.position.length / 4);
  });
  it("gives every vertex its whole weight on bones that exist", () => {
    let bad = 0; for (let i = 0; i < kit.weight.length; i += 4) { if (kit.weight[i] + kit.weight[i + 1] + kit.weight[i + 2] + kit.weight[i + 3] !== 255) bad++; for (let k = 0; k < 4; k++) if (kit.skin[i + k] > 30) bad++; }
    expect(bad).toBe(0); expect(standingFrames()).toHaveLength(31 * 12);
  });
});

describe("garages", () => {
  it("are fitted out in the colours of their teams, and the signs keep theirs", () => {
    const pen = new Proxy({}, { get: (o, k) => o[k] ?? (() => ({ addColorStop() {}, width: 10 })), set: (o, k, v) => { o[k] = v; return true; } });
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => pen }) });
    const { geo } = garageWalls([{ x: 0, wide: 6.5, team: 1, tint: [0.5, 0.6, 0.7] }, { x: 7, wide: 6.5, team: 2 }]), c = geo.attributes.color;
    expect(c.count).toBe(geo.attributes.position.count);
    const of = (from, to) => new Set(Array.from({ length: to - from }, (_, i) => c.getX(from + i).toFixed(1)));
    expect(of(0, c.count / 2)).toEqual(new Set(["0.5", "1.0"]));
    expect(of(c.count / 2, c.count)).toEqual(new Set(["1.0"]));
    vi.unstubAllGlobals();
  });
});

describe("the crew between two stops", () => {
  const blank = () => ({ near: false, x: 0, z: -400, y: 0.3, yaw: 0, v: 0, lift: 0, coming: false, serving: false, released: false, unseen: false, home: true, prog: 0, corner: [0, 0, 0, 0], wheels: [0, 1, 2, 3].map(() => [0, 0, 0]) });
  const team = (side) => { const crew = new PitCrew(1, side, true); crew.room.open = true; return crew; };
  const ground = (f) => [f[9], f[11]];
  function expectSeated(crew) {
    // Count distinct occupants at the actual stool locations. The wheel
    // operators' support heights vary with the floor and thigh shape.
    const seats = new Set();
    for (const b of crew.people.slice(0, 12)) {
      const [x, y, z] = b.f.subarray(9, 12);
      if (b.seatHeight ? Math.abs(y - b.seatHeight) > 0.004 : y >= 0.62) continue;
      const place = STOOLS.find(([sx, sz]) => Math.hypot(x - crew.side * sx, z - sz) < 0.16);
      expect(place).toBeDefined();
      expect(seats.has(place)).toBe(false);
      seats.add(place);
    }
    expect(seats.size).toBe(STOOLS.length);
  }

  for (const side of [1, -1]) it(`garages on the ${side > 0 ? "left" : "right"}: sits in the garage, comes out with the wheels when it is called, and goes back`, () => {
    const crew = team(side), car = blank(); let was = null, most = 0, what = "", close = 0;
    const run = (seconds, each) => { for (let n = 0; n < seconds * 60; n++) {
      crew.update(DT, car); each?.();
      const now = crew.people.map((b) => ground(b.f)).concat(crew.corners.map((q) => [q.fresh.x, q.fresh.z]));
      if (was) now.forEach((p, i) => { const d = Math.hypot(p[0] - was[i][0], p[1] - was[i][1]); if (d > most) { most = d; what = i < 19 ? `person ${i}` : `wheel ${i - 19}`; } });
      for (let i = 0; i < 19; i++) for (let j = 0; j < i; j++) { const d = Math.hypot(now[i][0] - now[j][0], now[i][1] - now[j][1]); if (was && d < 0.26) close++; }
      was = now;
    } };
    run(2); most = close = 0;
    expectSeated(crew);
    for (const b of crew.people.slice(0, 12)) expect(b.f[9] * side).toBeGreaterThan(2.15);
    for (const q of crew.corners) { expect(q.fresh.flat).toBe(1); expect(q.cover).toMatchObject({ x: q.fresh.x, y: q.fresh.y, z: q.fresh.z }); }
    expect(crew.corners.every((q) => q.gun[10] < 0.1)).toBe(true); // the guns lie at the marks

    car.home = false; let carried = 0, miss = 0;
    run(14, () => crew.corners.forEach((q, k) => { const w = crew.room.ways[k * 3 + 2], b = crew.people[k * 3 + 2]; if (w.held >= 1 && !w.there && b.hands[0].t >= 1 && b.hands[1].t >= 1) { carried++; for (let n = 0; n < 2; n++) miss = Math.max(miss, far(wrist(b, n), held(b.hands[n]))); } }));
    expect(carried).toBeGreaterThan(200); expect(miss).toBeLessThan(0.05);
    expect(crew.room.out).toBe(true); expect(crew.parked).toEqual([0, 0]);
    crew.corners.forEach((q, k) => { // gun in hand, on one knee; the wheel upright in front of its man, still warm
      expect(crew.people[k * 3].f[10]).toBeLessThan(0.62); expect(far(wrist(crew.people[k * 3], 1), held(crew.people[k * 3].hands[1]))).toBeLessThan(0.02); expect(q.gun[10]).toBeGreaterThan(0.25);
      expect(q.fresh.flat).toBe(0); expect(Math.abs(q.fresh.z)).toBeGreaterThan(1.9); expect(q.warm).toBe(1);
    });

    car.home = true; run(20);
    expectSeated(crew);
    expect(crew.corners.every((q) => q.fresh.flat === 1)).toBe(true);
    expect(most, what).toBeLessThan(0.12); expect(close).toBeLessThan(60); // frames in 34 seconds in which two of nineteen brush against each other
  });

  it("is at its marks in time for a car that comes in without a word, and the blankets are off", () => {
    const crew = team(-1), car = blank(); for (let n = 0; n < 60; n++) crew.update(DT, car);
    car.home = false; car.hurry = true; car.z = -150; car.v = 22; let t = 0;
    while (car.z < -0.1 && t < 20) { t += DT; car.coming = car.z > -75; car.v = Math.min(22, Math.sqrt(2 * 9 * Math.max(0, -car.z)) + 0.05); car.z += car.v * DT; car.near = Math.abs(car.z) < 16; crew.update(DT, car); if (car.z < -9) continue; expect(crew.room.out, `at ${car.z.toFixed(1)} m`).toBe(true); }
    for (const q of crew.corners) { expect(q.warm).toBe(0); expect(q.cover.y).toBeLessThan(0.08); expect(Math.hypot(q.cover.x - q.fresh.x, q.cover.z - q.fresh.z)).toBeGreaterThan(0.6); }
  });

  it("stays at its marks where the building has no second garage", () => {
    const crew = new PitCrew(1, 1, true), car = blank(); for (let n = 0; n < 30; n++) crew.update(DT, car);
    expect(crew.home).toBe(false); expect(crew.room.out).toBe(true); expect(crew.corners.every((q) => q.fresh.flat === 0)).toBe(true);
  });

  it("the stools stand clear of the walls, the wheels and each other", () => {
    for (const [g, z] of STOOLS) { expect(g).toBeLessThan(7.2); expect(z).toBeGreaterThan(0.6); expect(z).toBeLessThan(6.5); for (const s of STACKS) expect(Math.hypot(g - s[0], z - s[1])).toBeGreaterThan(0.6); }
    for (const a of STOOLS) for (const b of STOOLS) if (a !== b) expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThan(0.6);
    expect(new PitRoom(1).ways.filter((w) => w?.stool)).toHaveLength(STOOLS.length);
  });
});
