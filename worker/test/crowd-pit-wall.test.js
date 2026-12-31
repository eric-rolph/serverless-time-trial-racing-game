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
  return { cl, tick, scenes, finish, ctx };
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
  const tip = vec(9).addScaledVector(vec(3), .05).addScaledVector(y, -.17).addScaledVector(normal, .019);
  const head = new THREE.Vector3().fromArray(a.fr, 45)
    .addScaledVector(new THREE.Vector3().fromArray(a.fr, 39), .121)
    .addScaledVector(new THREE.Vector3().fromArray(a.fr, 42), .018);
  return { at, tip, head, normal: normal.normalize() };
}

describe("pit-wall celebration", () => {
  it("keeps the duty roster when a passing rival veers towards the pit wall", () => {
    const { cl, tick, scenes, finish, ctx } = rail(5, 1, -3.6, 60);
    finish("perfect");
    const [first] = scenes();
    const ids = Array.from(first.a.slice(0, first.n));
    const crew = ids.map(i => cl._actors[i]);
    const middle = cl._pit.station - 4.18;
    const z = x => -6.25 - .325 * (1 + Math.cos(Math.PI * Math.min(1, Math.abs(x - middle + 3) / 8)));
    const pos = new THREE.Vector3();
    const rival = { pos, speed: 15, yaw: 0 };
    ctx.rivals = [rival];
    let reacted = false, closest = Infinity;
    for (let i = 0; i < 170; i++) {
      const x = middle - 19 + i * .25;
      pos.set(x, .21, z(x));
      rival.yaw = Math.atan2(.001, z(x + .001) - z(x));
      tick();
      for (const a of crew) {
        if (a.dodge) reacted = true;
        for (const b of crew) if (a !== b) closest = Math.min(closest, Math.hypot(a.x - b.x, a.z - b.z));
      }
    }
    ctx.rivals = null;
    expect(reacted).toBe(true);
    expect(closest).toBeGreaterThan(.50);
    for (let i = 0; i < 60 * 16; i++) tick();
    expect(crew.every(a => !a.moving && !a.leaving && a.vig === cl._pit.vig)).toBe(true);
    finish("perfect");
    const [again] = scenes();
    expect(Array.from(again.a.slice(0, again.n))).toEqual(ids);
    cl.dispose();
  });

  for (const first of [0, 12.6]) it(`keeps room for the next person between two fires starting at ${first} m`, () => {
    const { cl, tick, finish, scenes } = rail(5, 1, -3.6, 24);
    finish("perfect");
    for (let j = 0; j < 18; j++) tick();
    if (first === 0) cl.notify("checkered", { win: true });
    for (let j = 0; j < 3; j++) tick();
    const fire = (id, x) => cl.notify("fire", { id, pos: new THREE.Vector3(x, 0, -6.25), radius: 3.6, durationSec: 38 });
    const staff = cl._actors.filter(a => a.active && a.railSlot >= 0);
    expect(staff.length).toBe(first === 0 ? 10 : 4);
    fire(1, first);
    let closest = Infinity, moved = false;
    for (let j = 0; j < 60 * 24; j++) {
      if (j === 54) fire(2, 12.6 - first);
      tick();
      for (const a of staff) if (a.active) {
        if (a.panicStage === 4) moved = true;
        for (const b of staff) if (b.active && a !== b)
          closest = Math.min(closest, Math.hypot(a.x - b.x, a.z - b.z));
      }
    }
    expect(moved).toBe(true);
    expect(closest).toBeGreaterThan(.48);
    finish("perfect");
    expect(scenes()[0]?.n).toBe(3);
    cl.dispose();
  });

  for (const [seed, side, hz, shift, grade] of [[5, 1, 24, 0, "good"], [16, -1, 60, -1.2, "perfect"], [88, 1, 120, -.9, "perfect"]]) {
    it(`keeps the ${grade} stop clear of the garage and meets palms at ${hz} Hz`, () => {
      const { cl, tick, scenes, finish } = rail(seed, side, shift, hz);
      finish(grade);
      const [v] = scenes();
      const crew = Array.from(v.a.slice(0, v.n), i => cl._actors[i]);
      expect(crew).toHaveLength(grade === "perfect" ? 3 : 2);
      let off = 0, apart = Infinity, contact = 0, fastest = 0, peak = 0, open = false;
      let last, left = -1, right = -1, approach = Infinity, rebound = Infinity, cheek = Infinity;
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
        // A hand can pass the other in projection without touching.
        // Keep both tips on their own side until the final reach.
        const across = b.tip.x - a.tip.x;
        if (v.t < .42) approach = Math.min(approach, across);
        if (v.t > .72) rebound = Math.min(rebound, across);
        for (const hand of hands) {
          cheek = Math.min(cheek, hand.at.distanceTo(hand.head), hand.tip.distanceTo(hand.head));
        }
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
      expect(approach).toBeGreaterThan(.04);
      expect(rebound).toBeGreaterThan(.05);
      expect(cheek).toBeGreaterThan(.128);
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
    expect(staff.every(a => a.active && a.busy && !a.moving && a.railWait > 0)).toBe(true);
    cl.dispose();
  });

  for (const [event, hz] of [["crash", 120], ["fire", 60], ["fire", 24]]) {
    it(`withdraws the open hand at ${hz} Hz on ${event} and staffs the next stop`, () => {
      const { cl, tick, scenes, finish } = rail(5, 1, -3.6, hz);
      finish("perfect");
      const [v] = scenes(), ids = Array.from(v.a.slice(0, v.n));
      const crew = ids.map(id => cl._actors[id]);
      for (let i = 0; i < 3 * hz && (v.phase === 0 || v.t < .53); i++) tick();
      const [l, r] = crew;
      expect(l.cupWrist[5]).toBeGreaterThan(.99);
      // A regular-length rail should put the hands ahead of the box.
      expect((l.x + r.x) / 2).toBeGreaterThan(4);
      const pos = new THREE.Vector3((l.x + r.x) / 2, .36, -6.25);
      const right = a => new THREE.Vector3().fromArray(a.fr, 69);
      let prev = crew.map(right);
      cl.notify(event, { pos, level: 3, severity: 1, id: 3, durationSec: 5, radius: 2.1 });
      let peak = 0, nearest = Infinity, evacuated = false;
      for (let j = 0; j < hz * 2; j++) {
        tick();
        const cur = crew.map(right);
        for (let k = 0; k < crew.length; k++) {
          peak = Math.max(peak, prev[k].distanceTo(cur[k]) * hz);
          evacuated ||= !!crew[k].panicStage;
        }
        prev = cur;
      }
      expect(evacuated).toBe(true);
      expect(peak).toBeLessThan(10);
      expect(l.cupWrist[5]).toBe(0);
      if (event === "fire") {
        const onWall = () => cl._actors.filter(a => a.active && a.railSlot >= 0);
        for (let i = 0; i < hz * 21; i++) {
          tick();
          if (i === hz * 18) cl.notify("checkered", { win: true });
          const people = onWall();
          for (const a of people) for (const b of people)
            if (a !== b) nearest = Math.min(nearest, Math.hypot(a.x - b.x, a.z - b.z));
        }
        expect(nearest).toBeGreaterThan(.48);
        expect(onWall().length).toBeGreaterThan(4);
        expect(crew.every(a => !a.moving && !a.leaving && a.vig === cl._pit.vig)).toBe(true);
        finish("perfect");
        const [again] = scenes();
        expect(Array.from(again.a.slice(0, again.n))).toEqual(ids);
      }
      cl.dispose();
    });
  }

  it("uses the same flag group while the camera stays on the wall", () => {
    const { cl, tick } = rail(5, 1, -3.6, 24);
    const people = () => cl._actors.filter(a => a.active && a.railSlot >= 0);
    const flags = () => people().filter(a => a.railSlot >= 3 && a.railSlot < 9);
    cl.notify("checkered", { win: false });
    for (let j = 0; j < 12 * 24; j++) tick();
    const first = flags().map(a => [a.i, a.x, a.z]);
    expect(first).toHaveLength(3);
    cl.notify("checkered", { win: true });
    for (let j = 0; j < 23 * 24; j++) tick();
    expect(flags().slice(0, 3).map(a => [a.i, a.x, a.z])).toEqual(first);
    const ids = flags().map(a => a.i);
    expect(ids).toHaveLength(6);
    cl.notify("checkered", { win: true });
    for (let j = 0; j < 2 * 24; j++) tick();
    expect(flags().map(a => a.i)).toEqual(ids);
    expect(flags().every(a => a.busy && !a.leaving)).toBe(true);
    const all = people();
    expect(all).toHaveLength(10);
    for (const a of all) for (const b of all)
      if (a !== b) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(.6);
    cl.dispose();
  });
});
