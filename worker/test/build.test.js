// What goes to the edge: a few files with a hash in their names, and every address in them leads somewhere.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { build } from "../build.mjs";
import { computeLeaderboardDigest } from "../src/integrity.ts";
import { WORLD_LAYOUT_VERSION } from "../public/js/world-colliders.js";
import { fnv1a64 } from "../public/js/track.js";

const PAGE = `<!doctype html><head>
<link rel="modulepreload" href="/js/app.js">
<link rel="stylesheet" href="session.css"><style>@font-face { font-family: F; src: url("vendor/fonts/f.woff2") format("woff2"); } b { color: red }</style>
</head><body><script type="module" src="js/early.js"></script><img src="/media/a.png"><script type="module" src="js/app.js"></script></body>`;
const FILES = {
  "index.html": PAGE, "session.css": `@font-face { src: url("vendor/fonts/f.woff2") } a { background: url(/media/a.png) }`,
  "js/app.js": `import { b } from "./b.js"; import { shared } from "./early.js"; import * as lib from "../vendor/three.module.js"; import("./later.js"); console.log(shared, lib.three); const w = new Worker(new URL("./job.js", import.meta.url), { type: "module" });
fetch(globalThis.apexCircuit?.track ?? "/api/track/current"); fetch(globalThis.apexCircuit?.sim ?? "/api/sim/current"); const m = (n) => \`/models/\${n}.glb\`; console.log(b, w, m("car"), "/media/a.png", new URL("../data/list.json", import.meta.url).href);`,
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

  it("only embeds a fixed secure private relay when configured", async () => {
    await make();
    expect(text("index.html")).not.toContain("apexRelay");
    expect(text("index.html")).toContain("apexNoHouse=true");
    await make({ relay: "wss://example.com/duel" });
    expect(text("index.html")).toContain('globalThis.apexRelay="wss://example.com/duel"');
    for (const relay of ["ws://example.com/duel", "wss://example.com/duel?t=secret", "wss://someone@example.com/duel"]) {
      await expect(make({ relay })).rejects.toThrow("fixed");
    }
  });

  it("bundles a static driver roster and changes the app address when the roster changes", async () => {
    const app = 'import r from "../data/rivals.json" with {type:"json"}; console.log(r.drivers);';
    const roster = async name => {
      write(from, { "js/app.js": app, "data/rivals.json": JSON.stringify({ drivers:[name] }) });
      const made = await make();
      const entry = made.first.find(f => f.url.startsWith("/b/app-")).url;
      expect(text(entry)).toContain(name);
      expect(text(entry)).not.toContain("rivals.json");
      return entry;
    };
    const initial = await roster("First starter");
    expect(await roster("Reserve driver")).not.toEqual(initial);
  });

  it("gives the native client the solid things of the circuit, packed like those of the referee", async () => {
    write(from, { "js/world-colliders.js": "export const buildWorldColliders = (track) => [track.length]; export const packWorldColliders = ([n]) => new Uint8Array(n).fill(7);" });
    const made = await make();
    expect([...readFileSync(join(to, `native/${made.circuit.track}.world`))]).toEqual(Array(9).fill(7)); // "the track"
  });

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
    const circuit = JSON.parse(page.match(/globalThis\.apexCircuit=([^<]+)/)[1]);
    expect(circuit).toEqual({ track: `/f/${made.circuit.track}/track.bin`, sim: `/f/${made.circuit.sim}/sim.wasm`,
      trackHash: made.circuit.track, simHash: made.circuit.sim });
    expect(text(circuit.track)).toBe("the track");
    expect(text(circuit.sim)).toBe("the kernel");
    for (const url of [circuit.track, circuit.sim]) {
      expect(made.files).toContain(url);
      expect(page).toContain(`<link rel="preload" as="fetch" crossorigin href="${url}">`);
    }
    expect(page).not.toContain("/api/");
    expect(all).toContain('globalThis.apexCircuit?.track??"/api/track/current"');
    expect(all).not.toMatch(/"\.\/[\w-]+\.js",\s*import\.meta\.url/);
    expect(page.match(/rel="modulepreload"/g)).toHaveLength(made.first.length);
    expect(page).not.toContain('src="js/app.js"');
  });

  describe("the inlined entry recovery", () => {
    afterEach(() => vi.useRealTimers());
    const script = () => new Response("export {}", { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
    async function page() {
      const [library, meter, app] = (await make()).first.map(f => f.url), html = text("index.html");
      const code = html.match(/<script id="entry-recovery">([^]*?)<\/script>/)[1];
      expect(html.indexOf(code)).toBeLessThan(html.indexOf('rel="modulepreload"'));
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const fetch = vi.fn(async () => script()), reload = vi.fn(), history = {
        state: { round: 5 }, replaceState: vi.fn(function (state) { this.state = state; }),
      };
      const button = { hidden: true }, status = {}, nodes = {
        "#statusText": status, "#tryAgain": button, "#status": {}, "#loadBar": { classList: new Set() },
      };
      function open() {
        const handlers = new Map();
        runInNewContext(code, {
          fetch, AbortSignal, history, location: { reload }, setTimeout, clearTimeout,
          addEventListener: (type, fn) => handlers.set(type, fn), removeEventListener: type => handlers.delete(type),
          document: { querySelector: key => nodes[key] },
        });
        return (type = "error", url = app, tagName = "SCRIPT") => handlers.get(type)?.({
          type, target: { tagName, type: "module", rel: tagName === "LINK" ? "modulepreload" : "", getAttribute: () => url },
        });
      }
      return { library, meter, app, history, fetch, reload, button, status, emit: open(), open };
    }

    it("repairs the exact failed modules, then starts a fresh graph at most once", async () => {
      const { emit, open, fetch, reload, history, library, meter, status } = await page();
      emit("error", library, "LINK");
      emit("error", meter);
      emit("error", "/b/other.js", "LINK");
      emit();
      fetch.mockResolvedValueOnce(new Response("missing", { status: 404 }));
      await vi.advanceTimersByTimeAsync(1999);
      expect(fetch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(8000);
      expect(reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([library, meter, library]);
      expect(fetch.mock.calls[0][1]).toMatchObject({ cache: "reload", mode: "same-origin", redirect: "error", referrerPolicy: "no-referrer" });
      expect(reload).toHaveBeenCalledTimes(1);
      open()(); // the second document also rejects its module, despite successful probes
      await vi.runAllTimersAsync();
      expect(status.textContent).toMatch(/unavailable/);
      expect(history.replaceState.mock.calls.map(([, ...args]) => args)).toEqual([[""], [""]]); // never rewrite the URL
      expect(history.state).toEqual({ round: 5 });
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it("stops after three failed checks and leaves a working retry even without the meter", async () => {
      const { emit, fetch, reload, status, button, app } = await page();
      fetch.mockResolvedValueOnce(new Response("page", { headers: { "Content-Type": "text/html" } }))
        .mockResolvedValueOnce(new Response("", { headers: { "Content-Type": "application/javascript" } }))
        .mockRejectedValueOnce(Error("offline"));
      emit();
      await vi.runAllTimersAsync();
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([app, app, app]);
      expect(button).toMatchObject({ hidden: false, disabled: false });
      expect(status.textContent).toMatch(/unavailable/);
      expect(reload).not.toHaveBeenCalled();
      await button.onclick();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it("won't navigate on an interrupted transfer or automatically reload if history is blocked", async () => {
      const { emit, fetch, button, reload, history } = await page();
      history.replaceState.mockImplementation(() => { throw Error("denied"); });
      fetch.mockResolvedValueOnce({ status: 200, headers: script().headers, arrayBuffer: () => Promise.reject(Error("connection lost")) });
      emit();
      await vi.runAllTimersAsync();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(reload).not.toHaveBeenCalled();
      await button.onclick();
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it("leaves a running game alone and cancels checks when leaving the page", async () => {
      const { emit, open, app, fetch, reload } = await page();
      emit("error", app, "LINK");
      emit("error", app, "WINDOW");
      emit("load");
      emit();
      const other = open();
      other();
      await vi.advanceTimersByTimeAsync(10);
      other("pagehide");
      await vi.runAllTimersAsync();
      expect(fetch).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
    });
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

  it("runs the published kernel under the referee's identity without custom response headers", async () => {
    const bytes = readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url));
    write(assets, { "sim.wasm": bytes, "sim_wasm.bin": bytes });
    await make();
    const circuit = JSON.parse(text("index.html").match(/globalThis\.apexCircuit=([^<]+)/)[1]);
    const fetchStatic = vi.fn(async url => new Response(readFileSync(join(to, url)), { headers: { "Content-Type": "application/wasm" } }));
    vi.stubGlobal("apexCircuit", circuit);
    vi.stubGlobal("fetch", fetchStatic);
    try {
      const { Sim } = await import("../public/js/sim.js");
      const car = await Sim.load();
      expect(car.e.sim_abi_version()).toBe(1);
      expect(Sim.build).toBe(fnv1a64(bytes).toString(16).padStart(16, "0"));
      expect(fetchStatic.mock.calls.map(([url]) => url)).toEqual([circuit.sim]);
    } finally { vi.unstubAllGlobals(); }
  });

  it("rejects divergent browser and referee kernels before publishing", async () => {
    write(assets, { "sim.wasm": "another kernel" });
    await expect(make()).rejects.toThrow("browser and referee physics builds differ");
  });

  it("only changes the page and the track file when the circuit rotates", async () => {
    const before = (await make()).files.filter((f) => !f.endsWith(".map")), page = text("index.html");
    write(assets, { "track.bin": "the next track" });
    const after = (await make()).files.filter((f) => !f.endsWith(".map"));
    expect(after.filter(f => !before.includes(f))).toEqual([expect.stringMatching(/\/track\.bin$/)]);
    expect(before.filter(f => !after.includes(f))).toEqual([expect.stringMatching(/\/track\.bin$/)]);
    expect(text("index.html")).not.toBe(page);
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

  it("publishes dated standings only from the same event and retains no private columns", async () => {
    const { circuit } = await make();
    const event = circuit.track + "-" + circuit.sim + "-w" + WORLD_LAYOUT_VERSION;
    const entries = [{ pubkey: "a".repeat(64), name: "Ann", ticks: 34000, ms: 85000, mac: "internal" }];
    const digest = await computeLeaderboardDigest(event, entries);
    const server = createServer((q, r) => {
      if (q.url !== "/api/leaderboard?track=" + circuit.track) { r.writeHead(404); return r.end(); }
      r.writeHead(200, { "x-leaderboard-root": digest });
      r.end(JSON.stringify({ event, live: circuit, digest, entries, generatedAtMs: Date.now() }));
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const keep = "http://127.0.0.1:" + server.address().port;
      const made = await make({ keep });
      const path = made.files.find(f => f.endsWith("/standings.json"));
      expect(path).toMatch(/^\/f\/[0-9a-f]+\/standings\.json$/);
      expect(text("index.html")).toContain("globalThis.apexBoard=" + JSON.stringify(path));
      expect(JSON.parse(text(path))).toMatchObject({ event, entries: [{ name: "Ann" }] });
      expect(text(path)).not.toContain("internal");
      write(assets, { "track.bin": "new circuit" });
      await make({ keep });
      expect(text("index.html")).not.toContain("apexBoard");
    } finally { await new Promise(resolve => server.close(resolve)); }
  });

  it("takes over the files of the build that is live, and goes on without them", async () => {
    await make();
    const old = Object.fromEntries(["b/builds.json", ...JSON.parse(text("b/builds.json")).builds[0].files.map((f) => f.slice(1))].map((f) => [f, readFileSync(join(to, f))]));
    const server = createServer((q, r) => { const f = old[q.url.slice(1)]; r.writeHead(f ? 200 : 404); r.end(f); });
    await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
    try {
      write(from, { "js/b.js": `export const b = "wasp";` });
      write(assets, { "track.bin": "different track", "sim_wasm.bin": "different kernel" });
      const made = await make({ keep: `http://127.0.0.1:${server.address().port}` }), code = Object.keys(old).filter((f) => f.endsWith(".js"));
      for (const f of code) expect(existsSync(join(to, f)), f).toBe(true);
      for (const f of Object.keys(old).filter(f => /\/(sim\.wasm|track\.bin)$/.test(f))) {
        expect(made.kept).toContain("/" + f);
        expect(readFileSync(join(to, f))).toEqual(old[f]);
      }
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
