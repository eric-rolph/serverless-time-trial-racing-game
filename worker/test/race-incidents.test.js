import { describe, expect, it } from "vitest";
import { LocalRaceRecorder, raceTime } from "../public/js/race-incidents.js";
import { RaceReplayRecorder } from "../public/js/replay.js";

const player = { pos: [0, 0.41, 0], quat: [0, 0, 0, 1], gear: 5, rpm: 6700, speed: 55, flags: 32 };
const cars = Array.from({ length: 8 }, (_, i) => ({
  id: "r" + i, code: "R" + i, pos: [i, 0, -15 * i], v: 55 - i, yaw: i, gear: i, brake: i / 8,
  compound: i % 2 ? "S" : "H", wSpin: 0.1 * i, damage: i * 0.05, wreck: i === 7 ? 3 : 0,
}));
const ruling = (timeSec, who = "player", seconds = 5) => ({
  who, timeSec, seconds, lap: 1, name: who.toUpperCase(), text: seconds ? "Contact penalty" : "Limits warning",
});
const newRace = () => {
  const tape = new LocalRaceRecorder();
  tape.reset();
  return tape;
};
function pose(tape, time) {
  const pool = RaceReplayRecorder.createSamplePool();
  const n = tape.sampleAt(time, pool);
  return pool.slice(0, n);
}
function drive(tape, from, until) {
  for (let i = Math.round(30 * from); i <= Math.round(30 * until); i++) {
    const t = i / 30;
    player.pos[0] = 55 * t;
    player.steer = Math.sin(t);
    player.flags = i % 4 === 0 ? 34 : 32;
    cars[0].pos[2] = -3 * t;
    cars[0].yaw = t * 0.1;
    tape.recordFrame(t, player, cars);
  }
}

describe("solo incident clips", () => {
  it("keeps all nine poses and absolute times across a split copy and several ring wraps", () => {
    const tape = newRace(), d = ruling(122);
    drive(tape, 0, 116);
    tape.contact(116, 1, "R1", 11);
    drive(tape, 116, 122);
    tape.decision(d, cars);
    drive(tape, 122, 127);
    const times = [114, 116.031, 119.997, 120, 122.023, 126];
    const before = times.map(t => pose(tape, t));
    drive(tape, 127, 540);
    expect(tape.getFrameCount()).toBe(3600);
    expect(tape.getStartTime()).toBeGreaterThan(420);
    const [impact, decision] = tape.results([d], cars);
    expect(impact.kind).toBe("contact");
    expect(decision.focus).toBe(-1);
    const clip = decision.clip;
    expect(clip.startTime).toBe(114);
    expect(clip.endTime).toBe(126);
    expect(clip.recording.getFrameCount()).toBe(361);
    expect(before[0]).toHaveLength(9);
    expect(times.map(t => pose(clip.recording, t))).toEqual(before);
    expect(pose(clip.recording, 116)).toEqual(pose(impact.clip.recording, 116));
  });

  it("bounds memory, prioritizes penalties, deduplicates impacts and reuses every buffer", () => {
    const tape = newRace();
    const buffers = () => tape._slots.flatMap(({ recording: r }) => [r._times, r._counts, r._buf]);
    const initial = buffers();
    expect(initial.reduce((n, buf) => n + buf.byteLength, 0)).toBe(1_703_520);
    const ds = [];
    for (let i = 1; i <= 24; i++) {
      drive(tape, 15 * (i - 1), 15 * i);
      const d = ruling(15 * i, "r4", 0);
      ds.push(d);
      tape.decision(d, cars);
    }
    const penalty = ruling(375);
    drive(tape, 360, 375);
    tape.decision(penalty, cars);
    drive(tape, 375, 390);
    for (let i = 0; i < 12; i++) tape.contact(390 + i * 0.1, 4, "R2", 5 + i);
    drive(tape, 390, 410);
    tape.retirement(410, 4, "R5", 5, true);
    drive(tape, 410, 570);
    const rows = tape.results([...ds, penalty], cars);
    expect(rows).toHaveLength(27);
    expect(rows.filter(r => r.clip)).toHaveLength(8);
    expect(rows.filter(r => r.kind === "contact")).toHaveLength(1);
    expect(rows.find(r => r.at === 375).clip).toBeTruthy();
    expect(rows.at(-1)).toMatchObject({ focus: 5, description: "R5 · Engine failure" });
    expect(rows.at(-1).clip).toBeTruthy();
    expect(rows.find(r => r.at === 360).clip).toBeNull();
    tape.reset();
    expect(tape.results([], cars)).toEqual([]);
    expect(tape.results([penalty], cars)[0].clip).toBeNull();
    expect(buffers().every((b, i) => b === initial[i])).toBe(true);
  });

  it("clamps to lights out and the flag and accepts coincident rulings", () => {
    const tape = newRace(), ds = [ruling(0), ruling(19.9, "r3"), ruling(20), ruling(20.4)];
    tape.decision(ds[0], cars);
    drive(tape, 1 / 30, 20);
    for (const d of ds.slice(1)) tape.decision(d, cars);
    const [start, rival, finish, missing] = tape.results(ds, cars);
    expect(start.clip.startTime).toBeCloseTo(1 / 30);
    expect(start.clip.endTime).toBe(4);
    expect(rival.focus).toBe(3);
    expect(rival.clip.endTime).toBe(20);
    expect(finish.clip.startTime).toBe(12);
    expect(finish.clip.endTime).toBe(20);
    expect(missing.clip).toBeNull();
    expect(raceTime(121.9)).toBe("2:01");
  });

  it("serves recent decisions from the tail, then forgets them on clock rollback", () => {
    const tape = newRace(), early = ruling(15), late = ruling(170, "r5", 0);
    drive(tape, 0, 15);
    tape.decision(early, cars);
    drive(tape, 15, 180);
    const rows = tape.results([early, late], cars);
    expect(rows[0].clip.recording).not.toBe(tape);
    expect(rows[1].clip.recording).toBe(tape);
    drive(tape, 0, 2);
    expect(tape.results([early, late], cars).every(r => !r.clip)).toBe(true);
  });

  it("archives a hard player barrier impact once, ignoring debris, furniture and light touches", () => {
    const tape = new LocalRaceRecorder();
    drive(tape, 0, 30);
    tape.impact(5, 1, { colliderKind: -1, approachSpeed: 12, flags: 1 });
    tape.impact(10, 1, { colliderKind: 2, approachSpeed: 18, flags: 16 });
    tape.impact(15, 1, { colliderKind: 6, approachSpeed: 19, flags: 0 });
    tape.impact(20, 1, { colliderKind: 0, approachSpeed: 1, flags: 0 });
    tape.impact(30, 1, { colliderKind: 1, approachSpeed: 16, flags: 0 });
    tape.impact(30.1, 1, { colliderKind: 2, approachSpeed: 12, flags: 0 });
    drive(tape, 30, 210);
    const rows = tape.results([], cars);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ at: 30, kind: "barrier", focus: -1, clip: { startTime: 22, endTime: 34 } });
  });
});

describe("the road of a race replay", () => {
  /** A road whose every spot says how late it is, over `hours` of racing, with a contact now and then. */
  function race(seconds, contacts = []) {
    const tape = newRace(), road = new Uint8Array(131072);
    tape.roadPicture = road;
    const left = contacts.slice();
    for (let t = 0; t <= seconds; t += 0.25) {
      road.fill(Math.round(200 * t / seconds));
      tape.recordFrame(t, player, cars);
      if (left[0] <= t) tape.contact(left.shift(), 1, "R1", 11);
    }
    return { tape, road };
  }
  it("shows each moment as it was, in the rolling tail and in old clips, and little memory for two hours", () => {
    const contacts = Array.from({ length: 30 }, (_, i) => 60 + 200 * i), { tape, road } = race(7200, contacts);
    // 4 frames a second: the ring holds 900 s here, so the tail is longer than in the game
    expect(tape.roadTape.size).toBeLessThan(tape.getDuration() / 4 + 8 * 6 + 3); // and one on each side
    const out = new Uint8Array(road.length), at = (t) => { expect(tape.roadTape.show(t, out, { at: 7200, picture: road })).toBe(true); return out[77]; };
    for (const t of [52, 60, 64, 260, 7200 - 100, 7200 - 3, 7200]) expect(Math.abs(at(t) - 200 * t / 7200), `${t} s`).toBeLessThanOrEqual(1);
    const own = tape.roadTape._pictures.length + tape.roadTape._spare.length;
    expect(own * road.length).toBeLessThan(40e6);
    tape.reset();
    expect(tape.roadTape.size).toBe(0);
    expect(tape.roadTape.show(5, out)).toBe(false);
  });
  it("keeps about ten megabytes in a full race at the game's own frame rate", () => {
    const tape = newRace(), road = new Uint8Array(131072);
    tape.roadPicture = road;
    for (let i = 0; i < 30 * 1800; i++) { // half an hour: after two minutes nothing grows but the eight clips
      tape.recordFrame(i / 30, player, null);
      if (i % 3000 === 2999) tape.contact(i / 30, 1, "R1", 11);
    }
    const all = tape.roadTape._pictures.length + tape.roadTape._spare.length;
    expect(all).toBeLessThanOrEqual(85);
    expect(all * road.length).toBeLessThan(11.5e6);
  });
});
