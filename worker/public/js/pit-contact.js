// Boot and knee-pad contact for the pit crew. This acts on the draw rows,
// after solving the skeleton. A raised foot keeps its requested clearance.
// The same texture feeds the colour and both shadow passes.
const BOOT = 34, LOWER = 38; // slots 34..41, texels 102..125 (the suit occupies 96..99)
const clamp01 = (t) => Math.max(0, Math.min(1, t));

// The heels of both imported boots follow the shin by more than half. The
// shin turns even on a flat, planted foot. Split part of its influence into
// a separate slot. With contact off the new slot contains that same shin.
// Weight sums are unchanged. Only the unpacked draw attributes are edited.
function bindBoot(kit, i, side, y, z) {
  const { skin, weight } = kit;
  const ankle = 17 + 13 * side, boot = BOOT + 2 * side;
  const toe = clamp01((z - 0.030) / 0.100);
  // A rigid sole (10 mm) and toe box (60 mm) taper out at the cuff.
  const t = clamp01((0.18 - y) / (0.17 - 0.05 * toe));
  const share = t * (0.8 + 0.2 * t * (3 - 2 * t));
  for (let k = i; k < i + 4; k++) {
    if (!weight[k]) continue;
    if (skin[k] === ankle - 2 && t === 1) skin[k] = boot;
    if (skin[k] !== ankle - 1) continue;
    const amount = Math.round(weight[k] * share);
    if (amount === weight[k]) skin[k] = boot + 1;
    else if (amount && !weight[i + 3]) {
      skin[i + 3] = boot + 1;
      weight[i + 3] = amount;
      weight[k] -= amount;
    }
  }
}

/** Called once per newly unfolded geometry. All three detail levels
 * share one pose. A separate ankle slot at each coarser level compensates
 * for up to 14 mm lost when the shoe outline was simplified. */
export function crewContacts(kit) {
  const { index, parts, skin, weight, position } = kit;
  const vertices = new Array(position.length / 4);
  const bodies = [0, 1].map(() => [0, 1].map((side) => ({ ankle: 17 + 13 * side, sole: [[], [], []], pad: [] })));
  for (let part = 0; part < 6; part++) {
    const { start, count } = parts[part];
    for (let n = start; n < start + count; n++) {
      const vertex = index[n];
      if (vertices[vertex] !== undefined) continue;
      vertices[vertex] = null;
      const i = vertex * 4, y = position[i + 1] / 4096;
      if (y > 0.56) continue;
      const x = position[i] / 4096, z = position[i + 2] / 4096, side = x < 0 ? 1 : 0;
      if (y < 0.18) bindBoot(kit, i, side, y, z);
      const level = part % 3, leg = bodies[Math.floor(part / 3)][side], shoe = y < 0.175;
      if (level && y < 0.18) {
        const slot = LOWER + 2 * side + level - 1;
        for (let k = i; k < i + 4; k++) if (skin[k] === leg.ankle) skin[k] = slot;
      }
      if (shoe ? (y > 0.046 && z < 0.15) : (y < 0.27 || z < 0.002)) continue;
      const joint = level && shoe ? LOWER + 2 * side + level - 1 : shoe ? leg.ankle : leg.ankle - 2;
      let share = 0;
      for (let k = i; k < i + 4; k++) if (skin[k] === joint || (shoe && !level && skin[k] >= BOOT)) share += weight[k];
      if (share < 45) continue;
      const set = shoe ? leg.sole[level] : leg.pad;
      const sample = { i, x, y, z, share, links: [], u: 0, gap: 0 };
      set.push(sample);
      vertices[vertex] = { set, sample };
    }
    // A triangle can cut through the lip even when both endpoints clear it.
    // Keep only edges whose endpoints are part of the same contact patch.
    for (let n = start; n < start + count; n += 3) for (let k = 0; k < 3; k++) {
      const a = vertices[index[n + k]], b = vertices[index[n + (k + 1) % 3]];
      if (!a || !b || a.set !== b.set) continue;
      const p = a.sample, q = b.sample;
      if (!p.links.includes(q)) p.links.push(q);
      if (!q.links.includes(p)) q.links.push(p);
    }
  }
  for (const legs of bodies) for (const leg of legs)
    leg.response = [null, soleResponse(leg.sole[1]), soleResponse(leg.sole[2])];
  return { bodies, skin, weight };
}

// The heel gets about one third of its motion from the ankle, but the
// toe gets over 90%. Fit a height and pitch response to move the simplified
// sole together. A vertical shift alone lifts the toe three times too far
// when a coarse heel extends a few millimetres farther onto the threshold.
function soleResponse(samples) {
  let a = 0, b = 0, c = 0, y = 0, z = 0;
  for (const p of samples) {
    const w = p.share / 255, t = w * p.z;
    a += w * w; b += w * t; c += t * t; y += w; z += t;
  }
  const det = a * c - b * b;
  if (det < 1e-6) return { up: 1, tilt: 0 };
  const up = (c * y - b * z) / det, tilt = (a * z - b * y) / det;
  if (samples.some((p) => up + tilt * p.z < 0.35)) return { up: 1, tilt: 0 };
  for (const p of samples) p.share *= up + tilt * p.z;
  return { up, tilt };
}

// Find the smallest change in this joint's height that clears every
// candidate, allowing for how much of each point actually follows it.
function lift(samples, leg, contact, d, base, target, room, x0, swing = null) {
  const { skin, weight } = contact;
  if (!samples.length) return 0;
  let rise = -0.075, left = false, right = false;
  for (let p = 0; p < samples.length; p++) {
    const { i, x, y, z, share } = samples[p];
    let gap = 0, worldX = 0;
    for (let k = i; k < i + 4; k++) if (weight[k]) {
      const j = base + (skin[k] >= BOOT && skin[k] < LOWER ? leg.ankle : skin[k]) * 12 + 4;
      gap += weight[k] * (d[j] * x + d[j + 1] * y + d[j + 2] * z + d[j + 3] - target);
      if (room) worldX += weight[k] * (d[j - 4] * x + d[j - 3] * y + d[j - 2] * z + d[j - 1]);
    }
    if (room) {
      const x = worldX / 255 - x0, v = samples[p];
      v.u = room.side * x - room.lip;
      v.gap = gap;
      if (v.u < 0) left = true; else right = true;
      gap -= 255 * room.support(x, swing);
    }
    rise = Math.max(rise, -gap / share);
  }
  if (left && right) {
    const lip = 255 * (room.base + 0.036);
    for (const p of samples) if (p.u < 0) for (const q of p.links) if (q.u >= 0) {
      const t = p.u / (p.u - q.u);
      const gap = p.gap + (q.gap - p.gap) * t;
      rise = Math.max(rise, (lip - gap) / (p.share + (q.share - p.share) * t));
    }
  }
  return rise;
}

/** Update the four extra slots per foot in the existing bone texture. */
export function drawContacts(contact, kind, d, base, body, room, x0, floor) {
  const legs = contact.bodies[kind];
  if (!legs) return;
  // Both feet can straddle the door for several frames. The body follows
  // the height at the hips, but the surface under each shoe is different.
  const slope = room?.open ? room : null;
  for (let side = 0; side < 2; side++) {
    const leg = legs[side], ankle = base + leg.ankle * 12;
    const boot = base + (BOOT + side * 2) * 12;
    if (body) {
      const sole = lift(leg.sole[0], leg, contact, d, base, floor + body.feet[side].y, slope, x0, body.feet[side]);
      d[ankle + 7] += Math.min(0.075, sole);
      const knee = ankle - 24;
      if (body.f[leg.ankle * 12 - 2] < 0.15) {
        const pad = lift(leg.pad, leg, contact, d, base, floor, slope, x0);
        d[knee + 7] += Math.min(0.08, Math.max(0, pad));
      }
      d.copyWithin(boot, ankle, ankle + 12);
      d.copyWithin(boot + 12, ankle, ankle + 12);
    } else d.copyWithin(boot, ankle - 24, ankle);
    for (let level = 1; level < 3; level++) {
      const slot = base + (LOWER + 2 * side + level - 1) * 12;
      d.copyWithin(slot, ankle, ankle + 12);
      if (body) {
        const residual = lift(leg.sole[level], leg, contact, d, base, floor + body.feet[side].y, slope, x0, body.feet[side]);
        const { up, tilt } = leg.response[level], correction = Math.max(-0.05, Math.min(0.05, residual));
        d[slot + 7] += correction * up;
        d[slot + 6] += correction * tilt;
      }
    }
  }
}
