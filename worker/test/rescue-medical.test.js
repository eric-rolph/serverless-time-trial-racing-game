import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import * as models from "../public/js/rescue-models.js";
import * as space from "../public/js/crew-space.js";
import * as rescue from "../public/js/rescue.js";
import { KIND, chooseScene, dice } from "../public/js/rescue-medical.js";
import { broadcastPlan, filmPass, resetBroadcastDirector } from "../public/js/presentation.js";
import { BONES } from "../public/js/driver-figure.js";
import { crash, crashKind, DrawnWreck, makeRig, overlaps, Person, readPerson, solidsNear } from "../../tools/crew_clip.mjs";

// What happens to a hurt driver: which scene, that it is always the same one, that nobody is left behind, and that
// it can be left at any moment.

vi.setConfig({ testTimeout: 240_000 });
const HURT = {
  bruised: { level: "bruised", awake: true, walk: true, arm: 0, leg: 0, name: "winded" },
  arm: { level: "hurt", awake: true, walk: true, arm: 1, leg: 0, name: "hurt" },
  leg: { level: "hurt", awake: true, walk: false, arm: 0, leg: 2, name: "limp" },
  dizzy: { level: "hurt", awake: true, walk: true, arm: 0, leg: 0, name: "dizzy", collar: true },
  back: { level: "serious", awake: true, walk: false, arm: 0, leg: 0, name: "hurt", collar: true, carry: true },
  unconscious: { level: "critical", awake: false, walk: false, arm: 0, leg: 0, name: "unconscious", collar: true, carry: true },
  trapped: { level: "critical", awake: false, walk: false, arm: 0, leg: 0, name: "unconscious", collar: true, carry: true, trapped: true },
  dead: { level: "dead", awake: false, walk: false, name: "dead" },
  stuck: { level: "serious", awake: true, walk: false, arm: 0, leg: 1, name: "hurt", collar: true, carry: true, trapped: true, exit: "cut", first: "splint", part: "leg", side: 1 },
  bleeding: { level: "critical", awake: true, walk: false, arm: 0, leg: 0, name: "hurt", collar: true, carry: true, exit: "at once", first: "bleeding", part: "pelvis", bleeds: true },
};
const worlds = {};
let m;
beforeAll(() => {
  for (const name of ["gp", "club"]) {
    const track = parseTrack(Uint8Array.from(readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url))).buffer);
    worlds[name] = { track, layout: buildWorldLayout(track) };
  }
  m = { THREE, parseTrack, buildWorldLayout, CrowdLife, models, space, rescue };
}, 120_000);

const lens = () => ({ position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, up: { set() {} }, lookAt() {} });
/** One accident of the player's car, played until each() says true or the scene is over. */
function play(R, n, hurt, { pose = "on wheels", fire = false, seconds = 150, each = null, fps = 30 } = {}) {
  const { rd, cl, ctx, cc } = R, M = rd.medical, dt = 1 / fps, cam = lens();
  const c = crash(R, n, { ...crashKind(n), pose, level: 3, hurt, fire, worldFire: false, player: true, two: false });
  let t = 0, began = -1, ended = -1;
  for (; t < seconds; ) {
    if (t > 1) ctx.runOver = true;
    t += dt; ctx.timeSec += dt; cc.timeSec = ctx.timeSec;
    cl.update(dt, cc); rd.update(dt, ctx);
    if (M.live && began < 0) began = t;
    if (began >= 0 && !M.live && ended < 0) { ended = t; break; }
    if (M.live) M.camera(cam, dt);
    if (each?.(M, t, cam, c)) break;
  }
  return { t, began, ended, c, M };
}
function clean(R) {
  R.rd.reset(); R.ctx.runOver = false;
  for (const a of R.cl._actors) if (a.active && a.leaving && a.i >= 36) R.cl._freeActor(a);
}

describe("which scene", () => {
  const first = () => 0.1;
  it("follows from what is wrong with him", () => {
    expect(chooseScene(null, first)).toBe(null);
    expect(chooseScene({ level: "unhurt", awake: true }, first)).toBe(null);
    const kind = (c) => chooseScene(c, first).kind;
    expect(kind(HURT.bruised)).toBe(KIND.SHAKEN);
    expect(kind(HURT.arm)).toBe(KIND.HELPED); expect(kind(HURT.leg)).toBe(KIND.HELPED); expect(kind(HURT.dizzy)).toBe(KIND.HELPED);
    expect(kind(HURT.back)).toBe(KIND.CARRIED);
    expect(kind(HURT.unconscious)).toBe(KIND.UNCONSCIOUS); expect(kind(HURT.trapped)).toBe(KIND.UNCONSCIOUS);
    expect(kind(HURT.dead)).toBe(KIND.LOST);
  });
  it("follows how injury.js says he leaves the car", () => {
    const kind = (c) => chooseScene({ awake: true, walk: true, arm: 0, leg: 0, name: "hurt", ...c }, first);
    expect(kind({ level: "bruised", exit: "alone", later: true, part: "head" })).toMatchObject({ kind: KIND.SHAKEN, later: true });
    expect(kind({ level: "hurt", exit: "alone", part: "hand" }).kind).toBe(KIND.SHAKEN);
    expect(kind({ level: "hurt", exit: "helped", part: "leg", leg: 2 }).kind).toBe(KIND.HELPED);
    expect(kind({ level: "hurt", exit: "board", part: "back" })).toMatchObject({ kind: KIND.CARRIED, quick: false });
    expect(kind({ level: "critical", exit: "at once", part: "pelvis", bleeds: true })).toMatchObject({ kind: KIND.CARRIED, quick: true, bleeds: true });
    expect(kind({ level: "serious", exit: "cut", part: "leg", trapped: true })).toMatchObject({ kind: KIND.CARRIED, trapped: true, quick: false });
    expect(kind({ level: "critical", exit: "at once", awake: false }).kind).toBe(KIND.UNCONSCIOUS);
    expect(kind({ level: "dead", exit: "at once", awake: false }).kind).toBe(KIND.LOST);
  });
  it("never pulls out somebody with a hurt neck or back, and nobody unconscious gives a thumb up", () => {
    for (let k = 0; k < 200; k++) {
      const u = dice(k, k * 1.7, -k);
      expect(chooseScene({ level: "hurt", awake: true, walk: false, arm: 0, leg: 0, collar: true, name: "hurt" }, u).kind).toBe(KIND.CARRIED);
      expect(chooseScene(HURT.unconscious, u).thumb).toBe(false);
      expect(chooseScene(HURT.dizzy, u).thumb).toBe(false);
    }
  });
  it("is the same for the same crash", () => {
    const three = (a) => [a(), a(), a()];
    expect(three(dice(7, 101.25, -40.5))).toEqual(three(dice(7, 101.25, -40.5)));
    expect(three(dice(7, 101.25, -40.5))).not.toEqual(three(dice(7, 101.75, -40.5)));
    const random = vi.spyOn(Math, "random").mockImplementation(() => { throw new Error("chance"); });
    try { chooseScene(HURT.arm, dice(1, 2, 3)); } finally { random.mockRestore(); }
  });
});

describe("a hurt driver", () => {
  function tilted(along, gap, pitch, yaw, { byPlayer = true, seed = 5, condition = HURT.arm } = {}) {
    const R = makeRig(m, { ...worlds.gp, seed }), { rd, ctx, cc, layout } = R;
    const panel = layout.worldColliders.find(p => p.owner === "stand:0" && p.half[2] < 0.3);
    const s = Math.sin(panel.yaw), c = Math.cos(panel.yaw), [bx, , bz] = layout.standDefs[0].base;
    const x = bx + c * along - s * (gap + 0.38), z = bz - s * along - c * (gap + 0.38), y = rd.ground(x, z);
    const pos = new THREE.Vector3(x, y + 0.32 + 1.65 * Math.sin(pitch), z);
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, panel.yaw + Math.PI + yaw, 0, "YXZ"));
    if (byPlayer) { ctx.carPos.copy(pos); ctx.carQuat.copy(quat); ctx.carUpY = Math.cos(pitch); ctx.isRace = false; }
    else pos.y -= 0.30;
    ctx.camPos.set(x - 7 * s + 6 * c, y + 4, z - 7 * c - 6 * s);
    ctx.camFwd.set(x - ctx.camPos.x, -2.75, z - ctx.camPos.z).normalize();
    cc.camPos.copy(ctx.camPos); cc.camFwd.copy(ctx.camFwd);
    const data = { pos, quat, normal: null, level: 2, severity: 1, overturned: false,
      fire: false, carIndex: byPlayer ? -1 : 3, byPlayer, partFlags: 0, condition };
    rd.notify("wreck", data);
    return Object.assign(R, { x, z, s, c, data });
  }
  it.each([
    [-4, 0.77, 0.55, 0.12, 36],
    [30, 1.0, 0.80, -0.24, 60],
  ])("approaches a tilted car between the GP rail and front row at %i m along the stand", (along, gap, pitch, yaw, hz) => {
    const R = tilted(along, gap, pitch, yaw), { rd, cl, ctx, cc, x, z, s, c, data } = R;
    const wreck = new DrawnWreck(R, { data }), solids = solidsNear(R, x, z), faults = new Set(), last = new Map();
    let peak = 0, turn = 0, count = 0;
    for (let i = 1; i <= 14 * hz; i++) {
      ctx.timeSec = cc.timeSec = i / hz; ctx.runOver = ctx.timeSec > 5;
      cl.update(1 / hz, cc); rd.update(1 / hz, ctx);
      const M = rd.medical;
      if (!M.live) continue;
      if (M.shot.name !== "he tries") break;
      count++; wreck.update();
      overlaps(R, [wreck], solids, (_, depth, limit, group, part, p) => {
        if (!p.driver && depth > limit) faults.add(p.name + " " + part);
      });
      for (const p of M.people) if (p.used && p.shown && p.actor) {
        const a = p.actor, prev = last.get(p.name0);
        if (prev) {
          peak = Math.max(peak, Math.hypot(a.x - prev.x, a.z - prev.z) * hz);
          const q = a.yaw - prev.yaw;
          turn = Math.max(turn, Math.abs(Math.atan2(Math.sin(q), Math.cos(q))) * hz);
        }
        last.set(p.name0, { x: a.x, z: a.z, yaw: a.yaw });
      }
    }
    expect(count).toBeGreaterThan(7 * hz);
    expect(peak).toBeLessThan(3.4); expect(turn).toBeLessThan(3.5);
    expect([...faults]).toEqual([]);
    expect(last.size).toBe(4);
    for (const [role, a] of last) {
      const aisle = gap - (a.x - x) * s - (a.z - z) * c;
      expect(aisle, role).toBeGreaterThan(0.3);
      expect(aisle, role).toBeLessThan(1.8);
      expect(Math.hypot(a.x - x, a.z - z), role).toBeLessThan(role === "m1" || role === "m2" ? 2.5 : 4.25);
    }
  });
  it.each([
    [0.80, -0.24, 60, 37, HURT.leg],
    [1.0, 0.8, 36, 5, HURT.arm],
  ])("sets down clear of the rail only at the shot change for pitch %f", (pitch, yaw, hz, seed, condition) => {
    const R = tilted(30.0037, 1, pitch, yaw, { seed, condition }), { rd, cl, ctx, cc, x, z, data } = R;
    const wreck = new DrawnWreck(R, { data }), solids = solidsNear(R, x, z), faults = new Set();
    const sc = rd.scenes[0], M = rd.medical, cam = lens();
    let set = null, at = "", frames = 0;
    for (let i = 1; i <= 20 * hz; i++) {
      ctx.timeSec = cc.timeSec = i / hz; ctx.runOver = ctx.timeSec > 5;
      cl.update(1 / hz, cc); rd.update(1 / hz, ctx);
      if (!M.live) continue;
      M.camera(cam, 1 / hz);
      if (M.shot.name === "he tries") { expect(sc.posed).toBe(false); at = M.shot.name; continue; }
      if (M.shot.name !== "the doctor") break;
      if (!set) {
        expect(at).toBe("he tries");
        expect(sc.posed).toBe(true);
        set = sc.P.clone();
        expect(rd.plan.boxHits(set.x, set.z, sc.yaw, 2.92, 1.05)).toBe(false);
      }
      frames++;
      expect(sc.P.distanceTo(set)).toBeLessThan(1e-5);
      wreck.update();
      overlaps(R, [wreck], solids, (_, depth, limit, group, part, p) => {
        if (!p.driver && depth > limit && /solid|stand_panel/.test(part)) faults.add(p.name + " " + part);
      });
    }
    expect(frames).toBeGreaterThan(6 * hz);
    expect([...faults]).toEqual([]);
  });
  it.each([true, false])("holds at a blocked rail without claiming extraction (player %s)", (byPlayer) => {
    const { rd, cl, ctx, cc } = tilted(30.0037, 1, 0.8, -0.24, { byPlayer });
    const sc = rd.scenes[0], M = rd.medical, dt = 1 / 36;
    // The space was clear at dispatch. Block the footprint after arrival.
    const free = cl.casualties.solids.hit.bind(cl.casualties.solids);
    let attempts = 0, open = false, held = 0;
    const probe = vi.spyOn(cl.casualties.solids, "hit").mockImplementation((x, z, r) => {
      if (r === 0.75 && M.live && !open) { attempts++; return 1; }
      return free(x, z, r);
    });
    try {
      for (let i = 1; i <= 36 * 26; i++) {
        ctx.timeSec = cc.timeSec = i * dt; ctx.runOver = byPlayer && i > 180;
        if (!byPlayer) ctx.camPos.set(400, 120, 200);
        cl.update(dt, cc); rd.update(dt, ctx);
        if (!attempts) continue;
        if (byPlayer && held > 4) { open = true; if (sc.posed) break; }
        if (!M.live) break;
        expect(M.shot.name).toBe("he tries");
        expect(sc.posed || sc.driverOut || sc.medicalDone).toBeFalsy();
        held += dt;
      }
    } finally { probe.mockRestore(); }
    expect(held).toBeGreaterThan(4);
    expect(attempts).toBeGreaterThan(30);
    if (byPlayer) {
      expect(sc.posed).toBe(true);
      expect(M.shot.name).toBe("the doctor");
    } else {
      expect(M.live || sc.staged || sc.posed || sc.driverOut || sc.medicalDone).toBeFalsy();
      expect(sc.begun).toBe(true);
      expect(sc.drv).toBeTruthy();
      // Another incident can still receive the close-up team while the
      // first rival remains in place with ordinary responders.
      const P = rd.plan;
      P.at(sc.s + 84, 0);
      const pos = new THREE.Vector3(P.x, rd.ground(P.x, P.z), P.z);
      const quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(P.fx, P.fz));
      rd.notify("wreck", { pos, quat, level: 2, severity: 1, carIndex: 4, byPlayer: false, condition: HURT.leg });
      for (let i = 0; i < 144 && !M.live; i++) {
        ctx.timeSec += dt; cc.timeSec = ctx.timeSec; cl.update(dt, cc); rd.update(dt, ctx);
      }
      expect(M.sc?.carIndex).toBe(4);
      expect(sc.on && !sc.driverOut).toBe(true);
    }
  });
  it.each(Object.keys(HURT))("is looked after to the end: %s", (name) => {
    const R = makeRig(m, { ...worlds.gp, seed: 5 }), faults = [], order = [];
    const r = play(R, name.length % 4, HURT[name], { each: (M, t, cam) => {
      const sc = M.sc; if (!M.live) return false;
      if (order.at(-1) !== M.shot.name) order.push(M.shot.name);
      for (const q of M.m.body.pos) if (!Number.isFinite(q[0] + q[1] + q[2])) faults.push(`${M.shot.name}: not a number`);
      for (const v of sc.vehicles) if (v && v.state === 3 && !sc.driverOut) faults.push(`${M.shot.name}: ${v.kind} leaves without him`);
      if (M.view && M.view.clear < 0.6) faults.push(`${M.shot.name}: sees ${M.view.clear}`);
      for (const p of M.people) if (p.used && p.shown) { M.world(p.x, 0, p.z, r_); if (Math.hypot(r_[0] - cam.position.x, r_[2] - cam.position.z) < 1.5) faults.push(`${M.shot.name}: somebody in front of the lens`); }
      return false;
    } });
    expect([...new Set(faults)]).toEqual([]);
    expect(r.ended).toBeGreaterThan(0);
    expect(r.ended - r.began).toBeGreaterThan(38); expect(r.ended - r.began).toBeLessThan(75);
    expect(order.length).toBeGreaterThanOrEqual(5);
    expect(R.rd.scenes[0].driverOut).toBe(true);
  });

  it("the doctor is close to somebody shaken or dizzy for five seconds and more", () => {
    for (const name of ["bruised", "dizzy"]) for (const n of [0, 2, 3]) {
      const R = makeRig(m, { ...worlds.gp, seed: 5 }); let near = 0;
      play(R, n, HURT[name], { each: (M, t) => { if (M.live) { const h = M.local(M.m.body.pos[2] ?? M.m.body.pelvis); let ok = false; for (const [who, p] of M.cast) if (/^(doc|aid)$/.test(who) && p.used && p.shown && Math.hypot(p.x - h[0], p.z - h[2]) < 1.05) ok = true; if (ok) near += 1 / 30; } return false; } });
      expect(near, `${name} ${n}`).toBeGreaterThan(5);
    }
  });

  it("is got out of a car that lies on its side or on its roof", () => {
    for (const pose of ["on its side", "upside down"]) for (const name of ["bruised", "back"]) {
      const R = makeRig(m, { ...worlds.gp, seed: 5 }), r = play(R, 4, HURT[name], { pose });
      expect(r.ended, `${pose} ${name}`).toBeGreaterThan(0);
      expect(R.rd.scenes[0].driverOut).toBe(true); expect(R.rd.scenes[0].upside).toBe(false);
    }
  });

  it("a car on its roof or its side touches the ground from the first picture on, and nothing of it is in the ground", () => {
    let looks = 0;
    for (const pose of ["on its side", "upside down"]) {
      const R = makeRig(m, { ...worlds.gp, seed: 5 }); play(R, 4, HURT.back, { pose, each: () => {
        const M = R.rd.medical, sc = R.rd.scenes[0]; if (!M.live || !sc.posed || !M.lies || sc.righting >= 1) return;
        looks++; expect(Math.abs(sc.P.y - R.rd._restsAt(sc.Q, sc.P.x, sc.P.z))).toBeLessThan(0.02);
      } });
    }
    expect(looks).toBeGreaterThan(60);
  });
  it("is fetched when he cannot climb out by himself, whatever is wrong with him", () => {
    const R = makeRig(m, { ...worlds.gp, seed: 5 });
    let asked = false, out = false;
    const r = play(R, 4, { level: "unhurt", awake: true, walk: true, arm: 0, leg: 0, name: "trapped", trapped: true }, { pose: "on its side", seconds: 120, each: (M, t) => {
      const sc = R.rd.scenes[0]; if (!asked && t > 12) { asked = M.fetch(sc); } out ||= sc.driverOut; return false;
    } });
    expect(asked).toBe(true); expect(r.ended).toBeGreaterThan(40); expect(out).toBe(true);
  });

  it("the screen says only what somebody can know by then", () => {
    const R = makeRig(m, { ...worlds.gp, seed: 5 }), said = [], after = { lines: () => ["You have hurt your back. You are in hospital"] };
    play(R, 0, HURT.back, { each: (M) => { const w = M.word(after); if (said.at(-1) !== w) said.push(w); return false; } });
    said.push(R.rd.medical.word(after));
    expect(said).toEqual(["Help is on the way", "The marshals are with you", "The doctors are with you", "You have hurt your back", "You have hurt your back. You are in hospital"].filter((x, i, a) => a.indexOf(x) === i));
  });

  it("tells the pause page the same, and nothing about a hospital while he still sits in the car", () => {
    const R = makeRig(m, { ...worlds.gp, seed: 5 }), after = { lines: () => ["You have hurt your back. You are in hospital in a critical condition", "The medics reached you in time"] };
    expect(R.rd.medical.known(after)).toBe(null);
    play(R, 0, HURT.back, { each: (M) => { const l = M.known(after); expect(l.length).toBeGreaterThan(0); expect(l.join(" ")).not.toMatch(/hospital/); expect(l.join(". ")).toBe(M.word(after)); return !M.live; } });
  });

  it("lets him say what injury.js says hurts", () => {
    const says = (c) => { const R = makeRig(m, { ...worlds.gp, seed: 5 }), heard = []; R.rd.medical.onSay = (e) => { if (e.who === "driver") heard.push(e.text); }; play(R, 0, c, { seconds: 20 }); return heard.join(" "); };
    const leg = says({ ...HURT.back, part: "leg", leg: 2 }), back = says({ ...HURT.back, part: "back" });
    expect(leg).toMatch(/leg/); expect(leg).not.toMatch(/back/); expect(back).toMatch(/back/);
  });

  it("does not call somebody dead while the doctors are still at work on him", () => {
    const R = makeRig(m, { ...worlds.gp, seed: 5 }), said = new Set(), after = { you: { rank: 4, cause: "blow" }, lines: () => ["You did not survive this crash"] };
    play(R, 0, HURT.unconscious, { each: (M) => { if (M.live) said.add(M.word(after)); return false; } });
    expect(R.rd.medical.word(after)).toBe("You did not survive this crash");
    expect([...said].some((s) => /survive/.test(s))).toBe(false); expect(said.has("The doctors are with you")).toBe(true);
  });

  it("a car that catches fire while they are with him is put out at once, and they go on", () => {
    for (const [hurt, after] of [["back", 9], ["leg", 2], ["trapped", 14]]) {
      const R = makeRig(m, { ...worlds.gp, seed: 5 }), fx = R.effects; let lit = -1, out = -1, sprays = 0, far = 0;
      fx.emitExtinguisherSpray = (at, jet) => { if (lit >= 0 && out < 0) { sprays++; if (![...at, ...jet].every(Number.isFinite)) far = 99; } };
      const r = play(R, 100, HURT[hurt], { each: (M, t, cam, c) => {
        if (M.live && M.age > after && lit < 0) { lit = t; fx.engine = 1; fx.engineFire = true; }
        if (lit >= 0 && out < 0 && !fx.engineFire) out = t;
        if (lit >= 0 && out < 0 && Math.hypot(R.rd.scenes[0].fireAt.x - R.rd.scenes[0].pos.x, R.rd.scenes[0].fireAt.z - R.rd.scenes[0].pos.z) > 2) far++;
      } });
      expect(lit, hurt).toBeGreaterThan(0); expect(out - lit, hurt).toBeGreaterThan(2); expect(out - lit, hurt).toBeLessThan(5);
      expect(sprays, hurt).toBeGreaterThan(30); expect(far, hurt).toBeLessThan(15); expect(r.ended, hurt).toBeGreaterThan(out);
    }
  });
  it("interrupts close work for a new fire, then returns the same hands and feet to the same shot", () => {
    const R = makeRig(m, { ...worlds.gp, seed: 5 });
    let lit = -1, out = -1, resumed = -1, fire, cast, shot, clock, last, closest = Infinity, speed = 0, turn = 0;
    const r = play(R, 100, HURT.back, { each(M, t) {
      if (!M.live || M.age < 9 || resumed >= 0) return false;
      if (lit < 0) {
        const p = M.cast.get("aid");
        const pos = new THREE.Vector3(...M.world(p.x, p.y, p.z));
        fire = { active: true, id: 7, pos, strength: 1, radius: 1.8 };
        R.effects.fires.push(fire);
        lit = t;
        return false;
      }
      if (!fire.active && out < 0) out = t;
      if (t - lit < 5) fire.strength = 1; // fuel is still reaching the fire
      if (!cast) {
        shot = M.shot; clock = M.t;
        cast = M.people.filter(p => p.actor && p.used && p.shown).map(p => ({
          p, actor: p.actor, x: p.x, y: p.y, z: p.z, yaw: p.yaw, hands: p.hands.map(h => h.fn),
        }));
        last = cast.map(({ p }) => [p.x, p.y, p.z, p.yaw]);
      }
      expect(M.shot === shot && M.t === clock).toBe(true);
      for (let i = 0; i < cast.length; ++i) {
        const { p, actor } = cast[i], [x, y, z, yaw] = last[i];
        expect(p.actor === actor && actor.active && p.shown).toBe(true);
        speed = Math.max(speed, Math.hypot(p.x - x, p.y - y, p.z - z) * 30);
        turn = Math.max(turn, Math.abs(Math.atan2(Math.sin(p.yaw - yaw), Math.cos(p.yaw - yaw))) * 30);
        last[i] = [p.x, p.y, p.z, p.yaw];
        if (t - lit > 2 && fire.active) {
          closest = Math.min(closest, Math.hypot(actor.x - fire.pos.x, actor.z - fire.pos.z));
          expect(M.stands(p.x, p.z, .2)).toBe(true);
        }
      }
      if (!M.withdrawal) {
        resumed = t;
        for (const { p, x, y, z, yaw, hands } of cast) {
          expect(Math.hypot(p.x - x, p.y - y, p.z - z, p.yaw - yaw)).toBeLessThan(.001);
          expect(p.hands.map(h => h.fn)).toEqual(hands);
        }
      }
      return false;
    } });
    expect(closest).toBeGreaterThan(2.5);
    expect(closest).toBeLessThan(4);
    expect(speed).toBeLessThan(4);
    expect(turn).toBeLessThan(4);
    expect(out - lit).toBeGreaterThan(5);
    expect(resumed).toBeGreaterThan(out + 1);
    expect(r.ended).toBeGreaterThan(resumed);
  });

  it("keeps a loaded stretcher moving and its hands attached during a flare at a bearer", () => {
    const R = makeRig(m, { ...worlds.gp, seed: 5 });
    let lit = -1, elapsed = 0, fire, team, then;
    play(R, 100, HURT.back, { each(M, t) {
      if (!M.live || M.shot.name !== "carried" || M.t < 1.3) return false;
      if (lit < 0) {
        team = M.people.filter(p => p.actor && p.used && p.shown && p.beside && p.hands.some(h => h.fn && h.shape === "GRIP"));
        const p = team[0], pos = new THREE.Vector3(...M.world(p.x, p.y, p.z));
        fire = { active: true, id: 7, pos, strength: 1, radius: 2.4 };
        R.effects.fires.push(fire);
        lit = t; then = M.t;
      }
      expect(M.withdrawal).toBeNull();
      expect(team.length).toBe(4);
      for (const p of team) expect(p.shown && p.beside && p.hands.some(h => h.fn && h.shape === "GRIP")).toBeTruthy();
      if (fire.active) return false;
      elapsed = t - lit;
      expect(M.t - then).toBeCloseTo(elapsed);
      return true;
    } });
    expect(elapsed).toBeGreaterThan(.25);
    expect(elapsed).toBeLessThan(1);
  });

  it("a distant marshal gets clear when fuel ignites at the flag post", () => {
    const R = makeRig(m, { ...worlds.gp, seed: 5 });
    R.cl.casualties.setShown(false);
    let post, pos, lit = -1, clear = Infinity, step = 0, x, z;
    play(R, 7, HURT.trapped, { pose: "against a rail", seconds: 24, each(M, t) {
      if (t < 15) return false;
      if (!post) {
        post = R.rd.crew.find(c => c.act === "FLAG" && c.there);
        if (!post) return false;
        lit = t; x = post.px; z = post.pz;
        pos = new THREE.Vector3(x, post.py, z);
        expect(pos.distanceTo(post.scene.pos)).toBeGreaterThan(16);
        R.effects.fires.push({ active: true, id: 19, pos, strength: 1, radius: 2.4 });
      }
      step = Math.max(step, Math.hypot(post.px - x, post.pz - z));
      x = post.px; z = post.pz;
      if (t - lit > 2) {
        expect(R.rd.plan.hit(x, z, .16)).toBeFalsy();
        clear = Math.min(clear, Math.hypot(pos.x - x, pos.z - z));
      }
      return t - lit > 5;
    } });
    expect(clear).toBeGreaterThan(2.75);
    expect(clear).toBeLessThan(4);
    expect(step).toBeLessThan(.12);
  });

  it("keeps the detached wheel with its marshal through a second ignition", () => {
    const R = makeRig(m, { ...worlds.gp, seed: 5 });
    const ignite = p => R.effects.fires.push({ id: R.effects.fires.length + 1, active: true, radius: 1.8,
      strength: 1, pos: new THREE.Vector3(p.actor.x, p.actor.y, p.actor.z) });
    let first = -1, second = -1, distance, gap = Infinity, holder, start, before, travel = 0;
    play(R, 100, HURT.back, { seconds: 30, each(M, t) {
      if (!M.live || M.age < 9) return false;
      if (!holder) {
        holder = M.shot.wheelHolder;
        expect(holder.shown).toBe(true);
        start = new THREE.Vector3(holder.actor.x, holder.actor.y, holder.actor.z);
        before = M.sc.pos.clone();
        ignite(holder); first = t;
        return false;
      }
      const p = new THREE.Vector3(holder.actor.x, holder.actor.y, holder.actor.z);
      const wheel = new THREE.Vector3(...M.m.props.wheel.wp);
      const d = p.distanceTo(wheel);
      distance ??= d;
      expect(d).toBeCloseTo(distance, 4);
      expect(M.sc.pos.distanceTo(before)).toBeLessThan(.001);
      travel = Math.max(travel, start.distanceTo(p));
      if (t - first > 1.4 && second < 0) { ignite(M.cast.get("aid")); second = t; }
      if (second > 0 && t - second > 2) {
        for (const f of R.effects.fires) if (f.active) {
          for (const q of M.people) if (q.actor && q.used && q.shown) {
            gap = Math.min(gap, Math.hypot(q.actor.x - f.pos.x, q.actor.z - f.pos.z));
          }
        }
      }
      return !M.withdrawal;
    } });
    expect(travel).toBeGreaterThan(2.4);
    expect(gap).toBeGreaterThan(2.3);
    expect(gap).toBeLessThan(4);
    expect(R.effects.fires.filter(f => f.active)).toHaveLength(0);
  });

  it("steps away from the rail during a flare and can regain a tight working mark", () => {
    const R = makeRig(m, { ...worlds.club, seed: 5 });
    let lit = -1, resumed = -1, near = Infinity;
    const r = play(R, 5, HURT.trapped, { pose: "against a rail", each(M, t) {
      if (!M.live || M.age < 12) return false;
      if (lit < 0) {
        const a = M.cast.get("aid").actor;
        R.effects.fires.push({ active: true, id: 1, radius: 1.8, strength: 1, pos: new THREE.Vector3(a.x, a.y, a.z) });
        lit = t;
      } else if (t - lit > 2 && R.effects.fires[0].active) {
        const f = R.effects.fires[0].pos;
        for (const p of M.people) if (p.used && p.shown && p.actor) {
          near = Math.min(near, Math.hypot(p.actor.x - f.x, p.actor.z - f.z));
          expect(M.free(p.x, p.z, .06)).toBe(true);
        }
      } else if (!M.withdrawal && resumed < 0) resumed = t;
      return false;
    } });
    expect(near).toBeGreaterThan(2.4);
    expect(near).toBeLessThan(4);
    expect(resumed).toBeGreaterThan(lit + 3);
    expect(r.ended).toBeGreaterThan(resumed);
  });

  it("an incoming ambulance waits for a marshal backing into its lane, then drives on", () => {
    const R = makeRig(m, { ...worlds.gp, seed: 5 });
    const ignite = (pos, radius) => R.effects.fires.push({ active: true, id: R.effects.fires.length + 1, pos, radius, strength: 1 });
    let lit = -1, near = Infinity, halted = false, passed = false, resumed = false;
    play(R, 68, HURT.back, { pose: "upside down", seconds: 35, each(M, t) {
      if (!M.live || M.age < 9.15) return false;
      const s = M.sc;
      if (lit < 0) {
        const pos = s.pos.clone();
        pos.x -= Math.sin(s.yaw) * 1.1; pos.z -= Math.cos(s.yaw) * 1.1;
        ignite(pos, 1.8); lit = t;
        return false;
      }
      const p = M.cast.get("m2").actor;
      if (t - lit > 1.4 && R.effects.fires.length === 1) ignite(new THREE.Vector3(p.x, p.y, p.z), 2.4);
      const v = s.vehicles.find(v => v?.kind === "ambulance");
      if (v && M.withdrawal) {
        const dx = p.x - v.x, dz = p.z - v.z, c = Math.cos(v.yaw), sn = Math.sin(v.yaw);
        const d = Math.max(Math.abs(dx * c - dz * sn) - v.spec.W / 2, Math.abs(dx * sn + dz * c) - v.spec.L / 2);
        near = Math.min(near, d);
        if (d < 2 && v.v < .1) halted = true;
        if (halted && v.v > .5) passed = true;
      }
      if (!M.withdrawal) resumed = true;
      return resumed;
    } });
    expect(near).toBeGreaterThan(.3);
    expect({ halted, passed, resumed }).toEqual({ halted: true, passed: true, resumed: true });
  });

  it("who is on his way when a picture begins is in the middle of a stride, not dragging both feet behind him", () => {
    const seen = {}, was = new Map(); let hops = 0, frames = 0; // hops: both feet well behind the body or both before it, which no runner ever has
    for (const hurt of ["back", "leg", "dizzy"]) {
      const R = makeRig(m, { ...worlds.gp, seed: 5 }); was.clear();
      play(R, 100, HURT[hurt], { each: (M) => {
        if (!M.live || M.t > 0.9) return false;
        for (const p of M.people) {
          if (!p.actor || !p.used || !p.shown) continue;
          const a = p.actor, G = a.tread, key = `${hurt} ${M.k} ${p.name0}`, w = was.get(p); was.set(p, [a.x, a.z]);
          if (M.t < 0.05) { seen[key] = p.v > 1.5; continue; }
          if (!seen[key] || !w || p.v < 1.5) continue;
          const dx = a.x - w[0], dz = a.z - w[1], d = Math.hypot(dx, dz); if (!(d > 0.02)) continue;
          const at = [0, 6].map((q) => 0.40 * Math.sin(G.leg[q + 2]) + 0.45 * Math.sin(G.leg[q + 2] - G.leg[q + 3])); // the legs as they are drawn
          frames++; if (Math.max(...at) < -0.24 || Math.min(...at) > 0.18) hops++;
        }
        return false;
      } });
    }
    expect(Object.values(seen).filter(Boolean).length).toBeGreaterThan(3);
    expect(frames).toBeGreaterThan(80); expect(hops / frames).toBeLessThan(0.04);
  });
  it("nobody goes to him while his car burns, however long that takes", () => {
    const R = makeRig(m, { ...worlds.gp, seed: 5 }), fx = R.effects; let out = -1;
    R.rd._sprayAt = () => {}; // nothing comes out of the extinguishers: it burns itself out
    const r = play(R, 100, HURT.back, { fire: true, each: (M, t) => { if (out < 0 && t > 1 && !fx.engineFire) out = t; return M.live; } });
    expect(out).toBeGreaterThan(50); expect(r.began).toBeGreaterThanOrEqual(out);
  });
  it("a restart ends it at any moment and leaves nothing behind", () => {
    const R = makeRig(m, { ...worlds.gp, seed: 5 }), names = Object.keys(HURT);
    for (let k = 0; k < 24; k++) {
      const until = 1.35 + ((k * 0.61803) % 1) * 58, M = R.rd.medical;
      play(R, k % 6, HURT[names[k % names.length]], { each: (_, t) => t > until });
      clean(R);
      expect(M.live).toBe(false); expect(M.camOn).toBe(false); expect(M.quiet).toBe(false);
      expect(M.people.every((p) => !p.actor)).toBe(true);
      expect(R.rd.vehicles.every((v) => !v.staged && !v.state)).toBe(true);
      for (const a of R.rd.drivers.actors) expect(Object.hasOwn(a, "update") || Object.hasOwn(a, "draw")).toBe(false);
      expect(M.camera(lens(), 1 / 60)).toBe(false);
    }
  });

  it("the camera never stands in the branches of a tree nor behind a crown, although no car can hit those trees", () => {
    const R = makeRig(m, worlds.gp), first = play(R, 3, HURT.back, { seconds: 200, each: (M) => M.live }), at = { ...first.M.sc.pos };
    clean(R);
    const planted = []; // firs all round, with a gap towards one side
    for (let k = 0; k < 40; k++) { const a = k / 40 * Math.PI * 2; if (a < 1.6) continue; for (const d of [8, 13, 18]) planted.push({ x: at.x + Math.sin(a) * d, y: R.rd.ground(at.x, at.z), z: at.z + Math.cos(a) * d, H: 16, R: 2.6 }); }
    R.rd.ambience = { ...R.rd.ambience, userData: { ...R.rd.ambience?.userData, forest: { planted } } };
    let looks = 0, inside = 0, behind = 0;
    play(R, 3, HURT.back, { seconds: 200, each: (M, t, cam) => {
      if (!M.live || !M.eye.on || Math.hypot(M.sc.pos.x - at.x, M.sc.pos.z - at.z) > 1) return false;
      const e = cam.position; if (Math.hypot(e.x - at.x, e.z - at.z) > 30) return false; // at the ambulance on the road
      looks++; if (planted.some((q) => Math.hypot(q.x - e.x, q.z - e.z) < q.R * 0.95)) inside++; if (M._leafy(e.x, e.y, e.z, at.x, at.y + 0.9, at.z)) behind++;
      return false;
    } });
    clean(R);
    expect(looks).toBeGreaterThan(200); expect(inside / looks).toBeLessThan(0.03); expect(behind / looks).toBeLessThan(0.15);
  });
  it("moves a pinned broadcast tripod for a crash behind a rail and holds it until the car recovers", () => {
    const { track, layout } = worlds.gp, { rd } = makeRig(m, worlds.gp), M = rd.medical;
    const { shots, stations } = broadcastPlan(track, undefined, { colliders: layout.worldColliders });
    const n = 150, normal = shots[stations[n]], W = M.incident;
    const cam = new THREE.PerspectiveCamera(36, 16 / 9, .05, 500);
    const car = new THREE.Object3D(), p = car.position.fromArray(track.center[n]);
    p.z += track.width[n] * .5 + 6.77; p.y = rd.ground(p.x, p.z) + .31;
    car.rotation.y = Math.PI / 2 + .476;
    const visible = (e) => M.sight(e.x, e.y, e.z, p.x, p.y + .27, p.z, false);
    expect(visible(normal.pos)).toBe(0);
    expect(W.trackside(normal, car, 1 / 30, false)).toBe(normal);
    resetBroadcastDirector();
    const tripod = W.trackside(normal, car, 1 / 30, true);
    for (let i = 0; i < 60; i++) {
      const choice = W.trackside(normal, car, 1 / 30, true);
      expect(choice).toBe(tripod);
      cam.fov = filmPass(cam, car, choice, 1 / 30);
      cam.updateProjectionMatrix(); cam.updateMatrixWorld();
      expect(cam.userData.tvShot).toBe(tripod);
      expect(cam.userData.tvDidCut).toBe(i === 0);
      expect(visible(cam.position)).toBe(1);
      const projected = p.clone().project(cam);
      expect(Math.max(Math.abs(projected.x), Math.abs(projected.y))).toBeLessThan(.8);
    }
    expect(normal).not.toBe(tripod);
    expect(W.trackside(normal, car, 1 / 30, false)).toBe(normal);
    resetBroadcastDirector();
  });

  it("allows a passing replay car but cuts away from a stationary obstruction", () => {
    const { track } = worlds.gp, { rd } = makeRig(m, worlds.gp), W = rd.medical.incident;
    const car = new THREE.Object3D(), other = new THREE.Object3D(), p = car.position.fromArray(track.center[150]);
    p.y += .31;
    const lens = { pos: new THREE.Vector3(p.x + 11, p.y + 1.4, p.z), archetype: "telephoto" };
    other.position.set(p.x + 4, p.y, p.z);
    const clear = () => W.trackside(lens, car, .22, true, [], car);
    const blocked = () => W.trackside(lens, car, .22, true, [{ mesh: other }], car);
    expect(clear()).toBe(lens);
    expect(blocked()).toBe(lens);
    expect(clear()).toBe(lens);
    expect(blocked()).toBe(lens);
    const alternate = blocked();
    expect(alternate).not.toBe(lens);
    expect(clear()).toBe(alternate);
    expect(W.trackside(lens, car, .22, true, [], car, true)).toBe(lens);
  });

  it("keeps the replay chase behind a car on the sloping GP runoff when a lamp blocks the boom", () => {
    const { track } = worlds.gp, { rd } = makeRig(m, worlds.gp), M = rd.medical;
    const car = new THREE.Object3D(), p = car.position.fromArray(track.center[150]);
    p.z += track.width[150] * .5 + 6.17;
    const yaw = 175 * Math.PI / 180;
    const height = (d) => rd.ground(p.x + d * Math.sin(yaw), p.z + d * Math.cos(yaw));
    const front = height(1.8), rear = height(-1.8);
    p.y = (front + rear) * .5 + .305;
    car.rotation.set(-Math.atan2(front - rear, 3.6), yaw, 0, "YXZ");
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(car.quaternion);
    const eye = new THREE.Vector3(), aim = new THREE.Vector3();
    const clear = () => M.sight(eye.x, eye.y, eye.z, p.x, p.y + .52, p.z, false);
    const follow = (cut, incident) => {
      eye.copy(p).addScaledVector(fwd, -6.2); eye.y += 2.15;
      aim.copy(p).addScaledVector(fwd, 1.5); aim.y += .95;
      M.incident.chase(eye, aim, car, 1 / 30, [], car, cut, incident);
    };
    follow(true, false);
    const original = eye.clone();
    expect(clear()).toBe(0);
    follow(true, true);
    expect(clear()).toBe(1);
    expect(M._crosses(eye.x, eye.z, p.x, p.z)).toBe(false);
    // Keep more distance behind than above. The driver and rear wing
    // should both fit the player's normal 56 degree vertical field.
    expect(Math.hypot(eye.x - p.x, eye.z - p.z)).toBeGreaterThan(eye.y - p.y);
    const cam = new THREE.PerspectiveCamera(56, 16 / 9, .05, 500);
    cam.position.copy(eye); cam.lookAt(aim); cam.updateMatrixWorld();
    for (const z of [-.14, -2.59]) {
      const point = new THREE.Vector3(0, .53, z).applyQuaternion(car.quaternion).add(p).project(cam);
      expect(Math.max(Math.abs(point.x), Math.abs(point.y))).toBeLessThan(.96);
    }
    const chosen = eye.clone();
    for (let i = 0; i < 30; i++) { follow(false, true); expect(eye.distanceTo(chosen)).toBeLessThan(.001); }
    follow(true, false);
    expect(eye.toArray()).toEqual(original.toArray());
    follow(true, true);
    const previous = cam.quaternion.clone();
    let turn = 0;
    for (let i = 0; i < 110; i++) {
      if (i < 60) {
        p.x += .1 * Math.sin(yaw); p.z += .1 * Math.cos(yaw);
        const front = height(1.8), rear = height(-1.8);
        p.y = (front + rear) * .5 + .305;
        car.rotation.x = -Math.atan2(front - rear, 3.6);
        fwd.set(0, 0, 1).applyQuaternion(car.quaternion);
      }
      follow(false, true);
      expect(M._crosses(eye.x, eye.z, p.x, p.z)).toBe(false);
      expect(clear()).toBe(1);
      cam.position.copy(eye); cam.lookAt(aim);
      turn = Math.max(turn, previous.angleTo(cam.quaternion));
      previous.copy(cam.quaternion);
    }
    expect(turn * 180 / Math.PI).toBeLessThan(3.2); // degrees per frame at 30 Hz
    const settled = eye.clone();
    follow(true, false);
    expect(eye.distanceTo(settled)).toBeLessThan(.001);
  });

  it("lifts a blocked replay chase and settles smoothly back to the chosen lens", () => {
    const { track } = worlds.gp, { rd } = makeRig(m, worlds.gp), M = rd.medical;
    const car = new THREE.Object3D(), p = car.position.fromArray(track.center[150]);
    p.y += .31; car.rotation.y = Math.PI / 2;
    const origin = new THREE.Vector3(p.x - 6.2, p.y + 2.15, p.z);
    const eye = origin.clone(), aim = p.clone();
    const chase = (snap, incident) => M.incident.chase(eye.copy(origin), aim.copy(p), car, 1 / 30, [], car, snap, incident);
    chase(true, false);
    expect(eye.toArray()).toEqual(origin.toArray());
    const forest = { planted: [{ x: p.x - 4, z: p.z, y: p.y - .31, H: 6, R: 1.9 }] };
    rd.ambience = { userData: { forest } };
    chase(true, true);
    const height = eye.y;
    expect(height).toBeGreaterThan(origin.y);
    expect(M._leafy(eye.x, eye.y, eye.z, p.x, p.y + .42, p.z)).toBe(false);
    chase(false, false);
    expect(eye.y).toBeLessThan(height);
    expect(eye.y).toBeGreaterThan(origin.y);
    for (let i = 0; i < 90; i++) chase(false, false);
    expect(eye.toArray()).toEqual(origin.toArray());
  });

  it.each([["gp", 124], ["club", 246]])("can see the driver as the second marshal walks around the car on %s", (name, n) => {
    const R = makeRig(m, { ...worlds[name], seed: 5 }), { rd, ctx, cl, cc } = R, M = rd.medical;
    const cam = new THREE.PerspectiveCamera(36, 16 / 9, .05, 500), dt = 1 / 48;
    const hurt = { ...HURT.unconscious, exit: "at once", part: "head", collar: false, carry: false };
    crash(R, n, { pose: "on wheels", level: 2, hurt, player: true, fire: false, worldFire: false, two: false, lost: 0 });
    const v = () => new THREE.Vector3(), head = v(), a = v(), b = v(), closest = v();
    const ray = new THREE.Ray(), body = new Person();
    let frames = 0, blocked = 0, drawn = 0;
    for (let frame = 0; frame < 48 * 55; ++frame) {
      ctx.runOver = frame >= 241;
      ctx.timeSec += dt; cc.timeSec = ctx.timeSec;
      if (M.camera(cam, dt)) {
        ctx.camPos.copy(cam.position); cc.camPos.copy(cam.position);
        ctx.camFwd.copy(cam.getWorldDirection(cc.camFwd)); ctx.camFovDeg = cam.fov;
      }
      cl.update(dt, cc); rd.update(dt, ctx);
      if (!M.live || M.shot.name !== "the pulse") {
        if (frames) break;
        continue;
      }
      if (frame % 3) continue;
      frames++;
      head.fromArray(M.m.body.pos[BONES.head]);
      ray.origin.copy(cam.position);
      ray.direction.subVectors(head, cam.position).normalize();
      const d = head.distanceTo(cam.position);
      let shut = false;
      for (const p of M.people) if (p.used && p.shown && p.actor?.posed && !p.actor.zeroed) {
        // Check the posed meshes, independent of the predicted route.
        const { C, n } = readPerson(cl, p.actor, body);
        drawn++;
        for (let k = 0; k < n * 7; k += 7) {
          const gap = ray.distanceSqToSegment(a.fromArray(C, k), b.fromArray(C, k + 3), closest);
          if (gap < C[k + 6] ** 2 && closest.distanceTo(cam.position) < d - .13) shut = true;
        }
      }
      if (shut) blocked++;
      cam.updateMatrixWorld();
      head.project(cam);
      expect(Math.max(Math.abs(head.x), Math.abs(head.y), Math.abs(head.z))).toBeLessThan(1);
    }
    expect(frames).toBeGreaterThan(108);
    expect(drawn).toBeGreaterThan(frames * 4);
    expect(blocked).toBe(0);
  });

  it.each([["gp", 100, true], ["club", 11, false]])("keeps the stretcher and departing ambulance in shot on %s", (name, n, player) => {
    const R = makeRig(m, { ...worlds[name], seed: 5 }), { rd, ctx, cl, cc } = R, M = rd.medical;
    const cam = new THREE.PerspectiveCamera(36, 16 / 9, .05, 500), dt = 1 / 24;
    const V = () => new THREE.Vector3(), a = V(), b = V(), target = V(), projected = V(), hit = V();
    const ray = new THREE.Ray(), body = new Person();
    crash(R, n, { ...crashKind(n), pose: player ? "on wheels" : "upside down", level: 3, hurt: HURT.back, player, fire: false, worldFire: false, two: false });
    let frames = 0, blocked = 0, leaving = 0, outside = 0, drawn = 0, started = false;
    for (let frame = 0; frame < 24 * 115; frame++) {
      ctx.runOver = frame > 24;
      ctx.timeSec += dt; cc.timeSec = ctx.timeSec;
      // In game the cut precedes crowd and crew posing. The focus may be
      // somebody else's accident, selected while waiting for help.
      const filming = M.camera(cam, dt, player ? null : rd.scenes[0].pos);
      if (filming) {
        ctx.camPos.copy(cam.position); cc.camPos.copy(cam.position);
        ctx.camFwd.copy(cam.getWorldDirection(cc.camFwd)); ctx.camFovDeg = cam.fov;
      }
      cl.update(dt, cc); rd.update(dt, ctx);
      if (started && !M.live) break;
      if (!M.live || !filming || frame % 4) continue;
      started = true;
      cam.updateMatrixWorld();
      if (M.shot.name === "carried") {
        // Measure against the posed, drawn meshes independently of the
        // director's prediction. A bearer may cross the lens briefly.
        frames++;
        target.fromArray(M.m.body.pos[BONES.head]);
        ray.origin.copy(cam.position); ray.direction.subVectors(target, cam.position).normalize();
        const d = target.distanceTo(cam.position);
        let shut = false;
        for (const p of M.people) if (p.used && p.shown && p.actor?.posed && !p.actor.zeroed) {
          const { C, n } = readPerson(cl, p.actor, body);
          drawn++;
          for (let i = 0; i < n * 7; i += 7) {
            const gap = ray.distanceSqToSegment(a.fromArray(C, i), b.fromArray(C, i + 3), hit);
            if (gap < C[i + 6] ** 2 && hit.distanceTo(cam.position) < d - .09) shut = true;
          }
        }
        if (shut) blocked++;
      } else if (M.leaving?.state) {
        const v = M.leaving;
        target.set(v.x, v.y + 1.1, v.z);
        leaving++;
      } else continue;
      projected.copy(target).project(cam);
      if (Math.max(Math.abs(projected.x), Math.abs(projected.y), Math.abs(projected.z)) > 1) outside++;
    }
    expect(M.live).toBe(false);
    expect(frames).toBeGreaterThan(15);
    expect(drawn).toBeGreaterThan(frames * 3);
    expect(blocked / frames).toBeLessThan(.1);
    expect(leaving).toBeGreaterThan(15);
    expect(outside).toBe(0);
  });
  it("the same crash plays the same way twice", () => {
    const run = () => { const R = makeRig(m, { ...worlds.club, seed: 5 }), log = []; play(R, 3, HURT.arm, { each: (M, t, cam) => { if (M.live && Math.floor(t) !== Math.floor(t - 1 / 30)) log.push(M.shot.name, ...[cam.position.x, cam.position.z].map((v) => +v.toFixed(3))); return false; } }); return log; };
    expect(run()).toEqual(run());
  });
});
const r_ = new Float64Array(3);
