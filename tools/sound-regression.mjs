// Exercise the real audio graph offline and use the in-game mixer. Requires local practice and Chrome.
// No audio reaches a physical device. Use the same simulation clock for every take.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { checkScore, validateScore, checkCuts } from "./score-check.mjs";
import { checkService } from "./service-check.mjs";
import { SERVICE } from "../worker/public/js/service-catalog.js";

const port = Number(process.argv[2] ?? 8788);
assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
const browser = await chromium.launch({channel:"chrome", args:["--mute-audio","--enable-gpu","--ignore-gpu-blocklist"]});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(240_000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text().slice(0, 300)); });
  await page.goto("http://127.0.0.1:" + port + "/js/audio.js");
  // Exercise a cold tyre-only stop and a repair held by passing traffic
  // with both the procedural fallback and the optional tool layer.
  for (const hz of [44100, 48000]) {
    const heard = new Set();
    for (const [warm, repair, alternate, variant] of [
      [false, false], [false, true], [true, false], ...Array.from({ length: 8 }, (_, i) => [true, true, !!(i % 2), i]),
    ]) {
      const r = await page.evaluate(checkService, {
        hz, cabin: !repair || !!alternate, error: repair ? 2.06 : 0, damage: repair ? .99 : 0,
        wait: repair && !alternate ? 1.15 : 0, warm, alternate, variant,
      });
      assert.ok(r.mix.rms > .001 && Number.isFinite(r.mix.peak), "Missing tool bed");
      assert.ok(r.bytes <= 2 * 1024 * 1024 && (r.bytes > 0) === warm, "Unexpected service bank");
      for (const event of r.events) if (event.isolated > .0001) heard.add(event.id);
      console.log(hz, warm ? "service recordings" : "service fallback", r.events.length, "events");
    }
    assert.deepEqual([...heard].sort(), Object.keys(SERVICE.service.clips).sort(), "Missing tool recordings");
  }
  for (const [hz, fallback] of [[44100,false], [48000,false], [48000,true]]) {
    const result = await page.evaluate(async ({hz, fallback}) => {
      const {EngineAudio} = await import("/js/audio.js");
      const sections = ["idle", "loaded", "coast", "braking", "left", "right", "locked", "cockpit",
        "limiter", "muted", "resume", "wet", "downshift", "idle2"];
      const ctx = new OfflineAudioContext(2, hz * sections.length, hz);
      // Schedule the real AudioParams ahead of the offline render.
      let now = 0;
      Object.defineProperties(ctx, {
        currentTime: { get: () => now },
        state: { value:"running" },
      });
      if (fallback) Object.defineProperty(ctx, "audioWorklet", {value:null});
      window.AudioContext = function() { return ctx; };
      const audio = new EngineAudio();
      audio.start();
      await audio.ready;
      if (!!audio.engine === fallback) throw Error("Unexpected synthesis path");
      let rpm, gear;
      const sim = {rpm: () => rpm, gear: () => gear};
      const wheels = [0,1,2,3].map(() => ({compression:.05, slipRatio:0, slipAngle:0}));
      const state = {wheels, tick:0, speed:0};
      for (let f = 0; f < sections.length * 60; f++) {
        now = f / 60;
        const mode = sections[Math.floor(now)];
        const idle = mode.startsWith("idle"), cut = mode === "limiter";
        const gas = ["loaded","cockpit","limiter","resume"].includes(mode) ? 1 : 0;
        gear = mode === "downshift" ? 2 : 3;
        rpm = idle ? 900 : cut ? 7500 : 6000;
        state.tick = Math.floor(now * 400);
        state.speed = idle ? 0 : cut ? 73 : mode === "braking" ? 44 : 24;
        for (const [index, wheel] of wheels.entries()) {
          wheel.slipRatio = cut || mode === "locked" ? -1 : mode === "braking" ? -0.10 : 0;
          wheel.slipAngle = mode === (index === 0 ? "left" : index === 1 ? "right" : null) ? .24 : 0;
        }
        if (cut && f % 20 === 0) { audio.impact(1); audio.beep(880, 280); }
        if (audio.muted !== (mode === "muted")) audio.toggleMute();
        audio.update(state, gas, sim, 1000/60, idle, cut, cut ? 1 : mode === "braking" ? 0.85 : 0,
          mode === "cockpit" ? mode : "chase", mode === "wet" ? 1 : 0);
      }
      const pcm = await ctx.startRendering();
      const l = pcm.getChannelData(0), r = pcm.getChannelData(1);
      const levels = {};
      let peak = 0;
      for (const [i, name] of sections.entries()) {
        let left = 0, right = 0, side = 0;
        for (let j = hz * i; j < hz * (i+1); j++) {
          peak = Math.max(peak, Math.abs(l[j]), Math.abs(r[j]));
          if (j < hz * (i+.5)) continue; // measure after the transient
          left += l[j] ** 2;
          right += r[j] ** 2;
          side += (l[j] - r[j]) ** 2;
        }
        const rms = v => Math.sqrt(v * 2 / hz);
        levels[name] = {left:rms(left), right:rms(right), side:rms(side)};
      }
      return {peak, levels};
    }, {hz, fallback});
    const {peak,levels:s} = result;
    console.log(hz, fallback ? "local loops" : "worklet", "locked/coast side ratio", (s.locked.side / Math.max(1e-9, s.coast.side)).toFixed(2));
    console.log(Object.entries(s).map(([name, v]) => name + " " + v.left.toFixed(3)).join(", "));
    assert.ok(Number.isFinite(peak) && peak < .95);
    assert.ok(s.loaded.left > 1.4 * s.coast.left && s.idle.left > .001);
    assert.ok(s.braking.left > s.coast.left * 1.15 && s.braking.side > s.coast.side * 1.4);
    assert.ok(s.left.left > s.left.right * 1.1 && s.right.right > s.right.left * 1.1);
    assert.ok(s.locked.side > s.coast.side * 2);
    assert.equal(s.muted.left + s.muted.right, 0);
    assert.ok(s.resume.left > .035 && s.cockpit.left > .035);
    assert.ok(s.idle2.left < .55 * s.loaded.left);
    console.log(hz, fallback ? "local loops" : "worklet", "peak", peak.toFixed(3), "passed");
  }
  // What a driver has to hear, measured. Levels are LUFS, bands are 36 thirds of the ear between 50 Hz and 12 kHz.
  const take = await page.evaluate(async () => {
    const { EngineAudio } = await import("/js/audio.js"), hz = 48000, out = {};
    let calls = 0;
    for (const k of ["setTargetAtTime", "setValueAtTime", "linearRampToValueAtTime", "exponentialRampToValueAtTime", "cancelScheduledValues", "cancelAndHoldAtTime"]) {
      const o = AudioParam.prototype[k]; AudioParam.prototype[k] = function (...a) { calls++; return o.apply(this, a); };
    }
    async function run(seconds, step, { mix = {}, prepare = null } = {}) {
      const ctx = new OfflineAudioContext(2, hz * seconds, hz);
      let now = 0;
      Object.defineProperties(ctx, { currentTime: { get: () => now }, state: { value: "running" } });
      window.AudioContext = function () { return ctx; };
      const audio = new EngineAudio(mix);
      audio.start(); await audio.ready; await audio.rivalsReady;
      audio.setListenerPose(0, 1, 0, 0, 0, -1);
      prepare?.(audio);
      const s = { rpm: 6600, gear: 5, gas: 1, brake: 0, camera: "chase", rivals: null, extras: {}, eye: null, idle: false };
      const state = { wheels: [0, 1, 2, 3].map(() => ({ compression: 0.05, slipRatio: 0, slipAngle: 0 })), tick: 0, speed: 70, pos: [0, 0, 0], linVel: [0, 0, -70] };
      const sim = { rpm: () => s.rpm, gear: () => s.gear };
      calls = 0;
      for (let f = 0; f < seconds * 60; f++) {
        now = f / 60; state.tick = Math.floor(now * 400);
        step(now, s, state, audio, f);
        audio.update(state, s.gas, sim, 1000 / 60, s.idle, false, s.brake, s.camera, 0, s.eye, 1, null, 0, null, s.extras);
        audio.updateRivals(s.rivals, s.camera);
      }
      const perFrame = calls / (seconds * 60);
      await new Promise((done) => setTimeout(done, 150)); // the other cars travel by message: let all of them arrive first
      const pcm = await ctx.startRendering();
      return { x: [pcm.getChannelData(0), pcm.getChannelData(1)], perFrame };
    }
    const cut = (x, a, b) => x.map((c) => c.subarray(Math.round(a * hz), Math.round(b * hz)));
    const loud = (x) => {
      let sum = 0;
      for (const c of x) {
        const p = [[1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585], [1, -2, 1, -1.99004745483398, 0.99007225036621]];
        const m = p.map(() => [0, 0, 0, 0]);
        let e = 0;
        for (let i = 0; i < c.length; i++) { let v = c[i]; for (let q = 0; q < 2; q++) { const [b0, b1, b2, a1, a2] = p[q], z = m[q], y = b0 * v + b1 * z[0] + b2 * z[1] - a1 * z[2] - a2 * z[3]; z[1] = z[0]; z[0] = v; z[3] = z[2]; z[2] = y; v = y; } e += v * v; }
        sum += e / c.length;
      }
      return -0.691 + 10 * Math.log10(sum + 1e-14);
    };
    const N = 8192, erb = (f) => 21.4 * Math.log10(1 + 0.00437 * f), inv = (z) => (10 ** (z / 21.4) - 1) / 0.00437;
    const edges = Array.from({ length: 37 }, (_, i) => inv(erb(50) + (i * (erb(12000) - erb(50))) / 36));
    const spectrum = (c) => {
      const p = new Float64Array(N / 2);
      for (let at = 0; at + N <= c.length; at += N / 2) {
        const re = new Float64Array(N), im = new Float64Array(N);
        for (let i = 0; i < N; i++) { let j = 0; for (let b = 0, k = i; b < 13; b++, k >>= 1) j = (j << 1) | (k & 1); re[j] = c[at + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)); }
        for (let len = 2; len <= N; len <<= 1) for (let i = 0; i < N; i += len) for (let k = 0; k < len / 2; k++) {
          const a = (-2 * Math.PI * k) / len, wr = Math.cos(a), wi = Math.sin(a), u = i + k, v = u + len / 2, xr = re[v] * wr - im[v] * wi, xi = re[v] * wi + im[v] * wr;
          re[v] = re[u] - xr; im[v] = im[u] - xi; re[u] += xr; im[u] += xi;
        }
        for (let i = 0; i < N / 2; i++) p[i] += re[i] * re[i] + im[i] * im[i];
      }
      return p;
    };
    const bands = (x) => { const p = x.map(spectrum), b = new Float64Array(36).fill(1e-12); for (const q of p) for (let i = 1; i < N / 2; i++) { const f = (i * hz) / N; for (let k = 0; k < 36; k++) if (f >= edges[k] && f < edges[k + 1]) b[k] += q[i]; } return b; };
    const louder = (a, b, dB) => [...b].filter((v, i) => 10 * Math.log10(v / a[i]) > dB).length;
    const rms = (c) => Math.sqrt(c.reduce((s, v) => s + v * v, 0) / c.length), db = (r) => 20 * Math.log10(r);
    const steps = (x) => { const w = hz / 20, l = []; for (let i = 0; i + w <= x[0].length; i += w) l.push(10 * Math.log10(rms(x[0].subarray(i, i + w)) ** 2 + rms(x[1].subarray(i, i + w)) ** 2 + 1e-12)); return l; };

    out.peak = 0; out.full = {};
    for (const camera of ["chase", "cockpit", "tcam", "bumper"]) {
      const { x } = await run(2.5, (t, s) => { s.camera = camera; });
      out.full[camera] = loud(cut(x, 1, 2.5));
      for (const c of x) for (const v of c) out.peak = Math.max(out.peak, Math.abs(v));
    }
    { // The tyres speak before they let go
      const { x, perFrame } = await run(9, (t, s, state) => { s.rpm = 5200; s.gear = 3; s.gas = 0.4; state.speed = 40; for (const w of state.wheels) w.slipAngle = 0.017 * t; });
      const calm = bands(cut(x, 0.6, 1.4));
      out.slipDegrees = null; out.perFrame = perFrame;
      for (let t = 1.4; t < 8.2 && out.slipDegrees === null; t += 0.2) if (louder(calm, bands(cut(x, t, t + 0.8)), 3) >= 6) out.slipDegrees = (0.017 * (t + 0.4) * 180) / Math.PI;
    }
    const rival = (x, z, more) => ({ id: "r1", x, y: 0.5, z, dist: Math.hypot(x, z), rpm: 6600, throttle: 1, brake: 0, speed: 70, gear: 5, doppler: 1, pan: 0, ...more });
    { // Another car: heard over the own engine at 7 m, by distance beyond, and never with a jump
      const alone = bands(cut((await run(3, () => {})).x, 1, 3));
      const beside = await run(3, (t, s) => { s.rivals = [rival(3.5, -6.06, { rpm: 6100 })]; });
      out.rivalBands = louder(alone, bands(cut(beside.x, 1, 3)), 3);
      const far = {};
      const quiet = { mix: { exhaust: 0, intake: 0, gears: 0, tires: 0, road: 0, crowd: 0 } };
      for (const d of [8, 60, 250]) far[d] = loud(cut((await run(3, (t, s) => { s.rivals = [rival(d * 0.45, -d * 0.893)]; }, quiet)).x, 1, 3));
      out.rival60 = far[60] - far[8]; out.rival250 = far[250] - far[8];
      const pass = await run(8, (t, s) => { const z = -280 + 70 * t, d = Math.hypot(9, z); s.rivals = [rival(9, z, { doppler: 343 / (343 + (70 * z) / d) })]; }, quiet);
      const l = steps(pass.x).slice(10); out.rivalStep = Math.max(...l.slice(1).map((v, i) => Math.abs(v - l[i])));
    }
    { // The trackside camera: loudest where the car is nearest, gone when it is gone
      const { x } = await run(6, (t, s, state) => { const at = -240 + 80 * t; s.camera = "tv"; s.gear = 6; state.speed = 80; state.pos = [at, 0, 0]; state.linVel = [80, 0, 0]; s.eye = { x: 0, y: 2, z: 10 }; s.extras.camVel = { x: 0, y: 0, z: 0 }; s.extras.camRight = { x: 1, y: 0, z: 0 }; });
      const l = steps(x), soft = l.map((_, i) => (l[Math.max(0, i - 1)] + l[i] + l[Math.min(l.length - 1, i + 1)]) / 3), top = soft.indexOf(Math.max(...soft));
      out.tvLoudest = -240 + 80 * (top + 0.5) * 0.05; out.tvAfter = soft[Math.min(soft.length - 1, Math.round((240 + 230) / 80 * 20))] - soft[top];
    }
    { // The engine stays in the picture under braking, and a stand beside the microphone sends the car back
      const brake = (t, s, state) => { s.rpm = 6600 - 1500 * ((t * 2) % 1); s.gear = 4; s.gas = 0; s.brake = 0.9; state.speed = 60 - 8 * t; for (const w of state.wheels) w.slipRatio = -0.06; };
      const engine = loud(cut((await run(3, brake, { mix: { tires: 0, road: 0, crowd: 0 } })).x, 1, 3)), rest = loud(cut((await run(3, brake, { mix: { exhaust: 0, intake: 0, gears: 0, crowd: 0 } })).x, 1, 3));
      out.engineUnderBraking = engine - rest;
      const straight = Array.from({ length: 200 }, (_, i) => [0, 0, i * 4 - 400]), track = { center: straight, tangent: straight.map(() => [0, 0, 1]), up: straight.map(() => [0, 1, 0]), width: straight.map(() => 12), S: 200 };
      const side = async (stand) => (await run(6, (t, s, state) => { const z = -240 + 80 * t; s.camera = "tv"; s.gear = 6; state.speed = 80; state.pos = [0, 0, z]; state.linVel = [0, 0, 80]; s.eye = { x: -12, y: 2, z: 0 }; s.extras.camVel = { x: 0, y: 0, z: 0 }; s.extras.camRight = { x: 0, y: 0, z: -1 }; },
        { mix: { crowd: 0 }, prepare: (a) => a.setSurroundings(track, stand ? [{ pos: [22, 5, 0], half: [1, 5, 390], yaw: 0, kind: 2, material: 2 }] : []) })).x;
      const open = await side(false), stand = await side(true), gone = (x) => loud(cut(x, 4, 5.2));
      out.standAnswers = gone(stand) - gone(open);
    }
    { // Two wheels on the grass, or in the gravel
      const mix = { exhaust: 0, intake: 0, gears: 0, crowd: 0 }, ground = async (under) => cut((await run(3, (t, s, state) => { s.rpm = 5200; s.gas = 0.5; state.speed = 50; s.extras.wheelSurfaces = under; }, { mix })).x, 1, 3);
      const road = await ground([0, 0, 0, 0]), left = {}, right = {};
      for (const [name, v] of [["grass", 1], ["gravel", 2]]) { const x = await ground([0, v, 0, v]), y = await ground([v, 0, v, 0]); left[name] = x; right[name] = y; }
      const share = (x) => { const p = spectrum(x), f = p.map((v, i) => v * i); return (f.reduce((a, b) => a + b) / p.reduce((a, b) => a + b)) * (hz / N); };
      const side = db(rms(left.grass[0]) / rms(left.grass[1])) > 0 ? 0 : 1; // whichever side the first order means
      out.grassGain = db(rms(left.grass[side]) / rms(road[side])); out.grassSide = db(rms(left.grass[side]) / rms(left.grass[1 - side]));
      out.gravelBrighter = share(left.gravel[side]) / share(left.grass[side]); out.gravelLevel = db(rms(left.gravel[side]) / rms(left.grass[side]));
    }
    { // Echoes come back after twice the distance of the wall
      const straight = Array.from({ length: 100 }, (_, i) => [0, 0, i * 4]), track = { center: straight, tangent: straight.map(() => [0, 0, 1]), up: straight.map(() => [0, 1, 0]), width: straight.map(() => 3), S: 100 };
      const mix = { exhaust: 0, intake: 0, gears: 0, tires: 0, road: 0, crowd: 0 }, one = async (d) => (await run(2, (t, s, state, audio, f) => {
        s.rpm = 900; s.gear = 0; state.speed = 0; state.linVel = [0, 0, 0]; state.pos = [0, 0, 200];
        if (f === 60) { const b = audio.ctx.createBuffer(1, 96, hz), c = b.getChannelData(0), n = audio.ctx.createBufferSource(); for (let i = 0; i < 96; i++) c[i] = Math.sin(i / 4) * Math.sin((Math.PI * i) / 96); n.buffer = b; n.connect(audio.playback); n.start(1); }
      }, { mix, prepare: (a) => { a.setSurroundings(track, d ? [{ pos: [d, 1.2, 200], half: [0.01, 1.2, 180], yaw: 0, kind: 2, material: 2 }] : []); a.setListenerPose(0, 1, 200, 0, 0, 1); } })).x;
      const none = await one(0); out.echoMs = {};
      const direct = none[0].reduce((m, v, i) => (Math.abs(v) > Math.abs(none[0][m]) ? i : m), 0);
      for (const d of [2, 8, 25]) { const x = await one(d); let m = 0, best = 0; for (let i = 0; i < x[0].length; i++) { const v = Math.abs(x[0][i] - none[0][i]) + Math.abs(x[1][i] - none[1][i]); if (v > best) { best = v; m = i; } } out.echoMs[d] = ((m - direct) / hz) * 1000; }
    }
    { // A pause fades, it does not cut
      const { x } = await run(4, (t, s, state, audio, f) => { if (f === 0) audio.setScene("drive"); if (f === 120) audio.setScene("pause"); s.idle = f >= 120; }, { mix: { crowd: 0 } });
      const level = (a, b) => Math.max(1e-6, rms(cut(x, a, b)[0])), before = level(1.8, 2);
      let ms = 0; while (ms < 1000 && level(2 + ms / 1000, 2 + ms / 1000 + 0.01) > before * 0.1) ms += 10;
      out.pauseFadeMs = ms; out.pauseLeft = db(level(3, 4) / before);
    }
    return out;
  });
  console.log(JSON.stringify(take, (k, v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v)));
  // All of them are looked at before the run fails: one take shows everything that is off
  const wrong = [], check = (ok, what) => { if (!ok) wrong.push(what); };
  const within = (value, low, high, what) => check(value >= low && value <= high, `${what}: ${value}, wanted ${low} to ${high}`);
  check(take.peak < 0.89, "peak " + take.peak);
  for (const [camera, lufs] of Object.entries(take.full)) within(lufs, -18.5, -15, "full throttle, " + camera);
  within(take.slipDegrees ?? 99, 3, 4.6, "slip in degrees at which the tyres are heard");
  check(take.perFrame < 60, "automation calls per frame " + take.perFrame);
  check(take.rivalBands >= 6, "bands a car at 7 m adds: " + take.rivalBands);
  within(take.rival60, -20, -16, "a car at 60 m against 8 m"); within(take.rival250, -36, -30, "a car at 250 m against 8 m");
  check(take.rivalStep < 3, "step of a passing car " + take.rivalStep);
  within(take.tvLoudest, -15, 15, "trackside: loudest at"); check(take.tvAfter < -17, "trackside: 230 m later " + take.tvAfter);
  check(take.engineUnderBraking > -4, "engine against tyres and brakes under braking " + take.engineUnderBraking);
  within(take.standAnswers, 1, 7, "a stand beside the microphone adds dB");
  check(take.grassGain >= 8 && take.grassSide >= 6 && take.gravelBrighter >= 2 && Math.abs(take.gravelLevel) < 6, "ground under two wheels");
  for (const [d, ms] of Object.entries(take.echoMs)) within(ms / ((2000 * d) / 343), 0.9, 1.1, `echo of a wall ${d} m away`);
  check(take.pauseFadeMs >= 100 && take.pauseFadeMs <= 250 && take.pauseLeft < -12, "pause fades in " + take.pauseFadeMs);
  console.log(wrong.length ? "WRONG: " + wrong.join("; ") : "Mix, tyres, rivals, trackside, ground, echoes and pause passed");
  for (const rate of [44100, 48000]) {
    const rows = await page.evaluate(checkScore, rate);
    validateScore(rows);
    const takes = await page.evaluate(checkCuts, rate);
    assert.deepEqual(takes.map(t => t.cue), [
      "menu", "setup", "briefing", "circuits", "drive", "drive", "victory",
      "drive", "cinema", "drive", "retirement", "results", "credits",
      "incident", "incident", "incident",
    ]);
    console.log(rate, "Hz score and incident silence checked across", rows.length, "transitions");
  }
  // Adjust the real mixer and launch with Shift in a fresh session.
  const musicFiles = [];
  page.on("request", request => { if (request.url().includes("/js/music.js") || request.url().includes("/score/")) musicFiles.push(request.url()); });
  const showAll = () => page.evaluate(() => { for (const more of document.querySelectorAll("#setupBody details")) more.open = true; });
  await page.goto("http://127.0.0.1:" + port + "/");
  await page.waitForFunction(() => window.__sttr);
  assert.equal(musicFiles.length, 0); // nothing before the first click
  await page.waitForSelector("#musicHint", { state: "visible" });
  for (const id of ["musicOn", "replayMusic", "radioMode"]) assert.equal(await page.locator("#" + id).count(), 1);
  assert.equal(await page.locator("#engineerVoice").count(), 0);
  await page.click("#btnSetup");
  await page.click("#soundTab");
  assert.ok(await page.isHidden("#musicHint"));
  await showAll();
  // Setup holds the simulation even when entered directly from the menu.
  // The credit preview must be reachable there and stop on tab change.
  await page.waitForFunction(() => !document.querySelector("#playCredits").disabled);
  const vocal = page.waitForResponse(r => r.url().endsWith("/score/credits.mp3"));
  await page.click("#playCredits");
  assert.ok((await vocal).ok());
  assert.equal(await page.getAttribute("#playCredits", "aria-pressed"), "true");
  await page.click("#assistsTab");
  await page.waitForFunction(() => document.querySelector("#playCredits").getAttribute("aria-pressed") === "false");
  await page.click("#soundTab");
  await showAll();
  assert.equal(await page.isChecked("#replayMusic"), false);
  await page.check("#replayMusic");
  await page.uncheck("#musicOn");
  assert.equal(await page.isDisabled("#replayMusic"), true);
  await page.selectOption("#listening", "night");
  await page.locator("#mixRivals").fill("55");
  await page.click("#testSound");
  await page.waitForFunction(() => document.querySelector("#demoLabel").textContent.includes("RPM"));
  await page.locator("#mixExhaust").fill("41");
  await page.click("#assistsTab");
  await page.waitForFunction(() => document.querySelector("#testSound").getAttribute("aria-pressed") === "false");
  await showAll();
  await page.check("#keyboardOnly");
  await page.locator("#keyResponse").fill("90");
  await page.click("#feedbackTab");
  assert.ok(await page.isDisabled("#ffbConnect"));
  musicFiles.length = 0;
  await page.reload();
  await page.waitForFunction(() => window.__sttr);
  assert.ok(await page.isHidden("#musicHint")); // the saved music switch is off
  await page.click("#btnSetup");
  await page.click("#soundTab");
  await showAll();
  assert.equal(await page.inputValue("#mixExhaust"), "41");
  assert.equal(await page.inputValue("#mixRivals"), "55");
  assert.equal(await page.inputValue("#listening"), "night");
  assert.equal(await page.isChecked("#musicOn"), false);
  assert.equal(musicFiles.length, 0); // music off costs nothing
  const asked = page.waitForRequest(request => request.url().includes("/js/music.js")); // the browser lists only the first 250 files itself
  await page.check("#musicOn");
  await asked;
  assert.equal(await page.isChecked("#replayMusic"), true);
  assert.equal(await page.isDisabled("#replayMusic"), false);
  await page.uncheck("#replayMusic");
  await page.selectOption("#listening", "headphones");
  await page.click("#resetSound");
  assert.equal(await page.inputValue("#mixExhaust"), "90");
  await page.uncheck("#soundOn");
  assert.ok(await page.isDisabled("#testSound"));
  await page.check("#soundOn");
  await page.click("#assistsTab");
  assert.equal(await page.inputValue("#keyResponse"), "90");
  assert.ok(await page.isChecked("#keyboardOnly"));
  // A dialog queues its close event. A new press can arrive before that
  // callback runs, particularly when the 3D renderer is under load.
  const kept = await page.evaluate(async () => {
    const closed = new Promise(resolve => document.querySelector("#config")
      .addEventListener("close", resolve, {once:true}));
    document.querySelector("#dismiss").click();
    window.dispatchEvent(new KeyboardEvent("keydown", {code:"KeyD"}));
    await closed;
    const input = window.__sttr.input;
    const down = input.keys.has("KeyD") || input.pendingKeys.some(e => e.code === "KeyD" && e.down);
    window.dispatchEvent(new KeyboardEvent("keyup", {code:"KeyD"}));
    return down;
  });
  assert.equal(kept,true);
  await page.keyboard.down("Shift");
  await page.keyboard.down("w");
  await page.waitForFunction(() => window.__sttr.info().ticks > 120);
  assert.ok(await page.isVisible("#flagFine"));
  // Shift+W fine control holds LAUNCH_FINE_THROTTLE (0.58) on the grid, blending to 0.50 once rolling.
  assert.ok(await page.evaluate(() => window.__sttr.input.kThrottle <= .6));
  await page.keyboard.up("Shift");
  await page.waitForFunction(() => window.__sttr.input.kThrottle > .6);
  await page.keyboard.up("w");
  await page.keyboard.press("i");
  await page.click("#soundTab");
  const tick = await page.evaluate(() => window.__sttr.info().ticks);
  await page.click("#testSound");
  await page.waitForFunction(() => document.querySelector("#demoLabel").textContent.includes("RPM"));
  assert.equal(await page.evaluate(() => window.__sttr.info().ticks), tick);
  await page.click("#dismiss");
  await page.waitForFunction(n => window.__sttr.info().ticks > n, tick);
  assert.deepEqual(errors, []);
  assert.deepEqual(wrong, []);
  console.log("Mixer preview, preferences, keyboard-only launch, fine control and resume passed");
} finally { await browser.close(); }
