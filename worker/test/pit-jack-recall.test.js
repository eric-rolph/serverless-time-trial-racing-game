import { describe, expect, it } from "vitest";
import { PitCrew } from "../public/js/pit-crew.js";

// A late instruction to hold the car must not put the crew back in front
// of a completed stop. The driver can still see both jack operators.
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const handle = f => [0, 1, 2].map(i => f[i + 9] + f[i + 3] * 0.985 - f[i + 6] * 0.686);

function atRelease(side, hz, seconds) {
  const crew = new PitCrew(1, side, true);
  const car = { x: 0, y: 0.3, z: 0, v: 0, yaw: 0, near: true, unseen: false,
    coming: true, serving: true, released: false, lift: 0, serviceDuration: 2.45,
    prog: 0.8, corner: [1, 1, 1, 1] };
  const tick = () => crew.update(1 / hz, car);
  for (let i = Math.round(hz * 0.48); i > 0; i--) {
    car.prog = 1 - i / (hz * car.serviceDuration);
    tick();
  }
  Object.assign(car, { coming: false, serving: false, released: true, prog: 1 });
  for (let i = 0; i < Math.ceil(hz * seconds); i++) tick();
  Object.assign(car, { coming: true, serving: true, released: false });
  return { crew, car, tick };
}

describe("visible jack operators at a late stop order", () => {
  for (const side of [-1, 1]) {
    for (const hz of [30, 60, 120]) {
      it(`finishes clearing after the driver is stopped again, garage ${side} at ${hz} Hz`, () => {
        for (const at of [0.23, 0.62, 1.5]) {
          const { crew, car, tick } = atRelease(side, hz, at);
          const front = crew.people[12], rear = crew.people[13];
          const poses = () => [front.at.slice(), rear.at.slice(), ...crew.jack.map(handle)];
          let last = poses(), hipSpeed = 0, handleSpeed = 0, miss = 0;
          for (let i = 0; i <= Math.ceil(hz * 0.6); i++) {
            tick();
            const now = poses();
            hipSpeed = Math.max(hipSpeed, distance(now[0], last[0]) * hz, distance(now[1], last[1]) * hz);
            handleSpeed = Math.max(handleSpeed, distance(now[2], last[2]) * hz, distance(now[3], last[3]) * hz);
            for (const b of [front, rear]) for (const h of b.hands) miss = Math.max(miss, h.miss);
            if (!i) {
              expect(crew.mode).toBe("serve");
              expect(crew.people[14].hands[side > 0 ? 0 : 1].key).toBe("halt");
              if (at > 0.6) expect(distance(now[2], last[2])).toBeLessThan(0.001);
            }
            last = now;
          }
          expect(hipSpeed).toBeLessThan(4.5);
          expect(handleSpeed).toBeLessThan(5.5);
          expect(miss).toBeLessThan(0.004);
          expect(side * front.at[0]).toBeGreaterThan(2);
          expect(crew.corners.every(c => !c.fire)).toBe(true);
          Object.assign(car, { coming: false, serving: false, released: true });
          tick();
          expect(crew.people[14].hands[side > 0 ? 0 : 1].key).toBe("wave");
          expect(distance(handle(crew.jack[0]), last[2])).toBeLessThan(0.001);
        }
      });
    }
  }

  it("lets a genuinely new service put the jack under the car", () => {
    const { crew, car, tick } = atRelease(1, 60, 1.5);
    car.prog = 0;
    car.corner.fill(0);
    for (let i = 0; i < 24; i++) tick();
    expect(crew.mode).toBe("serve");
    expect(crew.under).toBe(1);
    expect(crew.people[12].at[0]).toBeLessThan(1.2);
  });
});
