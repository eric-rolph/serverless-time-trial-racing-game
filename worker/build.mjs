#!/usr/bin/env node
// Turns public/ into dist/, which is what goes to the edge: a few minified bundles instead of 60 modules, every file
// that can change under a name with a hash of its content, and source maps beside them. wrangler runs this by itself
// before a deploy. Development needs none of it: tools/practice.mjs serves public/ as it is.
//
//   node build.mjs [--keep https://site]
//
// --keep also takes over the hashed files of the build that is live now. Whoever has that page open can then still load
// the parts it fetches later, such as the replay worker.
import { createHash } from "node:crypto";
import { publishedBoard } from "./static-board.mjs";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import * as esbuild from "esbuild";
import { mobilePictures } from "./mobile-assets.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const OLD_BUILDS = 1; // how many builds before this one stay loadable
const BY_NAME = new Set(["js", "vendor", "house", "archive"]); // these keep their paths
const LIBRARY = "vendor/three.module.js"; // a bundle of its own: it stays in the browser when the game changes
const KINDS = { ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf" };

const short = (data) => createHash("sha256").update(data).digest("hex").slice(0, 10);
const walk = (dir) => readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.name.startsWith(".") ? [] : e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])).sort();

/** Use exactly the referee's bytes. Unstaged development builds still use the local practice endpoints. */
function stagedCircuit(assets, to) {
  const track = join(assets, "track.bin"), sim = join(assets, "sim_wasm.bin"), kernel = join(assets, "sim.wasm");
  if (!existsSync(track) && !existsSync(sim) && !existsSync(kernel)) return null;
  const publish = (name, bytes) => {
    const hash = fnv(bytes), dir = join(to, "f", hash);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), bytes);
    return hash;
  };
  const bytes = readFileSync(sim);
  if (existsSync(kernel) && !bytes.equals(readFileSync(kernel))) throw new Error("The browser and referee physics builds differ");
  return { track: publish("track.bin", readFileSync(track)), sim: publish("sim.wasm", bytes) };
}
function fnv(bytes) { // FNV-1a 64 as in src/protocol.ts, in two halves because this runs over a megabyte
  let high = 0xcbf29ce4, low = 0x84222325;
  for (const b of bytes) {
    low = (low ^ b) >>> 0;
    const l = low * 0x1b3; // the prime is 2^40 + 0x1b3
    high = (Math.imul(high, 0x1b3) + Math.floor(l / 2 ** 32) + (low << 8)) >>> 0;
    low = l >>> 0;
  }
  return high.toString(16).padStart(8, "0") + low.toString(16).padStart(8, "0");
}

export async function build({ from = join(root, "public"), to = join(root, "dist"), assets = join(root, "assets"), keep = "", relay = "", say = () => {} } = {}) {
  from = resolve(from);
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true, filter: (f) => !basename(f).startsWith(".") });

  // ---- pictures, models and fonts: one hash for each folder, because the code puts some names together itself
  // The edge packs text on its way but not models. They are packed here once the game unpacks them (js/packed.js).
  const loader = join(from, "js/assets.js"), packs = existsSync(loader) && /from\s*["']\.\/packed\.js["']/.test(readFileSync(loader, "utf8"));
  const folders = new Map();
  const addFolder = (name) => {
    const files = walk(join(from, name)), models = packs ? files.filter((f) => f.endsWith(".glb")) : [];
    const hash = short(Buffer.concat([...files.map((f) => Buffer.concat([Buffer.from(relative(from, f)), readFileSync(f)])), Buffer.from(models.length ? "packed" : "")]));
    cpSync(join(from, name), join(to, "f", hash, name), { recursive: true });
    for (const f of models) writeFileSync(join(to, "f", hash, relative(from, f)), gzipSync(readFileSync(f), { level: 9 }));
    folders.set(name, `/f/${hash}/${name}/`);
  };
  for (const e of readdirSync(from, { withFileTypes: true })) if (e.isDirectory() && !BY_NAME.has(e.name)) addFolder(e.name);
  if (existsSync(join(from, "vendor/fonts"))) addFolder("vendor/fonts");
  const mobile = await mobilePictures(from, to, folders.get("textures"));
  const circuit = stagedCircuit(assets, to);
  // The native client cannot build the solid things beside the road itself, so it gets the list the referee drives with.
  const solids = join(from, "js/world-colliders.js");
  if (circuit && existsSync(solids)) {
    const { buildWorldColliders, packWorldColliders } = await import(pathToFileURL(solids).href);
    mkdirSync(join(to, "native"), { recursive: true });
    writeFileSync(join(to, "native", `${circuit.track}.world`), packWorldColliders(buildWorldColliders(readFileSync(join(assets, "track.bin")))));
  }
  const names = [...folders.keys()].sort((a, b) => b.length - a.length).join("|");
  /** "/models/x", "models/x" and "../models/x" at the start of a string, a template or a CSS url. */
  const rename = (text) => (names ? text.replace(new RegExp(`(["'\`(])(?:\\.\\./|/)?(${names})/`, "g"), (_, q, name) => q + folders.get(name)) : text);
  // ---- code. Workers and audio worklets load by address, so they are bundled first and their addresses written in
  const js = join(from, "js"), byAddress = /new URL\(\s*["']\.\/([\w-]+\.js)["']\s*,\s*import\.meta\.url\s*\)/g;
  const loose = new Set(walk(js).flatMap((f) => [...readFileSync(f, "utf8").matchAll(byAddress)].map((m) => m[1])));
  const addresses = new Map();
  const options = {
    bundle: true, format: "esm", target: "es2022", minify: true, sourcemap: true, outdir: join(to, "b"), entryNames: "[name]-[hash]",
    metafile: true, legalComments: "eof", logLevel: "error",
    plugins: [{
      name: "addresses",
      setup(b) {
        // Data URLs are already versioned by rename(). Resolve static JSON
        // imports at build time so a cold roster request cannot race scoring.
        b.onResolve({ filter: /^\/f\/[^/]+\/data\/[\w-]+\.json$/ }, ({ path }) =>
          path.startsWith(folders.get("data")) ? { path: join(to, path) } : undefined);
        b.onLoad({ filter: /\.js$/ }, ({ path }) => ({
          contents: rename(readFileSync(path, "utf8")).replace(byAddress, (all, file) =>
            (addresses.has(file) ? `new URL(${JSON.stringify(addresses.get(file))}, location.origin)` : all)),
          loader: "js",
        }));
      },
    }],
  };
  const outputOf = (result, entry) => Object.entries(result.metafile.outputs)
    .find(([, o]) => o.entryPoint && basename(o.entryPoint) === entry)[0];
  const urlOf = (file) => `/b/${basename(file)}`;
  for (const file of loose) {
    const made = await esbuild.build({ ...options, entryPoints: [join(js, file)] });
    addresses.set(file, urlOf(outputOf(made, file)));
  }

  // ---- the page: each of its module scripts becomes one bundle, whatever that script imports later included, because a
  // request costs more than those few bytes. Only the library and an earlier script that a later one shares stay apart.
  let html = readFileSync(join(from, "index.html"), "utf8");
  const scripts = [...html.matchAll(/<script type="module" src="\/?(js\/[\w-]+\.js)"><\/script>/g)].map((m) => m[1]);
  if (!scripts.length) throw new Error("index.html loads no module script");
  const apart = new Map(), first = [];
  const share = {
    name: "apart",
    setup(b) {
      b.onResolve({ filter: /\.js$/ }, ({ path, resolveDir, kind }) => {
        const url = kind === "entry-point" ? null : apart.get(join(resolveDir, path));
        return url ? { path: url, external: true } : null;
      });
    },
  };
  for (const file of [LIBRARY, ...scripts]) {
    if (!existsSync(join(from, file))) continue;
    const made = await esbuild.build({ ...options, plugins: [share, ...options.plugins], entryPoints: [join(from, file)] });
    const url = urlOf(outputOf(made, basename(file)));
    apart.set(join(from, file), url);
    first.push(url);
  }
  html = html.replace(/[ \t]*<link rel="modulepreload"[^>]*>\r?\n?/g, "");
  for (const s of scripts) html = html.replace(new RegExp(`src="/?${s.replaceAll(".", "\\.")}"`), `src="${apart.get(join(from, s))}"`);
  const sheet = (name, css) => {
    const file = `${name}-${short(css)}.css`;
    writeFileSync(join(to, "b", file), css);
    return `<link rel="stylesheet" href="/b/${file}">`;
  };
  const small = (css) => esbuild.transformSync(css, { loader: "css", minify: true }).code;
  html = html.replace(/<link rel="stylesheet" href="\/?([\w-]+\.css)">/g, (_, file) => sheet(file.slice(0, -4), small(rename(readFileSync(join(from, file), "utf8")))));
  // The typefaces of the page in one file instead of one request each, at the end so that the first picture need not wait
  let faces = "";
  html = html.replace(/<style>[^]*?<\/style>/g, (style) => style.replace(/@font-face\s*\{[^}]*\}/g, (face) => {
    const whole = face.replace(/url\(["']?\/?([\w./-]+)["']?\)/g, (address, file) => {
      const kind = KINDS[extname(file)], path = join(from, file);
      return kind && existsSync(path) ? `url(data:${kind};base64,${readFileSync(path).toString("base64")})` : address;
    });
    if (/url\((?!data:)/.test(whole)) return face;
    faces += whole;
    return "";
  }));
  if (faces) html = html.replace("</body>", `${sheet("fonts", small(faces))}\n</body>`);
  // The loading bar counts real bytes, and these are not the ones of the plain files
  const models = [];
  const list = join(from, "js/load-meter.js");
  if (existsSync(list)) {
    const { FILES, landFiles } = await import(pathToFileURL(list)), size = (f) => (existsSync(f) ? statSync(f).size : 0);
    const sizes = { code: 0, assets: 0, mobileAssets: 0 };
    for (const url of first) sizes.code += size(join(to, url));
    for (const f of [...FILES ?? [], ...landFiles?.("eifel") ?? []]) {
      const [folder, ...path] = f.split("/");
      const url = (folders.get(folder) ?? `/${folder}/`) + path.join("/");
      const bytes = size(join(to, url));
      sizes.assets += bytes;
      sizes.mobileAssets += mobile[url] ? size(join(to, mobile[url])) : bytes;
      if (bytes && f.endsWith(".glb")) models.push(url);
    }
    html = html.replace("</head>", `<script>globalThis.apexBytes=${JSON.stringify(sizes)}</script>\n</head>`);
  }
  const preload = first.map((url) => `<link rel="modulepreload" href="${url}">`);
  // The page must be able to report a failed rollout even when the load meter itself is missing.
  const entry = apart.get(join(js, "app.js"));
  if (entry) {
    const recovery = esbuild.transformSync(readFileSync(join(root, "entry-recovery.js"), "utf8"), {
      define: { ENTRY: JSON.stringify(entry), FILES: JSON.stringify(first) }, format: "iife", target: "es2022", minify: true,
    });
    preload.unshift(`<script id="entry-recovery">${recovery.code}</script>`);
  }
  if (relay) {
    const endpoint = new URL(relay);
    if (endpoint.protocol !== "wss:" || relay !== `wss://${endpoint.host}/duel`) throw Error("Use a fixed wss://host/duel relay URL");
    preload.push(`<script>globalThis.apexRelay=${JSON.stringify(endpoint.href)}</script>`);
  }
  if (Object.keys(mobile).length) preload.push(`<script>globalThis.apexMobilePictures=${JSON.stringify(mobile)}</script>`);
  if (circuit) {
    if (keep) {
      try {
        const board = await publishedBoard(keep, circuit);
        if (board) {
          const data = JSON.stringify(board);
          const path = `/f/${short(data)}/standings.json`;
          mkdirSync(dirname(join(to, path)), { recursive: true });
          writeFileSync(join(to, path), data);
          preload.push(`<script>globalThis.apexBoard=${JSON.stringify(path)}</script>`);
        }
      } catch { say("No matching standings snapshot. Live standings remain available on request."); }
    }
    const house = join(to, "house", `${circuit.track}-${circuit.sim}`);
    if (![".json", "-gold.lap", "-silver.lap", "-bronze.lap", "-author.lap"].every(suffix => existsSync(house + suffix))) {
      preload.push("<script>globalThis.apexNoHouse=true</script>");
    }
    // Keep the addresses out of the bundles so rotating a circuit only invalidates the page and track.
    // /f/ is immutable and retained for one previous deployment by --keep.
    const at = { track: `/f/${circuit.track}/track.bin`, sim: `/f/${circuit.sim}/sim.wasm`,
      trackHash: circuit.track, simHash: circuit.sim };
    preload.push(...[at.track, at.sim].map((u) => `<link rel="preload" as="fetch" crossorigin href="${u}">`), `<script>globalThis.apexCircuit=${JSON.stringify(at)}</script>`);
  }
  // Always used, even in the archive. Let slow connections get a head start while JS parses.
  // Same-origin credentials match get() so the app can reuse the response, even when packed.
  for (const url of models) preload.push(`<link rel="preload" as="fetch" crossorigin fetchpriority="low" href="${url}">`);
  html = rename(html).replace("</head>", preload.join("\n") + "\n</head>");
  writeFileSync(join(to, "index.html"), html);

  // ---- old circuits travel packed; js/archive.js looks at the first bytes
  if (existsSync(join(to, "archive"))) {
    for (const f of walk(join(to, "archive"))) if (f.endsWith("track.bin")) writeFileSync(f, gzipSync(readFileSync(f), { level: 9 }));
  }

  const files = [...walk(join(to, "b")), ...walk(join(to, "f"))].map((f) => "/" + relative(to, f).replaceAll("\\", "/"));
  const builds = [{ at: new Date().toISOString(), files }];
  if (keep) builds.push(...await takeOver(keep, to, new Set(files), say));
  writeFileSync(join(to, "b", "builds.json"), JSON.stringify({ v: 1, builds }) + "\n");
  return { files, first: first.map((url) => ({ url, bytes: statSync(join(to, url)).size })), circuit, addresses, kept: builds.slice(1).flatMap((b) => b.files) };
}

/** Copy what an open page of the live build may still ask for. Not worth failing a deploy. */
async function takeOver(site, to, have, say) {
  try {
    const r = await fetch(`${site}/b/builds.json`, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return [];
    const old = (await r.json()).builds.slice(0, OLD_BUILDS), taken = [];
    for (const { at, files } of old) {
      const mine = [];
      for (const file of files) {
        if (!/^\/(b|f)\/[\w./-]+$/.test(file) || file.includes("..") || file.endsWith(".map")) continue;
        if (!have.has(file)) {
          const got = await fetch(site + file, { signal: AbortSignal.timeout(20_000) });
          if (!got.ok) continue;
          const path = join(to, ...posix.normalize(file).split("/"));
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, new Uint8Array(await got.arrayBuffer()));
        }
        mine.push(file);
      }
      taken.push({ at, files: mine });
    }
    return taken;
  } catch (error) {
    say(`The files of the live build were not kept: ${error.message}`);
    return [];
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === join(process.argv[1])) {
  const at = process.argv.indexOf("--keep"), keep = (at > 0 ? process.argv[at + 1] : process.env.KEEP_BUILD_OF ?? "").replace(/\/$/, "");
  const made = await build({ keep, relay: process.env.APEX_RELAY_URL, say: console.warn }), kb = (n) => `${Math.round(n / 1024)} KB`;
  for (const f of made.first) console.log(`${f.url.padEnd(34)} ${kb(f.bytes).padStart(8)}, packed ${kb(gzipSync(readFileSync(join(root, "dist", f.url))).length)}`);
  console.log(`dist/: ${made.files.length} hashed files${made.kept.length ? `, ${made.kept.length} of the live build kept` : ""}; circuit ${made.circuit ? made.circuit.track : "not staged"}`);
}
