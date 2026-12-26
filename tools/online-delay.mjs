// Run with Node 22+ from the root of the Apex source checkout. No network.
// Replays one fixed pair of pre-recorded, legal inputs. This tests the protocol
// and the local WASM worlds. It cannot test subjective handling or ICE success.
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const here=p=>pathToFileURL(resolve('worker',p)).href;
const {OnlineRace}=await import(here('public/js/online-race.js'));
const {create,pilot,club,park}=await import(here('test/online-club.js'));
const ref=await create(), drivers=ref.sims.map((s,i)=>pilot(club,s,1100*i)), commands=[];
while(!ref.result && ref.tick<72000){
  if(ref.tick%10===0) commands.push(drivers.map((d,i)=>d(ref.states[i])));
  ref.step(commands.at(-1));
}
assert.equal(ref.result?.reason,'Finish');
// Wait for real WebCrypto work to finish between virtual instants, without
// charging machine-dependent CPU scheduling to the simulated network.
let pending=[];
const web=crypto.subtle, real=web.digest.bind(web);
web.digest=(...args)=>{ const task=real(...args); pending.push(task); return task; };
async function settle(){
  while(pending.length) { const tasks=pending;pending=[]; await Promise.all(tasks);await Promise.resolve(); }
}
function qtile(a,p){const b=[...a].sort((x,y)=>x-y);return b.length?+b[Math.ceil(b.length*p)-1].toFixed(1):null}
async function run({name,rtt,fps=60,spike=0,shift=0,outage=0,asym=0}) {
  let time=0, grid=false, bytes=0, sent=0, paused=0, due=0, prevTick=0, lastMoved=-1, longest=0;
  const wires=[[],[]], worlds=await Promise.all([create(),create()]), take=[0,0], firstApplied=[], samples=[];
  const racers=worlds.map((world,i)=>new OnlineRace({
    seat:i,event:'virtual-club',now:()=>time,
    change:()=>{},
    sample:()=>{const j=take[i]++;if(!i)samples[j]=time;return commands[j]?.[i]??park;},
    send:data=>{
      const wire=wires[1-i], elapsed=time-racers[i].zero;
      let transit=rtt/2+(i?-asym:asym);
      if(elapsed>=2000) transit+=shift/2;
      let arrival=time+transit;
      if(elapsed>=2000&&spike&&((elapsed-2000)%1000)<25) arrival+=spike;
      if(elapsed>=5000 && elapsed<5000+outage) arrival=Math.max(arrival,racers[i].zero+5000+outage);
      arrival=Math.max(arrival,wire.at(-1)?.at??0);
      const txt=JSON.stringify(data); bytes+=Buffer.byteLength(txt);sent++;
      wire.push({at:arrival,data:JSON.parse(txt)});return true;
    }
  }));
  for(const p of racers)p.open();
  let frame=0;
  for(let watchdog=0;watchdog<250000;++watchdog){
    const draw=frame*1000/fps;
    time=Math.min(draw,wires[0][0]?.at??Infinity,wires[1][0]?.at??Infinity);
    for(let i=0;i<2;++i)while(wires[i][0]?.at<=time+1e-7)racers[i].receive(wires[i].shift().data);
    if(!grid&&racers.every(p=>p.phase==='lobby')){grid=true;racers.forEach((p,i)=>p.ready(worlds[i]));}
    await settle();
    if(time>=draw-1e-7){
      frame++;
      for(let i=0;i<2;++i){
        const p=racers[i],w=worlds[i];
        p.pump();
        const shouldMove=p.phase==='live'&&p.budget>=2.5;
        while(p.step())if(!i&&w.tick%10===1)firstApplied.push(time-samples[Math.floor(w.tick/10)]);
        if(!i&&shouldMove){
          due++;
          if(w.tick===prevTick)paused++;
          else{ if(lastMoved>=0)longest=Math.max(longest,time-lastMoved);lastMoved=time; }
          prevTick=w.tick;
        }
      }
      await settle();
    }
    if(racers.some(p=>p.phase==='void')||racers.every(p=>p.phase==='done'))break;
  }
  const ok=racers.every(p=>p.phase==='done');
  if(ok) for(const p of racers){assert.deepEqual(p.result,ref.result);assert.equal(p.world.stamp(),ref.stamp());}
  else assert.ok(racers.some(p=>p.phase==='void'));
  return {name,rtt,fps,buffer:racers[0].delay??null,median:qtile(firstApplied,.50),p95:qtile(firstApplied,.95),max:qtile(firstApplied,1),stallFrames:paused,dueFrames:due,longestGap:+longest.toFixed(1),startSkew:racers[0].zero==null?null:+Math.abs(racers[0].zero-racers[1].zero).toFixed(2),status:ok?'matched':'void',tick:worlds[0].tick,bytes,sent,reason:racers.find(p=>p.error)?.error};
}
const profiles=[...[20,35,50,75,100,150,160,190,450,451].map(rtt=>({name:rtt+' steady',rtt})),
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
  const refusal = profiles[index].rtt > 450 || profiles[index].outage > 700;
  assert.equal(row.status, refusal ? "void" : "matched", row.name);
}
console.log(JSON.stringify({reference:ref.result,groups:commands.length,results},null,2));
