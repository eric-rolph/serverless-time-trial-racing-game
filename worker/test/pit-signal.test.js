import { describe, expect, it } from "vitest";
import { PitCrew } from "../public/js/pit-crew.js";

function stop(side, hz = 60) {
  const crew = new PitCrew(1, side);
  const car = { x: 0, z: 0, y: 0.3, yaw: 0, v: 0, near: true, lift: 0, home: false, unseen: false,
    coming: true, serving: true, released: false, prog: 0.95, corner: [1, 1, 1, 1], serviceDuration: 2.45 };
  const actor = crew.people[14], arm = side > 0 ? 0 : 1, hand = actor.hands[arm];
  const advance = (seconds, changes = {}) => {
    Object.assign(car, changes);
    for (let i = 0; i < Math.round(seconds * hz); i++) crew.update(1 / hz, car);
  };
  advance(1 / hz);
  return { crew, actor, arm, hand, advance };
}
const go = { serving: false, coming: false, released: true };
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe("the signaller in front of the box", () => {
  for (const side of [-1, 1]) {
    it(`holds the palm on the lane side and waits for a slow departure, garage ${side}`, () => {
      const { actor, arm, hand, advance } = stop(side);
      const bone = (5 + 13 * arm) * 12;
      expect(hand.key).toBe("halt");
      expect(hand.miss).toBeLessThan(0.004);
      expect(side * (actor.at[0] - actor.f[bone + 9])).toBeGreaterThan(0.1);
      expect(side * (actor.at[0] - hand.now[0])).toBeGreaterThan(0.2);
      expect(hand.now[1]).toBeGreaterThan(1.8);
      expect(hand.now[5]).toBeLessThan(-0.9); // palm towards the arriving car
      expect(hand.now[7]).toBeGreaterThan(0.9); // fingers up
      advance(2.2, go);
      expect(hand.key).toBe("wave");
      expect(hand.now[8]).toBeGreaterThan(0.9); // fingers down the lane
      expect(hand.now[2] - actor.at[2]).toBeGreaterThan(0.5);
      expect(actor.hands[1 - arm].free).toBe(true);
      advance(1, { z: 8, v: 9 });
      expect(hand.free).toBe(true);
      expect(hand.now[1]).toBeLessThan(1);
    });

    it(`clears the thigh as the glove falls below the belt, garage ${side}`, () => {
      const { actor, hand, advance } = stop(side);
      advance(0.7, go);
      advance(0.8, { z: 8, v: 9 });
      // On the +X high-detail mesh the inner glove clips the trousers
      // at 1.57–1.60 s if the palm sweeps within 23 cm of the pelvis.
      for (let i = 0; i < 7; i++) {
        advance(1 / 60);
        expect(side * (actor.at[0] - hand.now[0])).toBeGreaterThan(0.255);
      }
    });

    it(`never renews the halt after a normal departure, garage ${side}`, () => {
      const { crew, hand, advance } = stop(side);
      advance(0.7, go);
      expect(hand.key).toBe("wave");
      advance(1.6, { z: 22, v: 19, near: false, released: false });
      expect(crew.mode).toBe("go"); // box is still in view
      expect(hand.free).toBe(true);
      advance(0.1, { home: true, unseen: true });
      expect(crew.mode).toBe("wait");
      expect(hand.free).toBe(true);
    });

    for (const hz of [30, 60, 120]) {
      it(`turns the palm first when a release is revoked, garage ${side} at ${hz} Hz`, () => {
        for (const seconds of [0.23, 0.30, 0.62, 1.5]) {
          const { actor, arm, hand, advance } = stop(side, hz);
          const base = (9 + 13 * arm) * 12, f = actor.f;
          // Measure the solved glove on the lane side, including the wrist rotation.
          const palm = () => [0, 1, 2].map(k => f[base + 9 + k] - 0.03 * side * f[base + k] - 0.078 * f[base + 3 + k]);
          const toward = () => side * f[base + 2]; // the glove normal projected toward -Z
          const dt = 1 / hz;
          advance(0.4);
          advance(seconds, go);
          const start = palm(), facing = toward();
          let last = start, out = 0;
          const cancel = { serving: seconds === 0.23, released: false, coming: true };
          for (let n = 1; n <= Math.ceil(0.45 * hz); n++) {
            advance(dt, cancel);
            const now = palm();
            expect(hand.key).toBe("halt");
            expect(distance(last, now) * hz).toBeLessThan(4.2);
            if (now[2] > last[2] + 0.00001) out = n * dt;
            expect(now[2] - start[2]).toBeLessThan(seconds > 0.5 ? 0.001 : 0.030);
            if (n === Math.ceil(hz / 60)) expect(toward()).toBeGreaterThan(facing);
            last = now;
          }
          expect(out).toBeLessThan(0.033);
          expect(toward()).toBeGreaterThan(0.95);
          expect(-f[base + 4]).toBeGreaterThan(0.96);
          advance(dt, go);
          expect(hand.key).toBe("wave");
          expect(distance(last, palm()) * hz).toBeLessThan(4.2);
        }
      });
    }

    it(`obeys a new request, its withdrawal and fresh approval, garage ${side}`, () => {
      const { crew, hand, advance } = stop(side);
      advance(0.3, go);
      advance(0.8, { coming: true, released: false });
      expect(crew.mode).toBe("go");
      expect(hand.key).toBe("halt");
      expect(hand.now[5]).toBeLessThan(-0.9);
      advance(1, { coming: false });
      expect(hand.free).toBe(true);
      advance(0.9, go);
      expect(hand.key).toBe("wave");
      advance(1, { released: false, home: true });
      expect(hand.free).toBe(true);
    });
  }

  for (const hz of [30, 60, 120]) {
    it(`brakes and reverses without resetting a visible arm at ${hz} Hz`, () => {
      const { crew, hand, advance } = stop(hz === 60 ? -1 : 1, hz);
      let peak = 0;
      for (let i = 0; i < hz; i++) {
        const before = hand.now.slice(0, 3);
        const repeated = i >= Math.round(0.23 * hz);
        advance(1 / hz, repeated ? { coming: true, serving: true, released: false } : go);
        expect(hand.key).toBe(repeated ? "halt" : "wave");
        peak = Math.max(peak, distance(before, hand.now) * hz);
      }
      expect(crew.mode).toBe("serve");
      expect(peak).toBeGreaterThan(2);
      expect(peak).toBeLessThan(4.2);
      expect(hand.now[7]).toBeGreaterThan(0.9);
    });
  }
});
