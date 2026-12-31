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
