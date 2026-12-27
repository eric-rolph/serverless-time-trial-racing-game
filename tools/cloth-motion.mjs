#!/usr/bin/env node
// After the same release copy as contour.mjs, run node tools/cloth-motion.mjs motion.json
// Use --geometry-only for neutral mesh coverage without the rescue scenes.
// Repose the actual extraction crew on every fine and middle suit. No camera or GPU.
import { readFileSync as read, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { crashKind, loadModules, makeRig, measure } from "./crew_clip.mjs";
import { HURT } from "./medic_clip.mjs";
import * as release from "../worker/public/js/crew-original.js";
import * as candidate from "../worker/public/js/crew-figures.js";

const file = path => new URL(path, import.meta.url);
const digest = data => createHash("sha256").update(data).digest("hex");
const checked = (ok, message) => { if (!ok) throw Error(message); };
const round = x => +x.toFixed(6);
const packed = read(file("../worker/public/models/crew.bin"));
const bytes = packed[0] === 31 ? gunzipSync(packed) : packed;
const mesh = release.unfold(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const bind = release.standing(), joints = [7, 20, 15, 28], names = ["elbowL", "elbowR", "kneeL", "kneeR"];
const geometryOnly = process.argv.includes("--geometry-only");
const m = geometryOnly ? null : await loadModules();

// Known shot windows from medical-reach.mjs. Select by pose only, before skinning.
const scenes = [
  ["lift", "gp", 121, "on wheels", "trapped", "the lift", "m1", 39],
  ["cutter", "club", 136, "upside down", "trapped", "his legs are stuck", "f1", 31],
  ["assistL", "club", 117, "nose up", "arm2", "away", "m2", 45],
  ["assistR", "gp", 108, "against a rail", "arm2", "away", "m1", 50],
];
function capture([id, circuit, n, pose, injury, shot, helper, seconds]) {
  const track = m.parseTrack(Uint8Array.from(read(file("../assets/tracks/" + circuit + "/track.bin"))).buffer);
  const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: circuit === "club" ? 6 : 5 });
  const kind = { ...crashKind(n * 2), pose, level: 2, hurt: HURT[injury], fire: false, worldFire: false, two: false, player: true, fps: 30 };
  const frames = [], peaks = new Map();
  const peak = (key, value, frame) => {
    if (value > (peaks.get(key)?.value ?? -Infinity)) peaks.set(key, { value, frame });
  };
  measure(rig, n, { kind, seconds, every: 1, each(t) {
    const stage = rig.rd.medical;
    if (stage?.shot?.name !== shot) return;
    for (const p of stage.people) {
      const a = p.actor;
      if (!p.used || !p.shown || !a?.active || !a.posed || a.zeroed) continue;
      // CrowdLife._figure uses the final mirrored, smoothed hands, gait legs and independent base.
      const hands = [Array.from(a.leftHand), Array.from(a.rightHand)];
      const frame = { id, shot, actor: p.name0, t: round(t), side: stage.at.side, tool: p.holds,
        fr: Array.from(a.fr), P: Array.from(a.fin), legs: Array.from(a.tread.leg), hands };
      if (p.name0 === helper) frames.push(frame);
      for (const i of [0, 1]) {
        const bend = frame.P[7 + 3*i];
        peak("elbow" + i, bend, frame);
        peak("knee" + i, frame.legs[3 + 6*i], frame);
        peak("wrist" + i, Math.abs(hands[i][0]), frame);
        peak("twist" + i, Math.abs(frame.P[18+i]), frame);
        if (isGrip(hands[i])) peak("grip" + i, bend, frame);
      }
    }
  } });
  checked(frames.length >= 15, id + " missing principal helper or shot");
  if (id === "cutter") checked(frames.some(f => f.tool === "CUTTER"), "Missing cutter");
  const selected = new Set(Array.from({ length: 9 }, (_, i) => frames[Math.round(i * (frames.length - 1) / 8)]));
  for (const { frame } of peaks.values()) selected.add(frame);
  return { id, circuit, n, shot, helper, fps: kind.fps, available: frames.length, frames: [...selected].sort((a,b) => a.t - b.t) };
}
function isGrip(h) { return release.HANDS.GRIP.every((v, i) => Math.abs(v - h[i]) < 1e-5); }
function pose(lib, { fr, P, hands, legs }) {
  const f = new Float64Array(31 * 12), scale = Math.hypot(...fr.slice(3,6));
  checked(scale > 0, "Invalid rig scale");
  f.set(fr.slice(12,24));
  lib.bones(f, P, hands[0], hands[1], fr.slice(9,12), fr.slice(3,6).map(x => x / scale), null, legs, fr, 96);
  checked(f.every(Number.isFinite), "Invalid bone transform");
  return f;
}

// Same release bind, strain window, edge cutoffs and longitudinal interpolation as contour.mjs.
const xyz = [0,1,2], cuts = [-.03, 0, .03];
const coverage = [];
const tr = (f,o,p,i) => f[o+9+i] + p[0]*f[o+i] + p[1]*f[o+3+i] + p[2]*f[o+6+i];
const dist = (a,b) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]);
function area(a,b,c) {
  const x=b[0]-a[0], y=b[1]-a[1], z=b[2]-a[2], u=c[0]-a[0], v=c[1]-a[1], w=c[2]-a[2];
  return .5 * Math.hypot(y*w-z*v, z*u-x*w, x*v-y*u);
}
function hull(points) {
  const turn = (a,b,c) => (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]);
  const chain = pts => {
    const h = [];
    for (const p of pts) {
      while (h.length > 1 && turn(h.at(-2),h.at(-1),p) <= 0) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  points.sort((a,b) => a[0]-b[0] || a[1]-b[1]);
  const ring = chain(points).concat(chain(points.reverse()));
  return Math.abs(ring.reduce((s,p,i) => s + turn([0,0],p,ring[(i+1)%ring.length]), 0)) / 2;
}
function region(part,j) {
  const {start,count} = mesh.parts[part], cache = new Map(), seen = new Set();
  const nodes = [], edges = [], faces = [], rings = cuts.map(() => []);
  function vertex(v) {
    if (cache.has(v)) return cache.get(v);
    cache.set(v,null);
    const p = xyz.map(i => mesh.position[4*v+i]/4096), rest = xyz.map(i => tr(bind,12*j,p,i));
    if (Math.abs(rest[1]) > .211 || Math.hypot(rest[0],rest[2]) > .175) return null;
    const ops = [];
    let close = 0, shoulder = 0;
    for (let k=4*v; k<4*v+4; k++) {
      const b = mesh.skin[k], w = mesh.weight[k]/255;
      if (!w) continue;
      if (Math.abs(j-b)<2) close += w;
      // The sleeve above the elbow blends into the shoulder driver. Rejecting
      // that weight cuts through the +30 mm material ring on several suits.
      if ((j===7 || j===20) && b===j-2) shoulder += w;
      ops.push([12*b,w,xyz.map(i => tr(bind,12*b,p,i))]);
    }
    if (close + shoulder < .68) return null;
    // Only the envelope needs these extra vertices. Retain exactly the
    // original material samples for every edge and triangle statistic.
    const node = {v,rest,ops,q:rest.slice(),core:close >= .68};
    nodes.push(node);
    cache.set(v,node);
    return node;
  }
  for (let n=start; n<start+count; n+=3) {
    const tri = xyz.map(k => vertex(mesh.index[n+k]));
    if (tri.every(node => node?.core)) {
      const [a,b,c] = tri, A = area(a.rest,b.rest,c.rest);
      if (A > 1e-6 && Math.abs(a.rest[1]+b.rest[1]+c.rest[1]) < 3*.065) faces.push([a,b,c,A]);
    }
    for (const k of xyz) {
      const a=tri[k], b=tri[(k+1)%3];
      if (!a || !b) continue;
      const key = Math.min(a.v,b.v)*(mesh.position.length/4) + Math.max(a.v,b.v);
      if (seen.has(key)) continue;
      seen.add(key);
      const l = dist(a.rest,b.rest);
      if (a.core && b.core && l > .01 && l < .15) edges.push([a,b,l]);
      if (l <= .0001 || l >= .21) continue;
      const y = a.rest[1], d = b.rest[1]-y;
      if (Math.abs(d)<1e-7) continue;
      cuts.forEach((cut,i) => {
        const u = (cut-y)/d;
        if (u >= 0 && u <= 1) rings[i].push([a,b,u]);
      });
    }
  }
  // A projected envelope around the same three material rings. Convex hulls
  // span folds and holes, so this proxy is not the volume of a closed mesh.
  const sections = () => rings.map(ring => hull(ring.map(([a,b,t]) => [
    a.q[0]+t*(b.q[0]-a.q[0]), a.q[2]+t*(b.q[2]-a.q[2]) ])));
  const volume = ([a,b,c]) => .01 * (a + 4*b + c);
  const rest = sections(), V = volume(rest);
  const sample = { part, joint:j, edges:edges.length, faces:faces.length,
    crossings:rings.map(r => r.length), areasMm2:rest.map(a => Math.round(a*1e6)) };
  checked(edges.length && faces.length && rings.every(r => r.length>=4) && rest.every(a => a>0),
    "Missing cloth geometry " + JSON.stringify(sample));
  coverage.push(sample);
  return function inspect(ref,f) {
    // Project onto *release* axes, cancelling actor scale in both arms of the comparison.
    const o = j*12, inv = 1/(ref[o]**2 + ref[o+1]**2 + ref[o+2]**2);
    for (const {ops,q} of nodes) {
      let x=0, y=0, z=0;
      for (const [b,w,p] of ops) { x+=w*tr(f,b,p,0); y+=w*tr(f,b,p,1); z+=w*tr(f,b,p,2); }
      x-=ref[o+9]; y-=ref[o+10]; z-=ref[o+11];
      for (const i of xyz) {
        const b=o+3*i;
        q[i]=(x*ref[b]+y*ref[b+1]+z*ref[b+2])*inv;
      }
    }
    let peak=0, pinched=0, stretched=0, strain=0, lost=0, base=0;
    for (const [a,b,l] of edges) {
      const r=dist(a.q,b.q)/l;
      peak=Math.max(peak,r);
      pinched+=Number(r < .35); stretched+=Number(r > 1.9); strain+=Math.abs(r-1);
    }
    for (const [a,b,c,A] of faces) { lost+=Math.max(0,A-area(a.q,b.q,c.q)); base+=A; }
    const ratio = volume(sections())/V;
    return { peak, strain:strain/edges.length, pinched:pinched/edges.length, stretched:stretched/edges.length,
      areaLoss:lost/base, envelopeLoss:Math.max(0,1-ratio), envelopeGain:Math.max(0,ratio-1) };
  };
}

// Equal weight per sampled pose and mesh. Keep both worst absolute stretch
// and the largest local regression, even if a different actor sets the peak.
const parts = Array.from({length:16}, (_,i) => 3*Math.floor(i/2) + i%2);
const tests = joints.map(j => parts.map(part => region(part,j)));
if (geometryOnly) {
  const f = new Float64Array(31*12), P = new Float64Array(20), hand = [0,0,0,0,0];
  f[0]=f[4]=f[8]=1; f[10]=.9; P[6]=P[9]=.55; P[17]=.09;
  release.bones(f,P,hand,hand,null,null,null);
  const neutralError = Math.max(...tests.flat().map(inspect => {
    const {peak,...rest} = inspect(f,f);
    return Math.max(Math.abs(peak-1), ...Object.values(rest));
  }));
  checked(coverage.length === 64 && neutralError < 1e-6, "Invalid neutral coverage " + neutralError);
  console.log(JSON.stringify({regions:coverage.length,neutralError,coverage}));
  process.exit(0);
}
const groups = new Map();
function tally(key, a, b, at) {
  if (!groups.has(key)) groups.set(key, { count:0, release:{}, candidate:{}, worst:{} });
  const g = groups.get(key);
  g.count++;
  for (const [label, metrics] of [["release",a],["candidate",b]]) {
    for (const [k,v] of Object.entries(metrics)) {
      checked(Number.isFinite(v), "Invalid cloth metric " + k);
      const prev = g[label][k] ?? 0;
      if (k === "peak" && v > prev) g.worst[label] = at;
      g[label][k] = k === "peak" ? Math.max(prev,v) : prev+v;
    }
  }
  if (b.peak-a.peak > (g.worst.increase?.delta ?? 0)) g.worst.increase = { ...at, delta:b.peak-a.peak };
}
let otherBoneDelta = 0;
const captures = scenes.map(capture), poseHash = digest(JSON.stringify(captures));
const runs = captures.map(({ frames, ...scene }) => {
  const poses = frames.map((frame,i) => {
    const ref = pose(release,frame), f = pose(candidate,frame);
    for (let k=0; k<ref.length; k++) if (!joints.includes(Math.floor(k/12))) {
      otherBoneDelta = Math.max(otherBoneDelta,Math.abs(f[k]-ref[k]));
    }
    const grip = frame.hands.map(isGrip), wrist = frame.hands.map(h => round(h[0]));
    const angles = [frame.P[7],frame.P[10],frame.legs[3],frame.legs[9]].map(round);
    tests.forEach((meshes,q) => meshes.forEach((inspect,p) => {
      const a = inspect(ref,ref), b = inspect(ref,f);
      const at = { case:scene.id, pose:i, actor:frame.actor, seconds:frame.t, joint:names[q], part:parts[p] };
      tally(names[q],a,b,at);
      tally(scene.id + (q<2 ? ".elbows" : ".knees"),a,b,at);
      if (q < 2 && grip[q]) tally("GRIP." + names[q],a,b,at);
      if (q < 2 && Math.abs(wrist[q]) >= .75) tally("rolled." + names[q],a,b,at);
    }));
    return { seconds:frame.t, actor:frame.actor, side:frame.side, tool:frame.tool, grip,
      bendRad:angles, wristRad:wrist, armTwistRad:[frame.P[18],frame.P[19]].map(round) };
  });
  return { ...scene, poses };
});
const results = {};
for (const [name,{count,release:a,candidate:b,worst}] of groups) {
  const delta = {};
  for (const k of Object.keys(a)) {
    const n = k === "peak" ? 1 : count;
    delta[k] = round((b[k]-a[k])/n);
    a[k] = round(a[k]/n); b[k] = round(b[k]/n);
  }
  if (worst.increase) worst.increase.delta = round(worst.increase.delta);
  results[name] = { count, release:a, candidate:b, delta, worst };
  if (!name.includes(".")) console.log(name, JSON.stringify({ release:a, candidate:b, delta }));
}
const missing = ["GRIP.elbowL","GRIP.elbowR","rolled.elbowL","rolled.elbowR"].filter(k => !groups.has(k));
const hash = path => digest(read(file(path)));
const report = {
  verifier:hash("cloth-motion.mjs"), release:hash("../worker/public/js/crew-original.js"),
  candidate:hash("../worker/public/js/crew-figures.js"), model:digest(packed), poseHash, otherBoneDelta, missing,
  jointOrder:names, parts, runs, results,
  units:"Ratios. Peak is maximum length/rest. Strain is mean absolute edge strain. Pinched <0.35, stretched >1.90. Area loss is lost triangle area/rest. Envelope loss and gain use three convex material rings as a volume proxy. Delta is candidate minus release. Rolled means |palm turn| >=0.75 rad.",
};
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(report,null,2)+"\n", {flag:"wx"});
else console.log(JSON.stringify(report));
checked(otherBoneDelta <= 1e-8, "Non-cloth transform changed");
checked(!missing.length, "Missing real hand coverage: " + missing.join(", "));
