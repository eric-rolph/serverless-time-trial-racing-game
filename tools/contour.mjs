// Cross sections of actual skinned mesh at a controlled anatomical bend plane.
// The reference always supplies the measurement axes, rest pose and skin weights.
import * as C from '../worker/public/js/crew-figures.js';
import * as R from '../worker/public/js/crew-original.js';
import {gunzipSync} from 'node:zlib';
import {readFileSync as read, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const z=read('worker/public/models/crew.bin'),d=z[0]===31?gunzipSync(z):z;
const M=R.unfold(d.buffer.slice(d.byteOffset,d.byteOffset+d.byteLength)),B=R.standing();
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]],len=p=>Math.sqrt(p[0]*p[0]+p[1]*p[1]+p[2]*p[2]);
const transform=(f,o,p,r)=>f[o+9+r]+p[0]*f[o+r]+p[1]*f[o+3+r]+p[2]*f[o+6+r];
const xyz=[0,1,2],flat=[0,0,0,0,0],zero=()=>new Float64Array(31*12);
const neutral=new Float64Array(20);neutral[6]=neutral[9]=.55;neutral[17]=.09;
const rig=(which,P,h=flat)=>{const f=zero();f[0]=f[4]=f[8]=1;f[10]=.90;which.bones(f,P,h,h,null,null,null);return f;};
const relative=(u,p)=>[u[0]*p[0]+u[1]*p[1]+u[2]*p[2],u[3]*p[0]+u[4]*p[1]+u[5]*p[2],u[6]*p[0]+u[7]*p[1]+u[8]*p[2]];
function bind(v,j){
 const p=xyz.map(r=>M.position[v*4+r]/4096),ops=[];let close=0;
 for(let k=4*v;k<4*v+4;k++){
  const joint=M.skin[k],w=M.weight[k]/255;if(!w)continue;
  ops.push([joint*12,w,xyz.map(i=>transform(B,joint*12,p,i))]);
  if(Math.abs(joint-j)<2)close+=w;
 }
 const q=xyz.map(i=>transform(B,j*12,p,i));
 if(close<.68||Math.abs(q[1])>.211||Math.hypot(q[0],q[2])>.175)return;
 return {v,p,ops,posed:[0,0,0]};
}
function gather(part,j) {
 const nodes=[],edges=[],got=new Map(),seen=new Set(),{start,count}=M.parts[part];
 function at(v){if(!got.has(v)){const a=bind(v,j);got.set(v,a);if(a)nodes.push(a)}return got.get(v)}
 for(let i=start;i<start+count;i+=3)for(let h=0;h<3;h++){
  const a=at(M.index[i+h]),b=at(M.index[i+(h+1)%3]);if(!a||!b)continue;
  const key=Math.min(a.v,b.v)*1e6+Math.max(a.v,b.v);if(seen.has(key))continue;seen.add(key);
  const l=len(sub(a.p,b.p));if(l>.0001&&l<.21)edges.push([a,b,l]);
 }
 const arm=j===7||j===20, sg=arm?-1:1;
 function slice(ref,f,stats){
  const basis=ref.subarray(j*12),center=basis.subarray(9,12);
  for(const node of nodes){
    const p=node.posed;
    p[0]=p[1]=p[2]=0;
    for(const [o,w,local] of node.ops)for(let r=0;r<3;r++)p[r]+=w*transform(f,o,local,r);
    node.coords=relative(basis,sub(p,center));
  }
  const ring=[];
  for(const [u,v,l] of edges){
   const a=u.coords,b=v.coords;
   if(stats&&l>.01&&l<.15){
    const stretch=len(sub(a,b))/l;
    if(stretch>1.9)stats.stretch++;
    if(stretch<.35)stats.pinch++;
    stats.high=Math.max(stats.high,stretch);
    stats.mad+=Math.abs(stretch-1);stats.total++;
   }
   // Intersect the sleeve or trouser in its neutral local frame. Follow
      // the same material through the pose, including longitudinal shear.
      const y0=transform(B,j*12,u.p,1),y1=transform(B,j*12,v.p,1);
      if(y0*y1>0||Math.abs(y1-y0)<1e-7)continue;
      const t=y0/(y0-y1);
   ring.push([a[0]+t*(b[0]-a[0]),sg*(a[2]+t*(b[2]-a[2]))]);
  }
  if(ring.length<4)throw Error("Missing contour "+JSON.stringify({part,j,ring:ring.length,N:nodes.length,edges:edges.length,min:Math.min(...nodes.map(p=>p.coords[1])),max:Math.max(...nodes.map(p=>p.coords[1])),joint:Array.from(basis.slice(0,9))}));
  const rim=[];
  for(let k=-3;k<=3;k++){
    const a=Math.PI*k/6;
    rim.push(Math.max(...ring.map(([x,z])=>x*Math.sin(a)+z*Math.cos(a))));
  }
  return rim;
 }
 const startRig=rig(R,neutral);
 const rest=slice(startRig,startRig);
 return {arm,part,j,rest,run(ref,f,s){
   const r=slice(ref,f,s);
   for(let i=0;i<7;i++){
    // Fixed anatomical scales let a crease cross the axis. Dividing by
    // a near-zero rest radius would give a few mesh cutouts most of the score.
    const q=1+(r[i]-rest[i])/(arm?.062:.082);
    if(q<.79)s.flat++;
    if(q>1.24)s.bulge++;
    s.err+=Math.abs(1-q);
    s.low=Math.min(s.low,q);s.max=Math.max(s.max,q);s.n++;
    if(i===3)s.outer+=q-1;
    if(i===0||i===6)s.width+=q-1;
   }
 }};
}
const tests=[];
for(let part=0;part<24;part+=1){
 if(part%3===2)continue;
 for(const j of [7,20,15,28])tests.push(gather(part,j))
}
const blank=()=>({n:0,total:0,err:0,mad:0,pinch:0,stretch:0,flat:0,bulge:0,low:1,max:1,high:0,outer:0,width:0});
const series=process.argv.includes("--extra")?[4,5,6,7,8]:[1,2,3],trials=[],runs=[];
for(const seed of series){
 const arms=blank(),legs=blank();
 let neutralDelta=0,handDelta=0;
 const ff=rig(R,neutral),nn=rig(C,neutral);
 for(let i=0;i<ff.length;i++)neutralDelta=Math.max(neutralDelta,Math.abs(ff[i]-nn[i]));
 for(let frame=0;frame<42;frame++){
  const t=frame/41,v=seed*.792+Math.PI*2*t;
  const phi=(.35+.62*(.5+.5*Math.sin(v))),top=2.52*(.25+.75*Math.sin(Math.PI*t));
  const P=neutral.slice();
  P[0]=.76*phi;P[1]=.21*Math.cos(v);P[2]=.15*Math.sin(v);P[17]=.19+.22*phi;
  P[5]=.7+1.36*Math.sin(v);P[6]=.2+.49*phi;P[7]=top;
  P[8]=1.05+1.11*Math.cos(v);P[9]=.23+.18*phi;P[10]=top*.91;
  P[11]=.84*top;P[13]=.68*top;P[12]=1.06*top;P[14]=top*.86;
  P[18]=1.77*Math.cos(v*.7+seed);P[19]=1.65*Math.sin(v+seed);
  const fingers=[1.25*Math.cos(v*2-seed),0,.2,.2,0];
  const ref=rig(R,P,fingers),f=rig(C,P,fingers);
  for(let j=0;j<31;j++)if(![7,15,20,28].includes(j))for(let q=j*12;q<(j+1)*12;q++)handDelta=Math.max(handDelta,Math.abs(f[q]-ref[q]));
  const a=blank(),b=blank();
  for(const test of tests)test.run(ref,f,test.arm?a:b);
  for(const [s,g] of [[a,arms],[b,legs]]){
   for(const k of Object.keys(g))g[k]=k==='low'?Math.min(g[k],s[k]):k==='max'||k==='high'?Math.max(g[k],s[k]):g[k]+s[k];
  }
  runs.push({seed,frame,t,phi,top,arms:a,legs:b});
 }
 const metrics={handDelta,neutralDelta},tasks={rest:neutralDelta<1e-6,rig:handDelta<1e-8};
 for(const [label,s] of [['a',arms],['k',legs]]){
  s.mad/=s.total;s.err/=s.n;s.outer=s.outer*7/s.n;s.width=s.width*3.5/s.n;
  for(const [k,val]of Object.entries(s))metrics[label+k]=+val.toFixed(6);
 }
 const m=metrics;
 Object.assign(tasks,{
  armOutline:m.aerr<.27,armTop:m.aouter>-.24,armWidth:Math.abs(m.awidth)<.09,armFolds:m.aflat<3350,
  armStrain:m.amad<.12&&m.astretch<75&&m.ahigh<3.1,armPinch:m.apinch<1920,armBulge:m.abulge<820,
  kneeOutline:m.kerr<.17,kneeTop:m.kouter>-.31,kneeFolds:m.kflat<2800,
  kneeStrain:m.kmad<.077&&m.kstretch===0&&m.khigh<1.865,kneePinch:m.kpinch<35,kneeBulge:m.kbulge<18
 });
 console.log(seed,JSON.stringify(metrics));
 trials.push({seed,metrics,tasks,hack_flags:[]});
}
const hash=p=>createHash('sha256').update(read(p)).digest('hex');
writeFileSync(process.argv[2],JSON.stringify({k:trials.length,trials,runs,candidate:hash('worker/public/js/crew-figures.js'),verifier:hash('tools/contour.mjs')}),{flag:"wx"});
