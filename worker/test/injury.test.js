import { describe, expect, it } from "vitest";
import {
  CARE, CrashRecorder, FULL_GEAR, GEAR, HOW, Harm, LEVELS, REGION, SETTING, STATE, WAYS, chance, conditionOf, deathRisk, escapeTime, fuelFire,
  giveOf, gradeOf, holdsOut, injuriesOf, injuriesShown, load, loadsOf, makeBlow, mildCondition, newsOf, pulse, riskOf, seedOf, severeRisk, strike, timeOut, verdict, wayOf,
} from "../public/js/injury.js";

const TYRES = 0, RAIL = 1, CONCRETE = 2, TREE = 3, CAR = 9;
const N = 3000;
/** Share of N people for whom f is true after the blow. */
function share(blow, f, gear = FULL_GEAR) {
  let n = 0; const h = new Harm();
  for (let i = 0; i < N; i++) if (f(h.reset("t", i % 7, gear).hit(makeBlow({ ...blow, tick: 100 + i * 13 })))) n++;
  return n / N;
}
const dead = (h) => h.worstGrade >= 6;
const has = (id, ais = 2) => (h) => h.injuries.some((i) => i.id === id && i.ais >= ais);

describe("the pulse of a blow", () => {
  it("follows v² / 2d and 2d / v", () => {
    const p = pulse(30, 1);
    expect(p.mean).toBeCloseTo(45.9, 1);
    expect(p.peak).toBeCloseTo(91.7, 1);
    expect(p.time).toBeCloseTo(0.0667, 3);
  });
  it("rises with speed and falls with the way to stop in, without a jump", () => {
    let last = 0;
    for (let v = 0.5; v < 90; v += 0.5) {
      const l = load(v, wayOf(1.6, v) + 0.12);
      expect(l).toBeGreaterThan(last);
      expect(l - last).toBeLessThan(6);
      expect(load(v, wayOf(2.2, v) + 0.12)).toBeLessThan(l);
      last = l;
    }
  });
});

describe("what is known about real crashes", () => {
  it("nine of ten drivers walk away from 50 g, more than eight from 70 g, and nobody dies", () => {
    // 16 % of the recorded open-wheel hits of 50 g and more hurt the head, before the better pads
    for (const kind of [TYRES, RAIL, CONCRETE]) for (const [peak, least] of [[50, 0.92], [70, 0.81]]) {
      let v = 1; while (pulse(v, wayOf(giveOf(kind) + 0.95, v) + 0.12).peak < peak) v += 0.1;
      expect(share({ front: v, kind, z: 2 }, (h) => h.canWalk && h.rank <= 1)).toBeGreaterThan(least);
      expect(share({ front: v, kind, z: 2 }, dead)).toBe(0);
    }
  });
  it("a few live through more than 200 g, but badly hurt", () => {
    const v = 58, p = pulse(v, wayOf(giveOf(CONCRETE) + 0.95, v) + 0.12);
    expect(p.peak).toBeGreaterThan(200);
    expect(share({ front: v, kind: CONCRETE, z: 2 }, (h) => h.worstGrade < 6)).toBeGreaterThan(0.6);
    expect(share({ front: v, kind: CONCRETE, z: 2 }, (h) => h.rank >= 3)).toBeGreaterThan(0.9);
  });
  it("without head and neck restraint the skull breaks from about 40 to 60 g on", () => {
    const at = (peak, gear) => { // speed into a rail that gives this peak
      let v = 5; while (pulse(v, wayOf(giveOf(RAIL) + 0.95, v) + 0.12).peak < peak) v += 0.1;
      return share({ front: v, kind: RAIL, z: 2 }, (h) => h.ais(REGION.HEAD) >= 5, gear);
    };
    const none = { ...FULL_GEAR, neck: 0 };
    expect(at(25, none)).toBeLessThan(0.02);
    expect(at(60, none)).toBeGreaterThan(0.15);
    expect(at(80, none)).toBeGreaterThan(0.6);
    expect(at(80, FULL_GEAR)).toBeLessThan(0.005);
  });
  it("below the 18 g of a medical warning light one in some hundreds is worse than bruised, as in reality, and nobody seriously", () => {
    let v = 1; while (pulse(v, wayOf(giveOf(CONCRETE) + 0.95, v) + 0.12).peak < 18) v += 0.1;
    expect(share({ front: v, kind: CONCRETE, z: 2 }, (h) => h.rank <= 1)).toBeGreaterThan(0.99);
    expect(share({ front: v, kind: CONCRETE, z: 2 }, (h) => h.rank >= 3)).toBe(0);
  });
  it("full speed: tyres nearly always survived, with broken feet and legs rather than unhurt; bare concrete mostly fatal", () => {
    expect(share({ front: 76, kind: TYRES, z: 2 }, dead)).toBeLessThan(0.05);
    expect(share({ front: 60, kind: TYRES, z: 2 }, has("brain"))).toBeGreaterThan(0.1);
    expect(share({ front: 76, kind: TYRES, z: 2 }, (h) => h.ais(REGION.LEGS) >= 2)).toBeGreaterThan(0.5);
    expect(share({ front: 76, kind: CONCRETE, z: 2 }, dead)).toBeGreaterThan(0.5);
  });
  it("head injury by g as recorded in open-wheel cars: 1.6 % of the hits below 50 g, 16 % from there on; less today", () => {
    // 374 recorded crashes 1996 to 2003, mean 50.6 g without and 79.6 g with a head injury; the pads round the head have been better since
    const at = (g) => share({ rear: 9, side: 9, kind: CONCRETE, z: -1.9, peak: g }, has("brain"));
    expect(at(30)).toBeLessThan(0.016); expect(at(80)).toBeGreaterThan(0.03); expect(at(80)).toBeLessThan(0.17); expect(at(120)).toBeGreaterThan(at(80));
  });
  it("struck in the cockpit by a car at 218 km/h: mostly fatal; the car that strikes breaks feet and legs; the same hit at the engine does neither", () => {
    expect(share({ side: 29.3, kind: CAR, z: 0, peak: 81.8 }, dead)).toBeGreaterThan(0.4);
    expect(share({ side: 29.3, kind: CAR, z: -1.8 }, dead)).toBeLessThan(0.005);
    expect(share({ front: 31, kind: CAR, z: 2.3, peak: 65.1 }, (h) => h.ais(REGION.LEGS) >= 2)).toBeGreaterThan(0.5);
    expect(share({ front: 31, kind: CAR, z: 2.3, peak: 65.1 }, dead)).toBeLessThan(0.02);
  });
  it("g on the car says nothing about something that meets the head", () => {
    const crane = { front: 35, kind: CONCRETE, z: 0.4, peak: 58.8 };
    expect(share(crane, dead)).toBeLessThan(0.02); expect(share({ ...crane, high: true }, dead, { ...FULL_GEAR, halo: 0 })).toBeGreaterThan(0.9);
    expect(share({ ...crane, high: true, front: 25 }, dead)).toBeLessThan(0.02); // with a halo
  });
  it("230 km/h into a wall at 30 degrees is a concussion or a sore ankle, straight into it the end", () => {
    const v = 230 / 3.6, flat = { front: v * 0.25, side: v * 0.433, kind: CONCRETE, z: 1.9, peak: 75 };
    expect(share(flat, (h) => h.rank >= 3)).toBeLessThan(0.03); expect(share(flat, (h) => h.rank === 2)).toBeGreaterThan(0.08);
    expect(share({ front: v, kind: CONCRETE, z: 2.2 }, dead)).toBeGreaterThan(0.6);
  });
  it("the side of the cockpit is the worst place, and a tree the worst thing to meet there", () => {
    const at = (b) => share(b, (h) => h.rank >= 3);
    expect(at({ side: 28, kind: TREE, narrow: true, z: 0.1 })).toBeGreaterThan(at({ side: 28, kind: CONCRETE, z: 0.1 }) + 0.1);
    expect(at({ side: 28, kind: CONCRETE, z: 0.1 })).toBeGreaterThan(at({ side: 28, kind: CONCRETE, z: 1.8 }) + 0.3);
    expect(at({ front: 28, kind: CONCRETE, z: 2 })).toBeLessThan(0.02);
    expect(share({ side: 60, kind: TREE, narrow: true, z: 0.1 }, dead)).toBeGreaterThan(0.9);
  });
  it("on foot: the published risk of death and of severe injury", () => {
    for (const [v, p] of [[37, 0.1], [51, 0.25], [68, 0.5], [80, 0.75], [93, 0.9]]) expect(deathRisk(v)).toBeCloseTo(p, 2);
    for (const [v, p] of [[26, 0.1], [37, 0.25], [50, 0.5], [63, 0.75], [74, 0.9]]) expect(severeRisk(v)).toBeCloseTo(p, 2);
    for (let v = 0; v < 200; v++) { expect(deathRisk(v + 1)).toBeGreaterThanOrEqual(deathRisk(v)); expect(severeRisk(v)).toBeGreaterThanOrEqual(deathRisk(v)); }
  });
});

describe("the same person, the same blow", () => {
  const SHAPES = [
    (v) => ({ front: v, kind: RAIL, z: 2 }), (v) => ({ side: v, kind: CONCRETE, z: 0.1 }), (v) => ({ side: v * 0.7, front: v * 0.7, kind: TREE, narrow: true, z: 0.8 }),
    (v) => ({ rear: v, kind: TYRES, z: -2 }), (v) => ({ roof: v, kind: 0xffff, z: 0 }), (v) => ({ front: v, kind: 9, high: true, z: 0.4 }), (v) => ({ up: v, front: v * 0.3, kind: 0xffff }),
  ];
  it("is never better off at a higher speed, and nothing jumps", () => {
    for (const make of SHAPES) for (let who = 0; who < 12; who++) {
      let last = 0;
      for (let v = 1; v < 85; v += 1) {
        const g = new Harm().reset(5, who).hit(makeBlow({ ...make(v), tick: 77 })).worstGrade;
        expect(g).toBeGreaterThanOrEqual(last - 1e-9);
        expect(g - last).toBeLessThan(1.6); // of a scale of six
        last = g;
      }
    }
  });
  it("is never worse off with more protection", () => {
    const some = [0, 0.4, 1];
    for (const make of SHAPES) for (const k of GEAR) for (const v of [8, 20, 40, 70]) {
      for (const base of [FULL_GEAR, { ...FULL_GEAR, cell: 0.3, halo: 0.5, headrest: 0.2 }]) {
        const L = some.map((x) => Float64Array.from(loadsOf(makeBlow(make(v)), { ...base, [k]: x })));
        for (let r = 0; r < WAYS.length; r++) { expect(L[1][r]).toBeLessThanOrEqual(L[0][r] + 1e-9); expect(L[2][r]).toBeLessThanOrEqual(L[1][r] + 1e-9); }
      }
    }
  });
  it("needs every single piece of the gear in some crash", () => {
    const need = { cell: SHAPES[1](26), belts: SHAPES[0](40), neck: SHAPES[0](40), halo: SHAPES[5](30), helmet: { side: 50, kind: RAIL, z: 1.8 }, headrest: SHAPES[1](24) };
    for (const [k, b] of Object.entries(need)) expect(share(b, (h) => h.worstGrade >= 3, { ...FULL_GEAR, [k]: 0 }), k).toBeGreaterThan(share(b, (h) => h.worstGrade >= 3) + 0.15);
  });
  it("ends the same in the lap and in its replay, and not the same for everybody", () => {
    const once = (track, tick, who) => { const h = new Harm().reset(track, who).hit(makeBlow({ front: 62, kind: RAIL, z: 2, tick })); return [...h.grade, h.arm, h.leg, h.out].join(); };
    expect(once("a", 4000, 0)).toBe(once("a", 4000, 0));
    const all = new Set(); for (let i = 0; i < 20; i++) { all.add(once("a", 4000 + i, 0)); all.add(once("a", 4000, i + 1)); all.add(once("b" + i, 4000, 0)); }
    expect(all.size).toBeGreaterThan(55);
    expect(seedOf(916942)).toBe(916942);
    let sum = 0; for (let i = 0; i < 20000; i++) { const u = chance(3, i, 0); expect(u).toBeGreaterThanOrEqual(0); expect(u).toBeLessThan(1); sum += u; }
    expect(sum / 20000).toBeCloseTo(0.5, 1);
  });
  it("adds a second blow to the first, and a damaged car protects less", () => {
    const b = makeBlow({ front: 45, side: 10, kind: RAIL, z: 2, tick: 9 });
    const one = new Harm().reset(1, 0).hit(b), g = one.worstGrade;
    const two = one.hit(makeBlow({ ...b, tick: 400 }));
    expect(two.worstGrade).toBeGreaterThan(g);
    expect(two.hit(makeBlow({ front: 3, kind: RAIL, z: 2, tick: 800 })).worstGrade).toBeGreaterThanOrEqual(g);
    const hard = new Harm().reset(1, 0).hit(makeBlow({ side: 40, front: 50, roof: 12, kind: CONCRETE, high: true, z: 0.2 }));
    for (const k of ["cell", "headrest", "halo", "helmet"]) { expect(hard.gear[k], k).toBeLessThan(0.9); expect(hard.gear[k]).toBeGreaterThanOrEqual(0); }
  });
});

describe("one blow out of many ticks", () => {
  const still = [0, 0, 0, 1];
  const impact = (o = {}) => [{ colliderKind: TYRES, flags: 0, impulse: 1000, localPos: [0, 0, 2.1], ...o }];
  /** Feed velocities, one per tick; contact on the ticks where hit(i) says so. */
  function feed(rec, speeds, hit, quat = still, o) {
    const out = [];
    for (let i = 1; i < speeds.length; i++) {
      const b = rec.step(i, { linVel: speeds[i - 1] }, { linVel: speeds[i], quat }, hit(i) ? impact(o) : []);
      if (b) out.push({ ...b });
    }
    const last = rec.flush(); if (last) out.push({ ...last });
    return out;
  }
  const g = 9.81 / 400;
  it("adds up a stop over 40 ticks into one blow of the full speed", () => {
    const v = Array.from({ length: 200 }, (_, i) => [0, 0, i < 10 ? 50 : Math.max(0, 50 - (i - 9) * 1.25)]);
    const b = feed(new CrashRecorder(), v, (i) => i >= 10 && i < 50);
    expect(b).toHaveLength(1);
    expect(b[0].front).toBeCloseTo(50, 0);
    expect(b[0]).toMatchObject({ kind: TYRES, tick: 10, high: false, narrow: false });
    expect(b[0].side).toBe(0);
  });
  it("counts only the speed that was lost in a glancing hit", () => {
    const v = Array.from({ length: 200 }, (_, i) => [i < 10 ? 12 : Math.max(-1, 12 - (i - 9) * 1), -i * g, 70 - Math.min(20, Math.max(0, i - 9)) * 0.2]);
    const [b] = feed(new CrashRecorder(), v, (i) => i >= 10 && i < 24, still, { colliderKind: RAIL });
    expect(b.side).toBeCloseTo(13, 0); expect(b.front).toBeLessThan(5); expect(b.up).toBeLessThan(0.5);
    expect(b.left).toBe(true); // thrown to its right, so the rail is on its left
  });
  it("takes nothing from braking, gravity or loose things among themselves", () => {
    const v = Array.from({ length: 400 }, (_, i) => [0, -i * g, 70 - i * 0.12]); // 5 g on the brakes, falling
    expect(feed(new CrashRecorder(), v, (i) => i === 5)).toHaveLength(0);
    const w = Array.from({ length: 100 }, (_, i) => [0, 0, i < 10 ? 50 : 0]);
    expect(feed(new CrashRecorder(), w, () => true, still, { flags: 0x10 })).toHaveLength(0);
  });
  it("keeps two hits apart and turns them into the car's axes", () => {
    const v = Array.from({ length: 400 }, (_, i) => [i < 200 ? 0 : -Math.min(8, i - 200), 0, i < 10 ? 40 : Math.max(20, 40 - (i - 9))]);
    const b = feed(new CrashRecorder(), v, (i) => (i >= 10 && i < 30) || (i >= 200 && i < 210), [0, Math.SQRT1_2, 0, Math.SQRT1_2]); // the nose points along +x
    expect(b).toHaveLength(2);
    expect(b[0].side).toBeCloseTo(20, 0); expect(b[0].front).toBeLessThan(0.5);
    expect(b[1].front).toBeCloseTo(8, 0);
  });
  it("does not allocate a new blow for every hit", () => {
    const rec = new CrashRecorder(), v = Array.from({ length: 100 }, (_, i) => [0, 0, i < 10 ? 30 : 0]);
    let a = null, b = null;
    for (const k of [0, 1]) for (let i = 1; i < v.length; i++) { const o = rec.step(i, { linVel: v[i - 1] }, { linVel: v[i], quat: still }, i === 10 ? impact() : null); if (o) { if (k) b = o; else a = o; } }
    expect(a).not.toBeNull(); expect(a).toBe(b);
  });
});

describe("fire, smoke and time", () => {
  const burn = (sec, f, s = 0, gear = FULL_GEAR) => { const h = new Harm().reset(1, 0, gear); for (let t = 0; t < sec && !h.gone; t += 0.1) h.heat(0.1, f, s); return h; };
  it("gives about thirty seconds in overalls before it is serious, and not for ever", () => {
    const none = { ...FULL_GEAR, extinguisher: 0 };
    expect(burn(12, 1, 0, none).rank).toBeLessThanOrEqual(1);
    expect(burn(28, 1, 0, none)).toMatchObject({ gone: false, rank: 2 });
    expect(burn(70, 1, 0, none)).toMatchObject({ gone: true, cause: "fire", level: "dead" });
    expect(burn(10, 1, 0, { ...none, overalls: 0 }).gone).toBe(true);
    expect(burn(40, 1).burn).toBeLessThan(burn(40, 1, 0, none).burn); // the bottle on board
  });
  it("smoke takes the senses first", () => {
    const h = burn(75, 0, 1);
    expect(h.gone).toBe(false); expect(h.awake).toBe(false);
    expect(burn(140, 0, 1)).toMatchObject({ gone: true, cause: "smoke" });
    expect(burn(60, 0, 1, { ...FULL_GEAR, helmet: 0 }).gone).toBe(true);
  });
  it("lets an unhurt driver climb out of a burning car in time", () => {
    for (let u = 0; u <= 1; u += 0.1) { expect(escapeTime(u)).toBeGreaterThanOrEqual(7); expect(escapeTime(u)).toBeLessThanOrEqual(12); expect(burn(escapeTime(u, true), 1).rank).toBeLessThan(3); }
  });
  it("wakes the lightly hurt, loses the critical without help and keeps most of them with it", () => {
    let woke = 0, kept = 0, lost = 0, critical = 0;
    for (let i = 0; i < 400; i++) {
      const make = (o) => new Harm().reset(9, i).hit(makeBlow({ kind: CONCRETE, z: 2, tick: i, ...o }));
      const a = make({ side: 45, kind: RAIL, z: 1.8 });
      if (a.out > 0 && a.out < Infinity && a.rank < 4) { for (let t = 0; t < 200; t++) a.time(1); if (a.awake) woke++; else critical = NaN; }
      const hard = { front: 52 + (i % 14) }, b = make(hard);
      if (b.rank !== 4 || b.worstGrade < 5 || b.worstGrade >= 6) continue;
      critical++;
      const c = make(hard);
      for (let t = 0; t < 1500; t++) { b.time(1, CARE.NONE); c.time(1, t < 25 ? CARE.NONE : CARE.MEDIC); }
      if (b.gone) lost++; if (!c.gone) kept++;
    }
    expect(woke).toBeGreaterThan(20);
    expect(critical).toBeGreaterThan(30);
    expect(lost / critical).toBeGreaterThan(0.95);
    expect(kept / critical).toBeGreaterThan(0.5);
  });
  it("what the medics are told about his chances is what happens", () => {
    const seen = { 4: [0, 0, 0], 5: [0, 0, 0] }; let said = {};
    for (let i = 0; i < 9000; i++) for (const care of [1, 0]) {
      const v = 30 + (i % 40), h = new Harm().reset("x", i).hit(makeBlow({ ...[{ front: v, kind: CONCRETE, z: 2.2 }, { side: v * 0.8, kind: RAIL, z: 1.5 }, { side: 20 + v * 0.2, kind: CAR }, { rear: v * 1.2, kind: CONCRETE, z: -2 }][i % 4], tick: 5 })), a = Math.floor(h.worstGrade);
      if (a !== 4 && a !== 5) break;
      const c = conditionOf(h); said[a] = [c.lives, c.alone];
      for (let t = 0; t < 1800 && !h.gone; t += 5) h.time(5, care && t > 90 ? CARE.MEDIC : CARE.NONE);
      seen[a][0] += care; if (!h.gone) seen[a][2 - care]++;
    }
    for (const a of [4, 5]) for (const i of [0, 1]) expect(Math.abs(seen[a][i + 1] / seen[a][0] - said[a][i])).toBeLessThan(0.13);
  });
  it("splits the fuel system only in a very hard hit at tank or engine", () => {
    const fires = (b) => { let n = 0; for (let i = 0; i < N; i++) if (fuelFire(makeBlow({ ...b, tick: i }), 1) >= 2) n++; return n / N; };
    expect(fires({ front: 40, kind: TYRES, z: 2 })).toBe(0);
    expect(fires({ side: 18, kind: RAIL, z: -0.5 })).toBe(0);
    expect(fires({ front: 75, kind: RAIL, z: 2 })).toBeLessThan(0.02);
    expect(fires({ side: 50, kind: TREE, narrow: true, z: -0.6 })).toBeGreaterThan(0.05);
    expect(fires({ side: 70, kind: TREE, narrow: true, z: -0.6 })).toBeLessThan(0.4);
  });
});

describe("kinds of injury follow the kind of crash", () => {
  const top = (blow) => { const n = new Map(); for (let i = 0; i < N; i++) for (const j of new Harm().reset("k", i % 7).hit(makeBlow({ ...blow, tick: 100 + i * 13 })).injuries) if (j.ais >= 2) n.set(j.part, (n.get(j.part) ?? 0) + 1); return [...n].sort((a, b) => b[1] - a[1]).map((x) => x[0]); };
  it("tail first the back, nose first the feet and legs, flat on its floor the back, sideways head and chest", () => {
    expect(top({ rear: 24, kind: RAIL, z: -2.2 })[0]).toBe("back");
    expect(["foot", "leg"]).toContain(top({ front: 30, kind: CAR, z: 2.3 })[0]);
    expect(top({ up: 7, kind: 0xffff })[0]).toBe("back");
    expect(["head", "chest"]).toContain(top({ side: 24, kind: RAIL, z: 1.5 })[0]);
  });
  it("rolling over alone is mostly harmless", () => {
    let hurt = 0; for (let i = 0; i < N; i++) { const h = new Harm().reset("r", i); for (let k = 0; k < 4; k++) h.hit(makeBlow({ [k % 2 ? "up" : "roof"]: 4, side: 3, spin: 9, kind: 0xffff, tick: 500 + k * 200 })); if (h.rank >= 2) hurt++; }
    expect(hurt / N).toBeLessThan(0.1); expect(hurt / N).toBeGreaterThan(0.005);
  });
  it("the side of the blow is the side of the injury, most of the time", () => {
    let near = 0, all = 0; for (let i = 0; i < N; i++) for (const j of new Harm().reset("s", i).hit(makeBlow({ side: 26, left: true, kind: CONCRETE, z: 0.1, tick: i })).injuries) if (j.side) { all++; if (j.side === 1) near++; }
    expect(all).toBeGreaterThan(N); expect(near / all).toBeGreaterThan(0.75);
  });
  it("the chance a curve gives is the share that is hurt", () => {
    const k = WAYS.findIndex((w) => w.id === "brain"); let n = 0; for (let i = 0; i < 20000; i++) if (gradeOf(k, 60, chance(3, i, 0, 100 + k)) >= 2) n++;
    expect(n / 20000).toBeCloseTo(riskOf("brain", 2, 60), 2);
  });
  it("two of ten thousand race-ending crashes kill, and never a light one", () => {
    expect(share({ front: 12, kind: CONCRETE, z: 2 }, (h) => h.rank >= 3)).toBeLessThan(0.002); expect(share({ side: 14, kind: CONCRETE, z: 1.6 }, dead)).toBe(0);
  });
});

describe("words and hand-over", () => {
  const after = (o, who = 0) => new Harm().reset(2, who).hit(makeBlow({ kind: RAIL, z: 2, tick: 5, ...o }));
  it("names only what the rescue and the driver's scene know", () => {
    const known = ["ok", "winded", "dizzy", "limp", "hurt", "unconscious", "dead"];
    for (let i = 0; i < 300; i++) {
      const h = after({ front: 5 + (i % 80), side: (i * 7) % 30, tick: i }, i % 5), c = conditionOf(h);
      expect(known).toContain(c.name); expect(LEVELS).toContain(c.level);
      if (c.walk) expect(c.awake).toBe(true);
      if (!c.awake || c.level === "serious") expect(c.carry).toBe(true);
      if (c.arm) expect(h.ais(REGION.ARMS)).toBeGreaterThanOrEqual(2);
    }
    expect(conditionOf(after({ front: 6 }))).toMatchObject({ name: "ok", awake: true, walk: true, carry: false, collar: false });
  });
  it("says one plain line, a reason when there is one, and nothing after a knock", () => {
    expect(verdict(after({ front: 6 }))).toEqual([]);
    const seen = new Set();
    for (let i = 0; i < 1500; i++) {
      const h = after([{ front: i % 80 }, { front: i % 80, kind: TYRES }, { side: (i % 60), z: 0.1, kind: CONCRETE }, { front: i % 60, high: true, kind: RAIL }][i % 4], i % 11);
      const v = verdict(h, { race: true });
      expect(v.length).toBeLessThanOrEqual(2);
      for (const l of v) { seen.add(l); expect(l).toMatch(/^[A-Z]/); expect(l).not.toMatch(/[!.]$|undefined|NaN|\d/); expect(l.length).toBeLessThan(90); }
      if (h.rank === 5 || h.cause === "blow") expect(v[0]).toBe("You did not survive this crash");
    }
    const text = [...seen].join("\n");
    for (const want of ["The halo took the hit from the barrier", "The tyre wall gave way", "Out for about a month", "You walked away with"]) expect(text).toContain(want);
  });
  it("speaks soberly about others", () => {
    for (const f of [5, 25, 50, 70, 80]) { const t = newsOf(after({ front: f }), "Car 14"); expect(t).toMatch(/^Car 14 /); expect(t).not.toMatch(/!|dead|killed|\d g/); }
  });
  it("names the worst injury first", () => {
    const h = new Harm().reset(1), set = (o) => { h.deg.fill(0); h.on.fill(0); for (const [id, g, side] of o) { const k = WAYS.findIndex((w) => w.id === id); h.deg[k] = g; h.on[k] = side; h.grade[WAYS[k].region] = g; } h._list(); };
    set([["hand", 2.1, 1], ["brain", 2.3, 0], ["ribs", 1.2, 0]]);
    expect(injuriesOf(h)).toBe("concussion and a broken left wrist");
    h.grade.fill(0); set([["ribs", 1.4, 0]]);
    expect(verdict(Object.assign(h, { speed: 20 }))[0]).toBe("You walked away with bruised ribs");
    for (let k = 0; k < WAYS.length; k++) { const n = WAYS[k].half.length; expect(WAYS[k].names).toHaveLength(Math.min(6, n + 1)); expect(WAYS[k].days).toHaveLength(Math.min(6, n + 1)); expect(gradeOf(k, 1e6)).toBeLessThan(n + 1.01); }
  });
  it("tells the medics everything they need, and it fits together", () => {
    const seen = { exit: new Set(), first: new Set(), how: new Set() };
    for (let i = 0; i < 4000; i++) {
      const v = 4 + (i % 70), h = after([{ front: v }, { rear: v, z: -2.2 }, { side: v * 0.6, z: 0.2, left: i % 8 < 4 }, { up: v * 0.25, kind: 0xffff }, { roof: v * 0.15, spin: 9, kind: 0xffff }, { front: v, kind: CAR }][i % 6], i % 13 + i), c = conditionOf(h);
      expect(["alone", "helped", "board", "at once", "cut"]).toContain(c.exit); seen.exit.add(c.exit); seen.first.add(c.first); if (c.how) { expect(HOW).toContain(c.how); seen.how.add(c.how); }
      expect(c.injuries.length > 0).toBe(c.part !== ""); for (const j of c.injuries) { expect(j.name).not.toMatch(/%|undefined|  /); expect(j.days).toBeGreaterThanOrEqual(0); }
      if (c.level === "unhurt") expect(c).toMatchObject({ exit: "alone", urgent: 0, lives: 1, days: 0 });
      if (!c.awake) { expect(c.fainted).toBe(true); expect(c.urgent).toBe(3); expect(c.wakesIn).toBeGreaterThan(0); }
      if (c.injuries.some((j) => j.id === "spine" && j.ais >= 2)) { expect(c.collar).toBe(true); expect(c.exit).not.toBe("alone"); }
      if (c.arm) expect(c.injuries.some((j) => (j.part === "hand" || j.part === "arm") && j.side === c.arm)).toBe(true);
      expect(c.alone).toBeLessThanOrEqual(c.lives);
    }
    expect(seen.exit.size).toBe(5); expect([...seen.first].length).toBeGreaterThan(5); for (const w of ["front", "rear", "side", "floor", "roll"]) expect([...seen.how]).toContain(w);
    expect(timeOut(2)).toBe(""); expect(timeOut(90)).toBe("about three months");
  });
});

describe("people on foot", () => {
  const every = (o, f) => { let n = 0; for (let i = 0; i < 2000; i++) if (f(strike(o, (i + 0.5) / 2000))) n++; return n / 2000; };
  it("a child is never struck, hurt or killed, whatever comes", () => {
    for (const v of [1, 10, 40, 90]) for (const mass of [0.5, 20, 800]) for (const high of [0, 0.5, 1]) for (let u = 0; u < 1; u += 0.05) {
      expect(strike({ v, mass, high, child: true }, u)).toMatchObject({ state: STATE.NONE, ais: 0, down: false, push: 0 });
    }
  });
  it("a car or a wheel at speed can kill, a foam board bruises", () => {
    expect(every({ v: 25 }, (s) => s.state === STATE.DEAD)).toBeGreaterThan(0.75);
    expect(every({ v: 3 }, (s) => s.state === STATE.DEAD)).toBeLessThan(0.01);
    expect(every({ v: 35, mass: 14, high: 0.95 }, (s) => s.ais >= 4)).toBeGreaterThan(0.6);
    expect(every({ v: 35, mass: 14, high: 0.2 }, (s) => s.state === STATE.DEAD)).toBeLessThan(0.05);
    expect(every({ v: 30, mass: 4, hard: 0.15 }, (s) => s.ais <= 1)).toBe(1);
  });
  it("a barrier in front takes it, a brush is less than a full hit, faster is never better", () => {
    expect(every({ v: 40, cover: 1 }, (s) => s.state === STATE.NONE)).toBe(1);
    for (let u = 0.02; u < 1; u += 0.07) for (const mass of [6, 25, 800]) {
      let last = 0;
      for (let v = 1; v < 80; v += 2) {
        const a = strike({ v, mass }, u), g = strike({ v, mass, graze: 1 }, u);
        expect(a.ais).toBeGreaterThanOrEqual(last); expect(g.ais).toBeLessThanOrEqual(a.ais); last = a.ais;
      }
    }
  });
  it("help in minutes matters for the worst, not for the rest", () => {
    expect(holdsOut(6, 0.5)).toBe(0); expect(holdsOut(5, 0)).toBeGreaterThan(60); expect(holdsOut(5, 1)).toBeLessThan(400);
    expect(holdsOut(4, 0)).toBeGreaterThan(holdsOut(5, 1)); expect(holdsOut(3, 0)).toBe(Infinity);
  });
});

describe("the setting", () => {
  const store = (v) => ({ getItem: (k) => (k === SETTING ? v : null) });
  it("shows injuries unless somebody has switched them off", () => {
    expect(injuriesShown(store(null))).toBe(true); expect(injuriesShown(store("shown"))).toBe(true); expect(injuriesShown(store("hidden"))).toBe(false);
    expect(injuriesShown({ getItem() { throw new Error("blocked"); } })).toBe(true); expect(injuriesShown(undefined)).toBe(true);
  });
  it("switched off, a driver is shaken at worst and the page says nothing about injuries", () => {
    for (let i = 0; i < 200; i++) {
      const h = new Harm().reset(3, i).hit(makeBlow({ front: 78, side: 20, kind: CONCRETE, z: 0.4 })), c = mildCondition(h);
      expect(c).toMatchObject({ awake: true, walk: true, carry: false, trapped: false }); expect(["ok", "winded", "dizzy", "limp"]).toContain(c.name);
      expect(verdict(h, { shown: false })).toEqual(["You walked away from this crash"]);
    }
  });
});
