import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife, CROWD_LIFE_LIMITS } from "../public/js/crowd-life.js";
import { createCrowdSystem } from "../public/js/crowd-mesh.js";
import { DrawnSolids } from "../public/js/drawn-solids.js";
import { COLLIDER_KIND, COLLIDER_MAT } from "../public/js/world-colliders.js";

const dt = 1 / 30;
const A = CROWD_LIFE_LIMITS.acts;
function audience({ seed = 137, effects = {}, worldColliders = [], displacedObjects = null, mesh = null } = {}) {
  const ground = () => 0, scene = new THREE.Scene();
  const layout = { sampleGroundHeight: ground, worldColliders };
  const ambience = { userData: { layout, sampleGroundHeight: ground, displacedObjects, setCrowdReaction: mesh?.setReaction } };
  const cl = new CrowdLife({ scene, ambience, layout, THREE, effects, seed });
  cl.externalRescue = true;
  cl._dirTimer = cl._pitCd = 1e8;
  const ctx = { carPos: new THREE.Vector3(0, 0, 16), carSpeed: 0, camPos: new THREE.Vector3(0, 3, -17), camFwd: new THREE.Vector3(0, 0, 1), paused: false };
  const add = (x, z) => cl._actors[cl._spawn(0, x, 0, z, 0, null)];
  const fans = () => Array.from({ length: 36 }, (_, i) => add((i % 12 - 6) * 0.75, Math.floor(i / 12) * 1.6));
  function run(sec, during) {
    for (let i = 0; i < Math.round(sec / dt); i++) {
      cl.update(dt, ctx);
      during?.(dt * (i + 1));
    }
  }
  return { cl, ctx, add, fans, run };
}

// Forward vector and translation of the head as drawn, not the requested gaze.
function facing(a, at) {
  const f = a.fr, x = at.x - f[45], z = at.z - f[47];
  return (x * f[42] + z * f[44]) / (Math.hypot(x, z) * Math.hypot(f[42], f[44]));
}

describe("protection at the front of the stand", () => {
  it("turns both ways along the front pane with room for a hand when getting up", () => {
    const {cl, add, run} = audience();
    cl._stands = [{ ox: 0, oy: 0, oz: 0, rx: 1, rz: 0, fx: 0, fz: 1, trackYaw: Math.PI,
      L: 22, tiers: 4, stepD: 1.06, stepH: .49, depth: 4.24, aisleXs: [] }];
    const fans = [-2, 2].map(x => {
      const a = add(x, .16);
      a.yaw = a.faceYaw = Math.PI;
      a.stand = 0; a.y = .49; a.seed = .21;
      return a;
    });
    run(.4);
    cl.notify("crash", { pos: {x: 0, y: .4, z: -.4}, severity: 1.3, level: 3, devastating: true });
    const samples = [0, 0], reach = [Infinity, Infinity];
    run(5, () => fans.forEach((a, i) => {
      if (a.panicStage !== 3) return;
      for (const o of [48, 60]) {
        const h = a.fr[o + 10] - a.y;
        if (h <= .35 || h >= 1.05) continue;
        samples[i]++;
        reach[i] = Math.min(reach[i], a.fr[o + 11]);
      }
    }));
    expect(Math.min(...samples)).toBeGreaterThan(10);
    expect(Math.min(...reach)).toBeGreaterThan(-.14);
  });
  it("lifts and lowers hands on the inside of a rotated front railing", () => {
    const {cl, ctx, add, run} = audience();
    const yaw = .54, f = Math.sin(yaw), g = Math.cos(yaw);
    ctx.camPos.set(-9 * f, 2, -9 * g);
    ctx.camFwd.set(f, 0, g);
    cl._stands = [{ ox: 0, oy: 0, oz: 0, rx: g, rz: -f, fx: f, fz: g, trackYaw: yaw + Math.PI,
      L: 48, tiers: 4, stepD: 1.06, stepH: .49, depth: 4.24, aisleXs: [] }];
    const fans = [];
    for (const sign of [-1, 1]) for (const [i, act] of [A.CHEER, A.PHONE, A.CLAP, A.PHONE_LOW].entries()) {
      const x = sign * (1 + 1.2 * i), a = add(x * g + .16 * f, .16 * g - x * f);
      a.stand = 0; a.y = .49; a.seed = .56 + .07 * i;
      a.yaw = a.faceYaw = yaw + Math.PI + sign * (i === 1 ? 0 : 1.3);
      fans.push({a, act, peak: 0});
    }
    let checked = 0, closest = Infinity;
    const sample = () => {
      for (const fan of fans) {
        const {a} = fan;
        for (const offset of [48, 60]) {
          const p = a.fr, y = p[offset + 10] - a.y;
          fan.peak = Math.max(fan.peak, y);
          // The inner glass face is 12 cm ahead of the first tread.
          // Check the elbow as well as the wrist through both turns.
          for (const d of [0, .29]) {
            const h = y + d * p[offset + 4];
            if (h < .39 || h > 1.07) continue;
            checked++;
            const x = p[offset + 9] + d * p[offset + 3], z = p[offset + 11] + d * p[offset + 5];
            closest = Math.min(closest, f * x + g * z);
          }
        }
      }
    };
    run(.38, sample);
    for (const fan of fans) cl._setAct(fan.a, fan.act);
    run(.88, sample);
    for (const {a, act, peak} of fans) {
      if (act === A.CHEER || act === A.PHONE) expect(peak / a.scale).toBeGreaterThan(act === A.CHEER ? 1.8 : 1.5);
      cl._setAct(a, A.IDLE);
    }
    run(.36, sample);
    cl.notify("crash", {level: 3, severity: 1.3, devastating: true, pos: {x: -.4 * f, y: .4, z: -.4 * g}});
    run(2, sample);
    expect(checked).toBeGreaterThan(100);
    expect(closest).toBeGreaterThan(-.12);
  });
  it("staggers actual head lowering with attention and facing at the same alarm distance", () => {
    function onset(phone, facing) {
      const { cl, run, add } = audience();
      const group = Array.from({length: 24}, (_, i) => {
        const angle = i * Math.PI / 12, a = add(4.9 * Math.sin(angle), 4.9 * Math.cos(angle));
        a.yaw = a.faceYaw = angle + (facing ? Math.PI : 0);
        if (phone) cl._setAct(a, A.PHONE);
        return a;
      });
      run(.4);
      const necks = group.map(a => a.fr[46]), first = group.map(() => Infinity);
      cl.notify("crash", { level: 3, severity: 1, pos: {x: 0, y: 0, z: 0} });
      run(1.2, t => group.forEach((a, i) => {
        if (a.panicStage === 1 && a.fr[46] < necks[i] - .15) first[i] = Math.min(t, first[i]);
      }));
      return first.sort((a,b) => a-b);
    }
    const fast = onset(false, true), phone = onset(true, true), turned = onset(false, false);
    expect(fast[0]).toBeGreaterThan(.12);
    expect(new Set(fast).size).toBeGreaterThan(4);
    expect(fast[21] - fast[2]).toBeGreaterThan(.08);
    expect(phone[12]).toBeGreaterThan(fast[12] + .1);
    expect(turned[12]).toBeGreaterThan(fast[12] + .06);
    expect(Math.max(...phone, ...fast, ...turned)).toBeLessThan(.8);
    expect(onset(false, true)).toEqual(fast);
  });
  it("hangs on to a cup until the local alarm reaches its owner, unless fire arrives first", () => {
    const {cl, run, add} = audience();
    const fan = add(13, 0), cup = cl._props[cl._allocProp(3, fan.i, 1)];
    run(.3);
    cl.notify("crash", { level: 3, severity: 1, pos: {x: 0, y: 0, z: 0} });
    run(.3);
    expect(cup.owner).toBe(fan.i);
    cl.notify("fire", { id: 9, pos: { x: 12.4, y: 0, z: 0 }, radius: 2, durationSec: 9 });
    run(.1);
    expect(cup.owner).toBe(-1);
    expect(fan.panicStage).toBe(1);
    run(3);
    expect(fan.x).toBeGreaterThan(15);
  });
  it("uses free steps away from an intrusion and does not invent an aisle", () => {
    const { cl, add } = audience();
    const st = { ox: 0, oy: 0, oz: 0, rx: 1, rz: 0, fx: 0, fz: 1, trackYaw: Math.PI,
      L: 22, tiers: 4, stepD: 1.06, stepH: .49, depth: 4.24, aisleXs: [] };
    cl._stands = [st];
    expect(cl._startEvac(0, 0, 0, true)).toBe(-1);
    st.aisleXs = [0];
    const walker = add(.26, 2.74);
    walker.y = 1.47;
    cl._moveTo(walker, .26, .49, .62, 1.4);
    const v = cl._vigs[cl._startEvac(0, 0, -.4, true)];
    const group = [...v.a.slice(0, v.n)].map(i => cl._actors[i]);
    expect(group.length).toBeGreaterThanOrEqual(2);
    for (const a of group) {
      expect(Math.hypot(a.x - walker.x, a.z - walker.z)).toBeGreaterThan(.44);
      expect(Math.hypot(a.x, a.z + .4)).toBeGreaterThan(1.65);
    }
  });
  it("keeps stair users apart at the first alarm, the turn and the stopping place", () => {
    const { cl, run } = audience();
    cl._stands = [{ ox: 0, oy: 0, oz: 0, rx: 1, rz: 0, fx: 0, fz: 1, trackYaw: Math.PI,
      L: 22, tiers: 4, stepD: 1.06, stepH: .49, depth: 4.24, aisleXs: [-7.1, 4.3] }];
    for (const x of [10.7, -10.7, 0]) {
      const v = cl._vigs[cl._startEvac(x, 0, -.4, true)];
      const group = [...v.a.slice(0, v.n)].map(i => cl._actors[i]);
      expect(group.length).toBe(6);
      let min = Infinity;
      const check = () => {
        for (const a of group) for (const b of group) if (a !== b && Math.abs(a.y - b.y) < .43)
          min = Math.min(min, Math.hypot(a.x - b.x, a.z - b.z));
      };
      check();
      run(10, check);
      expect(min).toBeGreaterThan(.44);
      expect(group.every(a => a.active && !a.moving && !a.panicStage && a.y > 1.9)).toBe(true);
      cl.reset();
    }
  });
  const wall = { pos: [0, 0.65, 0], half: [6, 0.65, 0.08] };
  function approaching(y, z = -2, material = [wall]) {
    const { cl, add } = audience({ worldColliders: material });
    const fan = add(0, 0.8);
    cl._zones = [{ x: 0, y: 0, z: 0.6, fx: 0, fz: 1, rx: 1, rz: 0, r: 6, d0: 0, d1: 3, half: 5 }];
    const car = cl._cars[0];
    Object.assign(car, { on: true, fresh: 2, off: true, x: 0, y, z, speed: 18, vx: 0, vz: 18, turn: 0 });
    return { cl, car, fan };
  }
  it("keeps a projected approach behind the rail from emptying the rows, moving the crew or hiding fans", () => {
    for (const z of [-7, -2, -0.45]) {
      const { cl, fan } = approaching(0.32, z);
      const helper = cl._care("MARSHAL", 0, 0, 0.48, 0, 2);
      for (let n = 0; n < 12; n++) {
        cl._stepClear(dt);
        cl._dodgeStep(fan, dt);
        cl._dodgeStep(helper, dt);
      }
      expect(cl.clearSlots.some(s => s.amt > 0)).toBe(false);
      expect([fan.dodge, helper.dodge]).toEqual([0, 0]);
      expect(cl._underCar(fan.x, fan.y, fan.z)).toBeNull();
    }
  });
  it("still opens a path over a low rail, beyond it and through an open gap", () => {
    for (const { cl, fan } of [approaching(1.52), approaching(0.32, 0.28), approaching(0.32, -2, [])]) {
      for (let n = 0; n < 12; n++) cl._stepClear(dt);
      expect(cl.clearSlots.some(s => s.amt > 0.95)).toBe(true);
      cl._dodgeStep(fan, dt);
      expect(cl._stats.jumpedClear).toBe(1); // including a dive into cover
    }
  });
  it("walks around lightweight objects without trusting them as shelter", () => {
    for (const shape of [
      { kind: COLLIDER_KIND.MOVABLE, material: COLLIDER_MAT.PLASTIC },
      { kind: COLLIDER_KIND.FOAM_BOARD }, { kind: COLLIDER_KIND.BREAKABLE_POST },
    ]) {
      const { cl, car, fan } = approaching(0.32, -2, [{ ...wall, ...shape }]);
      expect(cl.casualties.solids.hit(0, 0)).toBeTruthy();
      expect(cl._shielded(car, fan.x, fan.z)).toBe(false);
    }
  });
  it("does not add frozen onlookers right under a car emerging into the rows", () => {
    for (const t of [0, 0.17, 0.51]) {
      const { cl, car } = approaching(0.32, -18 * t - 2, []);
      cl._zones[0].d1 = 9;
      cl.casualties.setShown(true);
      cl.casualties.crowdAhead(0, car, t, { amt: 0.15 });
      expect(cl.casualties.frozen.some(f => f.a)).toBe(t > 0.3);
    }
  });
  it("uses a stand panel only while it covers the route, including rest and restore", () => {
    const displacedObjects = new Map();
    const { cl } = audience({ displacedObjects, worldColliders: [{ ...wall, id: 56, kind: COLLIDER_KIND.MOVABLE, material: COLLIDER_MAT.CONCRETE }] });
    const blocked = () => cl.casualties.solids.blocksFlight(0, 0.6, -2, 0, 0.6, 2);
    expect(blocked()).toBe(true);
    displacedObjects.set(56, true);
    expect(blocked()).toBe(false);
    displacedObjects.set(56, false);
    expect(blocked()).toBe(false);
    displacedObjects.clear();
    expect(blocked()).toBe(true);
  });
  it("watches a confirmed catch and flinches locally without starting a mass flight", () => {
    const { cl, fans, run } = audience({ worldColliders: [wall] });
    const row = fans();
    cl.notify("crash", { pos: { x: 0, y: 0.35, z: -0.4 }, severity: 1.1, nearStand: true, heldBarrier: true });
    cl.notify("wreck", { pos: { x: 0, y: 0.35, z: -0.4 }, level: 2 });
    const start = new Map();
    run(2.2, t => {
      for (const a of row) {
        if (a.react === A.DUCK && !start.has(a)) start.set(a, t);
        expect(a.panicStage).toBe(0);
        expect(a.moving).toBe(false);
      }
    });
    expect(cl._panic).toBe(0);
    expect(start.size).toBeGreaterThan(3);
    expect(start.size).toBeLessThan(row.length);
    expect(new Set(start.values()).size).toBeGreaterThan(2);
    expect(row.filter(a => a.gazeT > 0).length).toBeGreaterThan(row.length * 0.6);
    cl.notify("crash", { pos: { x: 0, y: 0.35, z: 1.5 }, severity: 1.1, nearStand: true });
    run(0.2);
    expect(cl._wreck.active).toBe(true);
    expect(row.some(a => a.panicStage)).toBe(true);
  });
});

describe("local cover from a flying part", () => {
  function pass({ shown = true, turn = 0, wall = false, offset = 0, high = 1.69, range = 9, hz = 30, far = false, distracted = false } = {}) {
    const worldColliders = wall ? [{ pos: [0, 1.6, 1], half: [5, 1.6, 0.08] }] : [];
    const { cl, add, ctx } = audience({ worldColliders });
    const fan = add(0, 0), neighbor = add(3.5, 0), step = 1 / hz;
    cl.casualties.setShown(shown);
    fan.yaw = fan.faceYaw = turn;
    if (distracted) cl._setAct(fan, A.PHONE);
    if (far) ctx.camPos.set(0, 2, -400);
    const v = 16, at = range / v;
    const p = { x0: offset, x: offset, vx: 0, vz: -v, mass: 12, r: 0.2, serial: 8 };
    const y = t => high - 2.4 * (t-at) - 4.905 * (t-at) ** 2;
    ctx.loose = [p];
    let start = Infinity, head = -Infinity, nearby = false;
    for (let frame = 1; frame < 2 * hz; frame++) {
      const t = frame * step;
      p.z0 = range - v * (t-step); p.z = range - v*t;
      p.y0 = y(t-step); p.y = y(t); p.vy = -2.4 - 9.81 * (t-at);
      cl.update(step, ctx);
      if (fan.react === A.DUCK) start = Math.min(start, t);
      if (Math.abs(t-at) <= step) head = Math.max(head, fan.fr[46] - fan.y);
      if (neighbor.react === A.DUCK) nearby = true;
    }
    return { start, at, head, nearby, hit: cl.casualties.log.some(h => h.seed === fan.seed), released: !fan.react && !fan.reply };
  }
  it("sees the piece, gets below it and recovers, even with injuries disabled", () => {
    for (const shown of [true, false]) for (const hz of [24, 36, 60]) {
      const r = pass({ shown, hz });
      expect(r.start).toBeGreaterThan(0.07);
      expect(r.start).toBeLessThan(r.at - .19);
      expect(r.head).toBeGreaterThan(0.4);
      expect(r.head).toBeLessThan(1.24);
      expect(r.nearby || r.hit || !r.released).toBe(false);
    }
  });
  it("distinguishes an unseen approach, a last-instant strike, an overhead miss and a shield", () => {
    expect(pass({ turn: Math.PI }).start).toBe(Infinity);
    expect(pass({ range: 1.4 }).start).toBe(Infinity);
    expect(pass({ high: 3.6 }).start).toBe(Infinity);
    expect(pass({ wall: true, offset: 0.64 }).start).toBe(Infinity);
    expect(pass({ offset: 0.64 }).start).toBeLessThan(0.4);
    expect(pass({ offset: -0.64, distracted: true }).start).toBeGreaterThan(pass({ offset: -0.64 }).start + 0.1);
    expect(pass({ high: 0.82 }).hit).toBe(true);
    expect(pass({ high: 0.82, shown: false }).hit).toBe(false);
    for (const far of [true, false]) expect(pass({ far }).hit).toBe(false);
  });
  it("warns the actual row only for an approaching, visible crossing, once per piece", () => {
    const mesh = createCrowdSystem(), displacedObjects = new Map();
    const panel = { id: 90, kind: COLLIDER_KIND.MOVABLE, material: COLLIDER_MAT.CONCRETE, pos: [0, 2, 4], half: [6, 2, .1] };
    const { cl, run, ctx } = audience({ mesh, displacedObjects, worldColliders: [panel] });
    cl._amb.userData.crowdStands = [{ base: [0, 0, 0], right: [1, 0, 0], fwdOut: [0, 0, -1], tiers: 4, L: 20 }];
    cl._buildZones();
    cl.casualties.setShown(false);
    const p = { x0: -2.125, x: -2, z0: 8.5, z: 8, y0: 3, y: 3, vx: 4, vy: 0, vz: -16, r: .21, mass: 12, serial: 2 };
    const { flightN, flight, flightK } = mesh.uniforms;
    ctx.loose = [p];
    run(dt);
    expect(flightN.value).toBe(0);
    displacedObjects.set(90, false);
    for (const mod of [{ vz: 16 }, { z: -4 }, { x: 15 }, { mass: .12 }, { vy: 8 }, { z0: undefined }]) {
      ctx.loose = [{ ...p, ...mod }];
      run(dt);
      expect(flightN.value).toBe(0);
    }
    ctx.loose = [p];
    run(dt);
    const lead = (8 + .56 * 1.06) / 16;
    expect(flightN.value).toBe(1);
    expect(flight[0].x).toBeCloseTo(4 * lead - 2);
    expect(flight[0].z).toBeCloseTo(-.56 * 1.06);
    expect(flight[0].y).toBeCloseTo(.49);
    expect(flightK[0].z).toBeCloseTo(lead);
    run(.5);
    expect(flightN.value).toBe(1);
    expect(flightK[0].w).toBeCloseTo(.5);
    run(1);
    expect(flightN.value).toBe(0);
    p.serial++;
    run(dt);
    expect(flightN.value).toBe(1);
    cl.reset();
    expect(flightN.value).toBe(0);
    mesh.dispose();
  });
  it("samples a sloped bank and a rail in their own frames and freezes on pause", () => {
    const mesh = createCrowdSystem(), { cl, run, ctx } = audience({ mesh });
    const bank = { base: [0, 2, 0], sh: [1, 0, 0], out: 1, rows: 3, depth: 4.5, L: 20 };
    const rail = { ...bank, base: [0, 2, 25], out: -1, rows: 2 };
    cl._amb.userData.banks = [bank];
    cl._amb.userData.railCrowds = [rail];
    cl._ground = x => 2 + .15 * x;
    cl._buildZones();
    const { flightN, flight, flightK } = mesh.uniforms;
    const part = { x: -8, y: 4.65, z: 0, x0: -8.4, y0: 4.65, z0: 0, vx: 16, vy: 0, vz: 0, r: .3, mass: 2, serial: 4 };
    ctx.loose = [part, { ...part, x: 8, z: 25, x0: 8.4, z0: 25, vx: -16 }];
    cl.casualties.setShown(false);
    run(dt);
    expect(flightN.value).toBe(2);
    expect(flight[0].x).toBeCloseTo(1.5 * .55);
    expect(flight[1].x).toBeCloseTo(-.42);
    for (const f of flight) expect(f.y).toBeCloseTo(2 + .15 * f.x);
    ctx.paused = true;
    run(2);
    expect(flightN.value).toBe(2);
    expect(flightK[0].w).toBe(0);
    ctx.paused = false;
    ctx.loose = [];
    run(2);
    expect(flightN.value).toBe(0);
    mesh.dispose();
  });
});

describe("seeing an event together", () => {
  it("lets pit wall celebrations spread, taper and stop for danger", () => {
    for (const win of [true, false]) {
      const { cl, run } = audience();
      cl._pit = {
        boxes: [0], playerIdx: 0, bx: 0, bz: 0, by: 0, tx: 1, tz: 0, fx: 0, fz: 1,
        wallShift: 0, walkwayY: 0, trackYaw: 0, station: 0, photo: 5.7, minRail: -8, maxRail: 8,
      };
      const wall = () => {
        const v = cl._vigs[cl._startPitCheer(win)];
        return Array.from(v.a.subarray(0, v.n), id => cl._actors[id]);
      };
      const crew = wall(), starts = new Map(), kinds = new Set();
      expect(crew.length).toBe(win ? 6 : 3);
      run(10, t => {
        for (const a of crew) if (a.act) {
          if (!starts.has(a)) starts.set(a, t);
          kinds.add(a.act);
        }
      });
      expect(starts.size).toBe(crew.length);
      expect(Math.max(...starts.values()) - Math.min(...starts.values())).toBeGreaterThan(.25);
      if (win) expect(kinds.size).toBeGreaterThanOrEqual(3);
      else expect([...kinds]).toEqual([A.CLAP]);
      expect(crew.every(a => a.posed && !a.act)).toBe(true);
      run(13);
      const interrupted = wall();
      run(1.5);
      expect(interrupted.some(a => a.act)).toBe(true);
      if (win) cl.notify("crash", { level: 1, pos: { x: 0, y: 0, z: 50 } });
      else cl.notify("caution", { on: true });
      run(.1);
      expect(interrupted.every(a => a.active && !a.act)).toBe(true);
      if (!win) cl.notify("caution", { on: false });
      run(2);
      expect(interrupted.every(a => !a.act)).toBe(true);
    }
  });

  it("lets a pass for the lead continue while a crash takes priority", () => {
    const { cl, fans, run } = audience(), row = fans();
    run(.2);
    cl.notify("overtake", { toP1: true });
    run(.7);
    const { age, seed, duration } = cl._cue;
    const active = row.filter(a => a.reactT > .5).map(a => [a, a.react, a.reactT]);
    expect(active.length).toBeGreaterThan(3);
    cl.notify("lead_change", { playerLeads: true });
    expect(cl._cue).toMatchObject({ age, seed });
    expect(cl._cue.duration).toBeGreaterThan(duration);
    for (const [a, act, remaining] of active) expect(a).toMatchObject({ react: act, reactT: remaining, reply: 0 });
    cl.notify("crash", { level: 1, pos: { x: 0, y: 0, z: 60 } });
    expect(cl._cue.strength).toBeLessThan(0);
    expect(cl._cue.seed).not.toBe(seed);
    expect(row.every(a => a.gazeT > 0)).toBe(true);
  });

  it("keeps a phone in its owner's hand and leaves occupied spectators alone", () => {
    const { cl, fans, run } = audience(), row = fans();
    run(.2);
    const [speaker, seated, walker, other, carrier, photographer, phone, occupied] = row;
    const carryKid = 35, photog = 6, cupProp = 3, phoneProp = 2, right = 1;
    speaker.act = A.TALK; seated.act = A.SIT; walker.moving = true; carrier.act = carryKid; photographer.role = photog;
    cl._allocProp(cupProp, other.i, right);
    cl._allocProp(phoneProp, phone.i, right);
    const kinds = new Set();
    let recorded = false, seatedCheer = false;
    for (let i = 0; i < 10; i++) {
      cl._cue.radius = 0;
      for (const a of row) a.reply = a.react = a.reactT = 0;
      cl.notify("lights_out");
      for (const a of [speaker, walker, other, carrier, photographer]) expect(a.reply || a.react).toBe(0);
      expect([0, A.SIT_CHEER]).toContain(seated.reply || seated.react);
      expect([0, A.PHONE]).toContain(phone.reply || phone.react);
      recorded ||= (phone.reply || phone.react) === A.PHONE;
      seatedCheer ||= (seated.reply || seated.react) === A.SIT_CHEER;
      for (const a of row.slice(7)) if (a.reply || a.react) kinds.add(a.reply || a.react);
    }
    expect(kinds.size).toBeGreaterThanOrEqual(4);
    expect(kinds.has(A.PHONE)).toBe(false);
    expect(recorded && seatedCheer).toBe(true);
    occupied.react = 0;
    cl._respond(occupied, A.CHEER, .2, 1, 0, true);
    occupied.act = A.TALK; // starts talking during the wait
    cl._join(occupied);
    expect(occupied.react).toBe(0);
  });

  it("starts and finishes individual shots instead of lifting the whole group at once", () => {
    const { cl, run, add } = audience();
    run(.2);
    const v = cl._vigs[0];
    v.n = 4; v.f[0] = 25; v.f[1] = -1;
    const group = Array.from({ length: 4 }, (_, i) => {
      const a = add(i, 0);
      v.a[i] = a.i; a.vig = v.i;
      cl._allocProp(2, a.i, 1);
      return a;
    });
    cl._carSpeed = 25;
    const shot = group.map(() => []);
    for (let i = 0; i < 240; i++) {
      v.total += dt;
      cl._tPhones(v, dt);
      group.forEach((a, k) => { if (a.act === A.PHONE) shot[k].push(i); });
    }
    const filming = shot.filter(x => x.length);
    expect(filming.length).toBeGreaterThan(1);
    expect(new Set(filming.map(x => x[0])).size).toBeGreaterThan(1);
    expect(new Set(filming.map(x => x.at(-1))).size).toBeGreaterThan(1);
    expect(group.every(a => a.act === A.PHONE_LOW)).toBe(true);
  });

  it("staggers actual first gestures, intensity, pose choices and recovery, repeatably", () => {
    function sample() {
      const r = audience(), fans = r.fans();
      r.run(0.4);
      const event = () => r.cl.notify("overtake", { gained: 2 });
      event();
      const starts = new Map(), stops = new Map(), kinds = new Set();
      r.run(7, t => {
        for (const a of fans) {
          if (a.react && !starts.has(a)) { starts.set(a, t); kinds.add(a.react); }
          if (!a.react && starts.has(a) && !stops.has(a)) stops.set(a, t);
        }
      });
      const times = [...starts.values()], ends = [...stops.values()];
      expect(times.length).toBeGreaterThan(20);
      expect(times.length).toBeLessThan(36);
      expect(ends.length).toEqual(times.length);
      expect(kinds.size).toBeGreaterThanOrEqual(4);
      expect(new Set(times).size).toBeGreaterThanOrEqual(9);
      expect(Math.max(...times) - Math.min(...times)).toBeGreaterThan(0.55);
      expect(Math.max(...ends) - Math.min(...ends)).toBeGreaterThan(1.8);
      event();
      expect(fans.some(a => a.reply && !starts.has(a))).toBe(true);
      return [times, ends, [...kinds]];
    }
    expect(sample()).toEqual(sample());
  });

  it("lets nearby friends lead each other, with room for individual timing", () => {
    const { cl, fans, run } = audience(), row = fans();
    run(0.5);
    let close = 0, apart = 0, count = 0;
    for (let e = 0; e < 30; e++) {
      if (e) run(1.5);
      cl.notify("crash", { level: 1, pos: { x: -20, y: 0, z: 40 } });
      for (let i = 0; i < 10; i += 4) {
        close += Math.abs(row[i].gazeWait - row[i+1].gazeWait);
        apart += Math.abs(row[i].gazeWait - row[i+2].gazeWait);
        count++;
      }
    }
    expect(close / count).toBeGreaterThan(0.03);
    expect(apart / count).toBeGreaterThan(close / count * 1.1);
  });

  it("recognises a succession of contacts along the same rail as the same impact", () => {
    const { cl, run, fans } = audience(), row = fans();
    run(0.3);
    const pos = new THREE.Vector3(-82, 0, 72);
    cl.notify("crash", { level: 1, pos });
    const seed = cl._cue.seed;
    run(1.32, t => {
      cl.notify("crash", { level: 1, pos: { x: pos.x + t * 5, y: 0, z: pos.z } });
    });
    expect(cl._cue.seed).toBe(seed);
    expect(cl._cue.age).toBeGreaterThan(1.3);
    expect(row.every(a => a.gazeWait <= 0 && a.gazeT > 0)).toBe(true);
    cl.notify("crash", { level: 2, pos });
    expect(cl._cue.seed).not.toBe(seed);
  });

  it("continues to face an impact across the circuit as another car goes by, then releases it", () => {
    const { cl, ctx, run, fans } = audience(), row = fans();
    const pos = new THREE.Vector3(-135, 1, 95);
    ctx.rivals = [{ pos: new THREE.Vector3(104, 0, 13), speed: 38 }];
    run(0.5);
    cl.notify("crash", { level: 1, pos });
    expect(row.every(a => a.gazeWait > 0.5)).toBe(true);
    run(1.1, () => { ctx.rivals[0].pos.x -= 38 * dt; });
    cl.notify("near_miss", { pos: ctx.rivals[0].pos });
    cl.notify("overtake", { gained: 1 });
    run(1.5, () => { ctx.rivals[0].pos.x -= 38 * dt; });
    expect(row.filter(a => facing(a, pos) > 0.94).length).toBeGreaterThan(30);
    expect(row.every(a => a.gazeCar === null && a.gazeX === pos.x && a.gazeT > 0)).toBe(true);
    expect(row.every(a => !a.panicStage)).toBe(true);
    run(5);
    expect(row.every(a => a.gazeCar || a.gazeT <= 0)).toBe(true);
  });

  it("keeps the wreck in view after the first alarm without replaying the startle", () => {
    const mesh = createCrowdSystem();
    const { cl, run, ctx } = audience({ mesh });
    const pos = new THREE.Vector3(-135, 1, 95);
    cl.notify("wreck", { pos, level: 2 });
    run(13);
    const { look, watch } = mesh.uniforms;
    expect(look.value.w).toBe(0);
    expect(watch.value.toArray()).toEqual([-135, 1.6, 95, 1]);
    cl.notify("crash", { pos: new THREE.Vector3(24, 0, 10), level: 1 });
    run(.5);
    expect(look.value.x).toBe(24);
    expect(watch.value.x).toBe(-135);
    cl.notify("driver_ok", { pos });
    run(.8);
    const fading = watch.value.w;
    expect(fading).toBeGreaterThan(0);
    expect(fading).toBeLessThan(1);
    ctx.paused = true;
    run(2);
    expect(watch.value.w).toBe(fading);
    ctx.paused = false;
    run(2);
    expect(watch.value.w).toBe(0);
    cl.notify("wreck", { pos, level: 2 });
    run(8);
    expect(watch.value.w).toBe(1);
    cl.reset();
    expect(watch.value.w).toBe(0);
    mesh.dispose();
  });

  it.each([24, 60, 144])("only revisits an unresolved incident at %i Hz", hz => {
    const mesh = createCrowdSystem(), { cl, ctx } = audience({ mesh });
    const pos = new THREE.Vector3(-135, 1, 95);
    const advance = sec => {
      for (let i = 0; i < sec * hz; i++) cl.update(1 / hz, ctx);
      return mesh.uniforms.watch.value.w;
    };
    cl.notify("crash", { pos, level: 1 });
    expect(advance(8)).toBe(0);
    cl.notify("wreck", { pos, level: 2 });
    expect(advance(3)).toBe(0);
    cl.notify("scene_clear", { pos });
    expect(advance(9)).toBe(0);
    cl.notify("wreck", { pos, level: 2 });
    expect(advance(5)).toBeCloseTo(.5, 5);
    expect(advance(8)).toBe(1);
    cl.notify("scene_clear", { pos });
    expect(advance(2)).toBe(0);
    mesh.dispose();
  });

  it("does not let paused, cancelled or solemn scenes leak queued celebrations", () => {
    const { cl, ctx, fans, run } = audience(), row = fans();
    run(0.2);
    cl.notify("checkered", { win: true });
    const pending = row.filter(a => a.reply);
    expect(pending.length).toBeGreaterThan(15);
    const waits = pending.map(a => a.replyWait);
    ctx.paused = true;
    run(1.5);
    expect(pending.map(a => a.replyWait)).toEqual(waits);
    expect(cl._cue.age).toBe(0);
    ctx.paused = false;
    cl.notify("caution", { on: true });
    expect(pending.every(a => !a.reply)).toBe(true);
    expect(cl._cue.radius).toBe(0);
    cl.notify("caution", { on: false });
    cl.notify("overtake", { gained: 1 });
    cl.keepQuiet(true, 0, 10);
    run(1.5);
    expect(row.every(a => !a.reply && !a.react)).toBe(true);
  });
});

describe("surprise hazards", () => {
  it("shares one forest index and checks both sides of a bucket boundary", () => {
    const planted = [
      { x: 7.9, z: -8.1, H: 12 }, { x: 7.8, z: -12, H: 2, R: 2.6 },
      { x: -76, z: 805, H: 2, R: 1.7 }, { x: -11, z: 0, H: 0.2, R: 4 },
    ];
    const world = { userData: { forest: { planted } } };
    const brief = new DrawnSolids(world), walking = new DrawnSolids(world);
    brief.near(0, 0); brief.near(-76, 805);
    walking.indexForest();
    const another = new DrawnSolids(world);
    another.near(-76, 805);
    expect(another.wood).toBe(walking.wood);
    const cells = walking.wood.heads.size;
    for (const { x, z } of planted) {
      walking.near(x, z);
      for (let i = -18; i <= 18; i++) for (let k = -18; k <= 18; k++) {
        const p = [x + i * 0.101, z + k * 0.101, 0.26];
        expect(walking.hit(...p)).toBe(brief.hit(...p));
      }
    }
    expect(walking.wood.heads.size).toBe(cells);
    expect(walking.tiles.size).toBe(0);
  });

  it("keeps hold of a child's hand when a fire starts during the evacuation", () => {
    const { cl, run } = audience();
    const child = cl._castOf(cl.castClaim("KID", 3, 0, 0));
    const adult = cl._castOf(cl.castClaim("GUEST", 3.6, 0, 0));
    run(0.5);
    cl.notify("crash", { level: 3, pos: { x: 0, y: 0, z: 0 } });
    for (let i = 0; i < 210 && child.panicStage !== 8; i++) run(dt);
    expect(child.panicStage).toBe(8);
    run(0.4);
    const pos = { x: child.x - 0.7, y: 0, z: child.z };
    cl.notify("fire", { id: 51, pos, radius: 2.3, durationSec: 30 });
    let held = 0;
    run(6, () => {
      if (Math.hypot(child.x - pos.x, child.z - pos.z) > 4.2) return;
      expect(child.pair).toBe(adult.i);
      expect(Math.hypot(child.x - adult.x, child.z - adult.z)).toBeLessThan(0.7);
      held += dt;
    });
    expect(held).toBeGreaterThan(1);
    for (const a of [child, adult]) expect(Math.hypot(a.x - pos.x, a.z - pos.z)).toBeGreaterThan(5);
  });

  it("gives a fallen spectator time to get up when flames follow a crash", () => {
    const { cl, run, add } = audience();
    const fan = add(2, 0);
    fan.seed = 0.21;
    const pos = { x: 0, y: 0, z: 0 };
    cl.notify("crash", { level: 3, pos });
    for (let i = 0; i < 48 && fan.panicStage !== 2; i++) run(dt);
    expect(fan.panicStage).toBe(2);
    cl.notify("fire", { id: 52, pos, radius: 2.2, durationSec: 20 });
    run(0.1);
    expect(fan.panicStage).toBe(2);
    let up = 0;
    run(7, () => { if (fan.panicStage === 3) up += dt; });
    expect(up).toBeGreaterThan(0.8);
    expect(Math.hypot(fan.x, fan.z)).toBeGreaterThan(5);
  });

  it("moves people even from the precise impact point and avoids fences between samples", () => {
    const wall = { pos: [2.1, 0.8, 0], half: [0.075, 0.8, 2.4], yaw: 0 };
    const { cl, run, add } = audience({ worldColliders: [wall] });
    const at = add(0, 0), side = add(0.85, 0);
    cl.notify("wreck", { level: 2, pos: { x: 0, y: 0, z: 0 } });
    let crossed = false;
    run(5, () => {
      for (const a of [at, side]) if (cl.casualties.solids.hit(a.x, a.z, 0.16)) crossed = true;
    });
    expect(crossed).toBe(false);
    expect(Math.hypot(at.x, at.z)).toBeGreaterThan(4);
    expect(Math.hypot(side.x, side.z)).toBeGreaterThan(4);
  });

  it("changes course when a second fire cuts off an escape", () => {
    const { cl, run, add } = audience(), fan = add(1, 0);
    cl.notify("fire", { id: 1, pos: { x: 0, y: 0, z: 0 }, radius: 2.5 });
    for (let i = 0; i < 90 && fan.x < 3.3; i++) run(dt);
    expect(fan.panicStage).toBe(4);
    const pos = { x: fan.x + 1.7, y: 0, z: fan.z };
    cl.notify("fire", { id: 2, pos, radius: 2.5 });
    let closest = Infinity;
    run(6, () => {
      closest = Math.min(closest, Math.hypot(fan.x - pos.x, fan.z - pos.z));
    });
    expect(closest).toBeGreaterThan(1.5);
    expect(Math.hypot(fan.x, fan.z)).toBeGreaterThan(4.4);
    expect(Math.hypot(fan.x - pos.x, fan.z - pos.z)).toBeGreaterThan(4.4);
  });

  it("catches a delayed engine fire, releases a seated guest and preserves rescue, deck and casualty ownership", () => {
    let burning = false;
    const effects = { getEngineFirePos: out => burning ? out.set(0, 0.6, 16) : null };
    const { cl, run } = audience({ effects });
    const guest = cl.castClaim("GUEST", 0, 0, 16);
    cl.castPlace(guest, 0.4, 0, 16, 1, 0.2);
    const medic = cl.castClaim("MEDIC", 1, 0, 16), upper = cl.castClaim("GUEST", 1, 4, 16);
    const aid = cl._castOf(cl.castClaim("GUEST", -0.4, 0, 16));
    aid.taken = 1;
    run(2);
    expect(cl.castScared(guest)).toBe(false);
    burning = true;
    run(0.1);
    expect(cl.castScared(guest)).toBe(true);
    expect(cl._castOf(guest).set).toBe(false);
    expect(cl.castPlace(guest, 0.4, 0, 16, 1)).toBe(false);
    expect([medic, upper].every(h => !cl.castScared(h))).toBe(true);
    expect(aid.panicStage).toBe(0);
    const late = cl.castClaim("HELPER", 1.5, 0, 16);
    run(5);
    for (const h of [guest, late]) {
      const a = cl._castOf(h);
      expect(Math.hypot(a.x, a.z - 16)).toBeGreaterThan(5);
      expect(cl.castScared(h)).toBe(false);
    }
    burning = false;
    run(0.1);
    expect(cl.stats.fires).toBe(0);
  });

  it("holds independent clearances for live fires and two occupied car slots, easing out and resetting", () => {
    const mesh = createCrowdSystem(), shader = { uniforms: {} };
    mesh.bind(shader);
    const u = shader.uniforms, fire = { id: 7, active: true };
    const { cl, run } = audience({ mesh, effects: { getWorldFires: () => [fire] } });
    for (let i = 0; i < 2; i++) mesh.setClear(50 * i, 0, 20, 3, 1, i);
    const pos = new THREE.Vector3(12, 0.5, -1);
    cl.notify("fire", { id: 7, pos, radius: 3, durationSec: 90 });
    cl.notify("fire", { id: 8, pos: new THREE.Vector3(80, 0, 0), radius: 3, durationSec: 20 });
    run(0.5);
    expect(u.uCrowdLook.value.x).toBe(80);
    expect(u.uCrowdHeatN.value).toBe(2);
    const h = u.uCrowdHeat.value[0];
    expect(h.w).toBeGreaterThan(0.1);
    expect(h.w).toBeLessThan(0.5);
    run(4);
    expect(h.w).toBe(1);
    expect(h.z).toBeGreaterThan(4);
    cl.notify("driver_ok", { pos, unhurt: 1 });
    cl.notify("scene_clear", { pos });
    run(0.25);
    expect(cl.joy).toBe(0);
    expect(cl.applause).toBe(0);
    expect(mesh.uniforms.clear.value.map(s => s.w)).toEqual([1, 1]);
    fire.active = false;
    run(1);
    expect(h.w).toBeGreaterThan(0.5);
    expect(h.w).toBeLessThan(1);
    run(6);
    expect(u.uCrowdHeatN.value).toBe(1);
    cl.reset();
    expect(u.uCrowdHeatN.value).toBe(0);
    expect(u.uCrowdLook.value.w).toBe(0);
    mesh.dispose();
  });
});
