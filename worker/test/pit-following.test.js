import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { AIRaceManager, buildLocalFallbackGrid, buildTrackKinematics } from "../public/js/ai-race.js";
import { STOCK } from "../public/js/car-setup.js";
import { quantize } from "../public/js/input.js";
import { MULTI_REVISION } from "../public/js/online-format.js";
import { OnlineWorld } from "../public/js/online-world.js";
import { PitLaneManager } from "../public/js/pit-lane.js";
import { raceWearRate } from "../public/js/rival-pace.js";
import { COMPOUND, Sim, STATUS, TICK_RATE } from "../public/js/sim.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout, previewPitSide } from "../public/js/world-colliders.js";

const kernel = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
const dt = 1 / TICK_RATE;
// Use the real pre-quantization handoff. Rain in a camera view need not
// correspond to the wetness with which the simulation loaded the track.
const app = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
const feed = new Function("pitMgr", "aiRace", "sim", "isLiveAiRace",
  app.match(/pitMgr\.set(?:Local)?CarAhead[^;]*;/)[0]);

function site(name, preview = false) {
  const bytes = new Uint8Array(readFileSync(new URL("../../assets/tracks/" + name + "/track.bin", import.meta.url)));
  const track = parseTrack(bytes.buffer), world = preview ? previewPitSide(bytes, 1) : buildWorldLayout(bytes);
  const lane = world.pitLane;
  function point(along, z = lane.laneZ) {
    const x = lane.base[0] + along * lane.th0[0] + z * lane.fwdOut[0];
    const h = lane.base[2] + along * lane.th0[2] + z * lane.fwdOut[2];
    return [x, world.sampleGroundHeight(x, h), h];
  }
  return { bytes, track, world, lane, point };
}

const club = site("club");
const left = site("rot-916936", true);

// The last bay is occupied. Its next visitor either waits in the fast
// lane or arrives at 12 m/s. The normal queue and release logic take over.
function queue({ lane, track, world, point }, wet, moving, state) {
  const race = new AIRaceManager(track, { pitLane: lane, sampleGroundHeight: world.sampleGroundHeight });
  const settings = { seed: 67, laps: 10, gridSize: 4, skillMode: "club", placementMode: "choose",
    chosenSlot: 4, failures: false, stewards: "off" };
  race.setWet(wet);
  race.setWorldColliders(world.worldColliders);
  race.setupRace(buildLocalFallbackGrid({ ...settings, wet }), settings, { wet });
  race.goGreen();
  race.cars.length = 2;
  const box = lane.boxes.at(-1), stop = box.along - 0.6, path = race._pitPath;
  for (const [i, c] of race.cars.entries()) {
    const along = i ? stop - (moving ? 20 : 7.6) : stop;
    const at = along - lane.mouthInAlong + path.cum[lane.entryPts.length - 1];
    const n = path.cum.findIndex(d => d > at) - 1;
    const v = i && moving ? 12 : 0;
    Object.assign(c, { launchElapsed: 10, pitPhase: i ? "entering" : "pitting", pitBox: box,
      pitBoxAlong: box.along, pitAt: at, pitProg: n + (at - path.cum[n]) / (path.cum[n + 1] - path.cum[n]),
      pitEntryDist: at, pitPrevAlong: along, pitTimer: i ? 0 : 3, v, yaw: lane.yaw, pitCrossedSF: true });
    const p = point(along, i ? lane.laneZ : box.zOff);
    for (let j = 0; j < 3; j++) {
      c.pos[j] = c.was[j] = p[j];
      c.vel[j] = v * lane.th0[j];
    }
  }
  race._findPlayerInPits(state.pos, state.speed);
  return race;
}

function steerAt(s, target) {
  const dx = target[0] - s.pos[0], dz = target[2] - s.pos[2], [x, y, z, w] = s.quat;
  const side = dx * (1 - 2 * (y*y + z*z)) + dz * 2 * (x*z - y*w);
  const forward = dx * 2 * (x*z + y*w) + dz * (1 - 2 * (x*x + y*y));
  return Math.atan2(side, Math.max(1, forward)) / (Math.PI / 6);
}

describe("local automatic pit following", () => {
  async function follow(layout, wet, moving, reveal, raceTyres = false) {
    const { lane, bytes, world, point } = layout;
    const sim = await Sim.instantiate(kernel);
    sim.loadTrack(bytes, wet);
    sim.setSetup(STOCK);
    sim.setCompound(raceTyres && !wet ? COMPOUND.SOFT : COMPOUND.MEDIUM);
    sim.setWear(raceTyres ? raceWearRate(buildTrackKinematics(layout.track), 10) : 0);
    sim.registerColliders(world.worldColliders);
    const [x, y, z] = point(lane.limitInAlong + 2);
    sim.setGridPose(x, y + .9, z, lane.yaw);
    const pit = new PitLaneManager(lane, { serviceEnabled: true });
    let race, s = sim.state(), minGap = Infinity, maxError = 0, lock = 0;
    pit.step(0, s, sim);
    const contact = vi.spyOn(sim, "applyCarContact");
    for (let k = 0; k < 14 * TICK_RATE && pit.inPitZone; k++) {
      if (!race && pit.along >= reveal) race = queue(layout, wet, moving, s);
      feed(pit, race, sim, () => !!race);
      const raw = { steer: steerAt(s, point(pit.along + 7 + 0.2 * s.speed)),
        throttle: k < 160 ? 0 : Math.min(1, .25 + (k - 160) / 1200), brake: k < 160 ? 1 : 0 };
      const q = quantize(pit.filterInputs(raw, s.speed));
      const status = sim.step(q.steer, q.throttle, q.brake, q.flags);
      s = sim.state();
      pit.step(dt, s, sim, race?.isPitFastLaneBlocked(pit.along));
      maxError = Math.max(maxError, Math.abs(pit.zOff - lane.laneZ));
      if (s.speed > 4 && s.wheels.some(w => w.slipRatio < -.90)) lock++;
      if (!race) continue;
      race.stepPhysics(dt, sim, s, !!(status & STATUS.OFF_TRACK));
      minGap = Math.min(minGap, race.pitCarAhead().gapM);
      if (contact.mock.calls.length) break;
    }
    expect(contact).not.toHaveBeenCalled();
    expect(minGap).toBeLessThan(9);
    expect(maxError).toBeLessThan(0.5);
    expect(sim.damage()).toBe(0);
    expect(race.cars[0].pitStops).toBe(1);
    expect(pit.along).toBeGreaterThan(lane.limitOutAlong);
    expect(pit.pitVisits).toBe(0);
    expect(pit.speedingPenaltyCount).toBe(0);
    return { minGap, lock };
  }

  it.each([
    ["dry standing", club, false, false, -16], ["dry moving", club, false, true, -12],
    ["wet standing", club, true, false, -16], ["wet moving", club, true, true, -12],
    ["wet left preview", left, true, true, -11],
    ["dry race start tyres", club, false, false, -12, true],
  ])("%s queue brakes and clears without a touch", async (_, ...args) => {
    const { minGap, lock } = await follow(...args);
    expect(minGap).toBeGreaterThan(5.6);
    expect(lock).toBe(0);
  });

  it("avoids a late wet obstruction even when a wheel slips", async () => {
    const { minGap } = await follow(site("rot-916937", true), true, false, -8, true);
    expect(minGap).toBeGreaterThan(4.7);
  });

  it("uses the loaded surface only in a live race and releases outside the lane", () => {
    const pit = new PitLaneManager(club.lane, { serviceEnabled: true });
    const here = { pos: club.point(-12), speed: 21.5 };
    pit.step(dt, here);
    const command = (brake = 0) => pit.filterInputs({ throttle: 1, brake }, here.speed);
    const original = command();
    const stopped = { pitCarAhead: () => ({ gapM: 45, speed: 0 }) };
    feed(pit, stopped, { wet: false }, () => true);
    expect(command()).toEqual(original);
    feed(pit, stopped, { wet: true }, () => true);
    expect(command().brake).toBeGreaterThan(0);
    expect(command(.82).brake).toBe(.82);
    feed(pit, stopped, { wet: true }, () => false);
    expect(command()).toEqual(original);
    feed(pit, stopped, { wet: true }, () => true);
    pit.step(dt, { pos: club.point(club.lane.limitOutAlong + 8, 8), speed: 21.5 });
    expect(pit.onPitAsphalt).toBe(false);
    expect(command()).toEqual({ throttle: 1, brake: 0 });
  });

  it("keeps the 60 m observation cutoff and clears stale or receding traffic", () => {
    const pit = new PitLaneManager(club.lane, { serviceEnabled: true });
    pit.step(dt, { pos: club.point(-12), speed: 22.2 });
    const command = (ahead, v = 22.2) => {
      pit.setLocalCarAhead(ahead, true);
      return pit.filterInputs({ throttle: 1, brake: 0 }, v);
    };
    const clear = command(null);
    expect(command({ gapM: 60, speed: 0 })).toEqual(clear);
    expect(command({ gapM: 59.9, speed: 0 }).throttle).toBeLessThan(clear.throttle);
    expect(command({ gapM: 45, speed: 24 })).toEqual(clear);
    expect(command({ gapM: 6, speed: 0 }).brake).toBe(1);
    expect(command({ gapM: 20, speed: 0 }, 26).brake).toBe(1);
    expect(command(null)).toEqual(clear);
  });

  it.each([false, true])("leaves manual and shared commands intact with traffic %s", async block => {
    const cars = [await Sim.instantiate(kernel), await Sim.instantiate(kernel)];
    for (const car of cars) car.loadTrack(club.bytes, false);
    const world = new OnlineWorld(cars, club.track, MULTI_REVISION, club.lane);
    const pit = world.pits[0];
    // Same 24 m along the lane, second car either in line or off in a stall.
    for (const [i, car] of cars.entries()) {
      const [x, y, z] = club.point(i ? 12 : -12, i && !block ? club.lane.boxZ : club.lane.laneZ);
      car.setGridPose(x, y + .9, z, club.lane.yaw);
      world.states[i] = car.state();
    }
    const ahead = block ? { gapM: 24, speed: 0 } : null;
    const apply = speed => quantize(pit.filterInputs({ steer: .25, throttle: 1, brake: 0 }, speed));
    const free = { steer: 8192, throttle: 65535, brake: 0, flags: 0 };
    pit.setLocalCarAhead(ahead, true);
    pit.setManualLimiterMode(true);
    expect(apply(22.2)).toEqual(free);
    pit.toggleManualLimiter();
    const throttle = Math.round((club.lane.speedLimitMps - 22.2 + .6) / 2.4 * .34 * 65535);
    expect(apply(22.2)).toEqual({ ...free, throttle });
    expect(apply(20)).toEqual(free);
    pit.setManualLimiterMode(false);
    world.updatePits();
    // The shared protocol retains its original sqrt(v² + 20 × room) limit.
    if (block) {
      expect(pit._aheadGapM).toBeCloseTo(24, 3);
      const brake = Math.round((20 - Math.sqrt(20 * (pit._aheadGapM - 6.4)) - .5) * .28 * 65535);
      expect(apply(20)).toEqual({ ...free, throttle: 0, brake });
    } else {
      expect(pit._aheadGapM).toBe(Infinity);
      expect(apply(20)).toEqual(free);
    }
  });
});
