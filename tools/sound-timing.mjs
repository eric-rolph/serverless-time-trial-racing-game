// Run through pc_queue with --alone. Chrome is muted and uses no GPU.
// Measure the main thread separately from Web Audio rendering. No network.
import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {chromium} from "playwright";
import {studio} from "./sound-studio.mjs";

function summary(samples) {
  const a = [...samples].sort((x,y)=>x-y);
  const tail = a.slice(-Math.ceil(a.length/100));
  const ms = v => +v.toFixed(3);
  return {frames:a.length, median:ms(a[Math.floor(a.length/2)]),
    p99:ms(a[Math.ceil(a.length*.99)-1]), worstOnePercentMean:ms(tail.reduce((x,y)=>x+y,0)/tail.length),
    max:ms(a.at(-1)), overBudget:a.filter(v=>v>.300001).length};
}

const {server,url} = await studio();
let browser;
try {
  browser = await chromium.launch({channel:"chrome",
    args:["--mute-audio","--disable-gpu","--autoplay-policy=no-user-gesture-required"]});
  const p = await browser.newPage();
  const errors = [];
  p.on("pageerror",e=>errors.push(e.message));
  await p.route("**/*",async route=>{
    if (new URL(route.request().url()).origin !== url) return route.abort();
    const response = await route.fetch();
    await route.fulfill({response, headers:{...response.headers(),
      "Cross-Origin-Opener-Policy":"same-origin","Cross-Origin-Embedder-Policy":"require-corp"}});
  });
  await p.goto(url);
  const run = await p.evaluate(async()=>{
    const {init} = await import("/drive.js");
    const {a,step} = await init();
    clearInterval(a._timer);
    if (!crossOriginIsolated || !a.engine || !a.tiresRoadWorklet || !a.brakeWorklet ||
        !a.detail.motion.buffer || Object.keys(a.detail.field.buffers).length !== 4)
      throw Error("High-resolution timer or full audio graph unavailable");
    const rows = [], update = a.update.bind(a);
    let elapsed;
    a.update = (...args)=>{
      const start = performance.now();
      update(...args);
      elapsed = performance.now()-start;
    };
    async function segment(name, options, frames, offset=0) {
      for (let i=0;i<frames;i++) {
        await new Promise(resolve=>requestAnimationFrame(resolve));
        elapsed = NaN;
        const start = performance.now();
        step(options,(i+offset)/60,1/60);
        const total = performance.now()-start;
        if (a.quality !== 0 || !Number.isFinite(elapsed)) throw Error("Missing full-quality update");
        rows.push({name,i,update:elapsed,total});
      }
    }
    // Keep the 004 comparison window fixed, including the four cuts.
    await segment("warm",{mode:"power"},90);
    await segment("power",{mode:"power"},90);
    await segment("rain",{mode:"stress",tyre:"slight slip",sky:"heavy"},90);
    await segment("tv",{mode:"stands",camera:"tv"},90);
    await segment("gravel",{material:"gravel",tyre:"sliding"},90);
    // The original 90-frame windows end before the shift, lift and crash.
    // Exercise these events separately, including the calls outside update.
    await segment("shift and lift",{mode:"power"},330);
    await segment("hit and radio",{mode:"stress",tyre:"slight slip",sky:"cloudburst",corner:1},208);
    await segment("front lock",{tyre:"locked"},90);
    await segment("wheelspin",{tyre:"spinning"},90);
    await segment("joints",{material:"cobbles",tyre:"blistered"},90);
    return {sampleRate:a.ctx.sampleRate,rows};
  });
  assert.deepEqual(errors,[]);
  const groups = {original:run.rows.slice(90,450),events:run.rows.slice(450)};
  const results = {};
  for (const [name,rows] of Object.entries(groups)) {
    results[name] = {update:summary(rows.map(r=>r.update)),total:summary(rows.map(r=>r.total))};
  }
  console.log(browser.version(),run.sampleRate,"Hz, ms");
  console.log(results);
  const {median,p99} = results.original.update;
  if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify({browser:browser.version(),results,...run}));
  console.log("Original window",median<=.1 && p99<=.3 ? "within budget" : "over budget");
} finally {
  await browser?.close();
  server.close();
}
