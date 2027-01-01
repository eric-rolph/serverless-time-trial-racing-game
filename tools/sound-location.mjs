// Attach the Club grid or player box to a parked audition. The input
// trace stays identical. Only the car and listener positions change.
import { readFileSync } from "node:fs";
import { parseTrack } from "../worker/public/js/track.js";
import { buildWorldLayout } from "../worker/public/js/world-colliders.js";
import { buildCrowdZones } from "../worker/public/js/crowd-react.js";

export function stationaryLocation(input) {
  if (!["grid", "box"].includes(input.location) || input.trace.some(f => !(f.state.speed < .05)))
    throw Error("Location requires a stationary trace and grid or box");
  const file = new URL("../assets/tracks/club/track.bin", import.meta.url);
  const { center, tangent, up, width, ...rest } = parseTrack(Uint8Array.from(readFileSync(file)).buffer);
  const track = { center, tangent, up, width };
  const layout = buildWorldLayout({ ...rest, ...track });
  const { standDefs, railCrowds, banks, pitLane, worldColliders } = layout;
  // Stand basis and step dimensions match ambience.js. No fan zones,
  // camps, announcers or race incidents are invented for the audition.
  const stands = standDefs.map(({ base, out, sh, L, tiers, isMain }) => {
    const x = out * sh[0], z = out * sh[2], r = Math.hypot(x, z);
    return { base, L, tiers, isMain, right: [z / r, 0, -x / r], fwdOut: [x / r, 0, z / r],
      depth: tiers * 1.06, stepD: 1.06, stepH: .49 };
  });
  const zones = buildCrowdZones(track, stands, [], { banks, rails: railCrowds });
  const pos = input.location === "box" ? pitLane.playerBox.pos : center[rest.spawnIndex];
  const forward = input.location === "box" ? pitLane.th0 : tangent[rest.spawnIndex];
  const ear = [pos[0], pos[1] + .95, pos[2]];
  // This acoustic probe uses the listener point as its source,
  // separate from the full car geometry in the driving simulation.
  const trace = input.trace.map(f => {
    const state = f.state;
    const move = point => point.map((v, k) => v - state.pos[k] + ear[k]);
    const wheels = state.wheels.map(w => w.pos ? { ...w, pos: move(w.pos) } : w);
    return { ...f, state: { ...state, pos: ear, wheels } };
  });
  const colliders = worldColliders.map(({ half, pos, kind, yaw }) => ({ half, pos, kind, yaw }));
  return { ...input, trace, listener: { ear, forward, zones }, surroundings: { track, colliders, roofs: [] } };
}
