// Builds the detailed models of one place and joins them into two meshes, away from the game's own thread.
import { detailer, joinThings } from "./camp-models.js";
import { CAMP_KIT, joinModels, venueTemplates } from "./race-day-world.js";
import { packVehicles } from "./rescue-models.js";
import { fnv1a64, parseTrack } from "./track.js";
import { buildWorldLayout } from "./world-colliders.js";

const { model } = detailer(CAMP_KIT);
/** While the page still lays the track: the models it will place beside it (models-ahead.js). */
function ahead(bytes) {
  const track = parseTrack(bytes), templates = venueTemplates(buildWorldLayout(track, fnv1a64(track.bytes)), track), vehicles = packVehicles();
  const give = new Set();
  for (const t of templates.values()) for (const a of [t.p, t.nrm, t.c, t.u, t.s, t.r, t.t]) give.add(a.buffer);
  for (const [, g] of vehicles) { give.add(g.index.buffer); for (const a of g.attributes) give.add(a[1].buffer); }
  self.postMessage({ templates, vehicles }, [...give]);
}
self.onmessage = ({ data }) => {
  try {
    if (data.track) { ahead(data.track); return; }
    if (data.things) { const made = joinThings(CAMP_KIT, data.things); self.postMessage(made, Object.values(made).map((a) => a.buffer)); return; }
    const list = data.map((o) => ({ row: o.row, tints: o.tints, plain: o.plain, model: o.model === undefined ? model(o) : o.model && { ...o.model, parts: o.plain } }));
    const big = joinModels(list, "big"), small = joinModels(list, "small");
    self.postMessage({ big, small }, [big, small].flatMap((m) => (m ? Object.values(m).map((a) => a.buffer) : [])));
  } catch (error) { self.postMessage({ error: String(error?.message || error) }); }
};
