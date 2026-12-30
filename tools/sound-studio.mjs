// Local-only audition room. No game, login, CDN or remote assets required.
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {extname, resolve, sep} from "node:path";
import {fileURLToPath} from "node:url";
const here = fileURLToPath(new URL(".", import.meta.url));
const types = {".webp":"image/webp",".html":"text/html", ".js":"text/javascript", ".mp3":"audio/mpeg", ".json":"application/json", ".ogg":"audio/ogg", ".wav":"audio/wav"};
export async function studio(port = 0, root = resolve(here, "../worker/public")) {
  const server = createServer(async (req,res) => {
    try {
      const path = new URL(req.url,"http://localhost").pathname;
      if (path === "/favicon.ico") return res.writeHead(204).end();
      const tool = {"/":"sound-studio.html","/drive.js":"sound-drive.js"}[path];
      const base = tool ? here : root;
      const file = resolve(base, tool || "."+path);
      const mime = types[extname(file)];
      if (!mime || !file.startsWith(resolve(base)+sep)) throw Error();
      const data = await readFile(file);
      res.writeHead(200,{"content-type":mime,"cache-control":"no-store"}).end(data);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((ok,fail) => server.once("error",fail).listen(port,"127.0.0.1",ok));
  return {server, url:"http://127.0.0.1:"+server.address().port};
}
if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log((await studio(Number(process.argv[2] || 8793))).url);
}
