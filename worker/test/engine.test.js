import { describe, it, expect, vi } from "vitest";
import { FrameBudget, GpuTimer } from "../public/js/frame-budget.js";
import { LapInputs, buildLapLog } from "../public/js/lap.js";
import { quantize } from "../public/js/input.js";
import { ReplayTape } from "../public/js/replay.js";
import { Sim } from "../public/js/sim.js";

describe("adaptive GPU budget", () => {
  it("responds to sustained load, recovers slowly, and respects fixed scale", () => {
    const b = new FrameBudget(120);
    for (const v of [Infinity,undefined,-1,0,NaN,501,12,5,4,4,4,4]) b.sample(v);
    expect(b.scale).toBe(1);
    for (let i=0; i<11; ++i) b.sample(11);
    expect(b.scale).toBe(.92);
    for (let i=0; i<500; ++i) b.sample(12);
    expect(b.scale).toBe(.6);
    for (let i=0; i<23; ++i) b.sample(4);
    expect(b.scale).toBe(.6);
    for (let i=0; i<280; ++i) b.sample(4);
    expect(b.scale).toBe(1);
    b.reset(0);
    for (let i=0; i<80; ++i) b.sample(30);
    expect(b.scale).toBe(1);
  });

  it("bounds outstanding measurements and never waits for results", () => {
    const gl = {
      getExtension:()=>({TIME_ELAPSED_EXT:1,GPU_DISJOINT_EXT:2}),
      getParameter:vi.fn(()=>false),
      QUERY_RESULT_AVAILABLE:3,QUERY_RESULT:4,
      getQueryParameter:vi.fn(()=>false),createQuery:vi.fn(()=>({})),deleteQuery:vi.fn(),
      beginQuery:vi.fn(),endQuery:vi.fn(),
    };
    const timer = new GpuTimer(gl);
    for (let i=0; i<20; ++i) { timer.begin(); timer.end(); }
    expect(gl.createQuery).toHaveBeenCalledTimes(4);
    expect(timer.poll()).toBeNull();
    expect(gl.getQueryParameter).toHaveBeenCalledTimes(1);
    gl.getQueryParameter.mockImplementation((_,which)=>which===3 ? true : 2750000);
    expect(timer.poll()).toBe(2.75);
    timer.begin(); timer.end();
    expect(gl.createQuery).toHaveBeenCalledTimes(4);
    gl.getParameter.mockReturnValue(true);
    expect(timer.poll()).toBeNull();
    expect(gl.deleteQuery).toHaveBeenCalledTimes(4);
    expect(timer.pending).toHaveLength(0);
  });
});

describe("400 Hz input and snapshot storage", () => {
  it("packs five minutes with identical LAPLOG bytes and immutable finished laps", () => {
    const track = Uint8Array.of(1,2,3,4), packed = new LapInputs(120000);
    const commands = [], out = {};
    for(let i=0;i<120000;i++) {
      const raw = {steer:(i%201-100)/100, throttle:i%127/126, brake:i%75/74,
        shiftUp:i%311===0, shiftDown:i%193===0, handbrake:i%19===0};
      commands.push(quantize(raw));
      packed.push(quantize(raw,out));
    }
    const expected = buildLapLog(track,commands,42n,120000);
    const result = buildLapLog(track,packed,42n,120000);
    expect(packed.bytes.byteLength).toBe(960000);
    packed.clear();
    packed.push({steer:1,throttle:0,brake:65535,flags:0});
    expect(Buffer.compare(result,expected)).toBe(0);
    expect(buildLapLog(track,packed,45n,1).byteLength).toBe(40);
  });

  it("invalidates the state view on WASM memory growth or a new state pointer", () => {
    const memory = new WebAssembly.Memory({initial:1});
    let ptr = 0;
    const sim = new Sim({memory,sim_state_ptr:()=>ptr});
    sim.state();
    const view = sim._view;
    sim.state();
    expect(sim._view).toBe(view);
    memory.grow(1);
    sim.state();
    expect(sim._view.buffer).toBe(memory.buffer);
    ptr=256;
    sim.state();
    expect(sim._view.byteOffset).toBe(256);
  });

  it("reuses transferred replay buffers with independent playback cursors", () => {
    const a = new ReplayTape(17,new DataView(new ArrayBuffer(17*8)));
    const b = new ReplayTape(a.lapTicks,a.ticks,a.data);
    expect(b.data).toBe(a.data);
    a.seek(11); b.advance(0);
    expect(b.time).toBe(0);
    expect(()=>new ReplayTape(17,a.ticks,new ArrayBuffer(400))).toThrow(/snapshot/);
  });
});
