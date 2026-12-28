import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildLapLog } from "../worker/public/js/lap.js";
import { STOCK } from "../worker/public/js/car-setup.js";
import { fnv1a64 } from "../worker/public/js/track.js";
import { corpus, readCommands, selectLaps, verifyTrack } from "./stock-ar01.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");

test("the eight named cases resolve to 12 unique dry, wet and mixed controls", () => {
  assert.deepEqual(Object.keys(corpus.cases), ["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8"]);
  assert.deepEqual(selectLaps().sort(), Object.keys(corpus.laps).sort());
  assert.equal(selectLaps().length, 12);
  assert.deepEqual(selectLaps(["C7", "C7"]), ["rot-916936-wet", "rot-916936-dry"]);
  assert.deepEqual(selectLaps(["C6"]), ["club-mixed", "club-dry", "club-wet"]);
  assert.equal(corpus.cases.C8.stage, "solo controls only");
  assert.throws(() => selectLaps(["C0"]), /Unknown case/);
  assert.throws(() => selectLaps([]), /case required/);
});

test("all packaged track bytes, seeds and original recipes agree with the manifest", () => {
  let checked = 0;
  for (const [name, ref] of Object.entries(corpus.layouts)) {
    assert.match(ref.generatorTree, /^[0-9a-f]{40}$/);
    if (ref.external) {
      assert.equal(name, "street-916942-v2");
      assert.equal(ref.variant, 2);
      continue;
    }
    const data = readFileSync(new URL(`../assets/tracks/${name}/track.bin`, import.meta.url));
    verifyTrack(data, ref);
    assert.throws(() => verifyTrack(data, { ...ref, seed: ref.seed + 1 }), /seed/);
    data[data.length - 1] ^= 1;
    assert.throws(() => verifyTrack(data, ref), /track bytes/);
    checked++;
  }
  assert.equal(checked, 6);
  assert.equal(corpus.layouts["rot-916936"].variant, 1);
  assert.equal(corpus.layouts["rot-916938"].variant, 1);
});

test("the log reader rejects a foreign track, altered command or stock detent before replay", () => {
  const bytes = new Uint8Array([1, 4, 7, 9]);
  const inputs = [{ steer: -3000, throttle: 8000, brake: 0, flags: 2 }];
  const state = 0x0123456789abcdefn;
  const log = Buffer.from(buildLapLog(bytes, inputs, state, inputs.length, STOCK));
  const ref = { ticks: 1, finalHash: state.toString(16).padStart(16, "0"), commandsSha256: sha(log.subarray(20, 28)) };
  const hash = fnv1a64(bytes).toString(16).padStart(16, "0");
  assert.deepEqual(readCommands(log, ref, hash), log.subarray(20, 28));
  for (const [offset, message] of [[0, /STLG/], [4, /version/], [6, /rate/], [8, /track hash/],
    [16, /tick count/], [20, /commands/], [28, /stock/], [31, /stock/], [32, /final hash/], [40, /lap ticks/]]) {
    const changed = Buffer.from(log);
    changed[offset] ^= 1;
    assert.throws(() => readCommands(changed, ref, hash), message);
  }
  assert.throws(() => readCommands(log.subarray(0, -1), ref, hash), /length/);
});
