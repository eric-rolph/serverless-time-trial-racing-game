import { describe, expect, it } from "vitest";
import { AutoLevel, firstLevel, Judge } from "../public/js/graphics-levels.js";
import { FrameBudget, LOWEST } from "../public/js/frame-budget.js";

const drive = (judge, frameMs, gpuMs, scale, seconds = 20) => { for (let t = 0; t < seconds * 1000; t += frameMs) judge.add(frameMs, gpuMs, scale, LOWEST); return judge; };
const memory = () => { const m = new Map(); return { get: (k) => m.get(k) ?? null, set: (k, v) => { m.set(k, v); } }; };

describe("which picture a computer can draw", () => {
  it("tells a slow processor from a slow graphics card", () => {
    expect(drive(new Judge(60), 16.7, 9, 1).cause).toBe(null);
    expect(drive(new Judge(60), 28, 7, 1).cause).toBe("processor");
    expect(drive(new Judge(60), 28, 26, 1).cause).toBe(null); // the resolution goes down first
    expect(drive(new Judge(60), 28, 26, LOWEST).cause).toBe("card");
    expect(drive(new Judge(60), 28, 0, 0.84).cause).toBe(null); // no clock on the card: same order
    expect(drive(new Judge(60), 28, 0, LOWEST).cause).toBe("card");
    expect(drive(new Judge(0), 40, 30, LOWEST).cause).toBe(null); // the player wants a fixed picture
  });

  it("does not judge by a few seconds or by a pause", () => {
    expect(drive(new Judge(60), 40, 5, 1, 4).cause).toBe(null);
    const j = drive(new Judge(60), 16.7, 9, 1, 30);
    drive(j, 40, 5, 1, 8);
    j.add(9000, 0, 1, LOWEST);
    expect(j.cause).toBe(null);
    expect(j.mean).toBeLessThan(25);
  });

  it("goes down one step at a time, and remembers it for this card and window", () => {
    const store = memory(), auto = new AutoLevel(store, "card A|1920x1080");
    expect(auto.next(drive(new Judge(60), 30, 6, 1))).toBe("medium");
    expect(auto.next(drive(new Judge(60), 22, 6, 1))).toBe("low");
    expect(auto.next(drive(new Judge(60), 16.7, 6, 1))).toBe("low");
    auto.learnScale(0.76);
    const later = new AutoLevel(store, "card A|1920x1080");
    expect([later.level, later.scale]).toEqual(["low", 0.76]);
    expect(new AutoLevel(store, "card A|1280x720").level).toBe("high");
  });

  it("takes a step back that gained nothing, and does not try it again", () => {
    const store = memory(), auto = new AutoLevel(store, "slow screen");
    expect(auto.next(drive(new Judge(60), 33.3, 6, 1))).toBe("medium");
    expect(auto.next(drive(new Judge(60), 33.3, 5, 1))).toBe("high");
    expect(auto.next(drive(new Judge(60), 33.3, 6, 1))).toBe("high");
    expect(new AutoLevel(store, "slow screen").next(drive(new Judge(60), 33.3, 6, 1))).toBe("high");
  });

  it("survives damaged memory", () => {
    for (const text of ["{", "3", "[null,{\"place\":1}]", "[{\"place\":\"x\",\"level\":\"best\",\"scale\":9}]"]) {
      const auto = new AutoLevel({ get: () => text, set() {} }, "x");
      expect([auto.level, auto.scale]).toEqual(["high", 1]);
    }
  });

  it("starts the next run with the resolution of the last one", () => {
    const b = new FrameBudget(60);
    b.reset(60, 0.76);
    expect(b.scale).toBe(0.76);
    b.reset(60, 0.1);
    expect(b.scale).toBe(LOWEST);
    b.reset(0, 0.76);
    expect(b.scale).toBe(1);
    b.reset();
    expect(b.scale).toBe(1);
  });
});

describe("the picture of a first visit", () => {
  const page = (telephone) => ({ matchMedia: (q) => ({ matches: telephone && q.includes("coarse") }) });
  it("is the simple one on a telephone and the full one elsewhere", () => {
    expect([firstLevel(page(true)), firstLevel(page(false)), firstLevel({})]).toEqual(["low", "high", "high"]);
  });
  it("gives way to what was learned", () => {
    const store = memory();
    expect(new AutoLevel(store, "card A", "low").level).toBe("low");
    store.set("sttr-picture-learned", JSON.stringify([{ place: "card A", level: "medium", scale: 1 }]));
    expect(new AutoLevel(store, "card A", "low").level).toBe("medium");
  });
});
