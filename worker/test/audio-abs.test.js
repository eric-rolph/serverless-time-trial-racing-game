import { it,expect,describe,vi,afterEach,beforeEach } from "vitest";
import { BrakeSynth } from "../public/js/brakes.js";
import { PedalGuard, BrakeFeedback, DriverFeedback } from "../public/js/pedal-guard.js";
import { Input } from "../public/js/input.js";
import { OnlinePedals,ABS,pedalStamp } from "../public/js/online-pedals.js";

const dt=.0025;
const grip=()=>({frontGrip:1,frontSlip:0,frontLock:0,rearLock:0});
const car=()=>({tick:0,speed:40,linVel:[0,0,-40],wheels:Array.from({length:4},()=>({
  spin:0,slipRatio:0,slipAngle:0,compression:.05,pos:[0,0,0]
}))});
const sim={wet:false,rpm:()=>4500,gear:()=>4};
function render(voice,n,pressure=0,stroke=-1,enabled=true,lock=1,axle=1){
  const left=new Float32Array(n),right=new Float32Array(n);
  voice.render(left,right,{speed:[39],brake:[.68],loadL:[1.4],loadR:[.5],rollL:[.93],rollR:[.96],
    preLockL:[lock],preLockR:[lock],absEnabled:[+enabled],absRelief:[pressure],absStroke:[stroke],absAxle:[axle]});
  return left;
}
describe("Hydraulic feedback at 400 Hz",()=>{
  beforeEach(()=>{
    vi.stubGlobal("localStorage",{getItem:()=>null,setItem(){},removeItem(){}});
    vi.stubGlobal("navigator",{getGamepads:()=>[]});vi.stubGlobal("addEventListener",vi.fn());
  });
  afterEach(()=>vi.unstubAllGlobals());
  it("keeps the pedal ramp, turn allowance, lift and instructor braking quiet",()=>{
    const p=new PedalGuard();
    const tick=(v,use)=>p.limitBrake(v,grip(),false,dt,use);
    expect(tick(1,0)).toBe(.15);
    expect(p.brakeShare).toBe(.15);expect(p.feedback.active).toBe(false);
    for(let j=1;j<600;j++)tick(j>380?.32:1,Math.min(1,j/160));
    expect(p.feedback.stroke).toBe(0);
    const input=new Input();input.setKbAssist({enabled:true,abs:true});
    input.attachSim(sim);
    vi.spyOn(input,"_helpBrake").mockReturnValue({brake:.5,gas:0,active:true});
    const state=car();
    for(let i=0;i<146;i++){state.tick++;input.sampleKeyboard(dt,state)}
    expect(input.kBrake).toBeGreaterThan(.3);
    expect(input.absIntervening).toBe(false);
    expect(input.keyBrakeFeedback.stroke).toBe(0);
    expect(new DriverFeedback().read(null,0,input,0,input.kBrake,false,16).demand).toBe(0);
  });
  it.each([false,true])("identifies the limiting axle and counts a single release per application, rear %s",rear=>{
    const p=new PedalGuard(),t=grip();
    for(let k=0;k<18;k++){
      for(let j=0;j<40;j++) {
        t[rear?"rearLock":"frontLock"]=j<27?.02:.21;
        const previous=p.feedback.applied;
        const out=p.limitBrake(.86,t,false,dt,0);
        // The controller has headroom above pedal demand. No thump until
        // the first reduction that actually gets through to the brakes.
        if(j>=27 && p.feedback.stroke===k && out===previous)expect(p.feedback.active).toBe(false);
        if(out<previous){
          expect(p.feedback.active).toBe(true);
          expect(p.feedback.drop).toBeCloseTo(previous-out,6);
          expect(p.feedback.kick).toBeGreaterThan(0);
          expect(p.feedback.axle).toBe(rear?2:1);
        }
      }
      expect(p.feedback.stroke).toBe(k+1);
    }
    expect(p.feedback.rate).toBeCloseTo(10,4);
    p.limitBrake(0,t,false,dt,0);
    expect(p.feedback.active).toBe(false);
    expect(p.feedback.kick).toBe(0);
  });
  it.each([30,60,120,144])("synchronizes both valve onsets to one shared pedal release within a %i Hz frame",fps=>{
    const p=new PedalGuard(),t=grip(),s=new BrakeSynth(48000);
    const inputs=[],audible=[],haptic=[];
    const source=new DriverFeedback();
    let frame=0,stroke=0;
    for(let j=0;j<=400;j++){
      t.frontLock=j%40<26?.013:.22;
      const brake=p.limitBrake(.9,t,false,dt,0);
      if(p.feedback.stroke!==stroke){inputs.push(j*dt);stroke=p.feedback.stroke}
      if(j*dt>=frame/fps){
        const f=source.read(null,0,{brakeFeedback:p.feedback},0,brake,false,1000/fps);
        if(f.kick>0 && haptic.length<f.stroke)haptic.push(j*dt);
        const before=s.left.valveCount;
        render(s,Math.round(48000/fps),f.relief,f.stroke,true,.08,f.axle);
        if(s.left.valveCount>before)audible.push(j*dt);
        frame++;
      }
    }
    expect(inputs.length).toBe(10);
    expect(audible.length).toBe(10);expect(haptic).toEqual(audible);
    expect(s.right.valveCount).toBe(10);
    for(let j=0;j<inputs.length;j++)expect(audible[j]-inputs[j]).toBeLessThan(1/fps+dt);
  });
  it("renders no hydraulic pulses for enabled at mechanical pre-lock or for disabled at full lock",()=>{
    const a=new BrakeSynth(48000),b=new BrakeSynth(48000);
    const left=render(a,16384,0,2,true,.95),none=render(b,16384,.99,3,false,.95);
    expect(a.left.valveCount+b.left.valveCount).toBe(0);
    expect(left.every((v,i)=>v===none[i])).toBe(true);
    render(a,32000,.8,3,true,.95);
    expect(a.left.valveCount).toBe(1);
    render(a,600,.92,4,true,.95);
    expect(a.left.absPulseEnv).toBeGreaterThan(.08);
    render(a,3000,0,4,true,0);
    expect(a.left.absPulseEnv).toBeLessThan(.0001);
  });
  it.each([0,1])("uses accepted pressure, gas and seat throughout a 200 ms input stall, seat %i",seat=>{
    const other={throttle:65535,brake:0}, own={throttle:0,brake:39321};
    const p=new OnlinePedals(),s=car(),q={...own,flags:ABS},dest={},f=new DriverFeedback();
    const world={inputs:[other,other],pedals:[null,null],tick:1};
    world.inputs[seat]=dest;world.pedals[seat]=p;
    const driver={brakeFeedback:new BrakeFeedback()};
    for(let j=0;j<45;j++){p.apply(sim,s,q,dest);world.tick++}
    let r=f.read(world,seat,driver,1,0,false,16);
    expect(r.brake).toBe(.6);expect(r.gas).toBe(0);expect(r.active).toBe(false);
    for(const w of s.wheels)w.slipRatio=-.22;
    for(let i=0;i<12&&dest.brake===39321;i++) {
      expect(p.guard.feedback.active).toBe(false);
      p.apply(sim,s,q,dest);world.tick++;
    }
    expect(dest.brake).toBeLessThan(39321);
    const stamp=pedalStamp([p]);
    r=f.read(world,seat,driver,1,0,false,16);
    expect(r.active).toBe(true);expect(r.stroke).toBe(1);expect(r.brake).toBeLessThan(.6);
    expect(r.demand).toBe(.6);
    for(let i=0;i<10;i++)r=f.read(world,seat,driver,1,0,false,20);
    expect(r.brake).toBe(dest.brake/65535);expect(r.active).toBe(false);
    expect(r.demand).toBe(.6);
    expect(r.kick).toBe(0);expect(r.stroke).toBe(1);
    expect(pedalStamp([p])).toBe(stamp);
    q.flags=0;p.apply(sim,s,q,dest);world.tick++;
    r=f.read(world,seat,driver,0,0,false,16);
    expect(r.enabled).toBe(false);expect(r.brake).toBe(.6);expect(r.demand).toBe(.6);
  });
});
