// Builds the detailed models of one place and joins them into two meshes, away from the game's own thread.
import { detailer, joinThings } from "./camp-models.js";
import { CAMP_KIT, joinModels } from "./race-day-world.js";

const { model } = detailer(CAMP_KIT);
self.onmessage = ({ data }) => {
  try {
    if (data.things) { const made = joinThings(CAMP_KIT, data.things); self.postMessage(made, Object.values(made).map((a) => a.buffer)); return; }
    const list = data.map((o) => ({ row: o.row, tints: o.tints, plain: o.plain, model: o.model === undefined ? model(o) : o.model && { ...o.model, parts: o.plain } }));
    const big = joinModels(list, "big"), small = joinModels(list, "small");
    self.postMessage({ big, small }, [big, small].flatMap((m) => (m ? Object.values(m).map((a) => a.buffer) : [])));
  } catch (error) { self.postMessage({ error: String(error?.message || error) }); }
};
