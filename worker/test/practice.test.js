import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Sim, STATUS, TICK_RATE } from "../public/js/sim.js";
import { circuitGuide, parseTrack, buildReferenceLine, fnv1a64 } from "../public/js/track.js";
import { guideLap } from "../public/js/guide-lap.js";
import { PaceBook } from "../public/js/pace.js";
import { cornerSplits } from "../public/js/replay.js";
import { cornerPractice, prepareCorner, checkAttempt } from "../public/js/corner-practice.js";

const asset = path => Uint8Array.from(readFileSync(new URL("../../assets/" + path, import.meta.url))).buffer;

beforeAll(async () => {
  vi.stubGlobal("fetch", async () => new Response(asset("practice/ar01.wasm")));
  try { await Sim.load(); } finally { vi.unstubAllGlobals(); }
});

describe("offline driving school", () => {
  it.each(["club", "week-902651", "gp"])("replays, seeks and restores a timed corner on %s", async name => {
    const bytes = asset("tracks/" + name + "/track.bin");
    const track = parseTrack(bytes);
    const guide = circuitGuide(track);
    const book = new PaceBook("test", bytes, true);
    const log = await guideLap(await Sim.instantiate(), track);
    const ref = await book.replay(log, fnv1a64(track.bytes), {});
    const { tape, ticks, graph, lapTicks } = ref;
    expect(graph.tick.at(-1)).toBe(lapTicks);
    tape.seek(lapTicks + 10);
    tape.advance(0);
    expect(tape.curr.tick).toBe(lapTicks);
    expect(tape.alpha).toBe(1);
    expect(tape.playing).toBe(false);
    tape.seek(-5);
    tape.advance(0);
    expect(tape.prev.tick).toBe(0);
    for (const wheel of tape.prev.wheels) {
      expect(wheel.pos.every(Number.isFinite)).toBe(true);
      expect(Math.hypot(...wheel.pos)).toBeGreaterThan(0);
    }
    tape.rate = .5;
    tape.playing = true;
    tape.advance(1000);
    expect(tape.time).toBe(TICK_RATE / 2);
    expect(tape.rpm()).toBeGreaterThan(0);
    const slower = { tick:graph.tick.map(t => t * 2) };
    const splits = cornerSplits(slower, graph, guide);
    expect(splits.reduce((total, s) => total + s.delta, 0)).toBeCloseTo(lapTicks / TICK_RATE);
    const line = buildReferenceLine(track, graph);
    expect(line.geometry.attributes.position.array.every(Number.isFinite)).toBe(true);
    line.userData.showAhead(.25);
    expect(line.geometry.drawRange.count).toBeGreaterThan(0);
    line.userData.showAhead(1);
    expect(line.geometry.drawRange.count).toBe(0);
    line.geometry.dispose();
    line.material.dispose();

    const exercise = cornerPractice(guide, ref, 3);
    const controller = new AbortController();
    const sim = await prepareCorner(track, exercise, controller.signal, () => {});
    expect(sim.state().tick).toBe(exercise.start);
    exercise.previous = sim.state().lapProgress;
    let result, i = exercise.start;
    for (; i < exercise.finish && !result; ++i) {
      const o = i * 8;
      const status = sim.step(ticks.getInt16(o,true), ticks.getUint16(o+2,true),
        ticks.getUint16(o+4,true), ticks.getUint16(o+6,true));
      result = checkAttempt(exercise, sim.state(), i - exercise.start + 1, status);
    }
    expect(result).toBe("Complete");
    expect(i).toBe(exercise.finish);
    controller.abort();
    await expect(prepareCorner(track, { ...exercise, start:0 }, controller.signal, () => {}))
      .rejects.toMatchObject({ name:"AbortError" });
    expect(book.best).toBeNull();
  }, 20000);

  it("rejects track cuts and a backwards crossing of the start line", () => {
    const attempt = () => ({ previous:.01, target:.07 });
    for (const flag of [STATUS.ERROR, STATUS.LAP_INVALID, STATUS.OFF_TRACK]) {
      expect(checkAttempt(attempt(), { lapProgress:.08 }, 10, flag)).toBe("Outside track limits");
    }
    expect(checkAttempt(attempt(), { lapProgress:.99 }, 10, STATUS.RUNNING)).toBe("Wrong direction");
    expect(checkAttempt(attempt(), { lapProgress:.02 }, TICK_RATE * 60, STATUS.RUNNING)).toBe("Time limit");
  });
});
