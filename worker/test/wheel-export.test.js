import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { TelemetryHUD } from "../public/js/telemetry.js";
import { FLAG, Sim } from "../public/js/sim.js";
import { LapInputs } from "../public/js/lap.js";
import { PRACTICE_TICKS } from "../public/js/pace.js";
import { straightOval } from "../../tools/straight-oval.mjs";
import { create, go, park } from "./online-club.js";

const module = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
const slots = [1, 0, 3, 2]; // FL, FR, RL, RR in the kernel.
const state = { tick: 0, lapProgress: .1, speed: 12, linVel: [0, 0, 12], quat: [0, 0, 0, 1],
  wheels: [0, 1, 2, 3].map(i => ({ pos: [i % 2 ? 1 : -1, 0, 0], compression: .04, slipAngle: 0, slipRatio: 0 })) };
const sim = { gear: () => 1, rpm: () => 2200, tireTemp: () => 72, ffbTorque: () => 1.5,
  wheelOmega: i => [12, 0, -14.12345, -8][i], tireFlat: i => [.2, .7, 0, .80126][i] };

function record(hud, tick, src = sim) {
  hud.record(state, tick, go, src, null, false);
}

async function download(hud) {
  let blob;
  vi.useFakeTimers();
  vi.stubGlobal("document", { body: { appendChild() {} }, createElement: () => ({ click() {}, remove() {} }) });
  const spy = vi.spyOn(URL, "createObjectURL").mockImplementation(b => { blob = b; return "blob:fixture"; });
  try {
    expect(hud.exportCSV()).toBe(true);
    return (await blob.text()).trimEnd().split("\n").map(s => s.split(","));
  } finally {
    spy.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
}

it("samples a race at the projected line, including a non-aligned tick, and excludes lap-of-honour markers", async () => {
  const hud = new TelemetryHUD();
  const sample = (tick, kernelFinish, progress, lapStart) => {
    // The kernel wraps to the nearest start station before the race car passes the timing line.
    hud.record({ ...state, lapProgress: 0 }, tick, go, sim, null, kernelFinish, null, null, undefined,
      { playerProgress: progress, playerLapStartMs: lapStart });
  };
  const points = async () => (await download(hud)).slice(1).map(row => row.slice(0, 2));
  hud.resetLap(state, false, true);
  sample(72303, true, .99940, 0);
  sample(72310, false, 0, 180775);
  sample(72320, false, .00133, 180775);
  sample(99766, true, .99937, 180775);
  sample(99780, false, .99992, 180775);
  sample(99782, false, .00001, 180775);
  expect(await points()).toEqual([["180.7750", "1.00000"], ["180.8000", "0.00133"], ["249.4500", "0.99992"]]);

  // Another race, now exactly on a periodic sample.
  hud.resetLap(state, false, true);
  sample(72300, true, .999998, 0);
  sample(72320, false, .00001, 180800);
  expect(await points()).toEqual([["180.7500", "0.99999"], ["180.8000", "1.00000"]]);

  hud.resetLap(state);
  hud.record(state, 72303, go, sim, null, true);
  expect(await points()).toEqual([["180.7575", "1.00000"]]);
});

it("keeps the completed solo lap through staging and cancellation, then exports the race that started", async () => {
  const hud = new TelemetryHUD();
  record(hud, 20);
  record(hud, 40);
  hud.finishLap();
  const done = await download(hud);
  hud.resetLap(state, false, true);
  expect(await download(hud)).toEqual(done);
  hud.resetLap(state);
  record(hud, 20);
  expect(await download(hud)).toEqual(done);
  hud.resetLap(state, false, true);
  record(hud, 1);
  expect(hud.completedRowCount).toBe(0);
  expect(hud.lastCompletedRows).toEqual([]);
  expect(hud.exportCSV()).toBe(false); // No race sample yet. Never substitute qualifying.
  record(hud, 20);
  const [header, ...rows] = await download(hud);
  expect(rows).toHaveLength(1);
  expect(header.slice(69)).toEqual(["wheel_omega_fl_rad_s", "wheel_omega_fr_rad_s", "wheel_omega_rl_rad_s", "wheel_omega_rr_rad_s",
    "tire_flat_fl", "tire_flat_fr", "tire_flat_rl", "tire_flat_rr"]);
  expect(rows[0].slice(69)).toEqual(["0.000", "12.000", "-8.000", "-14.123", "0.7000", "0.2000", "0.8013", "0.0000"]);
  hud.resetLap(state);
  expect(hud.lastCompletedRows).toHaveLength(2);
  expect(await download(hud)).toEqual(done);
  hud.resetLap(state, true); // Setup trials explicitly clear old data.
  expect(hud.exportCSV()).toBe(false);
});

it("leaves absent, detached and invalid measurements blank, retaining attached stopped wheels", () => {
  const hud = new TelemetryHUD();
  record(hud, 20, { ...sim, e: {}, wheelOmega: () => 0, tireFlat: () => 0 });
  record(hud, 40, { ...sim, partFlags: () => 1 << 10, wheelOmega: i => [3, 0, NaN, Infinity][i],
    tireFlat: i => [.02, 0, -1, 2][i] });
  expect(hud.lapRows[0].slice(69)).toEqual(Array(8).fill(""));
  expect(hud.lapRows[1].slice(69)).toEqual(["0.000", "", "", "", "0.0000", "", "", ""]);
});

it("records signed shaft speed in reverse and at rest from actual wheel exports", async () => {
  const car = await Sim.instantiate(module);
  car.loadTrack(straightOval(), false);
  const hud = new TelemetryHUD();
  for (let i = 1; i <= 1200; ++i) {
    const input = i <= 400 ? park : { ...go, throttle: 16000, flags: i === 401 ? FLAG.SHIFT_DOWN : 0 };
    car.step(0, input.throttle, input.brake, input.flags);
    hud.record(car.state(), i, input, car, null, false);
  }
  expect(car.gear()).toBe(0);
  expect(hud.lapRows[19].slice(69, 73).map(Number)).toEqual([0, 0, 0, 0]);
  const last = hud.lapRows.at(-1).slice(69, 73);
  expect(last).toEqual(slots.map(i => car.e.sim_wheel_omega(i).toFixed(3)));
  expect(last.every(n => Number(n) < 0)).toBe(true);
});

it("keeps two local OnlineWorld seats distinct with rotation and disabled wear", async () => {
  const race = await create();
  const panels = [new TelemetryHUD(), new TelemetryHUD()];
  for (const hud of panels) hud.resetLap(null, false, true);
  for (let n = 0; n < 500; ++n) {
    race.step([go, park]);
    for (const i of [0, 1]) panels[i].record(race.states[i], race.tick, race.inputs[i], race.sims[i], null, false);
  }
  for (const i of [0, 1]) {
    const last = (await download(panels[i])).at(-1);
    expect(last.slice(69, 73)).toEqual(slots.map(k => race.sims[i].e.sim_wheel_omega(k).toFixed(3)));
    expect(last.slice(73)).toEqual(Array(4).fill("0.0000"));
  }
  expect(race.sims[0].wheelOmega(2)).toBeGreaterThan(10);
  expect(race.sims[1].wheelOmega(2)).toBe(0);
});

it("retains the race timeline and new channels after the five-minute stored command limit", async () => {
  const hud = new TelemetryHUD();
  record(hud, 20);
  hud.finishLap();
  hud.resetLap(state, false, true);
  const inputs = new LapInputs(PRACTICE_TICKS);
  for (let t = 1; t <= PRACTICE_TICKS + 40; t++) {
    const stored = inputs.push(go);
    if (t === PRACTICE_TICKS + 1) expect(stored).toBe(false);
    record(hud, inputs.length);
  }
  expect(inputs.bytes.byteLength).toBe(PRACTICE_TICKS * 8);
  expect(inputs.length).toBe(PRACTICE_TICKS + 40);
  expect(hud.lapRowCount).toBe(PRACTICE_TICKS / 20 + 2);
  const [header, ...rows] = await download(hud);
  expect(rows).toHaveLength(hud.lapRowCount);
  expect(rows.slice(-3).map(row => row[0])).toEqual(["300.0000", "300.0500", "300.1000"]);
  expect(rows.at(-1)[header.indexOf("tire_flat_rr")]).toBe("0.0000");
});
