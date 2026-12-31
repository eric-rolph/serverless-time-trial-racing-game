import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CrewSpace } from "../public/js/crew-space.js";
import { CrewIdle, JOB } from "../public/js/crew-idle.js";
import { RescueDirector, _test } from "../public/js/rescue.js";
import { loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";

describe("space around the rescue team", () => {
  it("checks the whole path out of a jam, including an occupied midpoint", () => {
    const space = new CrewSpace();
    space.body(2, 0, 0);
    space.body(3, 0, 0.72);
    expect(space.canPass(2, 0, 1.5)).toBe(false);
    expect(space.canPass(2, 0.9, 0)).toBe(true);
    space.body(3, 0, 0.48);
    expect(space.canPass(2, 0, -0.3)).toBe(true);
    expect(space.canPass(2, 0, 0.1)).toBe(false);
    space.drop(3);
    expect(space.canPass(2, 0, 1.5)).toBe(true);
  });

  it("leaves room for an extended load beyond a person's radius", () => {
    const space = new CrewSpace();
    space.body(2, 0, 0, 0.3, "stand", 0);
    space.body(3, 0, 1.5);
    expect(space.canPass(2, 0, 0.75)).toBe(true);
    space.holding(2, 0.57, 0.32);
    expect(space.canPass(2, 0, 0.75)).toBe(false);
    expect(space.canPass(2, 0, -0.75)).toBe(true);
  });

  it("keeps physical limits when a jam forces a smaller gap", () => {
    const space = new CrewSpace();
    space.body(2, 0, 0);
    space.body(3, 0, 0.72);
    space.berth(2, 0.20);
    expect(space.safe(2, 0, 1, 1 / 60)).toBe(false);
    expect(space.stepFits(2, 0, 1, 1 / 60, true)).toBe(true);
    space.body(3, 0, 0.64);
    expect(space.stepFits(2, 0, 1, 1 / 60, true)).toBe(false);
    expect(space.stepFits(2, 0, -1, 1 / 60, true)).toBe(true);
  });

  it.each([0, 1])("queues on the door side of the rail for entrance %i", door => {
    const side = door ? -1 : 1;
    const vehicle = { x: 0, z: 0, yaw: 0, spec: { W: 2 }, pivots: { [5 + door]: [side,0,0] } };
    // A rail between the usual queue and the step ends beyond the pillar.
    // The forward spot has a direct walk back to the door.
    const space = new CrewSpace({ hit: (x, z) => Math.abs(x - side * 2.45) < 0.12 && z < -0.08 });
    space.body(1, side * 2, -0.45);
    const c = { id: 1, door, veh: vehicle, x: side * 2, z: -0.45 };
    RescueDirector.prototype._queueAt.call({ crew: [c], space }, c);
    const body = space._body(1);
    expect(body.held).toBe(true);
    expect(body.to.x * side).toBeGreaterThan(2.5);
    expect(body.to.z).toBeGreaterThan(0);
    expect(space.straight(body.to.x, body.to.z, c.x, c.z, 0.29)).toBe(true);
  });

  it.each([-1, 1])("covers the actual helmet and hips on exit side %i", side => {
    const space = new CrewSpace();
    // The driver is moving diagonally. The helmet has cleared the sill
    // before the hips. The toes are still in the car.
    const capsules = new Float64Array(16 * 7);
    capsules.set([0.78 * side, 0.38, 0.05], 0);
    capsules.set([1.26 * side, 0.35, 0.44], 3 * 7);
    const scene = { index: 0, upside: true, yaw: 0, pos: {x:0,z:0}, drv: { phase: "crawls out", out: false } };
    const director = { space, _exit: () => side, _bones: () => capsules };
    RescueDirector.prototype._driverRoom.call(director, scene);
    const head = space._body(900), hips = space._body(910);
    expect(Math.hypot(head.x - capsules[21], head.z - capsules[23])).toBeLessThan(head.r);
    expect(head.x * side).toBeGreaterThan(capsules[21] * side);
    expect(Math.hypot(hips.x - capsules[0], hips.z - capsules[2])).toBeLessThan(0.01);
    scene.drv.phase = "in the car";
    RescueDirector.prototype._driverRoom.call(director, scene);
    expect(space._body(900)).toBeNull();
    expect(space._body(910)).toBeNull();
  });

  it("releases the old flag footprint when joining the vehicle queue", () => {
    const member = { veh: { state: _test.V_PARKED }, scene: {}, kind: "flag", job: -1 };
    const director = {
      _letGo() {}, _act() {}, cast: {}, space: { release() {} },
      _seat() {}, _doorWay() {}, _go() {},
    };
    RescueDirector.prototype._home.call(director, member);
    expect(RescueDirector.prototype._outline.call(director, { ...member, there: true })).toBe("stand");
  });

  it.each([-1, 1])("only gives extra room to an elbow in the walking path on side %i", side => {
    const pose = new Float64Array(16 * 7), director = { _bones: () => pose };
    const helper = { scene: { drv: { out: true, x: 0.7 * side, z: 0 } }, px: 0, py: 0, pz: 0, yaw: 0, scale: 1, tuck: side };
    const close = () => RescueDirector.prototype._elbowBeside.call(director, helper);
    const end = side > 0 ? 31 : 73;
    pose.set([side * 0.35, 1.24, 0.08], end);
    expect(close()).toBe(true);
    pose[end + 1] = 1.65;
    expect(close()).toBe(false);
    pose[end + 1] = 1.24;
    pose[end] *= -1;
    expect(close()).toBe(false);
    pose[end] = side * 0.70;
    expect(close()).toBe(false);
  });

  it.each([30, 60, 120])("waits to kneel until a walking driver has passed at %i Hz", hz => {
    // Club #30. The boots clear the driver's path, the lowered head would not.
    const c = { id: 0, h: 305, px: 0, py: 0, pz: 0, yaw: -1.745, t: 0, P: new Float64Array(20) };
    const sc = { on: true }, other = { on: true, drv: { out: true, x: .88, z: 1.74 } };
    const idle = new CrewIdle({ crew: [c], scenes: [sc, other], cast: {}, _faceOf: () => 1.6,
      _look() {}, _act(person, act) { person.act = act; } });
    const job = idle.book[0];
    job.kind = JOB.GROUND;
    const step = () => { c.t += 1 / hz; idle.perform(c, sc, 1 / hz); };
    for (let i = 0; i < hz; i++) step();
    expect(c.act).toBe("IDLE");
    expect(c.t).toBe(0);
    expect(job.over).toBe(false);
    other.drv.z = -3;
    step();
    expect(c.act).toBe("GROUND");
    expect(c.t).toBeCloseTo(1 / hz);
    expect(job.held).toBe(0);

    // Do not leave a responder stuck waiting for a stationary driver.
    c.t = 0;
    other.drv.z = 1;
    for (let i = 0; i < 3 * hz && !job.over; i++) step();
    expect(job.over).toBe(true);
    expect(c.act).toBe("IDLE");
  });

  it("keeps the forearms clear while reaching over the inverted floor", async () => {
    const m = await loadModules();
    const bytes = readFileSync(new URL("../../assets/tracks/club/track.bin", import.meta.url));
    const track = m.parseTrack(Uint8Array.from(bytes).buffer);
    const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 });
    let working = 0;
    const run = measure(rig, 169, { seconds: 33, every: 1 / 30, each(t, dt) {
      if (t > 20 && rig.rd.crew.some(c => c.phase === _test.C_WORK && c.job === 4 && c.hold === 1 && c.scene.upside)) working += dt;
    }});
    expect(working).toBeGreaterThan(1.4); // the first one looks whether the car stands still before the others come: the doctor starts at another moment than before
    expect(run.faults).toEqual([]);
  }, 60_000);

  it("turns into the pickup without the forearm crossing the open door", async () => {
    const m = await loadModules();
    const bytes = readFileSync(new URL("../../assets/tracks/club/track.bin", import.meta.url));
    const track = m.parseTrack(Uint8Array.from(bytes).buffer);
    const rig = makeRig(m, {track, layout: m.buildWorldLayout(track), seed: 5});
    let entries = 0;
    const run = measure(rig, 58, { each() {
      if (rig.rd.crew.some(c => c.phase === _test.C_IN && c.job === 3 && c.veh.kind === "firePickup")) entries++;
    }});
    expect(entries).toBeGreaterThan(20);
    expect(run.hung).toBe(false);
    expect(run.faults.filter(f => f.group === "in and out" && /forearm|hand/.test(f.what))).toEqual([]); // about the forearm that holds on to the car
  }, 90_000);

  it("lets a driver crawl out without a responder turning across the helmet", async () => {
    const m = await loadModules();
    const bytes = readFileSync(new URL("../../assets/tracks/club/track.bin", import.meta.url));
    const track = m.parseTrack(Uint8Array.from(bytes).buffer);
    const rig = makeRig(m, {track, layout: m.buildWorldLayout(track), seed: 5});
    let samples = 0, nearest = Infinity;
    const run = measure(rig, 12, { seconds: 14, every: 1 / 30, each() {
      const {rd} = rig, sc = rd.scenes[0], c = rd.crew.find(p => p.phase === _test.C_WORK && p.job === 0);
      if (!c || sc.drv?.phase !== "crawls out" || sc.drv.out) return;
      const caps = rd._bones(sc);
      if (!caps) return;
      samples++;
      nearest = Math.min(nearest, Math.hypot(c.px - caps[21], c.pz - caps[23]));
    }});
    expect(samples).toBeGreaterThan(10);
    expect(nearest).toBeGreaterThan(0.25);
    expect(run.faults.filter(f => f.group === "people")).toEqual([]);
  }, 90_000);

  it.each([
    [33, "gets in", 74],
    [115, "waves the marshals in", 17],
  ])("keeps the driver's arms clear in GP scene %i", async (n, action, seconds) => {
    const m = await loadModules();
    const bytes = readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url));
    const track = m.parseTrack(Uint8Array.from(bytes).buffer);
    const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 6 });
    const drivers = rig.rd.drivers;
    expect(drivers.vehicles).toBe(rig.rd.vehicles);
    let poses = 0, raised = 0;
    const run = measure(rig, n, { seconds, every: 1 / 30, each() {
      const a = drivers.actors[0];
      if (a.st.phase !== action) return;
      poses++;
      const arm = a.m.body.limbs[1];
      if (arm.palm[1] > arm.shoulder[1]) raised++;
    }});
    expect(poses).toBeGreaterThan(25);
    expect(raised).toBeGreaterThan(8);
    expect(run.faults.filter(f => f.who === "driver:" + action && /arm|hand/.test(f.what))).toEqual([]);
  }, 90_000);
});
