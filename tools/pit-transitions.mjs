// Replay the actual garage call and recall without starting a race.
// node tools/pit-transitions.mjs --json transitions.json
// Compare the same program on an earlier source with --observe.
import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {pathToFileURL} from "node:url";
import {PitCrew} from "../worker/public/js/pit-crew.js";
import {BODY,unfold} from "../worker/public/js/pit-figures.js";
const path=new URL("../worker/public/models/pit.bin",import.meta.url);
const kit=unfold(Uint8Array.from(gunzipSync(readFileSync(path))).buffer);
const gun=kit.parts[12];
const gunVertices=[...new Set(kit.index.subarray(gun.start,gun.start+gun.count))];
const point=(f,j,x=0,y=0,z=0)=>[0,1,2].map(k=>{
  const n=j*12+k;
  return f[n+9]+f[n]*x+f[n+3]*y+f[n+6]*z;
});
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const start=()=>({near:false,x:0,z:-400,y:.3,yaw:0,v:0,lift:0,coming:false,serving:false,
  released:false,unseen:false,home:true,prog:0,corner:[0,0,0,0],wheels:Array.from({length:4},()=>[0,0,0])});
function gunFloor(f) {
  let y=Infinity;
  for(const j of gunVertices) {
    const k=j*4;
    y=Math.min(y,f[10]+(kit.position[k]*f[1]+kit.position[k+1]*f[4]+kit.position[k+2]*f[7])/4096);
  }
  return y;
}

export function garage({side=1,hz=60,hurry=false,seed=1,spare=true,recall=14,again=Infinity,end=28,record=-1,onFrame}={}) {
  const crew=new PitCrew(seed,side,spare),car=start(),poses=[];
  crew.room.open=true;
  const stats=Array.from({length:4},(_,corner)=>({
    corner,side,hz,hurry,seed,spare,recall,again:Number.isFinite(again)?again:null,looseFrames:0,movingFrames:0,steps:0,contacts:0,flight:0,groundSlideMm:0
  }));
  const previous=[];
  for(let i=0;i<end*hz;i++) {
    const t=i/hz;
    car.home=t<.5||(t>=recall&&t<again);
    car.hurry=hurry&&!car.home;
    crew.update(1/hz,car);
    onFrame?.(crew,i,t);
    for(const [k,r] of stats.entries()) {
      const b=crew.people[k*3], f=b.f, q=crew.corners[k], route=crew.room.ways[k*3];
      const low=(key,x)=>{if(x<(r[key]??Infinity)) {r[key]=x;if(typeof x==="number"&&x!==t)r[key+"At"]=t}};
      const high=(key,x)=>{if(x>(r[key]??-Infinity)) {r[key]=x;r[key+"At"]=t}};
      const palm=point(f,22,.03,-.078),grip=point(q.gun,0,-.022,-.115,-.205),gap=distance(palm,grip);
      if(route.there&&!car.home) low("arrival",t);
      if(gap<.01&&!car.home) low("touch",t);
      if(q.gun[10]>.067&&!car.home) low("lift",t);
      if(t>=recall&&q.gun[10]<.067) low("down",t);
      if(t>=recall&&route.s===0) low("return",t);
      if(i+1>=end*hz) {r.held=!!q.taken;r.finalGapMm=gap*1000;r.parked=route.s===0;}
      if(k===record) poses.push({t,kind:crew.kinds[k*3],bones:Array.from(f),gun:Array.from(q.gun),gap,home:car.home,there:route.there,held:q.taken});
      const before=previous[k];
      const now={palm,grip,bones:f.slice(),feet:b.feet.map(a=>[a.x,a.y,a.z,a.t,a.yaw,a.heel])};
      previous[k]=now;
      if(!before) continue;
      const speed=distance(grip,before.grip)*hz;
      if(speed>.05) {
        r.movingFrames++;
        if(gap>.02) r.looseFrames++;
        high("movingGapMm",gap*1000);
        high("gunSpeed",speed);
      }
      if(speed>.001||i===1) low("gunFloorMm",1000*gunFloor(q.gun));
      high("handSpeed",distance(palm,before.palm)*hz);
      const air=now.feet.every(a=>a[3]<1);
      if(air) r.flight++;
      let support=Infinity;
      for(let leg=0;leg<2;leg++) {
        const a=now.feet[leg],o=before.feet[leg];
        if(a[3]===1&&o[3]===1) high("groundSlideMm",1000*Math.hypot(a[0]-o[0],a[2]-o[2]));
        if(a[3]===1&&o[3]<1) r.contacts++;
        if(a[3]<1&&o[3]===1) r.steps++;
        high("yawRate",Math.abs(Math.atan2(Math.sin(a[4]-o[4]),Math.cos(a[4]-o[4])))*hz);
        high("heelRate",Math.abs(a[5]-o[5])*hz);
        const j=16+leg*13;
        low("kneeMm",1000*(f[12*j+10]-b.floor));
        // Undo the bind angle and use heel, ball and toe on the solved ankle.
        const n=12*(j+1),roll=(leg?-1:1)*BODY.LEG_OUT;
        const up=Math.sin(roll)*f[n+1]+Math.cos(roll)*f[n+4],ahead=f[n+7];
        const sole=f[n+10]-b.floor+Math.min(-.09*up-.07*ahead,-.09*up+.11*ahead,-.072*up+.172*ahead);
        low("soleMm",1000*sole);
        support=Math.min(support,sole);
        if(a[3]===1) high("plantHeightMm",1000*sole);
        // Moving the ankle during a heel pivot is necessary. With a flat, planted
        // sole, the resulting ankle transform must remain fixed over that foot.
        if(a[3]===1&&o[3]===1&&a[5]<.001&&o[5]<.001)
          high("flatSlideMm",1000*Math.hypot(f[n+9]-before.bones[n+9],f[n+11]-before.bones[n+11]));
        const legLength=distance(point(f,j-2),point(f,j+1));
        low("legReachMm",1000*legLength);
        for(const index of [j,j+1]) {
          const label=index===j?"knee":"ankle";
          const v=[0,1,2].map(c=>hz*(f[12*index+9+c]-before.bones[12*index+9+c]));
          now[index]=v;
          high(label+"Speed",Math.hypot(...v));
          if(before[index]) high(label+"Accel",distance(v,before[index])*hz);
        }
      }
      if(!air) high("supportMm",1000*support);
      if(!route.there&&Math.abs(route.v)>1&&route.s>1&&route.s<route.len-1) low("walkHipMm",1000*f[10]);
    }
  }
  return {stats,poses};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url) {
  const get=key=>process.argv.includes(key)?process.argv[process.argv.indexOf(key)+1]:null;
  const rows=[];
  const hzList=process.argv.includes("--quick")?[30,60]:[24,30,36,48,60,72,90,120];
  const reserve=process.argv.includes("--reserve"), interrupted=process.argv.includes("--interrupted");
  const scenarios=[];
  for(const side of [1,-1]) {
    if(interrupted) {
      // Reverse before contact, during lift, during set-down, after release and on the way home.
      for(const [recall,again] of [[1,1.5],[5.92,6.03],[6.2,6.44],[6.48,6.54],[6.62,6.8],[7.2,7.4],
        [7.52,7.9],[7.8,8.42],[8.2,8.91],[8.2,9.3],[8.2,9.1],[11.1,11.5]])
        scenarios.push({side,recall,again,end:18});
    } else for(const hurry of [false,true]) {
      if(reserve) for(const [hz,seed,spare] of [[25,.25,false],[50,2.625,false],[75,.375,true],[100,3.75,false]])
        scenarios.push({side,hurry,hz,seed,spare});
      else for(const hz of hzList) scenarios.push({side,hz,hurry});
    }
  }
  for(const scenario of scenarios) rows.push(...garage(scenario).stats);
  const extrema={};
  for(const key of ["looseFrames","movingGapMm","gunSpeed","handSpeed","kneeSpeed","ankleSpeed","kneeAccel","ankleAccel","yawRate","heelRate","groundSlideMm","flatSlideMm","plantHeightMm","supportMm","return"])
    extrema[key]=Math.max(...rows.map(r=>r[key]??0));
  for(const key of ["gunFloorMm","kneeMm","legReachMm","walkHipMm","soleMm"]) extrema[key]=Math.min(...rows.map(r=>r[key]));
  const summary={reserve,interrupted,cases:rows.length,detached:rows.filter(r=>r.looseFrames).length,extrema};
  console.log(JSON.stringify(summary));
  if(get("--json")) writeFileSync(get("--json"),JSON.stringify({summary,rows},null,2)+"\n");
  if(!process.argv.includes("--observe")) {
    for(const r of rows) {
      const report=JSON.stringify(r);
      if(interrupted) assert(r.held&&!r.parked&&r.finalGapMm<5,report);
      else assert(r.touch<r.lift&&r.lift<14&&r.down<r.return&&r.return<28&&!r.held&&r.parked,report);
      assert(r.looseFrames===0&&r.movingFrames>=r.hz*(interrupted ? .3 : .65)&&r.movingGapMm<=5,report);
      assert(r.gunFloorMm>=-.01&&r.groundSlideMm<.01&&r.kneeMm>=74.99,report);
      assert(r.soleMm>=-.01&&r.supportMm<.01&&r.flatSlideMm<=.1,report);
      assert(r.yawRate<=10.001&&r.heelRate<=9.001,report);
      assert(r.legReachMm>230&&r.kneeSpeed<10.5&&r.ankleSpeed<9,report);
    }
  }
}
