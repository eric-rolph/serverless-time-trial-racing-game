// Course distances for the timing display and local replay. The referee,
// simulation and driving decisions continue to use the original state.
export class RaceDistance {
  constructor(track) {
    this.track = track;
    this.metres = new Float64Array(track.S + 1);
    for (let i = 0; i < track.S; ++i) {
      const a = track.center[i], b = track.center[(i + 1) % track.S];
      this.metres[i + 1] = this.metres[i] + Math.hypot(b[0]-a[0], b[1]-a[1], b[2]-a[2]);
    }
    this.length = this.metres[track.S];
  }

  at(s, completedLaps = 0) {
    const { track, metres, length } = this, n = track.S;
    const x = Math.max(0, Math.min(n, s.lapProgress * n));
    const j = Math.min(n - 1, Math.floor(x));
    let d = metres[j] + (metres[j + 1] - metres[j]) * (x - j);
    if (s.pos && track.tangent) {
      // sim.c finds the nearest sample, then clamps negative progress
      // to zero. A car just before that sample can be over a metre short.
      // Locate the car between consecutive planes across the road. On a
      // bend this gives both lanes the same distance at the same angle.
      const near = Math.round(x), i = near % n;
      const a = along(track, s.pos, i), back = a < 0;
      const other = (i + (back ? n - 1 : 1)) % n;
      const b = along(track, s.pos, other);
      if (back ? b >= 0 : b <= 0) {
        const segment = back ? other : i;
        const fraction = a === 0 ? 0 : a / (a - b);
        d = metres[near] + (back ? -fraction : fraction) * (metres[segment + 1] - metres[segment]);
      }
    }
    // Crossing the line backwards clears the checkpoint mask.
    const beforeLine = !s.checkpoints && s.lapProgress > .75;
    return (completedLaps - Number(beforeLine)) * length + d;
  }
}

function along(track, p, i) {
  const c = track.center[i], t = track.tangent[i];
  return (p[0]-c[0])*t[0] + (p[1]-c[1])*t[1] + (p[2]-c[2])*t[2];
}
