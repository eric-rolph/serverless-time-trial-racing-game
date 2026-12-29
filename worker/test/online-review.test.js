import { afterEach, describe, expect, it, vi } from "vitest";
import { clearReview, compareReviews, importReview, loadReview, OnlineTape, replayReview, saveReview } from "../public/js/online-review.js";
import { OnlineWorld } from "../public/js/online-world.js";
import { THREE_LAP_REVISION } from "../public/js/online-format.js";
import { RaceReplayRecorder } from "../public/js/replay.js";
import { fnv1a64 } from "../public/js/world-colliders.js";
import { readFileSync } from "node:fs";
import { alternate, club, create, go, park, pilot } from "./online-club.js";

const event = "club-physics-w3";
const retire = { ...park, brake: 0, flags: 32 };
const file = log => new Blob([JSON.stringify(log)]);
const packed = bytes => ({ inputs: btoa(bytes), checksum: fnv1a64(Uint8Array.from(bytes, c => c.charCodeAt(0))).toString(16) });
const start = world => ({ world, seat: 1, event, delay: 75, rtt: 18.4, stalls: 2, worstWait: 51.7 });
const duel = async revision => new OnlineWorld((await create()).sims, club, revision);
const mixed = async revision => new OnlineWorld([...(await create()).sims, ...(await create()).sims], club, revision);
// Same requests and formats at 801 ticks on 909118c, before the thermal
// change. Even if the caller supplies the same test event string, a replay
// must reject checkpoints or a final state from a different simulation.
const prior = JSON.parse(readFileSync(new URL("./fixtures/club-checkpoints-9fce52b4.json", import.meta.url)));
async function rejectOtherKernel(log, makeWorld) {
  const old = prior[log.v];
  expect(log.checksum).toBe(old.checksum);
  for (const data of [{ checks: old.checks, stamp: old.stamp }, { stamp: old.stamp }]) {
    const other = await importReview(file({ ...log, ...data }), event);
    await expect(replayReview(other, await makeWorld(log.v))).rejects.toThrow(/does not match/);
  }
}

function drive(tape, count, pair) {
  const w = tape.world;
  for (let i = 0; i < count && !w.result; ++i) {
    if (!(w.tick % 10)) tape.record(pair);
    w.step(pair);
  }
}

describe("private online review", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("rebuilds a full Club finish from the two control streams and seeks to either car", async () => {
    const world = await create(), race = start(world), tape = new OnlineTape(race);
    const drivers = world.sims.map((s, i) => pilot(club, s, i * 1100));
    const grid = world.states.map(s => [...s.pos]);
    let marked;
    while (!world.result) {
      if (world.tick === 400) {
        marked = world.states.map(s => [...s.pos]);
        expect(tape.mark()).toBe(true);
        expect(tape.mark()).toBe(false);
      }
      drive(tape, 10, drivers.map((driver, i) => driver(world.states[i])));
    }
    const log = tape.finish({ ...race, phase: "done", result: world.result });
    expect(log).toMatchObject({ cars: 2, tick: world.tick, reason: "Finish", winner: 0, delay: 75, rtt: 18, stalls: 2, worstWait: 52 });
    expect(log.incidents).toContainEqual({ tick: 400, kind: "Marked", seats: [1] });
    expect(log.checks.length).toBe(Math.floor((world.tick - 1) / 400));
    expect(atob(log.inputs).length).toBe(Math.ceil(world.tick / 10) * 16);
    const review = await replayReview(await importReview(file(log), event), await create());
    expect(review.inputsAt(0)[1]).toEqual(park);
    const pool = RaceReplayRecorder.createSamplePool(2);
    expect(review.sampleAt(review.getEndTime(), pool)).toBe(2);
    expect(pool.map(c => c.pos)).toEqual(world.states.map(s => s.pos));
    review.sampleAt(1, pool);
    expect(pool.map(c => c.pos)).toEqual(marked);
    review.sampleAt(review.getStartTime(), pool);
    for (let i = 0; i < 2; ++i) grid[i].forEach((v, j) => expect(pool[i].pos[j]).toBeCloseTo(v, 3));
    expect(world.stamp()).toBe(log.stamp);
  });

  it("replays the original Caldanche race format check and rejects incompatible kernels/revisions", async () => {
    const raw = readFileSync(new URL("./fixtures/club-race-v1.json", import.meta.url));
    const old = await importReview(new Blob([raw]), "76254e5178f0a52f-9089b4f6971adab3-w3");
    const sims = [...(await create(alternate)).sims, ...(await create(alternate)).sims];
    const next = new OnlineWorld(sims, alternate);
    await expect(replayReview(old, next)).rejects.toThrow(/revision/);
    const current = next.stamp();
    const original = new OnlineWorld(sims, alternate, old.v);
    expect(current).not.toEqual(original.stamp());
    // club-race-v1.json was recorded on pre-28610c69 physics (linear brakes,
    // older heave/ARB/road constants); the upgraded kernel must reject mismatch.
    await expect(replayReview(old, original)).rejects.toThrow(/match/);
    await expect(importReview(file({ ...old, incidents: [{ tick: 731, kind: "Contact", seats: [0, 1], closingKmh: 14 }] }), old.event)).rejects.toThrow();
    expect(() => new OnlineWorld(sims, alternate, 57)).toThrow(/revision/);
    await expect(importReview(file({ ...old, v: 57 }), old.event)).rejects.toThrow(/revision/);
  }, 45000);

  it("regenerates an unmodified revision 2 checkpoint on the current kernel", async () => {
    const race = start(await mixed(2)), tape = new OnlineTape(race);
    drive(tape, 801, [go, park]);
    const log = tape.finish({ ...race, phase: "void" });
    expect(log.stamp).toBe("2:801/219c35aca4898cab/ca9070c6d154a5e3/2b85fd89c3705dea/fb360e87861ccfaf/0/0/0/0/0/0/1/1/1/1/-5u.0.-25n.18hy.0.o/3h.0.r.17u0.j.0//");
    expect(log.checksum).toBe("e242bb33dccd0305");
    const playback = await replayReview(await importReview(file(log), event), await mixed(2));
    await rejectOtherKernel(log, mixed);
    expect(playback.inputsAt(801)).toEqual([go, park]);
    expect(playback.pedalsAt(801)).toBeNull();
    const original = atob(log.inputs);
    await expect(importReview(file({ ...log, ...packed(original.slice(0, 6) + "\x40" + original.slice(7)) }), event)).rejects.toThrow();
  });

  it("preserves the one-lap revision 3 checksum, stamp and file shape on the current kernel", async () => {
    const race = start(await mixed(3)), tape = new OnlineTape(race);
    drive(tape, 801, [go, park]);
    const log = tape.finish({ ...race, phase: "void" });
    expect(log.v).toBe(3);
    expect(log).not.toHaveProperty("laps");
    expect(log.checksum).toBe("e242bb33dccd0305");
    expect(log.stamp).toBe("3:801/ieep5vo8p7zf/32w8x445sg9ur/nts73hv1fjl6/3tj0b3arp0l2n/1c7piqgu1zhet/0/0/0/0/0/0/1/1/1/1/-5u.0.-25n.18hy.0.o/3h.0.r.17u0.j.0//");
    const playback = await replayReview(await importReview(file(log), event), await mixed(3));
    await rejectOtherKernel(log, mixed);
    expect(playback.inputsAt(801)).toEqual([go, park]);
    await expect(importReview(file({ ...log, laps: 3 }), event)).rejects.toThrow();
    await expect(importReview(new Blob([file(log), " ".repeat(192 * 1024)]), event)).rejects.toThrow(/192/);
  });

  it("reads revision 4 three-lap pedal requests and stamps on the current kernel", async () => {
    const race = start(await duel(4)), tape = new OnlineTape(race);
    const pair = [{ ...go, steer: 17, flags: 192 }, park];
    drive(tape, 801, pair);
    const log = tape.finish(race);
    expect(log).toMatchObject({
      v: 4, laps: 3, checksum: "26c7d90b1140bb3c",
      stamp: "4:801/2p14dpn5oztsq/3eppometkwxck/104btadnylkj5/0/1.0/1.0//",
    });
    expect(atob(log.inputs)).toBe("\x11\x00\xff\xff\x00\x00\xc0\x00\x00\x00\x00\xff\xff\x00".repeat(81));
    // Exercise the larger-file header guard without simulating another nine minutes.
    const legacy = await importReview(new Blob([file(log), " ".repeat(192 * 1024)]), event);
    const playback = await replayReview(legacy, await duel(4));
    await rejectOtherKernel(log, duel);
    expect(playback.inputsAt(801)).toEqual(pair);
    expect(playback.drivingAt(801)).toEqual({ requested: pair, applied: playback.pedalsAt(801) });
    await expect(importReview(file({ ...log, laps: undefined }), event)).rejects.toThrow();
    await expect(importReview(file({ ...log, v: 6 }), event)).rejects.toThrow();
    await expect(replayReview(legacy, await duel(6))).rejects.toThrow(/revision/);
  });

  it.each([5, 6])("preserves both assisted requests and every applied steer in revision %i", async revision => {
    const world = await duel(revision), race = start(world), tape = new OnlineTape(race);
    const straight = [{ ...go, flags: 0x1c0 }, { ...go, flags: 0x2c0 }];
    drive(tape, 800, straight);
    const turn = [{ ...straight[0], steer: 0x1234 }, { ...straight[1], steer: -0x2345 }];
    const actual = [];
    for (let i = 0; i < 10; ++i) {
      drive(tape, 1, turn);
      actual.push(world.inputs.map(q => q.steer));
    }
    expect(actual[0][0]).toBeGreaterThan(0);
    expect(actual[0][1]).toBeLessThan(0);
    expect(actual[0]).not.toEqual(actual[9]);
    const log = tape.finish(race);
    expect(log.v).toBe(revision);
    if (revision === 6) expect(log.laps).toBe(3);
    else expect(log).not.toHaveProperty("laps");
    const bytes = atob(log.inputs);
    expect(bytes.length).toBe(81 * 16);
    expect(bytes.slice(-16)).toBe("\x34\x12\xff\xff\x00\x00\xc0\x01\xbb\xdc\xff\xff\x00\x00\xc0\x02");
    const review = await replayReview(await importReview(file(log), event), await duel(revision));
    expect(review.inputsAt(800)).toEqual(straight);
    const pool = RaceReplayRecorder.createSamplePool(2);
    for (const tick of [810, 801, 805, 802, 810]) {
      const { requested, steering } = review.drivingAt(tick);
      expect(requested).toEqual(turn);
      expect([...steering]).toEqual(actual[tick - 801]);
      review.sampleAt(tick / 400, pool);
      expect(review.motion.map(m => Math.round(m.steer * 32767))).toEqual(actual[tick - 801]);
    }
    for (const seat of [0, 1]) {
      const i = 80 * 16 + seat * 8 + 7;
      const changed = packed(bytes.slice(0, i) + String.fromCharCode(2 - seat) + bytes.slice(i + 1));
      expect(compareReviews(log, { ...log, seat: 0, ...changed })).toEqual({ kind: "input", seat, tick: 801 });
      await expect(importReview(file({ ...log, inputs: changed.inputs }), event)).rejects.toThrow(/checksum/);
    }
  });

  it.each([5, 6])("rejects invalid command widths, versions and steering flags in revision %i", async revision => {
    const race = start(await duel(revision)), tape = new OnlineTape(race);
    drive(tape, 1, [go, park]);
    const log = tape.finish(race), bytes = atob(log.inputs);
    for (const invalid of [bytes.slice(0, 14), bytes.slice(0, 15), bytes + "\x00"])
      await expect(importReview(file({ ...log, ...packed(invalid) }), event)).rejects.toThrow();
    await expect(importReview(file({ ...log, v: revision - 2 }), event)).rejects.toThrow();
    for (const seat of [0, 1]) {
      for (const flags of [0x300, 0x400, 0x8000, 0x101, 0x220]) {
        const i = seat * 8 + 6;
        const changed = bytes.slice(0, i) + String.fromCharCode(flags & 255, flags >> 8) + bytes.slice(i + 2);
        await expect(importReview(file({ ...log, ...packed(changed) }), event)).rejects.toThrow();
      }
    }
  });

  it("recovers requested and applied pedals at exact ticks without expanding the input file", async () => {
    const world = await create(), race = start(world), tape = new OnlineTape(race);
    const gas = Object.freeze({ ...go, flags: 192 }), brake = Object.freeze({ ...park, flags: 192 });
    drive(tape, 1, [gas, park]);
    const first = world.inputs[0].throttle;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(gas.throttle);
    expect(world.inputs[0].flags).toBe(0);
    drive(tape, 599, [gas, park]);
    drive(tape, 1, [brake, park]);
    const pressure = world.inputs[0].brake;
    expect(pressure).toBeGreaterThan(0);
    expect(pressure).toBeLessThan(brake.brake);
    drive(tape, 199, [brake, park]);
    const log = tape.finish({ ...race, phase: "void" });
    expect(atob(log.inputs).length).toBe(80 * 16);
    const playback = await replayReview(await importReview(file(log), event), await create());
    const pool = RaceReplayRecorder.createSamplePool(2);
    for (const tick of [601, 1, 600, 0, 601]) {
      playback.sampleAt(tick / 400, pool);
      const m = playback.motion[0];
      expect(m.brake * 65535).toBeCloseTo(tick === 601 ? pressure : 0);
      if (tick === 1) expect(m.throttle * 65535).toBeCloseTo(first);
      if (tick === 600) expect(m.throttle).toBeGreaterThan(0);
    }
    expect(playback.drivingAt(0).requested[0]).toEqual({ steer: 0, brake: 0, throttle: 0 });
    expect(playback.drivingAt(601).applied[1]).toBe(pressure);
    expect(playback.inputsAt(601)[0]).toEqual(brake);
    expect(playback.pedalsAt(601)[1]).toBe(pressure);
    expect(playback.inputsAt(600)[0]).toEqual(gas);
    expect(playback.pedalsAt(600)[1]).toBe(0);
    expect(playback.pedalsAt(1)[0]).toBe(first);
    expect(playback.pedalsAt(0)).toBeNull();
    expect(playback.pedalsAt(601)[1]).toBe(pressure);
  });

  it("reconstructs the four-car grid and a retirement exactly on a checkpoint", async () => {
    const race = start(await mixed()), tape = new OnlineTape(race);
    drive(tape, 10, [park, park]);
    drive(tape, 790, [go, park]);
    tape.record([go, retire]);
    const log = tape.finish({ ...race, phase: "done", result: { winner: 0, reason: "Retirement" } });
    expect(log.checks).toHaveLength(2);
    expect(log.tick).toBe(800);
    expect(log.cars).toBe(4);
    expect(log.v).toBe(5);
    await expect(replayReview(log, await create())).rejects.toThrow(/matching grid/);
    const replay = await replayReview(log, await mixed());
    const cars = RaceReplayRecorder.createSamplePool(4);
    expect(replay.sampleAt(2, cars)).toBe(4);
    expect(cars.map(c => c.pos)).toEqual(race.world.states.map(s => s.pos));
    // Recreate all 16 tyres from the original controls. No wheel poses
    // are taken from the file, even after a rewind.
    replay.sampleAt(.1, cars);
    replay.sampleAt(2, cars);
    for (let i = 0; i < 4; ++i) {
      const m = replay.motion[i];
      expect(m.steer).toBeCloseTo(race.world.inputs[i].steer / 32767);
      for (const [j, w] of m.wheels.entries()) {
        const actual = race.world.states[i].wheels[j];
        expect(w.pos).toEqual(actual.pos);
        expect(w.steer).toBeCloseTo(actual.steer, 5);
        expect(Math.cos(w.spin)).toBeCloseTo(Math.cos(actual.spin), 5);
        expect(Math.sin(w.spin)).toBeCloseTo(Math.sin(actual.spin), 5);
      }
    }
    expect(replay.inputsAt(10)).toEqual([park, park]);
    expect(replay.inputsAt(11)).toEqual([go, park]);
    expect(replay.inputsAt(799)).toEqual([go, park]);
    expect(replay.inputsAt(800)).toEqual([go, retire]);
    const lastDrive = replay.drivingAt(800);
    expect(lastDrive.requested).toEqual([go, park]);
    expect(lastDrive.applied[3]).toBe(Math.round(replay.motion[1].brake * 65535));
    await expect(importReview(file({ ...log, winner: 1 }), event)).rejects.toThrow();
    // Lost acknowledgement means no retirement result or invented extra input.
    const unconfirmed = tape.finish({ ...race, phase: "void" });
    expect(unconfirmed.checks).toHaveLength(1);
    expect((await replayReview(unconfirmed, await mixed())).inputsAt(800)).toEqual([go, park]);
  });

  it("reviews a partial disconnected group with real contact, rejects invented incidents and changed controls", async () => {
    const race = start(await create()), tape = new OnlineTape(race);
    drive(tape, 903, [{ ...go, steer: 5500 }, { ...go, steer: -5500 }]);
    const log = tape.finish({ ...race, phase: "void" });
    expect(log).toMatchObject({ tick: 903, winner: -1, reason: "Void" });
    expect(log.incidents.some(i => i.kind === "Contact")).toBe(true);
    const review = await replayReview(log, await create());
    expect(review.incidents).toEqual(log.incidents);
    const altered = btoa("\x00\x00" + atob(log.inputs).slice(2));
    for (const override of [{ inputs: altered }, packed("\x00".repeat(16 * 91)), { incidents: [] }, { stamp: "different" },
      { checks: ["different", log.checks[1]] }, { reason: "Finish", winner: 0 }]) {
      await expect(replayReview({ ...log, ...override }, await create())).rejects.toThrow(/match/);
    }
  });

  it("keeps the start and end of a full three-minute review inside the replay ring", async () => {
    const race = start(await create()), tape = new OnlineTape(race);
    drive(tape, 72000, [park, park]);
    const log = tape.finish({ ...race, phase: "done", result: race.world.result });
    expect(log.reason).toBe("Time limit");
    expect(atob(log.inputs)).toHaveLength(115200);
    const review = await replayReview(await importReview(file(log), event), await create());
    expect(review.getFrameCount()).toBeLessThanOrEqual(RaceReplayRecorder.MAX_FRAMES);
    expect(review.getEndTime()).toBe(180);
    const pool = RaceReplayRecorder.createSamplePool(2);
    expect(review.sampleAt(180, pool)).toBe(2);
    expect(pool.map(c => c.pos)).toEqual(race.world.states.map(s => s.pos));
    expect(review.sampleAt(0, pool)).toBe(2);
    expect(pool[0].speed).toBe(0);
  });

  it("replays nine minutes in the same frame budget and bounds the extended format", async () => {
    const make = () => duel(THREE_LAP_REVISION);
    const race = start(await make()), tape = new OnlineTape(race);
    drive(tape, 180001, [park, park]);
    expect(tape.mark()).toBe(true);
    drive(tape, 216000 - 180001, [park, park]);
    const log = tape.finish({ ...race, phase: "done", result: race.world.result });
    expect(log).toMatchObject({ v: 6, laps: 3, tick: 216000, reason: "Time limit", winner: -1 });
    expect(log.checks).toHaveLength(539);
    expect(atob(log.inputs)).toHaveLength(345600);
    expect(file(log).size).toBeGreaterThan(192 * 1024);
    expect(file(log).size).toBeLessThan(576 * 1024);
    const review = await replayReview(await importReview(file(log), event), await make());
    expect(review.getFrameCount()).toBeLessThanOrEqual(RaceReplayRecorder.MAX_FRAMES);
    expect(review.getEndTime()).toBe(540);
    for (const tick of [0, 180001, 216000]) expect(review.hasPoseAt(tick)).toBe(true);
    expect(review.inputsAt(216000)).toEqual([park, park]);
    await expect(replayReview(log, await create())).rejects.toThrow(/revision/);
    for (const override of [{ laps: undefined }, { laps: 1 }, { v: 3 }, { tick: 216001 }, { stalls: 21601 }])
      await expect(importReview(file({ ...log, ...override }), event)).rejects.toThrow();
    const tooLarge = { size: 576 * 1024 + 1, text: vi.fn(), slice: vi.fn() };
    await expect(importReview(tooLarge, event)).rejects.toThrow(/576/);
    expect(tooLarge.slice).not.toHaveBeenCalled();
    expect(tooLarge.text).not.toHaveBeenCalled();
  }, 45000);

  it("handles immediate double retirement, sub-frame disconnects and cancellation", async () => {
    const race = start(await create()), tape = new OnlineTape(race);
    expect(tape.finish(race)).toBeNull();
    tape.record([retire, retire]);
    const log = tape.finish({ ...race, phase: "done", result: { reason: "Retirement", winner: -1 } });
    const review = await replayReview(log, await create());
    expect(review.inputsAt(0)).toEqual([retire, retire]);
    expect(review.getFrameCount()).toBe(1);
    const other = new OnlineTape(race);
    drive(other, 3, [go, park]);
    const short = other.finish({ ...race, phase: "void" });
    expect((await replayReview(short, await create())).getFrameCount()).toBe(2);
    await expect(replayReview(short, await create(), { signal: AbortSignal.abort() })).rejects.toThrow();
  });

  it("rejects foreign circuits, oversized files, untrusted fields and illegal flags before replay", async () => {
    const race = start(await create()), tape = new OnlineTape(race);
    drive(tape, 5, [go, park]);
    const log = tape.finish({ ...race, phase: "void" });
    await expect(importReview(file(log), "different")).rejects.toThrow(/circuit/);
    const oversized = { size: 200000, text: vi.fn() };
    await expect(importReview(oversized, event)).rejects.toThrow(/192/);
    expect(oversized.text).not.toHaveBeenCalled();
    const binary = atob(log.inputs);
    for (const override of [
      { v: 2 }, { cars: 5 }, { tick: 72001 }, { tick: 4.8 }, { id: "unwanted" }, { stamp: "<bad>" },
      packed("\x00\x80" + binary.slice(2)), packed(binary.slice(0, 6) + "\x20" + binary.slice(7)),
      { inputs: btoa(binary + binary) }, { inputs: binary }, { worstWait: -8 },
      { incidents: [{ tick: 1, kind: "Marked", seats: [0] }] }, { incidents: [{ tick: 6, kind: "Marked", seats: [1] }] },
    ]) await expect(importReview(file({ ...log, ...override }), event)).rejects.toThrow();
  });

  it("keeps only the latest local race, expires it, and tolerates denied storage", async () => {
    const race = start(await create()), tape = new OnlineTape(race);
    drive(tape, 18, [go, park]);
    const log = tape.finish({ ...race, phase: "void" });
    const entries = new Map();
    vi.stubGlobal("localStorage", { setItem: entries.set.bind(entries), getItem: entries.get.bind(entries), removeItem: entries.delete.bind(entries) });
    expect(saveReview(log)).toBe(true);
    expect(loadReview("different")).toBeNull();
    expect(loadReview(event)).toEqual(log);
    clearReview();
    expect(entries.size).toBe(0);
    saveReview(log);
    saveReview({ ...log, rtt: 26 });
    expect(entries.size).toBe(1);
    expect(loadReview(event).rtt).toBe(26);
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 8 * 86400000);
    expect(loadReview(event)).toBeNull();
    expect(entries.size).toBe(0);
    now.mockRestore();
    vi.stubGlobal("localStorage", null);
    expect(saveReview(log)).toBe(false);
    expect(loadReview(event)).toBeNull();
  });
});

describe("comparing two private recordings", () => {
  async function recordings() {
    const race = start(await create());
    const tape = new OnlineTape(race);
    drive(tape, 500, [go, park]);
    tape.mark();
    const open = tape.finish(race);
    const other = { ...structuredClone(open), seat: 0, rtt: 90, stalls: 12,
      incidents: [{ kind: "Marked", tick: 120, seats: [0] }] };
    return { open, other };
  }

  it("matches controls independently of timing and keeps the other driver’s markers separate", async () => {
    const { open, other } = await recordings(), original = structuredClone(open);
    expect(compareReviews(open, other)).toEqual({ kind: "match", marks: other.incidents });
    expect(compareReviews(other, open)).toEqual({ kind: "match", marks: open.incidents });
    expect(open).toEqual(original);
    expect(() => compareReviews(open, open)).toThrow(/host/);
    expect(() => compareReviews(open, { ...other, event: "another" })).toThrow(/circuit/);
    expect(() => compareReviews(open, { ...other, inputs: "broken" })).toThrow();
  });

  it("uses exact four-car poses at both drivers' adjacent marks without changing the recording", async () => {
    const race = start(await mixed()), tape = new OnlineTape(race);
    const ticks = [611, 612, 613], saved = new Map();
    const pair = [{ ...go, steer: 5200 }, park];
    for (let tick = 1; tick <= 800; tick++) {
      drive(tape, 1, pair);
      if (tick === 612) tape.mark();
      if (ticks.includes(tick)) saved.set(tick, structuredClone(race.world.states));
    }
    const log = tape.finish(race), before = structuredClone(log);
    const other = { ...log, seat: 0, incidents: [611, 613].map(tick => ({ tick, kind: "Marked", seats: [0] })) };
    const { marks } = compareReviews(log, other);
    const old = await replayReview(log, await mixed());
    const pins = marks.map(mark => mark.tick);
    expect(pins.map(old.hasPoseAt)).toEqual([false, false]);
    const exact = await replayReview(log, await mixed(), { extraTicks: pins });
    expect(exact.getFrameCount()).toBe(old.getFrameCount() + 2);
    expect(exact.incidents).toEqual(before.incidents);
    expect(log).toEqual(before);
    const pool = RaceReplayRecorder.createSamplePool(4);
    for (const tick of [613, 611, 612, 613]) {
      expect(exact.hasPoseAt(tick)).toBe(true);
      expect(exact.sampleAt(tick / 400, pool)).toBe(4);
      saved.get(tick).forEach((state, i) => {
        expect(pool[i].pos).toEqual(state.pos);
        for (const [k, wheel] of state.wheels.entries()) {
          const w = exact.motion[i].wheels[k];
          expect(w.pos).toEqual(wheel.pos);
          expect(Math.sin(w.spin)).toBeCloseTo(Math.sin(wheel.spin), 5);
        }
      });
    }
    expect([0, 14, 800].every(old.hasPoseAt)).toBe(true);
    expect(old.hasPoseAt(812)).toBe(false);
  });

  it("bounds local comparison ticks and rechecks the original race before replacing any frames", async () => {
    const { open } = await recordings(), grid = await create();
    for (const extraTicks of [[-1], [1.1], [501], [NaN], ["23"], null, Array(33).fill(12)])
      await expect(replayReview(open, grid, { extraTicks })).rejects.toThrow(/Invalid/);
    expect(grid.tick).toBe(0);
    await expect(replayReview({ ...open, stamp: "different" }, grid, { extraTicks: [120] })).rejects.toThrow(/match/);
  });

  it("distinguishes state, length and incident differences even with identical controls", async () => {
    const { open, other } = await recordings();
    const compare = fields => compareReviews(open, { ...other, ...fields }).kind;
    expect(compare({ stamp: "different" })).toBe("state");
    expect(compare({ checks: ["different"] })).toBe("state");
    expect(compare({ incidents: [{ kind: "Contact", tick: 10, seats: [0,1] }] })).toBe("events");
    expect(compare({ tick: 499 })).toBe("length");
    expect(compare({ reason: "Time limit" })).toBe("result");
  });

  it("locates a different retirement at the actual last tick, without adding a physics step", async () => {
    const race = start(await create()), tape = new OnlineTape(race);
    drive(tape, 400, [go, park]);
    const end = { ...race, phase: "done", result: { winner: 0, reason: "Retirement" } };
    tape.record([go, retire]);
    const open = tape.finish(end);
    const bytes = atob(open.inputs);
    const changed = bytes.slice(0, -16) + String.fromCharCode(bytes.charCodeAt(bytes.length - 16) ^ 1) + bytes.slice(-15);
    expect(compareReviews(open, { ...open, seat: 0, ...packed(changed) })).toEqual({ kind: "input", tick: 400, seat: 0 });
  });

  it.each([[0,0,1],[1,1,11],[1,49,491]])("finds seat %i’s first different command in group %i", async (seat, group, tick) => {
    const { open, other } = await recordings();
    const bytes = atob(other.inputs), i = group * 16 + seat * 8;
    const changed = bytes.slice(0, i) + String.fromCharCode(bytes.charCodeAt(i) ^ 1) + bytes.slice(i + 1);
    expect(compareReviews(open, { ...other, ...packed(changed) })).toEqual({ kind: "input", seat, tick });
  });
});
