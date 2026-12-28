import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RotorTelemetry, discHeat } from "../public/js/rotor-telemetry.js";
import { Sim } from "../public/js/sim.js";
import { flatOval } from "../../tools/car_table.mjs";

describe("Pressure and rotor heat for brake audio", () => {
  const dt=1/400,four=[1,1,1,1];
  it("agrees with a 1600 Hz caliper during a pump, modulation and release",()=>{
    const r=new RotorTelemetry();
    let actual=0;
    for(const demand of [1,1,1,.71,.8,.1,0,0,.8,1,.7,0,...new Array(53).fill(0)]){
      const pedal=demand*(.68+.32*demand-.086*Math.max(0,1-2*demand)**2);
      for(let sub=0;sub<4;sub++) {
        const tau=pedal>=actual?.015:.010;
        actual+=dt/4/(tau+dt/4)*(pedal-actual);
      }
      r.step(null,four,four,dt,demand,10,10,0,0,0);
      expect(r.pressure).toBeCloseTo(actual,10);
    }
    expect(r.pressure).toBeLessThan(.00001);
  });
  it("a spinning rotor makes heat, its locked partner cools, and a static hold is static",()=>{
    const r=new RotorTelemetry();
    for(let n=0;n<400;n++)r.step(null,[0,160,30,30],four,dt,.7,55,55,0,0,0);
    expect(r.celsius[0]).toBeLessThan(150);
    expect(r.celsius[1]).toBeGreaterThan(230);
    expect(r.power[0]).toBe(0);
    const now=r.celsius.slice();
    for(let n=0;n<800;n++)r.step(null,[0,0,0,0],four,dt,1,0,0,0,0,0);
    expect(r.celsius).toEqual(now);
    r.reset(250);expect([...r.celsius]).toEqual([250,250,250,250]);
  });
  it("applies balance, rear torque ceiling and wet grip before subtracting recovered work",()=>{
    function probe(wet,change,bias) {
      const r=new RotorTelemetry();r.reset(250);r.pressure=1;
      r.charge=change>0?.5:1;
      const sim={energy:()=>r.charge+change*.94/4e6};
      r.step(sim,[110,110,60,60],four,dt,1,20,20,wet,bias,0);
      return r;
    }
    const dry=probe(0,0,0), soaked=probe(1,0,0), biased=probe(0,0,3);
    expect(soaked.power[2]/dry.power[2]).toBeCloseTo(.7,6);
    expect(biased.power[1]-dry.power[1]).toBeCloseTo(110*3*38.8,4);
    expect(biased.power[3]).toBeCloseTo(dry.power[3],5);
    const half=probe(0,dry.power[2]*dt,0),all=probe(0,2*dry.power[2]*dt,0);
    expect(half.power[2]/dry.power[2]).toBeCloseTo(.5,6);
    expect(all.power[2]).toBeCloseTo(0,4);
    expect(all.power[3]).toBeCloseTo(0,4);
    expect(all.celsius[3]).toBeLessThan(250);
    expect(all.power[0]).toBe(dry.power[0]);
    expect(all.measured).toBe(false);
  });
  const pedal = { brake: 52428, throttle: 0 };
  function frame(tick, spin = 0) {
    return { tick, speed: 31, wheels: four.map(() => ({ spin, compression: .05 })) };
  }

  it("unwraps rotation on the physics tick and keeps pressure through a pit repair", () => {
    const r = new RotorTelemetry();
    r.observe(frame(4549, 6.20), null, pedal, dt);
    r.observe(frame(4550, 6.40 - 2*Math.PI), null, pedal, dt);
    expect(r.omega[0]).toBeCloseTo(80, 7);
    const pressure = r.pressure;
    r.service();
    expect(r.pressure).toBe(pressure);
    expect([...r.heat]).toEqual([...new Float32Array(4).fill(discHeat(250))]);
    r.observe(frame(4551, 6.60 - 2*Math.PI), null, pedal, dt);
    const target = .8 * (0.68 + 0.32 * .8);
    expect(r.pressure).toBeCloseTo(target + (pressure - target) / (1 + dt / 4 / .015) ** 4, 10);
    expect(r.omega[0]).toBeCloseTo(80, 7);
    expect(r.celsius[0]).toBeGreaterThan(250);
  });

  it("does not heat twice across duplicate frames or carry a hot stop through a restart", () => {
    const r = new RotorTelemetry();
    r.observe(frame(230), null, pedal, dt);
    r.observe(frame(231, .3), null, pedal, dt);
    const pressure = r.pressure, heat = r.celsius[0];
    r.observe(frame(231, .42), null, pedal, dt);
    expect(r.celsius[0]).toBe(heat);
    expect(r.pressure).toBe(pressure);
    r.observe(frame(1, .9), null, { brake: 0, throttle: 0 }, dt);
    expect(r.pressure).toBe(0);
    expect(r.power[0]).toBe(0);
    expect(r.celsius[0]).toBeCloseTo(150, 1);
  });

  it("honours a measured zero and keeps a missing wheel out of the projected work", () => {
    const r = new RotorTelemetry();
    const sim = { e: { sim_brake_pressure: () => 0, sim_brake_temp: i => 700 - i*80, sim_wheel_omega: () => 0 } };
    r.observe(frame(1), sim, pedal, dt);
    r.observe(frame(2, .32), sim, pedal, dt);
    expect(r.measured).toBe(true);
    expect(r.pressure).toBe(0);
    expect([...r.power]).toEqual([0,0,0,0]);
    expect([...r.celsius]).toEqual([700,620,540,460]);
    r.observe(frame(3, .55), { partFlags: () => 1 << 10 }, pedal, dt);
    expect(r.power[0]).toBe(0);
    expect(r.power[1]).toBeGreaterThan(0);
  });

  it("holds a short lock across render frames but only with brake pressure, road contact and slow rotation", () => {
    const r = new RotorTelemetry();
    let line = .7, contact = 1;
    const sim = { tireLoad: i => i === 2 ? 0 : 1500, e: {
      sim_brake_pressure: () => line, sim_brake_temp: () => 200,
      sim_wheel_contact: i => i === 1 ? 0 : contact, sim_wheel_omega: i => i === 3 ? 94 : 0,
    } };
    const sample = (tick, slip = -.7) => {
      const f = frame(tick);
      for (const w of f.wheels) w.slipRatio = slip;
      r.observe(f, sim, pedal, dt);
    };
    sample(1);
    expect([...r.warning]).toEqual([2, 0, 0, 1]);
    expect(r.locked).toBe(true);
    sample(2, 0);
    expect(r.locked).toBe(true);
    contact = 0;
    sample(3);
    expect(r.locked).toBe(false);
    contact = 1;
    line = 0;
    sample(4);
    expect([...r.warning]).toEqual([0, 0, 0, 0]);
    line = .7;
    sample(5);
    for (let i = 6; i < 53; ++i) sample(i, 0);
    expect(r.locked).toBe(false);
    sample(53);
    r.service();
    expect(r.locked).toBe(false);
  });

  it("does not invent harvest on the first frame, across lap resets or on a restart", () => {
    const r = new RotorTelemetry();
    let joules = 500;
    const sim = { e: { sim_harvested: () => joules } };
    for (const [index, j, fraction] of [[1,500,0], [2,937.5,.5], [3,0,0], [4,875,1], [6,1200,0]]) {
      joules = j;
      r.observe(frame(index), sim, pedal, dt);
      expect(r.recovery).toBeCloseTo(fraction, 7);
    }
  });

  it("reads the five kernel telemetry exports directly and clamps draft factors instead of resetting", async () => {
    const wasm = readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url));
    const sim = await Sim.instantiate(new WebAssembly.Module(wasm));
    sim.loadTrack(flatOval(), false);
    for (const fn of ["brakeTemp", "brakePressure", "wheelOmega", "wheelContact", "harvested"]) {
      expect(typeof sim[fn]).toBe("function");
    }
    sim.setDraftFactor(0.75, 0.76);
    const r = new RotorTelemetry();
    for (let k = 0; k < 20; k++) {
      sim.step(0, 0, 45000, 0);
      r.observe(sim.state(), sim, { brake: 45000, throttle: 0 }, dt, 0, 0);
    }
    expect(r.measured).toBe(true);
    expect(sim.brakePressure()).toBeGreaterThan(0);
    expect(sim.brakeTemp(0)).toBeGreaterThanOrEqual(25);
    expect(Number.isFinite(sim.wheelOmega(0))).toBe(true);
    expect([0, 1]).toContain(sim.wheelContact(0));
    expect(sim.harvested()).toBeGreaterThanOrEqual(0);
  });
});
