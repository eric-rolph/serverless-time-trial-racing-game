import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";
import {studio} from "./sound-studio.mjs";
import {chromium} from "playwright";
import {writeFile,mkdir,readFile,readdir} from "node:fs/promises";
import {resolve} from "node:path";
import assert from "node:assert/strict";
const grip = process.argv[3] === "--grip";
const wet = process.argv[3] === "--wet-strike";
const cockpit = process.argv[3] === "--cockpit";
const laps = process.argv[3] === "--laps";
// The stereo option repeats a lap with no metering connections.
const stereo = laps && process.argv[5] === "--stereo";
const balance = cockpit || wet || (laps && !stereo) || process.argv[3] === "--balance";
const onboard = laps || balance || process.argv[3] === "--onboard";
const out = resolve(process.argv[2] || "audition");
await mkdir(out,{recursive:true});
const root = resolve(process.env.APEX_SOUND_ROOT || (!laps && onboard && process.argv[4]) ||
  fileURLToPath(new URL("../worker/public/",import.meta.url)));
const hashes={};
for (const name of ["audio.js","engine-voice.js","sound-field.js","sound-detail.js","tires-road.js","brakes.js","acoustics.js"]) {
  const source = await readFile(resolve(root,"js",name), "utf8");
  hashes[name] = createHash("sha256").update(source.replaceAll("\r\n","\n")).digest("hex");
}
await writeFile(resolve(out,"sources.json"),JSON.stringify({hashes,clock:400,renderHz:48000,controlHz:60,channels:balance ? 16 : 2},null,2)+"\n");
const {server,url} = await studio(0,root);
const browser = await chromium.launch({channel:"chrome",args:["--disable-gpu","--mute-audio"]});
try {
  const p = await browser.newPage();
  const errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.on("response",r=>{if (!r.ok()) errors.push(r.url())});
  await p.goto(url);
  await p.click("#play");
  await p.waitForFunction(()=>document.querySelector("#read").textContent.includes("rpm ·"),null,{timeout:8000}).catch(async e=>{
    console.log(errors,await p.textContent("#read"));
    throw e;
  });
  await p.click("#next"); await p.click("#stop");
  const scenes = await p.evaluate(async()=>{
    const {materials,states,sky}=await import("/drive.js");
    return {surfaces:materials.map(material=>({material,isolate:true,speed:105})),
      rubber:states.map(tyre=>({tyre,isolate:true})), rain:sky.map(sky=>({sky,isolate:true})),
      power:[{mode:"power"}], switches:[{mode:"controls"}], crowd:[{mode:"stands",camera:"tv",speed:234}],
      terrace:[{mode:"stands",camera:"tv",speed:234,isolate:true}],
      mix:[{mode:"stress",sky:"cloudburst",tyre:"slight slip",corner:1,material:"coarseAsphalt"}],
      cameras:[{camera:"cockpit"},{camera:"chase"},{mode:"replay"}],
      night:[{mode:"night"}], onset:[{probe:true,corner:0},{probe:true,corner:3,sky:"heavy"}]};
  });
  if (laps) {
    // Diagnostic input from sound-lap-replay.py. Only controls enter the graph.
    for (const key of Object.keys(scenes)) delete scenes[key];
    const folder = resolve(process.argv[4]);
    for (const file of await readdir(folder)) {
      if (!/^[a-z][a-z0-9-]*\.trace\.json$/.test(file)) continue;
      const input = JSON.parse(await readFile(resolve(folder, file), "utf8"));
      assert.equal(input.trace.length, 600);
      assert.equal(input.ratios.length, 9);
      assert(input.ratios.every(v => Number.isFinite(v) && v > 0));
      scenes[file.split(".")[0]] = [input.location
        ? (await import("./sound-location.mjs")).stationaryLocation(input) : input];
    }
    assert(Object.keys(scenes).length, "No lap traces found");
  } else if (onboard) {
    for(const name of Object.keys(scenes)) delete scenes[name];
    if (balance) scenes.mix = [{mode:"stress",sky:"cloudburst",tyre:"slight slip",corner:1,material:"coarseAsphalt"}];
    scenes.bend = [{mode:"bend",redline:7500}];
    scenes.coast = [{mode:"coast",redline:7500}];
    scenes.braking = [{mode:"braking",redline:7500}];
    scenes.shifts = [{mode:"power",redline:7500}];
    scenes.barrier = [{strike:true,redline:7500}];
    scenes.traffic = [{mode:"stress",strike:true,redline:7500,sky:"heavy",tyre:"slight slip",corner:1}];
  }
  if (wet || cockpit) {
    const {practiceRun} = await import("./sound-impact-drive.mjs");
    const trace = await practiceRun(wet);
    assert.equal(trace.length,wet ? 360 : 720);
    const name = wet ? "wetwall" : "launch";
    await writeFile(resolve(out,name+"-trace.json"),JSON.stringify(trace));
    for(const name of Object.keys(scenes)) delete scenes[name];
    scenes[name] = [{mode:name,strike:wet,dry:cockpit,redline:7500,trace}];
    if (cockpit) scenes.power = [{mode:"power"}];
  }
  if (grip) {
    for(const name of Object.keys(scenes)) delete scenes[name];
    // A subsequent radio call stops and disconnects the previous source.
    // Give each trial a fresh graph, including its brake heat and radio.
    for(let i=0;i<8;i++) for(let corner=0;corner<=4;corner++) {
      scenes["test"+i+"-"+corner] = [{corner,speed:i&1?182:112,sky:i&2?"steady":"dry",abs:!!(i&4)}];
    }
  }
  const trials=[];
  for (const [name,items] of Object.entries(scenes)) {
    if (!grip && !onboard && process.argv[3] && !process.argv.slice(3).includes(name)) continue;
    await p.reload();
    const seconds = laps ? 10 : grip ? 3.5 : ({launch:12,surfaces:1.15,rubber:1.5,rain:3,crowd:8,terrace:8,switches:8,cameras:2,onset:2.5})[name] || 6;
    const hz = 48000;
    const {peak,rms,blocks,levels} = await p.evaluate(async({hz,items,seconds,balance})=>{
      // Pair the session seed and transient source offsets across builds.
      // Each scene has a fresh page. The live game's RNG stays untouched.
      let seed=0x41313030;
      Math.random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
      const {init} = await import("/drive.js");
      const n = Math.round(hz*seconds*items.length);
      const ctx = new OfflineAudioContext(balance ? 16 : 2,n,hz);
      let now=0;
      Object.defineProperties(ctx,{currentTime:{get:()=>now},state:{value:"running"}});
      window.AudioContext=function(){return ctx};
      const {a,step}=await init({mask:items[0].abs!=null});
      if (Object.keys(a.detail.field.buffers).length !== 4 || !a.engine || !a.detail.controls.buffer || !a.detail.motion.buffer) throw Error("Missing bank or engine");
      clearInterval(a._timer);
      if (!a._voice || !a.tiresRoadWorklet || !a.brakeWorklet) throw Error("Audition requires the engine, road and brake worklets");
      let failed = "";
      for (const [key,node] of [["engine",a.engine],["road",a.tiresRoadWorklet],["brake",a.brakeWorklet]]) {
        node.addEventListener("processorerror",()=>{ failed = key; });
      }
      if (items[0].ratios) a.setGearRatios(items[0].ratios);
      if (items[0].surroundings) {
        const {track,colliders,roofs} = items[0].surroundings;
        a.setSurroundings(track,colliders,{roofs});
        if (!a.echo || !a._profile || (!items[0].listener && !a._profile.roof.some(Boolean)))
          throw Error("Missing acoustic profile");
      }
      if (items[0].listener) {
        const {ear, forward, zones} = items[0].listener;
        a.setListenerPose(...ear, ...forward);
        a.setCrowdZones(zones);
        a.trackside.unlocked = true;
      }
      // Capture stereo branches before the vehicle mix. Channels 0 and 1
      // retain the ordinary listener mix, including compression and radio.
      // Listen downstream of the brake switch. Connecting its input
      // here runs the sleeping processor before the first brake event
      // and changes the sound heard by the driver.
      const taps = balance && {engine:a.engineSlow,tyres:a.channels.tires,
        road:a.roadWeather,impact:a.impactGate,brake:a.brakeBranch.dest,
        tread:a.tyreTrim,gears:a.channels.gears};
      if (taps) {
        const merger=ctx.createChannelMerger(16);
        let channel=2;
        for (const bus of Object.values(taps)) {
          const split=ctx.createChannelSplitter(2);
          bus.connect(split);
          for (let i=0;i<2;i++) split.connect(merger,i,channel++);
        }
        merger.connect(ctx.destination);
      }
      if (items[0].abs==null && (items[0].redline || ["power","stress"].includes(items[0].mode) || items[0].tyre)) {
        a.events.watch(0);
        for (const key of ["drive","rotors"]) {
          await a.events.banks.warm(key);
          if (!a.events.banks.cache.has(key)) throw Error("Missing event bank "+key);
        }
      }
      if (items[0].strike) {
        a.contacts.warm(0);
        await a.contacts.banks.warm("strike");
      }
      // Native disconnections are immediate, not scheduled on the audio clock.
      // Preserve past frames until startRendering actually consumes them.
      a._rest = () => {};
      const frames=Math.round(seconds*60);
      // In a live session a ramp cannot rewrite audio the driver has
      // already heard. On the offline clock, scheduling the first gear or
      // impact duck at frame zero can turn a 2 ms dip into a 2 s fade.
      // Advance Chrome through each step for drives with those events.
      const advance = items.some(o=>o.trace || o.strike || ["stress","night","power"].includes(o.mode));
      let render;
      for(let i=0;i<items.length;i++)for(let f=0;f<frames;f++) {
        now=(i*frames+f)/60;
        if (advance && now) {
          const pause=ctx.suspend(now);
          if (!render) render=ctx.startRendering();
          else await ctx.resume();
          await pause;
        }
        const t = f/60 - (items[0].abs!=null ? .75 : 0);
        step(items[i],t,1/60,items[i].trace?.[f]);
        if (items[i].listener) a.updateRivals(null, "cockpit");
      }
      if (items[0].listener && (!a.trackside.bed || !a.echo.sides.some(s => s.level > 0)))
        throw Error("The stationary listener needs a live crowd bed and wall return");
      if (items[0].mode==="stands" && (!a.trackside.bed || !a.trackside.shots.length)) throw Error("Missing spectator loop or response");
      if (items[0].abs!=null && !a._activeRadioVoiceSrc) throw Error("Missing masked warning");
      if (render) await ctx.resume();
      const pcm=await (render || ctx.startRendering()),l=pcm.getChannelData(0),r=pcm.getChannelData(1);
      if (failed) throw Error(failed+" worklet failed while rendering");
      let peak=0,sum=0;
      const data=new Int16Array(n*2),blocks=[];
      for(let i=0;i<n;i++){
        peak=Math.max(peak,Math.abs(l[i]),Math.abs(r[i]));
        sum+=l[i]**2+r[i]**2;
        data[i*2]=Math.round(32767*l[i]);data[i*2+1]=Math.round(32767*r[i]);
      }
      const b=new Uint8Array(data.buffer);
      for(let i=0;i<b.length;i+=32768)blocks.push(btoa(String.fromCharCode(...b.subarray(i,i+32768))));
      const levels={};
      if (taps) {
        let channel=0;
        for(const name of ["mix",...Object.keys(taps)]) {
          const x=pcm.getChannelData(channel++), y=pcm.getChannelData(channel++);
          const span=hz/20, rows=levels[name]=[];
          for(let at=0;at<n;at+=span) {
            let energy=0;
            for(let j=at;j<at+span;j++) energy+=x[j]*x[j]+y[j]*y[j];
            rows.push(+Math.max(-120,10*Math.log10(energy/(2*span))).toFixed(2));
          }
        }
      }
      return {peak,rms:Math.sqrt(sum/n/2),blocks,levels};
    },{hz,items,seconds,balance});
    if(balance) await writeFile(resolve(out,name+".json"),JSON.stringify(levels));
    console.log(name,peak?.toFixed(4),rms?.toFixed(4));
    assert.ok(peak<1 && rms>.00001,name);
    const pcm=Buffer.concat(blocks.map(s=>Buffer.from(s,"base64")));
    const wav=Buffer.alloc(44);
    wav.write("RIFF");wav.writeUInt32LE(36+pcm.length,4);wav.write("WAVEfmt ",8);
    wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(2,22);
    wav.writeUInt32LE(hz,24);wav.writeUInt32LE(hz*4,28);wav.writeUInt16LE(4,32);
    wav.writeUInt16LE(16,34);wav.write("data",36);wav.writeUInt32LE(pcm.length,40);
    if (grip) {
      const data = pcm.subarray(.75*hz*4,3.25*hz*4);
      wav.writeUInt32LE(36+data.length,4);wav.writeUInt32LE(data.length,40);
      trials.push({...items[0],src:Buffer.concat([wav,data]).toString("base64")});
    } else await writeFile(resolve(out,name+".wav"),Buffer.concat([wav,pcm]));
  }
  if (grip) {
    const template=await readFile(new URL("./sound-grip.html",import.meta.url),"utf8");
    assert.equal(trials.length,40);
    await writeFile(resolve(out,"Grip.html"),template.replace("/*TRIALS*/[]",JSON.stringify(trials)));
  }
  assert.deepEqual([...new Set(errors)],[]);
} finally {await browser.close();server.close()}
