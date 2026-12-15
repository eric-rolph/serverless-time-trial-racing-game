#!/usr/bin/env node
// Loopback-only practice for the browser client. No npm packages or Worker
// credentials required. Run from anywhere with node tools/practice.mjs --open.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const host = "127.0.0.1";
const worker = fileURLToPath(new URL("../worker/", import.meta.url));
const referee = "https://sttr-referee.ericrolph.workers.dev";
const mime = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json", ".txt": "text/plain; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp",
  ".avif": "image/avif", ".svg": "image/svg+xml", ".woff2": "font/woff2",
  ".glb": "model/gltf-binary", ".wasm": "application/wasm",
};

async function download(path) {
  const response = await fetch(referee + path, {
    redirect: "error", signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function loadAssets() {
  let track, sim;
  try {
    track = await readFile(join(worker, "assets", "track.bin"));
    sim = await readFile(join(worker, "assets", "sim.wasm"));
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    // A clean checkout excludes worker/assets. Fetch a matching pair once
    // instead of mixing a staged file with a potentially newer deployment.
    console.log("Loading the current circuit and physics from the public referee…");
    try {
      [track, sim] = await Promise.all([download("/api/track/current"), download("/api/sim/current")]);
    } catch (error) {
      throw new Error(`Download failed (${error.message}). Check your connection or put track.bin and sim.wasm in worker/assets/.`);
    }
  }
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
    help: { type: "boolean", short: "h" },
  } });
  if (values.help) return console.log("node tools/practice.mjs [--open] [--port 8788]");
  if (!/^\d+$/.test(values.port) || Number(values.port) > 65535) throw new Error("Port must be 0 to 65535.");

  const files = new Map();
  await indexPublic(files, join(worker, "public"));
  const { track, sim } = await loadAssets();
  const circuits = new Map([["/api/track/current", track]]);
  for (const layout of ["club", "gp"]) {
    const file = new URL(`../assets/tracks/${layout}/track.bin`, import.meta.url);
    const bytes = await readFile(file);
    if (bytes.toString("ascii", 0, 4) !== "STRK") throw new Error(`Invalid practice track: ${layout}`);
    circuits.set("/api/practice/" + layout, bytes);
  }
  const server = createServer(async (req, res) => {
    const send = (status, body, type = "text/plain; charset=utf-8") => {
      res.writeHead(status, {
        "Content-Type": type, "Content-Length": Buffer.byteLength(body),
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "X-Apex-Practice": "1",
      });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, "Practice is read-only");
    let path;
    try { path = decodeURIComponent(req.url.split("?", 1)[0]); }
    catch { return send(400, "Bad path"); }
    if (circuits.has(path)) return send(200, circuits.get(path), "application/octet-stream");
    if (path === "/api/sim/current") return send(200, sim, "application/wasm");
    if (path === "/api/leaderboard") return send(200, '{"entries":[]}', "application/json");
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
