// A race lasts longer than the longest lap that counts. Races once stood still after three minutes, because the page kept
// every input of the whole race in the storage of one lap.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { LapInputs } from "../public/js/lap.js";
import { PRACTICE_TICKS } from "../public/js/pace.js";
import { parseTrack } from "../public/js/track.js";

const bytes = Uint8Array.from(readFileSync(new URL("../../assets/tracks/week-902651/track.bin", import.meta.url)));
const track = parseTrack(bytes.buffer);

describe("long races", () => {
  it("runs ten laps with eight cars to the flag, far past the limit of a lap", () => {
    const race = new AIRaceManager(track, {}), settings = { gridSize: 8, laps: 10, skillMode: "club", placementMode: "choose", chosenSlot: 8, seed: 7 };
    race.setupRace(buildLocalFallbackGrid({ ...settings, wet: false }), settings, { wet: false, playerBestMs: 0 });
    race.goGreen();
    // The player's car stands beside the road and never finishes
    const i = race.geom.S >> 1, [x, y, z] = track.center[i];
    const you = { pos: [x + race.geom.sideX[i] * 300, y, z + race.geom.sideZ[i] * 300], linVel: [0, 0, 0], quat: [0, 0, 0, 1] };
    const inputs = new LapInputs(PRACTICE_TICKS), command = { steer: 1, throttle: 2, brake: 3, flags: 0 };
    const done = () => race.cars.every((c) => c.finished || c.retired);
    while (!done() && inputs.length < 400 * 60 * 40) {
      race.stepPhysics(1 / 400, null, you, false, 0);
      inputs.push(command);
    }
    expect(done()).toBe(true);
    expect(race.cars.filter((c) => c.finished).length).toBeGreaterThanOrEqual(5);
    expect(inputs.length).toBeGreaterThan(PRACTICE_TICKS * 2);
    expect(inputs.bytes.length).toBe(PRACTICE_TICKS * 8);
    for (const c of race.cars) expect(Number.isFinite(c.totalDist)).toBe(true);
  }, 120_000);
});
