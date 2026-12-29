#!/usr/bin/env node
// node tools/timing-tower-check.mjs [screenshot folder] [baseline revision]
// Local DOM only. Seek every transition so slow or fast CI frames cannot skip a collision.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { orders, towerScript } from "./timing-tower-fixture.mjs";

const [out, ref] = process.argv.slice(2);
const root = new URL("../worker/public/", import.meta.url);
const source = file => ref ? execFileSync("git", ["show", `${ref}:worker/public/${file}`],
  { cwd: root, encoding: "utf8", maxBuffer: 4 << 20 }) : readFileSync(new URL(file, root), "utf8");
const html = source("index.html");
const fonts = html.match(/<style>[^]*?<\/style>/)[0].replace(/vendor\/fonts\/[\w-]+\.woff2/g,
  path => "data:font/woff2;base64," + readFileSync(new URL(path, root), "base64"));
const tower = html.match(/<div id="orderBox">[^]*?<\/aside>/)[0] + "</div>";
const script = towerScript(source("js/app.js"));
if (out) mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu"] });
try {
  const failures = [];
  for (const [width, height, cam, reducedMotion] of [
    [1280, 720, "chase", "no-preference"], [1280, 720, "tv", "reduce"], [568, 320, "chase", "no-preference"],
    [1280, 720, "drone", "reduce"], [568, 320, "drone", "no-preference"],
  ]) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: height === 320, reducedMotion });
    await page.route("**/*", r => r.abort());
    await page.setContent(`<!doctype html>${fonts}<style>${source("session.css")}</style>
      <body class="racing ai-race-active" data-cam="${cam}"><input id="name" hidden>
      <div id="race"><div id="dockTL" class="dock">${tower}</div></div>`);
    await page.evaluate(async ({ script, first }) => {
      window.updateOrder = new Function("document", script)(document);
      updateOrder(first, 1000);
      await document.fonts.ready;
    }, { script, first: orders[0] });
    const label = `${width}-${cam}-${reducedMotion}`;
    for (const [i, order] of orders.entries()) {
      const info = await page.evaluate(({ order, i }) => {
        const list = document.getElementById("rtList");
        updateOrder(order, 1000 + i * 140);
        const visible = [...list.children].filter(li => li.offsetHeight);
        const transitions = list.getAnimations({ subtree: true });
        for (const a of transitions) a.pause();
        let gap = Infinity;
        for (const ms of [0, 16, 32, 48, 80, 112, 139]) {
          for (const a of transitions) a.currentTime = ms;
          const rects = visible.map(li => li.getBoundingClientRect()).sort((a, b) => a.top - b.top);
          for (let j = 1; j < rects.length; j++) gap = Math.min(gap, rects[j].top - rects[j - 1].bottom);
        }
        if (i === 2) for (const a of transitions) a.currentTime = 32;
        const codes = visible.map(li => li.querySelector(".rtCode").textContent);
        return { gap, codes, animations: transitions.length };
      }, { order, i });
      console.log(label, i, info);
      if (out && i === 2) await page.locator("#orderBox").screenshot({ path: join(out, label + ".png") });
      if (info.gap < 0 || info.codes.length < 2 || !info.codes.includes("YOU") ||
          (height > 320 && info.codes.join(" ") !== order) || (reducedMotion === "reduce" && info.animations)) {
        failures.push({ label, i, ...info });
      }
    }
    await page.close();
  }
  assert.deepEqual(failures, []);
} finally { await browser.close(); }
