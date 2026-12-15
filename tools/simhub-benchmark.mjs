// Offline motion estimates from the driver's own SimHub timed lap exports.
// node tools/simhub-benchmark.mjs <iRacing.tm.gz> <iRacing.shtl> <LMU.tm.gz>
// The .shtl must match the iRacing lap. Only aggregate statistics are printed.
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";

const args = process.argv.slice(2);
if (args.length !== 3) throw Error("Supply iRacing .tm.gz, matching .shtl, and LMU .tm.gz");
const read = path => JSON.parse(gunzipSync(readFileSync(path), {maxOutputLength:32*1024*1024}));
const quantile = (a,q) => [...a].sort((x,y)=>x-y)[Math.round(q*(a.length-1))];
const round = x => Number(x.toFixed(4));
function seconds(key) {
  const [h,m,s] = key.split(":").map(Number);
  return 3600*h+60*m+s;
}

function summarize(lap, circuitLength) {
  const relative = Boolean(lap.HasRelativeCarCoordinates);
  if (relative !== (circuitLength !== null) || (relative && !(circuitLength>0)))
    throw Error("Expected relative iRacing progress with circuit length and LMU XYZ coordinates");
  if (lap.IsDiscarded || lap.IsReplay || lap.HasPitStop) throw Error("Use a complete driving lap without stops");
  const samples = lap.CarCoordinates;
  const position = samples.map(s=>s.Value);
  const t = samples.map(s=>seconds(s.Key));
  const d = [0], intervals = [];
  for (let i=1;i<t.length;i++) {
    const dt=t[i]-t[i-1];
    if (!(dt>0 && dt<1)) throw Error("Missing or discontinuous timestamps");
    intervals.push(dt);
    // Normalized iRacing progress wraps at the timing line. LMU progress
    // repeats between updates, so use distance between 3D positions there.
    let delta;
    if (relative) {
      const diff = samples[i].p - samples[i-1].p;
      delta = (diff < -.5 ? diff+1 : diff)*circuitLength;
    } else {
      const a = position[i], b = position[i-1];
      delta = Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
    }
    if (!(delta>=0 && delta/dt<150)) throw Error("Invalid positions, reversal or discontinuity");
    d.push(d[i-1]+delta);
  }
  const duration = t.at(-1)-t[0];
  if (!(duration>10 && Math.abs(duration-seconds(lap.LapTime))<2)) throw Error("Incomplete lap");
  const x = position.map(p=>p[0]), z = position.map(p=>p[2]);
  function interpolate(a,time) {
    let lo=0,hi=t.length-1;
    while (hi>lo+1) {
      const m=(lo+hi)>>1;
      if (t[m]>time) hi=m;
      else lo=m;
    }
    return a[lo]+(time-t[lo])*(a[hi]-a[lo])/(t[hi]-t[lo]);
  }
  // Resample uniformly in time so compressed points at high speed do not
  // dominate. Speed is estimated over 800 ms to reduce timing jitter.
  const v=[],vx=[],vz=[],longG=[],latG=[];
  for (let i=0; i*.05 < duration-.8-1e-9; i++) {
    const start=t[0]+i*.05;
    const speed=a=>(interpolate(a,start+.8)-interpolate(a,start))/.8;
    v.push(speed(d));
    if (!relative) {
      vx.push(speed(x));
      vz.push(speed(z));
    }
  }
  for (let i=20;i<v.length;i++) {
    longG.push((v[i]-v[i-20])/9.81);
    if (relative) continue;
    // Project the 1 s velocity change onto a horizontal normal at mid-interval.
    const xMid=vx[i-10], zMid=vz[i-10], mag=Math.hypot(xMid,zMid);
    if (mag>0) latG.push(Math.abs((vx[i]-vx[i-20])*zMid-(vz[i]-vz[i-20])*xMid)/mag/9.81);
  }
  // Keep a single speed trend (allow 0.1 m/s jitter per sample). These include cornering
  // and changes in grade. They are not controlled flat-road brake tests.
  function crossings(from,to) {
    const sign=Math.sign(to-from), a=from/3.6, b=to/3.6;
    let first;
    const durations=[];
    for (let i=1;i<v.length;i++) {
      const crosses=s=>sign*(v[i-1]-s)<0 && sign*(v[i]-s)>=0;
      const time=s=>.05*(i-1+(s-v[i-1])/(v[i]-v[i-1]));
      if (sign*(v[i]-v[i-1])<-.10) first=undefined;
      if (crosses(a)) first=time(a);
      if (first!==undefined && crosses(b)) {
        if (time(b)-first<=8) durations.push(round(time(b)-first));
        first=undefined;
      }
    }
    return durations;
  }
  const peak = v.reduce((a,b)=>Math.max(a,b))*3.6;
  if (!(Math.abs(peak-lap.MaxSpeed)<.05*lap.MaxSpeed)) throw Error("Check circuit length and records against reported max speed");
  return {
    samples:t.length, medianIntervalMs:round(quantile(intervals,.5)*1000),
    lapSeconds:seconds(lap.LapTime), reportedMaxKmh:lap.MaxSpeed,
    estimatedMaxKmh:round(peak), longitudinalP05G:round(quantile(longG,.05)),
    longitudinalP95G:round(quantile(longG,.95)),
    absHorizontalLateralP95G:relative?null:round(quantile(latG,.95)),
    rise100to160Seconds:crossings(100,160), fall200to100Seconds:crossings(200,100),
  };
}
const iRacing=summarize(read(args[0]),read(args[1]).ReportedTrackLength);
const LMU=summarize(read(args[2]),null);
console.log(JSON.stringify({iRacing,LMU}, null, 2));
