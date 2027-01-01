// On a circuit whose tyres have a life (feature bit 6) the player's tyre is the kernel's, and the rivals, the
// engineer and the pit window must wear as it does (docs/DRIVING-NEXT.md §8, the repair of package 7). The first
// build passed the race's life factor straight into the older rival model: a rival's medium lost 34 % of its tread
// a lap in a race of ten laps on gp where the player's lost about 16 %, and the engineer called the player in at
// lap 2. Here the kernel drives stints on gp with the guide at its steady pace, and the game's own figures are
// held against them.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lasts, stint } from "../../tools/tyre-stint.mjs";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { playerStopWindow } from "../public/js/pit-strategy.js";
import { CAR, LIFE_TYRES, LIFE_WORN_THROUGH, tyresOf } from "../public/js/rival-pace.js";
import { parseTrack } from "../public/js/track.js";
import { raceLifeFactor } from "../public/js/tyre-life.js";
import { mediumLaps } from "../public/js/surface-map.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";

const wasm = new URL("../../assets/practice/ar01.wasm", import.meta.url);
const bytes = readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url));
const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const { pitLane } = buildWorldLayout(new Uint8Array(bytes));
const SLOT = { S: 0, M: 1, H: 2 }, STEADY = 12;

function race(laps, tyreLife = true) {
  const settings = { laps, gridSize: 4, skillMode: "club", level: 45, seed: 3, failures: false };
  const r = new AIRaceManager(track, { pitLane });
  r.setupRace(buildLocalFallbackGrid(settings), settings, { tyreLife });
  return r;
}

/** The kernel's laps to the cliff (75 % of the tread off the worst zone) and to the lap its carcass comes apart. */
const kernel = new Map();
async function driven(compound, factor, laps) {
  const key = `${compound} ${factor.toFixed(3)}`;
  if (!kernel.has(key)) kernel.set(key, lasts(await stint({ wasm, circuit: "gp", laps, compound: SLOT[compound], life: factor, lateral: STEADY })));
  return kernel.get(key);
}

describe("rivals and engineer on a circuit whose tyres have a life", () => {
  it("count the older tyre where the circuit has none", () => {
    expect(tyresOf(false)).toBe(CAR.compounds);
    expect(race(10, false).tyres).toBe(CAR.compounds);
    expect(race(10).tyres).toBe(LIFE_TYRES);
    expect(race(10).tyreWearRate).toBe(raceLifeFactor(10 * track.S * 2.5));
  });

  it.each([5, 10, 20])("wear as the kernel's tyre does in a race of %i laps on gp", async laps => {
    const r = race(laps), factor = r.tyreWearRate, lap = factor * r._pitPath.lapLoad;
    for (const compound of ["S", "M", "H"]) {
      // Long enough to reach the cliff and the end of the tyre at this factor.
      const real = await driven(compound, factor, Math.ceil(42 / factor) + 1);
      expect(real.cliff, `${compound}: the kernel's tyre reaches the cliff`).not.toBeNull();
      expect(real.apart, `${compound}: and comes apart when driven on`).not.toBeNull();
      // Laps to 75 % of the tread: the rival's straight line against the kernel, within 15 %.
      const rival = 0.75 / (lap * r.tyres[compound].wear);
      expect(rival / real.cliff, `${compound} at factor ${factor.toFixed(2)}: rival ${rival.toFixed(1)} laps, kernel ${real.cliff.toFixed(1)}`).toBeGreaterThan(0.85);
      expect(rival / real.cliff).toBeLessThan(1.15);
      // A rival has to be in before his tyre is worn through; the kernel's lasts at least that long.
      expect(LIFE_WORN_THROUGH / (lap * r.tyres[compound].wear)).toBeLessThan(1.15 * real.apart);
      // The engineer's window for a new set: not before the lap ahead of the cliff, and over before the tyre goes.
      const window = playerStopWindow({ geom: r.geom, _pitPath: r._pitPath, tyres: r.tyres, tyreWearRate: factor, totalLaps: laps, playerLap: 1, playerTotalDist: 10 }, 0, compound, "H");
      if (real.cliff > laps) { expect(window).toEqual({ finish: true }); continue; }
      if (window.finish) { expect(real.apart).toBeGreaterThan(laps - 1); continue; }
      expect(window.start, `${compound}: window ${window.start} to ${window.end}, cliff ${real.cliff.toFixed(1)}, apart ${real.apart.toFixed(1)}`).toBeGreaterThan(real.cliff - 1.5);
      expect(window.end).toBeLessThan(real.apart);
    }
  }, 120_000);

  // A circuit that says how long its medium lasts (the LIF1 chunk, trackgen/surface_map.py): the live guest.
  it("wear by the circuit's own figure where its file has one", async () => {
    const file = new Uint8Array(readFileSync(new URL("../../assets/tracks/rot-970009/track.bin", import.meta.url)));
    const here = parseTrack(file.buffer.slice(0)), laps = 10, settings = { laps, gridSize: 4, skillMode: "club", level: 45, seed: 3, failures: false };
    expect(mediumLaps(file)).toBeGreaterThan(10);
    expect(mediumLaps(bytes)).toBe(0);
    const r = new AIRaceManager(here, { pitLane: buildWorldLayout(file).pitLane });
    r.setupRace(buildLocalFallbackGrid(settings), settings, { tyreLife: true });
    expect(0.75 / (r._pitPath.lapLoad * r.tyres.M.wear)).toBeCloseTo(mediumLaps(file), 6);
    for (const compound of ["S", "M", "H"]) {
      const real = lasts(await stint({ wasm, file, laps: 8, compound: SLOT[compound], life: r.tyreWearRate, lateral: STEADY }));
      const rival = 0.75 / (r.tyreWearRate * r._pitPath.lapLoad * r.tyres[compound].wear);
      expect(rival / real.cliff, `${compound}: rival ${rival.toFixed(1)} laps, kernel ${real.cliff.toFixed(1)}`).toBeGreaterThan(0.82);
      expect(rival / real.cliff).toBeLessThan(1.18);
    }
    // A slow circuit stretches every compound alike, and the grip stays.
    const slow = tyresOf(true, 60, r.geom);
    expect(slow.S.wear / slow.M.wear).toBeCloseTo(LIFE_TYRES.S.wear / LIFE_TYRES.M.wear, 9);
    expect(slow.M.grip).toBe(LIFE_TYRES.M.grip);
    expect(tyresOf(false, 60, r.geom)).toBe(CAR.compounds);
  }, 60_000);

  it("brings a rival in whose tyre would be worn through within the lap, however short the race", () => {
    const r = race(5);
    r.goGreen();
    r._playerWears = true;
    const [car] = r.cars, s = r._pitPath.sIn - 200, lap = r.tyreWearRate * r._pitPath.lapLoad * r.tyres.S.wear;
    Object.assign(car, { compound: "S", lap: 3, s, totalDist: 2 * r.geom.totalLen + s, v: 40, plannedPitLap: 0, launchElapsed: 5 });
    car.tireWear = LIFE_WORN_THROUGH - 0.9 * lap;   // gone before the end of the next lap, two laps to go
    expect(r._pitReason(car, 200)).toBe("strategy");
    car.tireWear = LIFE_WORN_THROUGH - 2.5 * lap;   // lasts to the flag
    expect(r._pitReason(car, 200)).toBe("");
    // On a circuit without the tyre's life a race of five laps has no stops for tyres.
    const old = race(5, false);
    old.goGreen();
    old._playerWears = true;
    const [other] = old.cars;
    Object.assign(other, { compound: "S", lap: 3, s, totalDist: 2 * old.geom.totalLen + s, v: 40, plannedPitLap: 0, launchElapsed: 5, tireWear: 0.99 });
    expect(old._pitReason(other, 200)).toBe("");
  });
});
