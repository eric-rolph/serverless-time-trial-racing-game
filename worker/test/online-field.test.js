import { expect, it } from "vitest";
import { OnlineField, OnlineStandings, waitCount } from "../public/js/online-field.js";
import { STATUS } from "../public/js/sim.js";

function grid() {
  const track = { S: 4, center: [[0,0,0], [10,0,0], [10,0,30], [0,0,30]] };
  const world = {
    sims: [{}, {}, {}, {}], status: [1, 1, 1, 1], out: [false, false, false, false],
    states: [.375, .5, .25, .98].map(lapProgress => ({ lapProgress, checkpoints: 0 })),
  };
  return { track, world, board: new OnlineStandings(world, 0, track) };
}

it("uses physical distance through non-uniform bends and puts a reversing car behind the line", () => {
  const { track, world, board } = grid();
  const original = structuredClone(world);
  expect(board.update().map(r => [r.i, r.gapMetres])).toEqual([[1,0], [0,15], [2,30], [3,42]]);
  const guest = new OnlineStandings(world, 1, track);
  expect(guest.update().map(r => r.i)).toEqual([1,0,2,3]);
  expect(guest.rows[0].isPlayer).toBe(true);
  expect(world).toEqual(original);
  world.states[3].checkpoints = 7;
  expect(board.update()[0].i).toBe(3);
});

it("retains the finish order over the line, including ties and an excluded driver", () => {
  const { world, board } = grid();
  world.states[1].lapProgress = 0;
  world.status[1] |= STATUS.LAP_COMPLETE;
  world.states[3].checkpoints = 7;
  world.out[3] = true;
  expect(board.update().map(r => r.i)).toEqual([1,0,2,3]);
  world.status[0] |= STATUS.LAP_COMPLETE;
  expect(board.update().map(r => r.pos)).toEqual([1,1,3,4]);
  expect(board.rows[3].out).toBe(true);
});

it("keeps the leader ahead across the timing line, including lapped and reversing cars", () => {
  const { world, board } = grid();
  world.laps = 3;
  world.completedLaps = [1, 0, 0, 0];
  world.status[0] |= STATUS.LAP_COMPLETE;
  world.states[0].lapProgress = 0;
  world.states[3].checkpoints = 7;
  expect(board.update()[0]).toMatchObject({ i: 0, lap: 2, finished: false, distance: 80 });
  expect(board.interval()).toBe("AI 2 · 2 m behind");
  world.completedLaps[0] = 2;
  expect(board.update()[0]).toMatchObject({ i: 0, lap: 3, finished: false, distance: 160 });
  expect(board.interval()).toBe("AI 2 · 1 lap behind");
  world.states[0].lapProgress = .98;
  world.status[0] = STATUS.RUNNING;
  expect(board.update()[0].distance).toBeCloseTo(157.6);
  world.completedLaps[0] = 3;
  world.status[0] |= STATUS.LAP_COMPLETE;
  expect(board.update()[0]).toMatchObject({ i: 0, lap: 3, finished: true, distance: 240 });
});

it("shows the nearest active rival in metres from either seat and handles a tie", () => {
  const { track, world, board } = grid();
  const guest = new OnlineStandings(world, 1, track);
  board.update(); guest.update();
  expect(board.interval()).toBe("Guest · 15 m ahead");
  expect(guest.interval()).toBe("Host · 15 m behind");
  world.states[2].lapProgress = .378;
  board.update();
  expect(board.interval()).toBe("AI 1 · Alongside");
  world.out[2] = true;
  world.status[1] |= STATUS.LAP_COMPLETE;
  board.update();
  expect(board.interval()).toBe("AI 2 · 27 m behind");
  world.out[3] = true;
  board.update();
  expect(board.interval()).toBe("");
  world.out[2] = false;
  world.out[0] = true;
  board.update();
  expect(board.interval()).toBe("");
});

it("uses live human and AI poses for proximity without cars under a bridge or already out", () => {
  const { track, world } = grid();
  world.sims = world.sims.map(() => ({ rpm: () => 9000, gear: () => 2, drsOpen: () => 0 }));
  for (const state of world.states) Object.assign(state, {
    pos: [0, 1, 0], quat: [0, Math.SQRT1_2, 0, Math.SQRT1_2], wheels: [{}], speed: 32,
  });
  const ai = { ensureFleetPool() {}, _meshPool: new Map([0,1,2].map(i => [i, { userData: {} }])) };
  const field = new OnlineField(ai, world, 1, track);
  world.out[3] = true;
  field.draw(0, 1, () => {});
  expect(field.nearby.map(r => r.i)).toEqual([0,2]);
  expect(field.nearby[0].yaw).toBeCloseTo(Math.PI / 2);
  expect(field.nearby[1].v).toBe(32);
  world.states[2].pos[1] += 5;
  field.draw(20, 1, () => {});
  expect(field.dots.map(r => r.i)).toEqual([0,2]);
  expect(field.nearby.map(r => r.i)).toEqual([0]);
  world.out[1] = true;
  field.draw(40, 1, () => {});
  expect(field.nearby).toHaveLength(0);
});

it("fades a ghost without changing shared materials and restores opacity when a seat reconnects", () => {
  const { track, world } = grid();
  world.sims = world.sims.map(() => ({ rpm: () => 5000, gear: () => 2, drsOpen: () => 0 }));
  world.ghosted = [0,0,0,0];
  for (const s of world.states) Object.assign(s, {
    pos: [0,1,0], quat: [0,0,0,1], wheels: [{}], speed: 20,
  });
  const paint = { opacity: 1, clone() { return { opacity: this.opacity }; } };
  const meshes = [1,2,3].map(() => ({ userData: {}, material: paint, traverse(visit) { visit(this); } }));
  const ai = { ensureFleetPool() {}, _meshPool: new Map(meshes.entries()) };
  const field = new OnlineField(ai, world, 0, track, false, true);
  const draw = ms => { field.draw(ms, .5, () => {}); return meshes[0].material.opacity; };
  draw(0);
  world.ghosted[1] = 1;
  const fade = [16,32,48,64,80,96,112,128,144].map(draw);
  expect(fade[0]).toBeGreaterThan(.95);
  expect(fade.at(-1)).toBeLessThan(.4);
  for (let i = 1; i < fade.length; i++) expect(Math.abs(fade[i] - fade[i-1])).toBeLessThan(.15);
  expect(field.nearby.map(r => r.i)).toEqual([2,3]);
  expect(meshes[1].material).toBe(paint);
  expect(paint.opacity).toBe(1);
  world.ghosted[1] = 0;
  expect(draw(160)).toBeLessThan(.6);
  expect(field.nearby.map(r => r.i)).toEqual([1,2,3]);
  draw(204); draw(254);
  expect(meshes[0].material).toBe(paint);
});

it("keeps distant chassis, radar, brakes and wings current between suspension updates", () => {
  const { track, world } = grid();
  let wing = 0, poses = 0, wheels = 0, instruments = 0;
  world.inputs = world.sims.map(() => ({ steer: 0, throttle: 0, brake: 0 }));
  world.sims = world.sims.map(() => ({ rpm: () => 6000, gear: () => 3, drsOpen: () => wing }));
  for (const s of world.states) Object.assign(s, {
    tick: 0, pos: [0, 0, -30], quat: [0,0,0,1], speed: 20,
    wheels: Array.from({ length: 4 }, () => ({ pos: [0,0,-30], spin: 0, steer: 0, compression: .05 })),
  });
  const target = { userData: { setWheelPose() { ++wheels; }, updateTelemetry() { ++instruments; } } };
  const ai = { ensureFleetPool() {}, _meshPool: new Map([[0,target], [1,{ userData: {} }], [2,{ userData: {} }]]) };
  const field = new OnlineField(ai, world, 0, track);
  const draw = t => field.draw(t, .5, mesh => { if (mesh === target) ++poses; }, { x:0, y:0, z:0 }, { x:0, y:0, z:1 });
  draw(0);
  draw(8);
  expect([poses, wheels, instruments]).toEqual([2,1,1]);
  expect(field.nearby).toHaveLength(3);
  world.inputs[1].brake = 16000;
  draw(16);
  wing = 1;
  draw(24);
  expect([poses, wheels, instruments]).toEqual([4,3,3]);
  world.states[1].pos[2] = 18;
  draw(32);
  draw(40);
  expect([poses, wheels, instruments]).toEqual([6,5,5]);
});

it("uses the same wait count in results and incident review", () => {
  expect([0,1,2].map(waitCount)).toEqual(["0 waits","1 wait","2 waits"]);
});
