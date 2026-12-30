import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { DriverScene } from "../public/js/driver-scene.js";
import { BONES } from "../public/js/driver-figure.js";
import { RADIO, answerFor, replyTo } from "../public/js/driver-words.js";

// Whose driver it is, what is said, and how it ends: with cars that stand in a scene, but without a picture.

const DT = 1 / 60;
/** A straight road along z, its middle at x = -7.5. */
function road() {
  const track = { S: 120, center: [], tangent: [], up: [], width: [], props: [] };
  for (let i = 0; i < 120; i++) { track.center.push([-7.5, 0, -300 + i * 5]); track.tangent.push([0, 0, 1]); track.up.push([0, 1, 0]); track.width.push(12); }
  return { track, layout: { worldColliders: [] }, ambience: { userData: { sampleGroundHeight: () => 0 } } };
}
/** As much of a car as the driver's scene looks at. */
function car(x, z, { ghost = false, visible = true } = {}) {
  const m = new THREE.Group(); m.position.set(x, 0.3, z); m.visible = visible; m.updateMatrixWorld(true);
  m.userData.empty = false; m.userData.setEmptySeatShowcase = (e) => { m.userData.empty = e; };
  if (ghost) m.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.35 })));
  return m;
}
/** Figures that nobody draws, so that the seats are emptied as in the game. */
const cast = (D) => { D.kit = { dispose() {} }; D.figures = [0, 1].map(() => ({ mesh: { visible: false }, dress() {}, seat() {}, pose() {}, dispose() {} })); return D; };
/** The player's car goes along z at `speed(t)` m/s; everything else in `cars` stands. */
function drive(cars, speed, { until = 10, ctx = {}, each = null, seed = 3, D = null, mine = cars[0], from = 0 } = {}) {
  if (!D) { const scene = new THREE.Scene(); for (const c of cars) scene.add(c); D = cast(new DriverScene({ ...road(), seed, scene })); D.heardAll = []; D.onRadio = (e) => D.heardAll.push({ ...e, at: D.clock }); }
  const c = { carPos: new THREE.Vector3(), carQuat: new THREE.Quaternion(), carVel: new THREE.Vector3(), racing: true, runOver: false, fires: [], ...ctx };
  for (let t = from; t < until; t += DT) {
    const v = speed(t); mine.position.z += v * DT; mine.updateMatrixWorld(true); c.carPos.copy(mine.position); c.carVel.set(0, 0, v); D.clock = t;
    each?.(t, D, c); D.update(DT, c, null);
  }
  return { D, c, words: D.heardAll };
}
const CRASH = (stop = 1) => (t) => (t < stop ? 40 : t < stop + 0.12 ? 40 * (1 - (t - stop) / 0.12) : 0); // into something hard
const news = (m, more = {}) => ({ pos: m.position.clone(), quat: m.quaternion.clone(), byPlayer: true, carIndex: -1, level: 2, severity: 0.4, model: m, ...more });

describe("whose driver it is", () => {
  it("nobody sits in the see-through car of a recorded lap, nor in one that is not shown", () => {
    for (const other of [car(0, 0, { visible: false }), car(0, 0, { ghost: true })]) {
      const mine = car(0, 0), { D } = drive([other, mine], (t) => Math.min(80, Math.max(0, t - 2) * 14), { mine, until: 12, each: (t, D) => { expect(D.actors.some((a) => a.on), `at ${t.toFixed(1)} s`).toBe(false); } });
      expect(D.actors.some((a) => a.on)).toBe(false); expect(mine.userData.empty).toBe(false);
    }
  });
  it("starts twenty races, standing among the others, without a driver leaving his seat", () => {
    for (let n = 0; n < 20; n++) {
      const mine = car(0, 0), field = Array.from({ length: 6 }, (_, i) => car(i & 1 ? 0 : 3.4, 8 * (i + 1) - 24)), ghost = car(0, 0, { ghost: true, visible: n % 2 === 0 });
      const { D } = drive([...field, ghost, mine], (t) => Math.min(70, Math.max(0, t - 1) * (9 + n * 0.4)), { mine, seed: n, until: 6, each: (t) => { for (const f of field) f.position.z += Math.min(70, Math.max(0, t - 1.1) * 11) * DT; } });
      expect(D.actors.some((a) => a.on), `start ${n}`).toBe(false);
    }
  });
  it("is not taken for a crash when the car is put back a few metres away", () => {
    const mine = car(0, 0); drive([mine], (t) => (t < 3 ? 40 : 0), { until: 5, each: (t, D) => { if (Math.abs(t - 3) < DT / 2) mine.position.z -= 4; if (t > 3.1) expect(D.actors.some((a) => a.on)).toBe(false); } });
  });
  it("knows a real crash of the player's own car", () => { const mine = car(0, 0), { D } = drive([car(0, 0, { ghost: true }), mine], CRASH(), { mine, until: 3 }); expect(D.actors.filter((a) => a.on).map((a) => a.model)).toEqual([mine]); expect(mine.userData.empty).toBe(true); });
});

describe("what is said", () => {
  it("asks 1.5 to 3 s after the stop and has an answer within another 3 s", () => {
    for (let seed = 1; seed <= 12; seed++) {
      const mine = car(0, 0), { words } = drive([mine], CRASH(), { seed, until: 9, each: (t, D) => { if (Math.abs(t - 3.6) < DT / 2) D.heard(news(mine, { condition: "ok" })); } }), stop = 1.12, [ask, answer, reply] = words;
      expect([ask.who, answer.who, reply.who]).toEqual(["pit", "driver", "pit"]); expect(ask.at - stop, `seed ${seed}`).toBeGreaterThan(1.4); expect(ask.at - stop).toBeLessThan(3); expect(answer.at - ask.at).toBeGreaterThan(1); expect(answer.at - ask.at).toBeLessThan(3.1); expect(words.length).toBe(3);
    }
  });
  it("takes longer to answer when the breath is gone, and says nothing when he is not awake", () => {
    for (let seed = 1; seed <= 6; seed++) {
      const go = (condition) => { const mine = car(0, 0); return drive([mine], CRASH(), { seed, until: 22, each: (t, D) => { if (Math.abs(t - 3.6) < DT / 2) D.heard(news(mine, { condition })); } }).words; };
      const [ask, answer] = go("winded"); expect(answer.kind).toBe("winded"); expect(answer.at - ask.at).toBeGreaterThan(4); expect(answer.at - ask.at).toBeLessThan(6.3);
      expect(go("unconscious").every((e) => e.who === "pit")).toBe(true);
    }
  });
  it("gives no thumb up while he sits hurt in a burning car, and does so once the fire is out", () => {
    for (let seed = 1; seed <= 4; seed++) {
      const mine = car(0, 0), ctx = { burning: true }, steps = [];
      const { D } = drive([mine], CRASH(), { seed, until: 40, ctx, each: (t, D, c) => {
        if (Math.abs(t - 3.6) < DT / 2) D.begin(0, news(mine, { fire: true, condition: { level: "hurt", awake: true, walk: false, arm: 0, leg: 1, name: "hurt" } }));
        c.burning = t < 25; const p = D.actors[0].st.phase; if (steps.at(-1)?.[1] !== p) steps.push([t, p]);
      } });
      const during = steps.filter(([t]) => t < 24).map((s) => s[1]);
      expect(during, `seed ${seed}`).toContain("shields himself"); expect(during).not.toContain("thumb up"); expect(D.actors[0].st.out).toBe(false);
    }
  });
  it("lets him drive on when he does", () => {
    const mine = car(0, 0), { D, words } = drive([mine], (t) => (t < 4.6 ? CRASH()(t) : Math.min(30, (t - 4.6) * 8)), { until: 9 }); expect(words.at(-1).kind).toBe("onward"); expect(D.actors.some((a) => a.on)).toBe(false); expect(mine.userData.empty).toBe(false);
  });
  it("moves head and hands from the first second after the stop", () => {
    for (let seed = 1; seed <= 6; seed++) {
      const mine = car(0, 0), P = [], hand = (a) => a.m.body.limbs.flatMap((l) => Array.from(l.wrist)).slice(0, 6); let last = 1.2, gap = 0, was = null;
      drive([mine], CRASH(), { seed, until: 12, each: (t, D) => { const a = D.actors.find((b) => b.on); if (!a || t < 1.7) return; const now = [...hand(a).map((v, i) => v - (i % 3 === 2 ? mine.position.z : 0)), a.m.look.yaw, a.m.look.pitch]; if (!was) { was = now; last = t; } if (now.some((v, i) => Math.abs(v - was[i]) > 0.04)) { was = now; last = t; } gap = Math.max(gap, t - last); P.push(gap); } });
      expect(P.length).toBeGreaterThan(300); expect(gap, `seed ${seed}`).toBeLessThan(2.2);
    }
  });
  it("answers every answer with something that fits it", () => {
    const CASES = [["fine", {}], ["hit", { hit: true }], ["mine", { own: true }], ["dazed", { cond: "dizzy" }], ["winded", { cond: "winded" }], ["winded", { cond: "limp" }], ["hurt", { cond: "hurt", walk: false }], ["hurt", { cond: "leg", walk: false, roof: true }], ["roof", { roof: true }], ["stuck", { trapped: true }], ["fire", { fire: true }], ["stuck", { trapped: true, fire: true }]];
    for (const [kind, how] of CASES) expect(answerFor(how), JSON.stringify(how)).toBe(kind);
    const bad = { roof: /wheel|traffic|neutral|all good|get out safely|climb/i, stuck: /wheel|traffic|all good|get out|climb/i, hurt: /wheel|traffic|all good|glad|get out safely|climb|up/i, fire: /wheel back|traffic|all good|stay|wait|sit|time/i, dazed: /wheel|traffic|all good/i, winded: /wheel|traffic|all good/i, stuck_fire: /get out|wheel|traffic|two minutes/i };
    for (const [answer, no] of Object.entries(bad)) for (const L of [RADIO[answer === "stuck_fire" ? "reply_burning" : replyTo(answer)]]) for (const s of L) if (!/don't try to get out/i.test(s)) expect(s, `after "${answer}"`).not.toMatch(no);
    for (const kind of Object.keys(RADIO)) if (!/^(ask|reply|onward|silent|stuck_fire|fire)/.test(kind)) expect(replyTo(kind)).toMatch(/^reply_/);
  });
  it("says to get out when it burns, and he does not wait for anything", () => {
    for (let seed = 1; seed <= 8; seed++) {
      const mine = car(0, 0); let belts = 0, out = 0; const { words } = drive([mine], CRASH(), { seed, until: 14, each: (t, D, c) => { const a = D.actors.find((b) => b.on), last = a?.log.at(-1)?.step; if (Math.abs(t - 1.5) < DT / 2) { D.heard(news(mine, { fire: true, severity: 0.6 })); c.burning = true; } if (t > 2) c.runOver = true; if (last === "belts") belts ||= t; if (last === "on the ground") out ||= t; } });
      expect(words[0].kind).toBe("ask_fire"); expect(words.map((w) => w.kind)).toEqual(["ask_fire", "fire", "reply_fire"]); expect(belts - 1.12, `seed ${seed}`).toBeLessThan(1.6); expect(out - 1.12, `seed ${seed}`).toBeGreaterThan(4.5); expect(out - 1.12, `seed ${seed}`).toBeLessThan(7);
    }
  });
  it("hurries up when it begins to burn while he is still in the car", () => {
    for (const at of [1, 5, 9, 14]) { const D = new DriverScene({ ...road(), seed: 2 }), c = { burning: false, fires: [] }; D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, severity: 0.4, byPlayer: true, condition: "ok" }); let out = 0; for (let t = 0; t < 40 && !out; t += DT) { c.burning = t > at; D.update(DT, c, null); if (D.state(0).out) out = t; } expect(out - at, `fire after ${at} s`).toBeLessThan(9); expect(D.events.some((e) => e.kind === "ask_fire")).toBe(true); }
  });
});

describe("an empty seat stays empty", () => {
  const ride = { vehicle: { x: 6, y: 0.1, z: 9, yaw: 0.4, state: 2, fade: 0 }, side: 1, door: [1.25, 0.1], seat: [0.42, 0.44, -0.12], floor: 0.14 };
  const gone = (how) => {
    const mine = car(0, 0), scene = new THREE.Scene(); scene.add(mine); const D = cast(new DriverScene({ ...road(), seed: 2, scene })), v = { ...ride.vehicle };
    D.begin(0, news(mine, { condition: "ok" })); let t = 0;
    for (; t < 160 && D.state(0).phase !== "in the car"; t += DT) { if (t > 45) D.offerRide(0, { ...ride, vehicle: v }); D.update(DT, null, null); }
    expect(D.state(0).phase).toBe("in the car"); how(v); for (let k = 0; k < 300; k++) D.update(DT, null, null); return { D, mine };
  };
  it("ends the scene with the ride, and puts nobody back into the wreck", () => {
    for (const how of [(v) => { v.state = 0; v.x = v.z = 0; }, (v) => { v.state = 3; v.fade = 0.2; }, (v) => { v.x += 400; }]) { const { D, mine } = gone(how); expect(D.actors.some((a) => a.on)).toBe(false); expect(mine.userData.empty).toBe(true); D.end(0); expect(mine.userData.empty).toBe(true); D.reset(); expect(mine.userData.empty).toBe(false); expect(D.left.size).toBe(0); }
  });
  it("lets nobody climb out of the same car twice, until it starts again", () => { const { D, mine } = gone((v) => { v.state = 0; }); expect(D.begin(1, news(mine))).toBe(false); expect(mine.userData.empty).toBe(true); D.bringBack(mine); expect(mine.userData.empty).toBe(false); expect(D.begin(1, news(mine))).toBe(true); });
  it("rolls along with him as long as the medical car is in the picture", () => {
    const mine = car(0, 0), scene = new THREE.Scene(); scene.add(mine); const D = new DriverScene({ ...road(), seed: 2, scene }), v = { ...ride.vehicle }; D.begin(0, news(mine, { condition: "ok" }));
    for (let t = 0; t < 160 && D.state(0).phase !== "in the car"; t += DT) { if (t > 45) D.offerRide(0, { ...ride, vehicle: v }); D.update(DT, null, null); }
    v.state = 3; for (let k = 0; k < 600; k++) { v.z += 14 * DT; D.update(DT, null, null); const p = D.actors[0].m.body.pelvis; expect(Math.hypot(p[0] - v.x, p[2] - v.z)).toBeLessThan(1); }
  });
});

describe("two cars at once", () => {
  const rival = (m, i) => ({ pos: { x: m.position.x, y: 0, z: m.position.z }, quat: m.quaternion, byPlayer: false, carIndex: i, level: 2, severity: 0.4, model: m, condition: "ok" });
  it("lets the second driver get out by himself although the crews have only heard of him", () => {
    const a = car(0, 0), b = car(1, 14), scene = new THREE.Scene(); scene.add(a, b); const D = new DriverScene({ ...road(), seed: 4, scene }); D.heard(rival(a, 1)); D.begin(0, rival(a, 1)); D.heard(rival(b, 2)); let out = 0;
    for (let t = 0; t < 60; t += DT) { D.update(DT, null, null); const c = D.actors.find((x) => x.on && x.model === b); if (c?.st.out) out ||= t; } expect(out).toBeGreaterThan(5); expect(out).toBeLessThan(40);
  });
  it("goes on with him when the crews start work in his place, and hands him over when they come to him", () => {
    const cars = [car(0, 0), car(1, 14), car(0, 60)], scene = new THREE.Scene(); scene.add(...cars); const D = cast(new DriverScene({ ...road(), seed: 4, scene })); D.heard(rival(cars[1], 2)); for (let t = 0; t < 45; t += DT) D.update(DT, null, null);
    const him = D.actors.find((x) => x.on); expect(him.model).toBe(cars[1]); D.begin(him.slot, rival(cars[2], 3)); expect(him.on).toBe(true); expect(D.actors.filter((x) => x.on).length).toBe(2); D.end(him.slot); expect(him.on).toBe(true); D.begin(1 - him.slot, rival(cars[1], 2)); expect(him.alone).toBe(false); D.end(him.slot); expect(him.on).toBe(false); expect(cars[1].userData.empty).toBe(true);
  });
  it("plays the player's driver once the run is over, crews or not", () => {
    const mine = car(0, 0); let out = 0; drive([mine], CRASH(), { until: 45, each: (t, D, c) => { if (Math.abs(t - 3.6) < DT / 2) D.heard(news(mine, { condition: "ok" })); if (t > 11) c.runOver = true; if (t < 11) expect(D.actors.some((a) => a.on && !a.knocked)).toBe(false); if (D.actors.some((a) => a.on && a.st.out)) out ||= t; } }); expect(out).toBeGreaterThan(15); expect(out).toBeLessThan(44);
  });
});

describe("the camera that watches from outside", () => {
  it("he does not walk into it, waits where it sees him, and it stays above his head", () => {
    for (const yaw of [0.4, 1.6, 2.7, -1.2]) for (let seed = 1; seed <= 3; seed++) {
      const camPos = new THREE.Vector3(Math.sin(yaw) * 11.5, 3.6, Math.cos(yaw) * 11.5), ctx = { carPos: new THREE.Vector3(0, 0.3, 0), carQuat: new THREE.Quaternion(), carVel: new THREE.Vector3(), camPos, racing: true, fires: [] }, D = new DriverScene({ ...road(), seed });
      D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: ctx.carQuat, byPlayer: true, severity: 0.4, condition: "ok", seed }); let near = 99, end = null; const a = D.actors[0], h = a.m.body.pos[BONES.head];
      for (let t = 0; t < 70; t += DT) { D.update(DT, ctx, null); if (a.st.out) near = Math.min(near, Math.hypot(h[0] - camPos.x, h[2] - camPos.z)); if (["arms folded", "hands on hips", "paces"].includes(a.log.at(-1)?.step)) end = [h[0], h[2]]; }
      const over = D.headroom(h[0] + 0.3, h[2]) - h[1]; expect(D.headroom(h[0] + 5, h[2])).toBe(-Infinity);
      expect(end, `yaw ${yaw}, seed ${seed}`).toBeTruthy(); expect(near, `yaw ${yaw}, seed ${seed}`).toBeGreaterThan(3.5); expect(over).toBeGreaterThan(0.9);
    }
  });
});

describe("handed over to the medics", () => {
  it("still answers on the radio while somebody else moves him", () => {
    for (let seed = 1; seed <= 4; seed++) {
      const mine = car(0, 0), { words } = drive([mine], CRASH(), { seed, until: 16, each: (t, D) => { if (Math.abs(t - 2.4) < DT / 2) D.heard(news(mine, { condition: "winded" })); const a = D.actors.find((b) => b.on); if (a && t > 4.3) { a.it = null; a.update = () => {}; } } });
      expect(words.map((w) => w.kind), `seed ${seed}`).toEqual(["ask", "winded", "reply_winded"]);
    }
  });
});

describe("waiting where it is safe, until he is fetched", () => {
  const RAIL = (x, half = 14) => ({ pos: [x, 0.4, 0], half: [0.16, 0.4, half], yaw: 0 }), UP = { x: 0, y: 0, z: 0, w: 1 };
  /** A crash at the origin, seen from the first moment of standing still to `until`. */
  const wait = (info, { boxes = [], until = 90, each = null, ride = null, vehicles = null } = {}) => {
    const D = cast(new DriverScene({ ...road(), layout: { worldColliders: boxes }, seed: 5 })); if (vehicles) D.vehicles = vehicles;
    D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: UP, severity: 0.4, condition: "ok", ...info }); const a = D.actors[0];
    for (let t = 0; t < until; t += DT) { if (ride && t > ride.at) D.offerRide(0, ride); each?.(a, t, D); D.update(DT, null, null); }
    return { a, D, steps: a.log.map((e) => e.step) };
  };
  it("takes helmet and gloves off only behind a barrier or ten metres from the wreck", () => {
    let off = 0; const GEAR = ["gloves off", "helmet off", "balaclava off"];
    for (const boxes of [[], [RAIL(5)]]) for (let seed = 1; seed <= 6; seed++) for (const fire of [false, true]) wait({ seed, fire }, { boxes, until: 100, each: (a) => { const s = a.log.at(-1); if (GEAR.includes(s?.step) && !s.seen) { s.seen = true; off++; expect(a.behind || a.fromCar(a.m.x, a.m.z) > 9.6, `seed ${seed}: ${s.step} ${a.fromCar(a.m.x, a.m.z).toFixed(1)} m from the car`).toBe(true); } } });
    expect(off).toBeGreaterThan(24);
  });
  it("puts the steering wheel back only on a level car that does not burn, and only when he is fine", () => {
    const tilt = (deg) => ({ x: 0, y: 0, z: Math.sin(deg * Math.PI / 360), w: Math.cos(deg * Math.PI / 360) }), on = (info) => [1, 2, 3, 4].filter((seed) => wait({ seed, ...info }, { until: 60 }).steps.includes("wheel on")).length;
    expect(on({})).toBe(4); expect(on({ quat: tilt(24) })).toBe(0); expect(on({ fire: true })).toBe(0); expect(on({ condition: "winded" })).toBe(0);
  });
  it("holds on to the car for a moment after a very hard hit, not after a small one and not in a fire", () => {
    const held = (info) => [1, 2, 3].filter((seed) => wait({ seed, ...info }, { until: 60 }).steps.includes("holds on to the car")).length;
    expect(held({ severity: 0.95 })).toBe(3); expect(held({ severity: 0.4 })).toBe(0); expect(held({ severity: 0.95, fire: true })).toBe(0);
  });
  it("neither walks past a car that burned nor back to it", () => {
    for (let seed = 1; seed <= 6; seed++) {
      let near = 99, clear = false; wait({ seed, fire: true }, { until: 130, ride: { at: 50, vehicle: { x: 7, y: 0.1, z: seed % 2 ? 11 : -11, yaw: 0.2 }, side: 1, door: [1.25, 0.1], seat: [0.42, 0.44, -0.12], floor: 0.14 }, each: (a) => { const d = a.fromCar(a.m.x, a.m.z); clear ||= d > 7; if (clear) near = Math.min(near, d); } });
      expect(clear, `seed ${seed}`).toBe(true); expect(near, `seed ${seed}`).toBeGreaterThan(5);
    }
  });
  it("goes on waiting like somebody who waits when he cannot get to the door, and tries again", () => {
    const vehicle = { x: 7, y: 0.1, z: 12, yaw: 0, doors: [0, 0, 0, 0], pivots: [] }; vehicle.pivots[7] = [0.97, 0.9, 0.9]; let last = null, still = 0, worst = 0;
    const { a, steps } = wait({ seed: 2 }, { until: 190, ride: { at: 55, vehicle, side: 1, door: [1.45, 0.1], seat: [0.42, 0.44, -0.12], floor: 0.14 }, each: (x, t) => { if (t < 60) return; const b = x.m.body, now = [...b.limbs[0].wrist, ...b.limbs[1].wrist, x.m.look.yaw, x.m.look.pitch, x.m.x, x.m.z]; if (!last || now.some((v, i) => Math.abs(v - last[i]) > 0.04)) { last = now; still = t; } worst = Math.max(worst, t - still); } });
    expect(a.st.noWay).toBeGreaterThan(1); expect(steps).not.toContain("gets in"); expect(a.st.done).toBe(false); expect(worst).toBeLessThan(9);
    vehicle.doors[2] = 1; for (let k = 0; k < 60 * 60 && !a.sat; k++) { a.o.offerRide(0, { vehicle, side: 1, door: [1.45, 0.1], seat: [0.42, 0.44, -0.12], floor: 0.14 }); a.o.update(DT, null, null); } expect(a.sat).toBe(true);
  });
  it("climbs back over the barrier when he is fetched, and goes round it if he cannot", () => {
    let over = 0; for (let seed = 1; seed <= 4; seed++) { const { a, steps } = wait({ seed }, { boxes: [RAIL(4.6)], until: 150, ride: { at: 70, vehicle: { x: 2, y: 0.1, z: 12, yaw: 0 }, side: 1, door: [1.25, 0.1], seat: [0.42, 0.44, -0.12], floor: 0.14 } }); over += steps.filter((s) => s === "over the barrier").length > 1; expect(a.sat, `seed ${seed}: ${steps.at(-1)}`).toBe(true); }
    expect(over).toBeGreaterThan(1);
  });
  it("finds a clear gap between tire stacks along a blocking barrier and carefully climbs over to reach the medical car", () => {
    // Reproduce the user's screenshot: a long barrier wall separating driver and medical car,
    // lined on the driver's side with two dense tire stacks leaving a ~1.3 m clear wall gap at z = 0.
    const boxes = [
      { pos: [6.0, 0.48, 0], half: [0.16, 0.48, 30], yaw: 0 },
      { pos: [5.0, 0.56, -4.65], half: [0.85, 0.56, 4.0], yaw: 0 },
      { pos: [5.0, 0.56, 4.65], half: [0.85, 0.56, 4.0], yaw: 0 },
    ];
    const D = cast(new DriverScene({ ...road(), layout: { worldColliders: boxes }, seed: 7 }));
    const ride = { vehicle: { x: 10.5, y: 0.1, z: 0.4, yaw: Math.PI, state: 2, fade: 0 }, side: 1, door: [1.25, 0.1], seat: [0.42, 0.44, -0.12], floor: 0.14 };
    D.begin(0, { pos: { x: 0, y: 0.3, z: 0 }, quat: UP, severity: 0.3, condition: "ok", seed: 7 });
    const a = D.actors[0];
    // Place the driver right in front of the tire stacks on the far side (behind === false, wall === null)
    for (let t = 0; t < 20 && !a.st.out; t += DT) D.update(DT, null, null);
    a.behind = false;
    a.wall = null;
    a.m.place(2.8, 2.2, Math.PI * 0.5);
    a.st.phase = "watches";
    a.st.wants = "ride";
    a.it = a.getIn();
    a.wait = 0;
    D.offerRide(0, ride);
    let climbed = false, foundGap = false, hitTire = false;
    for (let t = 0; t < 45 && !a.sat; t += DT) {
      D.update(DT, null, null);
      const step = a.log.at(-1)?.step;
      if (step === "finds a clear spot at the barrier") foundGap = true;
      if (step === "over the barrier") climbed = true;
      // Verify the driver never walks inside either tire stack
      const mx = a.m.x, mz = a.m.z;
      if (mx > 4.25 && mx < 5.75 && Math.abs(mz) > 0.75 && Math.abs(mz) < 8.55) hitTire = true;
    }
    expect(foundGap).toBe(true);
    expect(climbed).toBe(true);
    expect(hitTire).toBe(false);
    expect(a.sat).toBe(true);
  });
  it("steps out of the way of a vehicle that comes straight at him while he stands", () => {
    for (let seed = 1; seed <= 4; seed++) {
      const truck = { x: 0, z: -400, yaw: 0, spec: { W: 2.4, L: 6 } }; let hit = 0, aim = 0;
      wait({ seed }, { until: 95, vehicles: [truck], each: (a, t) => { if (t < 60) return; if (!aim) { aim = t; truck.x = a.m.x + 0.3; truck.z = a.m.z - 30; } truck.z += 5 * DT; if (Math.abs(a.m.x - truck.x) < 1.35 && Math.abs(a.m.z - truck.z) < 3.15) hit++; } });
      expect(hit, `seed ${seed}`).toBe(0);
    }
  });
});
