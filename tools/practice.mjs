#!/usr/bin/env node
// Loopback-only practice for the browser client. No npm packages or Worker
// credentials required. Run from anywhere with node tools/practice.mjs --open.
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { fnv1a64 } from "../worker/public/js/track.js";
import { WORLD_LAYOUT_VERSION } from "../worker/public/js/world-colliders.js";

const host = "127.0.0.1";
const worker = fileURLToPath(new URL("../worker/", import.meta.url));

const mime = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json", ".txt": "text/plain; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp",
  ".avif": "image/avif", ".svg": "image/svg+xml", ".woff2": "font/woff2",
  ".glb": "model/gltf-binary", ".wasm": "application/wasm",
};

async function loadAssets(trackFile) {
  let track, sim;
  try {
    track = await readFile(join(worker, "assets", "track.bin"));
    sim = await readFile(join(worker, "assets", "sim.wasm"));
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    // A clean checkout can drive without fetching code from a deployment.
    // This pinned practice pair is independent of the weekly referee.
    track = await readFile(new URL("../assets/tracks/week-902651/track.bin", import.meta.url));
    sim = await readFile(new URL("../assets/practice/ar01.wasm", import.meta.url));
  }
  if (trackFile) track = await readFile(trackFile);
  if (track.toString("ascii", 0, 4) !== "STRK" || !WebAssembly.validate(sim)) {
    throw new Error("Invalid track.bin or sim.wasm. Check the practice assets.");
  }
  return { track, sim };
}

// Index only ordinary public files. Requests look up exact URL keys and
// never become filesystem paths, even on Windows or with encoded slashes.
async function indexPublic(files, dir, prefix = "/") {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const file = join(dir, entry.name);
    const url = prefix + entry.name;
    if (entry.isDirectory()) await indexPublic(files, file, url + "/");
    else if (entry.isFile()) files.set(url, file);
  }
}

/**
 * Reuse the staged set when all laps match this car, layout and circuit.
 * Otherwise generate on demand once per layout and keep the local cache.
 */
function houseLaps(sim, tracks, files) {
  const hex = (n) => n.toString(16).padStart(16, "0"), kernel = hex(fnv1a64(sim)), folder = join(tmpdir(), "apex-house-laps", "w" + WORLD_LAYOUT_VERSION);
  const known = new Map(tracks.map((bytes) => [hex(fnv1a64(bytes)), bytes])), jobs = new Map();
  const staged = new Map();
  const hasSet = async base => {
    const src = files.get("/house/" + base + ".json");
    if (!src) return false;
    try {
      const h = JSON.parse(await readFile(src, "utf8"));
      return h.v === 1 && h.layout === WORLD_LAYOUT_VERSION && h.track + "-" + h.sim === base &&
        ["author", "gold", "silver", "bronze"].every(m =>
          h.laps.some(l => l.medal === m) && files.has("/house/" + base + "-" + m + ".lap"));
    } catch { return false; }
  };
  let last = Promise.resolve();
  const drive = async (bytes) => {
    const input = join(await mkdtemp(join(tmpdir(), "apex-track-")), "track.bin");
    await writeFile(input, bytes);
    await writeFile(input + ".wasm", sim);
    const child = spawn(process.execPath, [fileURLToPath(new URL("house_laps.mjs", import.meta.url)), input, "--wasm", input + ".wasm", "--out", folder], { stdio: "ignore", windowsHide: true });
    await once(child, "exit");
  };
  return {
    kernel,
    /** One of the files, by the name the referee would give it, or null. */
    async file(name) {
      if (!/^[0-9a-f]{16}-[0-9a-f]{16}(-\w+\.lap|\.json)$/.test(name) || name.slice(17, 33) !== kernel) return null;
      const track = known.get(name.slice(0, 16)), read = () => readFile(join(folder, name)).catch(() => null);
      const base = name.slice(0, 33), src = files.get("/house/" + name);
      if (track && src) {
        if (!staged.has(base)) staged.set(base, hasSet(base));
        if (await staged.get(base)) return readFile(src).catch(() => null);
      }
      let body = await read();
      if (!body && track) {
        if (!jobs.has(track)) jobs.set(track, last = last.then(() => drive(track)).catch(() => {}));
        await jobs.get(track);
        body = await read();
      }
      return body;
    },
  };
}

function openBrowser(url) {
  const [command, ...args] = process.platform === "win32"
    ? ["rundll32.exe", "url.dll,FileProtocolHandler", url]
    : [process.platform === "darwin" ? "open" : "xdg-open", url];
  const child = spawn(command, args, { stdio: "ignore", windowsHide: true });
  child.on("error", () => console.warn(`Open ${url} in your browser.`));
  child.unref();
}

async function main() {
  const { values } = parseArgs({ options: {
    open: { type: "boolean" }, port: { type: "string", default: "8788" },
    track: { type: "string" }, sim: { type: "string" }, dir: { type: "string", default: "public" }, visitor: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  } });
  if (values.help) {
    return console.log("node tools/practice.mjs [--open] [--port 8788] [--track path/to/track.bin] [--sim path/to/sim.wasm]\n" +
      "  --dir dist   serve worker/dist, the bundled build, instead of worker/public\n" +
      "  --visitor    behave as the public site does: no local tools, and no referee to post a lap to");
  }
  if (!/^\d+$/.test(values.port) || Number(values.port) > 65535) throw new Error("Port must be 0 to 65535.");

  const files = new Map();
  await indexPublic(files, join(worker, values.dir));
  const loaded = await loadAssets(values.track), track = loaded.track;
  const sim = values.sim ? await readFile(values.sim) : loaded.sim;
  // A bundled page knows the same hashes as the deployed referee. Preserve
  // the old local best-lap keys when serving an unbundled practice checkout.
  const page = await readFile(files.get("/index.html"), "utf8");
  const packaged = page.includes("globalThis.apexCircuit=");
  const circuits = new Map([["/api/track/current", track]]);
  for (const layout of ["club", "gp"]) {
    const file = new URL(`../assets/tracks/${layout}/track.bin`, import.meta.url);
    const bytes = await readFile(file);
    if (bytes.toString("ascii", 0, 4) !== "STRK") throw new Error(`Invalid practice track: ${layout}`);
    circuits.set("/api/practice/" + layout, bytes);
  }
  const house = houseLaps(sim, [...circuits.values()], files), trackHash = fnv1a64(track).toString(16).padStart(16, "0");
  const build = packaged ? house.kernel : createHash("sha256").update(sim).digest("hex").slice(0, 16);
  circuits.set(`/api/track/${trackHash}`, track);
  // Explicit local files take precedence over a package's pinned pair.
  // Only overrides on this loopback server need the local API fallback.
  const override = packaged && (values.track || values.sim)
    ? page.replace(/<script>globalThis\.apexCircuit=[^<]*<\/script>/, "")
      .replace(/<link rel="preload" as="fetch" crossorigin href="\/f\/[0-9a-f]{16}\/(track\.bin|sim\.wasm)">/g, "")
    : null;
  const server = createServer(async (req, res) => {
    const send = (status, body, type = "text/plain; charset=utf-8") => {
      res.writeHead(status, {
        "Content-Type": type, "Content-Length": Buffer.byteLength(body),
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "X-Sim-Hash": build, ...(values.visitor ? {} : { "X-Apex-Practice": "1" }),
      });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, "Practice is read-only");
    let path;
    try { path = decodeURIComponent(req.url.split("?", 1)[0]); }
    catch { return send(400, "Bad path"); }
    if (override && (path === "/" || path === "/index.html")) return send(200, override, mime[".html"]);
    if (circuits.has(path)) return send(200, circuits.get(path), "application/octet-stream");
    if (path === "/api/sim/current" || path === `/api/sim/${house.kernel}`) return send(200, sim, "application/wasm");
    if (path === "/api/leaderboard") return send(200, '{"entries":[]}', "application/json");
    if (path === "/api/session") {
      return send(200, JSON.stringify({ token: "practice", sid: "practice", issuedAtMs: Date.now(), track: "practice", sim: build }), "application/json");
    }
    if (path.startsWith("/house/")) {
      // The page knows this kernel by the name under which it has stored its best laps here
      const body = await house.file(path.slice(7).replace(build, house.kernel));
      if (!body) return send(404, "Not found");
      return path.endsWith(".json") ? send(200, body.toString().replace(`"sim":"${house.kernel}"`, `"sim":"${build}"`), "application/json")
        : send(200, body, "application/octet-stream");
    }
    if (path === "/favicon.ico") return send(204, "");
    const file = files.get(path === "/" ? "/index.html" : path);
    if (!file) return send(404, "Not found");
    try { send(200, await readFile(file), mime[extname(file)] || "application/octet-stream"); }
    catch { send(404, "Not found"); }
  });
  try {
    server.listen(Number(values.port), host);
    await once(server, "listening");
  } catch (err) {
    if (err.code !== "EADDRINUSE") throw err;
    console.log(`Port ${values.port} is busy. Selecting a free port.`);
    server.listen(0, host);
    await once(server, "listening");
  }
  const url = `http://${host}:${server.address().port}/`;
  console.log(`APEX local practice   ${url}\nLaps stay in this browser. Press Ctrl+C to stop.`);
  if (values.open) openBrowser(url);
}

main().catch((err) => {
  console.error(`Practice could not start. ${err.message}`);
  process.exitCode = 1;
});
