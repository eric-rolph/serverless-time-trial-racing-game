// CPU-only deformation checks. See docs/CRUMPLE-INDICES.md. Queue --time runs with --alone.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cpus, platform, release } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildCar } from "../worker/public/js/car.js";
import { GLTFLoader } from "../worker/public/vendor/GLTFLoader.js";

const [reference, option, ...extra] = process.argv.slice(2);
assert(reference && !reference.startsWith("-") && (!option || option === "--time") && !extra.length,
  "node tools/bench-crumple.mjs <trusted local reference checkout> [--time]");
const timed = option === "--time";
const sha = b => createHash("sha256").update(b).digest("hex");
const body = readFileSync(new URL("../worker/public/models/ar01_body.glb", import.meta.url));
const ar01Body = await new GLTFLoader().parseAsync(body.buffer.slice(body.byteOffset, body.byteOffset + body.length), "");
const current = new URL("../worker/public/js/crumple.js", import.meta.url);
const before = pathToFileURL(resolve(reference, "worker/public/js/crumple.js"));
assert.notEqual(current.href, before.href);
const report = {
  mode: timed ? "paired timing" : "parity", date: new Date().toISOString(),
  node: process.version, cpu: cpus()[0]?.model, os: [platform(), release()], body: sha(body),
  car: sha(readFileSync(new URL("./car.js", current))), tool: sha(readFileSync(new URL(import.meta.url))),
};
for (const name of ["./car-size.js", "../vendor/three.module.js"]) {
  assert.equal(sha(readFileSync(new URL(name, before))), sha(readFileSync(new URL(name, current))), name);
}
const classes = [(await import(before)).Crumple, (await import(current)).Crumple];
const owners = ["baseline", "candidate"];
const cases = [
  ["nose", "valenza", 24, [0.2, 0.04, 2.15], [0.05, 0, -1], 50, ["front_wing_L", "nose_cone", "front_wing_R"]],
  ["side", "kronos", 30, [-0.73, 0.09, 0.15], [1, 0, 0], 44, ["sidepod_R", "mirror_R", "engine_cover"]],
  ["tail", "marlin", 60, [-0.09, 0.01, -1.78], [0.01, 0, 1], 61, ["diffuser", "rear_wing"]],
  ["broad", "nocturne", 120, [0.9, 0.11, 0.41], [-0.95, 0.05, 0.4], 40, ["sidepod_L", "mirror_L"]],
];
const bytes = a => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const vec = ([x, y, z]) => ({ x, y, z });
function sample(shell, hash) {
  for (const a of [shell._meshDetached, shell._meshMoved, shell._meshEverDirty, shell._meshNormalsDirty,
    shell._lastNodePos, shell._lastNodeStrain]) hash.update(bytes(a));
  for (const [i, mesh] of shell.meshes.entries()) {
    const { position, normal, aStrain } = mesh.geometry.attributes;
    for (const a of [position.array, normal.array, aStrain.array, shell._tearStrain[i]]) hash.update(bytes(a));
  }
  for (const n of shell.nodes) hash.update(JSON.stringify([n.pos.x, n.pos.y, n.pos.z, n.strain, n.brokenCount]));
}
function make(i, packed) {
  const car = buildCar("valenza", 1, false, true, packed ? { ar01Body } : null);
  const shell = new classes[i](car);
  const count = shell.bind.reduce((sum, b) => sum + b.nodeIdx.length, 0);
  const size = shell.bind.reduce((sum, b) => sum + b.nodeIdx.byteLength, 0);
  assert.equal(count, shell.orig.reduce((sum, o) => sum + o.length / 3, 0) * 4);
  const indices = createHash("sha256");
  for (const { nodeIdx, strainWeight } of shell.bind) {
    for (let j = 0; j < nodeIdx.length; j++) {
      assert(nodeIdx[j] >= 0 && nodeIdx[j] < shell.nodes.length && strainWeight[j] > 0);
      for (let k = j - j % 4; k < j; k++) assert.notEqual(nodeIdx[j], nodeIdx[k]);
    }
    indices.update(bytes(Uint32Array.from(nodeIdx)));
  }
  const key = packed ? "packed" : "fallback";
  report[owners[i]][key] = { nodes: shell.nodes.length, refs: count, bytes: size, indices: indices.digest("hex") };
  shell.rehearse();
  return shell;
}

function strike(shell, event, rep, packed) {
  const [id, team, rate, at, dir, speed, parts] = event;
  shell.reset();
  if (!timed && packed) {
    const changed = shell.car.userData.setShape(team);
    if (team !== "valenza") assert(changed, team);
    shell.rebase();
  }
  const hash = timed ? null : createHash("sha256");
  const clock = timed ? () => performance.now() : () => 0;
  const start = clock();
  shell.setSpeed(speed);
  shell.applyPointImpact(vec(at), vec(dir), speed, 1);
  const impact = clock() - start;
  let detachment = 0, updates = 0, worst = 0;
  for (let frame = 0; frame < (timed ? 36 : 18); frame++) {
    if (frame === 1 || frame === 3) {
      const t = clock();
      if (frame === 1) shell.detachPart(parts[0]);
      else for (let j = 1; j < parts.length; j++) shell.detachPart(parts[j]);
      detachment += clock() - t;
    }
    const t = clock();
    shell.update(1 / (timed ? 60 : rate));
    const cost = clock() - t;
    updates += cost;
    worst = Math.max(cost, worst);
    if (hash) {
      sample(shell, hash);
      if (frame === 8) {
        const saved = shell.save();
        assert(saved);
        shell.reset();
        sample(shell, hash);
        shell.restore(saved);
        sample(shell, hash);
      }
    }
  }
  if (hash) {
    assert(shell._meshDetached.includes(1));
    return { id, rate, hash: hash.digest("hex") };
  }
  return { rep, id, step: 1 / 60, impact, detachment, updates, worst, total: impact + detachment + updates };
}

function pairedTotals(rows) {
  const sum = a => a.reduce((total, x) => total + x, 0);
  const mean = a => sum(a) / a.length;
  const matched = rows.map((r, i) => {
    const other = report.runs.candidate.runs[i];
    assert.equal(other.id, r.id);
    assert.equal(other.rep, r.rep);
    return { ...r, candidate: other.total, delta: other.total - r.total };
  });
  const summaries = {};
  for (const group of ["first", "warm", ...cases.map(([id]) => id)]) {
    const selected = matched.filter(r => group === "first" ? r.rep === 0 : r.rep > 0 && (group === "warm" || r.id === group));
    const d = selected.map(r => r.delta).sort((a, b) => a - b);
    summaries[group] = {
      n: d.length, wins: d.filter(x => x < 0).length,
      baselineMs: mean(selected.map(r => r.total)), candidateMs: mean(selected.map(r => r.candidate)),
      meanDeltaMs: mean(d), medianDeltaMs: (d[d.length / 2 - 1] + d[d.length / 2]) / 2,
    };
  }
  return summaries;
}

report.runs = {};
for (const [i, name] of owners.entries()) {
  report[name] = { source: sha(readFileSync([before, current][i])) };
  report.runs[name] = { runs: [] };
}
for (const packed of timed ? [true] : [true, false]) {
  const shells = [make(0, packed), make(1, packed)];
  const key = packed ? "packed" : "fallback";
  assert.equal(report.baseline[key].indices, report.candidate[key].indices, key + " changed bindings");
  for (let rep = 0; rep < (timed ? 13 : 1); rep++) {
    for (const [j, event] of cases.entries()) {
      const order = (rep + j) % 2 ? [1, 0] : [0, 1];
      for (const i of order) {
        const trial = strike(shells[i], event, rep, packed);
        report.runs[owners[i]].runs.push({ packed, ...trial });
      }
    }
  }
}
if (timed) report.pairs = pairedTotals(report.runs.baseline.runs);
else assert.deepEqual(report.runs.candidate.runs, report.runs.baseline.runs);
console.log(JSON.stringify(report, null, 2));
