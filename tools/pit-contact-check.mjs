// Read the actual bone texture and independently project every indexed lower-body
// vertex. node tools/pit-contact-check.mjs --json check.json [--observe]
import assert from "node:assert/strict";
import {readFileSync, writeFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import * as THREE from "../worker/public/vendor/three.module.js";
import {PitFigures,standingFrames,unfold} from "../worker/public/js/pit-figures.js";
import {crewContacts} from "../worker/public/js/pit-contact.js";
import {garage} from "./pit-transitions.mjs";

const path=new URL("../worker/public/models/pit.bin",import.meta.url);
const kit=unfold(Uint8Array.from(gunzipSync(readFileSync(path))).buffer);
const {position,skin,weight,index,parts}=kit,figures=new PitFigures({THREE});
figures.ready=true;
if(!process.argv.includes("--original")) figures._kit={contacts:crewContacts(kit)};
const ids=parts.slice(0,6).map(({start,count})=>{
  const vertices=[...new Set(index.subarray(start,start+count))];
  return vertices.map(i=>{
    const a=4*i,x=position[a]/4096,y=position[a+1]/4096,z=position[a+2]/4096;
    return {i,a,x,y,z,leg:x<0?1:0,shoe:y<.175,patch:y<.006};
  }).filter(p=>p.y<.615);
});
const samples = new Float64Array(position.length);
const edges = parts.slice(0,6).map(({start,count})=>{
  const list=[];
  for(let n=start;n<start+count;n+=3) for(let k=0;k<3;k++){
    const a=index[n+k]*4,b=index[n+(k+1)%3]*4;
    if(Math.max(position[a+1],position[b+1])<.615*4096) list.push(a,b);
  }
  return Uint32Array.from(list);
});
const look={suit:[0,0,0],hat:[0,0,0],trim:[0,0,0]};
const stride=figures.boneTex.image.width*4,bind=standingFrames();
const hand=22*12;
const palm=[0,1,2].map(k=>bind[hand+9+k]+.03*bind[hand+k]-.078*bind[hand+3+k]);
const point=(d,slot,x,y,z)=>[0,4,8].map(c=>{
  const j=slot+c;
  return d[j]*x+d[j+1]*y+d[j+2]*z+d[j+3];
});
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const stages=["fine","middle","distant"];
const observe=process.argv.includes("--observe");
const quick=process.argv.includes("--quick");
const rows=[];
function replay(hz,side,hurry,seed,spare){
  const crewRows=[],last=[],tools=[];
  let group;
  garage({hz,side,hurry,seed,spare,onFrame(crew,n,time){
    if(!n){
      group=crew;
      assert(crew.dress(figures,look));
      for(let k=0;k<4;k++){
        const kind=crew.kinds[k*3];
        const levels=stages.map(detail=>({corner:k,kind,hz,side,hurry,seed,spare,detail,frames:0,plants:0}));
        rows.push(...levels);crewRows.push(levels);
        last.push(new Float64Array(position.length/2).fill(NaN));
      }
    }
    const dx=1.345,dy=-.132,dz=2.275;
    crew.draw(figures,dx,dz,dy);
    const d=figures.data;
    for(let k=0;k<4;k++){
      const b=crew.people[k*3],row=crew.rows[k*3]*stride,level=crewRows[k];
      const handle=point(d,crew.rows[crew.people.length+k]*stride,-.022,-.115,-.205);
      const moving=tools[k]&&distance(handle,tools[k])*hz>.05;
      const gap=1000*distance(handle,point(d,row+hand,...palm));
      tools[k]=handle;
      const anchors=last[k];
      for(let step=0;step<level.length;step++){
        const stat=level[step];
        stat.frames++;
        const peak=(name,v,i)=>{if(v>(stat[name]??-Infinity)){stat[name]=v;stat[name+"At"]=[n,time,i]}};
        if(moving) peak("movingGapMm",gap,k);
        let sole0=Infinity,sole1=Infinity;
        for(const p of ids[stat.kind*3+step]){
          const {a,x,y,z,i,leg}=p;
          let X=0,Y=0,Z=0;
          for(let j=a;j<a+4;j++) if(weight[j]){
            const o=row+12*skin[j],s=weight[j]/255;
            X+=s*(d[o]*x+d[o+1]*y+d[o+2]*z+d[o+3]);
            Y+=s*(d[o+4]*x+d[o+5]*y+d[o+6]*z+d[o+7]);
            if(p.patch) Z+=s*(d[o+8]*x+d[o+9]*y+d[o+10]*z+d[o+11]);
          }
          const at=(X-dx)*crew.side;
          // Independently reconstruct the 5.8 m slab in ambience.js, not the
          // eased height the hips follow as the mechanic enters the building.
          const rear=Math.min(1,Math.max(0,(at-4.9)/1.45));
          const back=Math.min(1,Math.max(0,(at-6.35)/1.45));
          const slab=at>=2 ? .036+crew.room.base+rear*.024+back*.016:0;
          const world=1000*(Y-dy-slab);
          samples[a]=at; samples[a+1]=Y-dy;
          if(p.shoe){
            peak("bootWorldMm",-world,i);
            if(leg) sole1=Math.min(sole1,world);
            else sole0=Math.min(sole0,world);
            if(p.patch){
              const foot=b.feet[leg],flat=foot.t===1&&foot.heel<.001;
              if(flat&&Number.isFinite(anchors[i*2]))
                peak("driftMm",1000*Math.hypot(X-anchors[i*2],Z-anchors[i*2+1]),i);
              else {
                anchors[i*2]=flat?X:NaN;
                anchors[i*2+1]=Z;
              }
            }
          }else {peak("padWorldMm",-world,i)}
        }
        // The minimum can be inside a face edge where it meets the slab,
        // even if all of its vertices are above their local surface.
        const links=edges[stat.kind*3+step];
        if(Math.abs(b.at[0]*side-2)<1.5)for(let j=0;j<links.length;j+=2){
          const u=links[j],v=links[j+1],x1=samples[u]-2,x2=samples[v]-2;
          if((x1<0)===(x2<0))continue;
          const t=x1/(x1-x2);
          const h=1000*(samples[u+1]+(samples[v+1]-samples[u+1])*t-.036-crew.room.base);
          if(position[u+1]<.175*4096&&position[v+1]<.175*4096){
            peak("bootWorldMm",-h,u/4);
            if(position[u]<0)sole1=Math.min(sole1,h);
            else sole0=Math.min(sole0,h);
          }else peak("padWorldMm",-h,u/4);
        }
        for(let leg=0;leg<2;leg++) if(b.feet[leg].t===1){
          stat.plants++;
          peak("floatWorldMm",leg?sole1:sole0,leg);
        }
      }
    }
  }});
  group.undress(figures);
}
try{
  if(quick) replay(60,1,false,1,true);
  else for(const side of [1,-1]) for(const hurry of [false,true])
    for(const [hz,seed,spare] of [[24,1,true],[60,1,true],[25,.25,false],[75,.375,true],[100,3.75,false]])
      replay(hz,side,hurry,seed,spare);
}finally{figures.dispose()}
const summary=stages.map(detail=>{
  const list=rows.filter(r=>r.detail===detail);
  const out={detail,operators:list.length,frames:list.reduce((n,r)=>n+r.frames,0),plants:list.reduce((n,r)=>n+r.plants,0)};
  for(const name of ["movingGapMm","driftMm","bootWorldMm","padWorldMm","floatWorldMm"]) {
    out[name]=Math.max(...list.map(r=>r[name]));
  }
  console.log(JSON.stringify(out));return out;
});
const at=process.argv.indexOf("--json");
if(at>=0) writeFileSync(process.argv[at+1],JSON.stringify({summary,rows},null,2)+"\n");
if(!observe)for(const r of rows){
  assert(r.movingGapMm<4.1&&r.plants>r.frames&&r.bootWorldMm<.01&&r.padWorldMm<.01&&r.floatWorldMm<.01&&r.driftMm<.15,JSON.stringify(r));
}
