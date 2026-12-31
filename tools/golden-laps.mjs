#!/usr/bin/env node
// Twenty-one stored runs that every kernel must replay to the same state
// (docs/DRIVING-NEXT.md §14, package 0). They hold what "old tracks stay bit
// for bit" means: gp, club and four rotation circuits, dry and wet, on the
// guide's line, over the kerbs and well off it, with grass, props, setups, the wing
// and the battery.
//
//   node tools/golden-laps.mjs check  [--wasm file] [--only gp]     (the built kernel, else the committed one)
//   node tools/golden-laps.mjs record --wasm <reference kernel>
//
//   node tools/golden-laps.mjs check --as-v3    each circuit marked TRK1 version 3 with every feature
//                                               bit off: it must drive as its version 2 self
//
// check:  replays each run tick by tick and compares, every 400 ticks and at
//         the end, the state hash and a second hash over values the state
//         hash does not cover (battery, tyre and brake temperatures, loads,
//         engine speed, gear, harvest). Exit 0 when every run agrees.
// record: drives the runs again and rewrites tools/fixtures/golden-laps/.
//         Only for a kernel whose behaviour on old tracks is meant to be the
//         reference: the files in the repository were recorded with the
//         kernel of sha256 d26622ba…, the one live on 29 December 2026 (assets/practice/ar01.wasm at commit db4c2d4).
//
// The inputs are stored, not driven again at check time, so a later change
// to the guide driver cannot move the reference.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { version2 } from "./v3-twin.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DIR = join(ROOT, "tools/fixtures/golden-laps");
const EVERY = 400;
const args = process.argv.slice(2);
const mode = args[0];
const opt = name => { const i = args.indexOf(`--${name}`); return i < 0 ? null : args[i + 1]; };

const TRACKS = ["gp", "club", "rot-916936", "rot-916937", "rot-916938", "rot-916939"];

// ------------------------------------------------------------------ kernel
export function kernel(wasmPath) {
  const module = new WebAssembly.Module(readFileSync(wasmPath));
  const imports = {};
  for (const im of WebAssembly.Module.imports(module)) {
    if (im.kind === "function") (imports[im.module] ??= {})[im.name] = () => 0;
  }
  const e = new WebAssembly.Instance(module, imports).exports;
  e._initialize?.();
  return e;
}

const fnv = (h, bytes) => {
  for (const b of bytes) h = ((h ^ BigInt(b)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return h;
};
const hex = v => v.toString(16).padStart(16, "0");

/** What the state hash leaves out, as raw float bits. */
function sideHash(e) {
  const f = new Float32Array(24);
  let n = 0;
  f[n++] = e.sim_energy(); f[n++] = e.sim_rpm(); f[n++] = e.sim_gear(); f[n++] = e.sim_harvested();
  for (let w = 0; w < 4; w++) {
    f[n++] = e.sim_tire_temp(w); f[n++] = e.sim_tire_core(w); f[n++] = e.sim_brake_temp(w);
    f[n++] = e.sim_tire_load(w); f[n++] = e.sim_tire_wear(w);
  }
  return fnv(0xcbf29ce484222325n, new Uint8Array(f.buffer));
}

/** Load, set the session and step the stored inputs. Returns the hashes. */
export function run(e, trackBytes, packed, run, inputs, { replay = false } = {}) {
  const put = bytes => {
    const ptr = e.sim_alloc(Math.max(4, bytes.length));
    if (!ptr) throw new Error("sim_alloc failed");
    new Uint8Array(e.memory.buffer, ptr, bytes.length).set(bytes);
    return ptr;
  };
  if (e.sim_load_track(put(trackBytes), trackBytes.length) !== 0) throw new Error("track load failed");
  e.sim_set_wetness(run.wet ? 1 : 0);
  if (run.compound !== undefined) e.sim_set_compound(run.compound);
  if (run.wear) e.sim_set_wear(run.wear);
  if (packed.length && e.sim_register_colliders(put(packed), packed.length / 48) < 0) throw new Error("colliders refused");
  e.sim_reset();
  if (run.setup && e.sim_set_setup(run.setup.wing, run.setup.bias, run.setup.gearing) !== 1) throw new Error("setup refused");
  const dv = new DataView(inputs.buffer, inputs.byteOffset, inputs.byteLength);
  const n = inputs.length / 8, hashes = [], sides = [];
  if (replay) {
    // The referee's way: one call. Returns the milliseconds it took.
    const ptr = put(inputs), t0 = performance.now();
    const status = e.sim_replay(ptr, n) >>> 0;
    return { ms: performance.now() - t0, status, hash: hex((BigInt(e.sim_state_hash_hi() >>> 0) << 32n) | BigInt(e.sim_state_hash_lo() >>> 0)) };
  }
  let seen = 0;
  const mark = () => {
    hashes.push(hex((BigInt(e.sim_state_hash_hi() >>> 0) << 32n) | BigInt(e.sim_state_hash_lo() >>> 0)));
    sides.push(hex(sideHash(e)));
  };
  for (let i = 0; i < n; i++) {
    const o = 8 * i;
    seen |= e.sim_step(dv.getInt16(o, true), dv.getUint16(o + 2, true), dv.getUint16(o + 4, true), dv.getUint16(o + 6, true));
    if ((i + 1) % EVERY === 0) mark();
  }
  if (n % EVERY !== 0) mark();
  return { hashes, sides, status: seen >>> 0, lapTicks: e.sim_lap_time_ticks() };
}

// Tick records compress three times better column by column, as differences,
// low bytes apart from high bytes.
function pack(inputs) {
  const n = inputs.length / 8, dv = new DataView(inputs.buffer, inputs.byteOffset, inputs.byteLength), out = new Uint8Array(8 * n);
  for (let c = 0; c < 4; c++) {
    for (let i = 0, prev = 0; i < n; i++) {
      const v = dv.getUint16(8 * i + 2 * c, true), d = (v - prev) & 0xffff;
      out[2 * c * n + i] = d & 255; out[(2 * c + 1) * n + i] = d >> 8; prev = v;
    }
  }
  return gzipSync(out, { level: 9 }).toString("base64");
}
export function unpack(text) {
  const raw = new Uint8Array(gunzipSync(Buffer.from(text, "base64"))), n = raw.length / 8;
  const out = new Uint8Array(8 * n), dv = new DataView(out.buffer);
  for (let c = 0; c < 4; c++) {
    for (let i = 0, v = 0; i < n; i++) {
      v = (v + raw[2 * c * n + i] + 256 * raw[(2 * c + 1) * n + i]) & 0xffff;
      dv.setUint16(8 * i + 2 * c, v, true);
    }
  }
  return out;
}

// --------------------------------------------------------------- recording
async function record(wasmPath) {
  const { guideLap } = await import("../worker/public/js/guide-lap.js");
  const { Sim, STATUS } = await import("../worker/public/js/sim.js");
  const { parseTrack } = await import("../worker/public/js/track.js");
  const { buildWorldColliders, packWorldColliders } = await import("../worker/public/js/world-colliders.js");
  const module = new WebAssembly.Module(readFileSync(wasmPath));
  const kernelSha = createHash("sha256").update(readFileSync(wasmPath)).digest("hex");
  mkdirSync(DIR, { recursive: true });

  /** The guide's own lap as raw tick records. `forgiving` drives on through track limits. */
  const guide = async (track, colliders, o) => {
    const sim = await Sim.instantiate(module);
    const step = sim.step, kept = [];
    sim.step = (s, t, b, f) => {
      kept.push(s, t, b, f);
      const status = step.call(sim, s, t, b, f);
      return o.forgiving ? (status & ~(STATUS.OFF_TRACK | STATUS.LAP_INVALID | STATUS.LIMITS)) >>> 0 : status;
    };
    try { await guideLap(sim, track, { background: true, colliders, ...o }); } catch { /* an unfinished run is a run too */ }
    const out = new Uint8Array(kept.length * 2), dv = new DataView(out.buffer);
    for (let i = 0; i < kept.length; i += 4) {
      dv.setInt16(2 * i, kept[i], true); dv.setUint16(2 * i + 2, kept[i + 1], true);
      dv.setUint16(2 * i + 4, kept[i + 2], true); dv.setUint16(2 * i + 6, kept[i + 3], true);
    }
    return out.subarray(0, Math.min(out.length, 8 * 72000));
  };
  /** The same pedals with a wandering wheel: over kerbs, grass and into whatever stands there. */
  const rough = (inputs, seed) => {
    const out = inputs.slice(), dv = new DataView(out.buffer);
    for (let i = 0; i < out.length / 8; i++) {
      const wander = 2600 * Math.sin(i / (70 + 9 * seed)) + 1500 * Math.sin(i / 613 + seed) + (seed % 2 ? 900 : -900);
      dv.setInt16(8 * i, Math.max(-32767, Math.min(32767, dv.getInt16(8 * i, true) + Math.round(wander))), true);
      let flags = dv.getUint16(8 * i + 6, true) | 0x10;                 // the battery, wherever it can
      if (i % 4000 > 3960) flags |= 0x1;                                 // a dab of handbrake every ten seconds
      dv.setUint16(8 * i + 6, flags, true);
    }
    return out;
  };

  const runs = [];
  for (const [k, name] of TRACKS.entries()) {
    const path = `assets/tracks/${name}/track.bin`;
    const bytes = new Uint8Array(readFileSync(version2(name)));
    const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    track.bytes ??= bytes;
    const colliders = buildWorldColliders(track);
    const dry = await guide(track, colliders, {});
    runs.push({ name: `${name}-dry`, track: path, wet: false, inputs: dry });
    runs.push({ name: `${name}-wet`, track: path, wet: true, inputs: await guide(track, colliders, { wet: true }) });
    const setup = { wing: [2, -3, 1, 3, -1, 0][k], bias: [-3, 4, 2, -4, 1, 3][k], gearing: [1, -2, 3, 0, -3, 2][k] };
    runs.push({ name: `${name}-rough`, track: path, wet: false, setup, inputs: rough(dry, k + 1) });
    if (name === "rot-916939") {
      // The guide is told of a wider road, so that its line ends 0.3 m inside
      // the real edge and the outer wheels run over the kerbs.
      const wide = { ...track, width: Array.from(track.width, w => 2 * ((w / 2 - 0.3) / 0.55 + 1.55)) };
      runs.push({ name: `${name}-kerbs`, track: path, wet: false, inputs: await guide(wide, colliders, { forgiving: true }) });
    }
    if (name === "gp") {
      runs.push({ name: "gp-quick", track: path, wet: false, inputs: await guide(track, colliders, { lateral: 9.6, braking: 11, forgiving: true }) });
      runs.push({ name: "gp-rough-wet-soft-wear", track: path, wet: true, compound: 0, wear: 2, setup: { wing: -3, bias: 0, gearing: -1 }, inputs: rough(dry, 7) });
    }
  }
  const e = kernel(wasmPath);
  for (const r of runs) {
    const trackBytes = new Uint8Array(readFileSync(version2(r.track.split("/").at(-2))));
    const track = parseTrack(trackBytes.buffer.slice(trackBytes.byteOffset, trackBytes.byteOffset + trackBytes.byteLength));
    const packed = packWorldColliders(buildWorldColliders(track));
    const got = run(e, trackBytes, packed, r, r.inputs);
    const file = {
      name: r.name, track: r.track, trackHash: hex(fnv(0xcbf29ce484222325n, trackBytes)), kernel: kernelSha,
      wet: r.wet, compound: r.compound, wear: r.wear, setup: r.setup ?? null,
      ticks: r.inputs.length / 8, status: got.status, lapTicks: got.lapTicks,
      colliders: packed.length / 48, collidersSha: createHash("sha256").update(packed).digest("hex"),
      hashes: got.hashes, sides: got.sides,
      inputs: pack(r.inputs),
    };
    if (unpack(file.inputs).some((v, i) => v !== r.inputs[i])) throw new Error("the stored inputs do not read back");
    writeFileSync(join(DIR, `${r.name}.json`), JSON.stringify(file) + "\n");
    console.log(`${r.name}: ${file.ticks} ticks, status 0x${got.status.toString(16)}, lap ${got.lapTicks}`);
  }
  console.log(`${runs.length} runs recorded with kernel ${kernelSha.slice(0, 8)}`);
}

// ---------------------------------------------------------------- checking
/** The same circuit as TRK1 version 3 with an SRF1 chunk and no feature (docs/CONTRACTS.md section 8). */
function version3(v2) {
  const out = new Uint8Array(v2.length + 16), dv = new DataView(out.buffer);
  out.set(v2);
  dv.setUint16(4, 3, true);
  dv.setUint32(v2.length, 0x31465253, true);
  dv.setUint32(v2.length + 4, 8, true);
  dv.setUint16(v2.length + 8, 1, true);
  return out;
}

async function check(wasmPath, only, asV3 = false) {
  const { parseTrack } = await import("../worker/public/js/track.js");
  const { buildWorldColliders, packWorldColliders } = await import("../worker/public/js/world-colliders.js");
  const e = kernel(wasmPath);
  const files = readdirSync(DIR).filter(f => f.endsWith(".json") && (!only || f.includes(only))).sort();
  let bad = 0, ticks = 0;
  for (const f of files) {
    const r = JSON.parse(readFileSync(join(DIR, f), "utf8"));
    const trackBytes = new Uint8Array(readFileSync(version2(r.track.split("/").at(-2))));
    if (hex(fnv(0xcbf29ce484222325n, trackBytes)) !== r.trackHash) { console.log(`${r.name}: the track file has changed`); ++bad; continue; }
    const track = parseTrack(trackBytes.buffer.slice(trackBytes.byteOffset, trackBytes.byteOffset + trackBytes.byteLength));
    const packed = packWorldColliders(buildWorldColliders(track));
    if (createHash("sha256").update(packed).digest("hex") !== r.collidersSha) {
      console.log(`${r.name}: the world's colliders have changed (the client's layout, not the kernel)`); ++bad; continue;
    }
    const got = run(e, asV3 ? version3(trackBytes) : trackBytes, packed, r, unpack(r.inputs));
    ticks += r.ticks;
    const at = got.hashes.findIndex((h, i) => h !== r.hashes[i]), side = got.sides.findIndex((h, i) => h !== r.sides[i]);
    if (at < 0 && side < 0 && got.status === r.status && got.lapTicks === r.lapTicks && got.hashes.length === r.hashes.length) continue;
    ++bad;
    console.log(`${r.name}: differs` + (at >= 0 ? `, state hash from tick ${Math.min(r.ticks, (at + 1) * EVERY)}` : "") +
      (side >= 0 ? `, other values from tick ${Math.min(r.ticks, (side + 1) * EVERY)}` : "") +
      (got.status !== r.status ? `, status 0x${got.status.toString(16)} was 0x${r.status.toString(16)}` : "") +
      (got.lapTicks !== r.lapTicks ? `, lap ${got.lapTicks} was ${r.lapTicks}` : ""));
  }
  console.log(`${files.length - bad} of ${files.length} stored runs replay to the same state${asV3 ? " as version 3 tracks without features" : ""} (${ticks} ticks, compared every ${EVERY})`);
  return bad === 0 && files.length > 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (mode === "record" && !opt("wasm")) { console.error("record needs --wasm: name the kernel that is the reference"); process.exit(2); }
  const wasm = resolve(ROOT, opt("wasm") ?? (existsSync(join(ROOT, "physics/out/sim.wasm")) ? "physics/out/sim.wasm" : "assets/practice/ar01.wasm"));
  if (!existsSync(wasm)) { console.error(`no kernel at ${wasm}`); process.exit(2); }
  if (mode === "record") await record(wasm);
  else if (mode === "check") process.exit((await check(wasm, opt("only"), args.includes("--as-v3"))) ? 0 : 1);
  else { console.error("usage: node tools/golden-laps.mjs check|record [--wasm file] [--only name]"); process.exit(2); }
}
