import { describe, expect, it, vi } from "vitest";
import { FIELD } from "../public/js/field-catalog.js";
import { TracksideRecordings } from "../public/js/trackside-recordings.js";

const param = () => ({ setTargetAtTime(value) { this.value = value; } });
const node = () => ({ connect(to) { return to; }, disconnect() {}, gain: param(), frequency: param(), Q: param() });
const response = key => ({ ok: true, arrayBuffer: async () => ({ key, byteLength: FIELD[key].bytes }) });
const decoded = key => ({ key, numberOfChannels: 2, length: FIELD[key].frames, duration: FIELD[key].frames / 48000 });

function listener() {
  const ctx = {
    currentTime: 1, sampleRate: 48000, state: "running",
    createGain: node, createBiquadFilter: node,
    createBufferSource: () => ({ ...node(), playbackRate: param(), start() {}, stop() {} }),
    decodeAudioData: vi.fn(async data => decoded(data.key)),
  };
  const ear = { set: true, x: 0, y: 1, z: 0, rx: 0, ry: 0, rz: 1 };
  const a = {
    ctx, _pose: ear, _cornerBite: [0, 0, 0, 0], _crowdMood: { hush: 0 },
    audible: true, scene: "drive", quality: 0, channels: { crowd: node() }, rivalOut: node(), crowdBus: node(),
    mix: { master: 1, crowd: 1, rivals: 1, engineer: 1 },
  };
  const get = vi.fn(async url => response(url.split("/").at(-1).slice(0, -4)));
  const f = new TracksideRecordings(a, { compact: false, get });
  f.unlocked = f.full = true;
  f.layout([{ x: 0, y: 1, z: 19, rx: 1, rz: 0, fx: 0, fz: 1, half: 20, back: 1, pa: true, size: 90 }]);
  f.open();
  return { ctx, ear, a, f, get, banks: f.banks };
}

const rival = { id: "car", x: 6, y: 1, z: 2, rpm: 6600, throttle: .8, speed: 60, dist: Math.hypot(6, 2) };

describe("trackside continuity", () => {
  it.each([
    ["cockpit", "bumper", .5, 0],
    ["bumper", "tcam", 1.4, 1],
    ["tv", "tv", .5, 1],
  ])("ignores a small %s to %s cut of %s m but follows a real pass", async (from, to, jump, wet) => {
    const { f, ear, ctx, banks } = listener();
    await Promise.all([banks.warm("power"), banks.warm(wet ? "spray" : "rush")]);
    const step = (camera, speed, cut = 0) => {
      const dt = .02;
      const dx = car.x - ear.x, dist = Math.hypot(dx, car.z);
      // Both cars run at 60 m/s in formation. One camera step gives
      // a large apparent closing speed even inside the velocity limit.
      const toward = (60 + cut / dt - speed) * dx / dist;
      Object.assign(car, { dist, speed, doppler: 343 / (343 - toward) });
      f.rivals.update(f, [car], camera, ctx.currentTime, wet);
      ctx.currentTime += dt;
      ear.x += 60 * dt;
      car.x += speed * dt;
    };
    const car = { ...rival };
    step(from, 60);
    const actor = f.rivals.cars[0], motor = actor.motor;
    expect(motor?.on).toBe(true);
    ear.x += jump;
    if (from === to) f.rivals.resetApproach();
    step(to, 60, jump);
    step(to, 60);
    expect(actor.pass).toBeNull();
    expect(actor.motor).toBe(motor);
    for (let i = 0; i < 12; i++) step(to, 40);
    const pass = actor.pass;
    expect(pass.id).toMatch(wet ? /^s_passwet/ : /^s_flyby/);
    f.rivals.resetApproach();
    step(to, 40);
    step(to, 40);
    expect(actor.pass).toBe(pass);
    expect(actor.motor).toBe(motor);
  });

  it.each([
    ["rivals", "spray", "rush", "applause"],
    ["crowd", "react", "post", "spray"],
    ["engineer", "support", "post", "applause"],
    ["voice mode", "launch", "booth", "rush"],
  ])("turning off %s cancels only affected requests and voices", async (control, pending, queued, needed) => {
    const { a, f, get, banks, ctx } = listener();
    const motorBuffer = await banks.warm("power"), standBuffer = await banks.warm("turnstiles");
    f.rivals.update(f, [rival], "chase", ctx.currentTime, 0);
    f.crowd(ctx.currentTime);
    const motor = f.rivals.cars[0].motor, bed = f.bed;
    expect(motor.on && bed.on).toBe(true);
    let signal;
    get.mockImplementationOnce((url, options) => new Promise((_, reject) => {
      signal = options.signal;
      signal.addEventListener("abort", () => reject(new Error("disabled")));
    }));
    const active = banks.warm(pending), wait = banks.warm(queued), keep = banks.warm(needed);
    if (control === "voice mode") f.full = false;
    else a.mix[control] = 0;
    f.sync();
    expect(signal.aborted).toBe(true);
    expect(f.banks).toBe(banks);
    expect(motor.on).toBe(control !== "rivals");
    expect(bed.on).toBe(control !== "crowd");
    expect(await active).toBeNull();
    expect(await wait).toBeNull();
    expect(await keep).toEqual(decoded(needed));
    expect(get).toHaveBeenCalledTimes(4);
    expect(await banks.warm("power")).toBe(motorBuffer);
    expect(await banks.warm("turnstiles")).toBe(standBuffer);
    expect(get).toHaveBeenCalledTimes(4);
    expect(banks.failures + banks.retry.size + banks.active + banks.jobs.size).toBe(0);
    a.mix.rivals = a.mix.crowd = 0;
    f.sync();
    expect(f.banks).toBeNull();
    expect(banks.bytes).toBe(0);
    expect(motor.on || bed.on).toBe(false);
  });

  it.each(["fetch", "decode"])("a late %s cannot retire or poison a re-enabled request", async phase => {
    const { ctx, a, f, get, banks } = listener();
    let settle, begin;
    const started = new Promise(resolve => { begin = resolve; });
    const paused = new Promise((resolve, reject) => {
      settle = () => phase === "fetch" ? reject(new Error("aborted")) : resolve(decoded("power"));
    });
    (phase === "fetch" ? get : ctx.decodeAudioData).mockImplementationOnce(() => {
      begin();
      return paused;
    });
    const old = banks.warm("power");
    await started;
    a.mix.rivals = 0;
    f.sync();
    a.mix.rivals = 1;
    f.sync();
    const fresh = banks.warm("power");
    expect(fresh).not.toBe(old);
    expect(await old).toBeNull();
    expect(banks.active).toBe(1);
    expect(get).toHaveBeenCalledTimes(1);
    settle();
    const result = await fresh;
    expect(result).toEqual(decoded("power"));
    expect(banks.peek("power")).toBe(result);
    expect(get).toHaveBeenCalledTimes(2);
    expect(banks.bytes).toBe(FIELD.power.frames * 8);
    expect(banks.failures + banks.retry.size + banks.active + banks.jobs.size).toBe(0);
  });
});
