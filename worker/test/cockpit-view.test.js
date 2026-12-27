import { describe, expect, it } from "vitest";
import { PerspectiveCamera, Vector3 } from "../public/vendor/three.module.js";
import { buildCar } from "../public/js/car.js";
import { brakingZones, screenFov } from "../public/js/session.js";
import { buildReferenceLine } from "../public/js/track.js";

describe("physical cockpit view", () => {
  it.each([
    [27, 65, 16 / 9, 29], [27, 65, 16 / 10, 31], [27, 65, 4 / 3, 35],
    [34, 65, 3440 / 1440, 29], [49, 65, 32 / 9, 29], [27, 40, 16 / 9, 46],
    [13, 250, 32 / 9, 2], [85, 30, 16 / 9, 121],
  ])("projects a %i in screen at %i cm with aspect %f", (diagonal, distance, aspect, expected) => {
    expect(screenFov(diagonal, distance, aspect)).toBe(expected);
  });

  it("does not invent measurements for incomplete fields", () => {
    for (const bad of [NaN, -1, 0, Infinity, ""]) {
      expect(screenFov(bad, 65, 16 / 9)).toBeNull();
      expect(screenFov(27, bad, 16 / 9)).toBeNull();
      expect(screenFov(27, 65, bad)).toBeNull();
    }
  });

  it("centres a level road at eye height and honours seat pitch in both calibrated seats", () => {
    const car = buildCar(0xed3b31, 1, false, true);
    const forward = new Vector3();
    for (const isHelmet of [false, true]) for (const fov of [10, 29, 34, 62, 85]) {
      const camera = new PerspectiveCamera(fov, 16 / 9, .1, 1000);
      const aim = (calibrated, seatPitch = 0) => {
        car.userData.placeCockpitEye(camera, 0, 0, fov, null, 0, 0, 0, { isHelmet, calibrated, seatPitch });
        camera.getWorldDirection(forward);
        return Math.atan2(forward.y, forward.z);
      };
      expect(aim(true)).toBeCloseTo(0, 8);
      expect(aim(true, .04)).toBeCloseTo(.04, 8);
      const manual = aim(false);
      expect(Math.abs(manual)).toBeLessThan(fov * Math.PI / 360);
      if (fov >= 34) expect(manual).toBeCloseTo(-Math.atan(.203 - (Math.max(40, fov) - 40) * .0039), 8);
    }
  });
});

// A straight road keeps the longitudinal coordinates of each bar directly measurable.
function reference(shapes, finish = 1, setPedals, bins = 80) {
  const S = 80, rows = fn => Array.from({ length: S }, (_, i) => fn(i));
  const track = {
    S, center: rows(i => [0, 0, 3 * i]), tangent: rows(() => [0, 0, 1]),
    up: rows(() => [0, 1, 0]), width: rows(() => 12),
  };
  const graph = {
    tick: new Uint32Array(bins + 1), x: new Float32Array(bins + 1),
    z: Float32Array.from({ length: bins + 1 }, (_, i) => 3 * i * S / bins),
    throttle: new Float32Array(bins + 1).fill(1).fill(0, 4, 8),
    brake: new Float32Array(bins + 1).fill(.25, 6, 8),
  };
  setPedals?.(graph);
  return buildReferenceLine(track, graph, finish, shapes);
}

describe("racing line cues", () => {
  it("uses one bar to lift, two to brake and retains the drive arrow at identical draw cost", () => {
    const original = reference(false), shapes = reference(true);
    const { position, color } = shapes.geometry.attributes;
    const { cues, verticesPerMark: stride } = shapes.userData;
    expect([...cues.slice(0, 4)]).toEqual([0, 1, 2, 0]);
    expect(position.count).toBe(original.geometry.attributes.position.count);
    expect(color.array).toEqual(original.geometry.attributes.color.array);
    expect(position.array.slice(0, stride * 3)).toEqual(original.geometry.attributes.position.array.slice(0, stride * 3));
    const levels = mark => new Set(Array.from({ length: stride }, (_, i) => position.getZ(mark * stride + i)));
    expect(levels(1).size).toBe(2);
    expect(levels(2).size).toBe(4);
    expect(Array.from({ length: stride }, (_, i) => Math.abs(position.getZ(2 * stride + i) - 18)).every(z => z > .3)).toBe(true);
    shapes.userData.showAhead(.25);
    expect(shapes.geometry.drawRange).toEqual({ start: 10 * 12, count: 26 * 12 });
    shapes.userData.showAhead(1);
    expect(shapes.geometry.drawRange.count).toBe(0);
  });

  it.each([true, false])("filters by braking even if all colours are identical (shapes %s)", shapes => {
    const line = reference(shapes, .11);
    const { position, color } = line.geometry.attributes;
    const before = position.array.slice();
    color.array.fill(1);
    brakingZones(line);
    expect(position.count).toBe(4 * 12);
    expect(new Set(position.array.slice(0, 36)).size).toBe(3);
    expect(position.array.slice(36, 108)).toEqual(before.slice(36, 108));
    expect(new Set(position.array.slice(108)).size).toBe(3);
    expect(position.array.every(Number.isFinite)).toBe(true);
  });

  it("separates coasting from light or overlapping brakes and ignores a single shift cut", () => {
    const { cues } = reference(false, 1, ({ throttle, brake }) => {
      throttle[2] = 0; // single-bin interruption
      throttle.fill(.03, 4, 8);
      brake.fill(.01, 4, 6);
      brake[8] = .10; // brake while still on the throttle
      brake[10] = .8;
    }).userData;
    expect([...cues.slice(0, 6)]).toEqual([0, 1, 2, 2, 2, 0]);
  });

  it("samples the nearest action in a drill and leaves the unrecorded start bin out", () => {
    const pedals = ({ throttle, brake }) => {
      throttle.fill(1).fill(0, 0, 2); // the first real bin is an isolated cut
      brake.fill(0).fill(.8, 3, 6); // the second mark is at bin 2.4, still driving
      throttle.fill(0, 12, 14); // lift starts immediately before the drill ends
      throttle[47] = 0; // isolated at the final mark
    };
    const full = reference(true, 1, pedals, 48).userData.cues;
    const drill = reference(false, 21 / 80, pedals, 48).userData.cues;
    expect(drill).toEqual(full.slice(0, 10));
    expect([...drill.slice(0, 5)]).toEqual([0, 0, 2, 2, 0]);
    expect([drill.at(-1), full.at(-1)]).toEqual([1, 0]);
  });

  it("never infers a lift from an unavailable throttle channel or loses an explicit brake", () => {
    for (const channel of [undefined, new Float32Array(81), [0, 1, 1, 1, NaN, 0]]) {
      const { cues } = reference(true, 1, graph => { graph.throttle = channel; }).userData;
      expect([...cues.slice(0, 4)]).toEqual([0, 0, 2, 0]);
    }
  });
});
