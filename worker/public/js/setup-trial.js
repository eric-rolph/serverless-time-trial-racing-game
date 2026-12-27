// The balance experiment is a separate car, only for timed free running.
// Do not add these fields to LAPLOG 2 or the three normal grid settings.
import { get, FOR_EXTRAS } from "./loader.js";
import { Sim } from "./sim.js";
import { validSetup } from "./car-setup.js";

export function testSetup(car, roll, coast) {
  if (!validSetup(car) || ![-1, 0, 1].includes(roll) || ![-1, 0, 1].includes(coast)) {
    throw new RangeError("Choose one of the available setups.");
  }
  const { wing, bias, gearing } = car;
  return Object.freeze({
    car: Object.freeze({ wing, bias, gearing }), roll, coast,
    front: 23 + 4 * roll, rear: 11 - 4 * roll, lock: 22 + 10 * coast,
  });
}

let compiled;
async function loadBalance() {
  const response = await get("/setup-test/balance.wasm", FOR_EXTRAS);
  if (!response.ok) throw new Error("Practice module unavailable");
  const module = await WebAssembly.compile(await response.arrayBuffer());
  if (!WebAssembly.Module.exports(module).some(x => x.name === "sim_set_practice_balance" && x.kind === "function")) {
    throw new Error("Practice module is incompatible");
  }
  return module;
}

// Keep Sim.module and Sim.build pointing at the referee version for replays,
// ghosts, other drivers and every regular run. Cache code only, never memory.
export async function loadTestCar(track, wet, colliders, current) {
  compiled ??= loadBalance().catch(error => { compiled = null; throw error; });
  const module = await compiled;
  if (!current()) return null;
  const sim = await Sim.instantiate(module);
  if (!current()) return null;
  sim.loadTrack(new Uint8Array(track), wet);
  if (colliders?.length && sim.registerColliders(colliders) < 0) {
    throw new Error("Unable to load the circuit barriers.");
  }
  return sim;
}

export function applyTestBalance(sim, setup) {
  if (!sim.e.sim_set_practice_balance?.(setup.roll, setup.coast)) {
    throw new Error("Unable to apply the practice setup at the grid.");
  }
}

export function balanceName({ front, rear, lock }) {
  return `${front}/${rear} bars · ${lock}% coast`;
}

// Identify the exact test without adding columns to trace files used by
// existing telemetry tools. These are the signed grid detents.
export function testSuffix({ car, front, rear, lock }, wet) {
  return `-${wet ? "wet" : "dry"}-w${car.wing}-b${car.bias}-g${car.gearing}-test-${front}-${rear}-coast${lock}`;
}

// Compare valid laps on this setup only. Copy the mini sectors before
// resetRun reuses the live buffer. This record never leaves the session.
export function recordTestLap(trial, ms, sectors, minis) {
  trial.best = Math.min(trial.best ?? Infinity, ms);
  trial.sectors = sectors.map((t, i) => Math.min(t, trial.sectors[i] ?? Infinity));
  trial.minis = Array.from(minis, (t, i) => Math.min(t, trial.minis[i] ?? Infinity));
}

// A trial is never resumed implicitly. A grid, another drive, a review or an
// old timer cannot promote a test car to a competitive mode.
export function keepTest(active, requested, { grid, race, drill, online, qualifying }) {
  return !!active && active === requested && !grid && !race && !drill && !online && !qualifying;
}
