// The names of a circuit's corners. The track file lists its remarkable corners with a name
// (ext.corners[].name, docs/CONTRACTS.md section 8); the game counts its turns itself, so a name
// goes to the turn whose tightest point lies nearest to the corner's own.

/** Gives every turn of circuitGuide() that has a name its `name`. Returns the same list. */
export function nameTurns(track, turns) {
  const n = track.S, named = (track.ext?.corners ?? []).filter((c) => typeof c?.name === "string" && c.name);
  const give = (corner, reach, sameWay) => {
    let best = null, gap = reach + 1;
    for (const turn of turns) {
      if (turn.name) continue;
      const d = Math.abs(turn.peakIdx - corner.apex) % n, near = Math.min(d, n - d);
      // The file's side points to the driver's left, a turn's direction to the right.
      if (near < gap && (!sameWay || Math.sign(turn.direction) === -Math.sign(corner.dir))) { best = turn; gap = near; }
    }
    if (best) best.name = corner.name.slice(0, 32);
    return !!best;
  };
  const left = named.filter((c) => !give(c, Math.max(10, (((c.i1 - c.i0) % n) + n) % n), true));
  // Esses share one name: when their first bend is too open to count as a turn, the next one shows it
  for (const c of left) if (c.type === "ess" || c.type === "chicane") give(c, 80, false);
  // The UI counts turns independently from the generator. Match the
  // direction and peak once, even if the sequence spans several bends.
  if (Array.isArray(track.ext?.features)) for (const f of track.ext.features) {
    if (!notes.has(f?.kind) || ![f.i0, f.apex, f.i1].every(i => Number.isInteger(i) && i >= 0 && i < n) ||
        f.i0 > f.apex || f.apex > f.i1 || Math.abs(f.dir) !== 1) continue;
    let best = null, gap = Infinity;
    for (const t of turns) {
      if (t.feature || t.direction !== -f.dir || t.peakIdx < f.i0 - 4 || t.peakIdx > f.i1 + 4) continue;
      const d = Math.abs(t.peakIdx - f.apex);
      if (d < gap) { gap = d; best = t; }
    }
    if (best) best.feature = f.kind;
  }
  return turns;
}

const notes = new Map([
  ["early_double", "Tighter first apex. Unwind toward the second."],
  ["late_double", "Save some width for a tighter second apex."],
  ["fan", "Wide approach. Allow for a car on the inside."],
  ["uphill_fan", "Braking uphill. Leave room for the inside line."],
  ["rhythm", "Three linked bends. Set up the last exit first."],
  ["descending_rhythm", "Downhill esses. Keep the first exit tidy."],
  ["switchback", "Change direction early for the second apex."],
  ["descending_switchback", "Brake before the downhill change of direction."],
  ["narrowing", "The exit narrows. Keep some steering in reserve."],
  ["cutback", "Late apex. Use the extra width on exit."],
  ["compression", "Set the car before the dip and climb."],
  ["unwind", "The exit opens. Feed in power as you straighten."],
  ["bowl", "Banked arc. Try a wider line for the exit."],
  ["wide_arc", "Wide arc. Keep the steering smooth."],
  ["fallaway", "Camber falls away. Protect the outside edge."],
]);

export function turnNote(turn) {
  return notes.get(turn.feature) ?? "Orange shows braking.";
}

/** The names for the boards "T1", "T2" ... of the world layout, which counts the same turns but knows no names. */
export function boardNames(track, turns) {
  const named = nameTurns(track, turns.map(({ peakIdx, direction }) => ({ peakIdx, direction })));
  return (label) => (/^T\d+$/.test(label) ? named[label.slice(1) - 1]?.name : undefined);
}

/** "Turn 5", with its name when it has one. */
export const turnTitle = (turns, index) => `Turn ${index + 1}${turns?.[index]?.name ? ` ${turns[index].name}` : ""}`;
