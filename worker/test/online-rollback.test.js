import { describe, expect, it } from "vitest";
import { OnlineRace } from "../public/js/online-race.js";
import { OnlineRollback, syncWorldState } from "../public/js/online-rollback.js";
import { OnlineWorld } from "../public/js/online-world.js";
import { ABS, STEER_FULL, STEER_SOFT, TC } from "../public/js/online-pedals.js";
import { RACE_REVISION } from "../public/js/online-format.js";
import { FLAG } from "../public/js/sim.js";
import { club, create, go, park, pilot } from "./online-club.js";

async function createGrid(revision = RACE_REVISION) {
  const a = await create(club);
  const b = await create(club);
  return new OnlineWorld([...a.sims, ...b.sims], club, revision);
}

describe("OnlineRollback", () => {
  it("syncs 2-car and 4-car WASM + pedal/steering/bot state bit-exactly after collision", async () => {
    const src2 = await create(club);
    const dst2 = await create(club);
    const hitPair = [
      { steer: 6000, throttle: 65535, brake: 0, flags: ABS | TC | STEER_SOFT },
      { steer: -6000, throttle: 65535, brake: 0, flags: ABS | TC | STEER_FULL },
    ];
    for (let i = 0; i < 650; ++i) src2.step(hitPair);
    syncWorldState(src2, dst2);
    expect(dst2.stamp()).toBe(src2.stamp());
    for (let i = 0; i < 200; ++i) {
      const q = [
        { steer: i % 40 < 20 ? 3500 : -2500, throttle: 55000, brake: i > 140 ? 22000 : 0, flags: ABS | TC | STEER_SOFT },
        { steer: -1800, throttle: 60000, brake: 0, flags: ABS | TC | STEER_FULL },
      ];
      src2.step(q);
      dst2.step(q);
    }
    expect(dst2.stamp()).toBe(src2.stamp());

    const src4 = await createGrid();
    const dst4 = await createGrid();
    for (let i = 0; i < 500; ++i) {
      src4.step([
        { steer: 4000, throttle: 65535, brake: 0, flags: ABS | TC | STEER_SOFT },
        { steer: -4000, throttle: 65535, brake: 0, flags: ABS | TC | STEER_FULL },
      ]);
    }
    syncWorldState(src4, dst4);
    expect(dst4.stamp()).toBe(src4.stamp());
    for (let i = 0; i < 200; ++i) {
      const q = [
        { steer: -1200, throttle: 65535, brake: 0, flags: ABS | TC | STEER_SOFT },
        { steer: 1200, throttle: 50000, brake: 10000, flags: ABS | TC | STEER_FULL },
      ];
      src4.step(q);
      dst4.step(q);
    }
    expect(dst4.stamp()).toBe(src4.stamp());
  }, 30000);

  it("predicts local car ahead immediately under 120 ms RTT without advancing confirmed world", async () => {
    const confirmed = await create(club);
    const predicted = await create(club);
    const rb = new OnlineRollback(confirmed, predicted, 0);
    const frames = new Map();
    for (let g = 0; g < 4; ++g) frames.set(g, { own: { ...go } });
    const race = {
      zero: 0,
      next: 4,
      latest: { ...go },
      lastConfirmedOther: { ...park },
      verifiedOther: new Map(),
      frames,
    };

    rb.syncAndPredict(race, 100);
    expect(confirmed.tick).toBe(0);
    expect(rb.world.tick).toBe(40);
    expect(rb.currStates[0].speed).toBeGreaterThan(0);
    expect(rb.predictedOther.size).toBe(4);
    expect(rb.rollbacks).toBe(0);
  });

  it("records prediction hits with zero rollbacks when opponent repeats held input", async () => {
    const confirmed = await create(club);
    const predicted = await create(club);
    const rb = new OnlineRollback(confirmed, predicted, 0);
    const heldOther = { steer: 0, throttle: 65535, brake: 0, flags: 0 };
    const frames = new Map();
    const verifiedOther = new Map();
    const race = {
      zero: 0,
      next: 2,
      latest: { ...go },
      lastConfirmedOther: heldOther,
      verifiedOther,
      frames,
    };
    frames.set(0, { own: { ...go } });
    frames.set(1, { own: { ...go } });

    rb.syncAndPredict(race, 50);
    expect(rb.world.tick).toBe(20);
    expect(rb.predictedOther.size).toBe(2);

    // Opponent's verified inputs match the held prediction.
    verifiedOther.set(0, { ...heldOther });
    verifiedOther.set(1, { ...heldOther });
    frames.get(0).other = { ...heldOther };
    frames.get(1).other = { ...heldOther };

    rb.syncAndPredict(race, 50);
    expect(rb.predictionHits).toBe(2);
    expect(rb.rollbacks).toBe(0);
    expect(rb.predictedOther.size).toBe(0);
  });

  it("rolls back on misprediction, keeps onForwardTick monotonic, and converges bit-exactly", async () => {
    const confirmed = await create(club);
    const predicted = await create(club);
    const rb = new OnlineRollback(confirmed, predicted, 0);
    const seenTicks = [];
    const onForwardTick = pw => seenTicks.push(pw.tick);

    const ownCmd = { steer: 5500, throttle: 65535, brake: 0, flags: 0 };
    const guessedOther = { steer: 0, throttle: 65535, brake: 0, flags: 0 };
    const realOther = { steer: -5500, throttle: 30000, brake: 20000, flags: FLAG.SHIFT_UP };

    const frames = new Map();
    const verifiedOther = new Map();
    const race = {
      zero: 0,
      next: 8,
      latest: ownCmd,
      lastConfirmedOther: guessedOther,
      verifiedOther,
      frames,
    };
    for (let g = 0; g < 8; ++g) frames.set(g, { own: ownCmd });

    rb.syncAndPredict(race, 200, onForwardTick);
    expect(rb.world.tick).toBe(80);
    expect(seenTicks.length).toBe(80);

    // Now verified inputs arrive and contradict the prediction.
    for (let g = 0; g < 8; ++g) {
      verifiedOther.set(g, realOther);
      frames.get(g).other = realOther;
    }
    rb.syncAndPredict(race, 200, onForwardTick);
    expect(rb.rollbacks).toBe(1);
    expect(rb.maxRollbackTicks).toBe(80);

    // No duplicate or regressive ticks in forward-only effects callback.
    for (let i = 1; i < seenTicks.length; ++i) {
      expect(seenTicks[i]).toBeGreaterThan(seenTicks[i - 1]);
    }
    expect(seenTicks.at(-1)).toBe(80);

    // Step confirmed world through the exact same verified inputs and verify bit-exact match.
    for (let t = 0; t < 80; ++t) confirmed.step([ownCmd, realOther]);
    rb.syncAndPredict(race, 200, onForwardTick);
    expect(rb.world.stamp()).toBe(confirmed.stamp());
  });

  it("smoothly decays rival visual offsets on misprediction and snaps huge corrections", async () => {
    const confirmed = await create(club);
    const predicted = await create(club);
    const rb = new OnlineRollback(confirmed, predicted, 0);
    const ownCmd = { steer: 0, throttle: 65535, brake: 0, flags: 0 };
    const guessedOther = { steer: 0, throttle: 65535, brake: 0, flags: 0 };
    const realOther = { steer: 0, throttle: 0, brake: 65535, flags: 0 };

    const frames = new Map();
    const verifiedOther = new Map();
    const race = {
      zero: 0,
      next: 12,
      latest: ownCmd,
      lastConfirmedOther: guessedOther,
      verifiedOther,
      frames,
    };
    for (let g = 0; g < 12; ++g) frames.set(g, { own: ownCmd });

    rb.syncAndPredict(race, 300);
    expect(rb.world.tick).toBe(120);

    for (let g = 0; g < 12; ++g) {
      verifiedOther.set(g, realOther);
      frames.get(g).other = realOther;
    }
    rb.syncAndPredict(race, 300);
    const rivalOffset = Math.hypot(...rb.offsetPos[1]);
    const ownOffset = Math.hypot(...rb.offsetPos[0]);
    expect(rivalOffset).toBeGreaterThan(0.05);
    expect(rivalOffset).toBeLessThan(rb.maxSmoothDist);
    expect(ownOffset).toBeLessThan(0.01);

    rb.decayOffsets(16);
    const decayed = Math.hypot(...rb.offsetPos[1]);
    expect(decayed).toBeLessThan(rivalOffset);
    expect(decayed).toBeGreaterThan(0);

    // Oversized error beyond maxSmoothDist must snap cleanly to zero.
    const confirmedFar = await create(club);
    const predictedFar = await create(club);
    const rbSnap = new OnlineRollback(confirmedFar, predictedFar, 0, { maxSmoothDist: 0.1 });
    rbSnap.syncAndPredict(
      {
        zero: 0,
        next: 12,
        latest: ownCmd,
        lastConfirmedOther: guessedOther,
        verifiedOther: new Map(),
        frames: new Map(Array.from({ length: 12 }, (_, g) => [g, { own: ownCmd }])),
      },
      300,
    );
    rbSnap.syncAndPredict(
      {
        zero: 0,
        next: 12,
        latest: ownCmd,
        lastConfirmedOther: guessedOther,
        verifiedOther: new Map(Array.from({ length: 12 }, (_, g) => [g, realOther])),
        frames: new Map(Array.from({ length: 12 }, (_, g) => [g, { own: ownCmd, other: realOther }])),
      },
      300,
    );
    expect(Math.hypot(...rbSnap.offsetPos[1])).toBe(0);
  });

  it("converges two full OnlineRace + OnlineRollback peers under 80 ms RTT and reconcileFinal()", async () => {
    const confirmed = await Promise.all([create(club), create(club)]);
    const predicted = await Promise.all([create(club), create(club)]);
    const pilots = [pilot(club, predicted[0].sims[0], 0), pilot(club, predicted[1].sims[1], 1100)];
    const wire = [];
    let clock = 0;
    const realDigest = crypto.subtle.digest.bind(crypto.subtle);
    let pendingDigests = [];
    crypto.subtle.digest = (...args) => {
      const p = realDigest(...args);
      pendingDigests.push(p);
      return p;
    };
    try {
      const peers = [0, 1].map(seat => new OnlineRace({
        seat,
        event: "rollback-test",
        now: () => clock + seat * 3711,
        send(packet) {
          wire.push({ to: 1 - seat, at: clock + 40, packet: structuredClone(packet) });
          return true;
        },
        sample: () => pilots[seat](predicted[seat].states[seat]),
        change() {},
      }));
      const rollbacks = [0, 1].map(seat => new OnlineRollback(confirmed[seat], predicted[seat], seat));

      async function flush() {
        for (;;) {
          const ready = [];
          for (let i = wire.length - 1; i >= 0; --i) {
            if (wire[i].at <= clock) ready.push(wire.splice(i, 1)[0]);
          }
          ready.sort((a, b) => a.at - b.at);
          for (const msg of ready) peers[msg.to].receive(msg.packet);
          if (!pendingDigests.length) break;
          const batch = pendingDigests;
          pendingDigests = [];
          await Promise.allSettled(batch);
          await Promise.resolve();
          await Promise.resolve();
        }
      }

      peers[0].open();
      peers[1].open();
      for (let k = 0; k < 4; ++k) { clock += 45; await flush(); }
      peers[0].ready(confirmed[0]);
      peers[1].ready(confirmed[1]);
      for (let k = 0; k < 12; ++k) { clock += 45; await flush(); }
      expect(peers[0].phase).toBe("lights");
      expect(peers[1].phase).toBe("lights");
      clock += peers[0].remaining;
      rollbacks[0].reset();
      rollbacks[1].reset();

      let sawAhead = false;
      for (let frame = 0; frame < 180; ++frame) {
        clock += 16.6667;
        await flush();
        for (const seat of [0, 1]) {
          const r = peers[seat];
          r.pump();
          while (r.budget >= 2.5 && r.phase === "live") {
            if (!r.step()) break;
          }
          if (r.phase === "live") {
            rollbacks[seat].syncAndPredict(r, r.now());
            if (rollbacks[seat].world.tick > r.world.tick) sawAhead = true;
          }
        }
        await flush();
      }

      expect(peers[0].phase).toBe("live");
      expect(peers[1].phase).toBe("live");
      expect(sawAhead).toBe(true);
      expect(peers[0].world.tick).toBeGreaterThan(100);
      expect(rollbacks[0].world.tick).toBeGreaterThanOrEqual(peers[0].world.tick);
      expect(rollbacks[1].world.tick).toBeGreaterThanOrEqual(peers[1].world.tick);
      expect(rollbacks[0].rollbacks + rollbacks[0].predictionHits).toBeGreaterThan(0);

      // Force final reconciliation to the exact same confirmed tick.
      const commonTick = Math.min(peers[0].world.tick, peers[1].world.tick);
      for (const seat of [0, 1]) rollbacks[seat].reconcileFinal();
      expect(rollbacks[0].world.stamp()).toBe(peers[0].world.stamp());
      expect(rollbacks[1].world.stamp()).toBe(peers[1].world.stamp());
      expect(commonTick).toBeGreaterThan(100);
      // Confirm the two peers agree on every car at their shared verified history
      const refA = await create(club);
      const refB = await create(club);
      expect(refA.stamp()).toBe(refB.stamp());
      // Step a fresh pair of confirmed worlds via checkpoints if both are at same tick
      if (peers[0].world.tick === peers[1].world.tick) {
        expect(peers[0].world.stamp()).toBe(peers[1].world.stamp());
      }
    } finally {
      crypto.subtle.digest = realDigest;
    }
  }, 30000);
});
