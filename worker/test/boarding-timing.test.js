import { describe, expect, it } from "vitest";
import { RescueDirector } from "../public/js/rescue.js";
import { WAYS, boardWay } from "../public/js/rescue-boarding.js";

describe("boarding starts with a supported turn", () => {
  it.each(Object.keys(WAYS))("%s leaves time to finish the walk without delaying the door", key => {
    const veh = { kind: key.replace(/Rear|Middle/g, "") }, mid = key.includes("Middle");
    for (const side of [0, 1]) for (const fps of [24, 60]) {
      const door = (key.includes("Rear") ? 2 : 0) + side;
      const { time } = boardWay(veh.kind, door, mid, true); // the way in has keys of its own
      const c = { veh, door, mid, wayI: 1, ofT: 0.45, t: time };
      const dt = 1 / fps;
      let pose = time;
      const rig = { _sit(person, t) { pose = t; } };
      let done = false;
      for (let f = 1; f <= Math.ceil(time * fps) + 1; f++) {
        const last = pose;
        done = RescueDirector.prototype._through.call(rig, c, -1, dt);
        if (f * dt <= 0.45) expect(pose).toBeCloseTo(time, 8);
        if (f * dt > 0.45 && last > 0) expect(pose).toBeLessThan(last);
        expect(last - pose).toBeLessThan(dt * 1.35);
        if (done) {
          expect(f * dt).toBeCloseTo(time, 1);
          break;
        }
      }
      expect(done).toBe(true);
      expect(pose).toBe(0);
      c.t = 0;
      RescueDirector.prototype._through.call(rig, c, 1, dt);
      expect(pose).toBe(dt);
    }
  });
});
