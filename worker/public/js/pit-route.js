// A pit road is a sequence of cross sections in the start straight's frame.
// The AI, barriers, road mesh and surface detector must agree even at the tips.
// Only the circuit hash and the measured space on that side choose the shape.
// Lengths are metres from the end of the working apron to the racing surface.
export const PIT_APPROACHES = Object.freeze([
  { name: "sweep", length: 46 },
  { name: "taper", length: 67 },
  { name: "parallel", length: 83 },
  { name: "dogleg", length: 93 },
]);

const smooth = t => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };
const mix = (a, b, f) => a + (b - a) * f;

// Travel from the track to the row. Reverse the same construction on exit.
// Each join has zero lateral speed, including the short straight between bends.
function peel(name, u) {
  if (name === "parallel") return .54 * smooth(u / .42) + .46 * smooth((u - .61) / .39);
  if (name === "dogleg") return 1.24 * smooth(u / .59) - .24 * smooth((u - .63) / .32);
  return smooth(u);
}

export function planPitApproach(track, frame, kappa, placement, ground, direction, choice) {
  const { base, th0, fwdOut, sideOut, pitL, wallShift } = placement;
  const mouth = pitL * .5 + 4.2, lane = -2.65 + wallShift;
  const target = mouth + PIT_APPROACHES[choice].length;
  const road = [];
  let straightEnd = Infinity;
  // Measure the actual rim, including variable width, banking and non-uniform
  // station spacing. Leave a short buffer before the first significant bend.
  for (let k = 0; k <= Math.floor(track.S * .16); k++) {
    const idx = (direction * k + track.S) % track.S;
    const { c, t, side } = frame(idx);
    const half = track.width[idx] * .5;
    const off = sideOut * (half - .16);
    const x = c[0] - base[0] + side[0] * off, z = c[2] - base[2] + side[2] * off;
    const s = direction * (x * th0[0] + z * th0[2]);
    const edge = x * fwdOut[0] + z * fwdOut[2];
    if (k && (s <= road[k - 1].s || edge > lane - 4.5)) break;
    const heading = Math.abs(t[0] * fwdOut[0] + t[2] * fwdOut[2]);
    if (k && s > mouth && (Math.abs(kappa[idx]) > .012 || heading > .14 || Math.abs(edge - road[0].edge) > 2)) {
      straightEnd = Math.min(straightEnd, road[k - 1].s);
      // A few old circuits have no real straight. Trace their inside edge
      // to the last gentle bend, never beyond a reversal in local station.
      if (straightEnd > mouth + 42 || heading > .50) break;
    }
    const f = off / half;
    road.push({ s, idx, edge, y: c[1] + side[1] * off + .005 - .025 * f * f });
    if (s >= target + 12) break;
  }
  const curved = straightEnd < mouth + 42;
  const available = road.at(-1).s - (curved ? 0 : 10);
  // Fall back to the next shorter family rather than compressing a dogleg
  // into a few metres. Very short test tracks can only take a single sweep.
  while (choice && available < mouth + PIT_APPROACHES[choice].length - 2) --choice;
  const { name, length } = PIT_APPROACHES[choice];
  let tip = road.length - 1;
  const goal = Math.min(mouth + length, Math.max(mouth + 30, available));
  while (tip > 1 && road[tip - 1].s >= goal) --tip;
  const span = road[tip].s - mouth;
  // Old test layouts sometimes start mid-bend. Never fold a pit road back
  // across the racing line when the straight cannot accommodate the offset.
  if (span < 14) return null;
  const count = Math.ceil(span / 2);
  const points = [], sections = [];
  let j = tip;
  for (let i = 0; i <= count; ++i) {
    const u = i / count, s = mouth + span * (1 - u), along = direction * s;
    while (j > 1 && road[j - 1].s > s) --j;
    const a = road[j - 1], b = road[j], f = (s - a.s) / (b.s - a.s);
    const edge = mix(a.edge, b.edge, f);
    const center = mix(edge - .19, lane, peel(name, u));
    const d = center - edge;
    // Keep the inner edge bonded to the road until there is room for a full
    // car. Flare the other side just at the apron, clear of the outside rail.
    const gap = Math.max(0, d - 3.13) * smooth((d - 3.13) / 1.8);
    const inner = edge + gap;
    const outer = center + .35 + 2.7 * smooth(span * u / 8) + (.55 - lane - 3.05) * smooth(1 - (s - mouth) / 17);
    const x = base[0] + th0[0] * along + fwdOut[0] * center;
    const z = base[2] + th0[2] * along + fwdOut[2] * center;
    points.push([x, ground(x, z), z]);
    // Join the existing track barrier without leaving a gap behind the gore.
    const rail = Math.max(edge + .16 + 8.85, center + 4.6, outer + 1.2);
    sections.push({ along, center, inner, outer, rail, trackEdgeY: mix(a.y, b.y, f),
      flushTrack: 1 - smooth(gap / .45), tipPin: 1 - smooth(u * span / 5) });
  }
  if (direction > 0) { sections.reverse(); points.reverse(); }
  let distance = 0;
  for (let i = 1; i < points.length; ++i) {
    distance += Math.hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2]);
  }
  return { name: curved ? "bend" : name, span, distance, trackIdx: road[tip].idx, points, sections };
}

// The section coordinates increase in race direction and are uniformly spaced.
// Interpolate both sides in O(1), including the flared area by the garages.
// Exclude the feathered overlap on the racing surface from pit lane privileges.
export function onPitApproach(approach, along, z) {
  if (!approach) return false;
  const rows = approach.sections, n = rows.length - 1;
  if (along < rows[0].along || along > rows[n].along) return false;
  const at = (along - rows[0].along) * n / approach.span;
  const i = Math.min(n - 1, Math.floor(at)), a = rows[i], b = rows[i + 1], t = at - i;
  return z >= mix(a.inner + a.flushTrack * .20, b.inner + b.flushTrack * .20, t) &&
    z <= mix(a.outer, b.outer, t);
}
