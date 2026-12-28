import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { buildTrackKinematics } from "../public/js/ai-race.js";
import { CAR } from "../public/js/car-data.js";
import { Sim } from "../public/js/sim.js";
import { parseTrack } from "../public/js/track.js";
import { leaveTyreMarks, RivalTyres } from "../public/js/tyre-marks.js";

function straight() {
  // Irregular spacing through the start line. 3:4 banking in x-y.
  const z = [0, 3, 7, 16, -11, -2];
  const track = { S: 6, center: z.map(n => [0,0,n]), tangent: z.map(() => [0,0,1]), width: z.map(() => 12),
    splatTrackEvolution: vi.fn(), tickTrackEvolution: vi.fn() };
  const ai = { geom: { sideX: z.map(() => .8), sideY: z.map(() => .6), sideZ: z.map(() => 0),
    cumS: [0, 3, 7, 16, 43, 52], segLen: [3, 4, 9, 27, 9, 2] } };
  const sim = { partFlags: () => 0, tireLoad: () => CAR.weightN / 4 };
  const state = { speed: 18, tick: 30, lapProgress: 0, wheels: [-1,1,-1,1].map((x,i) => ({
    pos: [x*.8 - .18, x*.6 + .24, i < 2 ? 1.3 : -1.3], slipRatio: i === 1 ? -.74 : 0, slipAngle: i === 3 ? -.32 : 0,
  })) };
  return { track, ai, sim, state, calls: track.splatTrackEvolution.mock.calls };
}

describe("session tyre marks", () => {

  it("emits all 32 independent wheel strips without connecting a ghost across a rejoin or drawing through the pits", () => {
    const { track, ai, sim, state, calls } = straight();
    track.up = track.center.map(() => [-.6,.8,0]);
    const effects = { rivalSkid: vi.fn(), rivalSmoke: vi.fn() };
    const trails = new RivalTyres(effects, { x:0, y:0, z:0 }, -1); // observer
    const seats = Array.from({ length: 8 }, (_,i) => i);
    const world = { tick: 0, sims: seats.map(() => sim), out: seats.map(() => false),
      inputs: seats.map(() => ({ brake: 65535 })), states: seats.map(() => structuredClone(state)),
      ghosted: new Uint8Array(8), pits: seats.map(() => ({ onPitAsphalt: false })) };
    function frame() {
      world.tick += 10;
      for (const i of seats) {
        const s = world.states[i];
        s.tick = world.tick;
        for (const w of s.wheels) {
          w.pos[2] += .31 + i * .01;
          w.slipRatio = -.7;
        }
      }
      leaveTyreMarks(track, ai, false, world, state, sim, 0, false, 0, trails);
    }
    frame(); frame();
    expect(calls).toHaveLength(64);
    expect(effects.rivalSkid).toHaveBeenCalledTimes(32);
    expect(new Set(trails.rows.map(r => r.at)).size).toBe(32);
    expect(trails.rows[31].at.z).toBeCloseTo(-1.3 + .76);
    world.ghosted[7] = 1;
    world.pits[2].onPitAsphalt = true;
    frame();
    world.ghosted[7] = 0;
    world.pits[2].onPitAsphalt = false;
    frame();
    expect(effects.rivalSkid).toHaveBeenCalledTimes(80);
    frame();
    expect(effects.rivalSkid).toHaveBeenCalledTimes(112);
  });

  it("puts the close-up trail on a rival's loaded tyre and never bridges a gap", () => {
    const { track, ai, sim, state } = straight();
    track.up = track.center.map(() => [-.6, .8, 0]);
    state.linVel = [0,0,24];
    // Local lock cues are already drawn by the player's effects.
    const s = structuredClone(state);
    s.wheels[3].slipAngle = 0;
    const skid = [], smoke = [];
    const trails = new RivalTyres({
      rivalSkid(start, side, end, across) {
        skid.push({ start: start.clone(), end: end.clone(), width: across.length() });
      },
      rivalSmoke(point, speed) { smoke.push([point.clone(), speed]); },
    }, { x: 0, y: 0, z: 0 }, 0);
    let loaded = true;
    const peer = { partFlags: () => 0, tireLoad: () => loaded ? CAR.weightN / 4 : 0 };
    const world = { sims: [sim,peer], states: [state,s], out: [false,false],
      inputs: [{ brake: 65535 }, { brake: 65535 }] };
    const frame = n => {
      world.tick = s.tick = 10 * n;
      s.wheels[1].pos[2] = .3 * n;
      leaveTyreMarks(track, ai, false, world, state, sim, 0, false, 0, trails);
    };
    frame(1); frame(2);
    expect(skid).toHaveLength(1);
    expect(skid[0].start.z).toBeCloseTo(.3, 5);
    expect(skid[0].end.z).toBeCloseTo(.6, 5);
    expect(skid[0].width).toBeCloseTo(.127, 5);
    expect(skid[0].end.x*.8 + skid[0].end.y*.6).toBeCloseTo(1, 5);
    expect(smoke).toHaveLength(1);
    expect(smoke[0][0]).toEqual(skid[0].end);
    loaded = false;
    frame(3);
    loaded = true;
    frame(4);
    s.wheels[1].slipRatio = 0; // full pedal with wheels rolling
    frame(5); frame(6);
    s.wheels[1].slipRatio = -.8;
    frame(7);
    expect(skid).toHaveLength(1);
    expect(smoke).toHaveLength(1);
    frame(8);
    expect(skid).toHaveLength(2);
    expect(smoke).toHaveLength(2);
  });

  it("separates all four loaded patches, including left locks, across a banked start line", () => {
    const { track, ai, sim, state, calls } = straight();
    leaveTyreMarks(track, ai, false, null, state, sim, .25, false, .56);
    expect(calls).toHaveLength(4);
    for (const [i, [s, lat, load, slip, wet, brake, dt, width]] of calls.entries()) {
      expect(s).toBeCloseTo(i < 2 ? 1.3 : 52.7, 6);
      expect(lat).toBeCloseTo(i%2 ? 1 : -1, 6);
      expect([load, slip, wet, brake, dt, width]).toEqual([1, [0,.74,0,.32][i], .56, .25, .00625, 6]);
    }
  });

  it("omits stationary, pit, airborne, unloaded, shed and off-asphalt contacts", () => {
    const { track, ai, sim, state, calls } = straight();
    const run = pit => leaveTyreMarks(track, ai, false, null, state, sim, 0, pit, 0);
    run(true);
    state.speed = 0;
    run();
    state.speed = 20;
    sim.partFlags = () => 1 << 11;
    sim.tireLoad = i => i === 3 ? 0 : 1900;
    state.wheels[0].pos = [5.6,4.2,1];
    state.wheels[2].pos = [-2,3,1];
    run();
    expect(calls).toHaveLength(0);
    state.wheels[0].pos = [.8,.6,1];
    run();
    expect(calls).toHaveLength(1);
  });

  it("covers both online seats and both bots in stable order without painting a retired seat", () => {
    const { track, ai, sim, state, calls } = straight();
    const world = { sims: Array(4).fill(sim), states: Array(4).fill(state), tick: 10,
      inputs: [0,1,2,3].map(i => ({ brake: 21845*i })), out: [true,false,false,false] };
    const run = who => leaveTyreMarks(track, ai, false, world, state, sim, who, false, 0);
    run(0);
    expect(calls).toHaveLength(12);
    expect(calls.map(c => c[5])).toEqual([1/3,2/3,1].flatMap(v => Array(4).fill(v)));
    run(1/3);
    expect(calls.slice(12)).toEqual(calls.slice(0,12));
  });

  it("uses the inside front tyre for a line-following lock and does not paint pit or retired cars", () => {
    const { track, ai, sim, state, calls } = straight();
    const car = { s: 14, lat: 2, v: 32, pitPhase: "track", crab: 0, slipYaw: 0, brake: .9, lockupTimer: .2, lockupSide: -1 };
    ai.phase = "racing";
    ai.cars = [car, { ...car, retired: true }, { ...car, pitPhase: "box" }];
    leaveTyreMarks(track, ai, true, null, state, sim, 0, true, 0);
    expect(calls).toHaveLength(4);
    expect(calls[0][1]).toBeCloseTo(2-.84);
    expect(calls[1][1]).toBeCloseTo(2+.84);
    expect(calls.map(c => c[3])).toEqual([.6,0,0,0]);
  });

  it("preserves rubber volume across 30, 60 and 144 Hz draws with stalls", () => {
    for (const hz of [30,60,144]) {
      const { track, ai, sim, state, calls } = straight();
      state.tick = 0;
      for (let frame = 1; frame <= hz; ++frame) {
        if (frame % 5 === 0 && frame !== hz) continue;
        while (state.tick < Math.floor(frame * 400 / hz)) {
          ++state.tick;
          leaveTyreMarks(track, ai, false, null, state, sim, 0, false, .65);
        }
      }
      expect(track.tickTrackEvolution).toHaveBeenCalledTimes(40);
      expect(calls.reduce((t, args) => t + args[6], 0)).toBeCloseTo(1, 6);
    }
  });

  it("reads a moving WASM car without changing its replay hash", async () => {
    const bytes = path => Uint8Array.from(readFileSync(new URL("../../assets/" + path, import.meta.url)));
    const sim = await Sim.instantiate(new WebAssembly.Module(bytes("practice/ar01.wasm")));
    const track = parseTrack(bytes("tracks/club/track.bin").buffer);
    sim.loadTrack(track.bytes);
    const ai = { geom: buildTrackKinematics(track) };
    track.splatTrackEvolution = vi.fn();
    track.tickTrackEvolution = vi.fn();
    const drive = enabled => {
      sim.reset();
      for (let i = 0; i < 750; ++i) {
        sim.step(0, 65535, 0, 0);
        if (enabled) leaveTyreMarks(track, ai, false, null, sim.state(), sim, 0, false, .2);
      }
      return sim.stateHash();
    };
    expect(drive(true)).toBe(drive(false));
    const calls = track.splatTrackEvolution.mock.calls;
    expect(calls.length).toBeGreaterThan(100);
    expect(calls.every(c => c.every(Number.isFinite))).toBe(true);
    expect(Math.abs(calls[0][1]-calls[1][1])).toBeCloseTo(1.68, 1);
  }, 20000);
});
