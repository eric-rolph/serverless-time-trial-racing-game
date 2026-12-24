// Run against a local practice server in a fresh Chrome profile. No physical
// input devices or external services are required.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const port = Number(process.argv[2] || 8788);
assert.ok(Number.isInteger(port) && port>0 && port<65536);
const args = ["--enable-gpu","--ignore-gpu-blocklist","--disable-background-timer-throttling"];
if (process.platform==="win32") args.push("--use-angle=d3d11");
const browser = await chromium.launch({channel:"chrome",args});
try {
  const page = await browser.newPage({viewport:{width:1280,height:720}});
  page.setDefaultTimeout(120_000); // the first visit builds every shader
  const errors = [];
  let workers = 0;
  page.on("worker",worker=>{ if (worker.url().endsWith("/replay-worker.js")) workers++; });
  page.on("console",msg=>{ if(msg.type()==="error") errors.push(msg.text().slice(0,300)); });
  page.on("pageerror",err=>errors.push(err.message));
  const home = `http://127.0.0.1:${port}/`;
  await page.addInitScript(()=>{
    window.deliveredTapes = 0;
    const WorkerImpl = window.Worker;
    if (WorkerImpl) window.Worker = class extends WorkerImpl {
      constructor(...args) {
        super(...args);
        this.addEventListener("message",e=>{
          if (e.data.frames instanceof ArrayBuffer) window.deliveredTapes++;
        });
      }
    };
  });
  await page.goto(home);
  await page.waitForFunction(()=>window.__sttr);
  const result = await page.evaluate(async()=>{
    const app = window.__sttr;
    app.setInputOverride(()=>({steer:.035,throttle:.83,brake:0}));
    const results = [];
    for (const schedule of [[155.5,2,2.5],Array(64).fill(2.5),[80,80],[160]]) {
      await app.reset({countdownMs:0});
      for (const ms of schedule) app.advance(ms);
      const {ticks,pos,quat,speed} = app.info();
      results.push({ticks,pos:[...pos],quat:[...quat],speed});
    }
    app.advance(10000);
    const cap = app.info().ticks;
    app.setInputOverride(null);
    return {results,cap};
  });
  assert.equal(result.results[0].ticks,64);
  for (const state of result.results) assert.deepEqual(state,result.results[0]);
  assert.equal(result.cap,164);
  console.log("Equivalent 160 ms step schedules and suspension limit passed");

  const showSpeed = on => page.evaluate(v=>{ const box=document.querySelector("#engineStats"); if(box.checked!==v) box.click(); },on);
  await showSpeed(true);
  await page.waitForFunction(()=>document.querySelector("#frameRate").textContent!=="—");
  if (!(await page.isDisabled("#frameTarget"))) {
    // Force the control loop through its ladder independently of host GPU
    // speed. Only the sample input is simulated, all rendering uses WebGL.
    await page.evaluate(async()=>{
      const {GpuTimer} = await import("/js/frame-budget.js");
      const poll = GpuTimer.prototype.poll;
      window.testLoad = 22;
      GpuTimer.prototype.poll = function() {
        poll.call(this);
        return window.testLoad;
      };
      window.restorePoll = ()=>{GpuTimer.prototype.poll=poll;};
    });
    await page.waitForFunction(()=>window.__sttr.postFx.scale<=.84);
    const view = await page.evaluate(()=>{
      const fx = window.__sttr.postFx;
      const gl = fx.renderer.getContext();
      return [gl.drawingBufferWidth,fx._sceneRT.width,fx._sceneRT.depthTexture.image.width,gl.getError()];
    });
    assert.equal(view[0],1280);
    assert.ok(view[1] < view[0] && view[1]===view[2]);
    assert.equal(view[3],0);
    await page.evaluate(()=>{window.testLoad=2;});
    await page.waitForFunction(()=>window.__sttr.postFx.scale===1);
    await page.evaluate(()=>window.restorePoll());
    console.log("Adaptive scene resolution and native output recovery passed");
  }
  await showSpeed(false);

  const lost = await page.evaluate(()=>{
    const gl = window.__sttr.postFx.renderer.getContext();
    window.loss = gl.getExtension("WEBGL_lose_context");
    window.loss?.loseContext();
    return !!window.loss;
  });
  if (lost) {
    await page.waitForSelector("#graphicsLost");
    assert.ok(await page.isDisabled("#resume"));
    const stopped = await page.evaluate(()=>window.__sttr.info().ticks);
    await page.waitForTimeout(180);
    await page.evaluate(()=>window.loss.restoreContext());
    await page.waitForFunction(()=>document.querySelector("#graphicsLost").hidden && window.__sttr.scene.environment);
    assert.equal(await page.evaluate(()=>window.__sttr.info().ticks),stopped);
    assert.ok(await page.isEnabled("#resume"));
    await page.click("#resume");
    await page.waitForFunction(n=>window.__sttr.info().ticks>n,stopped);
    assert.equal(await page.evaluate(()=>window.__sttr.postFx.renderer.getContext().getError()),0);
    console.log("WebGL context loss, paused physics and recovery passed");
  }
  await page.keyboard.press("Escape");
  await page.click("#returnGrid");
  await page.evaluate(()=>{
    document.getElementById("watchGuide").click();
    document.getElementById("cancelReplay").click();
  });
  await page.waitForSelector("#preparing",{state:"hidden"});
  assert.ok(await page.isHidden("#review"));
  await page.click("#watchGuide");
  await page.waitForSelector("#review");
  const first = workers;
  assert.ok(first>=1);
  assert.equal(await page.evaluate(()=>window.deliveredTapes),1);
  const max = await page.locator("#replaySeek").getAttribute("max");
  await page.click("#leaveReview");
  await page.click("#watchGuide");
  await page.waitForSelector("#review");
  assert.equal(workers,first);
  assert.equal(await page.locator("#replaySeek").getAttribute("max"),max);
  await page.click("#takePhoto");
  const [download] = await Promise.all([page.waitForEvent("download"),page.click("#savePhoto")]);
  const image = await readFile(await download.path());
  assert.equal(image.readUInt32BE(16),1280);
  assert.equal(image.readUInt32BE(20),720);
  assert.ok(image.byteLength>50000);
  const state = await page.evaluate(()=>{
    const fx=window.__sttr.postFx;
    return {samples:fx._stillMat?.uniforms.uWeight.value, current:fx.renderer.getRenderTarget(),
      error:fx.renderer.getContext().getError()};
  });
  assert.deepEqual(state,{samples:.125,current:null,error:0});
  await page.keyboard.press("Escape");
  await page.click("#leaveReview");
  // Block the constructor for this page to exercise the cooperative fallback.
  await page.addInitScript(()=>Object.defineProperty(window,"Worker",{value:undefined,configurable:true}));
  // At UHD dimensions oversized text can intercept a real pointer click
  // even when the center of the guide button passes a DOM hit test.
  await page.evaluate(()=>localStorage.setItem("sttr-resolution","50"));
  await page.reload();
  await page.waitForFunction(()=>window.__sttr);
  await page.setViewportSize({width:3840,height:2160});
  await page.click("#watchGuide");
  await page.waitForSelector("#review");
  assert.equal(await page.locator("#replaySeek").getAttribute("max"),max);
  assert.equal(workers,first);
  assert.deepEqual(errors,[]);
  console.log("Replay cancellation, worker, guide cache, 8-sample PNG, 4K grid input and fallback passed");
} finally { await browser.close(); }
