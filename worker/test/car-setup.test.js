import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FLAG, Sim } from "../public/js/sim.js";
import { buildLapLog } from "../public/js/lap.js";
import { STOCK } from "../public/js/car-setup.js";
import { guideLap } from "../public/js/guide-lap.js";
import { packLog, unpackLog } from "../public/js/lap-store.js";
import { PaceBook } from "../public/js/pace.js";
import { parseTrack, fnv1a64 } from "../public/js/track.js";
import { parseLapLog } from "../src/protocol";
import { replayLap } from "../src/replay";
import { improve } from "../../tools/setup-rsi.mjs";
import { flatOval } from "../../tools/car_table.mjs";

const bytes = path => Uint8Array.from(readFileSync(new URL("../../assets/" + path, import.meta.url)));
const module = new WebAssembly.Module(bytes("practice/ar01.wasm"));
const track = parseTrack(bytes("tracks/club/track.bin").buffer);
const setup = { wing: 2, bias: -2, gearing: 1 };
const log = s => buildLapLog(track.bytes, [{ steer: 4, throttle: 300, brake: 0, flags: 0 }], 19n, 1, s);

describe("car setup", () => {
  it("keeps v1 compatible and preserves all four signed v2 setup bytes in packed laps", async () => {
    for (const s of [undefined, STOCK, setup, { wing: -3, bias: 4, gearing: -3 }]) {
      const raw = log(s);
      const copy = await unpackLog(await packLog(raw));
      expect(copy).toEqual(raw);
      expect(parseLapLog(copy)).toMatchObject({ version: s ? 2 : 1, setup: s, finalStateHash: 19n, claimedLapTicks: 1 });
    }
    for (const [i, n] of [[0, -4], [1, 5], [2, 4], [3, 1]]) {
      const raw = log(setup);
      raw[28 + i] = n;
      expect(() => parseLapLog(raw)).toThrow(/setup/);
    }
    expect(() => log({ ...setup, bias: 1.5 })).toThrow();
    expect(() => parseLapLog(log(setup).subarray(0, 40))).toThrow();
  });

  it("applies all three adjustments, locks after tick zero and restores stock on reset", async () => {
    const sim = await Sim.instantiate(module);
    sim.loadTrack(flatOval());
    const run = s => {
      sim.reset();
      if (s) sim.setSetup(s);
      for (let i = 0; i < 2000; i++) sim.step(0, i < 1900 ? 65535 : 0, i < 1900 ? 0 : 32000, i === 1200 ? FLAG.SHIFT_UP : 0);
      return sim.stateHash();
    };
    expect(() => sim.setSetup({ ...setup, wing: -4 })).toThrow();
    const stock = run(null);
    expect(() => sim.setSetup(setup)).toThrow();
    for (const field of Object.keys(STOCK)) expect(run({ ...STOCK, [field]: 2 })).not.toBe(stock);
    expect(run(null)).toBe(stock);
  });

  it("replays the identical custom lap in ghosts and the referee, rejecting a different setup", async () => {
    const sim = await Sim.instantiate(module);
    const raw = await guideLap(sim, track, { setup, background: true });
    const book = new PaceBook("", track.bytes.buffer);
    const ghost = await book.replay(raw, fnv1a64(track.bytes), { module, background: true, tape: false });
    expect(ghost.setup).toEqual(setup);
    expect(ghost.finalHash).toBe(sim.stateHash());
    expect(replayLap(module, track.bytes, parseLapLog(raw), raw)).toMatchObject({ ok: true, stateHash: ghost.finalHash });
    raw[raw.length - 16] = 0;
    expect(replayLap(module, track.bytes, parseLapLog(raw), raw).ok).toBe(false);
  });
});

describe("offline setup search", () => {
  it("starts each search at its verified winner, skips invalid laps and never repeats a setup", async () => {
    const checked = [], seen = new Set();
    const result = await improve(async s => {
      const key = JSON.stringify(s);
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      if (s.wing) return { error: "off circuit" };
      if (s.bias) return { ticks: -1 };
      return { ticks: 100 + Math.abs(s.gearing + 2) };
    }, async run => { checked.push(run.setup.gearing); });
    expect(checked).toEqual([0, -1, -2]);
    expect(result.recommended.setup).toEqual({ ...STOCK, gearing: -2 });
    expect(result.attempts).toHaveLength(seen.size);
    expect(seen.size).toBeLessThanOrEqual(19);
  });

  it("stops on a tie and refuses an invalid starting point or unreproducible winner", async () => {
    const ok = async () => {};
    expect((await improve(() => ({ ticks: 90 }), ok)).decisions).toHaveLength(0);
    await expect(improve(() => ({ ticks: NaN }), ok)).rejects.toThrow("stock lap");
    await expect(improve(s => ({ ticks: 90 - s.wing }), async run => {
      if (run.setup.wing) throw Error("replay mismatch");
    })).rejects.toThrow("replay mismatch");
  });
});
