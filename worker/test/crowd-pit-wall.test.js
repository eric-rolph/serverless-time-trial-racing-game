import { describe, it, expect } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife, CROWD_LIFE_LIMITS } from "../public/js/crowd-life.js";

const celebration = CROWD_LIFE_LIMITS.vignettes.indexOf("pit_highfive");

function rail(seed, side, shift, hz, short = false) {
  const pitLane = {
    base: [0, 0, 0], th0: [1, 0, 0], fwdOut: [0, 0, side], wallShift: shift,
    boxes: [-20, -10, 0, 10, 20].map((along) => ({ along, isPlayer: along === 0 })),
  };
  const ambience = { userData: { pitLane, pitWalkwayY: .36, sampleGroundHeight: () => 0 } };
  if (short) {
    pitLane.pitL = 30;
    pitLane.boxes = [-10, -10 / 3, 10 / 3, 10].map((along, i) => ({ along, isPlayer: i === 2 }));
    ambience.getObjectByName = () => ({ userData: { people: [{ x: 4.716, board: 1.21 }] } });
  }
  const cl = new CrowdLife({ THREE, scene: new THREE.Scene(), seed, ambience, track: null, layout: null });
  const ctx = {
    carPos: new THREE.Vector3(50, 0, 0), carSpeed: 0, rivals: null, flagMode: 0, paused: false, caution: false,
    camPos: new THREE.Vector3(-4, 1.5, -8.5 * side), camFwd: new THREE.Vector3(0, 0, side),
  };
  const tick = () => cl.update(1 / hz, ctx);
  // Keep the two regulars at the wall. A win can add another group.
  cl._dirTimer = cl._pitCd = 1e9;
  cl._figWait = 96;
  cl._startPit();
  for (let j = 0; j < .75 * hz; j++) tick();
  const scenes = () => cl._vigs.filter(v => v.active && v.type === celebration);
  const finish = grade => cl.notify("pit_stop_complete", { grade });
  return { cl, tick, scenes, finish };
}

// Read the delivered forearm and wrist. The open glove pivots 50 mm
// above the joint, with the extended palm about 34 mm from its centre plane.
function palm(a) {
  const vec = offset => new THREE.Vector3().fromArray(a.fr, 60 + offset);
  const [, , roll, bend] = a.cupWrist;
  const x = vec(0).multiplyScalar(Math.cos(roll)).addScaledVector(vec(6), -Math.sin(roll));
  const normal = x.clone().multiplyScalar(Math.cos(bend)).addScaledVector(vec(3), Math.sin(bend));
  const y = vec(3).multiplyScalar(Math.cos(bend)).addScaledVector(x, -Math.sin(bend));
  const at = vec(9).addScaledVector(vec(3), .05).addScaledVector(y, -.05).addScaledVector(normal, .0345 + .01342 * a.skinGirth);
  return { at, normal: normal.normalize() };
}

describe("pit-wall celebration", () => {
  for (const [seed, side, hz, shift, grade] of [[5, 1, 24, 0, "good"], [16, -1, 60, -1.2, "perfect"], [88, 1, 120, -.9, "perfect"]]) {
    it(`keeps the ${grade} stop clear of the garage and meets palms at ${hz} Hz`, () => {
      const { cl, tick, scenes, finish } = rail(seed, side, shift, hz);
      finish(grade);
      const [v] = scenes();
      const crew = Array.from(v.a.slice(0, v.n), i => cl._actors[i]);
      expect(crew).toHaveLength(grade === "perfect" ? 3 : 2);
      let off = 0, apart = Infinity, contact = 0, fastest = 0, peak = 0, open = false;
      let last, left = -1, right = -1;
      for (let j = 0; j < 7 * hz; j++) {
        tick();
        if (j === Math.round(.55 * hz)) {
          finish("perfect");
          expect(scenes()).toEqual([v]);
        }
        if (j === 2 * hz) cl.notify("checkered", { win: true });
        for (const a of crew) {
          if (!a.active) continue;
          off = Math.max(off, Math.abs(a.y - .36), Math.abs(a.z * side - shift + 5.2));
          for (const b of cl._actors) {
            if (a !== b && b.active && b.inPit) apart = Math.min(apart, Math.hypot(a.x - b.x, a.z - b.z));
          }
        }
        if (v.active && v.phase === 3) {
          if (left < 0 && crew[0].moving) left = j;
          if (right < 0 && crew[1].moving) right = j;
          if (crew[2]) expect(crew[2].moving).toBe(false);
        }
        if (!v.active || v.phase !== 1) continue;
        const hands = crew.slice(0, 2).map(palm);
        const [a, b] = hands;
        const gap = a.at.distanceTo(b.at);
        if (gap < .008 && a.normal.dot(b.normal) < -.95) {
          contact += 1 / hz;
          for (const a of crew.slice(0, 2)) expect(a.cupWrist[5]).toBeGreaterThan(.98);
          peak = Math.max(peak, a.at.y - crew[0].y);
          if (crew[2]) expect(crew[2].act).not.toBe(crew[0].act);
        }
        if (contact > 0 && gap > .14) open = true;
        if (last) for (let k = 0; k < 2; k++) fastest = Math.max(fastest, hands[k].at.distanceTo(last[k].at) * hz);
        last = hands;
      }
      expect(left).toBeGreaterThan(0);
      expect((right - left) / hz).toBeGreaterThan(.20);
      expect((right - left) / hz).toBeLessThan(.36);
      expect(off).toBeLessThan(.001);
      expect(apart).toBeGreaterThan(.5);
      expect(contact).toBeGreaterThan(.05);
      expect(contact).toBeLessThan(.22);
      expect(peak).toBeGreaterThan(1.48);
      expect(open).toBe(true);
      expect(fastest).toBeLessThan(5.5);
      expect(scenes()).toHaveLength(0);
      expect(crew.every(a => a.active && a.vig === cl._pit.vig && !a.moving)).toBe(true);
      finish(grade);
      const [next] = scenes();
      expect(Array.from(next.a.slice(0, next.n))).toEqual(crew.map(a => a.i));
      cl.dispose();
    });
  }
  for (const [event, frame] of [["caution", 8], ["caution", 61], ["caution", 122], ["leave", 41]]) {
    it(`returns the same crew to the rail after ${event} on frame ${frame}`, () => {
      const { cl, tick, scenes, finish } = rail(88, -1, -1.2, 60);
      finish("perfect");
      const [v] = scenes(), ids = Array.from(v.a.slice(0, v.n));
      const crew = ids.map(i => cl._actors[i]);
      for (let j = 0; j < frame; j++) tick();
      if (event === "caution") cl.notify(event, { on: true });
      else cl._retireFar(v);
      for (let j = 0; j < 90; j++) tick();
      expect(scenes()).toHaveLength(0);
      const home = cl._vigs[cl._pit.vig];
      for (const a of crew) {
        expect(a.active && a.busy && !a.leaving && !a.moving).toBe(true);
        expect(a.vig).toBe(home.i);
        expect(Array.from(home.a.slice(0, home.n)).filter(i => i === a.i)).toHaveLength(1);
        expect(a.cupWrist[4] & 2).toBe(0);
        expect(a.cupWrist[5]).toBe(0);
      }
      if (event === "caution") {
        finish("perfect");
        expect(scenes()).toHaveLength(0);
        cl.notify(event, { on: false });
        tick();
      }
      finish("perfect");
      const [next] = scenes();
      expect(Array.from(next.a.slice(0, next.n))).toEqual(ids);
      cl.dispose();
    });
  }

  it("runs to cover on the short deck when the lane catches fire during a win", () => {
    const { cl, tick, scenes, finish } = rail(1, 1, -1.2, 24, true);
    const wall = () => cl._actors.filter(a => a.active && a.railSlot >= 0);
    const staff = wall().filter(a => a.railSlot < 3);
    expect(staff).toHaveLength(3);
    finish("perfect");
    for (let i = 0; i < 28; i++) tick();
    cl.notify("checkered", { win: true });
    const pos = new THREE.Vector3(cl._pit.station - 3.9, 0, -3.85);
    cl.notify("fire", { id: 1, pos, radius: 3.9, durationSec: 35 });
    let near = Infinity, onDeck = true, moved = false;
    for (let i = 0; i < 7 * 24; i++) {
      tick();
      const people = wall();
      if (i === 48) { finish("perfect"); cl.notify("checkered", { win: true }); }
      for (const a of people) {
        moved ||= a.panicStage === 4;
        onDeck &&= Math.abs(a.y - .36) < .001 && a.z > -6.75 && a.z < -6.29;
        for (const b of people) if (a !== b) near = Math.min(near, Math.hypot(a.x - b.x, a.z - b.z));
      }
    }
    expect(scenes()).toHaveLength(0);
    expect(onDeck && moved).toBe(true);
    expect(near).toBeGreaterThan(.48);
    const short = wall().filter(a => Math.hypot(a.x - pos.x, a.z - pos.z) < 3.9);
    expect(short.length).toBeGreaterThan(0);
    // The head frame must come down below the top of the rail.
    for (const a of short) {
      expect(a.moving || a.panicStage !== 0).toBe(false);
      expect(a.fr[46] - a.y).toBeLessThan(.91);
    }
    expect(staff.every(a => a.active && a.leaving)).toBe(true);
    cl.dispose();
  });
});
