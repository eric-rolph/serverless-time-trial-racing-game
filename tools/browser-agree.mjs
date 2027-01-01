#!/usr/bin/env node
// Does a browser's engine drive a surface track like the wasm kernel under Node? (docs/DRIVING-NEXT.md §14, package 1.)
//
//   node tools/browser-agree.mjs [firefox webkit chromium] [--wasm assets/practice/ar01.wasm] [--playwright <dir of the package>] [--road]
//
// Drives the stored version 3 twins of club and rot-916939 with the stored rough runs of tools/golden-laps.mjs (they
// wander over kerbs, verges and grass), dry and wet, under Node and in a headless browser on an empty page, and
// compares the state hash every 400 ticks. No window is opened and no server is needed. Node and Chromium share one
// engine (V8); Firefox (SpiderMonkey) and WebKit (JavaScriptCore) compile the kernel with their own. --road drives the
// twins with every feature this kernel has, the road that changes among them.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DIR, kernel, run, unpack } from "./golden-laps.mjs";
import { storedTwin } from "./v3-twin.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args.splice(i, 2)[1]; };
const wasm = resolve(opt("wasm", "assets/practice/ar01.wasm")), from = opt("playwright", "");
const playwright = await import(from ? pathToFileURL(join(resolve(from), "index.mjs")).href : "playwright");
const features = args.includes("--road") ? (args.splice(args.indexOf("--road"), 1), 127) : 2;
const engines = args.length ? args : ["firefox", "webkit"];
const b64 = (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");

// In the page: the same calls as run() of golden-laps.mjs.
const inPage = async ({ wasm, track, inputs, wet }) => {
  const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const module = await WebAssembly.compile(bytes(wasm)), imports = {};
  for (const im of WebAssembly.Module.imports(module)) if (im.kind === "function") (imports[im.module] ??= {})[im.name] = () => 0;
  const e = (await WebAssembly.instantiate(module, imports)).exports;
  e._initialize?.();
  const trackBytes = bytes(track), log = bytes(inputs), ptr = e.sim_alloc(trackBytes.length);
  new Uint8Array(e.memory.buffer, ptr, trackBytes.length).set(trackBytes);
  if (e.sim_load_track(ptr, trackBytes.length) !== 0) throw new Error("track load failed");
  e.sim_set_wetness(wet ? 1 : 0);
  e.sim_reset();
  const dv = new DataView(log.buffer), n = log.length / 8, hashes = [];
  const mark = () => hashes.push(((BigInt(e.sim_state_hash_hi() >>> 0) << 32n) | BigInt(e.sim_state_hash_lo() >>> 0)).toString(16).padStart(16, "0"));
  for (let i = 0; i < n; i++) {
    const o = 8 * i;
    e.sim_step(dv.getInt16(o, true), dv.getUint16(o + 2, true), dv.getUint16(o + 4, true), dv.getUint16(o + 6, true));
    if ((i + 1) % 400 === 0) mark();
  }
  if (n % 400 !== 0) mark();
  return { hashes, agent: navigator.userAgent };
};

let bad = 0;
const wasmBytes = readFileSync(wasm);
for (const name of engines) {
  const browser = await playwright[name].launch({ headless: true });
  try {
    const page = await browser.newPage();
    let ticks = 0, agent = "";
    for (const [circuit, wet] of [["club", false], ["club", true], ["rot-916939", false], ["rot-916939", true]]) {
      const stored = JSON.parse(readFileSync(join(DIR, `${circuit}-rough.json`), "utf8")), inputs = unpack(stored.inputs), track = storedTwin(circuit, features);
      const here = run(kernel(wasm), track, new Uint8Array(0), { wet }, inputs).hashes;
      const there = await page.evaluate(inPage, { wasm: b64(wasmBytes), track: b64(track), inputs: b64(inputs), wet });
      let first = -1;
      for (let i = 0; i < Math.max(here.length, there.hashes.length) && first < 0; i++) if (here[i] !== there.hashes[i]) first = i;
      ticks += inputs.length / 8; agent = there.agent;
      if (first >= 0) bad++;
      console.log(`${name} ${circuit} ${wet ? "wet" : "dry"}: ${inputs.length / 8} ticks, ${first < 0 ? `the same ${here.length} hashes, ending ${here.at(-1)}` : `DIFFERENT from tick ${400 * first} on`}`);
    }
    console.log(`  ${name} ${browser.version()} (${agent}): ${ticks} ticks`);
  } finally {
    await browser.close();
  }
}
console.log(bad ? `FAIL: ${bad} runs differ` : `ok: Node and ${engines.join(", ")} agree on a surface track every 400 ticks`);
process.exit(bad ? 1 : 0);
