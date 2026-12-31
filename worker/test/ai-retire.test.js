// Rivals whose race ends early: they coast onto the verge, stay there, drop to the bottom of the standings
// and the others get past; rescue cautions and parked rescue vehicles slow and steer the field.
import { existsSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AIRaceManager, buildLocalFallbackGrid, CAR_HALF_L, CAR_HALF_W } from "../public/js/ai-race.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";

const DT = 1 / 400;
beforeEach(() => { // the same grid and the same drivers on every run
  let a = 1;
  vi.spyOn(Math, "random").mockImplementation(() => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; });
});
afterEach(() => { vi.restoreAllMocks(); });
const TRACKS = ["gp", "club", "week-902651"].filter((t) => existsSync(new URL(`../../assets/tracks/${t}/track.bin`, import.meta.url)));
const cache = new Map();
function load(name) {
  if (!cache.has(name)) {
    const b = readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url));
    const track = parseTrack(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    cache.set(name, { track, layout: buildWorldLayout(track) });
  }
  return cache.get(name);
}

function startRace(name, { cars = 6, laps = 4, onIncident = null } = {}) {
  const { track, layout } = load(name);
  const m = new AIRaceManager(track, { pitLane: null, onIncident });
  m.setWorldColliders(layout.worldColliders);
  m.setupRace(buildLocalFallbackGrid({ gridSize: cars, laps, skill: 0.85 }), { laps, gridSize: cars });
  m.goGreen();
  return m;
}

/** The player drives the centre line at a fixed share of the reference speed, far enough away to be left alone. */
function player(m, { v = 40, s = 0, lat = 0 } = {}) {
  const st = { pos: [0, 0, 0], linVel: [0, 0, 0], quat: [0, 0, 0, 1], s, lat, v };
  st.step = (dt) => {
    st.s = (st.s + st.v * dt) % m.geom.totalLen;
    const cum = m.geom.cumS;
    let i = st.i ?? 0;
    while (i < m.geom.S - 1 && cum[i + 1] <= st.s) i++;
    if (cum[i] > st.s) { i = 0; while (i < m.geom.S - 1 && cum[i + 1] <= st.s) i++; }
    st.i = i;
    const c = m.track.center[i], t = m.track.tangent[i], f = st.s - cum[i];
    const yaw = Math.atan2(t[0], t[2]);
    st.pos[0] = c[0] + t[0] * f + m.geom.sideX[i] * st.lat;
    st.pos[1] = c[1] + 0.8;
    st.pos[2] = c[2] + t[2] * f + m.geom.sideZ[i] * st.lat;
    st.linVel[0] = t[0] * st.v; st.linVel[2] = t[2] * st.v;
    st.quat[1] = Math.sin(yaw / 2); st.quat[3] = Math.cos(yaw / 2);
  };
  st.step(0);
  return st;
}

const run = (m, p, seconds, each) => {
  for (let i = 0; i < seconds * 400; i++) { p.step(DT); m.stepPhysics(DT, null, p, false, 0); if (each && each(i * DT) === false) return; }
};
const halfAt = (m, c) => { let i = 0; while (i < m.geom.S - 1 && m.geom.cumS[i + 1] <= c.s) i++; return m.track.width[i] * 0.5; };

describe("a rival that has come to a stop behind a broken-down car", () => {
  // Seen in a race of 20 laps: 6.4 m behind the wreck, 2 m beside its middle, his speed limit was nothing at all, and
  // without speed no wheel steers. He stood there until the flag.
  it.each([[6.4, 2.0], [12, 0], [9, 1]])("%f m behind it and %f m beside its middle he creeps round and drives on", (behind, beside) => {
    const m = startRace("gp", { cars: 4, laps: 4 }), [him, wreck] = m.cars, half = 0.5 * m.track.width[m.idxAt(1400)], st = player(m, { v: 0, s: 300 });
    for (let k = 0; k < 400 * 5; k++) { st.step(DT); m.stepPhysics(DT, null, st, false, 0); }
    expect(m._retire(wreck, 1, 1)).toBe(true);
    for (let k = 0; k < 400 * 45; k++) {
      // The wreck stays on the edge of the road, as it does where the verge is too narrow
      Object.assign(wreck, { s: 1400, lat: -half + 0.2, v: 0, vLat: 0 });
      if (k === 0) Object.assign(him, { s: 1400 - behind, lat: -half + 0.2 + beside, v: 0, vLat: 0, totalDist: 1400 - behind, spinTimer: 0 });
      m.stepPhysics(DT, null, st, false, 0);
      if (him.s > 1500) break;
    }
    expect(him.s).toBeGreaterThan(1500);
    expect(him.retired).toBe(false);
  });
});

describe("rivals that retire", () => {
  it.each(TRACKS)("coast off the road, stop clear of barriers and stay there (%s)", (name) => {
    for (const when of [9, 14, 21, 27, 33]) {
      const events = [];
      const m = startRace(name, { onIncident: (e) => events.push({ type: e.type, index: e.index, pos: [...e.pos] }) });
      const p = player(m, { v: 30 });
      run(m, p, when);
      const c = m.cars[2];
      expect(m._retire(c, 2, 1.0, 1, 0, 2)).toBe(true);
      let maxStep = 0, prev = [...c.pos];
      run(m, p, 25, () => { maxStep = Math.max(maxStep, Math.hypot(c.pos[0] - prev[0], c.pos[2] - prev[2])); prev = [...c.pos]; });
      expect(c.v).toBe(0);
      const half = halfAt(m, c);
      expect(Math.abs(c.lat)).toBeGreaterThan(half - 0.6); // off the racing line, usually fully off the tarmac
      expect(Math.abs(c.lat)).toBeLessThanOrEqual(half + 3.0);
      expect(m._spotBlocked(c.pos[0], c.pos[2], 0.9)).toBe(false);
      expect(maxStep).toBeLessThan(0.25); // no jumps: 0.25 m in one 400 Hz tick would be 100 m/s
      expect(events.filter((e) => e.index === 2).map((e) => e.type)).toEqual(["ai_retired", "ai_stopped"]); // the others race on, and may well crash too
      const at = [...c.pos];
      run(m, p, 5);
      expect(Math.hypot(c.pos[0] - at[0], c.pos[2] - at[2])).toBeLessThan(0.01);
    }
  }, 240_000);

  it("never retires more than two, never on the last lap, and always leaves a rival running", () => {
    const m = startRace("gp");
    const p = player(m, { v: 30 });
    run(m, p, 6);
    const ended = m.cars.map((c, i) => m._retire(c, i, 1)).filter(Boolean).length;
    expect(ended).toBe(2);
    const last = startRace("gp");
    run(last, player(last, { v: 30 }), 6);
    last.playerLap = last.totalLaps;
    expect(last._retire(last.cars[0], 0, 1)).toBe(false);
    const duel = startRace("gp");
    run(duel, player(duel, { v: 30 }), 6);
    duel.cars.length = 2;
    expect(duel.cars.map((c, i) => duel._retire(c, i, 1)).filter(Boolean)).toHaveLength(1);
  });

  it("puts retired cars last with no gap, and the rest of the field gets past the wreck", () => {
    const m = startRace("gp");
    const p = player(m, { v: 30 });
    run(m, p, 10);
    const lead = m.cars.reduce((a, c, i) => (c.totalDist > m.cars[a].totalDist ? i : a), 0);
    m._retire(m.cars[lead], lead, 1.0);
    run(m, p, 40);
    const wreck = m.cars[lead];
    for (const [i, c] of m.cars.entries()) if (i !== lead) expect(c.totalDist).toBeGreaterThan(wreck.totalDist + 100);
    const rows = m.getStandings();
    expect(rows.at(-1).id).toBe(wreck.profile.id);
    expect(rows.at(-1).retired).toBe(true);
    expect(rows.at(-1).gapSec).toBe(0);
    expect(rows.filter((r) => r.retired)).toHaveLength(1);
  });

  it("ends a rival's race after a very hard hit from the player, but not after a normal shunt", () => {
    const hit = (closing) => {
      const m = startRace("gp");
      const p = player(m, { v: 30 });
      run(m, p, 8);
      const c = m.cars[0];
      p.s = (c.s - 4.0 + m.geom.totalLen) % m.geom.totalLen; p.i = 0; p.lat = c.lat; p.v = c.v + closing;
      p.step(0);
      m.contactCooldowns.fill(0);
      m.stepPhysics(DT, null, p, false, 0);
      return c;
    };
    expect(hit(20).retired).toBe(true);
    const light = hit(6);
    expect(light.retired).toBe(false);
    expect(light.damage).toBeGreaterThan(0);
  });

  it("can be lifted and taken away by the crane, after which nothing hits it", () => {
    const m = startRace("gp");
    const p = player(m, { v: 30 });
    run(m, p, 8);
    m._retire(m.cars[1], 1, 1);
    run(m, p, 20);
    expect(m.setWreckPose(1, { x: 1, y: 5, z: 2 })).toBe(true);
    run(m, p, 1);
    expect(m.cars[1].pos).toEqual([1, 5, 2]);
    expect(m.removeWreck(1)).toBe(true);
    expect(m.setWreckPose(1, { x: 0, y: 0, z: 0 })).toBe(false);
    expect(m.setWreckPose(0, { x: 0, y: 0, z: 0 })).toBe(false); // only wrecks can be moved
  });

  it("starts clean in the next race", () => {
    const m = startRace("gp");
    const p = player(m, { v: 30 });
    run(m, p, 8);
    m._retire(m.cars[1], 1, 1);
    m.setRescueCaution({ level: 2, s: 100, lat: 0 });
    m.setupRace(buildLocalFallbackGrid({ gridSize: 6, laps: 4, skill: 0.85 }), { laps: 4, gridSize: 6 });
    expect(m.retiredCount).toBe(0);
    expect(m.vsc.active).toBe(false);
    expect(m.cars.some((c) => c.retired || c.wreck)).toBe(false);
    expect(m._rescueLevel).toBe(0);
  });
});

describe("rescue scenes and the field", () => {
  it("withdraws the move between two rivals when the safety car comes out", () => {
    const m = startRace("gp", { cars: 8, laps: 10 }), p = player(m);
    m._alone = true;
    m.raceElapsedMs = 50_000;
    const L = m.geom.totalLen;
    for (const [i, c] of m.cars.entries()) {
      const s = L * .36 + (i === 0 ? -12 : i === 1 ? 0 : i * 95);
      const lap = i === 0 ? 3 : 2;
      Object.assign(c, { s, lap, totalDist: (lap - 1) * L + s, v: 22, launchElapsed: 6 });
    }
    run(m, p, .12);
    expect(m.cars[1].blueFlagTimer).toBeGreaterThan(0);
    expect(m.callSafetyCar()).toBe(true);
    run(m, p, .32);
    expect(m.sc.on).toBe(true);
    expect(m.cars[1].blueFlagTimer).toBe(0);
    expect(m.rivalContacts).toBe(0);
  });

  it.each([["club", .5, -1], ["gp", .2, 1]])("clears a rescue vehicle before yielding to a leader on wet %s", (name, fraction, side) => {
    const m = startRace(name), { track, geom: g } = m;
    m.cars.length = 1;
    m.raceElapsedMs = 50_000;
    m.setWet(true);
    const i = Math.round(g.S * fraction), s = g.cumS[i], lat = side * (track.width[i] / 2 - 1.8);
    const [x, , z] = track.center[i], t = track.tangent[i], yaw = Math.atan2(t[0], t[2]);
    const truck = { active: true, x: x + g.sideX[i] * lat, z: z + g.sideZ[i] * lat, yaw, halfW: 1.1, halfL: 2.4 };
    m.setObstacles([truck]);
    m.setRescueCaution({ level: 1, s });
    const c = m.cars[0], p = player(m, { s: s - 57, v: 18, lat: -side * 2.4 });
    Object.assign(c, { compound: "W", s: s - 40, totalDist: g.totalLen + s - 40, lap: 2,
      lat: 0, targetLat: 0, v: 24, launchElapsed: 6, launchBite: 1, blueFlagTimer: 2.4 });
    m.playerLap = 3;
    m.playerTotalDist = 2 * g.totalLen + p.s;
    m.playerHintIdx = m.idxAt(p.s);
    m.playerPrevProgress = p.s / g.totalLen;
    let min = Infinity;
    run(m, p, 4, () => {
      if (Math.abs(c.s - s) < CAR_HALF_L + truck.halfL + .5) {
        // Project the whole car onto the truck's lateral axis.
        const width = Math.abs(Math.cos(c.yaw - yaw)) * CAR_HALF_W + Math.abs(Math.sin(c.yaw - yaw)) * CAR_HALF_L;
        const across = (truck.x - c.pos[0]) * g.sideX[i] + (truck.z - c.pos[2]) * g.sideZ[i];
        min = Math.min(min, side * across - truck.halfW - width);
      }
      return c.s < s + 10;
    });
    expect(c.s).toBeGreaterThan(s + CAR_HALF_L + truck.halfL);
    expect(Number.isFinite(min)).toBe(true);
    expect(min).toBeGreaterThan(0);
  });

  it.each([
    ["wreck", 89, true, true],   // across the timing line, outside the avoidance horizon
    ["wreck", 90, false, true],  // only the defending car has reached the yellow
    ["wreck", -9, true, false],  // the attacker still has a metre to go
    ["wreck", -10, false, false],
    ["removed", 40, false, false],
    ["spin", 84, true, true],
    ["recovered", 84, false, false],
  ])("respects the steward flag (%s at %d m)", (kind, gap, chaserYellow, aheadYellow) => {
    const m = startRace("gp", { cars: 4 }), [chaser, ahead, casualty] = m.cars;
    const L = m.geom.totalLen, s = L - 40;
    run(m, player(m), 5); // all cars have cleared the launch delay
    Object.assign(chaser, { s, totalDist: s, v: 40, atkOn: true, atkIdx: ahead.idx, atkPhase: 1, atkLook: 0.1, atkWay: 100 });
    Object.assign(ahead, { s: s + 12, totalDist: s + 12, v: 40, defendTimer: 1, defendLat: 3 });
    Object.assign(casualty, { s: (s + gap) % L, totalDist: s + gap, v: kind === "recovered" ? 35 : 0 });
    casualty.lat = halfAt(m, casualty) + 1.7;
    if (kind === "spin" || kind === "recovered") casualty.spinTimer = kind === "spin" ? 1 : 0.4;
    else {
      expect(m._retire(casualty, casualty.idx, 1)).toBe(true);
      if (kind === "removed") m.removeWreck(casualty.idx);
    }
    expect(m.isYellowAt(chaser.s)).toBe(chaserYellow);
    expect(m.isYellowAt(ahead.s)).toBe(aheadYellow);
    run(m, player(m, { s: 300 }), DT);
    expect(chaser.atkOn).toBe(!chaserYellow);
    expect(ahead.defendTimer > 0).toBe(!aheadYellow);
    expect(ahead.targetLat === ahead.defendLat).toBe(!aheadYellow);
  });

  it("holds the virtual safety car while vehicles are on the road, but never for half the race", () => {
    const m = startRace("gp");
    m.onRadio = vi.fn();
    const p = player(m, { v: 20 });
    run(m, p, 6);
    m._vscCooldownSec = 30; // a scene must not have to wait for the normal cooldown
    m.setRescueCaution({ level: 2, s: 300, lat: 6 });
    expect(m.vsc.active).toBe(true);
    const out = () => m.onRadio.mock.calls.filter(([t, source, code]) =>
      source === "race-control" && code === "vsc" && /^Virtual safety car\. Slow down/.test(t)).length;
    const hold = (sec) => run(m, p, sec, () => { m.setRescueCaution({ level: 2, s: 300, lat: 6 }); });
    hold(22);
    expect(m.vsc.active).toBe(true);
    hold(23); // the crew is still busy, but from here a local yellow has to do
    expect(m.vsc.active).toBe(false);
    expect(m._rescueLevel).toBe(1);
    expect(out()).toBe(1);
    // The next incident gets its own, and it ends soon after the vehicles have left the road
    m.setRescueCaution({ level: 0, s: 0, lat: 0 });
    hold(5);
    expect(m.vsc.active).toBe(true);
    expect(out()).toBe(2);
    m.setRescueCaution({ level: 1, s: 300, lat: 6 });
    run(m, p, 4);
    expect(m.vsc.active).toBe(false);
  });

  it.each(TRACKS)("steers the field round a rescue vehicle that takes part of the road (%s)", (name) => {
    const m = startRace(name);
    const p = player(m, { v: 12 });
    run(m, p, 12);
    // On a straight piece ahead of everybody, 1.3 m of truck on the tarmac
    const front = Math.max(...m.cars.map((c) => c.s));
    let i = 0;
    while (m.geom.cumS[i] < (front + 220) % m.geom.totalLen) i++;
    const half = m.track.width[i] * 0.5, lat = half + 1.1 - 1.3;
    const c = m.track.center[i], t = m.track.tangent[i];
    const ob = { active: true, x: c[0] + m.geom.sideX[i] * lat, z: c[2] + m.geom.sideZ[i] * lat, yaw: Math.atan2(t[0], t[2]), halfL: 3.0, halfW: 1.1 };
    const s0 = m.geom.cumS[i];
    let closest = Infinity, passed = 0;
    const seen = new Set();
    run(m, p, 45, (tm) => {
      if (Math.round(tm * 400) % 7 === 0) m.setObstacles([ob], 7 * DT);
      m.setRescueCaution({ level: 1, s: s0, lat });
      m.cars.forEach((a, k) => {
        const ds = a.s - s0;
        if (Math.abs(ds) < 4.5 && a.pitPhase === "track") { closest = Math.min(closest, lat - 1.1 - a.lat); if (!seen.has(k)) { seen.add(k); passed++; } }
      });
    });
    expect(passed).toBeGreaterThanOrEqual(4);
    expect(closest).toBeGreaterThan(0.95); // half a car's width: nobody touches it
  }, 240_000);
});

describe("a player who cannot go on", () => {
  const race = (name) => {
    const events = [], m = startRace(name, { laps: 1, cars: 4 });
    m.onLapProgress = (e) => events.push({ ...e, at: m.raceElapsedMs / 1000 });
    return { m, events };
  };

  it("is given a result once the others are home", () => {
    const { m, events } = race("gp"), p = player(m, { v: 0, s: 400, lat: 12 });
    run(m, p, 400, () => m.phase === "racing");
    const first = Math.min(...m.cars.filter((c) => c.finished).map((c) => c.finishTimeMs)) / 1000;
    expect(events.map((e) => e.seconds ?? e.type)).toEqual([15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, "race_finished"]);
    expect(events[0]).toMatchObject({ type: "last_call", home: true });
    expect(events[0].at - first).toBeCloseTo(10, 0);
    expect(events[15].at - first).toBeCloseTo(25, 0);
    const me = m.getStandings("ME").find((r) => r.isPlayer);
    expect(me).toMatchObject({ retired: true, finished: false, finishTimeMs: null });
    expect(m.getStandings("ME").filter((r) => r.finished).every((r) => r.pos < me.pos)).toBe(true);
    m.setupRace(buildLocalFallbackGrid({ gridSize: 4, laps: 1, skill: 0.85 }), { laps: 1, gridSize: 4 });
    expect(m.getStandings("ME").find((r) => r.isPlayer).retired).toBe(false);
  }, 120_000);

  it("may drive on in the last second", () => {
    const { m, events } = race("gp"), p = player(m, { v: 0, s: 400, lat: 0 });
    run(m, p, 400, () => m.phase === "racing" && events.at(-1)?.seconds !== 1);
    expect(events.at(-1).seconds).toBe(1);
    const rest = player(m, { v: 8, s: 400, lat: 0 }), told = events.length;
    run(m, rest, 20, () => m.phase === "racing");
    expect(m.phase).toBe("racing");
    expect(events.length).toBe(told);
  }, 120_000);

  it("is left alone while still driving, however slowly", () => {
    const { m, events } = race("gp"), p = player(m, { v: 6, s: 5, lat: 0 });
    run(m, p, 300, () => events.length === 0);
    expect(events).toEqual([]);
    expect(m.cars.some((c) => c.finished)).toBe(true);
    expect(m.phase).toBe("racing");
  }, 120_000);
});
