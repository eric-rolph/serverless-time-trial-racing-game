import { soundRpm } from "../public/js/sound-rpm.js";
import { readFileSync } from "node:fs";
import { flatOval } from "../../tools/car_table.mjs";
import { straightOval } from "../../tools/straight-oval.mjs";
import { RotorTelemetry } from "../public/js/rotor-telemetry.js";
import { Sim, FLAG } from "../public/js/sim.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CRASH_MATERIAL, EngineAudio, MIX } from "../public/js/audio.js";
import { BrakeSynth } from "../public/js/brakes.js";
import { Detail } from "../public/js/sound-detail.js";
import { Combustion, GEAR_RATIOS, gearTeeth } from "../public/js/combustion.js";
import { CrowdCheerSynth } from "../public/js/crowd-audio.js";
import { TiresRoadSynth } from "../public/js/tires-road.js";

// Silent Web Audio graph. Retain parameter targets and reject invalid automation
// values. No audio device, live WebGL context or browser permission needed.
class Param {
  value = 0;
  cancelScheduledValues() {}
  setValueAtTime(value) {
    expect(Number.isFinite(value)).toBe(true);
    this.value = value;
  }
  setTargetAtTime(v) { this.setValueAtTime(v); }
  linearRampToValueAtTime(v) { this.setValueAtTime(v); }
  exponentialRampToValueAtTime(v) { this.setValueAtTime(v); }
}

function node() {
  return {
    connect: target => target, disconnect() {}, start() {}, stop() {},
    frequency: new Param(), gain: new Param(), Q: new Param(), pan: new Param(),
    playbackRate: new Param(),
  };
}

class SilentContext {
  currentTime = 1;
  sampleRate = 44100;
  state = "running";
  destination = node();
  createBuffer = (_, n) => ({ getChannelData: () => new Float32Array(n) });
  createBufferSource = node;
  createGain = node;
  createWaveShaper = node;
  createBiquadFilter = node;
  createOscillator = node;
  createStereoPanner = node;
  createDynamicsCompressor = () => ({
    ...node(), threshold: {}, knee: {}, ratio: {}, attack: {}, release: {},
  });
  resume = vi.fn(async () => { this.state = "running"; });
}

it("cuts only score and menu ambience during a serious incident", () => {
  sound.setScene("results");
  expect(sound.musicOut.gain.value).toBeGreaterThan(0);
  sound.setScene("results", "incident");
  expect(sound.musicOut.gain.value).toBe(0);
  expect(sound.menuAir.gain.value).toBe(0);
  sound.setStill(false);
  for (const view of ["drive", "replay"]) {
    sound.setScene(view, "incident");
    expect(sound.playback.gain.value).toBe(1);
    expect(sound.crowdGate.gain.value).toBe(1);
    expect(sound.musicOut.gain.value).toBe(0);
  }
  sound.setScene("grid", "drive");
  expect(sound.musicOut.gain.value).toBe(0);
  sound.setScene("menu");
  expect(sound.musicOut.gain.value).toBeGreaterThan(0);
});

let sound, state, sim, gear;
beforeEach(() => {
  vi.stubGlobal("AudioContext", SilentContext);
  sound = new EngineAudio();
  sound.start();
  gear = 3;
  sim = { rpm: () => 6000, gear: () => gear, tireTemp: () => 80 };
  state = {
    tick: 200, speed: 30, quat: [0,0,0,1],
    wheels: [-.84,.84,-.84,.84].map(x => ({
      pos: [x,0,0], compression: .05, slipAngle: 0, slipRatio: 0,
    })),
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AR-01 sound", () => {
  it.each([[900,3600],[4300,6880],[6000,9600],[6950,11120],[7500,12000],[8125,13000]])(
    "clocks the car and its replay at the same crank speed for kernel %i", (raw,actual)=>{
      const params=new Map(["rpm","redline","pitchFactor"].map(k=>[k,new Param()]));
      sound.engine={parameters:params};
      sound.setStill(false);
      for (const scene of ["drive","replay"]) for(const rate of [1,.5]){
        sound.setScene(scene);
        state.tick+=12;
        sound.ctx.currentTime+=.03;
        sound.update(state,.4,{...sim,rpm:()=>raw},30,false,false,0,"cockpit",0,null,rate,null,0,null,{redlineRpm:raw>7500?8125:7500});
        expect(params.get("rpm").value).toBeCloseTo(actual,5);
        expect(params.get("redline").value).toBe(raw>7500?13000:12000);
        expect(params.get("pitchFactor").value).toBeCloseTo(rate);
        expect(sound.noteTarget).toBeCloseTo(actual*rate);
      }
    });

  it("uses one conversion at pit and grid idle and none for already physical recordings",()=>{
    const params=new Map(["rpm","redline"].map(k=>[k,new Param()]));
    sound.engine={parameters:params};
    const at=(rpm,grid,pit,extras)=>{
      sound.ctx.currentTime+=.08;
      sound.update({...state,speed:0},0,{...sim,rpm:()=>rpm},80,grid,pit,0,"cockpit",0,null,1,null,0,null,extras);
      return params.get("rpm").value;
    };
    expect(at(900,true,false,{})).toBe(3600);
    expect(at(900,false,true,{})).toBe(3600);
    expect(at(900,true,false,{allowRevOnGrid:true,gridRpm:6000})).toBe(9600);
    expect(at(13098,false,false,{physicalRpm:true,redlineRpm:13500})).toBe(13098);
    expect(params.get("redline").value).toBe(13500);
  });

  it("does not unload the player's engine when someone else hits a barrier", () => {
    sound.detail = new Detail(sound);
    sound.setStill(false);
    sound.setScene("drive");
    sound.worldCrash("barrier",1,null,17);
    expect(sound.detail.field.unload(sound.ctx.currentTime+.03)).toBe(0);
    vi.spyOn(sound.contacts,"impact").mockReturnValue(.43);
    sound.vehicleImpact({colliderKind:9,material:1,approachSpeed:9.5,flags:0},9.5/22,state);
    expect(sound.detail.field.unload(sound.ctx.currentTime+.03)).toBeGreaterThan(.02);
  });

  it("transmits a strike in moving reverse and leaves stationary neutral alone",()=>{
    const load = new Param();
    gear=0;
    sound.engine={parameters:new Map([["load",load]])};
    sound.detail=new Detail(sound);
    sound.setStill(false);
    sound.setScene("drive");
    const step = speed => {
      state.speed=speed;
      state.tick+=16;
      sound.ctx.currentTime+=.04;
      sound.update(state,.8,sim,40,false,false,0,"cockpit");
      return load.value;
    };
    step(8);
    sound.vehicleImpact({colliderKind:2,material:2,approachSpeed:18,flags:0},18/22,state);
    expect(step(8)).toBeLessThan(.6);
    expect(step(0)).toBeCloseTo(.8);
  });

  it.each(["grid", "pit"])("keeps the motor running without wheel loops in the %s", place => {
    sound.detail = new Detail(sound);
    sound.setStill(false);
    sound.setScene(place === "grid" ? "grid" : "drive");
    const d = sound.detail, grid = place === "grid";
    const warm = vi.spyOn(d.motion, "warm").mockImplementation(() => {});
    const contact = vi.spyOn(d.field, "contact");
    const motor = vi.spyOn(d.field, "motor");
    d.field.buffers.contact = {};
    d.field.wait.contact = true;
    gear = 1;
    sim.rpm = () => 900;
    state.speed = 0;
    const tick = (camera, gas = 0) => {
      state.tick += 8;
      sound.ctx.currentTime += .02;
      sound.update(state, gas, sim, 20, grid, false, 0, camera, 0, null, 1, null, 0, null,
        { allowRevOnGrid: grid, gridRpm: 900, pitAsphalt: !grid });
    };
    tick("cockpit");
    const mount = d.field.loops.get("mount"), pipe = d.field.loops.get("rest");
    expect(mount.tone.value).toBeLessThan(900);
    expect(mount.level.value).toBeGreaterThan(0);
    expect(pipe.level.value).toBeGreaterThan(0);
    tick("cockpit", .18);
    tick("cockpit");
    expect(d.field.loops.get("mount")).toBe(mount);
    expect(d.field.loops.get("rest")).toBe(pipe);
    expect(motor).toHaveBeenCalledTimes(3);
    expect(warm).not.toHaveBeenCalled();
    expect(contact).not.toHaveBeenCalled();
    tick("chase");
    expect(motor).toHaveBeenCalledTimes(3);
    expect(d.tick).toBeNull();
    expect(d.field.heat).toBe(0);
    expect(d.field.loops.size).toBe(0);
    tick("cockpit");
    expect(d.field.loops.get("rest")).not.toBe(pipe);
    expect(d.field.loops.get("rest").level.value).toBeGreaterThan(0);
  });

  it("clears road sounds once at pit entry and resumes them on exit", () => {
    sound.detail = new Detail(sound);
    sound.setStill(false);
    sound.setScene("drive");
    const d = sound.detail;
    d.field.buffers.contact = {};
    d.field.wait.contact = true;
    vi.spyOn(d.motion, "warm").mockImplementation(() => {});
    const clear = vi.spyOn(d, "clear"), crowd = vi.spyOn(d.field, "crowd");
    const tick = pitAsphalt => {
      state.tick += 8;
      sound.ctx.currentTime += .02;
      sound.update(state, .3, sim, 20, false, false, 0, "cockpit", 0, null, 1, null, 0, null, { pitAsphalt });
    };
    tick(false);
    clear.mockClear();
    expect(crowd).toHaveBeenCalledOnce();
    for (let i = 0; i < 6; i++) tick(true);
    expect(crowd).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalledOnce();
    expect(d.tick).toBe(state.tick);
    tick(false);
    expect(crowd).toHaveBeenCalledTimes(2);
    expect(clear).toHaveBeenCalledOnce();
  });

  it("hears the breathing motor at zero pedal only at cockpit idle with a worklet", () => {
    const crank = new Param(), load = new Param();
    const at = (rpm, camera) => {
      sound.ctx.currentTime += .04;
      sound.update({...state,speed:0},0,{...sim,rpm:()=>rpm},40,false,false,0,camera);
      return sound.induction.value;
    };
    expect(at(900, "cockpit")).toBe(0);
    sound.engine = {parameters:new Map([["rpm",crank],["load",load]])};
    sound._voice = true;
    const idle = at(900, "cockpit");
    expect(idle).toBeGreaterThan(0);
    expect(crank.value).toBe(3600);
    expect(load.value).toBe(0);
    expect(at(1400, "cockpit")).toBeLessThan(idle);
    expect(at(1850, "cockpit")).toBe(0);
    expect(at(900, "chase")).toBe(0);
  });

  it("keeps a quarter-speed 900 rpm idle below the running layers", () => {
    const rpm = new Param();
    sound.engine = {parameters:new Map([["rpm",rpm]])};
    sound.detail = new Detail(sound);
    const field = sound.detail.field;
    field.buffers.contact={};
    const loop=vi.spyOn(field,"loop").mockImplementation(()=>{});
    sound.setStill(false);
    sound.setScene("replay");
    sound.update({...state,speed:0},0,{...sim,rpm:()=>900},16,false,false,0,"cockpit",0,null,.25);
    expect(rpm.value).toBe(3600);
    expect(sound.revTarget).toBe(225);
    const active=loop.mock.calls.filter(v=>v[3]>.003).map(v=>v[1]);
    expect(active).toContain("rest");
    expect(active).not.toContain("case");
    expect(active).not.toContain("block");
    expect(loop.mock.calls.find(v=>v[1]==="rest")[4]).toBeCloseTo(225/760);
  });

  it.each([0, 4, 9])("cuts once across sparse replay samples with the gear event at frame %i", change => {
    // A coarse source smears one RPM drop over both sides of a selector
    // update. With a late update the predictive cut may have ended.
    const pulses = [];
    const up = new class extends Param {
      setValueAtTime(v) {
        if (!this.value && v > 0) pulses.push(state.tick);
        super.setValueAtTime(v);
      }
    }();
    sound.engine = { parameters: new Map([["upshift", up]]) };
    sound.setScene("replay");
    sound.setStill(false);
    const shift = vi.spyOn(sound, "shiftCut");
    state.speed = 49;
    for (let i = -1; i < 20; i++) {
      gear = i < change ? 3 : 4;
      state.tick += 8;
      sound.ctx.currentTime += .02;
      const rpm = 7100 - Math.min(16, i + 1) * 96;
      sound.update(state, .96, { ...sim, rpm: () => rpm }, 20, false, false, 0, "cockpit");
    }
    expect(shift).toHaveBeenCalledTimes(1);
    expect(pulses).toHaveLength(1);
    expect(up.value).toBe(0);
  });

  it("releases an unfinished ignition cut when fast replay bypasses shift detection",()=>{
    const up=new Param();
    sound.engine={parameters:new Map([["upshift",up]])};
    const frame=rate=>{
      state.tick+=8;
      sound.ctx.currentTime+=.02;
      sound.update(state,.91,sim,20,false,false,0,"cockpit",0,null,rate);
    };
    sound.setStill(false);
    sound.setScene("replay");
    frame(1);
    sound._cutting=true;
    sound._cutGear=gear;
    up.value=1;
    frame(2);
    expect(sound._cutting).toBe(false);
    expect(up.value).toBe(0);
    frame(1);
    expect(up.value).toBe(0);
  });

  it("transmits a hard strike to engine load and shaft lash without bending measured rpm", () => {
    const params = new Map(["rpm","load","drivetrainLash"].map(k => [k,new Param()]));
    sound.engine = {parameters:params};
    sound.detail = new Detail(sound);
    sound.setStill(false);
    sound.setScene("drive");
    const update = dt => {
      state.tick += Math.round(dt*400);
      sound.ctx.currentTime += dt;
      sound.update(state,.82,sim,1000*dt,false,false,0,"cockpit");
      return [...params.values()].map(p=>p.value);
    };
    expect(update(.02)).toEqual([9600,.82,0]);
    vi.spyOn(sound.contacts,"impact").mockReturnValue(.115);
    sound.vehicleImpact({colliderKind:2,material:2,approachSpeed:16,flags:0},.97,state);
    const [rpm,load,lash] = update(.035);
    expect(rpm).toBe(9600);
    expect(load).toBeLessThan(.5);
    expect(lash).toBeGreaterThan(.5);
    for(let i=0;i<12;i++) update(.045);
    // The gain controller coalesces changes below 0.5 percent.
    const [recoveredRPM,recoveredLoad,recoveredLash] = update(.02);
    expect(recoveredRPM).toBe(9600);
    expect(Math.abs(recoveredLoad-.82)).toBeLessThan(.82*.005);
    expect(recoveredLash).toBe(0);
    sound.impact(.96,2,14);
    expect(update(.035)[1]).toBeLessThan(.5);
    sound.resetMotion();
    expect(update(.035)).toEqual([9600,.82,0]);
  });

  it("keeps the gearbox resonances in range through reverse and eighth, with the stationary transmission quiet", () => {
    const teeth = gearTeeth(GEAR_RATIOS);
    const fullLoad = [880, 910, 1070, 1230, 1410, 1610, 1830, 1920, 2090];
    expect(teeth).toHaveLength(fullLoad.length);
    for (gear = 0; gear < teeth.length; ++gear) {
      state.tick += 7;
      sound.update(state, 1, sim, 16);
      expect(Number.isFinite(sound.gearBodyFreq.value)).toBe(true);
      expect(sound.gearBodyFreq.value).toBeCloseTo(fullLoad[gear]);
      expect(sound.gearPitch.value).toBeCloseTo(sim.rpm() * teeth[gear] / 60);
      expect(sound.gearLevel.value).toBeGreaterThan(0);
    }
    gear = 0;
    state.speed = 0;
    for (const idle of [false, true]) {
      state.tick += 7;
      sound.update(state, 0, sim, 16, idle);
      expect(sound.gearLevel.value).toBe(0);
      expect(sound.gearBodyFreq.value).toBeCloseTo(idle ? 1340 : 880);
    }
    gear = 1;
    state.tick += 7;
    sound.update(state, 1, sim, 16, true, false, 0, "cockpit", 0, null, 1, null, 0, null,
      { allowRevOnGrid: true, gridRpm: 6500 });
    expect(sound.revTarget).toBe(6500);
    expect(sound.gearLevel.value).toBe(0);
    expect(sound.gearBodyFreq.value).toBeCloseTo(fullLoad[gear]);
  });

  it.each([-3, 0, 3])("follows the driven shafts while the clutch slips, gearing %d", gearing => {
    const teeth = gearTeeth(GEAR_RATIOS);
    const ratio = [9, 8.6, 6.7, 5.4, 4.48, 3.92, 3.44, 3.06, 2.59];
    for (gear = 0; gear <= 8; gear++) {
      state.tick += 7;
      sound.ctx.currentTime += 1 / 60;
      const s = gear ? 1 : -1;
      const rotors = { tick: state.tick, omega: [0,0,48*s,72*s], loaded: [1,1,1,0] };
      sound.update(state, 1, sim, 16, false, false, 0, "cockpit", 0, null, 1, null, 0, null, { rotors, gearing });
      const hz = 60 / (2 * Math.PI), pair = hz * ratio[gear] * (1 + .02 * gearing);
      expect(sound.gearPitch.value).toBeCloseTo(teeth[gear] * pair);
      expect(sound.gearPinionPitch.value).toBeCloseTo(hz * 36);
      expect(sound.gearShaftFreq.value).toBeCloseTo(pair);
      expect(sound.revTarget).toBe(sim.rpm());
      expect(sound.gearLevel.value).toBeGreaterThan(0);
    }
  });

  it.each([false, true])("uses observed AR-01 shafts during launch with reverse=%s", async reverse => {
    const wasm = readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url));
    const car = await Sim.instantiate(new WebAssembly.Module(wasm));
    const wet = reverse, gearing = reverse ? 2 : -2;
    car.loadTrack(flatOval(), wet);
    car.setSetup({ wing: 0, bias: 0, gearing });
    const rotors = new RotorTelemetry();
    const launchGear = reverse ? 0 : 1;
    const ratio = (reverse ? 9 : 8.6) * (1 + .02 * gearing);
    let readings = 0, disagreement = 0;
    // Wet reverse takes over two seconds under the keyboard pedal cap
    // to reach 2 m/s. Include the fully rolling part of the manoeuvre.
    const ticks = reverse ? 1600 : 1100;
    for (let i = 0; i < ticks; ++i) {
      const hold = i < 400;
      const throttle = hold ? 0 : reverse ? 22000 : 65535;
      const brake = hold ? 65535 : 0;
      car.step(0, throttle, brake, reverse && i === 320 ? FLAG.SHIFT_DOWN : 0);
      const frame = car.state();
      rotors.observe(frame, car, { throttle, brake }, 1 / 400, +wet);
      if (i % 8) continue;
      sound.ctx.currentTime += .02;
      sound.update(frame, throttle / 65535, car, 20, false, false, brake / 65535, "cockpit", +wet,
        null, 1, null, 0, null, { rotors, gearing });
      if (hold) continue;
      expect(car.gear()).toBe(launchGear);
      if (frame.speed < 2) continue;
      const rear = Math.abs(car.wheelOmega(2) + car.wheelOmega(3)) / (4 * Math.PI);
      // Web Audio suppresses consecutive targets within 0.1 percent.
      const expected = Math.max(40, rear * ratio * 11);
      expect(Math.abs(sound.gearPitch.value - expected) / expected).toBeLessThan(.00101);
      expect(sound.gearLevel.value).toBeGreaterThan(0);
      disagreement = Math.max(disagreement, Math.abs(car.rpm() - rear * ratio * 60));
      ++readings;
    }
    expect(readings).toBeGreaterThan(8);
    expect(disagreement).toBeGreaterThan(100);
  });

  it("averages signed rear shaft speeds, omits detached tyres and mutes stalled pairs", () => {
    const turn = (rr, rl, partFlags = 0) => {
      state.tick += 7;
      sound.ctx.currentTime += 1 / 60;
      const rotors = { tick: state.tick, omega: [70,50,rr,rl] };
      sound.update(state, .35, sim, 16, false, false, 0, "cockpit", 0, null, 1, null, 0, null, { rotors, partFlags });
      return sound.gearPinionPitch.value;
    };
    expect(turn(-40,120)).toBeCloseTo(40*36/(2*Math.PI));
    expect(turn(NaN,120,1<<12)).toBeCloseTo(120*36/(2*Math.PI));
    expect(turn(-85,NaN,1<<13)).toBeCloseTo(85*36/(2*Math.PI));
    expect(sound.gearLevel.value).toBeGreaterThan(0);
    for (const v of [[0,0],[-120,120],[80,90,3<<12]]) {
      turn(...v);
      expect(sound.gearLevel.value).toBe(0);
    }
    state.speed = 0;
    turn(80,90);
    expect(sound.gearLevel.value).toBe(0);
  });

  it("keeps the grid quiet with live shaft telemetry and safely drops invalid setup offsets", () => {
    gear = 1;
    const step = (onGrid, gearing) => {
      state.tick += 7;
      sound.ctx.currentTime += 1 / 60;
      const rotors = { tick: state.tick, omega: [0,0,60,60] };
      sound.update(state, 1, sim, 16, onGrid, false, 0, "cockpit", 0, null, 1, null, 0, null,
        { rotors, allowRevOnGrid: onGrid, gridRpm: 7300, gearing });
    };
    step(true, 3);
    expect(sound.gearLevel.value).toBe(0);
    expect(sound.revTarget).toBe(7300);
    for (const invalid of [-4, 4, .5, NaN, "1"]) {
      step(false, invalid);
      expect(sound.gearPitch.value).toBeCloseTo(60 * 8.6 * gearTeeth()[1] / (2 * Math.PI));
      expect(sound.gearLevel.value).toBeGreaterThan(0);
    }
  });

  it("gives each real downshift one blip proportional to the shaft speed jump", () => {
    const blip = new Param();
    const start = vi.spyOn(blip, "setValueAtTime");
    const fall = vi.spyOn(blip, "linearRampToValueAtTime");
    sound.engine = {parameters: new Map([["shiftBlip", blip]])};
    sound.setGearRatios([0, 15, 10, 9, 8]);
    function cut(from, to) {
      sound.ctx.currentTime += .5;
      sound._shiftFromGear = from;
      sound._shiftToGear = to;
      start.mockClear();
      fall.mockClear();
      sound.shiftCut(true);
      const ramps = fall.mock.calls;
      expect(ramps).toHaveLength(1);
      expect(ramps[0][0]).toBe(0);
      const peak = Math.max(...start.mock.calls.map(([v]) => v));
      expect(peak).toBeLessThanOrEqual(1);
      expect(peak).toBeGreaterThan(.5);
      expect(blip.value).toBe(0);
      return [peak, ramps[0][1]-sound.ctx.currentTime, sound._shiftLash];
    }
    const close = cut(4,3), wide = cut(2,1), skipped = cut(4,1);
    for (let i=0; i<3; ++i) {
      expect(wide[i]).toBeGreaterThan(close[i]);
      expect(skipped[i]).toBeGreaterThanOrEqual(wide[i]);
    }
    expect(skipped[1]).toBeLessThan(.07);
    expect(cut(undefined,undefined)[0]).toBe(1);
  });

  it("preserves old replay, stale, incomplete and customized reverse cues", () => {
    gear = 0;
    const ratios = [-10, ...GEAR_RATIOS.slice(1)];
    sound.setGearRatios(ratios);
    const turn = (omega, age = 0) => {
      state.tick += 7;
      sound.ctx.currentTime += 1 / 60;
      const rotors = omega && { tick: state.tick - age, omega };
      sound.update(state, .4, sim, 16, false, false, 0, "cockpit", 0, null, .75, null, 0, null, { rotors });
      return [sound.gearPitch.value, sound.gearPinionPitch.value];
    };
    const old = turn(null);
    expect(old[0]).toBeCloseTo(.75 * gearTeeth(ratios)[0] * sim.rpm() / 60);
    expect(old[1]).toBeCloseTo(.75 * 36 * state.speed / (2 * Math.PI * .33));
    expect(turn([0,0,60,60], 1)).toEqual(old);
    expect(turn([0,0,60,Infinity])).toEqual(old);
    expect(turn([0,0,null,0])).toEqual(old);
    expect(turn([0,0,-60,-60])[0]).toBeCloseTo(.75 * gearTeeth(ratios)[0] * 600 / (2*Math.PI));
  });

  it("puts the exhaust behind the airbox at the driver's ear and clears that path outside", () => {
    // This minimal context omits DelayNode. Observe the actual
    // automation when its optional outlet parameter is available.
    sound.outlet = new Param();
    for (const camera of ["cockpit","tcam","helmet","chase","cockpit","tv"]) {
      state.tick += 7;
      sound.update(state, 1, sim, 16, false, false, 0, camera);
      const seated = camera === "cockpit" || camera === "helmet";
      expect(sound.outlet.value).toBeCloseTo(seated ? .0028 : 0, 6);
    }
  });

  it("softens the upper-gear cockpit resonance most on lift without moving the mesh note", () => {
    const teeth = gearTeeth(GEAR_RATIOS);
    state.speed = 68;
    function drive(camera, pedal) {
      state.tick += 7;
      sound.update(state, pedal, sim, 16, false, false, 0, camera);
      expect(sound.gearPitch.value).toBeCloseTo(sim.rpm() * teeth[gear] / 60);
      expect(sound.gearLevel.value).toBeGreaterThan(0);
      return sound.gearCaseGain.value;
    }
    gear = 4;
    const lower = drive("cockpit", 1);
    gear = 5;
    const middle = drive("cockpit", 1);
    expect(middle).toBeLessThan(lower);
    for (gear = 6; gear <= 8; ++gear) {
      const loaded = drive("cockpit", 1);
      const coast = drive("cockpit", 0);
      expect(loaded).toBeLessThan(middle);
      expect(lower - loaded).toBeGreaterThan(5);
      expect(lower - coast).toBeGreaterThan(7);
      expect(coast).toBeLessThan(loaded);
      expect(drive("helmet", 0)).toBeCloseTo(coast);
      expect(drive("chase", 0)).toBeCloseTo(lower);
    }
  });

  it("locks the intake to the physical engine cycle and changes the load and cockpit balance", () => {
    sound.update(state, 1, sim);
    expect(sound.playbackRates).toHaveLength(2);
    for (const rate of sound.playbackRates) expect(rate.value).toBeCloseTo(9600 / 3600);
    const pipe = sound.pipeLevel.value, induction = sound.induction.value;
    sound.update(state, 1, sim, 16, false, false, 0, "cockpit");
    expect(sound.pipeLevel.value).toBeLessThan(pipe);
    expect(sound.induction.value).toBeGreaterThan(induction);
    sound.update(state, 0, sim, 16, false, false, .75);
    expect(sound.induction.value).toBe(0);
    expect(sound.brakes.level.value).toBeGreaterThan(0);
  });

  it("keeps pressure and runner state continuous across render quanta at multiple sample rates", () => {
    for (const rate of [32000,44100,48000,96000]) {
      const n = rate / 2;
      const pipe = new Float32Array(n), intake = new Float32Array(n);
      const a = new Float32Array(n), b = new Float32Array(n);
      const rpm = Float32Array.from(pipe, (_, i) => 900 + i * 6700 / n);
      const load = Float32Array.from(pipe, (_, i) => 1 - i / n);
      new Combustion(rate).render(pipe, intake, rpm, load);
      const block = new Combustion(rate);
      for (let i = 0; i < n; i += 128) {
        block.render(a.subarray(i,i+128), b.subarray(i,i+128), rpm.subarray(i,i+128), load.subarray(i,i+128));
      }
      expect(a.every((x,i) => x === pipe[i] && Math.abs(x) < 10)).toBe(true);
      expect(b.every((x,i) => x === intake[i] && Math.abs(x) < 10)).toBe(true);
      expect(a.some(x => x > 0.3)).toBe(true);
      expect(b.some(x => x > 0.3)).toBe(true);
    }
  });

  it("follows a passing car only in TV view and restores the mix after a camera change", () => {
    state.pos = [0,0,0];
    state.linVel = [40,0,0];
    const pass = (x, mode) => sound.update(state, .8, sim, 16, false, false, 0, mode, 1, {x,y:2,z:0});
    pass(50,"tv");
    expect(sound.revTarget).toBeGreaterThan(6000);
    expect(sound.distanceGain.value).toBeLessThan(1);
    expect(sound.spray.level.value).toBeGreaterThan(0);
    pass(-50,"tv");
    expect(sound.revTarget).toBeLessThan(6000);
    pass(20,"chase");
    expect(sound.revTarget).toBe(6000);
    expect(sound.distanceGain.value).toBe(1);
  });

  it("bounds stored mix values and keeps tire, exhaust and master controls independent", () => {
    sound.setMix({master:Infinity, exhaust:-.2, tires:1.5, gears:0});
    expect(sound.mix.master).toBe(MIX.master);
    expect(sound.channels.exhaust.gain.value).toBe(0);
    expect(sound.channels.tires.gain.value).toBe(1);
    expect(sound.channels.gears.gain.value).toBe(0);
    sound.setMix(MIX);
    expect(sound.mix).toEqual(MIX);
  });

  it("routes one locked tire to the driver's side and drops its scrub when unloaded", () => {
    state.wheels[1].slipRatio = -1;
    sound.update(state, 0, sim);
    const [left, right] = sound.tires;
    expect(left.howl.level.value).toBeGreaterThan(0);
    expect(right.howl.level.value).toBe(0);
    expect(left.rub.frequency.value).toBeLessThan(right.rub.frequency.value);
    state.wheels[1].compression = 0;
    sound.update(state, 0, sim);
    expect(left.rub.level.value).toBe(0);
    expect(left.howl.level.value).toBe(0);
  });

  it("tracks kerb travel and the off-track bed without a false thump on reset", () => {
    sound.update(state, 1, sim);
    const bump = sound.tires[2].bump.level;
    expect(bump.value).toBe(0);
    state.wheels[3].compression += .04;
    sound.update(state, 1, sim, 16, false, true);
    expect(bump.value).toBeGreaterThan(0);
    expect(sound.gravel.level.value).toBeGreaterThan(0);
    state.tick = 1;
    state.wheels[3].compression = .05;
    sound.update(state, 1, sim);
    expect(bump.value).toBe(0);
    expect(sound.gravel.level.value).toBe(0);
  });

  it("lets a broken engine die in a standing wreck, and only there", () => {
    const engine = () => sound.ownSource.gain.value, loud = engine();
    expect(loud).toBeGreaterThan(0.4);
    const stand = (engineDamage, speed, gas = 0) => { state.speed = speed; for (let i = 0; i < 40; i++) { sound.setDamageState(0, 0.5, engineDamage, speed); sound.update(state, gas, sim); } };
    stand(0.3, 0); expect(engine()).toBe(loud);
    stand(0.7, 12); expect(engine()).toBe(loud);
    stand(0.7, 0); expect(engine()).toBe(0);
    stand(0.7, 0, 0.9); expect(engine()).toBe(loud); // it can still be driven away
    stand(0.7, 0); stand(0, 0); expect(engine()).toBe(loud); // repaired
  });

  it("triggers one shift per engagement and a finite overrun on a progressive lift", () => {
    const shift = vi.spyOn(sound, "shiftCut");
    const burst = vi.spyOn(sound, "burst");
    for (const pedal of [1,.4,.2,.08,0,0]) sound.update(state, pedal, sim);
    expect(burst).toHaveBeenCalledTimes(1);
    gear = 2;
    sound.update(state, 0, sim);
    sound.update(state, 0, sim);
    expect(shift).toHaveBeenCalledExactlyOnceWith(true);
    gear = 3;
    sound.update(state, 1, sim);
    expect(shift).toHaveBeenLastCalledWith(false);
  });

  it("silences a paused replay and resumes a new gear without a false engagement", () => {
    const shift = vi.spyOn(sound, "shiftCut");
    sound.update(state,1,sim);
    sound.setStill(true);
    expect(sound.playback.gain.value).toBe(0);
    gear = 2;
    sound.setStill(false);
    sound.update(state,0,sim);
    expect(shift).not.toHaveBeenCalled();
    expect(sound.muted).toBe(false);
    expect(sound.playback.gain.value).toBe(1);
  });

  it("never queues stale events while suspended or muted", () => {
    sound.update(state, 1, sim);
    const burst = vi.spyOn(sound, "burst");
    const ctx = sound.ctx;
    ctx.state = "suspended";
    gear = 2;
    sound.update(state, 0, sim);
    sound.impact(1);
    sound.start();
    expect(ctx.resume).toHaveBeenCalledOnce();
    expect(sound.toggleMute()).toBe(true);
    expect(sound.master.gain.value).toBe(0);
    sound.update(state, 1, sim);
    sound.shiftCut();
    gear = 1;
    expect(sound.toggleMute()).toBe(false);
    sound.update(state, 0, sim);
    expect(burst).not.toHaveBeenCalled();
    expect(sound.ctx).toBe(ctx);
  });

  it("keeps limiter modulation bounded and recovers from corrupt telemetry", () => {
    sound.update(state, 1, {rpm: () => 7500});
    expect(sound.depth.value).toBeGreaterThan(0);
    expect(sound.limiter.value + sound.depth.value).toBeCloseTo(1);
    state.wheels[1].slipRatio = Infinity;
    state.wheels[2].compression = NaN;
    state.speed = NaN;
    sound.update(state, NaN, {rpm: () => NaN, tireTemp: () => NaN}, NaN);
    expect(sound.depth.value).toBe(0);
    expect(sound.wind.level.value).toBe(0);
  });

  it("hears a backward slide in first gear at the correct wheel, excluding a lifted tyre", () => {
    gear = 1;
    state.linVel = [0,0,-30];
    state.wheels[1].slipRatio = 1;  // front left stopped
    state.wheels[2].slipRatio = -.9; // rear right spinning faster
    sound.update(state, 0, sim, 16, false, false, .9);
    expect([...sound._cornerLocks]).toEqual([1,0,0,0]);
    expect([...sound._cornerRolls]).toEqual([0,1,1,1]);
    sim.tireLoad = i => i === 1 ? 0 : 1800;
    sound.update(state, 0, sim, 16, false, false, .9);
    expect([...sound._cornerLocks]).toEqual([0,0,0,0]);
    expect(sound._cornerSlips[0]).toBe(0);
    expect(sound._cornerSlips[3]).toBeGreaterThan(0);
  });

  it("drives audio-rate front threshold shudder, drops disc squeal on lockup, and pans kerb knocks L/R independently", () => {
    // Threshold braking at -0.14 dry slip: front LFO shudder active, disc still rolling so brake squeal present
    state.wheels[1].slipRatio = -0.14; // driver FL (pos[0] > 0 -> index 1 when slots are right-first)
    sound.update(state, 0, sim, 16, false, false, 0.8);
    expect(sound.tires[0].shudder.value).toBeGreaterThan(0.05);
    expect(sound.tires[1].shudder.value).toBe(0);
    expect(sound.brakes.level.value).toBeGreaterThan(0.02);

    // Full front lockup: rolling-gated disc squeal & pad scrape drop to 0 while earlier lockup rasp surges
    state.wheels[0].slipRatio = -1.0;
    state.wheels[1].slipRatio = -1.0;
    sound.update(state, 0, sim, 16, false, false, 0.9);
    expect(sound.brakes.level.value).toBe(0);
    expect(sound.brakePad.level.value).toBe(0);
    expect(sound.tires[0].shudder.value).toBe(0);

    // Independent stereo left/right kerb knocks in the same frame
    state.wheels[0].slipRatio = 0;
    state.wheels[1].slipRatio = 0;
    const knockSpy = vi.spyOn(sound, "knock");
    sound.update(state, 1, sim, 16);
    state.wheels[0].compression += 0.04; // driver FR (side 1)
    state.wheels[1].compression += 0.04; // driver FL (side 0)
    sound.update(state, 1, sim, 16);
    expect(knockSpy).toHaveBeenCalledTimes(2);
    expect(knockSpy.mock.calls[0][3]).toBe(sound.roadStereo[0]);
    expect(knockSpy.mock.calls[1][3]).toBe(sound.roadStereo[1]);
    expect(sound.roadStereo[0].pan.value).toBeCloseTo(-0.65, 5);
    expect(sound.roadStereo[1].pan.value).toBeCloseTo(0.65, 5);

    // Graceful fallback when AudioContext lacks createStereoPanner
    vi.stubGlobal("AudioContext", class extends SilentContext { createStereoPanner = undefined; });
    const mono = new EngineAudio();
    mono.start();
    expect(mono.roadStereo).toEqual([mono.channels.road, mono.channels.road]);
    expect(() => mono.update(state, 0, sim, 16, false, false, 0.5)).not.toThrow();
  });

  it("drives visceral locked-slick tear & carcass throb on lockup and resets cleanly when unloaded", () => {
    state.wheels[1].slipRatio = -0.95; // driver FL locked
    sound.update(state, 0, sim, 16, false, false, 0.85);
    const [fl, fr] = sound.tires;
    expect(fl.lockTear.level.value).toBeGreaterThan(0.15);
    expect(fl.lockTear.fm1.value).toBeGreaterThan(50);
    expect(fl.lockThrob.level.value).toBeGreaterThan(0.05);
    expect(fr.lockTear.level.value).toBe(0);
    expect(fr.lockThrob.level.value).toBe(0);
    state.wheels[1].compression = 0;
    sound.update(state, 0, sim, 16, false, false, 0.85);
    expect(fl.lockTear.level.value).toBe(0);
    expect(fl.lockThrob.level.value).toBe(0);
  });

  it("wires ar01-brakes AudioWorklet without fallback double-play and maps right-first wheels accurately", async () => {
    const modules = [];
    const created = [];
    class FakeWorkletNode {
      constructor(_, name) {
        this.name = name;
        this.parameters = new Map();
        const names = name === "ar01-four"
          ? ["rpm", "load"]
          : ["brake", "speed", "rollL", "rollR", "loadL", "loadR", "heatL", "heatR",
             "preLockL", "preLockR", "wetness", "surface", "cockpit", "doppler"];
        for (const k of names) this.parameters.set(k, new Param());
        created.push(this);
      }
      connect(dest) { return dest; }
      disconnect() {}
    }
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    vi.stubGlobal("AudioContext", class extends SilentContext {
      audioWorklet = { addModule: vi.fn(async url => { modules.push(String(url)); }) };
    });

    const live = new EngineAudio();
    live.start();
    await live.ready;
    expect(modules.some(u => u.includes("brakes.js"))).toBe(true);
    expect(live.brakeWorklet?.name).toBe("ar01-brakes");
    expect(live.brakeLoop).toBeUndefined();
    expect(live.brakeFallbackGate.gain.value).toBe(0);

    // RIGHT_FIRST layout (wheels[0].pos[0] = -0.84 -> FR, wheels[1].pos[0] = +0.84 -> FL)
    state.wheels[0].slipRatio = -0.10; // FR rolling
    state.wheels[1].slipRatio = -0.95; // FL locked
    live.update(state, 0, sim, 16, false, false, 0.85, "cockpit", 0.5, null, 1, [0.32, 0.78, 0.2, 0.2]);
    const bp = live.brakeWorklet.parameters;
    expect(bp.get("brake").value).toBeCloseTo(0.85);
    expect(bp.get("rollL").value).toBeCloseTo(0.05);
    expect(bp.get("rollR").value).toBeCloseTo(0.90);
    expect(bp.get("heatL").value).toBeCloseTo(0.78);
    expect(bp.get("heatR").value).toBeCloseTo(0.32);
    expect(bp.get("cockpit").value).toBe(1);
    expect(bp.get("wetness").value).toBeCloseTo(0.5);

    // Only a valid live measurement overrides the legacy pedal and visual heat.
    state.wheels[1].slipRatio = -.18;
    const rotors = { pressure: 0, heat: [.88,.12,.17,.27] };
    const read = (brake, source) => live.update(state, 0, sim, 16, false, false, brake,
      "cockpit", 0, null, 1, [.32,.78,.2,.2], 0, null, { rotors:source });
    read(.9, rotors);
    expect(bp.get("brake").value).toBe(0);
    expect(bp.get("preLockL").value).toBe(0);
    expect(bp.get("heatL").value).toBeCloseTo(.12);
    expect(bp.get("heatR").value).toBeCloseTo(.88);
    rotors.pressure = .23;
    read(0, rotors);
    expect(bp.get("brake").value).toBeCloseTo(.23);
    expect(bp.get("preLockL").value).toBeGreaterThan(.5);
    state.wheels[1].slipRatio = -.95;
    read(.85, null);
    expect(bp.get("brake").value).toBeCloseTo(.85);
    expect(bp.get("heatL").value).toBeCloseTo(.78);

    // Internal rolling-energy thermal model heats rolling corner, freezes locked corner, cools faster in wet
    const dryHeatStart = live.brakeHeat[1];
    live.update(state, 0, sim, 100, false, false, 0.9, "cockpit", 0);
    expect(live.brakeHeat[1]).toBeGreaterThan(dryHeatStart); // FR rolling -> heats up
    expect(live.brakeHeat[0]).toBeLessThan(0.78);            // FL locked -> cools, never heats
    const beforeWet = live.brakeHeat[1];
    live.update(state, 0, sim, 100, false, false, 0, "cockpit", 1);
    expect(live.brakeHeat[1]).toBeLessThan(beforeWet);

    // No double-chop: live ar01-four Combustion worklet handles spark cuts, so sine AM depth stays 0
    live.update(state, 1, { rpm: () => 7550, gear: () => 4, tireTemp: () => 85 }, 16, false, false, 0, "chase");
    expect(live.depth.value).toBe(0);
    expect(live.limiter.value).toBe(1);
  });

  it("places tcam audio mix cleanly between chase and cockpit across exhaust, intake, gearbox, wind, and helmetWind", () => {
    const hiState = {
      tick: 400, speed: 58, quat: [0, 0, 0, 1],
      wheels: [-.84, .84, -.84, .84].map(x => ({
        pos: [x, 0, 0], compression: .05, slipAngle: 0, slipRatio: 0,
      })),
    };
    const hiSim = { rpm: () => 6200, gear: () => 4, tireTemp: () => 85 };

    const sampleCam = (cam) => {
      sound.update(hiState, 0.9, hiSim, 16, false, false, 0, cam);
      return {
        pipeLevel: sound.pipeLevel.value,
        induction: sound.induction.value,
        gearLevel: sound.gearLevel.value,
        wind: sound.wind.level.value,
        helmetWindL: sound.windStereo[0].level.value,
        helmetWindR: sound.windStereo[1].level.value,
      };
    };

    const chase = sampleCam("chase");
    const tcam = sampleCam("tcam");
    const cockpit = sampleCam("cockpit");

    const between = (val, a, b) => val > Math.min(a, b) && val < Math.max(a, b);
    expect(between(tcam.pipeLevel, chase.pipeLevel, cockpit.pipeLevel)).toBe(true);
    expect(between(tcam.induction, chase.induction, cockpit.induction)).toBe(true);
    expect(between(tcam.gearLevel, chase.gearLevel, cockpit.gearLevel)).toBe(true);
    expect(between(tcam.wind, chase.wind, cockpit.wind)).toBe(true);
    expect(between(tcam.helmetWindL, chase.helmetWindL, cockpit.helmetWindL)).toBe(true);
    expect(between(tcam.helmetWindR, chase.helmetWindR, cockpit.helmetWindR)).toBe(true);
  });

  it("keeps Combustion ignition-cut rev limiter deterministic, buffer-size invariant, and strictly gated on rpm > 7420 && load > 0.25", () => {
    for (const rate of [44100, 48000, 96000]) {
      const n = Math.round(rate * 0.25);
      const rpm = new Float32Array(n).fill(7550);
      const load = new Float32Array(n).fill(0.9);

      // (a) Deterministic bit-exact output across two instances & across 128-sample vs full-buffer quanta
      const fullPipe = new Float32Array(n), fullIn = new Float32Array(n);
      const dupPipe = new Float32Array(n), dupIn = new Float32Array(n);
      const blkPipe = new Float32Array(n), blkIn = new Float32Array(n);

      const engA = new Combustion(rate);
      const engB = new Combustion(rate);
      const engBlk = new Combustion(rate);

      engA.render(fullPipe, fullIn, rpm, load);
      engB.render(dupPipe, dupIn, rpm, load);
      for (let i = 0; i < n; i += 128) {
        const end = Math.min(n, i + 128);
        engBlk.render(blkPipe.subarray(i, end), blkIn.subarray(i, end), rpm.subarray(i, end), load.subarray(i, end));
      }

      expect(dupPipe.every((x, i) => x === fullPipe[i] && Number.isFinite(x) && Math.abs(x) < 10)).toBe(true);
      expect(dupIn.every((x, i) => x === fullIn[i] && Number.isFinite(x) && Math.abs(x) < 10)).toBe(true);
      expect(blkPipe.every((x, i) => x === fullPipe[i])).toBe(true);
      expect(blkIn.every((x, i) => x === fullIn[i])).toBe(true);

      // (b) Limiter cut/pop activation above 7420 RPM && load > 0.25
      const initialCutSeed = new Combustion(rate).cutSeed;
      expect(engA.cutSeed).not.toBe(initialCutSeed);
      let sawPop = false;
      const probe = new Combustion(rate);
      const pOut = new Float32Array(128), iOut = new Float32Array(128);
      for (let k = 0; k < 40; k++) {
        probe.render(pOut, iOut, [7550], [0.9]);
        if (probe.popEnergy > 0.2) sawPop = true;
      }
      expect(sawPop).toBe(true);

      // (c) Zero cuts when load <= 0.25 OR rpm < 7400
      for (const [rVal, lVal] of [[7550, 0.25], [7550, 0], [7350, 1.0], [7400, 0.9]]) {
        const calm = new Combustion(rate);
        const startSeed = calm.cutSeed;
        let maxUnburned = 0, maxPop = 0;
        for (let k = 0; k < 20; k++) {
          calm.render(pOut, iOut, [rVal], [lVal]);
          maxUnburned = Math.max(maxUnburned, calm.unburned);
          maxPop = Math.max(maxPop, calm.popEnergy);
        }
        expect(calm.cutSeed).toBe(startSeed);
        expect(maxUnburned).toBe(0);
        expect(maxPop).toBe(0);
      }
    }
  });

  it("weights kerbFlutter by L/R compression asymmetry and decouples gearbox pinion from gear shifts", () => {
    // Warm up wasDriving
    sound.update(state, 0.8, sim, 16);
    // Symmetrical tarmac crest (all 4 wheels jump equally) -> bump fires, kerbFlutter stays silent!
    for (let i = 0; i < 4; i++) state.wheels[i].compression += 0.035;
    sound.update(state, 0.8, sim, 16);
    expect(sound.tires[0].bump.level.value).toBeGreaterThan(0);
    expect(sound.kerbFlutter[0].level.value).toBe(0);
    expect(sound.kerbFlutter[1].level.value).toBe(0);

    // Let symmetrical crest rumble decay cleanly on flat tarmac, then test isolated left kerb strike
    for (let k = 0; k < 15; k++) sound.update(state, 0.8, sim, 30);
    expect(sound.tires[1].rumble).toBeLessThan(0.05);
    state.wheels[1].compression += 0.04; // driver FL
    state.wheels[3].compression += 0.04; // driver RL
    sound.update(state, 0.8, sim, 16);
    expect(sound.kerbFlutter[0].level.value).toBeGreaterThan(0);
    expect(sound.kerbFlutter[1].level.value).toBe(0);

    // Gearbox kinematics: gearPinionPitch follows wheel speed independently of gear/RPM,
    // while gearPitch steps with engine RPM across shifts.
    sound.update(state, 0.8, { rpm: () => 7200, gear: () => 2, tireTemp: () => 80 }, 16);
    const pinionG2 = sound.gearPinionPitch.value;
    const meshG2 = sound.gearPitch.value;
    sound.update(state, 0.8, { rpm: () => 5600, gear: () => 3, tireTemp: () => 80 }, 16);
    expect(sound.gearPinionPitch.value).toBeCloseTo(pinionG2, 4);
    // The note of the gear pair steps by engine speed times teeth, and the teeth follow the ratios
    const teeth = gearTeeth(GEAR_RATIOS);
    expect(sound.gearPitch.value / meshG2).toBeCloseTo((5600 * teeth[3]) / (7200 * teeth[2]), 2);
    for (let g = 2; g < teeth.length; g++) expect(teeth[g]).toBeGreaterThan(teeth[g - 1]);
  });
});

function brakeParams(over = {}) {
  return {
    brake: [0.78], speed: [36], rollL: [0.92], rollR: [0.92],
    loadL: [1.1], loadR: [1.1], heatL: [0.48], heatR: [0.48],
    preLockL: [0.35], preLockR: [0.35], wetness: [0], surface: [1],
    cockpit: [0], doppler: [1], ...over,
  };
}

function stats(l, r) {
  let peak = 0, sL = 0, sR = 0, sLR = 0, mL = 0, mR = 0, maxJump = 0, bad = 0;
  for (let i = 0; i < l.length; i++) {
    if (!Number.isFinite(l[i]) || !Number.isFinite(r[i])) { bad++; continue; }
    peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
    sL += l[i] * l[i]; sR += r[i] * r[i]; sLR += l[i] * r[i];
    mL += l[i]; mR += r[i];
    if (i > 0) maxJump = Math.max(maxJump, Math.abs(l[i] - l[i - 1]), Math.abs(r[i] - r[i - 1]));
  }
  const n = l.length;
  const rmsL = Math.sqrt(sL / n), rmsR = Math.sqrt(sR / n);
  const rms = Math.sqrt(0.5 * (sL + sR) / n);
  const corr = sL > 1e-12 && sR > 1e-12 ? sLR / Math.sqrt(sL * sR) : 1;
  return {
    peak, rmsL, rmsR, rms, maxJump, bad, corr,
    crestDb: rms > 1e-8 ? 20 * Math.log10(peak / rms) : 0,
    dc: Math.max(Math.abs(mL / n), Math.abs(mR / n)),
  };
}

function hfRatio(buf, sr, splitHz) {
  // Bilinear TPT 1-pole crossover so splitHz cutoff is exact across 32–96 kHz
  const g = Math.tan(Math.PI * splitHz / sr);
  const f = g / (1 + g);
  let s = 0, hiE = 0, totE = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = (buf[i] - s) * f;
    const lp = v + s;
    s = lp + v;
    const hp = buf[i] - lp;
    hiE += hp * hp;
    totE += buf[i] * buf[i];
  }
  return totE > 1e-12 ? hiE / totE : 0;
}

describe("AR-01 BrakeSynth physical DSP", () => {
  it("is bit-exact across 128-sample render quanta and sample-rate-invariant across 32–96 kHz", () => {
    const dryRms = [], dryCrest = [], dryHf = [], wetRms = [], wetHf = [], creepRms = [];
    for (const rate of [32000, 44100, 48000, 96000]) {
      const n = Math.round(rate * 0.6);
      const l1 = new Float32Array(n), r1 = new Float32Array(n);
      const l2 = new Float32Array(n), r2 = new Float32Array(n);
      const p = brakeParams();
      new BrakeSynth(rate).render(l1, r1, p);
      const blk = new BrakeSynth(rate);
      for (let i = 0; i < n; i += 128) {
        const end = Math.min(n, i + 128);
        blk.render(l2.subarray(i, end), r2.subarray(i, end), p);
      }
      expect(l2.every((x, i) => x === l1[i])).toBe(true);
      expect(r2.every((x, i) => x === r1[i])).toBe(true);

      const st = stats(l1, r1);
      expect(st.bad).toBe(0);
      expect(st.peak).toBeLessThan(0.95);
      expect(st.dc).toBeLessThan(0.002);
      expect(st.rms).toBeGreaterThan(0.015);
      dryRms.push(st.rms);
      dryCrest.push(st.crestDb);
      dryHf.push(hfRatio(l1, rate, 2000));

      // Wet boil-off SR invariance
      const sw = new BrakeSynth(rate);
      const pre = new Float32Array(Math.round(rate * 0.3));
      sw.render(pre, new Float32Array(pre.length), brakeParams({ brake: [0], speed: [45], wetness: [1] }));
      const wl = new Float32Array(n), wr = new Float32Array(n);
      sw.render(wl, wr, brakeParams({ brake: [0.8], speed: [38], wetness: [1], heatL: [0.65], heatR: [0.65] }));
      const wst = stats(wl, wr);
      expect(wst.bad).toBe(0);
      wetRms.push(wst.rms);
      wetHf.push(hfRatio(wl, rate, 3500));

      // Low-speed creep groan SR invariance across 32–96 kHz
      const sc = new BrakeSynth(rate);
      const crl = new Float32Array(n), crr = new Float32Array(n);
      sc.render(crl, crr, brakeParams({ brake: [0.55], speed: [2.5], preLockL: [0], preLockR: [0], cockpit: [1] }));
      const cst = stats(crl, crr);
      expect(cst.bad).toBe(0);
      creepRms.push(cst.rms);
    }
    const spread = arr => Math.max(...arr) / Math.min(...arr);
    expect(spread(dryRms)).toBeLessThan(1.18);
    expect(Math.max(...dryCrest) - Math.min(...dryCrest)).toBeLessThan(2.5);
    expect(Math.max(...dryHf) - Math.min(...dryHf)).toBeLessThan(0.14);
    expect(spread(wetRms)).toBeLessThan(1.18);
    expect(Math.max(...wetHf) - Math.min(...wetHf)).toBeLessThan(0.14);
    expect(spread(creepRms)).toBeLessThan(1.22);
  }, 30_000);

  it("stays silent at rest or zero brake, decays cleanly on release, and recovers from NaN/bad rates", () => {
    const s = new BrakeSynth(48000);
    const l = new Float32Array(4800), r = new Float32Array(4800);
    // speed === 0 with brake === 1 -> exact 0.0 silence (no stationary clamp pop!)
    s.render(l, r, brakeParams({ brake: [1], speed: [0] }));
    expect(stats(l, r).peak).toBe(0);

    // brake === 0 at high speed (fresh instance) -> exact 0.0 silence
    const sCoast = new BrakeSynth(48000);
    sCoast.render(l, r, brakeParams({ brake: [0], speed: [60] }));
    expect(stats(l, r).peak).toBe(0);

    // Engage then release -> decays cleanly within 300 ms, bowState returns to 0 (Layer 3 idles!), zero click spikes
    const runL = new Float32Array(24000), runR = new Float32Array(24000);
    s.render(runL.subarray(0, 9600), runR.subarray(0, 9600), brakeParams({ brake: [0.9], speed: [45] }));
    s.render(runL.subarray(9600), runR.subarray(9600), brakeParams({ brake: [0], speed: [45] }));
    expect(stats(runL.subarray(0, 9600), runR.subarray(0, 9600)).rms).toBeGreaterThan(0.015);
    expect(stats(runL.subarray(21600), runR.subarray(21600)).rms).toBeLessThan(1e-3);
    expect(stats(runL, runR).maxJump).toBeLessThan(0.65);
    expect(Math.abs(s.left.bowState)).toBeLessThan(1e-5);
    expect(Math.abs(s.right.bowState)).toBeLessThan(1e-5);

    // Sudden step lockup (rollL: 0.92 -> 0) stays click-free (bounded sample-to-sample jump)
    const stepS = new BrakeSynth(48000);
    const stL = new Float32Array(9600), stR = new Float32Array(9600);
    stepS.render(stL.subarray(0, 4800), stR.subarray(0, 4800), brakeParams({ brake: [0.85], speed: [40], rollL: [0.92] }));
    stepS.render(stL.subarray(4800), stR.subarray(4800), brakeParams({ brake: [0.85], speed: [40], rollL: [0] }));
    expect(stats(stL, stR).maxJump).toBeLessThan(0.65);

    // Corrupt NaN/Infinity telemetry + extreme constructor rates -> zero NaNs & full recovery!
    const corrupt = new BrakeSynth(48000);
    const cl = new Float32Array(512), cr = new Float32Array(512);
    corrupt.render(cl, cr, {
      brake: [NaN], speed: [Infinity], rollL: [-Infinity], rollR: [NaN],
      loadL: [NaN], loadR: [Infinity], heatL: [NaN], heatR: [NaN],
      preLockL: [NaN], preLockR: [NaN], wetness: [NaN], surface: [NaN],
      cockpit: [NaN], doppler: [0],
    });
    expect(stats(cl, cr).bad).toBe(0);
    const recL = new Float32Array(9600), recR = new Float32Array(9600);
    corrupt.render(recL, recR, brakeParams());
    expect(stats(recL, recR).bad).toBe(0);
    expect(stats(recL, recR).rms).toBeGreaterThan(0.015);

    for (const badRate of [0, NaN, -48000, Infinity]) {
      const b = new BrakeSynth(badRate);
      const bl = new Float32Array(1024), br = new Float32Array(1024);
      expect(() => b.render(bl, br, brakeParams())).not.toThrow();
      expect(stats(bl, br).bad).toBe(0);
    }
  });

  it("models asymmetric FL lockup stereo cutout, wet boil-off drying, creep groan, ABS chatter, cockpit voicing, and mono mixdown", () => {
    const SR = 48000;
    // 1. Asymmetric FL lockup (rollL = 0, rollR = 0.92) -> Right strongly dominates Left (> 10 dB cutout),
    //    while symmetric rolling braking is genuinely decorrelated stereo (|corr| < 0.60)
    const sLock = new BrakeSynth(SR);
    const ll = new Float32Array(SR), lr = new Float32Array(SR);
    sLock.render(ll, lr, brakeParams({ brake: [0.88], speed: [40], rollL: [0], rollR: [0.92], preLockL: [0], preLockR: [0.4] }));
    const stLock = stats(ll.subarray(SR / 4), lr.subarray(SR / 4));
    expect(stLock.rmsR).toBeGreaterThan(stLock.rmsL * 3.5);
    const sSym = new BrakeSynth(SR);
    const sl = new Float32Array(SR), srBuf = new Float32Array(SR);
    sSym.render(sl, srBuf, brakeParams({ brake: [0.88], speed: [40], rollL: [0.92], rollR: [0.92] }));
    expect(Math.abs(stats(sl.subarray(SR / 4), srBuf.subarray(SR / 4)).corr)).toBeLessThan(0.60);

    // 2. Wet rotor boil-off -> strong HF steam early, then dries into stronger dry carbon squeal
    const sWet = new BrakeSynth(SR);
    sWet.render(new Float32Array(SR * 0.5), new Float32Array(SR * 0.5),
      brakeParams({ brake: [0], speed: [48], wetness: [1], heatL: [0.7], heatR: [0.7] }));
    const wl = new Float32Array(SR * 2), wr = new Float32Array(SR * 2);
    sWet.render(wl, wr, brakeParams({ brake: [0.85], speed: [36], wetness: [1], heatL: [0.75], heatR: [0.75] }));
    const earlyAir = hfRatio(wl.subarray(0, SR * 0.35), SR, 4500);
    const lateAir = hfRatio(wl.subarray(SR * 1.4), SR, 4500);
    expect(earlyAir).toBeGreaterThan(lateAir * 1.3);

    // 3. Low-speed creep groan (2.5 m/s) -> tactile mid/high stick-slip with tiny sub-bass (< 8%)
    const sCreep = new BrakeSynth(SR);
    const crL = new Float32Array(SR), crR = new Float32Array(SR);
    sCreep.render(crL, crR, brakeParams({ brake: [0.55], speed: [2.5], preLockL: [0], preLockR: [0], cockpit: [1] }));
    const stCreep = stats(crL, crR);
    expect(stCreep.rms).toBeGreaterThan(0.005);
    expect(1 - hfRatio(crL, SR, 150)).toBeLessThan(0.15);

    // 4. Same pre-lock, only actual slip relief should add hydraulic valve pulses.
    const sNoAbs = new BrakeSynth(SR), sAbs = new BrakeSynth(SR);
    const naL = new Float32Array(SR), naR = new Float32Array(SR);
    const abL = new Float32Array(SR), abR = new Float32Array(SR);
    sNoAbs.render(naL, naR, brakeParams({ absEnabled:[1],absRelief:[0],preLockL:[.95],preLockR:[.95],speed:[32],cockpit:[1] }));
    sAbs.render(abL, abR, brakeParams({ absEnabled:[1],absRelief:[.95],preLockL:[.95],preLockR:[.95],speed:[32],cockpit:[1] }));
    expect(sNoAbs.left.valveCount).toBe(0);
    expect(sAbs.left.valveCount).toBeGreaterThan(10);
    expect(sAbs.left.valveCount).toBe(sAbs.right.valveCount);
    let diffE = 0;
    for (let i = 0; i < SR; i++) diffE += (abL[i] - naL[i]) ** 2;
    expect(Math.sqrt(diffE / SR)).toBeGreaterThan(0.005);
    // Pressure relief unloads the pads briefly. A louder continuous hiss
    // must not pass as valve movement or erase the rest of the stop.
    const level = stats(abL, abR).rms / stats(naL, naR).rms;
    expect(level).toBeGreaterThan(.83);
    expect(level).toBeLessThan(1);

    // 5. Cockpit vs Chase voicing: cockpit attenuates > 5.5 kHz air relative to open-air chase
    const sCock = new BrakeSynth(SR), sChase = new BrakeSynth(SR);
    const ckL = new Float32Array(SR), ckR = new Float32Array(SR);
    const chL = new Float32Array(SR), chR = new Float32Array(SR);
    sCock.render(ckL, ckR, brakeParams({ cockpit: [1] }));
    sChase.render(chL, chR, brakeParams({ cockpit: [0] }));
    expect(hfRatio(ckL, SR, 5500)).toBeLessThan(hfRatio(chL, SR, 5500) * 0.7);

    // 6. Mono output target (outL === outR) averages both corners rather than dropping Left
    const sMono = new BrakeSynth(SR);
    const mBuf = new Float32Array(SR / 2);
    sMono.render(mBuf, mBuf, brakeParams({ rollL: [0.92], rollR: [0] }));
    expect(stats(mBuf, mBuf).rms).toBeGreaterThan(0.01);

    // 7. Pressure/speed-windowed squeal & non-laser halt settle:
    //    Heavy high-speed stomp emphasizes authoritative sintered grind (higher RMS),
    //    while light trail braking near pit-lane / hairpin speed (8 m/s) keeps a subtle carbon shimmer
    //    with proportionally more high-frequency content. Real carbon brakes don't audibly squeal at
    //    racing speed from the cockpit, so the shimmer layer is fully gated off above ~18 m/s.
    const sStomp = new BrakeSynth(SR), sTrail = new BrakeSynth(SR);
    const stL2 = new Float32Array(SR), stR2 = new Float32Array(SR);
    const trL = new Float32Array(SR), trR = new Float32Array(SR);
    sStomp.render(stL2, stR2, brakeParams({ brake: [0.96], speed: [55], preLockL: [0], preLockR: [0], heatL: [0.6], heatR: [0.6] }));
    sTrail.render(trL, trR, brakeParams({ brake: [0.42], speed: [8], preLockL: [0], preLockR: [0], heatL: [0.65], heatR: [0.65] }));
    expect(stats(stL2, stR2).rms).toBeGreaterThan(stats(trL, trR).rms * 1.8);
    expect(hfRatio(trL.subarray(SR / 4), SR, 2200)).toBeGreaterThan(hfRatio(stL2.subarray(SR / 4), SR, 2200));
    expect(sTrail.left.bowState).toBeGreaterThan(0.01);
    const sFastTrail = new BrakeSynth(SR);
    sFastTrail.render(new Float32Array(SR / 2), new Float32Array(SR / 2),
      brakeParams({ brake: [0.42], speed: [36], preLockL: [0], preLockR: [0], heatL: [0.65], heatR: [0.65] }));
    expect(sFastTrail.left.bowState).toBeLessThan(1e-4);
    expect(sFastTrail.right.bowState).toBeLessThan(1e-4);

    // Final stop (1.6 -> 0 m/s under brake) produces subtle dry mechanical settle, NO loud synth laser spike
    const sStop = new BrakeSynth(SR);
    const stopN = Math.round(SR * 0.45);
    const spRamp = Float32Array.from({ length: stopN }, (_, i) => Math.max(0, 1.6 * (1 - i / (stopN * 0.6))));
    const stopL = new Float32Array(stopN), stopR = new Float32Array(stopN);
    sStop.render(stopL, stopR, brakeParams({ brake: [0.5], speed: spRamp, preLockL: [0], preLockR: [0], cockpit: [1] }));
    expect(stats(stopL.subarray(Math.round(stopN * 0.5)), stopR.subarray(Math.round(stopN * 0.5))).peak).toBeLessThan(0.32);
  }, 30_000);
});

describe("Grip at each contact patch", () => {
  function frame({ gas = 0, wet = 0, brake = .8, camera = "cockpit", ...extras } = {}) {
    state.tick += 7;
    sound.update(state, gas, sim, 16, false, false, brake, camera, wet, null, 1, null, 0, null, extras);
    return Array.from(sound._cornerBite);
  }
  it("makes room for the motor under sustained combined rear spin without burying a new front warning", () => {
    sound.setScene("drive");
    const gas=.8;
    for(const w of state.wheels.slice(2)) {
      w.slipAngle=.126;
      w.slipRatio=.115;
    }
    expect(frame({gas,brake:0})[2]).toBeGreaterThan(.2);
    const early=sound.tyreTrim.gain.value;
    for(const w of state.wheels.slice(2)) w.slipRatio=.315;
    const spinning=frame({gas,brake:0});
    expect(spinning.slice(2)).toEqual([0,0]);
    expect(sound.tyreTrim.gain.value).toBeLessThan(.65*early);
    state.wheels[0].slipRatio=-.115;
    frame({gas,brake:.4});
    expect(sound.tyreTrim.gain.value).toBeCloseTo(early);
    expect(sound._cornerPreLocks[1]).toBeGreaterThan(0);
    for(const w of state.wheels) w.slipRatio=0;
    expect(frame({gas,brake:0})[2]).toBeGreaterThan(.4);
  });

  it("routes a single measured lock onset after filtering unsupported corners in driver order", () => {
    sound.setScene("drive");
    sound.events.primed = true;
    const hits = vi.spyOn(sound.events, "hit").mockImplementation(() => {});
    for (const w of state.wheels) w.slipRatio = -.96;
    // Input order is FR, FL, RR, RL. The FL spring still has load over a crest.
    state.wheels[2].detached = true;
    state.wheels[3].contact = false;
    frame({ rotors: { tick: state.tick + 7, loaded: [1, 0, 1, 1], pressure: .7 } });
    expect([...sound._cornerLocks]).toEqual([0, 1, 0, 0]);
    expect(hits.mock.calls.filter(h => h[0] === "lockchirp").map(h => h[3])).toEqual([.68]);
  });

  it("keeps a handbrake lock on the rear axle even with no service brake pressure", () => {
    sound.setScene("drive");
    sound.events.primed = true;
    const hits = vi.spyOn(sound.events, "hit").mockImplementation(() => {});
    for (const w of state.wheels) w.slipRatio = -.96;
    frame({ handbrake: true, rotors: { pressure: 0 }, tireLoad: [1850, 1850, 0, 2100] });
    expect(hits.mock.calls.filter(h => h[0] === "lockchirp").map(h => h[3])).toEqual([-.51]);
    expect([...sound._cornerLocks]).toEqual([1, 1, 1, 0]); // raw RR has zero load
  });

  it("lets two established locks duck with the car under radio, preserving a new warning", () => {
    sound.setScene("drive");
    frame();
    sound.setRadioDuck(true);
    state.wheels[1].slipRatio = -.94;
    frame();
    expect(sound.tyreRadio.gain.value).toBeCloseTo(1.47); // one wheel
    state.wheels[2].slipRatio = -.94;
    frame({ tireLoad: [1800, 1800, 0, 1800] });
    expect(sound.tyreRadio.gain.value).toBeCloseTo(1.47); // one in the air
    frame();
    expect(sound.tyreRadio.gain.value).toBe(1);
    expect([...sound._cornerLocks]).toEqual([1, 0, 0, 1]);
    state.wheels[0].slipRatio = -.105;
    frame();
    expect(sound._cornerBite[1]).toBeGreaterThan(.5);
    expect(sound.tyreRadio.gain.value).toBeCloseTo(1.47); // FR starts to slip
    for (const w of state.wheels) w.slipRatio = -.99;
    frame();
    expect(sound.tyreRadio.gain.value).toBe(1);
    sound.setRadioDuck(false);
    sound.setRadioDuck(true); // call starts in mid-slide
    expect(sound.tyreRadio.gain.value).toBe(1);
    for (const w of state.wheels) w.slipRatio = 0;
    frame();
    expect(sound.tyreRadio.gain.value).toBeCloseTo(1.47);
    sound.setRadioDuck(false);
    expect(sound.tyreRadio.gain.value).toBe(1);
  });

  it("keeps rolling tyre scrub progressive below an actual slip warning", () => {
    sound.setScene("drive");
    const tireUtil = [.75, .75, .75, .75];
    frame({ tireUtil });
    expect([...sound._cornerSlips]).toEqual([0, 0, 0, 0]);
    state.wheels[1].slipRatio = -.049;
    frame({ tireUtil });
    expect(sound._cornerSlips[0]).toBeCloseTo(.049 / .12); // loaded, still rolling
    expect(sound._cornerSlips[0]).toBeLessThan(.58);
    expect(sound._cornerBite[0]).toBe(0);
    for (const wet of [0, 1]) {
      state.wheels[1].slipRatio = wet ? -.073 : -.096;
      state.wheels[0].slipAngle = .105;
      frame({ tireUtil: [.99, .99, 0, 0], wet });
      expect(sound._cornerSlips[0]).toBeGreaterThan(-state.wheels[1].slipRatio / .12);
      expect(sound._cornerSlips[1]).toBeGreaterThan(.105 / .136);
      expect(sound._cornerBite[0]).toBeGreaterThan(0);
      expect(sound._cornerBite[1]).toBeGreaterThan(0);
      state.wheels[1].slipRatio = -.12;
      frame({ tireUtil: [0, .99, 0, 0], wet });
      expect(sound._cornerSlips[0]).toBeCloseTo(1.12);
    }
  });

  it("wakes the brake worklet for a loaded handbrake lock after a long coast", () => {
    sound.setScene("drive");
    const rear = new Param();
    sound.brakeWorklet = { parameters: new Map([["rearLock", rear]]) };
    const hand = { handbrake: true, rotors: { pressure: 0 } };
    frame({ brake: .75 });
    sound.ctx.currentTime += 9;
    state.wheels[0].slipRatio = -.95; // FR does not use the handbrake
    state.wheels[2].slipRatio = -.95; // RR is in the air
    frame({ ...hand, tireLoad: [1850, 1850, 0, 2100] });
    expect(rear.value).toBe(0);
    expect(sound.brakeBranch.on).toBe(false);
    frame(hand);
    expect(rear.value).toBe(1);
    expect(sound.brakeBranch.on).toBe(true);
    // A continuing slide after release still has tyre rasp, but no caliper snatch.
    frame({ brake: 0 });
    expect(sound._cornerLocks[3]).toBe(1);
    expect(rear.value).toBe(0);
    sound.ctx.currentTime += 9;
    frame({ brake: 0 });
    expect(sound.brakeBranch.on).toBe(false);
    frame({ brake: .75 });
    expect(sound.brakeBranch.on).toBe(true);
    expect(rear.value).toBe(1);
  });

  it("combines equal simultaneous lock attacks in the same update without merging slip telemetry", () => {
    sound.setScene("drive");
    sound.events.primed = true;
    const hits = vi.spyOn(sound.events, "hit").mockImplementation(() => {});
    state.wheels[0].slipRatio = state.wheels[3].slipRatio = -.96;
    frame({ wet: .8 });
    expect(hits.mock.calls.filter(h => h[0] === "lockchirp").map(h => h[3])).toEqual([0]);
    expect([...sound._cornerLocks]).toEqual([0, 1, 1, 0]);
  });

  it.each([0, 1, 2, 3])("routes corner %i from either axle order before any full lock", c => {
    for (const reverse of [true, false]) {
      const index = reverse ? c ^ 1 : c;
      for (let i = 0; i < 4; i++) {
        state.wheels[i].pos[0] = ((reverse ? i ^ 1 : i) % 2 ? -.84 : .84);
        state.wheels[i].slipRatio = i === index ? -.101 : -.065;
      }
      for (const camera of ["cockpit", "chase", "tcam"]) {
        const gain = frame({ camera });
        expect(gain[c]).toBeGreaterThan(.85);
        expect(gain.filter(x => x > 0)).toHaveLength(1);
        expect(sound._cornerLocks[c]).toBe(0);
        expect(sound.tires[c].bite.level.value).toBeGreaterThan(0);
      }
      state.wheels[index].slipRatio = -.96;
      expect(frame()[c]).toBe(0);
      expect(sound._cornerLocks[c]).toBe(1);
    }
  });

  it("distinguishes a real pressure release from an enabled assist and preserves simultaneous loss", () => {
    state.wheels[0].slipRatio = -.071;
    const first = frame({ wet: .8, absEnabled: true, absRelief: 1 });
    expect(first[1]).toBeGreaterThan(.85);
    expect(first[2]).toBe(0);
    state.wheels[3].slipRatio = -.074;
    const next = frame({ wet: .8, absEnabled: true });
    expect(next[1]).toBe(first[1]);
    expect(next[2]).toBeGreaterThan(.85);
    expect(frame({ wet: .8, absActive: true, absRelief: 1 })[1]).toBeLessThan(.18);
    expect(frame({ wet: .8, absEnabled: false, absActive: true, absRelief: 1 })[1]).toBe(first[1]);
    expect(frame({ wet: .8, rotors: { pressure: 0 } })).toEqual([0, 0, 0, 0]);
  });

  it("keeps crest, detached, coast, clean cadence and static tests free of incipient brake noise", () => {
    for (const w of state.wheels) w.slipRatio = -.07;
    for (const brake of [1, 0, 1, 0, .8]) {
      expect(frame({ brake, tireUtil: [1, 1, 1, 1] })).toEqual([0, 0, 0, 0]);
    }
    for (const w of state.wheels) w.slipRatio = -.105;
    expect(frame({ brake: 0 })).toEqual([0, 0, 0, 0]);
    state.speed = 0;
    expect(frame()).toEqual([0, 0, 0, 0]);
    state.speed = 35;
    state.wheels[0].contact = false;
    state.wheels[1].load = 0;
    state.wheels[2].detached = true;
    expect(frame({ partFlags: 1 << 13 })).toEqual([0, 0, 0, 0]);
    expect(frame({ brake: 0, handbrake: true })).toEqual([0, 0, 1, 0]);
    expect(frame({ tireLoad: [0, 0, 0, 40] })).toEqual([0, 0, 0, 0]);
  });

  it("ignores spring load in the air, without letting old rotor data mute the next frame", () => {
    for (const wheel of state.wheels) wheel.slipRatio = -.101;
    const rotors = { tick: state.tick + 7, loaded: [0,1,1,0], pressure: .8 };
    const first = frame({ rotors, tireLoad: [1700,1700,1900,1900] });
    expect(first[0]).toBeGreaterThan(.8);
    expect(first[1]).toBe(0);
    expect(first[2]).toBe(0);
    expect(first[3]).toBeGreaterThan(.8);
    expect(frame({ rotors }).every(v => v > .8)).toBe(true);
  });

  it("loads an outside front in a turn and the driven rear on exit without faking a brake warning", () => {
    state.wheels[1].slipAngle = -.129;
    state.wheels[0].slipRatio = .13;
    state.wheels[2].slipRatio = .13;
    const before = frame({ brake: 0 });
    expect(before[0]).toBeGreaterThan(.5);
    expect(before.slice(1)).toEqual([0, 0, 0]);
    state.wheels[1].slipAngle = .012;
    const exit = frame({ brake: 0, gas: .95 });
    expect(exit.slice(0, 3)).toEqual([0, 0, 0]);
    expect(exit[3]).toBeGreaterThan(.6);
    expect(Array.from(sound._cornerPreLocks)).toEqual([0, 0, 0, 0]);
  });

  it.each([44100, 48000])("conducts low spray through the cockpit without centering the tyres at %i Hz", rate => {
    // Excite only the left floor filters. Subtract a matched pass with
    // those filters silent to leave wind, rolling and droplets out.
    function run(cockpit, left, grip = false) {
      const synth = new TiresRoadSynth(rate);
      for (const side of left ? ["R"] : ["L", "R"]) {
        synth["sprayBody" + side].stepUnitBP = () => 0;
        synth["floorWater" + side].stepUnitBP = () => 0;
      }
      const buf = () => new Float32Array(Math.round(rate * .32));
      const tL = buf(), tR = buf(), l = buf(), r = buf();
      synth.render(tL, tR, l, r, tiresRoadParams({
        cockpit: [cockpit], speed: [45], wetness: [.8], biteRL: [grip ? 1 : 0], slipRL: [grip ? .78 : 0],
      }));
      return { tL, tR, l, r };
    }
    function floor(cockpit) {
      const on = run(cockpit, true), off = run(cockpit, false);
      const delta = key => on[key].map((x, i) => x - off[key][i]).subarray(Math.round(.15 * rate));
      return stats(delta("l"), delta("r"));
    }
    const inside = floor(1), outside = floor(0);
    expect(inside.rmsL).toBeGreaterThan(.001);
    expect(inside.rmsR).toBeGreaterThan(.5 * inside.rmsL);
    expect(inside.rmsR).toBeLessThan(inside.rmsL);
    expect(outside.rmsR).toBeLessThan(.15 * outside.rmsL);
    const { tL, tR } = run(1, true, true);
    const tyre = stats(tL, tR);
    expect(tyre.rmsL).toBeGreaterThan(3 * tyre.rmsR);
  });

  it("keeps grip directional, mono-compatible and continuous at 32 to 96 kHz", () => {
    for (const rate of [32000, 44100, 48000, 96000]) {
      for (const wheel of ["FL", "FR", "RL", "RR"]) {
        const n = Math.floor(rate / 8), buf = () => new Float32Array(n);
        const p = tiresRoadParams({ ["bite" + wheel]: [1], ["slip" + wheel]: [.81] });
        const l = buf(), r = buf(), mono = buf();
        new TiresRoadSynth(rate).render(l, r, buf(), buf(), p);
        new TiresRoadSynth(rate).render(mono, mono, buf(), buf(), p);
        const rms = a => Math.sqrt(a.reduce((v, x) => v + x * x, 0) / n);
        const [near, far] = wheel[1] === "L" ? [l, r] : [r, l];
        expect(rms(near)).toBeGreaterThan(3 * rms(far));
        expect(rms(mono)).toBeGreaterThan(.005);
        expect(mono.every((x, i) => Math.abs(x - .5 * (l[i] + r[i])) < 2e-6)).toBe(true);
      }
    }
  }, 30000);

  it.each([["FR", 0], ["RL", 1]])("keeps the %s warning without a second knock at wetness %i", (wheel, wet) => {
    const rate = 32000, block = rate / 200; // 5 ms at the worklet's internal rate
    const play = (slip, pre, bite = .65) => {
      const synth = new TiresRoadSynth(rate), buf = () => new Float32Array(block * 20);
      const l = buf(), r = buf();
      const patch = { ["slip" + wheel]: [slip], ["preLock" + wheel]: [pre], wetness: [wet] };
      synth.render(l, r, buf(), buf(), tiresRoadParams(patch));
      synth.render(l, r, buf(), buf(), tiresRoadParams({ ...patch, ["bite" + wheel]: [bite] }));
      return wheel[1] === "L" ? l : r;
    };
    // Below the shudder threshold, pre-lock isolates the braking warning.
    // Keep the early attack. Once the car is sideways, a second trigger
    // from the driven wheel must not add a knock to the existing slide.
    expect(play(.86, 0)).toEqual(play(.86, .06));
    expect(play(2.6, 0)).toEqual(play(2.6, 0, 0));
    const slide = play(1.12, 0, 0);
    const burst = samples => {
      let peak = 0, power = 0;
      for (let i = 0; i < samples.length; i++) {
        power += (samples[i] - slide[i]) ** 2;
        if ((i + 1) % block === 0) {
          peak = Math.max(peak, power);
          power = 0;
        }
      }
      return Math.sqrt(peak / block);
    };
    const turn = burst(play(1.12, 0)), brake = burst(play(1.12, .06));
    expect(turn).toBeGreaterThan(.005);
    expect(turn).toBeLessThan(.6 * brake);
  });

  it.each([44100,48000])("starts each patch before a whole tread cycle and clears it off the ground at %i Hz", rate => {
    for (const wheel of ["FL", "FR", "RL", "RR"]) {
      const s = new TiresRoadSynth(rate);
      const key = wheel.toLowerCase();
      const render = (bite, load = 1, ms = 16) => {
        const buf = () => new Float32Array(Math.round(rate * ms / 1000));
        s.render(buf(), buf(), buf(), buf(), tiresRoadParams({
          ["load" + wheel]: [load], ["bite" + wheel]: [bite], ["slip" + wheel]: [.86]
        }));
      };
      render(.82);
      const corner = s[key];
      expect(corner.patchLoaded).toBe(true);
      expect(corner.releaseEnv).toBeGreaterThan(.08);
      expect([s.fl,s.fr,s.rl,s.rr].filter(c => c.patchLoaded)).toHaveLength(1);
      render(.1,1,36);
      expect(corner.patchLoaded).toBe(true);
      render(0,0,240);
      expect(corner.patchLoaded).toBe(false);
      expect(corner.releaseEnv).toBe(0);
      render(0);
      expect(corner.releaseEnv).toBe(0);
    }
  });

  it("cannot replay an unlock chirp when a free-spinning wheel touches down", () => {
    const synth = new TiresRoadSynth(48000), buf = () => new Float32Array(6000);
    const play = params => synth.render(buf(), buf(), buf(), buf(), tiresRoadParams(params));
    play({ slipFL: [3], lockFL: [1] });
    expect(synth.fl.prevLock).toBeGreaterThan(.65);
    play({ loadFL: [0] });
    expect(synth.fl.prevLock).toBe(0);
    play({ loadFL: [1], slipFL: [.1] });
    expect(synth.fl.unlockChirpEnv).toBe(0);
  });
});

describe("Wheelbase and kerb contact", () => {
  const keys = ["FL", "FR", "RL", "RR"];
  it.each([0, 1, 2, 3])("keeps fine dirt and carried rubber on loaded kernel wheel %i without a map", index => {
    const rotors = new RotorTelemetry(), params = new Map();
    sound.tiresRoadWorklet = { parameters: { get: k => params.get(k) ?? params.set(k, new Param()).get(k) } };
    let feature = 32, channel = [0, .78, .61];
    sim.features = () => feature;
    sim.tireDirt = (wheel, which) => wheel === index ? channel[which] : 0;
    const sample = (fresh = true, pitAsphalt = false) => {
      state.tick++;
      sound.ctx.currentTime += 1 / 60;
      if (fresh) rotors.observe(state, sim, { brake: 0 }, 1 / 400);
      sound.update(state, .25, sim, 1000/60, false, false, 0, "cockpit", 0, null, 1, null, 0, null, { rotors, pitAsphalt });
      return keys.map(k => params.get("dirt" + k)?.value);
    };
    const clean = [0, 0, 0, 0], side = index % 2 ? -1 : 1;
    const first = sample();
    expect(first[index ^ 1]).toBeCloseTo(.78);
    expect(first.filter(Boolean)).toHaveLength(1);
    expect(params.get("marble").value).toBeGreaterThan(.12);
    expect(params.get("marblePan").value).toBe(side);
    channel = [.8, 0, 0]; // rubber on the road can be heard on clean tyres
    expect(sample()).toEqual(clean);
    expect(params.get("marble").value).toBeGreaterThan(.12);
    channel = [0, .32, .14];
    expect(sample()[index ^ 1]).toBeCloseTo(.32);
    state.wheels[index].contact = false;
    expect(sample()).toEqual(clean);
    expect(params.get("marble").value).toBe(0);
    state.wheels[index].contact = true;
    expect(sample(true, true)).toEqual(clean);
    expect(params.get("marble").value).toBe(0);
    expect(sample()[index ^ 1]).toBeCloseTo(.32);
    expect(sample(false)).toEqual(clean); // old telemetry does not follow a seek
    channel = [.8, 4, Infinity];
    expect(sample()[index ^ 1]).toBe(1);
    rotors.service();
    expect(rotors.looseKnown).toBe(false);
    for (const v of [rotors.loose, rotors.carried, rotors.dirt]) expect(Array.from(v)).toEqual(clean);
    sim.tireDirt = undefined;
    expect(sample()).toEqual(clean); // unpacked track with no road API
    expect(rotors.looseKnown).toBe(false);
    rotors.reset();
    expect(rotors.looseKnown).toBe(false);
    feature = 0;
    expect(sample()).toEqual(clean);
    expect(rotors.looseKnown).toBe(false);
  });

  it.each([0, 1, 2, 3])("uses kernel corner %i only when it is carrying load", index => {
    const params = new Map();
    sound.tiresRoadWorklet = { parameters: { get: k => params.get(k) ?? params.set(k, new Param()).get(k) } };
    sim.tireSurface = i => i === index ? 1 : 0;
    const hit = (extra = {}) => {
      state.tick += 7;
      sound.ctx.currentTime += 1 / 60;
      sound.update(state, .25, sim, 1000/60, false, false, 0, "cockpit", 0, null, 1, null, 0, null, extra);
      return keys.map(k => params.get("kerb" + k)?.value);
    };
    const a = hit();
    expect(a[index ^ 1]).toBeCloseTo(.9);
    expect(Array.from(sound.surfaces.kerb)).toEqual(a.map(v => Number(v > 0)));
    expect(a.filter(x => x > 0)).toHaveLength(1);
    const flat = [0,0,0,0];
    expect(hit({ pitAsphalt: true })).toEqual(flat);
    expect(Array.from(sound.surfaces.kerb)).toEqual(flat);
    expect(hit({ partFlags: 1 << (10 + index) })).toEqual(flat);
    expect(hit({ tireLoad: [0,0,0,0] })).toEqual(flat);
    expect(Array.from(sound.surfaces.kerb)).toEqual(flat);
    sim.tireSurface = () => 0;
    state.wheels[index].compression = .1;
    expect(hit()).toEqual(flat); // even during an asymmetric pavement bump
    expect(params.get("kerbL").value).toBe(0);
    expect(params.get("kerbR").value).toBe(0);
  });

  it("lets a loaded wheel report each slow kerb approach before race speed", () => {
    const params = new Map();
    sound.tiresRoadWorklet = { parameters: { get: k => params.get(k) ?? params.set(k, new Param()).get(k) } };
    sim.tireSurface = i => i === 1 ? 1 : 0;
    const cross = speed => {
      state.tick += 7;
      state.speed = speed;
      sound.ctx.currentTime += 1 / 60;
      sound.update(state, .1, sim, 1000 / 60, false, false, 0, "cockpit");
      const hit = keys.map(k => params.get("kerb" + k).value);
      expect(hit.slice(1)).toEqual([0, 0, 0]);
      return hit[0];
    };
    expect(cross(0)).toBe(0);
    expect(Array.from(sound.surfaces.kerb)).toEqual([1,0,0,0]);
    expect(cross(2)).toBe(0);
    const roll = cross(6), bend = cross(12), straight = cross(40);
    expect(roll).toBeGreaterThan(.05);
    expect(roll).toBeLessThan(.3);
    expect(bend).toBeGreaterThan(.7);
    expect(bend).toBeLessThan(straight);
    expect(straight).toBeCloseTo(.9);
    expect(cross(0)).toBe(0);
  });

  it.each([44100, 48000])("keeps separate loaded tyre strikes in phase with 42 cm ribs at %i Hz", rate => {
    const n = 32, outputs = Array.from({ length: 4 }, () => new Float32Array(n));
    for (const speed of [12, 18, 47]) {
      const synth = new TiresRoadSynth(rate);
      synth.spS = speed;
      const params = tiresRoadParams({ speed: [speed], kerbFR: [.8], kerbFL: [0], kerbRL: [0], kerbRR: [0] });
      const hits = [];
      let prev = 0;
      for (let at = 0; at < .45 * rate; at += n) {
        synth.render(...outputs, params);
        if (synth.kerbSnapRF > prev + .1) hits.push(at);
        prev = synth.kerbSnapRF;
      }
      expect(synth.kerbSnapLF + synth.kerbSnapLR + synth.kerbSnapRR).toBe(0);
      expect(Math.abs(hits.length - speed * .45 / .42)).toBeLessThanOrEqual(1);
      for (let i = 1; i < hits.length; ++i) {
        expect(Math.abs((hits[i] - hits[i-1]) * speed / rate - .42)).toBeLessThanOrEqual((n+1)*speed/rate);
      }
    }
  });

  it("keeps unloaded and missing wheels quiet even with an old side signal", () => {
    const synth = new TiresRoadSynth(48000);
    synth.spS = 30;
    const buf = () => new Float32Array(7200);
    synth.render(buf(), buf(), buf(), buf(), tiresRoadParams({
      speed: [30], kerbL: [1], kerbR: [1], kerbFL: [1], loadFL: [0], kerbRR: [0]
    }));
    expect([synth.kerbImpLF, synth.kerbImpRF, synth.kerbImpLR, synth.kerbImpRR]).toEqual([0, 0, 0, 0]);
  });

  it("uses the sawtooth wavelength in the fallback oscillator", () => {
    sound.update(state, .5, sim);
    expect(sound.kerbToothFreq.value).toBeCloseTo(30 / .42, 4);
  });

  it("sends ribbon motion to the loaded driver corner, and clears it on a cut", () => {
    const n = 48, rows = fn => Array.from({ length: n }, (_, i) => fn(i));
    const track = {
      S: n, center: rows(i => [0, 0, 2.5*i]), up: rows(() => [0, 1, 0]),
      tangent: rows(() => [0, 0, 1]), width: rows(() => 12),
    };
    sound.setSurroundings(track, [], { runoff: { kappa: rows(() => .03) } });
    const params = new Map();
    sound.tiresRoadWorklet = { parameters: { get: k => params.get(k) ?? params.set(k, new Param()).get(k) } };
    state.pos = [5.6, .4, 30];
    for (const w of state.wheels) w.pos = [w.pos[0]+5.6, .3, 30];
    sim.tireSurface = i => i === 1 ? 1 : 0;
    const cross = (along, rate = 1) => {
      state.tick += 6;
      sound.ctx.currentTime += 1 / 60;
      state.linVel = [Math.sqrt(900-along*along), 0, along];
      sound.update(state, .1, sim, 1000/60, false, false, 0, "cockpit", 0, null, rate);
      return keys.map(k => params.get("ribHz" + k).value);
    };
    expect(cross(0)).toEqual([0,-1,-1,-1]);
    expect(params.get("kerbFL").value).toBeGreaterThan(.8);
    expect(cross(-12.6, .5)).toEqual([15,-1,-1,-1]);
    expect(cross(12.6)).toEqual([30,-1,-1,-1]);
    const tread = params.get("kerbFL").value;
    state.wheels[1].pos[0] = 6.08;
    expect(cross(12.6)).toEqual([30,-1,-1,-1]);
    expect(params.get("kerbFL").value).toBeLessThan(tread);
    expect(params.get("kerbFL").value).toBeGreaterThan(.02);
    expect(sound._kerbHit[0]).toBe(tread);
    sound.setSurroundings(null);
    expect(cross(12.6)).toEqual([-1,-1,-1,-1]);
  });

  it("restarts at the same rib after a replay seek without resetting on ordinary frames", () => {
    const n = 48, rows = fn => Array.from({ length: n }, (_, i) => fn(i));
    const track = {
      S: n, center: rows(i => [0, 0, 2.5*i]), up: rows(() => [0, 1, 0]),
      tangent: rows(() => [0, 0, 1]), width: rows(() => 12),
    };
    const sCum = Float64Array.from({ length: n+1 }, (_, i) => 2.5*i);
    sound.setSurroundings(track, [], { runoff: { kappa: rows(() => .03), sCum } });
    const params = new Map();
    sound.tiresRoadWorklet = { parameters: { get: k => params.get(k) ?? params.set(k, new Param()).get(k) } };
    state.pos = [5.6, .4, 30];
    for (const w of state.wheels) w.pos = [w.pos[0]+5.6, .3, 30];
    sim.tireSurface = i => i === 1 ? 1 : 0;
    const rate = 32000, synth = new TiresRoadSynth(rate), nFrames = 128;
    synth.spS = state.speed;
    const output = Array.from({ length: 4 }, () => new Float32Array(nFrames));
    const run = (direction = 1) => {
      state.tick += 6;
      state.linVel = [0, 0, direction*state.speed];
      sound.ctx.currentTime += 1/60;
      sound.update(state, .1, sim, 1000/60, false, false, 0, "cockpit");
      const p = Object.fromEntries([...params].map(([k, v]) => [k, Float32Array.of(v.value)]));
      synth.render(...output, p);
      return synth.kerbDistLF;
    };
    const first = run(), advance = nFrames/rate * state.speed * Math.round(sCum[n]/.42)/sCum[n];
    expect(run()).toBeCloseTo((first+advance)%1, 5);
    for (let i = 0; i < 3; i++) {
      sound.resetMotion();
      expect(run()).toBeCloseTo(first, 5);
    }
    expect(run(-1)).toBeCloseTo((1-first+2*advance)%1, 5);
    expect(run()).toBeCloseTo(first, 5);
    sound.setSurroundings(null);
    run();
    expect(params.get("ribStartFL").value).toBe(-1);
  });

  it.each([32000, 48000, 96000])("preserves the physical axle interval and individual strikes at %i Hz", rate => {
    const n = 32, outputs = Array.from({length:4}, () => new Float32Array(n));
    const synth = new TiresRoadSynth(rate), speed = 30;
    synth.spS = speed;
    synth.nextSeamM = .1;
    const params = tiresRoadParams({ speed: [speed] });
    let front, rear;
    for (let at = 0; at < rate * .13; at += n) {
      synth.render(...outputs, params);
      if (synth.frontSeamEnv > .15) front ??= at;
      if (synth.rearSeamEnv > .15) rear ??= at;
    }
    expect(Math.abs((rear - front) * speed / rate - 2.6)).toBeLessThanOrEqual((n + 1) * speed / rate);
    expect(synth.kerbWbTeeth).toBeCloseTo(2.60 / .42, 6);
    for (const wheel of keys) {
      const tyre = new TiresRoadSynth(rate), active = new Set();
      tyre.spS = speed;
      // A single rear contact must not wait a second wheelbase interval.
      const p = tiresRoadParams({ speed: [speed], kerbL: [1], kerbR: [1],
        kerbFL: [0], kerbFR: [0], kerbRL: [0], kerbRR: [0], ["kerb" + wheel]: [1] });
      for (let at = 0; at < .060 * rate; at += n) {
        tyre.render(...outputs, p);
        for (const k of keys) if (tyre["kerbImp" + k[1] + k[0]] > .1) active.add(k);
      }
      expect([...active]).toEqual([wheel]);
    }
  });
});

function tiresRoadParams(over = {}) {
  return {
    speed: [35],
    slipFL: [0], slipFR: [0], slipRL: [0], slipRR: [0],
    loadFL: [1], loadFR: [1], loadRL: [1], loadRR: [1],
    lockFL: [0], lockFR: [0], lockRL: [0], lockRR: [0],
    preLockFL: [0], preLockFR: [0],
    tempF: [80], tempR: [80],
    kerbL: [0], kerbR: [0],
    bumpL: [0], bumpR: [0],
    offTrack: [0], wetness: [0], brake: [0],
    cockpit: [0], camWind: [1], yaw: [0], doppler: [1],
    ...over,
  };
}

describe("tyre worklet recovery after a failed startup request", () => {
  async function start({ failures = 1, error = "AbortError", pending, sliced = false, badNode = false } = {}) {
    const modules = [], roads = [], nodes = [], sources = [];
    vi.stubGlobal("setInterval", () => 1); // advance the existing audio tick explicitly
    vi.stubGlobal("AudioContext", class extends SilentContext {
      suspend = async () => { this.state = "suspended"; };
      audioWorklet = { addModule: async (url, options) => {
        modules.push(url.pathname);
        if (!url.pathname.endsWith("/tires-road.js")) return;
        roads.push({ url: new URL(url), credentials: options?.credentials });
        if (roads.length <= failures) throw new DOMException("offline", error);
        if (pending) await pending;
      } };
    });
    vi.stubGlobal("AudioWorkletNode", class {
      constructor(_, name) {
        if (name === "ar01-tires-road" && badNode) throw Error("unavailable");
        nodes.push(name);
        this.parameters = new Map([["speed", new Param()], ["rpm", new Param()], ["load", new Param()]]);
      }
      connect(dest) { return dest; }
      disconnect() {}
    });
    const audio = new EngineAudio();
    const build = audio._buildRoadVoices;
    audio._buildRoadVoices = function(...args) {
      const ctx = this.ctx, buffer = ctx.createBufferSource, osc = ctx.createOscillator;
      function source(noise) {
        const s = { ...node(), noise, stop: vi.fn() };
        sources.push(s);
        return s;
      }
      ctx.createBufferSource = () => source(true);
      ctx.createOscillator = () => source(false);
      try { return build.apply(this, args); }
      finally { ctx.createBufferSource = buffer; ctx.createOscillator = osc; }
    };
    if (sliced) {
      let clock = 0;
      const now = vi.spyOn(performance, "now").mockImplementation(() => clock += 3);
      try { await audio.prepare(); } finally { now.mockRestore(); }
    }
    audio.start();
    await audio.ready;
    const ctx = audio.ctx;
    const tick = async (seconds, wet = 0) => {
      ctx.currentTime += seconds;
      audio._tick();
      await Promise.resolve();
      await Promise.resolve();
      state.tick += 8;
      audio.update(state, .2, sim, 20, false, false, 0, "cockpit", wet);
    };
    return { audio, ctx, tick, modules, roads, nodes, sources };
  }

  it("never repeats a healthy load or a script or node error", async () => {
    for (const options of [{ failures: 0 }, { error: "SyntaxError" }, { error: "SecurityError" }, { failures: 0, badNode: true }]) {
      const { audio, tick, roads } = await start(options);
      await tick(6);
      await tick(20);
      expect(roads).toHaveLength(1);
      expect(!!audio.tiresRoadWorklet).toBe(!options.error && !options.badNode);
      expect(audio.roadFallbackGate.gain.value).toBe(audio.tiresRoadWorklet ? 0 : 1);
    }
  });

  it("keeps the engine live, then hands off once on fresh wheel input and stops every fallback source", async () => {
    const { audio, ctx, roads, nodes, modules, sources, tick } = await start();
    const engine = audio.engine, initial = modules.slice();
    expect(engine).toBeTruthy();
    expect(sources.length).toBeGreaterThan(0);
    expect(audio.tiresFallbackGate.gain.value).toBe(1);
    await tick(.1);
    expect(roads).toHaveLength(1);
    // Chromium can cut off a prior setTargetAtTime abruptly when the
    // transition only calls cancelAndHoldAtTime. Require two timed ramps.
    const fades = [audio.roadFallbackGate, audio.tiresFallbackGate].map(({ gain }) => {
      gain.cancelAndHoldAtTime = vi.fn();
      return [vi.spyOn(gain, "setValueAtTime"), vi.spyOn(gain, "linearRampToValueAtTime")];
    });
    await tick(2);
    const stop = sources[0].stop.mock.calls[0][0];
    expect(stop).toBeGreaterThan(ctx.currentTime);
    expect(stop).toBeLessThan(ctx.currentTime + .15);
    for (const [anchor, ramp] of fades) {
      expect(anchor).toHaveBeenCalledWith(1, ctx.currentTime);
      expect(ramp).toHaveBeenCalledWith(0, stop);
    }
    await tick(1);
    expect(roads).toHaveLength(2);
    expect(roads[1].url.pathname).toBe(roads[0].url.pathname);
    expect(roads[1].url.origin).toBe(roads[0].url.origin);
    expect(roads[0].credentials).toBe("omit");
    expect(roads[1].url.search).not.toBe(roads[0].url.search);
    expect(roads[1].credentials).toBe("omit");
    expect(audio.tiresRoadWorklet.parameters.get("speed").value).toBeGreaterThan(0);
    expect(audio.roadFallbackGate.gain.value).toBe(0);
    expect(audio.tiresFallbackGate.gain.value).toBe(0);
    expect(audio.wind).toBeFalsy();
    expect(audio.tires.every(w => Number.isFinite(w.rumble) && !w.rub)).toBe(true);
    await tick(20);
    expect(audio.engine).toBe(engine);
    expect(audio.ctx).toBe(ctx);
    expect(nodes.filter(n => n === "ar01-tires-road")).toHaveLength(1);
    expect(modules).toEqual([...initial, roads[0].url.pathname]);
    for (const s of sources) expect(s.stop).toHaveBeenCalledTimes(1);
  });

  it("brings back the locking tyre quickly while easing in the louder wet road", async () => {
    const { audio, ctx, tick, sources } = await start({});
    const road = vi.spyOn(audio.roadFallbackGate.gain, "linearRampToValueAtTime");
    const tyre = vi.spyOn(audio.tiresFallbackGate.gain, "linearRampToValueAtTime");
    await tick(2, 1);
    const tyreTime = tyre.mock.calls.at(-1)[1] - ctx.currentTime;
    const roadTime = road.mock.calls.at(-1)[1] - ctx.currentTime;
    expect(tyreTime).toBeCloseTo(.07, 4);
    expect(roadTime).toBeCloseTo(.42, 4);
    for (const source of sources) expect(source.stop.mock.calls[0][0]).toBeCloseTo(ctx.currentTime + roadTime, 4);
  });

  it("waits for the actual noise buffer on a very fast 404 during sliced preparation", async () => {
    const { sources } = await start({ sliced: true });
    const noise = sources.filter(s => s.noise);
    expect(noise.length).toBeGreaterThan(0);
    expect(noise.every(s => !!s.buffer)).toBe(true);
  });

  it("bounds permanent failures and keeps both fallback outputs running", async () => {
    const { audio, roads, sources, tick } = await start({ failures: Infinity });
    for (let i = 0; i < 6; ++i) await tick(15);
    expect(roads).toHaveLength(3);
    expect(new Set(roads.map(r => r.url.href)).size).toBe(3);
    expect(audio.tiresRoadWorklet).toBeUndefined();
    expect(audio.roadFallbackGate.gain.value).toBe(1);
    expect(audio.tiresFallbackGate.gain.value).toBe(1);
    for (const s of sources) expect(s.stop).not.toHaveBeenCalled();
  });

  it("backs off after a second failed request and accepts a late recovery only once", async () => {
    const { audio, tick, roads, nodes } = await start({ failures: 2, error: "NetworkError" });
    await tick(1);
    await tick(3.95);
    expect(roads).toHaveLength(2);
    expect(audio.tiresFallbackGate.gain.value).toBe(1);
    await tick(.1);
    await tick(10);
    expect(roads).toHaveLength(3);
    expect(nodes.filter(n => n === "ar01-tires-road")).toHaveLength(1);
    expect(audio.tiresFallbackGate.gain.value).toBe(0);
  });

  it("keeps the fallback on failed construction after a successful retry", async () => {
    const { audio, tick, roads, sources } = await start({ badNode: true });
    await tick(3);
    await tick(30);
    expect(roads).toHaveLength(2);
    expect(audio.roadFallbackGate.gain.value).toBe(1);
    expect(audio.tiresFallbackGate.gain.value).toBe(1);
    for (const s of sources) expect(s.stop).not.toHaveBeenCalled();
  });

  it("does not retry muted or overlap requests, and defers a muted completion until unmute", async () => {
    let resolve;
    const pending = new Promise(r => { resolve = r; });
    const { audio, tick, roads } = await start({ pending });
    audio.toggleMute();
    await tick(10);
    expect(roads).toHaveLength(1);
    audio.toggleMute();
    await tick(1);
    await tick(20);
    expect(roads).toHaveLength(2);
    audio.toggleMute();
    resolve();
    await tick(1);
    expect(audio.tiresRoadWorklet).toBeUndefined();
    expect(audio.master.gain.value).toBe(0);
    audio.toggleMute();
    await tick(1);
    expect(audio.tiresRoadWorklet).toBeTruthy();
    expect(roads).toHaveLength(2);
  });

  it("waits for the master bus and an awake context before retrying", async () => {
    const { audio, ctx, tick, roads } = await start();
    audio.setMix({ master: 0 });
    await tick(2);
    expect(roads).toHaveLength(1);
    await audio.sleep();
    audio.setMix({ master: .7 });
    await tick(2);
    expect(ctx.state).toBe("suspended");
    expect(roads).toHaveLength(1);
    audio.resume();
    await tick(.05);
    expect(roads).toHaveLength(2);
    expect(audio.tiresRoadWorklet).toBeTruthy();
  });

  it("abandons a pending recovery when the context closes", async () => {
    let resolve;
    const pending = new Promise(r => { resolve = r; });
    const { audio, ctx, tick, roads, nodes } = await start({ pending });
    await tick(3);
    expect(roads).toHaveLength(2);
    ctx.state = "closed";
    resolve();
    await tick(5);
    expect(nodes).not.toContain("ar01-tires-road");
    expect(audio.tiresRoadWorklet).toBeUndefined();
    expect(audio._roadRetry).toBeNull();
  });
});

describe("AR-01 TiresRoadSynth physical DSP & EngineAudio wiring", () => {
  it("takes the edge off only the dirty contact without changing a free tyre", () => {
    function scrub(dirt, slip = .58) {
      const tr = new TiresRoadSynth(48000);
      const out = Array.from({length: 4}, () => new Float32Array(16000));
      tr.render(...out, tiresRoadParams({slipFL: [slip], dirtFL: [dirt], cockpit: [1]}));
      return out[0].subarray(4000);
    }
    const clean = scrub(0), dull = scrub(1), half = scrub(.5);
    const edge = v => hfRatio(v, 48000, 820);
    expect(edge(dull)).toBeLessThan(.95 * edge(clean));
    expect(edge(half)).toBeLessThan(edge(clean));
    expect(edge(half)).toBeGreaterThan(edge(dull));
    const scrubIdle = scrub(0,0);
    expect(scrub(1,0).every((v,i) => v === scrubIdle[i])).toBe(true);
  });

  it("wires ar01-tires-road AudioWorklet with 2 stereo outputs, gates fallbacks to 0, and falls back cleanly on error", async () => {
    const modules = [];
    const connections = [];
    const trParamNames = [
      "recordedRoad",
      "speed", "slipFL", "slipFR", "slipRL", "slipRR", "loadFL", "loadFR", "loadRL", "loadRR",
      "lockFL", "lockFR", "lockRL", "lockRR", "preLockFL", "preLockFR", "tempF", "tempR",
      "kerbL", "kerbR", "bumpL", "bumpR", "offTrack", "wetness", "brake", "cockpit", "camWind", "yaw", "doppler",
      "dCompFL", "dCompFR", "dCompRL", "dCompRR", "marble", "marblePan",
      "dirtFL", "dirtFR", "dirtRL", "dirtRR",
    ];
    class FakeWorkletNode {
      constructor(_, name, opts) {
        this.name = name;
        this.opts = opts;
        this.parameters = new Map();
        const names = name === "ar01-four"
          ? ["rpm", "load"]
          : name === "ar01-brakes"
            ? ["brake", "speed", "rollL", "rollR", "loadL", "loadR", "heatL", "heatR",
               "preLockL", "preLockR", "wetness", "surface", "cockpit", "doppler"]
            : trParamNames;
        for (const k of names) this.parameters.set(k, new Param());
      }
      connect(dest, outIdx = 0) {
        connections.push({ name: this.name, dest, outIdx });
        return dest;
      }
      disconnect() {}
    }
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    vi.stubGlobal("AudioContext", class extends SilentContext {
      audioWorklet = { addModule: vi.fn(async url => { modules.push(String(url)); }) };
    });

    const live = new EngineAudio();
    live.start();
    await live.ready;
    expect(modules.some(u => u.includes("tires-road.js"))).toBe(true);
    expect(live.tiresRoadWorklet?.name).toBe("ar01-tires-road");
    expect(live.tiresRoadWorklet?.opts?.numberOfOutputs).toBe(2);
    expect(live.tiresRoadWorklet?.opts?.outputChannelCount).toEqual([2, 2]);
    expect(live.tiresFallbackGate.gain.value).toBe(0);
    expect(live.roadFallbackGate.gain.value).toBe(0);
    expect(live.brakeFallbackGate.gain.value).toBe(0);
    expect(connections.some(c => c.name === "ar01-tires-road" && c.outIdx === 0 && c.dest === live.tyreTrim)).toBe(true); // and from there into the tyre channel
    expect(connections.some(c => c.name === "ar01-tires-road" && c.outIdx === 1 && c.dest === live.channels.road)).toBe(true);

    // RIGHT_FIRST layout (wheels[1] -> driver FL, wheels[0] -> driver FR)
    state.wheels[1].slipRatio = -0.95; // FL locked
    state.wheels[0].slipAngle = 0.20;  // FR lateral slip
    live.update(state, 0, sim, 16, false, true, 0.7, "cockpit", 0.6);
    const tp = live.tiresRoadWorklet.parameters;
    expect(tp.get("speed").value).toBeCloseTo(30);
    expect(tp.get("lockFL").value).toBeGreaterThan(0.9);
    expect(tp.get("lockFR").value).toBe(0);
    expect(tp.get("slipFR").value).toBeGreaterThan(1.2);
    expect(tp.get("offTrack").value).toBe(1);
    expect(tp.get("wetness").value).toBeCloseTo(0.6);
    expect(tp.get("cockpit").value).toBe(1);

    // Delay the handover until both sample banks can cover the road.
    live.detail = new Detail(live);
    const field = live.detail.field;
    vi.spyOn(live.detail.motion, "warm").mockImplementation(() => {});
    vi.spyOn(field, "warm").mockImplementation(() => {});
    for (const [contact, ground, active] of [
      [false,false,0], [true,false,0], [true,true,1], [false,true,0],
    ]) {
      field.buffers.contact = contact ? {} : null;
      field.buffers.ground = ground ? {} : null;
      state.tick += 7;
      live.ctx.currentTime += 1/60;
      live.update(state, 0, sim, 16, false, true, 0.7, "cockpit", 0.6);
      expect(tp.get("recordedRoad").value).toBe(active);
    }

    // If tires-road.js fails to load, fallback gates open smoothly to 1 (zero silence!)
    vi.stubGlobal("AudioContext", class extends SilentContext {
      audioWorklet = {
        addModule: vi.fn(async url => {
          if (String(url).includes("tires-road.js")) throw new Error("blocked");
        }),
      };
    });
    const fb = new EngineAudio();
    fb.start();
    await fb.ready;
    expect(fb.tiresRoadWorklet).toBeUndefined();
    expect(fb.tiresFallbackGate.gain.value).toBe(1);
    expect(fb.roadFallbackGate.gain.value).toBe(1);
  });

  it("is bit-exact across 128-sample quanta and sample-rate-invariant across 32–96 kHz", () => {
    const roadRms = [], roadHf = [], scrubRms = [], howlRms = [], howlHf = [], gravelRms = [], wetRms = [];
    for (const rate of [32000, 44100, 48000, 96000]) {
      const n = Math.round(rate * 0.65);
      // Bit-exact 128-sample vs full-buffer verification across BOTH stereo outputs simultaneously
      const tL1 = new Float32Array(n), tR1 = new Float32Array(n), rL1 = new Float32Array(n), rR1 = new Float32Array(n);
      const tL2 = new Float32Array(n), tR2 = new Float32Array(n), rL2 = new Float32Array(n), rR2 = new Float32Array(n);
      const pCombo = tiresRoadParams({ speed: [44], slipFL: [1.25], slipFR: [1.15], kerbL: [0.5], wetness: [0.4], cockpit: [0.5] });
      new TiresRoadSynth(rate).render(tL1, tR1, rL1, rR1, pCombo);
      const blk = new TiresRoadSynth(rate);
      for (let i = 0; i < n; i += 128) {
        const end = Math.min(n, i + 128);
        blk.render(tL2.subarray(i, end), tR2.subarray(i, end), rL2.subarray(i, end), rR2.subarray(i, end), pCombo);
      }
      expect(tL2.every((x, i) => x === tL1[i])).toBe(true);
      expect(tR2.every((x, i) => x === tR1[i])).toBe(true);
      expect(rL2.every((x, i) => x === rL1[i])).toBe(true);
      expect(rR2.every((x, i) => x === rR1[i])).toBe(true);
      expect(stats(tL1, tR1).bad).toBe(0);
      expect(stats(rL1, rR1).bad).toBe(0);
      expect(stats(tL1, tR1).peak).toBeLessThan(0.95);
      expect(stats(rL1, rR1).peak).toBeLessThan(0.95);

      const run = (over, pickTires) => {
        const tl = new Float32Array(n), tr = new Float32Array(n), rl = new Float32Array(n), rr = new Float32Array(n);
        new TiresRoadSynth(rate).render(tl, tr, rl, rr, tiresRoadParams(over));
        const l = pickTires ? tl : rl, r = pickTires ? tr : rr;
        const st = stats(l, r);
        expect(st.bad).toBe(0);
        expect(st.dc).toBeLessThan(0.002);
        return { st, hf2k: hfRatio(l, rate, 2000) };
      };
      const rd = run({ speed: [48] }, false);
      roadRms.push(rd.st.rms); roadHf.push(rd.hf2k);
      scrubRms.push(run({ speed: [32], slipFL: [0.65], slipFR: [0.65] }, true).st.rms);
      const hw = run({ speed: [32], slipFL: [1.30], slipFR: [1.30] }, true);
      howlRms.push(hw.st.rms); howlHf.push(hw.hf2k);
      gravelRms.push(run({ speed: [28], offTrack: [1] }, false).st.rms);
      wetRms.push(run({ speed: [38], wetness: [1] }, false).st.rms);
    }
    const spread = arr => Math.max(...arr) / Math.min(...arr);
    expect(spread(roadRms)).toBeLessThan(1.18);
    expect(Math.max(...roadHf) - Math.min(...roadHf)).toBeLessThan(0.10);
    expect(spread(scrubRms)).toBeLessThan(1.15);
    expect(spread(howlRms)).toBeLessThan(1.15);
    expect(Math.max(...howlHf) - Math.min(...howlHf)).toBeLessThan(0.10);
    expect(spread(gravelRms)).toBeLessThan(1.15);
    expect(spread(wetRms)).toBeLessThan(1.15);
  }, 30_000);

  it("stays silent at rest, survives NaN/bad rates, and models rolling road, cavity, wheelbase seams, kerbs, gravel, wet, and 4-corner slicks", () => {
    const SR = 48000;
    const render = (over, sec = 0.8, synth = new TiresRoadSynth(SR)) => {
      const n = Math.round(SR * sec);
      const tL = new Float32Array(n), tR = new Float32Array(n), rL = new Float32Array(n), rR = new Float32Array(n);
      synth.render(tL, tR, rL, rR, tiresRoadParams(over));
      return { tL, tR, rL, rR, synth };
    };

    // 1. Exact 0.0 silence at rest (dry)
    const rest = render({ speed: [0], wetness: [0] }, 0.15);
    expect(stats(rest.tL, rest.tR).peak).toBe(0);
    expect(stats(rest.rL, rest.rR).peak).toBe(0);

    // 2. Straight-line asphalt & toroidal tire cavity audible in BOTH chase AND cockpit (tires silent at 0 slip!)
    const straightChase = render({ speed: [50] }, 0.8);
    const straightCock = render({ speed: [50], cockpit: [1], camWind: [0.78] }, 0.8);
    expect(stats(straightChase.tL, straightChase.tR).peak).toBe(0);
    expect(stats(straightChase.rL, straightChase.rR).rms).toBeGreaterThan(0.025);
    expect(stats(straightCock.rL, straightCock.rR).rms).toBeGreaterThan(0.040);
    // The contact recordings replace part of the steady floor noise.
    // The tyre output must remain independent of that handover.
    const overlay = render({ speed: [50], cockpit: [1], camWind: [.78], recordedRoad: [1] }, .8);
    const floor = stats(overlay.rL, overlay.rR).rms;
    expect(floor).toBeGreaterThan(.018);
    expect(floor).toBeLessThan(.75 * stats(straightCock.rL, straightCock.rR).rms);
    const slip = {speed: [42], cockpit: [1], slipFL: [1.5], slipRL: [2]};
    const plain = render(slip, .25);
    const blended = render({...slip, recordedRoad: [1]}, .25);
    expect(stats(plain.tL, plain.tR).peak).toBeGreaterThan(.001);
    expect(blended.tL.every((v,i) => v === plain.tL[i])).toBe(true);
    expect(blended.tR.every((v,i) => v === plain.tR[i])).toBe(true);

    // Cockpit carbon tub is warmer (less >2.5 kHz air than open-air chase)
    expect(hfRatio(straightCock.rL, SR, 2500)).toBeLessThan(hfRatio(straightChase.rL, SR, 2500) * 0.75);

    // 3. Rear tyres cross the expansion joint one wheelbase after the fronts.
    const seamSynth = new TiresRoadSynth(SR);
    let frontFiredAt = -1, rearFiredAt = -1;
    const blk = 128;
    const btL = new Float32Array(blk), btR = new Float32Array(blk), brL = new Float32Array(blk), brR = new Float32Array(blk);
    for (let step = 0; step < Math.ceil((SR * 1.2) / blk); step++) {
      seamSynth.render(btL, btR, brL, brR, tiresRoadParams({ speed: [30], cockpit: [1] }));
      if (frontFiredAt < 0 && seamSynth.frontSeamEnv > 0.1) frontFiredAt = step * blk / SR;
      if (frontFiredAt >= 0 && rearFiredAt < 0 && seamSynth.rearSeamEnv > 0.1) rearFiredAt = step * blk / SR;
    }
    expect(frontFiredAt).toBeGreaterThan(0);
    expect(Math.abs(rearFiredAt - frontFiredAt - 2.60 / 30)).toBeLessThan(blk / SR + 1 / SR);

    // 4. Axle-distinct pre-limit scrub (Front brighter than Rear), L/R stereo slip pan, unloaded drops to 0
    const frontPre = render({ speed: [32], slipFL: [0.65], slipFR: [0.65] }, 0.7);
    const rearPre = render({ speed: [32], slipRL: [0.65], slipRR: [0.65] }, 0.7);
    expect(stats(frontPre.tL, frontPre.tR).rms).toBeGreaterThan(0.03);
    expect(stats(rearPre.tL, rearPre.tR).rms).toBeGreaterThan(0.02);
    expect(hfRatio(frontPre.tL, SR, 900)).toBeGreaterThan(hfRatio(rearPre.tL, SR, 900) * 1.15);

    const slipLeft = render({ speed: [28], slipFL: [1.45] }, 0.6);
    const slipRight = render({ speed: [28], slipFR: [1.45] }, 0.6);
    const stSL = stats(slipLeft.tL, slipLeft.tR), stSR = stats(slipRight.tL, slipRight.tR);
    expect(stSL.rmsL).toBeGreaterThan(stSL.rmsR * 3.5);
    expect(stSR.rmsR).toBeGreaterThan(stSR.rmsL * 3.5);

    const unloaded = render({ speed: [28], slipFL: [1.45], loadFL: [0] }, 0.4);
    expect(stats(unloaded.tL, unloaded.tR).peak).toBe(0);

    // 5. Full 4-wheel lockup produces strong, wide decorrelated stereo tear (|corr| < 0.55)
    const locked = render({ speed: [28], slipFL: [2.4], slipFR: [2.4], slipRL: [2.4], slipRR: [2.4], lockFL: [1], lockFR: [1], lockRL: [1], lockRR: [1] }, 0.8);
    const stLock = stats(locked.tL.subarray(SR / 5), locked.tR.subarray(SR / 5));
    expect(stLock.rms).toBeGreaterThan(0.10);
    expect(Math.abs(stLock.corr)).toBeLessThan(0.55);

    // 6. Independent L/R two-axle sawtooth kerbs pan cleanly & beat flat tarmac energy
    const flat35 = render({ speed: [35] }, 0.7);
    const kerbL = render({ speed: [35], kerbL: [0.85] }, 0.7);
    const kerbR = render({ speed: [35], kerbR: [0.85] }, 0.7);
    const stKL = stats(kerbL.rL, kerbL.rR), stKR = stats(kerbR.rL, kerbR.rR);
    expect(stKL.rmsL).toBeGreaterThan(stKL.rmsR * 2.5);
    expect(stKR.rmsR).toBeGreaterThan(stKR.rmsL * 2.5);
    expect(stKL.rms).toBeGreaterThan(stats(flat35.rL, flat35.rR).rms * 1.8);

    // 7. Off-track gravel & stone pings + wet hydro-slosh & raindrops elevate energy & HF texture cleanly
    const dry28 = render({ speed: [28] }, 0.8);
    const gravel = render({ speed: [28], offTrack: [1] }, 0.8);
    expect(stats(gravel.rL, gravel.rR).rms).toBeGreaterThan(stats(dry28.rL, dry28.rR).rms * 2.0);
    expect(hfRatio(gravel.rL, SR, 2000)).toBeGreaterThan(hfRatio(dry28.rL, SR, 2000) * 1.3);

    const dry40 = render({ speed: [40] }, 0.8);
    const wet40 = render({ speed: [40], wetness: [1] }, 0.8);
    expect(stats(wet40.rL, wet40.rR).rms).toBeGreaterThan(stats(dry40.rL, dry40.rR).rms * 1.5);
    // Rain is drops and water, not hiss: eight times the energy between 300 Hz and 4 kHz, little above 8 kHz
    const energy = (x, hz) => hfRatio(x, SR, hz) * stats(x, x).rms ** 2;
    const mid = (x) => energy(x, 300) - energy(x, 4000);
    expect(mid(wet40.rL)).toBeGreaterThan(mid(dry40.rL) * 8);
    expect(hfRatio(wet40.rL, SR, 2000)).toBeGreaterThan(hfRatio(dry40.rL, SR, 2000) * 1.5);
    expect(hfRatio(wet40.rL, SR, 8000)).toBeLessThan(0.06);

    // 8. Mono mixdown + NaN/Infinity/bad-rate immunity & full recovery
    const monoSynth = new TiresRoadSynth(SR);
    const mt = new Float32Array(SR / 2), mr = new Float32Array(SR / 2);
    monoSynth.render(mt, mt, mr, mr, tiresRoadParams({ speed: [36], slipFL: [1.3], kerbR: [0.8] }));
    expect(stats(mt, mt).rms).toBeGreaterThan(0.03);
    expect(stats(mr, mr).rms).toBeGreaterThan(0.03);

    const corrupt = new TiresRoadSynth(SR);
    const z1 = new Float32Array(512), z2 = new Float32Array(512), z3 = new Float32Array(512), z4 = new Float32Array(512);
    corrupt.render(z1, z2, z3, z4, {
      speed: [NaN], slipFL: [Infinity], slipFR: [-Infinity], loadFL: [NaN],
      lockFL: [NaN], preLockFL: [Infinity], tempF: [NaN], kerbL: [Infinity],
      offTrack: [NaN], wetness: [Infinity], brake: [NaN], cockpit: [NaN], doppler: [0],
    });
    expect(stats(z1, z2).bad + stats(z3, z4).bad).toBe(0);
    const rec = render({ speed: [35], slipFL: [1.2] }, 0.4, corrupt);
    expect(stats(rec.tL, rec.tR).bad + stats(rec.rL, rec.rR).bad).toBe(0);
    expect(stats(rec.tL, rec.tR).rms).toBeGreaterThan(0.03);

    for (const badRate of [0, NaN, -48000, Infinity]) {
      const s = new TiresRoadSynth(badRate);
      const a = new Float32Array(512), b = new Float32Array(512), c = new Float32Array(512), d = new Float32Array(512);
      expect(() => s.render(a, b, c, d, tiresRoadParams({ speed: [30], slipFL: [1.1] }))).not.toThrow();
      expect(stats(a, b).bad + stats(c, d).bad).toBe(0);
    }

    // 9. Smooth raindrop ring-out & filter-energy quiescence on sudden dry halt (zero abrupt cutoff click)
    const wetStop = new TiresRoadSynth(SR);
    const wLen = Math.round(SR * 0.4), dLen = Math.round(SR * 0.25);
    const wtL = new Float32Array(wLen), wtR = new Float32Array(wLen), wrL = new Float32Array(wLen), wrR = new Float32Array(wLen);
    wetStop.render(wtL, wtR, wrL, wrR, tiresRoadParams({ speed: [30], wetness: [1], cockpit: [1] }));
    const dtL = new Float32Array(dLen), dtR = new Float32Array(dLen), drL = new Float32Array(dLen), drR = new Float32Array(dLen);
    wetStop.render(dtL, dtR, drL, drR, tiresRoadParams({ speed: [0], wetness: [0], cockpit: [1] }));
    expect(stats(drL, drR).bad).toBe(0);
    expect(stats(drL, drR).maxJump).toBeLessThan(0.35);
    expect(stats(drL.subarray(Math.round(SR * 0.2)), drR.subarray(Math.round(SR * 0.2))).peak).toBeLessThan(1e-3);
  }, 30_000);

  it("clamps AudioParams strictly within descriptor bounds, disconnects & gates fallbacks when worklets are live, and avoids resetMotion allocations", async () => {
    class BoundedParam extends Param {
      constructor(min, max, def = 0) {
        super();
        this.minValue = min;
        this.maxValue = max;
        this.defaultValue = def;
        this.value = def;
        this.calls = 0;
      }
      setTargetAtTime(v) {
        this.calls++;
        expect(Number.isFinite(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(this.minValue);
        expect(v).toBeLessThanOrEqual(this.maxValue);
        this.value = v;
      }
    }

    const trBounds = {
      dirtFL: [0, 1, 0], dirtFR: [0, 1, 0], dirtRL: [0, 1, 0], dirtRR: [0, 1, 0],
      speed: [0, 150, 0], slipFL: [0, 4, 0], slipFR: [0, 4, 0], slipRL: [0, 4, 0], slipRR: [0, 4, 0],
      loadFL: [0, 1.5, 1], loadFR: [0, 1.5, 1], loadRL: [0, 1.5, 1], loadRR: [0, 1.5, 1],
      lockFL: [0, 1, 0], lockFR: [0, 1, 0], lockRL: [0, 1, 0], lockRR: [0, 1, 0],
      preLockFL: [0, 1, 0], preLockFR: [0, 1, 0], tempF: [20, 140, 80], tempR: [20, 140, 80],
      kerbL: [0, 1, 0], kerbR: [0, 1, 0], bumpL: [0, 1, 0], bumpR: [0, 1, 0],
      offTrack: [0, 1, 0], wetness: [0, 1, 0], brake: [0, 1, 0], cockpit: [0, 1, 0],
      camWind: [0, 2, 1], yaw: [-1, 1, 0], doppler: [0.5, 1.8, 1],
      dCompFL: [-6, 6, 0], dCompFR: [-6, 6, 0], dCompRL: [-6, 6, 0], dCompRR: [-6, 6, 0], marble: [0, 1, 0],
    };
    const brBounds = {
      brake: [0, 1, 0], speed: [0, 150, 0], rollL: [0, 1, 1], rollR: [0, 1, 1],
      loadL: [0, 1.5, 1], loadR: [0, 1.5, 1], heatL: [0, 1, 0.25], heatR: [0, 1, 0.25],
      preLockL: [0, 1, 0], preLockR: [0, 1, 0], wetness: [0, 1, 0], surface: [0, 1, 1],
      cockpit: [0, 1, 0], doppler: [0.5, 1.8, 1],
      bumpL: [-5, 5, 0], bumpR: [-5, 5, 0], decel: [0, 4, 0], steer: [-1, 1, 0],
    };

    class BoundedWorkletNode {
      constructor(_, name) {
        this.name = name;
        this.parameters = new Map();
        const spec = name === "ar01-four"
          ? { rpm: [600, 11500, 900], load: [0, 1, 0], wheelSpin: [0, 1, 0], drivetrainLash: [0, 1, 0], engineBrake: [0, 1, 0] }
          : name === "ar01-brakes" ? brBounds : trBounds;
        for (const [k, [mn, mx, df]] of Object.entries(spec)) {
          this.parameters.set(k, new BoundedParam(mn, mx, df));
        }
      }
      connect(dest) { return dest; }
      disconnect() {}
    }

    const disconnected = [];
    class SpyContext extends SilentContext {
      audioWorklet = { addModule: vi.fn(async () => {}) };
      createGain = () => {
        const g = node();
        g.disconnect = () => { disconnected.push(g); };
        return g;
      };
    }

    vi.stubGlobal("AudioWorkletNode", BoundedWorkletNode);
    vi.stubGlobal("AudioContext", SpyContext);

    const live = new EngineAudio();
    const thudBuf = live.kerbThudAfter;
    expect(thudBuf).toBeInstanceOf(Float64Array);
    expect(thudBuf.length).toBe(2);
    live.start();
    await live.ready;

    // With live worklets the stand-in voices are not even built, and their gates are shut
    expect(live.wind).toBeUndefined();
    expect(live.brakes).toBeUndefined();
    expect(live.tires.every((v) => !v.rub)).toBe(true);
    for (const gate of [live.brakeFallbackGate, live.tiresFallbackGate, live.roadFallbackGate]) expect(gate.gain.value).toBe(0);

    // Extreme slip ratio/angle gets clamped strictly to [0, 4] without throwing/warning
    state.wheels[0].slipRatio = -4.5;
    state.wheels[0].slipAngle = 3.2;
    state.wheels[1].slipRatio = -2.8;

    live.update(state, 0.5, sim, 16, false, true, 0.9, "cockpit", 0.8);
    expect(live.tiresRoadWorklet.parameters.get("slipFR").value).toBe(4);
    expect(live.tiresRoadWorklet.parameters.get("slipFL").value).toBe(4);
    expect(live._cornerSlips[0]).toBeLessThanOrEqual(4);
    expect(live._cornerSlips[1]).toBeLessThanOrEqual(4);

    // And driving on does not bring them back
    expect(live.wind).toBeUndefined();
    expect(live.brakes).toBeUndefined();
    expect(live.tires.every((v) => !v.rub)).toBe(true);

    // resetMotion mutates preallocated kerbThudAfter in place (zero allocation)
    live.kerbThudAfter[0] = 42;
    live.kerbThudAfter[1] = 99;
    live.resetMotion();
    expect(live.kerbThudAfter).toBe(thudBuf);
    expect(live.kerbThudAfter[0]).toBe(0);
    expect(live.kerbThudAfter[1]).toBe(0);
  });
});

describe("material-aware crash, part-detach, debris & continuous damage audio", () => {
  // Strict Chrome-spec AudioParam & AudioContext recorder that asserts every single
  // scheduled value stays finite, inside [minValue, maxValue], and strictly positive for exp ramps.
  class StrictParam {
    constructor(min, max, def = 0) {
      this.minValue = min;
      this.maxValue = max;
      this.defaultValue = def;
      this._value = def;
      this.events = [];
    }
    get value() { return this._value; }
    set value(v) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(this.minValue);
      expect(v).toBeLessThanOrEqual(this.maxValue);
      this._value = v;
    }
    cancelScheduledValues() {}
    setValueAtTime(v, t) {
      expect(Number.isFinite(v)).toBe(true);
      expect(Number.isFinite(t)).toBe(true);
      expect(t).toBeGreaterThanOrEqual(0);
      expect(v).toBeGreaterThanOrEqual(this.minValue);
      expect(v).toBeLessThanOrEqual(this.maxValue);
      this._value = v;
      this.events.push({ op: "set", v, t });
    }
    setTargetAtTime(v, t, tc) {
      expect(Number.isFinite(v)).toBe(true);
      expect(Number.isFinite(t)).toBe(true);
      expect(Number.isFinite(tc)).toBe(true);
      expect(tc).toBeGreaterThan(0);
      expect(v).toBeGreaterThanOrEqual(this.minValue);
      expect(v).toBeLessThanOrEqual(this.maxValue);
      this._value = v;
      this.events.push({ op: "target", v, t, tc });
    }
    linearRampToValueAtTime(v, t) {
      expect(Number.isFinite(v)).toBe(true);
      expect(Number.isFinite(t)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(this.minValue);
      expect(v).toBeLessThanOrEqual(this.maxValue);
      this._value = v;
      this.events.push({ op: "lin", v, t });
    }
    exponentialRampToValueAtTime(v, t) {
      expect(Number.isFinite(v)).toBe(true);
      expect(Number.isFinite(t)).toBe(true);
      expect(v).toBeGreaterThan(0);
      expect(v).toBeGreaterThanOrEqual(this.minValue);
      expect(v).toBeLessThanOrEqual(this.maxValue);
      this._value = v;
      this.events.push({ op: "exp", v, t });
    }
  }

  function makeStrictContext(sampleRate = 48000, withPanner = true) {
    const nyq = sampleRate / 2;
    const log = { oscs: [], sources: [], filters: [], panners: [], gains: [], shapers: [], edges: [] };
    const trackConnect = (src) => (dst) => {
      log.edges.push([src, dst]);
      return dst;
    };
    class StrictContext {
      currentTime = 10;
      sampleRate = sampleRate;
      state = "running";
      destination = { connect: x => x, disconnect() {} };
      createBuffer = (_, n) => {
        const data = new Float32Array(n);
        return { length: n, sampleRate, getChannelData: () => data };
      };
      createGain = () => {
        const g = {
          gain: new StrictParam(-3.4e38, 3.4e38, 1),
          disconnected: false,
          disconnect() { this.disconnected = true; },
        };
        g.connect = trackConnect(g);
        log.gains.push(g);
        return g;
      };
      createBiquadFilter = () => {
        const f = {
          type: "lowpass",
          frequency: new StrictParam(0, nyq, 350),
          Q: new StrictParam(0.0001, 1000, 1),
          gain: new StrictParam(-40, 40, 0),
          disconnected: false,
          disconnect() { this.disconnected = true; },
        };
        f.connect = trackConnect(f);
        log.filters.push(f);
        return f;
      };
      createOscillator = () => {
        const o = {
          type: "sine",
          frequency: new StrictParam(-nyq, nyq, 440),
          startedAt: null,
          stoppedAt: null,
          disconnected: false,
          onended: null,
          disconnect() { this.disconnected = true; },
          start(when = 0) {
            expect(Number.isFinite(when)).toBe(true);
            this.startedAt = when;
          },
          stop(when = 0) {
            expect(Number.isFinite(when)).toBe(true);
            expect(when).toBeGreaterThan(this.startedAt ?? -1);
            this.stoppedAt = when;
          },
        };
        o.connect = trackConnect(o);
        log.oscs.push(o);
        return o;
      };
      createBufferSource = () => {
        const s = {
          buffer: null,
          loop: false,
          playbackRate: new StrictParam(-3.4e38, 3.4e38, 1),
          startedAt: null,
          offset: 0,
          stoppedAt: null,
          disconnected: false,
          onended: null,
          disconnect() { this.disconnected = true; },
          start(when = 0, off = 0) {
            expect(Number.isFinite(when)).toBe(true);
            expect(Number.isFinite(off)).toBe(true);
            expect(off).toBeGreaterThanOrEqual(0);
            this.startedAt = when;
            this.offset = off;
          },
          stop(when = 0) {
            expect(Number.isFinite(when)).toBe(true);
            expect(when).toBeGreaterThan(this.startedAt ?? -1);
            this.stoppedAt = when;
          },
        };
        s.connect = trackConnect(s);
        log.sources.push(s);
        return s;
      };
      createWaveShaper = () => {
        const w = { curve: null, oversample: "none", disconnect() {} };
        w.connect = trackConnect(w);
        log.shapers.push(w);
        return w;
      };
      createDynamicsCompressor = () => {
        const c = {
          threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 1 }, attack: { value: 0 }, release: { value: 0 },
          disconnect() {},
        };
        c.connect = trackConnect(c);
        return c;
      };
      resume = vi.fn(async () => { this.state = "running"; });
    }
    if (withPanner) {
      StrictContext.prototype.createStereoPanner = function () {
        const p = {
          pan: new StrictParam(-1, 1, 0),
          disconnected: false,
          disconnect() { this.disconnected = true; },
        };
        p.connect = trackConnect(p);
        log.panners.push(p);
        return p;
      };
    }
    return { StrictContext, log };
  }

  function reaches(edges, start, target, blocked = null) {
    const seen = new Set([start]);
    const queue = [start];
    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur === target) return true;
      for (const [u, v] of edges) {
        if (u === cur && v !== blocked && !seen.has(v)) {
          seen.add(v);
          queue.push(v);
        }
      }
    }
    return false;
  }

  it("routes impacts, partDetach, debrisBounce, scrape & steam through dedicated soft-clipped impactBus independent of channels.road", () => {
    const { StrictContext, log } = makeStrictContext(48000, true);
    vi.stubGlobal("AudioContext", StrictContext);
    const audio = new EngineAudio();
    audio.start();

    // Dedicated impactBus + 1024-sample tanh(1.45x)/tanh(1.45) 2x oversampled soft clipper
    expect(audio.impactBus).toBeDefined();
    expect(audio.impactBus.gain.value).toBe(1);
    expect(audio.impactClip).toBeDefined();
    expect(audio.impactClip.oversample).toBe("2x");
    expect(audio.impactClip.curve).toBeInstanceOf(Float32Array);
    expect(audio.impactClip.curve.length).toBe(1024);
    const k = 1.45;
    expect(audio.impactClip.curve[0]).toBeCloseTo(-1, 5);
    expect(audio.impactClip.curve[1023]).toBeCloseTo(1, 5);
    expect(audio.impactClip.curve[511] + audio.impactClip.curve[512]).toBeCloseTo(0, 6);
    const q3 = (768 * 2) / 1023 - 1;
    expect(audio.impactClip.curve[768]).toBeCloseTo(Math.tanh(q3 * k) / Math.tanh(k), 5);

    // Graph routing: impactBus reaches master & destination WITHOUT touching channels.road
    expect(reaches(log.edges, audio.impactBus, audio.ctx.destination, audio.channels.road)).toBe(true);
    expect(reaches(log.edges, audio.impactBus, audio.channels.road)).toBe(false);
    // Impact bus output trim leaves clean transient headroom below master ceiling
    const impactOutEdge = log.edges.find(([u]) => u === audio.impactClip);
    expect(impactOutEdge?.[1]?.gain?.value).toBeCloseTo(1.26, 5);
    // Master mute & mix.master gate impactBus cleanly
    expect(reaches(log.edges, audio.impactBus, audio.ctx.destination, audio.master)).toBe(false);
    expect(reaches(log.edges, audio.impactBus, audio.ctx.destination, audio.channels.master)).toBe(false);

    // Muting Road & wind slider leaves impactBus at unity; muting master silences it cleanly
    audio.setMix({ road: 0 });
    expect(audio.channels.road.gain.value).toBe(0);
    expect(audio.impactBus.gain.value).toBe(1);

    // Zero WaveShaperNode allocations during impacts or wheel detach (all pre-allocated in start())
    const shapersAtStart = log.shapers.length;
    const pBefore = log.panners.length;
    audio.impact(0.9, CRASH_MATERIAL.STEEL, 35, -0.5);
    audio.partDetach("wheel_fl", 0.5);
    audio.debrisBounce(0.8, CRASH_MATERIAL.STEEL, 0.7);
    expect(log.shapers.length).toBe(shapersAtStart);
    for (const p of log.panners.slice(pBefore)) {
      expect(reaches(log.edges, p, audio.impactBus)).toBe(true);
      expect(reaches(log.edges, p, audio.channels.road)).toBe(false);
    }

    // Master mute & mix.master = 0 cleanly silence the chain
    audio.setMix({ master: 0 });
    expect(audio.channels.master.gain.value).toBe(0);
    expect(audio.toggleMute()).toBe(true);
    expect(audio.master.gain.value).toBe(0);
  });

  it("synthesizes distinct material-aware multi-layer impacts across all 7 materials (0..6) with strict bounds, pan clamping, 35 ms debounce, and max-6 voice cap", () => {
    const { StrictContext, log } = makeStrictContext(32000, true);
    vi.stubGlobal("AudioContext", StrictContext);
    const audio = new EngineAudio();
    audio.start();

    const snap = () => ({
      oscs: log.oscs.length,
      sources: log.sources.length,
      filters: log.filters.length,
      panners: log.panners.length,
      shapers: log.shapers.length,
    });
    const sliceFrom = (s) => ({
      oscs: log.oscs.slice(s.oscs),
      sources: log.sources.slice(s.sources),
      filters: log.filters.slice(s.filters),
      panners: log.panners.slice(s.panners),
      shapers: log.shapers.slice(s.shapers),
    });

    // 1. Backward compatibility: 1-arg impact(severity) defaults to CONCRETE (2) centered
    const b0 = snap();
    audio.impact(0.75);
    const dDefault = sliceFrom(b0);
    expect(dDefault.oscs.length).toBeGreaterThanOrEqual(2);
    expect(dDefault.sources.length).toBeGreaterThanOrEqual(5); // low pink thump + carbon crunch + concrete wall boom & grit
    expect(dDefault.panners).toHaveLength(1);
    expect(dDefault.panners[0].pan.value).toBe(0);

    // 2. Sweep all 7 materials (0..6) and verify unique material signatures + strict bounds + zero WaveShaper allocs
    const byMat = {};
    for (let mat = 0; mat <= 6; mat++) {
      audio.ctx.currentTime += 0.5;
      const before = snap();
      const panIn = mat % 2 === 0 ? -2.2 : 2.4; // out-of-range pan -> must clamp to [-0.85, 0.85]
      audio.impact(0.85, mat, 32, panIn);
      const ev = sliceFrom(before);
      byMat[mat] = ev;
      expect(ev.oscs.length).toBeGreaterThanOrEqual(1);
      expect(ev.panners).toHaveLength(1);
      expect(ev.panners[0].pan.value).toBeCloseTo(mat % 2 === 0 ? -0.85 : 0.85, 5);
      expect(ev.shapers).toHaveLength(0);
    }

    // 0 RUBBER: crisp ~10 ms pneumatic slap (360–920 Hz), damped body (< 130 Hz), + t+0.055 s rebound thump, zero metallic ring
    const rubberOscs = byMat[CRASH_MATERIAL.RUBBER].oscs;
    expect(rubberOscs.every(o => o.frequency.events[0].v < 130)).toBe(true);
    expect(rubberOscs.some(o => Math.abs((o.startedAt - rubberOscs[0].startedAt) - 0.055) < 0.002)).toBe(true);
    expect(byMat[CRASH_MATERIAL.RUBBER].filters.some(f => f.frequency.value >= 360 && f.frequency.value <= 920)).toBe(true);

    // 1 STEEL: nonlinear FM metallic clangor (75–165 ms, no 310 ms gong!), FM modRatio ~2.73 (35–55 ms),
    // corrugated slap in first 22 ms, and staggered buckle transient at t + 0.018 s (±4 ms)
    const steelEv = byMat[CRASH_MATERIAL.STEEL];
    const steelT0 = steelEv.oscs[0].startedAt;
    const steelModalOscs = steelEv.oscs.filter(o => o.frequency.events[0].v > 240 && o.startedAt === steelT0);
    // 4 plate modes + 1 inharmonic FM modulator at 2.73x lead mode
    expect(steelModalOscs.length).toBe(5);
    const modeDurs = steelModalOscs.map(o => (o.stoppedAt - o.startedAt) - 0.004);
    const fmModDurs = modeDurs.filter(d => d >= 0.034 && d <= 0.056);
    const ringDurs = modeDurs.filter(d => d >= 0.074 && d <= 0.166);
    expect(fmModDurs.length).toBe(1);
    expect(ringDurs.length).toBe(4);
    expect(Math.max(...modeDurs)).toBeLessThanOrEqual(0.166);
    // Staggered secondary metal-buckle transient at t + 0.018 s (±4 ms)
    expect(steelEv.oscs.some(o => {
      const dt = o.startedAt - steelT0;
      return dt >= 0.0135 && dt <= 0.0225;
    })).toBe(true);
    // Corrugated slap bursts in first 22 ms
    expect(steelEv.sources.filter(s => ((s.stoppedAt - s.startedAt) - 0.004) <= 0.023).length).toBeGreaterThanOrEqual(2);

    // 2 CONCRETE: low-mid chassis punch (55–145 Hz, NO 38 Hz 808 sine!), hollow wall boom (85–210 Hz), & 1.2–2.8 kHz grit
    const concEv = byMat[CRASH_MATERIAL.CONCRETE];
    expect(concEv.oscs[0].frequency.events[1].v).toBeGreaterThanOrEqual(55);
    expect(concEv.filters.some(f => f.frequency.value >= 1200 && f.frequency.value <= 2800)).toBe(true);
    expect(concEv.sources.length).toBeGreaterThanOrEqual(6);

    // 3 WOOD: NO studio wood-block/tom osc (> 220 Hz); dull short trunk thud (< 70 ms) + staggered fibrous cracks (1.4–3.8 kHz)
    const woodEv = byMat[CRASH_MATERIAL.WOOD];
    const woodT0 = woodEv.oscs[0].startedAt;
    expect(woodEv.oscs).toHaveLength(1);
    expect((woodEv.oscs[0].stoppedAt - woodEv.oscs[0].startedAt) - 0.004).toBeLessThan(0.070);
    expect(woodEv.sources.some(s => Math.abs((s.startedAt - woodT0) - 0.014) < 0.002)).toBe(true);
    expect(woodEv.sources.some(s => Math.abs((s.startedAt - woodT0) - 0.032) < 0.002)).toBe(true);

    // 4 ROCK: brittle granite crack (680–1450 Hz) + staggered stone-chip/gravel scatter (2.4–5.4 kHz across t+0.02..0.16 s)
    const rockEv = byMat[CRASH_MATERIAL.ROCK];
    const rockT0 = rockEv.oscs[0].startedAt;
    expect(rockEv.filters.some(f => f.frequency.value >= 680 && f.frequency.value <= 1450)).toBe(true);
    const rockScatter = rockEv.sources.filter(s => (s.startedAt - rockT0) >= 0.020 && (s.startedAt - rockT0) <= 0.165);
    expect(rockScatter.length).toBeGreaterThanOrEqual(4);

    // 5 FOAM: crisp <= 68 ms dry polystyrene crunch-pop (900–2600 Hz), subtle ~180 Hz thump, zero sub-bass
    const foamEv = byMat[CRASH_MATERIAL.FOAM];
    const foamT0 = foamEv.oscs[0].startedAt;
    const foamEnds = [...foamEv.oscs, ...foamEv.sources].map(n => (n.stoppedAt - foamT0) - 0.004);
    expect(Math.max(...foamEnds)).toBeLessThanOrEqual(0.068);
    expect(foamEv.oscs[0].frequency.events[0].v).toBeGreaterThan(150);
    expect(foamEv.sources.length).toBe(2);

    // 6 PLASTIC: short < 55 ms dead hollow polyurethane thwack (750–1550 Hz + ~190 Hz), ZERO 540->485 Hz cartoon boing!
    const plastEv = byMat[CRASH_MATERIAL.PLASTIC];
    const plastT0 = plastEv.oscs[0].startedAt;
    const plastEnds = [...plastEv.oscs, ...plastEv.sources].map(n => (n.stoppedAt - plastT0) - 0.004);
    expect(Math.max(...plastEnds)).toBeLessThan(0.055);
    expect(plastEv.oscs).toHaveLength(1);
    expect(plastEv.oscs.some(o => o.frequency.events[0].v > 300)).toBe(false);
    expect(plastEv.filters.some(f => f.frequency.value >= 750 && f.frequency.value <= 1550)).toBe(true);

    // 3. Strict 35 ms per-material debounce
    audio.ctx.currentTime += 1.0;
    const dStart = snap();
    audio.impact(0.9, CRASH_MATERIAL.STEEL, 28, 0.4);
    const afterFirst = snap();
    expect(afterFirst.panners).toBe(dStart.panners + 1);
    audio.ctx.currentTime += 0.020; // within 35 ms -> blocked!
    audio.impact(0.9, CRASH_MATERIAL.STEEL, 28, 0.4);
    expect(snap().panners).toBe(afterFirst.panners);
    audio.ctx.currentTime += 0.020; // now 40 ms elapsed -> allowed!
    audio.impact(0.9, CRASH_MATERIAL.STEEL, 28, 0.4);
    expect(snap().panners).toBe(afterFirst.panners + 1);

    // 4. Strict max-6 concurrent crash-burst voice cap
    audio.ctx.currentTime += 1.0;
    const capStart = snap();
    for (let mat = 0; mat <= 6; mat++) audio.impact(0.8, mat, 25, 0);
    // Materials 0..5 fill all 6 slots; 7th (material 6) is strictly capped!
    expect(snap().panners - capStart.panners).toBe(6);
    // Firing onended on the first event disconnects its panner & frees a slot immediately
    const capEv = sliceFrom(capStart);
    const firstPanner = capEv.panners[0];
    expect(firstPanner.disconnected).toBe(false);
    for (const o of capEv.oscs) o.onended?.();
    for (const s of capEv.sources) s.onended?.();
    expect(firstPanner.disconnected).toBe(true);
    audio.ctx.currentTime += 0.05;
    audio.impact(0.8, CRASH_MATERIAL.PLASTIC, 25, 0.5);
    expect(snap().panners - capStart.panners).toBe(7);

    // 5. Corrupt & non-positive inputs + mono AudioContext fallback (no createStereoPanner)
    const badStart = snap();
    audio.impact(NaN, 1, 20, 0);
    audio.impact(0, 2, 20, 0);
    audio.impact(-0.5, 2, 20, 0);
    audio.impact(Infinity, 2, 20, 0);
    expect(snap().panners).toBe(badStart.panners);
    audio.ctx.currentTime += 0.5;
    expect(() => audio.impact(0.6, NaN, Infinity, NaN)).not.toThrow();

    const { StrictContext: MonoCtx } = makeStrictContext(44100, false);
    vi.stubGlobal("AudioContext", MonoCtx);
    const mono = new EngineAudio();
    mono.start();
    expect(() => mono.impact(0.8, CRASH_MATERIAL.STEEL, 40, -0.7)).not.toThrow();
  });

  it("enforces partDetach() and debrisBounce() acoustic differentiation, pan safety, and strict rate limits", () => {
    const { StrictContext, log } = makeStrictContext(48000, true);
    vi.stubGlobal("AudioContext", StrictContext);
    const audio = new EngineAudio();
    audio.start();

    const snap = () => ({ oscs: log.oscs.length, sources: log.sources.length, panners: log.panners.length });

    // 1. partDetach: wing crack-rip vs wheel heavy metallic bolt-shear CLANK
    const w0 = snap();
    audio.partDetach("frontWing", -1.5);
    const w1 = snap();
    expect(w1.panners - w0.panners).toBe(1);
    expect(log.panners[w0.panners].pan.value).toBeCloseTo(-0.85, 5);
    const wingOscCount = w1.oscs - w0.oscs;

    // Duplicate aero detach within 40 ms debounce is dropped
    audio.ctx.currentTime += 0.015;
    audio.partDetach("rearWing", -0.3);
    expect(snap().panners).toBe(w1.panners);

    // Wheel detach fires violent titanium bolt snap + brief FM shear (< 90 ms) + hollow wheel thump (95–155 Hz)
    const wh0 = snap();
    audio.partDetach("wheel_fr", 1.9);
    const wh1 = snap();
    expect(wh1.panners - wh0.panners).toBe(1);
    expect(log.panners[wh0.panners].pan.value).toBeCloseTo(0.85, 5);
    expect(wh1.oscs - wh0.oscs).toBeGreaterThanOrEqual(wingOscCount + 5);
    const wheelShearOscs = log.oscs.slice(wh0.oscs).filter(o => o.frequency.events[0].v > 500);
    expect(wheelShearOscs.length).toBe(4); // 3 shear modes + 1 FM modulator
    for (const o of wheelShearOscs) {
      expect((o.stoppedAt - o.startedAt) - 0.004).toBeLessThan(0.090);
    }

    // Non-string / null partKind never throws after debounce expires
    audio.ctx.currentTime += 0.25;
    expect(() => audio.partDetach(null, NaN)).not.toThrow();
    audio.ctx.currentTime += 0.25;
    expect(() => audio.partDetach(undefined, Infinity)).not.toThrow();

    // 2. debrisBounce: strict 45 ms rate limit + full stereo pan [-0.9, 0.9] + crisp 22–48 ms shards
    audio.ctx.currentTime += 0.5;
    const db0 = snap();
    audio.debrisBounce(0.85, CRASH_MATERIAL.STEEL, -1.8);
    const db1 = snap();
    expect(db1.panners - db0.panners).toBe(1);
    expect(log.panners[db0.panners].pan.value).toBeCloseTo(-0.9, 5);
    for (const o of log.oscs.slice(db0.oscs)) {
      const dur = (o.stoppedAt - o.startedAt) - 0.004;
      expect(dur).toBeGreaterThanOrEqual(0.020);
      expect(dur).toBeLessThanOrEqual(0.050);
    }

    // Calls at +15 ms and +40 ms are strictly dropped (45 ms minimum interval!)
    audio.ctx.currentTime += 0.015;
    audio.debrisBounce(0.9, CRASH_MATERIAL.RUBBER, 0.4);
    audio.ctx.currentTime += 0.025;
    audio.debrisBounce(0.9, CRASH_MATERIAL.PLASTIC, 0.7);
    expect(snap().panners).toBe(db1.panners);

    // After >= 45 ms elapsed, next bounce fires cleanly across each material type
    for (const mat of [CRASH_MATERIAL.RUBBER, CRASH_MATERIAL.WOOD, CRASH_MATERIAL.FOAM, CRASH_MATERIAL.PLASTIC]) {
      audio.ctx.currentTime += 0.060;
      const before = snap();
      audio.debrisBounce(0.75, mat, 0.5);
      const after = snap();
      expect(after.panners - before.panners).toBe(1);
      expect(after.oscs - before.oscs).toBe(1);
      expect(after.sources - before.sources).toBeGreaterThanOrEqual(1);
    }

    // Corrupt / tiny intensities & suspended / muted guard -> zero nodes
    audio.ctx.currentTime += 0.2;
    const quietStart = snap();
    audio.debrisBounce(0.01, 1, 0);
    audio.debrisBounce(NaN, 1, 0);
    audio.debrisBounce(Infinity, 1, 0);
    audio.toggleMute();
    audio.partDetach("wheel", 0.5);
    audio.debrisBounce(0.9, 1, 0.5);
    expect(snap().panners).toBe(quietStart.panners);
  });

  it("drives gritty metallic scrape + spark ticks, pressurized pulsing steam + boiling sputters, zero-call pristine latch, and full resetMotion cleanup", () => {
    const { StrictContext, log } = makeStrictContext(48000, true);
    vi.stubGlobal("AudioContext", StrictContext);
    const audio = new EngineAudio();
    // Pre-allocated typed arrays must be preserved in-place across resetMotion()
    const slotRefs = [
      audio._impactSlots, audio._impactMatAfter, audio._detachSlots, audio._detachAfter, audio._debrisSlots,
    ];
    audio.start();

    // 1. Pristine startup: continuous damage channels start silent at 0 and stay idle on clean laps
    expect(audio.scrapeGain.value).toBe(0);
    expect(audio.steamGain.value).toBe(0);
    // Metallic drag rasp oscillator is sawtooth routed into scrapeRasp strictly upstream of scrapeMaster (zero pristine leak!)
    const scrapeMasterNode = log.gains.find(g => g.gain === audio.scrapeGain);
    const scrapeRaspOsc = log.oscs.find(o => o.frequency === audio.scrapeRaspFreq);
    expect(scrapeRaspOsc).toBeDefined();
    expect(scrapeRaspOsc.type).toBe("sawtooth");
    expect(reaches(log.edges, scrapeRaspOsc, audio.scrapeRasp)).toBe(true);
    expect(reaches(log.edges, scrapeRaspOsc, scrapeMasterNode)).toBe(true);
    expect(reaches(log.edges, scrapeRaspOsc, audio.impactBus, scrapeMasterNode)).toBe(false);
    expect(audio.scrapeBands[0].Q.value).toBeCloseTo(3.8, 4);
    expect(audio.scrapeBands[1].Q.value).toBeCloseTo(5.4, 4);
    expect(audio.scrapeBands[2].Q.value).toBeCloseTo(4.6, 4);

    const scrapeSpy = vi.spyOn(audio.scrapeGain, "setTargetAtTime");
    const raspFreqSpy = vi.spyOn(audio.scrapeRaspFreq, "setTargetAtTime");
    const steamSpy = vi.spyOn(audio.steamGain, "setTargetAtTime");
    const scrapeSetSpy = vi.spyOn(audio.scrapeGain, "setValueAtTime");
    const steamSetSpy = vi.spyOn(audio.steamGain, "setValueAtTime");
    audio.setDamageState(0, 0.35, 0.45, 55); // radiator <= 0.35 -> steam stays 0; zero redundant calls!
    audio.setDamageState(0, 0, 0, 0, false);
    expect(audio.scrapeGain.value).toBe(0);
    expect(audio.steamGain.value).toBe(0);
    expect(scrapeSpy).not.toHaveBeenCalled();
    expect(raspFreqSpy).not.toHaveBeenCalled();
    expect(steamSpy).not.toHaveBeenCalled();
    expect(scrapeSetSpy).not.toHaveBeenCalled();
    expect(steamSetSpy).not.toHaveBeenCalled();

    // 2. Gritty metallic tarmac scrape: speed-scaled crackle playbackRate, sawtooth drag rasp (95–260 Hz),
    //    620/1680/3400 Hz bands, 16–48 Hz grit LFO, AND crisp 4.2–7.6 kHz spark micro-ticks (> 5 m/s)
    const srcBeforeScrape = log.sources.length;
    audio.setDamageState(0.85, 0.0, 0.0, 20);
    expect(audio.scrapeGain.value).toBeGreaterThan(0.15);
    expect(audio.scrapeGain.value).toBeLessThanOrEqual(0.50);
    expect(audio.steamGain.value).toBe(0);
    expect(audio.scrapeRate.value).toBeCloseTo(0.68 + 20 * 0.024, 4);
    expect(audio.scrapeRaspFreq.value).toBeCloseTo(105 + 20 * 1.8, 4);
    expect(audio.scrapeLfoFreq.value).toBeGreaterThanOrEqual(16);
    expect(audio.scrapeLfoFreq.value).toBeLessThanOrEqual(48);
    expect(log.sources.length).toBeGreaterThan(srcBeforeScrape); // spark micro-tick fired!
    const fLo20 = audio.scrapeBands[0].frequency.value;
    const fMid20 = audio.scrapeBands[1].frequency.value;
    const fHi20 = audio.scrapeBands[2].frequency.value;
    audio.ctx.currentTime += 0.12;
    audio.setDamageState(0.85, 0.0, 0.0, 65);
    expect(audio.scrapeRate.value).toBeCloseTo(Math.min(2.4, 0.68 + 65 * 0.024), 4);
    expect(audio.scrapeRaspFreq.value).toBeCloseTo(105 + 65 * 1.8, 4);
    expect(audio.scrapeBands[0].frequency.value).toBeGreaterThan(fLo20);
    expect(audio.scrapeBands[1].frequency.value).toBeGreaterThan(fMid20);
    expect(audio.scrapeBands[2].frequency.value).toBeGreaterThan(fHi20);
    // Extreme speed clamps drag rasp frequency cleanly at 260 Hz
    audio.setDamageState(0.85, 0.0, 0.0, 120);
    expect(audio.scrapeRaspFreq.value).toBeCloseTo(260, 4);

    // Stopped car (speed === 0) silences tarmac scrape while burst radiator (> 0.35) hisses with focused band-limited nozzle steam + wet boil sputter!
    const srcBeforeSteam = log.sources.length;
    audio.setDamageState(0.9, 0.85, 0.0, 0);
    expect(audio.scrapeGain.value).toBe(0);
    expect(audio.steamGain.value).toBeGreaterThan(0.03);
    expect(audio.steamGain.value).toBeLessThanOrEqual(0.08);
    expect(audio.steamFilter.type).toBe("highpass");
    expect(audio.steamFilter.frequency.value).toBeGreaterThanOrEqual(2800);
    expect(audio.steamFilter.frequency.value).toBeLessThanOrEqual(4200);
    expect(audio.steamShimmer.type).toBe("peaking");
    expect(audio.steamShimmer.gain.value).toBeCloseTo(2.2, 4);
    expect(audio.steamShimmer.frequency.value).toBeGreaterThanOrEqual(4400);
    expect(audio.steamLp.type).toBe("lowpass");
    expect(audio.steamLp.frequency.value).toBeCloseTo(8200, 0);
    expect(audio.steamLp.Q.value).toBeCloseTo(0.75, 4);
    audio.setDamageState(0.0, 0.85, 0.0, 0, true);
    expect(audio.steamLp.frequency.value).toBeCloseTo(6200, 0);
    audio.setDamageState(0.9, 0.85, 0.0, 0, false);
    expect(audio.steamLfoFreq.value).toBeGreaterThanOrEqual(1.15);
    expect(audio.steamLfoFreq.value).toBeLessThanOrEqual(2.0);
    expect(audio.steamLfoFreq2.value).toBeGreaterThanOrEqual(2.6);
    expect(audio.steamLfoFreq2.value).toBeLessThanOrEqual(4.9);
    expect(log.sources.length).toBeGreaterThan(srcBeforeSteam); // wet boiling sputter burst fired!

    // Pristine latch check: after transitioning back to 0, repeated pristine frames perform ZERO AudioParam calls
    // even if an asymptotic exponential tail left gain.value non-zero (e.g. 1e-5)!
    audio.setDamageState(0, 0, 0, 0, false);
    audio.scrapeGain._value = 1e-5;
    audio.steamGain._value = 1e-5;
    scrapeSpy.mockClear();
    steamSpy.mockClear();
    scrapeSetSpy.mockClear();
    steamSetSpy.mockClear();
    for (let k = 0; k < 5; k++) audio.setDamageState(0, 0, 0, 0, false);
    expect(scrapeSpy).not.toHaveBeenCalled();
    expect(steamSpy).not.toHaveBeenCalled();
    expect(scrapeSetSpy).not.toHaveBeenCalled();
    expect(steamSetSpy).not.toHaveBeenCalled();
    audio.scrapeGain._value = 0;
    audio.steamGain._value = 0;

    // 3. update(..., damageAudio) drives scrape, steam, AND deterministic engine misfire sputter (> 0.50)
    audio.resetMotion();
    expect(audio.scrapeGain.value).toBe(0);
    expect(audio.steamGain.value).toBe(0);
    audio.update(state, 1, sim, 16, false, false, 0, "chase", 0, null, 1, null, 0, {
      scrapeIntensity: 0, radiatorDamage: 0.2, engineDamage: 0.45,
    });
    const cleanPipe = audio.pipeLevel.value;
    const cleanInd = audio.induction.value;
    expect(audio._misfireMul).toBe(1);

    let minPipe = cleanPipe;
    let minInd = cleanInd;
    for (let k = 0; k < 24; k++) {
      audio.ctx.currentTime += 0.025;
      state.tick += 1;
      audio.update(state, 1, sim, 25, false, false, 0, "chase", 0, null, 1, null, 0, {
        scrapeIntensity: 0.75, radiatorDamage: 0.9, engineDamage: 0.95,
      });
      minPipe = Math.min(minPipe, audio.pipeLevel.value);
      minInd = Math.min(minInd, audio.induction.value);
    }
    expect(audio.scrapeGain.value).toBeGreaterThan(0.15);
    expect(audio.steamGain.value).toBeGreaterThan(0.03);
    expect(audio.steamGain.value).toBeLessThanOrEqual(0.08);
    expect(minPipe).toBeLessThan(cleanPipe * 0.85);
    expect(minInd).toBeLessThan(cleanInd * 0.95);

    // 4. resetMotion() clears ALL cooldowns, spark/steam timers, misfirePhase, and zeroes channels in-place
    audio.impact(0.8, CRASH_MATERIAL.STEEL, 30, 0);
    audio.partDetach("wheel_fl", 0);
    audio.debrisBounce(0.7, CRASH_MATERIAL.STEEL, 0);
    expect(audio._impactMatAfter[CRASH_MATERIAL.STEEL]).toBeGreaterThan(0);
    expect(audio._detachAfter[1]).toBeGreaterThan(0);
    expect(audio._debrisAfter).toBeGreaterThan(0);
    expect(audio._sparkTickAfter).toBeGreaterThan(0);
    expect(audio._steamSputterAfter).toBeGreaterThan(0);
    expect(audio._misfirePhase).toBeGreaterThan(0);
    audio.resetMotion();
    expect(audio.scrapeGain.value).toBe(0);
    expect(audio.steamGain.value).toBe(0);
    expect(audio._impactMatAfter[CRASH_MATERIAL.STEEL]).toBe(0);
    expect(audio._detachAfter[1]).toBe(0);
    expect(audio._debrisAfter).toBe(0);
    expect(audio._sparkTickAfter).toBe(0);
    expect(audio._steamSputterAfter).toBe(0);
    expect(audio._misfirePhase).toBe(0);
    expect(audio._impactSlots).toBe(slotRefs[0]);
    expect(audio._impactMatAfter).toBe(slotRefs[1]);
    expect(audio._detachSlots).toBe(slotRefs[2]);
    expect(audio._detachAfter).toBe(slotRefs[3]);
    expect(audio._debrisSlots).toBe(slotRefs[4]);
    // Rapid R restart: immediate post-reset impact is NOT blocked by stale cooldown!
    const pAfterReset = log.panners.length;
    audio.impact(0.8, CRASH_MATERIAL.STEEL, 30, 0);
    expect(log.panners.length).toBe(pAfterReset + 1);

    // 5. toggleMute() silences active scrape/steam and prevents raising gains while muted
    audio.setDamageState(0.9, 0.95, 0.8, 40);
    expect(audio.scrapeGain.value).toBeGreaterThan(0);
    expect(audio.steamGain.value).toBeGreaterThan(0);
    expect(audio.toggleMute()).toBe(true);
    expect(audio.scrapeGain.value).toBe(0);
    expect(audio.steamGain.value).toBe(0);
    audio.setDamageState(1, 1, 1, 80);
    expect(audio.scrapeGain.value).toBe(0);
    expect(audio.steamGain.value).toBe(0);

    // 6. Corrupt NaN/Infinity damage state stays strictly valid
    expect(audio.toggleMute()).toBe(false);
    expect(() => audio.setDamageState(NaN, Infinity, -5, Infinity)).not.toThrow();
    expect(audio.scrapeGain.value).toBe(0);
    expect(audio.steamGain.value).toBe(0);
  });

  it("anchors the first gain ramp at engagement without resetting an overlapping cut", () => {
    const {StrictContext} = makeStrictContext();
    vi.stubGlobal("AudioContext",StrictContext);
    const audio=new EngineAudio();
    audio.start();
    const duck=audio.engineDuck.gain;
    duck.cancelAndHoldAtTime=vi.fn();
    audio.ctx.currentTime=12;
    audio.shiftCut(false);
    expect(duck.events[0]).toEqual({op:"set",v:1,t:12});
    expect(duck.events[1].t).toBeCloseTo(12.002);
    duck.events.length=0;
    audio._duckEngine(.7,.125,12.01);
    expect(duck.cancelAndHoldAtTime).toHaveBeenLastCalledWith(12.01);
    expect(duck.events[0].op).toBe("lin");
    expect(duck.events[0].v).toBeCloseTo(.7);
    duck.events.length=0;
    audio._duckEngine(.72,.125,13);
    expect(duck.events[0]).toEqual({op:"set",v:1,t:13});
  });

  it("clamps shiftCut() duck safely in [0, 1] and clamps update() filter frequencies strictly within nyquistCap(ctx)", () => {
    // Test low sample rate (16000 Hz -> nyquistCap = 7200 Hz) to verify strict upper clamps
    const { StrictContext } = makeStrictContext(16000, true);
    vi.stubGlobal("AudioContext", StrictContext);
    const audio = new EngineAudio();
    audio.start();

    // 1. shiftCut() clamps out-of-range duck.value safely into [0, 1] without cancelAndHoldAtTime
    audio.engineDuck.gain._value = 2.4;
    audio.shiftCut(false);
    const evNoHold = audio.engineDuck.gain.events;
    expect(evNoHold[0].op).toBe("set");
    expect(evNoHold[0].v).toBe(1);
    for (const e of evNoHold) {
      expect(e.v).toBeGreaterThanOrEqual(0);
      expect(e.v).toBeLessThanOrEqual(1);
    }

    // 2. shiftCut() invokes cancelAndHoldAtTime when available and clamps into [0, 1]
    const cancelHoldSpy = vi.fn();
    audio.engineDuck.gain.cancelAndHoldAtTime = cancelHoldSpy;
    audio.engineDuck.gain._value = -0.3;
    audio.shiftCut(true);
    expect(cancelHoldSpy).toHaveBeenCalledOnce();
    for (const e of audio.engineDuck.gain.events) {
      expect(e.v).toBeGreaterThanOrEqual(0);
      expect(e.v).toBeLessThanOrEqual(1);
    }

    // 3. update() clamps cutoff, runner, and all high-frequency filters strictly within nyquistCap (7200 Hz)
    const fastState = {
      tick: 500, speed: 120, quat: [0, 0, 0, 1],
      wheels: [-0.84, 0.84, -0.84, 0.84].map(x => ({
        pos: [x, 0, 0], compression: 0.13, slipAngle: 0.25, slipRatio: -0.95,
      })),
    };
    const hiSim = { rpm: () => 8500, gear: () => 6, tireTemp: () => 110 };
    expect(() => audio.update(fastState, 1, hiSim, 16, false, false, 0.9, "chase", 0.5, null, 2.0)).not.toThrow();
    const nyq = 16000 * 0.45;
    expect(audio.cutoff.value).toBeLessThanOrEqual(nyq);
    expect(audio.runner.value).toBeLessThanOrEqual(nyq);
    expect(audio.floorScrapeLo.frequency.value).toBeLessThanOrEqual(nyq);
    expect(audio.floorScrapeHi.frequency.value).toBeLessThanOrEqual(nyq);
    expect(audio.tires[0].lockTear.cutoff.value).toBeLessThanOrEqual(nyq);
  });

  it("puts the change in road sound on the tyre crossing loose rubber within seven metres", () => {
    // With the opposite side in loud grass, opening both output filters
    // used to make the largest change on the wrong side. Compare two
    // otherwise identical streams, including their suspension and wind.
    for (const sr of [32000, 44100, 48000, 96000]) for (const pan of [-1, 1]) {
      const synth = new TiresRoadSynth(sr), reference = new TiresRoadSynth(sr);
      const near = pan < 0 ? 0 : 1;
      const make = () => Array.from({ length: 4 }, () => new Float32Array(128));
      const a = make(), b = make(), energy = [0,0];
      const tune = vi.spyOn(near ? synth.marbleHiR : synth.marbleHiL, "tune");
      const side = near ? [1,0,1,0] : [0,1,0,1];
      const params = { speed: [35], cockpit: [1], marble: [0], marblePan: [pan] };
      [params.surfFL,params.surfFR,params.surfRL,params.surfRR] = side.map(v => [v]);
      let amount = 0;
      const follow = 1 - Math.exp(-128 / (sr * .04));
      const crossing = Math.floor(sr * .2 / 128);
      for (let block = -Math.ceil(sr * .3 / 128); block < crossing; ++block) {
        if (block >= 0) amount += (.47 - amount) * follow;
        params.marble[0] = amount;
        synth.render(...a, params);
        params.marble[0] = 0;
        reference.render(...b, params);
        for (let c = 0; c < 2; ++c) for (let j = 0; j < 128; ++j)
          energy[c] += (a[2+c][j] - b[2+c][j]) ** 2;
      }
      expect(tune).toHaveBeenCalled();
      expect(energy[near]).toBeGreaterThan(16 * energy[1-near]);
    }
  });

  it("keeps rubber strikes on the loaded asphalt side of a split surface", () => {
    const strikes = (surfaces, pan, speed = 35, wet = 0, off = 1) => {
      const synth = new TiresRoadSynth(48000);
      // Count the actual resonator attacks. The opposite side also
      // has audible gravel and a little stereo bleed from the floor.
      const left = vi.spyOn(synth.marbleHiL, "tune");
      const right = vi.spyOn(synth.marbleHiR, "tune");
      const p = { speed: [speed], offTrack: [off], wetness: [wet], marble: [.47], marblePan: [pan] };
      if (surfaces) [p.surfFL,p.surfFR,p.surfRL,p.surfRR] = surfaces.map(v => [v]);
      const buf = () => new Float32Array(34560);
      synth.render(buf(),buf(),buf(),buf(),p);
      return [left.mock.calls.length > 0, right.mock.calls.length > 0];
    };
    expect(strikes([1,0,1,0],1)).toEqual([false,true]);
    expect(strikes([0,2,0,2],-1)).toEqual([true,false]);
    expect(strikes([0,1,1,2],0)).toEqual([true,false]);
    expect(strikes([1,0,0,2],0)).toEqual([true,true]);
    expect(strikes([1,1,1,1],0)).toEqual([false,false]);
    expect(strikes(null,0)).toEqual([false,false]);
    expect(strikes(null,0,35,0,0)).toEqual([true,true]);
    expect(strikes([0,0,0,0],0,22)).toEqual([false,false]);
    expect(strikes([0,0,0,0],0,26.5)).toEqual([false,false]);
    expect(strikes([0,0,0,0],0,35,.35)).toEqual([false,false]);
  });

  it("synthesizes phase-coherent stick-slip tires (low hiss, axle split, breakaway pitch sag, lockup carcass hop), marbles, and dComp suspension conduction across 32–96 kHz", () => {
    const SR = 48000;
    const spectralMetrics = (buf, sr = SR) => {
      const M = 1024;
      const skip = Math.round(sr * 0.15);
      const wins = 6;
      const stride = Math.max(1, Math.floor((buf.length - skip - M) / wins));
      const mag2 = new Float64Array(M / 2);
      for (let w = 0; w < wins; w++) {
        const s0 = skip + w * stride;
        for (let k = 1; k < M / 2; k++) {
          const ang = (2 * Math.PI * k) / M;
          let re = 0, im = 0;
          for (let n = 0; n < M; n++) {
            const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (M - 1));
            const x = buf[s0 + n] * win;
            re += x * Math.cos(ang * n);
            im -= x * Math.sin(ang * n);
          }
          mag2[k] += (re * re + im * im) / wins;
        }
      }
      let logSum = 0, linSum = 0, cnt = 0, peakBin = 1, peakP = 0, lowE = 0, totE = 0;
      for (let k = 1; k < M / 2; k++) {
        const p = mag2[k];
        const f = (k * sr) / M;
        totE += p;
        if (f < 160) lowE += p;
        if (f >= 400 && f <= 2600 && p > peakP) { peakP = p; peakBin = k; }
        if (f >= 400 && f <= 3500) {
          logSum += Math.log(p + 1e-18);
          linSum += p;
          cnt++;
        }
      }
      return {
        sfm: (linSum / cnt) > 1e-18 ? Math.exp(logSum / cnt) / (linSum / cnt) : 1,
        peakHz: (peakBin * sr) / M,
        lowRatio: totE > 1e-18 ? lowE / totE : 0,
      };
    };

    const run = (over, sec = 0.75, sr = SR) => {
      const n = Math.round(sr * sec);
      const tL = new Float32Array(n), tR = new Float32Array(n), rL = new Float32Array(n), rR = new Float32Array(n);
      new TiresRoadSynth(sr).render(tL, tR, rL, rR, tiresRoadParams(over));
      return { tL, tR, rL, rR };
    };

    // 1. Straight-line cockpit asphalt stays warm & cavity-driven (low >2 kHz hiss ratio, zero waterfall static!)
    const straight = run({ speed: [50], cockpit: [1], camWind: [0.78] });
    expect(hfRatio(straight.rL, SR, 2000)).toBeLessThan(0.06);

    // 2. Limit-grip raspy vulcanized stick-slip: authentic non-siren texture (0.22 <= SFM <= 0.48), front higher than rear, breakaway pitch sag!
    const frontPeak = run({ speed: [35], slipFL: [1.02], slipFR: [1.02], cockpit: [1] });
    const rearPeak = run({ speed: [35], slipRL: [1.02], slipRR: [1.02], cockpit: [1] });
    const frontSlide = run({ speed: [35], slipFL: [1.45], slipFR: [1.45], cockpit: [1] });
    const fmPeak = spectralMetrics(frontPeak.tL);
    const rmPeak = spectralMetrics(rearPeak.tL);
    const fmSlide = spectralMetrics(frontSlide.tL);
    expect(fmPeak.sfm).toBeGreaterThanOrEqual(0.22);
    expect(fmPeak.sfm).toBeLessThanOrEqual(0.48);
    expect(rmPeak.sfm).toBeGreaterThanOrEqual(0.22);
    expect(rmPeak.sfm).toBeLessThanOrEqual(0.48);
    expect(fmPeak.peakHz).toBeGreaterThan(rmPeak.peakHz * 1.25);
    expect(fmSlide.peakHz).toBeLessThan(fmPeak.peakHz);

    // 3. Full lockup includes genuine hollow carcass flat-spot hop energy (< 160 Hz) alongside shear shriek
    const lock = run({ speed: [34], slipFL: [2.2], slipFR: [2.2], lockFL: [1], lockFR: [1], cockpit: [1] });
    const lockM = spectralMetrics(lock.tL);
    expect(lockM.lowRatio).toBeGreaterThan(0.03);
    expect(stats(lock.tL, lock.tR).peak).toBeLessThan(0.95);

    // 4. Off-line rubber pings add crisp >1.8 kHz carbon-floor clicks at racing speed
    const clean38 = run({ speed: [38], cockpit: [1], marble: [0] }, 0.85);
    const marble38 = run({ speed: [38], cockpit: [1], marble: [0.9] }, 0.85);
    const marbleSlow = run({ speed: [12], cockpit: [1], marble: [0.9] }, 0.5);
    const cleanSlow = run({ speed: [12], cockpit: [1], marble: [0] }, 0.5);
    expect(hfRatio(marble38.rL, SR, 1800)).toBeGreaterThan(hfRatio(clean38.rL, SR, 1800) * 1.8);
    expect(Math.abs(hfRatio(marbleSlow.rL, SR, 1800) - hfRatio(cleanSlow.rL, SR, 1800))).toBeLessThan(0.02);

    // 5. Real dCompFL..RR suspension impulse conduction: L/R stereo localization + SR invariance + NaN safety
    const dCompRms = [];
    for (const rate of [32000, 44100, 48000, 96000]) {
      const n = Math.round(rate * 0.45);
      const pulse = new Float32Array(n);
      const pStart = Math.round(rate * 0.05), pLen = Math.round(rate * 0.025);
      for (let i = 0; i < pLen; i++) pulse[pStart + i] = 3.2 * Math.sin((Math.PI * i) / pLen);
      const tL = new Float32Array(n), tR = new Float32Array(n), rL = new Float32Array(n), rR = new Float32Array(n);
      new TiresRoadSynth(rate).render(tL, tR, rL, rR, tiresRoadParams({ speed: [0], dCompFL: pulse, cockpit: [1] }));
      const st = stats(rL, rR);
      expect(st.bad).toBe(0);
      expect(st.peak).toBeLessThan(0.95);
      expect(st.rmsL).toBeGreaterThan(st.rmsR * 1.8);
      expect(st.rmsL).toBeGreaterThan(0.015);
      dCompRms.push(st.rmsL);
    }
    expect(Math.max(...dCompRms) / Math.min(...dCompRms)).toBeLessThan(1.18);

    // NaN/Infinity on dComp & marble stays 100% finite
    const badBuf = run({ speed: [30], dCompFL: [NaN], dCompFR: [Infinity], dCompRL: [-Infinity], dCompRR: [NaN], marble: [Infinity] }, 0.15);
    expect(stats(badBuf.rL, badBuf.rR).bad).toBe(0);

    // 6. BrakeSynth initial apply produces crisp 3–12 ms dry metallic-carbon pad contact clack
    const brkN = Math.round(SR * 0.35);
    const bL = new Float32Array(brkN), bR = new Float32Array(brkN);
    new BrakeSynth(SR).render(bL, bR, brakeParams({ brake: [0.85], speed: [38], preLockL: [0], preLockR: [0], cockpit: [0] }));
    const clackSlice = bL.subarray(0, Math.round(SR * 0.015));
    const tailSlice = bL.subarray(Math.round(SR * 0.14), Math.round(SR * 0.32));
    const clackSt = stats(clackSlice, clackSlice), tailSt = stats(tailSlice, tailSlice);
    const clackHfRms = Math.sqrt(hfRatio(clackSlice, SR, 1800)) * clackSt.rms;
    const tailHfRms = Math.sqrt(hfRatio(tailSlice, SR, 1800)) * tailSt.rms;
    expect(clackHfRms).toBeGreaterThan(tailHfRms * 1.35);
    expect(clackSt.peak).toBeGreaterThan(tailSt.rms * 2.5);
    expect(stats(bL, bR).maxJump).toBeLessThan(0.65);
  }, 30_000);

  it("wires dCompFL..RR and marble to ar01-tires-road, plays pressurized tire blowouts, upgrades impact fracture/rim/rattle layers, and gates engine-fire crackle at engDmg > 0.70", async () => {
    const { StrictContext, log } = makeStrictContext(48000, true);
    class StrictWorkletNode {
      constructor(_, name) {
        this.name = name;
        this.parameters = new Map();
        const names = name === "ar01-four"
          ? ["rpm", "load"]
          : name === "ar01-brakes"
            ? ["brake", "speed", "rollL", "rollR", "loadL", "loadR", "heatL", "heatR",
               "preLockL", "preLockR", "wetness", "surface", "cockpit", "doppler"]
            : ["speed", "slipFL", "slipFR", "slipRL", "slipRR", "loadFL", "loadFR", "loadRL", "loadRR",
               "lockFL", "lockFR", "lockRL", "lockRR", "preLockFL", "preLockFR", "tempF", "tempR",
               "kerbL", "kerbR", "bumpL", "bumpR", "offTrack", "wetness", "brake", "cockpit", "camWind",
               "yaw", "doppler", "dCompFL", "dCompFR", "dCompRL", "dCompRR", "marble"];
        for (const k of names) this.parameters.set(k, new StrictParam(-10, 15000, 0));
      }
      connect(dest) { return dest; }
      disconnect() {}
    }
    vi.stubGlobal("AudioWorkletNode", StrictWorkletNode);
    vi.stubGlobal("AudioContext", class extends StrictContext {
      audioWorklet = { addModule: vi.fn(async () => {}) };
    });

    const audio = new EngineAudio();
    const dCompRef = audio._cornerDComps;
    audio.start();
    await audio.ready;

    // 1. Suspension compression velocity dCompFL..RR (clamped [-5, 5]) & marble wiring
    const wState = {
      tick: 100, speed: 42, quat: [0, 0, 0, 1], latOffset: 0.85,
      wheels: [-0.84, 0.84, -0.84, 0.84].map(x => ({ pos: [x, 0, 0], compression: 0.05, slipAngle: 0, slipRatio: 0 })),
    };
    const wSim = { rpm: () => 6000, gear: () => 4, tireTemp: () => 85 };
    audio.update(wState, 0.8, wSim, 16, false, false, 0, "cockpit");
    wState.tick = 104;
    wState.wheels[1].compression = 0.09; // driver FL sharp compression -> +2.5 m/s
    wState.wheels[0].compression = 0.02; // driver FR sharp rebound -> -1.875 m/s
    audio.update(wState, 0.8, wSim, 16, false, false, 0, "cockpit");
    const tp = audio.tiresRoadWorklet.parameters;
    expect(tp.get("dCompFL").value).toBeCloseTo(2.5, 2);
    expect(tp.get("dCompFR").value).toBeCloseTo(-1.875, 2);
    expect(tp.get("marble").value).toBeGreaterThan(0.5);
    expect(audio._cornerDComps).toBe(dCompRef);

    // Extreme compression spike clamps strictly within [-5, 5]
    wState.tick = 108;
    wState.wheels[1].compression = 0.45;
    audio.update(wState, 0.8, wSim, 16, false, false, 0, "cockpit");
    expect(tp.get("dCompFL").value).toBe(5);

    // 2. Upgraded impact(): carbon fracture (<2 ms atk), windscreen crack, wheel-rim clang (420/785/1310/2190 Hz),
    //    and 3–5 staggered settling rattles across 0.18–0.92 s with ZERO extra panners/shapers!
    const snap = () => ({ oscs: log.oscs.length, sources: log.sources.length, filters: log.filters.length, panners: log.panners.length, shapers: log.shapers.length });
    const bImp = snap();
    audio.impact(0.90, CRASH_MATERIAL.CONCRETE, 45, -0.4);
    const impOscs = log.oscs.slice(bImp.oscs);
    const impSrcs = log.sources.slice(bImp.sources);
    const impFilts = log.filters.slice(bImp.filters);
    const t0 = impOscs[0].startedAt;
    expect(log.panners.length - bImp.panners).toBe(1);
    expect(log.shapers.length - bImp.shapers).toBe(0);
    // Wheel-rim clang modes staggered at t0 + 0.005 s (420, 785, 1310, 2190 Hz ±3% detune)
    const rimOscs = impOscs.filter(o => Math.abs((o.startedAt - t0) - 0.005) < 0.001);
    expect(rimOscs).toHaveLength(4);
    expect(rimOscs[0].frequency.events[0].v).toBeGreaterThan(395);
    expect(rimOscs[0].frequency.events[0].v).toBeLessThan(445);
    expect(rimOscs[3].frequency.events[0].v).toBeGreaterThan(2050);
    expect(rimOscs[3].frequency.events[0].v).toBeLessThan(2320);
    // Polycarbonate windscreen crack snap (> 3.4 kHz high-Q burst)
    expect(impFilts.some(f => f.frequency.value > 3400 && f.Q.value >= 4.5)).toBe(true);
    // 3–5 staggered settling rattles scheduled across 0.18–0.95 s
    const rattles = impSrcs.filter(s => (s.startedAt - t0) >= 0.175 && (s.startedAt - t0) <= 0.96);
    expect(rattles.length).toBeGreaterThanOrEqual(3);
    expect(rattles.length).toBeLessThanOrEqual(5);

    // 3. playTireBlowout(pan, intensity): deep 55–180 Hz rupture BANG + organic 0.95–1.35 s continuous pneumatic vent
    //    (ZERO periodic AM flutter LFOs!) + 6–9 discrete decelerating rubber-carcass wheel-arch slaps (115–380 Hz) + cleanup
    audio.ctx.currentTime += 1.0;
    const bBlow = snap();
    audio.playTireBlowout(-1.6, 1.0);
    const blOscs = log.oscs.slice(bBlow.oscs);
    const blSrcs = log.sources.slice(bBlow.sources);
    const blFilts = log.filters.slice(bBlow.filters);
    const blPans = log.panners.slice(bBlow.panners);
    const blShapers = log.shapers.slice(bBlow.shapers);
    expect(blPans).toHaveLength(1);
    expect(blShapers).toHaveLength(0);
    expect(blPans[0].pan.value).toBeCloseTo(-0.85, 5);
    expect(blOscs).toHaveLength(1); // rupture thump ONLY — zero periodic AM chopping LFOs!
    expect(blOscs[0].frequency.events[0].v).toBeGreaterThan(95);
    expect(blOscs[0].frequency.events[1].v).toBeLessThan(60);
    // Organic decaying swept pneumatic air-escape vent (0.95–1.35 s, sweeping 7.2 -> 1.9 kHz)
    const hissSrc = blSrcs.find(s => ((s.stoppedAt - s.startedAt) - 0.004) >= 0.95 && ((s.stoppedAt - s.startedAt) - 0.004) <= 1.35);
    expect(hissSrc).toBeDefined();
    expect(blFilts.some(f => f.frequency.events.length >= 2 && f.frequency.events[0].v >= 6400 && f.frequency.events[1].v <= 2200)).toBe(true);
    // 6–9 discrete decelerating low-mid wheel-arch rubber slaps staggered across t+0.11..1.35 s (18–32 ms each)
    const blT0 = blOscs[0].startedAt;
    const flapBodies = blSrcs.filter(s => {
      const dt = s.startedAt - blT0;
      const dur = (s.stoppedAt - s.startedAt) - 0.004;
      return dt >= 0.105 && dt <= 1.36 && dur >= 0.017 && dur <= 0.034;
    });
    expect(flapBodies.length).toBeGreaterThanOrEqual(12); // >= 6 discrete pairs (pinkBuf body + crackleBuf slap)
    expect(flapBodies.length).toBeLessThanOrEqual(18);
    // Node cleanup via onended disconnects panner cleanly
    expect(blPans[0].disconnected).toBe(false);
    for (const o of blOscs) o.onended?.();
    for (const s of blSrcs) s.onended?.();
    expect(blPans[0].disconnected).toBe(true);

    // Guarded when intensity <= 0, NaN, or muted
    audio.ctx.currentTime += 0.5;
    const bGuard = snap();
    audio.playTireBlowout(0, 0);
    audio.playTireBlowout(0, -1);
    audio.toggleMute();
    audio.playTireBlowout(0.5, 1.0);
    expect(log.panners.length).toBe(bGuard.panners);
    audio.toggleMute();
    audio.ctx.currentTime += 0.5;
    expect(() => audio.playTireBlowout(NaN, Infinity)).not.toThrow();

    // 4. Engine-bay fire: bold lapping turbulent flame roar (85/195/380 Hz) + punching crackles gated on engDmg > 0.70
    const fireSpy = vi.spyOn(audio.fireGain, "setTargetAtTime");
    audio.setDamageState(0, 0, 0.70, 20, true);
    expect(audio.fireGain.value).toBe(0);
    expect(fireSpy).not.toHaveBeenCalled();

    const srcBeforeFire = log.sources.length;
    audio.setDamageState(0, 0, 0.92, 20, true);
    expect(audio.fireGain.value).toBeGreaterThan(0.15);
    expect(audio.fireGain.value).toBeLessThanOrEqual(0.40);
    expect(audio.fireRoarFilter.frequency.value).toBeGreaterThanOrEqual(85);
    expect(audio.fireRoarFilter.frequency.value).toBeLessThanOrEqual(280);
    expect(log.sources.length).toBeGreaterThan(srcBeforeFire);

    audio.resetMotion();
    expect(audio.fireGain.value).toBe(0);
    expect(audio._marbleLevel).toBe(0);
    expect(audio._cornerDComps[0]).toBe(0);
    expect(audio._blowoutAfter).toBe(0);
    expect(audio._fireCrackleAfter).toBe(0);
  });

  it("synthesizes bit-exact, sample-rate-invariant realistic stadium crowd cheers with stereo applause, cockpit muffling, air-horn accent, and EngineAudio wiring", async () => {
    const baseParams = (over = {}) => ({
      excite: [0.65], burst: [0.95], applause: [0.85], horn: [0],
      proximity: [0.92], pan: [0], cockpit: [0], doppler: [1], ...over,
    });

    // 1. Exact 0.0 silence at rest
    const sRest = new CrowdCheerSynth(48000);
    const rL = new Float32Array(4800), rR = new Float32Array(4800);
    sRest.render(rL, rR, baseParams({ excite: [0], burst: [0], applause: [0], horn: [0] }));
    expect(stats(rL, rR).peak).toBe(0);

    // 2. Bit-exact across 128-sample quanta & sample-rate-invariant across 32-96 kHz
    const rmsList = [];
    for (const rate of [32000, 44100, 48000, 96000]) {
      const n = Math.round(rate * 0.65);
      const l1 = new Float32Array(n), r1 = new Float32Array(n);
      const l2 = new Float32Array(n), r2 = new Float32Array(n);
      const p = baseParams();
      new CrowdCheerSynth(rate).render(l1, r1, p);
      const blk = new CrowdCheerSynth(rate);
      for (let i = 0; i < n; i += 128) {
        const end = Math.min(n, i + 128);
        blk.render(l2.subarray(i, end), r2.subarray(i, end), p);
      }
      expect(l2.every((x, i) => x === l1[i])).toBe(true);
      expect(r2.every((x, i) => x === r1[i])).toBe(true);
      const st = stats(l1.subarray(Math.round(rate * 0.15)), r1.subarray(Math.round(rate * 0.15)));
      expect(st.bad).toBe(0);
      expect(st.peak).toBeLessThan(0.92);
      expect(st.rms).toBeGreaterThan(0.05);
      expect(Math.abs(st.corr)).toBeLessThan(0.80); // genuinely wide stereo crowd
      rmsList.push(st.rms);
    }
    expect(Math.max(...rmsList) / Math.min(...rmsList)).toBeLessThan(1.30);

    // 3. Cockpit helmet muffling cuts >2.2 kHz bright open-air shimmer & attenuates level; NaN-safe recovery
    const SR = 48000;
    const n = Math.round(SR * 0.75);
    const oL = new Float32Array(n), oR = new Float32Array(n);
    const cL = new Float32Array(n), cR = new Float32Array(n);
    new CrowdCheerSynth(SR).render(oL, oR, baseParams({ cockpit: [0], horn: [0.9] }));
    new CrowdCheerSynth(SR).render(cL, cR, baseParams({ cockpit: [1], horn: [0.9] }));
    expect(stats(cL, cR).rms).toBeLessThan(stats(oL, oR).rms * 0.78);
    expect(hfRatio(cL, SR, 2200)).toBeLessThan(hfRatio(oL, SR, 2200) * 0.65);

    const badSynth = new CrowdCheerSynth(NaN);
    const bL = new Float32Array(512), bR = new Float32Array(512);
    expect(() => badSynth.render(bL, bR, {
      excite: [NaN], burst: [Infinity], applause: [-Infinity], horn: [NaN],
      proximity: [Infinity], pan: [NaN], cockpit: [Infinity], doppler: [0],
    })).not.toThrow();
    expect(stats(bL, bR).bad).toBe(0);

    // 4. EngineAudio triggerCrowdCheer / updateCrowd / stopCrowdCheer lifecycle
    const { StrictContext } = makeStrictContext(48000, false);
    vi.stubGlobal("AudioContext", StrictContext);
    const audio = new EngineAudio();
    audio.start();
    await audio.ready;
    expect(MIX.crowd).toBeGreaterThan(0);
    expect(audio.channels.crowd).toBeDefined();
    audio.triggerCrowdCheer("beat_ghost", 1.0, -0.35);
    const vis = audio.updateCrowd({ excite: 0.6, applause: 0.5, proximity: 0.9, pan: -0.2, cockpit: 0, doppler: 1 }, 0.016);
    expect(vis).toBeGreaterThan(0.5);
    expect(audio._crowdBurst).toBeGreaterThan(0.8);
    audio.stopCrowdCheer();
    expect(audio._crowdBurst).toBe(0);
    expect(audio._crowdVisual).toBe(0);
  }, 30_000);

  it("wires pre-baked acoustic spaces (cockpit + trackside IR), stereo pit-wall aero whoosh, circuit breeze, and 3-osc AI rival Doppler pass-by", async () => {
    const { StrictContext } = makeStrictContext(48000, true);

    // 1. Graceful fallback when createConvolver is absent
    vi.stubGlobal("AudioContext", StrictContext);
    const noConv = new EngineAudio();
    noConv.start();
    await noConv.ready;
    expect(noConv.spaces).toBeNull();

    // 2. Full acoustic spaces wired when createConvolver is available
    const convNodes = [];
    class ConvContext extends StrictContext {
      createConvolver() {
        const n = {
          buffer: null,
          normalize: true,
          connect(dest) { return dest; },
          disconnect() {},
        };
        convNodes.push(n);
        return n;
      }
    }
    vi.stubGlobal("AudioContext", ConvContext);
    const live = new EngineAudio();
    live.start();
    await live.ready;
    expect(convNodes.length).toBe(2);
    expect(convNodes[0].buffer.getChannelData(0).length).toBeGreaterThan(1000);
    expect(convNodes[0].buffer.getChannelData(1).length).toBeGreaterThan(1000);
    expect(convNodes[1].buffer.getChannelData(0).length).toBeGreaterThan(4000);
    expect(convNodes[1].buffer.getChannelData(1).length).toBeGreaterThan(4000);
    expect(live.spaces?.cockGain).toBeDefined();
    expect(live.spaces?.trackGain).toBeDefined();

    // 3. Acoustic space balance tracks cockpit vs chase & pit-wall proximity, plus stereo wallAir whoosh & calm circuitAir
    const highSpeed = {
      ...state,
      speed: 55,
      rpm: 6800,
      gear: 4,
      throttle: 1,
      brake: 0,
      wheels: state.wheels.map(w => ({ ...w, slipAngle: 0, slipRatio: 0, compression: 0.04 })),
    };
    const wallLeft = { left: 0.9, right: 0, overhead: 0 };
    live.update(highSpeed, 0, sim, 16, false, false, 0, "cockpit", 0, null, 1, null, wallLeft);
    noConv.update(highSpeed, 0, sim, 16, false, false, 0, "cockpit");
    expect(noConv.ownDirect.gain.value).toBeGreaterThan(1);
    expect(noConv.ownDirect.gain.value).toBe(live.ownDirect.gain.value);
    const cockSendInCockpit = live.spaces.cockGain.value;
    const trackSendWall = live.spaces.trackGain.value;
    expect(cockSendInCockpit).toBeGreaterThan(0.10);
    expect(live.wallAir).toHaveLength(2);
    expect(live.wallAir[0].level.value).toBeGreaterThan(0.05);
    expect(live.wallAir[1].level.value).toBe(0);
    expect(live.circuitAir.level.value).toBe(0);

    live.update(highSpeed, 0, sim, 16, false, false, 0, "chase", 0, null, 1, null, { left: 0, right: 0, overhead: 0 });
    expect(live.spaces.cockGain.value).toBeLessThan(cockSendInCockpit * 0.25);
    expect(live.spaces.trackGain.value).toBeGreaterThan(trackSendWall * 0.8);

    // Calm grid idle engages gentle open-air circuit breeze; resetMotion zeros wallAir & circuitAir
    const gridIdle = { ...highSpeed, speed: 0, rpm: 1400, gear: 1, throttle: 0 };
    live.update(gridIdle, 0, sim, 16, false, false, 0, "chase", 0, null, 1, null, { left: 0, right: 0, overhead: 0 });
    expect(live.circuitAir.level.value).toBeGreaterThan(0.003);
    live.resetMotion();
    expect(live.wallAir[0].level.value).toBe(0);
    expect(live.wallAir[1].level.value).toBe(0);
    expect(live.circuitAir.level.value).toBe(0);

    // 4. Upgraded 3-oscillator AI rival exhaust + Doppler aerodynamic passing whoosh
    expect(live.rivalVoices.length).toBeGreaterThanOrEqual(2);
    expect(live.rivalVoices[0].oscC).toBeDefined();
    expect(live.rivalVoices[0].airGain).toBeDefined();
    live.updateRivals([{ dist: 6, rpm: 6400, throttle: 0.95, doppler: 1.14, pan: -0.45, speed: 58 }], 0);
    expect(live.rivalVoices[0].vol.gain.value).toBeGreaterThan(0.05);
    expect(live.rivalVoices[0].airGain.value).toBeGreaterThan(0.05);
    expect(live.rivalVoices[0].oscC.frequency.value).toBeGreaterThan(250);
    live.updateRivals(null, 0);
    expect(live.rivalVoices[0].vol.gain.value).toBe(0);
    expect(live.rivalVoices[0].airGain.value).toBe(0);
  });

  it("models physical 4-2-1 waveguide Combustion EGT, MAP tip-in, overrun crackles, and track-coupled engine/brake dynamics", async () => {
    const SR = 48000;

    // 1. Sample-rate invariance across 32-96 kHz for physical Combustion waveguide
    const pipeRms = [];
    for (const rate of [32000, 44100, 48000, 96000]) {
      const len = Math.round(rate * 0.45);
      const p = new Float32Array(len), inl = new Float32Array(len);
      new Combustion(rate).render(p, inl, [5800], [0.85]);
      let s = 0;
      for (let i = 0; i < len; i++) s += p[i] * p[i];
      pipeRms.push(Math.sqrt(s / len));
    }
    expect(Math.max(...pipeRms) / Math.min(...pipeRms)).toBeLessThan(1.12);

    // 2. Dynamic MAP tip-in punch, EGT warming, and isolated overrun crackles (rev-limiter state untouched!)
    const dyn = new Combustion(SR);
    const startCutSeed = dyn.cutSeed;
    const preP = new Float32Array(SR * 0.5), preI = new Float32Array(SR * 0.5);
    dyn.render(preP, preI, [3600], [0.02]);
    const egtCold = dyn.egt;
    const wotP = new Float32Array(SR * 0.8), wotI = new Float32Array(SR * 0.8);
    dyn.render(wotP, wotI, [6600], [1.0]);
    const egtHot = dyn.egt;
    expect(egtHot).toBeGreaterThan(egtCold + 0.12);
    const preRms = stats(preP, preP).rms;
    const wotRms = stats(wotP, wotP).rms;
    expect(wotRms).toBeGreaterThan(preRms * 2.5);

    // Lift off from hot WOT under engine braking -> overrun pops crackle while rev-limiter stays strictly untouched
    const ovP = new Float32Array(SR * 0.8), ovI = new Float32Array(SR * 0.8);
    dyn.render(ovP, ovI, [5600], [0.0], { engineBrake: [0.95] });
    expect(stats(ovP, ovP).peak).toBeGreaterThan(0.35);
    expect(dyn.cutSeed).toBe(startCutSeed);
    expect(dyn.unburned).toBe(0);
    expect(dyn.popEnergy).toBe(0);

    // 3. Track-coupled wheelSpin raises WOT harmonic bite & energy
    const pGrip = new Float32Array(SR * 0.5), iGrip = new Float32Array(SR * 0.5);
    const pSpin = new Float32Array(SR * 0.5), iSpin = new Float32Array(SR * 0.5);
    new Combustion(SR).render(pGrip, iGrip, [6800], [1.0], { wheelSpin: [0] });
    new Combustion(SR).render(pSpin, iSpin, [6800], [1.0], { wheelSpin: [0.95] });
    expect(stats(pSpin, pSpin).rms).toBeGreaterThan(stats(pGrip, pGrip).rms * 1.06);

    // 4. Track-coupled BrakeSynth: asymmetric kerb bump, cornering steer shift, and off-track gravel grit
    const kL = new Float32Array(SR * 0.5), kR = new Float32Array(SR * 0.5);
    new BrakeSynth(SR).render(kL, kR, brakeParams({ brake: [0.85], speed: [40], bumpL: [3.2], bumpR: [-0.2], decel: [2.0] }));
    const kSt = stats(kL.subarray(SR * 0.1), kR.subarray(SR * 0.1));
    expect(kSt.rmsL).toBeGreaterThan(kSt.rmsR * 1.15);

    const sL = new Float32Array(SR * 0.5), sR = new Float32Array(SR * 0.5);
    new BrakeSynth(SR).render(sL, sR, brakeParams({ brake: [0.48], speed: [22], steer: [0.85], preLockL: [0], preLockR: [0] }));
    const sSt = stats(sL.subarray(SR * 0.1), sR.subarray(SR * 0.1));
    expect(sSt.rmsR).toBeGreaterThan(sSt.rmsL * 1.10);

    const gTarmL = new Float32Array(SR * 0.5), gTarmR = new Float32Array(SR * 0.5);
    const gDirtL = new Float32Array(SR * 0.5), gDirtR = new Float32Array(SR * 0.5);
    new BrakeSynth(SR).render(gTarmL, gTarmR, brakeParams({ brake: [0.75], speed: [32], surface: [1] }));
    new BrakeSynth(SR).render(gDirtL, gDirtR, brakeParams({ brake: [0.75], speed: [32], surface: [0.2] }));
    expect(hfRatio(gDirtL.subarray(SR * 0.1), SR, 2400)).toBeGreaterThan(hfRatio(gTarmL.subarray(SR * 0.1), SR, 2400));

    // 5. Live EngineAudio wiring drives wheelSpin/drivetrainLash/engineBrake & bumpL/bumpR/decel/steer
    class TrackWorkletNode {
      constructor(_, name) {
        this.name = name;
        this.parameters = new Map();
        const names = name === "ar01-four"
          ? ["rpm", "load", "wheelSpin", "drivetrainLash", "engineBrake"]
          : name === "ar01-brakes"
            ? ["brake", "speed", "rollL", "rollR", "loadL", "loadR", "heatL", "heatR",
               "preLockL", "preLockR", "wetness", "surface", "cockpit", "doppler",
               "bumpL", "bumpR", "decel", "steer"]
            : ["speed"];
        for (const k of names) this.parameters.set(k, new Param());
      }
      connect(dest) { return dest; }
      disconnect() {}
    }
    vi.stubGlobal("AudioWorkletNode", TrackWorkletNode);
    vi.stubGlobal("AudioContext", class extends SilentContext {
      audioWorklet = { addModule: vi.fn(async () => {}) };
    });

    const live = new EngineAudio();
    live.start();
    await live.ready;
    // Frame 1: cruising fast at 52 m/s, then Frame 2: rear wheelspin under WOT + left kerb hit
    const f1 = {
      tick: 500, speed: 52, quat: [0, 0, 0, 1],
      wheels: [-.84, .84, -.84, .84].map(x => ({ pos: [x, 0, 0], compression: 0.04, slipAngle: 0, slipRatio: 0 })),
    };
    live.update(f1, 0.9, sim, 16);
    const f2 = {
      tick: 501, speed: 52.5, quat: [0, 0, 0, 1],
      wheels: [
        { pos: [-.84, 0, 0], compression: 0.04, slipAngle: 0.08, slipRatio: 0 },     // FR
        { pos: [ .84, 0, 0], compression: 0.09, slipAngle: 0.08, slipRatio: 0 },     // FL kerb compression!
        { pos: [-.84, 0, 0], compression: 0.04, slipAngle: 0, slipRatio: 0.34 },     // RR wheelspin!
        { pos: [ .84, 0, 0], compression: 0.08, slipAngle: 0, slipRatio: 0.32 },     // RL kerb + wheelspin!
      ],
    };
    live.update(f2, 1.0, sim, 16);
    expect(live.engine.parameters.get("wheelSpin").value).toBeGreaterThan(0.7);
    expect(live.engine.parameters.get("drivetrainLash").value).toBeGreaterThan(0.4);
    expect(live.brakeWorklet.parameters.get("bumpL").value).toBeGreaterThan(2.0);

    // Frame 3: heavy straight-line braking (52.5 -> 52.0 m/s in 16 ms = ~3.18 G decel!) at closed throttle
    const f3 = {
      tick: 502, speed: 52.0, quat: [0, 0, 0, 1],
      wheels: [-.84, .84, -.84, .84].map(x => ({ pos: [x, 0, 0], compression: 0.06, slipAngle: 0.09, slipRatio: -0.08 })),
    };
    live.update(f3, 0.0, sim, 16, false, false, 0.95);
    expect(live.engine.parameters.get("engineBrake").value).toBeGreaterThan(0.8);
    expect(live.brakeWorklet.parameters.get("decel").value).toBeGreaterThan(2.0);
    expect(Math.abs(live.brakeWorklet.parameters.get("steer").value)).toBeGreaterThan(0.2);
  }, 30_000);

  it("synthesizes full-spectrum racing V6 acoustics, MGU-K brake harvest, shock impact ducking, and racing V6 rival voicing", () => {
    const SR = 48000;
    // 1. racing V6 Combustion delivers full chesty low-end + baritone mid + screaming core & wide WOT/coast dynamics
    const v10Wot = new Combustion(SR);
    const pWot = new Float32Array(SR), iWot = new Float32Array(SR);
    v10Wot.render(pWot, iWot, [7350], [1.0]);
    const v10Coast = new Combustion(SR);
    const pCoast = new Float32Array(SR), iCoast = new Float32Array(SR);
    v10Coast.render(pCoast, iCoast, [5400], [0.02], { engineBrake: [0.8] });

    const steady = pWot.subarray(SR >> 1);
    const subRatio = 1 - hfRatio(steady, SR, 220);
    const midCoreRatio = hfRatio(steady, SR, 220) - hfRatio(steady, SR, 3500);
    expect(subRatio).toBeGreaterThan(0.03);
    expect(midCoreRatio).toBeGreaterThan(0.45);
    const dynDb = 20 * Math.log10(stats(steady, steady).rms / Math.max(1e-6, stats(pCoast.subarray(SR >> 1), pCoast.subarray(SR >> 1)).rms));
    expect(dynDb).toBeGreaterThan(14);

    // 2. BrakeSynth heavy 260 km/h braking drives rich 5G load & MGU-K harvest energy and decays cleanly to zero on release
    const brk = new BrakeSynth(SR);
    const stL = new Float32Array(SR), stR = new Float32Array(SR);
    brk.render(stL, stR, brakeParams({ brake: [0.96], speed: [72], decel: [3.2], heatL: [0.68], heatR: [0.68] }));
    expect(brk.left.mgukEnv).toBeGreaterThan(0.5);
    expect(stats(stL.subarray(SR >> 1), stR.subarray(SR >> 1)).rms).toBeGreaterThan(0.14);
    const relL = new Float32Array(SR >> 1), relR = new Float32Array(SR >> 1);
    brk.render(relL, relR, brakeParams({ brake: [0], speed: [72], decel: [0] }));
    expect(brk.left.mgukEnv).toBeLessThan(1e-5);

    // 3. Severe solid impacts duck engineDuck momentarily for crash authority; soft foam impacts leave engine untouched
    const { StrictContext } = makeStrictContext(48000, true);
    vi.stubGlobal("AudioContext", StrictContext);
    const sound = new EngineAudio();
    sound.start();
    sound.engineDuck.gain.events.length = 0;
    sound.impact(0.85, CRASH_MATERIAL.FOAM, 30, 0);
    expect(sound.engineDuck.gain.events.length).toBe(0);
    sound.impact(0.95, CRASH_MATERIAL.STEEL, 42, -0.3);
    expect(sound.engineDuck.gain.events.some(e => e.v < 0.75)).toBe(true);
    expect(sound.engineDuck.gain.events.at(-1).v).toBe(1);

    // 4. AI Rival voices pitch into racing V6 multi-order harmonics (5x bank, 10x merge, 6.25x major-third)
    sound.updateRivals([{ id: 1, dist: 12, rpm: 6000, throttle: 0.95, speed: 58, doppler: 1.0, pan: -0.2 }], 0);
    const rv = sound.rivalVoices[0];
    expect(rv.oscA.frequency.events.at(-1).v).toBeGreaterThan(450);
    expect(rv.oscB.frequency.events.at(-1).v).toBeGreaterThan(900);
    expect(rv.oscC.frequency.events.at(-1).v).toBeGreaterThan(580);
  });

  it("delivers lockup separation over limit singing, DRS laminar airflow, SR-invariant crowd & directional radio cues", () => {
    const SR = 48000;
    // 1. Lockup sits clearly above limit singing (+2.5 dB or more) without clipping
    const trSing = new TiresRoadSynth(SR);
    const sL = new Float32Array(SR), sR = new Float32Array(SR), srL = new Float32Array(SR), srR = new Float32Array(SR);
    trSing.render(sL, sR, srL, srR, tiresRoadParams({ speed: [46], slipFL: [1.05], slipFR: [1.02], slipRL: [0.96], slipRR: [0.94] }));
    const trLock = new TiresRoadSynth(SR);
    const lL = new Float32Array(SR), lR = new Float32Array(SR), lrL = new Float32Array(SR), lrR = new Float32Array(SR);
    trLock.render(lL, lR, lrL, lrR, tiresRoadParams({ speed: [46], slipFL: [1.55], slipFR: [1.50], lockFL: [1], lockFR: [1] }));
    const diffDb = 20 * Math.log10(stats(lL.subarray(SR >> 1), lR.subarray(SR >> 1)).rms / Math.max(1e-6, stats(sL.subarray(SR >> 1), sR.subarray(SR >> 1)).rms));
    expect(diffDb).toBeGreaterThan(2.0);
    expect(stats(lL, lR).peak).toBeLessThan(0.95);

    // 2. DRS param smoothly reduces rear-wing buffet and stays finite
    const trDrs = new TiresRoadSynth(SR);
    const d0L = new Float32Array(SR >> 1), d0R = new Float32Array(SR >> 1), r0L = new Float32Array(SR >> 1), r0R = new Float32Array(SR >> 1);
    trDrs.render(d0L, d0R, r0L, r0R, tiresRoadParams({ speed: [68], cockpit: [1], drs: [1] }));
    expect(stats(r0L, r0R).rms).toBeGreaterThan(0.01);
    expect(stats(r0L, r0R).peak).toBeLessThan(0.95);

    // 3. Directional radio cues & overtake crowd cheer kinds run cleanly without throwing
    const { StrictContext } = makeStrictContext(48000, true);
    vi.stubGlobal("AudioContext", StrictContext);
    const sound = new EngineAudio();
    sound.start();
    expect(() => sound.playRadioClick(true, { code: "car_left", source: "spotter" })).not.toThrow();
    expect(sound.radioPan.pan.events.at(-1).v).toBeLessThan(-0.5);
    sound.ctx.currentTime += 0.25;
    expect(() => sound.playRadioClick(true, { code: "car_right", source: "spotter" })).not.toThrow();
    expect(sound.radioPan.pan.events.at(-1).v).toBeGreaterThan(0.5);
    expect(() => sound.triggerCrowdCheer("overtake", 0.85, -0.4)).not.toThrow();
    expect(() => sound.triggerCrowdCheer("overtake_p1", 1.0, 0.2)).not.toThrow();
  });

  it("delivers distinct 5-camera acoustic profiles, relative-velocity TV Doppler + air absorption + L-C-R flyby pan + valley reverb + shock-whoosh, and camera-adaptive AI rivals", async () => {
    const { StrictContext, log } = makeStrictContext(48000, true);
    class ConvStrictContext extends StrictContext {
      createConvolver() {
        const n = { buffer: null, normalize: true, connect: d => d, disconnect() {} };
        return n;
      }
    }
    vi.stubGlobal("AudioContext", ConvStrictContext);
    const live = new EngineAudio();
    live.start();
    await live.ready;

    // 1. Pre-allocated camera voicing, distance air-absorption, panner & TV flyby shock-whoosh graph
    expect(live.distanceFilter).toBeDefined();
    expect(live.cameraBodyEq).toBeDefined();
    expect(live.cameraAirShelf).toBeDefined();
    expect(live.vehiclePan).toBeDefined();
    expect(live.tvWhoosh?.level).toBeDefined();
    expect(live.tvWhoosh?.freq).toBeDefined();
    expect(reaches(log.edges, live.distanceFilter, live.cameraBodyEq)).toBe(true);
    expect(reaches(log.edges, live.cameraBodyEq, live.cameraAirShelf)).toBe(true);
    expect(reaches(log.edges, live.cameraAirShelf, live.vehiclePan)).toBe(true);
    expect(reaches(log.edges, live.vehiclePan, live.playback)).toBe(true);

    // 2. All 5 cameras produce distinct, physically accurate EQ, exhaust/intake/gearbox/brake & space profiles
    const driveState = {
      tick: 600,
      speed: 62,
      pos: [0, 0, 0],
      linVel: [62, 0, 0],
      quat: [0, 0, 0, 1],
      wheels: [-.84, .84, -.84, .84].map(x => ({
        pos: [x, 0, 0], compression: 0.05, slipAngle: 0, slipRatio: 0,
      })),
    };
    const driveSim = { rpm: () => 6000, gear: () => 4, tireTemp: () => 85 };
    const snapCam = (cam, eye = null, extras = null) => {
      live.update(driveState, 0.9, driveSim, 16, false, false, 0, cam, 0, eye, 1, null, 0, null, extras);
      return {
        bodyDb: live.cameraBodyEq.gain.value,
        shelfDb: live.cameraAirShelf.gain.value,
        cutoff: live.cutoff.value,
        pipeLevel: live.pipeLevel.value,
        pipeBodyGain: live.pipeBodyGain.value,
        pipePresGain: live.pipePresenceGain.value,
        drive: live.drive.value,
        induction: live.induction.value,
        gearLevel: live.gearLevel.value,
        brakeBus: live.brakeBus.gain.value,
        cockGain: live.spaces.cockGain.value,
        trackGain: live.spaces.trackGain.value,
        wind: live.wind.level.value,
        distLp: live.distanceFilter.frequency.value,
        pan: live.vehiclePan.pan.value,
        whoosh: live.tvWhoosh.level.value,
      };
    };

    const cock = snapCam("cockpit");
    const tcam = snapCam("tcam");
    const bump = snapCam("bumper");
    const chase = snapCam("chase");

    // Cockpit: warm resonant carbon tub (+4.6 dB), helmet HF damping (-5.2 dB), darkest exhaust, loudest intake & gearbox
    expect(cock.bodyDb).toBeGreaterThan(4.0);
    expect(cock.shelfDb).toBeLessThan(-4.5);
    expect(cock.cutoff).toBeLessThan(bump.cutoff);
    expect(cock.induction).toBeGreaterThan(tcam.induction);
    expect(cock.gearLevel).toBeGreaterThan(tcam.gearLevel);
    expect(cock.cockGain).toBeGreaterThan(tcam.cockGain * 2);
    expect(cock.trackGain).toBeLessThan(tcam.trackGain);

    // Bumper: recessed rear exhaust behind bodywork, crisp front airflow & strongest front carbon brake presence
    expect(bump.bodyDb).toBeLessThan(-1.5);
    expect(bump.shelfDb).toBeGreaterThan(2.0);
    expect(bump.pipeLevel).toBeLessThan(cock.pipeLevel);
    expect(bump.brakeBus).toBeGreaterThan(1.55);
    expect(bump.wind).toBeGreaterThan(chase.wind);

    // Chase: wide-open tailpipe blast directly behind exhaust cone
    expect(chase.pipeLevel).toBeGreaterThan(tcam.pipeLevel);
    expect(chase.cutoff).toBeGreaterThan(tcam.cutoff);
    expect(chase.drive).toBeGreaterThan(cock.drive);
    expect(chase.pipePresGain).toBeGreaterThan(cock.pipePresGain + 4.5);
    expect(chase.shelfDb).toBeGreaterThan(tcam.shelfDb);
    expect(chase.induction).toBeLessThan(bump.induction);
    expect(chase.gearLevel).toBeLessThan(bump.gearLevel);

    // Non-TV cameras leave distance air-absorption transparent, stereo pan centered, and TV shock-whoosh silent
    const nyq48 = 48000 * 0.45;
    for (const c of [cock, tcam, bump, chase]) {
      expect(c.distLp).toBeCloseTo(nyq48, 1);
      expect(c.pan).toBe(0);
      expect(c.whoosh).toBe(0);
    }

    // 3. Broadcast TV: relative-velocity Doppler, formant shift, approaching vs receding directivity,
    //    exponential air-absorption LPF, inverse-distance rolloff, L->C->R stereo pan, valley reverb & shock-whoosh
    const tvEye = { x: 0, y: 2, z: 6 };
    const tvRight = { x: 1, y: 0, z: 0 };
    const zeroVel = { x: 0, y: 0, z: 0 };
    const tvPass = (carX, camVel = zeroVel) => {
      driveState.pos = [carX, 0, 0];
      driveState.linVel = [55, 0, 0];
      driveState.speed = 55;
      live.update(driveState, 0.9, driveSim, 16, false, false, 0, "tv", 0, tvEye, 1, null, 0, null, {
        camVel,
        camRight: tvRight,
      });
      return {
        rev: live.revTarget,
        distGain: live.distanceGain.value,
        distLp: live.distanceFilter.frequency.value,
        pan: live.vehiclePan.pan.value,
        whoosh: live.tvWhoosh.level.value,
        whooshHz: live.tvWhoosh.freq.value,
        trackGain: live.spaces.trackGain.value,
        cockGain: live.spaces.cockGain.value,
        pipeLevel: live.pipeLevel.value,
        pipeBodyGain: live.pipeBodyGain.value,
        induction: live.induction.value,
        pipeBodyFreq: live.pipeBodyFreq.value,
        pipePresFreq: live.pipePresenceFreq.value,
        runner: live.runner.value,
        airboxLow: live.airboxLowFreq.value,
        cutoff: live.cutoff.value,
        intakeCutoff: live.intakeCutoff.value,
      };
    };

    const farApp = tvPass(-100);
    const midApp = tvPass(-35);
    const centerPass = tvPass(0);
    const midRec = tvPass(35);
    const farRec = tvPass(100);
    // Relative-velocity Doppler: a camera matching the car's velocity yields zero Doppler shift!
    const matchedVel = tvPass(-35, { x: 55, y: 0, z: 0 });
    expect(matchedVel.rev).toBeCloseTo(6000, 1);

    // Approaching vs Receding Doppler across RPM + all engine/exhaust/intake formants
    expect(midApp.rev).toBeGreaterThan(6800);
    expect(midRec.rev).toBeLessThan(5300);
    expect(midApp.pipeBodyFreq).toBeGreaterThan(midRec.pipeBodyFreq * 1.2);
    expect(midApp.pipePresFreq).toBeGreaterThan(midRec.pipePresFreq * 1.2);
    expect(midApp.runner).toBeGreaterThan(midRec.runner * 1.2);
    expect(midApp.airboxLow).toBeGreaterThan(midRec.airboxLow * 1.2);
    expect(midApp.cutoff).toBeGreaterThan(midRec.cutoff * 1.2);
    expect(midApp.intakeCutoff).toBeGreaterThan(midRec.intakeCutoff * 1.15);

    // Approaching nose-first (more intake) -> Receding tailpipes-first (louder, meatier exhaust)
    expect(midRec.pipeLevel).toBeGreaterThan(midApp.pipeLevel * 1.2);
    expect(midRec.pipeBodyGain).toBeGreaterThan(midApp.pipeBodyGain + 1.4);
    expect(midRec.induction).toBeLessThan(midApp.induction * 0.72);

    // Exponential air-absorption LPF & inverse-distance rolloff & distance valley reverb
    expect(centerPass.distLp).toBeGreaterThan(14000);
    expect(farApp.distLp).toBeLessThan(centerPass.distLp * 0.75);
    expect(tvPass(-300).distLp).toBeLessThan(3600);
    expect(centerPass.distGain).toBeGreaterThan(0.9);
    expect(farApp.distGain).toBeLessThan(0.16);
    // The echo takes a growing share with distance, but never drowns the 1/r law
    expect(farRec.trackGain).toBeGreaterThan(centerPass.trackGain * 2);
    expect(farRec.trackGain).toBeLessThan(0.2);
    expect(centerPass.trackGain).toBeLessThan(0.1);
    expect(farRec.distGain / midRec.distGain).toBeCloseTo(Math.hypot(35, 6) / Math.hypot(100, 6), 1);
    expect(centerPass.cockGain).toBeLessThan(0.01);

    // Left -> Center -> Right broadcast stereo flyby panning
    expect(midApp.pan).toBeLessThan(-0.75);
    expect(Math.abs(centerPass.pan)).toBeLessThan(0.05);
    expect(midRec.pan).toBeGreaterThan(0.75);

    // Close-pass aerodynamic shock-whoosh peaks near the tripod and falls to 0 far away
    expect(centerPass.whoosh).toBeGreaterThan(0.08);
    expect(centerPass.whooshHz).toBeGreaterThan(400);
    expect(farApp.whoosh).toBe(0);

    // Resetting motion or switching back to chase cleanly restores filter, gain, pan & whoosh
    live.resetMotion();
    expect(live.tvWhoosh.level.value).toBe(0);
    expect(live.vehiclePan.pan.value).toBe(0);
    const backChase = snapCam("chase");
    expect(backChase.distLp).toBeCloseTo(nyq48, 1);
    expect(live.distanceGain.value).toBe(1);
    expect(backChase.pan).toBe(0);
    expect(backChase.whoosh).toBe(0);
    expect(live.revTarget).toBe(6000);

    // 4. Camera-adaptive AI Rivals: cockpit muffling vs chase vs extended 100 m broadcast TV air-absorption
    const nearRival = [{ id: 7, dist: 14, rpm: 6400, throttle: 0.95, doppler: 1.08, pan: -0.35, speed: 58 }];
    live.updateRivals(nearRival, "cockpit");
    const rvCockVol = live.rivalVoices[0].vol.gain.value;
    const rvCockLp = live.rivalVoices[0].lp.frequency.value;
    live.updateRivals(nearRival, "tcam");
    const rvTcamVol = live.rivalVoices[0].vol.gain.value;
    const rvTcamLp = live.rivalVoices[0].lp.frequency.value;
    live.updateRivals(nearRival, "chase");
    const rvChaseVol = live.rivalVoices[0].vol.gain.value;
    const rvChaseLp = live.rivalVoices[0].lp.frequency.value;
    expect(rvCockVol).toBeLessThan(rvTcamVol);
    expect(rvTcamVol).toBeLessThan(rvChaseVol);
    expect(rvCockLp).toBeLessThan(rvTcamLp);
    expect(rvTcamLp).toBeLessThan(rvChaseLp);

    const farRival = [{ id: 7, dist: 95, rpm: 6800, throttle: 0.95, doppler: 1.15, pan: -0.7, speed: 65 }];
    live.updateRivals(farRival, "chase");
    expect(live.rivalVoices[0].vol.gain.value).toBe(0);
    live.updateRivals(farRival, "tv");
    const rvTvFarVol = live.rivalVoices[0].vol.gain.value;
    const rvTvFarLp = live.rivalVoices[0].lp.frequency.value;
    expect(rvTvFarVol).toBeGreaterThan(0.02);
    expect(rvTvFarLp).toBeLessThan(2800);

    const closeTvRival = [{ id: 7, dist: 6, rpm: 6800, throttle: 0.95, doppler: 1.28, pan: 0.0, speed: 65 }];
    live.updateRivals(closeTvRival, "tv");
    expect(live.rivalVoices[0].lp.frequency.value).toBeGreaterThan(6000);
    expect(live.rivalVoices[0].vol.gain.value).toBeGreaterThan(rvTvFarVol * 4);
    expect(live.rivalVoices[0].oscA.frequency.value).toBeGreaterThan(680);

    // 5. Graceful fallback on mono AudioContext without createStereoPanner
    const { StrictContext: MonoCtx } = makeStrictContext(48000, false);
    vi.stubGlobal("AudioContext", MonoCtx);
    const mono = new EngineAudio();
    mono.start();
    expect(mono.vehiclePan).toBeNull();
    expect(() => mono.update(driveState, 0.9, driveSim, 16, false, false, 0, "tv", 0, tvEye, 1, null, 0, null, {
      camVel: zeroVel,
      camRight: tvRight,
    })).not.toThrow();
    expect(() => mono.resetMotion()).not.toThrow();
  });

  it("keeps Combustion maj3Ph phase-continuous across 720° wraps, carves pit-limiter fireEnv staccato without touching cutSeed, and flares waveguide shiftBlip", () => {
    const SR = 48000;

    // 1. Continuous maj3Ph phase accumulator (zero 180° wrap jump across 720° crank cycles)
    const eng = new Combustion(SR);
    const n = Math.round(SR * 0.25);
    const p1 = new Float32Array(n), i1 = new Float32Array(n);
    const pBlk = new Float32Array(n), iBlk = new Float32Array(n);
    const engBlk = new Combustion(SR);
    let wraps = 0;
    let maxWrapJump = 0;
    let prevDeg = eng.crankDeg;
    let prevSample = 0;
    for (let off = 0; off < n; off += 128) {
      const end = Math.min(n, off + 128);
      engBlk.render(pBlk.subarray(off, end), iBlk.subarray(off, end), [6800], [1.0]);
    }
    for (let k = 0; k < n; k++) {
      const sP = p1.subarray(k, k + 1), sI = i1.subarray(k, k + 1);
      eng.render(sP, sI, [6800], [1.0]);
      if (eng.crankDeg < prevDeg) {
        wraps++;
        maxWrapJump = Math.max(maxWrapJump, Math.abs(sP[0] - prevSample));
      }
      prevDeg = eng.crankDeg;
      prevSample = sP[0];
    }
    expect(wraps).toBe(Math.floor(6800 * (n / SR) / 120));
    expect(maxWrapJump).toBeLessThan(0.65);
    expect(eng.maj3Ph).toBeGreaterThanOrEqual(0);
    expect(eng.maj3Ph).toBeLessThan(1);
    expect(pBlk.every((x, idx) => x === p1[idx])).toBe(true);

    // 2. Pit-limiter fireEnv staccato (15.5–17.5 Hz asymmetric cuts) with strict rev-limiter cutSeed isolation
    const pit = new Combustion(SR);
    const startCutSeed = pit.cutSeed;
    let minFire = 1, maxFire = 0;
    const pitLen = Math.round(SR * 0.35);
    const pitPipe = new Float32Array(pitLen), pitIn = new Float32Array(pitLen);
    for (let off = 0; off < pitLen; off += 128) {
      const end = Math.min(pitLen, off + 128);
      pit.render(pitPipe.subarray(off, end), pitIn.subarray(off, end), [4200], [0.65], { pitLimiter: [1.0] });
      if (off > SR * 0.05) {
        minFire = Math.min(minFire, pit.fireEnv);
        maxFire = Math.max(maxFire, pit.fireEnv);
      }
    }
    expect(minFire).toBeLessThan(0.35);
    expect(maxFire).toBeGreaterThan(0.85);
    expect(pit.cutSeed).toBe(startCutSeed);
    expect(pit.unburned).toBe(0);
    expect(pit.popEnergy).toBe(0);

    // Pit limiter high-gate (pitLim > 0.70) still chops even at zero throttle pedal
    const pitCoast = new Combustion(SR);
    let minCoastFire = 1;
    const tmpP = new Float32Array(128), tmpI = new Float32Array(128);
    for (let k = 0; k < 120; k++) {
      pitCoast.render(tmpP, tmpI, [3800], [0.0], { pitLimiter: [0.95] });
      minCoastFire = Math.min(minCoastFire, pitCoast.fireEnv);
    }
    expect(minCoastFire).toBeLessThan(0.40);
    expect(pitCoast.cutSeed).toBe(startCutSeed);

    // 3. Waveguide downshift auto-blip (shiftBlip param) flares exhaust bark & rev energy without touching cutSeed
    const cNoBlip = new Combustion(SR);
    const cBlip = new Combustion(SR);
    const warmN = Math.round(SR * 0.12);
    cNoBlip.render(new Float32Array(warmN), new Float32Array(warmN), [5000], [0.0]);
    cBlip.render(new Float32Array(warmN), new Float32Array(warmN), [5000], [0.0]);
    const bLen = Math.round(SR * 0.08);
    const nbP = new Float32Array(bLen), nbI = new Float32Array(bLen);
    const blP = new Float32Array(bLen), blI = new Float32Array(bLen);
    cNoBlip.render(nbP, nbI, [5000], [0.0]);
    cBlip.render(blP, blI, [5000], [0.0], { shiftBlip: [1.0] });
    expect(stats(blP, blP).rms).toBeGreaterThan(stats(nbP, nbP).rms * 1.5);
    expect(cBlip.cutSeed).toBe(startCutSeed);
    expect(cBlip.unburned).toBe(0);
    expect(cBlip.popEnergy).toBe(0);
  });

  it("models TiresRoadSynth persistent flat-spots, lockup unlock chirp, wet hydroplane, close-tow vortex/firehose, DRS sweep & two-axle kerbs", () => {
    const SR = 48000;

    // 1. Persistent flat-spot memory accumulates during lockup, fires revolution thump after unlock, decays over distance, resets at standstill
    const fs = new TiresRoadSynth(SR);
    const lockN = Math.round(SR * 0.6);
    const tL = new Float32Array(lockN), tR = new Float32Array(lockN);
    const rL = new Float32Array(lockN), rR = new Float32Array(lockN);
    fs.render(tL, tR, rL, rR, tiresRoadParams({ speed: [36], slipFL: [2.0], lockFL: [1.0] }));
    const peakFlat = fs.fl.flatSpot;
    expect(peakFlat).toBeGreaterThan(0.15);
    expect(fs.fr.flatSpot).toBe(0);

    // Sharp unlock fires re-spin rubber-bite chirp and sustains revolution flat-spot thump on straight rolling
    const relN = Math.round(SR * 0.6);
    const uTL = new Float32Array(relN), uTR = new Float32Array(relN);
    const uRL = new Float32Array(relN), uRR = new Float32Array(relN);
    fs.render(uTL, uTR, uRL, uRR, tiresRoadParams({ speed: [36], slipFL: [0], lockFL: [0] }));
    const chirpSt = stats(uTL.subarray(0, Math.round(SR * 0.08)), uTR.subarray(0, Math.round(SR * 0.08)));
    expect(chirpSt.peak).toBeGreaterThan(0.03);
    const rollSt = stats(uTL.subarray(Math.round(SR * 0.12)), uTR.subarray(Math.round(SR * 0.12)));
    expect(rollSt.rmsL).toBeGreaterThan(0.008);
    expect(rollSt.rmsL).toBeGreaterThan(rollSt.rmsR * 2.5);
    expect(fs.fl.flatSpot).toBeLessThan(peakFlat);

    // Standstill resets flatSpot cleanly to 0 -> resuming straight roll produces exact 0.0 tire output
    const stopN = Math.round(SR * 0.35);
    fs.render(new Float32Array(stopN), new Float32Array(stopN), new Float32Array(stopN), new Float32Array(stopN),
      tiresRoadParams({ speed: [0] }));
    expect(fs.fl.flatSpot).toBe(0);
    const cleanTL = new Float32Array(Math.round(SR * 0.2)), cleanTR = new Float32Array(Math.round(SR * 0.2));
    fs.render(cleanTL, cleanTR, new Float32Array(cleanTL.length), new Float32Array(cleanTL.length),
      tiresRoadParams({ speed: [36], slipFL: [0], lockFL: [0] }));
    expect(stats(cleanTL, cleanTR).peak).toBe(0);

    // 2. Wet hydroplane bow-wave & close-tow draftPan + wet rooster-tail firehose + DRS 180 ms sweep
    const n = Math.round(SR * 0.6);
    const runTR = (over) => {
      const a = new Float32Array(n), b = new Float32Array(n), c = new Float32Array(n), d = new Float32Array(n);
      const s = new TiresRoadSynth(SR);
      s.render(a, b, c, d, tiresRoadParams(over));
      return { tL: a, tR: b, rL: c, rR: d, s };
    };
    const wetStraight = runTR({ speed: [46], wetness: [0.9] });
    const wetHydro = runTR({ speed: [46], wetness: [0.9], slipFL: [1.35], slipFR: [1.35] });
    expect(stats(wetHydro.rL, wetHydro.rR).rms).toBeGreaterThan(stats(wetStraight.rL, wetStraight.rR).rms * 1.15);
    expect(stats(wetHydro.rL, wetHydro.rR).peak).toBeLessThan(0.95);

    const draftLeft = runTR({ speed: [62], draft: [0.92], draftPan: [-0.9], cockpit: [1] });
    const stDL = stats(draftLeft.rL.subarray(SR >> 2), draftLeft.rR.subarray(SR >> 2));
    expect(stDL.rmsL).toBeGreaterThan(stDL.rmsR * 1.12);

    const wetClean = runTR({ speed: [52], wetness: [0.85], draft: [0] });
    const wetDraft = runTR({ speed: [52], wetness: [0.85], draft: [0.92] });
    expect(stats(wetDraft.rL, wetDraft.rR).rms).toBeGreaterThan(stats(wetClean.rL, wetClean.rR).rms * 1.35);

    const drsSynth = new TiresRoadSynth(SR);
    const d1 = new Float32Array(Math.round(SR * 0.05)), d2 = new Float32Array(Math.round(SR * 0.22));
    drsSynth.render(d1, new Float32Array(d1.length), new Float32Array(d1.length), new Float32Array(d1.length),
      tiresRoadParams({ speed: [55], drs: [0] }));
    drsSynth.render(new Float32Array(128), new Float32Array(128), new Float32Array(128), new Float32Array(128),
      tiresRoadParams({ speed: [55], drs: [1] }));
    expect(drsSynth.drsBurstEnv).toBeGreaterThan(0.8);
    drsSynth.render(d2, new Float32Array(d2.length), new Float32Array(d2.length), new Float32Array(d2.length),
      tiresRoadParams({ speed: [55], drs: [1] }));
    expect(drsSynth.drsBurstEnv).toBeLessThan(0.12);

    // 3. Two-axle kerb impulses fire separately for front & rear while keeping L/R isolation > 2.5x
    const kSynth = new TiresRoadSynth(SR);
    const kl = new Float32Array(n), kr = new Float32Array(n);
    let sawLF = false, sawLR = false;
    for (let off = 0; off < n; off += 128) {
      const end = Math.min(n, off + 128);
      kSynth.render(new Float32Array(end - off), new Float32Array(end - off), kl.subarray(off, end), kr.subarray(off, end),
        tiresRoadParams({ speed: [35], kerbL: [0.9] }));
      if (kSynth.kerbImpLF > 0.2) sawLF = true;
      if (kSynth.kerbImpLR > 0.2) sawLR = true;
    }
    expect(sawLF).toBe(true);
    expect(sawLR).toBe(true);
    const kSt = stats(kl, kr);
    expect(kSt.rmsL).toBeGreaterThan(kSt.rmsR * 2.5);
  });

  it("models BrakeSynth C/SiC thermal spectral tilt, hot post-braking cooling ticks gated on wasHotBraking, and bounded lockup seizure clunk", () => {
    const SR = 48000;
    const n = Math.round(SR * 0.7);

    // 1. Cold glaze (< 0.28) tilts brighter into upper crystalline modes vs warm race-hot (0.45..0.85) low-mid bite
    const cL = new Float32Array(n), cR = new Float32Array(n);
    const hL = new Float32Array(n), hR = new Float32Array(n);
    new BrakeSynth(SR).render(cL, cR, brakeParams({ brake: [0.45], speed: [22], heatL: [0.14], heatR: [0.14], preLockL: [0], preLockR: [0] }));
    new BrakeSynth(SR).render(hL, hR, brakeParams({ brake: [0.45], speed: [22], heatL: [0.65], heatR: [0.65], preLockL: [0], preLockR: [0] }));
    expect(hfRatio(cL.subarray(SR >> 2), SR, 3500)).toBeGreaterThan(hfRatio(hL.subarray(SR >> 2), SR, 3500) * 1.15);

    // 2. Sparse dry cooling ticks strictly gated on wasHotBraking (fresh brake === 0 stays exact 0.0!)
    const freshHot = new BrakeSynth(SR);
    const fL = new Float32Array(SR >> 1), fR = new Float32Array(SR >> 1);
    freshHot.render(fL, fR, brakeParams({ brake: [0], speed: [35], heatL: [0.92], heatR: [0.92] }));
    expect(stats(fL, fR).peak).toBe(0);

    // After blistering hot braking, releasing brake produces sparse cooling ticks while bowState & mgukEnv decay < 1e-5
    const blister = new BrakeSynth(SR);
    blister.render(new Float32Array(SR >> 1), new Float32Array(SR >> 1),
      brakeParams({ brake: [0.88], speed: [45], heatL: [0.92], heatR: [0.92], decel: [2.5] }));
    const coolL = new Float32Array(SR), coolR = new Float32Array(SR);
    blister.render(coolL, coolR, brakeParams({ brake: [0], speed: [35], heatL: [0.92], heatR: [0.92], decel: [0] }));
    expect(blister.left.bowState).toBeLessThan(1e-5);
    expect(blister.left.mgukEnv).toBeLessThan(1e-5);
    expect(stats(coolL.subarray(Math.round(SR * 0.35)), coolR.subarray(Math.round(SR * 0.35))).peak).toBeGreaterThan(0.004);
    expect(stats(coolL, coolR).maxJump).toBeLessThan(0.65);

    // 3. Sharp wheel-lock step excites bounded caliper-arrest seizure clunk with maxJump < 0.65
    const seize = new BrakeSynth(SR);
    const sL1 = new Float32Array(4800), sR1 = new Float32Array(4800);
    const sL2 = new Float32Array(4800), sR2 = new Float32Array(4800);
    seize.render(sL1, sR1, brakeParams({ brake: [0.85], speed: [42], rollL: [0.95], rollR: [0.95] }));
    seize.render(sL2.subarray(0, 64), sR2.subarray(0, 64), brakeParams({ brake: [0.85], speed: [42], rollL: [0.0], rollR: [0.95] }));
    expect(seize.left.seizeEnv).toBeGreaterThan(0.1);
    seize.render(sL2.subarray(64), sR2.subarray(64), brakeParams({ brake: [0.85], speed: [42], rollL: [0.0], rollR: [0.95] }));
    expect(stats(sL2, sR2).maxJump).toBeLessThan(0.65);
    expect(stats(sL2, sR2).peak).toBeLessThan(0.95);
  });

  it("keeps fallback rival lock, shift and pop cues tied to the action", () => {
    const { StrictContext } = makeStrictContext(48000, true);
    vi.stubGlobal("AudioContext", StrictContext);
    const audio = new EngineAudio();
    audio.start();
    const rival = { id: 7, dist: 8, rpm: 6100, speed: 52, throttle: .05, brake: 1, gear: 5 };
    const drive = patch => {
      audio.ctx.currentTime += .22;
      audio.updateRivals([{ ...rival, ...patch }], "chase");
    };
    drive({});
    const voice = audio.rivalVoices[0];
    const cuts = () => voice.shiftDuck.gain.events.filter(e => e.v === .64).length;
    const pops = () => voice.popEnv.events.filter(e => e.v > .01).length;
    expect.soft(voice.lockGain.value).toBe(0);
    drive({ lockup: .82 });
    expect(voice.lockGain.value).toBeGreaterThan(.05);
    drive({ lockup: .82, speed: 0 });
    expect.soft(voice.lockGain.value).toBe(0);

    const blip = { gear: 4, rpm: 7550, pop: .7 };
    drive(blip);
    expect.soft(cuts()).toBe(0);
    expect(pops()).toBe(1);
    drive(blip);
    expect.soft(pops()).toBe(1);
    drive({ gear: 5, rpm: 5900, throttle: 1, brake: 0 });
    expect.soft(cuts()).toBe(1);
    expect.soft(pops()).toBe(2);
    drive({ gear: 0, speed: 0, rpm: 1600 });
    drive({ gear: 1, speed: 0, rpm: 1800 });
    expect.soft(cuts()).toBe(1);
    drive({ id: 9, gear: 7, rpm: 7200 });
    expect(voice.burbleEnv).toBe(0);
    audio.updateRivals(null);
    drive({ id: 9, gear: 4, rpm: 6800, pop: .7 });
    expect.soft(pops()).toBe(3);
  });

  it("delivers 6-voice grit rivals, start lights, telemetry chimes, RF radio, unified shiftCueRpm, grid pit-wall reflections & 4-corner pit stop", async () => {
    const { StrictContext, log } = makeStrictContext(48000, true);
    class FullWorkletNode {
      constructor(_, name) {
        this.name = name;
        this.parameters = new Map();
        const names = name === "ar01-four"
          ? ["rpm", "load", "wheelSpin", "drivetrainLash", "engineBrake", "pitLimiter", "shiftBlip"]
          : name === "ar01-brakes"
            ? ["brake", "speed", "rollL", "rollR", "loadL", "loadR", "heatL", "heatR",
               "preLockL", "preLockR", "wetness", "surface", "cockpit", "doppler", "bumpL", "bumpR", "decel", "steer"]
            : ["speed", "slipFL", "slipFR", "slipRL", "slipRR", "loadFL", "loadFR", "loadRL", "loadRR",
               "lockFL", "lockFR", "lockRL", "lockRR", "preLockFL", "preLockFR", "tempF", "tempR",
               "kerbL", "kerbR", "bumpL", "bumpR", "offTrack", "wetness", "brake", "cockpit", "camWind",
               "yaw", "doppler", "dCompFL", "dCompFR", "dCompRL", "dCompRR", "marble", "draft", "draftPan", "drs"];
        for (const k of names) this.parameters.set(k, new StrictParam(-10, 15000, 0));
      }
      connect(dest) { return dest; }
      disconnect() {}
    }
    vi.stubGlobal("AudioWorkletNode", FullWorkletNode);
    vi.stubGlobal("AudioContext", class extends StrictContext {
      audioWorklet = { addModule: vi.fn(async () => {}) };
    });

    const audio = new EngineAudio();
    audio.start();
    await audio.ready;
    const shapersAtStart = log.shapers.length;

    // 1. 6-voice AI rivals with grit injection, stable r.id detune across slots, zero-alloc r.pop & pack-roar chorus (>= 3 within 35 m)
    expect(audio.rivalVoices).toHaveLength(6);
    expect(audio.packRoar).toHaveLength(2);
    expect(audio.radioComp).toBeDefined();
    expect(audio.radioHp.frequency.value).toBe(300);
    expect(audio.radioLp.frequency.value).toBe(3100);

    expect(audio.rivalVoices[0].oscA).toBeDefined(); // the stand-ins are built on first use; from there on nothing is added
    const nodesBeforeRivals = { oscs: log.oscs.length, sources: log.sources.length, shapers: log.shapers.length };
    const r42 = { id: 42, dist: 14, rpm: 6200, throttle: 0.92, doppler: 1.0, pan: -0.4, speed: 54, pop: 0.85 };
    audio.updateRivals([r42], "chase");
    const hzSlot0 = audio.rivalVoices[0].oscA.frequency.value;
    expect(audio.rivalVoices[0].gritGain.value).toBeGreaterThan(0.30);
    expect(audio.rivalVoices[0].popEnv.events.some(e => e.v > 0.05)).toBe(true);
    expect(audio.packRoar[0].gain.value).toBe(0); // only 1 rival -> pack roar stays 0

    // Move rival id=42 to slot 2 inside a 4-car pack within 35 m -> exact same pitch, pack roar engages, ZERO node allocs!
    audio.ctx.currentTime += 0.25;
    audio.updateRivals([
      { id: 10, dist: 10, rpm: 6100, throttle: 0.85, doppler: 1.0, pan: -0.6, speed: 54 },
      { id: 11, dist: 12, rpm: 6300, throttle: 0.90, doppler: 1.0, pan: 0.5, speed: 55 },
      r42,
      { id: 12, dist: 24, rpm: 6000, throttle: 0.80, doppler: 1.0, pan: 0.2, speed: 53 },
    ], "chase");
    expect(audio.rivalVoices[2].oscA.frequency.value).toBeCloseTo(hzSlot0, 5);
    expect(audio.packRoar[0].gain.value).toBeGreaterThan(0.01);
    expect(audio.packRoar[1].gain.value).toBeGreaterThan(0.01);
    expect(log.oscs.length).toBe(nodesBeforeRivals.oscs);
    expect(log.sources.length).toBe(nodesBeforeRivals.sources);
    expect(log.shapers.length).toBe(nodesBeforeRivals.shapers);
    audio.updateRivals(null, "chase");
    expect(audio.packRoar[0].gain.value).toBe(0);

    // 2. 5-Red-Light Broadcast Tones + Lights-Out crowd roar & Sample-Accurate Telemetry Chimes (zero allocs, zero setTimeout!)
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const preCueOscs = log.oscs.length;
    audio.playStartLight(1, false);
    const pod1Peak = Math.max(...audio.cueOsc1Env.events.map(e => e.v));
    expect(audio.cueOsc1Freq.value).toBeCloseTo(494, 1);
    expect(audio.cueOsc2Freq.value).toBeCloseTo(988, 1);
    audio.cueOsc1Env.events.length = 0;
    audio.playStartLight(5, false);
    const pod5Peak = Math.max(...audio.cueOsc1Env.events.map(e => e.v));
    expect(pod5Peak).toBeGreaterThan(pod1Peak);
    audio.playStartLight(5, true);
    expect(audio.cueOsc1Freq.value).toBeCloseTo(988, 1);
    expect(audio.cueOsc2Freq.value).toBeCloseTo(1480, 1);
    expect(audio._crowdBurst).toBeGreaterThan(0.9);

    for (const kind of ["purple", "green", "slow", "invalid", "drs_open", "drs_close", "pit_limiter"]) {
      audio.ctx.currentTime += 0.35;
      audio.cueOsc1Env.events.length = 0;
      audio.playTelemetryChime(kind);
      expect(audio.cueOsc1Env.events.some(e => e.v > 0.05)).toBe(true);
    }
    expect(log.oscs.length).toBe(preCueOscs);
    expect(setTimeoutSpy).not.toHaveBeenCalled();

    // 3. Waveguide shiftBlip on downshift, grid pit-wall reflections, unified shiftCueRpm / manualShift over-rev & DRS double-chirp
    audio.shiftCut(true);
    const sbEvents = audio.engine.parameters.get("shiftBlip").events;
    expect(sbEvents.some(e => e.v === 1)).toBe(true);
    expect(sbEvents.at(-1).v).toBe(0);

    const dState = {
      tick: 800, speed: 55, quat: [0, 0, 0, 1],
      wheels: [-.84, .84, -.84, .84].map(x => ({ pos: [x, 0, 0], compression: 0.05, slipAngle: 0, slipRatio: 0 })),
    };
    // Grid rev keeps pit-wall reflections alive when allowRevOnGrid is true
    audio.update(dState, 0.85, { rpm: () => 5200, gear: () => 1, tireTemp: () => 80 }, 16, true, false, 0, "chase", 0, null, 1, null,
      { left: 0.9, right: 0.9, overhead: 0.8 }, null, { allowRevOnGrid: true });
    if (audio.wallRefl?.slapTaps) {
      expect(audio.wallRefl.slapTaps[0].gain.value).toBeGreaterThan(0.25);
    }

    // Unified shiftCueRpm + manualShift over-rev warning in chase camera + draftPan wiring
    audio.shiftPipEnv.events.length = 0;
    audio.update(dState, 0.9, { rpm: () => 6650, gear: () => 3, tireTemp: () => 85 }, 16, false, false, 0, "chase", 0, null, 1, null, 0, null,
      { shiftCueRpm: 6500, manualShift: true, draftLevel: 0.8, draftPan: -0.65 });
    expect(audio.shiftPipEnv.events.some(e => Math.abs(e.v - 0.055) < 1e-4)).toBe(true);
    expect(audio.tiresRoadWorklet.parameters.get("draftPan").value).toBeCloseTo(-0.65, 3);

    audio.ctx.currentTime += 0.30;
    audio.shiftPipFreq.events.length = 0;
    audio.shiftPipEnv.events.length = 0;
    audio.update(dState, 0.95, { rpm: () => 7410, gear: () => 3, tireTemp: () => 85 }, 16, false, false, 0, "chase", 0, null, 1, null, 0, null,
      { shiftCueRpm: 6500, manualShift: true });
    expect(audio.shiftPipFreq.value).toBeCloseTo(2950, 1);

    // Rising DRS in cockpit fires 2180 -> 2760 Hz in-ear double-chirp via shiftPip
    audio.ctx.currentTime += 0.30;
    audio.update(dState, 0.9, { rpm: () => 6000, gear: () => 4, tireTemp: () => 85 }, 16, false, false, 0, "cockpit", 0, null, 1, null, 0, null, { drs: 0 });
    audio.shiftPipFreq.events.length = 0;
    audio.ctx.currentTime += 0.20;
    audio.update(dState, 0.9, { rpm: () => 6000, gear: () => 4, tireTemp: () => 85 }, 16, false, false, 0, "cockpit", 0, null, 1, null, 0, null, { drs: 1 });
    expect(audio.shiftPipFreq.events.some(e => Math.abs(e.v - 2180) < 5)).toBe(true);
    expect(audio.shiftPipFreq.events.some(e => Math.abs(e.v - 2760) < 5)).toBe(true);

    // 4. Full durationSec-scaled 4-corner twin-hammer pneumatic pit stop (zero WaveShaper allocs!)
    const prePit = { oscs: log.oscs.length, sources: log.sources.length, panners: log.panners.length, shapers: log.shapers.length };
    audio.playPitService(2.4);
    const pitOscs = log.oscs.slice(prePit.oscs);
    const pitSrcs = log.sources.slice(prePit.sources);
    const pitPans = log.panners.slice(prePit.panners);
    expect(log.shapers.length).toBe(prePit.shapers);
    expect(pitPans.length).toBeGreaterThanOrEqual(12); // 2 jacks + 4 nut-off + 4 hub seats + 4 nut-on + chassis drop
    // 55 Hz twin-hammer AM oscillators present
    expect(pitOscs.filter(o => o.frequency.events[0]?.v >= 50 && o.frequency.events[0]?.v <= 62).length).toBe(8);
    // Nut-on bursts drop in pitch for 1200 Nm torque lock (endHz < startHz on turbine oscs)
    const torqueLockOscs = pitOscs.filter(o => o.type === "sawtooth" && o.frequency.events.length >= 3 && o.frequency.events.at(-1).v < o.frequency.events[0].v * 0.7);
    expect(torqueLockOscs).toHaveLength(4);
    // Clean onended teardown disconnects every event panner
    for (const o of pitOscs) o.onended?.();
    for (const s of pitSrcs) s.onended?.();
    expect(pitPans.every(p => p.disconnected)).toBe(true);
  });

  it.each([2.2, 5.6])("waits for the jack to move after a traffic hold during a %s s stop", duration => {
    const { StrictContext, log } = makeStrictContext();
    vi.stubGlobal("AudioContext", StrictContext);
    const audio = new EngineAudio();
    audio.start();
    const start = audio.ctx.currentTime;
    const firstOsc = log.oscs.length, firstSource = log.sources.length;
    audio.playPitService(duration, true, true, true);
    // Service can wait indefinitely at 300 ms remaining. No snap, axle or hose
    // source should be queued near the nominal release time.
    const early = [...log.oscs.slice(firstOsc), ...log.sources.slice(firstSource)];
    expect(early.length).toBeGreaterThan(0);
    expect(early.every(n => n.startedAt < start + duration - .30)).toBe(true);
    const axles = log.oscs.length, release = log.sources.length;
    audio.ctx.currentTime = start + duration - .25 + 1.20;
    audio.playPitDrop(true);
    expect(log.sources[release].startedAt).toBeCloseTo(audio.ctx.currentTime, 6);
    expect(log.oscs.slice(axles)).toHaveLength(2);
    expect(log.oscs[axles].startedAt).toBeCloseTo(audio.ctx.currentTime + .055, 6);
    expect(log.oscs[axles + 1].startedAt).toBeCloseTo(audio.ctx.currentTime + .087, 6);
  });

  it("keeps the standalone drop at the end of a full 5.6 s repair even with manual wheel guns", () => {
    const { StrictContext, log } = makeStrictContext();
    vi.stubGlobal("AudioContext", StrictContext);
    const audio = new EngineAudio();
    audio.start();
    audio.playPitService(5.6, false, true);
    expect(log.oscs.at(-2).startedAt).toBeCloseTo(audio.ctx.currentTime + 5.6 - .24, 6);
  });

  it("evolves engine & gearbox acoustics across Neutral -> 1st -> 6th with N->1st clunk and non-irritating brake/tire ceilings", () => {
    const SR = 48000;
    const renderBlock = (eng, sec, opts) => {
      const n = Math.round(SR * sec);
      const p = new Float32Array(n), i = new Float32Array(n), a = new Float32Array(n);
      const rpm = new Float32Array([opts.rpm]);
      const load = new Float32Array([opts.load]);
      const extras = {
        speed: new Float32Array([opts.speed]),
        gear: new Float32Array([opts.gear]),
      };
      for (let off = 0; off < n; off += 128) {
        const len = Math.min(128, n - off);
        eng.render(p.subarray(off, off + len), i.subarray(off, off + len), rpm, load, extras, a.subarray(off, off + len));
      }
      return { p, i, a };
    };

    // 1. Neutral unloaded free-rev keeps gearMeshHz === 0 and boost lower than loaded 5th gear
    const engN = new Combustion(SR);
    renderBlock(engN, 0.45, { rpm: 5600, load: 0.9, speed: 0, gear: 0 });
    expect(engN.gearMeshHz).toBe(0);
    const boostNeutral = engN.boostBar;

    // 2. Neutral -> 1st engagement fires discrete dog-ring clunk & clutch bite
    const engClunk = new Combustion(SR);
    renderBlock(engClunk, 0.20, { rpm: 2200, load: 0.1, speed: 0, gear: 0 });
    expect(engClunk.gearClunkEnv).toBeLessThan(0.05);
    const p1 = new Float32Array(128), i1 = new Float32Array(128), a1 = new Float32Array(128);
    engClunk.render(p1, i1, new Float32Array([2600]), new Float32Array([0.5]), { speed: new Float32Array([2]), gear: new Float32Array([1]) }, a1);
    expect(engClunk.gearClunkEnv).toBeGreaterThan(0.35);
    expect(engClunk.clutchBiteEnv).toBeGreaterThan(0.5);

    // 3. Progressive gear-mesh pitch climbs cleanly 1st -> 6th while staying strictly <= 2700 Hz (zero 3.5+ kHz whistle!)
    const meshByGear = [];
    let boostG5 = 0;
    for (let g = 1; g <= 6; g++) {
      const eng = new Combustion(SR);
      renderBlock(eng, 0.40, { rpm: 6400, load: 0.96, speed: 12 + g * 10, gear: g });
      meshByGear.push(eng.gearMeshHz);
      if (g === 5) boostG5 = eng.boostBar;
    }
    for (let k = 1; k < meshByGear.length; k++) {
      expect(meshByGear[k]).toBeGreaterThan(meshByGear[k - 1] * 1.05);
    }
    expect(meshByGear[5]).toBeLessThanOrEqual(2700);
    expect(boostG5).toBeGreaterThan(boostNeutral * 2.0);
    // Top of 6th keeps climbing toward the limiter instead of freezing at the old 2.42 kHz cap
    const eng6Top = new Combustion(SR);
    renderBlock(eng6Top, 0.40, { rpm: 7400, load: 0.96, speed: 85, gear: 6 });
    expect(eng6Top.gearMeshHz).toBeGreaterThan(meshByGear[5] * 1.1);
    expect(eng6Top.gearMeshHz).toBeLessThanOrEqual(2700);

    // 4. Heavy braking & full tire lockup stay warm and non-irritating (low > 3.2 kHz harshness ratio)
    const bs = new BrakeSynth(SR);
    const bL = new Float32Array(SR), bR = new Float32Array(SR);
    bs.render(bL, bR, brakeParams({ brake: [0.95], speed: [55], cockpit: [1] }));
    expect(hfRatio(bL.subarray(SR / 4), SR, 3200)).toBeLessThan(0.05);

    const ts = new TiresRoadSynth(SR);
    const tL = new Float32Array(SR), tR = new Float32Array(SR), rL = new Float32Array(SR), rR = new Float32Array(SR);
    ts.render(tL, tR, rL, rR, tiresRoadParams({ speed: [38], slipFL: [2.1], slipFR: [2.1], lockFL: [1], lockFR: [1], cockpit: [1] }));
    expect(hfRatio(tL.subarray(SR / 4), SR, 3200)).toBeLessThan(0.14);
  });
});

describe("gear changes as they are heard", () => {
  async function straightDrive(wet, gearing) {
    const wasm = readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url));
    const car = await Sim.instantiate(new WebAssembly.Module(wasm));
    car.loadTrack(straightOval(), wet);
    car.setSetup({ wing: 0, bias: 0, gearing });
    return car;
  }

  it.each([false, true])("keeps the selector audible at idle without a racing cut or a grid launch (worklet=%s)", async worklet => {
    const car = await straightDrive(false, 0);
    const shift = vi.spyOn(sound, "shiftCut"), events = vi.spyOn(sound.events, "shift");
    const up = new Param(), ignition = vi.spyOn(up, "setValueAtTime");
    if (worklet) sound.engine = { parameters: new Map([["upshift", up]]) };
    const burst = vi.spyOn(sound, "burst"), knock = vi.spyOn(sound, "knock");
    const changes = [];
    let last = car.gear();
    for (let tick = 1; tick <= 400; tick++) {
      car.step(0, 0, 65535, tick === 160 ? FLAG.SHIFT_DOWN : tick === 320 ? FLAG.SHIFT_UP : 0);
      if (last !== car.gear()) {
        changes.push([tick, last, car.gear()]);
        last = car.gear();
      }
      if (tick % 8) continue;
      sound.ctx.currentTime += .02;
      sound.update(car.state(), 0, car, 20, false, false, 1, "cockpit");
    }
    expect(changes).toEqual([[208, 1, 0], [348, 0, 1]]);
    expect(events.mock.calls.map(([a, b]) => [a, b])).toEqual([[1, 0], [0, 1]]);
    expect(shift).not.toHaveBeenCalled();
    expect(ignition.mock.calls.some(([v]) => v > 0)).toBe(false);
    expect(burst.mock.calls.filter(c => c[5] === sound.channels.gears)).toHaveLength(2);
    expect(knock.mock.calls.filter(c => c[3] === sound.channels.gears)).toHaveLength(worklet ? 0 : 2);
  });

  it.each([["grid", 0, 900, 0], ["moving", 4.41, 4584, 0], ["loaded", .1, 900, 1]])(
    "retains the first-gear engagement when %s", (mode, speed, rpm, throttle) => {
      const shift = vi.spyOn(sound, "shiftCut"), events = vi.spyOn(sound.events, "shift");
      const grid = mode === "grid";
      state.speed = speed;
      gear = grid ? 1 : 0;
      sim.rpm = () => rpm;
      sound.update(state, throttle, sim, 20, grid, false, 0, "cockpit", 0,
        null, 1, null, 0, null, { allowRevOnGrid: grid });
      gear = 1;
      state.tick += 8;
      sound.ctx.currentTime += .02;
      sound.update(state, throttle, sim, 20, false, false, 0, "cockpit");
      expect(shift).toHaveBeenCalledExactlyOnceWith(false);
      expect(events).toHaveBeenCalledExactlyOnceWith(0, 1, throttle, rpm);
    });

  it.each([
    [false, 0, 1002], [false, -3, 1118], [false, 3, 921], [true, 0, 1962],
  ])("keeps traction recovery distinct from the first manual upshift (wet=%s, gearing=%i)", async (wet, gearing, request) => {
    const car = await straightDrive(wet, gearing);
    const rotors = new RotorTelemetry(), up = new Param(), rpm = new Param();
    sound.engine = { parameters: new Map([["rpm", rpm], ["upshift", up]]) };
    const shift = vi.spyOn(sound, "shiftCut");
    sound._voice = true;
    const hit = vi.spyOn(sound.events, "hit");
    let cutBeforeEngagement = false, peakSlip = 0;
    for (let tick = 1; tick <= request + 120; tick++) {
      // Down from first while moving must be refused. Only the later
      // upshift should cut the engine, despite the launch wheelspin.
      const flags = tick === request ? FLAG.SHIFT_UP : tick === 704 ? FLAG.SHIFT_DOWN : 0;
      car.step(0, 65535, 0, flags);
      const s = car.state();
      rotors.observe(s, car, { throttle: 65535, brake: 0, flags }, 1 / 400, +wet);
      if (tick % 8) continue;
      sound.ctx.currentTime += .02;
      sound.update(s, 1, car, 20, false, false, 0, "cockpit", +wet,
        null, 1, null, 0, null, { rotors, gearing, manualShift: true });
      if (tick >= request && car.gear() === 1) cutBeforeEngagement ||= up.value > .9;
      else {
        if (tick < request) peakSlip = Math.max(peakSlip, s.wheels[3].slipRatio);
        expect(up.value).toBe(0);
      }
      // Follow each crank reading through the cut too. Only targets
      // within 0.1 percent may be coalesced.
      expect(Math.abs(rpm.value - soundRpm(car.rpm()))).toBeLessThan(soundRpm(car.rpm()) * .00101);
    }
    expect(car.gear()).toBe(2);
    expect(peakSlip).toBeGreaterThan(.08);
    expect(cutBeforeEngagement).toBe(true);
    const names = hit.mock.calls.map(([name]) => name);
    expect(names.filter(name => name === "shiftup")).toHaveLength(1);
    expect(names).not.toContain("cut");
    expect(shift).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("keeps handbrake release in third distinct from a real downshift blip", async () => {
    const car = await straightDrive(false, 0);
    const rotors = new RotorTelemetry();
    const shift = vi.spyOn(sound, "shiftCut");
    let minRpm = Infinity, rise = 0, earlyBlip = false;
    for (let tick = 1; tick <= 1816; tick++) {
      const handbrake = tick >= 1432 && tick <= 1610;
      const flags = handbrake ? FLAG.HANDBRAKE : tick === 1002 || tick === 1312 ? FLAG.SHIFT_UP :
        tick === 1720 ? FLAG.SHIFT_DOWN : 0;
      const throttle = tick < 1371 ? 65535 : 0;
      car.step(0, throttle, 0, flags);
      const s = car.state();
      rotors.observe(s, car, { throttle, brake: 0, flags }, 1 / 400);
      if (tick < 1371 || tick % 8) continue;
      sound.ctx.currentTime += .02;
      sound.update(s, 0, car, 20, false, false, 0, "chase", 0,
        null, 1, null, 0, null, { rotors, handbrake });
      if (tick < 1720) {
        expect(car.gear()).toBe(3);
        expect(sound.loadTarget).toBe(0);
        minRpm = Math.min(minRpm, car.rpm());
        rise = Math.max(rise, car.rpm() - minRpm);
      } else if (car.gear() === 3) earlyBlip ||= sound.loadTarget > .6;
    }
    expect(rise).toBeGreaterThan(500);
    expect(earlyBlip).toBe(true);
    expect(car.gear()).toBe(2);
    expect(shift).toHaveBeenCalledExactlyOnceWith(true);
  });

  // What the kernel tells frame by frame: 70 ms without drive before it names the new gear, then a slipping clutch
  function play(frames, throttle) {
    const names = ["rpm", "load", "upshift"], params = new Map(names.map((n) => [n, new Param()])), heard = [];
    sound.engine = { parameters: params }; sound._voice = true;
    for (let k = 0; k < frames.length; k++) {
      const [rpm, g, road] = frames[k];
      sound.ctx.currentTime += 1 / 60;
      sim.rpm = () => rpm; gear = g;
      state.tick += 1;
      for (const w of state.wheels) w.slipRatio = throttle ? 0.03 : 0; // the driven tyres creep under power
      state.speed = (0.33 * road) / 9.5493 / GEAR_RATIOS[g] / (throttle ? 1.03 : 1);
      sound.update(state, throttle, sim, 1000 / 60, false, false, throttle ? 0 : 0.8, "chase");
      heard.push({ gear: g, rpm: params.get("rpm").value, up: params.get("upshift").value, load: sound.loadTarget });
    }
    return heard;
  }

  it("cuts the spark before the kernel names the higher gear and falls to its note at once", () => {
    const next = 6950 * GEAR_RATIOS[5] / GEAR_RATIOS[4];
    const frames = [...Array.from({ length: 30 }, (_, k) => [6900 + k * 1.7, 4, 6900 + k * 1.7]),
      [6940, 4, 6950], [6860, 4, 6950], [6780, 4, 6950], [6700, 4, 6950], [6500, 5, next], [6380, 5, next], [6240, 5, next], [6100, 5, next], [6000, 5, next], ...Array(12).fill([next, 5, next])];
    const h = play(frames, 1), named = frames.findIndex((f) => f[1] === 5);
    expect(h[named - 3].up).toBe(1);
    expect(h[named - 1].rpm).toBeLessThan(soundRpm(next) * 1.02); // the kernel still tells 6640
    expect(h[named + 1].rpm).toBeLessThan(soundRpm(next) * 1.02); // and slides on for five frames
    expect(h[named + 1].up).toBe(0);
    expect(h[named + 1].load).toBeGreaterThan(0.8);
    expect(h.at(-1).rpm).toBeCloseTo(soundRpm(next), 0);
  });

  it("drums on a kerb by where the wheels are, not by what the suspension shows in one frame", () => {
    const n = 120, turn = (i) => (2 * Math.PI * i) / n, bend = { center: [], tangent: [], up: [], width: [], S: n }, params = new Map();
    for (let i = 0; i < n; i++) { bend.center.push([40 * Math.cos(turn(i)), 0, 40 * Math.sin(turn(i))]); bend.tangent.push([-Math.sin(turn(i)), 0, Math.cos(turn(i))]); bend.up.push([0, 1, 0]); bend.width.push(12); }
    sound.setSurroundings(bend, []);
    sound.tiresRoadWorklet = { parameters: { get: (k) => params.get(k) ?? params.set(k, new Param()).get(k) } };
    const at = (x) => {
      state.pos = [x, 0, 0]; state.tick += 6; sound.ctx.currentTime += 1 / 60;
      for (const [i, w] of state.wheels.entries()) w.pos = [x + (i % 2 ? -0.85 : 0.85), 0, 0];
      sound.update(state, 0.5, sim, 1000 / 60, false, false, 0, "chase");
      return [params.get("kerbL").value, params.get("kerbR").value];
    };
    expect(Math.max(...at(40))).toBeLessThan(0.05);
    const on = at(34.4); // the inner wheels 0.45 m beyond the edge
    expect(Math.max(...on)).toBeGreaterThan(0.8);
    expect(Math.min(...on)).toBeLessThan(0.05);
    // The live enum wins over the painted edge. A replay can then fall
    // back to positions again, including a frame with no position.
    sim.tireSurface = () => 0;
    expect(at(34.4)).toEqual([0, 0]);
    delete sim.tireSurface;
    expect(Math.max(...at(34.4))).toBeGreaterThan(.8);
    state.pos = undefined;
    state.tick += 6;
    sound.ctx.currentTime += 1 / 60;
    sound.update(state, .5, sim, 1000 / 60, false, false, 0, "chase");
    expect(["FL","FR","RL","RR"].map(k => params.get("kerb" + k).value)).toEqual([0,0,0,0]);
  });

  it("opens the throttle while the engine revs up into a lower gear, not after it", () => {
    const low = 4300, high = low * GEAR_RATIOS[3] / GEAR_RATIOS[4];
    const frames = [...Array.from({ length: 30 }, () => [low, 4, low]), [4250, 4, low], [4180, 4, low], [4110, 4, low], [4330, 4, low], [4560, 4, low], [4790, 4, low], [5000, 4, low], ...Array(12).fill([high, 3, high])];
    const h = play(frames, 0), rises = frames.findIndex((f) => f[0] === 4560);
    expect(h[20].load).toBeLessThan(0.2);
    expect(h[rises].load).toBeGreaterThan(0.6); // 0.05 before: it rose without a sound
    expect(h.at(-1).load).toBeLessThan(0.5);
    expect(h.every((e) => e.up === 0)).toBe(true);
  });
});

it("gives a prepared gravel rebound the same pitch sweep, lifetime and disposal as a fresh knock",()=>{
  const source=node(), envelope=node(), dest=node();
  source.start=vi.fn();source.stop=vi.fn();source.connect=vi.fn();
  source.disconnect=vi.fn();envelope.disconnect=vi.fn();
  const make=vi.spyOn(sound.ctx,"createOscillator");
  sound.knock(240,.2,.048,dest,{source,envelope});
  expect(make).not.toHaveBeenCalled();
  expect(source.connect).not.toHaveBeenCalled();
  expect(source.start).toHaveBeenCalledWith(sound.ctx.currentTime);
  expect(source.stop.mock.calls[0][0]).toBeCloseTo(sound.ctx.currentTime+.052,5);
  expect(source.frequency.value).toBeCloseTo(.43*240,5);
  expect(envelope.gain.value).toBeCloseTo(.0001,6);
  source.onended();
  expect(source.disconnect).toHaveBeenCalledOnce();
  expect(envelope.disconnect).toHaveBeenCalledOnce();
});

it.each([true,false])("keeps a single exhaust release with the primary voice active=%s",primary=>{
  sound.engine = {parameters:new Map()};
  sound._voice = primary;
  const lift = vi.spyOn(sound.events,"lift");
  sim.rpm = ()=>6360;
  for (const pedal of [1,1,0,0]) {
    state.tick += 7;
    sound.ctx.currentTime += 1/60;
    sound.update(state,pedal,sim,1000/60,false,false,0,"cockpit");
  }
  expect(lift).toHaveBeenCalledTimes(primary ? 0 : 1);
});

it("keeps the tooth order audible but eases the second harmonic as power comes off",()=>{
  gear=4;
  const run=gas=>{
    state.tick+=7;
    sound.update(state,gas,sim,16,false,false,0,"cockpit");
    expect(sound.gear2Pitch.value).toBeCloseTo(2*sound.gearPitch.value);
    return sound.gear2Level.value;
  };
  const pull=run(1),coast=run(0);
  expect(coast).toBeGreaterThan(0);
  expect(coast).toBeLessThan(pull*.6);
});

it("keeps the shared collision channels connected after the last voice ends",()=>{
  const ctx=sound.ctx, sources=[];
  ctx.createOscillator=ctx.createBufferSource=()=>{
    const v=node();
    sources.push(v);
    return v;
  };
  const shared=[sound.impactBus,sound.metalClipL,sound.metalClipR,sound.chassisClipL,sound.chassisClipR];
  for (const v of shared) vi.spyOn(v,"disconnect");
  const make=vi.spyOn(sound,"_makeEventBus");
  sound.impact(.9,1,24,-.72);
  const bus=make.mock.results[0].value;
  expect(bus.nodes.length).toBeGreaterThanOrEqual(4);
  for(const v of bus.nodes) vi.spyOn(v,"disconnect");
  expect(sources.length).toBeGreaterThan(1);
  for(const v of sources) v.onended?.();
  expect(bus.count).toBe(0);
  for(const v of bus.nodes) expect(v.disconnect).toHaveBeenCalledTimes(1);
  for(const v of shared) expect(v.disconnect).not.toHaveBeenCalled();
});

it.each([1,.115])("scales all three wet wall layers at the TV microphone with blend %f",mix=>{
  sound.detail=new Detail(sound);
  sound.setStill(false);
  sound.setScene("drive");
  sound._lastCam="tv";
  sound._wet=1;
  Object.assign(sound._pose,{set:true,x:0,y:0,z:0});
  const f=sound.detail.field;
  f.buffers.storm={};
  const layers=vi.spyOn(f,"hit").mockReturnValue(true);
  vi.spyOn(sound.contacts,"impact").mockReturnValue(mix);
  function collide(z) {
    sound.ctx.currentTime+=1;
    layers.mockClear();
    sound.vehicleImpact({colliderKind:2,material:2,approachSpeed:18,worldPos:[0,0,z],flags:0},.93,state);
    expect(layers.mock.calls.map(c=>c[0])).toEqual(["crumple","rattle","sheet"]);
    return layers.mock.calls.map(c=>c[2]);
  }
  const near=collide(14),far=collide(140);
  far.forEach((v,i)=>expect(v).toBeCloseTo(.1*near[i],6));
});
