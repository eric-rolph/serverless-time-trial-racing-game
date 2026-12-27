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

describe("verified launch padding", () => {
  function padded(delay = 125) {
    const c = clock(), r = c.race;
    r.rtt = 80;
    r.start(delay, 0);
    r.phase = "live";
    r.frameMs = 1000 / 60;
    return c;
  }

  it("uses a full history, keeps headroom, resets and leaves normal launch timing alone", () => {
    const c = padded(), r = c.race, ordinary = padded(100), marginal = padded();
    for (let i = 0; i < 480; ++i) {
      c.arrive(i, 1.5, 100);
      ordinary.arrive(i, 1.5, 83);
      marginal.arrive(i, 1.5, 112);
      if (i < 40) expect(r.trim).toBe(0);
    }
    expect(r.delay).toBe(125);
    expect(r.trim).toBeGreaterThan(7);
    expect(r.trim).toBeLessThanOrEqual(10);
    expect(r.launchTrim).toBe(true);
    expect(ordinary.race.trim).toBe(0);
    expect(marginal.race.trim).toBe(0);
    for (let i = 480; i < 500; ++i) c.arrive(i, 1.5, 160);
    expect(r.trim).toBe(0);
    r.start(125, 50000);
    expect(r.launchTrim).toBe(false);
    expect(r.trim).toBe(0);
  });

  it("does not treat arbitrary fixed delays as padding from the probes", () => {
    const c = padded(135);
    for (let i = 0; i < 480; ++i) c.arrive(i, 1.5, 110);
    expect(c.race.trim).toBe(0);
    expect(c.race.launchPadded).toBe(false);
  });

  it("does not reclaim launch padding between recurring stalls", () => {
    const c = padded();
    for (let i = 0; i < 240; i++) {
      c.arrive(i, 1.5, i % 64 === 23 ? 183 : 100);
      expect(c.race.trim).toBe(0);
    }
    for (let i = 240; i < 390; i++) c.arrive(i, 1.5, 100);
    expect(c.race.trim).toBeGreaterThan(0);
  });

  it("retains the end of a group until the next verified pair is available", () => {
    const { race: r, paint } = padded();
    r.world.tick = 200;
    r.trim = 9;
    r.launchTrim = true;
    // Availability markers only. No command, dispatch or simulation step.
    r.frames.set(20, { other: true });
    expect(paint(125 + 520, 20)).toBeCloseTo(20 + 5 / 3);
    r.frames.set(21, { other: true });
    expect(paint(125 + 520, 20)).toBeGreaterThanOrEqual(25);
    r.frames.delete(20);
    r.world.tick = 210;
    expect(paint(125 + 520, 20)).toBe(4);
    expect(r.world.tick).toBe(210);
  });

  it("retains the original frozen-race guard even with no ready pair", () => {
    const { race: r, paint } = padded();
    r.trim = 9;
    r.launchTrim = true;
    paint(125 - 9 + 701, 16);
    expect(r.phase).toBe("void");
    expect(r.world.tick).toBe(0);
  });
});
