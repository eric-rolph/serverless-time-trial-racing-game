import { expect, it, vi } from "vitest";
import { ReplayTape } from "../public/js/replay.js";
import { TelemetryHUD } from "../public/js/telemetry.js";

const car = { rpm: () => 12000, gear: () => 5, ffbTorque: () => 0, tireTemp: () => 90 };
const input = { steer: 0, throttle: 0, brake: 0 };
const wheels = Array.from({ length: 4 }, (_, i) => ({ pos: [i % 2 ? 1 : -1, 0, 0], slipAngle: 0, slipRatio: 0, compression: .04 }));

function slope(tick, lat, lon, turn = false) {
  const dv = tick / 400 * 9.81;
  const q = Math.SQRT1_2;
  return {
    tick, wheels, speed: 64, lapProgress: .25,
    linVel: turn ? [lon * dv, 0, -lat * dv] : [lat * dv, 0, lon * dv],
    quat: turn ? [0, q, 0, q] : [0, 0, 0, 1],
  };
}

it("retains the first 69 fields across growth, exact finish and a lap reset", async () => {
  const live = new TelemetryHUD();
  const sim = { ...car, brakeTemp: k => 100 + k, brakePressure: () => .65, energy: () => .81,
    drsOpen: () => .9, tireWear: k => .05 + .1*k };
  const count = live._lapCap + 1;
  live.resetLap(slope(0, 0, 0));
  for (let i = 1; i <= count; i++) {
    const tick = i * 20;
    live.record({ ...slope(tick, 0, 0), pos: [i, 7, -5] }, tick, input, sim, null, false);
  }
  const t = count * 20 + 1;
  live.record({ ...slope(t, 0, 0), pos:[1,2,3] }, t, input, sim, null, true);
  live.finishLap();
  live.resetLap(slope(0, 0, 0));
  expect(live.lapRows).toHaveLength(0);
  expect(live.lastCompletedRows.at(-2).slice(55, 69).map(Number)).toEqual(
    [101,100,103,102,.65,.81,.9,.15,.05,.35,.25,count,7,-5]);
  let blob;
  vi.useFakeTimers();
  vi.stubGlobal("document", { body: { appendChild() {} }, createElement: () => ({ click() {}, remove() {} }) });
  const spy = vi.spyOn(URL, "createObjectURL").mockImplementation(b => { blob = b; return "blob:test"; });
  try {
    expect(live.exportCSV()).toBe(true);
    const lines = (await blob.text()).trimEnd().split("\n").map(row => row.split(","));
    expect(lines).toHaveLength(count + 2);
    expect(lines.every(row => row.length === 77)).toBe(true);
    expect(lines[0][55]).toBe("brake_temp_fl_c");
    expect(lines[0][68]).toBe("pos_z_m");
    expect(lines.at(-1).slice(66, 69).map(Number)).toEqual([1,2,3]);
    expect(lines.at(-1).slice(69)).toEqual(Array(8).fill(""));
    expect(+lines.at(-1)[0]).toBeCloseTo(t/400, 4);
  } finally {
    spy.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

function ramp(lat, lon, turn = false) {
  const live = new TelemetryHUD();
  const at = k => slope(k, lat, lon, turn);
  live.resetLap(at(0));
  for (let k = 4; k <= 400; k += 4) live.record(at(k), k, input, car, null, false);
  return { live, tape: {
    ticks: new DataView(new ArrayBuffer(3200)), lapTicks: 400, time: 400,
    stateAt: (tick, dst) => Object.assign(dst, at(tick)),
    prev: at(396), curr: at(400),
  } };
}

it.each([[3.958, 0], [-3.774, 0], [0, -5.2], [3.2, -2.4], [-3.98, -2.35]])(
  "measures chassis acceleration at %f lateral and %f longitudinal g in both headings", (lat, lon) => {
    for (const turn of [false, true]) {
      const { live, tape } = ramp(lat, lon, turn);
      const [x, z] = live.lapRows.at(-1).slice(8, 10).map(Number);
      expect(x).toBeCloseTo(lat, 3);
      expect(z).toBeCloseTo(lon, 3);
      expect(live.peakG).toBeCloseTo(Math.hypot(lat, lon), 3);
      const play = live.replayPanel(tape, false);
      expect(play.latG).toBe(live.latG);
      expect(play.lonG).toBe(live.lonG);
      const pair = live.replayPanel({ ...tape, stateAt: undefined }, false);
      expect(pair.latG).toBeCloseTo(lat, 5);
      expect(pair.lonG).toBeCloseTo(lon, 5);
    }
  },
);

it("keeps the old motion limits while paused, seeking and opening a hidden trace", () => {
  const { live, tape } = ramp(-4.5, 5);
  const paused = [live.latG, live.lonG, live.viewLatG, live.viewLonG];
  const play = live.replayPanel(tape, false, false);
  expect(play.count).toBe(0);
  expect(play.viewLatG).toBeCloseTo(-3.5, 3);
  expect(play.viewLonG).toBeCloseTo(3.5, 3);
  expect(play.viewLatG).toBe(live.viewLatG);
  expect(play.viewLonG).toBe(live.viewLonG);
  const held = [play.latG, play.lonG, play.viewLatG, play.viewLonG];
  tape.time = 0;
  live.replayPanel(tape, false, false);
  expect([play.latG, play.lonG, play.viewLatG, play.viewLonG]).toEqual([0, 0, 0, 0]);
  tape.time = 400;
  live.replayPanel(tape, false, false);
  expect(play.count).toBe(0);
  live.replayPanel(tape, false);
  expect(play.count).toBe(100);
  expect([play.latG, play.lonG, play.viewLatG, play.viewLonG]).toEqual(held);
  expect([live.latG, live.lonG, live.viewLatG, live.viewLonG]).toEqual(paused);
});

it("limits the trail and dot to the circle without changing the angle or the number", () => {
  const { live } = ramp(6, -8);
  const dots = [], trail = [], text = [];
  const ctx = {
    arc: (x, y, r) => dots.push([x, y, r]),
    moveTo: (x, y) => trail.push([x, y]),
    lineTo: (x, y) => trail.push([x, y]),
    fillText: s => text.push(s),
  };
  live.ctx = new Proxy(ctx, { get: (o, key) => o[key] ?? (() => {}) });
  live.draw(null, 5000);
  const [cx, cy, radius] = dots.find(([, , r]) => r === 38);
  const [x, y] = dots.find(([, , r]) => r === 3.4);
  expect(x - cx).toBeCloseTo(radius * .6, 3);
  expect(y - cy).toBeCloseTo(radius * .8, 3);
  const marks = trail.filter(([u, v]) => u > cx + 5 && v > cy + 5);
  expect(marks.length).toBeGreaterThan(10);
  for (const [u, v] of marks) expect(Math.hypot(u - cx, v - cy)).toBeLessThanOrEqual(radius + .001);
  expect(text.some(s => s.startsWith("10.0 g"))).toBe(true);
});

it("recovers after a missing velocity without turning the gap into an impact", () => {
  const { live } = ramp(2, 1);
  const invalid = slope(404, 2, 1);
  invalid.linVel[1] = NaN;
  live.record(invalid, 404, input, car, null, false);
  for (const t of [408, 412, 416]) {
    live.record(slope(t, -2, 1), t, input, car, null, false);
    expect(Number.isFinite(live.latG)).toBe(true);
    expect(live.peakG).toBeLessThan(2.3);
  }
});

it.each([0, 1, 2, 3])("uses the measured contact at corner %i before reporting lock and slip", i => {
  const state = slope(4, 0, 0);
  state.wheels = wheels.map(w => ({ ...w }));
  const busy = state.wheels[i];
  busy.slipRatio = -.75;
  busy.slipAngle = .26;
  const live = new TelemetryHUD();
  const loads = [1000, 1000, 1000, 1000];
  let flags = 0;
  const sim = { ...car, tireLoad: j => loads[j], partFlags: () => flags };
  const sample = tick => live.record(state, tick, { ...input, brake: 65535 }, sim, null, false);
  loads[i] = 0;
  sample(4);
  expect([live.preLock, live.lockup, live.slipDelta]).toEqual([false, false, 0]);
  loads[i] = 1200;
  flags = 1 << (10 + i);
  sample(8);
  expect([live.preLock, live.lockup, live.slipDelta]).toEqual([false, false, 0]);
  flags = 0;
  busy.compression = .002;
  sample(12);
  expect(live.lockup).toBe(true);
  expect(Math.abs(live.slipDelta)).toBeGreaterThan(.1);
  loads[i] = NaN;
  sample(16);
  expect(live.lockup).toBe(false);
  busy.compression = .045;
  busy.slipRatio = -.39;
  sample(20);
  expect(live.lockup).toBe(false);
  expect(live.preLock).toBe(true);
  sim.wet = true;
  sample(24);
  expect(live.lockup).toBe(true);
});

it("reads contact with the force sample on seeks, independently of the camera", () => {
  const ticks = new DataView(new ArrayBuffer(11 * 8));
  const tape = new ReplayTape(11, ticks);
  const state = new DataView(new ArrayBuffer(200));
  const sim = {
    ...car, e: { memory: state, sim_state_ptr: () => 0 }, damage: () => 0,
    tireLoad: i => sim.up && i === 0 ? 0 : 1100,
    partFlags: () => sim.up ? 1 << 13 : 0,
  };
  for (const tick of [4, 8, 11]) {
    ticks.setUint16((tick - 1) * 8 + 4, 65535, true);
    sim.up = tick === 8;
    state.setUint32(0, tick, true);
    state.setFloat32(184, 40, true);
    for (let i = 0; i < 4; i++) {
      const at = 56 + 32 * i;
      const slipping = i === 0 || i === 3;
      state.setFloat32(at + 20, .045, true);
      state.setFloat32(at + 24, slipping ? -.8 : 0, true);
      state.setFloat32(at + 28, i === 0 ? .2 : 0, true);
    }
    tape.capture(sim, tick, 0);
  }
  const live = new TelemetryHUD();
  for (const [tick, expected, nextLoaded] of [[4.1, true, false], [8.3, false, true], [11, true, true], [8, false, true], [5, true, false]]) {
    tape.seek(tick);
    tape.advance(0);
    const camera = tape.currentWheelContacts();
    const replay = live.replayPanel(tape, false);
    expect(replay.lockup).toBe(expected);
    expect(replay.preLock).toBe(expected);
    expect(replay.slipDelta).toBeCloseTo(expected ? .1 : 0);
    expect(camera.tireLoads[0] > 0).toBe(nextLoaded);
    expect(camera.partFlags).toBe(nextLoaded ? 0 : 1 << 13);
    expect(tape.time).toBe(tick);
  }
});
