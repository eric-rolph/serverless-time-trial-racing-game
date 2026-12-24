import { get } from "./loader.js";

// Some files travel packed with gzip, because the edge packs text on its way but not models or old circuits.

/** The bytes as they were before packing. Bytes that are not packed, or that somebody on the way has unpacked, stay as they are. */
export async function unpacked(bytes) {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}

/** Fetch a file that may be packed, as an ArrayBuffer. */
export async function fetchPacked(url, options) {
  const response = await get(url, options);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return (await unpacked(new Uint8Array(await response.arrayBuffer()))).buffer;
}
