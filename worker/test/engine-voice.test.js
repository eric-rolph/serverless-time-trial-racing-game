import { soundRpm } from "../public/js/sound-rpm.js";
import { describe, expect, it } from "vitest";
import { cycleHz, EngineVoice } from "../public/js/engine-voice.js";

const SR = 48000, db = (p) => 10 * Math.log10(p + 1e-15);
const power = (x, from = 0, to = x.length) => { let s = 0; for (let i = from; i < to; i++) s += x[i] * x[i]; return s / (to - from); };
/** `at(t)` gives {rpm, load, ...the other parameters}; returns tailpipe, airbox and small parts. */
function run(seconds, at, { sr = SR, block = 128, engine = new EngineVoice(sr) } = {}) {
  const n = Math.round(seconds * sr), out = [0, 1, 2].map(() => new Float32Array(n));
  for (let i = 0; i < n; i += block) {
    const m = Math.min(block, n - i), { rpm, load, ...rest } = at(i / sr);
    engine.render(out[0].subarray(i, i + m), out[1].subarray(i, i + m), [rpm], [load], Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, [v]])), out[2].subarray(i, i + m));
  }
  return out;
}
/** How much of the sound lies within `wide` Hz of `hz`. */
function near(x, hz, wide = 5) {
  let best = 0;
  for (let f = hz - wide; f <= hz + wide; f += 0.5) {
    let a = 0, b = 0;
    for (let i = 0; i < x.length; i++) { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / x.length), p = (2 * Math.PI * f * i) / SR; a += w * x[i] * Math.cos(p); b += w * x[i] * Math.sin(p); }
    best = Math.max(best, a * a + b * b);
  }
  return best;
}

describe("the engine as it is heard", () => {
  const driving = { gear: 4, speed: 50 };

  it.each([900,3500,6500])("counts the six real firing intervals at %i rpm, including across blocks",rpm=>{
    for (const sr of [16000,44100,48000,96000]) {
      const engine=new EngineVoice(sr);
      engine.even=true;engine.open=1;
      run(1,()=>({rpm,load:1,gear:4,deploy:0,recover:0}),{engine,sr,block:127});
      expect(engine.cycles+engine.crankDeg/720).toBeCloseTo(rpm/120,7);
      expect(Math.abs(engine.strokes-rpm/20)).toBeLessThanOrEqual(1);
      expect(engine.lit).toBe(engine.strokes);
      expect(engine.motor).toBe(0);
    }
  });

  it("lets the crank and valves keep moving through a long cut and lights once the next gear is in",()=>{
    const engine=new EngineVoice(SR);
    engine.even=true;engine.open=1;
    run(.2,()=>({rpm:6500,gear:3,load:1,upshift:1}),{engine});
    expect(engine.lit).toBe(0);
    expect(Math.abs(engine.strokes-65)).toBeLessThanOrEqual(1);
    const n=engine.strokes;
    run(.4,()=>({rpm:5200,gear:4,load:1,upshift:0}),{engine});
    expect(engine.lit).toBe(engine.strokes-n);
    expect(Math.abs(engine.lit-104)).toBeLessThanOrEqual(1);
  });

  it("does not synthesize electric torque or harvesting over an explicit zero",()=>{
    const engine=new EngineVoice(SR);
    const test=(deploy,recover)=>run(.48,()=>({rpm:5900,load:1,brake:.9,speed:51,gear:5,deploy,recover}),{engine});
    test(0,0);expect(engine.motor).toBe(0);expect(engine.regen).toBe(0);
    test(.7,0);expect(engine.motor).toBeCloseTo(.7,1);expect(engine.regen).toBe(0);
    test(0,.55);expect(engine.motor).toBeLessThan(.012);expect(engine.regen).toBeCloseTo(.55,1);
    test(0,0);expect(engine.regen).toBeLessThan(.012);
  });


  it("does not depend on the size of the blocks and is as loud at every rate of the sound card", () => {
    const at = () => ({ rpm: 6100, load: 0.9, ...driving }), a = run(0.4, at), b = run(0.4, at, { block: 32 });
    for (let c = 0; c < 3; c++) expect(a[c]).toEqual(b[c]);
    const levels = [32000, 44100, 48000, 96000].map((sr) => db(power(run(1.5, at, { sr })[0], sr / 2)));
    expect(Math.max(...levels) - Math.min(...levels)).toBeLessThan(1.5);
  });

  it("turns as fast as the game says, and faster for somebody it drives towards", () => {
    for (const [rpm, doppler] of [[2000, 1], [5000, 1], [7300, 1], [5000, 1.2]]) {
      const engine = new EngineVoice(SR);
      let turns = 0, last = 0;
      const n = 128, p = new Float32Array(n), q = new Float32Array(n);
      for (let i = 0; i < SR * 2; i += n) { engine.render(p, q, [rpm], [1], { pitchFactor: [doppler] }); if (engine.crankDeg < last) turns++; last = engine.crankDeg; }
      expect(turns / 2 / (cycleHz(rpm) * doppler)).toBeGreaterThan(0.97);
      expect(turns / 2 / (cycleHz(rpm) * doppler)).toBeLessThan(1.03);
    }
  });

  it("is an engine and no horn: rough between its notes, and never twice the same", () => {
    const x = run(2.5, () => ({ rpm: 5000, load: 1, ...driving }))[0].subarray(SR / 2), f = cycleHz(5000) * 3;
    const cycle = Math.round(SR / cycleHz(5000));
    let ab = 0, aa = 0;
    for (let i = 0; i + 40 * cycle < x.length; i++) { ab += x[i] * x[i + 40 * cycle]; aa += x[i] * x[i]; }
    expect(ab / aa).toBeLessThan(0.78); // a siren gives 1, the engine before this one 0.8
    expect(db(near(x, f) / near(x, f * 2))).toBeGreaterThan(-15); // the uneven beat of a 90 degree V6
  });

  it("lets no single note carry it: in a siren one line has two thirds of the power", () => {
    const share = [];
    for (const rpm of [5400, 5800, 6600, 7000]) {
      const x = run(1.2, () => ({ rpm, load: 1, ...driving }))[0].subarray(SR * 0.4), f = cycleHz(rpm) * 2;
      let sum = 0; for (let i = 0; i < x.length; i++) sum += (x[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / x.length))) ** 2;
      const lines = [1.5, 3, 4.5, 7.5].map((o) => { let e = 0; for (let k = -6; k <= 6; k++) e += near(x, o * f + k * 1.5, 0) / x.length * 2.4; return e / sum; });
      share.push(lines);
    }
    const mean = [0, 1, 2, 3].map((k) => db(share.reduce((s, l) => s + l[k], 0) / share.length));
    expect(Math.max(mean[0], mean[1]) - mean[2]).toBeLessThan(11); // 16 before
    expect(Math.max(mean[0], mean[1]) - mean[3]).toBeLessThan(20); // 26 before
  });

  it("retains the two banks in the intake at high load and unloads through a spark cut", () => {
    for (const rpm of [6250, 10000, 11600]) {
      const engine = new EngineVoice(SR);
      const frame = {rpm, redline:12000, load:1, speed:55, gear:5};
      const air = run(.6, () => frame, {engine})[1].subarray(SR*.24);
      const bank = rpm/40;
      expect(db(near(air,bank)/near(air,2*bank))).toBeGreaterThan(-9);
      const cut = run(.05, () => ({...frame,upshift:1}), {engine})[1];
      expect(db(power(cut, SR*.025)/power(air))).toBeLessThan(-5);
      const back = run(.12, () => frame, {engine})[1];
      expect(db(power(back, SR*.06)/power(air))).toBeGreaterThan(-3);
    }
  });

  it("recovers the pressure lost before a late upshift without remembering a free rev", () => {
    function catchAfter({ peak, speed, gear, pause = 0 }) {
      const engine = new EngineVoice(SR);
      const pedal = { redline: 13000, rpm: 10600, load: 1, gear, speed };
      run(.2, () => ({ ...pedal, rpm: peak }), { engine });
      run(.18, t => ({ ...pedal, rpm: peak + (10600 - peak) * t / .18 }), { engine });
      if (pause) run(pause, () => pedal, { engine });
      const next = { ...pedal, gear: gear + 1, speed: 59 };
      run(.03, () => ({ ...next, upshift: 1 }), { engine });
      run(.006, () => ({ ...next, upshift: 0 }), { engine });
      return engine.takeup;
    }
    const road = { peak: 11600, speed: 59, gear: 5 };
    expect(catchAfter(road)).toBeGreaterThan(.10);
    expect(catchAfter({ ...road, peak: 10600 })).toBeLessThan(.002);
    expect(catchAfter({ ...road, pause: 1.8 })).toBeLessThan(.003);
    expect(catchAfter({ ...road, speed: 0, gear: 0 })).toBeLessThan(.002);
  });

  it("recharges over firing events after a cut, faster in the taller pair", () => {
    const recover = gear => {
      const engine = new EngineVoice(SR);
      const pedal = {rpm:6200, load:.95, gear};
      run(.05, () => ({...pedal,upshift:1}), {engine});
      expect(engine.charge).toBeLessThan(.6);
      run(.04, () => pedal, {engine});
      const partial = engine.charge;
      run(.4, () => pedal, {engine});
      expect(engine.charge).toBeGreaterThan(.99);
      return partial;
    };
    expect(recover(5)).toBeGreaterThan(recover(2));
  });

  it("does not hiss like a radio while it idles or rolls", () => {
    // The valves once were bursts of plain noise: at idle the small parts were only 6 dB below the tailpipe, all of it hiss.
    for (const at of [{ rpm: 900, load: 0, gear: 0, speed: 0 }, { rpm: 5000, load: 0, gear: 5, speed: 50 }]) {
      const [pipe, inlet, small] = run(1.5, () => at), high = (x) => { let s = 0; for (let i = SR / 2; i < x.length; i++) s += (x[i] - 2 * x[i - 1] + x[i - 2]) ** 2; return s / x.length; };
      expect(db(power(small, SR / 2) / power(pipe, SR / 2))).toBeLessThan(-25);
      expect(db(high(small) / high(pipe))).toBeLessThan(6); // the same for the highest notes alone, 25 and more before
      expect(db(power(inlet, SR / 2) / power(pipe, SR / 2))).toBeLessThan(-10);
    }
  });

  it("roars under load and burbles without", () => {
    for (const rpm of [3500, 5500, 7200]) {
      const on = power(run(1.5, () => ({ rpm, load: 1, ...driving }))[0], SR / 2), off = power(run(1.5, () => ({ rpm, load: 0, ...driving }))[0], SR / 2);
      expect(db(on / off)).toBeGreaterThan(6);
      expect(db(on / off)).toBeLessThan(22);
    }
  });

  it("cuts its spark at the limiter, in the pit lane and for a moment in an upshift, and nowhere else", () => {
    const quietest = (o) => { let least = Infinity; for (let i = SR / 2; i + 480 < o.length; i += 480) least = Math.min(least, power(o, i, i + 480)); return db(least / power(o, SR / 2)); };
    const steady = quietest(run(1.5, () => ({ rpm: 7300, load: 1, ...driving }))[0]);
    expect(quietest(run(1.5, () => ({ rpm: 7560, load: 1, ...driving }))[0])).toBeLessThan(steady - 5);
    expect(quietest(run(1.5, () => ({ rpm: 4000, load: 0.5, pitLimiter: 1, gear: 2, speed: 20 }))[0])).toBeLessThan(steady - 5);
    const shift = run(1.2, (t) => ({ rpm: t < 0.8 ? 7300 : 6000, load: 1, gear: t < 0.8 ? 3 : 4, speed: 50, upshift: t >= 0.8 && t < 0.85 ? 1 : 0 }))[0];
    const before = power(shift, 0.7 * SR, 0.79 * SR);
    expect(db(power(shift, 0.812 * SR, 0.828 * SR) / before)).toBeLessThan(-6);
    expect(db(power(shift, 0.9 * SR, 1.1 * SR) / before)).toBeGreaterThan(-6);
  });

  it("stays finite and within bounds whatever it is told, and rests at zero on average", () => {
    const wild = [[NaN, NaN], [Infinity, -4], [-900, 7], [11500, 1], [600, 0]];
    const o = run(1, (t) => { const [rpm, load] = wild[Math.floor(t * 40) % wild.length]; return { rpm, load, gear: NaN, speed: 1e9, shiftBlip: 5, brake: -3, pitchFactor: t > 0.5 ? 0 : 9, wheelSpin: 1, drivetrainLash: 1, engineBrake: 1, upshift: t * 10 % 1 }; });
    for (const x of o) { let mean = 0; for (const v of x) { if (!(Math.abs(v) < 1.6)) throw new Error(`out of bounds: ${v}`); mean += v; } expect(Math.abs(mean / x.length)).toBeLessThan(0.02); }
  });
});

describe("Light throttle and overrun", () => {
  it.each([29400,44100,48000])("keeps a quieter cam pulse after the manifold empties at %i Hz", sr => {
    for (const rpm of [5700, 10000, 11800]) {
      const engine = new EngineVoice(sr);
      const gear = {rpm,redline:12000,speed:52,gear:3};
      const level = load => {
        const air = run(1, () => ({...gear, load, engineBrake:.35*(1-load)}), {engine,sr})[1];
        return db(power(air, Math.round(sr*.65)));
      };
      const full = level(1);
      const change = level(0) - full;
      expect(change).toBeGreaterThan(-12);
      expect(change).toBeLessThan(-2);
    }
  });

  // A kerb-like hit lasts a few firings. Measure fluctuations in 20 ms
  // of actual exhaust rather than just testing the afterfire command.
  function spread(pipe, sr) {
    const w = Math.round(.02 * sr), levels = [];
    for (let i = 0; i + w <= pipe.length; i += w) levels.push(db(power(pipe, i, i + w)));
    levels.sort((a, b) => a - b);
    return levels[Math.floor(.9 * levels.length)] - levels[Math.floor(.1 * levels.length)];
  }

  it.each([29400, 32000, 44100, 48000])("keeps firing when the driver holds speed at %i Hz", (sr) => {
    // A steady 28.8 m/s in second gear uses only 11.5% pedal. There is
    // still some engine braking requested even though the car isn't slowing.
    const engine = new EngineVoice(sr);
    const hold = { rpm: 5590, gear: 2, speed: 28.8, load: .115, engineBrake: .278 };
    run(.65, () => ({ ...hold, rpm: 6300, load: 1, engineBrake: 0 }), { engine, sr });
    run(1.6, () => hold, { engine, sr });
    const { lit, strokes } = engine;
    let peak = 0;
    const [pipe] = run(1.8, (t) => {
      peak = Math.max(peak, engine.pop);
      return { ...hold, rpm: 5590 + 5 * Math.sin(16 * Math.PI * t) };
    }, { engine, sr });
    expect(engine.strokes - strokes).toBeGreaterThan(500);
    expect(engine.lit - lit).toBe(engine.strokes - strokes);
    expect(peak).toBe(0);
    expect(spread(pipe, sr)).toBeLessThan(4);
    expect(spread(pipe, sr)).toBeGreaterThan(1);
  });

  it.each([29400, 32000])("lets a lift fade even without the brake pedal at %i Hz", (sr) => {
    const engine = new EngineVoice(sr);
    run(.65, () => ({ rpm: 6300, load: 1, gear: 2, speed: 32 }), { engine, sr });
    const coast = (seconds) => {
      const { lit, strokes } = engine;
      let peak = 0;
      run(seconds, () => {
        peak = Math.max(peak, engine.pop);
        return { rpm: 5900, load: 0, gear: 2, speed: 30, engineBrake: .33, brake: 0 };
      }, { engine, sr });
      return { peak, fraction: (engine.lit - lit) / (engine.strokes - strokes) };
    };
    const lift = coast(.8);
    coast(.8);
    const settled = coast(1.2);
    expect(lift.peak).toBeLessThan(.4);
    expect(lift.fraction).toBeLessThan(settled.fraction - .1);
    expect(settled.peak).toBe(0);
  });

  it.each([44100, 48000])("lets hot cylinders burble on the lift and settle on light throttle at %i Hz", (sr) => {
    const engine = new EngineVoice(sr);
    const drive = { rpm: 6300, gear: 2, speed: 32, load: 1 };
    run(.65, () => drive, { engine, sr });
    const { lit, strokes } = engine;
    let peak = 0;
    const [braking] = run(1.1, (t) => {
      peak = Math.max(peak, engine.pop);
      return { ...drive, rpm: 6200 - 1200 * t, load: 0, engineBrake: .94, brake: .9 };
    }, { engine, sr });
    expect(peak).toBeGreaterThan(.2);
    const fraction = (engine.lit - lit) / (engine.strokes - strokes);
    expect(fraction).toBeGreaterThan(.4);
    expect(fraction).toBeLessThan(.85);
    const pedal = { ...drive, rpm: 4900, load: .055, engineBrake: .25 };
    run(.5, () => pedal, { engine, sr });
    peak = 0;
    const [holding] = run(1.8, () => {
      peak = Math.max(peak, engine.pop);
      return pedal;
    }, { engine, sr });
    expect(peak).toBe(0);
    expect(spread(braking, sr)).toBeGreaterThan(spread(holding, sr) + 1.5);
  });
});

describe("Shift worklet continuity",()=>{
  it.each([32000,44100,48000,96000])("relights immediately on a seek and bounds a stuck cut at %i Hz",sr=>{
    const engine=new EngineVoice(sr);engine.even=true;engine.open=1;
    const frame=(n,upshift)=>run(n/sr,()=>({rpm:6500,gear:4,upshift,load:1}),{engine,sr});
    frame(128,1);expect(engine.shiftCut).toBeGreaterThan(0);
    frame(128,0);expect(engine.shiftCut).toBe(0);expect(engine.cutAge).toBe(0);
    frame(Math.round(.41*sr),1);
    const k=engine.lit;
    frame(Math.round(.10*sr),1);
    expect(engine.lit-k).toBeGreaterThan(29);
    frame(128,0);frame(128,1);expect(engine.shiftCut).toBeGreaterThan(0);
  });
});

describe("Exhaust round trip",()=>{
  it.each([32000,44100,48000,88200,96000,192000])("keeps every reflection in the ring at %i Hz",sr=>{
    const engine=new EngineVoice(sr),lengths=[.385,.435,.395,.46,.37,.43,.45,.53,.76];
    const lines=[...engine.headers,...engine.collectors,engine.tail];
    for(const pitch of [.15,.18,.20,.25,.33,.50,.75,1,1.38,3.5])for(const heat of [0,.25,.4,.8,1]){
      engine.dop=pitch;engine.heat=heat;engine._control(50,.82,6000);
      const hold=engine.hold,delays=[...hold.header,...hold.collector,hold.tail];
      for(let i=0;i<lines.length;i++){
        const samples=sr*2*lengths[i]/(470+150*heat)/pitch;
        expect(Math.abs(delays[i]-samples)).toBeLessThan(.001);
        expect(delays[i]).toBeLessThan(lines[i].n-2);
      }
    }
  });
});

it("keeps the six combustion events in step with a 12k display and moves the fuel cut", () => {
  const engine = new EngineVoice(SR);
  engine.even = true;
  const at = rpm => run(.65, () => ({rpm, load:1, redline:12000, speed:70, gear:7}), {engine});
  const steady = at(11200);
  expect(engine.cutIn).toBe(0);
  expect(near(steady[0].subarray(9600), 560)).toBeGreaterThan(near(steady[0].subarray(9600),375));
  const limit = at(12000);
  expect(engine.cutIn).toBeGreaterThan(0);
  expect(limit.every(x => x.every(Number.isFinite))).toBe(true);
});

it("groups combustion on a hot lift, preserves crank time and settles when the pedal reopens",()=>{
  const drive=t=>({rpm:9840,redline:12000,gear:5,load:t<.5 || t>=1 ? .94 : 0,engineBrake:t>=.5 && t<1 ? .92 : 0});
  const e=new EngineVoice(SR), other=new EngineVoice(SR);
  e.even=other.even=true;
  const a=run(1.5,drive,{engine:e,block:96})[0], b=run(1.5,drive,{engine:other,block:240})[0];
  expect(e.cycles+e.crankDeg/720).toBeCloseTo(123,5);
  expect(e.strokes-e.lit).toBeGreaterThan(20);
  expect(e.strokes-e.lit).toBeLessThan(185);
  expect(Math.abs(e.residual)).toBeGreaterThan(0);
  expect(e.open).toBeGreaterThan(.9);
  expect(power(a,SR*55/100,SR*9/10)).toBeLessThan(power(a,SR*11/10));
  expect(power(b)).toBeCloseTo(power(a),8);
});

it("lets the air release decay while the crank continues under braking",()=>{
  const engine=new EngineVoice(SR);
  run(.08,()=>({rpm:7100,load:.92,manifold:.94,gear:4,vent:0}),{engine});
  const before=engine.strokes;
  run(.3,t=>({rpm:7100-t*2050,gear:4,load:0,engineBrake:.7,vent:t<.08?.93:0}),{engine});
  expect(engine.surge).toBeGreaterThan(.025);
  expect(engine.surge).toBeLessThan(.08);
  expect(engine.strokes-before).toBeGreaterThan(90);
});

describe("Crank motion and ignition overlap",()=>{
  it("keeps a second order on engine braking and follows the actual shaft speed",()=>{
    for (const rpm of [5700,11200]) {
      const at = {rpm,redline:13500,gear:5,speed:54,load:0,engineBrake:.54,deploy:0,recover:0};
      const aux = run(.9,()=>at)[2].subarray(SR*.45);
      const order = rpm/30;
      expect(db(near(aux,order)/near(aux,order*1.11))).toBeGreaterThan(12);
    }
  });

  it("clears a lifted shift without a delayed relight on the next pedal application",()=>{
    const engine = new EngineVoice(SR);
    run(.15,()=>({rpm:6350,gear:4,load:1}),{engine});
    run(.065,()=>({rpm:6100,gear:4,load:1,upshift:1}),{engine});
    expect(engine.unburnt).toBeGreaterThan(.3);
    run(.12,()=>({rpm:5500,gear:5,load:0,engineBrake:.4,upshift:1}),{engine});
    run(.03,()=>({rpm:5400,gear:5,load:0,engineBrake:.4}),{engine});
    expect(engine.unburnt).toBe(0);
    run(.02,()=>({rpm:5400,gear:5,load:.6}),{engine});
    expect(engine.unburnt).toBe(0);
  });

  it("retains the driven orders after the inlet empties, without a free-rev drone",()=>{
    function level(gear,speed) {
      const aux = run(.7,()=>({load:0,gear,speed,rpm:5700,deploy:0,recover:0,engineBrake:.35}))[2];
      return db(near(aux.subarray(SR*.35),190));
    }
    const fifth = level(5,52);
    expect(fifth-level(0,52)).toBeGreaterThan(6);
    expect(fifth-level(5,0)).toBeGreaterThan(6);
  });

  it("lets upper impacts retreat further than case vibration on a hot lift",()=>{
    const engine = new EngineVoice(SR);
    const hold = load=>run(.65,()=>({rpm:6000,load,engineBrake:(1-load)*.4,gear:5,
      speed:53,deploy:0,recover:0,vent:0}),{engine})[2].subarray(SR*.35);
    const change = x=>{
      let upper=0;
      for(let i=1;i<x.length;i++)upper+=(x[i]-x[i-1])**2;
      return db(upper/near(x,200));
    };
    const pull = hold(1);
    const coast = hold(0);
    expect(change(coast)).toBeLessThan(change(pull)-3);
  });

  it("makes a smaller relight after a closer ratio change on the same gear pair",()=>{
    function catchLevel(rpm) {
      const engine = new EngineVoice(SR);
      run(.16,()=>({load:1,rpm:6900,gear:3}),{engine});
      run(.035,()=>({load:1,rpm:6900,gear:3,upshift:1}),{engine});
      run(.007,()=>({load:1,rpm,gear:4}),{engine});
      expect(engine.cutRpm).toBe(0);
      expect(engine.unburnt).toBe(0);
      return engine;
    }
    const wide = catchLevel(5400), close = catchLevel(6470);
    expect(wide.pop).toBeGreaterThan(1.5*close.pop);
    expect(close.charge).toBeGreaterThan(wide.charge + .08);
    expect(wide.catchGain).toBeGreaterThan(.98);
    expect(close.catchGain).toBeLessThan(.90);
    expect(wide.takeup).toBeGreaterThan(2*close.takeup);
    const initial = wide.takeup;
    run(.1,()=>({load:1,rpm:5400,gear:4}),{engine:wide});
    expect(wide.takeup/initial).toBeCloseTo(Math.exp(-1),1);
    expect(catchLevel(6900).catchGain).toBeCloseTo(.8);
    // A new cut starts at unity, even after the lightest catch.
    run(.08,()=>({load:1,rpm:6470,gear:4}),{engine:close});
    run(.015,()=>({load:1,rpm:6470,gear:4,upshift:1}),{engine:close});
    expect(close.catchGain).toBe(1);
    expect(close.takeup).toBe(0);
  });
});

it.each([12000,13000])("changes bank balance at a held %i rpm without adding or dropping a firing",rpm=>{
  const engine=new EngineVoice(SR);
  engine.open=1;
  const readings=[];
  for(let i=0;i<15;i++){
    run(.04,()=>({rpm,redline:13500,load:1,speed:60,gear:5}),{engine});
    readings.push(engine.bankPressure);
  }
  expect(Math.max(...readings)-Math.min(...readings)).toBeGreaterThan(.05);
  expect(Math.max(...readings.map(Math.abs))).toBeLessThan(1);
  expect(Math.abs(engine.strokes-rpm*.6/20)).toBeLessThanOrEqual(2);
  expect(engine.lit).toBe(engine.strokes);
});

it("blends the sound of an idling engine continuously into the unrounded display scale",()=>{
  let last=soundRpm(900);
  expect(last).toBeGreaterThanOrEqual(3500);
  expect(last).toBeLessThanOrEqual(4000);
  for(let rpm=901;rpm<=8125;rpm++){
    const value=soundRpm(rpm);
    if(value<=last || value-last>1.601)throw new Error("Discontinuity at "+rpm);
    last=value;
  }
  expect(soundRpm(3200)-soundRpm(3199.99)).toBeCloseTo(.016,5);
  // A 200 ms stationary tap on the dry launch probe must raise pitch
  // by at least a minor third, while retaining the same idle and join.
  expect(soundRpm(2050)/soundRpm(900)).toBeGreaterThan(2**.25);
  expect(soundRpm(6157)).toBeCloseTo(9851.2);
});

it.each([[4300,344],[6000,480],[6950,556],[7500,600],[8125,650]])(
  "fires at the V6 third order for kernel %i", (raw,hz)=>{
    const engine=new EngineVoice(SR);
    engine.open=1;
    engine.even=true;
    const rpm=soundRpm(raw),redline=soundRpm(Math.max(7500,raw));
    const [pipe]=run(1,()=>({rpm,redline,load:1,speed:47,gear:4}),{engine});
    // A limiter skips sparks, but cannot change the rotating assembly.
    expect(Math.abs(engine.strokes-hz)).toBeLessThan(.01*hz);
    expect(engine.cutIn>0).toBe(raw>=7500);
    const steady=pipe.subarray(SR/5);
    // Measure the actual pipe on both sides of the predicted order.
    // A narrowband fit rejects an engine running at the old frequency.
    const center=near(steady,hz,1);
    expect(center).toBeGreaterThan(near(steady,hz*.97,1));
    expect(center).toBeGreaterThan(near(steady,hz*1.03,1));
  });
