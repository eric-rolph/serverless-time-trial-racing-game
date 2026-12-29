import { expect, it } from "vitest";
import { wheelSurfaces } from "../public/js/acoustics.js";
import { Runoff, TirePickup } from "../public/js/surface-geometry.js";

// The strip narrows towards +Z. Its outer row fades and dips under the
// ground. All probes share the same road width and identical surface IDs.
function apron() {
  const row = f => Array.from({ length: 32 }, (_, i) => f(i));
  const track = {
    center: row(i => [0, 0, i*2]), width: row(() => 12),
    tangent: row(() => [0, 0, 1]), up: row(() => [0, 1, 0]),
    astroTurf: {
      xyz: [7,0,22, 8,0,22, 7,0,26, 7.5,0,26], index: [0,2,1, 1,2,3],
      fade: [1,.70,1,.70], lift: [.014,.014,.014,.014],
    },
  };
  const state = { speed: 20, pos: [6.6,.35,24], wheels: [
    {pos:[7.6,.35,23]}, {pos:[7.7,.35,25]}, {pos:[-7.6,.35,23]}, {pos:[7.6,5,23]},
  ] };
  const road = { kappa: row(() => .03) };
  const pickup = new TirePickup(track, road);
  const step = (wet = 0, recorded = null) => {
    pickup.begin(state, .05, wet, false, recorded);
    for (let i=0; i<4; i++) pickup.contact(i, true, 0, 2);
    return [...pickup.soil];
  };
  return { track, state, road, pickup, step };
}

it("keeps loose dirt off the visible mat in dry and wet running without moving the audio boundary", () => {
  for (const wet of [0,1]) {
    const { track, state, road, pickup, step } = apron();
    expect(step(wet)).toEqual([0,1,1,1]);
    expect([...pickup.map.off]).toEqual([1,1,1,1]);
    expect([...pickup.dirt].map(Boolean)).toEqual([false,true,true,true]);
    const audio = new Runoff(road);
    const out = wheelSurfaces(track, state, null, new Float32Array(4), null, audio, wet);
    expect([...out]).toEqual([1,1,1,1]);
    const recorded = { dirt: [.5,0,0,0], tread: [.25,0,0,0] };
    expect(step(wet, recorded)[0]).toBe(0);
    expect([...pickup.dirt]).toEqual(recorded.dirt);
    expect([...pickup.tread]).toEqual(recorded.tread);
  }
});

it("leaves loose soil exposed under the feathered and buried ends", () => {
  const { track, step } = apron();
  track.astroTurf.fade.fill(.1);
  expect(step()[0]).toBe(1);
  track.astroTurf.fade.fill(1);
  track.astroTurf.lift.fill(-.01);
  expect(step()[0]).toBe(1);
  track.astroTurf.lift.fill(.01);
  expect(step()[0]).toBe(0);
});

it("scrubs existing dirt gradually, then picks it up again on leaving the mat", () => {
  const { state, pickup, step } = apron();
  const front = state.wheels[0].pos;
  front[0] = 8.3;
  step();
  const before = pickup.dirt[0];
  front[0] = 7.6;
  step();
  const onMat = pickup.dirt[0];
  expect(onMat).toBeGreaterThan(0);
  expect(onMat).toBeLessThan(before);
  front[0] = 8.3;
  step();
  expect(pickup.dirt[0]).toBeGreaterThan(onMat);
});
