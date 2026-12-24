// Local practice only. Run both guide and driver in their own WASM instances.
import { chromium } from "playwright";
import assert from "node:assert/strict";

const port = Number(process.argv[2] ?? 8788);
assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
const browser = await chromium.launch({channel:"chrome",args:["--mute-audio","--enable-gpu","--ignore-gpu-blocklist"]});
try {
  const page = await browser.newPage({ viewport:{width:1440,height:810} });
  page.setDefaultTimeout(120_000); // the first visit builds every shader
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text().slice(0, 300)); });
  const home = "http://127.0.0.1:" + port + "/";
  const $ = id => page.locator("#" + id);
  const open = async (suffix="") => {
    await page.goto(home + suffix);
    await page.waitForFunction(() => window.__sttr);
    await $(suffix ? "pcTurn" : "pickTurn").click(); // a wet visit opens the Practice page
    await page.waitForSelector("#turnsDialog[open]");
  };
  await open();
  await page.locator("#turnPicker button").nth(7).click();
  const expected = await $("guideClock").innerText();
  assert.match(await $("turnTitle").innerText(), /T8/i);
  assert.equal(await $("turnBest").innerText(),"—");
  await page.keyboard.press("ArrowRight");
  assert.match(await $("turnTitle").innerText(), /T9/i);
  await page.keyboard.press("ArrowLeft");
  for (const [width,height] of [[390,844],[844,390],[1280,720]]) {
    await page.setViewportSize({width,height});
    assert.ok(await $("turnsDialog").evaluate(d => d.scrollWidth <= d.clientWidth + 1));
    const rect = await $("driveTurn").boundingBox();
    assert.ok(rect.y >= 0 && rect.y + rect.height <= height);
  }
  // Generate inputs independently of the reference used in the lesson.
  await page.evaluate(async () => {
    const {Sim} = await import("/js/sim.js");
    const {parseTrack} = await import("/js/track.js");
    const {guideLap} = await import("/js/guide-lap.js");
    const track = parseTrack(await (await fetch("/api/track/current")).arrayBuffer());
    const run = new DataView((await guideLap(await Sim.instantiate(),track,{})).buffer);
    window.__sttr.setInputOverride(state => {
      const o = 20 + 8 * state.tick, flags = run.getUint16(o+6,true);
      return {steer:run.getInt16(o,true)/32767, throttle:run.getUint16(o+2,true)/65535,
        brake:run.getUint16(o+4,true)/65535, handbrake:flags&1, shiftUp:flags&2, shiftDown:flags&4,
        drs:flags&8, boost:flags&16};
    });
  });
  const finish = async () => {
    await page.waitForFunction(() => !document.querySelector("dialog[open]") &&
      document.body.classList.contains("drilling") && window.__sttr.info().countdownMs > 0);
    await page.waitForSelector("#cornerCue");
    assert.match(await $("cueName").textContent(),/^T[89] /);
    await page.evaluate(() => {
      const app = window.__sttr;
      app.skipCountdown();
      for (let i=0; i<260 && !app.info().frozen; ++i) app.advance(220);
    });
    await page.waitForSelector("#menu[open] .turnResults");
    assert.equal(await $("watchLast").isVisible(),false);
    assert.equal(await $("export").isVisible(),false);
    return page.locator("#result strong").innerText();
  };
  await $("driveTurn").click();
  assert.equal(await finish(), expected);
  await $("again").click();
  assert.equal(await finish(), expected);
  await $("advanceTurn").click();
  await finish();
  assert.match(await $("verdict").textContent(), /Turn 9 complete/i);
  await $("openTurns").click();
  await page.waitForSelector("#turnsDialog[open]");
  assert.match(await $("turnProgress").innerText(),/^2 of/);
  await $("dismissTurns").click();
  await $("returnGrid").click();
  assert.equal(await $("gridBest").innerText(),"—");
  assert.ok(await page.evaluate(() => Object.keys(localStorage).every(k => !/^sttr-(best|sectors)-/.test(k))));
  await open();
  await page.locator("#turnPicker button").nth(7).click();
  assert.equal(await $("turnBest").innerText(),expected);
  await $("watchTurn").click();
  await page.waitForSelector("#review");
  assert.equal(await $("practiceTurn").textContent(),"Practise T8");
  await $("leaveReview").click();
  assert.equal(await page.evaluate(()=>window.__sttr.info().ticks),0);
  await $("btnSetup").click();
  await $("assistsTab").click();
  await $("turnCues").uncheck();
  await $("displayTab").click();
  await page.locator('details[data-tab="display"] > summary').click();
  assert.equal(await $("showTelemetry").isChecked(),false);
  await $("showTelemetry").check();
  await $("dismiss").click();
  await open("?surface=wet");
  assert.match(await $("turnProgress").innerText(),/^0 of/);
  assert.equal(await $("turnBest").innerText(),"—");
  await $("driveTurn").click();
  await page.waitForFunction(() => document.body.classList.contains("drilling") && window.__sttr.info().countdownMs > 0);
  assert.equal(await $("cornerCue").isVisible(),false);
  assert.equal(await $("telemetryCanvas").isVisible(),true);
  assert.deepEqual(errors,[]);
  console.log("Turn picker, responsive layout, measured splits, retry, next turn, replay pin and separate records passed.");
} finally { await browser.close(); }
