// The circuit that is live now, the car and the tyre of 2026, and the referee: a whole lap driven in the game's own
// simulation has to come out the same, to the last bit, when the server's code drives it again.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CAR, useCar } from "../public/js/car-data.js";
import { guideLap } from "../public/js/guide-lap.js";
import { Sim } from "../public/js/sim.js";
import { parseTrack } from "../public/js/track.js";
import { parseLapLog } from "../src/protocol.ts";
import { replayLap, resetReplayCache } from "../src/replay.ts";

const kernel = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
const bytes = Uint8Array.from(readFileSync(new URL("../../assets/tracks/rot-916939/track.bin", import.meta.url)));
const track = parseTrack(bytes.buffer);
track.bytes ??= bytes;

describe("a ranked lap on a circuit of track version 3", () => {
  it("is driven with the car of 2026 and accepted by the referee; a changed one is not", async () => {
    useCar(0);
    const sim = await Sim.instantiate(kernel), log = await guideLap(sim, track, { background: true });
    expect(sim.features()).toBe(95); // with the life of the tyre, at real rates in a ranked lap, and the living road
    expect(CAR.zeroTo100).toBeLessThan(2.6); // the simulation put the new car into the tables
    resetReplayCache();
    const said = parseLapLog(log), result = replayLap(kernel, bytes, said, log);
    expect(result).toMatchObject({ ok: true, lapTicks: said.claimedLapTicks });
    const forged = Uint8Array.from(log), at = said.ticksByteOffset + 8 * 9000 + 2;
    forged[at] ^= 0x40; // a little more throttle for one tick
    expect(replayLap(kernel, bytes, parseLapLog(forged), forged).ok).toBe(false);
  }, 60_000);
});
