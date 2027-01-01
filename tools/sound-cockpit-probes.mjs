// Small audible controls for sound-audition.mjs --laps. Run from the
// repository root with a dry practice launch trace and a lap control trace.
// Only one steady-speed frame of controls is held. No reference audio enters.
import assert from "node:assert/strict";
import {readFile, writeFile, mkdir} from "node:fs/promises";
import {join} from "node:path";

const [out, launchPath, lapPath] = process.argv.slice(2);
assert(lapPath, "Expected output folder, launch-trace.json and a lap.trace.json");
const load = async path => JSON.parse(await readFile(path, "utf8"));
const launch = await load(launchPath), lap = await load(lapPath);
const idle = launch[32];
assert(idle.state.speed < .5 && idle.gas === 0 && idle.rpm < 1500);
const error = row => Math.abs(row.state.speed - 60);
const moving = lap.trace.reduce((a,b) => error(a) <= error(b) ? a : b);
assert(error(moving) < 1 && !moving.hits.length, "Provide a clean dry run through 216 km/h");
assert(lap.dry && lap.ratios.length === 9);
const zone = (t,start) => Math.min(1, Math.max(0, 3*Math.min(t-start, start+2.5-t)));
await mkdir(out, {recursive:true});
for (const mode of ["pedals", "walls", "wake"]) {
  const parked = mode === "pedals";
  const trace = Array.from({length:600}, (_,i) => {
    const f = structuredClone(parked ? idle : moving), s = f.state;
    // Game ticks at 400 Hz. A wheel snapshot from another tick is
    // intentionally ignored by the mixer, even in an offline render.
    s.tick += Math.round(i*400/60);
    if (f.rotors) f.rotors.tick = s.tick;
    const t = i/60;
    if (parked) {
      const age = i - (i >= 180 ? 180 : 60);
      f.gas = age >= 0 && age < 12 ? .24 : 0;
      f.rpm = 900 + 1150*Math.min(1,Math.max(0,age/12))*Math.exp(-Math.max(0,age-12)/10);
    } else {
      const dz = s.speed*t;
      s.pos[2] += dz;
      for (const w of s.wheels) w.pos[2] += dz;
      const left = zone(t,1.8), right = zone(t,6.1);
      if (mode === "walls") f.wallProx = {left,right};
      else {
        f.draftLevel = left + right;
        f.draftPan = t < 5 ? -1 : 1;
      }
    }
    return f;
  });
  if (parked) assert.equal(trace.filter(f => f.gas > 0).length,24);
  const probe = {mode, trace, lookForward:true, dry:true, ratios:lap.ratios, redline:parked ? 7500 : lap.redline};
  await writeFile(join(out,mode+".trace.json"),JSON.stringify(probe));
}

// Send the same inputs past an open verge, a single concrete wall,
// a covered section and an open exit. No camera or engine changes.
const first = moving.state.pos[2];
const center = Array.from({length:200},(_,i)=>[0,0,first-80+4*i]);
const track = {center,tangent:center.map(()=>[0,0,1]),up:center.map(()=>[0,1,0]),
  width:center.map(()=>10),S:center.length};
const wall = (x,z,length) => ({pos:[x,1.5,first+z],half:[.3,1.5,length/2],kind:2,material:2,yaw:0});
const colliders = [wall(7,225,270),wall(-9,375,240)];
const roofs = Array.from({length:10},(_,i)=>({x:0,z:first+265+10*i}));
const gallery = await load(join(out,"walls.trace.json"));
gallery.mode = "gallery";
gallery.surroundings = {track,colliders,roofs};
for (const row of gallery.trace) {
  const z = row.state.pos[2]-first;
  const near = (a,b) => Math.max(0,Math.min(1,(z-a)/18,(b-z)/18));
  row.wallProx = {left:near(90,360),right:near(255,495),overhead:near(260,360)};
}
await writeFile(join(out,"gallery.trace.json"),JSON.stringify(gallery));

// Identical inputs at three positions reveal changes in early
// reflections. Countdowns and pit asphalt also exercise the live gates.
const pedals = await load(join(out,"pedals.trace.json"));
const parked = async (name, source, location) => {
  const probe = {...source};
  if (location) {
    delete probe.lookForward;
    probe.location = location;
    if (location === "grid") probe.countdown = true;
    else probe.pitAsphalt = true;
  }
  await writeFile(join(out,name+".trace.json"),JSON.stringify(probe));
};
const quiet = structuredClone(pedals);
quiet.mode = "idle";
for (const row of quiet.trace) { row.gas = 0; row.rpm = 900; }
await parked("idle",quiet);
await parked("grididle",quiet,"grid");
await parked("boxidle",quiet,"box");
await parked("gridtaps",pedals,"grid");
await parked("boxpedals",pedals,"box");

// A short tap followed by a second before the engine settles, then a
// longer pull and smaller corrections. Frame, duration, gas, rise, decay.
const taps = [
  [60,9,.22,900,11], [91,12,.21,1100,12], [159,25,.34,1510,15],
  [260,6,.1,300,8], [300,47,.56,3300,16], [400,13,.17,730,13], [428,16,.37,1640,16]
];
const busy = structuredClone(quiet);
busy.mode = "pit";
for (const [frame,row] of busy.trace.entries()) {
  for (const [start,length,gas,rise,decay] of taps) {
    const age = frame-start;
    if (age<0) continue;
    if (age<length) row.gas = gas;
    row.rpm += rise*Math.min(1,age/length)*Math.exp(-Math.max(0,age-length)/decay);
  }
}
await parked("pit",busy);
await parked("boxpit",busy,"box");

// Hold beside the opening wall with the roof still ahead of the car.
const apron = structuredClone(pedals);
apron.mode = "apron";
apron.surroundings = structuredClone(gallery.surroundings);
const shift = apron.trace[0].state.pos[2]-185-first;
for (const xyz of apron.surroundings.track.center) xyz[2] += shift;
for (const body of apron.surroundings.colliders) body.pos[2] += shift;
for (const roof of apron.surroundings.roofs) roof.z += shift;
for (const row of apron.trace) row.wallProx = {left:1, right:0, overhead:0};
await parked("apron",apron);

// A controlled top-end pull, held load and coast. The production car
// still supplies its own ratios, speed, pedal, limiter and shift point.
const stretch = await load(join(out,"walls.trace.json"));
stretch.mode = "stretch";
stretch.redline = 13500;
let dz = 0;
for (const [i,row] of stretch.trace.entries()) {
  const t = i/60, s = row.state;
  delete row.wallProx;
  row.gas = t<6 ? 1 : 0;
  row.rpm = 9600 + 3400*Math.min(1,t/4) - 850*Math.max(0,t-6);
  const scale = row.rpm/moving.rpm;
  s.linVel[2] = s.speed = moving.state.speed*scale;
  s.pos[2] = first+dz;
  for (const [k,w] of s.wheels.entries()) {
    w.pos[2] = moving.state.wheels[k].pos[2]+dz;
    if (row.rotors?.omega) row.rotors.omega[k] *= scale;
  }
  dz += s.speed/60;
}
await writeFile(join(out,"stretch.trace.json"),JSON.stringify(stretch));

// Optional local OpenF1 car_data exports for driver 63. Retain the
// Monaco peak with its actual brake/throttle overlap. Melbourne uses
// 12–22 s of the pole lap. Preserve gear changes as sampled. No
// generated shifts, onboard audio, geometry or tire telemetry.
const windows = [
  ["monaco26",11295,"2026-06-06T15:06:31.106Z",process.argv[5]],
  ["melbourne26",11230,"2026-03-07T06:17:55.028Z",process.argv[6]]
];
for(const [mode,session,from,file] of windows) {
  if (!file) continue;
  const data = await load(file);
  const start = Date.parse(from);
  const rows = data.filter(r => r.driver_number === 63 && r.session_key === session)
    .map(r=>({...r,t:(Date.parse(r.date)-start)/1000})).sort((a,b)=>a.t-b.t);
  assert(rows.length>1);
  const probe = await load(join(out,"walls.trace.json"));
  probe.mode = mode;
  probe.redline = 13500;
  for (let gear=1;gear<=8;gear++) {
    const rates = rows.filter(r=>r.n_gear===gear && r.throttle>=85 && r.speed>30 && !r.brake)
      .map(r=>r.rpm/r.speed).sort((a,b)=>a-b);
    if (rates.length>3) probe.ratios[gear] = rates[rates.length>>1]*Math.PI*2*.33*3.6/60;
  }
  let z=0, k=0;
  for (const [i,row] of probe.trace.entries()) {
    const t=i/60, s=row.state;
    while (rows[k+1].t<t) k++;
    const a=rows[k], b=rows[k+1];
    assert(a.t<=t && t<=b.t && b.t-a.t<.65);
    const mix=(t-a.t)/(b.t-a.t);
    const value=key=>a[key]+mix*(b[key]-a[key]);
    delete row.wallProx;
    row.gas=Math.min(1,value("throttle")/100);
    row.brake=value("brake")/100;
    row.gear=(mix<.5?a:b).n_gear;
    row.rpm=value("rpm");
    s.linVel[2]=s.speed=value("speed")/3.6;
    s.pos[2]=first+z;
    for (const [corner,w] of s.wheels.entries()) w.pos[2]=moving.state.wheels[corner].pos[2]+z;
    s.tick=row.rotors.tick=moving.state.tick+Math.round(400*t);
    row.rotors.pressure=row.brake;
    row.rotors.omega.fill(s.speed/.33);
    z+=s.speed/60;
  }
  if(session===11295) assert.equal(probe.trace[240].rpm,13098);
  await writeFile(join(out,mode+".trace.json"),JSON.stringify(probe));
}
