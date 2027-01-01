import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CROWD_LIFE_LIMITS, CrowdLife } from "../public/js/crowd-life.js";
import * as F from "../public/js/crew-figures.js";
import { Feet, beyond } from "../../tools/gait_check.mjs";

// Run the same pose, terrain, hand and matrix path as the nearby crowd.
const { IDLE, CHEER, CLAP, POINT, WAVE, FIST, JUMP, ARMS_CROSSED: FOLD } = CROWD_LIFE_LIMITS.acts;
function spectator(hz, role = 0, bank = 0, seed = 39, front = false) {
  const dt = 1 / hz, ground = (x) => bank * x;
  const scene = new THREE.Scene(), ambience = { userData: { sampleGroundHeight: ground } };
  if (front) ambience.userData.crowdStands = [{
    base: [0, -.49, .36], right: [1, 0, 0], fwdOut: [0, 0, -1],
    L: 30, isMain: true, tiers: 5, stepH: .49, stepD: 1.06,
  }];
  const cl = new CrowdLife({ THREE, scene, ambience, seed, layout: null, track: null });
  const ctx = {
    carPos: new THREE.Vector3(999, 0, 0), carSpeed: 0, camPos: new THREE.Vector3(0, 1.6, 6),
    camFwd: new THREE.Vector3(0, 0, -1), caution: false, flagMode: 0, paused: false, rivals: null,
  };
  cl._dirTimer = cl._pitCd = 1e9;
  cl.externalCamps = true; cl._figWait = 99;
  const a = cl._actors[cl._spawn(role, 0, 0, 0, 0, null)];
  a.faceMode = 1; a.busy = true;
  if (front) a.stand = 0;
  const feet = new Feet(), report = { slide: 0, below: 0, limits: 0 };
  const step = f => { if (f.time > .06) report.slide = Math.max(report.slide, f.slide); };
  function frame() {
    ctx.camPos.z = a.z + 6; ctx.camPos.y = a.y + 1.6;
    cl.update(dt, ctx);
    if (!a.posed || !a.active || a.zeroed || !a.onScreen || a.lodAcc > 1e-6) throw Error("spectator hidden");
    if (beyond(a.fin)) report.limits++;
    feet.look(F, a, ground, dt, step);
    report.below = Math.max(report.below, -feet.low);
  }
  function act(id, seconds, sample) {
    cl._setAct(a, id);
    for (let i = 0; i < Math.round(hz * seconds); ++i) { frame(); sample?.((i + 1) * dt); }
  }
  function walk() { a.faceMode = 0; cl._moveTo(a, 0, 0, 12, 1.45); }
  act(IDLE, 1.25);
  return { cl, a, feet, report, act, walk };
}

// Project the actual deformed palm pads on the cross-chest axis. A wrist
// distance alone does not catch a hand facing away or a cuff through a palm.
function pad(cl, a, side) {
  const { position, aAux } = cl._body[5].geometry.attributes;
  const hand = a.mi * 2 + side, m = cl._bodyArr[5], h = cl._palm.array, f = a.fr;
  const sign = side ? -1 : 1, axis = sign / (a.scale * a.scale);
  const x = axis * f[24], y = axis * f[25], z = axis * f[26];
  const dot = i => m[hand * 16 + i] * x + m[hand * 16 + i + 1] * y + m[hand * 16 + i + 2] * z;
  const base = dot(12) - x * f[33] - y * f[34] - z * f[35];
  const turn = sign * h[hand * 4], bend = sign * h[hand * 4 + 1];
  const u = dot(0) * Math.cos(turn) + dot(8) * Math.sin(turn);
  const v = dot(4), w = dot(8) * Math.cos(turn) - dot(0) * Math.sin(turn);
  const normal = u * Math.cos(bend) + v * Math.sin(bend);
  const along = v * Math.cos(bend) - u * Math.sin(bend);
  let low = Infinity, cuff = Infinity;
  for (let i = 0; i < position.count; ++i) {
    const tag = aAux.getY(i), px = position.getX(i), py = position.getY(i), pz = position.getZ(i);
    if (tag < .5) cuff = Math.min(cuff, base + dot(0) * px + v * py + dot(8) * pz);
    else if (tag < 1.5 && !aAux.getZ(i))
      low = Math.min(low, base + normal * px + along * (py + .236) - v * .236 + w * pz);
  }
  return { low, cuff, facing: sign * normal };
}

describe.each([[24, 1], [60, 0], [120, 1]])("nearby reactions at %i Hz, role %i", (hz, role) => {
  it("brings both palms together repeatedly after a wave", () => {
    const { cl, a, report, act } = spectator(hz, role);
    act(WAVE, 1.6);
    let hits = 0, shut = false, min = Infinity, cuff = Infinity, facing = 1;
    act(CLAP, 3, t => {
      if (t < .41) return;
      const l = pad(cl, a, 0), r = pad(cl, a, 1), gap = l.low + r.low;
      min = Math.min(min, gap); cuff = Math.min(cuff, l.cuff + r.cuff);
      if (gap < .012) {
        if (!shut) hits++;
        shut = true;
        facing = Math.min(facing, l.facing, r.facing);
      } else if (gap > .04) shut = false;
    });
    expect(hits).toBeGreaterThanOrEqual(5);
    expect(hits).toBeLessThanOrEqual(9);
    expect(min).toBeGreaterThan(-.002);
    expect(min).toBeLessThan(.005);
    expect(cuff).toBeGreaterThan(.008);
    expect(facing).toBeGreaterThan(.96);
    expect(report.limits).toBe(0);
    expect(report.slide).toBeLessThan(.03);
  });

  it("loads both feet, completes the jump and lands before walking", () => {
    const { a, report, feet, act, walk } = spectator(hz, role);
    let lowest = 0, highest = 0, longest = 0, air = 0, drift = 0;
    const start = a.fr[22];
    function sample() {
      highest = Math.max(highest, feet.high);
      lowest = Math.min(lowest, a.fr[22] - start);
      air = feet.high > .017 ? air + 1 / hz : 0;
      if (air) drift = Math.max(drift, Math.abs(a.z));
      longest = Math.max(longest, air);
    }
    act(JUMP, .47, sample);
    walk(); act(IDLE, 1.3, sample);
    expect(lowest).toBeLessThan(-.035);
    expect(highest).toBeGreaterThan(.04);
    expect(highest).toBeLessThan(.16);
    expect(longest).toBeGreaterThan(.12);
    expect(longest).toBeLessThan(.36);
    expect(drift).toBeLessThan(.02);
    expect(a.z).toBeGreaterThan(.55);
    expect(report.slide).toBeLessThan(.03);
    expect(report.below).toBeLessThan(.02);
    expect(report.limits).toBe(0);
  });

  it("lowers the raised fist into the first step without a shoulder snap", () => {
    const { a, act, walk, report } = spectator(hz, role, 0, 5);
    act(FIST, 1.35);
    expect(a.fin[8]).toBeGreaterThan(1.8);
    // Follow the hand relative to the chest so starting the route
    // cannot hide a sudden reversal of the forearm.
    const point = () => [0, 1, 2].map(k => (a.fr[69 + k] - a.fr[33 + k]) / a.scale);
    let last = point();
    act(FIST, 1 / hz);
    let prior = point(), speed = 0, acceleration = 0;
    walk();
    act(IDLE, .65, () => {
      const p = point();
      speed = Math.max(speed, hz * Math.hypot(...p.map((v, j) => v - prior[j])));
      acceleration = Math.max(acceleration, hz * hz * Math.hypot(...p.map((v, j) => v - 2 * prior[j] + last[j])));
      last = prior; prior = p;
    });
    expect(speed).toBeLessThan(7);
    expect(acceleration).toBeLessThan(110);
    expect(a.z).toBeGreaterThan(.65);
    expect(a.fin[8]).toBeLessThan(.6);
    expect(report.limits).toBe(0);
  });

  it.each([[IDLE, .42], [WAVE, 12]])("keeps both arms moving smoothly into action %i", (next, distance) => {
    const { a, cl, act, report } = spectator(hz, role, 0, 137);
    act(FIST, 1.5);
    a.faceMode = 0;
    cl._moveTo(a, 0, 0, distance, 1.45);
    const f = a.fr;
    let last, prior, acceleration = 0, gap = Infinity;
    const track = () => {
      const hands = [57, 69].map(i => [0, 1, 2].map(k => (f[i + k] - f[33 + k]) / a.scale));
      for (const [side, p] of hands.entries()) {
        if (last) acceleration = Math.max(acceleration, hz * hz * Math.hypot(...p.map((v, j) => v - 2 * prior[side][j] + last[side][j])));
      }
      gap = Math.min(gap, Math.hypot(...hands[0].map((v, j) => v - hands[1][j])));
      last = prior; prior = hands;
    };
    act(IDLE, .19, track);
    act(next, .54, track);
    expect(acceleration).toBeLessThan(125);
    if (next === WAVE) {
      expect(a.fin[8]).toBeGreaterThan(2.2);
      expect(a.moving).toBe(true);
    } else {
      expect(a.moving).toBe(false);
      expect(a.z).toBeCloseTo(distance, 3);
      // Continue through the fold, when the wrists pass one another.
      act(IDLE, .8, track);
      expect(gap).toBeGreaterThan(.14);
      expect(a.fin[18]).toBeGreaterThan(1);
      expect(a.fin[19]).toBeGreaterThan(1);
    }
    expect(report.limits).toBe(0);
  });

  it("inherits the previous wrist motion on a change of gesture", () => {
    const { act, a, report } = spectator(hz, role);
    const point = k => a.fr.slice(k, k + 3);
    let peak = 0, count = 0;
    for (const id of [WAVE, CLAP, CHEER, POINT, IDLE]) {
      const was = [point(57), point(69)];
      act(id, 1.1, t => {
        if (t > 1.1 / hz) return;
        count++;
        [57, 69].forEach((j, side) => {
          const v = point(j).map((x, i) => (x - was[side][i]) / a.scale * hz);
          peak = Math.max(peak, Math.hypot(...v));
        });
      });
    }
    expect(count).toBe(5);
    expect(peak).toBeLessThan(6);
    expect(report.limits).toBe(0);
  });

  it("carries hand velocity across interruptions and settles after the landing", () => {
    const { a, act, report, feet } = spectator(hz, role, 0, 116);
    let previous, velocity, step = 0, change = 0, wrist = 0, height = 0;
    const record = (t) => {
      const p = [...a.fr.slice(57, 60), ...a.fr.slice(69, 72), ...a.leftHand.slice(0, 2), ...a.rightHand.slice(0, 2)];
      if (previous) {
        const v = p.map((x, i) => (x - previous[i]) * hz / (i < 6 ? a.scale : 1));
        if (velocity) {
          for (const i of [0, 3]) {
            step = Math.max(step, Math.hypot(...v.slice(i, i + 3)));
            if (t < 1.1 / hz) change = Math.max(change, Math.hypot(...v.slice(i, i + 3).map((x, j) => x - velocity[i + j])) * hz);
          }
          for (let j = 6; j < 10; j++) wrist = Math.max(wrist, Math.abs(v[j]));
        }
        velocity = v;
      }
      previous = p;
    };
    for (const [id, seconds] of [[FOLD, 1.2], [CLAP, .63], [WAVE, .48], [FIST, .58], [CLAP, .37],
      [POINT, .86], [CHEER, .93], [JUMP, .60], [CLAP, .89], [WAVE, .94], [IDLE, 1.2]]) {
      act(id, seconds, t => {
        if (id === WAVE) height = Math.max(height, (a.fr[70] - a.y) / a.scale);
        record(t);
      });
    }
    expect(height).toBeGreaterThan(1.73);
    expect(step).toBeLessThan(9);
    expect(change).toBeLessThan(110);
    expect(wrist).toBeLessThan(13);
    expect(feet.high).toBeLessThan(.012);
    expect(report.below).toBeLessThan(.01);
    expect(report.limits).toBe(0);
  });
});

describe("movement between reactions", () => {
  it("keeps head stabilization independent of takeoff and landing", () => {
    const { a, act } = spectator(60);
    // Rescue poses also use this flag. Never use it as a leg weight.
    a.balance = true;
    act(JUMP, 1.35, () => expect(a.balance).toBe(true));
    act(IDLE, .5);
    expect(a.balance).toBe(true);
  });

  it("lowers a raised elbow before folding the forearms across one another", () => {
    const { a, act, report } = spectator(60, 0, 0, 5);
    const f = a.fr;
    let separation = Infinity;
    // Each hand frame is 290 mm from the elbow. Measure the distance
    // between both forearms from the elbow to the 236 mm wrist hinge.
    const at = (k, i, axis) => f[k + 9 + axis] + (.29 - .236 * i / 8) * f[k + 3 + axis];
    const check = () => {
      for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
        const dx = at(48, i, 0) - at(60, j, 0), dy = at(48, i, 1) - at(60, j, 1), dz = at(48, i, 2) - at(60, j, 2);
        separation = Math.min(separation, Math.hypot(dx, dy, dz) / a.scale);
      }
    };
    act(WAVE, .81);
    act(FOLD, 1.5, check);
    act(FIST, .78);
    act(IDLE, 1.38, check);
    expect(separation).toBeGreaterThan(.066);
    expect(report.limits).toBe(0);
  });

  it("settles applause below the face in the open and by the glass", () => {
    for (const front of [false, true]) for (const role of [0, 1]) {
      const { a, act } = spectator(60, role, 0, 39, front);
      let highest = -Infinity, lowest = Infinity;
      act(CLAP, 1.6, t => {
        if (t < .6) return;
        const level = ((a.fr[58] + a.fr[70]) * .5 - a.fr[46]) / a.scale;
        highest = Math.max(level, highest);
        lowest = Math.min(level, lowest);
      });
      expect(highest).toBeLessThan(-.045);
      expect(lowest).toBeGreaterThan(-.22);
    }
  });

  it("keeps a front-row fan's hands clear while leaving a resting pose", () => {
    const { a, cl, act } = spectator(60, 0, 0, 5, true);
    let clearance = Infinity;
    for (const next of [POINT, FIST, CHEER, WAVE, CLAP, JUMP]) {
      act(FOLD, 1.35);
      act(next, .30, () => {
        const gap = pad(cl, a, 0).low + pad(cl, a, 1).low;
        clearance = Math.min(clearance, gap);
      });
    }
    expect(clearance).toBeGreaterThan(.02);
  });

  function overtake(seed) {
    const stand = { base: [0, 0, 0], right: [1, 0, 0], fwdOut: [0, 0, -1], L: 30, isMain: true, tiers: 5, stepH: .49, stepD: 1.06 };
    const ambience = { userData: { sampleGroundHeight: () => .49, crowdStands: [stand] } };
    const cl = new CrowdLife({ THREE, scene: new THREE.Scene(), ambience, seed, layout: null, track: null });
    cl._dirTimer = cl._pitCd = 1e9;
    cl.externalCamps = true; cl._figWait = 99;
    const ctx = {
      carPos: new THREE.Vector3(0, .3, 22), carSpeed: 0, camPos: new THREE.Vector3(0, 1.6, 7),
      camFwd: new THREE.Vector3(0, 0, -1), caution: false, flagMode: 0, paused: false, rivals: null,
    };
    const row = [];
    for (let i = 0; i < 13; i++) {
      const p = cl._frontPt(0, (i - 6) * .91, new THREE.Vector3());
      const a = cl._actors[cl._spawn(i % 5 === 0 ? 1 : 0, p.x, p.y, p.z, cl._stands[0].trackYaw, null)];
      a.stand = 0; a.faceMode = 1;
      row.push({ a, first: 0, minimum: Infinity, contacts: 0, closed: false });
    }
    for (let i = 0; i < 60; i++) cl.update(1 / 60, ctx);
    cl.notify("overtake", { gained: 2, toP1: true });
    return { cl, ctx, row };
  }

  it("raises the upper arm continuously as the elbow clears the front glass on takeoff", () => {
    const { cl, ctx, row } = overtake(39);
    const a = row[12].a;
    for (let i = 0; i < 21; ++i) cl.update(1 / 60, ctx);
    expect(a.react).toBe(JUMP);
    for (let i = 0; i < 7; ++i) {
      const previous = a.fin[5];
      cl.update(1 / 60, ctx);
      expect(a.fin[5]).toBeGreaterThan(previous);
    }
    expect(a.clearance).toBeGreaterThan(.02);
  });

  it("keeps applause together behind the front glass during a pass", () => {
    const { cl, ctx, row } = overtake(5);
    let through = 0;
    const launches = new Set();
    for (let i = 1; i <= 360; i++) {
      cl.update(1 / 60, ctx);
      for (const r of row) {
        const a = r.a;
        if (a.clearance > .05 && !r.launched) { launches.add(i); r.launched = true; }
        for (const k of [57, 69]) {
          const height = a.fr[k + 1] - a.y;
          if (height > .39 && height < 1.07 && a.fr[k + 2] > .12) through++;
        }
        if (a.react !== CLAP) continue;
        if (!r.first) r.first = i;
        if (i - r.first < 26) continue;
        const gap = pad(cl, a, 0).low + pad(cl, a, 1).low;
        r.minimum = Math.min(r.minimum, gap);
        if (gap < .008 && !r.closed) { r.contacts++; r.closed = true; }
        if (gap > .04) r.closed = false;
      }
    }
    const applause = row.filter(r => r.first);
    expect(applause.length).toBeGreaterThan(0);
    for (const r of applause) {
      expect(r.minimum).toBeGreaterThan(-.002);
      expect(r.contacts).toBeGreaterThanOrEqual(2);
    }
    expect(launches.size).toBeGreaterThan(1);
    expect(through).toBe(0);
  });

  it("does not launch on an abandoned wind-up", () => {
    const { act, feet, report } = spectator(60, 0, 0, 5);
    let clear = 0;
    const check = () => { clear = Math.max(clear, feet.high); };
    act(JUMP, .09, check);
    act(POINT, .95, check);
    expect(clear).toBeLessThan(.018);
    expect(report.below).toBeLessThan(.01);
    expect(report.limits).toBe(0);
  });

  it("keeps gravity through repeated flight on a cross slope", () => {
    const hz = 120, { act, a, feet, report } = spectator(hz, 1, .16);
    act(CHEER, .81);
    let speed = 0, height = a.fr[22], airborne = 0, samples = 0, error = 0;
    act(JUMP, 3.75, () => {
      const y = a.fr[22], v = (y - height) * hz;
      if (feet.high > .032) {
        if (airborne >= 2) {
          error = Math.max(error, Math.abs((v - speed) * hz + 9.81));
          samples++;
        }
        airborne++;
      } else airborne = 0;
      speed = v; height = y;
    });
    expect(samples).toBeGreaterThan(40);
    expect(error).toBeLessThan(.2);
    expect(report.slide).toBeLessThan(.01);
    expect(report.below).toBeLessThan(.005);
  });

  it("opens a raised fist through the first step and clears it on reassignment", () => {
    const { act, walk, a, cl } = spectator(120);
    act(FIST, .8);
    walk();
    act(IDLE, 1 / 120);
    expect(a.gestureWrist).toBe(-1);
    expect(a.fistRelease).toBeGreaterThan(.9);
    act(IDLE, .21);
    expect(a.fistRelease).toBe(0);
    cl._arrive(a);
    act(FIST, 1.5);
    expect(a.fistRelease).toBe(1);
    cl._freeActor(a);
    expect(cl._spawn(1, 0, 0, 0, 0, null)).toBe(a.i);
    expect(a.fistRelease).toBe(0);
  });

  it("does not carry an airborne pose to the next wearer of the slot", () => {
    const { act, a, cl, feet } = spectator(60);
    act(JUMP, .5);
    expect(feet.high).toBeGreaterThan(.04);
    cl._freeActor(a);
    expect(cl._spawn(1, 0, 0, 0, 0, null)).toBe(a.i);
    a.faceMode = 1; a.busy = true;
    let peak = 0;
    act(IDLE, .8, () => { peak = Math.max(peak, feet.high); });
    expect(peak).toBeLessThan(.015);
    expect(a.landBy).toBe(0);
    expect(a.applause).toBe(0);
  });

  it("takes a fresh push from the floor for each jump", () => {
    const hz = 120, { act, feet, report } = spectator(hz, 1);
    const heights = [], flights = [];
    let ticks = 0, height = 0;
    act(JUMP, 3.6, () => {
      if (feet.high > .017) {
        ++ticks;
        height = Math.max(height, feet.high);
      } else if (ticks) {
        heights.push(height);
        flights.push(ticks / hz);
        ticks = height = 0;
      }
    });
    expect(flights.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(.01);
    expect(Math.min(...flights)).toBeGreaterThan(.12);
    expect(Math.max(...flights)).toBeLessThan(.34);
    expect(report.below).toBeLessThan(.01);
    expect(report.slide).toBeLessThan(.01);
    expect(report.limits).toBe(0);
  });
});
