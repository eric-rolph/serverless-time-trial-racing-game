import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AIRaceManager } from "../public/js/ai-race.js";
import { parseTrack } from "../public/js/track.js";
import { Group } from "../public/vendor/three.module.js";

function grid(wet = false) {
  const b = readFileSync(new URL("../../assets/tracks/rot-916938/track.bin", import.meta.url));
  const track = parseTrack(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const race = new AIRaceManager(track);
  race.setWet(wet);
  const { playerPose } = race.setupRace(null, {
    gridSize: 8, placementMode: "choose", chosenSlot: 8, skillMode: "club", seed: 19366,
  }, { wet });
  const { pos, yaw, sampleIdx } = playerPose;
  const player = { pos, linVel: [0, 0, 0], quat: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)] };
  return { race, player, track, sampleIdx };
}

describe("race track projection", () => {
  it("uses one road sample set for the visible suspension and shadow, keeping pit and wreck poses independent", () => {
    const { race, player } = grid(), c = race.cars.at(-1);
    const mesh = c.mesh = new Group(), road = {};
    let samples = 0, contact, wheelPose;
    mesh.userData.setWheelPose = (...args) => { wheelPose = args; };
    const draw = () => {
      samples = 0;
      wheelPose = null;
      race.syncVisuals(1/60, player.pos, player.quat, player.linVel, 0, 0, c.pos, null, null, null, false, (i, body) => {
        if (race.cars[i] !== c) return;
        samples++;
        contact = body;
        return road;
      });
      expect(samples).toBe(1);
    };
    draw();
    const resting = mesh.quaternion.clone(), before = Array.from(c.pos);
    c.pitch = .042;
    c.roll = .055;
    draw();
    expect(contact).toBe(mesh);
    expect(wheelPose[7]).toBe(road);
    const lean = resting.angleTo(mesh.quaternion);
    expect(lean).toBeGreaterThan(.01);
    expect(lean).toBeLessThan(.04);
    expect([c.pitch, c.roll, ...c.pos]).toEqual([.042, .055, ...before]);
    c.pitPhase = "pitting";
    draw();
    expect(wheelPose[7]).toBeNull();
    c.pitPhase = "track";
    c.retired = true;
    draw();
    expect(wheelPose[7]).toBeNull();
    c.wreck = 3;
    draw();
    expect(contact).toBeNull();
    expect(wheelPose).toBeNull();
    expect(mesh.visible).toBe(false);
  });

  it.each([false, true])("keeps P8 on its own grid mark through the lights and the first live ticks (wet %s)", wet => {
    const { race, player, track, sampleIdx } = grid(wet);
    const c = track.center[sampleIdx], t = track.tangent[sampleIdx];
    const mark = race.geom.cumS[sampleIdx] - race.geom.totalLen
      + (player.pos[0] - c[0]) * t[0] + (player.pos[2] - c[2]) * t[2];
    for (const hz of [24, 60, 120, 30]) {
      race.stepPhysics(1 / hz, null, player, false, 5);
      expect(race.playerHintIdx).toBe(sampleIdx);
    }
    race.goGreen();
    for (let i = 0; i < 12; i++) {
      race.stepPhysics(1 / 400, null, player);
      expect(race.playerHintIdx).toBe(sampleIdx);
      const rows = race.getStandings(), me = rows[7], ahead = rows[6];
      expect(me.isPlayer).toBe(true);
      expect(me.totalDist).toBeCloseTo(mark, 8);
      // Same signed interval consumed by the timing tower and engineer.
      expect(me.gapSec - ahead.gapSec).toBeCloseTo(race.getRelativeTimeSec(ahead.totalDist, mark), 9);
    }
  });

  it("finds both ends of the local window, wraps both ways and reacquires after a distant reset", () => {
    const { race, player, track, sampleIdx } = grid();
    expect(sampleIdx).toBe(track.S - 24);
    for (const i of [0, sampleIdx, track.S - 1, 0, 1, track.S - 1, 164, 165, 164]) {
      player.pos = track.center[i];
      race.stepPhysics(1 / 60, null, player, false, 5);
      expect(race.playerHintIdx).toBe(i);
    }
  });

  it("stays on the current route when another branch crosses directly overhead", () => {
    const { race, player, track, sampleIdx } = grid();
    // A synthetic overpass with an exact horizontal match away from this local branch.
    const [x, y, z] = player.pos;
    track.center[300] = [x, y + 8, z];
    for (let i = 0; i < 8; i++) {
      race.stepPhysics(1 / 60, null, player, false, 5);
      expect(race.playerHintIdx).toBe(sampleIdx);
    }
  });

  it("keeps a parked rescue vehicle stationary on a tight curve and measures its next move", () => {
    const { race, track } = grid();
    const place = i => {
      const [x, , z] = track.center[i];
      race.setObstacles([{ active: true, x, z, halfL: 3, halfW: 1.1 }], .1);
      // Read the obstacle actually seen by the rivals. No projection state is supplied.
      const seen = race._obstacles[0];
      expect(seen.s).toBeCloseTo(race.geom.cumS[i], 8);
      expect(seen.lat).toBeCloseTo(0, 8);
      return seen.v;
    };
    for (let n = 0; n < 16; n++) expect(place(164)).toBe(0);
    expect(place(165)).toBeCloseTo((race.geom.cumS[165] - race.geom.cumS[164]) / .1, 8);
    expect(place(165)).toBe(0);
  });
});
