import { describe, expect, it } from "vitest";
import { OnlineRace } from "../public/js/online-race.js";

// Isolate the display clock from transport. No fake input pair is installed.
// The protocol, both WASM worlds and replays have their own end-to-end tests.
function clock() {
  let now = 0;
  const race = new OnlineRace({ seat: 0, now: () => now, change() {} });
  race.world = { tick: 0 };
  race.start(90, 0);
  race.phase = "live";
  race.frameMs = 1000 / 60;
  return {
    race,
    arrive(i, lag, transit) {
      const captured = 25 * i + lag;
      now = captured + transit;
      race.noteArrival(i, captured);
    },
    paint(t, gap) {
      now = t;
      race.lastPump = t - gap;
      race.next = Math.floor(t / 25) + 1;
      race.pump();
      return race.budget;
    },
  };
}

describe("busy online displays", () => {
  it("absorbs repeated late timers without inflating the transit estimate or launch delay", () => {
    const quiet = clock(), busy = clock();
    for (let i = 0; i < 160; ++i) {
      quiet.arrive(i, 1, 88);
      busy.arrive(i, 11, 88);
    }
    expect(quiet.race.reserve).toBe(0);
    expect(busy.race.reserve).toBeGreaterThan(5);
    expect(busy.race.reserve).toBeLessThanOrEqual(22);
    expect(busy.race.exchange).toBe(quiet.race.exchange);
    expect(busy.race.delay).toBe(90);
    for (let i = 160; i < 320; ++i) busy.arrive(i, 1, 88);
    expect(busy.race.reserve).toBe(0);
    busy.arrive(320, 20, 88);
    busy.race.start(90, 10000);
    expect(busy.race.wakeLag).toBe(0);
    expect(busy.race.reserve).toBe(0);
  });

  it("builds cover gradually and never advances through a missing pair", () => {
    const { race, paint } = clock();
    race.world.tick = 200;
    race.reserve = 50;
    expect(paint(590 + 16, 16)).toBe(12);
    expect(race.step()).toBeNull();
    expect(race.world.tick).toBe(200);
    expect(race.stalls).toBe(1);
    expect(paint(590 + 32, 16)).toBe(12);
    expect(race.step()).toBeNull();
    expect(race.stalls).toBe(1);
  });

  it("does not manufacture time at launch or when the gap exceeds the available ticks", () => {
    const { race, paint } = clock();
    expect(paint(89, 16)).toBe(0);
    expect(paint(115, 0)).toBe(25);
    race.world.tick = 10;
    race.reserve = 30;
    expect(paint(118, 18)).toBe(3);
  });

  it("spreads catch-up after a slow paint even if the next one arrives quickly", () => {
    const { race, paint } = clock();
    race.world.tick = 100;
    expect(paint(420, 6)).toBe(18.5);
    expect(paint(460, 40)).toBeLessThanOrEqual(27.5);
    expect(race.world.tick).toBe(100);
  });
});
