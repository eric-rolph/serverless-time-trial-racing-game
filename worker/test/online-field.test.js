import { expect, it } from "vitest";
import { OnlineStandings } from "../public/js/online-field.js";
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
