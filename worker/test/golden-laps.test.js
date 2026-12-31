// Old tracks stay bit for bit (docs/DRIVING-NEXT.md section 14, package 0): the committed
// kernel replays the stored runs of the kernel before track version 3 to the same state,
// and drives each of their circuits the same when the file is marked version 3 without features.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const tool = fileURLToPath(new URL("../../tools/golden-laps.mjs", import.meta.url));
const check = (...more) => execFileSync(process.execPath, [tool, "check", "--wasm", "assets/practice/ar01.wasm", ...more],
  { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

describe("stored runs of the old kernel", () => {
  it("replay to the same state, every 400 ticks", () => {
    expect(check()).toMatch(/^21 of 21 stored runs replay to the same state \(/m);
  }, 180_000);
  it("and again on version 3 tracks with every feature off", () => {
    expect(check("--as-v3")).toMatch(/^21 of 21 stored runs replay to the same state as version 3/m);
  }, 180_000);
});
