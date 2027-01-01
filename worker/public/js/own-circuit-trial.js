// The trial of a circuit file, away from the page: checked, furnished with the game's world, loaded into the kernel and
// driven for a moment. Whatever a file manages to do here happens to this worker, which own-circuits.js ends after a while.
import { Sim } from "./sim.js";
import { circuitGuide } from "./track.js";
import { buildWorldLayout } from "./world-colliders.js";
import { readOwnCircuit } from "./own-circuit-file.js";

/** What the list shows of a circuit: its name, length, turns and outline in 0..100. */
export function describe(track) {
  const guide = circuitGuide(track), xs = track.center.map((p) => p[0]), zs = track.center.map((p) => p[2]);
  const low = [Math.min(...xs), Math.min(...zs)], size = Math.max(Math.max(...xs) - low[0], Math.max(...zs) - low[1]);
  const outline = track.center.filter((_, i) => i % 12 === 0).map((p) => [0, 2].map((k, j) => Math.round((p[k] - low[j]) / size * 1000) / 10));
  return { name: track.ext.name, lengthM: Math.round(guide.length), turns: guide.turns.length, outline };
}

export async function tryOut(data, module) {
  const track = readOwnCircuit(data), failed = new Error("The game cannot build a world around this circuit.");
  let sim;
  try {
    const layout = buildWorldLayout(track);
    if (!layout?.pitLane || !layout.worldColliders.length) throw failed;
    sim = await Sim.instantiate(module);
    sim.loadTrack(track.bytes);
    if (sim.registerColliders(layout.worldColliders) !== layout.worldColliders.length) throw failed;
    for (let i = 0; i < 400; i++) sim.step(0, 0.3, 0, 0);
    const { pos } = sim.state(), start = track.center[track.spawnIndex];
    if (!(Math.hypot(pos[0] - start[0], pos[1] - start[1], pos[2] - start[2]) < 40)) throw failed;
  } catch { throw failed; }
  return describe(track);
}

if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  self.onmessage = async ({ data }) => {
    try { self.postMessage({ line: await tryOut(data.bytes, data.module) }); } catch (error) { self.postMessage({ error: String(error?.message || error) }); }
  };
}
