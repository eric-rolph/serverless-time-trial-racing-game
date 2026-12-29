// Early local feedback only. CI and the release gate still run the complete suite.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const worker = dirname(fileURLToPath(import.meta.url));

// Run direct edits first. If an edit might change other cases in this file,
// a green first pass must be followed by the entire file.
export function locations(file, source, diff) {
  const changed = [...diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)]
    .map(([, at, length]) => [Number(at), Number(at) + Number(length ?? 1) - 1]);
  const entire = { first: [], required: [file] };
  if (!changed.length || changed.some(([from, to]) => from > to)) return entire;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  if (tree.parseDiagnostics.length) return entire;
  const text = source.split(/\r?\n/);
  const lines = new Set(), covered = new Set();
  const line = offset => tree.getLineAndCharacterOfPosition(offset).line + 1;
  let dynamic = false;
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const from = line(node.getStart(tree)), to = line(node.getEnd());
      if (!changed.some(([a, b]) => a <= to && b >= from)) return;
      const callee = node.expression;
      const direct = ts.isIdentifier(callee) && ["it", "test"].includes(callee.text);
      const table = ts.isCallExpression(callee) && /^(?:it|test)\.each$/.test(callee.expression.getText(tree));
      if (direct || table) {
        // Location filters in Vitest can override a skip in an options object.
        if (node.arguments.length !== 2) { dynamic = true; return; }
        // Vitest records where the generated row function is invoked.
        lines.add(table ? line(node.arguments.pos - 1) : from);
        const start = tree.getLineAndCharacterOfPosition(node.getStart(tree)).character;
        const end = tree.getLineAndCharacterOfPosition(node.getEnd()).character;
        for (let n = from; n <= to; n++) {
          if (n === from && text[n - 1].slice(0, start).trim()) continue;
          if (n === to && !/^\s*;?\s*(?:\/\/.*)?$/.test(text[n - 1].slice(end))) continue;
          covered.add(n);
        }
        return;
      }
      if (ts.isIdentifier(callee) && ["describe", "suite"].includes(callee.text)
        && node.arguments.length !== 2) dynamic = true;
      // Respect suite-level conditions, tagged tables and annotated tests.
      if (/^(?:it|test|describe|suite)\s*[.(\x60]/.test(callee.getText(tree))) dynamic = true;
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  if (dynamic || !lines.size) return entire;
  const targets = [...lines].map(n => file + ":" + n);
  for (const [a, b] of changed) {
    for (let n = a; n <= b; n++) {
      if (!covered.has(n) && text[n - 1]?.trim()) return { first: targets, required: [file] };
    }
  }
  return { first: [], required: targets };
}

export function plan(cwd, ref) {
  const git = (...args) => execFileSync("git", ["--no-optional-locks", ...args], {
    cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
  });
  const tip = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim();
  const base = git("merge-base", tip, "HEAD").trim();
  const flags = ["--relative", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color"];
  const tracked = git("diff", ...flags, "--name-only", "-z", "--diff-filter=AM", base, "--", "test");
  const fresh = git("ls-files", "--others", "--exclude-standard", "-z", "--", "test");
  const tests = paths => paths.split("\0").filter(path => /^test\/.*\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path));
  const first = [], required = tests(fresh);
  for (const file of tests(tracked)) {
    const patch = git("diff", ...flags, "-U0", base, "--", ":(literal)" + file);
    if (/^new file mode /m.test(patch)) required.push(file);
    else {
      const edits = locations(file, readFileSync(resolve(cwd, file), "utf8"), patch);
      first.push(...edits.first);
      required.push(...edits.required);
    }
  }
  return { base, first: first.sort(), required: [...new Set(required)].sort() };
}

export function run(args, cwd = worker) {
  const refs = args.filter(arg => arg !== "--list");
  if (refs.length > 1 || refs[0]?.startsWith("-")) throw new Error("Usage: node test-edits.mjs [base] [--list]");
  const { base, first, required } = plan(cwd, refs[0] || "origin/main");
  if (!required.length) {
    console.error("No edited tests found. Specify an earlier base or run the relevant suite directly.");
    return 2;
  }
  console.log("Edited tests since", base.slice(0, 12), "only. Shared fixtures and source dependencies need the full suite.");
  for (const filters of [first, required]) {
    if (!filters.length) continue;
    console.log(filters === first ? "First pass on mixed edits" : "Required checks for the edit");
    console.log(filters.join("\n"));
    if (args.includes("--list")) continue;
    const child = spawnSync(process.execPath, [
      "node_modules/vitest/vitest.mjs", "run", "--maxWorkers=1", "--no-file-parallelism", ...filters,
    ], { cwd, stdio: "inherit" });
    if (child.error) throw child.error;
    if (child.status !== 0) return child.status ?? 1;
  }
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = run(process.argv.slice(2));
}
