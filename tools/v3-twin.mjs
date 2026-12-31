// A stored circuit as track version 3 with its surface map (docs/CONTRACTS.md §8).
//
// tools/fixtures/surface/<name>.srf1.gz holds the chunks that trackgen/surface_map.py writes behind the bytes of
// assets/tracks/<name>/track.bin: the SRF1 chunk, and in front of it a TRX1 chunk with the landscape where the
// version 2 file had none (trackgen/test_surface_map.py fails when the generator no longer writes exactly these bytes). So the tools and tests of the game can drive a version 3 circuit without running the generator.
//
//   node tools/v3-twin.mjs <name> <out.bin> [--controls] [--car2]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const STORED = ["club", "gp", "rot-916936", "rot-916937", "rot-916938", "rot-916939"];
export const FEATURE_CONTROLS = 1, FEATURE_SURFACE = 2, FEATURE_CAR2 = 4;

/** Path of the version 2 file of a circuit. One that has gone over to version 3 since keeps its old file among the fixtures. */
export function version2(name) {
  const kept = join(ROOT, "tools/fixtures/tracks", name, "track.bin");
  return existsSync(kept) ? kept : join(ROOT, "assets/tracks", name, "track.bin");
}

/** The stored chunks of a circuit, as they follow its version 2 bytes. */
export const surfaceChunk = (name) => new Uint8Array(gunzipSync(readFileSync(join(ROOT, "tools/fixtures/surface", `${name}.srf1.gz`))));

/** The version 2 bytes as version 3 with that chunk behind them, carrying these feature bits. */
export function v3Twin(v2, chunk, features = FEATURE_SURFACE) {
  const out = new Uint8Array(v2.length + chunk.length), dv = new DataView(out.buffer);
  out.set(v2);
  out.set(chunk, v2.length);
  if (dv.getUint16(4, true) !== 2) throw new Error("a twin is made of a version 2 file");
  dv.setUint16(4, 3, true);
  // The feature bits stand in the header of the SRF1 chunk, wherever in the list it is.
  for (let o = v2.length; o + 16 <= out.length; o += 8 + dv.getUint32(o + 4, true)) {
    if (dv.getUint32(o, true) === 0x31465253) { dv.setUint32(o + 12, features, true); return out; }
  }
  throw new Error("no surface chunk");
}

/** The stored circuit of that name as version 3. */
export const storedTwin = (name, features = FEATURE_SURFACE) =>
  v3Twin(new Uint8Array(readFileSync(version2(name))), surfaceChunk(name), features);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [name, out, ...flags] = process.argv.slice(2);
  if (!STORED.includes(name) || !out) { console.error(`usage: node tools/v3-twin.mjs <${STORED.join("|")}> <out.bin> [--controls] [--car2]`); process.exit(2); }
  const bytes = storedTwin(name, FEATURE_SURFACE | (flags.includes("--controls") ? FEATURE_CONTROLS : 0) | (flags.includes("--car2") ? FEATURE_CAR2 : 0));
  writeFileSync(out, bytes);
  console.log(`${name} as version 3: ${bytes.length} bytes -> ${out}`);
}
