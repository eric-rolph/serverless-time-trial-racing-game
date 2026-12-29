import { readFileSync } from "node:fs";
import { beforeAll, expect, it, vi } from "vitest";
import { Sim, STATUS } from "../public/js/sim.js";
import { LapInputs } from "../public/js/lap.js";
import { parseTrack, circuitGuide } from "../public/js/track.js";
import { buildWorldColliders } from "../public/js/world-colliders.js";
import { prepareCorner, checkAttempt, primeCornerRetry } from "../public/js/corner-practice.js";
import { canPractiseHere, markApproach, verifyApproach, easeSteering } from "../public/js/practice-point.js";

const asset = path => Uint8Array.from(readFileSync(new URL("../../assets/" + path, import.meta.url))).buffer;
const track = parseTrack(asset("tracks/club/track.bin")), guide = circuitGuide(track);
const colliders = buildWorldColliders(track);
beforeAll(async () => {
  vi.stubGlobal("fetch", async () => new Response(asset("practice/ar01.wasm")));
  try { await Sim.load(); } finally { vi.unstubAllGlobals(); }
});

it("admits only Free running and its own retries", () => {
  const context = { started: true, free: true };
  expect(canPractiseHere(context)).toBe(true);
  for (const key of ["free", "started"]) expect(canPractiseHere({ ...context, [key]: false })).toBe(false);
  for (const key of ["ranked", "online", "qualifying", "race", "replay", "setupTest", "otherDrill"])
    expect(canPractiseHere({ ...context, [key]: true })).toBe(false);
});

it.each([false, true])("restores the exact clean state, non-stock setup and next 400 inputs, wet=%s", async wet => {
  const sim = await Sim.instantiate(), ticks = new LapInputs(1200);
  const setup = { wing: -1, bias: 2, gearing: 1 };
  sim.loadTrack(track.bytes, wet);
  sim.registerColliders(colliders);
  sim.setSetup(setup);
  // Both surfaces must be moving. At 40.4% pedal the wet first-gear
  // torque map crosses 5 m/s only at tick 1065 on this configuration.
  for (let t = 0; t < 1200; t++) {
    const q = { steer: t < 850 ? 0 : 320, throttle: 26500, brake: 0, flags: 0 };
    sim.step(q.steer, q.throttle, 0, 0);
    ticks.push(q);
  }
  const entry = sim.state();
  const point = markApproach(guide, track, sim, ticks, setup, entry);
  const sample = car => [car.stateHash(), car.energy(), car.gear(), ...[0,1,2,3].map(i => car.tireTemp(i))];
  const original = sample(sim);
  const follow = car => {
    for (let t = 0; t < 400; ++t) car.step(t * 5, 0, 10000, 0);
    return sample(car);
  };
  const after = follow(sim);
  expect(point.start).toBe(1200);
  expect(point.mark.steer).toBeCloseTo(320 / 32767, 8);
  expect(point.recording.setup).toEqual(setup);
  expect(point.target).toBeGreaterThan(point.gates[1].fraction);
  expect(point.gates[0].fraction).toBeGreaterThan(entry.lapProgress);
  // Reusing the active command buffer cannot rewrite the saved point.
  setup.bias = 0;
  ticks.bytes.fill(0);
  ticks.clear();
  const ready = async signal => prepareCorner(track, point, signal, () => {}, colliders);
  await expect(ready(AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  for (let run = 0; run < 3; ++run) {
    if (run) await primeCornerRetry(point);
    const restored = await ready(new AbortController().signal);
    verifyApproach(point, restored, track);
    expect(sample(restored)).toEqual(original);
    expect(() => verifyApproach(point, restored, { bytes: track.bytes.slice() })).toThrow(/changed/);
    expect(follow(restored)).toEqual(after);
    expect(() => verifyApproach(point, restored, track)).toThrow(/changed/);
  }
  expect(checkAttempt(point, { lapProgress: 1 }, 42, STATUS.LAP_COMPLETE | STATUS.LIMITS)).toBe("Outside track limits");
  expect(checkAttempt(point, { lapProgress: 1 }, 42, STATUS.LAP_COMPLETE)).toBe("Complete");
});

it("rejects truncated logs, reverse, slow entries and points past the last approach", () => {
  const ticks = new LapInputs(1), fake = { gear: () => 1 };
  const save = (state = {}, sim = fake) => markApproach(guide, track, sim, ticks, {},
    { speed: 15, tick: ticks.length, lapProgress: 0, ...state });
  expect(() => save()).toThrow(/fresh practice/);
  ticks.push({ steer: 0, throttle: 0, brake: 0, flags: 0 });
  expect(() => save({ speed: 4 })).toThrow(/forward/);
  expect(() => save({}, { gear: () => 0 })).toThrow(/forward/);
  expect(() => save({ lapProgress: 1 })).toThrow(/No more/);
  expect(() => save({ tick: 2 })).toThrow(/fresh practice/);
  const v = track.tangent[0].map(k => k * 15);
  // Neither wrong-way running in first nor rolling backwards after a shift
  // may replace a usable mark, even when speed magnitude is high.
  expect(() => save({ linVel: v.map(k => -k), quat: [0,0,0,1] })).toThrow(/direction/);
  const yaw = Math.atan2(v[0], v[2]) + Math.PI;
  expect(() => save({ linVel: v, quat: [0, Math.sin(yaw/2), 0, Math.cos(yaw/2)] })).toThrow(/direction/);
  ticks.push({});
  expect(() => save()).toThrow(/fresh practice/);
});

it("hands digital steering back in 150 ms without overriding braking or the physical wheel", () => {
  const mark = { steer: .6 };
  for (const tick of [0,29,59,60]) {
    const raw = { source: "keyboard", steer: -.6, brake: .83, throttle: 0 };
    easeSteering(mark, raw, tick);
    expect(raw.steer).toBeCloseTo(.6 - 1.2 * Math.min(1, (tick + 1) / 60), 8);
    expect([raw.brake, raw.throttle]).toEqual([.83, 0]);
    const wheel = { source: "analog", steer: -.4 };
    easeSteering(mark, wheel, tick);
    expect(wheel.steer).toBe(-.4);
  }
});
