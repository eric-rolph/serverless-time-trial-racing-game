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
export const FEATURE_CONTROLS = 1, FEATURE_SURFACE = 2, FEATURE_CAR2 = 4, FEATURE_TYRE2 = 8, FEATURE_RELIEF = 16;

/** Path of the version 2 file of a circuit. One that has gone over to version 3 since keeps its old file among the fixtures. */
export function version2(name) {
  const kept = join(ROOT, "tools/fixtures/tracks", name, "track.bin");
  return existsSync(kept) ? kept : join(ROOT, "assets/tracks", name, "track.bin");
}

/** The stored chunks of a circuit, as they follow its version 2 bytes. */
export const surfaceChunk = (name) => new Uint8Array(gunzipSync(readFileSync(join(ROOT, "tools/fixtures/surface", `${name}.srf1.gz`))));

/**
 * The chunks without what the living road added to the SRF1 chunk (trackgen/surface_map.py, strip_relief): the two level
 * bytes of every station zero, rumble kerbs flat and sausages plain teeth again, no single things. What is left is, byte
 * for byte, the map of a circuit without the relief bit, which the kernel would otherwise refuse.
 */
export function withoutRelief(chunks) {
  const dv = new DataView(chunks.buffer, chunks.byteOffset, chunks.byteLength);
  for (let o = 0; o + 16 <= chunks.length; o += 8 + dv.getUint32(o + 4, true)) {
    if (dv.getUint32(o, true) !== 0x31465253) continue;
    const length = dv.getUint32(o + 4, true), body = o + 8, stations = dv.getUint32(body + 16, true), things = dv.getUint32(body + 20, true);
    const out = new Uint8Array(chunks.length - 16 * things), view = new DataView(out.buffer);
    out.set(chunks.subarray(0, body + length - 16 * things));
    out.set(chunks.subarray(body + length), body + length - 16 * things);
    view.setUint32(o + 4, length - 16 * things, true);
    view.setUint32(body + 20, 0, true);
    for (let i = 0, at = body + 40; i < stations; i++) {
      const bands = out[at];
      out[at + 10] = out[at + 11] = 0;
      for (let k = 0; k < bands; k++) {
        const b = at + 12 + 4 * k;
        if (out[b + 2] === 6 && out[b + 3] >= 2) out[b + 3] -= 2; // kerb: rumble (2) was flat (0), sausage (3) was teeth (1)
      }
      at += 12 + 4 * bands;
    }
    return out;
  }
  return chunks;
}

/** The version 2 bytes as version 3 with that chunk behind them, carrying these feature bits. Without the relief bit the
 *  living road is taken out of the map. */
export function v3Twin(v2, chunk, features = FEATURE_SURFACE) {
  if (!(features & FEATURE_RELIEF)) chunk = withoutRelief(chunk);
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
