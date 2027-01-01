// The wrecker picks the car up and hauls it away, however it stands: lengthwise on the open road, with its nose, its tail or its flank at a barrier, in a
// race or not. Nobody of the crew is needed by name, each has a door of his own, and what the hands do can be measured.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { crashKind, loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";
import { HURT } from "../../tools/medic_clip.mjs";

const CIRCUITS = ["rot-916939", "rot-916937", "gp"], rigs = {};
let m;
beforeAll(async () => { m = await loadModules(); });
/** One director for each circuit; quite new if somebody has to be told apart. */
function rig(name, fresh = false) {
  if (rigs[name] && !fresh) return rigs[name];
  const track = m.parseTrack(Uint8Array.from(readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url))).buffer), R = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 });
  const read = R.rd._read.bind(R.rd); R.race = false; R.rd._read = (c) => { read(c); if (R.race) R.rd.isRace = true; };
  if (!fresh) rigs[name] = R;
  return R;
}
/** A place on the open road, metres from its middle, turned out of its direction. */
function onRoad(rd, n, lat, turn) { const P = rd.plan; rd.prepare(); const s = P.len * ((n * 0.618 + 0.1) % 1); P.at(s, lat); const road = Math.atan2(P.fx, P.fz); return { x: P.x, z: P.z, yaw: road + turn, road }; }
/** The i-th place at a barrier: nose, tail or flank, touching it, 20 cm or 50 cm from it, left and right by turns. */
function atBarrier(rd, i) {
  const P = rd.plan; rd.prepare(); const s = (P.len * ((i * 0.61803) % 1) + 40) % P.len, side = i & 1 ? 1 : -1, way = ["nose", "tail", "flank"][i % 3], gap = [0, 0.2, 0.5][Math.floor(i / 3) % 3];
  const lat = side * Math.max(0, P.read(P.room[side > 0 ? 1 : 0], s) - (way === "flank" ? 1.0 : 2.55) - gap); P.at(s, lat); const road = Math.atan2(P.fx, P.fz);
  return { x: P.x, z: P.z, road, yaw: way === "flank" ? road + 0.1 : road + side * (way === "nose" ? 1 : -1) * (Math.PI / 2 - 0.15), way };
}
/** The player's car stands there on its wheels and the crews are called. each(sc, t) in every frame while they work. */
function rescue(R, i, p, each = null, kind = {}) {
  const rd = R.rd, note = rd.notify; let taken = false, departed = false, removed = false;
  rd.notify = (k, d) => {
    if (k === "wreck") { d.pos.set(p.x, rd.ground(p.x, p.z) + 0.31, p.z); d.quat.setFromAxisAngle(new m.THREE.Vector3(0, 1, 0), p.yaw); R.ctx.carPos.copy(d.pos); R.ctx.carQuat.copy(d.quat); R.ctx.camPos.set(p.x - Math.sin(p.road) * 9, d.pos.y + 3, p.z - Math.cos(p.road) * 9); }
    return note.call(rd, k, d);
  };
  try {
    const r = measure(R, i, { kind: { ...crashKind(1), pose: "on wheels", level: 2, fire: false, worldFire: false, two: false, player: true, fps: 30, lost: 0, ...kind }, every: 9, each: (t) => {
      // The scene may clear in the same frame as the truck. The
      // player's wreck pose retains the removal after that point.
      if (departed && rd.wreckPose[0].removed) removed = true;
      const sc = rd.scenes[0];
      if (!sc.on) return;
      if (sc.loaded === 2) {
        taken = true;
        if (sc.vehicles.some(v => v?.kind === "craneFlatbed" && v.state === 3 && v.burden)) departed = true;
      }
      each?.(sc, t);
    } });
    return { taken, departed, removed, clear: r.clear };
  } finally { rd.notify = note; }
}

describe("the car goes up on the truck", () => {
  it.each(CIRCUITS)("standing lengthwise on the open road, %s", (name) => {
    const R = rig(name), left = []; R.race = false;
    [[1.5, 0], [-3, 0.2], [1.5, 0.4], [-3, 0], [1.5, 0.2], [-3, 0.4]].forEach(([lat, turn], n) => { const r = rescue(R, n, onRoad(R.rd, n, lat, turn)); if (!(r.taken && r.departed && r.removed)) left.push([lat, turn, n]); expect(r.clear).toBeLessThan(330); });
    expect(left).toEqual([]);
  }, 180_000);

  // 40 places on three circuits, with and without a race, are more than a test should take (they are run by hand); this is every seventh of them
  it.each(CIRCUITS)("with its nose, its tail or its flank at the barrier, %s", (name) => {
    const R = rig(name), left = [], ways = new Set();
    for (const [k, i] of [0, 7, 14, 23, 30, 37].entries()) { R.race = k % 2 === 1; const p = atBarrier(R.rd, i), r = rescue(R, i, p); ways.add(p.way); if (!(r.taken && r.departed && r.removed)) left.push([p.way, i, R.race]); expect(r.clear, `${p.way} ${i}`).toBeLessThan(330); }
    R.race = false; expect(ways.size).toBe(3); expect(left).toEqual([]);
  }, 240_000);

  it.each([14, 30])("plants before reversing a side step beside the medical car at barrier %i", (i) => {
    const R = rig("rot-916939", true), p = atBarrier(R.rd, i);
    // Keep the moving feet visible. Measure the actual root displacements,
    // including a short 0.4 m/s side step when the bag is in the way.
    let last, samples = 0, worst = 1;
    const r = rescue(R, i, p, (sc, t) => {
      for (const c of R.rd.crew) {
        if (c.phase !== 4 || c.job !== 5) continue;
        R.cc.camPos.set(c.px + 3, c.py + 1.6, c.pz + 3);
        R.cc.camFwd.set(-.7, -.4, -.7).normalize();
        const frame = { x: c.px, z: c.pz, t, h: c.h };
        if (last && last.h === c.h && t - last.t < .04) {
          const dx = frame.x - last.x, dz = frame.z - last.z;
          const d = Math.hypot(dx, dz);
          if (d > .30 * (t - last.t)) {
            frame.fx = dx / d;
            frame.fz = dz / d;
            if (last.fx != null) {
              samples++;
              worst = Math.min(worst, frame.fx * last.fx + frame.fz * last.fz);
            }
          }
        }
        last = frame;
      }
    });
    expect(samples).toBeGreaterThan(20);
    expect(worst).toBeGreaterThan(-.5);
    expect(r.taken && r.departed && r.removed).toBe(true);
    expect(r.clear).toBeLessThan(330);
  }, 60_000);

  it("gets in by his own door, facing the cab until he is over the sill", () => {
    const R = rig("rot-916939"), doors = new Map(), worst = { a: 0 };
    const returning = new Map();
    rescue(R, 0, onRoad(R.rd, 0, 3, 0.4), () => {
      for (const c of R.rd.crew) {
        if (c.h <= 255 || !c.veh) continue;
        if (c.phase === 4 && !returning.has(c.h)) {
          returning.set(c.h, { vehicle: c.veh, door: c.door, who: c.job, seen: 0, seated: false });
        }
        const rider = returning.get(c.h);
        if (rider && c.phase === 1 && c.sat) rider.seated = true;
        if (c.phase !== 5) continue;
        if (!rider || c.veh !== rider.vehicle || c.door !== rider.door) throw new Error("wrong door for " + c.job);
        const v = c.veh, side = c.door & 1 ? -1 : 1, dx = c.px - v.x, dz = c.pz - v.z, beside = (dx * Math.cos(v.yaw) - dz * Math.sin(v.yaw)) * side, face = Math.acos(Math.min(1, Math.max(-1, -Math.sin(c.yaw - v.yaw) * side))) * 180 / Math.PI;
        if (v.kind === "craneFlatbed") doors.set(c.job, c.door);
        // Boarding counts down from the duration of the movement.
        // The last second is already inside. Inspect the whole entry
        // while the hips are still outside the sill.
        if (c.wayI === 1 && beside > v.spec.W / 2 + 0.25) {
          rider.seen++;
          if (face > worst.a) Object.assign(worst, { a: face, who: c.job, kind: v.kind, t: c.t });
        }
      }
    });
    expect(returning.size).toBe(8);
    for (const { who, seen, seated } of returning.values()) {
      expect(seen, "exterior samples for " + who).toBeGreaterThan(0);
      expect(seated, "returned to the cab " + who).toBe(true);
    }
    expect(worst.a, JSON.stringify(worst)).toBeLessThan(60);
    expect([...doors.values()].sort()).toEqual([0, 1]); // the two of the crane truck
  }, 60_000);
});

describe("what the hands do", () => {
  it("carries the bag clear of the swinging front door on the right at club", () => {
    // Crew clip 4. On this approach the bag used to cut across the
    // trailing edge of the door even before the first step into the cab.
    const R = rig("club", true);
    let swinging = 0, entering = false, previous, largest = 0, samples = 0;
    const run = measure(R, 4, { seconds: 90, every: 1 / 30, each: () => {
      for (const c of R.rd.crew) {
        if (c.veh?.kind !== "medicalCar" || c.door !== 1 || c.prop !== "BAG") continue;
        if (c.there && c.phase === 4 && c.veh.doors[1] > .25 && c.veh.doors[1] < .90) swinging++;
        if (c.phase === 5) entering = true;
        if (c.veh.doors[1] < .03 || !c.there && !entering || c.phase === 5 && c.wayI) continue;
        // The shoulder turns towards the opening during the first step.
        // The case should not catch up by spinning through the wrist.
        const bag = R.cl._props[R.cl._actors[c.h & 255].propR];
        const M = R.cl._propArr[bag.kind], i = bag.idx * 16;
        const yaw = Math.atan2(M[i + 8], M[i + 10]);
        if (previous != null) {
          const diff = yaw - previous;
          largest = Math.max(largest, Math.abs(Math.atan2(Math.sin(diff), Math.cos(diff))));
          samples++;
        }
        previous = yaw;
      }
    } });
    expect(swinging).toBeGreaterThan(7);
    expect(entering).toBe(true);
    expect(samples).toBeGreaterThan(24);
    expect(largest).toBeLessThan(.14); // 8 degrees per 30 Hz frame
    expect(run.faults.filter(f => f.what === "bag")).toEqual([]);
  }, 60000);

  it("takes the same medical bag from each glove to the front door clamp and away", () => {
    const R = rig("rot-916939", true), bags = new Map();
    const grip = new Float64Array(12), position = new m.THREE.Vector3(), inv = new m.THREE.Matrix4();
    const result = rescue(R, 14, atBarrier(R.rd, 14), () => {
      for (const b of bags.values()) {
        if (!b.released || b.vehicle.trip !== b.trip) continue;
        const cargo = R.cl._props[b.id];
        if (!cargo.active || cargo.zeroed || cargo.cab !== b.vehicle || cargo.owner >= 0) throw new Error("case lost after handoff");
        const pose = R.cl._propArr[cargo.kind], i = 16 * cargo.idx;
        position.fromArray(pose, i + 12);
        if (b.visible < 15) b.step = Math.max(b.step, b.grip.distanceTo(position));
        b.grip.copy(position);
        b.visible++;
        const open = b.vehicle.doors[b.door];
        const closing = open > .15 && open < .85;
        const moving = b.vehicle.state === 3 && b.vehicle.v > 2;
        if (closing || moving) {
          // Vehicles advance after the crowd. Track the very same
          // instance while its door is closing and during acceleration.
          const panel = b.vehicle.bones[5 + b.door].matrixWorld;
          position.applyMatrix4(inv.copy(panel).invert());
          const x = b.door ? -.729 : .729;
          b.drift = Math.max(b.drift, Math.hypot(position.x - x, position.y - .968, position.z - .462));
          if (closing) b.closing++;
          if (moving) b.moving++;
        }
      }
      for (const c of R.rd.crew) {
        if (c.h <= 255 || c.veh?.kind !== "medicalCar" || c.door >= 2) continue;
        const actor = R.cl._actors[c.h & 255];
        if (c.phase === 4 && c.prop === "BAG" && !bags.has(c.h)) {
          bags.set(c.h, { door: c.door, id: actor.propR, vehicle: c.veh, trip: c.veh.trip, held: 0, atHook: false, released: false, latch: 0, handle: 0, pull: 0, ready: 0, gap: 0, rim: 0, tuck: 0, stepHead: 0, lastHead: null, curl: null, stepCurl: 0, visible: 0, closing: 0, moving: 0, drift: 0, grip: new m.THREE.Vector3(), step: 0 });
        }
        const bag = bags.get(c.h);
        if (!bag) continue;
        // The bag occupies the right hand on both approaches. Track
        // the left wrist in the moving panel from contact through the
        // first push, including the last frame with the door shut.
        if (c.phase === 4 && c.first && c.there && c.veh.doors[c.door] < .90) {
          if (!R.cl.castHand(c.h, "L", grip)) throw new Error("missing outside hand");
          position.fromArray(grip, 9);
          if (bag.wrist && bag.wrist.distanceTo(position) > .14) throw new Error("hand jumped on release");
          if (!bag.wrist) bag.wrist = new m.THREE.Vector3();
          bag.wrist.copy(position);
          if (c.veh.doors[c.door] < .20) {
            position.applyMatrix4(inv.copy(c.veh.bones[5 + c.door].matrixWorld).invert());
            // Locking the knees as the walk ended used to lift the
            // wrist by 30 mm for a frame while the handle moved sideways.
            if (bag.lastY && Math.abs(position.y - bag.lastY) > .012) throw new Error("glove lifted off the bar");
            bag.lastY = position.y;
            // The wrist is farther out when the arm crosses the chest.
            const dx = position.x - (c.door ? -1.063 : 1.082);
            const dy = position.y - (c.door ? 1.008 : 1.023);
            const dz = position.z - (c.door ? .082 : .131);
            bag.handle = Math.max(bag.handle, Math.hypot(dx, dy, dz));
            bag.latch++;
          }
        }
        // The glove must already be on the inside pull when the door
        // leaves its stop, and stay with the moving leaf through mid-swing.
        if (c.phase === 5 && c.wayI === 1 && c.t < 1.30) {
          if (!R.cl.castHead(c.h, grip)) throw new Error("missing medic head");
          position.fromArray(grip, 9);
          if (bag.lastHead) bag.stepHead = Math.max(bag.stepHead, position.distanceTo(bag.lastHead));
          else bag.lastHead = new m.THREE.Vector3();
          bag.lastHead.copy(position);
          bag.tuck++;
        }
        if (c.door && c.phase === 5 && c.wayI === 1 && c.t < 1.65) {
          // On a slope the elbow used to turn inside out while the
          // glove scarcely moved. Check the humerus, not the wrist.
          const pitch = actor.fin[8], roll = actor.fin[9];
          position.set(-Math.sin(roll), -Math.cos(roll) * Math.cos(pitch), Math.cos(roll) * Math.sin(pitch));
          if (bag.upper) {
            const turn = position.angleTo(bag.upper);
            if (turn > .37) throw new Error("free upper arm flipped " + turn);
          } else bag.upper = new m.THREE.Vector3();
          bag.upper.copy(position);
        }
        // Watch the rendered finger joints, including the approach.
        // A one-frame switch to GRIP can pass both wrist tests below.
        if (bag.released && (c.phase === 5 && c.wayI === 1 && c.t < .9 || c.sat) && c.veh.doors[c.door] > .37) {
          const curl = [actor.leftHand[2], actor.rightHand[2]];
          if (bag.curl) for (let i = 0; i < 2; i++) bag.stepCurl = Math.max(bag.stepCurl, Math.abs(curl[i] - bag.curl[i]));
          bag.curl = curl;
        }
        const ready = c.phase === 5 && c.wayI === 1 && c.t < .12;
        if (bag.released && (ready || c.sat) && c.veh.doors[c.door] > .39) {
          if (!R.cl.castHand(c.h, c.door ? "R" : "L", grip)) throw new Error("missing door hand");
          position.fromArray(grip, 9).applyMatrix4(inv.copy(c.veh.bones[5 + c.door].matrixWorld).invert());
          const dx = position.x - (c.door ? -.743 : .743);
          const dz = Math.max(0, Math.abs(position.z - .783) - .061);
          bag.gap = Math.max(bag.gap, Math.hypot(dx, position.y - 1.043, dz));
          // An earlier solution reached both grips but swung the free
          // elbow across the driver's eyes. Limit the arm's abduction.
          if (Math.abs(actor.fin[c.door ? 6 : 9]) > .8) throw new Error("high elbow");
          if (c.door) {
            // A bent arm may be alongside the body yet point up behind
            // the back. Project the upper arm into the car's up axis.
            const f = actor.fr, up = c.veh.body.elements;
            const pitch = actor.fin[5], roll = actor.fin[6];
            const x = Math.sin(roll), y = -Math.cos(roll) * Math.cos(pitch), z = Math.cos(roll) * Math.sin(pitch);
            let rise = 0;
            for (let i = 0; i < 3; i++) rise += up[i + 4] * (x * f[24 + i] + y * f[27 + i] + z * f[30 + i]);
            if (.28 * rise > .02) throw new Error("passenger elbow above shoulder " + .28 * rise);
          } else {
            if (!R.cl.castHand(c.h, "R", grip)) throw new Error("missing wheel hand");
            position.fromArray(grip, 9).applyMatrix4(inv.copy(c.veh.body).invert());
            bag.rim = Math.max(bag.rim, Math.hypot(position.x - .215, position.y - 1.08, position.z - .53));
          }
          if (ready) bag.ready++;
          if (c.sat && c.veh.doors[c.door] < .98) bag.pull++;
        }
        if (c.phase !== 5) continue;
        // Do not let the unloaded arm fold backwards across the neck
        // while the knee passes the post.
        if (c.wayI === 1 && actor.fin[5] > 2.45) throw new Error("free elbow inverted");
        if (c.prop !== "BAG" || actor.propR !== bag.id) {
          if (!bag.atHook) throw new Error("case lost before reaching clamp on door " + bag.door);
          bag.released = true;
          continue;
        }
        if (bag.released || bag.id < 0 || c.door !== bag.door) throw new Error("case changed hands");
        const prop = R.cl._props[bag.id];
        if (!prop.active || prop.owner !== actor.i || !R.cl.castHand(c.h, "R", grip)) throw new Error("missing grip");
        bag.held++;
        bag.grip.set(prop.x, prop.y, prop.z);
        // Last hand contact is just above the clamp. Measure in the
        // door frame, so neither the open angle nor camber is special.
        const panel = c.veh.bones[5 + c.door].matrixWorld;
        position.set(grip[9], grip[10], grip[11]).applyMatrix4(inv.copy(panel).invert());
        bag.atHook = c.veh.doors[c.door] >= .92 && Math.abs(position.x - (c.door ? -.674 : .674)) < .045
          && Math.abs(position.y - 1.01) < .045 && Math.abs(position.z - .568) < .045;
      }
    });
    expect([...bags.values()].map(b => b.door).sort()).toEqual([0, 1]);
    for (const bag of bags.values()) {
      expect(bag.held).toBeGreaterThan(60);
      expect(bag.released).toBe(true);
      expect(bag.ready).toBeGreaterThanOrEqual(2);
      expect(bag.latch).toBeGreaterThanOrEqual(4);
      expect(bag.handle).toBeLessThan(.03);
      expect(bag.pull).toBeGreaterThanOrEqual(10);
      expect(bag.gap).toBeLessThan(.05); // one glove radius
      expect(bag.rim).toBeLessThan(.05);
      expect(bag.stepCurl).toBeGreaterThan(.05);
      expect(bag.stepCurl).toBeLessThan(.35);
      expect(bag.tuck).toBeGreaterThan(30);
      expect(bag.stepHead).toBeLessThan(.060); // no recoil at 30 Hz
      expect(bag.step).toBeLessThan(.075);
      expect(bag.visible).toBeGreaterThan(20);
      expect(bag.closing).toBeGreaterThan(0);
      expect(bag.moving).toBeGreaterThan(0);
      expect(bag.drift).toBeLessThan(.001);
      expect(R.cl._props[bag.id].cab).toBeNull();
    }
    expect(result).toMatchObject({ taken: true, departed: true, removed: true });
  }, 60_000);

  it("the men on the ropes hold the car straight: without them it comes to the deck at more than twice the angle", () => {
    const off = [0, 0];
    for (const n of [0, 2, 7]) for (const cut of [0, 1]) {
      const R = rig("rot-916939", true), L = R.rd.scenes[0].rig.load; if (cut) { const hold = L.hold.bind(L); L.hold = (k, on, ...a) => hold(k, false, ...a); }
      let sum = 0, k = 0; measure(R, n, { kind: { ...crashKind(1), pose: "on wheels", level: 2, fire: false, worldFire: false, two: false, player: true, fps: 30, lost: 0 }, every: 9, each: () => { const q = R.rd.scenes[0]; if (!q.on || q.loaded !== 1 || q.lift !== 7 || L.weightOnWheels > 0.05) return; const e = Math.atan2(Math.sin(L.yaw - L.turnTo), Math.cos(L.yaw - L.turnTo)); sum += e * e; k++; } });
      expect(k).toBeGreaterThan(30); off[cut] += Math.sqrt(sum / k);
    }
    expect(off[1] / off[0], JSON.stringify(off)).toBeGreaterThan(2);
  }, 120_000);

  it("the operator's palms are on the knobs that move", () => {
    const R = rig("rot-916939"), { rd } = R, K = rd.crane, H = new Float64Array(12), A = [0, 0, 0], gaps = [], since = { L: [-1, 0], R: [-1, 0] };
    rescue(R, 0, onRoad(rd, 0, 3, 0.4), (q, t) => {
      const c = q.jobs?.[11], v = q.vehicles?.[4]; if (!c || c.act !== "LEVERS" || q.radio || q.lift < 2 || q.lift > 7) return;
      R.cc.camPos.set(c.px + 3, c.py + 1.6, c.pz + 3); R.cc.camFwd.set(-0.7, 0, -0.7);
      for (const [s, l] of [["L", c.ll], ["R", c.lr]]) if (rd.cast.castHand(c.h, s, H)) { if (since[s][0] !== l) since[s] = [l, t]; if (t - since[s][1] < 1.2) continue; /* on the way from one lever to another */ K._knob(q, v, l, A); const g = s === "L" ? 1 : -1; gaps.push(Math.hypot(...[0, 1, 2].map((i) => H[9 + i] - H[i] * g * 0.034 - H[3 + i] * 0.013 - A[i]))); }
    });
    gaps.sort((a, b) => a - b); expect(gaps.length).toBeGreaterThan(200); expect(gaps[Math.floor(gaps.length * 0.8)]).toBeLessThan(0.02); expect(gaps[gaps.length - 1]).toBeLessThan(0.055);
  }, 60_000);

  it("the steering wheel is in somebody's hands or on the car as long as it is seen", () => {
    const R = rig("rot-916939"), { rd } = R, lost = [];
    for (const hurt of ["back", "leg", "dizzy"]) { let away = 0, seen = 0; rescue(R, 0, onRoad(rd, 0, 3, 0.3), (q, t) => {
      const M = rd.medical, w = M?.live && M.m?.props.wheel; if (!w || !w.on) return; seen++; const v = R.ctx.carPos; R.cc.camPos.set(v.x + 3, v.y + 2.5, v.z + 3); R.cc.camFwd.set(-0.6, -0.4, -0.6).normalize();
      if (w.f !== 0) { away = 0; return; } // counted in the axes of a hand, a body or the car: it is held there
      let near = 1e9; for (const p of M.people) if (p.actor && p.used && p.shown) for (const o of [48, 60]) near = Math.min(near, Math.hypot(p.actor.fr[o + 9] - w.p[0], p.actor.fr[o + 10] - w.p[1], p.actor.fr[o + 11] - w.p[2]) - 0.16); // the rim is 16 cm from its middle
      away = near > 0.05 ? away + 1 / 30 : 0; if (away > 0.5) lost.push([hurt, +t.toFixed(1), +near.toFixed(2)]);
    }, { hurt: HURT[hurt] }); expect(seen).toBeGreaterThan(60); }
    expect(lost.slice(0, 3)).toEqual([]);
  }, 90_000);
});
