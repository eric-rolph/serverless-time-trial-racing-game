import { DrawnSolids } from "./drawn-solids.js";

// World fires, a parked engine that can burn without a ground fire, and a wreck.
// Keep the two car/casualty clearances free even when these are all occupied.
export const MAX_FIRES = 4;
export const MAX_HAZARDS = MAX_FIRES + 2;

export const HAZARD_PARS = /* glsl */ `
uniform int uCrowdHeatN;
uniform vec4 uCrowdHeat[${MAX_HAZARDS}];  // centre xz, safety radius, opening
uniform vec4 uCrowdHeatInfo[${MAX_HAZARDS}];  // height, rate, age, fraction of retreat still held
float crowdStillHere(vec3 p) {
  float here = 1.0;
  for (int i = 0; i < uCrowdHeatN; i++) {
    vec4 h = uCrowdHeat[i];
    if (abs(p.y - uCrowdHeatInfo[i].x) < 3.5)
      here *= 1.0 - (1.0 - smoothstep(h.z, h.z * 2.2, distance(p.xz, h.xy))) * min(h.w * 3.0, 1.0);
  }
  return here;
}
`;

/** A fire or near miss can come before any casualty has needed the walking
 * grid. Share the drawn fences, trees and tyre fronts with the rescue crews. */
export function walkingSpace(solids, ambience) {
  if (solids && ambience) (solids.drawn ??= new DrawnSolids(ambience)).indexForest();
  return solids;
}

/** Choose a reachable refuge on the grass. Cast short steps against the same
 * fences and stalls as casualties, including between the old midpoint samples.
 * A shorter clear route beats crossing the track to get the full distance. */
export function safeGround(crowd, a, run, out) {
  const solids = walkingSpace(crowd.casualties?.solids, crowd._amb), idx = crowd._trackIdx(a.x, a.z);
  const dx = a.x - a.panicX, dz = a.z - a.panicZ;
  const start = dx || dz ? Math.atan2(dx, dz) : a.seed * Math.PI * 2;
  const verge = Math.min(1.5, crowd._verge(a.x, a.z, idx));
  const doorway = solids?.hit(a.x, a.z, 0.2);
  const safe = a.hazard?.clear || 4;
  let best = -Infinity;
  out.x = a.x; out.z = a.z;
  // Start directly away. Alternate sides in growing arcs. Only turn further
  // than a right angle when the way out is blocked, e.g. inside a stall.
  for (let k = 0; k < 21; k++) {
    // Include both exact tangents. If flames are directly ahead and
    // behind, stepping sideways increases the distance from both.
    const j = (k + 1) >> 1, angle = j === 7 ? Math.PI / 2 : (j > 7 ? j - 1 : j) * 0.25;
    const turn = angle * (k & 1 ? 1 : -1) * (a.seed < 0.5 ? -1 : 1);
    const ux = Math.sin(start + turn), uz = Math.cos(start + turn);
    let step = 0, inside = doorway, near = Infinity, next = idx;
    for (let q = 0.25; q < run + 0.25; q += 0.25) {
      const d = Math.min(q, run), x = a.x + ux * d, z = a.z + uz * d;
      if (solids?.hit(x, z, 0.2)) {
        if (inside && d < 1.1) continue;
        break;
      }
      inside = false;
      if (crowd._inPitLane(x, z)) break;
      if (idx >= 0 && (q % 1 === 0.25 || d === run)) {
        next = crowd._trackIdx(x, z, next);
        if (crowd._trackD - crowd._th[next] < verge - 0.05) break;
      }
      near = Math.min(near, (x - a.panicX) ** 2 + (z - a.panicZ) ** 2);
      if (near < Math.min(safe * safe, dx * dx + dz * dz) - 0.06) break;
      if (crowd._stats?.fires && otherFire(crowd, a, x, z)) break;
      step = d;
    }
    if (step < 0.2) continue;
    const x = a.x + ux * step, z = a.z + uz * step;
    const dist = Math.hypot(x - a.panicX, z - a.panicZ);
    const y = crowd._ground(x, z, a.y);
    const cost = Math.abs(turn) * 0.8 + crowd._blocked(a.x, a.z, x, z) * 2.2 +
      Math.max(0, Math.abs(y - a.y) / step - 0.35) * 5 + (crowd._taken(a, x, y, z) ? 2.5 : 0);
    const score = Math.min(dist - safe, 1.5) * 3 + step / run * 4 - cost;
    if (score > best) { best = score; out.x = x; out.z = z; }
    if (cost === 0 && step === run) break;
  }
  out.y = crowd._floor(a, out.x, out.z);
}

function otherFire(crowd, a, x, z) {
  for (const f of crowd._hazards) {
    if (!f.active || f === a.hazard) continue;
    if ((x - f.x) ** 2 + (z - f.z) ** 2 < Math.min(f.clear ** 2, (a.x - f.x) ** 2 + (a.z - f.z) ** 2) - 0.02) return true;
  }
  return false;
}
