// The published car table and archived reference probe must keep their
// original track bytes. For a neutral launch, move 100 m away from the
// curvature filter at the end of the bend. The TRK1 v2 trailer stores
// spawn index, yaw, reserved value and zero props. See docs/COMBINED-INPUTS.md.
import assert from "node:assert/strict";
import { flatOval } from "./car_table.mjs";

export function straightOval(length = 9000) {
  assert(Number.isFinite(length) && length >= 3000);
  const data = flatOval(length, 500, 1600);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  assert.equal(view.getUint16(4, true), 2);
  assert.equal(view.getUint32(data.length - 4, true), 0);
  assert.equal(view.getUint32(data.length - 16, true), 10);
  view.setUint32(data.length - 16, 50, true);
  return data;
}
