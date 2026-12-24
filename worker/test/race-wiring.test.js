// What the game asks of the field and of the radio while it races.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { AIRaceManager, buildLocalFallbackGrid } from "../public/js/ai-race.js";
import { ENGINEER_PRIORITY, RaceEngineerDirector } from "../public/js/race-engineer.js";
import { TEAM_LIVERIES } from "../public/js/liveries.js";
import { SEASON_KEY, SEASON_ROUNDS, Season } from "../public/js/season.js";
import { parseTrack } from "../public/js/track.js";

const bytes = readFileSync(new URL("../../assets/tracks/dev4/track.bin", import.meta.url));
const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));

describe("the field", () => {
  it("is built one car at a time, each of another team, never the player's", () => {
    const M = new AIRaceManager(track), made = [];
    M.ensureFleetPool = (profiles, n) => {
      expect(n).toBe(1);
      const id = profiles[0].id ?? profiles[0].teamId;
      made.push(id);
      M._meshPool.set(id, { id });
    };
    let mesh, n = 0;
    while ((mesh = M.addFleetCar()) && n++ < 40) expect(mesh.id).toBe(made.at(-1));
    expect(mesh).toBeNull();
    expect(made).toHaveLength(TEAM_LIVERIES.length - 1);
    expect(new Set(made).size).toBe(made.length);
    expect(made).not.toContain(M.playerTeam.id);
  });

  it("tells the sound where all seven others are, the nearest first", () => {
    const M = new AIRaceManager(track), set = { laps: 3, gridSize: 8, skillMode: "club", level: 45, placementMode: "choose", chosenSlot: 8, seed: 2 };
    const { playerPose } = M.setupRace(buildLocalFallbackGrid(set), set);
    const { nearestAudio: nearest } = M.syncVisuals(1 / 60, playerPose.pos, [0, 0, 0, 1], [0, 0, 0], 0);
    expect(nearest).toHaveLength(7);
    for (const [i, r] of nearest.entries()) {
      const c = M.cars.find((x) => x.profile.id === r.id);
      expect(Math.hypot(r.x - c.pos[0], r.z - c.pos[2])).toBeLessThan(1e-6);
      expect(Math.abs(r.y - c.pos[1])).toBeLessThan(1);
      if (i) expect(r.dist).toBeGreaterThanOrEqual(nearest[i - 1].dist);
    }
    expect(nearest.at(-1).dist).toBeGreaterThan(40); // the old list ended after six cars
  });
});

describe("the radio", () => {
  const speak = async (accept) => {
    const played = vi.fn((_, o) => { setTimeout(o.onEnded, 1); return true; });
    const audio = { ctx: { currentTime: 1, decodeAudioData: async () => ({ duration: 0.8 }) }, playRadioVoiceBuffer: played, stopRadioVoice() {}, playRadioClick() {}, setRadioDuck() {}, playRadioChime() {} };
    const voice = new Uint8Array(256).fill(0x77), fetchImpl = vi.fn(async () => new Response(voice, { status: 200, headers: { "x-tts-provider": "test", "content-type": "audio/mpeg" } }));
    const E = new RaceEngineerDirector({ onRadio() {}, audio, enabled: true, voiceEnabled: true, fetchImpl });
    E.setVoiceClips({ has: () => true, play: () => false, accept });
    E.speakCue("Car left.", ENGINEER_PRIORITY.SPOTTER);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 40));
    return { played, E };
  };

  it("does not say that a car is there when the voice comes too late", async () => {
    const late = await speak(() => false);
    expect(late.played).not.toHaveBeenCalled();
    expect(late.E._speaking).toBe(false); // the line is free again
    expect((await speak(() => true)).played).toHaveBeenCalledTimes(1);
  });
});

describe("rivals who were hurt", () => {
  const race = (S, hurt = {}) => S.record({ period: 700, circuit: "x", rows: ["player", ...S.field()].map((id, i) => ({ id, isPlayer: i === 0, pos: i + 1, gridSlot: i, bestLapMs: 90_000 + i, retired: Boolean(hurt[id]), hurt: hurt[id] ?? 0 })) });
  const book = () => { const kept = new Map(); return { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), kept }; };

  it("miss three races, or the rest of the season", () => {
    const storage = book(), S = new Season({ storage, playerTeamId: "valenza" }), [a, b, c] = S.field();
    race(S, { [a]: 3, [b]: 4, [c]: 2 });
    expect(new Season({ storage }).absent().sort()).toEqual([a, b].sort()); // also after the page was closed
    for (let i = 0; i < 2; i++) race(S);
    expect(S.absent()).toContain(a);
    race(S);
    expect(S.absent()).toEqual([b]);
    S.record({ period: 700 + SEASON_ROUNDS, circuit: "y", rows: [{ id: "player", isPlayer: true, pos: 1, gridSlot: 0, bestLapMs: 1 }, { id: a, pos: 2, gridSlot: 1, bestLapMs: 2 }] });
    expect(S.absent()).toEqual([]); // a new season
  });

  it("reads a season that was saved before anybody could be hurt", () => {
    const storage = book();
    storage.setItem(SEASON_KEY, JSON.stringify({ v: 1, n: 2, start: null, field: [], rounds: [], duels: {}, goals: 0, old: [{ n: 1, place: 3, points: 50, champion: "You" }] }));
    const S = new Season({ storage });
    expect(S.absent()).toEqual([]);
    expect(S.view().old).toHaveLength(1);
  });

  it("are replaced by others, so the grid stays full", () => {
    const set = { laps: 3, gridSize: 8, skillMode: "club", level: 45, placementMode: "choose", chosenSlot: 8, seed: 2 };
    const away = buildLocalFallbackGrid(set).rivals.slice(0, 2).map((r) => r.id), M = new AIRaceManager(track);
    const settings = { ...set, out: away };
    M.setupRace(buildLocalFallbackGrid(settings), settings);
    expect(M.cars).toHaveLength(7);
    for (const c of M.cars) expect(away).not.toContain(c.profile.id);
  });
});
