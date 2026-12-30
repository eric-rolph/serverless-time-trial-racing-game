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
  a.ctx.decodeAudioData=vi.fn().mockResolvedValue({duration:9});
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
