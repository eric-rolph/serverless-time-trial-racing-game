// Silent end-to-end check. Steer the practice car across real margins,
// then render those snapshots offline in Chrome. No device or game UI.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { Sim } from "../worker/public/js/sim.js";
import { parseTrack, smoothedCurvature, surfaceGuide } from "../worker/public/js/track.js";
import { buildWorldColliders, inferCircuitBiome } from "../worker/public/js/world-colliders.js";

const root = new URL("../worker/public/", import.meta.url);
const asset = async path => Uint8Array.from(await readFile(new URL("../assets/"+path, import.meta.url))).buffer;
const kernel = await WebAssembly.compile(await asset("practice/ar01.wasm"));
const clamp = (x,lo=0,hi=1) => Math.max(lo,Math.min(x,hi));
const smooth = x => clamp(x)**2 * (3 - 2*clamp(x));

// Both approaches are on the opening straight, before the first trap.
// A continuous look-ahead avoids producing a tyre chirp at every station.
async function drive(track, geometry, side, offset, wet, speed) {
  const sim = await Sim.instantiate(kernel);
  sim.loadTrack(track.bytes,wet);
  sim.registerColliders(geometry);
  const rows = [];
  let car = sim.state(), steering = 0, gas = 0, brake = 0, wait = 0;
  for (let k = 1; k <= 6400; ++k) {
    const i = Math.round(car.lapProgress * track.S), c = track.center[i], t = track.tangent[i];
    if (i > 81) break;
    const along = (car.pos[0]-c[0])*t[0] + (car.pos[2]-c[2])*t[2];
    const m = i + along/2.5 + Math.max(3,(4+.26*car.speed)/2.5), n = Math.floor(m);
    const at = (a,b) => a+(m-n)*(b-a);
    const target = side*(.5*at(track.width[n],track.width[n+1])+offset)*smooth((m-20)/16)*smooth((76-m)/16);
    const point = j => at(track.center[n][j],track.center[n+1][j]);
    const tangent = j => at(track.tangent[n][j],track.tangent[n+1][j]);
    const dx = point(0)+tangent(2)*target-car.pos[0], dz = point(2)-tangent(0)*target-car.pos[2];
    const [x,y,z,w] = car.quat;
    const left = dx*(1-2*(y*y+z*z))+dz*2*(x*z-y*w);
    const ahead = dx*2*(x*z+y*w)+dz*(1-2*(x*x+y*y));
    const steer = Math.atan2(left,Math.max(1,ahead))/(Math.PI/6);
    steering = clamp(steering+clamp((steer-steering)*.16,-.006,.006),-1,1);
    gas += (clamp(.09+.2*(speed-car.speed))-gas)*.04;
    brake += (clamp(.15*(car.speed-speed),0,.38)-brake)*.065;
    const shift = --wait <= 0 && sim.rpm() > 6500 && sim.gear() < 8;
    if (shift) wait = 110;
    const status = sim.step(Math.round(32767*steering),Math.round(gas*65535),Math.round(brake*65535),shift ? 2 : 0);
    car = sim.state();
    assert.ok(!sim.impacts().some(e=>e.approachSpeed>3), "Unexpected impact on approach");
    if (i < 14 || k % 8) continue;
    const { tick,pos,linVel,quat,wheels } = car;
    const read = key => [0,1,2,3].map(j=>sim[key](j));
    rows.push(structuredClone({ state:{ tick,pos,linVel,quat,wheels,speed:car.speed },gas,brake,off:!!(status&4),
      gear:sim.gear(),rpm:sim.rpm(),surface:read("tireSurface"),load:read("tireLoad"),util:read("tireUtilization"),
      rotors:{ tick,omega:read("wheelOmega"),loaded:read("wheelContact") } }));
  }
  assert.ok(rows.length>150);
  return rows;
}

const cases = [], circuits = {};
for (const [name, attempts] of Object.entries({
  club: [["middle",0,0],["margin",1,-.82],["left",1,.10],["right",-1,.10]],
  gp: [["sand",-1,.20],["wet",1,-1.48,true]],
})) {
  const track = parseTrack(await asset("tracks/"+name+"/track.bin"));
  const { center,tangent,up,width,S } = track, geometry = buildWorldColliders(track);
  const kappa = smoothedCurvature(track), { lineOff } = surfaceGuide(track,kappa);
  circuits[name] = { track:{ center,tangent,up,width:Array.from(width),S },
    runoff:{ biome:inferCircuitBiome(track),kappa:Array.from(kappa),lineOff:Array.from(lineOff) } };
  for (const [id,side,offset,wet=false] of attempts) {
    const rows = await drive(track,geometry,side,offset,wet,name==="club"?26:32);
    cases.push({id,name,side,wet,rows});
    // The same measured positions under two different contracts. Pit
    // asphalt overrides the verge. A legacy replay stores chassis only.
    if (id === "left") cases.push({id:"pit",name,side,wet,rows});
    if (id === "right") cases.push({id:"replay",name,side,wet,rows});
  }
}

async function review({ cases, circuits, fallback }) {
  const { EngineAudio } = await import("/js/audio.js");
  const { FieldVoice } = await import("/js/field-sound.js");
  const { SURFACES } = await import("/js/surface-catalog.js");
  const clips = new Set(Object.values(SURFACES).flatMap(b=>Object.keys(b.clips)));
  const hz = fallback ? 44100 : 48000, step = hz/50;
  const ctx = new OfflineAudioContext(8, cases.reduce((n,c)=>n+c.rows.length*step,0),hz);
  let now = 0, at = 0, current;
  Object.defineProperties(ctx,{ currentTime:{get:()=>now},state:{value:"running"} });
  if (fallback) Object.defineProperty(ctx,"audioWorklet",{value:null});
  window.AudioContext = function() { return ctx; };
  const a = new EngineAudio(), g = a.surfaces;
  a.start();
  clearInterval(a._timer);
  await a.ready;
  await a.rivalsReady;
  if (!!a.engine===fallback) throw Error("Unexpected audio path");
  a.trackside.unlocked = true;
  g.options = {compact:false};
  const master = ctx.createChannelMerger(8), recordings = ctx.createGain(), asphalt = ctx.createGain();
  master.connect(ctx.destination);
  a.masterOut.disconnect(ctx.destination);
  [a.masterOut,recordings,a.channels.road,asphalt].forEach((node,i)=>{
    const split = ctx.createChannelSplitter(2);
    node.connect(split);
    split.connect(master,0,i*2);
    split.connect(master,1,i*2+1);
  });
  const place = FieldVoice.prototype.place;
  FieldVoice.prototype.place = function(t,...args) {
    if (this.first==null && clips.has(this.id)) {
      (this.pan ?? this.cut).connect(this.id === "l_roadmid_b" ? asphalt : recordings);
      current.played.push(this.id);
    }
    return place.call(this,t,...args);
  };
  let frame;
  const sim = { rpm:()=>frame.rpm, gear:()=>frame.gear,tireSurface:i=>frame.surface[i],
    tireLoad:i=>frame.load[i],tireUtilization:i=>frame.util[i] };
  for (const c of cases) {
    current = c;
    const {track,runoff} = circuits[c.name];
    if (a._track!==track) a.setSurroundings(track,[],{runoff});
    const replay = c.id === "replay";
    a.setScene(replay ? "replay" : "drive");
    a.resetMotion();
    for (let i=0; i<8; ++i) {
      g.warm(now+i*.4,Number(c.wet));
      await Promise.all([...g.banks.jobs.values()].map(j=>j.result));
    }
    if (g.banks.failures) throw Error("Decoder failure");
    c.start = at;
    c.played = [];
    c.crossed = [0,0];
    for (frame of c.rows) {
      now = at/hz;
      const state = replay ? { ...frame.state, wheels:[.045,.045,.052,.052].map(compression => ({
        compression, slipAngle:0, slipRatio:0, pos:null,
      })) } : frame.state;
      const driver = replay ? { rpm:sim.rpm, gear:sim.gear } : sim;
      a.update(state,frame.gas,driver,20,false,replay ? false : frame.off,frame.brake,"cockpit",Number(c.wet),
        null,1,null,0,null,{rotors:replay ? null : frame.rotors, pitAsphalt:c.id === "pit"});
      for (let k=0; k<4; ++k) if (g.off[k]>.5) c.crossed[k%2]++;
      at += step;
    }
    c.end = at;
    delete c.rows;
  }
  FieldVoice.prototype.place = place;
  const pcm = await ctx.startRendering();
  function stats(ch,lo,hi) {
    const b = pcm.getChannelData(ch);
    let sum = 0, peak = 0;
    for (let i=lo; i<hi; ++i) { sum += b[i]**2; peak = Math.max(peak,Math.abs(b[i])); }
    return { rms:Math.round(100*Math.log10(Math.max(1e-14,sum/(hi-lo))))/10,peak };
  }
  for (const c of cases) {
    const {start,end} = c;
    c.mix = stats(0,start,end);
    c.layer = [2,3].map(ch=>stats(ch,start,end).rms);
    c.dry = [6,7].map(ch=>stats(ch,start,end).rms);
    c.tail = Math.max(...[2,3].map(ch=>stats(ch,end-step*10,end).rms));
    c.road = Math.max(...[4,5].map(ch=>stats(ch,start+step*20,end).rms));
  }
  return cases;
}

const server = createServer(async (req,res)=>{
  if (req.url==="/") return res.writeHead(200,{"content-type":"text/html"}).end("<title>Road audio</title>");
  if (req.url !== "/data/rivals.json" && !/^\/(js\/[\w-]+\.js|vendor\/[\w.-]+\.js|surfaces\/\w+\.mp3)$/.test(req.url))
    return res.writeHead(204).end();
  try {
    const data = await readFile(new URL(req.url.slice(1),root));
    const type = req.url.endsWith(".json") ? "application/json" : req.url.endsWith(".js") ? "text/javascript" : "audio/mpeg";
    res.writeHead(200,{"content-type":type}).end(data);
  } catch { res.writeHead(404).end(); }
});
const browser = await chromium.launch({ channel:"chrome",args:[
  "--mute-audio","--disable-gpu","--disable-gpu-compositing","--disable-software-rasterizer",
  "--disable-background-networking","--renderer-process-limit=1",
] });
try {
  await new Promise((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
  const page = await browser.newPage(), errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto("http://127.0.0.1:"+server.address().port+"/");
  const fallback = process.argv.includes("--fallback");
  const result = await page.evaluate(review,{cases,circuits,fallback});
  assert.deepEqual(errors,[]);
  console.table(result.map(({id,layer,dry,tail,road,mix,crossed,played})=>({
    id,left:layer[0],right:layer[1],dry:dry.join("/"),tail,road,mix:mix.rms,patches:crossed.join("/"),starts:played.length,
  })));
  for (const c of result) {
    assert.ok(c.mix.rms>-54 && c.mix.peak<.89,c.id);
    if (c.wet || c.id==="pit" || c.id==="replay") assert.ok(!c.played.includes("l_roadmid_b"),c.id);
    if (c.id==="middle") {
      assert.deepEqual(c.played,Array(4).fill("l_roadmid_b"));
      assert.ok(c.dry.every(db=>db>-48 && db<-30) && Math.abs(c.dry[0]-c.dry[1])<1);
    }
    if (c.wet) {
      assert.ok(c.played.some(id=>id.startsWith("pool_")));
      assert.ok(c.layer.every(db=>db>-52));
    } else if (c.id==="middle" || c.id==="margin" || c.id==="pit") {
      assert.deepEqual(c.played.filter(id=>id!=="l_roadmid_b"),[]);
      if (c.id!=="pit") assert.ok(c.road<result[0].road+2);
      assert.deepEqual(c.crossed,[0,0]);
    } else {
      const near = Number(c.side<0), far = 1-near;
      assert.ok(c.crossed[near]>100 && c.crossed[far]===0,c.id);
      assert.ok(c.played.includes(c.id==="sand"?"l_sand_a":"l_grass_b"),c.id);
      assert.ok(c.layer[near]>-42 && c.layer[near]>c.layer[far]+8,c.id);
      assert.ok(c.tail < -70,c.id);
    }
  }
} finally {
  server.close();
  await browser.close();
}
