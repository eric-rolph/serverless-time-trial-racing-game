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
  return turns;
}

/** The names for the boards "T1", "T2" ... of the world layout, which counts the same turns but knows no names. */
export function boardNames(track, turns) {
  const named = nameTurns(track, turns.map(({ peakIdx, direction }) => ({ peakIdx, direction })));
  return (label) => (/^T\d+$/.test(label) ? named[label.slice(1) - 1]?.name : undefined);
}

/** "Turn 5", with its name when it has one. */
export const turnTitle = (turns, index) => `Turn ${index + 1}${turns?.[index]?.name ? ` ${turns[index].name}` : ""}`;
