// Repeatable practice runs for the offline listening room. Use the practice
// car for both sides of a comparison. Only the audio implementation changes.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { TestDriver } from "./car_table.mjs";
import { RotorTelemetry } from "../worker/public/js/rotor-telemetry.js";
import { COLLIDER_KIND, COLLIDER_MAT, TICK_RATE } from "../worker/public/js/sim.js";

export async function practiceRun(wet = true) {
  const bytes = await readFile(new URL("../assets/practice/ar01.wasm", import.meta.url));
  const driver = await TestDriver.create(await WebAssembly.compile(bytes), {wet});
  const sim = driver.sim, target = 30;
  if (wet) {
    assert(driver.reach(target), "Could not reach the wet approach speed");
    // The oval's first straight points along +Z. An angled face puts about
    // 18 m/s of the approach into the wall and catches the right front.
    const [x,,z] = driver.s.pos;
    sim.registerColliders([{
      id:1, kind:COLLIDER_KIND.CONCRETE_WALL, material:COLLIDER_MAT.CONCRETE,
      pos:[x,1,z+77], half:[.28,1,12], yaw:-Math.PI/2-Math.acos(.6),
    }]);
  }
  const discs = new RotorTelemetry(), rows = [];
  const read = key => [0,1,2,3].map(i=>sim[key](i));
  let tick = 0, strike, gas, brake;
  for (let frame=0;frame<(wet ? 6 : 12)*60;frame++) {
    const hits = [];
    // Never skip an impact or a short lock between two audio updates.
    for (;tick<Math.round((frame+1)*TICK_RATE/60);tick++) {
      const prev = driver.s;
      const age = strike == null ? 0 : (tick-strike)/TICK_RATE;
      gas = strike == null ? Math.min(1,Math.max(0,.1+.21*(target-prev.speed))) : 0;
      brake = .34*Math.min(1,Math.max(0,(age-.15)/.4));
      if (!wet) {
        const s = tick/TICK_RATE;
        // One continuous run. Keep four seconds of neutral throttle,
        // feed in the first gear, then lift without applying the brake.
        gas = s < 10.6 ? Math.max(0,Math.min(1,(s-4)*.82)) : 0;
        brake = s < 3.9 ? .5 : 0;
      }
      const state = driver.step(0,gas,brake);
      discs.observe(state,sim,{throttle:Math.round(gas*65535),brake:Math.round(brake*65535)},1/TICK_RATE,1);
      for (const ev of sim.impacts()) {
        if (ev.colliderKind !== COLLIDER_KIND.CONCRETE_WALL) continue;
        strike ??= tick;
        // Both the kernel's state snapshots and its impact records are pooled.
        hits.push(structuredClone({ev,prev}));
      }
    }
    rows.push({
      state:structuredClone(driver.s),gas,brake,rpm:sim.rpm(),gear:sim.gear(),partFlags:sim.partFlags(),
      load:read("tireLoad"),util:read("tireUtilization"),surface:read("tireSurface"),temp:read("tireTemp"),
      rotors:{tick:discs.tick,omega:Array.from(discs.omega),loaded:Array.from(discs.loaded),pressure:discs.pressure},
      hits,
    });
  }
  if (!wet) {
    assert(rows[200].state.speed < .5 && rows[200].rpm < 1500, "Missing idle");
    assert(rows[635].gear >= 3 && rows[635].gas === 1 && !rows.at(-1).gas, "Missing loaded shifts or lift");
    return rows;
  }
  const hit = rows.find(row=>row.hits.length)?.hits[0];
  assert(hit && hit.ev.approachSpeed>15 && hit.ev.localPos[0]<0, "Missing right-front wet wall strike");
  assert(rows.at(-1).state.speed<1 && rows.at(-1).rpm<1500, "Car did not stop and return to idle");
  return rows;
}
