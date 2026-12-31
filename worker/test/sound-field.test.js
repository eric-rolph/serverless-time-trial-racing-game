import {it,expect,vi} from "vitest";
import {Field} from "../public/js/sound-field.js";
import {cuts} from "../public/js/sound-cuts.js";
import {readFileSync} from "node:fs";

function rig() {
  const param = ()=>({setTargetAtTime(v) {this.value=v}});
  const node = ()=>({gain:param(),pan:param(),playbackRate:param(),start:vi.fn(),stop:vi.fn(),
    connect(n){return n},disconnect(){}});
  const ctx = {currentTime:1,createGain:node,createBufferSource:node,createStereoPanner:node};
  const a = {ctx,channels:{road:node(),exhaust:node()},tyreRadio:node(),impactBus:node(),crowdBus:node()};
  const f = new Field(a);
  return {a,f};
}

it("keeps edit boundaries guarded and each bank optional",()=>{
  const last = {};
  for (const [bank,start,n] of Object.values(cuts)) {
    expect(start-(last[bank]||0)).toBeGreaterThanOrEqual(1920);
    expect(n).toBeGreaterThan(4800);
    last[bank]=start+n;
  }
  const sizes=Object.keys(last).map(name=>readFileSync(new URL("../public/sound-controls/"+name+".mp3",import.meta.url)).length);
  expect(sizes.length).toBe(4);
  expect(Math.max(...sizes)).toBeLessThan(300000);
});

it("never replays a missed contact after decode, or requests it at light quality", async()=>{
  const {a,f}=rig();
  const duration=Math.max(...Object.values(cuts).filter(([bank])=>bank==="contact")
    .map(([,start,n])=>(start+n)/48000))+.04;
  a.ctx.decodeAudioData=vi.fn().mockResolvedValue({duration});
  const request=vi.fn().mockResolvedValue({ok:true,arrayBuffer:async()=>new ArrayBuffer(1)});
  vi.stubGlobal("fetch",request);
  try {
    a.quality=2;
    await f.warm("contact");
    expect(request).not.toHaveBeenCalled();
    a.quality=0;
    f.impact(.7,1,.4);
    await Promise.all([f.warm("contact"),f.warm("contact")]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(f.hits.size).toBe(0);
    a.ctx.currentTime=2;
    f.impact(.7,1,.4);
    f.impact(.7,2,.4);
    expect(f.hits.size).toBe(1);
    a.ctx.currentTime=3;
    f.impact(.95,5,.4);
    expect(f.hits.size).toBe(1);
    f.clear(3);
    expect(f.hits.size).toBe(0);
  } finally {vi.unstubAllGlobals()}
});

it("keeps the V6 order coupled to RPM and releases every loop on silence",()=>{
  const {a,f}=rig();
  f.buffers.contact={};
  a.revTarget=12000;
  f.motor(1,1,1,true,false,1);
  const v=f.loops.get("power");
  expect(v.src.playbackRate.value).toBeCloseTo(2);
  a.revTarget=6000;
  f.motor(2,1,.5,true,false,1);
  expect(v.src.playbackRate.value).toBeCloseTo(1);
  f.finish(2.05);
  expect(v.level.value).toBe(0);
  f.finish(2.3);
  expect(v.src.stop).toHaveBeenCalled();
  expect(f.loops.size).toBe(0);
});

it("preserves the side but changes the axle timbre and leaves unloaded contacts silent",()=>{
  const {f}=rig();
  f.buffers.contact={}; f.buffers.ground={};
  const x={material:"grass",load:1800,bite:.96,side:-.8,speed:40,slip:.85,temperature:84};
  f.contact(0,x,1,1,1,1);
  f.contact(2,{...x,rear:true},1,1,1,1);
  const l=f.loops.get(4), r=f.loops.get(6);
  expect(l.pan.value).toBe(-.8);
  expect(r.pan.value).toBe(l.pan.value);
  expect(r.src.playbackRate.value).toBeLessThan(.75*l.src.playbackRate.value);
  f.clear(2);
  f.contact(1,{...x,load:0},2,1,1,0);
  expect(f.loops.size).toBe(0);
});

it("ties a staggered audience response to a local event, yields to hush and clears on seek",()=>{
  const {a,f}=rig();
  f.buffers.stands={};
  const sky={stands:.95,standPan:.37};
  f.crowd(1,sky,false,true);
  expect(f.hits.size).toBe(0);
  a._crowdBurst=.91;
  f.crowd(2,sky,false,true);
  const group=[...f.hits];
  expect(group).toHaveLength(3);
  expect(new Set(group.map(x=>x.src.start.mock.calls[0][0])).size).toBe(3);
  a._crowdMood={hush:1};
  f.crowd(3,sky,false,true);
  expect(group.every(x=>x.level.value===0)).toBe(true);
  f.clear(3);
  expect(group.every(x=>x.src.stop.mock.calls.length===1)).toBe(true);
});

it("uses only one already decoded source under sustained audio load",()=>{
  const {a,f}=rig();
  a.quality=2;
  a.revTarget=9310;
  f.motor(1,.8,1,true,false,1);
  expect(f.loops.size).toBe(0);
  f.buffers.contact={};
  f.motor(2,.8,1,true,false,1);
  expect([...f.loops.keys()]).toEqual(["power"]);
  f.motor(3,0,1,true,false,1);
  f.clear(3);
  expect(f.loops.size).toBe(0);
  expect(f.hits.size).toBe(0);
});

it("leaves engine RPM in control of pitch while a passing tailpipe gains weight",()=>{
  const {a,f}=rig();
  f.buffers.contact={};
  a._lastRpm=9750;
  a.revTarget=11600;
  f.motor(1,1,1,false,true,.6);
  const v=f.loops.get("power");
  const before=v.level.value;
  a.revTarget=8350;
  f.motor(1.5,1,1,false,true,.6);
  expect(v.level.value).toBeGreaterThan(before);
  expect(v.src.playbackRate.value).toBeCloseTo(8350/6000);
  f.motor(2,1,1,true,false,1);
  const inside=v.level.value;
  a._lastRpm=8350;
  f.motor(3,1,1,true,false,1);
  expect(v.level.value).toBe(inside);
});

it("preserves one shift and one pressure release through a changing frame rate",()=>{
  const {a,f}=rig();
  f.buffers.contact={};
  a.channels.gears=a.channels.intake={};
  a.prevGear=2;
  a.revTarget=7000;
  f.motor(1,1,1,true,false,1,1/120);
  a.prevGear=3;
  f.motor(1.01,1,1,true,false,1,1/120);
  f.motor(1.04,1,1,true,false,1,1/30);
  f.motor(1.08,0,1,true,false,1,1/30);
  f.motor(1.11,0,1,true,false,1,1/30);
  expect([...f.hits].map(v=>v.name)).toEqual(["shift","vent"]);
  f.clear(1.14);
  f.motor(2,1,1,true,false,1);
  expect(f.hits.size).toBe(0);
});

it("loads the driveline after hard contact, with no recoil after a seek, rub or foam tap",()=>{
  const {a,f}=rig();
  f.buffers.contact={};
  a.revTarget=8400;
  f.motor(1,.8,1,true,false,1);
  const v=f.loops.get("power"), normal=v.level.value;
  f.impact(.9,5,0,19);
  f.impact(.9,1,0,.75);
  expect(f.unload(1.04)).toBe(0);
  f.impact(.9,1,0,19);
  expect(f.unload(1.04)).toBeGreaterThan(.5);
  f.motor(1.04,.8,1,true,false,1);
  expect(v.level.value).toBeLessThan(.77*normal);
  expect(v.src.playbackRate.value).toBeCloseTo(8400/6000);
  f.motor(1.55,.8,1,true,false,1);
  expect(v.level.value).toBeCloseTo(normal);
  expect(f.unload(1.55)).toBe(0);
  a.ctx.currentTime=2;
  f.impact(.96,2,0,20);
  f.clear(2.02);
  expect(f.unload(2.07)).toBe(0);
});

it("carries the prior charge into overrun at the same rate in simulation time",()=>{
  function lift(hz,rate) {
    const {a,f}=rig();
    f.buffers.contact={};
    a.channels.intake={};
    a.revTarget=9900*rate;
    f.motor(1,1,rate,true,false,1);
    const power=f.loops.get("power");
    const full=power.level.value;
    let early;
    for(let i=1;i<=hz*2/rate;i++) {
      f.motor(1+i/hz,0,rate,true,false,1,1/hz);
      if(i===hz*.2/rate) early=power.level.value;
    }
    expect(power.level.value).toBeGreaterThan(.23*full);
    expect(early).toBeGreaterThan(1.5*power.level.value);
    expect(early).toBeLessThan(full);
    f.clear(6);
    f.motor(7,0,rate,true,false,1);
    expect(f.charge).toBe(0);
    return early;
  }
  expect(lift(30,1)).toBeCloseTo(lift(120,.5),5);
});

it("only chirps at the lock edge and rearms that wheel after actual release",()=>{
  const {f}=rig();
  f.buffers.contact={};
  const x={material:"paint",load:1850,side:.8,speed:45,slip:2,lock:1,temperature:83};
  const hit=vi.spyOn(f,"hit");
  for(let frame=0;frame<120;frame++) f.contact(1,x,1+frame/60,1,1,1);
  expect(hit).toHaveBeenCalledTimes(1);
  expect(f.loops.has(13)).toBe(false);
  f.contact(1,{...x,lock:.25},3,1,1,1);
  f.contact(1,x,3.02,1,1,1);
  expect(hit).toHaveBeenCalledTimes(1);
  f.contact(1,x,3.04,1,1,0);
  f.contact(1,x,3.1,1,1,1);
  expect(hit).toHaveBeenCalledTimes(2);
  f.clear(3.2);
  expect(f.locked).toBe(0);
});

it("changes the abrasion level under spin without a repeating wide pitch sweep",()=>{
  const {f}=rig();
  f.buffers.contact={};
  const x={material:"paint",load:2030,side:-.8,speed:43,slip:2,rear:true,temperature:88};
  f.contact(2,{...x,spin:.45},1,1,1,1);
  const voice=f.loops.get(6),low=voice.src.playbackRate.value,gain=voice.level.value;
  f.contact(2,{...x,spin:1},1.25,1,1,1);
  // A saturated spin is brighter than partial traction. With a
  // steady pedal the pitch must settle, independent of elapsed time.
  const high=voice.src.playbackRate.value;
  expect(high/low).toBeGreaterThan(1.04);
  expect(high/low).toBeLessThan(1.17);
  f.contact(2,{...x,spin:1,phase:4.3},1.42,1,1,1);
  expect(voice.src.playbackRate.value).toBe(high);
  expect(voice.level.value).not.toEqual(gain);
  f.contact(3,{...x,spin:1,side:.8},1.25,1,1,1);
  expect(f.loops.get(7).src.playbackRate.value).not.toEqual(voice.src.playbackRate.value);
});
it("does not chirp retrospectively when the tyre recording decodes during lock",()=>{
  const {f}=rig();
  const x={material:"paint",load:1800,side:-.8,speed:42,slip:1.7,lock:.99};
  f.contact(0,x,1,1,1,1);
  f.buffers.contact={};
  f.contact(0,x,1.2,1,1,1);
  expect(f.hits.size).toBe(0);
  expect(f.loops.get(4)?.name).toBe("drag");
  f.contact(0,{...x,lock:0},1.4,1,1,1);
  f.contact(0,x,1.6,1,1,1);
  expect(f.hits.size).toBe(1);
});

it("preserves the impact, load and lock through optional voice shedding",()=>{
  const {a,f}=rig();
  f.buffers.contact={};
  const x={material:"paint",load:1800,side:-.8,speed:42,slip:1.7,lock:.99};
  a.prevGear=3;
  a.revTarget=8100;
  f.motor(1,.95,1,true,false,1);
  f.contact(0,x,1,1,1,1);
  f.impact(.85,2,.1,15);
  expect(f.hits.size).toBe(2);
  a.quality=2;
  f.silence(1.02);
  expect(f.hits.size+f.loops.size).toBe(0);
  expect(f.unload(1.05)).toBeGreaterThan(.5);
  a.prevGear=4;
  f.motor(1.05,.1,1,true,false,1);
  expect(f.charge).toBeGreaterThan(.7);
  f.lockEdge(0,.9,1);
  f.lockEdge(2,.9,1);
  a.quality=0;
  f.motor(1.1,.1,1,true,false,1);
  f.contact(0,x,1.1,1,1,1);
  f.contact(2,x,1.1,1,1,1);
  expect(f.hits.size).toBe(0);
  f.clear(1.12);
  expect(f.unload(1.13)+f.charge+f.locked).toBe(0);
});

it("keeps the case shiver audible with a warm wall bank and releases the shafts",()=>{
  const {a,f}=rig();
  f.buffers={contact:{},ground:{}};
  a.revTarget=6500;
  a.prevGear=3;
  f.motor(1,.8,1,true,false,1);
  const body=f.loops.get("block"), power=f.loops.get("power");
  const pitch=body.src.playbackRate.value;
  f.impact(18/22,2,-.46,18,.115);
  f.impact(18/22,2,-.46,18,.115);
  f.motor(1.1,.8,1,true,false,1);
  expect([...f.hits].map(v=>v.name)).toEqual(["crumple","rattle"]);
  const [wall,bodyHit]=[...f.hits];
  expect(bodyHit.src.start.mock.calls[0][0]).toBeCloseTo(1.094);
  expect(bodyHit.level.value).toBeGreaterThan(wall.level.value);
  expect(body.src.playbackRate.value).toBeLessThan(.96*pitch);
  expect(power.src.playbackRate.value).toBeCloseTo(6500/6000);
  f.motor(1.61,.8,1,true,false,1);
  expect(body.src.playbackRate.value).toBeCloseTo(pitch);
});

it("opens a torque gap and restores the steady combustion order after engagement",()=>{
  const {a,f}=rig();
  f.buffers.contact={};
  a.prevGear=3;
  a.revTarget=7300;
  f.motor(1,.96,1,true,false,1);
  const block=f.loops.get("block"), level=block.level.value;
  a.prevGear=4;
  f.motor(1.2,.96,1,true,false,1);
  expect(block.level.value).toBeLessThan(.4*level);
  f.motor(2.5,.96,1,true,false,1);
  expect(block.level.value).toBeCloseTo(level);
});

it("holds the same two contact recordings through corrections at the slip peak",()=>{
  const {f}=rig();
  f.buffers.contact={};
  const x={material:"paint",temperature:88,load:1900,side:-.8,speed:40,bite:.3};
  const step=(slip,t)=>f.contact(0,{...x,slip},t,1,1,1);
  const voice=()=>f.loops.get(4);
  step(.96,1);
  const quiet=voice();
  for (const s of [1.11,1.13,1.08,1.16]) step(s,1.1);
  expect(voice()).toBe(quiet);
  step(1.3,1.2);
  const drag=voice();
  expect(drag.name).toBe("drag");
  expect(quiet.src.stop).toHaveBeenCalledTimes(1);
  for (const s of [1.11,1.13,1.08,1.16]) step(s,1.3);
  expect(voice()).toBe(drag);
  step(.97,1.4);
  expect(voice().name).toBe("scrub");
  expect(drag.src.stop).toHaveBeenCalledTimes(1);
});

it("keeps a locked patch breaking away even with the axle stopped",()=>{
  const {f}=rig();
  f.buffers.contact={};
  const x={material:"paint",temperature:88,load:2200,side:.8,phase:0,speed:35,slip:3,lock:1};
  f.contact(1,{...x,pulse:-1},1,1,1,1);
  const v=f.loops.get(5), low=v.level.value, pitch=v.src.playbackRate.value;
  f.contact(1,{...x,pulse:1},1.1,1,1,1);
  expect(v.level.value).toBeGreaterThan(1.18*low);
  expect(v.level.value).toBeLessThan(1.6*low);
  expect(v.src.playbackRate.value).toBe(pitch);
  expect(f.hits.size).toBe(1);
});

it("keeps the lower order turning through the gap and allows a short intake release",()=>{
  const {a,f}=rig();
  f.buffers.contact={};
  a.channels.intake=a.channels.gears={};
  a.revTarget=9900;
  a.prevGear=3;
  f.motor(1,.95,1,true,false,1);
  const body=f.loops.get("block"),pipe=f.loops.get("power"),b=body.level.value,p=pipe.level.value;
  a.prevGear=4;
  f.motor(1.1,.95,1,true,false,1);
  expect(body.level.value/b).toBeGreaterThan(2*pipe.level.value/p);
  expect(body.level.value/b).toBeLessThan(.4);
  f.motor(2,0,1,true,false,1);
  expect([...f.hits].find(v=>v.name==="vent").level.value).toBe(0);
  f.motor(3.4,0,1,true,false,1,1.4);
  expect(body.level.value/b).toBeGreaterThan(.55);
  expect(body.src.playbackRate.value).toBeCloseTo(9900/10200);
});

it("spaces the secondary body response behind the synthetic wall without weakening shaft unloading",()=>{
  const strike=dry=>{
    const {f}=rig();
    f.buffers={contact:{},ground:{}};
    f.impact(.92,2,-.6,18,dry);
    const [hit,shiver]=[...f.hits];
    return {hit:hit.level.value,delay:shiver.src.start.mock.calls[0][0]-1,shock:f.unload(1.08)};
  };
  const bank=strike(.115),fallback=strike(1);
  expect(fallback.delay-bank.delay).toBeGreaterThan(.045);
  expect(fallback.hit).toBeLessThan(.24);
  expect(fallback.hit).toBeGreaterThan(bank.hit);
  expect(fallback.shock).toBe(bank.shock);
});

it.each([30,60,120])("hears one pressure release across a 160 ms lift at %i fps, but none on a slow roll-off",hz=>{
  function close(duration) {
    const {a,f}=rig();
    f.buffers.contact={};
    a.channels.intake={};
    a.revTarget=7160;
    const hit=vi.spyOn(f,"hit");
    f.motor(0,.91,1,true,false,1,1/hz);
    const body=f.loops.get("block"), full=body.level.value;
    for(let i=1;i<=Math.ceil((duration+.3)*hz);i++) {
      const t=i/hz;
      f.motor(t,.91*Math.max(0,1-t/duration),1,true,false,1,1/hz);
      expect(body.level.value).toBeLessThanOrEqual(1.04*full);
    }
    return hit.mock.calls.filter(([name])=>name==="vent").length;
  }
  expect(close(.16)).toBe(1);
  expect(close(2)).toBe(0);
});

it("sends just one short wash to the wet struck side and preserves the dry response",()=>{
  const {a,f}=rig();
  f.buffers={contact:{},ground:{},storm:{}};
  const hit=vi.spyOn(f,"hit");
  f.impact(.94,2,.61,17,.115);
  expect(hit.mock.calls.map(v=>v[0])).toEqual(["crumple","rattle"]);
  const dry=hit.mock.calls[1][2];
  a.ctx.currentTime=2;
  a._wet=.84;
  f.impact(.94,2,-.7,17,.115);
  f.impact(.94,2,-.7,17,.115);
  expect(hit.mock.calls.slice(2).map(v=>v[0])).toEqual(["crumple","rattle","sheet"]);
  expect(hit.mock.calls[3][2]).toBeGreaterThan(dry);
  const wash=hit.mock.calls[4];
  expect(wash[1]).toBeCloseTo(2.116);
  expect(wash[4]).toBe(-.7);
  expect(wash[5]).toBe(a.impactBus);
  const pending=[...f.hits].find(v=>v.name==="sheet");
  pending.level.cancelScheduledValues=vi.fn();
  f.clear(2.09);
  expect(pending.level.cancelScheduledValues).toHaveBeenCalledWith(2.09);
  expect(f.hits.size).toBe(0);
  delete f.buffers.storm;
  a.ctx.currentTime=3;
  f.impact(.94,1,.4,17);
  expect(hit.mock.calls.slice(5).map(v=>v[0])).toEqual(["crumple","rattle"]);
});

it("ducks only the wet synthetic crash and restores its original level on seek",()=>{
  const {a,f}=rig();
  const gain={value:.25,cancelScheduledValues:vi.fn(),setTargetAtTime:vi.fn(),setValueAtTime:vi.fn()};
  a.crashOwn={gain};
  a._wet=1;
  f.impact(.95,2,.1,18,.115);
  expect(gain.setTargetAtTime).not.toHaveBeenCalled();
  a.ctx.currentTime=2;
  f.impact(.95,2,.1,18);
  const [dip,returnToBase]=gain.setTargetAtTime.mock.calls;
  expect(dip[0]).toBeGreaterThan(0);
  expect(dip[0]).toBeLessThan(.15);
  expect(returnToBase).toEqual([.25,2.18,.11]);
  f.clear(2.11);
  expect(gain.cancelScheduledValues).toHaveBeenLastCalledWith(2.11);
  expect(gain.setValueAtTime).toHaveBeenCalledWith(.25,2.11);
  expect(f.wash).toBe(0);
});

it("lets a returning driven tyre settle below the same slip on the way out",()=>{
  const {f}=rig();
  f.buffers.contact={};
  const x={material:"paint",load:2030,side:-.8,speed:37,slip:1.35,rear:true,temperature:80,
    spin:.15,bite:.62};
  f.contact(2,x,1,1,1,1);
  const voice=f.loops.get(6),onset=voice.level.value;
  f.contact(2,{...x,unwind:1},1.5,1,1,1);
  expect(f.loops.get(6)).toBe(voice);
  expect(voice.level.value).toBeLessThan(onset*.6);
  expect(voice.level.value).toBeGreaterThan(0);
});

it("retains case vibration through a shift without starting it when stalled",()=>{
  const {a,f}=rig();
  f.buffers.contact={};
  a.revTarget=6550;
  a.prevGear=3;
  a._stall=.5;
  f.motor(1,.9,1,true,false,1);
  expect(f.loops.has("case")).toBe(false);
  a._stall=0;
  f.motor(1.3,.9,1,true,false,1);
  const v=f.loops.get("case"), full=v.level.value;
  a.prevGear=4;
  f.motor(1.4,.9,1,true,false,1);
  expect(v.level.value).toBeLessThan(full);
  expect(v.level.value).toBeGreaterThan(.6*full);
  expect(f.loops.has("rest")).toBe(false);
  f.motor(2,.9,1,false,false,1);
  f.finish(2);
  expect(f.loops.has("case")).toBe(false);
});

it("keeps more case vibration across a loaded tall-pair cut, without leaking it across a seek",()=>{
  const ratio = (gear,seek=false) => {
    const {a,f}=rig();
    f.buffers.contact={};
    a.channels.gears={};
    a.prevGear=gear;
    a.revTarget=6800;
    f.motor(1,.97,1,true,false,1);
    const full=f.loops.get("block").level.value;
    a._cutting=true;
    f.motor(1.02,.97,1,true,false,1);
    const cut=f.loops.get("block").level.value;
    if (seek) {
      f.clear(1.04);
      a._cutting=false;
      f.motor(1.05,.97,1,true,false,1);
    }
    a._cutting=false;
    a.prevGear++;
    f.motor(1.08,.97,1,true,false,1);
    return [cut/full, f.loops.get("block").level.value/full];
  };
  const low=ratio(1), high=ratio(4);
  expect(high[0]).toBeGreaterThan(2*low[0]);
  expect(high[1]).toBeGreaterThan(2*low[1]);
  expect(ratio(4,true)[1]).toBeCloseTo(low[1]);
});

it("keeps the idle and firing orders in the cockpit at a rolling stop and respects a stall",()=>{
  const {a,f}=rig();
  f.buffers.contact={};
  a.revTarget=1080;
  a._prevSpeed=9;
  f.motor(1,0,1,true,false,1);
  const order=f.loops.get("power"), moving=order.level.value;
  expect(order.src.playbackRate.value).toBeCloseTo(.18);
  expect([...f.loops.keys()]).toEqual(["rest","power"]);
  const rest=f.loops.get("rest");
  expect(rest.src.playbackRate.value).toBeCloseTo(1080/760);
  a.revTarget=900;
  a._prevSpeed=0;
  f.motor(1.4,0,1,true,false,1);
  expect(order.src.playbackRate.value).toBeCloseTo(.15);
  expect(rest.src.playbackRate.value).toBeCloseTo(900/760);
  expect(rest.level.value).toBeGreaterThan(order.level.value);
  expect(order.level.value).toBeGreaterThan(0);
  expect(order.level.value).toBeLessThan(moving);
  a._stall=.4;
  f.motor(1.8,0,1,true,false,1);
  f.finish(1.8);
  expect(f.loops.size).toBe(0);
  a._stall=0;
  f.motor(2,0,1,false,true,1);
  expect(f.loops.size).toBe(0);
});

it("moves delayed spray toward the wet contact even as the car comes to a stop",()=>{
  const {a,f}=rig(),sky={rain:.7,water:1};
  f.buffers.storm={};
  a._wet=1;
  f.rain(1,sky,.5,1,1);
  const glass=f.loops.get("glass"),level=glass.level.value;
  f.impact(.96,2,.8,19,.115);
  f.rain(1.05,sky,.5,1,1);
  expect(glass.pan.value).toBe(-.24);
  f.rain(1.4,sky,0,1,1);
  expect(glass.pan.value).toBeGreaterThan(.65);
  expect(glass.level.value).toBeGreaterThan(1.5*level);
  f.rain(2.6,sky,0,1,1);
  expect(glass.pan.value).toBe(-.24);
  a.ctx.currentTime=3;
  f.impact(.96,2,.8,19,.115,.1);
  f.rain(3.4,sky,0,1,1);
  expect(glass.pan.value).toBeLessThan(0);
  f.clear(3.41);
  f.rain(3.5,sky,.5,1,1);
  expect(f.loops.get("glass").pan.value).toBe(-.24);
});

it("sounds the case only once when the shift recording is already playing",()=>{
  const {a,f}=rig();
  f.buffers.contact={};
  a.channels.gears={};
  a.events={after:new Map([["shiftup",1.08]])};
  a.prevGear=2;
  a.revTarget=7000;
  f.motor(1,1,1,true,false,1);
  a.prevGear=3;
  f.motor(1.02,1,1,true,false,1);
  expect(f.hits.size).toBe(0);
  a.prevGear=4;
  f.motor(1.82,1,1,true,false,1);
  expect([...f.hits].map(v=>v.name)).toEqual(["shift"]);
});

it("reconnects a smaller measured ratio change sooner, even on the same gear pair",()=>{
  function recovery(rpm){
    const {a,f}=rig();
    a.channels.gears={};
    f.buffers.contact={};
    a.prevGear=2;
    a.revTarget=7000;
    f.motor(1,1,1,true,false,1);
    a._cutting=true;
    a.revTarget=6400;
    f.motor(1.02,1,1,true,false,1);
    a._cutting=false;
    a.revTarget=rpm;
    a.prevGear=3;
    f.motor(1.08,1,1,true,false,1);
    f.motor(1.13,1,1,true,false,1);
    // Compare to the steady note at this rpm, which has its own level.
    const at50ms=f.loops.get("power").level.value;
    f.motor(2.5,1,1,true,false,1);
    return at50ms/f.loops.get("power").level.value;
  }
  expect(recovery(6200)).toBeGreaterThan(1.17*recovery(5100));
});

it("lets suspension travel excite the loaded side without altering case pitch",()=>{
  const {a,f}=rig();
  f.buffers.contact={};
  a.revTarget=5600;
  a._prevSpeed=33;
  a._cornerDComps=[0,0,0,0];
  f.motor(1,.9,1,true,false,1);
  const v=f.loops.get("case"), steady=v.level.value, rate=v.src.playbackRate.value;
  a._cornerDComps[0]=-.32;
  f.motor(1.1,.9,1,true,false,1);
  expect(v.pan.value).toBeLessThan(-.4);
  expect(v.level.value).toBeGreaterThan(steady*1.5);
  a._cornerDComps=[0,0,0,.32];
  f.motor(1.2,.9,1,true,false,1);
  expect(v.pan.value).toBeGreaterThan(.2);
  expect(v.src.playbackRate.value).toBe(rate);
  a._prevSpeed=0;
  f.motor(1.3,.9,1,true,false,1);
  const stopped=v.level.value;
  expect(stopped).toBeLessThan(steady);
  a._cornerDComps.fill(0);
  f.motor(1.4,.9,1,true,false,1);
  expect(v.level.value).toBeCloseTo(stopped);
});

it("carries rotation through the first loaded cut and discards its history on a seek",()=>{
  const {a,f}=rig();
  a.channels.gears={};
  f.buffers.contact={};
  a._prevSpeed=27;
  a.prevGear=1;
  a.revTarget=6950;
  f.motor(1,1,1,true,false,1);
  const body=f.loops.get("block"), power=f.loops.get("power");
  const edge=f.loops.get("rasp");
  const level=body.level.value, pipe=power.level.value, high=edge.level.value;
  a._cutting=true;
  a.revTarget=6600;
  f.motor(1.015,1,1,true,false,1);
  a.revTarget=5522;
  f.motor(1.065,1,1,true,false,1);
  expect(f.beforeCut).toBe(6950);
  expect(body.level.value).toBeGreaterThan(.55*level);
  expect(edge.level.value/high).toBeLessThan(.5*body.level.value/level);
  expect(power.level.value).toBeLessThan(.8*pipe);
  expect(power.level.value).toBeGreaterThan(.36*pipe);
  f.clear(1.07);
  expect(f.beforeCut).toBeNull();
  expect(f.loops.size).toBe(0);
});

it("keeps idle mount vibration distinct from the pipe and frees it on pull-away",()=>{
  const {a,f}=rig();
  f.buffers.contact={};
  a.channels.gears={};
  a.revTarget=900;
  a._prevSpeed=0;
  f.motor(1,0,1,true,false,1);
  const v=f.loops.get("mount"), rest=f.loops.get("rest");
  expect(v.pan.value).toBeGreaterThan(0);
  expect(v.level.value/rest.level.value).toBeCloseTo(.327,2);
  expect(v.src.playbackRate.value).toBeCloseTo(1);
  a.revTarget=225;
  f.motor(1.15,0,.25,true,false,1);
  expect(v.src.playbackRate.value).toBeCloseTo(.25);
  a._prevSpeed=10;
  a.revTarget=2200;
  f.motor(1.5,.55,1,true,false,1);
  f.finish(1.5);
  expect(f.loops.has("mount")).toBe(false);
  expect(v.src.stop).toHaveBeenCalled();
});

it("lets the air column lose pressure gradually after a hard lift, without a second throttle event",()=>{
  const {a,f}=rig();
  a.channels.intake={};
  a._prevSpeed=54;
  a.prevGear=5;
  a.revTarget=6300;
  f.buffers.contact={};
  f.motor(1,1,1,true,false,1);
  const rasp=f.loops.get("rasp"), target=vi.spyOn(rasp.level,"setTargetAtTime");
  f.motor(1.02,0,1,true,false,1,.02);
  expect(target.mock.calls.at(-1)[2]).toBeGreaterThan(.09);
  const early=rasp.level.value;
  f.motor(2.52,0,1,true,false,1,1.5);
  expect(target.mock.calls.at(-1)[2]).toBeLessThan(.04);
  expect(rasp.level.value).toBeLessThan(.5*early);
  expect(rasp.src.playbackRate.value).toBeCloseTo(6300/6000);
  expect([...f.hits].map(v=>v.name)).toEqual(["vent"]);
});

it("keeps the same case source at the driver on a moving lift, then lets the shafts settle",()=>{
  const {a,f}=rig();
  a.channels.gears={};
  a._prevSpeed=52;
  a.prevGear=4;
  a.revTarget=6150;
  f.buffers.contact={};
  f.motor(1,1,1,true,false,1);
  const v=f.loops.get("case"),before=v.level.value;
  f.motor(1.02,0,1,true,false,1,.02);
  expect(f.loops.get("case")).toBe(v);
  expect(v.level.value).toBeGreaterThan(before);
  f.motor(1.62,0,1,true,false,1,.6);
  expect(v.level.value).toBeGreaterThan(before);
  a._prevSpeed=0;
  f.motor(2,0,1,true,false,1,.38);
  expect(v.level.value).toBeLessThan(before);
});

it("lets the crank order lead the lower body response just after a cockpit lift",()=>{
  const {a,f}=rig();
  a.channels.intake=a.channels.gears={};
  a._prevSpeed=55;
  a.prevGear=5;
  a.revTarget=6300;
  f.buffers.contact={};
  f.motor(1,1,1,true,false,1);
  const block=f.loops.get("block"), pipe=f.loops.get("power");
  const body=block.level.value, firing=pipe.level.value;
  f.motor(1.02,0,1,true,false,1,.02);
  expect(block.level.value/body).toBeLessThan(.6);
  expect(pipe.level.value/firing).toBeGreaterThan(.78);
  expect(pipe.src.playbackRate.value).toBeCloseTo(1.05);
});

it("leaves distinct upper-gear recoveries at full pedal on the practice ratios",()=>{
  function after(gear,before,rpm){
    const {a,f}=rig();
    a.channels.gears={};
    f.buffers.contact={};
    a._prevSpeed=45;
    a.prevGear=gear;
    a.revTarget=before;
    f.motor(1,1,1,true,false,1);
    a._cutting=true;
    f.motor(1.02,1,1,true,false,1);
    a._cutting=false;
    a.prevGear++;
    a.revTarget=rpm;
    f.motor(1.08,1,1,true,false,1);
    f.motor(1.13,1,1,true,false,1);
    const edge=f.loops.get("rasp").level.value;
    f.motor(2.5,1,1,true,false,1);
    return edge/f.loops.get("rasp").level.value;
  }
  const ratios=[[6945,5432],[6952,5660],[6951,5796],[6926,6106]];
  const lift=ratios.map(([start,end],i)=>after(i+1,start,end));
  for(let i=1;i<4;i++) expect(lift[i]).toBeGreaterThan(lift[i-1]+.025);
});

it("keeps upper mechanical detail as exhaust pressure drops under engine braking",()=>{
  const {a,f}=rig();
  a.ctx.createBiquadFilter=()=>({
    connect:n=>n, Q:{}, frequency:{setTargetAtTime(v){this.value=v;}},
  });
  a.channels.intake={};
  a.prevGear=5;
  a._prevSpeed=52;
  a.revTarget=6100;
  f.buffers.contact={};
  f.motor(1,1,1,true,false,1);
  const v=f.loops.get("rasp"),full=v.level.value;
  f.motor(1.04,0,1,true,false,1,.04);
  f.motor(1.6,0,1,true,false,1,.56);
  expect(v.tone.value).toBeGreaterThan(2200);
  expect(v.level.value).toBeLessThan(full);
  expect(f.loops.get("rasp")).toBe(v);
  a.revTarget=3100;
  f.motor(2.2,0,1,true,false,1,.6);
  expect(v.tone.value).toBeLessThan(1500);
});

it("keeps clean rolling contact across a torque cut and scales it with wheel load",()=>{
  const {a,f}=rig();
  f.buffers.ground={};
  f.wait.ground=true;
  const tyre={speed:60,load:1900,material:"freshAsphalt",side:-.75,slip:0};
  f.contact(0,tyre,1,1,1,false);
  const voice=f.loops.get(0), full=voice.level._field;
  expect(full).toBeGreaterThan(0);
  // Compare against uncut rolling on the same patch.
  a._cutting=true;
  f.contact(0,tyre,1,1,1,false);
  expect(f.loops.get(0)).toBe(voice);
  expect(voice.level._field).toBe(full);
  tyre.load=950;
  f.contact(0,tyre,1,1,1,false);
  expect(voice.level._field).toBeCloseTo(full/2,5);
  expect(voice.src.start).toHaveBeenCalledTimes(1);
});

it("moves a road patch once per frame, even at half replay speed, and forgets it on a seek",()=>{
  const {f}=rig();
  f.texture(0,1,40,1);
  const l=f.texture(0,1.1,40,1);
  expect(f.texture(1,1.1,40,1)).not.toBeCloseTo(l,3);
  expect(f.distance).toBeCloseTo(4);
  f.texture(1,1.2,40,.5);
  expect(f.distance).toBeCloseTo(6);
  f.texture(0,4,40,1);
  expect(f.distance).toBeCloseTo(6);
  f.clear(4);
  expect(f.distance).toBe(0);
  expect(f.roadAt).toBeNull();
});

it("remembers a recent stationary blip but clears its influence on reset",()=>{
  const {a,f}=rig();
  f.buffers.contact={};
  a.channels.gears={};
  a.revTarget=1400;
  a._prevSpeed=0;
  for (let i=0;i<12;i++) f.motor(1+i/60,.24,1,true,false,1);
  const warm=f.heat;
  expect(warm).toBeGreaterThan(.4);
  for (let i=0;i<108;i++) f.motor(1.2+i/60,0,1,true,false,1);
  expect(f.heat).toBeLessThan(warm);
  expect(f.heat).toBeGreaterThan(.1);
  f.clear(3);
  expect(f.heat).toBe(0);
});

it("shapes repeated stationary releases from the pressure before each tap",()=>{
  const {a,f}=rig();
  a.channels.gears={};
  a._prevSpeed=0;
  f.buffers.contact={};
  let t=0;
  const tick=(rpm,gas)=>{
    a.revTarget=rpm;
    f.motor(t+=1/60,gas,1,true,false,1);
    f.finish(t);
  };
  const tap=()=>{
    for(let k=0;k<12;k++) tick(900+100*k,.24);
    const level=f.loops.get("rest").level._field;
    tick(2050,0);
    for(let k=0;k<6;k++) tick(1650,0);
    return [level,f.blipTail];
  };
  const first=tap(), source=f.loops.get("rest").src;
  for(let i=0;i<101;i++) tick(900,0);
  const second=tap();
  expect(first[0]).toBeGreaterThan(second[0]*1.25);
  expect(second[1]).toBeGreaterThan(first[1]*2);
  expect(f.loops.get("rest").src).toBe(source);
  a._prevSpeed=20;
  tick(5000,1);
  expect(f.blipPeak+f.blipTail+f.heat).toBe(0);
  a._prevSpeed=0;
  tap();
  f.clear(t);
  expect(f.blipPeak+f.blipTail+f.blipHeat+f.heat).toBe(0);
});

it("never rings the mount when the pedal moves without a crank response",()=>{
  const {f}=rig();
  for(let i=0;i<30;i++) f.stationary(i<12 ? .24 : 0,900,1/60);
  expect(f.blipTail+f.blipPeak).toBe(0);
});

it("keeps the rolling bed continuous and repeatable across asphalt seams",()=>{
  const {f}=rig();
  const at=(d,c)=>{
    f.distance=d;
    return f.texture(c,1,60,1);
  };
  for(const c of [0,1]){
    const samples=new Set();
    for(let k=1;k<35;k++){
      const seam=(k-.47*c)*13;
      const a=at(seam-1e-5,c), b=at(seam+1e-5,c);
      expect(a).toBeCloseTo(b,8);
      expect(b).toBeGreaterThanOrEqual(.61);
      expect(b).toBeLessThanOrEqual(1.39);
      expect(at(seam-1e-5,c)).toBe(a);
      samples.add(a);
    }
    expect(samples.size).toBe(34);
  }
});

it("keeps a warm stationary release below the first tap without retriggering the mount",()=>{
  const {a,f}=rig();
  a.channels.gears={};
  a._prevSpeed=0;
  f.buffers.contact={};
  for (const rate of [1,.25]) {
    const dt=1/60;
    f.clear(0);
    let peak=0, source, steady;
    for(let i=0;i<300;i++){
      const age=(i%120)-20;
      const up=age>=0 && age<12;
      a.revTarget=rate*(900+1150*Math.min(1,Math.max(0,age/12))*Math.exp(-Math.max(0,age-12)/10));
      const time=i*dt/rate;
      f.motor(time,up ? .24 : 0,rate,true,false,1,dt/rate);
      f.finish(time);
      const mount=f.loops.get("mount");
      source ??= mount.src;
      steady ??= mount.level._field;
      expect(mount.src).toBe(source);
      if(age>=12) peak=Math.max(peak,mount.level._field/steady);
    }
    expect(peak).toBeGreaterThan(.97);
    expect(peak).toBeLessThan(1.24);
  }
});
