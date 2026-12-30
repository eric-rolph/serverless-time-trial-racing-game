import { describe, it, expect } from "vitest";
import { surface, materials, Detail } from "../public/js/sound-detail.js";

const input = {speed:33, load:2500, slip:.15, side:-1, wetness:0};
describe("wheel materials", () => {
  it("maintains 16 distinct spectra and three legacy aliases", () => {
    const timbres = materials.map(material => surface({...input,material}));
    expect(new Set(timbres.map(x => [x.body,x.grit].join("/"))).size).toBe(16);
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
