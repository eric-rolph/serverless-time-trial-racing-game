// Run while local practice is serving on 8788. No real device is opened.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const port = Number(process.argv[2] ?? 8788);
assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
const browser = await chromium.launch({channel:"chrome",args:["--enable-gpu","--ignore-gpu-blocklist"]});
try {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text().slice(0, 300)); });
  await page.addInitScript(() => {
    const writes = window.writes = [];
    const device = Object.assign(new EventTarget(), {
      productName:"Test wheel", collections:[{outputReports:[{reportId:9}]}], opened:false,
      async open() { this.opened = true; }, async close() { this.opened = false; },
      async sendReport(id,b) { writes.push([b[0],(b[2]|b[3]<<8)-32768]); },
    });
    const fake = Object.assign(new EventTarget(), {getDevices:async()=>[], requestDevice:async()=>[device]});
    Object.defineProperty(navigator,"hid",{value:fake,configurable:false});
    window.mockWheel = fake;
    window.unplug = () => fake.dispatchEvent(Object.assign(new Event("disconnect"),{device}));
  });
  await page.goto("http://127.0.0.1:" + port);
  await page.waitForFunction(()=>window.__sttr);
  assert.ok(await page.evaluate(()=>!!window.mockWheel && navigator.hid===window.mockWheel));
  const drive = () => page.evaluate(async()=>{
    const app = window.__sttr;
    app.setInputOverride(s=>({steer:s.tick<650 ? .04 : -.04,throttle:.85,brake:0}));
    await app.reset({countdownMs:0});
    for (let i=0; i<10; i++) app.advance(220);
  });
  await drive();
  await page.keyboard.press("i");
  await page.click("#feedbackTab");
  const ticks = await page.evaluate(()=>window.__sttr.info().ticks);
  assert.ok(ticks>=880);
  assert.deepEqual(await page.evaluate(()=>window.writes),[]);
  const [download] = await Promise.all([page.waitForEvent("download"),page.click("#saveRack")]);
  const csv = (await readFile(await download.path(),"utf8")).trim().split("\n");
  assert.equal(csv.length,ticks+1);
  assert.equal(csv[0],"tick,time_s,speed_m_s,steer_wheel_deg,rack_nm");
  const rows = csv.slice(1).map(r=>r.split(",").map(Number));
  assert.ok(rows.every(([n,t,v,steer,nm],i)=>n===i+1 && t===n/400 && [v,steer,nm].every(Number.isFinite)));
  assert.ok(rows.some(r=>r[4]>1) && rows.some(r=>r[4]<-1));
  await page.locator("#ffbGain").fill("0");
  await page.locator("#ffbScale").fill("32");
  await page.click("#ffbConnect");
  await page.waitForFunction(()=>document.querySelector("#ffbMsg").textContent.includes("connected."));
  await page.locator("#ffbGain").fill(".4");
  await page.click("#dismiss");
  await page.waitForFunction(()=>window.writes.some(([slot,v])=>slot===17 && Math.abs(v)>100));
  await page.keyboard.press("i");
  await page.waitForFunction(()=>document.querySelector("#ffbPeak").value!=="—");
  // Keyboard-only mode must release an already armed base and keep it
  // quiet across active steering ticks without clearing its binding.
  await page.click("#assistsTab");
  await page.check("#keyboardOnly");
  const [beforeKeys, count] = await page.evaluate(()=>[window.__sttr.info().ticks, window.writes.length]);
  assert.deepEqual(await page.evaluate(()=>window.writes.at(-1)),[17,0]);
  await page.click("#dismiss");
  await page.waitForFunction(n=>window.__sttr.info().ticks > n+60, beforeKeys);
  assert.ok(await page.evaluate(n=>window.writes.slice(n).every(([slot,v])=>slot!==17 || v===0), count));
  await page.keyboard.press("i");
  await page.uncheck("#keyboardOnly");
  await page.click("#feedbackTab");
  // The setup close event can arrive after the pause opens.
  const stopped = await page.evaluate(()=>{
    document.getElementById("dismiss").click();
    document.getElementById("pause").click();
    return window.__sttr.info().ticks;
  });
  await page.waitForSelector("#menu");
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(()=>window.__sttr.info().ticks),stopped);
  assert.deepEqual(await page.evaluate(()=>window.writes.at(-1)),[17,0]);
  await page.click("#resume");
  await page.waitForFunction(()=>window.writes.at(-1)[1]!==0);
  await page.evaluate(()=>window.unplug());
  await page.waitForSelector("#menu");
  const reports = await page.evaluate(()=>window.writes.slice(-2));
  assert.deepEqual(reports[0],[17,0]);
  assert.equal(reports[1][0],19);
  assert.deepEqual(errors,[]);
  console.log("400 Hz CSV, signal reversal, keyboard override, mock wheel, pause, resume and disconnect passed");
} finally { await browser.close(); }
