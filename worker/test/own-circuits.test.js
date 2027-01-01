// Circuit files from strangers (docs/CIRCUIT-IMPORT.md): whatever is in them, the answer is a track or a sentence.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { whyUnranked } from "../public/js/lap.js";
import { MAX_FILE, readOwnCircuit } from "../public/js/own-circuit-file.js";
import { tryOut } from "../public/js/own-circuit-trial.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";

const good = new Uint8Array(readFileSync(new URL("../../assets/tracks/rot-970009/track.bin", import.meta.url)));
const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const S = view(good).getUint32(16, true), V = view(good).getUint32(20, true), T = view(good).getUint32(24, true), C = view(good).getUint16(6, true);
const verts = 28 + 40 * S + 4 * C, tris = verts + 12 * V, tail = tris + 12 * T, props = tail + 16, words = props + 36 * view(good).getUint32(tail + 12, true);
const wordsLength = view(good).getUint32(words + 4, true), map = words + 8 + wordsLength;
const ext = () => JSON.parse(new TextDecoder().decode(good.subarray(words + 8, map)));

const changed = (work) => { const b = good.slice(); work(view(b), b); return b; };
/** The same file with another description. */
function described(text) {
  const raw = new TextEncoder().encode(text), padded = new Uint8Array(Math.ceil(raw.length / 4) * 4).fill(32);
  padded.set(raw);
  const out = new Uint8Array(words + 8 + padded.length + good.length - map);
  out.set(good.subarray(0, words + 4));
  view(out).setUint32(words + 4, padded.length, true);
  out.set(padded, words + 8);
  out.set(good.subarray(map), words + 8 + padded.length);
  return out;
}
const withWords = (work) => { const e = ext(); work(e); return described(JSON.stringify(e)); };
/** Refused, with a whole sentence that quotes nothing from the file. */
function refused(bytes, words_ = /^(This circuit file is damaged \([a-zA-Z0-9 ,:'-]+\)|This circuit file was made for another version of the game\. Build it again|This is not a circuit file)\.$/) {
  let said = null;
  try { readOwnCircuit(bytes); } catch (error) { said = error; }
  expect(said).toBeInstanceOf(Error);
  expect(said.message).toMatch(words_);
}

describe("a circuit file", () => {
  it("that is whole becomes a track, and its bytes are a copy", () => {
    const track = readOwnCircuit(good);
    expect([track.S, track.ext.name]).toEqual([S, ext().name]);
    for (const name of ["My_circuit", "Col d'Or", "Åre 2"]) expect(readOwnCircuit(described(JSON.stringify({ ...ext(), name }))).ext.name).toBe(name); // what the builder lets through
    expect(track.bytes).toEqual(good);
    expect(track.bytes.buffer).not.toBe(good.buffer);
    expect(readOwnCircuit(described(JSON.stringify(ext()))).S).toBe(S); // the helper of these tests changes nothing by itself
  });
  it("cut short anywhere is refused", () => {
    for (const at of [0, 1, 3, 4, 27, 28, 100, 28 + 40 * S, verts, verts + 5, tris, tail, tail + 15, props, words - 1, words, words + 7, words + 9, map, map + 7, map + 30, good.length - 9, good.length - 4, good.length - 1]) refused(good.slice(0, at));
    for (let k = 1; k < 40; k++) refused(good.slice(0, Math.floor((good.length * k) / 40)));
  });
  it("that is too large is refused before anything is read", () => {
    refused(new Uint8Array(MAX_FILE + 1), /too large/);
  });
  it("of another kind or version is refused", () => {
    refused(new TextEncoder().encode('{"format":"apex-circuit/1"}'), /drawing of a circuit/);
    for (const version of [0, 1, 2, 4, 65535]) refused(changed((d) => d.setUint16(4, version, true)), /another version/);
    refused(changed((d) => d.setUint16(map + 8, 3, true)), /another version/); // the format of the surface
    refused(changed((d) => d.setUint16(map + 10, 9, true)), /another version/); // the edition of its materials
    refused(changed((d) => d.setUint32(map, 0x12345678, true)), /another version/); // a part nobody knows
  });
  it("with huge or wrong counts is refused at once", () => {
    const started = performance.now();
    for (const at of [16, 20, 24, tail + 12, words + 4, map + 4, map + 8 + 16, map + 8 + 20]) {
      for (const count of [...(at === map + 8 + 20 ? [] : [0, 1, 7]), 0x7fffffff, 0x80000000, 0xffffffff]) refused(changed((d) => d.setUint32(at, count, true)));
    }
    for (const count of [0, 33, 65535]) refused(changed((d) => d.setUint16(6, count, true)));
    for (const at of [map + 8 + 32, map + 8 + 34]) for (const count of [0, 65535]) refused(changed((d) => d.setUint16(at, count, true)));
    expect(performance.now() - started).toBeLessThan(5000);
  });
  it("with numbers that are none, or far too large, is refused wherever they stand", () => {
    const floats = [...Array(10).keys()].map((k) => 28 + 40 * 77 + 4 * k).concat([verts, verts + 12 * 20_000 + 4, verts + 12 * V - 4, tail + 4, props + 4, props + 16, props + 20, map + 8 + 24]);
    for (const at of floats) for (const v of [NaN, Infinity, -Infinity, 1e30, -5000]) refused(changed((d) => d.setFloat32(at, v, true)));
  });
  it("with an index that leads out of it is refused", () => {
    for (const at of [28 + 40 * S, tris, tris + 12 * T - 4, tail]) for (const v of [V, 0xffffffff]) refused(changed((d) => d.setUint32(at, v, true)));
    refused(changed((d) => d.setUint16(props, 9, true)));
  });
  it("with a description that is not what the game expects is refused", () => {
    const wrong = [
      (e) => { e.name = "<img src=x onerror=alert(1)>"; }, (e) => { e.name = "a".repeat(27); }, (e) => { e.name = ""; }, (e) => { e.name = 7; }, (e) => { e.name = "turn\u202eed"; },
      (e) => { e.corners[0].name = "<b>x</b>"; }, (e) => { e.corners[0].i0 = S; }, (e) => { e.corners[0].i0 = -1; }, (e) => { e.corners[0].i0 = 1.5; }, (e) => { e.corners[0].dir = 0; }, (e) => { e.corners[0].type = "constructor"; },
      (e) => { e.corners = Array(61).fill(e.corners[0]); }, (e) => { e.corners = {}; }, (e) => { delete e.corners; }, (e) => { e.banks[0].len = 1e9; }, (e) => { e.banks = Array(13).fill(e.banks[0]); }, (e) => { e.banks[0].len = null; },
      (e) => { e.pads[0].y = "0"; }, (e) => { e.terrain.verts = V; }, (e) => { e.terrain.r1 = 1e9; }, (e) => { e.terrain = null; }, (e) => { e.biome = "toString"; }, (e) => { e.extra = 1; }, (e) => { e.v = 2; },
      (e) => { e.pits = 2; }, (e) => { e.gravel = [{ i0: 0, n: S, apex: 0 }]; }, (e) => { e.gravel = [{ i0: 0, n: 1e9, apex: 0 }]; },
    ];
    for (const work of wrong) refused(withWords(work));
    for (const text of ["", "null", "[]", "7", "{", '{"v":1}', "[".repeat(60_000), '{"__proto__":{"v":1}}']) refused(described(text));
    refused(described(JSON.stringify(ext()) + " ".repeat(70_000)));
    refused(changed((d, b) => { b[words + 20] = 0xff; }));
  });
  it("of random bytes, or with random bytes in it, never does anything but that", { timeout: 60_000 }, () => {
    let seed = 20270101;
    const rand = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
    for (let k = 0; k < 60; k++) refused(Uint8Array.from({ length: rand(3000) }, () => rand(256)));
    for (let k = 0; k < 40; k++) refused(changed((d, b) => { for (let i = 28; i < b.length; i += 1 + rand(400)) b[i] = rand(256); }));
    let passed = 0;
    for (let k = 0; k < 250; k++) {
      // One number changed: harmless, or refused with a sentence. Half of them where the counts and the chunks are.
      const bytes = changed((d, b) => { b[k % 2 ? rand(b.length) : [rand(28), tail + rand(16), words + rand(8), map + rand(200)][rand(4)]] = rand(256); });
      try { readOwnCircuit(bytes); passed++; } catch (error) { expect(error.message).toMatch(/^This (circuit file|is not)[^<>]*\.$/); }
    }
    expect(passed).toBeGreaterThan(20);
  });
});

describe("the trial of a circuit", () => {
  let kernel;
  beforeAll(async () => {
    const file = new URL("../assets/sim.wasm", import.meta.url);
    try { kernel = await WebAssembly.compile(readFileSync(file)); } catch { kernel = null; } // not staged
  });
  it("describes a good one for the list", async ({ skip }) => {
    if (!kernel) skip();
    const line = await tryOut(good, kernel);
    expect(line).toMatchObject({ name: ext().name });
    expect(line.turns).toBeGreaterThan(5);
    expect(line.outline.flat().every((v) => v >= 0 && v <= 100)).toBe(true);
  });
  it("turns what the kernel refuses into a sentence", async ({ skip }) => {
    if (!kernel) skip();
    await expect(tryOut(changed((d) => d.setUint32(map + 12, 0x7ffffffe, true)), kernel)).rejects.toThrow(/cannot build a world/); // feature bits nobody has
  });
});

describe("a circuit drawn by hand", () => {
  it("has its pits on the side it asks for; all others keep the right", () => {
    const side = (pits) => buildWorldLayout(readOwnCircuit(withWords((e) => { if (pits) e.pits = pits; }))).pitLane?.sideOut;
    expect(side(undefined)).toBe(-1);
    expect(side(-1)).toBe(-1);
    expect(side(1)).toBe(1);
  });
  it("is never ranked", () => {
    expect(whyUnranked({ own: true, archive: true })).toBe("Your own circuit. Not ranked.");
  });
});
