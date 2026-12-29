import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { parseTrack } from "../public/js/track.js";
import { RaceEngineerDirector, StrategyAdvisor, readRaceGaps } from "../public/js/race-engineer.js";
import { RadioRecordings } from "../public/js/radio-recordings.js";

const player = (pos, gapSec) => ({ id: "player", isPlayer: true, pos, gapSec });
const car = (id, code, gapSec) => ({ id, code, gapSec });
const first = car("a", "ONE", 0);
const next = car("b", "TWO", 1);
const fourth = car("d", "FOR", 3.8);

describe("live gap replies", () => {
  it("takes intervals from the live field without retaining its pooled rows", () => {
    const bytes = readFileSync(new URL("../../assets/tracks/dev4/track.bin", import.meta.url));
    const race = new AIRaceManager(parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
    const setup = { laps: 3, gridSize: 8, skillMode: "club", level: 45, placementMode: "choose", chosenSlot: 3, seed: 2 };
    race.setupRace(buildLocalFallbackGrid(setup), setup);
    race.goGreen();
    const rows = race.getStandings();
    const pos = rows.findIndex(r => r.isPlayer);
    expect(pos).toBe(2);
    const gaps = readRaceGaps(rows);
    expect(gaps).toMatchObject({ playerPos: 3, aheadId: rows[1].id, behindId: rows[3].id,
      gapAheadSec: rows[2].gapSec - rows[1].gapSec, gapBehindSec: rows[3].gapSec - rows[2].gapSec });
    const answer = new StrategyAdvisor().formatGapQuery(gaps);
    expect(answer).toContain(rows[1].code);
    expect(answer).not.toContain("first");
    rows[1].id = "new";
    expect(gaps.aheadId).not.toBe("new");
  });

  it("reports only the measured interval when P3 lacks the gap ahead", () => {
    const e = new RaceEngineerDirector({ enabled: true, voiceEnabled: false });
    const result = e.query("gap", { playerPos: 3, gapAheadSec: Infinity, gapBehindSec: .8 }, 10);
    expect(result.message).toBe("P4 is 0.8 behind.");
    expect(new RadioRecordings().select(result, "full")).toBeNull();
    expect(e.query("gaps", { gapAheadSec: -1, gapBehindSec: .4 }, 16).message).toBe("Car behind, 0.4 seconds.");
  });

  it("keeps the requested rear reading beyond the warning range, including in text only", () => {
    const e = new RaceEngineerDirector({ enabled: true, voiceEnabled: false });
    const rows = [first, player(2, 5.6), car("d", "FOR", 12.1)];
    const out = readRaceGaps(rows);
    const answer = e.query("gap", out, 5);
    expect(answer.message).toBe("ONE is 5.6 ahead. FOR is 6.5 behind.");
    expect(answer.words).toEqual(["gap_front", "n5", "unit_pt", "n6", "gap_rear", "n6", "unit_pt", "n5", "unit_s"]
      .map(id => "v_timing_" + id));
    rows[2].retired = true;
    const next = e.query("gap", readRaceGaps(rows, out), 6);
    expect(next.message).toBe("ONE is 5.6 ahead.");
    expect(next.words).not.toContain("v_timing_gap_rear");
  });

  it("does not turn missing timing into a lead, a clear track or an old gap", () => {
    const e = new RaceEngineerDirector({ enabled: true, voiceEnabled: false });
    e.update(1, { inRace: true, playerPos: 1, behindCode: "OLD", gapBehindSec: .8 });
    e.recordLapGap(1, 1, 2);
    expect(e.query("gap", null, 5).message).toContain("You're first, 0.8 ahead of OLD.");
    expect(e.query("gap", { playerPos: 0, gapAheadSec: Infinity, gapBehindSec: Infinity }, 10).message).toBe("No live gap available.");
    expect(e.query("gap", { playerPos: 1 }, 15).message).toBe("You're first. No live gap available.");
    expect(e.query("gap", { deltaSec: -.21 }, 20).message).toContain("0.21 faster");
    e.update(24, { inRace: false, playerPos: 1, gapBehindSec: 3 });
    expect(e.query("gap", null, 30).message).toBe("No live gap available.");
    expect(e.query("gap", { inRace: false, playerPos: 1, gapAheadSec: .5, drsEligible: true }, 35).message).toBe("No live gap available.");
  });

  it("reads current rows for first, midfield and last and clears each side independently", () => {
    const s = new StrategyAdvisor(), out = {};
    const reply = rows => s.formatGapQuery(readRaceGaps(rows, out));
    expect(reply([player(1, 0), next])).toBe("You're first, 1.0 ahead of TWO.");
    expect(reply([first, next, player(3, 3), fourth])).toBe("TWO is 2.0 ahead. FOR is 0.8 behind.");
    expect(reply([first, { ...next, gapSec: null }, player(3, 3), fourth])).toBe("FOR is 0.8 behind.");
    expect(reply([first, next, player(3, 3), { ...fourth, retired: true }])).toBe("TWO is 2.0 ahead.");
    expect(reply([first, player(2, .5)])).toBe("ONE is 0.5 ahead.");
    expect(reply([first, player(2, 0)])).toBe("ONE is 0.0 ahead.");
    for (const rows of [null, [], [first], [{ ...player(1, 0), retired: true }, next]]) {
      expect(reply(rows)).toBe("No live gap available.");
      expect(out).toMatchObject({ playerPos: 0, aheadCode: "", behindCode: "", aheadId: null, behindId: null });
    }
  });

  it("uses the current opponent ID even across a same-code pass between lap samples", () => {
    const e = new RaceEngineerDirector({ enabled: true, voiceEnabled: false });
    e.recordLapGap(1, 2.4, 1.4, "a", "d");
    e.recordLapGap(2, 1.9, 1.2, "a", "d");
    const timing = { playerPos: 2, gapAheadSec: 1.8, aheadCode: "ONE", gapBehindSec: 1.2, behindCode: "FOR" };
    const ask = (aheadId, behindId, t) => e.query("gap", { ...timing, aheadId, behindId }, t).message;
    expect(ask("a", "d", 5)).toContain("gain 0.5 a lap");
    expect(ask("c", "d", 10)).toBe("ONE is 1.8 ahead. FOR is 1.2 behind and 0.2 a lap quicker.");
    expect(ask("a", "b", 15)).toBe("ONE is 1.8 ahead, you gain 0.5 a lap. FOR is 1.2 behind.");
    const changed = e.recordLapGap(3, 1.3, .9, "c", "b");
    expect(changed).toMatchObject({ samplesAhead: 1, samplesBehind: 1 });
    expect(ask("c", "b", 20)).toBe("ONE is 1.8 ahead. FOR is 1.2 behind.");
    e.recordLapGap(4, 1.5, .8, "c", "b");
    expect(ask("c", "b", 25)).toContain("pulls away by 0.2 a lap");
  });

  it("does not transfer a former runner-up's pace to the next car behind the leader", () => {
    const s = new StrategyAdvisor();
    s.recordLapGap(1, NaN, 2.5, null, "b");
    s.recordLapGap(2, NaN, 2.2, null, "b");
    expect(s.formatGapQuery(readRaceGaps([player(1, 0), next]))).toContain("TWO is 0.3 a lap quicker");
    expect(s.formatGapQuery(readRaceGaps([player(1, 0), fourth]))).toBe("You're first, 3.8 ahead of FOR.");
    expect(s.formatGapQuery(readRaceGaps([player(1, 0)]))).toBe("You're first. No live gap available.");
  });
});
