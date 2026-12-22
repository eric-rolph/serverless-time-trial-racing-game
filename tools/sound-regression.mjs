// Exercise the real audio graph offline and use the in-game mixer. Requires local practice and Chrome.
// No audio reaches a physical device. Use the same simulation clock for every take.
import { chromium } from "playwright";
import assert from "node:assert/strict";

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
  // Adjust the real mixer and launch with Shift in a fresh session.
  await page.goto("http://127.0.0.1:" + port + "/");
  await page.waitForFunction(() => window.__sttr);
  await page.click("#btnSetup");
  await page.click("#soundTab");
  await page.click("#testSound");
  await page.waitForFunction(() => document.querySelector("#demoLabel").textContent.includes("RPM"));
  await page.locator("#mixExhaust").fill("41");
  await page.click("#assistsTab");
  await page.waitForFunction(() => document.querySelector("#testSound").getAttribute("aria-pressed") === "false");
  await page.check("#keyboardOnly");
  await page.locator("#keyResponse").fill("90");
  await page.click("#feedbackTab");
  assert.ok(await page.isDisabled("#ffbConnect"));
  await page.reload();
  await page.waitForFunction(() => window.__sttr);
  await page.click("#btnSetup");
  await page.click("#soundTab");
  assert.equal(await page.inputValue("#mixExhaust"), "41");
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
  console.log("Mixer preview, preferences, keyboard-only launch, fine control and resume passed");
} finally { await browser.close(); }
