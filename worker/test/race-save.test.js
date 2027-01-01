// A long race goes on after a reload: the car to the last bit, the field where it was.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { storedTwin } from "../../tools/v3-twin.mjs";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { ClubDriver } from "../public/js/club-driver.js";
import { guidePace, speedPlan } from "../public/js/guide-lap.js";
import { canKeep, gridOf, keepRace, RaceKeeper, resumeRace, wayOn } from "../public/js/race-save.js";
import { RaceReport } from "../public/js/race-report.js";
import { Sim } from "../public/js/sim.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldColliders, buildWorldLayout } from "../public/js/world-colliders.js";

const wasm = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
const bytes = storedTwin("gp", 1 | 2 | 4 | 8 | 64), track = { ...parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), bytes };
const { pitLane } = buildWorldLayout(track), colliders = buildWorldColliders(track);

/** What a page has after loading: a simulation and nobody on the grid. */
async function page() {
  const sim = await Sim.instantiate(wasm), report = new RaceReport();
  sim.loadTrack(bytes, colliders, false);
  report.reset();
  return { sim, report, race: new AIRaceManager(track, { pitLane, onSteward: () => {} }) };
}
/** Races on for `sec` and returns the hash of the player's car. */
function driveOn({ sim, race, report }, sec) {
  const bot = new ClubDriver(track, 2), pace = guidePace(false), world = { sims: [null, null, sim], states: [null, null, sim.state()], out: [true, true, false] };
  bot.plan = speedPlan(track, pace.lateral, pace.braking, false);
  let lap = race.playerLap;
  for (let k = 0; k < 400 * sec; k++) {
    world.states[2] = sim.state();
    if (k % 10 === 0) bot.decide(world);
    sim.step(bot.steer, bot.throttle, bot.brake, k % 10 ? 0 : bot.flags & 6);
    race.stepPhysics(1 / 400, sim, sim.state(), false, 0);
    if (race.playerLap > lap) { report.lap(race, sim, sim.state(), lap, race.playerBestLapMs); lap = race.playerLap; }
  }
  return sim.stateHash();
}

it("drives on after a reload as if nothing had happened", async () => {
  const before = await page(), settings = { laps: "quarter", gridSize: 6, skillMode: "club", level: 45, placementMode: "choose", chosenSlot: 6, failures: false, seed: 4 };
  const { playerPose: { pos, yaw } } = before.race.setupRace(buildLocalFallbackGrid(settings), settings, { tyreLife: true });
  before.sim.setCompound(0);
  before.sim.setWear(before.race.tyreWearRate);
  before.sim.setGridPose(...pos, yaw);
  expect(canKeep(before.race)).toBe(false); // nobody has started
  before.race.goGreen();
  driveOn(before, 130);
  expect(before.race.playerLap).toBe(2);
  before.race.stewards.add(before.race, { reason: "pit_speed", text: "x", seconds: 5 });
  expect(canKeep(before.race)).toBe(true);
  const kept = keepRace(before.race, before.sim, before.report, { key: "a", ticks: 52_000 });
  // IndexedDB copies like this; functions, pictures and the track would not pass
  const saved = structuredClone(kept);
  const rest = { ...saved, memory: null };
  expect(JSON.stringify(rest).length).toBeLessThan(200_000);

  const after = await page();
  const set = saved.settings;
  after.race.setupRace({ rivals: saved.grid.rivals }, set, { wet: saved.wet, playerTeamId: saved.teamId, tyreLife: saved.tyreLife, grid: gridOf(saved) });
  resumeRace(saved, after.race, after.sim, after.report);
  expect(after.sim.stateHash()).toBe(before.sim.stateHash());
  expect(saved.page).toEqual({ key: "a", ticks: 52_000 });
  const view = (r) => r.getStandings("YOU").map((q) => [q.pos, q.id, q.lap, q.totalDist, q.penaltySec, q.pitStops, q.compound, q.bestLapMs]);
  expect(view(after.race)).toEqual(view(before.race));
  expect(after.race.cars.map((c) => c.habits)).toEqual(before.race.cars.map((c) => c.habits));
  // A car that nobody touches drives the very same metres; the rivals throw their dice anew from the next lap on
  driveOn(before, 5); driveOn(after, 5);
  expect(after.sim.stateHash()).toBe(before.sim.stateHash());
  after.race.cars.forEach((c, i) => expect(Math.abs(c.totalDist - before.race.cars[i].totalDist)).toBeLessThan(0.01));
  // and the race goes on to its end rules
  driveOn(after, 120);
  expect(after.race.playerLap).toBeGreaterThanOrEqual(3);
  expect(after.race.raceElapsedMs).toBeCloseTo(255_000, -1);
  const list = after.report.finish(after.race, after.race.getStandings(), "x", false, null);
  expect(list.laps.map((l) => l.number)).toEqual(Array.from({ length: after.race.playerLap - 1 }, (_, i) => i + 1));
  expect(list.decisions.length).toBeGreaterThan(0);
  expect(list.start).toEqual(before.report.finish(before.race, before.race.getStandings(), "x", false, null).start);
}, 120_000);

it("stores one packed copy for one circuit, and drops it even while it is being written", async () => {
  const { fakeIndexedDB } = await import("./fake-idb.js"), was = globalThis.indexedDB;
  globalThis.indexedDB = fakeIndexedDB();
  try {
    const keeper = new RaceKeeper(), memory = Uint8Array.from({ length: 3_000_000 }, (_, i) => i % 251);
    const copy = () => ({ version: 2, page: { key: "a" }, race: { limitMs: Infinity }, memory });
    expect(await keeper.look()).toBeNull();
    expect(await keeper.save(copy)).toBe(true);
    const kept = await keeper.look();
    expect(kept.packed.byteLength).toBeLessThan(200_000);
    const { memory: back, race } = await keeper.open(kept);
    expect(back).toEqual(memory);
    expect(race.limitMs).toBe(Infinity);
    void keeper.save(copy);
    await keeper.drop();
    expect(await keeper.look()).toBeNull();
    globalThis.indexedDB = fakeIndexedDB({ room: 10 });
    expect(await keeper.save(copy)).toBe(false); // no room: the race goes on
  } finally { globalThis.indexedDB = was; }
});

it("finds the way back to the circuit a race was driven on, or says why there is none", () => {
  const [a, b, old] = ["a", "b", "0"].map((c) => c.repeat(16)), sim = "5".repeat(16);
  const kept = (key, more = {}) => ({ version: 2, wet: key.endsWith("-wet"), page: { key }, ...more });
  const past = [{ id: a, name: "Raven Bluff", drivable: true }, { id: old, name: "Gone", drivable: false }];
  const page = { key: `${b}-${sim}-w6`, today: b, past };
  expect(wayOn(kept(`${b}-${sim}-w6`), page)).toEqual({ here: true });
  expect(wayOn(kept(`${a}-${sim}-w6`), page)).toEqual({ go: `?archive=${a}`, circuit: "Raven Bluff" });
  expect(wayOn(kept(`${a}-${sim}-w6-wet`), page).go).toBe(`?archive=${a}&surface=wet`);
  // the old page itself drives on, and from there the circuit of today needs no archive
  expect(wayOn(kept(`${a}-${sim}-w6`), { ...page, key: `${a}-${sim}-w6` })).toEqual({ here: true });
  expect(wayOn(kept(`${b}-${sim}-w6`), { ...page, key: `${a}-${sim}-w6` }).go).toBe("");
  expect(wayOn(kept(`${a}-${"6".repeat(16)}-w6`), page).why).toMatch(/physics/);
  expect(wayOn(kept(`${b}-${"6".repeat(16)}-w6`), page).why).toMatch(/physics/); // the same circuit, another car
  expect(wayOn(kept(`${a}-${sim}-w5`), page).why).toMatch(/barriers/);
  expect(wayOn(kept(`${old}-${sim}-w6`), page).why).toMatch(/past circuits/);
  expect(wayOn(kept(`${a}-${sim}-w6`), { ...page, past: [] }).why).toMatch(/past circuits/);
  expect(wayOn(kept(`${b}-${sim}-w6`, { version: 1 }), page).why).toMatch(/earlier version/);
  // a circuit from a file is opened as such while it is on this device
  expect(wayOn(kept(`${old}-${sim}-w6`), { ...page, own: [{ id: old, name: "Larkfold" }] })).toEqual({ go: `?own=${old}`, circuit: "Larkfold" });
});
