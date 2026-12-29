// Keep the two stair surfaces per row separate. The centre of a shoe,
// not its ankle, must fit on the narrow tread beside the handrail.
const clip = x => Math.max(0, Math.min(1, x));
const mix = (a, b, t) => a + (b - a) * t;
function ease(a, b, x) {
  const t = clip((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}
export function stairWalk(a, st) {
  if (!st || a.dodge || a.panicStage || a.speed > 1.7 || a.scale < .82) return null;
  const length = (a.tx - a.sx) * st.fx + (a.tz - a.sz) * st.fz;
  const lane = (a.sx - st.ox) * st.rx + (a.sz - st.oz) * st.rz;
  if (Math.abs(length) < .6 || Math.abs((a.tx - a.sx) * st.rx + (a.tz - a.sz) * st.rz) > .06 ||
      !st.aisleXs.some(x => Math.abs(x - lane) < .38)) return null;
  const dir = Math.sign(length), start = Math.round((a.sy - st.oy) / st.stepH) - 1;
  const end = Math.round((a.ty - st.oy) / st.stepH) - 1, n = 2 * dir * (end - start);
  if (n < 2 || start < 0 || start >= st.tiers || end < 0 || end >= st.tiers) return null;
  const d0 = (a.sx - st.ox) * st.fx + (a.sz - st.oz) * st.fz, d1 = d0 + length;
  if (Math.abs(d0 - start * st.stepD - .35) > .34 || Math.abs(d1 - end * st.stepD - .35) > .34) return null;
  const d = new Float64Array(n + 1), h = new Float64Array(n + 1);
  for (let j = 0; j <= n; j++) {
    const row = start + dir * j / 2, top = Math.ceil(row);
    const half = top === 1 ? .30 : .34;
    d[j] = top * st.stepD + (j % 2 ? -half / 2 - (top === 1 && dir > 0 ? .014 : 0) : .36);
    h[j] = st.oy + (top + 1) * st.stepH - (j % 2 ? .192 : 0);
  }
  d[0] = start * st.stepD + Math.max(.28, Math.min(.54, d0 - start * st.stepD));
  d[n] = end * st.stepD + Math.max(.26, Math.min(.535, d1 - end * st.stepD));
  return { st, lane, dir, n, d, h, d0, d1, step: 0, first: a.seed < .5 ? 0 : 1,
    yaw: Math.atan2(st.fx * dir, st.fz * dir), phase: Math.ceil(a.tread.ph) };
}

// The first and final swings have only half as far to go. Start and
// finish at rest without shortening either leg's time in the air.
export function followStairs(a, path, progress) {
  const { d, h, n, d0, d1 } = path;
  const f = path.step = progress * (n + 1), j = Math.min(n, Math.floor(f)), t = f - j;
  const last = Math.max(0, j - 1), next = Math.min(n, j + 1);
  const at = j === 0 ? mix(d0, (d[0] + d[1]) / 2, t * t * (1.8 - .8 * t))
    : j === n ? mix(d1, (d[n] + d[n - 1]) / 2, (1 - t) ** 2 * (1 + .8 * t))
    : mix((d[last] + d[j]) / 2, (d[j] + d[next]) / 2, t);
  const x = (at - d0) / (d1 - d0);
  a.x = mix(a.sx, a.tx, x); a.z = mix(a.sz, a.tz, x);
  a.y = mix((h[last] + h[j]) / 2, (h[j] + h[next]) / 2, t);
}

export function fitStairs(g, y) {
  const { st, d, h, n, step, dir, yaw, first, lane } = g.flight;
  const j = Math.min(n, Math.floor(step)), t = step - j;
  const prev = Math.max(0, j - 1), next = Math.min(n, j + 1);
  const support = (j + first) & 1, up = dir === 1, s = g.s;
  const sway = (support ? -1 : 1) * Math.sin(Math.PI * t);
  const toe = up ? .56 - .06 * ease(1, 1.08, s) : .88;
  const b = up ? mix(h[prev], h[j], ease(.103, .94, t)) : mix(h[j], h[next], ease(.07, .90, t));
  const close = (j ? 0 : 1 - ease(0, 1, t)) + (j === n ? ease(0, 1, t) : 0);
  const height = b + s * (.809 + .044 * sway ** 2 + close * .075 - .07 * Math.max(0, 1 - s));
  g.dx = .025 * sway; g.roll = -.028 * sway;
  g.turn = .066 * (support ? -1 : 1) * Math.cos(Math.PI * t) * (1 - close);
  g.up = (height - y) / s;
  g.high = g.soft = g.up; g.base = y; g.short = g.low = g.softV = 0;
  for (let i = 0; i < 2; i++) {
    let depth = d[j], floor = h[j], lift = 0;
    const u = clip((t - .06) / .88);
    if (i === support) {
      lift = j === n ? 0 : toe * ease(.48, .96, t);
      g.U[i] = -1;
    } else {
      const v = up ? u : 1 - u;
      const traverse = ease(.221, .861, v);
      depth = mix(d[prev], d[next], up ? traverse : 1 - traverse);
      const low = up ? h[prev] : h[next], high = up ? h[next] : h[prev];
      floor = low === h[j] ? mix(low, high, ease(.025, .365, v))
        : low + (h[j] - low) * ease(0, .29, v) + (high - h[j]) * ease(.235, .58, v);
      floor += .070 * s * Math.sin(Math.PI * v) ** 2;
      lift = toe * (j ? 1 : 0) * (1 - ease(0, .81, u));
      g.U[i] = u <= 0 || u >= 1 ? -1 : u;
    }
    const x = lane + (i ? -1 : 1) * .094 * s * dir;
    depth -= .066 * s * dir;
    g.X[i] = st.ox + x * st.rx + depth * st.fx;
    g.Z[i] = st.oz + x * st.rz + depth * st.fz;
    g.Y[i] = floor; g.W[i] = yaw; g.P[i] = lift;
    g.SIDE[i] = g.TILT[i] = g.LIE[i] = g.C[i] = 0;
    g.GX[i] = g.GZ[i] = 0; g.FLAT[i] = 1;
  }
}
