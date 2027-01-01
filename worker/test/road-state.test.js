// The road that changes (docs/DRIVING-NEXT.md §9, package 6) in the game around the kernel: the rivals of a local race
// report where they drove, and the race's inputs with these reports give the same road again.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { roadTwin } from "../../tools/road-check.mjs";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { LocalRaceRecorder } from "../public/js/race-incidents.js";
import { applyPasses, hasRoadState, paintRoad, passWork, RoadPasses } from "../public/js/road-state.js";
import { TirePickup } from "../public/js/surface-geometry.js";
import { Sim, TICK_RATE } from "../public/js/sim.js";
import { surfaceGuide, parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";

const module = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
const file = readFileSync(new URL("../../assets/tracks/rot-970009/track.bin", import.meta.url));
const bytes = roadTwin(file), track = { ...parseTrack(bytes.buffer.slice(0)), bytes };
const cell = (road, i, lateral) => 3 * (40 * i + Math.floor((lateral + track.width[i] / 2 + 3) * 40 / (track.width[i] + 6)));

async function open(b = bytes) {
  const sim = await Sim.instantiate(module);
  sim.loadTrack(b);
  return sim;
}

describe("the road that changes", () => {
  it("keeps interpolated dust in its own layer without overwriting drying or brake marks", () => {
    const w = 3, h = 1, grid = new Float32Array(w * 120);
    // The centre of the ribbon falls half way between columns 19 and 20.
    for (let x = 0; x < w; x++) {
      grid[120*x + 3*19 + 2] = .25;
      grid[120*x + 3*20 + 2] = .75;
    }
    const road = new Uint8Array(4*w*h).fill(56), fine = new Uint8Array(4*w*h);
    const fresh = new Float32Array(w*h).fill(-1);
    paintRoad(grid, w, [5,6,7], fresh, road, w, h, 1, 2, fine);
    expect(Array.from(road)).toEqual([56,56,56,56, 0,56,0,56, 56,56,56,56]);
    expect([fine[0],fine[4],fine[8]]).toEqual([0,128,0]);
    grid.fill(0);
    paintRoad(grid, w, [5,6,7], fresh, road, w, h, 0, 1, fine);
    expect(fine.every(v => v === 0)).toBe(true);
  });

  it("preserves a single station in the middle of a texel and joins the lap in both update orders", () => {
    const w = 3, n = 12, grid = new Float32Array(n * 120);
    const fine = new Uint8Array(4 * w), road = new Uint8Array(4 * w);
    const paint = start => paintRoad(grid, n, [6,6,6], new Float32Array(w), road, w, 1, start, 3, fine);
    // Each texel holds three stations and its neighbour’s first.
    for (let i = 0; i < n; i++) {
      grid[120*i + 3*19 + 2] = grid[120*i + 3*20 + 2] = i === 5 ? .75 : i === 0 ? .25 : 0;
    }
    paint(1); paint(2); paint(0);
    expect([...fine]).toEqual([64,0,0,0, 0,191,0,0, 0,0,0,64]);
    grid.fill(0);
    paint(0);
    expect(fine[0]).toBe(0);
    expect(fine[11]).toBe(0);
    expect(fine[5]).toBe(191);
    paint(1);
    expect(fine.every(v => v === 0)).toBe(true);
  });

  it("keeps the kernel deposit in hub order through unloading and gives a seek priority", () => {
    const p = new TirePickup(), state = { speed: 42 };
    const sim = { features: () => 32, tireDirt: (i, k) => (i + 4*k + 1)/16 };
    p.begin(state, .25, 0, false, null, sim);
    for (let i = 0; i < 4; i++) {
      const loose = p.contact(i, i !== 2, .7, 0);
      expect(loose).toBe(i === 2 ? 0 : (i+1)/16);
      expect(p.dirt[i]).toBe((i+5)/16);
      expect(p.tread[i]).toBe((i+9)/16);
    }
    expect(p.body).toBe(7/64);
    const replay = { dirt: [.25,0,0,.5], tread: [.75,0,0,1] };
    p.begin(state, 0, 0, false, replay, sim);
    expect(Array.from(p.dirt)).toEqual(replay.dirt);
    expect(Array.from(p.tread)).toEqual(replay.tread);
    p.begin(state, 0, 0, false, null, sim);
    expect(p.dirt[0]).toBe(5/16);
    p.begin(state, .03, 0, true, null, sim);
    expect(p.contact(0, true, .3, 0)).toBe(0);
    p.begin(state, .03, 0, false, null, { ...sim, tireDirt: () => 0 });
    expect(Array.from(p.dirt)).toEqual([0,0,0,0]);
    expect(Array.from(p.tread)).toEqual([0,0,0,0]);
    p.begin(state, .1, 0, false, null, { ...sim, features: () => 0 });
    p.contact(0, true, .2, 2);
    expect(p.dirt[0]).toBeGreaterThan(0);
  });

  it("starts from the file, the same each time, with the line where the picture draws it", async () => {
    const sim = await open(), fresh = sim.roadHash(), road = sim.roadState(), { lineOff } = surfaceGuide(track);
    expect(hasRoadState(sim)).toBe(true);
    expect(road.length).toBe(track.S * 120);
    let out = 0;
    for (let i = 0; i < track.S; i++) {
      // The cell with the most rubber of a row lies on the drawn line, within a cell and the line's flat middle.
      const row = road.subarray(120 * i, 120 * i + 120), across = (track.width[i] + 6) / 40;
      let sum = 0, at = 0, top = 0;
      for (let k = 0; k < 40; k++) top = Math.max(top, row[3 * k]);
      for (let k = 0; k < 40; k++) if (row[3 * k] > top - 1e-4) { sum++; at += (k + 0.5) * across - track.width[i] / 2 - 3; }
      out = Math.max(out, Math.abs(at / sum - lineOff[i]));
    }
    expect(out).toBeLessThan(0.6);
    for (let t = 0; t < 400; t++) sim.step(0, 60000, 0, 0);
    expect(sim.roadHash()).not.toBe(fresh);
    sim.reset();
    expect(sim.roadHash()).toBe(fresh);
  });

  it("does not exist on a circuit without the bit", async () => {
    const sim = await open(roadTwin(file, { on: false })), passes = new RoadPasses();
    expect(hasRoadState(sim)).toBe(false);
    expect(sim.roadState()).toBeNull();
    expect(sim.tireDirt(0, 1)).toBe(0);
    passes.field(sim, 8, { get geom() { throw new Error("not looked at"); } });
    expect(passes.count).toBe(0);
  });

  it("takes the rivals of a race, and inputs with reports give the same road and car again", async () => {
    const { pitLane } = buildWorldLayout(bytes), settings = { laps: 5, gridSize: 8, skillMode: "club", level: 60, seed: 5, failures: false };
    const race = new AIRaceManager(track, { pitLane }), sim = await open(), recorder = new LocalRaceRecorder();
    recorder.reset();
    const setup = race.setupRace(buildLocalFallbackGrid(settings), settings, { tyreLife: false });
    const pose = [...setup.playerPose.pos, setup.playerPose.yaw], fresh = Float32Array.from(sim.roadState()), inputs = [];
    sim.setGridPose(...pose);
    race.goGreen();
    for (let t = 0; t < 40 * TICK_RATE; t++) {
      const q = [Math.round(3000 * Math.sin(t / 900)), t < 2000 ? 42000 : 12000, 0, 0];
      inputs.push(q);
      sim.step(...q);
      const state = sim.state();
      race.stepPhysics(1 / TICK_RATE, sim, state, false, 0);
      recorder.road.field(sim, state.tick, race);
    }
    const log = recorder.road.toArray(), { cars } = race;
    expect(cars.length).toBeGreaterThan(4);
    // About a report per car and 20 m.
    const driven = cars.reduce((m, c) => m + c.totalDist, 0);
    expect(log.length / 6).toBeGreaterThan(0.4 * driven / 20);
    expect(log.length / 6).toBeLessThan(1.3 * driven / 20);
    const road = sim.roadState();
    let more = 0, where = 0;
    for (let i = 0; i < road.length; i += 3) if (road[i] - fresh[i] > more) { more = road[i] - fresh[i]; where = Math.floor(i / 120); }
    expect(more).toBeGreaterThan(0.0005);
    expect(more).toBeLessThan(0.05);
    expect(where).toBeLessThan(track.S);

    const again = await open();
    again.setGridPose(...pose);
    let at = applyPasses(again, log, 0);
    inputs.forEach((q, t) => { again.step(...q); at = applyPasses(again, log, t + 1, at); });
    expect(at).toBe(log.length);
    expect(again.roadHash()).toBe(sim.roadHash());
    expect(again.stateHash()).toBe(sim.stateHash());
    // Without the reports it is another road.
    const alone = await open();
    alone.setGridPose(...pose);
    for (const q of inputs) alone.step(...q);
    expect(alone.roadHash()).not.toBe(sim.roadHash());
  }, 60_000);

  it("rubbers the driven line in and throws marbles beside it", async () => {
    const sim = await open(), passes = new RoadPasses(), { lineOff } = surfaceGuide(track), fresh = Float32Array.from(sim.roadState());
    for (let lap = 0, tick = 0; lap < 40; lap++) for (let i = 0; i < track.S; i += 2) passes.drive(sim, tick++, 0, track.S, i, lineOff[i], 20, 0);
    const road = sim.roadState(), i = 700;
    expect(road[cell(road, i, lineOff[i] + 0.8)]).toBeGreaterThan(fresh[cell(road, i, lineOff[i] + 0.8)] + 0.01);
    expect(passWork(34, 0)).toBeGreaterThan(10 * passWork(0, 0));

    // The picture: marbles beside the line and none on it from the start, rubber only where it has been laid since.
    const W = 512, H = 32, half = Float32Array.from({ length: W }, (_, x) => track.width[Math.floor((x + 0.5) / W * track.S)] / 2);
    const start = new Float32Array(W * H).fill(-1), out = new Uint8Array(4 * W * H), x = 200, at = Math.floor((x + 0.5) / W * track.S);
    const byte = (lateral, channel) => out[4 * (Math.floor((lateral / half[x] + 1) / 2 * H) * W + x) + channel];
    paintRoad(fresh, track.S, half, start, out, W, H);
    const side = lineOff[at] > 0 ? -1 : 1;
    expect(byte(lineOff[at], 0)).toBe(0);
    expect(byte(lineOff[at], 2)).toBeLessThan(10);
    expect(byte(side * (half[x] - 1), 2)).toBeGreaterThan(200);
    paintRoad(road, track.S, half, start, out, W, H, 0, 8);
    expect(byte(lineOff[at] + 0.8, 0)).toBeGreaterThan(5);
    expect(byte(side * (half[x] - 1), 0)).toBe(0);
  });
});
