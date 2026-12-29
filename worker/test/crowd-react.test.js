import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseTrack } from "../public/js/track.js";
import { buildAmbience } from "../public/js/ambience.js";
import {
  ESCALATE, EscalatingCooldown, GRADE, HeldValue, NearMissWatch, buildCrowdZones, crowdOwner, fireChance, gradeCrash,
  makeCrashGrade, makeStandHit, probeCrowd,
} from "../public/js/crowd-react.js";

// Which crashes reach the spectators, checked against the colliders and stands of the real circuits.

const TRACKS = ["gp", "club", "week-902651"];
const TYRES = 0, ARMCO = 1, CONCRETE = 2, TREE = 3, BOULDER = 4, FOAM = 5, BOLLARD = 6, POST = 7, MAST = 8, CAR = 9, PANEL = 10, TERRAIN = 0xffff;
const worlds = {};

function makeCanvasStub() {
  const base = {
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 20 }),
    createPattern: () => ({}),
  };
  const ctx = new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return () => {};
    },
  });
  return { width: 256, height: 256, getContext: () => ctx };
}

beforeAll(() => {
  vi.stubGlobal("document", { createElement: () => makeCanvasStub() });
  for (const name of TRACKS) {
    const buf = readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url));
    const track = parseTrack(Uint8Array.from(buf).buffer);
    const ud = buildAmbience(track).userData;
    worlds[name] = {
      track, colliders: ud.worldColliders, stands: ud.crowdStands,
      zones: buildCrowdZones(track, ud.crowdStands, ud.raceDaySites?.fanZones, {
        camps: ud.raceDaySites?.rvCamps, banks: ud.banks, rails: ud.railCrowds,
      }),
    };
  }
}, 60_000);

afterAll(() => vi.unstubAllGlobals());

const newGrade = makeCrashGrade;
/** Probe and grade one contact, as reactCrowdToCrash() in app.js does. */
function crash(zones, pos, normal, kind, sev = 1.3, byPlayer = true, info = null) {
  const hit = makeStandHit();
  probeCrowd(zones, pos, hit);
  return { hit, g: gradeCrash(hit, normal, sev, kind, byPlayer, newGrade(), info) };
}
/** What app.js knows about the collider that was struck. */
const struck = (c, broken = false, approach = 28) => ({ owner: c.owner, mass: c.mass ?? 0, broken, approach });

/** [along the front, distance behind the front wall] of a point in stand `st`'s frame. */
function local(st, x, z) {
  const dx = x - st.x, dz = z - st.z;
  return [dx * st.rx + dz * st.rz, dx * st.fx + dz * st.fz];
}
const world = (st, along, lat, y = 0.5) => ({
  x: st.x + st.rx * along + st.fx * lat, y: st.y + y, z: st.z + st.rz * along + st.fz * lat,
});

/** Contact points every metre or so on the four upright faces of a box collider, with the outward normal. */
function* contacts(c) {
  const cos = Math.cos(c.yaw), sin = Math.sin(c.yaw);
  const X = { x: cos, z: -sin }, Z = { x: sin, z: cos };
  for (const [n, t, hn, ht] of [[Z, X, c.half[2], c.half[0]], [X, Z, c.half[0], c.half[2]]]) {
    for (const side of [1, -1]) {
      const steps = Math.max(2, Math.round(ht * 2));
      for (let k = 0; k <= steps; k++) {
        const s = (k / steps - 0.5) * 2 * ht * 0.98;
        yield {
          pos: { x: c.pos[0] + n.x * hn * side + t.x * s, y: c.pos[1], z: c.pos[2] + n.z * hn * side + t.z * s },
          normal: { x: n.x * side, y: 0, z: n.z * side },
        };
      }
    }
  }
}
const away = (st, n) => n.x * st.fx + n.z * st.fz; // < 0: the struck face looks at the track

function eachStand(fn) {
  for (const name of TRACKS) {
    worlds[name].zones.stands.filter((s) => !s.soft).forEach((st, i) => fn(worlds[name], st, `${name} stand ${i}`));
  }
}
/** The panels that make up the stand's own front wall. */
const frontWall = (w, st) => w.colliders.filter((c) => {
  const [a, l] = local(st, c.pos[0], c.pos[2]);
  return c.tag === "stand_panel" && Math.abs(a) < st.halfL && Math.abs(l) < 1;
});

describe("crowd zones on the real circuits", () => {
  it("describes a main stand and corner terraces facing the track", () => {
    for (const name of TRACKS) {
      const { zones, track, stands } = worlds[name];
      expect(zones.stands.filter((s) => !s.soft)).toHaveLength(stands.length);
      expect(zones.stands.filter((s) => s.isMain)).toHaveLength(1);
      expect(zones.stands.length).toBeGreaterThan(1);
      expect(zones.fans.length).toBeGreaterThan(0);
      for (const st of zones.stands) {
        expect(Math.hypot(st.fx, st.fz)).toBeCloseTo(1, 5);
        expect(Math.abs(st.rx * st.fx + st.rz * st.fz)).toBeLessThan(1e-6);
        const d = Math.min(...track.center.map((c) => Math.hypot(c[0] - st.x, c[2] - st.z)));
        const dBehind = Math.min(...track.center.map((c) => Math.hypot(c[0] - st.x - st.fx * 5, c[2] - st.z - st.fz * 5)));
        expect(dBehind).toBeGreaterThan(d);
      }
      for (const f of zones.fans) expect(Number.isFinite(f.x) && Number.isFinite(f.z)).toBe(true);
    }
  });

  it("copes with a track without stands", () => {
    const zones = buildCrowdZones(null, undefined, [null, { pos: { x: 3, y: 0, z: 4 } }]);
    expect(zones.stands).toEqual([]);
    expect(zones.fans).toMatchObject([{ x: 3, z: 4 }]);
    expect(probeCrowd(buildCrowdZones(null, null, null), { x: 0, y: 0, z: 0 }, makeStandHit())).toBe(false);
  });

  it("takes a hard hit anywhere on the front wall of any stand as a crash into the spectators", () => {
    let points = 0;
    eachStand((w, st, label) => {
      const wall = frontWall(w, st);
      const covered = wall.reduce((sum, c) => sum + 2 * c.half[0], 0);
      expect(covered / (2 * st.halfL), label).toBeGreaterThan(0.9); // no gap in front of the seats
      for (const panel of wall) {
        expect(panel.kind, label).toBe(PANEL);
        for (const { pos, normal } of contacts(panel)) {
          if (away(st, normal) > -0.9) continue;
          for (const broken of [false, true]) {
            const { hit, g } = crash(w.zones, pos, normal, panel.kind, 1.3, true, struck(panel, broken));
            expect(hit.near, label).toBe(true);
            expect(hit.prox, label).toBeGreaterThan(0.5);
            expect(g, label).toMatchObject({
              ignore: false, standCrash: true, smash: true, devastating: true, level: GRADE.HORROR, into: broken ? "stand" : "",
            });
          }
          points++;
        }
      }
    });
    expect(points).toBeGreaterThan(200);
  });

  it("knows which stand was hit along the whole length of its wall, even beside a fan zone", () => {
    // Without a stand app.js plays the fan-zone smash: no seats, no wreckage left on the wall
    const wrong = [];
    eachStand((w, st, label) => {
      for (const { pos, normal } of frontWall(w, st).flatMap((c) => [...contacts(c)])) {
        if (away(st, normal) > -0.9) continue;
        const { hit } = crash(w.zones, pos, normal, PANEL);
        if (hit.stand !== st || hit.isMain !== st.isMain || hit.fanZone) wrong.push(`${label} at ${local(st, pos.x, pos.z)[0].toFixed(0)} m`);
      }
    });
    expect(wrong).toEqual([]);
  });

  it("takes the barrier in front of a stand as part of it, but only from the track side", () => {
    eachStand((w, st, label) => {
      // Armco standing off the grass verge in front of the seats
      for (const lat of [-3, -12.6]) {
        for (const along of [-st.halfL * 0.6, 0, st.halfL * 0.6]) {
          const pos = world(st, along, lat);
          const front = { x: -st.fx, y: 0, z: -st.fz }, back = { x: st.fx, y: 0, z: st.fz };
          for (const kind of [TYRES, ARMCO]) {
            // Half way to the track there may only be tarmac on a tight layout
            if (!probeCrowd(w.zones, pos, makeStandHit())) { expect(lat, label).toBe(-12.6); continue; }
            expect(crash(w.zones, pos, front, kind).g.standCrash, label).toBe(true);
            expect(crash(w.zones, pos, back, kind).g.standCrash, label).toBe(false);
          }
        }
      }
      for (const c of w.colliders) {
        if (c.kind !== ARMCO && c.kind !== TYRES) continue;
        const [a, l] = local(st, c.pos[0], c.pos[2]);
        if (Math.abs(a) > st.halfL + 4 || l > 0 || l < -14) continue;
        for (const { pos, normal } of contacts(c)) {
          if (away(st, normal) > -0.9 || Math.abs(local(st, pos.x, pos.z)[0]) > st.halfL + 4) continue;
          expect(crash(w.zones, pos, normal, c.kind).g.standCrash, label).toBe(true);
        }
      }
    });
  });

  it("ignores the pit wall and everything else across the track from the main stand", () => {
    let checked = 0;
    for (const name of TRACKS) {
      const { zones, colliders } = worlds[name];
      const main = zones.stands.find((s) => s.isMain);
      const across = colliders.filter((c) => {
        const [a, l] = local(main, c.pos[0], c.pos[2]);
        return Math.abs(a) < main.halfL + 6 && l < -26 && l > -60 && c.kind !== TREE;
      });
      const pitWall = across.find((c) => c.kind === CONCRETE && c.half[0] > 20 && c.half[2] < 0.5);
      expect(pitWall, name).toBeDefined();
      for (const c of across) {
        for (const { pos, normal } of contacts(c)) {
          const { hit, g } = crash(zones, pos, normal, c.kind);
          expect(hit.near, name).toBe(false);
          expect(g.standCrash || g.smash || g.devastating, name).toBe(false);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(300);
  });

  it("ignores the legs of the start gantry", () => {
    let legs = 0;
    const wrong = [];
    for (const name of TRACKS) {
      const { zones, colliders } = worlds[name];
      const main = zones.stands.find((s) => s.isMain);
      for (const c of colliders) {
        const [a, l] = local(main, c.pos[0], c.pos[2]);
        if (c.kind !== CONCRETE || c.half[0] > 1 || Math.abs(a) > 2 || l > -5 || l < -28) continue;
        legs++;
        for (const { pos, normal } of contacts(c)) {
          if (crash(zones, pos, normal, c.kind).g.standCrash) wrong.push(`${name}: leg ${(-l).toFixed(1)} m in front of the seats`);
        }
      }
    }
    expect(legs).toBe(TRACKS.length * 2);
    expect([...new Set(wrong)]).toEqual([]);
  });

  it("never counts the racing surface beside a stand or fan zone", () => {
    for (const name of TRACKS) {
      const { zones, track } = worlds[name];
      const hit = makeStandHit();
      let beside = 0;
      track.center.forEach((c, i) => {
        const n = track.center[(i + 1) % track.center.length];
        const l = Math.hypot(n[0] - c[0], n[2] - c[2]) || 1;
        const sx = -(n[2] - c[2]) / l, sz = (n[0] - c[0]) / l;
        for (const k of [-0.48, -0.25, 0, 0.25, 0.48]) {
          const o = track.width[i] * k;
          const pos = { x: c[0] + sx * o, y: c[1], z: c[2] + sz * o };
          expect(probeCrowd(zones, pos, hit), `${name} ${i} ${k}`).toBe(false);
          expect(hit.stand).toBe(null);
          if (hit.prox > 0.9) beside++;
        }
      });
      expect(beside).toBeGreaterThan(20); // loud there all the same
    }
  });

  it("knows a car that drives into a camp or a fan zone is in among people", () => {
    const seen = { camp: 0, fan: 0 }, wrong = [];
    for (const name of TRACKS) {
      const w = worlds[name];
      for (const c of w.colliders) {
        const who = crowdOwner(c.owner);
        if (who !== "camp" && who !== "fan") continue;
        for (const { pos, normal } of contacts(c)) {
          const slow = crash(w.zones, pos, normal, c.kind, 0.1, true, struck(c, false, 2)).g;
          const { hit, g } = crash(w.zones, pos, normal, c.kind, 0.35, true, struck(c, true, 16));
          if (slow.into !== "" || g.into !== who || !g.standCrash || g.level !== GRADE.HORROR || g.smash) {
            wrong.push(`${name} ${c.tag} ${c.owner}: slow "${slow.into}", fast "${g.into}" level ${g.level}`);
          }
          if (hit.near) seen[who]++;
        }
      }
    }
    expect([...new Set(wrong)]).toEqual([]);
    expect(seen.camp).toBeGreaterThan(200);
    expect(seen.fan).toBeGreaterThan(200);
  });

  it("does not mistake the sponsor sign in front of a corner terrace for its wall", () => {
    let signs = 0;
    eachStand((w, st, label) => {
      if (st.isMain) return;
      for (const c of w.colliders) {
        const [a, l] = local(st, c.pos[0], c.pos[2]);
        if (c.kind !== FOAM || Math.abs(a) > st.halfL || l > 0 || l < -14) continue;
        signs++;
        for (const { pos, normal } of contacts(c)) {
          const { hit, g } = crash(w.zones, pos, normal, c.kind, 1.5);
          expect(hit.near, label).toBe(true); // it really does stand there
          expect(g, label).toMatchObject({ ignore: true, standCrash: false, smash: false, devastating: false });
        }
      }
    });
    expect(signs).toBeGreaterThanOrEqual(5);
  });
});

describe("probeCrowd geometry", () => {
  // Straight track along x, a stand 12 m to the +z side
  const track = { center: Array.from({ length: 101 }, (_, i) => [i * 4 - 200, 0, 0]), width: new Array(101).fill(12) };
  const stand = { base: [0, 0, 12], right: [1, 0, 0], fwdOut: [0, 0, 1], L: 40, depth: 8, tiers: 7, stepD: 1.06, stepH: 0.49, isMain: true };
  const zones = buildCrowdZones(track, [stand], [{ pos: [100, 0, 20] }]);
  const at = (x, z) => { const hit = makeStandHit(); probeCrowd(zones, { x, y: 0, z }, hit); return hit; };

  it("covers the verge, the wall and the seats, not the far side, the ends or the back", () => {
    for (const [x, z] of [[0, 11.5], [0, 7], [-23, 11], [23, 11], [0, 19]]) expect(at(x, z).near, `${x},${z}`).toBe(true);
    for (const [x, z] of [[0, 5], [0, -5], [0, -8], [0, -20], [25, 11], [-25, 11], [0, 24]]) expect(at(x, z).near, `${x},${z}`).toBe(false);
    const hit = at(5, 9);
    expect(hit.stand).toBe(zones.stands[0]);
    expect(hit.isMain).toBe(true);
    expect(hit.lat).toBeCloseTo(-3, 6);
    expect(hit.dist).toBeCloseTo(Math.hypot(5, 3), 6);
  });

  it("finds a fan zone from its own side of the track only", () => {
    const hit = at(100, 9);
    expect(hit.near && hit.fanZone).toBe(true);
    expect(hit.stand).toBe(null);
    expect(hit.prox).toBeGreaterThanOrEqual(0.6);
    expect(at(100, -1).near).toBe(false);
    expect(at(100, 43).near).toBe(false);
  });

  it("fades the loudness with distance and clears a reused result", () => {
    let last = Infinity;
    for (let x = 0; x <= 190; x += 10) {
      const p = at(-x, -8).prox;
      expect(p).toBeLessThanOrEqual(last);
      last = p;
    }
    expect(at(0, 11).prox).toBe(1);
    expect(last).toBeLessThan(0.05);
    const hit = makeStandHit();
    probeCrowd(zones, { x: 0, y: 0, z: 11 }, hit);
    expect(hit.near).toBe(true);
    expect(probeCrowd(zones, { x: -5000, y: 0, z: 0 }, hit)).toBe(false);
    expect(hit).toEqual(makeStandHit());
  });
});

describe("gradeCrash", () => {
  const stand = { fx: 0, fz: 1 };
  const near = { ...makeStandHit(), near: true, stand, lat: -0.4 };
  const toTrack = { x: 0, y: 0, z: -1 };
  const grade = (over = {}) => {
    const o = { hit: near, normal: toTrack, sev: 1.3, kind: CONCRETE, byPlayer: true, ...over };
    return gradeCrash(o.hit, o.normal, o.sev, o.kind, o.byPlayer, newGrade());
  };
  const NOTHING = { ignore: true, standCrash: false, smash: false, devastating: false, level: GRADE.NOTHING, into: "" };
  const HEARD = { ignore: false, standCrash: false, smash: false, devastating: false, level: GRADE.SERIOUS, into: "" };
  const FULL = { ignore: false, standCrash: true, smash: true, devastating: true, level: GRADE.HORROR, into: "" };

  it("sorts every collider kind", () => {
    for (const kind of [TYRES, ARMCO, CONCRETE]) expect(grade({ kind }), kind).toEqual(FULL);
    for (const kind of [FOAM, BOLLARD, POST]) expect(grade({ kind }), kind).toEqual(NOTHING);
    for (const kind of [TREE, BOULDER, MAST, CAR, TERRAIN]) expect(grade({ kind }), kind).toEqual(HEARD);
  });

  it("scales with severity and leaves the smashing to the player's own car", () => {
    expect(grade({ sev: 0.29 })).toEqual(NOTHING);
    expect(grade({ sev: NaN })).toEqual(NOTHING);
    expect(grade({ sev: 0.3 })).toEqual({ ...FULL, smash: false, devastating: false, level: GRADE.TAP });
    expect(grade({ sev: 0.5 })).toEqual({ ...FULL, devastating: false, level: GRADE.HARD });
    expect(grade({ sev: 0.8 })).toEqual({ ...FULL, devastating: false, level: GRADE.SERIOUS });
    expect(grade({ sev: 1.04 })).toEqual({ ...FULL, devastating: false, level: GRADE.SERIOUS });
    expect(grade({ sev: 1.05 })).toEqual(FULL);
    expect(grade({ byPlayer: false })).toEqual({ ...FULL, smash: false, devastating: false, level: GRADE.SERIOUS });
  });

  it("needs a barrier face that looks back at the track", () => {
    expect(grade({ hit: makeStandHit() })).toEqual(HEARD);
    expect(grade({ normal: { x: 0, y: 0, z: 1 } })).toEqual(HEARD); // the far side of the wall
    expect(grade({ normal: { x: 1, y: 0, z: 0 } })).toEqual(HEARD); // its end
    expect(grade({ normal: { x: 0, y: 1, z: -0.1 } })).toEqual(HEARD); // landed on top
    expect(grade({ normal: { x: 0.8, y: 0, z: -0.6 } })).toEqual(FULL); // glancing
    expect(grade({ normal: null })).toEqual(FULL);
    // A fan zone has no front of its own
    expect(grade({ hit: { ...makeStandHit(), near: true, fanZone: true }, normal: { x: 0, y: 0, z: 1 } })).toEqual(FULL);
  });

  it("keeps the seats intact behind a caught strike but recognises an actual breach", () => {
    const out = newGrade();
    for (const kind of [TYRES, ARMCO, CONCRETE]) {
      gradeCrash(near, toTrack, 1.7, kind, true, out, { heldBarrier: true, approach: 88 });
      expect(out).toMatchObject({ level: GRADE.SERIOUS, smash: false, devastating: false, standCrash: false, into: "" });
      gradeCrash(near, toTrack, 1, PANEL, true, out, { owner: "stand:1", approach: 35, broken: true });
      expect(out).toMatchObject({ level: GRADE.HORROR, smash: true, devastating: true, into: "stand" });
    }
  });

  it("overwrites every field of a reused result", () => {
    const out = gradeCrash(near, toTrack, 1.3, CONCRETE, true, newGrade());
    expect(gradeCrash(makeStandHit(), toTrack, 0.1, FOAM, true, out)).toBe(out);
    expect(out).toEqual(NOTHING);
    gradeCrash(makeStandHit(), null, 0.9, POST, true, out, { owner: "camp:0", approach: 20, broken: true, mass: 30 });
    expect(out.into).toBe("camp");
    expect(gradeCrash(near, toTrack, 0.1, FOAM, true, out)).toEqual(NOTHING);
  });

  describe("driving in among people", () => {
    const MOVABLE = 10;
    const into = (owner, over = {}) => {
      const o = { kind: FOAM, sev: 0.4, byPlayer: true, mass: 20, broken: true, approach: 9, hit: makeStandHit(), ...over };
      return gradeCrash(o.hit, toTrack, o.sev, o.kind, o.byPlayer, newGrade(), { owner, ...o });
    };

    it("counts even when the car hardly felt it", () => {
      // A folding table and an awning weigh nothing, but there is a family around them
      for (const kind of [FOAM, POST, MOVABLE]) {
        expect(into("camp:1", { kind, sev: 0.16 }), kind).toEqual({ ...HEARD, standCrash: true, into: "camp" });
      }
      expect(into("fan:0").into).toBe("fan");
      expect(into("camp:1", { approach: 3.9, sev: 0.16 })).toEqual(NOTHING); // rolling up against it
      expect(into("camp:1", { approach: undefined, sev: 0.16 })).toEqual(NOTHING);
    });

    it("is a disaster at speed, or when something heavy goes over", () => {
      expect(into("camp:1", { approach: 14 }).level).toBe(GRADE.HORROR);
      expect(into("camp:1", { approach: 13.9 }).level).toBe(GRADE.SERIOUS);
      expect(into("camp:0", { kind: MOVABLE, mass: 6000, approach: 10 }).devastating).toBe(true);
      expect(into("camp:0", { kind: MOVABLE, mass: 6000, approach: 10, broken: false }).devastating).toBe(false);
      expect(into("camp:0", { kind: MOVABLE, mass: 6000, approach: 10, byPlayer: false }).devastating).toBe(false);
    });

    it("breaks seats only where there are seats", () => {
      const panel = { kind: MOVABLE, mass: 4000, approach: 24, sev: 1.1 };
      expect(into("stand:0", { ...panel, hit: near })).toEqual({ ...FULL, into: "stand" });
      expect(into("rail:0", { ...panel, hit: { ...near, stand: { ...stand, soft: true } } }).smash).toBe(false);
      expect(into("camp:0", panel).smash).toBe(false);
    });

    it("treats a stand panel that holds as the wall it is", () => {
      const panel = { kind: MOVABLE, mass: 4000, broken: false, hit: near };
      expect(into("stand:0", { ...panel, approach: 5, sev: 0.23 })).toEqual(NOTHING); // leaning on it
      expect(into("stand:0", { ...panel, approach: 9, sev: 0.41 })).toMatchObject({ standCrash: true, smash: false, level: GRADE.TAP, into: "" });
      expect(into("stand:0", { ...panel, approach: 18, sev: 0.82 })).toMatchObject({ standCrash: true, smash: true, devastating: false });
      expect(into("stand:0", { ...panel, approach: 18, sev: 0.82, hit: makeStandHit() }).standCrash).toBe(false);
    });

    it("leaves trackside furniture that belongs to nobody alone", () => {
      for (const owner of [undefined, null, "", "medical", "pit", "campsite:1", 3]) {
        expect(into(owner, { approach: 40 }), String(owner)).toEqual(NOTHING);
        expect(crowdOwner(owner)).toBe("");
      }
    });
  });

  it("sets fire to some of the worst crashes, not all of them", () => {
    expect(fireChance(GRADE.SERIOUS, 1.04, "", false)).toBe(0);
    expect(fireChance(GRADE.HORROR, 1.05, "", false)).toBeCloseTo(0.02);
    expect(fireChance(GRADE.HORROR, 1.5, "", false)).toBeGreaterThan(0.05);
    expect(fireChance(GRADE.HORROR, 9, "", false)).toBeLessThanOrEqual(0.12); // most crashes do not burn
    expect(fireChance(GRADE.HORROR, 9, "", false, 0)).toBe(0); // what the hit did to the tank decides, if it is known
    expect(fireChance(GRADE.HORROR, 9, "", false, 1)).toBe(0);
    expect(fireChance(GRADE.SERIOUS, 0.9, "", false, 2)).toBe(1);
    expect(fireChance(GRADE.HORROR, 0.2, "camp_chair", true)).toBe(0); // a chair at speed is horror, not fuel
    expect(fireChance(GRADE.SERIOUS, 0.2, "grill", true)).toBeGreaterThan(0.4);
    expect(fireChance(GRADE.SERIOUS, 0.2, "grill", false)).toBe(0); // nudged, still standing
  });
});

describe("camps, banks and people at the rail", () => {
  // Track along +x with its centre on z = 0; everybody on the +z side
  const track = { center: Array.from({ length: 81 }, (_, i) => [(i - 40) * 2.5, 0, 0]), width: Array(81).fill(12) };
  const zones = buildCrowdZones(track, null, null, {
    camps: [{ pos: [0, 0, 26] }, { pos: [60, 0, 26] }],
    banks: [{ base: [-40, 0, 17], sh: [0, 0, 1], out: 1, L: 30, depth: 9, rows: 6 }],
    rails: [{ base: [-80, 0, 16], sh: [0, 0, -1], out: -1, L: 20, rows: 2 }],
  });
  const at = (x, z) => { const hit = makeStandHit(); probeCrowd(zones, { x, y: 0, z }, hit); return hit; };

  it("knows which camp was hit, from its own side of the track only", () => {
    expect(at(2, 22)).toMatchObject({ near: true, camp: 0, stand: null, fanZone: false });
    expect(at(58, 30)).toMatchObject({ near: true, camp: 1 });
    expect(at(2, -10).near).toBe(false);
    expect(at(0, 3).near).toBe(false); // still on the tarmac
    expect(at(30, 26).near).toBe(false); // between the two
  });

  it("treats a bank and a rail crowd as people without a wall of their own", () => {
    const bank = at(-40, 15.5), rail = at(-80, 14.5);
    expect(bank.stand).toMatchObject({ soft: true, fx: 0, fz: 1 });
    expect(rail.stand).toMatchObject({ soft: true, fz: 1 });
    // The rail in front of them is hit hard: they run, but there are no seats to break
    const g = gradeCrash(bank, { x: 0, y: 0, z: -1 }, 1.2, ARMCO, true, newGrade());
    expect(g).toMatchObject({ standCrash: true, smash: false, devastating: true, level: GRADE.HORROR });
    expect(at(-40, -8).near).toBe(false);
  });

  it("copes with incomplete descriptions", () => {
    const z = buildCrowdZones(track, null, null, { camps: [null, {}], banks: [{}], rails: undefined });
    expect(z.stands).toEqual([]);
    expect(z.camps).toEqual([]);
    expect(probeCrowd({ center: [], width: [], stands: [], fans: [] }, { x: 0, y: 0, z: 0 }, makeStandHit())).toBe(false);
  });
});

describe("EscalatingCooldown", () => {
  it("lets one event through per interval, or a clearly harder one", () => {
    const cd = new EscalatingCooldown(0.6);
    expect(cd.allow(10, 0.5)).toBe(true);
    expect(cd.allow(10.1, 0.5)).toBe(false);
    expect(cd.allow(10.2, 0.5 * ESCALATE)).toBe(false);
    expect(cd.allow(10.3, 0.5 * ESCALATE + 0.01)).toBe(true);
    // Measured from the harder hit now, in time and in strength
    expect(cd.allow(10.4, 0.7)).toBe(false);
    expect(cd.allow(10.65, 0.7)).toBe(false);
    expect(cd.allow(10.91, 0.3)).toBe(true);
    expect(cd.allow(10.95, 0.42)).toBe(true); // 0.42 > 0.3 x 1.35: the bar came down again
    cd.reset();
    expect(cd.allow(10.96, 0.01)).toBe(true);
  });
});

describe("HeldValue", () => {
  it("commits a change once it has held, and remembers the old value", () => {
    const h = new HeldValue(0.5);
    h.reset(4);
    expect(h.update(3, 1)).toBe(false);
    expect(h.update(3, 1.49)).toBe(false);
    expect(h.value).toBe(4);
    expect(h.update(3, 1.5)).toBe(true);
    expect([h.prev, h.value]).toEqual([4, 3]);
    expect(h.update(3, 9)).toBe(false);
  });

  it("stays silent while two cars swap back and forth", () => {
    const h = new HeldValue(0.5);
    h.reset(1);
    let changes = 0;
    for (let t = 0; t < 20; t += 0.1) if (h.update(Math.floor(t / 0.3) % 2 ? 2 : 1, t)) changes++;
    expect(changes).toBe(0);
    // A new contender restarts the clock
    expect(h.update(3, 30)).toBe(false);
    expect(h.update(2, 30.4)).toBe(false);
    expect(h.update(2, 30.8)).toBe(false);
    expect(h.update(2, 30.95)).toBe(true);
    expect(h.prev).toBe(1);
  });

  it("remembers a quiet spell that covered any part of the change, and only that change", () => {
    const h = new HeldValue(0.5);
    const change = (value, t, quiets) => { quiets.forEach((q, i) => h.update(value, t + i * 0.3, q)); return h.quiet; };
    h.reset(1);
    expect(change(2, 0, [true, false, false])).toBe(true); // pit stop ended while it was pending
    expect(h.value).toBe(2);
    expect(change(3, 10, [false, true, false])).toBe(true);
    expect(change(4, 20, [false, false, false])).toBe(false);
    expect(change(5, 30, [true])).toBe(true);
    h.update(4, 30.2, true); // came back: nothing happened
    expect(change(5, 40, [false, false, false])).toBe(false);
    h.update(6, 50, true);
    h.reset(null);
    expect([h.value, h.prev, h.quiet]).toEqual([null, null, false]);
  });
});

describe("NearMissWatch", () => {
  const drive = (w, from, to, risky, near = true) => {
    const fired = [];
    for (let k = Math.round(from * 100); k < Math.round(to * 100); k++) if (w.update(k / 100, risky, near)) fired.push(k / 100);
    return fired;
  };

  it("fires once, 0.4 s after a scare that did not end in a crash", () => {
    const w = new NearMissWatch();
    expect(drive(w, 0, 1, false)).toEqual([]);
    expect(drive(w, 1, 1.2, true)).toEqual([]);
    const fired = drive(w, 1.2, 5, false);
    expect(fired).toHaveLength(1);
    expect(fired[0]).toBeGreaterThanOrEqual(1.39);
    expect(fired[0]).toBeLessThan(1.45);
  });

  it("stays quiet after a crash, away from people, during its cooldown and in one endless slide", () => {
    const w = new NearMissWatch();
    drive(w, 0, 0.2, true);
    w.crash();
    expect(drive(w, 0.2, 3, false)).toEqual([]);
    expect(drive(w, 3, 3.2, true, false)).toEqual([]);
    expect(drive(w, 3.2, 5, false, true)).toEqual([]);

    expect(drive(w, 5, 20, true)).toHaveLength(1); // one slide, one gasp, however long it lasts
    drive(w, 20, 21, false);
    expect(drive(w, 21, 22, true)).toHaveLength(1);
    drive(w, 22, 23, false);
    expect(drive(w, 23, 24, true)).toEqual([]); // six seconds' rest
    drive(w, 24, 29, false);
    expect(drive(w, 29, 30, true)).toHaveLength(1);

    drive(w, 40, 40.1, true);
    w.reset();
    expect(drive(w, 40.1, 42, false)).toEqual([]);
  });
});
