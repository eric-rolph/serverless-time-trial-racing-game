// Do people walk like people? Whole rescues without a picture, looked at frame by frame:
//   node tools/gait_check.mjs --runs 60 --tracks gp,club [--root other/copy] [--json out.json] [--verbose]
// For every member of the crews: how far a foot slides while it carries, how far soles are from the ground, joints beyond what a body can do,
// how long somebody does nothing, stays on one spot, and whether neighbours do the same at the same moment.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crashKind, loadModules, makeRig, measure } from "./crew_clip.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), LOOSE = [0, 0, 0, 0, 0];
const SB = 0, SR = 1, SY = 2, HP = 3, HY = 4, RP = 16;
const POINTS = [[0, -0.097, -0.055], [0, -0.097, 0.03], [0, -0.097, 0.115], [0, -0.0825, 0.19]]; // heel, middle, ball, toe cap below the ankle
const AT_WORK = 3, IDLE = [-1, 0, 3, 14];               // phase and tasks of rescue.js: none, waiting, looking, out of the way
export const LIMITS = Object.freeze({ slide: 0.03, float: 0.02, still: 12, spot: 20 });

/** Both soles of somebody as they are drawn: x, y, z of the four points of each. */
export function soles(F, a, out, f = (soles.f ??= new Float64Array(F.NB ?? 31 * 12)), up = [0, 1, 0], ground = [0, 0, 0]) {
  for (let k = 0; k < 12; k++) f[k] = a.fr[12 + k];
  const s = Math.hypot(a.fr[3], a.fr[4], a.fr[5]) || 1; for (let k = 0; k < 3; k++) { up[k] = a.fr[3 + k] / s; ground[k] = a.fr[9 + k]; }
  if (a.tread) F.bones(f, a.fin, LOOSE, LOOSE, ground, up, null, a.tread.leg, a.fr, 96); else F.bones(f, a.fin, LOOSE, LOOSE, ground, up, null);
  for (let i = 0; i < 2; i++) { const o = (17 + i * 13) * 12, t = a.tread ? (i ? 1 : -1) * 0.09 * a.tread.leg[31 + i] : 0; for (let k = 0; k < 4; k++) { const q = POINTS[k], p = [-Math.sin(t) * q[1], Math.cos(t) * q[1], q[2]]; for (let c = 0; c < 3; c++) out[i * 12 + k * 3 + c] = f[o + c] * p[0] + f[o + 3 + c] * p[1] + f[o + 6 + c] * p[2] + f[o + 9 + c]; } }
  return out;
}

/** Follows the feet of one person. `ground(x, z)`; `step({ slide, time, dist })` when a foot has left the ground again. */
export class Feet {
  constructor() { this.was = new Float64Array(24); this.now = new Float64Array(24); this.on = [null, null]; this.fresh = true; this.high = 0; this.low = 0; }
  look(F, a, ground, dt, step, near = 0.010) {
    const N = soles(F, a, this.now), P = this.was; let least = 9; this.low = 9; this.speed = NaN;
    for (let i = 0; i < 2; i++) {
      let h0 = 9, k0 = 0, h1 = 9;
      for (let k = 0; k < 4; k++) { const o = i * 12 + k * 3, h = N[o + 1] - ground(N[o], N[o + 2]); if (h < h1) h1 = h; if (!this.fresh) { const q = P[o + 1] - ground(P[o], P[o + 2]); if (q < h0) { h0 = q; k0 = k; } } }
      const o = i * 12 + k0 * 3, touch = !this.fresh && h0 < near && N[o + 1] - ground(N[o], N[o + 2]) < near;
      if (touch) { const d = Math.hypot(N[o] - P[o], N[o + 2] - P[o + 2]); const e = (this.on[i] ??= { slide: 0, time: 0, x: a.x, z: a.z, most: 0 }); e.slide += d; e.time += dt; if (d / dt > e.most) { e.most = d / dt; if (this.debug) { const G = a.tread; e.info = G && [i, "v" + G.v.toFixed(2), "w" + G.w.toFixed(1), "P" + G.P[i].toFixed(2), "U" + G.U[i].toFixed(2), "age" + G.AGE[i].toFixed(2), "ph" + G._phase(i).toFixed(2), "s" + G.leg[31 + i].toFixed(2), "k" + G.leg[i * 6 + 3].toFixed(2), "a" + G.leg[i * 6 + 4].toFixed(2), "h" + G.high.toFixed(2), "miss" + G.miss, G.going ? "go" : "", "x" + (((G.X[i] - G.x) * Math.cos(G.yaw) - (G.Z[i] - G.z) * Math.sin(G.yaw))).toFixed(2), "z" + (((G.X[i] - G.x) * Math.sin(G.yaw) + (G.Z[i] - G.z) * Math.cos(G.yaw))).toFixed(2), "cm/s" + (e.most * 100).toFixed(0)].join(" "); } } if (h1 < least) this.speed = d / dt; }
      else if (this.on[i]) { const e = this.on[i]; e.dist = Math.hypot(a.x - e.x, a.z - e.z); step?.(e, i); this.on[i] = null; }
      if (h1 < least) least = h1; if (h1 < this.low) this.low = h1;
      this[i ? "right" : "left"] = h1;
    }
    this.high = least; this.fresh = false; const t = this.was; this.was = this.now; this.now = t;
  }
}

/** What a neck, a back, hips and knees can do (radians). @returns [name, how far beyond] of the worst, or null */
export function beyond(P) {
  let worst = null, most = 0.02; const t = (name, x, lo, hi) => { const d = Math.max(lo - x, x - hi); if (d > most) { most = d; worst = [name, d]; } };
  if (Math.abs(P[RP]) < 0.3) { t("back forwards", P[SB], -0.42, 1.60); }
  t("back sideways", P[SR], -0.55, 0.55); t("back turned", P[SY], -0.95, 0.95);
  t("neck back and forth", P[HP], -0.92, 0.85); t("neck turned", P[HY], -1.32, 1.32);
  if (Math.hypot(P[HY] / 1.40, P[HP] / (P[HP] < 0 ? 0.95 : 0.88)) > 1.06) t("neck both ways", Math.hypot(P[HY] / 1.40, P[HP] / (P[HP] < 0 ? 0.95 : 0.88)), 0, 1.06);
  for (const o of [5, 8]) { t("arm raised", P[o], -0.95, 3.15); t("arm spread", P[o + 1], -0.85, 2.4); t("elbow", P[o + 2], -0.02, 2.62); }
  t("arm twisted", P[18], -1.7, 1.9); t("arm twisted", P[19], -1.7, 1.9);
  for (const o of [11, 13]) { t("hip", P[o], -0.75, 2.45); t("knee", P[o + 1], -0.02, 2.75); }
  return worst;
}

const quantile = (l, q) => { if (!l.length) return 0; const s = Float64Array.from(l).sort(); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

/** One crash on rig R, watched. Collects into `sum`. */
export function watch(R, n, sum, F, { player = null } = {}) {
  const { rd, cl } = R, kind = { ...crashKind(n), ...(player === null ? {} : { player }) }, P = new Map(), ground = (x, z) => rd.ground(x, z);
  Feet.prototype.debug = process.argv.includes("--why");
  const r = measure(R, n, { kind, every: 99, each(t, dt) {
    const near = [];
    for (const c of rd.crew) {
      if (!c.phase || !(c.h > 255)) continue;
      const a = cl._actors[c.h & 255]; if (!a?.active || a.gen !== c.h >>> 8 || a.zeroed || !a.posed) { P.delete(c.h); continue; }
      let q = P.get(c.h);
      if (!q) P.set(c.h, (q = { feet: new Feet(), fin: Float32Array.from(a.fin), still: 0, seenStill: 0, roadHigh: 0, spot: 0, x: a.x, z: a.z, joint: new Map(), high: 0, yaw: a.yaw, same: new Map(), wrist: new Float32Array(20) }));
      const up = Math.abs(a.fin[RP]) < 0.3 && a.fr[13 + 9] - a.y > 0.62 && a.lift <= 0, inside = c.phase === 1 || !a.shown;
      if (inside) { q.feet = new Feet(); q.still = q.seenStill = q.roadHigh = q.spot = 0; continue; }
      const v = Math.hypot(a.x - q.x0, a.z - q.z0) / dt || 0; q.x0 = a.x; q.z0 = a.z;
      q.feet.look(F, a, ground, dt, (e) => { if (e.time > 0.06 && up) { sum.steps.push(e.slide); if (e.slide > LIMITS.slide) sum.bad.push([n, +t.toFixed(1), c.job, +e.slide.toFixed(3), +e.time.toFixed(2), +e.dist.toFixed(2), a.own ? "pose " + c.act : a.act, a.panicStage || a.dodge, c.phase, c.task, a.tread ? +a.tread.blend.toFixed(1) : 0, +a.lift.toFixed(2), e.info]); } });
      if (up) {
        if (q.feet.speed === q.feet.speed) { sum.foot.push(q.feet.speed); if (v > 0.5) (v < 2.2 ? sum.footWalk : sum.footRun).push(q.feet.speed); }
        const high = q.feet.high, flat = v < 2.2; sum.frames++;
        if (flat && (high > LIMITS.float || high < -LIMITS.float)) { sum.off++; q.high += dt; if (q.high > 0.4 && q.high - dt <= 0.4) sum.floats.push([n, +t.toFixed(1), c.job, +high.toFixed(3), a.own ? "pose " + c.act : a.act, c.phase, c.task, a.tread ? +a.tread.blend.toFixed(1) : 0]); } else q.high = 0;
        if (flat) sum.gap.push(high);
        // Keep the raw gap series above for comparisons. During boarding
        // the authored cab step can carry both boots clear of the road.
        // boardAt fades the road weight below .95 at about 2 cm of lift.
        const g = a.tread, road = !g?.held || Math.max(g.contacts[4], g.contacts[9]) >= .95;
        if (flat && (high < -LIMITS.float || road && high > LIMITS.float)) {
          q.roadHigh += dt;
          if (q.roadHigh > .4 && q.roadHigh - dt <= .4) sum.roadFloats.push([n, +t.toFixed(1), c.job, +high.toFixed(3), g?.held ? "boarding" : "road", !!a.inView]);
        } else q.roadHigh = 0;
      } else q.roadHigh = 0;
      const b = beyond(a.fin); if (b) { const k = b[0], e = q.joint.get(k); if (!e) q.joint.set(k, { t: dt, d: b[1] }); else { e.t += dt; e.d = Math.max(e.d, b[1]); if (e.t > 0.2 && e.t - dt <= 0.2) sum.joints.push([n, +t.toFixed(1), c.job, k, +e.d.toFixed(2)]); } } else q.joint.clear();
      // stillness: no joint has moved more than 0.05 rad
      let moved = Math.hypot(a.x - q.x, a.z - q.z) > 0.4 || Math.abs(Math.atan2(Math.sin(a.yaw - q.yaw), Math.cos(a.yaw - q.yaw))) > 0.5; const far = moved && Math.hypot(a.x - q.x, a.z - q.z) > 0.4;
      let bend = false; for (let k = 0; k < 20 && !bend; k++) if (k !== 15 && Math.abs(a.fin[k] - q.fin[k]) > 0.05) bend = true;
      if (bend || moved) { q.fin.set(a.fin); if (q.still > LIMITS.still) sum.statues.push([n, +t.toFixed(1), c.job, +q.still.toFixed(1)]); q.still = 0; } else q.still += dt;
      // Off-camera crews can keep the last visible pose for minutes.
      // Measure uninterrupted stillness in view as well as the raw count.
      if (bend || moved || !a.inView) q.seenStill = 0;
      else {
        q.seenStill += dt;
        if (q.seenStill > LIMITS.still && q.seenStill - dt <= LIMITS.still) sum.visibleStatues.push([n, +t.toFixed(1), c.job, c.act]);
      }
      const busy = c.there && !/^(IDLE|TALK|LOOK|WAIT|HIPS|WATCH)$/.test(c.act || "IDLE") && !(sum.idle(R, c));
      if (far || busy) { if (q.spot > LIMITS.spot) sum.spots.push([n, +t.toFixed(1), c.job, +q.spot.toFixed(0)]); q.spot = 0; q.x = a.x; q.z = a.z; q.yaw = a.yaw; } else q.spot += dt;
      sum.time += dt; if (sum.idle(R, c)) sum.wait += dt;
      near.push([c, a]);
    }
    if ((sum.tick = (sum.tick || 0) + dt) > 0.5) { sum.tick = 0; for (let i = 0; i < near.length; i++) for (let j = 0; j < i; j++) { const A = near[i][1], B = near[j][1]; if ((A.x - B.x) ** 2 + (A.z - B.z) ** 2 > 9) continue; let d = 0; for (let k = 0; k < 11; k++) d = Math.max(d, Math.abs(A.fin[k] - B.fin[k])); sum.pairs++; if (d < 0.08) sum.twins++; } }
  } });
  for (const q of P.values()) { if (q.still > LIMITS.still) sum.statues.push([n, "end", "", +q.still.toFixed(1)]); }
  sum.crashes++; sum.clear.push(r.clear); if (r.hung) sum.hung++;
  return r;
}

export const fresh = () => ({ crashes: 0, hung: 0, clear: [], steps: [], bad: [], foot: [], footWalk: [], footRun: [], frames: 0, off: 0, gap: [], floats: [], roadFloats: [], joints: [], statues: [], visibleStatues: [], spots: [], pairs: 0, twins: 0, time: 0, wait: 0, idle: (R, c) => c.phase === AT_WORK && IDLE.includes(c.task) && !c.errand });

export function report(s) {
  const pc = (a, b) => a > 0 && a * 1000 < b ? "<0.1 %" : `${(100 * a / Math.max(1, b)).toFixed(1)} %`, by = (l) => new Set(l.map((x) => x[0])).size;
  return [
    `${s.crashes} crashes, ${(s.time / 3600).toFixed(1)} h of people, never ended ${s.hung}, mean time until clear ${(s.clear.reduce((a, b) => a + b, 0) / Math.max(1, s.crashes)).toFixed(0)} s`,
    `slide of a standing foot per step: median ${(quantile(s.steps, 0.5) * 100).toFixed(1)} cm, 95 of 100 below ${(quantile(s.steps, 0.95) * 100).toFixed(1)} cm, worst ${(quantile(s.steps, 1) * 100).toFixed(1)} cm; ${s.steps.length} steps, over 3 cm ${s.bad.length} (${pc(s.bad.length, s.steps.length)})`,
    `speed of the foot on the ground: median ${quantile(s.foot, 0.5).toFixed(3)} m/s, walking ${quantile(s.footWalk, 0.5).toFixed(3)} (90 of 100 below ${quantile(s.footWalk, 0.9).toFixed(3)}), running ${quantile(s.footRun, 0.5).toFixed(3)} (${quantile(s.footRun, 0.9).toFixed(3)})`,
    `lowest sole over the ground: middle ${(quantile(s.gap, 0.5) * 100).toFixed(1)} cm, 1 of 100 below ${(quantile(s.gap, 0.01) * 100).toFixed(1)}, above ${(quantile(s.gap, 0.99) * 100).toFixed(1)}; off by more than 2 cm ${pc(s.off, s.frames)}, longer than 0.4 s ${s.floats.length} times in ${by(s.floats)} crashes`,
    `joints beyond their limits longer than 0.2 s: ${s.joints.length} in ${by(s.joints)} crashes`,
    `nothing moves for more than 12 s: ${s.statues.length} in ${by(s.statues)} crashes; on one spot without a task for more than 20 s: ${s.spots.length} in ${by(s.spots)}`,
    `road support gaps longer than 0.4 s: ${s.roadFloats.length} in ${by(s.roadFloats)} crashes (${s.roadFloats.filter(e => e[5]).length} in view), motionless in view longer than 12 s: ${s.visibleStatues.length}`,
    `time without a task ${pc(s.wait, s.time)}; neighbours in the same pose ${pc(s.twins, s.pairs)} of ${s.pairs} looks`,
  ].join("\n");
}

async function main() {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i < 0 ? d : process.argv[i + 1]; }, root = path.resolve(arg("root", path.join(HERE, ".."))), stored = path.join(HERE, "..", "assets/tracks");
  const files = []; if (arg("dir")) for (const d of readdirSync(arg("dir"))) { const f = path.join(arg("dir"), d, "track.bin"); if (existsSync(f)) files.push([d, f]); }
  for (const t of arg("tracks", arg("dir") ? "" : "gp,club,rot-916936").split(",").filter(Boolean)) files.push([t, path.join(stored, t, "track.bin")]);
  const m = await loadModules(root), F = await import(pathToFileURL(path.join(root, "worker/public/js/crew-figures.js")).href), sum = fresh(), runs = Number(arg("runs", 60)), from = Number(arg("from", 0)), t0 = Date.now();
  for (let k = 0; k < files.length; k++) {
    const track = m.parseTrack(Uint8Array.from(readFileSync(files[k][1])).buffer), layout = m.buildWorldLayout(track), R = makeRig(m, { track, layout, seed: 5 + k });
    for (let n = from + k; n < from + runs; n += files.length) { const r = watch(R, n, sum, F); if (process.argv.includes("--verbose")) console.log(`${files[k][0]} #${n} ${r.kind.pose} L${r.kind.level}: clear ${r.clear.toFixed(0)} s${r.hung ? " HUNG" : ""}, ${sum.steps.length} steps, bad ${sum.bad.length}, floats ${sum.floats.length}, joints ${sum.joints.length}, statues ${sum.statues.length}, spots ${sum.spots.length}`); }
  }
  console.log(report(sum));
  if (process.argv.includes("--verbose")) { const by = new Map(); for (const b of sum.bad) { const k = [b[6], "phase", b[8], "task", b[9], "legs", b[10] >= 1 ? 1 : b[10] > 0 ? "between" : 0, b[7] ? "flees" : ""].join(" "), e = by.get(k) ?? [0, 0]; e[0]++; e[1] += b[3]; by.set(k, e); } console.log([...by].sort((a, b) => b[1][0] - a[1][0]).slice(0, 24).map(([k, e]) => `  ${e[0]} x ${k}: ${(e[1] / e[0] * 100).toFixed(1)} cm`).join("\n")); }
  if (process.argv.includes("--verbose")) for (const k of ["bad", "floats", "roadFloats", "joints", "statues", "visibleStatues", "spots"]) console.log(k, JSON.stringify([...sum[k]].sort((a, b) => k === "bad" ? b[3] - a[3] : 0).slice(0, 45)));
  console.log(`measured in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  if (arg("json")) writeFileSync(arg("json"), JSON.stringify({ ...sum, idle: undefined, gap: undefined, foot: undefined, footWalk: undefined, footRun: undefined }));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
