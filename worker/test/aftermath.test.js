import { describe, expect, it } from "vitest";
import { Aftermath, RED, SESSION_OVER, heatAt, keepAway } from "../public/js/aftermath.js";
import { CARE, makeBlow } from "../public/js/injury.js";

// What the game does about a crash: when nobody steers any more, when the camera steps back, when a race stops.

const blow = (o) => makeBlow({ tick: 400, kind: 2, ...o });
const run = (a, sec, s = {}, each = null) => { for (let i = 0; i < sec * 60; i++) { const o = a.frame(1 / 60, s); each?.(o, i / 60); } return a.out; };
/** A blow of the wanted rank, the same on every machine. */
function crash(a, rank, more = {}) {
  for (let v = 3; v < 120; v += 1) for (let tick = 1; tick < 12; tick++) {
    a.start({ track: 7, race: a.race }); a._hit(blow({ front: v, tick, ...more })); if (a.you.rank === rank) return a;
  }
  throw new Error("no such crash");
}
const fresh = (race = false) => { const a = new Aftermath(); a.setShown(true); a.race = race; return a.start({ track: 7, race }); };

describe("the driver", () => {
  it("nothing happens on a clean lap or after a knock", () => {
    const a = fresh(); a._hit(blow({ front: 4, kind: 0 })); const o = run(a, 20, { speed: 50 });
    expect(o).toMatchObject({ cut: false, over: false, wide: 0, solemn: false, red: "", say: "" }); expect(o.narrow).toBe(0); expect(a.lines()).toEqual([]);
  });
  it("lets go of the wheel at once when unconscious, even while the car still rolls", () => {
    const a = crash(fresh(), 4); a.you.out = 30; const o = a.frame(1 / 60, { speed: 40 });
    expect(o.cut).toBe(true); expect(o.solemn).toBe(true); expect(o.red).toBe(RED.you);
  });
  it("nobody talks to him about repairs or records while he is unconscious, however light the injury", () => {
    const a = crash(fresh(), 2); a.you.out = 12; const o = run(a, 0.5, { speed: 0 });
    expect(a.you.awake).toBe(false); expect(a.you.rank).toBe(2); expect(o.solemn).toBe(true);
    run(a, 14, { speed: 0 }); expect(a.you.awake).toBe(true); expect(a.out.solemn).toBe(false);
  });
  it("a broken bone ends the run when the car has stopped, without drama", () => {
    const a = crash(fresh(), 2); a.you.out = 0; let o = a.frame(1 / 60, { speed: 30 }); expect(o.cut).toBe(false);
    o = run(a, 2, { speed: 0 }); expect(o.cut).toBe(true); expect(o.over).toBe(true); expect(o.wide).toBe(0); expect(o.solemn).toBe(false); expect(a.lines().length).toBeGreaterThan(0);
    o = a.frame(1 / 60, { speed: 4 }); expect(o.cut).toBe(true); expect(a.start({}).out.cut).toBe(false); // rolling on down a slope gives him nothing back
  });
  it("camera and sound: first closer to him, then away from him", () => {
    const a = crash(fresh(), 5 - 1), seen = []; a.you.out = Infinity;
    run(a, 12, { speed: 0 }, (o, t) => { if (Math.abs(t % 1) < 0.01) seen.push(o.wide); });
    expect(seen[0]).toBe(0); expect(seen[3]).toBe(1); expect(seen.at(-1)).toBe(2); expect(a.out.narrow).toBeGreaterThan(0.9); expect(a.out.silent).toBe(1);
  });
  it("a fire kills only as fast as it is seen to burn, and not once he is out", () => {
    const burn = (s) => { const a = fresh(); a._hit(blow({ rear: 20 })); a.you.out = 0; let t = 0; while (t < 1200 && a.you.rank < 5) { a.frame(0.1, s); t += 0.1; } return t; };
    const engine = heatAt(0, 0, 0, 1, null), inside = heatAt(0, 0, 0, 0, [{ active: true, pos: { x: 0, y: 0, z: 0.5 }, radius: 2.4, strength: 1 }]), far = heatAt(0, 0, 0, 0, [{ active: true, pos: { x: 9, y: 0, z: 0 }, radius: 2, strength: 1 }]);
    expect(far.flames).toBe(0); expect(inside.flames).toBe(1); expect(engine.flames).toBeLessThan(0.4);
    const inFlames = burn({ ...inside, speed: 0 }), behind = burn({ ...engine, speed: 0 });
    expect(inFlames).toBeGreaterThan(30); expect(inFlames).toBeLessThan(110); expect(behind).toBeGreaterThan(100); expect(burn({ ...inside, out: true })).toBeGreaterThan(1000);
  });
  it("a fire is announced for one frame, and only by a hard hit at tank or engine", () => {
    let fires = 0, seen = 0; const a = fresh();
    for (let k = 0; k < 400; k++) { a.start({ track: k }); a._hit(blow({ rear: 72, z: -1.9, tick: k })); const f = a.frame(1 / 60, {}).fire; if (f >= 2) { fires++; if (a.frame(1 / 60, {}).fire) seen++; } }
    expect(fires).toBeGreaterThan(5); expect(fires).toBeLessThan(120); expect(seen).toBe(0);
    for (let k = 0; k < 400; k++) { a.start({ track: k }); a._hit(blow({ front: 25, kind: 0, z: 2, tick: k })); expect(a.frame(1 / 60, {}).fire).toBeLessThan(2); }
  });
  it("help in time keeps somebody alive who would die alone", () => {
    let alone = 0, helped = 0;
    for (let k = 0; k < 60; k++) for (const care of [CARE.NONE, CARE.MEDIC]) {
      const a = fresh(); a.start({ track: k }); a._hit(blow({ front: 52, tick: k })); if (a.you.rank !== 4 || a.you.cause === "blow") continue;
      for (let t = 0; t < 2400; t++) a.frame(1, { speed: 0, care: t > 40 ? care : 0 });
      if (a.you.rank === 5) care ? helped++ : alone++;
    }
    expect(alone).toBeGreaterThan(0); expect(helped).toBeLessThan(alone);
  });
  it("not shown: nobody is more than shaken, but the run is over all the same", () => {
    const a = fresh(); a.setShown(false); crash(a, 5 - 1); a.setShown(false); const o = run(a, 9, { speed: 0 });
    expect(a.condition.level).toBe("bruised"); expect(a.condition.awake).toBe(true); expect(o.wide).toBe(0); expect(o.narrow).toBe(0); expect(o.over).toBe(true);
    for (const l of a.lines()) expect(l).not.toMatch(/survive|hospital|critical|broken/i);
  });
  it("with injuries hidden the race still stops, and no word says that somebody is hurt", () => {
    const a = fresh(true); a.setShown(false); crash(a, 4); a.setShown(false); run(a, 9, { speed: 0 });
    expect(a.out.red).toBe(RED.accident); for (const l of a.lines()) expect(l).not.toMatch(/hurt/);
    const b = fresh(true); b.setShown(false); let rank = 0; for (let v = 20; v < 110 && rank < 3; v += 2) rank = b.rival(4, { v, nx: 1, nz: 0, yaw: 0, kind: 2, tick: v }).rank;
    expect(rank).toBeGreaterThan(2); expect(b.out.red).toBe(RED.accident); expect(b.news(4, "Marek")).not.toMatch(/hurt|hospital/);
  });
  it("a new run knows nothing of it", () => {
    const a = crash(fresh(true), 4); run(a, 5, { speed: 0 }); a.start({ track: 7, race: false });
    expect(a.out).toMatchObject({ cut: false, over: false, wide: 0, narrow: 0, silent: 0, solemn: false, red: "", say: "", end: "" }); expect(a.you.rank).toBe(0); expect(a.lines()).toEqual([]);
  });
});

describe("the others", () => {
  it("a rival who brushes the rail drives home, one who meets a wall head on stops the race", () => {
    const a = fresh(true); let r = a.rival(3, { v: 6, nx: 1, nz: 0, yaw: 0, kind: 1 }); expect(r.rank).toBeLessThan(2); expect(a.out.red).toBe("");
    let hard = null; for (let v = 40; v < 110 && !hard; v += 2) { r = a.rival(4, { v, nx: 0, nz: -1, yaw: 0, kind: 2, tick: v }); if (r.rank >= 3) hard = r; }
    expect(hard).not.toBe(null); expect(a.out.red).toBe(RED.driver); const said = []; run(a, 4, { speed: 60 }, (o) => { if (o.say) said.push(o.say); });
    expect(said.length).toBe(1); expect(said[0]).toMatch(/bad accident/); expect(a.out.solemn).toBe(true); expect(a.out.cut).toBe(false);
    expect(a.news(4, "Marek")).toMatch(/hurt/); expect(a.lines()).toEqual([`The race was stopped because ${RED.driver}`]);
  });
  it("the radio waits until the medics have looked at him", () => {
    const a = fresh(true); let v = 30; while (a.rival(5, { v, nx: 0, nz: -1, kind: 2, tick: 9, name: "Ilse Brandt" }).rank < 2) v += 3;
    expect(a.rivalCondition(5).level).not.toBe("unhurt"); expect(a.rivalCondition(6)).toBe(undefined);
    let at = -1, line = ""; run(a, 70, { speed: 60 }, (o, t) => { if (/Ilse/.test(o.say)) { at = t; line = o.say; } });
    expect(at).toBeGreaterThan(30); expect(line).toMatch(/medics/); expect(line).not.toMatch(/dead|die|kill/i);
  });
  it("two cars that touch without a direction share the blow", () => {
    const a = fresh(true);
    for (let i = 0; i < 12; i++) {
      a.rival(i, { v: 40, nx: 0, nz: 0, yaw: 1, tick: 100 + i });
      const b = a._blow; expect(Math.hypot(b.front, b.side)).toBeCloseTo(22); expect(b.rear).toBe(0); expect(b.kind).toBe(9);
    }
  });
  it("front and side of a rival are told apart", () => {
    const a = fresh(true); a.rival(1, { v: 20, nx: 0, nz: -1, yaw: 0 }); expect(a._blow.front).toBeCloseTo(20); expect(a._blow.side).toBeCloseTo(0);
    a.rival(2, { v: 20, nx: 0, nz: -1, yaw: Math.PI / 2 }); expect(a._blow.side).toBeCloseTo(20); expect(a._blow.front).toBeCloseTo(0);
  });
  it("people who are hurt stop the race; driving into them on purpose ends the session", () => {
    const a = fresh(true); a.people({ state: 1, byPlayer: true, deliberate: true }); expect(a.out.red).toBe(""); expect(a.out.end).toBe("");
    a.people({ state: 4, byPlayer: true, deliberate: false }); expect(a.out.red).toBe(RED.people); expect(a.out.end).toBe(""); expect(a.frame(1 / 60, { speed: 9 }).cut).toBe(false);
    const said = (rank) => { const b = rank ? crash(fresh(true), rank) : fresh(true), out = []; b.people({ state: 4, byPlayer: true, deliberate: false }); for (let t = 0; t < 4; t += 1 / 60) { const s = b.frame(1 / 60, { speed: 9 }).say; if (s) out.push(s); } return out; };
    expect(said(0)).toEqual(["People have been hurt beside the track. Take it slowly back to the pits."]); expect(said(4)).toEqual(["People have been hurt beside the track."]);
    a.people({ state: 5, byPlayer: true, deliberate: true }); const o = run(a, 2, { speed: 20 });
    expect(o).toMatchObject({ cut: true, over: true, end: "people", black: 1, solemn: true, wide: 1 }); expect(a.lines()).toEqual([SESSION_OVER.line]);
  });
  it("the words are plain and short", () => {
    for (const s of [SESSION_OVER.title, SESSION_OVER.line, ...Object.values(RED)]) { expect(s.length).toBeLessThan(75); expect(s).not.toMatch(/!|kill|victim|blood/i); }
  });
  it("a camera keeps its distance", () => {
    const c = { x: 3, y: 1, z: 0 }; expect(keepAway(c, { active: true, x: 0, y: 0, z: 0 }, 18)).toBe(true); expect(Math.hypot(c.x, c.z)).toBeCloseTo(18); expect(c.y).toBeGreaterThan(2.5);
    expect(keepAway(c, { active: false, x: 0, y: 0, z: 0 })).toBe(false); expect(keepAway({ x: 40, y: 1, z: 0 }, { active: true, x: 0, y: 0, z: 0 })).toBe(false);
  });
});
