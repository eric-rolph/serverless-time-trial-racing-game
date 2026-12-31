// The life of the tyre of track version 3 as the game sees it (feature bit 6; docs/DRIVING-NEXT.md §8, package 7):
// the one factor of a session, the outputs for picture and sound, and old circuits left alone.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { straightOval } from "../../tools/straight-oval.mjs";
import { Sim } from "../public/js/sim.js";
import { FULL_RACE_M, LIFE_FACTOR_MAX, hasTyreLife, lifeWords, raceLifeFactor, rankedWear, tyreLifeOf } from "../public/js/tyre-life.js";

const kernel = await WebAssembly.compile(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));

/** The straight oval as track version 3 with these feature bits (SRF1, the header alone). */
function oval(features) {
  const v2 = new Uint8Array(straightOval()), v3 = new Uint8Array(v2.length + 16), d = new DataView(v3.buffer);
  v3.set(v2);
  d.setUint16(4, 3, true);
  d.setUint32(v2.length, 0x31465253, true); d.setUint32(v2.length + 4, 8, true);
  d.setUint32(v2.length + 8, 1, true); d.setUint32(v2.length + 12, features, true);
  return v3;
}
const loaded = async (bytes) => { const sim = await Sim.instantiate(kernel); sim.loadTrack(bytes); return sim; };
const hash = sim => `${sim.e.sim_state_hash_hi() >>> 0}:${sim.e.sim_state_hash_lo() >>> 0}`;
/** Full throttle, a weave, then the pedal stamped: the tyres slide and the front wheels lock. */
function burnAndLock(sim, seconds = 14) {
  for (let t = 0; t < 400 * seconds; t++) sim.step(t > 2400 ? ((t / 240 | 0) & 1 ? 7000 : -7000) : 0, 65535, 0, 0);
  for (let t = 0; t < 400 * 3; t++) sim.step(0, 0, 65535, 0);
}

describe("the factor of tyre life", () => {
  it("matches a race to its distance, between 1 and 6", () => {
    expect(raceLifeFactor(FULL_RACE_M)).toBe(1);
    expect(raceLifeFactor(2 * FULL_RACE_M)).toBe(1);
    expect(raceLifeFactor(FULL_RACE_M / 4)).toBeCloseTo(4, 12);
    expect(raceLifeFactor(10 * 5400)).toBeCloseTo(305 / 54, 12);
    expect(raceLifeFactor(5 * 4300)).toBe(LIFE_FACTOR_MAX);
    expect(raceLifeFactor(5 * 4300, true)).toBe(1);
    expect(raceLifeFactor(0)).toBe(1);
    expect(raceLifeFactor(NaN)).toBe(1);
  });
  it("says so in plain words", () => {
    expect(lifeWords()).toBe("Tyre wear: matched to race distance");
    expect(lifeWords(true)).toBe("Tyre wear: real");
  });
});

describe("a circuit whose tyres have a life", () => {
  it("starts at real life, which is what ranked laps use", async () => {
    const sim = await loaded(oval(13 | 64));
    expect(hasTyreLife(sim)).toBe(true);
    expect(rankedWear(sim)).toBe(1);
    expect(sim.tireLife(0, 15)).toBe(1);
    sim.setWear(raceLifeFactor(5 * 4300));
    expect(sim.tireLife(0, 15)).toBe(6);
    sim.setWear(40);
    expect(sim.tireLife(0, 15)).toBe(6);
    sim.reset();
    expect(sim.tireLife(0, 15)).toBe(6); // a session condition, as the wetness
  });
  it("reports wear, graining, blistering and the flat spot of each tyre", async () => {
    const sim = await loaded(oval(13 | 64));
    sim.setWear(1);
    sim.reset();
    burnAndLock(sim);
    const front = tyreLifeOf(sim, 1), rear = tyreLifeOf(sim, 3);
    expect(front.flat).toBeGreaterThan(0.05);
    expect(front.flatSpotMm).toBeCloseTo(4 * front.flat, 4);
    expect(rear.wear).toBeGreaterThan(0.0002);
    expect(rear.wear).toBe(Math.max(...rear.zones.map(z => z.wear)));
    expect(rear.tread).toBeLessThan(1);
    expect(rear.tread).toBeGreaterThan(0.9);
    expect(sim.tireGraining(3)).toBe(rear.graining);
    expect(sim.tireBlistering(3)).toBe(rear.blistering);
    for (const t of [front, rear]) for (const z of t.zones) for (const x of Object.values(z)) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(1); }
    sim.pitRepair();
    expect(tyreLifeOf(sim, 1).flat).toBe(0);
    expect(tyreLifeOf(sim, 3).wear).toBe(0);
  });
  it("the factor is in the state hash, and reading the outputs is not", async () => {
    const a = await loaded(oval(13 | 64)), b = await loaded(oval(13 | 64)), c = await loaded(oval(13 | 64));
    c.setWear(2);
    for (const sim of [a, b, c]) sim.reset();
    for (let t = 0; t < 800; t++) {
      for (const sim of [a, b, c]) sim.step(0, 40000, 0, 0);
      for (let w = 0; w < 4; w++) for (let k = 0; k < 17; k++) a.tireLife(w, k);
    }
    expect(hash(a)).toBe(hash(b));
    expect(hash(c)).not.toBe(hash(a));
  });
  it("with the factor at 0 it drives as the same circuit without the bit", async () => {
    const life = await loaded(oval(13 | 64)), plain = await loaded(oval(13));
    life.setWear(0);
    for (const sim of [life, plain]) { sim.reset(); burnAndLock(sim, 8); }
    const a = life.state(), b = plain.state();
    expect(a.pos).toEqual(b.pos);
    expect(a.speed).toBe(b.speed);
    expect(life.tireLayer(3, 1)).toBe(plain.tireLayer(3, 1));
    expect(tyreLifeOf(life, 3).wear).toBe(0);
  });
});

describe("older circuits", () => {
  it("have no tyre life: ranked laps do not wear, and the outputs are 0", async () => {
    for (const bytes of [new Uint8Array(straightOval()), oval(13)]) {
      const sim = await loaded(bytes);
      expect(hasTyreLife(sim)).toBe(false);
      expect(rankedWear(sim)).toBe(0);
      sim.setWear(rankedWear(sim));
      sim.reset();
      burnAndLock(sim, 8);
      expect(sim.tireWear(3)).toBe(0);
      expect(sim.tireFlat(1)).toBe(0);
      expect(tyreLifeOf(sim, 3)).toMatchObject({ graining: 0, blistering: 0, wear: 0, flat: 0, tread: 1 });
    }
  });
  it("the life bit without the tyre bit is refused", async () => {
    const sim = await Sim.instantiate(kernel);
    expect(() => sim.loadTrack(oval(5 | 64))).toThrow();
  });
});
