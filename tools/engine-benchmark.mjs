// Drive matching Summit Crest guide frames, including side passes and shadows.
// node tools/engine-benchmark.mjs 8791 8788   (two local practice servers)
import { chromium } from "playwright";
import assert from "node:assert/strict";

async function measure({ mode, camera, start }) {
  const app = window.__sttr, { renderer } = app.postFx;
  const seek = document.getElementById("replaySeek");
  const gl = renderer.getContext(), timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  const raf = () => new Promise(requestAnimationFrame);
  if (mode !== "wet") app.setLighting(mode);
  app.setCamera(camera);
  const queries = [], calls = [], triangles = [], cpu = [], gpu = [];
  const old = renderer.info.autoReset;
  renderer.info.autoReset = false;
  try {
    for (let i=-18;i<72;i++) {
      await raf();
      seek.value = Math.round((start+i/60)*400);
      seek.dispatchEvent(new Event("input"));
      renderer.info.reset();
      const q = timer && i>=0 ? gl.createQuery() : null;
      if (q) gl.beginQuery(timer.TIME_ELAPSED_EXT,q);
      const begin = performance.now();
      app.renderOnce();
      const ms = performance.now()-begin;
      if (q) {
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        queries.push(q);
      }
      if (i<0) continue;
      cpu.push(ms);
      calls.push(renderer.info.render.calls);
      triangles.push(renderer.info.render.triangles);
    }
    for(let i=0; i<120 && queries.length && !gl.getQueryParameter(queries.at(-1),gl.QUERY_RESULT_AVAILABLE); ++i) await raf();
    if (timer && !gl.getParameter(timer.GPU_DISJOINT_EXT)) {
      for (const q of queries) {
        if (gl.getQueryParameter(q,gl.QUERY_RESULT_AVAILABLE)) gpu.push(gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6);
      }
    }
  } finally {
    renderer.info.autoReset = old;
    for (const q of queries) gl.deleteQuery(q);
  }
  const median = (list,p=.5) => list.length ? +list.sort((a,b)=>a-b)[Math.floor(list.length*p)].toFixed(3) : null;
  return { mode, camera, samples:calls.length, drawCalls:median(calls), triangles:median(triangles),
    cpuMs:median(cpu), gpuMs:median(gpu), gpuP95:median(gpu,.95), gpuSamples:gpu.length,
    width:gl.drawingBufferWidth,height:gl.drawingBufferHeight,msaa:app.postFx._samples,err:gl.getError() };
}

const ports = process.argv.length>2 ? process.argv.slice(2).map(Number) : [8788];
const args = ["--enable-gpu","--ignore-gpu-blocklist","--disable-background-timer-throttling"];
if (process.platform==="win32") args.push("--use-angle=d3d11");
const browser = await chromium.launch({channel:"chrome",args});
try {
  for (const surface of ["dry","wet"]) {
    for (const port of ports) {
      assert.ok(Number.isInteger(port) && port>0 && port<65536);
      const page = await browser.newPage({viewport:{width:1920,height:1080}});
      const errors=[];
      page.on("pageerror",e=>errors.push(e.message));
      page.on("console",m=>{ if(m.type()==="error") errors.push(m.text().slice(0,100)); });
      await page.goto(`http://127.0.0.1:${port}/?surface=${surface}`);
      await page.waitForFunction(()=>window.__sttr);
      const guide = await page.evaluate(async()=>{
        const times = [];
        let t = performance.now();
        const start = t;
        document.getElementById("watchGuide").click();
        while (document.getElementById("review").hidden) {
          if (performance.now()-start>25000) throw new Error("Guide unavailable");
          await new Promise(requestAnimationFrame);
          times.push(performance.now()-t);
          t=performance.now();
        }
        document.getElementById("playRecording").click();
        return {guideMs:Math.round(t-start), longestFrame:Math.round(Math.max(...times)),
          ticks:Number(document.getElementById("replaySeek").max)};
      });
      console.log(JSON.stringify({port,surface,...guide}));
      const cases = surface==="dry" ? [["golden","chase",1],["midday","cockpit",23],["night","chase",53],["golden","tv",38]]
        : [["wet","chase",1],["wet","cockpit",44]];
      for (const [mode,camera,start] of cases) {
        const result = await page.evaluate(measure,{mode,camera,start});
        assert.equal(result.err,0);
        assert.ok(result.drawCalls>0 && result.triangles>0);
        console.log(JSON.stringify({port,...result}));
      }
      assert.deepEqual(errors,[]);
      await page.close();
    }
  }
} finally { await browser.close(); }
