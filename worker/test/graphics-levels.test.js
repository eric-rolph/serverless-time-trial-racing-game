import { describe, expect, it } from "vitest";
import { AutoLevel, firstLevel, halves, Judge } from "../public/js/graphics-levels.js";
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

  it("climbs back after a busy hour, and asks for more patience when that fails", () => {
    const calm = () => drive(new Judge(60), 16.7, 5, 1, 24), busy = () => drive(new Judge(60), 30, 6, 1);
    const store = memory(), auto = new AutoLevel(store, "card A");
    expect(auto.next(busy())).toBe("medium");
    expect([auto.next(calm()), auto.next(calm())]).toEqual(["medium", "high"]);
    expect(auto.next(busy())).toBe("medium"); // it was no busy hour: the computer is too slow for it
    expect([1, 2, 3].map(() => new AutoLevel(store, "card A").next(calm()))).toEqual(["medium", "medium", "medium"]);
    expect(new AutoLevel(store, "card A").next(calm())).toBe("high");
  });
  it("remembers over a reload how often the better picture has failed", () => {
    const calm = () => drive(new Judge(60), 16.7, 5, 1, 24), store = memory();
    new AutoLevel(store, "card A").next(drive(new Judge(60), 30, 6, 1));
    for (let k = 0; k < 2; k++) new AutoLevel(store, "card A").next(calm());
    const again = new AutoLevel(store, "card A");
    expect([again.level, again.need]).toEqual(["high", 4]);
  });
  it("does not climb where a telephone starts low, nor with a card that has no room", () => {
    const phone = new AutoLevel(memory(), "phone", "low"), full = new AutoLevel(memory(), "card B");
    expect([1, 2, 3].map(() => phone.next(drive(new Judge(60), 16.7, 5, 1, 24)))).toEqual(["low", "low", "low"]);
    full.next(drive(new Judge(60), 30, 6, 1));
    expect([1, 2, 3].map(() => full.next(drive(new Judge(60), 16.7, 13, 1, 24)))).toEqual(["medium", "medium", "medium"]);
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

describe("a level from the time when it could only sink", () => {
  it("is forgotten, one from today is kept", () => {
    const store = memory();
    store.set("sttr-picture-learned", JSON.stringify([{ place: "card A", level: "low", scale: 0.76 }, { place: "card B", level: "low", scale: 1, need: 2 }]));
    expect(new AutoLevel(store, "card A").level).toBe("high");
    expect(new AutoLevel(store, "card B").level).toBe("low");
  });
  it("halves the pictures for a small card and not for a busy processor", () => {
    expect([halves(undefined, "high"), halves(undefined, "low"), halves({ level: "low" }, "high")]).toEqual([false, true, false]);
    expect([halves({ level: "low", need: 2 }, "high"), halves({ level: "low", need: 2, busy: true }, "high")]).toEqual([true, false]);
    expect(halves({ level: "medium", scale: 1 }, "low")).toBe(false);
  });
});

describe("finer than the screen", () => {
  const strong = () => { const store = memory(); return { store, level: new AutoLevel(store, "card|1", "high") }; };
  it("goes up while the card has little to do, one step for each drive, and ends", () => {
    const { store, level } = strong();
    expect([4, 5, 7, 7].map((gpu) => level.finer(drive(new Judge(60), 16.7, gpu, 1)))).toEqual([1.25, 1.5, 1.5, 1.5]);
    expect(new AutoLevel(store, "card|1", "high").fine).toBe(1.5);
    expect(new AutoLevel(store, "card|2", "high").fine).toBe(1);
  });
  it("stays where the card is busy, unknown, or the picture is a simple one", () => {
    expect(strong().level.finer(drive(new Judge(60), 16.7, 9, 1))).toBe(1);
    expect(strong().level.finer(drive(new Judge(60), 16.7, 0, 1))).toBe(1);
    expect(strong().level.finer(drive(new Judge(60), 16.7, 3, 1, 4))).toBe(1); // a few seconds only
    expect(new AutoLevel(memory(), "phone", "medium").finer(drive(new Judge(60), 16.7, 3, 1))).toBe(1);
  });
  it("goes back at the first sign of trouble and does not try again", () => {
    const { level } = strong();
    level.finer(drive(new Judge(60), 16.7, 4, 1));
    expect(level.finer(drive(new Judge(60), 28, 26, 1))).toBe(1);
    expect(level.finer(drive(new Judge(60), 16.7, 4, 1))).toBe(1);
  });
  it("requires sustained cadence as well as spare GPU time", () => {
    expect(strong().level.finer(drive(new Judge(60), 16.7, 4, 1, 7))).toBe(1);
    const tail = new Judge(60);
    // Fast average, but a miss every tenth frame.
    for (let i = 0; i < 900; i++) tail.add(i % 10 ? 14.8 : 33.3, 4, 1, LOWEST, 6);
    expect(tail.mean).toBeLessThan(1000 / 60);
    expect(strong().level.finer(tail)).toBe(1);
    const missing = drive(new Judge(60), 16.67, 4, 1, 6.2);
    drive(missing, 16.67, 0, 1, 6.2);
    expect(strong().level.finer(missing)).toBe(1);
  });
  it("does not confuse a capped display with a slow CPU or a missed refresh with GPU work", () => {
    const capped = new Judge(), cpu = new Judge(), fallback = new Judge();
    for (let i = 0; i < 600; i++) {
      capped.add(33.33, 5, 1, LOWEST, 5);
      cpu.add(i % 4 ? 16.67 : 33.33, 5, 1, LOWEST, 17);
      fallback.add(33.33, 0, .84, LOWEST, 17);
    }
    expect([capped.cause, cpu.cause, fallback.cause]).toEqual([null, "processor", "processor"]);
    expect(strong().level.finer(capped)).toBe(1);
  });
  it("does not carry a previously learned supersample into a simpler picture", () => {
    const { store, level } = strong();
    const fast = () => drive(new Judge(60), 16.67, 4, 1);
    level.finer(fast());
    level.finer(fast());
    const slow = drive(new Judge(60), 20, 5, 1);
    level.finer(slow);
    expect(level.next(slow)).toBe("medium");
    expect([level.fine, new AutoLevel(store, "card|1").fine]).toEqual([1, 1]);
  });
});

describe("what a telephone starts with", () => {
  const page = (touch, more) => ({ matchMedia: () => ({ matches: touch }), ...more });
  it("gets the better picture when it is a strong one", () => {
    expect(firstLevel(page(false))).toBe("high");
    expect(firstLevel(page(true, { navigator: { deviceMemory: 8 } }))).toBe("medium");
    expect(firstLevel(page(true, { navigator: { deviceMemory: 4 }, devicePixelRatio: 3 }))).toBe("low");
    expect(firstLevel(page(true, { navigator: {}, devicePixelRatio: 3 }))).toBe("medium"); // an iPhone
    expect(firstLevel(page(true, { navigator: {}, devicePixelRatio: 2 }))).toBe("low");
  });
});
