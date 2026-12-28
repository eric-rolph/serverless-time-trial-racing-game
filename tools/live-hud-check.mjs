#!/usr/bin/env node
// Real tick-to-instrument checks. Drive separate from the livery/framing test
// so the extra battery power cannot bias the comparison to the old camera.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkWebGL, freeze } from "./practice-webgl.mjs";

const out = process.argv[2];
assert.ok(out, "Pass an output folder");
await mkdir(out, { recursive: true });
await checkWebGL(["gp"], async page => {
  await page.evaluate(async () => {
    const g = window.__sttr;
    await g.reset({ countdownMs: 500 });
    g.setLighting("midday");
    g.setCamera("cockpit");
    g.setInputOverride(() => ({ throttle: +!!window.push, boost: !!window.push, brake: window.push ? 0 : 1,
      steer: 0, source: "keyboard" }));
    g.skipCountdown();
    g.advance(40);
  });
  await freeze(page);
  const ticks = [];
  for (const [name, count, push] of [["grid", 1, false], ["deploy", 95, true], ["regen", 4, false], ["lock", 12, false], ["stop", 40, false]]) {
    const batch = await page.evaluate(([n, push]) => {
      const g = window.__sttr, sim = g.sim, rows = [];
      window.push = push;
      const el = id => document.getElementById(id);
      const hud = el("hud").getBoundingClientRect();
      for (let i = 0; i < n; i++) {
        g.renderOnce(40);
        const ers = el("flagErs");
        const labels = Array.from(document.querySelectorAll(".wheel .disc"), x => x.textContent);
        const numbers = [1,0,3,2].map(k => Math.round(sim.brakeTemp(k)) + "°");
        const outside = Array.from(document.querySelectorAll("#assistFlags > *, .wheel .disc"))
          .filter(x => { const r = x.getBoundingClientRect(); return r.width && (r.right > hud.right || r.left < hud.left || r.bottom > hud.bottom || r.top < hud.top); })
          .map(x => x.id || x.textContent);
        rows.push({ tick: sim.state().tick, kmh: g.info().speed*3.6, pressure: sim.brakePressure(), labels, numbers, outside,
          boost: sim.boost(), harvest: sim.harvested(), display: ers.textContent, bar: parseFloat(ers.style.getPropertyValue("--power")),
          lock: el("flagLock").classList.contains("on"), charging: ers.classList.contains("ers-harv"), pushing: ers.classList.contains("ers-ots") });
      }
      return rows;
    }, [count, push]);
    console.log(name, batch.at(-1));
    ticks.push(...batch);
    await page.screenshot({ path: join(out, name + ".jpg"), quality: 94 });
  }
  await writeFile(join(out, "ticks.json"), JSON.stringify(ticks, null, 2));
  assert.ok(ticks.every(t => t.outside.length === 0 && t.labels.length === 4 &&
    t.labels.every((s, i) => s === t.numbers[i] || (s === "LOCK" && t.lock))));
  assert.ok(!ticks[0].charging && ticks[0].bar === 0);
  assert.ok(ticks.some(t => t.pushing && t.boost > .01 && t.bar > 0));
  assert.ok(ticks.some(t => t.charging && t.harvest > 0 && t.bar > 0));
  assert.ok(ticks.some(t => t.lock && t.pressure > .025 && t.labels.includes("LOCK")));
  assert.ok(!ticks.at(-1).lock && ticks.at(-1).kmh < 10);
});
