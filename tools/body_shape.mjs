#!/usr/bin/env node
// Do bodies keep the shape of a body? Whole rescues are played without a browser; several times a second the skin of every rescuer and
// of the driver is bent as the graphics card would bend it, and every edge of it is compared with the standing body.
//
//   node tools/body_shape.mjs [--tracks gp] [--runs 6] [--from 0] [--hurt arm,unconscious | none] [--every 0.2] [--top 12] [--json out.json] [--poses rig.json] [--pose-seed 193]
//
// Reported per region: how far edges are pulled apart (1 = as when standing) and how many of them, joints beyond what a person can do, and
// limbs that turn faster than muscles turn them. --tell 1 prints the picture before and after each jump.
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { crashKind, loadModules, makeRig, measure } from "./crew_clip.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, "..");
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i < 0 ? d : process.argv[i + 1]; };
const HURT = {
  helped: { level: "hurt", name: "hurt", awake: true, walk: true, arm: 0, leg: 0, exit: "slow", part: "back" }, arm: { level: "hurt", name: "hurt", awake: true, walk: true, arm: 1, leg: 0, part: "hand" },
  leg: { level: "serious", name: "a leg", awake: true, walk: false, arm: 0, leg: 1, exit: "board", part: "leg" }, trapped: { level: "serious", name: "legs", awake: true, walk: false, arm: 0, leg: 2, exit: "cut", trapped: true, part: "leg" },
  unconscious: { level: "critical", name: "unconscious", awake: false, walk: false, arm: 0, leg: 0, exit: "at once", part: "head" },
};
const POSES = ["on wheels", "against a rail", "nose up", "on its side", "upside down"];

/** Edges of a mesh that say something about its shape: neither tiny nor long, a few thousand of them. */
function edges(position, scale, index, from, count, region, most = 2600) {
  const seen = new Set(), E = [];
  for (let i = from; i < from + count; i += 3) for (let k = 0; k < 3; k++) {
    const a = index[i + k], b = index[i + (k + 1) % 3], key = a < b ? a * 1e6 + b : b * 1e6 + a; if (seen.has(key)) continue; seen.add(key);
    const l = Math.hypot(position[a * scale.n] - position[b * scale.n], position[a * scale.n + 1] - position[b * scale.n + 1], position[a * scale.n + 2] - position[b * scale.n + 2]) * scale.s;
    if (l > 0.010 && l < 0.15 && region(a) && region(b)) E.push([a, b, l]);
  }
  const step = Math.max(1, E.length / most), out = []; for (let i = 0; i < E.length; i += step) out.push(E[Math.floor(i)]);
  return out;
}

const PART = ["hips", "waist", "chest", "neck", "head"], ARM = ["shoulder", "upper arm", "elbow", "forearm", "hand", "hand", "hand", "hand"], LEG = ["hip", "thigh", "knee", "shin", "foot"];
const crewRegion = (b) => b < 5 ? PART[b] : b < 13 ? ARM[b - 5] : b < 18 ? LEG[b - 13] : b < 26 ? ARM[b - 18] : LEG[b - 26];
const driverRegion = (n) => /pelvis/.test(n) ? "hips" : /spine/.test(n) ? "waist" : /chest/.test(n) ? "chest" : /neck/.test(n) ? "neck" : /head$|helmet/.test(n) ? "head" : /clav/.test(n) ? "shoulder" : /upper/.test(n) ? "upper arm" : /half/.test(n) ? "elbow" : /fore|twist/.test(n) ? "forearm" : /hand|index|finger|thumb/.test(n) ? "hand" : /thigh/.test(n) ? "thigh" : /shin/.test(n) ? "shin" : /foot|toe/.test(n) ? "foot" : null;

/** What a joint can do [rad], a little generously. Channels as in crew-space.js */
const LIMIT = { SB: [-0.6, 1.75], SR: [-0.65, 0.65], SY: [-1.0, 1.0], HP: [-1.0, 1.0], HY: [-1.35, 1.35], LR: [-1.0, 3.2], LA: [-0.85, 2.9], LE: [-0.05, 2.65], armL: [0, 1.15], armR: [0, 1.15], RR: [-1.0, 3.2], RA: [-0.85, 2.9], RE: [-0.05, 2.65], LT: [-1.6, 1.9], RT: [-1.6, 1.9], hipL: [-0.75, 2.35], kneeL: [-0.08, 2.75], hipR: [-0.75, 2.35], kneeR: [-0.08, 2.75], ankleL: [-0.75, 1.05], ankleR: [-0.75, 1.05] };
const TURNS = { chest: [2, 8], head: [4, 11], "upper arm L": [6, 20], "forearm L": [8, 24], "upper arm R": [19, 20], "forearm R": [21, 24], "shoulder L": [5, 20], "shoulder R": [18, 20], "thigh L": [14, 14], "shin L": [16, 20], "thigh R": [27, 14], "shin R": [29, 20] }; // bone, and how fast people can turn it [rad/s]

async function main() {
  const m = await loadModules(ROOT), imp = (f) => import("file:///" + path.join(ROOT, "worker/public/js", f).replaceAll("\\", "/"));
  const F = await imp("crew-figures.js"), D = await imp("driver-figure.js"), S = await imp("crew-space.js"), CH = S.CH;
  const file = readFileSync(path.join(ROOT, "worker/public/models/crew.bin")), raw = file[0] === 31 ? gunzipSync(file) : file, kit = F.unfold(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)), rest = F.standing(), NB = rest.length / 12;
  const main4 = (v) => { let k = 0; for (let i = 1; i < 4; i++) if (kit.weight[v * 4 + i] > kit.weight[v * 4 + k]) k = i; return kit.skin[v * 4 + k]; };
  const part = kit.parts[0 * 3 + 1], CE = edges(kit.position, { n: 4, s: 1 / 4096 }, kit.index, part.start, part.count, (v) => !(main4(v) >= 9 && main4(v) <= 12) && !(main4(v) >= 22 && main4(v) <= 25));
  const fig = D.readFigure(), names = Object.keys(D.BONES), REST = D._test.REST, dmain = (v) => { let k = 0; for (let i = 1; i < 4; i++) if (fig.skinWeight[v * 4 + i] > fig.skinWeight[v * 4 + k]) k = i; return fig.skinIndex[v * 4 + k]; };
  const body = (v) => { const r = driverRegion(names[dmain(v)]); return r && r !== "hand" && r !== "head"; }, DE = edges(fig.position, { n: 3, s: 1 }, fig.index, 0, fig.index.length, body);
  const f = new Float64Array(NB * 12), M = new Float64Array(NB * 12), DM = new Float64Array(names.length * 12), p = new Float64Array(6), up = [0, 1, 0], ground = [0, 0, 0], NONE = [0, 0, 0, 0, 0];
  const R = {}, W = [], J = {}, V = {}, last = new Map(); let looks = 0, now = "";
  const crewAt = (v, o) => { p[o] = p[o + 1] = p[o + 2] = 0; const x = kit.position[v * 4] / 4096, y = kit.position[v * 4 + 1] / 4096, z = kit.position[v * 4 + 2] / 4096; for (let k = 0; k < 4; k++) { const w = kit.weight[v * 4 + k] / 255; if (!w) continue; const a = kit.skin[v * 4 + k] * 12; for (let c = 0; c < 3; c++) p[o + c] += w * (M[a + c] * x + M[a + 3 + c] * y + M[a + 6 + c] * z + M[a + 9 + c]); } };
  const drvAt = (v, o) => { p[o] = p[o + 1] = p[o + 2] = 0; const x = fig.position[v * 3], y = fig.position[v * 3 + 1], z = fig.position[v * 3 + 2]; for (let k = 0; k < 4; k++) { const w = fig.skinWeight[v * 4 + k]; if (!w) continue; const a = fig.skinIndex[v * 4 + k] * 12; for (let c = 0; c < 3; c++) p[o + c] += w * (DM[a + c] * x + DM[a + 3 + c] * y + DM[a + 6 + c] * z + DM[a + 9 + c]); } };
  const score = (E, at, region, who, what, t, scale) => {
    const by = {};
    for (const [a, b, l] of E) { at(a, 0); at(b, 3); const r = Math.hypot(p[0] - p[3], p[1] - p[4], p[2] - p[5]) / l / scale, k = region(a), q = (by[k] ??= { most: 0, least: 9, wide: 0, thin: 0, n: 0 }); q.n++; if (r > q.most) { q.most = r; q.e = [a, b]; } if (r < q.least) q.least = r; if (r > 1.9) q.wide++; if (r < 0.35) q.thin++; }
    for (const k in by) { const q = by[k], A = (R[(who === "driver" ? "driver " : "crew ") + k] ??= { most: 0, wide: 0, thin: 0, looks: 0, bad: 0 }); A.looks++; A.most = Math.max(A.most, q.most); A.wide = Math.max(A.wide, q.wide / q.n); A.thin = Math.max(A.thin, q.thin / q.n); const s = q.wide / q.n + 0.6 * q.thin / q.n + 0.12 * Math.max(0, q.most - 2.5); if (s > 0.10) { A.bad++; W.push({ s, k, who, what, t: +t.toFixed(1), run: now, most: +q.most.toFixed(1), wide: +(q.wide / q.n).toFixed(2), thin: +(q.thin / q.n).toFixed(2), e: q.e, P: who === "driver" ? null : what.P }); } }
  };
  const angles = (id, who, what, t, X) => {
    const L = last.get(id); if (L && Object.keys(X).every((k) => X[k] === L.X[k])) return; // not drawn anew this time
    for (const k in X) {
      const [lo, hi] = LIMIT[k], over = Math.max(lo - X[k], X[k] - hi); if (over > 0.02) { const j = (J[who + " " + k] ??= { n: 0, most: 0, at: "" }); j.n++; if (over > j.most) { j.most = over; j.at = `${now} ${t.toFixed(1)} ${what}`; } }
    }
    last.set(id, { t, X });
  };
  const turning = (id, who, what, t, m, more) => {
    const L = turned.get(id), N = new Float64Array(12 * 9); let k = 0; const len = (o, c) => Math.hypot(m[o + c * 3], m[o + c * 3 + 1], m[o + c * 3 + 2]) || 1, h = [0, 1, 2].map((c) => len(0, c));
    for (const name in TURNS) { const [b, lim] = TURNS[name], o = b * 12; for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) N[k * 9 + c * 3 + r] = (m[r * 3] * m[o + c * 3] + m[r * 3 + 1] * m[o + c * 3 + 1] + m[r * 3 + 2] * m[o + c * 3 + 2]) / h[r] / len(o, c);
      if (L && t > L.t && t - L.t < 0.05) { let tr = 0; for (let q = 0; q < 9; q++) tr += N[k * 9 + q] * L.N[k * 9 + q]; const v = Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2))) / (t - L.t); T.frames++; if (v > lim) { const j = (V[who + " " + name] ??= { n: 0, most: 0, at: "" }); j.n++; if (v > j.most) { j.most = v; j.at = `${now} ${t.toFixed(2)} ${what}`; j.more = `${L.more}\n        ${more}`; } } }
      k++; }
    turned.set(id, { t, N, more });
  };
  // --poses file: some hundred of all these bodies, for whoever fits the weights of the skin to them
  // Sampling has its own seed so it never consumes the simulator's randomness.
  let sampleState = Number(arg("pose-seed", 0x1e35a7bd)) >>> 0;
  const sample = () => ((sampleState = (Math.imul(sampleState, 1664525) + 1013904223) >>> 0) / 4294967296);
  const kept = { crew: { n: 0, L: [] }, driver: { n: 0, L: [] } }, MOST = 420, keep = (K, m) => { if (!arg("poses")) return; const i = K.n++ < MOST ? K.n - 1 : Math.floor(sample() * K.n); if (i < MOST) K.L[i] = Array.from(m, (v) => +v.toFixed(5)); };
  const turned = new Map(), T = { frames: 0 };
  const every = Number(arg("every", 0.2)), jobs = [], hurt = arg("hurt", "arm,unconscious,trapped").split(",").filter((h) => HURT[h]);
  for (const t of arg("tracks", "gp").split(",")) { for (let n = Number(arg("from", 0)); n < Number(arg("from", 0)) + Number(arg("runs", 4)); n++) jobs.push([t, n, null]); for (const [h, k] of hurt.entries()) jobs.push([t, 100 + h * 5, { ...crashKind(h * 2), pose: POSES[(h * 2 + Number(arg("pose", 0))) % 5], level: 2, hurt: HURT[k], fire: false, worldFire: false, two: false, player: true }, k]); }
  let rig = null, name = "";
  for (const [t, n, kind, h] of jobs) {
    if (name !== t) { const track = m.parseTrack(Uint8Array.from(readFileSync(path.join(ROOT, "assets/tracks", t, "track.bin"))).buffer); rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 }); name = t; }
    now = `${t}/${h ?? n}`; let due = 0; last.clear(); turned.clear();
    const { cl, rd } = rig;
    let shot = -1;
    measure(rig, n, { ...(kind ? { kind } : {}), each: (time) => {
      const cut = rd.medical?.live ? rd.medical.k : -1; if (cut !== shot) { shot = cut; turned.clear(); last.clear(); } // a cut from one shot to the next is no movement
      const full = time >= due; if (full) due = time + every;
      for (const a of cl._actors) {
        if (!a.active || !a.posed || !(a.cast || a.taken) || a.shown === false) continue;
        const L = a.tread.leg, what = Object.assign(new String((a.own ? "own " : "") + a.act + (a.taken ? " " + (rd.medical?.people?.find((p) => p.actor === a)?.name0 ?? "taken") + "/" + (rd.medical?.shot?.name ?? "") : "")), { P: null });
        const P = a.fin, X = {}; for (const k of ["SB", "SR", "SY", "HP", "HY", "LE", "RE"]) X[k] = P[CH[k]]; for (const [k, r, o] of [["armL", CH.LR, CH.LA], ["armR", CH.RR, CH.RA]]) { const y = -Math.cos(P[o]) * Math.cos(P[r]), z = Math.cos(P[o]) * Math.sin(P[r]); X[k] = z < 0 ? Math.atan2(-z, Math.max(-y, Math.sin(P[o]) * 0.5)) : 0; } X.hipL = L[2]; X.kneeL = L[3]; X.hipR = L[8]; X.kneeR = L[9]; X.ankleL = L[4]; X.ankleR = L[10];
        angles(a, "crew", String(what), time, X);
        for (let i = 0; i < 12; i++) f[i] = a.fr[12 + i];
        const s = Math.hypot(a.fr[3], a.fr[4], a.fr[5]) || 1; for (let i = 0; i < 3; i++) { up[i] = a.fr[3 + i] / s; ground[i] = a.fr[9 + i]; }
        F.bones(f, P, NONE, NONE, ground, up, null, L, a.fr, 96, a.tracking || !!(a.fixation && a.balance));
        if (last.get(a)?.t === time) turning(a, "crew", String(what), time, f, arg("tell") ? `x ${a.x.toFixed(3)} z ${a.z.toFixed(3)} yaw ${a.yaw.toFixed(2)} v ${a.tread.v.toFixed(2)} walk ${a.tread.walk.toFixed(2)} U ${Array.from(a.tread.U, (v) => v.toFixed(2))} leg ${Array.from(L.slice(0, 12), (v) => v.toFixed(2)).join(" ")} high ${a.tread.high.toFixed(3)} P ${Array.from(P, (v) => v.toFixed(2)).join(" ")}` : "");
        if (!full) continue; looks++;
        for (let b = 0; b < NB; b++) { const o = b * 12; for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) M[o + c * 3 + r] = f[o + r] * rest[o + c * 3] + f[o + 3 + r] * rest[o + c * 3 + 1] + f[o + 6 + r] * rest[o + c * 3 + 2] + (c === 3 ? f[o + 9 + r] : 0); }
        what.P = Array.from(P, (v) => +v.toFixed(2)).join(" ") + " | " + Array.from(L.slice(0, 12), (v) => +v.toFixed(2)).join(" ");
        keep(kept.crew, M); score(CE, crewAt, (v) => crewRegion(main4(v)), "crew", what, time, s);
      }
      if (full) for (const d of Object.values(rd.drivers).flat()) {
        const B = d?.m?.body; if (!B || !d.st || d.st.phase === "none") continue; looks++;
        for (let i = 0; i < names.length; i++) { const q = B.rot[i], s = B.size[i], o = i * 12, [x, y, z, w] = q, c = REST[i]; if (!c) continue;
          DM[o] = (1 - 2 * (y * y + z * z)) * s[0]; DM[o + 1] = 2 * (x * y + z * w) * s[0]; DM[o + 2] = 2 * (x * z - y * w) * s[0]; DM[o + 3] = 2 * (x * y - z * w) * s[1]; DM[o + 4] = (1 - 2 * (x * x + z * z)) * s[1]; DM[o + 5] = 2 * (y * z + x * w) * s[1]; DM[o + 6] = 2 * (x * z + y * w) * s[2]; DM[o + 7] = 2 * (y * z - x * w) * s[2]; DM[o + 8] = (1 - 2 * (x * x + y * y)) * s[2];
          for (let r = 0; r < 3; r++) DM[o + 9 + r] = B.pos[i][r] - DM[o + r] * c[0] - DM[o + 3 + r] * c[1] - DM[o + 6 + r] * c[2]; }
        keep(kept.driver, DM); score(DE, drvAt, (v) => driverRegion(names[dmain(v)]), "driver", d.st?.phase || "?", time, 1);
      }
    } });
  }
  console.log(`${jobs.length} rescues, ${looks} bodies looked at, ${CE.length} + ${DE.length} edges`);
  console.log("region               pulled   share wide  share thin  looks with a fault"); for (const [k, a] of Object.entries(R).sort((x, y) => y[1].bad - x[1].bad)) console.log(`${k.padEnd(20)} ${a.most.toFixed(1).padStart(5)}x ${(a.wide * 100).toFixed(0).padStart(9)} % ${(a.thin * 100).toFixed(0).padStart(9)} % ${String(a.bad).padStart(9)} of ${a.looks}`);
  console.log("joints beyond a person's:"); for (const [k, j] of Object.entries(J).sort((x, y) => y[1].most - x[1].most).slice(0, 14)) console.log(`  ${k.padEnd(14)} ${j.n} looks, by up to ${j.most.toFixed(2)} (${j.at})`);
  console.log(`faster than muscles, of ${T.frames / 12 | 0} looks:`); for (const [k, j] of Object.entries(V).sort((x, y) => y[1].n - x[1].n).slice(0, 14)) console.log(`  ${k.padEnd(14)} ${j.n} looks, up to ${j.most.toFixed(0)} rad/s (${j.at})${j.more && arg("tell") ? "\n        " + j.more : ""}`);
  const tell = (who, v) => who === "driver" ? `[${[0, 1, 2].map((c) => fig.position[v * 3 + c].toFixed(2))}] ${[0, 1, 2, 3].filter((k) => fig.skinWeight[v * 4 + k] > 0.01).map((k) => names[fig.skinIndex[v * 4 + k]] + " " + fig.skinWeight[v * 4 + k].toFixed(2)).join(" ")}` : `[${[0, 1, 2].map((c) => (kit.position[v * 4 + c] / 4096).toFixed(2))}] ${[0, 1, 2, 3].filter((k) => kit.weight[v * 4 + k] > 2).map((k) => kit.skin[v * 4 + k] + " " + (kit.weight[v * 4 + k] / 255).toFixed(2)).join(" ")}`;
  const seen = {}; console.log("worst moments:"); for (const w of W.sort((a, b) => b.s - a.s)) { const k = w.who + w.k + String(w.what); if (seen[k]) { seen[k]++; continue; } seen[k] = 1; if (Object.keys(seen).length <= Number(arg("top", 12))) console.log(`  ${w.who} ${w.k}, ${w.what}, ${w.run} at ${w.t}s: ${w.most}x, wide ${w.wide}, thin ${w.thin}; ${tell(w.who, w.e[0])} to ${tell(w.who, w.e[1])}${w.P ? "\n     " + w.P : ""}`); }
  if (arg("poses")) writeFileSync(arg("poses"), JSON.stringify({ crew: kept.crew.L, driver: kept.driver.L }));
  if (arg("json")) writeFileSync(arg("json"), JSON.stringify({ R, J, V, W: W.slice(0, 400) }));
}
await main();
