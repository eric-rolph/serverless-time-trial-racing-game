#!/usr/bin/env node
// Track actual joint positions during the self-exit, independent of the
// requested keyframes. A level car faces +Z with the seat at y=0.236.
import { writeFileSync } from "node:fs";
import { DriverScene, _test } from "../worker/public/js/driver-scene.js";
import { AT, BONES } from "../worker/public/js/driver-figure.js";

const { HALO } = _test;
const dist = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
function bar(x,y,z) {
  x = Math.abs(x);
  let best = Infinity;
  for (let i = 1; i < HALO.length; i++) {
    const [z0,x0,y0] = HALO[i-1], [z1,x1,y1] = HALO[i];
    const a = x1-x0, b = y1-y0, c = z1-z0;
    const t = Math.max(0, Math.min(1, ((x-x0)*a+(y-y0)*b+(z-z0)*c)/(a*a+b*b+c*c)));
    best = Math.min(best, Math.hypot(x-x0-a*t, y-y0-b*t, z-z0-c*t));
  }
  return best - 0.028;
}
function gap(a,b,r) {
  let min = Infinity;
  for (let i=0; i<=10; i++) {
    const t=i/10;
    min=Math.min(min,bar(a[0]*(1-t)+b[0]*t,a[1]*(1-t)+b[1]*t-0.3,a[2]*(1-t)+b[2]*t)-r);
  }
  return min;
}
const track = { S:60, center: [], tangent:[], up:[], width:[], props:[] };
for(let i=0; i<60; i++) { track.center.push([-7.5,0,-150+i*5]); track.tangent.push([0,0,1]); track.up.push([0,1,0]); track.width.push(12); }
const point = a => [a[0],a[1]-0.3,a[2]].map(x=>+x.toFixed(5));
export function probeExit(seed, fps, fire, bare=false) {
  const road = seed % 2 ? track : { ...track, center: track.center.map(([x,y,z]) => [-x,y,z]) };
  const D = new DriverScene({ track: road, layout:{worldColliders:[]}, ambience:{userData:{sampleGroundHeight:()=>0}}, seed:5 });
  D.begin(0, { pos: {x:0,y:0.3,z:0}, quat: {x:0,y:0,z:0,w:1}, severity:0.4, seed, fire, condition: "ok", partFlags: bare ? 48 : 0 });
  const a=D.actors[0], m=a.m, B=m.body, dt=1/fps;
  const frames=[], landing=[], E={seed,fps,fire,side:a.side,bare,frames,landing};
  let k=0;
  while (++k<=fps*35) {
    D.update(dt,null,null);
    const step=a.log.at(-1)?.step;
    if (step==="on the ground" && !E.ground) E.ground=k*dt;
    if (E.ground && k*dt > E.ground + .61) break;
    const jump = ["ready to jump","jump","on the ground"].includes(step);
    if (!jump && !["hands on the halo","stands on the seat","over the halo","on the side of the car"].includes(step)) continue;
    const f={step,t:k*dt,hips:point(B.pelvis),head:point(B.pos[BONES.head]),legs:[]};
    for (let i=0;i<2;i++) {
      const l=B.limbs[i], e=m.feet[i], h=m.hands[i];
      const j={hip:point(l.hip),knee:point(l.kneeAt),ankle:point(l.ankle),toe:point(B.pos[l.b.toe]),sole:point(l.sole),
        planted:e.done && e.f===AT.CAR, lift:l.legShort, wrist:point(l.wrist),grip:h.done && h.f===AT.CAR, miss:l.short,
        shoulder:point(l.shoulder),elbow:point(l.elbow),curl:l.curl,
        thigh:gap(l.hip,l.kneeAt,0.075),shin:gap(l.kneeAt,l.ankle,0.054),
        boot:gap(l.ankle,B.pos[l.b.toe],0.049), forearm:gap(l.elbow,l.wrist,0.047)};
      f.legs.push(j);
    }
    (jump ? landing : frames).push(f);
  }
  E.side=a.side; E.bare=a.bare;
  return E;
}
/** Separate the airborne motion from the supported climb. Measure both arms
 * relative to the travelling shoulder and each shoe relative to the ground. */
export function landingReport({landing, side, fps}) {
  const crouch = landing.filter(f=>f.step==="ready to jump");
  const jump = landing.filter(f=>f.step==="jump");
  const down = landing.filter(f=>f.step==="on the ground");
  if (!crouch.length || !jump.length || !down.length) throw Error("Incomplete landing");
  const reach = limb => side * (limb.wrist[0] - limb.shoulder[0]);
  const lowest = Math.min(...down.map(f=>f.hips[1]));
  const speed = read => Math.max(...landing.slice(1).map((f,i)=>dist(read(f),read(landing[i]))*fps));
  const each = [0,1].map(i=>{
    const curl = jump.map(f=>f.legs[i].curl);
    return {
      back: Math.max(...crouch.slice(-Math.ceil(.18*fps)).map(f=>-reach(f.legs[i]))),
      lead: Math.max(...jump.slice(0,Math.ceil(.71*jump.length)).map(f=>reach(f.legs[i]))),
      elbow: Math.min(...jump.map(f=>f.legs[i].shoulder[1]-f.legs[i].elbow[1])),
      open: Math.max(...curl) - Math.min(...curl),
      slide: Math.max(...down.map(f=>dist(f.legs[i].sole,down[0].legs[i].sole))),
      ground: Math.max(...down.map(f=>Math.abs(f.legs[i].sole[1]+.3))),
      wrist: speed(f=>f.legs[i].wrist),
    };
  });
  return {
    each, head: speed(f=>f.head), air: jump.length/fps,
    height: Math.max(...jump.map(f=>Math.abs(f.legs[0].wrist[1]-f.legs[1].wrist[1]))),
    stagger: Math.max(...jump.map(f=>Math.abs(f.legs[0].sole[1]-f.legs[1].sole[1]))),
    step: Math.abs(down[0].legs[0].sole[0]-down[0].legs[1].sole[0]),
    load: jump[0].hips[1] - Math.min(...crouch.map(f=>f.hips[1])),
    dip: down[0].hips[1]-lowest, recover: down.at(-1).hips[1]-lowest,
  };
}

export function report(E) {
 const F=E.frames.filter(f=>["stands on the seat","over the halo"].includes(f.step));
 const pairs=F.slice(1).map((f,i)=>[f,F[i]]);
 const stats={};
 for(const part of ["hips","head","ankle","knee","wrist","elbow"]) {
   const v=pairs.flatMap(([a,b])=>a[part]?[dist(a[part],b[part])*E.fps]:[0,1].map(i=>dist(a.legs[i][part],b.legs[i][part])*E.fps));
   stats[part]=+Math.max(...v).toFixed(2);
 }
 const L = F.flatMap(f=>f.legs);
 const max = (list, k) => +Math.max(0,...list.map(l=>l[k])).toFixed(3);
 stats.lift=max(L.filter(l=>l.planted),"lift");
 stats.miss=max(L.filter(l=>l.grip),"miss");
 stats.swing=+Math.max(...F.map(f=>f.hips[2])).toFixed(3);
 stats.unsupported=+(F.filter(f=>!f.legs.some(l=>l.planted && l.lift<.02 || l.grip && l.miss<.035)).length/E.fps).toFixed(3);
 for(const k of ["thigh","shin","boot","forearm"]) stats[k]=+Math.min(0,...L.map(l=>l[k])).toFixed(3);
 return {seed:E.seed,fps:E.fps,fire:E.fire,side:E.side,bare:E.bare,ground:E.ground, ...stats};
}
if(process.argv[1]?.endsWith("driver-exit.mjs")) {
 const cases = [30,48,60].flatMap(fps=>[false,true].flatMap(fire=>[1,2,3,4,5,6].map(seed=>probeExit(seed,fps,fire,seed>=5))));
 console.table(cases.filter(E=>E.fps===60).map(report));
 if(process.argv[2]) writeFileSync(process.argv[2],JSON.stringify(cases),{ flag: 'wx' });
}
