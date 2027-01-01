import { describe, expect, it } from "vitest";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Breeze, roadBounce } from "../public/js/sound-math.js";
import { buildAcoustics, echoDelay, EchoField, locate, wheelSurfaces } from "../public/js/acoustics.js";
import { MusicSynth, PIECES } from "../public/js/music.js";
import { renderUiSound, shortLoudness, soundFor, UI_SOUNDS } from "../public/js/ui-audio.js";
import { cueFor, LATE_S, renderCue, sideOf, VoiceClips } from "../public/js/voice-clips.js";
import { URGENT_LINES } from "../public/js/race-engineer.js";
import { airCutoff, CAR_FIELDS, LOOP_RPM, renderRivalLoops, RivalField, rivalGain, RivalSynth, RIVAL_HEAR_M } from "../public/js/rival-loops.js";
import { soundRpm } from "../public/js/sound-rpm.js";
import { gearTeeth, GEAR_RATIOS } from "../public/js/combustion.js";
import { EngineVoice } from "../public/js/engine-voice.js";
import { CAR } from "../public/js/car-data.js";
import { buildWorldColliders, fnv1a64, parseTrackBytes } from "../public/js/world-colliders.js";

const db = (x) => 20 * Math.log10(x);

/** A flat circuit: two straights along z joined by half circles, `half` metres to each edge. */
function oval(half = 6, step = 4) {
  const center = [], tangent = [], r = 60, straight = 400;
  const add = (x, z, tx, tz) => { center.push([x, 0, z]); tangent.push([tx, 0, tz]); };
  for (let z = 0; z < straight; z += step) add(0, z, 0, 1);
  for (let a = 0; a < Math.PI; a += step / r) add(-r + r * Math.cos(a), straight + r * Math.sin(a), -Math.sin(a), Math.cos(a));
  for (let z = straight; z > 0; z -= step) add(-2 * r, z, 0, -1);
  for (let a = Math.PI; a < 2 * Math.PI; a += step / r) add(-r + r * Math.cos(a), r * Math.sin(a), -Math.sin(a), Math.cos(a));
  return { center, tangent, up: center.map(() => [0, 1, 0]), width: center.map(() => 2 * half), S: center.length };
}
// On the first straight the car looks along +z, and its left is +x
const wall = (x, z, half, more = {}) => ({ pos: [x, 1.2, z], half: [0.2, 1.2, half], yaw: 0, kind: 2, material: 2, ...more });

describe("acoustics", () => {
  it("knows how far the walls stand on each side, how hard they are and what spans the road", () => {
    const track = oval(), p = buildAcoustics(track, [
      wall(10, 100, 40), wall(-27, 100, 40),
      wall(20, 250, 30, { kind: 3, material: 3 }),             // trees are too thin to answer
      wall(9, 300, 20, { kind: 0, material: 0 }),              // tyres swallow it
      { pos: [0, 6, 200], half: [8, 0.5, 0.5], yaw: 0, kind: 1, material: 1 }, // a gantry
    ]);
    const at = (z) => locate(p, 0, z);
    expect(p.left[at(100)]).toBeCloseTo(9.8, 1);
    expect(p.right[at(100)]).toBeCloseTo(26.8, 1);
    expect(p.hardL[at(100)]).toBe(1);
    expect(p.hardL[at(250)]).toBe(0);
    expect(p.hardL[at(300)]).toBeLessThan(0.2);
    expect(p.roof[at(200)]).toBe(1);
    expect(p.roof[at(140)]).toBe(0);
    expect(p.left[at(360)]).toBe(99);
  });

  it("is quick on a real circuit with all its walls", () => {
    const track = parseTrackBytes(readFileSync(new URL("../../assets/tracks/week-902651/track.bin", import.meta.url)));
    const hash = track.hash ?? fnv1a64(track.bytes ?? new Uint8Array(8));
    const colliders = buildWorldColliders(track, hash);
    const list = colliders.colliders ?? colliders;
    let best = Infinity, p;
    for (let i = 0; i < 5; i++) { const t0 = performance.now(); p = buildAcoustics(track, list); best = Math.min(best, performance.now() - t0); }
    expect(best).toBeLessThan(30);
    expect(p.n * p.every).toBeGreaterThan(track.center.length * 0.95);
    let walled = 0;
    for (let k = 0; k < p.n; k++) { if (p.hardL[k] || p.hardR[k]) walled++; expect(p.left[k]).toBeGreaterThan(p.half[k]); }
    expect(walled).toBeGreaterThan(p.n * 0.3);
  });

  it("answers after twice the distance at the speed of sound, on the side the wall is on", () => {
    for (const [metres, ms] of [[2, 11.7], [8, 46.6], [25, 145.8]]) expect(Math.abs(echoDelay(metres) * 1000 / ms - 1)).toBeLessThan(0.1);
    const track = oval(), p = buildAcoustics(track, [wall(8.2, 100, 60)]), sent = [];
    const param = () => ({ value: 0, setTargetAtTime(v) { this.value = v; }, setValueAtTime(v) { this.value = v; }, cancelScheduledValues() {} });
    const node = (extra) => ({ gain: param(), frequency: param(), Q: param(), delayTime: param(), pan: param(), connect(n) { sent.push(n); return n; }, disconnect() {}, ...extra });
    const ctx = { sampleRate: 8000, createGain: node, createBiquadFilter: node, createDelay: node, createStereoPanner: node, createConvolver: node, createBuffer: () => ({ getChannelData: () => new Float32Array(9000) }) };
    const echo = new EchoField(ctx, node(), node());
    const best = (side) => side.taps[side.now];
    echo.update(p, [0, 0, 100], 0, 1, 1, 5);
    expect(best(echo.sides[0]).d.value).toBeCloseTo(echoDelay(8), 3);
    expect(best(echo.sides[0]).level.value).toBeGreaterThan(0.2);
    expect(best(echo.sides[1]).level.value).toBe(0);
    echo.update(p, [6, 0, 100], 0, 1, 1, 6); // over at that wall
    expect(best(echo.sides[0]).d.value).toBeCloseTo(echoDelay(2), 3);
    echo.at = -1; echo.update(p, [0, 0, 100], 0, -1, 1, 7); // the other way round it is on the right
    expect(best(echo.sides[1]).level.value).toBeGreaterThan(0.2);
    expect(best(echo.sides[0]).level.value).toBe(0);
    echo.update(p, [0, 0, 100], 0, -1, 0, 8);
    expect(best(echo.sides[1]).level.value).toBe(0);
  });

  it("sends a car back from the wall behind it to somebody beside the track, later and at another pitch", () => {
    const track = oval(), p = buildAcoustics(track, [wall(16, 100, 90)]); // the eye stands on the right, the wall on the left
    const param = () => ({ value: 0, setTargetAtTime(v) { this.value = v; }, setValueAtTime(v) { this.value = v; }, cancelScheduledValues() {} });
    const node = () => ({ gain: param(), frequency: param(), Q: param(), delayTime: param(), pan: param(), connect: (n) => n, disconnect() {} });
    const ctx = { sampleRate: 8000, createGain: node, createBiquadFilter: node, createDelay: node, createStereoPanner: node, createConvolver: node, createBuffer: () => ({ getChannelData: () => new Float32Array(9000) }) };
    const echo = new EchoField(ctx, node(), node()), eye = { x: -12, y: 2, z: 100 }, right = { x: 0, z: -1 }, left = echo.sides[0], tap = () => left.taps[left.now];
    const heard = (z) => { echo.pass(p, [0, 0.5, z], eye, right, 1, 1 + z / 70); return { later: tap().d.value, level: tap().level.value, pan: left.pan.value }; };
    const beside = heard(100);
    expect(beside.later * 343).toBeCloseTo(43.6 - 12.1, 0); // over the wall and back, less the straight way
    expect(beside.level).toBeGreaterThan(0.1);
    expect(Math.abs(beside.pan)).toBeLessThan(0.05);
    const a = heard(130), b = heard(140); // driving away the echo catches up with the car: it is higher than the car itself
    expect(b.later).toBeLessThan(a.later - 0.003);
    expect(a.pan).toBeLessThan(-0.3);
    expect(echo.sides[1].taps[echo.sides[1].now].level.value).toBe(0); // nothing stands on the right
    echo.pass(p, [0, 0.5, 100], eye, right, 0, 9);
    expect(tap().level.value).toBe(0);
  });

  it("lets road and air have their say: the gap to the ground echo closes with distance, the wind never rests", () => {
    expect(roadBounce(8, 2) * 1000).toBeGreaterThan(0.5);
    expect(roadBounce(60, 2)).toBeLessThan(roadBounce(8, 2) / 5);
    expect(roadBounce(0, NaN)).toBeGreaterThanOrEqual(0);
    const wind = new Breeze(3), v = Array.from({ length: 6000 }, () => (wind.step(1 / 60), wind.a));
    expect(Math.sqrt(v.reduce((s, x) => s + x * x, 0) / v.length)).toBeGreaterThan(0.4);
    expect(Math.max(...v.slice(1).map((x, i) => Math.abs(x - v[i])))).toBeLessThan(0.6);
  });

  it("tells grass from gravel under each wheel", () => {
    const track = oval(), S = track.center.length, mask = new Uint8Array(S * 2);
    for (let i = 0; i < S; i++) mask[i * 2 + 1] = 1; // gravel all along the right
    const car = (x) => ({ pos: [x, 0, 100], wheels: [[0.9, 1.4], [-0.9, 1.4], [0.9, -1.4], [-0.9, -1.4]].map(([dx, dz]) => ({ pos: [x + dx, 0, 100 + dz] })) });
    expect([...wheelSurfaces(track, car(0), mask)]).toEqual([0, 0, 0, 0]);
    expect([...wheelSurfaces(track, car(6), mask)]).toEqual([1, 0, 1, 0]);
    expect([...wheelSurfaces(track, car(-6), mask)]).toEqual([0, 2, 0, 2]);
    expect([...wheelSurfaces(track, car(-9), null)]).toEqual([1, 1, 1, 1]);
    expect(wheelSurfaces(track, car(5.25), mask)[0]).toBeCloseTo(0.5, 1);
    // In a tight bend the first 1.1 m beside the road is a kerb: neither road nor grass
    const n = 120, turn = (i) => (2 * Math.PI * i) / n, bend = { center: [], tangent: [], up: [], width: [], S: n }, kerbs = new Float32Array(4);
    for (let i = 0; i < n; i++) { bend.center.push([40 * Math.cos(turn(i)), 0, 40 * Math.sin(turn(i))]); bend.tangent.push([-Math.sin(turn(i)), 0, Math.cos(turn(i))]); bend.up.push([0, 1, 0]); bend.width.push(12); }
    const under = [...wheelSurfaces(bend, { pos: [34.6, 0, 0], wheels: [35.5, 33.7, 35.5, 32].map((x) => ({ pos: [x, 0, 0] })) }, null, new Float32Array(4), kerbs)];
    expect([...kerbs]).toEqual([0, 1, 0, 0]);
    expect(under).toEqual([0, 0, 0, 1]);
    // A flat painted kerb on the left of a fast bend: a lighter rumble there, gravel on the other side
    track.painted = new Uint8Array(S * 2);
    for (let i = 0; i < S; i++) track.painted[i * 2] = 1;
    const on = (x) => [[...wheelSurfaces(track, car(x), mask, new Float32Array(4), kerbs.fill(0))], [...kerbs]];
    const left = on(5.6), right = on(-5.9);
    expect(left[0]).toEqual([0, 0, 0, 0]);
    expect(left[1][0]).toBeCloseTo(0.45, 5);
    expect(left[1][1]).toBe(0);
    expect(right[0][1]).toBeGreaterThan(1.5);
    expect(right[1]).toEqual([0, 0, 0, 0]);
  });
});

describe("menu sounds", () => {
  it("are short, equally loud and never start or end with a jump", () => {
    expect(UI_SOUNDS.length).toBeGreaterThanOrEqual(10);
    for (const name of UI_SOUNDS) for (const rate of [44100, 48000]) {
      const x = renderUiSound(name, rate);
      expect(x.length / rate).toBeGreaterThanOrEqual(0.01);
      expect(x.length / rate).toBeLessThanOrEqual(0.1201);
      expect(Math.abs(shortLoudness(x, rate) + 30)).toBeLessThan(0.1);
      expect(Math.max(...x.map(Math.abs))).toBeLessThan(0.6);
      expect(Math.abs(x[0]) + Math.abs(x[x.length - 1])).toBeLessThan(0.02);
    }
  });

  it("follow what a button does", () => {
    const button = (id, more = {}, dataset = {}) => ({ id, className: "", dataset, getAttribute: (k) => more[k] ?? null });
    expect(soundFor(button("drive"))).toBe("start");
    expect(soundFor(button("closeMenu"))).toBe("back");
    expect(soundFor(button("testSound", { "aria-pressed": "false" }))).toBe("toggle");
    expect(soundFor(button("showBoard"))).toBe("click");
    expect(soundFor(button("x", {}, { sound: "none" }))).toBe(null);
    expect(soundFor(button("x", {}, { sound: "warning" }))).toBe("warning");
  });

  it("measures loudness as the standard does: a full-scale 997 Hz sine on both channels is 0 LUFS", () => {
    const x = Float32Array.from({ length: 48000 }, (_, i) => Math.sin((2 * Math.PI * 997 * i) / 48000));
    expect(Math.abs(shortLoudness(x, 48000))).toBeLessThan(0.05);
  });
});

describe("urgent radio lines", () => {
  it("sound at once, from their side, all equally loud", () => {
    const loud = [], cues = {};
    for (const [id, [, side]] of Object.entries(URGENT_LINES)) {
      const cue = cueFor(id);
      expect(cue).not.toBe("note"); // each line has a tone that tells what it is about
      expect(sideOf(id)).toBe(side);
      (cues[cue] ??= []).push(id);
      loud.push(shortLoudness(renderCue(cue, 48000), 48000));
    }
    expect(Object.keys(cues).sort()).toEqual(["both", "car", "caution", "clear", "flag"]);
    expect(Math.max(...loud) - Math.min(...loud)).toBeLessThan(1);
  });

  it("need nothing loaded before, sound once per event and leave the talking to the voice when there is one", () => {
    const played = [], v = new VoiceClips();
    const ctx = { sampleRate: 48000, createBuffer: (c, n) => ({ length: n, getChannelData: () => new Float32Array(n) }) };
    v.connect({ ctx, playRadioCue: (b, pan) => { played.push([b.length, pan]); return true; } });
    expect(v.play("car_left_1")).toBe(true); // text only: the tone and the words on the screen are all
    expect(played[0][1]).toBeLessThan(-0.5);
    expect(played[0][0]).toBeGreaterThan(4000);
    expect(v.play("car_left_1", -1)).toBe(true);
    expect(played).toHaveLength(1);
    v.setMode("full");
    expect(v.play("clear_right_2", 1)).toBe(false); // the voice says it
    expect(played).toHaveLength(2);
    expect(played[1][1]).toBeGreaterThan(0.5);
    v.setMode("off");
    v.play("yellow_1", 0);
    expect(played).toHaveLength(2);
  });

  it("drop a spoken answer that comes too late, and offer the spotter only with clips", () => {
    const v = new VoiceClips(), now = performance.now() / 1000;
    expect(v.mode).toBe("text");
    expect(v.speaks).toBe(false);
    expect(v.writes).toBe(true);
    expect(v.accept("car_left", now - LATE_S - 0.1)).toBe(false);
    expect(v.accept("car_left", now - LATE_S + 0.3)).toBe(true);
    expect(v.accept("a line that can wait")).toBe(true);
    expect(v.choices.map(([m]) => m)).toEqual(["full", "text", "off"]);
    v.setMode("spotter");
    expect(v.mode).toBe("text");
    v.clips = {}; v.setMode("spotter");
    expect(v.speaks).toBe(true);
  });
});

describe("music", () => {
  const rate = 24000;
  const take = (m, seconds) => { const n = Math.round((seconds * rate) / 128) * 128, L = new Float32Array(n), R = new Float32Array(n); for (let i = 0; i < n; i += 128) m.render(L.subarray(i, i + 128), R.subarray(i, i + 128)); return [L, R]; };
  const rms = (x) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

  it("is written down completely: every row fits its bar and every layer is used", () => {
    expect(Object.keys(PIECES)).toEqual(["menu", "grid", "results", "replay"]);
    for (const p of Object.values(PIECES)) {
      for (const line of [p.bass, p.figure, p.kick, p.snare, p.hat, ...p.tune]) expect(line).toHaveLength(16);
      for (const c of p.chords) expect(c).toHaveLength(5);
      expect(new Set(p.form.join("")).size).toBeGreaterThanOrEqual(3);
    }
  });

  it("plays every piece without clipping, changes within 150 ms and then falls silent", () => {
    for (const name of Object.keys(PIECES)) {
      const m = new MusicSynth(rate); m.play(name);
      const [L, R] = take(m, 12);
      expect(rms(L.subarray(rate * 2))).toBeGreaterThan(0.02);
      for (const x of [L, R]) for (let i = 0; i < x.length; i += 7) if (!(Math.abs(x[i]) < 0.95)) throw new Error(`${name} ${i} ${x[i]}`);
      const before = rms(take(m, 0.3)[0]);
      m.play(null);
      take(m, 0.15);
      expect(db(rms(take(m, 0.05)[0]) / before)).toBeLessThan(-18);
      take(m, 0.5);
      expect(rms(take(m, 0.2)[0])).toBe(0);
    }
  });

  it("goes over to the next piece without a gap of silence, and quietly under a pause", () => {
    const m = new MusicSynth(rate); m.play("menu"); take(m, 6);
    m.play("grid"); take(m, 0.6);
    expect(m.name).toBe("grid");
    expect(rms(take(m, 0.5)[0])).toBeGreaterThan(0.005);
    const full = new MusicSynth(rate), calm = new MusicSynth(rate);
    full.play("menu"); calm.play("menu", true);
    take(full, 45); take(calm, 45);
    expect(db(rms(take(calm, 5)[0]) / rms(take(full, 5)[0]))).toBeLessThan(-2);
  });
});

describe("the way to the audio thread", () => {
  it("survives the build: every synth is found, and they get along in one audio thread", async () => {
    const { build } = await import("../build.mjs"), js = fileURLToPath(new URL("../public/js/", import.meta.url)), dir = mkdtempSync(join(tmpdir(), "apex-sound-"));
    try {
      const files = new Set(["audio.js", "sound-setup.js"]);
      for (const f of files) for (const [, name] of readFileSync(join(js, f), "utf8").matchAll(/["']\.\/([\w-]+\.js)["']/g)) files.add(name);
      for (const d of ["in/js", "in/media", "in/vendor", "in/data"]) mkdirSync(join(dir, d), { recursive: true });
      writeFileSync(join(dir, "in/media/a.txt"), "the build wants a picture folder");
      for (const f of files) cpSync(join(js, f), join(dir, "in/js", f));
      cpSync(join(js, "../data/rivals.json"), join(dir, "in/data/rivals.json"));
      cpSync(join(js, "../vendor"), join(dir, "in/vendor"), { recursive: true }); // the telemetry panel knows the pedals, and they know the track
      writeFileSync(join(dir, "in/js/app.js"), 'import "./audio.js"; import { setupSound } from "./sound-setup.js"; console.log(setupSound);');
      writeFileSync(join(dir, "in/index.html"), '<head></head><script type="module" src="js/app.js"></script>');
      const made = await build({ from: join(dir, "in"), to: join(dir, "out"), assets: join(dir, "none") });
      const synths = ["engine-voice.js", "brakes.js", "tires-road.js", "crowd-audio.js", "crash-audio.js", "rival-loops.js", "music.js"];
      let page = readFileSync(join(dir, "out", made.first.at(-1).url), "utf8");
      // A collider lookup on the page used to pull in another copy of
      // all the measured bands and the worklet renderers before driving.
      const { SHAPES } = await import("../public/js/crash-shapes.js");
      const crash = readFileSync(join(dir, "out", made.addresses.get("crash-audio.js")), "utf8");
      for (const shape of Object.values(SHAPES)) {
        expect(crash.includes(shape)).toBe(true);
        expect(page.includes(shape)).toBe(false);
      }
      // The score is a part of its own that the page loads by address, and it brings the music along
      const score = made.addresses.get("sound-score.js"), known = [];
      expect(page).toContain(score);
      page += readFileSync(join(dir, "out", score), "utf8");
      class AudioWorkletProcessor {}
      const register = (name) => { expect(known, name).not.toContain(name); known.push(name); }; // the browser refuses a second one
      for (const f of synths) {
        const url = made.addresses.get(f);
        expect(url, f).toBeTruthy();
        expect(page).toContain(url);
        const code = readFileSync(join(dir, "out", url), "utf8").replace(/export\{[^}]*\};?/, "").replaceAll("import.meta.url", '""');
        if (f === "rival-loops.js") {
          expect(code).toContain(made.addresses.get("engine-voice.js"));
          expect(code).not.toContain("./engine-voice.js");
        }
        new Function("registerProcessor", "AudioWorkletProcessor", "sampleRate", "currentTime", code)(register, AudioWorkletProcessor, 48000, 0);
      }
      expect(known.sort()).toEqual(["ar01-brakes", "ar01-crash", "ar01-crowd", "ar01-crowd-places", "ar01-four", "ar01-music", "ar01-rivals", "ar01-tires-road", "ar01-trackside"]);
      expect(page).not.toMatch(/\.\/(engine-voice|combustion|brakes|tires-road|crowd-audio|crash-audio|rival-loops|music|sound-score|sound-detail)\.js/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);
});

describe("one car, one gearbox", () => {
  it("takes the gear ratios from the table of the kernel", () => {
    expect(GEAR_RATIOS.slice(1)).toEqual([...CAR.gears]);
    const teeth = gearTeeth(), mesh = GEAR_RATIOS.map((r, g) => (CAR.shiftUpRpm / 60) * teeth[g]);
    for (let g = 2; g < mesh.length; g++) expect(mesh[g]).toBeGreaterThan(mesh[g - 1]);
    for (const hz of mesh) { expect(hz).toBeGreaterThan(1000); expect(hz).toBeLessThan(3000); }
  });

  it("hears another car by distance: a third of the level at three times the distance, duller with every metre", () => {
    expect(db(rivalGain(60) / rivalGain(8))).toBeLessThan(-16);
    expect(db(rivalGain(60) / rivalGain(8))).toBeGreaterThan(-20);
    expect(db(rivalGain(250) / rivalGain(8))).toBeGreaterThan(-36);
    expect(rivalGain(RIVAL_HEAR_M + 1)).toBeLessThan(0.002);
    expect(airCutoff(10)).toBeGreaterThan(11000);
    expect(airCutoff(300)).toBeLessThan(3000);
  });

  it("keeps both rivals on the player's crank clock at idle, through shifts and in replay", () => {
    const rate = 48000, L = new Float32Array(128), R = new Float32Array(128);
    // Silence isolates clock advance from the timbre of the two loaded loops.
    const loops = [L.slice(), R.slice()];
    for (const [rpm, physical] of [[900, 3600], [4300, 6880], [6000, 9600], [6950, 11120], [7500, 12000], [8125, 13000]]) {
      for (const playback of [1, .5, 2]) {
        const field = new RivalField(), synth = new RivalSynth(rate), player = new EngineVoice(rate);
        const cars = ["A", "B"].map(id => ({ id, dist: 4, rpm, gear: 4, speed: 50, throttle: 1, doppler: 1, rate: playback }));
        field.update(cars, "chase", {}, 1);
        expect(field.data[2 + CAR_FIELDS.rpm]).toBe(physical);
        expect(field.data[2 + CAR_FIELDS.pitch]).toBe(playback);
        synth.setLoops({ rpm: [3600, 11840], cycles: [1, 1], power: loops, coast: loops });
        synth.setCars(field.data.subarray(2));
        const starts = synth.cars.slice(0, 2).map(v => v.cycle);
        expect(starts[0]).not.toBe(starts[1]);
        synth.render(L, R);
        player.even = true;
        player.dop = playback; // steady replay, after the speed transition
        player.render(L, R, [soundRpm(rpm)], [1], { gear: [4], redline: [12000], pitchFactor: [playback] });
        const hz = 6 * (player.cycles + player.phase) * rate / L.length;
        expect(hz).toBeCloseTo(physical / 20 * playback, 6);
        for (const [i, start] of starts.entries())
          expect(6 * (synth.cars[i].cycle - start) * rate / L.length).toBeCloseTo(hz, 6);
      }
    }
  });

  it.each([44100, 48000])("neither pulses with its loop nor jumps in level, passing by or joining the distant field at %i Hz", rate => {
    const job = renderRivalLoops(EngineVoice, rate);
    let step = job.next();
    while (!step.done) step = job.next();
    const bank = step.value, w = rate / 20;
    expect(LOOP_RPM).toEqual([900, 1900, 2900, 3900, 4700, 5400, 6000, 6600, 7000, 7400].map(soundRpm));
    for (const [j, rpm] of LOOP_RPM.entries()) {
      expect(bank.rpm[j]).toBe(rpm);
      expect(bank.cycles[j] * rate / bank.power[j].length).toBeCloseTo(rpm / 120, 2);
    }
    const levels = (power) => power.map((e) => 10 * Math.log10(e / w + 1e-12));
    for (const loop of bank.power.slice(2)) {
      const e = [];
      for (let at = 0; at + w <= loop.length; at += w) e.push(loop.subarray(at, at + w).reduce((s, v) => s + v * v, 0));
      const l = levels(e);
      expect(Math.max(...l) - Math.min(...l)).toBeLessThan(1); // 1.8 when the seam added up
    }
    const largestStep = (seconds, x, z0, v) => {
      const synth = new RivalSynth(rate), field = new RivalField(), L = new Float32Array(128), R = new Float32Array(128), power = [];
      const ear = { set: true, x: 0, y: 0.5, z: 0, fx: 0, fy: 0, fz: -1, rx: 1, ry: 0, rz: 0 };
      let sent = null, e = 0, n = 0;
      synth.setLoops(bank);
      Object.assign(field, { node: { port: { postMessage: (d) => { sent = d; } } }, wired: true });
      for (let b = 0; b < (seconds * rate) / 128; b++) {
        if (b % 6 === 0) {
          const t = (b * 128) / rate, z = z0 + v * t, dist = Math.hypot(x, z), doppler = 343 / (343 + (v * z) / dist);
          field.update([{ id: "r1", x, y: 0.5, z, dist, rpm: 6600, throttle: 1, brake: 0, speed: 70, gear: 5, doppler, pan: 0 }], "chase", ear, t);
          synth.setCars(sent.subarray(2), false);
        }
        synth.render(L, R);
        for (let i = 0; i < 128; i++) { e += L[i] * L[i] + R[i] * R[i]; if (++n === w) { power.push(e); e = n = 0; } }
      }
      const l = levels(power).slice(4);
      return Math.max(...l.slice(1).map((q, i) => Math.abs(q - l[i])));
    };
    expect(largestStep(6, 9, -210, 70)).toBeLessThan(3);
    expect(largestStep(2.5, 0, -120, -28)).toBeLessThan(3); // 6 when the two halves were faded by level
  }, 60_000);
});
