import { expect, it } from "vitest";
import { OnlineRace } from "../public/js/online-race.js";

function fixture() {
  let now = 839;
  const race = new OnlineRace({ seat: 0, now: () => now, send: () => true, change() {} });
  race.world = { tick: 300, step() { this.tick++; } };
  race.start(90, 0);
  race.phase = "live";
  race.lastPump = now;
  race.frameMs = 5;
  race.next = 36;
  const f = race.frame(30);
  f.own = { flags: 0 };
  f.collectedAt = 750;
  function paint(time, reserve) {
    now = time;
    race.reserve = reserve;
    race.pump();
    let acc = race.budget;
    while (acc >= 2.5) {
      if (!race.step()) { acc = 0; break; }
      acc -= 2.5;
    }
    const budget = race.budget;
    const alpha = race.viewAlpha(acc / 2.5);
    expect(race.budget).toBe(budget);
    return [race.world.tick, Number(alpha.toFixed(4))];
  }
  return { race, f, paint };
}

it("holds the last verified pose through a reserve change, a missing pair and recovery", () => {
  const { race, f, paint } = fixture();
  expect(paint(842, 0)).toEqual([300, .8]);
  expect(paint(843.5, 5)).toEqual([300, .8]);
  expect(paint(849, 5)).toEqual([300, 1]);
  expect(race.stalls).toBe(1);
  f.other = { flags: 0 };
  expect(paint(850, 5)).toEqual([302, 0]);
  expect(paint(853, 5)).toEqual([303, .2]);
  expect(paint(857, 5)).toEqual([304, .8]);
  expect(race.waitAt).toBeNull();
  race.start(90, 860);
  expect(race.viewAlpha(.1)).toBe(.1);
});

function bridge({ gap = 20, previousDebt = 22, recent = true, reserve = 5, delivered = true, bridged = 0 } = {}) {
  const { race, f } = fixture();
  const now = 840 + gap + previousDebt;
  race.lastPump = now - gap;
  if (recent) race.lastArrival = now - 10;
  race.reserve = reserve;
  race.bridged = bridged;
  if (delivered) f.other = { flags: 0 };
  const last = race.lastPump;
  race.bridgeFrame(now, now - 840, () => {
    while (race.step()) { /* advance verified pairs */ }
  });
  expect(race.lastPump).toBe(last);
  expect(race.stalls).toBe(0);
  expect(race.world.tick).toBeLessThanOrEqual(310);
  return race.world.tick - 300;
}

it("spends a single verified group early when the previous paint already fell behind", () => {
  expect(bridge()).toBe(10);
  expect(bridge({ gap: 12.5, previousDebt: 18 })).toBe(10);
});

it.each([
  { gap: 11 }, { gap: 251 }, { previousDebt: 12 }, { recent: false },
  { reserve: 21 }, { delivered: false }, { bridged: 2.5 },
])("keeps the normal timer gate for %j", opts => {
  expect(bridge(opts)).toBe(0);
});
