// Test the whole lane before a steward approaches. In addition to the
// moving cast, race-day-world has its own queues and walking spectators.
import { offPickupPath } from "./concession-windows.js";

export function clearCast(life, v, x, z, room, y = v.y) {
  for (const a of life._actors) {
    if (!a.active || a.vig === v.i || a.ghost || Math.abs(a.y - y) > 1.8) continue;
    const dx = x - a.x, dz = z - a.z;
    if (dx * dx + dz * dz < room * room) return false;
  }
  for (const c of life._cars) {
    if (c.on && (x - c.x) ** 2 + (z - c.z) ** 2 < (4 + room) ** 2) return false;
  }
  return true;
}

function walkable(life, v, x, z) {
  if (!clearCast(life, v, x, z, 0.79) || !life._openSpot(x, z, 0.36)) return false;
  const world = life._amb?.userData?.raceDayWorld;
  if (!world) return true;
  if (world.solids && !world.solids.free(x, z, 0.34)) return false;
  for (const w of world.concessions || []) if (!offPickupPath(w, x, z, 1.18)) return false;
  for (const c of world.crowds || []) {
    if ((c.center.x - x) ** 2 + (c.center.z - z) ** 2 > (c.r + 18) ** 2) continue;
    for (const q of c.batch.list) {
      const dx = x - q.pos[0], dz = z - q.pos[2];
      if (Math.abs(q.pos[1] - v.y) > 1.8) continue;
      const path = q.fled || q.path;
      const u = path?.dx || 0, w = path?.dz || 0;
      const t = Math.min(1, Math.max(0, (u * dx + w * dz) / (u * u + w * w || 1)));
      if ((dx - u * t) ** 2 + (dz - w * t) ** 2 < 0.76 ** 2) return false;
    }
  }
  return true;
}

function floor(life, v, x, z) {
  return { x, y: life._ground(x, z, v.y), z };
}

function clearLine(life, v, from, to) {
  const d = Math.hypot(to.x - from.x, to.z - from.z), n = Math.ceil(d / 0.39);
  let y = from.y;
  for (let j = 1; j <= n; j++) {
    const t = j / n, x = from.x + (to.x - from.x) * t, z = from.z + (to.z - from.z) * t;
    const next = life._ground(x, z, y);
    if (Math.abs(next - y) > d / n * 0.17 || !walkable(life, v, x, z)) return false;
    y = next;
  }
  return true;
}

export function beside(life, v, pair, side) {
  const p = floor(life, v, v.x + pair.dx * side * 0.88, v.z + pair.dz * side * 0.88);
  return clearLine(life, v, v, p) ? p : null;
}

// Look for room just around the chosen fan-zone anchor. A busy table
// or a walking lane can occupy the centre even when both ends look clear.
export function stagePair(life, v, dispute, forced) {
  // A full escort needs more room than a handoff. Sample approximately
  // equal areas out to 8.1 m, staying on the original fan-zone site.
  const site = v.anchor;
  const x = dispute ? 0.49 : 0.38, z = dispute ? 0 : 0.31;
  const u = site.rx * x + site.fx * z, w = site.rz * x + site.fz * z;
  const d = Math.hypot(u, w), axis = { dx: u / d, dz: w / d };
  for (let i = 0; i < (dispute ? 26 : 16); i++) {
    const angle = 2.4 * i, radius = dispute ? 1.62 * Math.sqrt(i) : 0.32 * i;
    v.x = site.x + radius * Math.cos(angle); v.z = site.z + radius * Math.sin(angle);
    v.y = life._ground(v.x, v.z, site.y);
    if (Math.abs(v.y - site.y) > 0.85 || (!forced && life._inView(v.x, v.y + 1, v.z, 50)) ||
        !walkable(life, v, v.x, v.z)) continue;
    const a = floor(life, v, v.x - u, v.z - w), b = floor(life, v, v.x + u, v.z + w);
    if (Math.abs(a.y - b.y) > 0.11 || !clearLine(life, v, v, a) || !clearLine(life, v, v, b)) continue;
    const route = dispute ? approach(life, v, axis, forced) : null;
    if (!dispute || route) return { a, b, route };
  }
  return null;
}

// The first stretch has to enter between the pair. Farther away the
// route may turn to skirt a queue. The pair follow that same route out.
function approach(life, v, pair, forced) {
  const a = beside(life, v, pair, -1), b = beside(life, v, pair, 1);
  if (!a || !b) return null;
  for (const side of [-1, 1]) {
    const dx = side * pair.dz, dz = -side * pair.dx;
    const knee = floor(life, v, v.x + dx * 2.15, v.z + dz * 2.15);
    if (!clearLine(life, v, v, knee) || !clearLine(life, v, b, knee)) continue;
    for (const turn of [0, 0.53, -0.53, 1.05, -1.05, 1.57, -1.57]) {
      const ux = Math.cos(turn) * dx + Math.sin(turn) * dz;
      const uz = Math.cos(turn) * dz - Math.sin(turn) * dx;
      const start = floor(life, v, knee.x + ux * 8.15, knee.z + uz * 8.15);
      if ((!forced && life._inView(start.x, start.y + 1, start.z, 50)) ||
          !clearLine(life, v, knee, start)) continue;
      const hold = floor(life, v, start.x - ux * 1.22, start.z - uz * 1.22);
      const stop = floor(life, v, v.x + dx * 0.74, v.z + dz * 0.74);
      return { a, b, knee, start, hold, stop };
    }
  }
  return null;
}
