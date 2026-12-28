import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Sim, STATUS, TICK_RATE } from "../public/js/sim.js";
import { circuitGuide, parseTrack, buildReferenceLine, fnv1a64 } from "../public/js/track.js";
import { guideLap } from "../public/js/guide-lap.js";
import { contactChannels, contactHeader, driverWheelIndices } from "../public/js/telemetry.js";
import { PaceBook } from "../public/js/pace.js";
import { cornerSplits } from "../public/js/replay.js";
import { turnLabels } from "../public/js/session.js";
import { cornerPractice, prepareCorner, primeCornerRetry, checkAttempt, cornerPlan, TurnRecords, stationMetres } from "../public/js/corner-practice.js";

const asset = path => Uint8Array.from(readFileSync(new URL("../../assets/" + path, import.meta.url))).buffer;

beforeAll(async () => {
  vi.stubGlobal("fetch", async () => new Response(asset("practice/ar01.wasm")));
  try { await Sim.load(); } finally { vi.unstubAllGlobals(); }
});

describe("offline driving school", () => {
  const sessions = ["club", "week-902651", "gp"].flatMap(name => [[name,false],[name,true]]);
  it.each(sessions)("replays and restores all corners on %s (wet %s)", async (name, wet) => {
    const bytes = asset("tracks/" + name + "/track.bin");
    const track = parseTrack(bytes);
    const guide = circuitGuide(track);
    const book = new PaceBook("test", bytes, true, wet);
    const log = await guideLap(await Sim.instantiate(), track, { wet });
    // Replaying a wet reference with the weekly dry rule must never pass.
    if (wet) {
      const weekly = new PaceBook("test", bytes, false, true);
      expect(weekly.wet).toBe(false);
      await expect(weekly.replay(log, fnv1a64(track.bytes))).rejects.toThrow();
    }
    const ref = await book.replay(log, fnv1a64(track.bytes), {});
    const { tape, ticks, graph, lapTicks } = ref;
    expect(graph.tick.at(-1)).toBe(lapTicks);
    tape.seek(lapTicks + 10);
    tape.advance(0);
    expect(tape.curr.tick).toBe(lapTicks);
    expect(tape.speedAt(lapTicks + 1)).toBeCloseTo(tape.curr.speed, 5);
    expect(tape.speedAt((tape.prev.tick + lapTicks) / 2)).toBeCloseTo((tape.prev.speed + tape.curr.speed) / 2, 5);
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
    for (const wheel of [0,1,2,3]) {
      expect(tape.tireLoad(wheel)).toBeGreaterThan(0);
      expect(tape.tireCore(wheel)).toBeGreaterThan(0);
      expect(tape.tireGrip(wheel)).toBeGreaterThan(0);
      expect(tape.tireUtilization(wheel)).toBeGreaterThanOrEqual(0);
      expect(tape.tireUtilization(wheel)).toBeLessThanOrEqual(1);
      expect([tape.tireFx(wheel),tape.tireFy(wheel)].every(Number.isFinite)).toBe(true);
    }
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

    const controller = new AbortController();
    expect(guide.turns.length).toBe({club:10, "week-902651":14, gp:11}[name]);
    const cue = cornerPlan(track, guide, wet);
    const playhead = tape.time;
    for (const [index] of guide.turns.entries()) {
      const exercise = cornerPractice(guide, ref, index);
      const sim = await prepareCorner(track, exercise, controller.signal, () => {});
      expect(tape.time).toBe(playhead);
      expect(exercise.gates.every(g => g.speed > 0 && g.speed < 100)).toBe(true);
      const entry = sim.state();
      expect(cue(entry, exercise)?.number).toBe(index+1);
      expect(cue(entry, exercise)?.target).toBe(exercise.gates[1].speed);
      expect(entry.tick).toBe(exercise.start);
      expect(sim.wet).toBe(wet);
      const channels = contactChannels(sim, driverWheelIndices(entry));
      expect(channels).toHaveLength(contactHeader.length);
      expect(channels[0]).toBe(wet ? "wet" : "dry");
      expect(channels.slice(1).every(v => v !== "" && Number.isFinite(Number(v)))).toBe(true);
      expect(+channels[contactHeader.indexOf("load_fl_n")]).toBeCloseTo(sim.tireLoad(1), 0);
      exercise.previous = entry.lapProgress;
      let result, i = exercise.start;
      for (; i < exercise.finish && !result; ++i) {
        const o = i * 8;
        const status = sim.step(ticks.getInt16(o,true), ticks.getUint16(o+2,true),
          ticks.getUint16(o+4,true), ticks.getUint16(o+6,true));
        result = checkAttempt(exercise, sim.state(), i - exercise.start + 1, status);
      }
      expect(result, "Turn " + (index + 1)).toBe("Complete");
      expect(i).toBe(exercise.finish);
      for (const gate of exercise.gates) {
        expect(gate.actual).not.toBeNull();
        // Tape is sampled at 100 Hz, gate crossings at 400 Hz.
        expect(Math.abs(gate.speed-gate.actual)).toBeLessThan(.16);
      }
    }
    const exercise = cornerPractice(guide, ref, 0);
    controller.abort();
    await expect(prepareCorner(track, { ...exercise, start:0 }, controller.signal, () => {}))
      .rejects.toMatchObject({ name:"AbortError" });
    expect(book.best).toBeNull();
  }, 300_000);

  it("copies warm memory without sharing it and invalidates same-size replacement world assets", async () => {
    const track = parseTrack(asset("tracks/club/track.bin"));
    const ticks = new DataView(new ArrayBuffer(8*200));
    const exercise = { recording: { ticks, wet: false }, start: 200, gates: [] };
    const controller = new AbortController();
    const wall = { kind: 2, pos: [20, 1, 50], half: [2, 1, 1], yaw: 0 };
    const first = [wall], other = [{ ...wall, pos: [-28, 2, 46] }];
    const load = list => prepareCorner(track, exercise, controller.signal, () => {}, list);
    const a = await load(first);
    await primeCornerRetry(exercise);
    const b = await load(first);
    expect(a.e.memory.buffer).not.toBe(b.e.memory.buffer);
    const bytes = sim => Buffer.from(sim.e.memory.buffer);
    expect(bytes(a).equals(bytes(b))).toBe(true);
    for (let j = 0; j < 100; j++) {
      a.step(0, 53000, 0, 0);
      b.step(0, 53000, 0, 0);
    }
    expect(a.stateHash()).toBe(b.stateHash());
    const fresh = await load(other);
    const dv = new DataView(fresh.e.memory.buffer);
    expect(dv.getFloat32(fresh._colliderPtr + 8, true)).toBe(-28);
    exercise.recording.wet = true;
    const rain = await load(other);
    expect(rain.wet).toBe(true);
    expect(bytes(fresh).equals(bytes(rain))).toBe(false);
    controller.abort();
    await expect(load(other)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("warns earlier on wet approaches and clears the prompt past the apex", () => {
    const track = parseTrack(asset("tracks/club/track.bin"));
    const guide = circuitGuide(track);
    const wet = cornerPlan(track, guide, true), dry = cornerPlan(track, guide, false);
    const exercise = {number:1, gates:[{}, {speed:15}]};
    const apex = guide.turns[0].peakIdx;
    // At 30 m/s the cue threshold for the same 15 m/s target is
    // about 64 metres in dry conditions and 90 metres in rain.
    const i = guide.distance.findIndex(d => d >= guide.distance[apex] - 78);
    const state = {speed:30, lapProgress:i / track.S};
    expect(wet(state, exercise).brake).toBe(true);
    expect(dry(state, exercise).brake).toBe(false);
    expect(wet({...state, speed:15}, exercise).brake).toBe(false);
    expect(dry({...state, lapProgress:(apex+1)/track.S}, exercise)).toBeNull();
  });

  it("converts fractional stations to road metres on nonuniform sections", () => {
    const guide = {distance: [0,2,8,10]};
    expect(stationMetres(guide, -1)).toBe(0);
    expect(stationMetres(guide, 1/3)).toBe(2);
    expect(stationMetres(guide, .5)).toBe(5);
    expect(stationMetres(guide, 1)).toBe(10);
  });

  it("keeps tight corner labels apart and preserves the original apexes", () => {
    const apexes = [[10,20],[12,21],[11,19],[82,73]];
    const layout = turnLabels(apexes);
    for (const [i,[x,y]] of layout.entries()) {
      for (const [a,b] of layout.slice(0,i)) expect(Math.hypot(x-a,y-b)).toBeGreaterThan(19);
    }
    expect(apexes[0]).toEqual([10,20]);
    expect(layout[3]).toEqual(apexes[3]);
  });

  it("keeps faster clean attempts per layout, build and surface, even when storage fills", () => {
    const db = new Map();
    vi.stubGlobal("localStorage", {getItem:k=>db.get(k), setItem:(k,v)=>db.set(k,v)});
    try {
      const dry = new TurnRecords("xyz-build", 4);
      expect(dry.record(1, 3000)).toBe(true);
      for (const t of [3100,0,-2,2.5,Infinity,30000]) expect(dry.record(1,t)).toBe(false);
      expect(new TurnRecords("xyz-build",4).best).toEqual([null,3000,null,null]);
      expect(new TurnRecords("xyz-build-wet",4).best[1]).toBeNull();
      expect(new TurnRecords("xyz-newBuild",4).best[1]).toBeNull();
      db.set(dry.key,JSON.stringify([-2,null,5.5,1e9]));
      expect(new TurnRecords("xyz-build",4).best.every(t => t===null)).toBe(true);
      localStorage.setItem = () => { throw Error("Quota"); };
      expect(dry.record(1,2900)).toBe(true);
      expect(dry.best[1]).toBe(2900);
    } finally { vi.unstubAllGlobals(); }
  });

  it("rejects track cuts and a backwards crossing of the start line", () => {
    const attempt = () => ({ previous:.01, target:.07 });
    for (const flag of [STATUS.ERROR, STATUS.LAP_INVALID, STATUS.LIMITS]) {
      expect(checkAttempt(attempt(), { lapProgress:.08 }, 10, flag)).toBe("Outside track limits");
    }
    expect(checkAttempt(attempt(), { lapProgress:.02 }, 10, STATUS.OFF_TRACK)).toBeNull();
    expect(checkAttempt(attempt(), { lapProgress:.99 }, 10, STATUS.RUNNING)).toBe("Wrong direction");
    expect(checkAttempt(attempt(), { lapProgress:.02 }, TICK_RATE * 60, STATUS.RUNNING)).toBe("Time limit");
  });
});
