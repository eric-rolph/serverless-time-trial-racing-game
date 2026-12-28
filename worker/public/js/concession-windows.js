// Alternate service aisles with uninterrupted walking routes. Leave the
// bottom of each service run to the regular walkers going up and down.
// The buyer takes this step, and the seller comes down to the next one.
export function pickupRow(tiers, aisle) {
  return tiers < 6 || aisle % 2 ? -1 : tiers - 2 - Math.max(1, Math.floor((tiers - 4) / 3));
}

/** The main stand has two walkers sharing one side of its stairs.
 * Leave a step between them. The other side is one continuous route.
 * Keep independent start phases, walking speeds and the alarm path. */
export function walkRows(tiers, aisle, main, walker, from, short) {
  const row = pickupRow(tiers, aisle);
  const end = row < 0 ? tiers - 1 : row;
  let low = Math.min(from, end - 2), high = end - short;
  if (main && walker !== 1) {
    const split = Math.floor((end + 1) / 2);
    if (walker === 0) return [Math.min(low, split - 2), split - 1];
    low = split + 1;
  }
  return [low, Math.min(end, Math.max(low + 3, high))];
}

// Kiosks and trucks are turned toward the fan zone, then tilted to the
// ground. Take the counter, feet and approach from that same model frame.
// The centre window belongs to the regular queue. The end is a pickup lane.
export function pickupWindow(model, at, yaw, ground) {
  const truck = model.tag === "food_truck", mirror = model.opt.flip ? -1 : 1;
  if (!truck && model.variant % 5 === 1) return null; // merchandise only
  const x = truck ? mirror * 1.025 : -model.w * 0.37;
  const lip = model.d / 2;
  const staff = at(x, truck ? 0.645 : 0, lip - (truck ? 0.27 : 0.575));
  // A truck has a raised galley. The open booth has no floor, and the
  // terrain can be steeper than the limit used to lean the building.
  if (!truck) staff[1] = ground(staff[0], staff[2]);
  // Leave room for the trailing elbow as the buyer turns away
  // from the metal ledge, which projects beyond the truck body.
  const customer = at(x, 0, lip + (truck ? 0.605 : 0.465));
  customer[1] = ground(customer[0], customer[2]);
  const shelf = at(x - 0.15, truck ? 1.12 : 1.025, lip + (truck ? 0.13 : -0.16));
  // Reject a step that would put one palm above the other's reach.
  if (Math.abs(staff[1] - customer[1] - (truck ? 0.645 : 0)) > (truck ? 0.14 : 0.20)) return null;
  return {
    index: model.it.index, variant: model.variant, truck, staff, yaw, customer, shelf, approach: null,
    available: () => !model.broken && !model.moved,
  };
}

// A group posing for a photo can reach 1.125 m from its centre.
// Give it room for shoulders on both sides of the customer path.
export function offPickupPath(window, x, z, clearance = 1.85) {
  const p = window.customer, q = window.approach;
  const dx = q[0] - p[0], dz = q[2] - p[2];
  const k = Math.min(1, Math.max(0, ((x - p[0]) * dx + (z - p[2]) * dz) / (dx * dx + dz * dz)));
  return (x - p[0] - dx * k) ** 2 + (z - p[2] - dz * k) ** 2 > clearance * clearance;
}

// Test after laying out the queues and people walking around the tables.
// The same clear strip serves the walk in and the turn back out.
export function approachWindow(window, ground, solids, laneFree) {
  const from = window.customer, s = Math.sin(window.yaw), c = Math.cos(window.yaw);
  for (const length of [4.6, 3.4, 2.3, 1.6]) for (const side of [0, -0.42, 0.42, -0.83, 0.83]) {
    const x = from[0] + length * (s + side * c), z = from[2] + length * (c - side * s);
    const to = [x, ground(x, z), z];
    if (Math.abs(to[1] - from[1]) > Math.hypot(x - from[0], z - from[2]) * 0.16 || !solids.walk(from[0], from[2], x, z, 0.28) || !laneFree(from, to, true)) continue;
    window.approach = to;
    return true;
  }
  return false;
}
