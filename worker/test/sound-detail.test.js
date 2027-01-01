import { describe, it, expect, vi } from "vitest";
import {FieldVoice} from "../public/js/field-sound.js";
import { surface, materials, Detail } from "../public/js/sound-detail.js";
import { MATERIAL_ID } from "../public/js/surface-map.js";

const input = {speed:33, load:2500, slip:.15, side:-1, wetness:0};

function tapRig() {
  const sources = [], filters = [];
  const param = () => ({
    setTargetAtTime(){}, setValueAtTime(){}, cancelScheduledValues(){}, cancelAndHoldAtTime(){},
    linearRampToValueAtTime:vi.fn(), exponentialRampToValueAtTime(){},
  });
  const node = () => ({
    connect(dest){ this.dest=dest; return dest; },
    disconnect(){ this.dest=null; },
  });
  const ctx = {
    currentTime:0, createGain:()=>({...node(),gain:param()}),
    createStereoPanner:()=>({...node(),pan:param()}),
    createBiquadFilter(){
      const f = {...node(),Q:param(),frequency:param()};
      filters.push(f);
      return f;
    },
    createBufferSource(){
      const src={...node(),playbackRate:param(),start(){},stop(){}};
      sources.push(src);
      return src;
    },
  };
  const a = {ctx, roadStereo:[{pan:-1},{pan:1}], channels:{road:{}}, noiseBuf:{duration:2}, burst:vi.fn(), knock:vi.fn()};
  return {d:new Detail(a), a, sources, filters};
}

describe("wheel materials", () => {
  it("maintains 20 distinct spectra and three legacy aliases", () => {
    const timbres = materials.map(material => surface({...input,material}));
    expect(new Set(timbres.map(x => [x.body,x.grit].join("/"))).size).toBe(20);
    for (const [i,id] of ["freshAsphalt","rumbleKerb","grass"].entries()) {
      expect(surface({...input,material:i}).material).toBe(id);
    }
    for (const x of timbres) {
      expect(x.pan).toBe(-1);
      expect(surface({...input,material:x.material,load:0}).level).toBe(0);
      expect(surface({...input,material:x.material,speed:0}).level).toBe(0);
      expect(surface({...input,material:x.material,wetness:1}).high).toBeLessThan(x.high);
    }
  });
  it("overrides conflicting geometry on just the loaded wheel", () => {
    const g = {off:[],grit:[],paving:[],kerb:[]}, a = {surfaces:g,_kerbHit:[]};
    const d = new Detail(a);
    for(const [c,i] of [[0,1],[1,0]]) d.map(c,i,{}, {materials:["kerb","gravel"]},null,true,.8);
    expect(g.grit).toEqual([1,0]);
    expect(a._kerbHit).toEqual([0,.8]);
    d.map(1,0,{surfaceMaterial:"paint"},null,null,true,.9);
    expect(a._kerbHit[1]).toBe(0);
  });
  it("lets quiet asphalt settle after the last audible stone", () => {
    const {a,d} = tapRig(), w = d.wheels[0];
    w.road = {bands:[{q:{setTargetAtTime(){}}}], play(){}, quiet(){}};
    const frame=(i,material)=>{
      a.ctx.currentTime=i/10;
      d.wheel(0,{...input,material},i/10,.1,1,1);
    };
    frame(0,"gravel");
    for(let i=1;i<=22;i++) frame(i,"freshAsphalt");
    expect(w.carried).toBeCloseTo(Math.exp(-2.2*(.76+input.speed*.018)),6);
    expect(w.carried).toBeGreaterThan(.045);
    frame(23,"freshAsphalt");
    expect(w.carried).toBe(0);
    frame(24,"gravel");
    expect(w.carried).toBe(1);
    expect(w.next).toBeGreaterThan(2.4);
  });
  it("sheds stones on return and clears them on a seek", () => {
    const d = new Detail({ctx:{currentTime:0},roadStereo:[{},{}],burst(){}});
    const w = d.wheels[0];
    w.road = {bands:[{q:{setTargetAtTime(){}}}], play(){}, quiet(){}};
    d.wheel(0,{...input,material:"gravel"},0,.1,1,1);
    expect(w.carried).toBe(1);
    d.wheel(0,{...input,material:"road"},.1,.1,1,1);
    expect(w.carried).toBeGreaterThan(0);
    expect(w.carried).toBeLessThan(1);
    d.clear();
    expect(w.carried).toBe(0);
  });
  it("separates the recorded gravel showers without retriggering or moving the entry hit",()=>{
    const {a,d}=tapRig();
    const wheels=Array.from({length:4},()=>({last:"gravel",loaded:true,travel:1,edge:"gravel",next:.14}));
    a.surfaces={wheels};
    const drive=(c,t,load=input.load)=>d.wheel(c,{...input,material:"gravel",load},t,1/60,1,1);
    for(let c=0;c<4;c++) drive(c,0);
    const distances=wheels.map(x=>x.travel);
    expect(new Set(distances).size).toBe(4);
    expect(distances[0]).toBe(1);
    for(let c=0;c<4;c++) {
      drive(c,.02);
      drive(c,.04,0);
      drive(c,.06);
      expect(wheels[c]).toMatchObject({travel:distances[c],edge:"gravel",next:.14});
    }
  });
  it("spreads gravel pickups, reuses both road channels and clears delayed rebounds",()=>{
    const {d,a,sources,filters}=tapRig();
    const step=(t,material)=>{
      a.ctx.currentTime=t;
      for(let c=0;c<4;c++) d.wheel(c,{...input,material},t,1/60,1,1);
    };
    step(0,"gravel");
    expect(d.wheels.filter(w=>w.road.taps)).toHaveLength(1);
    for(let f=1;f<120;f++) step(f/60, f<90 ? "gravel" : "road");
    expect(sources).toHaveLength(4);
    expect(a.burst).not.toHaveBeenCalled();
    expect(a.knock).toHaveBeenCalled();
    const taps=d.wheels.flatMap(({road},c)=>{
      const [strike,body,bounce]=road.taps;
      expect(strike.gate.gain.linearRampToValueAtTime.mock.calls.length).toBeGreaterThan(5);
      expect(body.filter.dest).toBe(a.roadStereo[c%2]);
      expect(!!bounce).toBe(c>=2);
      return road.taps;
    });
    expect(filters).toHaveLength(8+taps.length);
    d.clear();
    expect(taps.every(v=>!v.filter.dest && !v.gate.dest)).toBe(true);
    d.wheel(3,{...input,material:"gravel"},0,1/60,1,1);
    expect(d.wheels[3].road.taps[0].filter.dest).toBe(a.roadStereo[1]);
    for(let f=1;f<180;f++) step(f/60,"road");
    expect(d.wheels[3].road.taps).toBeNull();
  });
});

import {tread} from "../public/js/sound-detail.js";
it("separates temperature, damage and slip without inventing a lock", () => {
  const tyre = {...input, slip:.6, temperature:90};
  const rolling = tread(tyre);
  expect(rolling.level).toBeGreaterThan(0);
  expect(rolling.tear).toBe(0);
  expect(tread({...tyre,temperature:32}).grit).toBeGreaterThan(rolling.grit);
  expect(tread({...tyre,temperature:135}).grit).toBeLessThan(rolling.grit);
  expect(tread({...tyre,wear:.8}).level).toBeGreaterThan(rolling.level);
  expect(tread({...tyre,graining:1}).body).toBeGreaterThan(rolling.body);
  expect(tread({...tyre,blistering:1}).body).toBeLessThan(rolling.body);
  expect(tread({...tyre,rear:true}).grit).toBeLessThan(rolling.grit);
  expect(tread({...tyre,lock:1}).grit).toBeLessThan(tread({...tyre,spin:1}).grit);
  expect(tread({...tyre,lock:1,load:0}).level).toBe(0);
  expect(tread({...tyre,slip:.1}).level).toBe(0);
});

import {weather} from "../public/js/sound-detail.js";
it("shares a single light rain bed with stereo droplets and the floor",()=>{
  const {a,d,filters,sources}=tapRig();
  a.quality=2;
  for(let f=0;f<120;f++){
    a.ctx.currentTime=f/60;
    d.sky.frame({rain:.9,waterDepth:.6},30,1/60,1,true,false,1);
  }
  expect(sources).toHaveLength(1);
  expect(filters).toHaveLength(7);
  const taps=d.sky.layers[0].taps;
  expect(taps.map(v=>v.filter.dest)).toEqual([...a.roadStereo,...a.roadStereo,a.channels.road]);
  expect(a.burst).not.toHaveBeenCalled();
  d.clear();
  expect(taps.every(v=>!v.filter.dest && !v.gate.dest)).toBe(true);
  d.sky.frame({waterDepth:.6},30,1/60,1,true,false,1);
  expect(a.burst).toHaveBeenCalledTimes(1);
});
it("keeps drying roads independent of rain, turns wind, delays one roll per flash", () => {
  expect([0,.1,.4,.7,1].map(rain=>weather({rain}).stage)).toEqual(["dry","drizzle","steady","heavy","cloudburst"]);
  expect(weather({rain:0,waterDepth:.7}).water).toBe(.7);
  expect(weather({direction:-Math.PI/2}).pan).toBe(-1);
  const hits = [], a = {ctx:{currentTime:0},channels:{road:{}},burst:(hz)=>hits.push(hz)};
  const d = new Detail(a), frame = () => d.sky.frame({flash:5,stormDistance:686},0,.125,1,false,false,1);
  for(let i=0;i<16;i++) frame();
  expect(hits).toEqual([]);
  for(let i=0;i<20;i++) frame();
  expect(hits).toEqual([182,83,117,70]);
  d.clear();
  frame();
  d.clear();
  expect(d.sky.pending).toEqual([]);
});

import { Cockpit, controls } from "../public/js/sound-detail.js";
it("plays one detent per edge, never a stale click on TV", () => {
  const hits = [];
  const a = {ctx:{currentTime:0},channels:{gears:{}},_lastCam:"cockpit",audible:true,burst:f=>hits.push(f)};
  const w = new Cockpit(a);
  for (const kind of controls) {
    a.ctx.currentTime++;
    w.update({}, {control:{kind,id:kind}});
    a.ctx.currentTime++;
    w.update({}, {control:{kind,id:kind}});
  }
  expect(new Set(hits).size).toBe(11);
  expect(hits.length).toBe(11);
  a._lastCam = "tv";
  expect(w.play("paddle")).toBe(false);
  a._lastCam = "helmet";
  a.still = true;
  expect(w.play("rotary")).toBe(false);
});

it("covers the entire SYSTEMS physics table including four kerb shapes",()=>{
  const names=["asphalt","asphalt-new","asphalt-coarse","asphalt-polished","concrete","paint",
    "kerb-flat","kerb-ramped","kerb-rumble","kerb-sausage","turf","run-off","run-off-abrasive",
    "grass","gravel","sand","dirt","grass-grid","cobbles","metal"];
  const rows=names.map(material=>surface({...input,material}));
  expect(rows.map(x=>x.material).sort()).toEqual([...materials].sort());
  expect(new Set(rows.map(x=>[x.body,x.grit,x.level,x.hz].join("/"))).size).toBe(names.length);
  for (const shape of ["flat","ramped","rumble","sausage"])
    expect(surface({...input,material:"kerb",kerb:shape})).toEqual(surface({...input,material:"kerb-"+shape}));
  expect(rows.at(-2)).toMatchObject({hz:275,stepMm:6});
  expect(rows.at(-1)).toMatchObject({hz:0,stepMm:4});
  const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
  try {
    for (let n=0;n<3;n++) expect(surface({...input,material:"new-unknown"})).toEqual(rows[0]);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {warn.mockRestore()}
});
it("strikes just the leading edge of a metal plate and accepts the weather vector",()=>{
  const hits=[];
  const d=new Detail({ctx:{currentTime:0},roadStereo:[{},{}],knock:(hz,level)=>hits.push(level),burst(){}});
  d.wheels[0].road={bands:[{q:{setTargetAtTime(){}}}],play(){},quiet(){}};
  ["metal","metal","road","metal"].forEach((material,i)=>d.wheel(0,{...input,material,stepMm:i?5:3},i/60,1/60,1,1));
  expect(hits).toHaveLength(2);
  expect(hits[1]/hits[0]).toBeCloseTo(5/3);
  expect(weather({wind:{right:-9,forward:12},lightningDistance:343})).toMatchObject({wind:.5,pan:-.6,delay:1});
});

it("only runs motion loops during demand and releases them on seek",()=>{
  const starts=[],stops=[];
  const param=()=>({value:0,setTargetAtTime(v){this.value=v}});
  const node=()=>({connect(n){return n},disconnect(){},gain:param(),pan:param(),frequency:param()});
  const d=new Detail({ctx:{currentTime:0,createBufferSource:()=>({...node(),playbackRate:param(),
    start(t,offset){starts.push(offset)},stop(t){stops.push(t)}}),createGain:node,
    createBiquadFilter:node,createStereoPanner:node}});
  const layer=(t,level)=>d.motion.layer("coast",0,t,level,1,0,node());
  layer(0,1);
  expect(starts).toHaveLength(0);
  d.motion.buffer={};
  layer(0,.4);layer(.12,.6);layer(.21,0);
  expect(starts).toHaveLength(1);
  expect(stops).toHaveLength(0);
  layer(.4,0);
  expect(stops).toHaveLength(1);
  layer(.75,.4);d.clear();
  expect(stops).toHaveLength(2);
  expect(d.motion.voices.size).toBe(0);
});

it("keeps a wheel event and independent materials when the game sheds optional layers",()=>{
  const hits=[];
  const a={ctx:{currentTime:1,createStereoPanner(){}},quality:2,noiseBuf:{},
    channels:{gears:{}},surfaces:{kerb:[],off:[0,0,0,0],grit:[],paving:[]},
    _kerbHit:[],_lastCam:"cockpit",audible:true,_cornerLoads:[1,1,1,1],
    _cornerSlips:[0,0,0,0],_cornerLocks:[],_cornerPreLocks:[],_cornerTemps:[],_cornerBite:[],
    burst:hz=>hits.push(hz)};
  const d=new Detail(a), extras={control:{id:2,kind:"button"},materials:["paint","asphalt","sand","grass"]};
  for (let i=0;i<4;i++) {
    d.map(i,i,{},extras,null,true,.3);
    d.wheels[i].road={bands:[{q:{setTargetAtTime(){}}}],play(){},quiet(){}};
  }
  d.drive({tick:200},null,null,extras,28,0,1/60,1,true,false);
  expect(hits).toContain(2130);
  expect(d.wheels.map(w=>w.bed.material)).toEqual(["paint","oldAsphalt","sand","grass"]);
  expect(d.motion.voices.size).toBe(0);
});

it("keeps settled road playheads alive but updates the first changed wheel immediately",()=>{
  const {a,d}=tapRig();
  Object.assign(a,{quality:0,channels:{road:{},exhaust:{},gears:{}},revTarget:0,loadTarget:0,
    surfaces:{kerb:[],off:[0,0,0,0],grit:[],paving:[]},_kerbHit:[],_onKerb:[],tyreTrim:{},tyreRadio:{},
    _cornerLoads:[1,1,1,1],_cornerSlips:[0,0,0,0],_cornerLocks:[0,0,0,0],
    _cornerPreLocks:[],_cornerTemps:[90,90,90,90],_cornerBite:[.45,0,0,0]});
  d.field.buffers={ground:{},contact:{}};
  const call=vi.spyOn(d.field,"contact");
  const step=i=>{
    a.ctx.currentTime=i/60;
    d.drive({tick:i*7},null,null,{},30,0,1/60,1,false,false);
  };
  step(0);
  const road=d.field.loops.get(0), rub=d.field.loops.get(4);
  const right = d.field.loops.get(1);
  const l0 = road.level._field, r0 = right.src.playbackRate._field;
  for(let i=1;i<16;i++) step(i);
  // At constant pedal and load the front wheels still travel 7.5 m.
  // Both must cross new aggregate without repeating the lock checks.
  expect(d.field.distance).toBeCloseTo(7.5);
  // The left pitch shift here is only 0.29%, below the automation
  // threshold. Its gain and the right pitch both exceed that threshold.
  expect(Math.abs(road.level._field / l0 - 1)).toBeGreaterThan(.003);
  expect(Math.abs(right.src.playbackRate._field / r0 - 1)).toBeGreaterThan(.003);
  expect(right.at).toBe(a.ctx.currentTime);
  expect(d.field.loops.has(2)).toBe(false);
  expect(call).toHaveBeenCalledTimes(4);
  expect(d.field.loops.get(0)).toBe(road);
  expect(d.field.loops.get(4)).toBe(rub);
  a._cornerBite[0]=0;
  step(16);
  expect(call).toHaveBeenCalledTimes(5);
  expect(rub.level._field).toBe(0);
  for(let i=17;i<32;i++) step(i);
  expect(d.field.loops.has(4)).toBe(false);
  a._cornerLocks[1]=1;
  step(32);
  expect(d.field.loops.get(5).name).toBe("drag");
  a._cornerLoads[0]=0;
  step(33);
  expect(road.level._field).toBe(0);
  d.clear();
  step(34);
  expect(d.field.loops.has(1)).toBe(true);
  // A recovering front brake still needs every tick. The rear wheel
  // needs a new reading on each change, including the clean tick.
  a._cornerLocks[1]=0;
  const roadState={dirt:[0,0,.33,0]};
  const drive=i=>{
    a.ctx.currentTime=i/60;
    d.drive({tick:i*7},null,null,{},30,0,1/60,1,false,false,false,roadState);
  };
  drive(35);
  call.mockClear();
  drive(36);
  expect(call.mock.calls.map(a=>a[0])).toEqual([1]);
  roadState.dirt[2]=.17;
  drive(37);
  drive(38);
  roadState.dirt[2]=0;
  drive(39);
  expect(call.mock.calls.map(a=>a[0])).toEqual([1,1,2,1,1,2]);
});

it("prepares unstarted road voices once, binds the real clip on contact and handles pool misses",()=>{
  const {a,d,sources}=tapRig(), dest=a.channels.road;
  d.prepareRoad("/surfaces/kerb.mp3");
  expect(sources).toHaveLength(0);
  d.prepareRoad("/surfaces/wet.mp3");
  d.prepareRoad("/surfaces/wet.mp3");
  d.prepareRoad("/surfaces/edge.mp3");
  expect(sources).toHaveLength(8);
  for (const src of sources) {
    expect(src.buffer).toBeUndefined();
    src.start=vi.fn();
  }
  const clip={id:"test",buffer:{},offset:1.25,duration:1.5};
  a.ctx.currentTime=7;
  const voices=Array.from({length:5},()=>new FieldVoice(a.ctx,dest,clip,
    {highpass:45,loop:true,rate:.81,offset:.31}));
  expect(new Set(voices.map(v=>v.source)).size).toBe(5);
  expect(sources).toHaveLength(9);
  for (const v of voices.slice(0,4)) {
    expect(v.source.start.mock.calls).toEqual([[7,1.56]]);
    expect(v.source).toMatchObject({loop:true,loopStart:1.25,loopEnd:2.75,buffer:clip.buffer});
    expect(v.source.playbackRate.value).toBeCloseTo(.81);
  }
  const shot=new FieldVoice(a.ctx,dest,clip,{highpass:49,delay:.125});
  expect(shot.source.start.mock.calls).toEqual([[7.125,1.25,1.5]]);
  expect(dest._roadVoices[49]).toHaveLength(3);
  a.ctx.state="closed";
  d.prepareRoad("/surfaces/gravel.mp3");
  expect(sources).toHaveLength(9);
});

it("keeps the spare weather and tread beds silent until first use, including quality changes",()=>{
  const {a,d,sources}=tapRig();
  a.tyreTrim={};
  for (let i=0;i<9;i++) { d.prepareGrain(i); d.prepareGrain(i); }
  expect(sources).toHaveLength(9);
  for(const s of sources) { s.stop=vi.fn(); s.start=vi.fn(); }
  expect(d.wheels.every(w=>!w.tyre.started)).toBe(true);
  expect(d.sky.layers.every(x=>!x.started)).toBe(true);
  d.clear();
  d.sky.layer(1,300,1700,.1,0,1);
  d.sky.layer(1,340,1900,.2,0,2);
  expect(sources[5].start).toHaveBeenCalledTimes(1);
  d.wheels[2].tyre.release(2);
  expect(sources[2].stop).not.toHaveBeenCalled();
  a.quality=2;
  d.sky.layer(1,340,1900,.2,0,3);
  d.prepareGrain(5);
  expect(sources[5].stop).toHaveBeenCalledTimes(1);
  expect(sources).toHaveLength(9);
});

it("delays only the optional contact request and preserves the bank cancellation signal",async()=>{
  const pending=[], fetch=vi.fn(async()=>({ok:true}));
  vi.stubGlobal("fetch",fetch);
  vi.stubGlobal("scheduler",{postTask:(fn,options)=>{
    pending.push({fn,options});
    return Promise.resolve();
  }});
  try {
    const custom = {get:vi.fn()};
    const a={ctx:{currentTime:0},contacts:{},surfaces:{options:custom}};
    new Detail(a);
    const signal=new AbortController().signal;
    const url="/contacts/strike.mp3";
    a.contacts.options.get(url,{signal});
    expect(a.surfaces.options).toBe(custom);
    expect(fetch).not.toHaveBeenCalled();
    expect(pending[0].options).toEqual({priority:"background",signal});
    await pending[0].fn();
    expect(fetch).toHaveBeenCalledWith(url,{signal});
  } finally { vi.unstubAllGlobals(); }
});

it("prepares only one further wheel at a time and plays nothing until a stone arrives",()=>{
  const {a,d}=tapRig(), pending=[];
  a.audible=true;
  vi.stubGlobal("scheduler",{postTask:fn=>{pending.push(fn);return Promise.resolve();}});
  try {
    const drive=(c,t)=>d.wheel(c,{...input,material:"gravel"},t,1/60,1,1);
    for(let c=0;c<4;c++) drive(c,0);
    expect(d.wheels.filter(w=>w.road.taps)).toHaveLength(1);
    for(let count=2;count<=4;count++){
      d.refillRoad();
      d.refillRoad();
      expect(pending).toHaveLength(1);
      pending.shift()();
      expect(d.wheels.filter(w=>w.road.taps)).toHaveLength(count);
    }
    const strike=d.wheels[3].road.taps[0];
    expect(strike.filter.dest).toBe(a.roadStereo[1]);
    expect(strike.gate.gain.linearRampToValueAtTime).not.toHaveBeenCalled();
    drive(3,.15);
    expect(strike.gate.gain.linearRampToValueAtTime).toHaveBeenCalledOnce();
    d.clear();
    expect(strike.filter.dest).toBeNull();
  } finally {vi.unstubAllGlobals();}
});

it("refills a bounded edge pool and prepares at most one silent rebound for each rear corner",()=>{
  const {a,d,sources}=tapRig(), pending=[];
  a.audible=true;
  a.ctx.createOscillator=vi.fn(()=>({connect:node=>node,disconnect:vi.fn(),start:vi.fn()}));
  d.prepareRoad("/surfaces/edge.mp3");
  const pool=a.channels.road._roadVoices[49];
  pool.splice(0,4);
  d.wheels[2].carried=d.wheels[3].carried=1;
  vi.stubGlobal("scheduler",{postTask:fn=>{pending.push(fn);return Promise.resolve();}});
  try {
    for(let i=0;i<4;i++){
      d.refillRoad(); d.refillRoad();
      expect(pending.length).toBe(1);
      pending.shift()();
      expect(pool.length).toBe(i+1);
    }
    d.refillRoad();
    expect(pending.length).toBe(0);
    expect(sources).toHaveLength(8);
    expect(a.ctx.createOscillator).toHaveBeenCalledTimes(2);
    const rear=d.wheels[2].knock;
    expect(rear.envelope.dest).toBe(a.roadStereo[0]);
    expect(rear.source.start).not.toHaveBeenCalled();
    pool.pop();
    d.refillRoad();
    d.clear();
    expect(rear.source.disconnect).toHaveBeenCalledOnce();
    a.ctx.state="closed";
    pending.shift()();
    expect(pool).toHaveLength(3);
    expect(d.wheels[3].knock).toBeNull();
  } finally {vi.unstubAllGlobals();}
});

it("lets the braked wheel settle into a rolling sound without extending a lock",()=>{
  const {a,d}=tapRig();
  Object.assign(a,{quality:0,channels:{road:{},exhaust:{},gears:{}},revTarget:0,loadTarget:0,
    surfaces:{kerb:[],off:[0,0,0,0],grit:[],paving:[]},_kerbHit:[],_onKerb:[],tyreTrim:{},tyreRadio:{},
    _cornerLoads:[1,1,1,1],_cornerSlips:[.62,0,0,0],_cornerLocks:[0,0,0,0],
    _cornerPreLocks:[1,0,0,0],_cornerTemps:[90,90,90,90],_cornerBite:[0,0,0,0]});
  d.field.buffers={ground:{},contact:{}};
  function step(i) {
    a.ctx.currentTime=i/60;
    d.drive({tick:i*7},null,null,{},31,0,1/60,1,true,false);
    return d.wheels[0].input.recovery;
  }
  d.controls.loading=true;
  expect(step(0)).toBe(0);
  a._cornerPreLocks[0]=0;
  expect(step(1)).toBeGreaterThan(.85);
  expect(d.wheels[0].input.lock).toBe(0);
  expect(d.wheels[0].input.preLock).toBe(0);
  expect(d.field.loops.get(4).name).toBe("scrub");
  for(let i=2;i<10;i++) step(i);
  expect(step(10)).toBeCloseTo(Math.exp(-10/60/.16),4);
  for(let i=11;i<=54;i++) step(i);
  expect(d.field.loops.has(4)).toBe(false);
  a._cornerPreLocks[0]=1;
  step(55);
  a._cornerLoads[0]=a._cornerPreLocks[0]=0;
  expect(step(56)).toBe(0);
  d.clear();
  expect(d.wheels[0].braking).toBe(0);
});

it("limits repeat warnings on recovery and immediately protects a different tyre",()=>{
  const {a,d}=tapRig();
  Object.assign(a,{_cornerLoads:[1,1,1,1],_cornerBite:[0,0,0,0],
    _cornerLocks:[0,0,0,0],_cornerPreLocks:[0,0,0,0]});
  a._cornerPreLocks[0]=.17;
  expect(d.tyreGain(0,1)).toBe(1.4);
  a._cornerLocks[0]=.83;
  expect(d.tyreGain(0,1.2)).toBeCloseTo(.56);
  a._cornerLocks[0]=0;
  a._cornerBite[0]=.84;
  expect(d.tyreGain(0,1.29)).toBeCloseTo(.56);
  a._cornerBite[2]=.48;
  expect(d.tyreGain(0,1.30)).toBeCloseTo(1.4);
  a._cornerBite.fill(0);
  a._cornerPreLocks.fill(0);
  expect(d.tyreGain(0,1.42)).toBeGreaterThan(.8);
  expect(d.tyreGain(0,1.51)).toBe(1.4);
  d.wheels[2].input.spin=.59;
  expect(d.tyreGain(0,1.81)).toBeCloseTo(.56);
  a._cornerLoads[2]=0;
  expect(d.tyreGain(0,1.82)).toBe(1.4);
  d.clear();
  expect(d.tyreGain(0,0)).toBe(1.4);
});

it("rearms the same rear corner for braking immediately after wheelspin",()=>{
  const {a,d}=tapRig(), x=d.wheels[2].input;
  Object.assign(a,{_cornerLoads:[1,1,1,1],_cornerBite:[0,0,.5,0],
    _cornerLocks:[0,0,0,0],_cornerPreLocks:[0,0,0,0]});
  x.spin=.53;
  d.tyreGain(0,1);
  x.spin=0;
  expect(d.tyreGain(0,1.05)).toBeCloseTo(.56);
  expect(x.unwind).toBe(1);
  a._cornerPreLocks[2]=.18;
  expect(d.tyreGain(0,1.08)).toBe(1.4);
  expect(x.unwind).toBe(0);
});

it("keeps the two visor channels together through a calm-weather shift and releases them outside",()=>{
  const {a,d}=tapRig();
  d.field.buffers.ground={};
  const frame=(t,v,input={},inside=true)=>{
    a.ctx.currentTime=t;
    d.sky.frame(input,v,1/60,1,inside,false,1);
    d.field.finish(t);
  };
  frame(1,0);
  expect(d.field.loops.size).toBe(0);
  frame(2,42);
  const l=d.field.loops.get("windL"), r=d.field.loops.get("windR");
  expect(l.pan.value).toBeLessThan(0);
  expect(r.pan.value).toBeGreaterThan(0);
  expect(l.src.loopEnd-l.src.loopStart).toBeCloseTo(r.src.loopEnd-r.src.loopStart,6);
  const gain=l.level._field;
  a._cutting=true;
  frame(2.03,42);
  expect(d.field.loops.get("windL")).toBe(l);
  expect(l.level._field).toBe(gain);
  frame(2.06,42,{draftLevel:.8});
  expect(l.level._field).toBeLessThan(gain);
  frame(2.12,52,{wind:{right:12,forward:0}});
  expect(l.level._field).toBeLessThan(r.level._field);
  expect(l.src.playbackRate._field).toBe(r.src.playbackRate._field);
  frame(2.4,52,{},false);
  expect(d.field.loops.size).toBe(0);
  a.quality=2;
  frame(3,54);
  expect(d.field.loops.size).toBe(0);
});

it("retains airspeed above 200 km/h, follows wake direction and fades before cleanup",()=>{
  const {a,d}=tapRig();
  d.field.buffers.ground={};
  const frame=(t,v,input={},inside=true)=>{
    a.ctx.currentTime=t;
    d.sky.frame(input,v,1/60,1,inside,false,1);
    d.field.finish(t);
  };
  frame(2.16,61);
  const l=d.field.loops.get("windL"), r=d.field.loops.get("windR");
  const pace = l.src.playbackRate._field, air = l.level._field;
  frame(2.20,84);
  expect(l.src.playbackRate._field).toBeGreaterThan(pace*1.12);
  expect(l.level._field).toBeGreaterThan(air);
  frame(2.24,84,{draftLevel:.7,draftPan:.8});
  expect(l.level._field).toBeLessThan(r.level._field);
  const left=l.level._field, right=r.level._field;
  frame(2.28,84,{draftLevel:.7,draftPan:-.8});
  expect(l.level._field).toBeCloseTo(right,5);
  expect(r.level._field).toBeCloseTo(left,5);
  expect(l.level._field).toBeGreaterThan(r.level._field);
  expect(l.src.playbackRate._field).toBe(r.src.playbackRate._field);
  frame(2.4,52,{},false);
  expect(l.level._field).toBe(0);
  expect(r.level._field).toBe(0);
  frame(2.56,52,{},false);
  expect(d.field.loops.size).toBe(0);
});

it("hears the ground the kernel names on a circuit with a surface map, and leaves the older answer alone elsewhere",()=>{
  const old={kerb:[1,0,0,0],grit:[0,0,0,0],paving:[0,0,0,0],off:[0,1,0,0]};
  const d=new Detail({ctx:{currentTime:0},surfaces:old,_kerbHit:[1,0,0,0]});
  const code=(name,kind=0)=>MATERIAL_ID[name]|kind<<8;
  const name=(features,value,tire=0)=>{
    d.map(0,tire,{},null,{features:()=>features,tireMaterial:()=>value},true,1);
    return d.wheels[0].explicit;
  };
  // Without a map the kernel says 0 for every wheel: kerb and grass must stay what they were.
  expect(name(0,0)).toBe(null);
  expect(old).toMatchObject({kerb:[1,0,0,0],off:[0,1,0,0]});
  // Numbers 1 and 2 of the table once sounded as a rumble strip and as grass.
  expect(name(2,code("asphalt-new"))).toBe("freshAsphalt");
  expect(name(2,code("asphalt-coarse"))).toBe("coarseAsphalt");
  expect(name(2,code("asphalt"))).toBe("oldAsphalt");
  expect(name(2,code("gravel"))).toBe("gravel");
  expect(old.grit[0]).toBe(1);
  expect([0,1,2,3].map(kind=>name(2,code("kerb",kind)))).toEqual(["flatKerb","rampedKerb","rumbleKerb","sausageKerb"]);
  // Every material of the table has a sound of its own name.
  const warn=vi.spyOn(console,"warn");
  for (const id of Object.values(MATERIAL_ID)) expect(materials).toContain(name(6,id));
  expect(warn).not.toHaveBeenCalled();
  warn.mockRestore();
});
