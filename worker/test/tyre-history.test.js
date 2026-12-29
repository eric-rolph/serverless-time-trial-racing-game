import { expect, it } from "vitest";
import { history, rates } from "../../tools/tyre-history.mjs";

it("distinguishes a locked wheel from the damage carried into the next wet corner", async () => {
  const run = rate => history({ wet: true, service: false, rate });
  const club = rates("club");
  const off = await run(0), normal = await run(club.three), quick = await run(club.ten);
  for (const r of [off, normal, quick]) {
    expect(r.approach).toBe(off.approach);
    expect(r.entry.pressure).toBe(0);
    expect(r.release.pressure).toBeGreaterThan(.999);
    expect(r.turn.kmh).toBeCloseTo(110, 1);
    for (const [i, w] of r.wheels.entries()) {
      expect(w.minN).toBeGreaterThan(250);
      expect(w.flat).toBe(r.recovery.tyres[i].flat);
      expect(w.flat).toBe(r.turn.tyres[i].flat);
      expect(w.stoppedTicks).toBe(off.wheels[i].stoppedTicks);
      if (i < 2) {
        expect(w.stoppedTicks).toBeGreaterThan(140);
        expect(r.turn.tyres[i].omega).toBeGreaterThan(0);
      } else {
        expect(w.stoppedTicks).toBe(0);
        expect(w.flat).toBe(0);
      }
    }
  }
  expect(off.wheels[0].flat).toBe(0);
  expect(normal.wheels[0].flat).toBeCloseTo(.22, 2);
  expect(quick.wheels[0].flat).toBe(1);
  expect(quick.wheels[0].saturatedAt).toBeGreaterThan(0);
  expect(quick.wheels[0].saturatedAt).toBeLessThan(200);
  expect(quick.wheels[0].wear).toBeLessThan(.02);
  // The loaded tyre keeps rolling over the same flat after the brakes are off.
  const atFlat = turn => Math.abs(turn.troughRad) < .5;
  expect(quick.wheels[0].turns.every(atFlat)).toBe(true);
  expect(off.wheels[0].turns.some(atFlat)).toBe(false);
  expect(quick.wheels[0].swingN).toBeGreaterThan(off.wheels[0].swingN + 80);
  expect(quick.front).toBeLessThan(normal.front - .005);
});

it("separates thermal grip from the measured response of a pit-warmed dry set", async () => {
  const run = (rate, side = 1, brakeTicks = 200) => history({ wet: false, service: true, rate, side, brakeTicks });
  const club = rates("club"), normal = await run(1), quick = await run(club.five);
  const mirror = await run(club.five, -1), brief = await run(club.five, 1, 100);
  for (const r of [normal, quick, mirror, brief]) {
    expect(r.grid.tyres[0]).toMatchObject({ treadC: 85, coreC: 82, discC: 250, flat: 0, wear: 0 });
    expect(r.approach).toBe(normal.approach);
  }
  expect(brief.wheels[0].wear).toBeGreaterThan(0);
  expect(brief.wheels[0].flat).toBe(0);
  expect(quick.turn.tyres[0].thermal).toBe(1);
  expect(normal.turn.tyres[0].thermal).toBe(1);
  expect(quick.front).toBeLessThan(normal.front - .01);
  expect(mirror.turn).toEqual(quick.turn);
  expect(mirror.front).toBeCloseTo(quick.front, 4);
});

it("reproduces the five and ten lap wear scale on the actual wet Club straight", async () => {
  const club = rates("club");
  const run = rate => history({ layout: "club", liftKmh: 145, continuous: true, wet: true, service: false, rate });
  const short = await run(club.three), five = await run(club.five);
  expect(club.three).toBe(1);
  expect(club.ten).toBe(club.five);
  expect(await run(club.ten)).toEqual(five);
  expect(five.wheels[0].stoppedTicks).toBe(short.wheels[0].stoppedTicks);
  expect(short.wheels[0].flat).toBeCloseTo(.174, 2);
  expect(five.wheels.slice(0, 2).map(w => w.flat)).toEqual([1, 1]);
  expect(five.turn).toBeUndefined();
});
