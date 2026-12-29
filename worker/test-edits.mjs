// Early local feedback only. CI and the release gate still run the complete suite.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const worker = dirname(fileURLToPath(import.meta.url));

// Vitest takes the line on which the call starts. A shared helper,
// wrapper or deletion alone doesn't give us a safe line. Run the file then.
export function locations(file, source, diff) {
  const changed = [...diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)]
    .map(([, at, length]) => [Number(at), Number(at) + Number(length ?? 1) - 1]);
  if (!changed.length || changed.some(([from, to]) => from > to)) return [file];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  if (tree.parseDiagnostics.length) return [file];
  const lines = new Set();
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
        // Vitest records where the generated row function is invoked.
        lines.add(table ? line(node.arguments.pos - 1) : from);
        return;
      }
      // Let Vitest resolve tagged tables and annotated tests without line filters.
      if (/^(?:it|test)\s*[.(\x60]/.test(callee.getText(tree))) dynamic = true;
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return dynamic || !lines.size ? [file] : [...lines].map(n => file + ":" + n);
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
  const filters = tests(fresh);
  for (const file of tests(tracked)) {
    const patch = git("diff", ...flags, "-U0", base, "--", ":(literal)" + file);
    if (/^new file mode /m.test(patch)) filters.push(file);
    else filters.push(...locations(file, readFileSync(resolve(cwd, file), "utf8"), patch));
  }
  return { base, filters: [...new Set(filters)].sort() };
}

export function run(args, cwd = worker) {
  const refs = args.filter(arg => arg !== "--list");
  if (refs.length > 1 || refs[0]?.startsWith("-")) throw new Error("Usage: node test-edits.mjs [base] [--list]");
  const { base, filters } = plan(cwd, refs[0] || "origin/main");
  if (!filters.length) {
    console.error("No edited tests found. Specify an earlier base or run the relevant suite directly.");
    return 2;
  }
  console.log("Edited tests since", base.slice(0, 12), "only. Shared fixtures and source dependencies need the full suite.");
  console.log(filters.join("\n"));
  if (args.includes("--list")) return 0;
  const child = spawnSync(process.execPath, [
    "node_modules/vitest/vitest.mjs", "run", "--maxWorkers=1", "--no-file-parallelism", ...filters,
  ], { cwd, stdio: "inherit" });
  if (child.error) throw child.error;
  return child.status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = run(process.argv.slice(2));
}
