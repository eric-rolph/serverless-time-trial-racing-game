import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { GRADE } from "../public/js/crowd-react.js";
import { HELP, WreckWatch, giveUpAfter, rolloverWait } from "../public/js/incidents.js";
import { VehicleContacts } from "../public/js/vehicle-contact.js";
import { Sim } from "../public/js/sim.js";
import { parseTrack } from "../public/js/track.js";

const DT = 1 / 60;
const AT = { x: 10, y: 1, z: -4 }, N = { x: 0, y: 0, z: 1 };

/** Run the watch for `sec` seconds and collect what it said. */
function run(w, sec, speed, { upY = 1, crippled = false, burning = false, trying = false } = {}) {
  const said = [];
  for (let t = 0; t < sec - 1e-9; t += DT) {
    const e = w.update(DT, speed, upY, crippled, burning, trying);
    if (e) said.push(e);
  }
  return said;
}

describe("WreckWatch", () => {
  it("remembers a held catch until a secondary intrusion, even if it is softer", () => {
    const w = new WreckWatch();
    w.hit(AT, N, 1.4, GRADE.SERIOUS, "", true);
    expect(w.heldBarrier).toBe(true);
    w.hit(AT, N, 0.7, GRADE.SERIOUS, "stand");
    expect(w.heldBarrier).toBe(false);
    expect(w.among).toBe(true);
    w.hit(AT, N, 1.6, GRADE.SERIOUS, "", true);
    expect(w.heldBarrier).toBe(false);
    w.reset();
    expect(w.heldBarrier).toBe(false);
  });
  it("leaves an ordinary stop alone", () => {
    const w = new WreckWatch();
    expect(run(w, 30, 0)).toEqual([]);
    w.hit(AT, N, 0.5, GRADE.HARD);
    expect(run(w, 30, 0)).toEqual([]); // a firm knock, then parked
    w.hit(AT, N, 1.4, GRADE.TAP); // graded as nothing much: not remembered
    expect(run(w, 10, 0)).toEqual([]);
  });

  it("calls for help when a car stops for good after a hard hit", () => {
    const w = new WreckWatch();
    w.hit(AT, N, 1.0, GRADE.SERIOUS);
    expect(run(w, 1.5, 12)).toEqual([]);
    expect(run(w, 2.4, 0.4)).toEqual([]);
    expect(run(w, 0.3, 0.4)).toEqual(["wreck"]);
    expect(w).toMatchObject({ active: true, level: HELP.STOPPED, overturned: false, fire: false });
    expect(w.pos).toEqual([10, 1, -4]);
    expect(run(w, 60, 0)).toEqual([]); // once is enough
  });

  it("calls at once, and for everybody, when the driver cannot go on", () => {
    const w = new WreckWatch(); w.out = true;
    let said = "", t = 0;
    for (; t < 3 && !said; t += 0.1) said = w.update(0.1, 12, 1, false, false); // still sliding
    expect(said).toBe("");
    for (t = 0; t < 3 && !said; t += 0.1) said = w.update(0.1, 0.2, 1, false, false);
    expect(said).toBe("wreck"); expect(t).toBeLessThan(0.8); expect(w.level).toBe(HELP.EMERGENCY);
    w.reset(); expect(w.out).toBe(false);
  });
  it("does not mind a short stop on the way", () => {
    const w = new WreckWatch();
    w.hit(AT, N, 1.0, GRADE.SERIOUS);
    expect(run(w, 2.2, 0)).toEqual([]);
    expect(run(w, 0.2, 3)).toEqual([]);
    expect(run(w, 2.2, 0)).toEqual([]);
  });

  it("treats a car on its roof as an emergency even without a recorded hit", () => {
    const w = new WreckWatch();
    expect(run(w, 0.6, 1, { upY: -1 })).toEqual([]);
    expect(run(w, 0.2, 1, { upY: -1 })).toEqual(["wreck"]);
    expect(w).toMatchObject({ level: HELP.EMERGENCY, overturned: true });
    expect(w.severity).toBeGreaterThanOrEqual(0.9);
    // Still tumbling at speed is not lying there
    expect(run(new WreckWatch(), 5, 9, { upY: -1 })).toEqual([]);
  });

  it("sends everybody when the car went in among spectators or burns", () => {
    let w = new WreckWatch();
    w.hit(AT, N, 0.4, GRADE.HORROR, "camp"); // hardly felt in the car, terrible outside it
    expect(run(w, 2.6, 0)).toEqual(["wreck"]);
    expect(w).toMatchObject({ level: HELP.EMERGENCY, among: true });
    w = new WreckWatch();
    expect(run(w, 2.6, 0, { burning: true })).toEqual(["wreck"]);
    expect(w).toMatchObject({ level: HELP.EMERGENCY, fire: true });
  });

  it("keeps the worst of several hits, and that people were hit", () => {
    const w = new WreckWatch();
    w.hit(AT, N, 1.2, GRADE.SERIOUS);
    run(w, 0.2, 20);
    w.hit({ x: 30, y: 0, z: 0 }, N, 0.7, GRADE.HARD);
    expect(w.pos[0]).toBe(10);
    w.hit({ x: 40, y: 0, z: 0 }, N, 0.5, GRADE.HORROR, "fan");
    expect(w.pos[0]).toBe(40);
    expect(w.severity).toBe(1.2);
    w.hit({ x: 50, y: 0, z: 0 }, N, 1.3, GRADE.SERIOUS);
    expect(w).toMatchObject({ severity: 1.3, among: true });
  });

  it("gets worse once, and starts afresh when the car drives on", () => {
    const w = new WreckWatch();
    w.hit(AT, N, 1.0, GRADE.SERIOUS);
    run(w, 3, 0);
    expect(run(w, 5, 0, { burning: true })).toEqual(["worse"]);
    expect(run(w, 5, 0, { burning: true })).toEqual([]);
    expect(run(w, 2, 0, { upY: 0, burning: true })).toEqual(["worse"]);
    expect(run(w, 1.4, 6)).toEqual([]);
    expect(run(w, 0.2, 6)).toEqual(["moved"]);
    expect(w).toMatchObject({ active: false, level: 0, overturned: false, fire: false });
    expect(run(w, 20, 0)).toEqual([]);
  });

  it("only has the debris swept when the car drives on from a hard hit", () => {
    const w = new WreckWatch();
    w.hit(AT, N, 1.0, GRADE.SERIOUS);
    expect(run(w, 4.9, 30)).toEqual([]);
    expect(run(w, 20, 30)).toEqual(["sweep"]);
    w.hit(AT, N, 0.7, GRADE.HARD); // not enough debris to bother
    expect(run(w, 20, 30)).toEqual([]);
  });

  it("notices a car that can only crawl because it lost a wheel", () => {
    const w = new WreckWatch();
    expect(run(w, 20, 3, { crippled: true })).toEqual([]);
    expect(run(w, 2.6, 0, { crippled: true })).toEqual(["wreck"]);
  });

  it("counts how long a car has been beyond driving, but not one that could simply drive on", () => {
    const w = new WreckWatch();
    w.hit(AT, N, 1.0, GRADE.SERIOUS);
    run(w, 20, 0);
    expect(w).toMatchObject({ active: true, stuck: 0 }); // shaken, but on its wheels: the driver decides
    run(w, 5, 0, { crippled: true, trying: true });
    expect(w.stuck).toBe(0); // still trying to get going
    run(w, 6, 0.5, { crippled: true });
    expect(w.stuck).toBeCloseTo(6, 1);
    run(w, 0.1, 3, { crippled: true });
    expect(w.stuck).toBe(0);
    run(w, giveUpAfter(true) + 0.1, 0, { upY: -1, trying: true }); // no throttle helps a car on its roof
    expect(w.stuck).toBeGreaterThan(giveUpAfter(true));
    expect(giveUpAfter(false)).toBeGreaterThan(giveUpAfter(true));
    expect(giveUpAfter(false, true)).toBeLessThan(1); expect(giveUpAfter(true, true)).toBeLessThan(1); // nobody sits in a fire and tries the throttle
    w.reset();
    expect(w.stuck).toBe(0);
  });

  it("forgets everything on reset and ignores a paused clock", () => {
    const w = new WreckWatch();
    w.hit(AT, N, 1.4, GRADE.HORROR);
    w.reset();
    expect(run(w, 30, 0)).toEqual([]);
    w.hit(AT, N, 1.4, GRADE.HORROR);
    for (let i = 0; i < 1000; i++) expect(w.update(0, 0, -1, true, true)).toBe("");
  });
});

it("holds the car where it is only while help is coming", () => {
  expect(rolloverWait(false, true)).toBe(2);
  expect(rolloverWait(false, false)).toBe(2);
  expect(rolloverWait(true, true)).toBeGreaterThan(10);
  expect(rolloverWait(true, false)).toBeGreaterThan(rolloverWait(true, true));
});

describe("VehicleContacts with the real physics", () => {
  let module, bytes, track;
  beforeAll(async () => {
    module = await WebAssembly.compile(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
    bytes = readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url));
    track = parseTrack(Uint8Array.from(bytes).buffer);
  });

  /** Drive the car flat out along the start straight into a vehicle parked `ahead` metres up the road. */
  async function drive({ ahead, across = 0, turn = 0, truck = {}, sec = 8, on = true }) {
    const sim = await Sim.instantiate(module);
    sim.loadTrack(bytes, false);
    const c = track.center[0], t = track.tangent[0];
    const yaw = Math.atan2(t[0], t[2]);
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    sim.setGridPose(c[0], c[1] + 1, c[2], yaw);
    const o = {
      active: on, x: c[0] + fx * ahead + fz * across, z: c[2] + fz * ahead - fx * across, yaw: yaw + turn,
      halfL: 3.3, halfW: 1.1, mass: 7500, ...truck,
    };
    const vc = new VehicleContacts(8);
    const hits = [];
    let deepest = -Infinity, best = 0, up = 0, vTop = 0;
    for (let i = 0; i < sec * 400; i++) {
      up = Math.max(0, up - 1);
      let flags = 0;
      if (up > 180) flags = 2;
      else if (up === 0 && sim.rpm() > 6400 && sim.gear() < 8) up = 200;
      sim.step(0, 65535, 0, flags);
      const s = sim.state();
      vTop = Math.max(vTop, s.speed);
      vc.step(1 / 400, [o], s, sim, (h) => hits.push({ ...h, i, v: s.speed }));
      const along = (s.pos[0] - o.x) * fx + (s.pos[2] - o.z) * fz;
      deepest = Math.max(deepest, along);
      best = (s.pos[0] - c[0]) * fx + (s.pos[2] - c[2]) * fz;
    }
    return { hits, deepest, best, vTop, s: sim.state(), damage: sim.damage(0), o };
  }

  it("drives through nothing when no vehicle is there", async () => {
    const r = await drive({ ahead: 60, on: false });
    expect(r.hits).toEqual([]);
    expect(r.best).toBeGreaterThan(75);
  });

  it("stops the car against a parked truck without letting it inside", async () => {
    const r = await drive({ ahead: 36 }); // about 95 km/h
    expect(r.hits.length).toBeGreaterThanOrEqual(1);
    expect(r.hits[0].approach).toBeGreaterThan(12);
    // Nose against the tail: car centre stays 2.2 + 3.3 m behind, give or take the crumple
    expect(r.deepest).toBeLessThan(-(2.2 + 3.3) + 0.6);
    expect(r.s.speed).toBeLessThan(1.5); // still at full throttle, still stuck behind it
    expect(r.damage).toBeGreaterThan(0.05);
    for (const v of [...r.s.pos, ...r.s.linVel, ...r.s.quat]) expect(Number.isFinite(v)).toBe(true);
    expect(r.s.pos[1]).toBeLessThan(track.center[0][1] + 2.5); // not thrown into the air
  });

  it("turns the car when it clips a corner", async () => {
    const r = await drive({ ahead: 60, across: 1.75, sec: 6 });
    expect(r.hits.length).toBeGreaterThanOrEqual(1);
    expect(Math.abs(r.s.angVel[1]) + Math.abs(2 * Math.atan2(r.s.quat[1], r.s.quat[3])
      - Math.atan2(track.tangent[0][0], track.tangent[0][2]))).toBeGreaterThan(0.05);
  });

  it("ignores inactive, distant and overflown vehicles", () => {
    const calls = [];
    const sim = { applyCarContact: (...a) => calls.push(a) };
    const state = { pos: [0, 5, 0], quat: [0, 0, 0, 1], linVel: [0, 0, 20], angVel: [0, 0, 0] };
    const vc = new VehicleContacts(2);
    const box = { active: true, x: 0, z: 5, yaw: 0, halfL: 3, halfW: 1, mass: 5000 };
    expect(vc.step(0.0025, [{ ...box, active: false }], state, sim)).toBe(false);
    expect(vc.step(0.0025, [{ ...box, z: 8 }], state, sim)).toBe(false);
    expect(vc.step(0.0025, [{ ...box, y: 1 }], state, sim)).toBe(false);
    expect(vc.step(0.0025, [{ ...box, y: 11, vz: -8 }], state, sim)).toBe(false);
    expect(vc.step(0.0025, null, state, sim)).toBe(false);
    expect(calls).toEqual([]);
    expect(vc.step(0.0025, [{ ...box, y: 4.5 }], state, sim)).toBe(true);
    expect(calls.length).toBe(1);
  });

  it("reports one long scrape once, and a second hit after a gap again", () => {
    const sim = { applyCarContact() {} };
    const state = { pos: [0, 0, 0], quat: [0, 0, 0, 1], linVel: [0, 0, 6], angVel: [0, 0, 0] };
    const list = [{ active: true, x: 0, z: 5, yaw: 0, halfL: 3, halfW: 1, mass: 5000 }];
    const vc = new VehicleContacts(2);
    let n = 0;
    const count = () => n++;
    for (let i = 0; i < 200; i++) vc.step(0.0025, list, state, sim, count);
    expect(n).toBe(1);
    state.pos[2] = -20;
    for (let i = 0; i < 200; i++) vc.step(0.0025, list, state, sim, count);
    state.pos[2] = 0;
    vc.step(0.0025, list, state, sim, count);
    expect(n).toBe(2);
    vc.reset();
    vc.step(0.0025, list, state, sim, count);
    expect(n).toBe(3);
  });

  it("pushes towards the car whichever side it is on, and moves with a moving vehicle", () => {
    const seen = [];
    const sim = { applyCarContact: (...a) => seen.push(a) };
    const box = { active: true, x: 0, z: 0, yaw: 0.4, halfL: 3, halfW: 1, mass: 5000 };
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      const state = {
        pos: [Math.cos(a) * 2, 0, Math.sin(a) * 2], quat: [0, Math.sin(k), 0, Math.cos(k)],
        linVel: [-Math.cos(a) * 10, 0, -Math.sin(a) * 10], angVel: [0, 0, 0],
      };
      seen.length = 0;
      expect(new VehicleContacts(1).step(0.0025, [box], state, sim), k).toBe(true);
      const [, , , nx, , nz, approach, j] = seen[0];
      expect(nx * state.pos[0] + nz * state.pos[2], k).toBeGreaterThan(0);
      expect(approach, k).toBeGreaterThan(0);
      expect(j, k).toBeGreaterThan(0);
    }
    // Same speed, same direction: no closing speed, so nothing but a gentle push apart
    const state = { pos: [0, 0, -5], quat: [0, 0, 0, 1], linVel: [0, 0, 12], angVel: [0, 0, 0] };
    const hits = [];
    new VehicleContacts(1).step(0.0025, [{ ...box, yaw: 0, vx: 0, vz: 12 }], state, sim, (h) => hits.push(h));
    expect(hits).toEqual([]);
  });
});
