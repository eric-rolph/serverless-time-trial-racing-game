import { describe, expect, it } from "vitest";
import { NarrowEar, breathAt, keepSolemn } from "../public/js/aftermath-audio.js";

const param = (value = 0) => ({ value, setTargetAtTime(v) { this.value = v; } });
class Node { constructor() { this.to = []; this.frequency = param(); this.Q = param(); this.gain = param(1); } connect(n) { this.to.push(n); return n; } disconnect(n) { this.to = this.to.filter((x) => x !== n); } start() { this.started = true; } }
const context = () => ({ sampleRate: 8000, currentTime: 0, made: 0, createGain() { this.made++; return new Node(); }, createBiquadFilter() { this.made++; return new Node(); }, createBufferSource() { this.made++; return new Node(); }, createBuffer: (c, n) => { const d = new Float32Array(n); return { getChannelData: () => d }; } });
function sound() { const ctx = context(), bus = new Node(), master = new Node(); bus.connect(master); return { ctx, bus, master, muted: false }; }

describe("the narrow ear", () => {
  it("builds nothing until it is needed, waits for the sound, and builds once", () => {
    const a = sound(), e = new NarrowEar(a); for (let i = 0; i < 60; i++) e.update(0, 1 / 60); expect(a.ctx.made).toBe(0); expect(a.bus.to).toEqual([a.master]);
    const late = new NarrowEar({}); expect(() => late.update(1, 1 / 60)).not.toThrow();
    e.update(0.5, 1 / 60); const n = a.ctx.made; for (let i = 0; i < 300; i++) e.update(1, 1 / 60); expect(a.ctx.made).toBe(n); expect(a.bus.to).toEqual([e.dull]);
  });
  it("the world goes dull and far, and comes back whole", () => {
    const e = new NarrowEar(sound()); e.update(1, 1 / 60); expect(e.dull.frequency.value).toBeLessThan(500); expect(e.far.gain.value).toBeLessThan(0.25); expect(e.wind.gain.value).toBeGreaterThan(0.05);
    e.update(0, 1 / 60); expect(e.dull.frequency.value).toBe(20000); expect(e.far.gain.value).toBe(1); expect(e.breath.gain.value).toBe(0); expect(e.wind.gain.value).toBe(0);
  });
  it("somebody unconscious breathes slowly, somebody who has died does not", () => {
    const loud = (s) => { const e = new NarrowEar(sound()); let m = 0; for (let i = 0; i < 700; i++) { e.update(1, 1 / 60, s); m = Math.max(m, e.breath.gain.value); } return m; };
    expect(loud({ alive: true, awake: true })).toBeGreaterThan(loud({ alive: true, awake: false })); expect(loud({ alive: true, awake: false })).toBeGreaterThan(0.05); expect(loud({ alive: false, awake: false })).toBe(0);
    let breaths = 0; for (let t = 0, on = false; t < 60; t += 0.02) { const x = breathAt(t, false) > 0.42; if (x && !on) breaths++; on = x; } expect(breaths).toBeGreaterThanOrEqual(9); expect(breaths).toBeLessThanOrEqual(12);
  });
  it("a muted game stays silent", () => { const a = sound(); a.muted = true; const e = new NarrowEar(a); for (let i = 0; i < 200; i++) { e.update(1, 1 / 60); expect(e.breath.gain.value).toBe(0); expect(e.wind.gain.value).toBe(0); } });
});

describe("nobody cheers", () => {
  it("cheers, praise and coaching stop, a gasp, a warning and the red flag do not", () => {
    const said = [], audio = { triggerCrowdCheer: (k) => said.push(k), crowdRelief: () => said.push("relief") };
    class Eng { emit(c) { said.push(`e:${c}`); return 1; } emitExternal(m) { said.push(m); return 1; } submitSpotterEvent(e) { said.push(`s:${e.code}`); return 1; } notifySector() { said.push("purple"); } notifyTrackRecord() { said.push("track"); } }
    const engineer = new Eng(), after = { out: { solemn: false } }, off = keepSolemn(after, { audio, engineer });
    const all = () => { for (const k of ["record", "overtake", "finish", "lead", "chant", "gasp", "panic"]) audio.triggerCrowdCheer(k, 1); audio.crowdRelief(1); engineer.emit("coaching", "x"); engineer.emitExternal("Great pace!", "engineer"); engineer.emitExternal("Red flag.", "engineer", 3, 0, { code: "red_flag" }); engineer.submitSpotterEvent({ code: "car_left" }); engineer.submitSpotterEvent({ code: "clear" }); engineer.notifySector(1, 3, 0); engineer.notifyTrackRecord(0); };
    all(); expect(said.length).toBe(15);
    said.length = 0; after.out.solemn = true; all(); expect(said).toEqual(["gasp", "panic", "Red flag.", "s:car_left"]);
    said.length = 0; after.out.solemn = false; all(); expect(said.length).toBe(15);
    off(); said.length = 0; after.out.solemn = true; all(); expect(said.length).toBe(15); expect(Object.hasOwn(engineer, "emit")).toBe(false);
  });
  it("nobody who cannot go on is told to come in for repairs, but the crowd may be glad for him", () => {
    const said = [], engineer = { emit: (c) => { said.push(c); return 1; }, emitExternal: (m, s, p, t, o) => { said.push(o?.code); return 1; } }, audio = { crowdRelief: () => said.push("relief") };
    const after = { out: { solemn: false, cut: false }, you: { rank: 1 } }; keepSolemn(after, { audio, engineer });
    engineer.emit("damage_box", "x"); expect(said).toEqual(["damage_box"]); // a sore neck: he drives on
    said.length = 0; after.you.rank = 2; engineer.emit("damage_box", "x"); engineer.emitExternal("x", "engineer", 0, 0, { code: "pit_in" }); engineer.emitExternal("x", "engineer", 0, 0, { code: "crash" }); audio.crowdRelief();
    expect(said).toEqual(["crash", "relief"]);
  });
  it("the call about the car waits until it is clear how he is, and is not lost", () => {
    const said = [], engineer = { emit: (c) => { said.push(c); return 1; }, _damageBoxLatched: false }, call = () => { if (!engineer._damageBoxLatched) { engineer._damageBoxLatched = true; engineer.emit("damage_box", "x", 1, 0, {}); } };
    const after = { t: 1.03, out: { solemn: false, cut: false }, you: { rank: 0 }, recorder: { open: true, best: 1.7 } }; keepSolemn(after, { engineer }); // the first tick of a blow of 41 m/s
    call(); engineer.emit("car_ahead", "x"); expect(said).toEqual(["car_ahead"]); // everything else goes on
    after.recorder.open = false; after.t = 1.2; call(); expect(said.length).toBe(1);
    after.t = 1.5; after.recorder.open = true; call(); after.recorder.open = false; after.t = 2.2; call(); expect(said.length).toBe(1); // it rolls on
    after.t = 2.4; call(); call(); expect(said).toEqual(["car_ahead", "damage_box"]); // he can drive on: now, and once
    after.t = 5; after.recorder.open = true; engineer._damageBoxLatched = false; call(); after.recorder.open = false; after.you.rank = 3; after.t = 9; call(); expect(said.length).toBe(2); // he cannot
    after.you.rank = 0; after.t = 0.1; engineer._damageBoxLatched = false; call(); expect(said.length).toBe(3); // a new lap starts from nothing
  });
  it("works with half a sound engine", () => { expect(() => keepSolemn({ out: {} }, {})()).not.toThrow(); });
});
