// Real WebSocket upgrades, SQL-backed storage and hibernation handlers on
// the packaged workerd binary. No account, Cloudflare API or remote binding.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const requireWorker = createRequire(new URL("../worker/package.json", import.meta.url));
const { Miniflare, convertV4MiniflareOptions } = requireWorker("miniflare");
const { build } = requireWorker("esbuild");

export async function localRooms() {
  const out = await build({
    stdin: { contents: `
      import { routeDuel } from "./src/duel-channel.ts";
      export { RaceRoom } from "./src/race-room.ts";
      export default { fetch(req, env) {
        const path = new URL(req.url).pathname;
        if (path.startsWith("/api/duel")) {
          // The browser test maps production HTTPS onto this loopback Worker.
          // Rate limits and origin rejection have separate Worker tests.
          const uri = new URL("https://apex.invalid" + path);
          const wss = new Request(uri, { headers: { Upgrade: "websocket", Origin: uri.origin } });
          return routeDuel(wss, uri, env.RACE_ROOM, async () => null);
        }
        const code = path.split("/").pop();
        return env.RACE_ROOM.get(env.RACE_ROOM.idFromName(code)).fetch(req);
      }};`,
      resolveDir: fileURLToPath(new URL("../worker/", import.meta.url)) },
    write: false, bundle: true, format: "esm", target: "es2022",
  });
  const mf = new Miniflare(convertV4MiniflareOptions({ host: "127.0.0.1", port: 0, modules: true,
    script: out.outputFiles[0].text, compatibilityDate: "2026-06-01",
    durableObjects: { RACE_ROOM: { className: "RaceRoom", useSQLite: true } },
  }));
  try {
    const url = await mf.ready;
    return { ws: url.origin.replace(/^http/, "ws"), close: () => mf.dispose() };
  } catch (err) {
    await mf.dispose();
    throw err;
  }
}
