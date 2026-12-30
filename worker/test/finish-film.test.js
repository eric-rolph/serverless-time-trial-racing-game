import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Group, PerspectiveCamera, Vector3, Quaternion } from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
import { FinishRoute, reception } from "../public/js/finish-route.js";
import { AT, kit, Mover, PALM_BACK, PALM_THICK } from "../public/js/driver-figure.js";
import { DriverScene } from "../public/js/driver-scene.js";
import { FinishFilm } from "../public/js/finish-film.js";
import { Welcome } from "../public/js/finish-crew.js";
import { PitCrew } from "../public/js/pit-crew.js";

it("rewards today's result without downgrading an already earned face", () => {
  const events = [{}, { improved: true }, { tier: "BRONZE" }, { tier: "SILVER" }, { tier: "GOLD", ms: 98001, gold: 100000 }, { tier: "GOLD", ms: 98000, gold: 100000 }];
  const values = events.map(reception);
  expect(values.map(v => v.level)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(values.map(v => v.portrait)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(values.every((v, i) => !i || v.joy > values[i - 1].joy)).toBe(true);
  expect(reception({ tier: "BRONZE", previous: "5" })).toEqual({ ...values[2], portrait: 5 });
  expect(reception({ tier: "SILVER", previous: "Infinity" })).toEqual(values[3]);
  expect(reception({ rival: true })).toEqual(values[2]);
  expect(reception({ won: true })).toEqual(values[5]);
  expect(reception({ record: true })).toEqual(values[5]);
  expect(reception({ ms: 0, gold: 90000, previous: "6" })).toEqual(values[0]);
});

const course = name => {
  const bytes = readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url));
  const track = parseTrack(Uint8Array.from(bytes).buffer), layout = buildWorldLayout(track);
  const state = { pos: [...track.center[0]], speed: 52, tick: 14250, gear: 6,
    wheels: [7, 13, 17, 2].map(spin => ({ spin, pos: [0, 0, 0] })) };
  return { track, layout, pit: layout.pitLane, state };
};
let club;
beforeAll(() => { club = course("club"); });

describe("cooldown lap", () => {
  it.each(["club", "gp"])("brakes through %s pit entry and parks on the actual marks", name => {
    const { track, pit, state } = name === "club" ? club : course(name);
    const original = structuredClone(state);
    const route = new FinishRoute(track, pit, state);
    expect(route.duration - route.pitTime).toBeGreaterThan(4);
    expect(route.entry).toBeGreaterThan(route.length * .79);
    expect(route.state.wheels.map(w => w.spin)).toEqual([7, 13, 17, 2]);
    let lastD = 0, peak = 0, fastest = 0, vPit = 0, backwards = false, finite = true;
    for (let t = 0; t <= route.duration + .08; t += .05) {
      const pose = route.pose(t);
      backwards ||= route.d < lastD;
      lastD = route.d;
      fastest = Math.max(fastest, pose.speed);
      peak = Math.max(peak, Math.abs(route.accel));
      if (route.d >= route.entry) vPit = Math.max(vPit, pose.speed);
      finite &&= [...pose.pos, ...pose.quat, ...pose.wheels.flatMap(w => [...w.pos, w.spin, w.steer])].every(Number.isFinite);
    }
    expect(finite).toBe(true);
    expect(backwards).toBe(false);
    expect(peak).toBeLessThan(9.01);
    expect(fastest).toBeLessThanOrEqual(60.01);
    expect(vPit).toBeLessThanOrEqual(15.01);
    expect(route.state.speed).toBe(0);
    expect(route.at.distanceTo(new Vector3(...pit.playerBox.pos))).toBeLessThan(.001);
    expect(state).toEqual(original);
  });

  it("skips to the pits without moving the live car or changing its result", () => {
    const { state } = club, before = structuredClone(state);
    const film = new FinishFilm({ ...club, result: reception({}), cheer: vi.fn() });
    expect(film.inPits).toBe(false);
    film.toPits();
    expect(film.inPits).toBe(true);
    const t = film.time;
    film.toPits();
    expect(film.time).toBe(t);
    const car = film.advance(.05);
    expect(car.tick).not.toBe(state.tick);
    expect(car.wheels[0]).not.toBe(state.wheels[0]);
    expect(state).toEqual(before);
    film.close();
    expect(() => new FinishRoute(club.track, null, state)).toThrow(/pit entry/);
  });

  it.each([[-1, { won: true }], [1, { tier: "BRONZE" }]])("keeps the sleeves continuous through the exit and wave on side %i", (side, result) => {
    const { track, layout } = club, ground = layout.sampleGroundHeight;
    const drivers = new DriverScene({ track, layout, ambience: { userData: { sampleGroundHeight: ground } } });
    const film = new FinishFilm({ ...club, ground, drivers, result: reception(result), cheer() {} });
    const model = { position: new Vector3(), quaternion: new Quaternion(), userData: {} };
    const camera = new PerspectiveCamera(55, 16 / 9, .05, 200);
    const previous = new Map(), q = new Quaternion(), p = kit.V();
    let samples = 0, peak = 0, clearance = Infinity, twist = 0;
    film.side = side;
    film.toPits();
    for (let i = 0; i < 60 * 60 && !film.done; i++) {
      const state = film.advance(1 / 60);
      model.position.fromArray(state.pos);
      model.quaternion.fromArray(state.quat);
      film.frame(1 / 60, model, camera);
      if (!film.driver) continue;
      const { body, frames } = drivers.actors.find(a => a.on).m;
      if (film.driver.phase === "head surround") samples++;
      for (const l of body.limbs) {
        if (film.driver.phase === "head surround") {
          clearance = Math.min(clearance, l.s * frames[AT.CAR].into(p, l.elbow)[0]);
          twist = Math.max(twist, Math.abs(l.roll));
        }
        for (const i of [l.b.half, l.b.twist]) {
          q.fromArray(body.rot[i]).normalize();
          if (previous.has(i)) peak = Math.max(peak, previous.get(i).angleTo(q));
          else previous.set(i, new Quaternion());
          previous.get(i).copy(q);
        }
      }
    }
    expect(film.driver.done).toBe(true);
    film.close();
    expect(samples).toBeGreaterThan(40);
    expect(clearance).toBeGreaterThan(.10);
    expect(twist).toBeLessThan(2.4);
    expect(peak).toBeLessThan(.40);
  });

  it("follows a locked wrist across the angle seam without accumulating turns", () => {
    const { V, Q, set, addS, axisQ, turn } = kit;
    const m = new Mover(), b = m.body;
    for (const l of b.limbs) {
      // Fix the elbow and turn the grip around the wrist in either hand.
      const wrist = V(l.s * .18, 0, .42);
      function pose(fingers, normal) {
        b.tight = b.stiff = true;
        set(l.shoulder, l.s * .18, 0, 0);
        set(l.pole, 0, -1, 0);
        l.fingers.set(fingers);
        l.normal.set(normal);
        addS(l.palm, wrist, fingers, PALM_BACK);
        addS(l.palm, l.palm, normal, PALM_THICK);
        b.solveArm(l);
      }
      b.dt = 0;
      pose([0, 0, 1], [1, 0, 0]);
      const f = turn(V(), b.rot[l.b.fore], l.arm0), n = turn(V(), b.rot[l.b.fore], l.palm0);
      const grip = degrees => pose(f, turn(V(), axisQ(Q(), ...f, degrees * l.s * Math.PI / 180), n));
      grip(174);
      b.dt = 1 / 60;
      const before = new Quaternion().fromArray(b.rot[l.b.half]).normalize();
      grip(186);
      expect(l.roll * l.s).toBeLessThan(-3);
      expect(before.angleTo(new Quaternion().fromArray(b.rot[l.b.half]).normalize())).toBeLessThan(.11);
      let peak = 0;
      for (let i = 192; i <= 1080; i += 6) {
        grip(i);
        peak = Math.max(peak, Math.abs(l.sleeveRoll));
      }
      expect(peak).toBeLessThan(3.7);
      expect(l.sleeveRoll).toBeCloseTo(0, 3);
      grip(15);
      m.reset();
      grip(-90);
      expect(l.sleeveRoll).toBeCloseTo(l.roll, 6);
    }
  });

  it("keeps both hands free until the wheel is back, then removes the helmet, lands and celebrates", () => {
    const { track, layout } = club;
    const drivers = new DriverScene({ track, layout });
    const cheer = vi.fn(), result = reception({ won: true });
    const stands = [{ isMain: true, columns: 30, tiers: 12, base: [0, 0, -15], right: [1, 0, 0], fwdOut: [0, 0, -1], L: 32, stepD: 1, stepH: .5 }];
    const film = new FinishFilm({ ...club, drivers, cheer, result, stands });
    const model = { position: new Vector3(), quaternion: new Quaternion(), userData: {} };
    const camera = new PerspectiveCamera(55, .56, .05, 200);
    const shots = new Set(), phases = [];
    const { V, sub, turn, unit, dot } = kit;
    let raised = 1, lifting = 1, grips = 0;
    function alignment(b, l) {
      const forearm = unit(V(), sub(V(), l.wrist, l.elbow));
      const knuckles = turn(V(), b.rot[l.b.hand], l.arm0);
      return dot(forearm, knuckles);
    }
    film.toPits();
    for (let i = 0; i < 620 && !film.done; i++) {
      const state = film.advance(.08);
      model.position.fromArray(state.pos);
      model.quaternion.fromArray(state.quat);
      film.frame(.08, model, camera);
      if (film.driver && phases.at(-1) !== film.driver.phase) phases.push(film.driver.phase);
      const phase = film.driver?.phase;
      if (phase === "punches the air" || phase === "waves") {
        const b = drivers.actors.find(a => a.on).m.body;
        raised = Math.min(raised, alignment(b, b.right));
      }
      if (phase === "helmet off") {
        const { body, props } = drivers.actors.find(a => a.on).m;
        const inverse = kit.qinv(kit.Q(), props.helmet.wq);
        let onRim = 0;
        for (const l of body.limbs) {
          lifting = Math.min(lifting, alignment(body, l));
          // During the two-handed lift, check the solved palm in shell space.
          const p = turn(V(), inverse, sub(V(), l.palm, props.helmet.wp));
          if (Math.hypot(p[0] - l.s * .14, p[1] + .045, p[2] - .025) < .01 && l.short < .005) onRim++;
        }
        if (onRim === 2) grips++;
      }
      shots.add(film.shot);
      if (!Number.isFinite(film.focus + camera.fov)) throw Error(film.shot);
    }
    expect(raised).toBeGreaterThan(Math.cos(Math.PI / 6));
    expect(lifting).toBeGreaterThan(Math.cos(Math.PI / 3));
    expect(grips).toBeGreaterThan(8);
    expect(film.driver.done).toBe(true);
    expect(film.driver.landed).toBe(true);
    const actions = ["hands on the halo", "on the side of the car", "wheel on", "helmet off", "balaclava off", "jump", "on the ground", "punches the air", "waves", "home"];
    expect(phases.filter(s => actions.includes(s))).toEqual(actions);
    expect([...shots]).toEqual(expect.arrayContaining(["entry", "box", "wheel", "stands", "portrait", "landing", "welcome"]));
    expect(cheer.mock.calls.filter(([cue]) => cue !== "pass").map(([cue]) => cue)).toEqual(["stop", "reveal"]);
    film.close();
    expect(drivers.actors.some(a => a.on)).toBe(false);
  });
});

it("leaves a clear landing strip, seats the team on the floor and removes contact patches on exit", () => {
  const stops = { group: new Group(), frame: { x: 0, y: 0, z: 0, c: 1, s: 0, yaw: 0 } };
  const team = new PitCrew(5, -1, true);
  team.rows = team.people.map((_, i) => i);
  const party = new Welcome(-1, 4, stops, (x, z) => .03 * x - .02 * z);
  for (const p of party.spots) {
    expect(p.y).toBeCloseTo(.03 * p.x - .02 * p.z + .008, 5);
    expect(p.dx).toBeCloseTo(.03, 6);
    expect(p.dz).toBeCloseTo(-.02, 6);
  }
  const figures = { body: vi.fn(), hide: vi.fn() };
  team.hide = vi.fn();
  party.reveal = 0;
  const actions = new Set();
  for (let i = 0; i < 270; i++) {
    party.clock = i / 30;
    party.draw(1 / 30, team, figures);
    for (const p of team.people.slice(0, 14)) {
      for (const h of p.hands) actions.add(h.key);
      for (const foot of p.feet) if (Math.abs(foot.z) < 1 || Math.abs(foot.y) > .01) throw Error("Landing strip");
    }
  }
  expect(party.contact.count).toBe(28);
  expect([...actions]).toEqual(expect.arrayContaining(["wave", "punch", "clap", "dance", "salute"]));
  expect(stops.group.children).toHaveLength(1);
  party.close();
  expect(stops.group.children).toHaveLength(0);
});
