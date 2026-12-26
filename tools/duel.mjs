#!/usr/bin/env node
// Two-seat private host. No edge routes, third-party services or npm dependencies.
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { isIPv4 } from "node:net";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { KERNEL } from "../worker/public/js/car-data.js";
import { speedPlan } from "../worker/public/js/guide-lap.js";
import { Sim } from "../worker/public/js/sim.js";
import { buildWorldColliders, parseTrackBytes } from "../worker/public/js/world-colliders.js";
import { Duel } from "./duel/race.mjs";

const asset = path => readFile(new URL(path, import.meta.url));

export async function club() {
  const wasm = await asset("../assets/practice/ar01.wasm");
  if (createHash("sha256").update(wasm).digest("hex") !== KERNEL) throw Error("Rebuild car-data.js for the pinned practice kernel");
  const module = await WebAssembly.compile(wasm);
  const track = parseTrackBytes(await asset("../assets/tracks/club/track.bin"));
  const objects = buildWorldColliders(track);
  const sims = await Promise.all([Sim.instantiate(module), Sim.instantiate(module)]);
  for (const sim of sims) {
    sim.loadTrack(track.bytes);
    sim.registerColliders(objects);
  }
  const plan = speedPlan(track);
  const route = track.center.map(([x, , z], i) => [x, z, track.width[i], Math.round(3.6 * plan[i])]);
  const barriers = objects.filter(c => c.kind <= 4).map(({ pos, half, yaw, kind }) =>
    [pos[0], pos[2], half[0], half[2], yaw || 0, kind].map(v => Math.round(v * 1000) / 1000));
  return { duel: new Duel(sims), route, barriers };
}

export function privateAddress(ip) {
  return isIPv4(ip) && /^(127\.0\.0\.1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

function admit(bucket, now) {
  bucket.tokens = Math.min(12, bucket.tokens + .05 * (now - bucket.at));
  bucket.at = now;
  if (bucket.tokens < 1) return false;
  bucket.tokens--;
  return true;
}

export async function serve({ duel, route, barriers = [] }, bind = "127.0.0.1", port = 8791) {
  if (!privateAddress(bind)) throw Error("Bind to 127.0.0.1 or a single private IPv4 address.");
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error("Invalid port");
  const pages = new Map([
    ["/", ["text/html", await asset("duel/index.html")]],
    ["/duel.js", ["text/javascript", await asset("duel/duel.js")]],
    ["/duel.css", ["text/css", await asset("duel/duel.css")]],
    ["/display.woff2", ["font/woff2", await asset("../worker/public/vendor/fonts/barlow-condensed-latin-800-italic.woff2")]],
    ["/timing.woff2", ["font/woff2", await asset("../worker/public/vendor/fonts/jetbrains-mono-latin-700-normal.woff2")]],
    ["/circuit", ["application/json", JSON.stringify({ route, barriers })]],
  ]);
  const tickets = [0, 1].map(() => randomBytes(24).toString("base64url"));
  const buckets = tickets.map(() => ({ at: performance.now(), tokens: 12 }));
  const server = createServer({ maxHeaderSize: 4096, headersTimeout: 3000, requestTimeout: 3000 }, async (req, res) => {
    const send = (status, body = "", mime = "text/plain") => {
      res.writeHead(status, {
        "Content-Type": mime + "; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
        ...(status >= 400 && status !== 409 && { Connection: "close" }),
      });
      res.end(body);
    };
    try {
      if (req.headers.host !== origin.host) return send(403);
      if (req.method === "GET" && pages.has(req.url)) {
        const [mime, bytes] = pages.get(req.url);
        return send(200, bytes, mime);
      }
      if (req.method !== "POST" || req.url !== "/drive") return send(404);
      if (req.headers.origin !== origin.origin) return send(403);
      const seat = tickets.findIndex(key => req.headers.authorization === "Bearer " + key);
      if (seat < 0) return send(401);
      if (!admit(buckets[seat], performance.now())) return send(429);
      if (req.headers["content-type"] !== "application/json") return send(415);
      if (req.headers["transfer-encoding"] || !(Number(req.headers["content-length"]) <= 128)) return send(413);
      let text = "";
      for await (const chunk of req) text += chunk;
      const packet = JSON.parse(text);
      const now = performance.now();
      const code = packet === null ? 200 : duel.input(seat, packet, now);
      if (code === 400) return send(400);
      send(code, JSON.stringify(duel.frame(seat, now)), "application/json");
    } catch (err) {
      if (!res.destroyed) send(err instanceof SyntaxError ? 400 : 500);
    }
  });
  server.maxConnections = 24;
  server.setTimeout(3000, socket => socket.destroy());
  server.listen(port, bind);
  await once(server, "listening");
  const origin = new URL("http://" + bind + ":" + server.address().port);
  const timer = setInterval(() => duel.advance(performance.now()), 10);
  server.on("close", () => clearInterval(timer));
  return { server, urls: tickets.map(ticket => origin.href + "#" + ticket) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { bind: { type: "string" }, port: { type: "string", default: "8791" } } });
  const { urls } = await serve(await club(), values.bind, Number(values.port));
  console.log("APEX  /  CLUB DUEL    Private, unranked. Give one link to each driver on your trusted network.");
  console.log("  01   " + urls[0] + "\n  02   " + urls[1] + "\nCtrl+C closes both seats.");
}
