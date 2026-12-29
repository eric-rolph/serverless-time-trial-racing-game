#!/usr/bin/env node
// node tools/tyre-hud-check.mjs [screenshot directory] [baseline revision]
// Real HUD, CSS, fonts and temperature rendering. No game, network or WebGL.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { hudFrame } from "../worker/public/js/session.js";

const [out, ref] = process.argv.slice(2);
if (out) mkdirSync(out, { recursive: true });
const root = new URL("../worker/public/", import.meta.url);
const source = file => ref ? execFileSync("git", ["show", `${ref}:worker/public/${file}`],
  { cwd: root, encoding: "utf8", maxBuffer: 4 << 20 }) : readFileSync(new URL(file, root), "utf8");
const html = source("index.html"), app = source("js/app.js"), css = source("session.css");
const fonts = html.match(/<style>[^]*?<\/style>/)[0].replace(/vendor\/fonts\/[\w-]+\.woff2/g,
  path => "data:font/woff2;base64," + readFileSync(new URL(path, root), "base64"));
const docks = html.slice(html.indexOf('<div class="dock" id="dockBL">'), html.indexOf('<div id="touchPad">'));
const script = `
  const $ = id => document.getElementById(id), tireTempsEl = $("tireTemps");
  ${app.match(/const TIRE_STOPS = .*?;/)[0]}
  ${app.match(/const TIRE_LABELS = [^]*?let _lastTireComp = .*?;/)[0]}
  ${app.match(/const _lastTireBg = .*?;/)[0]}
  ${["tireColor", "setText", "dmgCode", "applyMiniDmgCls"].map(name => new RegExp("function " + name + "\\([^]*?\\n\\}").exec(app)[0]).join("\n")}
  const driverWheelIndices = () => [0,1,2,3], curr = { speed: 40 }, _damageZones = {}, telemetry = {};
  const viewer = false, idle = false, wet = false, lighting = { wetness: 0 }, _playerActiveCompound = "S";
  const _audioTireUtil = [0, .92, 1.1, .8], liveBrakeHeat = [0, .1, .7, .94];
  return (temps, discs, incident, traces = false) => {
    telemetry.visible = traces;
    const sim = { tireTemp: i => temps[i], tireCore: i => 65 + 10*i, tireWear: i => i * .2 };
    const measured = { celsius: discs }, rotors = { warning: incident ? [2,1,0,0] : [] };
    const pfHud = incident ? 1 << 13 : 0;
    ${app.match(/const showUnifiedTires = [^]*?tireTempsEl.style.display = "none";\s*\}/)[0]}
  };
`;

function measure({ scale, gutter, script, touch }) {
  const root = document.documentElement.style, $ = id => document.getElementById(id);
  root.setProperty("--hud", scale.toFixed(3));
  root.setProperty("--hud-gutter", gutter.toFixed(1) + "px");
  $("gear").textContent = "3";
  $("speed").textContent = "123";
  $("shiftMode").textContent = "Auto";
  $("slotWear").hidden = false;
  $("slotWear").textContent = "Tyres 85%";
  window.paint = new Function(script)();
  paint([66, 69, 100, 125], [137, 420, 675, 1100], false);
  return document.fonts.ready.then(() => {
    const box = el => el.getBoundingClientRect();
    const errors = [], samples = [];
    const widget = $("tireTemps"), hud = box($("hud")), wheels = [...widget.querySelectorAll(".wheel")];
    const wear = box($("slotWear"));
    if (wheels.length !== 4) errors.push("missing wheel");
    if (touch !== !widget.offsetHeight) errors.push("unexpected tyre visibility");
    if (hud.left < 0 || hud.right > innerWidth) errors.push("clipped HUD");
    if (!wear.width || wear.right > hud.right || wear.bottom > hud.bottom) errors.push("clipped wear");
    if (!widget.offsetHeight) return { errors, samples };
    if (!widget.getAttribute("aria-label") || !widget.title.includes("core temperature") ||
        !widget.title.includes("60% worn")) errors.push("missing temperature or wear explanation");
    // Browser text bounds include font ascent and descent. Report them in
    // unscaled HUD pixels so the same clearance can be compared at any zoom.
    for (const [i, wheel] of wheels.entries()) {
      const at = selector => wheel.querySelector(selector);
      const num = at(".tNum"), core = box(at(".tCore")), disc = box(at(".disc")), tyre = box(wheel);
      const range = document.createRange();
      range.selectNodeContents(num);
      const text = box(range);
      const px = n => Math.round(n / scale * 100) / 100;
      samples.push({ label: num.textContent, brake: at(".disc").textContent, textBox: [px(text.width), px(text.height)],
        core: [px(core.width), px(core.height)], gap: px(core.top - text.bottom), top: px(text.top - tyre.top) });
      if (num.textContent !== ["66","69","100","125"][i] || at(".disc").textContent !== ["137°","420°","675°","1100°"][i])
        errors.push("incorrect temperature");
      if (core.width < 2 * core.height || core.height <= 0 || core.top <= text.bottom) errors.push("ambiguous core marker");
      if (i && getComputedStyle(wheel).backgroundImage === "none") errors.push("missing wear gradient");
      if (box(at(".tRing")).width <= tyre.width) errors.push("grip ring collapsed");
      if (range.getClientRects().length !== 1 || text.left < tyre.left || text.right > tyre.right ||
          text.top < tyre.top || core.bottom > tyre.bottom) errors.push("clipped number or core");
      if (disc.top < box($("rpmBar")).bottom || disc.bottom > hud.bottom || disc.left < hud.left ||
          disc.right > box($("speedRow")).left) errors.push("clipped brake");
      if (disc.right > box($("tireCompound")).left && disc.left < box($("tireCompound")).right &&
          disc.bottom > box($("tireCompound")).top) errors.push("brake touches compound");
    }
    paint([99, 100, 120, 80], [175, 810, 990, 250], true);
    const core = wheels[3].querySelector(".tCore");
    if (wheels[0].querySelector(".disc").textContent !== "LOCK" || wheels[1].querySelector(".disc").textContent !== "810°" ||
        wheels[3].querySelector(".tNum").textContent !== "×" || (core.offsetWidth && getComputedStyle(core).opacity !== "0") ||
        wheels[3].querySelector(".disc").textContent) errors.push("incorrect lock or wheel loss indication");
    return { errors: [...new Set(errors)], samples };
  });
}

const failures = [];
const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu"] });
try {
  for (const [width, height, size, touch = false, forcedColors = "none", colorScheme = "light"] of [
    [1366,820,100], [1280,720,100], [1024,768,80], [1920,1080,200], [3440,1440,150], [3840,2160,200],
    [1280,720,100,false,"active"], [1280,720,100,false,"active","dark"], [390,844,100,true], [844,390,200,true],
  ]) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch, forcedColors, colorScheme });
    await page.route("**/*", route => route.abort());
    await page.setContent(`<!doctype html>${fonts}<style>${css}</style>
      <body class="racing ai-race-active"><div id="race">${docks}</div>`);
    const frame = hudFrame(width, height, { size, touch });
    const result = await page.evaluate(measure, { ...frame, script, touch });
    const label = `${width}-${height}-${size}-${forcedColors}` + (colorScheme === "dark" ? "-dark" : "");
    console.log(label, JSON.stringify(result));
    if (result.errors.length) failures.push(label);
    if (out && width === 1366) await page.locator("#hud").screenshot({ path: join(out, "incident.png") });
    await page.evaluate(() => paint([66,69,100,125], [137,420,675,1100], false));
    if (out) await page.locator("#hud").screenshot({ path: join(out, label + ".png") });
    const traces = await page.evaluate(() => {
      document.body.classList.add("tel-open");
      const forces = document.getElementById("contactForces");
      forces.hidden = false;
      paint([], [], false, true);
      return [!!document.getElementById("tireTemps").offsetWidth, !!forces.offsetWidth];
    });
    assert.deepEqual(traces, [false, !touch]);
    await page.close();
  }
  assert.deepEqual(failures, []);
} finally { await browser.close(); }
