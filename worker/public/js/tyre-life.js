// The one factor of tyre life in a session (docs/DRIVING-NEXT.md §8, package 7).
//
// On a circuit with the tyre-life bit the kernel wears, grains and blisters the tyres at real rates times this
// factor (Sim.setWear). 1 is real life: time trial, ranked laps and practice. In a race the tyres' life is matched
// to the race distance, so that a short race asks for tyre strategy as a full Grand Prix does (decided by the user
// on 30 December 2026): 305 km over the race distance, never below 1 and never above 6. Heat and pressure stay
// real. The same number goes to the player's kernel, the rivals, the engineer, the pit strategy and the replay.

/** Feature bit of a circuit whose tyres have a life (physics/include/sim/sim.h, SIM_FEATURE_TYRELIFE). */
export const TYRE_LIFE_BIT = 64;
/** A Grand Prix (m). */
export const FULL_RACE_M = 305_000;
/** The kernel takes no more (physics/src/tyre2_life.c, T2L_FACTOR_MAX). */
export const LIFE_FACTOR_MAX = 6;

/** Does the loaded circuit give its tyres a life? */
export const hasTyreLife = (sim) => ((sim?.features?.() ?? 0) & TYRE_LIFE_BIT) !== 0;

/** What ranked laps, time trial and practice run with: real life where the circuit has it, no wear on older circuits. */
export const rankedWear = (sim) => hasTyreLife(sim) ? 1 : 0;

/** The factor of a race over `raceMetres`; `real` is the other choice of the race setup. */
export function raceLifeFactor(raceMetres, real = false) {
  if (real || !(raceMetres > 0)) return 1;
  return Math.min(LIFE_FACTOR_MAX, Math.max(1, FULL_RACE_M / raceMetres));
}

/** The line the race setup shows. */
export const lifeWords = (real = false) => real ? "Tyre wear: real" : "Tyre wear: matched to race distance";

/** What the picture and the sound read per tyre (0 FR, 1 FL, 2 RR, 3 RL); all 0 without the bit.
 *  graining and blistering 0..1 (mean of the three zones), wear 0..1 (the zone furthest gone), flat 0..1,
 *  zones: wear, graining and blistering of the inner, middle and outer zone. */
export function tyreLifeOf(sim, wheel) {
  const life = (which) => sim.tireLife?.(wheel, which) ?? 0;
  return {
    graining: life(9), blistering: life(10), wear: sim.tireWear?.(wheel) ?? 0, flat: sim.tireFlat?.(wheel) ?? 0,
    flatSpotMm: life(11), carcass: life(12), held: life(13), tread: life(14) || 1,
    zones: [0, 1, 2].map(z => ({ wear: life(z), graining: life(3 + z), blistering: life(6 + z) })),
  };
}
