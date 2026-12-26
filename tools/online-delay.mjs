// Run with Node 22+ from the root of the Apex source checkout. No network.
// --matrix for asymmetric clocks and stalls, --grid for mixed four-car races.
// --busy to delay input and packet handlers while each browser draws.
// --links for repeatable relay-free jitter, ordered retries and route changes.
// --aids runs both drivers' pedals through the shared tyre controller.
// Replays one fixed pair of pre-recorded, legal inputs. This tests the protocol
// and the local WASM worlds. It cannot test subjective handling or ICE success.
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const here=p=>pathToFileURL(resolve('worker',p)).href;
const {OnlineRace}=await import(here('public/js/online-race.js'));
const {DrivePerformance}=await import(here('public/js/drive-performance.js'));
const {create,pilot,club,park}=await import(here('test/online-club.js'));
const { OnlineWorld } = await import(here("public/js/online-world.js"));
const { ABS, TC } = await import(here("public/js/online-pedals.js"));
const aids = process.argv.includes("--aids");
const grid = process.argv.includes("--grid");
const matrix = process.argv.includes("--matrix");
const links = process.argv.includes("--links");
const launch = process.argv.includes("--launch");
assert.ok(!launch || !(matrix || links), "use --launch separately");
const busy = process.argv.includes("--busy");
const seed = Number(process.argv.find(a => a.startsWith("--seed="))?.slice(7) ?? 0);
assert.ok(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff);
assert.ok(!(matrix && links), "choose either --matrix or --links");
// Model an input timer delivered 1.5 ms after its deadline. A blocked
// main thread still delays both the timer and the next frame.
const frameOnly = process.argv.includes("--frame-only");
async function field() {
  const a = await create();
  return grid ? new OnlineWorld([...a.sims, ...(await create()).sims], club) : a;
}
const ref=await field(), drivers=ref.sims.slice(0, 2).map((s,i)=>pilot(club,s,1100*i)), commands=[];
while(!ref.result && ref.tick<72000){
  if (ref.tick % 10 === 0) commands.push(drivers.map((drive, i) => {
    const q = drive(ref.states[i]);
    return aids ? { ...q, flags: q.flags | ABS | TC } : q;
  }));
  ref.step(commands.at(-1));
}
assert.equal(ref.result?.reason,'Finish');
// Perform the original WebCrypto operations. Deliver completions in call
// order within each virtual instant, so host thread scheduling cannot move
// a reveal to a different side of a simulated packet interruption.
let pending = [];
const web = crypto.subtle, real = web.digest.bind(web);
web.digest = (...args) => new Promise((resolve, reject) => {
  pending.push({ task: real(...args), resolve, reject });
});
async function settle() {
  while (pending.length) {
    const batch = pending;
    pending = [];
    const done = await Promise.allSettled(batch.map(item => item.task));
    for (const [i, result] of done.entries()) {
      if (result.status === "fulfilled") batch[i].resolve(result.value);
      else batch[i].reject(result.reason);
    }
    // Let the async digest and the commitment / disclosure callbacks run.
    await Promise.resolve();
    await Promise.resolve();
  }
}
function qtile(a,p){const b=[...a].sort((x,y)=>x-y);return b.length?+b[Math.ceil(b.length*p)-1].toFixed(1):null}
// Simulate two independent rendering schedules. No peer sends a wall clock,
// and inputs always come from the reference lap. Separate time spent waiting
// to sample a control from time spent waiting to apply the verified pair.
async function run({ name, rtt, fps = 60, guest = fps, phase = 0, spike = 0,
  shift = 0, outage = 0, asym = 0, stall = 0, blocked = 1, dispatch = 0,
  jitter = 0, every = 0, retry = 0, restore = Infinity, probeExtra = 0 }) {
  const sequences = [0, 0], seeds = [14929 ^ seed, 7411 ^ seed];
  // Deterministic and independent of the commitment bytes. Vary the
  // transit of each packet without changing control deadlines or clocks.
  const vary = seat => {
    seeds[seat] = (Math.imul(1664525, seeds[seat]) + 1013904223) >>> 0;
    return (seeds[seat] / 2147483648 - 1) * jitter;
  };
  let time = 0, ready = false, bytes = 0, sent = 0;
  const origin = [0, 53421], frame = [0, 0], rate = [fps, guest];
  const wires = [[], []], worlds = await Promise.all([field(), field()]);
  const trace = worlds.map(() => new DrivePerformance());
  const onInput = trace.map(t => t.control.bind(t));
  const samples = [[], []], readings = worlds.map(() => ({
    due: 0, paused: 0, held: 0, moved: null, longest: 0, maxStep: 0,
    applied: [], observed: [], lateSample: [], reserve: [], gaps: [], steady: [],
  }));
  const racers = worlds.map((world, seat) => new OnlineRace({
    seat, event: "virtual-club", cars: grid ? 4 : 2, now: () => time + origin[seat],
    change: () => {},
    sample: (dt, deadline) => {
      const j = samples[seat].length;
      const scheduled = deadline - origin[seat];
      assert.ok(Math.abs(scheduled - (racers[seat].zero - origin[seat] + j * 25)) < 1e-6);
      samples[seat].push({ scheduled, sampled: time });
      return commands[j]?.[seat] ?? park;
    },
    send: data => {
      const wire = wires[1 - seat], start = racers[seat].zero - origin[seat], elapsed = time - start;
      let transit = rtt / 2 + (seat ? -asym : asym);
      // The first launch probe travels at base RTT. Delay only the other
      // two echoes, without modifying the negotiated clock or any race data.
      if (data[0] === "pong" && data[2] > 0) transit += probeExtra;
      if (elapsed >= 2000 && elapsed < restore) transit += shift / 2;
      if (elapsed >= 0 && (jitter || every)) {
        transit = Math.max(1, transit + vary(seat));
        if (every && ++sequences[seat] % every === 0) transit += retry;
      }
      // Optional fixed scheduling cost per commitment and disclosure. The
      // actual WebCrypto calls still run. This is an assumption, not a CPU timing.
      if (data[0] === "c" || data[0] === "d") transit += dispatch;
      // A WebCrypto completion scheduled inside a paint runs once
      // the main thread is free to dispatch the input packet.
      const input = data[0] === "c" || data[0] === "d";
      let arrival = (input ? afterPaint(seat, time) : time) + transit;
      if (elapsed >= 2000 && spike && ((elapsed - 2000) % 1000) < 25) arrival += spike;
      if (elapsed >= 5000 && elapsed < 5000 + outage) arrival = Math.max(arrival, start + 5000 + outage);
      arrival = Math.max(arrival, wire.at(-1)?.at ?? 0);
      const txt = JSON.stringify(data);
      bytes += Buffer.byteLength(txt);
      sent++;
      wire.push({ at: arrival, data: JSON.parse(txt) });
      return true;
    },
  }));
  for (const p of racers) p.open();

  // A blocked main thread can neither receive messages nor draw. Frames
  // missed during the block are dropped. Queued messages stay in order.
  function available(i, at) {
    if (!stall || i !== blocked) return at;
    const start = racers[i].zero - origin[i] + 4037;
    return at >= start && at < start + stall ? start + stall : at;
  }
  function drawAt(i) { return frame[i] * 1000 / rate[i] + (i ? phase : 0); }
  // Deterministic load from lights out. Each frame occupies 35-85% of
  // the display period, capped at 20 ms. Calendar-based so rechecking
  // an arrival never samples a new delay or consumes a network RNG draw.
  function afterPaint(i, at) {
    if (!busy || !Number.isFinite(at) || !(at >= racers[i].zero - origin[i])) return at;
    const period = 1000 / rate[i], offset = i ? phase : 0;
    const index = Math.floor((at - offset) / period + 1e-8);
    const start = offset + index * period;
    const fraction = ((Math.imul(index + seed, 1597334677) ^ (i ? 0x51234891 : 0)) >>> 0) / 4294967296;
    return Math.max(at, start + Math.min(20, period * (0.35 + fraction * 0.50)));
  }
  const handlerAt = (i, at) => afterPaint(i, available(i, at));
  function arrivalAt(i) { return handlerAt(i, wires[i][0]?.at ?? Infinity); }
  for (let watchdog = 0; watchdog < 250000; ++watchdog) {
    const draw = [available(0, drawAt(0)), available(1, drawAt(1))];
    const input = racers.map((p, i) => frameOnly ? Infinity : handlerAt(i, p.nextInputAt - origin[i] + 1.5));
    time = Math.min(draw[0], draw[1], input[0], input[1], arrivalAt(0), arrivalAt(1));
    for (let i = 0; i < 2; ++i) {
      while (arrivalAt(i) <= time + 1e-7) racers[i].receive(wires[i].shift().data);
    }
    if (!ready && racers.every(p => p.phase === "lobby")) {
      ready = true;
      racers.forEach((p, i) => p.ready(worlds[i]));
    }
    await settle();
    for (let i = 0; i < 2; ++i) {
      if (time >= input[i] - 1e-7) racers[i].collectDue();
      if (time < draw[i] - 1e-7) continue;
      do { ++frame[i]; } while (drawAt(i) <= time + 1e-7);
      const p = racers[i], w = worlds[i], r = readings[i], before = w.tick;
      p.pump();
      const due = p.phase === "live" && p.budget >= 2.5;
      while (p.step(onInput[i])) {
        if (w.tick % 10 !== 1) continue;
        const { scheduled, sampled } = samples[i][Math.floor(w.tick / 10)];
        r.applied.push(time - scheduled);
        if (scheduled >= p.zero - origin[i] + 4000) r.steady.push(time - scheduled);
        r.observed.push(time - sampled);
        r.lateSample.push(sampled - scheduled);
        r.reserve.push(p.reserve);
      }
      trace[i].submit(time + origin[i]);
      if (due) {
        ++r.due;
        if (w.tick === before) ++r.paused;
      }
      if (w.tick > before) {
        if (r.moved !== null) {
          r.longest = Math.max(r.longest, time - r.moved);
          r.gaps.push(time - r.moved);
        }
        r.moved = time;
        r.maxStep = Math.max(r.maxStep, (w.tick - before) * 2.5);
      } else if (r.moved !== null && p.phase === "live") ++r.held;
    }
    await settle();
    if (racers.some(p => p.phase === "void") || racers.every(p => p.phase === "done")) break;
  }
  const ok = racers.every(p => p.phase === "done");
  if (ok) for (const p of racers) {
    assert.deepEqual(p.result, ref.result);
    assert.equal(p.world.stamp(), ref.stamp());
  } else assert.ok(racers.some(p => p.phase === "void"));
  if (!ok) for (const r of readings) {
    if (r.moved !== null) r.longest = Math.max(r.longest, time - r.moved);
  }
  // Compare the local report against the independent clock above. In
  // this fixture a frame ends at the same virtual instant as its steps.
  for (const [i, r] of readings.entries()) {
    if (!r.observed.length) continue;
    const c = trace[i].report({ mode: grid ? "mixed" : "online" }).controls;
    assert.equal(c.totalGroups, r.observed.length);
    for (const [series, field] of [[r.observed, "sampleToPhysicsMs"], [r.observed, "sampleToSubmitMs"],
        [r.applied, "dueToPhysicsMs"], [r.lateSample, "sampleLateMs"]]) {
      const independent = series.slice(-c.groups).sort((a, b) => a - b);
      const p95 = independent[Math.ceil(independent.length * .95) - 1];
      assert.ok(Math.abs(p95 - c[field].p95) < .002, name + ": " + field);
    }
  }
  const peers = readings.map((r, i) => ({
    fps: rate[i], median: qtile(r.observed, .5), p95: qtile(r.observed, .95), max: qtile(r.observed, 1),
    scheduleP95: qtile(r.applied, .95), scheduleMax: qtile(r.applied, 1), sampleP95: qtile(r.lateSample, .95),
    reserveP95: qtile(r.reserve, .95), stallFrames: r.paused, dueFrames: r.due, stationary: r.held,
    longestGap: +r.longest.toFixed(1), maxStep: r.maxStep,
    over50: r.gaps.filter(t => t > 50 + 1e-6).length, gapP99: qtile(r.gaps, .99),
    settledP50: qtile(r.steady, .5), settledP95: qtile(r.steady, .95),
  }));
  const skew = racers[0].zero - (racers[1].zero - origin[1]);
  return { name, rtt, buffer: racers[0].delay ?? null, ...peers[0], peers,
    startSkew: Number.isFinite(skew) ? +Math.abs(skew).toFixed(2) : null,
    status: ok ? "matched" : "void", tick: worlds[0].tick, bytes, sent, reason: racers.find(p => p.error)?.error };
}

const profiles = launch ? [
  { name: "clean probes", probeExtra: 0 },
  { name: "slow probes" },
  { name: "84/78 Hz", fps: 84, guest: 78 },
  { name: "asymmetric rates", fps: 60, guest: 120 },
  { name: "slow display", guest: 30 },
  { name: "low variation", jitter: 5 },
  { name: "high variation", jitter: 22 },
  { name: "ordered retry", jitter: 6, every: 113, retry: 100 },
  { name: "worse route", jitter: 5, shift: 60 },
  { name: "later disruption", outage: 350 },
  { name: "timeout", outage: 950 },
].map(p => ({ rtt: 80, phase: 4.25, dispatch: 1.5, guest: 60, probeExtra: 25, ...p })) : links ? [
  // The RTT is a base, with independent one-way variation after launch.
  // Reliable delivery keeps later messages behind an occasional retry.
  { name: "stable", rtt: 35 },
  { name: "mild", rtt: 35, jitter: 5 },
  { name: "uneven", rtt: 35, jitter: 18 },
  { name: "slow screen", rtt: 35, jitter: 18, guest: 30 },
  { name: "uneven fast", rtt: 70, jitter: 22, fps: 120, guest: 120 },
  { name: "cross region", rtt: 160, jitter: 18, asym: 25 },
  { name: "ordered retry", rtt: 45, jitter: 6, every: 113, retry: 100 },
  { name: "short bursts", rtt: 45, jitter: 10, spike: 60 },
  { name: "increasing", rtt: 35, shift: 100, jitter: 6 },
  { name: "recovering", rtt: 135, shift: -100, jitter: 6 },
  { name: "temporary", rtt: 35, shift: 100, jitter: 6, restore: 9000 },
  { name: "brief improvement", rtt: 135, shift: -100, restore: 11000, jitter: 6 },
  { name: "borderline", rtt: 90, shift: -32, jitter: 7 },
  { name: "strong variation", rtt: 75, jitter: 32, fps: 60, guest: 120 },
  { name: "one outage", rtt: 45, outage: 350, jitter: 8 },
  { name: "long outage", rtt: 45, outage: 950, jitter: 8 },
].map(p => ({ phase: 4.25, dispatch: 1.5, guest: 60, ...p })) : matrix ? [
  ...[35, 80, 100, 150, 190, 200].map(rtt => ({ name: rtt + " ms 60/120", rtt, fps: 60, guest: 120 })),
  ...[35, 100, 150, 200].map(rtt => ({ name: rtt + " ms 120/30", rtt, fps: 120, guest: 30 })),
  { name: "100 ms 30/60", rtt: 100, fps: 30, guest: 60 },
  { name: "150 ms 60/30 host blocked 150", rtt: 150, guest: 30, blocked: 0, stall: 150 },
  { name: "150 ms 60/30 guest blocked 350", rtt: 150, guest: 30, stall: 350 },
  { name: "100 ms 60/120 guest blocked 950", rtt: 100, guest: 120, stall: 950 },
  { name: "150 ms asymmetric", rtt: 150, guest: 30, asym: 25 },
  { name: "35 ms 60/30 recurring delay", rtt: 35, guest: 30, spike: 100 },
].map(p => ({ phase: 4.25, dispatch: 1.5, ...p })) : [...[20,35,50,75,100,150,160,190,450,451].map(rtt=>({name:rtt+' steady',rtt})),
  {name:'35 RTT, 30 Hz',rtt:35,fps:30},
  {name:'35 RTT, +100 ms in a 25 ms window every second each way',rtt:35,spike:100},
  {name:'35 rising to 135 RTT at 2 seconds',rtt:35,shift:100},
  {name:'160 RTT, 105/55 split',rtt:160,asym:25},
  {name:'35 RTT, 350 ms delivery gap',rtt:35,outage:350},
  {name:'35 RTT, 950 ms delivery gap',rtt:35,outage:950}];
const results=[];
for(const p of profiles){const row=await run(p);results.push(row);console.error(row.name,row.buffer,row.p95,row.status);}
// Excessive latency must be refused while recoverable gaps still finish.
for (const [index, row] of results.entries()) {
  const refusal = profiles[index].rtt > 450 || profiles[index].outage > 700 || profiles[index].stall > 700;
  assert.equal(row.status, refusal ? "void" : "matched", row.name);
  if (launch) assert.equal(row.buffer, profiles[index].probeExtra ? 125 : 100, row.name);
}
console.log(JSON.stringify({reference:ref.result,groups:commands.length,grid,matrix,links,launch,busy,seed,aids,frameOnly,profiles,results},null,2));
