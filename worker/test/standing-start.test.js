import { expect, it } from "vitest";
import { RaceReport } from "../public/js/race-report.js";
import { FLAG } from "../public/js/sim.js";
import { StandingStart, launchTrigger, reacted, reactionRating, standingStartSummary } from "../public/js/standing-start.js";

const sim = { gear: () => 1, tireLoad: () => 1200 };
const power = { throttle: 65535, brake: 0, flags: 0 };
function sample(speed, left, right) {
  return { speed, quat: [0, 0, 0, 1], wheels: [-1, 1, -1, 1].map((x, i) =>
    ({ pos: [x, 0, 0], slipRatio: [0, 0, right, left][i] })) };
}

it("measures from green, separates the rears and counts simultaneous spin once", () => {
  const start = new StandingStart();
  expect(start.report()).toBeNull();
  for (let i = 0; i < 100; i++) start.step(sim, sample(0, .6, .7), power);
  start.step(sim, sample(10, .31, .1), power);
  start.step(sim, sample(12, .4, .52), power);
  start.step(sim, sample(18, .1, .28), power);
  start.step(sim, sample(28, 0, 0), power);
  start.step(sim, sample(22, .6, .5), power);
  const result = start.report();
  expect(result).toEqual({ observedMs: 260, greenTo30Ms: 252.5, greenTo100Ms: 260,
    poweredSpinMs: { RL: 5, RR: 5, either: 7.5 } });
  expect(standingStartSummary(result).detail).toContain("7.5 ms");
  expect(standingStartSummary(result).heading).toContain("100 km/h");
});

it("keeps airborne wheels, brake overlap, handbrake, braking slip and low speed out", () => {
  const start = new StandingStart();
  const car = sample(8, .6, .5);
  start.step({ ...sim, tireLoad: i => i === 3 ? 250 : 1000 }, car, power);
  start.step(sim, sample(2, .5, .45), power);
  start.step(sim, sample(10, -.95, .25), power);
  for (const change of [{ throttle: 1000 }, { brake: 11000 }, { flags: FLAG.HANDBRAKE }]) {
    start.step(sim, car, { ...power, ...change });
  }
  expect(start.report().poweredSpinMs).toEqual({ RL: 0, RR: 2.5, either: 2.5 });
  start.step({ ...sim, gear: () => 0 }, car, power);
  start.step(sim, sample(30, .5, .6), power);
  expect(start.report().greenTo100Ms).toBeNull();
  expect(standingStartSummary(start.report()).heading).toContain("30 km/h");
});

it("expires without a false split and detaches reports from the next race", () => {
  const log = new RaceReport(), car = sample(0, 0, 0);
  log.reset();
  for (let i = 0; i < 4010; i++) log.start.step(sim, car, power);
  log.start.step(sim, sample(31, 0, 0), power);
  const result = log.finish({ stewards: { list: () => [] } }, [], "test", false);
  log.reset();
  expect(log.start.report()).toBeNull();
  expect(result.start.observedMs).toBe(10000);
  expect(result.start.greenTo30Ms).toBeNull();
  expect(result.start.greenTo100Ms).toBeNull();
  expect(standingStartSummary(result.start)).toBeNull();
});

it("rates only the reaction time, independent of the dashboard rev estimate", () => {
  expect([239, 240, 419, 420].map(reactionRating)).toEqual(["very quick", "good", "good", "slow"]);
});

it("requires a change after green and keeps steady 32% throttle separate from a jump start", () => {
  for (const throttle of [.30, .32, .35, .36, 1]) {
    const atGreen = launchTrigger(throttle, 0, false);
    expect(reacted(atGreen, { throttle, brake: 0 })).toBe(false);
    expect(reacted(atGreen, { throttle: 1, brake: 0 })).toBe(throttle === .30);
    expect(atGreen === "early").toBe(throttle > .35);
  }
  const release = launchTrigger(1, .4, false);
  expect(reacted(release, { throttle: 1, brake: .4 })).toBe(false);
  expect(reacted(release, { throttle: 1, brake: 0 })).toBe(true);
  expect(reacted(launchTrigger(.9, 0, true), { throttle: 1, brake: 0, handbrake: true })).toBe(false);
});

it("describes the filters when spin occurred outside the measured range", () => {
  const start = new StandingStart();
  start.step(sim, sample(1.9, .5, .5), power);
  start.step(sim, sample(9, .6, .6), { ...power, brake: 11000 });
  const result = standingStartSummary(start.report());
  expect(result.detail).toContain("No qualifying");
  expect(result.criteria).toContain("under 15% brake");
});
