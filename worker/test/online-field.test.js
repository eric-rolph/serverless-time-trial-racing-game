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

it("uses the same wait count in results and incident review", () => {
  expect([0,1,2].map(waitCount)).toEqual(["0 waits","1 wait","2 waits"]);
});
