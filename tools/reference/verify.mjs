// Run from a checkout. This CLI reads local files and uses no network service.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { flatOval } from "../car_table.mjs";
import { runApexProbe } from "./apex-probe.mjs";
import { experiment, summarise, scenarios } from "./compare.mjs";
import { hashRecord, sha, validateReference } from "./library.mjs";
import { report } from "./report.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const libraryPath = "physics/references";
const catalog = join(root, libraryPath);
const utf8 = path => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const pad = n => String(n).padStart(4, "0");
export const verifier = hashRecord([
  ...["apex-probe.mjs", "compare.mjs", "library.mjs"].map(file => sha(utf8(join(here, file)))),
  sha(flatOval.toString().replaceAll("\r\n", "\n")),
]);

function readData(path) {
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.size <= 512 * 1024, "Invalid reference file");
  return JSON.parse(utf8(path));
}

export function validateHistory(reference, records, hash = verifier) {
  const verified = [];
  for (const entry of records) {
    assert.notEqual(entry.disposition, "check", "A check is not a recorded decision");
    const expected = experiment(reference, hash, verified, entry.sample, entry.disposition);
    assert.deepEqual(entry, expected, "Ledger does not match computed experiment");
    verified.push(entry);
  }
  return verified;
}

export function readLibrary(dir = catalog, preparing = false) {
  const names = readdirSync(dir);
  assert(names.length > 0 && names.length <= 200);
  const editions = names.filter(x => /^rf2-v[1-9]\d{0,3}\.json$/.test(x));
  assert(editions.length > 0, "No versioned library");
  let active;
  for (let edition = 1; edition <= editions.length; edition++) {
    const stem = "rf2-v" + edition;
    assert(editions.includes(stem + ".json"), "Missing edition");
    const reference = validateReference(readData(join(dir, stem + ".json")));
    assert.equal(reference.edition, edition);
    const ledger = join(dir, stem);
    if (!existsSync(ledger)) assert(preparing && edition === editions.length, "Missing ledger");
    else assert(lstatSync(ledger).isDirectory());
    const files = existsSync(ledger) ? readdirSync(ledger).sort() : [];
    assert(files.length <= 500 && (files.length || preparing && edition === editions.length),
      "An edition requires a locked baseline");
    const records = files.map((name, i) => {
      assert.equal(name, pad(i + 1) + ".json", "Ledger must be sequential");
      return readData(join(ledger, name));
    });
    const hash = edition === editions.length ? verifier : records[0].verifier;
    const history = validateHistory(reference, records, hash);
    active = { reference, history, ledger };
    if (edition > 1) assert.equal(reference.status, "measured", "Cannot retire calibration to a pending edition");
  }
  assert(names.every(n => editions.includes(n) || editions.includes(n + ".json")), "Unexpected file in library");
  return active;
}

async function main() {
  const { values } = parseArgs({ options: {
    "require-reference": { type: "boolean" }, "protect-base": { type: "boolean" },
    record: { type: "string" }, kernel: { type: "string" },
    out: { type: "string" }, report: { type: "string" },
  } });
  if (values["protect-base"]) {
    const changes = git("diff", "--no-renames", "--name-only", "--diff-filter=DMRTUXB", "HEAD^1", "HEAD", "--", libraryPath);
    assert(!changes, "Edit or deletion in the reference library. Append a run or create a new edition.");
  }
  const { reference, history, ledger } = readLibrary(catalog, values.record === "baseline");
  assert(!values["require-reference"] || reference.status === "measured",
    "Calibration pending. Supply independent measurements on both tracks.");
  const revision = git("rev-parse", "HEAD");
  const probe = await runApexProbe(scenarios(reference), { repeats: 3, kernelPath: values.kernel });
  const sample = summarise(probe, reference, revision);
  const run = experiment(reference, verifier, history, sample, values.record);
  if (values["protect-base"]) {
    const incoming = git("diff", "--no-renames", "--name-only", "--diff-filter=A", "HEAD^1", "HEAD", "--", libraryPath);
    const prefix = libraryPath + "/rf2-v" + reference.edition;
    // Only the active edition may receive entries. A new accepted point must
    // reproduce from this checkout even if someone composed a valid-looking file.
    for (const path of incoming.split("\n").filter(Boolean)) {
      if (path === prefix + ".json") continue;
      assert(path.startsWith(prefix + "/"), "Cannot extend retired editions");
      const entry = history[Number(path.slice(prefix.length + 1, -5)) - 1];
      assert(entry);
      if (["accepted", "baseline"].includes(entry.disposition)) {
        assert.deepEqual({ ...entry.sample, revision }, sample, "Recorded promotion differs from checkout");
      }
    }
  }
  const json = JSON.stringify(run, null, 2) + "\n";
  const summary = report(run);
  console.log(summary);
  if (values.out) writeFileSync(values.out, json);
  if (values.report) writeFileSync(values.report, summary);
  if (values.record !== undefined) {
    assert.notEqual(values.record, "check");
    assert(!git("status", "--porcelain", "--", "physics/src", "physics/include", "assets/practice/ar01.wasm",
      "worker/public/js/car-data.js", "worker/public/js/car-setup.js", "worker/public/js/sim.js", "tools/car_table.mjs"),
      "Commit Apex physics changes before recording a result");
    if (values.record === "accepted" || values.record === "baseline") {
      assert(!values.kernel, "Lock the baseline or accept only from the published kernel");
    }
    if (!existsSync(ledger)) mkdirSync(ledger);
    writeFileSync(join(ledger, pad(run.number) + ".json"), json, { flag: "wx" });
  }
  if (run.comparison.result === "reject") {
    console.error("A response regressed outside uncertainty on development or held-out data.");
    process.exitCode = 1;
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
