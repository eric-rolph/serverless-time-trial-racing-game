import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GapPill, OneMessage, besideOrBehind, raceSector } from "../public/js/race-display.js";
import { Minimap, circuitGuide, parseTrack } from "../public/js/track.js";

const ranks = (o) => ({ wrong: 0, off: 0, status: 0, radio: 0, launch: 0, ...o });
const ids = ["wrong", "off", "status", "radio", "launch"], signs = ["wrong", "off"];

describe("one message at a time", () => {
  it("shows the most important one and nothing when all are silent", () => {
    const m = new OneMessage(ids, signs);
    expect(m.pick(ranks({}), 1000)).toBe("");
    expect(m.pick(ranks({ radio: 3, launch: 3.5 }), 1016)).toBe("launch");
    expect(m.pick(ranks({ radio: 3, launch: 3.5, wrong: 9 }), 1032)).toBe("wrong");
    expect(m.pick(ranks({}), 1048)).toBe("");
  });
  it("does not bring back a message that was cut off", () => {
    const m = new OneMessage(ids, signs);
    expect(m.pick(ranks({ radio: 3 }), 1000)).toBe("radio");
    expect(m.pick(ranks({ radio: 3, status: 6 }), 1500)).toBe("status");
    expect(m.pick(ranks({ radio: 3 }), 2000)).toBe("");
    expect(m.pick(ranks({}), 2100)).toBe("");
    expect(m.pick(ranks({ radio: 3 }), 2200)).toBe("radio"); // the next one is a new one
  });
  it("lets a message wait a moment for the one before it, but not longer", () => {
    const short = new OneMessage(ids, signs), long = new OneMessage(ids, signs);
    for (const m of [short, long]) m.pick(ranks({ status: 6, radio: 3 }), 1000);
    expect(short.pick(ranks({ radio: 3 }), 1900)).toBe("radio");
    long.pick(ranks({ status: 6, radio: 3 }), 2400);
    expect(long.pick(ranks({ radio: 3 }), 2450)).toBe("");
  });
  it("brings a sign back for as long as it is true", () => {
    const m = new OneMessage(ids, signs);
    m.pick(ranks({ off: 5 }), 1000);
    expect(m.pick(ranks({ off: 5, status: 6 }), 1100)).toBe("status");
    expect(m.pick(ranks({ off: 5 }), 9000)).toBe("off");
  });
  it("shows new words of somebody who was cut off", () => {
    const m = new OneMessage(ids, signs);
    m.pick(ranks({ radio: 3 }), 1000);
    m.pick(ranks({ radio: 3, status: 6 }), 1100);
    expect(m.pick(ranks({ radio: 3 }), 1200)).toBe("");
    m.fresh("radio");
    expect(m.pick(ranks({ radio: 3 }), 1300)).toBe("radio");
  });
  it("does not jump between two of the same rank", () => {
    const m = new OneMessage(ids, signs);
    expect(m.pick(ranks({ launch: 3 }), 1000)).toBe("launch");
    for (let t = 1016; t < 2000; t += 16) expect(m.pick(ranks({ launch: 3, radio: 3 }), t)).toBe("launch");
  });
});

/** The order at one moment: gaps to the first car in seconds, "me" is the player. */
const order = (...gaps) => gaps.map((g, i) => ({ pos: i + 1, code: "C" + i, gapSec: Math.abs(g), isPlayer: Object.is(g, -0) || g < 0, retired: false }));

describe("the gap that matters", () => {
  it("is silent while nobody is close", () => {
    expect(new GapPill().pick(order(0, -4, 9), 0)).toBeNull();
    expect(new GapPill().pick([], 0)).toBeNull();
  });
  it("comes within 1.5 s and stays until 1.8 s, so that it does not flicker", () => {
    const p = new GapPill();
    expect(p.pick(order(0, -1.6), 0)).toBeNull();
    expect(p.pick(order(0, -1.4), 200)).toMatchObject({ ahead: true, row: { pos: 1 } });
    expect(p.pick(order(0, -1.7), 5000)).toMatchObject({ ahead: true });
    expect(p.pick(order(0, -1.9), 5200)).toBeNull();
    expect(p.pick(order(0, -1.7), 5400)).toBeNull();
  });
  it("stays with one car when both are equally near", () => {
    const p = new GapPill(), seen = [];
    for (let t = 0; t < 6000; t += 200) { const w = t % 400 ? 0.05 : -0.05; seen.push(p.pick(order(0, -1, 2 + w), t).ahead); }
    expect(new Set(seen).size).toBe(1);
  });
  it("changes over when the other one is clearly nearer", () => {
    const p = new GapPill();
    expect(p.pick(order(0, -1, 3), 0).ahead).toBe(true);
    expect(p.pick(order(0, -1, 1.3), 400).ahead).toBe(true); // only just chosen
    expect(p.pick(order(0, -1, 1.3), 2000)).toMatchObject({ ahead: false, row: { pos: 3 } });
  });
  it("names the car that was passed, also when it falls back at once", () => {
    const p = new GapPill();
    p.pick(order(0, 5, -5.4, 20), 0);
    expect(p.pick(order(0, -5, 7.5, 20), 200)).toMatchObject({ ahead: false, row: { pos: 3 } });
    expect(p.pick(order(0, -5, 8, 20), 3400)).toBeNull();
    expect(p.pick(order(0, 5, -8, 20), 3600)).toMatchObject({ ahead: true, row: { pos: 2 } });
  });
  it("says nothing about a car that has retired", () => {
    const rows = order(0, -5, 5.5); rows[2].retired = true;
    expect(new GapPill().pick(rows, 0)).toBeNull();
  });
});

describe("a car the driver cannot see", () => {
  const at = (x, z, more = {}) => [{ pos: [x, 0, z], ...more }];
  it("counts beside and behind, not in front", () => {
    expect(besideOrBehind([0, 0, 0], 0, 1, at(3, 0))).toBe(true);
    expect(besideOrBehind([0, 0, 0], 0, 1, at(1, -11))).toBe(true);
    expect(besideOrBehind([0, 0, 0], 0, 1, at(1, -13))).toBe(false);
    expect(besideOrBehind([0, 0, 0], 0, 1, at(1, 6))).toBe(false);
    expect(besideOrBehind([0, 0, 0], 0, -1, at(1, 6))).toBe(true);
  });
  it("leaves out a wreck that was taken away", () => expect(besideOrBehind([0, 0, 0], 0, 1, at(3, 0, { wreck: 3 }))).toBe(false));
});

describe("the number on the map", () => {
  const said = [], pen = () => new Proxy({ words: said }, { get: (o, k) => (k in o ? o[k] : k === "fillText" ? (t) => o.words.push(t) : k === "measureText" ? () => ({ width: 10 }) : () => pen()), set: (o, k, v) => { o[k] = v; return true; } });
  const sheet = () => { const ctx = pen(); return { width: 440, height: 440, clientWidth: 138, getContext: () => ctx }; };
  beforeAll(() => { vi.stubGlobal("document", { createElement: sheet }); vi.stubGlobal("Path2D", class { moveTo() {} lineTo() {} closePath() {} }); });
  afterAll(() => vi.unstubAllGlobals());
  const file = readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url)), track = parseTrack(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));

  it("finds a place inside the map for every turn, and shows the next one only", () => {
    const paper = sheet(), map = new Minimap(paper, track), turns = track.corners?.length ? track.corners : circuitGuide(track).turns;
    expect(map._turnNumbers.map((q) => q.label).sort()).toEqual(turns.map((c, i) => String(c.label || i + 1).replace(/^T/, "")).sort());
    for (const q of map._turnNumbers) { expect(Math.min(q.x, q.y)).toBeGreaterThan(8); expect(Math.max(q.x, q.y)).toBeLessThan(212); }
    const first = map._turnNumbers[0], second = map._turnNumbers[1];
    expect(map.nextNumber(0)).toBe(first);
    expect(map.nextNumber(first.at + 0.01)).toBe(second);
    expect(map.nextNumber(0.9999)).toBe(first); // round the start line
    expect(map.nextNumber(NaN)).toBeNull();
    const words = paper.getContext().words; words.length = 0;
    map.draw([track.center[0][0], 0, track.center[0][2]], 0, null, 0, null, { progress: 0 });
    expect(words.filter((w) => /^\d+$/.test(w))).toEqual([first.label]);
    words.length = 0;
    map.draw([track.center[0][0], 0, track.center[0][2]], 0, null, 0, null, { progress: 0 });
    expect(words).toEqual([]); // drawn once, then only copied
  });
  it("is at least 16 pixels high on a small window", () => expect(new Minimap(sheet(), track)._numberSize * 138 / 220).toBeGreaterThan(16));
});

describe("sectors of a race", () => {
  it("compares a split with the others only where they are timed over the same piece of road", () => {
    expect([0, 1, 2].map((i) => raceSector(i, 3))).toEqual([0, 1, 2]);
    expect([0, 1, 2, 3].map((i) => raceSector(i, 4))).toEqual([0, 1, -1, -1]);
  });
});

describe("numbers that change with every picture", () => {
  const app = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
  const setText = new Function(`${/function setText\(el, text\) \{[^]*?\n\}/.exec(app)[0].replaceAll("\r", "")} return setText;`)();
  it("stay in the text that is there, so the element is never empty in between", () => {
    const text = { nodeType: 3, data: "0:01.000" }, el = { firstChild: text, lastChild: text, set textContent(v) { throw new Error("a new text"); }, get textContent() { return text.data; } };
    setText(el, "0:01.016");
    expect(text.data).toBe("0:01.016");
  });
  it("are cleared and first written as a whole", () => {
    const el = { firstChild: null, lastChild: null, textContent: "" };
    setText(el, "12");
    expect(el.textContent).toBe("12");
    setText(el, "");
    expect(el.textContent).toBe("");
  });
});
