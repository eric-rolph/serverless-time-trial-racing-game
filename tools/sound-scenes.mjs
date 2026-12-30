import {studio} from "./sound-studio.mjs";
import {chromium} from "playwright";
import {checkScore,validateScore,checkCuts} from "./score-check.mjs";
import assert from "node:assert/strict";
const {server,url} = await studio();
const browser = await chromium.launch({channel:"chrome",args:["--disable-gpu","--mute-audio"]});
try {
  const p=await browser.newPage();
  await p.goto(url+"/js/audio.js");
  const failures=[];
  for (const hz of [44100,48000]) {
    const states=await p.evaluate(checkScore,hz);
    try { validateScore(states); } catch(e) { console.log(states.map(s=>[s.cue,+s.music.toFixed(4)])); failures.push(e.message) }
    const rows=await p.evaluate(checkCuts,hz);
    assert.equal(rows.length,16);
    console.log(hz,"17 score states and 16 recorded transitions");
  }
  // Run the user-gesture path in setupSound with the real music and car outputs.
  await p.evaluate(async()=>{
    document.body.innerHTML='<button id="testSound">Test</button><input id="soundOn"><span id="demoLabel"></span><div id="demoBar"><div></div></div><button id="resetSound">Reset</button><dialog id="config"></dialog><div id="musicRow"></div>';
    const {EngineAudio}=await import("/js/audio.js");
    const {setupSound}=await import("/js/sound-setup.js");
    const {SessionScore}=await import("/js/session-score.js");
    const score=window.score=new SessionScore();
    const a=window.sound=new EngineAudio();
    a.setScene("menu");
    setupSound(a,()=>"cockpit",()=>{},{score});
    await a.prepare();
    const meter=a.ctx.createAnalyser();
    a.musicOut.connect(meter);
    const x=new Float32Array(meter.fftSize);
    window.level=()=>{meter.getFloatTimeDomainData(x);return Math.max(...x)};
  });
  await p.mouse.click(6,6);
  const check=async(label,expected)=>{
    await p.waitForTimeout(250);
    await p.waitForFunction(expected=>expected?level()>.001:level()===0,expected,{timeout:7500});
    console.log(label,expected?"playing":"silent");
  };
  await check("menu",true);
  await p.evaluate(()=>sound.setScene("grid","drive"));
  await check("countdown",false);
  await p.evaluate(async()=>{await sound.detailReady;await sound.detail.field.warm("contact")});
  for(const win of [false,true]) {
    await p.evaluate(win=>{
      score.reset(); sound.setScene("drive");sound.setStill(false);
      sound.detail.field.loop("test","power",sound.ctx.currentTime,.1,1,0,sound.channels.exhaust);
      if (!sound.detail.field.loops.size) throw Error("Missing active engine before result");
      if (win) score.classify({result:{reason:"Finish",winner:0},seat:0});
      else score.finish(false);
      sound.setScene("results",score.outcome);
      if (sound.detail.field.loops.size) throw Error("Stale engine on classification");
      sound.update({tick:0,speed:0,wheels:Array.from({length:4},()=>({compression:.05}))},0,null,16,true);
    },win);
    await check(win?"race win":"time trial",true);
    assert.ok(await p.evaluate(()=>sound.ownSource.gain.value<.01));
    await p.evaluate(()=>sound.setScene("drive"));
    await check("restart",false);
    assert.ok(await p.evaluate(()=>sound.ownSource.gain.value>.5));
  }
  await p.evaluate(()=>sound.setScene("menu"));
  await check("menu return",true);
  await p.locator("#musicOn").uncheck();
  await check("option off",false);
  await p.evaluate(async()=>{await sound.ctx.suspend();sound._dozing=true});
  await p.locator("#musicOn").check();
  await check("option on after sleep",true);
  assert.deepEqual(failures,[]);
} finally {await browser.close();server.close()}
