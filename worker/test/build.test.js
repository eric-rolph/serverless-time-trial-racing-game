// What goes to the edge: a few files with a hash in their names, and every address in them leads somewhere.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { build } from "../build.mjs";
import { fnv1a64 } from "../public/js/track.js";

const PAGE = `<!doctype html><head>
<link rel="modulepreload" href="/js/app.js">
<link rel="stylesheet" href="session.css"><style>@font-face { font-family: F; src: url("vendor/fonts/f.woff2") format("woff2"); } b { color: red }</style>
</head><body><script type="module" src="js/early.js"></script><img src="/media/a.png"><script type="module" src="js/app.js"></script></body>`;
const FILES = {
  "index.html": PAGE, "session.css": `@font-face { src: url("vendor/fonts/f.woff2") } a { background: url(/media/a.png) }`,
  "js/app.js": `import { b } from "./b.js"; import { shared } from "./early.js"; import * as lib from "../vendor/three.module.js"; import("./later.js"); console.log(shared, lib.three); const w = new Worker(new URL("./job.js", import.meta.url), { type: "module" });
fetch("/api/track/current"); fetch("/api/sim/current"); const m = (n) => \`/models/\${n}.glb\`; console.log(b, w, m("car"), "/media/a.png", new URL("../data/list.json", import.meta.url).href);`,
  "js/early.js": `import { b } from "./b.js"; export const shared = { b, only: "once" };`, "js/b.js": `export const b = "bee";`, "js/later.js": `console.log("/media/a.png");`, "js/job.js": `import { b } from "./b.js"; postMessage(b);`,
  "media/a.png": "picture", "data/list.json": "[]", "models/car.glb": "model", "vendor/fonts/f.woff2": "font", "vendor/lib.js": "export {};", "vendor/three.module.js": `export const three = "the library";`,
  "house/.gitignore": "*", "house/x-y.json": "{}", "archive/index.json": "{}", "archive/0123/track.bin": "track track track track",
  _headers: "/*",
};

describe("the build", () => {
  let dir, from, to, assets;
  const write = (root, files) => { for (const [name, text] of Object.entries(files)) { const path = join(root, name); mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); } };
  const make = (more = {}) => build({ from, to, assets, ...more });
  const text = (url) => readFileSync(join(to, url), "utf8");
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "apex-build-")); [from, to, assets] = ["public", "dist", "assets"].map((d) => join(dir, d)); write(from, FILES); write(assets, { "track.bin": "the track", "sim_wasm.bin": "the kernel" }); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("leads every address to a file that exists, and names the circuit by its hash", async () => {
    const made = await make(), page = text("index.html"), hash = (t) => fnv1a64(new TextEncoder().encode(t)).toString(16).padStart(16, "0");
    expect(made.circuit).toEqual({ track: hash("the track"), sim: hash("the kernel") });
    const all = [page, ...made.files.filter((f) => /\.(js|css)$/.test(f)).map(text)].join("\n");
    const addresses = [...all.matchAll(/\/(?:b|f)\/[\w./-]+\.\w+/g)].map((m) => m[0]).filter((a) => !a.endsWith(".map"));
    expect(addresses.length).toBeGreaterThan(5);
    for (const a of addresses) expect(existsSync(join(to, a)), a).toBe(true);
    expect(all).toMatch(/\/f\/[0-9a-f]{10}\/models\/\$\{/); // names that the code puts together
    expect(all).not.toMatch(/["'`(](\.\.)?\/?(media|models|data|vendor\/fonts)\//);
    expect(all).toMatch(/new URL\("\/f\/[0-9a-f]{10}\/data\/list\.json",import\.meta\.url\)/);
    expect(page).toContain(`globalThis.apexCircuit={"track":"/api/track/${made.circuit.track}","sim":"/api/sim/${made.circuit.sim}"}`);
    expect(all).toContain('globalThis.apexCircuit?.track??"/api/track/current"');
    expect(all).not.toMatch(/"\.\/[\w-]+\.js",\s*import\.meta\.url/);
    expect(page.match(/rel="modulepreload"/g)).toHaveLength(made.first.length);
    expect(page).not.toContain('src="js/app.js"');
  });

  it("asks for few files: one for each script of the page, one for the library, one for all typefaces", async () => {
    const made = await make(), page = text("index.html"), code = made.files.filter((f) => /^\/b\/.*\.js$/.test(f));
    expect(made.first.map((f) => f.url.replace(/-\w+\.js$/, ""))).toEqual(["/b/three.module", "/b/early", "/b/app"]);
    expect(code).toHaveLength(4); // and the worker, which is asked for when it is needed
    // What two scripts share exists once, or each would have its own copy of its state
    expect(code.filter((f) => text(f).includes('"once"'))).toHaveLength(1);
    expect(code.filter((f) => text(f).includes('"the library"'))).toHaveLength(1);
    const app = text(made.first[2].url);
    for (const { url } of made.first.slice(0, 2)) expect(app).toContain(`from"${url}"`);
    const fonts = page.match(/\/b\/fonts-\w+\.css/)[0];
    expect(text(fonts)).toContain(`url(data:font/woff2;base64,${Buffer.from("font").toString("base64")})`);
    expect(page).not.toContain("@font-face"); expect(page).toContain("b { color: red }");
    expect(page.indexOf(fonts)).toBeGreaterThan(page.indexOf('type="module"'));
  });

  it("sends a returning visitor nothing new but the page when only the circuit has changed", async () => {
    const before = (await make()).files.filter((f) => !f.endsWith(".map")), page = text("index.html");
    write(assets, { "track.bin": "the next track" });
    const after = (await make()).files.filter((f) => !f.endsWith(".map"));
    expect(after).toEqual(before); expect(text("index.html")).not.toBe(page);
  });

  it("packs models only for a game that unpacks them, and then under another name", async () => {
    const model = (files) => files.find((f) => f.endsWith("car.glb")), plain = model((await make()).files);
    expect(text(plain)).toBe("model");
    write(from, { "js/assets.js": `import { fetchPacked } from "./packed.js"; fetchPacked("/models/car.glb");`, "js/packed.js": "export const fetchPacked = fetch;" });
    const packed = model((await make()).files);
    expect(packed).not.toBe(plain);
    expect(gunzipSync(readFileSync(join(to, packed))).toString()).toBe("model");
    expect(text("models/car.glb")).toBe("model");
  });

  it("starts only the models the page needs, at the same hashed URLs the loader uses", async () => {
    write(from, {
      "js/load-meter.js": 'export const FILES = ["models/car.glb", "media/a.png", "models/missing.glb"];',
      "models/later.glb": "extra",
    });
    const { files } = await make(), page = text("index.html");
    const models = [...page.matchAll(/<link rel="preload" as="fetch" crossorigin fetchpriority="low" href="([^"]+)">/g)];
    expect(models.map((m) => m[1])).toEqual([files.find((f) => f.endsWith("/models/car.glb"))]);
    expect(page).toContain('"assets":12');
  });

  it("changes the name of what changed and nothing else", async () => {
    const name = (files, part) => files.find((f) => f.includes(part)), before = (await make()).files;
    write(from, { "media/a.png": "another picture" });
    const after = (await make()).files;
    expect(name(after, "a.png")).not.toBe(name(before, "a.png"));
    expect(name(after, "car.glb")).toBe(name(before, "car.glb"));
    expect(name(after, "job-")).toBe(name(before, "job-"));
    expect((await make()).files).toEqual(after);
  });

  it("keeps the old addresses, packs old circuits and works without a staged one", async () => {
    rmSync(assets, { recursive: true });
    expect((await make()).circuit).toBeNull();
    for (const old of ["js/app.js", "media/a.png", "models/car.glb", "session.css", "house/x-y.json", "_headers"]) expect(text(old)).toBe(FILES[old]);
    expect(gunzipSync(readFileSync(join(to, "archive/0123/track.bin"))).toString()).toBe(FILES["archive/0123/track.bin"]);
    expect(readdirSync(join(to, "house"))).toEqual(["x-y.json"]);
    expect(text("index.html")).not.toContain("/api/track/");
  });

  it("takes over the files of the build that is live, and goes on without them", async () => {
    await make();
    const old = Object.fromEntries(["b/builds.json", ...JSON.parse(text("b/builds.json")).builds[0].files.map((f) => f.slice(1))].map((f) => [f, readFileSync(join(to, f))]));
    const server = createServer((q, r) => { const f = old[q.url.slice(1)]; r.writeHead(f ? 200 : 404); r.end(f); });
    await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
    try {
      write(from, { "js/b.js": `export const b = "wasp";` });
      const made = await make({ keep: `http://127.0.0.1:${server.address().port}` }), code = Object.keys(old).filter((f) => f.endsWith(".js"));
      for (const f of code) expect(existsSync(join(to, f)), f).toBe(true);
      expect(made.kept.length).toBeGreaterThan(0);
      expect(JSON.parse(text("b/builds.json")).builds).toHaveLength(2);
    } finally { await new Promise((done) => server.close(done)); }
    const alone = await make({ keep: "http://127.0.0.1:1" });
    expect(alone.kept).toEqual([]);
  });

  it("is deployed with its storage: no binding has slipped below a heading of wrangler.toml", () => {
    const lines = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8").split(/\r?\n/), heading = lines.findIndex((l) => l.startsWith("["));
    for (const key of ["name", "main", "compatibility_date", "kv_namespaces"]) {
      const at = lines.findIndex((l) => l.startsWith(`${key} = `));
      expect(at, key).toBeGreaterThanOrEqual(0);
      expect(at, key).toBeLessThan(heading);
    }
    // Cloudflare refuses the whole deploy on the free plan when a CPU limit is set.
    expect(lines).not.toContain("[limits]");
  });

  it("stops when the page has no program", async () => {
    write(from, { "index.html": "<head></head>" });
    await expect(make()).rejects.toThrow("no module script");
  });
});
