import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { flatOval, TestDriver } from "../../tools/car_table.mjs";
import { AIRaceManager, buildLocalFallbackGrid, hasDrsWings } from "../public/js/ai-race.js";
import { RaceEngineerDirector, StrategyAdvisor } from "../public/js/race-engineer.js";
import { COLLIDER_KIND, COLLIDER_MAT, FLAG, PART_FLAG, TICK_RATE } from "../public/js/sim.js";
import { parseTrack } from "../public/js/track.js";
import { ReplayTape } from "../public/js/replay.js";

const kernel = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
const track = parseTrack(flatOval().buffer);

function race() {
  const race = new AIRaceManager(track);
  const settings = { laps: 3, gridSize: 2, skillMode: "club", placementMode: "choose", chosenSlot: 1, seed: 2 };
  race.setupRace(buildLocalFallbackGrid(settings), settings);
  race.goGreen();
  return race;
}

// On the first straight +Z is the nose. Use the real contact and damage path
// with the impulse for two equal 800 kg cars at this relative speed.
function strike(sim, lateral, end, speed) {
  const [x, y, z] = sim.state().pos;
  sim.applyCarContact(x + lateral, y, z + end, 0, 0, -Math.sign(end), speed, 400 * speed, 1);
}

function gap(race) {
  return new StrategyAdvisor().formatGapQuery({
    inRace: true, playerPos: 2, aheadCode: "ZED", gapAheadSec: 0.6,
    drsEligible: race.playerDrsEligible, drsActive: race.playerDrsOpen,
  });
}

describe("straight mode after contact", () => {
  it.each([
    ["left front", 0.74, 1.8, 12, PART_FLAG.FRONT_WING_L],
    ["right front", -0.74, 1.8, 12, PART_FLAG.FRONT_WING_R],
    ["rear", 0, -2, 13, PART_FLAG.REAR_WING],
  ])("withdraws the %s wing cue on the collision tick, then allows it after service", async (_, x, z, speed, lost) => {
    const driver = await TestDriver.create(kernel);
    const { sim } = driver, field = race();
    expect(driver.reach(55)).toBe(true);
    function poll() {
      field.setPlayerDrs(sim.drsOpen() > .5);
      field.stepPhysics(1 / TICK_RATE, sim, sim.state());
    }
    function hold() {
      for (let i = 0; i < 64; i++) driver.step(0, 1, 0, FLAG.DRS);
      poll();
    }
    hold();
    const zone = field.playerDrsZoneId;
    expect(zone).toBeGreaterThan(0);
    expect(sim.drsOpen()).toBe(1);
    expect(field.playerDrsEligible).toBe(true);

    // Contacts with rivals are resolved late in the race tick, after the
    // zone lookup. The actuator takes several more ticks to close.
    vi.spyOn(field, "_resolveCarCollisions").mockImplementationOnce(() => strike(sim, x, z, speed));
    poll();
    expect(sim.partFlags() & lost).toBe(lost);
    expect(sim.drsOpen()).toBe(1);
    expect(field.playerDrsOpen).toBe(false);
    expect(field.playerDrsEligible).toBe(false);
    expect(field.getPlayerAeroContext()).toMatchObject({ drsZoneId: zone, drsEligible: false });
    hold();
    expect(sim.drsOpen()).toBe(0);
    expect(gap(field)).not.toContain("Straight mode");

    // The engineer also announces a zone up to 350 m before its entry.
    const zones = field.drsZones;
    field.drsZones = [{ id: 1, startS: 400, endS: 800, length: 400 }];
    poll();
    expect(field.playerNextDrsM).toBe(0);
    sim.pitRepair();
    poll();
    expect(field.playerNextDrsM).toBeGreaterThan(40);
    expect(field.playerNextDrsM).toBeLessThan(350);
    field.drsZones = zones;
    poll();
    expect(gap(field)).toContain("Straight mode is available");
    hold();
    expect(sim.drsOpen()).toBe(1);
    expect(field.playerDrsOpen).toBe(true);
  });

  it.each(["mirrors", "diffuser"])("keeps both wings available after losing the %s", async part => {
    const driver = await TestDriver.create(kernel);
    const { sim } = driver, field = race();
    if (part === "diffuser") {
      // Synthetic drop onto a narrow steel support to strike the floor
      // without touching the nose, rear wing or wheels.
      sim.setGridPose(0, 12, -4250, 0);
      expect(sim.registerColliders([{ id: 42, kind: COLLIDER_KIND.ARMCO_RAIL, material: COLLIDER_MAT.STEEL,
        pos: [0, .1, -4250], half: [.6, .1, .35] }])).toBe(1);
      for (let i = 0; i < 1500; i++) sim.step(0, 0, 65535, 0);
      expect(sim.zoneDamage(8)).toBeGreaterThan(0);
      expect(sim.partFlags()).toBe(PART_FLAG.DIFFUSER);
      sim.registerColliders([]);
      driver.s = sim.state();
    }
    expect(driver.reach(55)).toBe(true);
    if (part === "mirrors") {
      strike(sim, 0, 2, 13);
      expect(sim.partFlags()).toBe(PART_FLAG.MIRROR_L | PART_FLAG.MIRROR_R);
    }
    for (let i = 0; i < 64; i++) driver.step(0, 1, 0, FLAG.DRS);
    field.stepPhysics(1 / TICK_RATE, sim, sim.state());
    expect(sim.drsOpen()).toBe(1);
    expect(field.playerDrsEligible).toBe(true);
  });

  it.each([0, 130])("withdraws a playing instruction after wing loss with %i m to entry", distance => {
    const audio = { playRadioVoiceBuffer: vi.fn(() => true), stopRadioVoice: vi.fn() };
    const voiceClips = { select: () => ({ id: "v_engineer_wing_ok", buffer: {}, duration: 2 }) };
    const engineer = new RaceEngineerDirector({ enabled: true, voiceEnabled: true, audio, voiceClips, ttsEndpoint: "" });
    audio.stopRadioVoice.mockClear(); // construction resets the radio
    const ahead = { inRace: true, speed: 50, raceElapsedSec: 40, gapAheadSec: .6, aheadCode: "ZED",
      drsEligible: !distance, nextDrsM: distance };
    try {
      expect(engineer.update(40, ahead)?.code).toBe("drs_range");
      expect(audio.playRadioVoiceBuffer).toHaveBeenCalledOnce();
      engineer.update(40.1, { ...ahead, partFlags: PART_FLAG.MIRROR_L });
      expect(audio.stopRadioVoice).not.toHaveBeenCalled();
      engineer.update(40.2, { ...ahead, drsEligible: false, nextDrsM: 0, partFlags: PART_FLAG.REAR_WING });
      expect(audio.stopRadioVoice).toHaveBeenCalledOnce();
    } finally { engineer.cancelSpeech(); }
  });
});

// Match entry speed and steering command. In the reference run the pit
// service clears the damage after exactly the same impact and impulse.
async function turn({ end = 0, speed = 0, repair = false, drag = 1, front = 1 } = {}) {
  const driver = await TestDriver.create(kernel);
  const { sim } = driver;
  expect(driver.reach(45)).toBe(true);
  if (end) strike(sim, 0, end, speed);
  if (repair) sim.pitRepair();
  sim.setDraftFactor(drag, front);
  expect(driver.reach(65)).toBe(true);
  expect(driver.s.speed).toBeLessThan(65.1);
  const entry = driver.ticks;
  for (let i = 0; i < 160; i++) driver.step(.04, .5, 0);
  return { entry, yaw: driver.s.angVel[1], parts: sim.partFlags() };
}

describe("high-speed turn-in", () => {
  it("loses rotation after a nose hit and gains it with rear wing loss", async () => {
    const nose = { end: 2, speed: 16.5 }, rear = { end: -2, speed: 13 };
    const under = await turn(nose), over = await turn(rear);
    expect(under.parts & PART_FLAG.FRONT_WING_L).toBeTruthy();
    expect(over.parts).toBe(PART_FLAG.REAR_WING);
    expect(under.yaw).toBeGreaterThan(0);
    expect(under.yaw).toBeLessThan((await turn({ ...nose, repair: true })).yaw - .05);
    expect(over.yaw).toBeGreaterThan((await turn({ ...rear, repair: true })).yaw + .05);
  });

  it("accelerates sooner in a tow but turns less with the front wake penalty", async () => {
    const clear = await turn(), tow = await turn({ drag: .86 }), wake = await turn({ drag: .86, front: .86 });
    expect(tow.entry).toBeLessThan(clear.entry);
    expect(wake.yaw).toBeLessThan(tow.yaw);
  });
});

it("uses the displayed car's damage when seeking across a wing loss and repair", () => {
  const ticks = new DataView(new ArrayBuffer(11 * 8));
  const capture = new ReplayTape(11, ticks);
  const state = new DataView(new ArrayBuffer(200));
  const car = {
    e: { memory: state, sim_state_ptr: () => 0 },
    gear: () => 6, rpm: () => 9200, tireTemp: () => 90, damage: () => 0, ffbTorque: () => 0,
    tireLoad: () => 1550, drsOpen: () => .85, // the actuator has not finished closing
    partFlags: () => state.getUint32(0, true) === 8 ? PART_FLAG.REAR_WING : 0,
  };
  for (const t of [4, 8, 11]) {
    state.setUint32(0, t, true);
    capture.capture(car, t, 0);
  }
  const tape = new ReplayTape(11, ticks, capture.data.slice(0), capture.world.saved);
  for (const [time, available] of [[3, true], [7, false], [11, true], [7, false], [3, true]]) {
    tape.seek(time);
    tape.advance(0);
    expect(tape.drsOpen()).toBeGreaterThan(.5);
    expect(hasDrsWings(tape.partFlags())).toBe(available);
    expect(tape.partFlags()).toBe(tape.currentWheelContacts().partFlags);
  }
});
