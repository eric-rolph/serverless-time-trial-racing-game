// Transform the first helmet mesh into the local frame used by car.js.
// These probes read the shipped asset independently of the runtime fit.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export function helmetMesh() {
  const glb = readFileSync(new URL("../worker/public/models/f1_helmet.glb", import.meta.url));
  const length = glb.readUInt32LE(12);
  const doc = JSON.parse(glb.subarray(20, 20 + length));
  const part = doc.meshes[0].primitives[0];
  function read(index, Type, size) {
    const a = doc.accessors[index], view = doc.bufferViews[a.bufferView];
    assert.equal(a.componentType, Type === Float32Array ? 5126 : 5123);
    assert(!view.byteStride || view.byteStride === size * Type.BYTES_PER_ELEMENT);
    const offset = length + 28 + (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
    return new Type(glb.buffer, glb.byteOffset + offset, a.count * size);
  }
  const p = read(part.attributes.POSITION, Float32Array, 3), ix = read(part.indices, Uint16Array, 1);
  const c = Math.cos(.05), s = Math.sin(.05), scale = 1.06;
  const center = [0, .024 + c * .02 * scale, .004 + s * .02 * scale];
  const positions = new Float64Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    positions[i] = scale * p[i];
    positions[i + 1] = .024 + scale * (c * p[i + 1] - s * p[i + 2]);
    positions[i + 2] = .004 + scale * (s * p[i + 1] + c * p[i + 2]);
  }
  return { positions, indices: ix, center };
}
