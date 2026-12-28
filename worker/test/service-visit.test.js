import { describe, expect, it, vi } from "vitest";
import { PitLaneManager } from "../public/js/pit-lane.js";
import { HostedServiceVisit } from "../public/js/service-visit.js";
import { MULTI_REVISION } from "../public/js/online-format.js";
import { OnlineWorld } from "../public/js/online-world.js";
import { syncWorldState } from "../public/js/online-rollback.js";
import { club, create, park } from "./online-club.js";

const lane = {
  base: [0, 0, 0], th0: [1, 0, 0], fwdOut: [0, 0, 1], playerBox: { along: 0, zOff: -4 },
  limitInAlong: -42, limitOutAlong: 40, speedLimitMps: 22.22,
};
const manager = () => new PitLaneManager(lane, { serviceEnabled: true });
const parked = { pos: [0, 0, -4], speed: 0 };
const inLane = { pos: [-12, 0, -4], speed: 12 };

function fixture() {
  const pit = manager(), visit = new HostedServiceVisit();
  const haptics = { triggerPulse: vi.fn() };
  const audio = {
    playPitService: vi.fn(), playPitDrop: vi.fn(), playRepair: vi.fn(),
    playCornerWheelGun: vi.fn(), playWheelHub: vi.fn(),
  };
  function draw(p = pit, inside = true, position = null) {
    const s = p.snapshot();
    const work = visit.present(p, s, inside, audio, haptics);
    if (!work) return;
    work.repair(s, audio, inside, position);
    for (let k = 0; k < 4; k++) work.step(k, s.cornerProg[k], p.cornerSeconds(k), audio, inside);
  }
  return { pit, visit, haptics, audio, draw };
}

describe("the hosted driver's service on presented frames", () => {
  it("triggers one set of cues when a two-car world is reconciled", async () => {
    // Put the test box around seat 1 on the stationary Club grid. Both
    // worlds step the real kernel with no audio, including resimulation.
    const a = await create(), b = await create();
    const [x, , z] = a.states[1].pos;
    const box = { ...lane, base: [x, 0, z + 4], laneZ: -1 };
    const confirmed = new OnlineWorld(a.sims, club, MULTI_REVISION, box);
    const display = new OnlineWorld(b.sims, club, MULTI_REVISION, box);
    const { audio, draw } = fixture(), held = [park, park];
    const project = () => draw(display.pits[1]);
    for (let tick = 1; tick <= 920; ++tick) {
      if (tick > 64) confirmed.step(held);
      display.step(held);
      if (tick === 212 || tick === 830) {
        project(); // first pair of guns or the jack has just fired
        syncWorldState(confirmed, display);
        project();
        for (let n = 0; n < 64; ++n) display.step(held);
      }
      if (!(tick % 8)) project();
    }
    for (let n = 0; n < 64; ++n) confirmed.step(held);
    expect(display.stamp()).toEqual(confirmed.stamp());
    expect(display.pits[1].pitVisits).toBe(1);
    expect(audio.playPitService).toHaveBeenCalledOnce();
    expect(audio.playCornerWheelGun).toHaveBeenCalledTimes(8);
    expect(audio.playWheelHub).toHaveBeenCalledTimes(8);
    expect(audio.playPitDrop).toHaveBeenCalledOnce();
  });

  it.each([15, 30, 60, 144])("keeps both visits and releases distinct at %i Hz", hz => {
    const { pit, visit, audio, haptics, draw } = fixture();
    for (const repair of [false, true]) {
      const car = repair ? { ...parked, partFlags: 1, damage: .4 } : parked;
      pit.step(0, inLane);
      draw();
      const { serviceDuration: duration } = pit.step(0, car);
      const wait = repair ? .72 : 0;
      let tick = 0, dropAt;
      for (let frame = 1; frame <= Math.ceil((duration + wait + .15) * hz); ++frame) {
        const now = frame / hz;
        while (tick < Math.floor(now * 400)) {
          pit.step(1 / 400, car, null, wait > 0 && tick < (duration - .3 + wait) * 400);
          ++tick;
        }
        const before = audio.playPitDrop.mock.calls.length;
        draw(pit, !repair);
        draw(pit, !repair); // another paint of the same state
        if (before !== audio.playPitDrop.mock.calls.length) dropAt = now;
      }
      expect(dropAt).toBeGreaterThanOrEqual(duration + wait - .25 - 1e-6);
      expect(dropAt).toBeLessThan(duration + wait - .25 + 1 / hz + .005);
      expect(audio.playPitService).toHaveBeenLastCalledWith(duration, !repair, true, true);
      expect(audio.playPitDrop).toHaveBeenLastCalledWith(!repair);
      expect(visit.leftLane).toBe(false);
      pit.step(.01, { ...parked, pos: [0, 0, 12] });
      expect(pit.state).toBe("track");
      draw();
      expect(visit.leftLane).toBe(true);
      draw();
      expect(visit.leftLane).toBe(false);
    }
    expect(audio.playPitService).toHaveBeenCalledTimes(2);
    expect(audio.playPitDrop).toHaveBeenCalledTimes(2);
    expect(haptics.triggerPulse).toHaveBeenCalledTimes(2);
    expect(audio.playCornerWheelGun).toHaveBeenCalledTimes(16);
    expect(audio.playWheelHub).toHaveBeenCalledTimes(16);
    expect(audio.playRepair.mock.calls.map(c => c[0])).toEqual(["detach", "seat", "fasten"]);
  });

  it("never replays a lift, gun or touchdown when copied world state rewinds", () => {
    const { pit, draw, audio, haptics } = fixture();
    const laneState = manager(), service = manager(), released = manager();
    laneState.step(0, inLane);
    service.step(0, parked);
    pit.copyVisit(service);
    draw();
    pit.step(.52, parked); // left guns fire before the right pair
    draw();
    expect(audio.playCornerWheelGun).toHaveBeenCalledTimes(2);
    pit.step(.09, parked);
    draw();
    expect(audio.playCornerWheelGun).toHaveBeenCalledTimes(4);
    pit.copyVisit(laneState);
    draw();
    pit.copyVisit(service);
    draw();
    pit.step(.52, parked);
    draw();
    pit.step(.09, parked);
    draw();
    expect(audio.playPitService).toHaveBeenCalledOnce();
    expect(audio.playCornerWheelGun).toHaveBeenCalledTimes(4);
    pit.step(2, parked);
    expect(pit.state).toBe("released");
    draw(); // the previous frame was before the drop window
    released.copyVisit(pit);
    pit.copyVisit(service);
    pit.step(1.98, parked);
    draw();
    pit.copyVisit(released);
    draw();
    expect(audio.playPitDrop).toHaveBeenCalledOnce();
    expect(haptics.triggerPulse).toHaveBeenCalledOnce();
  });

  it("places a body-only repair on the car and emits no nose cues", () => {
    const { pit, audio, draw } = fixture();
    const car = { ...parked, damage: .3, partFlags: 8 };
    const position = { x: 0, y: .39, z: -4 };
    const { serviceDuration, wingSwapActive } = pit.step(0, car);
    expect(wingSwapActive).toBe(false);
    draw(pit, false, position);
    pit.step((serviceDuration - .05) * .90, car);
    draw(pit, false, position);
    expect(audio.playRepair).toHaveBeenCalledExactlyOnceWith("fasten", false, position);
  });

  it("skips the stale left front gun after a very slow first frame", () => {
    const { pit, draw, audio } = fixture();
    pit.step(0, parked);
    pit.step(.61, parked);
    draw();
    // FL has only 39.6 ms left, below the 55 ms minimum burst.
    expect(audio.playCornerWheelGun.mock.calls.map(c => c[0])).toEqual([1, 2, 3]);
    expect(audio.playPitService).not.toHaveBeenCalled();
  });

  it("does not catch up stale events on join, does rearm on another seat or run", () => {
    const { pit, visit, draw, audio } = fixture();
    pit.step(0, parked);
    pit.step(1, parked);
    draw();
    expect(audio.playPitService).not.toHaveBeenCalled();
    pit.step(1.2, parked);
    draw();
    expect(audio.playPitDrop).toHaveBeenCalledOnce();
    const other = manager();
    other.copyVisit(pit);
    draw(other); // only saw this driver's exit
    expect(audio.playPitDrop).toHaveBeenCalledOnce();
    other.reset();
    other.step(0, parked);
    draw(other); // same visit number rewound
    expect(audio.playPitService).not.toHaveBeenCalled();
    visit.reset();
    draw(other);
    expect(audio.playPitService).toHaveBeenCalledOnce();
    const fresh = manager();
    fresh.step(0, parked);
    draw(fresh);
    expect(audio.playPitService).toHaveBeenCalledTimes(2);
  });
});
