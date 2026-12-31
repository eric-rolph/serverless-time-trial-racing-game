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
    s.tick += i;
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
  const probe = {mode, trace, dry:true, ratios:lap.ratios, redline:parked ? 7500 : lap.redline};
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
